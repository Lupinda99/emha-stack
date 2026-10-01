// Übergabe aus dem Assistenten → Dialog „Durchlauf anlegen“ (public/handoff-prefill.js, Paket P5).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("../public/handoff-prefill.js");

test("Ohne Übergabe (kein gültiges from) wird nichts vorbefüllt", () => {
  assert.equal(P.fromHandoff({ from: null, values: { title: "x" } }), null);
  assert.equal(P.fromHandoff(null), null);
});

test("Query → Felder: Betreff, Kunde, Gerät und Herkunft", () => {
  const r = P.fromHandoff({ from: { app: "tickets", ref: "T-1035" }, values: { title: "Neuer Mitarbeiter M. Muster", customer: "0b9a5c1e-1111-4222-8333-444455556666", device: "g12" } });
  assert.deepEqual(r, {
    subject: "Neuer Mitarbeiter M. Muster", customer: "0b9a5c1e-1111-4222-8333-444455556666", deviceKey: "g12", from: { app: "tickets", ref: "T-1035" },
  });
});

test("Fehlende Felder werden zu leeren Zeichenketten", () => {
  assert.deepEqual(P.fromHandoff({ from: { app: "doku", ref: "" }, values: {} }), { subject: "", customer: "", deviceKey: "", from: { app: "doku", ref: "" } });
});
