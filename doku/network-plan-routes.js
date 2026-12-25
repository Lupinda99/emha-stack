// Netzwerkplan — HTTP-Schicht (Paket R, Ausbau-Playbook 2026-09-24). Eigenes Modul aus demselben
// Grund wie rack-routes.js/documents-routes.js: server.js ruft am Dateiende initDb() und
// app.listen() auf und lässt sich deshalb in keinem Test laden.
//
// Rechte: reines Lesen (JSON + zwei Export-Routen), keine eigene Rechteprüfung — wie jedes andere
// Kundenlesen in doku (auch "doku-no-secrets" sieht den Plan vollständig: er enthält kein
// Geheimnis, nur Namen/IP-Adressen/Portnummern, dieselben Angaben, die die Schrank- und
// Geräteansichten ohnehin offen zeigen). Ein Kunde im Papierkorb (deleted_at gesetzt) liefert
// überall hier 404 — dieselbe Regel wie GET /api/customers/:id/export-all in server.js.
"use strict";

const netplan = require("./network-plan");
const { attachmentHeader } = require("./lib/content-disposition");

function parseLocationId(q) {
  const n = parseInt(q, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function sanitizeFilename(name) {
  return String(name || "Netzwerkplan").replace(/[^a-zA-Z0-9äöüÄÖÜß _-]/g, "_").trim() || "Netzwerkplan";
}

// Geplante Geräte und Kabel (lib/rack-plan.js) fehlen: der Plan zeigt das Netz, wie es heute steht.
// Alle Rohdaten für einen Kunden EINMAL laden (unabhängig vom Standort-Filter, der greift erst in
// buildTopology) — die JSON-Route, der SVG- und der PDF-Export brauchen exakt dieselbe Abfrage.
async function loadTopologyData(pool, customerId) {
  const [locations, racks, devices, ports, connections, generalDevices, agents, networkOverviews] = await Promise.all([
    pool.query(`SELECT id, name FROM locations WHERE customer_id = $1 ORDER BY name`, [customerId]),
    pool.query(`SELECT id, name, location_id FROM racks WHERE customer_id = $1`, [customerId]),
    pool.query(
      `SELECT d.id, d.rack_id, d.name, d.type
         FROM devices d JOIN racks r ON r.id = d.rack_id
        WHERE r.customer_id = $1 AND NOT d.planned`,
      [customerId]
    ),
    pool.query(
      `SELECT p.id, p.device_id, p.port_number, p.kind, p.label
         FROM ports p JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
        WHERE r.customer_id = $1 AND NOT d.planned`,
      [customerId]
    ),
    pool.query(
      `SELECT c.id, c.port_a_id, c.port_b_id, c.vlan, c.cable_type, c.speed, c.note, c.trunk, c.tagged_vlans, c.end_device_id, c.end_name, c.end_room
         FROM connections c
         JOIN ports pa ON pa.id = c.port_a_id JOIN devices da ON da.id = pa.device_id JOIN racks ra ON ra.id = da.rack_id
        WHERE ra.customer_id = $1 AND NOT c.planned`,
      [customerId]
    ),
    pool.query(
      `SELECT id, name, geraetetyp, ip_adresse, location_id, linked_device_id FROM general_devices WHERE customer_id = $1`,
      [customerId]
    ),
    pool.query(
      `SELECT general_device_id, last_seen_at, last_heartbeat_at, service_mode, status
         FROM rmm_agents WHERE customer_id = $1 AND general_device_id IS NOT NULL AND status <> 'revoked'`,
      [customerId]
    ),
    pool.query(
      `SELECT location_id, gateway, oeffentliche_ip, ip_adressbereich FROM network_overview WHERE customer_id = $1`,
      [customerId]
    ),
  ]);
  return {
    locations: locations.rows,
    racks: racks.rows,
    devices: devices.rows,
    ports: ports.rows,
    connections: connections.rows,
    generalDevices: generalDevices.rows,
    agents: agents.rows,
    networkOverviews: networkOverviews.rows,
  };
}

// Kunde + Rohdaten + fertiges Layout in einem Rutsch. `null`, wenn der Kunde nicht existiert oder
// im Papierkorb liegt (Aufrufer antwortet dann mit 404).
async function buildLayoutForCustomer(pool, customerId, opts) {
  const customerRes = await pool.query(`SELECT id, name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId]);
  if (customerRes.rows.length === 0) return null;
  const customer = customerRes.rows[0];
  const data = await loadTopologyData(pool, customerId);
  const topology = netplan.buildTopology(data, opts);
  const layout = netplan.layoutTopology(topology, opts && opts.layout);
  return { customer, topology, layout };
}

function register(app, deps) {
  const { pool, logAudit, currentUser, viaAssistant, pdf } = deps;
  const via = typeof viaAssistant === "function" ? viaAssistant : (req, detail) => detail;

  app.get("/api/customers/:id/network-plan", async (req, res) => {
    const result = await buildLayoutForCustomer(pool, req.params.id, { locationId: parseLocationId(req.query.location) });
    if (!result) return res.status(404).json({ error: "Kunde nicht gefunden" });
    res.json({
      customer: { id: result.customer.id, name: result.customer.name },
      locations: result.topology.locations,
      layout: result.layout,
    });
  });

  app.get("/api/customers/:id/network-plan/export.svg", async (req, res) => {
    const result = await buildLayoutForCustomer(pool, req.params.id, { locationId: parseLocationId(req.query.location) });
    if (!result) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const svg = netplan.renderSvgDocument(result.layout);
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.setHeader("Content-Disposition", attachmentHeader(`${sanitizeFilename(result.customer.name)} - Netzwerkplan.svg`));
    await logAudit(pool, {
      customerId: result.customer.id,
      customerName: result.customer.name,
      entityType: "customer",
      entityName: result.customer.name,
      action: "exported",
      detail: via(req, "Netzwerkplan als SVG"),
      actor: currentUser(req),
    });
    res.send(svg);
  });

  app.get("/api/customers/:id/network-plan/export.pdf", async (req, res) => {
    const result = await buildLayoutForCustomer(pool, req.params.id, { locationId: parseLocationId(req.query.location) });
    if (!result) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const size = req.query.size === "A3" ? "A3" : "A4";
    const { newDoc, headerBand, footer, toBuffer, margin, colors, brandingFor } = pdf;
    const doc = newDoc("landscape", size);
    if (typeof brandingFor === "function") doc.stackBranding = await brandingFor(result.customer.id);
    const bufferPromise = toBuffer(doc);
    const locLabel = result.topology.locations.length === 1 ? result.topology.locations[0].name : `${result.topology.locations.length} Standorte`;
    headerBand(doc, "Netzwerkplan", `${result.customer.name} · ${locLabel}`);
    const startY = doc.y + 4;
    const availW = doc.page.width - margin * 2;
    const availH = doc.page.height - margin - startY - 24;
    netplan.drawTopologyPdf(doc, result.layout, { x: margin, y: startY, width: availW, height: availH, colors });
    footer(doc);
    doc.end();
    const buffer = await bufferPromise;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", attachmentHeader(`${sanitizeFilename(result.customer.name)} - Netzwerkplan.pdf`));
    await logAudit(pool, {
      customerId: result.customer.id,
      customerName: result.customer.name,
      entityType: "customer",
      entityName: result.customer.name,
      action: "exported",
      detail: via(req, `Netzwerkplan als PDF (${size} quer)`),
      actor: currentUser(req),
    });
    res.send(buffer);
  });
}

module.exports = { register, loadTopologyData, buildLayoutForCustomer };
