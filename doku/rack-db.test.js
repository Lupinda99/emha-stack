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

    // Spec §5.4 will used_u in der Antwort von GET /api/customers/:id. Diese Route steht in
    // server.js, das sich nicht laden lässt — hier steht deshalb ein Stellvertreter, der genau das
    // tut, was server.js an der Stelle tut: die Schrankliste kommt aus racksForCustomer(). Damit er
    // nicht unbemerkt abdriftet, prüft ein eigener Test weiter unten, dass server.js den Helfer
    // tatsächlich benutzt.
    app.get("/api/customers/:id", async (req, res) => {
      const { rows } = await db.pool.query(`SELECT id, name FROM customers WHERE id = $1`, [req.params.id]);
      if (rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
      res.json({ customer: rows[0], racks: await helpers.racksForCustomer(req.params.id), locations: [] });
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

    // Audit 2026-09-23: negative Höhe lief bisher bis ins INSERT durch.
    const negativ = await json("POST", `/api/racks/${fixture.rack}/devices`, {
      name: "SW-neg", type: "switch", position_u: 1, height_u: -3,
    });
    assert.equal(negativ.status, 400);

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

  // Die Beschriftung steht seit Runde 3 auch im Verlauf (Review Runde 3, Befund I3): bis dahin war
  // das die einzige Schreibroute der Schrank-Welt ohne Eintrag — wer eine Beschriftung änderte oder
  // leerte, tat das spurlos. Der Eintrag hängt am Gerät, weil ein Port für sich nirgends auftaucht.
  test("einen Port beschriften — mit Verlaufseintrag am Gerät", async () => {
    const ports = await portsOf(fixture.panel);
    fixture.panelPort1 = ports[0].id;
    const vorher = audit.length;
    const res = await json("PATCH", `/api/ports/${fixture.panelPort1}`, { label: "Büro 1 links" });
    assert.equal(res.status, 200);
    assert.equal(res.body.port.label, "Büro 1 links");

    const eintraege = audit.slice(vorher);
    assert.equal(eintraege.length, 1, "genau ein Eintrag");
    const eintrag = eintraege[0];
    assert.equal(eintrag.customerId, fixture.kunde, "der Kunde wird über Port → Gerät → Schrank aufgelöst");
    assert.equal(eintrag.customerName, "Schrank-Kunde");
    assert.equal(eintrag.entityType, "device");
    assert.equal(eintrag.entityName, "PP-01");
    assert.equal(eintrag.action, "updated");
    assert.equal(eintrag.detail, `Port ${ports[0].port_number} beschriftet · Schrank Serverraum`);
    assert.equal(eintrag.actor, "tester");
    // Die Beschriftung selbst steht NICHT im Verlauf — sie kann alles enthalten, auch einen Namen.
    assert.ok(!JSON.stringify(eintrag).includes("Büro 1 links"));

    // Gleiche Beschriftung noch einmal: keine Änderung, also auch kein zweiter Eintrag.
    const nochmal = audit.length;
    assert.equal((await json("PATCH", `/api/ports/${fixture.panelPort1}`, { label: "Büro 1 links" })).status, 200);
    assert.equal(audit.length, nochmal, "unveränderte Beschriftung schreibt keinen Eintrag");

    const unbekannt = await json("PATCH", `/api/ports/999999`, { label: "x" });
    assert.equal(unbekannt.status, 404);
  });

  test("eine Verbindung im selben Schrank anlegen", async () => {
    const swPorts = await portsOf(fixture.switch);
    const ppPorts = await portsOf(fixture.panel);
    fixture.swPort1 = swPorts[0].id;
    // Audit 2026-09-23: ein nicht numerisches VLAN war NaN und ein 500 aus Postgres.
    const kaputt = await json("POST", "/api/connections", { port_a_id: fixture.swPort1, port_b_id: ppPorts[0].id, vlan: "abc" });
    assert.equal(kaputt.status, 400);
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
    assert.match(res.body.error, /^Anschlüsse lassen sich nicht verringern: An Port 24 hängt noch ein Kabel zu „.+“ \(.+\)\. Kabel erst trennen\.$/);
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

  // Review Runde 3, Befund M6: bis dahin lief die SFP-Umnummerierung (Negativ-Zwischenschritt plus
  // Neuvergabe) bei JEDEM Geräte-PATCH — auch bei einem reinen Umbenennen. `xmin` ist die
  // Zeilenversion in Postgres: sie ändert sich bei jedem UPDATE, auch wenn der Wert derselbe
  // bleibt. Ist sie hinterher unverändert, wurde die Zeile wirklich nicht angefasst.
  test("Ein PATCH ohne Änderung der Portanzahlen fasst keine Port-Zeile an", async () => {
    const spalten = `SELECT id, port_number, xmin::text AS version FROM ports WHERE device_id = $1 ORDER BY id`;
    const vorher = await db.pool.query(spalten, [fixture.switch]);

    const res = await json("PATCH", `/api/devices/${fixture.switch}`, { name: "SW-01", poe: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.device.poe, true);

    const nachher = await db.pool.query(spalten, [fixture.switch]);
    assert.deepEqual(nachher.rows, vorher.rows, "die SFP-Ports wurden ohne Anlass neu geschrieben");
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

  test("GET /api/customers/:id nennt je Schrank belegte HE (used_u) und Gerätezahl", async () => {
    const { status, body } = await json("GET", `/api/customers/${fixture.kunde}`);
    assert.equal(status, 200);
    const serverraum = body.racks.find((r) => r.name === "Serverraum");
    // SW-01 (1 HE) + PP-01 (1 HE) + SRV-01 (2 HE) = 4 HE von 12 — used_u ist die Summe der
    // Gerätehöhen, nicht die Zahl der Geräte.
    assert.equal(serverraum.used_u, 4);
    assert.equal(serverraum.device_count, 3);
    assert.equal(serverraum.height_u, 12);

    const fremd = await json("GET", `/api/customers/${fixture.fremd}`);
    assert.equal(fremd.body.racks[0].used_u, 1);
  });

  test("routes/customers.js (früher server.js) holt die Schrankliste über racksForCustomer, nicht über eine eigene Abfrage", () => {
    // Der Stellvertreter in before() ist nur so viel wert, wie server.js wirklich denselben Weg
    // geht. Absichtlich lose geprüft (nur: der Helfer wird benutzt), damit ein Umbau an server.js
    // durch eine andere Aufgabe diesen Test nicht grundlos rot macht.
    const src = require("fs").readFileSync(require("path").join(__dirname, "routes", "customers.js"), "utf8");
    assert.match(src, /racksForCustomer\(/, "routes/customers.js baut die Schrankliste wieder selbst — used_u fehlt dann dort");
  });

  // --- Inventar-Verknüpfung (Spec §5.5) -------------------------------------------------------------

  test("GET /api/racks/:id liefert je Gerät das verknüpfte Inventargerät — ohne Passwort", async () => {
    const standort = await db.pool.query(`SELECT id FROM locations WHERE customer_id = $1 LIMIT 1`, [fixture.kunde]);
    const { rows } = await db.pool.query(
      `INSERT INTO general_devices (customer_id, name, ip_adresse, mac_adresse, os, passwort, linked_device_id, location_id)
       VALUES ($1, 'srv01.kunde.local', '192.0.2.10', 'aa:bb:cc:dd:ee:ff', 'Windows Server 2022', 'geheim', $2, $3) RETURNING id`,
      [fixture.kunde, String(fixture.server), standort.rows[0].id]
    );
    fixture.inventarA = rows[0].id;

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

  test("PATCH /api/devices/:id/inventory verknüpft, hängt um und löst wieder — und fasst nur diese eine Spalte an", async () => {
    const standort = await db.pool.query(`SELECT id FROM locations WHERE customer_id = $1 LIMIT 1`, [fixture.kunde]);
    const zweites = await db.pool.query(
      `INSERT INTO general_devices (customer_id, name, ip_adresse, mac_adresse, os, passwort, bemerkungen, location_id)
       VALUES ($1, 'sw01.kunde.local', '192.0.2.11', '11:22:33:44:55:66', 'UniFi 8.0', 'auch geheim', 'Etagenverteiler', $2) RETURNING id`,
      [fixture.kunde, standort.rows[0].id]
    );
    fixture.inventarB = zweites.rows[0].id;

    // Verknüpfen: das Schrank-Gerät kennt jetzt sein Inventargerät.
    const verknuepft = await json("PATCH", `/api/devices/${fixture.switch}/inventory`, { general_device_id: fixture.inventarB });
    assert.equal(verknuepft.status, 200);
    assert.deepEqual(Object.keys(verknuepft.body.inventory).sort(), ["id", "ip_adresse", "location_name", "mac_adresse", "name", "os"]);
    assert.equal(verknuepft.body.inventory.name, "sw01.kunde.local");
    assert.ok(!/auch geheim/.test(JSON.stringify(verknuepft.body)), "das Inventar-Passwort steht in der Antwort");
    const eintrag = audit.filter((a) => a.entityType === "device" && a.action === "updated").pop();
    assert.match(eintrag.detail, /Inventargerät verknüpft: sw01\.kunde\.local/);

    // Keine andere Spalte darf sich bewegt haben — insbesondere nicht das Passwort (die generische
    // Route PATCH /api/general-devices/:id ist ein Voll-Ersatz und würde genau das leeren).
    const nachher = await db.pool.query(`SELECT * FROM general_devices WHERE id = $1`, [fixture.inventarB]);
    assert.equal(nachher.rows[0].passwort, "auch geheim");
    assert.equal(nachher.rows[0].ip_adresse, "192.0.2.11");
    assert.equal(nachher.rows[0].bemerkungen, "Etagenverteiler");
    assert.equal(nachher.rows[0].os, "UniFi 8.0");

    // Umhängen: das vorher verknüpfte Inventargerät ist danach frei, nicht doppelt verknüpft.
    const umgehaengt = await json("PATCH", `/api/devices/${fixture.server}/inventory`, { general_device_id: fixture.inventarB });
    assert.equal(umgehaengt.status, 200);
    const alt = await db.pool.query(`SELECT linked_device_id FROM general_devices WHERE id = $1`, [fixture.inventarA]);
    assert.equal(alt.rows[0].linked_device_id, "", "die alte Verknüpfung auf dasselbe Gerät wurde nicht gelöst");
    const rack = await json("GET", `/api/racks/${fixture.rack}`);
    const mitInventar = rack.body.devices.filter((d) => d.inventory);
    assert.equal(mitInventar.length, 1);
    assert.equal(mitInventar[0].id, fixture.server);

    // Lösen: null trennt, ohne irgendetwas anderes anzufassen.
    const geloest = await json("PATCH", `/api/devices/${fixture.server}/inventory`, { general_device_id: null });
    assert.equal(geloest.status, 200);
    assert.equal(geloest.body.inventory, null);
    const leer = await db.pool.query(`SELECT linked_device_id, passwort FROM general_devices WHERE id = $1`, [fixture.inventarB]);
    assert.equal(leer.rows[0].linked_device_id, "");
    assert.equal(leer.rows[0].passwort, "auch geheim");
    assert.match(audit.filter((a) => a.entityType === "device" && a.action === "updated").pop().detail, /Inventar-Verknüpfung entfernt/);
  });

  test("ein Inventargerät eines anderen Kunden und unbekannte Kennungen werden abgelehnt", async () => {
    const fremdesInventar = await db.pool.query(
      `INSERT INTO general_devices (customer_id, name) VALUES ($1, 'fremd.local') RETURNING id`, [fixture.fremd]);
    const fremd = await json("PATCH", `/api/devices/${fixture.switch}/inventory`, { general_device_id: fremdesInventar.rows[0].id });
    assert.equal(fremd.status, 404);
    const unverknuepft = await db.pool.query(`SELECT linked_device_id FROM general_devices WHERE id = $1`, [fremdesInventar.rows[0].id]);
    assert.equal(unverknuepft.rows[0].linked_device_id, "", "trotz Ablehnung wurde verknüpft");

    assert.equal((await json("PATCH", `/api/devices/999999/inventory`, { general_device_id: fixture.inventarB })).status, 404);
    assert.equal((await json("PATCH", `/api/devices/${fixture.switch}/inventory`, { general_device_id: 999999 })).status, 404);
    assert.equal((await json("PATCH", `/api/devices/${fixture.switch}/inventory`, { general_device_id: "keine Zahl" })).status, 400);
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
