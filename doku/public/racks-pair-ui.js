// racks-pair-ui.js — Schränke nebeneinander (2026-12-21): #/schrank/<a>?neben=<b>[,<c> …][&seiten=…][&modus=patchen].
// Zwei (oder mehr) Schränke desselben Kunden in voller Größe nebeneinander, jeder mit eigener Vorn/Hinten-Umschaltung,
// Patchen direkt von Anschluss zu Anschluss, Kabel zwischen ihnen als Bogen. Geht auch für Schränke ohne Raum und an
// verschiedenen Standorten; Schränke fremder Kunden nie (die Adresse wird dann abgelehnt). Schmal (< 900 px) untereinander.
// Zeichnung je Schrank wie in der Raumansicht (rowDrawing + rrRacksSvg), Fläche mit Zoom aus racks-canvas-ui.js,
// Adresse und Bogen aus racks-canvas.js.

let pairData = null; // { ids, sides, racks: [{…rack, devices}], connections, customer: { id, name }, customerRacks, locations }
// Abstand zwischen den Schränken (Zeichen-px): klein, damit zwei 42-HE-Schränke bei 32 px je HE in 1366 px passen.
const PAIR_GAP = { row: 40, column: 50 };
const pairNarrow = () => !!(window.matchMedia && window.matchMedia("(max-width: 899px)").matches);

async function renderRackPair(ids, { sides = [], quiet = false } = {}) {
  room3dClose();
  rack3dClose();
  const scrollY = window.scrollY;
  const key = `neben:${ids.join(",")}`;
  if (!quiet) {
    view.innerHTML = loadingHtml("Lädt Schränke …");
    rackCanvasOpen(key);
  }
  const answers = await Promise.all(ids.map((id) => api(`/api/racks/${id}`)));
  const customerId = answers[0].rack.customer_id;
  if (answers.some((a) => a.rack.customer_id !== customerId)) {
    view.innerHTML = `<div class="empty-state"><h2>Nicht nebeneinander</h2><p>Nebeneinander zeigen geht nur mit Schränken desselben Kunden.</p><p><a class="btn btn-secondary" href="#/schrank/${ids[0]}">Nur den ersten Schrank zeigen</a></p></div>`;
    return;
  }
  const connections = [];
  const seen = new Set();
  for (const a of answers) {
    for (const c of a.connections) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      connections.push(c);
    }
  }
  let info = { racks: [], locations: [] };
  try {
    info = await api(`/api/customers/${customerId}`);
  } catch {
    /* Auswahl und „in einen Raum legen“ fehlen dann; die Ansicht selbst geht */
  }
  try {
    buildRackPeerIndex((await api(`/api/customers/${customerId}/connections`)).connections);
  } catch {
    buildRackPeerIndex([]);
  }
  window.opsAssistantContext = { customerId, rackId: ids[0] };
  await patchLoadGraph(customerId);
  pairData = {
    ids, sides: ids.map((_, i) => (sides[i] === "rear" ? "rear" : "front")), key,
    racks: answers.map((a) => ({ ...a.rack, devices: a.devices })), connections,
    customer: { id: customerId, name: answers[0].rack.customer_name },
    customerRacks: (info.racks || []).map((r) => ({ ...r, customer_id: customerId })), locations: info.locations || [],
  };
  drawRackPair();
  if (quiet) window.scrollTo(0, scrollY);
  else if (patchUi.on) rcScrollToCanvas(view);
}


function pairHash(patch = patchUi.on) {
  return window.dokuRackCanvas.sideBySideHash(pairData.ids, { sides: pairData.sides, patch });
}

// Zeichnung: je Schrank eine Reihe mit einem Schrank (eigene Seite), nebeneinander bzw. untereinander, darüber die Bögen.
function pairDrawing(d) {
  const RR = window.dokuRackRoom;
  const C = window.dokuRackCanvas;
  const direction = pairNarrow() ? "column" : "row";
  const drawings = d.racks.map((r, i) => RR.rowDrawing([r], [], { unitPx: ROOM_UNIT_PX, side: d.sides[i] }));
  const st = C.stack(drawings.map((dr) => ({ w: dr.width, h: dr.height })), { direction, gap: PAIR_GAP[direction] });
  const ends = new Map();
  const portBlock = new Map();
  d.racks.forEach((r, i) => r.devices.forEach((dev) => (dev.ports || []).forEach((p) => portBlock.set(p.id, i))));
  drawings.forEach((dr, i) => dr.racks[0].ports.forEach((p) => ends.set(p.portId, { x: p.x + st.offsets[i].x, y: p.y + st.offsets[i].y })));
  const M = window.dokuRackModel;
  const visible = d.connections.filter((c) => !rackHiddenPurposes.has(M.effectivePurpose(c)));
  const cross = C.crossCables(visible, ends, portBlock, { direction });
  const ports = drawings.flatMap((dr) => dr.racks[0].ports);
  return { direction, drawings, st, cross, portPx: C.typicalPortPx(ports) };
}

function drawRackPair() {
  const d = pairData;
  if (!d) return;
  const M = window.dokuRackModel;
  const RR = window.dokuRackRoom;
  const C = window.dokuRackCanvas;
  const pd = pairDrawing(d);
  const names = d.racks.map((r) => r.name);
  const title = d.racks.length === 2 ? `${names[0]} und ${names[1]}` : `${d.racks.length} Schränke nebeneinander`;
  setHeaderPath([d.customer.name, `#/kunden/${d.customer.id}`], title);
  const between = RR.betweenRows(d.racks, d.connections);
  const betweenConns = d.connections.filter((c) => between.some((b) => b.id === c.id));
  const allFree = d.racks.every((r) => r.room_id == null);
  const left = (i) => (pd.direction === "row" ? (i === 0 ? "Links" : i === d.racks.length - 1 ? "Rechts" : `Nr. ${i + 1}`) : i === 0 ? "Oben" : i === d.racks.length - 1 ? "Unten" : `Nr. ${i + 1}`);
  const heads = d.racks
    .map((r, i) => {
      const seg = (s, label) => `<button type="button" class="seg-btn${d.sides[i] === s ? " is-active" : ""}" aria-pressed="${d.sides[i] === s}" data-pair-side="${i}:${s}">${label}</button>`;
      return `<div class="pair-head">
        <span class="muted text-sm">${left(i)}:</span> <a href="#/schrank/${r.id}${d.sides[i] === "rear" ? "?seite=hinten" : ""}">${escapeHtml(r.name)}</a>
        <div class="segmented" role="group" aria-label="${escapeHtml(`Seite von ${r.name}`)}">${seg("front", "Vorn")}${seg("rear", "Hinten")}</div>
        ${d.racks.length > 2 ? `<button type="button" class="btn btn-ghost btn-sm" data-pair-drop="${i}">Aus der Ansicht</button>` : ""}
      </div>`;
    })
    .join("");
  const svg = `<svg class="room-row-svg pair-svg" viewBox="0 0 ${pd.st.w} ${pd.st.h}" width="${pd.st.w}" height="${pd.st.h}">
    ${pd.drawings.map((dr, i) => `<g transform="translate(${pd.st.offsets[i].x} ${pd.st.offsets[i].y})">${rrRacksSvg(dr, d.sides[i], { patching: patchUi.on })}</g>`).join("")}
    ${pd.cross.cables
      .map((k) => {
        const c = d.connections.find((x) => x.id === k.id);
        const purpose = M.effectivePurpose(c);
        const dash = M.PURPOSE_DASH[purpose];
        return `<g class="rack-cable ${window.dokuRackCables.purposeClass(purpose)}${roomSelectedCable === k.id ? " is-selected" : ""}" data-conn-id="${k.id}"><title>${escapeHtml(`${M.PURPOSE_LABELS[purpose]}: ${patchPortText(c.port_a_id)} ↔ ${patchPortText(c.port_b_id)}`)}</title>
          <path class="rack-cable-line" d="${k.d}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>
          <path class="rack-cable-hit" d="${k.d}"/>
          ${k.ends.map((e) => `<circle class="rack-cable-end" cx="${e.x}" cy="${e.y}" r="2.5"/>`).join("")}
          <text class="rack-cable-mark" x="${k.mark.x}" y="${k.mark.y}">${M.PURPOSE_MARKS[purpose]}</text>
        </g>`;
      })
      .join("")}
  </svg>`;
  const hidden = pd.cross.hidden
    ? `<p class="muted text-sm room-other-side">${pd.cross.hidden} ${pd.cross.hidden === 1 ? "Kabel zwischen diesen Schränken endet" : "Kabel zwischen diesen Schränken enden"} auf einer nicht gezeigten Seite und ${pd.cross.hidden === 1 ? "ist" : "sind"} hier nicht gezeichnet.</p>`
    : "";
  view.innerHTML = `
    ${pageHeadHtml({
      crumbs: [["Kunden", "#/kunden"], [d.customer.name, `#/kunden/${d.customer.id}/it-doku`], ["Schränke", `#/kunden/${d.customer.id}/it-doku?tab=racks`], "Nebeneinander"],
      title,
      intro: `${d.racks.length} Schränke nebeneinander${meState.canWrite ? " — mit „Patchen“ direkt von Anschluss zu Anschluss" : ""}.`,
      actionsCls: "no-print",
      actions: `
        ${toolsMenuHtml([
          ...(meState.canWrite ? [{ label: "Viele Kabel stecken (Anklicken oder CSV) …", id: "pair-bulk-btn" }] : []),
          { label: "Patchliste dieser Schränke …", id: "pair-patchlist-btn" },
          { label: "Kabel-Beschriftung drucken", id: "pair-cablelabels-btn" },
          ...(meState.canWrite && allFree ? [{ label: "In einen Raum legen …", id: "pair-room-btn" }] : []),
        ])}
        ${d.racks.length < C.MAX_SIDE_BY_SIDE ? `<button type="button" class="btn btn-secondary" id="pair-add-btn">Weiteren Schrank daneben …</button>` : ""}
        ${meState.canWrite && !patchUi.on ? `<button type="button" class="btn btn-primary" id="pair-patch-toggle" aria-pressed="false">Patchen</button>` : ""}`,
    })}
    ${patchUi.on ? patchBarHtml("room") : ""}
    ${patchPathBarHtml()}
    ${rackCanvasHtml(d.key, `<div class="pair-stage">${svg}${hidden}</div>`, {
      label: `Schränke nebeneinander: ${names.join(", ")}`,
      // Live-Befund f6: Seiten-Umschalter und Kabel-Legende in der Werkzeugzeile der Fläche — die Zeichnung beginnt weiter oben.
      tools: `<div class="pair-heads">${heads}</div>${rackCableLegendHtml(betweenConns)}`,
    })}
    <section class="card room-cables" aria-labelledby="pair-cables-h" data-rc-collapse>
      <h2 id="pair-cables-h">Kabel zwischen diesen Schränken <span class="chip-count">${between.length}</span></h2>
      ${roomCableListHtml(between)}
      <div id="room-cable-detail" class="room-cable-detail" aria-live="polite"></div>
    </section>`;
  wireRackPair(pd, between);
}

function wireRackPair(pd, between) {
  const d = pairData;
  const redraw = () => drawRackPair();
  view.querySelectorAll("[data-pair-side]").forEach((b) =>
    b.addEventListener("click", () => {
      const [i, side] = b.dataset.pairSide.split(":");
      d.sides[Number(i)] = side;
      history.pushState(null, "", pairHash());
      redraw();
      view.querySelector(`[data-pair-side="${i}:${side}"]`)?.focus();
    })
  );
  view.querySelectorAll("[data-pair-drop]").forEach((b) =>
    b.addEventListener("click", () => {
      const i = Number(b.dataset.pairDrop);
      const ids = d.ids.filter((_, k) => k !== i);
      const sides = d.sides.filter((_, k) => k !== i);
      window.location.hash = window.dokuRackCanvas.sideBySideHash(ids, { sides, patch: patchUi.on });
    })
  );
  view.querySelectorAll("[data-cable-purpose]").forEach((chip) =>
    chip.addEventListener("click", () => {
      const p = chip.dataset.cablePurpose;
      if (rackHiddenPurposes.has(p)) rackHiddenPurposes.delete(p);
      else rackHiddenPurposes.add(p);
      redraw();
      view.querySelector(`[data-cable-purpose="${p}"]`)?.focus();
    })
  );
  const showCable = (id) => {
    roomSelectedCable = roomSelectedCable === id ? null : id;
    view.querySelectorAll(".pair-svg .rack-cable").forEach((g) => g.classList.toggle("is-selected", Number(g.dataset.connId) === roomSelectedCable));
    view.querySelectorAll("[data-room-cable]").forEach((x) => x.setAttribute("aria-pressed", String(Number(x.dataset.roomCable) === roomSelectedCable)));
    const detail = view.querySelector("#room-cable-detail");
    if (!detail) return;
    const b = between.find((x) => x.id === roomSelectedCable);
    const c = b && d.connections.find((x) => x.id === b.id);
    // Wie in der Schrankansicht (Live-Befund f6): Weg, Trennen und Umstecken über den Verbindungsdialog (gleiche Rechte).
    detail.innerHTML = roomCableDetailHtml(b) + (c && meState.canWrite ? `<div class="cluster"><button type="button" class="btn btn-secondary btn-sm" data-pair-conn="${c.port_a_id}">${patchMayDelete() ? "Weg, Trennen, Umstecken …" : "Weg zeigen …"}</button></div>` : "");
    detail.querySelector("[data-pair-conn]")?.addEventListener("click", (ev) => patchShowConnection(Number(ev.currentTarget.dataset.pairConn), patchCtx));
  };
  view.querySelectorAll("[data-room-cable]").forEach((x) => x.addEventListener("click", () => showCable(Number(x.dataset.roomCable))));
  view.querySelectorAll(".pair-svg .rack-cable").forEach((g) =>
    g.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      showCable(Number(g.dataset.connId));
    })
  );
  document.getElementById("pair-add-btn")?.addEventListener("click", () => openRackPairPicker(d.racks[d.racks.length - 1], d.ids, d.sides));
  document.getElementById("pair-bulk-btn")?.addEventListener("click", () => openPatchBulkDialog(patchCtx));
  document.getElementById("pair-patchlist-btn")?.addEventListener("click", () => openPatchListDialog({ rackIds: d.ids, title: d.racks.map((r) => r.name).join(" + ") }));
  document.getElementById("pair-cablelabels-btn")?.addEventListener("click", () => printPatchCableLabels({ rackIds: d.ids, title: d.racks.map((r) => r.name).join(" + ") }));
  // Schränke ohne Raum: das vorhandene Angebot „in einen Raum legen“, diese Schränke vorgewählt.
  document.getElementById("pair-room-btn")?.addEventListener("click", () => {
    const first = d.racks[0];
    openRoomDialog(d.customer.id, {
      locations: d.locations,
      racks: d.customerRacks.filter((r) => r.room_id == null),
      preselect: d.ids,
      name: window.dokuRackRoom.defaultRoomName((d.locations.find((l) => l.id === first.location_id) || {}).name || ""),
      locationId: first.location_id,
    });
  });
  const patchCtx = {
    rackIds: d.ids,
    redraw,
    reload: () => renderRackPair(d.ids, { sides: d.sides, quiet: true }),
    setMode: (on) => {
      patchUi.on = on;
      if (!on) {
        patchUi.pending = null;
        patchUi.moving = null;
      }
      patchUi.status = "";
      history.pushState(null, "", pairHash(on));
      redraw();
      if (on) rcScrollToCanvas(view);
      document.getElementById("pair-patch-toggle")?.focus();
    },
    focusPort: () => {},
  };
  patchUi.ctx = patchUi.on ? patchCtx : null;
  document.getElementById("pair-patch-toggle")?.addEventListener("click", () => patchCtx.setMode(!patchUi.on));
  if (patchUi.on) patchWireBar(view, patchCtx);
  patchWirePathBar(view, redraw);
  patchHighlightPath(view);
  const rc = view.querySelector(".rc");
  if (!rc) return;
  const canvas = wireRackCanvas(rc, d.key, {
    fontPx: ROOM_FONT_PX,
    portPx: patchUi.on ? pd.portPx : 0,
    fitMax: window.dokuRackCanvas.PAIR_HE.max / ROOM_UNIT_PX,
    // Live-Befund f6: die Seite rollt senkrecht; Vorgabe = die Schränke füllen zusammen die Breite (32–56 px je HE),
    // oben bündig. Mehr Schränke, als bei 32 px je HE passen: waagerecht verschieben. „Alles zeigen“ passt ganz ein.
    pageScroll: true,
    onScale: (scale) => roomNamesSync(rc, scale),
    initialScale: (widthScale) => window.dokuRackCanvas.pageScale(widthScale, ROOM_UNIT_PX),
  });
  if (patchUi.on) rcWirePatch(view, canvas, patchCtx);
}

// Schmal ↔ breit: untereinander bzw. nebeneinander neu zeichnen, wenn die Grenze überschritten wird.
if (window.matchMedia) {
  const mq = window.matchMedia("(max-width: 899px)");
  const onChange = () => {
    if (pairData && view.querySelector(".pair-svg")) drawRackPair();
  };
  if (mq.addEventListener) mq.addEventListener("change", onChange);
}

// „Zweiten Schrank daneben“ (Schrankansicht) und „Weiteren Schrank daneben“ (diese Ansicht): Auswahl aus den Schränken
// des Kunden, Nachbarn im Raum zuerst. `ids`/`sides` = was schon gezeigt wird.
async function openRackPairPicker(rack, ids, sides) {
  let info;
  try {
    info = await api(`/api/customers/${rack.customer_id}`);
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  const C = window.dokuRackCanvas;
  const shown = new Set(ids);
  const list = C.neighbourOrder(rack, (info.racks || []).map((r) => ({ ...r, customer_id: rack.customer_id }))).filter((r) => !shown.has(r.id));
  if (!list.length) {
    stackDialog.notice(ids.length > 1 ? "Alle Schränke dieses Kunden sind schon in der Ansicht." : "Dieser Kunde hat nur diesen einen Schrank.");
    return;
  }
  const rooms = new Map((info.rooms || []).map((r) => [r.id, r]));
  const locName = (id) => ((info.locations || []).find((l) => l.id === id) || {}).name || "";
  const where = (r) => {
    const room = r.room_id != null ? rooms.get(r.room_id) : null;
    if (room) return `${room.name}, ${(room.row_names || [])[r.room_row - 1] || `Reihe ${r.room_row}`}, Platz ${r.room_pos}`;
    return [locName(r.location_id), "ohne Raum"].filter(Boolean).join(", ");
  };
  const groups = [...new Set(list.map((r) => r.group))];
  openDialog(`
    <h2>${ids.length > 1 ? "Weiteren Schrank daneben" : "Zweiten Schrank daneben"}</h2>
    <p class="muted">Beide in voller Größe nebeneinander — zum Vergleichen und zum Patchen direkt von Anschluss zu Anschluss. Auch Schränke ohne Raum oder an einem anderen Standort.</p>
    <form id="pair-form" class="form-grid">
      <label for="pair-rack">Schrank</label>
      <select id="pair-rack" name="rack" required>
        ${groups.map((g) => `<optgroup label="${escapeHtml(g)}">${list.filter((r) => r.group === g).map((r) => `<option value="${r.id}">${escapeHtml(`${r.name} — ${where(r)}`)}</option>`).join("")}</optgroup>`).join("")}
      </select>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="pair-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Nebeneinander zeigen</button>
      </div>
    </form>`);
  document.getElementById("pair-cancel").addEventListener("click", closeDialog);
  document.getElementById("pair-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const pick = Number(new FormData(ev.target).get("rack"));
    closeDialog();
    window.location.hash = C.sideBySideHash([...ids, pick], { sides: [...sides, "front"], patch: meState.canWrite && (patchUi.on || ids.length === 1) });
  });
}
