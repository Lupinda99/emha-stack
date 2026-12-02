"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createLimiter } = require("../lib/ratelimit");

test("Mengenbremse: abgelaufene Schlüssel wechselnder App-Namen werden wieder entfernt", () => {
  let t = 0;
  const limiter = createLimiter({ perApp: 2, total: 100000, windowMs: 1000, now: () => t });
  for (let i = 0; i < 1500; i++) limiter.check("send", `app-${i}`);
  assert.ok(limiter.size() > 1000);
  t = 5000;
  assert.equal(limiter.check("send", "neu"), 0);
  assert.ok(limiter.size() <= 3, `Schlüssel nach dem Aufräumen: ${limiter.size()}`);
  // Die Grenze je App gilt weiterhin.
  assert.equal(limiter.check("send", "neu"), 0);
  assert.ok(limiter.check("send", "neu") > 0);
});

// F8: Abgelehnte Aufrufe einer App (z. B. Formular-Flut über tickets) dürfen den gemeinsamen
// Gesamttopf nicht leeren — sonst bekommen alle anderen Apps 429.
test("Mengenbremse: abgelehnte Aufrufe einer App verbrauchen den Gesamttopf nicht", () => {
  const limiter = createLimiter({ perApp: 60, total: 300, now: () => 1000 });
  let allowed = 0;
  for (let i = 0; i < 300; i++) if (limiter.check("send", "tickets") === 0) allowed++;
  assert.equal(allowed, 60);
  assert.equal(limiter.check("send", "doku"), 0, "andere App darf weiter senden");
  // Die Gesamtgrenze gilt weiterhin über alle Apps.
  const many = createLimiter({ perApp: 2, total: 3, now: () => 1000 });
  assert.equal(many.check("n", "a"), 0);
  assert.equal(many.check("n", "a"), 0);
  assert.ok(many.check("n", "a") > 0);
  assert.equal(many.check("n", "b"), 0);
  assert.ok(many.check("n", "c") > 0, "Gesamtgrenze");
});
