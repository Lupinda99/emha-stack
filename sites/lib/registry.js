'use strict';
const fs = require('fs');
const path = require('path');

// Erstes Zeichen Buchstabe/Ziffer, danach 1-62 weitere aus [a-z0-9-] (2-63 Zeichen gesamt).
// Unterstrich ist bewusst nicht erlaubt: damit sind Prototyp-Schluessel wie `__proto__` oder
// `constructor` schon syntaktisch keine Slugs (Audit 2026-09-21, N5).
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

function isValidSlug(slug) {
  return typeof slug === 'string' && SLUG_RE.test(slug);
}

function slugFromHost(host, suffix) {
  if (typeof host !== 'string' || typeof suffix !== 'string' || suffix === '') return null;
  host = host.toLowerCase();
  if (!host.endsWith(suffix)) return null;
  const slug = host.slice(0, -suffix.length);
  return isValidSlug(slug) ? slug : null;
}

function loadRegistry(dataDir) {
  try {
    const raw = fs.readFileSync(path.join(dataDir, 'registry.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Einziger Weg, einen Registry-Eintrag nachzuschlagen: erst der ablehnende Validierungsschritt,
// dann nur eigene Schluessel. `registry["constructor"]` waere sonst ein truthy Funktionsobjekt
// aus Object.prototype und haette z. B. ueber /ask ein Zertifikat fuer den Namen ausgeloest.
function getEntry(registry, slug) {
  if (!isValidSlug(slug)) return null;
  if (!registry || typeof registry !== 'object' || !Object.hasOwn(registry, slug)) return null;
  const entry = registry[slug];
  return entry && typeof entry === 'object' ? entry : null;
}

module.exports = { isValidSlug, slugFromHost, loadRegistry, getEntry, SLUG_RE };
