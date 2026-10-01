// GET /api/console/assistant-catalog (Paket P5): dieselbe Tür wie die übrigen Console-Routen
// (drittes Geheimnis, Mengenbremse je Nutzer), Rechtefilter nach Gruppen und Rechten.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-assistant-api-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");

const CONSOLE = { ...AUTH, "X-Console-Auth": "console-geheim" };
const AZUBI = {
  "X-Internal-Auth": "test",
  "X-Console-Auth": "console-geheim",
  "X-Authentik-Username": "l.lehrling",
  "X-Authentik-Name": "Lena Lehrling",
  "X-Authentik-Email": "l.lehrling@example",
  "X-Authentik-Groups": "tool-lookup",
};

const act = (name, extra = {}) => ({
  name, title: `Titel ${name}`, description: `Beschreibung ${name}.`,
  params: { title: { type: "string", required: true, hint: "Titel" } },
  target: "/", permission: null, contexts: ["ticket"], ...extra,
});
const CATALOGS = {
  know: [act("create_entry", { permission: "know.schreiben" })],
  tickets: [act("create_ticket", { permission: "tickets.anlegen", target: "/#/new" })],
};
const asked = [];
const fakeFetch = async (url) => {
  asked.push(String(url));
  const slug = /\/\/([a-z-]+):3000/.exec(String(url))[1];
  const actions = CATALOGS[slug];
  if (!actions) return new Response("{}", { status: 404 });
  return new Response(JSON.stringify({ app: slug, actions }), { headers: { "content-type": "application/json" } });
};

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp({ fetch: fakeFetch, consoleTimeoutMs: 200 }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("Ohne X-Console-Auth: 401, auch mit gültigem Kundenstamm-Secret", async () => {
  const r = await call("GET", "/api/console/assistant-catalog", { headers: AUTH });
  assert.equal(r.status, 401);
});

test("Admin bekommt Kataloge mit App, Host und Aktionen", async () => {
  const r = await call("GET", "/api/console/assistant-catalog", { headers: CONSOLE });
  assert.equal(r.status, 200);
  const byApp = Object.fromEntries(r.data.catalog.map((e) => [e.app, e]));
  assert.equal(byApp.know.host, "know.beispiel.test");
  assert.equal(byApp.know.actions[0].name, "create_entry");
  assert.equal(byApp.tickets.actions[0].target, "/#/new");
  assert.equal(byApp.customers.actions.length, 2, "der Kundenstamm führt seine Aktionen lokal");
  assert.ok(Array.isArray(r.data.degraded));
  assert.ok(!asked.some((u) => u.includes("//customers:")), "customers fragt sich nicht selbst über das Netz");
});

test("Nutzer ohne Gruppe tool-know sieht know nicht, ohne dass die App gefragt wird", async () => {
  asked.length = 0;
  const r = await call("GET", "/api/console/assistant-catalog", { headers: AZUBI });
  assert.equal(r.status, 200);
  assert.ok(!r.data.catalog.some((e) => e.app === "know"));
  assert.ok(!asked.some((u) => u.includes("//know:")));
  assert.ok(r.data.catalog.some((e) => e.app === "tickets"), "tickets ist offen, Standardrecht tickets.anlegen");
});

test("Mengenbremse: nach 30 Anfragen je Minute und Nutzer antwortet die Route mit 429", async () => {
  const headers = { ...AZUBI, "X-Authentik-Username": "v.vielklicker" };
  let last = 0;
  for (let i = 0; i < 31; i++) last = (await call("GET", "/api/console/assistant-catalog", { headers })).status;
  assert.equal(last, 429);
});
