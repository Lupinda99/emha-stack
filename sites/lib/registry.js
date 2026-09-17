'use strict';
const fs = require('fs');
const path = require('path');

const SLUG_RE = /^[a-z0-9-]+$/;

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
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

module.exports = { isValidSlug, slugFromHost, loadRegistry, SLUG_RE };
