"use strict";

// Prüft die RMM-Demo-Daten ohne Datenbank (CI: nacktes node:20-alpine, kein node_modules).
//
// Wichtigster Test: jede rmm_*-Tabelle aus den Migrationen ist in seed-demo-rmm.js entweder
// befüllt (SEEDED_TABLES) oder mit Begründung ausgenommen (EXCLUDED_TABLES). Wer eine Migration mit
// neuer rmm_-Tabelle schreibt, muss hier entscheiden — sonst bleibt sie in der Demo wieder leer.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const rmm = require("./seed-demo-rmm");
const seed = require("./seed-demo");
const intakeGuard = require("./lib/intake-guard");

const MIGRATIONS = path.join(__dirname, "migrations");

function migrationTables(prefix) {
  const out = new Set();
  for (const f of fs.readdirSync(MIGRATIONS).filter((x) => /^\d{3}_.+\.sql$/.test(x))) {
    const sql = fs.readFileSync(path.join(MIGRATIONS, f), "utf8");
    for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([a-z0-9_]+)/gi)) {
      const t = m[1].toLowerCase();
      if (t.startsWith(prefix)) out.add(t);
    }
    for (const m of sql.matchAll(/DROP TABLE (?:IF EXISTS )?([a-z0-9_]+)/gi)) out.delete(m[1].toLowerCase());
  }
  return out;
}

test("jede rmm_*-Tabelle der Migrationen ist befüllt oder bewusst ausgenommen", () => {
  const tables = migrationTables("rmm_");
  assert.ok(tables.size >= 40, `nur ${tables.size} rmm_-Tabellen gefunden — Suchmuster kaputt?`);
  const seeded = new Set(rmm.SEEDED_TABLES);
  const excluded = new Set(Object.keys(rmm.EXCLUDED_TABLES));
  const missing = [...tables].filter((t) => !seeded.has(t) && !excluded.has(t));
  assert.deepStrictEqual(missing, [], `weder befüllt noch ausgenommen: ${missing.join(", ")}`);
  const both = [...seeded].filter((t) => excluded.has(t));
  assert.deepStrictEqual(both, [], `befüllt UND ausgenommen: ${both.join(", ")}`);
  const unknown = [...seeded, ...excluded].filter((t) => t.startsWith("rmm_") && !tables.has(t));
  assert.deepStrictEqual(unknown, [], `in keiner Migration: ${unknown.join(", ")}`);
  for (const [t, why] of Object.entries(rmm.EXCLUDED_TABLES)) assert.ok(why.length > 20, `${t}: Begründung fehlt`);
});

test("der Trockenlauf füllt jede als befüllt geführte Tabelle wirklich", async () => {
  const { total } = await rmm.dryRunCounts(seed.DEMO_CUSTOMERS);
  // Die M365-Vorschläge rechnet erst refreshSuggestions() gegen die Datenbank aus.
  const computed = new Set(["m365_suggestions"]);
  const empty = rmm.SEEDED_TABLES.filter((t) => !computed.has(t) && !(total[t] > 0));
  assert.deepStrictEqual(empty, [], `im Trockenlauf leer: ${empty.join(", ")}`);
  for (const t of Object.keys(rmm.EXCLUDED_TABLES)) assert.ok(!total[t], `${t} ist ausgenommen, wird aber befüllt`);
});

test("jedes Szenario zeigt auf Geräte, die es beim Demo-Kunden gibt", () => {
  for (const c of seed.DEMO_CUSTOMERS) {
    const sc = rmm.SCENARIOS[c.name];
    assert.ok(sc, `kein RMM-Szenario für ${c.name}`);
    const names = new Set(c.devices.map((d) => d.name));
    const refs = [
      ...Object.keys(rmm.AGENT_STAMPS[c.name]),
      ...sc.alerts.map((a) => a.device), ...Object.keys(sc.metrics), ...sc.patchHosts,
      ...sc.snmp.flatMap((s) => [s.device, s.poller]), ...sc.syncSuggestions.map((s) => s.device),
      ...(sc.incidents || []).map((i) => i.device), ...sc.commands.map((x) => x.host),
    ];
    const bad = refs.filter((r) => !names.has(r));
    assert.deepStrictEqual(bad, [], `${c.name}: unbekannte Geräte ${bad.join(", ")}`);
    // Alles, was einen Agenten braucht, hat auch einen.
    const withAgent = new Set(Object.keys(rmm.AGENT_STAMPS[c.name]));
    const needsAgent = [...Object.keys(sc.metrics), ...sc.patchHosts, ...sc.commands.map((x) => x.host), ...sc.snmp.map((s) => s.poller)];
    const noAgent = needsAgent.filter((h) => !withAgent.has(h));
    assert.deepStrictEqual(noAgent, [], `${c.name}: ohne Agent ${noAgent.join(", ")}`);
  }
});

test("Demo-Daten bleiben erfunden: .example, keine Marke im Text", () => {
  const text = JSON.stringify(rmm.SCENARIOS);
  assert.doesNotMatch(text, /emha/i);
  for (const m of text.matchAll(/[a-z0-9.-]+@([a-z0-9.-]+)/gi)) assert.match(m[1], /\.example$/, `Adresse außerhalb .example: ${m[0]}`);
  for (const m of text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) assert.match(m[1], /\.(example|invalid)$/, `Host außerhalb .example/.invalid: ${m[0]}`);
});

// Die Agenten melden sich nach dem Seed nie wieder. Ihre gestaffelten Lebenszeichen dürfen den
// Fehlalarm-Schutz nicht auslösen: keine „Agent-Eingang gestört"-Meldung (die schaltet ALLE
// Offline-Alarme stumm) und kein Sammelalarm „Standort offline" — über eine Woche hinweg.
test("die Lebenszeichen der Demo-Agenten lösen weder Eingangslücke noch Standort-offline aus", () => {
  const seedAt = Date.parse("2026-09-26T10:00:00Z");
  const devices = [];
  let id = 1;
  for (const c of seed.DEMO_CUSTOMERS) {
    const locIds = new Map(c.locations.map((l, i) => [l.name, i + 1]));
    for (const [host, min] of Object.entries(rmm.AGENT_STAMPS[c.name])) {
      const d = c.devices.find((x) => x.name === host);
      const stamp = new Date(seedAt - min * 60000);
      const role = { "SRV-DC01": "domain-controller", "HV-01": "hyper-v-host", "SRV-KANZLEI01": "domain-controller", "SRV-TS01": "terminal-server" }[host]
        || (/^SRV-/.test(host) ? "windows-server" : "windows-workstation");
      devices.push({
        id: id, customer_id: c.name, location_id: locIds.get(d.ort), role,
        agent: { id: id++, status: "active", service_mode: true, last_heartbeat_at: stamp, last_seen_at: stamp },
      });
    }
  }
  // Prozess läuft schon eine Stunde, als der Seed kommt; dann jede Minute ein Check-Lauf, 8 Tage lang
  // (in den ersten Stunden minütlich, danach stündlich).
  const state = intakeGuard.createState(new Date(seedAt - 3600000));
  intakeGuard.noteStartup(state, new Date(seedAt - 3600000));
  const events = [];
  for (let m = 0; m <= 8 * 24 * 60; m += m < 6 * 60 ? 1 : 60) {
    events.push(...intakeGuard.assess(state, devices, { now: new Date(seedAt + m * 60000) }));
  }
  const bad = events.filter((e) => e.type === "gap-start" || e.type === "site-offline");
  assert.deepStrictEqual(bad.map((e) => `${e.type} ${e.gap ? e.gap.kind : e.customerId}`), []);
});

test("Demo-Registrierungstoken haben die Form, die die Agent-API annimmt", () => {
  // agent-api.profileFromToken verwirft alles ohne "emha_" — ein Paket mit Demo-Token hätte jedes
  // damit installierte Gerät still abgewiesen (2026-09-28).
  const token = rmm.enrollToken();
  assert.ok(token.startsWith("emha_"), token.slice(0, 8));
  assert.ok(token.length >= 40);
  assert.notStrictEqual(token, rmm.enrollToken());
});

test("Software-Updates der Demo: Geräte mit Agent, gültige Paket-IDs, Richtlinie besteht die Prüfung", () => {
  const winget = require("./lib/winget");
  const policies = require("./rmm/policies");
  for (const [name, sw] of Object.entries(rmm.SW_UPDATES)) {
    const withAgent = new Set(Object.keys(rmm.AGENT_STAMPS[name] || {}));
    const hosts = [...sw.rows.map((r) => r[0]), ...sw.log.map((r) => r[0]), sw.alert.device];
    assert.deepStrictEqual(hosts.filter((h) => !withAgent.has(h)), [], `${name}: ohne Agent`);
    for (const r of [...sw.rows, ...sw.log]) assert.ok(winget.validPackageId(r[1]), r[1]);
    assert.ok(sw.rows.some((r) => r[0] === sw.alert.device && r[1] === sw.alert.package), "Alarm gehört zu einer Zeile");
  }
  assert.equal(policies.validateLayer(rmm.SW_POLICY.customer).error, undefined);
  for (const s of Object.values(rmm.SW_POLICY.devices)) assert.equal(policies.validateLayer(s).error, undefined);
});

test("Datensicherung der Demo: Server mit Agent, 1 ok, 1 Warnung, 1 überfällig (Veeam) plus Windows-Server-Sicherung", () => {
  const backups = require("./rmm/backups");
  const DAY = 86400000;
  for (const [name, bk] of Object.entries(rmm.BACKUPS)) {
    const withAgent = new Set(Object.keys(rmm.AGENT_STAMPS[name] || {}));
    const hosts = [...Object.keys(bk.agents), ...bk.jobs.map((j) => j.host)];
    assert.deepStrictEqual(hosts.filter((h) => !withAgent.has(h)), [], `${name}: ohne Agent`);
    for (const a of bk.alerts) assert.ok(bk.jobs.some((j) => j.name === a.job), `Alarm ohne Job: ${a.job}`);
    // Dieselbe Rechnung wie im Seed (seedBackupRows) und auf dem Server (backups.evaluate).
    const now = Date.parse("2026-09-30T08:00:00Z");
    const status = {};
    for (const j of bk.jobs) {
      const runs = [];
      [...j.pattern].forEach((ch, i) => {
        if (ch === "-") return;
        const end = now - ((j.pattern.length - 1 - i) * DAY + j.lagMin * 60000);
        runs.push({ started_at: new Date(end - j.minutes * 60000), ended_at: new Date(end), result: ch === "S" ? "success" : ch === "W" ? "warning" : "failed" });
      });
      const s = backups.summarize(runs);
      const v = backups.evaluate({ ...j, monitored: true, missing: false, schedule_enabled: true, last_result: s.lastResult, last_success_at: s.lastSuccessAt,
        warn_streak: s.warnStreak, fail_streak: s.failStreak, max_age_hours: j.maxAgeHours || null, first_seen_at: new Date(now - 40 * DAY) },
      { now: new Date(now), lastResultAt: new Date(now - 10 * 60000) });
      status[j.name] = v.status;
      const alert = bk.alerts.find((a) => a.job === j.name);
      assert.equal(alert ? alert.type : null, v.alert ? v.alert.type : null, `${j.name}: Demo-Alarm passt zur Regel`);
    }
    const veeam = bk.jobs.filter((j) => j.product === "veeam_br").map((j) => status[j.name]).sort();
    assert.deepStrictEqual(veeam, ["ok", "overdue", "warning"]);
    assert.ok(bk.jobs.some((j) => j.product === "wsb" && status[j.name] === "ok"));
  }
});

// Paket P7 auto-vorgaenge: die Demo zeigt die Dreistufe — je ein Check „immer“ und „nie“, sonst Kundenvorgabe.
test("Demo-Checks: einer mit Ticket „immer“, einer mit „nie“, Rest Kundenvorgabe", () => {
  const all = Object.values(rmm.SCENARIOS).flatMap((sc) => sc.checks || []);
  const modes = all.map((ck) => ck.ticketMode || "inherit");
  assert.ok(modes.every((m) => ["inherit", "always", "never"].includes(m)));
  assert.strictEqual(modes.filter((m) => m === "always").length, 1);
  assert.strictEqual(modes.filter((m) => m === "never").length, 1);
  assert.strictEqual(rmm.SCENARIOS["Kanzlei Muster & Partner"].checks.find((ck) => ck.key === "backup").ticketMode, "always");
  const src = fs.readFileSync(path.join(__dirname, "seed-demo-rmm.js"), "utf8");
  assert.match(src, /ticket_mode: ck\.ticketMode \|\| "inherit"/);
  assert.doesNotMatch(src, /create_ticket/);
});

// Paket D1 gesundheitsscore: Musterbau mit einem kritischen Gerät (altes kritisches Update + offener
// Fund) und einem gesunden; der Verlauf fällt beim kritischen unter 60, das gesunde bleibt „gut“.
test("Gesundheitsscore-Demo: kritisches und gesundes Gerät mit Agent, Verlauf passt zur Stufe", async () => {
  const hs = require("./lib/health-score");
  for (const [name, h] of Object.entries(rmm.HEALTH)) {
    const withAgent = new Set(Object.keys(rmm.AGENT_STAMPS[name] || {}));
    assert.ok(withAgent.has(h.critical.host) && withAgent.has(h.good), `${name}: Geräte ohne Agent`);
    assert.ok(rmm.AV[name] && rmm.AV[name].devices[h.critical.host], "der Fund braucht die Virenschutz-Demo am Gerät");
    assert.ok(h.critical.patch.days > 30, "Update steht länger als 30 Tage aus");
    for (const host of Object.keys(h.history)) assert.ok(withAgent.has(host), `${host}: ohne Agent`);
    const crit = rmm.healthCurve(h.critical.host, h.history[h.critical.host]);
    const good = rmm.healthCurve(h.good, h.history[h.good]);
    assert.equal(crit.length, 30);
    assert.ok(crit[0].score >= 60 && crit[29].score < 60, "fällt im Verlauf unter 60");
    assert.ok(good.every((p) => hs.levelOf(p.score).key === "gut"), "bleibt gut");
    const sc = rmm.SCENARIOS[name];
    assert.ok(!sc.alerts.some((a) => a.device === h.good && ["open", "acknowledged"].includes(a.status)), "gesundes Gerät ohne offenen Alarm");
  }
  // Der Trockenlauf zählt Verlauf je Gerät und Kunde (30 Tage).
  const { total } = await rmm.dryRunCounts(seed.DEMO_CUSTOMERS);
  assert.equal(total.rmm_health_customer_daily, 30 * Object.keys(rmm.HEALTH).length);
  assert.equal(total.rmm_health_daily % 30, 0);
});

test("Grundschutz-Demo: Vorlage an der Kundenrichtlinie, AnyDesk auf einem Gerät, eines ohne BitLocker", async () => {
  const compliance = require("./lib/compliance");
  for (const [name, g] of Object.entries(rmm.GRUNDSCHUTZ)) {
    const withAgent = new Set(Object.keys(rmm.AGENT_STAMPS[name] || {}));
    assert.ok(withAgent.has(g.forbidden.host), `${name}: ${g.forbidden.host} ohne Agent`);
    assert.ok(withAgent.has(g.noBitlocker), `${name}: ${g.noBitlocker} ohne Agent`);
    assert.notEqual(g.forbidden.host, g.noBitlocker, "zwei verschiedene Geräte");
    const tpl = compliance.TEMPLATES[g.template];
    assert.equal(compliance.validateRules(tpl.rules).error, undefined);
    assert.ok(g.forbidden.software.some(([n]) => tpl.rules.forbidden_software.config.patterns.some((p) => compliance.matchPattern(p, n))), "die Demo-Software ist wirklich verboten");
    assert.ok(rmm.SCENARIOS[name].policies.some((p) => p.scope === "customer"), "die Vorgaben hängen an der Kundenrichtlinie");
  }
  const { total } = await rmm.dryRunCounts(seed.DEMO_CUSTOMERS);
  assert.equal(total.rmm_policy_rules, Object.keys(compliance.TEMPLATES.grundschutz.rules).length * Object.keys(rmm.GRUNDSCHUTZ).length);
});

// Paket H4: Köderdateien an der Demo-Kundenrichtlinie (nur melden) — gültig wie im Editor, schonend gesetzt
// (vorhandene Werte gewinnen, nur solange noch nichts zu Köderdateien dasteht); Treffer werden nie erfunden.
test("Köderdateien-Demo: gültige Einstellung, schonend gesetzt, keine erfundenen Treffer", async () => {
  const policies = require("./rmm/policies");
  for (const [name, g] of Object.entries(rmm.GRUNDSCHUTZ)) {
    if (!g.canary) continue;
    assert.equal(policies.validateLayer(g.canary).error, undefined, name);
    assert.equal(g.canary.canaryAction, "alert", "die Demo isoliert nie");
    const calls = [];
    const n = await rmm.ensureCanaryDemo({ query: async (sql, params) => { calls.push({ sql, params }); return { rowCount: 1 }; } }, { name }, 42);
    assert.equal(n, 1);
    assert.match(calls[0].sql, /SET settings = \$2::jsonb \|\| settings/);
    assert.match(calls[0].sql, /NOT \(settings \? 'canaryEnabled'\)/);
    assert.match(calls[0].sql, /scope = 'customer' AND customer_id = \$1/);
    assert.deepEqual(calls[0].params, [42, JSON.stringify(g.canary)]);
  }
  assert.equal(await rmm.ensureCanaryDemo({ query: async () => { throw new Error("nie gerufen"); } }, { name: "Unbekannt GmbH" }, 1), 0);
  assert.match(rmm.EXCLUDED_TABLES.rmm_canary_hits, /nie|erfunden/);
});

// Paket G1 wartungsfenster: Musterbau bekommt eine wöchentliche Wartungsserie für den Server-Standort ("Patches
// bevorzugt") und ein Gerät mit laufendem Ad-hoc-Fenster. Die Serie besteht die Prüfung der App.
test("Wartung-Demo: Serie für den Server-Standort mit Patches bevorzugt, laufendes Ad-hoc-Fenster an einem Gerät mit Agent", () => {
  const series = require("./lib/maintenance-series");
  const maintenance = require("./lib/maintenance");
  const sc = rmm.MAINTENANCE_DELTA["Musterbau GmbH"];
  assert.ok(sc, "Szenario Musterbau");
  const musterbau = seed.DEMO_CUSTOMERS.find((c) => c.name === "Musterbau GmbH");
  const withAgent = new Set(Object.keys(rmm.AGENT_STAMPS["Musterbau GmbH"] || {}));
  const ulm = sc.series.find((s) => s.location === "Zentrale Ulm");
  assert.ok(ulm, "Serie für Zentrale Ulm");
  assert.ok(musterbau.locations.some((l) => l.name === "Zentrale Ulm"), "Standort gibt es in der Demo");
  assert.equal(ulm.preferPatching, true);
  assert.deepEqual(ulm.recurrence.weekdays, [7]);
  assert.equal(ulm.recurrence.start_time, "02:00");
  assert.equal(ulm.recurrence.duration_min, 180);
  // Die gespeicherte Form besteht die Prüfung der App.
  assert.equal(series.validateRecurrence(ulm.recurrence, { now: new Date() }).error, undefined);
  // Server dort: SRV-DC01, SRV-FILE01, HV-01 stehen in Zentrale Ulm und haben einen Agenten.
  for (const host of ["SRV-DC01", "SRV-FILE01", "HV-01"]) {
    assert.ok(withAgent.has(host), `${host} hat einen Agenten`);
    assert.equal(musterbau.devices.find((d) => d.name === host).ort, "Zentrale Ulm");
  }
  for (const a of sc.adhoc) {
    assert.ok(withAgent.has(a.device), `${a.device} hat einen Agenten`);
    assert.ok(a.startMin < 0 && a.startMin + a.hours * 60 > 0, "das Fenster läuft zum Zeitpunkt des Seeds");
    assert.ok(a.hours * 3600000 <= maintenance.MAX_DAYS * 86400000);
  }
});

test("Wartung-Demo, Trockenlauf: Serienzeile, drei vergangene und die kommenden Termine, ein laufendes Ad-hoc-Fenster — Zahlen kommen aus demselben Code", async () => {
  const musterbau = seed.DEMO_CUSTOMERS.find((c) => c.name === "Musterbau GmbH");
  const now = Date.parse("2026-10-02T08:00:00Z"); // Freitag 10:00 Uhr Berliner Zeit
  const counts = {};
  await rmm.seedRmmForCustomer(null, musterbau, 1, { now, counts });
  const sc = rmm.SCENARIOS["Musterbau GmbH"];
  // vorhandene Fenster der Szenarien + Serienzeile + 3 vergangene Sonntage + der kommende (4.10.) + 1 Ad-hoc
  assert.equal(counts.rmm_maintenance, sc.maintenance.length + 1 + 3 + 1 + 1);
  // Gegenprobe: ohne die neue Demo wären es nur die Szenario-Fenster.
  const other = seed.DEMO_CUSTOMERS.find((c) => c.name === "Kanzlei Muster & Partner");
  const c2 = {};
  await rmm.seedRmmForCustomer(null, other, 2, { now, counts: c2 });
  assert.equal(c2.rmm_maintenance, rmm.SCENARIOS["Kanzlei Muster & Partner"].maintenance.length);
});

test("Wartung-Demo: die Stufe im Seed ist eingebaut, hat eine eigene Marke und ist idempotent formuliert", () => {
  const src = fs.readFileSync(path.join(__dirname, "seed-demo.js"), "utf8");
  assert.match(src, /const MAINT_MARKER = "rmm_demo_maintenance"/);
  assert.match(src, /await runMaintenance\(pool\);/);
  assert.match(src, /seedMaintenanceForCustomer\(client, c, customerId/);
});

test("Geräte-Ereignisse der Demo (P2 timeline): je Gerät 10–20 über 60 Tage, Neustarts, 3 Programme, ein RAM-Ausbau je Kunde", async () => {
  const now = Date.parse("2026-10-02T10:00:00Z");
  const ev = require("./lib/device-events");
  for (const host of ["PC-WEBER", "SRV-DC01", "NB-CHEF", "PC-BUERO-01"]) {
    const list = rmm.timelineEvents(host, { now, version: "2.7.0" });
    assert.ok(list.length >= 10 && list.length <= 20, `${host}: ${list.length}`);
    assert.ok(list.every((e) => ev.KINDS.includes(e.kind) && e.summary && e.summary.length <= 200), host);
    assert.ok(list.every((e) => e.minAgo > 0 && e.minAgo <= 60 * 24 * 60), `${host}: innerhalb von 60 Tagen`);
    const kinds = list.map((e) => e.kind);
    assert.ok(kinds.filter((k) => k === "device.rebooted").length >= 6, `${host}: Neustarts`);
    assert.deepEqual(kinds.filter((k) => k.startsWith("software.")).sort(), ["software.installed", "software.removed", "software.updated"]);
    const hwEv = list.filter((e) => e.kind === "hardware.changed");
    assert.equal(hwEv.length, 1, `${host}: genau ein Hardware-Ereignis`);
    assert.match(hwEv[0].summary, /Arbeitsspeicher [0-9]+ GB → [0-9]+ GB/);
    assert.ok(hwEv[0].minAgo <= 10 * 24 * 60, "jung genug für das Zeitfenster „Alle“");
    assert.deepEqual(rmm.timelineEvents(host, { now }), rmm.timelineEvents(host, { now }), "deterministisch");
  }
  assert.ok(rmm.timelineEvents("PC-WEBER", { now, ram: true }).some((e) => e.kind === "hardware.changed" && /8 GB → 16 GB/.test(e.summary)));
  // Bündelgruppe: 13 Programm-Ereignisse in derselben Minute (die Oberfläche bündelt ab mehr als 10).
  const bundle = rmm.timelineEvents("PC-WEBER", { now, bundle: true }).filter((e) => e.tag === "bundle");
  assert.equal(bundle.length, rmm.TIMELINE_BUNDLE_SIZE);
  assert.ok(bundle.every((e) => e.kind === "software.updated" && e.minAgo === bundle[0].minAgo));
  assert.ok(!rmm.timelineEvents("PC-X", { now, version: "2.6.0" }).some((e) => e.kind === "agent.updated"), "veralteter Agent: keine Aktualisierung");
  // Trockenlauf: jeder Demo-Kunde bekommt Geräte-Ereignisse.
  for (const c of seed.DEMO_CUSTOMERS) {
    const counts = {};
    await rmm.seedRmmForCustomer(null, c, 1, { counts, now });
    assert.ok(counts.rmm_device_events >= 10, `${c.name}: ${counts.rmm_device_events}`);
  }
});

// Paket H2 signierte Befehle: Musterbau steht auf „warnen“, zwei frühere Ad-hoc-Befehle sind „unsigniert“ — keine
// Schlüssel, keine Vertrauensliste (WebAuthn braucht einen echten Authenticator).
test("Signatur-Demo: Musterbau auf „warnen“, zwei unsignierte Ad-hoc-Befehle an Geräten mit Agent, keine Schlüssel", async () => {
  const commandState = require("./rmm/command-state");
  const policies = require("./rmm/policies");
  const sc = rmm.SIGNATUR["Musterbau GmbH"];
  assert.ok(sc);
  assert.equal(sc.mode, "warn");
  assert.equal(policies.validateLayer({ signedCommands: sc.mode }).error, undefined);
  const withAgent = new Set(Object.keys(rmm.AGENT_STAMPS["Musterbau GmbH"] || {}));
  for (const cm of sc.commands) {
    assert.ok(withAgent.has(cm.host), `${cm.host} hat einen Agenten`);
    assert.equal(commandState.validateParams(cm.type, cm.params), null);
    assert.equal(commandState.COMMAND_TYPES[cm.type].signed, true, "nur signaturpflichtige Typen");
  }
  assert.ok(rmm.EXCLUDED_TABLES.rmm_signing_keys && rmm.EXCLUDED_TABLES.rmm_trustlist, "keine Schlüssel, keine Vertrauensliste");
  const musterbau = seed.DEMO_CUSTOMERS.find((c) => c.name === "Musterbau GmbH");
  const now = Date.parse("2026-10-02T08:00:00Z");
  const withDemo = {};
  await rmm.seedRmmForCustomer(null, musterbau, 1, { now, counts: withDemo });
  const saved = rmm.SIGNATUR["Musterbau GmbH"];
  delete rmm.SIGNATUR["Musterbau GmbH"];
  const without = {};
  try { await rmm.seedRmmForCustomer(null, musterbau, 1, { now, counts: without }); } finally { rmm.SIGNATUR["Musterbau GmbH"] = saved; }
  assert.equal(withDemo.rmm_commands - without.rmm_commands, sc.commands.length, "Trockenlauf zählt die Signatur-Befehle mit");
  const src = fs.readFileSync(path.join(__dirname, "seed-demo.js"), "utf8");
  assert.match(src, /const SIGNATUR_MARKER = "rmm_demo_signatur"/);
  assert.match(src, /await runSignatur\(pool\);/);
  assert.match(src, /seedSignaturForCustomer\(client, c, customerId/);
});

test("Inventar-Tiefe (Agent 2.9): Demo-Hardware besteht die Prüfung, je Kunde ohne TPM/mit schwachem Akku, Stufe in seed-demo.js", async () => {
  const hw = require("./lib/hardware-inventory");
  const now = Date.parse("2026-10-05T08:00:00Z");
  for (const c of seed.DEMO_CUSTOMERS) {
    for (const host of Object.keys(rmm.AGENT_STAMPS[c.name] || {})) {
      const server = /^(SRV|HV)-/.test(host);
      const notebook = host.startsWith("NB-");
      for (const index of [0, 1, 2]) {
        const raw = rmm.demoHardware(host, { now, customer: c.name, index, server, notebook });
        const n = hw.normalizeHardware(raw, { now });
        assert.ok(n, `${c.name}/${host}: abgelehnt`);
        assert.deepEqual(n.cpu, raw.cpu, `${host}: unverändert durch die Prüfung`);
        assert.ok(!/emha/i.test(JSON.stringify(raw)), "keine Marke");
      }
    }
  }
  const old = rmm.demoHardware("PC-X", { now, customer: "Musterbau GmbH", index: 1 });
  assert.equal(old.tpm.present, false);
  assert.equal(old.secureBoot, false);
  assert.equal(rmm.demoHardware("NB-X", { now, customer: "Musterbau GmbH", index: 1, notebook: true }).battery.healthPercent, 53);
  const musterbau = seed.DEMO_CUSTOMERS.find((c) => c.name === "Musterbau GmbH");
  const counts = {};
  await rmm.seedRmmForCustomer(null, musterbau, 1, { now, counts });
  const agents = Object.keys(rmm.AGENT_STAMPS["Musterbau GmbH"]).length;
  const outdated = (rmm.SCENARIOS["Musterbau GmbH"].outdatedAgents || []).length;
  assert.ok(counts.rmm_device_hardware > 0 && counts.rmm_device_hardware <= agents - outdated, "veraltete Agenten (2.6) ohne Block");
  const src = fs.readFileSync(path.join(__dirname, "seed-demo.js"), "utf8");
  assert.match(src, /const HARDWARE_MARKER = "rmm_demo_hardware"/);
  assert.match(src, /await runHardware\(pool\);/);
  assert.match(src, /seedHardwareForCustomer\(client, c, customerId/);
});

// Nachzug rp, Befund F4: erfundene Daten nur an Demo-Agenten (MachineGuid aus demoGuid); die Bereinigung erkennt Demo-
// Hardware an „DEMO-…“-Seriennummern — die trägt jede Fassung von demoHardware, ein echter Agent nie. Gegen echte Zeilen
// prüft demo-customers-db.test.js.
test("Befund F4: Demo-Agenten an der MachineGuid, Demo-Hardware an DEMO-Seriennummern, jede Nachzug-Stufe nur mit Demo-Agenten", async () => {
  const now = Date.parse("2026-10-05T08:00:00Z");
  const c = { name: "Musterbau GmbH" };
  assert.equal(rmm.isDemoAgent(c, { hostname: "PC-WEBER", machine_guid: rmm.demoGuid("Musterbau GmbH/PC-WEBER/mg") }), true);
  assert.equal(rmm.isDemoAgent(c, { hostname: "PC-WEBER", machine_guid: "{4d3c2b1a-0000-4000-8000-123456789abc}" }), false);
  assert.equal(rmm.isDemoAgent(c, { hostname: "PC-WEBER", machine_guid: "" }), false);
  assert.equal(rmm.isDemoAgent(c, { hostname: "", machine_guid: rmm.demoGuid("Musterbau GmbH//mg") }), false);
  // Jede Fassung (Server, Notebook, alter Arbeitsplatz, normaler) hat mindestens eine Platte mit DEMO-Seriennummer.
  for (const opts of [{ server: true }, { notebook: true }, { index: 1 }, { index: 0 }, { notebook: true, index: 1 }]) {
    const d = rmm.demoHardware("X-1", { now, customer: c.name, ...opts });
    assert.ok(d.disks.length && d.disks.every((x) => x.serial.startsWith("DEMO-")), JSON.stringify(opts));
  }
  assert.equal(rmm.DEMO_HARDWARE_SQL, `jsonb_path_exists(h.data, '$.disks[*].serial ? (@ starts with "DEMO-")')`);
  // Die Nachzüge laden ihre Agenten nur noch über loadDemoAgents, die Schleifen über alle Agenten prüfen isDemoAgent.
  const src = fs.readFileSync(path.join(__dirname, "seed-demo-rmm.js"), "utf8");
  assert.ok(!/agents\.set\(a\.hostname, a\);\s*$/m.test(src.replace(/if \(isDemoAgent\(c, a\)\) agents\.set\(a\.hostname, a\);/, "")), "ein Nachzug lädt noch alle Agenten");
  for (const fn of ["seedHardwareRows", "seedTimelineRows", "seedHealthRows"]) {
    const body = src.slice(src.indexOf(`async function ${fn}(`), src.indexOf("\n}\n", src.indexOf(`async function ${fn}(`)));
    assert.match(body, /isDemoAgent\(c, a\)/, `${fn} prüft nicht auf Demo-Agenten`);
  }
  const loaders = src.match(/await loadDemoAgents\(db, c, customerId\)/g) || [];
  assert.equal(loaders.length, 9);
  // Erst-Seed unverändert: alle selbst angelegten Agenten sind Demo-Agenten.
  const musterbau = seed.DEMO_CUSTOMERS.find((x) => x.name === "Musterbau GmbH");
  const counts = {};
  await rmm.seedRmmForCustomer(null, musterbau, 1, { now, counts });
  const outdated = (rmm.SCENARIOS["Musterbau GmbH"].outdatedAgents || []).length;
  assert.equal(counts.rmm_device_hardware, Object.keys(rmm.AGENT_STAMPS["Musterbau GmbH"]).length - outdated);
  // seed-demo.js: Bereinigung nach der Stufe Inventar-Tiefe, im Trockenlauf beschrieben, Berichtsverlauf nur an Demo-Agenten.
  const main = fs.readFileSync(path.join(__dirname, "seed-demo.js"), "utf8");
  assert.match(main, /await runHardware\(pool\);\s+await runNachzugBereinigung\(pool\);/);
  assert.match(main, /seedReportHistoryForCustomer\(client, own\.rows\[0\]\.id, \{ customer: MUSTERBAU \}\)/);
  const dry = await seed.bereinigungDryRunReport();
  assert.match(dry, /Demo-Hardware \(Platten-Seriennummer „DEMO-…“\)/);
});
