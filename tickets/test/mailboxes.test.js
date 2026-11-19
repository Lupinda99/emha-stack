// Mehrere Eingangs-Postfächer, Routing-Regeln, Zitate kürzen, Schleifenschutz, Verbindung prüfen.
// Kein echtes Postfach: IMAP-Client (imapflow) und SMTP-Transport sind Attrappen.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { simpleParser } = require("mailparser");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-mailboxes-"));
process.env.INTERNAL_SECRET = "test";
process.env.BRAND_NAME = "Beispiel IT";
process.env.TICKETS_SMTP_HOST = "smtp.example";
process.env.TICKETS_SMTP_PORT = "587";
process.env.TICKETS_SMTP_FROM = "service@example";
// Eingang von settings: tickets prüft das Token von settings; ausgehend bleibt settings aus (wie früher ohne SETTINGS_INTERNAL_SECRET).
for (const k of ["TICKETS_IMAP_HOST", "TICKETS_IMAP_USER", "TICKETS_IMAP_PASS", "CUSTOMERS_INTERNAL_SECRET", "SETTINGS_INTERNAL_SECRET"]) delete process.env[k];
const MAILBOX_KEY = "test-postfach-schluessel";
process.env.TICKETS_MAILBOX_KEY = MAILBOX_KEY;

const { createApp } = require("../server");
const mail = require("../lib/mail");
const MB = require("../lib/mailboxes");
const ssrf = require("@emha/stack-core/ssrf-guard");
// Namensauflösung ersetzt: *.beispiel-it.example ist öffentlich, die übrigen Namen zeigen nach innen.
const INTERNAL_NAMES = { "localtest.me": ["127.0.0.1"], "intern.example": ["172.18.0.5"], "zehn.example": ["10.1.2.3"], "heim.example": ["192.168.1.9"], "v6.example": ["::1"], "ula.example": ["fd00::5"], "mapped.example": ["::ffff:10.0.0.1"], "gemischt.example": ["203.0.113.10", "10.0.0.7"] };
ssrf.setResolverForTests(async (h) => (h.endsWith(".beispiel-it.example") ? ["203.0.113.10"] : INTERNAL_NAMES[h] || []));
const secrets = require("../lib/mailbox-secrets");
const { getDb } = require("../lib/db");

const sent = [];
const transports = [];
let sentSeq = 0;
mail.setTransportFactory((cfg) => {
  transports.push(cfg);
  return {
    sendMail: async (message) => { sent.push(message); return { messageId: `<gesendet-${++sentSeq}@example>` }; },
    verify: async () => { if ((cfg.tls && cfg.tls.servername === "smtp.kaputt.beispiel-it.example")) throw Object.assign(new Error("Invalid login: 535 Authentication failed"), { code: "EAUTH" }); return true; },
  };
});

let server;
let base;
let app;
let db;
const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins|tool-tickets" };
const NO_RIGHTS = { "X-Internal-Auth": "test", "X-Authentik-Username": "n.nutzer", "X-Authentik-Name": "Nina Nutzer", "X-Authentik-Email": "n@example", "X-Authentik-Groups": "tool-tickets" };

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

let counter = 0;
function raw({ from = "Petra Musterfrau <petra@musterbau.example>", to = "service@example", cc = "", subject = "Monitor flackert", body = "Seit heute früh flackert der Monitor.", extra = [], id } = {}) {
  counter += 1;
  return [
    `From: ${from}`, `To: ${to}`, ...(cc ? [`Cc: ${cc}`] : []), `Subject: ${subject}`, `Message-ID: ${id || `<mb-${counter}@example>`}`,
    "Date: Mon, 21 Sep 2026 09:00:00 +0200", ...extra, "Content-Type: text/plain; charset=utf-8", "", body,
  ].join("\r\n");
}
async function deliver(options, opts) {
  return app.processInboundMail(await simpleParser(raw(options)), opts);
}
const ticket = (id) => db.prepare("SELECT * FROM tickets WHERE id = ?").get(id);

let musterbauId;
let werkstattId;
let adhocId;
let supportBox;
let rechnungBox;

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = getDb();
  await call("GET", "/api/me");
  musterbauId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH", contactEmail: "petra@musterbau.example" } })).data.id;
  const teams = (await call("GET", "/api/teams")).data.teams;
  adhocId = teams.find((t) => t.name === "Ad-hoc").id;
  werkstattId = teams.find((t) => t.name === "Werkstatt").id;
});
after(() => server.close());

// --- Migration und Zugangsdaten ------------------------------------------------------------------

test("Migration 36 legt Postfächer, Regeln und die Spalten für gekürzte Texte an", () => {
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 36").get());
  for (const table of ["mailboxes", "mail_rules"]) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), table);
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.ok(cols("tickets").includes("mailbox_id") && cols("tickets").includes("description_folded") && cols("tickets").includes("description_full"));
  assert.ok(cols("ticket_comments").includes("body_folded") && cols("ticket_comments").includes("body_full"));
});

test("Zugangsdaten: verschlüsselt, an das Feld gebunden, unlesbar = nicht gesetzt", () => {
  const enc = secrets.seal("geheim-123", "imap");
  assert.match(enc, /^v1:/);
  assert.ok(!enc.includes("geheim-123"));
  assert.equal(secrets.open(enc, "imap"), "geheim-123");
  assert.equal(secrets.open(enc, "smtp"), null); // in ein anderes Feld kopiert
  assert.equal(secrets.open(enc.slice(0, -4) + "AAAA", "imap"), null); // verändert
  assert.equal(secrets.open("klartext", "imap"), null);
  assert.equal(secrets.open(null, "imap"), null);
  process.env.TICKETS_MAILBOX_KEY = "anderer-schluessel";
  assert.equal(secrets.open(enc, "imap"), null); // Schlüssel gewechselt
  process.env.TICKETS_MAILBOX_KEY = MAILBOX_KEY;
});

// --- Verwaltung: Postfächer ----------------------------------------------------------------------

test("Postfach anlegen: Passwort geht nie zurück und liegt nicht im Klartext in der Datenbank", async () => {
  const r = await call("POST", "/api/settings/mailboxes", {
    body: { name: "Support", address: "Support@Beispiel-IT.example", imap: { host: "imap.beispiel-it.example", port: 993, user: "support@beispiel-it.example", password: "s3cret-Passwort", folder: "INBOX" }, teamId: adhocId, defaultCategory: "Anfrage", defaultPriority: "hoch", signature: "Support-Team\n0731 1234" },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  supportBox = r.data.mailboxes.find((m) => m.name === "Support");
  assert.equal(supportBox.address, "support@beispiel-it.example");
  assert.equal(supportBox.imap.passwordSet, true);
  assert.equal(supportBox.imap.secure, true);
  assert.equal(supportBox.teamName, "Ad-hoc");
  assert.ok(!JSON.stringify(r.data).includes("s3cret-Passwort"));
  const row = db.prepare("SELECT imap_pass_enc FROM mailboxes WHERE id = ?").get(supportBox.id);
  assert.ok(row.imap_pass_enc.startsWith("v1:") && !row.imap_pass_enc.includes("s3cret"));
  const list = await call("GET", "/api/settings/mailboxes");
  assert.ok(!JSON.stringify(list.data).includes("s3cret-Passwort"));
  assert.equal(list.data.secretsReady, true);
});

test("Postfach: Prüfungen (Server, Adresse, Passwort, doppelt, Gruppe)", async () => {
  const base = { name: "X", address: "x@beispiel-it.example", imap: { host: "imap.beispiel-it.example", user: "x", password: "pw" } };
  const bad = async (patch, re) => {
    const r = await call("POST", "/api/settings/mailboxes", { body: { ...base, ...patch } });
    assert.equal(r.status, 400, JSON.stringify(patch));
    assert.match(r.data.error, re);
  };
  await bad({ name: "" }, /Name/);
  await bad({ address: "keine-adresse" }, /Adresse/);
  await bad({ address: "support@beispiel-it.example" }, /schon ein Postfach/);
  await bad({ imap: { host: "localhost", user: "x", password: "pw" } }, /nicht erlaubt/);
  await bad({ imap: { host: "127.0.0.1", user: "x", password: "pw" } }, /nicht erlaubt/);
  await bad({ imap: { host: "postgresql", user: "x", password: "pw" } }, /Rechnername/);
  await bad({ imap: { host: "imap.beispiel-it.example", user: "", password: "pw" } }, /Benutzername/);
  await bad({ imap: { host: "imap.beispiel-it.example", user: "x", password: "" } }, /Passwort/);
  await bad({ imap: { host: "imap.beispiel-it.example", port: 99999, user: "x", password: "pw" } }, /Port/);
  await bad({ teamId: 99999 }, /Gruppe/);
  await bad({ defaultCategory: "Gibt es nicht" }, /Kategorie/);
  await bad({ defaultPriority: "sofort" }, /Priorität/);
  // Rechte des Nutzers ohne Admin-Gruppe: Standardrechte (settings ist im Test nicht erreichbar, von Hand gesetzt).
  const PERMS = require("../lib/permissions").PERMS;
  const orig = PERMS.permissionsFor;
  PERMS.permissionsFor = async () => ({ source: "standard", roles: [], permissions: new Set(PERMS.STANDARD_KEYS) });
  try {
    const noRights = await call("POST", "/api/settings/mailboxes", { body: base, headers: NO_RIGHTS });
    assert.equal(noRights.status, 403);
  } finally {
    PERMS.permissionsFor = orig;
  }
});

test("Postfach ändern: leeres Passwort lässt das gespeicherte stehen, neues ersetzt es", async () => {
  const before = db.prepare("SELECT imap_pass_enc FROM mailboxes WHERE id = ?").get(supportBox.id).imap_pass_enc;
  const same = await call("PUT", `/api/settings/mailboxes/${supportBox.id}`, { body: { name: "Support", address: "support@beispiel-it.example", imap: { host: "imap.beispiel-it.example", user: "support@beispiel-it.example", password: "" }, teamId: adhocId, defaultCategory: "Anfrage", defaultPriority: "hoch", signature: "Support-Team\n0731 1234" } });
  assert.equal(same.status, 200, JSON.stringify(same.data));
  assert.equal(db.prepare("SELECT imap_pass_enc FROM mailboxes WHERE id = ?").get(supportBox.id).imap_pass_enc, before);
  const next = await call("PUT", `/api/settings/mailboxes/${supportBox.id}`, { body: { name: "Support", address: "support@beispiel-it.example", imap: { host: "imap.beispiel-it.example", user: "support@beispiel-it.example", password: "neues-Passwort" }, teamId: adhocId, defaultCategory: "Anfrage", defaultPriority: "hoch", signature: "Support-Team\n0731 1234" } });
  assert.equal(next.status, 200);
  const enc = db.prepare("SELECT imap_pass_enc FROM mailboxes WHERE id = ?").get(supportBox.id).imap_pass_enc;
  assert.notEqual(enc, before);
  assert.equal(secrets.open(enc, "imap"), "neues-Passwort");
});

test("zweites Postfach mit eigenem Versand; nur ein zentrales Postfach; Art nicht änderbar", async () => {
  const r = await call("POST", "/api/settings/mailboxes", {
    body: { name: "Buchhaltung", address: "rechnung@beispiel-it.example", imap: { host: "imap.beispiel-it.example", user: "rechnung@beispiel-it.example", password: "pw-2" }, smtp: { host: "smtp.beispiel-it.example", port: 587, user: "rechnung@beispiel-it.example", password: "pw-smtp" }, teamId: werkstattId, defaultCategory: "Anfrage", defaultPriority: "niedrig", signature: "Buchhaltung · Beispiel IT" },
  });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  rechnungBox = r.data.mailboxes.find((m) => m.name === "Buchhaltung");
  assert.equal(rechnungBox.smtp.passwordSet, true);
  assert.ok(!JSON.stringify(r.data).includes("pw-smtp"));
  const central = await call("POST", "/api/settings/mailboxes", { body: { name: "Zentral", address: "zentral@beispiel-it.example", kind: "central" } });
  assert.equal(central.status, 201, JSON.stringify(central.data));
  const again = await call("POST", "/api/settings/mailboxes", { body: { name: "Zentral 2", address: "zentral2@beispiel-it.example", kind: "central" } });
  assert.equal(again.status, 400);
  assert.match(again.data.error, /zentralen Konnektor/);
  const zid = central.data.mailboxes.find((m) => m.kind === "central").id;
  const kindChange = await call("PUT", `/api/settings/mailboxes/${zid}`, { body: { name: "Zentral", address: "zentral@beispiel-it.example", kind: "imap", imap: { host: "imap.beispiel-it.example", user: "u", password: "p" } } });
  assert.equal(kindChange.status, 400);
  assert.match(kindChange.data.error, /Art/);
  await call("DELETE", `/api/settings/mailboxes/${zid}`);
});

// --- Regeln --------------------------------------------------------------------------------------

test("decideRoute: erste passende Regel gewinnt, Postfach-Vorgabe füllt Lücken, Postfach-Bindung, Subdomain", () => {
  const box = { id: 1, team_id: 5, default_category: "Anfrage", default_priority: "niedrig" };
  const rules = [
    { id: 1, active: 1, kind: "sender_domain", match_value: "kunde.example", mailbox_id: null, customer_id: 7, team_id: null, category: null, priority: null },
    { id: 2, active: 1, kind: "subject_contains", match_value: "rechnung", mailbox_id: null, customer_id: null, team_id: 9, category: "Änderung", priority: "hoch" },
    { id: 3, active: 1, kind: "subject_contains", match_value: "notfall", mailbox_id: 2, customer_id: null, team_id: null, category: null, priority: "kritisch" },
    { id: 4, active: 0, kind: "subject_contains", match_value: "aus", mailbox_id: null, customer_id: null, team_id: null, category: null, priority: "kritisch" },
  ];
  // Domain-Regel steht vorn und gewinnt; Team/Kategorie/Priorität kommen aus dem Postfach.
  const a = MB.decideRoute(rules, box, { from: "x@kunde.example", subject: "Rechnung 42" });
  assert.deepEqual([a.ruleId, a.customerId, a.teamId, a.category, a.priority], [1, 7, 5, "Anfrage", "niedrig"]);
  // Subdomain zählt zur Domain.
  assert.equal(MB.decideRoute(rules, box, { from: "x@mail.kunde.example", subject: "" }).ruleId, 1);
  // „kunde.example" darf nicht auf „meinkunde.example" passen.
  assert.equal(MB.decideRoute(rules, box, { from: "x@meinkunde.example", subject: "" }).ruleId, null);
  // Betreffregel ohne Domain-Treffer: Groß-/Kleinschreibung egal.
  const b = MB.decideRoute(rules, box, { from: "x@fremd.example", subject: "Ihre RECHNUNG" });
  assert.deepEqual([b.ruleId, b.teamId, b.category, b.priority], [2, 9, "Änderung", "hoch"]);
  // Regel an ein anderes Postfach gebunden greift nicht; inaktive nie.
  assert.equal(MB.decideRoute(rules, box, { from: "x@fremd.example", subject: "Notfall" }).ruleId, null);
  assert.equal(MB.decideRoute(rules, { ...box, id: 2 }, { from: "x@fremd.example", subject: "Notfall" }).priority, "kritisch");
  assert.equal(MB.decideRoute(rules, box, { from: "x@fremd.example", subject: "aus" }).ruleId, null);
  // Unbekannter Absender: Vorgabe des Postfachs; ganz ohne Postfach: nichts.
  const c = MB.decideRoute(rules, box, { from: "x@fremd.example", subject: "Hallo" });
  assert.deepEqual([c.ruleId, c.teamId, c.category, c.priority], [null, 5, "Anfrage", "niedrig"]);
  const d = MB.decideRoute(rules, null, { from: "x@fremd.example", subject: "Hallo" });
  assert.deepEqual([d.teamId, d.category, d.priority], [null, null, null]);
});

test("Regeln anlegen, prüfen, umsortieren, probieren, löschen", async () => {
  const mk = (b) => call("POST", "/api/settings/mail-rules", { body: b });
  assert.equal((await mk({ name: "", kind: "sender_domain", value: "x.de", priority: "hoch" })).status, 400);
  assert.equal((await mk({ name: "R", kind: "unbekannt", value: "x", priority: "hoch" })).status, 400);
  assert.match((await mk({ name: "R", kind: "sender_domain", value: "keine domain", priority: "hoch" })).data.error, /Domain/);
  assert.match((await mk({ name: "R", kind: "subject_contains", value: "x", priority: "hoch" })).data.error, /mindestens 2/);
  assert.match((await mk({ name: "R", kind: "sender_domain", value: "x.example" })).data.error, /bewirkt nichts/);
  assert.match((await mk({ name: "R", kind: "subject_contains", value: "abc", customerId: musterbauId })).data.error, /Absender-Domain/);
  assert.match((await mk({ name: "R", kind: "subject_contains", value: "abc", priority: "sofort" })).data.error, /Priorität/);
  assert.equal((await mk({ name: "R", kind: "sender_domain", value: "x.example", customerId: 99999 })).status, 400);

  const r1 = await mk({ name: "Musterbau", kind: "sender_domain", value: "@Neu-Musterbau.example", customerId: musterbauId });
  assert.equal(r1.status, 201, JSON.stringify(r1.data));
  const r2 = await mk({ name: "Rechnungen", kind: "subject_contains", value: "Rechnung", category: "Änderung", priority: "hoch", teamId: adhocId });
  assert.equal(r2.status, 201);
  let rules = r2.data.rules;
  assert.deepEqual(rules.map((r) => r.name), ["Musterbau", "Rechnungen"]);
  assert.equal(rules[0].value, "neu-musterbau.example");
  assert.equal(rules[0].customerName, "Musterbau GmbH");

  // Reihenfolge: nach oben / unten und komplett neu
  const up = await call("POST", `/api/settings/mail-rules/${rules[1].id}/move`, { body: { direction: "up" } });
  assert.deepEqual(up.data.rules.map((r) => r.name), ["Rechnungen", "Musterbau"]);
  const same = await call("POST", `/api/settings/mail-rules/${rules[1].id}/move`, { body: { direction: "up" } });
  assert.equal(same.status, 200); // schon oben: nichts passiert, kein Fehler
  const order = await call("POST", "/api/settings/mail-rules/order", { body: { ids: [rules[0].id, rules[1].id] } });
  assert.deepEqual(order.data.rules.map((r) => r.name), ["Musterbau", "Rechnungen"]);
  assert.equal((await call("POST", "/api/settings/mail-rules/order", { body: { ids: [rules[0].id] } })).status, 409);
  assert.equal((await call("POST", `/api/settings/mail-rules/${rules[0].id}/move`, { body: { direction: "seitwärts" } })).status, 400);

  // Regel probieren
  const tried = await call("POST", "/api/settings/mail-rules/try", { body: { from: "chef@neu-musterbau.example", subject: "Hallo" } });
  assert.equal(tried.data.ruleName, "Musterbau");
  assert.equal(tried.data.customerName, "Musterbau GmbH");
  assert.equal(tried.data.category, "Störung");
  assert.equal((await call("POST", "/api/settings/mail-rules/try", { body: { from: "kaputt" } })).status, 400);

  // ändern und löschen
  const put = await call("PUT", `/api/settings/mail-rules/${rules[1].id}`, { body: { name: "Rechnungen", kind: "subject_contains", value: "Rechnung", category: "Änderung", priority: "normal", active: false } });
  assert.equal(put.status, 200);
  assert.equal(put.data.rules.find((r) => r.name === "Rechnungen").active, false);
  await call("PUT", `/api/settings/mail-rules/${rules[1].id}`, { body: { name: "Rechnungen", kind: "subject_contains", value: "Rechnung", category: "Änderung", priority: "hoch", teamId: adhocId, active: true } });
  assert.equal((await call("DELETE", "/api/settings/mail-rules/99999")).status, 404);
});

// --- Eingang: Zuordnung zum Postfach, Routing ----------------------------------------------------

test("Mail an support@ und rechnung@ landet in verschiedenen Gruppen mit Vorgaben des Postfachs", async () => {
  const a = await deliver({ from: "Hans Fremd <hans@fremd.example>", to: "Support <support@beispiel-it.example>", subject: "Kein Internet", id: "<a1@fremd.example>" });
  assert.equal(a.action, "ticket");
  const ta = ticket(a.ticketId);
  assert.equal(ta.team_id, adhocId);
  assert.equal(ta.category, "Anfrage");
  assert.equal(ta.priority, "hoch");
  assert.equal(ta.mailbox_id, supportBox.id);
  const b = await deliver({ from: "Hans Fremd <hans@fremd.example>", to: "rechnung@beispiel-it.example", subject: "Frage zur Zahlung", id: "<a2@fremd.example>" });
  const tb = ticket(b.ticketId);
  assert.equal(tb.team_id, werkstattId);
  assert.equal(tb.priority, "niedrig");
  assert.equal(tb.mailbox_id, rechnungBox.id);
  // Unbekannter Absender: Sammelkunde „Unzugeordnet"
  assert.equal(db.prepare("SELECT name FROM customers WHERE id = ?").get(ta.customer_id).name, "Unzugeordnet");
  // Verlauf nennt das Postfach
  const ev = db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'mail_in'").get(a.ticketId);
  assert.equal(JSON.parse(ev.payload).postfach, "Support");
  // Cc zählt ebenfalls als Empfänger
  const c = await deliver({ from: "hans@fremd.example", to: "andere@extern.example", cc: "rechnung@beispiel-it.example", subject: "Nur in Kopie", id: "<a3@fremd.example>" });
  assert.equal(ticket(c.ticketId).mailbox_id, rechnungBox.id);
  // Empfänger ohne Postfach: bisheriges Verhalten (Störung, normal, keine Gruppe, kein Postfach)
  const d = await deliver({ from: "hans@fremd.example", to: "service@example", subject: "Ganz normal", id: "<a4@fremd.example>" });
  const td = ticket(d.ticketId);
  assert.deepEqual([td.category, td.priority, td.team_id, td.mailbox_id], ["Störung", "normal", null, null]);
});

test("Regel Absender-Domain → Kunde, Betreff → Kategorie/Priorität; bekannter Kontakt hat Vorrang", async () => {
  const a = await deliver({ from: "Chef <chef@neu-musterbau.example>", to: "support@beispiel-it.example", subject: "Drucker", id: "<r1@neu-musterbau.example>" });
  const ta = ticket(a.ticketId);
  assert.equal(ta.customer_id, musterbauId);
  const ev = JSON.parse(db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'mail_in'").get(a.ticketId).payload);
  assert.equal(ev.kunde, "regel");
  assert.equal(ev.regel, "Musterbau");
  // Die Domain-Regel setzt nur den Kunden; die übrigen Vorgaben kommen aus dem Postfach.
  assert.deepEqual([ta.team_id, ta.category, ta.priority], [adhocId, "Anfrage", "hoch"]);

  const b = await deliver({ from: "x@fremd.example", to: "rechnung@beispiel-it.example", subject: "Ihre Rechnung 4711", id: "<r2@fremd.example>" });
  const tb = ticket(b.ticketId);
  assert.deepEqual([tb.category, tb.priority, tb.team_id], ["Änderung", "hoch", adhocId]);

  // Bekannter Kontakt (Kontakt-E-Mail am Kunden) wird vom bestehenden Abgleich gefunden — die
  // Regel für eine andere Domain ändert daran nichts.
  const c = await deliver({ from: "Petra <petra@musterbau.example>", to: "support@beispiel-it.example", subject: "Kontakt", id: "<r3@musterbau.example>" });
  const ev3 = JSON.parse(db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'mail_in'").get(c.ticketId).payload);
  assert.notEqual(ev3.kunde, "regel");
  assert.equal(ticket(c.ticketId).customer_id, musterbauId);
});

test("Regel auf deaktivierten Bestand lässt das Ticket nicht scheitern", async () => {
  const teamId = db.prepare("INSERT INTO teams (name, sort_order, active, created_at) VALUES ('Weg damit', 90, 1, ?)").run(Date.now()).lastInsertRowid;
  const made = await call("POST", "/api/settings/mail-rules", { body: { name: "Tote Gruppe", kind: "subject_contains", value: "totegruppe", teamId, priority: "kritisch" } });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  db.prepare("UPDATE teams SET active = 0 WHERE id = ?").run(teamId);
  const r = await deliver({ from: "x@fremd.example", to: "support@beispiel-it.example", subject: "totegruppe hallo", id: "<tot@fremd.example>" });
  assert.equal(r.action, "ticket");
  const t = ticket(r.ticketId);
  assert.equal(t.priority, "kritisch"); // die übrige Wirkung der Regel bleibt
  assert.equal(t.team_id, null); // die inzwischen deaktivierte Gruppe entfällt
  // Regel wieder entfernen, damit sie die späteren Tests nicht stört
  await call("DELETE", `/api/settings/mail-rules/${made.data.id}`);
});

test("zentraler Eingang: Empfänger im Vertrag (to) ordnet das Postfach zu", async () => {
  const res = await fetch(`${base}/api/internal/mail/inbound`, {
    method: "POST",
    headers: require("@emha/stack-core/service-auth-testkit").headers("settings", "tickets", { "content-type": "application/json" }),
    body: JSON.stringify({ messageId: "<zentral-1@fremd.example>", from: { address: "hans@fremd.example", name: "Hans" }, to: [{ address: "rechnung@beispiel-it.example" }], subject: "Über den Konnektor", text: "Hallo" }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(ticket(body.ticketId).mailbox_id, rechnungBox.id);
});

test("Abruf mit opts.mailbox: das Postfach gilt auch ohne passende Empfängeradresse", async () => {
  const row = MB.get(db, supportBox.id);
  const r = await deliver({ from: "x@fremd.example", to: "verteiler@extern.example", subject: "Über Weiterleitung", id: "<w1@fremd.example>" }, { mailbox: row });
  assert.equal(ticket(r.ticketId).mailbox_id, supportBox.id);
});

// --- Zitate kürzen, Original bleibt --------------------------------------------------------------

const OUTLOOK_REPLY = [
  "Guten Tag,", "", "das Problem besteht weiterhin.", "", "Mit freundlichen Grüßen", "Petra Musterfrau", "Musterbau GmbH", "",
  "________________________________", "Von: Support <support@beispiel-it.example>", "Gesendet: Dienstag, 15. September 2026 14:02", "An: Petra Musterfrau", "Betreff: AW: Monitor [T-0]", "", "Wir haben den Treiber getauscht.",
].join("\r\n");

test("neues Ticket: sichtbarer Text ohne Signatur/Zitat, Original vollständig in description_full", async () => {
  const r = await deliver({ from: "hans@fremd.example", to: "support@beispiel-it.example", subject: "Nochmal", body: OUTLOOK_REPLY, id: "<q1@fremd.example>" });
  const t = ticket(r.ticketId);
  assert.equal(t.description, "Guten Tag,\n\ndas Problem besteht weiterhin.");
  assert.match(t.description_folded, /Mit freundlichen Grüßen/);
  assert.match(t.description_folded, /Treiber getauscht/);
  assert.equal(t.description_full.replace(/\r/g, "").trim(), OUTLOOK_REPLY.replace(/\r/g, "").trim());
  const detail = (await call("GET", `/api/tickets/${r.ticketId}`)).data;
  assert.equal(detail.description, t.description);
  assert.match(detail.descriptionFolded, /Treiber getauscht/);
  assert.equal(detail.mailboxName, "Support");
});

test("Weiterleitung (Fwd:/WG:) bleibt ungekürzt", async () => {
  const r = await deliver({ from: "hans@fremd.example", to: "support@beispiel-it.example", subject: "WG: Drucker", body: OUTLOOK_REPLY, id: "<q2@fremd.example>" });
  const t = ticket(r.ticketId);
  assert.equal(t.description_folded, null);
  assert.equal(t.description_full, null);
  assert.match(t.description, /Treiber getauscht/);
});

test("Antwort auf ein Ticket: Kommentar zeigt nur den neuen Text, Zitat einklappbar, Original erhalten", async () => {
  const first = await deliver({ from: "Petra <petra@musterbau.example>", to: "support@beispiel-it.example", subject: "Scanner", id: "<c1@musterbau.example>" });
  const number = ticket(first.ticketId).number;
  const reply = [
    "Danke, jetzt geht es.", "", `Am 15.09.2026 um 14:02 schrieb Support <support@beispiel-it.example>:`, "> Bitte Kabel prüfen.", "> Viele Grüße",
  ].join("\r\n");
  const r = await deliver({ from: "Petra <petra@musterbau.example>", to: "support@beispiel-it.example", subject: `AW: [T-${number}] Scanner`, body: reply, id: "<c2@musterbau.example>" });
  assert.equal(r.action, "kommentar");
  const c = db.prepare("SELECT * FROM ticket_comments WHERE id = ?").get(r.commentId);
  assert.equal(c.body, "Danke, jetzt geht es.");
  assert.match(c.body_folded, /Kabel prüfen/);
  assert.equal(c.body_full.replace(/\r/g, ""), reply.replace(/\r/g, ""));
  const detail = (await call("GET", `/api/tickets/${first.ticketId}`)).data;
  const shown = detail.comments.find((x) => x.id === r.commentId);
  assert.equal(shown.body, "Danke, jetzt geht es.");
  assert.match(shown.bodyFolded, /Kabel prüfen/);
  assert.equal(shown.hasFull, true);
  // Kommentar ohne Zitat: keine Spalten gesetzt
  const plain = await deliver({ from: "Petra <petra@musterbau.example>", to: "support@beispiel-it.example", subject: `AW: [T-${number}] Scanner`, body: "Noch eine Frage.", id: "<c3@musterbau.example>" });
  const pc = db.prepare("SELECT body_folded, body_full FROM ticket_comments WHERE id = ?").get(plain.commentId);
  assert.deepEqual([pc.body_folded, pc.body_full], [null, null]);
});

// --- Schleifenschutz -----------------------------------------------------------------------------

test("Schleifenschutz: eigene Absender (Postfach, Benutzer, Versandadresse) und Auto-Antworten erzeugen kein Ticket und keine Mail", async () => {
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n;
  const start = count();
  sent.length = 0;
  const cases = [
    { from: "support@beispiel-it.example", subject: "von uns selbst" },
    { from: "Buchhaltung <RECHNUNG@beispiel-it.example>", subject: "von uns selbst, Großschreibung" },
    { from: "service@example", subject: "Umgebungs-Versandadresse" },
    { from: "hans@fremd.example", subject: "Abwesend", extra: ["Auto-Submitted: auto-replied"] },
    { from: "hans@fremd.example", subject: "Ohne Unterdrückung", extra: ["X-Auto-Response-Suppress: All"] },
    { from: "hans@fremd.example", subject: "Rundschreiben", extra: ["Precedence: bulk"] },
    { from: "hans@fremd.example", subject: "Liste", extra: ["Precedence: list"] },
    { from: "hans@fremd.example", subject: "Newsletter", extra: ["List-Unsubscribe: <mailto:x@y.example>"] },
    { from: "MAILER-DAEMON@fremd.example", subject: "Undelivered Mail Returned to Sender" },
    { from: "hans@fremd.example", subject: "Automatische Antwort: Urlaub" },
  ];
  for (const c of cases) {
    const r = await deliver({ ...c, to: "support@beispiel-it.example" });
    assert.ok(["schleife", "auto_antwort"].includes(r.action), `${c.subject} -> ${r.action}`);
  }
  await app.settleFollowUps();
  assert.equal(count(), start);
  assert.equal(sent.length, 0);
  // auch auf ein bestehendes Ticket antwortet eine Auto-Antwort nicht als Kommentar
  const first = await deliver({ from: "Petra <petra@musterbau.example>", to: "support@beispiel-it.example", subject: "Vorgang", id: "<s1@musterbau.example>" });
  const number = ticket(first.ticketId).number;
  const auto = await deliver({ from: "petra@musterbau.example", to: "support@beispiel-it.example", subject: `Automatische Antwort: [T-${number}] Vorgang`, extra: ["Auto-Submitted: auto-replied"] });
  assert.equal(auto.action, "auto_antwort");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ticket_comments WHERE ticket_id = ?").get(first.ticketId).n, 0);
});

test("Bestätigungsmails tragen Auto-Submitted und gehen vom Postfach raus, wenn es eigenen Versand hat", async () => {
  sent.length = 0;
  transports.length = 0;
  const r = await deliver({ from: "Hans <hans@fremd.example>", to: "rechnung@beispiel-it.example", subject: "Zahlungsfrage", id: "<b1@fremd.example>" });
  await app.settleFollowUps();
  assert.equal(sent.length, 1);
  const msg = sent[0];
  assert.deepEqual(msg.from, { name: "Buchhaltung", address: "rechnung@beispiel-it.example" });
  assert.equal(msg.to, "hans@fremd.example");
  assert.equal(msg.headers["Auto-Submitted"], "auto-generated");
  assert.equal(msg.headers["X-Auto-Response-Suppress"], "All");
  assert.match(msg.text, /-- \nBuchhaltung · Beispiel IT$/); // Signatur des Postfachs, nicht die allgemeine
  assert.equal(transports[0].host, "203.0.113.10"); // geprüfte IP, Name nur als TLS-Servername
  assert.equal(transports[0].tls.servername, "smtp.beispiel-it.example");
  assert.equal(transports[0].auth.pass, "pw-smtp");
  // und die gesendete Mail ist als „aus" protokolliert (Absender = Postfach)
  const logged = db.prepare("SELECT from_email FROM mail_messages WHERE ticket_id = ? AND direction = 'out'").get(r.ticketId);
  assert.equal(logged.from_email, "rechnung@beispiel-it.example");
});

test("Antwort aus dem Ticket geht über das Postfach des Tickets; ohne eigenen Versand mit Reply-To", async () => {
  // Ticket über rechnung@ (eigener SMTP)
  const t1 = await deliver({ from: "Hans <hans@fremd.example>", to: "rechnung@beispiel-it.example", subject: "Nachfrage", id: "<b2@fremd.example>" });
  await app.settleFollowUps();
  sent.length = 0;
  const r1 = await call("POST", `/api/tickets/${t1.ticketId}/comments`, { body: { body: "Wir prüfen das.", sendMail: true } });
  assert.equal(r1.status, 201, JSON.stringify(r1.data));
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].from, { name: "Buchhaltung", address: "rechnung@beispiel-it.example" });
  assert.match(sent[0].text, /Buchhaltung · Beispiel IT$/);
  assert.equal(sent[0].inReplyTo, "<b2@fremd.example>");

  // Ticket über support@ (nur IMAP, kein eigener SMTP): allgemeiner Weg, Antwort-an = Postfach
  const t2 = await deliver({ from: "Hans <hans@fremd.example>", to: "support@beispiel-it.example", subject: "Nachfrage 2", id: "<b3@fremd.example>" });
  await app.settleFollowUps();
  sent.length = 0;
  const r2 = await call("POST", `/api/tickets/${t2.ticketId}/comments`, { body: { body: "Erledigt.", sendMail: true } });
  assert.equal(r2.status, 201);
  assert.equal(sent[0].from, "service@example");
  assert.equal(sent[0].replyTo, "support@beispiel-it.example");
  assert.match(sent[0].text, /Support-Team\n0731 1234$/);

  // Ticket ohne Postfach: unverändert, kein Reply-To
  const t3 = await deliver({ from: "Hans <hans@fremd.example>", to: "service@example", subject: "Nachfrage 3", id: "<b4@fremd.example>" });
  await app.settleFollowUps();
  sent.length = 0;
  await call("POST", `/api/tickets/${t3.ticketId}/comments`, { body: { body: "Ok.", sendMail: true } });
  assert.equal(sent[0].from, "service@example");
  assert.equal(sent[0].replyTo, undefined);
});

// --- Abruf und Verbindung prüfen -----------------------------------------------------------------

function fakeImap(script) {
  script.configs = [];
  script.seen = [];
  return {
    ImapFlow: class {
      constructor(cfg) { script.configs.push(cfg); }
      on() {}
      async connect() { if (script.connectError) throw script.connectError; }
      async getMailboxLock(folder) { if (script.folderError) throw script.folderError; script.folder = folder; return { release() {} }; }
      async search() { return script.unseen || []; }
      fetch() {
        const msgs = script.messages || [];
        return (async function* () { for (const m of msgs) yield m; })();
      }
      async messageFlagsAdd(range) { script.seen.push(range.uid); }
      async logout() {}
    },
  };
}

test("Abruf je Postfach: Mail wird Ticket dieses Postfachs, als gelesen markiert, Ergebnis in Worten", async () => {
  const script = { messages: [
    { uid: 11, size: 400, source: Buffer.from(raw({ from: "Hans <hans@fremd.example>", to: "irgendwer@extern.example", subject: "Per IMAP", id: "<imap-1@fremd.example>" })) },
    { uid: 12, size: 400, source: Buffer.from(raw({ from: "support@beispiel-it.example", to: "support@beispiel-it.example", subject: "Eigene Mail", id: "<imap-2@fremd.example>" })) },
  ] };
  app.mailboxDeps.imapflow = fakeImap(script);
  const results = await app.pollMailboxes();
  const support = results.find((r) => r.id === supportBox.id);
  assert.equal(support.result.processed, 2);
  assert.deepEqual(script.seen.slice(0, 2), ["11", "12"]);
  const t = db.prepare("SELECT * FROM tickets WHERE title = 'Per IMAP'").get();
  assert.equal(t.mailbox_id, supportBox.id);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE title = 'Eigene Mail'").get().n, 0);
  const row = MB.get(db, supportBox.id);
  assert.equal(row.last_poll_ok, 1);
  assert.match(row.last_poll_text, /2 Nachrichten verarbeitet/);
  // das Passwort kam entschlüsselt beim Client an, im Klartext nur dort
  assert.equal(script.configs[0].auth.pass, "neues-Passwort");
  assert.equal(script.configs[0].host, "203.0.113.10");
  assert.equal(script.configs[0].tls.servername, "imap.beispiel-it.example");
  assert.equal(script.folder, "INBOX");
});

test("Abruf-Fehler landen in Worten am Postfach und halten die anderen nicht auf", async () => {
  const script = { connectError: Object.assign(new Error("Command failed"), { authenticationFailed: true }) };
  app.mailboxDeps.imapflow = fakeImap(script);
  const results = await app.pollMailboxes();
  assert.equal(results.length, 2); // Support und Buchhaltung, beide versucht
  const row = MB.get(db, supportBox.id);
  assert.equal(row.last_poll_ok, 0);
  assert.match(row.last_poll_text, /Anmeldung abgelehnt/);
});

test("inaktive und Demo-Postfächer werden nicht abgerufen", async () => {
  db.prepare("UPDATE mailboxes SET active = 0 WHERE id = ?").run(rechnungBox.id);
  const script = { messages: [] };
  app.mailboxDeps.imapflow = fakeImap(script);
  const results = await app.pollMailboxes();
  assert.deepEqual(results.map((r) => r.id), [supportBox.id]);
  db.prepare("UPDATE mailboxes SET active = 1 WHERE id = ?").run(rechnungBox.id);
});

test("Verbindung prüfen: Ergebnis immer als Wort — in Ordnung, Anmeldung, Server, Zeit, Ordner, Passwort fehlt", async () => {
  const ok = { unseen: [1, 2, 3] };
  app.mailboxDeps.imapflow = fakeImap(ok);
  const form = { name: "Support", address: "support@beispiel-it.example", imap: { host: "imap.beispiel-it.example", user: "support@beispiel-it.example", password: "" } };
  let r = await call("POST", "/api/settings/mailboxes/test", { body: { id: supportBox.id, ...form } });
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.summary, "Verbindung in Ordnung");
  assert.match(r.data.parts[0].text, /3 ungelesene Nachrichten/);
  assert.equal(MB.get(db, supportBox.id).last_check_ok, 1); // gespeichert am Postfach

  const fail = async (error, re) => {
    app.mailboxDeps.imapflow = fakeImap(error);
    const res = await call("POST", "/api/settings/mailboxes/test", { body: { id: supportBox.id, ...form } });
    assert.equal(res.status, 200);
    assert.equal(res.data.ok, false);
    assert.equal(res.data.summary, "Verbindung fehlgeschlagen");
    assert.match(res.data.parts[0].text, re, res.data.parts[0].text);
    assert.ok(!res.data.parts[0].text.includes("neues-Passwort") && !res.data.parts[0].text.includes("Kaputt") && !/ECONN|ENOTFOUND|10\.0\.0\.1/.test(res.data.parts[0].text));
  };
  await fail({ connectError: Object.assign(new Error("x"), { authenticationFailed: true }) }, /Anmeldung abgelehnt/);
  // Netzfehler sehen von außen alle gleich aus (kein Port-Scan über die Fehlermeldung)
  const generic = /^Verbindung fehlgeschlagen: Server nicht erreichbar oder abgelehnt/;
  await fail({ connectError: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) }, generic);
  await fail({ connectError: Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:993"), { code: "ECONNREFUSED" }) }, generic);
  await fail({ connectError: Object.assign(new Error("Socket timeout"), { code: "ETIMEDOUT" }) }, generic);
  await fail({ connectError: Object.assign(new Error("self-signed certificate"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }) }, generic);
  await fail({ folderError: Object.assign(new Error("Mailbox doesn't exist"), { serverResponseCode: "NONEXISTENT" }) }, /Ordner „INBOX“ nicht gefunden/);
  await fail({ connectError: new Error("Kaputt mit neues-Passwort drin") }, /^Verbindung fehlgeschlagen/);

  // neues Postfach ohne Passwort im Formular: „nicht geprüft", mit Grund
  r = await call("POST", "/api/settings/mailboxes/test", { body: { name: "Neu", address: "neu@beispiel-it.example", imap: { host: "imap.beispiel-it.example", user: "u", password: "" } } });
  assert.equal(r.data.ok, false);
  assert.match(r.data.parts[0].text, /Passwort/);

  // gespeichertes Passwort nicht lesbar (Schlüssel gewechselt)
  process.env.TICKETS_MAILBOX_KEY = "wechsel";
  r = await call("POST", "/api/settings/mailboxes/test", { body: { id: supportBox.id, ...form } });
  process.env.TICKETS_MAILBOX_KEY = MAILBOX_KEY;
  assert.equal(r.data.ok, false);
  assert.match(r.data.parts[0].text, /Passwort fehlt oder ist nicht lesbar/);
});

test("Verbindung prüfen: SMTP-Teil, zentrales Postfach, Postfach nicht gefunden", async () => {
  app.mailboxDeps.imapflow = fakeImap({ unseen: [] });
  const okBody = { id: rechnungBox.id, name: "Buchhaltung", address: "rechnung@beispiel-it.example", imap: { host: "imap.beispiel-it.example", user: "rechnung@beispiel-it.example", password: "" }, smtp: { host: "smtp.beispiel-it.example", port: 587, user: "rechnung@beispiel-it.example", password: "" } };
  let r = await call("POST", "/api/settings/mailboxes/test", { body: okBody });
  assert.equal(r.data.ok, true, JSON.stringify(r.data));
  assert.deepEqual(r.data.parts.map((p) => p.part), ["Abruf (IMAP)", "Versand (SMTP)"]);
  r = await call("POST", "/api/settings/mailboxes/test", { body: { ...okBody, smtp: { ...okBody.smtp, host: "smtp.kaputt.beispiel-it.example", password: "neu" } } });
  assert.equal(r.data.ok, false);
  assert.match(r.data.parts[1].text, /Anmeldung abgelehnt/);
  assert.equal(r.data.parts[0].ok, true);

  r = await call("POST", "/api/settings/mailboxes/test", { body: { name: "Zentral", address: "zentral@beispiel-it.example", kind: "central" } });
  assert.equal(r.data.ok, false);
  assert.match(r.data.parts[0].text, /nicht eingerichtet/);

  assert.equal((await call("POST", "/api/settings/mailboxes/test", { body: { id: 99999, name: "x", address: "x@beispiel-it.example" } })).status, 404);
});

test("Postfach löschen: nicht, solange Tickets daran hängen; ein leeres ja", async () => {
  const used = await call("DELETE", `/api/settings/mailboxes/${supportBox.id}`);
  assert.equal(used.status, 409);
  assert.match(used.data.error, /deaktivieren statt löschen/);
  const made = await call("POST", "/api/settings/mailboxes", { body: { name: "Leer", address: "leer@beispiel-it.example", imap: { host: "imap.beispiel-it.example", user: "u", password: "p" } } });
  const id = made.data.id;
  const del = await call("DELETE", `/api/settings/mailboxes/${id}`);
  assert.equal(del.status, 200);
  assert.equal((await call("DELETE", `/api/settings/mailboxes/${id}`)).status, 404);
});

test("ohne Schlüssel keine Passwörter: klare Fehlermeldung statt Klartext", async () => {
  const saved = process.env.TICKETS_MAILBOX_KEY;
  delete process.env.TICKETS_MAILBOX_KEY;
  assert.equal(secrets.ready(), false); // kein Ersatzschlüssel, auch nicht INTERNAL_SECRET
  const r = await call("POST", "/api/settings/mailboxes", { body: { name: "Ohne", address: "ohne@beispiel-it.example", imap: { host: "imap.beispiel-it.example", user: "u", password: "p" } } });
  process.env.TICKETS_MAILBOX_KEY = saved;
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Schlüssel fehlt/);
  assert.match(r.data.error, /Administrator/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mailboxes WHERE address = 'ohne@beispiel-it.example'").get().n, 0);
});

// --- Prüfbefunde Opus-Review Welle 1 -------------------------------------------------------------

test("gespeichertes Passwort wandert nicht zu einem geänderten Ziel (Speichern und Verbindung prüfen)", async () => {
  const same = { name: "Buchhaltung", address: "rechnung@beispiel-it.example", imap: { host: "imap.beispiel-it.example", user: "rechnung@beispiel-it.example", password: "" }, smtp: { host: "smtp.beispiel-it.example", port: 587, user: "rechnung@beispiel-it.example", password: "" }, teamId: werkstattId, defaultCategory: "Anfrage", defaultPriority: "niedrig" };
  const tweak = (patch) => ({ ...same, imap: { ...same.imap, ...(patch.imap || {}) }, smtp: { ...same.smtp, ...(patch.smtp || {}) } });
  const before = db.prepare("SELECT imap_pass_enc, smtp_pass_enc FROM mailboxes WHERE id = ?").get(rechnungBox.id);
  for (const [patch, re] of [
    [{ imap: { host: "imap2.beispiel-it.example" } }, /Passwort: bitte neu eingeben/],
    [{ imap: { port: 143 } }, /Passwort: bitte neu eingeben/],
    [{ imap: { user: "anderer@beispiel-it.example" } }, /Passwort: bitte neu eingeben/],
    [{ smtp: { host: "smtp2.beispiel-it.example" } }, /Versand-Passwort: bitte neu eingeben/],
    [{ smtp: { port: 465 } }, /Versand-Passwort: bitte neu eingeben/],
    [{ smtp: { user: "x@beispiel-it.example" } }, /Versand-Passwort: bitte neu eingeben/],
  ]) {
    const put = await call("PUT", `/api/settings/mailboxes/${rechnungBox.id}`, { body: tweak(patch) });
    assert.equal(put.status, 400, JSON.stringify(patch));
    assert.match(put.data.error, re);
    const probe = await call("POST", "/api/settings/mailboxes/test", { body: { id: rechnungBox.id, ...tweak(patch) } });
    assert.equal(probe.data.ok, false);
    assert.match(probe.data.parts[0].text, re); // kein Verbindungsaufbau mit dem alten Passwort
  }
  assert.deepEqual(db.prepare("SELECT imap_pass_enc, smtp_pass_enc FROM mailboxes WHERE id = ?").get(rechnungBox.id), before);
  // mit neuem Passwort geht die Änderung durch, unverändertes Ziel behält das alte
  const withPw = await call("PUT", `/api/settings/mailboxes/${rechnungBox.id}`, { body: tweak({ imap: { host: "imap2.beispiel-it.example", password: "frisch" } }) });
  assert.equal(withPw.status, 200, JSON.stringify(withPw.data));
  assert.equal(secrets.open(db.prepare("SELECT imap_pass_enc FROM mailboxes WHERE id = ?").get(rechnungBox.id).imap_pass_enc, "imap"), "frisch");
  const back = await call("PUT", `/api/settings/mailboxes/${rechnungBox.id}`, { body: tweak({ imap: { host: "imap.beispiel-it.example", password: "pw-2" } }) });
  assert.equal(back.status, 200);
  assert.equal((await call("PUT", `/api/settings/mailboxes/${rechnungBox.id}`, { body: tweak({}) })).status, 200);
});

test("Serveradresse: private, lokale und krumme Formen werden abgelehnt", () => {
  for (const h of ["172.18.0.5", "10.1.2.3", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "0177.0.0.01", "2130706433", "0x7f.0.0.1", "1.2.3", "localhost", "meinserver.local", "db.internal", "postgresql", "::1", "fd00::1", "[::1]", "::ffff:10.0.0.1"]) {
    assert.ok(MB.hostError(h), `${h} müsste abgelehnt werden`);
  }
  for (const h of ["imap.beispiel-it.example", "203.0.113.10", "8.8.8.8"]) assert.equal(MB.hostError(h), "", h);
});

test("Verbindungsziel wird aufgelöst und festgenagelt: interne Adressen (v4/v6, gemischt) sind gesperrt", async () => {
  const script = { unseen: [] };
  app.mailboxDeps.imapflow = fakeImap(script);
  const body = (host) => ({ name: "Test", address: "probe@beispiel-it.example", imap: { host, user: "u", password: "pw" } });
  for (const host of ["localtest.me", "intern.example", "zehn.example", "heim.example", "v6.example", "ula.example", "mapped.example", "gemischt.example", "gibt-es-nicht.example"]) {
    const r = await call("POST", "/api/settings/mailboxes/test", { body: body(host) });
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, false, host);
    assert.match(r.data.parts[0].text, /^Verbindung fehlgeschlagen: Server nicht erreichbar oder abgelehnt/, host);
    assert.ok(!/127\.|172\.18|10\.|192\.168|::1|fd00/.test(r.data.parts[0].text), "keine Adresse in der Meldung");
  }
  assert.deepEqual(script.configs, [], "es wurde nie eine Verbindung aufgebaut");
  // Abruf und Versand nageln ebenfalls fest
  await assert.rejects(MB.pinImapConfig({ host: "intern.example", port: 993, secure: true, auth: {} }));
  await assert.rejects(MB.pinSmtpConfig({ host: "zehn.example", port: 587 }));
  const ok = await MB.pinImapConfig({ host: "imap.beispiel-it.example", port: 993, secure: true, auth: {} });
  assert.equal(ok.host, "203.0.113.10");
  assert.equal(ok.tls.servername, "imap.beispiel-it.example");
  // IP-Literale und IPv6-Schreibweisen direkt über die Sperrliste
  for (const ip of ["172.18.0.5", "10.0.0.1", "192.168.0.1", "::1", "fd00::1", "::ffff:10.0.0.1", "::ffff:a00:1", "fe80::1"]) assert.equal(ssrf.isBlockedIp(ip), true, ip);
  assert.equal(ssrf.isBlockedIp("203.0.113.10"), false);
});

test("Postfach-Abruf und Antwortversand über ein Postfach mit gesperrtem Ziel: Wort statt Verbindung", async () => {
  db.prepare("UPDATE mailboxes SET imap_host = 'intern.example', smtp_host = 'zehn.example' WHERE id = ?").run(rechnungBox.id);
  const script = { messages: [] };
  app.mailboxDeps.imapflow = fakeImap(script);
  await app.pollMailboxes();
  assert.deepEqual(script.configs.filter((c) => c.host === "172.18.0.5"), []);
  assert.match(MB.get(db, rechnungBox.id).last_poll_text, /^Verbindung fehlgeschlagen/);
  const t = await deliver({ from: "Hans <hans@fremd.example>", to: "rechnung@beispiel-it.example", subject: "Sperrtest", id: "<sperr@fremd.example>" });
  await app.settleFollowUps();
  sent.length = 0;
  const r = await call("POST", `/api/tickets/${t.ticketId}/comments`, { body: { body: "Antwort", sendMail: true } });
  assert.equal(r.status, 201);
  assert.equal(r.data.mail.sent, false); // nicht über das gesperrte Ziel
  assert.equal(sent.length, 0);
  db.prepare("UPDATE mailboxes SET imap_host = 'imap.beispiel-it.example', smtp_host = 'smtp.beispiel-it.example' WHERE id = ?").run(rechnungBox.id);
});

test("Weiterleitungs-Betreffs (Fwd:, WG:, Weiterleitung:, mit Leerraum) bleiben ungekürzt, andere werden gekürzt", async () => {
  for (const [i, subject] of ["Fwd: Drucker", "WG: Drucker", "  wg : Drucker", "Weiterleitung: Drucker", "TR: Drucker", "RV: Drucker"].entries()) {
    const r = await deliver({ from: "hans@fremd.example", to: "support@beispiel-it.example", subject, body: OUTLOOK_REPLY, id: `<fw${i}@fremd.example>` });
    assert.equal(ticket(r.ticketId).description_folded, null, subject);
  }
  for (const [i, subject] of ["Wichtig: Drucker", "Re: Drucker", "Swimmen: Drucker"].entries()) {
    const r = await deliver({ from: "hans@fremd.example", to: "support@beispiel-it.example", subject, body: OUTLOOK_REPLY, id: `<nf${i}@fremd.example>` });
    assert.ok(ticket(r.ticketId).description_folded, subject);
  }
  const src = fs.readFileSync(path.join(__dirname, "../lib/mail-inbound.js"), "utf8");
  assert.match(src, /FORWARD_SUBJECT_RE = \/\^\\s\*\(/); // Rückwärtsschrägstriche nicht verloren
});
