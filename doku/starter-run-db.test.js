// Kunden-Starter Task 7: „Alles anlegen“ und Nacharbeit (lib/starter-run.js, Routen in
// routes/starter-drafts.js). Die Ziel-Apps (Kundenstamm, tickets, status) sind ein fetch-Ersatz,
// der echte Dienst-Tokens prüft (service-auth-testkit). Ohne TEST_DB=1 übersprungen.
"use strict";

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Kunden-Starter Alles anlegen (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "a".repeat(64);
  const kit = require("@emha/stack-core/service-auth-testkit");
  kit.install("doku");
  process.env.CUSTOMERS_URL = "http://customers.test:3000";
  process.env.TICKETS_URL = "http://tickets.test:3000";
  process.env.STATUS_URL = "http://status.test:3000";
  const express = require("express");
  const registerStarterDrafts = require("./routes/starter-drafts");
  const { loadStarterDeps } = require("./test/starter-kit");

  const ALL = "doku.write,doku.secrets,doku.secrets-edit,customers.anlegen,rmm.enrollment.manage";

  // --- Ziel-Apps als fetch-Ersatz ---------------------------------------------------------------
  const fake = { customers: new Map(), calls: [], fail: new Map(), number: 0 };
  function resetFake() {
    fake.customers.clear();
    fake.calls.length = 0;
    fake.fail.clear();
  }
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const AUD = { "customers.test:3000": "customers", "tickets.test:3000": "tickets", "status.test:3000": "status" };

  async function fakeFetch(url, init = {}) {
    const u = new URL(url);
    const method = (init.method || "GET").toUpperCase();
    const headers = new Headers(init.headers || {});
    const body = init.body ? JSON.parse(init.body) : undefined;
    const aud = AUD[u.host];
    // Echter Dienst-Token von doku an genau diese App.
    assert.equal(aud && kit.accepts({ headers: Object.fromEntries(headers) }, aud), "doku", `Dienst-Token für ${u.host}`);
    const key = `${method} ${u.pathname}`;
    fake.calls.push({ key, aud, body, actor: headers.get("x-actor") });
    const failure = fake.fail.get(key);
    if (failure) {
      if (failure.once) fake.fail.delete(key);
      if (failure.throw) throw new TypeError("fetch failed");
      return json(failure.status, failure.body || { error: "kaputt" });
    }
    let m;
    if (key === "POST /api/internal/customers") {
      const id = crypto.randomUUID();
      const c = { id, number: `K-${String(++fake.number).padStart(4, "0")}`, version: fake.number, ...body };
      fake.customers.set(id, c);
      return json(201, { customer: c });
    }
    if ((m = key.match(/^GET \/api\/internal\/customers\/([^/]+)$/))) {
      const c = fake.customers.get(m[1]);
      return c ? json(200, { customer: c, contacts: [] }) : json(404, { error: "Nicht gefunden" });
    }
    if ((m = key.match(/^PUT \/api\/internal\/customers\/([^/]+)$/))) {
      const c = fake.customers.get(m[1]);
      if (!c) return json(404, { error: "Nicht gefunden" });
      Object.assign(c, body);
      return json(200, { customer: c });
    }
    if ((m = key.match(/^POST \/api\/internal\/customers\/([^/]+)\/contacts$/))) {
      return json(201, { contacts: body.contacts.map((c, i) => ({ id: `kt-${i + 1}`, name: c.name, email: c.email })) });
    }
    if (/^PUT \/api\/internal\/customers\/[^/]+\/groups$/.test(key)) return json(200, { groupIds: body.groupIds });
    if (key === "POST /api/internal/contracts") return json(201, { id: 77 });
    if (key === "POST /api/internal/monitors/from-lookup") return json(201, { monitor: { id: 5, name: body.host }, existing: false });
    return json(404, { error: `unbekannt ${key}` });
  }
  const callsOf = (key) => fake.calls.filter((c) => c.key === key);

  // --- App ------------------------------------------------------------------------------------
  let db, server, base, commitDeps;
  let failWlanOnce = false;
  before(async () => {
    db = await freshDb();
    commitDeps = loadStarterDeps(db.pool);
    const app = express();
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json({ limit: "1mb" }));
    const perms = (req) => String(req.get("X-Perms") || "").split(",");
    registerStarterDrafts(app, {
      pool: db.pool,
      currentUser: (req) => req.get("X-User") || "unbekannt",
      hasPermission: (req, name) => perms(req).includes(name),
      hasCentralPermission: async (req, name) => perms(req).includes(name),
      ...commitDeps,
      insertWlan: async (...args) => {
        if (failWlanOnce) {
          failWlanOnce = false;
          const err = new Error("Simulierter Abbruch im doku-Teil");
          err.status = 500;
          throw err;
        }
        return commitDeps.insertWlan(...args);
      },
      logAudit: commitDeps.logAudit,
      DOMAIN: "example.test",
      SERVICE_READY: true,
      sync: { pull: async () => ({}), ensureFresh: async () => false },
      serviceFetchImpl: fakeFetch,
    });
    app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.drop();
  });
  beforeEach(() => { resetFake(); failWlanOnce = false; });

  async function call(method, path, { perms = ALL, body, user = "alice" } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", "X-User": user, "X-Perms": perms },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }

  function example(name, overrides = {}) {
    return {
      payload: {
        kunde: { name, kurzname: "TK", status: "interessent", telefon: "0731 1", email: "info@testkunde.example", website: "https://www.testkunde.example/start", debitorennummer: "D-100" },
        kontakte: [
          { name: "Anna Beispiel", rolle: "Entscheider", email: "anna@testkunde.example", telefon: "0731 2", portal: "all" },
          { name: "Bernd Technik", rolle: "Technik", email: "bernd@testkunde.example", portal: "none" },
        ],
        einladungen: true,
        standorte: [{ name: "Hauptsitz", strasse: "Musterweg 1", plz: "89077", ort: "Ulm", firmenadresse: true }],
        netzwerk: [{ standortIndex: 0, lan: { netz: "192.168.10.0/24", gateway: "192.168.10.1" }, vlans: [{ vlan_id: "10", name: "Clients" }], wlans: [{ ssid: "TK-Office", vlan: "10" }] }],
        zugaenge: [{ wofuer: "Router / Firewall", adresse: "https://192.168.10.1", benutzer: "admin" }],
        schraenke: [{ name: "Schrank EG", standortIndex: 0, height_u: "12" }],
        geraete: [{ name: "FW01", typ: "firewall", ip: "192.168.10.1", schrankIndex: 0, he: "12" }],
        vertrag: { vertrag: "managed-basis", sla: "premium", gruppe: "grp-1", rmmPaket: true, monitore: true },
        ...overrides,
      },
      secrets: { "zugaenge.0.passwort": "fw-geheim", "netzwerk.0.wlans.0.passwort": "wlan-geheim" },
    };
  }

  async function newDraft(draft, opts) {
    const r = await call("POST", "/api/starter/drafts", { body: draft, ...opts });
    assert.equal(r.status, 201);
    return r.data.id;
  }
  const draftRow = async (id) => (await db.pool.query(`SELECT * FROM starter_drafts WHERE id = $1`, [id])).rows[0];
  const count = async (sql, params) => (await db.pool.query(sql, params)).rows[0].n;
  const item = (data, key) => data.items.find((i) => i.key === key);

  test("commit creates customer and doku part", async () => {
    const id = await newDraft(example("Anlage GmbH"));
    const r = await call("POST", `/api/starter/drafts/${id}/commit`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.status, "nacharbeit", "Einladungen bleiben offen, bis sie verschickt sind");
    const central = r.data.customer.centralId;
    assert.ok(central);
    assert.equal(r.data.customer.number, "K-0001");

    // Kundenstamm: Stammdaten samt Firmenadresse vom Standort, Nutzer als X-Actor.
    const [create] = callsOf("POST /api/internal/customers");
    assert.equal(create.actor, "alice");
    assert.deepEqual(
      [create.body.name, create.body.shortName, create.body.status, create.body.phone, create.body.email, create.body.street, create.body.zip, create.body.city],
      ["Anlage GmbH", "TK", "interessent", "0731 1", "info@testkunde.example", "Musterweg 1", "89077", "Ulm"]
    );
    assert.match(create.body.notes, /Debitorennummer: D-100/);

    // doku: lokale Zeile, Standort, Schrank, Gerät.
    const local = (await db.pool.query(`SELECT id, name, number FROM customers WHERE central_id = $1`, [central])).rows;
    assert.equal(local.length, 1);
    assert.equal(r.data.customer.localId, local[0].id);
    assert.equal(await count(`SELECT count(*)::int AS n FROM locations WHERE customer_id = $1`, [local[0].id]), 1);
    assert.equal(await count(`SELECT count(*)::int AS n FROM racks WHERE customer_id = $1`, [local[0].id]), 1);
    assert.equal(await count(`SELECT count(*)::int AS n FROM general_devices WHERE customer_id = $1`, [local[0].id]), 1);

    // Nebendienste
    assert.deepEqual(r.data.items.map((i) => [i.key, i.state]), [
      ["kontakte", "ok"], ["gruppe", "ok"], ["vertrag", "ok"], ["monitore", "ok"], ["enrollment", "ok"], ["einladungen", "offen"],
    ]);
    const [contacts] = callsOf(`POST /api/internal/customers/${central}/contacts`);
    assert.deepEqual(contacts.body.contacts.map((c) => [c.name, c.email, c.role, c.phone]), [
      ["Anna Beispiel", "anna@testkunde.example", "Entscheider", "0731 2"], ["Bernd Technik", "bernd@testkunde.example", "Technik", ""],
    ]);
    assert.ok(contacts.body.contacts.every((c) => c.portalAccess === undefined), "Portal-Zugang setzt der Kundenstamm selbst auf none");
    assert.deepEqual(callsOf(`PUT /api/internal/customers/${central}/groups`)[0].body, { groupIds: ["grp-1"] });
    const [contract] = callsOf("POST /api/internal/contracts");
    assert.deepEqual(contract.body, { customerCentralId: central, name: "Managed Service Basis", kind: "flatrate", slaResponseHours: 4 });
    assert.deepEqual(callsOf("POST /api/internal/monitors/from-lookup").map((c) => [c.body.type, c.body.host, c.body.customerCentralId]), [
      ["ssl", "www.testkunde.example", central], ["emailsec", "testkunde.example", central],
    ]);
    const profiles = (await db.pool.query(`SELECT name, created_by, expires_at, location_id FROM rmm_enrollment_profiles WHERE customer_id = $1`, [local[0].id])).rows;
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0].created_by, "alice");
    const days = (new Date(profiles[0].expires_at) - Date.now()) / 86400000;
    assert.ok(days > 29 && days < 31.5, `30 Tage gültig (${days})`);
    assert.ok(!JSON.stringify(r.data).includes("emha_"), "kein Token in der Antwort");
    // Einladungen: nur Kontakte mit gewünschtem Portal-Zugang, Deep-Link in den Kundenstamm.
    assert.equal(item(r.data, "einladungen").link, `https://customers.example.test/#/kunden/${central}?einladen=kt-1`);

    // Entwurf bleibt in Nacharbeit, ohne Geheimnisse; ein zweiter Aufruf liefert dasselbe Ergebnis.
    const row = await draftRow(id);
    assert.equal(row.status, "nacharbeit");
    const again = await call("POST", `/api/starter/drafts/${id}/commit`);
    assert.equal(again.status, 200);
    assert.equal(again.data.customer.centralId, central);
    assert.equal(callsOf("POST /api/internal/customers").length, 1);
    assert.equal(callsOf("POST /api/internal/contracts").length, 1, "erledigte Punkte laufen nicht noch einmal");

    // Einladungen (Handarbeit, „offen“) abhaken → erledigt → alles erledigt → Entwurf weg.
    const dismissed = await call("POST", `/api/starter/drafts/${id}/dismiss/einladungen`);
    assert.equal(dismissed.status, 200);
    assert.equal(dismissed.data.status, "fertig");
    assert.equal(item(dismissed.data, "einladungen").state, "ok");
    assert.equal(await draftRow(id), undefined);
  });

  test("commit is idempotent after central create", async () => {
    const id = await newDraft(example("Doppelklick GmbH"));
    failWlanOnce = true; // Abbruch NACH dem zentralen Anlegen, mitten im doku-Teil
    const first = await call("POST", `/api/starter/drafts/${id}/commit`);
    assert.equal(first.status, 500);
    const second = await call("POST", `/api/starter/drafts/${id}/commit`);
    assert.equal(second.status, 200, JSON.stringify(second.data));
    assert.equal(callsOf("POST /api/internal/customers").length, 1, "genau ein zentraler Kunde");
    const central = second.data.customer.centralId;
    assert.equal(await count(`SELECT count(*)::int AS n FROM customers WHERE central_id = $1`, [central]), 1);
    assert.equal(await count(`SELECT count(*)::int AS n FROM locations l JOIN customers c ON c.id = l.customer_id WHERE c.central_id = $1`, [central]), 1, "keine doppelten Standorte");
  });

  test("doku failure keeps draft and central id", async () => {
    const id = await newDraft(example("Abbruch GmbH"));
    failWlanOnce = true;
    const r = await call("POST", `/api/starter/drafts/${id}/commit`);
    assert.equal(r.status, 500);
    const row = await draftRow(id);
    assert.equal(row.status, "entwurf");
    assert.ok(row.central_id, "zentrale ID bleibt gemerkt");
    assert.ok(row.local_customer_id);
    assert.ok(row.secrets_enc, "Geheimnisse bleiben, bis der doku-Teil steht");
    assert.equal(await count(`SELECT count(*)::int AS n FROM locations WHERE customer_id = $1`, [row.local_customer_id]), 0);
    assert.equal(callsOf("POST /api/internal/contracts").length, 0, "keine Nebendienste ohne doku-Teil");
  });

  test("side service failure yields nacharbeit and retry succeeds", async () => {
    const id = await newDraft(example("Nacharbeit GmbH", { einladungen: false }));
    fake.fail.set("POST /api/internal/contracts", { status: 409, body: { error: "kunde_unbekannt" }, once: true });
    fake.fail.set("POST /api/internal/monitors/from-lookup", { throw: true, once: true });
    const r = await call("POST", `/api/starter/drafts/${id}/commit`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.status, "nacharbeit");
    assert.equal(item(r.data, "vertrag").state, "fehler");
    assert.match(item(r.data, "vertrag").message, /noch nicht/);
    assert.equal(item(r.data, "monitore").state, "fehler");
    assert.equal(item(r.data, "kontakte").state, "ok");
    assert.equal(item(r.data, "einladungen"), undefined, "ohne Schalter keine Einladungen");

    // Die Entwurfsliste zeigt ihn als Nacharbeit; ändern lässt er sich nicht mehr.
    const list = await call("GET", "/api/starter/drafts");
    assert.equal(list.data.drafts.find((d) => d.id === id).status, "nacharbeit");

    const retry = await call("POST", `/api/starter/drafts/${id}/retry/vertrag`);
    assert.equal(retry.status, 200, JSON.stringify(retry.data));
    assert.equal(item(retry.data, "vertrag").state, "ok");
    assert.equal(retry.data.status, "nacharbeit");
    const retry2 = await call("POST", `/api/starter/drafts/${id}/retry/monitore`);
    assert.equal(retry2.data.status, "fertig");
    assert.equal(await draftRow(id), undefined, "alles erledigt → Entwurf gelöscht");
    assert.equal(callsOf("POST /api/internal/customers").length, 1);
    assert.equal((await call("POST", `/api/starter/drafts/${id}/retry/vertrag`)).status, 404);
  });

  test("takeover fills only empty fields and sets aktiv", async () => {
    const existing = { id: crypto.randomUUID(), number: "K-0900", name: "Bestand GmbH", status: "interessent", phone: "111", email: null, website: "", street: "Alte Str. 1", zip: null, city: null, notes: "" };
    fake.customers.set(existing.id, existing);
    const draft = example("Bestand GmbH", { uebernehmen: existing.id });
    const id = await newDraft(draft);
    const r = await call("POST", `/api/starter/drafts/${id}/commit`);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(callsOf("POST /api/internal/customers").length, 0, "nichts Neues im Kundenstamm");
    const [put] = callsOf(`PUT /api/internal/customers/${existing.id}`);
    assert.equal(put.body.status, "aktiv");
    assert.equal(put.body.phone, undefined, "vorhandene Telefonnummer bleibt");
    assert.equal(put.body.street, undefined, "vorhandene Straße bleibt");
    assert.equal(put.body.name, undefined);
    assert.equal(put.body.email, "info@testkunde.example");
    assert.equal(put.body.zip, "89077");
    assert.equal(put.body.shortName, "TK");
    assert.equal(r.data.customer.centralId, existing.id);
    assert.equal(r.data.customer.number, "K-0900");
    assert.equal(await count(`SELECT count(*)::int AS n FROM customers WHERE central_id = $1`, [existing.id]), 1);
  });

  test("commit rejects missing permission per section", async () => {
    const id = await newDraft(example("Rechte GmbH"));
    const without = (perm) => ALL.split(",").filter((p) => p !== perm).join(",");
    for (const perm of ["doku.write", "customers.anlegen", "doku.secrets-edit", "rmm.enrollment.manage"]) {
      const r = await call("POST", `/api/starter/drafts/${id}/commit`, { perms: without(perm) });
      assert.equal(r.status, 403, perm);
      assert.equal(r.data.permission, perm);
    }
    // Ohne Geheimnisse und ohne RMM-Paket genügen die übrigen Rechte.
    const plain = example("Rechte zwei GmbH", { vertrag: { monitore: false } });
    plain.secrets = {};
    const id2 = await newDraft(plain);
    assert.equal(fake.calls.length, 0, "abgewiesen, bevor irgendein Dienst gerufen wurde");
    const ok = await call("POST", `/api/starter/drafts/${id2}/commit`, { perms: "doku.write,customers.anlegen" });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal(item(ok.data, "enrollment"), undefined);
  });

  test("commit validates before anything is written", async () => {
    const id = await newDraft(example("", {}));
    const r = await call("POST", `/api/starter/drafts/${id}/commit`);
    assert.equal(r.status, 422);
    assert.ok(r.data.errors.some((e) => e.path === "kunde.name"));
    assert.equal(fake.calls.length, 0);
  });

  test("secrets removed from draft after doku part", async () => {
    const id = await newDraft(example("Geheim GmbH"));
    fake.fail.set("POST /api/internal/contracts", { status: 503 });
    const r = await call("POST", `/api/starter/drafts/${id}/commit`);
    assert.equal(r.status, 200);
    const row = await draftRow(id);
    assert.equal(row.status, "nacharbeit");
    assert.equal(row.secrets_enc, null);
    assert.ok(!JSON.stringify(row.result).includes("geheim"));
    // Gespeichert sind sie jetzt verschlüsselt beim Kunden.
    assert.equal(await count(`SELECT count(*)::int AS n FROM access_credentials WHERE customer_id = $1 AND kategorie <> 'provider'`, [row.local_customer_id]), 1);
  });

  test("central duplicate name returns existing for takeover", async () => {
    const id = await newDraft(example("Dublette GmbH"));
    fake.fail.set("POST /api/internal/customers", { status: 409, body: { error: "Kunde existiert bereits", existing: { id: "c-1", name: "Dublette GmbH" } } });
    const r = await call("POST", `/api/starter/drafts/${id}/commit`);
    assert.equal(r.status, 409);
    assert.equal(r.data.existing.id, "c-1");
    assert.equal((await draftRow(id)).central_id, null);
  });

  test("check-name finds existing customer in the cache", async () => {
    const central = crypto.randomUUID();
    fake.customers.set(central, { id: central, number: "K-0500", name: "Schon Da GmbH", status: "interessent" });
    await db.pool.query(`INSERT INTO customers (name, central_id, number, active) VALUES ('Schon Da GmbH', $1, 'K-0500', true)`, [central]);
    const hit = await call("GET", `/api/starter/check-name?name=${encodeURIComponent("  schon da gmbh ")}`);
    assert.equal(hit.status, 200);
    assert.deepEqual(hit.data.existing, { id: central, name: "Schon Da GmbH", number: "K-0500", status: "interessent" });
    const miss = await call("GET", `/api/starter/check-name?name=${encodeURIComponent("Neu GmbH")}`);
    assert.deepEqual(miss.data, { existing: null });
    assert.equal(callsOf("POST /api/internal/customers/match").length, 0, "prüfen legt nie etwas an");
  });
}
