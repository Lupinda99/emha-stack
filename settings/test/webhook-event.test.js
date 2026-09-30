// Welle 4 (API & Webhooks): tickets meldet einen nach Dauerfehlern abgeschalteten Webhook als
// eigenes Ereignis — Glocke und Mail, abwählbar in „Mein Konto“, wie jedes Ereignis im Katalog.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EVENTS, getEvent } = require("../lib/events");

test("tickets.webhook_disabled steht im Katalog: Service Desk, Glocke an, Mail an", () => {
  const e = getEvent("tickets.webhook_disabled");
  assert.ok(e, "Ereignis fehlt — /api/internal/notify würde es ablehnen");
  assert.equal(e.app, "tickets");
  assert.equal(e.mail, true);
  assert.equal(e.inapp, true);
  assert.ok(e.label && e.audience);
  assert.equal(EVENTS.filter((x) => x.event === "tickets.webhook_disabled").length, 1);
});
