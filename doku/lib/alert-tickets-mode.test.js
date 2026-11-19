// Paket P7 auto-vorgaenge, ohne Datenbank: die Dreistufe je Check (Kundenvorgabe / immer / nie) und
// der Kundenschalter „Automatische Vorgänge" (customers) entscheiden, ob ein RMM-Alarm ein Ticket
// bekommt — 3 Stufen × Kundenschalter an/aus × customers nicht erreichbar; dazu Backup/Virenschutz
// (Richtlinie → Kundenvorgabe/nie), Standort-Sammelalarm, Prüfung des Schalters je Check und der
// Filter für die Gerätezustände an tickets.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");

process.env.TICKETS_URL = "http://tickets.test:3000";
require("@emha/stack-core/service-auth-testkit").install("doku");
process.env.PUBLIC_BASE_URL = "https://doku.example.test";
const T = require("./alert-tickets");
const S = require("./rmm-status-internal");

const base = { id: 3, customer_id: 9, general_device_id: 12, device_name: "PC-12", check_id: 4, title: "CPU hoch", detail: "Wert: 99", severity: "error", status: "open", customer_central_id: "cent-on", ticket_url: "" };

function fakeDb(alertRow) {
  return {
    query: async (sql) => {
      const t = sql.trim();
      if (/^SELECT al\.\*/.test(t)) return { rows: [alertRow] };
      if (/^UPDATE rmm_alerts SET ticket_label/.test(t)) return { rows: [] };
      if (/^SELECT 1 FROM rmm_ticket_outbox/.test(t)) return { rows: [] };
      throw new Error(`unerwartet: ${sql}`);
    },
  };
}

// Kundenschalter: cent-on an, cent-off aus, alles andere „nicht erreichbar, kein bekannter Wert".
const lookups = [];
T.setAutomation({
  async get(id) {
    lookups.push(id);
    if (id === "cent-on") return { autoTickets: true, autoResolve: true, source: "fresh" };
    if (id === "cent-off") return { autoTickets: false, autoResolve: false, source: "fresh" };
    return { autoTickets: true, autoResolve: true, source: "default" };
  },
});
after(() => T.setAutomation(null));

let calls;
beforeEach(() => {
  calls = [];
  lookups.length = 0;
  T.setFetch(async (url, opts) => {
    calls.push(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => ({ ok: true, action: "created", ticket: { label: "T-9", url: "https://tickets.example.test/#/tickets/9" } }) };
  });
});

const sent = async (alert, ev = {}) => T.flush(fakeDb(alert), [{ alertId: alert.id, state: "firing", ...ev }]);

test("Check „immer“: Ticket bei jedem Kundenschalter, ohne Abfrage beim Kundenstamm", async () => {
  for (const central of ["cent-on", "cent-off", "cent-down"]) {
    assert.equal(await sent({ ...base, customer_central_id: central, check_ticket_mode: "always" }), 1, central);
  }
  assert.equal(lookups.length, 0);
});

test("Check „nie“: kein Ticket bei jedem Kundenschalter", async () => {
  for (const central of ["cent-on", "cent-off", "cent-down"]) {
    assert.equal(await sent({ ...base, customer_central_id: central, check_ticket_mode: "never" }), 0, central);
  }
  assert.equal(calls.length, 0);
});

test("Check „Kundenvorgabe“: an → Ticket, aus → keins, nicht erreichbar → Vorgabe an, ohne zentrale Kennung → Vorgabe an", async () => {
  assert.equal(await sent({ ...base, customer_central_id: "cent-on", check_ticket_mode: "inherit" }), 1);
  assert.equal(await sent({ ...base, customer_central_id: "cent-off", check_ticket_mode: "inherit" }), 0);
  assert.equal(await sent({ ...base, customer_central_id: "cent-down", check_ticket_mode: "inherit" }), 1);
  assert.equal(await sent({ ...base, customer_central_id: null, check_ticket_mode: "inherit" }), 1);
  assert.deepEqual(lookups, ["cent-on", "cent-off", "cent-down"]);
});

test("Alarm ohne Check: Backup/Virenschutz mit mode (Richtlinie an → Kundenvorgabe, aus → nie); ohne Angabe nie", async () => {
  const backup = { ...base, check_id: null, kind: "backup", check_ticket_mode: null };
  assert.equal(await sent({ ...backup, customer_central_id: "cent-on" }, { mode: "inherit" }), 1);
  assert.equal(await sent({ ...backup, customer_central_id: "cent-off" }, { mode: "inherit" }), 0);
  assert.equal(await sent({ ...backup, customer_central_id: "cent-on" }, { mode: "never" }), 0);
  assert.equal(await sent({ ...backup, customer_central_id: "cent-on" }), 0, "ohne Regel wie bisher kein Ticket");
  assert.equal(await sent({ ...backup, customer_central_id: "cent-off" }, { force: true }), 1, "force = immer (Knopf-Wege)");
});

test("Erholung und „Zustand unbekannt“ hängen nur am vorhandenen Ticket, nicht am Schalter", async () => {
  const withTicket = { ...base, customer_central_id: "cent-off", check_ticket_mode: "never", ticket_url: "https://tickets.example.test/#/tickets/9" };
  assert.equal(await T.flush(fakeDb(withTicket), [{ alertId: 3, state: "resolved" }]), 1);
  assert.equal(await T.flush(fakeDb({ ...withTicket, ticket_url: "" }), [{ alertId: 3, state: "resolved" }]), 0);
});

test("modeFor und siteTicketMode: Rangfolge immer > Kundenvorgabe > nie", () => {
  assert.equal(T.modeFor({ mode: "never", force: true }, base), "never", "ausdrückliche Stufe gewinnt");
  assert.equal(T.modeFor({ force: true }, { ...base, check_ticket_mode: "never" }), "always");
  assert.equal(T.modeFor({}, { ...base, check_ticket_mode: "inherit" }), "inherit");
  assert.equal(T.modeFor({}, { ...base, check_ticket_mode: null }), "never", "Check gelöscht → nie");
  assert.equal(T.siteTicketMode(["never", "inherit"]), "inherit");
  assert.equal(T.siteTicketMode(["inherit", "always", "never"]), "always");
  assert.equal(T.siteTicketMode(["never", "never"]), null);
  assert.equal(T.siteTicketMode([]), null);
});

test("Schalter je Check: mode oder alter Wahrheitswert, sonst 400", () => {
  assert.deepEqual(T.validateTicketRule({ mode: "always" }), { value: "always" });
  assert.deepEqual(T.validateTicketRule({ mode: "inherit" }), { value: "inherit" });
  assert.deepEqual(T.validateTicketRule({ enabled: true }), { value: "always" });
  assert.deepEqual(T.validateTicketRule({ enabled: false }), { value: "inherit" });
  assert.ok(T.validateTicketRule({ mode: "manchmal" }).error);
  assert.ok(T.validateTicketRule({ enabled: "ja" }).error);
  assert.ok(T.validateTicketRule({}).error);
  assert.ok(T.validateTicketRule(null).error);
});

test("Gerätezustand für tickets: was der Alarm-Weg schon als Ticket meldet, fehlt (keine Doppel)", () => {
  assert.equal(S.ticketedByAlertPath("always", false), true);
  assert.equal(S.ticketedByAlertPath("inherit", true), true);
  assert.equal(S.ticketedByAlertPath("inherit", false), false);
  assert.equal(S.ticketedByAlertPath("never", true), false);
  assert.equal(S.ticketedByAlertPath(null, true), false, "Alarm ohne Check bleibt sichtbar");
});
