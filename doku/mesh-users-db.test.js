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
    const failed = (await db.pool.query(`SELECT revoke_reason, mesh_synced FROM rmm_remote_grants WHERE mesh_user = 'user//t-bbbbbbbbbbbb'`)).rows;
    assert.deepEqual(failed.map((r) => [r.revoke_reason, r.mesh_synced]), [["fehler", false]], "Rücksetzen in MeshCentral steht noch aus");
    // Der Aufräumlauf setzt die Rechte in MeshCentral zurück, sobald es wieder antwortet.
    const mesh = fakeMesh();
    const r = await meshUsers.cleanup(db.pool, mesh, { directory: null });
    assert.ok(r.retried >= 1);
    assert.ok(mesh.ops.some((o) => o[0] === "rights" && o[1] === "user//t-bbbbbbbbbbbb" && o[3] === 0));
    assert.equal((await db.pool.query(`SELECT bool_and(mesh_synced) AS ok FROM rmm_remote_grants WHERE mesh_user = 'user//t-bbbbbbbbbbbb'`)).rows[0].ok, true);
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

  test("Zeitüberschreitung beim Öffnen: Recht entzogen und in MeshCentral sofort zurückgesetzt", async () => {
    const ops = [];
    let calls = 0;
    const flaky = {
      async withSession(fn) {
        calls++;
        return fn({
          async ensureUser() {},
          async setDeviceRights(u, n, r) { ops.push([u, n, r]); if (calls === 1) throw new Error("MeshCentral antwortet nicht auf „adddeviceuser“."); },
          endDesktop() {},
        });
      },
    };
    const DAVE = { uid: "dddddddddddd4444", username: "dave", email: "dave@example.test", name: "Dave" };
    await assert.rejects(meshUsers.openGrant(db.pool, flaky, { identity: DAVE, agent: agentB, mode: "desktop", sessionId: await session(agentB, DAVE, "desktop") }), /antwortet nicht/);
    assert.deepEqual(ops.at(-1), ["user//t-dddddddddddd", "node//bbbb", 0], "zweiter Kanal setzt die Rechte auf 0");
    const g = (await db.pool.query(`SELECT revoked_at, mesh_synced FROM rmm_remote_grants WHERE mesh_user = 'user//t-dddddddddddd'`)).rows[0];
    assert.ok(g.revoked_at);
    assert.equal(g.mesh_synced, true);
  });

  test("Entziehen, während MeshCentral schweigt: bleibt „ausstehend“, Sitzung offen, bis der Aufräumlauf es bestätigt", async () => {
    const ERIN = { uid: "eeeeeeeeeeee5555", username: "erin", email: "erin@example.test", name: "Erin" };
    const sid = await session(agentA, ERIN, "files");
    await meshUsers.openGrant(db.pool, fakeMesh(), { identity: ERIN, agent: agentA, mode: "files", sessionId: sid });
    const r = await meshUsers.revokeGrants(db.pool, fakeMesh({ fail: true }), { filter: { meshUser: "user//t-eeeeeeeeeeee" }, reason: "entzogen", endSessions: true });
    assert.equal(r.requested, 1);
    assert.equal(r.revoked, 0, "nicht bestätigt → nicht als entzogen gezählt");
    assert.ok(r.errors.length);
    const live = (await db.pool.query(`SELECT count(*)::int AS n FROM rmm_remote_grants g WHERE mesh_user = 'user//t-eeeeeeeeeeee' AND ${meshUsers.LIVE_SQL}`)).rows[0].n;
    assert.equal(live, 1, "gilt weiter als möglicherweise offen");
    assert.equal((await db.pool.query(`SELECT closed_at FROM rmm_remote_sessions WHERE id = $1`, [sid])).rows[0].closed_at, null);
    await meshUsers.cleanup(db.pool, fakeMesh(), { directory: null });
    assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM rmm_remote_grants g WHERE mesh_user = 'user//t-eeeeeeeeeeee' AND ${meshUsers.LIVE_SQL}`)).rows[0].n, 0);
    assert.ok((await db.pool.query(`SELECT closed_at FROM rmm_remote_sessions WHERE id = $1`, [sid])).rows[0].closed_at);
  });

  test("Von Hand je Gerät entziehen (nodeId): nur dieser Knoten", async () => {
    const FRED = { uid: "ffffffffffff6666", username: "fred", email: "fred@example.test", name: "Fred" };
    await meshUsers.openGrant(db.pool, fakeMesh(), { identity: FRED, agent: agentA, mode: "desktop", sessionId: await session(agentA, FRED, "desktop") });
    await meshUsers.openGrant(db.pool, fakeMesh(), { identity: FRED, agent: agentB, mode: "desktop", sessionId: await session(agentB, FRED, "desktop") });
    const mesh = fakeMesh();
    const r = await meshUsers.revokeGrants(db.pool, mesh, { filter: { nodeId: "node//aaaa" }, reason: "entzogen", endSessions: true });
    assert.ok(r.revoked >= 1);
    assert.ok(mesh.ops.every((o) => o[0] === "endDesktop" || o[2] === "node//aaaa"));
    const stillB = (await db.pool.query(`SELECT count(*)::int AS n FROM rmm_remote_grants WHERE mesh_user = 'user//t-ffffffffffff' AND node_id = 'node//bbbb' AND revoked_at IS NULL`)).rows[0].n;
    assert.equal(stillB, 1);
  });

  // Re-Audit R1 (N12): Notaus/Quarantäne entziehen laufende Rechte.
  test("Notaus „Skripte“ entzieht Konsole und Dateien des Kunden, der Bildschirm bleibt; „alles“ trennt auch ihn", async () => {
    const GINA = { uid: "999999999999aaaa", username: "gina", email: "gina@example.test", name: "Gina" };
    const other = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Kunde B') RETURNING id`)).rows[0].id;
    const agentC = (await db.pool.query(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, mesh_node_id, mesh_group)
       VALUES ($1, 'PC-C', md5('PC-C'), 'active', 'node//cccc', 'consent') RETURNING *`, [other])).rows[0];
    for (const mode of ["desktop", "terminal", "files"]) {
      await meshUsers.openGrant(db.pool, fakeMesh(), { identity: GINA, agent: agentA, mode, sessionId: await session(agentA, GINA, mode) });
    }
    await meshUsers.openGrant(db.pool, fakeMesh(), { identity: GINA, agent: agentC, mode: "terminal", sessionId: await session(agentC, GINA, "terminal") });
    const live = async (agent) => (await db.pool.query(
      `SELECT mode FROM rmm_remote_grants WHERE mesh_user = 'user//t-999999999999' AND agent_id = $1 AND revoked_at IS NULL ORDER BY mode`, [agent.id])).rows.map((r) => r.mode);

    const mesh = fakeMesh();
    const r = await meshUsers.revokeForLock(db.pool, mesh, { scope: "customer", id: agentA.customer_id, level: "scripts", reason: "notaus", actor: "anna" });
    assert.equal(r.requested, 2);
    assert.deepEqual(await live(agentA), ["desktop"]);
    assert.deepEqual(await live(agentC), ["terminal"], "anderer Kunde unberührt");
    assert.ok(!mesh.ops.some((o) => o[0] === "endDesktop"), "Bildschirm bleibt verbunden");
    const reason = (await db.pool.query(`SELECT DISTINCT revoke_reason FROM rmm_remote_grants WHERE agent_id = $1 AND mode = 'terminal' AND mesh_user = 'user//t-999999999999'`, [agentA.id])).rows;
    assert.deepEqual(reason.map((x) => x.revoke_reason), ["notaus"]);

    const all = fakeMesh();
    await meshUsers.revokeForLock(db.pool, all, { scope: "global", level: "all", reason: "notaus" });
    assert.deepEqual(await live(agentA), []);
    assert.deepEqual(await live(agentC), []);
    assert.ok(all.ops.some((o) => o[0] === "endDesktop" && o[2] === "node//aaaa"), "offener Bildschirm getrennt");
    // Nichts mehr offen → kein Aufruf.
    const idle = fakeMesh();
    assert.equal((await meshUsers.revokeForLock(db.pool, idle, { scope: "agent", id: agentA.id, level: "all", reason: "quarantaene" })).requested, 0);
    assert.equal(idle.ops.length, 0);
    await assert.rejects(meshUsers.revokeForLock(db.pool, idle, { scope: "nirgends", id: 1 }), /unbekannte Ebene/);
  });

  test("Review S5: verschärfte Richtlinie und Agent außer Betrieb entziehen laufende Rechte (revokeByPolicy)", async () => {
    const remote = require("./rmm/remote-routes");
    const HANS = { uid: "777777777777bbbb", username: "hans", email: "hans@example.test", name: "Hans" };
    for (const mode of ["desktop", "terminal", "files"]) {
      await meshUsers.openGrant(db.pool, fakeMesh(), { identity: HANS, agent: agentB, mode, sessionId: await session(agentB, HANS, mode) });
    }
    const live = async () => (await db.pool.query(
      `SELECT mode FROM rmm_remote_grants WHERE mesh_user = 'user//t-777777777777' AND revoked_at IS NULL ORDER BY mode`)).rows.map((r) => r.mode);
    // Richtlinie des Kunden: Skripte und Live-Terminal an, Dateizugriff nur lesen.
    await db.pool.query(`INSERT INTO rmm_policies (scope, customer_id, settings) VALUES ('customer', $1, $2)`,
      [agentB.customer_id, JSON.stringify({ scriptsEnabled: true, terminalEnabled: true, filesAccess: "read" })]);
    let r = await remote.revokeByPolicy(db.pool, fakeMesh(), meshUsers);
    assert.deepEqual(await live(), ["desktop", "terminal"], "Dateien entzogen");
    assert.ok(r.requested >= 1);
    // Fernsteuerung für das Gerät gesperrt → alles weg.
    await db.pool.query(`UPDATE rmm_policies SET settings = $2 WHERE scope = 'customer' AND customer_id = $1`,
      [agentB.customer_id, JSON.stringify({ scriptsEnabled: true, terminalEnabled: true, filesAccess: "read", remoteConsent: "disabled" })]);
    r = await remote.revokeByPolicy(db.pool, fakeMesh(), meshUsers);
    assert.deepEqual(await live(), []);
    const reasons = (await db.pool.query(`SELECT DISTINCT revoke_reason FROM rmm_remote_grants WHERE mesh_user = 'user//t-777777777777'`)).rows.map((x) => x.revoke_reason);
    assert.deepEqual(reasons, ["richtlinie"]);
    await db.pool.query(`DELETE FROM rmm_policies WHERE scope = 'customer' AND customer_id = $1`, [agentB.customer_id]);
    // Agent außer Betrieb → alle Modi.
    await meshUsers.openGrant(db.pool, fakeMesh(), { identity: HANS, agent: agentB, mode: "desktop", sessionId: await session(agentB, HANS, "desktop") });
    await db.pool.query(`UPDATE rmm_agents SET status = 'disabled' WHERE id = $1`, [agentB.id]);
    await remote.revokeByPolicy(db.pool, fakeMesh(), meshUsers);
    assert.deepEqual(await live(), []);
    await db.pool.query(`UPDATE rmm_agents SET status = 'active' WHERE id = $1`, [agentB.id]);
  });

  // Nutzerentscheidung 2026-10-01: offene Sitzungen trennt der EMHA-Agent (REMOTE_RESET) — welche
  // Geräte der Haken bekommt.
  test("Trennen: Offboarding trifft Gerät mit Recht und Gerät mit Sitzung der letzten 48 h; Ablauf trennt nicht; Notaus auch ohne gültiges Recht", async () => {
    const calls = [];
    meshUsers.onSessionReset(async (_db, ids, ctx) => {
      calls.push({ ids: [...ids].sort((a, b) => a - b), reason: ctx.reason });
      return ids.length;
    });
    try {
      const IDA = { uid: "1d1d1d1d1d1d0000", username: "ida", email: "ida@example.test", name: "Ida" };
      const meshUser = "user//t-1d1d1d1d1d1d";
      const sid = (await db.pool.query(
        `INSERT INTO rmm_remote_sessions (agent_id, customer_id, opened_by, mode, mesh_user) VALUES ($1, $2, $3, 'desktop', $4) RETURNING id`,
        [agentA.id, agentA.customer_id, IDA.email, meshUser])).rows[0].id;
      await meshUsers.openGrant(db.pool, fakeMesh(), { identity: IDA, agent: agentA, mode: "desktop", sessionId: sid });
      // Auf B vor drei Stunden geöffnet, Recht längst weg — die Sitzung kann trotzdem noch laufen.
      await db.pool.query(
        `INSERT INTO rmm_remote_sessions (agent_id, customer_id, opened_by, mode, mesh_user, opened_at) VALUES ($1, $2, $3, 'desktop', $4, now() - interval '3 hours')`,
        [agentB.id, agentB.customer_id, IDA.email, meshUser]);

      const r = await meshUsers.deleteMeshUser(db.pool, fakeMesh(), { meshUser, reason: "authentik-deaktiviert", actor: "Aufräumlauf" });
      assert.equal(r.deleted, true);
      assert.deepEqual(calls.at(-1), { ids: [agentA.id, agentB.id].sort((a, b) => a - b), reason: "authentik-deaktiviert" });

      const before = calls.length;
      await meshUsers.revokeGrants(db.pool, fakeMesh(), { filter: { expired: true }, reason: "abgelaufen" });
      assert.equal(calls.length, before, "Ablauf trennt nicht");

      const byNode = await meshUsers.revokeGrants(db.pool, fakeMesh(), { filter: { nodeId: "node//bbbb" }, reason: "entzogen", endSessions: true });
      assert.deepEqual(calls.at(-1).ids, [agentB.id], "von Hand je Gerät: genau dieses Gerät");
      assert.equal(byNode.reset, 1);

      const lock = await meshUsers.revokeForLock(db.pool, fakeMesh(), { scope: "agent", id: agentB.id, level: "all", reason: "notaus" });
      assert.equal(lock.requested, 0, "kein gültiges Recht mehr");
      assert.equal(lock.reset, 1, "aber eine Sitzung der letzten 48 h — trennen");
      assert.deepEqual(calls.at(-1), { ids: [agentB.id], reason: "notaus" });

      // Review 2026-10-01: die Vorgabe erlaubt keine Konsole — ein reines Bildschirm-Recht darf der
      // Aufräumlauf (revokeByPolicy) weder entziehen noch trennen.
      const remote = require("./rmm/remote-routes");
      const JO = { uid: "10101010101010aa", username: "jo", email: "jo@example.test", name: "Jo" };
      await meshUsers.openGrant(db.pool, fakeMesh(), { identity: JO, agent: agentA, mode: "desktop", sessionId: await session(agentA, JO, "desktop") });
      const beforePolicy = calls.length;
      await remote.revokeByPolicy(db.pool, fakeMesh(), meshUsers, { actor: "Aufräumlauf" });
      await remote.revokeByPolicy(db.pool, fakeMesh(), meshUsers, { actor: "Aufräumlauf" });
      assert.equal(calls.length, beforePolicy, "nichts zu trennen");
      const joLive = (await db.pool.query(
        `SELECT count(*)::int AS n FROM rmm_remote_grants WHERE mesh_user = 'user//t-101010101010' AND revoked_at IS NULL`)).rows[0].n;
      assert.equal(joLive, 1, "Bildschirm-Recht bleibt");
    } finally {
      meshUsers.onSessionReset(null);
    }
  });

}
