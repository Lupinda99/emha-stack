// Materialien je Ticket (Vorbild Altsystem Docbee, Block „Materialien"): CRUD, Validierung,
// Rechte (wie Tätigkeiten: Ersteller oder Admin), Vorschläge aus den zuletzt benutzten
// Kombinationen, Mitwandern bei Zusammenführen und Kundenwechsel, und Auftauchen im
// Leistungsnachweis (JSON, CSV, Rechnungs-CSV).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-materials-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");

const { createApp } = require("../server");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };
const USER = { "X-Internal-Auth": "test", "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Email": "b@example.test", "X-Authentik-Groups": "tool-tickets" };

let server;
let base;
let customerId;
let otherCustomerId;
let ticketId;
const TODAY = new Date().toISOString().slice(0, 10);

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  await call("GET", "/api/me", { headers: USER });
  customerId = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  otherCustomerId = (await call("POST", "/api/customers", { body: { name: "Kanzlei Muster & Partner" } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, title: "Netzwerkschrank aufräumen" } })).data.id;
});
after(() => server.close());

// --- CRUD -----------------------------------------------------------------------------------------

let materialId;
test("POST /api/tickets/:id/materials legt ein Material an, Menge/Preis werden richtig gerechnet", async () => {
  const r = await call("POST", `/api/tickets/${ticketId}/materials`, {
    body: { name: "Patchkabel Cat6 2m", articleNo: "PK-CAT6-2M", quantity: 3, unit: "Stk", unitPriceCents: 495, usedOn: TODAY },
  });
  assert.equal(r.status, 201);
  assert.ok(r.data.id);
  materialId = r.data.id;

  const list = await call("GET", `/api/tickets/${ticketId}/materials`);
  assert.equal(list.status, 200);
  assert.equal(list.data.materials.length, 1);
  const m = list.data.materials[0];
  assert.equal(m.name, "Patchkabel Cat6 2m");
  assert.equal(m.articleNo, "PK-CAT6-2M");
  assert.equal(m.quantity, 3);
  assert.equal(m.unitPriceCents, 495);
  assert.equal(m.totalCents, 1485); // 3 * 495
  assert.equal(m.createdBy, "a.schmidt");
  assert.equal(m.createdByName, "Anna Schmidt");
  assert.equal(list.data.materialsTotalCents, 1485);
});

test("GET /api/tickets/:id liefert materials und materialsTotalCents mit", async () => {
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.materials.length, 1);
  assert.equal(t.materialsTotalCents, 1485);
});

test("PATCH /api/materials/:id ändert einzelne Felder, nicht gesendete bleiben stehen", async () => {
  const r = await call("PATCH", `/api/materials/${materialId}`, { body: { quantity: 5 } });
  assert.equal(r.status, 200);
  const m = (await call("GET", `/api/tickets/${ticketId}/materials`)).data.materials[0];
  assert.equal(m.quantity, 5);
  assert.equal(m.name, "Patchkabel Cat6 2m"); // unverändert
  assert.equal(m.totalCents, 2475); // 5 * 495

  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.ok(t.events.some((e) => e.kind === "material_changed" && e.payload.quantity && e.payload.quantity.from === 3 && e.payload.quantity.to === 5));
});

test("Preis offen: unitPriceCents leer lassen speichert null, totalCents bleibt null", async () => {
  const r = await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Ersatzlüfter", quantity: 1, unit: "Stk" } });
  assert.equal(r.status, 201);
  const list = (await call("GET", `/api/tickets/${ticketId}/materials`)).data;
  const open = list.materials.find((m) => m.name === "Ersatzlüfter");
  assert.equal(open.unitPriceCents, null);
  assert.equal(open.totalCents, null);
  assert.equal(open.unit, "Stk"); // Default
  // Preis offen zählt nicht in die Gesamtsumme mit.
  assert.equal(list.materialsTotalCents, 2475);
  await call("DELETE", `/api/materials/${open.id}`); // wieder aufräumen für die folgenden Tests
});

test("DELETE /api/materials/:id löscht mit Verlaufseintrag", async () => {
  const created = await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Wird gleich gelöscht", quantity: 1, unit: "Stk" } });
  const r = await call("DELETE", `/api/materials/${created.data.id}`);
  assert.equal(r.status, 200);
  const list = (await call("GET", `/api/tickets/${ticketId}/materials`)).data.materials;
  assert.ok(!list.some((m) => m.id === created.data.id));
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.ok(t.events.some((e) => e.kind === "material_deleted" && e.payload.name === "Wird gleich gelöscht"));
});

// --- Validierung ------------------------------------------------------------------------------

test("Validierung: Bezeichnung erforderlich, Menge > 0, höchstens 3 Nachkommastellen", async () => {
  assert.equal((await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "", quantity: 1 } })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: 0 } })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: -1 } })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: 1.2345 } })).status, 400);
  const ok = await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: 1.125 } });
  assert.equal(ok.status, 201);
  await call("DELETE", `/api/materials/${ok.data.id}`);
});

test("Validierung: Einheit nur aus der festen Palette", async () => {
  assert.equal((await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: 1, unit: "Karton" } })).status, 400);
  for (const unit of ["Stk", "m", "h", "Pausch.", "kg", "l", "Pkg."]) {
    const r = await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: 1, unit } });
    assert.equal(r.status, 201, unit);
    await call("DELETE", `/api/materials/${r.data.id}`);
  }
});

test("Validierung: Einzelpreis 0–1.000.000 € in Cent, ganzzahlig", async () => {
  assert.equal((await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: 1, unitPriceCents: -1 } })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: 1, unitPriceCents: 12.5 } })).status, 400);
  assert.equal((await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: 1, unitPriceCents: 100000001 } })).status, 400);
  const ok = await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: 1, unitPriceCents: 100000000 } });
  assert.equal(ok.status, 201);
  await call("DELETE", `/api/materials/${ok.data.id}`);
});

test("Validierung: Datum muss JJJJ-MM-TT sein, unbekanntes Ticket ist 404", async () => {
  assert.equal((await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "X", quantity: 1, usedOn: "31.12.2026" } })).status, 400);
  assert.equal((await call("POST", "/api/tickets/999999/materials", { body: { name: "X", quantity: 1 } })).status, 404);
});

// --- Rechte -----------------------------------------------------------------------------------

let userMaterialId;
test("Rechte: Ersteller darf ändern/löschen, ein anderer Nicht-Admin nicht, ein Admin immer", async () => {
  const created = await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Von Ben erfasst", quantity: 1 }, headers: USER });
  userMaterialId = created.data.id;
  // Anna (Admin, aber nicht Ersteller) darf trotzdem ändern.
  assert.equal((await call("PATCH", `/api/materials/${userMaterialId}`, { body: { quantity: 2 }, headers: ADMIN })).status, 200);
  // Ein zweiter Nicht-Admin, der es nicht erfasst hat, darf nicht.
  const OTHER_USER = { ...USER, "X-Authentik-Username": "c.muster", "X-Authentik-Name": "Carla Muster" };
  await call("GET", "/api/me", { headers: OTHER_USER });
  assert.equal((await call("PATCH", `/api/materials/${userMaterialId}`, { body: { quantity: 3 }, headers: OTHER_USER })).status, 403);
  assert.equal((await call("DELETE", `/api/materials/${userMaterialId}`, { headers: OTHER_USER })).status, 403);
  // Ben (Ersteller) darf selbst löschen.
  assert.equal((await call("DELETE", `/api/materials/${userMaterialId}`, { headers: USER })).status, 200);
});

// --- Vorschläge -------------------------------------------------------------------------------

test("GET /api/materials/suggest liefert die zuletzt benutzte Kombination mit letztem Preis", async () => {
  const a = await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Netzteil 65W", articleNo: "NT-65", unit: "Stk", quantity: 1, unitPriceCents: 2900 } });
  const b = await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Netzteil 65W", articleNo: "NT-65", unit: "Stk", quantity: 1, unitPriceCents: 3100 } });
  assert.ok(a.data.id && b.data.id);
  const s = await call("GET", "/api/materials/suggest?q=Netzteil");
  assert.equal(s.status, 200);
  const hit = s.data.suggestions.find((x) => x.name === "Netzteil 65W");
  assert.ok(hit, JSON.stringify(s.data));
  assert.equal(hit.articleNo, "NT-65");
  assert.equal(hit.unitPriceCents, 3100); // der jüngere Preis, nicht der erste
  assert.ok(s.data.suggestions.length <= 20);
  const none = await call("GET", "/api/materials/suggest?q=xyz-nichts-passt-hier");
  assert.equal(none.data.suggestions.length, 0);
  await call("DELETE", `/api/materials/${a.data.id}`);
  await call("DELETE", `/api/materials/${b.data.id}`);
});

// --- Zusammenführen und Kundenwechsel ------------------------------------------------------------

test("Zusammenführen: Materialien wandern zum Ziel und übernehmen dessen Kunden", async () => {
  const source = (await call("POST", "/api/tickets", { body: { customerId, title: "Quelle mit Material" } })).data.id;
  const target = (await call("POST", "/api/tickets", { body: { customerId: otherCustomerId, title: "Ziel bei anderem Kunden" } })).data.id;
  await call("POST", `/api/tickets/${source}/materials`, { body: { name: "USB-Stick 32GB", quantity: 2, unitPriceCents: 890 } });

  const preview = await call("GET", `/api/tickets/${source}/merge-preview?targetId=${target}`);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.moves.materials, 1);

  const r = await call("POST", `/api/tickets/${source}/merge`, { body: { targetId: target } });
  assert.equal(r.status, 200);
  assert.equal(r.data.moved.materials, 1);

  const s = (await call("GET", `/api/tickets/${source}`)).data;
  assert.equal(s.materials.length, 0);
  const t = (await call("GET", `/api/tickets/${target}`)).data;
  assert.equal(t.materials.length, 1);
  assert.equal(t.materials[0].customerId, otherCustomerId);
  assert.ok(t.events.some((e) => e.kind === "merge" && e.payload.richtung === "ziel" && e.payload.materials === 1));
});

test("PUT /api/tickets/:id (Kundenwechsel mit moveEntries) zieht Materialien mit", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "Wechselt den Kunden" } })).data.id;
  await call("POST", `/api/tickets/${t}/materials`, { body: { name: "HDMI-Kabel 3m", quantity: 1, unitPriceCents: 1200 } });
  const before = (await call("GET", `/api/tickets/${t}`)).data;
  await call("PUT", `/api/tickets/${t}`, { body: { customerId: otherCustomerId, title: before.title, description: "", moveEntries: true } });
  const after1 = (await call("GET", `/api/tickets/${t}`)).data;
  assert.equal(after1.materials[0].customerId, otherCustomerId);
});

test("Bulk-Kundenwechsel mit moveEntries zieht Materialien mit", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "Bulk-Kundenwechsel" } })).data.id;
  await call("POST", `/api/tickets/${t}/materials`, { body: { name: "Netzwerkdose", quantity: 1 } });
  const r = await call("POST", "/api/tickets/bulk", { body: { ticketIds: [t], customerId: otherCustomerId, moveEntries: true } });
  assert.equal(r.status, 200);
  const after1 = (await call("GET", `/api/tickets/${t}`)).data;
  assert.equal(after1.materials[0].customerId, otherCustomerId);
});

// --- Leistungsnachweis / CSV ---------------------------------------------------------------------

test("Leistungsnachweis: Materialien stehen im JSON, in der CSV (Typ=material) und in der Rechnungs-CSV", async () => {
  const c2 = (await call("POST", "/api/customers", { body: { name: "Nachweis-Kunde" } })).data.id;
  const t2 = (await call("POST", "/api/tickets", { body: { customerId: c2, title: "Server-Umzug" } })).data.id;
  await call("POST", `/api/tickets/${t2}/time`, { body: { minutes: 60, description: "Umzug begleitet" } });
  await call("POST", `/api/tickets/${t2}/materials`, { body: { name: "Serverschrauben-Set", articleNo: "SRV-SCHR", quantity: 2, unit: "Pkg.", unitPriceCents: 599, serialNo: "SN-001", usedOn: TODAY } });

  const from = "2000-01-01";
  const to = "2999-12-31";
  const json = await call("GET", `/api/reports/leistungsnachweis?customerId=${c2}&from=${from}&to=${to}`);
  assert.equal(json.status, 200);
  assert.equal(json.data.materials.length, 1);
  assert.equal(json.data.materials[0].name, "Serverschrauben-Set");
  assert.equal(json.data.materials[0].totalCents, 1198); // 2 * 599
  assert.equal(json.data.materialsTotalCents, 1198);

  const csv = await call("GET", `/api/reports/leistungsnachweis?customerId=${c2}&from=${from}&to=${to}&format=csv`);
  assert.equal(csv.status, 200);
  const csvText = csv.text.replace(/^﻿/, "");
  assert.ok(csvText.includes(";material"), csvText);
  assert.ok(csvText.includes("Serverschrauben-Set"), csvText);
  assert.ok(csvText.includes("Seriennr. SN-001"), csvText);
  assert.ok(csvText.includes("Summe Material"), csvText);

  const invoiceCsv = await call("GET", `/api/reports/leistungsnachweis?customerId=${c2}&from=${from}&to=${to}&format=invoice-csv`);
  assert.equal(invoiceCsv.status, 200);
  const invText = invoiceCsv.text.replace(/^﻿/, "");
  assert.ok(invText.includes(";material"), invText);
  assert.ok(invText.includes("Serverschrauben-Set"), invText);
  assert.ok(invText.includes("11,98"), invText); // Zeilensumme 2 * 5,99 €

  const pdf = await call("GET", `/api/reports/leistungsnachweis?customerId=${c2}&from=${from}&to=${to}&format=pdf`, {});
  assert.equal(pdf.status, 200);
});

// --- Automatisch speichern (Kopf X-Autosave): Verlauf wird zusammengefasst, nicht geflutet ---------

test("Autosave: mehrere Änderungen derselben Materialzeile ergeben einen Verlaufseintrag; Ungültiges wird abgelehnt", async () => {
  const c = await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Autosave-Netzteil", quantity: 1, unit: "Stk", unitPriceCents: 1000, usedOn: TODAY } });
  const id = c.data.id;
  const H = { ...ADMIN, "X-Autosave": "1" };
  for (const q of [2, 3, 4]) {
    assert.equal((await call("PATCH", `/api/materials/${id}`, { body: { quantity: q }, headers: H })).status, 200);
  }
  // Ungültiger Zwischenstand: abgelehnt, nichts gespeichert, Verlauf unberührt.
  assert.equal((await call("PATCH", `/api/materials/${id}`, { body: { quantity: 0 }, headers: H })).status, 400);
  assert.equal((await call("PATCH", `/api/materials/${id}`, { body: { name: "" }, headers: H })).status, 400);
  const m = (await call("GET", `/api/tickets/${ticketId}/materials`)).data.materials.find((x) => x.id === id);
  assert.equal(m.quantity, 4);
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  const ev = t.events.filter((e) => e.kind === "material_changed" && e.payload.material === id);
  assert.equal(ev.length, 1);
  assert.deepEqual(ev[0].payload.quantity, { from: 1, to: 4 }); // erster Vorher-, letzter Nachher-Wert
  // Ohne Kopf bleibt jede Änderung ein eigener Eintrag (Verhalten wie bisher).
  await call("PATCH", `/api/materials/${id}`, { body: { quantity: 5 } });
  await call("PATCH", `/api/materials/${id}`, { body: { quantity: 6 } });
  const t2 = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t2.events.filter((e) => e.kind === "material_changed" && e.payload.material === id).length, 3);
});

test("Autosave: Zurücksetzen auf den Ausgangswert entfernt den Verlaufseintrag wieder", async () => {
  const c = await call("POST", `/api/tickets/${ticketId}/materials`, { body: { name: "Rücksetz-Kabel", quantity: 2, unit: "Stk", usedOn: TODAY } });
  const id = c.data.id;
  const H = { ...ADMIN, "X-Autosave": "1" };
  await call("PATCH", `/api/materials/${id}`, { body: { quantity: 7 }, headers: H });
  await call("PATCH", `/api/materials/${id}`, { body: { quantity: 2 }, headers: H });
  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  assert.equal(t.events.filter((e) => e.kind === "material_changed" && e.payload.material === id).length, 0);
});
