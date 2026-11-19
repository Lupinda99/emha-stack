// Pauschalen je Gerät/Benutzer (Welle 3): Konfiguration, Stichtag, Mindestmenge, Staffel, Zählung
// aus doku (gemockt), Snapshot-Unveränderlichkeit nach dem Festschreiben, Storno-Übernahme,
// Demo-Ausschluss, Export-Zeilen und das Recht „Preise sehen".
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-unit-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

// Nachgebautes settings: d.buch darf Verträge verwalten, sieht aber keine Preise.
const ROLES = { "d.buch": ["tickets.alle-sehen", "vertraege.verwalten", "abrechnung.sehen"] };
const settings = http.createServer((req, res) => {
  const user = new URL(req.url, "http://x").searchParams.get("user");
  const permissions = ROLES[user];
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(permissions ? { source: "rollen", roles: ["Test"], permissions } : { source: "standard", roles: [], permissions: require("@emha/stack-core/stack-perms").STANDARD_KEYS }));
});

const { getDb } = require("../lib/db");
const UP = require("../lib/unit-pricing");
const B = require("../lib/billing");
const F = require("@emha/stack-core/billing-formats");
const { createApp } = require("../server");

const who = (username, groups = "tool-tickets") => ({
  "X-Internal-Auth": "test", "X-Authentik-Username": username, "X-Authentik-Name": username, "X-Authentik-Email": `${username}@example.test`, "X-Authentik-Groups": groups,
});
const ADMIN = who("a.schmidt", "admins");
const BUCH = who("d.buch");

// doku-Antwort je Kunde (lokale Kennung) — die Tests ändern sie zwischendurch.
const dokuData = new Map();
let fetchCalls = 0;
async function fetchUnitCounts(customerId) {
  fetchCalls += 1;
  const d = dokuData.get(customerId);
  if (!d) return { available: false, reason: "nicht-gefunden" };
  return { available: true, demo: false, users: { documented: null, m365Licensed: null }, devices: [], ...d };
}

const agents = (n, role, prefix) => Array.from({ length: n }, (_, i) => ({ name: `${prefix}${i + 1}`, role, deviceType: "", os: role.includes("server") || role === "domain-controller" ? "Windows Server 2022" : "Windows 11 Pro" }));
const PRICING = {
  countDay: "monatsletzter", basis: "agenten_doku", userSource: "doku",
  lines: {
    server: { priceCents: 4900, minQty: 1 },
    arbeitsplatz: { priceCents: 1900, minQty: 10, tiers: [{ from: 25, priceCents: 1700 }] },
    netzwerk: { priceCents: 900 },
    benutzer: { priceCents: 450 },
  },
};

let server;
let base;
async function call(method, url, { body, headers = ADMIN, raw = false } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const db = () => getDb();

let customerId;
let contractId;
before(async () => {
  settings.listen(0);
  await new Promise((r) => settings.once("listening", r));
  require("@emha/stack-core/service-auth-testkit").on("tickets", "settings");
  process.env.SETTINGS_URL = `http://127.0.0.1:${settings.address().port}`;
  server = createApp({ fetchUnitCounts }).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  customerId = (await call("POST", "/api/customers", { body: { name: "Pauschal GmbH" } })).data.id;
  const r = await call("POST", "/api/contracts", { body: { customerId, name: "MSP Rundum", kind: "flatrate", period: "monat", periodStart: "2026-03-01", unitPricing: PRICING } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  contractId = r.data.id;
  dokuData.set(customerId, {
    agents: [...agents(4, "windows-server", "SRV"), ...agents(12, "windows-workstation", "PC")],
    devices: [{ name: "SW-Core", kind: "Switch" }, { name: "FW-1", kind: "Firewall" }, { name: "Drucker", kind: "Drucker" }],
    users: { documented: 14, m365Licensed: null },
  });
});
after(() => {
  server.close();
  settings.close();
});

test("validate: ablehnend vor dem Speichern, leer = aus", () => {
  assert.deepEqual(UP.validate(null), { value: null });
  assert.deepEqual(UP.validate({ lines: { server: { priceCents: "" } } }), { value: null }, "ohne Preis keine Pauschale");
  assert.match(UP.validate({ countDay: "tag-31", lines: { server: { priceCents: 100 } } }).error, /Stichtag/);
  assert.match(UP.validate({ lines: { drucker: { priceCents: 100 } } }).error, /Unbekannte Klasse/);
  assert.match(UP.validate({ lines: { server: { priceCents: 100, tiers: [{ from: 10, priceCents: 90 }, { from: 5, priceCents: 80 }] } } }).error, /aufsteigend/);
  assert.match(UP.validate({ userSource: "manuell", lines: { benutzer: { priceCents: 100 } } }).error, /manuell/);
  const ok = UP.validate({ countDay: "tag-15", lines: { server: { priceCents: 4900, minQty: 2 } } }).value;
  assert.equal(ok.countDay, "tag-15");
  assert.equal(ok.basis, "agenten_doku");
  assert.deepEqual(ok.lines.server, { priceCents: 4900, minQty: 2, tiers: [], article: null });
});

test("Stichtag und Monatsfenster", () => {
  assert.equal(UP.countDayOf("2026-02-01", "monatsletzter"), "2026-02-28");
  assert.equal(UP.countDayOf("2026-02-01", "monatserster"), "2026-02-01");
  assert.equal(UP.countDayOf("2026-02-01", "tag-15"), "2026-02-15");
  const c = { active: 1, period_start: "2026-03-10", renews_at: "2026-05-20" };
  const cfg = UP.validate(PRICING).value;
  // Beginn im Zeitraum, ab dem Monat des Vertragsbeginns, nicht nach Ablauf.
  assert.deepEqual(UP.unitWindows(c, cfg, "2026-01-01", "2026-12-31").map((w) => w.start), ["2026-03-01", "2026-04-01", "2026-05-01"]);
  assert.deepEqual(UP.unitWindows(c, cfg, "2026-04-02", "2026-04-30"), [], "Monatsbeginn liegt vor dem Zeitraum");
  assert.deepEqual(UP.unitWindows({ ...c, active: 0 }, cfg, "2026-03-01", "2026-03-31"), []);
});

test("Mindestmenge und Staffel (Mengenstaffel, Menge × Einzelpreis = Betrag)", () => {
  const line = { priceCents: 1900, minQty: 10, tiers: [{ from: 25, priceCents: 1700 }, { from: 50, priceCents: 1500 }] };
  assert.deepEqual(UP.priceFor(line, 4), { qty: 10, unitPriceCents: 1900, amountCents: 19000, minApplied: true });
  assert.deepEqual(UP.priceFor(line, 24), { qty: 24, unitPriceCents: 1900, amountCents: 45600, minApplied: false });
  assert.deepEqual(UP.priceFor(line, 25), { qty: 25, unitPriceCents: 1700, amountCents: 42500, minApplied: false });
  assert.equal(UP.priceFor(line, 60).unitPriceCents, 1500);
});

test("Klassen: Begriffe, Reihenfolge, Rückfall; Zählbasis nur Agenten", () => {
  const terms = UP.normalizeTerms(null);
  assert.equal(UP.classify("domain-controller · Windows Server 2022", terms, "arbeitsplatz"), "server");
  assert.equal(UP.classify("Firewall", terms, "sonstige"), "netzwerk");
  assert.equal(UP.classify("windows-notebook", terms, "arbeitsplatz"), "arbeitsplatz");
  assert.equal(UP.classify("Drucker", terms, "sonstige"), "sonstige");
  const data = { agents: [{ name: "A", role: "windows-server" }, { name: "B", role: "" }], devices: [{ name: "SW", kind: "Switch" }], users: { documented: 3 } };
  const all = UP.buildCount(data, { basis: "agenten_doku" }, terms);
  assert.deepEqual(all.classes, { server: 1, arbeitsplatz: 1, netzwerk: 1, sonstige: 0 });
  const onlyAgents = UP.buildCount(data, { basis: "agenten" }, terms);
  assert.deepEqual(onlyAgents.classes, { server: 1, arbeitsplatz: 1, netzwerk: 0, sonstige: 0 });
  assert.deepEqual(all.list.map((x) => x.name), ["A", "B", "SW"]);
  // Eigene Zuordnung: Drucker als Netzwerkgerät.
  const own = UP.normalizeTerms({ netzwerk: "drucker, switch" });
  assert.equal(UP.classify("Drucker", own, "sonstige"), "netzwerk");
  assert.deepEqual(own.server, UP.DEFAULT_TERMS.server, "nicht angegebene Klasse behält die Vorgabe");
});

test("Vertrag speichert die Konfiguration, Liste zeigt sie; PUT ohne Angabe behält sie", async () => {
  const list = await call("GET", `/api/contracts?customerId=${customerId}`);
  const c = list.data.contracts.find((x) => x.id === contractId);
  assert.equal(c.unitPricing.lines.server.priceCents, 4900);
  const put = await call("PUT", `/api/contracts/${contractId}`, { body: { name: "MSP Rundum", kind: "flatrate", period: "monat", periodStart: "2026-03-01" } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.ok(UP.configOf(db().prepare("SELECT * FROM contracts WHERE id = ?").get(contractId)), "Konfiguration bleibt");
  const bad = await call("PUT", `/api/contracts/${contractId}`, { body: { name: "MSP Rundum", kind: "flatrate", period: "monat", periodStart: "2026-03-01", unitPricing: { lines: { server: { priceCents: -5 } } } } });
  assert.equal(bad.status, 400);
});

let runId;
test("Vorschau: Zählung zum Stichtag, Positionen je Klasse mit Mindestmenge", async () => {
  const p = await call("GET", `/api/billing/preview?month=2026-03&customerId=${customerId}`);
  assert.equal(p.status, 200, JSON.stringify(p.data));
  const units = p.data.items.filter((i) => i.kind === "geraete" || i.kind === "benutzer");
  const by = Object.fromEntries(units.map((i) => [i.text.replace(/^MSP Rundum: /, ""), i]));
  assert.equal(by["Geräte-Pauschale Server 03/2026"].qtyMilli, 4000);
  assert.equal(by["Geräte-Pauschale Server 03/2026"].amountCents, 4 * 4900);
  // 12 Arbeitsplätze, Mindestmenge 10 greift nicht; 2 Netzwerkgeräte; Drucker ohne Preis.
  assert.equal(by["Geräte-Pauschale Arbeitsplatz 03/2026"].amountCents, 12 * 1900);
  assert.equal(by["Geräte-Pauschale Netzwerkgerät 03/2026"].qtyMilli, 2000);
  assert.equal(by["Benutzer-Pauschale 03/2026"].amountCents, 14 * 450);
  assert.ok(!p.data.warnings.some((w) => w.blocking), JSON.stringify(p.data.warnings));
  const count = UP.openCount(db(), contractId, "2026-03-01");
  assert.equal(count.provisional, 0, "Stichtag 31.03.2026 liegt in der Vergangenheit");
  assert.equal(JSON.parse(count.list_json).length, 19);
});

test("Stichtag steht fest: spätere doku-Änderung ändert die Zählung nicht mehr", async () => {
  const before = fetchCalls;
  dokuData.get(customerId).agents.push({ name: "SRV-NEU", role: "windows-server" });
  const p = await call("GET", `/api/billing/preview?month=2026-03&customerId=${customerId}`);
  assert.equal(fetchCalls, before, "feste Zählung wird nicht neu geholt");
  assert.equal(p.data.items.find((i) => i.text.includes("Server 03/2026")).qtyMilli, 4000);
});

test("Festschreiben bindet die Zählung; sie ist danach unveränderlich, der Monat nie doppelt", async () => {
  const created = await call("POST", "/api/billing/runs", { body: { month: "2026-03", customerId } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  runId = created.data.runs[0].id;
  const run = await call("GET", `/api/billing/runs/${runId}`);
  const fin = await call("POST", `/api/billing/runs/${runId}/finalize`, { body: { sha256: run.data.sha256 } });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  const locked = db().prepare("SELECT * FROM device_counts WHERE contract_id = ? AND period_start = '2026-03-01'").all(contractId);
  assert.equal(locked.length, 1);
  assert.equal(locked[0].billing_run_id, runId);
  assert.throws(() => db().prepare("UPDATE device_counts SET classes_json = '{}' WHERE id = ?").run(locked[0].id), /unveränderlich/);
  assert.throws(() => db().prepare("DELETE FROM device_counts WHERE id = ?").run(locked[0].id), /unveränderlich/);
  const again = await call("GET", `/api/billing/preview?month=2026-03&customerId=${customerId}`);
  assert.ok(!again.data.items.some((i) => i.kind === "geraete" || i.kind === "benutzer"), "schon abgerechneter Monat kommt nicht wieder");
  // Zählliste als Anlage zum Lauf.
  const csv = await call("GET", `/api/billing/runs/${runId}/zaehlliste`, { raw: true });
  assert.equal(csv.status, 200);
  const text = await csv.text();
  assert.match(text, /SRV1;RMM-Agent/);
  // Der Test zählt März 2026 erst heute: nach dem Stichtag 31.03. — als nachträglich gekennzeichnet.
  assert.match(text, /;31\.03\.2026;\d\d\.\d\d\.\d{4};nachträglich am \d\d\.\d\d\.\d{4};Server;SRV1;/);
  assert.match(text, /SW-Core;Dokumentation;Switch/);
  assert.ok(!text.includes("SRV-NEU"), "die Zählliste ist der Stand zum Stichtag");
});

test("Export: CSV nimmt die Pauschalen mit (Art, Menge, Einzelpreis, Artikel), DATEV bucht sie im Steuersatz", async () => {
  const snap = B.snapshotOf(db().prepare("SELECT * FROM billing_runs WHERE id = ?").get(runId));
  const cfg = F.normalizeConfig("csv", { columns: ["art", "text", "menge", "einzelpreis", "betrag", "artikel"] }).value;
  const out = F.renderFile("csv", F.document(snap, cfg), cfg);
  const body = out.body.toString("utf8");
  assert.match(body, /Geräte-Pauschale;MSP Rundum: Geräte-Pauschale Server 03\/2026;4;49,00;196,00;/);
  assert.match(body, /Benutzer-Pauschale;MSP Rundum: Benutzer-Pauschale 03\/2026;14;4,50;63,00;/);
  const dcfg = F.normalizeConfig("datev_csv", { consultantNo: "1001", clientNo: "1", defaultDebtor: "10000" }).value;
  const datev = F.renderFile("datev_csv", F.document(snap, dcfg), dcfg);
  assert.ok(!datev.error, datev.error);
  const gross = snap.totals.netCents + snap.totals.taxCents;
  assert.match(datev.body.toString("latin1"), new RegExp(`^${Math.floor(gross / 100)},${String(gross % 100).padStart(2, "0")};"S"`, "m"));
});

test("Storno: die Zählung bleibt am stornierten Lauf, der neue Entwurf übernimmt sie statt neu zu zählen", async () => {
  const c = await call("POST", `/api/billing/runs/${runId}/cancel`, { body: { reason: "Testweise storniert" } });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const before = fetchCalls;
  const p = await call("GET", `/api/billing/preview?month=2026-03&customerId=${customerId}`);
  assert.equal(fetchCalls, before, "nicht aus doku neu gezählt");
  assert.equal(p.data.items.find((i) => i.text.includes("Server 03/2026")).qtyMilli, 4000, "Stand zum Stichtag, nicht der heutige");
  const rows = db().prepare("SELECT * FROM device_counts WHERE contract_id = ? AND period_start = '2026-03-01' ORDER BY id").all(contractId);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].billing_run_id, runId, "alte Zählung hängt weiter am stornierten Lauf");
  assert.equal(rows[1].source, "uebernommen");
  assert.equal(rows[1].copied_from, rows[0].id);
  assert.equal(rows[1].taken_at, rows[0].taken_at, "übernommene Zählung trägt den Zähltag der Vorlage");
  assert.ok(p.data.warnings.some((w) => w.code === "zaehlung_nachtraeglich" && !w.blocking), "Hinweis, nicht blockierend");
});

test("Vor dem Stichtag: vorläufige Zählung blockiert das Festschreiben", async () => {
  const cust = (await call("POST", "/api/customers", { body: { name: "Zukunft AG" } })).data.id;
  await call("POST", "/api/contracts", { body: { customerId: cust, name: "MSP", kind: "flatrate", period: "monat", periodStart: "2026-01-01", unitPricing: { lines: { server: { priceCents: 5000 } } } } });
  dokuData.set(cust, { agents: agents(2, "windows-server", "S") });
  const month = new Date().toISOString().slice(0, 7);
  const created = await call("POST", "/api/billing/runs", { body: { month, customerId: cust } });
  const run = created.data.run;
  const warn = run.warnings.find((w) => w.code === "zaehlung_vorlaeufig");
  const lastDay = UP.countDayOf(`${month}-01`, "monatsletzter");
  if (new Date().toISOString().slice(0, 10) < lastDay) {
    assert.ok(warn && warn.blocking, JSON.stringify(run.warnings));
    const fin = await call("POST", `/api/billing/runs/${run.id}/finalize`, { body: { sha256: run.sha256 } });
    assert.equal(fin.status, 409);
    assert.equal(UP.openCount(db(), db().prepare("SELECT id FROM contracts WHERE customer_id = ?").get(cust).id, `${month}-01`).provisional, 1);
  }
});

test("Demo-Kunde: Zählung nur als Vorschau, nie festgeschrieben; lockCounts verweigert Demo", async () => {
  const cust = (await call("POST", "/api/customers", { body: { name: "Demo-Zählung KG" } })).data.id;
  const r = await call("POST", "/api/contracts", { body: { customerId: cust, name: "MSP", kind: "flatrate", period: "monat", periodStart: "2026-01-01", unitPricing: { lines: { server: { priceCents: 5000 } } } } });
  dokuData.set(cust, { demo: true, agents: agents(3, "windows-server", "D") });
  const p = await call("GET", `/api/billing/preview?month=2026-02&customerId=${cust}`);
  const item = p.data.items.find((i) => i.kind === "geraete");
  assert.equal(item.amountCents, 15000, "Vorschau zeigt Beträge");
  assert.ok(p.data.warnings.some((w) => w.code === "zaehlung_demo" && w.blocking));
  const created = await call("POST", "/api/billing/runs", { body: { month: "2026-02", customerId: cust } });
  const fin = await call("POST", `/api/billing/runs/${created.data.runs[0].id}/finalize`, { body: { sha256: created.data.run.sha256 } });
  assert.equal(fin.status, 409);
  const count = UP.openCount(db(), r.data.id, "2026-02-01");
  assert.equal(count.demo, 1);
  assert.equal(UP.lockCounts(db(), 999, [{ kind: "geraete", detail: { countId: count.id } }]), false);
  assert.equal(db().prepare("SELECT billing_run_id FROM device_counts WHERE id = ?").get(count.id).billing_run_id, null);
});

test("doku nicht erreichbar: offener Punkt statt stiller Null", async () => {
  const cust = (await call("POST", "/api/customers", { body: { name: "Ohne Doku GmbH" } })).data.id;
  await call("POST", "/api/contracts", { body: { customerId: cust, name: "MSP", kind: "flatrate", period: "monat", periodStart: "2026-01-01", unitPricing: { lines: { server: { priceCents: 5000 } } } } });
  const p = await call("GET", `/api/billing/preview?month=2026-02&customerId=${cust}`);
  assert.ok(p.data.warnings.some((w) => w.code === "zaehlung_fehlt" && w.blocking));
  assert.ok(!p.data.items.some((i) => i.kind === "geraete"));
});

test("Manuelle Benutzerzahl braucht keine Zählung", async () => {
  const cust = (await call("POST", "/api/customers", { body: { name: "Manuell GmbH" } })).data.id;
  await call("POST", "/api/contracts", { body: { customerId: cust, name: "User-Flat", kind: "flatrate", period: "monat", periodStart: "2026-01-01", unitPricing: { userSource: "manuell", manualUsers: 7, lines: { benutzer: { priceCents: 300, minQty: 10 } } } } });
  const p = await call("GET", `/api/billing/preview?month=2026-02&customerId=${cust}`);
  const item = p.data.items.find((i) => i.kind === "benutzer");
  assert.equal(item.qtyMilli, 10000, "Mindestmenge 10");
  assert.equal(item.amountCents, 3000);
  assert.match(item.text, /gezählt 7, Mindestmenge 10/);
});

test("Rechte: ohne „Preise sehen“ keine Preise am Vertrag, kein Abrechnungszugriff, Konfiguration bleibt beim Speichern", async () => {
  await call("GET", "/api/me", { headers: BUCH });
  const list = await call("GET", `/api/contracts?customerId=${customerId}`, { headers: BUCH });
  assert.equal(list.status, 200);
  const c = list.data.contracts.find((x) => x.id === contractId);
  assert.equal(c.unitPricing, undefined, "Preiskonfiguration ausgeblendet");
  assert.ok(c.unitOverview, "Zählung bleibt sichtbar");
  assert.equal(c.unitOverview.netCents, undefined);
  assert.ok(c.unitOverview.lines.every((l) => l.amountCents === undefined && l.unitPriceCents === undefined));
  const put = await call("PUT", `/api/contracts/${contractId}`, { headers: BUCH, body: { name: "MSP Rundum", kind: "flatrate", period: "monat", periodStart: "2026-03-01", unitPricing: null } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.ok(UP.configOf(db().prepare("SELECT * FROM contracts WHERE id = ?").get(contractId)), "ohne Preisrecht nicht löschbar");
  assert.equal((await call("GET", `/api/billing/preview?month=2026-03&customerId=${customerId}`, { headers: BUCH })).status, 403);
  assert.equal((await call("GET", `/api/billing/runs/${runId}/zaehlliste`, { headers: BUCH })).status, 403);
  const count = await call("GET", `/api/contracts/${contractId}/unit-count`, { headers: BUCH });
  assert.equal(count.status, 200);
  assert.equal(count.data.netCents, undefined);
});

test("Zuordnung der Geräteklassen: speichern, prüfen, gilt ab der nächsten Zählung", async () => {
  const bad = await call("PUT", "/api/billing/unit-classes", { body: { server: 5 } });
  assert.equal(bad.status, 400);
  const ok = await call("PUT", "/api/billing/unit-classes", { body: { netzwerk: "switch, firewall, drucker" } });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.terms.netzwerk.includes("drucker"));
  assert.deepEqual((await call("GET", "/api/billing/unit-classes")).data.terms.netzwerk, ["switch", "firewall", "drucker"]);
});

test("Tageslauf: zählt echte Kunden, überspringt Demo, wiederholt Fehlgeschlagene am selben Tag", async () => {
  const app = createApp({ fetchUnitCounts });
  const first = await app.runUnitCountJob(Date.parse("2026-04-30T10:00:00Z"));
  assert.ok(first.customers >= 1);
  assert.ok(first.failed >= 1, "„Ohne Doku GmbH“ ist in doku unbekannt");
  const april = UP.openCount(db(), contractId, "2026-04-01");
  assert.ok(april, "April-Zählung am Stichtag genommen");
  assert.equal(april.provisional, 0);
  assert.equal(april.taken_by, "tageslauf");
  assert.equal(UP.lateOf(april), null, "am Stichtag gezählt, nicht nachträglich");
  // Eine Stunde später: nur die Fehlgeschlagenen noch einmal, nicht alle.
  const retry = await app.runUnitCountJob(Date.parse("2026-04-30T11:00:00Z"));
  assert.equal(retry.skipped, undefined);
  assert.equal(retry.customers, first.failed);
  // doku wieder erreichbar: noch am Stichtag gezählt, danach ist der Tag erledigt.
  const ohne = db().prepare("SELECT id FROM customers WHERE name = 'Ohne Doku GmbH'").get().id;
  dokuData.set(ohne, { agents: agents(1, "windows-server", "OD") });
  const ok = await app.runUnitCountJob(Date.parse("2026-04-30T12:00:00Z"));
  assert.equal(ok.failed, 0);
  const late = UP.openCount(db(), db().prepare("SELECT id FROM contracts WHERE customer_id = ?").get(ohne).id, "2026-04-01");
  assert.equal(UP.lateOf(late), null);
  assert.deepEqual(await app.runUnitCountJob(Date.parse("2026-04-30T13:00:00Z")), { skipped: true });
  // Am nächsten Tag wieder ein voller Lauf.
  const next = await app.runUnitCountJob(Date.parse("2026-05-01T10:00:00Z"));
  assert.equal(next.customers, first.customers);
});

test("Nachträglich: Zählung nach dem Stichtag trägt den Zähltag", () => {
  assert.equal(UP.lateOf({ provisional: 0, source: "doku", count_day: "2026-04-30", taken_at: Date.parse("2026-05-03T09:00:00Z") }), "2026-05-03");
  assert.equal(UP.lateOf({ provisional: 0, source: "doku", count_day: "2026-04-30", taken_at: Date.parse("2026-04-30T22:00:00Z") }), null);
  assert.equal(UP.lateOf({ provisional: 1, source: "doku", count_day: "2026-04-30", taken_at: Date.parse("2026-05-03T09:00:00Z") }), null);
  assert.equal(UP.lateOf({ provisional: 0, source: "demo", count_day: "2026-04-30", taken_at: Date.parse("2026-05-03T09:00:00Z") }), null);
});

test("Kundenakte-Text: Zählung je Klasse, Betrag nur mit Preisrecht", () => {
  const c = db().prepare("SELECT * FROM contracts WHERE id = ?").get(contractId);
  const ov = UP.currentOverview(db(), c, "2026-04-30");
  assert.equal(ov.count.periodStart, "2026-04-01");
  assert.ok(ov.complete);
  assert.match(UP.summaryText(ov, { withPrices: true }), /Server · .*€\/Monat$/);
  assert.ok(!/€/.test(UP.summaryText(ov, { withPrices: false })));
});
