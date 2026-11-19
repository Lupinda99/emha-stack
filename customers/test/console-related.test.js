// Auflöser „Verknüpft" (Paket objektref): GET /api/console/related?ref=… fächert an alle Module
// mit der Fähigkeit `related` aus, die der Nutzer sehen darf, liest die Antworten misstrauisch,
// cacht 30 s je (Nutzer, ref) und weist Ausfälle als `degraded` aus.
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-related-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");
const { related, sanitizeRelatedGroups, TTL_MS, MAX_ITEMS } = require("../lib/console/related");
const { createCache } = require("../lib/console/cache");

const CONSOLE = { ...AUTH, "X-Console-Auth": "console-geheim" };
const AZUBI = {
  "X-Internal-Auth": "test",
  "X-Console-Auth": "console-geheim",
  "X-Authentik-Username": "l.lehrling",
  "X-Authentik-Name": "Lena Lehrling",
  "X-Authentik-Email": "l.lehrling@example",
  "X-Authentik-Groups": "tool-lookup",
};
const C = "11111111-2222-3333-4444-555555555555";
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

let server;
let base = "";
const call = caller(() => base);
const asked = [];

const fakeFetch = async (url, opts) => {
  const u = String(url);
  asked.push({ url: u, actor: opts.headers["X-Console-Actor"], groups: opts.headers["X-Console-Groups"] });
  if (!u.includes("/api/internal/related")) return json({ items: [], results: [] });
  if (u.includes("//tickets:")) {
    return json({
      groups: [
        {
          key: "tickets", title: "Tickets", count: 7, summary: "7 offene Tickets",
          moreUrl: "https://tickets.beispiel.test/#/tickets",
          items: [
            ...Array.from({ length: 8 }, (_, i) => ({ ref: `emha:tickets:ticket:${i + 1}`, title: `T-${i + 1} Drucker`, url: `https://tickets.beispiel.test/#/tickets/${i + 1}`, state: "offen", tone: "info", when: "2026-10-01T08:00:00Z" })),
          ],
        },
        { key: "boese", title: "Böse", count: 1, items: [{ ref: "emha:../etc", title: "<b>x</b>", url: "javascript:alert(1)", state: "x".repeat(99), tone: "pink", when: "gestern" }] },
        { key: "leer", title: "Leer", count: 0, items: [] },
        { title: "", count: 3, items: [] },
      ],
    });
  }
  if (u.includes("//know:")) return json({ groups: [{ key: "entries", title: "Wissenseinträge", count: 1, summary: "1 Wissenseintrag", items: [{ ref: "emha:know:entry:9", title: "VPN einrichten", url: "https://know.beispiel.test/?entry=9" }] }] });
  if (u.includes("//doku:")) return json({ groups: [{ key: "credentials", title: "Zugangsdaten", count: 3, summary: "Zugangsdaten vorhanden", detail: "3 vorhanden", items: [] }] });
  if (u.includes("//runbooks:")) return new Response("{}", { status: 404 });
  if (u.includes("//status:")) return new Promise((resolve, reject) => { opts.signal.addEventListener("abort", () => reject(new Error("aborted"))); });
  return json({ groups: [] });
};

let customerId = "";
before(async () => {
  const app = createApp({ fetch: fakeFetch, consoleTimeoutMs: 40 });
  server = await listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH", city: "Ulm" } })).data.customer.id;
});
after(() => server && server.close());

const relatedAsked = () => asked.filter((a) => a.url.includes("/api/internal/related"));

test("related: ungültige oder fehlende Referenz ist 400, kein Fan-out", async () => {
  asked.length = 0;
  for (const q of ["", "?ref=", "?ref=emha:tickets:ticket:abc", "?ref=emha:../../x:y:1", "?ref=emha:tickets:ticket:1&customer=123", "?ref=emha:pass:vault:1"]) {
    const r = await call("GET", `/api/console/related${q}`, { headers: CONSOLE });
    assert.equal(r.status, 400, `400 erwartet für ${q}`);
  }
  assert.equal(relatedAsked().length, 0);
});

test("related: Ohne Console-Geheimnis 401 — die Route hängt an derselben Sperre wie alle Console-Routen", async () => {
  const r = await call("GET", "/api/console/related?ref=emha:tickets:ticket:1", { headers: AUTH });
  assert.equal(r.status, 401);
});

test("related: führt die Gruppen der Module zusammen, misstrauisch gelesen, höchstens fünf Einträge", async () => {
  asked.length = 0;
  const r = await call("GET", `/api/console/related?ref=emha:doku:device:12&customer=${C}&label=PC-01`, { headers: CONSOLE });
  assert.equal(r.status, 200);
  assert.equal(r.data.ref, "emha:doku:device:g12", "die Referenz kommt normalisiert zurück");
  const byKey = Object.fromEntries(r.data.groups.map((g) => [`${g.app}:${g.key}`, g]));
  const t = byKey["tickets:tickets"];
  assert.equal(t.appLabel, "Service Desk");
  assert.equal(t.count, 7);
  assert.equal(t.summary, "7 offene Tickets");
  assert.equal(t.items.length, MAX_ITEMS);
  assert.deepEqual(t.items[0], { ref: "emha:tickets:ticket:1", title: "T-1 Drucker", url: "https://tickets.beispiel.test/#/tickets/1", state: "offen", tone: "info", when: "2026-10-01T08:00:00.000Z" });
  assert.equal(t.moreUrl, "https://tickets.beispiel.test/#/tickets");
  const boese = byKey["tickets:boese"].items[0];
  assert.equal(boese.ref, null, "kaputte Referenz fällt weg");
  assert.equal(boese.url, null, "javascript:-Link fällt weg");
  assert.equal(boese.title, "<b>x</b>", "Text bleibt Text — gerendert wird er im Chip als Text");
  assert.equal(boese.state.length, 30);
  assert.equal(boese.tone, null);
  assert.equal(boese.when, null);
  assert.ok(!byKey["tickets:leer"], "Gruppe mit 0 und ohne Einträge entfällt");
  assert.equal(r.data.groups.filter((g) => !g.title).length, 0, "Gruppe ohne Titel entfällt");
  assert.equal(byKey["know:entries"].summary, "1 Wissenseintrag");
  assert.equal(byKey["doku:credentials"].count, 3);
  assert.deepEqual(byKey["doku:credentials"].items, []);
  assert.equal(byKey["doku:credentials"].detail, "3 vorhanden");
  assert.equal(t.detail, null);
  // Ausfälle: runbooks kennt die Route nicht (404), status hängt.
  assert.deepEqual(r.data.degraded.map((d) => `${d.module}:${d.reason}`).sort(), ["runbooks:unavailable", "status:timeout"]);
  // Abfrage an die Module: normalisierte Referenz, Kunde, Name; Aufrufer reist mit.
  const tk = relatedAsked().find((a) => a.url.includes("//tickets:"));
  const qs = new URL(tk.url).searchParams;
  assert.equal(qs.get("ref"), "emha:doku:device:g12");
  assert.equal(qs.get("customer"), C);
  assert.equal(qs.get("label"), "PC-01");
  assert.equal(tk.actor, "a.schmidt");
  assert.match(tk.groups, /admins/);
});

test("related: nur Module, die der Nutzer sehen darf — ohne tool-doku/tool-know werden sie gar nicht gefragt", async () => {
  asked.length = 0;
  const r = await call("GET", "/api/console/related?ref=emha:tickets:ticket:5", { headers: AZUBI });
  assert.equal(r.status, 200);
  const hosts = relatedAsked().map((a) => new URL(a.url).hostname).sort();
  assert.ok(!hosts.includes("doku") && !hosts.includes("know") && !hosts.includes("share"), `zu viel gefragt: ${hosts}`);
  assert.ok(hosts.includes("tickets") && hosts.includes("emergency"), "offene Module werden gefragt");
  assert.ok(!r.data.groups.some((g) => g.app === "doku" || g.app === "know"));
  assert.ok(!r.data.degraded.some((d) => d.module === "doku"), "kein Zugriff ist nicht „nicht erreichbar“");
  assert.ok(!hosts.includes("customers"), "der Kundenstamm fragt sich nicht selbst");
  assert.ok(!hosts.includes("pass") && !hosts.includes("labels"), "pass und labels haben keine related-Route");
});

test("related: Kunden-Referenz trägt sich selbst als Kundenkontext; ein zusammengeführter Kunde liefert nichts", async () => {
  asked.length = 0;
  const r = await call("GET", `/api/console/related?ref=emha:customers:customer:${customerId}`, { headers: CONSOLE });
  assert.equal(r.status, 200);
  const tk = relatedAsked().find((a) => a.url.includes("//tickets:"));
  assert.equal(new URL(tk.url).searchParams.get("customer"), customerId);
  // Unbekannter Kunde: keine Gruppen, kein Fan-out.
  asked.length = 0;
  const unknown = await call("GET", "/api/console/related?ref=emha:customers:customer:99999999-2222-3333-4444-555555555555", { headers: CONSOLE });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.data.groups, []);
  assert.equal(relatedAsked().length, 0);
});

test("related: Mengenbremse je Nutzer (429), andere Nutzer unberührt", async () => {
  const LIMIT = require("../console-api").RELATED_LIMIT_PER_MIN;
  const who = { ...CONSOLE, "X-Authentik-Username": "b.bremse" };
  let last;
  for (let i = 0; i <= LIMIT; i++) last = await call("GET", "/api/console/related?ref=emha:know:entry:1", { headers: who });
  assert.equal(last.status, 429);
  const other = await call("GET", "/api/console/related?ref=emha:know:entry:1", { headers: { ...CONSOLE, "X-Authentik-Username": "c.anders" } });
  assert.equal(other.status, 200);
});

// --- Bibliothek direkt: Cache mit gestellter Uhr -----------------------------------------------
test("related(): Cache 30 s je (Nutzer, ref) — zweiter Aufruf fragt nicht erneut, anderer Nutzer schon", async () => {
  let now = 1_000_000;
  const cache = createCache({ now: () => now });
  let calls = 0;
  const fetchImpl = async () => { calls++; return json({ groups: [{ key: "x", title: "X", count: 1, items: [] }] }); };
  const opts = (actor) => ({ query: { ref: { app: "know", type: "entry", id: "1", ref: "emha:know:entry:1" }, customer: null, label: null }, groups: ["tool-know"], actor, secret: "s", fetchImpl, cache, timeoutMs: 50 });
  await related(null, opts("a.anna"));
  const first = calls;
  assert.ok(first > 0);
  await related(null, opts("a.anna"));
  assert.equal(calls, first, "derselbe Nutzer, dieselbe Referenz: aus dem Cache");
  await related(null, opts("b.bert"));
  assert.ok(calls > first, "anderer Nutzer: eigener Eintrag (Antworten sind nach seinen Rechten gefiltert)");
  const afterSecond = calls;
  now += TTL_MS + 1;
  await related(null, opts("a.anna"));
  assert.ok(calls > afterSecond, "nach 30 s frisch gefragt");
  assert.equal(TTL_MS, 30000);
});

test("sanitizeRelatedGroups: kein Objekt, keine Liste, zu viele Gruppen", () => {
  assert.deepEqual(sanitizeRelatedGroups(null, "tickets", "Service Desk"), []);
  assert.deepEqual(sanitizeRelatedGroups({ groups: "x" }, "tickets", "Service Desk"), []);
  const many = { groups: Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`, title: `G${i}`, count: 1 })) };
  assert.equal(sanitizeRelatedGroups(many, "tickets", "Service Desk").length, 6);
  const g = sanitizeRelatedGroups({ groups: [{ title: "Tickets", count: 2 }] }, "tickets", "Service Desk")[0];
  assert.equal(g.summary, "2 Tickets", "ohne summary: Zahl und Titel");
  assert.equal(g.app, "tickets", "das Modul wird erzwungen");
  const neg = sanitizeRelatedGroups({ groups: [{ title: "T", count: -3, items: [{ title: "a" }] }] }, "tickets", "x")[0];
  assert.equal(neg.count, null, "negative Zahl ist keine Zahl");
});
