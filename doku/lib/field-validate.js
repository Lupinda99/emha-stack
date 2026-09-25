// Feldprüfung für Datumsfelder der IT-Dokumentation (Tiefen-Audit A1, Befund 1 und 18).
//
// `licenses.ablaufdatum` und `general_devices.warranty_until` sind TEXT-Spalten. Ein Wert wie
// `2026-02-30` passte auf die Regex-Wache der Fristen-Abfragen, danach scheiterte der Cast
// `::date` mit einem 500er — Ablauf-Dashboard, Kundenliste, Kunden-Dashboard und Cockpit fielen
// damit für ALLE Kunden aus. Ein deutsches Datum wie `31.12.2026` fiel dagegen still aus allen
// Fristen heraus.
//
// Deshalb zwei Schritte:
//   1. Beim Speichern (server.js insertRecordRow/PATCH, Excel-Import): normalizeDate() nimmt ISO
//      oder TT.MM.JJJJ an, speichert immer ISO und lehnt ein unmögliches Datum mit 400 ab —
//      ein eigener, ablehnender Schritt VOR dem Schreiben (Bauregel 16).
//   2. Beim Lesen (Altbestand): safeDateSql() castet nur, was wirklich ein Datum ist.
"use strict";

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DE_RE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;

function isRealDate(y, m, d) {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

function iso(y, m, d) {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Ergebnis: { ok: true, value } mit ISO-Datum oder "" (leer bleibt erlaubt), sonst
// { ok: false, error } mit deutscher Meldung. Wirft nie.
function normalizeDate(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: true, value: "" };
  // Ein vollständiger Zeitstempel (z. B. aus einer Excel-Zelle) zählt mit seinem Datumsteil.
  const isoPart = /^\d{4}-\d{2}-\d{2}T/.test(text) ? text.slice(0, 10) : text;
  let m = ISO_RE.exec(isoPart);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (isRealDate(y, mo, d)) return { ok: true, value: iso(y, mo, d) };
    return { ok: false, error: `„${text}" ist kein gültiges Datum.` };
  }
  m = DE_RE.exec(text);
  if (m) {
    const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (isRealDate(y, mo, d)) return { ok: true, value: iso(y, mo, d) };
    return { ok: false, error: `„${text}" ist kein gültiges Datum.` };
  }
  return { ok: false, error: `„${text}" ist kein Datum. Erlaubt sind JJJJ-MM-TT oder TT.MM.JJJJ.` };
}

// SQL-Ausdruck, der eine TEXT-Spalte nur dann als DATE liefert, wenn sie ein echtes ISO-Datum
// enthält, sonst NULL. Bewusst CASE statt `regex AND spalte::date …` in der WHERE-Klausel:
// Postgres garantiert für AND keine Auswertungsreihenfolge, der Cast kann also VOR der Wache
// laufen. CASE wertet die Bedingung zuerst aus. pg_input_is_valid gibt es ab Postgres 16.
// `column` ist immer ein fester Spaltenname aus dem Code, nie eine Eingabe.
function safeDateSql(column) {
  if (!/^[a-z_][a-z0-9_.]*$/i.test(column)) throw new Error(`safeDateSql: ungültiger Spaltenname ${column}`);
  return `(CASE WHEN ${column} ~ '^\\d{4}-\\d{2}-\\d{2}$' AND pg_input_is_valid(${column}, 'date') THEN ${column}::date END)`;
}

module.exports = { normalizeDate, safeDateSql, isRealDate };
