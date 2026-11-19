// Zuständigen-Auswahl (Nutzermeldung 2026-09-29: nur der Angemeldete wurde angeboten): /api/staff
// liefert die aktiven Benutzer aus Authentik (über settings), ergänzt um vergebene Zuständige.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen } = require("./helper");

setup("customers-staff-");
const { createApp } = require("../server");
const { createStaffDirectory, mergeStaff } = require("../lib/staff-directory");

let server;
let base = "";
const call = caller(() => base);
let answer = { users: [{ username: "b.keller", name: "Bernd Keller" }, { username: "a.adler", name: "Anna Adler" }] };
const staffDirectory = { list: async () => (answer ? answer.users : null) };

before(async () => {
  server = await listen(createApp({ staffDirectory }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("/api/staff: Authentik-Benutzer plus vergebene Zuständige, sortiert nach Name", async () => {
  await call("POST", "/api/customers", { body: { name: "Zuständig Test GmbH", owner: "x.ehemalig" } });
  const r = await call("GET", "/api/staff");
  assert.equal(r.status, 200);
  assert.equal(r.data.directory, true);
  const names = r.data.staff.map((s) => s.username);
  assert.ok(names.includes("a.adler") && names.includes("b.keller") && names.includes("x.ehemalig"), JSON.stringify(names));
  assert.ok(names.indexOf("a.adler") < names.indexOf("b.keller"));
  assert.equal(r.data.staff.find((s) => s.username === "x.ehemalig").inDirectory, false);
});

test("/api/staff: settings nicht erreichbar → directory false, bekannte Namen bleiben", async () => {
  answer = null;
  const r = await call("GET", "/api/staff");
  assert.equal(r.data.directory, false);
  assert.ok(r.data.staff.some((s) => s.username === "x.ehemalig"));
});

test("mergeStaff: keine Doppelten, Angemeldeter ergänzt", () => {
  const list = mergeStaff([{ username: "a", name: "Anna" }], ["a", "b"], { username: "c", name: "Chris" });
  assert.deepEqual(list.map((u) => u.username), ["a", "b", "c"]);
});

test("createStaffDirectory: ohne Anbindung null, Antwort gefiltert und zwischengespeichert", async () => {
  const kit = require("@emha/stack-core/service-auth-testkit");
  await kit.without("customers", async () => { assert.equal(await createStaffDirectory().list(), null); });
  assert.equal(await createStaffDirectory().list(), null, "settings abgeschaltet (SERVICE_OFF) → null");
  kit.on("customers", "settings");
  let calls = 0;
  const fetchImpl = async (url, opts) => {
    calls++;
    assert.match(String(url), /\/api\/internal\/users$/);
    assert.match(String(opts.headers["X-Service-Token"] || opts.headers["x-service-token"] || ""), /^v1\./);
    return new Response(JSON.stringify({ users: [{ username: "a", name: "A" }, { username: "", name: "leer" }, { username: "d", active: false }] }), { status: 200 });
  };
  const dir = createStaffDirectory({ url: "http://settings:3000/", fetchImpl });
  assert.deepEqual(await dir.list(), [{ username: "a", name: "A" }]);
  await dir.list();
  assert.equal(calls, 1);
  const down = createStaffDirectory({ fetchImpl: async () => { throw new Error("weg"); } });
  assert.equal(await down.list(), null);
  kit.off("customers", "settings");
});
