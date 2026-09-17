'use strict';
const express = require('express');
const path = require('path');
const { slugFromHost, loadRegistry } = require('./lib/registry');
const { verifyPassword, parseBasicAuth } = require('./lib/auth');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || '/data/sites';
const SITE_SUFFIX = process.env.SITE_DOMAIN_SUFFIX || '.sites.emha.app';
const DELEGATE_SUFFIX = process.env.STAGING_DELEGATE_SUFFIX || '';
const DELEGATE_DATA_DIR = process.env.STAGING_DATA_DIR || '';

app.disable('x-powered-by');

app.get('/healthz', (req, res) => res.status(200).send('ok'));

// Caddy's on_demand_tls calls this with ?domain=<sni> before it will issue a cert for a
// *.sites.emha.app / *.sites.staging.emha.app hostname. Only a slug that already exists in the
// relevant registry gets a 200 — anything else (typo, scan, made-up subdomain) must fail closed,
// otherwise arbitrary hostnames under our wildcard could each trigger a Let's Encrypt request.
app.get('/ask', (req, res) => {
  const domain = String(req.query.domain || '').toLowerCase();
  let slug = slugFromHost(domain, SITE_SUFFIX);
  let dir = DATA_DIR;
  if (!slug && DELEGATE_SUFFIX) {
    slug = slugFromHost(domain, DELEGATE_SUFFIX);
    dir = DELEGATE_DATA_DIR;
  }
  if (!slug || !dir) return res.sendStatus(400);
  const registry = loadRegistry(dir);
  res.sendStatus(registry[slug] ? 200 : 404);
});

app.use((req, res, next) => {
  const slug = slugFromHost(req.hostname, SITE_SUFFIX);
  if (!slug) return res.status(404).send('Not found');
  const registry = loadRegistry(DATA_DIR);
  const entry = registry[slug];
  if (!entry) return res.status(404).send('Not found');

  if (entry.passwordHash) {
    const creds = parseBasicAuth(req.headers.authorization);
    if (!creds || !verifyPassword(creds.password, entry.passwordHash)) {
      res.set('WWW-Authenticate', 'Basic realm="site"');
      return res.status(401).send('Authentication required');
    }
  }

  req.siteDir = path.join(DATA_DIR, slug);
  next();
});

app.use((req, res, next) => {
  express.static(req.siteDir, { extensions: ['html'], maxAge: '5m', redirect: true })(req, res, next);
});

app.use((req, res) => res.status(404).send('Not found'));

app.listen(PORT, () => {
  console.log(`sites-gateway listening on :${PORT} (suffix ${SITE_SUFFIX})`);
});
