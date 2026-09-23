'use strict';
const express = require('express');
const path = require('path');
const { slugFromHost, loadRegistry, getEntry } = require('./registry');
const { createVerifyCache, parseBasicAuth } = require('./auth');
const { createFailureLimiter } = require('./ratelimit');

// Express 4 (send/mime@1) kennt AVIF nicht und lieferte .avif als application/octet-stream —
// mit nosniff ist das formal kein Bild. Astro erzeugt AVIF standardmäßig (Befund 2026-09-19).
express.static.mime.define({ 'image/avif': ['avif'] });

const LIMIT_WINDOW_MS = 10 * 60 * 1000;
const LIMIT_MAX_FAILURES = 10;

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

  const app = express();
  app.disable('x-powered-by');
  // Caddy entfernt X-Forwarded-* von nicht vertrauten Absendern und setzt sie selbst; req.ip ist
  // damit die echte Besucher-IP. Ohne trust proxy waere jede Anfrage "die Caddy-IP" und ein
  // einzelner Angreifer koennte mit dem Limiter alle Besucher einer Site aussperren.
  app.set('trust proxy', true);

  app.get('/healthz', (req, res) => res.status(200).send('ok'));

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
    let slug = slugFromHost(domain, SITE_SUFFIX);
    let dir = DATA_DIR;
    if (!slug && DELEGATE_SUFFIX) {
      slug = slugFromHost(domain, DELEGATE_SUFFIX);
      dir = DELEGATE_DATA_DIR;
    }
    if (!slug || !dir) return res.sendStatus(400);
    const registry = loadRegistry(dir);
    res.sendStatus(getEntry(registry, slug) ? 200 : 404);
  });

  function unauthorized(res) {
    res.set('WWW-Authenticate', 'Basic realm="site"');
    res.set('Cache-Control', 'private, no-store');
    return res.status(401).send('Authentication required');
  }

  app.use(async (req, res, next) => {
    const slug = slugFromHost(req.hostname, SITE_SUFFIX);
    if (!slug) return res.status(404).send('Not found');
    const registry = loadRegistry(DATA_DIR);
    const entry = getEntry(registry, slug);
    if (!entry) return res.status(404).send('Not found');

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

    req.siteDir = path.join(DATA_DIR, slug);
    next();
  });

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

  app.use((req, res) => res.status(404).send('Not found'));

  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error(err);
    res.status(500).type('text/plain').send('Interner Fehler');
  });

  return Object.assign(app, { siteSuffix: SITE_SUFFIX, limiter, verifyCache });
}

module.exports = { createApp, LIMIT_WINDOW_MS, LIMIT_MAX_FAILURES };
