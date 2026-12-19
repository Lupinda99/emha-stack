// Hintergrundjobs des RMM-Teils (Masterplan Kap. 66–69, 131): Checks auswerten, Alerts öffnen und
// auflösen, Rohwerte verdichten und aufräumen. Läuft im doku-Prozess per Intervall; ein Advisory-
// Lock sorgt dafür, dass bei mehreren Instanzen nur eine arbeitet.
//
// Kein N+1 (Kap. 161): ein Schnappschuss aller Geräte mit Agent in EINER Abfrage, dann alles im
// Speicher. Bei 3000 Geräten sind das 3000 Zeilen pro Minute — trivial für Postgres, und der
// LATERAL-Join nutzt den Index (general_device_id, collected_at DESC) je Gerät.
const checks = require("./checks");
const deviceGroups = require("./device-groups");
const retention = require("../retention");
const commandState = require("./command-state");
const featureFlags = require("../feature-flags");
const backups = require("./backups");
const av = require("./av");
const alertTickets = require("../lib/alert-tickets");
const policyStore = require("./policy-store");
const demoCustomers = require("../lib/demo-customers");
const maintenance = require("../lib/maintenance");
const intakeGuard = require("../lib/intake-guard");
const hardwareInventory = require("../lib/hardware-inventory");
// Spät geladen (in den Funktionen): command-queue zieht policy-store und crypto-fields nach, und
// dieses Modul wird von Tests ohne Schlüssel geladen.
let commandQueue = null;
const queue = () => (commandQueue ||= require("./command-queue"));

const LOCK_CHECKS = 7741;
const LOCK_RETENTION = 7742;

// --- Fehlalarm-Schutz (Tiefen-Audit A8, P0-2; lib/intake-guard.js) ------------------------------
//
// Der Zustand „seit wann hören wir wieder zu, welche Standorte sind gerade still" lebt im Prozess.
// Der Prozessstart selbst ist das wichtigste Ereignis: noteStartup() liest beim Booten das letzte
// Lebenszeichen aus der Datenbank. Liegt es länger zurück als eine Eingangslücke, waren wir weg
// (Ausfall, langer Neustart, Restore) — die Offline-Zeit zählt dann ab dem Start neu.
const intake = { state: intakeGuard.createState(new Date()), siteAlertsSynced: false };

async function noteStartup(pool) {
  const { rows } = await pool.query(
    `SELECT max(COALESCE(CASE WHEN service_mode THEN last_heartbeat_at ELSE last_seen_at END, last_seen_at)) AS last
       FROM rmm_agents WHERE status IN ('active', 'quarantined')
        AND COALESCE(CASE WHEN service_mode THEN last_heartbeat_at ELSE last_seen_at END, last_seen_at) < $1`,
    [intake.state.processStartedAt]);
  intakeGuard.noteStartup(intake.state, rows[0] ? rows[0].last : null);
  return rows[0] ? rows[0].last : null;
}

function intakeStatus(now = new Date()) {
  return intakeGuard.status(intake.state, { now });
}

// Der lebende Zustand selbst — für das Gesundheits-Tor der Patch-Engine (Re-Audit R1, N5), das im
// selben Prozess läuft und dieselbe Lage kennen muss.
function intakeState() {
  return intake.state;
}

// Nur für Tests: Zustand wie nach einem Prozessstart zu diesem Zeitpunkt.
function resetIntake(processStartedAt = new Date(), preStartLast) {
  intake.state = intakeGuard.createState(processStartedAt);
  intake.siteAlertsSynced = false;
  if (preStartLast !== undefined) intakeGuard.noteStartup(intake.state, preStartLast);
}

const SITE_ALERT_TITLE = "Standort offline";
const berlinTime = (d) => new Date(d).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const SEVERITY_RANK = { info: 0, warning: 1, error: 2, critical: 3 };

// Sammelalarm je stillem Standort (P0-2, Szenario 13). Geöffnet nur, wenn dort wirklich ein
// Offline-Check angeschlagen hätte (siteHeld: angehaltene Einzelalarme je Standort) — ein Büro,
// dessen Arbeitsplätze abends aus sind, hat keinen Offline-Check und bekommt deshalb auch keinen
// Sammelalarm. Geschlossen, sobald der Standort nicht mehr still ist. Kennung: kind 'site' +
// Kunde + location_id (Migration 041, eindeutig solange lebend); device_name trägt nur den
// Standortnamen für Liste und Benachrichtigung.
//
// Abgefragt wird nur, wenn es etwas zu tun geben kann: ein Standort hält gerade Einzelalarme an,
// einer ist zurück, oder es ist der erste bewertete Lauf nach dem Start (Aufräumen dessen, was
// während der Pause zurückkam). Sonst kostete jede Minute einen Scan über rmm_alerts.
async function syncSiteAlerts(client, { siteHeld, events, now, logAudit, ticketEvents }) {
  const state = intake.state;
  const out = { opened: 0, resolved: 0 };
  // Während einer Eingangslücke oder in der Schonfrist wissen wir über Standorte nichts.
  if (!intakeGuard.sitesAssessed(state, { now })) return out;
  if (!siteHeld.size && intake.siteAlertsSynced && !events.some((e) => e.type === "site-back")) return out;
  intake.siteAlertsSynced = true;
  const existing = (await client.query(
    `SELECT id, customer_id, location_id, device_name, detail, severity FROM rmm_alerts
      WHERE kind = 'site' AND status IN ('open', 'acknowledged', 'suppressed')`)).rows;
  if (!siteHeld.size && !existing.length) return out;
  const locIds = [...new Set([...state.siteOffline.values()].map((s) => s.locationId).filter(Boolean))];
  const locNames = new Map(locIds.length
    ? (await client.query(`SELECT id, name FROM locations WHERE id = ANY($1::int[])`, [locIds])).rows.map((l) => [l.id, l.name])
    : []);
  const label = (s) => (s.locationId ? `Standort ${locNames.get(s.locationId) || `#${s.locationId}`}` : "ohne Standortangabe");
  const keyOf = (a) => `${a.customer_id}:${a.location_id || 0}`;
  const byKey = new Map(existing.map((a) => [keyOf(a), a]));
  const audit = (customerId, name, action, detail) => logAudit && logAudit(client, { customerId, entityType: "rmm_alerts",
    entityName: name, action, detail, actor: "system" });
  const worse = (a, b) => (SEVERITY_RANK[a] ?? 0) > (SEVERITY_RANK[b] ?? 0);

  for (const [key, held] of siteHeld) {
    const info = state.siteOffline.get(key);
    if (!info || !held.children.length) continue;
    const name = label(info);
    const names = [...new Set(held.children.map((c) => c.device))].sort((a, b) => a.localeCompare(b, "de"));
    const detail = `${info.silent} von ${info.total} Agenten still seit etwa ${berlinTime(info.since)}. Einzelalarme angehalten für: ` +
      `${names.slice(0, 20).join(", ")}${names.length > 20 ? ` und ${names.length - 20} weitere` : ""}`;
    const severity = held.children.map((c) => c.severity).reduce((acc, sv) => (worse(sv, acc) ? sv : acc), "info");
    const alive = byKey.get(key);
    if (alive) {
      if (alive.detail !== detail || worse(severity, alive.severity)) {
        await client.query(`UPDATE rmm_alerts SET detail = $2, severity = $3 WHERE id = $1`,
          [alive.id, detail, worse(severity, alive.severity) ? severity : alive.severity]);
      }
      continue;
    }
    const res = await client.query(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity, kind, location_id)
       VALUES ($1, NULL, $2, NULL, $3, $4, $5, 'site', $6) RETURNING id`,
      [info.customerId, name, SITE_ALERT_TITLE, detail, severity, info.locationId]);
    out.opened++;
    // Alarm → Ticket: EIN Ticket für den Standort nach der stärksten Ticket-Regel seiner angehaltenen
    // Checks (Paket P7: immer > Kundenvorgabe; nur „nie" → kein Ticket). Der Sammelalarm selbst hat
    // keinen Check, deshalb reist die Stufe als mode mit (lib/alert-tickets.js flush).
    const siteMode = alertTickets.siteTicketMode(held.children.map((c) => c.ticketMode));
    if (siteMode) ticketEvents.push({ alertId: res.rows[0].id, state: "firing", mode: siteMode });
    await audit(info.customerId, name, "alert-opened", `${SITE_ALERT_TITLE} (${severity}): ${detail}`);
  }
  for (const a of existing) {
    if (state.siteOffline.has(keyOf(a))) continue;
    const upd = await client.query(
      `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'auto', detail = detail || $2
        WHERE id = $1 AND status IN ('open', 'acknowledged', 'suppressed') RETURNING id`,
      [a.id, " — Standort meldet sich wieder"]);
    if (upd.rowCount === 0) continue;
    out.resolved++;
    ticketEvents.push({ alertId: a.id, state: "resolved" });
    await audit(a.customer_id, a.device_name, "alert-resolved", `${SITE_ALERT_TITLE}: Standort meldet sich wieder — automatisch geschlossen`);
  }
  return out;
}

// Audit der Eingangs-Ereignisse. Kein Kunde: es geht um uns.
function intakeAuditText(ev) {
  switch (ev.type) {
    case "startup-gap":
      return { action: "intake-restart", detail: `Wiederanlauf: letztes Lebenszeichen eines Agenten vor dem Start ${berlinTime(ev.from)}, Start ${berlinTime(ev.to)}. Offline-Zeiten zählen ab dem Start; die ersten Minuten öffnen sich keine Offline-Alarme.` };
    case "gap-start":
      return { action: "intake-gap", result: "error", detail: ev.gap.kind === "total"
        ? `Agent-Eingang gestört: seit ${berlinTime(ev.gap.since)} kein Lebenszeichen von ${ev.gap.total} zuvor aktiven Agenten (${ev.gap.customers} Kunden). Offline-Alarme angehalten.`
        : `Agent-Eingang teilweise gestört: ${ev.gap.silent} von ${ev.gap.total} Servern bei ${ev.gap.customers} Kunden gleichzeitig still. Offline-Alarme angehalten.` };
    case "gap-end":
      return { action: "intake-restored", detail: `Agent-Eingang wieder da (Störung seit ${berlinTime(ev.gap.since)}). Offline-Zeiten zählen ab jetzt neu.` };
    default:
      return null;
  }
}

// --- Abgelaufene Befehle (Sicherheitsbericht 1.11/1.13, AP-4) ---------------------------------
//
// agent-api.js räumt beim Poll auf — aber genau der Fall, um den es geht, hat keinen Poll mehr:
// ein Agent, der mitten in einem Befehl gestorben ist, fragt nie wieder. Sein Befehl bliebe für
// immer 'running' und zählte für immer gegen die 20er-Reboot-Bremse seines Kunden.
//
// Deshalb derselbe Lauf hier, ohne den toten Agenten. Läuft im Check-Takt (eine Minute) unter
// demselben Advisory-Lock wie die Checks; eine Anweisung, die in der Regel null Zeilen trifft.
async function expireStaleCommands(db) {
  const { rowCount } = await db.query(
    `UPDATE rmm_commands SET status = 'expired', finished_at = now(), secret_params = ''
      WHERE ( (status IN ('queued', 'delivered') AND expires_at < now())
           OR (status = 'running' AND GREATEST(expires_at, CASE WHEN run_limit_seconds > 0
                                    THEN COALESCE(delivered_at, created_at) + (run_limit_seconds || ' seconds')::interval
                                    ELSE expires_at END)
                                  + ($1 || ' minutes')::interval < now()) )`,
    [String(commandState.RUNNING_GRACE_MINUTES)]
  );
  return rowCount;
}

// Geräte mit Agent, jeweils mit dem neuesten Messwert. customerId null = alle Kunden.
async function loadSnapshots(pool, customerId) {
  const { rows } = await pool.query(
    `SELECT gd.id, gd.customer_id, gd.location_id, gd.name, gd.os, gd.geraetetyp, gd.standort, gd.ip_adresse,
            c.name AS customer_name,
            a.id AS agent_id, a.status AS agent_status, a.service_mode, a.last_heartbeat_at, a.last_seen_at, a.agent_version,
            a.role AS agent_role, a.detected_role, a.os AS agent_os, a.device_type,
            a.clock_offset_seconds,
            m.cpu_percent, m.mem_percent, m.disks, m.pending_reboot, m.defender_ok, m.firewall_ok, m.bitlocker, m.uptime_seconds, m.collected_at, m.watch, m.disk_health, m.vms,
            -- Inventar-Tiefe (Agent 2.9, Migration 080): nur die Felder für Gruppen und Checks, nicht der ganze Block.
            h.data->'tpm' AS hw_tpm, h.data->'secureBoot' AS hw_secure_boot, h.data->'battery' AS hw_battery,
            h.data->'entra'->>'joined' AS hw_entra, h.data->'cpu'->>'name' AS hw_cpu, h.data->'os'->>'officeVersion' AS hw_office,
            COALESCE(h.collected_at, h.received_at) AS hw_at
       FROM rmm_agents a
       LEFT JOIN rmm_device_hardware h ON h.agent_id = a.id
       JOIN general_devices gd ON gd.id = a.general_device_id
       -- 2026-09-21: ein soft-gelöschter Kunde (customers.deleted_at) darf hier nicht mehr
       -- auftauchen — loadSnapshots() ist die EINE Quelle für Geräteliste, Gruppen-Mitgliedschaft
       -- (rmm-routes.js' /groups/:id/devices, /groups/preview) UND die Check-Auswertung
       -- (runChecks() unten: ein Gerät, das hier fehlt, bekommt keine neuen Alerts mehr).
       JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL
       LEFT JOIN LATERAL (
         SELECT * FROM rmm_device_metrics WHERE general_device_id = gd.id ORDER BY collected_at DESC LIMIT 1
       ) m ON true
      WHERE a.status <> 'revoked' ${customerId ? "AND gd.customer_id = $1" : ""}
      ORDER BY gd.customer_id, lower(gd.name)`,
    customerId ? [customerId] : []
  );
  return rows.map((r) => snapshotOf(r));
}

// Eine Zeile aus loadSnapshots als Geräteschnappschuss. hw/sw: Felder der dynamischen Gruppen ab Agent 2.9
// (hardware-inventory.snapshotFields), hardware: was die Hardware-Checks brauchen (null = nie gemeldet).
function snapshotOf(r) {
  const reported = r.hw_at !== null && r.hw_at !== undefined;
  const partial = reported ? {
    tpm: r.hw_tpm, secureBoot: r.hw_secure_boot, battery: r.hw_battery,
    entra: r.hw_entra ? { joined: r.hw_entra } : null, cpu: r.hw_cpu ? { name: r.hw_cpu } : null, os: r.hw_office ? { officeVersion: r.hw_office } : null,
  } : null;
  const { hw, sw } = hardwareInventory.snapshotFields(partial);
  return {
    id: r.id, customer_id: r.customer_id, customer_name: r.customer_name, location_id: r.location_id,
    name: r.name, os: r.os, geraetetyp: r.geraetetyp, standort: r.standort, ip_adresse: r.ip_adresse,
    hw, sw,
    hardware: reported ? { tpm: r.hw_tpm ?? null, secureBoot: typeof r.hw_secure_boot === "boolean" ? r.hw_secure_boot : null, battery: r.hw_battery ?? null, collected_at: r.hw_at } : null,
    // Geräterolle wie in den Richtlinien (policy-store.roleOf) — für den Geltungsbereich der Checks.
    role: policyStore.roleOf({ role: r.agent_role, detected_role: r.detected_role, os: r.agent_os || r.os, device_type: r.device_type }),
    agent: { id: r.agent_id, status: r.agent_status, service_mode: r.service_mode, last_heartbeat_at: r.last_heartbeat_at,
             last_seen_at: r.last_seen_at, agent_version: r.agent_version },
    metrics: r.collected_at
      ? { cpu_percent: r.cpu_percent, mem_percent: r.mem_percent, disks: r.disks, pending_reboot: r.pending_reboot,
          defender_ok: r.defender_ok, firewall_ok: r.firewall_ok, bitlocker: r.bitlocker ?? null, uptime_seconds: r.uptime_seconds, collected_at: r.collected_at,
          // P1-5: agenttypische Abweichung der Agent-Uhr (lib/clock-skew.js, Migration 041).
          clock_skew_seconds: r.clock_offset_seconds ?? null,
          watch: r.watch || null, disk_health: r.disk_health || null, vms: r.vms || null }
      : null,
  };
}

async function withLock(pool, key, fn) {
  const client = await pool.connect();
  try {
    const { rows } = await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [key]);
    if (!rows[0].ok) return null;
    try {
      return await fn(client);
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [key]);
    }
  } finally {
    client.release();
  }
}

// Zustand je Check×Gerät nur schreiben, wenn er sich geändert hat, und dann gesammelt in EINER
// Anweisung über unnest() (Tiefe-Runde R2): vorher ein UPSERT je Check×Gerät und Minute, bei
// 1.500 Geräten × 15 Checks ~22.000 Anweisungen pro Minute — fast alle ohne Änderung.
const STATE_BATCH = 5000;
async function writeStates(db, rows) {
  for (let i = 0; i < rows.length; i += STATE_BATCH) {
    const part = rows.slice(i, i + STATE_BATCH);
    await db.query(
      `INSERT INTO rmm_check_state (check_id, general_device_id, consecutive_failures, last_value, last_evaluated_at, last_sample_at, unknown_since)
       SELECT c, d, f, v, now(), s, u
         FROM unnest($1::int[], $2::int[], $3::int[], $4::text[], $5::timestamptz[], $6::timestamptz[]) AS x(c, d, f, v, s, u)
       ON CONFLICT (check_id, general_device_id) DO UPDATE
         SET consecutive_failures = EXCLUDED.consecutive_failures, last_value = EXCLUDED.last_value,
             last_evaluated_at = now(), last_sample_at = EXCLUDED.last_sample_at, unknown_since = EXCLUDED.unknown_since`,
      [part.map((r) => r.checkId), part.map((r) => r.deviceId), part.map((r) => r.failures), part.map((r) => r.value),
       part.map((r) => r.sampleAt), part.map((r) => r.unknownSince)]
    );
  }
}

// Ein Durchlauf: alle aktiven Checks gegen alle Geräte. Rückgabe: Zähler fürs Log.
// Alarm → Ticket (Paket alarm-ticket): die im Lauf gesammelten Meldungen gehen erst NACH der
// Freigabe der Check-Sperre hinaus (Netzaufrufe halten weder Sperre noch Verbindung), parallel
// begrenzt; Fehlschläge landen in der Outbox (lib/alert-tickets.js) und werden mit Backoff
// wiederholt — auch dieser Nachlauf passiert hier, einmal je Check-Takt.
async function runChecks(pool, opts = {}) {
  const result = await runChecksLocked(pool, opts);
  if (!result) return result;
  const { ticketEvents, ...out } = result;
  try {
    out.tickets = await alertTickets.flush(pool, ticketEvents || [], { logAudit: opts.logAudit });
    out.ticketRetries = await alertTickets.retryOutbox(pool, { logAudit: opts.logAudit });
  } catch (err) {
    console.error("Alarm-Tickets melden fehlgeschlagen:", err.message);
  }
  // Ereignis-Rückgrat: device.offline/device.online beim Zustandswechsel (nicht je Herzschlag). Ein
  // Offline-Wechsel wartet, solange WIR nicht zuhören (Neustart, Eingangslücke, stiller Standort).
  const now = opts.now || new Date();
  out.presence = await require("../lib/doku-events").trackPresence(pool, {
    now: now.getTime(),
    guard: (a) => {
      const g = intakeGuard.guardFor(intake.state, { customer_id: a.customer_id, location_id: a.device_location_id || a.location_id }, { now });
      return !!(g && g.hold);
    },
    demoAmong: (db, ids) => demoCustomers.among(db, ids),
  });
  return out;
}

async function runChecksLocked(pool, { logAudit, now: nowOverride } = {}) {
  return withLock(pool, LOCK_CHECKS, async (client) => {
    const started = Date.now();
    const now = nowOverride || new Date();
    // Nacheinander: EIN Client verträgt keine parallelen Abfragen (pg reiht sie nur still ein).
    // Demo-Kunden (lib/demo-customers.js): erfundene Agenten, die sich nie melden — kein Urteil,
    // kein Alarm, kein Beitrag zur Eingangslage und zu „Standort offline".
    const allSnapshots = await loadSnapshots(client, null);
    const demo = await demoCustomers.among(client, allSnapshots.map((s) => s.customer_id));
    const snapshots = allSnapshots.filter((s) => !demo.has(s.customer_id));
    // hold_id: Check in der Bedenkzeit (lib/rmm-hold.js) — läuft erst nach Ablauf.
    const checkRows = await client.query(`SELECT * FROM rmm_checks WHERE enabled AND hold_id IS NULL`);
    const stateRows = await client.query(`SELECT * FROM rmm_check_state`);
    // Doppelt überwacht (Backup-Überwachung, Welle 2): wo die Datensicherung ein Gerät schon
    // überwacht, schweigt die ältere Check-Vorlage „Backup-Überwachung Server" (backups.supersedes).
    const backupCovered = checkRows.rows.some((c) => backups.LEGACY_KEYS.has(c.template_key))
      ? await require("./backup-engine").coveredDevices(client).catch(() => new Set())
      : new Set();
    // Ebenso die Check-Art „Defender deaktiviert" (defender_off): wo die Virenschutz-Überwachung ein
    // Gerät frisch prüft, schweigt sie (av.supersedes) — keine Fehlalarme bei Drittanbietern. Die
    // Ereignis-Checks für Defender-Erkennungen alarmieren weiter (av-engine ergänzt deren Alarm).
    const avCovered = checkRows.rows.some((c) => av.maySupersede(c))
      ? await require("./av-engine").coveredDevices(client).catch(() => new Set())
      : new Set();
    // Lebende Alarme (höchstens einer je Check×Gerät, idx_alerts_live_unique) samt Behebung —
    // für Wiederöffnen, Auflösen und die Eskalation (Kap. 71) in EINER Abfrage.
    const aliveRows = await client.query(
        `SELECT al.id, al.check_id, al.general_device_id, al.status, al.suppressed_until, al.escalated_at,
                al.remediation_command_id, c.status AS command_status, c.finished_at AS command_finished_at
           FROM rmm_alerts al LEFT JOIN rmm_commands c ON c.id = al.remediation_command_id
          WHERE al.status IN ('open', 'acknowledged', 'suppressed') AND al.check_id IS NOT NULL`);
    const state = new Map(stateRows.rows.map((s) => [`${s.check_id}:${s.general_device_id}`, s]));
    const aliveAlerts = new Map(aliveRows.rows.map((a) => [`${a.check_id}:${a.general_device_id}`, a]));
    // R5/R6 (Migration 038): Ausnahmen je Gerät, Gruppen der Checks mit Gruppen-Geltungsbereich und
    // die Geräte, die gerade in Wartung stehen — je EINE Abfrage.
    const overrides = new Map((await client.query(`SELECT * FROM rmm_check_overrides`)).rows
      .map((o) => [`${o.check_id}:${o.general_device_id}`, o]));
    const groupIds = [...new Set(checkRows.rows.map((c) => c.scope_group_id).filter(Boolean))];
    const groups = new Map(groupIds.length
      ? (await client.query(`SELECT id, rules FROM rmm_device_groups WHERE id = ANY($1::int[])`, [groupIds])).rows.map((g) => [g.id, g])
      : []);
    const groupMatch = (groupId, dev) => {
      const g = groups.get(groupId);
      return !!g && deviceGroups.matchesGroup(g.rules, dev, now.getTime());
    };
    const inMaintenance = await maintenance.devicesInMaintenance(client, now);
    let opened = 0, reopened = 0, resolved = 0, evaluated = 0, heldByMaintenance = 0, heldByIntake = 0;
    // P0-2: Lage des Eingangs (Wiederanlauf, Eingangslücke, stille Standorte) vor der Auswertung.
    const intakeEvents = intakeGuard.assess(intake.state, snapshots, { now });
    // Angehaltene Offline-Urteile je stillem Standort — daraus werden Sammelalarme.
    const siteHeld = new Map();
    // Geänderte Zustände, je Check×Gerät höchstens einmal (ON CONFLICT darf dieselbe Zeile nicht
    // zweimal treffen; SNMP-Ziele desselben Geräts werden vorher zu einem Urteil zusammengefasst).
    const dirty = new Map();

    // Skript-Checks (Kap. 66): die Ergebnisse der letzten Prüfläufe in EINER Abfrage.
    const lastIds = stateRows.rows.map((s) => s.last_command_id).filter(Boolean);
    const scriptRuns = new Map(lastIds.length
      ? (await client.query(`SELECT id, status, exit_code, output, finished_at FROM rmm_commands WHERE id = ANY($1::uuid[])`, [lastIds])).rows.map((r) => [r.id, r])
      : []);
    // Was nach dem COMMIT passieren soll: Befehle einreihen (Prüfskripte, Behebungen). Erst nach
    // dem COMMIT, damit der geweckte Long-Poll des Agenten die Zeile auch sieht.
    const actions = [];
    // Alarm → Ticket (Paket alarm-ticket): geöffnete/aufgelöste Alarme, gemeldet NACH dem COMMIT
    // (lib/alert-tickets.js entscheidet anhand der Auto-Regel des Checks bzw. eines schon
    // vorhandenen Tickets, ob wirklich gemeldet wird).
    const ticketEvents = [];

    // AP-4: vor der Auswertung und AUSSERHALB der Transaktion unten — ein Fehler beim Aufräumen
    // darf den Check-Lauf nicht mitnehmen (dieselbe Lehre wie bei runRetention, Befund 8).
    // Bewusst hier und nicht in einem eigenen Intervall: server.js ruft runChecks() bereits jede
    // Minute auf, und eine zweite Schleife für eine Anweisung wäre eine Schleife zu viel.
    let expired = 0;
    try {
      expired = await expireStaleCommands(client);
    } catch (err) {
      console.error("Abgelaufene Befehle aufräumen fehlgeschlagen:", err.message);
    }

    // Ein Check×Gerät: Urteil → Schritt → Alarm. Gemeinsam für Agenten-Geräte und SNMP-Ziele.
    // target: { deviceId, customerId, name, agentId, metrics } (agentId/metrics nur bei Agenten).
    async function apply(check, target, v) {
      evaluated++;
      const key = `${check.id}:${target.deviceId}`;
      const st = state.get(key);
      const alive = aliveAlerts.get(key) || null;
      // Ältere Zeilen (vor Migration 035) kennen last_sample_at nicht. Beim Prüfskript war bis
      // dahin last_evaluated_at die Marke für "schon ausgewertet".
      const prevSample = st?.last_sample_at || (check.type === "script_check" ? st?.last_evaluated_at : null);
      const prev = st ? { failures: st.consecutive_failures, value: st.last_value, sampleAt: prevSample, unknownSince: st.unknown_since } : null;
      const step = checks.stepCheck(prev, v, {
        threshold: check.failure_threshold, now,
        alive: alive ? { status: alive.status, suppressedUntil: alive.suppressed_until } : null,
      });
      if (step.changed || !st) {
        dirty.set(key, { checkId: check.id, deviceId: target.deviceId, failures: step.state.failures, value: step.state.value,
          sampleAt: step.state.sampleAt, unknownSince: step.state.unknownSince });
      }
      const audit = (action, detail) => logAudit && logAudit(client, { customerId: target.customerId, entityType: "rmm_alerts",
        entityName: target.name, action, deviceId: target.deviceId, agentId: target.agentId || undefined, detail, actor: "system" });

      // Wartungsmodus (R6): der Zähler läuft weiter (oben geschrieben), aber kein Alarm öffnet sich,
      // nichts eskaliert, keine Behebung. Nach dem Fenster öffnet die nächste neue Fehl-Messung den
      // Alarm (stepCheck: failures >= threshold und kein lebender Alarm).
      // Ausnahme „immer melden" (Re-Audit R1, N1): Sicherheits- und Backup-Checks öffnen auch im
      // Fenster — eine zweiwöchige Migration darf die Ransomware-Erkennung nicht blind machen. Nur
      // Eskalation und automatische Behebung bleiben im Fenster aus.
      const maint = inMaintenance.has(target.deviceId);
      const always = maint && checks.alwaysReports(check);
      if (maint && !always && (step.action === "open" || step.action === "reopen" || step.action === "persist")) {
        if (step.action !== "persist") heldByMaintenance++;
        return;
      }
      if (always && step.action === "persist") return;

      if (step.action === "open" || step.action === "reopen") {
        const res = step.action === "reopen"
          // Unterdrückung abgelaufen, Fehler besteht: derselbe Alarm wird wieder offen (opened_at
          // neu, damit die Benachrichtigung ihn als frisch erkennt, lib/alert-notifier.js).
          ? await client.query(
            `UPDATE rmm_alerts SET status = 'open', suppressed_until = NULL, opened_at = now(), detail = $2
              WHERE id = $1 AND status = 'suppressed' RETURNING id`,
            [alive.id, `Wert: ${v.value}`])
          // Kein lebender Alarm (nie einer oder von Hand aufgelöst): ein neuer.
          : await client.query(
            `INSERT INTO rmm_alerts (customer_id, general_device_id, device_name, check_id, title, detail, severity)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (check_id, general_device_id) WHERE status IN ('open', 'acknowledged', 'suppressed') DO NOTHING
             RETURNING id`,
            [target.customerId, target.deviceId, target.name, check.id, check.name, `Wert: ${v.value}`, check.severity]);
        if (res.rowCount > 0) {
          if (step.action === "reopen") reopened++; else opened++;
          // Alle Öffnungen nach flush(): das Ereignis-Rückgrat bekommt jede (alarm.raised); an
          // tickets meldet lib/alert-tickets.js nur nach der Ticket-Regel des Checks (P7): „nie"
          // gar nicht, Kundenvorgabe und „immer" nach dem Kundenschalter (wantsFiring).
          ticketEvents.push({ alertId: res.rows[0].id, state: "firing" });
          await audit(step.action === "reopen" ? "alert-reopened" : "alert-opened",
            `${check.name} (${check.severity}): ${v.value}${step.action === "reopen" ? " — Unterdrückung abgelaufen, Problem besteht weiter" : ""}`);
          // Kap. 71: Check → Behebung. Ob sie läuft, entscheiden Feature Flag und Richtlinie des
          // Geräts (nach dem COMMIT, in runActions). SNMP-Ziele haben keinen Agenten.
          if (check.remediation && target.agentId && !maint) actions.push({ kind: "remediation", check, dev: target.dev, alertId: res.rows[0].id });
        }
      } else if (step.action === "persist" && alive && alive.remediation_command_id && alive.status !== "suppressed") {
        // Alarm steht. Hat die Behebung ihr Ergebnis und der Check scheitert zwei Messungen
        // später immer noch, wird eskaliert (Kap. 71: "fehlgeschlagen → escalation") — einmal.
        // Nur auf eine Messung NACH der Behebung hin (Review 2026-09-23, Befund 7).
        // Empfangszeit (P1-5): der Vergleich mit command_finished_at (Serverzeit) darf nicht an
        // der Uhr des Agenten hängen.
        const fresh = check.type === "script_check" ||
          (target.metrics?.collected_at && alive.command_finished_at &&
           checks.sampleTime(target.metrics) > new Date(alive.command_finished_at));
        if (fresh && !alive.escalated_at && ["success", "failed", "warning", "expired"].includes(alive.command_status) &&
            step.state.failures >= check.failure_threshold + 2) {
          await client.query(
            `UPDATE rmm_alerts SET severity = 'critical', escalated_at = now(),
                    detail = detail || ' — automatische Behebung ohne Erfolg (' || $2 || ')' WHERE id = $1`,
            [alive.id, alive.command_status]);
          alive.escalated_at = now;
          await audit("alert-escalated", `${check.name}: Behebung ${alive.command_status}, Problem besteht weiter → kritisch`);
        }
      } else if (step.action === "resolve" || step.action === "resolve-unknown") {
        const unknown = step.action === "resolve-unknown";
        const upd = await client.query(
          `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'auto'${unknown ? ", detail = detail || $2" : ""}
            WHERE id = $1 AND status IN ('open', 'acknowledged', 'suppressed') RETURNING id`,
          unknown ? [alive.id, " — geschlossen: Zustand seit über 24 h unbekannt (keine aktuellen Messwerte)"] : [alive.id]);
        if (upd.rowCount > 0) {
          resolved++;
          // Re-Audit R1 (N8): „Zustand unbekannt" ist keine Erholung — das Gerät ist nur still, das
          // Problem (Platte voll, Dienst tot) kann weiter bestehen. tickets vermerkt es als interne
          // Notiz und löst das Ticket NICHT automatisch.
          ticketEvents.push({ alertId: alive.id, state: unknown ? "stale" : "resolved" });
          await audit("alert-resolved", unknown
            ? `${check.name}: Zustand unbekannt (${v.value}) — automatisch geschlossen`
            : `${check.name}: wieder in Ordnung (${v.value})`);
        }
      }
    }

    let sites = { opened: 0, resolved: 0 };
    await client.query("BEGIN");
    try {
      // R5: gilt ein Check (nach Geltungsbereich oder Ausnahme) nicht mehr für ein Gerät, schließt
      // sich ein dort noch lebender Alarm — sonst stünde er für immer, weil ihn keine Messung mehr
      // auflöst.
      async function resolveOutOfScope(check, target, why) {
        const alive = aliveAlerts.get(`${check.id}:${target.deviceId}`);
        if (!alive) return;
        aliveAlerts.delete(`${check.id}:${target.deviceId}`);
        const upd = await client.query(
          `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'auto', detail = detail || $2
            WHERE id = $1 AND status IN ('open', 'acknowledged', 'suppressed') RETURNING id`,
          [alive.id, ` — geschlossen: ${why}`]);
        if (upd.rowCount === 0) return;
        resolved++;
        ticketEvents.push({ alertId: alive.id, state: "resolved" });
        if (logAudit) {
          await logAudit(client, { customerId: target.customerId, entityType: "rmm_alerts", entityName: target.name, action: "alert-resolved",
            deviceId: target.deviceId, agentId: target.agentId || undefined, detail: `${check.name}: ${why} — automatisch geschlossen`, actor: "system" });
        }
      }

      for (const baseCheck of checkRows.rows) {
        if (checks.SNMP_TYPES.includes(baseCheck.type)) continue;   // eigene Schleife unten
        for (const dev of snapshots) {
          if (baseCheck.customer_id !== null && baseCheck.customer_id !== dev.customer_id) continue;
          const target = { deviceId: dev.id, customerId: dev.customer_id, name: dev.name, agentId: dev.agent.id, metrics: dev.metrics, dev };
          if (!checks.checkApplies(baseCheck, dev, { groupMatch })) {
            await resolveOutOfScope(baseCheck, target, "Check gilt nicht mehr für dieses Gerät");
            continue;
          }
          const check = checks.applyOverride(baseCheck, overrides.get(`${baseCheck.id}:${dev.id}`));
          if (!check) {
            await resolveOutOfScope(baseCheck, target, "Gerät ist von diesem Check ausgenommen");
            continue;
          }
          if (av.supersedes(check, dev.id, avCovered)) {
            await apply(check, target, av.supersededVerdict(now));
            continue;
          }
          if (backups.supersedes(check, dev.id, backupCovered)) {
            // Kein Prüfskript mehr, kein Alarm; der Wert am Check-Zustand sagt, warum. Ein offener
            // Alarm dieses Checks schließt sich (Urteil „in Ordnung").
            await apply(check, target, backups.supersededVerdict(now));
            continue;
          }
          const st = state.get(`${check.id}:${dev.id}`);
          let scriptResult = null;
          if (check.type === "script_check") {
            const last = st?.last_command_id ? scriptRuns.get(st.last_command_id) : null;
            // "warning" ist ein finaler Zustand wie success/failed (Skriptbibliothekskonvention,
            // docs/module/doku.md) — ohne sie hier stünde ein dauerhaft warnendes Skript nie wieder
            // als "fertig" da, und der nächste Prüflauf würde nicht mehr eingereiht.
            const lastDone = last && ["success", "failed", "warning", "expired", "cancelled"].includes(last.status);
            // Nächster Prüflauf fällig und keiner mehr unterwegs → einreihen (nach dem COMMIT).
            if ((!st?.next_due_at || new Date(st.next_due_at) <= now) && (!last || lastDone)) {
              actions.push({ kind: "script-check", check, dev });
            }
            // Abgelaufene/abgebrochene Läufe sind kein Urteil über das Gerät (es war aus), nur
            // über den Lauf. Ob das Ergebnis neu ist, entscheidet stepCheck() über finished_at;
            // bleibt es zu lange aus, wird der Zustand "unbekannt" (verdict, lastSampleAt).
            if (lastDone && ["success", "failed", "warning"].includes(last.status)) scriptResult = last;
          }
          const v = checks.verdict(check, { metrics: dev.metrics, agent: dev.agent, hardware: dev.hardware, now, scriptResult,
            lastSampleAt: st?.last_sample_at || st?.last_evaluated_at || null,
            offlineGuard: check.type === "agent_offline_minutes" ? intakeGuard.guardFor(intake.state, dev, { now }) : null });
          if (v.held) {
            heldByIntake++;
            if (v.held === "site" && !inMaintenance.has(dev.id)) {
              if (!siteHeld.has(v.siteKey)) siteHeld.set(v.siteKey, { children: [] });
              siteHeld.get(v.siteKey).children.push({ device: dev.name, severity: check.severity, ticketMode: check.ticket_mode || "inherit" });
            }
          }
          if (v.pending) continue;
          await apply(check, target, v);
        }
      }
      // SNMP-Checks (Agent 2.6): je eingerichtetem SNMP-Ziel statt je Agenten-Gerät. Zustand und
      // Alarm hängen am dokumentierten Gerät des Ziels — dieselbe Tabelle, dieselbe Logik wie oben
      // (Wiederöffnen, Frische, Audit beim Auflösen; Tiefe-Runde R2).
      const snmpChecks = checkRows.rows.filter((c) => checks.SNMP_TYPES.includes(c.type));
      if (snmpChecks.length) {
        const allTargets = (await client.query(
          `SELECT t.id, t.customer_id, t.general_device_id, t.profile, t.oid_profile_id, gd.name AS device_name, gd.location_id, s.ok, s.error, s.collected_at, s.data
             FROM rmm_snmp_targets t JOIN general_devices gd ON gd.id = t.general_device_id
             JOIN customers c ON c.id = t.customer_id AND c.deleted_at IS NULL
             LEFT JOIN rmm_snmp_status s ON s.target_id = t.id WHERE t.enabled`)).rows;
        const demoSnmp = await demoCustomers.among(client, allTargets.map((t) => t.customer_id));
        const targets = allTargets.filter((t) => !demoSnmp.has(t.customer_id));
        for (const check of snmpChecks) {
          // Je dokumentiertem Gerät EIN Urteil über alle seine Ziele (checks.combineVerdicts).
          const byDevice = new Map();
          for (const t of targets) {
            if (check.customer_id !== null && check.customer_id !== t.customer_id) continue;
            // Eigene OIDs (Agent 2.9, Nr. 16): nur Ziele mit OID-Profil, sonst stünde je Drucker ein „kein OID-Profil“.
            if (check.type === "snmp_oid_threshold" && !t.oid_profile_id) continue;
            const v = checks.snmpVerdict(check, t.collected_at ? { ok: t.ok, error: t.error, collected_at: t.collected_at, data: t.data } : null, now);
            // P0-2: „kein Ergebnis seit 20 min" heißt nur „der Poller ist still". Ist er es, weil
            // WIR nicht zuhören oder weil sein Standort offline ist, kein Alarm je Drucker/USV/Switch.
            if (check.type === "snmp_unreachable" && v.failed && t.collected_at && now - new Date(t.collected_at) > checks.SNMP_STALE_MS) {
              const g = intakeGuard.guardFor(intake.state, { customer_id: t.customer_id, location_id: t.location_id }, { now });
              if (g && (g.hold || now - Math.max(new Date(t.collected_at).getTime(), g.since.getTime()) <= checks.SNMP_STALE_MS)) { heldByIntake++; continue; }
            }
            if (!byDevice.has(t.general_device_id)) byDevice.set(t.general_device_id, { t, verdicts: [] });
            byDevice.get(t.general_device_id).verdicts.push(v);
          }
          for (const { t, verdicts } of byDevice.values()) {
            const target = { deviceId: t.general_device_id, customerId: t.customer_id, name: t.device_name, agentId: null, metrics: null };
            const eff = checks.applyOverride(check, overrides.get(`${check.id}:${t.general_device_id}`));
            if (!eff) { await resolveOutOfScope(check, target, "Gerät ist von diesem Check ausgenommen"); continue; }
            await apply(eff, target, checks.combineVerdicts(verdicts));
          }
        }
      }
      sites = await syncSiteAlerts(client, { siteHeld, events: intakeEvents, now, logAudit, ticketEvents });
      opened += sites.opened;
      resolved += sites.resolved;
      for (const ev of intakeEvents) {
        const a = intakeAuditText(ev);
        if (a && logAudit) await logAudit(client, { entityType: "rmm_intake", entityName: "Agent-Eingang", action: a.action, detail: a.detail, result: a.result, actor: "system" });
      }
      await writeStates(client, [...dirty.values()]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    }
    const enqueued = await runActions(client, actions, { logAudit, now });
    return { ticketEvents, evaluated, written: dirty.size, opened, reopened, resolved, heldByMaintenance, heldByIntake, siteAlerts: sites,
      intakeEvents: intakeEvents.filter((e) => e.type === "gap-start" || e.type === "gap-end" || e.type === "startup-gap"),
      expired, enqueued, ms: Date.now() - started, devices: snapshots.length, checks: checkRows.rows.length };
  });
}

// Befehle, die der Check-Lauf auslöst: Prüfskripte und Behebungen. Jeder einzeln gekapselt — ein
// Gerät, dessen Richtlinie Skripte verbietet, darf die übrigen nicht aufhalten.
async function runActions(db, actions, { logAudit, now }) {
  let n = 0;
  const agents = new Map();
  const agentOf = async (id) => {
    if (!agents.has(id)) agents.set(id, (await db.query(`SELECT * FROM rmm_agents WHERE id = $1`, [id])).rows[0] || null);
    return agents.get(id);
  };
  for (const a of actions) {
    try {
      const agent = await agentOf(a.dev.agent.id);
      if (!agent) continue;
      if (a.kind === "script-check") {
        const v = (await db.query(`SELECT id, sha256 FROM rmm_script_versions WHERE id = $1`, [Number(a.check.params.versionId)])).rows[0];
        const interval = Math.max(5, Number(a.check.params.intervalMinutes) || 15);
        // Auch ohne Erfolg den nächsten Termin setzen: ein Gerät, auf dem Skripte verboten sind,
        // soll nicht jede Minute neu versucht werden.
        let commandId = null;
        if (v) {
          const out = await queue().enqueue(db, {
            agent, type: "RUN_SCRIPT", params: { versionId: v.id, sha256: v.sha256 }, scriptVersionId: v.id,
            createdBy: `Check: ${a.check.name}`, source: "check",
            expiresAt: new Date(now.getTime() + interval * 60000),
          });
          if (!out.error) { commandId = out.id; n++; }
        }
        await db.query(
          `INSERT INTO rmm_check_state (check_id, general_device_id, consecutive_failures, last_value, last_evaluated_at, last_command_id, next_due_at)
           VALUES ($1, $2, 0, '', now(), $3, now() + ($4 || ' minutes')::interval)
           ON CONFLICT (check_id, general_device_id) DO UPDATE
             SET last_command_id = COALESCE(EXCLUDED.last_command_id, rmm_check_state.last_command_id), next_due_at = EXCLUDED.next_due_at`,
          [a.check.id, a.dev.id, commandId, String(interval)]);
      } else if (a.kind === "remediation") {
        const ctx = { customerId: agent.customer_id, locationId: agent.location_id, deviceId: agent.general_device_id };
        if (!(await featureFlags.isEnabled(db, "auto_remediation", ctx))) continue;
        const step = a.check.remediation;
        const out = await queue().enqueue(db, {
          agent, type: step.type, params: step.params || {},
          scriptVersionId: step.type === "RUN_SCRIPT" ? step.params.versionId : null,
          createdBy: `Automatik: ${a.check.name}`, source: "automation", logAudit,
          auditDetail: `${step.type} als Behebung für „${a.check.name}“`,
        });
        await db.query(
          `UPDATE rmm_alerts SET remediation_command_id = $2, detail = detail || $3 WHERE id = $1`,
          [a.alertId, out.id || null, out.error ? ` — Behebung nicht möglich: ${out.error}` : ` — Behebung angestoßen: ${commandState.commandDef(step.type)?.label || step.type}`]);
        if (!out.error) n++;
      }
    } catch (err) {
      console.error(`Check-Aktion ${a.kind} (${a.check.name}) fehlgeschlagen:`, err.message);
    }
  }
  return n;
}

// Befund 8, dritte Schicht: jede Anweisung einzeln gekapselt.
//
// Vorher riss die erste scheiternde Anweisung den ganzen Job mit — und die erste ist die
// Verdichtung, die als einzige über agentengelieferte Werte rechnet. Ein Agent konnte damit
// alle sechs Löschanweisungen UND das endgültige Löschen gekündigter Kunden dauerhaft
// verhindern. Aufräumen ist eine Folge unabhängiger Schritte; ein kaputter Schritt darf die
// übrigen nicht mitnehmen. Der Fehler wird gemeldet, nicht verschluckt: er steht im Log und
// in der Ergebniszeile.
async function runRetention(pool) {
  return withLock(pool, LOCK_RETENTION, async (client) => {
    const out = [];
    for (const st of retention.statements()) {
      try {
        const { rowCount } = await client.query(st.sql);
        out.push(`${st.table} ${rowCount}`);
      } catch (err) {
        // Eine abgebrochene Anweisung lässt die Verbindung in einem Fehlerzustand zurück;
        // ohne ROLLBACK würde jede weitere Anweisung darauf nur noch "current transaction
        // is aborted" liefern.
        await client.query("ROLLBACK").catch(() => {});
        console.error(`Aufräumen: ${st.table} fehlgeschlagen:`, err.message);
        out.push(`${st.table} FEHLER`);
      }
    }
    return out;
  });
}

// Gruppen: Geräte eines Kunden (oder aller), die auf die Regeln passen. 60 s Cache je Schlüssel,
// weil das Dashboard je Kachel fragt.
const groupCache = new Map();
async function groupMembers(pool, group, customerId) {
  const key = `${group.id}:${customerId || "all"}`;
  const hit = groupCache.get(key);
  if (hit && hit.at > Date.now() - 60000) return hit.items;
  const snapshots = await loadSnapshots(pool, customerId || group.customer_id || null);
  const now = Date.now();
  const items = snapshots.filter((d) => deviceGroups.matchesGroup(group.rules, d, now));
  groupCache.set(key, { at: Date.now(), items });
  return items;
}
function invalidateGroupCache() { groupCache.clear(); }

module.exports = { loadSnapshots, snapshotOf, runChecks, runRetention, groupMembers, invalidateGroupCache, expireStaleCommands,
  noteStartup, intakeStatus, intakeState, resetIntake, intakeAuditText, SITE_ALERT_TITLE };
