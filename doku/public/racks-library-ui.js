// racks-library-ui.js — Oberfläche zur Modellbibliothek (Schrank Stufe 2, 2026-12-19): Filterfelder
// (Art, Hersteller), Auswahl „Vorlage aus der Bibliothek", Modellfeld im Geräte-Dialog und die
// Port-Plätze in der 2D-Ansicht.
//
// Klassisches Skript im globalen Bereich der App. Rechenteil: racks-library.js
// (window.dokuRackLibrary), Suche: racks-quickadd.js (window.dokuRackQuickAdd).

// Filter nach Art und Hersteller. `p` = Präfix der Feldkennungen, `withOwn` = Eintrag „Eigene"
// (Vorlagen und Inventar, die nicht aus der Bibliothek stammen) mit anbieten.
function rackLibraryFilterHtml(p, { withOwn = false } = {}) {
  const L = window.dokuRackLibrary;
  return `<div class="form-grid rack-lib-filter">
    <div class="field">
      <label for="${p}-cat">Art</label>
      <select id="${p}-cat">
        <option value="">Alle Arten</option>
        ${L.categoriesUsed().map((c) => `<option value="${c.id}">${escapeHtml(c.label)}</option>`).join("")}
      </select>
    </div>
    <div class="field">
      <label for="${p}-vendor">Hersteller</label>
      <select id="${p}-vendor">
        <option value="">Alle Hersteller</option>
        ${L.vendors().map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("")}
        ${withOwn ? `<option value="${window.dokuRackQuickAdd.OWN_VENDOR}">Eigene (Vorlagen, Inventar)</option>` : ""}
      </select>
    </div>
  </div>`;
}

function rackLibraryFilterValue(p) {
  return { category: document.getElementById(`${p}-cat`).value, vendor: document.getElementById(`${p}-vendor`).value };
}

// Dialog „Vorlage aus der Bibliothek": suchen, filtern, mit einem Klick als Gerätevorlage anlegen.
// Modelle, zu denen es schon eine Vorlage gibt, sind als vorhanden markiert. Der Dialog bleibt offen,
// damit sich mehrere Vorlagen hintereinander anlegen lassen; `onChange` zeichnet die Liste dahinter neu.
function openRackLibraryPicker(templates, { onChange } = {}) {
  const L = window.dokuRackLibrary;
  const adopted = new Set((templates || []).map((t) => t.library_model).filter(Boolean));
  openDialog(
    `
    <h2>Vorlage aus der Bibliothek</h2>
    <p class="muted">Generische Geräte und Herstellermodelle mit Maßen, Leistung und Lage der Anschlüsse. Suche auch nach Modell- oder Artikelnummer. Die Vorlage lässt sich beim Einbau anpassen.</p>
    <div class="field">
      <label for="lib-search">Suche</label>
      <input id="lib-search" type="search" autocomplete="off" placeholder="z.B. Switch 48 PoE" aria-controls="lib-results">
    </div>
    ${rackLibraryFilterHtml("lib")}
    <p class="hint" id="lib-count" role="status" aria-live="polite"></p>
    <div id="lib-results" class="list rack-qa-results rack-lib-results" aria-label="Modelle"></div>
    <div id="lib-error" class="form-error field-error"></div>
    <div class="actions"><button type="button" class="btn btn-primary" id="lib-done">Fertig</button></div>
  `,
    { wide: true }
  );
  const search = document.getElementById("lib-search");
  const results = document.getElementById("lib-results");
  const count = document.getElementById("lib-count");
  let shown = [];

  function render() {
    shown = L.searchModels(search.value, rackLibraryFilterValue("lib"));
    count.textContent = `${shown.length} von ${L.MODELS.length} Modellen`;
    results.innerHTML = shown.length
      ? shown
          .map((m) => {
            const have = adopted.has(m.id);
            return `<div class="list-row">
              <div>
                <div class="name">${escapeHtml(m.name)}</div>
                <div class="meta">${escapeHtml([m.vendor, L.categoryLabel(m.category), L.sizeText(m), m.power_w != null ? `${m.power_w} W` : "", m.depth_mm ? `${m.depth_mm} mm tief` : ""].filter(Boolean).join(" · "))}</div>
                ${rackLibraryModelNoteHtml(m)}
              </div>
              <div class="actions">${
                have
                  ? `<span class="st-text st-ok">✓ Vorlage vorhanden</span>`
                  : meState.canWrite
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-lib-add="${m.id}" aria-label="${escapeHtml(`${m.name} als Vorlage anlegen`)}">Als Vorlage anlegen</button>`
                  : ""
              }</div>
            </div>`;
          })
          .join("")
      : `<p class="muted">Kein Modell gefunden — Suche oder Filter lockern.</p>`;
  }

  results.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-lib-add]");
    if (!btn) return;
    btn.disabled = true;
    try {
      await api("/api/device-templates", { method: "POST", body: JSON.stringify({ library_model: btn.dataset.libAdd }) });
    } catch (err) {
      btn.disabled = false;
      stackDialog.fieldError(errorScope(document.getElementById("lib-error")), err.message);
      return;
    }
    adopted.add(btn.dataset.libAdd);
    render();
    if (onChange) onChange();
  });
  search.addEventListener("input", render);
  ["lib-cat", "lib-vendor"].forEach((id) => document.getElementById(id).addEventListener("change", render));
  document.getElementById("lib-done").addEventListener("click", closeDialog);
  render();
  search.focus();
}

// Vermerk zur Anordnung und Quelle eines Herstellermodells (Wort + Zeichen, nie nur Farbe). Generische
// Modelle haben keinen.
function rackLibraryModelNoteHtml(m) {
  const L = window.dokuRackLibrary;
  if (!m || !m.quelle || m.vendor === L.VENDOR) return "";
  const lage = L.lageText(m);
  const cls = L.lageUnchecked(m) ? "st-text st-warn" : "muted";
  return `<div class="rack-lib-lage"><span class="${cls}">${escapeHtml(lage)}</span> <span class="muted">· Quelle: ${escapeHtml(m.quelle)}</span>${m.hinweis ? ` <span class="muted">· ${escapeHtml(m.hinweis)}</span>` : ""}</div>`;
}

// Beschriftung der Herstellerplatten nur, wo sie lesbar ist: unter 2,6 Bildpunkten je mm (schmale Tischgeräte,
// schmal gezeichneter Schrank) wäre die Schrift breiter als der Abstand der Buchsen. Einmal nach dem Zeichnen
// gemessen (eine Breite je Gerät), nicht bei jeder Bewegung.
function rackPanelDetailSync(container) {
  container.querySelectorAll(".port-area.is-panel[data-mm]").forEach((el) => {
    const mm = Number(el.dataset.mm) || 0;
    el.classList.toggle("is-tiny", mm > 0 && el.clientWidth / mm < 2.6);
    el.classList.toggle("is-micro", mm > 0 && el.clientWidth / mm < 1.3);
  });
  // Kurztext einer Buchse nur, wenn er ganz hineinpasst — nie auf drei Zeichen gekürzt. Sonst bleibt die Buchse ohne Text;
  // der Name steht im Tooltip und im aria-label.
  container.querySelectorAll(".port.is-placed, .port.is-extra").forEach((btn) => {
    const nr = btn.querySelector(".port-nr");
    if (nr) btn.classList.toggle("is-bare", nr.offsetWidth > btn.clientWidth - 2);
  });
}

// Hinweis unter dem Modellfeld beim Wechsel des Modells nachziehen.
function wireRackLibraryModelField(p) {
  const sel = document.getElementById(`${p}-model`);
  const note = document.getElementById(`${p}-model-note`);
  if (!sel || !note) return;
  sel.addEventListener("change", () => {
    note.innerHTML = rackLibraryModelNoteHtml(window.dokuRackLibrary.findModel(sel.value));
  });
}

// Feld „Modell" im Dialog Gerät bearbeiten: ordnet einem Gerät ein Bibliotheksmodell zu (oder löst es).
// Das Modell bestimmt nur, wo die Ports in der Ansicht sitzen; Höhe, Tiefe und Portanzahlen bleiben
// die Werte des Geräts. Passende Modelle (Typ des Geräts) stehen zuerst.
function rackLibraryModelFieldHtml(p, device) {
  const L = window.dokuRackLibrary;
  const current = device && device.library_model ? device.library_model : "";
  const known = L.findModel(current);
  const same = L.MODELS.filter((m) => !device || m.type === device.type);
  const other = L.MODELS.filter((m) => !same.includes(m));
  const opt = (m) => `<option value="${m.id}"${m.id === current ? " selected" : ""}>${escapeHtml(m.name)}</option>`;
  return `<label for="${p}-model">Modell aus der Bibliothek <span class="muted">(optional)</span></label>
    <select id="${p}-model" name="library_model" aria-describedby="${p}-model-hint">
      <option value="">— keins (Ports in gleichmäßigem Raster) —</option>
      ${current && !known ? `<option value="${escapeHtml(current)}" selected>${escapeHtml(current)} (nicht mehr in der Bibliothek)</option>` : ""}
      ${same.length ? `<optgroup label="Passend zum Typ">${same.map(opt).join("")}</optgroup>` : ""}
      ${other.length ? `<optgroup label="Weitere">${other.map(opt).join("")}</optgroup>` : ""}
    </select>
    <span class="hint" id="${p}-model-hint">Bestimmt, wo die Ports an der Gerätefront und -rückseite sitzen. Höhe, Tiefe und Portanzahl bleiben, wie sie oben stehen; Ports ohne Platz im Modell bekommen ein gleichmäßiges Raster.</span>
    <div id="${p}-model-note" role="status" aria-live="polite">${rackLibraryModelNoteHtml(known)}</div>`;
}

// Kurzname auf dem Port-Kästchen (Nachzug 2026-12-20): nur, was man ohne Nachschlagen versteht — Nummern („L1“, „U2“,
// „A1“) und gängige Wörter („WAN“, „DSL“, „USB“). Abgeschnittene Kürzel aus der Vorlage („CRIT“, „NONC“, „RS23“, „EPO“)
// bleiben weg: das Kästchen zeigt dann nur die Buchse, der volle Name steht im Tooltip und in der Kabelliste.
const RACK_CHIP_WORDS = new Set(["USB", "USBC", "USBA", "DC", "AC", "WAN", "DSL", "LAN", "FON", "HDMI", "SFP", "LTE", "NETZ", "RJ11", "TAE", "ISDN", "SAT"]);
function rackChipShort(short) {
  const s = String(short || "").toUpperCase();
  if (/^[A-Z]{1,2}\d{1,2}$/.test(s) || RACK_CHIP_WORDS.has(s)) return short;
  return "";
}

// Die Ports einer Gerätefläche an ihren Plätzen (2D, Gerät mit Bibliotheksmodell): ein Rechteck, auf
// dem jeder Port per Prozentwert sitzt. `portButton(port, label)` kommt aus renderDevice (app-racks.js).
// `layout` = portPositions(device); `face` = gezeigte Schrankseite.
function rackLibraryPortsHtml(device, layout, face, portButton) {
  const byId = new Map((device.ports || []).map((p) => [p.id, p]));
  return layout.ports
    .filter((pl) => pl.rackFace === face)
    .map((pl) => {
      const port = byId.get(pl.portId);
      if (!port) return "";
      // Herstellermodell: Kurzname aus der Vorlage („L1", „WAN", „A1"); sonst wie bisher S1/P1/Nummer.
      const label = pl.short
        ? escapeHtml(rackChipShort(pl.short))
        : pl.kind === "sfp" ? `S${pl.index + 1}` : pl.kind === "power" ? `P${pl.index + 1}` : pl.kind === "extra" ? escapeHtml(port.label || "") : String(pl.portNumber);
      const place = `--px:${pl.x};--py:${pl.y};--pw:${pl.w};--ph:${pl.h}`;
      return portButton(port, label, { place, group: pl.groupLabel, name: pl.name });
    })
    .join("");
}
