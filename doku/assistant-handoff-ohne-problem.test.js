// Live-Check 2026-10-02 (Geräteakte FW-01, 10 von 10 Versuchen): „Lege ein Ticket zu diesem Gerät an“
// ergab die Rückfrage „Was ist das Problem …?“ statt der Übergabe-Karte. Gewollt: ohne Problemtext
// trotzdem die Karte — Kunde und Gerät vorbefüllt, Betreff und Beschreibung leer, der Mensch tippt den
// Betreff im Ticketdialog. Rückfragen nur, wenn GERÄT oder KUNDE unklar sind. Diese Datei prüft
//   1. die Karte bei einer Modellantwort ohne Titel (Katalog: title/text optional, customer Pflicht),
//   2. die serverseitige Umwandlung einer Problem-Rückfrage in die Übergabe (ticketHandoffFromQuestion),
//   3. dass eine Rückfrage bleibt, wenn Gerät oder Kunde unklar sind,
//   4. die Prompt-Regel.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const foreign = require("./lib/assistant-foreign");
const H = require("@emha/stack-core/assistant-handoff");

// Katalogeintrag wie tickets/lib/assistant-catalog.js (keine Imports über App-Grenzen; scripts/test/
// assistant-create-ticket-ohne-titel.test.js prüft die echte Datei gegen dieselben Aussagen).
const CREATE_TICKET = {
  name: "create_ticket", title: "Ticket anlegen", description: "Öffnet das Formular für ein neues Ticket zu einem Kunden oder Gerät.",
  params: {
    title: { type: "string", required: false, hint: "Betreff; weglassen, wenn die Anfrage kein Problem nennt" },
    text: { type: "text", required: false, hint: "Beschreibung des Problems", label: "Beschreibung" },
    customer: { type: "customer", required: true, hint: "Kunde, für den das Ticket gilt" },
    device: { type: "device", required: false, hint: "Geräteschlüssel aus der Dokumentation" },
  },
  target: "/#/new", permission: "tickets.anlegen", contexts: ["device", "customer"],
};
const ENTRIES = H.sanitizeCatalog([{ app: "tickets", actions: [CREATE_TICKET] }]);
const CENTRAL = "0b9a5c1e-1111-4222-8333-444455556666";
const DEVICES = [{ key: "g12", name: "FW-01" }, { key: "g13", name: "FW-02" }];
const LOOKUPS = {
  entries: ENTRIES,
  domain: "beispiel.test",
  centralIdOf: async (id) => (id === 7 ? CENTRAL : null),
  deviceOfCustomer: async (key) => (DEVICES.some((d) => d.key === key) ? key : null),
  openDevice: { key: "g12", name: "FW-01" },
  scopeCustomerId: 7,
};
const query = (body) => new URLSearchParams(new URL(body.url).hash.split("?")[1] || "");

test("Katalog: ohne title und text ist die Übergabe gültig — nur Kunde und Gerät vorbefüllt", async () => {
  assert.equal(ENTRIES.length, 1);
  const body = await foreign.handoffResponse({
    ...LOOKUPS, parsed: { understood: true, action: "tickets.create_ticket", description: "Ticket zur Firewall anlegen", params: { customer: 7, device: "g12" } },
  });
  assert.equal(body.kind, "handoff", body.message || "");
  assert.deepEqual(body.prefilled, ["Kunde", "Gerät"], "die Karte nennt nur, was gesetzt ist");
  const q = query(body);
  assert.equal(q.get("customer"), CENTRAL);
  assert.equal(q.get("device"), "g12");
  assert.equal(q.get("title"), null);
  assert.equal(q.get("text"), null);
  assert.equal(q.get("from"), "doku");
});

test("Leerer Titel und leere Beschreibung (\"\", null, nur Leerraum) werfen keinen Fehler und fallen weg", async () => {
  for (const title of ["", null, "   ", "\n"]) {
    const body = await foreign.handoffResponse({
      ...LOOKUPS, parsed: { understood: true, action: "tickets.create_ticket", params: { title, text: title, customer: "7", device: "g12" } },
    });
    assert.equal(body.kind, "handoff", `Titel ${JSON.stringify(title)}: ${body.message || ""}`);
    assert.deepEqual(body.prefilled, ["Kunde", "Gerät"]);
    assert.equal(query(body).get("title"), null);
  }
});

test("Kunde fehlt in den Parametern: der Kunde im Blick wird eingesetzt; ohne Kunde bleibt es eine Ablehnung", async () => {
  const body = await foreign.handoffResponse({ ...LOOKUPS, parsed: { understood: true, action: "tickets.create_ticket", params: { device: "dieses Gerät" } } });
  assert.equal(body.kind, "handoff");
  assert.deepEqual(body.prefilled, ["Kunde", "Gerät"]);
  const none = await foreign.handoffResponse({ ...LOOKUPS, scopeCustomerId: null, openDevice: null, parsed: { understood: true, action: "tickets.create_ticket", params: {} } });
  assert.equal(none.understood, false, "ohne Kunde keine Karte");
  assert.match(none.message, /Kunde/, "die Ablehnung nennt den Kunden, nicht „ungültige Angaben“");
});

// --- Umwandlung der Rückfrage ---------------------------------------------------------------------

const ASK_PROBLEM = {
  understood: false,
  message: "Was ist das Problem mit der Firewall FW-01? Bitte beschreibe es kurz, damit ich einen Titel für das Ticket vorschlagen kann.",
};
const ctx = (over = {}) => ({ parsed: ASK_PROBLEM, message: "Lege ein Ticket zu diesem Gerät an", entries: ENTRIES, openDevice: { key: "g12", name: "FW-01" }, scopeCustomerId: 7, ...over });

async function cardFor(over) {
  const rescued = foreign.ticketHandoffFromQuestion(ctx(over));
  if (!rescued) return null;
  return foreign.handoffResponse({ ...LOOKUPS, ...over, parsed: rescued });
}

test("Rückfrage nach dem Problem + bekanntes Gerät und Kunde → Übergabe-Karte ohne Titel", async () => {
  const body = await cardFor({});
  assert.ok(body, "nicht umgewandelt");
  assert.equal(body.kind, "handoff", body.message || "");
  assert.equal(body.action, "tickets.create_ticket");
  assert.deepEqual(body.prefilled, ["Kunde", "Gerät"]);
  const q = query(body);
  assert.equal(q.get("customer"), CENTRAL);
  assert.equal(q.get("device"), "g12");
  assert.equal(q.get("title"), null);
  assert.doesNotMatch(body.description, /vorbef|Problem\?/i, "kein Behauptungs- oder Rückfragetext");
});

test("Rückfrage nach dem Problem in allen gängigen Formulierungen und Anfragen", async () => {
  const questions = [
    "Was ist das Problem?",
    "Worum geht es bei dem Ticket? Bitte nenne mir einen Titel.",
    "Welchen Betreff soll das Ticket haben?",
    "Bitte beschreibe kurz das Anliegen, dann lege ich das Ticket an.",
    "Was genau funktioniert an der Firewall nicht?",
    "Gib mir bitte noch eine Beschreibung der Störung.",
    "Beschreibe das Problem bitte in ein oder mehreren Sätzen, der Fehler ist mir noch unbekannt.",
  ];
  const messages = ["Lege ein Ticket zu diesem Gerät an", "Erstelle ein Ticket für dieses Gerät", "Ticket zu FW-01 anlegen", "Neues Ticket für die Firewall FW-01", "Kannst du hier ein Ticket eröffnen?"];
  for (const message of messages) {
    for (const q of questions) {
      const body = await cardFor({ message, parsed: { understood: false, message: q } });
      assert.ok(body && body.kind === "handoff", `${message} / ${q}`);
    }
  }
});

test("Ohne Gerätebezug in der Anfrage (Kundenakte): Karte nur mit Kunde", async () => {
  const body = await cardFor({ message: "Lege ein Ticket für diesen Kunden an", openDevice: null });
  assert.equal(body.kind, "handoff");
  assert.deepEqual(body.prefilled, ["Kunde"]);
  assert.equal(query(body).get("device"), null);
});

test("Gerät unklar → die Rückfrage bleibt", () => {
  // „dieses Gerät“, aber keins ist geöffnet.
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ openDevice: null })), null);
  // Ein anderes Gerät genannt als das geöffnete.
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ message: "Lege ein Ticket zu SW-CORE-01 an" })), null);
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ message: "Lege ein Ticket zum Gerät FW-02 an" })), null);
  // Das Modell fragt selbst nach dem Gerät oder dem Kunden (auch zusammen mit dem Problem).
  for (const q of ["Welches Gerät meinst du?", "Für welchen Kunden soll das Ticket sein?", "Welches Gerät ist betroffen und was ist das Problem?", "Zu welchem Kunden gehört das Gerät?"]) {
    assert.equal(foreign.ticketHandoffFromQuestion(ctx({ parsed: { understood: false, message: q } })), null, q);
  }
});

test("Kunde unklar (keiner im Blick) → die Rückfrage bleibt", () => {
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ scopeCustomerId: null, openDevice: null })), null);
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ scopeCustomerId: 0 })), null);
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ scopeCustomerId: "7" })), null, "nur eine geprüfte Zahl zählt");
});

test("Keine Umwandlung bei anderen Anfragen, anderen Aktionen oder fehlendem Katalog-Eintrag", () => {
  // Keine Ticket-Anfrage.
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ message: "Welche Ports sind an FW-01 frei?" })), null);
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ message: "Zeige mir die offenen Tickets zu diesem Gerät" })), null);
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ message: "Wie viele Tickets gab es dieses Jahr?" })), null);
  // Das Modell hat etwas verstanden (kein understood:false) oder fragt etwas anderes.
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ parsed: { understood: true, action: "tickets.create_ticket", params: {} } })), null);
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ parsed: { understood: false, message: "Diese Aktion kenne ich noch nicht." } })), null);
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ parsed: null })), null);
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ parsed: { understood: false } })), null);
  // Katalog ohne tickets.create_ticket (kein Recht, App nicht eingerichtet).
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ entries: [] })), null);
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ entries: undefined })), null);
  // Kein Text.
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ message: "" })), null);
  assert.equal(foreign.ticketHandoffFromQuestion(ctx({ message: undefined })), null);
});

test("Die Umwandlung setzt nie Titel, Beschreibung oder fremde Felder, nur Kunde und das geöffnete Gerät", () => {
  const rescued = foreign.ticketHandoffFromQuestion(ctx());
  assert.equal(rescued.understood, true);
  assert.equal(rescued.action, "tickets.create_ticket");
  assert.deepEqual(rescued.params, { customer: "7", device: "g12" });
  assert.ok(typeof rescued.description === "string" && rescued.description.length > 0);
});

// --- Prompt-Regel ------------------------------------------------------------------------------------

test("promptSection: Ticket ohne Problemtext → Übergabe trotzdem, title/text weglassen, Rückfrage nur bei Gerät/Kunde", () => {
  const text = foreign.promptSection(ENTRIES);
  assert.match(text, /tickets\.create_ticket/);
  assert.match(text, /title \(optional/, "der Katalog nennt den Betreff optional");
  assert.match(text, /customer \(Pflicht/);
  assert.match(text, /nennt sie keins, lass title und text weg/i);
  assert.match(text, /Rückfrage[^.]*nur[^.]*Gerät oder Kunde unklar/i);
});

test("promptRules: dieselbe Regel für den Regelblock von server.js — nur mit Katalog", () => {
  assert.equal(foreign.promptRules([]), "");
  assert.equal(foreign.promptRules(undefined), "");
  const rules = foreign.promptRules(ENTRIES);
  assert.match(rules, /^- /);
  assert.match(rules, /schlage die Übergabe trotzdem vor/i);
  assert.match(rules, /lass title und text weg/i);
  assert.match(rules, /nur nach[^.]*Gerät oder Kunde unklar/i);
  assert.ok(rules.endsWith("\n"));
  // Ohne tickets-Eintrag im Katalog gibt es nichts zu regeln.
  const know = H.sanitizeCatalog([{ app: "know", actions: [{ name: "create_entry", title: "Eintrag", description: "x", params: { title: { type: "string", required: true, hint: "t" } }, target: "/", permission: null, contexts: ["customer"] }] }]);
  assert.equal(foreign.promptRules(know), "");
});

test("routes/assistant.js: Regel im Prompt und Umwandlung vor der Übergabe-Auflösung verdrahtet", () => {
  const src = fs.readFileSync(path.join(__dirname, "routes", "assistant.js"), "utf8");
  assert.match(src, /assistantForeign\.promptRules\(assistantEntries\)/, "Regel fehlt im Regelblock");
  const rescue = src.indexOf("assistantForeign.ticketHandoffFromQuestion(");
  const handoff = src.indexOf("assistantForeign.handoffResponse(");
  assert.ok(rescue > 0, "Umwandlung fehlt");
  assert.ok(handoff > rescue, "Umwandlung muss vor handoffResponse laufen");
  assert.match(src, /parsed: handoffParsed/, "handoffResponse bekommt die umgewandelte Antwort");
});
