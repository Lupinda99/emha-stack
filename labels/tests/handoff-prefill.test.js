// Übergabe aus dem Assistenten → Etikettenerstellung (public/handoff-prefill.js, Paket P5).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("../public/handoff-prefill.js");

const H = (values, from = { app: "doku", ref: "" }) => ({ from, values });

test("Ohne Übergabe (kein gültiges from) wird nichts vorbefüllt", () => {
  assert.equal(P.fromHandoff({ from: null, values: { title: "x" } }), null);
  assert.equal(P.fromHandoff(null), null);
});

test("Kunde + Gerät → das Gerät aus der Dokumentation übernehmen (vorhandener Ablauf „Aus doku übernehmen“)", () => {
  const r = P.fromHandoff(H({ customer: "0b9a5c1e-1111-4222-8333-444455556666", device: "g12", title: "ignoriert" }));
  assert.deepEqual(r, { mode: "doku", centralId: "0b9a5c1e-1111-4222-8333-444455556666", deviceKeys: ["g12"], from: { app: "doku", ref: "" } });
});

test("Nur Aufdruck und Zusatz → eine Zeile im Asset-Label", () => {
  assert.deepEqual(P.fromHandoff(H({ title: "sw-core-01", text: "Serverraum EG" })), { mode: "text", title: "sw-core-01", subtitle: "Serverraum EG", from: { app: "doku", ref: "" } });
  assert.equal(P.fromHandoff(H({ text: "nur Zusatz" })).mode, "text");
});

test("Kunde ohne Gerät und ohne Text → nur geöffnet, nichts vorbefüllt", () => {
  assert.equal(P.fromHandoff(H({ customer: "abc12345" })).mode, "none");
  assert.equal(P.fromHandoff(H({})).mode, "none");
});
