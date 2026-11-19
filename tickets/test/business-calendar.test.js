const { test } = require("node:test");
const assert = require("node:assert/strict");
const BC = require("@emha/stack-core/business-calendar");
const { computeDueDates, ticketSla, slaState, keepBreaches, calendarModeFor, slaBaseOf } = require("../lib/sla");

const HOUR = 3600 * 1000;
const cal = BC.defaultCalendar(); // Mo–Fr 08:00–17:00, Baden-Württemberg

// Eingaben mit ausdrücklichem Offset (Winter +01:00, Sommer +02:00) — unabhängig von der Rechnung im Code.
const at = (iso) => Date.parse(iso);
// Ausgabe als Berliner Wandzeit über Intl (unabhängige Gegenprobe zur Eigenrechnung der Zeitzone).
const berlin = (ms) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(new Date(ms))
    .replace(",", "");
const add = (start, hours, c = cal) => berlin(BC.addBusinessMs(at(start), hours * HOUR, c));

function calendarWith(input) {
  const r = BC.parseCalendarInput({ ...BC.defaultInput(), ...input });
  assert.equal(r.error, undefined, r.error);
  return BC.compileCalendar(r.value);
}

test("Osterformel: bekannte Ostersonntage", () => {
  const known = { 2024: [2, 31], 2025: [3, 20], 2026: [3, 5], 2027: [2, 28], 2028: [3, 16], 2038: [3, 25] };
  for (const [year, [m, d]] of Object.entries(known)) assert.deepEqual(BC.easterSunday(Number(year)), { m, d }, String(year));
});

test("Feiertage Baden-Württemberg 2026: fest und beweglich", () => {
  const dates = BC.holidayList(2026, "BW").map((h) => h.date);
  assert.deepEqual(dates, [
    "2026-01-01", "2026-01-06", "2026-04-03", "2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-06-04",
    "2026-10-03", "2026-11-01", "2026-12-25", "2026-12-26",
  ]);
  const names = Object.fromEntries(BC.holidayList(2026, "BW").map((h) => [h.date, h.name]));
  assert.equal(names["2026-06-04"], "Fronleichnam");
  assert.equal(names["2026-04-06"], "Ostermontag");
});

test("Feiertage: regionale Unterschiede der 16 Länder", () => {
  assert.equal(Object.keys(BC.STATES).length, 16);
  const has = (state, date) => BC.holidaysOf(2026, state).has(date);
  assert.ok(has("BE", "2026-03-08") && has("MV", "2026-03-08") && !has("BW", "2026-03-08")); // Frauentag
  assert.ok(has("BB", "2026-04-05") && has("BB", "2026-05-24") && !has("BE", "2026-04-05")); // Oster-/Pfingstsonntag
  assert.ok(has("TH", "2026-09-20") && !has("SN", "2026-09-20")); // Weltkindertag
  assert.ok(has("SL", "2026-08-15") && !has("BY", "2026-08-15")); // Mariä Himmelfahrt nur Saarland landesweit
  assert.ok(has("SN", "2026-11-18") && !has("BW", "2026-11-18")); // Buß- und Bettag
  assert.ok(has("HH", "2026-10-31") && has("NI", "2026-10-31") && !has("BY", "2026-10-31") && !has("BE", "2026-10-31")); // Reformationstag
  assert.ok(has("NW", "2026-11-01") && has("RP", "2026-11-01") && !has("HH", "2026-11-01")); // Allerheiligen
  assert.ok(has("HE", "2026-06-04") && !has("SH", "2026-06-04")); // Fronleichnam
  assert.ok(has("BY", "2026-01-06") && has("ST", "2026-01-06") && !has("NW", "2026-01-06")); // Heilige Drei Könige
  // Bundesweit in allen Ländern: Neujahr, Karfreitag, Ostermontag, 1. Mai, Himmelfahrt, Pfingstmontag, 3.10., Weihnachten
  for (const state of Object.keys(BC.STATES)) {
    for (const date of ["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-10-03", "2026-12-25", "2026-12-26"]) {
      assert.ok(has(state, date), `${state} ${date}`);
    }
  }
});

test("Buß- und Bettag: Mittwoch vor dem 23. November (auch wenn der 23. ein Mittwoch ist)", () => {
  const bub = (y) => BC.holidayList(y, "SN").find((h) => h.name === "Buß- und Bettag").date;
  assert.equal(bub(2026), "2026-11-18");
  assert.equal(bub(2022), "2022-11-16"); // 23.11.2022 war ein Mittwoch
  assert.equal(bub(2025), "2025-11-19");
});

test("Zeitzone: Umstellung Sommer-/Winterzeit 2026 (29.03. und 25.10.)", () => {
  assert.equal(BC.offsetAt(at("2026-03-29T00:59:59Z")), HOUR);
  assert.equal(BC.offsetAt(at("2026-03-29T01:00:00Z")), 2 * HOUR);
  assert.equal(BC.offsetAt(at("2026-10-25T00:59:59Z")), 2 * HOUR);
  assert.equal(BC.offsetAt(at("2026-10-25T01:00:00Z")), HOUR);
  // Rückweg Wandzeit → UTC
  assert.equal(BC.localToUtc(2026, 2, 27, 8 * 60), at("2026-03-27T08:00+01:00"));
  assert.equal(BC.localToUtc(2026, 2, 30, 8 * 60), at("2026-03-30T08:00+02:00"));
  assert.equal(BC.localToUtc(2026, 9, 26, 8 * 60), at("2026-10-26T08:00+01:00"));
});

test("Fälligkeit: Freitag 16:30 + 4 h = Montag 11:30 (Wochenende übersprungen)", () => {
  assert.equal(add("2026-05-08T16:30+02:00", 4), "2026-05-11 11:30");
});

test("Fälligkeit: Anlage außerhalb der Geschäftszeit (Abend, Nacht, Wochenende) startet mit dem nächsten Blockbeginn", () => {
  assert.equal(add("2026-05-06T19:15+02:00", 2), "2026-05-07 10:00"); // Mittwoch Abend
  assert.equal(add("2026-05-07T03:00+02:00", 1), "2026-05-07 09:00"); // Nacht vor Arbeitsbeginn
  assert.equal(add("2026-05-09T10:00+02:00", 4), "2026-05-11 12:00"); // Samstag
  assert.equal(add("2026-05-10T23:59+02:00", 8), "2026-05-11 16:00"); // Sonntag spät, ganzer Tag
});

test("Fälligkeit: über Mitternacht und mehrere Tage (Restzeit fließt in den Folgetag)", () => {
  assert.equal(add("2026-05-06T16:00+02:00", 3), "2026-05-07 10:00"); // 1 h Mittwoch, 2 h Donnerstag
  assert.equal(add("2026-05-04T08:00+02:00", 24), "2026-05-06 14:00"); // Mo 9 h + Di 9 h + Mi 6 h
});

test("Fälligkeit: exakt zum Blockende gilt das Blockende, nicht der nächste Morgen", () => {
  assert.equal(add("2026-05-08T16:00+02:00", 1), "2026-05-08 17:00");
  assert.equal(add("2026-05-08T08:00+02:00", 9), "2026-05-08 17:00");
  assert.equal(add("2026-05-08T17:00+02:00", 1), "2026-05-11 09:00"); // Start genau am Ende: nächster Block
});

test("Fälligkeit: Feiertag wird übersprungen (Ostern und Fronleichnam in BW)", () => {
  // Gründonnerstag 02.04.2026 16:00 + 4 h: 1 h Do, Karfreitag + Ostermontag frei -> Di 07.04. 08:00 + 3 h
  assert.equal(add("2026-04-02T16:00+02:00", 4), "2026-04-07 11:00");
  // Mittwoch 03.06. 16:00 + 4 h: 1 h Mi, Fronleichnam Do 04.06. frei -> Fr 05.06. 08:00 + 3 h
  assert.equal(add("2026-06-03T16:00+02:00", 4), "2026-06-05 11:00");
  // In Hamburg ist Fronleichnam kein Feiertag
  const hh = calendarWith({ state: "HH" });
  assert.equal(add("2026-06-03T16:00+02:00", 4, hh), "2026-06-04 11:00");
});

test("Fälligkeit: eigene freie Tage (24./31.12., Betriebsurlaub als Zeitraum)", () => {
  const c = calendarWith({ days: [{ from: "2026-12-24", to: "2026-12-24", label: "Heiligabend" }, { from: "2026-12-28", to: "2026-12-31", label: "Betriebsurlaub" }] });
  // Mi 23.12. 16:00 + 3 h: 1 h Mi, Do 24. frei, Fr 25./Sa 26. Feiertag/Wochenende, Mo 28.–Do 31. frei -> Fr 01.01. Neujahr frei -> Mo 04.01. 08:00 + 2 h
  assert.equal(add("2026-12-23T16:00+01:00", 3, c), "2027-01-04 10:00");
  // Ohne die eigenen Tage ist der 24.12. ein normaler Donnerstag
  assert.equal(add("2026-12-23T16:00+01:00", 3), "2026-12-24 10:00");
});

test("Fälligkeit: mehrere Blöcke je Tag (Mittagspause 12–13 Uhr)", () => {
  const c = calendarWith({ hours: { ...BC.defaultInput().hours, 1: [["08:00", "12:00"], ["13:00", "17:00"]], 2: [["08:00", "12:00"], ["13:00", "17:00"]] } });
  assert.equal(add("2026-05-04T10:00+02:00", 4, c), "2026-05-04 15:00"); // 2 h bis 12, dann 2 h ab 13
  assert.equal(add("2026-05-04T12:30+02:00", 1, c), "2026-05-04 14:00"); // Start in der Pause
  assert.equal(add("2026-05-04T16:00+02:00", 5, c), "2026-05-05 12:00"); // 1 h Mo, 4 h Di vormittags
});

test("Fälligkeit: Sommerzeit-Umstellung (Freitag vor dem 29.03.2026) bleibt bei 08:00 Wandzeit", () => {
  // Fr 27.03. 16:00 CET + 4 h: 1 h Fr, dann Mo 30.03. ab 08:00 CEST + 3 h = 11:00 CEST
  const due = BC.addBusinessMs(at("2026-03-27T16:00+01:00"), 4 * HOUR, cal);
  assert.equal(due, at("2026-03-30T11:00+02:00"));
  assert.equal(berlin(due), "2026-03-30 11:00");
});

test("Fälligkeit: Umstellung mitten im Geschäftsblock zählt echte Zeit (Sonntag 00:00–06:00 geöffnet)", () => {
  const c = calendarWith({ hours: { ...BC.defaultInput().hours, 7: [["00:00", "06:00"]] } });
  // Sonntag 29.03.2026: 02:00 -> 03:00 entfällt, der Block ist nur 5 h lang. 4 h ab 00:00 = 05:00 Wandzeit.
  assert.equal(add("2026-03-29T00:00+01:00", 4, c), "2026-03-29 05:00");
  assert.equal(add("2026-03-29T00:00+01:00", 5, c), "2026-03-29 06:00");
  // 6 h reichen nicht mehr: 1 h landet am Montag 08:00 -> 09:00
  assert.equal(add("2026-03-29T00:00+01:00", 6, c), "2026-03-30 09:00");
  assert.equal(BC.businessMsBetween(at("2026-03-29T00:00+01:00"), at("2026-03-29T06:00+02:00"), c), 5 * HOUR);
});

test("Fälligkeit: Winterzeit-Umstellung (Sonntag 25.10.2026 hat 25 Stunden)", () => {
  const c = calendarWith({ hours: { ...BC.defaultInput().hours, 7: [["00:00", "06:00"]] } });
  // Block 00:00–06:00 dauert 7 h echte Zeit. 6 h ab 00:00 CEST enden 05:00 Wandzeit.
  assert.equal(add("2026-10-25T00:00+02:00", 6, c), "2026-10-25 05:00");
  assert.equal(BC.businessMsBetween(at("2026-10-25T00:00+02:00"), at("2026-10-25T06:00+01:00"), c), 7 * HOUR);
  // Freitag davor: normaler Ablauf, Montag danach 08:00 Winterzeit
  assert.equal(BC.addBusinessMs(at("2026-10-23T16:00+02:00"), 4 * HOUR, cal), at("2026-10-26T11:00+01:00"));
});

test("Geschäftszeit zwischen zwei Zeitpunkten: Wochenende und Feiertag zählen nicht", () => {
  assert.equal(BC.businessMsBetween(at("2026-05-08T16:00+02:00"), at("2026-05-11T10:00+02:00"), cal), 3 * HOUR);
  assert.equal(BC.businessMsBetween(at("2026-05-09T09:00+02:00"), at("2026-05-10T18:00+02:00"), cal), 0);
  assert.equal(BC.businessMsBetween(at("2026-05-11T10:00+02:00"), at("2026-05-11T09:00+02:00"), cal), 0);
  assert.equal(BC.businessMsBetween(at("2026-04-02T16:00+02:00"), at("2026-04-07T09:00+02:00"), cal), 2 * HOUR); // Ostern
  // Kurze Frist im selben Block
  assert.equal(BC.businessMsBetween(at("2026-05-11T09:00+02:00"), at("2026-05-11T09:30+02:00"), cal), 30 * 60 * 1000);
});

test("Umkehrprobe: addBusinessMs und businessMsBetween passen zusammen (viele Startzeiten)", () => {
  for (let i = 0; i < 400; i++) {
    const start = at("2026-03-20T00:00Z") + i * 97 * 60 * 1000;
    const need = (1 + (i % 30)) * 30 * 60 * 1000;
    const due = BC.addBusinessMs(start, need, cal);
    assert.equal(BC.businessMsBetween(start, due, cal), need, `i=${i}`);
  }
});

test("Eingabeprüfung der Verwaltung", () => {
  const ok = BC.parseCalendarInput(BC.defaultInput());
  assert.equal(ok.error, undefined);
  assert.equal(ok.value.state, "BW");
  assert.equal(BC.parseCalendarInput({ ...BC.defaultInput(), state: "XX" }).error, "Unbekanntes Bundesland");
  assert.match(BC.parseCalendarInput({ ...BC.defaultInput(), hours: { 1: [["17:00", "08:00"]] } }).error, /nach dem Beginn/);
  assert.match(BC.parseCalendarInput({ ...BC.defaultInput(), hours: { 1: [["08:00", "12:00"], ["11:00", "13:00"]] } }).error, /überschneiden/);
  assert.match(BC.parseCalendarInput({ ...BC.defaultInput(), hours: { 1: [["8", "12:00"]] } }).error, /HH:MM/);
  assert.match(BC.parseCalendarInput({ ...BC.defaultInput(), hours: { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] } }).error, /Mindestens ein Wochentag/);
  assert.match(BC.parseCalendarInput({ ...BC.defaultInput(), days: [{ from: "2026-02-30" }] }).error, /gültiges Datum/);
  assert.match(BC.parseCalendarInput({ ...BC.defaultInput(), days: [{ from: "2026-12-31", to: "2026-12-24" }] }).error, /liegt vor dem Beginn/);
  assert.match(BC.parseCalendarInput({ ...BC.defaultInput(), defaultMode: "immer" }).error, /24\/7/);
  // 24:00 als Ende ist erlaubt
  assert.equal(BC.parseCalendarInput({ ...BC.defaultInput(), hours: { ...BC.defaultInput().hours, 6: [["00:00", "24:00"]] } }).error, undefined);
});

test("Kaputte Speicherwerte fallen auf die Vorgabe zurück, nie auf eine Ausnahme", () => {
  const c = BC.compileCalendar({ hours: "kaputt" });
  assert.equal(c.state, "BW");
  assert.deepEqual(c.hours[1], [[480, 1020]]);
  assert.deepEqual(BC.compileCalendar(null).hours[6], []);
});

// --- SLA-Rechnung mit Kalender ----------------------------------------------------------------

const BUSINESS = { sla_calendar: "business", sla_24x7_priorities: null };
const DEFAULTS = { response: { kritisch: 1, hoch: 4, normal: 8, niedrig: 24 }, resolve: { kritisch: 8, hoch: 24, normal: 72, niedrig: 168 }, calendar: cal };

test("computeDueDates: Vertrag Geschäftszeiten — Fr 16:30 + 4 h Reaktion = Mo 11:30", () => {
  const due = computeDueDates({ createdAt: at("2026-05-08T16:30+02:00"), priority: "hoch", contract: BUSINESS, defaults: DEFAULTS });
  assert.equal(berlin(due.slaResponseDueAt), "2026-05-11 11:30");
  assert.equal(due.slaCalendar, "business");
  // Lösung 24 Geschäftsstunden: Fr 30 min + Mo 9 + Di 9 + Mi 5,5 -> Mi 13:30
  assert.equal(berlin(due.slaResolveDueAt), "2026-05-13 13:30");
});

test("computeDueDates: 24/7 (auch ohne Angabe, Altbestand) rechnet unverändert in Wanduhrzeit", () => {
  const createdAt = at("2026-05-08T16:30+02:00");
  for (const contract of [null, { sla_calendar: "24x7" }, { sla_calendar: null }, {}]) {
    const due = computeDueDates({ createdAt, priority: "hoch", contract, defaults: DEFAULTS });
    assert.equal(due.slaResponseDueAt, createdAt + 4 * HOUR);
    assert.equal(due.slaResolveDueAt, createdAt + 24 * HOUR);
    assert.equal(due.slaCalendar, "24x7");
  }
  // Ohne defaults.calendar ebenso
  assert.equal(computeDueDates({ createdAt, priority: "hoch", contract: null }).slaResponseDueAt, createdAt + 4 * HOUR);
});

test("Priorität kritisch darf 24/7 laufen, die anderen bleiben in Geschäftszeit", () => {
  const contract = { sla_calendar: "business", sla_24x7_priorities: JSON.stringify(["kritisch"]) };
  const createdAt = at("2026-05-08T16:30+02:00");
  const crit = computeDueDates({ createdAt, priority: "kritisch", contract, defaults: DEFAULTS });
  assert.equal(crit.slaResponseDueAt, createdAt + 1 * HOUR);
  assert.equal(crit.slaCalendar, "24x7");
  const high = computeDueDates({ createdAt, priority: "hoch", contract, defaults: DEFAULTS });
  assert.equal(berlin(high.slaResponseDueAt), "2026-05-11 11:30");
  assert.equal(calendarModeFor(contract, "kritisch", DEFAULTS), "24x7");
  assert.equal(calendarModeFor(contract, "normal", DEFAULTS), "business");
  // Kaputtes JSON in der Prioritätenliste: alles Geschäftszeit
  assert.equal(calendarModeFor({ sla_calendar: "business", sla_24x7_priorities: "{kaputt" }, "kritisch", DEFAULTS), "business");
});

test("Ticket ohne Vertrag: Kalender aus der Verwaltung (Vorgabe 24/7)", () => {
  assert.equal(calendarModeFor(null, "hoch", DEFAULTS), "24x7");
  assert.equal(calendarModeFor(null, "hoch", { ...DEFAULTS, calendar: calendarWith({ defaultMode: "business" }) }), "business");
  const createdAt = at("2026-05-08T16:30+02:00");
  const due = computeDueDates({ createdAt, priority: "hoch", contract: null, defaults: { ...DEFAULTS, calendar: calendarWith({ defaultMode: "business" }) } });
  assert.equal(berlin(due.slaResponseDueAt), "2026-05-11 11:30");
});

test("SLA-Pause in Geschäftszeit: Pause Freitag 16:00 bis Montag 10:00 verschiebt die Frist nur um 3 Geschäftsstunden", () => {
  // Ticket Fr 09:00, Reaktion 8 h -> Fr 17:00. Pause Fr 16:00 (1 h verbleibend) bis Mo 10:00.
  const createdAt = at("2026-05-08T09:00+02:00");
  const due = computeDueDates({ createdAt, priority: "normal", contract: BUSINESS, defaults: DEFAULTS });
  assert.equal(berlin(due.slaResponseDueAt), "2026-05-08 17:00");
  const pausedAt = at("2026-05-08T16:00+02:00");
  const resumeAt = at("2026-05-11T10:00+02:00");
  const pausedBiz = BC.businessMsBetween(pausedAt, resumeAt, cal); // 1 h Freitag + 2 h Montag
  assert.equal(pausedBiz, 3 * HOUR);
  // Verschieben der offenen Frist um die Geschäftszeit der Pause (wie endSlaPause im Server)
  const shifted = BC.addBusinessMs(due.slaResponseDueAt, pausedBiz, cal);
  assert.equal(berlin(shifted), "2026-05-11 11:00"); // Montag 10:00 Wiederaufnahme + 1 h Rest
  // Neuberechnung mit gespeicherter Pause (sla_paused_ms) kommt auf dieselbe Frist
  const recomputed = computeDueDates({ createdAt, priority: "normal", contract: BUSINESS, defaults: DEFAULTS, pausedMs: pausedBiz });
  assert.equal(recomputed.slaResponseDueAt, shifted);
});

test("SLA-Pause in Geschäftszeit: Pause nur am Wochenende kostet keine Frist", () => {
  const createdAt = at("2026-05-08T09:00+02:00");
  const due = computeDueDates({ createdAt, priority: "normal", contract: BUSINESS, defaults: DEFAULTS });
  // Pause Freitag 17:00 (Feierabend) bis Montag 08:00: keine Geschäftszeit dazwischen.
  const pausedBiz = BC.businessMsBetween(at("2026-05-08T17:00+02:00"), at("2026-05-11T08:00+02:00"), cal);
  assert.equal(pausedBiz, 0);
  assert.equal(BC.addBusinessMs(due.slaResponseDueAt, pausedBiz, cal), due.slaResponseDueAt);
});

test("Wiedereröffnung: Lösungsfrist ab neuer Basis in Geschäftszeit", () => {
  const createdAt = at("2026-05-04T09:00+02:00");
  const baseAt = at("2026-05-08T15:00+02:00");
  const due = computeDueDates({ ...slaBaseOf({ created_at: createdAt, sla_base_at: baseAt, sla_base_paused_ms: 0, sla_paused_ms: 0 }), priority: "hoch", contract: BUSINESS, defaults: DEFAULTS });
  // 24 Geschäftsstunden ab Fr 15:00: 2 h Fr + Mo 9 + Di 9 + 4 h Mi = Mi 12:00
  assert.equal(berlin(due.slaResolveDueAt), "2026-05-13 12:00");
});

test("keepBreaches reicht den Kalender-Modus durch", () => {
  const due = { slaResponseDueAt: 5, slaResolveDueAt: 6, slaCalendar: "business" };
  const kept = keepBreaches({ sla_response_due_at: null, sla_resolve_due_at: null }, due, 1);
  assert.equal(kept.slaCalendar, "business");
  assert.equal(kept.slaResponseDueAt, 5);
});

test("ticketSla: Restzeit zählt Geschäftszeit (Freitag Abend vor der Frist am Montag)", () => {
  const created = at("2026-05-08T16:30+02:00");
  const due = computeDueDates({ createdAt: created, priority: "hoch", contract: BUSINESS, defaults: DEFAULTS });
  const ticket = {
    created_at: created, sla_response_due_at: due.slaResponseDueAt, sla_resolve_due_at: due.slaResolveDueAt, sla_calendar: "business",
    first_response_at: null, resolved_at: null, closed_at: null,
  };
  // Fr 17:00: 3,5 h Geschäftszeit übrig (nicht 66,5 h Wanduhr)
  let s = ticketSla(ticket, at("2026-05-08T17:00+02:00"), cal);
  assert.equal(s.remainingMs, 3.5 * HOUR);
  assert.equal(s.calendar, "business");
  assert.equal(s.openDueAt, due.slaResponseDueAt);
  assert.equal(s.response.state, "ok");
  // Sonntag: unverändert 3,5 h, die Uhr steht
  s = ticketSla(ticket, at("2026-05-10T12:00+02:00"), cal);
  assert.equal(s.remainingMs, 3.5 * HOUR);
  // Montag 11:00: noch 30 min, "bald fällig" (unter 25 % von 4 h)
  s = ticketSla(ticket, at("2026-05-11T11:00+02:00"), cal);
  assert.equal(s.remainingMs, 30 * 60 * 1000);
  assert.equal(s.response.state, "bald_faellig");
  assert.equal(s.worst, "bald_faellig");
  // Nach der Frist: negativ, verletzt
  s = ticketSla(ticket, at("2026-05-11T12:30+02:00"), cal);
  assert.equal(s.remainingMs, -HOUR);
  assert.equal(s.worst, "verletzt");
  // Wanduhr-Ticket (Altbestand, sla_calendar NULL) unverändert
  const legacy = { ...ticket, sla_calendar: null };
  assert.equal(ticketSla(legacy, at("2026-05-08T17:00+02:00"), cal).remainingMs, due.slaResponseDueAt - at("2026-05-08T17:00+02:00"));
  assert.equal(ticketSla(legacy, at("2026-05-08T17:00+02:00"), cal).calendar, "24x7");
});

test("ticketSla: pausiertes Geschäftszeit-Ticket bleibt eingefroren (auch über das Wochenende)", () => {
  const created = at("2026-05-08T09:00+02:00");
  const due = computeDueDates({ createdAt: created, priority: "normal", contract: BUSINESS, defaults: DEFAULTS });
  const ticket = {
    created_at: created, sla_response_due_at: due.slaResponseDueAt, sla_resolve_due_at: due.slaResolveDueAt, sla_calendar: "business",
    sla_paused_at: at("2026-05-08T16:00+02:00"), first_response_at: null, resolved_at: null, closed_at: null,
  };
  const s = ticketSla(ticket, at("2026-05-13T10:00+02:00"), cal);
  assert.equal(s.paused, true);
  assert.equal(s.worst, "pausiert");
  assert.equal(s.remainingMs, HOUR);
});

test("slaState mit Kalender: „bald fällig“ misst Geschäftszeit", () => {
  const startAt = at("2026-05-08T09:00+02:00"); // Freitag
  const dueAt = at("2026-05-11T09:00+02:00"); // Montag: 8 h Freitag + 1 h Montag = 9 Geschäftsstunden, 25 % = 2,25 h
  assert.equal(slaState({ startAt, dueAt, doneAt: null, now: at("2026-05-08T15:45+02:00"), calendar: cal }), "ok"); // Rest 2,25 h
  assert.equal(slaState({ startAt, dueAt, doneAt: null, now: at("2026-05-08T16:00+02:00"), calendar: cal }), "bald_faellig"); // Rest 2 h
  // Ohne Kalender (Wanduhr) wäre Freitag 16:00 noch weit weg von der Frist
  assert.equal(slaState({ startAt, dueAt, doneAt: null, now: at("2026-05-08T16:00+02:00") }), "ok");
});
