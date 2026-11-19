// Geräteliste aus doku und Wissensvorschläge aus know — beide mit gemocktem fetch, ohne Netz.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test } = require("node:test");
const assert = require("node:assert/strict");

const dokuDevices = require("../lib/doku-devices");
const knowSearch = require("../lib/know-search");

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

// --- doku: Geräte ------------------------------------------------------------------------------

test("Geräte: ohne Secret und ohne central_id wird gar nicht erst gefragt", async () => {
  const impl = fakeFetch(() => json(200, { devices: [] }));
  await require("@emha/stack-core/service-auth-testkit").without("tickets", async () => { assert.equal((await dokuDevices.fetchDevices("c-1", { secret: "", fetchImpl: impl })).reason, "kein-secret"); });
  assert.equal((await dokuDevices.fetchDevices(null, { secret: "s3cret", fetchImpl: impl })).reason, "keine-central-id");
  assert.equal(impl.calls.length, 0, "es darf kein Aufruf hinausgehen");
});

test("Geräte: richtiger Pfad, richtiger Header, Ergebnis auf die eigene Form gebracht", async () => {
  const impl = fakeFetch(() => json(200, { devices: [{ id: 42, name: "SW-01", type: "switch", rackName: "Rack A" }, { name: "ohne Kennung" }] }));
  const r = await dokuDevices.fetchDevices("c-7", { secret: "s3cret", fetchImpl: impl, baseUrl: "http://doku:3000/" });
  assert.equal(r.available, true);
  assert.equal(impl.calls[0].url, "http://doku:3000/api/internal/customers/c-7/devices");
  assert.match(String(impl.calls[0].options.headers["X-Service-Token"] || impl.calls[0].options.headers["x-service-token"] || ""), /^v1\./);
  assert.equal(impl.calls[0].options.headers["X-Origin-App"], undefined);
  assert.equal(r.devices.length, 1, "ein Gerät ohne Kennung ist unbrauchbar und fliegt raus");
  // Kein `key` in der Antwort (ältere doku-Fassung ohne Geräteakte, Paket T 2026-09-24): key/source
  // bleiben null, statt zu crashen — sanitizeRef fängt das beim Speichern über normalizeKey auf.
  assert.deepEqual(r.devices[0], {
    app: "doku", customerCentralId: "c-7", deviceId: "42", key: null, source: null,
    name: "SW-01", type: "switch", location: "Rack A", url: null,
  });
});

test("Geräte: `key`/`source` aus doku (Geräteakte) werden durchgereicht", async () => {
  const impl = fakeFetch(() => json(200, { devices: [{ id: 5, key: "r5", source: "rack", name: "Switch-Keller" }] }));
  const r = await dokuDevices.fetchDevices("c-7", { secret: "s3cret", fetchImpl: impl });
  assert.equal(r.devices[0].key, "r5");
  assert.equal(r.devices[0].source, "rack");
});

test("Geräte: 404, Fehlerstatus und Ausfall enden in available=false statt in einer Ausnahme", async () => {
  assert.equal((await dokuDevices.fetchDevices("c-1", { secret: "s", fetchImpl: fakeFetch(() => json(404, {})) })).reason, "nicht-gefunden");
  assert.equal((await dokuDevices.fetchDevices("c-1", { secret: "s", fetchImpl: fakeFetch(() => json(500, {})) })).reason, "http-500");
  const boom = await dokuDevices.fetchDevices("c-1", { secret: "s", fetchImpl: fakeFetch(() => { throw new Error("connect ECONNREFUSED"); }) });
  assert.equal(boom.available, false);
  assert.equal(boom.reason, "nicht-erreichbar");
  assert.deepEqual(boom.devices, []);
});

test("Gerätereferenz: nur vollständige Referenzen werden übernommen", () => {
  assert.equal(dokuDevices.sanitizeRef(null), null);
  assert.ok(dokuDevices.sanitizeRef("kaputt").error);
  assert.ok(dokuDevices.sanitizeRef({ deviceId: "1" }).error);
  assert.ok(dokuDevices.sanitizeRef({ deviceId: "1", customerCentralId: "c-1" }).error);
  // Ohne `key` (altes Ticket oder alte doku-Fassung): fällt auf g<deviceId> zurück — bis zur
  // Geräteakte war deviceId ausschließlich general_devices.id.
  const ok = dokuDevices.sanitizeRef({ deviceId: 1, customerCentralId: "c-1", name: " SW-01 ", app: "boeswillig", extra: "wird verworfen" });
  assert.deepEqual(ok.value, { app: "doku", customerCentralId: "c-1", deviceId: "1", name: "SW-01", key: "g1", source: "general" });
});

test("Gerätereferenz: `key` eines Schrankgeräts (r<id>) bleibt erhalten, source wird daraus abgeleitet", () => {
  const ok = dokuDevices.sanitizeRef({ deviceId: "5", customerCentralId: "c-1", name: "Switch-Keller", key: "r5" });
  assert.deepEqual(ok.value, { app: "doku", customerCentralId: "c-1", deviceId: "5", name: "Switch-Keller", key: "r5", source: "rack" });
});

test("Gerätereferenz: ein ungültiger key (weder g<n> noch r<n>) fällt auf g<deviceId> zurück", () => {
  const ok = dokuDevices.sanitizeRef({ deviceId: "9", customerCentralId: "c-1", name: "Alt", key: "unsinn" });
  assert.equal(ok.value.key, "g9");
});

test("normalizeKey: g<n>/r<n> unverändert (auch großgeschrieben), sonst g<deviceId>", () => {
  assert.equal(dokuDevices.normalizeKey("g7", "99"), "g7");
  assert.equal(dokuDevices.normalizeKey("R3", "99"), "r3");
  assert.equal(dokuDevices.normalizeKey("", "99"), "g99");
  assert.equal(dokuDevices.normalizeKey(undefined, "99"), "g99");
});

// --- know: Wissensvorschläge ---------------------------------------------------------------------

test("Wissen: Suchbegriff wird kodiert, höchstens fünf Treffer kommen zurück", async () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ id: i, title: `Eintrag ${i}`, url: `https://know.example/e/${i}` }));
  const impl = fakeFetch(() => json(200, { items: many }));
  const r = await knowSearch.search("Drucker & Scanner", { secret: "s3cret", fetchImpl: impl });
  assert.equal(r.available, true);
  assert.equal(impl.calls[0].url, "http://know:3000/api/internal/search?q=Drucker%20%26%20Scanner");
  assert.match(String(impl.calls[0].options.headers["X-Service-Token"] || impl.calls[0].options.headers["x-service-token"] || ""), /^v1\./);
  assert.equal(r.items.length, 5);
  assert.deepEqual(r.items[0], { id: "0", title: "Eintrag 0", url: "https://know.example/e/0" });
});

test("Wissen: 404 (know hat den Endpunkt noch nicht) blendet den Kasten aus, leere Suche fragt nicht", async () => {
  const impl404 = fakeFetch(() => json(404, {}));
  const r = await knowSearch.search("irgendwas", { secret: "s", fetchImpl: impl404 });
  assert.equal(r.available, false);
  assert.equal(r.reason, "nicht-gefunden");
  const empty = fakeFetch(() => json(200, { items: [] }));
  const none = await knowSearch.search("   ", { secret: "s", fetchImpl: empty });
  assert.equal(none.available, true);
  assert.deepEqual(none.items, []);
  assert.equal(empty.calls.length, 0);
});

test("Wissen: ohne Secret und bei Ausfall bleibt es still", async () => {
  await require("@emha/stack-core/service-auth-testkit").without("tickets", async () => { assert.equal((await knowSearch.search("x", { secret: "", fetchImpl: fakeFetch(() => json(200, {})) })).reason, "kein-secret"); });
  const boom = await knowSearch.search("x", { secret: "s", fetchImpl: fakeFetch(() => { throw new Error("down"); }) });
  assert.equal(boom.available, false);
  assert.deepEqual(boom.items, []);
});
