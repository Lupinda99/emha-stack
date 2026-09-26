// Tests für lib/db-pool.js (Tiefe-Runde P0-1): Poolgröße und Wartegrenze aus der Umgebung,
// in festen Grenzen, und ein Fehler-Handler, der den Prozess nicht sterben lässt.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const dbPool = require("./lib/db-pool");

test("Standard: 20 Verbindungen, 10 s Wartegrenze, Leerlauf 30 s", () => {
  assert.deepEqual(dbPool.poolOptions({}), { max: 20, connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000 });
});

test("PGPOOL_MAX und PGPOOL_CONNECT_TIMEOUT_MS werden übernommen und geklemmt", () => {
  assert.equal(dbPool.poolOptions({ PGPOOL_MAX: "40" }).max, 40);
  assert.equal(dbPool.poolOptions({ PGPOOL_MAX: "500" }).max, 100);
  assert.equal(dbPool.poolOptions({ PGPOOL_MAX: "0" }).max, 2);
  assert.equal(dbPool.poolOptions({ PGPOOL_MAX: "viele" }).max, 20);
  assert.equal(dbPool.poolOptions({ PGPOOL_CONNECT_TIMEOUT_MS: "100" }).connectionTimeoutMillis, 1000);
});

test("ein Fehler im Leerlauf wird protokolliert statt den Prozess zu beenden", () => {
  const pool = new EventEmitter();
  const logged = [];
  dbPool.attachErrorLog(pool, (...args) => logged.push(args.join(" ")));
  // Ohne Listener würfe emit("error") — genau das hat den Prozess bisher beendet.
  pool.emit("error", new Error("terminating connection due to administrator command"));
  assert.equal(logged.length, 1);
  assert.match(logged[0], /administrator command/);
});
