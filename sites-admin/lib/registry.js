'use strict';
const fs = require('fs');
const path = require('path');

const SLUG_RE = /^[a-z0-9-]+$/;

function isValidSlug(slug) {
  return typeof slug === 'string' && slug.length >= 1 && slug.length <= 63 && SLUG_RE.test(slug);
}

function registryPath(dataDir) {
  return path.join(dataDir, 'registry.json');
}

function loadRegistry(dataDir) {
  try {
    const raw = fs.readFileSync(registryPath(dataDir), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

// Temp-file-then-rename so a reader (or a crash mid-write) never sees a half-written
// registry.json — same file this app shares read-only with sites-gateway.
function saveRegistry(dataDir, registry) {
  const target = registryPath(dataDir);
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(registry, null, 2));
  fs.renameSync(tmp, target);
}

module.exports = { isValidSlug, loadRegistry, saveRegistry, SLUG_RE };
