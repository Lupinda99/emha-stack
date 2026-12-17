// Aufgaben der Ticketakte (D3, 2026-10-01): die Karte „Aufgaben" mit Ankreuzfeldern (label.check), dem
// Fortschritt als Wort („3 von 5 erledigt"), Pfeilknöpfen für die Reihenfolge, freien Aufgaben und
// „Aufgaben aus Vorlage hinzufügen"; dazu die Rückfrage beim Lösen/Schließen, wenn die Vorlage
// verlangt, dass alles erledigt ist. Die Daten kommen als t.checklist / t.checklistDone /
// t.requireChecklistBeforeClose (Server: Tabelle ticket_checklist, lib/…/checklist-Routen in server.js).
//
// Wie planning.js und text-templates.js ohne Module: globale Funktionen, die app.js beim Aufbau der
// Akte aufruft; umgekehrt nutzt diese Datei die Bausteine aus app.js (api, field, openDialog, flash,
// escapeHtml, fmtDate, can, templatesCache, meta …), die zur Laufzeit längst stehen.
// Aufgaben sind rein intern: das Kundenportal und der Statuslink zeigen sie nie.

const TASK_UP_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"></polyline></svg>';
const TASK_DOWN_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';

// Fortschritt als Wort — nie nur ein Balken oder eine Farbe.
function taskProgressWord(total, done) {
  if (!total) return "Keine Aufgaben";
  return `${done} von ${total} erledigt`;
}

// Zahl in der Kartenüberschrift: ohne Aufgaben nur „0“, sonst der Fortschritt als Wort.
function taskFoldCount(total, done) {
  return total ? taskProgressWord(total, done) : "0";
}

function tasksOpenOf(ticket) {
  return (ticket.checklist || []).filter((i) => !i.done);
}

function tasksOpenSentence(n) {
  return `Es ${n === 1 ? "ist noch 1 Aufgabe" : `sind noch ${n} Aufgaben`} offen.`;
}

// Eine Zeile: Ankreuzfeld mit Text, wer/wann erledigt hat, Pfeile und Löschen (nur mit Bearbeiten-Recht).
function taskRowHtml(item, index, count, editable) {
  const label = escapeHtml(item.text);
  const doneInfo = item.done ? `✓ ${escapeHtml(item.doneByName || "")}${item.doneAt ? `, ${fmtDate(item.doneAt)}` : ""}` : "";
  const tools = editable
    ? `<span class="task-tools no-print">
        <button type="button" class="btn-icon task-move" data-id="${item.id}" data-dir="up" title="Nach oben" aria-label="Aufgabe „${label}“ nach oben"${index === 0 ? " disabled" : ""}>${TASK_UP_ICON}</button>
        <button type="button" class="btn-icon task-move" data-id="${item.id}" data-dir="down" title="Nach unten" aria-label="Aufgabe „${label}“ nach unten"${index === count - 1 ? " disabled" : ""}>${TASK_DOWN_ICON}</button>
        <button type="button" class="btn-icon check-del" data-id="${item.id}" title="Aufgabe löschen" aria-label="Aufgabe „${label}“ löschen">${TRASH_ICON}</button>
      </span>`
    : "";
  return `<li class="check-item${item.done ? " is-done" : ""}">
    <label class="check"><input type="checkbox" class="check-box" data-id="${item.id}"${item.done ? " checked" : ""}${editable ? "" : " disabled"}> <span>${label}</span></label>
    <span class="check-meta muted">${doneInfo}</span>
    ${tools}
  </li>`;
}

// Inhalt der Klappkarte (die Hülle mit Titel und Fortschrittswort baut foldCardHtml in app.js).
// opts: { editable, templates } — templates: aktive Ticket-Vorlagen mit Aufgaben (für „aus Vorlage").
function tasksBodyHtml(ticket, { editable = false, templates = [] } = {}) {
  const items = ticket.checklist || [];
  const required = ticket.requireChecklistBeforeClose && tasksOpenOf(ticket).length > 0;
  const form = editable
    ? `<div>
        <form id="check-form" class="toolbar no-print">
          <label class="sr-only" for="check-text">Neue Aufgabe</label>
          <input id="check-text" class="task-input" maxlength="200" placeholder="Neue Aufgabe, z. B. „Rückruf beim Kunden“">
          <button type="submit" class="btn btn-ghost btn-sm">${PLUS_ICON} Aufgabe hinzufügen</button>
          ${templates.length ? `<button type="button" class="btn btn-ghost btn-sm" id="task-from-tpl">Aufgaben aus Vorlage hinzufügen</button>` : ""}
        </form>
        <p class="field-error form-error" hidden></p>
      </div>`
    : "";
  return `
    ${required ? `<p class="hint task-required" role="status">! Diese Aufgaben müssen laut Vorlage vor dem Schließen erledigt sein.</p>` : ""}
    ${items.length === 0 ? `<p class="muted">Noch keine Aufgaben.${editable ? " Sie lassen sich einzeln anlegen oder aus einer Ticket-Vorlage übernehmen." : ""}</p>` : `<ul class="checklist">${items.map((i, k) => taskRowHtml(i, k, items.length, editable)).join("")}</ul>`}
    ${form}`;
}

// Aktive Vorlagen, die Aufgaben mitbringen.
function taskTemplatesAvailable() {
  return (typeof templatesCache !== "undefined" ? templatesCache : []).filter((tp) => tp.active !== false && Array.isArray(tp.checklist) && tp.checklist.length > 0);
}

let taskFocusAfterRender = null; // { id, dir }: Pfeilknopf, der nach dem Neuaufbau den Fokus zurückbekommt

// Verdrahtet die Karte nach dem Rendern der Akte. rerender(): baut die Akte neu.
function wireTasks(view, ticket, { rerender }) {
  const form = document.getElementById("check-form");
  const box = form ? form.parentElement : null;
  const fail = (message) => {
    if (box) stackDialog.fieldError(box, message);
    else window.stackDialog.error(message);
  };
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = document.getElementById("check-text").value.trim();
      if (!text) { stackDialog.fieldError(box, "Text erforderlich."); return; }
      try {
        await api(`/api/tickets/${ticket.id}/checklist`, { method: "POST", body: { text } });
        rerender();
      } catch (err) {
        stackDialog.fieldError(box, err.message);
      }
    });
  }
  view.querySelectorAll(".check-box").forEach((cb) => cb.addEventListener("change", async () => {
    try {
      await api(`/api/checklist/${cb.dataset.id}`, { method: "PATCH", body: { done: cb.checked } });
      rerender();
    } catch (err) {
      cb.checked = !cb.checked;
      fail(err.message);
    }
  }));
  view.querySelectorAll(".task-move").forEach((b) => b.addEventListener("click", async () => {
    try {
      await api(`/api/checklist/${b.dataset.id}`, { method: "PATCH", body: { move: b.dataset.dir } });
      taskFocusAfterRender = { id: b.dataset.id, dir: b.dataset.dir };
      rerender();
    } catch (err) {
      fail(err.message);
    }
  }));
  view.querySelectorAll(".check-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await window.stackDialog.confirm("Diese Aufgabe löschen?", { title: "Aufgabe löschen", confirmLabel: "Löschen" }))) return;
    try {
      await api(`/api/checklist/${b.dataset.id}`, { method: "DELETE" });
      rerender();
    } catch (err) {
      fail(err.message);
    }
  }));
  const fromTemplate = document.getElementById("task-from-tpl");
  if (fromTemplate) fromTemplate.addEventListener("click", () => openTasksFromTemplateDialog(ticket, rerender));
  // Nach dem Verschieben bleibt der Fokus am Pfeil (sonst springt die Tastaturbedienung an den Seitenanfang).
  if (taskFocusAfterRender) {
    const { id, dir } = taskFocusAfterRender;
    taskFocusAfterRender = null;
    const target = view.querySelector(`.task-move[data-id="${id}"][data-dir="${dir}"]:not([disabled])`) || view.querySelector(`.task-move[data-id="${id}"]:not([disabled])`);
    if (target) target.focus();
  }
}

// „Aufgaben aus Vorlage hinzufügen": Auswahl mit Suche, Vorschau der Aufgaben, Hinweis auf die Pflicht.
function openTasksFromTemplateDialog(ticket, rerender) {
  const list = taskTemplatesAvailable();
  const overlay = openDialog(`
    <h2>Aufgaben aus Vorlage hinzufügen</h2>
    <form id="tft-form" class="stack" novalidate>
      ${field(`<label for="tft-tpl">Vorlage</label>`, `<select id="tft-tpl" data-search>${list.map((tp) => `<option value="${tp.id}">${escapeHtml(tp.name)} (${tp.checklist.length} ${tp.checklist.length === 1 ? "Aufgabe" : "Aufgaben"})</option>`).join("")}</select>`, `<span class="hint">Die Aufgaben werden hinten angehängt; vorhandene bleiben.</span>`)}
      <ol class="task-preview muted" id="tft-preview" aria-label="Aufgaben der Vorlage"></ol>
      <p class="hint" id="tft-required" hidden>! Diese Vorlage verlangt, dass alle Aufgaben vor dem Schließen erledigt sind.</p>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Hinzufügen</button></div>
    </form>
  `);
  const select = overlay.querySelector("#tft-tpl");
  const paint = () => {
    const tp = list.find((x) => String(x.id) === select.value);
    overlay.querySelector("#tft-preview").innerHTML = tp ? tp.checklist.map((x) => `<li>${escapeHtml(x)}</li>`).join("") : "";
    overlay.querySelector("#tft-required").hidden = !(tp && tp.requireChecklistBeforeClose);
  };
  select.addEventListener("change", paint);
  paint();
  wireDialogForm(overlay, "#tft-form", async () => {
    const tp = list.find((x) => String(x.id) === select.value);
    if (!tp) { stackDialog.fieldError(overlay, "Bitte eine Vorlage wählen."); return; }
    const room = meta.limits.checklistItems - (ticket.checklist || []).length;
    if (tp.checklist.length > room) { stackDialog.fieldError(overlay, `Höchstens ${meta.limits.checklistItems} Aufgaben je Ticket — hier ist noch Platz für ${Math.max(room, 0)}, die Vorlage bringt ${tp.checklist.length} mit.`); return; }
    await api(`/api/tickets/${ticket.id}/checklist/from-template`, { method: "POST", body: { templateId: tp.id } });
    overlay.remove();
    flash(`${tp.checklist.length} ${tp.checklist.length === 1 ? "Aufgabe" : "Aufgaben"} aus „${tp.name}“ hinzugefügt.`);
    rerender();
  });
}

// Rückfrage vorm Lösen/Schließen, wenn die Vorlage „Aufgaben vor dem Schließen erledigen" verlangt und
// noch etwas offen ist. Liefert false (abgebrochen oder nicht erlaubt), {} (nichts zu fragen) oder
// { confirmOpenTasks: true } fürs PATCH. Ohne das Recht „Tickets bearbeiten" gibt es kein „Trotzdem".
async function confirmOpenTasksBeforeClose(ticket, status) {
  if (status !== "geloest" && status !== "geschlossen") return {};
  if (!ticket.requireChecklistBeforeClose) return {};
  const open = tasksOpenOf(ticket).length;
  if (open === 0) return {};
  const verb = status === "geloest" ? "lösen" : "schließen";
  if (!can("tickets.bearbeiten")) {
    window.stackDialog.warn(`${tasksOpenSentence(open)} Ohne das Recht „Tickets bearbeiten“ lässt sich das Ticket nicht ${verb}.`);
    return false;
  }
  const ok = await window.stackDialog.confirm(`${tasksOpenSentence(open)} Trotzdem ${verb}?`, { title: "Aufgaben noch offen", confirmLabel: `Trotzdem ${verb}` });
  return ok ? { confirmOpenTasks: true } : false;
}

// --- Zeilen-Editor für die Aufgaben einer Ticket-Vorlage (Verwaltung) ---------------------------------------
// Eine Zeile je Aufgabe mit Pfeilen und Entfernen, statt eines Textfelds „ein Punkt je Zeile". Die Verwaltung
// speichert automatisch: nach jeder Änderung löst der Editor ein input-Ereignis am Formular aus.

// Eine Stelle verschieben; liefert eine neue Liste (am Rand unverändert). Rein, in test/d3-aufgaben-ui.test.js geprüft.
function moveInList(list, index, dir) {
  const to = dir === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list.slice();
  const out = list.slice();
  [out[index], out[to]] = [out[to], out[index]];
  return out;
}

function taskEditRowHtml(text, index, count) {
  const n = index + 1;
  return `<li class="task-edit-row">
    <input class="task-edit-input" maxlength="200" value="${escapeHtml(text)}" aria-label="Aufgabe ${n}" placeholder="Aufgabe ${n}">
    <button type="button" class="btn-icon task-edit-move" data-dir="up" title="Nach oben" aria-label="Aufgabe ${n} nach oben"${index === 0 ? " disabled" : ""}>${TASK_UP_ICON}</button>
    <button type="button" class="btn-icon task-edit-move" data-dir="down" title="Nach unten" aria-label="Aufgabe ${n} nach unten"${index === count - 1 ? " disabled" : ""}>${TASK_DOWN_ICON}</button>
    <button type="button" class="btn-icon task-edit-remove" title="Aufgabe entfernen" aria-label="Aufgabe ${n} entfernen">${TRASH_ICON}</button>
  </li>`;
}

// items: Liste von Texten; max: Obergrenze je Ticket.
function taskEditorHtml(items, { id = "task-editor", label = "Aufgaben", max = 50 } = {}) {
  const rows = (items && items.length ? items : []).map((x, i, a) => taskEditRowHtml(x, i, a.length)).join("");
  return `<div class="field task-editor is-full" id="${id}" data-max="${max}">
    <span class="field-label" id="${id}-label">${escapeHtml(label)}</span>
    <ol class="task-edit-list" aria-labelledby="${id}-label">${rows}</ol>
    <div class="toolbar"><button type="button" class="btn btn-ghost btn-sm task-edit-add">${PLUS_ICON} Aufgabe hinzufügen</button></div>
    <span class="hint">Höchstens ${max}, in dieser Reihenfolge. Leere Zeilen fallen weg. Beim Anlegen eines Tickets werden sie zu Aufgaben.</span>
  </div>`;
}

// Liest die Texte (getrimmt, ohne leere Zeilen) in Reihenfolge.
function readTaskEditor(root) {
  return [...root.querySelectorAll(".task-edit-input")].map((i) => i.value.trim()).filter(Boolean);
}

// Verdrahtet den Editor; onChange() wird nach jeder Änderung gerufen (hier: input-Ereignis ans Formular).
function wireTaskEditor(root, { onChange = () => {} } = {}) {
  const list = root.querySelector(".task-edit-list");
  const max = Number(root.dataset.max) || 50;
  const addBtn = root.querySelector(".task-edit-add");
  const values = () => [...list.querySelectorAll(".task-edit-input")].map((i) => i.value);
  // Neu aufbauen (Beschriftungen, Pfeile am Rand), danach den Fokus auf (index, was) setzen.
  const paint = (items, focus) => {
    list.innerHTML = items.map((x, i, a) => taskEditRowHtml(x, i, a.length)).join("");
    addBtn.disabled = items.length >= max;
    if (focus) {
      const row = list.children[focus.index];
      const target = row && (focus.what === "input" ? row.querySelector("input") : row.querySelector(`.task-edit-move[data-dir="${focus.dir}"]:not([disabled])`) || row.querySelector(".task-edit-move:not([disabled])") || row.querySelector("input"));
      if (target) target.focus();
    }
  };
  paint(values());
  addBtn.addEventListener("click", () => {
    const items = values();
    if (items.length >= max) return;
    items.push("");
    paint(items, { index: items.length - 1, what: "input" });
    onChange();
  });
  list.addEventListener("click", (e) => {
    const row = e.target.closest(".task-edit-row");
    if (!row) return;
    const index = [...list.children].indexOf(row);
    const move = e.target.closest(".task-edit-move");
    if (move) {
      paint(moveInList(values(), index, move.dataset.dir), { index: move.dataset.dir === "up" ? index - 1 : index + 1, what: "move", dir: move.dataset.dir });
      onChange();
    } else if (e.target.closest(".task-edit-remove")) {
      const items = values();
      items.splice(index, 1);
      paint(items, items.length ? { index: Math.min(index, items.length - 1), what: "input" } : null);
      if (!items.length) addBtn.focus();
      onChange();
    }
  });
  // Enter in einer Zeile legt darunter eine neue an (statt das Formular abzuschicken).
  list.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || !e.target.classList.contains("task-edit-input")) return;
    e.preventDefault();
    const index = [...list.children].indexOf(e.target.closest(".task-edit-row"));
    const items = values();
    if (items.length >= max) return;
    items.splice(index + 1, 0, "");
    paint(items, { index: index + 1, what: "input" });
    onChange();
  });
}
