// Fristen-Erinnerungen (Welle 3, Paket I) — Oberfläche für zwei Dinge:
//   1. In der Ablauf-Ansicht (assets-ui.js' renderAblaufView) je Frist eine Spalte, welche
//      Vorlaufstufe als Nächstes kommt bzw. dass die Erinnerung abgeschaltet ist, mit einem
//      Bearbeiten-Knopf für eine Überschreibung/Abschaltung genau dieser einen Frist.
//   2. Die Admin-Ansicht der Fristart-Vorgaben (#/einstellungen/fristen).
//
// Eigene Datei nach dem Muster von fristen-ui.js/trash-ui.js — geladen nach app.js/assets-ui.js,
// benutzt deren globale Bausteine (escapeHtml, api, openDialog, closeDialog, dispatchRoute,
// stackDialog, assetIconHtml, setHeaderPath, loadingHtml, meState). Kein eigenes Popup — Bearbeiten
// läuft über openDialog wie jeder andere Dialog dieser App (Hausregel: nie alert/confirm/prompt).
"use strict";

// Zustand nie nur über Farbe: das Wort steht immer dabei, ein Glyph nur bei "aus" (echter
// Status-Wechsel), nicht bei der reinen Auskunft "so viele Tage vorher".
function reminderBadgeHtml(item) {
  const r = item.reminder;
  if (!r) return "";
  if (!r.enabled) {
    return `<span class="st-text st-crit"><span aria-hidden="true">✕</span> aus</span>`;
  }
  if (r.next === null) {
    return `<span class="muted">keine weitere Stufe</span>`;
  }
  // „in 7 Tagen (30 Tage vorher)“ statt „nächste Stufe in 30 Tagen Vorlauf“ — wann die Mail kommt, ist die Frage, die man
  // beim Blick in die Liste hat. Dass es um die Erinnerung geht, sagt die Spalte.
  const inDays = typeof item.daysLeft === "number" ? item.daysLeft - r.next : null;
  const when = inDays === null ? "" : inDays <= 0 ? "heute" : inDays === 1 ? "morgen" : `in ${inDays} Tagen`;
  return `<span>${when} <span class="muted">(${r.next} Tage vorher)</span></span>`;
}

function reminderEditButtonHtml(item) {
  if (!meState.canWrite) return "";
  return `<button type="button" class="btn-icon frist-reminder-edit"
            data-kind="${escapeHtml(item.kind)}" data-id="${item.id}" data-field="${escapeHtml(item.fieldKey || "")}"
            title="Erinnerung für diese Frist bearbeiten" aria-label="Erinnerung für „${escapeHtml(item.title)}“ bearbeiten">${stackIcon("edit", 14)}</button>`;
}

const FRIST_MODE_DEFAULT = "default";
const FRIST_MODE_CUSTOM = "custom";
const FRIST_MODE_OFF = "off";

function reminderModeFor(reminder) {
  if (!reminder.overridden) return FRIST_MODE_DEFAULT;
  return reminder.stages.length === 0 ? FRIST_MODE_OFF : FRIST_MODE_CUSTOM;
}

function parseStagesInput(value) {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map(Number);
}

function stagesAreValid(stages) {
  return stages.every((n) => Number.isInteger(n) && n >= 1 && n <= 365) && stages.length <= 6;
}

// Überschreibung/Abschaltung EINER einzelnen Frist. `onSaved` lädt die aufrufende Ansicht neu.
function openFristUeberschreibungDialog(item, onSaved) {
  const r = item.reminder || { stages: [], enabled: true, overridden: false, next: null };
  const mode = reminderModeFor(r);

  openDialog(`
    <h2>Erinnerung bearbeiten</h2>
    <p class="hint">${escapeHtml(item.typeName || "")} „${escapeHtml(item.title)}“${item.field ? ` — ${escapeHtml(item.field)}` : ""}</p>
    <form id="fo-form">
      <label for="fo-mode">Vorlaufstufen</label>
      <select id="fo-mode">
        <option value="${FRIST_MODE_DEFAULT}">Vorgabe der Fristart verwenden</option>
        <option value="${FRIST_MODE_CUSTOM}">Eigene Stufen für diese Frist</option>
        <option value="${FRIST_MODE_OFF}">Für diese Frist nie erinnern</option>
      </select>
      <div id="fo-stages-line">
        <label for="fo-stages">Tage vor Ablauf, mit Komma getrennt</label>
        <input id="fo-stages" type="text" maxlength="60" placeholder="z. B. 60, 30, 7">
      </div>
      <div class="form-error field-error" id="fo-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="fo-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>`);

  const modeSelect = document.getElementById("fo-mode");
  const stagesLine = document.getElementById("fo-stages-line");
  const stagesInput = document.getElementById("fo-stages");
  modeSelect.value = mode;
  stagesInput.value = (r.overridden ? r.stages : []).join(", ");
  const sync = () => { stagesLine.hidden = modeSelect.value !== FRIST_MODE_CUSTOM; };
  modeSelect.addEventListener("change", sync);
  sync();

  document.getElementById("fo-cancel").addEventListener("click", closeDialog);
  document.getElementById("fo-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const chosen = modeSelect.value;
    let stages;
    if (chosen === FRIST_MODE_DEFAULT) {
      stages = null;
    } else if (chosen === FRIST_MODE_OFF) {
      stages = [];
    } else {
      stages = parseStagesInput(stagesInput.value);
      if (!stagesAreValid(stages)) {
        stackDialog.fieldError(errorScope(document.getElementById("fo-error")), "Bitte höchstens 6 ganze Tage (1–365), mit Komma getrennt.");
        return;
      }
    }
    try {
      await api("/api/fristen/override", {
        method: "PUT",
        body: JSON.stringify({ kind: item.kind, recordId: item.id, fieldKey: item.fieldKey || "", stages }),
      });
      closeDialog();
      if (onSaved) onSaved();
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("fo-error")), err.message || "Konnte nicht gespeichert werden.");
    }
  });
}

// ============================================================================
// Fristart-Vorgaben — nur Administratoren. Seit dem Navigations-Umbau (Welle 2) eine Karte unter
// Dokumentations-Einstellungen › Fristen-Erinnerungen (#/einstellungen/fristen;
// springt hierher); vorher eigene Seite #/verwaltung/fristen-erinnerungen.
// ============================================================================

let fristenCardEl = null;

async function mountFristenEinstellungenCard(el) {
  if (!el) return;
  fristenCardEl = el;
  el.innerHTML = loadingHtml("Lädt Fristen-Vorgaben …");
  let data;
  try {
    data = await api("/api/fristen/einstellungen");
  } catch (err) {
    el.innerHTML = `<section class="card"><h2 class="mt-0">Fristen-Erinnerungen</h2>
      <div class="callout callout-warn"><p>${escapeHtml(err.message)}</p></div></section>`;
    return;
  }

  el.innerHTML = `
    <section class="card">
      <h2 class="mt-0">Vorlaufstufen je Fristart</h2>
      <p class="mt-1 mb-3 mx-0 muted measure">
        Standard-Vorlaufstufen je Fristart (z. B. ${escapeHtml(data.defaultStages.join("/"))} Tage vorher). Der
        tägliche Takt meldet jede erreichte Stufe einmal per Mail an tool-doku, zusätzlich zum
        bestehenden Wochen-Digest. Einzelne Fristen lassen sich oben in der Liste eigens einstellen
        oder abschalten.
      </p>
      <div class="table-wrap"><table class="data-table">
        <caption class="sr-only">Fristen-Erinnerungen je Fristart</caption>
        <thead><tr><th>Fristart</th><th>Vorlaufstufen</th><th>Zustand</th></tr></thead>
        <tbody>
          ${data.items
            .map(
              (i) => `
            <tr>
              <td>${assetIconHtml(i.icon, 15)} <button type="button" class="row-link frist-edit" data-fristart="${escapeHtml(i.fristart)}">${escapeHtml(i.label)}</button></td>
              <td class="mono">${i.stages.length ? `${i.stages.join(" / ")} Tage` : "–"}${
                i.custom ? ` <span class="muted">(eigene Vorgabe)</span>` : ""
              }</td>
              <td>${
                i.enabled
                  ? `<span class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> aktiv</span>`
                  : `<span class="st-text st-crit"><span aria-hidden="true">✕</span> abgeschaltet</span>`
              }</td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table></div>
    </section>`;

  el.querySelectorAll(".frist-edit").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = data.items.find((i) => i.fristart === btn.dataset.fristart);
      if (item) openFristartDialog(item);
    });
  });
}

function openFristartDialog(item) {
  openDialog(`
    <h2>Vorlaufstufen bearbeiten</h2>
    <p class="hint">${assetIconHtml(item.icon, 16)} ${escapeHtml(item.label)}</p>
    <form id="fa-form">
      <label class="switch-line"><input id="fa-enabled" type="checkbox" role="switch"> Erinnerungen für diese Fristart aktiv</label>
      <label for="fa-stages">Vorlaufstufen (Tage vor Ablauf), mit Komma getrennt</label>
      <input id="fa-stages" type="text" maxlength="60" placeholder="z. B. 60, 30, 7">
      <div class="form-error field-error" id="fa-error"></div>
      <div class="actions">
        ${item.custom ? `<button type="button" class="btn btn-ghost" id="fa-reset">Auf Standard zurücksetzen</button>` : ""}
        <button type="button" class="btn btn-ghost" id="fa-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>`);

  document.getElementById("fa-enabled").checked = item.enabled;
  document.getElementById("fa-stages").value = item.stages.join(", ");

  document.getElementById("fa-cancel").addEventListener("click", closeDialog);
  document.getElementById("fa-reset")?.addEventListener("click", async () => {
    try {
      await api(`/api/fristen/einstellungen/${encodeURIComponent(item.fristart)}`, { method: "DELETE" });
      closeDialog();
      mountFristenEinstellungenCard(fristenCardEl);
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("fa-error")), err.message || "Konnte nicht zurückgesetzt werden.");
    }
  });
  document.getElementById("fa-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const stages = parseStagesInput(document.getElementById("fa-stages").value);
    if (!stagesAreValid(stages)) {
      stackDialog.fieldError(errorScope(document.getElementById("fa-error")), "Bitte höchstens 6 ganze Tage (1–365), mit Komma getrennt.");
      return;
    }
    try {
      await api(`/api/fristen/einstellungen/${encodeURIComponent(item.fristart)}`, {
        method: "PUT",
        body: JSON.stringify({ stages, enabled: document.getElementById("fa-enabled").checked }),
      });
      closeDialog();
      mountFristenEinstellungenCard(fristenCardEl);
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("fa-error")), err.message || "Konnte nicht gespeichert werden.");
    }
  });
}
