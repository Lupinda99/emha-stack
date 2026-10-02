// Fernsteuerungs-Abgleich ohne Endlosschleife (Paket H1 „Härtung klein“, Punkt 5) gegen eine
// Wegwerf-Datenbank. MeshCentral ist eine Attrappe mit Knotenliste (`nodes`): ein Paar, dessen Knoten
// MeshCentral nicht kennt, wird nicht mehr alle fünf Minuten versucht (das kostete je Paar 8 s
// Zeitüberschreitung), sondern vorgemerkt und erst nach 24 h erneut; nach 7 Tagen ohne Knoten wird ein
// reines Entziehen abgeschlossen. Fehler tragen Gerät und Grund. Läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb, applyMigration } = require("./test-db");

if (!enabled) {
  test("mesh-sync-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const meshUsers = require("./lib/mesh-users");
  const { meshNodeId } = require("./lib/mesh-control");
  let db;
  let customer;
  const q = (sql, params) => db.pool.query(sql, params);

  // Attrappe: `known` = Knoten, die MeshCentral kennt; `failRights` = Knoten, auf denen Rechte setzen scheitert.
  function fakeMesh({ known = [], failRights = [], listFails = false } = {}) {
    const ops = [];
    return {
      ops,
      async withSession(fn) {
        return fn({
          async nodeGroups() {
            ops.push(["nodes"]);
            if (listFails) throw new Error("MeshCentral antwortet nicht auf „nodes“.");
            return new Map(known.map((n) => [meshNodeId(n), "mesh//gruppe"]));
          },
          async setDeviceRights(u, node, rights) {
            ops.push(["rights", u, node, rights]);
            if (failRights.includes(node)) throw new Error("MeshCentral antwortet nicht auf „adddeviceuser“.");
          },
          endDesktop() {},
          async deleteUser() { return "deleted"; },
        });
      },
    };
  }

  async function agent(host, node) {
    return (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, mesh_node_id, mesh_group)
       VALUES ($1, $2, md5($2), 'active', $3, 'consent') RETURNING *`, [customer, host, node])).rows[0];
  }
  // Ein entzogenes, von MeshCentral noch nicht bestätigtes Recht (so bleibt es nach einem Fehler stehen).
  async function pendingRevoke(a, meshUser) {
    return (await q(
      `INSERT INTO rmm_remote_grants (agent_id, mesh_user, node_id, mode, granted_by, expires_at, revoked_at, revoke_reason, mesh_synced)
       VALUES ($1, $2, $3, 'desktop', 'tech@example.test', now() - interval '1 hour', now() - interval '1 hour', 'fehler', false) RETURNING *`,
      [a.id, meshUser, a.mesh_node_id])).rows[0];
  }
  const grant = async (id) => (await q(`SELECT * FROM rmm_remote_grants WHERE id = $1`, [id])).rows[0];
  const audits = [];
  const logAudit = async (client, e) => { audits.push(e); };

  before(async () => {
    db = await freshDb();
    customer = (await q(`INSERT INTO customers (name) VALUES ('Kunde Abgleich') RETURNING id`)).rows[0].id;
  });
  after(async () => { if (db) await db.drop(); });

  test("Migration 068 legt die Spalten an und ist mehrfach ausführbar", async () => {
    await applyMigration(db.pool, "068");
    const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_name = 'rmm_remote_grants' AND column_name LIKE 'mesh_%' ORDER BY 1`)).rows.map((r) => r.column_name);
    assert.deepEqual(cols, ["mesh_error", "mesh_missing_since", "mesh_retry_at", "mesh_synced", "mesh_user"]);
  });

  test("Knoten unbekannt: kein Rechte-Befehl (keine 8-s-Wartezeit), vorgemerkt für morgen, Gerät im Ergebnis", async () => {
    const demo = await agent("DEMO-PC", "node//demo-pc-erfunden");
    const g = await pendingRevoke(demo, "user//t-aaaaaaaaaaaa");
    const mesh = fakeMesh({ known: ["node//anderer"] });
    const r = await meshUsers.cleanup(db.pool, mesh, { directory: null, logAudit });
    assert.deepEqual(mesh.ops.filter((o) => o[0] === "rights"), [], "kein adddeviceuser auf den unbekannten Knoten");
    assert.equal(r.errors.length, 0, "kein Fehler — vorgemerkt");
    assert.deepEqual(r.missing, [`DEMO-PC (Kunde ${customer})`]);
    const row = await grant(g.id);
    assert.equal(row.mesh_synced, false);
    assert.ok(row.mesh_missing_since);
    assert.equal(row.mesh_error, "kein Knoten in MeshCentral");
    const hours = (new Date(row.mesh_retry_at) - Date.now()) / 3600000;
    assert.ok(hours > meshUsers.MISSING_RETRY_HOURS - 0.1 && hours <= meshUsers.MISSING_RETRY_HOURS + 0.1, `${hours} h`);
  });

  test("nächster Lauf (5 Minuten später): das vorgemerkte Paar wird nicht wieder versucht, kein Log-Eintrag", async () => {
    const mesh = fakeMesh({ known: [] });
    const r = await meshUsers.cleanup(db.pool, mesh, { directory: null, logAudit });
    assert.equal(r.retried, 0);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.missing, []);
    assert.deepEqual(mesh.ops, [], "MeshCentral gar nicht erst gefragt");
  });

  test("Frist abgelaufen, Knoten wieder da: abgeglichen, Spalten geleert", async () => {
    await q(`UPDATE rmm_remote_grants SET mesh_retry_at = now() - interval '1 minute' WHERE NOT mesh_synced`);
    const mesh = fakeMesh({ known: ["node//demo-pc-erfunden"] });
    const r = await meshUsers.cleanup(db.pool, mesh, { directory: null, logAudit });
    assert.equal(r.retried, 1);
    assert.equal(mesh.ops.filter((o) => o[0] === "rights").length, 1);
    const row = (await q(`SELECT * FROM rmm_remote_grants WHERE node_id = 'node//demo-pc-erfunden'`)).rows[0];
    assert.equal(row.mesh_synced, true);
    assert.equal(row.mesh_missing_since, null);
    assert.equal(row.mesh_retry_at, null);
    assert.equal(row.mesh_error, "");
  });

  test("nach 7 Tagen ohne Knoten und ohne gültiges Recht: als entzogen abgeschlossen, mit Verlaufseintrag", async () => {
    const gone = await agent("ALT-PC", "node//nach-neuinstallation-weg");
    const g = await pendingRevoke(gone, "user//t-bbbbbbbbbbbb");
    await q(`UPDATE rmm_remote_grants SET mesh_missing_since = now() - interval '8 days', mesh_retry_at = now() - interval '1 minute' WHERE id = $1`, [g.id]);
    audits.length = 0;
    const r = await meshUsers.cleanup(db.pool, fakeMesh({ known: ["node//ein-anderer-knoten"] }), { directory: null, logAudit });
    assert.deepEqual(r.closed, [`ALT-PC (Kunde ${customer})`]);
    const row = await grant(g.id);
    assert.equal(row.mesh_synced, true);
    assert.match(row.mesh_error, /seit 7 Tagen — als entzogen abgeschlossen/);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, "mesh-grant-closed");
    assert.match(audits[0].detail, /MeshCentral kennt den Knoten seit 7 Tagen nicht/);
  });

  test("ein noch gültiges Recht auf dem Knoten verhindert das Abschließen — es bleibt vorgemerkt", async () => {
    const live = await agent("LIVE-PC", "node//lebt-noch-nicht");
    const old = await pendingRevoke(live, "user//t-cccccccccccc");
    await q(`UPDATE rmm_remote_grants SET mesh_missing_since = now() - interval '8 days', mesh_retry_at = now() - interval '1 minute' WHERE id = $1`, [old.id]);
    await q(`INSERT INTO rmm_remote_grants (agent_id, mesh_user, node_id, mode, granted_by, expires_at, mesh_synced)
             VALUES ($1, 'user//t-cccccccccccc', $2, 'terminal', 'tech@example.test', now() + interval '1 hour', false)`, [live.id, live.mesh_node_id]);
    const r = await meshUsers.cleanup(db.pool, fakeMesh({ known: ["node//ein-anderer-knoten"] }), { directory: null, logAudit });
    assert.deepEqual(r.closed, []);
    assert.deepEqual(r.missing, [`LIVE-PC (Kunde ${customer})`]);
    assert.equal((await grant(old.id)).mesh_synced, false);
  });

  test("vorübergehender Fehler (Knoten bekannt, MeshCentral schweigt): Gerät und Grund im Fehler, nicht vorgemerkt", async () => {
    const pc = await agent("BUERO-PC", "node//bekannt-aber-stumm");
    const g = await pendingRevoke(pc, "user//t-dddddddddddd");
    const r = await meshUsers.cleanup(db.pool, fakeMesh({ known: ["node//bekannt-aber-stumm"], failRights: ["node//bekannt-aber-stumm"] }), { directory: null, logAudit });
    assert.ok(r.errors.some((e) => e === `BUERO-PC (Kunde ${customer}): MeshCentral antwortet nicht auf „adddeviceuser“.`), r.errors.join(" | "));
    const row = await grant(g.id);
    assert.equal(row.mesh_retry_at, null, "nächster Lauf versucht es wieder");
    assert.match(row.mesh_error, /adddeviceuser/);
    assert.ok(!r.errors.join(" ").match(/[0-9a-f]{40,}/), "keine Schlüssel im Fehlertext");
  });

  test("Knotenliste nicht abrufbar: wie bisher jedes Paar direkt versuchen (Entziehen hängt nie an der Liste)", async () => {
    await q(`UPDATE rmm_remote_grants SET mesh_synced = true WHERE NOT mesh_synced`);
    const pc = await agent("LISTE-PC", "node//liste-weg");
    await pendingRevoke(pc, "user//t-eeeeeeeeeeee");
    const mesh = fakeMesh({ listFails: true });
    const r = await meshUsers.cleanup(db.pool, mesh, { directory: null, logAudit });
    assert.equal(mesh.ops.filter((o) => o[0] === "rights").length, 1, "direkt versucht");
    assert.deepEqual(r.missing, []);
    assert.equal((await q(`SELECT mesh_synced FROM rmm_remote_grants WHERE node_id = 'node//liste-weg'`)).rows[0].mesh_synced, true);
  });

  // Nachbesserung Welle G (Review-Rest): eine LEERE Knotenliste ist ein Verdacht, kein Befund. Vorher galten dann alle offenen
  // Paare als „ohne Knoten“: jeder Entzug wurde 24 Stunden vertagt, die Aufmerksamkeit füllte sich mit „nicht abgleichbar“.
  test("Knotenliste leer: kein Vormerken, kein „nicht abgleichbar“ — jedes Paar wird direkt versucht, der Verdacht steht im Fehler", async () => {
    await q(`UPDATE rmm_remote_grants SET mesh_synced = true WHERE NOT mesh_synced`);
    const a = await agent("LEER-PC-A", "node//leer-a");
    const b = await agent("LEER-PC-B", "node//leer-b");
    const ga = await pendingRevoke(a, "user//t-ffffffffffff");
    const gb = await pendingRevoke(b, "user//t-gggggggggggg");
    const mesh = fakeMesh({ known: [] }); // MeshCentral antwortet, aber ohne einen einzigen Knoten
    const r = await meshUsers.cleanup(db.pool, mesh, { directory: null, logAudit });
    assert.equal(mesh.ops.filter((o) => o[0] === "rights").length, 2, "beide Paare direkt versucht");
    assert.deepEqual(r.missing, [], "nicht als „ohne Knoten“ vorgemerkt");
    assert.deepEqual(r.closed, []);
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0], /Knotenliste: MeshCentral meldete keinen einzigen Knoten \(leere Liste\)/);
    for (const g of [ga, gb]) {
      const row = await grant(g.id);
      assert.equal(row.mesh_synced, true, "der Entzug ging durch, ohne 24 h Verzögerung");
      assert.equal(row.mesh_missing_since, null);
      assert.equal(row.mesh_retry_at, null);
    }
  });

  test("Knotenliste leer UND ein Gerät antwortet nicht: der Gerätefehler steht zusätzlich im Ergebnis, nichts wird vorgemerkt", async () => {
    await q(`UPDATE rmm_remote_grants SET mesh_synced = true WHERE NOT mesh_synced`);
    const pc = await agent("LEER-PC-C", "node//leer-c");
    const g = await pendingRevoke(pc, "user//t-hhhhhhhhhhhh");
    const r = await meshUsers.cleanup(db.pool, fakeMesh({ known: [], failRights: ["node//leer-c"] }), { directory: null, logAudit });
    assert.equal(r.errors.length, 2);
    assert.ok(r.errors.some((e) => /leere Liste/.test(e)));
    assert.ok(r.errors.some((e) => e.startsWith(`LEER-PC-C (Kunde ${customer})`)));
    assert.deepEqual(r.missing, []);
    const row = await grant(g.id);
    assert.equal(row.mesh_synced, false);
    assert.equal(row.mesh_missing_since, null, "kein „seit“ erfunden");
  });
}
