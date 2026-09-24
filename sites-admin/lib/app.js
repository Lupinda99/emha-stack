'use strict';
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isValidSlug, loadRegistry, getEntry, saveRegistry } = require('./registry');
const { hashPassword } = require('./auth');
const { normalizeHost, isValidDomainHost, isOwnDomain, counterpartHost, domainOwner } = require('./domain');
const { createDnsVerifier } = require('./dns-verify');
const { readZip, ALLOWED_EXT } = require('./zip');
const { publishVersion, rollbackVersion } = require('./publish');

// Site-Passwoerter sind der einzige Schutz einer Kundensite; 4 Zeichen waren in Stunden
// durchprobiert (Audit 2026-09-21, M1). Die UI generiert ohnehin 16 Zeichen.
const PASSWORD_MIN = 12;
const PASSWORD_MAX = 200;
const PASSWORD_ERROR = `Passwort muss ${PASSWORD_MIN}-${PASSWORD_MAX} Zeichen haben.`;
const SLUG_ERROR = 'Adresse muss mit a-z oder 0-9 beginnen und aus a-z, 0-9 und - bestehen (2-63 Zeichen).';
const DOMAIN_ERROR = 'Bitte einen gültigen Domainnamen angeben (z. B. www.kunde.de).';

// Kontaktformular (Ziel 2)
const CONTACT_EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
const CONTACT_REDIRECT_MAX = 300;

// ZIP-Upload (Ziel 3): Grenzen fuer Groesse/Anzahl -- Astro-dist-Ordner liegen ueblicherweise im
// niedrigen einstelligen MB-Bereich, das laesst grosszuegig Luft fuer Bildmaterial.
const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 5000;
const MAX_ZIP_ENTRY_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 300 * 1024 * 1024;

function validateLabel(label) {
  return typeof label === 'string' && label.trim().length >= 1 && label.trim().length <= 200;
}

function validatePassword(password) {
  return typeof password === 'string' && password.length >= PASSWORD_MIN && password.length <= PASSWORD_MAX;
}

// Authentik sendet UTF-8-Werte, Node dekodiert Header aber als latin1 (gleiche Korrektur wie
// convert/server.js und share/server.js).
function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, 'latin1').toString('utf8') : '';
}

function createApp(opts = {}) {
  const DATA_DIR = opts.dataDir || process.env.DATA_DIR || '/data/sites';
  const DOMAIN = opts.domain || process.env.DOMAIN || 'localhost';
  const SITE_SUFFIX = opts.siteSuffix || process.env.SITE_DOMAIN_SUFFIX || `.sites.${DOMAIN}`;
  const INTERNAL_SECRET = opts.internalSecret ?? (process.env.INTERNAL_SECRET || '');
  const dnsVerifier = opts.dnsVerifier || createDnsVerifier();

  const app = express();
  app.disable('x-powered-by');

  app.get('/healthz', (req, res) => res.status(200).send('ok'));

  // --- Interne Aufruf-Sperre ---
  // Dieser Dienst vertraut den X-Authentik-*-Headern, die Caddy nach bestandener forward_auth setzt.
  // Alles im web-Netz koennte den Container sonst direkt erreichen und die Pruefung umgehen. Caddy
  // stempelt daher jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt nichts
  // durch (fail-closed, auch wenn das Secret aus Versehen leer waere).
  app.use((req, res, next) => {
    const got = Buffer.from(req.header('X-Internal-Auth') || '');
    const want = Buffer.from(INTERNAL_SECRET);
    if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      return res.status(403).type('text/plain').send('Forbidden');
    }
    next();
  });
  // Body-Parser erst hinter der Sperre (Bauregel 13): ein Aufruf ohne Secret wird abgewiesen,
  // bevor irgendetwas aus seinem Body gelesen wird.
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/me', (req, res) => {
    res.json({
      name: headerUtf8(req, 'X-Authentik-Name'),
      email: headerUtf8(req, 'X-Authentik-Email'),
      // Ohne fuehrenden Punkt -- das ist die Form, die im Adress-Feld-Label angezeigt wird
      // ("Adresse (sites.kunde.de)"), nicht die Form, mit der ein Link zusammengesetzt wird.
      siteSuffix: SITE_SUFFIX.replace(/^\./, ''),
      passwordMin: PASSWORD_MIN,
    });
  });

  function toApiClient(slug, entry) {
    const cd = entry.customDomain;
    const cf = entry.contactForm;
    const pub = entry.publish;
    return {
      slug,
      label: entry.label || slug,
      createdAt: entry.createdAt || null,
      hasPassword: !!entry.passwordHash,
      link: `https://${slug}${SITE_SUFFIX}`,
      dnsTarget: `${slug}${SITE_SUFFIX}`,
      customDomain: cd
        ? {
            host: cd.host,
            hostVerified: !!cd.hostVerified,
            hostVerifiedAt: cd.hostVerifiedAt || null,
            redirectHost: cd.redirectHost || null,
            redirectVerified: !!cd.redirectVerified,
            redirectVerifiedAt: cd.redirectVerifiedAt || null,
          }
        : null,
      contactForm: cf ? { enabled: !!cf.enabled, to: cf.to || null, redirectTo: cf.redirectTo || null } : null,
      publish: pub ? { current: pub.current, versions: Array.isArray(pub.versions) ? pub.versions : [] } : null,
    };
  }

  app.get('/api/clients', (req, res) => {
    const registry = loadRegistry(DATA_DIR);
    const list = Object.keys(registry)
      .filter((slug) => getEntry(registry, slug))
      .map((slug) => toApiClient(slug, registry[slug]))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.json(list);
  });

  // Validierung als eigener, ablehnender Schritt vor dem Anlegen -- nicht in eine best-effort-
  // Funktion verwoben, die einen ungueltigen Wert nur protokolliert und trotzdem weiterspeichert.
  app.post('/api/clients', (req, res) => {
    const { slug, label, password } = req.body || {};
    if (!isValidSlug(slug)) {
      return res.status(400).json({ error: SLUG_ERROR });
    }
    if (!validateLabel(label)) {
      return res.status(400).json({ error: 'Label darf nicht leer sein.' });
    }
    if (password !== undefined && password !== '' && !validatePassword(password)) {
      return res.status(400).json({ error: PASSWORD_ERROR });
    }
    const registry = loadRegistry(DATA_DIR);
    if (Object.hasOwn(registry, slug)) {
      return res.status(409).json({ error: 'Dieser Slug ist bereits vergeben.' });
    }
    const entry = {
      label: label.trim(),
      createdAt: new Date().toISOString(),
      passwordHash: password ? hashPassword(password) : null,
    };
    fs.mkdirSync(path.join(DATA_DIR, slug), { recursive: true });
    registry[slug] = entry;
    saveRegistry(DATA_DIR, registry);
    res.status(201).json(toApiClient(slug, entry));
  });

  // Slug-Pruefung auch hier als eigener Schritt VOR dem Registry-Zugriff: `__proto__` oder
  // `constructor` als :slug duerfen nie bis zu registry[slug] kommen (Audit 2026-09-21, N5).
  app.patch('/api/clients/:slug', (req, res) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const registry = loadRegistry(DATA_DIR);
    const entry = getEntry(registry, slug);
    if (!entry) return res.status(404).json({ error: 'Unbekannter Kunde.' });

    const body = req.body || {};
    if (!('password' in body)) {
      return res.status(400).json({ error: 'Ungueltige Anfrage.' });
    }
    const { password } = body;
    if (password === null || password === '') {
      entry.passwordHash = null;
    } else if (validatePassword(password)) {
      entry.passwordHash = hashPassword(password);
    } else {
      return res.status(400).json({ error: PASSWORD_ERROR });
    }
    saveRegistry(DATA_DIR, registry);
    res.json(toApiClient(slug, entry));
  });

  app.delete('/api/clients/:slug', (req, res) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const registry = loadRegistry(DATA_DIR);
    if (!getEntry(registry, slug)) return res.status(404).json({ error: 'Unbekannter Kunde.' });
    delete registry[slug];
    saveRegistry(DATA_DIR, registry);
    // slug ist durch isValidSlug auf [a-z0-9][a-z0-9-]{1,62} geprueft -- kein Pfad-Traversal
    // ueber diesen Join moeglich.
    fs.rmSync(path.join(DATA_DIR, slug), { recursive: true, force: true });
    res.status(204).end();
  });

  // --- Ziel 1: eigene Kundendomain --------------------------------------------------------------
  // Validierung als eigener, ablehnender Schritt VOR dem Speichern (Bauregel 16): Format, eigene
  // Domain/Subdomain ausgeschlossen, nicht anderswo vergeben. Jede Aenderung setzt die Pruef-Marken
  // zurueck -- "aktiv" wird eine Domain erst wieder nach einer erneuten, erfolgreichen DNS-Pruefung
  // (derselbe Grundsatz wie bei einem geaenderten Mailserver in settings/lib/validate.js).
  app.post('/api/clients/:slug/domain', (req, res) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const registry = loadRegistry(DATA_DIR);
    const entry = getEntry(registry, slug);
    if (!entry) return res.status(404).json({ error: 'Unbekannter Kunde.' });

    const host = normalizeHost(req.body && req.body.host);
    if (!isValidDomainHost(host)) return res.status(400).json({ error: DOMAIN_ERROR });
    if (isOwnDomain(host, DOMAIN)) {
      return res.status(400).json({ error: 'Das ist die eigene Basisdomain (oder eine Unterdomain davon) -- dafür gibt es schon eigene Adressen.' });
    }
    const owner = domainOwner(registry, host, slug);
    if (owner) return res.status(409).json({ error: 'Diese Domain ist bereits bei einem anderen Kunden hinterlegt.' });

    const withRedirect = req.body && req.body.withRedirect === true;
    let redirectHost = null;
    if (withRedirect) {
      redirectHost = counterpartHost(host);
      if (!isValidDomainHost(redirectHost) || isOwnDomain(redirectHost, DOMAIN)) {
        return res.status(400).json({ error: DOMAIN_ERROR });
      }
      const redirectOwner = domainOwner(registry, redirectHost, slug);
      if (redirectOwner) return res.status(409).json({ error: 'Die Gegenstück-Domain (www/Apex) ist bereits bei einem anderen Kunden hinterlegt.' });
    }

    entry.customDomain = {
      host,
      hostVerified: false,
      hostVerifiedAt: null,
      redirectHost,
      redirectVerified: false,
      redirectVerifiedAt: null,
      createdAt: new Date().toISOString(),
    };
    saveRegistry(DATA_DIR, registry);
    res.status(201).json(toApiClient(slug, entry));
  });

  app.delete('/api/clients/:slug/domain', (req, res) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const registry = loadRegistry(DATA_DIR);
    const entry = getEntry(registry, slug);
    if (!entry) return res.status(404).json({ error: 'Unbekannter Kunde.' });
    entry.customDomain = null;
    saveRegistry(DATA_DIR, registry);
    res.json(toApiClient(slug, entry));
  });

  // DNS-Pruefung per Knopf: prueft CNAME (Regelfall fuer eine www-Subdomain) bzw. A-Eintrag auf die
  // aktuelle Server-IP (Regelfall fuer eine Apex-Domain, die kein CNAME erlaubt) -- fuer host UND,
  // falls hinterlegt, redirectHost unabhaengig voneinander. Erst danach gilt die jeweilige Domain
  // im Ask-Endpunkt/Routing als vorhanden (sites/lib/registry.js `findCustomDomain`).
  app.post('/api/clients/:slug/domain/verify', async (req, res) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const registry = loadRegistry(DATA_DIR);
    const entry = getEntry(registry, slug);
    if (!entry) return res.status(404).json({ error: 'Unbekannter Kunde.' });
    const cd = entry.customDomain;
    if (!cd || !cd.host) return res.status(400).json({ error: 'Keine Domain hinterlegt.' });

    const target = `${slug}${SITE_SUFFIX}`;
    const now = new Date().toISOString();
    const hostResult = await dnsVerifier.verifyHost(cd.host, target, DOMAIN);
    cd.hostVerified = hostResult.ok;
    cd.hostVerifiedAt = hostResult.ok ? now : cd.hostVerifiedAt;

    let redirectResult = null;
    if (cd.redirectHost) {
      redirectResult = await dnsVerifier.verifyHost(cd.redirectHost, target, DOMAIN);
      cd.redirectVerified = redirectResult.ok;
      cd.redirectVerifiedAt = redirectResult.ok ? now : cd.redirectVerifiedAt;
    }
    saveRegistry(DATA_DIR, registry);

    let referenceIp = null;
    try {
      referenceIp = await dnsVerifier.referenceIp(DOMAIN);
    } catch {
      referenceIp = null;
    }
    res.json({
      client: toApiClient(slug, entry),
      host: { value: cd.host, ...hostResult },
      redirect: cd.redirectHost ? { value: cd.redirectHost, ...redirectResult } : null,
      referenceIp,
      target,
    });
  });

  // --- Ziel 2: Kontaktformular ueber den Mail-Konnektor -------------------------------------------
  app.post('/api/clients/:slug/contact-form', (req, res) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const registry = loadRegistry(DATA_DIR);
    const entry = getEntry(registry, slug);
    if (!entry) return res.status(404).json({ error: 'Unbekannter Kunde.' });

    const body = req.body || {};
    const enabled = body.enabled === true;
    const to = typeof body.to === 'string' ? body.to.trim().toLowerCase() : '';
    let redirectTo = typeof body.redirectTo === 'string' ? body.redirectTo.trim() : '';
    if (enabled) {
      if (!CONTACT_EMAIL_RE.test(to) || to.length > 254) {
        return res.status(400).json({ error: 'Bitte eine gültige Empfänger-Adresse angeben.' });
      }
      if (redirectTo) {
        // Nur ein Pfad auf der eigenen Site -- kein Protokoll, kein "//" am Anfang (sonst
        // protokollrelativer Sprung zu einer fremden Seite ueber den eigenen Redirect).
        if (!redirectTo.startsWith('/') || redirectTo.startsWith('//') || redirectTo.length > CONTACT_REDIRECT_MAX) {
          return res.status(400).json({ error: 'Danke-Seite muss ein Pfad auf der eigenen Website sein, z. B. /danke.html.' });
        }
      } else {
        redirectTo = null;
      }
    }
    entry.contactForm = { enabled, to: enabled ? to : entry.contactForm?.to || null, redirectTo };
    saveRegistry(DATA_DIR, registry);
    res.status(201).json(toApiClient(slug, entry));
  });

  app.delete('/api/clients/:slug/contact-form', (req, res) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const registry = loadRegistry(DATA_DIR);
    const entry = getEntry(registry, slug);
    if (!entry) return res.status(404).json({ error: 'Unbekannter Kunde.' });
    entry.contactForm = null;
    saveRegistry(DATA_DIR, registry);
    res.json(toApiClient(slug, entry));
  });

  // --- Ziel 3: Website als ZIP veroeffentlichen -----------------------------------------------
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_ZIP_BYTES, files: 1 },
  });
  function uploadZip(req, res, next) {
    upload.single('zip')(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        const text = err.code === 'LIMIT_FILE_SIZE'
          ? `Archiv darf höchstens ${Math.floor(MAX_ZIP_BYTES / 1024 / 1024)} MB groß sein.`
          : err.code === 'LIMIT_UNEXPECTED_FILE' ? 'Unerwartetes Feld im Upload (erwartet: "zip").'
          : 'Upload fehlgeschlagen.';
        return res.status(400).json({ error: text });
      }
      return res.status(400).json({ error: 'Upload fehlgeschlagen.' });
    });
  }

  app.post('/api/clients/:slug/publish', uploadZip, (req, res) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const registry = loadRegistry(DATA_DIR);
    const entry = getEntry(registry, slug);
    if (!entry) return res.status(404).json({ error: 'Unbekannter Kunde.' });
    if (!req.file || !req.file.buffer || !req.file.buffer.length) {
      return res.status(400).json({ error: 'Keine ZIP-Datei hochgeladen (Feld "zip").' });
    }

    // Validierung (Zip-Slip, Symlinks, Groesse, Dateityp) komplett VOR dem Persistieren -- nichts
    // landet auf der Platte, solange nicht das gesamte Archiv geprueft ist (Bauregel 16).
    let files;
    try {
      files = readZip(req.file.buffer, {
        maxEntries: MAX_ZIP_ENTRIES,
        maxTotalBytes: MAX_ZIP_TOTAL_BYTES,
        maxEntryBytes: MAX_ZIP_ENTRY_BYTES,
        allowedExt: ALLOWED_EXT,
      });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    let publish;
    try {
      publish = publishVersion(DATA_DIR, slug, files, entry);
    } catch (err) {
      console.error('sites-admin: Veroeffentlichen fehlgeschlagen', slug, err);
      return res.status(500).json({ error: 'Veröffentlichen fehlgeschlagen.' });
    }
    entry.publish = publish;
    saveRegistry(DATA_DIR, registry);
    res.status(201).json(toApiClient(slug, entry));
  });

  app.post('/api/clients/:slug/publish/rollback', (req, res) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const registry = loadRegistry(DATA_DIR);
    const entry = getEntry(registry, slug);
    if (!entry) return res.status(404).json({ error: 'Unbekannter Kunde.' });
    const version = Number(req.body && req.body.version);
    if (!Number.isInteger(version) || version < 1) return res.status(400).json({ error: 'Ungültige Version.' });

    let publish;
    try {
      publish = rollbackVersion(DATA_DIR, slug, entry, version);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.status ? err.message : 'Zurücksetzen fehlgeschlagen.' });
    }
    entry.publish = publish;
    saveRegistry(DATA_DIR, registry);
    res.json(toApiClient(slug, entry));
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Ein Client-Fehler (z. B. kaputtes JSON aus express.json, status 400) bleibt ein 4xx; alles
  // andere wird zu 500 ohne interne Details.
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error(err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    res.status(status).json({ error: status === 500 ? 'Interner Fehler.' : 'Ungültige Anfrage.' });
  });

  return app;
}

module.exports = { createApp, validatePassword, validateLabel, PASSWORD_MIN, PASSWORD_MAX };
