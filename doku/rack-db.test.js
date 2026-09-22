// API-Tests für die Schrank-Welt (Schränke, Geräte, Ports, Verbindungen, Patchliste) gegen eine
// Wegwerf-Datenbank — Muster: assets-db.test.js.
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen, damit
// `node --test` auch im nackten node:20-alpine ohne Datenbank durchläuft.
//
// WICHTIG für die CI: scripts/ci.sh hängt für den TEST_DB-Lauf nur einzelne Testdateien in den
// Container. Diese Datei hat dort eine eigene -v-Zeile und steht in der node --test-Liste.
//
// Geprüft wird rack-routes.js — genau das Modul, in das die Schrank-Routen aus server.js gezogen
// wurden (server.js selbst lässt sich nicht laden: es ruft am Dateiende initDb() und app.listen()
// auf). Die Helfer, die server.js sonst hereinreicht (Audit, Benutzer, Standortauflösung,
// Anhang-Aufräumen), stehen hier als schlanke Doppel — getestet wird, was rack-routes.js selbst
// entscheidet.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Schränke, Geräte, Ports (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const registerRackRoutes = require("./rack-routes");

  let db, server, base, helpers;
  const audit = [];
  let isAdmin = true;

  const fixture = {};

  before(async () => {
    db = await freshDb();
    const app = express();
    // Dieselbe Umhüllung wie in server.js: ohne sie bliebe eine abgewiesene Zusage in einem
    // Handler als hängende Anfrage stehen, und ein kaputter Test liefe in einen Zeitablauf statt
    // in eine Fehlermeldung.
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json({ limit: "1mb" }));

    helpers = registerRackRoutes(app, {
      pool: db.pool,
      logAudit: async (_db, entry) => { audit.push(entry); },
      currentUser: () => "tester",
      isAdminReq: () => isAdmin,
      viaAssistant: (_req, detail) => detail,
      safeUrl: (v) => (/^https?:\/\//i.test(String(v || "").trim()) ? String(v).trim() : ""),
      parseVlanList: (v) => String(v || ""),
      publicBaseUrl: () => "https://doku.test",
      deleteAttachmentsFor: async () => {},
      DEVICE_TYPES: ["switch", "patchpanel", "firewall", "router", "server", "ups", "other"],
      // Verkürzte Fassung von server.js' resolveLocationId: einziger Standort, sonst neu angelegt.
      // Die volle Auflösung (mehrere Standorte → Frontend muss fragen) gehört nicht hierher.
      resolveLocationId: async (customerId, provided) => {
        if (provided) return parseInt(provided, 10);
        const { rows } = await db.pool.query(`SELECT id FROM locations WHERE customer_id = $1 ORDER BY id LIMIT 1`, [customerId]);
        if (rows[0]) return rows[0].id;
        const neu = await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Hauptstandort') RETURNING id`, [customerId]);
        return neu.rows[0].id;
      },
    });

    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    fixture.kunde = await customer("Schrank-Kunde");
    fixture.fremd = await customer("Fremder Kunde");
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  // --- Hilfen -------------------------------------------------------------------------------------

  const req = (method, path, body) =>
    fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async (method, path, body) => {
    const res = await req(method, path, body);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };

  async function customer(name) {
    const { rows } = await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name]);
    return rows[0].id;
  }
  async function portsOf(deviceId) {
    const { rows } = await db.pool.query(
      `SELECT id, port_number, kind, label FROM ports WHERE device_id = $1 ORDER BY port_number`, [deviceId]);
    return rows;
  }

  // --- Schrank anlegen ------------------------------------------------------------------------------

  test("einen Schrank anlegen — mit Standort, im Verlauf, in der Kundenliste", async () => {
    const ohneName = await json("POST", `/api/customers/${fixture.kunde}/racks`, { name: " ", height_u: 12 });
    assert.equal(ohneName.status, 400);

    const ungueltigeHoehe = await json("POST", `/api/customers/${fixture.kunde}/racks`, { name: "Serverraum", height_u: 0 });
    assert.equal(ungueltigeHoehe.status, 400);

    const ok = await json("POST", `/api/customers/${fixture.kunde}/racks`, { name: "Serverraum", height_u: 12 });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.rack.height_u, 12);
    assert.ok(ok.body.rack.location_id, "ein Schrank ohne Standort wäre nirgendwo");
    fixture.rack = ok.body.rack.id;
    assert.ok(audit.some((a) => a.entityType === "rack" && a.action === "created" && a.entityName === "Serverraum"));

    const unbekannt = await json("POST", `/api/customers/999999/racks`, { name: "X", height_u: 6 });
    assert.equal(unbekannt.status, 404);

    // Zweiter Schrank desselben Kunden — für die Verbindung über Schrankgrenzen weiter unten.
    const zweiter = await json("POST", `/api/customers/${fixture.kunde}/racks`, { name: "Etagenverteiler", height_u: 6 });
    assert.equal(zweiter.status, 201);
    fixture.rack2 = zweiter.body.rack.id;
  });

  // --- Geräte anlegen -------------------------------------------------------------------------------

  test("ein Gerät anlegen: Typ, Position und Portanzahl werden geprüft, Ports entstehen mit", async () => {
    const falscherTyp = await json("POST", `/api/racks/${fixture.rack}/devices`, {
      name: "SW-01", type: "zauberkasten", position_u: 1,
    });
    assert.equal(falscherTyp.status, 400);
    assert.match(falscherTyp.body.error, /Ungültiger Typ/);

    const zuVielePorts = await json("POST", `/api/racks/${fixture.rack}/devices`, {
      name: "SW-01", type: "switch", position_u: 1, port_count: 99999,
    });
    assert.equal(zuVielePorts.status, 400);

    const zuGross = await json("POST", `/api/racks/${fixture.rack}/devices`, {
      name: "SRV-Riese", type: "server", position_u: 11, height_u: 4,
    });
    assert.equal(zuGross.status, 400);
    assert.match(zuGross.body.error, /passt nicht/);

    const sw = await json("POST", `/api/racks/${fixture.rack}/devices`, {
      name: "SW-01", type: "switch", position_u: 1, height_u: 1, port_count: 24, sfp_port_count: 4, poe: true,
    });
    assert.equal(sw.status, 201);
    fixture.switch = sw.body.device.id;
    const ports = await portsOf(fixture.switch);
    assert.equal(ports.length, 28);
    assert.deepEqual(ports.filter((p) => p.kind === "rj45").map((p) => p.port_number).slice(0, 3), [1, 2, 3]);
    assert.deepEqual(ports.filter((p) => p.kind === "sfp").map((p) => p.port_number), [25, 26, 27, 28],
      "SFP-Ports werden hinter den RJ45-Ports weitergezählt");

    const pp = await json("POST", `/api/racks/${fixture.rack}/devices`, {
      name: "PP-01", type: "patchpanel", position_u: 3, height_u: 1, port_count: 24,
    });
    assert.equal(pp.status, 201);
    fixture.panel = pp.body.device.id;
  });

  test("ein Gerät auf einer belegten Position wird mit 409 abgelehnt", async () => {
    const res = await json("POST", `/api/racks/${fixture.rack}/devices`, {
      name: "SRV-01", type: "server", position_u: 1, height_u: 2,
    });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /überschneidet/);

    // Auf freier Fläche geht dasselbe Gerät durch.
    const ok = await json("POST", `/api/racks/${fixture.rack}/devices`, {
      name: "SRV-01", type: "server", position_u: 5, height_u: 2,
    });
    assert.equal(ok.status, 201);
    fixture.server = ok.body.device.id;
  });

  // --- Stammdaten ändern (Spec §5.1) ----------------------------------------------------------------

  test("Gerätestammdaten ändern: Typ, PoE und Stromquelle, mit den geänderten Feldern im Verlauf", async () => {
    const res = await json("PATCH", `/api/devices/${fixture.server}`, {
      type: "ups", poe: false, power_source: "USV-A", know_url: "https://know.example/srv",
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.device.type, "ups");
    assert.equal(res.body.device.power_source, "USV-A");
    assert.equal(res.body.device.know_url, "https://know.example/srv");
    const eintrag = audit.filter((a) => a.entityType === "device" && a.action === "updated").pop();
    assert.ok(eintrag, "die Änderung fehlt im Verlauf");
    assert.match(eintrag.detail, /Typ/, "das Verlaufsdetail nennt die geänderten Felder nicht");
    assert.match(eintrag.detail, /Stromquelle/);

    // Zurück auf den Ausgangszustand, damit die folgenden Tests vom Typ unabhängig bleiben.
    await json("PATCH", `/api/devices/${fixture.server}`, { type: "server" });
  });

  test("ein unbekannter Typ wird abgelehnt, bevor irgendetwas geschrieben wird", async () => {
    const res = await json("PATCH", `/api/devices/${fixture.server}`, { type: "zauberkasten", name: "Neuer Name" });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Ungültiger Typ/);
    const { body } = await json("GET", `/api/racks/${fixture.rack}`);
    const srv = body.devices.find((d) => d.id === fixture.server);
    assert.equal(srv.name, "SRV-01", "der Name wurde trotz abgelehnter Änderung geschrieben");
  });

  test("die Höhe in einen belegten Bereich vergrößern → 409, über den Schrank hinaus → 400", async () => {
    // SRV-01 steht auf HE 5–6, PP-01 auf HE 3: nach oben ist kein Platz, aber 5–6 → 5–8 wäre frei.
    const belegt = await json("PATCH", `/api/devices/${fixture.server}`, { position_u: 2, height_u: 4 });
    assert.equal(belegt.status, 409);
    assert.match(belegt.body.error, /überschneidet/);

    const zuGross = await json("PATCH", `/api/devices/${fixture.server}`, { height_u: 9 });
    assert.equal(zuGross.status, 400);
    assert.equal(zuGross.body.error, "Gerät passt nicht mehr in den Schrank");

    const ok = await json("PATCH", `/api/devices/${fixture.server}`, { height_u: 4 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.device.height_u, 4);
    await json("PATCH", `/api/devices/${fixture.server}`, { height_u: 2 });
  });

  // --- Ports: Label, Verbindungen, Anzahl ändern ----------------------------------------------------

  test("einen Port beschriften", async () => {
    const ports = await portsOf(fixture.panel);
    fixture.panelPort1 = ports[0].id;
    const res = await json("PATCH", `/api/ports/${fixture.panelPort1}`, { label: "Büro 1 links" });
    assert.equal(res.status, 200);
    assert.equal(res.body.port.label, "Büro 1 links");

    const unbekannt = await json("PATCH", `/api/ports/999999`, { label: "x" });
    assert.equal(unbekannt.status, 404);
  });

  test("eine Verbindung im selben Schrank anlegen", async () => {
    const swPorts = await portsOf(fixture.switch);
    const ppPorts = await portsOf(fixture.panel);
    fixture.swPort1 = swPorts[0].id;
    const res = await json("POST", "/api/connections", {
      port_a_id: fixture.swPort1, port_b_id: ppPorts[0].id, vlan: 10, speed: "1G", cable_type: "Cat6",
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.connection.vlan, 10);
    fixture.connection = res.body.connection.id;

    const doppelt = await json("POST", "/api/connections", {
      port_a_id: fixture.swPort1, port_b_id: ppPorts[1].id,
    });
    assert.equal(doppelt.status, 409);
  });

  test("eine Verbindung über zwei Schränke desselben Kunden ist erlaubt, über Kundengrenzen nicht", async () => {
    const zweitGeraet = await json("POST", `/api/racks/${fixture.rack2}/devices`, {
      name: "SW-EV", type: "switch", position_u: 1, height_u: 1, port_count: 8,
    });
    assert.equal(zweitGeraet.status, 201);
    fixture.switch2 = zweitGeraet.body.device.id;

    const swPorts = await portsOf(fixture.switch);
    const sw2Ports = await portsOf(fixture.switch2);
    const uplink = await json("POST", "/api/connections", {
      port_a_id: swPorts[23].id, port_b_id: sw2Ports[0].id, vlan: 1, speed: "10G", cable_type: "LWL",
    });
    assert.equal(uplink.status, 201, "eine Verbindung zwischen zwei Schränken desselben Kunden muss gehen");
    fixture.uplinkPortA = swPorts[23].id;

    // Dieselbe Verbindung zu einem fremden Kunden: abgelehnt.
    const fremderRack = await json("POST", `/api/customers/${fixture.fremd}/racks`, { name: "Fremd", height_u: 4 });
    const fremdesGeraet = await json("POST", `/api/racks/${fremderRack.body.rack.id}/devices`, {
      name: "SW-F", type: "switch", position_u: 1, port_count: 2,
    });
    const fremdePorts = await portsOf(fremdesGeraet.body.device.id);
    const res = await json("POST", "/api/connections", {
      port_a_id: swPorts[10].id, port_b_id: fremdePorts[0].id,
    });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /unterschiedlichen Kunden/);
  });

  test("die Kabelliste des Kunden nennt beide Seiten mit Schrank, Gerät, Port und Beschriftung", async () => {
    const { status, body } = await json("GET", `/api/customers/${fixture.kunde}/connections`);
    assert.equal(status, 200);
    assert.equal(body.connections.length, 2);
    const ueberSchraenke = body.connections.find((c) => c.rack_a_name !== c.rack_b_name);
    assert.ok(ueberSchraenke, "die Verbindung über zwei Schränke fehlt in der Kabelliste");
    assert.equal(ueberSchraenke.device_b_name, "SW-EV");
    const imSchrank = body.connections.find((c) => c.rack_a_name === c.rack_b_name);
    assert.equal(imSchrank.port_b_label, "Büro 1 links");
  });

  test("Ports verringern, während einer davon eine Verbindung hat → 409 mit den Portnummern", async () => {
    // SW-01: Port 24 (RJ45) trägt den Uplink in den zweiten Schrank.
    const res = await json("PATCH", `/api/devices/${fixture.switch}`, { port_count: 20 });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, "Ports 24 haben Verbindungen");
    assert.deepEqual(res.body.ports, [24]);
    assert.equal((await portsOf(fixture.switch)).length, 28, "trotz Ablehnung wurden Ports gelöscht");
  });

  test("Ports verringern ohne Verbindung: die überzähligen Ports verschwinden, die SFP-Ports rücken nach", async () => {
    const res = await json("PATCH", `/api/devices/${fixture.panel}`, { port_count: 12 });
    assert.equal(res.status, 200);
    assert.equal(res.body.device.port_count, 12);
    const ports = await portsOf(fixture.panel);
    assert.deepEqual(ports.map((p) => p.port_number), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.equal(ports[0].label, "Büro 1 links", "die Beschriftung eines bleibenden Ports ging verloren");
  });

  test("Ports erhöhen: die neuen Ports sind da, SFP-Ports werden neu durchgezählt", async () => {
    const res = await json("PATCH", `/api/devices/${fixture.switch}`, { port_count: 48, sfp_port_count: 6 });
    assert.equal(res.status, 200);
    assert.equal(res.body.device.port_count, 48);
    const ports = await portsOf(fixture.switch);
    assert.equal(ports.length, 54);
    const rj45 = ports.filter((p) => p.kind === "rj45").map((p) => p.port_number);
    assert.equal(rj45.length, 48);
    assert.equal(rj45[0], 1);
    assert.equal(rj45[47], 48);
    assert.deepEqual(ports.filter((p) => p.kind === "sfp").map((p) => p.port_number), [49, 50, 51, 52, 53, 54]);

    // Die bestehende Verbindung an RJ45-Port 24 hat das überlebt (Verbindungen hängen an der
    // Port-Kennung, nicht an der Nummer).
    const kabel = await json("GET", `/api/customers/${fixture.kunde}/connections`);
    assert.equal(kabel.body.connections.length, 2);
    assert.ok(kabel.body.connections.some((c) => c.port_a_id === fixture.uplinkPortA));
  });

  test("SFP-Ports verringern, während einer belegt ist → 409", async () => {
    const ports = await portsOf(fixture.switch);
    const letzterSfp = ports.filter((p) => p.kind === "sfp").pop();
    const sw2Ports = await portsOf(fixture.switch2);
    const verbunden = await json("POST", "/api/connections", { port_a_id: letzterSfp.id, port_b_id: sw2Ports[1].id });
    assert.equal(verbunden.status, 201);

    const res = await json("PATCH", `/api/devices/${fixture.switch}`, { sfp_port_count: 4 });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body.ports, [letzterSfp.port_number]);

    await json("DELETE", `/api/connections/${verbunden.body.connection.id}`);
    const jetzt = await json("PATCH", `/api/devices/${fixture.switch}`, { sfp_port_count: 4 });
    assert.equal(jetzt.status, 200);
    const nachher = await portsOf(fixture.switch);
    assert.deepEqual(nachher.filter((p) => p.kind === "sfp").map((p) => p.port_number), [49, 50, 51, 52]);
  });

  // --- Patchliste (Spec §5.2) -----------------------------------------------------------------------

  test("die Patchliste nennt Kunde, Schrank, Gerät und je Port die Gegenstelle", async () => {
    const { status, body } = await json("GET", `/api/devices/${fixture.switch}/patchlist`);
    assert.equal(status, 200);
    assert.equal(body.device.name, "SW-01");
    assert.equal(body.device.type, "switch");
    assert.equal(body.rack.name, "Serverraum");
    assert.equal(body.customer.name, "Schrank-Kunde");
    assert.equal(body.ports.length, 52);

    const frei = body.ports.find((p) => p.nr === 2);
    assert.equal(frei.peer, null);
    assert.equal(frei.kind, "rj45");

    const belegt = body.ports.find((p) => p.nr === 1);
    assert.equal(belegt.peer.device, "PP-01");
    assert.equal(belegt.peer.rack, "Serverraum");
    assert.equal(belegt.peer.port, 1);
    assert.equal(belegt.peer.label, "Büro 1 links");
    assert.equal(belegt.vlan, 10);
    assert.equal(belegt.speed, "1G");
    assert.equal(belegt.cable_type, "Cat6");

    const uebersSchrankende = body.ports.find((p) => p.nr === 24);
    assert.equal(uebersSchrankende.peer.rack, "Etagenverteiler");
    assert.equal(uebersSchrankende.peer.device, "SW-EV");

    assert.equal((await json("GET", `/api/devices/999999/patchlist`)).status, 404);
  });

  // --- Schrank-Auswahl für die Gegenstelle (Spec §5.3) ----------------------------------------------

  test("racks-ports liefert alle Schränke mit Geräten und Ports, ohne Zugangsdaten", async () => {
    const { status, body } = await json("GET", `/api/customers/${fixture.kunde}/racks-ports`);
    assert.equal(status, 200);
    assert.equal(body.length, 2);
    const serverraum = body.find((r) => r.rack.name === "Serverraum");
    assert.ok(serverraum.rack.location_name, "der Standortname fehlt");
    assert.equal(serverraum.devices.length, 3);
    const sw = serverraum.devices.find((d) => d.name === "SW-01");
    assert.equal(sw.type, "switch");
    assert.equal(sw.position_u, 1);
    assert.equal(sw.ports.length, 52);
    assert.equal(sw.ports.find((p) => p.nr === 1).connected, true);
    assert.equal(sw.ports.find((p) => p.nr === 2).connected, false);
    assert.equal(sw.ports.find((p) => p.nr === 49).kind, "sfp");

    // Ein Gerät ohne Ports bleibt trotzdem in der Auswahl (nur eben mit leerer Portliste).
    const srv = serverraum.devices.find((d) => d.name === "SRV-01");
    assert.deepEqual(srv.ports, []);

    // Nichts aus dieser Antwort darf ein Geheimnis tragen.
    const text = JSON.stringify(body);
    assert.ok(!/passwort|password|benutzer/i.test(text), "die Antwort enthält Felder, die nach Zugangsdaten aussehen");

    const fremd = await json("GET", `/api/customers/${fixture.fremd}/racks-ports`);
    assert.equal(fremd.body.length, 1);
  });

  // --- Schrank verkleinern / Auslastung (Spec §5.4) -------------------------------------------------

  test("einen Schrank unter das unterste Gerät verkleinern → 400", async () => {
    const res = await json("PATCH", `/api/racks/${fixture.rack}`, { name: "Serverraum", height_u: 4 });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /kleiner/);

    const ok = await json("PATCH", `/api/racks/${fixture.rack}`, { name: "Serverraum", height_u: 12 });
    assert.equal(ok.status, 200);
  });

  test("die Schrankliste des Kunden nennt belegte HE (used_u) und Gerätezahl", async () => {
    const racks = await helpers.racksForCustomer(fixture.kunde);
    const serverraum = racks.find((r) => r.name === "Serverraum");
    // SW-01 (1 HE) + PP-01 (1 HE) + SRV-01 (2 HE) = 4 HE von 12.
    assert.equal(serverraum.used_u, 4);
    assert.equal(serverraum.device_count, 3);
    assert.equal(serverraum.height_u, 12);

    const leer = await helpers.racksForCustomer(fixture.fremd);
    assert.equal(leer[0].used_u, 1);
  });

  // --- Inventar-Verknüpfung (Spec §5.5) -------------------------------------------------------------

  test("GET /api/racks/:id liefert je Gerät das verknüpfte Inventargerät — ohne Passwort", async () => {
    const standort = await db.pool.query(`SELECT id FROM locations WHERE customer_id = $1 LIMIT 1`, [fixture.kunde]);
    await db.pool.query(
      `INSERT INTO general_devices (customer_id, name, ip_adresse, mac_adresse, os, passwort, linked_device_id, location_id)
       VALUES ($1, 'srv01.kunde.local', '192.0.2.10', 'aa:bb:cc:dd:ee:ff', 'Windows Server 2022', 'geheim', $2, $3)`,
      [fixture.kunde, String(fixture.server), standort.rows[0].id]
    );

    const { status, body } = await json("GET", `/api/racks/${fixture.rack}`);
    assert.equal(status, 200);
    const srv = body.devices.find((d) => d.id === fixture.server);
    assert.equal(srv.inventory.name, "srv01.kunde.local");
    assert.equal(srv.inventory.ip_adresse, "192.0.2.10");
    assert.equal(srv.inventory.mac_adresse, "aa:bb:cc:dd:ee:ff");
    assert.equal(srv.inventory.os, "Windows Server 2022");
    assert.ok(srv.inventory.location_name);
    assert.ok(!("passwort" in srv.inventory), "das Inventar-Passwort darf nie mitkommen");
    assert.ok(!/geheim/.test(JSON.stringify(body)), "das Inventar-Passwort steht in der Antwort");

    const ohne = body.devices.find((d) => d.id === fixture.switch);
    assert.equal(ohne.inventory, null);

    assert.equal((await json("GET", `/api/racks/999999`)).status, 404);
  });

  // --- Löschen --------------------------------------------------------------------------------------

  test("einen Schrank darf nur ein Administrator löschen", async () => {
    const wegwerf = await json("POST", `/api/customers/${fixture.kunde}/racks`, { name: "Wegwerf", height_u: 2 });
    isAdmin = false;
    const verboten = await json("DELETE", `/api/racks/${wegwerf.body.rack.id}`);
    assert.equal(verboten.status, 403);
    isAdmin = true;
    const ok = await json("DELETE", `/api/racks/${wegwerf.body.rack.id}`);
    assert.equal(ok.status, 204);
    assert.ok(audit.some((a) => a.entityType === "rack" && a.action === "deleted" && a.entityName === "Wegwerf"));
  });

  test("ein gelöschtes Gerät nimmt seine Ports und Verbindungen mit", async () => {
    const weg = await json("DELETE", `/api/devices/${fixture.switch2}`);
    assert.equal(weg.status, 204);
    assert.equal((await portsOf(fixture.switch2)).length, 0);
    const kabel = await json("GET", `/api/customers/${fixture.kunde}/connections`);
    assert.equal(kabel.body.connections.length, 1, "die Verbindung in den zweiten Schrank hängt noch");
  });
}
