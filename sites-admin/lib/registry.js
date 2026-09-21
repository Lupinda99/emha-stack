'use strict';
const fs = require('fs');
const path = require('path');

// Erstes Zeichen Buchstabe/Ziffer, danach 1-62 weitere aus [a-z0-9-] (2-63 Zeichen gesamt).
// Unterstrich ist bewusst nicht erlaubt: damit sind Prototyp-Schluessel wie `__proto__` schon
// syntaktisch keine Slugs (Audit 2026-09-21, N5). Identisch mit sites/lib/registry.js.
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

function isValidSlug(slug) {
  return typeof slug === 'string' && SLUG_RE.test(slug);
}

function registryPath(dataDir) {
  return path.join(dataDir, 'registry.json');
}

function loadRegistry(dataDir) {
  try {
    const raw = fs.readFileSync(registryPath(dataDir), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Einziger Weg, einen Eintrag nachzuschlagen: ablehnende Slug-Pruefung, dann nur eigene
// Schluessel. `registry["constructor"]` waere sonst truthy (Object.prototype), und
// `registry["__proto__"].passwordHash = ...` haette Object.prototype im Admin-Prozess vergiftet.
function getEntry(registry, slug) {
  if (!isValidSlug(slug)) return null;
  if (!registry || typeof registry !== 'object' || !Object.hasOwn(registry, slug)) return null;
  const entry = registry[slug];
  return entry && typeof entry === 'object' ? entry : null;
}

// Temp-file-then-rename so a reader (or a crash mid-write) never sees a half-written
// registry.json — same file this app shares read-only with sites-gateway.
function saveRegistry(dataDir, registry) {
  const target = registryPath(dataDir);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(registry, null, 2));
  fs.renameSync(tmp, target);
}

module.exports = { isValidSlug, loadRegistry, getEntry, saveRegistry, SLUG_RE };
