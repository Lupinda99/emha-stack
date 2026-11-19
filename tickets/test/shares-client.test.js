"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
// lib/shares-client.js (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 3): welche
// Freigaben sind mit einem Ticket verknüpft.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sharesForTicket } = require("../lib/shares-client");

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

test("sharesForTicket: ohne Secret oder ohne Ticketnummer wird gar nicht erst gefragt", async () => {
  const impl = fakeFetch(() => json(200, { shares: [] }));
  await require("@emha/stack-core/service-auth-testkit").without("tickets", async () => { assert.deepEqual(await sharesForTicket("1023", { secret: "", fetchImpl: impl }), { available: false, shares: [] }); });
  assert.deepEqual(await sharesForTicket("", { secret: "s", fetchImpl: impl }), { available: false, shares: [] });
  assert.equal(impl.calls.length, 0);
});

test("sharesForTicket: richtiger Pfad, richtige Header, Treffer werden bereinigt durchgereicht", async () => {
  const impl = fakeFetch(() =>
    json(200, { shares: [{ id: "abc", title: "Rechnung", kind: "send", status: "active", createdAt: 123, url: "https://share.example/?ticket=1023" }] })
  );
  const r = await sharesForTicket("1023", { baseUrl: "http://share:3000", secret: "s3cret", fetchImpl: impl });
  assert.equal(r.available, true);
  assert.equal(r.shares.length, 1);
  assert.equal(r.shares[0].title, "Rechnung");
  assert.equal(impl.calls[0].url, "http://share:3000/api/internal/tickets/1023/shares");
  assert.match(String(impl.calls[0].options.headers["X-Service-Token"] || impl.calls[0].options.headers["x-service-token"] || ""), /^v1\./);
});

test("sharesForTicket: 404/500/Ausfall enden in available=false, nie in einer Ausnahme", async () => {
  assert.equal((await sharesForTicket("1", { secret: "s", fetchImpl: fakeFetch(() => json(404, {})) })).available, false);
  assert.equal((await sharesForTicket("1", { secret: "s", fetchImpl: fakeFetch(() => json(500, {})) })).available, false);
  const boom = await sharesForTicket("1", {
    secret: "s",
    fetchImpl: fakeFetch(() => {
      throw new Error("ECONNREFUSED");
    }),
  });
  assert.deepEqual(boom, { available: false, shares: [] });
});
