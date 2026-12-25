// racks-quickadd-ui.js — Dialog „Gerät einbauen" am Zielplatz (Schrank Stufe 1, 2026-12-19).
//
// Klassisches Skript im globalen Bereich der App (wie app-racks.js). Rechenteil in
// racks-quickadd.js (window.dokuRackQuickAdd), Regeln in racks-model.js (window.dokuRackModel).
// Aufruf aus app-racks.js: freie HE angeklickt oder mit Enter gewählt → openRackQuickAdd(...).
// `swap` (Gerät tauschen, racks-swap-ui.js): { device, mounted, onChoose(target) } – derselbe Dialog wählt das neue Gerät, statt
// einzubauen gibt er dessen Angaben weiter. `devices` enthält das alte dann nicht, sein Platz zählt also als frei.
// Bedienbar ohne Maus: das Suchfeld hat den Fokus, Enter nimmt den ersten Treffer, Tab erreicht
// jeden Treffer und jedes Feld, die Vorschau meldet sich über role="status".

async function openRackQuickAdd(rack, devices, { positionU, side, onDone, shelfId = null, swap = null }) {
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
  const L = window.dokuRackLibrary;
  let sources = { templates: [], inventory: [], library: window.dokuRackLibrary.OFFERED };
  let loadError = "";
  try {
    sources = { ...(await api(`/api/racks/${rack.id}/quick-add`)), library: window.dokuRackLibrary.OFFERED };
  } catch (err) {
    loadError = err.message;
  }
  if (swap) {
    // Ein Fachboden hat keine Anschlüsse und ersetzt kein Gerät.
    const fits = (model) => !L.isShelfModel(model);
    sources = { ...sources, mounted: swap.mounted, library: sources.library.filter(fits), templates: sources.templates.filter((t) => fits(L.findModel(t.library_model))) };
  }
  let chosen = null;

  openDialog(`
    <h2>${swap ? `„${escapeHtml(swap.device.name)}“ tauschen` : "Gerät einbauen"}</h2>
    ${swap ? `<p class="muted">Schritt 1 von 2: Welches Gerät kommt an seine Stelle? Danach ordnest du die Anschlüsse zu.</p>` : ""}
    <p class="muted" id="qa-target">Ziel: HE ${positionU}, ${M.SIDE_LABELS[side]}</p>
    <form id="qa-form" novalidate>
      <div class="field">
        <label for="qa-search">Vorlage, Inventargerät oder neuer Name</label>
        <input id="qa-search" type="search" autocomplete="off" placeholder="z.B. Switch" aria-describedby="qa-search-hint" aria-controls="qa-results">
        <span class="hint" id="qa-search-hint">Sucht in den Inventargeräten dieses Kunden, die noch in keinem Schrank stecken, in den Gerätevorlagen, in der Modellbibliothek und im Modellkatalog. Enter nimmt den ersten Treffer.</span>
      </div>
      ${loadError ? `<p class="field-error">Vorlagen und Inventar konnten nicht geladen werden: ${escapeHtml(loadError)} Ein neues Gerät lässt sich trotzdem anlegen.</p>` : ""}
      ${rackLibraryFilterHtml("qa-f", { withOwn: true })}
      <div id="qa-results" class="list rack-qa-results" aria-label="Treffer"></div>
      <p class="hint" id="qa-more" role="status" aria-live="polite"></p>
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
          ${swap ? `<div class="field qa-swap-ports" hidden>
            <label for="qa-model">Modell aus der Bibliothek <span class="muted">(optional)</span></label>
            <select id="qa-model"><option value="">— keins, Anschlüsse von Hand —</option>${[true, false]
              .map((same) => [same ? `Wie das alte: ${TYPE_LABELS[swap.device.type] || swap.device.type}` : "Weitere", L.OFFERED.filter((m) => (m.type === swap.device.type) === same)])
              .filter(([, list]) => list.length)
              .map(([label, list]) => `<optgroup label="${escapeHtml(label)}">${list.map((m) => `<option value="${m.id}">${escapeHtml(m.name)}</option>`).join("")}</optgroup>`).join("")}</select>
            ${rackCatalogPickHtml("qa")}
          </div>
          ${[["rj45", "Ports (RJ45)", 512, "port_count"], ["sfp", "SFP-Ports", 64, "sfp_port_count"], ["power", "Stromanschlüsse", 96, "power_port_count"]]
            .map(([k, label, max, field]) => `<div class="field qa-swap-ports" hidden><label for="qa-n-${k}">${label}</label><input id="qa-n-${k}" type="number" min="0" max="${max}" step="1" data-count="${field}" value="${swap.device[field] || 0}"></div>`).join("")}
          <div class="field qa-swap-ports" hidden><label class="check"><input type="checkbox" id="qa-poe"${swap.device.poe ? " checked" : ""}> Liefert PoE</label></div>` : ""}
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
      ${swap ? "" : rackPlanDeviceFieldsHtml("qa", null)}
      <p id="qa-preview" class="rack-qa-preview" role="status" aria-live="polite"></p>
      <div id="qa-window" class="rack-qa-window" aria-hidden="true"></div>
      <div id="qa-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="qa-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="qa-submit" disabled>${swap ? "Weiter: Anschlüsse zuordnen" : "Einbauen"}</button>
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
  const more = document.getElementById("qa-more");
  let hits = [];
  // Modellkatalog: seine Treffer kommen beim Tippen nach und stehen hinter allem Eigenen (racks-catalog-ui.js).
  const catalog = createRackCatalogSearch(renderHits);
  let searching = false;
  let enterWaits = false;

  function renderHits() {
    if (!results.isConnected) return;
    const q = search.value.trim();
    const filter = rackLibraryFilterValue("qa-f");
    const found = catalog.ask({ q, ...filter });
    searching = found.state === "loading";
    const focused = results.contains(document.activeElement) ? document.activeElement.dataset.key : "";
    hits = Q.candidates({ ...sources, catalog: found.models }, q, 60, filter);
    // Verdeckt der Filter, was gesucht wird (ein NAS steht nicht unter „Server“), steht das da – ein Klick sucht überall.
    const hidden = q && !hits.length && !searching && (filter.category || filter.vendor) ? Q.candidates(sources, q, 60).length + found.elsewhere : 0;
    // Ein eigener Name ist immer möglich — als letzter Treffer, damit Enter zuerst Vorhandenes nimmt.
    if (q && !hits.some((h) => h.name.toLowerCase() === q.toLowerCase())) hits.push(Q.manualCandidate(q));
    const wider = hidden ? `<button type="button" class="list-row rack-qa-hit" data-wider>
        <span class="name">In allen Arten und Herstellern suchen</span>
        <span class="meta">Mit diesem Filter nichts gefunden, sonst ${hidden === 1 ? "ein" : hidden} Treffer</span>
      </button>` : "";
    results.innerHTML = hits.length
      ? wider + hits
          .map(
            (h, i) => `<button type="button" class="list-row rack-qa-hit${chosen && chosen.key === h.key ? " is-selected" : ""}" data-hit="${i}" data-key="${escapeHtml(h.key)}" aria-pressed="${chosen && chosen.key === h.key ? "true" : "false"}">
              <span class="name">${escapeHtml(h.name)}</span>
              <span class="meta">${escapeHtml(h.sub)}</span>
            </button>`
          )
          .join("")
      : searching ? "" : `<p class="muted">Nichts gefunden — Filter lockern oder einen Namen für ein neues Gerät tippen.</p>`;
    more.innerHTML = rackCatalogNoteHtml(found, filter);
    // Die Katalogtreffer zeichnen die Liste neu: wer schon mit den Pfeiltasten darin war, bleibt auf seinem Treffer.
    const again = focused && [...results.querySelectorAll("[data-key]")].find((el) => el.dataset.key === focused);
    if (again) again.focus();
    if (enterWaits && !searching) {
      enterWaits = false;
      if (found.state === "done") takeFirst();
    }
  }

  function takeFirst() {
    if (!hits[0]) return;
    choose(hits[0]);
    nameInput.focus();
  }

  // Beim Tausch ohne Bibliotheksmodell (Inventar, freier Name): so viele Anschlüsse wie am alten Gerät, änderbar.
  const ownPorts = (hit) => !!swap && !!hit && (hit.kind === "inventory" || hit.kind === "manual");
  function syncOwnPorts() {
    if (!ownPorts(chosen)) return;
    const m = L.findModel(document.getElementById("qa-model").value);
    const counts = m ? L.modelCounts(m) : null;
    document.querySelectorAll("[data-count]").forEach((el) => {
      el.disabled = !!m;
      if (counts) el.value = counts[el.dataset.count];
      chosen[el.dataset.count] = Math.max(0, parseInt(el.value, 10) || 0);
    });
    // Ohne Modell stehen Anschlüsse und PoE zum Ändern da; Leistung und Tiefe des alten Geräts wären geraten und bleiben leer.
    const poe = document.getElementById("qa-poe");
    poe.disabled = !!m;
    if (m) poe.checked = !!m.poe;
    Object.assign(chosen, { library_model: m ? m.id : null, poe: poe.checked, depth_mm: m ? m.depth_mm : null, power_w: m ? m.power_w : null, mount: m ? m.mount || "rack" : "rack", dims: m ? m.dims || null : null });
    if (m) heightInput.value = m.height_u;
  }

  function choose(hit) {
    chosen = ownPorts(hit) ? { ...hit } : hit;
    choice.hidden = hit.kind === "mounted";
    document.querySelectorAll(".qa-swap-ports").forEach((el) => (el.hidden = !ownPorts(hit)));
    if (hit.kind === "mounted") {
      renderHits();
      return updatePreview();
    }
    document.getElementById("qa-choice-legend").textContent = `Auswahl: ${hit.sub}`;
    // Ein Ersatzgerät heißt meist wie das alte; ein Gerät aus dem Inventar bringt seinen Namen mit. Heißt das alte nur wie sein Modell,
    // gilt der Name des neuen.
    const oldModel = swap ? L.findModel(swap.device.library_model) : null;
    const keepName = swap && (hit.kind === "library" || hit.kind === "template") && !(oldModel && oldModel.name === swap.device.name);
    nameInput.value = keepName ? swap.device.name : hit.name;
    typeSelect.value = hit.type;
    heightInput.value = (ownPorts(hit) && swap.device.height_u) || hit.height_u || 1;
    if (ownPorts(hit)) {
      typeSelect.value = swap.device.type;
      syncOwnPorts();
    }
    wInput.value = hit.dims ? Math.round(hit.dims.w) : "";
    hInput.value = hit.dims ? Math.round(hit.dims.h) : "";
    // Tischgerät gegen Tischgerät: dieselbe Stelle auf dem Boden; Maße des alten, wenn das neue keine mitbringt.
    if (swap && window.dokuRackShelf.isDesk(swap.device)) {
      const old = window.dokuRackShelf.deskDims(swap.device);
      xInput.value = swap.device.shelf_x_mm ?? "";
      if (!hit.dims || hit.dims.guess) {
        wInput.value = Math.round(old.w) || "";
        hInput.value = Math.round(old.h) || "";
      }
    }
    // Reines Tischgerät: Platz auf einen Boden umstellen (vorhandener Boden zuerst, sonst neuer).
    if (Q.standsOnShelf(hit) && placeSelect.value === "rack") placeSelect.value = shelves.length ? `shelf:${shelves[0].id}` : "new";
    if (!Q.canStand(hit) && hit.kind === "library" && placeSelect.value !== "rack") placeSelect.value = "rack";
    renderHits();
    updatePreview();
    // Ist das neue Tischgerät breiter und passt an der alten Stelle nicht, zählt der erste freie Platz auf dem Boden.
    if (swap && submit.disabled && xInput.value !== "") {
      xInput.value = "";
      updatePreview();
    }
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
    if (chosen && chosen.kind === "mounted") {
      document.getElementById("qa-target").textContent = `Ziel: „${chosen.name}“ bleibt, wo es steckt (HE ${chosen.position_u})`;
      preview.textContent = `✓ Die Kabel wandern auf freie Anschlüsse von „${chosen.name}“, danach kommt „${swap.device.name}“ in den Papierkorb.`;
      preview.className = "rack-qa-preview st-text st-ok";
      submit.disabled = false;
      windowEl.innerHTML = "";
      return;
    }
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
      const guessed = chosen.dims && chosen.dims.guess && num(wInput) === chosen.dims.w && num(hInput) === chosen.dims.h;
      preview.textContent = `${dp.fits ? "✓" : "✕"} ${dp.message}${guessed ? " Breite und Höhe sind geschätzt, der Katalog kennt sie nicht." : ""}`;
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
    if (ev.target.closest("[data-wider]")) {
      ["qa-f-cat", "qa-f-vendor"].forEach((id) => (document.getElementById(id).value = ""));
      renderHits();
      return search.focus();
    }
    const btn = ev.target.closest("[data-hit]");
    if (btn) choose(hits[Number(btn.dataset.hit)]);
  });
  search.addEventListener("input", () => {
    enterWaits = false;
    renderHits();
  });
  more.addEventListener("click", (ev) => ev.target.closest("[data-catalog-retry]") && catalog.retry());
  ["qa-f-cat", "qa-f-vendor"].forEach((id) => document.getElementById(id).addEventListener("change", renderHits));
  search.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      // Nichts Eigenes gefunden und der Katalog sucht noch: seine Antwort abwarten, sonst nähme Enter den nackten Namen.
      if (searching && (!hits[0] || hits[0].kind === "manual")) enterWaits = true;
      else takeFirst();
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
  document.querySelectorAll("#qa-model, #qa-poe, [data-count]").forEach((el) => el.addEventListener("input", () => {
    syncOwnPorts();
    updatePreview();
  }));
  wireRackPlanDeviceFields("qa");
  // Wer nur plant, baut noch nichts ein: der Knopf sagt es.
  document.querySelector('[data-plan-fields="qa"] [name="planned"]')?.addEventListener("change", (ev) => {
    submit.textContent = ev.target.checked ? "Vormerken" : "Einbauen";
  });
  if (swap) wireRackCatalogPick("qa", document.getElementById("qa-model"));
  document.getElementById("qa-cancel").addEventListener("click", closeDialog);
  document.getElementById("qa-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!chosen || submit.disabled) return;
    if (chosen.kind === "mounted") return swap.onChoose({ device_id: chosen.id });
    const c = current();
    const chosenDesk = { ...chosen, width_mm: num(wInput), height_mm: num(hInput) };
    const place = { name: nameInput.value, type: typeSelect.value, positionU: c.positionU, heightU: c.heightU, side: c.side, shelfId: c.shelf ? c.shelf.id : null, shelfX: c.x };
    if (c.place === "new") {
      // Neuer Boden + Gerät in EINER Anfrage (eine Transaktion auf dem Server): scheitert das Gerät, entsteht kein leerer Boden.
      const dp = Q.deskPreviewAt(chosenDesk, { devices, rackHeight: rack.height_u, rackDepth: rack.depth_mm, side: c.side, positionU: c.positionU, x: c.x });
      place.newShelf = Q.newShelfBody({ positionU: c.positionU, heightU: dp.shelfU || 1, side: c.side });
    }
    const body = Q.requestBody(chosenDesk, place);
    if (swap) return swap.onChoose(body);
    Object.assign(body, rackPlanDeviceValues(new FormData(ev.target)));
    try {
      await api(`/api/racks/${rack.id}/devices`, { method: "POST", body: JSON.stringify(body) });
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("qa-error")), err.message);
      return;
    }
    closeDialog();
    if (onDone) onDone(c.side);
  });

  if (swap) {
    // Ein Switch wird meist durch einen Switch ersetzt: die Liste beginnt mit derselben Art, „Alle Arten“ bleibt wählbar.
    const cat = document.getElementById("qa-f-cat");
    const model = L.findModel(swap.device.library_model);
    const same = model ? model.category : Q.categoryOf(swap.device.type, swap.device.name);
    if ([...cat.options].some((o) => o.value === same)) cat.value = same;
  }
  renderHits();
  updatePreview();
  search.focus();
  loadRackCatalogInfo().then((info) => {
    rackCatalogFillFilter("qa-f", info);
    renderHits();
  }, () => {});
}
