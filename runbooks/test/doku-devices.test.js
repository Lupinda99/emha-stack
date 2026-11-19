"use strict";
require("@emha/stack-core/service-auth-testkit").install("runbooks", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
// lib/doku-devices.js (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2) — Kopie der
// Leseseite von tickets/lib/doku-devices.js, hier nur fetchDevices/cleanDevice.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fetchDevices, cleanDevice } = require("../lib/doku-devices");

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

test("fetchDevices: ohne Secret oder ohne centralId wird gar nicht erst gefragt", async () => {
  const impl = fakeFetch(() => json(200, { devices: [] }));
  await require("@emha/stack-core/service-auth-testkit").without("runbooks", async () => { assert.deepEqual(await fetchDevices("c-1", { secret: "", fetchImpl: impl }), { available: false, reason: "kein-secret", devices: [] }); });
  assert.deepEqual(await fetchDevices(null, { secret: "s", fetchImpl: impl }), { available: false, reason: "keine-central-id", devices: [] });
  assert.equal(impl.calls.length, 0);
});

test("fetchDevices: richtiger Pfad, richtige Header, Geräte bereinigt durchgereicht", async () => {
  const impl = fakeFetch(() =>
    json(200, { devices: [{ id: 5, key: "g5", name: "Fileserver", rackName: "Schrank 1" }, { id: "no-key" }] })
  );
  const r = await fetchDevices("c-7", { baseUrl: "http://doku:3000", secret: "s3cret", fetchImpl: impl });
  assert.equal(r.available, true);
  assert.equal(r.devices.length, 2);
  assert.equal(r.devices[0].key, "g5");
  assert.equal(r.devices[0].name, "Fileserver");
  assert.equal(r.devices[0].location, "Schrank 1");
  assert.equal(r.devices[1].key, "gno-key", "ohne key fällt cleanDevice auf g<id> zurück");
  assert.equal(impl.calls[0].url, "http://doku:3000/api/internal/customers/c-7/devices");
  assert.match(String(impl.calls[0].options.headers["X-Service-Token"] || impl.calls[0].options.headers["x-service-token"] || ""), /^v1\./);
});

test("fetchDevices: `items` statt `devices` wird ebenfalls gelesen (ältere doku-Fassung)", async () => {
  const impl = fakeFetch(() => json(200, { items: [{ id: 2, name: "PC-02" }] }));
  const r = await fetchDevices("c-1", { secret: "s", fetchImpl: impl });
  assert.equal(r.devices.length, 1);
  assert.equal(r.devices[0].name, "PC-02");
});

test("fetchDevices: 404/500/Ausfall enden in available=false, nie in einer Ausnahme", async () => {
  assert.equal((await fetchDevices("c", { secret: "s", fetchImpl: fakeFetch(() => json(404, {})) })).available, false);
  assert.equal((await fetchDevices("c", { secret: "s", fetchImpl: fakeFetch(() => json(500, {})) })).available, false);
  const boom = await fetchDevices("c", {
    secret: "s",
    fetchImpl: fakeFetch(() => {
      throw new Error("ECONNREFUSED");
    }),
  });
  assert.equal(boom.available, false);
  assert.deepEqual(boom.devices, []);
});

test("cleanDevice: ohne id gibt es kein Gerät", () => {
  assert.equal(cleanDevice({ name: "x" }), null);
  assert.equal(cleanDevice(null), null);
});
