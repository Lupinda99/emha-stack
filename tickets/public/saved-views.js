// Gespeicherte Ansichten der Ticketliste (2026-09-23): eine Chipreihe „Ansichten" über der
// Zuständigkeitsleiste. Ein Klick setzt eine fertige Filterkombination, statt sie aus Zuständigkeit,
// Status und weiteren Filtern zusammenzuklicken.
//
//   - Eingebaute Ansichten stehen hier im Code und gelten für alle.
//   - Eigene Ansichten liegen serverseitig je Benutzer (GET/POST /api/views, PUT/DELETE
//     /api/views/:id, lib/saved-views.js) und sind damit auf jedem Gerät da.
//   - Aktiv ist die Ansicht, deren Filter gerade gilt — abgeleitet, nicht gemerkt: ändert jemand
//     danach von Hand einen Filter, ist automatisch keine Ansicht mehr aktiv.
//
// Wird VOR app.js geladen und definiert nur Funktionen; die benutzten Helfer (api, escapeHtml,
// openDialog, ticketFilter, renderTickets …) kommen zur Laufzeit aus app.js.

// Die Schlüssel, die eine Ansicht speichern darf — dieselbe Liste prüft der Server.
const VIEW_QUERY_KEYS = [
  "status", "customerId", "assignee", "teamId", "unassigned", "q",
  "priority", "tagId", "category", "contractId", "source", "from", "to",
  "sla", "dueToday", "unbilled", "staleDays", "sort", "dir",
];
const VIEW_SORT_KEYS = ["sort", "dir"];
const LEGACY_VIEWS_KEY = "tickets.savedFilters";

let savedViews = []; // [{ id, name, query: {…} }]
let savedViewsLoaded = false;
let savedViewsError = false;
let legacyViewsChecked = false;

function builtinViews() {
  const views = [];
  if (me.username) views.push({ key: "mine", name: "Meine offenen", filter: { status: "open", assignee: me.username } });
  views.push({ key: "unassigned", name: "Nicht zugewiesen", filter: { status: "open", unassigned: "1" } });
  // Die Werkstatt-Gruppe gibt es nicht überall — die Ansicht erscheint nur, wenn sie gepflegt ist.
  const werkstatt = teamsCache.find((t) => t.active && String(t.name || "").trim().toLowerCase() === "werkstatt");
  if (werkstatt) views.push({ key: "werkstatt", name: "Werkstatt", filter: { status: "open", teamId: String(werkstatt.id) } });
  views.push(
    // Gemessen am letzten Statuswechsel (Server: staleDays), nicht an der letzten Notiz.
    { key: "waiting", name: "Wartet auf Kunde > 3 Tage", filter: { status: "wartet_kunde", staleDays: "3" } },
    { key: "sla", name: "SLA in Gefahr", filter: { sla: "gefahr" } },
    { key: "due", name: "Heute fällig", filter: { status: "open", dueToday: "1" } },
    { key: "unbilled", name: "Gelöst, nicht abgerechnet", filter: { unbilled: "1" } },
  );
  return views;
}

function ownViews() {
  return savedViews.map((v) => ({ key: `own-${v.id}`, id: v.id, name: v.name, filter: pickViewQuery(v.query), own: true }));
}

// Nur bekannte Schlüssel mit Wert; Sortierung nur, wenn sie vom Standard abweicht.
function pickViewQuery(source) {
  const out = {};
  for (const k of VIEW_QUERY_KEYS) {
    const v = source && source[k];
    if (v === undefined || v === null || v === "") continue;
    if (k === "sort" && v === EMPTY_FILTER.sort) continue;
    if (k === "dir" && v === EMPTY_FILTER.dir) continue;
    out[k] = String(v);
  }
  return out;
}

// Passt der aktuelle Filter zu einer Ansicht? Sortierung zählt nur, wenn die Ansicht eine
// gespeichert hat. Ein Kunde, der nur aus dem Kundenkontext der Shell kommt, bricht eine Ansicht
// ohne Kunden nicht (so wie die Kacheln der Übersicht ihn auch mitnehmen).
function viewMatches(view) {
  const cur = pickViewQuery(ticketFilter);
  const want = view.filter;
  return VIEW_QUERY_KEYS.every((k) => {
    if (VIEW_SORT_KEYS.includes(k) && !want.sort && !want.dir) return true;
    if (k === "customerId" && !want.customerId) return !cur.customerId || String(cur.customerId) === String(contextCustomerId || "");
    return (cur[k] || "") === (want[k] || "");
  });
}

// Eigene zuerst: deckt sich eine eigene Ansicht mit einer eingebauten, soll ihr ⋯-Menü erreichbar sein.
function activeViewKey() {
  const hit = [...ownViews(), ...builtinViews()].find(viewMatches);
  return hit ? hit.key : null;
}

function applyView(view) {
  const base = { ...EMPTY_FILTER, customerId: contextCustomerId || "" };
  ticketFilter = viewMatches(view) ? base : { ...base, ...view.filter, page: 1 };
  renderTickets();
}

async function loadSavedViews({ force = false } = {}) {
  if (savedViewsLoaded && !force) return;
  try {
    const data = await api("/api/views");
    savedViews = Array.isArray(data.views) ? data.views : [];
    savedViewsLoaded = true;
    savedViewsError = false;
  } catch {
    savedViewsError = true;
    return;
  }
  if (!legacyViewsChecked) {
    legacyViewsChecked = true;
    if (await importLegacyViews()) await loadSavedViews({ force: true });
  }
}

// Einmalige Übernahme: bis 2026-09-23 lagen eigene Ansichten in den Console-Prefs
// (savedFilters.tickets) bzw. ersatzweise im Browser, als Abfragezeichenkette. Sie werden hier
// angelegt und an der alten Stelle entfernt. Ein Name, den es schon gibt (409), gilt als übernommen
// — ein zweiter Durchlauf richtet also keinen Schaden an.
async function importLegacyViews() {
  const legacy = [];
  let inPrefs = false;
  try {
    const res = await fetch("/api/console/prefs", { headers: { accept: "application/json" } });
    if (res.ok) {
      const data = await res.json();
      const prefs = data.prefs || data;
      const list = (prefs.savedFilters && prefs.savedFilters.tickets) || [];
      if (Array.isArray(list) && list.length) { legacy.push(...list); inPrefs = true; }
    }
  } catch { /* keine Console auf diesem Host */ }
  let inLocal = false;
  try {
    const list = JSON.parse(localStorage.getItem(LEGACY_VIEWS_KEY) || "[]");
    if (Array.isArray(list) && list.length) { legacy.push(...list); inLocal = true; }
  } catch { /* gesperrter Speicher */ }
  if (!legacy.length) return false;
  let allDone = true;
  let created = 0;
  for (const old of legacy) {
    if (!old || typeof old.name !== "string" || !old.name.trim()) continue;
    const params = new URLSearchParams(typeof old.query === "string" ? old.query : "");
    const query = pickViewQuery(Object.fromEntries(params));
    const res = await fetch("/api/views", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: old.name.trim().slice(0, 60), query }),
    }).catch(() => null);
    if (res && res.status === 201) created += 1;
    else if (!res || res.status !== 409) allDone = false;
  }
  if (allDone) {
    if (inPrefs) {
      await fetch("/api/console/prefs", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ savedFilters: { tickets: null } }),
      }).catch(() => null);
    }
    if (inLocal) { try { localStorage.removeItem(LEGACY_VIEWS_KEY); } catch { /* egal */ } }
  }
  return created > 0;
}

function savedViewsHtml() {
  const active = activeViewKey();
  const chip = (v) => {
    const on = v.key === active;
    return `<button type="button" class="chip view-chip" data-view="${escapeHtml(v.key)}" aria-pressed="${on}">${on ? CHECK_ICON : ""}${escapeHtml(v.name)}</button>`;
  };
  // Das ⋯-Menü sitzt direkt hinter der aktiven eigenen Ansicht.
  const menu = (v) => `<div class="more-menu view-menu">
      <button type="button" class="chip view-more" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="view-menu-list" aria-label="Ansicht „${escapeHtml(v.name)}“: Umbenennen oder Löschen" title="Umbenennen oder Löschen">${MORE_ICON}</button>
      <div class="menu more-menu-list is-left" id="view-menu-list" role="menu" hidden>
        <button type="button" class="menu-item" role="menuitem" data-view-act="rename" data-view-id="${v.id}">Umbenennen</button>
        <button type="button" class="menu-item" role="menuitem" data-view-act="delete" data-view-id="${v.id}">Löschen</button>
      </div>
    </div>`;
  const own = ownViews();
  return `<div class="chips view-chips scroll-row no-print" role="group" aria-label="Ansichten">
    <span class="chip-group-label">Ansichten</span>
    ${builtinViews().map(chip).join("")}
    ${own.length ? `<span class="bar-sep" aria-hidden="true"></span><span class="chip-group-label">Eigene</span>${own.map((v) => chip(v) + (v.key === active ? menu(v) : "")).join("")}` : ""}
    <button type="button" class="chip view-save" id="save-view-btn">${PLUS_ICON} Ansicht speichern</button>
    ${savedViewsError ? `<span class="hint">! Eigene Ansichten gerade nicht erreichbar.</span>` : ""}
  </div>`;
}

function wireSavedViews(scope) {
  const all = [...builtinViews(), ...ownViews()];
  scope.querySelectorAll(".view-chip").forEach((b) =>
    b.addEventListener("click", () => {
      const v = all.find((x) => x.key === b.dataset.view);
      if (v) applyView(v);
    })
  );
  scope.querySelector("#save-view-btn")?.addEventListener("click", () => openSaveViewDialog());
  scope.querySelectorAll("[data-view-act]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = savedViews.find((x) => String(x.id) === b.dataset.viewId);
      if (!v) return;
      if (b.dataset.viewAct === "rename") openRenameViewDialog(v);
      else deleteSavedView(v);
    })
  );
}

// Klartext der aktuellen Filter für den Speichern-Dialog.
function describeListFilter() {
  const f = ticketFilter;
  return [
    f.status ? `Status ${f.status === "open" ? "alle aktiven" : splitList(f.status).map((x) => STATUS_LABELS[x] || x).join(" oder ")}` : "",
    f.customerId ? `Kunde ${customerName(f.customerId)}` : "",
    f.assignee ? `Zuständig ${splitList(f.assignee).map(userLabel).join(" oder ")}` : "",
    f.teamId ? `Gruppe ${splitList(f.teamId).map((id) => (teamsCache.find((t) => String(t.id) === id) || {}).name || id).join(" oder ")}` : "",
    f.unassigned ? "nicht zugewiesen" : "",
    f.q ? `Suche „${f.q}“` : "",
    ...activeExtraChips().filter((c) => c.key !== "timeDay").map((c) => `${c.label}: ${c.value(c.raw)}`),
  ].filter(Boolean).join(" · ");
}

function openSaveViewDialog() {
  const query = pickViewQuery(ticketFilter);
  const filterKeys = Object.keys(query).filter((k) => !VIEW_SORT_KEYS.includes(k));
  if (!filterKeys.length) {
    const info = openDialog(`<h2>Nichts zu speichern</h2><p>Es ist gerade kein Filter gesetzt. Zuerst filtern, dann die Ansicht speichern.</p><div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Schließen</button></div>`);
    info.querySelector("#dlg-cancel").addEventListener("click", () => info.remove());
    return;
  }
  const overlay = openDialog(`
    <h2>Ansicht speichern</h2>
    <p class="muted">Gespeichert wird der aktuelle Filter${query.sort ? " samt Sortierung" : ""}: ${escapeHtml(describeListFilter())}</p>
    <form id="view-form" class="stack">
      ${field(`<label for="vf-name">Name <span aria-hidden="true">*</span></label>`, `<input id="vf-name" required maxlength="60" placeholder="z. B. Meine kritischen" autocomplete="off">`, `<span class="hint">Nur für dich sichtbar, auf jedem Gerät.</span>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Speichern</button></div>
    </form>
  `);
  wireDialogForm(overlay, "#view-form", async () => {
    const name = overlay.querySelector("#vf-name").value.trim();
    if (!name) { showFormError(overlay, "Name erforderlich."); return; }
    await api("/api/views", { method: "POST", body: { name, query } });
    overlay.remove();
    await loadSavedViews({ force: true });
    flash(`Ansicht „${name}“ gespeichert.`);
    await renderTickets();
    drainFlash();
  });
}

function openRenameViewDialog(v) {
  const overlay = openDialog(`
    <h2>Ansicht umbenennen</h2>
    <form id="view-rename-form" class="stack">
      ${field(`<label for="vr-name">Name <span aria-hidden="true">*</span></label>`, `<input id="vr-name" required maxlength="60" value="${escapeHtml(v.name)}" autocomplete="off">`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Speichern</button></div>
    </form>
  `);
  const input = overlay.querySelector("#vr-name");
  input.select();
  wireDialogForm(overlay, "#view-rename-form", async () => {
    const name = input.value.trim();
    if (!name) { showFormError(overlay, "Name erforderlich."); return; }
    await api(`/api/views/${v.id}`, { method: "PUT", body: { name, query: v.query } });
    overlay.remove();
    await loadSavedViews({ force: true });
    flash(`Ansicht heißt jetzt „${name}“.`);
    await renderTickets();
    drainFlash();
  });
}

async function deleteSavedView(v) {
  if (!(await confirmDialog(`Ansicht „${v.name}“ löschen? Die Tickets bleiben unberührt.`, "Löschen"))) return;
  try {
    await api(`/api/views/${v.id}`, { method: "DELETE" });
    await loadSavedViews({ force: true });
    flash(`Ansicht „${v.name}“ gelöscht.`);
  } catch (err) {
    flash(err.message, "warn");
  }
  await renderTickets();
  drainFlash();
}
