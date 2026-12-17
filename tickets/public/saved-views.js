// Gespeicherte Ansichten der Ticketliste (2026-09-23; seit dem Umbau 2026-09-30 als Gruppe
// „Ansichten" in der Seitenleiste, Verwalten im Menü „Ansicht" der Werkzeugleiste). Eine Auswahl
// setzt eine fertige Filterkombination, statt sie aus Zuständigkeit, Status und weiteren Filtern
// zusammenzuklicken.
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
  // „Meine offenen" und „Nicht zugewiesen" sind Einträge der Seitenleiste (?umfang=mir,
  // ?umfang=alle&unassigned=1) — als Ansicht gäbe es sie doppelt.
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

// Umfang-Umschalter (Navigation Welle 3, Voraussetzung „Meine Gruppen"): Mir zugewiesen · Meine
// Gruppen · Alle als `?umfang=` in der Adresse, Vorgabe „mir" bei jedem unbekannten Wert. „Meine
// Gruppen" ohne Mitgliedschaft liefert `noTeams: true` statt einer sinnlosen leeren Team-Auswahl —
// die Oberfläche zeigt dafür einen Hinweis mit Link zur Gruppenpflege statt einer leeren Liste ohne
// Erklärung (Review Focus 4).
function scopeFilter(umfang, me) {
  const teamIds = (me && me.teamIds) || [];
  if (umfang === "gruppen") return teamIds.length ? { status: "open", teamId: teamIds.join(",") } : { status: "open", noTeams: true };
  if (umfang === "alle") return { status: "open" };
  return { status: "open", assignee: (me && me.username) || "" };
}

// Listenfilter aus der Hash-Abfrage (Design-Runde 3, erweitert Navigation Welle 3): `umfang=` wird
// zuerst ausgewertet (scopeFilter), danach legen sich `view=<Schlüssel einer eingebauten Ansicht>`,
// `sla=` (gefaehrdet = verletzt ODER bald fällig wie die eingebaute Ansicht „SLA in Gefahr", gerissen
// = verletzt, bald = bald fällig), `unassigned=1` und `timeDay=`/`timeAuthor=` (Kennzahl „Heute
// erfasst", Fix-Runde: derselbe Filter wie die Chip „Tätigkeit am" darüber. Liefert nur die
// Filterfelder (ohne Kunde und ohne gespeicherte Zuständigkeit) oder null, wenn nichts passt — ein
// unbekannter Wert bei view=/sla= ändert die Liste nicht, ein unbekannter Wert bei umfang= fällt auf
// „mir" zurück.
const HASH_SLA = { gefaehrdet: "gefahr", "gefährdet": "gefahr", gefahr: "gefahr", gerissen: "verletzt", verletzt: "verletzt", bald: "bald_faellig", bald_faellig: "bald_faellig" };
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
function hashListFilter(query, views, me) {
  const params = new URLSearchParams(query || "");
  const out = {};
  const umfang = (params.get("umfang") || "").trim();
  if (umfang) Object.assign(out, scopeFilter(umfang, me));
  const viewKey = (params.get("view") || "").trim();
  const view = viewKey ? (views || []).find((v) => v.key === viewKey) : null;
  if (view) Object.assign(out, view.filter);
  // Eigene Ansicht aus der Seitenleiste (`view=u<id>`): ihr Filter liegt serverseitig und ist beim
  // Auswerten der Adresse oft noch nicht geladen — renderTickets() löst `ownView` nach dem Laden auf
  // (resolvePendingOwnView), genau einmal je Aufruf der Adresse.
  else if (/^u\d{1,9}$/.test(viewKey)) out.ownView = viewKey.slice(1);
  const sla = HASH_SLA[(params.get("sla") || "").trim().toLowerCase()];
  if (sla) out.sla = sla;
  if (params.get("unassigned") === "1") out.unassigned = "1";
  const timeDay = (params.get("timeDay") || "").trim();
  // „Heute erfasst“ zählt die Zeit des Tages über ALLE Status (auch ein am selben Tag gelöstes Ticket) — das Ziel zeigt
  // dieselbe Menge, nicht nur die aktiven (Zahl = Liste).
  if (ISO_DAY_RE.test(timeDay)) { out.timeDay = timeDay; out.status = ""; }
  if (params.get("timeAuthor") === "me") out.timeAuthor = "me";
  return Object.keys(out).length ? out : null;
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

// Eigene zuerst: deckt sich eine eigene Ansicht mit einer eingebauten, soll ihr Umbenennen/Löschen
// im Menü „Ansicht" erreichbar sein.
function activeViewKey() {
  const hit = [...ownViews(), ...builtinViews()].find(viewMatches);
  return hit ? hit.key : null;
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

// Menü „Ansicht ▾" (Umbau Arbeitsansichten 2026-09-30): eingebaute und eigene Ansichten stehen als
// Gruppe „Ansichten" in der Seitenleiste (sidebarViewItems unten); hier bleibt nur das Verwalten —
// den aktuellen Filter speichern und eine gerade aktive eigene Ansicht umbenennen oder löschen. Die
// frühere Auswahl „Ansicht" mit Zuständigkeit entfällt: den Umfang wählt die Seitenleiste, Gruppe
// und Person stehen unter „Weitere Filter".
const VIEW_CHEVRON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';

function viewMenuHtml() {
  const active = activeViewKey();
  const hit = active ? [...ownViews(), ...builtinViews()].find((v) => v.key === active) : null;
  const ownActive = hit && hit.own ? hit : null;
  return `<div class="more-menu view-menu">
      <button type="button" class="btn btn-ghost btn-sm" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="view-menu-list">Ansicht ${VIEW_CHEVRON}</button>
      <div class="menu more-menu-list" id="view-menu-list" role="menu" hidden>
        ${hit ? `<div class="menu-label">Aktiv: ${escapeHtml(hit.name)}</div>` : ""}
        <button type="button" class="menu-item" role="menuitem" data-view-act="save">Aktuellen Filter als Ansicht speichern …</button>
        ${ownActive ? `<button type="button" class="menu-item" role="menuitem" data-view-act="rename" data-view-id="${ownActive.id}">„${escapeHtml(ownActive.name)}“ umbenennen …</button>
        <button type="button" class="menu-item is-danger" role="menuitem" data-view-act="delete" data-view-id="${ownActive.id}">„${escapeHtml(ownActive.name)}“ löschen</button>` : ""}
      </div>
    </div>
    ${savedViewsError ? `<span class="hint">! Eigene Ansichten gerade nicht erreichbar.</span>` : ""}`;
}

function wireViewMenu(scope) {
  scope.querySelectorAll("[data-view-act]").forEach((b) =>
    b.addEventListener("click", () => {
      if (b.dataset.viewAct === "save") { openSaveViewDialog(); return; }
      const v = savedViews.find((x) => String(x.id) === b.dataset.viewId);
      if (!v) return;
      if (b.dataset.viewAct === "rename") openRenameViewDialog(v);
      else deleteSavedView(v);
    })
  );
}

// `?view=u<id>` (Seitenleiste): den Filter der eigenen Ansicht setzen — wie eine eingebaute Ansicht über
// hashListFilter, nur nach dem Laden der Ansichten. render() tut das einmal zentral für Liste, Board und
// Planung (Review 2026-10-01, Befund 1); weitere Angaben der Adresse (`extra`, z. B. `sla=`) gelten danach
// wie bei eingebauten Ansichten. Unbekannte Kennung: Auswahl wie ohne Ansicht.
function resolvePendingOwnView(extra = {}) {
  if (!ticketFilter.ownView) return;
  const v = savedViews.find((x) => String(x.id) === String(ticketFilter.ownView));
  if (!v) { ticketFilter = { ...ticketFilter, ownView: "" }; return; }
  const { ownView, noTeams, ...rest } = extra || {};
  ticketFilter = { ...ticketFilter, ...pickViewQuery(v.query), ...rest, ownView: "", page: 1 };
}
// Nennt die Adresse eine Ansicht (`view=`), vorher die eigenen Ansichten und die Gruppen laden (die
// eingebaute „Werkstatt" braucht sie) — dann gilt ihr Filter in allen drei Reitern und der Kopf kennt
// ihren Namen schon beim ersten Laden (Review 2026-10-01, Befund 3).
async function loadViewsForQuery(query) {
  if (!(new URLSearchParams(query || "").get("view") || "").trim()) return;
  await Promise.all([loadSavedViews(), teamsCache.length ? null : loadTeams().catch(() => [])]);
}

// --- Vertrag mit der Seitenleiste (Paket R, shared/work-shell.js) -----------------------------------
// sidebarViewItems() liefert die Gruppe „Ansichten": eingebaute und eigene Ansichten als Links in die
// Liste. Aktiv ist der Eintrag, dessen Schlüssel in der Adresse steht (`view=`), und nur auf Liste,
// Board oder Planung — in einer Akte ist keine Ansicht „aktuell". Nach Speichern, Umbenennen und
// Löschen feuert `tickets:views-changed`, die Leiste zeichnet dann neu.
function sidebarViewItemsFrom(builtins, own, hash) {
  const raw = String(hash || "").replace(/^#\/?/, "");
  const [path, query] = raw.split("?");
  const [tab, id] = path.split("/");
  const onList = ["tickets", "board", "planung"].includes(tab) && !id;
  const current = onList ? (new URLSearchParams(query || "").get("view") || "").trim() : "";
  const item = (key, label) => ({ key, label, href: `#/tickets?view=${encodeURIComponent(key)}`, current: current !== "" && current === key });
  return [...(builtins || []).map((v) => item(v.key, v.name)), ...(own || []).map((v) => item(`u${v.id}`, v.name))];
}
function notifyViewsChanged() {
  document.dispatchEvent(new Event("tickets:views-changed"));
}
// Das erste Laden (eigene Ansichten, Gruppe „Werkstatt" der eingebauten) stößt der Rahmen an
// (work-shell-ui.js nach appReady) — hier nur die Einträge aus dem, was schon da ist.
function sidebarViewItems() {
  return sidebarViewItemsFrom(builtinViews(), savedViews, location.hash);
}

// Klartext der aktuellen Filter für den Speichern-Dialog.
function describeListFilter() {
  const f = ticketFilter;
  return [
    f.status ? `Status ${f.status === "open" ? "alle aktiven" : splitList(f.status).map((x) => STATUS_LABELS[x] || x).join(" oder ")}` : "",
    f.customerId && customerFilterSet() ? `Kunde ${customerName(Number(f.customerId))}` : "",
    f.assignee ? `Zuständig ${splitList(f.assignee).map(userLabel).join(" oder ")}` : "",
    f.teamId ? `Team ${splitList(f.teamId).map((id) => (teamsCache.find((t) => String(t.id) === id) || {}).name || id).join(" oder ")}` : "",
    f.unassigned ? "nicht zugewiesen" : "",
    f.q ? `Suche „${f.q}“` : "",
    ...activeExtraChips().filter((c) => c.key !== "timeDay").map((c) => `${c.label}: ${c.value(c.raw)}`),
  ].filter(Boolean).join(" · ");
}

function openSaveViewDialog() {
  const query = pickViewQuery(ticketFilter);
  // Der Kunde aus dem Kundenchip der Shell ist Kontext, kein Teil der Ansicht (Review 2026-10-01,
  // Befund 11) — gespeichert wird nur ein unter „Weitere Filter" ausdrücklich anderer Kunde.
  if (!customerFilterSet()) delete query.customerId;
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
    if (!name) { stackDialog.fieldError(overlay, "Name erforderlich."); return; }
    const created = await api("/api/views", { method: "POST", body: { name, query } });
    overlay.remove();
    await loadSavedViews({ force: true });
    notifyViewsChanged();
    flash(`Ansicht „${name}“ gespeichert.`);
    // Die neue Ansicht ist ab jetzt die aktive — über ihre Adresse, damit die Seitenleiste sie markiert.
    if (created && created.id) navigate(`#/tickets?view=u${created.id}`);
    else await renderTickets();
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
    if (!name) { stackDialog.fieldError(overlay, "Name erforderlich."); return; }
    await api(`/api/views/${v.id}`, { method: "PUT", body: { name, query: v.query } });
    overlay.remove();
    await loadSavedViews({ force: true });
    notifyViewsChanged();
    flash(`Ansicht heißt jetzt „${name}“.`);
    await renderTickets();
  });
}

async function deleteSavedView(v) {
  if (!(await confirmDialog(`Ansicht „${v.name}“ löschen? Die Tickets bleiben unberührt.`, "Löschen"))) return;
  try {
    await api(`/api/views/${v.id}`, { method: "DELETE" });
    await loadSavedViews({ force: true });
    // Steht die gelöschte Ansicht in der Adresse, fällt nur dieser Teil weg — der Filter bleibt stehen.
    const [path, query] = location.hash.split("?");
    const qp = new URLSearchParams(query || "");
    if (qp.get("view") === `u${v.id}`) {
      qp.delete("view");
      if (![...qp.keys()].length) qp.set("umfang", "alle");
      history.replaceState(null, "", `${path}?${qp}`);
      // Kopf, Reiter und „zurück zur Liste" lesen die Adresse aus diesen beiden (app.js render()).
      if (currentQuery) currentQuery = qp.toString();
      if (lastListHash) lastListHash = location.hash;
    }
    notifyViewsChanged();
    flash(`Ansicht „${v.name}“ gelöscht.`);
  } catch (err) {
    flash(err.message, "warn");
  }
  await renderTickets();
}

// Mitglieder-Auswahl einer Gruppe (Live-Check M4, 2026-09-29). Zwei verschiedene Konten können
// denselben Anzeigenamen tragen (etwa ein Admin- und ein Arbeitskonto derselben Person) — die
// Liste zeigte dann zweimal denselben Namen ohne Unterschied. Rein, ohne DOM:
//   - je Benutzername genau ein Eintrag (auch wenn die Nutzerliste ihn doppelt liefert),
//   - gleiche Anzeigenamen bekommen den Benutzernamen dazu: „Name (username)",
//   - Mitglieder, die (noch) nicht in der Nutzerliste stehen, bleiben als Eintrag erhalten —
//     sonst entfernte sie das nächste Speichern still aus der Gruppe.
function teamMemberChoices(users, members) {
  const current = new Set((members || []).map(String));
  const byUser = new Map();
  for (const u of users || []) {
    if (!u || !u.username || byUser.has(u.username)) continue;
    byUser.set(u.username, { username: u.username, name: String(u.name || "").trim() || u.username });
  }
  for (const m of current) if (!byUser.has(m)) byUser.set(m, { username: m, name: m });
  const list = [...byUser.values()];
  const seen = new Map();
  for (const e of list) { const k = e.name.toLowerCase(); seen.set(k, (seen.get(k) || 0) + 1); }
  return list
    .map((e) => ({
      username: e.username,
      label: seen.get(e.name.toLowerCase()) > 1 && e.name !== e.username ? `${e.name} (${e.username})` : e.name,
      checked: current.has(e.username),
    }))
    .sort((a, b) => a.label.localeCompare(b.label, "de") || a.username.localeCompare(b.username, "de"));
}
