// Bundesland der Feiertags-Vorbelegung: kommt aus settings › Unternehmen (stack-company, Feld
// calendar.state). Ohne Stand gilt die Vorgabe des Kalenders (BW), ein früher geholter Stand
// überlebt einen Neustart (Datei im Bibliotheks-Volume), ein Ausfall von settings ändert nichts.
//
// SPEAK_LIBRARY_DIR/INTERNAL_SECRET müssen VOR dem require("../server") gesetzt sein.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "speak-holiday-default-"));
process.env.SPEAK_LIBRARY_DIR = DIR;
process.env.INTERNAL_SECRET = "test";
process.env.SETTINGS_URL = "http://127.0.0.1:1"; // nie erreichbar: Ausfall von settings
require("@emha/stack-core/service-auth-testkit").off("speak", "customers", "settings");
delete process.env.CUSTOMERS_URL;

const { app } = require("../server");
const { createCompanySource } = require("@emha/stack-core/stack-company");

let server;
let base;
before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const states = async () => (await fetch(`${base}/api/holiday-states`, { headers: { "X-Internal-Auth": "test" } })).json();

test("ohne Stand aus settings gilt die Vorgabe BW, die Liste bleibt vollständig", async () => {
  const body = await states();
  assert.equal(body.defaultState, "BW");
  assert.equal(body.items.length, 16);
});

test("Stand aus settings bestimmt das vorbelegte Bundesland, Ausfall von settings behält ihn", async () => {
  app.companySource.set({ at: Date.now(), calendar: { state: "BY" } });
  assert.equal((await states()).defaultState, "BY");
  const r = await app.companySource.refresh(); // settings nicht erreichbar
  assert.equal(r.ok, false);
  assert.equal((await states()).defaultState, "BY", "letzter Stand bleibt gültig");
});

test("unbekanntes Bundesland im Stand fällt auf die Vorgabe zurück", async () => {
  app.companySource.set({ at: Date.now(), calendar: { state: "XX" } });
  assert.equal((await states()).defaultState, "BW");
});

test("der Stand liegt als Datei im Volume und wird nach einem Neustart wieder gelesen", () => {
  app.companySource.set({ at: Date.now(), calendar: { state: "SN" } });
  const file = path.join(DIR, "company-snapshot.json");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).calendar.state, "SN");
  const fresh = createCompanySource({ app: "speak", store: { load: () => JSON.parse(fs.readFileSync(file, "utf8")), save() {} } });
  assert.equal(fresh.current().calendar.state, "SN");
});
