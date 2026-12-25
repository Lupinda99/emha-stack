"use strict";
// Reine Funktionen ohne Pool/DOM/pdfkit — siehe network-plan.js Dateikopf. drawTopologyPdf wird
// gegen ein Test-Double geprüft (dieselbe Teilmenge der pdfkit-API wie im echten PDFDocument),
// kein echter pdfkit-Aufruf nötig.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const netplan = require("./network-plan");
const { classifyDevice, typeLabel, agentStatus, buildTopology, layoutTopology, renderSvgDocument, drawTopologyPdf } = netplan;

// --- classifyDevice / typeLabel ---------------------------------------------------------------

test("classifyDevice: fester enum (devices.type)", () => {
  assert.equal(classifyDevice("firewall").layer, 1);
  assert.equal(classifyDevice("router").layer, 1);
  assert.equal(classifyDevice("switch").layer, 2);
  assert.equal(classifyDevice("patchpanel").layer, 2);
  assert.equal(classifyDevice("server").layer, 3);
  assert.equal(classifyDevice("ups").layer, 3);
  assert.equal(classifyDevice("other").layer, 3);
});

test("classifyDevice: general_devices-Freitext über Stichworte", () => {
  assert.equal(classifyDevice("Sophos Firewall XG").icon, "firewall");
  assert.equal(classifyDevice("Access Point Ubiquiti").icon, "ap");
  assert.equal(classifyDevice("HP LaserJet Drucker").icon, "printer");
  assert.equal(classifyDevice("Dell PowerEdge Server").icon, "server");
  assert.equal(classifyDevice("USV APC").icon, "ups");
  assert.equal(classifyDevice("").icon, "other");
  assert.equal(classifyDevice(null).layer, 3);
});

test("typeLabel: bekannte enum-Werte bekommen die deutsche Bezeichnung, Freitext bleibt", () => {
  assert.equal(typeLabel("switch"), "Switch");
  assert.equal(typeLabel("Access Point"), "Access Point");
  assert.equal(typeLabel(""), "Gerät");
});

// --- agentStatus ---------------------------------------------------------------------------

test("agentStatus: kein Agent / nie gemeldet / online / veraltet / offline", () => {
  const now = new Date("2026-09-24T12:00:00Z");
  assert.equal(agentStatus(null, now).kind, "unknown");
  assert.equal(agentStatus({ last_seen_at: null }, now).kind, "unknown");
  assert.equal(agentStatus({ last_seen_at: "2026-09-24T11:55:00Z" }, now).kind, "ok");
  assert.equal(agentStatus({ last_seen_at: "2026-09-23T12:00:00Z" }, now).kind, "stale");
  assert.equal(agentStatus({ last_seen_at: "2026-09-20T12:00:00Z" }, now).kind, "bad");
});

test("agentStatus: service_mode benutzt last_heartbeat_at statt last_seen_at", () => {
  const now = new Date("2026-09-24T12:00:00Z");
  const s = agentStatus({ service_mode: true, last_seen_at: "2026-09-01T00:00:00Z", last_heartbeat_at: "2026-09-24T11:59:00Z" }, now);
  assert.equal(s.kind, "ok");
});

// --- buildTopology fixtures -----------------------------------------------------------------

function baseFixture() {
  return {
    locations: [{ id: 1, name: "Hauptstandort" }],
    racks: [{ id: 10, name: "Schrank A", location_id: 1 }],
    devices: [
      { id: 100, rack_id: 10, name: "FW-01", type: "firewall" },
      { id: 101, rack_id: 10, name: "SW-01", type: "switch" },
      { id: 102, rack_id: 10, name: "SRV-01", type: "server" },
      { id: 103, rack_id: 10, name: "SW-Verwaist", type: "switch" }, // ohne Verbindung
    ],
    ports: [
      { id: 1000, device_id: 100, port_number: 1, kind: "rj45", label: "" },
      { id: 1001, device_id: 101, port_number: 1, kind: "rj45", label: "Uplink" },
      { id: 1002, device_id: 101, port_number: 2, kind: "rj45", label: "" },
      { id: 1003, device_id: 102, port_number: 1, kind: "rj45", label: "" },
    ],
    connections: [
      { id: 5000, port_a_id: 1000, port_b_id: 1001, vlan: null, cable_type: "Cat6", speed: "1G", note: "", trunk: false, tagged_vlans: "" },
      { id: 5001, port_a_id: 1002, port_b_id: 1003, vlan: 10, cable_type: "Cat6", speed: "1G", note: "", trunk: false, tagged_vlans: "" },
    ],
    generalDevices: [
      { id: 900, name: "SRV-01 (Inventar)", geraetetyp: "Server", ip_adresse: "10.0.0.5", location_id: 1, linked_device_id: "102" },
      { id: 901, name: "Drucker EG", geraetetyp: "Drucker", ip_adresse: "10.0.0.20", location_id: 1, linked_device_id: "" },
    ],
    agents: [{ general_device_id: 900, last_seen_at: "2026-09-24T11:59:00Z", service_mode: false, status: "active" }],
    networkOverviews: [{ location_id: 1, gateway: "10.0.0.1", oeffentliche_ip: "203.0.113.5", ip_adressbereich: "10.0.0.0/24" }],
  };
}

test("buildTopology: verknüpftes Paar wird EIN Knoten mit Schlüssel g<id>", () => {
  const topo = buildTopology(baseFixture(), { now: new Date("2026-09-24T12:00:00Z") });
  const merged = topo.nodes.filter((n) => n.id === "g900" || n.id === "r102");
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "g900");
  assert.equal(merged[0].name, "SRV-01 (Inventar)");
  assert.equal(merged[0].ip, "10.0.0.5");
  assert.equal(merged[0].status.kind, "ok");
});

test("buildTopology: Geräte ohne Verbindung sind unwired, verbundene nicht", () => {
  const topo = buildTopology(baseFixture(), { now: new Date("2026-09-24T12:00:00Z") });
  const byId = new Map(topo.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get("r100").unwired, false); // FW, verbunden
  assert.equal(byId.get("r101").unwired, false); // SW-01, verbunden
  assert.equal(byId.get("g900").unwired, false); // SRV-01, verbunden über r102
  assert.equal(byId.get("r103").unwired, true); // SW-Verwaist, keine Verbindung
  assert.equal(byId.get("g901").unwired, true); // general_device ohne Verknüpfung, nie verkabelbar
});

test("buildTopology: Internet-Knoten je Standort mit virtueller Kante zu Firewall/Router", () => {
  const topo = buildTopology(baseFixture(), { now: new Date("2026-09-24T12:00:00Z") });
  const internet = topo.nodes.find((n) => n.kind === "internet");
  assert.ok(internet, "Internet-Knoten fehlt");
  assert.equal(internet.locationId, 1);
  const virt = topo.edges.filter((e) => e.kind === "virtual");
  assert.equal(virt.length, 1);
  assert.equal(virt[0].to, "r100");
});

test("Internet: Adressbereich und öffentliche Adresse stehen in zwei Zeilen, damit nichts aus dem Kästchen ragt", () => {
  const data = baseFixture();
  data.networkOverviews = [{ location_id: 1, ip_adressbereich: "192.168.100.0/24", oeffentliche_ip: "203.0.113.200" }];
  const topo = buildTopology(data, { now: new Date("2026-09-24T12:00:00Z") });
  const internet = topo.nodes.find((n) => n.kind === "internet");
  assert.deepEqual(internet.lines, ["192.168.100.0/24", "203.0.113.200"]);
  const svg = renderSvgDocument(layoutTopology(topo));
  assert.match(svg, />192\.168\.100\.0\/24<\/text>/, "ungekürzt");
  assert.match(svg, />203\.0\.113\.200<\/text>/);
});

test("buildTopology: Standort-Filter blendet andere Standorte vollständig aus", () => {
  const data = baseFixture();
  data.locations.push({ id: 2, name: "Zweigstelle" });
  data.racks.push({ id: 11, name: "Schrank B", location_id: 2 });
  data.devices.push({ id: 200, rack_id: 11, name: "SW-B", type: "switch" });
  const topo = buildTopology(data, { locationId: 2, now: new Date("2026-09-24T12:00:00Z") });
  assert.equal(topo.locations.length, 1);
  assert.equal(topo.locations[0].id, 2);
  assert.ok(!topo.nodes.some((n) => n.id === "r100"));
  assert.ok(topo.nodes.some((n) => n.id === "r200"));
});

test("buildTopology: robust gegen Ringe (A-B-C-A) — keine Endlosschleife, alle Kanten da", () => {
  const data = {
    locations: [{ id: 1, name: "Hauptstandort" }],
    racks: [{ id: 10, name: "Schrank A", location_id: 1 }],
    devices: [
      { id: 1, rack_id: 10, name: "SW-1", type: "switch" },
      { id: 2, rack_id: 10, name: "SW-2", type: "switch" },
      { id: 3, rack_id: 10, name: "SW-3", type: "switch" },
    ],
    ports: [
      { id: 1, device_id: 1, port_number: 1 }, { id: 2, device_id: 1, port_number: 2 },
      { id: 3, device_id: 2, port_number: 1 }, { id: 4, device_id: 2, port_number: 2 },
      { id: 5, device_id: 3, port_number: 1 }, { id: 6, device_id: 3, port_number: 2 },
    ],
    connections: [
      { id: 1, port_a_id: 1, port_b_id: 3 },
      { id: 2, port_a_id: 4, port_b_id: 5 },
      { id: 3, port_a_id: 6, port_b_id: 2 },
    ],
    generalDevices: [],
    agents: [],
    networkOverviews: [],
  };
  const topo = buildTopology(data, { now: new Date() });
  assert.equal(topo.edges.length, 3);
  assert.equal(topo.nodes.filter((n) => n.kind === "device").length, 3);
});

test("buildTopology: Mehrfachverbindung zwischen denselben zwei Geräten bleibt als zwei Kanten erhalten", () => {
  const data = {
    locations: [{ id: 1, name: "Hauptstandort" }],
    racks: [{ id: 10, name: "A", location_id: 1 }],
    devices: [
      { id: 1, rack_id: 10, name: "SW-1", type: "switch" },
      { id: 2, rack_id: 10, name: "SW-2", type: "switch" },
    ],
    ports: [
      { id: 1, device_id: 1, port_number: 1 }, { id: 2, device_id: 1, port_number: 2 },
      { id: 3, device_id: 2, port_number: 1 }, { id: 4, device_id: 2, port_number: 2 },
    ],
    connections: [
      { id: 1, port_a_id: 1, port_b_id: 3 },
      { id: 2, port_a_id: 2, port_b_id: 4 },
    ],
    generalDevices: [],
    agents: [],
    networkOverviews: [],
  };
  const topo = buildTopology(data, { now: new Date() });
  assert.equal(topo.edges.length, 2);
  const layout = layoutTopology(topo);
  const [e1, e2] = layout.edges;
  // Zweite Kante zwischen demselben Knotenpaar muss versetzt sein (sonst optisch deckungsgleich).
  assert.notEqual(e1.midX + e1.midY, e2.midX + e2.midY);
});

// --- layoutTopology ---------------------------------------------------------------------------

test("layoutTopology: jeder Knoten bekommt endliche x/y, Ebene 3 unter Ebene 0", () => {
  const topo = buildTopology(baseFixture(), { now: new Date("2026-09-24T12:00:00Z") });
  const layout = layoutTopology(topo);
  assert.ok(layout.nodes.length > 0);
  for (const n of layout.nodes) {
    assert.ok(Number.isFinite(n.x), `x nicht endlich für ${n.id}`);
    assert.ok(Number.isFinite(n.y), `y nicht endlich für ${n.id}`);
  }
  const internet = layout.nodes.find((n) => n.kind === "internet");
  const server = layout.nodes.find((n) => n.id === "g900");
  assert.ok(internet.y < server.y);
  assert.ok(layout.width > 0 && layout.height > 0);
});

test("layoutTopology: unwired-Gruppe bekommt eine Box mit Beschriftung", () => {
  const topo = buildTopology(baseFixture(), { now: new Date("2026-09-24T12:00:00Z") });
  const layout = layoutTopology(topo);
  const group = layout.groups[0];
  assert.ok(group.unwiredBox);
  assert.equal(group.unwiredBox.label, "Nicht verkabelt dokumentiert");
});

test("layoutTopology: leerer Graph liefert endliche, positive Abmessungen ohne Wurf", () => {
  const layout = layoutTopology({ locations: [], nodes: [], edges: [] });
  assert.ok(Number.isFinite(layout.width) && layout.width > 0);
  assert.ok(Number.isFinite(layout.height) && layout.height > 0);
  assert.deepEqual(layout.nodes, []);
});

// --- renderSvgDocument ---------------------------------------------------------------------

test("renderSvgDocument: gültiges SVG-Dokument, Namen escaped, keine externen Ressourcen", () => {
  const topo = buildTopology(baseFixture(), { now: new Date("2026-09-24T12:00:00Z") });
  const layout = layoutTopology(topo);
  const svg = renderSvgDocument(layout);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<\/svg>$/);
  assert.ok(!/<script/i.test(svg), "kein Skript im Export (CSP script-src 'self', kein Fremdcode in Dateien)");
  // Die einzige erlaubte URL ist der SVG-Namensraum selbst (xmlns) — keine CDN-Schrift, kein
  // externes Bild, kein <image>/<use href> auf eine fremde Ressource.
  assert.ok(!/<(image|use)[^>]+(href|xlink:href)=/.test(svg), "keine externen Ressourcen/CDN im Export");
  const externalUrls = svg.match(/https?:\/\/[^"]+/g) || [];
  assert.ok(
    externalUrls.every((u) => u === "http://www.w3.org/2000/svg"),
    `unerwartete externe URL im Export: ${externalUrls.join(", ")}`
  );
});

test("renderSvgDocument: HTML-Sonderzeichen im Namen werden escaped", () => {
  const topo = buildTopology(baseFixture(), { now: new Date("2026-09-24T12:00:00Z") });
  topo.nodes[0].name = `SW <script>"'</script>`;
  const layout = layoutTopology(topo);
  const svg = renderSvgDocument(layout);
  assert.ok(!svg.includes("<script>"));
  assert.ok(svg.includes("&lt;script&gt;"));
});

// --- drawTopologyPdf (Test-Double statt echtem pdfkit) ---------------------------------------

function fakePdfDoc() {
  const calls = [];
  const proxy = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "calls") return calls;
        // widthOfString ist die einzige Abfrage, kein Zeichenbefehl (drawTopologyPdf's
        // fitPdfText benutzt sie, um Text vor dem Zeichnen zu kürzen) — braucht eine echte Zahl
        // statt des verketteten Proxys, sonst vergleicht fitPdfText gegen NaN.
        if (prop === "widthOfString") return (s) => String(s == null ? "" : s).length * 5;
        return (...args) => {
          calls.push({ method: prop, args });
          return proxy;
        };
      },
    }
  );
  return proxy;
}

test("drawTopologyPdf: zeichnet ohne Wurf und benutzt nur die erlaubte pdfkit-Teilmenge", () => {
  const topo = buildTopology(baseFixture(), { now: new Date("2026-09-24T12:00:00Z") });
  const layout = layoutTopology(topo);
  const doc = fakePdfDoc();
  assert.doesNotThrow(() => drawTopologyPdf(doc, layout, { x: 40, y: 100, width: 700, height: 400, colors: netplan.EXPORT_COLORS }));
  const methods = new Set(doc.calls.map((c) => c.method));
  const allowed = new Set([
    "rect", "roundedRect", "circle", "moveTo", "lineTo", "stroke", "fill", "fillAndStroke",
    "text", "font", "fontSize", "fillColor", "strokeColor", "lineWidth", "dash", "undash",
  ]);
  for (const m of methods) assert.ok(allowed.has(m), `unerwarteter pdfkit-Aufruf: ${m}`);
  assert.ok(doc.calls.length > 0);
});

test("drawTopologyPdf: leeres Layout zeichnet nichts und wirft nicht", () => {
  const doc = fakePdfDoc();
  assert.doesNotThrow(() =>
    drawTopologyPdf(doc, { nodes: [], edges: [], groups: [], width: 10, height: 10 }, { x: 0, y: 0, width: 100, height: 100, colors: netplan.EXPORT_COLORS })
  );
});
