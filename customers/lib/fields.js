// Eigene Zusatzfelder im Kundenstamm: Administratoren legen Feld-DEFINITIONEN an (Bezeichnung,
// Schlüssel automatisch, Typ, Pflicht, Reihenfolge — gepflegt in settings, Reiter „Werkzeuge" ->
// lib/customers.js dort). Die WERTE je Kunde stehen in customers.custom_json (lib/db.js) und werden
// in der Kundenakte bearbeitet (Karte „Weitere Angaben", server.js).
//
// Der Schlüssel wird beim Anlegen EINMAL aus der Bezeichnung gebildet (ASCII, Umlaute transliteriert)
// und bleibt danach fest — er steckt als JSON-Schlüssel in jedem custom_json jedes Kunden; ihn beim
// Umbenennen zu ändern würde alle vorhandenen Werte verwaisen lassen.
//
// Validierung ist ein eigener, ablehnender Schritt vor dem Persistieren (Bauregel 16): Definitionen
// UND Werte werden hier geprüft, nie beim Lesen. Unbekannte Schlüssel in einer Werte-Übermittlung
// werden verworfen (server.js iteriert nur über die aktuellen Definitionen), nie mit einem Fehler
// quittiert — sonst würde ein gelöschtes Feld jeden weiteren Speicherversuch blockieren.
"use strict";
const crypto = require("crypto");

const FIELD_TYPES = ["text", "multiline", "number", "date", "bool", "select", "link"];
const FIELD_TYPE_LABELS = {
  text: "Text",
  multiline: "Mehrzeilig",
  number: "Zahl",
  date: "Datum",
  bool: "Ja/Nein",
  select: "Auswahl mit Werten",
  link: "Link",
};

const LIMITS = {
  label: 80,
  key: 60,
  option: 80,
  maxOptions: 30,
  text: 300,
  multiline: 5000,
  link: 300,
};

// --- Definitionen -----------------------------------------------------------------------------------
function parseOptions(json) {
  try {
    const list = JSON.parse(json || "[]");
    return Array.isArray(list) ? list.filter((v) => typeof v === "string") : [];
  } catch {
    return [];
  }
}

const UMLAUT_MAP = { ä: "ae", ö: "oe", ü: "ue", ß: "ss", Ä: "Ae", Ö: "Oe", Ü: "Ue" };
function slugifyKey(label) {
  const translit = String(label || "").replace(/[äöüßÄÖÜ]/g, (ch) => UMLAUT_MAP[ch] || ch);
  const ascii = translit.normalize("NFKD").replace(/[̀-ͯ]/g, "");
  let key = ascii.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!key) key = "feld";
  return key.slice(0, LIMITS.key);
}

// Eindeutig unter den vorhandenen Schlüsseln (auch bei gleichlautenden Bezeichnungen: "Vertrag" und
// "Vertrag " würden sonst kollidieren).
function uniqueKey(db, base) {
  const exists = (k) => !!db.prepare("SELECT 1 FROM field_defs WHERE key = ?").get(k);
  if (!exists(base)) return base;
  let n = 2;
  while (exists(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

// value ist bereits vollständig (der Aufrufer in server.js mischt beim Bearbeiten die vorhandene
// Zeile mit den übermittelten Feldern zusammen, bevor er hierher validiert — dieselbe Vorgehensweise
// wie updateTag() dort).
function validateFieldDef(body) {
  const b = body || {};
  const label = String(b.label ?? "").trim();
  if (!label) return { error: "Bezeichnung erforderlich" };
  if (label.length > LIMITS.label) return { error: `Bezeichnung darf höchstens ${LIMITS.label} Zeichen haben` };

  const type = String(b.type ?? "").trim();
  if (!FIELD_TYPES.includes(type)) return { error: `Typ muss eine von ${FIELD_TYPES.join(", ")} sein` };

  const required = b.required === true || b.required === 1 || b.required === "1";

  let options = [];
  if (type === "select") {
    const raw = Array.isArray(b.options) ? b.options : String(b.options ?? "").split(/\r?\n|,/);
    for (const item of raw) {
      const s = String(item ?? "").trim();
      if (!s) continue;
      if (s.length > LIMITS.option) return { error: `Wert „${s}“ ist länger als ${LIMITS.option} Zeichen` };
      if (!options.some((x) => x.toLowerCase() === s.toLowerCase())) options.push(s);
    }
    if (!options.length) return { error: "Mindestens ein Wert für die Auswahl erforderlich" };
    if (options.length > LIMITS.maxOptions) return { error: `Höchstens ${LIMITS.maxOptions} Werte je Auswahlfeld` };
  }

  let order = Number(b.order);
  if (!Number.isFinite(order)) order = 0;

  return { value: { label, type, required, options, order } };
}

function rowOf(db, id) {
  return db.prepare("SELECT * FROM field_defs WHERE id = ?").get(id) || null;
}

function listFieldDefs(db) {
  return db.prepare("SELECT * FROM field_defs ORDER BY sort_order ASC, label COLLATE NOCASE ASC").all();
}

function createFieldDef(db, value) {
  const id = crypto.randomUUID();
  const key = uniqueKey(db, slugifyKey(value.label));
  const now = Date.now();
  db.prepare(
    `INSERT INTO field_defs (id, key, label, type, options_json, required, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, key, value.label, value.type, JSON.stringify(value.options || []), value.required ? 1 : 0, value.order || 0, now, now);
  return rowOf(db, id);
}

function updateFieldDef(db, id, value) {
  const now = Date.now();
  db.prepare(
    `UPDATE field_defs SET label = ?, type = ?, options_json = ?, required = ?, sort_order = ?, updated_at = ? WHERE id = ?`
  ).run(value.label, value.type, JSON.stringify(value.options || []), value.required ? 1 : 0, value.order || 0, now, id);
  return rowOf(db, id);
}

function deleteFieldDef(db, id) {
  db.prepare("DELETE FROM field_defs WHERE id = ?").run(id);
}

// --- Werte je Kunde ---------------------------------------------------------------------------------
// { value } (normalisiert, typgerecht) oder { error } (deutscher Text OHNE Feldbezeichnung — die
// hängt der Aufrufer an). "leer" (undefined) ist kein Fehler, nur ein Signal an die Pflichtprüfung.
function validateValue(def, raw) {
  if (def.type === "bool") {
    if (raw === undefined || raw === null || raw === "") return { value: undefined };
    // "ja"/"nein" zusätzlich zu true/false: der CSV-Export schreibt "Ja"/"Nein" (lib/csv.js
    // formatCustomValue), ein Re-Import derselben Datei soll also wieder ankommen.
    if (raw === true || raw === 1) return { value: true };
    if (raw === false || raw === 0) return { value: false };
    const s = String(raw).trim().toLowerCase();
    if (["true", "1", "ja", "yes"].includes(s)) return { value: true };
    if (["false", "0", "nein", "no"].includes(s)) return { value: false };
    return { error: "muss Ja oder Nein sein" };
  }
  if (raw === undefined || raw === null) return { value: undefined };
  const s = typeof raw === "string" ? raw : String(raw);

  if (def.type === "text") {
    const t = s.replace(/[\r\n]+/g, " ").replace(/\s{2,}/g, " ").trim();
    if (!t) return { value: undefined };
    if (t.length > LIMITS.text) return { error: `darf höchstens ${LIMITS.text} Zeichen haben` };
    return { value: t };
  }
  if (def.type === "multiline") {
    const t = s.trim();
    if (!t) return { value: undefined };
    if (t.length > LIMITS.multiline) return { error: `darf höchstens ${LIMITS.multiline} Zeichen haben` };
    return { value: t };
  }
  if (def.type === "number") {
    const t = s.trim();
    if (!t) return { value: undefined };
    const n = Number(t.replace(",", "."));
    if (!Number.isFinite(n)) return { error: "muss eine Zahl sein" };
    return { value: n };
  }
  if (def.type === "date") {
    const t = s.trim();
    if (!t) return { value: undefined };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return { error: "muss ein Datum im Format JJJJ-MM-TT sein" };
    const d = new Date(`${t}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== t) return { error: "ist kein gültiges Datum" };
    return { value: t };
  }
  if (def.type === "select") {
    const t = s.trim();
    if (!t) return { value: undefined };
    if (!(def.options || []).some((o) => o === t)) return { error: "ist keine gültige Auswahl" };
    return { value: t };
  }
  if (def.type === "link") {
    const t = s.trim();
    if (!t) return { value: undefined };
    if (/\s/.test(t)) return { error: "darf keine Leerzeichen enthalten" };
    const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(t) ? t : `https://${t}`;
    let url;
    try {
      url = new URL(withScheme);
    } catch {
      return { error: "ist keine gültige Adresse" };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return { error: "muss mit http:// oder https:// beginnen" };
    if (!url.hostname.includes(".")) return { error: "ist keine gültige Adresse" };
    if (withScheme.length > LIMITS.link) return { error: `darf höchstens ${LIMITS.link} Zeichen haben` };
    return { value: withScheme };
  }
  return { error: "unbekannter Feldtyp" };
}

// Baut das VOLLSTÄNDIGE custom_json neu auf, ausschließlich aus den übergebenen Definitionen —
// jeder Schlüssel in `raw`, der zu keiner Definition (mehr) gehört, wird stillschweigend verworfen
// (gelöschtes Feld, fremde App, Tippfehler). `enforceRequired: false` (CSV-Import, interne API)
// lässt Pflichtfelder ohne Wert durch; nur das eigene Formular „Weitere Angaben" in der Kundenakte
// erzwingt sie (enforceRequired: true, server.js updateCustomFields()).
function validateCustomFieldValues(defs, raw, { enforceRequired = true } = {}) {
  const body = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const def of defs) {
    const has = Object.prototype.hasOwnProperty.call(body, def.key);
    const r = validateValue(def, has ? body[def.key] : undefined);
    if (r.error) return { error: `${def.label}: ${r.error}` };
    if (r.value !== undefined) out[def.key] = r.value;
    else if (enforceRequired && def.required) return { error: `${def.label} ist ein Pflichtfeld.` };
  }
  return { value: out };
}

module.exports = {
  FIELD_TYPES, FIELD_TYPE_LABELS, LIMITS,
  parseOptions, slugifyKey, uniqueKey,
  validateFieldDef, listFieldDefs, createFieldDef, updateFieldDef, deleteFieldDef, getFieldDef: rowOf,
  validateValue, validateCustomFieldValues,
};
