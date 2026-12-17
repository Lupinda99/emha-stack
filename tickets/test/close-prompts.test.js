// Welle 0, Punkte 2 und 4 (Oberfläche): Rückfragen beim Lösen/Schließen einer Ticketakte.
//  - Laufende Zeitmessung: „Zeitmessung läuft (h:mm) – stoppen und als Tätigkeit erfassen?“ mit
//    Erfassen / Verwerfen / Abbrechen; danach läuft kein Timer mehr.
//  - Zukünftige geplante Termine: Absagen / Beibehalten / Abbrechen, nur mit Zustimmung wird abgesagt.
// Die reinen Hilfen laufen hier ohne Browser (vm); der Ablauf selbst ist als Quelltext-Vertrag geprüft.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const appJs = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");

function extractFunction(name) {
  const start = appJs.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} fehlt`);
  let depth = 0;
  let i = appJs.indexOf(") {", start) + 2;
  for (; i < appJs.length; i++) {
    if (appJs[i] === "{") depth++;
    else if (appJs[i] === "}" && --depth === 0) break;
  }
  return appJs.slice(start, i + 1);
}
function load(...names) {
  const sandbox = {
    fmtHm: (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`,
    fmtDate: (ts) => new Date(ts).toISOString().slice(0, 10),
  };
  vm.runInNewContext(`${names.map(extractFunction).join("\n")}\n${names.map((n) => `this.${n} = ${n};`).join("")}`, sandbox);
  return sandbox;
}

const MIN = 60 * 1000;

test("Laufende Zeitmessung: Fragetext nennt die Dauer als h:mm", () => {
  const { runningTimerQuestion, runningTimerMinutes } = load("runningTimerMinutes", "runningTimerQuestion");
  const now = 1_000_000_000_000;
  assert.equal(runningTimerQuestion({ startedAt: now - 75 * MIN }, now), "Zeitmessung läuft (1:15) – stoppen und als Tätigkeit erfassen?");
  assert.equal(runningTimerQuestion({ startedAt: now - 5 * MIN }, now), "Zeitmessung läuft (0:05) – stoppen und als Tätigkeit erfassen?");
  assert.equal(runningTimerMinutes({ startedAt: now - 10_000 }, now), 1, "mindestens eine Minute, wie POST /api/timer/stop");
  assert.equal(runningTimerMinutes({ startedAt: now - 3000 * MIN }, now), 1440, "höchstens 24 Stunden");
});

test("Termine: nur zukünftige geplante lösen die Rückfrage aus", () => {
  const { futureAppointmentsOf, appointmentsQuestion } = load("futureAppointmentsOf", "appointmentsQuestion");
  const now = 1_000_000_000_000;
  const t = { appointments: [
    { id: 1, status: "geplant", endsAt: now - MIN, startsAt: now - 61 * MIN },
    { id: 2, status: "geplant", endsAt: now + 60 * MIN, startsAt: now, userName: "Anna Schmidt" },
    { id: 3, status: "abgesagt", endsAt: now + 90 * MIN, startsAt: now + 30 * MIN },
    { id: 4, status: "erledigt", endsAt: now + 90 * MIN, startsAt: now + 30 * MIN },
  ] };
  assert.deepEqual(Array.from(futureAppointmentsOf(t, now), (a) => a.id), [2]);
  assert.deepEqual(Array.from(futureAppointmentsOf({}, now)), []);
  assert.match(appointmentsQuestion(futureAppointmentsOf(t, now)), /^Es ist noch 1 geplanter Termin offen: .*\(Anna Schmidt\)\. Termin absagen\? Die eingeplanten Techniker werden dann benachrichtigt\.$/);
  const two = [t.appointments[1], { ...t.appointments[1], id: 5 }];
  assert.match(appointmentsQuestion(two), /^Es sind noch 2 geplante Termine offen: .*Termine absagen\?/);
});

test("Ablauf beim Abschließen: Zeitmessung stoppen (erfassen/verwerfen/abbrechen), dann Termine, dann die Bestätigung", () => {
  const start = appJs.indexOf("async function confirmStatusIfNeeded(status,");
  assert.ok(start > 0);
  const body = appJs.slice(start, appJs.indexOf("// Statusauswahl statt Segmentleiste", start));
  // Reihenfolge: Zeitmessung → Termine → Abschlussdialog.
  const iTimer = body.indexOf("t.timer && t.timer.running");
  const iAppts = body.indexOf("futureAppointmentsOf(t)");
  const iClose = body.indexOf("confirmCloseDialog(");
  assert.ok(iTimer > 0 && iAppts > iTimer && iClose > iAppts, "falsche Reihenfolge der Rückfragen");
  // Drei Antworten, Abbrechen ändert nichts.
  for (const v of ["capture", "discard", "cancel"]) assert.ok(body.includes(`value: "${v}"`), `Antwort ${v} fehlt`);
  assert.match(body, /if \(choice === "cancel"\) return false;/);
  // Das Stoppen geschieht serverseitig, bevor der Status gesetzt wird — danach läuft kein Timer mehr.
  assert.match(body, /\/api\/timer\/stop/);
  assert.ok(body.indexOf("/api/timer/stop") < body.indexOf("confirmCloseDialog("));
  // „Erfassen“ öffnet den Tätigkeitsdialog mit der gemessenen Zeit und wiederholt danach den Abschluss.
  assert.match(body, /openActivityDialog\(\{[\s\S]*fromTimer: true[\s\S]*onSaved/);
  // Termine: die Antwort geht als appointmentsOnClose ans PATCH.
  assert.match(body, /extra\.appointmentsOnClose = choice/);
  assert.match(body, /return ok \? extra : false;/);
  // Beide Aufrufer reichen die Begleitwünsche weiter.
  assert.match(appJs, /patch\(\{ status: value, \.\.\.extra \}\)/);
  assert.match(appJs, /patch\(\{ status: b\.dataset\.status, \.\.\.extra \}\)/);
});

test("Der Auswahldialog löst bei Escape/Klick daneben als „abbrechen“ auf (kein hängendes Versprechen)", () => {
  const fn = extractFunction("choiceDialog");
  // Escape, Klick daneben und Schließen anders als über einen Knopf lösen über onClose als „abbrechen“ auf (settle nur einmal).
  assert.match(fn, /settle = \(value\) => \{ if \(!done\) \{ done = true; resolve\(value\); \} \};/);
  assert.match(fn, /onClose: \(\) => settle\("cancel"\)/);
  assert.doesNotMatch(fn, /\balert\(|\bconfirm\(|\bprompt\(/);
});

test("Nach „Erfassen“ wird der Abschluss direkt wiederholt (nicht über einen Knopf der Leiste)", () => {
  const start = appJs.indexOf("async function confirmStatusIfNeeded(status,");
  const body = appJs.slice(start, appJs.indexOf("// Statusauswahl statt Segmentleiste", start));
  const onSaved = body.slice(body.indexOf("onSaved: async () =>"), body.indexOf('flash("Zeitmessung verworfen.'));
  assert.doesNotMatch(onSaved, /\.click\(\)|querySelector/, "kein Umweg über die Aktionsleiste");
  assert.match(onSaved, /Object\.assign\(t, await api\(`\/api\/tickets\/\$\{t\.id\}`\)\)/);
  assert.match(onSaved, /t\.timer = null;[\s\S]*confirmStatusIfNeeded\(status, \{ confirmed: true \}\)[\s\S]*patch\(\{ status, \.\.\.extra \}\)/);
});
