// Live-Check 2026-10-02, doku Geräteakte FW-01: „Lege ein Ticket zu diesem Gerät an“ ergab die
// Übergabe-Karte nur in 5 von 17 Versuchen. Diese Reihe spielt realistische Antworten des Modells
// (Haiku) durch den ganzen Weg Rohtext → parseAssistantJson → handoffResponse: mit Markdown-Zaun,
// Vorrede, Zusatzfeldern, Aliasnamen, langen Texten, kaputtem JSON, abgeschnittener Ausgabe und dem
// Gerät in allen Schreibweisen, die das Modell liefert (Zahl aus device_id, Name mit Typ, „dieses
// Gerät“). Ziel: mindestens 95 % Karten. Datenbank als Attrappe (pickByName wie in server.js).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const foreign = require("./lib/assistant-foreign");
const H = require("@emha/stack-core/assistant-handoff");

// Katalogeintrag wie tickets/lib/assistant-catalog.js (keine Imports über App-Grenzen).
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
const CUSTOMERS = [{ id: 7, name: "Musterbau GmbH", central: CENTRAL }, { id: 8, name: "Bäckerei Huber", central: "1c2d3e4f-1111-4222-8333-444455556666" }];
// Geräte des Kunden 7: g = allgemeine Geräte (Geräteakte), r = Schrankgeräte (device_id im Prompt).
const DEVICES = [
  { key: "g12", name: "FW-01" }, { key: "g13", name: "FW-02" }, { key: "g14", name: "PC-LAGER" },
  { key: "g15", name: "PC-EMPFANG" }, { key: "r5", name: "SW-CORE-01" },
];
const rows = (list, text, keyOf) => {
  const t = String(text).trim().toLowerCase();
  return list.filter((x) => x.name.toLowerCase().includes(t)).map((x) => ({ key: keyOf(x), name: x.name, exact: x.name.toLowerCase() === t }));
};
const LOOKUPS = {
  entries: ENTRIES,
  domain: "beispiel.test",
  centralIdOf: async (id) => (CUSTOMERS.find((c) => c.id === id) || {}).central || null,
  deviceByName: async (name) => foreign.pickByName(rows(DEVICES, name, (d) => d.key), name),
  deviceByNumber: async (n) => {
    const hit = DEVICES.find((d) => d.key === `r${n}`) || DEVICES.find((d) => d.key === `g${n}`);
    return hit ? { key: hit.key } : null;
  },
  deviceOfCustomer: async (key) => (DEVICES.some((d) => d.key === key) ? key : null),
  customerByName: async (name) => foreign.pickByName(rows(CUSTOMERS, name, (c) => String(c.id)), name),
  openDevice: { key: "g12", name: "FW-01" },
  scopeCustomerId: 7,
};

const J = (obj) => JSON.stringify(obj);
const P = (obj) => JSON.stringify(obj, null, 2);
const base = (params, extra = {}) => ({ understood: true, action: "tickets.create_ticket", description: "Ticket für die Firewall FW-01 anlegen", params, ...extra });
const LONG_TEXT = "Die Firewall FW-01 startet seit gestern Abend mehrfach neu, der VPN-Tunnel zur Filiale bricht dabei ab. ".repeat(15);

// Jede Antwort: Rohtext des Modells und was auf der Karte ankommen muss.
const CASES = [
  ["01 sauberes JSON", J(base({ title: "FW-01 startet neu", customer: 7, device: "g12" })), { device: "g12", customer: CENTRAL, title: "FW-01 startet neu" }],
  ["02 Markdown-Zaun", "```json\n" + P(base({ title: "FW-01 startet neu", customer: 7, device: "g12" })) + "\n```", { device: "g12" }],
  ["03 Vorrede, Zaun und Nachsatz", "Gerne, hier ist der Vorschlag:\n\n```json\n" + P(base({ title: "FW-01 startet neu", customer: 7, device: "g12" })) + "\n```\n\nDu kannst das Ticket danach noch anpassen.", { device: "g12" }],
  ["04 Gerät mit Typ in Klammern", J(base({ title: "Störung FW-01", customer: 7, device: "FW-01 (Firewall)" })), { device: "g12" }],
  ["05 Typ vor dem Gerätenamen", J(base({ title: "Störung FW-01", customer: 7, device: "Firewall FW-01" })), { device: "g12" }],
  ["06 Aliasnamen deviceKey/customer_id", J(base({ title: "FW-01 prüfen", customer_id: 7, deviceKey: "g12" })), { device: "g12", customer: CENTRAL }],
  ["07 Gerät als Zahl", J(base({ title: "FW-01 prüfen", customer: 7, device: 12 })), { device: "g12" }],
  ["08 Schlüssel groß geschrieben", J(base({ title: "FW-01 prüfen", customer: 7, device: "G12" })), { device: "g12" }],
  ["09 „dieses Gerät“", J(base({ title: "Firewall prüfen", customer: 7, device: "dieses Gerät" })), { device: "g12" }],
  ["10 Zusatzfelder", J(base({ title: "FW-01 startet neu", customer: 7, device: "g12", priority: "hoch", category: "Netzwerk", assignee: "me", url: "https://evil.example/" })), { device: "g12", noEvil: true }],
  ["11 Kunde als Name", J(base({ title: "FW-01 startet neu", customer: "Musterbau GmbH", device: "g12" })), { device: "g12", customer: CENTRAL }],
  ["12 Titel zu lang", J(base({ title: "Firewall FW-01 startet ständig neu und der VPN-Tunnel bricht ab ".repeat(6), customer: 7, device: "g12" })), { device: "g12", titleMax: 200 }],
  ["13 Beschreibung zu lang", J(base({ title: "FW-01 startet neu", text: LONG_TEXT, customer: 7, device: "g12" })), { device: "g12", textMax: 600, prefilled: ["Titel", "Beschreibung", "Kunde", "Gerät"] }],
  ["14 hängender Trenner, Markdown", J(base({ title: "Firewall FW-01 - ", customer: 7, device: "g12" }, { description: "**Ticket** zur `FW-01` anlegen" })), { device: "g12", title: "Firewall FW-01", description: "Ticket zur FW-01 anlegen" }],
  ["15 rohe Zeilenumbrüche im Text", '{"understood": true, "action": "tickets.create_ticket", "description": "Ticket anlegen", "params": {"title": "FW-01 startet neu", "text": "Symptom: Neustarts\nSeit: gestern\nBetroffen: VPN", "customer": 7, "device": "g12"}}', { device: "g12", text: "Symptom: Neustarts Seit: gestern Betroffen: VPN" }],
  ["16 nachgestellte Kommas", '{"understood": true, "action": "tickets.create_ticket", "description": "Ticket anlegen", "params": {"title": "FW-01 startet neu", "customer": 7, "device": "g12",},}', { device: "g12" }],
  ["17 unmaskierte Anführungszeichen", '{"understood": true, "action": "tickets.create_ticket", "description": "Ticket zu "FW-01" anlegen", "params": {"title": "Meldung "Link down" an FW-01", "customer": 7, "device": "g12"}}', { device: "g12", title: 'Meldung "Link down" an FW-01' }],
  ["18 abgeschnitten (max_tokens)", '```json\n{"understood": true, "action": "tickets.create_ticket", "description": "Ticket anlegen", "params": {"title": "FW-01 startet neu", "customer": 7, "device": "g12", "text": "Die Firewall startet seit gestern mehrfach neu, der VPN-Tunnel', { device: "g12", text: "Die Firewall startet seit gestern mehrfach neu, der VPN-Tunnel…" }],
  ["19 verschachtelte Werte", J(base({ title: "FW-01 startet neu", customer: { id: 7, name: "Musterbau GmbH" }, device: { key: "g12", name: "FW-01" } })), { device: "g12", customer: CENTRAL }],
  ["20 ohne Kunde, behauptete Beschreibung", J(base({ title: "FW-01 startet neu", device: "FW-01" }, { description: "Öffnet das Ticketformular, Betreff und Beschreibung sind vorbefüllt." })), { device: "g12", customer: CENTRAL, prefilled: ["Titel", "Kunde", "Gerät"], description: CREATE_TICKET.description }],
  ["21 Text als Liste, Betreff als subject", J(base({ subject: "FW-01 startet neu", text: ["Neustarts seit gestern", "VPN bricht ab"], customer: 7, device: "g12" })), { device: "g12", title: "FW-01 startet neu", text: "Neustarts seit gestern; VPN bricht ab" }],
  ["22 Schrankgerät als device_id-Zahl", J(base({ title: "Core-Switch prüfen", customer: 7, device: 5 })), { device: "r5" }],
  ["23 Name eines anderen Geräts mit Zusatz", J(base({ title: "FW-02 prüfen", customer: 7, device: "FW-02 (Firewall, Rack B)" })), { device: "g13" }],
  ["24 Schlüssel im Namen in Klammern", J(base({ title: "Störung", customer: 7, device: "Firewall (g12)" })), { device: "g12" }],
];

async function card(raw) {
  const parsed = H.parseAssistantJson(raw);
  if (parsed && typeof parsed.description === "string") parsed.description = H.scrubIds(parsed.description);
  return foreign.handoffResponse({ ...LOOKUPS, parsed });
}

for (const [name, raw, want] of CASES) {
  test(`Modellantwort ${name} → Übergabe-Karte`, async () => {
    const body = await card(raw);
    assert.ok(body, "keine Antwort");
    assert.equal(body.kind, "handoff", `keine Karte: ${body.message || "?"}`);
    const u = new URL(body.url);
    assert.equal(u.origin, "https://tickets.beispiel.test");
    const q = new URLSearchParams(u.hash.split("?")[1] || "");
    assert.equal(q.get("from"), "doku");
    assert.ok(q.get("title"), "Betreff fehlt");
    if (want.device) assert.equal(q.get("device"), want.device);
    if (want.customer) assert.equal(q.get("customer"), want.customer);
    if (want.title) assert.equal(q.get("title"), want.title);
    if (want.text) assert.equal(q.get("text"), want.text);
    if (want.titleMax) assert.ok(q.get("title").length <= want.titleMax);
    if (want.textMax) assert.ok(q.get("text").length <= want.textMax);
    if (want.prefilled) assert.deepEqual(body.prefilled, want.prefilled);
    if (want.description) assert.equal(body.description, want.description);
    if (want.noEvil) assert.doesNotMatch(body.url, /evil|priority|assignee/);
    assert.doesNotMatch(q.get("title"), /[-–—:,;]\s*$/, "kein hängender Trenner im Titel");
    assert.doesNotMatch(body.description, /\*\*|`/, "kein rohes Markdown auf der Karte");
  });
}

test("Quote: mindestens 95 % der Antworten enden in einer Karte", async () => {
  let cards = 0;
  for (const [, raw] of CASES) if ((await card(raw)).kind === "handoff") cards += 1;
  assert.ok(CASES.length >= 20);
  assert.ok(cards / CASES.length >= 0.95, `${cards} von ${CASES.length}`);
});

test("Gegenproben: mehrdeutiger Name fragt nach, unbekannte Aktion wird abgelehnt, fehlender Betreff ist keine Ablehnung", async () => {
  const many = await card(J(base({ title: "PC prüfen", customer: 7, device: "PC" })));
  assert.equal(many.understood, false);
  assert.match(many.message, /Welches Gerät meinst du mit „PC“\? In Frage kommen: PC-LAGER, PC-EMPFANG\./);
  const unknown = await card(J({ understood: true, action: "tickets.delete_all", params: { title: "x" } }));
  assert.equal(unknown.understood, false);
  // Betreff und Beschreibung sind optional (Live-Check 2026-10-02): ohne sie kommt die Karte mit Kunde und Gerät.
  const noTitle = await card(J(base({ customer: 7, device: "g12" })));
  assert.equal(noTitle.kind, "handoff");
  assert.deepEqual(noTitle.prefilled, ["Kunde", "Gerät"]);
  assert.equal(new URLSearchParams(new URL(noTitle.url).hash.split("?")[1]).get("title"), null);
  // Pflicht bleibt der Kunde: keiner genannt und keiner im Blick → keine Karte.
  const noCustomer = await foreign.handoffResponse({ ...LOOKUPS, scopeCustomerId: null, openDevice: null, parsed: H.parseAssistantJson(J(base({ title: "FW-01 prüfen" }))) });
  assert.equal(noCustomer.understood, false);
  // Ein erfundener Schlüssel, der nicht zum Kunden gehört, fällt weg (Kunde im Blick prüft ihn).
  const foreignKey = await card(J(base({ title: "t", customer: 7, device: "g99" })));
  assert.equal(foreignKey.kind, "handoff");
  assert.equal(new URLSearchParams(new URL(foreignKey.url).hash.split("?")[1]).get("device"), null);
  // Der Kunde aus dem Blick ergänzt nur, wenn das Modell keinen nennt — ein anderer genannter Kunde bleibt.
  const other = await card(J(base({ title: "t", customer: 8 })));
  assert.equal(new URLSearchParams(new URL(other.url).hash.split("?")[1]).get("customer"), CUSTOMERS[1].central);
});

test("pickByName: genau ein exakter Treffer oder genau ein Teiltreffer wird zum Schlüssel, sonst Kandidaten", () => {
  assert.deepEqual(foreign.pickByName([{ key: "g12", name: "FW-01", exact: true }, { key: "g16", name: "FW-01-alt", exact: false }], "FW-01"), { key: "g12" });
  assert.deepEqual(foreign.pickByName([{ key: "g16", name: "FW-01-alt", exact: false }], "FW-01"), { key: "g16" });
  assert.deepEqual(foreign.pickByName([{ key: "g16", name: "FW-01-alt", exact: false }], "FW"), { candidates: ["FW-01-alt"] }, "ein Teiltreffer zählt erst ab drei Zeichen");
  assert.deepEqual(foreign.pickByName([{ key: "g1", name: "PC-LAGER", exact: false }, { key: "g2", name: "PC-EMPFANG", exact: false }], "PC"), { candidates: ["PC-LAGER", "PC-EMPFANG"] });
  assert.deepEqual(foreign.pickByName([{ key: "g1", name: "Drucker", exact: true }, { key: "r2", name: "Drucker", exact: true }], "Drucker"), { candidates: ["Drucker (g1)", "Drucker (r2)"] });
  assert.equal(foreign.pickByName([], "x"), null);
});

test("deviceResolver: geöffnetes Gerät, Zahl, Schlüssel im Text und Namensgrenzen", async () => {
  const resolve = foreign.deviceResolver({
    openDevice: { key: "g12", name: "PC" },
    byName: async (t) => (t === "PC-LAGER" ? { key: "g14" } : null),
    byNumber: async (n) => (n === 5 ? { key: "r5" } : null),
  });
  assert.deepEqual(await resolve("dieses Gerät"), { key: "g12" });
  assert.deepEqual(await resolve("das geöffnete Gerät"), { key: "g12" });
  assert.deepEqual(await resolve("PC (Arbeitsplatz)"), { key: "g12" });
  assert.deepEqual(await resolve("PC-LAGER"), { key: "g14" }, "der Name des geöffneten Geräts als Teil eines anderen Namens zählt nicht");
  assert.deepEqual(await resolve("12"), { key: "g12" });
  assert.deepEqual(await resolve("5"), { key: "r5" });
  assert.deepEqual(await resolve("Switch (r7)"), { key: "r7" });
  assert.deepEqual(await resolve("Geräteschlüssel G7"), { key: "g7" });
  assert.equal(await resolve("Toaster"), null);
  assert.equal(foreign.deviceResolver({}), null, "ohne Kunde im Blick keine Auflösung");
});
