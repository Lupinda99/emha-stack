// P17 fristen: das Ereignis des Vertragsablaufs steht im Katalog (sonst lehnt /api/internal/notify
// es mit 400 „Unbekanntes Ereignis" ab) — mit Mail und Glocke an, Zielgruppe in Worten.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { EVENTS, getEvent, APP_LABELS } = require("../lib/events");
const { validateNotify } = require("../lib/validate");

test("tickets.contract_renewal_due ist registriert: Service Desk, Mail an, Glocke an", () => {
  const e = getEvent("tickets.contract_renewal_due");
  assert.ok(e, "Ereignis fehlt im Katalog");
  assert.equal(e.app, "tickets");
  assert.equal(e.mail, true);
  assert.equal(e.inapp, true);
  assert.ok(e.label && e.audience);
  assert.ok(APP_LABELS.tickets);
  assert.equal(EVENTS.filter((x) => x.event === "tickets.contract_renewal_due").length, 1);
});

test("notify nimmt das Ereignis an (kein 400 Unbekanntes Ereignis)", () => {
  const r = validateNotify({
    app: "tickets", event: "tickets.contract_renewal_due", recipients: { users: ["a.schmidt"], groups: ["admins"] },
    subject: "Vertrag läuft bald ab", text: "Text", dedupeKey: "tickets.contract_renewal_due:2026-10-01",
  }, getEvent);
  assert.equal(r.errors, undefined, JSON.stringify(r));
  assert.equal(r.value.event, "tickets.contract_renewal_due");
});
