// Übergabe aus dem Assistenten → Editor „Neuen Eintrag erfassen“ (public/handoff-prefill.js, Paket P5).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("../public/handoff-prefill.js");

const H = (values, from = { app: "tickets", ref: "T-1035" }) => ({ from, values });

test("Ohne Übergabe (kein gültiges from) wird nichts vorbefüllt", () => {
  assert.equal(P.fromHandoff({ from: null, values: { title: "x" } }), null);
  assert.equal(P.fromHandoff(null), null);
});

test("Query → Rohtext: Titelzeile, dann der Text, getrennt durch eine Leerzeile", () => {
  const r = P.fromHandoff(H({ title: "Drucker offline", text: "Spooler neu starten, Treiber neu installieren" }));
  assert.equal(r.rawText, "Drucker offline\n\nSpooler neu starten, Treiber neu installieren");
  assert.equal(r.title, "Drucker offline");
  assert.deepEqual(r.from, { app: "tickets", ref: "T-1035" });
});

test("Mit Ticketnummer steht der Bezug in der Titelzeile und in fromTicket", () => {
  const r = P.fromHandoff(H({ title: "Drucker offline", text: "Lösung …", ticket: "1035", customer: "0b9a5c1e-1111-4222-8333-444455556666" }));
  assert.equal(r.rawText, "Aus Ticket #1035: Drucker offline\n\nLösung …");
  assert.equal(r.fromTicket, "1035");
  assert.equal(r.customer, "0b9a5c1e-1111-4222-8333-444455556666");
});

test("Nur Titel, nur Ticket oder gar nichts → kein überflüssiger Leerraum, keine Lücken", () => {
  assert.equal(P.fromHandoff(H({ title: "Nur Titel" })).rawText, "Nur Titel");
  assert.equal(P.fromHandoff(H({ ticket: "7" })).rawText, "Aus Ticket #7");
  assert.equal(P.fromHandoff(H({})).rawText, "");
  assert.equal(P.fromHandoff(H({ text: "Nur Text" })).rawText, "Nur Text");
});
