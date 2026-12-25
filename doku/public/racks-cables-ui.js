// racks-cables-ui.js — Kabel in der Schrankansicht: Schalter je Zweck, Kurzangaben eines Kabels, Felder im
// Verbindungsdialog. Gezeichnet werden die Kabel in racks-stage-ui.js, aufgelistet in racks-side-ui.js.
//
// Farbe UND Strichmuster UND Kurzzeichen nach Zweck (nie nur Farbe). Rechenteil: racks-cables.js (window.dokuRackCables),
// Regeln: racks-model.js.

// Eingezeichnete Zwecke: Schrank in 2D und 3D, nebeneinander, Raum in 2D (der Raum in 3D zeigt immer alle). Vorgabe seit 2026-12-23: keine —
// ein voll verkabelter Schrank war vor lauter Linien nicht mehr zu lesen. Anzeige-Vorliebe dieser Sitzung, kein gemeinsamer Datenbestand.
// „geplant“ steht neben den Zwecken in derselben Menge: alle geplanten Kabel, egal wofür (racks-plan-ui.js).
const rackShownPurposes = new Set();
const RACK_SHOW_PLANNED = "geplant";
const rackCableShown = (c) => rackShownPurposes.has(window.dokuRackModel.effectivePurpose(c)) || (c.planned === true && rackShownPurposes.has(RACK_SHOW_PLANNED));
// Gegenstück für die 3D-Szene, die ausblendet statt einzublenden.
const rackHiddenSet = () => new Set(window.dokuRackModel.CABLE_PURPOSES.filter((p) => !rackShownPurposes.has(p)));

// „geplant“ als Schild: eingetragen, aber noch nicht gesteckt bzw. eingebaut (racks-plan-ui.js).
const rackPlanTagHtml = (planned) => (planned ? `<span class="rack-plan-tag">geplant</span>` : "");

function rackCableSwatchSvg(purpose) {
  const M = window.dokuRackModel;
  const dash = M.PURPOSE_DASH[purpose];
  return `<svg class="rack-cable-swatch ${window.dokuRackCables.purposeClass(purpose)}" viewBox="0 0 28 8" width="28" height="8" aria-hidden="true" focusable="false"><line x1="1" y1="4" x2="27" y2="4"${dash ? ` stroke-dasharray="${dash}"` : ""}/></svg>`;
}

// Schalter „Kabel zeigen“: je vorhandenem Zweck einer (aria-pressed = eingezeichnet).
function rackCableLegendHtml(connections) {
  const M = window.dokuRackModel;
  const counts = window.dokuRackCables.purposeCounts(connections);
  if (!counts.length) return "";
  const shown = (purpose) => rackShownPurposes.has(purpose);
  return `<div class="chips rack-cable-legend" role="group" aria-label="Kabel nach Zweck ein- und ausblenden">
    <span class="chip-group-label">Kabel zeigen</span>
    ${counts
      .map(
        ({ purpose, count }) => `<button type="button" class="chip" data-cable-purpose="${purpose}" aria-pressed="${shown(purpose)}"
          title="${shown(purpose) ? "Ausblenden" : "Einblenden"}: ${M.PURPOSE_LABELS[purpose]}">${rackCableSwatchSvg(purpose)}<span class="rack-cable-mark-text">${M.PURPOSE_MARKS[purpose]}</span> ${M.PURPOSE_LABELS[purpose]} <span class="chip-count">${count}</span></button>`
      )
      .join("")}
  </div>`;
}
// Schalter für alle geplanten Kabel, neben „VLAN-Farben“; leer, wenn nichts geplant ist.
function rackPlannedChipHtml(connections) {
  const n = connections.filter((c) => c.planned).length;
  const on = rackShownPurposes.has(RACK_SHOW_PLANNED);
  return n ? `<button type="button" class="chip" data-cable-purpose="${RACK_SHOW_PLANNED}" aria-pressed="${on}" title="${on ? "Ausblenden" : "Einblenden"}: Geplant">
      <svg class="rack-cable-swatch is-planned" viewBox="0 0 28 8" width="28" height="8" aria-hidden="true" focusable="false"><line x1="2" y1="4" x2="26" y2="4"/></svg> Geplant <span class="chip-count">${n}</span></button>` : "";
}

// Die Schalter in 2D verdrahten; `onChange` zeichnet die Fläche neu (die Knöpfe bleiben stehen, der Fokus auch).
function wireRackCableLegend(container, onChange) {
  const M = window.dokuRackModel;
  container.querySelectorAll("[data-cable-purpose]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const p = btn.dataset.cablePurpose;
      const on = !rackShownPurposes.has(p);
      if (on) rackShownPurposes.add(p);
      else rackShownPurposes.delete(p);
      btn.setAttribute("aria-pressed", String(on));
      btn.title = `${on ? "Ausblenden" : "Einblenden"}: ${M.PURPOSE_LABELS[p] || "Geplant"}`;
      onChange(p);
    })
  );
}

// Angaben zu einem Kabel als Liste von Wörtern. „Daten“ ist der Normalfall und steht nur da, wo sonst nichts stünde
// (`purposeAlways`: Hinweis und Fenster am Anschluss nennen den Zweck immer).
function rackCableFacts(k, { purposeAlways = false } = {}) {
  return [
    k.purpose !== "daten" || purposeAlways ? window.dokuRackModel.PURPOSE_LABELS[k.purpose] : "",
    k.vlan, k.speed, k.cableType, k.length && k.length.replace(" ", "\u00a0"), k.color ? window.dokuRackPatch.colorLabel(k.color) : "", k.note,
  ].filter(Boolean);
}

// Zweck, Länge, Nummer und Farbe im Verbindungsdialog (Anlegen und Ändern). `power` = beide Enden sind
// Stromanschlüsse: dann stehen nur die Strom-Zwecke zur Wahl, vorbelegt Strom A.
function rackConnPurposeFieldsHtml(prefix, conn, { power = false } = {}) {
  const M = window.dokuRackModel;
  const allowed = power ? M.POWER_PURPOSES : M.CABLE_PURPOSES.filter((p) => p !== "strom_a" && p !== "strom_b");
  let current = conn && conn.purpose ? conn.purpose : power ? "strom_a" : "";
  if (!power && current === "") current = "daten";
  const known = !!conn && !!conn.id; // ein vorhandenes Kabel, kein neues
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
      <label for="${prefix}-no">Kabelnummer <span class="muted">(optional)</span></label>
      <input id="${prefix}-no" name="cable_no" type="text" maxlength="${window.dokuRackPatch.LIMITS.cableNo}" autocomplete="off" placeholder="${escapeHtml(!known && patchNextNo() ? `von selbst: ${patchNextNo()}` : "z.B. 107")}" value="${escapeHtml(conn && conn.cable_no ? conn.cable_no : "")}">
    </div>
    <div class="field">
      <label for="${prefix}-color">Kabelfarbe <span class="muted">(optional)</span></label>
      <select id="${prefix}-color" name="cable_color"><option value="">—</option>${window.dokuRackPatch.COLORS.map((c) => `<option value="${c.id}"${conn && conn.cable_color === c.id ? " selected" : ""}>${c.label}</option>`).join("")}</select>
    </div>
  </div>`;
}

// Werte aus dem Formular für POST/PATCH. „Daten" wird als leerer Wert gespeichert (Vorgabe der
// Datenbank), damit alte und neue Verbindungen gleich aussehen. Fehler: { error }. `conn` = das vorhandene Kabel: seine Nummer steht nur
// dabei, wenn sie sich ändert – sonst nähme ein länger offener Dialog die, die ihm inzwischen jemand gegeben hat.
function rackConnPurposeValues(fd, conn = null) {
  const M = window.dokuRackModel;
  const purpose = String(fd.get("purpose") || "");
  const cm = M.metersToCm(fd.get("length_m"));
  if (Number.isNaN(cm)) return { error: "Länge bitte als Zahl in Metern angeben, z.B. 1,5." };
  const no = window.dokuRackPatch.cableNoFrom(fd.get("cable_no"));
  if (no.error) return { error: no.error };
  return {
    purpose: purpose === "daten" ? "" : purpose, length_cm: cm, cable_color: String(fd.get("cable_color") || ""),
    ...(conn && no.value === (conn.cable_no || "") ? {} : { cable_no: no.value }),
  };
}
