// Übergabe aus dem Assistenten → Formular „Ticket anlegen“ (public/handoff-prefill.js, Paket P5):
// aus der gelesenen Adresse werden Betreff, Beschreibung, Kunde und Gerät vorbefüllt, mit Hinweis.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("../public/handoff-prefill.js");

const H = (values, from = { app: "know", ref: "" }) => ({ from, values });

test("Ohne Übergabe (kein gültiges from) wird nichts vorbefüllt", () => {
  assert.equal(P.fromHandoff({ from: null, values: { title: "x" } }), null);
  assert.equal(P.fromHandoff(null), null);
  assert.equal(P.fromHandoff(undefined), null);
});

test("Query → Felder: Betreff, Beschreibung (text), Kunde, Gerät und Herkunft", () => {
  const r = P.fromHandoff(H({ title: "Drucker offline", text: "Treiber neu installiert", customer: "0b9a5c1e-1111-4222-8333-444455556666", device: "g12" }, { app: "doku", ref: "" }));
  assert.deepEqual(r, {
    title: "Drucker offline", description: "Treiber neu installiert",
    customer: "0b9a5c1e-1111-4222-8333-444455556666", device: "g12", from: { app: "doku", ref: "" },
  });
});

test("Fehlende Felder werden zu leeren Zeichenketten, nicht zu undefined", () => {
  const r = P.fromHandoff(H({ title: "Nur Betreff" }));
  assert.equal(r.description, "");
  assert.equal(r.customer, "");
  assert.equal(r.device, "");
});

test("Hinweiszeile: callout mit role=status, Herkunft escaped, sagt, dass erst „Ticket anlegen“ speichert", () => {
  const html = P.noticeHtml("Dokumentation · <b>x</b>", (s) => String(s).replace(/</g, "&lt;").replace(/>/g, "&gt;"));
  assert.match(html, /^<p class="callout" role="status" data-handoff-notice>Vorbefüllt aus <strong>Dokumentation · &lt;b&gt;x&lt;\/b&gt;<\/strong>\./);
  assert.match(html, /angelegt wird das Ticket erst mit „Ticket anlegen“/);
  assert.doesNotMatch(html, /<b>/);
});

test("Übergabe ohne Betreff (Assistent ohne Problemtext): Kunde und Gerät kommen an, Titel und Beschreibung sind leer, from bleibt gesetzt", () => {
  const r = P.fromHandoff(H({ customer: "0b9a5c1e-1111-4222-8333-444455556666", device: "g12" }, { app: "doku", ref: "" }));
  assert.deepEqual(r, {
    title: "", description: "", customer: "0b9a5c1e-1111-4222-8333-444455556666", device: "g12", from: { app: "doku", ref: "" },
  });
  // Der Dialog setzt den Fokus auf das Titelfeld, wenn from gesetzt und der Titel leer ist.
  assert.ok(r.from && !r.title);
});

test("Ticketdialog: Fokus ins Titelfeld bei Übergabe ohne Betreff (Quelltext-Prüfung, kein Browser)", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(src, /if \(!existing && p\.handoffFrom && !t\.title\) overlay\.querySelector\("#tf-title"\)\.focus\(\);/);
});
