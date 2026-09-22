// Versionsparameter für die eigenen Skripte und Stylesheets von doku (Übersicht-Runde 2026-09-22).
//
// Befund: Nach einem Deploy zeigte doku beim ersten Aufruf „Diese Ansicht konnte nicht geladen
// werden", nach dem Neuladen lief alles. Ursache: express.static lieferte ALLES mit
// `Cache-Control: max-age=300` aus — auch index.html. Der Browser mischte in den ersten fünf
// Minuten nach einem Deploy also alte und neue Dateien: eine zwischengespeicherte alte index.html
// (ohne das neue Skript) mit einem frisch geholten neuen app.js, oder umgekehrt ein altes app.js
// mit neuen Teil-Dateien. Die erste Ansicht rief dann eine Funktion auf, die es in dieser Mischung
// nicht gab (ReferenceError im async-Render) — dispatchRoute fing das und zeigte die
// Fehlerseite. Ein Neuladen lässt den Browser revalidieren, deshalb ging es danach.
//
// Abhilfe in zwei Teilen:
//   1. index.html geht mit `Cache-Control: no-cache` hinaus (immer revalidieren, per ETag billig).
//   2. Jede eigene Datei, die index.html einbindet, bekommt `?v=<Inhaltsprüfsumme>`. Ändert sich
//      irgendeine Datei, ändern sich alle URLs — eine Mischung aus Alt und Neu ist damit
//      ausgeschlossen, und niemand muss eine Versionsnummer von Hand hochzählen.
// /shared/* bleibt unberührt: das liefert der shared-Container mit eigenen Regeln aus.
//
// Nur Node-Bordmittel (fs, path, crypto) — die Tests laufen auch ohne node_modules.
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Prüfsumme über Namen und Inhalt aller .js/.css/.html-Dateien direkt in public/ (sortiert, damit
// die Reihenfolge des Dateisystems keine Rolle spielt). Zehn Hex-Zeichen reichen zum Unterscheiden.
function computeAssetVersion(publicDir) {
  const hash = crypto.createHash("sha256");
  const files = fs
    .readdirSync(publicDir)
    .filter((f) => /\.(js|css|html)$/.test(f))
    .sort();
  for (const f of files) {
    const full = path.join(publicDir, f);
    if (!fs.statSync(full).isFile()) continue;
    hash.update(f);
    hash.update("\0");
    hash.update(fs.readFileSync(full));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 10);
}

// Hängt `?v=<version>` an jede eigene, relative Skript-/Stylesheet-Adresse der Form
// src="/x.js" bzw. href="/x.css" an. Ein schon vorhandener ?v= wird ersetzt, /shared/… und
// fremde Adressen bleiben, wie sie sind.
const LOCAL_ASSET_RE = /\b(src|href)="\/(?!shared\/)([A-Za-z0-9._-]+\.(?:js|css))(?:\?v=[^"]*)?"/g;

function versionAssetUrls(html, version) {
  const v = encodeURIComponent(String(version));
  return String(html).replace(LOCAL_ASSET_RE, (_, attr, file) => `${attr}="/${file}?v=${v}"`);
}

module.exports = { computeAssetVersion, versionAssetUrls };
