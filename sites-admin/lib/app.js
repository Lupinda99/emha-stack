'use strict';
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isValidSlug, loadRegistry, getEntry, withRegistry, cleanupStaleTmp, ensureSiteIds } = require('./registry');
const { hashPassword } = require('./auth');
const { normalizeHost, isValidDomainHost, isOwnDomain, counterpartHost, domainOwner } = require('./domain');
const { createDnsVerifier } = require('./dns-verify');
const { readZip, ALLOWED_EXT } = require('./zip');
const { publishVersion, rollbackVersion } = require('./publish');
const trash = require('./trash');
const inbox = require('./inbox');
const { appendLog, readLog } = require('./audit-log');
const { headerUtf8 } = require('@emha/stack-core/http');

const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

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

// Wirft eine Route innerhalb von withRegistry() einen Fehler mit .status (z. B. "Kunde nicht
// gefunden" -> 404, "Slug vergeben" -> 409), landet sie hier als klare Antwort. loadRegistry()
// wirft bei einer kaputten Registry ebenfalls mit .status (503) -- derselbe Pfad greift dann
// automatisch mit. Alles andere (Tippfehler, kaputte Erwartung) geht an die zentrale
// Fehlerbehandlung am Dateiende.
// Wer hat's getan -- fürs Protokoll und den Papierkorb (Authentik-Header, UTF-8 dekodiert).
function actor(req) {
  return headerUtf8(req, 'X-Authentik-Username') || headerUtf8(req, 'X-Authentik-Email') || null;
}

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}
function respondRegistryError(res, next, err) {
  if (Number.isInteger(err.status)) return res.status(err.status).json({ error: err.message });
  return next(err);
}

function createApp(opts = {}) {
  const DATA_DIR = opts.dataDir || process.env.DATA_DIR || '/data/sites';
  // Review-Nachbesserung (MITTEL): eine ".tmp-<pid>-<ts>"-Datei von einem Absturz mitten in
  // saveRegistry() (zwischen Schreiben und rename) blockiert sonst dauerhaft Platz. Einmal beim
  // Start, nicht bei jedem Zugriff.
  cleanupStaleTmp(DATA_DIR);
  const DOMAIN = opts.domain || process.env.DOMAIN || 'localhost';
  const SITE_SUFFIX = opts.siteSuffix || process.env.SITE_DOMAIN_SUFFIX || `.sites.${DOMAIN}`;
  const INTERNAL_SECRET = opts.internalSecret ?? (process.env.INTERNAL_SECRET || '');
  const dnsVerifier = opts.dnsVerifier || createDnsVerifier();
  const INBOX_DIR = opts.inboxDir || path.join(DATA_DIR, inbox.INBOX_DIRNAME);
  const log = (req, action, slug, detail) => appendLog(DATA_DIR, { action, slug, by: req ? actor(req) : 'system', detail });

  // T-S1 (Postfach an Website-ID statt an den Slug binden, siehe registry.js/trash.js/inbox.js):
  // erst fehlende siteIds nachtragen (Registry, dann Papierkorb -- die Migration der Postfach-
  // Ordner braucht beide), dann die alten, nach Slug benannten Postfach-Ordner umbenennen. Einmal
  // beim Start, nicht bei jedem Zugriff -- wie cleanupStaleTmp() oben.
  if (opts.migrateSiteIds !== false) {
    ensureSiteIds(DATA_DIR);
    trash.ensureSiteIds(DATA_DIR);
    inbox.migrateFoldersToSiteIds(DATA_DIR, INBOX_DIR);
  }

  // Papierkorb (30 Tage) und Postfach (90 Tage) aufräumen: einmal beim Start, dann stündlich.
  // unref(), damit ein Test-Server ohne Timer-Abbau beenden kann.
  function sweep() {
    try {
      for (const item of trash.purgeExpiredTrash(DATA_DIR)) {
        // Seit T-S1 hängt das Postfach an der siteId, nicht mehr am Slug -- die alte "reused"-
        // Prüfung (nur löschen, wenn der Slug nicht inzwischen neu vergeben ist) ist damit
        // hinfällig: eine neu angelegte Website bekommt IMMER eine frische siteId, kann also nie
        // denselben Postfach-Ordner wie die gelöschte alte Website treffen (Tiefe-Audit T2,
        // Befund 1 -- vorher löschte der Sweep sonst das Postfach der neu vergebenen Adresse).
        const id = (item.entry && item.entry.siteId) || item.slug;
        inbox.deleteAllForSlug(INBOX_DIR, id);
        log(null, 'endgueltig-geloescht', item.slug, 'Papierkorb-Frist abgelaufen');
      }
      inbox.purgeExpiredMessages(INBOX_DIR);
    } catch (err) {
      console.error('sites-admin: Aufräumen fehlgeschlagen', err);
    }
  }
  if (opts.sweep !== false) {
    sweep();
    setInterval(sweep, SWEEP_INTERVAL_MS).unref();
  }

  const app = express();

  // Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).

  app.use(require('@emha/stack-core/http').apiPathGuard());

  // CSRF-Sperre (Audit-Nachprüfung 2026-12-02, B4/B5): das SSO-Cookie gilt für die ganze Basisdomain,

  // eine Kundenseite unter *.sites.<domain> ist „same-site“ und könnte sonst schreibende Anfragen mit

  // dem Cookie eines Mitarbeiters auslösen. Dienst-Aufrufe ohne Browser-Kopfzeilen gehen durch.

  app.use(require('@emha/stack-core/same-origin').sameOriginGuard);
  app.disable('x-powered-by');

  app.get('/healthz', (req, res) => res.status(200).send('ok'));

  // --- Interne Aufruf-Sperre ---
  // Dieser Dienst vertraut den X-Authentik-*-Headern, die Caddy nach bestandener forward_auth setzt.
  // Alles im Netz `edge` (Caddy und alle Apps) koennte den Container sonst direkt erreichen und die Pruefung umgehen. Caddy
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
      // T-S1: das Postfach hängt an der siteId, nicht am Slug (Kopfkommentar oben).
      inbox: inbox.summarize(INBOX_DIR, entry.siteId || slug),
    };
  }

  app.get('/api/clients', (req, res, next) => {
    let registry;
    try {
      registry = loadRegistry(DATA_DIR);
    } catch (err) {
      return respondRegistryError(res, next, err);
    }
    const list = Object.keys(registry)
      .filter((slug) => getEntry(registry, slug))
      .map((slug) => toApiClient(slug, registry[slug]))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    res.json(list);
  });

  // Validierung als eigener, ablehnender Schritt vor dem Anlegen -- nicht in eine best-effort-
  // Funktion verwoben, die einen ungueltigen Wert nur protokolliert und trotzdem weiterspeichert.
  app.post('/api/clients', async (req, res, next) => {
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
    try {
      const entry = await withRegistry(DATA_DIR, (registry) => {
        // Die Pruefung "schon vergeben" laeuft auf der FRISCH geladenen Registry innerhalb der
        // Sperre -- sonst koennten zwei gleichzeitige Anfragen fuer denselben Slug beide die
        // Pruefung bestehen (A7-Audit: Sperre gegen parallele Schreiber).
        if (Object.hasOwn(registry, slug)) throw fail(409, 'Dieser Slug ist bereits vergeben.');
        const e = {
          label: label.trim(),
          createdAt: new Date().toISOString(),
          passwordHash: password ? hashPassword(password) : null,
          // T-S1: eigene, dauerhafte ID für das Postfach -- überlebt Papierkorb/Wiederherstellen
          // und bindet das Postfach an DIESE Website, nicht an den (wiederverwendbaren) Slug.
          siteId: crypto.randomUUID(),
        };
        fs.mkdirSync(path.join(DATA_DIR, slug), { recursive: true });
        registry[slug] = e;
        return e;
      });
      log(req, 'angelegt', slug, entry.passwordHash ? 'mit Passwortschutz' : null);
      res.status(201).json(toApiClient(slug, entry));
    } catch (err) {
      respondRegistryError(res, next, err);
    }
  });

  // Slug-Pruefung auch hier als eigener Schritt VOR dem Registry-Zugriff: `__proto__` oder
  // `constructor` als :slug duerfen nie bis zu registry[slug] kommen (Audit 2026-09-21, N5).
  app.patch('/api/clients/:slug', async (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const body = req.body || {};
    if (!('password' in body)) {
      return res.status(400).json({ error: 'Ungueltige Anfrage.' });
    }
    const { password } = body;
    if (!(password === null || password === '') && password !== undefined && !validatePassword(password)) {
      return res.status(400).json({ error: PASSWORD_ERROR });
    }
    try {
      const entry = await withRegistry(DATA_DIR, (registry) => {
        const e = getEntry(registry, slug);
        if (!e) throw fail(404, 'Unbekannter Kunde.');
        if (password === null || password === '') {
          e.passwordHash = null;
        } else {
          e.passwordHash = hashPassword(password);
        }
        return e;
      });
      log(req, entry.passwordHash ? 'passwort-gesetzt' : 'passwort-entfernt', slug);
      res.json(toApiClient(slug, entry));
    } catch (err) {
      respondRegistryError(res, next, err);
    }
  });

  // Löschen = in den Papierkorb (Re-Audit R4/S4). Der Server verlangt die Bestätigung selbst
  // (`confirm` = Slug im Body), nicht nur der Dialog im Browser. Ordner-Umzug und Registry-Änderung
  // laufen unter derselben Sperre; schlägt das Speichern der Registry danach fehl, wird der Ordner
  // zurückgeholt -- die Site bleibt dann unverändert online.
  app.delete('/api/clients/:slug', async (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    if (!req.body || req.body.confirm !== slug) {
      return res.status(400).json({ error: 'Zum Löschen die Adresse (Slug) als Bestätigung mitschicken.' });
    }
    let trashId = null;
    try {
      await withRegistry(DATA_DIR, (registry) => {
        const e = getEntry(registry, slug);
        if (!e) throw fail(404, 'Unbekannter Kunde.');
        trashId = trash.moveToTrash(DATA_DIR, slug, e, { by: actor(req) });
        delete registry[slug];
      });
    } catch (err) {
      if (trashId) {
        try { trash.restoreFolder(DATA_DIR, trashId); } catch (e2) { console.error('sites-admin: Rückholen nach Fehler gescheitert', slug, e2); }
      }
      return respondRegistryError(res, next, err);
    }
    log(req, 'papierkorb', slug, '30 Tage wiederherstellbar');
    res.status(204).end();
  });

  // --- Papierkorb ---------------------------------------------------------------------------------
  app.get('/api/trash', (req, res) => {
    const items = trash.listTrash(DATA_DIR).map((t) => ({
      id: t.id,
      slug: t.slug,
      label: (t.entry && t.entry.label) || t.slug,
      deletedAt: t.deletedAt,
      deletedBy: t.deletedBy,
      purgeAfter: t.purgeAfter,
      customDomain: t.entry && t.entry.customDomain ? t.entry.customDomain.host : null,
    }));
    res.json(items);
  });

  // Nur wenn Adresse UND (falls vorhanden) eigene Domain noch frei sind -- sonst 409 statt stiller
  // Übernahme einer inzwischen anders vergebenen Adresse.
  app.post('/api/trash/:id/restore', async (req, res, next) => {
    const id = req.params.id;
    if (!trash.isValidTrashId(id)) return res.status(400).json({ error: 'Ungültiger Papierkorb-Eintrag.' });
    let item;
    try {
      item = await withRegistry(DATA_DIR, (registry) => {
        const t = trash.readTrashItem(DATA_DIR, id);
        if (!t) throw fail(404, 'Nicht im Papierkorb.');
        if (Object.hasOwn(registry, t.slug)) throw fail(409, 'Diese Adresse ist inzwischen neu vergeben -- Wiederherstellen nicht möglich.');
        const cd = t.entry && t.entry.customDomain;
        if (cd && cd.host && domainOwner(registry, cd.host, t.slug)) throw fail(409, 'Die eigene Domain ist inzwischen bei einer anderen Website hinterlegt.');
        if (cd && cd.redirectHost && domainOwner(registry, cd.redirectHost, t.slug)) throw fail(409, 'Die Gegenstück-Domain ist inzwischen bei einer anderen Website hinterlegt.');
        trash.restoreFolder(DATA_DIR, id);
        registry[t.slug] = { ...t.entry, restoredAt: new Date().toISOString() };
        return t;
      });
    } catch (err) {
      return respondRegistryError(res, next, err);
    }
    log(req, 'wiederhergestellt', item.slug);
    res.json({ slug: item.slug });
  });

  app.delete('/api/trash/:id', (req, res) => {
    const id = req.params.id;
    if (!trash.isValidTrashId(id)) return res.status(400).json({ error: 'Ungültiger Papierkorb-Eintrag.' });
    const item = trash.readTrashItem(DATA_DIR, id);
    if (!item) return res.status(404).json({ error: 'Nicht im Papierkorb.' });
    if (!req.body || req.body.confirm !== item.slug) {
      return res.status(400).json({ error: 'Zum endgültigen Löschen die Adresse (Slug) als Bestätigung mitschicken.' });
    }
    trash.purgeTrashItem(DATA_DIR, id);
    // T-S1: das Postfach hängt an der siteId dieses (gelöschten) Eintrags, nie an der aktuell im
    // Slug vergebenen Website -- die frühere "reused"-Prüfung (nur löschen, wenn die Adresse nicht
    // inzwischen neu vergeben ist) ist damit hinfällig, siehe Kopfkommentar bei sweep() oben.
    inbox.deleteAllForSlug(INBOX_DIR, (item.entry && item.entry.siteId) || item.slug);
    log(req, 'endgueltig-geloescht', item.slug);
    res.status(204).end();
  });

  // --- Protokoll ----------------------------------------------------------------------------------
  app.get('/api/log', (req, res) => {
    const slug = typeof req.query.slug === 'string' && req.query.slug ? req.query.slug : null;
    if (slug && !isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    res.json(readLog(DATA_DIR, { slug, limit: 200 }));
  });

  // --- Kontaktformular-Postfach -------------------------------------------------------------------
  // T-S1: das Postfach hängt an der siteId der (lebenden) Website, nicht am Slug -- erst den
  // Eintrag nachschlagen, dann dessen siteId als Ordnername verwenden (Kopfkommentar oben bei
  // sweep()). Ein Slug ohne lebenden Eintrag (unbekannt oder im Papierkorb) liefert 404 statt
  // versehentlich einen fremden Ordner zu treffen.
  function inboxIdFor(slug, res, next) {
    let entry;
    try {
      entry = getEntry(loadRegistry(DATA_DIR), slug);
    } catch (err) {
      respondRegistryError(res, next, err);
      return undefined;
    }
    if (!entry) {
      res.status(404).json({ error: 'Unbekannter Kunde.' });
      return undefined;
    }
    return entry.siteId || slug;
  }

  app.get('/api/clients/:slug/inbox', (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const id = inboxIdFor(slug, res, next);
    if (id === undefined) return;
    res.json(inbox.listMessages(INBOX_DIR, id));
  });

  app.post('/api/clients/:slug/inbox/:id/read', (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const id = inboxIdFor(slug, res, next);
    if (id === undefined) return;
    const msg = inbox.markRead(INBOX_DIR, id, req.params.id, actor(req));
    if (!msg) return res.status(404).json({ error: 'Nachricht nicht gefunden.' });
    res.json(msg);
  });

  app.delete('/api/clients/:slug/inbox/:id', (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const id = inboxIdFor(slug, res, next);
    if (id === undefined) return;
    if (!inbox.deleteMessage(INBOX_DIR, id, req.params.id)) return res.status(404).json({ error: 'Nachricht nicht gefunden.' });
    log(req, 'nachricht-geloescht', slug);
    res.status(204).end();
  });

  // --- Ziel 1: eigene Kundendomain --------------------------------------------------------------
  // Validierung als eigener, ablehnender Schritt VOR dem Speichern (Bauregel 16): Format, eigene
  // Domain/Subdomain ausgeschlossen, nicht anderswo vergeben. Jede Aenderung setzt die Pruef-Marken
  // zurueck -- "aktiv" wird eine Domain erst wieder nach einer erneuten, erfolgreichen DNS-Pruefung
  // (derselbe Grundsatz wie bei einem geaenderten Mailserver in settings/lib/validate.js).
  app.post('/api/clients/:slug/domain', async (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });

    const host = normalizeHost(req.body && req.body.host);
    if (!isValidDomainHost(host)) return res.status(400).json({ error: DOMAIN_ERROR });
    if (isOwnDomain(host, DOMAIN)) {
      return res.status(400).json({ error: 'Das ist die eigene Basisdomain (oder eine Unterdomain davon) -- dafür gibt es schon eigene Adressen.' });
    }
    const withRedirect = req.body && req.body.withRedirect === true;
    let redirectHost = null;
    if (withRedirect) {
      redirectHost = counterpartHost(host);
      if (!isValidDomainHost(redirectHost) || isOwnDomain(redirectHost, DOMAIN)) {
        return res.status(400).json({ error: DOMAIN_ERROR });
      }
    }

    try {
      const entry = await withRegistry(DATA_DIR, (registry) => {
        const e = getEntry(registry, slug);
        if (!e) throw fail(404, 'Unbekannter Kunde.');
        // "bereits vergeben" auf dem frisch geladenen Stand pruefen -- sonst koennten zwei
        // gleichzeitige Anfragen dieselbe Domain fuer zwei Kunden eintragen.
        const owner = domainOwner(registry, host, slug);
        if (owner) throw fail(409, 'Diese Domain ist bereits bei einem anderen Kunden hinterlegt.');
        if (withRedirect) {
          const redirectOwner = domainOwner(registry, redirectHost, slug);
          if (redirectOwner) throw fail(409, 'Die Gegenstück-Domain (www/Apex) ist bereits bei einem anderen Kunden hinterlegt.');
        }
        e.customDomain = {
          host,
          hostVerified: false,
          hostVerifiedAt: null,
          redirectHost,
          redirectVerified: false,
          redirectVerifiedAt: null,
          createdAt: new Date().toISOString(),
        };
        return e;
      });
      log(req, 'domain-gesetzt', slug, host);
      res.status(201).json(toApiClient(slug, entry));
    } catch (err) {
      respondRegistryError(res, next, err);
    }
  });

  app.delete('/api/clients/:slug/domain', async (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    try {
      const entry = await withRegistry(DATA_DIR, (registry) => {
        const e = getEntry(registry, slug);
        if (!e) throw fail(404, 'Unbekannter Kunde.');
        e.customDomain = null;
        return e;
      });
      log(req, 'domain-entfernt', slug);
      res.json(toApiClient(slug, entry));
    } catch (err) {
      respondRegistryError(res, next, err);
    }
  });

  // DNS-Pruefung per Knopf: prueft CNAME (Regelfall fuer eine www-Subdomain) bzw. A-Eintrag auf die
  // aktuelle Server-IP (Regelfall fuer eine Apex-Domain, die kein CNAME erlaubt) -- fuer host UND,
  // falls hinterlegt, redirectHost unabhaengig voneinander. Erst danach gilt die jeweilige Domain
  // im Ask-Endpunkt/Routing als vorhanden (sites/lib/registry.js `findCustomDomain`).
  app.post('/api/clients/:slug/domain/verify', async (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });

    // Nur lesen, um die DNS-Abfrage ueberhaupt starten zu koennen -- dieser Stand wird NICHT
    // zurueckgeschrieben. Die eigentliche DNS-Pruefung dauert Sekunden; wuerde man die Registry
    // schon jetzt fuer den spaeteren Schreibvorgang festhalten, wuerde eine waehrenddessen
    // erfolgte Aenderung (Domain geaendert/entfernt, Kunde geloescht) beim Zurueckschreiben
    // stillschweigend ueberschrieben (A7-Audit TOCTOU, app.js:251-269).
    let snapshotEntry;
    try {
      snapshotEntry = getEntry(loadRegistry(DATA_DIR), slug);
    } catch (err) {
      return respondRegistryError(res, next, err);
    }
    if (!snapshotEntry) return res.status(404).json({ error: 'Unbekannter Kunde.' });
    const cd0 = snapshotEntry.customDomain;
    if (!cd0 || !cd0.host) return res.status(400).json({ error: 'Keine Domain hinterlegt.' });

    const target = `${slug}${SITE_SUFFIX}`;
    const now = new Date().toISOString();
    const hostResult = await dnsVerifier.verifyHost(cd0.host, target, DOMAIN);
    let redirectResult = null;
    if (cd0.redirectHost) {
      redirectResult = await dnsVerifier.verifyHost(cd0.redirectHost, target, DOMAIN);
    }

    // Erst JETZT, nach dem Warten, frisch laden und gezielt genau diese Domain aktualisieren --
    // nie den vor dem Warten geladenen Stand zurückschreiben.
    let entry;
    try {
      entry = await withRegistry(DATA_DIR, (registry) => {
        const e = getEntry(registry, slug);
        if (!e) throw fail(404, 'Unbekannter Kunde.');
        const cd = e.customDomain;
        if (!cd || !cd.host) throw fail(400, 'Keine Domain hinterlegt.');
        if (cd.host !== cd0.host) {
          throw fail(409, 'Die Domain wurde inzwischen geändert -- bitte erneut prüfen.');
        }
        cd.hostVerified = hostResult.ok;
        cd.hostVerifiedAt = hostResult.ok ? now : cd.hostVerifiedAt;
        if (cd0.redirectHost) {
          cd.redirectVerified = redirectResult.ok;
          cd.redirectVerifiedAt = redirectResult.ok ? now : cd.redirectVerifiedAt;
        }
        return e;
      });
    } catch (err) {
      return respondRegistryError(res, next, err);
    }

    let referenceIp = null;
    try {
      referenceIp = await dnsVerifier.referenceIp(DOMAIN);
    } catch {
      referenceIp = null;
    }
    res.json({
      client: toApiClient(slug, entry),
      host: { value: cd0.host, ...hostResult },
      redirect: cd0.redirectHost ? { value: cd0.redirectHost, ...redirectResult } : null,
      referenceIp,
      target,
    });
  });

  // --- Ziel 2: Kontaktformular ueber den Mail-Konnektor -------------------------------------------
  app.post('/api/clients/:slug/contact-form', async (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });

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
    try {
      const entry = await withRegistry(DATA_DIR, (registry) => {
        const e = getEntry(registry, slug);
        if (!e) throw fail(404, 'Unbekannter Kunde.');
        e.contactForm = { enabled, to: enabled ? to : e.contactForm?.to || null, redirectTo };
        return e;
      });
      log(req, enabled ? 'kontaktformular-aktiv' : 'kontaktformular-aus', slug, enabled ? to : null);
      res.status(201).json(toApiClient(slug, entry));
    } catch (err) {
      respondRegistryError(res, next, err);
    }
  });

  app.delete('/api/clients/:slug/contact-form', async (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    try {
      const entry = await withRegistry(DATA_DIR, (registry) => {
        const e = getEntry(registry, slug);
        if (!e) throw fail(404, 'Unbekannter Kunde.');
        e.contactForm = null;
        return e;
      });
      log(req, 'kontaktformular-aus', slug);
      res.json(toApiClient(slug, entry));
    } catch (err) {
      respondRegistryError(res, next, err);
    }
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

  app.post('/api/clients/:slug/publish', uploadZip, async (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    // Nur lesen, um ueberhaupt zu wissen, ob der Kunde existiert und welchen bisherigen
    // Veroeffentlichungsstand publishVersion() als Grundlage braucht -- das eigentliche
    // Zurueckschreiben (entry.publish = publish) passiert unten NACH dem ZIP-Entpacken auf einem
    // frisch geladenen Stand, damit ein zwischenzeitlicher Domain-/Kontaktformular-Schreibvorgang
    // nicht verloren geht.
    let snapshotEntry;
    try {
      snapshotEntry = getEntry(loadRegistry(DATA_DIR), slug);
    } catch (err) {
      return respondRegistryError(res, next, err);
    }
    if (!snapshotEntry) return res.status(404).json({ error: 'Unbekannter Kunde.' });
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
      publish = publishVersion(DATA_DIR, slug, files, snapshotEntry);
    } catch (err) {
      console.error('sites-admin: Veroeffentlichen fehlgeschlagen', slug, err);
      return res.status(500).json({ error: 'Veröffentlichen fehlgeschlagen.' });
    }

    try {
      const entry = await withRegistry(DATA_DIR, (registry) => {
        const e = getEntry(registry, slug);
        if (!e) throw fail(404, 'Unbekannter Kunde.');
        e.publish = publish;
        return e;
      });
      log(req, 'veroeffentlicht', slug, `Version ${publish.current}`);
      res.status(201).json(toApiClient(slug, entry));
    } catch (err) {
      respondRegistryError(res, next, err);
    }
  });

  app.post('/api/clients/:slug/publish/rollback', async (req, res, next) => {
    const slug = req.params.slug;
    if (!isValidSlug(slug)) return res.status(400).json({ error: SLUG_ERROR });
    const version = Number(req.body && req.body.version);
    if (!Number.isInteger(version) || version < 1) return res.status(400).json({ error: 'Ungültige Version.' });

    let snapshotEntry;
    try {
      snapshotEntry = getEntry(loadRegistry(DATA_DIR), slug);
    } catch (err) {
      return respondRegistryError(res, next, err);
    }
    if (!snapshotEntry) return res.status(404).json({ error: 'Unbekannter Kunde.' });

    let publish;
    try {
      publish = rollbackVersion(DATA_DIR, slug, snapshotEntry, version);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.status ? err.message : 'Zurücksetzen fehlgeschlagen.' });
    }

    try {
      const entry = await withRegistry(DATA_DIR, (registry) => {
        const e = getEntry(registry, slug);
        if (!e) throw fail(404, 'Unbekannter Kunde.');
        e.publish = publish;
        return e;
      });
      log(req, 'zurueckgerollt', slug, `Version ${version}`);
      res.json(toApiClient(slug, entry));
    } catch (err) {
      respondRegistryError(res, next, err);
    }
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Freundliche 404-Seite im App-Layout für unbekannte Adressen im Browser (GET, Accept text/html);
  // alles andere (API, Fetch, curl) bekommt weiter JSON.
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api') || req.accepts(['json', 'html']) !== 'html') {
      return res.status(404).json({ error: 'Nicht gefunden' });
    }
    res.status(404).set('Cache-Control', 'no-cache').sendFile(path.join(__dirname, '..', 'public', '404.html'));
  });

  // Ein Client-Fehler (z. B. kaputtes JSON aus express.json, status 400) bleibt ein 4xx; ein von
  // uns erzeugter Fehler mit .status 5xx (z. B. eine kaputte Registry, 503) wird durchgereicht;
  // alles andere wird zu 500 ohne interne Details.
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error(err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    const message = status === 500 ? 'Interner Fehler.' : status < 500 ? 'Ungültige Anfrage.' : err.message;
    res.status(status).json({ error: message });
  });

  return app;
}

module.exports = { createApp, validatePassword, validateLabel, PASSWORD_MIN, PASSWORD_MAX };
