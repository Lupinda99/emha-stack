// Import und Export der Ansprechpartner als CSV (Tiefe-Runde 2026-09-26, customers Paket 7).
//
// Export: alle lebenden Ansprechpartner lebender Kunden (optional nur eines Kunden), BOM +
// Semikolon wie der Kunden-Export. Portalzugang und Protokoll gehören NICHT hinein.
//
// Import in zwei Schritten — Vorschau (planContactImport, schreibt nichts) und Ausführen
// (derselbe Plan, dann applyContactImport). Zuordnung zum Kunden über die Kundennummer, sonst über
// den Namen. Dublettenprüfung je Kunde über die E-Mail-Adresse, ohne Adresse über den Namen.
// Zwei Modi:
//   neu        — nur neue Ansprechpartner anlegen, Dubletten überspringen
//   ergaenzen  — zusätzlich bestehende Ansprechpartner um LEERE Felder und fehlende Rollen
//                ergänzen. Ein vorhandener, abweichender Wert wird NIE überschrieben, sondern in
//                der Vorschau als „abweichend" gemeldet (Bauregel: nie still überschreiben).
// Portalzugang kommt nie aus einer Datei. „Hauptkontakt" und „Hauptkontakt für" werden nur gesetzt,
// wenn der Kunde dafür noch niemanden hat.
"use strict";

const V = require("./validate");
const { parseRows, detectDelimiter, stripBom, headerKey, csvCell } = require("./csv");
const { findByNormalizedName } = require("./db");
const { parseList, insertContact, updateContact } = require("./contacts");

const MODES = ["neu", "ergaenzen"];
const MAX_ROWS = 5000;

const HEADER_MAP = {
  kundennummer: "customerNumber", kundennr: "customerNumber", nummer: "customerNumber", customernumber: "customerNumber",
  kunde: "customerName", firma: "customerName", firmenname: "customerName", customer: "customerName",
  name: "name", ansprechpartner: "name", kontakt: "name", vollername: "name",
  funktion: "role", position: "role", titel: "role", jobtitle: "role",
  rollen: "roles", rolle: "roles", roles: "roles",
  hauptkontaktfür: "mainRoles", hauptkontaktfuer: "mainRoles", mainroles: "mainRoles",
  email: "email", emailadresse: "email", mail: "email",
  telefon: "phone", tel: "phone", phone: "phone", telefonnummer: "phone",
  mobil: "mobile", handy: "mobile", mobile: "mobile", mobilnummer: "mobile",
  bevorzugterkanal: "preferredChannel", kanal: "preferredChannel", channel: "preferredChannel",
  erreichbarkeit: "availability", erreichbar: "availability", availability: "availability",
  hauptkontakt: "isPrimary", primary: "isPrimary",
  notiz: "notes", notizen: "notes", bemerkung: "notes", notes: "notes",
};

const EXPORT_COLUMNS = [
  ["Kundennummer", (k) => k.customerNumber],
  ["Kunde", (k) => k.customerName],
  ["Name", (k) => k.name],
  ["Funktion", (k) => k.role],
  ["Rollen", (k) => (k.roles || []).map((r) => V.CONTACT_ROLE_LABELS[r]).join(", ")],
  ["Hauptkontakt für", (k) => (k.mainRoles || []).map((r) => V.CONTACT_ROLE_LABELS[r]).join(", ")],
  ["E-Mail", (k) => k.email],
  ["Telefon", (k) => k.phone],
  ["Mobil", (k) => k.mobile],
  ["Bevorzugter Kanal", (k) => (k.preferredChannel ? V.CONTACT_CHANNEL_LABELS[k.preferredChannel] : "")],
  ["Erreichbarkeit", (k) => k.availability],
  ["Hauptkontakt", (k) => (k.isPrimary ? "Ja" : "")],
  ["Notiz", (k) => k.notes],
];

function contactsToCsv(list) {
  const lines = [EXPORT_COLUMNS.map(([label]) => csvCell(label)).join(";")];
  for (const k of list) lines.push(EXPORT_COLUMNS.map(([, get]) => csvCell(get(k))).join(";"));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

function contactsTemplate() {
  const sample = ["K-1001", "Musterbau GmbH", "Petra Musterfrau", "Verwaltungsleitung", "Entscheider, Buchhaltung", "Buchhaltung", "petra@musterbau.example", "0731 1234560", "", "E-Mail", "Mo–Fr 8–12 Uhr", "Ja", "Beispielzeile — darf gelöscht werden"];
  return "﻿" + EXPORT_COLUMNS.map(([label]) => csvCell(label)).join(";") + "\r\n" + sample.map(csvCell).join(";") + "\r\n";
}

const truthy = (v) => /^(ja|j|yes|y|1|x|true|wahr)$/i.test(String(v || "").trim());

function channelKey(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return null;
  return V.CONTACT_CHANNELS.find((c) => c === s || V.CONTACT_CHANNEL_LABELS[c].toLowerCase() === s) || s;
}

function parseContactCsv(text) {
  const clean = stripBom(String(text == null ? "" : text));
  if (!clean.trim()) return { error: "Die Datei ist leer" };
  const delimiter = detectDelimiter(clean.split(/\r?\n/, 1)[0] || "");
  const rows = parseRows(clean, delimiter);
  if (rows.length < 2) return { error: "Die Datei enthält keine Datenzeilen" };
  if (rows.length - 1 > MAX_ROWS) return { error: `Höchstens ${MAX_ROWS} Zeilen je Datei` };
  const columns = rows[0].map((h) => HEADER_MAP[headerKey(h)] || null);
  if (!columns.includes("name")) return { error: 'Spalte "Name" fehlt in der Kopfzeile' };
  if (!columns.includes("customerNumber") && !columns.includes("customerName")) return { error: 'Spalte "Kundennummer" oder "Kunde" fehlt in der Kopfzeile' };
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const rec = { _line: i + 1 };
    columns.forEach((key, c) => {
      if (!key) return;
      const v = rows[i][c] == null ? "" : String(rows[i][c]).trim();
      if (v !== "") rec[key] = v;
    });
    out.push(rec);
  }
  return { value: { delimiter, rows: out } };
}

const PATCH_LABELS = { role: "Funktion", email: "E-Mail", phone: "Telefon", mobile: "Mobil", notes: "Notiz", availability: "Erreichbarkeit", preferredChannel: "Bevorzugter Kanal", roles: "Rollen", mainRoles: "Hauptkontakt für", isPrimary: "Hauptkontakt" };
const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

// Plan je Zeile: { line, name, customer, action: create|update|skip|error, text, diff, value }.
// Schreibt nichts. `value` ist das validierte Objekt für insertContact/updateContact.
function planContactImport(db, rows, { mode = "neu" } = {}) {
  if (!MODES.includes(mode)) return { error: `Modus muss ${MODES.join(" oder ")} sein` };
  const byNumber = new Map();
  for (const c of db.prepare("SELECT * FROM customers WHERE number IS NOT NULL AND deleted_at IS NULL AND merged_into IS NULL AND purged_at IS NULL").all()) {
    byNumber.set(norm(c.number), c);
  }
  const contactsOf = db.prepare("SELECT * FROM contacts WHERE customer_id = ? AND deleted_at IS NULL");
  const trashedOf = db.prepare("SELECT * FROM contacts WHERE customer_id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL AND merged_into IS NULL");
  const otherByMail = db.prepare("SELECT k.name, c.name AS customer_name FROM contacts k JOIN customers c ON c.id = k.customer_id WHERE k.deleted_at IS NULL AND c.deleted_at IS NULL AND c.merged_into IS NULL AND lower_u(k.email) = ? AND k.customer_id != ? LIMIT 1");
  const seen = new Map();
  // Hauptkontakt/Hauptrollen, die in DIESER Datei schon vergeben wurden (je Kunde).
  const claimed = new Map();
  const plan = [];
  for (const r of rows) {
    const entry = { line: r._line, name: r.name || "", customer: null, action: "error", text: "", diff: [], warnings: [] };
    plan.push(entry);
    let customer = r.customerNumber ? byNumber.get(norm(r.customerNumber)) : null;
    if (!customer && r.customerName) {
      const found = findByNormalizedName(db, r.customerName);
      customer = found && !found.deleted_at ? found : null;
    }
    if (!customer) {
      entry.text = `Kunde „${r.customerNumber || r.customerName || "—"}“ nicht gefunden`;
      continue;
    }
    entry.customer = { id: customer.id, name: customer.name, number: customer.number };
    const input = {
      name: r.name, role: r.role, email: r.email, phone: r.phone, mobile: r.mobile, notes: r.notes,
      availability: r.availability, preferredChannel: channelKey(r.preferredChannel),
      // „Hauptkontakt für" nimmt die Rolle mit (in Dateien steht oft nur eine der beiden Spalten).
      roles: [r.roles, r.mainRoles].filter(Boolean).join(","), mainRoles: r.mainRoles || "",
    };
    const v = V.validateContact(input, { partial: true });
    if (v.error) { entry.text = v.error; continue; }
    const value = v.value;
    if (!value.name) { entry.text = "Name erforderlich"; continue; }
    const wantsPrimary = truthy(r.isPrimary);
    const mailKey = value.email ? value.email.toLowerCase() : null;
    const dupKey = `${customer.id}|${mailKey ? `m:${mailKey}` : `n:${norm(value.name)}`}`;
    if (seen.has(dupKey)) {
      entry.action = "skip";
      entry.text = `Doppelt in der Datei (schon in Zeile ${seen.get(dupKey)})`;
      continue;
    }
    seen.set(dupKey, r._line);
    const existingList = contactsOf.all(customer.id);
    const existing = mailKey
      ? existingList.find((k) => String(k.email || "").toLowerCase() === mailKey)
      : existingList.find((k) => norm(k.name) === norm(value.name));
    // Dieselbe Person liegt im Papierkorb: nicht neu anlegen (sie würde nach der Frist neben der
    // neuen Zeile anonymisiert und ihre Verweise gingen verloren) — wiederherstellen ist der Weg.
    if (!existing) {
      const trashed = trashedOf.all(customer.id).find((k) => (mailKey ? String(k.email || "").toLowerCase() === mailKey : norm(k.name) === norm(value.name)));
      if (trashed) {
        entry.action = "skip";
        entry.contactId = trashed.id;
        entry.text = `Liegt im Papierkorb (${trashed.name}) — wiederherstellen statt neu anlegen? (Papierkorb → Ansprechpartner)`;
        continue;
      }
    }
    if (mailKey) {
      const other = otherByMail.get(mailKey, customer.id);
      if (other) entry.warnings.push(`Dieselbe Adresse hat auch ${other.name} bei ${other.customer_name}`);
    }
    const cl = claimed.get(customer.id) || { primary: false, roles: new Set() };
    claimed.set(customer.id, cl);
    const holdsPrimary = existingList.some((k) => k.is_primary && (!existing || k.id !== existing.id));
    const heldRoles = new Set(existingList.filter((k) => !existing || k.id !== existing.id).flatMap((k) => parseList(k.main_roles_json)));
    const mainRoles = [];
    for (const role of value.mainRoles || []) {
      if (heldRoles.has(role) || cl.roles.has(role)) entry.warnings.push(`Hauptkontakt für ${V.CONTACT_ROLE_LABELS[role]} gibt es schon — nicht geändert`);
      else { mainRoles.push(role); cl.roles.add(role); }
    }
    let primary = false;
    if (wantsPrimary) {
      if (holdsPrimary || cl.primary) entry.warnings.push("Hauptkontakt gibt es schon — nicht geändert");
      else { primary = true; cl.primary = true; }
    }

    if (!existing) {
      entry.action = "create";
      entry.text = "Wird angelegt";
      entry.value = { ...value, mainRoles, isPrimary: primary ? 1 : 0, portalAccess: "none" };
      continue;
    }
    entry.contactId = existing.id;
    if (mode === "neu") {
      entry.action = "skip";
      entry.text = `Gibt es schon (${existing.name}) — übersprungen`;
      continue;
    }
    // ergaenzen: nur leere Felder füllen, Rollen vereinigen.
    const patch = {};
    for (const [key, col, label] of [["role", "role", "Funktion"], ["email", "email", "E-Mail"], ["phone", "phone", "Telefon"], ["mobile", "mobile", "Mobil"], ["notes", "notes", "Notiz"], ["availability", "availability", "Erreichbarkeit"], ["preferredChannel", "preferred_channel", "Bevorzugter Kanal"]]) {
      if (value[key] == null || value[key] === "") continue;
      const cur = existing[col];
      if (cur == null || String(cur).trim() === "") patch[key] = value[key];
      else if (String(cur).trim().toLowerCase() !== String(value[key]).trim().toLowerCase()) entry.warnings.push(`${label} abweichend („${String(cur).slice(0, 60)}“) — nicht überschrieben`);
    }
    const curRoles = parseList(existing.roles_json);
    const addRoles = (value.roles || []).filter((x) => !curRoles.includes(x));
    if (addRoles.length) patch.roles = curRoles.concat(addRoles);
    const curMain = parseList(existing.main_roles_json);
    const addMain = mainRoles.filter((x) => !curMain.includes(x));
    if (addMain.length) {
      patch.roles = patch.roles || curRoles.slice();
      patch.mainRoles = curMain.concat(addMain);
    }
    if (primary && !existing.is_primary) patch.isPrimary = 1;
    if (!Object.keys(patch).length) {
      entry.action = "skip";
      entry.text = "Gibt es schon, nichts zu ergänzen";
      continue;
    }
    entry.action = "update";
    entry.text = `Wird ergänzt: ${existing.name}`;
    entry.diff = Object.keys(patch).map((k) => PATCH_LABELS[k] || k);
    entry.value = patch;
  }
  const count = (a) => plan.filter((p) => p.action === a).length;
  return { value: { mode, rows: plan, created: count("create"), updated: count("update"), skipped: count("skip"), failed: count("error") } };
}

// Führt einen (frisch berechneten) Plan aus — in EINER Transaktion: ein Fehler mittendrin lässt
// nichts halb importiert zurück.
function applyContactImport(db, plan, { actor = null } = {}) {
  db.transaction(() => {
    for (const p of plan.rows) {
      if (p.action === "create") {
        const row = insertContact(db, p.customer.id, p.value, { actor, app: "import" });
        p.contactId = row.id;
        p.text = "Angelegt";
      } else if (p.action === "update") {
        const row = db.prepare("SELECT * FROM contacts WHERE id = ?").get(p.contactId);
        updateContact(db, row, p.value, { actor, app: "import" });
        p.text = `Ergänzt: ${row.name}`;
      }
    }
  })();
  return plan;
}

module.exports = { MODES, HEADER_MAP, EXPORT_COLUMNS, contactsToCsv, contactsTemplate, parseContactCsv, planContactImport, applyContactImport };
