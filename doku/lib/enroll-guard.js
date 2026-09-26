// Enrollment härten (Tiefen-Audit A8, P0-5; Szenarien 5 „3.000 Agenten in einer Stunde" und 6
// „Enrollment-Token geleakt, gefälschter Agent").
//
// Freigabe-Quarantäne: ein Profil mit auto_approve = false (Standard für NEUE Profile, Migration
// 042) legt neue Agenten mit status 'quarantined' und approval_pending_at an. Solange sie warten:
//   - keine Befehle (agentFromToken/Quarantäne-Pfad wie bisher), also auch keine Skripttexte und
//     keine entschlüsselten geheimen Parameter,
//   - keine Onboarding-Jobs (agent-api.js startet sie erst beim ersten Heartbeat NACH der Freigabe),
//   - keine SNMP-Zugangsdaten und Prüfziele im Heartbeat, keine BitLocker-/LAPS-Annahme,
//   - keine automatische Verknüpfung mit einem dokumentierten Gerät — das vermutete Gerät steht
//     nur in pending_device_id/pending_match und wird erst bei der Freigabe verknüpft; damit auch
//     keine Checks und keine Offline-Alarme (rmm-monitor sieht nur verknüpfte Agenten).
// Bestehende Profile behalten auto_approve = true: ein laufender Rollout darf durch das Update
// nicht stehen bleiben (Agenten bis 2.6 registrieren nach einem Fehlschlag nie nach, Szenario 5).
//
// Automatische Verknüpfung nur über machine_guid/smbios_uuid/ad_object_guid (device-match.js,
// AUTO_LINK_FIELDS) — die Seriennummer steht auf dem Aufkleber und ist nur ein Vorschlag.
const deviceMatch = require("../device-match");

// Grenzen der Registrierung (Szenario 5): ein Token hinter einem Kunden-NAT bei einem GPO-Rollout
// um 8 Uhr. 600 je Token und Minute tragen 3.000 Geräte in fünf Minuten; 300 je Quelladresse
// stoppen ein Durchprobieren geratener Tokens, nicht einen Standort.
const ENROLL_LIMIT_PER_TOKEN_PER_MINUTE = 600;
const ENROLL_LIMIT_PER_SOURCE_PER_MINUTE = 300;
// Höchstens so viele wartende Agenten je Profil: ein geleakter Token soll die Freigabeliste und die
// Datenbank nicht beliebig füllen können. Großzügig, weil ein abgewiesener Agent (bis 2.6) nicht
// von selbst nachregistriert.
const PENDING_MAX_PER_PROFILE = 5000;
// Sammelfreigabe: höchstens so viele auf einmal.
const APPROVE_MAX = 1000;

// 429-Treffer der Registrierung je Token (Rollout-Fortschritt je Profil). Nur im Speicher und
// nur als Zähler: der Hash-Präfix ist dieselbe Kennung, die auch der Ratenzähler nutzt.
const rejects = new Map();
function noteRejected(tokenHash) {
  const key = String(tokenHash || "").slice(0, 16);
  if (!key) return;
  if (rejects.size > 10000 && !rejects.has(key)) rejects.clear();
  const cur = rejects.get(key) || { n: 0, lastAt: null };
  rejects.set(key, { n: cur.n + 1, lastAt: new Date().toISOString() });
}
function rejectedFor(tokenHash) {
  return rejects.get(String(tokenHash || "").slice(0, 16)) || null;
}

// Wohin gehört ein neu registrierter Agent? { linkedId, conflictId, reason, suggestId, suggestReason }
//   linkedId    starkes Signal, Gerät frei → verknüpfen (bzw. bei Freigabe verknüpfen)
//   conflictId  starkes Signal, aber am Gerät hängt schon ein aktiver Agent (P0-4)
//   suggestId   nur die Seriennummer passt → Vorschlag, nie automatisch
async function linkPlan(db, customerId, candidate) {
  const { rows } = await db.query(
    `SELECT id, name, mac_adresse, machine_guid, smbios_uuid, serial, ad_object_guid
       FROM general_devices WHERE customer_id = $1`, [customerId]);
  const strong = deviceMatch.matchForAutoLink(candidate, rows);
  if (strong) {
    const taken = await db.query(
      `SELECT id FROM rmm_agents WHERE general_device_id = $1 AND status IN ('active', 'quarantined') LIMIT 1`, [strong.row.id]);
    return taken.rows.length
      ? { linkedId: null, conflictId: strong.row.id, reason: strong.reason, suggestId: null, suggestReason: "" }
      : { linkedId: strong.row.id, conflictId: null, reason: strong.reason, suggestId: null, suggestReason: "" };
  }
  const weak = deviceMatch.matchExisting(candidate, rows);
  const suggest = weak && deviceMatch.IDENTITY_FIELDS.includes(weak.reason) ? weak : null;
  return { linkedId: null, conflictId: null, reason: "", suggestId: suggest ? suggest.row.id : null, suggestReason: suggest ? suggest.reason : "" };
}

async function pendingCount(db, profileId) {
  return (await db.query(
    `SELECT count(*)::int AS n FROM rmm_agents WHERE profile_id = $1 AND approval_pending_at IS NOT NULL`, [profileId])).rows[0].n;
}

// Freigeben: aktiv schalten, das vermutete Gerät verknüpfen (nur starkes Signal und nur, wenn dort
// kein anderer aktiver Agent hängt), Onboarding folgt beim nächsten Heartbeat im Dienstmodus.
// Liefert { approved: [{id, hostname, customerId, linked, conflict}], skipped }.
async function approveAgents(db, ids, { actor = "", logAudit = null } = {}) {
  const clean = [...new Set((ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, APPROVE_MAX);
  if (!clean.length) return { approved: [], skipped: 0 };
  const { rows } = await db.query(
    `SELECT a.* FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
      WHERE a.id = ANY($1::int[]) AND a.approval_pending_at IS NOT NULL AND a.status = 'quarantined'
      ORDER BY a.id`, [clean]);
  const approved = [];
  for (const a of rows) {
    let deviceId = null;
    let conflict = null;
    if (!a.general_device_id && a.pending_device_id && deviceMatch.AUTO_LINK_FIELDS.includes(a.pending_match)) {
      const taken = await db.query(
        `SELECT id FROM rmm_agents WHERE general_device_id = $1 AND id <> $2 AND status IN ('active', 'quarantined') LIMIT 1`,
        [a.pending_device_id, a.id]);
      if (taken.rows.length) conflict = a.pending_device_id; else deviceId = a.pending_device_id;
    }
    const update = (dev, conf) => db.query(
      `UPDATE rmm_agents
          SET status = 'active', approval_pending_at = NULL, approved_at = now(), approved_by = $2,
              general_device_id = COALESCE(general_device_id, $3::int),
              link_conflict_device_id = COALESCE($4::int, link_conflict_device_id),
              link_conflict_at = CASE WHEN $4::int IS NULL THEN link_conflict_at ELSE now() END
        WHERE id = $1 AND approval_pending_at IS NOT NULL AND status = 'quarantined'
        RETURNING id`, [a.id, actor, dev, conf]);
    let res;
    try {
      res = await update(deviceId, conflict);
    } catch (err) {
      // Wettlauf mit einer anderen Verknüpfung (UNIQUE-Index aus Migration 040).
      if (err.code !== "23505") throw err;
      conflict = deviceId;
      deviceId = null;
      res = await update(null, conflict);
    }
    if (!res.rowCount) continue;
    approved.push({ id: a.id, hostname: a.hostname, customerId: a.customer_id, linked: deviceId, conflict });
    if (logAudit) {
      await logAudit(db, {
        customerId: a.customer_id, entityType: "rmm_agents", entityName: a.hostname, action: "approved", agentId: a.id,
        deviceId: deviceId || a.general_device_id || undefined, actor,
        detail: `Neuen Agenten freigegeben${deviceId ? ` und mit dem Gerät verknüpft (${a.pending_match})` : ""}${conflict ? " — nicht verknüpft, am Gerät hängt schon ein aktiver Agent (Dublettenliste)" : ""}; Onboarding folgt beim nächsten Heartbeat`,
      });
    }
  }
  return { approved, skipped: clean.length - approved.length };
}

// Wartende Agenten mit Hardware- und Netzdaten (Freigabeliste). customerId optional.
async function pendingList(db, { customerId = null, limit = 1000 } = {}) {
  const { rows } = await db.query(
    `SELECT a.id, a.hostname, a.customer_id, c.name AS customer_name, COALESCE(l.name, '') AS location_name,
            a.profile_id, COALESCE(p.name, '') AS profile_name, a.enrolled_at, a.approval_pending_at,
            a.last_seen_at, a.last_heartbeat_at, a.service_mode, a.agent_version, a.os, a.device_type,
            a.ip_address, a.mac_address, a.serial, a.enroll_source_ip, a.general_device_id,
            a.pending_device_id, a.pending_match, COALESCE(g.name, gl.name, '') AS device_name
       FROM rmm_agents a
       JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
       LEFT JOIN locations l ON l.id = a.location_id
       LEFT JOIN rmm_enrollment_profiles p ON p.id = a.profile_id
       LEFT JOIN general_devices g ON g.id = a.pending_device_id
       LEFT JOIN general_devices gl ON gl.id = a.general_device_id
      WHERE a.approval_pending_at IS NOT NULL AND a.status = 'quarantined'
        AND ($1::int IS NULL OR a.customer_id = $1)
      ORDER BY a.approval_pending_at DESC, a.id DESC
      LIMIT $2`, [customerId, limit]);
  return rows;
}

// Rollout-Fortschritt je Profil: registriert gesamt, letzte 24 h, wartend.
async function profileStats(db, profileIds) {
  const ids = (profileIds || []).map(Number).filter(Number.isInteger);
  if (!ids.length) return new Map();
  const { rows } = await db.query(
    `SELECT profile_id, count(*)::int AS total,
            count(*) FILTER (WHERE enrolled_at > now() - interval '24 hours')::int AS last24h,
            count(*) FILTER (WHERE approval_pending_at IS NOT NULL)::int AS pending
       FROM rmm_agents WHERE profile_id = ANY($1::int[]) GROUP BY profile_id`, [ids]);
  return new Map(rows.map((r) => [r.profile_id, r]));
}

// „Token geleakt" (Szenario 6): Profil sperren, die seit `since` darüber registrierten aktiven
// Agenten wieder in die Freigabe-Quarantäne, ihre wartenden Befehle zurückziehen. dryRun: nur zählen.
async function quarantineLeaked(db, profileId, { since, dryRun = false } = {}) {
  const select = (conn) => conn.query(
    `SELECT id, hostname, customer_id, general_device_id, enrolled_at FROM rmm_agents
      WHERE profile_id = $1 AND enrolled_at >= $2 AND status = 'active' ORDER BY enrolled_at DESC`,
    [profileId, since]);
  if (dryRun) return { agents: (await select(db)).rows, cancelledCommands: 0, runningCommands: 0 };
  // In EINER Transaktion (Review): Sperre, Quarantäne und Rückzug gehen ganz oder gar nicht — ein
  // halb vollzogener Leak-Knopf (Zugang offen, Agenten schon in Quarantäne) wäre schlimmer als keiner.
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE rmm_enrollment_profiles SET enabled = false, revoked_at = COALESCE(revoked_at, now()) WHERE id = $1`, [profileId]);
    const { rows } = await select(client);
    const ids = rows.map((r) => r.id);
    let cancelled = 0;
    let running = 0;
    if (ids.length) {
      await client.query(
        `UPDATE rmm_agents SET status = 'quarantined', approval_pending_at = now()
          WHERE id = ANY($1::int[]) AND status = 'active'`, [ids]);
      cancelled = (await client.query(
        `UPDATE rmm_commands SET status = 'cancelled', finished_at = now()
          WHERE agent_id = ANY($1::int[]) AND status IN ('held', 'queued', 'delivered') RETURNING id`, [ids])).rowCount;
      // Laufende Befehle lassen sich serverseitig nicht zurückholen (running → cancelled meldet
      // nur der Agent selbst, CANCEL_COMMAND ab 2.7). Sie werden gezählt und im Verlauf vermerkt.
      // Ein Agent, der auf Freigabe wartet, bekommt gar nichts zugestellt — auch keinen Abbruch
      // und keinen Vorfall-Befehl (lib/command-guard.js incidentReachable); erst nach der Freigabe.
      running = (await client.query(
        `SELECT count(*)::int AS n FROM rmm_commands WHERE agent_id = ANY($1::int[]) AND status = 'running'`, [ids])).rows[0].n;
    }
    await client.query("COMMIT");
    return { agents: rows, cancelledCommands: cancelled, runningCommands: running };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  ENROLL_LIMIT_PER_TOKEN_PER_MINUTE, ENROLL_LIMIT_PER_SOURCE_PER_MINUTE, PENDING_MAX_PER_PROFILE, APPROVE_MAX,
  noteRejected, rejectedFor, linkPlan, pendingCount, approveAgents, pendingList, profileStats, quarantineLeaked,
};
