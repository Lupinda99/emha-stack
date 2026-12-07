// API-Tests für die Werkzeug-Routen (Spec §6.1–§6.4: IP-Plan, Doku-Reifegrad, Notfallblatt,
// Off-/Onboarding-Checkliste) gegen eine Wegwerf-Datenbank. Muster: assets-db.test.js.
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen, damit
// `node --test` auch im nackten node:20-alpine ohne Datenbank durchläuft.
//
// WICHTIG für die CI: scripts/ci.sh mountet für den TEST_DB-Lauf einzelne Testdateien — diese
// Datei braucht dort eine eigene `-v`-Zeile UND einen Eintrag in der Dateiliste dahinter.
//
// Nicht hier getestet: die globale Schreibsperre für "doku-readonly" (permissions.test.js) und die
// ID-Prüfung von app.param (id-param.test.js). Geprüft wird, was tools-routes.js selbst entscheidet.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Werkzeuge: IP-Plan/Reifegrad/Notfallblatt/Checkliste (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  // Vor dem ersten require von crypto-fields setzen: das Modul liest den Schlüssel beim Verschlüsseln
  // aus der Umgebung, und ohne ihn würde schon das Anlegen der Testdaten scheitern.
  process.env.DOKU_ENCRYPTION_KEY = "a".repeat(64);

  const express = require("express");
  const toolsRoutes = require("./tools-routes");
  const permissions = require("./permissions");
  // Dieselbe Instanz, die tools-routes.js benutzt (Node-Modulcache) — nur so lässt sich der Zähler
  // zwischen den Tests zurücksetzen. Ohne das wäre schon der vierte Notfallblatt-Test ein 429,
  // weil die Grenze (3/Minute, Topf "export") über alle Tests derselben Minute zählt.
  const rateLimit = require("./rate-limit");
  const { idParam } = require("./id-param");
  const { encryptField, decryptField, fieldAad } = require("./crypto-fields");

  // Klartext-Passwörter der Testdaten. Sie dürfen in KEINER Antwort auftauchen, außer im
  // Notfallblatt mit ?passwoerter=1 und Secret-Recht — genau das prüfen die Tests unten.
  const DOMAIN_ADMIN_PW = "Dom4enen-Geheim-Pfad";
  const PROVIDER_PW = "Provider-Geheim-Pfad";
  const USER_PW = "Benutzer-Geheim-Pfad";

  let db, server, base;
  const audit = [];
  let currentGroups = "admins";

  const fixture = {};

  before(async () => {
    db = await freshDb();
    const app = express();
    // Dieselbe Umhüllung wie in server.js: ohne sie bliebe eine abgewiesene Zusage in einem
    // Handler als hängende Anfrage stehen, und ein kaputter Test liefe in einen Zeitablauf.
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json({ limit: "1mb" }));
    // Kundenkreis (P1): im Betrieb setzt der Riegel in server.js req.scope; hier „System" = alle Kunden.
    app.use((req, res, next) => { req.scope = require("@emha/stack-core/stack-scope").SYSTEM; next(); });
    app.param(["id"], idParam);

    const logAuditFn = async (_db, entry) => { audit.push(entry); };
    const currentUserFn = (req) => req.header("x-test-user") || "tester";
    const getPermissionsFn = (req) => {
      const groups = String(req.header("x-test-groups") === undefined ? currentGroups : req.header("x-test-groups"))
        .split("|").filter(Boolean);
      const set = permissions.permissionsFor(groups);
      return { isAdmin: groups.includes("admins"), canWrite: set.has("doku.write"), canViewSecrets: set.has("doku.secrets"), set };
    };
    // Wie decryptIfAllowed in server.js (ohne den Verlaufseintrag, der dort am Reveal hängt).
    const decryptIfAllowedFn = (req, encrypted, aad) => {
      if (!getPermissionsFn(req).canViewSecrets) return encrypted ? "•••••• (kein Zugriff)" : "";
      return decryptField(encrypted, aad);
    };
    const customerNameOfFn = async (id) => {
      const { rows } = await db.pool.query(`SELECT name FROM customers WHERE id = $1`, [id]);
      return rows[0] ? rows[0].name : "";
    };

    toolsRoutes.register(app, {
      pool: db.pool,
      logAudit: logAuditFn,
      currentUser: currentUserFn,
      getPermissions: getPermissionsFn,
      decryptIfAllowed: decryptIfAllowedFn,
      decryptField,
      fieldAad,
      customerNameOf: customerNameOfFn,
      viaAssistant: (_req, detail) => detail,
      // Dieselbe Abfrage wie expiringLicenseRows in server.js — der Test reicht sie herein, weil
      // server.js sich nicht laden lässt (es verbindet beim Import zur echten Datenbank).
      expiringLicenses: async (days, customerId) => {
        const params = [days];
        let filter = "";
        if (customerId) { params.push(customerId); filter = ` AND l.customer_id = $${params.length}`; }
        const { rows } = await db.pool.query(
          `SELECT l.id, l.produkt, l.lizenz, l.ablaufdatum, l.installiert_auf, c.id AS customer_id, c.name AS customer_name
             FROM licenses l JOIN customers c ON c.id = l.customer_id
            WHERE l.ablaufdatum ~ '^\\d{4}-\\d{2}-\\d{2}$'
              AND l.ablaufdatum::date <= (now() + ($1 || ' days')::interval)::date
              AND c.deleted_at IS NULL${filter}
            ORDER BY l.ablaufdatum ASC`,
          params
        );
        return rows;
      },
    });

    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    // --- Kunde mit EINEM Standort (Geräte ohne Standort zählen dort mit) ------------------------
    fixture.kunde = await customer("Kanzlei Werkzeug & Partner");
    fixture.standort = await location(fixture.kunde, "Standort Stuttgart", "Zugang über Hintereingang, Schlüssel bei Frau Muster.");
    await networkOverview(fixture.kunde, fixture.standort, {
      ip_adressbereich: "10.30.0.0/24",
      dhcp_bereich: "10.30.0.100 - 10.30.0.199",
      gateway: "10.30.0.1",
      dns: "10.30.0.1, 10.30.0.2",
      oeffentliche_ip: "203.0.113.7",
      domaene: "kanzlei.local",
      domaenen_admin: "kanzlei\\admin",
      domaenen_admin_passwort: DOMAIN_ADMIN_PW,
      backup: "Veeam auf NAS, täglich 22 Uhr",
      telefonanlage: "3CX v20",
      mailsystem: "Microsoft 365",
    });
    fixture.srv = await generalDevice(fixture.kunde, "SRV-01", "10.30.0.10", fixture.standort);
    fixture.nas = await generalDevice(fixture.kunde, "NAS-OHNE-STANDORT", "10.30.0.11", null);
    fixture.rack = await rack(fixture.kunde, fixture.standort, "Serverschrank EG", 42);
    fixture.provider = await credential(fixture.kunde, "Telekom Business", "provider", PROVIDER_PW);
    await credential(fixture.kunde, "Nur eine Anwendung", "anwendung", "egal");
    fixture.lizenz = await license(fixture.kunde, "Veeam Backup Essentials", inTagen(30));
    fixture.dokument = await document(fixture.kunde, "Kontakte", true);
    fixture.benutzer = await itUser(fixture.kunde, "m.muster", "m.muster@example.org", fixture.srv, USER_PW);
    await relation(fixture.kunde, "it_user", fixture.benutzer, "credential", fixture.provider);
    await relation(fixture.kunde, "it_user", fixture.benutzer, "license", fixture.lizenz);
    await relation(fixture.kunde, "it_user", fixture.benutzer, "general_device", fixture.nas);

    // --- Kunde mit ZWEI Standorten (Geräte ohne Standort zählen nirgends mit) -------------------
    fixture.kunde2 = await customer("Zwei Standorte GmbH");
    fixture.zwei_a = await location(fixture.kunde2, "Werk Nord", "");
    fixture.zwei_b = await location(fixture.kunde2, "Werk Süd", "");
    await networkOverview(fixture.kunde2, fixture.zwei_a, { ip_adressbereich: "192.168.5.0/24", gateway: "192.168.5.1" });
    await generalDevice(fixture.kunde2, "NORD-01", "192.168.5.10", fixture.zwei_a);
    await generalDevice(fixture.kunde2, "HEIMATLOS", "192.168.5.99", null);
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  // --- Hilfen -----------------------------------------------------------------------------------

  const req = (method, path, body, headers) =>
    fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async (method, path, body, headers) => {
    const res = await req(method, path, body, headers);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const html = async (path, headers) => {
    const res = await req("GET", path, undefined, headers);
    return {
      status: res.status,
      type: res.headers.get("content-type") || "",
      cache: res.headers.get("cache-control") || "",
      body: await res.text(),
    };
  };

  // „Heute + n“ nach Berliner Kalendertag, wie die Fristen rechnen (assets.daysUntil) — mit dem
  // UTC-Tag wäre der Test zwischen 22 und 24 Uhr UTC um einen Tag daneben.
  function inTagen(n) {
    const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date()).split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }

  async function customer(name) {
    const { rows } = await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name]);
    return rows[0].id;
  }
  async function location(customerId, name, notes) {
    const { rows } = await db.pool.query(
      `INSERT INTO locations (customer_id, name, notes) VALUES ($1, $2, $3) RETURNING id`, [customerId, name, notes || ""]
    );
    return rows[0].id;
  }
  async function networkOverview(customerId, locationId, values) {
    const v = { ...values };
    if (v.domaenen_admin_passwort) {
      v.domaenen_admin_passwort = encryptField(v.domaenen_admin_passwort, fieldAad("network_overview", "domaenen_admin_passwort", customerId));
    }
    const cols = Object.keys(v);
    const params = [customerId, locationId, ...cols.map((c) => v[c])];
    await db.pool.query(
      `INSERT INTO network_overview (customer_id, location_id${cols.map((c) => `, ${c}`).join("")})
       VALUES ($1, $2${cols.map((_c, i) => `, $${i + 3}`).join("")})`,
      params
    );
  }
  async function generalDevice(customerId, name, ip, locationId) {
    const { rows } = await db.pool.query(
      `INSERT INTO general_devices (customer_id, name, ip_adresse, location_id, geraetetyp)
       VALUES ($1, $2, $3, $4, 'Server') RETURNING id`,
      [customerId, name, ip, locationId]
    );
    return rows[0].id;
  }
  async function rack(customerId, locationId, name, heightU) {
    const { rows } = await db.pool.query(
      `INSERT INTO racks (customer_id, location_id, name, height_u) VALUES ($1, $2, $3, $4) RETURNING id`,
      [customerId, locationId, name, heightU]
    );
    return rows[0].id;
  }
  async function credential(customerId, anwendung, kategorie, passwort) {
    const { rows } = await db.pool.query(
      `INSERT INTO access_credentials (customer_id, anwendung, kategorie, kundennummer, portal, benutzer, passwort)
       VALUES ($1, $2, $3, 'KD-4711', 'https://portal.example.org', 'kanzlei-admin', $4) RETURNING id`,
      [customerId, anwendung, kategorie, encryptField(passwort, fieldAad("access_credentials", "passwort", customerId))]
    );
    return rows[0].id;
  }
  async function license(customerId, produkt, ablaufdatum) {
    const { rows } = await db.pool.query(
      `INSERT INTO licenses (customer_id, produkt, ablaufdatum) VALUES ($1, $2, $3) RETURNING id`,
      [customerId, produkt, ablaufdatum]
    );
    return rows[0].id;
  }
  async function document(customerId, title, pinned) {
    const { rows } = await db.pool.query(
      `INSERT INTO documents (customer_id, title, slug, body_md, pinned) VALUES ($1, $2, $3, '', $4) RETURNING id`,
      [customerId, title, String(title).toLowerCase(), !!pinned]
    );
    return rows[0].id;
  }
  async function itUser(customerId, benutzer, email, linkedDeviceId, passwort) {
    const { rows } = await db.pool.query(
      `INSERT INTO it_users (customer_id, benutzer, email, linked_general_device_id, passwort)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [customerId, benutzer, email, String(linkedDeviceId), encryptField(passwort, fieldAad("it_users", "passwort", customerId))]
    );
    return rows[0].id;
  }
  async function relation(customerId, aType, aId, bType, bId) {
    await db.pool.query(
      `INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id) VALUES ($1, $2, $3, $4, $5)`,
      [customerId, aType, aId, bType, bId]
    );
  }

  // ===============================================================================================
  // §6.1 IP-Plan
  // ===============================================================================================

  test("IP-Plan: Einträge für die Geräte des Standorts, Netz aus der Netzwerkübersicht", async () => {
    const { status, body } = await json("GET", `/api/locations/${fixture.standort}/ip-plan`);
    assert.equal(status, 200);
    assert.equal(body.plan.ok, true);
    assert.equal(body.plan.network, "10.30.0.0");
    assert.equal(body.plan.prefix, 24);
    assert.equal(body.location.name, "Standort Stuttgart");

    const byIp = new Map(body.plan.entries.map((e) => [e.ip, e]));
    assert.ok(byIp.has("10.30.0.10"), "Gerät des Standorts fehlt im Plan");
    assert.equal(byIp.get("10.30.0.10").device.name, "SRV-01");
    // Gateway/DNS bekommen ihre Zeile, auch ohne eigenes Gerät.
    assert.ok(byIp.get("10.30.0.1").flags.includes("gateway"));
    assert.ok(byIp.get("10.30.0.2").flags.includes("dns"));
  });

  test("IP-Plan: Geräte ohne Standort zählen beim EINZIGEN Standort mit", async () => {
    const { body } = await json("GET", `/api/locations/${fixture.standort}/ip-plan`);
    const namen = body.plan.entries.filter((e) => e.device).map((e) => e.device.name);
    assert.ok(namen.includes("NAS-OHNE-STANDORT"), "Gerät ohne Standort fehlt, obwohl es nur einen Standort gibt");
  });

  test("IP-Plan: bei mehreren Standorten zählen Geräte ohne Standort NICHT mit", async () => {
    const { status, body } = await json("GET", `/api/locations/${fixture.zwei_a}/ip-plan`);
    assert.equal(status, 200);
    const namen = body.plan.entries.filter((e) => e.device).map((e) => e.device.name);
    assert.ok(namen.includes("NORD-01"));
    assert.ok(!namen.includes("HEIMATLOS"), "Gerät ohne Standort darf bei zwei Standorten nicht mitzählen");
  });

  test("IP-Plan: ohne CIDR nicht berechenbar, unbekannter Standort 404", async () => {
    const ohneNetz = await json("GET", `/api/locations/${fixture.zwei_b}/ip-plan`);
    assert.equal(ohneNetz.status, 200);
    assert.equal(ohneNetz.body.plan.ok, false);
    assert.ok(ohneNetz.body.plan.reason.length > 0);

    const weg = await json("GET", `/api/locations/999999/ip-plan`);
    assert.equal(weg.status, 404);
  });

  // ===============================================================================================
  // §6.2 Doku-Reifegrad
  // ===============================================================================================

  test("Reifegrad: Score steigt, nachdem Netzwerkdaten angelegt wurden", async () => {
    const kunde = await customer("Reifegrad-Kunde");
    const loc = await location(kunde, "Hauptstandort", "");
    await generalDevice(kunde, "PC-01", "10.9.0.5", loc);

    const vorher = await json("GET", `/api/customers/${kunde}/completeness`);
    assert.equal(vorher.status, 200);
    assert.equal(vorher.body.checks.find((c) => c.key === "network-basics").ok, false);
    assert.equal(vorher.body.facts.devices, 1);

    await networkOverview(kunde, loc, {
      ip_adressbereich: "10.9.0.0/24", gateway: "10.9.0.1", dns: "10.9.0.1",
      domaene: "reife.local", domaenen_admin: "admin", backup: "Veeam",
    });

    const nachher = await json("GET", `/api/customers/${kunde}/completeness`);
    assert.equal(nachher.status, 200);
    assert.ok(nachher.body.score > vorher.body.score, `Score muss steigen (${vorher.body.score} → ${nachher.body.score})`);
    assert.equal(nachher.body.checks.find((c) => c.key === "network-basics").ok, true);
    assert.equal(nachher.body.checks.find((c) => c.key === "domain-admin").ok, true);
    assert.equal(nachher.body.checks.find((c) => c.key === "backup").ok, true);
    // Die Fakten fahren mit, damit die Oberfläche Zahlen zeigen kann, ohne zweite Abfrage.
    assert.equal(nachher.body.facts.locations.length, 1);
    assert.equal(nachher.body.facts.locations[0].has_gateway, true);
  });

  test("Reifegrad: Provider-Zugang, Ansprechpartner und Score des gepflegten Kunden", async () => {
    const { status, body } = await json("GET", `/api/customers/${fixture.kunde}/completeness`);
    assert.equal(status, 200);
    assert.equal(body.checks.find((c) => c.key === "providers").ok, true);
    assert.equal(body.checks.find((c) => c.key === "contacts").ok, true);
    assert.ok(body.score >= 0 && body.score <= 100);
    assert.equal(typeof body.facts.providers, "number");
  });

  test("Reifegrad: unbekannter Kunde 404", async () => {
    const { status } = await json("GET", `/api/customers/999999/completeness`);
    assert.equal(status, 404);
  });

  test("Reifegrad: die Sammelabfrage liefert jeden lebenden Kunden, den gelöschten nicht", async () => {
    // Ein leerer Kunde (nichts dokumentiert → 0), ein gepflegter (> 0) und einer im Papierkorb.
    const leer = await customer("Sammel-Reifegrad leer");
    const gepflegt = await customer("Sammel-Reifegrad gepflegt");
    const loc = await location(gepflegt, "Hauptstandort", "");
    await networkOverview(gepflegt, loc, {
      ip_adressbereich: "10.8.0.0/24", gateway: "10.8.0.1", dns: "10.8.0.1",
      domaene: "sammel.local", domaenen_admin: "admin", backup: "Veeam",
    });
    await generalDevice(gepflegt, "PC-SAMMEL", "10.8.0.5", loc);
    const geloescht = await customer("Sammel-Reifegrad gelöscht");
    await db.pool.query(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [geloescht]);

    const { status, body } = await json("GET", "/api/customer-completeness");
    assert.equal(status, 200);
    const byId = new Map(body.items.map((i) => [i.customer_id, i.score]));

    assert.equal(byId.get(leer), 0, "ein Kunde ohne jede Dokumentation hat 0 %");
    assert.ok(byId.get(gepflegt) > 0, `gepflegter Kunde muss > 0 sein (war ${byId.get(gepflegt)})`);
    assert.equal(byId.has(geloescht), false, "ein Kunde im Papierkorb taucht nicht auf");
    assert.ok(byId.has(fixture.kunde) && byId.has(fixture.kunde2), "alle lebenden Kunden sind dabei");

    // Derselbe Wert wie die Einzelabfrage — Kachel und Kundenliste dürfen nie auseinanderlaufen.
    const einzeln = await json("GET", `/api/customers/${fixture.kunde}/completeness`);
    assert.equal(byId.get(fixture.kunde), einzeln.body.score);
  });

  // ===============================================================================================
  // §6.3 Notfallblatt
  // ===============================================================================================

  test("Notfallblatt: ohne Secret-Recht ist passwoerter=1 verboten (403)", async () => {
    rateLimit._reset();
    const res = await html(`/api/customers/${fixture.kunde}/notfallblatt?passwoerter=1`, { "x-test-groups": "doku-no-secrets" });
    assert.equal(res.status, 403);
    assert.ok(!res.body.includes(DOMAIN_ADMIN_PW), "403-Antwort darf kein Passwort enthalten");
    assert.equal(res.cache, "no-store", "auch die Ablehnung darf nicht zwischengespeichert werden");
  });

  test("Notfallblatt: passwoerter=0 liefert HTML ohne Klartext-Passwort, Verlauf 'exported'", async () => {
    rateLimit._reset();
    audit.length = 0;
    const res = await html(`/api/customers/${fixture.kunde}/notfallblatt?passwoerter=0`);
    assert.equal(res.status, 200);
    assert.ok(res.type.startsWith("text/html"), `Content-Type: ${res.type}`);
    // Ein Abzug echter Kundendaten gehört in keinen Zwischenspeicher — auch nicht in den des
    // Zurück-Knopfs.
    assert.equal(res.cache, "no-store", `Cache-Control: ${res.cache}`);

    assert.ok(res.body.includes("Kanzlei Werkzeug &amp; Partner"), "Kundenname fehlt (und muss escaped sein)");
    assert.ok(res.body.includes("Standort Stuttgart"));
    assert.ok(res.body.includes("Hintereingang"), "Standortnotiz fehlt");
    assert.ok(res.body.includes("10.30.0.0/24") || res.body.includes("10.30.0.0"), "Netzwerk-Kerndaten fehlen");
    assert.ok(res.body.includes("kanzlei.local"), "Domäne fehlt");
    assert.ok(res.body.includes("Veeam auf NAS"), "Backup fehlt");
    assert.ok(res.body.includes("3CX v20") && res.body.includes("Microsoft 365"), "Telefonanlage/Mailsystem fehlen");
    assert.ok(res.body.includes("Telekom Business") && res.body.includes("KD-4711"), "Provider-Zugang fehlt");
    assert.ok(!res.body.includes("Nur eine Anwendung"), "Nur Zugänge der Kategorie Provider gehören aufs Notfallblatt");
    assert.ok(res.body.includes("Serverschrank EG"), "Schrank fehlt");
    assert.ok(res.body.includes("Veeam Backup Essentials"), "Lizenz mit Ablauf fehlt");
    assert.ok(res.body.includes("Kontakte"), "Angepinntes Dokument fehlt");
    assert.ok(res.body.includes("••••••"), "Maskierte Passwörter fehlen");

    assert.ok(!res.body.includes(DOMAIN_ADMIN_PW), "Domänen-Admin-Passwort steht im Klartext im Notfallblatt");
    assert.ok(!res.body.includes(PROVIDER_PW), "Provider-Passwort steht im Klartext im Notfallblatt");

    const eintrag = audit.find((a) => a.action === "exported");
    assert.ok(eintrag, "Verlaufseintrag 'exported' fehlt");
    assert.equal(eintrag.customerId, fixture.kunde);
    assert.ok(eintrag.detail.includes("ohne Passwörter"), `Detail: ${eintrag.detail}`);
    assert.ok(!eintrag.detail.includes(DOMAIN_ADMIN_PW));
  });

  test("Notfallblatt: passwoerter=1 mit Secret-Recht zeigt die Passwörter und protokolliert das", async () => {
    rateLimit._reset();
    audit.length = 0;
    const res = await html(`/api/customers/${fixture.kunde}/notfallblatt?passwoerter=1`, { "x-test-groups": "admins" });
    assert.equal(res.status, 200);
    assert.equal(res.cache, "no-store", `Cache-Control: ${res.cache}`);
    assert.ok(res.body.includes(DOMAIN_ADMIN_PW), "Domänen-Admin-Passwort fehlt trotz Recht");
    assert.ok(res.body.includes(PROVIDER_PW), "Provider-Passwort fehlt trotz Recht");

    const eintrag = audit.find((a) => a.action === "exported");
    assert.ok(eintrag, "Verlaufseintrag 'exported' fehlt");
    assert.ok(eintrag.detail.includes("mit Passwörtern"), `Detail: ${eintrag.detail}`);
    assert.ok(!eintrag.detail.includes(DOMAIN_ADMIN_PW), "Das Passwort darf nie im Verlauf stehen");
  });

  test("Notfallblatt: unbekannter Kunde 404", async () => {
    rateLimit._reset();
    const res = await html(`/api/customers/999999/notfallblatt`);
    assert.equal(res.status, 404);
  });

  test("Notfallblatt: der vierte Abruf in einer Minute läuft in die Mengenbegrenzung (429)", async () => {
    rateLimit._reset();
    const kopf = { "x-test-user": "vielabrufer@example.org" };
    for (let n = 1; n <= 3; n++) {
      const ok = await html(`/api/customers/${fixture.kunde}/notfallblatt`, kopf);
      assert.equal(ok.status, 200, `Abruf ${n} sollte durchgehen`);
    }
    const zuviel = await html(`/api/customers/${fixture.kunde}/notfallblatt`, kopf);
    assert.equal(zuviel.status, 429);
    assert.match(zuviel.body, /Zu viele Anfragen/);
    // Derselbe Topf wie der Gesamt-Export ("export"): ein anderer Benutzer hat sein eigenes Budget.
    const anderer = await html(`/api/customers/${fixture.kunde}/notfallblatt`, { "x-test-user": "jemand.anderes@example.org" });
    assert.equal(anderer.status, 200);
    rateLimit._reset();
  });

  // ===============================================================================================
  // §6.4 Off-/Onboarding-Checkliste
  // ===============================================================================================

  test("Checkliste: Offboarding erzeugt ein Dokument mit Aufgabenzeilen und Gerätenamen", async () => {
    const { status, body } = await json("POST", `/api/it-users/${fixture.benutzer}/checklist`, { kind: "offboarding" });
    assert.equal(status, 201);
    assert.ok(Number.isInteger(body.document_id), "document_id fehlt");

    const { rows } = await db.pool.query(`SELECT * FROM documents WHERE id = $1`, [body.document_id]);
    const doc = rows[0];
    assert.ok(doc, "Dokument wurde nicht angelegt");
    assert.equal(doc.customer_id, fixture.kunde);
    // EIN Ordner, kein Pfad: "Onboarding/Offboarding" hätte normalizeFolder in zwei Ebenen zerlegt.
    assert.equal(doc.folder, "Onboarding und Offboarding");
    assert.deepEqual(doc.tags_json, ["Offboarding"]);
    assert.match(doc.title, /^Offboarding m\.muster \d{4}-\d{2}-\d{2}$/);
    assert.equal(doc.version, 1);

    const text = doc.body_md;
    assert.ok(text.includes("- [ ] "), "Keine Aufgabenzeilen im Dokument");
    assert.ok(text.includes("m.muster@example.org"), "E-Mail im Kopf fehlt");
    assert.ok(text.includes("## Geräte") && text.includes("## Zugänge") && text.includes("## Lizenzen") && text.includes("## Sonstiges"),
      "Abschnitte fehlen");
    // Verknüpftes Gerät (it_users.linked_general_device_id) UND Kante aus `relations`.
    assert.ok(text.includes("SRV-01"), "Verknüpftes Gerät fehlt");
    assert.ok(text.includes("NAS-OHNE-STANDORT"), "Gerät aus relations fehlt");
    assert.ok(text.includes("Telekom Business"), "Zugang aus relations fehlt");
    assert.ok(text.includes("Veeam Backup Essentials"), "Lizenz aus relations fehlt");
    assert.ok(text.includes("einziehen"), "Offboarding-Aktion fehlt");
    assert.ok(text.includes("AD-Konto"), "Standardblock fehlt");

    // NIEMALS ein Passwort im Dokument (Spec §6.4).
    assert.ok(!text.includes(USER_PW) && !text.includes(PROVIDER_PW) && !text.includes(DOMAIN_ADMIN_PW),
      "Im Checklisten-Dokument steht ein Passwort");

    // Erste Fassung wird wie bei jedem anderen Dokument mitgeschrieben.
    const v = await db.pool.query(`SELECT count(*)::int AS n FROM document_versions WHERE document_id = $1`, [body.document_id]);
    assert.equal(v.rows[0].n, 1);

    const eintrag = audit.find((a) => a.action === "created" && a.entityType === "document" && a.entityName === doc.title);
    assert.ok(eintrag, "Verlaufseintrag für das neue Dokument fehlt");
  });

  test("Checkliste: Onboarding nutzt die Onboarding-Texte und einen eigenen Titel", async () => {
    const { status, body } = await json("POST", `/api/it-users/${fixture.benutzer}/checklist`, { kind: "onboarding" });
    assert.equal(status, 201);
    const { rows } = await db.pool.query(`SELECT * FROM documents WHERE id = $1`, [body.document_id]);
    assert.match(rows[0].title, /^Onboarding m\.muster \d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(rows[0].tags_json, ["Onboarding"]);
    assert.ok(rows[0].body_md.includes("bereitstellen"), "Onboarding-Aktion fehlt");
    assert.ok(!rows[0].body_md.includes("einziehen"), "Offboarding-Aktion im Onboarding-Dokument");
    // Zweimal derselbe Titel am selben Tag wäre ein Slug-Konflikt — der Slug muss ausweichen.
    assert.ok(rows[0].slug.length > 0);
  });

  test("Checkliste: unbekannte Art 400, unbekannter Benutzer 404", async () => {
    const falsch = await json("POST", `/api/it-users/${fixture.benutzer}/checklist`, { kind: "irgendwas" });
    assert.equal(falsch.status, 400);
    const fehlt = await json("POST", `/api/it-users/999999/checklist`, { kind: "offboarding" });
    assert.equal(fehlt.status, 404);
  });

  test("Checkliste: zwei Läufe am selben Tag erzeugen zwei Dokumente mit unterschiedlichem Slug", async () => {
    const a = await json("POST", `/api/it-users/${fixture.benutzer}/checklist`, { kind: "offboarding" });
    const b = await json("POST", `/api/it-users/${fixture.benutzer}/checklist`, { kind: "offboarding" });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.notEqual(a.body.document_id, b.body.document_id);
    const { rows } = await db.pool.query(`SELECT slug FROM documents WHERE id = ANY($1::int[])`, [[a.body.document_id, b.body.document_id]]);
    assert.notEqual(rows[0].slug, rows[1].slug);
  });
}
