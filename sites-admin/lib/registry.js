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

// A7-Audit (hohes Schadenspotenzial): loadRegistry gab frueher bei JEDEM Lese- oder Parse-Fehler
// still {} zurueck. Der naechste Schreibvorgang (anlegen, veroeffentlichen, Domain aendern)
// schrieb dann eine Registry mit nur einem Eintrag -- alle anderen Kundenwebsites verschwanden.
// Eine fehlende Datei ("frischer Stack, noch nie geschrieben") ist legitim und bleibt {}. Jeder
// andere Fehler (Rechte, kaputtes JSON, falsche Form) ist eine KAPUTTE Registry, kein leerer
// Anfangszustand -- Aufrufer muessen ihn behandeln (503, Schreiben verweigern), statt Datenverlust
// zu riskieren.
class RegistryCorruptError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'RegistryCorruptError';
    this.status = 503;
  }
}

function loadRegistry(dataDir) {
  let raw;
  try {
    raw = fs.readFileSync(registryPath(dataDir), 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new RegistryCorruptError(`Registry konnte nicht gelesen werden (${err.code || err.message}).`, { cause: err });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new RegistryCorruptError('Registry ist beschädigt (kein gültiges JSON).', { cause: err });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RegistryCorruptError('Registry hat eine unerwartete Form (kein Objekt).');
  }
  return parsed;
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

// Sperre gegen parallele Schreiber (A7-Audit): ohne sie kann ein zweiter Request zwischen dem
// Laden und Speichern eines ersten hereinplatzen — dessen Änderung wird beim Zurückschreiben des
// ersten Requests stillschweigend überschrieben (Lost Update), selbst wenn jedes einzelne
// saveRegistry() fuer sich atomar ist. Eine FIFO-Kette je dataDir serialisiert jeden
// read-modify-write-Zyklus (gleiches Muster wie share/lib/store.js).
//
// `mutator(registry)` bekommt eine FRISCH geladene Registry — nie einen Stand von vor einem
// await — und mutiert sie in-place; sein Rückgabewert geht an den Aufrufer durch. Wirft
// `mutator` (z. B. "Slug bereits vergeben", "Kunde nicht gefunden"), wird NICHT gespeichert und
// der Fehler an den Aufrufer weitergereicht. Ein langsamer Schritt VOR der eigentlichen Änderung
// (z. B. eine DNS-Prüfung) gehört nicht in den Mutator, sondern davor — sonst blockiert er alle
// anderen Schreiber unnötig lange; stattdessen frisch laden und die Änderung gezielt anwenden,
// erst NACH dem Warten (siehe /domain/verify in lib/app.js).
const locks = new Map();
function withRegistry(dataDir, mutator) {
  const tail = locks.get(dataDir) || Promise.resolve();
  const settle = () => {};
  const task = tail.then(settle, settle).then(async () => {
    const registry = loadRegistry(dataDir);
    const result = await mutator(registry);
    saveRegistry(dataDir, registry);
    return result;
  });
  locks.set(dataDir, task.then(settle, settle));
  return task;
}

module.exports = { isValidSlug, loadRegistry, getEntry, saveRegistry, withRegistry, RegistryCorruptError, SLUG_RE };
