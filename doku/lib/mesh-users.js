// MeshCentral-Benutzer je Techniker (Tiefe-Audit A8, P1-4; Rest von A1).
//
// Vorher meldete doku jede Sitzung als das Dienstkonto `user//emha` (Site-Admin) an. Jetzt:
//   - Sitzungsstart: doku legt `user//t-<UID-Präfix>` an (kein Site-Admin, Zufallskennwort von
//     MeshCentral, nirgends gespeichert) und gibt ihm Rechte auf GENAU den einen Knoten, nur für
//     den gewählten Modus und nur GRANT_MINUTES lang (rmm_remote_grants). Das Login-Token nennt
//     diesen Benutzer — in MeshCentral steht jede Sitzung, jede Aufzeichnung und jedes Ereignis
//     unter dem Namen des Menschen, der sie geöffnet hat.
//   - Aufräumlauf (alle 5 Minuten, cleanup()): abgelaufene Rechte zurücknehmen; Konten
//     deaktivierter oder gelöschter Authentik-Nutzer löschen; Konten ohne Nutzung seit
//     IDLE_DAYS löschen (sie entstehen beim nächsten Sitzungsstart neu).
//   - Offboarding (offboarding-routes.js): alle Rechte sofort entziehen, offene Desktop-Sitzungen
//     trennen, Konto löschen.
//
// Laufende Sitzungen bei Ablauf: das Recht wird entzogen (kein neuer Verbindungsaufbau), eine
// schon offene Verbindung trennt der Ablauf NICHT — sonst bräche eine lange Arbeit nach zwei
// Stunden mitten ab. Getrennt wird beim Entziehen von Hand und beim Offboarding.
"use strict";

const { rightsFor, meshUserFor } = require("./mesh-control");

const GRANT_MINUTES = Math.min(Math.max(Number(process.env.REMOTE_GRANT_MINUTES) || 120, 10), 720);
const IDLE_DAYS = 30;
const CLEANUP_LOCK = 450451; // pg_try_advisory_lock-Schlüssel des Aufräumlaufs

class GrantError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

// Identität aus den Authentik-Kopfzeilen (von Caddy nach forward_auth gesetzt).
function identityOf(req, headerUtf8) {
  const h = headerUtf8 || ((r, n) => String(r.header(n) || ""));
  return {
    uid: h(req, "X-Authentik-Uid"),
    username: h(req, "X-Authentik-Username"),
    email: h(req, "X-Authentik-Email"),
    name: h(req, "X-Authentik-Name"),
  };
}

async function activeModes(db, meshUser, nodeId) {
  const { rows } = await db.query(
    `SELECT DISTINCT mode FROM rmm_remote_grants
      WHERE mesh_user = $1 AND node_id = $2 AND revoked_at IS NULL AND expires_at > now()`,
    [meshUser, nodeId]
  );
  return rows.map((r) => r.mode);
}

// Konto merken (bzw. nach einer Löschung wiederbeleben). Kollidiert der Präfix mit einer anderen
// UID (2^48 — praktisch nie), lieber ablehnen als zwei Menschen ein Konto teilen lassen.
async function rememberUser(db, meshUser, identity) {
  const { rows } = await db.query(
    `INSERT INTO rmm_mesh_users (mesh_user, authentik_uid, username, email, display_name)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (mesh_user) DO UPDATE SET
       username = EXCLUDED.username, email = EXCLUDED.email, display_name = EXCLUDED.display_name,
       last_used_at = now(), deleted_at = NULL, deleted_by = '', deleted_reason = ''
     WHERE rmm_mesh_users.authentik_uid = EXCLUDED.authentik_uid
     RETURNING mesh_user`,
    [meshUser, identity.uid, identity.username || "", identity.email || "", identity.name || ""]
  );
  if (!rows[0]) throw new GrantError("Für diesen Nutzer lässt sich kein eigener MeshCentral-Benutzer anlegen (Kennung belegt).", 409);
}

// Sitzungsstart: Konto sicherstellen, Recht eintragen, MeshCentral die Vereinigung der gültigen
// Modi setzen. Rückgabe: mesh_user. Scheitert MeshCentral, wird das Recht sofort wieder als
// entzogen markiert und der Fehler weitergereicht — nie Rückfall auf das Dienstkonto.
async function openGrant(db, mesh, { identity, agent, mode, sessionId, actor }) {
  const meshUser = meshUserFor(identity && identity.uid);
  if (!meshUser) throw new GrantError("Keine Authentik-Kennung in der Anfrage — die Fernsteuerung braucht eine SSO-Anmeldung.", 403);
  if (!agent || !agent.mesh_node_id) throw new GrantError("Auf diesem Gerät ist die Fernsteuerung noch nicht eingerichtet.", 409);
  await rememberUser(db, meshUser, identity);
  const grant = (await db.query(
    `INSERT INTO rmm_remote_grants (session_id, agent_id, mesh_user, node_id, mode, granted_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7)) RETURNING id, expires_at`,
    [sessionId || null, agent.id, meshUser, agent.mesh_node_id, mode, actor || "", GRANT_MINUTES]
  )).rows[0];
  try {
    const modes = await activeModes(db, meshUser, agent.mesh_node_id);
    await mesh.withSession(async (c) => {
      await c.ensureUser(meshUser, identity.name || identity.username || identity.email);
      await c.setDeviceRights(meshUser, agent.mesh_node_id, rightsFor(modes));
    });
  } catch (err) {
    await db.query(
      `UPDATE rmm_remote_grants SET revoked_at = now(), revoke_reason = 'fehler' WHERE id = $1`, [grant.id]
    ).catch(() => {});
    throw err;
  }
  return { meshUser, grantId: grant.id, expiresAt: grant.expires_at };
}

// Rechte zurücknehmen. `filter`: { meshUser } | { grantIds } | { expired: true }.
// Je (Benutzer, Knoten) bekommt MeshCentral die Vereinigung der Modi, die danach noch gelten
// (oder 0 = Verknüpfung weg). endSessions: offene Desktop-Betrachter trennen.
async function revokeGrants(db, mesh, { filter, reason, actor = "", endSessions = false }) {
  let where;
  let params;
  if (filter && filter.meshUser) { where = "mesh_user = $1"; params = [filter.meshUser]; }
  else if (filter && Array.isArray(filter.grantIds)) { where = "id = ANY($1::bigint[])"; params = [filter.grantIds]; }
  else if (filter && filter.expired) { where = "expires_at <= now()"; params = []; }
  else throw new Error("revokeGrants: Filter fehlt");
  const { rows } = await db.query(
    `UPDATE rmm_remote_grants SET revoked_at = now(), revoked_by = $${params.length + 1}, revoke_reason = $${params.length + 2}
      WHERE revoked_at IS NULL AND ${where}
      RETURNING id, session_id, mesh_user, node_id, mode`,
    [...params, actor, reason]
  );
  if (!rows.length) return { revoked: 0, pairs: 0 };
  const pairs = new Map();
  for (const r of rows) pairs.set(`${r.mesh_user}\n${r.node_id}`, { meshUser: r.mesh_user, nodeId: r.node_id });
  const errors = [];
  try {
    await mesh.withSession(async (c) => {
      for (const p of pairs.values()) {
        try {
          const modes = await activeModes(db, p.meshUser, p.nodeId);
          if (endSessions && !modes.includes("desktop")) c.endDesktop(p.meshUser, p.nodeId);
          await c.setDeviceRights(p.meshUser, p.nodeId, rightsFor(modes));
        } catch (err) {
          errors.push(err.message);
        }
      }
    });
  } catch (err) {
    errors.push(err.message);
  }
  await closeSessionsWithoutGrants(db, rows.map((r) => r.session_id).filter(Boolean));
  return { revoked: rows.length, pairs: pairs.size, errors };
}

// Eine Sitzung gilt als beendet, sobald keins ihrer Rechte mehr gilt.
async function closeSessionsWithoutGrants(db, sessionIds) {
  if (!sessionIds.length) return;
  await db.query(
    `UPDATE rmm_remote_sessions s SET closed_at = now()
      WHERE s.id = ANY($1::bigint[]) AND s.closed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM rmm_remote_grants g WHERE g.session_id = s.id AND g.revoked_at IS NULL AND g.expires_at > now())`,
    [[...new Set(sessionIds)]]
  );
}

// Konto ganz entfernen: erst Rechte + Desktop-Sitzungen, dann der Benutzer selbst (MeshCentral
// trennt dabei seine Web-Sitzungen). Bleibt MeshCentral stumm, bleibt deleted_at leer und der
// Aufräumlauf versucht es wieder.
async function deleteMeshUser(db, mesh, { meshUser, reason, actor = "" }) {
  const revoked = await revokeGrants(db, mesh, { filter: { meshUser }, reason, actor, endSessions: true });
  let deleted = false;
  let error = "";
  try {
    await mesh.withSession(async (c) => {
      await c.deleteUser(meshUser);
    });
    deleted = true;
  } catch (err) {
    error = err.message;
  }
  if (deleted) {
    await db.query(
      `UPDATE rmm_mesh_users SET deleted_at = now(), deleted_by = $2, deleted_reason = $3 WHERE mesh_user = $1`,
      [meshUser, actor, reason]
    );
    await db.query(`UPDATE rmm_remote_sessions SET closed_at = now() WHERE mesh_user = $1 AND closed_at IS NULL`, [meshUser]);
  }
  return { deleted, error, revoked: revoked.revoked, errors: revoked.errors || [] };
}

// Mesh-Konten zu einer Person (Offboarding sucht nach UID, Benutzername oder Mail).
async function usersFor(db, { uid, username, email }) {
  const { rows } = await db.query(
    `SELECT * FROM rmm_mesh_users
      WHERE ($1 <> '' AND authentik_uid = $1)
         OR ($2 <> '' AND lower(username) = lower($2))
         OR ($3 <> '' AND lower(email) = lower($3))
      ORDER BY created_at`,
    [uid || "", username || "", email || ""]
  );
  return rows;
}

// Aufräumlauf. `directory`: null (settings nicht erreichbar → nur Ablauf und Leerlauf) oder
// Liste {uid, active} aus settings (GET /api/internal/users).
async function cleanup(pool, mesh, { directory = null, logAudit = null } = {}) {
  const client = await pool.connect();
  const out = { expired: 0, deleted: [] };
  try {
    const got = (await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [CLEANUP_LOCK])).rows[0].ok;
    if (!got) return out;
    try {
      out.expired = (await revokeGrants(client, mesh, { filter: { expired: true }, reason: "abgelaufen", actor: "Aufräumlauf" })).revoked;
      const { rows: users } = await client.query(
        `SELECT u.*, EXISTS (SELECT 1 FROM rmm_remote_grants g WHERE g.mesh_user = u.mesh_user AND g.revoked_at IS NULL) AS busy
           FROM rmm_mesh_users u WHERE u.deleted_at IS NULL`
      );
      const byUid = directory ? new Map(directory.filter((d) => d && d.uid).map((d) => [String(d.uid), d])) : null;
      for (const u of users) {
        let reason = "";
        if (byUid) {
          const d = byUid.get(u.authentik_uid);
          if (!d) reason = "authentik-geloescht";
          else if (!d.active) reason = "authentik-deaktiviert";
        }
        if (!reason && !u.busy && new Date(u.last_used_at).getTime() < Date.now() - IDLE_DAYS * 86400000) reason = "unbenutzt";
        if (!reason) continue;
        const r = await deleteMeshUser(client, mesh, { meshUser: u.mesh_user, reason, actor: "Aufräumlauf" });
        if (r.deleted) {
          out.deleted.push({ meshUser: u.mesh_user, reason });
          if (logAudit && reason !== "unbenutzt") {
            await logAudit(client, {
              entityType: "rmm_mesh_users", entityName: u.display_name || u.username || u.mesh_user, action: "mesh-user-deleted",
              detail: `MeshCentral-Benutzer ${u.mesh_user} gelöscht (${reason === "authentik-deaktiviert" ? "Authentik-Konto deaktiviert" : "Authentik-Konto gelöscht"})`,
              actor: "Aufräumlauf",
            }).catch(() => {});
          }
        }
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [CLEANUP_LOCK]).catch(() => {});
    }
  } finally {
    client.release();
  }
  return out;
}

module.exports = {
  identityOf, openGrant, revokeGrants, deleteMeshUser, usersFor, cleanup, activeModes,
  GrantError, GRANT_MINUTES, IDLE_DAYS,
};
