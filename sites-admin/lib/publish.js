'use strict';
const fs = require('fs');
const path = require('path');

// Versionierte Veroeffentlichung (Ziel 3): jeder Upload landet in einem FRISCHEN Ordner
// versions/<n>/, danach schaltet ein Temp-Symlink + rename (atomar, wie saveRegistry fuer
// registry.json) den Ordner current auf die neue Version um. sites-gateway folgt current
// symlink-transparent (kein Sonderfall dort noetig) und faellt bei aelteren, per scp direkt
// befuellten Kunden ohne current auf den alten flachen Ordner zurueck (siehe lib/app.js dort).
const MAX_VERSIONS = 3;

function versionsDir(dataDir, slug) {
  return path.join(dataDir, slug, 'versions');
}
function currentLink(dataDir, slug) {
  return path.join(dataDir, slug, 'current');
}

function nextVersionNumber(entry) {
  const pub = entry && entry.publish;
  return pub && Number.isInteger(pub.lastVersion) ? pub.lastVersion + 1 : 1;
}

function switchCurrent(dataDir, slug, versionNumber) {
  const tmp = path.join(dataDir, slug, `.current-tmp-${process.pid}-${Date.now()}`);
  // Relativer Symlink (nicht "/data/sites/<slug>/versions/<n>"): sites-gateway und sites-admin
  // moeglicherweise unter unterschiedlichen absoluten Pfaden gemountet -- relativ zum eigenen
  // Elternordner ist in beiden Containern gleich richtig.
  fs.symlinkSync(path.join('versions', String(versionNumber)), tmp);
  fs.renameSync(tmp, currentLink(dataDir, slug));
}

// files: [{path, content}] (bereits von lib/zip.js geprueft). Wirft bei jedem Dateisystemfehler --
// dann speichert der Aufrufer die Registry NICHT, ein halb geschriebener Versionsordner bleibt
// zwar liegen, wird aber nie verlinkt und beim naechsten Aufraeumen ueberschrieben.
function publishVersion(dataDir, slug, files, entry) {
  const n = nextVersionNumber(entry);
  const dir = path.join(versionsDir(dataDir, slug), String(n));
  fs.mkdirSync(dir, { recursive: true });
  let bytes = 0;
  for (const f of files) {
    const target = path.join(dir, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.content);
    bytes += f.content.length;
  }
  switchCurrent(dataDir, slug, n);

  const prevVersions = entry && entry.publish && Array.isArray(entry.publish.versions) ? entry.publish.versions : [];
  const versions = [{ n, publishedAt: new Date().toISOString(), files: files.length, bytes }, ...prevVersions];
  const kept = versions.slice(0, MAX_VERSIONS);
  const removed = versions.slice(MAX_VERSIONS);
  for (const v of removed) {
    fs.rmSync(path.join(versionsDir(dataDir, slug), String(v.n)), { recursive: true, force: true });
  }
  return { current: n, lastVersion: n, versions: kept };
}

function rollbackVersion(dataDir, slug, entry, targetVersion) {
  const pub = entry && entry.publish;
  if (!pub || !Array.isArray(pub.versions) || !pub.versions.some((v) => v.n === targetVersion)) {
    throw Object.assign(new Error('Version nicht bekannt.'), { status: 404 });
  }
  const dir = path.join(versionsDir(dataDir, slug), String(targetVersion));
  if (!fs.existsSync(dir)) {
    throw Object.assign(new Error('Version ist nicht mehr auf der Platte vorhanden.'), { status: 410 });
  }
  switchCurrent(dataDir, slug, targetVersion);
  return { ...pub, current: targetVersion };
}

module.exports = { publishVersion, rollbackVersion, MAX_VERSIONS };
