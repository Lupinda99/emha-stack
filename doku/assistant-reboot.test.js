// Audit K16: Neustart-Vorschläge des Assistenten (prepare_reboot) nur für einen Agenten des Kunden im
// Blick; die Karte nennt das Ziel aus der Datenbank, nie den Modelltext; keine Modellfelder
// (affected/objects/kind) in der Antwort. Ohne Datenbank: Pool als Stub.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { rebootProposal, REFUSAL } = require("./lib/assistant-reboot");

// Agent 5 gehört Kunde 7 (SRV-B), Agent 9 gehört Kunde 8.
const pool = {
  async query(_sql, [agentId, customerId]) {
    const rows = { "5:7": { hostname: "SRV-B", customer_name: "Muster GmbH" } };
    const hit = rows[`${agentId}:${customerId}`];
    return { rows: hit ? [hit] : [] };
  },
};
const api = { method: "POST", path: "/api/agents/5/commands" };

test("Agent des Kunden im Blick: Beschreibung und betroffenes Objekt aus der Datenbank", async () => {
  const out = await rebootProposal(pool, { scopeCustomerId: 7, params: { agent_id: 5, type: "REBOOT", params: {} }, api, risk: "critical" });
  assert.equal(out.understood, true);
  assert.equal(out.description, "Gerät „SRV-B (Muster GmbH)“ neu starten.");
  assert.deepEqual(out.affected, [{ type: "Gerät", label: "SRV-B (Muster GmbH)" }]);
  assert.equal(out.risk, "critical");
  assert.deepEqual(Object.keys(out).sort(), ["action", "affected", "api", "description", "params", "risk", "understood"]);
  const svc = await rebootProposal(pool, { scopeCustomerId: 7, params: { agent_id: 5, type: "RESTART_SERVICE", params: { service: "Spooler" } }, api, risk: "critical" });
  assert.equal(svc.description, "Dienst „Spooler“ auf „SRV-B (Muster GmbH)“ neu starten.");
});

test("fremder Agent oder kein Kunde im Blick → keine Karte", async () => {
  const foreign = await rebootProposal(pool, { scopeCustomerId: 7, params: { agent_id: 9, type: "REBOOT", params: {} }, api, risk: "critical" });
  assert.deepEqual(foreign, { understood: false, message: REFUSAL });
  for (const scope of [null, undefined, NaN]) {
    const none = await rebootProposal(pool, { scopeCustomerId: scope, params: { agent_id: 5, type: "REBOOT", params: {} }, api, risk: "critical" });
    assert.equal(none.understood, false);
  }
});

test("routes/assistant.js gibt prepare_reboot nur über rebootProposal zurück (nicht das Modellobjekt)", () => {
  const src = fs.readFileSync(path.join(__dirname, "routes", "assistant.js"), "utf8");
  const i = src.indexOf('if (parsed.action === "prepare_reboot")');
  assert.ok(i > 0);
  assert.ok(i < src.indexOf("return res.json(parsed);"), "vor der allgemeinen Antwort");
  assert.match(src.slice(i, i + 300), /return res\.json\(await rebootProposal\(pool, \{ scopeCustomerId, params: validParams/);
});
