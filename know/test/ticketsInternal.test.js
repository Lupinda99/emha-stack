"use strict";
require("@emha/stack-core/service-auth-testkit").install("know"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const { ticketsForEntry } = require("../lib/ticketsInternal");

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options);
  };
  impl.calls = calls;
  return impl;
}
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test("ticketsForEntry: ohne Secret oder ungültige entryId wird gar nicht erst gefragt", async () => {
  const impl = fakeFetch(() => json(200, { tickets: [] }));
  await require("@emha/stack-core/service-auth-testkit").without("know", async () => assert.deepEqual(await ticketsForEntry(1, { fetchImpl: impl }), { available: false, tickets: [] }));
  assert.deepEqual(await ticketsForEntry("abc", { secret: "s", fetchImpl: impl }), { available: false, tickets: [] });
  assert.deepEqual(await ticketsForEntry(0, { secret: "s", fetchImpl: impl }), { available: false, tickets: [] });
  assert.equal(impl.calls.length, 0);
});

test("ticketsForEntry: richtiger Pfad, richtige Header, Treffer werden bereinigt durchgereicht", async () => {
  const impl = fakeFetch(() =>
    json(200, {
      tickets: [{ id: 7, number: "1007", label: "T-1007", title: "Server startet nicht", status: "offen", statusWord: "Offen", url: "https://tickets.example/#/tickets/7" }],
    })
  );
  const r = await ticketsForEntry(42, { baseUrl: "http://tickets:3000", secret: "s3cret", fetchImpl: impl });
  assert.equal(r.available, true);
  assert.equal(r.tickets.length, 1);
  assert.equal(r.tickets[0].id, 7);
  assert.equal(r.tickets[0].title, "Server startet nicht");
  assert.equal(impl.calls[0].url, "http://tickets:3000/api/internal/tickets/by-know-entry/42");
  assert.match(impl.calls[0].options.headers["X-Service-Token"], /^v1./);
  assert.equal(impl.calls[0].options.headers["X-Internal-Auth"], undefined, "kein altes Geheimnis mehr");
});

test("ticketsForEntry: 404/500/Ausfall enden in available=false, nie in einer Ausnahme", async () => {
  assert.equal((await ticketsForEntry(1, { secret: "s", fetchImpl: fakeFetch(() => json(404, {})) })).available, false);
  assert.equal((await ticketsForEntry(1, { secret: "s", fetchImpl: fakeFetch(() => json(500, {})) })).available, false);
  const boom = await ticketsForEntry(1, {
    secret: "s",
    fetchImpl: fakeFetch(() => {
      throw new Error("ECONNREFUSED");
    }),
  });
  assert.deepEqual(boom, { available: false, tickets: [] });
});

test("ticketsForEntry: Einträge ohne Objektform fallen raus, ohne Absturz", async () => {
  const impl = fakeFetch(() => json(200, { tickets: [null, "kaputt", { id: 1, title: "ok" }] }));
  const r = await ticketsForEntry(1, { secret: "s", fetchImpl: impl });
  assert.equal(r.available, true);
  assert.equal(r.tickets.length, 1);
  assert.equal(r.tickets[0].id, 1);
});
