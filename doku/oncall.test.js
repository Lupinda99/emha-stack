// Bereitschaftsplan (lib/oncall.js): Dienstermittlung mit eingespeister Uhr, Mitternacht, Sommer-/
// Winterzeit, Ausnahmen, niemand im Dienst, Vorschau, Validierung von Plan und Stufen, Fälligkeit.
// Keine echte Uhr: jede Zeit steht als UTC-Zeitpunkt im Test.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const oncall = require("./lib/oncall");

const shift = (o) => ({ person_name: "Anna", email: "anna@firma.test", phone: "+491700000001", weekdays: [1, 2, 3, 4, 5], start_minute: 480, end_minute: 1020, ...o });
const plan = (o = {}) => ({ shifts: [], overrides: [], fallback_name: "", fallback_email: "", fallback_phone: "", ...o });
const names = (p, at) => oncall.onDutyAt(p, new Date(at)).people.map((x) => x.name);

test("Schicht am Tag: Wochentag und Uhrzeit in Berliner Ortszeit", () => {
  const p = plan({ shifts: [shift()] });
  assert.deepEqual(names(p, "2026-12-07T07:00:00Z"), ["Anna"], "Mo 08:00 MEZ — Beginn gehört dazu");
  assert.deepEqual(names(p, "2026-12-07T06:59:00Z"), [], "Mo 07:59");
  assert.deepEqual(names(p, "2026-12-07T16:00:00Z"), [], "Mo 17:00 — Ende gehört nicht dazu");
  assert.deepEqual(names(p, "2026-12-12T10:00:00Z"), [], "Samstag");
});

test("Schicht über Mitternacht: Beginn am Schichttag, Ende am Folgetag", () => {
  // Fr 22:00 – Sa 06:00, nur freitags eingetragen.
  const p = plan({ shifts: [shift({ person_name: "Nacht", weekdays: [5], start_minute: 1320, end_minute: 360 })] });
  assert.deepEqual(names(p, "2026-12-11T21:30:00Z"), ["Nacht"], "Fr 22:30");
  assert.deepEqual(names(p, "2026-12-12T04:59:00Z"), ["Nacht"], "Sa 05:59");
  assert.deepEqual(names(p, "2026-12-12T05:00:00Z"), [], "Sa 06:00");
  assert.deepEqual(names(p, "2026-12-11T04:00:00Z"), [], "Fr 05:00 (Donnerstag ist kein Schichttag)");
  // So 08:00 bis So 08:00 = 24 Stunden.
  const day = plan({ shifts: [shift({ person_name: "Tag", weekdays: [7], start_minute: 480, end_minute: 480 })] });
  assert.deepEqual(names(day, "2026-12-13T23:00:00Z"), ["Tag"], "Mo 00:00 noch im Dienst");
  assert.deepEqual(names(day, "2026-12-14T06:59:00Z"), ["Tag"], "Mo 07:59");
  assert.deepEqual(names(day, "2026-12-14T07:00:00Z"), [], "Mo 08:00");
});

test("Sommer-/Winterzeit: die Schicht bleibt an der Wanduhr, die UTC-Zeit wandert", () => {
  const p = plan({ shifts: [shift({ weekdays: [1, 2, 3, 4, 5, 6, 7] })] }); // täglich 08:00–17:00
  assert.deepEqual(names(p, "2026-03-28T06:30:00Z"), [], "Sa vor der Umstellung: 07:30 MEZ");
  assert.deepEqual(names(p, "2026-03-29T06:30:00Z"), ["Anna"], "So nach der Umstellung: 08:30 MESZ");
  assert.deepEqual(names(p, "2026-10-24T06:30:00Z"), ["Anna"], "Sa vor der Rückstellung: 08:30 MESZ");
  assert.deepEqual(names(p, "2026-10-25T06:30:00Z"), [], "So nach der Rückstellung: 07:30 MEZ");
  // Nachtschicht Sa 22:00 – So 06:00 über die Frühjahrsumstellung (die Nacht ist eine Stunde kürzer).
  const night = plan({ shifts: [shift({ person_name: "Nacht", weekdays: [6], start_minute: 1320, end_minute: 360 })] });
  assert.deepEqual(names(night, "2026-03-29T00:30:00Z"), ["Nacht"], "01:30 MEZ");
  assert.deepEqual(names(night, "2026-03-29T01:30:00Z"), ["Nacht"], "03:30 MESZ");
  assert.deepEqual(names(night, "2026-03-29T04:00:00Z"), [], "06:00 MESZ = 04:00 UTC");
  // Ortszeit-Eingaben: Lücke im Frühjahr landet eine Stunde später, doppelte Stunde im Herbst die erste.
  assert.equal(oncall.berlinLocalToDate("2026-03-29T02:30").toISOString(), "2026-03-29T01:30:00.000Z");
  assert.equal(oncall.berlinLocalToDate("2026-10-25T02:30").toISOString(), "2026-10-25T00:30:00.000Z");
  assert.equal(oncall.berlinLocalToDate("2026-12-24T08:00").toISOString(), "2026-12-24T07:00:00.000Z");
  assert.equal(oncall.berlinLocalToDate("2026-02-30T08:00"), null);
  assert.equal(oncall.dateToBerlinLocal("2026-07-01T06:00:00Z"), "2026-07-01T08:00");
});

test("Ausnahmen: Vertretung einer Person, Vertretung für alle, nur im Zeitraum", () => {
  const p = plan({
    shifts: [shift(), shift({ person_name: "Ben", email: "ben@firma.test" })],
    overrides: [{ person_name: "Carla", email: "carla@firma.test", phone: "", replaces_name: "anna", starts_at: "2026-12-07T00:00:00Z", ends_at: "2026-12-09T00:00:00Z" }],
  });
  assert.deepEqual(names(p, "2026-12-07T10:00:00Z"), ["Carla", "Ben"], "Carla vertritt nur Anna");
  assert.deepEqual(names(p, "2026-12-07T20:00:00Z"), [], "außerhalb von Annas Schicht hat auch die Vertretung keinen Dienst");
  assert.deepEqual(names(p, "2026-12-09T10:00:00Z"), ["Anna", "Ben"], "nach dem Zeitraum wieder normal");
  const all = plan({
    shifts: [shift()],
    overrides: [{ person_name: "Dora", email: "dora@firma.test", replaces_name: "", starts_at: "2026-12-24T00:00:00Z", ends_at: "2026-12-27T00:00:00Z" }],
  });
  assert.deepEqual(names(all, "2026-12-25T02:00:00Z"), ["Dora"], "ohne „vertritt“: nur die Vertretung, rund um die Uhr");
});

test("niemand im Dienst: Rückfall-Empfänger, sonst unbesetzt", () => {
  const p = plan({ shifts: [shift()] });
  const none = oncall.onDutyAt(p, new Date("2026-12-12T10:00:00Z"));
  assert.equal(none.nobody, true);
  assert.deepEqual(none.people, []);
  const fb = plan({ shifts: [shift()], fallback_name: "Zentrale", fallback_email: "zentrale@firma.test" });
  const r = oncall.onDutyAt(fb, new Date("2026-12-12T10:00:00Z"));
  assert.equal(r.fallback, true);
  assert.deepEqual(r.people.map((x) => x.name), ["Zentrale"]);
  // SMS-Stufe: Anna hat keine Nummer → Rückfall mit Nummer; ohne passende Rückfall-Nummer unbesetzt.
  const noPhone = plan({ shifts: [shift({ phone: "" })], fallback_phone: "+491700000009", fallback_name: "Zentrale" });
  assert.deepEqual(oncall.recipientsFor(noPhone, "sms", new Date("2026-12-07T10:00:00Z")).recipients, ["+491700000009"]);
  assert.equal(oncall.recipientsFor(noPhone, "sms", new Date("2026-12-07T10:00:00Z")).fallback, true);
  const noFb = plan({ shifts: [shift({ phone: "" })], fallback_email: "zentrale@firma.test" });
  assert.equal(oncall.recipientsFor(noFb, "sms", new Date("2026-12-07T10:00:00Z")).nobody, true);
  assert.deepEqual(oncall.recipientsFor(noFb, "email", new Date("2026-12-07T10:00:00Z")).recipients, ["anna@firma.test"]);
});

test("Vorschau: Abschnitte gleicher Besetzung, Lücken als unbesetzt", () => {
  const p = plan({ shifts: [shift()] });
  const seg = oncall.preview(p, new Date("2026-12-07T06:00:00Z"), 1); // Mo 07:00 MEZ, ein Tag
  assert.deepEqual(seg.map((s) => [s.from, s.names.join(), s.nobody]), [
    ["2026-12-07T06:00:00.000Z", "", true],
    ["2026-12-07T07:00:00.000Z", "Anna", false],
    ["2026-12-07T16:00:00.000Z", "", true],
  ]);
  assert.equal(seg.at(-1).to, "2026-12-08T06:00:00.000Z");
});

test("Plan prüfen: ablehnend vor dem Speichern", () => {
  const ok = { name: "Technik", shifts: [{ name: "Anna", email: "anna@firma.test", weekdays: [1, 2], start: "22:00", end: "06:00" }] };
  const v = oncall.cleanPlan(ok, { now: new Date("2026-12-04T00:00:00Z") }).value;
  assert.deepEqual(v.shifts[0], { person_name: "Anna", email: "anna@firma.test", phone: "", weekdays: [1, 2], start_minute: 1320, end_minute: 360 });
  const err = (b) => oncall.cleanPlan(b, { now: new Date("2026-12-04T00:00:00Z") }).error;
  assert.match(err({ ...ok, name: " " }), /Name/);
  assert.match(err({ ...ok, shifts: [{ ...ok.shifts[0], start: "25:00" }] }), /HH:MM/);
  assert.match(err({ ...ok, shifts: [{ ...ok.shifts[0], weekdays: [] }] }), /Wochentag/);
  assert.match(err({ ...ok, shifts: [{ ...ok.shifts[0], weekdays: [8] }] }), /Wochentag/);
  assert.match(err({ ...ok, shifts: [{ ...ok.shifts[0], email: "", phone: "" }] }), /E-Mail-Adresse oder Rufnummer/);
  assert.match(err({ ...ok, shifts: [{ ...ok.shifts[0], phone: "0170 123" }] }), /internationalen Format/);
  assert.match(err({ ...ok, fallbackEmail: "x@y" }), /Rückfall-Empfänger: E-Mail/);
  assert.match(err({ name: "Leer" }), /mindestens eine Schicht/);
  // Überschneidungen sind erlaubt.
  assert.equal(err({ ...ok, shifts: [ok.shifts[0], { ...ok.shifts[0], name: "Ben" }] }), undefined);
  const ov = (o) => ({ ...ok, overrides: [{ name: "Carla", email: "c@firma.test", from: "2026-12-24T08:00", to: "2026-12-26T08:00", ...o }] });
  assert.equal(oncall.cleanPlan(ov({}), { now: new Date("2026-12-04T00:00:00Z") }).value.overrides[0].starts_at.toISOString(), "2026-12-24T07:00:00.000Z");
  assert.match(err(ov({ to: "2026-12-24T07:00" })), /Ende muss nach dem Beginn/);
  assert.match(err(ov({ from: "morgen" })), /Zeitraum/);
});

test("Stufen prüfen: leer nicht, Minuten 1–1440, höchstens 5, Kanal und Ziel", () => {
  const fixed = (o) => ({ target: "fixed", channel: "email", recipients: "a@firma.test", ...o });
  assert.deepEqual(oncall.cleanStages(undefined), { value: null }, "ohne Feld bleiben die Stufen unverändert");
  assert.deepEqual(oncall.cleanStages([]).value, []);
  const v = oncall.cleanStages([fixed({ delayMinutes: 99 }), { target: "oncall", channel: "sms", planId: 3, delayMinutes: 15 }]).value;
  assert.equal(v[0].delay_minutes, 0, "Stufe 1 geht immer sofort");
  assert.deepEqual(v[1], { stage_no: 2, delay_minutes: 15, channel: "sms", target: "oncall", recipients: "", plan_id: 3 });
  assert.match(oncall.cleanStages([fixed(), fixed({ delayMinutes: 0 })]).error, /Stufe 2: Wartezeit 1 bis 1440/);
  assert.match(oncall.cleanStages([fixed(), fixed({ delayMinutes: 1441 })]).error, /1 bis 1440/);
  assert.match(oncall.cleanStages([fixed(), fixed({ delayMinutes: 2.5 })]).error, /1 bis 1440/);
  assert.match(oncall.cleanStages(Array.from({ length: 6 }, () => fixed({ delayMinutes: 5 }))).error, /Höchstens 5/);
  assert.match(oncall.cleanStages([{ channel: "email" }]).error, /Stufe 1: Empfänger fehlen/);
  assert.match(oncall.cleanStages([fixed({ recipients: "" })]).error, /Stufe 1: Empfänger fehlen/);
  assert.match(oncall.cleanStages([fixed({ channel: "sms", recipients: "0170" })]).error, /Stufe 1: Ungültige Rufnummer/);
  assert.match(oncall.cleanStages([fixed({ channel: "teams" })]).error, /Kanal/);
  assert.match(oncall.cleanStages([{ target: "oncall", channel: "email" }]).error, /Bereitschaftsplan wählen/);
  assert.match(oncall.cleanStages([{ target: "oncall", channel: "email", planId: 4 }], { planIds: [3] }).error, /nicht gefunden/);
});

test("Fälligkeit der Kette: der Reihe nach, je Stufe einmal, Wiederholung nur nach Fehlschlag", () => {
  const stages = [
    { stage_no: 1, delay_minutes: 0 }, { stage_no: 2, delay_minutes: 15 }, { stage_no: 3, delay_minutes: 30 },
  ];
  const alert = { opened_at: "2026-12-07T10:00:00Z" };
  const at = (min) => new Date(Date.parse(alert.opened_at) + min * 60000);
  assert.equal(oncall.nextDueStage(stages, alert, [], at(0)).stage.stage_no, 1);
  assert.equal(oncall.nextDueStage(stages, alert, [{ stage_no: 1, status: "sent" }], at(14)), null);
  assert.equal(oncall.nextDueStage(stages, alert, [{ stage_no: 1, status: "sent" }], at(15)).stage.stage_no, 2);
  assert.equal(oncall.nextDueStage(stages, alert, [{ stage_no: 1, status: "sent" }, { stage_no: 2, status: "sent" }], at(44)), null, "Stufe 3 erst 30 min nach Stufe 2");
  assert.equal(oncall.nextDueStage(stages, alert, [{ stage_no: 1, status: "sent" }, { stage_no: 2, status: "skipped" }], at(45)).stage.stage_no, 3);
  // Nach einer Pause ist alles überfällig — trotzdem nur die nächste Stufe.
  assert.equal(oncall.nextDueStage(stages, alert, [], at(120)).stage.stage_no, 1);
  const all = [1, 2, 3].map((n) => ({ stage_no: n, status: "sent" }));
  assert.equal(oncall.nextDueStage(stages, alert, all, at(500)), null, "jede Stufe höchstens einmal");
  // „sending“ (Abbruch mitten im Versand) gilt als ausgelöst.
  assert.equal(oncall.nextDueStage(stages, alert, [{ stage_no: 1, status: "sending" }], at(5)), null);
  const retry = oncall.nextDueStage(stages, alert, [{ id: 77, stage_no: 1, status: "failed", attempts: 1 }], at(1));
  assert.deepEqual([retry.stage.stage_no, retry.retry, retry.fireId], [1, true, 77]);
  assert.equal(oncall.nextDueStage(stages, alert, [{ stage_no: 1, status: "failed", attempts: 3 }], at(1)), null, "nach drei Versuchen weiter warten bis Stufe 2");
});

test("Demo-Seed: Plan und Stufen bestehen dieselbe Prüfung wie die Oberfläche", () => {
  const seed = require("./seed-demo");
  const p = oncall.cleanPlan(seed.demoOncallPlan(new Date("2026-12-04T10:00:00Z")), { now: new Date("2026-12-04T10:00:00Z") });
  assert.equal(p.error, undefined);
  assert.equal(p.value.overrides[0].starts_at.toISOString(), "2026-12-06T23:00:00.000Z", "Montag der Folgewoche 00:00 Berlin");
  const plan = p.value;
  assert.deepEqual(names(plan, "2026-12-05T12:00:00Z"), ["J. Albrecht"], "Samstag: Wochenende rund um die Uhr");
  assert.deepEqual(names(plan, "2026-12-04T22:00:00Z"), ["L. Brenner"], "Freitag 23:00: Nacht");
  assert.deepEqual(names(plan, "2026-12-08T10:00:00Z"), ["J. Albrecht"], "Vertretung für T. Kaiser");
  assert.equal(oncall.cleanStages(seed.demoOncallStages(3)).value.length, 2);
});

test("Fälligkeit rechnet ab dem tatsächlichen Versand der vorigen Stufe: nach einer Pause kein Minutentakt (Review M1)", () => {
  const stages = [{ stage_no: 1, delay_minutes: 0 }, { stage_no: 2, delay_minutes: 15 }, { stage_no: 3, delay_minutes: 30 }];
  const alert = { opened_at: "2026-12-07T10:00:00Z" };
  const at = (min) => new Date(Date.parse(alert.opened_at) + min * 60000);
  // Stufe 1 ging erst nach fünf Stunden Pause raus (Wartung, Notaus oder Stufen neu an alter Regel).
  const s1 = { stage_no: 1, status: "sent", updated_at: at(300).toISOString() };
  assert.equal(oncall.nextDueStage(stages, alert, [s1], at(301)), null, "Stufe 2 nicht eine Minute später");
  assert.equal(oncall.nextDueStage(stages, alert, [s1], at(314)), null);
  assert.equal(oncall.nextDueStage(stages, alert, [s1], at(315)).stage.stage_no, 2);
  const s2 = { stage_no: 2, status: "sent", updated_at: at(315).toISOString() };
  assert.equal(oncall.nextDueStage(stages, alert, [s1, s2], at(316)), null);
  assert.equal(oncall.nextDueStage(stages, alert, [s1, s2], at(345)).stage.stage_no, 3);
});
