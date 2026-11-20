// Kunden-Starter Task 4: der doku-Teil entsteht in EINER Transaktion (lib/starter-commit.js) —
// mit den echten Schreibfunktionen aus routes/ und rack-routes.js (test/starter-kit.js).
// Ohne TEST_DB=1 übersprungen (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Kunden-Starter doku-Teil (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "f".repeat(64);
  const { decryptField, fieldAad } = require("./crypto-fields");
  const dokuEvents = require("./lib/doku-events");
  const { loadStarterDeps } = require("./test/starter-kit");
  const { commitDokuPart } = require("./lib/starter-commit");

  let db, deps;
  before(async () => {
    db = await freshDb();
    deps = loadStarterDeps(db.pool);
  });
  after(async () => { if (db) await db.drop(); });

  // Daten aus dem abgenommenen Mockup (emha-plans/mockups/kunden-starter.html).
  function exampleDraft() {
    return {
      payload: {
        kunde: { name: "Testkunde GmbH", kurzname: "TESTK", telefon: "0731 123456", email: "info@testkunde.example", website: "testkunde.example" },
        kontakte: [{ name: "Anna Beispiel", rolle: "Entscheider", email: "a.beispiel@testkunde.example", portal: "all" }],
        standorte: [{ name: "Hauptsitz", strasse: "Musterweg 1", plz: "89077", ort: "Ulm", zugang: "Schlüssel bei Empfang", arbeitsplaetze: "12", firmenadresse: true }],
        netzwerk: [{
          standortIndex: 0,
          internet: { provider: "Telekom", anschluss: "Glasfaser", bandbreite: "500/100", oeffentliche_ip: "dynamisch", kundennummer: "K-4711" },
          lan: { netz: "192.168.10.0/24", gateway: "192.168.10.1", dns: "192.168.10.5", dhcp: "192.168.10.100 – .199", domaene: "testk.local" },
          vlans: [{ vlan_id: "10", name: "Clients", netz: "192.168.10.0/24", zweck: "Arbeitsplätze" }, { vlan_id: "20", name: "VoIP", netz: "192.168.20.0/24", zweck: "Telefone" }],
          wlans: [{ ssid: "TESTK-Office", vlan: "10" }],
        }],
        zugaenge: [
          { wofuer: "Router / Firewall", adresse: "https://192.168.10.1", benutzer: "admin" },
          { wofuer: "Domänen-Admin", adresse: "testk.local", benutzer: "Administrator" },
          { wofuer: "Microsoft 365 Admin", adresse: "admin.microsoft.com", benutzer: "admin@testkunde.onmicrosoft.com" },
        ],
        schraenke: [{ name: "Serverschrank EG", standortIndex: 0, height_u: "24" }],
        geraete: [
          { name: "FW01", typ: "firewall", modell: "Sophos XGS 107", ip: "192.168.10.1", schrankIndex: 0, he: "22" },
          { name: "SW01", typ: "switch", modell: "HPE 1930 24G", ip: "192.168.10.2", schrankIndex: 0, he: "20" },
          { name: "SRV01", typ: "server", modell: "Dell PowerEdge T350", ip: "192.168.10.5", schrankIndex: 0, he: "10–14" },
          { name: "NAS01", typ: "nas", modell: "Synology DS923+", ip: "192.168.10.6", schrankIndex: "" },
        ],
        vertrag: { monitore: true },
      },
      secrets: {
        "netzwerk.0.wlans.0.passwort": "wlan-geheim-123",
        "zugaenge.0.passwort": "fw-geheim",
        "zugaenge.1.passwort": "dom-geheim",
        "zugaenge.2.passwort": "m365-geheim",
      },
    };
  }

  async function newCustomer(name) {
    const { rows } = await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name]);
    return rows[0].id;
  }

  async function count(sql, params) {
    return (await db.pool.query(sql, params)).rows[0].n;
  }

  function captureEvents() {
    const calls = [];
    const original = dokuEvents.fromAudit;
    dokuEvents.fromAudit = (e) => { calls.push(e); };
    return { calls, restore: () => { dokuEvents.fromAudit = original; } };
  }

  test("writes full example draft", async () => {
    const customerId = await newCustomer("Testkunde GmbH");
    const { payload, secrets } = exampleDraft();
    const ev = captureEvents();
    let result;
    try {
      result = await commitDokuPart(db.pool, deps, { localCustomerId: customerId, customerName: "Testkunde GmbH", payload, secrets, actor: "tester", req: {} });
    } finally {
      ev.restore();
    }
    assert.equal(result.locations.length, 1);
    assert.equal(result.racks.length, 1);
    assert.equal(result.devices.length, 4);
    assert.equal(result.vlans, 2);
    assert.equal(result.wlans, 1);
    assert.equal(result.credentials, 4, "drei Zugänge + Provider");

    const loc = (await db.pool.query(`SELECT * FROM locations WHERE customer_id = $1`, [customerId])).rows;
    assert.equal(loc.length, 1);
    assert.deepEqual([loc[0].name, loc[0].street, loc[0].zip, loc[0].city, loc[0].access_notes, loc[0].workplaces],
      ["Hauptsitz", "Musterweg 1", "89077", "Ulm", "Schlüssel bei Empfang", 12]);
    assert.equal(result.locations[0].id, loc[0].id);

    const net = (await db.pool.query(`SELECT * FROM network_overview WHERE location_id = $1`, [loc[0].id])).rows[0];
    assert.equal(net.ip_adressbereich, "192.168.10.0/24");
    assert.equal(net.gateway, "192.168.10.1");
    assert.equal(net.dns, "192.168.10.5");
    assert.equal(net.dhcp_bereich, "192.168.10.100 – .199");
    assert.equal(net.domaene, "testk.local");
    assert.equal(net.oeffentliche_ip, "", "„dynamisch“ speichert keine Adresse");

    const wlan = (await db.pool.query(`SELECT * FROM wlans WHERE location_id = $1`, [loc[0].id])).rows;
    assert.equal(wlan.length, 1);
    assert.ok(!wlan[0].passwort.includes("wlan-geheim-123"));
    assert.equal(decryptField(wlan[0].passwort, fieldAad("wlans", "passwort", customerId)), "wlan-geheim-123");

    const creds = (await db.pool.query(`SELECT * FROM access_credentials WHERE customer_id = $1 AND kategorie <> 'provider' ORDER BY id`, [customerId])).rows;
    assert.deepEqual(creds.map((c) => [c.anwendung, c.portal, c.benutzer]), [
      ["Router / Firewall", "https://192.168.10.1", "admin"],
      ["Domänen-Admin", "testk.local", "Administrator"],
      ["Microsoft 365 Admin", "admin.microsoft.com", "admin@testkunde.onmicrosoft.com"],
    ]);
    assert.ok(creds.every((c) => !/geheim/.test(c.passwort)));
    assert.equal(decryptField(creds[0].passwort, fieldAad("access_credentials", "passwort", customerId)), "fw-geheim");
    assert.equal(decryptField(creds[2].passwort, fieldAad("access_credentials", "passwort", customerId)), "m365-geheim");

    const racks = (await db.pool.query(`SELECT * FROM racks WHERE customer_id = $1`, [customerId])).rows;
    assert.deepEqual(racks.map((r) => [r.name, r.height_u, r.location_id]), [["Serverschrank EG", 24, loc[0].id]]);
    const devs = (await db.pool.query(`SELECT * FROM devices WHERE rack_id = $1 ORDER BY position_u`, [racks[0].id])).rows;
    assert.deepEqual(devs.map((d) => [d.name, d.type, d.position_u, d.height_u]), [
      ["SRV01", "server", 10, 5], ["SW01", "switch", 20, 1], ["FW01", "firewall", 22, 1],
    ]);

    const general = (await db.pool.query(`SELECT * FROM general_devices WHERE customer_id = $1 ORDER BY name`, [customerId])).rows;
    assert.deepEqual(general.map((g) => [g.name, g.ip_adresse, g.bemerkungen]), [
      ["FW01", "192.168.10.1", "Sophos XGS 107"], ["NAS01", "192.168.10.6", "Synology DS923+"],
      ["SRV01", "192.168.10.5", "Dell PowerEdge T350"], ["SW01", "192.168.10.2", "HPE 1930 24G"],
    ]);
    const srv = general.find((g) => g.name === "SRV01");
    assert.equal(srv.linked_device_id, String(devs.find((d) => d.name === "SRV01").id));
    assert.equal(srv.location_id, loc[0].id);
    assert.equal(general.find((g) => g.name === "NAS01").linked_device_id, "");
    assert.equal(result.devices.find((d) => d.index === 3).id, null, "NAS ohne Schrank");

    // Ereignisse erst nach dem COMMIT, je allgemeinem Gerät eines (device.created).
    assert.equal(ev.calls.filter((e) => e.entityType === "general_device").length, 4);
    // Kein Geheimnis in Verlauf oder Ereignis.
    const audit = (await db.pool.query(`SELECT entity_name, detail FROM audit_log WHERE customer_id = $1`, [customerId])).rows;
    assert.ok(audit.length > 0);
    assert.ok(!JSON.stringify(audit).includes("geheim"));
    assert.ok(!JSON.stringify(ev.calls).includes("geheim"));
  });

  test("rollback leaves no rows and emits no events", async () => {
    const customerId = await newCustomer("Abbruch GmbH");
    const { payload, secrets } = exampleDraft();
    // SRV01 ragt aus dem 24-HE-Schrank — erst beim dritten Rack-Gerät, nachdem Standort, Netz, VLANs,
    // WLAN, Zugänge, Schrank und zwei Geräte schon in der Transaktion stehen.
    payload.geraete[2].he = "22–26";
    payload.geraete[0].he = "1";
    const ev = captureEvents();
    try {
      await assert.rejects(
        commitDokuPart(db.pool, deps, { localCustomerId: customerId, customerName: "Abbruch GmbH", payload, secrets, actor: "tester", req: {} }),
        (err) => err.status === 422 && err.path === "geraete.2.he"
      );
    } finally {
      ev.restore();
    }
    for (const sql of [
      `SELECT count(*)::int AS n FROM locations WHERE customer_id = $1`,
      `SELECT count(*)::int AS n FROM racks WHERE customer_id = $1`,
      `SELECT count(*)::int AS n FROM vlans WHERE customer_id = $1`,
      `SELECT count(*)::int AS n FROM access_credentials WHERE customer_id = $1`,
      `SELECT count(*)::int AS n FROM general_devices WHERE customer_id = $1`,
      `SELECT count(*)::int AS n FROM network_overview WHERE customer_id = $1`,
      `SELECT count(*)::int AS n FROM audit_log WHERE customer_id = $1`,
    ]) assert.equal(await count(sql, [customerId]), 0, sql);
    assert.equal(ev.calls.length, 0);
  });

  test("vlan net and purpose go to bemerkung", async () => {
    const customerId = await newCustomer("VLAN GmbH");
    const { payload, secrets } = exampleDraft();
    await commitDokuPart(db.pool, deps, { localCustomerId: customerId, customerName: "VLAN GmbH", payload, secrets, actor: "tester", req: {} });
    const vlans = (await db.pool.query(`SELECT vlan_id, name, bemerkung FROM vlans WHERE customer_id = $1 ORDER BY vlan_id`, [customerId])).rows;
    const aad = fieldAad("vlans", "bemerkung", customerId);
    assert.deepEqual(vlans.map((v) => [v.vlan_id, v.name, decryptField(v.bemerkung, aad)]), [
      ["10", "Clients", "192.168.10.0/24 – Arbeitsplätze · WLAN TESTK-Office"],
      ["20", "VoIP", "192.168.20.0/24 – Telefone"],
    ]);
  });

  test("provider record carries kundennummer", async () => {
    const customerId = await newCustomer("Provider GmbH");
    const { payload, secrets } = exampleDraft();
    await commitDokuPart(db.pool, deps, { localCustomerId: customerId, customerName: "Provider GmbH", payload, secrets, actor: "tester", req: {} });
    const rows = (await db.pool.query(`SELECT anwendung, kundennummer, bemerkung, passwort FROM access_credentials WHERE customer_id = $1 AND kategorie = 'provider'`, [customerId])).rows;
    assert.deepEqual(rows.map((r) => [r.anwendung, r.kundennummer, r.bemerkung]), [["Telekom", "K-4711", "Glasfaser, 500/100"]]);
  });
}
