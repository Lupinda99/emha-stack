// Skript-Vorlagenbibliothek (Paket M, Masterplan Kap. 86-88): fertige, geprüfte PowerShell-
// Bausteine unter data/script-library/ (index.json + *.ps1). Rein lesend, keine Datenbank - die
// eigentlichen Skripte eines Kunden bleiben in rmm_scripts/rmm_script_versions (scripts.js);
// diese Datei liefert nur, was zum "Übernehmen" gebraucht wird.
//
// Bewusst NICHT direkt ausführbar: es gibt keine Route, die einen Lauf gegen einen Agenten aus
// der Bibliothek heraus anstößt. Erst nach der Übernahme (script-library-routes.js, Route
// .../adopt) durchläuft der Text dieselbe Prüfung, Versionierung und Freigaberegeln wie jedes
// andere Skript.
"use strict";
const fs = require("fs");
const path = require("path");
const scripts = require("./scripts");

const DIR = path.join(__dirname, "..", "data", "script-library");
const ID_RE = /^[a-z][a-z0-9-]{1,59}$/;
const FILE_RE = /^[a-z0-9-]+\.ps1$/;

// Verbotene Muster (Aufgabe 3): kein Netzwerkzugriff, kein dynamisches Nachladen/Ausführen von
// Text als Code. Wortgrenzen, damit z. B. "Expression" in einem Kommentar nicht anschlägt, aber
// "Invoke-Expression"/"iex" als Aufruf schon.
const FORBIDDEN_PATTERNS = [
  { name: "Invoke-WebRequest", re: /invoke-webrequest/i },
  { name: "Invoke-RestMethod", re: /invoke-restmethod/i },
  { name: "iwr (Alias)", re: /(^|[^a-z0-9-])iwr(\s|$)/im },
  { name: "curl", re: /(^|[^a-z0-9_.-])curl(\.exe)?(\s|$)/im },
  { name: "wget", re: /(^|[^a-z0-9_.-])wget(\.exe)?(\s|$)/im },
  { name: "DownloadString/DownloadFile", re: /downloadstring|downloadfile/i },
  { name: "Invoke-Expression", re: /invoke-expression/i },
  { name: "iex (Alias)", re: /(^|[^a-z0-9-])iex(\s|\(|$)/im },
  { name: "Klartext-Kennwort (ConvertTo-SecureString -AsPlainText)", re: /convertto-securestring\s+[^\n]*-asplaintext/i },
  { name: "Klartext-Kennwort (Zuweisung)", re: /\bpassword\s*=\s*["'][^"']+["']/i },
];

function checkForbidden(body) {
  const hits = [];
  for (const p of FORBIDDEN_PATTERNS) {
    if (p.re.test(body)) hits.push(p.name);
  }
  return hits;
}

// Liest index.json + jede referenzierte .ps1, prüft Schema und Bijektion (jede Datei im Ordner
// steht im Index, jeder Indexeintrag hat eine Datei) und lässt jeden Text durch dieselbe Prüfung
// laufen wie ein manuell eingegebenes Skript (scripts.validateVersionInput) - eine Bibliothek mit
// zu langem Text, doppeltem Parameter oder falscher Sprache soll beim Laden auffallen, nicht erst
// beim ersten Übernahmeversuch eines Admins.
// dir: nur für Tests — erlaubt, eine Fixture außerhalb von data/script-library/ zu laden, ohne
// die Produktionsbibliothek anzufassen. Produktion ruft immer load() ohne Argument (Cache, DIR).
function loadRaw(dir = DIR) {
  const indexPath = path.join(dir, "index.json");
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  } catch (err) {
    throw new Error(`script-library/index.json nicht lesbar: ${err.message}`);
  }
  if (!Array.isArray(raw)) throw new Error("script-library/index.json: eine Liste erwartet.");

  const onDisk = new Set(fs.readdirSync(dir).filter((f) => f.endsWith(".ps1")));
  const seenIds = new Set();
  const seenFiles = new Set();
  const items = [];

  for (const e of raw) {
    if (!e || typeof e !== "object") throw new Error("script-library/index.json: ungültiger Eintrag (kein Objekt).");
    const id = String(e.id || "");
    if (!ID_RE.test(id)) throw new Error(`script-library: ungültige id "${id}" (klein, a-z0-9-, mit Buchstabe beginnend).`);
    if (seenIds.has(id)) throw new Error(`script-library: doppelte id "${id}".`);
    seenIds.add(id);

    const file = String(e.file || "");
    if (!FILE_RE.test(file)) throw new Error(`script-library "${id}": ungültiger Dateiname "${file}".`);
    if (seenFiles.has(file)) throw new Error(`script-library "${id}": Datei "${file}" wird von mehreren Einträgen benutzt.`);
    seenFiles.add(file);
    if (!onDisk.has(file)) throw new Error(`script-library "${id}": Datei "${file}" fehlt im Ordner.`);

    const version = Number(e.version);
    if (!Number.isInteger(version) || version < 1) throw new Error(`script-library "${id}": version muss eine ganze Zahl ≥ 1 sein.`);

    const name = String(e.name || "").trim();
    if (!name) throw new Error(`script-library "${id}": name fehlt.`);

    const body = fs.readFileSync(path.join(dir, file), "utf8");
    const forbidden = checkForbidden(body);
    if (forbidden.length) throw new Error(`script-library "${id}": verbotenes Muster im Skript: ${forbidden.join(", ")}.`);

    const v = scripts.validateVersionInput({
      language: e.language, body, parameters: e.parameters, timeoutSeconds: e.timeoutSeconds,
    });
    if (v.error) throw new Error(`script-library "${id}": ${v.error}`);

    items.push({
      id, name, category: String(e.category || "").trim() || "Ohne Kategorie",
      description: String(e.description || ""),
      file, version, language: e.language,
      parameters: v.parameters, timeoutSeconds: v.timeoutSeconds,
      requiredRights: String(e.requiredRights || ""),
      estimatedRuntime: String(e.estimatedRuntime || ""),
      changesSystem: e.changesSystem === true,
      minWindowsVersion: String(e.minWindowsVersion || ""),
      body: v.body, sha256: v.sha256,
    });
  }

  const orphanFiles = [...onDisk].filter((f) => !seenFiles.has(f));
  if (orphanFiles.length) throw new Error(`script-library: Datei(en) ohne Indexeintrag: ${orphanFiles.join(", ")}.`);

  return items;
}

let _cache = null;
function load() {
  if (!_cache) _cache = loadRaw();
  return _cache;
}
// Nur für Tests: erzwingt beim nächsten load() ein erneutes Einlesen.
function resetCache() {
  _cache = null;
}

function list() {
  return load().map(({ body, ...meta }) => meta);
}
function get(id) {
  return load().find((e) => e.id === id) || null;
}

// Ist die Bibliotheksfassung neuer als die übernommene? undefined/null (nie übernommen) zählt
// nicht als veraltet - es gibt schlicht noch nichts zu vergleichen.
function isOutdated(adoptedVersion, currentVersion) {
  return Number.isInteger(adoptedVersion) && Number.isInteger(currentVersion) && currentVersion > adoptedVersion;
}

module.exports = { DIR, load, list, get, isOutdated, checkForbidden, resetCache, loadRaw, FORBIDDEN_PATTERNS };
