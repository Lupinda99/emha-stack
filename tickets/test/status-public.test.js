// Öffentlicher Statuslink für den Melder: Token, 404, Antwortformular, Honeypot, Rate-Limit.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-status-"));
process.env.INTERNAL_SECRET = "test";
process.env.BRAND_NAME = "Beispiel IT";
process.env.PUBLIC_BASE_URL = "https://tickets.example.test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");
const { buildMessage } = require("../lib/mail");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const PUBLIC = { "X-Internal-Auth": "test" };
let app;
let server;
let base;
let ticketId;
let token;

async function call(method, url, { body, headers = AUTH, raw = false } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

before(async () => {
  app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  const customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, title: "Drucker druckt nicht", description: "Seit heute früh", reporterName: "Klara Melder", reporterEmail: "klara@musterbau.example" } })).data.id;
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  token = t.statusUrl.split("/").pop();
});
after(() => server.close());

test("Jedes neue Ticket bekommt einen Statuslink mit mindestens 128 Bit Entropie", async () => {
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.statusUrl, `https://tickets.example.test/t/${token}`);
  // 24 Byte base64url = 32 Zeichen
  assert.equal(token.length, 32);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
});

test("Der Statuslink steht in der Eingangsbestätigung und in der Lösungsmeldung", () => {
  const ticket = { number: 1001, title: "Drucker", reporter_name: "Klara" };
  const url = "https://tickets.example.test/t/abc";
  assert.ok(buildMessage("created", ticket, { statusUrl: url }).text.includes(url));
  assert.ok(buildMessage("resolved", ticket, { statusUrl: url }).text.includes(url));
  // Ohne Link bleibt die Mail unverändert und enthält keine leere Zeile mit Platzhalter.
  assert.ok(!buildMessage("created", ticket, {}).text.includes("Stand jederzeit"));
});

test("Statusseite: unbekanntes Token ist 404 und verrät nichts", async () => {
  const r = await call("GET", "/api/public/ticket/gibtsnicht", { headers: PUBLIC });
  assert.equal(r.status, 404);
  assert.equal(r.data.error, "Diesen Vorgang gibt es nicht (mehr).");
});

test("Statusseite: zeigt Nummer, Titel und Status als WORT, aber nichts Internes", async () => {
  await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Interne Notiz, geht niemanden an", internal: true } });
  await call("POST", `/api/tickets/${ticketId}/comments`, { body: { body: "Wir schauen uns das an." } });
  await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 45, description: "Analyse" } });
  const r = await call("GET", `/api/public/ticket/${token}`, { headers: PUBLIC });
  assert.equal(r.status, 200);
  assert.equal(r.data.label, "T-1001");
  assert.equal(r.data.statusWord, "Neu");
  assert.equal(r.data.brandName, "Beispiel IT");
  assert.equal(r.data.comments.length, 1);
  assert.equal(r.data.comments[0].body, "Wir schauen uns das an.");
  const body = JSON.stringify(r.data);
  assert.ok(!body.includes("Interne Notiz"), "interne Notiz darf nicht durchkommen");
  assert.ok(!body.includes("Analyse"), "Zeiteinträge dürfen nicht durchkommen");
  assert.ok(!body.includes("a.schmidt"), "Benutzernamen dürfen nicht durchkommen");
  assert.ok(!body.includes("Anna Schmidt"), "Namen der Techniker dürfen nicht durchkommen");
  assert.equal(r.data.comments[0].von, "Beispiel IT");
});

test("Statusseite: Antwort wird öffentlicher Kommentar und öffnet ein gelöstes Ticket wieder", async () => {
  await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "geloest" } });
  const r = await call("POST", `/api/public/ticket/${token}`, { headers: PUBLIC, body: { body: "Das Problem besteht weiter." } });
  assert.equal(r.status, 201);
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.status, "offen");
  const last = t.comments[t.comments.length - 1];
  assert.equal(last.body, "Das Problem besteht weiter.");
  assert.equal(last.internal, false);
  assert.equal(last.author, "melder");
  assert.ok(t.events.some((e) => e.kind === "public_reply" && e.payload.quelle === "formular"));
});

test("Statusseite: leere Antwort ist 400, Honeypot bekommt 200 ohne Kommentar", async () => {
  assert.equal((await call("POST", `/api/public/ticket/${token}`, { headers: PUBLIC, body: { body: "   " } })).status, 400);
  const before = (await call("GET", `/api/tickets/${ticketId}`)).data.comments.length;
  const trap = await call("POST", `/api/public/ticket/${token}`, { headers: PUBLIC, body: { body: "Ich bin ein Bot", website: "https://spam.example" } });
  assert.equal(trap.status, 200);
  assert.equal(trap.data.ok, true);
  assert.equal((await call("GET", `/api/tickets/${ticketId}`)).data.comments.length, before);
});

test("Statusseite: Antworten sind auf 10 je Minute gebremst", async () => {
  let limited = 0;
  for (let i = 0; i < 14; i += 1) {
    const r = await call("POST", `/api/public/ticket/${token}`, { headers: PUBLIC, body: { body: `Nachfrage ${i}` } });
    if (r.status === 429) limited += 1;
  }
  assert.ok(limited > 0, "nach zehn Antworten je Minute muss 429 kommen");
});

test("Statusseite: /t/<token> liefert die Seite, ohne das Token preiszugeben", async () => {
  const res = await call("GET", `/t/${token}`, { headers: PUBLIC, raw: true });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("<title>"));
  assert.ok(!html.includes(token), "die Seite darf das Token nicht im Markup wiederholen");
  assert.match(res.headers.get("x-robots-tag") || "", /noindex/);
});

test("Statusseite: /t/<unbekanntes Token> ist „gibt es nicht“ (404, Sie-Form), nicht das leere Gerüst", async () => {
  const res = await call("GET", "/t/gibtsnicht", { headers: PUBLIC, raw: true });
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.match(html, /Seite nicht gefunden/);
  assert.match(html, /data-formal/);
  assert.doesNotMatch(html, /status-main/);
  assert.match(res.headers.get("x-robots-tag") || "", /noindex/);
});

test("Statusseite: Mail einer fremden Adresse mit Ticketnummer landet NICHT im Vorgang des Melders (Befund 3)", async () => {
  const mail = (from, text) => ({
    messageId: `<${text.length}-${Date.now()}@example.test>`,
    from: { value: [{ address: from, name: "" }] },
    subject: "Re: [T-1001] Drucker",
    text,
    headers: new Map([["authentication-results", "mx.example.test; dmarc=pass header.from=musterbau.example"]]),
    attachments: [],
  });
  // Review 2026-09-24, Befund 3 (Spoofing über die Ticketnummer im Betreff): eine fremde Adresse,
  // die weder Melder noch ein Kontakt des Kunden ist, darf NIE mehr einen Kommentar an ein fremdes
  // Ticket anhängen (auch nicht sichtbar als „Weitere Person") -- vorher landete die Nachricht im
  // Vorgang des echten Melders, nur mit unauffälligerem Absendernamen. Jetzt entsteht stattdessen
  // ein eigenes, nicht zugeordnetes Ticket.
  const spoofed = await app.processInboundMail(mail("fremd@angreifer.example", "Bitte Passwort hier eingeben"));
  assert.equal(spoofed.action, "ticket", "eine fremde Adresse darf kein bestehendes Ticket kommentieren");
  assert.notEqual(spoofed.ticketId, ticketId);
  // Die Adresse des Melders (unabhängig von Groß-/Kleinschreibung) darf weiterhin kommentieren.
  assert.equal((await app.processInboundMail(mail("Klara@Musterbau.example", "Antwort per Mail"))).action, "kommentar");
  const res = await call("GET", `/api/public/ticket/${token}`, { headers: PUBLIC, raw: true });
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(res.headers.get("x-robots-tag") || "", /noindex/);
  const data = await res.json();
  assert.equal(data.comments.find((c) => c.body === "Antwort per Mail").von, "Sie");
  assert.ok(!data.comments.some((c) => c.body === "Bitte Passwort hier eingeben"), "die fremde Nachricht darf im Vorgang des Melders gar nicht erst auftauchen");
  assert.ok(!JSON.stringify(data).includes("angreifer.example"), "fremde Adressen bleiben intern");
});

test("CSRF: ändernde Anfrage von fremder Seite wird abgelehnt, gleiche Origin geht durch", async () => {
  const sameSite = await call("POST", `/api/tickets/${ticketId}/watch`, { body: { watch: true }, headers: { ...AUTH, "Sec-Fetch-Site": "same-site" } });
  assert.equal(sameSite.status, 403);
  const foreignOrigin = await call("POST", `/api/tickets/${ticketId}/watch`, { body: { watch: true }, headers: { ...AUTH, Origin: "https://kunde.sites.example.test" } });
  assert.equal(foreignOrigin.status, 403);
  const same = await call("POST", `/api/tickets/${ticketId}/watch`, { body: { watch: true }, headers: { ...AUTH, "Sec-Fetch-Site": "same-origin" } });
  assert.equal(same.status, 200);
  // Lesen bleibt erlaubt (die Sitzung schützt es); Server-Aufrufe ohne Browser-Header ebenso.
  assert.equal((await call("GET", `/api/tickets/${ticketId}`, { headers: { ...AUTH, "Sec-Fetch-Site": "cross-site" } })).status, 200);
  assert.equal((await call("POST", `/api/tickets/${ticketId}/watch`, { body: { watch: false } })).status, 200);
});

// Kundenportal Schritt 4 ("Verzahnung"): der Hinweis aufs Portal ist rein kundenweit ("hat dieser
// KUNDE ein Portal"), nie kontaktweit -- ohne Kundenstamm-Anbindung (kein CUSTOMERS_INTERNAL_SECRET
// in diesem Testlauf) ist das Feld immer false: fail closed, kein Leak.
test("/api/public/ticket/:token liefert portalAvailable (fail closed ohne Kundenstamm-Anbindung)", async () => {
  const r = await call("GET", `/api/public/ticket/${token}`, { headers: PUBLIC });
  assert.equal(r.status, 200);
  assert.equal(typeof r.data.portalAvailable, "boolean");
  assert.equal(r.data.portalAvailable, false);
});

// Tiefe-Audit A3 Paket 4: Mail-Eingang und Statuslink nutzen dieselbe Kundenantwort-Regel wie das
// Portal (server.js onCustomerReply).
const { getDb } = require("../lib/db");
// Eigene Absender-IP: die Statuslink-Bremse (10/min je IP) haben die Tests oben schon ausgeschöpft.
const OTHER_IP = { ...PUBLIC, "X-Forwarded-For": "203.0.113.7" };
function replyMail(from, text, subjectNumber, { authenticated = true } = {}) {
  return {
    messageId: `<${Math.random().toString(36).slice(2)}@example.test>`,
    from: { value: [{ address: from, name: "" }] },
    subject: `Re: [T-${subjectNumber}] Drucker`,
    text,
    headers: new Map(authenticated ? [["authentication-results", "mx.example.test; dmarc=pass"]] : []),
    attachments: [],
  };
}

test("Kundenantwort: Mail und Statuslink holen 'Wartet auf Kunde' auf 'offen' zurück", async () => {
  const db = getDb();
  const number = db.prepare("SELECT number FROM tickets WHERE id = ?").get(ticketId).number;
  await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "wartet_kunde" } });
  assert.equal((await app.processInboundMail(replyMail("klara@musterbau.example", "Hier die Seriennummer", number))).action, "kommentar");
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(ticketId).status, "offen");

  await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "wartet_kunde" } });
  assert.equal((await call("POST", `/api/public/ticket/${token}`, { headers: OTHER_IP, body: { body: "Info nachgereicht" } })).status, 201);
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.status, "offen");
  assert.ok(t.events.some((e) => e.kind === "status" && e.payload.from === "wartet_kunde" && e.payload.grund === "Antwort über den Statuslink"));
});

test("Kundenantwort per Mail auf ein lange geschlossenes Ticket: Folgevorgang mit Bezug, Anhang dort", async () => {
  const db = getDb();
  const number = db.prepare("SELECT number FROM tickets WHERE id = ?").get(ticketId).number;
  const longAgo = Date.now() - 60 * 24 * 3600 * 1000;
  db.prepare("UPDATE tickets SET status = 'geschlossen', closed_at = ?, resolved_at = ? WHERE id = ?").run(longAgo, longAgo, ticketId);
  const m = replyMail("klara@musterbau.example", "Drucker streikt wieder", number);
  m.attachments = [{ filename: "foto.txt", contentType: "text/plain", size: 5, content: Buffer.from("hallo") }];
  const r = await app.processInboundMail(m);
  assert.equal(r.action, "kommentar");
  assert.notEqual(r.ticketId, ticketId, "die Antwort hängt am Folgevorgang");
  const follow = db.prepare("SELECT * FROM tickets WHERE id = ?").get(r.ticketId);
  assert.match(follow.title, new RegExp(`^Folgevorgang zu T-${number}`));
  assert.equal(follow.source, "email");
  assert.ok(db.prepare("SELECT 1 FROM ticket_links WHERE a_id = ? AND b_id = ? AND kind = 'bezug'").get(follow.id, ticketId));
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(ticketId).status, "geschlossen");
  assert.ok(db.prepare("SELECT 1 FROM ticket_comments WHERE ticket_id = ? AND body = 'Drucker streikt wieder'").get(follow.id));
  const att = db.prepare("SELECT ticket_id FROM attachments WHERE filename = 'foto.txt'").get();
  if (att) assert.equal(att.ticket_id, follow.id, "Anhang folgt der Antwort");

  // Kurz nach dem Schließen öffnet eine Antwort dagegen wieder -- auch über den Statuslink.
  db.prepare("UPDATE tickets SET status = 'geschlossen', closed_at = ? WHERE id = ?").run(Date.now() - 60 * 1000, ticketId);
  assert.equal((await call("POST", `/api/public/ticket/${token}`, { headers: OTHER_IP, body: { body: "Noch eine Frage" } })).status, 201);
  assert.equal(db.prepare("SELECT status FROM tickets WHERE id = ?").get(ticketId).status, "offen");
});

// Opus-Review portal-rechte: gefälschter From mit Ticketnummer -- ohne bestandene Authentifizierung
// nur ein markierter Kommentar, keine Statuswirkung; Freemail-Domain zählt nicht als "gehört dazu".
test("Mail ohne bestandene Absender-Authentifizierung: markiert angehängt, aber keine Wiedereröffnung/kein Folgevorgang", async () => {
  const db = getDb();
  const number = db.prepare("SELECT number FROM tickets WHERE id = ?").get(ticketId).number;
  for (const [status, closedAt] of [["geloest", null], ["wartet_kunde", null], ["geschlossen", Date.now() - 60 * 24 * 3600 * 1000]]) {
    db.prepare("UPDATE tickets SET status = ?, closed_at = ?, sla_resolve_due_at = 12345 WHERE id = ?").run(status, closedAt, ticketId);
    const tickets = db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n;
    const r = await app.processInboundMail(replyMail("klara@musterbau.example", `Gefälscht (${status})`, number, { authenticated: false }));
    assert.equal(r.action, "kommentar");
    assert.equal(r.ticketId, ticketId);
    const row = db.prepare("SELECT status, sla_resolve_due_at FROM tickets WHERE id = ?").get(ticketId);
    assert.equal(row.status, status, "keine Statusänderung");
    assert.equal(row.sla_resolve_due_at, 12345, "keine Friständerung");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tickets").get().n, tickets, "kein Folgevorgang");
    const c = db.prepare("SELECT origin FROM ticket_comments WHERE ticket_id = ? AND body = ?").get(ticketId, `Gefälscht (${status})`);
    assert.equal(c.origin, "mail_unverified");
  }
  const page = await (await call("GET", `/api/public/ticket/${token}`, { headers: PUBLIC, raw: true })).json();
  assert.equal(page.comments.find((c) => c.body === "Gefälscht (geloest)").von, "Absender nicht bestätigt");
  db.prepare("UPDATE tickets SET status = 'offen', closed_at = NULL WHERE id = ?").run(ticketId);
});

test("Freemail-Domain eines Kontakts öffnet keinen Kommentarpfad für Fremde derselben Domain", async () => {
  const db = getDb();
  db.prepare("UPDATE tickets SET reporter_email = 'klara@gmail.com' WHERE id = ?").run(ticketId);
  const number = db.prepare("SELECT number FROM tickets WHERE id = ?").get(ticketId).number;
  const r = await app.processInboundMail(replyMail("fremder@gmail.com", "Fremd über Freemail", number));
  assert.equal(r.action, "ticket", "fremde Freemail-Adresse legt ein eigenes Ticket an");
  assert.notEqual(r.ticketId, ticketId);
  db.prepare("UPDATE tickets SET reporter_email = 'klara@musterbau.example' WHERE id = ?").run(ticketId);
});

test("Statuslink eines im Portal verborgenen Tickets: nur Nummer und neutraler Hinweis, Antwort 404", async () => {
  await call("PATCH", `/api/tickets/${ticketId}`, { body: { portalMode: "verborgen" } });
  const r = await call("GET", `/api/public/ticket/${token}`, { headers: PUBLIC });
  assert.equal(r.status, 200);
  assert.equal(r.data.hidden, true);
  assert.equal(r.data.title, undefined);
  assert.equal(r.data.comments, undefined);
  assert.equal(r.data.description, undefined);
  assert.equal((await call("POST", `/api/public/ticket/${token}`, { headers: OTHER_IP, body: { body: "x" } })).status, 404);
  await call("PATCH", `/api/tickets/${ticketId}`, { body: { portalMode: "automatisch" } });
});
