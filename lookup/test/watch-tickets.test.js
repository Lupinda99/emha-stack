"use strict";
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
  assert.equal(calls[0].headers["X-Internal-Auth"], "s");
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

  const off = createWatchTickets({ secret: "", fetchImpl: async () => { throw new Error("darf nicht"); } });
  const untouched = await off.process(sslEntry(1));
  assert.equal(untouched.ticketAlerts, undefined);
  assert.equal(off.enabled, false);
});
