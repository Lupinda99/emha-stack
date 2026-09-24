// Geräteakte (Paket T, 2026-09-24) — Routen, die NICHT schon in rack-routes.js
// (GET /api/devices/:id/detail, PATCH /api/devices/:id/inventory) oder server.js
// (GET /api/general-devices/:id/detail) stehen:
//
//   1. GET /api/customers/:id/device-file-list — Schrank- und sonstige Geräte EINES Kunden in
//      einer Liste (verknüpfte Paare nur einmal, das verknüpfte Schrankgerät fällt raus).
//   2. GET /api/customers/:id/device-file/:key/tickets — Fan-out zu tickets' internem Endpunkt
//      (Karte „Tickets" der Akte).
//   3. GET /api/customers/:id/device-file-monitors?targets=… — Fan-out zu status' internem
//      Endpunkt (Karte „Überwachung", auch für die Liste selbst nutzbar).
//
// Eigene Datei statt eines Blocks in server.js (7000 Zeilen, lädt beim Erfordern sofort einen
// Pool und ruft app.listen() auf — nicht `node --test`-fähig): dieselbe Begründung wie
// rack-routes.js. Ein anderer Agent baut zeitgleich an Fristen-Erinnerungen in server.js/app.js;
// diese Datei berührt keins von beidem außer über die zwei Zeilen, die server.js zum Einhängen
// braucht (require + Aufruf, wie bei documentsRoutes/rmmMonthlyReportRoutes).
"use strict";

const DEFAULT_TIMEOUT_MS = 3000;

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

// Monitore zu bis zu 10 Zielen über status' `GET /api/internal/monitors/by-target` (Paket T).
// Dieselbe Rückwärtsregel bei Ausfall wie oben.
async function fetchMonitorsByTarget({ statusUrl, secret, targets, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const list = (targets || []).map((t) => String(t || "").trim()).filter(Boolean).slice(0, 10);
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

async function centralIdFor(pool, customerId) {
  const { rows } = await pool.query("SELECT central_id FROM customers WHERE id = $1", [customerId]);
  return (rows[0] && rows[0].central_id) || null;
}

// Kombinierte Geräteliste eines Kunden (Spec „Zentrale Geräteliste"): Schrank- und general_devices-
// Geräte in EINER Liste, ein verknüpftes Schrankgerät (general_devices.linked_device_id, siehe
// rack-routes.js) erscheint nur als general_devices-Zeile, nicht doppelt. Bewusst ohne die
// Zusatzspalten aus tickets/status (offene Tickets, Überwachungszustand je Zeile): ein
// Sammelaufruf je Zeile wäre wieder N Rundreisen. status' by-target erlaubt zwar mehrere Ziele in
// einem Aufruf und ließe sich für die IP-Spalte noch anschließen — offen gelassen (siehe Bericht),
// tickets' Endpunkt nimmt bisher nur EIN Gerät je Aufruf und bräuchte dafür zuerst eine eigene
// Erweiterung dort.
function register(app, { pool, fetchImpl }) {
  app.get("/api/customers/:id/device-file-list", async (req, res) => {
    const customerId = req.params.id;
    const [generalRes, rackRes] = await Promise.all([
      pool.query(
        `SELECT gd.id, 'g' || gd.id AS key, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind,
                COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
                NULLIF(btrim(gd.ip_adresse), '') AS ip, gd.last_seen_at,
                a.id AS agent_id,
                (SELECT count(*)::int FROM rmm_alerts al
                  WHERE al.general_device_id = gd.id AND al.status IN ('open', 'acknowledged')) AS open_alerts
           FROM general_devices gd
           LEFT JOIN locations l ON l.id = gd.location_id
           LEFT JOIN rmm_agents a ON a.general_device_id = gd.id AND a.status <> 'revoked'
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
      })),
    ];
    items.sort((a, b) => a.name.localeCompare(b.name, "de"));
    res.json({ items });
  });

  app.get("/api/customers/:id/device-file/:key/tickets", async (req, res) => {
    const centralId = await centralIdFor(pool, req.params.id);
    res.json(
      await fetchDeviceTickets({
        ticketsUrl: process.env.TICKETS_URL || "http://tickets:3000",
        secret: process.env.CUSTOMERS_INTERNAL_SECRET || "",
        centralId,
        deviceKey: req.params.key,
        fetchImpl,
      })
    );
  });

  app.get("/api/customers/:id/device-file-monitors", async (req, res) => {
    const targets = String(req.query.targets || "").split(",");
    res.json(
      await fetchMonitorsByTarget({
        statusUrl: process.env.STATUS_URL || "http://status:3000",
        secret: process.env.CUSTOMERS_INTERNAL_SECRET || "",
        targets,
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

module.exports = { register, fetchDeviceTickets, fetchMonitorsByTarget, createDeviceMonitor, centralIdFor };
