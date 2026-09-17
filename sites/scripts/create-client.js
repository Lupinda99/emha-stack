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

if (!isValidSlug(slug)) usage(`Ungueltiger Slug "${slug}" (nur a-z 0-9 -)`);

const DATA_DIR = process.env.DATA_DIR || '/data/sites';
const siteDir = path.join(DATA_DIR, slug);
fs.mkdirSync(siteDir, { recursive: true });

const registryPath = path.join(DATA_DIR, 'registry.json');
let registry = {};
if (fs.existsSync(registryPath)) {
  registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
}

const existing = registry[slug] || {};
registry[slug] = {
  label,
  passwordHash: password ? hashPassword(password) : existing.passwordHash || null,
  createdAt: existing.createdAt || new Date().toISOString(),
};

fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2));
console.log(`OK: ${slug} -> ${siteDir}`);
if (password) console.log('Passwort gesetzt.');
