// Abgleich Schrankgeräte ↔ Modellbibliothek gegen eine Wegwerf-Datenbank (scripts/racks-resync.js run()):
// Probelauf schreibt nichts; Anwenden legt fehlende Anschlüsse an, zieht Tabellenvorgaben nach, entfernt nur freie
// Anschlüsse, lässt verkabelte und solche mit Dose stehen, ordnet eindeutige Geräte/Vorlagen zu, schlägt
// Herstellermodelle nur vor, schreibt den Verlauf; zweiter Lauf = 0 Änderungen. Läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Abgleich Modellbibliothek (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { run } = require("./scripts/racks-resync");
  const { logAudit } = require("./lib/audit-log");
  const R = require("./lib/rack-resync");
  const LIB = require("./public/racks-library");

  let db;
  const f = {};
  // Grundstand wie die echte Datei, nur generic-patch-12 hatte „früher“ 14 Ports (Bibliothek hat verringert).
  const baseline = R.baselineFromLibrary(LIB, "Test");
  baseline.models["generic-patch-12"] = { ...baseline.models["generic-patch-12"], port_count: 14 };

  const q = (sql, args) => db.pool.query(sql, args);
  async function addDevice(o) {
    const d = {
      type: "switch", position_u: 1, height_u: 1, port_count: 0, sfp_port_count: 0, power_port_count: 0, mount_side: "front",
      depth_mm: null, power_w: null, library_model: null, poe: false, ...o,
    };
    const { rows } = await q(
      `INSERT INTO devices (rack_id, name, type, position_u, height_u, port_count, sfp_port_count, poe, mount_side, depth_mm, power_w,
                            power_port_count, library_model)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [f.rack, d.name, d.type, d.position_u, d.height_u, d.port_count, d.sfp_port_count, d.poe, d.mount_side, d.depth_mm, d.power_w,
        d.power_port_count, d.library_model]
    );
    const id = rows[0].id;
    // Ports wie createPorts: RJ45 ab 1, SFP dahinter, Strom dahinter.
    let n = 0;
    for (const [kind, c] of [["rj45", d.port_count], ["sfp", d.sfp_port_count], ["power", d.power_port_count]]) {
      for (let i = 0; i < c; i++) await q(`INSERT INTO ports (device_id, port_number, kind) VALUES ($1, $2, $3)`, [id, ++n, kind]);
    }
    return id;
  }
  const portId = async (dev, n) => (await q(`SELECT id FROM ports WHERE device_id = $1 AND port_number = $2`, [dev, n])).rows[0].id;
  const ports = async (dev) => (await q(`SELECT id, port_number, kind, label FROM ports WHERE device_id = $1 ORDER BY port_number`, [dev])).rows;
  const device = async (id) => (await q(`SELECT * FROM devices WHERE id = $1`, [id])).rows[0];
  const snapshot = async () => JSON.stringify([
    (await q(`SELECT * FROM ports ORDER BY id`)).rows,
    (await q(`SELECT id, port_count, sfp_port_count, power_port_count, depth_mm, power_w, library_model, height_u FROM devices ORDER BY id`)).rows,
    (await q(`SELECT * FROM device_templates ORDER BY id`)).rows,
  ]);

  before(async () => {
    db = await freshDb();
    f.kunde = (await q(`INSERT INTO customers (name) VALUES ('Abgleich-Kunde') RETURNING id`)).rows[0].id;
    f.loc = (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Zentrale') RETURNING id`, [f.kunde])).rows[0].id;
    f.rack = (await q(`INSERT INTO racks (customer_id, name, height_u, depth_mm, location_id) VALUES ($1, 'Verteiler', 24, 800, $2) RETURNING id`, [f.kunde, f.loc])).rows[0].id;

    // Switch mit Modell, angelegt vor den Stromanschlüssen/Tiefen (Tabellenvorgaben 0/leer).
    f.sw = await addDevice({ name: "Switch EG", position_u: 1, port_count: 24, sfp_port_count: 2, library_model: "generic-switch-24-2sfp" });
    // Patchfeld ohne Modell: eindeutig generic-patch-24. Port 5 hat eine Dose, Port 3 ein Kabel zum Switch.
    f.pf = await addDevice({ name: "Patchfeld EG", type: "patchpanel", position_u: 2, port_count: 24 });
    // Patchfeld mit altem Modellstand (14 Ports, jetzt 12): Port 13 frei, Port 14 mit Dose.
    f.pf12 = await addDevice({ name: "Patchfeld OG", type: "patchpanel", position_u: 3, port_count: 14, library_model: "generic-patch-12" });
    f.unknown = await addDevice({ name: "Altgerät", type: "other", position_u: 5, library_model: "gibt-es-nicht" });
    f.sp = await addDevice({ name: "Securepoint 100", type: "firewall", position_u: 6, port_count: 6 });
    // Eigene Beschriftung am Switch bleibt.
    await q(`UPDATE ports SET label = 'Drucker' WHERE device_id = $1 AND port_number = 7`, [f.sw]);
    await q(`INSERT INTO connections (port_a_id, port_b_id) VALUES ($1, $2)`, [await portId(f.pf, 3), await portId(f.sw, 3)]);
    for (const [dev, n, label] of [[f.pf, 5, "1.05"], [f.pf12, 14, "2.14"]]) {
      await q(`INSERT INTO patch_outlets (customer_id, port_id, label, room) VALUES ($1, $2, $3, 'Büro')`, [f.kunde, await portId(dev, n), label]);
    }
    f.tpl = (await q(`INSERT INTO device_templates (name, type, height_u, port_count, sfp_port_count, poe) VALUES ('Abgleich-PF-24', 'patchpanel', 1, 24, 0, false) RETURNING id`)).rows[0].id;
  });

  after(async () => {
    await db.drop();
  });

  test("Probelauf schreibt nichts und nennt Vorschlag, Handarbeit und Zuordnung", async () => {
    const before = await snapshot();
    const lines = [];
    const t = await run(db.pool, logAudit, { apply: false }, baseline, (l) => lines.push(l));
    assert.equal(await snapshot(), before);
    const text = lines.join("\n");
    assert.match(text, /Probelauf/);
    assert.match(text, /generic-patch-24 \(eindeutig\)/);
    assert.match(text, /unbekannter Modell-Schlüssel „gibt-es-nicht“/);
    // Review 4 (B1/W2): eine Firewall ohne Modell wird nie automatisch zugeordnet, auch wenn ein generisches Modell passt.
    assert.match(text, /Securepoint 100.*kein Modell; Vorschlag: .*generic-firewall-6.*securepoint/i);
    assert.match(text, /Gerätevorlagen: übersprungen \(dafür --templates\)/);
    assert.ok(t.changes > 0);
  });

  test("--customer engt ein und überspringt die Vorlagen", async () => {
    const lines = [];
    const t = await run(db.pool, logAudit, { customer: f.kunde + 999 }, baseline, (l) => lines.push(l));
    assert.equal(t.devices, 0);
    assert.match(lines.join("\n"), /Gerätevorlagen: übersprungen/);
  });

  test("Anwenden: Anschlüsse, Felder, Schutz von Kabel und Dose, Verlauf", async () => {
    const lines = [];
    const t = await run(db.pool, logAudit, { apply: true, all: true, templates: true }, baseline, (l) => lines.push(l));
    assert.equal(t.errors, 0, lines.join("\n"));

    const sw = await device(f.sw);
    assert.equal(sw.power_port_count, 1);
    assert.equal(sw.depth_mm, 280);
    assert.equal(sw.power_w, 35);
    assert.equal(sw.height_u, 1);
    assert.equal(sw.position_u, 1);
    const swPorts = await ports(f.sw);
    assert.deepEqual(swPorts.map((p) => p.port_number), Array.from({ length: 27 }, (_, i) => i + 1));
    assert.equal(swPorts[26].kind, "power");
    assert.equal(swPorts[6].label, "Drucker", "eigene Beschriftung bleibt");

    const pf = await device(f.pf);
    assert.equal(pf.library_model, "generic-patch-24");
    assert.equal((await ports(f.pf)).length, 24);

    const pf12 = await device(f.pf12);
    assert.equal(pf12.port_count, 13, "Port 14 (Dose) bleibt, Port 13 (frei) ist weg");
    const nrs = (await ports(f.pf12)).map((p) => p.port_number);
    assert.deepEqual(nrs, Array.from({ length: 13 }, (_, i) => i + 1));
    assert.match(lines.join("\n"), /Handarbeit: .*Kabel oder Dose/);

    // Kabel und Dosen unverändert, an denselben Ports.
    assert.equal(Number((await q(`SELECT COUNT(*) FROM connections`)).rows[0].count), 1);
    const outlets = (await q(`SELECT o.label, p.device_id FROM patch_outlets o JOIN ports p ON p.id = o.port_id ORDER BY o.label`)).rows;
    assert.deepEqual(outlets.map((o) => [o.label, o.device_id]), [["1.05", f.pf], ["2.14", f.pf12]]);

    assert.equal((await device(f.unknown)).library_model, "gibt-es-nicht");
    assert.equal((await device(f.sp)).library_model, null, "Herstellermodelle nie raten");

    const tpl = (await q(`SELECT * FROM device_templates WHERE id = $1`, [f.tpl])).rows[0];
    assert.equal(tpl.library_model, "generic-patch-24");

    const audit = (await q(`SELECT entity_type, entity_name, actor, customer_id, device_id FROM audit_log WHERE actor = $1 ORDER BY id`, [R.ACTOR])).rows;
    // audit_log.device_id meint Inventargeräte (general_devices) – nie die Schrankgeräte-ID eintragen (Review 4, W1).
    assert.ok(audit.length > 0);
    assert.ok(audit.every((a) => a.device_id === null), JSON.stringify(audit));
    assert.ok(audit.some((a) => a.entity_type === "device" && a.entity_name === "Switch EG" && a.customer_id === f.kunde));
    assert.ok(audit.some((a) => a.entity_type === "device_template" && a.entity_name === "Abgleich-PF-24"));
  });

  test("ausdrückliche Zuordnung (--assign) mit Typprüfung, danach zweiter Lauf = 0 Änderungen", async () => {
    let lines = [];
    let t = await run(db.pool, logAudit, { apply: true, all: true, assign: new Map([[f.sp, "generic-switch-8"]]) }, baseline, (l) => lines.push(l));
    assert.match(lines.join("\n"), /anderer Gerätetyp/);
    assert.equal((await device(f.sp)).library_model, null);

    lines = [];
    t = await run(db.pool, logAudit, { apply: true, all: true, assign: new Map([[f.sp, "generic-firewall-6"]]) }, baseline, (l) => lines.push(l));
    assert.equal(t.errors, 0, lines.join("\n"));
    const sp = await device(f.sp);
    assert.equal(sp.library_model, "generic-firewall-6");
    assert.equal(sp.power_port_count, 1);

    // Generisches Modell durch das Herstellermodell ersetzen (Review 4, W2): Ports 5/6 frei → weg, Strom 2, Sonderanschlüsse.
    lines = [];
    t = await run(db.pool, logAudit, { apply: true, customer: f.kunde, assign: new Map([[f.sp, "securepoint-rc100-g5-rev2"]]) }, baseline, (l) => lines.push(l));
    assert.equal(t.errors, 0, lines.join("\n"));
    const rc = await device(f.sp);
    assert.equal(rc.library_model, "securepoint-rc100-g5-rev2");
    assert.equal(rc.port_count, 4);
    assert.equal(rc.power_port_count, 2);
    assert.equal(rc.height_u, 1);
    const rcPorts = await ports(f.sp);
    assert.equal(rcPorts.filter((p) => p.port_number >= R.EXTRA_BASE).length, 3);
    assert.deepEqual(rcPorts.filter((p) => p.port_number < R.EXTRA_BASE).map((p) => p.kind), ["rj45", "rj45", "rj45", "rj45", "power", "power"]);
    // Ein Herstellermodell lässt sich per Skript nicht mehr wechseln (nur in der App).
    lines = [];
    await run(db.pool, logAudit, { apply: true, customer: f.kunde, assign: new Map([[f.sp, "securepoint-rc100-g5-rev1"]]) }, baseline, (l) => lines.push(l));
    assert.match(lines.join("\n"), /hat schon das Herstellermodell/);

    lines = [];
    t = await run(db.pool, logAudit, { apply: true, all: true, templates: true }, baseline, (l) => lines.push(l));
    assert.equal(t.changes, 0, lines.join("\n"));
    assert.match(lines.join("\n"), /0 Änderungen/);
  });
}
