// profile: ein abgebrochener Leerlauf-Client (Postgres-Neustart) darf den Prozess nicht beenden.
// pg.Pool ist ein EventEmitter: ohne 'error'-Handler wirft emit("error") und der Dienst stürzt ab.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { guardPool } = require("../server");

test("ohne Handler beendet ein Pool-Fehler den Prozess (Ausgangslage)", () => {
  assert.throws(() => new EventEmitter().emit("error", new Error("terminating connection due to administrator command")));
});

test("guardPool fängt den Fehler ab, protokolliert ihn und gibt denselben Pool zurück", (t) => {
  const pool = new EventEmitter();
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  assert.equal(guardPool(pool), pool);
  assert.doesNotThrow(() => pool.emit("error", new Error("terminating connection due to administrator command")));
  assert.equal(logged.length, 1);
  assert.match(logged[0], /Leerlauf verloren.*administrator command/);
});

test("start() baut den Pool mit guardPool", () => {
  const src = require("node:fs").readFileSync(require.resolve("../server"), "utf8");
  assert.match(src, /const pool = guardPool\(new Pool\(/);
});
