// Hilfsfunktionen für Kundendokumente — ohne Express und ohne eigene Datenbankverbindung, damit
// sie im `node --test`-Lauf ohne node_modules und ohne Postgres LADBAR bleiben (so läuft die CI).
// Einzige Ausnahme von "keine Datenbank" ist createDocument/freeSlug ganz unten: beide bekommen
// den Abfrage-Kanal (Pool oder Transaktions-Client) als Argument herein, importieren also weiterhin
// kein `pg` und bauen keine Verbindung auf — sie sind nur die EINE Stelle, an der ein Dokument
// entsteht (Route "Dokument anlegen" und Off-/Onboarding-Checkliste, Spec §6.4).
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

// WELCHE Rohtext-Zeile zu welchem Aufgaben-Index (data-task-index im gerenderten HTML) gehört,
// entscheidet EIN EINZIGER Parser — derselbe, den render() benutzt (public/markdown.js:
// blocks()/collectList()/taskLines()) — nicht eine zweite, von Hand nachgebaute Zählung hier.
// Genau eine zweite Implementierung war der wiederkehrende Fehler zweier Review-Runden: erst
// zählte sie Codezäune mit, dann fehlten nummerierte Listenmarker, dann Aufgaben in Zitaten —
// jede Markdown-Feinheit, die render() kennt und eine eigene Nachzählung nicht, war ein neuer
// Fund. taskLineIndices(bodyMd)[n] ist jetzt nur noch ein dünner Aufruf von markdown.taskLines():
// die Rohtext-Zeilennummer der n-ten Aufgabe, egal wie tief sie in Listen/Zitaten steckt oder ob
// ein Codezaun (auch innerhalb eines Zitats) etwas Ähnliches enthält.
function taskLineIndices(bodyMd) {
  return markdown.taskLines(normalizeBody(bodyMd));
}

// Die Klammer-Erkennung INNERHALB der einen getroffenen Zeile (wo genau steht "[ ]"/"[x]") braucht
// trotzdem eine eigene, kleine Regel: toggleTask fasst nur diese eine Zeile an, nicht den ganzen
// Baum. Sie muss dieselben Listenmarker wie RE_ITEM im Renderer akzeptieren ("-"/"*"/"+"
// oder nummeriert) — UND beliebig viele führende Zitat-Marker ("> ", auch verschachtelt "> > ")
// überspringen dürfen: render() sieht diese Marker nicht mehr (die Zitat-Rekursion hat sie längst
// abgestreift), aber im Rohtext stehen sie noch davor und MÜSSEN beim Zurückschreiben erhalten
// bleiben — genau das war der Fund aus Review-Runde 2.
const RE_TASK_LINE = /^((?:\s*>\s?)*\s*(?:[-*+]|\d{1,9}[.)])\s+)\[( |x|X)\]\s/;

// Ergebnis null heißt: dieser Index existiert nicht (mehr) in diesem Dokument — z. B. weil
// zwischenzeitlich jemand die Aufgabe entfernt hat, oder weil der Index über die Anzahl der
// Aufgabenzeilen hinausgeht.
function toggleTask(bodyMd, index, checked) {
  if (!Number.isInteger(index) || index < 0) return null;
  const body = normalizeBody(bodyMd);
  const target = taskLineIndices(body)[index];
  if (!Number.isInteger(target)) return null;
  const lines = body.split("\n");
  const m = lines[target].match(RE_TASK_LINE);
  if (!m) return null; // sollte nie passieren — würde bedeuten, dass RE_TASK_LINE von RE_TASK/RE_ITEM abweicht
  const mark = checked ? "x" : " ";
  // m[0] endet auf genau das eine Leerzeichen nach der schließenden Klammer — alles davor
  // (Zitat-Marker + Einrückung + Listenmarker + "[x]") wird ersetzt, alles ab diesem Leerzeichen
  // (der übrige Zeilentext) bleibt stehen.
  lines[target] = `${m[1]}[${mark}]${lines[target].slice(m[0].length - 1)}`;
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

// --- Anlegen (die einzige Stelle, an der ein Dokument entsteht) ---------------------------------
//
// `db` ist alles mit einer `query(text, params)`-Methode: der Pool oder ein Transaktions-Client.
// Deshalb steht hier kein `require("pg")` und keine Verbindung — die Funktion bleibt ohne Postgres
// ladbar, und der Aufrufer entscheidet, ob sie in seiner Transaktion mitläuft.

// Ein Slug ist je Kunde eindeutig (partieller Index in 014). Kollision heißt: hinten eine Zahl
// anhängen — nicht ablehnen. Zwei Dokumente "Backup-Konzept" bei einem Kunden sind legitim
// (z. B. je Standort), und der Slug ist ohnehin nur Kosmetik für Links und Dateinamen.
async function freeSlug(db, customerId, title, excludeId) {
  const base = slugify(title);
  for (let n = 1; n <= 50; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    const { rows } = await db.query(
      `SELECT 1 FROM documents WHERE customer_id = $1 AND slug = $2 AND deleted_at IS NULL AND id <> $3 LIMIT 1`,
      [customerId, candidate, excludeId || 0]
    );
    if (rows.length === 0) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

// Legt Dokument UND erste Fassung an. Der Aufrufer muss die Transaktion öffnen/schließen (beide
// Schreibvorgänge gehören zusammen: ein Dokument ohne seine Fassung 1 hätte eine Lücke in der
// Historie). Gibt die eingefügte Zeile zurück; der Verlaufseintrag bleibt beim Aufrufer, weil nur
// der weiß, was in seinem Detail stehen soll ("aus Vorlage …", "Offboarding-Checkliste", …).
//
// Der Titel wird hier normalisiert und ein leerer Titel abgelehnt — als eigener, ablehnender
// Schritt VOR dem Schreiben, nicht als stiller Rückfallwert.
async function createDocument(db, { customerId, title, folder, tags, bodyMd, actor, pinned, versionSummary }) {
  const cleanTitle = normalizeTitle(title);
  if (!cleanTitle) {
    const err = new Error("Titel fehlt.");
    err.status = 400;
    err.expose = true;
    throw err;
  }
  const slug = await freeSlug(db, customerId, cleanTitle, null);
  const { rows } = await db.query(
    `INSERT INTO documents (customer_id, title, slug, body_md, folder, tags_json, pinned, version, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, 1, $8, $8) RETURNING *`,
    [customerId, cleanTitle, slug, normalizeBody(bodyMd), normalizeFolder(folder), JSON.stringify(normalizeTags(tags)), !!pinned, actor || ""]
  );
  const doc = rows[0];
  await db.query(
    `INSERT INTO document_versions (document_id, version, title, body_md, saved_by, summary)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (document_id, version) DO NOTHING`,
    [doc.id, doc.version, doc.title, doc.body_md, actor || "", versionSummary || "Angelegt"]
  );
  return doc;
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
  freeSlug,
  createDocument,
};
