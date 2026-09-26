// BIA light (E5), Übungen (E6) und Prüfsummen-Stabilität der Freigabe (emergency-tiefe). Reine Logik.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const bia = require("../lib/bia");
const ex = require("../lib/exercises");
const releases = require("../lib/releases");
const { alarmView } = require("../lib/alarm");
const { computeCompleteness } = require("../lib/completeness");

const systems = [
  { id: 1, name: "Firewall", criticality: "hoch", rto_hours: 4, rpo_hours: null, backup_interval_hours: null },
  { id: 2, name: "Fileserver", criticality: "hoch", rto_hours: 24, rpo_hours: 24, backup_interval_hours: 24 },
  { id: 3, name: "Warenwirtschaft", criticality: "mittel", rto_hours: 8, rpo_hours: 4, backup_interval_hours: 24 },
  { id: 4, name: "Drucker", criticality: "niedrig", rto_hours: null, rpo_hours: null, backup_interval_hours: null },
];

test("BIA: RTO > MTPD und Sicherung > RPO-Ziel sind Warnungen, fehlende RTO ein Hinweis", () => {
  const processes = [{ id: 10, name: "Auftragsannahme", mtpd_hours: 8, rto_target_hours: 4, rpo_target_hours: 12 }];
  const links = [{ process_id: 10, system_id: 2 }, { process_id: 10, system_id: 3 }, { process_id: 10, system_id: 4 }];
  const f = bia.biaFindings({ processes, links, systems });
  const codes = f.map((x) => `${x.code}:${x.systemId}`).sort();
  assert.deepEqual(codes, ["backup_over_rpo:2", "backup_over_rpo:3", "rto_missing:4", "rto_over_mtpd:2", "rto_over_target:3"]);
  assert.ok(f.find((x) => x.code === "rto_over_mtpd").text.includes("MTPD 8 h"));
  assert.equal(f.find((x) => x.code === "rto_missing").severity, "info");
  // In sich unstimmiger Prozess.
  const bad = bia.biaFindings({ processes: [{ id: 1, name: "X", mtpd_hours: 4, rto_target_hours: 8 }], links: [], systems: [] });
  assert.equal(bad[0].code, "process_rto_over_mtpd");
  // Unverknüpftes System: Sicherungsintervall gegen die eigene RPO.
  const lone = bia.biaFindings({ processes: [], links: [], systems });
  assert.deepEqual(lone.map((x) => x.systemId), [3]);
});

test("BIA: Vorschlag Wiederanlauf — kürzeste MTPD zuerst, dann Kritikalität, sonst bisherige Reihenfolge", () => {
  const processes = [
    { id: 10, name: "Kasse", mtpd_hours: 2 },
    { id: 11, name: "Buchhaltung", mtpd_hours: 48 },
  ];
  const links = [{ process_id: 11, system_id: 2 }, { process_id: 10, system_id: 3 }];
  const s = bia.suggestRestartOrder({ processes, links, systems });
  assert.deepEqual(s.ids, [3, 2, 1, 4]);
  assert.equal(s.differs, true);
  assert.deepEqual(s.mtpd, { 2: 48, 3: 2 });
  assert.equal(bia.suggestRestartOrder({ processes: [], links: [], systems }).differs, false);
});

test("Übungen: nie / fällig / bald / ok; geplante Übung; je Szenario; offene Maßnahmen", () => {
  const now = Date.UTC(2026, 8, 26, 12);
  assert.equal(ex.exerciseStatus([], [], now).state, "never");
  const planned = ex.exerciseStatus([{ id: 1, planned_on: "2026-10-15", performed_on: null }], [], now);
  assert.equal(planned.state, "never");
  assert.equal(planned.planned, "2026-10-15");
  assert.equal(ex.exerciseStatus([{ id: 1, performed_on: "2025-09-01" }], [], now).state, "due");
  const soon = ex.exerciseStatus([{ id: 1, performed_on: "2025-10-10" }], [], now);
  assert.equal(soon.state, "soon");
  assert.equal(soon.nextDue, "2026-10-10");
  assert.equal(ex.exerciseStatus([{ id: 1, performed_on: "2026-03-01" }], [], now).state, "ok");
  const st = ex.exerciseStatus(
    [
      { id: 1, scenario_id: 5, performed_on: "2025-06-01", measures: "USV tauschen", measures_due: "2026-01-01", measures_done: 0, title: "Strom" },
      { id: 2, scenario_id: null, performed_on: "2026-06-01", measures: "", title: "Tabletop" },
    ],
    [{ id: 5, title: "Stromausfall" }, { id: 6, title: "Ransomware" }],
    now
  );
  assert.equal(st.state, "ok");
  assert.deepEqual(st.perScenario.map((s) => [s.scenarioId, s.state]), [[5, "due"]]);
  assert.deepEqual(st.openMeasures, [{ exerciseId: 1, title: "Strom", due: "2026-01-01", overdue: true }]);
  assert.equal(ex.hasRecentExercise([{ performed_on: "2026-06-01" }], now), true);
  assert.equal(ex.hasRecentExercise([{ performed_on: "2025-06-01" }], now), false);
});

test("Prüfsumme: ein Handbuch ohne neue Angaben behält exakt die bisherige Prüfsumme", () => {
  const customer = { name: "Alt GmbH", address: "Weg 1" };
  const contacts = [{ id: 1, role: "Bereitschaft", name: "A", phone: "0800 1", phone_alt: "", email: "", availability: "24/7", is_primary: true }];
  const sys = [{ id: 1, name: "Server", kind: "Server", criticality: "hoch", location: "", depends_on: "", recovery_steps: "a", rto_hours: 4, rpo_hours: 24, backup_location: "", notes: "", backup_interval_hours: null }];
  const scenarios = [{ kind: "ransomware", title: "R", immediate_steps: "x", dont_do: "", escalation: "" }];
  const meta = { valid_until: "2027-01-01", storage_note: "", custom_intro: "" };
  // So hat contentOf vor emergency-tiefe gerechnet (Felder fest, siehe lib/releases.js).
  const pick = (row, fields) => Object.fromEntries(fields.map((f) => { let v = row[f]; if (f === "is_primary") v = v ? 1 : 0; return [f, v === undefined || v === "" ? null : v]; }));
  const legacy = JSON.stringify({
    customer: { name: customer.name, address: customer.address },
    contacts: contacts.map((c) => pick(c, releases.CONTACT_FIELDS)),
    systems: sys.map((s) => pick(s, releases.SYSTEM_FIELDS)),
    scenarios: scenarios.map((s) => pick(s, releases.SCENARIO_FIELDS)),
    meta: pick(meta, releases.META_FIELDS),
  });
  const legacyHash = crypto.createHash("sha256").update(legacy).digest("hex");
  const now = releases.contentHash({ customer, contacts, systems: sys, scenarios, meta, profile: null, duties: [], alarm: alarmView({ contacts }), processes: [], processLinks: [] });
  assert.equal(now, legacyHash);
  // Sobald etwas Neues erfasst ist, ändert sich die Prüfsumme.
  assert.notEqual(releases.contentHash({ customer, contacts, systems: sys, scenarios, meta, profile: { nis2_class: "wichtig" } }), legacyHash);
  assert.notEqual(releases.contentHash({ customer, contacts, systems: [{ ...sys[0], backup_interval_hours: 24 }], scenarios, meta }), legacyHash);
  const alarm = alarmView({ levels: [{ level: "notfall", criteria: "x", decided_by: "GF", actions: "" }], chain: [{ id: 1, level: "notfall", contact_id: 1, order_index: 0 }], contacts });
  assert.notEqual(releases.contentHash({ customer, contacts, systems: sys, scenarios, meta, alarm }), legacyHash);
});

test("Vollständigkeit: neue Punkte nur mit Daten; BIA-Widerspruch und fehlende Kette zählen", () => {
  const base = { contacts: [], systems: systems.slice(0, 2), scenarios: [], meta: {} };
  assert.equal(computeCompleteness(base).items.some((i) => i.key === "bia_process"), false);
  const contacts = [{ id: 1, name: "A", role: "GF", phone: "1" }];
  const full = computeCompleteness({
    ...base,
    contacts,
    processes: [{ id: 10, name: "P", mtpd_hours: 48 }],
    processLinks: [{ process_id: 10, system_id: 1 }],
    profile: { nis2_class: "nicht_betroffen", dpa_state: "BW" },
    alarm: alarmView({ levels: [{ level: "notfall", criteria: "", decided_by: "", actions: "" }], chain: [{ id: 1, level: "notfall", contact_id: 1, order_index: 0 }], contacts }),
    exercises: [{ performed_on: new Date().toISOString().slice(0, 10) }],
  });
  const ok = (k) => full.items.find((i) => i.key === k).ok;
  assert.equal(ok("bia_process"), true);
  assert.equal(ok("bia_consistent"), true);
  assert.equal(ok("duties_profile"), true);
  assert.equal(ok("alarm_chain"), true);
  assert.equal(ok("exercise_recent"), true);
  const conflict = computeCompleteness({ ...base, processes: [{ id: 10, name: "P", mtpd_hours: 12 }], processLinks: [{ process_id: 10, system_id: 2 }], profile: null, alarm: [], exercises: [] });
  const item = conflict.items.find((i) => i.key === "bia_consistent");
  assert.equal(item.ok, false);
  assert.match(item.label, /1 Widerspruch/);
  assert.equal(conflict.items.find((i) => i.key === "duties_profile").ok, false);
});
