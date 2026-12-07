"use strict";
// Daten für die Reiter Patching, Software und Aktivitäten (Gerät, Kunde, RMM gesamt) und die
// Karte „Ausgeführte Aktionen" — nur lesend, aus dem, was es schon gibt: Windows-Update-Zustände
// (rmm_device_patches, rmm_patch_approvals), WinGet-Zustand (rmm_swupdate_*), Softwarebestand und
// Schwachstellen (rmm_device_software, rmm_software_cves), Befehle/Jobs/Skripte (rmm_commands),
// Alarme, Fernsteuerung und der Doku-Verlauf (audit_log). Nichts wird hier erfasst oder geändert.
//
// Leistung (Ziel 3000 Geräte): jede Abfrage ist eine feste Zahl von SQL-Anweisungen, nie eine je
// Zeile. Die wirksame Richtlinie (Freigabe „Automatisch") rechnet die Anwendung aus EINER Abfrage
// aller Richtlinien-Ebenen, gemerkt je Rolle/Kunde/Standort/Gerät. Verschlüsselte Felder kommen
// nirgends vor; Skriptausgaben und Befehlsparameter mit Geheimnissen ebenfalls nicht.
const patches = require("../rmm/patches");
const policies = require("../rmm/policies");
const policyStore = require("../rmm/policy-store");
const text = require("./rmm-overview-text");
const { nameKey } = require("../rmm/software-inventory");

// --- Bausteine ---------------------------------------------------------------------------------------

// Platzhalter fortlaufend vergeben. Jeder Wert steht genau einmal in der Liste und wird über seine
// Nummer beliebig oft benutzt — so bleiben SQL-Text und Parameterliste im Gleichschritt (auch für
// LIMIT und OFFSET), und ein nicht benutzter Wert kann nicht entstehen.
function makeParams() {
  const list = [];
  return { list, add(value) { list.push(value); return `$${list.length}`; } };
}

// Kundenkreis (Rechte je Kunde): jeder Bereich trägt ihn als scope.kk (req.scope oder SYSTEM, gesetzt von
// resolveScope). Unbeschränkt: keine Bedingung (der SQL-Text bleibt wie bisher); sonst die feste Liste.
function kkConds(scope, col) {
  if (!scope.kk || typeof scope.kk.sql !== "function") throw new TypeError("rmm-overview-data: Kundenkreis fehlt (scope.kk)");
  const sql = scope.kk.sql(col);
  return sql === "TRUE" ? [] : [sql];
}

// Bedingungen auf einer Abfrage mit rmm_agents (Alias a).
function agentConds(scope, p, a = "a") {
  const w = [...kkConds(scope, `${a}.customer_id`)];
  if (scope.customerId) w.push(`${a}.customer_id = ${p.add(scope.customerId)}::int`);
  if (scope.agentIds) w.push(`${a}.id = ANY(${p.add(scope.agentIds)}::int[])`);
  return w;
}

// Bedingungen auf einer Tabelle mit eigenen Spalten customer_id / agent_id.
function colConds(scope, p, { customer, agent }) {
  const w = [...kkConds(scope, customer)];
  if (scope.customerId) w.push(`${customer} = ${p.add(scope.customerId)}::int`);
  if (scope.agentIds && agent) w.push(`${agent} = ANY(${p.add(scope.agentIds)}::int[])`);
  return w;
}

const AGENT_LIVE = `a.status IN ('active', 'quarantined')`;
const CUSTOMER_ALIVE = (col) => `${col} IN (SELECT id FROM customers WHERE deleted_at IS NULL)`;

// --- Mengen, die Karte „Ausgeführte Aktionen“ und Listen gemeinsam benutzen -----------------------------
// Jede Zahl der Karte führt auf eine Liste mit genau dieser Menge (Patching status=installed&days=, Aktivitäten
// kind=scripts|reboots|swupdates|remote&days=). Damit das nicht auseinanderläuft, bauen Zählung UND Liste ihre
// Bedingungen aus denselben Funktionen (Aliase: p Update, c Befehl, l Software-Update-Verlauf, s Fernsitzung,
// r Neustart-Rückfrage). Die Test-Suite hält Summe = Listenlänge je Bereich.

// „Skripte und Jobs“: erfolgreiche Skripte/Befehle und alles, was ein Job ausführt — außer dem, was eine eigene
// Zeile der Karte hat (Windows-/Software-Updates, Neustarts).
const SCRIPT_TYPES = ["RUN_SCRIPT", "RUN_POWERSHELL", "RUN_CMD"];
const OWN_LINE_TYPES = ["PATCH_INSTALL", "PATCH_SCAN", "WINGET_UPGRADE", "REBOOT", "REBOOT_PROMPT"];
function scriptsConds(p) {
  return [`c.status = 'success'`, `(c.type = ANY(${p.add(SCRIPT_TYPES)}::text[]) OR c.job_run_id IS NOT NULL)`, `c.type <> ALL(${p.add(OWN_LINE_TYPES)}::text[])`];
}
// „Neustarts“: erfolgreiche REBOOT-Befehle plus abgeschlossene Neustart-Rückfragen. Der REBOOT, den die
// Neustart-Steuerung nach Fristablauf selbst anlegt (source 'reboot'), gehört zu genau dieser Rückfrage
// und zählt nicht ein zweites Mal.
const rebootCommandConds = () => [`c.status = 'success'`, `c.type = 'REBOOT'`, `c.source <> 'reboot'`];
function rebootRequestConds(sinceP) {
  const w = [`r.status = 'done'`, `r.finished_at IS NOT NULL`];
  if (sinceP) w.push(`r.finished_at >= ${sinceP}::timestamptz`);
  return w;
}
// „Software-Updates“: erfolgreich (auch mit Neustart) aktualisierte Pakete.
const swupdateOkConds = () => [`l.outcome IN ('success', 'reboot')`];
// „Fernsteuerungen“: Sitzungen, die im Zeitraum endeten oder (noch offen) begannen.
const REMOTE_AT = "COALESCE(s.closed_at, s.opened_at)";
// „Windows-Updates installiert“: im Zeitraum installiert (Zeit der Installation, sonst der letzten Meldung).
const patchInstalledCond = (sinceP) => `(p.status IN ('installed', 'reboot_required') AND COALESCE(p.installed_at, p.last_seen_at) >= ${sinceP}::timestamptz)`;

// --- Bereich auflösen -------------------------------------------------------------------------------

// scope aus den geprüften Parametern → { scope } oder { notFound: true }.
//   agentIds  null = alle Agenten des Kunden bzw. aller Kunden; sonst genau diese (auch [] — ein
//             Schrankgerät hat keinen Agenten und damit keine Agent-Daten)
//   generalDeviceId / deviceKey / deviceName: das Gerät, wie die Oberfläche es adressiert
//   kk        Kundenkreis (PFLICHT: req.scope oder SYSTEM) — alle Abfragen des Bereichs filtern damit.
// Ein fremder Kunde verhält sich wie ein unbekannter: ohne Gerät leere Listen, mit Gerät notFound
// (vor jeder Abfrage).
async function resolveScope(pool, { customerId, device }, kk) {
  if (!kk || typeof kk.sql !== "function" || typeof kk.has !== "function") throw new TypeError("resolveScope: Kundenkreis fehlt (kk)");
  const scope = { customerId: customerId || null, agentIds: null, generalDeviceId: null, deviceKey: null, deviceName: "", rack: null, device: device || null, kk };
  if (!device) return { scope };
  if (customerId && !kk.has(customerId)) return { notFound: true };
  if (device.kind === "g") {
    const gd = (await pool.query(`SELECT id, name FROM general_devices WHERE id = $1 AND customer_id = $2`, [device.id, customerId])).rows[0];
    if (!gd) return { notFound: true };
    const agents = (await pool.query(`SELECT id FROM rmm_agents WHERE general_device_id = $1 AND customer_id = $2 ORDER BY id`, [gd.id, customerId])).rows;
    scope.agentIds = agents.map((r) => r.id);
    scope.generalDeviceId = gd.id;
    scope.deviceKey = String(gd.id);
    scope.deviceName = gd.name;
    return { scope };
  }
  if (device.kind === "a") {
    const ag = (await pool.query(`SELECT id, hostname, general_device_id FROM rmm_agents WHERE id = $1 AND customer_id = $2`, [device.id, customerId])).rows[0];
    if (!ag) return { notFound: true };
    scope.agentIds = [ag.id];
    scope.generalDeviceId = ag.general_device_id || null;
    scope.deviceKey = text.deviceKey({ generalDeviceId: ag.general_device_id, agentId: ag.id });
    scope.deviceName = ag.hostname || `Agent #${ag.id}`;
    return { scope };
  }
  const rack = (await pool.query(
    `SELECT d.id, d.name FROM devices d JOIN racks r ON r.id = d.rack_id WHERE d.id = $1 AND r.customer_id = $2`, [device.id, customerId])).rows[0];
  if (!rack) return { notFound: true };
  scope.agentIds = [];
  scope.rack = { id: rack.id, name: rack.name };
  scope.deviceKey = `r${rack.id}`;
  scope.deviceName = rack.name;
  return { scope };
}

// --- Richtlinie je Zeile (ohne eine Abfrage je Gerät) -------------------------------------------------

async function loadPolicyRows(pool) {
  return (await pool.query(`SELECT scope, role, customer_id, location_id, general_device_id, settings FROM rmm_policies`)).rows;
}

// Wie policy-store.loadLayers, nur im Speicher: dieselben fünf Ebenen, dieselbe Vererbung
// (policies.effectivePolicy), gemerkt je Rolle/Kunde/Standort/Gerät.
function policyResolver(policyRows) {
  const cache = new Map();
  return function valuesFor(r) {
    const role = policyStore.roleOf({ role: r.a_role, detected_role: r.a_detected_role, os: r.a_os, device_type: r.a_device_type });
    const loc = r.location_id || 0;
    const key = `${role}|${r.customer_id}|${loc}|${r.general_device_id || 0}`;
    let values = cache.get(key);
    if (!values) {
      const layers = policyRows.filter((p) => (
        p.scope === "global"
        || (p.scope === "role" && p.role === role)
        || (p.scope === "customer" && p.customer_id === r.customer_id)
        || (p.scope === "location" && p.location_id === loc)
        || (p.scope === "device" && p.general_device_id === r.general_device_id)
      )).map((p) => ({ scope: p.scope, label: "", settings: p.settings || {} }));
      values = policies.effectivePolicy(layers).values;
      cache.set(key, values);
    }
    return values;
  };
}

// --- Windows-Updates ----------------------------------------------------------------------------------

// Rohzustände (rmm_device_patches.status) je gewünschtem Zustand — nur als Vorfilter für die Seite,
// damit der Standardaufruf (ausstehend) nicht den ganzen Bestand liest. Feste Wörter, nie Eingabe.
const RAW_FOR_STATUS = {
  open: ["detected", "installing", "failed"],
  pending: ["detected", "installing"],
  failed: ["failed"],
  rejected: ["detected", "installing", "failed"],
  installed: ["installed", "reboot_required"],
};
const sqlList = (words) => words.map((w) => `'${w}'`).join(", ");

// Eine Zeile je Gerät × Update mit abgeleitetem Zustand. Freigabe: die Zeile des Kunden gewinnt vor
// der globalen (wie patches.decide); beides sind Verbunde über die kleine Freigabetabelle, keine
// Abfrage je Zeile.
function patchBaseSql(scope, query, p, { withCategory = true, rawStatuses = null, installedSince }) {
  const where = [
    `(p.status IN ('detected', 'installing', 'failed') OR ${patchInstalledCond(p.add(installedSince))})`,
    AGENT_LIVE,
    ...agentConds(scope, p),
  ];
  if (rawStatuses) where.push(`p.status IN (${sqlList(rawStatuses)})`);
  if (query.q) {
    const t = p.add(query.q.toLowerCase());
    const kb = /^kb\s*(\d+)$/i.exec(query.q);
    const kbTerm = kb ? p.add(kb[1]) : t;
    where.push(`(strpos(lower(p.title), ${t}::text) > 0 OR strpos(lower(p.kb), ${kbTerm}::text) > 0
      OR strpos(lower(a.hostname), ${t}::text) > 0 OR strpos(lower(COALESCE(gd.name, '')), ${t}::text) > 0 OR strpos(lower(c.name), ${t}::text) > 0)`);
  }
  if (withCategory && query.category) {
    where.push(`EXISTS (SELECT 1 FROM unnest(p.categories) cat WHERE lower(cat) = ANY(${p.add(text.categoryAliases(query.category))}::text[]))`);
  }
  return `SELECT z.*, CASE WHEN z.raw_status IN ('installed', 'reboot_required') THEN 'installed'
                          WHEN z.ap_decision = 'declined' THEN 'rejected'
                          WHEN z.raw_status = 'failed' THEN 'failed'
                          ELSE 'pending' END AS status
     FROM (
       SELECT p.agent_id, p.update_id, p.title, p.kb, p.severity, p.categories, p.update_type, p.released_at, p.installed_at,
              p.first_seen_at, p.status AS raw_status, p.attempts, p.last_result,
              a.customer_id, c.name AS customer_name, a.hostname, a.general_device_id,
              a.role AS a_role, a.detected_role AS a_detected_role, a.os AS a_os, a.device_type AS a_device_type,
              COALESCE(gd.location_id, a.location_id) AS location_id, gd.name AS gd_name,
              CASE WHEN own.id IS NOT NULL THEN own.decision ELSE glob.decision END AS ap_decision,
              CASE WHEN own.id IS NOT NULL THEN own.defer_until ELSE glob.defer_until END AS ap_defer_until,
              CASE WHEN own.id IS NOT NULL THEN own.decided_at ELSE glob.decided_at END AS ap_decided_at,
              CASE WHEN own.id IS NOT NULL THEN own.decided_by ELSE glob.decided_by END AS ap_decided_by,
              CASE WHEN own.id IS NOT NULL THEN 'customer' WHEN glob.id IS NOT NULL THEN 'global' END AS ap_scope
         FROM rmm_device_patches p
         JOIN rmm_agents a ON a.id = p.agent_id
         JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
         LEFT JOIN general_devices gd ON gd.id = a.general_device_id
         LEFT JOIN rmm_patch_approvals own ON own.update_id = p.update_id AND own.customer_id = a.customer_id
         LEFT JOIN rmm_patch_approvals glob ON glob.update_id = p.update_id AND glob.customer_id IS NULL
        WHERE ${where.join(" AND ")}
     ) z`;
}

const PATCH_ORDER = `
  CASE b.status WHEN 'failed' THEN 0 WHEN 'pending' THEN 1 WHEN 'rejected' THEN 2 ELSE 3 END,
  CASE WHEN b.status = 'installed' THEN 0 ELSE CASE b.severity WHEN 'Critical' THEN 1 WHEN 'Important' THEN 2 WHEN 'Moderate' THEN 3 WHEN 'Low' THEN 4 ELSE 5 END END,
  CASE WHEN b.status = 'installed' THEN b.installed_at ELSE COALESCE(b.released_at, b.first_seen_at) END DESC NULLS LAST,
  lower(b.customer_name), lower(COALESCE(b.gd_name, b.hostname)), b.agent_id, b.update_id`;

function patchRow(r, { now, valuesFor }) {
  const approvals = r.ap_decision
    ? [{ customer_id: r.ap_scope === "customer" ? r.customer_id : null, decision: r.ap_decision, defer_until: r.ap_defer_until, decided_at: r.ap_decided_at }]
    : [];
  const values = valuesFor(r);
  const d = patches.decide(
    { severity: r.severity, categories: r.categories, update_type: r.update_type, title: r.title, first_seen_at: r.first_seen_at },
    approvals, values, r.customer_id, now);
  const key = text.deviceKey({ generalDeviceId: r.general_device_id, agentId: r.agent_id });
  return {
    customerId: r.customer_id,
    customerName: r.customer_name,
    device: key,
    deviceName: r.gd_name || r.hostname || `Agent #${r.agent_id}`,
    updateId: r.update_id,
    kb: text.kbLabel(r.kb),
    title: r.title,
    category: text.primaryCategory(r.categories),
    categories: r.categories || [],
    severity: r.severity || null,
    severityLabel: text.severityLabel(r.severity) || null,
    cvss: null,
    approval: text.approvalLabel(d.decision, d.source),
    releasedAt: text.iso(r.released_at),
    installedAt: text.iso(r.installed_at),
    status: r.status,
    detail: text.patchDetail(r, d, values),
    href: text.deviceHref(r.customer_id, key),
  };
}

async function loadPatches(pool, scope, query, { now = new Date() } = {}) {
  // days: Zeitraum der installierten Updates (Karte „Ausgeführte Aktionen“ führt mit status=installed&days=7 hierher).
  const windowDays = query.days || text.INSTALLED_WINDOW_DAYS;
  const installedSince = new Date(now.getTime() - windowDays * 86400000);
  const statuses = ["pending", "installed", "failed", "rejected"];

  const pc = makeParams();
  const countSql = `SELECT b.status, count(*)::int AS n FROM (${patchBaseSql(scope, query, pc, { installedSince })}) b GROUP BY b.status`;

  const pk = makeParams();
  const catSql = `SELECT lower(cat) AS raw, count(*)::int AS n
    FROM (${patchBaseSql(scope, query, pk, { withCategory: false, installedSince })}) b, unnest(b.categories) cat GROUP BY 1`;

  const counted = await Promise.all([pool.query(countSql, pc.list), pool.query(catSql, pk.list)]);
  const counts = { pending: 0, installed: 0, failed: 0, rejected: 0 };
  for (const r of counted[0].rows) counts[r.status] = r.n;
  // open = alles, was auf dem Gerät noch fehlt (ausstehend, fehlgeschlagen, abgelehnt): dieselbe Zahl
  // wie „Updates ausstehend“ im Lagebild (lib/patch-states.js) — die Zahl dort führt hierher.
  counts.open = counts.pending + counts.failed + counts.rejected;
  const total = query.status === "all" ? statuses.reduce((s, k) => s + counts[k], 0) : counts[query.status];

  // Kategorien für die Auswahl: nur die bekannten Klassen (Sicherheitsupdates …), zusammengefasst.
  const cats = new Map();
  for (const r of counted[1].rows) {
    const label = text.categoryLabel(r.raw);
    if (label) cats.set(label, (cats.get(label) || 0) + r.n);
  }
  const categories = [...cats.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "de"));

  let rows = [];
  if (total > 0) {
    const pp = makeParams();
    const raw = query.status === "all" ? null : RAW_FOR_STATUS[query.status];
    const base = patchBaseSql(scope, query, pp, { rawStatuses: raw, installedSince });
    const filter = query.status === "all" ? "" : query.status === "open" ? "WHERE b.status <> 'installed'" : `WHERE b.status = ${pp.add(query.status)}::text`;
    const sql = `SELECT b.* FROM (${base}) b ${filter} ORDER BY ${PATCH_ORDER} LIMIT ${pp.add(query.limit)}::int OFFSET ${pp.add(query.offset)}::int`;
    const page = (await pool.query(sql, pp.list)).rows;
    if (page.length) {
      const valuesFor = policyResolver(await loadPolicyRows(pool));
      rows = page.map((r) => patchRow(r, { now, valuesFor }));
    }
  }
  return { total, counts, categories, installedWindowDays: windowDays, rows };
}

// --- Software --------------------------------------------------------------------------------------

// Zeilen „Update verfügbar", die sich gezielt aktualisieren lassen: dieselbe Regel wie
// winget.unmanagedReason / swupdates.countOpen (Store-Pakete, gekürzte IDs, angeheftete und
// Zeilen ohne bekannte Version zählen nicht), damit die Zahl hier mit dem Lagebild übereinstimmt.
// Aus dem Zustand der Richtlinien-Abfrage (rmm_swupdate_state) plus dem letzten Rohstand
// (rmm_device_software_upgrades) für Geräte, die noch nie im neuen Zustand standen.
const UPGRADES_OPEN_SQL = `
  SELECT s.agent_id, s.package_id, s.name, s.installed_version AS version, s.available, s.status
    FROM rmm_swupdate_state s
   WHERE s.status IN ('detected', 'failed') AND s.available <> ''
     AND NOT s.truncated AND NOT s.pinned AND s.package_id NOT LIKE '%…'
     AND s.source IN ('', 'winget') AND s.available !~* '^(unknown|unbekannt)$'
  UNION ALL
  SELECT u.agent_id, u.package_id, u.name, u.version, u.available, 'detected'::text
    FROM rmm_device_software_upgrades u
   WHERE u.available <> '' AND u.available !~* '^(unknown|unbekannt)$'
     AND NOT EXISTS (SELECT 1 FROM rmm_swupdate_state s2 WHERE s2.agent_id = u.agent_id AND lower(s2.package_id) = lower(u.package_id))`;

// WinGet-IDs aus dem gesamten Zustand (auch bereits aktualisierte Pakete) — sie bleiben stehen.
const PACKAGE_IDS_SQL = `
  SELECT s.agent_id, s.package_id, s.name FROM rmm_swupdate_state s WHERE NOT s.truncated AND s.package_id NOT LIKE '%…'`;

function vulnInfo(r) {
  return { vulns: r.n, cvssMax: r.max_cvss == null ? null : Number(r.max_cvss), kev: r.kev === true };
}

const cmpText = (a, b) => String(a || "").localeCompare(String(b || ""), "de", { sensitivity: "base" });
// Herausgeber leer → ans Ende.
function sortByPublisher(rows) {
  return rows.sort((a, b) => (Number(!a.publisher) - Number(!b.publisher)) || cmpText(a.publisher, b.publisher) || cmpText(a.name, b.name) || cmpText(a.version, b.version));
}

function softwareCounts(rows) {
  return { all: rows.length, updates: rows.filter((r) => r.available).length, vulns: rows.filter((r) => r.vulns > 0).length };
}
function applySoftwareFilter(rows, filter) {
  if (filter === "updates") return rows.filter((r) => r.available);
  if (filter === "vulns") return rows.filter((r) => r.vulns > 0);
  return rows;
}

// Name → WinGet-ID aus dem Softwarekatalog (global und für diesen Kunden).
async function catalogIds(pool, customerId) {
  const rows = (await pool.query(
    `SELECT name, winget_id FROM rmm_software_catalog WHERE archived_at IS NULL AND (customer_id IS NULL OR customer_id = $1)`, [customerId || null])).rows;
  const map = new Map();
  for (const r of rows) { const k = nameKey(r.name); if (k && !map.has(k)) map.set(k, r.winget_id); }
  return map;
}

// Ein Gerät: je installiertem Programm eine Zeile.
async function loadDeviceSoftware(pool, scope, query) {
  const empty = { level: "device", total: 0, counts: { all: 0, updates: 0, vulns: 0 }, hasAgent: false, scannedAt: null, rows: [] };
  if (!scope.agentIds || !scope.agentIds.length) return empty;
  const agent = (await pool.query(
    `SELECT id, software_scanned_at FROM rmm_agents WHERE id = ANY($1::int[]) AND status <> 'revoked' ORDER BY last_seen_at DESC NULLS LAST, id DESC LIMIT 1`,
    [scope.agentIds])).rows[0];
  if (!agent) return empty;

  const [sw, vu, up, pk, cat] = await Promise.all([
    pool.query(`SELECT name, version, publisher, install_date, name_key FROM rmm_device_software WHERE agent_id = $1`, [agent.id]),
    pool.query(
      `SELECT v.name_key, v.version, count(DISTINCT v.cve_id)::int AS n, max(v.cvss) AS max_cvss, bool_or(v.kev) AS kev
         FROM rmm_software_cves v
         JOIN (SELECT DISTINCT name_key, version FROM rmm_device_software WHERE agent_id = $1) s ON s.name_key = v.name_key AND s.version = v.version
        GROUP BY v.name_key, v.version`, [agent.id]),
    pool.query(`SELECT * FROM (${UPGRADES_OPEN_SQL}) u WHERE u.agent_id = $1`, [agent.id]),
    pool.query(`SELECT * FROM (${PACKAGE_IDS_SQL}) x WHERE x.agent_id = $1`, [agent.id]),
    catalogIds(pool, scope.customerId),
  ]);
  const vulns = new Map(vu.rows.map((r) => [`${r.name_key}|${r.version}`, vulnInfo(r)]));
  const upgrades = new Map();
  for (const u of up.rows) { const k = nameKey(u.name); if (k && !upgrades.has(k)) upgrades.set(k, u); }
  const packages = new Map();
  for (const x of pk.rows) { const k = nameKey(x.name); if (k && !packages.has(k)) packages.set(k, x.package_id); }
  const perKey = new Map();
  for (const s of sw.rows) perKey.set(s.name_key, (perKey.get(s.name_key) || 0) + 1);

  let rows = sw.rows.map((s) => {
    const u = upgrades.get(s.name_key);
    // Mehrere Zeilen mit demselben Namensschlüssel (x86/x64): das Update gehört zu der mit der
    // gemeldeten Version, sonst zu allen.
    const applies = u && (perKey.get(s.name_key) === 1 || !u.version || u.version === s.version
      || !sw.rows.some((o) => o.name_key === s.name_key && o.version === u.version));
    const v = vulns.get(`${s.name_key}|${s.version}`);
    return {
      publisher: s.publisher || "",
      name: s.name,
      version: s.version || "",
      available: applies ? u.available : null,
      vulns: v ? v.vulns : 0,
      cvssMax: v ? v.cvssMax : null,
      kev: v ? v.kev : false,
      installedAt: text.installDateIso(s.install_date),
      wingetId: (u && u.package_id) || packages.get(s.name_key) || cat.get(s.name_key) || null,
    };
  });
  const needle = query.q.toLowerCase();
  if (needle) rows = rows.filter((r) => `${r.name} ${r.publisher}`.toLowerCase().includes(needle));
  sortByPublisher(rows);
  const counts = softwareCounts(rows);
  const filtered = applySoftwareFilter(rows, query.filter);
  return {
    level: "device", hasAgent: true, scannedAt: text.iso(agent.software_scanned_at), counts,
    total: filtered.length, rows: filtered.slice(query.offset, query.offset + query.limit),
  };
}

// Kunde oder alle: je Programm (nach normalisiertem Namen) zusammengefasst.
async function loadAggregateSoftware(pool, scope, query) {
  const liveConds = (p) => [`a.status <> 'revoked'`, CUSTOMER_ALIVE("a.customer_id"), ...agentConds(scope, p)];

  const g = makeParams();
  const gw = liveConds(g);
  if (query.q) {
    const needle = g.add(query.q.toLowerCase());
    gw.push(`(strpos(lower(s.name), ${needle}::text) > 0 OR strpos(lower(s.publisher), ${needle}::text) > 0)`);
  }
  const groupsSql = `SELECT s.name_key, min(s.name) AS name, max(s.publisher) AS publisher, count(DISTINCT s.agent_id)::int AS device_count,
        array_agg(DISTINCT s.version) FILTER (WHERE s.version <> '') AS versions
      FROM rmm_device_software s JOIN rmm_agents a ON a.id = s.agent_id
     WHERE ${gw.join(" AND ")}
     GROUP BY s.name_key`;

  const v = makeParams();
  const vulnSql = `SELECT x.name_key, count(DISTINCT x.cve_id)::int AS n, max(x.cvss) AS max_cvss, bool_or(x.kev) AS kev
      FROM rmm_software_cves x
     WHERE EXISTS (SELECT 1 FROM rmm_device_software s JOIN rmm_agents a ON a.id = s.agent_id
                    WHERE s.name_key = x.name_key AND s.version = x.version AND ${liveConds(v).join(" AND ")})
     GROUP BY x.name_key`;

  const u = makeParams();
  const upSql = `SELECT o.name, o.package_id, o.available, count(*)::int AS n
      FROM (${UPGRADES_OPEN_SQL}) o JOIN rmm_agents a ON a.id = o.agent_id
     WHERE ${liveConds(u).join(" AND ")}
     GROUP BY o.name, o.package_id, o.available`;

  const k = makeParams();
  const pkSql = `SELECT x.name, x.package_id, count(*)::int AS n
      FROM (${PACKAGE_IDS_SQL}) x JOIN rmm_agents a ON a.id = x.agent_id
     WHERE ${liveConds(k).join(" AND ")}
     GROUP BY x.name, x.package_id`;

  const cv = makeParams();
  const covSql = `SELECT count(*) FILTER (WHERE a.software_scanned_at IS NOT NULL)::int AS scanned, count(*)::int AS total
      FROM rmm_agents a WHERE ${liveConds(cv).join(" AND ")}`;

  const [groups, vu, up, pk, cat, cov] = await Promise.all([
    pool.query(groupsSql, g.list), pool.query(vulnSql, v.list), pool.query(upSql, u.list), pool.query(pkSql, k.list),
    catalogIds(pool, scope.customerId), pool.query(covSql, cv.list),
  ]);

  const vulns = new Map(vu.rows.map((r) => [r.name_key, vulnInfo(r)]));
  // Updates je Namensschlüssel: Geräte und höchste verfügbare Version.
  const updates = new Map();
  for (const r of up.rows) {
    const key = nameKey(r.name);
    if (!key) continue;
    const e = updates.get(key) || { count: 0, versions: [] };
    e.count += r.n;
    e.versions.push(r.available);
    updates.set(key, e);
  }
  // Häufigste WinGet-ID je Namensschlüssel, sonst die aus dem Softwarekatalog.
  const ids = new Map();
  for (const r of pk.rows) {
    const key = nameKey(r.name);
    if (!key) continue;
    const e = ids.get(key) || new Map();
    e.set(r.package_id, (e.get(r.package_id) || 0) + r.n);
    ids.set(key, e);
  }
  const bestId = (key) => {
    const e = ids.get(key);
    if (!e) return cat.get(key) || null;
    return [...e.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
  };

  const rows = groups.rows.map((r) => {
    const up1 = updates.get(r.name_key);
    const vl = vulns.get(r.name_key);
    const versions = (r.versions || []).sort((a, b) => text.compareVersions(b, a));
    return {
      publisher: r.publisher || "",
      name: r.name,
      versions: versions.slice(0, 12),
      versionCount: versions.length,
      deviceCount: r.device_count,
      updateCount: up1 ? Math.min(up1.count, r.device_count) : 0,
      available: up1 ? text.maxVersion(up1.versions) : null,
      vulns: vl ? vl.vulns : 0,
      cvssMax: vl ? vl.cvssMax : null,
      kev: vl ? vl.kev : false,
      wingetId: bestId(r.name_key),
    };
  });
  sortByPublisher(rows);
  const counts = softwareCounts(rows);
  const filtered = applySoftwareFilter(rows, query.filter);
  const coverage = cov.rows[0] || { scanned: 0, total: 0 };
  return {
    level: "aggregate", counts, coverage: { scanned: coverage.scanned, total: coverage.total },
    total: filtered.length, rows: filtered.slice(query.offset, query.offset + query.limit),
  };
}

// Geräte mit einem bestimmten Programm (Klick auf die Gerätezahl). program = Name aus der Liste.
async function loadProgramDevices(pool, scope, query) {
  const none = { level: "program", program: { name: query.program, publisher: "" }, total: 0, rows: [] };
  const key = nameKey(query.program);
  if (!key) return none;
  const p = makeParams();
  const w = [`s.name_key = ${p.add(key)}::text`, `a.status <> 'revoked'`, ...agentConds(scope, p)];
  const sql = `SELECT s.agent_id, s.name, s.version, s.publisher, s.install_date, s.name_key, a.customer_id, c.name AS customer_name, a.hostname,
        a.general_device_id, gd.name AS gd_name, count(*) OVER ()::int AS total_count
      FROM rmm_device_software s
      JOIN rmm_agents a ON a.id = s.agent_id
      JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
      LEFT JOIN general_devices gd ON gd.id = a.general_device_id
     WHERE ${w.join(" AND ")}
     ORDER BY lower(c.name), lower(COALESCE(gd.name, a.hostname)), s.agent_id, s.version, s.name
     LIMIT ${p.add(query.limit)}::int OFFSET ${p.add(query.offset)}::int`;
  const rows = (await pool.query(sql, p.list)).rows;
  if (!rows.length) return none;
  const total = rows[0].total_count;
  const agentIds = [...new Set(rows.map((r) => r.agent_id))];
  const versions = [...new Set(rows.map((r) => r.version))];
  const [vu, up, pk, cat] = await Promise.all([
    pool.query(
      `SELECT v.name_key, v.version, count(DISTINCT v.cve_id)::int AS n, max(v.cvss) AS max_cvss, bool_or(v.kev) AS kev
         FROM rmm_software_cves v WHERE v.name_key = $1 AND v.version = ANY($2::text[]) GROUP BY v.name_key, v.version`, [key, versions]),
    pool.query(`SELECT * FROM (${UPGRADES_OPEN_SQL}) u WHERE u.agent_id = ANY($1::int[])`, [agentIds]),
    pool.query(`SELECT * FROM (${PACKAGE_IDS_SQL}) x WHERE x.agent_id = ANY($1::int[])`, [agentIds]),
    catalogIds(pool, scope.customerId),
  ]);
  const vulns = new Map(vu.rows.map((r) => [`${r.name_key}|${r.version}`, vulnInfo(r)]));
  const upByAgent = new Map();
  for (const u of up.rows) if (nameKey(u.name) === key && !upByAgent.has(u.agent_id)) upByAgent.set(u.agent_id, u);
  const pkByAgent = new Map();
  for (const x of pk.rows) if (nameKey(x.name) === key && !pkByAgent.has(x.agent_id)) pkByAgent.set(x.agent_id, x.package_id);
  return {
    level: "program",
    program: { name: rows[0].name, publisher: rows[0].publisher || "" },
    total,
    rows: rows.map((r) => {
      const dev = text.deviceKey({ generalDeviceId: r.general_device_id, agentId: r.agent_id });
      const vl = vulns.get(`${r.name_key}|${r.version}`);
      const u = upByAgent.get(r.agent_id);
      return {
        customerId: r.customer_id, customerName: r.customer_name,
        device: dev, deviceName: r.gd_name || r.hostname || `Agent #${r.agent_id}`,
        version: r.version || "", available: u ? u.available : null,
        vulns: vl ? vl.vulns : 0, cvssMax: vl ? vl.cvssMax : null, kev: vl ? vl.kev : false,
        installedAt: text.installDateIso(r.install_date),
        wingetId: (u && u.package_id) || pkByAgent.get(r.agent_id) || cat.get(key) || null,
        href: text.deviceHref(r.customer_id, dev),
      };
    }),
  };
}

async function loadSoftware(pool, scope, query) {
  if (query.program) return loadProgramDevices(pool, scope, query);
  if (scope.device) return loadDeviceSoftware(pool, scope, query);
  return loadAggregateSoftware(pool, scope, query);
}

// --- Aktivitäten -------------------------------------------------------------------------------------

// Blättern nach Schlüssel (Zeit, Kennung), nicht nach Zeit allein: Einträge derselben Anfrage oder
// Transaktion tragen dieselbe Mikrosekunde, und eine Seitengrenze mitten darin würde sonst den Rest
// verschlucken. Jede Quelle liefert eine Kennung (tie, nur ASCII) und wird mit COLLATE "C" darüber
// sortiert — dieselbe Reihenfolge wie der Vergleich in mergeActivity.
const AT_US = (col) => `to_char((${col}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

// Zeitraum und Blätter-Marke als Bedingungen. col = Zeitspalte, tieExpr = SQL-Ausdruck der Kennung.
function timeConds(col, tieExpr, { sinceP, beforeP, tieP }) {
  // Ohne Untergrenze (days=all) bleiben Zeilen ohne diesen Zeitpunkt (Alarm nie bestätigt/behoben) draußen.
  const w = sinceP ? [`${col} >= ${sinceP}::timestamptz`] : [`${col} IS NOT NULL`];
  if (beforeP && tieP) {
    w.push(`(${col} < ${beforeP}::timestamptz OR (${col} = ${beforeP}::timestamptz AND (${tieExpr}) COLLATE "C" < ${tieP}::text COLLATE "C"))`);
  } else if (beforeP) {
    w.push(`${col} < ${beforeP}::timestamptz`);
  }
  return w;
}

// Platzhalter für Zeitraum und Marke einer Quelle.
function timeParams(p, since, before) {
  return {
    sinceP: since ? p.add(since) : null,   // null: ohne Zeitgrenze (days=all)
    beforeP: before ? p.add(before.at) : null,
    tieP: before && before.tie ? p.add(before.tie) : null,
  };
}

const order = (col, tieExpr) => `${col} DESC, (${tieExpr}) COLLATE "C" DESC`;

function deviceFields(scope, r) {
  if (scope.deviceKey) return { device: scope.deviceKey, deviceName: scope.deviceName };
  const key = text.deviceKey({ generalDeviceId: r.general_device_id, agentId: r.agent_id });
  return { device: key, deviceName: r.gd_name || r.hostname || r.device_name || "" };
}

function row(r, tie, a, d, customerId, customerName, href) {
  return { at: r.at, atUs: r.at_us, tie, ...a, customerId, customerName, ...d, href };
}

// kind: commands | updates | scripts | reboots. scripts und reboots sind die Mengen der Karte (alle Typen, nur erfolgreich).
async function commandRows(pool, scope, q, { since, kind }) {
  const special = kind === "scripts" || kind === "reboots";
  let kindConds;
  const p = makeParams();
  const tie = `'cmd:' || c.id::text`;
  if (special) {
    kindConds = kind === "scripts" ? scriptsConds(p) : rebootCommandConds();
  } else {
    let types = text.activityCommandTypes({ device: Boolean(scope.device) });
    if (kind === "commands") types = types.filter((t) => !text.UPDATE_COMMAND_TYPES.includes(t));
    else if (kind === "updates") types = types.filter((t) => text.UPDATE_COMMAND_TYPES.includes(t));
    if (!types.length) return [];
    kindConds = [
      `c.type = ANY(${p.add(types)}::text[])`,
      // WinGet-Aktualisierungen mit Verlaufszeile erscheinen dort je Paket (swupdateRows), nicht doppelt.
      `NOT (c.type = 'WINGET_UPGRADE' AND EXISTS (SELECT 1 FROM rmm_swupdate_log l WHERE l.command_id = c.id))`,
    ];
  }
  const w = [
    `c.finished_at IS NOT NULL`, `c.source NOT IN ('inventory', 'check')`,
    ...timeConds("c.finished_at", tie, timeParams(p, since, q.before)),
    ...kindConds,
    ...colConds(scope, p, { customer: "c.customer_id", agent: "c.agent_id" }),
  ];
  const sql = `SELECT c.id::text AS id, c.type, c.status, c.exit_code, c.created_by, c.source, c.params, c.finished_at AS at, ${AT_US("c.finished_at")} AS at_us,
        c.customer_id, cu.name AS customer_name, c.agent_id, a.hostname, a.general_device_id, gd.name AS gd_name,
        sc.name AS script_name, jr.job_name
      FROM rmm_commands c
      JOIN rmm_agents a ON a.id = c.agent_id
      JOIN customers cu ON cu.id = c.customer_id AND cu.deleted_at IS NULL
      LEFT JOIN general_devices gd ON gd.id = a.general_device_id
      LEFT JOIN rmm_script_versions sv ON sv.id = c.script_version_id
      LEFT JOIN rmm_scripts sc ON sc.id = sv.script_id
      LEFT JOIN rmm_job_runs jr ON jr.id = c.job_run_id
     WHERE ${w.join(" AND ")}
     ORDER BY ${order("c.finished_at", tie)} LIMIT ${p.add(q.limit + 1)}::int`;
  const rows = (await pool.query(sql, p.list)).rows;

  // Betroffene KB-Nummern der Windows-Update-Installationen in EINER Abfrage nachladen.
  const installs = rows.filter((r) => r.type === "PATCH_INSTALL" && r.params && Array.isArray(r.params.updateIds));
  const kbs = new Map();
  if (installs.length) {
    const agentIds = [...new Set(installs.map((r) => r.agent_id))];
    const ids = [...new Set(installs.flatMap((r) => r.params.updateIds.map((x) => String(x).toLowerCase())))].slice(0, 2000);
    const found = (await pool.query(
      `SELECT agent_id, lower(update_id) AS update_id, kb FROM rmm_device_patches WHERE agent_id = ANY($1::int[]) AND lower(update_id) = ANY($2::text[])`,
      [agentIds, ids])).rows;
    for (const f of found) kbs.set(`${f.agent_id}|${f.update_id}`, f.kb);
  }
  return rows.map((r) => {
    const list = r.type === "PATCH_INSTALL" && r.params && Array.isArray(r.params.updateIds)
      ? r.params.updateIds.map((x) => text.kbLabel(kbs.get(`${r.agent_id}|${String(x).toLowerCase()}`))).filter(Boolean) : [];
    const d = deviceFields(scope, r);
    return row(r, `cmd:${r.id}`, text.commandActivity({ ...r, kbs: list }), d, r.customer_id, r.customer_name, text.deviceHref(r.customer_id, d.device));
  });
}

// Abgeschlossene Neustart-Rückfragen (Karte „Neustarts“, Art reboots; auch in Alle und Befehle und Skripte).
async function rebootRequestRows(pool, scope, q, { since }) {
  const p = makeParams();
  const tie = `'reboot:' || r.id::text`;
  const tp = timeParams(p, since, q.before);
  const w = [
    ...rebootRequestConds(null),
    ...timeConds("r.finished_at", tie, tp),
    ...colConds(scope, p, { customer: "r.customer_id", agent: "r.agent_id" }),
  ];
  const sql = `SELECT r.id, r.reason, r.requested_by, r.finished_at AS at, ${AT_US("r.finished_at")} AS at_us, r.customer_id, cu.name AS customer_name,
        r.agent_id, a.hostname, a.general_device_id, gd.name AS gd_name
      FROM rmm_reboot_requests r
      JOIN rmm_agents a ON a.id = r.agent_id
      JOIN customers cu ON cu.id = r.customer_id AND cu.deleted_at IS NULL
      LEFT JOIN general_devices gd ON gd.id = a.general_device_id
     WHERE ${w.join(" AND ")}
     ORDER BY ${order("r.finished_at", tie)} LIMIT ${p.add(q.limit + 1)}::int`;
  return (await pool.query(sql, p.list)).rows.map((r) => {
    const d = deviceFields(scope, r);
    return row(r, `reboot:${r.id}`, text.rebootRequestActivity(r), d, r.customer_id, r.customer_name, text.deviceHref(r.customer_id, d.device));
  });
}

async function swupdateRows(pool, scope, q, { since, okOnly = false }) {
  const p = makeParams();
  const tie = `'swu:' || l.id::text`;
  const w = [
    ...timeConds("l.created_at", tie, timeParams(p, since, q.before)),
    ...(okOnly ? swupdateOkConds() : []),
    ...colConds(scope, p, { customer: "l.customer_id", agent: "l.agent_id" }),
  ];
  const sql = `SELECT l.id, l.customer_id, cu.name AS customer_name, l.agent_id, a.general_device_id, l.hostname, gd.name AS gd_name,
        l.package_id, l.name, l.from_version, l.to_version, l.outcome, l.reason, l.created_by, l.created_at AS at, ${AT_US("l.created_at")} AS at_us
      FROM rmm_swupdate_log l
      JOIN customers cu ON cu.id = l.customer_id AND cu.deleted_at IS NULL
      LEFT JOIN rmm_agents a ON a.id = l.agent_id
      LEFT JOIN general_devices gd ON gd.id = a.general_device_id
     WHERE ${w.join(" AND ")}
     ORDER BY ${order("l.created_at", tie)} LIMIT ${p.add(q.limit + 1)}::int`;
  return (await pool.query(sql, p.list)).rows.map((r) => {
    const d = deviceFields(scope, r);
    return row(r, `swu:${r.id}`, text.swupdateActivity(r), d, r.customer_id, r.customer_name, text.deviceHref(r.customer_id, d.device));
  });
}

// Jede Zeit eines Alarms (geöffnet, bestätigt, behoben) ist ein eigenes Ereignis: drei Zweige mit
// eigener Zeitspalte, je auf ihren Index begrenzt, dann zusammen sortiert.
async function alertRows(pool, scope, q, { since }) {
  const p = makeParams();
  const base = [CUSTOMER_ALIVE("al.customer_id"), ...kkConds(scope, "al.customer_id")];
  if (scope.customerId) base.push(`al.customer_id = ${p.add(scope.customerId)}::int`);
  if (scope.device) base.push(scope.generalDeviceId ? `al.general_device_id = ${p.add(scope.generalDeviceId)}::int` : "false");
  const tp = timeParams(p, since, q.before);
  const lim = p.add(q.limit + 1);
  const cols = "al.id, al.title, al.detail, al.severity, al.acknowledged_by, al.resolved_by, al.customer_id, al.general_device_id, al.device_name";
  const branch = (ev, column) => {
    const col = `al.${column}`;
    const tie = `'alert:' || al.id::text || ':${ev}'`;
    return `(SELECT ${cols}, '${ev}'::text AS ev, ${col} AS at, ${AT_US(col)} AS at_us, (${tie}) AS tie FROM rmm_alerts al
      WHERE ${[...base, ...timeConds(col, tie, tp)].join(" AND ")}
      ORDER BY ${order(col, tie)} LIMIT ${lim}::int)`;
  };
  const sql = `SELECT e.*, cu.name AS customer_name FROM (
      ${branch("open", "opened_at")} UNION ALL ${branch("ack", "acknowledged_at")} UNION ALL ${branch("resolved", "resolved_at")}
    ) e JOIN customers cu ON cu.id = e.customer_id
    ORDER BY e.at DESC, e.tie COLLATE "C" DESC LIMIT ${lim}::int`;
  return (await pool.query(sql, p.list)).rows.map((r) => {
    const d = scope.deviceKey
      ? { device: scope.deviceKey, deviceName: scope.deviceName }
      : { device: r.general_device_id ? String(r.general_device_id) : null, deviceName: r.device_name || "" };
    return row(r, r.tie, text.alertActivity(r, r.ev), d, r.customer_id, r.customer_name, `#/rmm/alarme?alarm=${r.id}`);
  });
}

async function remoteRows(pool, scope, q, { since, now }) {
  const p = makeParams();
  const at = REMOTE_AT;
  const tie = `'remote:' || s.id::text`;
  const w = [
    ...timeConds(at, tie, timeParams(p, since, q.before)),
    ...colConds(scope, p, { customer: "s.customer_id", agent: "s.agent_id" }),
  ];
  const sql = `SELECT s.id, s.opened_by, s.mode, s.consent, s.opened_at, s.closed_at, ${at} AS at, ${AT_US(at)} AS at_us, s.customer_id,
        cu.name AS customer_name, s.agent_id, a.hostname, a.general_device_id, gd.name AS gd_name
      FROM rmm_remote_sessions s
      JOIN rmm_agents a ON a.id = s.agent_id
      JOIN customers cu ON cu.id = s.customer_id AND cu.deleted_at IS NULL
      LEFT JOIN general_devices gd ON gd.id = a.general_device_id
     WHERE ${w.join(" AND ")}
     ORDER BY ${order(at, tie)} LIMIT ${p.add(q.limit + 1)}::int`;
  return (await pool.query(sql, p.list)).rows.map((r) => {
    const d = deviceFields(scope, r);
    return row(r, `remote:${r.id}`, text.remoteActivity(r, now), d, r.customer_id, r.customer_name, text.deviceHref(r.customer_id, d.device));
  });
}

async function changeRows(pool, scope, q, { since }) {
  const p = makeParams();
  const tie = `'audit:' || al.id::text`;
  const w = [
    ...timeConds("al.created_at", tie, timeParams(p, since, q.before)),
    `al.entity_type <> ALL(${p.add(scope.device ? text.AUDIT_DEVICE_EXCLUDED_ENTITIES : text.AUDIT_EXCLUDED_ENTITIES)}::text[])`,
    `al.action <> ALL(${p.add(scope.device ? text.AUDIT_DEVICE_EXCLUDED_ACTIONS : text.AUDIT_EXCLUDED_ACTIONS)}::text[])`,
    // Auf dem Gerät: alles, was nicht schon als Alarm-, Fernsteuerungs- oder Befehlszeile erscheint (früherer Verlauf).
    ...(scope.device ? [text.AUDIT_DEVICE_COVERED_SQL] : []),
    // Auf einem Gerät auch abgelehnte Versuche (früherer Verlauf der Geräteakte), sonst nur Vollzogenes.
    scope.device ? `al.result IN ('ok', 'error', 'denied')` : `al.result IN ('ok', 'error')`,
    `(al.customer_id IS NULL OR cu.deleted_at IS NULL)`,
    // Kundenkreis: Beschränkte sehen nur Einträge sichtbarer Kunden — auch keine ohne Kunden (der
    // Verlauf nennt darin Namen, die zu jedem Kunden gehören können).
    ...kkConds(scope, "al.customer_id"),
  ];
  if (scope.customerId) w.push(`al.customer_id = ${p.add(scope.customerId)}::int`);
  if (scope.device) {
    const ors = [];
    if (scope.generalDeviceId) ors.push(`al.device_id = ${p.add(scope.generalDeviceId)}::int`);
    if (scope.agentIds && scope.agentIds.length) ors.push(`al.agent_id = ANY(${p.add(scope.agentIds)}::int[])`);
    const entities = scope.device.kind === "r" ? "= 'device'" : "IN ('general_device', 'general_devices')";
    ors.push(`(al.entity_type ${entities} AND al.entity_name = ${p.add(scope.deviceName)}::text)`);
    w.push(`(${ors.join(" OR ")})`);
  }
  // Der Kundenname im Verlauf ist eine Abschrift und oft leer: der aktuelle Name aus customers geht vor.
  const sql = `SELECT al.id, al.customer_id, COALESCE(cu.name, NULLIF(al.customer_name, ''), '') AS customer_name, al.entity_type, al.entity_name, al.action, al.detail, al.actor,
        al.created_at AS at, ${AT_US("al.created_at")} AS at_us, al.result,
        ag.id AS agent_id, ag.hostname, gd.id AS general_device_id, gd.name AS gd_name
      FROM audit_log al
      LEFT JOIN customers cu ON cu.id = al.customer_id
      LEFT JOIN rmm_agents ag ON ag.id = al.agent_id
      -- device_id gilt für Doku-Geräte; die Kundenprüfung hält Schrank-Kennungen (anderer Zahlenraum) heraus.
      LEFT JOIN general_devices gd ON gd.id = COALESCE(al.device_id, ag.general_device_id) AND gd.customer_id = al.customer_id
     WHERE ${w.join(" AND ")}
     ORDER BY ${order("al.created_at", tie)} LIMIT ${p.add(q.limit + 1)}::int`;
  return (await pool.query(sql, p.list)).rows.map((r) => {
    const d = deviceFields(scope, r);
    return row(r, `audit:${r.id}`, text.auditActivity(r), d, r.customer_id, r.customer_name, text.deviceHref(r.customer_id, d.device));
  });
}

// Geräte-Ereignisse (rmm_device_events, Migration 072, Paket P2 timeline): Software, Hardware, Neustarts, Benennung,
// Agent, angemeldeter Benutzer — entstehen im Eingang des Agenten, ohne Technikeraktion. Auf einem Doku-Gerät auch
// die Ereignisse früherer Agenten desselben Geräts (general_device_id), auf einem Schrankgerät keine.
async function deviceEventRows(pool, scope, q, { since }) {
  const p = makeParams();
  const tie = `'dev:' || e.id::text`;
  const w = [...timeConds("e.at", tie, timeParams(p, since, q.before)), ...kkConds(scope, "e.customer_id")];
  if (scope.customerId) w.push(`e.customer_id = ${p.add(scope.customerId)}::int`);
  if (scope.device) {
    const ors = [];
    if (scope.agentIds && scope.agentIds.length) ors.push(`e.agent_id = ANY(${p.add(scope.agentIds)}::int[])`);
    if (scope.generalDeviceId) ors.push(`e.general_device_id = ${p.add(scope.generalDeviceId)}::int`);
    w.push(ors.length ? `(${ors.join(" OR ")})` : "false");
  }
  const sql = `SELECT e.id, e.kind AS event_kind, e.summary, e.detail, e.at, ${AT_US("e.at")} AS at_us, e.customer_id, cu.name AS customer_name,
        e.agent_id, a.hostname, COALESCE(e.general_device_id, a.general_device_id) AS general_device_id, gd.name AS gd_name
      FROM rmm_device_events e
      JOIN customers cu ON cu.id = e.customer_id AND cu.deleted_at IS NULL
      LEFT JOIN rmm_agents a ON a.id = e.agent_id
      LEFT JOIN general_devices gd ON gd.id = COALESCE(e.general_device_id, a.general_device_id) AND gd.customer_id = e.customer_id
     WHERE ${w.join(" AND ")}
     ORDER BY ${order("e.at", tie)} LIMIT ${p.add(q.limit + 1)}::int`;
  return (await pool.query(sql, p.list)).rows.map((r) => {
    const d = deviceFields(scope, r);
    return row(r, `dev:${r.id}`, text.deviceEventActivity(r), d, r.customer_id, r.customer_name, text.deviceHref(r.customer_id, d.device));
  });
}

async function loadActivity(pool, scope, q, { now = new Date(), canChanges = true } = {}) {
  // days null (days=all): ohne Zeitgrenze — die Geräteseite zeigt so wie der frühere Verlauf mindestens die letzten Einträge.
  const since = q.days ? new Date(now.getTime() - q.days * 86400000) : null;
  const ctx = { since, now };
  const wants = (k) => q.kind === "all" || q.kind === k;
  const jobs = [];
  if (wants("commands")) {
    jobs.push(commandRows(pool, scope, q, { ...ctx, kind: "commands" }));
    jobs.push(rebootRequestRows(pool, scope, q, ctx));
  }
  // Mengen der Karte „Ausgeführte Aktionen“ (nur erfolgreich Ausgeführtes).
  if (q.kind === "scripts") jobs.push(commandRows(pool, scope, q, { ...ctx, kind: "scripts" }));
  if (q.kind === "reboots") {
    jobs.push(commandRows(pool, scope, q, { ...ctx, kind: "reboots" }));
    jobs.push(rebootRequestRows(pool, scope, q, ctx));
  }
  if (q.kind === "swupdates") jobs.push(swupdateRows(pool, scope, q, { ...ctx, okOnly: true }));
  if (wants("updates")) {
    jobs.push(commandRows(pool, scope, q, { ...ctx, kind: "updates" }));
    jobs.push(swupdateRows(pool, scope, q, ctx));
  }
  if (wants("alerts")) jobs.push(alertRows(pool, scope, q, ctx));
  if (wants("device")) jobs.push(deviceEventRows(pool, scope, q, ctx));
  if (wants("remote")) jobs.push(remoteRows(pool, scope, q, ctx));
  if (wants("changes") && canChanges) jobs.push(changeRows(pool, scope, q, ctx));
  return mergeActivity(await Promise.all(jobs), q.limit);
}

// Quellen zusammenführen: neueste zuerst (Mikrosekunden als Text, gleich lang und damit
// vergleichbar), bei gleicher Zeit die Kennung absteigend — dieselbe Reihenfolge wie im SQL. Höchstens
// `limit` Zeilen; next = Blätter-Marke „Zeit|Kennung" der letzten Zeile, wenn es weitere gibt.
function mergeActivity(lists, limit) {
  const all = lists.flat();
  all.sort((a, b) => (a.atUs < b.atUs ? 1 : a.atUs > b.atUs ? -1 : (a.tie < b.tie ? 1 : a.tie > b.tie ? -1 : 0)));
  const page = all.slice(0, limit);
  const last = page[page.length - 1];
  return {
    rows: page.map((r) => ({
      at: text.iso(r.at), kind: r.kind, level: r.level, title: r.title, detail: r.detail, actor: r.actor,
      customerId: r.customerId || null, customerName: r.customerName || "", device: r.device || null, deviceName: r.deviceName || "",
      href: r.href || null,
      // Geräte-Ereignisse: Ereignisart (software.installed …) für Zeichen, Wort und Bündelung in der Oberfläche.
      ...(r.sub ? { sub: r.sub } : {}),
    })),
    next: all.length > limit && last ? `${last.atUs}|${last.tie}` : null,
  };
}

// --- Ausgeführte Aktionen ----------------------------------------------------------------------------

// Zählung aus denselben Bedingungen wie die Listen (siehe oben): Karte und Liste können nicht auseinanderlaufen.
async function loadActionsSummary(pool, scope, { days }, { now = new Date() } = {}) {
  const since = new Date(now.getTime() - days * 86400000);
  const p = makeParams();
  const s = p.add(since);
  const patchW = [patchInstalledCond(s), AGENT_LIVE, CUSTOMER_ALIVE("a.customer_id"), ...agentConds(scope, p)];
  const logW = [`l.created_at >= ${s}::timestamptz`, ...swupdateOkConds(), CUSTOMER_ALIVE("l.customer_id"),
    ...colConds(scope, p, { customer: "l.customer_id", agent: "l.agent_id" })];
  const cmdBase = () => [`c.finished_at IS NOT NULL`, `c.source NOT IN ('inventory', 'check')`, `c.finished_at >= ${s}::timestamptz`, CUSTOMER_ALIVE("c.customer_id"),
    ...colConds(scope, p, { customer: "c.customer_id", agent: "c.agent_id" })];
  const scriptsW = [...cmdBase(), ...scriptsConds(p)];
  const rebootCmdW = [...cmdBase(), ...rebootCommandConds()];
  const remoteW = [`${REMOTE_AT} >= ${s}::timestamptz`, CUSTOMER_ALIVE("s.customer_id"), ...colConds(scope, p, { customer: "s.customer_id", agent: "s.agent_id" })];
  const rebootReqW = [...rebootRequestConds(s), CUSTOMER_ALIVE("r.customer_id"), ...colConds(scope, p, { customer: "r.customer_id", agent: "r.agent_id" })];
  const sql = `SELECT
      (SELECT count(*)::int FROM rmm_device_patches p JOIN rmm_agents a ON a.id = p.agent_id WHERE ${patchW.join(" AND ")}) AS windows_updates,
      (SELECT count(*)::int FROM rmm_swupdate_log l WHERE ${logW.join(" AND ")}) AS software_updates,
      (SELECT count(*)::int FROM rmm_commands c WHERE ${scriptsW.join(" AND ")}) AS scripts_and_jobs,
      (SELECT count(*)::int FROM rmm_remote_sessions s WHERE ${remoteW.join(" AND ")}) AS remote_sessions,
      (SELECT count(*)::int FROM rmm_commands c WHERE ${rebootCmdW.join(" AND ")})
        + (SELECT count(*)::int FROM rmm_reboot_requests r WHERE ${rebootReqW.join(" AND ")}) AS reboots`;
  const r = (await pool.query(sql, p.list)).rows[0];
  return {
    days, since: since.toISOString(),
    windowsUpdates: r.windows_updates, softwareUpdates: r.software_updates, scriptsAndJobs: r.scripts_and_jobs,
    remoteSessions: r.remote_sessions, reboots: r.reboots,
  };
}

module.exports = {
  makeParams, resolveScope, policyResolver, patchBaseSql,
  loadPatches, loadSoftware, loadActivity, loadActionsSummary, mergeActivity,
  UPGRADES_OPEN_SQL,
};
