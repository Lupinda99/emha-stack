// scope-map.js — Einordnung JEDER Route von doku für den Kundenkreis (Rechte je Kunde, Spec 4.2,
// Paket P1, 2026-12-07). Format und Klassen: packages/stack-core/stack-scope.js (Regeln von oben
// nach unten, die erste passende gilt; eine /api-Route ohne Regel ist für beschränkte Konten 404).
//
//   kunde              Der Riegel ermittelt den Kunden (Pfad → Kunde aus lib/trashed-customer-guard.js,
//                      dieselbe Tabelle wie der Papierkorb-Riegel, oder ein Resolver über Rumpf/Abfrage)
//                      und antwortet 404, wenn er nicht im Kundenkreis liegt. Unbekannte ID = 404.
//   liste              Durchgelassen; der Handler filtert JEDE Abfrage mit req.scope.
//   global             Kataloge ohne Kundendaten, eigenes Profil.
//   persoenlich        Favoriten, Zuletzt besucht, Einstellungen (Handler filtert Kundennamen beim Lesen).
//   nur-unbeschraenkt  Kundenübergreifende Verwaltung und globale Kataloge ändern.
//   intern / agent     Dienstpfade und Agent-API (eigene Prüfung, spätere Welle).
//
// Für unbeschränkte Konten und Superuser tut der Riegel nichts (stack-scope).
// Vollständigkeit: lib/scope-map.test.js gleicht jede Route im Quelltext gegen diese Liste ab.
"use strict";

const { GLOBAL } = require("@emha/stack-core/stack-scope");
const {
  refFor, customerOfRef, LOOKUPS, UUID_LOOKUPS, RMM_LOOKUPS,
} = require("./trashed-customer-guard");

const MAX_IDS = 5000;
const intId = (v) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};
const fullPath = (req) => (req.baseUrl || "") + (req.path || "");
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Alle Pfade, deren Kunde sich aus /api/<schlüssel>/<id>[/…] ableitet (Papierkorb-Tabelle + RMM).
const REF_KEYS = [...new Set([...Object.keys(LOOKUPS), ...Object.keys(UUID_LOOKUPS), ...Object.keys(RMM_LOOKUPS)])]
  .sort((a, b) => b.length - a.length);
const REF_PATH = new RegExp(
  `^/api/(?:${REF_KEYS.map(esc).join("|")})/(?:\\d{1,9}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:/.*)?$`
);

function createScopeMap({ pool, attachmentCustomer, scanCustomer, ownerSql }) {
  const getPool = typeof pool === "function" ? pool : () => pool;
  const q = async (sql, params) => (await getPool().query(sql, params)).rows;

  // Pfad → Kunde über die gemeinsame Tabelle. GLOBAL nur bei Zeilen „für alle Kunden".
  async function byPath(params, req) {
    const ref = refFor(fullPath(req));
    if (!ref) return null;
    const hit = await customerOfRef(getPool(), ref);
    if (!hit.found) return null;
    if (hit.customerId == null) return ref.globalOk ? GLOBAL : null;
    return hit.customerId;
  }

  // Eine ID → Kunde; null = unbekannt.
  async function one(sql, id) {
    const n = intId(id);
    if (!n) return null;
    const rows = await q(sql, [n]);
    return rows.length && rows[0].customer_id != null ? Number(rows[0].customer_id) : null;
  }

  // Viele IDs → Kunden. Eine unbekannte ID oder eine Zeile ohne Kunden ergibt null in der Liste →
  // die ganze Anfrage wird abgelehnt (Sammelaktion mit fremdem Ziel, Spec 4.2).
  async function many(sql, raw) {
    if (!Array.isArray(raw) || !raw.length || raw.length > MAX_IDS) return null;
    const ids = [...new Set(raw.map(intId))];
    if (ids.includes(null)) return null;
    const rows = await q(sql, [ids]);
    const byId = new Map(rows.map((r) => [Number(r.id), r.customer_id == null ? null : Number(r.customer_id)]));
    return ids.map((id) => (byId.has(id) ? byId.get(id) : null));
  }

  // Kunde im Rumpf/Abfrage: fehlt er, heißt das „alle Kunden" → GLOBAL (Schreiben nur Unbeschränkte).
  const field = (src, name) => (params, req) => {
    const raw = (req[src] || {})[name];
    if (raw === undefined || raw === null || raw === "") return GLOBAL;
    return intId(raw);
  };
  const bodyCustomer = (name) => field("body", name);

  const AGENTS = "SELECT id, customer_id FROM rmm_agents WHERE id = ANY($1::int[])";
  const DEVICES = "SELECT id, customer_id FROM general_devices WHERE id = ANY($1::int[])";
  const ALERTS = "SELECT id, customer_id FROM rmm_alerts WHERE id = ANY($1::int[])";
  const bodyAgents = (name) => (params, req) => many(AGENTS, (req.body || {})[name]);

  // Gerät (deviceId) oder Kunde (customerId) im Rumpf (Virenschutz/Backup abfragen).
  const deviceOrCustomer = async (params, req) => {
    const b = req.body || {};
    if (intId(b.deviceId)) return one("SELECT customer_id FROM general_devices WHERE id = $1", b.deviceId);
    return intId(b.customerId);
  };

  // Gerät nach Schlüssel (g<id>, a<id>, r<id>, rmm-overview-params.parseDeviceKey).
  async function deviceKeyCustomer(raw) {
    const s = String(raw || "").trim();
    let m;
    if ((m = /^(\d{1,9})$/.exec(s))) return one("SELECT customer_id FROM general_devices WHERE id = $1", m[1]);
    if ((m = /^(?:a|agent-)(\d{1,9})$/i.exec(s))) return one("SELECT customer_id FROM rmm_agents WHERE id = $1", m[1]);
    if ((m = /^r(\d{1,9})$/i.exec(s))) return one("SELECT r.customer_id FROM devices d JOIN racks r ON r.id = d.rack_id WHERE d.id = $1", m[1]);
    return null;
  }

  // Kunde aus dem Pfad UND Agent, der zu ihm gehört (beide müssen im Kreis liegen).
  const customerAndAgent = async (params) => {
    const agent = await one("SELECT customer_id FROM rmm_agents WHERE id = $1", params.agentId);
    return [intId(params.id), agent];
  };

  // Wartung anlegen: deviceIds[] oder Ebene device/location/customer.
  async function maintenanceTargets(params, req) {
    const b = req.body || {};
    if (Array.isArray(b.deviceIds)) return many(DEVICES, b.deviceIds);
    if (b.scope === "device") return one("SELECT customer_id FROM general_devices WHERE id = $1", b.deviceId);
    if (b.scope === "location") return one("SELECT customer_id FROM locations WHERE id = $1", b.locationId);
    return intId(b.customerId);
  }

  const owner = (kind, id) => (ownerSql && Object.hasOwn(ownerSql, kind) ? one(ownerSql[kind], id) : null);

  const K = (path, customer, extra = {}) => ({ path, class: "kunde", customer, ...extra });
  const L = (method, path, note) => ({ method, path, class: "liste", note });
  const G = (method, path, note) => ({ method, path, class: "global", note });
  const U = (method, path, note) => ({ method, path, class: "nur-unbeschraenkt", note });

  return [
    // --- ohne Benutzerkontext (spätere Welle P6) ---------------------------------------------------
    { path: "/api/internal/*", class: "intern", note: "Dienstpfade (P6)" },
    { path: "/api/agent/v1/*", class: "agent", note: "Agent-API, Credential je Gerät" },

    // --- global: Profil, Kataloge lesen ------------------------------------------------------------
    G("GET", "/api/me"),
    { path: "/api/me/*", class: "persoenlich", note: "Favoriten/Zuletzt/Einstellungen; Kundennamen beim Lesen gefiltert (user-nav-routes.js)" },
    G("GET", "/api/device-types"),
    G("GET", "/api/branding/*"),
    G("GET", "/api/agent/info", "Installationsdateien ohne Kundenbezug"),
    G("GET", "/api/agent/download/:kind"),
    G("GET", "/api/remote/gate", "Schranke vor MeshCentral: Recht rmm.remote.desktop; Beschränkte nur bei SCOPE_REMOTE=on und nur zur eigenen Gerätefreigabe (lib/remote-scope.js)"),
    G("GET", "/api/asset-types"),
    U("*", "/api/asset-types/*", "globaler Katalog"),
    G("GET", "/api/document-templates"),
    U("*", "/api/document-templates/*", "globaler Katalog"),
    G("GET", "/api/device-templates"),
    G("GET", "/api/rack-models", "Modellkatalog für Schränke, ohne Kundendaten"),
    U("*", "/api/device-templates/*", "globaler Katalog"),
    U("*", "/api/fristen/einstellungen/*", "Fristart-Vorgaben für alle Kunden (ohnehin nur Admins)"),
    G("GET", "/api/rmm/incidents/rollback-script", "fester Skripttext"),
    G("GET", "/api/rmm/automation/meta"),
    G("GET", "/api/rmm/agent-releases"),
    U("*", "/api/rmm/agent-releases/*", "globaler Katalog"),
    G("GET", "/api/rmm/agent-versions"),
    U("*", "/api/rmm/agent-versions"),
    G("GET", "/api/rmm/oncall-plans"),
    G("GET", "/api/rmm/oncall-plans/:id/preview", "Bereitschaftsplan: Personen, keine Kunden"),
    U("*", "/api/rmm/oncall-plans/*"),
    G("GET", "/api/rmm/script-library"),
    G("GET", "/api/rmm/script-library/:id"),
    U("*", "/api/rmm/script-library/*", "Übernahme in den globalen Skriptkatalog"),
    G("GET", "/api/rmm/snmp-profiles", "OID-Profile: globaler Katalog ohne Kundendaten (Agent 2.9, Nr. 16)"),
    U("*", "/api/rmm/snmp-profiles/*", "OID-Profile ändern: globaler Katalog"),
    G("GET", "/api/rmm/signing-keys"),
    U("GET", "/api/rmm/signing-keys/trustlist.json", "Vertrauensliste aller Kunden; Handler verlangt ohnehin Unbeschränkte (Review W1 Nr. 10)"),
    U("*", "/api/rmm/signing-keys/*", "Signaturschlüssel"),
    U("*", "/api/rmm/scripts/:id/versions/*", "Skriptversionen anlegen/signieren: Katalog"),
    U("POST,PATCH,PUT,DELETE", "/api/rmm/scripts/*", "Skriptkatalog ändern (auch kundeneigene Skripte: vorerst nur Unbeschränkte)"),
    G("GET", "/api/rmm/software-catalog"),
    U("*", "/api/rmm/software-catalog/*", "globaler Katalog"),
    U("*", "/api/rmm/software-cpe", "globale CPE-Zuordnung"),
    G("GET", "/api/rmm/patches/brake", "Zustand der Notbremse"),
    U("*", "/api/rmm/patches/brake", "Notbremse wirkt für alle Kunden"),
    U("*", "/api/rmm/patches/approval-bulk", "globale Freigabe je Update"),
    U("PUT", "/api/rmm/patches/:updateId/approval", "globale Freigabe je Update"),
    U("PUT", "/api/rmm/policies", "Richtlinien-Ebenen (Entscheidung 3: ändern nur Unbeschränkte)"),
    U("PUT", "/api/rmm/flags", "Schalter (auch Notaus)"),
    U("DELETE", "/api/rmm/flags/:id"),

    // --- Kunden: übergreifende Verwaltung ----------------------------------------------------------
    L("GET", "/api/customers", "Kundenliste (routes/customers.js); ohne Identität nur für go, dann SYSTEM"),
    U("POST", "/api/customers", "neuer Kunde liegt nie im Kreis"),
    U("*", "/api/customers/anbindbar", "Auswahl aus dem Kundenstamm"),
    U("*", "/api/customers/anbinden"),
    U("*", "/api/customers/merge-befunde"),
    K("/api/customers/by-central/:centralId", async (p) => {
      const c = String(p.centralId || "");
      if (!c || c.length > 128) return null;
      const id = await require("../central-customers").findLocalId(getPool(), c);
      return id == null ? null : Number(id);
    }),
    U("*", "/api/customers-deleted/*", "Papierkorb der Kunden: Liste und Leeren nur für Admins"),
    L("GET", "/api/customer-risks"),
    L("GET", "/api/customer-groups", "Kundengruppen mit Kunden-IDs, gefiltert"),
    L("GET", "/api/customer-completeness"),
    L("GET", "/api/licenses/expiring"),
    L("GET", "/api/ablauf"),
    L("GET", "/api/device-file-list-all"),
    L("GET", "/api/device-file-monitors-all"),
    L("GET", "/api/search", "globale Suche"),
    L("GET", "/api/audit-log", "Verlauf"),
    L("GET", "/api/secret-rotation-flags"),
    L("GET", "/api/rmm/flags", "Schalter je Ebene: Kundenzeilen gefiltert"),
    U("*", "/api/starter/*", "Kunden-Starter legt neue Kunden an (Spec 3.1: U)"),
    U("*", "/api/offboarding/*", "Offboarding eines Technikers über alle Kunden (Spec 3.1: U)"),
    G("GET", "/api/assistant/profile", "Fähigkeiten des Assistenten: keine Kundendaten"),
    L("POST", "/api/assistant/interpret", "Kontext nur aus dem Kundenkreis (P6, routes/assistant.js); Vorschläge laufen über die normalen Routen"),
    G("OPTIONS", "/api/assistant/interpret", "Das Widget fragt per OPTIONS, ob es den Assistenten hier gibt (Allow: POST); ohne diese Zeile bliebe sein Knopf für Beschränkte verborgen (Probebetrieb 12-07). Express antwortet selbst, kein Handler, keine Daten"),
    U("*", "/api/assistant/*", "künftige Assistenten-Routen: erst nach Einordnung"),

    // --- Kunde über Rumpf/Abfrage oder mehrere IDs -------------------------------------------------
    K("/api/attachments/:id/*", (p) => attachmentCustomer(p.id)),
    K("/api/scan/:token", (p) => scanCustomer(p.token)),
    K("/api/related", async (p, req) => owner(String((req.query || {}).type || ""), (req.query || {}).id), { method: "GET" }),
    K("/api/relations", async (p, req) => {
      const b = req.body || {};
      return [await owner(String(b.a_type || ""), b.a_id), await owner(String(b.b_type || ""), b.b_id)];
    }, { method: "POST" }),
    K("/api/connections", async (p, req) => {
      const b = req.body || {};
      const port = (id) => one("SELECT r.customer_id FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id WHERE p.id = $1", id);
      return [await port(b.port_a_id), await port(b.port_b_id)];
    }, { method: "POST" }),
    K("/api/fristen/override", async (p, req) => {
      const b = req.body || {};
      const kind = String(b.kind || "");
      return ["asset", "license", "credential", "m365", "warranty", "rackcheck"].includes(kind) ? owner(kind, b.recordId) : null;
    }, { method: "PUT" }),
    K("/api/rmm/customer-automation", field("query", "customer"), { method: "GET" }),
    K("/api/customers/:id/inventory-uploads/:uploadId/*", async (p) =>
      [intId(p.id), await one("SELECT customer_id FROM rmm_inventory_uploads WHERE id = $1", p.uploadId)]),
    K("/api/rmm/customers/:id/hardware/agents/:agentId", customerAndAgent),
    K("/api/rmm/customers/:id/grundschutz/agents/:agentId", customerAndAgent),
    K("/api/rmm/checks/:id/overrides/:deviceId", async (p, req) => {
      const check = await byPath(p, req);
      const device = await one("SELECT customer_id FROM general_devices WHERE id = $1", p.deviceId);
      return check === GLOBAL ? (["GET", "HEAD"].includes(req.method) ? GLOBAL : null) : [check, device];
    }),
    K("/api/rmm/devices/:key/rmm-exempt", (p) => deviceKeyCustomer(p.key), { method: "POST" }),
    K("/api/rmm/incidents", (p, req) => one("SELECT customer_id FROM general_devices WHERE id = $1", (req.body || {}).deviceId), { method: "POST" }),
    K("/api/rmm/automation/rules", bodyCustomer("customerId"), { method: "POST", note: "ohne Kunde = alle Kunden → nur Unbeschränkte" }),
    K("/api/rmm/automation/dry-run", bodyCustomer("customerId"), { method: "POST" }),
    K("/api/rmm/notification-rules", bodyCustomer("customerId"), { method: "POST" }),
    K("/api/rmm/checks", bodyCustomer("customer_id"), { method: "POST" }),
    K("/api/rmm/check-templates/:key/apply", bodyCustomer("customer_id"), { method: "POST" }),
    K("/api/rmm/groups", bodyCustomer("customer_id"), { method: "POST" }),
    K("/api/rmm/groups/preview", bodyCustomer("customer_id"), { method: "POST" }),
    K("/api/rmm/jobs", bodyCustomer("customerId"), { method: "POST", note: "Jobziele schneidet zusätzlich P2" }),
    K("/api/rmm/jobs/preview-targets", bodyCustomer("customerId"), { method: "POST" }),
    K("/api/rmm/mass-action", bodyCustomer("customerId"), { method: "POST" }),
    K("/api/rmm/patches/quick-approve", bodyCustomer("customerId"), { method: "POST" }),
    K("/api/rmm/patches/:updateId/hold", bodyCustomer("customerId"), { method: "POST" }),
    K("/api/rmm/patches/:updateId/release", bodyCustomer("customerId"), { method: "POST" }),
    K("/api/rmm/patches/:updateId/install", bodyAgents("agentIds"), { method: "POST" }),
    K("/api/rmm/swupdates/approval", bodyCustomer("customerId"), { method: "PUT" }),
    K("/api/rmm/swupdates/scan", bodyCustomer("customerId"), { method: "POST" }),
    K("/api/rmm/av/poll", deviceOrCustomer, { method: "POST" }),
    K("/api/rmm/backups/poll", deviceOrCustomer, { method: "POST" }),
    K("/api/rmm/alerts/bulk", (p, req) => many(ALERTS, (req.body || {}).ids), { method: "POST" }),
    K("/api/rmm/agents/role", bodyAgents("agentIds"), { method: "POST" }),
    K("/api/rmm/agents/approve", bodyAgents("agentIds"), { method: "POST" }),
    K("/api/rmm/agents/retire", bodyAgents("agentIds"), { method: "POST" }),
    K("/api/rmm/recovery/reenroll", bodyAgents("agentIds"), { method: "POST" }),
    K("/api/rmm/maintenance", maintenanceTargets, { method: "POST" }),

    // --- Agent 2.9, lokale Benutzer (Abgleich Nr. 32): vor REF_PATH, sonst griffe dort „kunde“ ---------
    U("POST", "/api/agents/:id/localusers", "lokale Konten anlegen/sperren/Kennwort setzen: vorerst nur Unbeschränkte (Auftrag w4: im Zweifel streng)"),

    // --- Kunde über Pfad und ID (gemeinsame Tabelle mit dem Papierkorb-Riegel) ----------------------
    { path: REF_PATH, class: "kunde", customer: byPath, note: "Pfad → Kunde (lib/trashed-customer-guard.js refFor)" },

    // --- RMM-Listen über alle Kunden: Abfragen filtert Paket P2 ---------------------------------------
    L("GET", "/api/rmm/alerts"),
    L("GET", "/api/rmm/checks"),
    L("GET", "/api/rmm/agents/lifecycle"),
    L("GET", "/api/rmm/agents/pending"),
    L("GET", "/api/rmm/maintenance"),
    L("GET", "/api/rmm/groups"),
    L("GET", "/api/rmm/fleet"),
    L("GET", "/api/rmm/overview"),
    // über route() in rmm/rmm-overview-routes.js angelegt; die Daten-Schicht filtert mit scopeOf(req) (Review Welle 1)
    L("GET", "/api/rmm/patching"),
    L("GET", "/api/rmm/software"),
    L("GET", "/api/rmm/activity"),
    L("GET", "/api/rmm/actions-summary"),
    L("GET", "/api/rmm/recovery"),
    L("GET", "/api/rmm/fleet-summary"),
    L("GET", "/api/rmm/tab-counts"),
    L("GET", "/api/rmm/health-score/overview"),
    L("GET", "/api/rmm/grundschutz/overview"),
    L("GET", "/api/rmm/compliance"),
    L("GET", "/api/rmm/monthly-reports.zip"),
    L("GET", "/api/rmm/admin/summary"),
    L("GET", "/api/rmm/reconcile"),
    L("GET", "/api/rmm/incidents"),
    L("GET", "/api/rmm/holds"),
    L("GET", "/api/rmm/jobs"),
    L("GET", "/api/rmm/job-runs"),
    L("GET", "/api/rmm/automation/rules"),
    L("GET", "/api/rmm/notification-rules"),
    L("GET", "/api/rmm/notification-log"),
    L("GET", "/api/rmm/scripts", "kundeneigene Skripte: sqlOrGlobal"),
    L("GET", "/api/rmm/policies", "Ebenen je Kunde/Standort/Gerät"),
    L("GET", "/api/rmm/policies/effective"),
    L("GET", "/api/rmm/patches"),
    L("GET", "/api/rmm/patches/:updateId/devices"),
    L("GET", "/api/rmm/swupdates"),
    L("GET", "/api/rmm/swupdates/summary"),
    L("GET", "/api/rmm/software-inventory"),
    L("GET", "/api/rmm/software-inventory/detail"),
    L("GET", "/api/rmm/vulnerabilities"),
    L("GET", "/api/rmm/av"),
    L("GET", "/api/rmm/av/summary"),
    L("GET", "/api/rmm/backups"),
    L("GET", "/api/rmm/backups/summary"),
  ];
}

module.exports = { createScopeMap, REF_PATH, REF_KEYS };
