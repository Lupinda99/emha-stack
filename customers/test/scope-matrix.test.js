// Kundenkreis (Rechte je Kunde, Paket P4): Matrix für den Kundenstamm samt Console.
//
// Aufbau wie in der Spec 5: die App wird ohne Port ausgelesen (listRoutes), jede Route muss eine Klasse haben;
// danach laufen Konten „beschränkt leer", „beschränkt auf A", „unbeschränkt" und Superuser gegen Kunde A und Kunde B
// (jeder Datensatz von B trägt eine eindeutige Markierung). Die Module der Console sind gemockt und filtern
// ABSICHTLICH nicht — damit prüft der Test das Schutznetz des Kundenstamms (zweiter Filter) wirklich.
// Der Schalter SCOPE_ENFORCE steht auf "on"; am Ende wird off/log gegengeprüft.
require("@emha/stack-core/service-auth-testkit").install("customers");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const kit = require("@emha/stack-core/scope-testkit");
const { setup, listen } = require("./helper");

setup("customers-scope-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
process.env.SCOPE_ENFORCE = "on";
const { createApp } = require("../server");
const scopeMap = require("../lib/scope-map");
const { getDb } = require("../lib/db");
const { circleKey } = require("../lib/console/scope-filter");
const { groupScope } = require("../lib/console/fanout");

const MODS = ["tool-tickets", "tool-doku", "tool-status", "tool-customers"];
const withMods = (a) => ({ username: a.username, groups: [...a.groups.filter((g) => g !== "tool-test"), ...MODS] });
const ACC = {
  leer: withMods(kit.ACCOUNTS.leer),
  nurA: withMods(kit.ACCOUNTS.nurA),
  alle: withMods(kit.ACCOUNTS.unbeschraenkt),
  root: withMods(kit.ACCOUNTS.superuser),
};
const markB = kit.marker("B");
const OHNE = "OHNEKUNDEMARKE";
const UNKNOWN = "00000000-0000-4000-8000-000000000000";

let server;
let base = "";
let stub;
let app;
let A;
let B;
let contactA;
let contactB;
let routes;
let classified;

async function http(method, url, account, { body, headers = {} } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      "X-Internal-Auth": "test",
      "X-Console-Auth": "console-geheim",
      ...kit.headersFor(ACC[account]),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const cap = await kit.capture(res);
  let json = null;
  try { json = JSON.parse(cap.body.toString("utf8")); } catch { /* kein JSON */ }
  return { ...cap, json };
}
const asRoot = async (method, url, body) => {
  const r = await http(method, url, "root", { body });
  assert.ok(r.status < 300, `${method} ${url} → ${r.status} ${r.body.toString().slice(0, 200)}`);
  return r.json;
};

// Gemockte Module: antworten für A, B und „ohne Kunde" und filtern NICHT.
function ref(c) { return { id: c.id, name: c.name }; }
const fakeFetch = async (url) => {
  const u = String(url);
  const j = (data) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  const past = new Date(Date.now() - 3600 * 1000).toISOString();
  if (u.includes("/api/internal/attention")) {
    const item = (id, problem, customer) => ({ id, severity: "critical", problem, customer, kind: "frist", dueAt: past, since: past, owner: "x", object: { type: "ticket", label: id, url: `https://t.beispiel.test/#/${id}` }, action: { url: `https://t.beispiel.test/#/${id}` } });
    return j({ items: [item("a", "Problem Alpha", ref(A)), item("b", `Problem ${markB}`, ref(B)), item("n", `Problem ${OHNE}`, null)] });
  }
  if (u.includes("/api/internal/search")) {
    return j({ results: [
      { type: "ticket", label: "Ticket Alpha", url: "https://t.beispiel.test/#/a", customer: ref(A), score: 5 },
      { type: "ticket", label: `Ticket ${markB}`, url: "https://t.beispiel.test/#/b", customer: ref(B), score: 5 },
      { type: "ticket", label: `Ticket ${OHNE}`, url: "https://t.beispiel.test/#/n", customer: null, score: 5 },
    ] });
  }
  if (u.includes("/api/internal/deadlines")) {
    const due = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    return j({ items: [
      { kind: "contract", title: "Vertrag Alpha", due, customer: ref(A) },
      { kind: "contract", title: `Vertrag ${markB}`, due, customer: ref(B) },
      { kind: "contract", title: `Vertrag ${OHNE}`, due },
    ] });
  }
  if (u.includes("/api/internal/related")) {
    return j({ groups: [{ key: "t", title: "Tickets", count: 2, items: [
      { title: "Alpha", ref: `emha:customers:customer:${A.id}` },
      { title: `Beta ${markB}`, ref: `emha:customers:customer:${B.id}` },
    ] }] });
  }
  if (u.includes("/api/internal/my-tickets")) return j({ assigned: 1, groups: 2, hasGroups: true });
  return j({ items: [], results: [] });
};

before(async () => {
  stub = kit.settingsStub({ app: "customers", centralA: UNKNOWN });
  app = createApp({ fetch: fakeFetch, consoleTimeoutMs: 2000 });
  server = await listen(app);
  base = `http://127.0.0.1:${server.address().port}`;

  A = (await asRoot("POST", "/api/customers", { name: "Alpha GmbH", city: "Ulm", tags: ["gemeinsam"], owner: "a.schmidt" })).customer;
  B = (await asRoot("POST", "/api/customers", { name: `Beta ${markB} GmbH`, city: `Stadt${markB}`, tags: ["gemeinsam"], owner: "b.keller" })).customer;
  const B2 = (await asRoot("POST", "/api/customers", { name: `Beta2 ${markB} GmbH` })).customer;
  await asRoot("DELETE", `/api/customers/${B2.id}`);
  contactA = (await asRoot("POST", `/api/customers/${A.id}/contacts`, { name: "Petra Alpha", email: "petra@alpha.example", isPrimary: true })).contact;
  contactB = (await asRoot("POST", `/api/customers/${B.id}/contacts`, { name: `Kontakt ${markB}`, email: "b@beta.example", isPrimary: true })).contact;
  const gone = (await asRoot("POST", `/api/customers/${B.id}/contacts`, { name: `Gelöscht ${markB}`, email: "g@beta.example" })).contact;
  await asRoot("DELETE", `/api/contacts/${gone.id}`);
  const grp = (await asRoot("POST", "/api/groups", { name: "Gruppe Eins", color: "blau" })).group;
  await asRoot("PUT", `/api/customers/${A.id}/groups`, { groupIds: [grp.id] });
  await asRoot("PUT", `/api/customers/${B.id}/groups`, { groupIds: [grp.id] });

  stub.set(ACC.nurA.username, { mode: "beschraenkt", customers: [A.id], locations: {} });

  // Glocke (Befund O5): Meldung zu B und eine alte Zeile ohne Kundenangabe (scoped 0) für die Beschränkten.
  const inbox = require("../lib/console/inbox");
  const users = [ACC.nurA.username, ACC.leer.username];
  const msg = (title, extra) => ({ app: "tickets", event: "tickets.assigned", label: null, title, body: null, url: null, users, dedupe: null, ...extra });
  inbox.push(getDb(), msg("Meldung Alpha", { customerId: A.id, scoped: true }));
  inbox.push(getDb(), msg(`Meldung ${markB}`, { customerId: B.id, scoped: true }));
  inbox.push(getDb(), msg(`Alte Meldung ${OHNE}`, {}));

  // Außerhalb von /api (GET /healthz, GET * = Oberflächen-Rückfall) greift der Riegel nicht; eigener Test unten.
  // Einhängung ohne Route: die Dienst-Anmeldung vor /api/internal/portal reicht nur weiter (Klasse intern in der scope-map).
  const all = kit.listRoutes(app, { allowMiddleware: [/^\/api\/internal\/portal$/] });
  routes = all.filter((r) => r.path && r.path.startsWith("/api/"));
  assert.deepEqual(all.filter((r) => !routes.includes(r)).map((r) => r.key).sort(), ["GET /*", "GET /healthz"]);
  classified = kit.assertScopeMapComplete(routes, scopeMap(getDb()), { samples: { id: "x", key: "x", file: "x", name: "x" }, noUnused: true });
});
after(() => {
  stub.restore();
  server.close();
});

const routeOf = (c) => routes.find((r) => r.key === c.key);
function concretePath(c, ids) {
  return routeOf(c).path.replace(/:(\w+)/g, (_, name) => (name === "id" ? ids : name === "file" ? "Export-x-2026-01-01.zip" : "x"));
}
const idsFor = (c, kind) => {
  const contactRoute = /\/api\/contacts\//.test(routeOf(c).path);
  if (kind === "B") return contactRoute ? contactB.id : B.id;
  if (kind === "A") return contactRoute ? contactA.id : A.id;
  return UNKNOWN;
};
const bodyOf = (method) => (method === "GET" || method === "HEAD" || method === "DELETE" ? undefined : {});

test("Einordnung: jede Route hat genau eine Klasse, keine Regel ist übrig (fail-closed)", () => {
  assert.ok(routes.length > 100, `nur ${routes.length} Routen gefunden`);
  const counts = {};
  for (const c of classified) counts[c.cls] = (counts[c.cls] || 0) + 1;
  assert.ok(counts.kunde > 20 && counts.liste > 10 && counts["nur-unbeschraenkt"] > 10 && counts.intern > 20, JSON.stringify(counts));
  if (process.env.SCOPE_MATRIX_VERBOSE) console.log("Klassen:", JSON.stringify(counts), "Routen:", routes.length);
  // Der Rückfall für Oberflächenseiten liegt außerhalb von /api und ist deshalb nicht Sache des Riegels.
  const guard = app._router.stack.length && require("@emha/stack-core/stack-scope").createScope({ app: "x", idType: "text", isAdmin: () => false, username: () => "u" }).guard(scopeMap(getDb()));
  assert.equal(guard.classify("GET", "/api/gibt-es-nicht"), null);
  assert.equal(guard.covers.test("/api/gibt-es-nicht"), true);
  assert.equal(guard.covers.test("/kunden/abc"), false);
});

test("Klasse kunde: Kunde B und unbekannte ID geben dieselbe 404, für jede Methode jeder Route", async () => {
  const kunde = classified.filter((c) => c.cls === "kunde");
  assert.ok(kunde.length >= 30, `nur ${kunde.length} kunde-Routen`);
  for (const account of ["nurA", "leer"]) {
    for (const c of kunde) {
      const method = routeOf(c).method;
      const fremd = await http(method, concretePath(c, idsFor(c, "B")), account, { body: bodyOf(method) });
      const unbekannt = await http(method, concretePath(c, idsFor(c, "U")), account, { body: bodyOf(method) });
      assert.equal(fremd.status, 404, `${account} ${c.key} (B) → ${fremd.status}`);
      kit.assertSame404(fremd, unbekannt);
    }
  }
  // „leer" sieht auch Kunde A nicht
  for (const c of kunde) {
    const method = routeOf(c).method;
    const r = await http(method, concretePath(c, idsFor(c, "A")), "leer", { body: bodyOf(method) });
    assert.equal(r.status, 404, `leer ${c.key} (A)`);
  }
  // nichts von den Schreibversuchen ist angekommen
  const b = await http("GET", `/api/customers/${B.id}`, "root");
  assert.equal(b.json.customer.deletedAt, null);
  assert.equal(b.json.contacts.length, 1);
});

test("Klasse kunde: eigener Kunde A wird vom Riegel nicht abgewiesen (Lesewege wie unbeschränkt)", async () => {
  for (const c of classified.filter((x) => x.cls === "kunde" && routeOf(x).method === "GET")) {
    const eigen = await http("GET", concretePath(c, idsFor(c, "A")), "nurA");
    const alle = await http("GET", concretePath(c, idsFor(c, "A")), "alle");
    assert.equal(eigen.status, alle.status, `${c.key}: beschränkt ${eigen.status}, unbeschränkt ${alle.status}`);
  }
  const akte = await http("GET", `/api/customers/${A.id}`, "nurA");
  assert.equal(akte.status, 200);
  assert.equal(akte.json.customer.name, "Alpha GmbH");
  assert.equal(kit.markersIn(akte, [markB]).length, 0);
});

test("Klasse nur-unbeschraenkt und nicht eingeordnete Routen: 404 wie unbekannt, auch mit eigener ID", async () => {
  const nope = await http("GET", "/api/gibt-es-nicht-xyz", "nurA");
  assert.equal(nope.status, 404);
  const nur = classified.filter((c) => c.cls === "nur-unbeschraenkt");
  assert.ok(nur.length >= 15);
  for (const c of nur) {
    const method = routeOf(c).method;
    for (const kind of ["A", "B"]) {
      const r = await http(method, concretePath(c, idsFor(c, kind)), "nurA", { body: bodyOf(method) });
      kit.assertSame404(r, nope);
    }
  }
  const leer = await http("POST", "/api/customers", "leer", { body: { name: "Neu GmbH" } });
  kit.assertSame404(leer, nope);
  // eigener Kunde A ist nach den Versuchen unverändert da
  assert.equal((await http("GET", `/api/customers/${A.id}`, "root")).json.customer.deletedAt, null);
  // Unbeschränkte kommen an die Verwaltung heran
  assert.equal((await http("GET", "/api/reconcile", "alle")).status, 200);
  assert.equal((await http("GET", "/api/tags", "alle")).status, 200);
});

const LISTS = [
  "/api/customers", "/api/customers?page=1&pageSize=25", "/api/customers?q=Beta", "/api/customers?group=none", "/api/owners", "/api/staff", "/api/trash", "/api/contacts/trash",
  "/api/export.csv", "/api/contacts/export.csv", "/api/changes", `/api/changes?customerId=${"__B__"}`, "/api/groups", "/api/tags",
  "/api/console/attention", "/api/console/attention?includeMine=1", "/api/console/today", "/api/console/bell", "/api/console/timeline", "/api/console/deadlines",
  "/api/console/deadlines?count=1", "/api/console/search?q=Ticket", "/api/console/search?q=Beta", "/api/console/nav", "/api/console/prefs",
  "/api/console/inbox",
];
const concrete = (url) => url.replace("__B__", () => B.id);

test("Klasse liste: nirgends eine Markierung von B, auch nicht in Zählern, Exporten und Console", async () => {
  for (const account of ["nurA", "leer"]) {
    for (const url of LISTS) {
      const r = await http("GET", concrete(url), account);
      assert.ok(r.status < 500, `${account} ${url} → ${r.status}`);
      kit.assertNoMarker(r, [markB, OHNE], `${account} ${url}`);
      assert.ok(!r.body.toString().includes(B.id), `${account} ${url}: ID von B in der Antwort`);
    }
  }
  const mine = (await http("GET", "/api/customers", "nurA")).json;
  assert.deepEqual(mine.customers.map((c) => c.id), [A.id]);
  assert.equal(mine.total, 1);
  assert.equal(mine.matched, 1);
  assert.equal(mine.trashCount, 0);
  const leer = (await http("GET", "/api/customers", "leer")).json;
  assert.deepEqual([leer.customers.length, leer.total, leer.matched, leer.trashCount], [0, 0, 0, 0]);
  assert.equal((await http("GET", "/api/trash", "leer")).json.customers.length, 0);
  assert.equal((await http("GET", "/api/contacts/trash", "nurA")).json.contacts.length, 0);
  assert.equal((await http("GET", "/api/owners", "nurA")).json.owners.map((o) => o.name).join(), "a.schmidt");
  assert.equal((await http("GET", "/api/groups", "nurA")).json.groups[0].count, 1);
  assert.equal((await http("GET", "/api/groups", "leer")).json.groups[0].count, 0);
  assert.equal((await http("GET", "/api/tags", "nurA")).json.tags.find((t) => t.name === "gemeinsam").count, 1);
  assert.equal((await http("GET", "/api/tags", "leer")).json.tags.find((t) => t.name === "gemeinsam").count, 0);
  const changes = (await http("GET", "/api/changes", "nurA")).json.changes;
  assert.ok(changes.length > 0 && changes.every((c) => c.customerId === A.id));
  assert.equal((await http("GET", "/api/changes", "leer")).json.changes.length, 0);
  const csv = (await http("GET", "/api/export.csv", "nurA")).body.toString();
  assert.ok(csv.includes("Alpha GmbH") && !csv.includes("Beta"));
  const kcsv = (await http("GET", "/api/contacts/export.csv", "nurA")).body.toString();
  assert.ok(kcsv.includes("Petra Alpha") && !kcsv.includes("Kontakt"));
  const glocke = (await http("GET", "/api/console/inbox", "nurA")).json;
  assert.deepEqual([glocke.items.map((i) => i.title), glocke.unread], [["Meldung Alpha"], 1]);
  const glockeLeer = (await http("GET", "/api/console/inbox", "leer")).json;
  assert.deepEqual([glockeLeer.items.length, glockeLeer.unread], [0, 0]);
  assert.equal((await http("GET", "/api/console/inbox", "alle")).status, 200);
});

test("Klasse liste: jede eingeordnete liste-Route ist hier ausdrücklich geprüft", () => {
  const tested = new Set([...LISTS.map((u) => u.split("?")[0].replace(B.id, "__B__")), "/api/customers/bulk", "/api/console/related", "/api/console/my-tickets"]);
  const missing = classified.filter((c) => c.cls === "liste").filter((c) => !tested.has(c.path));
  assert.deepEqual(missing.map((c) => c.key), [], "liste-Route ohne Markierungstest");
});

test("Console: Schutznetz filtert Module, die nicht filtern (Attention, Suche, Fristen, Verknüpft, Heute, Glocke)", async () => {
  const att = (await http("GET", "/api/console/attention", "nurA")).json;
  // Mehrere gemockte Module antworten gleich: jedes liefert A, B und „ohne Kunde"; beschränkt bleibt nur A.
  assert.ok(att.items.length > 0 && att.items.every((i) => i.problem === "Problem Alpha"));
  const attAlle = (await http("GET", "/api/console/attention", "alle")).json.items;
  assert.equal(attAlle.length, 3 * att.items.length, "unbeschränkt sieht alles (A, B, ohne Kunde)");
  assert.equal((await http("GET", "/api/console/attention", "leer")).json.items.length, 0);
  const todayA = (await http("GET", "/api/console/today", "nurA")).json.counts.overdue;
  assert.ok(todayA > 0);
  assert.equal((await http("GET", "/api/console/today", "alle")).json.counts.overdue, 3 * todayA);
  assert.equal((await http("GET", "/api/console/bell", "nurA")).json.due.overdue, todayA);
  const search = (await http("GET", "/api/console/search?q=Ticket", "nurA")).json;
  const tickets = search.groups.flatMap((g) => g.results).filter((r) => r.type === "ticket").map((r) => r.label);
  assert.ok(tickets.length > 0 && tickets.every((l) => l === "Ticket Alpha"));
  const kunden = (await http("GET", "/api/console/search?q=Beta", "nurA")).json;
  assert.ok(!kunden.groups.some((g) => g.key === "customers"));
  assert.ok((await http("GET", "/api/console/search?q=Beta", "alle")).json.groups.some((g) => g.key === "customers"));
  const aktion = await http("GET", `/api/console/search?q=Ticket&customer=${B.id}`, "nurA");
  assert.ok(!aktion.body.toString().includes("Neues Ticket für"));
  assert.ok(!(await http("GET", "/api/console/search?q=Neuer", "nurA")).body.toString().includes("Neuer Kunde"));
  assert.ok((await http("GET", "/api/console/search?q=Neuer", "alle")).body.toString().includes("Neuer Kunde"));
  const d = (await http("GET", "/api/console/deadlines", "nurA")).json;
  assert.ok(d.total > 0 && d.items.every((i) => i.title === "Vertrag Alpha") && d.due30 === d.total);
  assert.equal((await http("GET", "/api/console/deadlines?count=1", "nurA")).json.due30, d.total);
  assert.equal((await http("GET", "/api/console/deadlines", "alle")).json.total, 3 * d.total);
  const rel = (await http("GET", `/api/console/related?ref=${encodeURIComponent(`emha:customers:customer:${A.id}`)}`, "nurA")).json;
  const relTitles = rel.groups.flatMap((g) => g.items.map((i) => i.title));
  assert.ok(relTitles.length > 0 && relTitles.every((t) => t === "Alpha"));
  const relAlle = (await http("GET", `/api/console/related?ref=${encodeURIComponent(`emha:customers:customer:${A.id}`)}`, "alle")).json;
  assert.equal(relAlle.groups.flatMap((g) => g.items).length, 2 * relTitles.length);
  const relB = await http("GET", `/api/console/related?ref=${encodeURIComponent(`emha:customers:customer:${B.id}`)}`, "nurA");
  const relU = await http("GET", `/api/console/related?ref=${encodeURIComponent(`emha:customers:customer:${UNKNOWN}`)}`, "nurA");
  assert.deepEqual([relB.json.groups, relU.json.groups], [[], []]);
});

test("Console: ?customer= wird selbst gegen den Kundenkreis geprüft (404 wie unbekannt)", async () => {
  for (const url of ["/api/console/deadlines?customer=", "/api/console/my-tickets?customer="]) {
    const fremd = await http("GET", url + B.id, "nurA");
    const unbekannt = await http("GET", url + UNKNOWN, "nurA");
    assert.equal(fremd.status, 404, url);
    kit.assertSame404(fremd, unbekannt);
    assert.equal((await http("GET", url + A.id, "nurA")).status, 200, `${url} eigener Kunde`);
  }
  const tl = (await http("GET", `/api/console/timeline?customer=${B.id}`, "nurA")).json;
  assert.deepEqual([tl.events, tl.apps], [[], []]);
  const ev = (await http("GET", "/api/console/timeline", "alle")).json.events;
  assert.ok(ev.some((e) => e.customerId === B.id), "unbeschränkt sieht Ereignisse von B");
  const mine = (await http("GET", "/api/console/timeline", "nurA")).json.events;
  assert.ok(mine.length > 0 && mine.every((e) => e.customerId === A.id));
  const att = (await http("GET", `/api/console/attention?customer=${B.id}`, "nurA")).json;
  assert.deepEqual(att.items, []);
});

test("Console: Einstellungen (aktiver Kunde, Zuletzt) zeigen keinen fremden Kunden", async () => {
  const patch = { activeCustomer: { id: B.id, name: `Beta ${markB}` }, recentCustomers: [{ id: B.id, name: `Beta ${markB}` }, { id: A.id, name: "Alpha GmbH" }] };
  const put = await http("PUT", "/api/console/prefs", "nurA", { body: patch });
  kit.assertNoMarker(put, [markB]);
  assert.deepEqual([put.json.prefs.activeCustomer, put.json.prefs.recentCustomers.map((c) => c.id)], [null, [A.id]]);
  for (const url of ["/api/console/prefs", "/api/console/nav"]) kit.assertNoMarker(await http("GET", url, "nurA"), [markB], url);
  const rec = await http("POST", "/api/console/recent", "nurA", { body: { customer: { id: B.id, name: `Beta ${markB}` } } });
  kit.assertNoMarker(rec, [markB]);
  // der aktive Kunde aus den Einstellungen färbt die Suche nicht
  kit.assertNoMarker(await http("GET", "/api/console/search?q=Ticket", "nurA"), [markB]);
});

test("Sammeländerung: ein fremdes Ziel lehnt die ganze Anfrage ab; Papierkorb und leere Liste sind zu", async () => {
  const bulk = (account, body) => http("POST", "/api/customers/bulk", account, { body });
  const fremd = await bulk("nurA", { action: "status", value: "inaktiv", ids: [A.id, B.id] });
  const unbekannt = await bulk("nurA", { action: "status", value: "inaktiv", ids: [A.id, UNKNOWN] });
  assert.equal(fremd.status, 404);
  kit.assertSame404(fremd, unbekannt);
  assert.equal((await http("GET", `/api/customers/${A.id}`, "root")).json.customer.status, "aktiv", "A blieb unangetastet");
  assert.equal((await http("GET", `/api/customers/${B.id}`, "root")).json.customer.status, "aktiv");
  assert.equal((await bulk("nurA", { action: "status", value: "aktiv", ids: [] })).status, 400);
  assert.equal((await bulk("leer", { action: "status", value: "aktiv", ids: [A.id] })).status, 404);
  const trash = await bulk("nurA", { action: "trash", ids: [A.id] });
  assert.equal(trash.status, 403);
  assert.equal((await http("GET", `/api/customers/${A.id}`, "root")).json.customer.deletedAt, null);
  assert.equal((await bulk("nurA", { action: "tag-add", value: "gemeinsam", ids: [A.id] })).status, 200);
  // unbeschränkt: unverändert (Papierkorb erlaubt, Wirkung nachweisbar)
  const done = await bulk("alle", { action: "status", value: "inaktiv", ids: [A.id, B.id] });
  assert.deepEqual([done.status, done.json.changed], [200, 2]);
  await bulk("alle", { action: "status", value: "aktiv", ids: [A.id, B.id] });
});

test("Kontakte-CSV: ein genannter fremder Kunde ist 404 wie ein unbekannter", async () => {
  const fremd = await http("GET", `/api/contacts/export.csv?customerId=${B.id}`, "nurA");
  const unbekannt = await http("GET", `/api/contacts/export.csv?customerId=${UNKNOWN}`, "nurA");
  assert.equal(fremd.status, 404);
  kit.assertSame404(fremd, unbekannt);
  assert.equal((await http("GET", `/api/contacts/export.csv?customerId=${A.id}`, "nurA")).status, 200);
});

test("Unbeschränkte und Superuser: Antworten wie vor dem Umbau (B sichtbar, nichts gefiltert)", async () => {
  for (const account of ["alle", "root"]) {
    const l = (await http("GET", "/api/customers", account)).json;
    assert.deepEqual([l.total, l.matched, l.trashCount, l.customers.length], [2, 2, 1, 2]);
    assert.ok((await http("GET", "/api/customers?q=Beta", account)).body.toString().includes(markB));
    assert.ok((await http("GET", "/api/export.csv", account)).body.toString().includes(markB));
    assert.equal((await http("GET", "/api/groups", account)).json.groups[0].count, 2);
    assert.equal((await http("GET", "/api/tags", account)).json.tags.find((t) => t.name === "gemeinsam").count, 2);
    assert.equal((await http("GET", `/api/customers/${B.id}`, account)).status, 200);
    assert.equal((await http("GET", `/api/contacts/export.csv?customerId=${B.id}`, account)).status, 200);
    assert.equal((await http("GET", "/api/trash", account)).json.customers.length, 1);
    assert.ok((await http("GET", "/api/changes", account)).body.toString().includes(markB));
  }
});

test("Oberflächenseiten (außerhalb von /api) bleiben für Beschränkte offen", async () => {
  const r = await http("GET", "/", "leer");
  assert.equal(r.status, 200);
  assert.match(r.body.toString(), /<html/i);
});

test("SCOPE_ENFORCE=off und log: kein Verhalten ändert sich, log rechnet nur", async () => {
  const attAll = (await http("GET", "/api/console/attention", "alle")).json.items.length;
  for (const mode of ["off", "log"]) {
    process.env.SCOPE_ENFORCE = mode;
    try {
      const l = (await http("GET", "/api/customers", "nurA")).json;
      assert.equal(l.total, 2, mode);
      assert.equal((await http("GET", `/api/customers/${B.id}`, "nurA")).status, 200, mode);
      assert.equal((await http("GET", "/api/reconcile", "nurA")).status, 200, mode);
      assert.equal((await http("GET", "/api/console/attention", "nurA")).json.items.length, attAll, mode);
    } finally {
      process.env.SCOPE_ENFORCE = "on";
    }
  }
});

test("Cache-Schlüssel der Console: der Kundenkreis steckt drin, ohne Kreis bleibt der alte Schlüssel", () => {
  const legacy = (groups, actor) => crypto.createHash("sha256").update([...new Set(groups)].sort().join("|") + "|@" + actor).digest("hex").slice(0, 16);
  assert.equal(groupScope(["a", "b"], "u"), legacy(["a", "b"], "u"));
  assert.equal(groupScope(["a", "b"], "u", ""), legacy(["a", "b"], "u"));
  const sc = (ids) => ({ all: false, localIds: new Set(ids) });
  assert.equal(circleKey({ all: true }), "");
  assert.equal(circleKey(null), "");
  assert.notEqual(circleKey(sc(["x"])), circleKey(sc(["y"])));
  assert.notEqual(circleKey(sc([])), "");
  assert.equal(circleKey(sc(["x", "y"])), circleKey(sc(["y", "x"])));
  assert.notEqual(groupScope(["a"], "u", circleKey(sc(["x"]))), groupScope(["a"], "u", circleKey(sc(["y"]))));
  assert.notEqual(groupScope(["a"], "u", circleKey(sc(["x"]))), groupScope(["a"], "u"));
});

test("Quelltext: Handler übergeben den Kundenkreis; keine Route hängt außerhalb von Route/Router (app.use mit Pfad)", () => {
  const server_ = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const consoleApi = fs.readFileSync(path.join(__dirname, "..", "console-api.js"), "utf8");
  // Pfad-Handler per app.use: nur die bekannten Router und statische Dateien (kein Download/Proxy ohne Route)
  const uses = [...server_.matchAll(/app\.use\(\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(uses)].sort(), ["/api/console", "/api/internal", "/api/internal/portal"]);
  assert.match(server_, /app\.use\(express\.static/);
  // jede Console-Funktion bekommt den Kreis
  assert.equal((consoleApi.match(/fanoutOpts\(c\)/g) || []).length, 0, "fanoutOpts ohne req");
  assert.match(consoleApi, /scope: scopeOf\(req\)/);
  // listWhere/listGroups/tagUsage verlangen den Kreis ausdrücklich
  assert.match(server_, /listWhere: scope \(Kundenkreis\) fehlt/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "lib", "groups.js"), "utf8"), /listGroups: scope \(Kundenkreis\) fehlt/);
});

test("Konflikte mit fremden Kunden verraten weder Namen noch Kennung (Namens- und Debitorenkonflikt, Ansprechpartner-Ziel)", async () => {
  // Namenskonflikt: A soll heißen wie B
  const name = await http("PUT", `/api/customers/${A.id}`, "nurA", { body: { name: `Beta ${markB} GmbH` } });
  assert.equal(name.status, 409);
  kit.assertNoMarker(name, [markB]);
  assert.ok(!name.body.toString().includes(B.id) && name.json.existing === undefined);
  // unbeschränkt bekommt weiter den vollen Hinweis
  const voll = await http("PUT", `/api/customers/${A.id}`, "alle", { body: { name: `Beta ${markB} GmbH` } });
  assert.equal(voll.status, 409);
  assert.equal(voll.json.existing.id, B.id);
  // Debitorennummer von B
  await asRoot("PUT", `/api/customers/${B.id}/billing`, { debtorNumber: "D-4711" });
  const bill = await http("PUT", `/api/customers/${A.id}/billing`, "nurA", { body: { debtorNumber: "D-4711" } });
  assert.equal(bill.status, 409);
  kit.assertNoMarker(bill, [markB]);
  assert.ok(!bill.body.toString().includes(B.id));
  const billAlle = await http("PUT", `/api/customers/${A.id}/billing`, "alle", { body: { debtorNumber: "D-4711" } });
  assert.equal(billAlle.status, 409);
  assert.ok(billAlle.body.toString().includes(markB), "unbeschränkt: unverändert");
  // Ziel-Ansprechpartner eines fremden Kunden = unbekannter Ansprechpartner
  for (const step of ["merge-preview", "merge"]) {
    const fremd = await http("POST", `/api/contacts/${contactA.id}/${step}`, "nurA", { body: { targetId: contactB.id } });
    const unbekannt = await http("POST", `/api/contacts/${contactA.id}/${step}`, "nurA", { body: { targetId: UNKNOWN } });
    assert.equal(fremd.status, 400);
    assert.deepEqual(fremd.json, unbekannt.json);
    assert.equal(fremd.status, unbekannt.status);
  }
});
