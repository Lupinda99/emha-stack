// racks-quickadd-ui.js — Dialog „Gerät einbauen" am Zielplatz (Schrank Stufe 1, 2026-12-19).
//
// Klassisches Skript im globalen Bereich der App (wie app-racks.js). Rechenteil in
// racks-quickadd.js (window.dokuRackQuickAdd), Regeln in racks-model.js (window.dokuRackModel).
// Aufruf aus app-racks.js: freie HE angeklickt oder mit Enter gewählt → openRackQuickAdd(...).
// Bedienbar ohne Maus: das Suchfeld hat den Fokus, Enter nimmt den ersten Treffer, Tab erreicht
// jeden Treffer und jedes Feld, die Vorschau meldet sich über role="status".

async function openRackQuickAdd(rack, devices, { positionU, side, onDone }) {
  const Q = window.dokuRackQuickAdd;
  const M = window.dokuRackModel;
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
    renderHits();
    updatePreview();
  }

  function current() {
    return {
      positionU: parseInt(posInput.value, 10),
      heightU: parseInt(heightInput.value, 10),
      side: sideSelect.value === "rear" ? "rear" : "front",
    };
  }

  function updatePreview() {
    const c = current();
    document.getElementById("qa-target").textContent = `Ziel: HE ${Number.isInteger(c.positionU) ? c.positionU : "?"}, ${M.SIDE_LABELS[c.side]}`;
    if (!chosen) {
      preview.textContent = "Erst ein Gerät wählen.";
      preview.className = "rack-qa-preview";
      submit.disabled = true;
      windowEl.innerHTML = "";
      return;
    }
    const cand = { ...chosen, height_u: c.heightU };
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
  [nameInput, posInput, heightInput].forEach((el) => el.addEventListener("input", updatePreview));
  [typeSelect, sideSelect].forEach((el) => el.addEventListener("change", updatePreview));
  document.getElementById("qa-cancel").addEventListener("click", closeDialog);
  document.getElementById("qa-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!chosen || submit.disabled) return;
    const c = current();
    try {
      await api(`/api/racks/${rack.id}/devices`, {
        method: "POST",
        body: JSON.stringify(Q.requestBody(chosen, { name: nameInput.value, type: typeSelect.value, positionU: c.positionU, heightU: c.heightU, side: c.side })),
      });
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("qa-error")), err.message);
      return;
    }
    closeDialog();
    if (onDone) onDone(c.side);
  });

  renderHits();
  updatePreview();
  search.focus();
}
