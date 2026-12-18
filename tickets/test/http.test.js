const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const { createApp } = require("../server");

let server;
let base;
const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins|tool-tickets" };
const USER2 = { ...AUTH, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-tickets" };

async function call(method, url, { body, headers = AUTH, raw = false } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("403 ohne Internal-Auth, healthz ohne", async () => {
  const r = await call("GET", "/api/customers", { headers: {} });
  assert.equal(r.status, 403);
  const h = await fetch(base + "/healthz");
  assert.equal(h.status, 200);
});

test("/api/me trägt den Nutzer in users_seen ein", async () => {
  const me = await call("GET", "/api/me");
  assert.equal(me.data.username, "a.schmidt");
  assert.equal(me.data.isAdmin, true);
  await call("GET", "/api/me", { headers: USER2 });
  const users = await call("GET", "/api/users");
  assert.deepEqual(users.data.users.map((u) => u.username).sort(), ["a.schmidt", "b.keller"]);
});

let customerId;
let contractId;
let ticketId;

test("Kunde: 400 bei ungültiger Eingabe, 201 anlegen, 409 doppelt", async () => {
  assert.equal((await call("POST", "/api/customers", { body: {} })).status, 400);
  const r = await call("POST", "/api/customers", { body: { name: "Musterbau GmbH", contactEmail: "it@musterbau.example" } });
  assert.equal(r.status, 201);
  customerId = r.data.id;
  assert.equal((await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).status, 409);
});

test("Vertrag anlegen und Kontingent lesen", async () => {
  const bad = await call("POST", "/api/contracts", { body: { customerId, name: "V", kind: "stundenpaket", period: "monat", periodStart: "2026-01-01" } });
  assert.equal(bad.status, 400);
  const r = await call("POST", "/api/contracts", { body: { customerId, name: "Wartung 10 h", kind: "stundenpaket", hoursIncluded: 10, period: "monat", periodStart: "2026-01-01", slaResponseHours: { hoch: 2 } } });
  assert.equal(r.status, 201);
  contractId = r.data.id;
  const c = await call("GET", `/api/contracts/${contractId}`);
  assert.equal(c.data.usage.includedMinutes, 600);
  assert.equal(c.data.usage.minutesUsed, 0);
  assert.equal(c.data.usage.percent, 0);
});

test("Ticket-Lebenszyklus: anlegen (T-1001), Vertrag-SLA, Zuweisung, Status, Verlauf", async () => {
  const r = await call("POST", "/api/tickets", { body: { customerId, title: "Drucker druckt nicht", priority: "hoch", category: "Störung" } });
  assert.equal(r.status, 201);
  assert.equal(r.data.number, 1001);
  assert.equal(r.data.label, "T-1001");
  ticketId = r.data.id;
  let t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.status, "neu");
  assert.equal(t.contractId, contractId);
  // Vertrag: hoch = 2 h Reaktion, Lösung Standard 24 h
  assert.equal(t.slaResponseDueAt - t.createdAt, 2 * 3600 * 1000);
  assert.equal(t.slaResolveDueAt - t.createdAt, 24 * 3600 * 1000);
  assert.equal(t.sla.worst, "ok");

  // Zuweisung auf "neu" setzt automatisch "offen".
  const p = await call("PATCH", `/api/tickets/${ticketId}`, { body: { assignee: "b.keller" } });
  assert.equal(p.status, 200);
  assert.equal(p.data.assignee, "b.keller");
  assert.equal(p.data.status, "offen");

  // Priorität ändern → Fristen neu.
  const p2 = await call("PATCH", `/api/tickets/${ticketId}`, { body: { priority: "kritisch" } });
  assert.equal(p2.data.slaResponseDueAt - p2.data.createdAt, 1 * 3600 * 1000);

  assert.equal((await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "unbekannt" } })).status, 400);
  const solved = await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "geloest" } });
  assert.ok(solved.data.resolvedAt > 0);
  assert.equal(solved.data.sla.resolve.state, "erfuellt");
  const closed = await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "geschlossen" } });
  assert.ok(closed.data.closedAt > 0);
  const reopened = await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "offen" } });
  assert.equal(reopened.data.resolvedAt, null);
  assert.equal(reopened.data.closedAt, null);

  t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  const kinds = t.events.map((e) => e.kind);
  assert.deepEqual(kinds, ["created", "assignee", "status", "priority", "status", "status", "status"]);
  assert.equal(t.events[1].actorName, "Anna Schmidt");
});

test("first_response_at: interne Notiz zählt nicht, erste öffentliche Antwort schon", async () => {
  const r = await call("POST", "/api/tickets", { body: { customerId, title: "VPN einrichten" } });
  const id = r.data.id;
  assert.equal((await call("POST", `/api/tickets/${id}/comments`, { body: { body: "" } })).status, 400);
  const c1 = await call("POST", `/api/tickets/${id}/comments`, { body: { body: "interne Notiz", internal: true } });
  assert.equal(c1.status, 201);
  assert.equal(c1.data.firstResponseAt, null);
  const c2 = await call("POST", `/api/tickets/${id}/comments`, { body: { body: "Wir kümmern uns.", internal: false } });
  assert.ok(c2.data.firstResponseAt > 0);
  const c3 = await call("POST", `/api/tickets/${id}/comments`, { body: { body: "Nachtrag" } });
  assert.equal(c3.data.firstResponseAt, c2.data.firstResponseAt);
  const t = (await call("GET", `/api/tickets/${id}`)).data;
  assert.equal(t.comments.length, 3);
  assert.equal(t.comments[0].internal, true);
  assert.equal(t.sla.response.state, "erfuellt");
});

test("Ticketliste: Filter, Suche nach Nummer, Paginierung", async () => {
  const all = await call("GET", "/api/tickets");
  assert.equal(all.data.total, 2);
  assert.equal(all.data.pageSize, 50);
  const byNo = await call("GET", "/api/tickets?q=T-1001");
  assert.equal(byNo.data.total, 1);
  assert.equal(byNo.data.tickets[0].number, 1001);
  const byText = await call("GET", "/api/tickets?q=VPN");
  assert.equal(byText.data.total, 1);
  const byAssignee = await call("GET", "/api/tickets?assignee=b.keller");
  assert.equal(byAssignee.data.total, 1);
  const open = await call("GET", "/api/tickets?open=1&priority=kritisch");
  assert.equal(open.data.total, 1);
  const page2 = await call("GET", "/api/tickets?page=2");
  assert.equal(page2.data.tickets.length, 0);
  assert.equal(page2.data.pages, 1);
});

test("Zeiteintrag, Kontingentverbrauch, Leistungsnachweis-Summen und CSV-Kopfzeile", async () => {
  const today = new Date().toISOString().slice(0, 10);
  assert.equal((await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 0 } })).status, 400);
  // Ohne Beschreibung keine Tätigkeit — sie ist der Text im Leistungsnachweis.
  assert.equal((await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 15 } })).status, 400);
  const e1 = await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 90, billable: true, description: "Fernwartung", workedOn: today } });
  assert.equal(e1.status, 201);
  const e2 = await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 30, billable: false, description: "Kulanz", workedOn: today } });
  assert.equal(e2.status, 201);
  // Nur der Ersteller (oder Admin) darf ändern/löschen.
  const forbidden = await call("DELETE", `/api/time-entries/${e2.data.id}`, { headers: USER2 });
  assert.equal(forbidden.status, 403);

  const c = await call("GET", `/api/contracts/${contractId}`);
  assert.equal(c.data.usage.minutesUsed, 90);
  assert.equal(c.data.usage.percent, 15);

  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.totalMinutes, 120);
  assert.equal(t.billableMinutes, 90);

  assert.equal((await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=x&to=y`)).status, 400);
  const rep = await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${today}&to=${today}`);
  assert.equal(rep.status, 200);
  assert.equal(rep.data.totals.minutes, 120);
  assert.equal(rep.data.totals.billableMinutes, 90);
  assert.equal(rep.data.totals.nonBillableMinutes, 30);
  assert.equal(rep.data.tickets.length, 1);
  assert.equal(rep.data.tickets[0].number, 1001);
  assert.equal(rep.data.contracts[0].billableMinutesInRange, 90);
  assert.equal(rep.data.contracts[0].currentPeriod.percent, 15);

  const csvRes = await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${today}&to=${today}&format=csv`, { raw: true });
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.headers.get("content-type"), /text\/csv/);
  assert.match(csvRes.headers.get("content-disposition"), /attachment/);
  // fetch().text() entfernt ein BOM stillschweigend — deshalb die rohen Bytes prüfen.
  const bytes = Buffer.from(await csvRes.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const text = bytes.toString("utf8");
  assert.equal(text.charCodeAt(0), 0xfeff);
  const lines = text.slice(1).split("\r\n");
  // Vorletzte Spalte „Kilometer" (leer ohne Reisezeit), letzte „Typ".
  assert.equal(lines[0], "Zeitart;Zeitart-Bezeichnung;Ticket;Titel;Datum;Mitarbeiter;Betrifft;Ort;Beschreibung;Minuten erfasst;Minuten abgerechnet;Abrechnung;Kilometer;Typ");
  // Ohne Angabe gilt die Vorgabe AZ0, billable:false wird zu AZOB („ohne Berechnung"). "Typ" am
  // Ende kennzeichnet Tätigkeits- gegenüber Materialzeilen (typ=material, siehe materials.test.js).
  assert.equal(lines[1], `AZ0;AZ0 – normale Arbeiten;T-1001;Drucker druckt nicht;${today};Anna Schmidt;;Fernwartung;Fernwartung;90;90;abrechenbar;;taetigkeit`);
  assert.ok(lines.some((l) => l.startsWith("AZOB;") && l.endsWith(";30;;ohne Berechnung;;taetigkeit")), lines.join("\n"));
  assert.ok(lines.includes("Summe;;;;;;;;;120;90;;;taetigkeit"), lines.join("\n"));
});

test("Dashboard zählt Status, SLA-Verletzungen, meine Tickets", async () => {
  const d = await call("GET", "/api/dashboard", { headers: USER2 });
  assert.equal(d.status, 200);
  assert.equal(d.data.byStatus.offen, 1);
  assert.equal(d.data.byStatus.neu, 1);
  assert.equal(d.data.openTotal, 2);
  assert.equal(d.data.mine.length, 1);
  assert.equal(d.data.mine[0].number, 1001);
  assert.equal(d.data.slaViolated.length, 0);
});

test("Öffentliches Formular: unbekannt 404, deaktiviert 404, Honeypot 200 ohne Ticket, Anlage mit Nummer, Rate-Limit 429", async () => {
  const NOAUTH = { "X-Internal-Auth": "test" };
  assert.equal((await call("GET", "/api/public/form/gibtsnicht", { headers: NOAUTH })).status, 404);

  const enabled = await call("POST", `/api/customers/${customerId}/form-token`, { body: { action: "enable" } });
  assert.equal(enabled.status, 200);
  const token = enabled.data.formToken;
  assert.ok(token && token.length >= 22);
  assert.match(enabled.data.formUrl, new RegExp(`/f/${token}$`));

  const info = await call("GET", `/api/public/form/${token}`, { headers: NOAUTH });
  assert.equal(info.status, 200);
  assert.equal(info.data.customerName, "Musterbau GmbH");
  const page = await call("GET", `/f/${token}`, { headers: NOAUTH, raw: true });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  // Ohne gültiges Token „gibt es nicht“ (Sie-Form), nicht das leere Formular-Gerüst.
  const unknownPage = await call("GET", "/f/gibtsnicht", { headers: NOAUTH, raw: true });
  assert.equal(unknownPage.status, 404);
  const unknownHtml = await unknownPage.text();
  assert.match(unknownHtml, /Seite nicht gefunden/);
  assert.match(unknownHtml, /data-formal/);
  assert.doesNotMatch(unknownHtml, /form-main/);

  const before = (await call("GET", "/api/tickets")).data.total;
  const hp = await call("POST", `/api/public/form/${token}`, { headers: NOAUTH, body: { name: "Bot", email: "bot@example", subject: "Spam", description: "x", website: "http://spam" } });
  assert.equal(hp.status, 200);
  assert.equal(hp.data.number, undefined);
  assert.equal((await call("GET", "/api/tickets")).data.total, before);

  const bad = await call("POST", `/api/public/form/${token}`, { headers: NOAUTH, body: { name: "Kunde" } });
  assert.equal(bad.status, 400);

  const ok = await call("POST", `/api/public/form/${token}`, { headers: NOAUTH, body: { name: "Petra Musterfrau", email: "petra@musterbau.example", subject: "Monitor flackert", description: "Seit heute früh.", priority: "hoch" } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.label, "T-1003");
  const created = (await call("GET", `/api/tickets/${ticketId + 2}`)).data;
  assert.equal(created.source, "formular");
  assert.equal(created.reporterEmail, "petra@musterbau.example");
  assert.equal(created.contractId, contractId);

  // Rotation macht den alten Link tot.
  const rotated = await call("POST", `/api/customers/${customerId}/form-token`, { body: { action: "rotate" } });
  assert.notEqual(rotated.data.formToken, token);
  assert.equal((await call("GET", `/api/public/form/${token}`, { headers: NOAUTH })).status, 404);
  const token2 = rotated.data.formToken;

  // Deaktivieren → 404, Token wird nicht mehr ausgegeben.
  const disabled = await call("POST", `/api/customers/${customerId}/form-token`, { body: { action: "disable" } });
  assert.equal(disabled.data.formToken, null);
  assert.equal((await call("GET", `/api/public/form/${token2}`, { headers: NOAUTH })).status, 404);
  assert.equal((await call("GET", `/f/${token2}`, { headers: NOAUTH, raw: true })).status, 404, "deaktiviert: auch die Seite gibt es nicht");
  assert.equal((await call("POST", `/api/public/form/${token2}`, { headers: NOAUTH, body: { name: "x" } })).status, 404);

  // Rate-Limit: 10 POSTs je Minute und IP (die vier oben zählen mit).
  let last = 0;
  for (let i = 0; i < 12; i++) {
    last = (await call("POST", `/api/public/form/${token2}`, { headers: NOAUTH, body: {} })).status;
    if (last === 429) break;
  }
  assert.equal(last, 429);
});

test("Kunde mit Tickets kann nicht gelöscht werden, Löschen nur als Admin", async () => {
  assert.equal((await call("DELETE", `/api/customers/${customerId}`, { headers: USER2 })).status, 403);
  assert.equal((await call("DELETE", `/api/customers/${customerId}`)).status, 409);
  const c = await call("POST", "/api/customers", { body: { name: "Leer GmbH" } });
  assert.equal((await call("DELETE", `/api/customers/${c.data.id}`)).status, 200);
});

test("Unbekannte API-Pfade liefern JSON-404, unbekannte Seiten die App", async () => {
  assert.equal((await call("GET", "/api/nix")).status, 404);
  const page = await call("GET", "/irgendwas", { raw: true });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
});

test("Ticket zu anderem Kunden verschieben mit moveEntries: offene Zeiteinträge folgen (Leistungsnachweis, Kontingent)", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const other = await call("POST", "/api/customers", { body: { name: "Umzug AG" } });
  const otherId = other.data.id;
  const moved = await call("PUT", `/api/tickets/${ticketId}`, { body: { customerId: otherId, title: "Drucker druckt nicht", moveEntries: true } });
  assert.equal(moved.status, 200);
  let t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.customerId, otherId);
  assert.equal(t.contractId, null);
  assert.equal(t.totalMinutes, 120);
  const repNew = (await call("GET", `/api/reports/leistungsnachweis?customerId=${otherId}&from=${today}&to=${today}`)).data;
  assert.equal(repNew.totals.minutes, 120);
  const repOld = (await call("GET", `/api/reports/leistungsnachweis?customerId=${customerId}&from=${today}&to=${today}`)).data;
  assert.equal(repOld.totals.minutes, 0);
  assert.equal((await call("GET", `/api/contracts/${contractId}`)).data.usage.minutesUsed, 0);
  // Zurück: der erste aktive Vertrag des Kunden greift wieder, auch für die Zeiteinträge.
  await call("PUT", `/api/tickets/${ticketId}`, { body: { customerId, title: "Drucker druckt nicht", moveEntries: true } });
  t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.contractId, contractId);
  assert.equal((await call("GET", `/api/contracts/${contractId}`)).data.usage.minutesUsed, 90);
  assert.equal((await call("DELETE", `/api/customers/${otherId}`)).status, 200);
});

test("CSV-Dateiname: Nicht-ASCII im Kundennamen bricht den Header nicht", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const c = await call("POST", "/api/customers", { body: { name: "Bäcker & Söhne 北京" } });
  const res = await call("GET", `/api/reports/leistungsnachweis?customerId=${c.data.id}&from=${today}&to=${today}&format=csv`, { raw: true });
  assert.equal(res.status, 200);
  const cd = res.headers.get("content-disposition");
  assert.match(cd, /^attachment; filename="leistungsnachweis_B_cker_S_hne_[0-9_-]+\.csv"; filename\*=UTF-8''leistungsnachweis_B%C3%A4cker/);
  assert.equal((await call("DELETE", `/api/customers/${c.data.id}`)).status, 200);
});

test("Dashboard: Listen sind auf 50 gekappt, die Zähler nicht", async () => {
  for (let i = 0; i < 51; i++) {
    const r = await call("POST", "/api/tickets", { body: { customerId, title: `Massenticket ${i + 1}`, assignee: "b.keller" } });
    assert.equal(r.status, 201);
  }
  const d = (await call("GET", "/api/dashboard", { headers: USER2 })).data;
  const mineTotal = (await call("GET", "/api/tickets?assignee=b.keller&open=1")).data.total;
  assert.ok(mineTotal > 50);
  assert.equal(d.mineCount, mineTotal);
  assert.equal(d.mine.length, 50);
  assert.equal(d.slaViolatedCount, d.slaViolated.length);
  assert.equal(d.overdueCount, d.overdue.length);
});
