// Tests für den prozessinternen Wecker der Befehlswarteschlange.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const bus = require("./command-bus");

test("ein wartender Abruf wird sofort geweckt", async () => {
  const started = Date.now();
  const waiting = bus.waitForAgent(42, 5000);
  setTimeout(() => bus.notifyAgent(42), 20);
  assert.equal(await waiting, true);
  assert.ok(Date.now() - started < 1000);
  assert.equal(bus.listeners("agent:42"), 0);
});

test("ohne Signal endet das Warten nach Ablauf mit false und räumt auf", async () => {
  assert.equal(await bus.waitForCommand("abc", 30), false);
  assert.equal(bus.listeners("command:abc"), 0);
});

test("ein Signal für einen anderen Agenten weckt nicht", async () => {
  const waiting = bus.waitForAgent(1, 60);
  bus.notifyAgent(2);
  assert.equal(await waiting, false);
});
