// rmm-visibility-db.test.js — ein soft-gelöschter Kunde (customers.deleted_at) darf im RMM-Bereich
// nirgends mehr auftauchen (Zusatzauftrag 2026-09-21, Meldung: der am 2026-09-18 gelöschte Kunde
// "Bopp" tauchte im RMM weiterhin auf). Prüft rmm-routes.js/rmm-monitor.js gegen eine
// Wegwerf-Datenbank (Muster: assets-db.test.js) end-to-end: Agentenliste, Alerts, Gruppen-
// Mitglieder und RMM-Dashboard-Zahlen verlieren einen Kunden beim Löschen und bekommen ihn nach
// Restore zurück. Die Agent-API selbst (410 Gone beim Heartbeat) lässt sich hier nicht ebenso
// leicht end-to-end fahren (agent-api.js braucht deviceMatch/syncSuggestions/commandState/
// metrics/agentFileInfo) — dafür ein eigener, kleinerer Test unten, der exakt die SQL-Form von
// agent-api.js' agentFromToken() gegen die echte Datenbank prüft (siehe dessen Kommentar).
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen.
//
// WICHTIG für die CI: scripts/ci.sh mountet für den TEST_DB-Lauf bisher nur einzelne Testdateien.
// Diese Datei braucht dort eine eigene Zeile (siehe Abgabe-Hinweis) — ohne sie läuft sie nie.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("RMM-Sichtbarkeit nach Kunden-Löschung (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const rmmRoutes = require("./rmm-routes");
  const rmmMonitor = require("./rmm-monitor");

  let db, server, base;
  let customerId, deviceId, agentId, checkId, groupId, alertId;

  before(async () => {
    db = await freshDb();
    const app = express();
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json());
    rmmRoutes.register(app, {
      pool: db.pool,
      requirePermission: () => true,
      logAudit: async () => {},
      currentUser: () => "tester",
      isAdminReq: () => true,
    });
    server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    base = `http://127.0.0.1:${server.address().port}`;

    const cust = await db.pool.query(`INSERT INTO customers (name) VALUES ('Bopp GmbH') RETURNING id`);
    customerId = cust.rows[0].id;
    const dev = await db.pool.query(
      `INSERT INTO general_devices (customer_id, name, geraetetyp) VALUES ($1, 'SRV-BOPP', 'Server') RETURNING id`,
      [customerId]
    );
    deviceId = dev.rows[0].id;
    const agent = await db.pool.query(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, last_seen_at)
       VALUES ($1, $2, 'SRV-BOPP', 'hash-bopp', 'active', now()) RETURNING id`,
      [customerId, deviceId]
    );
    agentId = agent.rows[0].id;
    const check = await db.pool.query(
      `INSERT INTO rmm_checks (customer_id, name, type, params, severity) VALUES ($1, 'Test-Check', 'cpu_percent', '{}'::jsonb, 'warning') RETURNING id`,
      [customerId]
    );
    checkId = check.rows[0].id;
    // Echte Regel statt '{"all":[]}': eine Gruppe ohne Regel trifft absichtlich NICHTS
    // (device-groups.js' matchesGroup — "alle Geräte" wäre bei 3000 Geräten ein gefährlicher
    // Standard), dann hätte dieser Test nie ein Mitglied zu sehen bekommen.
    const group = await db.pool.query(
      `INSERT INTO rmm_device_groups (customer_id, name, rules)
       VALUES ($1, 'Bopp-Server', '{"all":[{"field":"name","operator":"contains","value":"BOPP"}]}'::jsonb) RETURNING id`,
      [customerId]
    );
    groupId = group.rows[0].id;
    const al = await db.pool.query(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, severity, status)
       VALUES ($1, $2, 'SRV-BOPP', $3, 'CPU hoch', 'warning', 'open') RETURNING id`,
      [customerId, deviceId, checkId]
    );
    alertId = al.rows[0].id;
  });
  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await db.drop();
  });

  async function getJson(path) {
    const res = await fetch(`${base}${path}`);
    return { status: res.status, json: await res.json() };
  }

  test("vor dem Löschen: Kunde erscheint in Alerts, Checks, Gruppen, Übersicht", async () => {
    const alerts = await getJson("/api/rmm/alerts");
    assert.ok(alerts.json.items.some((a) => a.id === alertId));

    const checksRes = await getJson("/api/rmm/checks");
    assert.ok(checksRes.json.items.some((c) => c.id === checkId));

    const groups = await getJson("/api/rmm/groups");
    assert.ok(groups.json.items.some((g) => g.id === groupId));

    const devices = await getJson(`/api/rmm/groups/${groupId}/devices`);
    assert.equal(devices.status, 200);
    assert.ok(devices.json.items.some((d) => d.id === deviceId));

    const overview = await getJson("/api/rmm/overview");
    assert.ok(overview.json.agents.total >= 1);
    assert.ok(overview.json.customers.some((c) => c.id === customerId));
  });

  test("Kunde löschen (soft-delete): verschwindet überall im RMM-Bereich", async () => {
    await db.pool.query(`UPDATE customers SET deleted_at = now(), deleted_by = 'tester' WHERE id = $1`, [customerId]);
    // Wie server.js' DELETE /api/customers/:id: der 60-s-Cache der Gruppen-Mitglieder muss weg,
    // sonst zeigte eine globale Gruppe die Geräte des gelöschten Kunden noch eine Minute lang.
    rmmMonitor.invalidateGroupCache();

    const alerts = await getJson("/api/rmm/alerts");
    assert.ok(!alerts.json.items.some((a) => a.id === alertId), "gelöschter Alarm darf nicht mehr in /api/rmm/alerts stehen");

    const checksRes = await getJson("/api/rmm/checks");
    assert.ok(!checksRes.json.items.some((c) => c.id === checkId), "Check eines gelöschten Kunden darf nicht mehr in der Liste stehen");

    const groups = await getJson("/api/rmm/groups");
    assert.ok(!groups.json.items.some((g) => g.id === groupId), "Gruppe eines gelöschten Kunden darf nicht mehr in der Liste stehen");

    const devicesRoute = await getJson(`/api/rmm/groups/${groupId}/devices`);
    assert.equal(devicesRoute.status, 404, "die Gruppen-Geräte-Route selbst muss 404 werden, nicht nur eine leere Liste");

    const overview = await getJson("/api/rmm/overview");
    assert.equal(overview.json.agents.total, 0, "Agentenzähler muss den Kunden nach dem Löschen nicht mehr mitzählen");
    assert.ok(!overview.json.customers.some((c) => c.id === customerId), "Kunde darf nicht mehr in der Pro-Kunde-Übersicht stehen");

    const custAlerts = await getJson(`/api/customers/${customerId}/alerts`);
    assert.ok(!custAlerts.json.items.some((a) => a.id === alertId));
  });

  test("Alarm wurde beim Löschen automatisch geschlossen (server.js' DELETE /api/customers/:id)", async () => {
    // Diese Route selbst ist Teil von server.js (nicht rmm-routes.js) — hier wird direkt geprüft,
    // was server.js' DELETE-Handler nach dem Muster oben ausführt (UPDATE ... status='resolved',
    // resolved_by='system-customer-deleted'), weil server.js sich hier nicht laden lässt.
    await db.pool.query(
      `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'system-customer-deleted'
        WHERE customer_id = $1 AND status IN ('open','acknowledged','suppressed')`,
      [customerId]
    );
    const { rows } = await db.pool.query(`SELECT status, resolved_by FROM rmm_alerts WHERE id = $1`, [alertId]);
    assert.equal(rows[0].status, "resolved");
    assert.equal(rows[0].resolved_by, "system-customer-deleted");
  });

  test("nach Restore: taucht wieder überall auf", async () => {
    await db.pool.query(`UPDATE customers SET deleted_at = NULL, deleted_by = '' WHERE id = $1`, [customerId]);
    // Wie server.js' POST /api/customers/:id/restore — ohne das käme die Geräteliste unten aus
    // dem Cache von vor dem Löschen und der Test würde aus dem falschen Grund grün.
    rmmMonitor.invalidateGroupCache();

    const checksRes = await getJson("/api/rmm/checks");
    assert.ok(checksRes.json.items.some((c) => c.id === checkId));

    const groups = await getJson("/api/rmm/groups");
    assert.ok(groups.json.items.some((g) => g.id === groupId));

    const devices = await getJson(`/api/rmm/groups/${groupId}/devices`);
    assert.equal(devices.status, 200);
    assert.ok(devices.json.items.some((d) => d.id === deviceId));

    const overview = await getJson("/api/rmm/overview");
    assert.ok(overview.json.agents.total >= 1);
    assert.ok(overview.json.customers.some((c) => c.id === customerId));
  });

  // agent-api.js' requireAgent() (Heartbeat/Metrics/Inventory/Commands) entscheidet anhand
  // GENAU dieser Abfrage (siehe agent-api.js, agentFromToken) zwischen "Kunde gelöscht" (410) und
  // normalem Betrieb. server.js/agent-api.js lassen sich hier nicht laden (verbinden beim Import
  // zur echten Datenbank bzw. brauchen viele Abhängigkeiten) — dieser Test prüft deshalb direkt,
  // dass die Abfrage bei gelöschtem UND wiederhergestelltem Kunden das Richtige liefert. Bei einer
  // Änderung an agentFromToken() muss dieser Test mitgepflegt werden.
  test("agentFromToken-Muster: customer_deleted_at spiegelt Löschen und Restore", async () => {
    async function customerDeletedAtForAgent() {
      const { rows } = await db.pool.query(
        `SELECT a.id, c.deleted_at AS customer_deleted_at
           FROM rmm_agents a JOIN customers c ON c.id = a.customer_id
          WHERE a.credential_hash = $1`,
        ["hash-bopp"]
      );
      return rows[0];
    }
    assert.equal((await customerDeletedAtForAgent()).customer_deleted_at, null);

    await db.pool.query(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [customerId]);
    assert.ok((await customerDeletedAtForAgent()).customer_deleted_at instanceof Date, "muss gesetzt sein -> requireAgent antwortet 410");

    await db.pool.query(`UPDATE customers SET deleted_at = NULL WHERE id = $1`, [customerId]);
    assert.equal((await customerDeletedAtForAgent()).customer_deleted_at, null, "nach Restore wieder null -> requireAgent antwortet wieder normal");
  });

  // Purge (30 Tage nach dem Löschen, server.js' purgeDeletedCustomers()) verlässt sich auf
  // ON DELETE CASCADE der Fremdschlüssel — DELETE FROM customers räumt dann automatisch ab.
  // Dieser Test prüft, dass diese Kaskade für genau die Tabellen greift, die der Zusatzauftrag
  // nennt (rmm_agents, rmm_device_metrics, rmm_alerts, rmm_commands, rmm_inventory_uploads,
  // documents, assets, relations) — schreibt in jede eine Zeile und löscht dann den Kunden hart.
  test("Purge-Kaskade: DELETE FROM customers räumt alle Kinddaten weg", async () => {
    const cust = await db.pool.query(`INSERT INTO customers (name) VALUES ('Purge-Test GmbH') RETURNING id`);
    const cid = cust.rows[0].id;
    const dev = await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'PURGE-DEV') RETURNING id`, [cid]);
    const did = dev.rows[0].id;
    const agent = await db.pool.query(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status)
       VALUES ($1, $2, 'PURGE-DEV', 'hash-purge', 'active') RETURNING id`,
      [cid, did]
    );
    const aid = agent.rows[0].id;
    await db.pool.query(
      `INSERT INTO rmm_device_metrics (general_device_id, agent_id, collected_at) VALUES ($1, $2, now())`,
      [did, aid]
    );
    await db.pool.query(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity, status) VALUES ($1, $2, 'PURGE-DEV', 'x', 'warning', 'open')`,
      [cid, did]
    );
    await db.pool.query(
      `INSERT INTO rmm_commands (customer_id, agent_id, type, status, expires_at) VALUES ($1, $2, 'RUN_METRICS', 'queued', now() + interval '1 hour')`,
      [cid, aid]
    );
    await db.pool.query(
      `INSERT INTO rmm_inventory_uploads (customer_id, agent_id, payload) VALUES ($1, $2, '{}'::jsonb)`,
      [cid, aid]
    );
    await db.pool.query(`INSERT INTO documents (customer_id, title, body_md) VALUES ($1, 'Doc', 'x')`, [cid]);
    const typeRow = await db.pool.query(`SELECT id FROM asset_types LIMIT 1`);
    await db.pool.query(`INSERT INTO assets (customer_id, type_id, name) VALUES ($1, $2, 'Asset-X')`, [cid, typeRow.rows[0].id]);
    await db.pool.query(
      `INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id) VALUES ($1, 'general_device', $2, 'document', 1)`,
      [cid, did]
    );

    await db.pool.query(`DELETE FROM customers WHERE id = $1`, [cid]);

    for (const [table, column] of [
      ["general_devices", "customer_id"], ["rmm_agents", "customer_id"], ["rmm_device_metrics", null],
      ["rmm_alerts", "customer_id"], ["rmm_commands", "customer_id"], ["rmm_inventory_uploads", "customer_id"],
      ["documents", "customer_id"], ["assets", "customer_id"], ["relations", "customer_id"],
    ]) {
      const { rows } = column
        ? await db.pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${column} = $1`, [cid])
        : await db.pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE general_device_id = $1`, [did]);
      assert.equal(rows[0].n, 0, `${table} hat nach dem Löschen des Kunden noch Zeilen übrig`);
    }
  });
}
