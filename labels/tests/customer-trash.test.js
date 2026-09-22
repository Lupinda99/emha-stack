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
