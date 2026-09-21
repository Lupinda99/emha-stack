#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { hashPassword } = require('../lib/auth');
const { isValidSlug } = require('../lib/registry');

function usage(msg) {
  if (msg) console.error(msg);
  console.error('Usage: node create-client.js <slug> <label> [--password <pw>]');
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length < 2) usage();
const [slug, label, ...rest] = args;
let password = null;
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--password') password = rest[++i];
}

if (!isValidSlug(slug)) usage(`Ungueltiger Slug "${slug}" (a-z 0-9 -, 2-63 Zeichen, beginnt mit a-z/0-9)`);
// Gleiche Mindestlaenge wie sites-admin (PASSWORD_MIN); ein 4-stelliges Site-Passwort ist in
// Stunden durchprobiert (Audit 2026-09-21, M1).
if (password !== null && (typeof password !== 'string' || password.length < 12 || password.length > 200)) {
  usage('Passwort muss 12-200 Zeichen haben.');
}

const DATA_DIR = process.env.DATA_DIR || '/data/sites';
const siteDir = path.join(DATA_DIR, slug);
fs.mkdirSync(siteDir, { recursive: true });

const registryPath = path.join(DATA_DIR, 'registry.json');
let registry = {};
if (fs.existsSync(registryPath)) {
  registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
}

// Nur eigene Schluessel: registry["constructor"] waere sonst Object.prototype.constructor (N5).
const existing = Object.hasOwn(registry, slug) && registry[slug] && typeof registry[slug] === 'object' ? registry[slug] : {};
registry[slug] = {
  label,
  passwordHash: password ? hashPassword(password) : existing.passwordHash || null,
  createdAt: existing.createdAt || new Date().toISOString(),
};

fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2));
console.log(`OK: ${slug} -> ${siteDir}`);
if (password) console.log('Passwort gesetzt.');
