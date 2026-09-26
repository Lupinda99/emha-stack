const { test } = require("node:test");
const assert = require("node:assert/strict");

const { computeProgress, deriveStatus, isOverdue, applyStepPatch, MIN_SKIP_REASON, describeStepChange } = require("../lib/progress");
const { LIMITS } = require("../lib/validate");

test("computeProgress: leer, teilweise, vollständig", () => {
  assert.deepEqual(computeProgress([]), { total: 0, done: 0, skipped: 0, finished: 0, percent: 0, label: "0 von 0" });
  const p = computeProgress([{ done: 1 }, { skipped: 1 }, { done: 0 }, { done: 0 }]);
  assert.equal(p.total, 4);
  assert.equal(p.done, 1);
  assert.equal(p.skipped, 1);
  assert.equal(p.finished, 2);
  assert.equal(p.percent, 50);
  assert.equal(p.label, "2 von 4");
  assert.equal(computeProgress([{ done: 1 }, { done: 1 }, { done: 1 }]).percent, 100);
});

test("computeProgress rundet auf ganze Prozent", () => {
  assert.equal(computeProgress([{ done: 1 }, {}, {}]).percent, 33);
  assert.equal(computeProgress([{ done: 1 }, { done: 1 }, {}]).percent, 67);
});

test("deriveStatus: offen → in_arbeit → erledigt", () => {
  const steps = [{ done: 0 }, { done: 0 }];
  assert.equal(deriveStatus("offen", steps), "offen");
  steps[0].done = 1;
  assert.equal(deriveStatus("offen", steps), "in_arbeit");
  steps[1].skipped = 1;
  assert.equal(deriveStatus("in_arbeit", steps), "erledigt");
});

test("deriveStatus: Wiederöffnen eines Schritts setzt erledigt auf in_arbeit", () => {
  assert.equal(deriveStatus("erledigt", [{ done: 1 }, { done: 0 }]), "in_arbeit");
  // Auch wenn danach gar nichts mehr abgeschlossen ist, fällt der Durchlauf nicht auf „offen“ zurück.
  assert.equal(deriveStatus("erledigt", [{ done: 0 }]), "in_arbeit");
});

test("deriveStatus: abgebrochen bleibt abgebrochen, ohne Schritte nie erledigt", () => {
  assert.equal(deriveStatus("abgebrochen", [{ done: 1 }]), "abgebrochen");
  assert.equal(deriveStatus("offen", []), "offen");
  assert.equal(deriveStatus("in_arbeit", [{ done: 0 }]), "in_arbeit");
});

test("isOverdue nur für offene Durchläufe mit vergangener Frist", () => {
  const now = 1_000_000;
  assert.equal(isOverdue({ due_at: now - 1, status: "offen" }, now), true);
  assert.equal(isOverdue({ due_at: now - 1, status: "in_arbeit" }, now), true);
  assert.equal(isOverdue({ due_at: now - 1, status: "erledigt" }, now), false);
  assert.equal(isOverdue({ due_at: now - 1, status: "abgebrochen" }, now), false);
  assert.equal(isOverdue({ due_at: now + 1, status: "offen" }, now), false);
  assert.equal(isOverdue({ due_at: null, status: "offen" }, now), false);
});

test("applyStepPatch: erledigen schreibt done_by/done_at", () => {
  const r = applyStepPatch({ required: 1 }, { done: true }, { by: "Max Mustermann", now: 42 });
  assert.deepEqual(r.value, { done: 1, skipped: 0, skip_reason: null, done_by: "Max Mustermann", done_at: 42 });
});

test("applyStepPatch: Pflichtschritt überspringen braucht Begründung ≥ 5 Zeichen", () => {
  assert.match(applyStepPatch({ required: 1 }, { skipped: true }).error, /Begründung/);
  assert.match(applyStepPatch({ required: 1 }, { skipped: true, skipReason: "abc" }).error, new RegExp(String(MIN_SKIP_REASON)));
  const ok = applyStepPatch({ required: 1 }, { skipped: true, skipReason: "Nicht anwendbar, Kunde hat kein Telefon" }, { by: "A", now: 1 });
  assert.equal(ok.value.skipped, 1);
  assert.equal(ok.value.done, 0);
  assert.equal(ok.value.skip_reason, "Nicht anwendbar, Kunde hat kein Telefon");
});

test("applyStepPatch: optionaler Schritt darf ohne Begründung übersprungen werden", () => {
  const r = applyStepPatch({ required: 0 }, { skipped: true }, { by: "A", now: 1 });
  assert.equal(r.error, undefined);
  assert.equal(r.value.skipped, 1);
  assert.equal(r.value.skip_reason, null);
});

test("applyStepPatch: wieder öffnen löscht Nachweis, Notiz allein ist erlaubt, leer ist Fehler", () => {
  const reopen = applyStepPatch({ required: 1, done: 1 }, { done: false, reason: "Falsch abgehakt" });
  assert.deepEqual(reopen.value, { done: 0, skipped: 0, skip_reason: null, done_by: null, done_at: null });
  const note = applyStepPatch({ required: 1 }, { note: "  Ticket #4711  " });
  assert.deepEqual(note.value, { note: "Ticket #4711" });
  assert.ok(applyStepPatch({ required: 1 }, {}).error);
  assert.ok(applyStepPatch({ required: 1 }, { done: true, skipped: true }).error);
});

test("applyStepPatch: Zurücksetzen eines erledigten/übersprungenen Schritts nur mit Begründung (R2)", () => {
  assert.match(applyStepPatch({ required: 0, done: 1 }, { done: false }).error, /Begründung/);
  assert.match(applyStepPatch({ required: 0, skipped: 1 }, { skipped: false, reason: "kurz" }).error, /mindestens 5/);
  assert.equal(applyStepPatch({ required: 0, skipped: 1 }, { skipped: false, reason: "Doch nötig" }).error, undefined);
  // Ein offener Schritt „wieder öffnen“ ist kein Zurücksetzen — keine Begründung nötig.
  assert.equal(applyStepPatch({ required: 0 }, { done: false }).error, undefined);
});

test("applyStepPatch: Nachweis-Link mit ausführbarem Schema wird abgelehnt", () => {
  assert.match(applyStepPatch({ required: 0 }, { proofUrl: "javascript:alert(1)" }).error, /Schema/);
  assert.match(applyStepPatch({ required: 0 }, { proofUrl: " DATA:text/html,x" }).error, /Schema/);
  assert.equal(applyStepPatch({ required: 0 }, { proofUrl: "\\\\server\\ablage\\beleg.pdf" }).error, undefined);
});

test("describeStepChange: Aktion und nur die geänderten Felder", () => {
  const done = describeStepChange({ done: 0, skipped: 0, note: "" }, { done: 1, skipped: 0, skip_reason: null, done_by: "A", done_at: 5 });
  assert.equal(done.action, "step_done");
  assert.deepEqual(done.after, { done: 1, done_by: "A", done_at: 5 });
  const reopen = describeStepChange({ done: 1, skipped: 0, done_by: "A", done_at: 5 }, { done: 0, skipped: 0, skip_reason: null, done_by: null, done_at: null });
  assert.equal(reopen.action, "step_reopened");
  assert.deepEqual(reopen.before, { done: 1, done_by: "A", done_at: 5 });
  assert.equal(describeStepChange({ note: "x" }, { note: "y" }).action, "step_note");
  assert.equal(describeStepChange({ note: "x" }, { note: "x" }).changed, false);
});

test("applyStepPatch: Nachweis-Link (proofUrl) unabhängig vom Erledigt/Übersprungen-Zustand", () => {
  const withLink = applyStepPatch({ required: 1 }, { proofUrl: "  https://doku.example.test/beleg  " });
  assert.deepEqual(withLink.value, { proof_url: "https://doku.example.test/beleg" });
  const cleared = applyStepPatch({ required: 1 }, { proofUrl: "" });
  assert.deepEqual(cleared.value, { proof_url: "" });
  assert.match(applyStepPatch({ required: 1 }, { proofUrl: "x".repeat(LIMITS.proofUrl + 1) }).error, /Nachweis-Link/);
});
