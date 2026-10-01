// Übergabe an andere Apps im doku-Assistenten (Paket P5, lib/assistant-foreign.js): Fremd-Aktionen
// im Prompt, Modellantwort „app.aktion“ → Übergabe mit gebauter URL. Reine Funktionen, kein Netz,
// keine Datenbank (die Kundenauflösung wird als Funktion hereingereicht).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const foreign = require("./lib/assistant-foreign");
const H = require("./lib/assistant-handoff");
const CATALOG = require("./lib/assistant-catalog");

const KNOW = {
  name: "create_entry", title: "Wissenseintrag anlegen", description: "Öffnet den Editor für einen neuen Wissenseintrag.",
  params: { title: { type: "string", required: true, hint: "Titel" }, text: { type: "text", required: false, hint: "Text" }, customer: { type: "customer", required: false, hint: "Kunde" } },
  target: "/", permission: "know.schreiben", contexts: ["customer"],
};
const LABELS = {
  name: "print_label", title: "Etikett drucken", description: "Öffnet die Etikettenerstellung.",
  params: { title: { type: "string", required: false, hint: "Aufdruck" }, customer: { type: "customer", required: false, hint: "Kunde" }, device: { type: "device", required: false, hint: "Gerät" } },
  target: "/", permission: "labels.drucken", contexts: ["device"],
};
const ENTRIES = H.sanitizeCatalog([
  { app: "know", actions: [KNOW] }, { app: "labels", actions: [LABELS] }, { app: "doku", actions: CATALOG.ACTIONS },
]);
const CENTRAL = "0b9a5c1e-1111-4222-8333-444455556666";
const centralIdOf = async (id) => (id === 7 ? CENTRAL : null);
const base = { entries: ENTRIES, domain: "beispiel.test", centralIdOf };

test("promptSection: Fremd-Aktionen mit vollem Namen, ohne doku selbst, mit Hinweis auf customer_id", () => {
  const text = foreign.promptSection(ENTRIES);
  assert.match(text, /know\.create_entry/);
  assert.match(text, /labels\.print_label/);
  assert.doesNotMatch(text, /doku\.open_device/, "doku schlägt sich nicht selbst vor");
  assert.match(text, /customer_id/);
  assert.equal(foreign.promptSection([]), "", "ohne Katalog bleibt der Prompt wie bisher");
});

test("handoffResponse: Fremd-Aktion → Übergabe, Kunde aus customer_id zur zentralen Kennung aufgelöst", async () => {
  const body = await foreign.handoffResponse({ ...base, parsed: {
    understood: true, action: "labels.print_label", description: "Etikett für den Switch drucken",
    params: { title: "sw-core-01", customer: 7, device: "g12" },
  } });
  assert.equal(body.understood, true);
  assert.equal(body.kind, "handoff");
  assert.equal(body.app, "labels");
  const u = new URL(body.url);
  assert.equal(u.origin, "https://labels.beispiel.test");
  assert.equal(u.searchParams.get("title"), "sw-core-01");
  assert.equal(u.searchParams.get("customer"), CENTRAL);
  assert.equal(u.searchParams.get("device"), "g12");
  assert.equal(u.searchParams.get("from"), "doku");
  assert.equal(body.api, undefined);
});

test("handoffResponse: eigene Aktionen und gewöhnliche Antworten sind keine Übergabe (null → doku macht wie bisher weiter)", async () => {
  for (const parsed of [
    { understood: true, action: "rename_device", params: {} },
    { understood: true, action: "create_connection", params: {} },
    { understood: false, message: "?" },
    { understood: true },
    null, undefined,
  ]) assert.equal(await foreign.handoffResponse({ ...base, parsed }), null);
});

test("handoffResponse: unbekannter Name, eigene App, Prototyp-Namen → abgelehnt, nie eine URL", async () => {
  for (const action of ["know.loesche_alles", "doku.open_device", "evil.xx", "constructor.xx"]) {
    const body = await foreign.handoffResponse({ ...base, parsed: { understood: true, action, params: { title: "t" } } });
    assert.equal(body.understood, false, action);
    assert.equal(body.url, undefined);
    assert.ok(body.message);
  }
  // Was nicht wie „app.aktion“ aussieht, ist keine Übergabe: doku geht den bisherigen Weg weiter
  // (feste Aktionstabelle, sonst Wissens-Rückfall) — dort gibt es für „__proto__“ keinen Treffer.
  assert.equal(await foreign.handoffResponse({ ...base, parsed: { understood: true, action: "know.__proto__", params: {} } }), null);
});

test("handoffResponse: zu lange oder fehlende Pflicht-Parameter → abgelehnt; erfundene customer_id fällt weg", async () => {
  const long = await foreign.handoffResponse({ ...base, parsed: { understood: true, action: "know.create_entry", params: { title: "x".repeat(300) } } });
  assert.equal(long.understood, false);
  const missing = await foreign.handoffResponse({ ...base, parsed: { understood: true, action: "know.create_entry", params: {} } });
  assert.equal(missing.understood, false);
  const invented = await foreign.handoffResponse({ ...base, parsed: { understood: true, action: "know.create_entry", params: { title: "t", customer: 999 } } });
  assert.equal(invented.kind, "handoff");
  assert.equal(new URL(invented.url).searchParams.get("customer"), null);
});

test("handoffResponse: URL, Host und API-Angaben des Modells werden nie übernommen", async () => {
  const body = await foreign.handoffResponse({ ...base, parsed: {
    understood: true, action: "know.create_entry", description: "Öffne https://evil.example/",
    params: { title: "t", url: "https://evil.example/", host: "evil.example" }, url: "https://evil.example/x", api: { method: "DELETE", path: "/api/customers/1" },
  } });
  assert.equal(new URL(body.url).hostname, "know.beispiel.test");
  assert.doesNotMatch(body.url, /evil/);
  assert.equal(body.api, undefined);
});

test("handoffResponse: ein Fehler beim Auflösen des Kunden (Datenbank) führt nicht zum Absturz, der Kunde fällt weg", async () => {
  const body = await foreign.handoffResponse({ ...base, centralIdOf: async () => { throw new Error("db weg"); }, parsed: { understood: true, action: "know.create_entry", params: { title: "t", customer: 7 } } });
  assert.equal(body.kind, "handoff");
  assert.equal(new URL(body.url).searchParams.get("customer"), null);
});

test("Katalog von doku: lesende Ziele, kein Schreib- und kein Geheimnis-Parameter", () => {
  for (const a of CATALOG.ACTIONS) {
    assert.equal(a.permission, null, a.name);
    assert.ok(!Object.keys(a.params).some((k) => /pass|secret|token|key|credential/i.test(k)));
  }
});
