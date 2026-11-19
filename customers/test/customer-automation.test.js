// Kundenschalter „Automatische Vorgänge" (P7): die gemeinsame Bibliothek client/customer-automation.js
// — Dreistufe × Kundenschalter, Zwischenspeicher 60 s, Ausfall → letzter bekannter Wert, sonst an.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const A = require("@emha/stack-core/customer-automation");

const ENV = require("@emha/stack-core/service-auth-testkit").envFor("tickets", { ...require("@emha/stack-core/service-auth-testkit").envFor("doku"), SERVICE_APP: "tickets", CUSTOMERS_URL: "http://customers.test:3000" });
const quiet = { warn: () => {} };

function fakeFetch(answers) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    const a = typeof answers === "function" ? answers(calls.length) : answers;
    if (a instanceof Error) throw a;
    return { ok: a.status < 400, status: a.status, json: async () => a.body };
  };
  fn.calls = calls;
  return fn;
}

test("decide: immer/nie unabhängig vom Kunden, Kundenvorgabe folgt dem Schalter, ohne Kunde nur „immer“", () => {
  for (const auto of [true, false, null]) {
    assert.equal(A.decide("always", auto), true, `always × ${auto}`);
    assert.equal(A.decide("never", auto), false, `never × ${auto}`);
  }
  assert.equal(A.decide("inherit", true), true);
  assert.equal(A.decide("inherit", false), false);
  assert.equal(A.decide("inherit", null), false, "Kundenvorgabe ohne Kunde: kein Ticket");
  assert.equal(A.decide("Unsinn", true), true, "unbekannte Stufe gilt als Kundenvorgabe");
  assert.equal(A.decide(undefined, false), false);
});

test("normalizeTicketMode und ticketModeFromLegacy (an → immer, aus → Kundenvorgabe)", () => {
  assert.equal(A.normalizeTicketMode(" Always "), "always");
  assert.equal(A.normalizeTicketMode("inherit"), "inherit");
  assert.equal(A.normalizeTicketMode("ja"), null);
  assert.equal(A.normalizeTicketMode(null), null);
  assert.equal(A.ticketModeFromLegacy(true), "always");
  assert.equal(A.ticketModeFromLegacy(false), "inherit");
  assert.deepEqual([...A.TICKET_MODES], ["inherit", "always", "never"]);
  assert.equal(A.TICKET_MODE_LABELS.inherit, "Kundenvorgabe");
});

test("nicht eingerichtet: Vorgabe an ohne Netz; ohne Kennung: Vorgabe, source none", async () => {
  const f = fakeFetch({ status: 200, body: { autoTickets: false, autoResolve: false } });
  const off = A.createCustomerAutomation({ app: "tickets", env: {}, fetchImpl: f, log: quiet });
  assert.deepEqual(await off.get("k-1"), { autoTickets: true, autoResolve: true, source: "unconfigured" });
  assert.equal(off.configured(), false);
  const on = A.createCustomerAutomation({ app: "tickets", env: ENV, fetchImpl: f, log: quiet });
  assert.equal((await on.get("")).source, "none");
  assert.equal((await on.get("a b")).source, "none");
  assert.equal(f.calls.length, 0);
});

test("Abruf: Pfad, Geheimnis, Absender; danach 60 s aus dem Zwischenspeicher, dann neu", async () => {
  let t = 1000;
  const f = fakeFetch({ status: 200, body: { autoTickets: false, autoResolve: true } });
  const a = A.createCustomerAutomation({ app: "doku", env: ENV, fetchImpl: f, now: () => t, log: quiet });
  assert.deepEqual(await a.get("k-1"), { autoTickets: false, autoResolve: true, source: "fresh" });
  assert.equal(f.calls[0].url, "http://customers.test:3000/api/internal/customers/k-1/automation");
  assert.match(String(f.calls[0].opts.headers["X-Service-Token"] || f.calls[0].opts.headers["x-service-token"] || ""), /^v1\./);
  assert.equal(f.calls[0].opts.headers["X-Origin-App"], undefined);
  t += 59000;
  assert.equal((await a.get("k-1")).source, "cache");
  assert.equal(f.calls.length, 1);
  t += 2000;
  assert.equal((await a.get("k-1")).source, "fresh");
  assert.equal(f.calls.length, 2);
  a.clear("k-1");
  await a.get("k-1");
  assert.equal(f.calls.length, 3, "clear() erzwingt einen neuen Abruf");
});

test("gleichzeitige Abfragen desselben Kunden teilen sich einen Aufruf", async () => {
  const f = fakeFetch({ status: 200, body: { autoTickets: true, autoResolve: false } });
  const a = A.createCustomerAutomation({ env: ENV, fetchImpl: f, log: quiet });
  const all = await Promise.all([a.get("k-2"), a.get("k-2"), a.get("k-2")]);
  assert.equal(f.calls.length, 1);
  assert.ok(all.every((x) => x.autoResolve === false));
});

test("customers nicht erreichbar: letzter bekannter Wert (stale), ohne ihn die Vorgabe an (default)", async () => {
  let t = 0;
  let fail = false;
  const f = fakeFetch(() => (fail ? new Error("connect ECONNREFUSED") : { status: 200, body: { autoTickets: false, autoResolve: false } }));
  const warns = [];
  const a = A.createCustomerAutomation({ app: "status", env: ENV, fetchImpl: f, now: () => t, log: { warn: (m) => warns.push(m) } });
  assert.equal((await a.get("k-3")).autoTickets, false);
  fail = true;
  t += 120000;
  assert.deepEqual(await a.get("k-3"), { autoTickets: false, autoResolve: false, source: "stale" });
  assert.deepEqual(await a.get("k-unbekannt"), { autoTickets: true, autoResolve: true, source: "default" });
  assert.equal(warns.length, 2, "je Kunde eine Warnung");
  await a.get("k-unbekannt");
  assert.equal(warns.length, 2, "keine Wiederholung derselben Warnung");
});

test("HTTP-Fehler oder Antwort ohne Wahrheitswerte gelten als Ausfall", async () => {
  const bad = A.createCustomerAutomation({ env: ENV, fetchImpl: fakeFetch({ status: 404, body: { error: "Nicht gefunden" } }), log: quiet });
  assert.equal((await bad.get("k-4")).source, "default");
  const odd = A.createCustomerAutomation({ env: ENV, fetchImpl: fakeFetch({ status: 200, body: { autoTickets: "ja", autoResolve: 1 } }), log: quiet });
  assert.deepEqual(await odd.get("k-5"), { autoTickets: true, autoResolve: true, source: "default" });
});
