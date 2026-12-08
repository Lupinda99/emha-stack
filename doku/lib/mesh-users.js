// MeshCentral-Benutzer je Techniker (Tiefe-Audit A8, P1-4; Rest von A1).
//
// Vorher meldete doku jede Sitzung als das Dienstkonto `user//emha` (Site-Admin) an. Jetzt:
//   - Sitzungsstart: doku legt `user//t-<UID-Präfix>` an (kein Site-Admin, Zufallskennwort von
//     MeshCentral, nirgends gespeichert) und gibt ihm Rechte auf GENAU den einen Knoten, nur für
//     den gewählten Modus und nur GRANT_MINUTES lang (rmm_remote_grants). Das Login-Token nennt
//     diesen Benutzer — in MeshCentral steht jede Sitzung, jede Aufzeichnung und jedes Ereignis
//     unter dem Namen des Menschen, der sie geöffnet hat.
//   - Aufräumlauf (beim Start und alle 5 Minuten, cleanup()): abgelaufene Rechte zurücknehmen,
//     alles nachziehen, was MeshCentral noch nicht bestätigt hat; Konten deaktivierter oder
//     gelöschter Authentik-Nutzer löschen; Konten ohne Nutzung seit IDLE_DAYS löschen (sie
//     entstehen beim nächsten Sitzungsstart neu).
//   - Von Hand (POST /api/agents/:id/remote/revoke, nur Admins) und beim Offboarding
//     (offboarding-routes.js): Rechte sofort entziehen, offene Desktop-Sitzungen trennen, beim
//     Offboarding zusätzlich das Konto löschen.
//
// Zustand je Recht (Review 2026-09-26): `revoked_at` ist der WUNSCH (entziehen), `mesh_synced`
// sagt, ob MeshCentral den aktuellen Stand bestätigt hat. Als entzogen gilt ein Recht erst mit
// beidem; bis dahin zählt es in Übersicht und Sitzungen als „noch offen" und der Aufräumlauf
// setzt es erneut, bis MeshCentral antwortet. Scheitert das Öffnen (Fehler, Zeitüberschreitung),
// wird das Recht sofort als Wunsch entzogen und die Rechte in MeshCentral zurückgesetzt.
//
// Laufende Sitzungen bei Ablauf: das Recht wird entzogen (kein neuer Verbindungsaufbau), eine
// schon offene Verbindung trennt der Ablauf NICHT — sonst bräche eine lange Arbeit nach zwei
// Stunden mitten ab. Getrennt wird beim Entziehen von Hand, beim Offboarding, bei Notaus und
// Quarantäne und bei einer verschärften Richtlinie (endSessions).
//
// Trennen (Nutzerentscheidung 2026-10-01): MeshCentral beendet eine offene Sitzung nur mit seinem
// Desktop-Multiplexer (endDesktopMultiplex) — der ist aus, weil er die direkte Verbindung (WebRTC)
// ausschließt —, und das Löschen eines Benutzers lässt seine offenen Verbindungen stehen. Deshalb
// ruft revokeGrants mit endSessions den Haken onSessionReset (server.js → remote-routes.js
// resetSessions): der EMHA-Agent startet den Mesh-Agent-Dienst neu (REMOTE_RESET, ab 2.7.4). Das
// trennt JEDE Sitzung auf dem Gerät, auch die anderer Techniker — die verbinden mit ihrem noch
// gültigen Recht einfach neu.
"use strict";

const crypto = require("crypto");
const { rightsForUser, meshUserFor, shareUserFor, isShareUser, meshNodeId } = require("./mesh-control");

const GRANT_MINUTES = Math.min(Math.max(Number(process.env.REMOTE_GRANT_MINUTES) || 120, 10), 720);
const IDLE_DAYS = 30;
// Eine offene Sitzung überdauert den Ablauf ihres Rechts. Wie lange zurück eine Sitzung als
// „vielleicht noch offen“ zählt, wenn getrennt werden soll.
const RECENT_SESSION_HOURS = 48;

// Haken zum Trennen offener Sitzungen: (db, agentIds, {actor, reason}) → Zahl angelegter Befehle.
// Ohne Haken (Tests, Werkzeuge) wird nur entzogen.
let sessionReset = null;
function onSessionReset(fn) {
  sessionReset = typeof fn === "function" ? fn : null;
}
const CLEANUP_LOCK = 450451; // pg_try_advisory_lock-Schlüssel des Aufräumlaufs

// Ein Recht, das in MeshCentral (noch) gelten kann: gewünscht und gültig, oder entzogen, aber
// von MeshCentral noch nicht bestätigt.
const LIVE_SQL = `((g.revoked_at IS NULL AND g.expires_at > now()) OR NOT g.mesh_synced)`;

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

// Gewünschte Modi je (Benutzer, Knoten): gültig und nicht entzogen.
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
       last_used_at = now(), deleted_at = NULL, deleted_by = '', deleted_reason = '',
       scope_drop_at = NULL, scope_drop_failures = 0
     WHERE rmm_mesh_users.authentik_uid = EXCLUDED.authentik_uid
     RETURNING mesh_user`,
    [meshUser, identity.uid, identity.username || "", identity.email || "", identity.name || ""]
  );
  if (!rows[0]) throw new GrantError("Für diesen Nutzer lässt sich kein eigener MeshCentral-Benutzer anlegen (Kennung belegt).", 409);
}

// Den Soll-Stand eines (Benutzer, Knoten)-Paars in MeshCentral setzen und — nur bei bestätigtem
// Erfolg — die betroffenen Rechte als abgeglichen markieren. `c` ist eine offene Steuerkanal-
// Sitzung. Wirft bei Fehler (Aufrufer sammelt).
async function syncPair(db, c, meshUser, nodeId, { endSessions = false } = {}) {
  const { rows } = await db.query(
    `SELECT g.id, g.mode, (g.revoked_at IS NULL AND g.expires_at > now()) AS wanted FROM rmm_remote_grants g
      WHERE g.mesh_user = $1 AND g.node_id = $2 AND ${LIVE_SQL}`, [meshUser, nodeId]);
  const modes = [...new Set(rows.filter((r) => r.wanted).map((r) => r.mode))];
  if (endSessions && !modes.includes("desktop")) c.endDesktop(meshUser, nodeId);
  await c.setDeviceRights(meshUser, nodeId, rightsForUser(meshUser, modes));
  if (rows.length) {
    await db.query(
      `UPDATE rmm_remote_grants SET mesh_synced = true, mesh_retry_at = NULL, mesh_missing_since = NULL, mesh_error = ''
        WHERE id = ANY($1::bigint[])`, [rows.map((r) => r.id)]);
  }
  return modes;
}

// --- Knoten, die MeshCentral nicht kennt (Paket H1, Punkt 5) ------------------------------------------
// MeshCentral 1.2.5 beantwortet `adddeviceuser` für einen unbekannten (oder für das Dienstkonto
// unsichtbaren) Knoten gar nicht (meshuser.js serverCommandAddDeviceUser: node == null → return) —
// doku wartete je Paar 8 s auf die Zeitüberschreitung, und der Aufräumlauf versuchte es alle fünf
// Minuten wieder („Fernsteuerung: 2 Abgleich-Fehler, nächster Versuch in 5 Minuten“, dauerhaft).
// Typischer Fall: ein Recht auf ein Demo-Gerät mit erfundener Knoten-ID oder auf einen Knoten, den
// es nach einer Neuinstallation des Mesh-Agenten nicht mehr gibt. Jetzt fragt der Abgleich zuerst
// die Knotenliste ab (`nodes`); ein Paar ohne Knoten wird als „kein Knoten“ markiert und erst nach
// MISSING_RETRY_HOURS wieder versucht. Ist der Knoten MISSING_CLOSE_DAYS lang verschwunden und hängt
// an dem Paar nur noch Entziehen (nichts Gültiges), gilt das Recht als entzogen: ein Knoten, den
// MeshCentral nicht kennt, trägt dort auch keine Rechte. Die Aufmerksamkeit „n Geräte nicht
// abgleichbar“ (central-customers.js) zeigt solche Paare bis dahin.
const MISSING_RETRY_HOURS = 24;
const MISSING_CLOSE_DAYS = 7;

// Geräteangabe für Logzeilen (keine Geheimnisse): Rechnername und Kunden-Nummer in doku.
async function pairLabel(db, meshUser, nodeId) {
  try {
    const { rows } = await db.query(
      `SELECT a.hostname, a.customer_id FROM rmm_remote_grants g JOIN rmm_agents a ON a.id = g.agent_id
        WHERE g.mesh_user = $1 AND g.node_id = $2 ORDER BY g.id DESC LIMIT 1`, [meshUser, nodeId]);
    if (rows[0]) return `${rows[0].hostname || "ohne Namen"} (Kunde ${rows[0].customer_id})`;
  } catch { /* nur für die Meldung */ }
  return `Knoten ${String(nodeId).slice(0, 24)}`;
}

function reasonOf(err) {
  const msg = String((err && err.message) || err || "unbekannt");
  return msg.length > 200 ? `${msg.slice(0, 200)} …` : msg;
}

// Paar ohne Knoten: vormerken (erst morgen wieder) oder — nach MISSING_CLOSE_DAYS und ohne gültiges
// Recht — als entzogen abschließen. Liefert "deferred" | "closed".
async function markMissing(db, meshUser, nodeId) {
  const closed = await db.query(
    `UPDATE rmm_remote_grants g SET mesh_synced = true, mesh_retry_at = NULL,
            mesh_error = 'kein Knoten in MeshCentral seit ${MISSING_CLOSE_DAYS} Tagen — als entzogen abgeschlossen'
      WHERE g.mesh_user = $1 AND g.node_id = $2 AND NOT g.mesh_synced
        AND g.mesh_missing_since IS NOT NULL AND g.mesh_missing_since <= now() - make_interval(days => $3)
        AND NOT EXISTS (SELECT 1 FROM rmm_remote_grants w
                         WHERE w.mesh_user = $1 AND w.node_id = $2 AND w.revoked_at IS NULL AND w.expires_at > now())
      RETURNING g.id`, [meshUser, nodeId, MISSING_CLOSE_DAYS]);
  if (closed.rows.length) return "closed";
  await db.query(
    `UPDATE rmm_remote_grants SET mesh_missing_since = COALESCE(mesh_missing_since, now()),
            mesh_retry_at = now() + make_interval(hours => $3), mesh_error = 'kein Knoten in MeshCentral'
      WHERE mesh_user = $1 AND node_id = $2 AND NOT mesh_synced`, [meshUser, nodeId, MISSING_RETRY_HOURS]);
  return "deferred";
}

// Paare abgleichen. Liefert { errors, missing, closed }: errors = vorübergehende Fehler je Gerät mit
// Grund, missing/closed = Geräteangaben der Paare ohne Knoten (vorgemerkt bzw. abgeschlossen).
async function syncPairs(db, mesh, list, { endSessions = false } = {}) {
  const out = { errors: [], missing: [], closed: [] };
  if (!list.length) return out;
  try {
    await mesh.withSession(async (c) => {
      // Knotenliste einmal je Lauf. Scheitert sie (oder kann der Client sie nicht), wird wie bisher
      // jedes Paar direkt versucht — ein Entziehen soll nie an der Liste hängen bleiben.
      let known = null;
      if (typeof c.nodeGroups === "function") {
        try { known = await c.nodeGroups(); } catch { known = null; }
        // Eine LEERE Liste ist kein Befund „MeshCentral kennt kein einziges Gerät“, sondern fast sicher ein Fehler (Antwort
        // abgeschnitten, Gruppen noch nicht geladen). Alle Paare als „ohne Knoten“ vorzumerken verzögerte jeden Entzug um 24 Stunden
        // und füllte die Aufmerksamkeit mit „nicht abgleichbar“ (Nachbesserung Welle G). Wie bei einer gescheiterten Liste:
        // jedes Paar direkt versuchen — und den Verdacht melden.
        if (known && typeof known.size === "number" && known.size === 0) {
          out.errors.push("Knotenliste: MeshCentral meldete keinen einzigen Knoten (leere Liste) — jedes Paar wird direkt versucht");
          known = null;
        }
      }
      for (const p of list) {
        if (known && !known.has(meshNodeId(p.nodeId))) {
          const label = await pairLabel(db, p.meshUser, p.nodeId);
          if ((await markMissing(db, p.meshUser, p.nodeId)) === "closed") out.closed.push(label);
          else out.missing.push(label);
          continue;
        }
        try {
          await syncPair(db, c, p.meshUser, p.nodeId, { endSessions });
        } catch (err) {
          const reason = reasonOf(err);
          await db.query(`UPDATE rmm_remote_grants SET mesh_error = $3 WHERE mesh_user = $1 AND node_id = $2 AND NOT mesh_synced`,
            [p.meshUser, p.nodeId, reason]).catch(() => {});
          out.errors.push(`${await pairLabel(db, p.meshUser, p.nodeId)}: ${reason}`);
        }
      }
    });
  } catch (err) {
    out.errors.push(`Steuerkanal: ${reasonOf(err)}`);
  }
  return out;
}

// Alle Paare abgleichen, zu denen es Unbestätigtes gibt (optional eingeschränkt). Paare ohne Knoten
// warten ihre Frist ab (mesh_retry_at), außer sie werden ausdrücklich genannt (pairs). Rückgabe:
// Fehler (Liste von Texten „Gerät: Grund“), wie bisher; ausführlich liefert syncPendingDetailed.
async function syncPendingDetailed(db, mesh, { meshUser = null, nodeId = null, pairs = null, endSessions = false } = {}) {
  let list = pairs;
  if (!list) {
    list = (await db.query(
      `SELECT DISTINCT mesh_user, node_id FROM rmm_remote_grants g
        WHERE NOT g.mesh_synced AND ($1::text IS NULL OR mesh_user = $1) AND ($2::text IS NULL OR node_id = $2)
          AND (g.mesh_retry_at IS NULL OR g.mesh_retry_at <= now())`,
      [meshUser, nodeId])).rows.map((r) => ({ meshUser: r.mesh_user, nodeId: r.node_id }));
  }
  return syncPairs(db, mesh, list, { endSessions });
}

async function syncPending(db, mesh, opts = {}) {
  const r = await syncPendingDetailed(db, mesh, opts);
  if (r.errors.length) console.error("Fernsteuerung: MeshCentral nicht abgeglichen —", r.errors.slice(0, 3).join("; "));
  if (r.missing.length) console.warn(`Fernsteuerung: kein Knoten in MeshCentral für ${r.missing.slice(0, 3).join(", ")} — erneuter Versuch in ${MISSING_RETRY_HOURS} h`);
  return r.errors;
}

// Sitzungsstart: Konto sicherstellen, Recht eintragen, MeshCentral die Vereinigung der gültigen
// Modi setzen. Rückgabe: mesh_user. Scheitert MeshCentral (auch Zeitüberschreitung — dann weiß
// niemand, ob das Recht dort ankam), wird das Recht sofort entzogen, MeshCentral zurückgesetzt
// (bzw. vom Aufräumlauf nachgezogen) und der Fehler weitergereicht — nie Rückfall aufs Dienstkonto.
// verify (optional, Kundenkreis): async (c, meshUser) — läuft im selben Steuerkanal nach ensureUser
// (vor jedem Recht) und nach dem Setzen; wirft es, gilt wie oben: Recht sofort zurück, Fehler weiter.
// share (Kundenkreis, Auftrag kke-fern2): statt des Technikerbenutzers der Freigabe-Benutzer `user//s-…`,
// und nach dem Recht legt doku in dessen Steuerkanal eine Gerätefreigabe für genau diesen Knoten und Modus
// bis zum Ende des Rechts an. Rückgabe dann zusätzlich shareCookie (das `c` der Freigabeseite); gespeichert
// werden nur publicid und SHA-256 des `c` (die Schranke vergleicht den Hash).
async function openGrant(db, mesh, { identity, agent, mode, sessionId, actor, verify = null, share = false }) {
  const meshUser = (share ? shareUserFor : meshUserFor)(identity && identity.uid);
  if (!meshUser) throw new GrantError("Keine Authentik-Kennung in der Anfrage — die Fernsteuerung braucht eine SSO-Anmeldung.", 403);
  if (!agent || !agent.mesh_node_id) throw new GrantError("Auf diesem Gerät ist die Fernsteuerung noch nicht eingerichtet.", 409);
  await rememberUser(db, meshUser, identity);
  const grant = (await db.query(
    `INSERT INTO rmm_remote_grants (session_id, agent_id, mesh_user, node_id, mode, granted_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7)) RETURNING id, expires_at`,
    [sessionId || null, agent.id, meshUser, agent.mesh_node_id, mode, actor || "", GRANT_MINUTES]
  )).rows[0];
  let created = null;
  try {
    await mesh.withSession(async (c) => {
      await c.ensureUser(meshUser, identity.name || identity.username || identity.email);
      if (verify) await verify(c, meshUser);
      await syncPair(db, c, meshUser, agent.mesh_node_id);
      if (verify) await verify(c, meshUser);
    });
    if (share) {
      // Befund 5 (dritte Runde): eine frühere Freigabe derselben Person auf diesem Gerät, deren Löschen
      // MeshCentral nicht bestätigt hat, zuerst löschen — mit dem neuen Link würden ihre (bis zu 60 min alten)
      // Relay-Cookies sonst wieder gelten.
      const stale = (await db.query(
        `SELECT id, mesh_user, node_id, agent_id, share_public_id FROM rmm_remote_grants
          WHERE share_public_id IS NOT NULL AND share_removed_at IS NULL AND revoked_at IS NOT NULL AND mesh_user = $1 AND node_id = $2`,
        [meshUser, agent.mesh_node_id])).rows;
      if (stale.length) {
        const r = await removeShares(db, mesh, stale);
        if (r.failedIds.length) throw new GrantError("Eine frühere Gerätefreigabe auf diesem Gerät ließ sich noch nicht löschen — bitte in einer Minute erneut versuchen.", 409);
      }
      await mesh.withSession(async (c) => {
        created = await c.createShare({
          nodeId: agent.mesh_node_id, mode, guestName: identity.name || identity.username || identity.email,
          start: Date.now(), end: new Date(grant.expires_at).getTime(),
        });
      }, { as: meshUser });
      await db.query(`UPDATE rmm_remote_grants SET share_public_id = $2, share_cookie_sha256 = $3 WHERE id = $1`,
        [grant.id, created.publicId, shareHash(created.cookie)]);
    }
  } catch (err) {
    console.error(`Fernsteuerung: Recht für ${meshUser} auf ${agent.mesh_node_id} nicht gesetzt —`, err.message);
    // Eine schon angelegte Freigabe zuerst löschen (solange der Link noch gilt), dann das Recht.
    if (created) {
      await mesh.withSession((c) => c.removeShare(agent.mesh_node_id, created.publicId), { as: meshUser }).catch(() => {});
    }
    await db.query(
      `UPDATE rmm_remote_grants SET revoked_at = now(), revoke_reason = 'fehler', mesh_synced = false WHERE id = $1`, [grant.id]
    ).catch(() => {});
    await syncPending(db, mesh, { pairs: [{ meshUser, nodeId: agent.mesh_node_id }] }).catch(() => {});
    throw err;
  }
  return { meshUser, grantId: grant.id, expiresAt: grant.expires_at, ...(created ? { shareCookie: created.cookie } : {}) };
}

function shareHash(cookie) {
  return crypto.createHash("sha256").update(String(cookie), "utf8").digest("hex");
}

// Gerätefreigaben entzogener Rechte löschen — VOR dem Zurücksetzen des Links, denn removeDeviceShare
// verlangt das Recht am Knoten. MeshCentral schließt dabei die offenen Verbindungen der Freigabe sofort.
// Dritte Runde (Review kke-fern2, Befund 5): scheitert es im Kanal des Freigabe-Benutzers, versucht es das
// Dienstkonto (meshuser.js removeDeviceShare Z. 4595: mit vollen Rechten an der Gerätegruppe ohne weitere
// Prüfung). Bestätigt → share_removed_at; sonst share_remove_failures + 1, und retryShareRemovals versucht es
// jede Minute wieder. Liefert { errors, failedAgents, removedIds, failedIds } — failedAgents: Agenten, deren
// Freigabe sich nicht löschen ließ (dort trennt REMOTE_RESET).
const SHARE_REMOVE_ALERT = 5;

async function removeShares(db, mesh, rows) {
  const out = { errors: [], failedAgents: [], removedIds: [], failedIds: [] };
  const byUser = new Map();
  for (const r of rows) {
    if (!r.share_public_id || !isShareUser(r.mesh_user)) continue;
    if (!byUser.has(r.mesh_user)) byUser.set(r.mesh_user, []);
    byUser.get(r.mesh_user).push(r);
  }
  const left = [];
  const firstError = new Map();
  for (const [meshUser, list] of byUser) {
    try {
      await mesh.withSession(async (c) => {
        for (const r of list) {
          try {
            await c.removeShare(r.node_id, r.share_public_id);
            out.removedIds.push(r.id);
          } catch (err) {
            left.push(r);
            firstError.set(r, err);
          }
        }
      }, { as: meshUser });
    } catch (err) {
      for (const r of list) if (!out.removedIds.includes(r.id) && !left.includes(r)) { left.push(r); firstError.set(r, err); }
    }
  }
  if (left.length) {
    // Zweiter Weg: Dienstkonto. Scheitert schon der Kanal, gelten alle übrigen als gescheitert.
    const failed = new Map();
    try {
      await mesh.withSession(async (c) => {
        for (const r of left) {
          try {
            await c.removeShare(r.node_id, r.share_public_id);
            out.removedIds.push(r.id);
          } catch (err) {
            failed.set(r, err);
          }
        }
      });
    } catch (err) {
      for (const r of left) if (!out.removedIds.includes(r.id)) failed.set(r, err);
    }
    for (const [r, err] of failed) {
      out.errors.push(`Freigabe auf ${await pairLabel(db, r.mesh_user, r.node_id)}: ${reasonOf(firstError.get(r) || err)}`);
      if (r.agent_id) out.failedAgents.push(Number(r.agent_id));
      if (r.id != null) out.failedIds.push(r.id);
    }
  }
  const ids = (list) => list.filter((id) => id != null);
  if (ids(out.removedIds).length) {
    await db.query(`UPDATE rmm_remote_grants SET share_removed_at = now() WHERE id = ANY($1::bigint[])`, [ids(out.removedIds)]);
  }
  if (out.failedIds.length) {
    await db.query(`UPDATE rmm_remote_grants SET share_remove_failures = share_remove_failures + 1 WHERE id = ANY($1::bigint[])`, [out.failedIds]);
  }
  return out;
}

// Minütlich (watchShares): Freigaben entzogener Rechte, deren Löschen MeshCentral noch nicht bestätigt hat.
// Nach dem Ende der Freigabe nicht mehr (MeshCentral beendet ihre Relays dann selbst, meshrelay.js
// setExpireTimer; ein neues Relay lehnt cookie.expire ab). Beim SHARE_REMOVE_ALERT-ten Fehlversuch ein Eintrag
// im Verlauf; der Befund „nicht abgleichbar“ (central-customers.js) zeigt das Gerät, bis es gelingt.
async function retryShareRemovals(db, mesh, { logAudit = null } = {}) {
  const { rows } = await db.query(
    `SELECT g.id, g.mesh_user, g.node_id, g.agent_id, g.share_public_id, g.share_remove_failures
       FROM rmm_remote_grants g
      WHERE g.share_public_id IS NOT NULL AND g.share_removed_at IS NULL AND g.revoked_at IS NOT NULL
        AND g.expires_at > now()
      ORDER BY g.id LIMIT 50`);
  if (!rows.length) return { removed: 0, failed: 0, errors: [] };
  const r = await removeShares(db, mesh, rows);
  for (const row of rows) {
    if (!r.failedIds.includes(row.id) || Number(row.share_remove_failures || 0) + 1 !== SHARE_REMOVE_ALERT) continue;
    const label = await pairLabel(db, row.mesh_user, row.node_id);
    console.error(`Fernsteuerung: Gerätefreigabe auf ${label} ließ sich ${SHARE_REMOVE_ALERT}-mal nicht löschen — nächster Versuch in einer Minute`);
    if (logAudit) {
      await logAudit(db, {
        entityType: "rmm_remote_grants", entityName: label, action: "mesh-share-stuck", actor: "Aufräumlauf",
        detail: `Gerätefreigabe (Fernsteuerung im Kundenkreis) ließ sich ${SHARE_REMOVE_ALERT}-mal nicht löschen; der Link ist entzogen, doku versucht es jede Minute weiter. Bleibt es dabei: Freigabe in MeshCentral am Gerät von Hand löschen.`,
      }).catch(() => {});
    }
  }
  return { removed: r.removedIds.length, failed: r.failedIds.length, errors: r.errors };
}

// Rechte zurücknehmen. `filter`: { meshUser } | { nodeId } | { grantIds } | { expired: true } |
// { agentIds, modes? } (Notaus/Quarantäne, revokeForLock). Der Wunsch steht sofort in der
// Datenbank; als entzogen gilt er erst, wenn MeshCentral den neuen Stand bestätigt (mesh_synced).
// endSessions: offene Sitzungen trennen (MeshCentral-Multiplexer, falls an, und REMOTE_RESET über
// den Haken für jedes Gerät, auf dem zu diesem Filter eine Sitzung offen sein kann).
async function revokeGrants(db, mesh, { filter, reason, actor = "", endSessions = false }) {
  let where;
  let params;
  if (filter && filter.meshUser) { where = "mesh_user = $1"; params = [filter.meshUser]; }
  else if (filter && filter.nodeId) { where = "node_id = $1"; params = [filter.nodeId]; }
  else if (filter && Array.isArray(filter.grantIds)) { where = "id = ANY($1::bigint[])"; params = [filter.grantIds]; }
  else if (filter && filter.expired) { where = "expires_at <= now()"; params = []; }
  else if (filter && filter.shareUsers) { where = "mesh_user LIKE 'user//s-%'"; params = []; }
  else if (filter && Array.isArray(filter.agentIds)) {
    where = "agent_id = ANY($1::int[]) AND mode = ANY($2::text[])";
    params = [filter.agentIds, Array.isArray(filter.modes) && filter.modes.length ? filter.modes : ["desktop", "terminal", "files"]];
  }
  else throw new Error("revokeGrants: Filter fehlt");
  const { rows } = await db.query(
    `UPDATE rmm_remote_grants SET revoked_at = now(), revoked_by = $${params.length + 1}, revoke_reason = $${params.length + 2}, mesh_synced = false
      WHERE revoked_at IS NULL AND ${where}
      RETURNING id, session_id, mesh_user, node_id, agent_id, share_public_id`,
    [...params, actor, reason]
  );
  // Gerätefreigaben (Kundenkreis) zuerst: ihr Löschen trennt deren offene Verbindungen sofort.
  const shares = await removeShares(db, mesh, rows);
  const pairs = new Map();
  for (const r of rows) pairs.set(`${r.mesh_user}\n${r.node_id}`, { meshUser: r.mesh_user, nodeId: r.node_id });
  // Auch früher Unbestätigtes desselben Filters gleich mit nachziehen.
  if (filter.meshUser || filter.nodeId) {
    const more = (await db.query(
      `SELECT DISTINCT mesh_user, node_id FROM rmm_remote_grants WHERE NOT mesh_synced AND ${where}`, params)).rows;
    for (const r of more) pairs.set(`${r.mesh_user}\n${r.node_id}`, { meshUser: r.mesh_user, nodeId: r.node_id });
  }
  const errors = shares.errors.concat(pairs.size ? await syncPending(db, mesh, { pairs: [...pairs.values()], endSessions }) : []);
  await closeSessionsWithoutGrants(db, rows.map((r) => r.session_id).filter(Boolean));
  const confirmed = rows.length ? (await db.query(
    `SELECT count(*)::int AS n FROM rmm_remote_grants WHERE id = ANY($1::bigint[]) AND mesh_synced`, [rows.map((r) => r.id)])).rows[0].n : 0;
  // Unabhängig davon, ob MeshCentral den Entzug bestätigt hat: das Trennen läuft über den Agenten.
  // Ließ sich eine Freigabe nicht löschen, trennt der Agent auch ohne endSessions (ihr Relay liefe sonst
  // bis zum Ende der Freigabe weiter). Beim Ablauf nicht: dort hat MeshCentral das Relay schon beendet
  // (cookie.expire = Ende der Freigabe, meshrelay.js setExpireTimer).
  const forced = filter.expired ? [] : shares.failedAgents;
  let reset = 0;
  if ((endSessions || forced.length) && sessionReset) {
    try {
      const ids = endSessions ? await agentsToReset(db, filter, rows) : [];
      for (const id of forced) if (!ids.includes(id)) ids.push(id);
      if (ids.length) reset = (await sessionReset(db, ids, { actor, reason })) || 0;
    } catch (err) {
      errors.push(`Sitzungen trennen: ${err.message}`);
    }
  }
  return { revoked: confirmed, requested: rows.length, pairs: pairs.size, errors, reset };
}

// Geräte, auf denen zu diesem Filter eine Sitzung offen sein kann: die der eben entzogenen Rechte,
// dazu je nach Filter das Gerät selbst (nodeId, agentIds) bzw. die Geräte, auf denen der Benutzer
// in den letzten RECENT_SESSION_HOURS eine Sitzung geöffnet hat (meshUser, z. B. Offboarding).
async function agentsToReset(db, filter, rows) {
  const ids = new Set(rows.map((r) => Number(r.agent_id)).filter(Boolean));
  let extra = [];
  if (filter.meshUser) {
    extra = (await db.query(
      `SELECT DISTINCT agent_id FROM rmm_remote_sessions
        WHERE mesh_user = $1 AND agent_id IS NOT NULL AND opened_at > now() - make_interval(hours => $2)`,
      [filter.meshUser, RECENT_SESSION_HOURS])).rows.map((r) => r.agent_id);
  } else if (filter.nodeId) {
    extra = (await db.query(`SELECT id FROM rmm_agents WHERE mesh_node_id = $1`, [filter.nodeId])).rows.map((r) => r.id);
  } else if (Array.isArray(filter.agentIds) && filter.agentIds.length) {
    // Nur Agenten mit einer Sitzung der letzten RECENT_SESSION_HOURS in genau diesen Modi — ein
    // Agent ohne entzogenes Recht und ohne solche Sitzung hat nichts zu trennen (Review 2026-10-01).
    const modes = Array.isArray(filter.modes) && filter.modes.length ? filter.modes : ["desktop", "terminal", "files"];
    extra = (await db.query(
      `SELECT DISTINCT agent_id FROM rmm_remote_sessions
        WHERE agent_id = ANY($1::int[]) AND mode = ANY($2::text[]) AND opened_at > now() - make_interval(hours => $3)`,
      [filter.agentIds, modes, RECENT_SESSION_HOURS])).rows.map((r) => r.agent_id);
  }
  for (const id of extra) if (Number(id)) ids.add(Number(id));
  return [...ids];
}

// Notaus umgelegt bzw. Agent in Quarantäne gestellt (Re-Audit R1, N12): laufende Rechte der
// betroffenen Agenten entziehen und offene Sitzungen trennen. level "all" (Notaus „alles",
// Quarantäne): alle Modi; "scripts" (Notaus „Skripte und Automatik"): Konsole und Dateien — das
// Trennen beendet dort auch einen offenen Bildschirm (der Neustart des Mesh-Agenten trifft alles),
// der Bildschirm lässt sich mit dem weiter gültigen Recht sofort neu öffnen.
// Betroffen sind Agenten mit gültigem Recht ODER einer Sitzung der letzten RECENT_SESSION_HOURS in
// diesen Modi: eine offene Sitzung überdauert den Ablauf ihres Rechts.
// scope: global | customer | location | device | agent, id dazu. Eine neue Sitzung prüft danach
// remote-routes.js sessionRefusal (auf gesperrten Geräten nur Desktop mit rmm.incident).
async function revokeForLock(db, mesh, { scope, id = null, level = "all", reason, actor = "" }) {
  const col = { customer: "customer_id", location: "location_id", device: "general_device_id", agent: "id" }[scope];
  if (scope !== "global" && !col) throw new Error("revokeForLock: unbekannte Ebene");
  const modes = level === "all" ? ["desktop", "terminal", "files"] : ["terminal", "files"];
  const { rows } = await db.query(
    `SELECT a.id FROM rmm_agents a
      WHERE ${col ? `a.${col} = $3 AND ` : ""}(
        EXISTS (SELECT 1 FROM rmm_remote_grants g
                 WHERE g.agent_id = a.id AND g.revoked_at IS NULL AND g.expires_at > now() AND g.mode = ANY($1::text[]))
        OR EXISTS (SELECT 1 FROM rmm_remote_sessions s
                    WHERE s.agent_id = a.id AND s.mode = ANY($1::text[]) AND s.opened_at > now() - make_interval(hours => $2)))`,
    col ? [modes, RECENT_SESSION_HOURS, id] : [modes, RECENT_SESSION_HOURS]);
  if (!rows.length) return { revoked: 0, requested: 0, pairs: 0, errors: [], reset: 0 };
  return revokeGrants(db, mesh, { filter: { agentIds: rows.map((r) => r.id), modes }, reason, actor, endSessions: true });
}

// Eine Sitzung gilt als beendet, sobald keins ihrer Rechte mehr (möglicherweise) gilt.
async function closeSessionsWithoutGrants(db, sessionIds = null) {
  await db.query(
    `UPDATE rmm_remote_sessions s SET closed_at = now()
      WHERE s.closed_at IS NULL AND ($1::bigint[] IS NULL OR s.id = ANY($1::bigint[]))
        AND EXISTS (SELECT 1 FROM rmm_remote_grants g WHERE g.session_id = s.id)
        AND NOT EXISTS (SELECT 1 FROM rmm_remote_grants g WHERE g.session_id = s.id AND ${LIVE_SQL})`,
    [sessionIds ? [...new Set(sessionIds)] : null]
  );
}

// Konto ganz entfernen: erst Rechte + Desktop-Sitzungen, dann der Benutzer selbst (MeshCentral
// entfernt dabei alle Geräte-Verknüpfungen und trennt seine Web-Sitzungen). Bleibt MeshCentral
// stumm, bleibt deleted_at leer und der Aufräumlauf versucht es wieder.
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
    console.error(`Fernsteuerung: MeshCentral-Benutzer ${meshUser} nicht gelöscht —`, err.message);
  }
  if (deleted) {
    await db.query(`UPDATE rmm_remote_grants SET mesh_synced = true WHERE mesh_user = $1 AND revoked_at IS NOT NULL`, [meshUser]);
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

// Kundenkreis (P7): ein Recht gilt bis zu GRANT_MINUTES. Wird der Kreis des Technikers in der
// Zeit enger, nimmt der Aufräumlauf Rechte auf Geräte außerhalb zurück (ohne laufende Sitzungen zu
// trennen — wie beim Ablauf; neu verbinden geht nicht mehr). scopeFor(username, uid) → Scope; wirft
// es (settings nicht erreichbar bei SCOPE_ENFORCE=on), bleibt der Benutzer diesen Lauf unangetastet.
// Im Probebetrieb meldet scope.has, was on entziehen würde, und entzieht nichts.
// Zweite Runde (Review kke-fern, Befund 2): ein Knoten liegt im Kreis nur, wenn ALLE Agenten mit diesem
// Knoten (und der Agent des Rechts) bei Kunden im Kreis sind — wie die Schranke rechnet. Befund 3: bei
// SCOPE_REMOTE=on werden außerdem Sitzungen der letzten RECENT_SESSION_HOURS auf Geräten außerhalb getrennt,
// auch wenn ihr Recht schon abgelaufen ist (eine Sitzung überdauert den Ablauf); je Sitzung nur einmal
// (scope_reset_at). onlyShare: nur Freigabe-Benutzer (minütlicher Lauf, watchShares).
const NODE_CUSTOMERS_SQL = (agentCol, nodeCol) =>
  `ARRAY(SELECT o.customer_id FROM rmm_agents o WHERE o.id = ${agentCol} OR (${nodeCol} <> '' AND o.mesh_node_id = ${nodeCol}))`;

function outsideScope(sc, customers) {
  const list = Array.isArray(customers) ? customers : [];
  if (!list.length) return !sc.has(null); // Gerät ohne Agent in doku: nur Unbeschränkte
  return list.some((c) => !sc.has(c));
}

async function revokeOutsideScope(db, mesh, scopeFor, { onlyShare = false } = {}) {
  const only = onlyShare ? "AND g.mesh_user LIKE 'user//s-%'" : "";
  const { rows } = await db.query(
    `SELECT g.id, g.mesh_user, ${NODE_CUSTOMERS_SQL("g.agent_id", "g.node_id")} AS customers, u.username, u.authentik_uid
       FROM rmm_remote_grants g
       JOIN rmm_mesh_users u ON u.mesh_user = g.mesh_user
      WHERE g.revoked_at IS NULL AND g.expires_at > now() ${only}`);
  const endSessions = require("./remote-scope").enabled();
  const sessions = endSessions ? (await db.query(
    `SELECT s.id, s.agent_id, s.mesh_user, ${NODE_CUSTOMERS_SQL("s.agent_id", "a.mesh_node_id")} AS customers, u.username, u.authentik_uid
       FROM rmm_remote_sessions s
       JOIN rmm_agents a ON a.id = s.agent_id
       JOIN rmm_mesh_users u ON u.mesh_user = s.mesh_user
      WHERE s.opened_at > now() - make_interval(hours => $1) AND s.scope_reset_at IS NULL
        ${onlyShare ? "AND s.mesh_user LIKE 'user//s-%'" : ""}`, [RECENT_SESSION_HOURS])).rows : [];
  const byUser = new Map();
  const entry = (r) => {
    if (!byUser.has(r.mesh_user)) byUser.set(r.mesh_user, { username: r.username, uid: r.authentik_uid, grants: [], sessions: [] });
    return byUser.get(r.mesh_user);
  };
  for (const r of rows) entry(r).grants.push(r);
  for (const s of sessions) entry(s).sessions.push(s);
  const grantIds = [];
  const resetSessions = [];
  const errors = [];
  for (const [meshUser, u] of byUser) {
    if (!u.username) continue; // ohne Namen kein Kreis zu rechnen (Konto aus der Zeit vor der Namensspalte)
    let sc;
    try {
      sc = await scopeFor(u.username || "", u.uid || undefined);
    } catch (err) {
      errors.push(`Kundenkreis für ${meshUser} nicht ermittelt: ${reasonOf(err)}`);
      continue;
    }
    if (!sc) continue; // Kundenkreis aus (off): nichts zu entziehen
    for (const g of u.grants) if (outsideScope(sc, g.customers)) grantIds.push(g.id);
    for (const s of u.sessions) if (outsideScope(sc, s.customers)) resetSessions.push(s);
  }
  let requested = 0;
  // SCOPE_REMOTE=on (Auftrag kke-fern): Beschränkte steuern fern — wer aus dem Kreis fällt, wird dann
  // auch getrennt (Freigabe gelöscht, REMOTE_RESET), nicht nur am Neuverbinden gehindert. Bei off wie bisher.
  if (grantIds.length) {
    const r = await revokeGrants(db, mesh, { filter: { grantIds }, reason: "kundenkreis", actor: "Aufräumlauf", endSessions });
    requested = r.requested;
    errors.push(...(r.errors || []));
  }
  if (resetSessions.length && sessionReset) {
    try {
      await sessionReset(db, [...new Set(resetSessions.map((s) => Number(s.agent_id)))], { actor: "Aufräumlauf", reason: "kundenkreis" });
      await db.query(`UPDATE rmm_remote_sessions SET scope_reset_at = now() WHERE id = ANY($1::bigint[])`, [resetSessions.map((s) => s.id)]);
    } catch (err) {
      errors.push(`Sitzungen außerhalb des Kundenkreises trennen: ${reasonOf(err)}`);
    }
  }
  return { requested, reset: resetSessions.length, errors };
}

// Minütlicher Lauf für Gerätefreigaben (Review kke-fern, Befunde 4 und 8): bei SCOPE_REMOTE ≠ on alle
// gültigen Freigaben entziehen und trennen (Notbremse); bei on Freigaben auf Geräten außerhalb des heutigen
// Kreises (Kreis aus settings ≤ 60 s alt, Gerät nach Umbuchung) sofort statt erst im Fünf-Minuten-Lauf.
// Ohne gültige Freigabe nur eine Zählabfrage.
// Dritte Runde: zusätzlich
//   - Befund 5: unbestätigt gelöschte Freigaben erneut löschen (retryShareRemovals);
//   - Befund 6: scopeError (settings nicht erreichbar) länger als UNCHECKABLE_MS seit scopeOkAt (letzter
//     geprüfter Kreis) → alle Freigaben (= Freigaben beschränkter Konten, nur sie haben s-Benutzer)
//     entziehen und trennen, Verlauf „Kundenkreis nicht prüfbar“. Die Schranke ist dann ohnehin zu.
//   - Befund 4: dropRestrictedTechUsers (nur bei SCOPE_ENFORCE=on, unabhängig von SCOPE_REMOTE).
const UNCHECKABLE_MS = 5 * 60 * 1000;

async function watchShares(db, mesh, scopeFor, { scopeError = null, scopeOkAt = null, logAudit = null, now = Date.now(), drop = {} } = {}) {
  const out = { requested: 0, reset: 0, errors: [], removed: 0, dropped: [] };
  const retry = await retryShareRemovals(db, mesh, { logAudit });
  out.removed = retry.removed;
  out.errors.push(...retry.errors);
  const live = (await db.query(
    `SELECT count(*)::int AS n FROM rmm_remote_grants
      WHERE mesh_user LIKE 'user//s-%' AND revoked_at IS NULL AND expires_at > now()`)).rows[0].n;
  if (live) {
    let r = null;
    if (!require("./remote-scope").enabled()) {
      r = await revokeGrants(db, mesh, { filter: { shareUsers: true }, reason: "schalter-aus", actor: "Aufräumlauf", endSessions: true });
    } else if (scopeError) {
      const since = scopeOkAt == null ? 0 : now - scopeOkAt;
      if (since > UNCHECKABLE_MS) {
        r = await revokeGrants(db, mesh, { filter: { shareUsers: true }, reason: "kreis-unpruefbar", actor: "Aufräumlauf", endSessions: true });
        if (r.requested && logAudit) {
          await logAudit(db, {
            entityType: "rmm_remote_grants", entityName: "Fernsteuerung (Gerätefreigaben)", action: "mesh-share-uncheckable", actor: "Aufräumlauf",
            detail: `Kundenkreis nicht prüfbar (settings seit über ${Math.round(UNCHECKABLE_MS / 60000)} Minuten nicht erreichbar): ${r.requested} Gerätefreigabe(n) von Konten mit Kundenbeschränkung entzogen und getrennt`,
          }).catch(() => {});
        }
      } else {
        out.errors.push(`Kundenkreis nicht prüfbar (${reasonOf(scopeError)}) — Freigaben bleiben höchstens ${Math.round(UNCHECKABLE_MS / 60000)} Minuten, die Schranke ist zu`);
      }
    } else if (scopeFor) {
      r = await revokeOutsideScope(db, mesh, scopeFor, { onlyShare: true });
    }
    if (r) {
      out.requested = r.requested;
      out.reset = r.reset || 0;
      out.errors.push(...(r.errors || []));
    }
  }
  if (scopeFor && !scopeError) {
    const d = await dropRestrictedTechUsers(db, mesh, scopeFor, { ...drop, logAudit });
    out.dropped = d.deleted;
    out.errors.push(...d.errors);
  }
  return out;
}

// Befund 4 (dritte Runde): bei SCOPE_ENFORCE=on hat ein beschränktes Konto keinen Technikerbenutzer
// `user//t-…`. Wurde es erst nach dem Öffnen der MeshCentral-Oberfläche beschränkt, prüft MeshCentral den
// offenen Steuerkanal nie neu (webserver.js Z. 7599–7631 nur beim Aufbau); schließen kann ihn nur das Löschen
// des Benutzers (meshuser.js deleteuser → DispatchEvent close, Z. 1389). Der Benutzer entsteht neu
// (openGrant/ensureUser), sobald das Konto wieder unbeschränkt eine Sitzung startet.
//
// Vierte Runde (Review kke-fern3):
//   - Befund 3: gelöscht wird nur, wenn settings das Konto in einer VOLLSTÄNDIGEN, FRISCHEN Auskunft
//     ausdrücklich als beschränkt meldet (stack-perms: source ≠ gesperrt, kein scopeFallback, keine Antwort aus
//     dem Zwischenspeicher nach einem Fehler, scopeHealth ok) — und das in DROP_STREAK Läufen hintereinander
//     (die Folge liegt im Speicher: der erste Lauf nach dem Start von doku löscht nie). Rückfall „beschränkt,
//     leer“, Teilantwort, Störung: nichts löschen, nichts trennen, Folge von vorn (die Schranke ist dann zu).
//   - Befund 2: Rechte entziehen und Geräte trennen nur beim ERSTEN Versuch (Marke scope_drop_at, vor dem
//     Löschen gesetzt). Scheitert deleteuser, wiederholt der Lauf nur das Löschen; beim DROP_ALERT-ten
//     Fehlversuch Verlauf „nicht abgleichbar“, danach still einmal je Stunde.
//   - Befund 4: die Entscheidung der Schranke gewinnt (gate_verdict, remote-scope.js noteGateVerdict): hat sie
//     dem Konto in den letzten GATE_WINS_MS eine unbeschränkte Sitzung erlaubt, wird nie gelöscht; hat sie es
//     zuletzt (≤ GATE_RESTRICTED_MS) als beschränkt behandelt, gilt es auch hier als beschränkt, selbst wenn
//     das Verzeichnis es als Superuser führt (Superuser ohne Gruppe admins).
const DROP_STREAK = 2;
const DROP_ALERT = 5;
const DROP_QUIET_MS = 60 * 60 * 1000;
const GATE_WINS_MS = 10 * 60 * 1000;
const GATE_RESTRICTED_MS = 24 * 60 * 60 * 1000;
const dropStreak = new Map();

function freshRestricted(answer) {
  return Boolean(answer && answer.source !== "gesperrt" && !answer.scopeFallback && !answer.cachedAt
    && answer.scope && answer.scope.mode === "beschraenkt");
}

async function dropRestrictedTechUsers(db, mesh, scopeFor, {
  logAudit = null, answerFor = null, health = null, streak = dropStreak, now = Date.now(),
} = {}) {
  const out = { deleted: [], errors: [] };
  if (require("@emha/stack-core/stack-scope").scopeEnforce() !== "on" || !scopeFor) return out;
  // Offene Trenn-Aufträge früherer Läufe (auch schon gelöschter Benutzer) — unabhängig von settings.
  const pend = await retryTechResets(db, { logAudit, now });
  out.errors.push(...pend.errors);
  const perms = require("@emha/stack-core/stack-perms");
  const h = (health || perms.scopeHealth)();
  if (!h || h.state !== "ok") {
    streak.clear();
    return out;
  }
  const ask = answerFor || perms.permissionsFor;
  const { rows } = await db.query(
    `SELECT mesh_user, username, authentik_uid, display_name, scope_drop_at, scope_drop_failures, gate_verdict, gate_verdict_at
       FROM rmm_mesh_users
      WHERE deleted_at IS NULL AND mesh_user LIKE 'user//t-%'`);
  const age = (t) => (t ? now - new Date(t).getTime() : Infinity);
  for (const u of rows) {
    if (!u.username) continue; // ohne Namen kein Kreis (wie revokeOutsideScope)
    if (u.gate_verdict === "unbeschraenkt" && age(u.gate_verdict_at) < GATE_WINS_MS) { streak.delete(u.mesh_user); continue; }
    let sc;
    try {
      sc = await scopeFor(u.username, u.authentik_uid || undefined);
    } catch (err) {
      streak.delete(u.mesh_user);
      out.errors.push(`Kundenkreis für ${u.mesh_user} nicht ermittelt: ${reasonOf(err)}`);
      continue;
    }
    if (!sc) { streak.delete(u.mesh_user); continue; }
    const gateRestricted = u.gate_verdict === "beschraenkt" && age(u.gate_verdict_at) < GATE_RESTRICTED_MS;
    if (!gateRestricted && require("./rmm-scope").unrestricted(sc, "fernsteuerung-techniker")) { streak.delete(u.mesh_user); continue; }
    let answer = null;
    try {
      answer = await ask(u.username, u.authentik_uid || undefined);
    } catch {
      answer = null;
    }
    if (!freshRestricted(answer)) { streak.delete(u.mesh_user); continue; }
    const n = (streak.get(u.mesh_user) || 0) + 1;
    streak.set(u.mesh_user, n);
    if (n < DROP_STREAK) continue;
    const failures = Number(u.scope_drop_failures) || 0;
    const first = !u.scope_drop_at;
    if (!first && failures >= DROP_ALERT && age(u.scope_drop_at) < DROP_QUIET_MS) continue; // Ruhe
    const r = await dropTechUser(db, mesh, u, { first, failures, logAudit });
    out.errors.push(...r.errors);
    if (r.deleted) {
      out.deleted.push(u.mesh_user);
      streak.delete(u.mesh_user);
    }
  }
  return out;
}

// Trenn-Aufträge (rmm_mesh_user_resets, Nachprüfung Review 3, Befund 5). Je (Benutzer, Gerät):
//   Befehl meldet success/warning                → bestätigt, nie wieder;
//   Befehl wartet/läuft (queued, delivered, …)   → warten;
//   kein Befehl, fehlgeschlagen/abgelaufen/abgelehnt → neuer Versuch, frühestens RESET_RETRY_MS nach dem letzten,
//                                                    höchstens RESET_MAX Befehle; danach Verlauf „Sitzung nicht
//                                                    trennbar“ (Gerät), Logzeile „nicht abgleichbar“, Ruhe.
// Als angefordert zählt ein Versuch erst, wenn der Befehl angelegt ist; wirft das Anlegen (Abbruch), zählt er nicht.
// resetSessions (remote-routes.js) legt für denselben Anlass binnen einer Stunde keinen zweiten Befehl an.
const RESET_MAX = 3;
const RESET_RETRY_MS = 60 * 60 * 1000;
const RESET_DONE = ["success", "warning"];
const RESET_WAIT = ["awaiting_signature", "held", "queued", "delivered", "running"];

async function retryTechResets(db, { meshUser = null, logAudit = null, now = Date.now() } = {}) {
  const out = { sent: 0, confirmed: 0, gaveUp: 0, errors: [] };
  const { rows } = await db.query(
    `SELECT r.mesh_user, r.agent_id, r.attempts, r.last_at, r.command_id, c.status, a.hostname, a.customer_id, a.general_device_id
       FROM rmm_mesh_user_resets r
       LEFT JOIN rmm_commands c ON c.id = r.command_id
       LEFT JOIN rmm_agents a ON a.id = r.agent_id
      WHERE r.confirmed_at IS NULL AND r.gave_up_at IS NULL AND ($1::text IS NULL OR r.mesh_user = $1)`,
    [meshUser]);
  for (const r of rows) {
    if (r.command_id && RESET_DONE.includes(r.status)) {
      await db.query(`UPDATE rmm_mesh_user_resets SET confirmed_at = now() WHERE mesh_user = $1 AND agent_id = $2`, [r.mesh_user, r.agent_id]);
      out.confirmed++;
      continue;
    }
    if (r.command_id && RESET_WAIT.includes(r.status)) continue;
    const attempts = Number(r.attempts) || 0;
    if (attempts >= RESET_MAX) {
      await db.query(`UPDATE rmm_mesh_user_resets SET gave_up_at = now() WHERE mesh_user = $1 AND agent_id = $2`, [r.mesh_user, r.agent_id]);
      out.gaveUp++;
      const device = r.hostname || `Agent ${r.agent_id}`;
      console.error(`Fernsteuerung: Sitzung von ${r.mesh_user} auf ${device} nach ${RESET_MAX} Versuchen nicht trennbar — nicht abgleichbar`);
      if (logAudit) {
        await logAudit(db, {
          customerId: r.customer_id || undefined, entityType: "rmm_remote_sessions", entityName: device, action: "mesh-reset-stuck",
          agentId: r.agent_id, deviceId: r.general_device_id || undefined, result: "error", actor: "Aufräumlauf",
          detail: `Sitzung nicht trennbar: ${device} (Konto mit Kundenbeschränkung, ${r.mesh_user}) — ${RESET_MAX} Trenn-Befehle ohne Erfolg, nicht abgleichbar. Fernsteuerung am Gerät von Hand beenden oder den Mesh-Agenten neu starten.`,
        }).catch(() => {});
      }
      continue;
    }
    if (attempts > 0 && r.last_at && now - new Date(r.last_at).getTime() < RESET_RETRY_MS) continue;
    if (!sessionReset) continue;
    try {
      await sessionReset(db, [Number(r.agent_id)], { actor: "Aufräumlauf", reason: "kundenkreis-beschraenkt" });
    } catch (err) {
      out.errors.push(`Trennen auf Agent ${r.agent_id} nicht angefordert: ${reasonOf(err)}`);
      continue; // Abbruch: zählt nicht, der nächste Lauf versucht es
    }
    // Nur ein Befehl, der nicht älter ist als der Auftrag selbst: ein früheres Trennen desselben Geräts (anderes
    // Konto, gleiche Stunde) hat eine danach begonnene Sitzung nicht beendet und darf sie nicht „bestätigen“.
    const cmd = (await db.query(
      `SELECT id FROM rmm_commands WHERE agent_id = $1 AND type = 'REMOTE_RESET' AND created_at > $2
          AND created_at >= (SELECT created_at FROM rmm_mesh_user_resets WHERE mesh_user = $3 AND agent_id = $1)
        ORDER BY created_at DESC LIMIT 1`,
      [Number(r.agent_id), new Date(now - RESET_RETRY_MS), r.mesh_user])).rows[0];
    await db.query(
      `UPDATE rmm_mesh_user_resets SET attempts = attempts + 1, last_at = $3, command_id = $4 WHERE mesh_user = $1 AND agent_id = $2`,
      [r.mesh_user, r.agent_id, new Date(now), cmd ? cmd.id : null]);
    out.sent++;
  }
  return out;
}

async function dropTechUser(db, mesh, u, { first, failures, logAudit }) {
  const out = { deleted: false, errors: [] };
  const reason = "kundenkreis-beschraenkt";
  // Beim ersten Versuch je Gerät einen Trenn-Auftrag anlegen (Nachprüfung Review 3, Befund 5): VOR der Marke,
  // damit ein Abbruch dazwischen im nächsten Lauf neu beginnt. Getrennt wird nur über retryTechResets — je
  // Gerät höchstens 3 Befehle, frühestens stündlich, bis der Agent Erfolg meldet.
  if (first) {
    const agents = await agentsToReset(db, { meshUser: u.mesh_user }, []);
    await db.query(`DELETE FROM rmm_mesh_user_resets WHERE mesh_user = $1`, [u.mesh_user]);
    if (agents.length) {
      await db.query(
        `INSERT INTO rmm_mesh_user_resets (mesh_user, agent_id) SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING`,
        [u.mesh_user, agents]);
    }
  }
  // Marke: Rechte sind entzogen und Trenn-Aufträge angelegt — Wiederholungen löschen nur noch den Benutzer.
  await db.query(`UPDATE rmm_mesh_users SET scope_drop_at = now() WHERE mesh_user = $1`, [u.mesh_user]);
  // Rechte entziehen, ohne selbst zu trennen (Review kke-fern3, Befund 2).
  const revoked = await revokeGrants(db, mesh, { filter: { meshUser: u.mesh_user }, reason, actor: "Aufräumlauf", endSessions: false });
  out.errors.push(...(revoked.errors || []));
  if (first) {
    const r = await retryTechResets(db, { meshUser: u.mesh_user, logAudit });
    out.errors.push(...r.errors);
  }
  let error = "";
  try {
    await mesh.withSession(async (c) => { await c.deleteUser(u.mesh_user); });
  } catch (err) {
    error = reasonOf(err);
  }
  if (error) {
    await db.query(`UPDATE rmm_mesh_users SET scope_drop_failures = scope_drop_failures + 1 WHERE mesh_user = $1`, [u.mesh_user]);
    if (failures + 1 <= DROP_ALERT) out.errors.push(`Technikerbenutzer ${u.mesh_user} (Kundenbeschränkung) nicht gelöscht: ${error}`);
    if (failures + 1 === DROP_ALERT) {
      console.error(`Fernsteuerung: Technikerbenutzer ${u.mesh_user} (Kundenbeschränkung) ließ sich ${DROP_ALERT}-mal nicht löschen — nicht abgleichbar, weiter stündlich`);
      if (logAudit) {
        await logAudit(db, {
          entityType: "rmm_mesh_users", entityName: u.display_name || u.username || u.mesh_user, action: "mesh-user-stuck", actor: "Aufräumlauf",
          detail: `MeshCentral-Benutzer ${u.mesh_user} (Konto mit Kundenbeschränkung) nicht abgleichbar: ließ sich ${DROP_ALERT}-mal nicht löschen. Rechte sind entzogen, die Geräte einmal getrennt; doku versucht es stündlich weiter. Bleibt es dabei: Benutzer in MeshCentral von Hand löschen.`,
        }).catch(() => {});
      }
    }
    return out;
  }
  await db.query(`UPDATE rmm_remote_grants SET mesh_synced = true WHERE mesh_user = $1 AND revoked_at IS NOT NULL`, [u.mesh_user]);
  await db.query(
    `UPDATE rmm_mesh_users SET deleted_at = now(), deleted_by = $2, deleted_reason = $3 WHERE mesh_user = $1`,
    [u.mesh_user, "Aufräumlauf", reason]);
  await db.query(`UPDATE rmm_remote_sessions SET closed_at = now() WHERE mesh_user = $1 AND closed_at IS NULL`, [u.mesh_user]);
  out.deleted = true;
  if (logAudit) {
    await logAudit(db, {
      entityType: "rmm_mesh_users", entityName: u.display_name || u.username || u.mesh_user, action: "mesh-user-deleted", actor: "Aufräumlauf",
      detail: `MeshCentral-Benutzer ${u.mesh_user} gelöscht (Konto mit Kundenbeschränkung; offene MeshCentral-Oberfläche${first ? " und Sitzungen" : ""} getrennt)`,
    }).catch(() => {});
  }
  return out;
}

// Aufräumlauf. `directory`: null (settings nicht erreichbar → nur Ablauf, Nachziehen, Leerlauf)
// oder Liste {uid, active} aus settings (GET /api/internal/users). `scopeFor` (optional): siehe
// revokeOutsideScope.
async function cleanup(pool, mesh, { directory = null, logAudit = null, scopeFor = null } = {}) {
  const client = await pool.connect();
  const out = { expired: 0, retried: 0, outOfScope: 0, errors: [], deleted: [], missing: [], closed: [] };
  try {
    const got = (await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [CLEANUP_LOCK])).rows[0].ok;
    if (!got) return out;
    try {
      const exp = await revokeGrants(client, mesh, { filter: { expired: true }, reason: "abgelaufen", actor: "Aufräumlauf" });
      out.expired = exp.revoked;
      // Alles, was MeshCentral noch nicht bestätigt hat (frühere Fehler, Zeitüberschreitungen) — außer
      // Paaren ohne Knoten, deren Wartefrist noch läuft (Paket H1: einmal am Tag statt alle 5 Minuten).
      const pending = (await client.query(
        `SELECT count(DISTINCT (mesh_user, node_id))::int AS n FROM rmm_remote_grants
          WHERE NOT mesh_synced AND (mesh_retry_at IS NULL OR mesh_retry_at <= now())`)).rows[0].n;
      if (pending) {
        out.retried = pending;
        const r = await syncPendingDetailed(client, mesh);
        out.errors.push(...r.errors);
        out.missing.push(...r.missing);
        out.closed.push(...r.closed);
        await closeSessionsWithoutGrants(client);
        if (logAudit) {
          for (const label of r.closed) {
            await logAudit(client, {
              entityType: "rmm_remote_grants", entityName: label, action: "mesh-grant-closed", actor: "Aufräumlauf",
              detail: `Fernsteuerungs-Recht als entzogen abgeschlossen: MeshCentral kennt den Knoten seit ${MISSING_CLOSE_DAYS} Tagen nicht`,
            }).catch(() => {});
          }
        }
      }
      if (scopeFor) {
        const s = await revokeOutsideScope(client, mesh, scopeFor);
        out.outOfScope = s.requested;
        out.errors.push(...s.errors);
      }
      const { rows: users } = await client.query(
        `SELECT u.*, EXISTS (SELECT 1 FROM rmm_remote_grants g WHERE g.mesh_user = u.mesh_user AND ${LIVE_SQL}) AS busy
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
        } else if (r.error) {
          out.errors.push(`Konto ${u.mesh_user} (${reason}) nicht gelöscht: ${reasonOf(r.error)}`);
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
  identityOf, openGrant, revokeGrants, revokeOutsideScope, watchShares, retryShareRemovals, dropRestrictedTechUsers,
  SHARE_REMOVE_ALERT, UNCHECKABLE_MS, DROP_STREAK, DROP_ALERT, retryTechResets, RESET_MAX, shareHash, revokeForLock, deleteMeshUser, usersFor, cleanup, activeModes, syncPending,
  syncPendingDetailed, onSessionReset, agentsToReset, GrantError, GRANT_MINUTES, IDLE_DAYS, LIVE_SQL, RECENT_SESSION_HOURS,
  MISSING_RETRY_HOURS, MISSING_CLOSE_DAYS,
};
