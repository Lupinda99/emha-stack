// Übergabe aus dem Assistenten → Formular „Neue Freigabe“ (public/handoff-prefill.js, Paket P5).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("../../public/handoff-prefill.js");

test("Ohne Übergabe (kein gültiges from) wird nichts vorbefüllt", () => {
  assert.equal(P.fromHandoff({ from: null, values: { title: "x", customer: "abc12345" } }), null);
  assert.equal(P.fromHandoff(null), null);
});

test("Query → Felder: Titel, Kunde (zentrale Kennung), Ticketnummer und Herkunft", () => {
  const r = P.fromHandoff({ from: { app: "tickets", ref: "T-1035" }, values: { title: "Rechnung September", customer: "0b9a5c1e-1111-4222-8333-444455556666", ticket: "1035" } });
  assert.deepEqual(r, {
    title: "Rechnung September", customerCentralId: "0b9a5c1e-1111-4222-8333-444455556666", ticketNumber: "1035", from: { app: "tickets", ref: "T-1035" },
  });
});

test("Fehlende Felder werden zu leeren Zeichenketten", () => {
  assert.deepEqual(P.fromHandoff({ from: { app: "doku", ref: "" }, values: {} }), { title: "", customerCentralId: "", ticketNumber: "", from: { app: "doku", ref: "" } });
});
