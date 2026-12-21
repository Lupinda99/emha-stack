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

// Leerer Schrank (mit Schreibrecht): sagt, wie das erste Gerät hineinkommt.
function rackEmptyHintHtml(devices) {
  if (!meState.canWrite || devices.length) return "";
  return `<p class="hint no-print rack-empty-hint" role="status">Der Schrank ist noch leer. Freie HE anklicken (oder mit Tab hineingehen und Enter drücken), um das erste Gerät einzubauen — Name suchen, Vorschau prüfen, einbauen. Mit „+ Gerät hinzufügen“ oben geht es auch mit dem ausführlichen Dialog.</p>`;
}

// Sprungmarke: erscheint erst bei Fokus und führt mit einem Tab-Schritt zur Spalte der freien Höheneinheiten
// (die Spalte ist ein einziger Tab-Stopp, die Pfeiltasten wandern darin). Nur mit Schreibrecht und freien HE.
function rackSkipHtml(rack, devices, side) {
  if (!meState.canWrite || !window.dokuRackModel.freeUnits(devices, rack.height_u, side).length) return "";
  return `<button type="button" class="btn btn-secondary btn-sm rack-skip no-print" data-rack-skip>Zu den freien Höheneinheiten springen</button>`;
}

function wireRackSkip(container) {
  container.querySelector("[data-rack-skip]")?.addEventListener("click", () => {
    const slot = container.querySelector('.rack-slot[tabindex="0"]') || container.querySelector(".rack-slot");
    if (!slot) return;
    slot.scrollIntoView({ block: "center" });
    slot.focus({ preventScroll: true });
  });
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
// (pushState löst kein hashchange aus; „Zurück" schon — dann lädt der Router die vorige Seite). `onSwitch` zeichnet neu.
function wireRackSideSwitch(container, rack, onSwitch) {
  container.querySelectorAll("[data-rack-side]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.rackSide === "rear" ? "rear" : btn.dataset.rackSide === "3d" ? "3d" : "front";
      // Eigener Verlaufseintrag je Seitenwechsel (2026-12-21): „Zurück" führt zur vorigen Seite, wie in der Raumansicht.
      // Der Patch-Modus bleibt in der Adresse stehen.
      const hash = patchViewHash("rack", rack.id, next, patchUi.on);
      if (window.location.hash !== hash) history.pushState(null, "", hash);
      onSwitch(next);
      document.querySelector(`[data-rack-side="${next}"]`)?.focus();
    });
  });
}

// Zusatzfelder im Dialog „Gerät hinzufügen/bearbeiten": Einbauseite, Einbautiefe, Leistung,
// Stromanschlüsse. `p` = Präfix der Feldkennungen, `d` = Gerät (oder Vorgaben).
function rackDeviceExtraFieldsHtml(p, d, rack) {
  const v = (x) => (x === null || x === undefined ? "" : String(x));
  // Tischgerät auf einem Fachboden (2026-12-20): eigene Maße; HE und Seite kommen vom Boden.
  const desk = d.shelf_id
    ? `
    <p class="hint">Steht auf einem Fachboden: Höheneinheit und Einbauseite kommen vom Boden. Umstellen über „Auf Fachboden umstellen …“ im ⋯-Menü.</p>
    <label for="${p}-wmm">Breite in mm <span class="muted">(leer = laut Modell)</span></label>
    <input id="${p}-wmm" name="width_mm" type="number" min="10" max="2000" step="1" value="${v(d.width_mm)}">
    <label for="${p}-hmm">Gerätehöhe in mm <span class="muted">(leer = laut Modell)</span></label>
    <input id="${p}-hmm" name="height_mm" type="number" min="5" max="2000" step="1" value="${v(d.height_mm)}">`
    : "";
  return `${desk}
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
    ...(fd.has("width_mm") ? { width_mm: fd.get("width_mm"), height_mm: fd.get("height_mm") } : {}),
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

// Breite, die der Schrank samt Lineal, Kabelwegen und Zielangaben auf der Seite haben darf (Innenbreite der Seite
// ohne Karten-Innenabstand, Rahmen und Lineal). Ohne Messung (kein Layout) großzügig.
function rackAvailableWidth() {
  const host = document.getElementById("view");
  if (!host || !host.clientWidth) return 100000;
  const cs = window.getComputedStyle(host);
  return host.clientWidth - parseFloat(cs.paddingLeft || "0") - parseFloat(cs.paddingRight || "0") - 72;
}

// Übersicht (Strom, Kabelliste, Verbindungen) neben dem Schrank, wenn beide nebeneinander passen; sonst als Band
// über dem Schrank (auch im DOM davor, damit die Tab-Reihenfolge der Anzeige folgt). Nach dem Zeichnen der Kabel
// und bei Größenänderung aufrufen.
function rackArrangeSummary() {
  const layout = document.querySelector(".rack-layout");
  if (!layout) return;
  const el = layout.querySelector(".rack-elevation");
  const sum = layout.querySelector(".device-summary");
  if (!el || !sum) return;
  // Erst nebeneinander messen, dann entscheiden; verschoben wird nur, wenn sich die Lage ändert (Fokus bleibt).
  if (layout.classList.contains("is-stacked")) {
    layout.classList.remove("is-stacked");
    layout.appendChild(sum);
  }
  // Auf dem Handy (unter 640 px) bleibt die Übersicht unter dem Schrank: er soll dort zuerst kommen.
  // Seit der Höchstgröße (2026-12-21) ist der Schrank per CSS zoom verkleinert: seine Maße in Seitenpixeln umrechnen,
  // sonst landet die Übersicht über einem schmalen Schrank statt daneben.
  const z = parseFloat(getComputedStyle(el).zoom) || 1;
  const stacked = layout.clientWidth >= 640 && Math.max(el.scrollWidth, el.offsetWidth) * z + 16 + 260 > layout.clientWidth;
  if (stacked) {
    layout.classList.add("is-stacked");
    layout.insertBefore(sum, el);
  }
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
