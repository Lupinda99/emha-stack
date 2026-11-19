// Check-Engine mit realistischen Zeitreihen (Tiefe-Runde R2, 2026-09-26): der Check-Lauf kommt
// jede Minute, der Agent misst alle fünf. Die Simulation spielt beides Minute für Minute durch
// und führt den lebenden Alarm so, wie rmm-monitor.js ihn führt (öffnen, wieder öffnen, schließen).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { verdict, snmpVerdict, combineVerdicts, stepCheck, UNKNOWN_RESOLVE_MS } = require("./rmm/checks");

const T0 = new Date("2026-09-26T08:00:00Z").getTime();
const MIN = 60000;
const cpuCheck = { id: 1, type: "cpu_percent", params: { greaterThan: 90 }, failure_threshold: 3 };

// samples: Funktion Minute → CPU-Wert oder null (Gerät aus, keine neue Messung). Gemessen wird
// in Minute 0, 5, 10, … ; der Check-Lauf sieht immer die neueste vorhandene Messung.
// hooks[minute](sim) greift ein (Alarm von Hand auflösen, unterdrücken).
function simulate(check, minutes, samples, hooks = {}) {
  const sim = { prev: null, alive: null, log: [], opened: 0, reopened: 0, resolved: 0 };
  let metrics = null;
  for (let m = 0; m < minutes; m++) {
    const now = new Date(T0 + m * MIN);
    if (m % 5 === 0) {
      const v = samples(m);
      if (v !== null) metrics = { cpu_percent: v, collected_at: now.toISOString() };
    }
    if (hooks[m]) hooks[m](sim, now);
    const v = verdict(check, { metrics, agent: null, now });
    const step = stepCheck(sim.prev, v, { threshold: check.failure_threshold, now, alive: sim.alive });
    sim.prev = step.state;
    if (step.action === "open") { sim.alive = { status: "open" }; sim.opened++; }
    if (step.action === "reopen") { sim.alive = { status: "open" }; sim.reopened++; }
    if (step.action === "resolve" || step.action === "resolve-unknown") { sim.alive = null; sim.resolved++; }
    sim.log.push({ m, action: step.action, changed: step.changed, failures: step.state.failures, value: step.state.value });
  }
  return sim;
}
const actions = (sim) => sim.log.filter((l) => l.action && l.action !== "persist").map((l) => `${l.m}:${l.action}`);

test("einzelne CPU-Spitze: kein Alarm (vorher reichten 3 Minuten mit derselben Messung)", () => {
  const sim = simulate(cpuCheck, 30, (m) => (m === 5 ? 99 : 20));
  assert.equal(sim.opened, 0);
  assert.equal(Math.max(...sim.log.map((l) => l.failures)), 1);
});

test("Dauerlast: Alarm nach drei Messungen (Minute 10), Auflösung mit der ersten guten", () => {
  const sim = simulate(cpuCheck, 40, (m) => (m < 25 ? 97 : 30));
  assert.deepEqual(actions(sim), ["10:open", "25:resolve"]);
});

test("nur bei Zustandsänderung schreiben: zwischen zwei Messungen ändert sich nichts", () => {
  const sim = simulate(cpuCheck, 30, () => 20);
  const writes = sim.log.filter((l) => l.changed).map((l) => l.m);
  assert.deepEqual(writes, [0, 5, 10, 15, 20, 25]);   // je neue Messung (collected_at), nicht je Minute
});

test("Gerät aus: Zustand unbekannt, Alarm bleibt zunächst, schließt nach 24 h ohne Messung", () => {
  // Dauerlast bis Minute 20, dann aus.
  const minutes = 25 * 60 + 30;
  const sim = simulate(cpuCheck, minutes, (m) => (m <= 20 ? 97 : null));
  assert.equal(sim.opened, 1);
  const unknownAt = sim.log.find((l) => l.value.startsWith("unbekannt"));
  assert.ok(unknownAt && unknownAt.m > 20 + 15 - 1 && unknownAt.m <= 20 + 16, `unbekannt ab ${unknownAt?.m}`);
  // Während "unbekannt" zählt nichts weiter hoch.
  assert.ok(sim.log.filter((l) => l.m > unknownAt.m).every((l) => l.failures <= unknownAt.failures));
  const closed = sim.log.find((l) => l.action === "resolve-unknown");
  assert.ok(closed, "Alarm wird automatisch geschlossen");
  assert.equal(closed.m, unknownAt.m + UNKNOWN_RESOLVE_MS / MIN);
  assert.equal(sim.alive, null);
  // Danach kein Dauer-Schreiben: nur der eine Wechsel auf unbekannt und das Schließen.
  assert.equal(sim.log.filter((l) => l.m > unknownAt.m && l.changed).length, 1);
});

test("Gerät über Nacht aus und morgens wieder da: Alarm bleibt stehen, keine Flut aus Schließen/Öffnen", () => {
  const sim = simulate(cpuCheck, 12 * 60, (m) => (m <= 20 || m >= 10 * 60 ? 97 : null));
  assert.deepEqual(actions(sim), ["10:open"]);
});

test("Wiederkehr nach Ausfall mit behobenem Problem: Alarm schließt mit der ersten frischen Messung", () => {
  const sim = simulate(cpuCheck, 3 * 60, (m) => (m <= 20 ? 97 : m >= 120 ? 25 : null));
  assert.deepEqual(actions(sim), ["10:open", "120:resolve"]);
});

test("Wiederkehr nach Ausfall mit weiter bestehendem Problem: nach 24 h geschlossen, dann neu geöffnet", () => {
  const back = 26 * 60;
  const sim = simulate(cpuCheck, back + 20, (m) => (m <= 20 || m >= back ? 97 : null));
  const a = actions(sim);
  assert.equal(a[0], "10:open");
  assert.match(a[1], /resolve-unknown$/);
  // Zähler steht nach dem Schließen auf 0 → wieder drei Messungen bis zum neuen Alarm.
  assert.equal(a[2], `${back + 10}:open`);
});

test("von Hand aufgelöst, Fehler besteht: nächste neue Fehl-Messung öffnet einen neuen Alarm", () => {
  const sim = simulate(cpuCheck, 30, () => 97, { 12: (s) => { s.alive = null; } });
  assert.deepEqual(actions(sim), ["10:open", "15:open"]);
});

test("unterdrückt: bleibt still bis zum Fristende, dann sofort wieder offen", () => {
  const until = new Date(T0 + 22 * MIN);
  const sim = simulate(cpuCheck, 30, () => 97, { 11: (s) => { s.alive = { status: "suppressed", suppressedUntil: until }; } });
  // Minute 22: dieselbe Messung wie in Minute 20, aber die Frist ist um.
  assert.deepEqual(actions(sim), ["10:open", "22:reopen"]);
});

test("unterdrückt, Problem verschwindet: Alarm schließt trotz Unterdrückung", () => {
  const until = new Date(T0 + 60 * MIN);
  const sim = simulate(cpuCheck, 30, (m) => (m < 20 ? 97 : 10), { 11: (s) => { s.alive = { status: "suppressed", suppressedUntil: until }; } });
  assert.deepEqual(actions(sim), ["10:open", "20:resolve"]);
});

test("Offline-Check bleibt zeitbasiert: jeder Lauf zählt", () => {
  const check = { type: "agent_offline_minutes", params: { greaterThan: 10 }, failure_threshold: 3 };
  const agent = { status: "active", service_mode: true, last_heartbeat_at: new Date(T0).toISOString() };
  let prev = null;
  const got = [];
  for (let m = 0; m < 20; m++) {
    const now = new Date(T0 + m * MIN);
    const step = stepCheck(prev, verdict(check, { metrics: null, agent, now }), { threshold: 3, now, alive: null });
    prev = step.state;
    if (step.action) got.push(m);
  }
  assert.equal(got[0], 13);   // > 10 min ab Minute 11, dritter Fehlschlag in Minute 13
});

test("Prüfskript: dasselbe Ergebnis zählt nur einmal", () => {
  const check = { type: "script_check", params: { versionId: 1, intervalMinutes: 15 } };
  const r = { status: "failed", exit_code: 2, output: "kaputt", finished_at: new Date(T0).toISOString() };
  let prev = null;
  for (let m = 0; m < 5; m++) {
    const now = new Date(T0 + m * MIN);
    prev = stepCheck(prev, verdict(check, { scriptResult: r, now }), { threshold: 2, now }).state;
  }
  assert.equal(prev.failures, 1);
  assert.deepEqual(verdict(check, { scriptResult: null, now: new Date(T0) }), { failed: false, value: "", pending: true });
});

test("SNMP: Gerät antwortet nicht → übrige Checks unbekannt statt 'in Ordnung'", () => {
  const now = new Date(T0);
  const ups = { type: "ups_on_battery", params: {} };
  const down = { ok: false, error: "timeout", collected_at: now.toISOString(), data: {} };
  assert.equal(snmpVerdict(ups, down, now).unknown, true);
  const onBattery = { ok: true, collected_at: now.toISOString(), data: { ups: { onBattery: true } } };
  assert.equal(snmpVerdict(ups, onBattery, now).failed, true);
  // snmp_unreachable ohne frisches Ergebnis zählt zeitbasiert (Poller aus).
  const old = { ok: true, collected_at: new Date(T0 - 30 * MIN).toISOString(), data: {} };
  const u = snmpVerdict({ type: "snmp_unreachable", params: {} }, old, now);
  assert.equal(u.failed, true);
  assert.equal(u.sampleAt, null);
  // Ein offener USV-Alarm schließt nicht, nur weil das Gerät gerade nicht antwortet.
  const step = stepCheck({ failures: 3, value: "auf Batterie", sampleAt: new Date(T0 - 5 * MIN) }, snmpVerdict(ups, down, now),
    { threshold: 3, now, alive: { status: "open" } });
  assert.equal(step.action, null);
});

test("zwei SNMP-Ziele am selben Gerät: ein krankes Ziel erreicht die Schwelle, kein Flattern", () => {
  const ups = { type: "ups_on_battery", params: {} };
  let prev = null, alive = null;
  const got = [];
  for (let m = 0; m < 30; m++) {
    const now = new Date(T0 + m * MIN);
    const at = new Date(T0 + Math.floor(m / 5) * 5 * MIN).toISOString();
    const sick = snmpVerdict(ups, { ok: true, collected_at: at, data: { ups: { onBattery: true } } }, now);
    const fine = snmpVerdict(ups, { ok: true, collected_at: at, data: { ups: { onBattery: false } } }, now);
    const step = stepCheck(prev, combineVerdicts([sick, fine]), { threshold: 2, now, alive });
    prev = step.state;
    if (step.action === "open") alive = { status: "open" };
    if (step.action === "resolve") alive = null;
    if (step.action && step.action !== "persist") got.push(`${m}:${step.action}`);
  }
  assert.deepEqual(got, ["5:open"]);
  // Alle unbekannt → unbekannt; ein bekanntes gutes Ziel neben einem unbekannten → in Ordnung.
  const unknown = snmpVerdict(ups, null, new Date(T0));
  assert.equal(combineVerdicts([unknown, unknown]).unknown, true);
  assert.equal(combineVerdicts([unknown, snmpVerdict(ups, { ok: true, collected_at: new Date(T0).toISOString(), data: { ups: { onBattery: false } } }, new Date(T0))]).failed, false);
});

test("Prüfskript bei dauerhaft ausgeschaltetem Gerät: unbekannt nach drei Intervallen, Alarm schließt nach 24 h", () => {
  const check = { type: "script_check", params: { versionId: 1, intervalMinutes: 15 } };
  const r = { status: "failed", exit_code: 2, output: "kaputt", finished_at: new Date(T0).toISOString() };
  let step = stepCheck(null, verdict(check, { scriptResult: r, now: new Date(T0) }), { threshold: 1, now: new Date(T0) });
  assert.equal(step.action, "open");
  let prev = step.state;
  const alive = { status: "open" };
  // Danach verfallen alle Läufe (Gerät aus): kein neues Ergebnis, nur das zuletzt gezählte.
  let unknownAt = null, closedAt = null;
  for (let m = 1; m <= 26 * 60 && !closedAt; m++) {
    const now = new Date(T0 + m * MIN);
    const v = verdict(check, { scriptResult: null, lastSampleAt: prev.sampleAt, now });
    step = stepCheck(prev, v, { threshold: 1, now, alive });
    prev = step.state;
    if (v.unknown && unknownAt === null) unknownAt = m;
    if (step.action === "resolve-unknown") closedAt = m;
  }
  assert.equal(unknownAt, 46);   // > 3 × 15 min
  assert.equal(closedAt, unknownAt + UNKNOWN_RESOLVE_MS / MIN);
  // Frisches Ergebnis ohne gezähltes Vorher: weiter "wartet".
  assert.equal(verdict(check, { scriptResult: null, lastSampleAt: null, now: new Date(T0) }).pending, true);
});

test("Schnappschuss (Agent 2.9): hw/sw für Gruppen, hardware für die Checks — nur wenn ein Block gespeichert ist", () => {
  const { snapshotOf } = require("./rmm/rmm-monitor");
  const base = { id: 1, customer_id: 2, name: "PC", agent_id: 3, agent_status: "active", collected_at: null, os: "Windows 11 Pro" };
  const none = snapshotOf(base);
  assert.deepEqual(none.hw, {});
  assert.equal(none.hardware, null);
  const s = snapshotOf({ ...base, hw_at: "2026-10-05T06:00:00Z", hw_tpm: { present: false, version: "", ready: false }, hw_secure_boot: false,
    hw_battery: { present: true, healthPercent: 53 }, hw_entra: "azureAd", hw_cpu: "Intel(R) Core(TM) i5-6500", hw_office: "16.0.1" });
  assert.deepEqual(s.hw, { tpm: "fehlt", secureBoot: false, entra: "entra", batteryHealth: 53, cpuName: "Intel(R) Core(TM) i5-6500" });
  assert.deepEqual(s.sw, { officeVersion: "16.0.1" });
  assert.equal(s.hardware.collected_at, "2026-10-05T06:00:00Z");
  assert.equal(s.hardware.secureBoot, false);
  // Hardware-Check über den Schnappschuss: zählt je Inventar
  const v = verdict({ type: "tpm_missing", params: {} }, { hardware: s.hardware, now: new Date("2026-10-05T12:00:00Z") });
  assert.equal(v.failed, true);
  const m = snapshotOf({ ...base, collected_at: "2026-10-05T06:00:00Z", bitlocker: "Nicht aktiviert" });
  assert.equal(m.metrics.bitlocker, "Nicht aktiviert");
});
