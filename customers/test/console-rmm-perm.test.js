// Nachbesserung Welle G (Befund 1, mittel): RMM-Inhalte der Console nur mit dem Recht „RMM ansehen“ (rmm.view).
// doku kennzeichnet seine Befunde, Kacheln und Zeilen mit `perm`; der Kundenstamm erzwingt es JEDES MAL beim
// Ausliefern je Nutzer — im Dashboard (Queue, Kennzahlen), in „Heute“ und der Glocke, in der Kundenakte
// (Cockpit, Probleme eines Kunden). Getestet mit BEIDEN Rollen: ohne Recht sieht der Nutzer nichts davon,
// mit Recht (und als Admin) bleibt alles wie vorher.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-rmm-perm-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { ALL_KEYS, clearCache: clearPermsCache } = require("@emha/stack-core/stack-perms");
const { sanitizeAttentionItems, sanitizeSummaryItems, permOf } = require("../lib/console/fanout");
const { visibleItems, permissionSet, GATED_PERMS } = require("../lib/console/attention");
const { withoutGatedItems } = require("../lib/cockpit");

// --- Bausteine ------------------------------------------------------------------------------------
const MIN = 60 * 1000;
const CUSTOMER = { id: "11111111-2222-4333-8444-555555555555", name: "Musterbau GmbH" };

function attentionItem(id, extra = {}) {
  return {
    id, severity: "warning", problem: `Meldung ${id}`, customer: CUSTOMER, kind: "alarm",
    since: new Date(Date.now() - 120 * MIN).toISOString(), dueAt: new Date(Date.now() - 120 * MIN).toISOString(),
    object: { type: "Test", label: `Objekt ${id}`, url: "https://doku.beispiel.test/#/x" },
    action: { label: "Öffnen", url: "https://doku.beispiel.test/#/x" }, ...extra,
  };
}
// Was doku liefert: RMM-Befunde mit perm, Ablaufbefunde ohne.
const RMM_IDS = ["doku:agent-offline:3", "doku:alert:9", "doku:grundschutz-software:c1", "doku:mesh-unsynced:c1"];
const OPEN_IDS = ["doku:license:4", "doku:warranty:5"];
const DOKU_ATTENTION = [
  attentionItem("doku:agent-offline:3", { perm: "rmm.view", owner: "r.mit", ownerName: "Rita Mit", object: { type: "Agent", label: "srv-geheim-01", url: "https://doku.beispiel.test/#/agenten" } }),
  attentionItem("doku:alert:9", { perm: "rmm.view", severity: "critical", owner: "b.ohne", ownerName: "Ben Ohne", problem: "Platte voll — srv-geheim-01" }),
  attentionItem("doku:grundschutz-software:c1", { perm: "rmm.view", kind: "abgleich", problem: "2 Geräte mit verbotener Software" }),
  attentionItem("doku:mesh-unsynced:c1", { perm: "rmm.view", kind: "abgleich", problem: "2 Geräte nicht abgleichbar (Fernsteuerung)" }),
  attentionItem("doku:license:4", { kind: "frist", problem: "Lizenz läuft ab am 2026-10-12" }),
  attentionItem("doku:warranty:5", { kind: "frist", problem: "Garantie läuft ab am 2026-10-14", owner: "b.ohne" }),
];
const TICKET_ATTENTION = [attentionItem("1", { kind: "sla", problem: "SLA läuft ab" })];

// Cockpit-Kacheln von doku, wie buildSummary sie nach der Kennzeichnung liefert.
// „Geräte“ ist frei, die Zahl „davon n mit Problemen“ zählt aber offene RMM-Alarme mit und steht deshalb in `withPerm` (Welle J).
const DOKU_SUMMARY = [
  { kind: "count", label: "Geräte", value: 4, url: "https://doku.beispiel.test/#/geraet", withPerm: { perm: "rmm.view", value: "4, davon 2 mit Problemen", severity: "warning" } },
  { kind: "alarm", label: "Offene Alarme", value: 2, url: "https://doku.beispiel.test/#/alarme", severity: "warning", perm: "rmm.view" },
  { kind: "count", label: "Grundschutz", value: "80 % · 1 Abweichung hoch", url: "https://doku.beispiel.test/#/grundschutz", severity: "warning", perm: "rmm.view" },
  { kind: "count", label: "Neue RMM-Kachel", value: 1, url: "https://doku.beispiel.test/#/neu", perm: "rmm.view" },
  { kind: "device", label: "srv-geheim-01", value: "nicht erreichbar", severity: "critical", url: "https://doku.beispiel.test/#/agenten", perm: "rmm.view" },
];
// Dasselbe von einem doku OHNE Kennzeichnung (ältere Stände beim Ausrollen): nur die Beschriftungsregel greift.
// Ein solches doku kennt auch `withPerm` nicht: die Zählung mit den RMM-Alarmen steht noch im freien Wert der Kachel „Geräte“.
const DOKU_SUMMARY_UNMARKED = DOKU_SUMMARY.filter((i) => i.label !== "Neue RMM-Kachel")
  .map(({ perm, withPerm, ...rest }) => (withPerm ? { ...rest, value: withPerm.value, severity: withPerm.severity } : rest));
let dokuSummary = DOKU_SUMMARY;

// --- Rollen ---------------------------------------------------------------------------------------
// Die Rechte kommen von einer Attrappe der Einstellungen, je Nutzer. b.gesperrt: die Auskunft scheitert (500).
const PERMS_OF = {
  "b.ohne": ALL_KEYS.filter((k) => k !== "rmm.view"),
  "r.mit": ALL_KEYS,
};
let settingsHits = 0;
const settings = http.createServer((req, res) => {
  settingsHits += 1;
  const user = new URL(req.url, "http://x").searchParams.get("user");
  if (user === "b.gesperrt") {
    res.statusCode = 500;
    return res.end("{}");
  }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ roles: ["rolle"], permissions: PERMS_OF[user] || [] }));
});

const CONSOLE = { ...AUTH, "X-Console-Auth": "console-geheim" }; // a.schmidt, admins
const staff = (username) => ({
  "X-Internal-Auth": "test", "X-Console-Auth": "console-geheim",
  "X-Authentik-Username": username, "X-Authentik-Name": username, "X-Authentik-Email": `${username}@example`,
  "X-Authentik-Groups": "tool-customers|tool-doku|tool-tickets",
});
const OHNE = staff("b.ohne");
const MIT = staff("r.mit");
const GESPERRT = staff("b.gesperrt");

let server;
let base = "";
const call = caller(() => base);
let customerId = "";

const fakeFetch = async (url) => {
  const u = String(url);
  const json = (body) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  if (u.includes("//doku:") && u.includes("/attention")) return json({ items: DOKU_ATTENTION });
  if (u.includes("//doku:")) return json({ items: dokuSummary });
  if (u.includes("//tickets:") && u.includes("/attention")) return json({ items: TICKET_ATTENTION });
  return json({ items: [], results: [] });
};

before(async () => {
  await new Promise((r) => settings.listen(0, "127.0.0.1", r));
  require("@emha/stack-core/service-auth-testkit").on("customers", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  const { createApp } = require("../server");
  server = await listen(createApp({ fetch: fakeFetch, consoleTimeoutMs: 500, cockpitTimeoutMs: 500, cockpitApps: [{ slug: "doku", label: "Dokumentation" }, { slug: "tickets", label: "Service Desk" }] }));
  base = `http://127.0.0.1:${server.address().port}`;
  customerId = (await call("POST", "/api/customers", { body: { name: "Rmmperm GmbH" } })).data.customer.id;
});
after(() => {
  server.close();
  settings.close();
  require("@emha/stack-core/service-auth-testkit").off("customers", "settings");
  delete process.env.SETTINGS_URL;
});

const ids = (r) => r.data.items.map((i) => i.id);

// --- Bausteine, rein ------------------------------------------------------------------------------
test("permOf: ohne Angabe kein Schloss, mit Angabe ein Schlüssel, Unlesbares wird zum Schloss, das nur Admins öffnen", () => {
  assert.equal(permOf(undefined), null);
  assert.equal(permOf(null), null);
  assert.equal(permOf(""), null);
  assert.equal(permOf("rmm.view"), "rmm.view");
  assert.equal(permOf("  rmm.view \n"), "rmm.view");
  assert.equal(permOf("x".repeat(500)).length, 64, "gekappt");
  assert.equal(permOf("   "), "?", "nur Leerraum ist verkehrt angegeben, nicht abwesend");
  assert.equal(permOf(false), "false");
});

test("sanitizeAttentionItems und sanitizeSummaryItems behalten perm, ohne Angabe bleibt das Feld weg", () => {
  const att = sanitizeAttentionItems({ items: [{ id: "a", problem: "x", perm: "rmm.view" }, { id: "b", problem: "y" }, { id: "c", problem: "z", perm: { böse: 1 } }] }, "doku");
  assert.equal(att[0].perm, "rmm.view");
  assert.ok(!("perm" in att[1]), "ohne Angabe kein Feld");
  assert.ok(att[2].perm && att[2].perm !== "rmm.view", "verkehrte Angabe bleibt ein Schloss, öffnet nie");
  const sum = sanitizeSummaryItems({ items: [{ label: "A", value: 1, perm: "rmm.view" }, { label: "B", value: 2 }] });
  assert.equal(sum[0].perm, "rmm.view");
  assert.ok(!("perm" in sum[1]));
});

test("permissionSet und visibleItems: Admin alles, sonst nur Einträge ohne Recht oder mit vorhandenem; perm verlässt den Kundenstamm nie", () => {
  const items = [{ id: "a" }, { id: "b", perm: "rmm.view" }, { id: "c", perm: "doku.secrets" }];
  assert.equal(permissionSet(["admins"], new Set()), null, "Admin: keine Einschränkung");
  assert.equal(permissionSet(["tool-doku"], undefined).size, 0, "ohne Auskunft die leere Menge");
  assert.equal(permissionSet(["tool-doku"], null).size, 0, "null heißt für Nicht-Admins nicht „alles“");
  assert.deepEqual(visibleItems(items, null).map((i) => i.id), ["a", "b", "c"]);
  assert.deepEqual(visibleItems(items, new Set()).map((i) => i.id), ["a"]);
  assert.deepEqual(visibleItems(items, new Set(["rmm.view"])).map((i) => i.id), ["a", "b"]);
  assert.ok(visibleItems(items, null).every((i) => !("perm" in i)));
  assert.ok(visibleItems(items, new Set(["rmm.view"])).every((i) => !("perm" in i)));
  assert.deepEqual(GATED_PERMS, ["rmm.view"]);
});

test("withoutGatedItems: neue Hülle je Aufrufer, Zwischenspeicher bleibt unverändert, perm wird entfernt", () => {
  const apps = [{ slug: "tickets", ok: true, items: [{ label: "T", value: 1 }] }, { slug: "doku", ok: true, items: [{ label: "A", value: 1 }, { label: "B", value: 2, perm: "rmm.view" }] }];
  const copy = JSON.parse(JSON.stringify(apps));
  const without = withoutGatedItems(apps, () => false);
  assert.deepEqual(without[1].items.map((i) => i.label), ["A"]);
  assert.strictEqual(without[0], apps[0], "App ohne Kennzeichnung bleibt dieselbe");
  const withRight = withoutGatedItems(apps, (key) => key === "rmm.view");
  assert.deepEqual(withRight[1].items, [{ label: "A", value: 1 }, { label: "B", value: 2 }]);
  assert.deepEqual(apps, copy, "die Eingabe wird nie verändert");
  assert.deepEqual(withoutGatedItems(undefined, () => true), []);
});

// --- Queue (Dashboard: Offene Probleme, Kennzahlen) -----------------------------------------------
test("Queue: ohne rmm.view fehlen alle RMM-Befunde samt Text, die übrigen bleiben", async () => {
  const r = await call("GET", "/api/console/attention", { headers: OHNE });
  assert.equal(r.status, 200);
  assert.deepEqual(ids(r).sort(), [...OPEN_IDS.map((i) => i), "tickets:1"].sort());
  assert.deepEqual(r.data.restricted, ["rmm.view"], "die Oberfläche erfährt, was fehlt");
  const dump = JSON.stringify(r.data);
  assert.ok(!dump.includes("srv-geheim-01"), "kein Rechnername");
  assert.ok(!dump.includes("verbotener Software") && !dump.includes("Fernsteuerung"), "kein Befundtext");
  assert.ok(!dump.includes("perm"), "das Feld perm verlässt den Kundenstamm nicht");
});

test("Queue: mit rmm.view und als Admin bleibt alles wie vorher (gleiche Einträge, gleiche Zahlen)", async () => {
  const mit = await call("GET", "/api/console/attention", { headers: MIT });
  const admin = await call("GET", "/api/console/attention", { headers: CONSOLE });
  const all = [...RMM_IDS, ...OPEN_IDS, "tickets:1"].sort();
  assert.deepEqual(ids(mit).sort(), all);
  assert.deepEqual(ids(admin).sort(), all);
  assert.deepEqual(mit.data.restricted, []);
  assert.deepEqual(admin.data.restricted, []);
  assert.deepEqual(mit.data.items, admin.data.items, "mit dem Recht sieht er dasselbe wie ein Admin");
  assert.equal(mit.data.items.length, 7);
  assert.ok(!JSON.stringify(mit.data).includes('"perm"'));
});

test("Queue: Kennzahlen des Dashboards — Offene Alarme und Geräte offline zählen für Nutzer ohne Recht keine RMM-Befunde", async () => {
  // Das Dashboard zählt aus der Queue (dashboard/app.js PRESETS): kind alarm bzw. Agent. Die Zahlen folgen der Auslieferung.
  const alarms = (r) => r.data.items.filter((i) => i.kind === "alarm" && !(i.module === "doku" && i.object.type === "Agent"));
  const offline = (r) => r.data.items.filter((i) => i.module === "doku" && i.object.type === "Agent");
  const ohne = await call("GET", "/api/console/attention", { headers: OHNE });
  const mit = await call("GET", "/api/console/attention", { headers: MIT });
  assert.equal(offline(ohne).length, 0);
  assert.equal(offline(mit).length, 1);
  assert.equal(alarms(ohne).length, 0, "ohne Recht keine RMM-Alarme");
  assert.ok(alarms(mit).length >= 1);
});

test("Queue: „meine Arbeit“ und der Kundenfilter folgen demselben Recht", async () => {
  // doku:alert:9 gehört b.ohne (owner) — ohne Recht darf er sie auch dort nicht sehen. Mit Recht sieht r.mit seine.
  const own = await call("GET", "/api/console/attention?includeMine=1", { headers: OHNE });
  assert.deepEqual(own.data.mine.map((i) => i.id), ["doku:warranty:5"]);
  const onlyMine = await call("GET", "/api/console/attention?mine=1", { headers: OHNE });
  assert.deepEqual(ids(onlyMine), ["doku:warranty:5"]);
  const mineMit = await call("GET", "/api/console/attention?includeMine=1", { headers: MIT });
  assert.deepEqual(mineMit.data.mine.map((i) => i.id), ["doku:agent-offline:3"]);
  const byCustomer = await call("GET", `/api/console/attention?customer=${CUSTOMER.id}`, { headers: OHNE });
  assert.deepEqual(ids(byCustomer).sort(), [...OPEN_IDS, "tickets:1"].sort());
  const mitByCustomer = await call("GET", `/api/console/attention?customer=${CUSTOMER.id}`, { headers: MIT });
  assert.equal(mitByCustomer.data.items.length, 7);
});

test("Queue: eine Änderung der Rechte wirkt sofort auf dieselbe zwischengespeicherte Modulantwort (geprüft wird beim Ausliefern, nicht im Zwischenspeicher)", async () => {
  const wechsel = staff("w.wechsel");
  PERMS_OF["w.wechsel"] = ALL_KEYS.filter((k) => k !== "rmm.view");
  clearPermsCache();
  const erst = await call("GET", "/api/console/attention", { headers: wechsel });
  assert.deepEqual(ids(erst).sort(), [...OPEN_IDS, "tickets:1"].sort());
  // Rolle geändert; die Modulantwort liegt noch im Zwischenspeicher des Fan-outs (30 s).
  PERMS_OF["w.wechsel"] = ALL_KEYS;
  clearPermsCache();
  const dann = await call("GET", "/api/console/attention", { headers: wechsel });
  assert.deepEqual(ids(dann).sort(), [...RMM_IDS, ...OPEN_IDS, "tickets:1"].sort());
  // …und zurück: dieselbe Antwort aus dem Zwischenspeicher, jetzt wieder gefiltert.
  PERMS_OF["w.wechsel"] = ALL_KEYS.filter((k) => k !== "rmm.view");
  clearPermsCache();
  const zurueck = await call("GET", "/api/console/attention", { headers: wechsel });
  assert.deepEqual(ids(zurueck).sort(), [...OPEN_IDS, "tickets:1"].sort());
});

test("Queue: fail-closed — scheitert die Rechteauskunft, bleiben RMM-Befunde zu, Admins brauchen keine Auskunft", async () => {
  const hitsBefore = settingsHits;
  const r = await call("GET", "/api/console/attention", { headers: GESPERRT });
  assert.equal(r.status, 200);
  assert.deepEqual(ids(r).sort(), [...OPEN_IDS, "tickets:1"].sort());
  assert.deepEqual(r.data.restricted, ["rmm.view"]);
  assert.ok(settingsHits > hitsBefore, "es wurde nachgefragt");
  const before = settingsHits;
  await call("GET", "/api/console/attention", { headers: CONSOLE });
  assert.equal(settingsHits, before, "Admins: keine Nachfrage bei den Einstellungen");
});

// --- „Heute“ und Glocke ----------------------------------------------------------------------------
test("Heute und Glocke: ohne rmm.view zählt und zeigt nichts aus dem RMM", async () => {
  const todayOhne = await call("GET", "/api/console/today", { headers: OHNE });
  const todayMit = await call("GET", "/api/console/today", { headers: MIT });
  assert.equal(todayOhne.status, 200);
  const idsOhne = todayOhne.data.items.map((i) => i.id);
  const idsMit = todayMit.data.items.map((i) => i.id);
  for (const id of RMM_IDS) {
    assert.ok(idsMit.includes(id), `${id} fehlt MIT Recht`);
    assert.ok(!idsOhne.includes(id), `${id} steht OHNE Recht in Heute`);
  }
  assert.ok(idsOhne.includes("doku:license:4") && idsOhne.includes("tickets:1"));
  assert.ok(!JSON.stringify(todayOhne.data).includes("srv-geheim-01"));
  assert.ok(!JSON.stringify(todayMit.data).includes('"perm"'));
  const bellOhne = await call("GET", "/api/console/bell", { headers: OHNE });
  const bellMit = await call("GET", "/api/console/bell", { headers: MIT });
  assert.equal(bellMit.data.due.overdue - bellOhne.data.due.overdue, RMM_IDS.length, "genau die RMM-Befunde fehlen in der Glocke");
});

// --- Kundenakte (Cockpit) --------------------------------------------------------------------------
const dokuLabels = (r) => r.data.apps.find((a) => a.slug === "doku").items.map((i) => i.label);
const dokuGeraete = (r) => r.data.apps.find((a) => a.slug === "doku").items.find((i) => i.label === "Geräte");

test("Cockpit: ohne rmm.view fehlen Offene Alarme, Grundschutz, jede neue RMM-Kachel und die stillen Rechner", async () => {
  dokuSummary = DOKU_SUMMARY;
  const ohne = await call("GET", `/api/customers/${customerId}/cockpit`, { headers: OHNE });
  assert.equal(ohne.status, 200);
  assert.deepEqual(dokuLabels(ohne), ["Geräte"]);
  assert.ok(!JSON.stringify(ohne.data).includes("srv-geheim-01"), "kein Rechnername");
  assert.ok(!JSON.stringify(ohne.data).includes('"perm"'));
  // Welle J: die Kachel „Geräte“ bleibt, aber ohne die Zählung der Geräte mit RMM-Alarmen und ohne zweite Fassung.
  assert.deepEqual(dokuGeraete(ohne), { kind: "count", label: "Geräte", value: 4, url: "https://doku.beispiel.test/#/geraet" });
  assert.ok(!JSON.stringify(ohne.data).includes("Problemen"));
  assert.ok(!JSON.stringify(ohne.data).includes("withPerm"));
});

test("Cockpit: mit rmm.view und als Admin bleibt alles wie vorher, perm wird nicht ausgeliefert", async () => {
  dokuSummary = DOKU_SUMMARY;
  const want = ["Geräte", "Offene Alarme", "Grundschutz", "Neue RMM-Kachel", "srv-geheim-01"];
  for (const headers of [MIT, CONSOLE]) {
    const r = await call("GET", `/api/customers/${customerId}/cockpit`, { headers });
    assert.deepEqual(dokuLabels(r), want);
    assert.ok(!JSON.stringify(r.data).includes('"perm"'));
    // Mit dem Recht und als Admin unverändert: die volle Fassung der Kachel „Geräte“, ohne Rohfeld.
    assert.equal(dokuGeraete(r).value, "4, davon 2 mit Problemen");
    assert.equal(dokuGeraete(r).severity, "warning");
    assert.ok(!JSON.stringify(r.data).includes("withPerm"));
  }
  const again = await call("GET", `/api/customers/${customerId}/cockpit`, { headers: MIT });
  const none = await call("GET", `/api/customers/${customerId}/cockpit`, { headers: OHNE });
  const again2 = await call("GET", `/api/customers/${customerId}/cockpit`, { headers: MIT });
  assert.deepEqual(dokuLabels(none), ["Geräte"]);
  assert.deepEqual(dokuLabels(again2), want, "der Zwischenspeicher wurde durch die Auslieferung ohne Recht nicht verändert");
  assert.deepEqual(dokuLabels(again), want);
});

test("Cockpit: ein doku ohne Kennzeichnung (Übergang) verliert für Nutzer ohne Recht trotzdem die bekannten RMM-Zeilen und die stillen Rechner", async () => {
  dokuSummary = DOKU_SUMMARY_UNMARKED;
  try {
    // anderer Kunde, damit der Zwischenspeicher (15 s) nicht die Antwort des vorigen Tests liefert
    const other = (await call("POST", "/api/customers", { body: { name: "Ohne Kennzeichnung AG" } })).data.customer.id;
    const ohne = await call("GET", `/api/customers/${other}/cockpit`, { headers: OHNE });
    assert.deepEqual(dokuLabels(ohne), ["Geräte"]);
    // Auch die Zählung „davon n mit Problemen“ eines älteren doku (RMM-Alarme im freien Wert) fällt auf die nackte Zahl.
    assert.deepEqual(dokuGeraete(ohne), { kind: "count", label: "Geräte", value: 4, url: "https://doku.beispiel.test/#/geraet" });
    const mit = await call("GET", `/api/customers/${other}/cockpit`, { headers: MIT });
    assert.deepEqual(dokuLabels(mit), ["Geräte", "Offene Alarme", "Grundschutz", "srv-geheim-01"]);
    assert.equal(dokuGeraete(mit).value, "4, davon 2 mit Problemen");
  } finally {
    dokuSummary = DOKU_SUMMARY;
  }
});

test("Cockpit: scheitert die Rechteauskunft, bleiben die RMM-Zeilen zu (fail-closed)", async () => {
  dokuSummary = DOKU_SUMMARY;
  const other = (await call("POST", "/api/customers", { body: { name: "Gesperrt GmbH" } })).data.customer.id;
  const r = await call("GET", `/api/customers/${other}/cockpit`, { headers: GESPERRT });
  assert.equal(r.status, 200);
  assert.deepEqual(dokuLabels(r), ["Geräte"]);
  assert.equal(dokuGeraete(r).value, 4, "ohne Auskunft auch nicht die volle Fassung der Kachel „Geräte“");
  assert.ok(!JSON.stringify(r.data).includes("Problemen"));
});
