'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isValidSlug, loadRegistry, getEntry, saveRegistry } = require('./registry');
const { hashPassword } = require('./auth');

// Site-Passwoerter sind der einzige Schutz einer Kundensite; 4 Zeichen waren in Stunden
// durchprobiert (Audit 2026-09-21, M1). Die UI generiert ohnehin 16 Zeichen.
const PASSWORD_MIN = 12;
const PASSWORD_MAX = 200;
const PASSWORD_ERROR = `Passwort muss ${PASSWORD_MIN}-${PASSWORD_MAX} Zeichen haben.`;
const SLUG_ERROR = 'Adresse muss mit a-z oder 0-9 beginnen und aus a-z, 0-9 und - bestehen (2-63 Zeichen).';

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
  const SITE_SUFFIX =
    opts.siteSuffix || process.env.SITE_DOMAIN_SUFFIX || `.sites.${process.env.DOMAIN || 'localhost'}`;
  const INTERNAL_SECRET = opts.internalSecret ?? (process.env.INTERNAL_SECRET || '');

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
    return {
      slug,
      label: entry.label || slug,
      createdAt: entry.createdAt || null,
      hasPassword: !!entry.passwordHash,
      link: `https://${slug}${SITE_SUFFIX}`,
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
