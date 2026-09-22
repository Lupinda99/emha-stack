// Reine Hilfsfunktionen für Kundendokumente — ohne Datenbank, ohne Express, damit sie im
// `node --test`-Lauf ohne node_modules und ohne Postgres prüfbar bleiben (so läuft die CI).
//
// Die Routen selbst stehen in documents-routes.js, der Markdown-Renderer in public/markdown.js
// (derselbe Code wie im Browser — der PDF-Export baut sein Layout aus dessen `blocks()`).
"use strict";

const markdown = require("./public/markdown");

const MAX_TITLE = 200;
const MAX_FOLDER = 120;
const MAX_BODY = 200000; // ~200 kB Text; ein Kundendokument ist Prosa, kein Logarchiv
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;
const MAX_SUMMARY = 200;

const LINK_TYPES = ["device", "general_device", "credential", "license", "location", "document"];

// Für die Auflösung der Gegenrichtung und der Anzeige: Tabelle, Namensspalte, Beschriftung und
// wohin die Oberfläche springt. Die Werte stammen ausschließlich aus dieser Tabelle und nie aus
// der Anfrage — sie landen als Bezeichner in SQL-Text (Kunden-Suche hat dieselbe Regel).
const LINK_TARGETS = {
  device: { table: "devices", nameColumn: "name", label: "Rack-Gerät" },
  general_device: { table: "general_devices", nameColumn: "name", label: "Gerät" },
  credential: { table: "access_credentials", nameColumn: "anwendung", label: "Zugangsdaten" },
  license: { table: "licenses", nameColumn: "produkt", label: "Lizenz" },
  location: { table: "locations", nameColumn: "name", label: "Standort" },
  document: { table: "documents", nameColumn: "title", label: "Dokument" },
};

function str(value, maxLen) {
  return String(value === null || value === undefined ? "" : value).slice(0, maxLen);
}

function normalizeTitle(value) {
  return str(value, MAX_TITLE).replace(/\s+/g, " ").trim();
}

// "Netzwerk / Standort Ulm " → "Netzwerk/Standort Ulm". Ein Ordner ist ein Pfad aus höchstens
// drei Ebenen; tiefer wird es unübersichtlich, und der Ordnerbaum links soll auf den Bildschirm
// passen. Führende/abschließende Schrägstriche und Leersegmente fallen weg.
function normalizeFolder(value) {
  const parts = str(value, MAX_FOLDER)
    .split("/")
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 3);
  return parts.join("/");
}

function normalizeTags(value) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const tag = String(raw === null || raw === undefined ? "" : raw).replace(/\s+/g, " ").trim().slice(0, MAX_TAG_LENGTH);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

function normalizeBody(value) {
  return str(value, MAX_BODY).replace(/\r\n?/g, "\n");
}

// MUSS mit der Aufgaben-Zählung des Renderers übereinstimmen (public/markdown.js: RE_TASK,
// RE_ITEM, RE_FENCE in blocks()/collectList()) — sonst trifft ein Klick auf Checkbox n im Browser
// eine andere Zeile als die, die dort mit data-task-index="n" angezeigt wurde. Bei einer Änderung
// der Zählregel dort MUSS taskLineIndices() hier mitgezogen werden (und umgekehrt).
//
// Zwei Regeln, in genau dieser Reihenfolge, wie beim Renderer:
//   1. Codezäune (``` oder ~~~) schlucken ihren gesamten Inhalt ungeprüft — eine "- [ ] "-Zeile
//      DARIN ist Beispieltext, keine Aufgabe (der Renderer sieht sie nie, weil er Codeblöcke
//      vollständig konsumiert, bevor er auf Listenpunkte prüft).
//   2. Ein Listenpunkt beginnt mit "-"/"*"/"+" ODER einem nummerierten Marker ("1." / "1)") —
//      RE_ITEM im Renderer unterscheidet hier nicht, RE_TASK_LINE also auch nicht.
const RE_TASK_LINE = /^(\s*(?:[-*+]|\d{1,9}[.)])\s+)\[( |x|X)\]\s/;
const RE_FENCE_LINE = /^ {0,3}(```|~~~)/;

// Liefert die Zeilenindizes (0-basiert, im per "\n" gesplitteten Rohtext) aller Aufgabenzeilen in
// Dokumentreihenfolge — Index n hier ist derselbe Index, den der Renderer als data-task-index="n"
// ausgibt. Anders als der volle Markdown-Parser in public/markdown.js reicht hier ein einfacher
// Zeilenscan, weil toggleTask nur die REIHENFOLGE und die tatsächliche Zeilennummer im Rohtext
// braucht, keinen Baum — solange er dieselben zwei Regeln beachtet wie der Renderer (s. o.).
function taskLineIndices(bodyMd) {
  const lines = normalizeBody(bodyMd).split("\n");
  const out = [];
  let fenceMarker = null; // aktiver Zaun ("```"/"~~~"), null = außerhalb eines Codeblocks
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fenceMarker) {
      if (new RegExp("^ {0,3}" + fenceMarker).test(line)) fenceMarker = null; // schließende Zeile
      continue; // Inhalt eines Codeblocks zählt nie als Aufgabe, egal wie er aussieht
    }
    const fence = line.match(RE_FENCE_LINE);
    if (fence) {
      fenceMarker = fence[1];
      continue;
    }
    if (RE_TASK_LINE.test(line)) out.push(i);
  }
  return out;
}

// Ergebnis null heißt: dieser Index existiert nicht (mehr) in diesem Dokument — z. B. weil
// zwischenzeitlich jemand die Aufgabe entfernt hat, oder weil der Index über die Anzahl der
// Aufgabenzeilen hinausgeht.
function toggleTask(bodyMd, index, checked) {
  if (!Number.isInteger(index) || index < 0) return null;
  const indices = taskLineIndices(bodyMd);
  if (index >= indices.length) return null;
  const lines = normalizeBody(bodyMd).split("\n");
  const i = indices[index];
  const m = lines[i].match(RE_TASK_LINE);
  const mark = checked ? "x" : " ";
  // m[0] endet auf genau das eine Leerzeichen nach der schließenden Klammer — alles davor
  // (Einrückung + Marker + "[x]") wird ersetzt, alles ab diesem Leerzeichen bleibt stehen.
  lines[i] = `${m[1]}[${mark}]${lines[i].slice(m[0].length - 1)}`;
  return lines.join("\n");
}

function normalizeSummary(value) {
  return str(value, MAX_SUMMARY).replace(/\s+/g, " ").trim();
}

function slugify(title) {
  return markdown.slugify(title) || "dokument";
}

// Die Oberfläche zeigt in der Liste zwei Zeilen Text je Dokument — Markdown-Zeichen würden dort
// als Zeichen dastehen. Deshalb ein kurzer Klartextauszug, serverseitig erzeugt, damit die Liste
// nicht den vollständigen Text jedes Dokuments laden muss.
function excerpt(bodyMd, maxLen) {
  const limit = Number.isInteger(maxLen) ? maxLen : 180;
  const text = markdown
    .blocks(bodyMd, 0)
    .filter((b) => b.type === "paragraph" || b.type === "list" || b.type === "quote")
    .map((b) => (b.type === "paragraph" ? b.text : b.type === "list" ? b.items.map((i) => i.text).join(" · ") : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const flat = markdown.plain(text);
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}

// Baut aus den Ordnerpfaden aller Dokumente eines Kunden den Baum für die linke Spalte.
// Jeder Zwischenknoten entsteht mit, auch wenn kein Dokument direkt darin liegt ("Netzwerk" bei
// nur "Netzwerk/Ulm"), sonst hätte der Baum Löcher.
function folderTree(rows) {
  const counts = new Map();
  for (const row of rows) {
    const path = normalizeFolder(row.folder);
    const parts = path ? path.split("/") : [];
    let prefix = "";
    for (const part of parts) {
      prefix = prefix ? `${prefix}/${part}` : part;
      if (!counts.has(prefix)) counts.set(prefix, { path: prefix, name: part, depth: prefix.split("/").length - 1, direct: 0, total: 0 });
      counts.get(prefix).total++;
    }
    if (path) counts.get(path).direct++;
  }
  return [...counts.values()].sort((a, b) => a.path.localeCompare(b.path, "de"));
}

function tagList(rows) {
  const counts = new Map();
  for (const row of rows) {
    for (const tag of Array.isArray(row.tags_json) ? row.tags_json : []) {
      const key = String(tag);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "de"));
}

// Dateiname für den Download. Wie sanitizeExportFilename in server.js, nur für ein einzelnes
// Dokument — und immer mit einem Rückfallwert, damit nie eine Datei namens ".md" entsteht.
function exportFilename(title, extension) {
  const base = String(title || "")
    .replace(/[^\p{L}\p{N} _.-]/gu, "")
    .replace(/\s+/g, " ")
    // Punktfolgen und führende Punkte fallen weg: ".." ist ein Pfadwechsel und ".irgendwas" eine
    // versteckte Datei — beides will niemand aus einem Dokumenttitel erzeugen.
    .replace(/\.{2,}/g, ".")
    .replace(/^[.\s]+/, "")
    .trim()
    .slice(0, 80);
  return `${base || "Dokument"}.${extension}`;
}

// Markdown-Datei mit Kopfzeilen, die ein Mensch lesen kann (kein YAML-Frontmatter: wer die Datei
// öffnet, will oben sehen, zu wem sie gehört, nicht drei Doppelpunkte).
function toMarkdownFile(doc, customerName) {
  const head = [
    `# ${doc.title}`,
    "",
    `> Kunde: ${customerName || "—"}`,
    doc.folder ? `> Ordner: ${doc.folder}` : null,
    Array.isArray(doc.tags_json) && doc.tags_json.length ? `> Schlagworte: ${doc.tags_json.join(", ")}` : null,
    `> Fassung ${doc.version} · zuletzt geändert ${new Date(doc.updated_at).toLocaleDateString("de-DE")}${doc.updated_by ? ` von ${doc.updated_by}` : ""}`,
    "",
  ].filter((l) => l !== null);
  // Der Titel steht schon in der Kopfzeile — eine identische H1 gleich darunter wäre doppelt.
  const body = normalizeBody(doc.body_md).replace(/^\s*#\s+(.*)\n?/, (whole, h1) =>
    markdown.plain(h1).toLowerCase() === markdown.plain(doc.title).toLowerCase() ? "" : whole
  );
  return `${head.join("\n")}\n${body.trimStart()}\n`;
}

module.exports = {
  LINK_TYPES,
  LINK_TARGETS,
  MAX_TITLE,
  MAX_BODY,
  MAX_TAGS,
  normalizeTitle,
  normalizeFolder,
  normalizeTags,
  normalizeBody,
  normalizeSummary,
  taskLineIndices,
  toggleTask,
  slugify,
  excerpt,
  folderTree,
  tagList,
  exportFilename,
  toMarkdownFile,
};
