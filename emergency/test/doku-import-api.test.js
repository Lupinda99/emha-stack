// „Aus doku übernehmen" gegen echte HTTP-Stubs (Kundenstamm + doku) — analog zum Muster in
// test/customers-sync.test.js: die echten Dienste sind im Image nicht verfügbar, ein kleiner
// eigener Server beantwortet genau die Pfade, die customers-sync.js bzw. lib/doku-import.js
// aufrufen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("emergency", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

process.env.EMERGENCY_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "emergency-doku-import-"));
process.env.INTERNAL_SECRET = "test";
const SECRET = "kundenstamm-test-secret";
require("@emha/stack-core/service-auth-testkit").on("emergency", "customers", "doku", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status", "tickets");

// --- Minimaler Kundenstamm-Stub: nur, was customers-sync.js für create()/pull() braucht. -------
function createCustomersStub() {
  const customers = new Map();
  let version = 0;
  const server = http.createServer((req, res) => {
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: "Forbidden" }));
    }
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let json = {};
      try { json = body ? JSON.parse(body) : {}; } catch { json = {}; }
      const u = new URL(req.url, "http://stub");
      const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(obj == null ? "" : JSON.stringify(obj)); };
      if (req.method === "GET" && u.pathname === "/api/internal/customers") {
        const since = Number(u.searchParams.get("since") || 0);
        return send(200, { version, customers: [...customers.values()].filter((c) => c.version > since), contacts: [] });
      }
      if (req.method === "POST" && u.pathname === "/api/internal/customers") {
        const name = String(json.name || "").trim();
        const id = "central-" + (customers.size + 1);
        version++;
        const c = { id, name, number: `K-${1000 + customers.size}`, deletedAt: null, mergedInto: null, version };
        customers.set(id, c);
        return send(201, { customer: c });
      }
      send(404, { error: "Nicht gefunden" });
    });
  });
  return { server };
}

// --- doku-Stub: GET /api/internal/customers/:centralId/emergency-facts -------------------------
// Der Server hält seine Fakten in einer veränderbaren Variable, damit ein Test die "Aktualität"
// (geänderte Fakten seit der letzten Übernahme) simulieren kann.
function createDokuStub() {
  let facts = {
    // Seit K2 (2026-09-24) liefert doku hier Kundenstamm-Kontakte (Schlüssel `kst:<id>`, mit
    // Telefon/Telefon (alt)/E-Mail/Hauptkontakt) statt des Domänen-Admin-Kontos je Standort.
    contacts: [{ key: "kst:1", name: "M. Muster", role: "IT-Leitung", phone: "0731 1234560", phoneAlt: "0170 1234560", email: "m.muster@example.test", primary: true, url: "https://customers.example.test/#/kunden/CID" }],
    devices: [{ key: "gd:1", name: "FW-01", kind: "Firewall", location: "Serverraum", ip: "10.0.0.1", url: "https://doku.example.test/?customer=CID&device=1#/geraet" }],
    network: [],
    backup: [{ key: "loc:1:backup", location: "Hauptstandort", note: "Veeam täglich", url: "https://doku.example.test/?customer=CID#/kunde" }],
    m365: [],
    providers: [],
  };
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls++;
    const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(obj == null ? "" : JSON.stringify(obj)); };
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) return send(404, { error: "Nicht gefunden" });
    const m = /^\/api\/internal\/customers\/([^/]+)\/emergency-facts$/.exec(new URL(req.url, "http://stub").pathname);
    if (!m || req.method !== "GET") return send(404, { error: "Nicht gefunden" });
    if (m[1] === "unbekannt") return send(404, { error: "Kunde nicht gefunden" });
    if (m[1] === "kaputt") { res.writeHead(500); return res.end("boom"); }
    return send(200, facts);
  });
  return {
    server,
    setFacts: (f) => { facts = f; },
    addDevice: (d) => { facts = { ...facts, devices: [...facts.devices, d] }; },
    get calls() { return calls; },
  };
}

let customersStub;
let dokuStub;
let app;
let server;
let base;

before(async () => {
  customersStub = createCustomersStub();
  await new Promise((resolve) => customersStub.server.listen(0, "127.0.0.1", resolve));
  process.env.CUSTOMERS_URL = `http://127.0.0.1:${customersStub.server.address().port}`;

  dokuStub = createDokuStub();
  await new Promise((resolve) => dokuStub.server.listen(0, "127.0.0.1", resolve));
  process.env.DOKU_URL = `http://127.0.0.1:${dokuStub.server.address().port}`;

  const { createApp } = require("../server");
  app = createApp();
  await app.locals.customerSyncReady;
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  app.locals.customerSync?.stop();
  server.close();
  customersStub.server.close();
  dokuStub.server.close();
});

const AUTH_HEADERS = {
  "X-Internal-Auth": "test",
  "X-Authentik-Username": "tester",
  "X-Authentik-Name": "Tina Tester",
  "X-Authentik-Email": "tina@example.com",
  "X-Authentik-Groups": "admins|tool-emergency",
};
async function call(method, urlPath, body) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { ...AUTH_HEADERS, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

test("doku-import/preview: neuer Kunde -> alles \"neu\", nie ein Passwortfeld in der Antwort", async () => {
  const created = await call("POST", "/api/customers", { name: "Notfallkunde GmbH" });
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.ok(created.data.centralId, "Kunde sollte über den Stub eine central_id bekommen haben");

  const preview = await call("GET", `/api/customers/${id}/doku-import/preview`);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.contacts.length, 1);
  assert.equal(preview.data.contacts[0].status, "neu");
  assert.ok(preview.data.systems.length >= 2); // Firewall + Backup
  assert.ok(preview.data.checksum);

  const json = JSON.stringify(preview.data).toLowerCase();
  for (const needle of ["passwort", "password", "secret", "geheim"]) {
    assert.ok(!json.includes(needle), `verbotenes Feld/Wert in der Vorschau: ${needle}`);
  }
  return id;
});

test("doku-import/apply: übernimmt nur ausgewählte Schlüssel, legt Kontakt+Systeme mit Rückverweis an", async () => {
  const created = await call("POST", "/api/customers", { name: "Übernahme-Kunde GmbH" });
  const id = created.data.id;

  const preview = await call("GET", `/api/customers/${id}/doku-import/preview`);
  const contactKey = `contacts:${preview.data.contacts[0].source_key}`;
  const firewallEntry = preview.data.systems.find((s) => s.category === "firewall");
  const systemKey = `systems:${firewallEntry.source_key}`;
  // Backup absichtlich NICHT auswählen — nichts wird ohne Haken geschrieben.

  const apply = await call("POST", `/api/customers/${id}/doku-import/apply`, { keys: [contactKey, systemKey] });
  assert.equal(apply.status, 200);
  assert.equal(apply.data.added, 2);
  assert.equal(apply.data.updated, 0);

  const contacts = (await call("GET", `/api/customers/${id}/contacts`)).data.contacts;
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].name, "M. Muster");
  assert.equal(contacts[0].role, "IT-Leitung");
  // Telefon/Telefon (alt)/E-Mail kommen seit K2 (2026-09-24) mit der Übernahme mit, nicht mehr '' fest.
  assert.equal(contacts[0].phone, "0731 1234560");
  assert.equal(contacts[0].phone_alt, "0170 1234560");
  assert.equal(contacts[0].email, "m.muster@example.test");
  assert.equal(contacts[0].is_primary, true);
  assert.match(contacts[0].source_url, /^https:\/\/customers\./); // Rückverweis auf die Kundenakte (nicht mehr doku)

  const systems = (await call("GET", `/api/customers/${id}/systems`)).data.systems;
  assert.equal(systems.length, 1, "Backup wurde nicht ausgewählt, also nicht angelegt");
  assert.equal(systems[0].name, "FW-01");
  assert.equal(systems[0].kind, "Netz");
  assert.match(systems[0].source_url, /^https:\/\/doku\./);

  // Erneute Vorschau: der übernommene Kontakt/das System gelten jetzt als "unveraendert" und
  // fehlen deshalb in der (nur neu/geänderte zeigenden) Kandidatenliste des Clients — die API
  // selbst liefert weiterhin auch "unveraendert" zurück, damit der Client selbst filtern kann.
  const preview2 = await call("GET", `/api/customers/${id}/doku-import/preview`);
  assert.equal(preview2.data.contacts[0].status, "unveraendert");
  assert.equal(preview2.data.systems.find((s) => s.source_key === firewallEntry.source_key).status, "unveraendert");
  assert.equal(preview2.data.systems.find((s) => s.category === "backup").status, "neu");
});

test("doku-import/preview: alter loc:*:admin-Kontakt (vor K2 übernommen) taucht als orphanedContacts auf, wird nie automatisch angefasst", async () => {
  const created = await call("POST", "/api/customers", { name: "Altlast-Kunde GmbH" });
  const id = created.data.id;
  // Simuliert einen VOR K2 übernommenen Domänen-Admin-Kontakt, direkt in der lokalen DB angelegt
  // (kein Weg mehr, ihn über die doku-Übernahme selbst anzulegen — doku liefert dieses Muster nicht
  // mehr).
  const { getDb } = require("../lib/db");
  const db = getDb();
  db.prepare(
    "INSERT INTO contacts (customer_id, role, name, phone, phone_alt, email, availability, order_index, is_primary, source_key, source_url) VALUES (?, 'Domänen-Admin (Hauptstandort)', 'M. Muster (alt)', '', '', '', '', 0, 0, 'loc:1:admin', '')"
  ).run(id);

  const preview = await call("GET", `/api/customers/${id}/doku-import/preview`);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.orphanedContacts.length, 1);
  assert.equal(preview.data.orphanedContacts[0].source_key, "loc:1:admin");
  assert.equal(preview.data.orphanedContacts[0].name, "M. Muster (alt)");
  // Der neue Kundenstamm-Kontakt ("kst:1") ist ein eigener, neuer Kandidat — der alte bleibt in der
  // lokalen Tabelle unverändert stehen (nichts wird automatisch gelöscht oder überschrieben).
  assert.equal(preview.data.contacts.length, 1);
  assert.equal(preview.data.contacts[0].source_key, "kst:1");
  assert.equal(preview.data.contacts[0].status, "neu");
  const stillThere = (await call("GET", `/api/customers/${id}/contacts`)).data.contacts;
  assert.equal(stillThere.length, 1);
  assert.equal(stillThere[0].source_key, "loc:1:admin");
});

test("doku-import/apply: keine keys -> 400, unbekannter Kunde -> 404 (loadCustomer)", async () => {
  const created = await call("POST", "/api/customers", { name: "Leer-Kunde GmbH" });
  const id = created.data.id;
  const empty = await call("POST", `/api/customers/${id}/doku-import/apply`, { keys: [] });
  assert.equal(empty.status, 400);
  const missing = await call("POST", `/api/customers/${id}/doku-import/apply`, {});
  assert.equal(missing.status, 400);
  const unknown = await call("POST", "/api/customers/999999/doku-import/apply", { keys: ["contacts:x"] });
  assert.equal(unknown.status, 404);
});

test("doku-import/status: erste Prüfung ohne frühere Übernahme -> changed:true; nach Übernahme unverändert -> changed:false; geänderte Fakten -> changed:true", async () => {
  const created = await call("POST", "/api/customers", { name: "Aktualitäts-Kunde GmbH" });
  const id = created.data.id;

  const before1 = await call("GET", `/api/customers/${id}/doku-import/status`);
  assert.equal(before1.status, 200);
  assert.equal(before1.data.checked, true);
  assert.equal(before1.data.changed, true);
  assert.equal(before1.data.everImported, false);

  const preview = await call("GET", `/api/customers/${id}/doku-import/preview`);
  const keys = [
    ...preview.data.contacts.map((c) => `contacts:${c.source_key}`),
    ...preview.data.systems.map((s) => `systems:${s.source_key}`),
  ];
  await call("POST", `/api/customers/${id}/doku-import/apply`, { keys });

  const after1 = await call("GET", `/api/customers/${id}/doku-import/status`);
  assert.equal(after1.data.changed, false);
  assert.equal(after1.data.everImported, true);

  dokuStub.addDevice({ key: "gd:99", name: "SRV-NEU", kind: "Server", location: "Serverraum", ip: "10.0.0.99", url: "https://doku.example.test/?customer=CID&device=99#/geraet" });
  const after2 = await call("GET", `/api/customers/${id}/doku-import/status`);
  assert.equal(after2.data.changed, true);
});

test("E2: Teilübernahme — abgewählte Einträge bleiben als offen gemeldet, lokale Nachbearbeitung eines übernommenen Eintrags nicht", async () => {
  const created = await call("POST", "/api/customers", { name: "Teilübernahme GmbH" });
  const id = created.data.id;
  const preview = await call("GET", `/api/customers/${id}/doku-import/preview`);
  const contactKeys = preview.data.contacts.map((c) => `contacts:${c.source_key}`);
  const systemKeys = preview.data.systems.map((s) => `systems:${s.source_key}`);
  assert.ok(systemKeys.length >= 2, "Stub liefert mehrere Systeme");

  // Nur die Kontakte übernehmen, Systeme bewusst abwählen.
  const applied = await call("POST", `/api/customers/${id}/doku-import/apply`, { keys: contactKeys });
  assert.equal(applied.data.openCount, systemKeys.length);
  const status = await call("GET", `/api/customers/${id}/doku-import/status`);
  assert.equal(status.data.changed, true, "Hinweis verschwindet nicht nach Teilübernahme");
  assert.equal(status.data.openCount, systemKeys.length);

  // Lokale Nachbearbeitung eines übernommenen Kontakts: doku unverändert -> nicht offen.
  const contact = (await call("GET", `/api/customers/${id}/contacts`)).data.contacts[0];
  await call("PUT", `/api/customers/${id}/contacts/${contact.id}`, { role: contact.role, name: contact.name, phone: "0731 9999999", phone_alt: contact.phone_alt, email: contact.email });
  const status2 = await call("GET", `/api/customers/${id}/doku-import/status`);
  assert.equal(status2.data.openCount, systemKeys.length);

  // Rest übernehmen -> nichts mehr offen.
  const rest = await call("POST", `/api/customers/${id}/doku-import/apply`, { keys: systemKeys });
  assert.equal(rest.data.openCount, 0);
  const status3 = await call("GET", `/api/customers/${id}/doku-import/status`);
  assert.equal(status3.data.changed, false);

  // Das Protokoll nennt die übernommenen Einträge.
  const revs = (await call("GET", `/api/customers/${id}/revisions`)).data.revisions;
  const imp = revs.find((r) => r.entity === "import");
  assert.ok(imp.after.eintraege.length >= 1);
});

test("doku-import/status: Fehler/Timeout bei doku -> kein Hinweis statt Blockade (checked:false, HTTP 200)", async () => {
  // Ein Kunde, dessen central_id nie erfolgreich als Pfad beim Stub landet, weil wir hier direkt
  // gegen den 500-Pfad des Stubs testen: eine eigene Kundenzeile mit central_id "kaputt" simulieren
  // wir über den DB-Zugriff, da der Stub echte central_ids selbst vergibt — stattdessen prüfen wir
  // das Verhalten am Zeitlimit-Pfad, indem der Stub für diesen einen Aufruf 500 liefert. Da unser
  // Kundenstamm-Stub central_id "central-N" vergibt, patchen wir stattdessen fetchDokuFacts direkt
  // über die interne Fehler-Antwort des doku-Stubs (Pfad "kaputt") — dafür legen wir den Kunden
  // lokal um, indem wir seine central_id in der SQLite-Datei ändern (Testdatenbank, kein Umweg
  // nötig, da lib/db.js dieselbe Datei öffnet).
  const created = await call("POST", "/api/customers", { name: "Fehler-Kunde GmbH" });
  const id = created.data.id;
  const { getDb } = require("../lib/db");
  getDb().prepare("UPDATE customers SET central_id = 'kaputt' WHERE id = ?").run(id);

  const status = await call("GET", `/api/customers/${id}/doku-import/status`);
  assert.equal(status.status, 200);
  assert.equal(status.data.checked, false);
});

test("doku-import/preview + apply: Kunde ohne central_id -> 409, nicht 500 (Basis-api.test.js prüft zusätzlich ganz ohne Kundenstamm-Anbindung)", async () => {
  // Hier IST der Kundenstamm konfiguriert — dieser Test prüft nur, dass ein Kunde ohne central_id
  // (z. B. weil die Übernahme in den Kundenstamm noch nicht gelang) sauber 409 statt 500 bekommt.
  const { getDb } = require("../lib/db");
  const db = getDb();
  const now = Date.now();
  const info = db.prepare("INSERT INTO customers (name, address, notes, created_at, active) VALUES (?, '', '', ?, 1)").run("Ohne central_id GmbH " + now, now);
  const id = Number(info.lastInsertRowid);
  const preview = await call("GET", `/api/customers/${id}/doku-import/preview`);
  assert.equal(preview.status, 409);
  const apply = await call("POST", `/api/customers/${id}/doku-import/apply`, { keys: ["contacts:x"] });
  assert.equal(apply.status, 409);
});

// Audit C11 (2026-12-02): doku-Daten nur für Nutzer mit doku-Zugang (tool-doku oder admins).
test("C11: ohne tool-doku keine Vorschau (403) und kein Aktualitäts-Hinweis; mit tool-doku wie bisher", async () => {
  const created = await call("POST", "/api/customers", { name: "Notfallkunde C11 GmbH" });
  assert.equal(created.status, 201);
  const id = created.data.id;
  const as = async (groups, method, urlPath) => {
    const res = await fetch(base + urlPath, { method, headers: { ...AUTH_HEADERS, "X-Authentik-Username": "ohne.doku", "X-Authentik-Groups": groups } });
    return { status: res.status, data: await res.json() };
  };
  const denied = await as("tool-emergency", "GET", `/api/customers/${id}/doku-import/preview`);
  assert.equal(denied.status, 403);
  assert.equal(JSON.stringify(denied.data).includes("10."), false, "keine Netzdaten in der Ablehnung");
  const status = await as("tool-emergency", "GET", `/api/customers/${id}/doku-import/status`);
  assert.equal(status.status, 200);
  assert.deepEqual(status.data, { checked: false });
  const allowed = await as("tool-emergency|tool-doku", "GET", `/api/customers/${id}/doku-import/preview`);
  assert.equal(allowed.status, 200);
  assert.ok(Array.isArray(allowed.data.contacts));
});
