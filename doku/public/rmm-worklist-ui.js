// RMM-Arbeitslisten (Tiefe-Runde, Paket rmm-tiefe, 2026-09-26):
//   #/rmm/alarme   Alarm-Arbeitsliste über alle Kunden mit Filtern, Mehrfachauswahl und Verlauf (R4)
//   #/rmm/wartung  Wartungsfenster je Gerät, Standort oder Kunde (R6)
//   #/rmm/checks   Checks per Formular statt JSON, Geltungsbereich, Ausnahmen, Vorlagen (R5)
//
// Geladen nach app.js und rmm-tools-ui.js; nutzt deren Helfer (api, escapeHtml, can, rmmDialog,
// rmmStatusBadge, severityBadgeHtml, SEVERITY_LABELS, setHeaderPath, loadingHtml).
"use strict";

const WL_STATUS = { open: ["danger", "offen"], acknowledged: ["warn", "bestätigt"], suppressed: ["info", "unterdrückt"], resolved: ["ok", "aufgelöst"] };
// Status in der Adresse (deutsch, lesbar) ↔ API. "" = offene und bestätigte Alarme (Vorgabe): genau die, die die Seitenleiste, die Reiter
// und die Zahlen des Dashboards zählen — unterdrückte Alarme ruhen und stehen erst unter „Mit unterdrückten" / „Nur unterdrückt" (Abnahme M2).
const WL_STATUS_HASH = { active: "", live: "mit-unterdrueckten", open: "offen", acknowledged: "bestaetigt", suppressed: "unterdrueckt", resolved: "aufgeloest", all: "alle" };
const WL_STATUS_LABEL = { active: "Offen oder bestätigt", live: "Mit unterdrückten", open: "Nur offen", acknowledged: "Nur bestätigt", suppressed: "Nur unterdrückt", resolved: "Aufgelöst", all: "Alle" };
const WL_AGES = [["", "Jedes Alter"], ["1", "Älter als 1 Stunde"], ["24", "Älter als 1 Tag"], ["72", "Älter als 3 Tage"], ["168", "Älter als 7 Tage"]];
const WL_PAGE = 50;
const WL_SUPPRESS = [["1", "1 Stunde"], ["4", "4 Stunden"], ["24", "1 Tag"], ["72", "3 Tage"], ["168", "7 Tage"], ["until", "bis Zeitpunkt …"]];

function wlAge(iso) {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / 1440)} Tage`;
}
// Abstand zweier Zeitpunkte in Worten (zuletzt installiertes Update → Alarm).
function wlAgeBetween(fromIso, toIso) {
  const min = Math.max(0, Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 60000));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / 1440)} Tage`;
}
function wlDateTime(iso) {
  return iso ? window.stackFormat.dateTime(iso) : "";
}
// Wert für <input type="datetime-local"> in Ortszeit.
function wlLocalInput(date) {
  const d = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}
function wlStatusBadge(a) {
  const [kind, text] = WL_STATUS[a.status] || ["info", a.status];
  return rmmStatusBadge(kind, a.status === "suppressed" && a.suppressed_until ? `${text} bis ${wlDateTime(a.suppressed_until)}` : text);
}
function wlMaintBadge() {
  return `<span class="badge badge-info">‖ Wartung</span>`;
}

// ============================================================================
// R4 — Alarm-Arbeitsliste
// ============================================================================

let wlState = null;

function wlFiltersFromQuery(query) {
  const q = query || new URLSearchParams();
  const statusByHash = Object.fromEntries(Object.entries(WL_STATUS_HASH).map(([k, v]) => [v, k]));
  return {
    q: q.get("q") || "", customer: q.get("kunde") || "", type: q.get("art") || "",
    severity: (q.get("schwere") || "").split(",").filter((s) => SEVERITY_LABELS[s]),
    status: statusByHash[q.get("status") || ""] || "active", age: q.get("alter") || "",
    page: Math.max(1, Number.parseInt(q.get("seite"), 10) || 1), alarm: q.get("alarm") || "",
  };
}
// D7 (Abschluss-Fixrunde): dieselbe Arbeitsliste auch in Kunde › Alarme, fest auf den Kunden
// (wlState.opts.fixedCustomer); die Adresse bleibt dann beim Kunden (opts.baseHash). RMM › Alarme
// selbst hat keine Kundenauswahl mehr.
function wlHash(f) {
  const opts = (wlState && wlState.opts) || {};
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.type) p.set("art", f.type);
  if (f.severity.length) p.set("schwere", f.severity.join(","));
  if (f.status !== "active") p.set("status", WL_STATUS_HASH[f.status]);
  if (f.age) p.set("alter", f.age);
  if (f.page > 1) p.set("seite", String(f.page));
  const qs = p.toString();
  return `${opts.baseHash || "#/rmm/alarme"}${qs ? `?${qs}` : ""}`;
}
function wlApiUrl(f, offset = (f.page - 1) * WL_PAGE, limit = WL_PAGE) {
  const p = new URLSearchParams({ meta: "1", limit: String(limit), offset: String(offset), status: f.status });
  if (f.q) p.set("q", f.q);
  if (f.customer) p.set("customer_id", f.customer);
  if (f.type) p.set("check_type", f.type);
  if (f.severity.length) p.set("severity", f.severity.join(","));
  if (f.age) p.set("age_hours", f.age);
  return `/api/rmm/alerts?${p}`;
}

// RMM › Alarme (Navigations-Umbau Welle 2): Segment Offen · Vorfälle · Erledigt über der Liste.
// Offen = Arbeitsliste (Status offen/bestätigt; unterdrückte über den Statusfilter), Erledigt = dieselbe Liste mit
// status=aufgeloest, Vorfälle = renderRmmIncidents (rmm-incident-ui.js; vorher #/rmm/vorfaelle).
function rmmAlarmSegmentHtml(mode, base = "#/rmm/alarme") {
  const items = [["offen", "Offen", base], ["vorfaelle", "Vorfälle", `${base}?ansicht=vorfaelle`], ["erledigt", "Erledigt", `${base}?status=${WL_STATUS_HASH.resolved}`]];
  return `<div class="segmented mb-3" role="group" aria-label="Alarme" data-alarm-segment>${items.map(([k, label, href]) =>
    `<a class="seg-btn${k === mode ? " is-active" : ""}" href="${href}"${k === mode ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</div>`;
}
async function renderRmmAlarmsPage(query) {
  const q = query || new URLSearchParams();
  const mode = q.get("ansicht") === "vorfaelle" ? "vorfaelle" : q.get("status") === WL_STATUS_HASH.resolved ? "erledigt" : "offen";
  // Ein Klick auf ein Segment zeichnet die ganze Ansicht neu: stand der Fokus auf dem Segment, bleibt er danach auf dem
  // (neuen) aktiven Segment, damit Tastaturbedienung nicht am Seitenanfang landet (Design-Welle 3, Reiter/Segmente).
  const ae = document.activeElement;
  const hadFocus = !!(ae && ae.closest && ae.closest("[data-alarm-segment]"));
  if (mode === "vorfaelle") await renderRmmIncidents(q);
  else await renderRmmAlarms(q);
  // Unter die RMM-Reiterleiste (der Beobachter von withRmmTabs hat sie evtl. schon eingesetzt).
  const anchor = view.querySelector(":scope > .rmm-tabs") || view.querySelector(":scope > .view-header");
  if (anchor && !view.querySelector("[data-alarm-segment]")) anchor.insertAdjacentHTML("afterend", rmmAlarmSegmentHtml(mode));
  if (hadFocus) {
    const active = view.querySelector("[data-alarm-segment] .seg-btn.is-active");
    if (active) active.focus({ preventScroll: true });
  }
}

async function renderRmmAlarms(query, opts = {}) {
  view.innerHTML = loadingHtml("Lädt Alarme …");
  if (!opts.embedded) setHeaderPath(["RMM", "#/rmm"], "Alarme");
  const filters = wlFiltersFromQuery(query);
  filters.customer = opts.fixedCustomer ? String(opts.fixedCustomer) : "";
  const data = await api(wlApiUrl(filters));
  wlState = { filters, data, customers: [], selected: new Set(), opts };
  const resolvedMode = filters.status === "resolved";
  const f = filters;
  const sel = (a, b) => (String(a) === String(b) ? " selected" : "");
  const mayAck = can("rmm.alerts.ack");
  view.innerHTML = `
    ${opts.embedded ? "" : `${rmmDashHead("alarme", { introHtml: `Alle Alarme aller Kunden. Angekreuzte lassen sich gemeinsam bearbeiten.`, actions: `<a class="btn btn-ghost" href="#/rmm/wartung">Wartungsfenster</a>`, })}`}
    <div class="list-toolbar is-dense" role="search" data-filter-fold>
      <div class="list-toolbar-search"><input type="search" id="wl-q" value="${escapeHtml(f.q)}" placeholder="Alarm, Gerät, Kunde …" title="Alarm, Gerät, Kunde, Notiz" aria-label="Alarme durchsuchen"></div>
      <div class="list-toolbar-filters"><select id="wl-type" aria-label="Check-Art"><option value="">Alle Check-Arten</option>${Object.entries(data.types || {}).map(([k, label]) => `<option value="${k}"${sel(k, f.type)}>${escapeHtml(label)}</option>`).join("")}</select>
      ${resolvedMode ? "" : `<select id="wl-status" aria-label="Status">${Object.entries(WL_STATUS_LABEL).filter(([k]) => k !== "resolved" && k !== "all").map(([k, label]) => `<option value="${k}"${sel(k, f.status)}>${label}</option>`).join("")}</select>`}
      <select id="wl-age" aria-label="Alter">${WL_AGES.map(([v, label]) => `<option value="${v}"${sel(v, f.age)}>${label}</option>`).join("")}</select>
      <span class="cluster scroll-row" role="group" aria-label="Schwere">
        ${["critical", "error", "warning", "info"].map((s) => `<button type="button" class="chip" data-sev="${s}" aria-pressed="${f.severity.includes(s)}">${SEVERITY_LABELS[s]}</button>`).join("")}
      </span></div>
      <div class="list-toolbar-actions"><button type="button" class="btn-icon" id="wl-csv" title="Als CSV exportieren (gefilterte Alarme)" aria-label="Als CSV exportieren">${OV_ICON_CSV}</button></div>
    </div>
    ${mayAck ? `<div class="toolbar" id="wl-bulk" role="region" aria-label="Sammelaktionen" hidden>
      <strong id="wl-count" role="status"></strong>
      <button type="button" class="btn btn-secondary btn-sm" data-bulk="ack">Bestätigen …</button>
      <button type="button" class="btn btn-secondary btn-sm" data-bulk="suppress">Unterdrücken …</button>
      <button type="button" class="btn btn-secondary btn-sm" data-bulk="reopen">Wieder öffnen</button>
      <button type="button" class="btn btn-primary btn-sm" data-bulk="resolve">Auflösen …</button>
      <span class="spacer"></span>
      <button type="button" class="btn btn-ghost btn-sm" data-bulk="clear">Auswahl aufheben</button>
    </div>` : ""}
    <div class="table-wrap is-framed"><table class="data-table is-dense is-cards" id="wl-table">
        <caption class="sr-only">Alarme</caption>
        <thead><tr>
          ${mayAck ? `<th class="select-cell"><input type="checkbox" id="wl-all" aria-label="Alle Alarme dieser Seite auswählen"></th>` : ""}
          <th scope="col">Alarm</th><th scope="col">Schwere</th><th scope="col">Status</th><th scope="col">Gerät</th>
          <th scope="col">Kunde</th><th scope="col">Seit</th><th scope="col">Notiz</th>
          <th class="row-menu-cell"><span class="sr-only">Aktionen</span></th>
        </tr></thead>
        <tbody></tbody>
      </table></div>
    <div class="toolbar" id="wl-pager"></div>`;

  const set = (key, value) => { f[key] = value; f.page = 1; wlReload(); };
  let timer = null;
  document.getElementById("wl-q").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => set("q", e.target.value.trim()), 300); });
  document.getElementById("wl-type").addEventListener("change", (e) => set("type", e.target.value));
  // Review Welle 2 M10: „Aufgelöst"/„Alle" nicht mehr in der Auswahl — Erledigt ist das Segment.
  document.getElementById("wl-status")?.addEventListener("change", (e) => set("status", e.target.value));
  document.getElementById("wl-age").addEventListener("change", (e) => set("age", e.target.value));
  // CSV: alle Seiten der gewählten Filter (Bausteine aus rmm-overview-ui.js: ovExport, ovFetchAll, dokuOverview.alertCsv).
  document.getElementById("wl-csv")?.addEventListener("click", (e) => ovExport(e.currentTarget,
    window.dokuOverview.csvName("alarme", opts.fixedCustomer ? `kunde-${opts.fixedCustomer}` : "alle"), async () => {
      const { rows, cut } = await ovFetchAll(async (offset) => { const page = await api(wlApiUrl(wlState.filters, offset, 200)); return { rows: page.items, total: page.total }; });
      return { csv: window.dokuOverview.alertCsv(rows), count: rows.length, cut };
    }));
  view.querySelectorAll("[data-sev]").forEach((chip) => chip.addEventListener("click", () => {
    const on = chip.getAttribute("aria-pressed") !== "true";
    chip.setAttribute("aria-pressed", String(on));
    set("severity", ["critical", "error", "warning", "info"].filter((s) => (s === chip.dataset.sev ? on : f.severity.includes(s))));
  }));
  view.querySelectorAll("[data-bulk]").forEach((b) => b.addEventListener("click", () => wlBulk(b.dataset.bulk)));
  document.getElementById("wl-all")?.addEventListener("change", (e) => {
    view.querySelectorAll(".wl-select").forEach((cb) => { cb.checked = e.target.checked; wlToggle(Number(cb.dataset.id), cb.checked); });
  });
  // Ein Klick-Zuhörer für alle Zeilen (Ereignisdelegation): Auswahl, Öffnen, Zeilenmenü-Aktionen.
  const tbody = view.querySelector("#wl-table tbody");
  tbody.addEventListener("change", (e) => {
    if (e.target.classList.contains("wl-select")) wlToggle(Number(e.target.dataset.id), e.target.checked);
  });
  tbody.addEventListener("click", (e) => {
    const open = e.target.closest("[data-open]");
    if (open) { wlOpenAlarm(Number(open.dataset.open)); return; }
    const act = e.target.closest("[data-act]");
    if (act) wlRowAction(Number(act.dataset.id), act.dataset.act);
  });
  wlRenderTable();
  if (f.alarm) wlOpenAlarm(Number(f.alarm));
}

async function wlReload() {
  const s = wlState;
  if (!s) return;
  history.replaceState(null, "", wlHash(s.filters));
  let data;
  try { data = await api(wlApiUrl(s.filters)); }
  catch (err) { stackDialog.error(err.message || "Alarme konnten nicht geladen werden."); return; }
  if (wlState !== s) return;
  s.data = data;
  // Die Auswahl bleibt nur für Alarme, die noch in der Liste stehen.
  const visible = new Set(data.items.map((a) => a.id));
  for (const id of [...s.selected]) if (!visible.has(id)) s.selected.delete(id);
  wlRenderTable();
}

function wlToggle(id, on) {
  if (on) wlState.selected.add(id); else wlState.selected.delete(id);
  wlRenderBulk();
}

function wlRenderBulk() {
  const bar = document.getElementById("wl-bulk");
  if (!bar) return;
  const n = wlState.selected.size;
  bar.hidden = n === 0;
  document.getElementById("wl-count").textContent = `${n} ${n === 1 ? "Alarm" : "Alarme"} ausgewählt`;
  const all = document.getElementById("wl-all");
  const boxes = [...view.querySelectorAll(".wl-select")];
  if (all) {
    all.checked = boxes.length > 0 && boxes.every((b) => b.checked);
    all.indeterminate = !all.checked && boxes.some((b) => b.checked);
  }
}

// Sonderalarme (Re-Audit R1, N10; doku/lib/alert-kinds.js): nicht von Hand auflösbar — statt
// „Auflösen" die Folgeaktion bzw. ein Hinweis, wann sie sich schließen.
const WL_SPECIAL = {
  incident: { hint: "Schließt mit dem Vorfall." },
  "patch-gate": { hint: "Schließt mit „Halt aufheben“ unter Windows Update." },
  site: { hint: "Schließt von selbst, sobald sich der Standort wieder meldet." },
};
function wlSpecialAction(a) {
  if (a.kind === "incident" && a.incident_id) return `<a class="btn btn-ghost btn-sm" href="#/rmm/vorfaelle/${a.incident_id}">Vorfall öffnen</a>`;
  if (a.kind === "patch-gate" && can("rmm.patch.approve")) return `<a class="btn btn-ghost btn-sm" href="#/rmm/updates">Zurückgehaltene Updates</a>`;
  return `<span class="text-xs muted">${escapeHtml(WL_SPECIAL[a.kind].hint)}</span>`;
}

function wlRenderTable() {
  const s = wlState;
  const tbody = view.querySelector("#wl-table tbody");
  if (!tbody) return;
  const mayAck = can("rmm.alerts.ack");
  const cols = mayAck ? 9 : 8;
  if (!s.data.items.length) {
    tbody.innerHTML = `<tr><td colspan="${cols}" class="muted">${s.filters.status === "active" && !s.filters.q ? "✓ Kein offener Alarm." : "Kein Alarm passt zu den Filtern."}</td></tr>`;
  } else {
    tbody.innerHTML = s.data.items.map((a) => {
      const acts = mayAck ? [
        a.status === "open" ? `<button type="button" class="btn btn-ghost btn-sm" data-act="ack" data-id="${a.id}">Bestätigen …</button>` : "",
        a.status === "open" || a.status === "acknowledged" ? `<button type="button" class="btn btn-ghost btn-sm" data-act="suppress" data-id="${a.id}">Unterdrücken …</button>` : "",
        a.status === "suppressed" ? `<button type="button" class="btn btn-ghost btn-sm" data-act="reopen" data-id="${a.id}">Wieder öffnen</button>` : "",
        a.status !== "resolved" && !WL_SPECIAL[a.kind] ? `<button type="button" class="btn btn-ghost btn-sm" data-act="resolve" data-id="${a.id}">Auflösen …</button>` : "",
        a.status !== "resolved" && WL_SPECIAL[a.kind] ? wlSpecialAction(a) : "",
        `<button type="button" class="btn btn-ghost btn-sm" data-act="note" data-id="${a.id}">Notiz und Zuständiger …</button>`,
        a.status !== "resolved" && !a.ticket_label ? `<button type="button" class="btn btn-ghost btn-sm" data-act="ticket" data-id="${a.id}">Ticket anlegen</button>` : "",
      ].join("") : "";
      // Alarm → Ticket: Rückverweis auf das Ticket (Link im selben Tab).
      const ticket = a.ticket_label
        ? `<div class="text-xs">${a.ticket_url && /^https?:\/\//.test(a.ticket_url) ? `<a href="${escapeHtml(a.ticket_url)}">Ticket ${escapeHtml(a.ticket_label)}</a>` : `Ticket ${escapeHtml(a.ticket_label)}`}</div>`
        : "";
      const device = a.general_device_id
        ? `<a class="row-sublink" href="#/kunden/${a.customer_id}/geraete/${a.general_device_id}">${escapeHtml(a.device_name || "Gerät")}</a>`
        : escapeHtml(a.device_name || "—");
      return `<tr data-row-menu="" data-id="${a.id}">
        ${mayAck ? `<td class="select-cell"><input type="checkbox" class="wl-select" data-id="${a.id}" aria-label="${escapeHtml(a.title)} auf ${escapeHtml(a.device_name || "")} auswählen"${s.selected.has(a.id) ? " checked" : ""}></td>` : ""}
        <td data-label="Alarm" class="cell-wrap"><button type="button" class="row-link" data-open="${a.id}">${escapeHtml(a.title)}</button>
          ${a.detail ? `<div class="text-xs muted wl-detail" title="${escapeHtml(a.detail)}">${escapeHtml(a.detail)}</div>` : ""}${ticket}</td>
        <td data-label="Schwere">${severityBadgeHtml(a.severity)}</td>
        <td data-label="Status"><div class="cluster">${wlStatusBadge(a)}${a.in_maintenance ? wlMaintBadge() : ""}</div></td>
        <td data-label="Gerät">${device}</td>
        <td data-label="Kunde"><a class="row-sublink" href="#/kunden/${a.customer_id}/alarme">${escapeHtml(a.customer_name || "")}</a></td>
        <td data-label="Seit" title="${escapeHtml(wlDateTime(a.opened_at))}">${wlAge(a.opened_at)}</td>
        <td data-label="Notiz" class="wl-note"${a.note ? ` title="${escapeHtml(a.note)}"` : ""}><div>${a.assignee ? `<strong>${escapeHtml(a.assignee)}</strong> ` : ""}${a.note ? `<span class="muted">${escapeHtml(a.note)}</span>` : a.assignee ? "" : `<span class="muted">—</span>`}</div></td>
        <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${a.title}`) : ""}<div data-row-actions hidden>
          <button type="button" class="btn btn-ghost btn-sm" data-act="history" data-id="${a.id}">Verlauf</button>${acts}</div></td>
      </tr>`;
    }).join("");
  }
  wlRenderPager();
  wlRenderBulk();
}

function wlRenderPager() {
  const el = document.getElementById("wl-pager");
  const s = wlState;
  if (!el) return;
  const { total } = s.data;
  const page = s.filters.page;
  const pages = Math.max(1, Math.ceil(total / WL_PAGE));
  const from = total ? (page - 1) * WL_PAGE + 1 : 0;
  el.innerHTML = `<span class="muted" role="status">${total ? `${from}–${Math.min(total, page * WL_PAGE)} von ${total} ${total === 1 ? "Alarm" : "Alarmen"}` : "Kein Alarm"}</span>
    <span class="spacer"></span>
    <button type="button" class="btn btn-secondary btn-sm" id="wl-prev"${page <= 1 ? " disabled" : ""}>Zurück</button>
    <button type="button" class="btn btn-secondary btn-sm" id="wl-next"${page >= pages ? " disabled" : ""}>Weiter</button>`;
  document.getElementById("wl-prev").addEventListener("click", () => { s.filters.page = page - 1; wlReload(); });
  document.getElementById("wl-next").addEventListener("click", () => { s.filters.page = page + 1; wlReload(); });
}

// Dialog für Bestätigen/Unterdrücken/Auflösen mit optionaler Notiz. Liefert den Request-Body oder null.
function wlActionDialog(action, count) {
  const title = { ack: "bestätigen", suppress: "unterdrücken", resolve: "auflösen", reopen: "wieder öffnen" }[action];
  const what = `${count} ${count === 1 ? "Alarm" : "Alarme"}`;
  const inOneHour = wlLocalInput(new Date(Date.now() + 24 * 3600000));
  return rmmDialog(`
    <h2>${what} ${title}</h2>
    <form id="wl-act-form" class="stack">
      ${action === "suppress" ? `<p class="m-0">Unterdrückte Alarme melden sich nicht. Besteht das Problem nach Ablauf weiter, öffnet sich der Alarm von selbst wieder.</p>
        <div class="field-row">
          <div class="field"><label for="wl-dur">Dauer</label><select id="wl-dur">${WL_SUPPRESS.map(([v, l]) => `<option value="${v}"${v === "24" ? " selected" : ""}>${l}</option>`).join("")}</select></div>
          <div class="field" id="wl-until-field" hidden><label for="wl-until">Bis</label><input type="datetime-local" id="wl-until" value="${inOneHour}"></div>
        </div>` : ""}
      ${action === "resolve" ? `<p class="m-0">Besteht das Problem weiter, öffnet die nächste Messung einen neuen Alarm.</p>` : ""}
      <div class="field"><label for="wl-note">Notiz (optional)</label><textarea id="wl-note" rows="3" maxlength="1000" placeholder="z. B. Kunde informiert, Ticket folgt"></textarea></div>
      <p class="form-error field-error" id="wl-act-error" role="alert" hidden></p>
      <div class="cluster"><button type="submit" class="btn btn-primary">${title[0].toUpperCase()}${title.slice(1)}</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "wl-act-form", (form) => {
    const body = { note: form.querySelector("#wl-note").value.trim() };
    if (action === "suppress") {
      const dur = form.querySelector("#wl-dur").value;
      if (dur === "until") {
        const v = form.querySelector("#wl-until").value;
        const until = v ? new Date(v) : null;
        const err = form.querySelector("#wl-act-error");
        if (!until || Number.isNaN(until.getTime()) || until <= new Date()) { stackDialog.fieldError(errorScope(err), "Bitte einen Zeitpunkt in der Zukunft wählen."); return undefined; }
        body.until = until.toISOString();
      } else body.hours = Number(dur);
    }
    return body;
  }, (form) => {
    const dur = form.querySelector("#wl-dur");
    if (dur) dur.addEventListener("change", () => { form.querySelector("#wl-until-field").hidden = dur.value !== "until"; });
  });
}

async function wlBulk(action) {
  const s = wlState;
  if (action === "clear") { s.selected.clear(); view.querySelectorAll(".wl-select").forEach((cb) => (cb.checked = false)); wlRenderBulk(); return; }
  const ids = [...s.selected];
  if (!ids.length) return;
  const body = action === "reopen" ? {} : await wlActionDialog(action, ids.length);
  if (!body) return;
  try {
    const out = await api("/api/rmm/alerts/bulk", { method: "POST", body: JSON.stringify({ ...body, ids, action }) });
    const plain = out.skipped - (out.special || 0);
    stackDialog.notice(`${out.updated} ${out.updated === 1 ? "Alarm" : "Alarme"} geändert${plain > 0 ? `, ${plain} übersprungen (Zustand passt nicht)` : ""}${out.special ? `, ${out.special} Sonderalarm${out.special === 1 ? "" : "e"} (Vorfall, Gesundheits-Tor, Standort) nicht aufgelöst — die schließen mit ihrem Zustand` : ""}.`);
    s.selected.clear();
    await wlReload();
  } catch (err) { stackDialog.error(err.message); }
}

async function wlRowAction(id, action) {
  if (action === "history") return wlOpenAlarm(id);
  if (action === "note") return wlNoteDialog(id);
  if (action === "ticket") {
    try {
      const r = await api(`/api/rmm/alerts/${id}/ticket`, { method: "POST", body: "{}" });
      if (r.ticket) stackDialog.notice(r.action === "grouped" ? `Der Alarm steht im Sammelticket ${r.ticket.label} (Sturmschutz).` : r.action === "created" ? `Ticket ${r.ticket.label} angelegt.` : `Der Alarm hängt schon an Ticket ${r.ticket.label}.`, { title: "Ticket" });
      await wlReload();
    } catch (err) { stackDialog.error(err.message || "Ticket konnte nicht angelegt werden."); }
    return;
  }
  const body = action === "reopen" ? {} : await wlActionDialog(action, 1);
  if (!body) return;
  try {
    await api(`/api/alerts/${id}/${action}`, { method: "POST", body: JSON.stringify(body) });
    await wlReload();
  } catch (err) { stackDialog.error(err.message); }
}

async function wlNoteDialog(id) {
  const a = (wlState?.data.items || []).find((x) => x.id === id) || (await api(`/api/alerts/${id}/history`)).alert;
  const answer = await rmmDialog(`
    <h2>Notiz und Zuständiger</h2>
    <form id="wl-note-form" class="stack">
      <p class="m-0 muted">${escapeHtml(a.title)} · ${escapeHtml(a.device_name || "")}</p>
      <div class="field"><label for="wl-assignee">Zuständig</label><input id="wl-assignee" maxlength="120" value="${escapeHtml(a.assignee || "")}" placeholder="Name"></div>
      <div class="field"><label for="wl-note2">Notiz</label><textarea id="wl-note2" rows="4" maxlength="1000">${escapeHtml(a.note || "")}</textarea></div>
      <div class="cluster"><button type="submit" class="btn btn-primary">Speichern</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "wl-note-form", (form) => ({ assignee: form.querySelector("#wl-assignee").value, note: form.querySelector("#wl-note2").value }));
  if (!answer) return;
  try {
    await api(`/api/alerts/${id}`, { method: "PATCH", body: JSON.stringify(answer) });
    if (wlState) await wlReload();
  } catch (err) { stackDialog.error(err.message); }
}

const WL_HISTORY_ACTIONS = {
  "alert-opened": "geöffnet", "alert-reopened": "wieder geöffnet", "alert-escalated": "eskaliert", "alert-resolved": "aufgelöst",
  "alert-acknowledged": "bestätigt", "alert-suppressed": "unterdrückt", "alert-open": "wieder geöffnet", "alert-noted": "Notiz/Zuständig",
  "alert-escalation-stage": "Eskalationsstufe",
};

async function wlOpenAlarm(id) {
  let data;
  try { data = await api(`/api/alerts/${id}/history`); }
  catch (err) { stackDialog.error(err.message); return; }
  const a = data.alert;
  const mayAck = can("rmm.alerts.ack");
  openDialog(`
    <h2>${escapeHtml(a.title)}</h2>
    <div class="stack">
      <div class="cluster">${severityBadgeHtml(a.severity)}${wlStatusBadge(a)}</div>
      <dl class="def-list">
        <dt>Gerät</dt><dd>${a.general_device_id ? `<a href="#/kunden/${a.customer_id}/geraete/${a.general_device_id}">${escapeHtml(a.device_name)}</a>` : escapeHtml(a.device_name || "—")}</dd>
        <dt>Kunde</dt><dd>${escapeHtml(a.customer_name)}</dd>
        <dt>Geöffnet</dt><dd>${escapeHtml(wlDateTime(a.opened_at))} (${wlAge(a.opened_at)})</dd>
        ${a.detail ? `<dt>Detail</dt><dd>${escapeHtml(a.detail)}</dd>` : ""}
        ${a.assignee ? `<dt>Zuständig</dt><dd>${escapeHtml(a.assignee)}</dd>` : ""}
        ${data.incidentId ? `<dt>Vorfall</dt><dd><a href="#/rmm/vorfaelle/${data.incidentId}">Vorfall #${data.incidentId} öffnen</a></dd>` : ""}
        ${(data.recentPatches || []).length ? `<dt>Zuletzt installiert</dt><dd>${data.recentPatches.map((p) => `${p.kb ? escapeHtml(kbLabel(p.kb)) : escapeHtml(p.title)}, ${escapeHtml(wlAgeBetween(p.installed_at, a.opened_at))} vor dem Alarm`).join("<br>")}<div class="text-xs muted">Legt ein Update Geräte lahm: in Windows Update zurückhalten bzw. die Freigabe zurückziehen.</div></dd>` : ""}
        ${a.note ? `<dt>Notiz</dt><dd>${escapeHtml(a.note)}<div class="text-xs muted">${escapeHtml(a.note_by || "")} ${escapeHtml(wlDateTime(a.note_at))}</div></dd>` : ""}
      </dl>
      <h3 class="m-0">Verlauf</h3>
      ${data.items.length ? `<ol class="plain-list">${data.items.map((h) => `<li><span class="muted">${escapeHtml(wlDateTime(h.created_at))}</span> · <strong>${escapeHtml(WL_HISTORY_ACTIONS[h.action] || h.action)}</strong> · ${escapeHtml(h.actor)}<div class="text-sm">${escapeHtml(h.detail)}</div></li>`).join("")}</ol>` : `<p class="m-0 muted">Noch keine Einträge.</p>`}
      <div class="cluster">
        ${mayAck ? `<button type="button" class="btn btn-secondary" id="wl-dlg-note">Notiz und Zuständiger …</button>` : ""}
        <a class="btn btn-ghost" href="#/rmm/alarme?alarm=${a.id}" id="wl-dlg-link">Link zu diesem Alarm</a>
        <button type="button" class="btn btn-ghost" id="wl-dlg-close">Schließen</button>
      </div>
    </div>`);
  document.getElementById("wl-dlg-close").addEventListener("click", closeDialog);
  document.getElementById("wl-dlg-link").addEventListener("click", async (e) => {
    e.preventDefault();
    const url = `${location.origin}${location.pathname}#/rmm/alarme?alarm=${a.id}`;
    // Geht das Kopieren nicht (kein Zugriff aufs Clipboard), steht die Adresse zum Markieren im Hinweis.
    stackCopy(e.currentTarget, url, { announce: "Link kopiert", onError: () => stackDialog.notice(url) });
  });
  document.getElementById("wl-dlg-note")?.addEventListener("click", () => { closeDialog(); wlNoteDialog(a.id); });
}

// ============================================================================
// R6 — Wartungsmodus (Wartung-Delta, Paket G1: wöchentliche Serien, „Patches bevorzugt“, Wartung jetzt)
// ============================================================================
//
// Der reine Teil (Zustandsworte, Zeilen, Anfrage aus dem Dialog) steht in maintenance-ui.js und ist in
// maintenance-ui.test.js geprüft; hier hängen Dialoge, Seite und Geräteseite daran.

// Dialog zum Anlegen. target: { scope, customerId, locationId, deviceId, deviceIds, label }.
// Re-Audit R1, N1/N2: was die Wartung NICHT stumm schaltet (rmm-monitor.js, lib/alert-notifier.js).
const MW_ALWAYS_HTML = `<div class="callout" role="note"><p class="m-0"><span aria-hidden="true">✓</span> <strong>Sicherheitsprüfungen bleiben aktiv.</strong>
  Checks mit „Auch im Wartungsfenster melden“ (Vorlagen Sicherheit und Backup, Defender und Firewall) öffnen weiter Alarme und benachrichtigen;
  ebenso Vorfälle und Hilfe-Anfragen vom Gerät. Eine automatische Behebung startet in der Wartung nicht.</p></div>`;

// „Patches bevorzugt": patch-engine.js (patches.chooseInstallWindow).
const MW_PREFER_HINT = "Windows-Updates und der Neustart danach werden nach Möglichkeit in dieses Wartungsfenster gelegt statt ins Update-Fenster der Richtlinie — wenn es innerhalb von 7 Tagen nach Fälligkeit der Updates beginnt, sonst wie bisher. Freigaben, Halte und das Gesundheits-Tor gelten unverändert.";

// Liefert true, wenn angelegt.
async function openMaintenanceDialog(target) {
  const dm = window.dokuMaintenance;
  const inFour = wlLocalInput(new Date(Date.now() + 4 * 3600000));
  const answer = await rmmDialog(`
    <h2>Wartungsmodus: ${escapeHtml(target.label || "")}</h2>
    <form id="mw-form" class="stack">
      <p class="m-0">Während der Wartung werten die Checks weiter aus, öffnen aber keine Alarme, eskalieren nicht, starten keine automatische Behebung und schicken keine Benachrichtigung — Ausnahmen siehe unten. Ein einzelnes Fenster dauert höchstens 30 Tage; eine wöchentliche Serie wiederholt sich von selbst.</p>
      ${MW_ALWAYS_HTML}
      <div class="field"><label for="mw-kind">Wann</label><select id="mw-kind">
        <option value="once" selected>einmalig, ab jetzt</option><option value="weekly">wöchentlich (Serie)</option></select></div>
      <div class="field-row" data-mw-kind="once">
        <div class="field"><label for="mw-dur">Dauer</label><select id="mw-dur">
          <option value="1">1 Stunde</option><option value="2">2 Stunden</option><option value="4" selected>4 Stunden</option>
          <option value="8">8 Stunden</option><option value="24">1 Tag</option><option value="72">3 Tage</option><option value="until">bis Zeitpunkt …</option></select></div>
        <div class="field" id="mw-until-field" hidden><label for="mw-until">Bis</label><input type="datetime-local" id="mw-until" value="${inFour}"></div>
      </div>
      <div class="stack" data-mw-kind="weekly" hidden>
        <div class="field"><span class="field-label" id="mw-days-label">Wochentage</span>
          <div class="cluster" role="group" aria-labelledby="mw-days-label">
            ${dm.WEEKDAYS.map(([n, l]) => `<label class="check"><input type="checkbox" data-mw-day="${n}"${n === 7 ? " checked" : ""}> ${l}</label>`).join("")}
          </div></div>
        <div class="field-row">
          <div class="field"><label for="mw-start">Beginn (Uhrzeit)</label><input type="time" id="mw-start" value="02:00"></div>
          <div class="field"><label for="mw-len">Dauer</label><select id="mw-len">
            ${dm.DURATIONS.map(([min, l]) => `<option value="${min}"${min === 180 ? " selected" : ""}>${l}</option>`).join("")}</select></div>
          <div class="field"><label for="mw-until-day">Bis (optional)</label><input type="date" id="mw-until-day">
            <p class="hint">Letzter Tag, an dem noch ein Termin beginnt. Leer = unbefristet.</p></div>
        </div>
        <p class="hint m-0">Uhrzeiten gelten in deutscher Ortszeit, Sommer- und Winterzeit eingerechnet. Die Termine der nächsten sieben Tage legt der Server von selbst an; die Serie lässt sich später beenden, ändern oder löschen.</p>
      </div>
      <div class="field"><label for="mw-reason">Grund</label><input id="mw-reason" maxlength="300" placeholder="z. B. Serverumzug, Updates"></div>
      <label class="switch-line"><input type="checkbox" role="switch" id="mw-prefer" aria-describedby="mw-prefer-hint"> Patches bevorzugt in dieses Fenster</label>
      <p class="hint m-0" id="mw-prefer-hint">${MW_PREFER_HINT}</p>
      <p class="form-error field-error" id="mw-error" role="alert" hidden></p>
      <div class="cluster"><button type="submit" class="btn btn-primary" id="mw-submit">Wartung starten</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "mw-form", async (form) => {
    const weekly = form.querySelector("#mw-kind").value === "weekly";
    const err = form.querySelector("#mw-error");
    const submit = form.querySelector("#mw-submit");
    stackDialog.clearFieldError(errorScope(err));
    const built = dm.payloadFromForm({
      kind: weekly ? "weekly" : "once",
      reason: form.querySelector("#mw-reason").value,
      preferPatching: form.querySelector("#mw-prefer").checked,
      dur: form.querySelector("#mw-dur").value,
      until: form.querySelector("#mw-until").value,
      weekdays: [...form.querySelectorAll("[data-mw-day]:checked")].map((c) => Number(c.dataset.mwDay)),
      startTime: form.querySelector("#mw-start").value,
      durationMin: Number(form.querySelector("#mw-len").value),
      untilDate: form.querySelector("#mw-until-day").value,
    });
    if (built.error) {
      stackDialog.fieldError(errorScope(err), built.error);
      return undefined;
    }
    const body = target.deviceIds
      ? { ...built.payload, deviceIds: target.deviceIds }
      : { ...built.payload, scope: target.scope, customerId: target.customerId, locationId: target.locationId, deviceId: target.deviceId };
    // Der Server prüft noch einmal (Nachbesserung Welle G): lehnt er ab, bleibt der Dialog offen, die Eingaben bleiben
    // und der Grund steht im Dialog — nicht als Meldung über einer leeren Seite. Der Knopf ruht, solange die Anfrage läuft.
    submit.disabled = true;
    try {
      return { out: await api("/api/rmm/maintenance", { method: "POST", body: JSON.stringify(body) }) };
    } catch (e) {
      stackDialog.fieldError(errorScope(err), e.message);
      return undefined;
    } finally {
      submit.disabled = false;
    }
  }, (form) => {
    const kind = form.querySelector("#mw-kind");
    const dur = form.querySelector("#mw-dur");
    const sync = () => {
      const weekly = kind.value === "weekly";
      form.querySelectorAll("[data-mw-kind]").forEach((el) => { el.hidden = el.dataset.mwKind !== kind.value; });
      form.querySelector("#mw-until-field").hidden = weekly || dur.value !== "until";
      form.querySelector("#mw-submit").textContent = weekly ? "Serie anlegen" : "Wartung starten";
      form.querySelector("#mw-error").hidden = true;
    };
    kind.addEventListener("change", sync);
    dur.addEventListener("change", sync);
    sync();
  });
  if (!answer) return false;
  stackDialog.notice(dm.createdNotice(answer.out));
  return true;
}

// „Wartung jetzt (2 h)": ein Klick am Gerät, nur der Grund wird gefragt (leer erlaubt). Liefert true, wenn angelegt.
async function startQuickMaintenance(target) {
  const reason = await stackDialog.prompt("Grund (optional):", {
    title: `Wartung jetzt: ${target.label || "Gerät"} (2 Stunden)`, confirmLabel: "Wartung starten", required: false, maxLength: 300,
  });
  if (reason === null) return false;
  try {
    await api("/api/rmm/maintenance", { method: "POST", body: JSON.stringify({ scope: target.scope, deviceId: target.deviceId, hours: 2, reason }) });
    stackDialog.notice("Wartung gestartet — Alarme und Benachrichtigungen ruhen zwei Stunden.");
    return true;
  } catch (err) { stackDialog.error(err.message); return false; }
}

async function endMaintenance(id) {
  if (!(await stackDialog.confirm("Wartung jetzt beenden? Ab dem nächsten Check-Lauf öffnen sich Alarme wieder.", { title: "Wartung beenden", confirmLabel: "Beenden" }))) return false;
  try { await api(`/api/rmm/maintenance/${id}/end`, { method: "POST" }); return true; }
  catch (err) { stackDialog.error(err.message); return false; }
}

// Serie beenden: keine neuen Termine, die geplanten verschwinden, ein laufender Termin bleibt bis zu seinem Ende.
async function endMaintenanceSeries(id) {
  if (!(await stackDialog.confirm("Wartungsserie beenden? Es entstehen keine neuen Termine, die schon geplanten verschwinden. Ein gerade laufender Termin läuft noch bis zu seinem Ende.", { title: "Serie beenden", confirmLabel: "Beenden", danger: true }))) return false;
  try { await api(`/api/rmm/maintenance/${id}/end`, { method: "POST" }); stackDialog.notice("Serie beendet."); return true; }
  catch (err) { stackDialog.error(err.message); return false; }
}

async function deleteMaintenanceSeries(id) {
  if (!(await stackDialog.confirm("Wartungsserie löschen? Die Serie und alle noch nicht begonnenen Termine verschwinden. Ein laufender Termin und vergangene Termine bleiben im Verlauf.", { title: "Serie löschen", confirmLabel: "Löschen" }))) return false;
  try { await api(`/api/rmm/maintenance/${id}`, { method: "DELETE" }); stackDialog.notice("Serie gelöscht."); return true; }
  catch (err) { stackDialog.error(err.message); return false; }
}

// Serie bearbeiten: Enddatum, Grund, „Patches bevorzugt“. Der Rhythmus bleibt (neue Serie anlegen und diese beenden).
async function openSeriesEditDialog(m) {
  const answer = await rmmDialog(`
    <h2>Wartungsserie bearbeiten: ${escapeHtml(maintenanceScopeText(m))}</h2>
    <form id="mw-edit" class="stack">
      <p class="m-0">${escapeHtml(m.recurrence_text || "")}. Der Rhythmus selbst bleibt — für einen anderen Rhythmus eine neue Serie anlegen und diese beenden.</p>
      <div class="field-row">
        <div class="field"><label for="mwe-until">Bis (optional)</label><input type="date" id="mwe-until" value="${escapeHtml((m.recurrence && m.recurrence.until) || "")}">
          <p class="hint">Letzter Tag, an dem noch ein Termin beginnt. Leer = unbefristet.</p></div>
        <div class="field"><label for="mwe-reason">Grund</label><input id="mwe-reason" maxlength="300" value="${escapeHtml(m.reason || "")}"></div>
      </div>
      <label class="switch-line"><input type="checkbox" role="switch" id="mwe-prefer"${m.prefer_patching ? " checked" : ""} aria-describedby="mwe-prefer-hint"> Patches bevorzugt in diese Fenster</label>
      <p class="hint m-0" id="mwe-prefer-hint">${MW_PREFER_HINT}</p>
      <p class="form-error field-error" id="mwe-error" role="alert" hidden></p>
      <div class="cluster"><button type="submit" class="btn btn-primary" id="mwe-submit">Speichern</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "mw-edit", async (form) => {
    const err = form.querySelector("#mwe-error");
    const submit = form.querySelector("#mwe-submit");
    stackDialog.clearFieldError(errorScope(err));
    const built = window.dokuMaintenance.seriesPatchFromForm({
      until: form.querySelector("#mwe-until").value,
      reason: form.querySelector("#mwe-reason").value,
      preferPatching: form.querySelector("#mwe-prefer").checked,
    });
    if (built.error) { stackDialog.fieldError(errorScope(err), built.error); return undefined; }
    // Wie beim Anlegen: lehnt der Server ab, bleibt der Dialog offen, die Eingaben bleiben, der Grund steht darin.
    submit.disabled = true;
    try {
      await api(`/api/rmm/maintenance/${m.id}`, { method: "PATCH", body: JSON.stringify(built.payload) });
      return true;
    } catch (e) {
      stackDialog.fieldError(errorScope(err), e.message);
      return undefined;
    } finally {
      submit.disabled = false;
    }
  });
  if (!answer) return false;
  stackDialog.notice("Serie gespeichert.");
  return true;
}

function maintenanceScopeText(m) {
  return window.dokuMaintenance.scopeText(m);
}

async function renderRmmMaintenance(query) {
  view.innerHTML = loadingHtml("Lädt Wartungsfenster …");
  setHeaderPath(["RMM", "#/rmm"], "Wartung");
  const dm = window.dokuMaintenance;
  const all = query && query.get("alle") === "1";
  const kunde = query && /^\d+$/.test(query.get("kunde") || "") ? query.get("kunde") : "";
  const params = new URLSearchParams();
  if (all) params.set("all", "1");
  if (kunde) params.set("customer_id", kunde);
  const [data, customers] = await Promise.all([
    api(`/api/rmm/maintenance${params.toString() ? `?${params}` : ""}`),
    api("/api/customers").then((r) => r.customers).catch(() => []),
  ]);
  const may = can("rmm.alerts.ack");
  const ctx = { may, fmt: { dateTime: wlDateTime }, rowMenuButton: (label) => (window.stackRowMenu ? window.stackRowMenu.buttonHtml(label) : "") };
  view.innerHTML = `
    ${rmmAdminHead("wartung", { introHtml: `Während eines Wartungsfensters öffnen sich keine Alarme und es geht keine Benachrichtigung hinaus; die Checks zählen weiter. Sicherheits- und Backup-Prüfungen, Vorfälle und Hilfe-Anfragen melden trotzdem. Ein Fenster gilt einmalig oder als wöchentliche Serie (z. B. Sonntag 02:00–05:00), auf Wunsch mit „Patches bevorzugt“. Einzelne Geräte in Wartung setzen: in der Geräteakte oder per Mehrfachauswahl in „Alle Geräte“.`, actions: may ? `<button type="button" class="btn btn-primary" id="mw-new-head">${RMM_ICON_PLUS}Wartung anlegen</button>` : "", })}
    <div class="toolbar">
      <label class="check"><input type="checkbox" id="mw-all"${all ? " checked" : ""}> Auch beendete anzeigen</label>
      ${kunde ? `<span class="muted">Nur die Fenster dieses Kunden · <a href="#/rmm/wartung${all ? "?alle=1" : ""}">alle Kunden anzeigen</a></span>` : ""}
    </div>
    <section class="card">
      ${data.items.length ? `<div class="table-scroll"><table class="data-table is-cards">
        <caption class="sr-only">Wartungsfenster</caption>
        <thead><tr><th scope="col">Bereich</th><th scope="col">Kunde</th><th scope="col">Zustand</th><th scope="col">Wann</th><th scope="col">Ende</th><th scope="col">Grund</th><th scope="col">Von</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${data.items.map((m) => dm.listRowHtml(m, ctx)).join("")}</tbody></table></div>${dm.truncatedNoteHtml(data)}` : `<div class="empty-state"><h2>Keine Wartung ${all ? "eingetragen" : "aktiv oder geplant"}</h2><p>Alle Geräte melden Alarme wie gewohnt.</p></div>`}
    </section>
    ${may ? `<section class="card mt-4 mw-worklist-form">
      <h2>Kunde oder Standort in Wartung setzen</h2>
      ${customers.length ? "" : `<p class="muted measure">Noch kein Kunde angelegt. Lege zuerst einen Kunden an und installiere dort den Agenten, dann kannst du ihn hier in Wartung setzen. <a href="#/kunden">Kunden öffnen</a></p>`}
      <form id="mw-new" class="stack">
        <div class="field-row">
          <div class="field"><label for="mw-cust">Kunde</label><select id="mw-cust" required><option value="">Kunde wählen …</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
          <div class="field"><label for="mw-loc">Standort</label><select id="mw-loc"><option value="">ganzer Kunde</option></select></div>
        </div>
        <div class="cluster"><button type="submit" class="btn btn-secondary">Weiter …</button></div>
      </form>
    </section>` : ""}`;
  // Review Welle 2 M3: vorhandene Query (z. B. ?kunde=) behalten, nur „alle" setzen oder löschen.
  document.getElementById("mw-all").addEventListener("change", (e) => {
    const p = new URLSearchParams(String(location.hash).split("?")[1] || "");
    if (e.target.checked) p.set("alle", "1"); else p.delete("alle");
    location.hash = `#/rmm/wartung${p.toString() ? `?${p}` : ""}`;
  });
  view.querySelectorAll("[data-mw-action]").forEach((b) => b.addEventListener("click", async () => {
    const id = Number(b.dataset.mwId);
    const row = data.items.find((x) => x.id === id);
    const act = b.dataset.mwAction;
    const done = act === "end" ? await endMaintenance(id)
      : act === "end-series" ? await endMaintenanceSeries(id)
        : act === "delete-series" ? await deleteMaintenanceSeries(id)
          : act === "edit-series" && row ? await openSeriesEditDialog(row) : false;
    if (done) renderRmmMaintenance(query);
  }));
  const form = document.getElementById("mw-new");
  // Hauptknopf im Kopf: springt zum Formular „Kunde oder Standort in Wartung setzen“ unter der Liste.
  document.getElementById("mw-new-head")?.addEventListener("click", () => {
    const box = view.querySelector(".mw-worklist-form");
    if (box) box.scrollIntoView({ block: "start" });
    document.getElementById("mw-cust")?.focus();
  });
  if (form) {
    const cust = form.querySelector("#mw-cust");
    const loc = form.querySelector("#mw-loc");
    cust.addEventListener("change", async () => {
      loc.innerHTML = `<option value="">ganzer Kunde</option>`;
      if (!cust.value) return;
      const r = await api(`/api/customers/${cust.value}/locations`).catch(() => null);
      const items = (r && (r.locations || r.items)) || [];
      loc.innerHTML += items.map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join("");
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!cust.value) { stackDialog.warn("Bitte einen Kunden wählen."); return; }
      const c = customers.find((x) => String(x.id) === cust.value);
      const target = loc.value
        ? { scope: "location", locationId: Number(loc.value), label: `${c ? c.name : ""} · ${loc.selectedOptions[0].textContent}` }
        : { scope: "customer", customerId: Number(cust.value), label: c ? c.name : "Kunde" };
      if (await openMaintenanceDialog(target)) renderRmmMaintenance(query);
    });
  }
}

// Geräteseite (Einstellungen › Wartung): Wartungsstand und Knöpfe. container ist ein leeres Element.
// opts.onChange: nach Beginnen/Beenden statt nur den Kasten neu zu zeichnen (die Geräteseite lädt
// dann ganz neu — Kopf-Plakette und Hinweisleiste hängen am selben Stand).
async function mountDeviceMaintenance(container, customerId, deviceId, deviceName, opts = {}) {
  if (!container) return;
  let data;
  try { data = await api(`/api/rmm/maintenance?device_id=${deviceId}`); } catch { container.innerHTML = ""; return; }
  const active = data.items.filter((m) => m.state && m.state.key === "active");
  const planned = data.items.filter((m) => m.state && m.state.key === "planned");
  const series = data.items.filter((m) => m.state && m.state.key === "series");
  const may = can("rmm.alerts.ack");
  container.innerHTML = `
    ${active.length ? `<div class="callout callout-warn" role="status"><p class="m-0"><span aria-hidden="true">‖</span> <strong>In Wartung</strong> bis ${escapeHtml(wlDateTime(active[0].ends_at))} (${escapeHtml(maintenanceScopeText(active[0]))}${active[0].reason ? ` — ${escapeHtml(active[0].reason)}` : ""}). Alarme und Benachrichtigungen ruhen — außer Sicherheits- und Backup-Prüfungen, Vorfällen und Hilfe-Anfragen.</p></div>` : ""}
    ${planned.length ? `<p class="m-0 muted">Geplant: ${planned.slice(0, 4).map((m) => `${escapeHtml(wlDateTime(m.starts_at))}–${escapeHtml(wlDateTime(m.ends_at))}${m.prefer_patching ? " (Patches bevorzugt)" : ""}`).join(", ")}${planned.length > 4 ? " …" : ""}</p>` : ""}
    ${series.length ? `<p class="m-0 muted">Serie: ${series.map((m) => `${escapeHtml(m.recurrence_text)} (${escapeHtml(maintenanceScopeText(m))}${m.prefer_patching ? ", Patches bevorzugt" : ""})`).join("; ")}</p>` : ""}
    ${may ? `<div class="cluster">
      ${active.filter((m) => m.scope === "device").map((m) => `<button type="button" class="btn btn-secondary btn-sm" data-mw-end="${m.id}">Wartung beenden</button>`).join("")}
      ${series.filter((m) => m.scope === "device").map((m) => `<button type="button" class="btn btn-secondary btn-sm" data-mw-end-series="${m.id}">Serie beenden</button>`).join("")}
      <button type="button" class="btn btn-secondary btn-sm" data-mw-now>Wartung jetzt (2 h)</button>
      <button type="button" class="btn btn-secondary btn-sm" data-mw-start>Wartungsmodus …</button>
    </div>` : ""}`;
  const changed = () => (opts.onChange ? opts.onChange() : mountDeviceMaintenance(container, customerId, deviceId, deviceName, opts));
  container.querySelector("[data-mw-now]")?.addEventListener("click", async () => {
    if (await startQuickMaintenance({ scope: "device", deviceId, label: deviceName })) changed();
  });
  container.querySelector("[data-mw-start]")?.addEventListener("click", async () => {
    if (await openMaintenanceDialog({ scope: "device", deviceId, label: deviceName })) changed();
  });
  container.querySelectorAll("[data-mw-end]").forEach((b) => b.addEventListener("click", async () => {
    if (await endMaintenance(b.dataset.mwEnd)) changed();
  }));
  container.querySelectorAll("[data-mw-end-series]").forEach((b) => b.addEventListener("click", async () => {
    if (await endMaintenanceSeries(b.dataset.mwEndSeries)) changed();
  }));
}

// ============================================================================
// R8 — Leistungsverlauf in der Geräteakte
// ============================================================================
//
// Drei kleine Liniendiagramme (CPU, RAM, C: frei) mit je EINER Achse (0–100 %), einer gestrichelten
// Schwellenlinie aus den geltenden Checks, Fadenkreuz mit Wert beim Überfahren und einer Tabelle
// (Ø/min/max) für Screenreader. Zustand steht in Worten und Zeichen daneben, nie nur als Farbe.

// „1 Stunde" seit der Geräteseite (2026-09-30, Details › Prozessor und Speicher).
const PERF_RANGES = [["1h", "1 Stunde"], ["24h", "24 Stunden"], ["7d", "7 Tage"], ["30d", "30 Tage"], ["1y", "1 Jahr"]];
const PERF_SERIES = [
  { key: "cpu", label: "CPU-Auslastung", worse: "above" },
  { key: "mem", label: "Arbeitsspeicher", worse: "above" },
  { key: "disk", label: "C: frei", worse: "below" },
];

function perfChartHtml(series, points, threshold, range) {
  const W = 600, H = 120;
  const vals = points.filter((p) => p[series.key] !== null);
  if (!vals.length) return `<p class="m-0 muted">Keine Messwerte in diesem Zeitraum.</p>`;
  const t0 = new Date(points[0].t).getTime();
  const t1 = Math.max(t0 + 1, new Date(points[points.length - 1].t).getTime());
  const x = (t) => ((new Date(t).getTime() - t0) / (t1 - t0)) * W;
  const y = (v) => H - (Math.max(0, Math.min(100, v)) / 100) * H;
  // Lücken (Gerät aus) nicht überbrücken: neuer Linienzug, wenn der Abstand > 3 Takte ist.
  const step = range === "24h" || range === "1h" ? 5 * 60000 : range === "1y" ? 86400000 : 3600000;
  let d = "";
  let prev = null;
  for (const p of vals) {
    const tm = new Date(p.t).getTime();
    d += `${prev === null || tm - prev > 3 * step ? "M" : "L"}${x(p.t).toFixed(1)},${y(p[series.key]).toFixed(1)} `;
    prev = tm;
  }
  const nums = vals.map((p) => p[series.key]);
  const avg = nums.reduce((s, v) => s + v, 0) / nums.length;
  const min = Math.min(...nums), max = Math.max(...nums);
  const breaches = threshold === null ? 0 : nums.filter((v) => (series.worse === "above" ? v > threshold : v < threshold)).length;
  const last = nums[nums.length - 1];
  const fmt = (v) => `${Math.round(v)} %`;
  const state = threshold === null
    ? ""
    : breaches
      ? rmmStatusBadge("warn", `${breaches}× ${series.worse === "above" ? "über" : "unter"} ${threshold} %`)
      : rmmStatusBadge("ok", `nie ${series.worse === "above" ? "über" : "unter"} ${threshold} %`);
  return `
    <div class="perf-chart" data-series="${series.key}">
      <div class="justify-between items-baseline cluster">
        <strong>${escapeHtml(series.label)}</strong>
        <span class="cluster"><span class="num muted">jetzt ${fmt(last)} · Ø ${fmt(avg)} · min ${fmt(min)} · max ${fmt(max)}</span>${state}</span>
      </div>
      <div class="perf-plot" style="position:relative;">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" width="100%" height="120" role="img" aria-label="${escapeHtml(series.label)}: Ø ${fmt(avg)}, höchstens ${fmt(max)}" style="display:block; overflow:visible;">
          ${[25, 50, 75].map((g) => `<line x1="0" x2="${W}" y1="${y(g)}" y2="${y(g)}" stroke="var(--border)" stroke-width="1" vector-effect="non-scaling-stroke"></line>`).join("")}
          <line x1="0" x2="${W}" y1="${H}" y2="${H}" stroke="var(--border-strong, var(--border))" stroke-width="1" vector-effect="non-scaling-stroke"></line>
          ${threshold !== null ? `<line x1="0" x2="${W}" y1="${y(threshold)}" y2="${y(threshold)}" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="6 4" vector-effect="non-scaling-stroke"></line>` : ""}
          <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"></path>
          <line class="perf-cross" x1="0" x2="0" y1="0" y2="${H}" stroke="var(--muted)" stroke-width="1" vector-effect="non-scaling-stroke" visibility="hidden"></line>
        </svg>
        <div class="perf-tip badge" role="status" hidden></div>
      </div>
      <div class="justify-between text-xs cluster muted">
        <span>${escapeHtml(wlDateTime(points[0].t))}</span>
        ${threshold !== null ? `<span>- - - Schwelle ${threshold} % (aus den Checks)</span>` : ""}
        <span>${escapeHtml(wlDateTime(points[points.length - 1].t))}</span>
      </div>
    </div>`;
}

function perfWireHover(root, points) {
  root.querySelectorAll(".perf-chart").forEach((chart) => {
    const key = chart.dataset.series;
    const svg = chart.querySelector("svg");
    const cross = chart.querySelector(".perf-cross");
    const tip = chart.querySelector(".perf-tip");
    const vals = points.filter((p) => p[key] !== null);
    if (!svg || !vals.length) return;
    const t0 = new Date(points[0].t).getTime();
    const t1 = Math.max(t0 + 1, new Date(points[points.length - 1].t).getTime());
    svg.addEventListener("mousemove", (e) => {
      const r = svg.getBoundingClientRect();
      const tm = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0);
      let best = vals[0];
      for (const p of vals) if (Math.abs(new Date(p.t).getTime() - tm) < Math.abs(new Date(best.t).getTime() - tm)) best = p;
      const px = ((new Date(best.t).getTime() - t0) / (t1 - t0)) * 600;
      cross.setAttribute("x1", px); cross.setAttribute("x2", px); cross.setAttribute("visibility", "visible");
      tip.hidden = false;
      tip.style.left = `${(px / 600) * 100}%`;
      tip.textContent = `${wlDateTime(best.t)}: ${Math.round(best[key])} %`;
    });
    svg.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); tip.hidden = true; });
  });
}

async function mountDevicePerformance(container, deviceId, range = "24h") {
  if (!container) return;
  container.innerHTML = loadingHtml("Lädt Messwerte …");
  let data;
  try { data = await api(`/api/devices/${deviceId}/metrics?range=${range}`); }
  catch (err) { container.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`; return; }
  const pts = data.points;
  // Kennt der Server einen Zeitraum nicht (älterer Stand ohne „1h"), liefert er 24 h — gewählt ist
  // dann das, was wirklich angezeigt wird.
  range = data.range || range;
  const fc = data.forecast && data.forecast.diskFullDays;
  // P1-6: Prognose je Laufwerk (C: steht schon oben, falls knapp).
  const drives = ((data.forecast && data.forecast.drives) || []).filter((x) => !(x.drive === "C:" && fc !== null && fc !== undefined));
  container.innerHTML = `
    <div class="stack">
      <div class="tabs is-pills" role="group" aria-label="Zeitraum">
        ${PERF_RANGES.map(([k, l]) => `<button type="button" class="tab-btn${k === range ? " active" : ""}" data-range="${k}" aria-pressed="${k === range}">${l}</button>`).join("")}
      </div>
      ${fc !== null && fc !== undefined ? `<div class="callout callout-warn" role="status"><p class="m-0"><span aria-hidden="true">!</span> <strong>C: ist bei diesem Trend in etwa ${fc} ${fc === 1 ? "Tag" : "Tagen"} voll.</strong></p></div>` : ""}
      ${drives.length ? `<div class="callout callout-warn" role="status"><p class="m-0"><span aria-hidden="true">!</span> <strong>Bei diesem Trend voll:</strong> ${drives.map((x) => `${escapeHtml(x.drive)} in etwa ${x.days} ${x.days === 1 ? "Tag" : "Tagen"}${x.freeGb !== null ? ` (jetzt ${String(x.freeGb).replace(".", ",")} GB frei)` : ""}`).join(" · ")}</p></div>` : ""}
      ${pts.length ? PERF_SERIES.map((s) => perfChartHtml(s, pts, data.thresholds[s.key], range)).join("") : `<p class="m-0 muted">Keine Messwerte in diesem Zeitraum.</p>`}
      ${pts.length ? `<details class="fold"><summary>Als Tabelle</summary>
        <table class="data-table is-compact no-cards"><thead><tr><th scope="col">Messgröße</th><th scope="col" class="num">Ø</th><th scope="col" class="num">min</th><th scope="col" class="num">max</th><th scope="col" class="num">Schwelle</th></tr></thead>
        <tbody>${PERF_SERIES.map((s) => {
          const n = pts.map((p) => p[s.key]).filter((v) => v !== null);
          if (!n.length) return `<tr><th scope="row">${escapeHtml(s.label)}</th><td colspan="4" class="muted">keine Werte</td></tr>`;
          return `<tr><th scope="row">${escapeHtml(s.label)}</th><td class="num">${Math.round(n.reduce((a, b) => a + b, 0) / n.length)} %</td><td class="num">${Math.round(Math.min(...n))} %</td><td class="num">${Math.round(Math.max(...n))} %</td><td class="num">${data.thresholds[s.key] === null ? "—" : `${data.thresholds[s.key]} %`}</td></tr>`;
        }).join("")}</tbody></table></details>` : ""}
    </div>`;
  container.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => mountDevicePerformance(container, deviceId, b.dataset.range)));
  perfWireHover(container, pts);
}

// ============================================================================
// A2 — Agent-Lebenszyklus (#/rmm/agenten)
// ============================================================================

function lcAgentRow(a, { select = true, extra = "" } = {}) {
  const seen = a.seen_at ? `${wlAge(a.seen_at)} her` : "nie";
  return `<tr data-row-menu="">
    ${select ? `<td class="select-cell"><input type="checkbox" class="lc-select" data-id="${a.id}" aria-label="${escapeHtml(a.hostname)} auswählen"></td>` : ""}
    <td data-label="Agent">${a.general_device_id ? `<a class="row-link" href="#/kunden/${a.customer_id}/geraete/${a.general_device_id}">${escapeHtml(a.hostname || `Agent #${a.id}`)}</a>` : `<a class="row-link" href="#/kunden/${a.customer_id}/geraete/agent-${a.id}">${escapeHtml(a.hostname || `Agent #${a.id}`)}</a> ${rmmStatusBadge("info", "ohne Gerät")}`}</td>
    <td data-label="Kunde">${escapeHtml(a.customer_name)}</td>
    <td data-label="Zuletzt gesehen" title="${escapeHtml(wlDateTime(a.seen_at))}">${a.seen_at ? escapeHtml(seen) : rmmStatusBadge("warn", "nie")}</td>
    <td data-label="Version">${escapeHtml(a.agent_version || "—")}</td>
    <td data-label="Status">${a.status === "quarantined" ? rmmStatusBadge("warn", "Quarantäne") : a.status === "revoked" ? rmmStatusBadge("info", "gesperrt") : rmmStatusBadge("ok", "aktiv")}</td>
    ${extra}
  </tr>`;
}

// Mehrere Agenten für ein Gerät (P0-4, Migration 040): höchstens einer ist verknüpft, die übrigen
// stehen als Konflikt daneben (bei der Registrierung erkannt, wiederhergestellt oder von der
// Migration gelöst). Entscheidung: der neue ersetzt den bisherigen, oder der überzählige geht
// außer Betrieb (Sammelaktion oben).
function lcDeviceGroup(g, { may, mayLink }) {
  const deviceName = g.agents[0] && g.agents[0].device_name ? g.agents[0].device_name : `Gerät #${g.value}`;
  const linked = g.agents.find((a) => String(a.general_device_id) === String(g.value));
  return `
    <h3 class="mt-3 mb-1 mx-0">Mehrere Agenten für „${escapeHtml(deviceName)}“</h3>
    <p class="mt-0 mb-2 mx-0 text-sm muted">Meist neue Hardware oder ein neu aufgesetzter Rechner. Nur ein aktiver Agent kann am Gerät hängen${linked ? ` — heute „${escapeHtml(linked.hostname)}“` : ""}. „Ersetzen“ nimmt den bisherigen außer Betrieb und übernimmt Gerät und Identität.</p>
    <div class="table-scroll"><table class="data-table is-cards">
      <thead><tr>${may ? `<th class="select-cell"><span class="sr-only">Auswahl</span></th>` : ""}<th scope="col">Agent</th><th scope="col">Kunde</th><th scope="col">Zuletzt gesehen</th><th scope="col">Version</th><th scope="col">Status</th><th scope="col">Am Gerät</th></tr></thead>
      <tbody>${g.agents.map((a) => {
        const isLinked = String(a.general_device_id) === String(g.value);
        const canReplace = mayLink && may && !isLinked && (a.status === "active" || a.status === "quarantined");
        return lcAgentRow(a, {
          select: may,
          extra: `<td data-label="Am Gerät">${isLinked ? rmmStatusBadge("ok", "verknüpft")
            : `${rmmStatusBadge("warn", "nicht verknüpft")}${canReplace ? ` <button type="button" class="btn btn-ghost btn-sm" data-replace-agent="${a.id}" data-device="${escapeHtml(String(g.value))}">Ersetzen …</button>` : ""}`}</td>`,
        });
      }).join("")}</tbody></table></div>`;
}

// --- Wiederanlauf nach Ausfall oder Restore (Tiefen-Audit A8, P1-7) --------------------------------
// Wer war vor der letzten Unterbrechung da und hat sich seitdem nicht gemeldet? Nach einem Restore
// vor allem Agenten mit inzwischen rotiertem Credential (401). Rückweg: neu registrieren über ein
// Einmal-Skript in MeshCentral. Runbook: docs/betrieb/wiederanlauf.md, Handbuch „RMM".
function lcTime(iso) {
  return iso ? window.stackFormat.dateTime(iso) : "—";
}

function lcRecoveryHtml(rec, { mayEnroll, mayRemote }) {
  const o = rec.intake && rec.intake.lastOutage;
  const kind = o ? (o.kind === "start" ? "Neustart nach Pause oder Restore" : o.kind === "total" ? "Eingang gestört" : "Eingang teilweise gestört") : "";
  const status = rec.intake && rec.intake.gap
    ? `${rmmStatusBadge("danger", "Eingang gestört")} seit ${escapeHtml(lcTime(rec.intake.gap.since))} — die Liste ist erst nach dem Ende der Störung aussagekräftig.`
    : o ? `Letzte Unterbrechung: ${escapeHtml(lcTime(o.from))} bis ${escapeHtml(lcTime(o.to))} (${escapeHtml(kind)}).`
      : `Seit dem Start der ${escapeHtml(window.stack.appName("doku"))} (${escapeHtml(lcTime(rec.intake && rec.intake.processStartedAt))}) keine Unterbrechung erkannt.`;
  const sinceValue = rec.since ? new Date(new Date(rec.since).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "";
  const rows = rec.agents.map((a) => `<tr data-row-menu="">
      ${mayEnroll ? `<td class="select-cell"><input type="checkbox" class="rc-select" data-id="${a.id}" aria-label="${escapeHtml(a.hostname)} auswählen"></td>` : ""}
      <td data-label="Agent">${a.general_device_id ? `<a class="row-link" href="#/kunden/${a.customer_id}/geraete/${a.general_device_id}">${escapeHtml(a.hostname || `Agent #${a.id}`)}</a>` : escapeHtml(a.hostname || `Agent #${a.id}`)}</td>
      <td data-label="Kunde">${escapeHtml(a.customer_name)}${a.location_name ? ` <span class="muted">· ${escapeHtml(a.location_name)}</span>` : ""}</td>
      <td data-label="Zuletzt gesehen">${escapeHtml(lcTime(a.seen_at))}</td>
      <td data-label="MeshCentral">${a.mesh_ready ? rmmStatusBadge("ok", "eingerichtet") : rmmStatusBadge("warn", "fehlt — nur vor Ort")}</td>
      <td class="row-menu-cell">${a.mesh_ready && mayRemote && rec.meshConfigured ? `<button type="button" class="btn btn-ghost btn-sm" data-rc-terminal="${a.id}">Terminal öffnen</button>` : ""}</td>
    </tr>`).join("");
  const fails = rec.failures.map((f) => `<tr>
      <td data-label="Agent-Schlüssel" class="mono">${escapeHtml(f.hashPrefix)}…</td>
      <td data-label="Herkunft" class="mono">${escapeHtml(f.sourceIp || "—")}</td>
      <td data-label="Vermutlich">${f.customers.length ? escapeHtml(f.customers.join(", ")) : `<span class="muted">unbekannt</span>`}</td>
      <td data-label="Versuche" class="num">${f.count}</td>
      <td data-label="Zuletzt">${escapeHtml(lcTime(f.lastAt))}</td>
    </tr>`).join("");
  return `
    <section class="mt-4 card" data-fold="lc-recovery"${rec.intake && rec.intake.gap || (rec.agents && rec.agents.length) ? "" : ' data-fold-default="closed"'}>
      <h2>Wiederanlauf nach Ausfall</h2>
      <p class="mt-0 mb-2 mx-0">${status}</p>
      <p class="mt-0 mb-3 mx-0 text-sm measure muted">
        Agenten, die vor der Unterbrechung noch da waren und sich seitdem nicht gemeldet haben. Nach einem
        Restore sind das meist Agenten, deren Zugang nach dem Backup erneuert wurde — sie werden abgewiesen
        und kommen ohne Hilfe nicht zurück. Rückweg: neu registrieren über ein Einmal-Skript in MeshCentral.</p>
      <form class="toolbar" id="rc-since-form">
        <label for="rc-since">Stichtag</label>
        <input type="datetime-local" id="rc-since" value="${escapeHtml(sinceValue)}">
        <button type="submit" class="btn btn-ghost btn-sm">Anzeigen</button>
        <span class="spacer"></span><span class="muted">${rec.agents.length}</span>
      </form>
      ${!rec.since ? `<p class="m-0 muted">Ohne Unterbrechung gibt es keinen Stichtag — bei Bedarf oben einen eintragen.</p>`
        : rec.agents.length ? `
        ${mayEnroll ? `<div class="toolbar" id="rc-bulk" role="region" aria-label="Wiederanlauf-Aktionen" hidden>
          <strong id="rc-count" role="status"></strong>
          <button type="button" class="btn btn-primary btn-sm" id="rc-reenroll">Neu registrieren über MeshCentral …</button>
        </div>` : ""}
        <div class="table-scroll"><table class="data-table is-cards">
          <caption class="sr-only">Seit dem Stichtag nicht gemeldete Agenten</caption>
          <thead><tr>${mayEnroll ? `<th class="select-cell"><input type="checkbox" id="rc-all" aria-label="Alle auswählen"></th>` : ""}<th scope="col">Agent</th><th scope="col">Kunde</th><th scope="col">Zuletzt gesehen</th><th scope="col">MeshCentral</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
          <tbody>${rows}</tbody></table></div>`
        : `<p class="m-0 muted">✓ Alle Agenten, die vor dem Stichtag da waren, haben sich wieder gemeldet.</p>`}
      <h3 class="mt-4 mb-1 mx-0">Abgewiesene Zugänge (24 h)</h3>
      <p class="mt-0 mb-2 mx-0 text-sm measure muted">Vorgelegte, aber unbekannte Agent-Schlüssel — gezeigt wird nur der Anfang ihres Hashwerts. „Vermutlich“ nennt die Kunden, deren Agenten von derselben Adresse aus erfolgreich melden.${rec.failureTotal > rec.failures.length ? ` Gezeigt: ${rec.failures.length} von ${rec.failureTotal}.` : ""}</p>
      ${fails ? `<div class="table-scroll"><table class="data-table is-cards is-compact">
        <caption class="sr-only">Abgewiesene Agent-Schlüssel</caption>
        <thead><tr><th scope="col">Agent-Schlüssel</th><th scope="col">Herkunft</th><th scope="col">Vermutlich</th><th scope="col" class="num">Versuche</th><th scope="col">Zuletzt</th></tr></thead>
        <tbody>${fails}</tbody></table></div>` : `<p class="m-0 muted">✓ Keine.</p>`}
    </section>`;
}

function lcShowRecoveryScripts(out) {
  openDialog(`
    <div class="dialog-card">
      <h2>Neu registrieren über MeshCentral</h2>
      <p class="text-sm measure muted">Je Kunde ein Einmal-Token, gültig 4 Stunden, nur für die gewählten Agenten. Er wird
        <strong>nicht noch einmal angezeigt</strong>. Skript in MeshCentral als PowerShell ausführen — im Terminal des Geräts
        oder über „Befehle ausführen“ für mehrere Geräte. Der Token geht nicht über die Kommandozeile; der bisherige Agent-Schlüssel wird beiseitegelegt und bei einem Fehlschlag zurückgelegt. Ist PowerShell-ScriptBlock-Logging aktiv, steht das Skript samt Token im Ereignisprotokoll — der Token taugt aber nur für diese Agenten und 4 Stunden.</p>
      ${out.groups.map((g, i) => `
        <h3 class="enroll-step">${escapeHtml(g.customerName)} · ${g.agents.length} ${g.agents.length === 1 ? "Agent" : "Agenten"}</h3>
        <p class="mt-0 mb-1 mx-0 text-sm muted">${escapeHtml(g.agents.map((a) => a.hostname + (a.meshReady ? "" : " (ohne MeshCentral)")).join(", "))}</p>
        <div class="agent-cmd">
          <pre id="rc-script-${i}" class="agent-cmd-script">${escapeHtml(g.script)}</pre>
          <button type="button" class="btn btn-ghost btn-sm copy-cmd" data-target="rc-script-${i}">Kopieren</button>
        </div>`).join("")}
      ${out.skipped ? `<p class="text-sm muted">${out.skipped} gewählte Agenten sind nicht mehr aktiv und wurden übersprungen.</p>` : ""}
      <div class="dialog-actions"><button type="button" class="btn btn-primary" id="rc-done">Fertig</button></div>
    </div>`);
  dialogContent.querySelectorAll(".copy-cmd").forEach((btn) => btn.addEventListener("click", () => {
    stackCopy(btn, document.getElementById(btn.dataset.target)?.textContent || "", { announce: "Skript kopiert" });
  }));
  document.getElementById("rc-done").addEventListener("click", closeDialog);
}

function wireLcRecovery(rec, query) {
  document.getElementById("rc-since-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = document.getElementById("rc-since").value;
    const params = new URLSearchParams(query ? query.toString() : "");
    if (v) params.set("seit", new Date(v).toISOString()); else params.delete("seit");
    location.hash = `#/rmm/agenten${params.toString() ? `?${params}` : ""}`;
  });
  const picked = new Set();
  const refresh = () => {
    const bar = document.getElementById("rc-bulk");
    if (!bar) return;
    bar.hidden = picked.size === 0;
    document.getElementById("rc-count").textContent = `${picked.size} ${picked.size === 1 ? "Agent" : "Agenten"} ausgewählt`;
  };
  view.querySelectorAll(".rc-select").forEach((cb) => cb.addEventListener("change", () => {
    if (cb.checked) picked.add(Number(cb.dataset.id)); else picked.delete(Number(cb.dataset.id));
    refresh();
  }));
  document.getElementById("rc-all")?.addEventListener("change", (e) => {
    view.querySelectorAll(".rc-select").forEach((cb) => { if (cb.checked !== e.target.checked) { cb.checked = e.target.checked; cb.dispatchEvent(new Event("change")); } });
  });
  document.getElementById("rc-reenroll")?.addEventListener("click", async () => {
    const ok = await stackDialog.confirm(`Für ${picked.size} ${picked.size === 1 ? "Agent" : "Agenten"} je Kunde einen Einmal-Token (4 h) ausstellen? Die Wiederanmeldung behält Gerät, Verlauf und Checks; nur der Agent-Schlüssel wird getauscht.`,
      { title: "Neu registrieren", confirmLabel: "Token ausstellen" });
    if (!ok) return;
    try {
      const out = await api("/api/rmm/recovery/reenroll", { method: "POST", body: JSON.stringify({ agentIds: [...picked] }) });
      lcShowRecoveryScripts(out);
    } catch (err) { stackDialog.error(err.message); }
  });
  view.querySelectorAll("[data-rc-terminal]").forEach((b) => b.addEventListener("click", async () => {
    try {
      const out = await api(`/api/agents/${b.dataset.rcTerminal}/remote/session`, { method: "POST", body: JSON.stringify({ mode: "terminal" }) });
      window.open(out.url, "_blank", "noopener");
    } catch (err) { stackDialog.error(err.message); }
  }));
}

// --- Wartet auf Freigabe (Tiefen-Audit A8, P0-5) ---------------------------------------------------
// Neue Agenten eines Zugangs mit Freigabe: sie melden schon, bekommen aber nichts. Gezeigt wird,
// woran man ein echtes Gerät erkennt — Name, Kunde/Standort, Zugang, Herkunft, Netz, Hardware und
// das Gerät, zu dem die Identität vermutlich passt.
const LC_MATCH = { machine_guid: "MachineGuid", smbios_uuid: "SMBIOS-UUID", ad_object_guid: "AD-Konto", serial: "nur Seriennummer" };

function lcPendingHtml(items, { mayApprove }) {
  const rows = items.map((a) => `<tr data-row-menu="">
      ${mayApprove ? `<td class="select-cell"><input type="checkbox" class="ap-select" data-id="${a.id}" aria-label="${escapeHtml(a.hostname)} auswählen"></td>` : ""}
      <th scope="row" data-label="Agent">${escapeHtml(a.hostname || `Agent #${a.id}`)}<div class="text-xs muted">${escapeHtml(a.agent_version || "")}${a.service_mode ? " · Dienst" : ""}</div></th>
      <td data-label="Kunde">${escapeHtml(a.customer_name)}${a.location_name ? ` <span class="muted">· ${escapeHtml(a.location_name)}</span>` : ""}<div class="text-xs muted">Zugang: ${escapeHtml(a.profile_name || "–")}</div></td>
      <td data-label="Registriert" title="${escapeHtml(wlDateTime(a.approval_pending_at))}">${escapeHtml(lcTime(a.approval_pending_at))}<div class="text-xs muted">zuletzt ${a.last_seen_at ? escapeHtml(wlAge(a.last_seen_at)) + " her" : "nie"}</div></td>
      <td data-label="Netz" class="text-xs mono">${escapeHtml(a.ip_address || "–")}<br>${escapeHtml(a.mac_address || "–")}<br><span class="muted">von ${escapeHtml(a.enroll_source_ip || "unbekannt")}</span></td>
      <td data-label="Hardware" class="text-xs">${escapeHtml(a.os || "–")}${a.device_type ? `<br>${escapeHtml(a.device_type)}` : ""}${a.serial ? `<br><span class="mono">SN ${escapeHtml(a.serial)}</span>` : ""}</td>
      <td data-label="Gerät">${a.device_name ? `${escapeHtml(a.device_name)} <span class="text-xs muted">(${escapeHtml(LC_MATCH[a.pending_match] || a.pending_match || "verknüpft")})</span>` : `<span class="muted">keins erkannt</span>`}</td>
    </tr>`).join("");
  return `
    <section class="mt-4 card" data-fold="lc-pending">
      <div class="toolbar"><h2 class="m-0">Wartet auf Freigabe</h2><span class="spacer"></span><span class="muted">${items.length}</span></div>
      <p class="mt-0 mb-3 mx-0 text-sm measure muted">
        Neue Agenten eines Zugangs, der eine Freigabe verlangt. Sie melden schon, bekommen aber keine Befehle, keine
        Onboarding-Jobs, keine geheimen Parameter und werden mit keinem Gerät verknüpft. Nur freigeben, was wirklich zu
        diesem Kunden gehört — bei Zweifeln stimmen Netz, Herkunft oder Hardware nicht. Ein Treffer „nur Seriennummer“
        wird bei der Freigabe nicht verknüpft (die Nummer steht auf dem Aufkleber).</p>
      ${items.length ? `
        ${mayApprove ? `<div class="toolbar" id="ap-bulk" role="region" aria-label="Freigabe-Aktionen" hidden>
          <strong id="ap-count" role="status"></strong>
          <button type="button" class="btn btn-primary btn-sm" id="ap-approve">Freigeben …</button>
        </div>` : ""}
        <div class="table-scroll"><table class="data-table is-cards">
          <caption class="sr-only">Agenten, die auf Freigabe warten</caption>
          <thead><tr>${mayApprove ? `<th class="select-cell"><input type="checkbox" id="ap-all" aria-label="Alle auswählen"></th>` : ""}<th scope="col">Agent</th><th scope="col">Kunde</th><th scope="col">Registriert</th><th scope="col">Netz</th><th scope="col">Hardware</th><th scope="col">Vermutetes Gerät</th></tr></thead>
          <tbody>${rows}</tbody></table></div>`
        : `<p class="m-0 muted">✓ Kein Agent wartet auf Freigabe.</p>`}
    </section>`;
}

function wireLcPending(query) {
  const picked = new Set();
  const refresh = () => {
    const bar = document.getElementById("ap-bulk");
    if (!bar) return;
    bar.hidden = picked.size === 0;
    document.getElementById("ap-count").textContent = `${picked.size} ${picked.size === 1 ? "Agent" : "Agenten"} ausgewählt`;
  };
  view.querySelectorAll(".ap-select").forEach((cb) => cb.addEventListener("change", () => {
    if (cb.checked) picked.add(Number(cb.dataset.id)); else picked.delete(Number(cb.dataset.id));
    refresh();
  }));
  document.getElementById("ap-all")?.addEventListener("change", (e) => {
    view.querySelectorAll(".ap-select").forEach((cb) => { if (cb.checked !== e.target.checked) { cb.checked = e.target.checked; cb.dispatchEvent(new Event("change")); } });
  });
  document.getElementById("ap-approve")?.addEventListener("click", async () => {
    if (await approveAgents([...picked])) renderRmmAgentLifecycle(query);
  });
}

// Wartende Agenten freigeben — EINE Funktion für beide Einstiege (Navigations-Umbau Abschluss-
// Fixrunde): kundenübergreifend hier (RMM-Einstellungen › Agent-Freigaben) und je Kunde in
// der Hinweisleiste über Kunde › Geräte. Rückfrage, Aufruf, Meldung; true = etwas freigegeben.
async function approveAgents(agentIds) {
  const n = agentIds.length;
  if (!n) return false;
  const ok = await stackDialog.confirm(`${n} ${n === 1 ? "Agent" : "Agenten"} freigeben? Danach bekommen sie Befehle, Onboarding-Jobs und deren geheime Parameter; ein über MachineGuid, SMBIOS-UUID oder AD-Konto erkanntes Gerät wird verknüpft.`,
    { title: "Agenten freigeben", confirmLabel: "Freigeben" });
  if (!ok) return false;
  try {
    const out = await api("/api/rmm/agents/approve", { method: "POST", body: JSON.stringify({ agentIds }) });
    stackDialog.notice(`${out.approved} freigegeben${out.linked ? `, ${out.linked} mit ihrem Gerät verknüpft` : ""}${out.conflicts ? `, ${out.conflicts} als Dublette (Gerät hat schon einen Agenten)` : ""}${out.skipped ? `, ${out.skipped} übersprungen (nicht mehr wartend)` : ""}.`);
    return true;
  } catch (err) { stackDialog.error(err.message); return false; }
}


async function renderRmmAgentLifecycle(query) {
  view.innerHTML = loadingHtml("Lädt Agenten …");
  // Zwei Ansichten einer Seite (Audit B, D8): „Agent-Freigaben" (Geräte) ist der Alltag — wer wartet auf Freigabe;
  // „Agent-Lebenszyklus" (Erweitert) ist Wiederanlauf, Stilllegung, Dubletten, Zugänge und Papierkorb.
  const lifecycle = !!(query && (query.get("ansicht") === "lebenszyklus" || query.has("seit") || query.has("tage")));
  const pageTitle = lifecycle ? "Agent-Lebenszyklus" : "Agent-Freigaben";
  setHeaderPath(["RMM", "#/rmm"], ["RMM-Einstellungen", "#/rmm/konfiguration"], pageTitle);
  const days = query && ["90", "180"].includes(query.get("tage")) ? query.get("tage") : "30";
  const since = query && query.get("seit") ? `?since=${encodeURIComponent(query.get("seit"))}` : "";
  const [data, rec] = await Promise.all([
    api(`/api/rmm/agents/lifecycle?days=${days}`),
    api(`/api/rmm/recovery${since}`).catch((err) => ({ error: err.message })),
  ]);
  const may = can("rmm.agent.revoke");
  const mayLink = can("rmm.agent.link");
  const soon = (p) => p.expires_at && new Date(p.expires_at).getTime() < Date.now() + 14 * 86400000;
  view.innerHTML = `
    ${rmmAdminHead(lifecycle ? "lebenszyklus" : "agenten", { title: pageTitle, introHtml: `${lifecycle
          ? `Wiederanlauf nach einem Ausfall, Agenten, die lange still sind, doppelt registrierte Geräte (geklonte Images) und Zugänge mit Ablauf. Außer Betrieb genommene Agenten liegen ${data.retireDays} Tage im Papierkorb.`
          : "Neue Agenten melden sich hier an und bekommen erst nach deiner Freigabe Befehle."}`, })}
    <div data-lc-part="freigaben"${lifecycle ? " hidden" : ""}>
      ${data.pending && data.pending.length ? lcPendingHtml(data.pending, { mayApprove: can("rmm.agent.quarantine") }) : `<section class="mt-4 card">
        <h2 class="mt-0">Wartet auf Freigabe</h2>
        <div class="empty-state"><p><span aria-hidden="true">✓</span> Kein Agent wartet auf Freigabe. Neue Agenten erscheinen hier, sobald sie sich anmelden.</p>
          <p>Einen Agenten installierst du beim Kunden unter „RMM für diesen Kunden“ › Agent installieren.</p>
          <a class="btn btn-secondary" href="#/kunden">Kunden öffnen</a></div>
      </section>`}
    </div>
    <div data-lc-part="lebenszyklus"${lifecycle ? "" : " hidden"}>
    ${rec.error ? `<div class="callout callout-danger" role="alert"><p><span aria-hidden="true">✕</span> Wiederanlauf: ${escapeHtml(rec.error)}</p></div>`
      : lcRecoveryHtml(rec, { mayEnroll: can("rmm.enrollment.manage"), mayRemote: can("rmm.remote.desktop") })}
    ${may ? `<div class="toolbar" id="lc-bulk" role="region" aria-label="Sammelaktionen" hidden>
      <strong id="lc-count" role="status"></strong>
      <button type="button" class="btn btn-danger btn-sm" id="lc-retire">Außer Betrieb nehmen …</button>
    </div>` : ""}
    <section class="mt-4 card" data-fold="lc-stale">
      <div class="toolbar"><h2 class="m-0">Veraltet</h2>
        <select id="lc-days" aria-label="Still seit">${[["30", "seit über 30 Tagen still"], ["90", "seit über 90 Tagen still"], ["180", "seit über 180 Tagen still"]].map(([v, l]) => `<option value="${v}"${v === days ? " selected" : ""}>${l}</option>`).join("")}</select>
        <span class="spacer"></span><span class="muted">${data.stale.length}</span></div>
      ${data.stale.length ? `<div class="table-scroll"><table class="data-table is-cards">
        <caption class="sr-only">Veraltete Agenten</caption>
        <thead><tr>${may ? `<th class="select-cell"><input type="checkbox" class="lc-all" data-for="stale" aria-label="Alle veralteten auswählen"></th>` : ""}<th scope="col">Agent</th><th scope="col">Kunde</th><th scope="col">Zuletzt gesehen</th><th scope="col">Version</th><th scope="col">Status</th></tr></thead>
        <tbody data-group="stale">${data.stale.map((a) => lcAgentRow(a, { select: may })).join("")}</tbody></table></div>` : `<p class="m-0 muted">✓ Kein Agent ist so lange still.</p>`}
    </section>
    <section class="mt-4 card" data-fold="lc-dup">
      <h2>Dubletten</h2>
      ${data.duplicates.length ? data.duplicates.map((g) => g.kind === "device" ? lcDeviceGroup(g, { may, mayLink }) : `
        <h3 class="mt-3 mb-1 mx-0">${g.kind === "machine_guid" ? "Gleiche MachineGuid" : "Gleiche SMBIOS-UUID"} <span class="text-xs muted mono">${escapeHtml(g.value)}</span></h3>
        <p class="mt-0 mb-2 mx-0 text-sm muted">${g.kind === "machine_guid" ? "Meist ein geklontes Image ohne Sysprep — jeder Klon braucht eine eigene MachineGuid." : "Dieselbe Hardware ist mehrfach registriert, z. B. nach einer Neuinstallation."} Der zuletzt gesehene steht oben.</p>
        <div class="table-scroll"><table class="data-table is-cards">
          <thead><tr>${may ? `<th class="select-cell"><span class="sr-only">Auswahl</span></th>` : ""}<th scope="col">Agent</th><th scope="col">Kunde</th><th scope="col">Zuletzt gesehen</th><th scope="col">Version</th><th scope="col">Status</th></tr></thead>
          <tbody>${g.agents.map((a) => lcAgentRow(a, { select: may })).join("")}</tbody></table></div>`).join("") : `<p class="m-0 muted">✓ Keine doppelt registrierten Geräte.</p>`}
    </section>
    <section class="mt-4 card" data-fold="lc-profiles">
      <h2>Enrollment-Profile</h2>
      ${data.profiles.length ? `<div class="table-scroll"><table class="data-table is-cards">
        <caption class="sr-only">Aktive Enrollment-Profile</caption>
        <thead><tr><th scope="col">Profil</th><th scope="col">Kunde</th><th scope="col">Läuft ab</th><th scope="col" class="num">Benutzt</th><th scope="col">Neue Agenten</th><th scope="col">Rollout</th><th scope="col">Zuletzt benutzt</th></tr></thead>
        <tbody>${data.profiles.map((p) => `<tr data-row-menu="">
          <td data-label="Profil"><a class="row-link" href="#/kunden/${p.customer_id}/rmm?abschnitt=installation">${escapeHtml(p.name || `Profil #${p.id}`)}</a></td>
          <td data-label="Kunde">${escapeHtml(p.customer_name)}</td>
          <td data-label="Läuft ab">${p.expires_at ? `${escapeHtml(wlDateTime(p.expires_at))} ${p.expired || new Date(p.expires_at) < new Date() ? rmmStatusBadge("danger", "abgelaufen") : soon(p) ? rmmStatusBadge("warn", p.expiry_word || "bald") : p.expiry_word ? `<span class="text-xs muted">${escapeHtml(p.expiry_word)}</span>` : ""}` : rmmStatusBadge("warn", "nie — unbefristet")}</td>
          <td data-label="Benutzt" class="num">${p.use_count}${p.max_uses ? ` / ${p.max_uses}` : ""}</td>
          <td data-label="Neue Agenten">${p.purpose === "recovery" ? `<span class="muted">Wiederanlauf</span>` : p.auto_approve ? rmmStatusBadge("warn", "Neue Agents sofort aktiv — Freigabe empfohlen") : rmmStatusBadge("ok", "mit Freigabe")}</td>
          <td data-label="Rollout" class="text-sm">${p.enrolled_24h || 0} in 24 h${p.pending ? ` · ${rmmStatusBadge("warn", `${p.pending} wartend`)}` : ""}${p.rejected_429 ? ` · ${rmmStatusBadge("danger", `${p.rejected_429}× abgewiesen`)}` : ""}</td>
          <td data-label="Zuletzt benutzt">${p.last_used_at ? escapeHtml(wlDateTime(p.last_used_at)) : `<span class="muted">nie</span>`}</td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 muted">Kein aktives Enrollment-Profil.</p>`}
    </section>
    <section class="mt-4 card" data-fold="lc-trash">
      <h2>Papierkorb</h2>
      ${data.trash.length ? `<div class="table-scroll"><table class="data-table is-cards">
        <caption class="sr-only">Außer Betrieb genommene Agenten</caption>
        <thead><tr><th scope="col">Agent</th><th scope="col">Kunde</th><th scope="col">Zuletzt gesehen</th><th scope="col">Version</th><th scope="col">Status</th><th scope="col">Außer Betrieb</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${data.trash.map((a) => lcAgentRow(a, {
          select: false,
          extra: `<td data-label="Außer Betrieb">${escapeHtml(wlDateTime(a.retired_at))} · ${escapeHtml(a.retired_by)}</td>
            <td class="row-menu-cell">${may ? `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${a.hostname}`) : ""}<div data-row-actions hidden><button type="button" class="btn btn-ghost btn-sm" data-restore="${a.id}">Wiederherstellen (in Quarantäne)</button></div>` : ""}</td>`,
        })).join("")}</tbody></table></div>` : `<p class="m-0 muted">Kein Agent außer Betrieb genommen. Agenten, die du unter „Veraltet“ außer Betrieb nimmst, liegen hier ${data.retireDays} Tage und lassen sich zurückholen.</p>`}
    </section>
    </div>`;
  document.getElementById("lc-days").addEventListener("change", (e) => { location.hash = `#/rmm/agenten?ansicht=lebenszyklus${e.target.value === "30" ? "" : `&tage=${e.target.value}`}`; });
  if (!rec.error) wireLcRecovery(rec, query);
  wireLcPending(query);
  const selected = new Set();
  const refresh = () => {
    const bar = document.getElementById("lc-bulk");
    if (!bar) return;
    bar.hidden = selected.size === 0;
    document.getElementById("lc-count").textContent = `${selected.size} ${selected.size === 1 ? "Agent" : "Agenten"} ausgewählt`;
  };
  view.querySelectorAll(".lc-select").forEach((cb) => cb.addEventListener("change", () => {
    // Derselbe Agent kann unter "Veraltet" und "Dubletten" stehen — beide Kästchen gleich halten.
    view.querySelectorAll(`.lc-select[data-id="${cb.dataset.id}"]`).forEach((x) => (x.checked = cb.checked));
    if (cb.checked) selected.add(Number(cb.dataset.id)); else selected.delete(Number(cb.dataset.id));
    refresh();
  }));
  view.querySelectorAll(".lc-all").forEach((all) => all.addEventListener("change", () => {
    view.querySelectorAll(`[data-group="${all.dataset.for}"] .lc-select`).forEach((cb) => { if (cb.checked !== all.checked) { cb.checked = all.checked; cb.dispatchEvent(new Event("change")); } });
  }));
  document.getElementById("lc-retire")?.addEventListener("click", async () => {
    const reason = await stackDialog.prompt(`${selected.size} ${selected.size === 1 ? "Agent" : "Agenten"} außer Betrieb nehmen? Der Agent-Schlüssel ist sofort ungültig, wartende Befehle werden abgebrochen. ${data.retireDays} Tage lang lässt sich das rückgängig machen (der Agent kommt dann in Quarantäne).\n\nGrund (optional):`,
      { title: "Außer Betrieb nehmen", value: "", confirmLabel: "Außer Betrieb nehmen", required: false });
    if (reason === null) return;
    try {
      const out = await api("/api/rmm/agents/retire", { method: "POST", body: JSON.stringify({ agentIds: [...selected], reason }) });
      if (!rmmHoldNotice(out)) stackDialog.notice(`${out.retired} ${out.retired === 1 ? "Agent" : "Agenten"} außer Betrieb genommen.`);
      renderRmmAgentLifecycle(query);
    } catch (err) { stackDialog.error(err.message); }
  });
  view.querySelectorAll("[data-restore]").forEach((b) => b.addEventListener("click", async () => {
    try {
      const out = await api(`/api/rmm/agents/${b.dataset.restore}/restore`, { method: "POST" });
      stackDialog.notice(out && out.unlinked
        ? "Wiederhergestellt — in Quarantäne und ohne Gerät, weil dort inzwischen ein anderer aktiver Agent hängt. Er steht jetzt unter Dubletten."
        : "Wiederhergestellt — der Agent steht in Quarantäne, bis er freigegeben wird.");
      renderRmmAgentLifecycle(query);
    } catch (err) { stackDialog.error(err.message); }
  }));
  // P0-4: ein Konflikt-Agent übernimmt das Gerät (der bisherige geht außer Betrieb).
  view.querySelectorAll("[data-replace-agent]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      if (await linkAgentToDevice(b.dataset.replaceAgent, b.dataset.device)) {
        stackDialog.notice("Zugeordnet — der bisherige Agent liegt im Papierkorb.");
        renderRmmAgentLifecycle(query);
      } else b.disabled = false;
    } catch (err) { b.disabled = false; stackDialog.error(err.message); }
  }));
  if (window.stackFold) window.stackFold.wire(view, { storageKey: "doku.folds" });
}
