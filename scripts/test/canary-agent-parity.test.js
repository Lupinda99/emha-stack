// Köderdateien (Paket H4): doku prüft den Richtlinienblock `canary` mit denselben Grenzen wie der Agent
// (agent/Emha.Collector/Core/CanaryLogic.cs, CanaryConfig.Parse) — der Agent liest ablehnend und fiele bei
// einem Wert, den doku gespeichert hat, still auf die Vorgabe zurück. Und die Meldung des Agenten
// (CanaryReport.Body) kennt doku vollständig: jedes Ereignis und jeder Stand der Isolierung hat ein Wort.
// Liegt im Wurzel-Test, weil er agent/ und doku/ zugleich liest. Ohne Agent 2.8 im Repo übersprungen.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const agentFile = path.join(root, "agent", "Emha.Collector", "Core", "CanaryLogic.cs");
const canary = require(path.join(root, "doku", "lib", "canary.js"));

test("Köderdateien: Grenzen, Adressregel, Ereignisse und Isolier-Zustände wie im Agenten", { skip: !fs.existsSync(agentFile) && "Agent 2.8 (CanaryLogic.cs) noch nicht im Repo" }, () => {
  const src = fs.readFileSync(agentFile, "utf8");
  const num = (re) => {
    const m = src.match(re);
    assert.ok(m, `nicht gefunden: ${re}`);
    return m.slice(1).map(Number);
  };
  assert.deepEqual(num(/const int MaxCount = (\d+);/), [canary.MAX_COUNT]);
  assert.deepEqual(num(/const int MaxPaths = (\d+);/), [canary.MAX_PATHS]);
  assert.deepEqual(num(/Int\(e, "count", (\d+), (\d+), MaxCount\)/), [canary.DEFAULT_COUNT, 1]);
  assert.deepEqual(num(/Int\(e, "isolateDelaySeconds", (\d+), (\d+), (\d+)\)/), [0, 0, canary.MAX_DELAY_SECONDS]);
  assert.deepEqual(num(/Int\(e, "deadmanHours", (\d+), (\d+), (\d+)\)/), [canary.DEFAULT_DEADMAN_HOURS, 0, canary.MAX_DEADMAN_HOURS]);
  assert.deepEqual(num(/hosts\.Count >= (\d+)\) break;/), [canary.MAX_HOSTS]);
  assert.deepEqual(num(/p\.Length is < (\d+) or > (\d+)/), [3, 240]);
  const hostRe = src.match(/HostRe = new\("([^"]+)"/);
  assert.ok(hostRe);
  assert.equal(hostRe[1], canary.HOST_RE.source, "Hostnamen-Regel gleich");
  for (const code of [...src.matchAll(/CanaryEvent\.\w+ => "(\w+)"/g)].map((m) => m[1]).filter((c) => c !== "none")) {
    assert.ok(Object.prototype.hasOwnProperty.call(canary.EVENTS, code), `Ereignis ${code} ohne Wort in doku`);
  }
  const states = [...src.matchAll(/^\s*"(\w+)" => (?:delaySeconds|"Isolierung|"isoliert)/gm)].map((m) => m[1]);
  assert.ok(states.length >= 5, `Isolier-Zustände im Agenten gefunden: ${states.join(", ")}`);
  for (const s of [...states, "none"]) assert.ok(Object.prototype.hasOwnProperty.call(canary.ISOLATION, s), `Isolier-Zustand ${s} ohne Wort in doku`);
});
