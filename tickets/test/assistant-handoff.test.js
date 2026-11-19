// Übergabe an andere Apps im Service-Desk-Assistenten (Paket P5): Fremd-Aktionen aus dem
// Sammel-Katalog stehen im Prompt, eine Modellantwort „app.aktion“ wird gegen den Katalog
// geprüft und zur Übergabe mit gebauter URL — nie mit einer URL aus dem Modelltext.
// Seit Welle A holt der Server den Sammel-Katalog selbst beim Kundenstamm; hier ersetzt
// app.setAssistantCatalog() diese Quelle. Ein Katalog im Browser-Request wird ignoriert.
// Gemocktes Modell, kein Netz.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-assistant-handoff-"));
process.env.INTERNAL_SECRET = "test";
process.env.DOMAIN = "beispiel.test";
process.env.ANTHROPIC_API_KEY = "test-key";
delete process.env.TICKETS_SMTP_HOST;

const assistant = require("../lib/assistant");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const CENTRAL = "0b9a5c1e-1111-4222-8333-444455556666";

const KNOW = {
  name: "create_entry", title: "Wissenseintrag anlegen", description: "Öffnet den Editor für einen neuen Wissenseintrag.",
  params: {
    title: { type: "string", required: true, hint: "Titel" },
    text: { type: "text", required: false, hint: "Problem und Lösung" },
    customer: { type: "customer", required: false, hint: "Kunde" },
    ticket: { type: "ticket", required: false, hint: "Ticketnummer" },
  },
  target: "/", permission: "know.schreiben", contexts: ["ticket"],
};
const LABELS = {
  name: "print_label", title: "Etikett drucken", description: "Öffnet die Etikettenerstellung.",
  params: { title: { type: "string", required: false, hint: "Aufdruck" }, device: { type: "device", required: false, hint: "Gerät" } },
  target: "/", permission: "labels.drucken", contexts: ["device"],
};
const TICKETS_OWN = {
  name: "create_ticket", title: "Ticket anlegen", description: "Öffnet das Ticketformular.",
  params: { title: { type: "string", required: true, hint: "Betreff" } }, target: "/#/new", permission: "tickets.anlegen", contexts: ["device"],
};
const CATALOG = [{ app: "know", actions: [KNOW] }, { app: "labels", actions: [LABELS] }, { app: "tickets", actions: [TICKETS_OWN] }];

// Die Route begrenzt auf 15 Anfragen je Minute und IP. Damit die Tests sich nicht gegenseitig bremsen,
// laufen sie reihum über mehrere Server-Instanzen (je eigener Zähler); der Mengen-Test hat seine eigene.
let servers = [];
let limitServer;
let customerId, ticketId, ticketNumber, lastRequest;
let reply = "";
let turn = 0;
// Was der Kundenstamm für den Nutzer liefern würde (Standard: CATALOG) und wer gefragt wurde.
let serverCatalog = CATALOG;
const catalogCalls = [];
async function withCatalog(catalog, fn) {
  const prev = serverCatalog;
  serverCatalog = catalog;
  try { return await fn(); } finally { serverCatalog = prev; }
}

async function call(method, url, { body, headers = AUTH, server = servers[turn++ % servers.length] } = {}) {
  const base = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const ask = (message, extra = {}) => call("POST", "/api/assistant/interpret", { body: { message, ...extra } });
const model = (obj) => { reply = JSON.stringify(obj); };

async function start() {
  const app = createApp();
  app.setAssistantModel(async (request) => { lastRequest = request; return reply; });
  app.setAssistantCatalog(async (user) => { catalogCalls.push(user); return serverCatalog; });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return server;
}

before(async () => {
  servers = [await start(), await start(), await start()];
  limitServer = await start();
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker druckt nicht" } })).data;
  ticketId = t.id;
  ticketNumber = t.number;
  require("../lib/db").getDb().prepare("UPDATE customers SET central_id = ? WHERE id = ?").run(CENTRAL, customerId);
});
after(() => { for (const s of [...servers, limitServer]) s.close(); });

test("Der Prompt nennt die Fremd-Aktionen mit vollem Namen und Parametern, die eigene App fehlt darin", async () => {
  model({ understood: false, message: "?" });
  await ask("Hallo");
  const system = lastRequest.system;
  assert.match(system, /know\.create_entry/);
  assert.match(system, /Wissenseintrag anlegen/);
  assert.match(system, /labels\.print_label/);
  assert.doesNotMatch(system, /tickets\.create_ticket/, "tickets schlägt sich nicht selbst als Übergabe vor");
  assert.match(system, /customerId/, "der Prompt erklärt, welche Kennung das Modell für Kunde nennt");
});

test("Ohne Katalog vom Kundenstamm bleibt der Prompt wie bisher (keine Fremd-Aktionen)", async () => {
  model({ understood: false, message: "?" });
  await withCatalog([], () => ask("Hallo"));
  assert.doesNotMatch(lastRequest.system, /know\.create_entry/);
  assert.doesNotMatch(lastRequest.system, /Aktionen ANDERER Apps/);
});

test("Der Katalog kommt vom Server für den angemeldeten Nutzer, ein Katalog im Browser-Request zählt nicht", async () => {
  catalogCalls.length = 0;
  model({ understood: true, action: "know.create_entry", description: "x", params: { title: "t" } });
  const r = await withCatalog([], () => ask("Wissenseintrag", { assistantCatalog: CATALOG }));
  assert.equal(r.data.understood, false, "der mitgeschickte Katalog öffnet keine Übergabe");
  assert.equal(r.data.url, undefined);
  assert.doesNotMatch(lastRequest.system, /know\.create_entry/);
  assert.equal(catalogCalls.length, 1);
  assert.equal(catalogCalls[0].username, "a.schmidt");
  assert.deepEqual(catalogCalls[0].groups, ["admins"]);
});

test("Fremd-Aktion → Übergabe mit URL aus Katalog-Ziel, kodierten Parametern und Herkunft", async () => {
  model({
    understood: true, action: "know.create_entry", description: "Wissenseintrag aus der Lösung von T-1001 anlegen",
    params: { title: "Drucker offline", text: "Treiber neu installieren & Spooler neu starten", customer: customerId, ticket: ticketId },
  });
  const r = await ask("Lege aus T-1001 einen Wissenseintrag an");
  assert.equal(r.status, 200);
  assert.equal(r.data.understood, true);
  assert.equal(r.data.kind, "handoff");
  assert.equal(r.data.app, "know");
  assert.equal(r.data.title, "Wissenseintrag anlegen");
  assert.equal(r.data.api, undefined, "eine Übergabe trägt nie einen API-Aufruf");
  const u = new URL(r.data.url);
  assert.equal(u.origin, "https://know.beispiel.test");
  assert.equal(u.pathname, "/");
  assert.equal(u.searchParams.get("title"), "Drucker offline");
  assert.equal(u.searchParams.get("text"), "Treiber neu installieren & Spooler neu starten");
  assert.equal(u.searchParams.get("customer"), CENTRAL, "lokale Kundennummer → zentrale Kennung, vom Server aufgelöst");
  assert.equal(u.searchParams.get("ticket"), String(ticketNumber), "Ticket-ID → Ticketnummer");
  assert.equal(u.searchParams.get("from"), `tickets:T-${ticketNumber}`);
});

test("Ein kürzlich gelöstes Ticket lässt sich für eine Übergabe benennen (Wissenseintrag aus der Lösung)", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "VPN bricht nach 10 Minuten ab" } })).data;
  require("../lib/db").getDb().prepare("UPDATE tickets SET status = 'geloest', updated_at = ? WHERE id = ?").run(Date.now(), t.id);
  model({ understood: true, action: "know.create_entry", description: "Lösung festhalten", params: { title: "VPN bricht ab", text: "MTU auf 1400 gesetzt", ticket: t.id } });
  const r = await ask("Lege aus der Lösung des VPN-Tickets einen Wissenseintrag an");
  assert.equal(r.data.kind, "handoff");
  assert.match(lastRequest.system, /Gelöste Tickets der letzten 90 Tage/);
  assert.ok(lastRequest.system.includes(`ticketId=${t.id} (T-${t.number}`), "das gelöste Ticket steht mit Kennung im Prompt");
  const u = new URL(r.data.url);
  assert.equal(u.searchParams.get("ticket"), String(t.number));
  assert.equal(u.searchParams.get("from"), `tickets:T-${t.number}`);
  // Für die eigenen Aktionen bleibt das gelöste Ticket unerreichbar (nur offene stehen in ticketIds).
  model({ understood: true, action: "set_status", description: "Wieder öffnen", params: { ticketId: t.id, status: "offen" } });
  const own = await ask("Öffne das VPN-Ticket wieder");
  assert.equal(own.data.understood, false);
  assert.equal(own.data.api, undefined);
});

// Seit dem Live-Check Welle A (2026-10-02) auch ohne Katalog: draft_knowledge (Wissenseintrag aus der
// Lösung) braucht die gelösten Tickets ebenfalls; die eigenen Schreibaktionen erreichen sie weiter nicht.
test("Auch ohne Katalog stehen die gelösten Tickets (für den Wissenseintrag) im Prompt", async () => {
  model({ understood: false, message: "?" });
  await withCatalog([], () => ask("Hallo"));
  assert.ok(lastRequest.system.includes("Gelöste Tickets der letzten 90 Tage (nur für draft_knowledge und Übergaben"));
});

test("Eine erfundene Kunden- oder Ticket-Kennung kommt nicht in die URL", async () => {
  model({ understood: true, action: "know.create_entry", description: "x", params: { title: "t", customer: 999999, ticket: 999999 } });
  const r = await ask("Wissenseintrag");
  assert.equal(r.data.kind, "handoff");
  const u = new URL(r.data.url);
  assert.equal(u.searchParams.get("customer"), null);
  assert.equal(u.searchParams.get("ticket"), null);
  assert.equal(u.searchParams.get("from"), "tickets");
});

test("Unbekannter Name, eigene App und Namen ohne Katalogeintrag werden abgelehnt", async () => {
  for (const action of ["know.loesche_alles", "tickets.create_ticket", "evil.create_entry", "constructor.x", "know.__proto__"]) {
    model({ understood: true, action, description: "x", params: { title: "t" } });
    const r = await ask("etwas");
    assert.equal(r.data.understood, false, action);
    assert.equal(r.data.kind, undefined);
    assert.equal(r.data.url, undefined);
  }
});

test("Ohne Katalog vom Kundenstamm ist auch ein bekannter Name nicht gültig", async () => {
  model({ understood: true, action: "know.create_entry", description: "x", params: { title: "t" } });
  const r = await withCatalog([], () => ask("Wissenseintrag"));
  assert.equal(r.data.understood, false);
  assert.equal(r.data.url, undefined);
});

// Live-Check 2026-10-02 (Entscheidung der Hauptsitzung): Übergaben sind Vorbefüllung — zu lange
// Freitexte werden gekürzt; ein fehlendes Pflichtfeld bleibt eine Ablehnung.
test("Zu lange Freitexte werden gekürzt, fehlende Pflichtfelder abgelehnt", async () => {
  model({ understood: true, action: "know.create_entry", description: "x", params: { title: "x".repeat(300) } });
  const tooLong = await ask("Wissenseintrag");
  assert.equal(tooLong.data.kind, "handoff");
  assert.ok(new URL(tooLong.data.url).searchParams.get("title").length <= 200);
  model({ understood: true, action: "know.create_entry", description: "x", params: { text: "nur Text" } });
  const missing = await ask("Wissenseintrag");
  assert.equal(missing.data.understood, false);
});

test("Eine URL oder ein Host in den Parametern des Modells wird nie übernommen", async () => {
  model({ understood: true, action: "know.create_entry", description: "Öffne https://evil.example/", params: { title: "t", url: "https://evil.example/", host: "evil.example", target: "//evil.example" }, url: "https://evil.example/x", api: { method: "DELETE", path: "/api/customers/1" } });
  const r = await ask("Wissenseintrag");
  assert.equal(r.data.kind, "handoff");
  assert.equal(new URL(r.data.url).hostname, "know.beispiel.test");
  assert.doesNotMatch(r.data.url, /evil/);
  assert.equal(r.data.api, undefined);
});

test("Ein manipulierter Katalog vom Kundenstamm (fremdes Ziel, fremde App) liefert keine Übergabe", async () => {
  const evil = [
    { app: "know", actions: [{ ...KNOW, target: "https://evil.example/" }] },
    { app: "evil", actions: [KNOW] },
  ];
  model({ understood: true, action: "know.create_entry", description: "x", params: { title: "t" } });
  const r = await withCatalog(evil, () => ask("Wissenseintrag"));
  assert.equal(r.data.understood, false);
  model({ understood: true, action: "evil.create_entry", description: "x", params: { title: "t" } });
  const r2 = await withCatalog(evil, () => ask("Wissenseintrag"));
  assert.equal(r2.data.understood, false);
});

test("Ein Katalog, der kein Array ist oder viel zu groß, wird ignoriert statt zu scheitern", async () => {
  model({ understood: false, message: "ok" });
  for (const catalog of ["x", { a: 1 }, 5, null, Array.from({ length: 200 }, () => ({ app: "know", actions: [KNOW] }))]) {
    const r = await withCatalog(catalog, () => ask("Hallo"));
    assert.equal(r.status, 200);
  }
});

test("Eigene Aktionen laufen unverändert weiter (Vorschlag mit api und Bestätigung)", async () => {
  model({ understood: true, action: "create_ticket", description: "Ticket anlegen", params: { customerId, title: "Neu" } });
  const r = await ask("Neues Ticket");
  assert.equal(r.data.kind, undefined);
  assert.deepEqual(r.data.api, { method: "POST", path: "/api/tickets" });
});

test("Fremd-Vorschläge zählen auf das Limit der Route (15 je Minute)", async () => {
  model({ understood: true, action: "know.create_entry", description: "x", params: { title: "t" } });
  let last = 0;
  for (let i = 0; i < 20; i++) last = (await call("POST", "/api/assistant/interpret", { server: limitServer, body: { message: "Wissenseintrag" } })).status;
  assert.equal(last, 429);
});

test("resolveHandoff-Anbindung: die Bibliothek ist die kanonische Fassung (Kopie liegt in lib/)", () => {
  const H = require("@emha/stack-core/assistant-handoff");
  assert.equal(typeof H.resolveHandoff, "function");
  assert.ok(assistant.handoffResolvers, "tickets stellt seine Auflösung (Kunde, Ticket) bereit");
});
