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

const { rightsFor, meshUserFor, meshNodeId } = require("./mesh-control");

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
       last_used_at = now(), deleted_at = NULL, deleted_by = '', deleted_reason = ''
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
  await c.setDeviceRights(meshUser, nodeId, rightsFor(modes));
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
async function openGrant(db, mesh, { identity, agent, mode, sessionId, actor, verify = null }) {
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
    await mesh.withSession(async (c) => {
      await c.ensureUser(meshUser, identity.name || identity.username || identity.email);
      if (verify) await verify(c, meshUser);
      await syncPair(db, c, meshUser, agent.mesh_node_id);
      if (verify) await verify(c, meshUser);
    });
  } catch (err) {
    console.error(`Fernsteuerung: Recht für ${meshUser} auf ${agent.mesh_node_id} nicht gesetzt —`, err.message);
    await db.query(
      `UPDATE rmm_remote_grants SET revoked_at = now(), revoke_reason = 'fehler', mesh_synced = false WHERE id = $1`, [grant.id]
    ).catch(() => {});
    await syncPending(db, mesh, { pairs: [{ meshUser, nodeId: agent.mesh_node_id }] }).catch(() => {});
    throw err;
  }
  return { meshUser, grantId: grant.id, expiresAt: grant.expires_at };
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
  else if (filter && Array.isArray(filter.agentIds)) {
    where = "agent_id = ANY($1::int[]) AND mode = ANY($2::text[])";
    params = [filter.agentIds, Array.isArray(filter.modes) && filter.modes.length ? filter.modes : ["desktop", "terminal", "files"]];
  }
  else throw new Error("revokeGrants: Filter fehlt");
  const { rows } = await db.query(
    `UPDATE rmm_remote_grants SET revoked_at = now(), revoked_by = $${params.length + 1}, revoke_reason = $${params.length + 2}, mesh_synced = false
      WHERE revoked_at IS NULL AND ${where}
      RETURNING id, session_id, mesh_user, node_id, agent_id`,
    [...params, actor, reason]
  );
  const pairs = new Map();
  for (const r of rows) pairs.set(`${r.mesh_user}\n${r.node_id}`, { meshUser: r.mesh_user, nodeId: r.node_id });
  // Auch früher Unbestätigtes desselben Filters gleich mit nachziehen.
  if (filter.meshUser || filter.nodeId) {
    const more = (await db.query(
      `SELECT DISTINCT mesh_user, node_id FROM rmm_remote_grants WHERE NOT mesh_synced AND ${where}`, params)).rows;
    for (const r of more) pairs.set(`${r.mesh_user}\n${r.node_id}`, { meshUser: r.mesh_user, nodeId: r.node_id });
  }
  const errors = pairs.size ? await syncPending(db, mesh, { pairs: [...pairs.values()], endSessions }) : [];
  await closeSessionsWithoutGrants(db, rows.map((r) => r.session_id).filter(Boolean));
  const confirmed = rows.length ? (await db.query(
    `SELECT count(*)::int AS n FROM rmm_remote_grants WHERE id = ANY($1::bigint[]) AND mesh_synced`, [rows.map((r) => r.id)])).rows[0].n : 0;
  // Unabhängig davon, ob MeshCentral den Entzug bestätigt hat: das Trennen läuft über den Agenten.
  let reset = 0;
  if (endSessions && sessionReset) {
    try {
      const ids = await agentsToReset(db, filter, rows);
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
async function revokeOutsideScope(db, mesh, scopeFor) {
  const { rows } = await db.query(
    `SELECT g.id, g.mesh_user, a.customer_id, u.username, u.authentik_uid
       FROM rmm_remote_grants g
       JOIN rmm_agents a ON a.id = g.agent_id
       JOIN rmm_mesh_users u ON u.mesh_user = g.mesh_user
      WHERE g.revoked_at IS NULL AND g.expires_at > now()`);
  const byUser = new Map();
  for (const r of rows) {
    if (!byUser.has(r.mesh_user)) byUser.set(r.mesh_user, { username: r.username, uid: r.authentik_uid, grants: [] });
    byUser.get(r.mesh_user).grants.push(r);
  }
  const grantIds = [];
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
    for (const g of u.grants) if (!sc.has(g.customer_id)) grantIds.push(g.id);
  }
  if (!grantIds.length) return { requested: 0, errors };
  // SCOPE_REMOTE=on (Auftrag kke-fern): Beschränkte steuern fern — wer aus dem Kreis fällt, wird dann
  // auch getrennt (REMOTE_RESET), nicht nur am Neuverbinden gehindert. Bei off wie bisher.
  const endSessions = require("./remote-scope").enabled();
  const r = await revokeGrants(db, mesh, { filter: { grantIds }, reason: "kundenkreis", actor: "Aufräumlauf", endSessions });
  return { requested: r.requested, errors: errors.concat(r.errors || []) };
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
  identityOf, openGrant, revokeGrants, revokeOutsideScope, revokeForLock, deleteMeshUser, usersFor, cleanup, activeModes, syncPending,
  syncPendingDetailed, onSessionReset, agentsToReset, GrantError, GRANT_MINUTES, IDLE_DAYS, LIVE_SQL, RECENT_SESSION_HOURS,
  MISSING_RETRY_HOURS, MISSING_CLOSE_DAYS,
};
