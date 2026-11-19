// Sammel-Katalog des Assistenten (Paket P5, lib/console/assistant-catalog.js): Fan-out an
// GET /api/internal/assistant-catalog, Rechtefilter nach Gruppen UND Rechten (stack-perms), 5 min
// Cache, misstrauisches Lesen der Antworten. Alles ohne Netz und ohne Datenbank.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { assistantCatalog, TTL_MS } = require("../lib/console/assistant-catalog");
const { createCache } = require("../lib/console/cache");
const { MODULES } = require("../lib/console/modules");

const ENV = { DOMAIN: "beispiel.test" };
const act = (name, extra = {}) => ({
  name, title: `Titel ${name}`, description: `Beschreibung ${name}.`,
  params: { title: { type: "string", required: true, hint: "Titel" } },
  target: "/", permission: null, contexts: ["ticket"], ...extra,
});
const CATALOGS = {
  know: [act("create_entry", { permission: "know.schreiben" })],
  tickets: [act("create_ticket", { permission: "tickets.anlegen", target: "/#/new" }), act("open_tickets", { target: "/#/tickets" })],
  labels: [act("print_label", { permission: "labels.drucken" })],
  runbooks: [act("start_run", { permission: "runbooks.ausfuehren", target: "/#/runs/new" })],
  share: [act("create_share", { permission: "share.anlegen" })],
  status: [act("open_monitors", { target: "/#/monitors" })],
  doku: [act("open_customer_doku", { target: "/#/kunde", place: "search" })],
};

function makeFetch({ log = [], overrides = {} } = {}) {
  return async (url, opts) => {
    log.push({ url: String(url), headers: opts.headers });
    const slug = /\/\/([a-z-]+):3000/.exec(String(url))[1];
    const o = overrides[slug];
    if (o) return o(url, opts);
    const actions = CATALOGS[slug === "sites-gateway" ? "sites" : slug];
    if (!actions) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ app: slug, actions }), { headers: { "content-type": "application/json" } });
  };
}

const perms = (keys) => async () => ({ source: "rollen", roles: ["x"], permissions: new Set(keys) });
const names = (r) => r.catalog.flatMap((e) => e.actions.map((a) => `${e.app}.${a.name}`)).sort();

test("Modultabelle: assistant ist bei den sieben erreichbaren Apps eingetragen, nicht bei pass und customers", () => {
  const withCap = MODULES.filter((m) => m.capabilities.includes("assistant")).map((m) => m.slug).sort();
  assert.deepEqual(withCap, ["doku", "know", "labels", "runbooks", "share", "status", "tickets"]);
});

test("Admin sieht alle Aktionen aller Apps, dazu die lokalen des Kundenstamms", async () => {
  const r = await assistantCatalog({ groups: ["admins"], actor: "a.schmidt", secret: "s", fetchImpl: makeFetch(), cache: createCache(), env: ENV, permissionsFor: perms([]) });
  assert.deepEqual(names(r), [
    "customers.create_customer", "customers.open_customer",
    "doku.open_customer_doku", "know.create_entry", "labels.print_label", "runbooks.start_run",
    "share.create_share", "status.open_monitors", "tickets.create_ticket", "tickets.open_tickets",
  ]);
  assert.deepEqual(r.degraded, []);
  const know = r.catalog.find((e) => e.app === "know");
  assert.equal(know.host, "know.beispiel.test");
  assert.equal(know.label, "Wissen");
});

test("Nicht erlaubte Aktionen werden nicht geliefert — kein Recht im Katalog der Rollen", async () => {
  // Nutzer in tool-know/tool-doku, aber mit Rolle, die nur tickets.anlegen und labels.drucken hat.
  const r = await assistantCatalog({ groups: ["tool-know", "tool-doku"], actor: "b.keller", secret: "s", fetchImpl: makeFetch(), cache: createCache(), env: ENV, permissionsFor: perms(["tickets.anlegen", "labels.drucken", "customers.anlegen"]) });
  const n = names(r);
  assert.ok(n.includes("tickets.create_ticket"));
  assert.ok(n.includes("labels.print_label"));
  assert.ok(n.includes("tickets.open_tickets"), "Aktion ohne Recht (null) bleibt");
  assert.ok(n.includes("customers.create_customer"), "lokale Aktion mit Recht");
  assert.ok(!n.includes("know.create_entry"), "know.schreiben fehlt");
  assert.ok(!n.includes("runbooks.start_run"), "runbooks.ausfuehren fehlt");
  assert.ok(!n.includes("share.create_share"), "share.anlegen fehlt");
  assert.ok(!JSON.stringify(r).includes("gesperrt"), "nichts wird als „gesperrt“ angezeigt");
});

test("Apps ohne Zugang (Gruppe) werden gar nicht erst angefragt", async () => {
  const log = [];
  const r = await assistantCatalog({ groups: ["tool-lookup"], actor: "l.lehrling", secret: "s", fetchImpl: makeFetch({ log }), cache: createCache(), env: ENV, permissionsFor: perms(["tickets.anlegen", "know.schreiben"]) });
  const asked = log.map((l) => /\/\/([a-z-]+):3000/.exec(l.url)[1]);
  assert.ok(!asked.includes("doku"), "doku braucht tool-doku");
  assert.ok(!asked.includes("know"), "know braucht tool-know");
  assert.ok(!asked.includes("share"));
  assert.ok(asked.includes("tickets"));
  assert.ok(!names(r).includes("know.create_entry"));
  assert.deepEqual(r.degraded, [], "kein Zugriff ist nicht „nicht erreichbar“");
});

test("Rechteauskunft gesperrt (settings weg): Aktionen mit Recht fallen weg, solche ohne bleiben", async () => {
  const locked = async () => ({ source: "gesperrt", roles: [], permissions: new Set(), reason: "nicht-erreichbar" });
  const r = await assistantCatalog({ groups: ["tool-know"], actor: "b.keller", secret: "s", fetchImpl: makeFetch(), cache: createCache(), env: ENV, permissionsFor: locked });
  const n = names(r);
  assert.ok(!n.includes("know.create_entry"));
  assert.ok(!n.includes("tickets.create_ticket"));
  assert.ok(n.includes("tickets.open_tickets"));
});

test("Admins brauchen die Rechteauskunft nicht (kein Aufruf an settings)", async () => {
  let called = 0;
  await assistantCatalog({ groups: ["admins"], actor: "a.schmidt", secret: "s", fetchImpl: makeFetch(), cache: createCache(), env: ENV, permissionsFor: async () => { called++; return { permissions: new Set() }; } });
  assert.equal(called, 0);
});

test("Fan-out trägt Secret, Herkunft und Aufrufer-Kontext", async () => {
  const log = [];
  await assistantCatalog({ groups: ["admins"], actor: "a.schmidt", secret: "fan-geheim", fetchImpl: makeFetch({ log }), cache: createCache(), env: ENV, permissionsFor: perms([]) });
  assert.ok(log.length >= 7);
  for (const l of log) {
    assert.match(l.url, /\/api\/internal\/assistant-catalog$/);
    assert.match(String(l.headers["X-Service-Token"] || l.headers["x-service-token"] || ""), /^v1\./);
    assert.equal(l.headers["X-Origin-App"], undefined);
    assert.equal(l.headers["X-Console-Actor"], "a.schmidt");
  }
});

test("Cache: zweiter Aufruf innerhalb von 5 Minuten fragt die Apps nicht noch einmal", async () => {
  assert.equal(TTL_MS, 5 * 60 * 1000);
  const log = [];
  const cache = createCache();
  const opts = { groups: ["admins"], actor: "a.schmidt", secret: "s", fetchImpl: makeFetch({ log }), cache, env: ENV, permissionsFor: perms([]) };
  const first = await assistantCatalog(opts);
  const calls = log.length;
  const second = await assistantCatalog(opts);
  assert.equal(log.length, calls, "zweiter Lauf kam aus dem Cache");
  assert.deepEqual(names(second), names(first));
});

test("Ein Cache-Treffer eines anderen Nutzers umgeht den Rechtefilter nicht", async () => {
  const cache = createCache();
  const base = { secret: "s", fetchImpl: makeFetch(), cache, env: ENV };
  const admin = await assistantCatalog({ ...base, groups: ["admins"], actor: "a.schmidt", permissionsFor: perms([]) });
  assert.ok(names(admin).includes("know.create_entry"));
  const azubi = await assistantCatalog({ ...base, groups: ["tool-know"], actor: "l.lehrling", permissionsFor: perms([]) });
  assert.ok(!names(azubi).includes("know.create_entry"), "ohne know.schreiben nicht, auch wenn der Admin es im Cache hinterließ");
});

test("Ausfall einer App degradiert nur diese; Fehler und unbekannter Endpunkt werden unterschieden", async () => {
  const fetchImpl = makeFetch({ overrides: {
    tickets: () => new Response("kaputt", { status: 500 }),
    runbooks: () => new Response("{}", { status: 404 }),
  } });
  const r = await assistantCatalog({ groups: ["admins"], actor: "a.schmidt", secret: "s", fetchImpl, cache: createCache(), env: ENV, permissionsFor: perms([]) });
  assert.ok(names(r).includes("know.create_entry"), "andere Apps laufen weiter");
  assert.ok(!names(r).some((n) => n.startsWith("tickets.")));
  const reasons = Object.fromEntries(r.degraded.map((d) => [d.module, d.reason]));
  assert.equal(reasons.tickets, "error");
  assert.equal(reasons.runbooks, "unavailable");
});

test("Fremde Antworten werden misstrauisch gelesen: kaputte Aktionen, falsche App-Angabe, Fremdfelder", async () => {
  const evil = [
    act("create_entry", { target: "https://evil.example/x" }),
    act("good_action", { permission: null, host: "evil.example", secret: "x" }),
    { name: "BAD NAME" },
    "kein Objekt",
  ];
  const fetchImpl = makeFetch({ overrides: { know: () => new Response(JSON.stringify({ app: "tickets", actions: evil }), { headers: { "content-type": "application/json" } }) } });
  const r = await assistantCatalog({ groups: ["admins"], actor: "a.schmidt", secret: "s", fetchImpl, cache: createCache(), env: ENV, permissionsFor: perms([]) });
  const know = r.catalog.find((e) => e.app === "know");
  assert.deepEqual(know.actions.map((a) => a.name), ["good_action"], "nur wohlgeformte Aktion, unter dem Slug des Moduls, nicht dem behaupteten");
  assert.equal(know.actions[0].host, undefined);
  assert.equal(know.actions[0].secret, undefined);
  assert.equal(know.host, "know.beispiel.test", "der Host entsteht aus Slug und DOMAIN");
  assert.ok(!r.catalog.some((e) => e.app === "tickets" && e.actions.some((a) => a.name === "good_action")));
});

test("Nicht-JSON und leere Kataloge führen nicht zu einem Eintrag", async () => {
  const fetchImpl = makeFetch({ overrides: {
    labels: () => new Response("<html>", { status: 200 }),
    share: () => new Response(JSON.stringify({ app: "share", actions: [] }), { headers: { "content-type": "application/json" } }),
  } });
  const r = await assistantCatalog({ groups: ["admins"], actor: "a.schmidt", secret: "s", fetchImpl, cache: createCache(), env: ENV, permissionsFor: perms([]) });
  assert.ok(!r.catalog.some((e) => e.app === "labels" || e.app === "share"));
  assert.ok(r.degraded.some((d) => d.module === "labels"));
});
