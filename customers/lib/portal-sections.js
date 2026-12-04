// P9 portal-eins: Abschnittsschalter des Kundenportals je Kunde (customers.portal_sections_json,
// Migration 17). Vorgabe AUS -- ein fehlender Schlüssel, ein kaputtes JSON oder ein Wert, der kein
// echter Wahrheitswert ist, bedeutet immer „aus“. Die eingeschalteten Abschnitte reisen im
// signierten X-Portal-Context (lib/portal-context.js, Feld `sections`) zu den Ziel-Apps, die sie
// selbst prüfen (status: Abschnitt „status“, share: Abschnitt „files“, doku: Abschnitt „devices“).
//
// Reine Funktionen, kein I/O -- server.js und lib/portal-internal.js benutzen sie.
"use strict";

const SECTIONS = [
  { key: "status", label: "Status", hint: "Zustand der für das Portal markierten Monitore (status)" },
  { key: "files", label: "Dateien", hint: "Freigaben aus dem Dateiversand und „Datei an uns senden“ (share)" },
  { key: "devices", label: "Geräte", hint: "Geräteliste des Kunden mit Zustand, Updates, Alter und Garantie (doku)" },
];
const KEYS = SECTIONS.map((s) => s.key);
const DEFAULT_JSON = JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, false])));

// Gespeicherter Wert → vollständiges Objekt {status, files, devices} mit echten Wahrheitswerten.
function parse(json) {
  let raw = null;
  try {
    raw = JSON.parse(json || "{}");
  } catch {
    raw = null;
  }
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return Object.fromEntries(KEYS.map((k) => [k, src[k] === true]));
}

// Ablehnender Schritt vor dem Speichern (Bauregel 16): Teilaktualisierung erlaubt, aber nur
// bekannte Schlüssel mit echten Wahrheitswerten -- alles andere ist ein Fehler, kein stilles Ignorieren.
function validate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Ungültige Angabe zu den Portal-Abschnitten." };
  const keys = Object.keys(body);
  if (!keys.length) return { error: "Kein Portal-Abschnitt angegeben." };
  const value = {};
  for (const k of keys) {
    if (!KEYS.includes(k)) return { error: `Unbekannter Portal-Abschnitt „${String(k).slice(0, 40)}“.` };
    if (typeof body[k] !== "boolean") return { error: "Portal-Abschnitte lassen sich nur ein- oder ausschalten (ja/nein)." };
    value[k] = body[k];
  }
  return { value };
}

function enabledKeys(sections) {
  return KEYS.filter((k) => !!(sections && sections[k] === true));
}

function serialize(sections) {
  return JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, !!(sections && sections[k] === true)])));
}

function labelOf(key) {
  const s = SECTIONS.find((x) => x.key === key);
  return s ? s.label : key;
}

module.exports = { SECTIONS, KEYS, DEFAULT_JSON, parse, validate, enabledKeys, serialize, labelOf };
