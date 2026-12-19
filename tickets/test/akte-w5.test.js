// Ticketakte, Design-Welle 5: Titel-Stift und TK-01 (Kommunikation offen unter der Beschreibung, Segment
// „Antwort an Kunde / Interne Notiz“, Knopfwort folgt, „! Neue Antwort vom Kunden“ im Kopf). Die Oberfläche
// wird an public/app.js geprüft, soweit das ohne Browser geht (Aussehen hell/dunkel/375 prüft die Vorschau);
// customerReplyAt über den echten Server.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-akte-w5-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };

let server;
let base;
let db;
async function call(method, url, body) {
  const res = await fetch(base + url, { method, headers: { ...ADMIN, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
}

before(async () => {
  const { createApp } = require("../server");
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  db = require("../lib/db").getDb();
  await call("GET", "/api/me");
});
after(() => server && server.close());

test("Titel-Stift: Symbolknopf im Kopf nur mit „Tickets bearbeiten“, er startet die Bearbeitung des Titels", () => {
  assert.match(app, /quick: can\("tickets\.bearbeiten"\) \? \[\{ id: "title-edit", label: "Titel bearbeiten", icon: EDIT_ICON \}\] : null,/);
  assert.match(app, /getElementById\("title-edit"\)\?\.addEventListener\("click", \(\) => \{ const el = document\.querySelector\("h1 \[data-inline=title\]"\); if \(el\) startInlineEdit\(el\); \}\);/);
});

test("TK-01: Kommunikation offen und vor den Tätigkeiten, Segment statt Kästchen, Knopfwort folgt der Wahl", () => {
  const comm = app.indexOf('<section class="card" data-fold="comm"');
  assert.ok(comm > app.indexOf('<section class="card" data-fold="desc"'), "nach der Beschreibung");
  assert.ok(comm < app.indexOf('<section class="card" id="activities" data-fold="activities"'), "vor den Tätigkeiten");
  assert.doesNotMatch(app, /data-fold="comm" data-fold-default="closed"/, "nicht mehr eingeklappt");
  assert.doesNotMatch(app, /id="cf-internal"/, "kein Kästchen „Interne Notiz“ mehr");
  assert.match(app, /<div class="segmented" role="group" aria-label="Art der Nachricht" id="cf-mode">/);
  assert.match(app, /data-mode="public">Antwort an Kunde<\/button>/);
  assert.match(app, /data-mode="internal">Interne Notiz<\/button>/);
  // Knopfwort: dieselbe Funktion wie im Browser
  const fn = new Function(`${/function commentSubmitLabel[\s\S]*?\n}/.exec(app)[0]}; return commentSubmitLabel;`)();
  assert.equal(fn("public", false), "Antwort speichern");
  assert.equal(fn("public", true), "Antwort senden");
  assert.equal(fn("internal", true), "Notiz speichern", "eine Notiz geht nie per Mail");
  assert.match(app, /internal: commentMode === "internal", sendMail: commentMode === "public" && sendBox\.checked/);
  assert.match(app, /\{ cls: "st-text st-warn", html: `! Neue Antwort vom Kunden /, "Zeichen und Wort im Kopf");
});

test("TK-01: ein Entwurf behält seine Art — eine begonnene interne Notiz kommt nach Neuladen nicht als Antwort zurück", () => {
  const detail = /async function renderTicketDetail[\s\S]*?\n}\n/.exec(app)[0];
  // Speichern: die Art steht neben dem Text, Löschen räumt beides.
  assert.match(detail, /localStorage\.setItem\(`\$\{draftKey\}\.mode`, commentMode\)/);
  assert.match(detail, /localStorage\.removeItem\(`\$\{draftKey\}\.mode`\)/);
  // Wiederherstellen: Art aus dem Entwurf, nur „internal“ oder die Vorgabe.
  assert.match(detail, /if \(restored\) \{\n\s+bodyEl\.value = restored;\n\s+commentMode = readDraftMode\(\);/);
  assert.match(detail, /=== "internal" \? "internal" : "public"/);
  assert.ok(detail.indexOf("let commentMode") < detail.indexOf("const restored = readDraft()"), "Art steht vor dem Wiederherstellen fest");
  assert.match(detail, /if \(commentMode !== "public"\) updateCommentForm\(\);/, "Segment, Knopfwort und Versand-Kästchen folgen dem Entwurf");
  // Umschalten sichert die Art eines vorhandenen Entwurfs mit.
  assert.match(detail, /commentMode = b\.dataset\.mode;\n\s+updateCommentForm\(\);\n\s+if \(bodyEl\.value\.trim\(\)\) draftSaver\.schedule\(\);/);
});

test("TK-01: customerReplyAt steht, solange die letzte öffentliche Nachricht vom Kunden ist", async () => {
  const customerId = Number(db.prepare("INSERT INTO customers (name, contact_email, central_id, number, active, created_at) VALUES (?, ?, ?, ?, 1, ?)")
    .run("Akte GmbH", "it@akte.example.test", "kunde-akte", "K-9002", Date.now()).lastInsertRowid);
  const t = (await call("POST", "/api/tickets", { customerId, title: "Drucker", reporterEmail: "melder@akte.example.test" })).data;
  const detail = async () => (await call("GET", `/api/tickets/${t.id}`)).data;
  assert.equal((await detail()).customerReplyAt, null, "ohne Nachricht");
  await call("POST", `/api/tickets/${t.id}/comments`, { body: "Wir schauen es uns an." });
  assert.equal((await detail()).customerReplyAt, null, "eigene Antwort ist keine Kundenantwort");
  // Antwort per Mail (so legt der Mail-Eingang sie an: Absenderadresse als author, ohne origin)
  const at = Date.now() + 1000;
  db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 0, ?)").run(t.id, "melder@akte.example.test", "Geht wieder nicht", at);
  let d = await detail();
  assert.equal(d.customerReplyAt, at);
  assert.equal(d.comments.find((c) => c.createdAt === at).fromCustomer, true);
  // Eine interne Notiz beantwortet den Kunden nicht
  db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 1, ?)").run(t.id, "a.schmidt", "Rückruf einplanen", at + 1000);
  assert.equal((await detail()).customerReplyAt, at);
  // Portal-Nachricht zählt ebenso
  db.prepare("INSERT INTO ticket_comments (ticket_id, author, origin, body, internal, created_at) VALUES (?, ?, 'portal', ?, 0, ?)").run(t.id, "Max Muster", "Noch da?", at + 2000);
  assert.equal((await detail()).customerReplyAt, at + 2000);
  // Öffentliche Antwort des Teams räumt den Hinweis ab
  db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 0, ?)").run(t.id, "a.schmidt", "Ja, Techniker kommt.", at + 3000);
  d = await detail();
  assert.equal(d.customerReplyAt, null);
  assert.equal(d.comments.filter((c) => c.fromCustomer).length, 2);
});

test("ID-R2: Kennungen (Ticketnummern, Kundennummer, Protokoll-, Artikel-Nr.) als .ident, nicht mehr .mono", () => {
  const pub = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
  const all = ["app.js", "ai-triage-ui.js", "recurrences.js", "protocol.js", "articles.js", "status.js", "form.js"].map(pub).join("\n");
  assert.doesNotMatch(all, /class="mono">T-|class="mono">\$\{(escapeHtml|esc)\((x|i|l)\.label\)\}|class="mono prot-label"|row-link mono/);
  assert.match(app, /class="row-link ident">\$\{escapeHtml\(t\.label\)\}<\/a>/, "Ticketliste");
  assert.match(app, /<span class="ticket-number ident">/, "Board");
  assert.match(app, /labelHtml: stackFormat\.ident\(t\.label\)/, "Pfad der Akte");
  assert.doesNotMatch(pub("styles.css"), /\.ticket-number \{ font-family/, "keine eigene Mono-Regel für die Nummer");
});
