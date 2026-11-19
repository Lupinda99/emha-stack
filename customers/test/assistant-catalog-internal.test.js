// Sammel-Katalog serverseitig (Welle A, Nacharbeit P5): doku und tickets holen den Katalog ihres
// angemeldeten Nutzers bei GET /api/internal/assistant-catalog (Allowlist doku/tickets) über
// createCatalogClient aus client/assistant-handoff.js — nicht mehr aus dem Browser-Request.
// Ohne Netz: die Module antworten über ein fetch-Double, der Kundenstamm läuft auf Port 0.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createInternalConsoleRouter } = require("../console-api");
const { createCache } = require("../lib/console/cache");
const { matchRoute } = require("../lib/caller-auth");
const H = require("@emha/stack-core/assistant-handoff");

const act = (name, extra = {}) => ({
  name, title: `Titel ${name}`, description: `Beschreibung ${name}.`,
  params: { title: { type: "string", required: true, hint: "Titel" } },
  target: "/", permission: null, contexts: ["ticket"], ...extra,
});
const CATALOGS = { know: [act("create_entry")], labels: [act("print_label", { permission: "labels.drucken" })] };
const moduleFetch = async (url) => {
  const slug = /\/\/([a-z-]+):3000/.exec(String(url))[1];
  const actions = CATALOGS[slug];
  if (!actions) return new Response("{}", { status: 404 });
  return new Response(JSON.stringify({ app: slug, actions }), { headers: { "content-type": "application/json" } });
};
const headerUtf8 = (req, name) => {
  const v = req.header(name);
  return v ? Buffer.from(v, "latin1").toString("utf8") : "";
};

async function startCustomers() {
  const app = express();
  app.use("/api/internal", createInternalConsoleRouter({
    db: null, headerUtf8, secret: "fan", fetchImpl: moduleFetch, cache: createCache(), env: { DOMAIN: "beispiel.test" },
    permissionsFor: async () => ({ permissions: new Set() }),
  }));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test("Allowlist: den Sammel-Katalog holen nur doku und tickets", () => {
  const route = matchRoute("GET", "/assistant-catalog");
  assert.ok(route);
  assert.deepEqual(route.apps.sort(), ["doku", "tickets"]);
});

test("Interne Route: Katalog nach Gruppen und Rechten des genannten Nutzers, ohne Nutzer leer", async () => {
  const { server, url } = await startCustomers();
  try {
    const ask = async (headers) => (await fetch(`${url}/api/internal/assistant-catalog`, { headers })).json();
    const none = await ask({});
    assert.deepEqual(none, { catalog: [], degraded: [] });
    const know = await ask({ "X-Console-Actor": "b.keller", "X-Console-Groups": "tool-know|tool-labels" });
    const apps = know.catalog.map((e) => `${e.app}:${e.actions.map((a) => a.name).join(",")}`).sort();
    assert.deepEqual(apps, ["customers:open_customer", "know:create_entry"], "labels.drucken fehlt → keine labels-Aktion, kein Kunde anlegen");
    assert.equal(know.catalog.find((e) => e.app === "know").host, "know.beispiel.test");
  } finally {
    server.close();
  }
});

test("createCatalogClient: Nutzer als X-Console-Actor (UTF-8 als Latin-1), Übergangs-Geheimnis, geprüft, je Nutzer gecacht", async () => {
  const calls = [];
  let now = 1000;
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, redirect: init.redirect });
    const evil = { app: "evil", actions: [act("x")] };
    return new Response(JSON.stringify({ catalog: [{ app: "know", label: "Wissen", host: "know.x", actions: [act("create_entry"), { name: "BAD NAME" }] }, evil] }), { status: 200 });
  };
  const client = H.createCatalogClient({ app: "tickets", env: require("@emha/stack-core/service-auth-testkit").envFor("tickets", { CUSTOMERS_URL: "http://customers:3000/" }), fetchImpl, now: () => now, log: { warn() {} } });
  const a = await client.forUser("łukasz", ["tool-know", "admins"]);
  assert.deepEqual(a.map((e) => e.app), ["know"], "unbekannte App und kaputte Aktion fallen weg");
  assert.deepEqual(a[0].actions.map((x) => x.name), ["create_entry"]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://customers:3000/api/internal/assistant-catalog");
  assert.equal(Buffer.from(calls[0].headers["X-Console-Actor"], "latin1").toString("utf8"), "łukasz");
  assert.equal(calls[0].headers["X-Console-Groups"], "admins|tool-know");
  assert.match(String(calls[0].headers["X-Service-Token"] || calls[0].headers["x-service-token"] || ""), /^v1\./);
  assert.equal(calls[0].redirect, "manual");
  await client.forUser("łukasz", ["admins", "tool-know"]);
  assert.equal(calls.length, 1, "gleicher Nutzer, gleiche Gruppen → Zwischenspeicher");
  await client.forUser("b.keller", ["tool-know"]);
  assert.equal(calls.length, 2, "anderer Nutzer → eigener Aufruf");
  now += H.CATALOG_TTL_MS + 1;
  await client.forUser("łukasz", ["admins", "tool-know"]);
  assert.equal(calls.length, 3, "nach Ablauf neu geholt");
  assert.deepEqual(await client.forUser("", ["admins"]), [], "ohne Nutzer kein Aufruf");
  assert.equal(calls.length, 3);
});

test("createCatalogClient: Fehler heißt keine Fremd-Aktionen (letzter Stand, sonst leer), wirft nie", async () => {
  let fail = false;
  let now = 0;
  const fetchImpl = async () => {
    if (fail) throw new Error("ECONNREFUSED");
    return new Response(JSON.stringify({ catalog: [{ app: "know", actions: [act("create_entry")] }] }), { status: 200 });
  };
  const client = H.createCatalogClient({ app: "doku", env: {}, fetchImpl, now: () => now, log: { warn() {} } });
  assert.equal((await client.forUser("a", [])).length, 1);
  fail = true;
  now += H.CATALOG_TTL_MS + 1;
  assert.equal((await client.forUser("a", [])).length, 1, "abgelaufener Stand bleibt, solange customers fehlt");
  assert.deepEqual(await client.forUser("b", []), [], "ohne Stand: leer");
  const broken = H.createCatalogClient({ app: "doku", env: {}, fetchImpl: async () => new Response("kaputt", { status: 200 }), log: { warn() {} } });
  assert.deepEqual(await broken.forUser("a", []), []);
  const denied = H.createCatalogClient({ app: "doku", env: {}, fetchImpl: async () => new Response("", { status: 403 }), log: { warn() {} } });
  assert.deepEqual(await denied.forUser("a", []), []);
});
