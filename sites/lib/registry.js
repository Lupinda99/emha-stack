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

// Review-Nachbesserung (MITTEL): ein Lese-/Parse-Fehler lieferte bisher immer {} — jede
// Kundenwebsite wäre für die Dauer des Fehlers unsichtbar gewesen (404, kein Zertifikat mehr über
// /ask), obwohl der letzte GUTE Stand noch im Speicher dieses Prozesses steht. lastGoodByDir
// merkt sich je dataDir (dieser Gateway bedient DATA_DIR UND, bei aktivierter Staging-Delegation,
// eine ZWEITE, unabhängige DELEGATE_DATA_DIR — ein einzelner globaler Cache hätte die beiden
// Registries beim Zurückfallen verwechseln können) den zuletzt erfolgreich gelesenen Stand; ein
// Treffer hier fällt auf ihn zurück, statt so zu tun, als gäbe es gar keine Kunden mehr. Nur eine
// wirklich FEHLENDE Datei (frischer Stack, noch nie geschrieben) bleibt {} — das ist der legitime
// Ausgangszustand, kein Fehler.
const lastGoodByDir = new Map();

function loadRegistry(dataDir) {
  try {
    const raw = fs.readFileSync(path.join(dataDir, 'registry.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      lastGoodByDir.set(dataDir, parsed);
      return parsed;
    }
    return lastGoodByDir.get(dataDir) || {};
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    return lastGoodByDir.get(dataDir) || {};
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

function normalizeHost(host) {
  return typeof host === 'string' ? host.toLowerCase().replace(/\.$/, '') : '';
}

// Ob `host` ueberhaupt in unserem eigenen Namensraum liegt (Slug-Registry), egal ob der Slug-Teil
// selbst gueltig ist. Damit bleibt ein erfundener Slug unter dem eigenen Suffix (z. B.
// "__proto__.sites.<domain>") ein 400/404 ueber die Slug-Pruefung und faellt NICHT in die
// Kundendomain-Pruefung darunter (die ist ausschliesslich fuer fremde Hostnamen gedacht).
function endsWithSuffix(host, suffix) {
  return typeof host === 'string' && typeof suffix === 'string' && suffix !== '' && host.endsWith(suffix);
}

// Ziel 1 (eigene Kundendomain): lineare Suche ueber alle Eintraege -- die Registry hat hoechstens
// eine Handvoll Kunden, ein Index lohnt sich nicht und haette selbst wieder eine Fehlerquelle
// (veraltet gegenueber der Registry). Liefert nur etwas fuer eine PER DNS-Pruefknopf bestaetigte
// Domain zurueck (`hostVerified`/`redirectVerified`); eine nur eingetragene, aber unbestaetigte
// Domain bleibt unsichtbar -- weder fuer /ask (Zertifikat) noch fuer das Routing.
function findCustomDomain(registry, hostname) {
  const h = normalizeHost(hostname);
  if (!h || !registry || typeof registry !== 'object') return null;
  for (const slug of Object.keys(registry)) {
    const entry = getEntry(registry, slug);
    const cd = entry && entry.customDomain;
    if (!cd || typeof cd !== 'object') continue;
    if (cd.host && cd.hostVerified === true && normalizeHost(cd.host) === h) {
      return { slug, kind: 'primary' };
    }
    if (cd.redirectHost && cd.redirectVerified === true && normalizeHost(cd.redirectHost) === h) {
      return { slug, kind: 'redirect', target: cd.host };
    }
  }
  return null;
}

module.exports = {
  isValidSlug,
  slugFromHost,
  loadRegistry,
  getEntry,
  SLUG_RE,
  normalizeHost,
  endsWithSuffix,
  findCustomDomain,
};
