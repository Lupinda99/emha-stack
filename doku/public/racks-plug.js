// racks-plug.js — Dose anschließen (2026-12-24): wo endet eine Dose gerade, und welcher freie Switch-Port liegt am nächsten?
// Reines Modell ohne DOM auf dem Patch-Graphen (racks-patch.js); die Oberfläche steht in racks-plug-ui.js.
"use strict";

(function (root) {
  const NODE = typeof module !== "undefined" && module.exports;
  const P = NODE ? require("./racks-patch.js") : root.dokuRackPatch;

  // Wohin eine Dose führt: { portId, connected, blocked }. Hängt sie schon an einem Gerät, ist portId dessen Anschluss. Sonst der
  // Patchfeld-Anschluss, an dem vorn das nächste Kabel hineingehört – auch hinter einer Strecke in einen anderen Verteiler.
  // blocked: der Weg endet vorn an einem Patchfeld-Anschluss, an dem schon das Kabel steckt – dahinter ist nichts eingetragen oder
  // liegt eine andere Dose auf (other). planned: mindestens ein Kabel dorthin ist nur geplant.
  function outletEnd(g, outlet) {
    const { hops, connIds } = P.tracePath(g, outlet.port_id);
    const ports = hops.filter((h) => h.type === "port");
    const portId = ports.length ? ports[ports.length - 1].portId : outlet.port_id;
    const connected = !P.isPatch(g, portId);
    const other = hops.map((h) => (h.type === "outlet" ? h.outlet : null)).find((o) => o && o.port_id !== outlet.port_id) || null;
    return { portId, connected, blocked: !connected && g.connByPort.has(portId), other, planned: connIds.some((id) => P.isPlanned(g.conns.get(id))) };
  }

  // Dosen des Kunden zur Auswahl: freie zuerst, dann die angeschlossenen, je nach Bezeichnung. `query` sucht in Bezeichnung,
  // Raum, Standort, Notiz und Patchfeld.
  function outletRows(g, query = "") {
    const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
    return [...g.outletByPort.values()]
      .filter((o) => !o.peer_port_id && g.ports.has(o.port_id))
      .map((o) => {
        const end = outletEnd(g, o);
        return { outlet: o, ...end, at: end.other ? P.outletText(end.other) : P.hopPortText(g, end.portId), panel: P.hopPortText(g, o.port_id) };
      })
      .filter((r) => {
        const hay = [r.outlet.label, r.outlet.room, r.outlet.location_name, r.outlet.note, r.panel].join(" ").toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => (a.connected || a.blocked) - (b.connected || b.blocked) || String(a.outlet.label).localeCompare(String(b.outlet.label), "de", { numeric: true }) || a.outlet.port_id - b.outlet.port_id);
  }

  // Geräte mit freien Anschlüssen der passenden Art, das nächstgelegene zuerst: gleicher Schrank (nach Abstand in HE), gleicher
  // Raum, übrige; was nur geplant ist, steht hinten. Switches; nur wenn es keinen gibt, Router und Firewalls. Reservierte und defekte
  // Anschlüsse zählen nicht.
  // Rückgabe [{ device, ports: [freie, nach Nummer], where: '' | 'gleicher Raum' | 'anderer Schrank' }].
  function targets(g, fromPortId, { poe = false } = {}) {
    const from = g.ports.get(fromPortId);
    if (!from) return [];
    const copper = !from.port.kind || from.port.kind === "rj45";
    const fits = (p) => (copper ? !p.kind || p.kind === "rj45" : ["sfp", "fiber"].includes(p.kind));
    const home = g.racks.get(from.device.rack_id) || {};
    const list = [];
    for (const device of g.devices.values()) {
      if (!["switch", "router", "firewall"].includes(device.type) || (poe && !device.poe)) continue;
      const ports = (device.ports || []).filter((p) => fits(p) && P.isOpen(g, p.id)).sort((a, b) => a.port_number - b.port_number);
      if (!ports.length) continue;
      const rack = g.racks.get(device.rack_id) || {};
      const near = device.rack_id === from.device.rack_id ? 0 : home.room_id && rack.room_id === home.room_id ? 1 : 2;
      list.push({ device, ports, near, where: ["", "gleicher Raum", "anderer Schrank"][near] });
    }
    const switches = list.filter((x) => x.device.type === "switch");
    const apart = (x) => Math.abs((x.device.position_u || 0) - (from.device.position_u || 0));
    return (switches.length ? switches : list)
      .sort((a, b) => P.isPlanned(a.device) - P.isPlanned(b.device) || a.near - b.near || (a.near ? 0 : apart(a) - apart(b)) || String(a.device.name).localeCompare(String(b.device.name), "de", { numeric: true }) || a.device.id - b.device.id)
      .map(({ near, ...x }) => x);
  }

  // Der ganze Weg, wie er nach dem Stecken aussieht: „Dose 2.14 (Büro 2) → PF1/14 → SW1/15“.
  function plannedPath(g, outlet, toPortId) {
    const hops = P.tracePath(g, outlet.port_id).hops;
    return P.pathText(g, { hops: [...hops, { type: "port", portId: toPortId }] });
  }

  const api = { outletEnd, outletRows, targets, plannedPath };
  if (NODE) module.exports = api;
  else root.dokuRackPlug = api;
})(typeof window !== "undefined" ? window : globalThis);
