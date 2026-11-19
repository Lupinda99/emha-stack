"use strict";
require("@emha/stack-core/service-auth-testkit").install("lookup"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// Watchlist-Befund → Ticket (Paket alarm-ticket): Befunde, Wechsel, Meldung an tickets und der
// gemerkte Zustand je Eintrag.
const test = require("node:test");
const assert = require("node:assert/strict");
const { findingsOf, transitionsOf, createWatchTickets } = require("../lib/watch-tickets");

const sslEntry = (days, extra = {}) => ({ id: "e1", host: "shop.example.org", type: "ssl", customerCentralId: "cent-1", ssl: { daysRemaining: days, validTo: "2026-10-01", issuer: "R3" }, error: null, ticketOnFinding: true, ...extra });

test("Befunde: Zertifikat ≤ 14 Tage Warnung, ≤ 3 kritisch; Domain ≤ 30/≤ 7; Blacklist aus dem Bericht; Fehler = unbekannt", () => {
  assert.equal(findingsOf(sslEntry(40)).expiry, null);
  assert.equal(findingsOf(sslEntry(14)).expiry.severity, "warning");
  assert.equal(findingsOf(sslEntry(3)).expiry.severity, "critical");
  assert.match(findingsOf(sslEntry(-2)).expiry.title, /seit 2 Tag\(en\) abgelaufen/);
  const dom = { id: "d", host: "example.org", type: "domain", domainExpiry: { daysRemaining: 20, date: "2026-10-15" } };
  assert.equal(findingsOf(dom).expiry.severity, "warning");
  assert.equal(findingsOf({ ...dom, domainExpiry: { daysRemaining: 5 } }).expiry.severity, "critical");
  // Prüfung fehlgeschlagen: weder Befund noch Entwarnung.
  assert.equal(findingsOf({ ...sslEntry(10), ssl: null, error: "Timeout" }).expiry, undefined);
  const withDigest = { ...sslEntry(60), digest: { issues: [{ severity: "critical", text: "Auf Blacklist gelistet: Spamhaus ZEN" }, { severity: "warn", text: "Kein HSTS" }] } };
  assert.equal(findingsOf(withDigest).blacklist.severity, "critical");
  assert.match(findingsOf(withDigest).blacklist.text, /Spamhaus/);
  assert.equal(findingsOf({ ...withDigest, digest: { issues: [] } }).blacklist, null);
  assert.equal(findingsOf({ ...withDigest, digest: { issues: [], error: "x" } }).blacklist, undefined);
});

test("Wechsel: nur mit Schalter, nur bei neuem Befund bzw. Erholung", () => {
  assert.deepEqual(transitionsOf(sslEntry(5, { ticketOnFinding: false })), []);
  const t = transitionsOf(sslEntry(5));
  assert.equal(t.length, 1);
  assert.equal(t[0].state, "firing");
  // Schon gemeldet und weiter fällig: nichts.
  assert.deepEqual(transitionsOf(sslEntry(4, { ticketAlerts: { expiry: { state: "firing", title: "x" } } })), []);
  // Erneuert: resolved.
  const r = transitionsOf(sslEntry(90, { ticketAlerts: { expiry: { state: "firing", title: "Zertifikat läuft ab", severity: "warning" } } }));
  assert.equal(r.length, 1);
  assert.equal(r[0].state, "resolved");
  // Prüfung fehlgeschlagen: kein Wechsel.
  assert.deepEqual(transitionsOf({ ...sslEntry(90), ssl: null, error: "x", ticketAlerts: { expiry: { state: "firing" } } }), []);
});

test("process: meldet an tickets, merkt Ticket und Zustand; Fehler lässt den Zustand stehen; ohne Geheimnis aus", async () => {
  const calls = [];
  let fail = false;
  const wt = createWatchTickets({
    baseUrl: "http://tickets.test:3000/", secret: "s", publicBase: "https://lookup.example.test",
    fetchImpl: async (url, opts) => {
      calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
      if (fail) throw new Error("ECONNREFUSED");
      return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: { label: "T-77", url: "https://tickets.example.test/#/tickets/77" } }) };
    },
  });
  const e = await wt.process(sslEntry(5));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://tickets.test:3000/api/internal/alerts");
  assert.match(String(calls[0].headers["X-Service-Token"] || calls[0].headers["x-service-token"] || ""), /^v1\./);
  assert.deepEqual(
    { source: calls[0].body.source, externalId: calls[0].body.externalId, state: calls[0].body.state, customer: calls[0].body.customerCentralId, url: calls[0].body.url },
    { source: "lookup", externalId: "watch:e1:expiry", state: "firing", customer: "cent-1", url: "https://lookup.example.test/#watchlist" }
  );
  assert.equal(e.ticketAlerts.expiry.state, "firing");
  assert.equal(e.ticketAlerts.expiry.ticket.label, "T-77");

  // Nächster Lauf, weiter fällig: keine Meldung.
  await wt.process({ ...e, ssl: { daysRemaining: 4 } });
  assert.equal(calls.length, 1);

  // Erneuert, aber tickets nicht erreichbar: Zustand bleibt „firing", nächster Lauf versucht erneut.
  fail = true;
  const failed = await wt.process({ ...e, ssl: { daysRemaining: 90 } });
  assert.equal(failed.ticketAlerts.expiry.state, "firing");
  fail = false;
  const ok = await wt.process({ ...failed, ssl: { daysRemaining: 90 } });
  assert.equal(calls[calls.length - 1].body.state, "resolved");
  assert.equal(ok.ticketAlerts.expiry.state, "resolved");
  assert.equal(ok.ticketAlerts.expiry.ticket.label, "T-77", "Ticketbezug bleibt für den Rückverweis");

  // Schwere steigt (Warnung → kritisch): erneutes firing mit neuer Schwere.
  calls.length = 0;
  const warn = await wt.process({ ...sslEntry(10), ticketAlerts: undefined });
  assert.equal(calls[0].body.severity, "warning");
  const crit = await wt.process({ ...warn, ssl: { daysRemaining: 2 } });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.state, "firing");
  assert.equal(calls[1].body.severity, "critical");
  assert.equal(crit.ticketAlerts.expiry.severity, "critical");
  await wt.process({ ...crit, ssl: { daysRemaining: 1 } });
  assert.equal(calls.length, 2, "gleiche Schwere: nichts");

  // Ausschalten: offener Befund geht als resolved hinterher.
  const offed = await wt.process({ ...crit, ticketOnFinding: false }, { disable: true });
  assert.equal(calls[2].body.state, "resolved");
  assert.equal(offed.ticketAlerts.expiry.state, "resolved");
  assert.deepEqual(transitionsOf({ ...offed, ticketOnFinding: false }, { disable: true }), []);

  await require("@emha/stack-core/service-auth-testkit").without("lookup", async () => {
    const off = createWatchTickets({ fetchImpl: async () => { throw new Error("darf nicht"); } });
    const untouched = await off.process(sslEntry(1));
    assert.equal(untouched.ticketAlerts, undefined);
    assert.equal(off.enabled, false);
  });
});

// --- Re-Audit R3 L-R1 ------------------------------------------------------------------------------
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("L-R1: Blacklist aus dem Stundenlauf zählt (jüngerer Befund gewinnt), unbekannt = kein Wechsel", () => {
  const base = { id: "b1", host: "mail.example.org", type: "ssl", ssl: { daysRemaining: 90 }, ticketOnFinding: true };
  const hourly = { ...base, blacklist: { checkedAt: "2026-09-26T10:00:00Z", listed: ["Spamhaus ZEN"], unknown: false } };
  assert.equal(findingsOf(hourly).blacklist.severity, "critical");
  assert.match(findingsOf(hourly).blacklist.text, /Auf Blacklist gelistet: Spamhaus ZEN/);
  // Älterer Digest ohne Listung überstimmt den neueren Stundenlauf nicht.
  const olderDigest = { ...hourly, digest: { generatedAt: "2026-09-20T10:00:00Z", issues: [] } };
  assert.equal(findingsOf(olderDigest).blacklist.severity, "critical");
  // Neuerer Digest gewinnt.
  const newerDigest = { ...hourly, digest: { generatedAt: "2026-09-27T10:00:00Z", issues: [] } };
  assert.equal(findingsOf(newerDigest).blacklist, null);
  assert.equal(findingsOf({ ...base, blacklist: { checkedAt: "2026-09-26T10:00:00Z", listed: [], unknown: true } }).blacklist, undefined);
  assert.equal(findingsOf({ ...base, blacklist: { checkedAt: "2026-09-26T10:00:00Z", listed: [], unknown: false } }).blacklist, null);
  assert.equal(transitionsOf(hourly)[0].kind, "blacklist");
});

test("L-R1: Löschen-Grund; Outbox hält Reihenfolge, holt nach, verschluckt resolved nicht", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lookup-outbox-"));
  const file = path.join(dir, "ticket-outbox.json");
  let clock = 1_000_000;
  let fail = true;
  const calls = [];
  const delivered = [];
  const wt = createWatchTickets({
    baseUrl: "http://tickets.test:3000", secret: "s", outboxFile: () => file, now: () => clock,
    onDelivered: (body, out) => delivered.push([body.state, out.ticket && out.ticket.label]),
    fetchImpl: async (url, opts) => {
      calls.push(JSON.parse(opts.body));
      if (fail) throw new Error("ECONNREFUSED");
      return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: { label: "T-9", url: "u" } }) };
    },
  });
  // firing scheitert → Outbox, Zustand rückt trotzdem vor (sonst meldete der nächste Lauf doppelt).
  const e = await wt.process(sslEntry(5, { id: "o1" }));
  assert.equal(e.ticketAlerts.expiry.state, "firing");
  assert.equal(e.ticketAlerts.expiry.pending, true);
  assert.equal(wt.pending().length, 1);
  // Löschen, während firing noch wartet: resolved reiht sich dahinter ein (kein Senden vorbei).
  const n = calls.length;
  const gone = await wt.process({ ...e }, { disable: true, reason: "Eintrag wurde von der Watchlist gelöscht." });
  assert.equal(calls.length, n, "nicht an der wartenden Meldung vorbei");
  assert.equal(gone.ticketAlerts.expiry.state, "resolved");
  assert.deepEqual(wt.pending().map((m) => m.body.state), ["firing", "resolved"]);
  assert.equal(wt.pending()[1].body.text, "Eintrag wurde von der Watchlist gelöscht.");
  // Noch nicht fällig: nichts.
  assert.equal(await wt.retryPending(), 0);
  // tickets wieder da: erst firing, dann resolved.
  fail = false;
  clock += 60 * 60 * 1000;
  assert.equal(await wt.retryPending(), 2);
  assert.deepEqual(calls.slice(-2).map((c) => c.state), ["firing", "resolved"]);
  assert.deepEqual(wt.pending(), []);
  assert.deepEqual(delivered, [["firing", "T-9"], ["resolved", "T-9"]]);
});

test("Review: retryPending doppelt aufgerufen — jede Meldung geht genau einmal hinaus", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lookup-outbox2-"));
  const file = path.join(dir, "ticket-outbox.json");
  let clock = 1_000_000;
  let fail = true;
  const calls = [];
  const wt = createWatchTickets({
    baseUrl: "http://t", secret: "s", outboxFile: file, now: () => clock,
    fetchImpl: async (url, opts) => {
      calls.push(JSON.parse(opts.body));
      if (fail) throw new Error("down");
      await new Promise((r) => setTimeout(r, 10));
      return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: null }) };
    },
  });
  await wt.process(sslEntry(5, { id: "d1" }));
  fail = false;
  clock += 60 * 60 * 1000;
  const n = calls.length;
  const [a, b] = await Promise.all([wt.retryPending(), wt.retryPending()]);
  assert.equal(a, 1);
  assert.equal(b, 1, "derselbe Durchgang");
  assert.equal(calls.length - n, 1);
});
