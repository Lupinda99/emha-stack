// RMM-Alarm → Ticket, ohne Datenbank (Paket alarm-ticket): Nutzlast, Dedupe-Schlüssel, Regeln von
// flush() (firing nur mit Auto-Regel, resolved nur mit vorhandenem Ticket), Fehlerpfad.
"use strict";
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.TICKETS_URL = "http://tickets.test:3000";
process.env.TICKETS_ALERTS_SECRET = "s";
process.env.PUBLIC_BASE_URL = "https://doku.example.test";
const T = require("./alert-tickets");

const base = { id: 3, customer_id: 9, general_device_id: 12, device_name: "PC-12", check_id: 4, title: "CPU hoch", detail: "Wert: 99", severity: "error", status: "open", customer_central_id: "cent-9" };

// Minimaler Pool: SELECT des Alarms liefert `rows`, UPDATE wird mitgeschrieben.
function fakeDb(alertRow) {
  const updates = [];
  return {
    updates,
    query: async (sql, params) => {
      if (/^SELECT al\.\*/.test(sql.trim())) return { rows: alertRow ? [alertRow] : [] };
      if (/^UPDATE rmm_alerts SET ticket_label/.test(sql.trim())) { updates.push(params); return { rows: [] }; }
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

test("flush: firing nur mit Auto-Regel, resolved nur mit Ticket am Alarm", async () => {
  assert.equal(await T.flush(fakeDb({ ...base, check_create_ticket: false }), [{ alertId: 3, state: "firing" }]), 0);
  assert.equal(await T.flush(fakeDb({ ...base, check_create_ticket: true, ticket_url: "" }), [{ alertId: 3, state: "resolved" }]), 0);
  assert.equal(calls.length, 0);
  const db = fakeDb({ ...base, check_create_ticket: true, ticket_url: "" });
  assert.equal(await T.flush(db, [{ alertId: 3, state: "firing" }]), 1);
  assert.deepEqual(db.updates[0], [3, "T-9", "https://tickets.example.test/#/tickets/9"]);
  assert.equal(await T.flush(fakeDb({ ...base, ticket_url: "https://tickets.example.test/#/tickets/9" }), [{ alertId: 3, state: "resolved" }]), 1);
  assert.equal(calls[1].state, "resolved");
  // Kunde im Papierkorb: nichts.
  assert.equal(await T.flush(fakeDb({ ...base, check_create_ticket: true, customer_deleted_at: new Date() }), [{ alertId: 3, state: "firing" }]), 1 - 1);
});

test("report: Fehler von tickets kommt als Text zurück, wirft nicht", async () => {
  T.setFetch(async () => ({ ok: false, status: 400, json: async () => ({ error: "title fehlt" }) }));
  const out = await T.report(fakeDb(null), base, "firing");
  assert.equal(out.ok, false);
  assert.equal(out.error, "title fehlt");
  T.setFetch(async () => { throw new Error("ECONNREFUSED"); });
  assert.match((await T.report(fakeDb(null), base, "firing")).error, /ECONNREFUSED/);
});
