// Fehlalarm-Schutz „Wir sind es" (Tiefen-Audit A8, P0-2) und Uhrzeit-Robustheit (P1-5) als
// Zeitreihen ohne Datenbank: Serverausfall 2 h, Eingangslücke im Betrieb, Stromausfall beim Kunden
// mit 200 Geräten, Feierabend der Arbeitsplätze, Uhr ±3 h. Die Ende-zu-Ende-Fassung gegen eine
// Wegwerf-Datenbank steht in resilienz-db.test.js.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const guard = require("./lib/intake-guard");
const checks = require("./checks");
const clockSkew = require("./lib/clock-skew");

const MIN = 60000;
const T0 = new Date("2026-09-26T08:00:00Z").getTime();
const at = (m) => new Date(T0 + m * MIN);

// Ein Gerät im Schnappschuss-Format von rmm-monitor.loadSnapshots.
let seq = 0;
function dev({ customer = 1, location = 1, role = "windows-server", seen, status = "active" }) {
  seq++;
  const s = seen instanceof Date ? seen : at(seen);
  return { id: seq, name: `DEV-${seq}`, customer_id: customer, location_id: location, role,
    agent: { id: seq, status, service_mode: true, last_heartbeat_at: s, last_seen_at: s } };
}
const offlineCheck = { type: "agent_offline_minutes", params: { greaterThan: 15 }, failure_threshold: 1 };
const offlineVerdict = (d, state, now) =>
  checks.verdict(offlineCheck, { agent: d.agent, now, offlineGuard: guard.guardFor(state, d, { now }) });

// Flotte: 3 Kunden mit je 4 Servern und 6 Arbeitsplätzen, alle zuletzt zur Minute m gesehen.
function fleet(m) {
  const out = [];
  for (let c = 1; c <= 3; c++) {
    for (let i = 0; i < 4; i++) out.push(dev({ customer: c, location: c * 10, seen: m }));
    for (let i = 0; i < 6; i++) out.push(dev({ customer: c, location: c * 10, role: "windows-workstation", seen: m }));
  }
  return out;
}
const touch = (devices, m) => devices.forEach((d) => { d.agent.last_heartbeat_at = at(m); d.agent.last_seen_at = at(m); });

test("Serverausfall 2 h: kein Offline-Alarm beim Wiederanlauf, erst nach Schwelle ab dem Start", () => {
  // Der VPS war von 08:00 bis 10:00 weg; der Prozess startet um 10:00.
  const start = 120;
  const state = guard.createState(at(start));
  guard.noteStartup(state, at(0));
  const devices = fleet(0);
  // Ein Server war schon VOR dem Ausfall tot (seit 07:30) — er soll alarmieren, aber erst
  // 15 min nach dem Wiederanlauf, nicht sofort mit „150 min offline".
  const dead = dev({ customer: 1, location: 10, seen: -30 });
  devices.push(dead);

  // 10:01 erster Check-Lauf: die Hälfte hat sich schon gemeldet.
  devices.slice(0, 18).forEach((d) => touch([d], start + 1));
  let events = guard.assess(state, devices, { now: at(start + 1) });
  assert.deepEqual(events.map((e) => e.type), ["startup-gap"]);
  assert.equal(state.lastOutage.kind, "start");
  for (const d of devices) {
    const v = offlineVerdict(d, state, at(start + 1));
    assert.equal(v.failed, false, `${d.name} darf beim Wiederanlauf nicht offline sein`);
  }
  assert.equal(offlineVerdict(devices[25], state, at(start + 1)).held, "grace");

  // 10:02 alle (außer dem toten) sind zurück, Schonfrist läuft noch.
  touch(devices.filter((d) => d !== dead), start + 2);
  guard.assess(state, devices, { now: at(start + 2) });
  assert.equal(offlineVerdict(dead, state, at(start + 2)).held, "grace");

  // 10:10: Schonfrist vorbei, aber die Offline-Zeit zählt ab 10:00 → 10 min, noch kein Alarm.
  touch(devices.filter((d) => d !== dead), start + 10);
  guard.assess(state, devices, { now: at(start + 10) });
  const mid = offlineVerdict(dead, state, at(start + 10));
  assert.equal(mid.failed, false);
  assert.equal(mid.held, "grace");
  // 10:16: jetzt ist er wirklich 16 min lang nicht gekommen, obwohl wir zuhören → Alarm.
  touch(devices.filter((d) => d !== dead), start + 16);
  guard.assess(state, devices, { now: at(start + 16) });
  const late = offlineVerdict(dead, state, at(start + 16));
  assert.equal(late.failed, true);
  assert.equal(late.held, undefined);
});

test("kurzer Neustart (Deploy): keine Schonfrist, Offline-Zeiten laufen weiter", () => {
  const state = guard.createState(at(60));
  guard.noteStartup(state, new Date(T0 + 60 * MIN - 20000));   // letztes Lebenszeichen 20 s vor dem Start
  const devices = fleet(60);
  const dead = dev({ seen: 30 });
  devices.push(dead);
  const events = guard.assess(state, devices, { now: at(61) });
  assert.deepEqual(events, []);
  assert.equal(state.listeningSince, null);
  assert.equal(offlineVerdict(dead, state, at(61)).failed, true, "31 min offline bleibt 31 min offline");
});

test("Wiederanlauf ohne noteStartup: der erste Lauf rechnet die Lücke aus den noch nicht Gemeldeten", () => {
  const state = guard.createState(at(120));
  const devices = fleet(0);
  touch(devices.slice(0, 20), 121);
  const events = guard.assess(state, devices, { now: at(121) });
  assert.deepEqual(events.map((e) => e.type), ["startup-gap"]);
});

test("Eingangslücke im Betrieb (Zertifikat abgelaufen): EIN Ereignis, keine Offline-Alarme, danach neu zählen", () => {
  const state = guard.createState(at(-600));
  const devices = fleet(0);
  guard.assess(state, devices, { now: at(0.5) });
  assert.equal(state.gap, null);
  // Seit 08:00 kommt nichts mehr an — bei allen gleichzeitig.
  let events = guard.assess(state, devices, { now: at(4) });
  assert.deepEqual(events.map((e) => e.type), ["gap-start"]);
  assert.equal(events[0].gap.kind, "total");
  assert.equal(events[0].gap.customers, 3);
  // 30 min später: immer noch still, kein zweites Ereignis, alle Offline-Urteile angehalten.
  events = guard.assess(state, devices, { now: at(30) });
  assert.deepEqual(events, []);
  for (const d of devices) assert.equal(offlineVerdict(d, state, at(30)).held, "gap");
  // 08:40 Zertifikat erneuert, alle melden sich wieder.
  touch(devices, 40);
  events = guard.assess(state, devices, { now: at(40.5) });
  assert.deepEqual(events.map((e) => e.type), ["gap-end"]);
  assert.equal(state.listeningSince.getTime(), at(40.5).getTime());
  assert.deepEqual(state.lastOutage.kind, "total");
});

test("teilweise Eingangslücke: viele Server bei mehreren Kunden gleichzeitig still", () => {
  const state = guard.createState(at(-600));
  const devices = [];
  for (let c = 1; c <= 4; c++) for (let i = 0; i < 4; i++) devices.push(dev({ customer: c, location: c, seen: 0 }));
  touch(devices, 10);
  guard.assess(state, devices, { now: at(10.5) });
  // Je zwei Server bei drei Kunden kommen nicht mehr durch (6 von 16 = 37 %), der Rest schon.
  const silent = [0, 1, 4, 5, 8, 9].map((i) => devices[i]);
  touch(devices.filter((d) => !silent.includes(d)), 20);
  const events = guard.assess(state, devices, { now: at(20) });
  assert.deepEqual(events.map((e) => e.type), ["gap-start"]);
  assert.equal(events[0].gap.kind, "partial");
  assert.equal(events[0].gap.silent, 6);
});

test("zwei Server bei zwei Kunden fallen zufällig gleichzeitig aus: KEINE Eingangslücke", () => {
  const state = guard.createState(at(-600));
  const devices = [];
  for (let c = 1; c <= 5; c++) for (let i = 0; i < 4; i++) devices.push(dev({ customer: c, location: c, seen: 0 }));
  touch(devices.filter((d, i) => i !== 0 && i !== 4), 20);
  guard.assess(state, devices, { now: at(20) });
  assert.equal(state.gap, null);
});

test("Stromausfall beim Kunden, 200 Geräte: ein Standort offline, Einzelurteile angehalten, andere Kunden normal", () => {
  const state = guard.createState(at(-600));
  const site = [];
  for (let i = 0; i < 10; i++) site.push(dev({ customer: 7, location: 70, seen: 0 }));
  for (let i = 0; i < 190; i++) site.push(dev({ customer: 7, location: 70, role: "windows-workstation", seen: 0 }));
  const others = fleet(0);
  const lonely = dev({ customer: 2, location: 20, seen: 0 });   // ein echter Einzelausfall woanders
  const devices = [...site, ...others, lonely];
  // 08:00 Strom weg bei Kunde 7. Die anderen melden weiter.
  for (const m of [5, 10, 16]) {
    touch(others, m);
    guard.assess(state, devices, { now: at(m) });
  }
  assert.equal(state.gap, null, "ein Kunde allein ist keine Eingangslücke");
  assert.equal(state.siteOffline.size, 1);
  const info = state.siteOffline.get("7:70");
  assert.equal(info.total, 200);
  assert.equal(info.silent, 200);
  // 16 min nach dem Stromausfall: kein einziger Server-Alarm an Standort 70 …
  for (const d of site) {
    const v = offlineVerdict(d, state, at(16));
    assert.equal(v.failed, false);
    assert.equal(v.held, "site");
    assert.equal(v.siteKey, "7:70");
  }
  // … aber der Einzelausfall bei Kunde 2 alarmiert ganz normal.
  assert.equal(offlineVerdict(lonely, state, at(16)).failed, true);

  // 09:00 Strom wieder da: Arbeitsplätze sind schnell, drei Server brauchen länger.
  const slow = site.slice(0, 3);
  touch(site.filter((d) => !slow.includes(d)), 60);
  touch(others, 60);
  const events = guard.assess(state, devices, { now: at(61) });
  assert.ok(events.some((e) => e.type === "site-back" && e.key === "7:70"));
  assert.equal(state.siteOffline.size, 0);
  // Die langsamen Server bekommen ab jetzt ihre 15 Minuten, statt sofort mit „61 min" zu alarmieren.
  assert.equal(offlineVerdict(slow[0], state, at(62)).failed, false);
  assert.equal(offlineVerdict(slow[0], state, at(70)).held, "grace");
  touch(site.filter((d) => !slow.includes(d)), 77);
  assert.equal(offlineVerdict(slow[0], state, at(77)).failed, true, "wer 16 min nach der Rückkehr noch fehlt, ist wirklich weg");
});

test("Feierabend: Arbeitsplätze gehen über Stunden aus — der Standort bleibt da, ein Serverausfall abends alarmiert einzeln", () => {
  const state = guard.createState(at(-600));
  const servers = [0, 1, 2].map(() => dev({ customer: 3, location: 30, seen: 0 }));
  const ws = Array.from({ length: 40 }, () => dev({ customer: 3, location: 30, role: "windows-workstation", seen: 0 }));
  const devices = [...servers, ...ws];
  // 16:00 bis 18:00: jede 3 Minuten geht ein Arbeitsplatz aus, Server laufen durch.
  for (let m = 0; m <= 120; m += 3) {
    touch(servers, m);
    ws.forEach((d, i) => { if (i * 3 > m) touch([d], m); });
    guard.assess(state, devices, { now: at(m) });
    assert.equal(state.siteOffline.size, 0, `Minute ${m}: Standort darf nicht als offline gelten`);
  }
  // 18:10 ein Server stirbt; die anderen beiden laufen.
  touch(servers.slice(1), 150);
  guard.assess(state, devices, { now: at(150) });
  assert.equal(state.siteOffline.size, 0);
  assert.equal(offlineVerdict(servers[0], state, at(150)).failed, true);
});

test("Uhr des Agenten geht 3 h nach: Frische nach Serverzeit, Checks urteilen weiter, clock_skew schlägt an", () => {
  const now = at(0);
  const metrics = { cpu_percent: 97, collected_at: new Date(T0 - 180 * MIN), received_at: new Date(T0 - 30000), clock_skew_seconds: 10770 };
  const cpu = checks.verdict({ type: "cpu_percent", params: { greaterThan: 90 } }, { metrics, now });
  assert.equal(cpu.unknown, undefined, "vorher: „unbekannt: keine aktuellen Messwerte“");
  assert.equal(cpu.failed, true);
  assert.equal(cpu.sampleAt.getTime(), metrics.received_at.getTime());
  const skew = checks.verdict({ type: "clock_skew", params: { maxSkewMinutes: 5 } }, { metrics, now });
  assert.equal(skew.failed, true);
  assert.equal(skew.value, "geht ca. 3 h nach");
});

test("Uhr des Agenten geht 3 h vor: gemessen am rohen Zeitstempel, obwohl die Datenbank now() nimmt", () => {
  clockSkew.clear();
  const received = T0;
  assert.equal(clockSkew.record(42, new Date(received + 3 * 3600000).toISOString(), received), -10800);
  assert.equal(clockSkew.get(42, received + MIN), -10800);
  assert.equal(clockSkew.get(42, received + 31 * MIN), null, "nach 30 min ohne Messung verfällt der Wert");
  const metrics = { collected_at: new Date(received), received_at: new Date(received), clock_skew_seconds: clockSkew.get(42, received) };
  const v = checks.verdict({ type: "clock_skew", params: { maxSkewMinutes: 5 } }, { metrics, now: new Date(received + MIN) });
  assert.equal(v.failed, true);
  assert.equal(v.value, "geht ca. 3 h vor");
  assert.equal(clockSkew.record(1, "kaputt"), null);
  assert.equal(clockSkew.record(1, 12345), null);
});

test("clock_skew: kleine Abweichung ist in Ordnung, Wert bleibt fest; Vorlagen und Prüfung kennen den Typ", () => {
  const ok = checks.evaluateCheck({ type: "clock_skew", params: { maxSkewMinutes: 5 } }, { metrics: { clock_skew_seconds: 40 } });
  assert.deepEqual(ok, { failed: false, value: "Abweichung unter 5 min" });
  assert.deepEqual(checks.evaluateCheck({ type: "clock_skew", params: { maxSkewMinutes: 5 } }, { metrics: {} }), { failed: false, value: "" });
  assert.equal(clockSkew.describe(30), "synchron");
  assert.equal(clockSkew.describe(-420), "geht 7 min vor");
  const base = { name: "Uhr", type: "clock_skew", severity: "warning", failure_threshold: 2 };
  assert.equal(checks.validateCheck({ ...base, params: { maxSkewMinutes: 5 } }), null);
  assert.match(checks.validateCheck({ ...base, params: { maxSkewMinutes: 0 } }), /1 bis 1440/);
  assert.ok(checks.CHECK_TEMPLATES.server.checks.some((c) => c.type === "clock_skew"));
  assert.ok(checks.CHECK_TEMPLATES.workstation.checks.some((c) => c.type === "clock_skew"));
  assert.ok(checks.OVERRIDABLE_PARAMS.includes("maxSkewMinutes"));
  assert.ok(checks.PARAM_FIELDS.maxSkewMinutes);
});

test("status(): Schonfrist, letzte Unterbrechung und stille Standorte für die Oberfläche", () => {
  const state = guard.createState(at(120));
  guard.noteStartup(state, at(0));
  guard.assess(state, fleet(121), { now: at(121) });
  const s = guard.status(state, { now: at(121) });
  assert.equal(s.graceUntil, at(123).toISOString());
  assert.equal(s.lastOutage.from, at(0).toISOString());
  assert.equal(guard.status(state, { now: at(124) }).graceUntil, null);
});
