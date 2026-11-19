// Live-Befund Welle B: „Offene Alarme" und „RMM-Abdeckung" der Doku-Kachel nur mit dem Recht
// „RMM ansehen" (rmm.view) — gefiltert schon in GET /api/customers/:id/cockpit, nicht erst im Browser.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-cockpit-rmm-");
const { ALL_KEYS } = require("@emha/stack-core/stack-perms");

// Attrappe settings: b.keller hat jedes Recht außer rmm.view, c.rmm jedes Recht (ohne Admin zu sein).
const settings = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  const user = new URL(req.url, "http://settings").searchParams.get("user");
  res.end(JSON.stringify({ roles: ["techniker"], permissions: user === "c.rmm" ? ALL_KEYS : ALL_KEYS.filter((k) => k !== "rmm.view") }));
});
const RMM_USER = { ...USER, "X-Authentik-Username": "c.rmm", "X-Authentik-Name": "Carla Rmm", "X-Authentik-Groups": "tool-customers|tool-doku" };

// Gesundheitsscore (Paket D1) und Grundschutz (Paket G2) lesen in doku nur mit rmm.view — ihre Kacheln
// gehören genauso wenig in die Antwort für jemanden ohne dieses Recht (Review Welle G).
// „Geräte“ ist frei sichtbar, zählt aber in der vollen Fassung die Geräte mit offenen RMM-Alarmen mit (Welle J): `value`/
// `severity` sind die freie Fassung, `withPerm` die für rmm.view.
const DOKU_ITEMS = [
  { kind: "count", label: "Geräte", value: 4, url: "https://doku.example/#/geraet", withPerm: { perm: "rmm.view", value: "4, davon 2 mit Problemen", severity: "warning" } },
  { kind: "alarm", label: "Offene Alarme", value: 2, url: "https://doku.example/#/alarme", severity: "warning" },
  { kind: "count", label: "RMM-Abdeckung", value: "3/4 Geräte · 1 ohne Agent", url: "https://doku.example/#/rmm/abgleich" },
  { kind: "count", label: "Gesundheitsscore", value: "72 · ausreichend", url: "https://doku.example/#/kunden/1/rmm" },
  { kind: "count", label: "Grundschutz", value: "80 % · 1 Abweichung hoch", url: "https://doku.example/#/grundschutz", severity: "warning" },
];
const RMM_LABELS = ["Geräte", "Offene Alarme", "RMM-Abdeckung", "Gesundheitsscore", "Grundschutz"];
let server;
let base = "";
const call = caller(() => base);

before(async () => {
  await new Promise((r) => settings.listen(0, "127.0.0.1", r));
  require("@emha/stack-core/service-auth-testkit").on("customers", "settings");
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
  require("@emha/stack-core/service-auth-testkit").off("customers", "settings");
  delete process.env.SETTINGS_URL;
});

test("ohne rmm.view fehlen Offene Alarme, RMM-Abdeckung, Gesundheitsscore und Grundschutz in der Antwort, mit Recht sind sie da", async () => {
  const customer = (await call("POST", "/api/customers", { body: { name: "Rmmfilter GmbH" }, headers: AUTH })).data.customer;
  const labels = (r) => r.data.apps.find((a) => a.slug === "doku").items.map((i) => i.label);
  const admin = await call("GET", `/api/customers/${customer.id}/cockpit`, { headers: AUTH });
  assert.equal(admin.status, 200);
  assert.deepEqual(labels(admin), RMM_LABELS);
  // Mitglied von tool-doku (sonst fehlt die Doku-Kachel ganz), aber ohne Recht rmm.view.
  const user = await call("GET", `/api/customers/${customer.id}/cockpit`, { headers: { ...USER, "X-Authentik-Groups": "tool-customers|tool-doku" } });
  assert.equal(user.status, 200);
  assert.deepEqual(labels(user), ["Geräte"], "nur ohne RMM-Zeilen");
  const again = await call("GET", `/api/customers/${customer.id}/cockpit`, { headers: AUTH });
  assert.deepEqual(labels(again), RMM_LABELS, "Zwischenspeicher bleibt unverändert");
});

// Nachbesserung Welle J (Befund 2): „Geräte … davon n mit Problemen“ zählte offene RMM-Alarme – für Konten ohne rmm.view
// stand diese RMM-Zahl in der Kachel (Kundenakte › Überblick › Risiken). Ohne das Recht: nur die freie Fassung, ohne die
// Zahl; mit dem Recht (auch ohne Admin) unverändert „davon n mit Problemen“.
test("Geräte-Kachel: ohne rmm.view keine RMM-Zählung, mit rmm.view (Admin und Nicht-Admin) die volle Fassung – withPerm verlässt den Kundenstamm nie", async () => {
  const customer = (await call("POST", "/api/customers", { body: { name: "Gerätezahl GmbH" }, headers: AUTH })).data.customer;
  const geraete = (r) => r.data.apps.find((a) => a.slug === "doku").items.find((i) => i.label === "Geräte");
  const get = (headers) => call("GET", `/api/customers/${customer.id}/cockpit`, { headers });

  const ohne = await get({ ...USER, "X-Authentik-Groups": "tool-customers|tool-doku" });
  assert.equal(ohne.status, 200);
  assert.equal(geraete(ohne).value, 4, "freie Fassung: die nackte Zahl");
  assert.equal(geraete(ohne).severity, undefined, "kein Warnton aus der RMM-Zahl");
  assert.ok(!ohne.text.includes("Problemen"), "keine RMM-Zählung in der Antwort");
  assert.ok(!ohne.text.includes("withPerm"), "die zweite Fassung verlässt den Kundenstamm nicht");

  const mit = await get(RMM_USER);
  assert.equal(geraete(mit).value, "4, davon 2 mit Problemen");
  assert.equal(geraete(mit).severity, "warning");
  assert.ok(!mit.text.includes("withPerm"), "auch mit Recht kein Rohfeld in der Antwort");
  assert.equal(geraete(mit).perm, undefined);

  const admin = await get(AUTH);
  assert.equal(geraete(admin).value, "4, davon 2 mit Problemen", "Admins sehen alles");
  assert.equal(geraete(admin).severity, "warning");
  assert.ok(!admin.text.includes("withPerm"));

  // Der Zwischenspeicher gilt für den nächsten Aufrufer unverändert: dieselbe Reihenfolge noch einmal, andersherum.
  const again = await get({ ...USER, "X-Authentik-Groups": "tool-customers|tool-doku" });
  assert.equal(geraete(again).value, 4);
  const mitAgain = await get(RMM_USER);
  assert.equal(geraete(mitAgain).value, "4, davon 2 mit Problemen");
});
