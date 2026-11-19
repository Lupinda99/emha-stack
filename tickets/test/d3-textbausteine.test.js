// Paket D3, Teil A: Textbausteine (Migration 54 erweitert text_templates): Bereich Team/persönlich,
// Kürzel, Kategorie, aktiv, Zähler; Rechte (Team nur mit „Stammdaten verwalten“, persönliche nur
// eigene, fremde sind für alle anderen nicht vorhanden), serverseitige Auflösung der Variablen mit
// Vorschau, Zähler beim Einfügen.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-d3a-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
process.env.SETTINGS_URL = "http://127.0.0.1:3571";
process.env.TICKETS_SMTP_HOST = "smtp.example";
process.env.TICKETS_SMTP_PORT = "587";
process.env.TICKETS_SMTP_FROM = "service@example";
for (const k of ["TICKETS_IMAP_HOST", "CUSTOMERS_INTERNAL_SECRET", "STACK_PERMS_STRICT"]) delete process.env[k];

const mail = require("../lib/mail");
mail.setTransportFactory(() => ({ sendMail: async () => ({ messageId: "<d3a@example>" }) }));
const PERMS = require("@emha/stack-core/stack-perms");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const ALL = PERMS.ALL_KEYS;
const WITHOUT = (...drop) => ALL.filter((k) => !drop.includes(k));
const ROLES = {
  // Verwaltet Stammdaten (und damit Team-Textbausteine).
  "v.verwalter": ALL,
  // Techniker: Standardrechte, aber kein „Stammdaten verwalten“, nur eigene Tickets.
  "b.keller": WITHOUT("stammdaten.verwalten", "tickets.alle-sehen", "tickets.offene-pool-sehen"),
  "c.berg": WITHOUT("stammdaten.verwalten"),
};
const fakeSettings = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) { res.statusCode = 403; return res.end("{}"); }
  const u = new URL(req.url, "http://x");
  const user = u.searchParams.get("user");
  if (u.pathname === "/api/internal/permissions") return res.end(JSON.stringify({ source: "rollen", roles: ["r"], permissions: ROLES[user] || [] }));
  if (u.pathname === "/api/internal/user-security") return res.end(JSON.stringify({ username: user, active: true }));
  if (u.pathname === "/api/internal/company") return res.end(JSON.stringify({ name: "IT-Service Beispiel" }));
  res.statusCode = 404;
  res.end("{}");
});

const H = (user, name, groups = "tool-tickets") => ({ "X-Internal-Auth": "test", "X-Authentik-Username": user, "X-Authentik-Name": name, "X-Authentik-Groups": groups });
const ADMIN = H("a.admin", "Alex Admin", "admins|tool-tickets");
const VERW = H("v.verwalter", "Vera Verwalter");
const BEN = H("b.keller", "Ben Keller");
const CARLA = H("c.berg", "Carla Berg");

let app, server, base, db;
async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const post = (body, headers) => call("POST", "/api/text-templates", { body, headers });

let customerId, benTicket, otherTicket, teamId, benPersonalId, carlaPersonalId;

before(async () => {
  await new Promise((r) => fakeSettings.listen(3571, "127.0.0.1", r));
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  for (const [u, n] of [["a.admin", "Alex Admin"], ["v.verwalter", "Vera Verwalter"], ["b.keller", "Ben Keller"], ["c.berg", "Carla Berg"]]) {
    db.prepare("INSERT OR IGNORE INTO users_seen (username, name, email, last_seen_at) VALUES (?, ?, ?, 1)").run(u, n, `${u}@example.test`);
  }
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  benTicket = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker im Bauleiterbüro druckt nicht", assignee: "b.keller", reporterName: "Rezeption" } })).data.id;
  otherTicket = (await call("POST", "/api/tickets", { body: { customerId, title: "VPN für Keller", assignee: "c.berg" } })).data.id;
});
after(() => { server.close(); fakeSettings.close(); app.publicApi && app.publicApi.dispatcher.close(); });

test("Migration 54: alte Zeilen sind Team-Bausteine, aktiv, mit Zähler 0", () => {
  const cols = db.prepare("PRAGMA table_info(text_templates)").all().map((c) => c.name);
  for (const c of ["scope", "owner", "category", "shortcut", "active", "usage_count"]) assert.ok(cols.includes(c), `Spalte ${c} fehlt`);
  db.prepare("INSERT INTO text_templates (kind, title, body, created_by, created_at, updated_at) VALUES ('reply', 'Altbestand', 'Hallo {melder}', 'x', 1, 1)").run();
  const row = db.prepare("SELECT * FROM text_templates WHERE title = 'Altbestand'").get();
  assert.equal(row.scope, "team");
  assert.equal(row.active, 1);
  assert.equal(row.usage_count, 0);
  assert.equal(row.owner, null);
  assert.ok(db.prepare("SELECT version FROM schema_version WHERE version = 54").get(), "Version 54 eingetragen");
  const tcols = db.prepare("PRAGMA table_info(ticket_templates)").all().map((c) => c.name);
  for (const c of ["team_id", "require_checklist_before_close", "active", "updated_at"]) assert.ok(tcols.includes(c), `ticket_templates.${c} fehlt`);
  assert.ok(db.prepare("PRAGMA table_info(tickets)").all().some((c) => c.name === "require_checklist_before_close"));
  db.prepare("DELETE FROM text_templates WHERE title = 'Altbestand'").run();
});

test("Persönlicher Baustein: jeder darf anlegen, Vorgabe ist persönlich, nur der Besitzer sieht ihn", async () => {
  const r = await post({ kind: "reply", title: "Mein Rückruf", body: "{{ansprechpartner.anrede}},\n\nwir rufen Sie heute zurück.\n\n{{techniker.name}}", category: "Rückruf", shortcut: "/Rueckruf" }, BEN);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  benPersonalId = r.data.id;
  assert.equal(r.data.scope, "personal");
  assert.equal(r.data.owner, "b.keller");
  assert.equal(r.data.shortcut, "rueckruf", "Kürzel ohne Schrägstrich und klein");
  assert.equal(r.data.category, "Rückruf");
  assert.equal(r.data.active, true);
  assert.equal(r.data.usageCount, 0);
  assert.equal(r.data.canEdit, true);
  const c = await post({ kind: "reply", title: "Carlas Gruß", body: "Viele Grüße {{techniker.vorname}}", scope: "personal", shortcut: "gruss" }, CARLA);
  assert.equal(c.status, 201);
  carlaPersonalId = c.data.id;

  const forBen = (await call("GET", "/api/text-templates", { headers: BEN })).data.templates;
  assert.ok(forBen.some((t) => t.id === benPersonalId));
  assert.ok(!forBen.some((t) => t.id === carlaPersonalId), "fremder persönlicher Baustein ist nicht sichtbar");
  const forAdmin = (await call("GET", "/api/text-templates", { headers: ADMIN })).data.templates;
  assert.ok(!forAdmin.some((t) => t.scope === "personal"), "auch Administratoren sehen fremde persönliche Bausteine nicht");
});

test("Fremder persönlicher Baustein: ändern, löschen, einfügen und Vorschau antworten 404", async () => {
  const body = { kind: "reply", title: "Fremd", body: "x" };
  assert.equal((await call("PUT", `/api/text-templates/${benPersonalId}`, { headers: CARLA, body })).status, 404);
  assert.equal((await call("DELETE", `/api/text-templates/${benPersonalId}`, { headers: CARLA })).status, 404);
  assert.equal((await call("DELETE", `/api/text-templates/${benPersonalId}`, { headers: ADMIN })).status, 404);
  assert.equal((await call("POST", `/api/text-templates/${benPersonalId}/render`, { headers: CARLA, body: {} })).status, 404);
  assert.equal((await call("POST", `/api/text-templates/${benPersonalId}/use`, { headers: CARLA, body: {} })).status, 404);
  assert.equal(db.prepare("SELECT usage_count FROM text_templates WHERE id = ?").get(benPersonalId).usage_count, 0);
});

test("Team-Baustein: nur mit „Stammdaten verwalten“ (Administratoren immer), alle Techniker sehen die aktiven", async () => {
  const mk = { kind: "reply", scope: "team", title: "Eingangsbestätigung", body: "{{ansprechpartner.anrede}},\n\nvielen Dank für Ihre Meldung zu {{ticket.nummer}} ({{ticket.betreff}}).\n\nMit freundlichen Grüßen\n{{techniker.name}}\n{{firma}}", category: "Eingang", shortcut: "eingang" };
  const denied = await post(mk, BEN);
  assert.equal(denied.status, 403);
  assert.equal(denied.data.permission, "stammdaten.verwalten");
  const ok = await post(mk, VERW);
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  teamId = ok.data.id;
  assert.equal(ok.data.scope, "team");
  assert.equal(ok.data.owner, null);
  assert.equal((await post({ ...mk, title: "Eingang (Admin)", shortcut: "eingang2" }, ADMIN)).status, 201);
  const forBen = (await call("GET", "/api/text-templates?kind=reply", { headers: BEN })).data.templates;
  const t = forBen.find((x) => x.id === teamId);
  assert.ok(t);
  assert.equal(t.canEdit, false, "Techniker ohne Verwaltungsrecht dürfen Team-Bausteine nicht ändern");
  assert.equal((await call("PUT", `/api/text-templates/${teamId}`, { headers: BEN, body: { ...mk, title: "Geändert" } })).status, 403);
  assert.equal((await call("DELETE", `/api/text-templates/${teamId}`, { headers: BEN })).status, 403);
  const forVerw = (await call("GET", "/api/text-templates", { headers: VERW })).data.templates.find((x) => x.id === teamId);
  assert.equal(forVerw.canEdit, true);
  assert.equal((await call("PUT", `/api/text-templates/${teamId}`, { headers: VERW, body: { ...mk, body: `${mk.body}\n` } })).status, 200);
});

test("Inaktive Team-Bausteine sehen nur die Verwalter", async () => {
  const r = await post({ kind: "reply", scope: "team", title: "Alt und still", body: "x", active: false }, VERW);
  assert.equal(r.status, 201);
  assert.equal(r.data.active, false);
  const forBen = (await call("GET", "/api/text-templates", { headers: BEN })).data.templates;
  assert.ok(!forBen.some((t) => t.id === r.data.id));
  const forVerw = (await call("GET", "/api/text-templates", { headers: VERW })).data.templates;
  assert.ok(forVerw.some((t) => t.id === r.data.id));
  assert.equal((await call("POST", `/api/text-templates/${r.data.id}/render`, { headers: BEN, body: {} })).status, 404, "inaktiv lässt sich nicht einfügen");
});

test("Kürzel: Format, im Team eindeutig, persönlich je Besitzer eindeutig, persönlich darf Team-Kürzel überdecken", async () => {
  const base = { kind: "reply", scope: "team", title: "K", body: "x" };
  for (const bad of ["mit leer", "-start", "a/b", "x".repeat(21), "<b>"]) {
    const r = await post({ ...base, shortcut: bad }, VERW);
    assert.equal(r.status, 400, bad);
    assert.match(r.data.error, /Kürzel/);
  }
  assert.equal((await post({ ...base, title: "Doppelt", shortcut: "EINGANG" }, VERW)).status, 409, "Team-Kürzel doppelt");
  assert.equal((await post({ kind: "reply", title: "Doppelt persönlich", body: "x", shortcut: "rueckruf" }, BEN)).status, 409, "eigenes Kürzel doppelt");
  assert.equal((await post({ kind: "reply", title: "Gleiches Kürzel, anderer Besitzer", body: "x", shortcut: "rueckruf" }, CARLA)).status, 201);
  assert.equal((await post({ kind: "reply", title: "Überdeckt Team", body: "x", shortcut: "eingang" }, BEN)).status, 201, "persönlich neben Team erlaubt");
  const empty = await post({ ...base, title: "Ohne Kürzel", shortcut: "" }, VERW);
  assert.equal(empty.status, 201);
  assert.equal(empty.data.shortcut, null);
  assert.equal((await post({ ...base, title: "Ohne Kürzel 2" }, VERW)).status, 201, "mehrere ohne Kürzel");
});

test("Ändern: Bereich lässt sich nicht wechseln, Besitzer ändern eigenen Baustein, Kürzel bleibt eindeutig", async () => {
  const own = { kind: "reply", title: "Mein Rückruf (neu)", body: "Kurz", shortcut: "rueckruf" };
  const r = await call("PUT", `/api/text-templates/${benPersonalId}`, { headers: BEN, body: own });
  assert.equal(r.status, 200);
  assert.equal(r.data.title, "Mein Rückruf (neu)");
  assert.equal(r.data.scope, "personal");
  const swap = await call("PUT", `/api/text-templates/${benPersonalId}`, { headers: BEN, body: { ...own, scope: "team" } });
  assert.equal(swap.status, 400);
  assert.match(swap.data.error, /Bereich/);
  const clash = await post({ kind: "reply", title: "Zweiter", body: "x", shortcut: "zweiter" }, BEN);
  assert.equal((await call("PUT", `/api/text-templates/${clash.data.id}`, { headers: BEN, body: { kind: "reply", title: "Zweiter", body: "x", shortcut: "rueckruf" } })).status, 409);
  assert.equal((await call("PUT", `/api/text-templates/${clash.data.id}`, { headers: BEN, body: { kind: "reply", title: "Zweiter", body: "x", shortcut: "zweiter", active: false } })).data.active, false);
});

test("Prüfung vor dem Speichern: Kategorie, Grenzen, unbekannter Bereich", async () => {
  const bad = [
    [{ kind: "reply", title: "T", body: "x", scope: "alle" }, /Bereich/],
    [{ kind: "reply", title: "T", body: "x", category: "k".repeat(41) }, /Kategorie/],
    [{ kind: "reply", title: "T", body: "x", active: "ja" }, /aktiv/i],
    [{ kind: "reply", title: "", body: "x" }, /Titel/],
    [{ kind: "reply", title: "T", body: "" }, /Text/],
  ];
  for (const [b, re] of bad) {
    const r = await post(b, BEN);
    assert.equal(r.status, 400, JSON.stringify(b));
    assert.match(r.data.error, re);
  }
  const personalCap = [];
  for (let i = 0; i < 100; i++) personalCap.push(db.prepare("INSERT INTO text_templates (kind, title, body, created_by, created_at, updated_at, scope, owner) VALUES ('reply', ?, 'x', 'z.voll', 1, 1, 'personal', 'z.voll')").run(`Voll ${i}`).lastInsertRowid);
  const over = await post({ kind: "reply", title: "Einer zu viel", body: "x" }, H("z.voll", "Zoe Voll"));
  assert.equal(over.status, 400);
  assert.match(over.data.error, /100/);
  db.prepare(`DELETE FROM text_templates WHERE id IN (${personalCap.join(",")})`).run();
});

test("Unbekannte Variablen werden an der Zeile gemeldet, damit der Editor warnen kann", async () => {
  const r = await post({ kind: "reply", title: "Mit Tippfehler", body: "Hallo {{ansprechpartner.vorname}} {{kunde.name}} {{passwort}}" }, BEN);
  assert.equal(r.status, 201);
  assert.deepEqual(r.data.unknownVariables.sort(), ["kunde.name", "passwort"]);
  assert.deepEqual((await call("GET", "/api/text-templates", { headers: BEN })).data.templates.find((t) => t.id === benPersonalId).unknownVariables, []);
});

test("Vorschau: Variablen werden serverseitig aufgelöst, unbekannte bleiben als [?name] stehen", async () => {
  const r = await call("POST", `/api/text-templates/${teamId}/render`, { headers: BEN, body: { ticketId: benTicket } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.text, /^Guten Tag Rezeption,/);
  assert.match(r.data.text, new RegExp(`zu T-\\d+ \\(Drucker im Bauleiterbüro druckt nicht\\)\\.`));
  assert.match(r.data.text, /Mit freundlichen Grüßen\nBen Keller\nIT-Service Beispiel/);
  assert.deepEqual(r.data.unknown, []);
  assert.deepEqual(r.data.missing, []);
  assert.ok(r.data.used.includes("techniker.name"));
  const typo = await call("POST", `/api/text-templates/${(await post({ kind: "reply", title: "Tippfehler", body: "{{kunde}} {{kunde.name}} {{frist}}" }, BEN)).data.id}/render`, { headers: BEN, body: { ticketId: benTicket } });
  assert.match(typo.data.text, /^Musterbau GmbH \[\?kunde\.name\] \[\?frist\]$|^Musterbau GmbH \[\?kunde\.name\] \d\d\.\d\d\.\d{4}, \d\d:\d\d Uhr$/);
  assert.deepEqual(typo.data.unknown, ["kunde.name"]);
});

test("Vorschau ohne Ticket: nur Datum, Techniker, Firma; das Ticket muss für den Nutzer sichtbar sein", async () => {
  const none = await call("POST", `/api/text-templates/${teamId}/render`, { headers: BEN, body: {} });
  assert.equal(none.status, 200);
  assert.match(none.data.text, /^Guten Tag,/);
  assert.ok(none.data.missing.includes("ticket.nummer"));
  // Ben sieht nur eigene Tickets: das Ticket von Carla ist für ihn nicht vorhanden.
  assert.equal((await call("POST", `/api/text-templates/${teamId}/render`, { headers: BEN, body: { ticketId: otherTicket } })).status, 404);
  assert.equal((await call("POST", `/api/text-templates/${teamId}/render`, { headers: CARLA, body: { ticketId: otherTicket } })).status, 200);
  assert.equal((await call("POST", `/api/text-templates/${teamId}/render`, { headers: BEN, body: { ticketId: 99999 } })).status, 404);
  assert.equal((await call("POST", `/api/text-templates/${teamId}/render`, { headers: BEN, body: { ticketId: "abc" } })).status, 400);
  assert.equal((await call("POST", "/api/text-templates/99999/render", { headers: BEN, body: {} })).status, 404);
});

test("Ohne Ticket (z. B. im Angebot): die Oberfläche kann Kunde, Ansprechpartner und Nummer als Rückfall mitgeben", async () => {
  const r = await call("POST", `/api/text-templates/${teamId}/render`, {
    headers: BEN, body: { fallback: { customerName: "Musterbau GmbH", contactName: "Petra Ostermann", ticketLabel: "A-2026-007" } },
  });
  assert.equal(r.status, 200);
  assert.match(r.data.text, /^Guten Tag Petra Ostermann,/);
  assert.match(r.data.text, /zu A-2026-007 \(\[\?ticket\.betreff\]\)/, "der Betreff bleibt unbekannt");
  assert.deepEqual(r.data.missing, ["ticket.betreff"]);
  const k = await call("POST", `/api/text-templates/${(await post({ kind: "reply", title: "Kundenzeile", body: "{{kunde}} / {{ansprechpartner.vorname}}" }, BEN)).data.id}/render`, {
    headers: BEN, body: { fallback: { customerName: "A\r\n{{heute}} <b>GmbH</b>", contactName: "Petra Ostermann" } },
  });
  assert.equal(k.data.text, "A {{heute}} <b>GmbH</b> / Petra", "Rückfall wird wie jeder Wert bereinigt und nie ausgewertet");
  // Mit Ticket zählt das Ticket, nicht der Rückfall.
  const t = await call("POST", `/api/text-templates/${teamId}/render`, { headers: BEN, body: { ticketId: benTicket, fallback: { customerName: "Falsch", contactName: "Falsch" } } });
  assert.match(t.data.text, /^Guten Tag Rezeption,/);
  for (const bad of ["x", 5, ["a"]]) {
    assert.equal((await call("POST", `/api/text-templates/${teamId}/render`, { headers: BEN, body: { fallback: bad } })).status, 400, JSON.stringify(bad));
  }
});

test("Technikername kommt vom Einfügenden, nicht vom Zuständigen", async () => {
  const r = await call("POST", `/api/text-templates/${teamId}/render`, { headers: CARLA, body: { ticketId: benTicket } });
  assert.equal(r.status, 200);
  assert.match(r.data.text, /Mit freundlichen Grüßen\nCarla Berg/);
});

test("Zähler: „use“ zählt nur beim tatsächlichen Einfügen, die Vorschau nicht", async () => {
  const before = db.prepare("SELECT usage_count FROM text_templates WHERE id = ?").get(teamId).usage_count;
  await call("POST", `/api/text-templates/${teamId}/render`, { headers: BEN, body: {} });
  assert.equal(db.prepare("SELECT usage_count FROM text_templates WHERE id = ?").get(teamId).usage_count, before);
  const u1 = await call("POST", `/api/text-templates/${teamId}/use`, { headers: BEN, body: {} });
  assert.equal(u1.status, 200);
  assert.equal(u1.data.usageCount, before + 1);
  const u2 = await call("POST", `/api/text-templates/${teamId}/use`, { headers: CARLA, body: {} });
  assert.equal(u2.data.usageCount, before + 2);
  assert.equal((await call("GET", "/api/text-templates", { headers: BEN })).data.templates.find((t) => t.id === teamId).usageCount, before + 2);
  assert.equal((await call("POST", "/api/text-templates/99999/use", { headers: BEN, body: {} })).status, 404);
});

test("Automatisierungsregel: nur Team-Bausteine wählbar; die Antwort nutzt die neuen Variablen, Unbekanntes verschwindet", async () => {
  const tpl = (await post({ kind: "reply", scope: "team", title: "Automatik-Antwort", body: "{{ansprechpartner.vorname}}|{{ticket.nummer}}|{{kunde}}|{{quatsch}}|{{techniker.name}}" }, VERW)).data.id;
  const rule = (templateId) => ({ name: "Antwort bei Anlage", trigger: "anlage", active: true, conditions: { v: 2, groups: [] }, actions: { v: 2, steps: [{ type: "reply", templateId, toCustomer: true }] } });
  const personal = await call("POST", "/api/automations", { headers: VERW, body: rule(benPersonalId) });
  assert.equal(personal.status, 400, "persönlicher Baustein ist für Regeln nicht wählbar");
  const ok = await call("POST", "/api/automations", { headers: VERW, body: rule(tpl) });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  const t = await call("POST", "/api/tickets", { headers: VERW, body: { customerId, title: "Automatik", reporterName: "Klara Melder", reporterEmail: "klara@musterbau.example" } });
  assert.equal(t.status, 201);
  await app.settleFollowUps();
  const full = (await call("GET", `/api/tickets/${t.data.id}`, { headers: VERW })).data;
  const auto = full.comments.find((c) => c.author === "automatik");
  assert.ok(auto, "Kommentar der Regel");
  assert.equal(auto.body, `Klara|T-${full.number}|Musterbau GmbH||Ihr Support-Team`);
  await call("DELETE", `/api/automations/${ok.data.id}`, { headers: VERW });
});

// --- E2E Welle D: ein Textbaustein mit Variablen vom Anlegen bis zur Antwortmail ----------------------------

// Q1: Vorschau, Zähler, Rechte und Regel-Antwort sind oben einzeln geprüft. Dieser Fall geht den Weg einer Technikerin
// zusammenhängend: Baustein steht in der Liste → Vorschau im Ticket → Einfügen zählt → als Antwort an den Melder
// gesendet: im Ticket und in der Mail steht der aufgelöste Text, nie ein Platzhalter.
test("E2E Vorlagen: Team-Baustein mit Variablen → Vorschau im Ticket → Einfügen → Antwort an den Melder trägt den aufgelösten Text", async () => {
  const created = await post({
    kind: "reply", scope: "team", title: "E2E Rückruf anbieten", shortcut: "e2erueck", category: "Rückruf",
    body: "Guten Tag {{ansprechpartner.vorname}},\n\nzu {{ticket.nummer}} ({{ticket.betreff}}) melden wir uns für {{kunde}}.\n\nMit freundlichen Grüßen\n{{techniker.name}}",
  }, VERW);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.id;
  assert.deepEqual(created.data.unknownVariables, []);
  const t = await call("POST", "/api/tickets", { body: { customerId, title: "E2E: WLAN im Lager", assignee: "b.keller", reporterName: "Klara Melder", reporterEmail: "klara@musterbau.example" } });
  assert.equal(t.status, 201);
  const ticketId = t.data.id;
  const number = (await call("GET", `/api/tickets/${ticketId}`, { headers: BEN })).data.number;

  // Der Techniker findet den Baustein samt Kürzel in seiner Liste
  const listed = (await call("GET", "/api/text-templates", { headers: BEN })).data.templates.find((x) => x.id === id);
  assert.ok(listed, "Team-Baustein steht in der Liste des Technikers");
  assert.equal(listed.shortcut, "e2erueck");
  const countBefore = listed.usageCount;

  // Vorschau im Ticket: alle Variablen aufgelöst, nichts unbekannt oder fehlend
  const preview = await call("POST", `/api/text-templates/${id}/render`, { headers: BEN, body: { ticketId } });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.deepEqual(preview.data.unknown, []);
  assert.deepEqual(preview.data.missing, []);
  assert.equal(preview.data.text, `Guten Tag Klara,\n\nzu T-${number} (E2E: WLAN im Lager) melden wir uns für Musterbau GmbH.\n\nMit freundlichen Grüßen\nBen Keller`);
  assert.ok(!/\{\{|\[\?/.test(preview.data.text));

  // Einfügen zählt; die Vorschau zählte nicht
  assert.equal((await call("GET", "/api/text-templates", { headers: BEN })).data.templates.find((x) => x.id === id).usageCount, countBefore);
  const used = await call("POST", `/api/text-templates/${id}/use`, { headers: BEN, body: { ticketId } });
  assert.equal(used.status, 200);
  assert.equal(used.data.usageCount, countBefore + 1);

  // Als Antwort an den Melder senden (Mail mitschneiden)
  const sent = [];
  mail.setTransportFactory(() => ({ sendMail: async (msg) => { sent.push(msg); return { messageId: "<d3a-e2e@example>" }; } }));
  try {
    const reply = await call("POST", `/api/tickets/${ticketId}/comments`, { headers: BEN, body: { body: preview.data.text, internal: false, sendMail: true } });
    assert.equal(reply.status, 201, JSON.stringify(reply.data));
    assert.equal(reply.data.mail && reply.data.mail.sent, true, JSON.stringify(reply.data.mail));
  } finally {
    mail.setTransportFactory(() => ({ sendMail: async () => ({ messageId: "<d3a@example>" }) }));
  }
  // Neben der Antwort an den Melder geht höchstens ein Hinweis an Beobachter raus — gesucht ist die Mail an Klara.
  const toMelder = sent.filter((m) => /klara@musterbau\.example/.test(String(m.to)));
  assert.equal(toMelder.length, 1);
  assert.ok(toMelder[0].text.includes("Guten Tag Klara,"), toMelder[0].text);
  assert.ok(toMelder[0].text.includes(`zu T-${number} (E2E: WLAN im Lager) melden wir uns für Musterbau GmbH.`));
  assert.ok(!/\{\{|\[\?/.test(toMelder[0].text), "keine Platzhalter in der Mail");

  // Im Ticket steht derselbe Text als öffentlicher Kommentar von Ben; die erste Antwort zählt als Reaktion
  const full = (await call("GET", `/api/tickets/${ticketId}`, { headers: BEN })).data;
  const comment = full.comments.find((c) => c.author === "b.keller" && !c.internal);
  assert.ok(comment, "öffentlicher Kommentar fehlt");
  assert.equal(comment.body, preview.data.text);
  assert.ok(full.firstResponseAt, "erste Antwort setzt die Reaktionszeit");
});
