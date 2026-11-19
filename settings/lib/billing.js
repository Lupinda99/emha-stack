// Exportvorlagen der Abrechnung (Tiefe-Audit A3 Paket 2 / A4 settings Paket 1). settings hält nur
// Vorlagen und Zugangsdaten; die Abrechnung selbst (Zeiten, Verträge, Läufe) bleibt in tickets.
//
//   billing_templates  eine Zeile je Vorlage: Art (datev_csv|csv|pdf|lexoffice|sevdesk), Name,
//                      aktiv, Standard, config_json (nie geheim, geprüft mit
//                      client/billing-formats.js normalizeConfig), secret_enc (API-Schlüssel,
//                      AES-256-GCM über lib/secrets.js, AAD "billing_templates.secret:<id>")
//   billing_pushes     Sperre gegen doppelte Übertragung: eine Zeile je Laufnummer (P2)
//
// Wechselt die Art, wird das Geheimnis verworfen (gleiches Muster wie beim Mail-Konnektor).
// Ausgeliefert wird das Geheimnis nie — nur „gesetzt am … von …".
"use strict";
const secrets = require("./secrets");
const F = require("@emha/stack-core/billing-formats");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS billing_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL DEFAULT '{}',
  secret_enc TEXT,
  secret_set_at INTEGER,
  secret_set_by TEXT,
  checked_at INTEGER,
  check_ok INTEGER,
  check_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS billing_pushes (
  run_no TEXT PRIMARY KEY,
  template_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  external_id TEXT,
  external_url TEXT,
  demo INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const aadOf = (id) => `billing_templates.secret:${id}`;

function ensureBillingSchema(db) {
  db.exec(SCHEMA);
}

// Ablage für Inventur, Selbsttest und Umschlüsselung (lib/secrets.js).
secrets.registerStore("billing", {
  label: "Abrechnung (Exportvorlagen)",
  entries(db) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'billing_templates'").get()) return [];
    return db.prepare("SELECT id, secret_enc FROM billing_templates WHERE secret_enc IS NOT NULL").all().map((r) => ({ aad: aadOf(r.id), value: r.secret_enc }));
  },
  replace(db, changes) {
    const upd = db.prepare("UPDATE billing_templates SET secret_enc = ? WHERE id = ?");
    for (const [aad, value] of Object.entries(changes)) {
      const id = Number(String(aad).split(":").pop());
      if (Number.isInteger(id)) upd.run(value, id);
    }
  },
});

function parse(json) {
  try {
    const v = JSON.parse(json || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

// Ausgabeform, NIE mit Geheimnis. `internal` liefert zusätzlich die Fähigkeiten für tickets.
function row(r) {
  const kind = F.KINDS[r.kind] || { label: r.kind, file: null, push: false };
  return {
    id: r.id, name: r.name, kind: r.kind, kindLabel: kind.label, active: !!r.active, isDefault: !!r.is_default,
    config: parse(r.config_json),
    hasSecret: !!r.secret_enc, secretSetAt: r.secret_set_at || null, secretSetBy: r.secret_set_by || null,
    checkedAt: r.checked_at || null, checkOk: r.check_ok == null ? null : !!r.check_ok, checkError: r.check_error || null,
    capabilities: { file: kind.file, push: kind.push },
    updatedAt: r.updated_at, updatedBy: r.updated_by || null,
  };
}

function list(db, { activeOnly = false } = {}) {
  return db.prepare(`SELECT * FROM billing_templates ${activeOnly ? "WHERE active = 1" : ""} ORDER BY is_default DESC, name COLLATE NOCASE`).all().map(row);
}

function get(db, id) {
  const r = db.prepare("SELECT * FROM billing_templates WHERE id = ?").get(Number(id) || 0);
  return r ? row(r) : null;
}

// Prüfung als eigener, ablehnender Schritt vor dem Speichern. Liefert { value } oder { errors }.
function validate(body, existing = null) {
  const b = body && typeof body === "object" ? body : {};
  const errors = {};
  const name = String(b.name == null ? "" : b.name).replace(/\s+/g, " ").trim();
  if (!name) errors.name = "Bitte einen Namen angeben.";
  else if (name.length > 80) errors.name = "Höchstens 80 Zeichen.";
  const kind = b.kind === undefined && existing ? existing.kind : b.kind;
  if (!F.KINDS[kind]) errors.kind = "Bitte eine Art wählen.";
  const cfg = F.KINDS[kind] ? F.normalizeConfig(kind, b.config === undefined && existing ? existing.config : b.config) : { value: {} };
  if (cfg.errors) for (const [k, v] of Object.entries(cfg.errors)) errors[`config.${k}`] = v;
  let secret;
  if (b.secret !== undefined && b.secret !== null && b.secret !== "") {
    secret = String(b.secret).trim();
    if (!F.KINDS[kind] || !F.KINDS[kind].push) errors.secret = "Diese Art braucht keinen API-Schlüssel.";
    else if (secret.length < 8 || secret.length > 500 || /\s/.test(secret)) errors.secret = "Der API-Schlüssel sieht nicht gültig aus.";
  }
  if (Object.keys(errors).length) return { errors };
  return {
    value: {
      name, kind, config: cfg.value, secret, clearSecret: b.clearSecret === true,
      active: b.active === undefined ? (existing ? existing.active : true) : b.active !== false,
    },
  };
}

function create(db, v, actor, now = Date.now()) {
  return db.transaction(() => {
    const first = !db.prepare("SELECT 1 FROM billing_templates").get();
    const id = db.prepare(
      "INSERT INTO billing_templates (name, kind, active, is_default, config_json, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(v.name, v.kind, v.active ? 1 : 0, first ? 1 : 0, JSON.stringify(v.config), now, now, actor || null).lastInsertRowid;
    if (v.secret) setSecret(db, id, v.secret, actor, now);
    return get(db, id);
  })();
}

function update(db, id, v, actor, now = Date.now()) {
  return db.transaction(() => {
    const before = db.prepare("SELECT * FROM billing_templates WHERE id = ?").get(id);
    const kindChanged = before.kind !== v.kind;
    db.prepare("UPDATE billing_templates SET name = ?, kind = ?, active = ?, config_json = ?, updated_at = ?, updated_by = ? WHERE id = ?")
      .run(v.name, v.kind, v.active ? 1 : 0, JSON.stringify(v.config), now, actor || null, id);
    // Art gewechselt oder ausdrücklich entfernt: Geheimnis verwerfen, Verbindungsprüfung zurücksetzen.
    if (kindChanged || v.clearSecret) {
      db.prepare("UPDATE billing_templates SET secret_enc = NULL, secret_set_at = NULL, secret_set_by = NULL, checked_at = NULL, check_ok = NULL, check_error = NULL WHERE id = ?").run(id);
    }
    if (v.secret) setSecret(db, id, v.secret, actor, now);
    // Eine inaktive Vorlage ist nie Standard.
    if (!v.active && before.is_default) db.prepare("UPDATE billing_templates SET is_default = 0 WHERE id = ?").run(id);
    return { template: get(db, id), secretDropped: !!before.secret_enc && (kindChanged || v.clearSecret) && !v.secret };
  })();
}

function setSecret(db, id, secret, actor, now) {
  db.prepare("UPDATE billing_templates SET secret_enc = ?, secret_set_at = ?, secret_set_by = ?, checked_at = NULL, check_ok = NULL, check_error = NULL WHERE id = ?")
    .run(secrets.seal(secret, aadOf(id)), now, actor || null, id);
}

// Klartext des Schlüssels — nur für die Übertragung in settings selbst, nie nach außen.
function secretOf(db, id) {
  const r = db.prepare("SELECT secret_enc FROM billing_templates WHERE id = ?").get(id);
  return r && r.secret_enc ? secrets.open(r.secret_enc, aadOf(id)) : null;
}

function setDefault(db, id) {
  db.transaction(() => {
    db.prepare("UPDATE billing_templates SET is_default = 0").run();
    db.prepare("UPDATE billing_templates SET is_default = 1, active = 1 WHERE id = ?").run(id);
  })();
  return get(db, id);
}

function remove(db, id) {
  db.transaction(() => {
    const was = db.prepare("SELECT is_default FROM billing_templates WHERE id = ?").get(id);
    db.prepare("DELETE FROM billing_templates WHERE id = ?").run(id);
    // Standard wandert zur ältesten aktiven Vorlage, sonst gibt es keinen.
    if (was && was.is_default) {
      const next = db.prepare("SELECT id FROM billing_templates WHERE active = 1 ORDER BY id LIMIT 1").get();
      if (next) db.prepare("UPDATE billing_templates SET is_default = 1 WHERE id = ?").run(next.id);
    }
  })();
}

function recordCheck(db, id, ok, error, now = Date.now()) {
  db.prepare("UPDATE billing_templates SET checked_at = ?, check_ok = ?, check_error = ? WHERE id = ?").run(now, ok ? 1 : 0, ok ? null : String(error || "").slice(0, 300), id);
}

module.exports = { ensureBillingSchema, list, get, validate, create, update, setDefault, remove, secretOf, recordCheck, aadOf, row };
