// Meldepflichten und Fristen-Uhr (emergency-tiefe E4): DSGVO Art. 33/34, NIS2 § 32 BSIG,
// Versicherung. Reine Logik — lib/duties.js.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const d = require("../lib/duties");

const H = d.HOUR_MS;
const T0 = Date.UTC(2026, 8, 20, 8, 0, 0); // 20.09.2026 08:00 UTC

function rowOf(clock, key) {
  return clock.rows.find((r) => r.key === key);
}

test("Standard-Matrix: DSGVO 72 h / unverzüglich, NIS2 24 h / 72 h / 1 Monat, Versicherung laut Police", () => {
  const byKey = Object.fromEntries(d.STANDARD_DUTIES.map((x) => [x.key, x]));
  assert.equal(byKey.dsgvo33.deadline_hours, 72);
  assert.equal(byKey.dsgvo34.deadline_hours, null);
  assert.equal(byKey.nis2_early.deadline_hours, 24);
  assert.equal(byKey.nis2_report.deadline_hours, 72);
  assert.equal(byKey.nis2_final.deadline_rule, "month_after_report");
  assert.equal(byKey.insurance.deadline_rule, "from_profile");
  assert.match(d.DISCLAIMER, /keine Rechtsberatung/);
});

test("NIS2-Pflichten nur für NIS2-Einrichtungen; ohne Einstufung vorsichtshalber mit „prüfen“", () => {
  const inc = { aware_at: T0, personal_data: "nein", significant: "ja" };
  const none = d.dutyClock({ incident: inc, duties: [], profile: { nis2_class: "nicht_betroffen" }, now: T0 + H });
  assert.equal(rowOf(none, "nis2_early"), undefined);
  assert.ok(none.excluded.some((x) => x.key === "nis2_early" && /nicht NIS2/.test(x.reason)));

  const unclassified = d.dutyClock({ incident: inc, duties: [], profile: null, now: T0 + H });
  assert.equal(rowOf(unclassified, "nis2_early").check, true);
  assert.equal(rowOf(unclassified, "nis2_early").state, "offen");

  const important = d.dutyClock({ incident: inc, duties: [], profile: { nis2_class: "wichtig" }, now: T0 + H });
  const early = rowOf(important, "nis2_early");
  assert.equal(early.check, false);
  assert.equal(early.dueAt, T0 + 24 * H);
  assert.equal(rowOf(important, "nis2_report").dueAt, T0 + 72 * H);
  // KRITIS zählt wie eine NIS2-Einrichtung, auch ohne Klasse.
  assert.ok(rowOf(d.dutyClock({ incident: inc, duties: [], profile: { nis2_class: "", kritis: 1 }, now: T0 }), "nis2_early"));
});

test("DSGVO: „nein“ → entfällt, „unklar“ → Frist läuft mit Prüfhinweis, „ja, hohes Risiko“ → Betroffene unverzüglich", () => {
  const profile = { nis2_class: "nicht_betroffen" };
  const no = d.dutyClock({ incident: { aware_at: T0, personal_data: "nein" }, duties: [], profile, now: T0 });
  assert.equal(rowOf(no, "dsgvo33").state, "entfaellt");
  const unclear = d.dutyClock({ incident: { aware_at: T0, personal_data: "unklar" }, duties: [], profile, now: T0 + 10 * H });
  const r33 = rowOf(unclear, "dsgvo33");
  assert.equal(r33.state, "offen");
  assert.equal(r33.check, true);
  assert.equal(r33.dueAt, T0 + 72 * H);
  assert.match(r33.remainingText, /^noch 2 Tage 14 h$/);
  assert.equal(rowOf(unclear, "dsgvo34").state, "pruefen", "Art. 34 ohne Einschätzung: Prüffrage, kein Alarm");
  const high = d.dutyClock({ incident: { aware_at: T0, personal_data: "ja_hoch" }, duties: [], profile, now: T0 });
  assert.equal(rowOf(high, "dsgvo34").state, "unverzueglich");
  assert.equal(rowOf(high, "dsgvo34").dueAt, null);
});

test("Überfällig nach Fristablauf; gemeldet bzw. begründet „nicht erforderlich“ beendet die Uhr", () => {
  const inc = { aware_at: T0, personal_data: "ja", significant: "nein" };
  const late = d.dutyClock({ incident: inc, duties: [], profile: { nis2_class: "nicht_betroffen" }, now: T0 + 73 * H });
  assert.equal(rowOf(late, "dsgvo33").state, "ueberfaellig");
  assert.match(rowOf(late, "dsgvo33").remainingText, /^überfällig seit 1 h 0 min$/);
  assert.equal(late.summary.overdue, 1);

  const reported = d.dutyClock({
    incident: inc, duties: [], profile: { nis2_class: "nicht_betroffen" }, now: T0 + 80 * H,
    notifications: [{ id: 1, duty_key: "dsgvo33", outcome: "gemeldet", reported_at: T0 + 30 * H, recipient: "LfDI", reference: "AZ-1" }],
  });
  assert.equal(rowOf(reported, "dsgvo33").state, "gemeldet");
  assert.equal(rowOf(reported, "dsgvo33").last.reference, "AZ-1");
  assert.equal(reported.summary.overdue, 0);

  const waived = d.dutyClock({
    incident: inc, duties: [], profile: { nis2_class: "nicht_betroffen" }, now: T0 + 80 * H,
    notifications: [{ id: 2, duty_key: "dsgvo33", outcome: "nicht_erforderlich", reported_at: T0 + 5 * H, note: "verschlüsselt, kein Risiko" }],
  });
  assert.equal(rowOf(waived, "dsgvo33").state, "nicht_erforderlich");
});

test("NIS2-Abschlussmeldung: ein Monat nach der gemeldeten 72-h-Meldung, vorher ab deren Frist", () => {
  const profile = { nis2_class: "besonders_wichtig" };
  const inc = { aware_at: T0, significant: "ja", personal_data: "nein" };
  const before = d.dutyClock({ incident: inc, duties: [], profile, now: T0 });
  assert.equal(rowOf(before, "nis2_final").dueAt, d.addMonthUtc(T0 + 72 * H));
  const reportedAt = T0 + 50 * H;
  const after = d.dutyClock({ incident: inc, duties: [], profile, now: T0, notifications: [{ id: 1, duty_key: "nis2_report", outcome: "gemeldet", reported_at: reportedAt }] });
  assert.equal(rowOf(after, "nis2_final").dueAt, d.addMonthUtc(reportedAt));
  // Monatsende: 31.01. + 1 Monat = 28.02. (kein Überlauf in den März)
  assert.equal(new Date(d.addMonthUtc(Date.UTC(2027, 0, 31, 12))).toISOString().slice(0, 10), "2027-02-28");
});

test("Versicherung: nur mit hinterlegter Versicherung, Frist aus der Police", () => {
  const inc = { aware_at: T0, personal_data: "nein", significant: "nein" };
  const without = d.dutyClock({ incident: inc, duties: [], profile: { nis2_class: "nicht_betroffen" }, now: T0 });
  assert.equal(rowOf(without, "insurance"), undefined);
  const withPolicy = d.dutyClock({ incident: inc, duties: [], profile: { nis2_class: "nicht_betroffen", insurer: "Muster AG", insurance_deadline_hours: 48 }, now: T0 });
  assert.equal(rowOf(withPolicy, "insurance").dueAt, T0 + 48 * H);
  assert.equal(rowOf(withPolicy, "insurance").deadlineText, "48 h laut Police");
  const noDeadline = d.dutyClock({ incident: inc, duties: [], profile: { nis2_class: "nicht_betroffen", insurer: "Muster AG" }, now: T0 });
  assert.equal(rowOf(noDeadline, "insurance").state, "unverzueglich");
});

test("Eigene Matrix ersetzt den Standard; deaktivierte Pflichten zählen nicht; optionale nie überfällig", () => {
  const own = [
    { id: 1, key: "dsgvo33", label: "DSGVO", deadline_hours: 72, deadline_rule: "", trigger: "personal_data", active: 1 },
    { id: 2, key: "police", label: "ZAC", deadline_hours: null, deadline_rule: "", trigger: "optional", active: 1 },
    { id: 3, key: "nis2_early", label: "BSI", deadline_hours: 24, deadline_rule: "", trigger: "significant", active: 0 },
  ];
  const clock = d.dutyClock({ incident: { aware_at: T0, personal_data: "ja", significant: "ja" }, duties: own, profile: { nis2_class: "wichtig" }, now: T0 + 999 * H });
  assert.deepEqual(clock.rows.map((r) => r.key), ["dsgvo33", "police"]);
  assert.equal(rowOf(clock, "police").state, "optional");
  const m = d.dutyMatrix({ nis2_class: "nicht_betroffen" }, []);
  assert.equal(m.find((x) => x.key === "nis2_early").applies, false);
  assert.equal(m.find((x) => x.key === "dsgvo33").deadlineText, "72 h ab Kenntnis");
});

test("Einstufung für die Anzeige: Aufsichtsbehörde aus dem Bundesland", () => {
  const s = d.profileSummary({ nis2_class: "wichtig", dpa_state: "BW", insurer: "X", insurance_deadline_hours: 24 });
  assert.equal(s.nis2Label, "wichtige Einrichtung");
  assert.match(s.dpaName, /Baden-Württemberg/);
  assert.match(s.dpaUrl, /^https:\/\//);
  assert.equal(d.profileSummary(null).classified, false);
});
