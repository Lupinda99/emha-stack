// GET /api/general-devices/:id/detail (lib/device-detail-routes.js) ohne Datenbank: die Geräteseite zeigt
// Messwerte, offene Alarme und Befehls-Aktivitäten nur mit rmm.view (Nachbesserung Welle H, Hinweis 8).
// Der Server liefert sie ohne das Recht gar nicht erst; die Felder der Dokumentation bleiben. Die Abfragen
// gegen echte Zeilen prüft device-detail-routes-db.test.js. Läuft ohne node_modules: die Route wird mit einer
// kleinen Attrappe der App registriert.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const routes = require("./device-detail-routes");
const deviceAudit = require("./device-audit");

const DEVICE = {
  id: 12, customer_id: 7, name: "PC-12", geraetetyp: "PC", os: "Windows 11", ip_adresse: "10.0.0.12", mac_adresse: "",
  username: "admin", passwort: "geheim-chiffrat", bemerkungen: "Hinter dem Tresen", location_name: "Büro", customer_name: "Musterbau GmbH",
  last_seen_at: "2026-10-02T07:00:00Z", last_source: "Collector",
};
const METRICS = { cpu_percent: 7, mem_percent: 56, mem_total_gb: 16, disks: [{ drive: "C:", totalGb: 476, freeGb: 201 }], defender_ok: true, firewall_ok: true, bitlocker: "On", logged_on_user: "DEMO\\pc-vogel" };
const AGENT = { id: 5, hostname: "PC-12", customer_id: 7, agent_version: "2.7.0", status: "active", service_mode: true, clock_offset_seconds: 30 };
const ALERTS = [{ id: 1, title: "Neustart ausstehend", detail: "", severity: "warning", status: "open", opened_at: "2026-10-01T09:00:00Z", acknowledged_by: null }];
const SUGGESTION = { id: 3, general_device_id: 12, agent_id: 5, field: "os", old_value: "Windows 10", new_value: "Windows 11", status: "pending" };
const DOKU_AUDIT = { action: "updated", detail: "Standort gesetzt: Büro", actor: "tech", created_at: "2026-10-02T08:00:00Z", entity_type: "general_device" };
const RMM_AUDIT = { action: "command-created", detail: "RUN_POWERSHELL Get-Service", actor: "tech", created_at: "2026-10-02T09:00:00Z", entity_type: "rmm_commands" };

// Pool-Attrappe: Antwort nach Stichwort im SQL; Aufrufe werden mitgeschrieben. Die Verlaufsabfrage
// antwortet wie die Datenbank – mit dem RMM-Eintrag nur, wenn der SQL-Text ihn über device_id mitnimmt.
function fakePool(overrides = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM general_devices gd/.test(sql)) return { rows: overrides.device === undefined ? [{ ...DEVICE }] : overrides.device };
      if (/FROM audit_log/.test(sql)) return { rows: /device_id\s*=\s*\$3/.test(sql) ? [RMM_AUDIT, DOKU_AUDIT] : [DOKU_AUDIT] };
      if (/FROM rmm_device_metrics/.test(sql)) return { rows: [{ ...METRICS }] };
      if (/FROM rmm_alerts/.test(sql)) return { rows: ALERTS };
      if (/FROM rmm_agents/.test(sql)) return { rows: [{ ...AGENT }] };
      if (/FROM device_relations/.test(sql)) return { rows: [{ id: 1, label: "versorgt", direction: "out", related_device_id: 3, related_name: "SW-1", related_type: "switch" }] };
      if (/FROM tag_assignments/.test(sql)) return { rows: [{ id: 2, name: "Kasse" }] };
      if (/FROM rmm_sync_suggestions/.test(sql)) return { rows: [{ ...SUGGESTION }] };
      if (/FROM rmm_inventory_uploads/.test(sql)) return { rows: [{ received_at: "2026-10-01T10:00:00Z", collector_version: "2.7.0", server: { os: "Windows 11" }, collector: {}, n_vms: 0, n_printers: 0, n_computers: 0 }] };
      return { rows: [] };
    },
  };
}

function fakeApp() {
  const routes = [];
  return { routes, get(p, ...handlers) { routes.push({ method: "GET", path: p, handlers }); } };
}
function fakeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

// Rechte wie getPermissions/hasPermission in server.js: eine Liste erlaubter Namen.
function setup({ allowed = [], pool = fakePool() } = {}) {
  const app = fakeApp();
  routes.register(app, {
    pool,
    getPermissions: () => ({ canViewSecrets: allowed.includes("doku.secrets"), set: new Set(allowed) }),
    hasPermission: (req, name) => allowed.includes(name),
    maskSecret: (row, field) => ({ ...row, [field]: "", has_secret: !!row[field] }),
    documentsFor: async () => [{ id: 9, title: "Anleitung", slug: "anleitung" }],
  });
  return { app, pool };
}
async function call(app, id = "12") {
  const route = app.routes[0];
  const res = fakeRes();
  await route.handlers[route.handlers.length - 1]({ params: { id }, path: `/api/general-devices/${id}/detail`, method: "GET" }, res);
  return res;
}

test("register: GET /api/general-devices/:id/detail", () => {
  const { app } = setup();
  assert.equal(app.routes.length, 1);
  assert.equal(app.routes[0].path, "/api/general-devices/:id/detail");
});

test("mit rmm.view: Messwerte, offene Alarme und der volle Verlauf mit Befehlen – wie bisher", async () => {
  const { app, pool } = setup({ allowed: ["rmm.view"] });
  const res = await call(app);
  assert.equal(res.statusCode, 200);
  const b = res.body;
  assert.equal(b.metrics.cpu_percent, 7);
  assert.equal(b.metrics.mem_percent, 56);
  assert.deepEqual(b.metrics.disks, METRICS.disks);
  assert.equal(b.metrics.defender_ok, true);
  assert.equal(b.metrics.bitlocker, "On");
  assert.equal(b.metrics.clock_skew_seconds, 30, "Uhrzeit-Abweichung des Agenten hängt an den Messwerten");
  assert.equal(b.alerts.length, 1);
  assert.equal(b.alerts[0].title, "Neustart ausstehend");
  assert.deepEqual(b.audit.map((x) => x.action), ["command-created", "updated"], "Befehle und Änderungen am Gerät");
  const audit = pool.calls.find((c) => /FROM audit_log/.test(c.sql));
  assert.match(audit.sql, /device_id\s*=\s*\$3/);
  assert.equal(audit.params.length, 3);
  assert.match(audit.sql, /LIMIT 50\b/);
  assert.ok(pool.calls.some((c) => /FROM rmm_device_metrics/.test(c.sql)));
  assert.ok(pool.calls.some((c) => /FROM rmm_alerts/.test(c.sql)));
  // Agent im Kopf und Live-Inventar wie bisher (Review Welle I: nur noch mit dem Recht).
  assert.equal(b.agent.hostname, "PC-12");
  assert.equal(b.agent.agent_version, "2.7.0");
  assert.equal(b.liveInventory.collector_version, "2.7.0");
  assert.equal(b.suggestions.length, 1);
  // Letzter Lauf und Herkunft (schreibt nur der Agent) mit dem Recht wie bisher.
  assert.equal(b.device.last_seen_at, "2026-10-02T07:00:00Z");
  assert.equal(b.device.last_source, "Collector");
});

// Review Welle I (niedrig): ohne rmm.view zeigte die Info-Karte „Zuletzt gemeldet“/„Quelle: Collector“ und „Stand …“ weiter den
// letzten Lauf des Collectors – beides schreibt nur der Agent. Die Vorschläge trugen den Rechnernamen ihres Agenten (agent_hostname),
// den keine Oberfläche zeigt.
test("ohne rmm.view: keine Collector-Zeit und -Herkunft am Gerät; Vorschläge ohne Rechnernamen des Agenten, mit und ohne Recht", async () => {
  const { app, pool } = setup({ allowed: ["doku.write"] });
  const b = (await call(app)).body;
  assert.equal(b.device.last_seen_at, null);
  assert.equal(b.device.last_source, "");
  assert.ok(!JSON.stringify(b).includes("Collector"), "Herkunft „Collector“ steht nirgends in der Antwort");
  assert.equal(b.device.name, "PC-12", "die Dokumentation bleibt");
  for (const c of pool.calls) assert.doesNotMatch(c.sql, /rmm_agents|agent_hostname/, "ohne Recht keine Abfrage am Agenten, auch nicht für die Vorschläge");
  const withRmm = setup({ allowed: ["rmm.view"] });
  await call(withRmm.app);
  const sugg = withRmm.pool.calls.find((c) => /FROM rmm_sync_suggestions/.test(c.sql));
  assert.doesNotMatch(sugg.sql, /rmm_agents|agent_hostname/, "der Rechnername des Agenten ist ungenutzt und bleibt draußen");
});

test("ohne rmm.view: keine Messwerte, keine Alarme, kein Befehls-Verlauf – und keine einzige RMM-Abfrage", async () => {
  const { app, pool } = setup({ allowed: ["doku.write"] });
  const res = await call(app);
  assert.equal(res.statusCode, 200);
  const b = res.body;
  assert.equal(b.metrics, null, "Prozessor, Speicher, Laufwerke, Defender, Firewall, BitLocker kommen nicht mit");
  assert.deepEqual(b.alerts, []);
  assert.deepEqual(b.audit.map((x) => x.action), ["updated"], "nur die Änderungen an den Feldern des Geräts");
  assert.equal(JSON.stringify(b).includes("command-created"), false);
  assert.equal(JSON.stringify(b).includes("Neustart ausstehend"), false);
  assert.equal(JSON.stringify(b).includes("DEMO\\\\pc-vogel"), false, "auch der angemeldete Benutzer gehört zu den Messwerten");
  for (const c of pool.calls) {
    assert.doesNotMatch(c.sql, /rmm_device_metrics|rmm_alerts|rmm_inventory_uploads/, "RMM-Tabelle ohne Recht gelesen");
    assert.doesNotMatch(c.sql, /FROM rmm_agents\b/, "Agent des Geräts ohne Recht gelesen");
  }
  const audit = pool.calls.find((c) => /FROM audit_log/.test(c.sql));
  assert.doesNotMatch(audit.sql, /device_id/, "Verlauf ohne den device_id-Zweig der RMM-Einträge");
  assert.equal(audit.params.length, 2, "Parameterzahl passt zum SQL (Postgres lehnt überzählige ab)");
});

// Review Welle I (Entscheidung der Hauptsitzung): der Agent im Gerätekopf (Name, Version, Kontakt) und das Live-Inventar
// sind RMM-Angaben wie auf der Scan-Seite — ohne rmm.view liefert die Route beide nicht. Die Vorschläge zur Datenpflege bleiben.
test("ohne rmm.view bleiben die Felder der Dokumentation und die Vorschläge – Agent-Kopf und Live-Inventar nicht", async () => {
  const { app, pool } = setup({ allowed: ["doku.write"] });
  const b = (await call(app)).body;
  assert.equal(b.device.name, "PC-12");
  assert.equal(b.device.customer_name, "Musterbau GmbH");
  assert.equal(b.device.location_name, "Büro");
  assert.equal(b.device.bemerkungen, "Hinter dem Tresen");
  assert.deepEqual(b.tags, [{ id: 2, name: "Kasse" }]);
  assert.equal(b.relations.length, 1);
  assert.equal(b.relations[0].related_name, "SW-1");
  assert.equal(b.documents.length, 1);
  assert.equal(b.suggestions.length, 1, "Vorschläge zur Datenpflege bleiben sichtbar");
  assert.equal(b.suggestions[0].new_value, "Windows 11");
  assert.equal(b.agent, null, "kein Agent im Kopf: Name, Version und Kontakt sind RMM-Angaben");
  assert.equal(b.liveInventory, null, "kein Live-Inventar ohne rmm.view");
  const json = JSON.stringify(b);
  for (const leak of ["2.7.0", "collector_version", "agent_version", "service_mode", "last_heartbeat_at"]) {
    assert.ok(!json.includes(leak), `Antwort enthält ${leak}`);
  }
  assert.ok(!pool.calls.some((c) => /FROM rmm_inventory_uploads/.test(c.sql)), "Inventar ohne Recht gelesen");
  assert.ok(!pool.calls.some((c) => /FROM rmm_agents WHERE general_device_id/.test(c.sql)), "Agent ohne Recht gelesen");
});

test("Rechte-Zweig: nur ein ausdrückliches rmm.view bringt Agent und Inventar – mit und ohne andere Rechte", async () => {
  for (const allowed of [[], ["doku.secrets"], ["rmm.view.extra"], ["rmm.agent.quarantine"]]) {
    const b = (await call(setup({ allowed }).app)).body;
    assert.equal(b.agent, null, String(allowed));
    assert.equal(b.liveInventory, null, String(allowed));
  }
  for (const allowed of [["rmm.view"], ["rmm.view", "doku.secrets"]]) {
    const b = (await call(setup({ allowed }).app)).body;
    assert.equal(b.agent.id, 5, String(allowed));
    assert.equal(b.liveInventory.server.os, "Windows 11", String(allowed));
  }
});

test("Zugangsdaten unverändert: Passwort nie im Klartext, Benutzername nur mit doku.secrets", async () => {
  const noSecrets = (await call(setup({ allowed: ["rmm.view"] }).app)).body;
  assert.equal(noSecrets.device.passwort, "");
  assert.equal(noSecrets.device.has_secret, true);
  assert.equal(noSecrets.device.username, "");
  assert.equal(noSecrets.canViewSecrets, false);
  const withSecrets = (await call(setup({ allowed: ["doku.secrets"] }).app)).body;
  assert.equal(withSecrets.device.passwort, "");
  assert.equal(withSecrets.device.has_secret, true);
  assert.equal(withSecrets.device.username, "admin");
  assert.equal(withSecrets.canViewSecrets, true);
});

test("unbekanntes Gerät: 404 mit derselben Meldung wie bisher, mit und ohne RMM-Recht", async () => {
  for (const allowed of [[], ["rmm.view"]]) {
    const pool = fakePool({ device: [] });
    const res = await call(setup({ allowed, pool }).app, "999");
    assert.equal(res.statusCode, 404);
    assert.deepEqual(res.body, { error: "Gerät nicht gefunden" });
    assert.equal(pool.calls.length, 1, "nach dem Gerät keine weitere Abfrage");
  }
});

test("Verlauf: ein Baustein für Geräteseite und Scan-Seite; Parameter nur als Platzhalter", () => {
  assert.match(deviceAudit.sql({ rmm: true, limit: 5 }), /^SELECT action, detail, actor, created_at FROM audit_log/);
  assert.match(deviceAudit.sql({ rmm: true, limit: 5 }), /LIMIT 5$/);
  assert.match(deviceAudit.sql({ rmm: false, limit: 5 }), /LIMIT 5$/);
  assert.doesNotMatch(deviceAudit.sql({ rmm: false, limit: 5 }), /device_id/);
  assert.match(deviceAudit.sql({ rmm: true, limit: 5 }), /device_id\s*=\s*\$3/);
  assert.deepEqual(deviceAudit.params({ rmm: true, customerId: 7, name: "PC-12", deviceId: 12 }), [7, "PC-12", 12]);
  assert.deepEqual(deviceAudit.params({ rmm: false, customerId: 7, name: "PC-12", deviceId: 12 }), [7, "PC-12"]);
  // Alles Unklare gilt als „ohne Recht“: nur ein ausdrückliches true nimmt die RMM-Einträge mit.
  for (const odd of [undefined, null, 0, "", "ja", 1]) {
    assert.doesNotMatch(deviceAudit.sql({ rmm: odd, limit: 5 }), /device_id/, String(odd));
  }
  // Das Limit ist Code, kein Eingabewert – trotzdem nie ein Text im SQL.
  assert.match(deviceAudit.sql({ rmm: true, limit: "5; DROP TABLE x" }), /LIMIT 50$/, "unbrauchbares Limit fällt auf den Standard");
  assert.match(deviceAudit.sql({ rmm: true, limit: 50, columns: "action, detail, actor, created_at, entity_type" }), /^SELECT action, detail, actor, created_at, entity_type FROM audit_log/);
});

// Merge Welle I: die Überschrift je Verlaufseintrag (Nachbesserung Welle G, Befund 3) kam aus der alten Route in
// server.js; seit der Auslagerung (Nachbesserung Welle H) liefert sie diese Route – in beiden Rollen.
test("Verlauf trägt je Eintrag das Wort aus lib/rmm-overview-text.js (label), mit und ohne rmm.view", async () => {
  const { auditActionHeading } = require("./rmm-overview-text");
  for (const allowed of [["rmm.view"], ["doku.write"]]) {
    const b = (await call(setup({ allowed }).app)).body;
    assert.ok(b.audit.length > 0, String(allowed));
    for (const r of b.audit) {
      assert.equal(typeof r.label, "string", `${allowed}: ${r.action}`);
      assert.equal(r.label, auditActionHeading(r.action), `${allowed}: ${r.action}`);
      assert.notEqual(r.label, r.action, "nie der rohe Schlüssel");
    }
  }
});

test("GET /api/general-devices/:id/suggestions (routes/devices-overview.js): Vorschläge ohne Rechnernamen des Agenten, wie die Geräteseite", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "routes", "devices-overview.js"), "utf8");
  const start = src.indexOf('app.get("/api/general-devices/:id/suggestions"');
  assert.ok(start > 0, "Route gefunden");
  const block = src.slice(start, src.indexOf("});", start));
  assert.ok(block.includes("FROM rmm_sync_suggestions s"), block);
  assert.ok(!block.includes("rmm_agents") && !block.includes("agent_hostname"), "kein Rechnername des Agenten ohne rmm.view");
});
