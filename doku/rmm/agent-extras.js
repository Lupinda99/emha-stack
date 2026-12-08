// Agent 2.6 — was der Agent zusätzlich meldet und abruft (Masterplan Kap. 66, 99, 100, 106):
//   - Überwachungsliste: Proben (Ereignisanzeige, Ping, Port, HTTP, Zertifikat) aus den Checks des
//     Kunden, SNMP-Ziele, für die dieser Agent Standort-Poller ist
//   - Messwerte: Probenergebnisse, Festplattenzustand, Hyper-V-VMs, SNMP-Ergebnisse
//   - Hilfeanfrage aus dem Taskleistensymbol → Alarm (und damit Benachrichtigung)
//   - Köderdatei ausgelöst (Agent 2.8, kind "canary" auf demselben Weg) → Vorfall-Alarm (lib/canary-store.js)
//   - BitLocker-/LAPS-Geheimnisse → verschlüsselt in rmm_device_secrets
// Eigene Datei statt weiterer Zeilen in agent-api.js; dort nur die Aufrufe.
const checks = require("./checks");
const { encryptField, decryptField, fieldAad } = require("../crypto-fields");
const featureFlags = require("../feature-flags");
const alertTickets = require("../lib/alert-tickets");
const canaryStore = require("../lib/canary-store");
const snmpOids = require("./snmp-oids");

const secretAad = (customerId) => fieldAad("rmm_device_secrets", "secret_enc", customerId);
const snmpAad = (customerId) => fieldAad("rmm_snmp_targets", "community_enc", customerId);

const probeCache = new Map();   // customerId → {at, value}
function invalidate() { probeCache.clear(); }

// Proben aus den Checks eines Kunden (60 s gecacht wie die Dienstliste).
async function probesFor(pool, customerId) {
  const hit = probeCache.get(customerId);
  if (hit && hit.at > Date.now() - 60000) return hit.value;
  const { rows } = await pool.query(
    `SELECT type, params FROM rmm_checks WHERE enabled AND hold_id IS NULL AND type = ANY($2::text[]) AND (customer_id IS NULL OR customer_id = $1)`,
    [customerId, checks.PROBE_TYPES]);
  const seen = new Map();
  for (const r of rows) {
    const c = { type: r.type, params: r.params || {} };
    const key = checks.probeKey(c);
    if (!seen.has(key)) seen.set(key, { key, type: c.type, params: checks.probeParams(c) });
  }
  const value = [...seen.values()].slice(0, 50);
  probeCache.set(customerId, { at: Date.now(), value });
  return value;
}

// SNMP-Ziele dieses Agenten als Poller, mit entschlüsselter Community (geht nur an genau ihn, per TLS).
// Agent 2.9 (Abgleich Nr. 16): dazu die OIDs des zugeordneten OID-Profils — nur an Agenten, die sie kennen;
// der Server bestimmt Ziele und OIDs, der Agent fragt nur ab.
async function snmpFor(pool, agent) {
  const { rows } = await pool.query(
    `SELECT t.id, t.host, t.community_enc, t.profile, t.customer_id, p.oids AS oid_profile_oids
       FROM rmm_snmp_targets t LEFT JOIN rmm_snmp_profiles p ON p.id = t.oid_profile_id
      WHERE t.enabled AND t.poller_agent_id = $1 ORDER BY t.id LIMIT 100`, [agent.id]);
  const withOids = snmpOids.agentSupportsOids(agent.agent_version);
  let sentOids = 0;
  const out = [];
  for (const r of rows) {
    try {
      // Höchstens LIMITS.maxOidTargets Ziele mit eigenen OIDs je Poller (Größe des Messwertpakets).
      const oids = withOids && sentOids < snmpOids.LIMITS.maxOidTargets ? snmpOids.watchOids(r.oid_profile_oids) : [];
      if (oids.length) sentOids++;
      out.push({ id: r.id, host: r.host, community: decryptField(r.community_enc, snmpAad(r.customer_id)), profile: r.profile, ...(oids.length ? { oids } : {}) });
    } catch {
      // nicht entschlüsselbar (falscher Schlüssel) → dieses Ziel auslassen, nicht den Heartbeat
    }
  }
  return out;
}

async function watchExtras(pool, agent) {
  // Proben, die der Agent noch nicht kennt (minAgent), gar nicht erst schicken (Agent 2.9, Abgleich Nr. 15/17).
  const probes = (await probesFor(pool, agent.customer_id)).filter((p) => checks.probeKnownBy(agent.agent_version, p.type));
  return { probes, snmp: await snmpFor(pool, agent) };
}

// --- Messwerte: Eingangstür ------------------------------------------------------------------

const str = (v, max) => (typeof v === "string" ? v.replace(/\u0000/g, "").slice(0, max) : "");
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function normalizeProbes(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(value).slice(0, 50)) {
    if (!/^[0-9a-f]{16}$/.test(k) || !v || typeof v !== "object") continue;
    out[k] = {
      ...(typeof v.ok === "boolean" ? { ok: v.ok } : {}),
      ...(num(v.n) !== null ? { n: Math.trunc(v.n) } : {}),
      ...(num(v.ms) !== null ? { ms: Math.round(v.ms) } : {}),
      ...(num(v.status) !== null ? { status: Math.trunc(v.status) } : {}),
      ...(num(v.daysLeft) !== null ? { daysLeft: v.daysLeft } : {}),
      ...(v.last ? { last: str(v.last, 200) } : {}),
      ...(v.error ? { error: str(v.error, 200) } : {}),
    };
  }
  return out;
}

function normalizeDiskHealth(list) {
  if (!Array.isArray(list)) return null;
  return JSON.stringify(list.slice(0, 32).map((d) => ({
    name: str(d?.name, 120), media: str(d?.media, 30), health: str(d?.health, 30), operational: str(d?.operational, 80),
    sizeGb: num(d?.sizeGb), temperature: num(d?.temperature), wear: num(d?.wear), readErrors: num(d?.readErrors), powerOnHours: num(d?.powerOnHours),
  })));
}

function normalizeVms(list) {
  if (!Array.isArray(list)) return null;
  return JSON.stringify(list.slice(0, 100).map((v) => ({
    name: str(v?.name, 120), state: str(v?.state, 40), uptimeSec: num(v?.uptimeSec), cpu: num(v?.cpu), memMb: num(v?.memMb),
    autoStart: v?.autoStart === true, heartbeat: str(v?.heartbeat, 40), replication: str(v?.replication, 40),
  })));
}

// SNMP-Ergebnisse: nur für Ziele, deren Poller wirklich dieser Agent ist.
// collectedAt: korrigierte Sammelzeit des Pakets (agent-api.js, lib/clock-skew.js) — Grundlage der Zähler-Raten,
// gedeckelt auf jetzt; ohne Angabe die Empfangszeit (Review 12-08 Nr. 6).
async function ingestSnmp(pool, agent, list, collectedAt) {
  if (!Array.isArray(list) || !list.length) return;
  const ids = list.map((r) => Number(r?.id)).filter(Number.isInteger).slice(0, 100);
  if (!ids.length) return;
  // Mit OID-Profil und vorigem Stand (Zählerstände für die Rate, rmm/snmp-oids.js).
  const own = new Map((await pool.query(
    `SELECT t.id, p.oids AS oid_profile_oids, COALESCE((s.data ->> 'countersAt')::timestamptz, s.collected_at) AS prev_at, s.data -> 'counters' AS prev_counters
       FROM rmm_snmp_targets t LEFT JOIN rmm_snmp_profiles p ON p.id = t.oid_profile_id LEFT JOIN rmm_snmp_status s ON s.target_id = t.id
      WHERE t.poller_agent_id = $1 AND t.id = ANY($2::int[])`, [agent.id, ids])).rows.map((r) => [r.id, r]));
  const at = collectedAt ? Date.parse(collectedAt) : NaN;
  const sampleAt = new Date(Number.isFinite(at) ? Math.min(at, Date.now()) : Date.now());
  for (const r of list) {
    const id = Number(r?.id);
    const target = own.get(id);
    if (!target) continue;
    // Eigene OIDs: nur Werte zu OIDs des zugeordneten Profils; ein Agent < 2.9 schickt keine (oidsMissing).
    let oidPart = {};
    if (Array.isArray(target.oid_profile_oids) && r.ok === true) {
      const got = snmpOids.ingestOids(target.oid_profile_oids, r.oidValues, { counters: target.prev_counters, at: target.prev_at }, sampleAt,
        { uptimeSec: num(r.uptimeSec) });
      oidPart = got ? { oids: got.oids, counters: got.counters, countersAt: got.countersAt } : { oidsMissing: true };
    }
    const data = {
      sysName: str(r.sysName, 200), sysDescr: str(r.sysDescr, 200), uptimeSec: num(r.uptimeSec),
      ...(r.profileError ? { profileError: str(r.profileError, 200) } : {}),
      supplies: Array.isArray(r.supplies) ? r.supplies.slice(0, 32).map((s) => ({ name: str(s?.name, 120), percent: num(s?.percent) })) : undefined,
      ups: r.ups && typeof r.ups === "object" ? { onBattery: r.ups.onBattery === true, batteryLow: r.ups.batteryLow === true, chargePercent: num(r.ups.chargePercent), minutesLeft: num(r.ups.minutesLeft) } : undefined,
      interfaces: Array.isArray(r.interfaces) ? r.interfaces.slice(0, 128).map((i) => ({ name: str(i?.name, 120), adminUp: i?.adminUp === true, operUp: i?.operUp === true })) : undefined,
      ...oidPart,
    };
    await pool.query(
      `INSERT INTO rmm_snmp_status (target_id, collected_at, ok, error, data) VALUES ($1, now(), $2, $3, $4)
       ON CONFLICT (target_id) DO UPDATE SET collected_at = now(), ok = EXCLUDED.ok, error = EXCLUDED.error, data = EXCLUDED.data`,
      [id, r.ok === true, str(r.error, 200), JSON.stringify(data)]);
  }
}

// --- Endpunkte für den Agenten ------------------------------------------------------------------

// Review: Quarantäne (auch „wartet auf Freigabe") sperrt auch Hilfe-Anfragen und die
// Bestätigung/das Verwerfen von LAPS-Kennwörtern. true = Antwort ist schon geschickt.
function quarantined(res, agent) {
  if (agent.status !== "quarantined") return false;
  res.status(403).json({ error: agent.approval_pending_at ? "Agent wartet auf Freigabe." : "Agent in Quarantäne." });
  return true;
}

function register(app, { pool, express, requireAgent, logAudit }) {
  const small = express.json({ limit: 16 * 1024 });

  // Köderdatei (Agent 2.8, Paket H4): derselbe Weg wie die Hilfe-Anfrage, erkannt an kind "canary" — ein
  // älterer Server legte aus user/text einen Hilfe-Alarm an. Eigener Minutenzähler, und weder Quarantäne
  // (auch „wartet auf Freigabe“) noch ein fehlendes Doku-Gerät halten die Meldung auf: ein Treffer darf nie
  // verloren gehen. Erst gespeichert, dann 200 — der Agent isoliert nur nach angekommener Meldung; scheitert
  // das Speichern, 503 und der Agent sendet in einer Minute erneut. Antwort ohne Kennungen (ein
  // abgeflossenes Credential erfährt nichts über Vorfälle).
  const canaryRoute = requireAgent(async (req, res, agent) => {
    let out;
    try {
      out = await canaryStore.ingest(pool, agent, req.body);
    } catch (err) {
      console.error(`Köder-Meldung von Agent ${agent.id} nicht gespeichert:`, err.message);
      return res.status(503).json({ error: "Meldung gerade nicht speicherbar — bitte in einer Minute erneut senden." });
    }
    res.json({ ok: true });
    canaryStore.afterIngest(pool, out, { logAudit });
  }, { bucket: "canary", limit: 30 });

  // Hilfeanfrage aus dem Tray → Alarm "Hilfe angefordert" (Schwere Warnung). Höchstens einer offen je
  // Gerät; eine weitere Anfrage aktualisiert ihn nur.
  const helpRoute = requireAgent(async (req, res, agent) => {
    if (quarantined(res, agent)) return;
    if (!agent.general_device_id) return res.status(409).json({ error: "Gerät nicht zugeordnet" });
    const user = str(req.body?.user, 100) || "unbekannter Benutzer";
    const text = str(req.body?.text, 500);
    const device = (await pool.query(`SELECT name FROM general_devices WHERE id = $1`, [agent.general_device_id])).rows[0];
    const title = `Hilfe angefordert von ${user}`;
    const detail = `${text ? `„${text}" — ` : ""}über das Taskleistensymbol, ${new Date().toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}`;
    const open = (await pool.query(
      `SELECT id FROM rmm_alerts WHERE general_device_id = $1 AND check_id IS NULL AND title LIKE 'Hilfe angefordert%' AND status IN ('open', 'acknowledged')`,
      [agent.general_device_id])).rows[0];
    let alertId = open ? open.id : null;
    if (open) {
      await pool.query(`UPDATE rmm_alerts SET title = $2, detail = $3 WHERE id = $1`, [open.id, title, detail]);
    } else {
      alertId = (await pool.query(
        // kind 'help' (Migration 046): meldet auch im Wartungsfenster (lib/alert-notifier.js).
        `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity, kind) VALUES ($1, $2, $3, NULL, $4, $5, 'warning', 'help') RETURNING id`,
        [agent.customer_id, agent.general_device_id, device?.name || agent.hostname, title, detail])).rows[0]?.id || null;
    }
    await logAudit(pool, { customerId: agent.customer_id, entityType: "rmm_alerts", entityName: device?.name || agent.hostname, action: "help-requested",
      agentId: agent.id, deviceId: agent.general_device_id, detail: title, actor: "agent" });
    // Alarm → Ticket (Paket alarm-ticket): nur mit Feature Flag „Hilfe-Anfrage als Ticket". Im
    // Hintergrund — der Agent wartet nicht auf tickets; ein Fehler steht im Audit.
    if (alertId && alertTickets.enabled()) {
      featureFlags.isEnabled(pool, "help_request_ticket", { customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id })
        .then(async (on) => {
          if (!on) return;
          const alert = await alertTickets.loadAlert(pool, alertId);
          if (!alert || alert.customer_deleted_at) return;
          // Mit Outbox-Rückfall: ist tickets gerade weg, kommt die Hilfe-Anfrage später an.
          await alertTickets.send(pool, alert, "firing", { logAudit });
        })
        .catch((err) => console.error("Hilfe-Anfrage als Ticket fehlgeschlagen:", err.message));
    }
    res.json({ ok: true });
  }, { bucket: "help", limit: 6 });

  app.post("/api/agent/v1/help", small, (req, res) => (req.body && req.body.kind === "canary" ? canaryRoute : helpRoute)(req, res));

  // BitLocker-Schlüssel (Satz ersetzt den bisherigen) bzw. ein neues LAPS-Kennwort (ausstehend).
  app.post("/api/agent/v1/secrets", small, requireAgent(async (req, res, agent) => {
    // P0-5 / Review: ein Agent in Quarantäne (auch: wartet auf Freigabe) legt keine
    // Wiederherstellungsschlüssel oder Kennwörter ab — ein gefälschter oder verdächtiger Agent
    // könnte sonst falsche Werte unterschieben.
    if (quarantined(res, agent)) return;
    const kind = req.body?.kind;
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 32) : [];
    if (!["bitlocker", "laps"].includes(kind) || !items.length) return res.status(400).json({ error: "Ungültig" });
    const clean = [];
    for (const it of items) {
      const secret = str(it?.secret, 200);
      if (!secret) return res.status(400).json({ error: "Geheimnis fehlt" });
      if (kind === "bitlocker" && !/^\d{6}(-\d{6}){7}$/.test(secret)) return res.status(400).json({ error: "Kein BitLocker-Wiederherstellungskennwort" });
      clean.push({ label: str(it?.label, 100), keyId: str(it?.keyId, 60), secret });
    }
    const client = await pool.connect();
    const ids = [];
    try {
      await client.query("BEGIN");
      if (kind === "bitlocker") {
        // Gleicher Schlüssel (keyId) schon da → nur bestätigen; alte, nicht mehr gemeldete werden "previous".
        const current = (await client.query(`SELECT id, key_id FROM rmm_device_secrets WHERE agent_id = $1 AND kind = 'bitlocker' AND state = 'current'`, [agent.id])).rows;
        const incoming = new Set(clean.map((c) => c.keyId));
        for (const c of current) if (!incoming.has(c.key_id)) await client.query(`UPDATE rmm_device_secrets SET state = 'previous' WHERE id = $1`, [c.id]);
        const known = new Set(current.filter((c) => incoming.has(c.key_id)).map((c) => c.key_id));
        for (const it of clean) {
          if (known.has(it.keyId)) continue;
          ids.push((await client.query(
            `INSERT INTO rmm_device_secrets (agent_id, customer_id, kind, label, key_id, secret_enc, state, confirmed_at) VALUES ($1, $2, 'bitlocker', $3, $4, $5, 'current', now()) RETURNING id`,
            [agent.id, agent.customer_id, it.label, it.keyId, encryptField(it.secret, secretAad(agent.customer_id))])).rows[0].id);
        }
      } else {
        const it = clean[0];
        // Ein älteres "ausstehend" NICHT löschen (Review 2026-09-24): es kann das Kennwort sein, das
        // auf dem Gerät gilt, dessen Bestätigung nur nicht ankam. Es wird "früher" und bleibt abrufbar.
        await client.query(`UPDATE rmm_device_secrets SET state = 'previous' WHERE agent_id = $1 AND kind = 'laps' AND state = 'pending'`, [agent.id]);
        ids.push((await client.query(
          `INSERT INTO rmm_device_secrets (agent_id, customer_id, kind, label, secret_enc, state) VALUES ($1, $2, 'laps', $3, $4, 'pending') RETURNING id`,
          [agent.id, agent.customer_id, it.label, encryptField(it.secret, secretAad(agent.customer_id))])).rows[0].id);
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    await logAudit(pool, { customerId: agent.customer_id, entityType: "rmm_device_secrets", entityName: agent.hostname,
      action: kind === "bitlocker" ? "bitlocker-backup" : "laps-pending", agentId: agent.id, deviceId: agent.general_device_id || undefined,
      detail: kind === "bitlocker" ? `${clean.length} Schlüssel gemeldet, ${ids.length} neu` : `Kennwort für ${clean[0].label} hinterlegt (ausstehend)`, actor: "agent" });
    res.json({ ok: true, ids });
  }, { bucket: "secrets", limit: 20 }));

  // LAPS: das ausstehende Kennwort gilt jetzt auf dem Gerät → aktuell; das bisherige wird "previous".
  app.post("/api/agent/v1/secrets/confirm", small, requireAgent(async (req, res, agent) => {
    if (quarantined(res, agent)) return;
    const id = Number(req.body?.id);
    // Auch ein inzwischen als "früher" markiertes ausstehendes Kennwort darf bestätigt werden — der
    // Agent bestätigt nur, was lokal gilt.
    const row = (await pool.query(`SELECT * FROM rmm_device_secrets WHERE id = $1 AND agent_id = $2 AND kind = 'laps' AND confirmed_at IS NULL`, [id, agent.id])).rows[0];
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    await pool.query(`UPDATE rmm_device_secrets SET state = 'previous' WHERE agent_id = $1 AND kind = 'laps' AND state IN ('current', 'pending') AND id <> $2`, [agent.id, id]);
    await pool.query(`UPDATE rmm_device_secrets SET state = 'current', confirmed_at = now() WHERE id = $1`, [id]);
    // Nur die letzten fünf alten Kennwörter behalten.
    await pool.query(
      `DELETE FROM rmm_device_secrets WHERE agent_id = $1 AND kind = 'laps' AND state = 'previous'
         AND id NOT IN (SELECT id FROM rmm_device_secrets WHERE agent_id = $1 AND kind = 'laps' AND state = 'previous' ORDER BY created_at DESC LIMIT 5)`, [agent.id]);
    await logAudit(pool, { customerId: agent.customer_id, entityType: "rmm_device_secrets", entityName: agent.hostname, action: "laps-rotated",
      agentId: agent.id, deviceId: agent.general_device_id || undefined, detail: `Kennwort für ${row.label} gewechselt`, actor: "agent" });
    res.json({ ok: true });
  }, { bucket: "secrets", limit: 20 }));

  app.post("/api/agent/v1/secrets/discard", small, requireAgent(async (req, res, agent) => {
    if (quarantined(res, agent)) return;
    await pool.query(`DELETE FROM rmm_device_secrets WHERE id = $1 AND agent_id = $2 AND kind = 'laps' AND state = 'pending'`, [Number(req.body?.id), agent.id]);
    res.json({ ok: true });
  }, { bucket: "secrets", limit: 20 }));
}

module.exports = {
  register, watchExtras, invalidate, normalizeProbes, normalizeDiskHealth, normalizeVms, ingestSnmp,
  secretAad, snmpAad,
};
