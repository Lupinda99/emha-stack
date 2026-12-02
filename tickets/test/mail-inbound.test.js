// E-Mail-Eingang. Die Regeln werden an echten, mit mailparser geparsten Nachrichten geprüft; der
// IMAP-Client ist gemockt (kein Postfach, kein Netz).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { simpleParser } = require("mailparser");

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-mail-"));
process.env.TICKETS_DATA_DIR = DATA_DIR;
process.env.INTERNAL_SECRET = "test";
process.env.TICKETS_SMTP_FROM = "service@example";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.TICKETS_IMAP_HOST;

const { createApp } = require("../server");
const inbound = require("../lib/mail-inbound");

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

// Baut eine RFC-822-Nachricht und parst sie so, wie es der Abruf im Betrieb tut.
function rawMail({ from = "Petra Musterfrau <petra@musterbau.example>", to = "service@example", subject = "Monitor flackert", messageId = "<m1@musterbau.example>", extraHeaders = [], body = "Seit heute früh flackert der Monitor.", parts = null }) {
  const head = [`From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Message-ID: ${messageId}`, "Date: Mon, 21 Sep 2026 09:00:00 +0200", ...extraHeaders];
  if (!parts) {
    head.push("Content-Type: text/plain; charset=utf-8", "", body);
    return head.join("\r\n");
  }
  const boundary = "GRENZE42";
  head.push(`Content-Type: multipart/mixed; boundary="${boundary}"`, "");
  const chunks = parts.map((p) =>
    [`--${boundary}`, `Content-Type: ${p.mime}${p.filename ? `; name="${p.filename}"` : ""}`, ...(p.filename ? [`Content-Disposition: attachment; filename="${p.filename}"`, "Content-Transfer-Encoding: base64"] : []), "", p.filename ? Buffer.from(p.content).toString("base64") : p.content].join("\r\n")
  );
  return [...head, ...chunks, `--${boundary}--`, ""].join("\r\n");
}

async function deliver(options) {
  const parsed = await simpleParser(rawMail(options));
  return app.processInboundMail(parsed);
}

let customerId;
let unassignedId;

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH", contactEmail: "petra@musterbau.example" } })).data.id;
  unassignedId = (await call("GET", "/api/customers")).data.customers.find((c) => c.name === "Unzugeordnet").id;
});
after(() => server.close());

test("Betreff: Ticketnummer wird nur in eckigen Klammern erkannt", () => {
  assert.equal(inbound.parseTicketNumber("[T-1234] Re: Drucker"), 1234);
  assert.equal(inbound.parseTicketNumber("AW: [t-77] Frage"), 77);
  assert.equal(inbound.parseTicketNumber("Ticket T-1234 hat sich erledigt"), null);
  assert.equal(inbound.parseTicketNumber(""), null);
});

test("HTML-Rückfall: Tags werden gestrippt, Absätze bleiben Zeilen", () => {
  const text = inbound.htmlToText("<p>Hallo <b>Welt</b></p><script>böse()</script><p>Zweite&nbsp;Zeile</p>");
  assert.match(text, /Hallo/);
  assert.match(text, /Zweite Zeile/);
  assert.ok(!text.includes("böse"));
  assert.ok(!text.includes("<"));
});

test("Auto-Antworten und Bounces werden als solche erkannt", async () => {
  const auto = await simpleParser(rawMail({ extraHeaders: ["Auto-Submitted: auto-replied"] }));
  assert.match(inbound.autoReplyReason(auto), /Auto-Submitted/);
  const bulk = await simpleParser(rawMail({ extraHeaders: ["Precedence: bulk"] }));
  assert.match(inbound.autoReplyReason(bulk), /Precedence/);
  const daemon = await simpleParser(rawMail({ from: "MAILER-DAEMON@mail.example" }));
  assert.match(inbound.autoReplyReason(daemon), /mailer-daemon/i);
  const normal = await simpleParser(rawMail({}));
  assert.equal(inbound.autoReplyReason(normal), null);
});

test("Neue Mail eines bekannten Absenders wird zum Ticket des richtigen Kunden", async () => {
  const result = await deliver({});
  assert.equal(result.action, "ticket");
  assert.equal(result.assigned, true);
  const t = (await call("GET", `/api/tickets/${result.ticketId}`)).data;
  assert.equal(t.customerId, customerId);
  assert.equal(t.source, "email");
  assert.equal(t.title, "Monitor flackert");
  assert.equal(t.reporterEmail, "petra@musterbau.example");
  assert.equal(t.reporterName, "Petra Musterfrau");
  assert.match(t.description, /flackert der Monitor/);
  assert.equal(t.status, "neu");
  assert.ok(t.events.some((e) => e.kind === "mail_in" && e.payload.kunde === "kontakt"));
});

test("Dieselbe Nachricht ein zweites Mal: Dublette über die Message-ID", async () => {
  const before = (await call("GET", "/api/tickets")).data.total;
  const again = await deliver({});
  assert.equal(again.action, "dublette");
  assert.equal((await call("GET", "/api/tickets")).data.total, before);
});

test("Unbekannter Absender landet beim Sammelkunden „Unzugeordnet“", async () => {
  const result = await deliver({ from: "fremd@voellig-unbekannt.example", messageId: "<m2@x.example>", subject: "Wer seid ihr?" });
  assert.equal(result.action, "ticket");
  assert.equal(result.assigned, false);
  const t = (await call("GET", `/api/tickets/${result.ticketId}`)).data;
  assert.equal(t.customerId, unassignedId);
  assert.equal(t.customerName, "Unzugeordnet");
});

test("Absender aus der Ticket-Historie wird beim nächsten Mal wiedererkannt", async () => {
  // Das Ticket oben hängt am Sammelkunden — jetzt auf den echten Kunden umhängen …
  const list = (await call("GET", "/api/tickets?q=Wer seid ihr")).data.tickets;
  await call("PUT", `/api/tickets/${list[0].id}`, { body: { customerId, title: "Wer seid ihr?", reporterEmail: "fremd@voellig-unbekannt.example" } });
  // … die nächste Mail derselben Adresse findet ihn über die Historie.
  const result = await deliver({ from: "fremd@voellig-unbekannt.example", messageId: "<m3@x.example>", subject: "Noch eine Frage" });
  assert.equal(result.assigned, true);
  const t = (await call("GET", `/api/tickets/${result.ticketId}`)).data;
  assert.equal(t.customerId, customerId);
  assert.ok(t.events.some((e) => e.kind === "mail_in" && e.payload.kunde === "historie"));
});

test("Betreff mit [T-…] wird zum öffentlichen Kommentar, nicht zum zweiten Ticket", async () => {
  const first = (await call("GET", "/api/tickets?q=Monitor flackert")).data.tickets[0];
  const before = (await call("GET", "/api/tickets")).data.total;
  const result = await deliver({ subject: `AW: [T-${first.number}] Monitor flackert`, messageId: "<m4@x.example>", body: "Das Problem besteht weiterhin." });
  assert.equal(result.action, "kommentar");
  assert.equal(result.ticketId, first.id);
  assert.equal((await call("GET", "/api/tickets")).data.total, before);
  const t = (await call("GET", `/api/tickets/${first.id}`)).data;
  const comment = t.comments[t.comments.length - 1];
  assert.equal(comment.internal, false);
  assert.equal(comment.author, "petra@musterbau.example");
  assert.match(comment.body, /besteht weiterhin/);
  // Die Antwort des Kunden zählt nicht als Reaktion des Systemhauses.
  assert.equal(t.firstResponseAt, null);
});

// Review 2026-09-24, Befund 3 (Spoofing über die Ticketnummer im Betreff): ohne diese Prüfung
// könnte JEDER, der eine Ticketnummer errät oder aus einer weitergeleiteten Mail abliest, einem
// FREMDEN Kunden eine Nachricht als öffentlichen Kommentar "unterschieben" -- sichtbar über den
// Statuslink /t/ oder das Kundenportal des eigentlichen Kunden.
test("Befund 3: fremder Absender mit erratener Ticketnummer im Betreff bekommt KEIN Kommentar am fremden Ticket, sondern ein eigenes neues Ticket", async () => {
  const original = (await call("GET", "/api/tickets?q=Monitor flackert")).data.tickets[0];
  const totalBefore = (await call("GET", "/api/tickets")).data.total;
  const result = await deliver({
    from: "boese@fremd.example",
    subject: `[T-${original.number}] Ich klinke mich mal ein`,
    messageId: "<spoof-1@fremd.example>",
    body: "Das ist nicht meine Ticketnummer.",
  });
  assert.equal(result.action, "ticket", "die Mail darf NIE als Kommentar am fremden Ticket landen");
  assert.notEqual(result.ticketId, original.id);
  assert.equal((await call("GET", "/api/tickets")).data.total, totalBefore + 1, "es muss ein NEUES Ticket entstehen, kein Kommentar am alten");

  const originalAfter = (await call("GET", `/api/tickets/${original.id}`)).data;
  assert.ok(!originalAfter.comments.some((c) => c.body.includes("nicht meine Ticketnummer")), "das fremde Ticket bleibt unangetastet");

  const neu = (await call("GET", `/api/tickets/${result.ticketId}`)).data;
  assert.ok(neu.events.some((e) => e.kind === "mail_in_mismatch" && e.payload.betreffNummer === original.number), "der Verlauf hält fest, dass der Betreff eine andere Ticketnummer nannte");
});

test("Befund 3: derselbe Melder (reporter_email) darf mit der Ticketnummer im Betreff weiter kommentieren", async () => {
  const original = (await call("GET", "/api/tickets?q=Monitor flackert")).data.tickets[0];
  const result = await deliver({
    subject: `[T-${original.number}] Re: Monitor flackert`,
    messageId: "<echt-weiter@musterbau.example>",
    body: "Noch ein Nachtrag vom echten Melder.",
  });
  assert.equal(result.action, "kommentar");
  assert.equal(result.ticketId, original.id);
});

// mxAuthenticated() direkt: dmarc=pass reicht, dkim=pass nur mit passender header.d=, alles andere
// bleibt unbestätigt (fail closed).
test("mxAuthenticated(): dmarc=pass reicht; dkim=pass nur mit passender Domain; ohne Header/Treffer -> false", async () => {
  const dmarc = await simpleParser(rawMail({ extraHeaders: ["Authentication-Results: mx.example; dmarc=pass (p=REJECT) header.from=musterbau.example"] }));
  assert.equal(inbound.mxAuthenticated(dmarc, "petra@musterbau.example"), true);

  const dkimMatch = await simpleParser(rawMail({ extraHeaders: ["Authentication-Results: mx.example; dkim=pass header.d=musterbau.example; dmarc=none"] }));
  assert.equal(inbound.mxAuthenticated(dkimMatch, "petra@musterbau.example"), true);

  const dkimWrongDomain = await simpleParser(rawMail({ extraHeaders: ["Authentication-Results: mx.example; dkim=pass header.d=irgendwo-anders.example; dmarc=none"] }));
  assert.equal(inbound.mxAuthenticated(dkimWrongDomain, "petra@musterbau.example"), false, "eine fremde, aber gueltig signierte Domain darf nicht ausreichen");

  const failed = await simpleParser(rawMail({ extraHeaders: ["Authentication-Results: mx.example; dmarc=fail; dkim=fail"] }));
  assert.equal(inbound.mxAuthenticated(failed, "petra@musterbau.example"), false);

  const noHeader = await simpleParser(rawMail({}));
  assert.equal(inbound.mxAuthenticated(noHeader, "petra@musterbau.example"), false, "ohne verlaesslichen Header NIE automatisch zuordnen");
});

// Audit 2026-12-02 K10/K11: nur der oberste Authentication-Results zählt (der des eigenen MTA), und
// dkim=pass nur mit header.d = Absenderdomain im selben Eintrag.
test("mxAuthenticated(): vom Absender eingefügter Authentication-Results und fremde DKIM-Domain zählen nicht", async () => {
  const from = "petra@musterbau.example";
  const injected = await simpleParser(rawMail({ extraHeaders: [
    "Authentication-Results: mx.example; dmarc=fail header.from=musterbau.example; dkim=none",
    "Authentication-Results: x; dmarc=pass",
  ] }));
  assert.equal(inbound.mxAuthenticated(injected, from), false, "zweiter (vom Absender eingefügter) Header zählt nicht");

  const dkimOther = await simpleParser(rawMail({ extraHeaders: ["Authentication-Results: mx.example; dkim=fail header.d=musterbau.example; dkim=pass header.d=evil.test; dmarc=fail"] }));
  assert.equal(inbound.mxAuthenticated(dkimOther, from), false, "dkim=pass gehört zu evil.test, nicht zur Absenderdomain");

  const dkimSuffix = await simpleParser(rawMail({ extraHeaders: ["Authentication-Results: mx.example; dkim=pass header.d=musterbau.example.evil.test; dmarc=none"] }));
  assert.equal(inbound.mxAuthenticated(dkimSuffix, from), false, "musterbau.example.evil.test ist nicht musterbau.example");

  const dmarcOther = await simpleParser(rawMail({ extraHeaders: ["Authentication-Results: mx.example; dmarc=pass header.from=evil.test"] }));
  assert.equal(inbound.mxAuthenticated(dmarcOther, from), false, "dmarc=pass für eine andere From-Domain");

  // Der oberste Header des eigenen MTA bestätigt weiterhin, auch wenn darunter Altlasten stehen.
  const topPass = await simpleParser(rawMail({ extraHeaders: [
    "Authentication-Results: mx.example; dkim=pass (2048-bit key) header.d=musterbau.example header.s=sel; dmarc=none",
    "Authentication-Results: x; dmarc=fail",
  ] }));
  assert.equal(inbound.mxAuthenticated(topPass, from), true);

  // Zentraler Eingang (settings reicht nur den obersten Header als Zeichenkette weiter).
  const central = (value) => ({ headers: new Map([["authentication-results", value]]) });
  assert.equal(inbound.mxAuthenticated(central("mx.example; dkim=pass header.d=evil.test; dmarc=fail"), from), false);
  assert.equal(inbound.mxAuthenticated(central("mx.example; dkim=pass header.d=musterbau.example; dmarc=none"), from), true);
});

test("Antwort auf ein gelöstes Ticket öffnet es wieder", async () => {
  const t0 = (await call("GET", "/api/tickets?q=Monitor flackert")).data.tickets[0];
  await call("PATCH", `/api/tickets/${t0.id}`, { body: { status: "geloest" } });
  // Nur ein authentifizierter Absender darf den Status ändern (Opus-Review portal-rechte).
  const result = await deliver({ subject: `[T-${t0.number}] Monitor flackert`, messageId: "<m5@x.example>", body: "Leider doch nicht gelöst.", extraHeaders: ["Authentication-Results: mx.example; dmarc=pass header.from=musterbau.example"] });
  assert.equal(result.action, "kommentar");
  const t = (await call("GET", `/api/tickets/${t0.id}`)).data;
  assert.equal(t.status, "offen");
  assert.equal(t.resolvedAt, null);
  assert.ok(t.events.some((e) => e.kind === "status" && e.payload.grund === "Antwort per E-Mail"));
});

test("Unbekannte Ticketnummer im Betreff: neues Ticket statt stillem Verlust", async () => {
  const result = await deliver({ subject: "[T-999999] Alte Sache", messageId: "<m6@x.example>" });
  assert.equal(result.action, "ticket");
  const t = (await call("GET", `/api/tickets/${result.ticketId}`)).data;
  assert.equal(t.title, "[T-999999] Alte Sache");
});

test("Auto-Antwort wird nicht zum Ticket, aber als erledigt vermerkt", async () => {
  const before = (await call("GET", "/api/tickets")).data.total;
  const result = await deliver({ subject: "Automatische Antwort: Monitor flackert", messageId: "<m7@x.example>", extraHeaders: ["Auto-Submitted: auto-replied"] });
  assert.equal(result.action, "auto_antwort");
  assert.equal((await call("GET", "/api/tickets")).data.total, before);
  // Vermerkt heißt: beim nächsten Durchlauf gilt sie als Dublette und wird nicht erneut geprüft.
  const again = await deliver({ subject: "Automatische Antwort: Monitor flackert", messageId: "<m7@x.example>", extraHeaders: ["Auto-Submitted: auto-replied"] });
  assert.equal(again.action, "dublette");
});

test("Eigene Absenderadresse wird ignoriert (Schleifenschutz)", async () => {
  const before = (await call("GET", "/api/tickets")).data.total;
  const result = await deliver({ from: "service@example", messageId: "<m8@x.example>", subject: "Eigene Kopie" });
  assert.equal(result.action, "schleife");
  assert.equal((await call("GET", "/api/tickets")).data.total, before);
});

test("Anhänge aus der Mail werden übernommen, nicht erlaubte fallen weg", async () => {
  const result = await deliver({
    messageId: "<m9@x.example>",
    subject: "Bericht mit Anhang",
    parts: [
      { mime: "text/plain; charset=utf-8", content: "Anbei das Protokoll." },
      { mime: "application/pdf", filename: "protokoll.pdf", content: Buffer.from("%PDF-1.4\nDemo\n") },
      { mime: "application/octet-stream", filename: "trojaner.exe", content: Buffer.from("MZ") },
    ],
  });
  assert.equal(result.action, "ticket");
  assert.equal(result.attachments, 1);
  const t = (await call("GET", `/api/tickets/${result.ticketId}`)).data;
  assert.equal(t.attachments.length, 1);
  assert.equal(t.attachments[0].filename, "protokoll.pdf");
  assert.equal(t.attachments[0].uploadedBy, null);
  const file = path.join(DATA_DIR, "attachments", String(result.ticketId));
  assert.equal(fs.readdirSync(file).length, 1);
  const res = await fetch(`${base}${t.attachments[0].url}`, { headers: ADMIN });
  assert.equal(res.status, 200);
  assert.match(Buffer.from(await res.arrayBuffer()).toString(), /%PDF/);
});

// Nutzerentscheidung 2026-09-24: Inhaltsprüfung (Magic Bytes) auch am Mail-Eingang -- anders als
// ein nicht erlaubter Dateityp (oben, fällt schon bei Endung/MIME still weg) darf ein Anhang mit
// falschem Inhalt die Mail nicht verwerfen; er fällt weg UND hinterlässt einen Hinweis im
// Ticketverlauf, statt spurlos zu verschwinden.
test("Mail-Anhang mit Inhalt, der nicht zur Endung passt: fällt weg und hinterlässt einen Hinweis im Verlauf", async () => {
  const result = await deliver({
    messageId: "<m10@x.example>",
    subject: "Bericht mit getarntem Anhang",
    parts: [
      { mime: "text/plain; charset=utf-8", content: "Anbei das Protokoll." },
      { mime: "application/pdf", filename: "getarnt.pdf", content: Buffer.from("Das ist gar kein PDF") },
      { mime: "application/pdf", filename: "protokoll.pdf", content: Buffer.from("%PDF-1.4\nDemo\n") },
    ],
  });
  assert.equal(result.action, "ticket");
  // Nur der echte Anhang zählt -- der getarnte fällt aus derselben Zählung heraus wie ein nicht
  // erlaubter Dateityp.
  assert.equal(result.attachments, 1);
  const t = (await call("GET", `/api/tickets/${result.ticketId}`)).data;
  assert.equal(t.attachments.length, 1);
  assert.equal(t.attachments[0].filename, "protokoll.pdf");
  const note = t.events.find((e) => e.kind === "mail_attachment_rejected");
  assert.ok(note, "Verlauf enthält einen Hinweis zum abgelehnten Anhang");
  assert.equal(note.payload.filename, "getarnt.pdf");
});

test("Mail ohne Message-ID bekommt eine stabile Ersatz-ID (keine Dubletten)", async () => {
  const raw = rawMail({ messageId: "", subject: "Ohne Kennung" }).replace("Message-ID: \r\n", "");
  const a = await app.processInboundMail(await simpleParser(raw));
  const b = await app.processInboundMail(await simpleParser(raw));
  assert.equal(a.action, "ticket");
  assert.equal(b.action, "dublette");
  assert.equal(a.messageId, b.messageId);
});

test("Konfiguration: ohne Host aus, Status nennt nie das Passwort", () => {
  assert.equal(inbound.imapConfigured(), false);
  assert.deepEqual(inbound.imapStatus(), { configured: false });
  process.env.TICKETS_IMAP_HOST = "imap.example";
  process.env.TICKETS_IMAP_USER = "service@example";
  process.env.TICKETS_IMAP_PASS = "streng-geheim";
  try {
    const status = inbound.imapStatus();
    assert.equal(status.configured, true);
    assert.equal(status.port, 993);
    assert.equal(status.secure, true);
    assert.equal(status.folder, "INBOX");
    assert.equal(status.passwordSet, true);
    assert.ok(!JSON.stringify(status).includes("streng-geheim"));
  } finally {
    delete process.env.TICKETS_IMAP_HOST;
    delete process.env.TICKETS_IMAP_USER;
    delete process.env.TICKETS_IMAP_PASS;
  }
});

test("Abruf mit gemocktem IMAP-Client: nur Ungelesenes, danach \\Seen, nie gelöscht", async () => {
  process.env.TICKETS_IMAP_HOST = "imap.example";
  process.env.TICKETS_IMAP_USER = "service@example";
  process.env.TICKETS_IMAP_PASS = "geheim";
  const flagged = [];
  let loggedOut = false;
  let fetchQuery = null;
  let deleted = 0;
  const sources = [
    Buffer.from(rawMail({ messageId: "<poll1@x.example>", subject: "Erste Mail aus dem Postfach" })),
    Buffer.from(rawMail({ messageId: "<poll2@x.example>", subject: "Zweite Mail", extraHeaders: ["Precedence: bulk"] })),
  ];
  class FakeImapFlow {
    constructor(opts) { this.opts = opts; }
    async connect() { this.connected = true; }
    async getMailboxLock(folder) { this.folder = folder; return { release: () => {} }; }
    fetch(query, opts) {
      fetchQuery = query;
      return (async function* () {
        for (let i = 0; i < sources.length; i++) yield { uid: i + 1, size: sources[i].length, source: sources[i] };
      })();
    }
    async messageFlagsAdd(range, flags) { flagged.push({ range, flags }); }
    async messageDelete() { deleted += 1; }
    async logout() { loggedOut = true; }
  }
  try {
    const before = (await call("GET", "/api/tickets")).data.total;
    const summary = await inbound.pollOnce(app.mailHooks, { imapflow: { ImapFlow: FakeImapFlow }, mailparser: { simpleParser } });
    assert.deepEqual(fetchQuery, { seen: false });
    assert.equal(summary.processed, 2);
    assert.deepEqual(summary.results.map((r) => r.action), ["ticket", "auto_antwort"]);
    assert.equal(flagged.length, 2);
    assert.deepEqual(flagged[0].flags, ["\\Seen"]);
    assert.equal(deleted, 0);
    assert.equal(loggedOut, true);
    assert.equal((await call("GET", "/api/tickets")).data.total, before + 1);
  } finally {
    delete process.env.TICKETS_IMAP_HOST;
    delete process.env.TICKETS_IMAP_USER;
    delete process.env.TICKETS_IMAP_PASS;
  }
});

test("startPolling bleibt ohne Konfiguration aus", () => {
  assert.equal(inbound.startPolling(app.mailHooks), null);
});
