// Live-Befund Welle B: „Offene Alarme" und „RMM-Abdeckung" der Doku-Kachel nur mit dem Recht
// „RMM ansehen" (rmm.view) — gefiltert schon in GET /api/customers/:id/cockpit, nicht erst im Browser.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-cockpit-rmm-");
const { ALL_KEYS } = require("../lib/stack-perms");

// Attrappe settings: b.keller hat jedes Recht außer rmm.view.
const settings = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ roles: ["techniker"], permissions: ALL_KEYS.filter((k) => k !== "rmm.view") }));
});

const DOKU_ITEMS = [
  { kind: "count", label: "Geräte", value: 4, url: "https://doku.example/#/geraet" },
  { kind: "alarm", label: "Offene Alarme", value: 2, url: "https://doku.example/#/alarme", severity: "warning" },
  { kind: "count", label: "RMM-Abdeckung", value: "3/4 Geräte · 1 ohne Agent", url: "https://doku.example/#/rmm/abgleich" },
];
let server;
let base = "";
const call = caller(() => base);

before(async () => {
  await new Promise((r) => settings.listen(0, "127.0.0.1", r));
  process.env.SETTINGS_PERMS_SECRET = "perms-secret";
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  const { createApp } = require("../server");
  const fakeFetch = async (url) => {
    if (String(url).includes("//doku:")) return new Response(JSON.stringify({ items: DOKU_ITEMS }), { headers: { "content-type": "application/json" } });
    if (String(url).startsWith(process.env.SETTINGS_URL)) return globalThis.fetch(url);
    return new Response("{}", { status: 404 });
  };
  server = await listen(createApp({ fetch: fakeFetch, cockpitApps: [{ slug: "doku", label: "Dokumentation" }], cockpitTimeoutMs: 500 }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  settings.close();
  delete process.env.SETTINGS_PERMS_SECRET;
  delete process.env.SETTINGS_URL;
});

test("ohne rmm.view fehlen Offene Alarme und RMM-Abdeckung in der Antwort, mit Recht sind sie da", async () => {
  const customer = (await call("POST", "/api/customers", { body: { name: "Rmmfilter GmbH" }, headers: AUTH })).data.customer;
  const labels = (r) => r.data.apps.find((a) => a.slug === "doku").items.map((i) => i.label);
  const admin = await call("GET", `/api/customers/${customer.id}/cockpit`, { headers: AUTH });
  assert.equal(admin.status, 200);
  assert.deepEqual(labels(admin), ["Geräte", "Offene Alarme", "RMM-Abdeckung"]);
  // Mitglied von tool-doku (sonst fehlt die Doku-Kachel ganz), aber ohne Recht rmm.view.
  const user = await call("GET", `/api/customers/${customer.id}/cockpit`, { headers: { ...USER, "X-Authentik-Groups": "tool-customers|tool-doku" } });
  assert.equal(user.status, 200);
  assert.deepEqual(labels(user), ["Geräte"], "nur ohne RMM-Zeilen");
  const again = await call("GET", `/api/customers/${customer.id}/cockpit`, { headers: AUTH });
  assert.deepEqual(labels(again), ["Geräte", "Offene Alarme", "RMM-Abdeckung"], "Zwischenspeicher bleibt unverändert");
});
