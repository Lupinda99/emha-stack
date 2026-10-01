// Flexible Assets und Verknüpfungen — reine Hilfsfunktionen, ohne Datenbank und ohne Express,
// damit sie im `node --test`-Lauf ohne node_modules und ohne Postgres prüfbar bleiben (so läuft die
// CI). Die Routen stehen in assets-routes.js, die Oberfläche in public/assets-ui.js.
//
// Hier liegt das Herzstück: die Prüfung eines Asset-Wertes gegen seine Felddefinition. Sie ist ein
// eigener, ABLEHNENDER Schritt vor dem Speichern (stehende Regel 16) — kein Zurechtbiegen in einer
// best-effort-Funktion. Was nicht passt, wird mit einer deutschen Meldung abgelehnt; was passt,
// kommt typrein zurück (Zahl als number, Haken als boolean, Datum als "JJJJ-MM-TT").
"use strict";

const docs = require("./documents");

const MAX_NAME = 200;
const MAX_NOTES = 20000;
const MAX_TEXT = 500;
const MAX_TEXTAREA = 5000;
const MAX_FIELDS = 40;
const MAX_OPTIONS = 40;
const MAX_LABEL = 80;
const MAX_TYPE_NAME = 80;
const MAX_TYPE_DESCRIPTION = 300;
const MAX_RELATION_LABEL = 60;

// Fester Satz von zwölf Symbolen. Die SVGs selbst stehen in public/assets-ui.js (ASSET_ICON_SVG) —
// hier nur die Namen, damit Server und Migration denselben Vorrat prüfen können. Keine Emojis
// (Hausregel) und keine freien URLs: ein von woanders geladenes Icon wäre eine fremde Anfrage aus
// einer Seite mit script-src 'self'.
const ASSET_ICONS = [
  "box", "printer", "shield", "cloud", "database", "globe",
  "lock", "file-text", "phone", "server", "wifi", "calendar",
];

const FIELD_TYPES = [
  "text", "textarea", "number", "date", "checkbox", "select", "url", "email", "device_ref", "document_ref",
];

// Feldtypen, die auf einen anderen Datensatz desselben Kunden zeigen. Die Besitzprüfung passiert in
// assets-routes.js (die braucht die Datenbank); hier wird nur die Form geprüft.
const REF_TYPES = ["device_ref", "document_ref"];

// Die acht Dinge, zwischen denen eine Verknüpfung bestehen kann. Reihenfolge = Reihenfolge in der
// Typwahl des Hinzufügen-Dialogs.
const RELATION_TYPES = [
  "general_device", "device", "asset", "credential", "license", "document", "location", "it_user",
];

// Auflösung für Anzeige und Sprungziel. Die Werte stammen AUSSCHLIESSLICH aus dieser Tabelle und
// nie aus der Anfrage — sie landen als Bezeichner in SQL-Text (dieselbe Regel wie LINK_TARGETS in
// documents.js und die Kunden-Suche in server.js).
const RELATION_TARGETS = {
  general_device: { label: "Gerät", table: "general_devices", nameColumn: "name" },
  device: { label: "Rack-Gerät", table: "devices", nameColumn: "name" },
  asset: { label: "Asset", table: "assets", nameColumn: "name" },
  credential: { label: "Zugangsdaten", table: "access_credentials", nameColumn: "anwendung" },
  license: { label: "Lizenz", table: "licenses", nameColumn: "produkt" },
  document: { label: "Dokument", table: "documents", nameColumn: "title" },
  location: { label: "Standort", table: "locations", nameColumn: "name" },
  it_user: { label: "Benutzer", table: "it_users", nameColumn: "benutzer" },
};

// --- Kleinkram ---------------------------------------------------------------------------------

function str(value, maxLen) {
  return String(value === null || value === undefined ? "" : value).slice(0, maxLen);
}

function normalizeName(value) {
  return str(value, MAX_NAME).replace(/\s+/g, " ").trim();
}

function normalizeNotes(value) {
  return str(value, MAX_NOTES).replace(/\r\n?/g, "\n");
}

// Schlagworte verhalten sich genau wie bei den Dokumenten — dieselbe Funktion, nicht dieselbe
// Regel zweimal aufgeschrieben.
const normalizeTags = docs.normalizeTags;

// "Läuft ab am" → "laeuft_ab_am". Ein Feldschlüssel steht in JSON-Schlüsseln und in URLs; er darf
// deshalb nur Kleinbuchstaben, Ziffern und Unterstriche enthalten und muss mit einem Buchstaben
// beginnen (ein Schlüssel wie "1" wäre in einer Formular-ID und in einem Selektor lästig).
function normalizeFieldKey(value) {
  const key = String(value === null || value === undefined ? "" : value)
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return /^[a-z]/.test(key) ? key : key ? `f_${key}`.slice(0, 40) : "";
}

// --- Felddefinition eines Typs -------------------------------------------------------------------
//
// Gibt {ok:true, fields} oder {ok:false, error} zurück statt zu werfen: die Route soll daraus einen
// 400 mit genau dieser Meldung machen, und ein geworfener Fehler landete im zentralen
// Fehlerbehandler als "interner Fehler" — was es nicht ist.
function parseFields(input) {
  if (!Array.isArray(input)) return { ok: false, error: "Die Feldliste muss eine Liste sein." };
  if (input.length > MAX_FIELDS) return { ok: false, error: `Höchstens ${MAX_FIELDS} Felder je Typ.` };

  const fields = [];
  const seen = new Set();
  for (const raw of input) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, error: "Jedes Feld muss ein Objekt sein." };
    }
    const label = str(raw.label, MAX_LABEL).replace(/\s+/g, " ").trim();
    if (!label) return { ok: false, error: "Jedes Feld braucht eine Beschriftung." };

    // Der Schlüssel darf mitgegeben werden (damit ein Umbenennen der Beschriftung die gespeicherten
    // Werte nicht verwaist) und wird sonst aus der Beschriftung abgeleitet.
    const key = normalizeFieldKey(raw.key || label);
    if (!key) return { ok: false, error: `Aus „${label}" lässt sich kein Feldschlüssel bilden.` };
    if (seen.has(key)) return { ok: false, error: `Das Feld „${key}" kommt zweimal vor.` };
    seen.add(key);

    const type = String(raw.type || "text");
    if (!FIELD_TYPES.includes(type)) return { ok: false, error: `Unbekannter Feldtyp: ${type}` };

    const field = {
      key,
      label,
      type,
      required: !!raw.required,
      show_in_list: !!raw.show_in_list,
      expires: !!raw.expires,
    };

    if (type === "select") {
      const options = Array.isArray(raw.options) ? raw.options : [];
      const list = [];
      for (const o of options) {
        const opt = str(o, MAX_LABEL).replace(/\s+/g, " ").trim();
        if (!opt || list.includes(opt)) continue;
        list.push(opt);
        if (list.length >= MAX_OPTIONS) break;
      }
      if (list.length === 0) return { ok: false, error: `Das Auswahlfeld „${label}" braucht mindestens eine Option.` };
      field.options = list;
    }

    // "expires" heißt: dieses Feld landet im Ablauf-Dashboard. Das ergibt nur bei einem Datum einen
    // Sinn — ein Ablauf aus einer Zahl oder einem Freitext wäre geraten, nicht gerechnet.
    if (field.expires && type !== "date") {
      return { ok: false, error: `Nur Datumsfelder können ablaufen — „${label}" ist ${type}.` };
    }

    fields.push(field);
  }
  return { ok: true, fields };
}

// --- Werte eines Assets --------------------------------------------------------------------------

// Strikt: "5abc" oder "" werden NICHT zu 5. Komma als Dezimaltrennzeichen ist erlaubt, weil ein
// deutsches Tastaturlayout es auf dem Ziffernblock hat.
function parseNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value === null || value === undefined ? "" : value).trim().replace(",", ".");
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

// Nur ISO, und nur ein Datum, das es wirklich gibt: "2026-02-30" passt auf den regulären Ausdruck,
// ist aber kein Tag. new Date() allein würde daraus stillschweigend den 2. März machen.
function isIsoDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

function parseCheckbox(value) {
  if (typeof value === "boolean") return value;
  const text = String(value === null || value === undefined ? "" : value).trim().toLowerCase();
  if (["true", "1", "ja", "on", "yes"].includes(text)) return true;
  if (["false", "0", "nein", "off", "no", ""].includes(text)) return false;
  return null;
}

// Absichtlich eng: http(s) und sonst nichts. "javascript:..." in einem href wäre genau die Lücke,
// die eine Seite mit script-src 'self' sonst offen ließe.
function parseUrl(value) {
  const text = str(value, MAX_TEXT).trim();
  if (!/^https?:\/\/[^\s<>"']+$/i.test(text)) return null;
  return text;
}

function parseEmail(value) {
  const text = str(value, MAX_TEXT).trim();
  if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(text)) return null;
  return text;
}

// Ein device_ref zeigt auf zwei verschiedene Tabellen (allgemeine Geräte und Rack-Geräte), deshalb
// trägt der Wert die Art mit: "general_device:12". Das ist immer noch nur eine Kennung — der Name
// wird NICHT mitgespeichert, sondern beim Lesen aufgelöst. Ein nackter Zahlenwert wäre mehrdeutig
// und zeigte irgendwann still auf das falsche Gerät.
function parseDeviceRef(value) {
  const text = String(value === null || value === undefined ? "" : value).trim();
  const m = /^(general_device|device):([1-9]\d{0,9})$/.exec(text);
  if (!m) return null;
  return { kind: m[1], id: Number(m[2]), token: `${m[1]}:${m[2]}` };
}

function parseDocumentRef(value) {
  if (typeof value === "number") return Number.isInteger(value) && value > 0 ? value : null;
  const text = String(value === null || value === undefined ? "" : value).trim();
  return /^[1-9]\d{0,9}$/.test(text) ? Number(text) : null;
}

// Ist dieser Wert "nicht ausgefüllt"? Nur dann greift die Pflichtprüfung, und nur dann fällt der
// Schlüssel ganz aus values_json heraus. false bei einem Haken ist ein ausgefüllter Wert.
function isEmptyValue(value) {
  return value === undefined || value === null || (typeof value === "string" && value.trim() === "");
}

// Prüft die Werte eines Assets gegen die Felder seines Typs.
//
// `partial: true` (für PATCH) heißt: nur die mitgeschickten Schlüssel werden angefasst, der Rest
// bleibt, wie er war — dann darf ein fehlendes Pflichtfeld nicht als "fehlt" gelten, solange es im
// Bestand steht. `existing` ist der bisherige Wert-Satz.
//
// Rückgabe: {ok:true, values, refs} oder {ok:false, error}. `refs` sammelt die erkannten Verweise,
// damit die Route ihre Besitzprüfung machen kann, ohne values_json noch einmal zu durchsuchen.
function validateValues(fields, input, options) {
  const opts = options || {};
  const partial = !!opts.partial;
  const existing = opts.existing && typeof opts.existing === "object" ? opts.existing : {};
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "Die Werte müssen ein Objekt sein." };
  }

  const values = {};
  const refs = [];
  for (const field of fields) {
    const given = Object.prototype.hasOwnProperty.call(input, field.key);
    const raw = given ? input[field.key] : existing[field.key];

    if (isEmptyValue(raw)) {
      // Beim PATCH ohne diesen Schlüssel bleibt ein bestehender Wert erhalten; ausdrücklich auf ""
      // gesetzt heißt dagegen "leeren", und das darf ein Pflichtfeld nicht.
      if (field.required && (!partial || given || !isEmptyValue(existing[field.key]))) {
        return { ok: false, error: `„${field.label}" ist ein Pflichtfeld.` };
      }
      continue; // leere Felder stehen gar nicht erst in values_json
    }

    switch (field.type) {
      case "text":
        values[field.key] = str(raw, MAX_TEXT).replace(/\s+/g, " ").trim();
        break;
      case "textarea":
        values[field.key] = str(raw, MAX_TEXTAREA).replace(/\r\n?/g, "\n").trim();
        break;
      case "number": {
        const n = parseNumber(raw);
        if (n === null) return { ok: false, error: `„${field.label}" muss eine Zahl sein.` };
        values[field.key] = n;
        break;
      }
      case "date": {
        const text = String(raw).trim();
        if (!isIsoDate(text)) return { ok: false, error: `„${field.label}" muss ein Datum im Format JJJJ-MM-TT sein.` };
        values[field.key] = text;
        break;
      }
      case "checkbox": {
        const b = parseCheckbox(raw);
        if (b === null) return { ok: false, error: `„${field.label}" muss ja oder nein sein.` };
        values[field.key] = b;
        break;
      }
      case "select": {
        const text = String(raw).replace(/\s+/g, " ").trim();
        if (!(field.options || []).includes(text)) {
          return { ok: false, error: `„${text}" ist keine Auswahl von „${field.label}".` };
        }
        values[field.key] = text;
        break;
      }
      case "url": {
        const url = parseUrl(raw);
        if (!url) return { ok: false, error: `„${field.label}" muss eine Adresse mit http:// oder https:// sein.` };
        values[field.key] = url;
        break;
      }
      case "email": {
        const mail = parseEmail(raw);
        if (!mail) return { ok: false, error: `„${field.label}" muss eine E-Mail-Adresse sein.` };
        values[field.key] = mail;
        break;
      }
      case "device_ref": {
        const ref = parseDeviceRef(raw);
        if (!ref) return { ok: false, error: `„${field.label}" muss auf ein Gerät zeigen.` };
        values[field.key] = ref.token;
        refs.push({ key: field.key, label: field.label, type: "device_ref", kind: ref.kind, id: ref.id });
        break;
      }
      case "document_ref": {
        const id = parseDocumentRef(raw);
        if (!id) return { ok: false, error: `„${field.label}" muss auf ein Dokument zeigen.` };
        values[field.key] = id;
        refs.push({ key: field.key, label: field.label, type: "document_ref", kind: "document", id });
        break;
      }
      default:
        return { ok: false, error: `Unbekannter Feldtyp: ${field.type}` };
    }
  }

  // Werte zu Feldern, die es nicht (mehr) gibt: beim PATCH bleiben sie erhalten (ein umbenanntes
  // Feld soll seinen Inhalt nicht mitreißen), beim POST fallen sie weg. Geprüft wird nichts davon —
  // die Oberfläche zeigt sie nicht an, und der Volltext findet sie, falls doch jemand sucht.
  if (partial) {
    const known = new Set(fields.map((f) => f.key));
    for (const [key, value] of Object.entries(existing)) {
      if (!known.has(key) && !Object.prototype.hasOwnProperty.call(values, key)) values[key] = value;
    }
  }

  return { ok: true, values, refs };
}

// --- Ablauf ---------------------------------------------------------------------------------------

// Ganze Kalendertage zwischen heute und dem Datum. „Heute“ ist der Kalendertag in Europe/Berlin,
// unabhängig von der Zeitzone des Containers — dieselbe Lesart wie die Fristen-Route, die
// Erinnerungen und der Wochen-Digest (lib/deadline-digest.js nutzt diese Funktion) und die
// Fristen-Routen von status, tickets und emergency. Mit dem UTC-Tag zeigte die Ablauf-Ansicht
// zwischen 0 und 2 Uhr Berliner Zeit einen Tag mehr als die Fristen-Zentrale. Bewusst nicht über
// Date.now() minus Datum: das ist abhängig von der Uhrzeit und der Sommerzeit und liefert dann
// einmal im Jahr für dasselbe Datum 29 oder 31 statt 30.
const BERLIN_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" });

function daysUntil(isoDate, today) {
  if (!isIsoDate(isoDate)) return null;
  const [y, m, d] = isoDate.split("-").map(Number);
  const base = today instanceof Date ? today : today ? new Date(today) : new Date();
  if (Number.isNaN(base.getTime())) return null;
  const parts = BERLIN_DAY.formatToParts(base);
  const part = (type) => Number(parts.find((p) => p.type === type).value);
  const from = Date.UTC(part("year"), part("month") - 1, part("day"));
  return Math.round((Date.UTC(y, m - 1, d) - from) / 86400000);
}

// Der Zustand steht IMMER als Wort da, nie nur als Farbe (Barrierefreiheits-Regel).
function expiryWord(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return "";
  if (daysLeft < 0) {
    const n = Math.abs(daysLeft);
    return n === 1 ? "abgelaufen seit 1 Tag" : `abgelaufen seit ${n} Tagen`;
  }
  if (daysLeft === 0) return "läuft heute ab";
  if (daysLeft === 1) return "läuft morgen ab";
  return `läuft ab in ${daysLeft} Tagen`;
}

// Dieselbe tagebasierte Einstufung, die app.js (expiryClass) und lookup für SSL benutzen.
function expiryLevel(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return "";
  if (daysLeft < 0) return "abgelaufen";
  if (daysLeft <= 14) return "kritisch";
  if (daysLeft <= 30) return "bald";
  return "offen";
}

// Alle Ablauftermine eines Assets: je Feld mit expires:true und gesetztem Datum eine Zeile.
function expiryEntries(fields, asset, today) {
  const values = asset && asset.values_json && typeof asset.values_json === "object" ? asset.values_json : {};
  const out = [];
  for (const field of Array.isArray(fields) ? fields : []) {
    if (!field.expires) continue;
    const value = values[field.key];
    if (!isIsoDate(value)) continue;
    const daysLeft = daysUntil(value, today);
    out.push({
      key: field.key,
      label: field.label,
      date: value,
      daysLeft,
      word: expiryWord(daysLeft),
      level: expiryLevel(daysLeft),
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// --- Verknüpfungen --------------------------------------------------------------------------------

// A↔B und B↔A sind dieselbe Kante. Damit der gewöhnliche Unique-Index in 015 das durchsetzen kann,
// liegt immer das kleinere "typ:id" auf der A-Seite. Verglichen wird erst der Typ und dann die
// Zahl — nicht die Zeichenkette "typ:id" als Ganzes, sonst stünde 10 vor 9.
function normalizePair(aType, aId, bType, bId) {
  const a = { type: String(aType), id: Number(aId) };
  const b = { type: String(bType), id: Number(bId) };
  const swap = a.type === b.type ? a.id > b.id : a.type > b.type;
  const [first, second] = swap ? [b, a] : [a, b];
  return { a_type: first.type, a_id: first.id, b_type: second.type, b_id: second.id };
}

function normalizeRelationLabel(value) {
  return str(value, MAX_RELATION_LABEL).replace(/\s+/g, " ").trim();
}

// Sprungziel je Zieltyp. Rein clientseitige Hashes — hier, weil der Server sie in GET /api/related
// gleich mitliefert und die Oberfläche sonst dieselbe Zuordnung ein zweites Mal pflegen müsste.
// `rackId` kommt nur bei Rack-Geräten vor (die Schrank-Ansicht adressiert den Schrank, nicht das
// Gerät darin).
function relationHref(type, id, customerId, rackId) {
  switch (type) {
    case "general_device": return `#/kunden/${customerId}/geraete/${id}`;
    case "device": return rackId ? `#/schrank/${rackId}` : "";
    case "asset": return `#/kunden/${customerId}/assets/${id}`;
    case "document": return `#/kunden/${customerId}/dokumente/${id}`;
    case "credential": return `#/kunden/${customerId}/it-doku?tab=access-credentials`;
    case "license": return `#/kunden/${customerId}/it-doku?tab=licenses`;
    case "it_user": return `#/kunden/${customerId}/it-doku?tab=users`;
    case "location": return `#/kunden/${customerId}/it-doku?tab=network-overview&location=${id}`;
    default: return "";
  }
}

// --- CSV ------------------------------------------------------------------------------------------

// Semikolon als Trennzeichen und BOM davor: eine deutsche Excel-Installation öffnet eine
// Komma-CSV ohne BOM als eine einzige Spalte voller Fragezeichen. Der führende Apostroph vor
// =+-@ verhindert, dass Excel eine Zelle als Formel ausführt (CSV-Injection).
function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "boolean") text = value ? "ja" : "nein";
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

// Eine Datei je Typ und Kunde: alle Felder des Typs als Spalten, dazu Name, Schlagworte und
// Bemerkung. Verweisfelder stehen mit ihrem aufgelösten Namen drin (`refNames`), sonst läge in der
// Tabelle "general_device:12" — für einen Menschen unbrauchbar.
function toCsv(fields, assets, refNames) {
  const names = refNames instanceof Map ? refNames : new Map();
  const header = ["Name", ...fields.map((f) => f.label), "Schlagworte", "Bemerkung", "Zuletzt geändert"];
  const lines = [header.map(csvCell).join(";")];
  for (const asset of assets) {
    const values = asset.values_json && typeof asset.values_json === "object" ? asset.values_json : {};
    const row = [asset.name];
    for (const field of fields) {
      const value = values[field.key];
      if (value === undefined || value === null) { row.push(""); continue; }
      if (field.type === "device_ref") { row.push(names.get(String(value)) || String(value)); continue; }
      if (field.type === "document_ref") { row.push(names.get(`document:${value}`) || String(value)); continue; }
      row.push(value);
    }
    row.push(Array.isArray(asset.tags_json) ? asset.tags_json.join(", ") : "");
    row.push(asset.notes || "");
    row.push(asset.updated_at ? new Date(asset.updated_at).toISOString().slice(0, 10) : "");
    lines.push(row.map(csvCell).join(";"));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

// Dateiname für den Download — dieselbe Bereinigung wie docs.exportFilename, nur mit anderem
// Rückfallwert.
function csvFilename(customerName, typeName) {
  const clean = (s) => String(s || "")
    .replace(/[^\p{L}\p{N} _.-]/gu, "")
    .replace(/\s+/g, " ")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.\s]+/, "")
    .trim()
    .slice(0, 60);
  const parts = [clean(customerName), clean(typeName)].filter(Boolean);
  return `${parts.join(" - ") || "Assets"}.csv`;
}

// --- Typkopf ----------------------------------------------------------------------------------------

function normalizeTypeName(value) {
  return str(value, MAX_TYPE_NAME).replace(/\s+/g, " ").trim();
}

function normalizeTypeDescription(value) {
  return str(value, MAX_TYPE_DESCRIPTION).replace(/\s+/g, " ").trim();
}

function normalizeIcon(value) {
  const icon = String(value === null || value === undefined ? "" : value).trim();
  return ASSET_ICONS.includes(icon) ? icon : "box";
}

function normalizeSortOrder(value, fallback) {
  const n = parseNumber(value);
  if (n === null) return Number.isInteger(fallback) ? fallback : 100;
  return Math.min(Math.max(Math.round(n), 0), 9999);
}

function listFields(fields) {
  const shown = (Array.isArray(fields) ? fields : []).filter((f) => f.show_in_list);
  // Ein Typ ohne einziges Listenfeld ergäbe eine Tabelle mit nur einer Spalte "Name" — dann lieber
  // die ersten drei Felder zeigen, als dem Benutzer eine leere Tabelle zu erklären.
  return shown.length > 0 ? shown : (Array.isArray(fields) ? fields : []).slice(0, 3);
}

module.exports = {
  ASSET_ICONS,
  FIELD_TYPES,
  REF_TYPES,
  RELATION_TYPES,
  RELATION_TARGETS,
  MAX_FIELDS,
  MAX_NAME,
  normalizeName,
  normalizeNotes,
  normalizeTags,
  normalizeFieldKey,
  normalizeTypeName,
  normalizeTypeDescription,
  normalizeIcon,
  normalizeSortOrder,
  normalizeRelationLabel,
  parseFields,
  validateValues,
  isIsoDate,
  daysUntil,
  expiryWord,
  expiryLevel,
  expiryEntries,
  normalizePair,
  relationHref,
  listFields,
  toCsv,
  csvFilename,
};
