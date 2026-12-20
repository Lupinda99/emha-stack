// racks-shelf-ui.js — Fachböden und Tischgeräte in der Schrankansicht (2026-12-20).
//
// Klassisches Skript im globalen Bereich der App (wie app-racks.js). Regeln in racks-shelf.js
// (window.dokuRackShelf), dieselben prüft der Server vor dem Speichern.
//   - rackDeskDevicesHtml: Tischgeräte über ihrem Boden zeichnen (Lage und Breite als Anteil der Bodenbreite,
//     Höhe nach mm), in der Rückansicht gespiegelt; Ports wie bei jedem Gerät (renderDevice).
//   - rackDeskDrop: Tischgerät per Ziehen auf einen Boden stellen (anderer Platz oder anderer Boden).
//   - openDeskMoveDialog: dasselbe per Tastatur/Dialog („Auf Fachboden umstellen …" im ⋯-Menü).

let rackDeskGrabX = 0;

// Höhe der Bodenplatte in der Zeichnung (die Kopfzeile des Bodens ist seine Platte).
function rackShelfPlatePx() {
  return rackCompactEnabled() ? 12 : 18;
}

// Lage eines Tischgeräts in px (oben, Höhe) und Anteilen (links, Breite) für die gezeigte Seite.
function rackDeskBox(desk, shelf, side) {
  const SH = window.dokuRackShelf;
  const u = rackUnitPx();
  const shelfTop = (shelf.position_u - 1) * u;
  const shelfH = shelf.height_u * u - 1;
  const plate = rackShelfPlatePx();
  const room = Math.max(10, shelfH - plate);
  const g = SH.shelfGeometry(shelf);
  const dims = SH.deskDims(desk);
  const share = g.clearMm > 0 ? Math.min(1, (dims.h || g.clearMm * 0.6) / g.clearMm) : 1;
  const height = Math.max(14, Math.round(room * share));
  const box = SH.deskBox(desk, shelf, side);
  return { top: shelfTop + shelfH - plate - height, height, left: box.left.toFixed(4), width: box.width.toFixed(4) };
}

// Mindestbreite des Schranks, damit die Ports der Tischgeräte bedienbar bleiben.
function rackShelfMinWidth(devices, layouts, side) {
  const SH = window.dokuRackShelf;
  const LIB = window.dokuRackLibrary;
  let need = 0;
  for (const d of devices) {
    if (!SH.isDesk(d)) continue;
    const layout = layouts.get(d.id);
    const shelf = devices.find((s) => s.id === d.shelf_id);
    if (!layout || !shelf) continue;
    const share = SH.deskBox(d, shelf, side).width || 1;
    const placed = layout.ports.filter((pl) => pl.rackFace === side);
    const px = 12 + LIB.layoutMinWidth(placed, rackCompactEnabled() ? 14 : 18);
    need = Math.max(need, Math.min(1400, px / share));
  }
  return Math.ceil(need);
}

// Alle Tischgeräte des Schranks, auf beiden Ansichten voll gezeichnet (von hinten ihre Rückseite).
function rackDeskDevicesHtml(rack, devices, connections, { layouts, side, facing, simple }) {
  const SH = window.dokuRackShelf;
  const byShelf = SH.devicesByShelf(devices);
  let html = "";
  for (const [shelfId, desks] of byShelf) {
    const shelf = devices.find((d) => d.id === shelfId);
    if (!shelf) continue;
    for (const d of desks) {
      html += renderDevice(d, connections, rack, false, {
        ports: facing(d), layout: layouts.get(d.id), face: side, simple, desk: rackDeskBox(d, shelf, side),
      });
    }
  }
  return html;
}

async function rackDeskDrop(ev, rack, devices, device, rackBody) {
  const SH = window.dokuRackShelf;
  const rect = rackBody.getBoundingClientRect();
  // Der Boden gilt auf seiner ganzen Höhe (Platte + Freiraum) samt halber HE Toleranz; trifft der Zeiger keinen, zählt
  // die Mitte des gezogenen Geräts (Zeiger minus Griffabstand plus halbe Höhe).
  const unit = rackUnitPx();
  const el = document.querySelector(`.device[data-device-id="${device.id}"]`);
  const boxMid = ev.clientY - rect.top - dragGrabOffsetPx + (el ? el.offsetHeight / 2 : 0);
  const shelf = SH.shelfForDrop(devices, ev.clientY - rect.top, unit, rackViewSide) || SH.shelfForDrop(devices, boxMid, unit, rackViewSide);
  if (!shelf) {
    stackDialog.warn("Tischgeräte stehen auf einem Fachboden – bitte auf einen Boden ziehen oder „Auf Fachboden umstellen …“ im ⋯-Menü nutzen.");
    return;
  }
  const g = SH.shelfGeometry(shelf, rack.depth_mm);
  const w = SH.deskDims(device).w || 0;
  const leftShare = (ev.clientX - rackDeskGrabX - rect.left) / rect.width;
  let x = Math.round((leftShare * g.widthMm) / 5) * 5;
  if (rackViewSide === "rear") x = g.widthMm - x - w;
  x = Math.max(0, Math.min(x, g.widthMm - w));
  if (shelf.id === device.shelf_id && x === device.shelf_x_mm) return;
  try {
    await api(`/api/devices/${device.id}`, { method: "PATCH", body: JSON.stringify({ name: device.name, shelf_id: shelf.id, shelf_x_mm: x }) });
    renderRackEditor(rack.id);
  } catch (err) {
    stackDialog.error(err.message);
  }
}

// „Auf Fachboden umstellen …": Boden wählen, Lage in mm (leer = erster freier Platz), Vorschau mit Zeichen.
function openDeskMoveDialog(device, rack, devices) {
  const SH = window.dokuRackShelf;
  const M = window.dokuRackModel;
  const shelves = devices.filter((d) => SH.isShelf(d)).sort((a, b) => a.position_u - b.position_u);
  openDialog(`
    <h2>Auf Fachboden umstellen</h2>
    <p class="muted">„${escapeHtml(device.name)}“ – ${escapeHtml(SH.placeText(device, devices.find((d) => d.id === device.shelf_id)))}</p>
    <form id="dm-form" class="form-grid" novalidate>
      <div class="field">
        <label for="dm-shelf">Fachboden</label>
        <select id="dm-shelf">${shelves
          .map((s) => `<option value="${s.id}"${s.id === device.shelf_id ? " selected" : ""}>${escapeHtml(s.name)} (HE ${s.position_u}, ${M.SIDE_LABELS[M.sideOf(s)]})</option>`)
          .join("")}</select>
      </div>
      <div class="field">
        <label for="dm-x">Lage (mm von links, Blick von vorn) <span class="muted">(leer = erster freier Platz)</span></label>
        <input id="dm-x" type="number" min="0" max="2000" step="1" value="${device.shelf_x_mm ?? ""}">
      </div>
      <p id="dm-preview" class="rack-qa-preview" role="status" aria-live="polite"></p>
      <div id="dm-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dm-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="dm-submit">Umstellen</button>
      </div>
    </form>
  `);
  const shelfSel = document.getElementById("dm-shelf");
  const xInput = document.getElementById("dm-x");
  const preview = document.getElementById("dm-preview");
  const submit = document.getElementById("dm-submit");
  function check() {
    const shelf = shelves.find((s) => s.id === Number(shelfSel.value));
    const others = devices.filter((d) => d.shelf_id === shelf.id && d.id !== device.id);
    const x = xInput.value.trim() === "" ? SH.nextFreeX(shelf, others, SH.deskDims(device).w, { rackDepthMm: rack.depth_mm }) : Number(xInput.value);
    const problem = x === null ? `Auf „${shelf.name}“ ist kein Platz mehr.` : SH.placementProblem({ ...device, shelf_x_mm: x }, shelf, others, rack.depth_mm);
    preview.textContent = problem ? `✕ ${problem}` : `✓ Passt: auf „${shelf.name}“, ${x} mm von links.`;
    preview.className = `rack-qa-preview st-text ${problem ? "st-crit" : "st-ok"}`;
    submit.disabled = !!problem;
    return problem ? null : { shelf, x };
  }
  shelfSel.addEventListener("change", check);
  xInput.addEventListener("input", check);
  document.getElementById("dm-cancel").addEventListener("click", closeDialog);
  document.getElementById("dm-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const ok = check();
    if (!ok) return;
    try {
      await api(`/api/devices/${device.id}`, { method: "PATCH", body: JSON.stringify({ name: device.name, shelf_id: ok.shelf.id, shelf_x_mm: ok.x }) });
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("dm-error")), err.message);
      return;
    }
    closeDialog();
    renderRackEditor(rack.id);
  });
  check();
  shelfSel.focus();
}
