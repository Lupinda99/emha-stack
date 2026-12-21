// racks-cables-ui.js — Kabel in der 2D-Schrankansicht (Schrank Stufe 1, 2026-12-19).
//
// Zeichnet nach jedem Rendern die Verbindungen der gezeigten Seite als SVG über den Schrank:
// Linien in den seitlichen Kabelwegen, Farbe UND Strichmuster UND Kurzzeichen nach Zweck (nie nur
// Farbe), Kabel nach außerhalb als Stummel mit Zielangabe. Legende mit Ein-/Ausblenden je Zweck,
// Klick auf ein Kabel hebt beide Enden hervor und öffnet die Verbindung. Ohne Maus: die
// Kabelliste in der Seitenleiste (Knöpfe) tut dasselbe.
//
// Rechenteil: racks-cables.js (window.dokuRackCables), Regeln: racks-model.js.

// Ausgeblendete Zwecke: Anzeige-Vorliebe dieser Sitzung (kein gemeinsamer Datenbestand).
const rackHiddenPurposes = new Set();
let rackSelectedCableId = null;
let rackCableRedraw = null;

function rackCableSwatchSvg(purpose) {
  const M = window.dokuRackModel;
  const dash = M.PURPOSE_DASH[purpose];
  return `<svg class="rack-cable-swatch ${window.dokuRackCables.purposeClass(purpose)}" viewBox="0 0 28 8" width="28" height="8" aria-hidden="true" focusable="false"><line x1="1" y1="4" x2="27" y2="4"${dash ? ` stroke-dasharray="${dash}"` : ""}/></svg>`;
}

// Legende über dem Schrank: je vorhandenem Zweck ein Filter-Chip (aria-pressed = sichtbar).
function rackCableLegendHtml(connections) {
  const M = window.dokuRackModel;
  const counts = window.dokuRackCables.purposeCounts(connections);
  if (!counts.length) return "";
  return `<div class="chips rack-cable-legend" role="group" aria-label="Kabel nach Zweck ein- und ausblenden">
    <span class="chip-group-label">Kabel</span>
    ${counts
      .map(
        ({ purpose, count }) => `<button type="button" class="chip" data-cable-purpose="${purpose}" aria-pressed="${!rackHiddenPurposes.has(purpose)}"
          title="${rackHiddenPurposes.has(purpose) ? "Einblenden" : "Ausblenden"}: ${M.PURPOSE_LABELS[purpose]}">${rackCableSwatchSvg(purpose)}<span class="rack-cable-mark-text">${M.PURPOSE_MARKS[purpose]}</span> ${M.PURPOSE_LABELS[purpose]} <span class="chip-count">${count}</span></button>`
      )
      .join("")}
  </div>`;
}

// Kabelliste in der Seitenleiste: jede Verbindung als Knopf (Tastatur), Zweck als Zeichen + Wort.
function rackCableListHtml(devices, connections) {
  const rows = window.dokuRackCables.cableRows(devices, connections, rackPeerFor);
  if (!rows.length) return "";
  const M = window.dokuRackModel;
  return `<details class="fold rack-cable-list">
    <summary>Kabelliste <span class="chip-count">${rows.length}</span></summary>
    <div class="fold-body rack-cable-rows">
      ${rows
        .map(
          (r) => `<button type="button" class="rack-cable-row" data-conn-id="${r.id}" aria-label="${escapeHtml(`${r.purposeLabel}: ${r.from.text} nach ${r.to.text}`)}">
            <span class="rack-cable-badge ${window.dokuRackCables.purposeClass(r.purpose)}" title="${escapeHtml(r.purposeLabel)}">${M.PURPOSE_MARKS[r.purpose]}</span>
            <span class="rack-cable-ends">${escapeHtml(r.from.text)} → ${escapeHtml(r.to.text)}${r.length ? ` <span class="muted">· ${escapeHtml(r.length)}</span>` : ""}</span>
          </button>`
        )
        .join("")}
    </div>
  </details>`;
}

// Ports der gezeigten Seite ausmessen und die Kabel zeichnen. `onOpen(connId)` öffnet die
// Verbindung (app-racks.js). Wird nach jedem renderRackView und bei Größenänderung aufgerufen.
function drawRackCables(rack, devices, connections, { onOpen }) {
  const body = document.getElementById("rack-body");
  if (!body) return;
  body.querySelector(".rack-cables")?.remove();
  const M = window.dokuRackModel;
  const C = window.dokuRackCables;
  // Gezeigter Weg (racks-patch-ui.js): seine Kabel bleiben auch nach einem Neuzeichnen hervorgehoben.
  const pathConns = new Set(typeof patchPathFor === "function" ? (patchPathFor(patchUi.pathPortId) || { path: { connIds: [] } }).path.connIds : []);
  const origin = body.getBoundingClientRect();
  // Zoom im Patch-Modus (CSS zoom auf .rack-elevation): gemessen wird in Bildschirmpunkten, gezeichnet im
  // eigenen Maßstab des Schranks — deshalb durch den Zoomfaktor teilen.
  const z = body.offsetWidth ? origin.width / body.offsetWidth || 1 : 1;
  const unzoom = (r) => ({ left: r.left / z, top: r.top / z, width: r.width / z, height: r.height / z, bottom: r.bottom / z });
  const o0 = unzoom(origin);
  const byPort = new Map();
  body.querySelectorAll(".port[data-port-id]").forEach((el) => {
    const devEl = el.closest(".device");
    if (!devEl) return;
    const r = unzoom(el.getBoundingClientRect());
    const dr = unzoom(devEl.getBoundingClientRect());
    byPort.set(Number(el.dataset.portId), {
      x: r.left + r.width / 2 - o0.left,
      // Kabelende am unteren Rand des Ports, damit der Punkt die Portnummer nicht verdeckt.
      y: r.top + Math.max(r.height / 2, r.height - 4) - o0.top,
      // Bündellinie knapp über der Unterkante der Blende — unter den Ports, nicht durch sie hindurch.
      yRoute: Math.max(r.bottom - o0.top + 1, dr.bottom - o0.top - 3),
      top: dr.top - o0.top,
      bottom: dr.bottom - o0.top,
      deviceId: Number(devEl.dataset.deviceId),
    });
  });
  const deviceOfPort = new Map();
  for (const d of devices) for (const p of d.ports) deviceOfPort.set(p.id, { d, p });

  const cables = [];
  for (const c of connections) {
    const purpose = M.effectivePurpose(c);
    if (rackHiddenPurposes.has(purpose)) continue;
    const a = byPort.get(c.port_a_id);
    const b = byPort.get(c.port_b_id);
    if (a && b) {
      cables.push({ id: c.id, purpose, a, b });
      continue;
    }
    const local = a || b;
    if (!local) continue;
    const localId = a ? c.port_a_id : c.port_b_id;
    const otherId = a ? c.port_b_id : c.port_a_id;
    const inRack = deviceOfPort.get(otherId);
    const text = inRack
      ? `${M.SIDE_LABELS[window.dokuRackLibrary.portRackFace(inRack.d, inRack.p)]}: ${inRack.d.name}, ${M.portDisplay(inRack.p, inRack.d)}`
      : rackPeerText(localId) || "anderer Schrank";
    cables.push({ id: c.id, purpose, a: local, b: null, target: { text: `→ ${text}`, group: local.deviceId, top: local.top, bottom: local.bottom } });
  }

  // Zielangaben der Stummel: so breit wie Platz ist (höchstens 190 px), sonst kürzer gefasst statt über den Rand zu ragen.
  const probe = C.layoutCables(cables, { bodyWidth: body.clientWidth });
  const room = Math.floor(rackAvailableWidth() - body.clientWidth - probe.leftWidth - probe.rightWidth);
  const labelWidth = Math.max(110, Math.min(190, room));
  const layout = C.layoutCables(cables, { bodyWidth: body.clientWidth, labelWidth, labelChars: Math.max(14, Math.floor((labelWidth - 6) / 5.7)) });
  body.style.setProperty("--cable-lane-l", `${layout.leftWidth}px`);
  body.style.setProperty("--cable-lane-r", `${layout.rightWidth}px`);
  body.style.setProperty("--cable-labels", `${layout.labelWidth}px`);
  if (!layout.cables.length) return;
  const total = layout.leftWidth + body.clientWidth + layout.rightWidth + layout.labelWidth;
  const height = body.clientHeight;
  const byId = new Map(connections.map((c) => [c.id, c]));
  const svg = `<svg class="rack-cables" viewBox="${-layout.leftWidth} 0 ${total} ${height}" width="${total}" height="${height}" aria-hidden="true" focusable="false">
    ${layout.cables
      .map((k) => {
        const conn = byId.get(k.id);
        const word = M.PURPOSE_LABELS[k.purpose];
        const dash = M.PURPOSE_DASH[k.purpose];
        return `<g class="rack-cable ${C.purposeClass(k.purpose)}${rackSelectedCableId === k.id ? " is-selected" : ""}${pathConns.has(k.id) ? " is-path" : ""}" data-conn-id="${k.id}">
          <title>${escapeHtml(`${word}${k.label && k.label.full ? " " + k.label.full : ""}${conn && conn.note ? " · " + conn.note : ""} — Klick öffnet die Verbindung`)}</title>
          <path class="rack-cable-line" d="${k.d}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>
          <path class="rack-cable-hit" d="${k.hit}"/>
          ${k.ends.map((e) => `<circle class="rack-cable-end" cx="${e.x}" cy="${e.y}" r="2.5"/>`).join("")}
          <text class="rack-cable-mark" x="${k.mark.x}" y="${k.mark.y}">${M.PURPOSE_MARKS[k.purpose]}</text>
          ${k.label ? `<text class="rack-cable-label" x="${k.label.x}" y="${k.label.y}">${escapeHtml(k.label.text)}</text>` : ""}
        </g>`;
      })
      .join("")}
  </svg>`;
  body.insertAdjacentHTML("beforeend", svg);
  body.querySelectorAll(".rack-cable").forEach((g) => {
    g.addEventListener("click", () => onOpen(Number(g.dataset.connId)));
  });
}

// Ein Kabel hervorheben: Linie und beide Port-Enden (sofern auf dieser Seite sichtbar).
function highlightRackCable(connId, connections) {
  rackSelectedCableId = connId;
  document.querySelectorAll(".rack-cable.is-selected, .port.highlight").forEach((el) => el.classList.remove("is-selected", "highlight"));
  if (connId == null) return;
  document.querySelector(`.rack-cable[data-conn-id="${connId}"]`)?.classList.add("is-selected");
  const c = connections.find((x) => x.id === connId);
  if (!c) return;
  for (const id of [c.port_a_id, c.port_b_id]) document.querySelector(`.port[data-port-id="${id}"]`)?.classList.add("highlight");
}

// Legende, Kabelliste und Neuzeichnen bei Größenänderung verdrahten.
function wireRackCables(container, rack, devices, connections, { onOpen, onToggle }) {
  const open = (id) => {
    highlightRackCable(id, connections);
    onOpen(id);
  };
  container.querySelectorAll("[data-cable-purpose]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = btn.dataset.cablePurpose;
      if (rackHiddenPurposes.has(p)) rackHiddenPurposes.delete(p);
      else rackHiddenPurposes.add(p);
      onToggle(p);
    });
  });
  container.querySelectorAll(".rack-cable-row").forEach((btn) => {
    btn.addEventListener("click", () => open(Number(btn.dataset.connId)));
  });
  rackCableRedraw = () => {
    drawRackCables(rack, devices, connections, { onOpen: open });
    rackArrangeSummary();
  };
  rackCableRedraw();
  if (rackSelectedCableId != null) highlightRackCable(rackSelectedCableId, connections);
}

// Fenstergröße ändert die Lage der Ports (Umbruch, Kompakt): einmal global, gedrosselt.
let rackCableResizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(rackCableResizeTimer);
  rackCableResizeTimer = setTimeout(() => {
    if (rackCableRedraw && document.getElementById("rack-body")) rackCableRedraw();
  }, 150);
});

// Zweck und Länge im Verbindungsdialog (Anlegen und Ändern). `power` = beide Enden sind
// Stromanschlüsse: dann stehen nur die Strom-Zwecke zur Wahl, vorbelegt Strom A.
function rackConnPurposeFieldsHtml(prefix, conn, { power = false } = {}) {
  const M = window.dokuRackModel;
  const allowed = power ? M.POWER_PURPOSES : M.CABLE_PURPOSES.filter((p) => p !== "strom_a" && p !== "strom_b");
  let current = conn && conn.purpose ? conn.purpose : power ? "strom_a" : "";
  if (!power && current === "") current = "daten";
  const meters = conn && Number.isInteger(conn.length_cm) ? String(conn.length_cm / 100).replace(".", ",") : "";
  return `<div class="form-grid rack-conn-extra">
    <div class="field">
      <label for="${prefix}-purpose">Zweck</label>
      <select id="${prefix}-purpose" name="purpose">${allowed
        .map((p) => `<option value="${p}"${p === current ? " selected" : ""}>${M.PURPOSE_MARKS[p]} · ${M.PURPOSE_LABELS[p]}</option>`)
        .join("")}</select>
    </div>
    <div class="field">
      <label for="${prefix}-length">Länge in m <span class="muted">(optional)</span></label>
      <input id="${prefix}-length" name="length_m" type="text" inputmode="decimal" placeholder="z.B. 1,5" value="${meters}">
    </div>
    <div class="field">
      <label for="${prefix}-color">Kabelfarbe <span class="muted">(optional)</span></label>
      <select id="${prefix}-color" name="cable_color"><option value="">—</option>${window.dokuRackPatch.COLORS.map((c) => `<option value="${c.id}"${conn && conn.cable_color === c.id ? " selected" : ""}>${c.label}</option>`).join("")}</select>
    </div>
  </div>`;
}

// Werte aus dem Formular für POST/PATCH. „Daten" wird als leerer Wert gespeichert (Vorgabe der
// Datenbank), damit alte und neue Verbindungen gleich aussehen. Fehler: { error }.
function rackConnPurposeValues(fd) {
  const M = window.dokuRackModel;
  const purpose = String(fd.get("purpose") || "");
  const cm = M.metersToCm(fd.get("length_m"));
  if (Number.isNaN(cm)) return { error: "Länge bitte als Zahl in Metern angeben, z.B. 1,5." };
  return { purpose: purpose === "daten" ? "" : purpose, length_cm: cm, cable_color: String(fd.get("cable_color") || "") };
}
