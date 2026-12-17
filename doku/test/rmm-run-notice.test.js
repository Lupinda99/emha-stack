"use strict";
// Befehl anlegen im Modus „warnen“ bei einem Offline-Gerät (Nachbesserung Welle H, Browser-Check Staging, Befund 5):
// der Hinweis „Unsigniert gesendet …“ kam erst mit der Antwort des POST – und der wartete mit `wait: 25` auf die
// Zustellung (gemessen 25,2 s bei einem Offline-Gerät). Jetzt legt der POST den Befehl ohne Wartezeit an und antwortet
// sofort samt Hinweis (api() in app.js zeigt ihn mit der Antwort); gewartet wird danach über GET /api/commands/:id?wait=25.
// Die Zustell-Logik (Warteschlange, Bus, Server-Routen) bleibt unverändert.
// rmm-tools-ui.js ist ein klassisches Browser-Skript: hier läuft es in einem eigenen Kontext mit einer Attrappe für api().
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const TOOLS = fs.readFileSync(path.join(__dirname, "..", "public", "rmm-tools-ui.js"), "utf8");
const AUTOMATION = fs.readFileSync(path.join(__dirname, "..", "public", "rmm-automation-ui.js"), "utf8");
const NOTICE = "Unsigniert gesendet: der Agent (2.7.0) prüft Signaturen erst ab 2.8.0.";

// answers: Antworten der Reihe nach je Aufruf von api(); der Hinweis erscheint wie in app.js, sobald der POST antwortet.
function run(answers) {
  const events = [];
  const calls = [];
  let n = 0;
  const ctx = vm.createContext({ stackIcon: require("../../shared/icons.js"),
    console,
    escapeHtml: (s) => String(s ?? ""),
    rmmHoldNotice: (r) => { if (!r || !r.held) return false; events.push("hold"); return true; },
    api: async (url, opts) => {
      const answer = answers[n++];
      calls.push({ url, method: (opts && opts.method) || "GET", body: opts && opts.body ? JSON.parse(opts.body) : null });
      events.push(`${(opts && opts.method) || "GET"} ${url}`);
      const out = typeof answer === "function" ? answer() : answer;
      if (out && out.signatureNotice) events.push("Hinweis gezeigt");
      return out;
    },
  });
  vm.runInContext(TOOLS, ctx, { filename: "rmm-tools-ui.js" });
  return { rmmRun: vm.runInContext("rmmRun", ctx), calls, events };
}

test("Offline-Gerät im Modus warnen: der Hinweis steht sofort nach dem Anlegen – vor jeder Wartezeit auf die Zustellung", async () => {
  const queued = { id: "c1", status: "queued", done: false };
  const r = run([{ id: "c1", expiresAt: "2026-10-02T12:10:00Z", signatureNotice: NOTICE }, queued, queued, queued, queued]);
  let waiting = 0;
  const c = await r.rmmRun(5, "RUN_POWERSHELL", { command: "Get-Service" }, { rounds: 3, onWaiting: () => { waiting++; } });
  // Der POST bittet nicht ums Warten – sonst käme die Antwort samt Hinweis erst nach bis zu 25 s.
  assert.equal(r.calls[0].method, "POST");
  assert.equal(r.calls[0].url, "/api/agents/5/commands");
  assert.deepEqual(r.calls[0].body, { type: "RUN_POWERSHELL", params: { command: "Get-Service" } });
  assert.ok(!("wait" in r.calls[0].body), "kein wait im POST");
  // Reihenfolge: anlegen → Hinweis → erst dann auf das Gerät warten.
  assert.deepEqual(r.events.slice(0, 3), ["POST /api/agents/5/commands", "Hinweis gezeigt", "GET /api/commands/c1?wait=25"]);
  // Dieselbe Gesamtwartezeit wie vorher (POST 25 s + 3 Runden): jetzt 4 Runden über GET.
  assert.equal(r.calls.filter((x) => x.method === "GET").length, 4);
  assert.equal(waiting, 3, "„Gerät vermutlich aus“ nach der ersten Wartezeit, dann bei jeder weiteren Runde");
  assert.equal(c.status, "queued");
  assert.equal(c.done, false);
});

test("Online-Gerät: ein Aufruf zum Anlegen, ein Aufruf zum Abholen – das Ergebnis kommt ohne Umweg", async () => {
  const r = run([{ id: "c2", expiresAt: "x" }, { id: "c2", status: "success", done: true, output: "ok" }]);
  let waiting = 0;
  const c = await r.rmmRun(5, "SERVICE_LIST", {}, { onWaiting: () => { waiting++; } });
  assert.equal(r.calls.length, 2);
  assert.equal(c.done, true);
  assert.equal(c.output, "ok");
  assert.equal(waiting, 0);
  assert.deepEqual(r.events, ["POST /api/agents/5/commands", "GET /api/commands/c2?wait=25"]);
});

test("Bedenkzeit: kein Warten – der Befehl geht frühestens nach Ablauf raus (unverändert)", async () => {
  const r = run([{ id: "c3", held: true, status: "held", done: false, message: "Bedenkzeit" }]);
  const c = await r.rmmRun(5, "REBOOT", {});
  assert.equal(c.held, true);
  assert.deepEqual(r.events, ["POST /api/agents/5/commands", "hold"]);
});

test("Antwort der Anlage schon fertig (zum Beispiel nach dem Signieren): keine weitere Abfrage", async () => {
  const r = run([{ id: "c4", status: "success", done: true, output: "fertig" }]);
  const c = await r.rmmRun(5, "RUN_POWERSHELL", { command: "x" });
  assert.equal(c.output, "fertig");
  assert.equal(r.calls.length, 1);
});

test("Fehler der Anlage gehen an den Aufrufer – ohne Abfrage danach", async () => {
  const r = run([() => { throw new Error("Der Agent ist gesperrt."); }]);
  await assert.rejects(() => r.rmmRun(5, "RUN_CMD", { command: "x" }), /gesperrt/);
  assert.equal(r.calls.length, 1);
});

test("Skript ausführen (Werkzeug Skripte): ebenfalls ohne wait im POST, danach höchstens 25 s auf das Ergebnis", () => {
  // Quelltext-Prüfung: die Oberfläche des Werkzeugs hängt am DOM und läuft hier nicht.
  const i = AUTOMATION.indexOf("/scripts/run`");
  assert.ok(i > 0, "Aufruf der Skript-Route fehlt");
  const call = AUTOMATION.slice(AUTOMATION.lastIndexOf("\n", i), AUTOMATION.indexOf("\n", i));
  assert.match(call, /method: "POST"/);
  assert.doesNotMatch(call, /\bwait:/, "kein wait im POST: der Hinweis „Unsigniert gesendet …“ käme sonst erst nach der Zustellung");
  const after = AUTOMATION.slice(i, i + 900);
  assert.match(after, /rmmHoldNotice\(r\)/, "Bedenkzeit bleibt");
  assert.match(after, /\/api\/commands\/\$\{r\.id\}\?wait=25/, "danach auf das Ergebnis warten");
});

test("Server unverändert: die Route wartet nur, wenn die Oberfläche wait schickt – und antwortet sonst sofort mit dem Hinweis", () => {
  // Befehlsroute seit Welle 3 (M7) in rmm/commands.js, im register()-Rumpf um zwei Stellen eingerückt.
  const server = fs.readFileSync(path.join(__dirname, "..", "rmm", "commands.js"), "utf8");
  const i = server.indexOf("const signatureNotice = out.signatureNotice");
  assert.ok(i > 0, "Befehlsroute gefunden");
  const block = server.slice(i, server.indexOf("\n  });", i));
  assert.match(block, /const wait = Math\.min\(30, Math\.max\(0, parseInt\(req\.body\?\.wait, 10\) \|\| 0\)\);/);
  assert.match(block, /if \(wait > 0\) \{[\s\S]*waitForCommand[\s\S]*\}/);
  assert.match(block, /res\.json\(\{ id: out\.id, expiresAt: out\.expiresAt, \.\.\.signatureNotice \}\);/, "ohne wait: sofort, mit Hinweis");
});
