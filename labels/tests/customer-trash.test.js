"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TRASH_MESSAGE, isTrashed, withoutTrashed } = require("../lib/customer-trash");
const { createCustomersProxy } = require("../lib/customers-proxy");
const { createTemplateStore } = require("../lib/templates");

// Papierkorb des Kundenstamms in labels (Variante B): Vorlagen mit customerCentralId.

const quiet = { warn() {} };

test("Vorlagenliste ohne Vorlagen von Papierkorb-Kunden; Freitext-Vorlagen bleiben", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-trash-"));
  const store = createTemplateStore(path.join(dir, "templates.json"));
  const a = store.save({ name: "A", type: "asset", formatId: "f", customerName: "Weg GmbH", customerCentralId: "c1" });
  const b = store.save({ name: "B", type: "asset", formatId: "f", customerName: "Da GmbH", customerCentralId: "c2" });
  const c = store.save({ name: "C", type: "asset", formatId: "f", customerName: "Freitext" });
  const trashed = new Set(["c1"]);
  assert.deepEqual(withoutTrashed(store.list(), trashed).map((t) => t.id).sort(), [b.id, c.id].sort());
  assert.equal(isTrashed(store.get(a.id), trashed), true);
  assert.equal(isTrashed(store.get(c.id), trashed), false);
  // Leere Menge (Kundenstamm nicht erreichbar): nichts ausblenden.
  assert.equal(withoutTrashed(store.list(), new Set()).length, 3);
  assert.equal(TRASH_MESSAGE, "Kunde im Papierkorb");
});

test("trashedIds(): gelöschte Kunden, geteilter Cache mit list(), tolerant bei Ausfall", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return { ok: true, json: async () => ({ customers: [{ id: "c1", name: "A", deletedAt: 5 }, { id: "c2", name: "B" }] }) };
  };
  const proxy = createCustomersProxy({ app: "labels", secret: "s", fetchImpl, log: quiet });
  assert.deepEqual([...(await proxy.trashedIds())], ["c1"]);
  assert.deepEqual((await proxy.list()).customers.map((c) => c.id), ["c2"]);
  assert.equal(calls, 1);

  const down = createCustomersProxy({ app: "labels", secret: "s", fetchImpl: async () => { throw new Error("x"); }, log: quiet });
  assert.equal((await down.trashedIds()).size, 0);
});

test("Zusammengeführte Kunden sind kein Papierkorb; Ziel im Papierkorb nimmt die Quelle mit", () => {
  const { trashedIdsOf } = require("../lib/customers-proxy");
  const ids = trashedIdsOf([
    { id: "A", deletedAt: 5, mergedInto: "B" },
    { id: "B" },
    { id: "C", deletedAt: 5, mergedInto: "D" },
    { id: "D", deletedAt: 9 },
    { id: "E", deletedAt: 5 },
  ]);
  assert.deepEqual([...ids].sort(), ["C", "D", "E"]);
});

test("trashedIds(): Fehlschlag behält den letzten bekannten Stand, abgelaufen = alter Stand sofort", async () => {
  let t = 0;
  let fail = false;
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (fail) throw new Error("down");
    return { ok: true, json: async () => ({ customers: [{ id: "c1", name: "X", deletedAt: 1 }] }) };
  };
  const proxy = createCustomersProxy({ app: "t", secret: "s", fetchImpl, now: () => t, log: quiet });
  assert.equal((await proxy.trashedIds()).has("c1"), true);
  fail = true;
  t = 61000;
  assert.equal((await proxy.trashedIds()).has("c1"), true);
  await new Promise((r) => setImmediate(r));
  assert.equal((await proxy.trashedIds()).has("c1"), true);
  assert.equal(calls, 2, "nach dem Fehlschlag kein weiterer Abruf innerhalb cacheMs");
});
