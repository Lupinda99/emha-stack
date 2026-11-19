"use strict";
// Live-Check 2026-10-02: „Lege ein Ticket zu diesem Gerät an“ (ohne Problemtext) ergab 10 von 10 Mal die
// Rückfrage „Was ist das Problem?“, weil der Betreff im Katalog Pflicht war. Hier (Repo-Wurzel, ganzes
// Repo sichtbar) wird die ECHTE Katalogdatei von tickets gegen die kanonische Übergabe-Bibliothek
// geprüft: Betreff und Beschreibung optional, Kunde Pflicht, Gerät optional — und ein leerer Betreff
// wirft keinen Fehler, sondern fällt weg. Die Karte nennt nur, was gesetzt ist.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const H = require(path.join(ROOT, "packages", "stack-core", "assistant-handoff.js"));
const { ACTIONS } = require(path.join(ROOT, "tickets", "lib", "assistant-catalog.js"));

const CREATE = ACTIONS.find((a) => a.name === "create_ticket");
const ENTRIES = H.sanitizeCatalog([{ app: "tickets", actions: ACTIONS }]);
const CENTRAL = "0b9a5c1e-1111-4222-8333-444455556666";
const resolve = (params, extra = {}) => H.resolveHandoff({
  entries: ENTRIES, key: "tickets.create_ticket", params, from: "doku", domain: "beispiel.test",
  resolvers: { customer: async (v) => (v === "7" ? CENTRAL : null) }, ...extra,
});

test("tickets.create_ticket: title/text optional, customer Pflicht, device optional", () => {
  assert.ok(CREATE, "create_ticket fehlt");
  const p = CREATE.params;
  assert.equal(p.title.required, false);
  assert.equal(p.text.required, false);
  assert.equal(p.customer.required, true);
  assert.equal(p.device.required, false);
  const v = H.validateAction(CREATE);
  assert.equal(v.ok, true);
  assert.equal(v.value.params.title.required, false, "das Schema der Bibliothek erhält required:false");
  assert.equal(v.value.params.customer.required, true);
});

test("Prompt-Abschnitt: Betreff optional, Kunde Pflicht", () => {
  const text = H.promptSection(ENTRIES, { exclude: "doku" });
  assert.match(text, /title \(optional, Text, höchstens \d+ Zeichen — Betreff; weglassen/);
  assert.match(text, /customer \(Pflicht, Kunde/);
  assert.match(text, /device \(optional, Geräteschlüssel/);
});

test("Übergabe ohne Titel und Beschreibung: Karte mit Kunde und Gerät, ohne title/text in der Adresse", async () => {
  const r = await resolve({ customer: "7", device: "g12" });
  assert.equal(r.ok, true, r.message || r.error);
  assert.deepEqual(r.body.prefilled, ["Kunde", "Gerät"]);
  const q = new URLSearchParams(new URL(r.body.url).hash.split("?")[1]);
  assert.equal(q.get("customer"), CENTRAL);
  assert.equal(q.get("device"), "g12");
  assert.equal(q.get("title"), null);
  assert.equal(q.get("text"), null);
  assert.equal(q.get("from"), "doku");
  assert.deepEqual(r.adjusted.dropped, [], "nichts „angepasst“: ein fehlender optionaler Wert ist normal");
});

test("Leerer Titel, nur Leerraum, null und Aliasname ohne Wert werfen nie, der Titel fällt weg", async () => {
  for (const title of ["", "   ", "\n\t", null, undefined]) {
    const r = await resolve({ title, text: title, customer: "7" });
    assert.equal(r.ok, true, `Titel ${JSON.stringify(title)}`);
    assert.deepEqual(r.body.prefilled, ["Kunde"]);
  }
  const alias = await resolve({ subject: "", customer_id: 7, deviceKey: "g12" });
  assert.equal(alias.ok, true);
  assert.deepEqual(alias.body.prefilled, ["Kunde", "Gerät"]);
});

test("Mit Problemtext bleibt alles wie bisher: Titel und Beschreibung werden vorbefüllt", async () => {
  const r = await resolve({ title: "FW-01 startet neu", text: "Seit gestern mehrfach.", customer: "7", device: "g12" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.body.prefilled, ["Titel", "Beschreibung", "Kunde", "Gerät"]);
});

test("Ohne Kunde keine Übergabe (Pflicht), mit der Fehlerart invalid_params und dem Feld customer", async () => {
  const r = await resolve({ title: "FW-01 startet neu", device: "g12" });
  assert.equal(r.ok, false);
  assert.equal(r.error, "invalid_params");
  assert.equal(r.field, "customer");
  // Ein Kunde, den der Server nicht zuordnen kann, ist dasselbe: keine halbe Karte.
  const unknown = await resolve({ customer: "999" });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.field, "customer");
});

test("tickets-Ticketdialog setzt bei einer Übergabe ohne Betreff den Fokus ins Titelfeld", () => {
  const src = fs.readFileSync(path.join(ROOT, "tickets", "public", "app.js"), "utf8");
  assert.match(src, /if \(!existing && p\.handoffFrom && !t\.title\) overlay\.querySelector\("#tf-title"\)\.focus\(\);/);
});
