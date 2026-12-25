// Geräteakte (Paket T/T2, 2026-09-24) — Routen, die NICHT schon in rack-routes.js
// (GET /api/devices/:id/detail, PATCH /api/devices/:id/inventory) oder server.js
// (GET /api/general-devices/:id/detail) stehen:
//
//   1. GET /api/customers/:id/device-file-list — Schrank- und sonstige Geräte EINES Kunden in
//      einer Liste (verknüpfte Paare nur einmal, das verknüpfte Schrankgerät fällt raus).
//   2. GET /api/customers/:id/device-file/:key/tickets — Fan-out zu tickets' internem Endpunkt
//      (Karte „Tickets" der Akte).
//   3. GET /api/customers/:id/device-file-monitors?targets=… — Fan-out zu status' internem
//      Endpunkt (Karte „Überwachung", auch für die Liste selbst nutzbar).
//   4. GET /api/customers/:id/device-file-tickets-batch?keys=… — Fan-out zu tickets' internem
//      Sammel-Endpunkt (offene Tickets je Zeile in der Geräteliste, Paket T2).
//   5. GET /api/customers/:id/device-file/:key/rack-link — für ein general_devices-Gerät: das
//      verknüpfte Schrankgerät (Schrank/HE) plus dessen know_url, für die Karten „Verknüpfung" und
//      „Wissen" der Akte (Paket T2).
//   6. GET /api/customers/:id/device-file/:key/knowledge?q=… — Fan-out zu know's internem
//      Such-Endpunkt (Karte „Wissen" der Akte, Paket T2).
//   7. GET /api/device-file-list-all — dieselbe kombinierte Liste, kundenübergreifend (Paket T2,
//      „Alle Geräte" im Mehr-Menü der Startseite).
//   8. GET /api/customers/:id/device-file/:key/runbooks — Fan-out zu runbooks' internem Endpunkt
//      (Karte „Runbooks" der Akte, Ausbau-Runde 2026-09-24 "Rückverweise").
//   9. GET /api/customers/:id/device-file/:key/emergency — Fan-out zu emergency's internem
//      Endpunkt (Karte „Notfallplan" der Akte, Ausbau-Runde 2026-09-24 "Rückverweise").
//
// Eigene Datei statt eines Blocks in server.js (7000 Zeilen, lädt beim Erfordern sofort einen
// Pool und ruft app.listen() auf — nicht `node --test`-fähig): dieselbe Begründung wie
// rack-routes.js.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");
const { appName } = require("@emha/stack-core/app-names");

// Weiterleitung alter Schlüssel zusammengeführter Geräte (Migration 034, Tiefen-Audit A1).
const deviceMerge = require("./device-merge");
const cableLog = require("./lib/cable-log");
// „Alle Kunden?" mit Meldung im Probebetrieb (Review W1 Nr. 8).
const { unrestricted } = require("./lib/rmm-scope");
const { DEVICE_IN_MAINTENANCE_SQL } = require("./lib/maintenance");
// Geräte-Lagebild (Zustand/Befunde je Gerät mit Agent) — seit der Abschluss-Fixrunde (D1) Spalte
// und Filter der einen kundenübergreifenden Geräteliste (RMM › Lagebild › Alle Geräte).
const rmmFleet = require("./lib/rmm-fleet");
// Gesundheits-Merker je Gerät (Paket C): ?flag=<Schlüssel> filtert die Liste wie ?state=, Katalog in public/rmm-health-map.js.
const rmmHealth = require("./lib/rmm-health");
const healthMap = require("./public/rmm-health-map");
const FLEET_STATES = ["problems", "offline", "critical", "warning", "ok"];
// Review M1: „Updates ausstehend" überall gleich (lib/patch-states.js).
const { PENDING_PATCH_SQL } = require("./lib/patch-states");
const deviceSearch = require("./lib/device-search");
const hardwareAge = require("./lib/hardware-age");

// Rein (getestet): Schlüssel g<id> der Geräte, deren Lagebild-Zustand zum Filter passt, und je
// Schlüssel Zustand + Befundtexte für die Spalte „Zustand".
function fleetStateIndex(fleetItems, state) {
  const byKey = new Map();
  const counts = { problems: 0, offline: 0, critical: 0, warning: 0, ok: 0 };
  const keys = [];
  const rankKeys = { offline: [], critical: [], warning: [], ok: [] };
  // Review M2: das Lagebild liefert je Agent eine Zeile — ein Gerät mit zwei Agenten zählt einmal,
  // mit dem schlechteren Zustand.
  const RANK = { offline: 0, critical: 1, warning: 2, ok: 3 };
  const perKey = new Map();
  for (const i of fleetItems || []) {
    const k = `g${i.id}`;
    const prev = perKey.get(k);
    if (!prev || (RANK[i.state] ?? 9) < (RANK[prev.state] ?? 9)) perKey.set(k, i);
  }
  for (const i of perKey.values()) {
    const key = `g${i.id}`;
    byKey.set(key, { state: i.state, issues: (i.issues || []).map((x) => ({ level: x.level, text: x.text })), inMaintenance: !!i.inMaintenance });
    if (counts[i.state] !== undefined) counts[i.state] += 1;
    if (i.state !== "ok") counts.problems += 1;
    if (state === "problems" ? i.state !== "ok" : i.state === state) keys.push(key);
    if (rankKeys[i.state]) rankKeys[i.state].push(key);
  }
  return { byKey, counts, keys, rankKeys };
}

const DEFAULT_TIMEOUT_MS = 3000;
const LIST_TARGET_LIMIT = 200; // Sammelaufrufe für die Liste (status/tickets) — s. Punkt 3/4 oben.

// opts.aud = Ziel-App des Dienst-Tokens; Header
// setzt serviceFetch (lib/service-auth.js, Paket service-auth).
async function timeoutFetch(url, opts, timeoutMs, fetchImpl) {
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const { aud, ...init } = opts;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await serviceFetch(aud, url, { ...init, iss: "doku", fetch: doFetch, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Tickets eines Geräts über tickets' `GET /api/internal/devices/tickets` (Paket T). Scheitert
// alles, was schiefgehen kann (kein Secret, tickets nicht erreichbar, Zeitüberschreitung) in
// `{ available: false, open: [], closed: [] }` — nie in einer Ausnahme, die die Akte sprengt
// (Spec: „nicht verfügbar“ statt die Seite zu blockieren).
// Aufrufer als Header (Vertrag 1.1, wie customers/lib/console/fanout.js): tickets filtert nach den
// Rechten dieses Nutzers. UTF-8-Bytes als Latin-1 verpackt, Gegenstück headerUtf8().
function callerHeaders(caller) {
  const u8 = (v) => Buffer.from(String(v || ""), "utf8").toString("latin1");
  const c = caller || {};
  const h = { "X-Console-Actor": u8(String(c.actor || "").slice(0, 150)), "X-Console-Groups": u8((c.groups || []).join("|")) };
  // Uid des Aufrufers (Kundenkreis, Vertrag kk2): nur wenn bekannt.
  const uid = String(c.uid || "").trim();
  if (/^[A-Za-z0-9._:-]{1,128}$/.test(uid)) h["X-Console-Uid"] = uid;
  return h;
}

async function fetchDeviceTickets({ ticketsUrl, centralId, deviceKey, caller, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!serviceAuth.canCall("tickets") || !centralId || !deviceKey) return { available: false, open: [], closed: [], canCreate: false };
  try {
    const res = await timeoutFetch(
      `${ticketsUrl}/api/internal/devices/tickets?customer=${encodeURIComponent(centralId)}&device=${encodeURIComponent(deviceKey)}`,
      { aud: "tickets", headers: { ...callerHeaders(caller), accept: "application/json" } },
      timeoutMs,
      fetchImpl
    );
    if (!res.ok) return { available: false, open: [], closed: [], canCreate: false };
    const data = await res.json().catch(() => null);
    return {
      available: true,
      open: Array.isArray(data && data.open) ? data.open : [],
      closed: Array.isArray(data && data.closed) ? data.closed : [],
      // Recht „Tickets anlegen“ des Aufrufers (von tickets berechnet); fehlt es, gilt: nein.
      canCreate: !!(data && data.canCreate === true),
    };
  } catch {
    return { available: false, open: [], closed: [], canCreate: false };
  }
}

// Muster wiederkehrender Störungen eines Geräts über tickets' `GET /api/internal/recurrences`
// (Paket D2 wiederkehrend, 2026-10-01): „Alarm 4× in 30 Tagen – Problem-Ticket T-…“. Nur Anzeige;
// dieselbe Rückwärtsregel wie fetchDeviceTickets — nie eine Ausnahme, die die Akte sprengt.
async function fetchDeviceRecurrences({ ticketsUrl, centralId, deviceKey, caller, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!serviceAuth.canCall("tickets") || !centralId || !deviceKey) return { available: false, items: [] };
  try {
    const res = await timeoutFetch(
      `${ticketsUrl}/api/internal/recurrences?customer=${encodeURIComponent(centralId)}&device=${encodeURIComponent(deviceKey)}`,
      { aud: "tickets", headers: { ...callerHeaders(caller), accept: "application/json" } },
      timeoutMs,
      fetchImpl
    );
    if (!res.ok) return { available: false, items: [] };
    const data = await res.json().catch(() => null);
    return { available: true, items: Array.isArray(data && data.items) ? data.items : [] };
  } catch {
    return { available: false, items: [] };
  }
}

// Monitore zu bis zu `maxTargets` Zielen über status' `GET /api/internal/monitors/by-target`
// (Paket T). Vorgabe 10 (ein einzelnes Gerät: IP, ein bis zwei Hostnamen) — die Geräteliste
// (Paket T2) ruft mit `maxTargets: LIST_TARGET_LIMIT` (200, status' eigener Deckel dort) alle
// Ziele einer Seite in einem Aufruf ab. Dieselbe Rückwärtsregel bei Ausfall wie oben.
// `caller` (Review Welle 4): der Aufrufer reist mit, status filtert die Treffer nach dessen
// Kundenkreis — ein Ziel wie 192.168.178.1 gibt es bei vielen Kunden, und ohne Aufrufer lieferte
// status die Monitore ALLER Kunden mit diesem Ziel.
async function fetchMonitorsByTarget({ statusUrl, targets, caller = null, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS, maxTargets = 10 }) {
  const list = (targets || []).map((t) => String(t || "").trim()).filter(Boolean).slice(0, maxTargets);
  if (!serviceAuth.canCall("status") || list.length === 0) return { available: !!serviceAuth.canCall("status"), items: [] };
  try {
    const res = await timeoutFetch(
      `${statusUrl}/api/internal/monitors/by-target?targets=${encodeURIComponent(list.join(","))}`,
      { aud: "status", headers: { ...(caller && caller.actor ? callerHeaders(caller) : {}), accept: "application/json" } },
      timeoutMs,
      fetchImpl
    );
    if (!res.ok) return { available: false, items: [] };
    const data = await res.json().catch(() => null);
    return { available: true, items: Array.isArray(data && data.items) ? data.items : [] };
  } catch {
    return { available: false, items: [] };
  }
}

// „In status überwachen" (Kopf-Mehr-Menü der Akte): legt über status' `POST
// /api/internal/monitors/from-device` einen Ping-Monitor auf die IP an (Paket T). Dieselbe
// Rückwärtsregel bei Ausfall wie oben — der Aufruf-Ort in device-file-ui.js zeigt dann eine
// eigene Fehlermeldung statt eines allgemeinen Absturzes.
async function createDeviceMonitor({ statusUrl, host, deviceName, centralId, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!serviceAuth.canCall("status") || !host) return { ok: false, error: "Kein Ziel für einen Monitor (Gerät hat keine IP)." };
  try {
    const res = await timeoutFetch(
      `${statusUrl}/api/internal/monitors/from-device`,
      {
        method: "POST",
        aud: "status",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ host, deviceName: deviceName || "", customerCentralId: centralId || "" }),
      },
      timeoutMs,
      fetchImpl
    );
    const data = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: (data && data.error) || `${appName("status")} meldet Fehler (${res.status})` };
    return { ok: true, monitor: data.monitor, existing: !!data.existing };
  } catch {
    return { ok: false, error: `${appName("status")} ist gerade nicht erreichbar.` };
  }
}

// Durchläufe eines Geräts über runbooks' `GET /api/internal/devices/runs` (Ausbau-Runde
// 2026-09-24 "Rückverweise", Auftrag Punkt 2, Karte "Runbooks" der Akte). Dieselbe
// Rückwärtsregel bei Ausfall wie fetchDeviceTickets oben — nie eine Ausnahme, die die Akte sprengt.
async function fetchDeviceRuns({ runbooksUrl, centralId, deviceKey, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!serviceAuth.canCall("runbooks") || !centralId || !deviceKey) return { available: false, runs: [] };
  try {
    const res = await timeoutFetch(
      `${runbooksUrl}/api/internal/devices/runs?customer=${encodeURIComponent(centralId)}&device=${encodeURIComponent(deviceKey)}`,
      { aud: "runbooks", headers: { accept: "application/json" } },
      timeoutMs,
      fetchImpl
    );
    if (!res.ok) return { available: false, runs: [] };
    const data = await res.json().catch(() => null);
    return { available: true, runs: Array.isArray(data && data.runs) ? data.runs : [] };
  } catch {
    return { available: false, runs: [] };
  }
}

// Notfallplan-Status eines Geräts über emergency's `GET
// /api/internal/customers/:centralId/systems/by-source` (Ausbau-Runde 2026-09-24 "Rückverweise",
// Auftrag Punkt 4): emergency führt ein aus doku übernommenes System mit source_key = Geräteakte-
// Schlüssel (siehe emergency/server.js "Aus doku übernehmen", Paket K). Dieselbe Rückwärtsregel
// bei Ausfall wie oben -- { available: false, system: null }, nie eine Ausnahme.
async function fetchEmergencySystem({ emergencyUrl, centralId, deviceKey, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!serviceAuth.canCall("emergency") || !centralId || !deviceKey) return { available: false, system: null };
  try {
    const res = await timeoutFetch(
      `${emergencyUrl}/api/internal/customers/${encodeURIComponent(centralId)}/systems/by-source?key=${encodeURIComponent(deviceKey)}`,
      { aud: "emergency", headers: { accept: "application/json" } },
      timeoutMs,
      fetchImpl
    );
    if (!res.ok) return { available: false, system: null };
    const data = await res.json().catch(() => null);
    return { available: true, system: data && data.system ? data.system : null };
  } catch {
    return { available: false, system: null };
  }
}

// Offene-Tickets-Zahl zu bis zu 200 Geräteschlüsseln über tickets' `GET
// /api/internal/devices/tickets-by-device` (Paket T2) — die Spalte „offene Tickets" der
// Geräteliste. Dieselbe Rückwärtsregel bei Ausfall wie oben (nie eine Ausnahme).
async function fetchTicketCountsByDevice({ ticketsUrl, centralId, deviceKeys, caller, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const keys = (deviceKeys || []).map((k) => String(k || "").trim()).filter(Boolean).slice(0, LIST_TARGET_LIMIT);
  if (!serviceAuth.canCall("tickets") || !centralId) return { available: false, items: [] };
  if (keys.length === 0) return { available: true, items: [] };
  try {
    const res = await timeoutFetch(
      `${ticketsUrl}/api/internal/devices/tickets-by-device?customer=${encodeURIComponent(centralId)}&devices=${encodeURIComponent(keys.join(","))}`,
      { aud: "tickets", headers: { ...callerHeaders(caller), accept: "application/json" } },
      timeoutMs,
      fetchImpl
    );
    if (!res.ok) return { available: false, items: [] };
    const data = await res.json().catch(() => null);
    return { available: true, items: Array.isArray(data && data.items) ? data.items : [] };
  } catch {
    return { available: false, items: [] };
  }
}

// Bis zu 5 Wissenstreffer über know's `GET /api/internal/search?q=…` (Paket T2, Karte „Wissen" —
// dasselbe Muster wie tickets/lib/know-search.js). Dieselbe Rückwärtsregel bei Ausfall wie oben.
async function fetchKnowledge({ knowUrl, query, caller, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const q = String(query || "").trim().slice(0, 200);
  if (!serviceAuth.canCall("know") || !q) return { available: !!serviceAuth.canCall("know"), items: [] };
  try {
    const res = await timeoutFetch(
      `${knowUrl}/api/internal/search?q=${encodeURIComponent(q)}`,
      // know prüft seit 2026-12-02 das Leserecht des Endnutzers (know.lesen) — ohne Aufrufer keine Treffer.
      { aud: "know", headers: { ...callerHeaders(caller), accept: "application/json" } },
      timeoutMs,
      fetchImpl
    );
    if (res.status === 404) return { available: false, items: [] };
    if (!res.ok) return { available: false, items: [] };
    const data = await res.json().catch(() => null);
    const items = (Array.isArray(data && data.items) ? data.items : []).slice(0, 5);
    return { available: true, items };
  } catch {
    return { available: false, items: [] };
  }
}

async function centralIdFor(pool, customerId) {
  const { rows } = await pool.query("SELECT central_id FROM customers WHERE id = $1", [customerId]);
  return (rows[0] && rows[0].central_id) || null;
}

// Kombinierte Geräteliste eines Kunden (Spec „Zentrale Geräteliste"): Schrank- und general_devices-
// Geräte in EINER Liste, ein verknüpftes Schrankgerät (general_devices.linked_device_id, siehe
// rack-routes.js) erscheint nur als general_devices-Zeile, nicht doppelt. Patches offen (offene
// Änderungsvorschläge) und Garantie bis stehen schon in dieser einen Abfrage (billig, dieselbe
// Zeile); Überwachungszustand und offene Tickets kommen NICHT von hier — die Oberfläche holt sie
// nach dem Laden der Liste mit je EINEM Sammelaufruf (device-file-monitors/-tickets-batch unten),
// über alle Zeilen der Seite auf einmal, statt eines Aufrufs je Zeile.
//
// „Alle Geräte" kundenübergreifend hat eine eigene Funktion (queryDeviceFileItemsAllCustomers
// unten, mit Seiten und Filtern auf dem Server), damit das SQL hier unverändert bleibt.
async function queryDeviceFileItems(pool, customerId) {
  const [generalRes, rackRes] = await Promise.all([
    pool.query(
      `SELECT gd.id, 'g' || gd.id AS key, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind,
              COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
              NULLIF(btrim(gd.ip_adresse), '') AS ip, gd.last_seen_at,
              NULLIF(gd.warranty_until, '') AS warranty_until,
              NULLIF(gd.anschaffungsdatum, '') AS anschaffungsdatum,
              a.id AS agent_id,
              (SELECT count(*)::int FROM rmm_alerts al
                WHERE al.general_device_id = gd.id AND al.status IN ('open', 'acknowledged')) AS open_alerts,
              (SELECT count(*)::int FROM rmm_device_patches dp
                WHERE dp.agent_id IN (SELECT ra2.id FROM rmm_agents ra2
                                       WHERE ra2.general_device_id = gd.id AND ra2.status <> 'revoked')
                  AND dp.status IN (${PENDING_PATCH_SQL})) AS patches_open
         FROM general_devices gd
         LEFT JOIN locations l ON l.id = gd.location_id
         LEFT JOIN LATERAL (SELECT ra.id FROM rmm_agents ra
                     WHERE ra.general_device_id = gd.id AND ra.status <> 'revoked'
                     ORDER BY ra.id DESC LIMIT 1) a ON true
        WHERE gd.customer_id = $1
        ORDER BY lower(gd.name)`,
      [customerId]
    ),
    pool.query(
      `SELECT d.id, 'r' || d.id AS key, d.name,
              COALESCE(NULLIF(btrim(d.type), ''), 'Rack-Gerät') AS kind,
              -- Review Abschluss-Fixrunde 3 M8: Standort des Schranks (wie bei Doku-Geräten), der
              -- Schrank selbst als Zusatz — sonst stünden Schränke als eigene „Standortgruppen“.
              COALESCE(l.name, '') AS location, r.name AS rack_name
         FROM devices d JOIN racks r ON r.id = d.rack_id
         LEFT JOIN locations l ON l.id = r.location_id
        WHERE r.customer_id = $1 AND NOT d.planned
          AND NOT EXISTS (
            SELECT 1 FROM general_devices gd2
             WHERE gd2.customer_id = $1 AND gd2.linked_device_id = d.id::text
          )
        ORDER BY lower(d.name)`,
      [customerId]
    ),
  ]);
  const items = [
    ...generalRes.rows.map((r) => ({
      key: r.key,
      name: r.name,
      kind: r.kind || "",
      location: r.location || "",
      ip: r.ip || "",
      source: "general",
      hasAgent: !!r.agent_id,
      lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
      openAlerts: r.open_alerts,
      patchesOpen: r.patches_open || 0,
      warrantyUntil: r.warranty_until || null,
      acquiredAt: r.anschaffungsdatum || null,
    })),
    ...rackRes.rows.map((r) => ({
      key: r.key,
      name: r.name,
      kind: r.kind || "",
      location: r.location || "",
      rackName: r.rack_name || "",
      ip: "",
      source: "rack",
      hasAgent: false,
      lastSeenAt: null,
      openAlerts: 0,
      patchesOpen: 0,
      warrantyUntil: null,
      acquiredAt: null,
    })),
  ];
  items.sort((a, b) => a.name.localeCompare(b.name, "de"));
  return items;
}

// "Alle Geräte" kundenübergreifend (Paket T2, serverseitig seit Tiefe-Runde R2/R3, 2026-09-26):
// general_devices und unverknüpfte Schrankgeräte (devices) als EIN UNION ALL, damit Suche,
// Filter, Sortierung und Seiten über den ganzen Bestand gehen — vorher lud die Oberfläche
// höchstens 500 Zeilen und filterte nur die. Papierkorb-Kunden immer raus, `activeOnly` blendet
// zusätzlich inaktive aus (Regel wie überall im Stack).
//
// Filter (alle optional):
//   q         Name, IP, Seriennummer oder Kundenname (enthält, ohne Groß/klein)
//   type      Gerätetyp (exakt), location (exakt), customer (Kunden-ID)
//   agent     "any" mit Agent · "none" ohne · "online" (≤ 10 min) · "offline" (> 30 min oder nie —
//             dieselbe Regel wie die Kachel "Offline" der RMM-Übersicht)
//   alerts    nur mit offenem/bestätigtem Alarm · reboot  Neustart ausstehend (Heartbeat)
//   problems  Alarm, Agent nicht online, Patches offen oder Garantie abgelaufen. Der
//             Überwachungszustand aus status fehlt hier bewusst: er liegt in einer anderen App
//             und kommt erst nach dem Laden je Seite dazu.
const DEVICE_PAGE_SIZE = 100;
const DEVICE_PAGE_SIZE_MAX = 500;
const AGENT_SEEN_SQL = "COALESCE(CASE WHEN ra.service_mode THEN ra.last_heartbeat_at ELSE ra.last_seen_at END, ra.last_seen_at)";

function allDevicesBaseSql(activeOnly) {
  const activeSql = activeOnly ? " AND c.active" : "";
  return `
    SELECT 'g' || gd.id AS key, 'general' AS source, gd.id AS gid, gd.name,
           NULLIF(btrim(gd.geraetetyp), '') AS kind,
           COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
           NULLIF(btrim(gd.ip_adresse), '') AS ip, NULLIF(btrim(gd.serial), '') AS serial,
           NULLIF(btrim(gd.os), '') AS os,
           COALESCE(a.seen, gd.last_seen_at) AS last_seen_at, a.seen AS agent_seen,
           NULLIF(gd.warranty_until, '') AS warranty_until, NULLIF(gd.anschaffungsdatum, '') AS anschaffungsdatum,
           a.id AS agent_id, a.heartbeat_state,
           c.id AS customer_id, c.name AS customer_name,
           ${DEVICE_IN_MAINTENANCE_SQL("gd")} AS in_maintenance
      FROM general_devices gd
      JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL${activeSql}
      LEFT JOIN locations l ON l.id = gd.location_id
      LEFT JOIN LATERAL (SELECT ra.id, ra.heartbeat_state, ${AGENT_SEEN_SQL} AS seen FROM rmm_agents ra
                  WHERE ra.general_device_id = gd.id AND ra.status <> 'revoked'
                  ORDER BY ra.id DESC LIMIT 1) a ON true
    UNION ALL
    SELECT 'r' || d.id, 'rack', NULL, d.name,
           COALESCE(NULLIF(btrim(d.type), ''), 'Rack-Gerät'), r.name,
           NULL, NULL, NULL, NULL::timestamptz, NULL::timestamptz, NULL, NULL, NULL, NULL,
           c.id, c.name, false
      FROM devices d
      JOIN racks r ON r.id = d.rack_id
      JOIN customers c ON c.id = r.customer_id AND c.deleted_at IS NULL${activeSql}
     WHERE NOT d.planned AND NOT EXISTS (SELECT 1 FROM general_devices gd2
                        WHERE gd2.customer_id = r.customer_id AND gd2.linked_device_id = d.id::text)`;
}

// Gruppenkennungen aus ?group=a,b (höchstens 20, nur Kennungszeichen); Unbekanntes trifft einfach nichts.
function parseGroupIds(value) {
  return String(value || "").split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z0-9_-]{1,64}$/.test(s)).slice(0, 20);
}

// Filter aus der Anfrage → WHERE-Teile und Parameter (ab $1). Unbekanntes wird ignoriert.
function allDevicesFilter(f) {
  const where = [];
  const params = [];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  // Ein Suchfeld: Name, IP, Kunde, Seriennummer und zusätzlich MAC, Tags — mit rmm.view (f.rmm) auch
  // Agent-Hostname und angemeldeter Benutzer (lib/device-search.js). `reason` ist der CASE-Ausdruck für
  // den Hinweis „Treffer: …" der Zeile (nur die Liste selbst wählt ihn aus).
  let reason = null;
  const search = deviceSearch.parseSearch(f.q, { rmm: f.rmm });
  if (search) {
    const m = deviceSearch.buildMatch(search, {
      add, idExpr: "e.gid", serialExpr: "e.serial",
      direct: (like) => `e.name ILIKE ${like} OR e.ip ILIKE ${like} OR e.customer_name ILIKE ${like}`,
    });
    where.push(m.where);
    reason = m.reason;
  }
  // „Älter als 5 Jahre" (Hardwarealter, Migration 073): nur Geräte mit gepflegtem Anschaffungsdatum.
  if (f.alter5) where.push(hardwareAge.olderThanSql("e.anschaffungsdatum", 5));
  // Der Gerätetyp ist Freitext („server", „Server"): der Filter ignoriert die Schreibweise (Live-Check B3).
  if (f.type) where.push(`lower(e.kind) = lower(${add(String(f.type))})`);
  if (f.location) where.push(`e.location = ${add(String(f.location))}`);
  const cust = Number(f.customer);
  if (Number.isInteger(cust) && cust > 0) where.push(`e.customer_id = ${add(cust)}`);
  // Kundengruppen (Migration 074): Geräte der Kunden, die in MINDESTENS einer der Gruppen sind. Der Geltungsbereich
  // bleibt wie heute — das ist nur ein weiterer Filter, kein Scope.
  const groupIds = parseGroupIds(f.group);
  if (groupIds.length) where.push(`e.customer_id IN (SELECT m.customer_id FROM customer_group_members m WHERE m.group_id = ANY(${add(groupIds)}::text[]))`);
  const online = "e.agent_seen > now() - interval '10 minutes'";
  const offline = "(e.agent_seen IS NULL OR e.agent_seen < now() - interval '30 minutes')";
  if (f.agent === "any") where.push("e.agent_id IS NOT NULL");
  else if (f.agent === "none") where.push("e.agent_id IS NULL");
  else if (f.agent === "online") where.push(`e.agent_id IS NOT NULL AND ${online}`);
  else if (f.agent === "offline") where.push(`e.agent_id IS NOT NULL AND ${offline}`);
  if (f.alerts) where.push("e.open_alerts > 0");
  if (f.reboot) where.push("e.heartbeat_state = 'pending_reboot'");
  // D1: Zustand aus dem Lagebild (vorberechnete Schlüsselliste, s. fleetStateIndex).
  if (Array.isArray(f.keys)) where.push(`e.key = ANY(${add(f.keys)}::text[])`);
  // Paket C: Merker der Gerätegesundheit (Datensicherung, Virenschutz, Updates …) — gilt auch für die Zähler je Zustand.
  if (Array.isArray(f.problemKeys)) where.push(`e.key = ANY(${add(f.problemKeys)}::text[])`);
  if (f.problems) {
    where.push(`(e.open_alerts > 0 OR e.patches_open > 0
                 OR (e.agent_id IS NOT NULL AND (e.agent_seen IS NULL OR e.agent_seen <= now() - interval '10 minutes'))
                 OR (e.warranty_until ~ '^\\d{4}-\\d{2}-\\d{2}' AND left(e.warranty_until, 10) < to_char(current_date, 'YYYY-MM-DD')))`);
  }
  return { where, params, reason };
}

// Sortierung der einen Geräteliste (Abschluss-Fixrunde 2, D1): Vorgabe „Dringlichkeit" —
// kritisch, Warnung, offline (Lagebild, Abnahme Welle 2 H7: wie lib/rmm-fleet.js URGENCY_RANK), dann offene Alarme,
// offene Patches, dann Name; Alternative „name". Rein, hängt die Schlüssellisten an params an (getestet).
function allDevicesOrder(opts, params) {
  if (opts.sort === "name") return "lower(e.name), e.key";
  const add = (v) => { params.push(v); return `$${params.length}`; };
  // Ohne Lagebild (kein rmm.view) nur Alarme und Patches.
  const r = opts.rankKeys;
  const fleetArms = r ? `WHEN e.key = ANY(${add(r.offline)}::text[]) THEN 2
                 WHEN e.key = ANY(${add(r.critical)}::text[]) THEN 0
                 WHEN e.key = ANY(${add(r.warning)}::text[]) THEN 1 ` : "";
  return `CASE ${fleetArms}WHEN e.open_alerts > 0 THEN 3
                 WHEN e.patches_open > 0 THEN 4 ELSE 5 END, lower(e.name), e.key`;
}

async function queryDeviceFileItemsAllCustomers(pool, opts = {}) {
  const pageSize = Math.min(DEVICE_PAGE_SIZE_MAX, Math.max(1, Number.parseInt(opts.pageSize, 10) || DEVICE_PAGE_SIZE));
  const page = Math.max(1, Number.parseInt(opts.page, 10) || 1);
  // Kundenkreis (P1): opts.scope = req.scope filtert schon die Basis — damit gelten Liste, Auswahllisten
  // und Zähler je Zustand nur für Kunden im Kreis. Ohne scope (Tests, interne Aufrufer) ungefiltert.
  const base = opts.scope
    ? `SELECT sb.* FROM (${allDevicesBaseSql(!!opts.activeOnly)}) sb WHERE ${opts.scope.sql("sb.customer_id")}`
    : allDevicesBaseSql(!!opts.activeOnly);
  const { where, params, reason } = allDevicesFilter(opts);
  const orderSql = allDevicesOrder(opts, params);
  // Review Abschluss-Fixrunde C1: Platzhalter MIT `$` (sonst Literale → Postgres lehnt die
  // Parameter ab). Test: höchster Platzhalter = Parameterzahl (device-file-routes.test.js).
  const limitP = `$${params.length + 1}`;
  const offsetP = `$${params.length + 2}`;
  const listSql = `WITH base AS (${base}),
            e AS (
              SELECT b.*, COALESCE(al.n, 0) AS open_alerts, COALESCE(pt.n, 0) AS patches_open
                FROM base b
                LEFT JOIN (SELECT general_device_id, count(*)::int AS n FROM rmm_alerts
                            WHERE status IN ('open', 'acknowledged') GROUP BY 1) al ON al.general_device_id = b.gid
                LEFT JOIN (SELECT ra.general_device_id, count(*)::int AS n FROM rmm_device_patches dp
                             JOIN rmm_agents ra ON ra.id = dp.agent_id AND ra.status <> 'revoked'
                            WHERE dp.status IN (${PENDING_PATCH_SQL}) GROUP BY 1) pt ON pt.general_device_id = b.gid)
       SELECT e.*, ${reason || "NULL::text"} AS match_reason, count(*) OVER ()::int AS total_count FROM e
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY ${orderSql}
        LIMIT ${limitP} OFFSET ${offsetP}`;
  // Review M2: Zähler je Zustand über DIESELBEN Filter wie die Liste (ohne den Zustandsfilter
  // selbst), je Gerät einmal — sonst passten Segmentzahl und Trefferzahl nicht zusammen.
  const countQuery = opts.rankKeys ? allDevicesStateCountsQuery(base, opts) : null;
  const [listRes, facetRes, countRes] = await Promise.all([
    pool.query(listSql, [...params, pageSize, (page - 1) * pageSize]),
    // Auswahllisten für Typ und Standort über den GANZEN Bestand, nicht nur die Seite.
    pool.query(
      `WITH base AS (${base})
       SELECT array_remove(array_agg(DISTINCT kind), NULL) AS kinds, array_remove(array_agg(DISTINCT location), NULL) AS locations,
              COALESCE(bool_or(anschaffungsdatum IS NOT NULL), false) AS has_age FROM base`
    ),
    countQuery ? pool.query(countQuery.sql, countQuery.params) : null,
  ]);
  const rows = listRes.rows;
  let total = rows.length ? rows[0].total_count : 0;
  // Seite hinter dem Ende (z. B. nach einem engeren Filter): die Gesamtzahl trotzdem liefern.
  if (!rows.length && page > 1) total = (await pool.query(listSql, [...params, 1, 0])).rows[0]?.total_count || 0;
  const facets = facetRes.rows[0] || {};
  const sortDe = (a) => (a || []).slice().sort((x, y) => x.localeCompare(y, "de"));
  const kinds = mergeCase(facets.kinds);
  return {
    items: rows.map((r) => ({
      key: r.key,
      name: r.name,
      kind: r.kind || "",
      location: r.location || "",
      ip: r.ip || "",
      os: r.os || "",
      source: r.source,
      hasAgent: !!r.agent_id,
      agentId: r.agent_id || null,
      inMaintenance: r.in_maintenance === true,
      lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
      pendingReboot: r.heartbeat_state === "pending_reboot",
      openAlerts: r.open_alerts || 0,
      patchesOpen: r.patches_open || 0,
      warrantyUntil: r.warranty_until || null,
      acquiredAt: r.anschaffungsdatum || null,
      matchReason: r.match_reason || null,
      customerId: r.customer_id,
      customerName: r.customer_name,
    })),
    total,
    page,
    pageSize,
    types: sortDe(kinds),
    locations: sortDe(facets.locations),
    // Gibt es irgendwo ein Anschaffungsdatum? Dann zeigt die Oberfläche den Filter „Älter als 5 Jahre“.
    hasAge: facets.has_age === true,
    ...(countRes ? { stateCounts: stateCountsFromRow(countRes.rows[0]) } : {}),
  };
}

// Schreibweisen desselben Worts („server"/"Server") zu einem Eintrag: die mit großem Anfangsbuchstaben gewinnt
// (Anzeige), sonst die erste. Rein, getestet.
function mergeCase(list) {
  const best = new Map();
  for (const v of list || []) {
    const key = String(v).toLowerCase();
    const cur = best.get(key);
    const upper = /^\p{Lu}/u.test(String(v));
    if (!cur || (upper && !/^\p{Lu}/u.test(cur))) best.set(key, v);
  }
  return [...best.values()];
}

function allDevicesStateCountsQuery(base, opts) {
  const { where, params } = allDevicesFilter({ ...opts, keys: undefined });
  const add = (v) => { params.push(v); return `$${params.length}`; };
  const r = opts.rankKeys;
  const off = add(r.offline), crit = add(r.critical), warn = add(r.warning), ok = add(r.ok || []);
  const sql = `WITH base AS (${base}),
            e AS (
              SELECT b.*, COALESCE(al.n, 0) AS open_alerts, COALESCE(pt.n, 0) AS patches_open
                FROM base b
                LEFT JOIN (SELECT general_device_id, count(*)::int AS n FROM rmm_alerts
                            WHERE status IN ('open', 'acknowledged') GROUP BY 1) al ON al.general_device_id = b.gid
                LEFT JOIN (SELECT ra.general_device_id, count(*)::int AS n FROM rmm_device_patches dp
                             JOIN rmm_agents ra ON ra.id = dp.agent_id AND ra.status <> 'revoked'
                            WHERE dp.status IN (${PENDING_PATCH_SQL}) GROUP BY 1) pt ON pt.general_device_id = b.gid)
       SELECT count(*) FILTER (WHERE e.key = ANY(${off}::text[]))::int AS offline,
              count(*) FILTER (WHERE e.key = ANY(${crit}::text[]))::int AS critical,
              count(*) FILTER (WHERE e.key = ANY(${warn}::text[]))::int AS warning,
              count(*) FILTER (WHERE e.key = ANY(${ok}::text[]))::int AS ok
         FROM e ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;
  return { sql, params };
}

function stateCountsFromRow(row) {
  const r = row || {};
  const c = { offline: r.offline || 0, critical: r.critical || 0, warning: r.warning || 0, ok: r.ok || 0 };
  return { problems: c.offline + c.critical + c.warning, ...c };
}

// Mehrere Fan-out-Antworten (Schlüssel + alte Schlüssel zusammengeführter Geräte, Migration 034)
// zu einer: Listen aneinander, doppelte Einträge (gleiche id) nur einmal. Bei nur einem Schlüssel
// genau die eine Antwort, unverändert.
function combineFanout(results, listFields) {
  if (results.length === 1) return results[0];
  const out = { ...results[0], available: results.some((r) => r.available) };
  if (results.some((r) => "canCreate" in r)) out.canCreate = results.some((r) => r.canCreate === true);
  for (const field of listFields) {
    const seen = new Set();
    out[field] = [];
    for (const r of results) {
      for (const item of r[field] || []) {
        const id = item && item.id !== undefined ? String(item.id) : null;
        if (id !== null && seen.has(id)) continue;
        if (id !== null) seen.add(id);
        out[field].push(item);
      }
    }
  }
  return out;
}

// Kundenkreis (P1): status kennt Monitore nur nach Ziel (IP/Name), ohne Kunden. Für beschränkte
// Konten gehen nur Ziele weiter, die ein Allgemeines Gerät eines Kunden im Kreis trägt (bei der
// Route je Kunde: dieses Kunden). Rack-Geräte und freie Ziele fallen für sie weg.
async function scopedTargets(pool, scope, customerId, targets) {
  if (!scope || unrestricted(scope, "monitor-ziele")) return targets;
  const list = (targets || []).map((t) => String(t || "").trim()).filter(Boolean).slice(0, LIST_TARGET_LIMIT);
  if (!list.length) return [];
  const lower = list.map((t) => t.toLowerCase());
  const cid = Number(customerId);
  const byCustomer = Number.isInteger(cid) && cid > 0;
  const { rows } = await pool.query(
    `SELECT lower(ip_adresse) AS ip, lower(name) AS name FROM general_devices
      WHERE ${scope.sql("customer_id")}${byCustomer ? " AND customer_id = $2" : ""}
        AND (lower(ip_adresse) = ANY($1::text[]) OR lower(name) = ANY($1::text[]))`,
    byCustomer ? [lower, cid] : [lower]
  );
  const ok = new Set();
  for (const r of rows) { if (r.ip) ok.add(r.ip); if (r.name) ok.add(r.name); }
  return list.filter((t) => ok.has(t.toLowerCase()));
}

// centralPermission(req, key): Rechte anderer Apps aus dem Rechte-Katalog (lib/central-permission.js).
function register(app, { pool, fetchImpl, hasPermission, centralPermission = null, callerOf = () => ({ actor: "", groups: [] }) }) {
  // Der Schlüssel selbst plus alle alten Schlüssel, die nach einer Gerätezusammenführung auf ihn
  // weiterleiten (device-merge.js) — Tickets, Runbook-Läufe und der Notfallplan-Eintrag, die noch
  // unter g<alt> gespeichert sind, erscheinen so in der Akte des Behalters.
  const keysWithAliases = async (customerId, key) => [key, ...(await deviceMerge.aliasKeysFor(pool, customerId, key))];

  // Alter Link auf eine zusammengeführte Akte (g<alt>) → Schlüssel des Behalters. Die Oberfläche
  // fragt das, wenn eine Akte nicht gefunden wird, und leitet dann um.
  app.get("/api/customers/:id/device-file/:key/resolve", async (req, res) => {
    res.json({ key: await deviceMerge.resolveDeviceKey(pool, req.params.id, req.params.key) });
  });

  app.get("/api/customers/:id/device-file-list", async (req, res) => {
    res.json({ items: await queryDeviceFileItems(pool, req.params.id) });
  });

  // "Alle Geräte" (Paket T2, Mehr-Menü der doku-Startseite): dieselbe Liste kundenübergreifend.
  // `activeOnly=1` blendet inaktive Kunden aus (Regel wie überall im Stack: Schalter, Vorgabe an).
  // Seiten und Filter serverseitig (s. queryDeviceFileItemsAllCustomers); Antwort
  // { items, total, page, pageSize, types, locations }.
  app.get("/api/device-file-list-all", async (req, res) => {
    const q = req.query || {};
    const flag = (v) => String(v || "") === "1";
    // Unsinnige Seiten (Text, 0, riesig) als Anfragefehler statt eines Datenbankfehlers (500).
    if (q.page !== undefined && q.page !== "" && !(/^\d{1,6}$/.test(String(q.page)) && Number(q.page) >= 1)) {
      return res.status(400).json({ error: "Ungültige Seite." });
    }
    if (q.pageSize !== undefined && q.pageSize !== "" && !/^\d{1,4}$/.test(String(q.pageSize))) {
      return res.status(400).json({ error: "Ungültige Seitengröße." });
    }
    // D1: Zustand/Befunde aus dem Lagebild nur mit rmm.view (wie /api/rmm/fleet), 30 s gecacht.
    const withFleet = !hasPermission || hasPermission(req, "rmm.view");
    const state = FLEET_STATES.includes(String(q.state || "")) ? String(q.state) : "";
    const index = withFleet ? fleetStateIndex(await rmmFleet.loadFleet(pool, { scope: req.scope }), state) : null;
    // Wie state nur mit rmm.view; ein unbekannter Schlüssel filtert nicht (Rückfall wie bei einem alten Link).
    const healthFlag = withFleet && healthMap.isDeviceFilter(q.flag) ? String(q.flag) : "";
    try {
    const problemKeys = healthFlag ? rmmHealth.keysWithFlag(await rmmHealth.loadFlaggedFleet(pool, { scope: req.scope }), healthFlag) : undefined;
    const out = await queryDeviceFileItemsAllCustomers(pool, {
      activeOnly: flag(q.activeOnly), q: q.q, rmm: withFleet, alter5: flag(q.alter5), type: q.type, location: q.location, customer: q.customer, group: q.group,
      agent: q.agent, alerts: flag(q.alerts), reboot: flag(q.reboot), problems: flag(q.problems),
      keys: index && state ? index.keys : undefined,
      problemKeys,
      sort: q.sort === "name" ? "name" : "dringlichkeit",
      rankKeys: index ? index.rankKeys : undefined,
      page: q.page, pageSize: q.pageSize,
      scope: req.scope,
    });
    if (index) {
      for (const it of out.items) {
        const f = index.byKey.get(it.key);
        if (f) { it.fleetState = f.state; it.issues = f.issues; }
      }
      // Zähler über alle Kunden nur für Unbeschränkte (Kundenkreis, P1).
      if (!out.stateCounts && (!req.scope || unrestricted(req.scope, "zaehler-alle-kunden"))) out.stateCounts = index.counts;
    }
    res.json(out);
    } catch (err) {
      // Review C1: ein Fehler beantwortet die Anfrage (500) statt sie hängen zu lassen.
      console.error("device-file-list-all:", err.message);
      res.status(500).json({ error: "Geräteliste nicht verfügbar." });
    }
  });

  // Dieselbe Überwachungs-Sammelabfrage wie /api/customers/:id/device-file-monitors, aber ohne
  // Kundenpfad davor — "Alle Geräte" mischt Ziele mehrerer Kunden in einem Aufruf, und die
  // bestehende Route ignoriert :id ohnehin (sie reicht nur `targets` weiter).
  app.get("/api/device-file-monitors-all", async (req, res) => {
    const targets = await scopedTargets(pool, req.scope, null, String(req.query.targets || "").split(","));
    res.json(
      await fetchMonitorsByTarget({
        statusUrl: process.env.STATUS_URL || "http://status:3000",
        targets,
        caller: callerOf(req),
        fetchImpl,
        maxTargets: LIST_TARGET_LIMIT,
      })
    );
  });

  // Seit Paket D2 (wiederkehrend) mit den Mustern wiederkehrender Störungen des Geräts
  // (`recurrences`), parallel abgefragt — die Karte zeigt sie als Hinweis über der Ticketliste.
  app.get("/api/customers/:id/device-file/:key/tickets", async (req, res) => {
    const centralId = await centralIdFor(pool, req.params.id);
    const keys = await keysWithAliases(req.params.id, req.params.key);
    const base = { ticketsUrl: process.env.TICKETS_URL || "http://tickets:3000", centralId, caller: callerOf(req), fetchImpl };
    const [results, patterns] = await Promise.all([
      Promise.all(keys.map((deviceKey) => fetchDeviceTickets({ ...base, deviceKey }))),
      Promise.all(keys.map((deviceKey) => fetchDeviceRecurrences({ ...base, deviceKey }))),
    ]);
    const out = combineFanout(results, ["open", "closed"]);
    res.json({ ...out, recurrences: combineFanout(patterns, ["items"]).items || [] });
  });

  // Karte "Runbooks" der Akte (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2).
  app.get("/api/customers/:id/device-file/:key/runbooks", async (req, res) => {
    const centralId = await centralIdFor(pool, req.params.id);
    const keys = await keysWithAliases(req.params.id, req.params.key);
    const results = await Promise.all(
      keys.map((deviceKey) =>
        fetchDeviceRuns({
          runbooksUrl: process.env.RUNBOOKS_URL || "http://runbooks:3000",
          centralId,
          deviceKey,
          fetchImpl,
        })
      )
    );
    res.json(combineFanout(results, ["runs"]));
  });

  // Karte "Notfallplan" der Akte (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 4).
  app.get("/api/customers/:id/device-file/:key/emergency", async (req, res) => {
    const centralId = await centralIdFor(pool, req.params.id);
    // Erster Treffer gewinnt: zuerst der aktuelle Schlüssel, dann die alten.
    let first = null;
    for (const deviceKey of await keysWithAliases(req.params.id, req.params.key)) {
      const r = await fetchEmergencySystem({
        emergencyUrl: process.env.EMERGENCY_URL || "http://emergency:3000",
        centralId,
        deviceKey,
        fetchImpl,
      });
      if (!first) first = r;
      if (r.system) return res.json(r);
    }
    res.json(first);
  });

  app.get("/api/customers/:id/device-file-monitors", async (req, res) => {
    const targets = await scopedTargets(pool, req.scope, req.params.id, String(req.query.targets || "").split(","));
    res.json(
      await fetchMonitorsByTarget({
        statusUrl: process.env.STATUS_URL || "http://status:3000",
        targets,
        caller: callerOf(req),
        fetchImpl,
        // Paket T2: dieser eine Endpunkt bedient sowohl die Karte "Überwachung" der Akte (1-2
        // Ziele) als auch die Geräteliste (bis zu einer ganzen Seite). Der höhere Deckel schadet
        // der Akte nicht — sie sendet ohnehin nie mehr als IP + Name.
        maxTargets: LIST_TARGET_LIMIT,
      })
    );
  });

  // Geräteliste (Paket T2): offene Tickets zu bis zu 200 Geräteschlüsseln in EINEM Sammelaufruf.
  app.get("/api/customers/:id/device-file-tickets-batch", async (req, res) => {
    const centralId = await centralIdFor(pool, req.params.id);
    const keys = String(req.query.keys || "").split(",");
    res.json(
      await fetchTicketCountsByDevice({
        ticketsUrl: process.env.TICKETS_URL || "http://tickets:3000",
        centralId,
        deviceKeys: keys,
        caller: callerOf(req),
        fetchImpl,
      })
    );
  });

  // Kundenübergreifende Geräteliste ("Alle Geräte"): dieselbe Tickets-Sammelabfrage, aber ohne
  // zentrale Kunden-ID — jeder Geräteschlüssel gehört zu einem anderen Kunden. tickets' Endpunkt
  // braucht trotzdem GENAU eine central_id je Aufruf; ein wirklich kundenübergreifender
  // Sammelaufruf bräuchte dort eine eigene Erweiterung (offen, s. Bericht). Bis dahin bleibt die
  // Tickets-Spalte in der kundenübergreifenden Liste leer statt N Aufrufen (einer je Kunde).

  // Karte "Verknüpfung"/"Wissen" der g-Akte: das verknüpfte Schrankgerät (Schrank/HE) plus dessen
  // know_url, falls general_devices.linked_device_id gesetzt ist. Nur für `key` = g<id> sinnvoll —
  // ein Schrankgerät (r<id>) hat selbst keine Rückwärtsverknüpfung zu prüfen, die Karte der
  // Rack-Akte zeigt stattdessen die Verknüpfen-Aktion (device-file-ui.js).
  app.get("/api/customers/:id/device-file/:key/rack-link", async (req, res) => {
    const m = /^g([1-9][0-9]*)$/i.exec(String(req.params.key || "").trim());
    if (!m) return res.json({ linked: null });
    const gdRes = await pool.query(`SELECT linked_device_id FROM general_devices WHERE id = $1 AND customer_id = $2`, [
      Number(m[1]),
      req.params.id,
    ]);
    const linkedId = gdRes.rows[0] && gdRes.rows[0].linked_device_id;
    // Kabel, die von einem Schrank direkt zu diesem Gerät gehen („Gerät außerhalb anschließen“, public/racks-outside-ui.js).
    const { rows: cables } = gdRes.rows[0]
      ? await pool.query(
        `SELECT c.id, c.port_a_id, c.vlan, c.end_room, c.cable_no, c.planned, r.id AS rack_id FROM connections c
           JOIN ports p ON p.id = c.port_a_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
          WHERE c.end_device_id = $1 AND r.customer_id = $2 ORDER BY c.id`,
        [Number(m[1]), req.params.id]
      )
      : { rows: [] };
    const ends = await cableLog.describePorts(pool, cables.map((c) => c.port_a_id));
    const plugged = cables.map((c) => ({ ...ends.get(c.port_a_id), portId: c.port_a_id, rackId: c.rack_id, room: c.end_room, vlan: c.vlan, cableNo: c.cable_no || "", planned: c.planned === true }));
    if (!linkedId) return res.json({ linked: null, plugged });
    const rackRes = await pool.query(
      `SELECT d.id, d.name, d.position_u, d.height_u, d.know_url, d.planned, r.id AS rack_id, r.name AS rack_name
         FROM devices d JOIN racks r ON r.id = d.rack_id
        WHERE d.id = $1`,
      [linkedId]
    );
    const row = rackRes.rows[0];
    if (!row) return res.json({ linked: null, plugged });
    res.json({
      plugged,
      linked: {
        key: `r${row.id}`,
        deviceId: row.id,
        name: row.name,
        positionU: row.position_u,
        heightU: row.height_u,
        knowUrl: row.know_url || null,
        rackId: row.rack_id,
        rackName: row.rack_name,
        planned: row.planned === true,
      },
    });
  });

  // Karte "Wissen": bis zu 5 Treffer aus know zur Modell-/Gerätebezeichnung (`q`, vom Client
  // gebaut — er hat Name/Typ ohnehin schon geladen, ein zweiter Lesezugriff auf
  // general_devices/devices wäre hier unnötig).
  app.get("/api/customers/:id/device-file/:key/knowledge", async (req, res) => {
    res.json(
      await fetchKnowledge({
        knowUrl: process.env.KNOW_URL || "http://know:3000",
        query: req.query.q,
        caller: callerOf(req),
        fetchImpl,
      })
    );
  });

  // „In status überwachen" — host/deviceName kommen vom Client, der die Gerätedaten ohnehin schon
  // geladen hat (kein zweiter Lesezugriff auf general_devices/devices nötig).
  app.post("/api/customers/:id/device-file/:key/monitor", async (req, res) => {
    // Ein Monitor ist ein Objekt in status — dafür gilt dessen Recht, nicht doku.write (Audit K3).
    if (centralPermission && !(await centralPermission(req, "status.monitore"))) {
      return res.status(403).json({ error: "Dafür fehlt das Recht.", permission: "status.monitore" });
    }
    const host = String((req.body || {}).host || "").trim();
    const deviceName = String((req.body || {}).deviceName || "").trim().slice(0, 200);
    const centralId = await centralIdFor(pool, req.params.id);
    const result = await createDeviceMonitor({
      statusUrl: process.env.STATUS_URL || "http://status:3000",
      host,
      deviceName,
      centralId,
      fetchImpl,
    });
    if (!result.ok) return res.status(502).json({ error: result.error });
    res.status(result.existing ? 200 : 201).json({ monitor: result.monitor, existing: result.existing });
  });
}

module.exports = {
  register,
  fetchDeviceTickets,
  fetchDeviceRecurrences,
  fetchDeviceRuns,
  fetchEmergencySystem,
  fetchMonitorsByTarget,
  fetchTicketCountsByDevice,
  fetchKnowledge,
  createDeviceMonitor,
  centralIdFor,
  queryDeviceFileItems,
  queryDeviceFileItemsAllCustomers,
  fleetStateIndex,
  allDevicesFilter,
  parseGroupIds,
  allDevicesOrder,
  allDevicesStateCountsQuery,
  allDevicesBaseSql,
  mergeCase,
};
