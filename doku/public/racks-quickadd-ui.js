// racks-quickadd-ui.js — Dialog „Gerät einbauen" am Zielplatz (Schrank Stufe 1, 2026-12-19).
//
// Klassisches Skript im globalen Bereich der App (wie app-racks.js). Rechenteil in
// racks-quickadd.js (window.dokuRackQuickAdd), Regeln in racks-model.js (window.dokuRackModel).
// Aufruf aus app-racks.js: freie HE angeklickt oder mit Enter gewählt → openRackQuickAdd(...).
// Bedienbar ohne Maus: das Suchfeld hat den Fokus, Enter nimmt den ersten Treffer, Tab erreicht
// jeden Treffer und jedes Feld, die Vorschau meldet sich über role="status".

async function openRackQuickAdd(rack, devices, { positionU, side, onDone, shelfId = null }) {
  const Q = window.dokuRackQuickAdd;
  const M = window.dokuRackModel;
  const SH = window.dokuRackShelf;
  // Fachböden (2026-12-20): ein Tischgerät kommt auf einen vorhandenen Boden oder auf einen neuen, der im
  // selben Schritt an der gewählten HE angelegt wird.
  const shelves = devices.filter((d) => SH.isShelf(d)).sort((a, b) => a.position_u - b.position_u);
  const presetShelf = shelfId ? shelves.find((d) => d.id === shelfId) : null;
  if (presetShelf) {
    positionU = presetShelf.position_u;
    side = M.sideOf(presetShelf);
  }
  const placeOptions = [
    `<option value="rack">In den Schrank einbauen (HE)</option>`,
    ...shelves.map((d) => `<option value="shelf:${d.id}"${presetShelf && presetShelf.id === d.id ? " selected" : ""}>Auf Fachboden „${escapeHtml(d.name)}“ (HE ${d.position_u}, ${M.SIDE_LABELS[M.sideOf(d)]})</option>`),
    `<option value="new">Auf einen neuen Fachboden ab dieser HE</option>`,
  ].join("");
  let sources = { templates: [], inventory: [], library: window.dokuRackLibrary.MODELS };
  let loadError = "";
  try {
    sources = { ...(await api(`/api/racks/${rack.id}/quick-add`)), library: window.dokuRackLibrary.MODELS };
  } catch (err) {
    loadError = err.message;
  }
  let chosen = null;

  openDialog(`
    <h2>Gerät einbauen</h2>
    <p class="muted" id="qa-target">Ziel: HE ${positionU}, ${M.SIDE_LABELS[side]}</p>
    <form id="qa-form" novalidate>
      <div class="field">
        <label for="qa-search">Vorlage, Inventargerät oder neuer Name</label>
        <input id="qa-search" type="search" autocomplete="off" placeholder="z.B. Switch" aria-describedby="qa-search-hint" aria-controls="qa-results">
        <span class="hint" id="qa-search-hint">Sucht in den Inventargeräten dieses Kunden, die noch in keinem Schrank stecken, in den Gerätevorlagen und in der Modellbibliothek. Enter nimmt den ersten Treffer.</span>
      </div>
      ${loadError ? `<p class="field-error">Vorlagen und Inventar konnten nicht geladen werden: ${escapeHtml(loadError)} Ein neues Gerät lässt sich trotzdem anlegen.</p>` : ""}
      ${rackLibraryFilterHtml("qa-f", { withOwn: true })}
      <div id="qa-results" class="list rack-qa-results" aria-label="Treffer"></div>
      <fieldset id="qa-choice" class="fieldset-plain" hidden>
        <legend id="qa-choice-legend">Auswahl</legend>
        <div class="form-grid">
          <div class="field">
            <label for="qa-name">Name</label>
            <input id="qa-name" name="name" type="text" required>
          </div>
          <div class="field">
            <label for="qa-type">Typ</label>
            <select id="qa-type" name="type">${typeOptions("other")}</select>
          </div>
          <div class="field">
            <label for="qa-place">Platz</label>
            <select id="qa-place" name="place" aria-describedby="qa-place-hint">${placeOptions}</select>
            <span class="hint" id="qa-place-hint">Tischgeräte (FRITZ!Box, kleine NAS, Tower-USV) stehen auf einem Fachboden und belegen keine eigene HE.</span>
          </div>
          <div class="field qa-desk-field" hidden>
            <label for="qa-x">Lage auf dem Boden (mm von links) <span class="muted">(leer = erster freier Platz)</span></label>
            <input id="qa-x" name="shelf_x_mm" type="number" min="0" max="2000" step="1">
          </div>
          <div class="field qa-desk-field" hidden>
            <label for="qa-w">Breite (mm)</label>
            <input id="qa-w" name="width_mm" type="number" min="10" max="2000" step="1">
          </div>
          <div class="field qa-desk-field" hidden>
            <label for="qa-h">Gerätehöhe (mm)</label>
            <input id="qa-h" name="height_mm" type="number" min="5" max="2000" step="1">
          </div>
          <div class="field">
            <label for="qa-position">Position (HE, von oben)</label>
            <input id="qa-position" name="position_u" type="number" min="1" max="${rack.height_u}" value="${positionU}" required>
          </div>
          <div class="field">
            <label for="qa-height">Höhe (HE)</label>
            <input id="qa-height" name="height_u" type="number" min="1" max="${rack.height_u}" value="1" required>
          </div>
          <div class="field">
            <label for="qa-side">Einbauseite</label>
            <select id="qa-side" name="mount_side">
              <option value="front" ${side === "front" ? "selected" : ""}>vorn</option>
              <option value="rear" ${side === "rear" ? "selected" : ""}>hinten</option>
            </select>
          </div>
        </div>
      </fieldset>
      <p id="qa-preview" class="rack-qa-preview" role="status" aria-live="polite"></p>
      <div id="qa-window" class="rack-qa-window" aria-hidden="true"></div>
      <div id="qa-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="qa-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="qa-submit" disabled>Einbauen</button>
      </div>
    </form>
  `);

  const search = document.getElementById("qa-search");
  const results = document.getElementById("qa-results");
  const choice = document.getElementById("qa-choice");
  const nameInput = document.getElementById("qa-name");
  const typeSelect = document.getElementById("qa-type");
  const posInput = document.getElementById("qa-position");
  const heightInput = document.getElementById("qa-height");
  const sideSelect = document.getElementById("qa-side");
  const placeSelect = document.getElementById("qa-place");
  const xInput = document.getElementById("qa-x");
  const wInput = document.getElementById("qa-w");
  const hInput = document.getElementById("qa-h");
  const num = (el) => (el.value.trim() === "" ? null : parseInt(el.value, 10));
  const preview = document.getElementById("qa-preview");
  const windowEl = document.getElementById("qa-window");
  const submit = document.getElementById("qa-submit");
  let hits = [];

  function renderHits() {
    const q = search.value.trim();
    hits = Q.candidates(sources, q, 60, rackLibraryFilterValue("qa-f"));
    // Ein eigener Name ist immer möglich — als letzter Treffer, damit Enter zuerst Vorhandenes nimmt.
    if (q && !hits.some((h) => h.name.toLowerCase() === q.toLowerCase())) hits.push(Q.manualCandidate(q));
    results.innerHTML = hits.length
      ? hits
          .map(
            (h, i) => `<button type="button" class="list-row rack-qa-hit${chosen && chosen.key === h.key ? " is-selected" : ""}" data-hit="${i}" aria-pressed="${chosen && chosen.key === h.key ? "true" : "false"}">
              <span class="name">${escapeHtml(h.name)}</span>
              <span class="meta">${escapeHtml(h.sub)}</span>
            </button>`
          )
          .join("")
      : `<p class="muted">Nichts gefunden — Filter lockern oder einen Namen für ein neues Gerät tippen.</p>`;
  }

  function choose(hit) {
    chosen = hit;
    choice.hidden = false;
    document.getElementById("qa-choice-legend").textContent = `Auswahl: ${hit.sub}`;
    nameInput.value = hit.name;
    typeSelect.value = hit.type;
    heightInput.value = hit.height_u || 1;
    wInput.value = hit.dims ? Math.round(hit.dims.w) : "";
    hInput.value = hit.dims ? Math.round(hit.dims.h) : "";
    // Reines Tischgerät: Platz auf einen Boden umstellen (vorhandener Boden zuerst, sonst neuer).
    if (Q.standsOnShelf(hit) && placeSelect.value === "rack") placeSelect.value = shelves.length ? `shelf:${shelves[0].id}` : "new";
    if (!Q.canStand(hit) && hit.kind === "library" && placeSelect.value !== "rack") placeSelect.value = "rack";
    renderHits();
    updatePreview();
  }

  function current() {
    const place = placeSelect.value;
    const shelf = place.startsWith("shelf:") ? shelves.find((d) => d.id === Number(place.slice(6))) : null;
    return {
      positionU: shelf ? shelf.position_u : parseInt(posInput.value, 10),
      heightU: parseInt(heightInput.value, 10),
      side: shelf ? M.sideOf(shelf) : sideSelect.value === "rear" ? "rear" : "front",
      place: shelf ? "shelf" : place === "new" ? "new" : "rack",
      shelf,
      x: num(xInput),
    };
  }

  function syncPlaceFields(c) {
    const onShelf = c.place !== "rack";
    document.querySelectorAll(".qa-desk-field").forEach((el) => (el.hidden = !onShelf));
    heightInput.closest(".field").hidden = onShelf;
    posInput.disabled = c.place === "shelf";
    sideSelect.disabled = c.place === "shelf";
  }

  function updatePreview() {
    const c = current();
    syncPlaceFields(c);
    document.getElementById("qa-target").textContent = c.shelf
      ? `Ziel: Fachboden „${c.shelf.name}“ (HE ${c.shelf.position_u}, ${M.SIDE_LABELS[c.side]})`
      : `Ziel: HE ${Number.isInteger(c.positionU) ? c.positionU : "?"}, ${M.SIDE_LABELS[c.side]}${c.place === "new" ? ", neuer Fachboden" : ""}`;
    if (!chosen) {
      preview.textContent = "Erst ein Gerät wählen.";
      preview.className = "rack-qa-preview";
      submit.disabled = true;
      windowEl.innerHTML = "";
      return;
    }
    const cand = { ...chosen, height_u: c.heightU };
    if (c.place !== "rack" && chosen.kind === "library" && !Q.canStand(chosen)) {
      preview.textContent = `✕ „${chosen.name}“ ist ein 19-Zoll-Gerät und wird in den Schrank eingebaut.`;
      preview.className = "rack-qa-preview st-text st-crit";
      submit.disabled = true;
      windowEl.innerHTML = "";
      return;
    }
    if (c.place === "rack" && Q.standsOnShelf(chosen)) {
      preview.textContent = `✕ „${chosen.name}“ ist ein Tischgerät – bitte einen Fachboden als Platz wählen.`;
      preview.className = "rack-qa-preview st-text st-crit";
      submit.disabled = true;
      windowEl.innerHTML = "";
      return;
    }
    if (c.place !== "rack") {
      const dp = Q.deskPreviewAt({ ...chosen, name: nameInput.value || chosen.name, width_mm: num(wInput), height_mm: num(hInput) }, { devices, rackHeight: rack.height_u, rackDepth: rack.depth_mm, side: c.side, shelf: c.shelf, positionU: c.positionU, x: c.x });
      preview.textContent = `${dp.fits ? "✓" : "✕"} ${dp.message}`;
      preview.className = `rack-qa-preview st-text ${dp.fits ? "st-ok" : "st-crit"}`;
      submit.disabled = !dp.fits || !nameInput.value.trim();
      windowEl.innerHTML = "";
      return;
    }
    const p = Q.previewAt(cand, { devices, rackHeight: rack.height_u, rackDepth: rack.depth_mm, side: c.side, positionU: c.positionU, heightU: c.heightU });
    preview.textContent = `${p.fits ? "✓" : "✕"} ${p.message}`;
    preview.className = `rack-qa-preview st-text ${p.fits ? "st-ok" : "st-crit"}`;
    submit.disabled = !p.fits || !nameInput.value.trim();
    const rows = Q.previewRows(devices, { side: c.side, positionU: c.positionU, heightU: c.heightU || 1, rackHeight: rack.height_u });
    const otherLabel = c.side === "front" ? "hinten" : "vorn";
    windowEl.innerHTML = rows
      .map((r) => {
        const cls = ["rack-qa-u", r.target ? "is-target" : "", r.clash ? "is-clash" : ""].filter(Boolean).join(" ");
        const what = r.target
          ? `${r.clash ? "✕" : "✓"} ${escapeHtml(nameInput.value || chosen.name)}${r.clash ? ` — belegt von ${escapeHtml(r.here)}` : ""}`
          : r.here ? escapeHtml(r.here) : `<span class="muted">frei</span>`;
        return `<div class="${cls}"><span class="rack-qa-nr">HE ${r.u}</span><span>${what}</span>${
          r.other ? `<span class="muted">${otherLabel}: ${escapeHtml(r.other)}</span>` : "<span></span>"
        }</div>`;
      })
      .join("");
  }

  results.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-hit]");
    if (btn) choose(hits[Number(btn.dataset.hit)]);
  });
  search.addEventListener("input", renderHits);
  ["qa-f-cat", "qa-f-vendor"].forEach((id) => document.getElementById(id).addEventListener("change", renderHits));
  search.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      if (hits[0]) {
        choose(hits[0]);
        nameInput.focus();
      }
    } else if (ev.key === "ArrowDown") {
      const first = results.querySelector("[data-hit]");
      if (first) {
        ev.preventDefault();
        first.focus();
      }
    }
  });
  results.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
    const all = [...results.querySelectorAll("[data-hit]")];
    const i = all.indexOf(document.activeElement);
    if (i < 0) return;
    ev.preventDefault();
    if (ev.key === "ArrowUp" && i === 0) search.focus();
    else all[Math.max(0, Math.min(all.length - 1, i + (ev.key === "ArrowDown" ? 1 : -1)))].focus();
  });
  [nameInput, posInput, heightInput, xInput, wInput, hInput].forEach((el) => el.addEventListener("input", updatePreview));
  [typeSelect, sideSelect, placeSelect].forEach((el) => el.addEventListener("change", updatePreview));
  document.getElementById("qa-cancel").addEventListener("click", closeDialog);
  document.getElementById("qa-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!chosen || submit.disabled) return;
    const c = current();
    let shelfIdToUse = c.shelf ? c.shelf.id : null;
    if (c.place === "new") {
      // Erst den Boden anlegen (Höhe nach dem Gerät), dann das Gerät daraufstellen.
      const dp = Q.deskPreviewAt({ ...chosen, width_mm: num(wInput), height_mm: num(hInput) }, { devices, rackHeight: rack.height_u, rackDepth: rack.depth_mm, side: c.side, positionU: c.positionU, x: c.x });
      try {
        const shelf = await api(`/api/racks/${rack.id}/devices`, {
          method: "POST",
          body: JSON.stringify(Q.shelfRequestBody({ positionU: c.positionU, heightU: dp.shelfU || 1, side: c.side })),
        });
        shelfIdToUse = shelf.device.id;
      } catch (err) {
        stackDialog.fieldError(errorScope(document.getElementById("qa-error")), `Fachboden: ${err.message}`);
        return;
      }
    }
    try {
      await api(`/api/racks/${rack.id}/devices`, {
        method: "POST",
        body: JSON.stringify(Q.requestBody({ ...chosen, width_mm: num(wInput), height_mm: num(hInput) }, { name: nameInput.value, type: typeSelect.value, positionU: c.positionU, heightU: c.heightU, side: c.side, shelfId: shelfIdToUse, shelfX: c.x })),
      });
    } catch (err) {
      const extra = c.place === "new" ? " Der neue Fachboden ist angelegt und steht leer im Schrank." : "";
      stackDialog.fieldError(errorScope(document.getElementById("qa-error")), err.message + extra);
      if (c.place === "new" && onDone) onDone(c.side);
      return;
    }
    closeDialog();
    if (onDone) onDone(c.side);
  });

  renderHits();
  updatePreview();
  search.focus();
}
