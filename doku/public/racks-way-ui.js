// racks-way-ui.js — der Weg eines Kabels als Bild (2026-12-25): Dose, Patchfelder und Geräte untereinander, dazwischen das Kabel mit
// Nummer, Angaben und Mantelfarbe oder „fest verlegt“. Steht in der aufgeklappten Zeile der Kabelübersicht, im Verbindungsdialog und am
// Handy. Die Stationen zählt racks-patch.js wayOf auf.
//
// Auch ohne Farbe zu lesen: rund = Dose oder Gerät außerhalb, offenes Quadrat = Patchfeld, volles Quadrat = Gerät.

const RACK_WAY_SHAPE = { dose: " is-round", outside: " is-round", panel: "", device: " is-full" };

// Ein Kabel in Worten: „Kabel 107 · Uplink · VLAN 10 · Cat6a · 50 cm · Blau“. „Daten“ steht nur da, wo es ausdrücklich gewünscht ist.
function rackCableText(c, opts) {
  const C = window.dokuRackCables;
  return [
    c.cable_no ? `Kabel ${c.cable_no}` : "",
    ...rackCableFacts({ purpose: window.dokuRackModel.effectivePurpose(c), vlan: C.vlanText(c), speed: c.speed, cableType: c.cable_type, length: C.lengthText(c.length_cm), color: c.cable_color, note: c.note }, opts),
  ].filter(Boolean).join(" · ") || "Kabel";
}

function rackWayStationHtml(s, rackName, action) {
  const P = window.dokuRackPatch;
  let name, more;
  if (s.kind === "dose") [name, more] = [s.outlet.label ? `Dose ${s.outlet.label}` : "Dose", [s.outlet.room, s.outlet.location_name].filter(Boolean).join(", ")];
  else if (s.kind === "outside") [name, more] = [s.device.name, [s.port.room, "nicht im Schrank"].filter(Boolean).join(" · ")];
  else [name, more] = [s.device.name, window.dokuRackModel.portDisplay(s.port, s.device)];
  return `<li class="rack-way-at${RACK_WAY_SHAPE[s.kind]}"><span><strong>${escapeHtml(name)}</strong> ${escapeHtml(more)}${P.isPlanned(s.device) ? ` ${rackPlanTagHtml(true)}` : ""}${rackName ? ` <span class="muted">${escapeHtml(rackName)}</span>` : ""}</span>${action}</li>`;
}

// `portId` = irgendein Anschluss des Wegs, `connId` = das Kabel, um das es gerade geht (alle Angaben, die übrigen kurz),
// `action(station)` = Knopf neben einer Station.
function rackWayHtml(portId, { connId = null, action = () => "" } = {}) {
  const way = patchPathFor(portId);
  if (!way) return "";
  const g = patchUi.graph;
  const P = window.dokuRackPatch;
  const items = P.wayOf(g, way.path);
  // Der Schrank steht nur dabei, wenn der Weg durch mehr als einen führt.
  const racks = new Set(items.filter((s) => s.device && s.device.rack_id).map((s) => s.device.rack_id));
  const rackName = (s) => (racks.size > 1 && s.device && s.device.rack_id ? g.racks.get(s.device.rack_id)?.name || "" : "");
  const leg = ({ conn }) => {
    if (!conn) return `<li class="rack-way-leg">fest verlegt</li>`;
    const color = P.COLORS.find((c) => c.id === conn.cable_color);
    return `<li class="rack-way-leg is-cable${P.isPlanned(conn) ? " is-planned" : ""}"${color ? ` style="--mantel:${color.css}"` : ""}>${escapeHtml(rackCableText(conn, { purposeAlways: conn.id === connId }))}${P.isPlanned(conn) ? ` ${rackPlanTagHtml(true)}` : ""}</li>`;
  };
  return `<ol class="rack-way" aria-label="Weg des Kabels">${items.map((x) => (x.type === "leg" ? leg(x) : rackWayStationHtml(x, rackName(x), action(x)))).join("")}</ol>`;
}
