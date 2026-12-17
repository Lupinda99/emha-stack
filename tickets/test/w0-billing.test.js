// Welle 0 (E2E 2026-09-30), Punkt 1: Abrechnung.
//  - Ein Klick auf einen Kunden zeigt nur eine Vorschau (GET /api/billing/preview) und legt KEINEN
//    Entwurf an; erst POST /api/billing/runs („Entwurf anlegen“) erzeugt einen.
//  - Ein Entwurf lässt sich verwerfen (DELETE), ein festgeschriebener Lauf nie (GoBD).
//  - Die Kundenzeile der Übersicht ordnet Material und Pauschale der richtigen Spalte zu.
//  - Die Laufakte (#/abrechnung/<id>) ist per Adresse erreichbar (parseHash) und die Oberfläche
//    verdrahtet Vorschau/Verwerfen.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-w0-billing-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");

const { getDb } = require("../lib/db");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
const USER = { ...AUTH, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-tickets" };
let server;
let base;
let customerId;
let timeId;
let matId;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
const runCount = () => getDb().prepare("SELECT COUNT(*) AS n FROM billing_runs").get().n;

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: USER });
  customerId = (await call("POST", "/api/customers", { body: { name: "Vorschau GmbH" } })).data.id;
  const contractId = (await call("POST", "/api/contracts", { body: { customerId, name: "Nach Aufwand", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRateCents: 10000, periodFeeCents: 5000, taxRateBp: 1900 } })).data.id;
  const ticketId = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Server" } })).data.id;
  timeId = (await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 60, description: "Update", activityType: "AZ0", workedOn: "2026-03-10" } })).data.id;
  matId = (await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "SSD", quantity: 2, unitPriceCents: 8990, usedOn: "2026-03-10" } })).data.id;
  await call("PATCH", `/api/tickets/${ticketId}`, { body: { status: "geloest" } });
});
after(() => server.close());

let draftId;

test("Vorschau: zeigt Positionen und Summe, legt aber keinen Entwurf an und markiert nichts", async () => {
  assert.equal(runCount(), 0);
  const r = await call("GET", `/api/billing/preview?month=2026-03&customerId=${customerId}`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.customer.name, "Vorschau GmbH");
  assert.deepEqual(r.data.items.map((i) => i.kind), ["pauschale", "zeit", "material"]);
  assert.equal(r.data.totals.netCents, 5000 + 10000 + 17980);
  assert.equal(r.data.existingDraftId, null);
  assert.equal(runCount(), 0, "die Vorschau schreibt nichts");
  assert.equal(getDb().prepare("SELECT billing_run_id FROM time_entries WHERE id = ?").get(timeId).billing_run_id, null);
  // Mehrfach ansehen bleibt folgenlos.
  await call("GET", `/api/billing/preview?month=2026-03&customerId=${customerId}`);
  assert.equal(runCount(), 0);
});

test("Vorschau: Eingaben werden abgelehnt, Rechte gelten wie bei der Abrechnung", async () => {
  assert.equal((await call("GET", `/api/billing/preview?month=2026-13&customerId=${customerId}`)).status, 400);
  assert.equal((await call("GET", "/api/billing/preview?month=2026-03")).status, 400);
  assert.equal((await call("GET", "/api/billing/preview?month=2026-03&customerId=99999")).status, 404);
  assert.equal((await call("GET", `/api/billing/preview?month=2026-03&customerId=${customerId}`, { headers: USER })).status, 403);
  assert.equal(runCount(), 0);
});

test("Übersicht: Material und Pauschale stehen in der richtigen Spalte, nichts vertauscht", async () => {
  const o = (await call("GET", "/api/billing/overview?month=2026-03")).data;
  const row = o.customers.find((c) => c.customerId === customerId);
  assert.equal(row.open.materialCents, 17980, "Material = 2 × 89,90 €");
  assert.equal(row.open.feeCents, 5000, "Pauschale = Vertragspauschale");
  assert.equal(row.open.timeCents, 10000);
  assert.equal(row.open.netCents, row.open.materialCents + row.open.feeCents + row.open.timeCents + row.open.overageCents);
  assert.equal(runCount(), 0, "auch die Übersicht legt keinen Entwurf an");
});

test("Entwurf anlegen: erst der ausdrückliche POST erzeugt ihn; die Vorschau kennt ihn danach", async () => {
  const r = await call("POST", "/api/billing/runs", { body: { month: "2026-03", customerId } });
  assert.equal(r.status, 201);
  draftId = r.data.runs[0].id;
  assert.equal(r.data.runs[0].status, "entwurf");
  assert.equal(runCount(), 1);
  const p = await call("GET", `/api/billing/preview?month=2026-03&customerId=${customerId}`);
  assert.equal(p.data.existingDraftId, draftId);
  assert.equal(runCount(), 1, "die Vorschau legt auch mit vorhandenem Entwurf nichts an");
});

test("Entwurf verwerfen: weg, Zeit und Material bleiben offen und lassen sich neu abrechnen", async () => {
  assert.equal((await call("DELETE", `/api/billing/runs/${draftId}`)).status, 200);
  assert.equal(runCount(), 0);
  assert.equal((await call("GET", `/api/billing/runs/${draftId}`)).status, 404);
  assert.equal(getDb().prepare("SELECT billing_run_id FROM time_entries WHERE id = ?").get(timeId).billing_run_id, null);
  assert.equal(getDb().prepare("SELECT billing_run_id FROM ticket_materials WHERE id = ?").get(matId).billing_run_id, null);
  const again = await call("POST", "/api/billing/runs", { body: { month: "2026-03", customerId } });
  assert.equal(again.data.runs[0].netCents, 5000 + 10000 + 17980);
  assert.equal((await call("DELETE", "/api/billing/runs/999999")).status, 404);
});

test("Festgeschriebene Läufe (mit Nummer) lassen sich nie verwerfen — Nummernkreis bleibt unangetastet", async () => {
  const run = (await call("GET", "/api/billing/overview?month=2026-03")).data.runs[0];
  const full = (await call("GET", `/api/billing/runs/${run.id}`)).data;
  const fin = await call("POST", `/api/billing/runs/${run.id}/finalize`, { body: { sha256: full.sha256 } });
  assert.equal(fin.status, 200, JSON.stringify(fin.data));
  assert.equal(fin.data.runNo, "AB-2026-03-0001");
  const del = await call("DELETE", `/api/billing/runs/${run.id}`);
  assert.equal(del.status, 409);
  assert.equal(runCount(), 1);
});

// --- Oberfläche (Quelltext-Verträge, ohne Browser) ----------------------------------------------
const appJs = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const billingJs = fs.readFileSync(path.join(__dirname, "..", "public", "billing.js"), "utf8");

function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} fehlt`);
  let depth = 0;
  let i = src.indexOf("{", start);
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) break;
  }
  return src.slice(start, i + 1);
}

test("Adresse: #/abrechnung/<id> liefert die Laufkennung, #/tickets/<id> weiter die Ticketkennung, Unbekanntes bleibt harmlos", () => {
  const TABS = ["tickets", "abrechnung", "report", "board"];
  const parse = (hash) => vm.runInNewContext(`${extractFunction(appJs, "parseHash")}; parseHash()`, { TABS, location: { hash }, window: { ticketsWorkShell: require("../public/work-shell-map.js") } });
  assert.deepEqual({ ...parse("#/abrechnung/4") }, { unknown: false, tab: "abrechnung", sub: "", id: 4, query: "" });
  assert.equal(parse("#/tickets/12").id, 12);
  assert.equal(parse("#/abrechnung?month=2026-09").id, null);
  assert.equal(parse("#/abrechnung/abc").id, null);
  assert.equal(parse("#/report/5").id, null, "andere Reiter bekommen keine Kennung");
});

test("Oberfläche: Kundenklick öffnet die Vorschau, „Entwurf anlegen“ ist ein eigener Knopf, Verwerfen fragt nach", () => {
  const handler = billingJs.slice(billingJs.indexOf('view.querySelectorAll("[data-bl-open]")'), billingJs.indexOf('document.getElementById("hdr-billing-all")'));
  assert.match(handler, /openBillingPreview/);
  assert.doesNotMatch(handler, /\/api\/billing\/runs/, "der Klick auf den Kunden ruft den Anlegen-Pfad nicht mehr auf");
  const preview = extractFunction(billingJs, "openBillingPreview");
  assert.match(preview, /\/api\/billing\/preview/);
  assert.match(preview, /#bl-prev-create[\s\S]*\/api\/billing\/runs/, "angelegt wird erst mit dem Knopf");
  assert.match(billingJs, /Entwurf anlegen/);
  const discard = extractFunction(billingJs, "discardBillingDraft");
  assert.match(discard, /stackDialog\.confirm/);
  assert.match(discard, /method: "DELETE"/);
  assert.match(billingJs, /Entwurf verwerfen/);
  assert.doesNotMatch(billingJs, /Entwurf löschen/);
});
