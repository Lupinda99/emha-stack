// Rollen (Rechtegruppen) — Nutzerwunsch 2026-09-25: „so viel wie möglich einstellen, per
// Kippschalter oder mit Rechtegruppen".
//
// Eine Rolle ist ein Name plus eine Menge von Rechte-Schlüsseln aus dem Katalog
// (client/stack-perms.js). Nutzer bekommen Rollen; ihre Rechte sind die Vereinigung. Ohne Rolle
// gelten die Standardrechte des Katalogs (= Verhalten vor der Rollenverwaltung). Die Apps fragen
// über GET /api/internal/permissions?user=… nach (client/stack-perms.js, Cache 60 s).
//
// Tabellen (settings.sqlite, angelegt in ensureRolesSchema):
//   roles       id, name (eindeutig), description, permissions_json, created_at, updated_at, updated_by
//   user_roles  username, role_id — ein Nutzer, eine Rolle; fällt mit der Rolle weg
//
// Die Rolle mit is_default = 1 („Standard – alle ohne Rolle“) gilt für jeden Nutzer ohne Rolle.
// Sie lässt sich bearbeiten, aber nicht löschen und nicht zuweisen (Review 2026-09-25: vorher
// bekam ein Nutzer, dessen letzte Rolle gelöscht wurde, fest eingebaute Standardrechte — jetzt
// entscheidet der Admin, was „ohne Rolle“ heißt).
"use strict";

const { CATALOG, ALL_KEYS, STANDARD_KEYS } = require("../client/stack-perms");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  permissions_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS user_roles (
  username TEXT NOT NULL COLLATE NOCASE,
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY (username, role_id)
);
CREATE INDEX IF NOT EXISTS user_roles_role ON user_roles (role_id);
`;

// Vorlagen beim ersten Start — nur Angebote, niemand bekommt sie automatisch. Jede ist ein
// vollständiges Profil über alle Apps, weil die Rollen eines Nutzers zusammen ALLES regeln.
const STD = new Set(STANDARD_KEYS);
const RMM_OPERATOR = [
  "rmm.view", "rmm.command.inventory", "rmm.command.service", "rmm.agent.link", "rmm.alerts.ack",
  "rmm.service.read", "rmm.service.control", "rmm.process.read", "rmm.eventlog.read", "rmm.files.read",
  "rmm.registry.read", "rmm.patch.scan", "rmm.software.read", "rmm.power.wake", "rmm.user.message",
];
const without = (keys, ...drop) => keys.filter((k) => !drop.includes(k));
const TEMPLATES = [
  {
    name: "Techniker",
    description: "Tickets, Zeiten und Dokumentation wie bisher, dazu RMM-Werkzeuge zum Ansehen und Dienste steuern.",
    permissions: [...STD, ...RMM_OPERATOR],
  },
  {
    name: "Techniker mit RMM-Vollzugriff",
    description: "Wie Techniker, dazu alle RMM-Werkzeuge (Konsole, Skripte, Updates, Fernsteuerung).",
    permissions: [...STD, ...ALL_KEYS.filter((k) => k.startsWith("rmm."))],
  },
  {
    name: "Werkstatt",
    description: "Tickets und Zeiten, ohne Abrechnung und Preise; Dokumentation bearbeiten.",
    permissions: without([...STD], "abrechnung.sehen", "abrechnung.export", "preise.sehen", "vertraege.verwalten", "doku.export"),
  },
  {
    name: "Buchhaltung",
    description: "Abrechnung, Preise, Verträge und Kundenstamm; keine Passwörter, Dokumentation nur lesen.",
    permissions: [
      "tickets.alle-sehen", "tickets.offene-pool-sehen", "tickets.kommentieren",
      "zeiten.fremde-bearbeiten", "abrechnung.sehen", "abrechnung.export", "preise.sehen",
      "vertraege.verwalten", "vertraege.loeschen", "kunden.verwalten",
      "rmm.view",
      "customers.anlegen", "customers.bearbeiten", "customers.kontakte", "customers.import",
    ],
  },
  {
    name: "Azubi",
    description: "Eigene und nicht zugewiesene Tickets, Zeiten und Material erfassen; keine Passwörter, keine Abrechnung.",
    permissions: [
      "tickets.offene-pool-sehen", "tickets.anlegen", "tickets.bearbeiten", "tickets.kommentieren", "tickets.planen",
      "zeiten.erfassen", "material.erfassen", "doku.write", "rmm.view",
    ],
  },
  {
    name: "Nur lesen",
    description: "Sieht Tickets und Dokumentation (ohne Passwörter), ändert nichts.",
    permissions: ["tickets.alle-sehen", "tickets.offene-pool-sehen", "rmm.view"],
  },
];

const DEFAULT_ROLE = {
  name: "Standard – alle ohne Rolle",
  description: "Gilt für jeden Nutzer, dem keine Rolle zugewiesen ist. Ab Werk genau die Rechte von vor der Rollenverwaltung.",
};

function ensureRolesSchema(db) {
  db.exec(SCHEMA);
  ensureTemplates(db);
  if (!db.prepare("SELECT 1 FROM schema_version WHERE version = 3").get()) {
    const now = Date.now();
    db.transaction(() => {
      const cols = db.prepare("PRAGMA table_info(roles)").all().map((c) => c.name);
      if (!cols.includes("is_default")) db.exec("ALTER TABLE roles ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0");
      db.prepare(
        "INSERT INTO roles (name, description, permissions_json, created_at, updated_at, updated_by, is_default) VALUES (?, ?, ?, ?, ?, 'vorlage', 1)"
      ).run(DEFAULT_ROLE.name, DEFAULT_ROLE.description, JSON.stringify(normalizeKeys(STANDARD_KEYS)), now, now);
      db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (3, ?)").run(now);
    })();
  }
}

function ensureTemplates(db) {
  const has = db.prepare("SELECT 1 FROM schema_version WHERE version = 2").get();
  if (has) return;
  const now = Date.now();
  const insert = db.prepare(
    "INSERT OR IGNORE INTO roles (name, description, permissions_json, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, 'vorlage')"
  );
  db.transaction(() => {
    for (const t of TEMPLATES) insert.run(t.name, t.description, JSON.stringify(normalizeKeys(t.permissions)), now, now);
    db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (2, ?)").run(now);
  })();
}

// Nur bekannte Schlüssel, ohne Doppelte, in Katalog-Reihenfolge.
function normalizeKeys(keys) {
  const wanted = new Set((Array.isArray(keys) ? keys : []).map(String));
  return ALL_KEYS.filter((k) => wanted.has(k));
}

function rowToRole(r, memberCount) {
  let permissions = [];
  try {
    permissions = normalizeKeys(JSON.parse(r.permissions_json));
  } catch {
    permissions = [];
  }
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    permissions,
    isDefault: !!r.is_default,
    updatedAt: r.updated_at,
    updatedBy: r.updated_by,
    ...(memberCount !== undefined ? { memberCount } : {}),
  };
}

function listRoles(db) {
  const counts = new Map(db.prepare("SELECT role_id, count(*) AS n FROM user_roles GROUP BY role_id").all().map((r) => [r.role_id, r.n]));
  return db.prepare("SELECT * FROM roles ORDER BY is_default DESC, name COLLATE NOCASE").all().map((r) => rowToRole(r, counts.get(r.id) || 0));
}

function getRole(db, id) {
  const r = db.prepare("SELECT * FROM roles WHERE id = ?").get(Number(id));
  return r ? rowToRole(r) : null;
}

// Validierung als eigener Schritt (Bauregel 16).
function validateRole(body) {
  const b = body || {};
  const errors = {};
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name) errors.name = "Bitte einen Namen angeben.";
  else if (name.length > 60) errors.name = "Höchstens 60 Zeichen.";
  const description = typeof b.description === "string" ? b.description.trim().slice(0, 300) : "";
  if (b.permissions !== undefined && !Array.isArray(b.permissions)) errors.permissions = "Rechte als Liste erwartet.";
  const unknown = (Array.isArray(b.permissions) ? b.permissions : []).filter((k) => !ALL_KEYS.includes(String(k)));
  if (unknown.length) errors.permissions = `Unbekannte Rechte: ${unknown.slice(0, 5).join(", ")}`;
  if (Object.keys(errors).length) return { errors };
  return { value: { name, description, permissions: normalizeKeys(b.permissions) } };
}

function createRole(db, value, actor) {
  const now = Date.now();
  const r = db
    .prepare("INSERT INTO roles (name, description, permissions_json, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?)")
    .run(value.name, value.description, JSON.stringify(value.permissions), now, now, actor || null);
  return getRole(db, r.lastInsertRowid);
}

function updateRole(db, id, value, actor) {
  db.prepare("UPDATE roles SET name = ?, description = ?, permissions_json = ?, updated_at = ?, updated_by = ? WHERE id = ?")
    .run(value.name, value.description, JSON.stringify(value.permissions), Date.now(), actor || null, Number(id));
  return getRole(db, id);
}

function deleteRole(db, id) {
  return db.prepare("DELETE FROM roles WHERE id = ? AND is_default = 0").run(Number(id)).changes > 0;
}

function defaultRole(db) {
  const r = db.prepare("SELECT * FROM roles WHERE is_default = 1 ORDER BY id LIMIT 1").get();
  return r ? rowToRole(r) : null;
}

function rolesOfUser(db, username) {
  return db
    .prepare("SELECT r.* FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.username = ? ORDER BY r.name COLLATE NOCASE")
    .all(String(username || ""))
    .map((r) => rowToRole(r));
}

function assignments(db) {
  const out = {};
  for (const r of db.prepare("SELECT username, role_id FROM user_roles").all()) {
    (out[r.username.toLowerCase()] = out[r.username.toLowerCase()] || []).push(r.role_id);
  }
  return out;
}

function setUserRoles(db, username, roleIds) {
  const user = String(username || "").trim();
  const ids = [...new Set((Array.isArray(roleIds) ? roleIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const known = new Set(db.prepare("SELECT id FROM roles WHERE is_default = 0").all().map((r) => r.id));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) return { error: "Unbekannte Rolle." };
  db.transaction(() => {
    db.prepare("DELETE FROM user_roles WHERE username = ?").run(user);
    const ins = db.prepare("INSERT INTO user_roles (username, role_id) VALUES (?, ?)");
    for (const id of ids) ins.run(user, id);
  })();
  return { roles: rolesOfUser(db, user) };
}

// Die eigentliche Auskunft: mit Rolle die Vereinigung, ohne Rolle die Standard-Rolle.
function effectivePermissions(db, username) {
  const roles = rolesOfUser(db, username).filter((r) => !r.isDefault);
  if (roles.length === 0) {
    const d = defaultRole(db);
    return { source: "standard", roles: [], permissions: d ? d.permissions : [...STANDARD_KEYS] };
  }
  const set = new Set(roles.flatMap((r) => r.permissions));
  return { source: "rollen", roles: roles.map((r) => r.name), permissions: ALL_KEYS.filter((k) => set.has(k)) };
}

module.exports = {
  CATALOG, ensureRolesSchema, listRoles, getRole, defaultRole, validateRole, createRole, updateRole, deleteRole,
  rolesOfUser, assignments, setUserRoles, effectivePermissions, TEMPLATES,
};
