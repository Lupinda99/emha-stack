// Live-Check 2026-10-02 (doku Geräteakte, tickets gelöstes Ticket): die Übergabe-Karte kam nur in
// einem Bruchteil der Versuche. Ursachen: Modellantwort mit Markdown-Zaun, rohen Zeilenumbrüchen
// oder abgeschnitten → kein JSON; Gerät als Zahl/Name/Variante, Aliasnamen (deviceKey, customer_id)
// und zu lange Freitexte → „ungültige oder zu lange Angaben“. Übergaben sind Vorbefüllung (der Mensch
// bestätigt in der Ziel-App): Freitexte werden gekürzt, unbekannte Felder ignoriert, nicht
// zuordenbare optionale Kennungen fallen mit Hinweis weg. Reine Funktionen, kein Netz.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const H = require("@emha/stack-core/assistant-handoff");

const KNOW = {
  name: "create_entry",
  title: "Wissenseintrag anlegen",
  description: "Öffnet den Editor für einen neuen Wissenseintrag.",
  params: {
    title: { type: "string", required: true, hint: "Kurzer Titel" },
    text: { type: "text", required: false, hint: "Problem und Lösung" },
    customer: { type: "customer", required: false, hint: "Kunde" },
    ticket: { type: "ticket", required: false, hint: "Ticketnummer" },
  },
  target: "/",
  permission: "know.schreiben",
  contexts: ["ticket", "customer"],
};
const TICKET = {
  name: "create_ticket",
  title: "Ticket anlegen",
  description: "Öffnet das Formular für ein neues Ticket.",
  params: {
    title: { type: "string", required: true, hint: "Betreff" },
    text: { type: "text", required: false, hint: "Beschreibung", label: "Beschreibung" },
    customer: { type: "customer", required: false, hint: "Kunde" },
    device: { type: "device", required: false, hint: "Geräteschlüssel" },
  },
  target: "/#/new",
  permission: "tickets.anlegen",
  contexts: ["device", "customer"],
};
const DEVICE = {
  name: "open_device",
  title: "Gerät öffnen",
  description: "Öffnet ein Gerät.",
  params: { customer: { type: "customer", required: true, hint: "Kunde" }, device: { type: "device", required: true, hint: "Gerät" } },
  target: "/#/geraet",
  permission: null,
  contexts: ["device"],
};
const ENTRIES = H.sanitizeCatalog([
  { app: "know", actions: [KNOW] },
  { app: "tickets", actions: [TICKET] },
  { app: "doku", actions: [DEVICE] },
]);
const base = { entries: ENTRIES, domain: "example.org" };

// --- Modellantwort → JSON ----------------------------------------------------------------------------
test("extractModelJson: Markdown-Zaun, Vorrede und Nachsatz", () => {
  const obj = { understood: true, action: "tickets.create_ticket", params: { title: "t" } };
  const body = JSON.stringify(obj, null, 2);
  for (const raw of [
    body,
    "```json\n" + body + "\n```",
    "```\n" + body + "\n```",
    "Hier ist der Vorschlag:\n```json\n" + body + "\n```\nIch hoffe, das hilft!",
    "```json " + JSON.stringify(obj) + "```",
    "Klar! " + JSON.stringify(obj) + " Viel Erfolg {mit dem Ticket}",
  ]) {
    const r = H.extractModelJson(raw);
    assert.ok(r, raw.slice(0, 40));
    assert.deepEqual(r.value, obj);
    assert.equal(r.truncated, false);
  }
});

test("extractModelJson: rohe Zeilenumbrüche und Tabs in Zeichenketten werden maskiert", () => {
  const raw = '{"understood": true, "action": "know.create_entry", "params": {"title": "VPN", "text": "Symptom:\n\tTunnel bricht ab\nLösung: MTU 1400"}}';
  assert.throws(() => JSON.parse(raw));
  const r = H.extractModelJson(raw);
  assert.equal(r.value.params.text, "Symptom:\n\tTunnel bricht ab\nLösung: MTU 1400");
  assert.equal(r.repaired, true);
});

test("extractModelJson: nachgestellte Kommas und unmaskierte Anführungszeichen im Text", () => {
  const commas = H.extractModelJson('{"a": 1, "b": [1, 2,], "c": {"d": "x",},}');
  assert.deepEqual(commas.value, { a: 1, b: [1, 2], c: { d: "x" } });
  const quotes = H.extractModelJson('{"understood": true, "description": "Ticket "FW-01" anlegen", "params": {"title": "Fehler "Zugriff verweigert" am Drucker"}}');
  assert.equal(quotes.value.description, 'Ticket "FW-01" anlegen');
  assert.equal(quotes.value.params.title, 'Fehler "Zugriff verweigert" am Drucker');
  // Fehlendes Komma zwischen zwei Feldern (Zeilenumbruch, dann gleich der nächste Schlüssel).
  const comma = H.extractModelJson('{"understood": true, "description": "Ticket anlegen"\n  "params": {"title": "FW-01"\n "device": "g12"}}');
  assert.deepEqual(comma.value, { understood: true, description: "Ticket anlegen", params: { title: "FW-01", device: "g12" } });
  assert.equal(H.extractModelJson('{"title": "Er sagte "Hallo" und ging", "b": 1}').value.title, 'Er sagte "Hallo" und ging', "kein Leerraum vor dem Anführungszeichen → Text");
  // Ein Anführungszeichen mit Doppelpunkt danach beendet im Wert NICHT die Zeichenkette.
  const colon = H.extractModelJson('{"text": "Meldung "Zugriff verweigert": Treiber neu", "b": 1}');
  assert.equal(colon.value.text, 'Meldung "Zugriff verweigert": Treiber neu');
  assert.equal(colon.value.b, 1);
});

test("extractModelJson: abgeschnittene Antwort wird geschlossen (truncated), parseModelJson bleibt bei null", () => {
  const cut = '```json\n{"understood": true, "action": "know.create_entry", "description": "Eintrag", "params": {"title": "VPN bricht ab", "text": "Seit heute bricht der Tunnel nach zehn Min';
  const r = H.extractModelJson(cut);
  assert.equal(r.truncated, true);
  assert.equal(r.value.params.title, "VPN bricht ab");
  assert.equal(r.value.params.text, "Seit heute bricht der Tunnel nach zehn Min…", "der Schnitt bleibt sichtbar");
  assert.equal(H.parseModelJson(cut), null, "unvollständig ist für eigene Aktionen nie verwertbar");
  // Halbe Schlüssel, halbe Literale und halbe Escapes fallen weg statt das Ganze zu verderben.
  assert.deepEqual(H.extractModelJson('{"a": 1, "b": tr').value, { a: 1 });
  assert.deepEqual(H.extractModelJson('{"a": 1, "bb').value, { a: 1 });
  assert.deepEqual(H.extractModelJson('{"a": 1, "b":').value, { a: 1 });
  assert.deepEqual(H.extractModelJson('{"a": "x\\u00').value, { a: "x…" });
  assert.deepEqual(H.extractModelJson('{"a": "x\\').value, { a: "x…" });
  assert.deepEqual(H.extractModelJson('{"a": [1, 2, {"b": "c').value, { a: [1, 2, { b: "c…" }] });
  assert.deepEqual(H.extractModelJson('{"a": true, "b": true').value, { a: true, b: true }, "ein ganzes Wort-Literal bleibt");
});

test("Abgeschnittene Kennung wird nie zu einer anderen gültigen (Ticket 1035 → 103, Gerät g12 → g1)", async () => {
  // Zahl am Schnitt: fällt weg, statt als kürzere Zahl stehen zu bleiben.
  assert.deepEqual(H.extractModelJson('{"a": 1, "ticket": 103').value, { a: 1 });
  assert.deepEqual(H.extractModelJson('{"a": [1, 10').value, { a: [1] });
  // Zeichenkette am Schnitt: endet auf „…“ und passt damit auf kein Kennungsmuster mehr.
  const raw = '{"understood": true, "action": "tickets.create_ticket", "params": {"title": "VPN", "customer": "k-7", "device": "g1';
  const parsed = H.parseAssistantJson(raw);
  assert.equal(parsed.params.device, "g1…");
  const r = await H.resolveHandoff({ ...base, key: parsed.action, params: parsed.params, from: "doku" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.body.params.device, undefined, "die halbe Kennung fällt weg (optional) …");
  assert.match(r.body.notice, /nicht zugeordnet/, "… mit Hinweis an der Karte");
  assert.equal(r.body.params.customer, "k-7");
});

test("extractModelJson/parseModelJson: kein Objekt → null", () => {
  for (const bad of ["", null, undefined, 42, "Dazu kann ich nichts sagen.", "[1,2]", "42", "null", "```", "}{", '{"a": undefined}', "{x}"]) {
    assert.equal(H.parseModelJson(bad), null, String(bad));
  }
  assert.equal(H.extractModelJson("Antwort {siehe unten}: kein JSON"), null);
  assert.deepEqual(H.parseModelJson('Antwort {siehe unten}: {"a": 1}'), { a: 1 }, "Klammern in der Vorrede stören nicht");
});

test("parseAssistantJson: abgeschnittene Übergabe ist verwertbar, abgeschnittene eigene Aktion nicht", () => {
  const info = {};
  const handoff = H.parseAssistantJson('{"understood": true, "action": "tickets.create_ticket", "params": {"title": "FW-01 VPN", "text": "Tunnel', info);
  assert.equal(handoff.params.title, "FW-01 VPN");
  assert.equal(info.truncated, true);
  assert.equal(H.parseAssistantJson('{"understood": true, "action": "create_connection", "params": {"port_a_id": 4'), null);
  assert.equal(H.parseAssistantJson('{"understood": true, "action": "tickets.create_ticket", "params": {'), null, "ohne Parameter nicht");
  assert.equal(H.parseAssistantJson('{"understood": true, "action": '), null);
  assert.deepEqual(H.parseAssistantJson('{"understood": false, "message": "?"}'), { understood: false, message: "?" });
});

test("describeModelText: nennt nur die Form der Antwort, nie ihren Inhalt", () => {
  const d = H.describeModelText('```json\n{"title": "Geheimer Kundenname GmbH", "text": "abc');
  assert.equal(d.fenced, true);
  assert.equal(d.json, "truncated");
  assert.ok(d.length > 10);
  assert.doesNotMatch(JSON.stringify(d), /Geheimer|Kundenname|abc/);
  assert.equal(H.describeModelText("kein json").json, "none");
  assert.equal(H.describeModelText('{"a":1}').json, "ok");
  assert.equal(H.describeModelText("{x}").json, "invalid");
});

// --- Parameter: Aliasnamen, verschachtelte Werte -------------------------------------------------------
test("normalizeParams: Aliasnamen werden den Katalognamen zugeordnet, Zusatzfelder fallen weg", () => {
  const v = H.normalizeParams(TICKET, {
    subject: "Firewall startet neu", description: "Seit heute früh", customer_id: 7, deviceKey: "g12",
    priority: "hoch", category: "Netzwerk", url: "https://evil.example",
  });
  assert.deepEqual(v, { title: "Firewall startet neu", text: "Seit heute früh", customer: "7", device: "g12" });
  assert.deepEqual(H.normalizeParams(TICKET, { title: "t", customerId: "7", device_id: 12 }), { title: "t", customer: "7", device: "12" });
  assert.deepEqual(H.normalizeParams(TICKET, { Titel: "t", Beschreibung: "b", Kunde: "Musterbau GmbH", Gerät: "FW-01" }), { title: "t", text: "b", customer: "Musterbau GmbH", device: "FW-01" });
});

test("normalizeParams: Objekte und Listen als Werte werden entpackt, Wahrheitswerte fallen weg", () => {
  const v = H.normalizeParams(TICKET, {
    title: { text: "Firewall" }, text: ["Symptom: kein VPN", "Lösung: Neustart"],
    customer: { id: 7, name: "Musterbau GmbH" }, device: { key: "g12", name: "FW-01" },
  });
  assert.deepEqual(v, { title: "Firewall", text: "Symptom: kein VPN; Lösung: Neustart", customer: "7", device: "g12" });
  assert.deepEqual(H.normalizeParams(TICKET, { title: true, device: false }), {});
  assert.deepEqual(H.normalizeParams(TICKET, null), {});
  // Der Katalogname gewinnt; ist sein Wert für einen strengen Typ unbrauchbar, zählt ein gültiger Alias.
  assert.equal(H.normalizeParams(TICKET, { device: "FW-01", deviceKey: "g12" }).device, "g12");
  assert.equal(H.normalizeParams(TICKET, { title: "a", subject: "b" }).title, "a");
  // Idempotent: zweimal angewendet ändert nichts.
  const once = H.normalizeParams(TICKET, { subject: "x", customer_id: 7, device: { key: "g12" } });
  assert.deepEqual(H.normalizeParams(TICKET, once), once);
});

test("validateParams (lenient): Freitext gekürzt an der Wortgrenze, Trenner und Markdown weg, ungültige optionale Kennungen fallen weg", () => {
  const long = "Wort ".repeat(80).trim();
  const r = H.validateParams(TICKET, { title: long, text: "y".repeat(900), customer: "a b", device: "x7" }, { lenient: true });
  assert.equal(r.ok, true);
  assert.ok(r.values.title.length <= 200);
  assert.ok(r.values.title.endsWith("…"));
  assert.doesNotMatch(r.values.title, /Wor…$/, "an der Wortgrenze gekürzt");
  assert.equal(r.values.text.length, 600);
  assert.equal(r.values.customer, undefined);
  assert.equal(r.values.device, undefined);
  assert.deepEqual(r.adjusted.truncated.sort(), ["text", "title"]);
  assert.deepEqual(r.adjusted.dropped.sort(), ["customer", "device"]);
  const tidy = H.validateParams(TICKET, { title: "Firewall FW-01 - ", text: "**Symptom:** kein VPN ## Lösung `reboot`" }, { lenient: true });
  assert.equal(tidy.values.title, "Firewall FW-01");
  assert.equal(tidy.values.text, "Symptom: kein VPN Lösung reboot");
  assert.equal(H.validateParams(TICKET, { title: "Störung –" }, { lenient: true }).values.title, "Störung");
  assert.equal(H.validateParams(TICKET, { title: "G12-Ausfall", device: "G12" }, { lenient: true }).values.device, "g12");
  // Pflichtfelder bleiben Pflicht, auch tolerant.
  assert.equal(H.validateParams(TICKET, { text: "x" }, { lenient: true }).ok, false);
  assert.equal(H.validateParams(DEVICE, { customer: "7", device: "FW-01" }, { lenient: true }).ok, false, "Pflicht-Kennung ungültig → abgelehnt");
  // Ohne lenient bleibt alles beim Alten (ablehnend).
  assert.equal(H.validateParams(TICKET, { title: long }).error, "too_long");
});

// --- Von der Modellantwort zur Übergabe (tolerant) ------------------------------------------------------
test("resolveHandoff: zu langer Titel und Text werden gekürzt statt abgelehnt; fehlender Pflichttitel bleibt Ablehnung", async () => {
  const r = await H.resolveHandoff({ ...base, key: "know.create_entry", params: { title: "x".repeat(500), text: "y".repeat(2000) } });
  assert.equal(r.ok, true);
  const u = new URL(r.body.url);
  assert.ok(u.searchParams.get("title").length <= 200);
  assert.ok(u.searchParams.get("text").length <= 600);
  assert.deepEqual(r.adjusted.truncated.sort(), ["text", "title"]);
  const missing = await H.resolveHandoff({ ...base, key: "know.create_entry", params: { text: "nur Text" } });
  assert.equal(missing.ok, false);
  assert.equal(missing.error, "invalid_params");
  assert.equal(missing.field, "title");
});

test("resolveHandoff: eine Abfrage über 2 KB wird durch Kürzen der Freitexte passend gemacht", async () => {
  const entries = H.sanitizeCatalog([{ app: "know", actions: [{ ...KNOW, params: { title: { type: "string", required: true, hint: "" }, text: { type: "text", required: false, hint: "" }, more: { type: "text", required: false, hint: "" }, extra: { type: "text", required: false, hint: "" } } }] }]);
  const r = await H.resolveHandoff({ entries, domain: "example.org", key: "know.create_entry", params: { title: "ä".repeat(200), text: "ä ".repeat(300), more: "ä".repeat(600), extra: "ä".repeat(600) } });
  assert.equal(r.ok, true);
  const query = r.body.url.split("?")[1];
  assert.ok(query.length <= H.MAX_QUERY, `Abfrage ${query.length} Zeichen`);
  assert.ok(new URL(r.body.url).searchParams.get("title"), "der Titel bleibt");
});

test("resolveHandoff: Aliasnamen und Zahlen als Kennung führen zur Karte", async () => {
  const resolvers = { customer: async (v) => (v === "7" ? "0b9a5c1e-1111-4222-8333-444455556666" : null) };
  const r = await H.resolveHandoff({ ...base, key: "tickets.create_ticket", params: { subject: "FW-01 startet neu", customer_id: 7, deviceKey: "G12", priority: "hoch" }, resolvers });
  assert.equal(r.ok, true);
  assert.deepEqual(r.body.params, { title: "FW-01 startet neu", customer: "0b9a5c1e-1111-4222-8333-444455556666", device: "g12" });
});

test("resolveHandoff: Gerätename in Varianten (Klammern, Typ davor, Komma, Schlüssel in Klammern) wird zum Schlüssel", async () => {
  const devices = { "FW-01": "g12", "FW-02": "g13", "SW-CORE-01": "r5" };
  const asked = [];
  const nameResolvers = {
    device: async (text) => {
      asked.push(text);
      if (devices[text]) return { key: devices[text] };
      if (/^[gr][1-9]\d*$/i.test(text)) return { key: text.toLowerCase() };
      return null;
    },
  };
  const run = (device) => H.resolveHandoff({ ...base, key: "tickets.create_ticket", params: { title: "Störung", device }, nameResolvers });
  for (const [value, key] of [
    ["FW-01 (Firewall)", "g12"], ["Firewall FW-01", "g12"], ["FW-02, Serverraum", "g13"], ["„FW-02“", "g13"],
    ["SW-CORE-01 – Core-Switch", "r5"], ["Firewall (g12)", "g12"], ["FW-01 / Sophos", "g12"],
  ]) {
    const r = await run(value);
    assert.equal(r.ok, true, value);
    assert.equal(r.body.params.device, key, value);
  }
  asked.length = 0;
  await run("FW-01");
  assert.deepEqual(asked, ["FW-01"], "ein eindeutiger Name braucht genau eine Nachfrage");
});

test("resolveHandoff: unbekanntes optionales Gerät fällt mit Hinweis weg, mehrdeutig fragt nach, Pflicht fragt nach", async () => {
  const nameResolvers = { device: async (text) => (text === "Drucker" ? { candidates: ["Drucker EG", "Drucker OG"] } : null) };
  const none = await H.resolveHandoff({ ...base, key: "tickets.create_ticket", params: { title: "Toaster defekt", device: "Toaster im Flur" }, nameResolvers });
  assert.equal(none.ok, true);
  assert.equal(none.body.params.device, undefined);
  assert.match(none.body.notice, /Gerät „Toaster im Flur“ habe ich nicht zugeordnet/);
  assert.deepEqual(none.body.prefilled, ["Titel"]);
  const many = await H.resolveHandoff({ ...base, key: "tickets.create_ticket", params: { title: "t", device: "Drucker" }, nameResolvers });
  assert.equal(many.error, "clarify");
  assert.match(many.message, /In Frage kommen: Drucker EG, Drucker OG/);
  const required = await H.resolveHandoff({ ...base, key: "doku.open_device", params: { customer: "7", device: "Toaster" }, nameResolvers });
  assert.equal(required.ok, false);
  assert.equal(required.error, "clarify");
  // Ohne Auflösung (kein Kunde im Blick) fällt der Name als optionales Feld ebenfalls mit Hinweis weg.
  const plain = await H.resolveHandoff({ ...base, key: "tickets.create_ticket", params: { title: "t", device: "PC-LAGER" } });
  assert.equal(plain.ok, true);
  assert.match(plain.body.notice, /PC-LAGER/);
});

test("resolveHandoff: prefilled nennt genau die übergebenen Felder, mit Beschriftung aus dem Katalog", async () => {
  const r = await H.resolveHandoff({ ...base, key: "tickets.create_ticket", params: { title: "t", text: "b", device: "g12" } });
  assert.deepEqual(r.body.prefilled, ["Titel", "Beschreibung", "Gerät"]);
  const only = await H.resolveHandoff({ ...base, key: "tickets.create_ticket", params: { title: "t" } });
  assert.deepEqual(only.body.prefilled, ["Titel"]);
});

test("resolveHandoff: Beschreibung ohne Markdown; behauptet das Modell eine Vorbefüllung, gilt der Katalogtext", async () => {
  const md = await H.resolveHandoff({ ...base, key: "tickets.create_ticket", params: { title: "t" }, description: "**Ticket** für `FW-01` anlegen" });
  assert.equal(md.body.description, "Ticket für FW-01 anlegen");
  const claim = await H.resolveHandoff({ ...base, key: "tickets.create_ticket", params: { title: "t" }, description: "Öffnet das Ticketformular, Beschreibung ist vorbefüllt." });
  assert.equal(claim.body.description, TICKET.description);
});

test("resolveHandoff: from darf eine Funktion der geprüften Werte sein", async () => {
  const resolvers = { ticket: async (v) => (v === "12" ? "1021" : null) };
  const r = await H.resolveHandoff({ ...base, key: "know.create_entry", params: { title: "t", ticketId: 12 }, resolvers, from: (values) => (values.ticket ? `tickets:T-${values.ticket}` : "tickets") });
  assert.equal(new URL(r.body.url).searchParams.get("from"), "tickets:T-1021");
  const bad = await H.resolveHandoff({ ...base, key: "know.create_entry", params: { title: "t" }, from: () => "x y" });
  assert.equal(new URL(bad.body.url).searchParams.get("from"), null);
});

test("rejectionInfo: Grund und Feldnamen für das Protokoll, nie Werte", () => {
  const info = H.rejectionInfo({
    key: "tickets.create_ticket",
    params: { title: "Geheimer Kunde GmbH", "x y<script>": "z", device: "FW-01" },
    result: { ok: false, error: "invalid_params", field: "title" },
  });
  assert.deepEqual(info, { action: "tickets.create_ticket", reason: "invalid_params", field: "title", fields: ["title", "?", "device"] });
  assert.doesNotMatch(JSON.stringify(info), /Geheimer|FW-01|script/);
  assert.equal(H.rejectionInfo({ key: "rm -rf /", params: null, result: {} }).action, "?");
});

test("validateAction: optionale Beschriftung je Parameter (einzeilig, höchstens 40 Zeichen)", () => {
  const ok = H.validateAction(TICKET);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.params.text.label, "Beschreibung");
  assert.equal("label" in ok.value.params.title, false, "ohne Angabe kein Feld");
  assert.equal(H.validateAction({ ...TICKET, params: { title: { type: "string", required: true, hint: "", label: "x".repeat(41) } } }).ok, false);
  assert.equal(H.validateAction({ ...TICKET, params: { title: { type: "string", required: true, hint: "", label: 5 } } }).ok, false);
});

test("promptSection: Freitexte nennen ihre Höchstlänge, Kennungen nicht", () => {
  const text = H.promptSection(ENTRIES, { exclude: "doku" });
  assert.match(text, /title \(Pflicht, Text, höchstens 200 Zeichen/);
  assert.match(text, /text \(optional, Text, höchstens 600 Zeichen/);
  assert.match(text, /device \(optional, Geräteschlüssel —/);
});
