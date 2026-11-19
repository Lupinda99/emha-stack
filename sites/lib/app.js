'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const serviceAuth = require('@emha/stack-core/service-auth');
const { slugFromHost, loadRegistry, getEntry, endsWithSuffix, findCustomDomain } = require('./registry');
const { createVerifyCache, parseBasicAuth } = require('./auth');
const { createFailureLimiter } = require('./ratelimit');
const { createFormTokens } = require('./formtoken');
const { sendMail } = require('@emha/stack-core/stack-mail');
const inbox = require('./inbox');
const attention = require('./attention');

// Express 4 (send/mime@1) kennt AVIF nicht und lieferte .avif als application/octet-stream —
// mit nosniff ist das formal kein Bild. Astro erzeugt AVIF standardmäßig (Befund 2026-09-19).
express.static.mime.define({ 'image/avif': ['avif'] });

const LIMIT_WINDOW_MS = 10 * 60 * 1000;
const LIMIT_MAX_FAILURES = 10;

// Kontaktformular (Ziel 2): eigene Mengenbremse je IP+Kunde, unabhaengig von der Passwort-
// Fehlversuchs-Sperre oben -- ein oeffentliches Formular ohne Login braucht eine eigene Grenze
// fuer die Versandmenge, nicht fuer Fehlversuche.
const FORM_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const FORM_LIMIT_MAX = 5;
const FORM_NAME_MAX = 150;
const FORM_EMAIL_MAX = 254;
const FORM_SUBJECT_MAX = 150;
const FORM_MESSAGE_MAX = 5000;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

function lineField(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\r\n\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ').trim().slice(0, max);
}
function textField(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

function createApp(opts = {}) {
  const DATA_DIR = opts.dataDir || process.env.DATA_DIR || '/data/sites';
  // Kein Hostname im Code (Bauregel 1): Suffix aus DOMAIN ableiten, gleiche Ableitung wie
  // sites-admin/lib/app.js. Ohne DOMAIN (lokaler Lauf) faellt es auf .sites.localhost zurueck.
  const SITE_SUFFIX =
    opts.siteSuffix || process.env.SITE_DOMAIN_SUFFIX || `.sites.${process.env.DOMAIN || 'localhost'}`;
  const DELEGATE_SUFFIX = opts.delegateSuffix ?? (process.env.STAGING_DELEGATE_SUFFIX || '');
  const DELEGATE_DATA_DIR = opts.delegateDataDir ?? (process.env.STAGING_DATA_DIR || '');
  const limiter = opts.limiter || createFailureLimiter({ windowMs: LIMIT_WINDOW_MS, max: LIMIT_MAX_FAILURES });
  const verifyCache = opts.verifyCache || createVerifyCache();
  const formLimiter = opts.formLimiter || createFailureLimiter({ windowMs: FORM_LIMIT_WINDOW_MS, max: FORM_LIMIT_MAX });
  const formTokens = opts.formTokens || createFormTokens();
  const mailer = opts.sendMail || sendMail;
  // Kontaktformular-Postfach: leer = aus (bisheriges Verhalten, nur Mail).
  const INBOX_DIR = opts.inboxDir ?? (process.env.INBOX_DIR || '');
  // Attention Queue des Kundenstamms (T-S2, Tiefe-Audit T2) -- eigenes Geheimnis, NICHT
  // SETTINGS_INTERNAL_SECRET (Mail-Konnektor oben): der Kundenstamm kennt das nicht.
  const CUSTOMERS_INTERNAL_SECRET = opts.customersInternalSecret ?? (process.env.CUSTOMERS_INTERNAL_SECRET || '');

  const app = express();
  app.disable('x-powered-by');
  // Caddy entfernt X-Forwarded-* von nicht vertrauten Absendern und setzt sie selbst; req.ip ist
  // damit die echte Besucher-IP. Ohne trust proxy waere jede Anfrage "die Caddy-IP" und ein
  // einzelner Angreifer koennte mit dem Limiter alle Besucher einer Site aussperren.
  app.set('trust proxy', true);

  app.get('/healthz', (req, res) => res.status(200).send('ok'));

  // --- Console-Endpunkt: Attention Queue ("Heute") -----------------------------------------------
  // T-S2 (Tiefe-Audit T2, Befund 4): ein gescheiterter Kontaktformular-Versand zeigte bislang nur
  // ein Badge in der zugeklappten sites-admin-Zeile "Verwalten" -- unbemerkt, bis jemand die Seite
  // ohnehin öffnet. Registriert VOR der öffentlichen Weiche unten (die für JEDEN Host eine Site
  // aufzulösen versucht): eigenes Geheimnis, immer 404 statt 403 bei falschem/fehlendem Geheimnis,
  // damit ein falscher Aufrufer nicht unterscheiden kann, was genau nicht passte (dasselbe Muster
  // wie die Console-Routen in tickets/status/runbooks/…).
  // Seit Paket service-auth: Dienst-Token vom Kundenstamm, CUSTOMERS_INTERNAL_SECRET nur Übergang.
  function consoleAuthOk(req) {
    return serviceAuth.authenticateService(req, { app: 'sites', allow: ['customers'], legacy: CUSTOMERS_INTERNAL_SECRET }).ok;
  }
  app.get('/api/internal/attention', (req, res) => {
    if (!consoleAuthOk(req)) return res.status(404).end();
    let registry;
    try {
      registry = loadRegistry(DATA_DIR);
    } catch {
      return res.json({ items: [] }); // kaputte Registry: die Queue bleibt leer statt zu kippen
    }
    const baseUrl = `https://sites.${opts.domain || process.env.DOMAIN || 'localhost'}`;
    const clients = Object.keys(registry)
      .filter((slug) => getEntry(registry, slug))
      .map((slug) => {
        const entry = registry[slug];
        const id = entry.siteId || slug;
        const { failedCount, oldestFailedAt } = INBOX_DIR ? attention.scanFailed(INBOX_DIR, id) : { failedCount: 0, oldestFailedAt: null };
        return { slug, label: entry.label, failedCount, oldestFailedAt };
      });
    res.json({ items: attention.buildAttentionItems(clients, { baseUrl }) });
  });

  // Caddy's on_demand_tls calls this with ?domain=<sni> before it will issue a cert for a
  // *.sites.emha.app / *.sites.staging.emha.app hostname. Only a slug that already exists in the
  // relevant registry gets a 200 — anything else (typo, scan, made-up subdomain) must fail closed,
  // otherwise arbitrary hostnames under our wildcard could each trigger a Let's Encrypt request.
  //
  // Nur der interne Aufruf von Caddy (on_demand_tls -> http://sites-gateway:3000/ask) darf eine
  // Antwort bekommen. Der kommt direkt aus dem Caddy-Prozess und traegt KEIN X-Forwarded-For;
  // alles, was ueber reverse_proxy hereinkommt (also jeder Browser unter *.sites.<domain>), traegt
  // es immer. Sonst waere /ask ein Orakel, welche Kunden-Slugs existieren (Audit 2026-09-21, N4).
  app.get('/ask', (req, res) => {
    if (req.headers['x-forwarded-for'] !== undefined) return res.sendStatus(404);
    const domain = String(req.query.domain || '').toLowerCase();
    if (!domain) return res.sendStatus(400);
    // Eigener Namensraum (<slug>.sites.<domain> bzw. die Staging-Delegation): unveraendertes
    // Verhalten, ein ungueltiger Slug bleibt 400/404 -- faellt NICHT durch zur Kundendomain-Pruefung.
    if (endsWithSuffix(domain, SITE_SUFFIX) || (DELEGATE_SUFFIX && endsWithSuffix(domain, DELEGATE_SUFFIX))) {
      let slug = slugFromHost(domain, SITE_SUFFIX);
      let dir = DATA_DIR;
      if (!slug && DELEGATE_SUFFIX) {
        slug = slugFromHost(domain, DELEGATE_SUFFIX);
        dir = DELEGATE_DATA_DIR;
      }
      if (!slug || !dir) return res.sendStatus(400);
      const registry = loadRegistry(dir);
      return res.sendStatus(getEntry(registry, slug) ? 200 : 404);
    }
    // Ziel 1 -- eigene Kundendomain: nur eine per DNS-Pruefknopf VERIFIZIERTE Domain bekommt ein
    // Zertifikat. Eine fremde Domain, die zufaellig per DNS auf diesen Server zeigt, aber nie in
    // sites-admin angelegt+geprueft wurde, bleibt 404 (fail-closed, wie beim Slug oben). Die
    // Staging-Delegation gilt hier bewusst NICHT -- Kundendomains werden nur in Produktion verwaltet.
    const registry = loadRegistry(DATA_DIR);
    return res.sendStatus(findCustomDomain(registry, domain) ? 200 : 404);
  });

  function unauthorized(res) {
    res.set('WWW-Authenticate', 'Basic realm="site"');
    res.set('Cache-Control', 'private, no-store');
    return res.status(401).send('Authentication required');
  }

  // Websites, die per ZIP-Upload veroeffentlicht wurden (Ziel 3), liegen unter
  // <slug>/versions/<n>/ und werden ueber einen relativen Symlink <slug>/current verlinkt (atomar
  // umgeschaltet von sites-admin). Aeltere, per scp direkt befuellte Kunden haben kein "current" --
  // fuer die bleibt der Ordner selbst die Wurzel, unveraendert wie bisher. Kein Migrationsschritt
  // noetig, beide Formen funktionieren nebeneinander.
  function resolveSiteDir(slug) {
    const current = path.join(DATA_DIR, slug, 'current');
    try {
      if (fs.existsSync(current)) return current;
    } catch { /* Fallback unten */ }
    return path.join(DATA_DIR, slug);
  }

  app.use(async (req, res, next) => {
    const registry = loadRegistry(DATA_DIR);
    let slug = slugFromHost(req.hostname, SITE_SUFFIX);
    let entry = slug ? getEntry(registry, slug) : null;
    if (!entry) {
      // Nicht unser eigenes Suffix (oder dort ein unbekannter Slug): evtl. eine eigene,
      // verifizierte Kundendomain (Ziel 1).
      const hit = findCustomDomain(registry, req.hostname);
      if (!hit) return res.status(404).send('Not found');
      if (hit.kind === 'redirect') {
        // Weiterleitung apex<->www: kein Passwortschutz noetig, das ist nur ein Redirect-Header.
        res.set('Cache-Control', 'private, no-store');
        return res.redirect(301, `https://${hit.target}${req.originalUrl}`);
      }
      slug = hit.slug;
      entry = getEntry(registry, slug);
      if (!entry) return res.status(404).send('Not found');
    }
    req.siteSlug = slug;
    req.siteEntry = entry;

    if (entry.passwordHash) {
      const limitKey = `${req.ip || 'unknown'}|${slug}`;
      if (limiter.isBlocked(limitKey)) {
        res.set('Retry-After', String(Math.ceil(LIMIT_WINDOW_MS / 1000)));
        res.set('Cache-Control', 'private, no-store');
        return res
          .status(429)
          .type('text/plain')
          .send('Zu viele fehlgeschlagene Anmeldeversuche. Bitte in 10 Minuten erneut versuchen.');
      }
      const creds = parseBasicAuth(req.headers.authorization);
      // Ohne Authorization-Header ist es der erste Aufruf des Browsers, kein Fehlversuch.
      if (!creds) return unauthorized(res);
      let ok = false;
      try {
        ok = await verifyCache.verify(slug, creds.password, entry.passwordHash);
      } catch (err) {
        return next(err);
      }
      if (!ok) {
        limiter.recordFailure(limitKey);
        return unauthorized(res);
      }
      limiter.reset(limitKey);
      req.siteProtected = true;
    }

    req.siteDir = resolveSiteDir(slug);
    next();
  });

  function wantsJson(req) {
    const accept = String(req.headers.accept || '');
    return /application\/json/i.test(accept) || req.headers['x-requested-with'] === 'XMLHttpRequest' || req.is('application/json');
  }

  // Nur der eigene Ursprung darf per XHR/fetch lesbar antworten (Bauregel/Auftrag: "CORS nur fuer
  // die eigene Site"). Ein gesetzter, abweichender Origin-Header wird zusaetzlich hart abgelehnt --
  // das stoppt zwar keinen direkten Bot-Aufruf (der schickt gar keinen Origin), bremst aber ein
  // eingebettetes Auto-Submit-Formular von einer fremden Seite im Browser eines Besuchers.
  function formCors(req, res) {
    const origin = req.headers.origin;
    const self = `https://${req.hostname}`;
    if (origin && origin !== self) return false;
    if (origin) {
      res.set('Access-Control-Allow-Origin', self);
      res.set('Vary', 'Origin');
    }
    return true;
  }

  // Ziel 2 -- Kontaktformular: Token fuer die Mindest-Ausfuellzeit. Nur fuer bekannte Sites, damit
  // dieser Endpunkt nicht als Existenz-Orakel fuer beliebige Hostnamen dient.
  app.get('/__form/token', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.type('text/plain').send(formTokens.issue(req.siteSlug));
  });

  app.post(
    '/__form/contact',
    express.urlencoded({ extended: false, limit: '16kb' }),
    express.json({ limit: '16kb' }),
    async (req, res) => {
      const entry = req.siteEntry;
      const cf = entry && entry.contactForm;
      if (!cf || cf.enabled !== true || !cf.to) return res.status(404).type('text/plain').send('Not found');
      if (!formCors(req, res)) return res.status(403).type('text/plain').send('Forbidden');

      function done(ok, message) {
        res.set('Cache-Control', 'private, no-store');
        if (wantsJson(req)) {
          return res.status(ok ? 200 : 400).json(ok ? { ok: true } : { ok: false, error: message || 'Fehler beim Senden.' });
        }
        if (ok) {
          const target = typeof cf.redirectTo === 'string' && cf.redirectTo.startsWith('/') ? cf.redirectTo : '/?kontakt=danke';
          return res.redirect(303, target);
        }
        return res.status(400).type('text/plain').send(message || 'Fehler beim Senden.');
      }

      const limitKey = `${req.ip || 'unknown'}|${req.siteSlug}`;
      if (formLimiter.isBlocked(limitKey)) {
        res.set('Retry-After', String(Math.ceil(FORM_LIMIT_WINDOW_MS / 1000)));
        return done(false, 'Zu viele Nachrichten von hier. Bitte in einigen Minuten erneut versuchen.');
      }
      // Zaehlt JEDEN Versuch (nicht nur fehlgeschlagene) -- anders als die Login-Sperre oben geht
      // es hier um eine Mengenbremse, nicht ums Bremsen von Rateversuchen.
      formLimiter.recordFailure(limitKey);

      const body = req.body || {};
      // Honeypot: verstecktes Feld, das echte Besucher nie ausfuellen (siehe Formular-Baustein in
      // sites/agents/README-sites.md / Starter-Snippet). Nicht leer -> wie Erfolg antworten (dem
      // Bot nichts verraten), aber NICHTS versenden.
      if (typeof body._hp === 'string' && body._hp.trim() !== '') return done(true);

      const tokenCheck = formTokens.verify(req.siteSlug, typeof body._ft === 'string' ? body._ft : '');
      if (!tokenCheck.ok) return done(false, 'Formular abgelaufen — bitte die Seite neu laden und erneut senden.');

      const name = lineField(body.name, FORM_NAME_MAX);
      const email = lineField(body.email, FORM_EMAIL_MAX);
      const subjectField = lineField(body.subject, FORM_SUBJECT_MAX);
      const message = textField(body.message, FORM_MESSAGE_MAX);
      if (!message) return done(false, 'Bitte eine Nachricht eingeben.');
      if (email && !EMAIL_RE.test(email)) return done(false, 'Bitte eine gültige E-Mail-Adresse angeben.');

      // T-S1 (Tiefe-Audit T2): das Postfach hängt an der siteId der Website, nicht am Slug -- ein
      // Slug ohne siteId (Registry vor dieser Änderung, noch nicht migriert) fällt auf den Slug
      // zurück, wie bisher.
      const siteId = entry.siteId || req.siteSlug;

      // Zuerst ablegen, dann mailen: faellt der Konnektor aus, liegt die Nachricht im Postfach
      // (sites-admin) und der Besucher bekommt trotzdem eine Bestaetigung.
      const storedId = inbox.storeMessage(INBOX_DIR, siteId, { name, email, subject: subjectField, message });

      const subject = `Kontaktformular ${req.siteSlug}${subjectField ? ': ' + subjectField : ''}`;
      const text = [name ? `Name: ${name}` : null, email ? `E-Mail: ${email}` : null, '', message]
        .filter((l) => l !== null)
        .join('\n');

      let result;
      try {
        result = await mailer({ app: 'sites', to: [cf.to], subject, text, replyTo: email || undefined });
      } catch (err) {
        result = { ok: false, reason: String(err && err.message) };
      }
      const sent = !!(result && result.ok);
      inbox.setMailStatus(INBOX_DIR, siteId, storedId, sent);
      if (!sent) {
        console.error('sites: Kontaktformular-Versand fehlgeschlagen', req.siteSlug, result && result.reason, storedId ? '(im Postfach abgelegt)' : '(NICHT abgelegt)');
        if (!storedId) return done(false, 'Nachricht konnte gerade nicht gesendet werden. Bitte später erneut versuchen.');
      }
      return done(true);
    }
  );

  const publicStatic = { extensions: ['html'], maxAge: '5m', redirect: true };
  // Passwortgeschuetzte Inhalte duerfen nicht im Browser-Cache eines geteilten Rechners liegen
  // bleiben (Audit 2026-09-21, N13). Express/send setzt Cache-Control nur, wenn noch keiner da ist.
  const protectedStatic = {
    extensions: ['html'],
    redirect: true,
    cacheControl: false,
    setHeaders: (res) => res.setHeader('Cache-Control', 'private, no-store'),
  };
  app.use((req, res, next) => {
    const options = req.siteProtected ? protectedStatic : publicStatic;
    express.static(req.siteDir, options)(req, res, next);
  });

  // Re-Audit R4/S4: die Starter bauen eine eigene 404.html -- die bekommt der Besucher jetzt (mit
  // Status 404), statt nur "Not found" als Text. Nur wenn eine Site aufgeloest wurde (req.siteDir)
  // und die Datei wirklich eine Datei ist; Cache-Regeln wie beim statischen Ausliefern oben.
  app.use((req, res) => {
    if (req.siteDir && (req.method === 'GET' || req.method === 'HEAD')) {
      const notFoundPage = path.join(req.siteDir, '404.html');
      let isFile = false;
      try {
        isFile = fs.statSync(notFoundPage).isFile();
      } catch { /* keine eigene 404-Seite */ }
      if (isFile) {
        res.set('Cache-Control', req.siteProtected ? 'private, no-store' : 'public, max-age=300');
        return res.status(404).sendFile(notFoundPage, (err) => {
          if (err && !res.headersSent) res.status(404).type('text/plain').send('Not found');
        });
      }
    }
    res.status(404).send('Not found');
  });

  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error(err);
    res.status(500).type('text/plain').send('Interner Fehler');
  });

  return Object.assign(app, { siteSuffix: SITE_SUFFIX, limiter, verifyCache, formLimiter, formTokens });
}

module.exports = { createApp, LIMIT_WINDOW_MS, LIMIT_MAX_FAILURES, FORM_LIMIT_WINDOW_MS, FORM_LIMIT_MAX };
