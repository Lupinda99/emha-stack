// racks-shelf-ui.js — Fachböden und Tischgeräte in der Schrankansicht (2026-12-20).
//
// Klassisches Skript im globalen Bereich der App (wie app-racks.js). Regeln in racks-shelf.js
// (window.dokuRackShelf), dieselben prüft der Server vor dem Speichern.
//   - rackDeskHtml: ein Tischgerät über seinem Boden zeichnen (Lage und Breite als Anteil der Bodenbreite,
//     Höhe nach mm), in der Rückansicht gespiegelt; Ports wie bei jedem Gerät (racks-stage-ui.js).
//   - rackDeskDrop: Tischgerät per Ziehen auf einen Boden stellen (anderer Platz oder anderer Boden).
//   - openDeskMoveDialog: dasselbe per Tastatur/Dialog („Auf Fachboden umstellen …" im ⋯-Menü).

// Lage eines Tischgeräts: oben und Höhe in px, links und Breite als Anteil der Blende (für die gezeigte Seite).
function rackDeskBox(desk, shelf, m, u) {
  const SH = window.dokuRackShelf;
  const shelfTop = m.map.at(shelf.position_u) * u;
  const shelfH = shelf.height_u * u - 1;
  const plate = Math.max(3, Math.round(u * 0.1)); // Dicke der Bodenplatte
  const room = Math.max(6, shelfH - plate);
  const g = SH.shelfGeometry(shelf);
  const dims = SH.deskDims(desk);
  const share = g.clearMm > 0 ? Math.min(1, (dims.h || g.clearMm * 0.6) / g.clearMm) : 1;
  const height = Math.max(6, Math.round(room * share));
  const box = SH.deskBox(desk, shelf, m.side);
  return { top: shelfTop + shelfH - plate - height, height, left: Number(box.left.toFixed(4)), width: Number(box.width.toFixed(4)) };
}

// Ein Tischgerät, von hinten mit seiner Rückseite. ghost = sein Boden sitzt auf der anderen Seite: angedeutet und hinter allem, was hier
// eingebaut ist, wie jedes Gerät der anderen Seite.
function rackDeskHtml(m, desk, geo, { ghost = false } = {}) {
  const shelf = m.devices.find((d) => d.id === desk.shelf_id);
  return shelf ? rackDeviceHtml(m, desk, geo, { ghost, desk: rackDeskBox(desk, shelf, m, geo.u) }) : "";
}

// Tischgerät auf einen Boden fallen lassen: der Zeiger ist die Mitte des Geräts (gegriffen wird sein Schild neben dem Schrank).
async function rackDeskDrop(ev, m, device, rackBody, u) {
  const SH = window.dokuRackShelf;
  const rect = rackBody.getBoundingClientRect();
  const shelf = SH.shelfForDrop(m.devices, ev.clientY - rect.top, u, m.side);
  if (!shelf) {
    stackDialog.warn("Tischgeräte stehen auf einem Fachboden – bitte auf einen Boden ziehen oder „Auf Fachboden umstellen …“ im ⋯-Menü nutzen.");
    return;
  }
  const g = SH.shelfGeometry(shelf, m.rack.depth_mm);
  const w = SH.deskDims(device).w || 0;
  let x = Math.round((((ev.clientX - rect.left) / rect.width) * g.widthMm - w / 2) / 5) * 5;
  if (m.side === "rear") x = g.widthMm - x - w;
  x = Math.max(0, Math.min(x, g.widthMm - w));
  if (shelf.id === device.shelf_id && x === device.shelf_x_mm) return;
  try {
    const res = await api(`/api/devices/${device.id}`, { method: "PATCH", body: JSON.stringify({ name: device.name, shelf_id: shelf.id, shelf_x_mm: x }) });
    rackPlanMoved(device, res.device);
    await rackReload();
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
          .map((s) => `<option value="${s.id}"${s.id === device.shelf_id ? " selected" : ""}>${escapeHtml(s.name)} (HE ${s.position_u}, ${M.SIDE_LABELS[M.sideOf(s)]}${s.planned ? ", geplant" : ""})</option>`)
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
      const res = await api(`/api/devices/${device.id}`, { method: "PATCH", body: JSON.stringify({ name: device.name, shelf_id: ok.shelf.id, shelf_x_mm: ok.x }) });
      rackPlanMoved(device, res.device);
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("dm-error")), err.message);
      return;
    }
    closeDialog();
    rackReload();
  });
  check();
  shelfSel.focus();
}
