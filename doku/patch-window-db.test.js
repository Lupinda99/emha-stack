// Patches bevorzugt ins Wartungsfenster (Paket G1, Migration 066) gegen eine Wegwerf-Datenbank: die
// Patch-Engine (patch-engine.js tick) legt Installation und Neustart in ein Wartungsfenster mit
// „Patches bevorzugt“, wenn es läuft — oder wartet darauf, wenn es innerhalb der Ring-Frist beginnt.
// Ohne solches Fenster, jenseits der Frist oder bei verstrichener Frist bleibt alles wie heute.
// Läuft nur mit TEST_DB=1 (test-db.js), in der CI über scripts/ci.sh.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("patch-window-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const patchEngine = require("./rmm/patch-engine");
  const schedule = require("./rmm/job-schedule");
  const maintenanceSeries = require("./lib/maintenance-series");
  let db;
  const audit = [];
  const H = 3600000;
  const D = 24 * H;

  before(async () => { db = await freshDb(); });
  after(async () => { await db.drop(); });

  const q = (sql, params) => db.pool.query(sql, params);
  const now = new Date();
  // Richtlinienfenster „jetzt“ (Berlin), täglich, vier Stunden: das Richtlinienfenster ist offen.
  const hour = schedule.partsIn(now, "Europe/Berlin").hour;
  const openPolicy = { patchMode: "auto", patchAutoApprove: "none", patchDay: "daily", patchHour: hour, patchHours: 4, patchRing: 0, rebootPolicy: "window" };
  // … und eines, das gerade NICHT offen ist (beginnt in 12 Stunden).
  const closedPolicy = { ...openPolicy, patchHour: (hour + 12) % 24 };
  let seq = 0;
  const U = (n) => `22222222-3333-4444-5555-${String(n).padStart(12, "0")}`;

  async function setup(name, policy = openPolicy, { location = false } = {}) {
    seq += 1;
    const cid = (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
    await q(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, $2)`, [cid, JSON.stringify(policy)]);
    const loc = location ? (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Zentrale') RETURNING id`, [cid])).rows[0].id : null;
    const dev = (await q(`INSERT INTO general_devices (customer_id, name, location_id) VALUES ($1, $2, $3) RETURNING id`, [cid, `SRV-${seq}`, loc])).rows[0].id;
    const agent = (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, service_mode, agent_version, last_seen_at, last_heartbeat_at, general_device_id, last_patch_scan_at)
       VALUES ($1, $2, $3, 'active', true, '2.6.0', now(), now(), $4, now()) RETURNING *`, [cid, `SRV-${seq}`, `pw-${seq}`, dev])).rows[0];
    return { cid, loc, dev, agent };
  }
  // Ein freigegebenes Update, seit `approvedDaysAgo` Tagen: Ring 0 → sofort fällig.
  async function patch(agentId, n, approvedDaysAgo = 1) {
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, title, kb, severity, status, first_seen_at)
             VALUES ($1, $2, 'Kumulatives Update', '5099999', 'Critical', 'detected', now() - ($3 || ' days')::interval)`, [agentId, U(n), String(approvedDaysAgo)]);
    await q(`INSERT INTO rmm_patch_approvals (update_id, customer_id, decision, decided_by, decided_at)
             VALUES ($1, NULL, 'approved', 'anna', now() - ($2 || ' days')::interval) ON CONFLICT DO NOTHING`, [U(n), String(approvedDaysAgo)]);
  }
  const win = (s, startsInH, lenH, { prefer = true, scope = "device", ended = false } = {}) => q(
    `INSERT INTO rmm_maintenance (scope, customer_id, location_id, general_device_id, starts_at, ends_at, prefer_patching, ended_at, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Patchfenster') RETURNING id`,
    [scope, s.cid, scope === "location" ? s.loc : null, scope === "device" ? s.dev : null,
     new Date(now.getTime() + startsInH * H), new Date(now.getTime() + (startsInH + lenH) * H), prefer, ended ? new Date() : null]).then((r) => r.rows[0].id);
  const installs = async (agentId) => (await q(`SELECT * FROM rmm_commands WHERE agent_id = $1 AND type = 'PATCH_INSTALL' ORDER BY created_at`, [agentId])).rows;
  const tick = (at = now) => patchEngine.tick(db.pool, { logAudit: async (_d, e) => { audit.push(e); }, now: at });

  test("ohne bevorzugtes Fenster: wie heute — im offenen Richtlinienfenster wird installiert", async () => {
    const s = await setup("Ohne Fenster GmbH");
    await patch(s.agent.id, 1);
    const out = await tick();
    assert.equal(out.installs, 1);
    assert.equal(out.waiting || 0, 0);
    const [cmd] = await installs(s.agent.id);
    assert.deepEqual(cmd.params.updateIds, [U(1)]);
    assert.equal(cmd.params.reboot, "window");
  });

  test("Fenster mit „Patches bevorzugt“ beginnt in der Ring-Frist: der Lauf wartet, auch bei offenem Richtlinienfenster; im Fenster wird installiert und der Befehl verfällt mit dessen Ende", async () => {
    const s = await setup("Wartet GmbH");
    await patch(s.agent.id, 2);
    const windowId = await win(s, 12, 3);                                  // beginnt in 12 h, dauert 3 h
    let out = await tick();
    assert.equal(out.waiting >= 1, true, "wartet auf das bevorzugte Fenster");
    assert.equal((await installs(s.agent.id)).length, 0);
    assert.equal((await q(`SELECT status FROM rmm_device_patches WHERE agent_id = $1`, [s.agent.id])).rows[0].status, "detected", "das Update bleibt offen");
    // Zwölf Stunden und eine Minute später: das Fenster läuft → Installation, Befehl verfällt zum Fensterende.
    const inWindow = new Date(now.getTime() + 12 * H + 60000);
    audit.length = 0;
    out = await tick(inWindow);
    assert.equal(out.installs >= 1, true);
    const [cmd] = await installs(s.agent.id);
    assert.deepEqual(cmd.params.updateIds, [U(2)]);
    assert.equal(cmd.params.reboot, "window", "der Neustart folgt der Richtlinie und geschieht im Fenster");
    assert.equal(new Date(cmd.expires_at).getTime(), now.getTime() + 15 * H, "verfällt mit dem Ende des bevorzugten Fensters");
    const a = audit.find((e) => e.action === "command-created" && /PATCH_INSTALL/.test(e.detail || "") && e.agentId === s.agent.id);
    assert.ok(a, `Verlauf: ${JSON.stringify(audit.map((e) => e.detail))}`);
    assert.match(a.detail, /bevorzugten Wartungsfenster/);
    void windowId;
  });

  test("laufendes bevorzugtes Fenster zählt auch, wenn das Richtlinienfenster gar nicht offen ist", async () => {
    const s = await setup("Nur Fenster GmbH", closedPolicy);
    await patch(s.agent.id, 3);
    await tick();
    assert.equal((await installs(s.agent.id)).length, 0, "Richtlinienfenster zu, kein bevorzugtes Fenster");
    await win(s, -1, 3);
    await tick();
    assert.equal((await installs(s.agent.id)).length, 1);
  });

  test("Ring-Frist: Fenster jenseits der sieben Tage nach Fälligkeit oder bei verstrichener Frist — dann gilt das Richtlinienfenster wie bisher", async () => {
    const far = await setup("Weit GmbH");
    await patch(far.agent.id, 4, 1);              // seit 1 Tag fällig → Frist in 6 Tagen
    await win(far, 8 * 24, 3);                    // beginnt in 8 Tagen: außerhalb der Frist
    await tick();
    assert.equal((await installs(far.agent.id)).length, 1, "zu weit weg: nicht warten");
    const overdue = await setup("Überfällig GmbH");
    await patch(overdue.agent.id, 5, 10);         // seit 10 Tagen fällig: Frist verstrichen
    await win(overdue, 12, 3);                    // ein Fenster in 12 h wäre da — aber das Update wartet nicht länger
    await tick();
    assert.equal((await installs(overdue.agent.id)).length, 1, "überfällig: sofort im Richtlinienfenster");
    const near = await setup("Nah GmbH");
    await patch(near.agent.id, 6, 1);
    await win(near, 5 * 24, 3);                   // in 5 Tagen: innerhalb der Frist (6 Tage)
    assert.equal((await tick()).waiting >= 1, true);
    assert.equal((await installs(near.agent.id)).length, 0, "innerhalb der Frist: wartet auf das Fenster");
  });

  test("Ring-Frist hängt am Ring: Ring 3 wird erst nach sieben Tagen fällig und wartet danach noch auf das Fenster", async () => {
    const s = await setup("Ring3 GmbH", { ...openPolicy, patchRing: 3 });
    await patch(s.agent.id, 7, 8);                // seit 8 Tagen freigegeben → Ring 3 fällig seit 1 Tag
    await win(s, 3 * 24, 3);                      // in 3 Tagen: Frist (fällig + 7 Tage) liegt in 6 Tagen → warten
    const out = await tick();
    assert.equal(out.waiting >= 1, true);
    assert.equal((await installs(s.agent.id)).length, 0);
  });

  test("Fenster anderer Bereiche und Geräte: Standort-Fenster gilt für Geräte dort, fremde Standorte, beendete und nicht bevorzugte Fenster nicht", async () => {
    const s = await setup("Bereich GmbH", openPolicy, { location: true });
    await patch(s.agent.id, 8);
    const other = await setup("Anders GmbH");
    await win(other, 12, 3);                                         // fremder Kunde
    await win(s, 12, 3, { prefer: false });                          // nicht bevorzugt
    await win(s, 12, 3, { ended: true });                            // von Hand beendet
    await tick();
    assert.equal((await installs(s.agent.id)).length, 1, "nichts davon hält die Installation auf");
    // Jetzt ein bevorzugtes Standort-Fenster (zweites Update, das noch wartet).
    await q(`DELETE FROM rmm_commands WHERE agent_id = $1`, [s.agent.id]);
    await q(`UPDATE rmm_device_patches SET status = 'detected', attempts = 0 WHERE agent_id = $1`, [s.agent.id]);
    await q(`UPDATE rmm_agents SET last_patch_install_at = NULL WHERE id = $1`, [s.agent.id]);
    await win(s, 12, 3, { scope: "location" });
    const out2 = await tick();
    assert.equal((await installs(s.agent.id)).length, 0);
    assert.equal(out2.waiting >= 1, true, "Standort-Fenster gilt für das Gerät am Standort");
  });

  test("Serientermin mit „Patches bevorzugt“ wirkt wie ein Einzelfenster — samt Serien-Sonntag 02:00 als Ziel", async () => {
    const s = await setup("Serie Patch GmbH", closedPolicy);
    await patch(s.agent.id, 9, 2);
    // Serie täglich um die Uhrzeit von „jetzt + 6 h“; der nächste Termin liegt damit 6 h voraus, der Takt legt ihn an.
    const start = new Date(now.getTime() + 6 * H);
    const p = schedule.partsIn(start, "Europe/Berlin");
    const wd = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(p.weekday) + 1;
    const v = maintenanceSeries.validateSeries({
      scope: "device", customerId: s.cid, deviceId: s.dev, preferPatching: true,
      recurrence: { weekdays: [wd], startTime: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`, durationMin: 120 },
    }, now);
    assert.equal(v.error, undefined);
    await maintenanceSeries.createSeries(db.pool, { ...v.value, customerId: s.cid }, { actor: "anna", now });
    await tick();
    assert.equal((await installs(s.agent.id)).length, 0, "Richtlinienfenster zu, der Serientermin liegt noch voraus");
    await tick(new Date(now.getTime() + 6 * H + 5 * 60000));
    assert.equal((await installs(s.agent.id)).length, 1, "im Serientermin installiert");
    const [cmd] = await installs(s.agent.id);
    assert.equal(new Date(cmd.expires_at).getTime() > now.getTime() + 6 * H, true);
  });

  test("Die Freigabe bleibt maßgeblich: ein zurückgehaltenes Update wird auch im bevorzugten Fenster nicht installiert", async () => {
    const s = await setup("Halt GmbH");
    await patch(s.agent.id, 10);
    await q(`INSERT INTO rmm_patch_holds (update_id, customer_id, source, reason, held_by) VALUES ($1, $2, 'manual', 'Test', 'anna')`, [U(10), s.cid]);
    await win(s, -1, 3);
    await tick();
    assert.equal((await installs(s.agent.id)).length, 0);
  });

  test("Fehler bei den bevorzugten Fenstern lässt die Installation wie bisher laufen (nie ein Stillstand durch das neue Feature)", async () => {
    const s = await setup("Defekt GmbH");
    await patch(s.agent.id, 11);
    const maintenance = require("./lib/maintenance");
    const original = maintenance.preferredWindows;
    const errors = [];
    const origError = console.error;
    console.error = (...a) => errors.push(a.join(" "));
    maintenance.preferredWindows = async () => { throw new Error("kaputt"); };
    try {
      await tick();
    } finally {
      maintenance.preferredWindows = original;
      console.error = origError;
    }
    assert.ok(errors.some((e) => /Bevorzugte Wartungsfenster/.test(e)));
    assert.equal((await installs(s.agent.id)).length, 1);
  });
}
