"use strict";
// Ohne Datenbank: SQL und Parameterliste müssen im Gleichschritt sein (die Falle aus der
// Navigationsrunde: Platzhalterfehler fielen sonst erst im Review auf), nichts Eingegebenes darf im
// SQL-Text stehen, und die reinen Teile (Zusammenführen, Richtlinie je Zeile) haben ihre Regeln.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const data = require("./rmm-overview-data");
const params = require("./rmm-overview-params");

// Jede Nummer 1..n kommt im SQL vor, keine größer als n, kein $0, kein undefined-Wert.
function checkPlaceholders(sql, list, label) {
  const used = new Set([...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
  const max = used.size ? Math.max(...used) : 0;
  assert.equal(max, list.length, `${label}: höchste Nummer ${max} ≠ ${list.length} Werte`);
  for (let i = 1; i <= list.length; i++) assert.ok(used.has(i), `${label}: $${i} wird nicht benutzt`);
  assert.ok(!used.has(0), `${label}: $0`);
  list.forEach((v, i) => assert.notEqual(v, undefined, `${label}: Wert ${i + 1} ist undefined`));
}

function fakePool(answers = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, list = []) {
      calls.push({ sql, list });
      for (const [needle, rows] of Object.entries(answers)) if (sql.includes(needle)) return { rows: typeof rows === "function" ? rows(list) : rows };
      return { rows: [] };
    },
  };
}

const { SYSTEM } = require("@emha/stack-core/stack-scope");
const SCOPES = {
  global: { customerId: null, agentIds: null, generalDeviceId: null, deviceKey: null, deviceName: "", rack: null, device: null, kk: SYSTEM },
  kunde: { customerId: 7, agentIds: null, generalDeviceId: null, deviceKey: null, deviceName: "", rack: null, device: null, kk: SYSTEM },
  geraet: { customerId: 7, agentIds: [3, 4], generalDeviceId: 5, deviceKey: "5", deviceName: "PC-1", rack: null, device: { kind: "g", id: 5 }, kk: SYSTEM },
  agent: { customerId: 7, agentIds: [9], generalDeviceId: null, deviceKey: "agent-9", deviceName: "NB-X", rack: null, device: { kind: "a", id: 9 }, kk: SYSTEM },
  schrank: { customerId: 7, agentIds: [], generalDeviceId: null, deviceKey: "r2", deviceName: "Switch-1", rack: { id: 2, name: "Switch-1" }, device: { kind: "r", id: 2 }, kk: SYSTEM },
};
const HOSTILE = "o'brien'; DROP TABLE rmm_agents; --";

const patchAnswers = {
  "GROUP BY b.status": [{ status: "pending", n: 2 }, { status: "failed", n: 1 }, { status: "installed", n: 1 }, { status: "rejected", n: 1 }],
  "unnest(b.categories)": [{ raw: "security updates", n: 2 }],
};

test("Platzhalter: Patching in jeder Kombination aus Bereich, Status, Suche und Kategorie", async () => {
  let n = 0;
  for (const [name, scope] of Object.entries(SCOPES)) {
    for (const status of params.PATCH_STATUS) {
      for (const q of ["", "KB5043050", "kb 890830", "Kumulatives", HOSTILE, "50%_"]) {
        for (const category of ["", "Sicherheitsupdates", HOSTILE]) {
          const pool = fakePool(patchAnswers);
          await data.loadPatches(pool, scope, { customerId: scope.customerId, status, q, category, limit: 25, offset: 50 });
          assert.equal(pool.calls.length >= 3, true, "Zählung, Kategorien und Seite laufen");
          for (const c of pool.calls) {
            checkPlaceholders(c.sql, c.list, `patching ${name}/${status}/${q}/${category}`);
            assert.ok(!c.sql.includes("DROP TABLE"), "Eingabe steht nie im SQL-Text");
          }
          n++;
        }
      }
    }
  }
  assert.ok(n > 100);
});

test("Platzhalter: Seite (LIMIT/OFFSET) und Status sind Parameter", async () => {
  const pool = fakePool(patchAnswers);
  await data.loadPatches(pool, SCOPES.kunde, { customerId: 7, status: "failed", q: "", category: "", limit: 30, offset: 60 });
  const page = pool.calls.find((c) => c.sql.includes("ORDER BY") && !c.sql.includes("GROUP BY b.status"));
  assert.ok(page, "Seitenabfrage");
  assert.match(page.sql, /LIMIT \$\d+::int OFFSET \$\d+::int/);
  assert.ok(page.list.includes(30) && page.list.includes(60) && page.list.includes("failed"));
});

test("Platzhalter: Software je Gerät, Kunde, gesamt und je Programm", async () => {
  const answers = { "FROM rmm_agents WHERE id = ANY": [{ id: 3, software_scanned_at: null }], "count(*) OVER ()": [] };
  for (const [name, scope] of Object.entries(SCOPES)) {
    for (const filter of params.SOFTWARE_FILTER) {
      for (const q of ["", "chrome", HOSTILE]) {
        for (const program of ["", "Google Chrome", HOSTILE]) {
          const pool = fakePool(answers);
          await data.loadSoftware(pool, scope, { customerId: scope.customerId, filter, q, program, limit: 20, offset: 0 });
          for (const c of pool.calls) {
            checkPlaceholders(c.sql, c.list, `software ${name}/${filter}/${q}/${program}`);
            assert.ok(!c.sql.includes("DROP TABLE"));
          }
        }
      }
    }
  }
});

test("Platzhalter: Aktivitäten je Art, Bereich und Blätter-Marke", async () => {
  const befores = [null, { at: "2026-09-30T12:00:00.123456Z", tie: null }, { at: "2026-09-30T12:00:00.123456Z", tie: "cmd:abc" }];
  for (const [name, scope] of Object.entries(SCOPES)) {
    for (const kind of params.ACTIVITY_KINDS) {
      for (const before of befores) {
        const pool = fakePool();
        await data.loadActivity(pool, scope, { customerId: scope.customerId, kind, days: 7, before, limit: 50 }, { now: new Date("2026-09-30T14:00:00Z") });
        assert.ok(pool.calls.length >= 1, `${kind}: mindestens eine Quelle`);
        for (const c of pool.calls) checkPlaceholders(c.sql, c.list, `activity ${name}/${kind}/${before && before.tie}`);
      }
    }
  }
});

test("Aktivitäten: welche Quellen laufen bei welcher Art", async () => {
  const run = async (kind, opts) => {
    const pool = fakePool();
    await data.loadActivity(pool, SCOPES.kunde, { customerId: 7, kind, days: 7, before: null, limit: 10 }, { now: new Date(), ...opts });
    return pool.calls.map((c) => (/FROM rmm_commands/.test(c.sql) ? "commands" : /FROM rmm_swupdate_log/.test(c.sql) ? "swupdate" : /FROM rmm_alerts/.test(c.sql)
      ? "alerts" : /FROM rmm_remote_sessions/.test(c.sql) ? "remote" : /FROM audit_log/.test(c.sql) ? "audit" : /FROM rmm_reboot_requests/.test(c.sql) ? "reboot" : /FROM rmm_device_events/.test(c.sql) ? "device" : "sonst"));
  };
  assert.deepEqual((await run("commands")).sort(), ["commands", "reboot"]);
  assert.deepEqual((await run("updates")).sort(), ["commands", "swupdate"]);
  assert.deepEqual((await run("alerts")).sort(), ["alerts"]);
  assert.deepEqual((await run("remote")).sort(), ["remote"]);
  assert.deepEqual((await run("changes")).sort(), ["audit"]);
  assert.deepEqual((await run("device")).sort(), ["device"]);
  assert.deepEqual((await run("all")).sort(), ["alerts", "audit", "commands", "commands", "device", "reboot", "remote", "swupdate"]);
  // Mengen der Karte „Ausgeführte Aktionen“.
  assert.deepEqual((await run("scripts")).sort(), ["commands"]);
  assert.deepEqual((await run("reboots")).sort(), ["commands", "reboot"]);
  assert.deepEqual((await run("swupdates")).sort(), ["swupdate"]);
  // Ohne Verlaufsrecht fehlt „changes" in „all" und läuft für „changes" gar nicht erst.
  assert.deepEqual((await run("all", { canChanges: false })).sort(), ["alerts", "commands", "commands", "device", "reboot", "remote", "swupdate"]);
  assert.deepEqual(await run("changes", { canChanges: false }), []);
});

test("Aktivitäten: Bestandsabfragen und Prüfabfragen stehen nicht im Verlauf", async () => {
  const pool = fakePool();
  await data.loadActivity(pool, SCOPES.global, { customerId: null, kind: "commands", days: 7, before: null, limit: 10 }, { now: new Date() });
  const sql = pool.calls[0].sql;
  assert.match(sql, /c\.source NOT IN \('inventory', 'check'\)/);
  assert.match(sql, /c\.finished_at IS NOT NULL/);
  const types = pool.calls[0].list.find((v) => Array.isArray(v) && v.includes("RUN_SCRIPT"));
  assert.ok(types && !types.includes("PROCESS_LIST") && !types.includes("RUN_INVENTORY") && !types.includes("PATCH_SCAN"));
  const dev = fakePool();
  await data.loadActivity(dev, SCOPES.geraet, { customerId: 7, kind: "commands", days: 7, before: null, limit: 10 }, { now: new Date() });
  const devTypes = dev.calls[0].list.find((v) => Array.isArray(v) && v.includes("RUN_SCRIPT"));
  assert.ok(devTypes.includes("RUN_INVENTORY") && !devTypes.includes("PATCH_SCAN"), "Geräteebene: Inventur gehört zu den Befehlen, die Update-Suche zu den Updates");
  const devUp = fakePool();
  await data.loadActivity(devUp, SCOPES.geraet, { customerId: 7, kind: "updates", days: 7, before: null, limit: 10 }, { now: new Date() });
  assert.ok(devUp.calls[0].list.find((v) => Array.isArray(v) && v.includes("PATCH_SCAN")));
  const globalUp = fakePool();
  await data.loadActivity(globalUp, SCOPES.global, { customerId: null, kind: "updates", days: 7, before: null, limit: 10 }, { now: new Date() });
  assert.ok(!globalUp.calls[0].list.find((v) => Array.isArray(v) && v.includes("PATCH_SCAN")), "über alle Geräte keine tägliche Update-Suche je Gerät");
});

test("Platzhalter: Karte „Ausgeführte Aktionen“", async () => {
  for (const [name, scope] of Object.entries(SCOPES)) {
    const pool = fakePool({ windows_updates: [{ windows_updates: 14, software_updates: 6, scripts_and_jobs: 9, remote_sessions: 3, reboots: 4 }] });
    const r = await data.loadActionsSummary(pool, scope, { days: 7 }, { now: new Date("2026-09-30T12:00:00Z") });
    assert.equal(pool.calls.length, 1);
    checkPlaceholders(pool.calls[0].sql, pool.calls[0].list, `summary ${name}`);
    assert.deepEqual(
      [r.windowsUpdates, r.softwareUpdates, r.scriptsAndJobs, r.remoteSessions, r.reboots, r.days, r.since],
      [14, 6, 9, 3, 4, 7, "2026-09-23T12:00:00.000Z"]);
  }
});

test("Bereich auflösen: unbekanntes Gerät → notFound, Schrankgerät ohne Agenten", async () => {
  const none = await data.resolveScope(fakePool(), { customerId: 7, device: { kind: "g", id: 99 } }, SYSTEM);
  assert.equal(none.notFound, true);
  assert.equal((await data.resolveScope(fakePool(), { customerId: 7, device: { kind: "a", id: 99 } }, SYSTEM)).notFound, true);
  assert.equal((await data.resolveScope(fakePool(), { customerId: 7, device: { kind: "r", id: 99 } }, SYSTEM)).notFound, true);
  const g = await data.resolveScope(fakePool({ "FROM general_devices": [{ id: 5, name: "PC-1" }], "FROM rmm_agents WHERE general_device_id": [{ id: 3 }, { id: 4 }] }), { customerId: 7, device: { kind: "g", id: 5 } }, SYSTEM);
  assert.deepEqual([g.scope.agentIds, g.scope.generalDeviceId, g.scope.deviceKey, g.scope.deviceName], [[3, 4], 5, "5", "PC-1"]);
  const a = await data.resolveScope(fakePool({ "FROM rmm_agents WHERE id": [{ id: 9, hostname: "NB-X", general_device_id: null }] }), { customerId: 7, device: { kind: "a", id: 9 } }, SYSTEM);
  assert.deepEqual([a.scope.agentIds, a.scope.deviceKey, a.scope.deviceName], [[9], "agent-9", "NB-X"]);
  const linked = await data.resolveScope(fakePool({ "FROM rmm_agents WHERE id": [{ id: 9, hostname: "NB-X", general_device_id: 5 }] }), { customerId: 7, device: { kind: "a", id: 9 } }, SYSTEM);
  assert.equal(linked.scope.deviceKey, "5", "ein inzwischen verknüpfter Agent gehört zum Doku-Gerät");
  const r = await data.resolveScope(fakePool({ "FROM devices d": [{ id: 2, name: "Switch-1" }] }), { customerId: 7, device: { kind: "r", id: 2 } }, SYSTEM);
  assert.deepEqual([r.scope.agentIds, r.scope.deviceKey, r.scope.rack], [[], "r2", { id: 2, name: "Switch-1" }]);
  // Nur der Kunde, kein Gerät: keine Abfrage nötig.
  const none2 = fakePool();
  assert.deepEqual((await data.resolveScope(none2, { customerId: 7, device: null }, SYSTEM)).scope.agentIds, null);
  assert.equal(none2.calls.length, 0);
});

test("Zusammenführen: neueste zuerst, gleiche Zeit nach Kennung, Blätter-Marke", () => {
  const mk = (atUs, tie, extra = {}) => ({ at: new Date(atUs.slice(0, 23) + "Z"), atUs, tie, kind: "commands", level: "ok", title: tie, detail: "", actor: "", ...extra });
  const a = [mk("2026-09-30T12:00:00.500000Z", "cmd:1"), mk("2026-09-30T10:00:00.000000Z", "cmd:2")];
  const b = [mk("2026-09-30T12:00:00.500000Z", "audit:9"), mk("2026-09-30T11:00:00.000000Z", "audit:8")];
  const m = data.mergeActivity([a, b], 3);
  assert.deepEqual(m.rows.map((r) => r.title), ["cmd:1", "audit:9", "audit:8"], "gleiche Zeit: Kennung absteigend");
  assert.equal(m.next, "2026-09-30T11:00:00.000000Z|audit:8");
  assert.equal(data.mergeActivity([a, b], 4).next, null, "genau limit Zeilen: keine weitere Seite");
  assert.equal(data.mergeActivity([a, b], 10).next, null);
  assert.deepEqual(data.mergeActivity([[], []], 5), { rows: [], next: null });
  // Mikrosekunden entscheiden vor der Kennung.
  const c = [mk("2026-09-30T12:00:00.000002Z", "cmd:a"), mk("2026-09-30T12:00:00.000001Z", "cmd:z")];
  assert.deepEqual(data.mergeActivity([c], 5).rows.map((r) => r.title), ["cmd:a", "cmd:z"]);
  // Ausgabeform: Zeit als ISO, fehlende Angaben als null bzw. leer.
  const row = data.mergeActivity([[mk("2026-09-30T12:00:00.500000Z", "cmd:1", { customerId: 3, customerName: "Muster", device: "5", deviceName: "PC", href: "#/x" })]], 5).rows[0];
  assert.deepEqual(Object.keys(row).sort(), ["actor", "at", "customerId", "customerName", "detail", "device", "deviceName", "href", "kind", "level", "title"]);
  assert.equal(row.at, "2026-09-30T12:00:00.500Z");
});

test("Richtlinie je Zeile: Ebenen wie policy-store (global < Rolle < Kunde < Standort < Gerät)", () => {
  const rows = [
    { scope: "global", role: null, customer_id: null, location_id: null, general_device_id: null, settings: { patchMode: "scan" } },
    { scope: "role", role: "windows-server", customer_id: null, location_id: null, general_device_id: null, settings: { patchMode: "approve" } },
    { scope: "customer", role: null, customer_id: 5, location_id: null, general_device_id: null, settings: { patchAutoApprove: "critical" } },
    { scope: "location", role: null, customer_id: null, location_id: 9, general_device_id: null, settings: { patchMode: "auto" } },
    { scope: "device", role: null, customer_id: null, location_id: null, general_device_id: 77, settings: { patchRing: 2 } },
  ];
  const valuesFor = data.policyResolver(rows);
  const pc = { a_role: "", a_detected_role: "", a_os: "Windows 11 Pro", a_device_type: "", customer_id: 5, location_id: 9, general_device_id: 77 };
  const v = valuesFor(pc);
  assert.deepEqual([v.patchMode, v.patchAutoApprove, v.patchRing], ["auto", "critical", 2]);
  // Anderer Kunde, anderer Standort, Server: Rolle vor global, keine fremden Ebenen.
  const srv = valuesFor({ ...pc, a_os: "Windows Server 2022 Standard", customer_id: 6, location_id: 1, general_device_id: 78 });
  assert.equal(srv.patchMode, "approve");
  assert.notEqual(srv.patchAutoApprove, "critical");
  assert.notEqual(srv.patchRing, 2);
  // Nur global.
  assert.equal(valuesFor({ ...pc, customer_id: 6, location_id: 0, general_device_id: null }).patchMode, "scan");
  // Gemerkt: derselbe Schlüssel liefert dasselbe Objekt.
  assert.equal(valuesFor(pc), valuesFor({ ...pc }));
});

test("Seiten (OFFSET) haben einen eindeutigen letzten Sortierschlüssel", async () => {
  const pool = fakePool(patchAnswers);
  await data.loadPatches(pool, SCOPES.kunde, { customerId: 7, status: "all", q: "", category: "", limit: 10, offset: 10 });
  const page = pool.calls.find((c) => /LIMIT \$\d+::int OFFSET/.test(c.sql));
  assert.match(page.sql, /b\.agent_id, b\.update_id\s+LIMIT/, "Patching: Agent + Update (Primärschlüssel) am Ende");
  const prog = fakePool({ "count(*) OVER ()": [] });
  await data.loadSoftware(prog, SCOPES.kunde, { customerId: 7, filter: "all", q: "", program: "Google Chrome", limit: 10, offset: 10 });
  assert.match(prog.calls[0].sql, /s\.agent_id, s\.version, s\.name\s+LIMIT/, "Programm-Geräte: Agent + Name + Version (Primärschlüssel) am Ende");
});

test("Neustarts der Karte: der REBOOT der Neustart-Steuerung zählt nicht neben der Rückfrage", async () => {
  const pool = fakePool({ windows_updates: [{ windows_updates: 0, software_updates: 0, scripts_and_jobs: 0, remote_sessions: 0, reboots: 0 }] });
  await data.loadActionsSummary(pool, SCOPES.global, { days: 7 }, { now: new Date() });
  assert.match(pool.calls[0].sql, /c\.type = 'REBOOT' AND c\.source <> 'reboot'/);
  assert.match(pool.calls[0].sql, /FROM rmm_reboot_requests r WHERE r\.status = 'done'/);
});

test("Karte ↔ Listen: dieselben Bedingungen, Zeitgrenze optional (days=all)", async () => {
  // Skripte und Jobs: Zählung und Liste (kind=scripts) tragen dieselben Bedingungen.
  const sum = fakePool({ windows_updates: [{ windows_updates: 0, software_updates: 0, scripts_and_jobs: 0, remote_sessions: 0, reboots: 0 }] });
  await data.loadActionsSummary(sum, SCOPES.global, { days: 7 }, { now: new Date() });
  const list = fakePool();
  await data.loadActivity(list, SCOPES.global, { customerId: null, kind: "scripts", days: 7, before: null, limit: 10 }, { now: new Date() });
  const norm = (sql) => sql.replace(/\$\d+/g, "$").replace(/\s+/g, " ");
  for (const frag of ["c.status = 'success'", "(c.type = ANY($::text[]) OR c.job_run_id IS NOT NULL)", "c.type <> ALL($::text[])", "c.source NOT IN ('inventory', 'check')"]) {
    assert.ok(norm(sum.calls[0].sql).includes(frag), "Zählung: " + frag);
    assert.ok(norm(list.calls[0].sql).includes(frag), "Liste: " + frag);
  }
  const ins = "(p.status IN ('installed', 'reboot_required') AND COALESCE(p.installed_at, p.last_seen_at) >= $::timestamptz)";
  assert.ok(norm(sum.calls[0].sql).includes(ins));
  const pat = fakePool(patchAnswers);
  await data.loadPatches(pat, SCOPES.global, { status: "installed", q: "", category: "", days: 7, limit: 10, offset: 0 }, { now: new Date("2026-09-30T12:00:00Z") });
  assert.ok(norm(pat.calls[0].sql).includes(ins), "Patching: dieselbe Installationsbedingung");
  assert.ok(pat.calls[0].list.some((v) => v instanceof Date && v.toISOString() === "2026-09-23T12:00:00.000Z"), "Fenster = days");
  const dflt = fakePool(patchAnswers);
  await data.loadPatches(dflt, SCOPES.global, { status: "installed", q: "", category: "", days: null, limit: 10, offset: 0 }, { now: new Date("2026-09-30T12:00:00Z") });
  assert.ok(dflt.calls[0].list.some((v) => v instanceof Date && v.toISOString() === "2026-07-02T12:00:00.000Z"), "Vorgabe 90 Tage");
  // days=null: keine Untergrenze in irgendeiner Quelle.
  const all = fakePool();
  await data.loadActivity(all, SCOPES.geraet, { customerId: 7, kind: "all", days: null, before: null, limit: 50 }, { now: new Date() });
  assert.ok(all.calls.length >= 5);
  for (const c of all.calls) assert.ok(!/>= \$\d+::timestamptz/.test(c.sql), "ohne Zeitgrenze: " + c.sql.slice(0, 60));
  // ...aber Zeilen ohne den Zeitpunkt (nie bestätigter Alarm) bleiben draußen.
  assert.ok(all.calls.some((c) => /al\.acknowledged_at IS NOT NULL/.test(c.sql) && /al\.resolved_at IS NOT NULL/.test(c.sql)), "Alarm-Zweige ohne NULL-Zeiten");
});

test("Geräte-Feed: alles außer dem, was schon als eigene Zeile steht", async () => {
  const dev = fakePool();
  await data.loadActivity(dev, SCOPES.geraet, { customerId: 7, kind: "changes", days: null, before: null, limit: 50 }, { now: new Date() });
  const sql = dev.calls[0].sql;
  assert.ok(sql.includes("al.entity_type = 'rmm_alerts' AND al.action IN ('alert-opened', 'alert-acknowledged', 'alert-resolved')"));
  assert.ok(sql.includes("al.entity_type = 'rmm_remote_sessions' AND al.action = 'remote-session' AND al.result = 'ok'"));
  assert.ok(sql.includes("al.action = 'command-created' AND (al.detail LIKE '% [check]' OR al.detail LIKE '% [inventory]')"));
  const ex = dev.calls[0].list.find((v) => Array.isArray(v) && v.includes("request"));
  assert.deepEqual(ex, ["request"], "Einträge über alle Entitäten, nur Zugriffsspuren der Anwendung nicht");
  const cust = fakePool();
  await data.loadActivity(cust, SCOPES.kunde, { customerId: 7, kind: "changes", days: 7, before: null, limit: 50 }, { now: new Date() });
  assert.ok(!cust.calls[0].sql.includes("alert-opened"), "Kunde und alle Kunden: Alarme, Befehle und Fernsteuerung nur als eigene Arten");
  const ex2 = cust.calls[0].list.find((v) => Array.isArray(v) && v.includes("request"));
  assert.ok(ex2.includes("rmm_alerts") && ex2.includes("rmm_commands") && ex2.includes("rmm_remote_sessions"));
});

test("Geräte-Ereignisse (P2 timeline): Bereich je Ebene, Kundenbindung im SQL, Zeile mit Ereignisart", async () => {
  const sqlOf = async (scope) => {
    const pool = fakePool();
    await data.loadActivity(pool, scope, { customerId: scope.customerId, kind: "device", days: 7, before: null, limit: 10 }, { now: new Date("2026-10-02T12:00:00Z") });
    assert.equal(pool.calls.length, 1);
    return pool.calls[0];
  };
  const g = await sqlOf(SCOPES.geraet);
  assert.match(g.sql, /FROM rmm_device_events e/);
  assert.match(g.sql, /e\.customer_id = \$\d+::int/);
  assert.match(g.sql, /\(e\.agent_id = ANY\(\$\d+::int\[\]\) OR e\.general_device_id = \$\d+::int\)/, "auch frühere Agenten des Doku-Geräts");
  assert.match(g.sql, /cu\.deleted_at IS NULL/);
  assert.ok(g.list.includes(7) && g.list.includes(5));
  const a = await sqlOf(SCOPES.agent);
  assert.match(a.sql, /\(e\.agent_id = ANY\(\$\d+::int\[\]\)\)/);
  assert.doesNotMatch(a.sql, /e\.general_device_id = \$/);
  assert.match((await sqlOf(SCOPES.schrank)).sql, / AND false/, "Schrankgerät: keine Agent-Ereignisse");
  const glob = await sqlOf(SCOPES.global);
  assert.doesNotMatch(glob.sql, /e\.customer_id = \$/);

  const pool = fakePool({
    "FROM rmm_device_events": [
      { id: 12, event_kind: "software.installed", summary: "Programm installiert: 7-Zip 24.08", detail: { name: "7-Zip", version: "24.08", publisher: "Igor Pavlov" },
        at: new Date("2026-10-02T10:00:00.123Z"), at_us: "2026-10-02T10:00:00.123000Z", customer_id: 7, customer_name: "Muster GmbH", agent_id: 3, hostname: "PC-1", general_device_id: 5, gd_name: "PC-1" },
      { id: 11, event_kind: "erfunden", summary: "", detail: null,
        at: new Date("2026-10-02T09:00:00Z"), at_us: "2026-10-02T09:00:00.000000Z", customer_id: 7, customer_name: "Muster GmbH", agent_id: 9, hostname: "NB-X", general_device_id: null, gd_name: null },
    ],
  });
  const out = await data.loadActivity(pool, SCOPES.kunde, { customerId: 7, kind: "device", days: 7, before: null, limit: 10 });
  assert.deepEqual(out.rows[0], {
    at: "2026-10-02T10:00:00.123Z", kind: "device", level: "info", title: "Programm installiert: 7-Zip 24.08", detail: "Igor Pavlov", actor: "",
    customerId: 7, customerName: "Muster GmbH", device: "5", deviceName: "PC-1", href: "#/kunden/7/geraete/5", sub: "software.installed",
  });
  assert.equal(out.rows[1].title, "Gerät geändert", "unbekannte Art: neutraler Titel, kein sub");
  assert.equal(out.rows[1].sub, undefined);
  assert.equal(out.rows[1].device, "agent-9");
});
