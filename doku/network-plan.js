// Netzwerkplan (Paket R, Ausbau-Playbook 2026-09-24) — reine, testbare Funktionen: aus den
// vorhandenen Schrank-/Geräte-/Standort-Daten (racks, devices, ports, connections,
// general_devices, locations, network_overview, rmm_agents) einen Graphen bauen (buildTopology)
// und ihn geschichtet nach Hierarchie-Ebene platzieren (layoutTopology). Kein Pool, kein DOM, kein
// pdfkit-Import — die PDF-Zeichenfunktion unten (drawTopologyPdf) benutzt nur die Teilmenge der
// pdfkit-API, die jeder Aufrufer (echtes PDFDocument oder ein Test-Double) implementieren kann:
// rect/circle/moveTo/lineTo/stroke/fill/text/font/fontSize/fillColor/strokeColor/lineWidth. Damit
// bleibt diese Datei mit node --test ohne echten pdfkit-Aufruf prüfbar (network-plan.test.js).
//
// Warum keine zusätzliche Bibliothek (weder ein SVG-Layout-Paket im Client noch svg-to-pdfkit auf
// dem Server): die Topologie eines Kunden ist klein (in der Praxis gut unter 100 Geräte) und von
// Natur aus geschichtet (Internet → Firewall/Router → Switch → Endgerät) — ein einfacher,
// deterministischer Ebenen-Layout-Algorithmus reicht dafür völlig aus (die Aufgabenstellung sagt
// das selbst: "geschichtetes Layout nach Hierarchie-Ebene reicht"). Dieselbe Geometrie
// (layoutTopology) lässt sich direkt mit pdfkit-Zeichenbefehlen nachzeichnen (drawTopologyPdf),
// genau wie server.js' buildRackPdfBuffer seine Schrankansicht schon ohne Bibliothek zeichnet —
// eine SVG-Parse-Bibliothek nur für den PDF-Weg wäre eine neue Abhängigkeit für etwas, das die App
// an anderer Stelle längst von Hand macht.
"use strict";

// Dieselben Schwellen wie agentOnlineState in public/device-file-ui.js (Kommentar dort: "eigene
// Kopie statt Import, um keine stille Kopplung an dessen interne Variablen einzugehen" — hier aus
// demselben Grund noch einmal eigenständig, diesmal serverseitig).
const DEVICE_ONLINE_MINUTES = 10;
const DEVICE_STALE_MINUTES = 24 * 60;

const KNOWN_TYPE_LABELS = {
  switch: "Switch",
  patchpanel: "Patchfeld",
  firewall: "Firewall",
  router: "Router",
  server: "Server",
  ups: "USV",
  other: "Sonstiges",
};

// Ebene 0 = Internet (virtuell, s. u.), 1 = Firewall/Router, 2 = Switch/Patchfeld, 3 = alles
// andere (Server, Access Point, Drucker, Arbeitsplatz, USV, …). `devices.type` ist ein fester
// enum (server.js DEVICE_TYPES), general_devices.geraetetyp ist Freitext — dieselbe Funktion
// erkennt beides über einfache Stichworte statt eine zweite Liste zu pflegen.
function classifyDevice(rawType) {
  const t = String(rawType || "").trim().toLowerCase();
  if (/firewall/.test(t)) return { layer: 1, icon: "firewall" };
  if (/router/.test(t)) return { layer: 1, icon: "router" };
  if (/switch/.test(t)) return { layer: 2, icon: "switch" };
  if (/patch/.test(t)) return { layer: 2, icon: "patchpanel" };
  if (/(access.?point|^ap$|\bwlan\b|wifi|wi-fi)/.test(t)) return { layer: 3, icon: "ap" };
  if (/(drucker|printer|mfp|multifunktion)/.test(t)) return { layer: 3, icon: "printer" };
  if (/(nas|storage|speicher)/.test(t)) return { layer: 3, icon: "server" };
  if (/server/.test(t)) return { layer: 3, icon: "server" };
  if (/(usv|\bups\b)/.test(t)) return { layer: 3, icon: "ups" };
  return { layer: 3, icon: "other" };
}

function typeLabel(rawType) {
  const t = String(rawType || "").trim();
  if (!t) return "Gerät";
  return KNOWN_TYPE_LABELS[t.toLowerCase()] || t;
}

// Online-Einstufung eines RMM-Agenten — dieselben Schwellen wie rmm-routes.js' Übersichtszähler
// (10 Minuten online) und device-file-ui.js' agentOnlineState (24 Stunden "zuletzt gesehen" statt
// sofort "offline"). `now` ist injizierbar, damit die Tests nicht von der Uhrzeit abhängen.
function agentStatus(agent, now) {
  if (!agent) return { kind: "unknown", label: "Kein Agent" };
  const lastSeen = agent.service_mode ? agent.last_heartbeat_at || agent.last_seen_at : agent.last_seen_at;
  if (!lastSeen) return { kind: "unknown", label: "Noch nie gemeldet" };
  const minutes = (now.getTime() - new Date(lastSeen).getTime()) / 60000;
  if (minutes <= DEVICE_ONLINE_MINUTES) return { kind: "ok", label: "Online" };
  if (minutes <= DEVICE_STALE_MINUTES) return { kind: "stale", label: "Zuletzt gemeldet" };
  return { kind: "bad", label: "Offline" };
}

function portLabel(port) {
  if (!port) return "";
  const kind = port.kind === "sfp" ? " SFP" : "";
  const label = port.label ? ` (${port.label})` : "";
  return `Port ${port.port_number}${kind}${label}`;
}

function byRackThenName(a, b) {
  const ra = a.rackName || "";
  const rb = b.rackName || "";
  if (ra !== rb) return ra.localeCompare(rb, "de");
  return (a.name || "").localeCompare(b.name || "", "de");
}

// --- Graph ----------------------------------------------------------------------------------
//
// `data`: { locations, racks, devices, ports, connections, generalDevices, agents,
//           networkOverviews } — Zeilen genau wie aus den jeweiligen Tabellen gelesen (siehe
// network-plan-routes.js für die Abfragen). `opts.locationId` filtert auf einen Standort;
// `opts.now` (Date) ist für Tests injizierbar.
//
// Rückgabe: { locations, nodes, edges } — noch ohne Positionen (das übernimmt layoutTopology).
function buildTopology(data, opts) {
  const now = (opts && opts.now) || new Date();
  const locationFilter = opts && opts.locationId != null ? Number(opts.locationId) : null;

  const allLocations = Array.isArray(data.locations) ? data.locations : [];
  const locationById = new Map(allLocations.map((l) => [l.id, l]));
  const includedLocationIds = new Set(
    locationFilter != null ? allLocations.filter((l) => l.id === locationFilter).map((l) => l.id) : allLocations.map((l) => l.id)
  );

  const racks = (data.racks || []).filter((r) => includedLocationIds.has(r.location_id));
  const rackById = new Map(racks.map((r) => [r.id, r]));

  const rackDevices = (data.devices || []).filter((d) => rackById.has(d.rack_id));
  const rackDeviceById = new Map(rackDevices.map((d) => [d.id, d]));

  const ports = (data.ports || []).filter((p) => rackDeviceById.has(p.device_id));
  const portById = new Map(ports.map((p) => [p.id, p]));

  // Ein general_device gehört zu seinem eigenen location_id; verknüpfte general_devices ohne
  // eigenen Standort (Altbestand) zählen mit, solange ihr Schrankgerät einbezogen ist.
  const generalDevices = (data.generalDevices || []).filter((g) => {
    if (g.location_id != null) return includedLocationIds.has(g.location_id);
    const linkedRackId = parseInt(g.linked_device_id, 10);
    return Number.isInteger(linkedRackId) && rackDeviceById.has(linkedRackId);
  });

  // Verknüpfung Schrankgerät -> general_devices-Zeile: dieselbe Regel wie rack-routes.js'
  // getRackFullData ("ORDER BY g.id", die älteste gewinnt bei mehrdeutigem Altbestand). Sortiert
  // hier noch einmal explizit, statt sich auf die Reihenfolge der SQL-Abfrage zu verlassen.
  const linkedByRackId = new Map();
  for (const g of [...generalDevices].sort((a, b) => a.id - b.id)) {
    const rackId = parseInt(g.linked_device_id, 10);
    if (!Number.isInteger(rackId) || !rackDeviceById.has(rackId)) continue;
    if (!linkedByRackId.has(rackId)) linkedByRackId.set(rackId, g);
  }
  const linkedGeneralIds = new Set([...linkedByRackId.values()].map((g) => g.id));

  const agentsByGeneralId = new Map();
  for (const a of data.agents || []) {
    if (a.general_device_id != null && !agentsByGeneralId.has(a.general_device_id)) {
      agentsByGeneralId.set(a.general_device_id, a);
    }
  }

  const nodes = new Map();
  const rackDeviceNodeId = new Map();

  // Verknüpfte Paare (Schrankgerät ↔ Gerät) nur EIN Knoten — Schlüssel g<id> (dieselbe Regel wie
  // device-file-ui.js: eine r<id>-Adresse leitet auf g<id> um, "ein Gerät, eine Akte").
  for (const d of rackDevices) {
    const rack = rackById.get(d.rack_id);
    const linkedGeneral = linkedByRackId.get(d.id) || null;
    // Der Rack-Gerätetyp ist ein fester enum und damit zuverlässiger als general_devices'
    // Freitext — außer er ist nur "other" und das verknüpfte Gerät hat einen aussagekräftigeren
    // Freitext-Typ (z. B. ein als "other" angelegtes Schrankgerät, verknüpft mit "Access Point").
    const rawType = d.type === "other" && linkedGeneral && linkedGeneral.geraetetyp ? linkedGeneral.geraetetyp : d.type;
    const cls = classifyDevice(rawType);
    const id = linkedGeneral ? `g${linkedGeneral.id}` : `r${d.id}`;
    const loc = rack ? locationById.get(rack.location_id) : null;
    nodes.set(id, {
      id,
      key: id,
      kind: "device",
      name: (linkedGeneral && linkedGeneral.name) || d.name,
      typeLabel: typeLabel(d.type),
      icon: cls.icon,
      layer: cls.layer,
      ip: (linkedGeneral && linkedGeneral.ip_adresse) || "",
      locationId: loc ? loc.id : null,
      locationName: loc ? loc.name : "",
      rackId: rack ? rack.id : null,
      rackName: rack ? rack.name : "",
      status: agentStatus(linkedGeneral ? agentsByGeneralId.get(linkedGeneral.id) : null, now),
      unwired: false, // unten anhand der tatsächlichen Kanten bestimmt
    });
    rackDeviceNodeId.set(d.id, id);
  }

  // Unverknüpfte general_devices: eigener Knoten. Verkabelt ist er nur, wenn ein Kabel direkt zu ihm geht
  // (connections.end_device_id, „Gerät außerhalb des Schranks“); das zeigt sich unten an den Kanten.
  for (const g of generalDevices) {
    if (linkedGeneralIds.has(g.id)) continue;
    const cls = classifyDevice(g.geraetetyp);
    const id = `g${g.id}`;
    const loc = g.location_id != null ? locationById.get(g.location_id) : null;
    nodes.set(id, {
      id,
      key: id,
      kind: "device",
      name: g.name || `Gerät ${g.id}`,
      typeLabel: typeLabel(g.geraetetyp),
      icon: cls.icon,
      layer: cls.layer,
      ip: g.ip_adresse || "",
      locationId: loc ? loc.id : null,
      locationName: loc ? loc.name : "",
      rackId: null,
      rackName: "",
      status: agentStatus(agentsByGeneralId.get(g.id), now),
      unwired: true,
    });
  }

  // Kanten aus connections: jede Zeile eine eigene Kante (robust gegen Mehrfachverbindungen
  // zwischen denselben zwei Geräten — beide bleiben sichtbar, s. layoutTopology für den seitlichen
  // Versatz). Robust gegen Zyklen/Ringe: die Ebene eines Knotens kommt allein aus seinem
  // Gerätetyp (classifyDevice), nicht aus einer Graph-Traversierung — es gibt also gar keinen
  // rekursiven Abstieg, der in einem Ring hängen bleiben könnte.
  const edges = [];
  const connectedNodeIds = new Set();
  // Knoten für ein Gerät außerhalb des Schranks: das Inventargerät, sonst einer mit dem eingetippten Namen am Standort des Schranks.
  const outsideNode = (c, from) => {
    if (c.end_device_id != null && (data.generalDevices || []).some((g) => g.id === c.end_device_id)) return nodes.has(`g${c.end_device_id}`) ? `g${c.end_device_id}` : null;
    const id = `k${c.id}`;
    const cls = classifyDevice("");
    nodes.set(id, {
      id, key: null, kind: "device", name: c.end_name, typeLabel: c.end_room || "nicht im Schrank", icon: cls.icon, layer: cls.layer, ip: "",
      locationId: from ? from.locationId : null, locationName: from ? from.locationName : "", rackId: null, rackName: "", status: agentStatus(null, now), unwired: false,
    });
    return id;
  };
  for (const c of data.connections || []) {
    const outside = c.port_b_id === null; // Kabel direkt zu einem Gerät, das in keinem Schrank hängt
    const portA = portById.get(c.port_a_id);
    const portB = portById.get(c.port_b_id);
    if (!portA || (!portB && !outside)) continue; // eine Seite liegt außerhalb der einbezogenen Standorte
    // Stromkabel (Stromanschlüsse, Schrank-Stufe 1) sind kein Netz — sie gehören in die Schrankansicht.
    if (portA.kind === "power" || (portB && portB.kind === "power")) continue;
    const nodeAId = rackDeviceNodeId.get(portA.device_id);
    const nodeBId = outside ? outsideNode(c, nodes.get(nodeAId)) : rackDeviceNodeId.get(portB.device_id);
    if (!nodeAId || !nodeBId || nodeAId === nodeBId) continue;
    const vlanInfo = c.trunk
      ? `Trunk${c.vlan ? " · nativ " + c.vlan : ""}${c.tagged_vlans ? " · getaggt " + c.tagged_vlans : ""}`
      : c.vlan
      ? `VLAN ${c.vlan}`
      : "";
    edges.push({
      id: `c${c.id}`,
      from: nodeAId,
      to: nodeBId,
      kind: "cable",
      portALabel: portLabel(portA),
      portBLabel: portB ? portLabel(portB) : "",
      vlanInfo,
      speed: c.speed || "",
      cableType: c.cable_type || "",
      note: c.note || "",
    });
    connectedNodeIds.add(nodeAId);
    connectedNodeIds.add(nodeBId);
  }

  for (const node of nodes.values()) {
    if (node.kind === "device") node.unwired = !connectedNodeIds.has(node.id);
  }

  // Internet-Knoten je einbezogenem Standort mit mindestens einem verkabelten Gerät ODER einer
  // eigenen Netzwerk-Übersicht — für einen Standort ganz ohne Angaben wäre er nur Lärm. Virtuelle
  // Kante zu jedem verkabelten Firewall/Router-Gerät dieses Standorts (Internet → Firewall ist
  // niemals eine echte Port-Verbindung in den Daten, sondern folgt allein aus dem Gerätetyp).
  const overviewByLocation = new Map((data.networkOverviews || []).map((o) => [o.location_id, o]));
  const deviceNodeList = [...nodes.values()].filter((n) => n.kind === "device");
  for (const loc of allLocations) {
    if (!includedLocationIds.has(loc.id)) continue;
    const overview = overviewByLocation.get(loc.id);
    const wiredHere = deviceNodeList.filter((n) => n.locationId === loc.id && !n.unwired);
    if (!overview && wiredHere.length === 0) continue;
    const id = `internet-${loc.id}`;
    const sub = [overview && overview.ip_adressbereich, overview && overview.oeffentliche_ip].filter(Boolean).join(" · ");
    nodes.set(id, {
      id,
      key: null,
      kind: "internet",
      name: "Internet",
      typeLabel: "Internet",
      icon: "internet",
      layer: 0,
      ip: sub,
      locationId: loc.id,
      locationName: loc.name,
      rackId: null,
      rackName: "",
      status: null,
      unwired: false,
    });
    for (const n of wiredHere) {
      if (n.layer !== 1) continue;
      edges.push({
        id: `virt-${id}-${n.id}`,
        from: id,
        to: n.id,
        kind: "virtual",
        portALabel: "",
        portBLabel: "",
        vlanInfo: overview && overview.gateway ? `Gateway ${overview.gateway}` : "",
        speed: "",
        cableType: "",
        note: "",
      });
    }
  }

  return {
    locations: allLocations.filter((l) => includedLocationIds.has(l.id)).map((l) => ({ id: l.id, name: l.name })),
    nodes: [...nodes.values()],
    edges,
  };
}

// --- Layout -----------------------------------------------------------------------------------
//
// Geschichtetes Layout: Ebene 3 (Endgeräte) zuerst, nach Schrank gruppiert und der Reihe nach
// aufgereiht; jede weitere Ebene (2, 1, 0) rückt danach an den x-Schwerpunkt ihrer schon
// platzierten Nachbarn — ein einfacher Schwerpunkt-Durchlauf ohne Kreuzungsminimierung (siehe
// Dateikopf: "reicht" für eine Kundentopologie dieser Größe). Geräte ohne Verbindung stehen je
// Standort in einer eigenen, umrandeten Gruppe unterhalb der übrigen Ebenen.
const DEFAULT_LAYOUT_OPTS = {
  nodeWidth: 176,
  nodeHeight: 68,
  gapX: 36,
  layerGapY: 84,
  groupGapY: 64,
  padding: 32,
  unwiredGapY: 56,
  unwiredPerRow: 6,
};

function pairKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function edgeGeometry(nodeA, nodeB, dupIndex) {
  const ax = nodeA.x + nodeA.width / 2;
  const ay = nodeA.y + nodeA.height / 2;
  const bx = nodeB.x + nodeB.width / 2;
  const by = nodeB.y + nodeB.height / 2;
  let x1, y1, x2, y2;
  if (nodeA.y !== nodeB.y) {
    x1 = ax;
    y1 = nodeA.y < nodeB.y ? nodeA.y + nodeA.height : nodeA.y;
    x2 = bx;
    y2 = nodeB.y < nodeA.y ? nodeB.y + nodeB.height : nodeB.y;
  } else {
    x1 = nodeA.x < nodeB.x ? nodeA.x + nodeA.width : nodeA.x;
    y1 = ay;
    x2 = nodeB.x < nodeA.x ? nodeB.x + nodeB.width : nodeB.x;
    y2 = by;
  }
  // Mehrfachverbindungen zwischen denselben zwei Knoten: seitlicher Versatz je weiterer Kante,
  // damit sie sich nicht deckungsgleich überlagern (robust gegen Mehrfachverbindungen).
  const offset = dupIndex * 9 * (dupIndex % 2 === 0 ? 1 : -1);
  const midX = (x1 + x2) / 2 + (nodeA.y !== nodeB.y ? offset : 0);
  const midY = (y1 + y2) / 2 + (nodeA.y === nodeB.y ? offset : 0);
  return { x1, y1, x2, y2, midX, midY };
}

function layoutTopology(topology, opts) {
  const o = Object.assign({}, DEFAULT_LAYOUT_OPTS, opts || {});
  const positions = new Map();
  const edgesByNode = new Map();
  for (const e of topology.edges) {
    if (!edgesByNode.has(e.from)) edgesByNode.set(e.from, []);
    if (!edgesByNode.has(e.to)) edgesByNode.set(e.to, []);
    edgesByNode.get(e.from).push(e);
    edgesByNode.get(e.to).push(e);
  }

  function placeLayer(layerNodes, yPos) {
    if (layerNodes.length === 0) return;
    const withX = layerNodes.map((n) => {
      const neigh = (edgesByNode.get(n.id) || [])
        .map((e) => positions.get(e.from === n.id ? e.to : e.from))
        .filter(Boolean);
      const bx = neigh.length ? neigh.reduce((s, p) => s + p.x, 0) / neigh.length : null;
      return { n, bx };
    });
    withX.sort((a, b) => (a.bx == null ? Infinity : a.bx) - (b.bx == null ? Infinity : b.bx));
    withX.forEach((entry, i) => {
      positions.set(entry.n.id, { x: o.padding + i * (o.nodeWidth + o.gapX), y: yPos });
    });
  }

  const locationOrder = topology.locations.map((l) => ({ id: l.id, name: l.name }));
  const unassigned = topology.nodes.filter((n) => n.kind === "device" && n.locationId == null);
  if (unassigned.length > 0) locationOrder.push({ id: null, name: "Ohne Standort" });

  const groups = [];
  let y = o.padding;

  for (const loc of locationOrder) {
    const nodesHere = topology.nodes.filter((n) => n.locationId === loc.id);
    if (nodesHere.length === 0) continue;

    const wiredByLayer = { 0: [], 1: [], 2: [], 3: [] };
    const unwiredHere = [];
    for (const n of nodesHere) {
      if (n.kind === "device" && n.unwired) unwiredHere.push(n);
      else wiredByLayer[n.layer].push(n);
    }

    const blockTop = y;
    const layer3 = [...wiredByLayer[3]].sort(byRackThenName);
    placeLayer(layer3, y + 3 * (o.nodeHeight + o.layerGapY));
    placeLayer(wiredByLayer[2], y + 2 * (o.nodeHeight + o.layerGapY));
    placeLayer(wiredByLayer[1], y + 1 * (o.nodeHeight + o.layerGapY));
    placeLayer(wiredByLayer[0], y);

    const usedLayers = [0, 1, 2, 3].filter((l) => wiredByLayer[l].length > 0);
    const maxLayer = usedLayers.length ? Math.max(...usedLayers) : -1;
    let cursorY = maxLayer < 0 ? y : y + maxLayer * (o.nodeHeight + o.layerGapY) + o.nodeHeight;

    let unwiredBox = null;
    if (unwiredHere.length > 0) {
      const rowY = cursorY + (maxLayer >= 0 ? o.unwiredGapY : 0);
      const sorted = [...unwiredHere].sort(byRackThenName);
      // In Zeilen umbrechen statt einer endlosen Reihe: höchstens so breit wie die breiteste
      // verkabelte Ebene, mindestens aber o.unwiredPerRow Kästchen je Zeile.
      const widestLayer = Math.max(0, ...[0, 1, 2, 3].map((l) => wiredByLayer[l].length));
      const perRow = Math.max(o.unwiredPerRow, widestLayer);
      sorted.forEach((n, i) =>
        positions.set(n.id, {
          x: o.padding + (i % perRow) * (o.nodeWidth + o.gapX),
          y: rowY + Math.floor(i / perRow) * (o.nodeHeight + o.gapX),
        })
      );
      const cols = Math.min(perRow, sorted.length);
      const rows = Math.ceil(sorted.length / perRow);
      const blockHeight = rows * o.nodeHeight + (rows - 1) * o.gapX;
      unwiredBox = {
        x: o.padding - 12,
        y: rowY - 26,
        width: cols * o.nodeWidth + (cols - 1) * o.gapX + 24,
        height: blockHeight + 38,
        label: "Nicht verkabelt dokumentiert",
      };
      cursorY = rowY + blockHeight;
    }

    const blockNodes = nodesHere.filter((n) => positions.has(n.id));
    const maxX = blockNodes.length
      ? Math.max(...blockNodes.map((n) => positions.get(n.id).x)) + o.nodeWidth
      : o.padding + o.nodeWidth;
    groups.push({
      id: loc.id,
      name: loc.name,
      x: o.padding - 16,
      y: blockTop - 26,
      width: maxX - o.padding + 32,
      height: cursorY - blockTop + 26,
      unwiredBox,
    });
    y = cursorY + o.groupGapY;
  }

  const width = groups.length ? Math.max(...groups.map((g) => g.x + g.width)) + o.padding : o.padding * 2;
  const height = groups.length ? y - o.groupGapY + o.padding : o.padding * 2;

  const layoutNodes = topology.nodes
    .filter((n) => positions.has(n.id))
    .map((n) => Object.assign({}, n, positions.get(n.id), { width: o.nodeWidth, height: o.nodeHeight }));
  const layoutNodesById = new Map(layoutNodes.map((n) => [n.id, n]));

  const dupSeen = new Map();
  const layoutEdges = [];
  for (const e of topology.edges) {
    const a = layoutNodesById.get(e.from);
    const b = layoutNodesById.get(e.to);
    if (!a || !b) continue;
    const key = pairKey(e.from, e.to);
    const dupIndex = dupSeen.get(key) || 0;
    dupSeen.set(key, dupIndex + 1);
    layoutEdges.push(Object.assign({}, e, edgeGeometry(a, b, dupIndex)));
  }

  return { nodes: layoutNodes, edges: layoutEdges, groups, width, height };
}

// --- Symbole (24×24-Raster, nur rect/circle/line — von SVG-String-Export und PDF-Zeichnung
// identisch interpretiert; der Browser-Client (network-plan-ui.js) hält aus denselben Gründen wie
// device-file-ui.js' agentOnlineState eine eigene, kleine Kopie dieser Daten, statt diese
// Server-Datei per <script> einzubinden). ----------------------------------------------------
const ICON_SHAPES = {
  internet: [
    { op: "circle", cx: 12, cy: 12, r: 8 },
    { op: "line", x1: 4, y1: 12, x2: 20, y2: 12 },
    { op: "line", x1: 12, y1: 4, x2: 12, y2: 20 },
  ],
  firewall: [
    { op: "rect", x: 5, y: 4, w: 14, h: 16 },
    { op: "line", x1: 5, y1: 9, x2: 19, y2: 9 },
    { op: "line", x1: 5, y1: 14, x2: 19, y2: 14 },
    { op: "line", x1: 10, y1: 4, x2: 10, y2: 9 },
    { op: "line", x1: 15, y1: 9, x2: 15, y2: 14 },
    { op: "line", x1: 10, y1: 14, x2: 10, y2: 20 },
  ],
  router: [
    { op: "rect", x: 4, y: 10, w: 16, h: 8 },
    { op: "line", x1: 8, y1: 10, x2: 8, y2: 4 },
    { op: "line", x1: 16, y1: 10, x2: 16, y2: 4 },
    { op: "circle", cx: 9, cy: 16, r: 1 },
  ],
  switch: [
    { op: "rect", x: 4, y: 8, w: 16, h: 8 },
    { op: "circle", cx: 8, cy: 12, r: 1 },
    { op: "circle", cx: 12, cy: 12, r: 1 },
    { op: "circle", cx: 16, cy: 12, r: 1 },
  ],
  patchpanel: [
    { op: "rect", x: 4, y: 9, w: 16, h: 6 },
    { op: "line", x1: 7, y1: 9, x2: 7, y2: 15 },
    { op: "line", x1: 10, y1: 9, x2: 10, y2: 15 },
    { op: "line", x1: 13, y1: 9, x2: 13, y2: 15 },
    { op: "line", x1: 16, y1: 9, x2: 16, y2: 15 },
  ],
  server: [
    { op: "rect", x: 5, y: 4, w: 14, h: 6 },
    { op: "rect", x: 5, y: 14, w: 14, h: 6 },
    { op: "circle", cx: 16, cy: 7, r: 0.8 },
    { op: "circle", cx: 16, cy: 17, r: 0.8 },
  ],
  ap: [
    { op: "rect", x: 5, y: 15, w: 3, h: 5 },
    { op: "rect", x: 10.5, y: 11, w: 3, h: 9 },
    { op: "rect", x: 16, y: 6, w: 3, h: 14 },
  ],
  printer: [
    { op: "rect", x: 6, y: 9, w: 12, h: 7 },
    { op: "rect", x: 8, y: 4, w: 8, h: 5 },
    { op: "rect", x: 8, y: 16, w: 8, h: 5 },
  ],
  ups: [
    { op: "rect", x: 6, y: 4, w: 12, h: 16 },
    { op: "line", x1: 13, y1: 8, x2: 10, y2: 13 },
    { op: "line", x1: 10, y1: 13, x2: 14, y2: 13 },
    { op: "line", x1: 14, y1: 13, x2: 11, y2: 19 },
  ],
  other: [{ op: "rect", x: 5, y: 5, w: 14, h: 14 }],
};

// --- Farben für Export (SVG-Datei/PDF): fest statt CSS-Variablen — eine heruntergeladene Datei
// hat kein Stylesheet der Seite. Werte 1:1 aus shared/tokens.css' Hell-Thema (kein zweiter Satz
// für Dunkel: eine gedruckte/verschickte Dokumentation bleibt hell, wie jeder andere doku-Export).
const EXPORT_COLORS = {
  bg: "#f3f5f7",
  card: "#fcfdfd",
  border: "#dce2e8",
  text: "#171b20",
  muted: "#586573",
  accent: "#1f4e79",
  ok: "#3f7d4e",
  danger: "#b42332",
  unwiredBorder: "#b45309",
};

function statusColor(status, colors) {
  if (!status) return colors.muted;
  if (status.kind === "ok") return colors.ok;
  if (status.kind === "bad") return colors.danger;
  return colors.muted;
}
function statusSign(status) {
  if (!status) return "";
  if (status.kind === "ok") return "✓";
  if (status.kind === "bad") return "✕";
  return "–";
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Standalone-SVG-Dokument (Export "Als SVG"): dieselbe layoutTopology()-Geometrie, feste Farben
// (EXPORT_COLORS), Symbole aus ICON_SHAPES. Kein CSS von außen nötig — alles inline, damit die
// heruntergeladene Datei für sich allein steht.
function renderSvgDocument(layout, opts) {
  const colors = Object.assign({}, EXPORT_COLORS, (opts && opts.colors) || {});
  const pad = 12;
  const w = Math.max(1, layout.width) + pad * 2;
  const h = Math.max(1, layout.height) + pad * 2;
  const parts = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="'DejaVu Sans','Segoe UI',sans-serif">`
  );
  parts.push(`<rect x="0" y="0" width="${w}" height="${h}" fill="${colors.bg}"/>`);
  parts.push(`<g transform="translate(${pad},${pad})">`);

  for (const g of layout.groups) {
    parts.push(
      `<rect x="${g.x}" y="${g.y}" width="${g.width}" height="${g.height}" rx="10" fill="none" stroke="${colors.border}" stroke-width="1"/>`
    );
    if (layout.groups.length > 1 && g.name) {
      parts.push(
        `<text x="${g.x + 10}" y="${g.y + 16}" font-size="12" font-weight="700" fill="${colors.accent}">${esc(
          "Standort: " + g.name
        )}</text>`
      );
    }
    if (g.unwiredBox) {
      parts.push(
        `<rect x="${g.unwiredBox.x}" y="${g.unwiredBox.y}" width="${g.unwiredBox.width}" height="${g.unwiredBox.height}" rx="8" fill="none" stroke="${colors.unwiredBorder}" stroke-dasharray="4 3" stroke-width="1"/>`
      );
      parts.push(
        `<text x="${g.unwiredBox.x + 8}" y="${g.unwiredBox.y + 13}" font-size="9.5" fill="${colors.unwiredBorder}">${esc(
          g.unwiredBox.label
        )}</text>`
      );
    }
  }

  for (const e of layout.edges) {
    const stroke = e.kind === "virtual" ? colors.muted : colors.text;
    const dash = e.kind === "virtual" ? ' stroke-dasharray="3 3"' : "";
    parts.push(`<line x1="${e.x1}" y1="${e.y1}" x2="${e.x2}" y2="${e.y2}" stroke="${stroke}" stroke-width="1.25"${dash}/>`);
  }

  for (const n of layout.nodes) {
    const cx = n.x, cy = n.y;
    const border = n.kind === "internet" ? colors.accent : colors.border;
    parts.push(
      `<rect x="${cx}" y="${cy}" width="${n.width}" height="${n.height}" rx="9" fill="${colors.card}" stroke="${border}" stroke-width="1.25"/>`
    );
    const iconBox = 16;
    const iconX = cx + 8;
    const iconY = cy + (n.height - iconBox) / 2;
    parts.push(iconSvgMarkup(n.icon, iconX, iconY, iconBox, colors.accent));
    const textX = iconX + iconBox + 8;
    const textW = n.width - (textX - cx) - 8;
    parts.push(
      `<text x="${textX}" y="${cy + 17}" font-size="10.5" font-weight="700" fill="${colors.text}">${esc(
        truncate(n.name, textW, 6.3)
      )}</text>`
    );
    if (n.ip) {
      parts.push(
        `<text x="${textX}" y="${cy + 31}" font-size="9" font-family="monospace" fill="${colors.muted}">${esc(
          truncate(n.ip, textW, 5.6)
        )}</text>`
      );
    }
    if (n.kind === "device") {
      // Bei Internet (bisher der einzige Nicht-Gerät-Knoten) wäre eine dritte Zeile nur eine
      // Wiederholung von "Internet" — Name + Symbol sagen das schon, deshalb keine dritte Zeile.
      const sign = statusSign(n.status);
      const sColor = statusColor(n.status, colors);
      const label = `${sign} ${(n.status && n.status.label) || ""}`.trim();
      parts.push(
        `<text x="${textX}" y="${cy + 45}" font-size="9" fill="${sColor}">${esc(truncate(label, textW, 5.6))}</text>`
      );
    }
  }

  parts.push("</g></svg>");
  return parts.join("");
}

function truncate(s, widthPx, avgCharPx) {
  const str = String(s || "");
  const max = Math.max(3, Math.floor(widthPx / avgCharPx));
  return str.length > max ? str.slice(0, max - 1) + "…" : str;
}

function iconSvgMarkup(kind, x, y, size, color) {
  const scale = size / 24;
  const ops = ICON_SHAPES[kind] || ICON_SHAPES.other;
  const els = ops.map((op) => {
    if (op.op === "rect") {
      return `<rect x="${x + op.x * scale}" y="${y + op.y * scale}" width="${op.w * scale}" height="${op.h * scale}"/>`;
    }
    if (op.op === "circle") {
      return `<circle cx="${x + op.cx * scale}" cy="${y + op.cy * scale}" r="${Math.max(0.6, op.r * scale)}"/>`;
    }
    return `<line x1="${x + op.x1 * scale}" y1="${y + op.y1 * scale}" x2="${x + op.x2 * scale}" y2="${y + op.y2 * scale}"/>`;
  });
  return `<g fill="none" stroke="${color}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${els.join("")}</g>`;
}

// --- PDF --------------------------------------------------------------------------------------
//
// Zeichnet dieselbe layoutTopology()-Geometrie mit pdfkit-Primitiven statt SVG — siehe Dateikopf.
// `doc` ist ein bereits mit pdfNewDoc("landscape", size) erzeugtes PDFDocument (server.js), auf
// dessen aktueller Seite ab `startY` gezeichnet wird; über mehrere Seiten wird bewusst NICHT
// umgebrochen (ein Netzwerkplan als Bild ist nur als Ganzes sinnvoll — ist er zu groß für eine
// Seite, bleibt er auf ihr proportional verkleinert, statt an einer beliebigen Stelle
// zerschnitten zu werden).
function drawTopologyPdf(doc, layout, opts) {
  const colors = Object.assign({}, EXPORT_COLORS, (opts && opts.colors) || {});
  const x0 = opts.x;
  const y0 = opts.y;
  const availW = opts.width;
  const availH = opts.height;
  const contentW = Math.max(1, layout.width);
  const contentH = Math.max(1, layout.height);
  const scale = Math.min(1, availW / contentW, availH / contentH);
  const ox = x0 + (availW - contentW * scale) / 2;
  const oy = y0;
  const tx = (px) => ox + px * scale;
  const ty = (py) => oy + py * scale;

  for (const g of layout.groups) {
    doc.roundedRect(tx(g.x), ty(g.y), g.width * scale, g.height * scale, 8 * scale).lineWidth(1).strokeColor(colors.border).stroke();
    if (layout.groups.length > 1 && g.name) {
      doc.font("Body-Bold").fontSize(Math.max(7, 10 * scale)).fillColor(colors.accent).text(`Standort: ${g.name}`, tx(g.x) + 8, ty(g.y) + 4, { lineBreak: false });
    }
    if (g.unwiredBox) {
      doc.roundedRect(tx(g.unwiredBox.x), ty(g.unwiredBox.y), g.unwiredBox.width * scale, g.unwiredBox.height * scale, 6 * scale)
        .lineWidth(1).dash(3, { space: 2 }).strokeColor(colors.unwiredBorder).stroke().undash();
      doc.font("Body").fontSize(Math.max(6, 8 * scale)).fillColor(colors.unwiredBorder)
        .text(g.unwiredBox.label, tx(g.unwiredBox.x) + 6, ty(g.unwiredBox.y) + 3, { lineBreak: false });
    }
  }

  for (const e of layout.edges) {
    doc.moveTo(tx(e.x1), ty(e.y1)).lineTo(tx(e.x2), ty(e.y2));
    if (e.kind === "virtual") doc.dash(2, { space: 2 }).strokeColor(colors.muted).lineWidth(1).stroke().undash();
    else doc.strokeColor(colors.text).lineWidth(1).stroke();
  }

  for (const n of layout.nodes) {
    const nx = tx(n.x), ny = ty(n.y), nw = n.width * scale, nh = n.height * scale;
    doc.roundedRect(nx, ny, nw, nh, 6 * scale).fillAndStroke(colors.card, n.kind === "internet" ? colors.accent : colors.border);
    const iconSize = 14 * scale;
    const iconX = nx + 6 * scale;
    const iconY = ny + (nh - iconSize) / 2;
    drawIconPdf(doc, n.icon, iconX, iconY, iconSize, colors.accent);
    const textX = iconX + iconSize + 6 * scale;
    const textW = Math.max(10, nx + nw - textX - 5 * scale);
    // pdfkit bricht bei sehr langem Text auch mit lineBreak:false + ellipsis manchmal in eine
    // zweite Zeile um, statt abzuschneiden (beobachtet an einem langen Namen/einer langen
    // IP-Zusammenfassung, die dann die Zeile darunter überlagerte) — deshalb selbst mit
    // doc.widthOfString() auf die verfügbare Breite kürzen, bevor gezeichnet wird.
    doc.font("Body-Bold").fontSize(Math.max(5.5, 8.5 * scale)).fillColor(colors.text)
      .text(fitPdfText(doc, n.name, textW), textX, ny + 5 * scale, { width: textW, lineBreak: false });
    if (n.ip) {
      doc.font("Body").fontSize(Math.max(5, 7 * scale)).fillColor(colors.muted)
        .text(fitPdfText(doc, n.ip, textW), textX, ny + 5 * scale + 11 * scale, { width: textW, lineBreak: false });
    }
    // Bei Internet (bisher der einzige Nicht-Gerät-Knoten) wäre eine dritte Zeile nur eine
    // Wiederholung von "Internet" — Name + Symbol sagen das schon, deshalb keine dritte Zeile.
    if (n.kind === "device") {
      const label = `${statusSign(n.status)} ${(n.status && n.status.label) || ""}`.trim();
      doc.font("Body").fontSize(Math.max(5, 7 * scale)).fillColor(statusColor(n.status, colors))
        .text(fitPdfText(doc, label, textW), textX, ny + 5 * scale + 21 * scale, { width: textW, lineBreak: false });
    }
  }
}

// Kürzt `text` mit "…", bis es bei Schrift/Größe des aktuell auf `doc` gesetzten Zustands in
// `maxWidth` passt (pdfkit-Textbreite ist schriftabhängig, ein fester Zeichen-Schätzwert wie
// truncate() oben würde hier zu ungenau). doc.font()/fontSize() MÜSSEN vor dem Aufruf gesetzt
// sein — genau wie hier, direkt vor jedem .text()-Aufruf.
function fitPdfText(doc, text, maxWidth) {
  const s = String(text == null ? "" : text);
  if (!s || doc.widthOfString(s) <= maxWidth) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (doc.widthOfString(s.slice(0, mid) + "…") <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? s.slice(0, lo) + "…" : "…";
}

function drawIconPdf(doc, kind, x, y, size, color) {
  const scale = size / 24;
  const ops = ICON_SHAPES[kind] || ICON_SHAPES.other;
  doc.strokeColor(color).lineWidth(Math.max(0.5, 1.1 * scale));
  for (const op of ops) {
    if (op.op === "rect") {
      doc.rect(x + op.x * scale, y + op.y * scale, op.w * scale, op.h * scale).stroke();
    } else if (op.op === "circle") {
      doc.circle(x + op.cx * scale, y + op.cy * scale, Math.max(0.4, op.r * scale)).stroke();
    } else {
      doc.moveTo(x + op.x1 * scale, y + op.y1 * scale).lineTo(x + op.x2 * scale, y + op.y2 * scale).stroke();
    }
  }
}

module.exports = {
  classifyDevice,
  typeLabel,
  agentStatus,
  portLabel,
  buildTopology,
  layoutTopology,
  renderSvgDocument,
  drawTopologyPdf,
  ICON_SHAPES,
  EXPORT_COLORS,
  DEFAULT_LAYOUT_OPTS,
};
