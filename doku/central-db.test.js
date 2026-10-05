// central-db.test.js — DB-Tests für die Kundenstamm-Anbindung (Auftrag 2026-09-21) gegen eine
// Wegwerf-Datenbank (Muster: assets-db.test.js). Prüft, was central-customers.test.js mit einem
// gemockten Pool nicht prüfen kann: dass Migration 016 wirklich angewendet ist und central-
// customers.js' Abfragen gegen ein echtes Postgres-Schema laufen.
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen, damit
// `node --test` auch im nackten node:20-alpine ohne Datenbank durchläuft.
//
// WICHTIG für die CI: scripts/ci.sh mountet für den TEST_DB-Lauf bisher nur einzelne Testdateien.
// Diese Datei braucht dort eine eigene Zeile (siehe Abgabe-Hinweis) — ohne sie läuft sie nie.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Kundenstamm-Anbindung (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { buildSummary, buildDevices } = require("./central-customers");

  let db;
  before(async () => {
    db = await freshDb();
  });
  after(async () => {
    await db.drop();
  });

  test("Migration 016: customers hat die fünf Sync-Spalten, mit den richtigen Vorgaben", async () => {
    const { rows } = await db.pool.query(
      `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns WHERE table_name = 'customers' AND table_schema = 'public'`
    );
    const byName = new Map(rows.map((r) => [r.column_name, r]));
    assert.ok(byName.has("central_id"));
    assert.ok(byName.has("number"));
    assert.ok(byName.has("central_version"));
    const active = byName.get("active");
    assert.ok(active, "customers.active fehlt");
    assert.equal(active.is_nullable, "NO");
    assert.match(active.column_default || "", /true/i);

    // UNIQUE auf central_id — zwei Zeilen mit derselben central_id dürfen nicht nebeneinander
    // bestehen (der Adapter verlässt sich darauf, siehe lib/customers-sync.js' adopt()).
    const cust1 = await db.pool.query(`INSERT INTO customers (name, central_id) VALUES ('A', 'dupe-test') RETURNING id`);
    await assert.rejects(() => db.pool.query(`INSERT INTO customers (name, central_id) VALUES ('B', 'dupe-test')`));
    await db.pool.query(`DELETE FROM customers WHERE id = $1`, [cust1.rows[0].id]);
  });

  test("Migration 016: access_credentials hat rotation_interval_days und last_rotated_at", async () => {
    const { rows } = await db.pool.query(
      `SELECT column_name, data_type FROM information_schema.columns
        WHERE table_name = 'access_credentials' AND table_schema = 'public'
          AND column_name IN ('rotation_interval_days', 'last_rotated_at')`
    );
    const byName = new Map(rows.map((r) => [r.column_name, r.data_type]));
    assert.equal(byName.get("rotation_interval_days"), "integer");
    assert.match(byName.get("last_rotated_at") || "", /timestamp/);
  });

  test("buildSummary/buildDevices: gegen echte Zeilen, unbekannte central_id -> null", async () => {
    const cust = await db.pool.query(
      `INSERT INTO customers (name, central_id, number, active) VALUES ('Musterbau GmbH', 'central-summary-1', 'K-1001', true) RETURNING id`
    );
    const customerId = cust.rows[0].id;
    const loc = await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Hauptsitz') RETURNING id`, [customerId]);
    await db.pool.query(
      `INSERT INTO general_devices (customer_id, name, geraetetyp, location_id) VALUES ($1, 'PC-01', 'Client', $2), ($1, 'PC-02', 'Client', $2)`,
      [customerId, loc.rows[0].id]
    );

    const summary = await buildSummary(db.pool, "central-summary-1", { domain: "example.test" });
    assert.ok(summary);
    assert.equal(summary.items.find((i) => i.label === "Geräte").value, 2);
    assert.equal(summary.items.find((i) => i.label === "Standorte").value, 1);
    assert.equal(summary.items.find((i) => i.label === "Dokumente").value, 0);

    assert.equal(await buildSummary(db.pool, "central-unbekannt", { domain: "example.test" }), null);

    const devices = await buildDevices(db.pool, "central-summary-1");
    assert.equal(devices.devices.length, 2);
    assert.ok(!("passwort" in devices.devices[0]));
    assert.equal(await buildDevices(db.pool, "central-unbekannt"), null);
  });

  // Nachbesserung Welle J (Befund 2): „Geräte … davon n mit Problemen“ zählte die Geräte mit offenen RMM-Alarmen mit und zeigte die
  // Zahl auch Konten ohne rmm.view. Jetzt: die freie Kachel zählt nur die abgelaufene Garantie (Dokumentation), die Zahl mit den
  // Alarmen steht in withPerm. Gegen echte Zeilen, damit beide Zählungen im SQL laufen (Datum als TEXT, Alarmstatus).
  test("buildSummary gegen echte Zeilen: Geräte-Kachel – abgelaufene Garantie frei, Geräte mit offenen RMM-Alarmen nur in withPerm", async () => {
    const central = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const cid = (await db.pool.query(`INSERT INTO customers (name, central_id, active) VALUES ('Gerätezahl GmbH', $1, true) RETURNING id`, [central])).rows[0].id;
    const device = async (name, warranty) =>
      (await db.pool.query(`INSERT INTO general_devices (customer_id, name, warranty_until) VALUES ($1, $2, $3) RETURNING id`, [cid, name, warranty])).rows[0].id;
    const alert = (deviceId, status) =>
      db.pool.query(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity, status) VALUES ($1, $2, 'x', 'Platte', 'warning', $3)`, [cid, deviceId, status]);
    const abgelaufen = await device("PC-ABGELAUFEN", "2020-01-31");
    const nurAlarm = await device("PC-ALARM", "2099-12-31");
    const beides = await device("PC-BEIDES", "2020-02-29");
    await device("PC-GUT", "2099-12-31");
    await device("PC-KAPUTTES-DATUM", "bald");
    await alert(nurAlarm, "open");
    await alert(beides, "acknowledged");
    await alert(abgelaufen, "resolved"); // erledigte Alarme zählen nicht

    const tile = (await buildSummary(db.pool, central, { domain: "example.test" })).items.find((i) => i.label === "Geräte");
    assert.equal(tile.value, "5, davon 2 mit abgelaufener Garantie", "frei: nur die Garantie (PC-ABGELAUFEN, PC-BEIDES), kein Alarm");
    assert.equal(tile.severity, "warning");
    assert.deepEqual(tile.withPerm, { perm: "rmm.view", value: "5, davon 3 mit Problemen", severity: "warning" }, "voll: dazu PC-ALARM");
    assert.equal(tile.perm, undefined);

    // Ein Kunde nur mit einem offenen Alarm: frei die nackte Zahl, ohne Warnton.
    const c2 = "8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e";
    const cid2 = (await db.pool.query(`INSERT INTO customers (name, central_id, active) VALUES ('Nur Alarm GmbH', $1, true) RETURNING id`, [c2])).rows[0].id;
    const g2 = (await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'SRV-1') RETURNING id`, [cid2])).rows[0].id;
    await db.pool.query(`INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, title, severity) VALUES ($1, $2, 'SRV-1', 'CPU', 'critical')`, [cid2, g2]);
    const tile2 = (await buildSummary(db.pool, c2, { domain: "example.test" })).items.find((i) => i.label === "Geräte");
    assert.equal(tile2.value, 1);
    assert.equal(tile2.severity, undefined);
    assert.deepEqual(tile2.withPerm, { perm: "rmm.view", value: "1, davon 1 mit Problemen", severity: "warning" });
  });

  // PATCH access-credentials/:id setzt last_rotated_at, wenn ein neues Passwort ankommt
  // (server.js' registerRecordType, Auftrag Punkt 2). server.js selbst lässt sich hier nicht laden
  // (verbindet beim Import zur echten Datenbank, siehe assets-db.test.js) — dieser Test führt
  // deshalb genau das UPDATE-Muster aus, das dort steht (rt.rotationTracking-Zweig in der
  // generischen PATCH-Route): SET passwort = ..., ..., last_rotated_at = now() WHEN a new
  // (non-empty) password is submitted, sonst ohne die last_rotated_at-Klausel. Bei einer Änderung
  // an jenem Zweig muss dieser Test mitgepflegt werden.
  test("PATCH-Muster: last_rotated_at wird nur bei neuem Passwort gesetzt", async () => {
    const cust = await db.pool.query(`INSERT INTO customers (name) VALUES ('Zahnarztpraxis Dr. Beispiel') RETURNING id`);
    const customerId = cust.rows[0].id;
    const row = await db.pool.query(
      `INSERT INTO access_credentials (customer_id, anwendung, passwort, rotation_interval_days)
       VALUES ($1, 'Portal', 'alt', 90) RETURNING id, last_rotated_at`,
      [customerId]
    );
    const id = row.rows[0].id;
    assert.equal(row.rows[0].last_rotated_at, null);

    async function patch({ passwort, rotates }) {
      const sets = ["passwort = $1"];
      if (rotates) sets.push("last_rotated_at = now()");
      await db.pool.query(`UPDATE access_credentials SET ${sets.join(", ")} WHERE id = $2`, [passwort, id]);
    }

    // Leeres Feld (z. B. "doku-no-secrets"-Nutzer lässt das Passwort unverändert) -> keine Rotation.
    await patch({ passwort: "alt", rotates: false });
    let cur = await db.pool.query(`SELECT last_rotated_at FROM access_credentials WHERE id = $1`, [id]);
    assert.equal(cur.rows[0].last_rotated_at, null);

    // Neues Passwort -> last_rotated_at wird gesetzt.
    await patch({ passwort: "neu", rotates: true });
    cur = await db.pool.query(`SELECT last_rotated_at, passwort FROM access_credentials WHERE id = $1`, [id]);
    assert.ok(cur.rows[0].last_rotated_at instanceof Date);
    assert.equal(cur.rows[0].passwort, "neu");
  });

  test("expiringCredentialRows-Muster: fällige Rotation erscheint, ferne nicht", async () => {
    const cust = await db.pool.query(`INSERT INTO customers (name) VALUES ('Kanzlei Muster & Partner') RETURNING id`);
    const customerId = cust.rows[0].id;
    // Vor 100 Tagen rotiert, Intervall 90 Tage -> seit 10 Tagen fällig.
    await db.pool.query(
      `INSERT INTO access_credentials (customer_id, anwendung, passwort, rotation_interval_days, last_rotated_at)
       VALUES ($1, 'Fällig', 'x', 90, now() - interval '100 days')`,
      [customerId]
    );
    // Vor 5 Tagen rotiert, Intervall 365 Tage -> erst in 360 Tagen fällig, liegt also weit hinter
    // dem 90-Tage-Fenster. (Achtung: 90 Tage Intervall wären hier KEIN Gegenbeispiel — 85 Tage
    // Restlaufzeit liegen innerhalb des 90-Tage-Fensters und erscheinen zu Recht.)
    await db.pool.query(
      `INSERT INTO access_credentials (customer_id, anwendung, passwort, rotation_interval_days, last_rotated_at)
       VALUES ($1, 'Frisch', 'x', 365, now() - interval '5 days')`,
      [customerId]
    );
    // Kein Intervall gesetzt -> erscheint nie.
    await db.pool.query(`INSERT INTO access_credentials (customer_id, anwendung, passwort) VALUES ($1, 'Ohne Intervall', 'x')`, [customerId]);

    const { rows } = await db.pool.query(
      `SELECT a.id, a.anwendung,
              to_char(COALESCE(a.last_rotated_at, a.created_at)::date + (a.rotation_interval_days || ' days')::interval, 'YYYY-MM-DD') AS rotate_date
         FROM access_credentials a
        WHERE a.rotation_interval_days IS NOT NULL
          AND (COALESCE(a.last_rotated_at, a.created_at)::date + (a.rotation_interval_days || ' days')::interval)::date
                <= (now() + ('90' || ' days')::interval)::date
          AND a.customer_id = $1
        ORDER BY rotate_date ASC`,
      [customerId]
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].anwendung, "Fällig");
  });

  // Nachbesserung Welle G (Befund 8): „n Geräte nicht abgleichbar (Fernsteuerung)“ nennt die Geräte beim Namen und führt auf die
  // Geräteliste, die nur die betroffenen zeigt. Gegen echte Zeilen, damit auch die Abfrage (array_agg über Namen) läuft.
  test("Attention gegen echte Zeilen: Fernsteuerung nicht abgleichbar mit Gerätenamen und gefiltertem Link; RMM-Befunde tragen rmm.view", async () => {
    const { buildAttention } = require("./central-customers");
    const central = "5f6a7b8c-1d2e-4f30-8a41-526374859607";
    const cid = (await db.pool.query(`INSERT INTO customers (name, central_id) VALUES ('Mesh GmbH', $1) RETURNING id`, [central])).rows[0].id;
    const names = ["PC-ZETA", "PC-ALPHA", "PC-GAMMA", "PC-BETA", "PC-OHNE-RECHT"];
    let seq = 0;
    for (const [i, name] of names.entries()) {
      seq += 1;
      const gd = (await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [cid, name])).rows[0].id;
      const ag = (await db.pool.query(
        `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, mesh_node_id, mesh_group)
         VALUES ($1, $2, $3, $4, 'active', $5, 'consent') RETURNING id`, [cid, gd, `HOST-${i}`, `mesh-attn-${seq}`, `node//${i}`])).rows[0].id;
      // das letzte Gerät ist abgeglichen (mesh_synced) und darf nicht auftauchen
      const synced = i === names.length - 1;
      await db.pool.query(
        `INSERT INTO rmm_remote_grants (agent_id, mesh_user, node_id, mode, granted_by, expires_at, revoked_at, revoke_reason, mesh_synced, mesh_missing_since)
         VALUES ($1, $2, $3, 'desktop', 'tech@example.test', now() - interval '1 hour', now() - interval '1 hour', 'fehler', $4, $5)`,
        [ag, `user//t-${seq}`, `node//${i}`, synced, synced ? null : new Date(Date.now() - 20 * 60000)]);
    }
    // Ein Agent ohne Doku-Gerät: sein Rechnername ersetzt den Gerätenamen.
    const lone = (await db.pool.query(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, mesh_node_id, mesh_group) VALUES ($1, 'NUR-AGENT', 'mesh-attn-lone', 'active', 'node//lone', 'consent') RETURNING id`, [cid])).rows[0].id;
    await db.pool.query(
      `INSERT INTO rmm_remote_grants (agent_id, mesh_user, node_id, mode, granted_by, expires_at, revoked_at, revoke_reason, mesh_synced, mesh_missing_since)
       VALUES ($1, 'user//t-lone', 'node//lone', 'desktop', 'tech@example.test', now() - interval '1 hour', now() - interval '1 hour', 'fehler', false, now())`, [lone]);

    const { items } = await buildAttention(db.pool, { domain: "example.test" });
    const mesh = items.find((i) => i.id === `doku:mesh-unsynced:${cid}`);
    assert.ok(mesh, "Befund fehlt");
    // Welle J (Befund 4): der aktive Agent ohne Geräteeintrag zählt weiter, steht aber nicht in der gefilterten Liste – der Text sagt es.
    assert.equal(mesh.problem, "5 Geräte nicht abgleichbar (Fernsteuerung), davon 1 Agent ohne Geräteeintrag", "vier mit Doku-Gerät plus der Agent ohne Gerät");
    assert.equal(mesh.object.label, "NUR-AGENT (Agent ohne Geräteeintrag), PC-ALPHA, PC-BETA und 2 weitere", "alphabetisch, drei Namen, der Rest als Zahl");
    assert.equal(mesh.action.label, "Betroffene Geräte ansehen");
    assert.match(mesh.impact, /Agent ohne Geräteeintrag steht nicht in der gefilterten Geräteliste/);
    assert.equal(mesh.action.url, `https://doku.example.test/?customer=${central}#/fernsteuerung`);
    assert.equal(mesh.object.url, mesh.action.url);
    assert.equal(mesh.perm, "rmm.view");
    assert.ok(!mesh.object.label.includes("PC-OHNE-RECHT"), "abgeglichenes Recht zählt nicht");
    // Alle RMM-Befunde dieser Datenbank tragen das Recht; keiner ohne RMM-Bezug fehlt zu Unrecht ohne.
    for (const item of items) {
      const open = /^doku:(license|warranty|asset|credentials-rotation):/.test(item.id);
      assert.equal(item.perm === "rmm.view", !open, `${item.id}`);
    }
  });

  // Nachbesserung Welle J (Befund 4): „2 Geräte nicht abgleichbar“ nannte einen entzogenen Agenten ohne Geräteeintrag mit, den die
  // verlinkte Geräteliste (?filter=fernsteuerung) nicht zeigt – Zahl und Liste gingen auseinander. Jetzt: ein ENTZOGENER Agent ohne
  // Geräteeintrag zählt nicht (er steht in keiner Liste, der Aufräumlauf schließt sein Recht nach 7 Tagen ab), ein entzogener MIT
  // Eintrag und ein aktiver Agent ohne Eintrag zählen weiter; letzterer trägt den Zusatz „(Agent ohne Geräteeintrag)“.
  test("Attention gegen echte Zeilen: Fernsteuerung – entzogener Agent ohne Geräteeintrag zählt nicht, aktiver ohne Eintrag ist benannt, Link nie auf eine leere Liste", async () => {
    const { buildAttention } = require("./central-customers");
    let seq = 0;
    async function customer(name) {
      const central = `c0ffee00-0000-4000-8000-0000000000${String(10 + (seq += 1))}`;
      const cid = (await db.pool.query(`INSERT INTO customers (name, central_id) VALUES ($1, $2) RETURNING id`, [name, central])).rows[0].id;
      return { cid, central };
    }
    // Ein Agent mit offenem, nicht abgleichbarem Fernsteuerungs-Recht; deviceName = Doku-Gerät dazu (oder keins), status/retired wie in der Praxis.
    async function agent(cid, { host, deviceName = null, status = "active", retired = false }) {
      const gd = deviceName ? (await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [cid, deviceName])).rows[0].id : null;
      seq += 1;
      const ag = (await db.pool.query(
        `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, retired_at, mesh_node_id, mesh_group)
         VALUES ($1, $2, $3, $4, $5, ${retired ? "now()" : "NULL"}, $6, 'consent') RETURNING id`, [cid, gd, host, `mesh-j-${seq}`, status, `node//j${seq}`])).rows[0].id;
      await db.pool.query(
        `INSERT INTO rmm_remote_grants (agent_id, mesh_user, node_id, mode, granted_by, expires_at, revoked_at, revoke_reason, mesh_synced, mesh_missing_since)
         VALUES ($1, $2, $3, 'desktop', 'tech@example.test', now() - interval '1 hour', now() - interval '1 hour', 'fehler', false, now())`, [ag, `user//j-${seq}`, `node//j${seq}`]);
      return ag;
    }
    const meshOf = async (c) => (await buildAttention(db.pool, { domain: "example.test" })).items.find((i) => i.id === `doku:mesh-unsynced:${c.cid}`);

    // Der Fall aus dem Browser-Check: ein Gerät mit Eintrag plus ein entzogener Agent ohne Eintrag -> nur das Gerät zählt.
    const a = await customer("Entzogen GmbH");
    await agent(a.cid, { host: "SRV-DC01", deviceName: "SRV-DC01" });
    await agent(a.cid, { host: "DESKTOP-V5BNO00", status: "revoked", retired: true });
    const mesh = await meshOf(a);
    assert.equal(mesh.problem, "1 Gerät nicht abgleichbar (Fernsteuerung)");
    assert.equal(mesh.object.label, "SRV-DC01");
    assert.ok(!JSON.stringify(mesh).includes("V5BNO00"), "der entzogene Agent ohne Eintrag taucht nirgends auf");
    assert.equal(mesh.action.url, `https://doku.example.test/?customer=${a.central}#/fernsteuerung`);

    // Nur ein entzogener Agent ohne Eintrag: kein Befund (statt einer Zeile, die auf eine leere Liste führt).
    const b = await customer("Nur Entzogen AG");
    await agent(b.cid, { host: "ALT-PC", status: "revoked", retired: true });
    await agent(b.cid, { host: "ALT-PC-2", status: "revoked" }); // Status allein genügt ebenso
    assert.equal(await meshOf(b), undefined);

    // Review Welle J: ein ABGEMELDETER (deinstallierter, status 'disabled') Agent ohne Eintrag ebenso – die Geräteliste zeigt ihn nicht
    // als „Agent ohne Gerät“ (public/app.js: retired = revoked|disabled), und die Abmeldung entzieht seine Rechte (agent-api.js).
    const b2 = await customer("Abgemeldet GmbH");
    await agent(b2.cid, { host: "DEINSTALLIERT-PC", status: "disabled" });
    assert.equal(await meshOf(b2), undefined, "nur ein abgemeldeter Agent ohne Eintrag: kein Befund");
    await agent(b2.cid, { host: "SRV-AKTIV", deviceName: "SRV-AKTIV" });
    const mixed = await meshOf(b2);
    assert.equal(mixed.problem, "1 Gerät nicht abgleichbar (Fernsteuerung)", "der abgemeldete Agent zählt nicht mit");
    assert.ok(!JSON.stringify(mixed).includes("DEINSTALLIERT"), "und taucht nirgends auf");
    // Ein abgemeldeter Agent MIT Geräteeintrag steht in der gefilterten Liste und zählt.
    const b3 = await customer("Abgemeldet Mit Eintrag KG");
    await agent(b3.cid, { host: "PC-WEG", deviceName: "PC-WEG", status: "disabled" });
    assert.equal((await meshOf(b3)).problem, "1 Gerät nicht abgleichbar (Fernsteuerung)");

    // Ein entzogener Agent MIT Geräteeintrag steht in der Liste und zählt (wie vorher).
    const c = await customer("Entzogen Mit Eintrag KG");
    await agent(c.cid, { host: "PC-ALT", deviceName: "PC-ALT", status: "revoked", retired: true });
    assert.equal((await meshOf(c)).problem, "1 Gerät nicht abgleichbar (Fernsteuerung)");

    // Nur aktive Agenten ohne Eintrag: benannt, und der Link führt auf genau diese Agenten (Filter „Agent ohne Gerät“) statt auf eine
    // leere gefilterte Liste.
    const d = await customer("Nur Agenten OHG");
    await agent(d.cid, { host: "AGENT-ZWEI" });
    await agent(d.cid, { host: "AGENT-EINS" });
    const only = await meshOf(d);
    assert.equal(only.problem, "2 Agenten ohne Geräteeintrag nicht abgleichbar (Fernsteuerung)");
    assert.equal(only.object.label, "AGENT-EINS (Agent ohne Geräteeintrag), AGENT-ZWEI (Agent ohne Geräteeintrag)");
    assert.equal(only.action.url, `https://doku.example.test/?customer=${d.central}#/ohne-geraet`);
    assert.equal(only.action.label, "Agenten ohne Geräteeintrag ansehen");
    assert.equal(only.perm, "rmm.view");

    // Ein einzelner Agent ohne Eintrag: Einzahl.
    const e = await customer("Ein Agent e.K.");
    await agent(e.cid, { host: "EINZEL" });
    assert.equal((await meshOf(e)).problem, "1 Agent ohne Geräteeintrag nicht abgleichbar (Fernsteuerung)");

    // Review Welle J (niedrig): gezählt wird je Zeile der Geräteliste. Zwei Agenten am selben Gerät (der alte entzogen, der neue aktiv –
    // beide mit offenem Recht) sind EIN Gerät (vorher „2 Geräte“); ein gleichnamiger Agent ohne Eintrag ist eine eigene Zeile und trägt
    // als einziger den Zusatz (vorher über den Namen zugeordnet – beide trugen ihn).
    const f = await customer("Doppel GmbH");
    const oldAgent = await agent(f.cid, { host: "PC-DOPPEL", deviceName: "PC-DOPPEL", status: "revoked", retired: true });
    const gdId = (await db.pool.query(`SELECT general_device_id FROM rmm_agents WHERE id = $1`, [oldAgent])).rows[0].general_device_id;
    const newAgent = await agent(f.cid, { host: "PC-DOPPEL-NEU" });
    await db.pool.query(`UPDATE rmm_agents SET general_device_id = $1 WHERE id = $2`, [gdId, newAgent]);
    await agent(f.cid, { host: "PC-DOPPEL" });
    const doppel = await meshOf(f);
    assert.equal(doppel.problem, "2 Geräte nicht abgleichbar (Fernsteuerung), davon 1 Agent ohne Geräteeintrag");
    assert.equal(doppel.object.label, "PC-DOPPEL, PC-DOPPEL (Agent ohne Geräteeintrag)");
    assert.equal(doppel.action.url, `https://doku.example.test/?customer=${f.central}#/fernsteuerung`);
  });
}
