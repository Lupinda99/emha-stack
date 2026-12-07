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
//   catalog_keys  key — welche Katalog-Schlüssel schon in die Rollen eingeordnet sind (syncCatalog)
//
// Die Rolle mit is_default = 1 („Standard – alle ohne Rolle“) gilt für jeden Nutzer ohne Rolle.
// Sie lässt sich bearbeiten, aber nicht löschen und nicht zuweisen (Review 2026-09-25: vorher
// bekam ein Nutzer, dessen letzte Rolle gelöscht wurde, fest eingebaute Standardrechte — jetzt
// entscheidet der Admin, was „ohne Rolle“ heißt).
"use strict";

const { CATALOG, ALL_KEYS, STANDARD_KEYS, READ_KEYS } = require("@emha/stack-core/stack-perms");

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

// Rechte, die früher Standardrechte waren und es nicht mehr sind (Paket H1 „Härtung klein“
// 2026-10-02: „RMM ansehen“ nicht mehr für jeden Angemeldeten, agent-sicherheit.md §9.3 Nr. 3).
// Bestehende Rollen — auch „Standard – alle ohne Rolle“ — speichern ihre Rechte ausdrücklich und
// behalten sie; es gibt nichts umzuschreiben (Rollen-Speicher geprüft: keine Rolle erbt die
// Katalog-Vorgabe zur Laufzeit). Nur wo eine BESTEHENDE Installation ihre Standard-Rolle erst jetzt
// bekommt (Vorlagen da, Standard-Rolle fehlt), gelten die Standardrechte von damals — sonst verlören
// Nutzer ohne Rolle dort still das RMM. Neue Installationen und neue Rollen starten ohne.
const FORMER_STANDARD_KEYS = ["rmm.view"];

// Vorlagen beim ersten Start — nur Angebote, niemand bekommt sie automatisch. Jede ist ein
// vollständiges Profil über alle Apps, weil die Rollen eines Nutzers zusammen ALLES regeln.
const STD = new Set(STANDARD_KEYS);
const RMM_OPERATOR = [
  "rmm.view", "rmm.command.inventory", "rmm.command.service", "rmm.agent.link", "rmm.alerts.ack",
  "rmm.service.read", "rmm.service.control", "rmm.process.read", "rmm.eventlog.read", "rmm.files.read",
  "rmm.registry.read", "rmm.patch.scan", "rmm.software.read", "rmm.power.wake", "rmm.user.message",
];
const without = (keys, ...drop) => keys.filter((k) => !drop.includes(k));
// Techniker arbeiten auch in status, lookup und runbooks über den Standard hinaus (Rechte-Katalog
// 2026-09-26): Alarme quittieren, Monitore, Wartungsfenster, Monitore aus lookup übernehmen,
// Protokoll der Automatisierung.
// Seit 2026-09-26 nicht mehr im Standard (Katalog): Techniker und Werkstatt brauchen sie weiter.
const DOKU_SECRETS = ["doku.secrets", "doku.secrets-edit"];
const TECH_EXTRA = ["doku.export", ...DOKU_SECRETS, "status.quittieren", "status.monitore", "status.wartung", "lookup.nach-status", "runbooks.protokoll", "customers.export", "angebote.versenden"];
const TEMPLATES = [
  {
    name: "Techniker",
    description: "Tickets, Zeiten und Dokumentation wie bisher, dazu RMM-Werkzeuge zum Ansehen und Dienste steuern, Monitore und Wartungsfenster im Monitoring.",
    permissions: [...STD, ...RMM_OPERATOR, ...TECH_EXTRA],
  },
  {
    name: "Techniker mit RMM-Vollzugriff",
    description: "Wie Techniker, dazu alle RMM-Werkzeuge (Konsole, Skripte, Updates, Fernsteuerung).",
    // Ohne rmm.mass.unlimited (Tiefen-Audit A8, P1-2: Massen-Neustarts über 100 Geräte, auf
    // Servern/DCs und über die Neustart-Bremse hinaus) und rmm.notaus.loesen (Notaus aufheben) —
    // beides vergibt ein Admin ausdrücklich. Ebenso rmm.localusers.manage (lokale Konten auf Geräten, Agent 2.9):
    // Vorgabe nur Admins.
    permissions: [...STD, ...ALL_KEYS.filter((k) => k.startsWith("rmm.") && !["rmm.mass.unlimited", "rmm.notaus.loesen", "rmm.localusers.manage"].includes(k)), ...TECH_EXTRA],
  },
  {
    name: "Werkstatt",
    description: "Tickets und Zeiten, ohne Abrechnung und Preise; Dokumentation bearbeiten.",
    // rmm.view kam bis H1 über die Standardrechte — jetzt ausdrücklich, damit die Vorlage gleich bleibt.
    permissions: [...without([...STD], "abrechnung.sehen", "abrechnung.export", "preise.sehen", "vertraege.verwalten", "know.exportieren", "angebote.bearbeiten"), ...DOKU_SECRETS, "rmm.view"],
  },
  {
    name: "Buchhaltung",
    description: "Abrechnung, Preise, Verträge und Kundenstamm; keine Passwörter, Dokumentation nur lesen.",
    permissions: [
      "tickets.alle-sehen", "tickets.offene-pool-sehen", "tickets.kommentieren",
      "zeiten.fremde-bearbeiten", "projekte.sehen", "abrechnung.sehen", "abrechnung.export", "preise.sehen",
      "vertraege.verwalten", "vertraege.loeschen", "kunden.verwalten",
      "angebote.sehen", "angebote.bearbeiten", "angebote.versenden",
      "rmm.view",
      "customers.anlegen", "customers.bearbeiten", "customers.kontakte", "customers.import", "customers.abrechnung", "customers.export",
      "know.lesen", "go.statistiken",
      "share.anlegen", "share.alle-sehen", "share.loeschen", "pass.anlegen", "pass.loeschen",
    ],
  },
  {
    name: "Azubi",
    description: "Eigene und nicht zugewiesene Tickets, Zeiten und Material erfassen; Wissen lesen und ergänzen, Runbooks abarbeiten; keine Passwörter, keine Abrechnung, nichts löschen oder freigeben.",
    permissions: [
      "tickets.offene-pool-sehen", "tickets.anlegen", "tickets.bearbeiten", "tickets.kommentieren", "tickets.planen",
      "zeiten.erfassen", "material.erfassen", "projekte.sehen", "doku.write", "rmm.view",
      "know.lesen", "know.schreiben", "runbooks.ausfuehren", "lookup.watchlist",
      "share.anlegen", "share.alle-sehen", "pass.anlegen",
    ],
  },
  {
    name: "Nur lesen",
    description: "Sieht Tickets, Dokumentation (ohne Passwörter) und Wissen, ändert nichts.",
    permissions: ["tickets.alle-sehen", "tickets.offene-pool-sehen", "projekte.sehen", "rmm.view", "know.lesen", "share.alle-sehen"],
  },
];

// Rechte, die mit dem Rechte-Katalog 2026-09-26 dazugekommen sind. Nur für die erste Einordnung
// einer bestehenden Installation (syncCatalog): alles andere im Katalog kannte sie schon.
const INTRODUCED_2026_09_26 = [
  "know.lesen", "know.schreiben", "know.loeschen", "know.anhaenge-loeschen", "know.exportieren", "know.freigeben",
  ...["runbooks", "emergency", "status", "lookup", "go", "share", "pass"].flatMap((app) =>
    ALL_KEYS.filter((k) => k.startsWith(`${app}.`))
  ),
];

const DEFAULT_ROLE = {
  name: "Standard – alle ohne Rolle",
  description: "Gilt für jeden Nutzer, dem keine Rolle zugewiesen ist. Ab Werk genau die Rechte von vor der Rollenverwaltung.",
};

function ensureRolesSchema(db) {
  db.exec(SCHEMA);
  // Frische Installation: Vorlagen und Standard-Rolle entstehen gleich aus dem aktuellen Katalog,
  // es gibt nichts nachzutragen (syncCatalog merkt sich dann nur den Stand).
  const fresh = !db.prepare("SELECT 1 FROM schema_version WHERE version = 2").get();
  ensureTemplates(db);
  if (!db.prepare("SELECT 1 FROM schema_version WHERE version = 3").get()) {
    const now = Date.now();
    // Bestehende Installation (Vorlagen schon da): „ab Werk genau die Rechte von vor der
    // Rollenverwaltung“ — einschließlich der Rechte, die seither keine Standardrechte mehr sind (H1).
    const defaultKeys = fresh ? STANDARD_KEYS : [...STANDARD_KEYS, ...FORMER_STANDARD_KEYS];
    db.transaction(() => {
      const cols = db.prepare("PRAGMA table_info(roles)").all().map((c) => c.name);
      if (!cols.includes("is_default")) db.exec("ALTER TABLE roles ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0");
      db.prepare(
        "INSERT INTO roles (name, description, permissions_json, created_at, updated_at, updated_by, is_default) VALUES (?, ?, ?, ?, ?, 'vorlage', 1)"
      ).run(DEFAULT_ROLE.name, DEFAULT_ROLE.description, JSON.stringify(normalizeKeys(defaultKeys)), now, now);
      db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (3, ?)").run(now);
    })();
  }
  syncCatalog(db, { fresh });
}

// Neue Rechte in bestehende Rollen einordnen (Rechte-Katalog 2026-09-26). Ohne diesen Schritt
// hätte eine bestehende Installation die neuen Schlüssel in KEINER Rolle — auch nicht in der
// Standard-Rolle — und jeder Nicht-Admin verlöre mit dem Update z. B. das Lesen in know.
// Regel je neuem Schlüssel (merkt sich in catalog_keys, was schon eingeordnet ist; idempotent):
//   - Standard-Rolle („alle ohne Rolle“): wenn der Katalog ihn als Standard führt.
//   - Rolle mit dem Namen einer Vorlage: wenn die Vorlage ihn enthält (Techniker, Azubi …).
//   - jede andere (eigene) Rolle: nur, wenn er Standard UND lesend ist (`read: true` im Katalog).
//     Schreibende Rechte schaltet dort der Admin selbst ein (Review 2026-09-26, N2) — eine eigene
//     Rolle bekommt nie still mehr Handlungsrechte, als der Admin ihr gegeben hat.
// Jede Änderung steht im Protokoll (Aktion „rolle.katalog-ergaenzt“, Akteur „system“).
// Gilt auch für spätere Katalog-Erweiterungen anderer Pakete.
function syncCatalog(db, { fresh = false } = {}) {
  db.exec("CREATE TABLE IF NOT EXISTS catalog_keys (key TEXT PRIMARY KEY, seen_at INTEGER NOT NULL)");
  const now = Date.now();
  const remember = db.prepare("INSERT OR IGNORE INTO catalog_keys (key, seen_at) VALUES (?, ?)");
  let seen = new Set(db.prepare("SELECT key FROM catalog_keys").all().map((r) => r.key));
  if (seen.size === 0) {
    // Erster Lauf: frisch = alles bekannt; bestehende Installation = alles außer den Schlüsseln
    // dieses Pakets.
    const baseline = fresh ? ALL_KEYS : ALL_KEYS.filter((k) => !INTRODUCED_2026_09_26.includes(k));
    db.transaction(() => baseline.forEach((k) => remember.run(k, now)))();
    seen = new Set(baseline);
  }
  const added = ALL_KEYS.filter((k) => !seen.has(k));
  if (added.length === 0) return [];
  const standard = new Set(STANDARD_KEYS);
  const readOnly = new Set(READ_KEYS);
  const templates = new Map(TEMPLATES.map((t) => [t.name.toLowerCase(), new Set(t.permissions)]));
  const update = db.prepare("UPDATE roles SET permissions_json = ?, updated_at = ? WHERE id = ?");
  const hasAudit = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'audit'").get();
  const log = hasAudit
    ? db.prepare("INSERT INTO audit (ts, actor, action, target, before_json, after_json) VALUES (?, 'system', 'rolle.katalog-ergaenzt', ?, ?, ?)")
    : null;
  db.transaction(() => {
    for (const r of db.prepare("SELECT * FROM roles").all()) {
      const tpl = r.is_default ? null : templates.get(String(r.name).toLowerCase());
      const extra = added.filter((k) => {
        if (r.is_default) return standard.has(k);
        if (tpl) return tpl.has(k);
        return standard.has(k) && readOnly.has(k);
      });
      if (extra.length === 0) continue;
      let current = [];
      try {
        current = JSON.parse(r.permissions_json);
      } catch {
        current = [];
      }
      update.run(JSON.stringify(normalizeKeys([...current, ...extra])), now, r.id);
      const regel = r.is_default ? "Standard-Rolle: Standardrechte" : tpl ? "Vorlage: vorgesehener Umfang" : "eigene Rolle: nur lesende Standardrechte";
      if (log) log.run(now, `Rolle „${r.name}“`, JSON.stringify({ neueRechteImKatalog: added }), JSON.stringify({ ergaenzt: extra, regel }));
    }
    added.forEach((k) => remember.run(k, now));
  })();
  return added;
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

// Rollen hängen am exakten Benutzernamen (COLLATE BINARY übersteuert das NOCASE der Spalte):
// ein Konto „TECHNIKER1" erbt nicht die Rollen von „techniker1" (C18).
function rolesOfUser(db, username) {
  return db
    .prepare("SELECT r.* FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.username = ? COLLATE BINARY ORDER BY r.name COLLATE NOCASE")
    .all(String(username || ""))
    .map((r) => rowToRole(r));
}

function assignments(db) {
  const out = {};
  for (const r of db.prepare("SELECT username, role_id FROM user_roles").all()) {
    (out[r.username] = out[r.username] || []).push(r.role_id);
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
  rolesOfUser, assignments, setUserRoles, effectivePermissions, TEMPLATES, syncCatalog, INTRODUCED_2026_09_26,
  FORMER_STANDARD_KEYS,
};
