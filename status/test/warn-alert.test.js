// Der Warn-Alarm ist die einzige Alarmart, die nicht am Zustandsautomaten hängt: der Monitor ist
// up, meldet aber etwas, das bald zum Ausfall wird. Beides hier ohne Datenbank geprüft — die reine
// Übergangsregel aus dem Scheduler und der Text, der daraus wird.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { shouldAlertWarn } = require("../lib/scheduler");
const { buildMessage } = require("../lib/alerts");

const warnResult = { up: true, meta: { warn: true }, detail: "läuft ab am 12.03.2027 (noch 20 Tage)" };

test("warn alert fires on the false→true transition", () => {
  assert.equal(shouldAlertWarn({ warn: false }, warnResult, false), true);
});

test("warn alert stays silent on the very first check of a monitor", () => {
  // Kein Vorzustand: beim Anlegen oder Seeden würden Dauerwarnungen (~all, p=none) sonst eine
  // Alarmflut auslösen.
  assert.equal(shouldAlertWarn(null, warnResult, false), false);
  assert.equal(shouldAlertWarn(undefined, warnResult, false), false);
});

test("warn alert does not repeat while the warning persists", () => {
  assert.equal(shouldAlertWarn({ warn: true }, warnResult, false), false);
});

test("clearing a warning raises no alert", () => {
  assert.equal(shouldAlertWarn({ warn: true }, { up: true, meta: { warn: false }, detail: "ok" }, false), false);
});

test("a down result never produces a warn alert", () => {
  assert.equal(shouldAlertWarn({ warn: false }, { up: false, meta: { warn: true }, detail: "weg" }, false), false);
});

test("results without meta or without warn produce no alert", () => {
  assert.equal(shouldAlertWarn({ warn: false }, { up: true, meta: null, detail: "ok" }, false), false);
  assert.equal(shouldAlertWarn({ warn: false }, { up: true, meta: {}, detail: "ok" }, false), false);
});

test("maintenance suppresses the warn alert", () => {
  assert.equal(shouldAlertWarn({ warn: false }, warnResult, true), false);
});

test("buildMessage labels a warn event with a word, not just a color", () => {
  const { title, text } = buildMessage({
    kind: "warn",
    monitorName: "Domain kunde-beispiel.de",
    customerName: "Kunde Beispiel GmbH",
    detail: "läuft ab am 12.03.2027 (noch 20 Tage)",
    ts: Date.UTC(2026, 8, 19, 10, 0, 0),
  });
  assert.equal(title, "WARNUNG: Kunde Beispiel GmbH — Domain kunde-beispiel.de");
  assert.ok(text.startsWith(title));
  assert.ok(text.includes("läuft ab am 12.03.2027"));
});

test("buildMessage keeps the existing words for down/up/escalation/test", () => {
  const base = { monitorName: "M", customerName: null, detail: "", ts: 0 };
  assert.ok(buildMessage({ ...base, kind: "down" }).title.startsWith("GESTÖRT:"));
  assert.ok(buildMessage({ ...base, kind: "up" }).title.startsWith("WIEDER ERREICHBAR:"));
  assert.ok(buildMessage({ ...base, kind: "escalation" }).title.startsWith("WEITERHIN GESTÖRT:"));
  assert.ok(buildMessage({ ...base, kind: "test" }).title.startsWith("TEST:"));
});
