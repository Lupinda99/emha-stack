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

// Weiterleitung alter Schlüssel zusammengeführter Geräte (Migration 034, Tiefen-Audit A1).
const deviceMerge = require("./device-merge");

const DEFAULT_TIMEOUT_MS = 3000;
const LIST_TARGET_LIMIT = 200; // Sammelaufrufe für die Liste (status/tickets) — s. Punkt 3/4 oben.
const CROSS_CUSTOMER_DEVICE_LIMIT = 500; // "Alle Geräte": Deckel, damit ein sehr großer Bestand die Seite nicht sprengt.

async function timeoutFetch(url, opts, timeoutMs, fetchImpl) {
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await doFetch(url, { ...opts, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Tickets eines Geräts über tickets' `GET /api/internal/devices/tickets` (Paket T). Scheitert
// alles, was schiefgehen kann (kein Secret, tickets nicht erreichbar, Zeitüberschreitung) in
// `{ available: false, open: [], closed: [] }` — nie in einer Ausnahme, die die Akte sprengt
// (Spec: „nicht verfügbar“ statt die Seite zu blockieren).
async function fetchDeviceTickets({ ticketsUrl, secret, centralId, deviceKey, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!secret || !centralId || !deviceKey) return { available: false, open: [], closed: [] };
  try {
    const res = await timeoutFetch(
      `${ticketsUrl}/api/internal/devices/tickets?customer=${encodeURIComponent(centralId)}&device=${encodeURIComponent(deviceKey)}`,
      { headers: { "X-Internal-Auth": secret, "X-Origin-App": "doku", accept: "application/json" } },
      timeoutMs,
      fetchImpl
    );
    if (!res.ok) return { available: false, open: [], closed: [] };
    const data = await res.json().catch(() => null);
    return {
      available: true,
      open: Array.isArray(data && data.open) ? data.open : [],
      closed: Array.isArray(data && data.closed) ? data.closed : [],
    };
  } catch {
    return { available: false, open: [], closed: [] };
  }
}

// Monitore zu bis zu `maxTargets` Zielen über status' `GET /api/internal/monitors/by-target`
// (Paket T). Vorgabe 10 (ein einzelnes Gerät: IP, ein bis zwei Hostnamen) — die Geräteliste
// (Paket T2) ruft mit `maxTargets: LIST_TARGET_LIMIT` (200, status' eigener Deckel dort) alle
// Ziele einer Seite in einem Aufruf ab. Dieselbe Rückwärtsregel bei Ausfall wie oben.
async function fetchMonitorsByTarget({ statusUrl, secret, targets, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS, maxTargets = 10 }) {
  const list = (targets || []).map((t) => String(t || "").trim()).filter(Boolean).slice(0, maxTargets);
  if (!secret || list.length === 0) return { available: !!secret, items: [] };
  try {
    const res = await timeoutFetch(
      `${statusUrl}/api/internal/monitors/by-target?targets=${encodeURIComponent(list.join(","))}`,
      { headers: { "X-Internal-Auth": secret, "X-Origin-App": "doku", accept: "application/json" } },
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
async function createDeviceMonitor({ statusUrl, secret, host, deviceName, centralId, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!secret || !host) return { ok: false, error: "Kein Ziel für einen Monitor (Gerät hat keine IP)." };
  try {
    const res = await timeoutFetch(
      `${statusUrl}/api/internal/monitors/from-device`,
      {
        method: "POST",
        headers: { "X-Internal-Auth": secret, "X-Origin-App": "doku", "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ host, deviceName: deviceName || "", customerCentralId: centralId || "" }),
      },
      timeoutMs,
      fetchImpl
    );
    const data = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: (data && data.error) || `status meldet Fehler (${res.status})` };
    return { ok: true, monitor: data.monitor, existing: !!data.existing };
  } catch {
    return { ok: false, error: "status ist gerade nicht erreichbar." };
  }
}

// Durchläufe eines Geräts über runbooks' `GET /api/internal/devices/runs` (Ausbau-Runde
// 2026-09-24 "Rückverweise", Auftrag Punkt 2, Karte "Runbooks" der Akte). Dieselbe
// Rückwärtsregel bei Ausfall wie fetchDeviceTickets oben — nie eine Ausnahme, die die Akte sprengt.
async function fetchDeviceRuns({ runbooksUrl, secret, centralId, deviceKey, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!secret || !centralId || !deviceKey) return { available: false, runs: [] };
  try {
    const res = await timeoutFetch(
      `${runbooksUrl}/api/internal/devices/runs?customer=${encodeURIComponent(centralId)}&device=${encodeURIComponent(deviceKey)}`,
      { headers: { "X-Internal-Auth": secret, "X-Origin-App": "doku", accept: "application/json" } },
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
async function fetchEmergencySystem({ emergencyUrl, secret, centralId, deviceKey, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!secret || !centralId || !deviceKey) return { available: false, system: null };
  try {
    const res = await timeoutFetch(
      `${emergencyUrl}/api/internal/customers/${encodeURIComponent(centralId)}/systems/by-source?key=${encodeURIComponent(deviceKey)}`,
      { headers: { "X-Internal-Auth": secret, "X-Origin-App": "doku", accept: "application/json" } },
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
async function fetchTicketCountsByDevice({ ticketsUrl, secret, centralId, deviceKeys, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const keys = (deviceKeys || []).map((k) => String(k || "").trim()).filter(Boolean).slice(0, LIST_TARGET_LIMIT);
  if (!secret || !centralId) return { available: false, items: [] };
  if (keys.length === 0) return { available: true, items: [] };
  try {
    const res = await timeoutFetch(
      `${ticketsUrl}/api/internal/devices/tickets-by-device?customer=${encodeURIComponent(centralId)}&devices=${encodeURIComponent(keys.join(","))}`,
      { headers: { "X-Internal-Auth": secret, "X-Origin-App": "doku", accept: "application/json" } },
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
async function fetchKnowledge({ knowUrl, secret, query, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const q = String(query || "").trim().slice(0, 200);
  if (!secret || !q) return { available: !!secret, items: [] };
  try {
    const res = await timeoutFetch(
      `${knowUrl}/api/internal/search?q=${encodeURIComponent(q)}`,
      { headers: { "X-Internal-Auth": secret, "X-Origin-App": "doku", accept: "application/json" } },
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
// `crossCustomer` (Paket T2, „Alle Geräte"): dieselben zwei Abfragen, zusätzlich über customers
// verknüpft (Papierkorb raus, `activeOnly` optional) und mit `customerId`/`customerName` je Zeile,
// gedeckelt auf CROSS_CUSTOMER_DEVICE_LIMIT — eine eigene kleine Funktion statt eines Parameters
// an der bestehenden Abfrage oben, damit deren SQL (und die Tests, die exakt an ihrem Anfang
// ansetzen) unverändert bleibt.
async function queryDeviceFileItems(pool, customerId) {
  const [generalRes, rackRes] = await Promise.all([
    pool.query(
      `SELECT gd.id, 'g' || gd.id AS key, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind,
              COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
              NULLIF(btrim(gd.ip_adresse), '') AS ip, gd.last_seen_at,
              NULLIF(gd.warranty_until, '') AS warranty_until,
              a.id AS agent_id,
              (SELECT count(*)::int FROM rmm_alerts al
                WHERE al.general_device_id = gd.id AND al.status IN ('open', 'acknowledged')) AS open_alerts,
              (SELECT count(*)::int FROM rmm_device_patches dp
                WHERE dp.agent_id IN (SELECT ra2.id FROM rmm_agents ra2
                                       WHERE ra2.general_device_id = gd.id AND ra2.status <> 'revoked')
                  AND dp.status IN ('detected', 'installing')) AS patches_open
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
              COALESCE(NULLIF(btrim(d.type), ''), 'Rack-Gerät') AS kind, r.name AS location
         FROM devices d JOIN racks r ON r.id = d.rack_id
        WHERE r.customer_id = $1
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
    })),
    ...rackRes.rows.map((r) => ({
      key: r.key,
      name: r.name,
      kind: r.kind || "",
      location: r.location || "",
      ip: "",
      source: "rack",
      hasAgent: false,
      lastSeenAt: null,
      openAlerts: 0,
      patchesOpen: 0,
      warrantyUntil: null,
    })),
  ];
  items.sort((a, b) => a.name.localeCompare(b.name, "de"));
  return items;
}

// Dieselben zwei Abfragen, kundenübergreifend: customers verknüpft (Papierkorb immer raus,
// `activeOnly` blendet zusätzlich inaktive Kunden aus — dieselbe Regel wie überall im Stack),
// je Zeile `customerId`/`customerName`, gedeckelt auf `limit` (Vorgabe
// CROSS_CUSTOMER_DEVICE_LIMIT). Zwei separate, kleine Abfragen statt eines UNION — general_devices
// und devices haben zu unterschiedliche Spalten, ein UNION läse sich nur schwerer.
async function queryDeviceFileItemsAllCustomers(pool, { activeOnly = false, limit = CROSS_CUSTOMER_DEVICE_LIMIT } = {}) {
  const activeSql = activeOnly ? " AND c.active" : "";
  const [generalRes, rackRes] = await Promise.all([
    pool.query(
      `SELECT gd.id, 'g' || gd.id AS key, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind,
              COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
              NULLIF(btrim(gd.ip_adresse), '') AS ip, gd.last_seen_at,
              NULLIF(gd.warranty_until, '') AS warranty_until,
              a.id AS agent_id,
              (SELECT count(*)::int FROM rmm_alerts al
                WHERE al.general_device_id = gd.id AND al.status IN ('open', 'acknowledged')) AS open_alerts,
              (SELECT count(*)::int FROM rmm_device_patches dp
                WHERE dp.agent_id IN (SELECT ra2.id FROM rmm_agents ra2
                                       WHERE ra2.general_device_id = gd.id AND ra2.status <> 'revoked')
                  AND dp.status IN ('detected', 'installing')) AS patches_open,
              c.id AS customer_id, c.name AS customer_name
         FROM general_devices gd
         JOIN customers c ON c.id = gd.customer_id AND c.deleted_at IS NULL${activeSql}
         LEFT JOIN locations l ON l.id = gd.location_id
         LEFT JOIN LATERAL (SELECT ra.id FROM rmm_agents ra
                     WHERE ra.general_device_id = gd.id AND ra.status <> 'revoked'
                     ORDER BY ra.id DESC LIMIT 1) a ON true
        ORDER BY lower(gd.name)
        LIMIT $1`,
      [limit]
    ),
    pool.query(
      `SELECT d.id, 'r' || d.id AS key, d.name,
              COALESCE(NULLIF(btrim(d.type), ''), 'Rack-Gerät') AS kind, r.name AS location,
              c.id AS customer_id, c.name AS customer_name
         FROM devices d
         JOIN racks r ON r.id = d.rack_id
         JOIN customers c ON c.id = r.customer_id AND c.deleted_at IS NULL${activeSql}
        WHERE NOT EXISTS (
                SELECT 1 FROM general_devices gd2
                 WHERE gd2.customer_id = r.customer_id AND gd2.linked_device_id = d.id::text
              )
        ORDER BY lower(d.name)
        LIMIT $1`,
      [limit]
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
      customerId: r.customer_id,
      customerName: r.customer_name,
    })),
    ...rackRes.rows.map((r) => ({
      key: r.key,
      name: r.name,
      kind: r.kind || "",
      location: r.location || "",
      ip: "",
      source: "rack",
      hasAgent: false,
      lastSeenAt: null,
      openAlerts: 0,
      patchesOpen: 0,
      warrantyUntil: null,
      customerId: r.customer_id,
      customerName: r.customer_name,
    })),
  ];
  items.sort((a, b) => a.name.localeCompare(b.name, "de"));
  return items.slice(0, limit);
}

// Mehrere Fan-out-Antworten (Schlüssel + alte Schlüssel zusammengeführter Geräte, Migration 034)
// zu einer: Listen aneinander, doppelte Einträge (gleiche id) nur einmal. Bei nur einem Schlüssel
// genau die eine Antwort, unverändert.
function combineFanout(results, listFields) {
  if (results.length === 1) return results[0];
  const out = { ...results[0], available: results.some((r) => r.available) };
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

function register(app, { pool, fetchImpl }) {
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
  app.get("/api/device-file-list-all", async (req, res) => {
    const activeOnly = String(req.query.activeOnly || "") === "1";
    const items = await queryDeviceFileItemsAllCustomers(pool, { activeOnly });
    res.json({ items, limit: CROSS_CUSTOMER_DEVICE_LIMIT, truncated: items.length >= CROSS_CUSTOMER_DEVICE_LIMIT });
  });

  // Dieselbe Überwachungs-Sammelabfrage wie /api/customers/:id/device-file-monitors, aber ohne
  // Kundenpfad davor — "Alle Geräte" mischt Ziele mehrerer Kunden in einem Aufruf, und die
  // bestehende Route ignoriert :id ohnehin (sie reicht nur `targets` weiter).
  app.get("/api/device-file-monitors-all", async (req, res) => {
    const targets = String(req.query.targets || "").split(",");
    res.json(
      await fetchMonitorsByTarget({
        statusUrl: process.env.STATUS_URL || "http://status:3000",
        secret: process.env.CUSTOMERS_INTERNAL_SECRET || "",
        targets,
        fetchImpl,
        maxTargets: LIST_TARGET_LIMIT,
      })
    );
  });

  app.get("/api/customers/:id/device-file/:key/tickets", async (req, res) => {
    const centralId = await centralIdFor(pool, req.params.id);
    const keys = await keysWithAliases(req.params.id, req.params.key);
    const results = await Promise.all(
      keys.map((deviceKey) =>
        fetchDeviceTickets({
          ticketsUrl: process.env.TICKETS_URL || "http://tickets:3000",
          secret: process.env.CUSTOMERS_INTERNAL_SECRET || "",
          centralId,
          deviceKey,
          fetchImpl,
        })
      )
    );
    res.json(combineFanout(results, ["open", "closed"]));
  });

  // Karte "Runbooks" der Akte (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2).
  app.get("/api/customers/:id/device-file/:key/runbooks", async (req, res) => {
    const centralId = await centralIdFor(pool, req.params.id);
    const keys = await keysWithAliases(req.params.id, req.params.key);
    const results = await Promise.all(
      keys.map((deviceKey) =>
        fetchDeviceRuns({
          runbooksUrl: process.env.RUNBOOKS_URL || "http://runbooks:3000",
          secret: process.env.CUSTOMERS_INTERNAL_SECRET || "",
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
        secret: process.env.CUSTOMERS_INTERNAL_SECRET || "",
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
    const targets = String(req.query.targets || "").split(",");
    res.json(
      await fetchMonitorsByTarget({
        statusUrl: process.env.STATUS_URL || "http://status:3000",
        secret: process.env.CUSTOMERS_INTERNAL_SECRET || "",
        targets,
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
        secret: process.env.CUSTOMERS_INTERNAL_SECRET || "",
        centralId,
        deviceKeys: keys,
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
    if (!linkedId) return res.json({ linked: null });
    const rackRes = await pool.query(
      `SELECT d.id, d.name, d.position_u, d.height_u, d.know_url, r.id AS rack_id, r.name AS rack_name
         FROM devices d JOIN racks r ON r.id = d.rack_id
        WHERE d.id = $1`,
      [linkedId]
    );
    const row = rackRes.rows[0];
    if (!row) return res.json({ linked: null });
    res.json({
      linked: {
        key: `r${row.id}`,
        deviceId: row.id,
        name: row.name,
        positionU: row.position_u,
        heightU: row.height_u,
        knowUrl: row.know_url || null,
        rackId: row.rack_id,
        rackName: row.rack_name,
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
        secret: process.env.CUSTOMERS_INTERNAL_SECRET || "",
        query: req.query.q,
        fetchImpl,
      })
    );
  });

  // „In status überwachen" — host/deviceName kommen vom Client, der die Gerätedaten ohnehin schon
  // geladen hat (kein zweiter Lesezugriff auf general_devices/devices nötig).
  app.post("/api/customers/:id/device-file/:key/monitor", async (req, res) => {
    const host = String((req.body || {}).host || "").trim();
    const deviceName = String((req.body || {}).deviceName || "").trim().slice(0, 200);
    const centralId = await centralIdFor(pool, req.params.id);
    const result = await createDeviceMonitor({
      statusUrl: process.env.STATUS_URL || "http://status:3000",
      secret: process.env.CUSTOMERS_INTERNAL_SECRET || "",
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
  fetchDeviceRuns,
  fetchEmergencySystem,
  fetchMonitorsByTarget,
  fetchTicketCountsByDevice,
  fetchKnowledge,
  createDeviceMonitor,
  centralIdFor,
  queryDeviceFileItems,
  queryDeviceFileItemsAllCustomers,
};
