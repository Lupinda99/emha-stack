// RMM-Alarm → Ticket, ohne Datenbank (Paket alarm-ticket): Nutzlast, Dedupe-Schlüssel, Regeln von
// flush() (firing nach der Ticket-Regel des Checks, resolved nur mit vorhandenem Ticket), Fehlerpfad.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.TICKETS_URL = "http://tickets.test:3000";
require("@emha/stack-core/service-auth-testkit").install("doku");
process.env.PUBLIC_BASE_URL = "https://doku.example.test";
const T = require("./alert-tickets");

const base = { id: 3, customer_id: 9, general_device_id: 12, device_name: "PC-12", check_id: 4, title: "CPU hoch", detail: "Wert: 99", severity: "error", status: "open", customer_central_id: "cent-9" };

// Minimaler Pool: SELECT des Alarms liefert `rows`, UPDATE wird mitgeschrieben.
function fakeDb(alertRow, { waiting = false } = {}) {
  const updates = [];
  const queued = [];
  return {
    updates,
    queued,
    query: async (sql, params) => {
      const t = sql.trim();
      if (/^SELECT al\.\*/.test(t)) return { rows: alertRow ? [alertRow] : [] };
      if (/^UPDATE rmm_alerts SET ticket_label/.test(t)) { updates.push(params); return { rows: [] }; }
      if (/^SELECT 1 FROM rmm_ticket_outbox/.test(t)) return { rows: waiting ? [{}] : [] };
      if (/^INSERT INTO rmm_ticket_outbox/.test(t)) { queued.push(params); return { rows: [] }; }
      throw new Error(`unerwartet: ${sql}`);
    },
  };
}

let calls;
beforeEach(() => {
  calls = [];
  T.setFetch(async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: { label: "T-9", url: "https://tickets.example.test/#/tickets/9" } }) };
  });
});

test("Dedupe-Schlüssel: Check×Gerät, Hilfe je Gerät, sonst je Alarm", () => {
  assert.equal(T.externalIdOf(base), "check:4:device:12");
  assert.equal(T.externalIdOf({ ...base, check_id: null, title: "Hilfe angefordert von Petra" }), "help:device:12");
  assert.equal(T.externalIdOf({ ...base, check_id: null, general_device_id: null }), "alert:3");
});

test("Nutzlast: Schwere, Gerät nur mit Kunde, Link auf die Geräteakte", () => {
  const p = T.payloadFor(base, "firing", { publicBase: "https://doku.example.test", now: 1 });
  assert.equal(p.severity, "error");
  assert.equal(p.title, "CPU hoch — PC-12");
  assert.equal(p.url, "https://doku.example.test/#/kunden/9/geraete/12");
  assert.equal(p.deviceRef.key, "g12");
  const noCust = T.payloadFor({ ...base, customer_central_id: null, severity: "komisch" }, "firing", { publicBase: "x" });
  assert.equal(noCust.deviceRef, undefined);
  assert.equal(noCust.severity, "warning");
});

test("flush: firing nur mit Ticket-Regel „immer“ (hier), resolved nur mit Ticket am Alarm", async () => {
  assert.equal(await T.flush(fakeDb({ ...base, check_ticket_mode: "never" }), [{ alertId: 3, state: "firing" }]), 0);
  assert.equal(await T.flush(fakeDb({ ...base, check_ticket_mode: "always", ticket_url: "" }), [{ alertId: 3, state: "resolved" }]), 0);
  assert.equal(calls.length, 0);
  const db = fakeDb({ ...base, check_ticket_mode: "always", ticket_url: "" });
  assert.equal(await T.flush(db, [{ alertId: 3, state: "firing" }]), 1);
  assert.deepEqual(db.updates[0], [3, "T-9", "https://tickets.example.test/#/tickets/9"]);
  assert.equal(await T.flush(fakeDb({ ...base, ticket_url: "https://tickets.example.test/#/tickets/9" }), [{ alertId: 3, state: "resolved" }]), 1);
  assert.equal(calls[1].state, "resolved");
  // Kunde im Papierkorb: nichts.
  assert.equal(await T.flush(fakeDb({ ...base, check_ticket_mode: "always", customer_deleted_at: new Date() }), [{ alertId: 3, state: "firing" }]), 1 - 1);
});

test("flush: vorübergehender Fehler → Outbox mit Backoff; wartende Meldung wird nicht überholt; 4xx nicht", async () => {
  T.setFetch(async () => { throw new Error("ECONNREFUSED"); });
  const db = fakeDb({ ...base, check_ticket_mode: "always", ticket_url: "" });
  assert.equal(await T.flush(db, [{ alertId: 3, state: "firing" }]), 0);
  assert.equal(db.queued.length, 1);
  assert.deepEqual(db.queued[0].slice(0, 5), ["check:4:device:12", 3, "firing", 1, String(T.backoffMs(1))]);
  const waiting = fakeDb({ ...base, check_ticket_mode: "always" }, { waiting: true });
  T.setFetch(async () => { throw new Error("darf nicht senden"); });
  await T.flush(waiting, [{ alertId: 3, state: "firing" }]);
  assert.equal(waiting.queued.length, 1, "reiht sich hinter die wartende ein");
  assert.equal(waiting.queued[0][3], 0);
  T.setFetch(async () => ({ ok: false, status: 400, json: async () => ({ error: "kaputt" }) }));
  const rejected = fakeDb({ ...base, check_ticket_mode: "always" });
  await T.flush(rejected, [{ alertId: 3, state: "firing" }]);
  assert.equal(rejected.queued.length, 0);
  assert.equal(T.backoffMs(1), 30000);
  assert.equal(T.backoffMs(30), 3600000);
});

test("report: Fehler von tickets kommt als Text zurück, wirft nicht", async () => {
  T.setFetch(async () => ({ ok: false, status: 400, json: async () => ({ error: "title fehlt" }) }));
  const out = await T.report(fakeDb(null), base, "firing");
  assert.equal(out.ok, false);
  assert.equal(out.error, "title fehlt");
  T.setFetch(async () => { throw new Error("ECONNREFUSED"); });
  assert.match((await T.report(fakeDb(null), base, "firing")).error, /ECONNREFUSED/);
});

// --- Re-Audit R1 (S4) ---------------------------------------------------------------------------

test("N10: Standort-Alarm hat eine stabile externe ID je Kunde und Standort", () => {
  const site = { ...base, id: 77, kind: "site", check_id: null, general_device_id: null, location_id: 5 };
  assert.equal(T.externalIdOf(site), "site:9:5");
  assert.equal(T.externalIdOf({ ...site, id: 78 }), "site:9:5", "neu geöffnet → dasselbe Ticket");
  assert.equal(T.externalIdOf({ ...site, location_id: null }), "site:9:0");
});

test("N8: „Zustand unbekannt“ geht als stale (nur mit Ticket), Notiz reist mit", async () => {
  await T.flush(fakeDb({ ...base, ticket_url: "" }), [{ alertId: 3, state: "stale" }]);
  assert.equal(calls.length, 0, "ohne Ticket keine Meldung");
  await T.flush(fakeDb({ ...base, ticket_url: "https://tickets.example.test/#/tickets/9" }), [{ alertId: 3, state: "stale" }]);
  assert.equal(calls[0].state, "stale");
  await T.flush(fakeDb({ ...base, ticket_url: "https://tickets.example.test/#/tickets/9" }), [{ alertId: 3, state: "resolved", note: "Von Hand aufgelöst von anna" }]);
  assert.equal(calls[1].state, "resolved");
  assert.equal(calls[1].note, "Von Hand aufgelöst von anna");
  assert.equal(T.payloadFor(base, "resolved", { publicBase: "https://d" }).note, undefined, "ohne Notiz kein Feld");
});

test("N9 Rückkanal: Prüfung der Meldung „Ticket gelöst“ und Zuordnung externe ID → Alarm", () => {
  assert.match(T.validateTicketClosed(null).error, /Objekt/);
  assert.match(T.validateTicketClosed({ externalIds: [], status: "geloest" }).error, /fehlt/);
  assert.match(T.validateTicketClosed({ externalIds: ["check:1:device:2; DROP"], status: "geloest" }).error, /ungültig/);
  assert.match(T.validateTicketClosed({ externalIds: ["alert:1"], status: "offen" }).error, /status/);
  assert.match(T.validateTicketClosed({ externalIds: Array.from({ length: 51 }, (_, i) => `alert:${i + 1}`), status: "geloest" }).error, /50/);
  const v = T.validateTicketClosed({ externalIds: ["check:4:device:12", "check:4:device:12", "site:9:5"], status: "geschlossen", ticketLabel: "T-9", actor: "anna" }).value;
  assert.deepEqual(v.externalIds, ["check:4:device:12", "site:9:5"]);
  assert.deepEqual(T.alertWhereFor("check:4:device:12").params, [4, 12]);
  assert.deepEqual(T.alertWhereFor("help:device:12").params, [12]);
  assert.match(T.alertWhereFor("site:9:5").sql, /kind = 'site'/);
  assert.deepEqual(T.alertWhereFor("alert:3").params, [3]);
  assert.equal(T.alertWhereFor("x:1"), null);
});
