// racks-view-ui.js — Bausteine der Schrankansicht (Schrank Stufe 1, 2026-12-19): freie HE als
// Ziel für das Schnell-Hinzufügen, Umschalter vorn/hinten, Strombilanz.
//
// Klassisches Skript im globalen Bereich der App; app-racks.js ruft die Funktionen beim Zeichnen
// auf. Regeln aus racks-model.js (window.dokuRackModel).

// Freie Höheneinheiten der gezeigten Seite als Knöpfe unter den Geräten. Nur mit Schreibrecht.
// Tastatur: genau ein Knopf ist per Tab erreichbar (wandernder Fokus), Pfeil hoch/runter wechselt
// die HE, Enter oder Leertaste öffnet das Schnell-Hinzufügen.
function rackSlotsHtml(rack, devices, side) {
  if (!meState.canWrite) return "";
  const M = window.dokuRackModel;
  const free = M.freeUnits(devices, rack.height_u, side);
  const sideWord = M.SIDE_LABELS[side];
  return free
    .map(
      (u, i) => `<button type="button" class="rack-slot no-print" data-u="${u}" style="--slot-u: ${u - 1}" tabindex="${i === 0 ? 0 : -1}"
        aria-label="HE ${u} frei (${sideWord}): Gerät einbauen"><span class="rack-slot-plus" aria-hidden="true">+</span><span class="rack-slot-text">HE ${u} · Gerät einbauen</span></button>`
    )
    .join("");
}

// Umschalter Vorderansicht/Rückansicht/3D (.segmented aus tokens.css). Die Zahl nennt,
// wie viele Geräte auf der Seite eingebaut sind.
function rackSideSwitchHtml(devices, side, mode3d) {
  const M = window.dokuRackModel;
  const count = (s) => devices.filter((d) => M.sideOf(d) === s).length;
  const btn = (s, label) => {
    const on = !mode3d && side === s;
    return `<button type="button" class="seg-btn${on ? " is-active" : ""}" aria-pressed="${on}" data-rack-side="${s}">${label} <span class="chip-count">${count(s)}</span></button>`;
  };
  // Dritter Reiter: 3D (Stufe 3) — eine Ansicht derselben Daten, bearbeitet wird in 2D.
  const btn3d = `<button type="button" class="seg-btn${mode3d ? " is-active" : ""}" aria-pressed="${!!mode3d}" data-rack-side="3d" title="Schrank räumlich ansehen">3D</button>`;
  return `<div class="segmented" role="group" aria-label="Ansicht des Schranks">${btn("front", "Vorderseite")}${btn("rear", "Rückseite")}${btn3d}</div>`;
}

// Seite wechseln: die Adresse merkt sich die Ansicht (?seite=hinten bzw. ?seite=3d), ohne den Schrank neu zu laden
// (replaceState löst kein hashchange aus). `onSwitch` zeichnet neu.
function wireRackSideSwitch(container, rack, onSwitch) {
  container.querySelectorAll("[data-rack-side]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.rackSide === "rear" ? "rear" : btn.dataset.rackSide === "3d" ? "3d" : "front";
      const query = next === "rear" ? "?seite=hinten" : next === "3d" ? "?seite=3d" : "";
      const hash = `#/schrank/${rack.id}${query}`;
      if (window.location.hash !== hash) history.replaceState(null, "", hash);
      onSwitch(next);
      document.querySelector(`[data-rack-side="${next}"]`)?.focus();
    });
  });
}

// Zusatzfelder im Dialog „Gerät hinzufügen/bearbeiten": Einbauseite, Einbautiefe, Leistung,
// Stromanschlüsse. `p` = Präfix der Feldkennungen, `d` = Gerät (oder Vorgaben).
function rackDeviceExtraFieldsHtml(p, d, rack) {
  const v = (x) => (x === null || x === undefined ? "" : String(x));
  return `
    <label for="${p}-side">Einbauseite</label>
    <select id="${p}-side" name="mount_side">
      <option value="front" ${d.mount_side !== "rear" ? "selected" : ""}>vorn</option>
      <option value="rear" ${d.mount_side === "rear" ? "selected" : ""}>hinten</option>
    </select>
    <label for="${p}-depth">Einbautiefe in mm <span class="muted">(optional)</span></label>
    <input id="${p}-depth" name="depth_mm" type="number" min="10" max="2000" step="1" value="${v(d.depth_mm)}" aria-describedby="${p}-depth-hint">
    <span class="hint" id="${p}-depth-hint">Ein Gerät vorn und eines hinten dürfen dieselbe HE teilen, wenn beide zusammen in die Schranktiefe${rack.depth_mm ? ` (${rack.depth_mm} mm)` : ""} passen.</span>
    <label for="${p}-power">Leistung in Watt <span class="muted">(optional)</span></label>
    <input id="${p}-power" name="power_w" type="number" min="0" max="100000" step="1" value="${v(d.power_w)}" aria-describedby="${p}-power-hint">
    <span class="hint" id="${p}-power-hint">Typische Leistungsaufnahme, für die Stromsumme des Schranks.</span>
    <label for="${p}-pports">Stromanschlüsse</label>
    <input id="${p}-pports" name="power_port_count" type="number" min="0" max="96" step="1" value="${d.power_port_count || 0}" aria-describedby="${p}-pports-hint">
    <span class="hint" id="${p}-pports-hint">Netzteile eines Geräts bzw. Dosen einer Steckdosenleiste. Darüber wird Strom A/B verkabelt.</span>`;
}

function rackDeviceExtraValues(fd) {
  return {
    mount_side: fd.get("mount_side") === "rear" ? "rear" : "front",
    depth_mm: fd.get("depth_mm"),
    power_w: fd.get("power_w"),
    power_port_count: fd.get("power_port_count"),
  };
}

function wireRackSlots(container, onPick) {
  const slots = [...container.querySelectorAll(".rack-slot")];
  slots.forEach((btn, i) => {
    btn.addEventListener("click", () => onPick(Number(btn.dataset.u)));
    btn.addEventListener("keydown", (ev) => {
      let next = null;
      if (ev.key === "ArrowDown") next = slots[i + 1];
      else if (ev.key === "ArrowUp") next = slots[i - 1];
      else if (ev.key === "Home") next = slots[0];
      else if (ev.key === "End") next = slots[slots.length - 1];
      if (!next) return;
      ev.preventDefault();
      btn.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    });
  });
}

// Stromsumme des Schranks (Stufe 1): Summe der eingetragenen Leistung, wie viele Verbraucher ohne
// Angabe sind, und — sobald Stromkabel mit Zweck Strom A/B dokumentiert sind — je Kreis. Ein
// redundant versorgtes Gerät zählt auf beiden Kreisen voll (fällt ein Kreis aus, trägt der andere).
function rackPowerHtml(devices, connections) {
  const s = window.dokuRackModel.powerSummary(devices, connections);
  if (!s.devices) return "";
  const w = (n) => `${n.toLocaleString("de-DE")} W`;
  const missing = (n) =>
    n > 0 ? `<span class="st-text st-warn">! ${n} ${n === 1 ? "Gerät" : "Geräte"} ohne Angabe</span>` : "";
  const circuit = (label, c) =>
    c.devices > 0
      ? `<div class="rack-power-row"><span>${label}</span><span class="rack-power-w">${w(c.w)}</span><span class="muted">${c.devices} ${
          c.devices === 1 ? "Gerät" : "Geräte"
        }</span>${missing(c.withoutPower)}</div>`
      : `<div class="rack-power-row"><span>${label}</span><span class="muted">nichts zugeordnet</span></div>`;
  return `<section class="rack-power" aria-label="Stromsumme">
    <h2>Strom</h2>
    <div class="rack-power-row"><span>Summe</span><span class="rack-power-w">${w(s.totalW)}</span><span class="muted">${s.withPower} von ${
      s.withPower + s.withoutPower
    } mit Angabe</span>${missing(s.withoutPower)}</div>
    ${
      s.hasCircuits
        ? `${circuit("Kreis A", s.circuitA)}${circuit("Kreis B", s.circuitB)}`
        : `<p class="hint">Kreis A/B erscheint, sobald Stromkabel mit Zweck „Strom A“ oder „Strom B“ eingetragen sind.</p>`
    }
  </section>`;
}
