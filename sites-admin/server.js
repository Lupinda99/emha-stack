'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isValidSlug, loadRegistry, saveRegistry } = require('./lib/registry');
const { hashPassword } = require('./lib/auth');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || '/data/sites';
const SITE_SUFFIX = process.env.SITE_DOMAIN_SUFFIX || `.sites.${process.env.DOMAIN || "localhost"}`;

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

app.get('/healthz', (req, res) => res.status(200).send('ok'));

// --- Interne Aufruf-Sperre ---
// Dieser Dienst vertraut den X-Authentik-*-Headern, die Caddy nach bestandener forward_auth setzt.
// Alles im web-Netz koennte den Container sonst direkt erreichen und die Pruefung umgehen. Caddy
// stempelt daher jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt nichts
// durch (fail-closed, auch wenn das Secret aus Versehen leer waere).
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || '';
app.use((req, res, next) => {
  const got = Buffer.from(req.header('X-Internal-Auth') || '');
  const want = Buffer.from(INTERNAL_SECRET);
  if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    return res.status(403).type('text/plain').send('Forbidden');
  }
  next();
});

// Authentik sendet UTF-8-Werte, Node dekodiert Header aber als latin1 (gleiche Korrektur wie
// convert/server.js und share/server.js).
function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, 'latin1').toString('utf8') : '';
}

app.get('/api/me', (req, res) => {
  res.json({
    name: headerUtf8(req, 'X-Authentik-Name'),
    email: headerUtf8(req, 'X-Authentik-Email'),
    // Ohne fuehrenden Punkt -- das ist die Form, die im Adress-Feld-Label angezeigt wird
    // ("Adresse (sites.kunde.de)"), nicht die Form, mit der ein Link zusammengesetzt wird.
    siteSuffix: SITE_SUFFIX.replace(/^\./, ''),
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
    .map((slug) => toApiClient(slug, registry[slug]))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  res.json(list);
});

function validateLabel(label) {
  return typeof label === 'string' && label.trim().length >= 1 && label.trim().length <= 200;
}

function validatePassword(password) {
  return typeof password === 'string' && password.length >= 4 && password.length <= 200;
}

// Validierung als eigener, ablehnender Schritt vor dem Anlegen -- nicht in eine best-effort-
// Funktion verwoben, die einen ungueltigen Wert nur protokolliert und trotzdem weiterspeichert.
app.post('/api/clients', (req, res) => {
  const { slug, label, password } = req.body || {};
  if (!isValidSlug(slug)) {
    return res.status(400).json({ error: 'Slug muss aus a-z, 0-9 und - bestehen (1-63 Zeichen).' });
  }
  if (!validateLabel(label)) {
    return res.status(400).json({ error: 'Label darf nicht leer sein.' });
  }
  if (password !== undefined && password !== '' && !validatePassword(password)) {
    return res.status(400).json({ error: 'Passwort muss 4-200 Zeichen haben.' });
  }
  const registry = loadRegistry(DATA_DIR);
  if (registry[slug]) {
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

app.patch('/api/clients/:slug', (req, res) => {
  const slug = req.params.slug;
  const registry = loadRegistry(DATA_DIR);
  const entry = registry[slug];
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
    return res.status(400).json({ error: 'Passwort muss 4-200 Zeichen haben.' });
  }
  saveRegistry(DATA_DIR, registry);
  res.json(toApiClient(slug, entry));
});

app.delete('/api/clients/:slug', (req, res) => {
  const slug = req.params.slug;
  const registry = loadRegistry(DATA_DIR);
  if (!registry[slug]) return res.status(404).json({ error: 'Unbekannter Kunde.' });
  delete registry[slug];
  saveRegistry(DATA_DIR, registry);
  // slug ist bereits durch isValidSlug beim Anlegen auf [a-z0-9-]+ geprueft -- kein Pfad-
  // Traversal ueber diesen Join moeglich.
  fs.rmSync(path.join(DATA_DIR, slug), { recursive: true, force: true });
  res.status(204).end();
});

app.use(express.static(path.join(__dirname, 'public')));

process.on('unhandledRejection', (err) => console.error('unhandledRejection', err));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Interner Fehler.' });
});

app.listen(PORT, () => console.log(`sites-admin listening on :${PORT}`));
