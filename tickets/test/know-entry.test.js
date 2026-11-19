// lib/know-entry.js mit gemocktem fetch, ohne Netz -- gleiche Bauart wie test/integrations.test.js
// (dokuDevices/knowSearch), aber hier ein SCHREIBENDER Aufruf: Fehler kommen als { ok: false, ... }
// zurück, damit die Route sie dem Nutzer melden kann statt sie wie bei den Vorschlagskästen still
// zu schlucken.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test } = require("node:test");
const assert = require("node:assert/strict");
const knowEntry = require("../lib/know-entry");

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

test("ohne Secret wird gar nicht erst gefragt", () => require("@emha/stack-core/service-auth-testkit").without("tickets", async () => {
  const impl = fakeFetch(() => json(200, {}));
  const r = await knowEntry.createFromTicket({ title: "x" }, { secret: "", fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "kein-secret");
  assert.equal(impl.calls.length, 0);
}));

test("richtiger Pfad, richtige Header, Body als JSON, UTF-8-Name im X-Asked-By-Header lesbar zurückkodiert", async () => {
  const impl = fakeFetch(() => json(200, { entry: { id: 42, title: "3CX – Trunk down", url: "https://know.example/?entry=42" } }));
  const r = await knowEntry.createFromTicket(
    { title: "3CX – Trunk down", description: "d", comments: [] },
    { baseUrl: "http://know:3000/", secret: "s3cret", fetchImpl: impl, askedBy: "Bärbel Müller" }
  );
  assert.equal(r.ok, true);
  assert.deepEqual(r.entry, { id: 42, title: "3CX – Trunk down", url: "https://know.example/?entry=42" });
  const call = impl.calls[0];
  assert.equal(call.url, "http://know:3000/api/internal/entries/from-ticket");
  assert.equal(call.options.method, "POST");
  assert.match(String(call.options.headers["X-Service-Token"] || call.options.headers["x-service-token"] || ""), /^v1\./);
  assert.equal(call.options.headers["X-Origin-App"], undefined);
  // Der Header selbst ist latin1-kodiertes UTF-8 (siehe headerUtf8() auf der Empfangsseite) --
  // zurückdekodiert muss wieder der Originalname herauskommen.
  assert.equal(Buffer.from(call.options.headers["X-Asked-By"], "latin1").toString("utf8"), "Bärbel Müller");
  assert.deepEqual(JSON.parse(call.options.body), { title: "3CX – Trunk down", description: "d", comments: [] });
});

test("404 (know kennt den Pfad noch nicht), Fehlerstatus mit Server-Meldung, kaputte Antwort", async () => {
  assert.equal((await knowEntry.createFromTicket({ title: "x" }, { secret: "s", fetchImpl: fakeFetch(() => json(404, {})) })).reason, "nicht-gefunden");
  const bad = await knowEntry.createFromTicket({ title: "x" }, { secret: "s", fetchImpl: fakeFetch(() => json(400, { error: "title fehlt" })) });
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "http-400");
  assert.equal(bad.error, "title fehlt");
  const kaputt = await knowEntry.createFromTicket({ title: "x" }, { secret: "s", fetchImpl: fakeFetch(() => json(200, { entry: {} })) });
  assert.equal(kaputt.reason, "kaputte-antwort");
});

test("Zeitüberschreitung und Ausfall enden in ok=false statt in einer Ausnahme", async () => {
  // Statt eine echte Hänge-Anfrage abzuwarten: eine Anfrage, die nur auf signal.abort reagiert --
  // genau das, was der echte fetch bei einer Zeitüberschreitung tut (AbortController.abort()).
  const controllerAware = async (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
  });
  const r = await knowEntry.createFromTicket({ title: "x" }, { secret: "s", fetchImpl: controllerAware, timeoutMs: 10 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, "zeitueberschreitung");

  const boom = await knowEntry.createFromTicket({ title: "x" }, { secret: "s", fetchImpl: fakeFetch(() => { throw new Error("connect ECONNREFUSED"); }) });
  assert.equal(boom.ok, false);
  assert.equal(boom.reason, "nicht-erreichbar");
});
