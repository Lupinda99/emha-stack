// MeshCentral-Benutzer je Techniker gegen eine Wegwerf-Datenbank (Paket rmm-p1-offboarding,
// Migration 045): Recht je Knoten und Modus, Vereinigung der Modi, Ablauf, Entziehen, Löschen,
// Aufräumlauf mit Authentik-Stand. MeshCentral ist eine Attrappe, die jeden Befehl mitschreibt.
// Läuft nur mit TEST_DB=1 (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("mesh-users-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const meshUsers = require("./lib/mesh-users");
  const { rightsFor, MESHRIGHT } = require("./lib/mesh-control");
  let db;
  let agentA;
  let agentB;

  function fakeMesh({ fail = false } = {}) {
    const ops = [];
    return {
      ops,
      async withSession(fn) {
        if (fail) throw new Error("MeshCentral ist nicht erreichbar.");
        return fn({
          async ensureUser(u, name) { ops.push(["ensureUser", u, name]); return "created"; },
          async setDeviceRights(u, node, rights) { ops.push(["rights", u, node, rights]); },
          endDesktop(u, node) { ops.push(["endDesktop", u, node]); },
          async deleteUser(u) { ops.push(["deleteUser", u]); return "deleted"; },
        });
      },
    };
  }

  const ALICE = { uid: "aaaaaaaaaaaa1111", username: "alice", email: "alice@example.test", name: "Alice A." };
  const BOB = { uid: "bbbbbbbbbbbb2222", username: "bob", email: "bob@example.test", name: "Bob B." };

  async function session(agent, who, mode) {
    return (await db.pool.query(
      `INSERT INTO rmm_remote_sessions (agent_id, customer_id, opened_by, mode, mesh_user) VALUES ($1, $2, $3, $4, '') RETURNING id`,
      [agent.id, agent.customer_id, who.email, mode])).rows[0].id;
  }

  before(async () => {
    db = await freshDb();
    const c = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Kunde A') RETURNING id`)).rows[0].id;
    const mk = async (host, node) => (await db.pool.query(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, mesh_node_id, mesh_group)
       VALUES ($1, $2, md5($2), 'active', $3, 'consent') RETURNING *`, [c, host, node])).rows[0];
    agentA = await mk("PC-A", "node//aaaa");
    agentB = await mk("PC-B", "node//bbbb");
  });
  after(async () => { if (db) await db.drop(); });

  test("Sitzungsstart: Konto anlegen, Recht nur auf diesen Knoten und Modus, Ablaufzeit", async () => {
    const mesh = fakeMesh();
    const sid = await session(agentA, ALICE, "desktop");
    const g = await meshUsers.openGrant(db.pool, mesh, { identity: ALICE, agent: agentA, mode: "desktop", sessionId: sid, actor: ALICE.email });
    assert.equal(g.meshUser, "user//t-aaaaaaaaaaaa");
    assert.deepEqual(mesh.ops[0], ["ensureUser", "user//t-aaaaaaaaaaaa", "Alice A."]);
    assert.deepEqual(mesh.ops[1], ["rights", "user//t-aaaaaaaaaaaa", "node//aaaa", rightsFor(["desktop"])]);
    const minutes = (new Date(g.expiresAt) - Date.now()) / 60000;
    assert.ok(minutes > meshUsers.GRANT_MINUTES - 2 && minutes <= meshUsers.GRANT_MINUTES + 1);
    const u = (await db.pool.query(`SELECT * FROM rmm_mesh_users`)).rows;
    assert.equal(u.length, 1);
    assert.equal(u[0].authentik_uid, ALICE.uid);
    assert.equal(u[0].email, ALICE.email);
  });

  test("Zweiter Modus auf demselben Knoten: Vereinigung, anderer Knoten eigenes Recht", async () => {
    const mesh = fakeMesh();
    await meshUsers.openGrant(db.pool, mesh, { identity: ALICE, agent: agentA, mode: "terminal", sessionId: await session(agentA, ALICE, "terminal") });
    const r = mesh.ops.find((o) => o[0] === "rights")[3];
    assert.ok(!(r & MESHRIGHT.NODESKTOP) && !(r & MESHRIGHT.NOTERMINAL) && r & MESHRIGHT.NOFILES);
    await meshUsers.openGrant(db.pool, mesh, { identity: ALICE, agent: agentB, mode: "files", sessionId: await session(agentB, ALICE, "files") });
    assert.deepEqual(mesh.ops.at(-1), ["rights", "user//t-aaaaaaaaaaaa", "node//bbbb", rightsFor(["files"])]);
  });

  test("MeshCentral scheitert: Recht sofort wieder entzogen (Grund fehler), Fehler geht weiter", async () => {
    const before = (await db.pool.query(`SELECT count(*)::int AS n FROM rmm_remote_grants WHERE revoked_at IS NULL`)).rows[0].n;
    await assert.rejects(
      meshUsers.openGrant(db.pool, fakeMesh({ fail: true }), { identity: BOB, agent: agentA, mode: "desktop", sessionId: await session(agentA, BOB, "desktop") }),
      /nicht erreichbar/);
    const after = (await db.pool.query(`SELECT count(*)::int AS n FROM rmm_remote_grants WHERE revoked_at IS NULL`)).rows[0].n;
    assert.equal(after, before);
    const failed = (await db.pool.query(`SELECT revoke_reason FROM rmm_remote_grants WHERE mesh_user = 'user//t-bbbbbbbbbbbb'`)).rows;
    assert.deepEqual(failed.map((r) => r.revoke_reason), ["fehler"]);
  });

  test("Ohne Authentik-UID oder ohne Mesh-Knoten kein Recht", async () => {
    await assert.rejects(meshUsers.openGrant(db.pool, fakeMesh(), { identity: { uid: "" }, agent: agentA, mode: "desktop" }), (e) => e.status === 403);
    await assert.rejects(meshUsers.openGrant(db.pool, fakeMesh(), { identity: BOB, agent: { ...agentA, mesh_node_id: "" }, mode: "desktop" }), (e) => e.status === 409);
  });

  test("Ablauf: abgelaufene Rechte zurücknehmen, verbleibende Modi bleiben, Sitzung schließt", async () => {
    const mesh = fakeMesh();
    // Desktop-Recht auf A künstlich ablaufen lassen; Terminal auf A bleibt.
    await db.pool.query(`UPDATE rmm_remote_grants SET expires_at = now() - interval '1 minute' WHERE node_id = 'node//aaaa' AND mode = 'desktop' AND revoked_at IS NULL`);
    const r = await meshUsers.revokeGrants(db.pool, mesh, { filter: { expired: true }, reason: "abgelaufen", actor: "Aufräumlauf" });
    assert.equal(r.revoked, 1);
    assert.deepEqual(mesh.ops, [["rights", "user//t-aaaaaaaaaaaa", "node//aaaa", rightsFor(["terminal"])]], "kein endDesktop beim bloßen Ablauf");
    const s = (await db.pool.query(`SELECT mode, closed_at FROM rmm_remote_sessions WHERE agent_id = $1 AND opened_by = $2 ORDER BY id`, [agentA.id, ALICE.email])).rows;
    assert.ok(s[0].closed_at, "Desktop-Sitzung geschlossen");
    assert.equal(s[1].closed_at, null, "Terminal-Sitzung läuft");
  });

  test("Offboarding: Konto löschen trennt Desktop, entzieht alles, markiert gelöscht", async () => {
    // Noch einmal Desktop auf B, damit endDesktop greift.
    await meshUsers.openGrant(db.pool, fakeMesh(), { identity: ALICE, agent: agentB, mode: "desktop", sessionId: await session(agentB, ALICE, "desktop") });
    const mesh = fakeMesh();
    const r = await meshUsers.deleteMeshUser(db.pool, mesh, { meshUser: "user//t-aaaaaaaaaaaa", reason: "offboarding", actor: "admin@example.test" });
    assert.equal(r.deleted, true);
    assert.ok(mesh.ops.some((o) => o[0] === "endDesktop" && o[2] === "node//bbbb"));
    assert.ok(mesh.ops.every((o) => o[0] !== "rights" || o[3] === 0), "alle Rechte auf 0");
    assert.deepEqual(mesh.ops.at(-1), ["deleteUser", "user//t-aaaaaaaaaaaa"]);
    const open = (await db.pool.query(`SELECT count(*)::int AS n FROM rmm_remote_grants WHERE mesh_user = 'user//t-aaaaaaaaaaaa' AND revoked_at IS NULL`)).rows[0].n;
    assert.equal(open, 0);
    const u = (await db.pool.query(`SELECT deleted_at, deleted_reason FROM rmm_mesh_users WHERE mesh_user = 'user//t-aaaaaaaaaaaa'`)).rows[0];
    assert.ok(u.deleted_at);
    assert.equal(u.deleted_reason, "offboarding");
    const openSessions = (await db.pool.query(`SELECT count(*)::int AS n FROM rmm_remote_sessions WHERE opened_by = $1 AND closed_at IS NULL`, [ALICE.email])).rows[0].n;
    assert.equal(openSessions, 0);
    const found = await meshUsers.usersFor(db.pool, { email: "ALICE@example.test" });
    assert.equal(found.length, 1);
  });

  test("Aufräumlauf: deaktivierte/gelöschte Authentik-Nutzer und lange unbenutzte Konten weg", async () => {
    await meshUsers.openGrant(db.pool, fakeMesh(), { identity: BOB, agent: agentA, mode: "desktop", sessionId: await session(agentA, BOB, "desktop") });
    const CAROL = { uid: "cccccccccccc3333", username: "carol", email: "carol@example.test", name: "Carol" };
    await meshUsers.openGrant(db.pool, fakeMesh(), { identity: CAROL, agent: agentB, mode: "terminal", sessionId: await session(agentB, CAROL, "terminal") });
    // Ohne Verzeichnis: nur Ablauf/Leerlauf — Bob und Carol bleiben.
    let r = await meshUsers.cleanup(db.pool, fakeMesh(), { directory: null });
    assert.deepEqual(r.deleted, []);
    // Bob in Authentik deaktiviert, Carol aktiv.
    const audits = [];
    r = await meshUsers.cleanup(db.pool, fakeMesh(), {
      directory: [{ uid: BOB.uid, active: false }, { uid: CAROL.uid, active: true }],
      logAudit: async (_c, e) => { audits.push(e); },
    });
    assert.deepEqual(r.deleted, [{ meshUser: "user//t-bbbbbbbbbbbb", reason: "authentik-deaktiviert" }]);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, "mesh-user-deleted");
    // Carol lange nicht benutzt und ohne gültiges Recht → unbenutzt.
    await db.pool.query(`UPDATE rmm_remote_grants SET revoked_at = now() WHERE mesh_user = 'user//t-cccccccccccc'`);
    await db.pool.query(`UPDATE rmm_mesh_users SET last_used_at = now() - interval '40 days' WHERE mesh_user = 'user//t-cccccccccccc'`);
    r = await meshUsers.cleanup(db.pool, fakeMesh(), { directory: [{ uid: CAROL.uid, active: true }] });
    assert.deepEqual(r.deleted, [{ meshUser: "user//t-cccccccccccc", reason: "unbenutzt" }]);
  });

  test("Wieder angelegt nach Löschung: dasselbe Konto lebt wieder auf", async () => {
    const mesh = fakeMesh();
    await meshUsers.openGrant(db.pool, mesh, { identity: ALICE, agent: agentA, mode: "desktop", sessionId: await session(agentA, ALICE, "desktop") });
    const u = (await db.pool.query(`SELECT deleted_at FROM rmm_mesh_users WHERE mesh_user = 'user//t-aaaaaaaaaaaa'`)).rows[0];
    assert.equal(u.deleted_at, null);
    assert.equal(mesh.ops[0][0], "ensureUser");
  });
}
