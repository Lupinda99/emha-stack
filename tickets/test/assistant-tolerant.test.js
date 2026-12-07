// Live-Check 2026-10-02, tickets-Assistent an einem gelösten Ticket: „Erstelle einen Wissenseintrag
// aus Ticket T-1021“ ergab die know-Übergabe nur 1 von 12 Mal, sonst einen Textentwurf mit rohem
// Markdown. Hier: „anlegen/erstellen“ wird zur Übergabe know.create_entry (auch wenn das Modell
// draft_knowledge wählt — der Entwurf wird zur Vorbefüllung), „Entwurf/formuliere“ bleibt Text;
// Ticketnummer und Kundenname statt Kennung werden aufgelöst; das geöffnete Ticket kommt aus dem
// Seitenkontext; Protokolle nennen Grund und Feldnamen, nie Werte. Gemocktes Modell, kein Netz.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-assistant-tolerant-"));
process.env.INTERNAL_SECRET = "test";
process.env.DOMAIN = "beispiel.test";
process.env.ANTHROPIC_API_KEY = "test-key";
delete process.env.TICKETS_SMTP_HOST;

const assistant = require("../lib/assistant");
const { SYSTEM } = require("../lib/visibility");
const H = require("@emha/stack-core/assistant-handoff");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const CENTRAL = "0b9a5c1e-1111-4222-8333-444455556666";
const KNOW = {
  name: "create_entry", title: "Wissenseintrag anlegen", description: "Öffnet den Editor für einen neuen Wissenseintrag.",
  params: {
    title: { type: "string", required: true, hint: "Titel des Eintrags" },
    text: { type: "text", required: false, hint: "Problem und Lösung in Stichworten" },
    customer: { type: "customer", required: false, hint: "Kunde" },
    ticket: { type: "ticket", required: false, hint: "Ticketnummer" },
  },
  target: "/", permission: "know.schreiben", contexts: ["ticket"],
};
const ENTRIES = H.sanitizeCatalog([{ app: "know", actions: [KNOW] }]);

let server, base, customerId, solved, open;
async function call(method, url, body) {
  const res = await fetch(base + url, { method, headers: { ...AUTH, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return res.json();
}
const db = () => require("../lib/db").getDb();

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { name: "Musterbau GmbH" })).id;
  db().prepare("UPDATE customers SET central_id = ? WHERE id = ?").run(CENTRAL, customerId);
  solved = await call("POST", "/api/tickets", { customerId, title: "VPN bricht nach 10 Minuten ab" });
  db().prepare("UPDATE tickets SET status = 'geloest', updated_at = ? WHERE id = ?").run(Date.now(), solved.id);
  open = await call("POST", "/api/tickets", { customerId, title: "Drucker druckt nicht" });
});
after(() => server.close());

// Ein Durchlauf direkt über assistant.interpret (der Mengenbegrenzer der Route bleibt außen vor).
// `replies` beantwortet die Modellaufrufe der Reihe nach.
async function run(message, replies, { entries = ENTRIES, pageContext } = {}) {
  const calls = [];
  const queue = [...replies];
  const out = await assistant.interpret({
    message, ctx: assistant.buildContext(db(), { scope: SYSTEM }), brandName: "X",
    callModel: async (request) => { calls.push(request); const r = queue.shift(); return r === undefined ? "" : r; },
    read: { loadTicket: (id) => assistant.buildTicketContext(db(), id, { scope: SYSTEM }), links: { know: "https://know.beispiel.test", runbooks: "https://runbooks.beispiel.test" } },
    handoff: { entries, domain: "beispiel.test" },
    pageContext,
  });
  return { ...out, calls };
}
const J = (o) => JSON.stringify(o);
const DRAFT =
  "Titel: VPN bricht nach 10 Minuten ab\n\n**Symptom**\nDer Tunnel bricht nach zehn Minuten ab.\n\n## Ursache\nMTU zu groß.\n\n" +
  "**Lösung:**\n- MTU auf 1400 gesetzt\n- Tunnel neu aufgebaut";
const draftChoice = () => J({ understood: true, action: "draft_knowledge", description: "Wissenseintrag **entwerfen**", params: { ticketId: solved.id } });

test("„Erstelle einen Wissenseintrag aus Ticket T-…“: draft_knowledge wird zur Übergabe, der Entwurf zur Vorbefüllung", async () => {
  const r = await run(`Erstelle einen Wissenseintrag aus Ticket T-${solved.number}`, [draftChoice(), DRAFT]);
  assert.equal(r.status, 200);
  assert.equal(r.body.kind, "handoff", r.body.message);
  assert.equal(r.body.app, "know");
  assert.equal(r.body.action, "know.create_entry");
  assert.equal(r.calls.length, 2, "Auswahl + Entwurf");
  const u = new URL(r.body.url);
  assert.equal(u.origin, "https://know.beispiel.test");
  assert.equal(u.searchParams.get("title"), "VPN bricht nach 10 Minuten ab");
  assert.equal(u.searchParams.get("text"), "Symptom: Der Tunnel bricht nach zehn Minuten ab. Ursache: MTU zu groß. Lösung: MTU auf 1400 gesetzt; Tunnel neu aufgebaut");
  assert.equal(u.searchParams.get("ticket"), String(solved.number));
  assert.equal(u.searchParams.get("customer"), CENTRAL);
  assert.equal(u.searchParams.get("from"), `tickets:T-${solved.number}`);
  assert.deepEqual(r.body.prefilled, ["Titel", "Text", "Kunde", "Ticket"]);
  assert.doesNotMatch(r.body.description, /\*\*/);
});

test("„Lege … an“ und „Öffne den Editor“ werden ebenso zur Übergabe", async () => {
  for (const message of [`Lege einen Wissenseintrag aus T-${solved.number} an`, `Öffne den Editor für einen Wissenseintrag zu T-${solved.number}`, `Wissenseintrag aus T-${solved.number} anlegen`]) {
    const r = await run(message, [draftChoice(), DRAFT]);
    assert.equal(r.body.kind, "handoff", message);
  }
});

test("„Entwirf/Formuliere/Bereite vor“ bleibt ein Textentwurf im Chat", async () => {
  for (const message of [`Entwirf einen Wissenseintrag aus T-${solved.number}`, `Formuliere einen Wissenseintrag zu T-${solved.number}`, `Bereite einen Wissenseintrag aus T-${solved.number} vor`, `Erstelle einen Entwurf für einen Wissenseintrag aus T-${solved.number}`]) {
    const r = await run(message, [draftChoice(), DRAFT]);
    assert.equal(r.body.kind, undefined, message);
    assert.ok(r.body.message.startsWith(`Entwurf eines Wissenseintrags aus T-${solved.number}`), message);
  }
});

test("Ohne know im Sammel-Katalog bleibt es auch bei „erstelle“ beim Textentwurf", async () => {
  const r = await run(`Erstelle einen Wissenseintrag aus Ticket T-${solved.number}`, [draftChoice(), DRAFT], { entries: [] });
  assert.equal(r.body.kind, undefined);
  assert.match(r.body.message, /^Entwurf eines Wissenseintrags/);
});

test("Ist der Entwurf nicht zu bekommen, kommt die Übergabe mit dem Tickettitel", async () => {
  const r = await run(`Erstelle einen Wissenseintrag aus Ticket T-${solved.number}`, [draftChoice(), ""]);
  assert.equal(r.body.kind, "handoff");
  assert.equal(new URL(r.body.url).searchParams.get("title"), "VPN bricht nach 10 Minuten ab");
  assert.deepEqual(r.body.prefilled, ["Titel", "Kunde", "Ticket"]);
});

test("Übergabe mit Ticketnummer „T-…“ und Kundenname statt Kennung wird aufgelöst", async () => {
  const r = await run("Wissenseintrag anlegen", [J({ understood: true, action: "know.create_entry", description: "Eintrag", params: { title: "VPN bricht ab", ticket: `T-${solved.number}`, customer: "Musterbau GmbH" } })]);
  assert.equal(r.body.kind, "handoff", r.body.message);
  const u = new URL(r.body.url);
  assert.equal(u.searchParams.get("ticket"), String(solved.number));
  assert.equal(u.searchParams.get("customer"), CENTRAL);
  assert.equal(u.searchParams.get("from"), `tickets:T-${solved.number}`);
  // Ticketnummer als bloße Zahl (statt ticketId) trifft ebenfalls das richtige Ticket.
  const n = await run("Wissenseintrag anlegen", [J({ understood: true, action: "know.create_entry", params: { title: "VPN", ticketNumber: solved.number } })]);
  assert.equal(new URL(n.body.url).searchParams.get("ticket"), String(solved.number));
});

test("Markdown-Zaun mit abgeschnittener Übergabe ergibt trotzdem eine Karte", async () => {
  const raw = "```json\n" + `{"understood": true, "action": "know.create_entry", "description": "Eintrag", "params": {"title": "VPN bricht ab", "ticket": ${solved.id}, "text": "Symptom: Tunnel bricht ab. Lösung: MTU auf 14`;
  const r = await run("Lege einen Wissenseintrag an", [raw]);
  assert.equal(r.body.kind, "handoff", r.body.message);
  assert.equal(new URL(r.body.url).searchParams.get("text"), "Symptom: Tunnel bricht ab. Lösung: MTU auf 14…", "der Schnitt bleibt sichtbar");
});

test("Abgeschnittene Ticketkennung wird nie zu einem anderen Ticket", async () => {
  // „ticket": 1035 bei max_tokens als „103" abgeschnitten: die Zahl fällt weg, sie wird nicht aufgelöst.
  const cut = String(solved.id * 10 + 7).slice(0, -1);
  const raw = `{"understood": true, "action": "know.create_entry", "description": "Eintrag", "params": {"title": "VPN bricht ab", "ticket": ${cut}`;
  const r = await run("Lege einen Wissenseintrag an", [raw]);
  assert.equal(r.body.kind, "handoff", r.body.message);
  assert.equal(new URL(r.body.url).searchParams.get("ticket"), null);
});

test("Der Prompt lenkt „anlegen/erstellen“ auf know.create_entry und draft_knowledge auf Entwürfe", async () => {
  const r = await run("Hallo", [J({ understood: false, message: "?" })]);
  const system = r.calls[0].system;
  assert.match(system, /know\.create_entry/);
  assert.match(system, /„anlegen“, „erstellen“/);
  assert.match(system, /draft_knowledge NUR/);
  assert.match(system, /kein Markdown, keine ```-Zäune/);
  const none = await run("Hallo", [J({ understood: false, message: "?" })], { entries: [] });
  assert.doesNotMatch(none.calls[0].system, /draft_knowledge NUR/, "ohne know-Übergabe keine Lenkung dorthin");
});

test("Das geöffnete Ticket aus dem Seitenkontext steht im Prompt und ergänzt Ticket und Kunde der Übergabe", async () => {
  const r = await run("Lege dazu einen Wissenseintrag an", [J({ understood: true, action: "know.create_entry", description: "Eintrag", params: { title: "Drucker offline" } })], { pageContext: { ticketId: String(open.id) } });
  assert.ok(r.calls[0].system.includes(`Geöffnetes Ticket: T-${open.number} (ticketId=${open.id})`));
  const u = new URL(r.body.url);
  assert.equal(u.searchParams.get("ticket"), String(open.number));
  assert.equal(u.searchParams.get("customer"), CENTRAL);
  assert.equal(u.searchParams.get("from"), `tickets:T-${open.number}`);
  // Ein unbekanntes oder kaputtes Ticket im Seitenkontext wird ignoriert.
  for (const pageContext of [{ ticketId: 999999 }, { ticketId: "x" }, "T-1", null]) {
    const x = await run("Hallo", [J({ understood: false, message: "?" })], { pageContext });
    assert.doesNotMatch(x.calls[0].system, /Geöffnetes Ticket/);
  }
});

test("Protokolle: abgelehnte Vorschläge und kaputte Antworten nennen Grund, Feldnamen und Form — nie Werte", async () => {
  const lines = [];
  const orig = { warn: console.warn, error: console.error, info: console.info };
  console.warn = console.error = console.info = (...args) => lines.push(args.map(String).join(" "));
  try {
    await run("Wissenseintrag", [J({ understood: true, action: "know.create_entry", params: { text: "Geheimtext Musterbau" } })]);
    await run("Tu was", ["Kein JSON hier, Kunde Geheim GmbH", "Immer noch kein JSON, Geheim GmbH"]);
    await run("Ticket", [J({ understood: true, action: "create_ticket", params: { customerId: 999999, title: "Geheimer Betreff" } })]);
  } finally {
    Object.assign(console, orig);
  }
  const all = lines.join("\n");
  assert.match(all, /invalid_params/);
  assert.match(all, /"fields":\["text"\]/);
  assert.match(all, /create_ticket/);
  assert.doesNotMatch(all, /Geheim/);
});

test("Das Profil leitet die Beispiele aus dem geöffneten Ticket ab (Platzhalter), nie mehr fest T-1003", () => {
  const all = [...assistant.PROFILE.examples, assistant.PROFILE.placeholder].join("\n");
  assert.doesNotMatch(all, /T-1003/);
  assert.ok(assistant.PROFILE.examples.some((e) => e.includes("{ticket}")));
  assert.ok(assistant.PROFILE.examples.some((e) => !e.includes("{")), "mindestens ein Beispiel ohne geöffnetes Ticket");
  assert.ok(assistant.PROFILE.examples.some((e) => /Wissenseintrag .*\{ticket\} an$/.test(e)), "Anlegen-Beispiel");
});
