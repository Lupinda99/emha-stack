"use strict";
// Verkabelung eines Kunden für den Etikettendruck (2026-12-25): Kabel mit Nummer und beiden Enden, Dosen, Patchfelder mit dem, was je
// Anschluss aufgedruckt werden soll. GET /api/internal/customers/:centralId/cabling, nur für die App Etiketten (labels, Dienst-Token).
// Texte sind so kurz wie am Gerät („PF1/7“), kein Zugangsdaten-Feld, keine IP-Adressen.
const M = require("../public/racks-model");
const C = require("../public/racks-cables");
const P = require("../public/racks-patch");

// data = patchData(db, customerId) aus rack-patch-routes.js.
function cablingOf(data) {
  const g = P.buildGraph(data);
  const rackName = (id) => (g.racks.get(id) || {}).name || "";
  const byText = (a, b) => String(a).localeCompare(String(b), "de", { numeric: true });
  const end = (portId) => {
    const hit = g.ports.get(portId);
    return hit ? { text: P.hopPortText(g, portId), rackId: hit.device.rack_id || null, rack: rackName(hit.device.rack_id), panel: hit.device.type === "patchpanel" } : { text: "?", rackId: null, rack: "", panel: false };
  };
  const cables = P.inNumberOrder([...g.conns.values()], (c) => c.cable_no).map((c) => {
    // Patchfeld zuerst: dort fängt man beim Etikettieren an.
    const [from, to] = [end(c.port_a_id), end(c.port_b_id)].sort((x, y) => y.panel - x.panel);
    return {
      id: c.id, no: c.cable_no || "", from: from.text, to: to.text, fromRack: from.rack, toRack: to.rack, rackIds: [...new Set([from.rackId, to.rackId].filter(Boolean))],
      type: c.cable_type || "", length: C.lengthText(c.length_cm), color: P.colorLabel(c.cable_color), purpose: M.PURPOSE_LABELS[M.effectivePurpose(c)], planned: P.isPlanned(c),
    };
  });
  const outlets = (data.outlets || []).filter((o) => !o.peer_port_id && g.ports.has(o.port_id)).map((o) => {
    const { device } = g.ports.get(o.port_id);
    return { id: o.id, label: o.label, room: [o.room, o.location_name].filter(Boolean).join(", "), panel: P.hopPortText(g, o.port_id), rack: rackName(device.rack_id), rackId: device.rack_id };
  }).sort((a, b) => byText(a.label, b.label));
  const panels = [...g.devices.values()].filter((d) => d.type === "patchpanel" && (d.ports || []).some((p) => p.kind !== "power"))
    .sort((a, b) => byText(rackName(a.rack_id), rackName(b.rack_id)) || (a.position_u || 0) - (b.position_u || 0) || a.id - b.id)
    .map((d) => ({
      id: d.id, name: d.name, rack: rackName(d.rack_id), rackId: d.rack_id,
      // Aufdruck je Anschluss: die Dose dahinter, sonst seine eigene Beschriftung, sonst seine Nummer.
      ports: [...d.ports].filter((p) => p.kind !== "power").sort((a, b) => a.port_number - b.port_number).map((p) => {
        const o = g.outletByPort.get(p.id);
        const label = String(p.label || "").trim();
        return { nr: M.portShort(p, d), text: (o && !o.peer_port_id && o.label) || (label !== M.modelPortName(p, d) && label) || M.portShort(p, d) };
      }),
    }));
  return { racks: [...g.racks.values()].map((r) => ({ id: r.id, name: r.name })).sort((a, b) => byText(a.name, b.name)), cables, outlets, panels };
}

module.exports = { cablingOf };
