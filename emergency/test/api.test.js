const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Isolierte SQLite-Datei und festes Secret — beides wird beim ersten require gelesen und muss
// deshalb vor dem require von server.js gesetzt sein.
process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-api-"));
process.env.INTERNAL_SECRET = "test";

const { createApp } = require("../server");
const { STANDARD_SCENARIOS } = require("../lib/templates");

let server;
let base;

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const AUTH_HEADERS = {
  "X-Internal-Auth": "test",
  "X-Authentik-Username": "tester",
  "X-Authentik-Name": Buffer.from("Tina Tester", "utf8").toString("latin1"),
  "X-Authentik-Email": "tina@example.com",
  "X-Authentik-Groups": "admins|tool-emergency",
};

async function call(method, urlPath, body, extraHeaders = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { ...AUTH_HEADERS, ...(body ? { "content-type": "application/json" } : {}), ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

test("403 ohne Internal-Auth, /healthz bleibt offen", async () => {
  const res = await fetch(base + "/api/customers");
  assert.equal(res.status, 403);
  assert.equal(await res.text(), "Forbidden");
  const wrong = await fetch(base + "/api/customers", { headers: { "X-Internal-Auth": "falsch" } });
  assert.equal(wrong.status, 403);
  const health = await fetch(base + "/healthz");
  assert.equal(health.status, 200);
  assert.equal(await health.text(), "ok");
});

test("/api/me liefert Name (UTF-8 dekodiert), E-Mail und Admin-Flag", async () => {
  const r = await call("GET", "/api/me");
  assert.equal(r.status, 200);
  const { permissions, permsLocked, permsSource, ...who } = r.data;
  assert.deepEqual(who, { name: "Tina Tester", email: "tina@example.com", isAdmin: true });
  // Rechte für die Oberfläche (Rechte-Katalog 2026-09-26): Admin hat alle, nichts gesperrt.
  assert.ok(permissions.includes("emergency.freigeben"));
  assert.equal(permsLocked, false);
  assert.equal(permsSource, "admin");
});

test("400 bei ungültiger Eingabe, 404 bei unbekanntem Kunden", async () => {
  const noName = await call("POST", "/api/customers", { name: "" });
  assert.equal(noName.status, 400);
  assert.match(noName.data.error, /Name erforderlich/);
  const unknown = await call("GET", "/api/customers/99999");
  assert.equal(unknown.status, 404);
  const badId = await call("GET", "/api/customers/abc");
  assert.equal(badId.status, 404);
});

test("Kunde + Kontakt + System + Szenario anlegen → handbook liefert alles, revisions wächst", async () => {
  const created = await call("POST", "/api/customers", { name: "Testkunde GmbH", address: "Teststraße 1, 89073 Ulm" });
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.ok(Number.isInteger(id));

  const duplicate = await call("POST", "/api/customers", { name: "Testkunde GmbH" });
  assert.equal(duplicate.status, 409);

  const revisionsAfterCreate = (await call("GET", `/api/customers/${id}/revisions`)).data.revisions;
  assert.equal(revisionsAfterCreate.length, 1);
  assert.match(revisionsAfterCreate[0].summary, /Kunde „Testkunde GmbH“ angelegt/);
  assert.equal(revisionsAfterCreate[0].actor, "Tina Tester");

  const badContact = await call("POST", `/api/customers/${id}/contacts`, { role: "Bereitschaft", name: "Hotline", phone: "keine" });
  assert.equal(badContact.status, 400);
  assert.match(badContact.data.error, /Telefonnummer/);

  const c1 = await call("POST", `/api/customers/${id}/contacts`, { role: "Systemhaus Bereitschaft", name: "Hotline", phone: "0800 1234567", is_primary: true });
  assert.equal(c1.status, 201);
  const c2 = await call("POST", `/api/customers/${id}/contacts`, { role: "IT-Verantwortlicher Kunde", name: "Peter Muster", phone: "0731 1234560", email: "p@example.com" });
  assert.equal(c2.status, 201);

  const s1 = await call("POST", `/api/customers/${id}/systems`, { name: "Server", kind: "Server", criticality: "hoch", recovery_steps: "1. Einschalten", rto_hours: 4 });
  assert.equal(s1.status, 201);
  const badSystem = await call("POST", `/api/customers/${id}/systems`, { name: "X", criticality: "extrem" });
  assert.equal(badSystem.status, 400);

  const sc1 = await call("POST", `/api/customers/${id}/scenarios`, { kind: "sonstiges", title: "Wasserschaden", immediate_steps: "1. Strom aus" });
  assert.equal(sc1.status, 201);

  const meta = await call("PUT", `/api/customers/${id}/handbook-meta`, { version: "1.1", valid_until: "2999-12-31", approved_by: "GF", storage_note: "Ordner" });
  assert.equal(meta.status, 200);

  const hb = await call("GET", `/api/customers/${id}/handbook`);
  assert.equal(hb.status, 200);
  assert.equal(hb.data.customer.name, "Testkunde GmbH");
  assert.equal(hb.data.contacts.length, 2);
  assert.equal(hb.data.contacts[0].name, "Hotline");
  assert.equal(hb.data.contacts[0].is_primary, true);
  assert.equal(hb.data.contacts[1].is_primary, false);
  assert.equal(hb.data.systems.length, 1);
  assert.equal(hb.data.systems[0].rto_hours, 4);
  assert.equal(hb.data.scenarios.length, 1);
  assert.equal(hb.data.meta.version, "1.1");
  assert.equal(hb.data.meta.valid_until, "2999-12-31");
  assert.ok(Array.isArray(hb.data.revisions));
  assert.ok(Array.isArray(hb.data.completeness.items));

  // Jeder Speichervorgang eine Zeile: Kunde, 2 Kontakte, 1 System, 1 Szenario, Meta = 6
  const revisions = (await call("GET", `/api/customers/${id}/revisions`)).data.revisions;
  assert.equal(revisions.length, 6);
  assert.ok(revisions.some((r) => r.summary === "Kontakt „Peter Muster“ angelegt"));
  assert.ok(revisions.some((r) => r.summary === "System „Server“ angelegt"));

  // Änderung + Löschung protokollieren ebenfalls
  const upd = await call("PUT", `/api/customers/${id}/contacts/${c2.data.id}`, { role: "IT-Verantwortlicher Kunde", name: "Petra Muster", phone: "0731 1234560" });
  assert.equal(upd.status, 200);
  const del = await call("DELETE", `/api/customers/${id}/systems/${s1.data.id}`);
  assert.equal(del.status, 200);
  const revisions2 = (await call("GET", `/api/customers/${id}/revisions`)).data.revisions;
  assert.equal(revisions2.length, 8);
  assert.equal(revisions2[0].summary, "System „Server“ gelöscht");
  assert.equal(revisions2[1].summary, "Kontakt „Petra Muster“ geändert");

  // completeness: 2 Kontakte inkl. Bereitschaft, valid_until → 3 von 8 (System gelöscht, Pflicht-Szenarien
  // fehlen, und seit E1 zählt nur eine aktuelle Freigabe — „Freigegeben durch“ allein reicht nicht mehr).
  // Seit emergency-tiefe kommen BIA (2), Einstufung, Alarmierungskette und Übung dazu → 3 von 13.
  const comp = await call("GET", `/api/customers/${id}/completeness`);
  assert.equal(comp.status, 200);
  assert.equal(comp.data.percent, 23);
  assert.equal(comp.data.complete, false);
  const okKeys = comp.data.items.filter((i) => i.ok).map((i) => i.key).sort();
  assert.deepEqual(okKeys, ["contact_oncall", "contacts_min", "valid_until"]);
  assert.equal(comp.data.items.find((i) => i.key === "release_current").ok, false);

  // Kundenliste trägt Vollständigkeit und Meta
  const list = await call("GET", "/api/customers");
  const entry = list.data.customers.find((c) => c.id === id);
  assert.equal(entry.completeness.percent, 23);
  assert.deepEqual(entry.release, { released: false, current: false, versionLabel: null });
  assert.equal(entry.valid_until, "2999-12-31");
  assert.equal(entry.counts.contacts, 2);
});

test("from-template legt die vier Standard-Szenarien an und ist idempotent", async () => {
  const id = (await call("POST", "/api/customers", { name: "Vorlagen-Kunde" })).data.id;
  const first = await call("POST", `/api/customers/${id}/scenarios/from-template`);
  assert.equal(first.status, 201);
  assert.equal(first.data.created, 4);
  assert.deepEqual(first.data.kinds, ["ransomware", "stromausfall", "internetausfall", "datenverlust"]);
  assert.equal(STANDARD_SCENARIOS.length, 4);

  const scenarios = (await call("GET", `/api/customers/${id}/scenarios`)).data.scenarios;
  assert.equal(scenarios.length, 4);
  assert.deepEqual(scenarios.map((s) => s.order_index), [0, 1, 2, 3]);
  assert.ok(scenarios.every((s) => s.immediate_steps.length > 50 && s.title));

  const second = await call("POST", `/api/customers/${id}/scenarios/from-template`);
  assert.equal(second.status, 200);
  assert.equal(second.data.created, 0);
  assert.equal((await call("GET", `/api/customers/${id}/scenarios`)).data.scenarios.length, 4, "kein Duplikat beim zweiten Aufruf");

  // Fehlt nur eine Art, wird genau diese ergänzt
  const ransomware = scenarios.find((s) => s.kind === "ransomware");
  await call("DELETE", `/api/customers/${id}/scenarios/${ransomware.id}`);
  const third = await call("POST", `/api/customers/${id}/scenarios/from-template`);
  assert.equal(third.data.created, 1);
  assert.deepEqual(third.data.kinds, ["ransomware"]);
  const revisions = (await call("GET", `/api/customers/${id}/revisions`)).data.revisions;
  assert.ok(revisions.some((r) => r.summary === "Standard-Szenarien eingefügt (4)"));
  assert.ok(revisions.some((r) => r.summary === "Standard-Szenarien eingefügt (1)"));
  assert.equal(revisions.filter((r) => /Standard-Szenarien/.test(r.summary)).length, 2, "der leere zweite Aufruf schreibt keine Zeile");
});

test("PATCH order sortiert Kontakte, Systeme und Szenarien um und lehnt unpassende Listen ab", async () => {
  const id = (await call("POST", "/api/customers", { name: "Reihenfolge-Kunde" })).data.id;
  const a = (await call("POST", `/api/customers/${id}/contacts`, { role: "A", name: "A", phone: "0731 1" })).data.id;
  const b = (await call("POST", `/api/customers/${id}/contacts`, { role: "B", name: "B", phone: "0731 2" })).data.id;
  const c = (await call("POST", `/api/customers/${id}/contacts`, { role: "C", name: "C", phone: "0731 3" })).data.id;
  assert.deepEqual((await call("GET", `/api/customers/${id}/contacts`)).data.contacts.map((x) => x.id), [a, b, c]);

  const bad = await call("PATCH", `/api/customers/${id}/contacts/order`, { ids: [a, b] });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /passt nicht/);
  const badType = await call("PATCH", `/api/customers/${id}/contacts/order`, { ids: [a, "x", c] });
  assert.equal(badType.status, 400);
  const foreign = await call("PATCH", `/api/customers/${id}/contacts/order`, { ids: [a, b, 999999] });
  assert.equal(foreign.status, 400);

  const ok = await call("PATCH", `/api/customers/${id}/contacts/order`, { ids: [c, a, b] });
  assert.equal(ok.status, 200);
  const after = (await call("GET", `/api/customers/${id}/contacts`)).data.contacts;
  assert.deepEqual(after.map((x) => x.id), [c, a, b]);
  assert.deepEqual(after.map((x) => x.order_index), [0, 1, 2]);

  // Systeme: restart_order wird gesetzt und in der Ausgabe danach sortiert
  const s1 = (await call("POST", `/api/customers/${id}/systems`, { name: "S1" })).data.id;
  const s2 = (await call("POST", `/api/customers/${id}/systems`, { name: "S2" })).data.id;
  assert.equal((await call("PATCH", `/api/customers/${id}/systems/order`, { ids: [s2, s1] })).status, 200);
  const systems = (await call("GET", `/api/customers/${id}/systems`)).data.systems;
  assert.deepEqual(systems.map((x) => [x.id, x.restart_order]), [[s2, 0], [s1, 1]]);

  // Szenarien
  const sc1 = (await call("POST", `/api/customers/${id}/scenarios`, { kind: "sonstiges", title: "1", immediate_steps: "x" })).data.id;
  const sc2 = (await call("POST", `/api/customers/${id}/scenarios`, { kind: "sonstiges", title: "2", immediate_steps: "x" })).data.id;
  assert.equal((await call("PATCH", `/api/customers/${id}/scenarios/order`, { ids: [sc2, sc1] })).status, 200);
  assert.deepEqual((await call("GET", `/api/customers/${id}/scenarios`)).data.scenarios.map((x) => x.id), [sc2, sc1]);

  const revisions = (await call("GET", `/api/customers/${id}/revisions`)).data.revisions;
  assert.ok(revisions.some((r) => r.summary === "Reihenfolge der Kontakte geändert"));
});

test("Kunde löschen nur für Administratoren, entfernt alles darunter", async () => {
  const id = (await call("POST", "/api/customers", { name: "Lösch-Kunde" })).data.id;
  await call("POST", `/api/customers/${id}/contacts`, { role: "A", name: "A", phone: "0731 1" });
  const denied = await call("DELETE", `/api/customers/${id}`, null, { "X-Authentik-Groups": "tool-emergency" });
  assert.equal(denied.status, 403);
  const ok = await call("DELETE", `/api/customers/${id}`);
  assert.equal(ok.status, 200);
  assert.equal((await call("GET", `/api/customers/${id}`)).status, 404);
  assert.equal((await call("GET", `/api/customers/${id}/contacts`)).status, 404);
});

test("Fremde Einträge sind über einen anderen Kunden nicht erreichbar", async () => {
  const a = (await call("POST", "/api/customers", { name: "Kunde A" })).data.id;
  const b = (await call("POST", "/api/customers", { name: "Kunde B" })).data.id;
  const contact = (await call("POST", `/api/customers/${a}/contacts`, { role: "R", name: "N", phone: "0731 1" })).data.id;
  assert.equal((await call("PUT", `/api/customers/${b}/contacts/${contact}`, { role: "R", name: "X", phone: "0731 1" })).status, 404);
  assert.equal((await call("DELETE", `/api/customers/${b}/contacts/${contact}`)).status, 404);
  assert.equal((await call("GET", `/api/customers/${a}/contacts`)).data.contacts[0].name, "N");

  // dasselbe für Systeme und Szenarien, auch mit nicht-numerischer Unter-ID
  const system = (await call("POST", `/api/customers/${a}/systems`, { name: "S" })).data.id;
  const scenario = (await call("POST", `/api/customers/${a}/scenarios`, { kind: "sonstiges", title: "T", immediate_steps: "x" })).data.id;
  assert.equal((await call("PUT", `/api/customers/${b}/systems/${system}`, { name: "X" })).status, 404);
  assert.equal((await call("DELETE", `/api/customers/${b}/scenarios/${scenario}`)).status, 404);
  assert.equal((await call("DELETE", `/api/customers/${a}/systems/abc`)).status, 404);
  assert.equal((await call("PUT", `/api/customers/${a}/contacts/${contact}.5`, { role: "R", name: "X", phone: "0731 1" })).status, 404);
  assert.equal((await call("GET", `/api/customers/${a}/systems`)).data.systems.length, 1);
  assert.equal((await call("GET", `/api/customers/${a}/scenarios`)).data.scenarios.length, 1);
});

test("Abgelehnte Änderung hinterlässt keine Protokollzeile (Schreibvorgang + Revision atomar)", async () => {
  const a = (await call("POST", "/api/customers", { name: "Atomar A" })).data.id;
  await call("POST", "/api/customers", { name: "Atomar B" });
  const before = (await call("GET", `/api/customers/${a}/revisions`)).data.revisions.length;
  const conflict = await call("PUT", `/api/customers/${a}`, { name: "Atomar B" });
  assert.equal(conflict.status, 409);
  assert.equal((await call("GET", `/api/customers/${a}/revisions`)).data.revisions.length, before);
  assert.equal((await call("GET", `/api/customers/${a}`)).data.name, "Atomar A");
});

test("doku-import-Routen ohne Kundenstamm-Anbindung: preview/apply 409, status meldet nur checked:false", async () => {
  const id = (await call("POST", "/api/customers", { name: "Ohne-Kundenstamm GmbH" })).data.id;
  const preview = await call("GET", `/api/customers/${id}/doku-import/preview`);
  assert.equal(preview.status, 409);
  const apply = await call("POST", `/api/customers/${id}/doku-import/apply`, { keys: ["contacts:x"] });
  assert.equal(apply.status, 409);
  const status = await call("GET", `/api/customers/${id}/doku-import/status`);
  assert.equal(status.status, 200);
  assert.deepEqual(status.data, { checked: false });
});

test("Unbekannte API-Pfade und kaputtes JSON antworten als JSON, nie mit der index.html", async () => {
  const unknown = await call("GET", "/api/gibt-es-nicht");
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.data, { error: "Nicht gefunden" });
  const res = await fetch(base + "/api/customers", { method: "POST", headers: { ...AUTH_HEADERS, "content-type": "application/json" }, body: "{ kaputt" });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "Ungültige Anfrage" });
  const html = await fetch(base + "/kunden/1", { headers: AUTH_HEADERS });
  assert.equal(html.status, 200);
  assert.match(html.headers.get("content-type"), /text\/html/);
});
