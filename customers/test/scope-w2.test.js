// Kundenkreis Welle 2 im Kundenstamm (Review Welle 1 Nr. 7 und Dienstpfade):
// - ein zusammengeführter Kunde verrät einem beschränkten Konto die Kennung eines fremden Ziels nicht,
//   die Liste der Quellen (mergedFrom) zeigt nur Kunden im Kreis;
// - die Console schickt den Modulen die Authentik-Uid des Aufrufers mit (X-Console-Uid), damit die
//   Module seinen Kundenkreis über forUser() rechnen können.
require("@emha/stack-core/service-auth-testkit").install("customers");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { setup, listen } = require("./helper");

setup("customers-scope-w2-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");

const MODS = ["tool-tickets", "tool-doku", "tool-status", "tool-customers"];
const ACC = {
  nurA: { username: kit.ACCOUNTS.nurA.username, groups: MODS },
  alle: { username: kit.ACCOUNTS.unbeschraenkt.username, groups: MODS },
  root: { username: kit.ACCOUNTS.superuser.username, groups: ["admins", ...MODS] },
};
const markB = kit.marker("B");
const moduleCalls = [];
const fakeFetch = async (url, init = {}) => {
  const h = new Headers(init.headers || {});
  moduleCalls.push({ url: String(url), actor: h.get("X-Console-Actor"), uid: h.get("X-Console-Uid") });
  const data = String(url).includes("/my-tickets") ? { assigned: 0, groups: 0, hasGroups: false } : { items: [], results: [], groups: [] };
  return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
};

let server;
let base;
let stub;
const C = {};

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

before(async () => {
  stub = kit.settingsStub({ app: "customers", centralA: "00000000-0000-4000-8000-000000000000" });
  server = await listen(createApp({ fetch: fakeFetch, consoleTimeoutMs: 2000 }));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, name] of [["A", "Alpha GmbH"], ["B", `Beta ${markB} GmbH`], ["Q", "Quelle im Kreis GmbH"], ["D", `Delta ${markB} GmbH`]]) {
    C[k] = (await asRoot("POST", "/api/customers", { name })).customer;
  }
  // Q (im Kreis) wurde in B (fremd) zusammengeführt; D (fremd) in A (im Kreis).
  await asRoot("POST", `/api/customers/${C.Q.id}/merge`, { targetId: C.B.id });
  await asRoot("POST", `/api/customers/${C.D.id}/merge`, { targetId: C.A.id });
  stub.set(ACC.nurA.username, { mode: "beschraenkt", customers: [C.A.id, C.Q.id], locations: {} });
});
after(() => {
  stub.restore();
  server.close();
  delete process.env.SCOPE_ENFORCE;
});

test("on: zusammengeführter Kunde nennt Beschränkten kein fremdes Ziel, mergedFrom nur im Kreis (Review W1 Nr. 7)", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const q = await http("GET", `/api/customers/${C.Q.id}`, "nurA");
  assert.equal(q.status, 200);
  assert.equal(q.json.customer.mergedInto, null);
  assert.ok(!q.body.toString().includes(C.B.id), "Kennung von B nirgends in der Antwort");
  const a = await http("GET", `/api/customers/${C.A.id}`, "nurA");
  assert.deepEqual(a.json.mergedFrom, []);
  // Der Verlauf von A nennt die Quelle D („zusammengeführt“): D ist jetzt Teil von A, das bleibt sichtbar.
  kit.assertNoMarker({ customer: a.json.customer, mergedFrom: a.json.mergedFrom }, [markB]);
});

test("unbeschränkt, Superuser, off und log: mergedInto und mergedFrom unverändert", async () => {
  for (const [mode, account] of [["on", "alle"], ["on", "root"], ["off", "nurA"], ["log", "nurA"]]) {
    process.env.SCOPE_ENFORCE = mode;
    const q = await http("GET", `/api/customers/${C.Q.id}`, account);
    assert.equal(q.json.customer.mergedInto, C.B.id, `${mode}/${account}`);
    const a = await http("GET", `/api/customers/${C.A.id}`, account);
    assert.deepEqual(a.json.mergedFrom.map((m) => m.id), [C.D.id], `${mode}/${account}`);
  }
});

test("Console und Kundenakte schicken X-Console-Uid des Aufrufers an die Module (forUser braucht sie)", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const uid = "uid-1234-abcd";
  const withUid = { headers: { "X-Authentik-Uid": uid } };
  const paths = [
    "/api/console/attention",
    "/api/console/search?q=alpha",
    "/api/console/deadlines",
    `/api/console/related?ref=${encodeURIComponent(`emha:customers:customer:${C.A.id}`)}`,
    "/api/console/my-tickets",
    `/api/customers/${C.A.id}/cockpit`,
    `/api/customers/${C.A.id}/deadlines`,
  ];
  for (const p of paths) {
    moduleCalls.length = 0;
    const r = await http("GET", p, "alle", withUid);
    assert.ok(r.status < 500, `${p} → ${r.status}`);
    assert.ok(moduleCalls.length > 0, `${p}: mindestens ein Modul gefragt`);
    for (const c of moduleCalls) {
      assert.equal(c.actor, ACC.alle.username, `${p} → ${c.url}`);
      assert.equal(c.uid, uid, `${p} → ${c.url}: Uid fehlt`);
    }
  }
  // Ohne Uid-Kopfzeile: keine leere Kopfzeile, sondern keine.
  moduleCalls.length = 0;
  await http("GET", "/api/console/search?q=ohneuid", "alle"); // neue Suche: nicht aus dem Zwischenspeicher
  assert.ok(moduleCalls.length > 0 && moduleCalls.every((c) => c.uid === null));
});

// Durchklick Phase O (12-08), Befund O6: die Kundenliste holte für beschränkte Konten den Zähler des
// Abgleichs und bekam 404; der Eintrag unter „Mehr“ führte ins Leere. /api/me sagt es jetzt vorab.
test("/api/me: abilities.abgleich nur für Konten, die den Abgleich auch abrufen dürfen", async () => {
  for (const [mode, account, expected] of [["on", "nurA", false], ["on", "alle", true], ["on", "root", true], ["log", "nurA", true], ["off", "nurA", true]]) {
    process.env.SCOPE_ENFORCE = mode;
    const me = await http("GET", "/api/me", account);
    assert.equal(me.status, 200, `${mode}/${account}`);
    assert.equal(me.json.abilities.abgleich, expected, `${mode}/${account}`);
    const rec = await http("GET", "/api/reconcile", account);
    assert.equal(rec.status === 200, expected, `${mode}/${account}: Fähigkeit und Route stimmen überein (${rec.status})`);
  }
});
