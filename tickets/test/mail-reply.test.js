// Antworten aus dem Ticket heraus und die Bestätigung bei Anlage per Mail. Der SMTP-Transport ist
// gemockt: geprüft wird, WAS versendet würde (Betreff, Kopfzeilen, Anhänge), ohne Netz.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { simpleParser } = require("mailparser");

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-reply-"));
process.env.TICKETS_DATA_DIR = DATA_DIR;
process.env.INTERNAL_SECRET = "test";
process.env.BRAND_NAME = "Beispiel IT";
process.env.TICKETS_SMTP_HOST = "smtp.example";
process.env.TICKETS_SMTP_PORT = "587";
process.env.TICKETS_SMTP_FROM = "service@example";
delete process.env.TICKETS_IMAP_HOST;

const { createApp } = require("../server");
const mail = require("../lib/mail");

const sent = [];
mail.setTransportFactory(() => ({
  sendMail: async (message) => {
    sent.push(message);
    return { messageId: `<gesendet-${sent.length}@example>` };
  },
}));

let server;
let base;
let app;
const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins|tool-tickets" };

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

async function upload(ticketId, files) {
  const form = new FormData();
  for (const f of files) form.append("files", new Blob([f.content], { type: f.mime }), f.name);
  const res = await fetch(`${base}/api/tickets/${ticketId}/attachments`, { method: "POST", headers: ADMIN, body: form });
  return (await res.json()).attachments;
}

let customerId;
let ticketId;
let ticketNumber;

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH", contactEmail: "petra@musterbau.example" } })).data.id;
  // Signatur kommt aus settings › Unternehmen (letzter Stand in company_snapshot).
  require("../lib/settings").setCompanySnapshot(require("../lib/db").getDb(), { at: Date.now(), signature: "Anna Schmidt · Beispiel IT · 0731 1234", calendar: null, address: {} });
});
after(() => server.close());

test("Ticket per Mail: Absender bekommt eine Bestätigung mit Ticketnummer", async () => {
  sent.length = 0;
  const raw = [
    "From: Petra Musterfrau <petra@musterbau.example>",
    "To: service@example",
    "Subject: Monitor flackert",
    "Message-ID: <kunde-1@musterbau.example>",
    "Date: Mon, 21 Sep 2026 09:00:00 +0200",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Seit heute früh flackert der Monitor.",
  ].join("\r\n");
  const result = await app.processInboundMail(await simpleParser(raw));
  assert.equal(result.action, "ticket");
  ticketId = result.ticketId;
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  ticketNumber = t.number;

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "petra@musterbau.example");
  assert.equal(sent[0].from, "service@example");
  assert.equal(sent[0].subject, `[T-${ticketNumber}] Anfrage eingegangen: Monitor flackert`);
  assert.match(sent[0].text, new RegExp(`T-${ticketNumber}`));
  assert.match(sent[0].text, /Beispiel IT/);
  // Die Signatur aus der Verwaltung hängt unter jeder Mail.
  assert.match(sent[0].text, /-- \nAnna Schmidt · Beispiel IT · 0731 1234$/);
});

test("Antwort an den Melder: Betreff [T-…] Titel, Signatur, In-Reply-To und References", async () => {
  sent.length = 0;
  const r = await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Wir tauschen morgen das Kabel.", sendMail: true } });
  assert.equal(r.status, 201);
  assert.equal(r.data.mail.sent, true);
  assert.equal(r.data.mail.to, "petra@musterbau.example");
  assert.equal(sent.length, 1);
  const msg = sent[0];
  assert.equal(msg.subject, `[T-${ticketNumber}] Monitor flackert`);
  assert.equal(msg.to, "petra@musterbau.example");
  assert.match(msg.text, /^Wir tauschen morgen das Kabel\./);
  assert.match(msg.text, /Anna Schmidt · Beispiel IT/);
  // Threading: In-Reply-To ist die letzte eingegangene Mail dieses Tickets.
  assert.equal(msg.inReplyTo, "<kunde-1@musterbau.example>");
  assert.ok(msg.references.includes("<kunde-1@musterbau.example>"));
  // Die Antwort zählt als erste Reaktion im SLA-Sinn.
  assert.ok(r.data.firstResponseAt > 0);
});

test("Antwort mit Anhängen: gehen als Attachment mit", async () => {
  sent.length = 0;
  const files = await upload(ticketId, [
    { name: "Angebot.pdf", mime: "application/pdf", content: Buffer.from("%PDF-1.4\nAngebot\n") },
    { name: "Hinweise.txt", mime: "text/plain", content: Buffer.from("Bitte beachten") },
  ]);
  const r = await call("POST", `/api/tickets/${ticketId}/comments`, {
    body: { body: "Angebot anbei.", sendMail: true, attachmentIds: files.map((f) => f.id) },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.mail.attachments, 2);
  assert.deepEqual(r.data.mail.skipped, []);
  assert.deepEqual(sent[0].attachments.map((a) => a.filename), ["Angebot.pdf", "Hinweise.txt"]);
  // Der Pfad zeigt in das Datenverzeichnis, nicht irgendwohin.
  for (const a of sent[0].attachments) assert.ok(a.path.startsWith(path.join(DATA_DIR, "attachments")));
});

test("Antwort mit zu großer Anhangssumme: zu viel bleibt am Ticket und wird benannt", async () => {
  sent.length = 0;
  // Nutzerentscheidung 2026-09-24: Mitarbeiter-Uploads prüfen jetzt auch die Magic Bytes -- eine
  // reine 0x41-Füllung würde als "zip" nicht mehr durchkommen, deshalb die echte ZIP-Signatur
  // voranstellen (Größe bleibt bei 6 MB, das Budget dieses Tests bleibt unverändert).
  const big = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(6 * 1024 * 1024 - 4, 0x41)]);
  const files = await upload(ticketId, [
    { name: "teil1.zip", mime: "application/zip", content: big },
    { name: "teil2.zip", mime: "application/zip", content: big },
  ]);
  const r = await call("POST", `/api/tickets/${ticketId}/comments`, {
    body: { body: "Zwei große Dateien.", sendMail: true, attachmentIds: files.map((f) => f.id) },
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.mail.attachments, 1);
  assert.deepEqual(r.data.mail.skipped, ["teil2.zip"]);
  assert.equal(sent[0].attachments.length, 1);
  // Am Kommentar hängen trotzdem beide — im Service Desk fehlt nichts.
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  const comment = t.comments.find((c) => c.id === r.data.id);
  assert.equal(comment.attachments.length, 2);
});

test("Interne Notiz kann nicht an den Melder gehen, ohne Melderadresse auch nicht", async () => {
  sent.length = 0;
  const internal = await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Nur intern", internal: true, sendMail: true } });
  assert.equal(internal.status, 400);
  assert.match(internal.data.error, /interne Notiz/);

  const ohne = (await call("POST", "/api/tickets", { body: { customerId, title: "Ohne Melder" } })).data.id;
  const r = await call("POST", `/api/tickets/${ohne}/comments`, { body: { body: "Hallo?", sendMail: true } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Melder-E-Mail/);
  assert.equal(sent.length, 0);
});

test("Öffentlicher Kommentar ohne Schalter verschickt nichts", async () => {
  sent.length = 0;
  const r = await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Nur im Service Desk." } });
  assert.equal(r.status, 201);
  assert.equal(r.data.mail, null);
  assert.equal(sent.length, 0);
});

test("Statusmail bei „gelöst“ geht weiterhin an den Melder", async () => {
  sent.length = 0;
  const r = await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "geloest" } });
  assert.equal(r.status, 200);
  // Die Lösungsmeldung geht nach der Antwort im Hintergrund raus.
  await app.settleFollowUps();
  const solved = sent.find((m) => /Gelöst/.test(m.subject));
  assert.ok(solved, "Lösungsmeldung wurde versendet");
  assert.equal(solved.to, "petra@musterbau.example");
  assert.match(solved.subject, new RegExp(`^\\[T-${ticketNumber}\\] Gelöst:`));
  assert.match(solved.text, /Anna Schmidt · Beispiel IT/);
});

test("Gesendete Mails stehen im Thread: die nächste Antwort referenziert sie", async () => {
  await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "offen" } });
  sent.length = 0;
  const r = await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Nachtrag.", sendMail: true } });
  assert.equal(r.status, 201);
  // Eingegangene und gesendete Nachrichten zusammen bilden die References-Kette.
  assert.ok(sent[0].references.length >= 2);
  assert.ok(sent[0].references.includes("<kunde-1@musterbau.example>"));
  assert.ok(sent[0].references.some((id) => id.startsWith("<gesendet-")));
});

test("Ohne eingerichtetes SMTP wird der Schalter abgelehnt statt still verschluckt", async () => {
  const host = process.env.TICKETS_SMTP_HOST;
  delete process.env.TICKETS_SMTP_HOST;
  try {
    const r = await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Geht nicht.", sendMail: true } });
    assert.equal(r.status, 400);
    assert.match(r.data.error, /E-Mail-Versand/);
  } finally {
    process.env.TICKETS_SMTP_HOST = host;
  }
});
