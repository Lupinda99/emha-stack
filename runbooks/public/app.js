const view = document.getElementById("view");
let me = { username: "", name: "", email: "", isAdmin: false, permissions: [], permsLocked: false };
// Rechte aus den Rollen (Einstellungen → Rollen). Der Server prüft selbst; hier nur ausblenden bzw.
// über data-perm deaktivieren (shared/perms-ui.js).
const can = (key) => !!window.stackPerms && window.stackPerms.can(key);
// Abgeschlossene Durchläufe ändert nur, wer den Nachweis zurücksetzen darf.
const mayWorkOn = (run) => can("runbooks.ausfuehren") && (run.status !== "erledigt" || can("runbooks.nachweis-zuruecksetzen"));
let customersCache = [];
let usersCache = [];
let templatesCache = [];

// textContent/innerHTML escaped nur & < > und geschützte Leerzeichen — Anführungszeichen bleiben
// stehen. Die Formularfelder setzen Fremddaten aber in `value="…"`, wo ein `"` aus dem Attribut
// ausbräche; deshalb hier zusätzlich beide Anführungszeichen.
const PLUS_ICON = stackIcon("plus");

// Primäraktion im Kopf je aktivem Reiter (Durchlauf/Vorlage anlegen) -- Bauregel: SVG-Plus +
// "<Objekt> anlegen", rechts im .view-header, statt "+ X" im Kartenkopf/der Werkzeugleiste.
// Mehr-Menü (shared/more-menu.js, Ereignisdelegation): Seltenes statt eigener Knöpfe. items: { id?, label, href?, download?,
// perm?, danger? } oder "sep" für die Trennlinie; Gefährliches steht zuletzt hinter einer Trennlinie. Ein Eintrag ohne href ist ein
// Knopf, dessen Handler die Ansicht über die id verdrahtet.
let moreSeq = 0;
function moreMenuHtml(items, { label = "Mehr", cls = "btn btn-secondary" } = {}) {
  const list = items.filter(Boolean);
  if (!list.length) return "";
  const id = `more-list-${++moreSeq}`;
  const entries = list.map((it) => {
    if (it === "sep") return `<div class="menu-sep" role="separator"></div>`;
    const attrs = `class="menu-item${it.danger ? " is-danger" : ""}" role="menuitem"${it.id ? ` id="${it.id}"` : ""}${it.perm ? ` data-perm="${it.perm}"` : ""}`;
    return it.href
      ? `<a ${attrs} href="${escapeHtml(it.href)}"${it.download ? " download" : ""}>${escapeHtml(it.label)}</a>`
      : `<button type="button" ${attrs}>${escapeHtml(it.label)}</button>`;
  }).join("");
  return `<div class="more-menu"><button type="button" class="${cls}" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${id}">${stackIcon("more")} ${escapeHtml(label)}</button><div class="menu more-menu-list" id="${id}" role="menu" hidden>${entries}</div></div>`;
}

function setHeaderAction(action, more = []) {
  const el = document.getElementById("view-head-actions");
  if (!el) return;
  if (!action && !more.length) {
    el.innerHTML = "";
    return;
  }
  const perm = action && action.perm ? ` data-perm="${action.perm}"` : "";
  el.innerHTML = `${action ? `<button type="button" class="btn btn-primary" id="hdr-new-btn" data-shortcut="new"${perm}${action.disabled ? " disabled" : ""}>${PLUS_ICON} ${escapeHtml(action.label)}</button>` : ""}${moreMenuHtml(more)}`;
  if (action) document.getElementById("hdr-new-btn").addEventListener("click", action.onClick);
}

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
// „ok ist leise“ (ID-03): eine Kennzahl mit Wert 0 ist gedämpft (.is-quiet: grau, kein Streifen, kein Grün); Farbe und
// Stufe erst bei Wert > 0.
function kpiClass(n, level = "") {
  return n > 0 ? `kpi${level ? " " + level : ""}` : "kpi is-quiet";
}
function fmtDate(ts) {
  return window.stackFormat.dateTime(ts);
}
function fmtDay(ts) {
  return window.stackFormat.date(ts);
}
// <input type="date"> arbeitet mit dem Kalendertag; gespeichert wird das Ende dieses Tages (Ortszeit),
// damit „fällig am 30.09." nicht schon um Mitternacht als überfällig gilt.
function dayToDueAt(value) {
  if (!value) return null;
  const [y, m, d] = value.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 23, 59, 59, 0).getTime();
}
function dueAtToDay(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function api(path, opts) {
  let res;
  try {
    res = await fetch(path, {
      method: opts?.method || "GET",
      headers: opts?.body ? { "content-type": "application/json" } : undefined,
      body: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) {
    throw new Error(friendlyFetchError(e));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  return data;
}

// --- Icons: gemeinsamer Satz aus shared/icons.js (stackIcon) -------------------------------------
const ICON_UP = stackIcon("chevron-up");
const ICON_DOWN = stackIcon("chevron-down");
const ICON_TRASH = stackIcon("trash");
const ICON_PLUS = stackIcon("plus");
const ICON_PRINT = stackIcon("print");
const ICON_CLIPBOARD = stackIcon("clipboard", 40, { cls: "icon" });

// --- Zustand / Anzeige ------------------------------------------------------------------------
const STATUS_LABELS = { offen: "Offen", in_arbeit: "In Arbeit", erledigt: "Erledigt", abgebrochen: "Abgebrochen" };
const STATUS_MARK = { offen: "–", in_arbeit: "›", erledigt: "✓", abgebrochen: "✕" };
const STATUS_BADGE = { offen: "", in_arbeit: "badge-info", erledigt: "st-ok", abgebrochen: "st-crit" };
function statusBadge(run) {
  const s = run.status;
  // In eine `.badges`-Hülle statt lose Spans mit Leerzeichen dazwischen: eine <td> ist kein
  // Flex-Kontext, ohne Hülle überlappten sich Status- und Überfällig-Badge beim Zeilenumbruch
  // (Nutzer-Befund 2026-09-23, Übersicht „Überfällig" + Durchläufe-Liste).
  // Erledigt ist der Normalfall am Ende: leiser Text ohne Pille („ok ist leise“), Pillen nur für offene und abweichende Zustände.
  // Ein Durchlauf, ein Zustand: überfällig ersetzt die Pille des Status, der Status steht als Wort dahinter.
  const html = run.overdue && s !== "erledigt" && s !== "abgebrochen"
    ? `<span class="badge st-warn">! Überfällig · ${STATUS_LABELS[s] || s}</span>`
    : s === "erledigt"
      ? `<span class="st-text st-ok is-quiet">${STATUS_MARK[s]} ${STATUS_LABELS[s]}</span>`
      : `<span class="badge ${STATUS_BADGE[s] || ""}">${STATUS_MARK[s] || ""} ${STATUS_LABELS[s] || s}</span>`;
  return `<span class="badges">${html}</span>`;
}
function progressHtml(p, { large = false } = {}) {
  const done = p.total > 0 && p.finished === p.total;
  return `<span class="progress-cell"><span class="progress ${large ? "progress-lg" : ""} ${done ? "is-done" : ""}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p.percent}" aria-label="Fortschritt ${p.percent} Prozent, ${escapeHtml(p.label)}"><span class="progress-fill" data-percent="${p.percent}"></span></span><span class="progress-text">${p.percent} % (${escapeHtml(p.label)})</span></span>`;
}
// Breite erst nach dem Einfügen setzen — kein Inline-Style im Markup.
function applyProgressWidths(scope) {
  scope.querySelectorAll(".progress-fill[data-percent]").forEach((el) => {
    el.style.width = `${Math.max(0, Math.min(100, Number(el.dataset.percent) || 0))}%`;
  });
}
function field(labelHtml, controlHtml) {
  return `<div class="field">${labelHtml}${controlHtml}</div>`;
}
function selectOptions(items, selected, { emptyLabel } = {}) {
  let html = emptyLabel != null ? `<option value="">${escapeHtml(emptyLabel)}</option>` : "";
  html += items.map((it) => `<option value="${escapeHtml(String(it.value))}" ${String(it.value) === String(selected ?? "") ? "selected" : ""}>${escapeHtml(it.label)}</option>`).join("");
  return html;
}
function assigneeOptions(selected, group = "") {
  const items = usersCache.map((u) => ({ value: u.username, label: u.name ? `${u.name} (${u.username})` : u.username }));
  if (selected && !usersCache.some((u) => u.username === selected)) items.unshift({ value: selected, label: selected });
  // Gruppen-Durchlauf (Zeitplan mit Gruppe): ohne Person liegt er bei der Gruppe.
  return selectOptions(items, selected, { emptyLabel: group ? `— Gruppe ${group} —` : "— nicht zugewiesen —" });
}

async function loadCustomers() {
  customersCache = (await api("/api/customers")).customers;
  return customersCache;
}
// Auswahlfelder (neuer Durchlauf, Filter) zeigen deaktivierte Kunden nicht an — an bestehenden
// Durchläufen bleibt der Name über customerName trotzdem sichtbar.
function activeCustomers() {
  return customersCache.filter((c) => c.active !== false);
}
async function loadUsers() {
  usersCache = (await api("/api/users")).users;
  return usersCache;
}
async function loadTemplates(includeArchived = false) {
  templatesCache = (await api(`/api/templates${includeArchived ? "" : "?archived=false"}`)).templates;
  return templatesCache;
}

// --- Dialoge -----------------------------------------------------------------------------------
// Alle Dialoge laufen über shared/dialog.js: stackDialog.open (Fokusfalle, Escape, Klick auf den
// Hintergrund, Fokusrückgabe), stackDialog.confirm für Rückfragen. Ein Routenwechsel schließt offene
// Dialoge (stackDialog.closeAll in render()), sonst läge die Schicht über der neuen Ansicht.

// --- Routing: #/overview | #/runs | #/runs/new | #/runs/:id | #/runs/:id/step/:n | #/templates |
// #/templates/new|:id | #/customers
// #/runs?customerId=<id>[&overdue=true] ist der ältere Deep-Link aus dem Kunden-Cockpit;
// #/runs?customer=<centralId> ist die verbindliche Console-Konvention (Z5) — beide werden geparst.
const TABS = ["overview", "runs", "templates", "customers", "automation"];
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [pathPart, queryPart] = raw.split("?");
  const parts = pathPart.split("/");
  const unknown = parts[0] !== "" && !TABS.includes(parts[0]);
  const tab = TABS.includes(parts[0]) ? parts[0] : "overview";
  // Vertrag 2.5: die Shell hängt ?customer= an die Wurzel-URL (vor dem #), nicht an den Hash — wenn
  // ein Modul-Link im Cockpit bereits einen eigenen Hash mitbringt (z. B. "#/runs"), würde die reine
  // Boot-Umleitung (init()) ihn nie sehen. location.search deshalb hier IMMER als Grundlage nehmen,
  // eine Query im Hash selbst (ältere Deep-Links) gewinnt bei Überschneidung (Review B3).
  const params = new URLSearchParams(location.search);
  for (const [key, value] of new URLSearchParams(queryPart || "")) params.set(key, value);
  return { tab, unknown, id: parts[1] || "", sub: parts[2] || "", subId: parts[3] || "", params };
}
// Nur positive ganze Zahlen sind IDs; alles andere ("abc", "0", "1.5") führt zum Leerzustand.
function parseId(raw) {
  return /^[1-9]\d*$/.test(raw) ? Number(raw) : null;
}
// uuid v4-artig, wie sie der zentrale Kundenstamm als central_id vergibt.
function isUuid(raw) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(raw || ""));
}
// Löst eine central_id über den (bereits geladenen) Kunden-Cache in die lokale ID auf. Ohne Treffer
// (Kunde noch nicht synchronisiert) bleibt die uuid als Filterwert stehen — der Server liefert dann
// einfach keine Treffer, statt den Deep-Link stumm zu verwerfen.
function resolveCustomerId(raw) {
  if (!isUuid(raw)) return raw;
  const match = customersCache.find((c) => c.centralId === raw);
  return match ? String(match.id) : raw;
}
function notFoundHtml(what, backHash, backLabel) {
  return `<div class="empty-state"><h2>${escapeHtml(what)} nicht gefunden</h2><p>Der Eintrag existiert nicht oder wurde gelöscht.</p><a class="btn btn-secondary" href="${backHash}">${escapeHtml(backLabel)}</a></div>`;
}
function isNotFound(err) {
  return err && (err.status === 404 || err.message === "Nicht gefunden" || err.message === "Kunde im Papierkorb");
}
function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function wireTabs() {
  const tablist = document.querySelector('[role="tablist"]');
  wireTablist(tablist, (tab) => {
    navigate(`#/${tab.dataset.tab}`);
    document.getElementById(tab.id)?.focus();
  });
}
// Überschrift je Reiter (AX-07): shared/app-shell.js baut daraus den Seitentitel „Reiter · Runbooks · Marke“.
const TAB_HEADINGS = { overview: "Übersicht", runs: "Durchläufe", templates: "Vorlagen", customers: "Kunden", automation: "Automatisierung" };
// Einleitung je Reiter: sie steht unter der Überschrift und muss zu ihr passen (vorher stand unter
// „Kunden" der Satz über Vorlagen).
const TAB_INTROS = {
  overview: "Was überfällig ist, was bei dir liegt und wer wie viele offene Durchläufe hat.",
  runs: "Durchläufe Schritt für Schritt abarbeiten und nachvollziehbar abschließen; jeder Schritt hält Name und Zeitpunkt fest.",
  templates: "Wiederkehrende Abläufe als Vorlage anlegen: Schritte mit Rolle, Pflichtkennzeichen und geschätzter Dauer.",
  customers: "Kunden, denen Durchläufe zugeordnet werden. Alles Weitere pflegst du im Kundenstamm.",
  automation: "Durchläufe nach Zeitplan, bei neuen Kunden oder aus Ticket-Kategorien automatisch starten.",
};
// Titel des Browser-Tabs für Unteransichten (Durchlauf, Vorlage, Schritt): die H1 bleibt der Bereichsname, data-view-title
// (shared/app-shell.js) macht daraus „Durchlauf · Onboarding Müller · Runbooks · Marke“. Jeder Routenwechsel setzt es zurück.
function setViewTitle(text) {
  const h1 = document.querySelector("#view-head h1");
  if (!h1) return;
  if (text) h1.setAttribute("data-view-title", text);
  else h1.removeAttribute("data-view-title");
}
function syncTabAttrs(activeTab) {
  setViewTitle("");
  const h1 = document.querySelector("#view-head h1");
  if (h1 && TAB_HEADINGS[activeTab] && h1.textContent !== TAB_HEADINGS[activeTab]) h1.textContent = TAB_HEADINGS[activeTab];
  const intro = document.querySelector("#view-head .view-title > p");
  if (intro && TAB_INTROS[activeTab] && intro.textContent !== TAB_INTROS[activeTab]) intro.textContent = TAB_INTROS[activeTab];
  document.querySelectorAll('[role="tablist"] [role="tab"]').forEach((btn) => {
    const selected = btn.dataset.tab === activeTab;
    btn.setAttribute("aria-selected", String(selected));
    btn.classList.toggle("active", selected);
    btn.tabIndex = selected ? 0 : -1;
  });
}

// Jeder Routenwechsel zählt hoch; eine Ansicht, deren Daten erst nach einem weiteren Wechsel
// eintreffen, schreibt nicht mehr (sonst gewänne bei schnellem Tab-Wechsel die langsamste Antwort).
let renderGen = 0;
function isStale(gen) {
  return gen !== renderGen;
}

async function render() {
  const gen = ++renderGen;
  stackDialog.closeAll();
  detachWorkModeKeys();
  const route = parseHash();
  if (route.unknown) {
    // Unbekannte Adresse (#/foo): Hinweis und Rückfall auf die Übersicht (RA-01).
    stackShell.unknownRoute({ home: "#/overview" });
    return;
  }
  syncTabAttrs(route.tab);
  setHeaderAction(null); // je Reiter neu gesetzt (renderOverview/renderRuns/renderTemplates); sonst leer.
  view.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">${stackText.LOADING}</span><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
  try {
    switch (route.tab) {
      case "runs": {
        if (route.id === "new") {
          await renderRuns();
          if (isStale(gen)) return;
          const templateId = parseId(route.params.get("template") || "");
          // Übergabe aus dem Assistenten (Paket P5, shared/handoff.js): Betreff, Gerät und Herkunft kommen
          // zusätzlich zum Kunden; angelegt wird erst mit dem Klick auf „Anlegen“.
          const handoff = window.stackHandoff && window.stackHandoffPrefill
            ? window.stackHandoffPrefill.fromHandoff(window.stackHandoff.read("?" + route.params.toString(), ""))
            : null;
          const preset = {
            customerId: resolveCustomerId(route.params.get("customer") || ""),
            templateId: templateId || undefined,
            ...(handoff ? { subject: handoff.subject, deviceKey: handoff.deviceKey, handoffFrom: handoff.from } : {}),
          };
          if (handoff) window.stackHandoff.consume(); // ein Neuladen öffnet den Dialog nicht noch einmal vorbefüllt
          openNewRunDialog(preset);
          break;
        }
        if (route.id) {
          const id = parseId(route.id);
          if (!id) {
            view.innerHTML = notFoundHtml("Durchlauf", "#/runs", "Zu den Durchläufen");
            break;
          }
          if (route.sub === "step") {
            await renderRunWorkMode(id, parseId(route.subId) || 1);
            break;
          }
          // Mobil (< 640 px): ein laufender Durchlauf öffnet direkt im Arbeitsmodus beim ersten
          // offenen Schritt; "Alle Schritte" führt von dort in die Listenansicht (UX-Konzept 8) – mit
          // ?liste=1, sonst leitete dieselbe Regel sofort wieder in den Arbeitsmodus um.
          if (window.matchMedia("(max-width: 639px)").matches && !route.params.has("liste")) {
            const r = await api(`/api/runs/${id}`).catch(() => null);
            if (isStale(gen)) return;
            if (r && (r.status === "offen" || r.status === "in_arbeit")) {
              const firstOpen = r.steps.findIndex((s) => !s.done && !s.skipped && !s.hidden);
              navigate(`#/runs/${id}/step/${firstOpen >= 0 ? firstOpen + 1 : 1}`);
              return;
            }
          }
          await renderRunDetail(id);
          break;
        }
        // Deep-Link aus dem Kunden-Cockpit: ersetzt den Filter vollständig, wie der "Durchläufe"-Link
        // in der Kundenliste es auch tut. `customer` (uuid, Console-Konvention) hat Vorrang vor der
        // älteren lokalen `customerId`.
        const qCustomerUuid = route.params.get("customer");
        const qCustomerId = route.params.get("customerId");
        if (qCustomerUuid || qCustomerId) {
          if (qCustomerUuid) await loadCustomers();
          if (isStale(gen)) return;
          runsFilter = {
            ...emptyRunsFilter(),
            overdue: route.params.get("overdue") === "true",
            customerId: qCustomerUuid ? resolveCustomerId(qCustomerUuid) : qCustomerId,
          };
        }
        // Offboarding (doku, Paket rmm-p1-offboarding): #/runs?assignee=<Anmeldename>.
        const qAssignee = route.params.get("assignee");
        if (qAssignee) runsFilter = { ...emptyRunsFilter(), assignee: qAssignee.slice(0, 150) };
        await renderRuns();
        break;
      }
      case "templates": {
        if (route.id === "new") {
          await renderTemplateEditor(null);
          break;
        }
        if (route.id) {
          const id = parseId(route.id);
          if (id) await renderTemplateEditor(id);
          else view.innerHTML = notFoundHtml("Vorlage", "#/templates", "Zu den Vorlagen");
          break;
        }
        await renderTemplates();
        break;
      }
      case "customers":
        await renderCustomers();
        break;
      case "automation":
        await renderAutomation();
        break;
      case "overview":
      default:
        await renderOverview();
    }
  } catch (err) {
    if (isStale(gen)) return;
    view.innerHTML = `<p class="field-error">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
  applyProgressWidths(view);
}

// --- Gemeinsame Tabelle der Durchläufe ---------------------------------------------------------
// selectable: erste Spalte mit Ankreuzfeld für Massenaktionen (R6); selected = Set der IDs.
// Automatisch gestartete Durchläufe tragen ihre Herkunft sichtbar in der Liste (Auftrag 2026-09-29:
// ein Automatismus darf nicht unbemerkt liegen bleiben).
const AUTO_SOURCE_NOTE = { schedule: "Automatisch gestartet (Zeitplan)", new_customer: "Automatisch gestartet (neuer Kunde)" };
function runsTableHtml(runs, { showAssignee = true, selectable = false, selected = null } = {}) {
  const allChecked = selectable && runs.length > 0 && runs.every((r) => selected.has(r.id));
  return `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Durchläufe</caption>
    <thead><tr>${selectable ? `<th scope="col" class="col-select"><label class="check"><input type="checkbox" id="runs-select-all" ${allChecked ? "checked" : ""}><span class="sr-only">Alle angezeigten auswählen</span></label></th>` : ""}<th scope="col">Titel</th><th scope="col">Vorlage</th><th scope="col">Kunde</th>${showAssignee ? '<th scope="col">Zuständig</th>' : ""}<th scope="col">Fällig</th><th scope="col">Fortschritt</th><th scope="col">Status</th></tr></thead>
    <tbody>${runs
      .map(
        (r) => `<tr data-id="${r.id}">
      ${selectable ? `<td class="col-select"><label class="check"><input type="checkbox" class="run-select" data-id="${r.id}" ${selected.has(r.id) ? "checked" : ""}><span class="sr-only">${escapeHtml(r.title)} auswählen</span></label></td>` : ""}
      <td><a class="row-link" href="#/runs/${r.id}">${escapeHtml(r.title)}</a>${r.subject ? `<span class="row-sub">${escapeHtml(r.subject)}</span>` : ""}${AUTO_SOURCE_NOTE[r.source] ? `<span class="row-sub">${AUTO_SOURCE_NOTE[r.source]}</span>` : ""}</td>
      <td>${escapeHtml(r.templateName || "—")} <span class="muted">v${r.templateVersion}</span></td>
      <td>${escapeHtml(r.customerName || "—")}</td>
      ${showAssignee ? `<td>${escapeHtml(r.assigneeName || "—")}</td>` : ""}
      <td class="${r.overdue ? "st-text st-warn" : ""}">${r.dueAt ? fmtDay(r.dueAt) : "—"}</td>
      <td>${progressHtml(r.progress)}</td>
      <td>${statusBadge(r)}</td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}

// --- Übersicht ---------------------------------------------------------------------------------
async function renderOverview() {
  const gen = renderGen;
  const [dash, templates] = await Promise.all([api("/api/dashboard"), loadTemplates(true), loadUsers()]);
  if (isStale(gen)) return;
  const total = dash.counts.offen + dash.counts.inArbeit + dash.counts.erledigt + dash.counts.abgebrochen;

  if (total === 0 && templates.length === 0) {
    view.innerHTML = `<div class="empty-state">
      ${ICON_CLIPBOARD}
      <h2>Noch keine Vorlagen und Durchläufe</h2>
      <p>runbooks führt wiederkehrende Abläufe — Mitarbeiter-Onboarding, Offboarding, Neukunden-Aufnahme, Wartungsroutinen — als Checkliste durch und hält fest, wer welchen Schritt wann erledigt hat. Zuerst eine Vorlage anlegen, dann daraus einen Durchlauf starten.</p>
      <button class="btn btn-primary" id="ov-first-template" data-perm="runbooks.vorlagen">Erste Vorlage anlegen</button>
    </div>`;
    document.getElementById("ov-first-template").addEventListener("click", () => navigate("#/templates/new"));
    return;
  }
  // Die Übersicht zeigt höchstens 50 Zeilen je Liste; der Rest steckt hinter „Alle anzeigen“.
  const moreLink = (shown, all, filter) => (all > shown ? `<a href="#/runs" class="ov-more" data-filter="${filter}">Alle ${all} anzeigen</a>` : "");
  const overdueTotal = dash.overdueTotal ?? dash.overdue.length;
  const mineTotal = dash.mineTotal ?? dash.mine.length;

  view.innerHTML = `
    <!-- Kennzahlen aus shared/tokens.css (.kpi-grid/.kpi): Zahl oben, Wort darunter; „Überfällig"
         nur dann als Warnung (Zeichen + Kante), wenn wirklich etwas überfällig ist. -->
    <ul class="kpi-grid" aria-label="Kennzahlen">
      <li><a class="${kpiClass(dash.counts.offen)}" href="#/runs" data-filter="offen"><span class="kpi-value">${dash.counts.offen}</span><span class="kpi-label">Offen</span></a></li>
      <li><a class="${kpiClass(dash.counts.inArbeit, "is-info")}" href="#/runs" data-filter="in_arbeit"><span class="kpi-value">${dash.counts.inArbeit}</span><span class="kpi-label">In Arbeit</span></a></li>
      <li><a class="${kpiClass(dash.counts.ueberfaellig, "st-warn")}" href="#/runs" data-filter="overdue"><span class="kpi-value">${dash.counts.ueberfaellig}</span><span class="kpi-label">Überfällig</span></a></li>
      <li><a class="${kpiClass(dash.counts.erledigt, "st-ok")}" href="#/runs" data-filter="erledigt"><span class="kpi-value">${dash.counts.erledigt}</span><span class="kpi-label">Erledigt</span></a></li>
    </ul>

    <section class="card mt-5">
      <div class="card-head"><h2>Überfällig</h2><span class="muted">${overdueTotal} ${overdueTotal === 1 ? "Durchlauf" : "Durchläufe"}</span></div>
      ${dash.overdue.length ? runsTableHtml(dash.overdue) : `<p class="muted">Kein Durchlauf ist überfällig.</p>`}
      ${moreLink(dash.overdue.length, overdueTotal, "overdue")}
    </section>

    <section class="card mt-5">
      <div class="card-head"><h2>Meine Durchläufe</h2></div>
      ${dash.mine.length ? runsTableHtml(dash.mine, { showAssignee: false }) : `<p class="muted">Kein offener Durchlauf ist ${escapeHtml(me.name || "dir")} zugewiesen.</p>`}
      ${moreLink(dash.mine.length, mineTotal, "mine")}
    </section>

    <section class="card mt-5">
      <h2>Offene Durchläufe je Zuständigem</h2>
      ${dash.byAssignee.length
        ? `<div class="table-wrap"><table class="data-table">
        <caption class="sr-only">Offene Durchläufe je Zuständigem</caption>
        <thead><tr><th scope="col">Zuständig</th><th scope="col" class="num">Offen</th><th scope="col" class="num">In Arbeit</th><th scope="col" class="num">Überfällig</th></tr></thead>
        <tbody>${dash.byAssignee.map((a) => `<tr><td>${escapeHtml(a.assigneeName)}</td><td class="num">${a.offen}</td><td class="num">${a.inArbeit}</td><td class="num ${a.ueberfaellig ? "st-text st-warn" : ""}">${a.ueberfaellig ? "! " : ""}${a.ueberfaellig}</td></tr>`).join("")}</tbody>
      </table></div>`
        : `<p class="muted">Keine offenen Durchläufe.</p>`}
    </section>
  `;
  view.querySelectorAll(".kpi[data-filter], .ov-more[data-filter]").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      const f = a.dataset.filter;
      if (f === "mine") runsFilter = { ...emptyRunsFilter(), assignee: me.username || "", status: "aktiv" };
      else runsFilter = { ...emptyRunsFilter(), status: f === "overdue" ? "" : f, overdue: f === "overdue" };
      navigate("#/runs");
    })
  );
  setHeaderAction({ label: "Durchlauf anlegen", perm: "runbooks.ausfuehren", onClick: () => openNewRunDialog() });
}

// --- Durchläufe --------------------------------------------------------------------------------
// Liste in SQL (R6): der Server filtert, sortiert und liefert seitenweise; „Mehr laden“ hängt die
// nächste Seite an. Auswahl für Massenaktionen bleibt über „Mehr laden“ hinweg bestehen und wird
// bei jedem Filterwechsel geleert.
function emptyRunsFilter() {
  return { status: "", overdue: false, customerId: "", assignee: "", templateId: "", source: "", q: "", sort: "status" };
}
let runsFilter = emptyRunsFilter();
let runsSelected = new Set();
const RUNS_SORTS = [
  { value: "status", label: "Sortierung: Status" },
  { value: "due", label: "Sortierung: Fälligkeit" },
  { value: "created", label: "Sortierung: neueste zuerst" },
  { value: "completed", label: "Sortierung: zuletzt abgeschlossen" },
  { value: "customer", label: "Sortierung: Kunde" },
  { value: "title", label: "Sortierung: Titel" },
];

function runsParams(extra = {}) {
  const params = new URLSearchParams();
  if (runsFilter.status) params.set("status", runsFilter.status);
  if (runsFilter.overdue) params.set("overdue", "true");
  if (runsFilter.customerId) params.set("customerId", runsFilter.customerId);
  if (runsFilter.assignee) params.set("assignee", runsFilter.assignee);
  if (runsFilter.templateId) params.set("templateId", runsFilter.templateId);
  if (runsFilter.source) params.set("source", runsFilter.source);
  if (runsFilter.q) params.set("q", runsFilter.q);
  if (runsFilter.sort && runsFilter.sort !== "status") params.set("sort", runsFilter.sort);
  for (const [k, v] of Object.entries(extra)) params.set(k, String(v));
  return params;
}

async function renderRuns() {
  const gen = renderGen;
  await Promise.all([loadCustomers(), loadUsers(), loadTemplates(true)]);
  const data = await api(`/api/runs?${runsParams()}`);
  if (isStale(gen)) return;
  let runs = data.runs;
  let total = data.total ?? runs.length;
  const anyFilter = ["status", "overdue", "customerId", "assignee", "templateId", "source", "q"].some((k) => runsFilter[k]);
  const mayBulk = can("runbooks.ausfuehren");
  runsSelected = new Set([...runsSelected].filter((id) => runs.some((r) => r.id === id)));

  view.innerHTML = `
    <div class="toolbar no-print mb-4">
      <label class="sr-only" for="f-status">Status</label>
      <select id="f-status" class="mw-160">${selectOptions(
        [{ value: "aktiv", label: "Offen + In Arbeit" }, { value: "offen", label: "Offen" }, { value: "in_arbeit", label: "In Arbeit" }, { value: "erledigt", label: "Erledigt" }, { value: "abgebrochen", label: "Abgebrochen" }],
        runsFilter.status,
        { emptyLabel: "Alle Status" }
      )}</select>
      <label class="sr-only" for="f-customer">Kunde</label>
      <select id="f-customer" class="mw-200">${selectOptions(activeCustomers().map((c) => ({ value: c.id, label: c.name })), runsFilter.customerId, { emptyLabel: "Alle Kunden" })}</select>
      <label class="sr-only" for="f-assignee">Zuständig</label>
      <select id="f-assignee" class="mw-200">${selectOptions([{ value: "none", label: "Nicht zugewiesen" }, ...usersCache.map((u) => ({ value: u.username, label: u.name || u.username }))], runsFilter.assignee, { emptyLabel: "Alle Zuständigen" })}</select>
      <label class="sr-only" for="f-template">Vorlage</label>
      <select id="f-template" class="mw-200">${selectOptions(templatesCache.map((t) => ({ value: t.id, label: t.name })), runsFilter.templateId, { emptyLabel: "Alle Vorlagen" })}</select>
      <label class="sr-only" for="f-source">Quelle</label>
      <select id="f-source" class="mw-220">${selectOptions(Object.entries(SOURCE_LABELS).map(([value, label]) => ({ value, label })), runsFilter.source, { emptyLabel: "Alle Quellen" })}</select>
      <label class="sr-only" for="f-q">Suche</label>
      <input id="f-q" type="search" placeholder="Suche …" value="${escapeHtml(runsFilter.q)}" class="mw-200">
      <button type="button" class="chip" id="f-overdue" aria-pressed="${runsFilter.overdue}">! Überfällig</button>
      <label class="sr-only" for="f-sort">Sortierung</label>
      <select id="f-sort" class="mw-220">${selectOptions(RUNS_SORTS, runsFilter.sort || "status")}</select>
      <span class="spacer"></span>
      ${anyFilter ? `<button class="btn btn-ghost btn-sm" id="f-reset">Filter zurücksetzen</button>` : ""}
    </div>
    <div id="runs-bulk" class="bulk-bar no-print" hidden></div>
    <div id="runs-body"></div>
  `;
  const onFilter = () => {
    runsFilter.status = document.getElementById("f-status").value;
    runsFilter.customerId = document.getElementById("f-customer").value;
    runsFilter.assignee = document.getElementById("f-assignee").value;
    runsFilter.templateId = document.getElementById("f-template").value;
    runsFilter.source = document.getElementById("f-source").value;
    runsFilter.q = document.getElementById("f-q").value.trim();
    runsFilter.sort = document.getElementById("f-sort").value;
    runsSelected = new Set();
    renderRuns();
  };
  ["f-status", "f-customer", "f-assignee", "f-template", "f-source", "f-sort"].forEach((id) => document.getElementById(id).addEventListener("change", onFilter));
  let qTimer = null;
  document.getElementById("f-q").addEventListener("input", () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(onFilter, 300);
  });
  document.getElementById("f-overdue").addEventListener("click", () => {
    runsFilter.overdue = !runsFilter.overdue;
    runsSelected = new Set();
    renderRuns();
  });
  const resetFilter = () => {
    runsFilter = emptyRunsFilter();
    runsSelected = new Set();
    renderRuns();
  };
  document.getElementById("f-reset")?.addEventListener("click", resetFilter);
  // CSV-Export: selten gebraucht, im Mehr-Menü des Kopfes (der Link trägt die gewählten Filter; ohne Durchläufe gibt es nichts zu exportieren).
  setHeaderAction({ label: "Durchlauf anlegen", perm: "runbooks.ausfuehren", onClick: () => openNewRunDialog() }, runs.length ? [{ id: "runs-export", label: "CSV exportieren", href: `/api/runs/export.csv?${runsParams()}`, download: true }] : []);

  const body = document.getElementById("runs-body");
  if (runs.length === 0) {
    body.innerHTML = anyFilter
      ? `<div class="empty-state"><h2>Keine Treffer</h2><p>Kein Durchlauf passt zu den gewählten Filtern — oben lassen sie sich zurücksetzen.</p></div>`
      : `<div class="empty-state"><h2>Noch keine Durchläufe</h2><p>Ein Durchlauf ist eine Checkliste aus einer Vorlage für einen konkreten Fall — etwa das Onboarding einer bestimmten Person bei einem Kunden. Jeder erledigte Schritt wird mit Name und Zeitpunkt festgehalten.</p><button class="btn btn-secondary" id="empty-new-run" data-perm="runbooks.ausfuehren">Ersten Durchlauf anlegen</button></div>`;
    document.getElementById("empty-new-run")?.addEventListener("click", () => openNewRunDialog());
    return;
  }

  const drawTable = () => {
    body.innerHTML = `${runsTableHtml(runs, { selectable: mayBulk, selected: runsSelected })}
      <div class="list-foot no-print"><span class="muted" aria-live="polite">${runs.length} von ${total} ${total === 1 ? "Durchlauf" : "Durchläufen"}</span>
      ${runs.length < total ? `<button type="button" class="btn btn-ghost" id="runs-more">Mehr laden</button>` : ""}</div>`;
    applyProgressWidths(body);
    body.querySelectorAll(".run-select").forEach((cb) =>
      cb.addEventListener("change", () => {
        const id = Number(cb.dataset.id);
        if (cb.checked) runsSelected.add(id);
        else runsSelected.delete(id);
        const all = document.getElementById("runs-select-all");
        if (all) all.checked = runs.every((r) => runsSelected.has(r.id));
        drawBulkBar();
      })
    );
    document.getElementById("runs-select-all")?.addEventListener("change", (e) => {
      for (const r of runs) {
        if (e.target.checked) runsSelected.add(r.id);
        else runsSelected.delete(r.id);
      }
      body.querySelectorAll(".run-select").forEach((cb) => (cb.checked = e.target.checked));
      drawBulkBar();
    });
    document.getElementById("runs-more")?.addEventListener("click", async (e) => {
      e.target.disabled = true;
      try {
        const next = await api(`/api/runs?${runsParams({ offset: runs.length })}`);
        if (isStale(gen)) return;
        runs = runs.concat(next.runs.filter((r) => !runs.some((x) => x.id === r.id)));
        total = next.total ?? total;
        drawTable();
        drawBulkBar();
      } catch (err) {
        e.target.disabled = false;
        stackDialog.error(err.message);
      }
    });
  };

  // Massenaktionen (R6): zuweisen, Frist setzen, abbrechen (mit Grund). Das Ergebnis meldet je
  // Durchlauf, was nicht ging (z. B. abgeschlossen ohne Recht zum Ändern).
  const drawBulkBar = () => {
    const bar = document.getElementById("runs-bulk");
    const n = runsSelected.size;
    bar.hidden = n === 0;
    if (!n) {
      bar.innerHTML = "";
      return;
    }
    bar.innerHTML = `<span class="bulk-count"><strong>${n}</strong> ausgewählt</span>
      <label class="sr-only" for="bulk-assignee">Zuständig setzen</label>
      <select id="bulk-assignee" class="mw-220">${selectOptions(usersCache.map((u) => ({ value: u.username, label: u.name || u.username })), "", { emptyLabel: "Zuständig setzen …" })}<option value="__none">— Zuweisung entfernen —</option></select>
      <label class="sr-only" for="bulk-due">Frist setzen</label>
      <input id="bulk-due" type="date" title="Frist setzen">
      <button type="button" class="btn btn-ghost btn-sm" id="bulk-due-apply">Frist setzen</button>
      <button type="button" class="btn btn-danger btn-sm" id="bulk-cancel">Abbrechen …</button>
      <button type="button" class="btn btn-ghost btn-sm" id="bulk-clear">Auswahl aufheben</button>`;
    const runBulk = async (body) => {
      try {
        const r = await api("/api/runs/bulk", { method: "POST", body: { ids: [...runsSelected], ...body } });
        const failed = r.results.filter((x) => !x.ok);
        runsSelected = new Set();
        if (failed.length) {
          const titles = new Map(runs.map((x) => [x.id, x.title]));
          await stackDialog.warn(`${r.changed} geändert, ${failed.length} nicht geändert:\n${failed.map((f) => `„${titles.get(f.id) || `#${f.id}`}“: ${f.error}`).join("\n")}`);
        } else {
          stackDialog.notice(`${r.changed} ${r.changed === 1 ? "Durchlauf" : "Durchläufe"} geändert.`);
        }
        renderRuns();
      } catch (err) {
        stackDialog.error(err.message);
      }
    };
    bar.querySelector("#bulk-assignee").addEventListener("change", async (e) => {
      const v = e.target.value;
      if (!v) return;
      const assignee = v === "__none" ? "" : v;
      const label = assignee ? e.target.selectedOptions[0].textContent : "niemandem";
      if (!(await stackDialog.confirm(`${n} ${n === 1 ? "Durchlauf" : "Durchläufe"} ${label} zuweisen?`, { title: "Zuständig setzen", confirmLabel: "Zuweisen" }))) {
        e.target.value = "";
        return;
      }
      runBulk({ action: "assign", assignee });
    });
    bar.querySelector("#bulk-due-apply").addEventListener("click", async () => {
      const day = bar.querySelector("#bulk-due").value;
      const text = day ? `Frist für ${n} ${n === 1 ? "Durchlauf" : "Durchläufe"} auf ${fmtDay(dayToDueAt(day))} setzen?` : `Frist bei ${n} ${n === 1 ? "Durchlauf" : "Durchläufen"} entfernen?`;
      if (!(await stackDialog.confirm(text, { title: "Frist setzen", confirmLabel: day ? "Frist setzen" : "Frist entfernen" }))) return;
      runBulk({ action: "due", dueAt: dayToDueAt(day) });
    });
    bar.querySelector("#bulk-cancel").addEventListener("click", async () => {
      const reason = await stackDialog.prompt(`${n} ${n === 1 ? "Durchlauf" : "Durchläufe"} abbrechen? Erledigte bleiben unverändert. Bitte kurz begründen (mindestens 5 Zeichen) — die Begründung steht im Verlauf und im verknüpften Ticket.`, { title: "Durchläufe abbrechen", confirmLabel: "Abbrechen bestätigen", value: "" });
      if (reason == null) return;
      if (String(reason).trim().length < 5) {
        await stackDialog.warn("Die Begründung braucht mindestens 5 Zeichen — nichts wurde abgebrochen.");
        return;
      }
      runBulk({ action: "cancel", reason: String(reason).trim() });
    });
    bar.querySelector("#bulk-clear").addEventListener("click", () => {
      runsSelected = new Set();
      drawTable();
      drawBulkBar();
    });
  };
  drawTable();
  drawBulkBar();
}

async function openNewRunDialog(preset = {}) {
  await Promise.all([loadCustomers(), loadUsers(), loadTemplates(false)]);
  if (templatesCache.length === 0) {
    const go = await stackDialog.confirm("Es gibt noch keine aktive Vorlage. Zuerst eine Vorlage anlegen?", { confirmLabel: "Vorlage anlegen", danger: false });
    if (go) navigate("#/templates/new");
    return;
  }
  const overlay = stackDialog.open(`
    <h2>Durchlauf anlegen</h2>
    <form id="run-form" novalidate>
      ${field(`<label for="rf-template">Vorlage *</label>`, `<select id="rf-template" required>${selectOptions(templatesCache.map((t) => ({ value: t.id, label: `${t.name} (${t.stepCount} Schritte, v${t.version})` })), preset.templateId)}</select>`)}
      ${field(`<label for="rf-customer">Kunde</label>`, `<select id="rf-customer">${selectOptions(activeCustomers().map((c) => ({ value: c.id, label: c.name })), preset.customerId, { emptyLabel: "— kein Kunde —" })}</select>`)}
      ${field(`<label for="rf-device">Gerät (optional)</label>`, `<select id="rf-device" disabled><option value="">— kein Gerät —</option></select><span class="hint" id="rf-device-hint"></span>`)}
      ${field(`<label for="rf-subject">Betreff</label>`, `<input id="rf-subject" maxlength="200" value="${escapeHtml(preset.subject || "")}" placeholder="z. B. Name des Mitarbeiters, Monat der Wartung"><span class="hint">Wird an den Vorlagennamen angehängt und bildet den Titel.</span>`)}
      <div class="field-row">
        ${field(`<label for="rf-assignee">Zuständig</label>`, `<select id="rf-assignee">${assigneeOptions(preset.assignee ?? me.username)}</select>`)}
        ${field(`<label for="rf-due">Fällig am</label>`, `<input id="rf-due" type="date">`)}
      </div>
      <p id="rf-error" class="form-error field-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rf-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>
  `);
  overlay.querySelector("#rf-cancel").addEventListener("click", () => overlay.close());
  // Geräteauswahl (Ausbau-Runde 2026-09-24 "Rückverweise"): die Liste kommt live aus doku und
  // braucht die zentrale Kundenkennung des gewählten Kunden — ohne Kunde oder ohne zentrale
  // Kennung bleibt das Feld deaktiviert, statt eine leere Liste vorzugaukeln.
  const deviceSelect = overlay.querySelector("#rf-device");
  const deviceHint = overlay.querySelector("#rf-device-hint");
  async function loadDeviceOptions(customerId, preselect) {
    deviceSelect.innerHTML = `<option value="">— kein Gerät —</option>`;
    deviceSelect.disabled = true;
    deviceHint.textContent = "";
    if (!customerId) return;
    let data;
    try {
      data = await api(`/api/customers/${customerId}/devices`);
    } catch {
      deviceHint.textContent = "Geräteliste gerade nicht verfügbar.";
      return;
    }
    if (!data || data.available === false) {
      deviceHint.textContent = "Geräteliste gerade nicht verfügbar.";
      return;
    }
    const devices = data.devices || [];
    if (devices.length === 0) {
      deviceHint.textContent = "Keine Geräte in der Dokumentation hinterlegt.";
      return;
    }
    deviceSelect.innerHTML += devices.map((d) => `<option value="${escapeHtml(d.key)}" data-name="${escapeHtml(d.name)}">${escapeHtml(d.name)}${d.location ? ` (${escapeHtml(d.location)})` : ""}</option>`).join("");
    deviceSelect.disabled = false;
    // Vorauswahl aus einer Übergabe: nur, wenn das Gerät in der Liste dieses Kunden steht.
    if (preselect && Array.from(deviceSelect.options).some((o) => o.value === preselect)) deviceSelect.value = preselect;
  }
  overlay.querySelector("#rf-customer").addEventListener("change", (ev) => loadDeviceOptions(ev.target.value || null));
  if (preset.customerId) loadDeviceOptions(preset.customerId, preset.deviceKey);
  if (preset.handoffFrom && window.stackHandoff) window.stackHandoff.showNotice(preset.handoffFrom, overlay.querySelector("#run-form"));
  overlay.querySelector("#run-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    // Formular ist novalidate: leere Pflichtfelder hier melden, am Feld (dialog.js, invalid-Ereignis).
    if (!ev.target.reportValidity()) return;
    stackDialog.clearFieldError(overlay);
    const deviceOpt = deviceSelect.selectedOptions[0];
    try {
      const run = await api("/api/runs", {
        method: "POST",
        body: {
          templateId: Number(overlay.querySelector("#rf-template").value),
          customerId: overlay.querySelector("#rf-customer").value || null,
          subject: overlay.querySelector("#rf-subject").value,
          assignee: overlay.querySelector("#rf-assignee").value,
          dueAt: dayToDueAt(overlay.querySelector("#rf-due").value),
          deviceKey: deviceSelect.value || null,
          deviceName: deviceSelect.value ? deviceOpt?.dataset.name || deviceOpt?.textContent || "" : "",
        },
      });
      overlay.close();
      navigate(`#/runs/${run.id}`);
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// --- Arbeitsmodus: ein Schritt pro Bildschirm, für Mobil und "eine Aufgabe jetzt" -------------
// Eigener Tastatur-Handler wird bei jedem Routenwechsel entfernt (render() ruft detachWorkModeKeys()
// vor dem Rendern der neuen Ansicht auf), sonst blieben nach dem Verlassen des Arbeitsmodus globale
// Enter/Pfeil-Handler aktiv.
let wmKeydownHandler = null;
function detachWorkModeKeys() {
  if (wmKeydownHandler) {
    document.removeEventListener("keydown", wmKeydownHandler);
    wmKeydownHandler = null;
  }
}

async function renderRunWorkMode(id, stepNumber) {
  const gen = renderGen;
  let report = null;
  let notFoundReason = "";
  try {
    [report] = await Promise.all([api(`/api/runs/${id}/report`), loadUsers()]);
  } catch (err) {
    if (!isNotFound(err)) throw err;
    notFoundReason = err.message;
  }
  if (isStale(gen)) return;
  if (!report) {
    view.innerHTML = notFoundReason === "Kunde im Papierkorb"
      ? `<div class="empty-state"><h2>Kunde im Papierkorb</h2><p>Der Kunde dieses Durchlaufs wurde gelöscht und liegt im Papierkorb des Kundenstamms.</p><a class="btn btn-secondary" href="#/runs">Zu den Durchläufen</a></div>`
      : notFoundHtml("Durchlauf", "#/runs", "Zu den Durchläufen");
    return;
  }
  const run = report.run;
  const steps = run.steps;
  const total = steps.length;
  if (total === 0) {
    await renderRunDetail(id);
    return;
  }
  const idx = Math.max(0, Math.min((stepNumber || 1) - 1, total - 1));
  const step = steps[idx];
  const runLocked = run.status === "abgebrochen" || !mayWorkOn(run);
  setViewTitle(`Schritt ${idx + 1} von ${total} · ${run.title}`);
  // Gruppe je Schritt und „entfällt“ (R8) sperren nur diesen Schritt.
  const locked = stepLocked(step, runLocked) || step.hidden;

  view.innerHTML = `
    <div class="no-print work-mode">
      <p><a href="#/runs/${id}?liste=1">← Alle Schritte</a></p>
      <div class="work-head">
        <div class="work-customer">${escapeHtml(run.customerName || "Ohne Kunde")}${run.subject ? " · " + escapeHtml(run.subject) : ""}</div>
        <h2>${escapeHtml(run.title)}</h2>
        <div class="run-progress">${progressHtml(run.progress, { large: true })}</div>
        <div class="work-step-count">Schritt ${idx + 1} von ${total}</div>
      </div>
      <section class="card work-step-card">
        <div class="step-title-row">
          <span class="step-num">${step.position}.</span>
          <h3 class="step-title">${escapeHtml(step.title)}</h3>
          ${step.hidden ? `<span class="badge">– entfällt</span>` : step.required ? "" : `<span class="badge">optional</span>`}
          ${step.skipped ? `<span class="badge st-warn">→ übersprungen</span>` : ""}
          ${step.done ? `<span class="st-text st-ok is-quiet">✓ erledigt</span>` : ""}
        </div>
        <div class="step-meta">
          ${step.role ? `<span>Rolle: ${escapeHtml(step.role)}</span>` : ""}
          ${step.estimateMinutes ? `<span>ca. ${stackText.duration(step.estimateMinutes)}</span>` : ""}
          ${stepExtraMetaHtml(step)}
        </div>
        ${step.hidden ? `<p class="muted step-hidden-note">Dieser Schritt entfällt, weil seine Bedingung nicht erfüllt ist — einfach weiter zum nächsten.</p>` : ""}
        ${step.description ? `<p class="step-desc-full">${escapeHtml(step.description)}</p>` : ""}
        ${stepFieldsHtml(run, step, runLocked)}
        ${stepProofHtml(step)}
        <div class="field mt-3">
          <label for="wm-note">Notiz / Nachweis</label>
          <textarea id="wm-note" rows="3" maxlength="2000" ${locked ? "disabled" : ""}>${escapeHtml(step.note || "")}</textarea>
          <span class="hint step-note-status" id="wm-note-status">Wird beim Verlassen des Feldes gespeichert.</span>
        </div>
        <div class="field">
          <label for="wm-proof-url">Link zum Nachweis (optional)</label>
          <input id="wm-proof-url" type="url" maxlength="500" value="${escapeHtml(step.proofUrl || "")}" placeholder="https://…" ${locked ? "disabled" : ""}>
        </div>
        <p id="wm-error" class="form-error field-error" hidden></p>
        <div class="actions work-actions">
          <button type="button" class="btn btn-ghost" id="wm-prev" ${idx === 0 ? "disabled" : ""}>← Zurück</button>
          ${locked ? "" : `<button type="button" class="btn ${step.done ? "btn-ghost" : "btn-primary"}" id="wm-done">${step.done ? "Wieder öffnen" : "✓ Erledigt"}</button>`}
          ${!locked && !step.done && !step.skipped ? `<button type="button" class="btn btn-ghost" id="wm-skip">Überspringen …</button>` : ""}
          <button type="button" class="btn ${(step.done || step.hidden) && idx < total - 1 ? "btn-primary" : "btn-ghost"}" id="wm-next" ${idx === total - 1 ? "disabled" : ""}>Weiter →</button>
        </div>
      </section>
      <section class="card work-extra mt-4">
        <dl class="facts">
          <div class="fact"><dt>Zugangsdaten/Dokumente</dt><dd>${run.customerCentralId ? `<a href="${escapeHtml(window.stack.url("doku"))}/?customer=${escapeHtml(run.customerCentralId)}" target="_blank" rel="noopener">Kundenakte in ${window.stack.appName("doku")} öffnen</a>` : "—"}</dd></div>
          <div class="fact"><dt>Verknüpftes Ticket</dt><dd><input id="wm-ticket" aria-label="Verknüpftes Ticket" maxlength="120" placeholder="z. B. T-1234 oder Link" value="${escapeHtml(run.ticketRef || "")}" ${runLocked ? "disabled" : ""}>${/^https?:\/\//.test(run.ticketRef || "") ? ` <a href="${escapeHtml(run.ticketRef)}" target="_blank" rel="noopener">öffnen</a>` : ""}</dd></div>
        </dl>
      </section>
    </div>
  `;
  applyProgressWidths(view);
  wireWorkMode(run, step, idx, total, locked);
  wireStepFields(run, view, () => renderRunWorkMode(run.id, idx + 1), (msg) => stackDialog.fieldError(view, msg));
}

function wireWorkMode(run, step, idx, total, locked) {
  const showErr = (msg) => stackDialog.fieldError(view, msg);
  const goto = (n) => navigate(`#/runs/${run.id}/step/${n}`);

  document.getElementById("wm-prev")?.addEventListener("click", () => goto(idx));
  document.getElementById("wm-next")?.addEventListener("click", () => goto(idx + 2));

  const patchThisStep = async (body) => {
    showErr("");
    try {
      await api(`/api/runs/${run.id}/steps/${step.id}`, { method: "PATCH", body });
      return true;
    } catch (err) {
      showErr(err.message);
      return false;
    }
  };

  document.getElementById("wm-done")?.addEventListener("click", async () => {
    const wasDone = step.done;
    const body = { done: !wasDone };
    if (wasDone) {
      const reason = await askReopenReason(step);
      if (reason == null) return;
      body.reason = reason;
    }
    if (!(await patchThisStep(body))) return;
    // Erledigt → weiter zum nächsten offenen Schritt (letzter Schritt bleibt hier stehen und zeigt
    // den neuen Zustand); Wieder-öffnen bleibt auf demselben Schritt.
    if (!wasDone && idx < total - 1) navigate(`#/runs/${run.id}/step/${idx + 2}`);
    else await renderRunWorkMode(run.id, idx + 1);
  });
  document.getElementById("wm-skip")?.addEventListener("click", () => {
    openSkipDialog(run, step.id, step.required, async () => {
      if (idx < total - 1) navigate(`#/runs/${run.id}/step/${idx + 2}`);
      else await renderRunWorkMode(run.id, idx + 1);
    });
  });

  const noteEl = document.getElementById("wm-note");
  const noteStatus = document.getElementById("wm-note-status");
  const noteOriginal = noteEl.value;
  noteEl.addEventListener("blur", async () => {
    if (noteEl.value.trim() === noteOriginal.trim()) return;
    if (await patchThisStep({ note: noteEl.value })) {
      noteStatus.textContent = `Auto-gespeichert ${new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`;
      setTimeout(() => (noteStatus.textContent = "Wird beim Verlassen des Feldes gespeichert."), 3000);
    }
  });
  const proofEl = document.getElementById("wm-proof-url");
  const proofOriginal = proofEl.value;
  proofEl.addEventListener("blur", async () => {
    if (proofEl.value.trim() === proofOriginal.trim()) return;
    await patchThisStep({ proofUrl: proofEl.value.trim() });
  });

  const ticketEl = document.getElementById("wm-ticket");
  const ticketOriginal = ticketEl.value;
  ticketEl.addEventListener("blur", async () => {
    if (ticketEl.value.trim() === ticketOriginal.trim()) return;
    showErr("");
    try {
      await api(`/api/runs/${run.id}`, { method: "PATCH", body: { ticketRef: ticketEl.value } });
    } catch (err) {
      showErr(err.message);
    }
  });

  // Enter = Erledigt, Pfeile vor/zurück — nur wenn kein Formularfeld fokussiert ist (UX-Konzept 8).
  detachWorkModeKeys();
  wmKeydownHandler = (e) => {
    const tag = document.activeElement?.tagName || "";
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
    if (e.key === "Enter" && !locked) {
      e.preventDefault();
      document.getElementById("wm-done")?.click();
    } else if (e.key === "ArrowLeft" && idx > 0) {
      e.preventDefault();
      goto(idx);
    } else if (e.key === "ArrowRight" && idx < total - 1) {
      e.preventDefault();
      goto(idx + 2);
    }
  };
  document.addEventListener("keydown", wmKeydownHandler);
}

// --- Durchlauf-Detail --------------------------------------------------------------------------
// Der Report enthält den Durchlauf samt Schritten bereits — ein Aufruf reicht für Ansicht und Druck.
async function renderRunDetail(id, { focusId } = {}) {
  const gen = renderGen;
  let report = null;
  let notFoundReason = "";
  try {
    [report] = await Promise.all([api(`/api/runs/${id}/report`), loadUsers()]);
  } catch (err) {
    if (!isNotFound(err)) throw err;
    notFoundReason = err.message;
  }
  if (isStale(gen)) return;
  if (!report) {
    // Kunde im Papierkorb: eigener Hinweis statt "nicht gefunden" — mit Link zum Kundenstamm, wo
    // das Wiederherstellen passiert (wie im Kunden-Reiter).
    view.innerHTML = notFoundReason === "Kunde im Papierkorb"
      ? `<div class="empty-state"><h2>Kunde im Papierkorb</h2><p>Der Kunde dieses Durchlaufs wurde gelöscht und liegt im Papierkorb des Kundenstamms. Wiederherstellen geschieht dort — danach ist der Durchlauf wieder sichtbar.</p><a class="btn btn-secondary" href="#/runs">Zu den Durchläufen</a> <a class="btn btn-ghost" href="${escapeHtml(window.stack.url("customers"))}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a></div>`
      : notFoundHtml("Durchlauf", "#/runs", "Zu den Durchläufen");
    return;
  }
  const run = report.run;
  const locked = run.status === "abgebrochen" || !mayWorkOn(run);
  const totalMinutes = run.steps.reduce((s, x) => s + (Number(x.estimateMinutes) || 0), 0);
  setViewTitle(`Durchlauf · ${run.title}`);

  view.innerHTML = `
    <div class="no-print">
      <p><a href="#/runs">← Alle Durchläufe</a></p>
      <section class="card">
        <div class="run-head">
          <div>
            <h2>${escapeHtml(run.title)}</h2>
            <div class="badges mt-2">${statusBadge(run)} ${report.changesAfterCompletion ? `<span class="badge st-warn">! nach Abschluss geändert (${report.changesAfterCompletion})</span>` : ""} <span class="muted">Vorlage „${escapeHtml(run.templateName || "gelöscht")}“ v${run.templateVersion}</span></div>
          </div>
          <div class="actions-right">
            <button class="btn btn-ghost" id="rd-print" title="Nachweis drucken">${ICON_PRINT} Drucken</button>
            ${runStatusButtonHtml(run.status)}
            ${moreMenuHtml(runMoreItems(run, me), { cls: "btn btn-ghost" })}
          </div>
        </div>
        <div class="run-progress">${progressHtml(run.progress, { large: true })}</div>
        <dl class="facts mt-4">
          <div class="fact"><dt>Kunde</dt><dd>${escapeHtml(run.customerName || "—")}</dd></div>
          <div class="fact"><dt>Betreff</dt><dd>${escapeHtml(run.subject || "—")}</dd></div>
          <div class="fact"><dt>Zuständig</dt><dd><select id="rd-assignee" aria-label="Zuständig" ${locked ? "disabled" : ""} class="mw-260">${assigneeOptions(run.assignee, run.assigneeGroup)}</select>${run.assigneeGroup ? `<span class="hint">Gruppe ${escapeHtml(run.assigneeGroup)}${run.assignee ? " — von einer Person übernommen" : " — jede Person der Gruppe kann übernehmen"}</span>` : ""}</dd></div>
          <div class="fact"><dt>Fällig am</dt><dd><input id="rd-due" type="date" aria-label="Fällig am" value="${dueAtToDay(run.dueAt)}" ${locked ? "disabled" : ""} class="mw-200"> ${run.overdue ? `<span class="st-text st-warn">! überfällig</span>` : ""}</dd></div>
          <div class="fact"><dt>Ticket</dt><dd><input id="rd-ticket" aria-label="Verknüpftes Ticket" maxlength="120" placeholder="z. B. T-1234 oder Link" value="${escapeHtml(run.ticketRef || "")}" ${locked ? "disabled" : ""} class="mw-260">${/^https?:\/\//.test(run.ticketRef || "") ? ` <a href="${escapeHtml(run.ticketRef)}" target="_blank" rel="noopener">öffnen</a>` : ""}</dd></div>
          ${run.ticketId ? ticketFeedbackFactHtml(run, report, locked) : ""}
          ${run.deviceKey ? `<div class="fact"><dt>Gerät</dt><dd><a href="${escapeHtml(window.stack.url("doku"))}/?customer=${escapeHtml(run.customerCentralId || "")}&device=${escapeHtml(run.deviceKey)}#/geraet" target="_blank" rel="noopener">${escapeHtml(run.deviceName || run.deviceKey)}</a></dd></div>` : ""}
          <div class="fact"><dt>Zugangsdaten/Dokumente</dt><dd>${run.customerCentralId ? `<a href="${escapeHtml(window.stack.url("doku"))}/?customer=${escapeHtml(run.customerCentralId)}" target="_blank" rel="noopener">Kundenakte in ${window.stack.appName("doku")} öffnen</a>` : "—"}</dd></div>
          <div class="fact"><dt>Angelegt</dt><dd>${fmtDate(run.createdAt)} von ${escapeHtml(run.createdBy || "—")}</dd></div>
          ${AUTO_SOURCE_NOTE[run.source] ? `<div class="fact"><dt>Quelle</dt><dd>${AUTO_SOURCE_NOTE[run.source]}</dd></div>` : ""}
          ${run.startedAt ? `<div class="fact"><dt>Begonnen</dt><dd>${fmtDate(run.startedAt)}</dd></div>` : ""}
          ${run.completedAt ? `<div class="fact"><dt>Abgeschlossen</dt><dd>${fmtDate(run.completedAt)}</dd></div>` : ""}
          ${totalMinutes ? `<div class="fact"><dt>Geschätzt</dt><dd>${stackText.duration(totalMinutes)}</dd></div>` : ""}
        </dl>
        ${run.status === "erledigt" && run.customerId != null ? `<div class="portal-toggle mt-4">
          <label class="switch-line"><input type="checkbox" role="switch" id="rd-portal"${run.portalVisible ? " checked" : ""}${can("runbooks.portal") ? "" : " disabled"}> Wartungsnachweis im Kundenportal zeigen</label>
          <span class="hint">Kontakte des Kunden mit Zugang „alle Tickets“ sehen den festgeschriebenen Abschlussstand: Titel, Gerät, Datum und je Schritt Titel/Status/Datum — nie Notizen, Nachweis-Links oder Namen. Wird der Durchlauf wieder geöffnet, verschwindet er aus dem Portal, bis er neu freigegeben wird.</span>
          ${run.portalVisible && run.portalReleasedAt ? `<span class="hint">Freigegeben am ${fmtDate(run.portalReleasedAt)}${run.portalReleasedBy ? ` von ${escapeHtml(run.portalReleasedBy === "übernommen" ? "Übernahme (vor Einführung der Freigabe)" : run.portalReleasedBy)}` : ""}${run.portalSha256 ? ` · Prüfsumme ${escapeHtml(run.portalSha256.slice(0, 12))}…` : ""}</span>` : ""}
        </div>` : ""}
        <div class="field mt-4">
          <label for="rd-notes">Notizen zum Durchlauf</label>
          <textarea id="rd-notes" rows="2" maxlength="4000" ${locked ? "disabled" : ""}>${escapeHtml(run.notes)}</textarea>
          <span class="hint" id="rd-notes-status">${locked ? "Abgebrochener Durchlauf — zum Bearbeiten wieder aufnehmen." : "Wird beim Verlassen des Feldes gespeichert."}</span>
        </div>
        <p id="rd-error" class="form-error field-error" hidden></p>
      </section>

      <section class="card mt-5">
        <div class="card-head"><h2>Schritte</h2><span class="muted">${escapeHtml(run.progress.label)} abgeschlossen</span></div>
        <ol class="step-list" id="step-list">
          ${run.steps.map((s) => stepItemHtml(run, s, locked)).join("")}
        </ol>
      </section>

      <section class="card mt-5">
        <details class="fold is-plain run-history">
          <summary><h2 style="display:inline;">Verlauf</h2> <span class="muted">${report.events.length} ${report.events.length === 1 ? "Eintrag" : "Einträge"}</span></summary>
          <div class="fold-body">${runHistoryHtml(report)}</div>
        </details>
      </section>
    </div>
    ${reportHtml(report)}
  `;
  applyProgressWidths(view);
  wireRunDetail(run);
  wireRunPortal(run);
  wireStepFields(run, view, (focusId) => renderRunDetail(run.id, { focusId }), (msg) => stackDialog.fieldError(view, msg));
  if (focusId) document.getElementById(focusId)?.focus();
}

// Wartungsnachweis im Kundenportal (Tiefe-Runde portal-inhalte): Schalter je Durchlauf, Vorgabe aus.
function wireRunPortal(run) {
  const box = document.getElementById("rd-portal");
  if (!box) return;
  box.addEventListener("change", async () => {
    const want = box.checked;
    box.checked = !want;
    if (want) {
      const ok = await stackDialog.confirm("Den Wartungsnachweis dieses Durchlaufs im Kundenportal zeigen? Sichtbar ist der festgeschriebene Abschlussstand für Kontakte des Kunden mit Zugang „alle Tickets“ — ohne Notizen, Nachweis-Links und Namen.", { title: "Im Kundenportal freigeben", confirmLabel: "Freigeben" });
      if (!ok) return;
    }
    box.disabled = true;
    try {
      const r = await api(`/api/runs/${run.id}/portal`, { method: "PATCH", body: { visible: want } });
      box.checked = r.portalVisible;
      stackDialog.notice(r.portalVisible ? "Im Kundenportal sichtbar." : "Im Kundenportal ausgeblendet.");
    } catch (err) {
      stackDialog.error(err.message);
    } finally {
      box.disabled = false;
    }
  });
}

// Rückkanal ins Ticket (R3): was der Durchlauf dem Ticket gemeldet hat und ob er beim Abschluss den
// Ticket-Status setzt. Status nie nur per Farbe: Zeichen + Wort.
const FEEDBACK_MARK = { zugestellt: "✓", ausstehend: "…", fehlgeschlagen: "!" };
function ticketFeedbackFactHtml(run, report, locked) {
  const list = report.ticketFeedback || [];
  const items = list.length
    ? `<ul class="feedback-list">${list
        .map((f) => `<li><span class="${f.state === "fehlgeschlagen" ? "st-text st-warn" : f.state === "zugestellt" ? "st-text st-ok" : ""}">${FEEDBACK_MARK[f.state] || ""} ${escapeHtml(f.label)} — ${escapeHtml(f.state)}</span> <span class="muted">${fmtDate(f.deliveredAt || f.failedAt || f.createdAt)}${f.error && f.state !== "zugestellt" ? ` · ${escapeHtml(f.error)}` : ""}</span></li>`)
        .join("")}</ul>`
    : `<span class="hint">${report.ticketFeedbackEnabled ? "Noch keine Rückmeldung — Beginn, Abschluss und Abbruch erscheinen als interner Kommentar im Ticket." : "Rückkanal ins Ticket ist nicht eingerichtet (Dienst-Schlüssel SERVICE_KEY_RUNBOOKS fehlt)."}</span>`;
  return `<div class="fact"><dt>Bei Abschluss</dt><dd><label class="sr-only" for="rd-close-status">Ticket-Status bei Abschluss</label><select id="rd-close-status" ${locked ? "disabled" : ""} class="mw-260">${selectOptions(
    [{ value: "", label: "Ticket-Status nicht ändern" }, { value: "geloest", label: "Ticket auf „gelöst“ setzen" }, { value: "geschlossen", label: "Ticket auf „geschlossen“ setzen" }],
    run.ticketStatusOnComplete || ""
  )}</select></dd></div>
  <div class="fact"><dt>Rückmeldungen ans Ticket</dt><dd>${items}</dd></div>`;
}

// Verlauf (R2): unveränderliches Ereignisprotokoll des Durchlaufs, älteste zuerst.
function runHistoryHtml(report) {
  if (!report.events.length) return `<p class="muted">Noch keine Einträge.</p>`;
  return `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Verlauf des Durchlaufs</caption>
    <thead><tr><th scope="col">Zeitpunkt</th><th scope="col">Wer</th><th scope="col">Was</th><th scope="col">Begründung</th></tr></thead>
    <tbody>${report.events
      .map(
        (e) => `<tr${report.run.firstCompletedAt && e.at > report.run.firstCompletedAt ? ' class="after-completion"' : ""}>
      <td>${fmtDate(e.at)}</td>
      <td>${escapeHtml(e.actor || "—")}</td>
      <td>${escapeHtml(e.label)}${e.stepTitle ? ` — ${escapeHtml(e.stepTitle)}` : ""}${e.action === "run_completed" && e.after && e.after.sha256 ? `<span class="row-sub">Prüfsumme ${escapeHtml(e.after.sha256.slice(0, 16))}…</span>` : ""}${auditDiffHtml(e)}</td>
      <td>${escapeHtml(e.reason || "")}</td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}

// Zurücksetzen eines abgehakten/übersprungenen Schritts nur mit Begründung (R2).
async function askReopenReason(step) {
  const reason = await stackDialog.prompt(
    `Schritt „${step ? step.title : ""}“ zurücksetzen? Der bisherige Nachweis (wer, wann) bleibt im Verlauf erhalten. Bitte kurz begründen (mindestens 5 Zeichen).`,
    { title: "Schritt zurücksetzen", confirmLabel: "Zurücksetzen", value: "" }
  );
  if (reason == null) return null;
  const trimmed = String(reason).trim();
  if (trimmed.length < 5) {
    await stackDialog.warn("Die Begründung braucht mindestens 5 Zeichen — der Schritt bleibt abgehakt.");
    return null;
  }
  return trimmed;
}

// Abgebrochen lässt sich wieder aufnehmen, Erledigtes weder abbrechen noch wieder aufnehmen.
function runStatusButtonHtml(status) {
  return status === "abgebrochen" ? `<button class="btn btn-primary" id="rd-resume" data-perm="runbooks.ausfuehren">Wieder aufnehmen</button>` : "";
}
// Selten und endgültig (Knopf-Inventar Welle 3): Abbrechen und Löschen liegen im Mehr-Menü, die Handler hängen weiter an den ids.
function runMoreItems(run, me) {
  const items = [];
  if (run.status !== "abgebrochen" && run.status !== "erledigt") items.push({ id: "rd-cancel", label: "Durchlauf abbrechen …", perm: "runbooks.ausfuehren", danger: true });
  if (me.isAdmin) items.push({ id: "rd-delete", label: "Durchlauf löschen", danger: true });
  return items;
}

function stepStateClass(s) {
  if (s.done) return "is-done";
  if (s.skipped) return "is-skipped";
  return "";
}

function proofLinkHtml(s) {
  if (!s.proofUrl) return "";
  // Nur echte Web-Links werden klickbar; alles andere (Ablagepfad, Ticketnummer) bleibt Text.
  return /^https?:\/\//i.test(s.proofUrl)
    ? ` — Nachweis: <a href="${escapeHtml(s.proofUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.proofUrl)}</a>`
    : ` — Nachweis: ${escapeHtml(s.proofUrl)}`;
}

function stepProofHtml(s) {
  if (s.done) return `<div class="step-proof">✓ Erledigt von <strong>${escapeHtml(s.doneBy || "—")}</strong> am ${fmtDate(s.doneAt)}${proofLinkHtml(s)}</div>`;
  if (s.skipped) return `<div class="step-proof">→ Übersprungen von <strong>${escapeHtml(s.doneBy || "—")}</strong> am ${fmtDate(s.doneAt)}${s.skipReason ? ` — Grund: ${escapeHtml(s.skipReason)}` : ""}</div>`;
  return "";
}

// Selten gebraucht (Design-Welle 3, Knopf-Inventar): kein Knopf je Schritt, sondern „⋯“ mit dem Zeilenmenü; der Knopf im
// verborgenen Block behält Klasse und data-*, sein Handler hängt weiter an der Ansicht (row-menu.js löst ihn per Klick aus).
function stepToolButtonHtml(s, locked) {
  if (locked) return "";
  const act = s.done || s.skipped
    ? `<button type="button" class="step-reopen" data-step="${s.id}">Wieder öffnen</button>`
    : `<button type="button" class="step-skip" data-step="${s.id}" data-required="${s.required ? 1 : 0}">Überspringen …</button>`;
  return `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Weitere Aktionen für Schritt ${s.position}`) : ""}<div data-row-actions hidden>${act}</div>`;
}

// Gruppe je Schritt (R8): nur Mitglieder und Administratoren dürfen ihn bearbeiten (Server prüft).
function mayStep(s) {
  return !s.roleGroup || me.isAdmin || (Array.isArray(me.groups) && me.groups.includes(s.roleGroup));
}
function stepLocked(s, locked) {
  return locked || !mayStep(s);
}

// --- Formularfelder je Schritt (R4) --------------------------------------------------------------
const FILE_ACCEPT = ".jpg,.jpeg,.png,.gif,.webp,.pdf,.txt,.log,.csv,.docx,.xlsx,.odt,.ods";
function fmtBytes(n) {
  if (!n) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}
function fieldControlHtml(run, s, f, disabled) {
  const id = `sf-${s.id}-${f.key}`;
  const dis = disabled ? "disabled" : "";
  const data = `data-step="${s.id}" data-key="${escapeHtml(f.key)}" data-type="${f.type}"`;
  const v = f.value;
  let control;
  if (f.type === "file") {
    const files = s.files.filter((x) => x.fieldKey === f.key);
    control = `<ul class="file-list">${files
      .map(
        (x) => `<li><a href="/api/runs/${run.id}/files/${x.id}" target="_blank" rel="noopener">${escapeHtml(x.filename)}</a> <span class="muted">${fmtBytes(x.size)}</span>${disabled || s.done ? "" : ` <button type="button" class="btn-icon step-file-remove" data-file="${x.id}" title="Datei entfernen" aria-label="Datei ${escapeHtml(x.filename)} entfernen">${ICON_TRASH}</button>`}</li>`
      )
      .join("")}</ul>${disabled ? "" : `<input id="${id}" type="file" class="step-file-input" ${data} accept="${FILE_ACCEPT}"><span class="hint">Bilder, PDF, Text/CSV, Office (docx/xlsx/odt/ods) bis 10 MB.</span>`}`;
    if (disabled && !files.length) control = `<span class="muted">Keine Datei</span>`;
  } else if (f.type === "bool") {
    const cur = v === true ? "ja" : v === false ? "nein" : "";
    control = `<select id="${id}" class="step-field-input" ${data} ${dis}>${selectOptions([{ value: "ja", label: "Ja" }, { value: "nein", label: "Nein" }], cur, { emptyLabel: "—" })}</select>`;
  } else if (f.type === "select") {
    control = `<select id="${id}" class="step-field-input" ${data} ${dis}>${selectOptions(f.options.map((o) => ({ value: o, label: o })), v ?? "", { emptyLabel: "— bitte wählen —" })}</select>`;
  } else if (f.type === "date") {
    control = `<input id="${id}" type="date" class="step-field-input" ${data} value="${escapeHtml(v ?? "")}" ${dis}>`;
  } else if (f.type === "number") {
    control = `<input id="${id}" type="number" step="any" inputmode="decimal" class="step-field-input" ${data} value="${escapeHtml(v ?? "")}" ${dis}>`;
  } else {
    control = `<input id="${id}" type="text" maxlength="1000" class="step-field-input" ${data} value="${escapeHtml(v ?? "")}" ${dis}>`;
  }
  const labelFor = f.type === "file" && disabled ? "" : ` for="${id}"`;
  return `<div class="field step-field"><label${labelFor}>${escapeHtml(f.label)}${f.required ? ` <span class="req" aria-label="Pflichtfeld">*</span>` : ""}</label>${control}</div>`;
}
function stepFieldsHtml(run, s, locked) {
  if (!s.fields || !s.fields.length) return "";
  // Erledigte Schritte: Werte erst nach „Wieder öffnen“ änderbar (Server prüft Pflichtfelder auch dann).
  const disabled = stepLocked(s, locked) || s.hidden || s.done;
  return `<div class="step-fields" data-step="${s.id}">${s.fields.map((f) => fieldControlHtml(run, s, f, disabled)).join("")}<span class="hint step-field-status" id="sf-status-${s.id}" aria-live="polite"></span></div>`;
}
// Werte speichern (Änderung = sofort), Dateien hochladen/entfernen. onChanged zeichnet neu, wenn
// ein anderer Schritt von diesem Wert abhängt (Bedingung) oder eine Datei dazukam/wegfiel.
function wireStepFields(run, scope, onChanged, onError) {
  const dependsOn = (stepId) => {
    const s = run.steps.find((x) => x.id === stepId);
    return !!s && run.steps.some((x) => x.condition && Number(x.condition.step) === s.position);
  };
  scope.querySelectorAll(".step-field-input").forEach((el) =>
    el.addEventListener("change", async () => {
      const stepId = Number(el.dataset.step);
      const status = document.getElementById(`sf-status-${stepId}`);
      let value = el.value;
      if (el.dataset.type === "bool") value = el.value === "" ? null : el.value === "ja";
      try {
        await api(`/api/runs/${run.id}/steps/${stepId}`, { method: "PATCH", body: { values: { [el.dataset.key]: value } } });
        el.removeAttribute("aria-invalid");
        if (dependsOn(stepId)) return onChanged(el.id);
        if (status) {
          status.textContent = "Gespeichert.";
          setTimeout(() => (status.textContent = ""), 1500);
        }
      } catch (err) {
        el.setAttribute("aria-invalid", "true");
        if (status) status.textContent = err.message;
        else onError(err.message);
      }
    })
  );
  scope.querySelectorAll(".step-file-input").forEach((el) =>
    el.addEventListener("change", async () => {
      const stepId = Number(el.dataset.step);
      const status = document.getElementById(`sf-status-${stepId}`);
      for (const file of [...el.files]) {
        if (status) status.textContent = `„${file.name}“ wird hochgeladen …`;
        const res = await fetch(`/api/runs/${run.id}/steps/${stepId}/files?field=${encodeURIComponent(el.dataset.key)}`, {
          method: "POST",
          headers: { "content-type": file.type || "application/octet-stream", "X-Filename": encodeURIComponent(file.name) },
          body: file,
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          el.value = "";
          const msg = friendlyFetchError(null, res, data);
          if (status) status.textContent = msg;
          else onError(msg);
          return;
        }
      }
      onChanged(el.id);
    })
  );
  scope.querySelectorAll(".step-file-remove").forEach((btn) =>
    btn.addEventListener("click", async () => {
      if (!(await stackDialog.confirm("Datei aus dem Nachweis entfernen? Name und Prüfsumme bleiben im Verlauf erhalten.", { title: "Datei entfernen", confirmLabel: "Entfernen" }))) return;
      try {
        await api(`/api/runs/${run.id}/files/${btn.dataset.file}`, { method: "DELETE" });
        onChanged();
      } catch (err) {
        onError(err.message);
      }
    })
  );
}
function stepExtraMetaHtml(s) {
  return `${s.roleGroup ? `<span>Nur Gruppe: ${escapeHtml(s.roleGroup)}${mayStep(s) ? "" : " (du gehörst nicht dazu)"}</span>` : ""}
    ${s.conditionText ? `<span>${escapeHtml(s.conditionText)}</span>` : ""}`;
}

function stepItemHtml(run, s, runLocked) {
  const locked = stepLocked(s, runLocked) || s.hidden;
  return `<li class="step-item ${stepStateClass(s)}${s.hidden ? " is-hidden" : ""}" data-step="${s.id}" data-row-menu="">
    <div class="step-check-wrap">
      <input type="checkbox" class="step-check" id="step-${s.id}" data-step="${s.id}" ${s.done ? "checked" : ""} ${locked ? "disabled" : ""} aria-label="Schritt ${s.position} erledigt: ${escapeHtml(s.title)}">
    </div>
    <div class="step-body">
      <div class="step-title-row">
        <span class="step-num">${s.position}.</span>
        <label class="step-title" for="step-${s.id}">${escapeHtml(s.title)}</label>
        ${s.hidden ? `<span class="badge">– entfällt</span>` : s.required ? "" : `<span class="badge">optional</span>`}
        ${s.skipped ? `<span class="badge st-warn">→ übersprungen</span>` : ""}
      </div>
      <div class="step-meta">
        ${s.role ? `<span>Rolle: ${escapeHtml(s.role)}</span>` : ""}
        ${s.estimateMinutes ? `<span>ca. ${stackText.duration(s.estimateMinutes)}</span>` : ""}
        ${stepExtraMetaHtml(s)}
      </div>
      ${s.hidden ? `<p class="muted step-hidden-note">Dieser Schritt entfällt, weil seine Bedingung nicht erfüllt ist — er zählt nicht zum Fortschritt.</p>` : ""}
      ${s.description ? `<details class="fold is-plain step-desc"><summary>Beschreibung</summary><div class="fold-body"><p>${escapeHtml(s.description)}</p></div></details>` : ""}
      ${stepFieldsHtml(run, s, runLocked)}
      ${stepProofHtml(s)}
      <div class="step-tools">
        <div class="step-note field">
          <label class="sr-only" for="note-${s.id}">Notiz zu Schritt ${s.position}</label>
          <textarea id="note-${s.id}" class="step-note-input" data-step="${s.id}" rows="1" maxlength="2000" placeholder="Notiz (z. B. Ticketnummer, Seriennummer)" ${locked ? "disabled" : ""}>${escapeHtml(s.note || "")}</textarea>
          <span class="step-note-status" id="note-status-${s.id}"></span>
        </div>
        ${s.hidden ? "" : stepToolButtonHtml(s, locked)}
      </div>
    </div>
  </li>`;
}

// Schrittstatus im Nachweis (server: /api/runs/:id/report liefert erledigt|übersprungen|offen).
const PRINT_STEP_STATUS = { erledigt: "✓ erledigt", übersprungen: "→ übersprungen", offen: "– offen", entfällt: "– entfällt" };
// Formularwerte und Dateien (R4) als Zusatzzeile unter dem Schritt; Dateien mit Prüfsumme.
function printValuesRow(s) {
  const parts = [
    ...(s.values || []).map((v) => `${escapeHtml(v.label)}: ${v.value ? escapeHtml(v.value) : "—"}`),
    ...(s.files || []).map((f) => `${escapeHtml(f.field)}: ${escapeHtml(f.filename)} (SHA-256 ${escapeHtml(f.sha256.slice(0, 16))}…)`),
  ];
  return parts.length ? `<tr class="print-values"><td></td><td colspan="6">${parts.join(" · ")}</td></tr>` : "";
}

const SOURCE_LABELS = { manual: "von Hand angelegt", schedule: "Zeitplan", ticket: "aus Ticket", emergency: "Notfallübung (Notfallhandbuch)", new_customer: "Neuer Kunde" };
function reportHtml(report) {
  const r = report.run;
  const afterCompletion = report.events.filter((e) => r.firstCompletedAt && e.at > r.firstCompletedAt && e.action !== "run_status" && e.action !== "run_completed");
  return `<section class="print-only print-report" aria-hidden="true">
    <h1>Nachweis: ${escapeHtml(r.title)}</h1>
    <dl class="print-head">
      <dt>Kunde</dt><dd>${escapeHtml(r.customerName || "—")}</dd>
      <dt>Betreff</dt><dd>${escapeHtml(r.subject || "—")}</dd>
      <dt>Vorlage</dt><dd>${escapeHtml(r.templateName || "—")} (Version ${r.templateVersion})</dd>
      <dt>Zuständig</dt><dd>${escapeHtml(r.assigneeName || "—")}</dd>
      <dt>Quelle</dt><dd>${escapeHtml(SOURCE_LABELS[report.source] || report.source || "—")}</dd>
      ${report.ticketRef ? `<dt>Ticket</dt><dd>${/^[A-Za-z]{1,4}-\d+$/.test(String(report.ticketRef).trim()) ? window.stackFormat.ident(report.ticketRef) : escapeHtml(report.ticketRef)}</dd>` : ""}
      ${report.deviceName ? `<dt>Gerät</dt><dd>${escapeHtml(report.deviceName)}</dd>` : ""}
      <dt>Status</dt><dd>${escapeHtml(STATUS_LABELS[r.status] || r.status)} — ${escapeHtml(r.progress.label)} Schritte abgeschlossen (${r.progress.percent} %)</dd>
      <dt>Fällig am</dt><dd>${fmtDay(r.dueAt)}</dd>
      <dt>Angelegt</dt><dd>${fmtDate(r.createdAt)} von ${escapeHtml(r.createdBy || "—")}</dd>
      <dt>Abgeschlossen</dt><dd>${r.completedAt ? fmtDate(r.completedAt) : "—"}</dd>
      ${report.completionHash ? `<dt>Prüfsumme</dt><dd>SHA-256 ${escapeHtml(report.completionHash)}</dd>` : ""}
      ${report.changesAfterCompletion ? `<dt>Hinweis</dt><dd>! Nach dem ersten Abschluss ${report.changesAfterCompletion} ${report.changesAfterCompletion === 1 ? "Änderung" : "Änderungen"} — siehe Protokoll unten</dd>` : ""}
      ${r.notes ? `<dt>Notizen</dt><dd>${escapeHtml(r.notes)}</dd>` : ""}
    </dl>
    <table>
      <caption class="sr-only">Schritte-Nachweis</caption>
      <thead><tr><th scope="col">Nr.</th><th scope="col">Schritt</th><th scope="col">Status</th><th scope="col">Wer</th><th scope="col">Wann</th><th scope="col">Notiz</th><th scope="col">Nachweis</th></tr></thead>
      <tbody>${report.steps
        .map(
          (s) => `<tr><td>${s.position}</td><td>${escapeHtml(s.title)}${s.required ? " *" : ""}</td><td>${PRINT_STEP_STATUS[s.status] || PRINT_STEP_STATUS.offen}</td><td>${escapeHtml(s.by || "")}</td><td>${s.at ? fmtDate(s.at) : ""}</td><td>${escapeHtml(s.note || "")}</td><td class="print-proof">${escapeHtml(s.proofUrl || "")}</td></tr>${printValuesRow(s)}`
        )
        .join("")}</tbody>
    </table>
    ${afterCompletion.length
      ? `<h2>Änderungen nach Abschluss</h2>
    <table>
      <caption class="sr-only">Änderungen nach Abschluss</caption>
      <thead><tr><th scope="col">Wann</th><th scope="col">Wer</th><th scope="col">Was</th><th scope="col">Begründung</th></tr></thead>
      <tbody>${afterCompletion.map((e) => `<tr><td>${fmtDate(e.at)}</td><td>${escapeHtml(e.actor || "")}</td><td>${escapeHtml(e.label)}${e.stepTitle ? ` — ${escapeHtml(e.stepTitle)}` : ""}</td><td>${escapeHtml(e.reason || "")}</td></tr>`).join("")}</tbody>
    </table>`
      : ""}
    <p class="print-footer">* Pflichtschritt. Gedruckt am ${fmtDate(report.generatedAt)} von ${escapeHtml(report.generatedBy)} — ${escapeHtml(report.brandName)}</p>
    <div class="signature-row">
      <div>Datum, Unterschrift Bearbeiter</div>
      <div>Datum, Unterschrift Kunde</div>
    </div>
  </section>`;
}

function wireRunDetail(run) {
  const showErr = (msg) => stackDialog.fieldError(view, msg);
  const patchRun = async (body) => {
    showErr("");
    try {
      await api(`/api/runs/${run.id}`, { method: "PATCH", body });
      return true;
    } catch (err) {
      showErr(err.message);
      return false;
    }
  };
  // Notizen speichern beim Verlassen des Feldes — meist genau dann, wenn daneben ein Ankreuzfeld
  // geklickt wird. Vor dem Neuzeichnen warten wir auf diese Speicherungen, sonst zeigt die neue
  // Ansicht kurz den alten Notiztext.
  const pendingNoteSaves = new Set();
  const patchStep = async (stepId, body) => {
    showErr("");
    try {
      await api(`/api/runs/${run.id}/steps/${stepId}`, { method: "PATCH", body });
      await Promise.allSettled([...pendingNoteSaves]);
      await renderRunDetail(run.id, { focusId: `step-${stepId}` });
      return true;
    } catch (err) {
      showErr(err.message);
      return false;
    }
  };

  document.getElementById("rd-print").addEventListener("click", () => window.print());
  document.getElementById("rd-cancel")?.addEventListener("click", async () => {
    if (!(await stackDialog.confirm(`Durchlauf „${run.title}“ abbrechen? Die Schritte bleiben erhalten, können aber nicht mehr bearbeitet werden, bis der Durchlauf wieder aufgenommen wird.`, { confirmLabel: "Durchlauf abbrechen", danger: true }))) return;
    if (await patchRun({ status: "abgebrochen" })) renderRunDetail(run.id);
  });
  document.getElementById("rd-resume")?.addEventListener("click", async () => {
    if (await patchRun({ status: "offen" })) renderRunDetail(run.id);
  });
  document.getElementById("rd-delete")?.addEventListener("click", async () => {
    if (!(await stackDialog.confirm(`Durchlauf „${run.title}“ samt Nachweis endgültig löschen?`, { confirmLabel: "Löschen", danger: true }))) return;
    try {
      await api(`/api/runs/${run.id}`, { method: "DELETE" });
      navigate("#/runs");
    } catch (err) {
      showErr(err.message);
    }
  });
  document.getElementById("rd-assignee").addEventListener("change", async (e) => {
    if (await patchRun({ assignee: e.target.value })) renderRunDetail(run.id);
  });
  document.getElementById("rd-due").addEventListener("change", async (e) => {
    if (await patchRun({ dueAt: dayToDueAt(e.target.value) })) renderRunDetail(run.id);
  });
  const ticketEl = document.getElementById("rd-ticket");
  ticketEl.addEventListener("blur", async () => {
    if (ticketEl.value.trim() === (run.ticketRef || "")) return;
    if (await patchRun({ ticketRef: ticketEl.value })) renderRunDetail(run.id);
  });
  document.getElementById("rd-close-status")?.addEventListener("change", async (e) => {
    if (await patchRun({ ticketStatusOnComplete: e.target.value })) renderRunDetail(run.id, { focusId: "rd-close-status" });
  });
  const notes = document.getElementById("rd-notes");
  notes.addEventListener("blur", async () => {
    if (notes.value.trim() === (run.notes || "")) return;
    const status = document.getElementById("rd-notes-status");
    if (await patchRun({ notes: notes.value })) {
      run.notes = notes.value.trim();
      status.textContent = "Gespeichert.";
      setTimeout(() => (status.textContent = "Wird beim Verlassen des Feldes gespeichert."), 1500);
    }
  });

  const stepById = (id) => run.steps.find((s) => s.id === id);
  view.querySelectorAll(".step-check").forEach((cb) => {
    cb.addEventListener("change", async () => {
      const stepId = Number(cb.dataset.step);
      const step = stepById(stepId);
      const body = { done: cb.checked };
      if (!cb.checked && step && (step.done || step.skipped)) {
        const reason = await askReopenReason(step);
        if (reason == null) {
          cb.checked = true;
          return;
        }
        body.reason = reason;
      }
      const ok = await patchStep(stepId, body);
      if (!ok) cb.checked = !cb.checked;
    });
  });
  view.querySelectorAll(".step-reopen").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const stepId = Number(btn.dataset.step);
      const reason = await askReopenReason(stepById(stepId));
      if (reason != null) patchStep(stepId, { done: false, reason });
    })
  );
  view.querySelectorAll(".step-skip").forEach((btn) =>
    btn.addEventListener("click", () => {
      const stepId = Number(btn.dataset.step);
      openSkipDialog(run, stepId, btn.dataset.required === "1", () => renderRunDetail(run.id, { focusId: `step-${stepId}` }));
    })
  );
  view.querySelectorAll(".step-note-input").forEach((ta) => {
    const status = document.getElementById(`note-status-${ta.dataset.step}`);
    const original = ta.value;
    ta.addEventListener("blur", async () => {
      if (ta.value.trim() === original.trim()) return;
      showErr("");
      const save = api(`/api/runs/${run.id}/steps/${ta.dataset.step}`, { method: "PATCH", body: { note: ta.value } });
      pendingNoteSaves.add(save);
      try {
        await save;
        status.textContent = "Notiz gespeichert.";
        setTimeout(() => (status.textContent = ""), 1500);
      } catch (err) {
        status.textContent = err.message;
      } finally {
        pendingNoteSaves.delete(save);
      }
    });
  });
}

// onSaved wird nach erfolgreichem Speichern aufgerufen — die Listenansicht zeichnet den Durchlauf
// neu, der Arbeitsmodus bleibt auf dem Schritt bzw. geht zum nächsten weiter.
function openSkipDialog(run, stepId, required, onSaved) {
  const step = run.steps.find((s) => s.id === stepId);
  const overlay = stackDialog.open(`
    <h2>Schritt überspringen</h2>
    <p>${escapeHtml(step ? step.title : "")}</p>
    <form id="skip-form" novalidate>
      ${field(
        `<label for="skip-reason">Begründung${required ? " *" : ""}</label>`,
        `<textarea id="skip-reason" rows="3" maxlength="500" ${required ? "required minlength=\"5\"" : ""} placeholder="Warum entfällt dieser Schritt?"></textarea><span class="hint">${required ? "Pflichtschritt: eine Begründung mit mindestens 5 Zeichen ist erforderlich und erscheint im Nachweis." : "Optional. Erscheint im Nachweis."}</span>`
      )}
      <p id="skip-error" class="form-error field-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="skip-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Als übersprungen markieren</button>
      </div>
    </form>
  `);
  overlay.querySelector("#skip-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#skip-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const reason = overlay.querySelector("#skip-reason").value.trim();
    stackDialog.clearFieldError(overlay);
    if (required && reason.length < 5) {
      stackDialog.fieldError(overlay, "Begründung mit mindestens 5 Zeichen erforderlich.", overlay.querySelector("#skip-reason"));
      return;
    }
    try {
      await api(`/api/runs/${run.id}/steps/${stepId}`, { method: "PATCH", body: { skipped: true, skipReason: reason } });
      overlay.close();
      onSaved();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// --- Vorlagen ----------------------------------------------------------------------------------
let showArchived = false;

async function renderTemplates() {
  const gen = renderGen;
  const templates = await loadTemplates(true);
  if (isStale(gen)) return;
  const shown = showArchived ? templates : templates.filter((t) => !t.archived);
  const archivedCount = templates.filter((t) => t.archived).length;

  view.innerHTML = `
    <div class="toolbar mb-4">
      ${archivedCount ? `<label class="switch-line"><input type="checkbox" role="switch" id="tpl-show-archived" ${showArchived ? "checked" : ""}> Archivierte anzeigen (${archivedCount})</label>` : ""}
    </div>
    <div id="templates-body"></div>
  `;
  document.getElementById("tpl-show-archived")?.addEventListener("change", (ev) => {
    showArchived = ev.target.checked;
    renderTemplates();
  });
  setHeaderAction({ label: "Vorlage anlegen", perm: "runbooks.vorlagen", onClick: () => navigate("#/templates/new") });

  const body = document.getElementById("templates-body");
  if (shown.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Noch keine Vorlagen</h2><p>Eine Vorlage ist die Schrittliste eines wiederkehrenden Ablaufs — mit Rolle, Pflichtkennzeichen und geschätzter Dauer je Schritt. Aus ihr werden Durchläufe gestartet.</p><button class="btn btn-secondary" id="empty-new-template" data-perm="runbooks.vorlagen">Erste Vorlage anlegen</button></div>`;
    document.getElementById("empty-new-template").addEventListener("click", () => navigate("#/templates/new"));
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Vorlagen</caption>
    <thead><tr><th scope="col">Name</th><th scope="col">Kategorie</th><th scope="col" class="num">Schritte</th><th scope="col" class="num">Pflicht</th><th scope="col" class="num">Dauer</th><th scope="col" class="num">Version</th><th scope="col" class="num">Durchläufe</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${shown
      .map(
        (t) => `<tr>
      <td><a class="row-link" href="#/templates/${t.id}">${escapeHtml(t.name)}</a>${t.description ? `<span class="row-sub">${escapeHtml(t.description.length > 90 ? t.description.slice(0, 90) + "…" : t.description)}</span>` : ""}</td>
      <td>${escapeHtml(t.category || "—")}</td>
      <td class="num">${t.stepCount}</td>
      <td class="num">${t.requiredCount}</td>
      <td class="num">${stackText.duration(t.estimateMinutes) || "—"}</td>
      <td class="num">v${t.version}</td>
      <td class="num">${t.runCount}</td>
      <td>${t.archived ? `<span class="badge">– Archiviert</span>` : `<span class="st-text st-ok is-quiet">✓ Aktiv</span>`}</td>
      <td class="actions">${t.archived ? "" : `<button class="btn btn-ghost btn-sm tpl-start" data-perm="runbooks.ausfuehren" data-id="${t.id}">Durchlauf starten</button>`}</td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
  body.querySelectorAll(".tpl-start").forEach((btn) => btn.addEventListener("click", () => openNewRunDialog({ templateId: Number(btn.dataset.id) })));
}

// Editor-Zustand: die Schrittliste lebt im Speicher; Eingaben aktualisieren sie direkt, nur
// Hinzufügen/Entfernen/Verschieben zeichnet die Tabelle neu (und setzt den Fokus wieder).
let editorSteps = [];

function emptyStep() {
  return { uid: ++stepUidSeq, title: "", description: "", role: "", required: true, estimate_minutes: "", fields: [], condition: null, role_group: "" };
}

// Serverfehler auf das Feld zurückführen, das ihn ausgelöst hat ("Schritt 3: …" bzw. "Name …").
function fieldForError(message) {
  const step = /Schritt (\d+):/.exec(message);
  if (step) return document.querySelector(`#steps-body tr[data-index="${Number(step[1]) - 1}"] input[data-field="title"]`);
  if (/^Name/.test(message)) return document.getElementById("tf-name");
  return null;
}

// id: null = neue Vorlage; sonst eine ID aus dem Hash (kann unbekannt sein).
async function renderTemplateEditor(id) {
  const gen = renderGen;
  let tpl = null;
  if (id !== null) {
    try {
      tpl = await api(`/api/templates/${id}`);
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
    if (!tpl) {
      if (!isStale(gen)) view.innerHTML = notFoundHtml("Vorlage", "#/templates", "Zu den Vorlagen");
      return;
    }
  }
  await loadTemplates(true);
  if (isStale(gen)) return;
  editorSteps = tpl
    ? tpl.steps.map((s) => ({
        title: s.title, description: s.description || "", role: s.role || "", required: !!s.required, estimate_minutes: s.estimate_minutes ?? "",
        uid: ++stepUidSeq, fields: Array.isArray(s.fields) ? s.fields.map((f) => ({ ...f })) : [], condition: s.condition || null, role_group: s.role_group || "",
      }))
    : [emptyStep()];
  // Bedingungen zeigen im Editor auf die uid des Schritts (überlebt Verschieben); gespeichert wird
  // wieder die Schrittnummer (stepsForSave).
  editorSteps.forEach((st) => {
    if (st.condition) st.condition = { ref: editorSteps[st.condition.step - 1]?.uid, field: st.condition.field, equals: st.condition.equals };
  });
  const readOnly = !!(tpl && tpl.archived) || !can("runbooks.vorlagen");
  setViewTitle(tpl ? `Vorlage · ${tpl.name}` : "Neue Vorlage");

  view.innerHTML = `
    <p><a href="#/templates">← Alle Vorlagen</a></p>
    <form id="tpl-form" class="card" novalidate>
      <div class="card-head">
        <h2>${tpl ? `Vorlage bearbeiten <span class="muted">v${tpl.version}</span>` : "Neue Vorlage"}</h2>
        ${tpl ? `<div class="cluster">
          ${tpl.archived ? `<span class="badge">– Archiviert</span>` : ""}
          ${moreMenuHtml([{ id: "tpl-versions", label: "Versionshistorie" }, { id: "tpl-duplicate", label: "Duplizieren", perm: "runbooks.vorlagen" }, "sep", { id: "tpl-archive", label: tpl.archived ? "Reaktivieren" : "Archivieren", perm: "runbooks.vorlagen" }], { cls: "btn btn-ghost btn-sm" })}
        </div>` : ""}
      </div>
      ${readOnly ? `<div class="callout callout-warn mb-4">${can("runbooks.vorlagen") ? "Archivierte Vorlage — nur lesbar. Zum Bearbeiten reaktivieren oder duplizieren." : "Nur lesbar — Vorlagen bearbeiten erfordert das Recht „Vorlagen anlegen, bearbeiten und archivieren“ (Einstellungen → Rollen)."}</div>` : ""}
      <fieldset class="field-group" ${readOnly ? "disabled" : ""}>
        <div class="field-row">
          ${field(`<label for="tf-name">Name *</label>`, `<input id="tf-name" required maxlength="120" value="${escapeHtml(tpl ? tpl.name : "")}" placeholder="z. B. Mitarbeiter-Onboarding">`)}
          ${field(`<label for="tf-category">Kategorie</label>`, `<input id="tf-category" maxlength="60" list="tf-category-list" value="${escapeHtml(tpl ? tpl.category : "")}" placeholder="z. B. Personal, Wartung"><datalist id="tf-category-list">${[...new Set(templatesCache.map((t) => t.category).filter(Boolean))].map((c) => `<option value="${escapeHtml(c)}"></option>`).join("")}</datalist>`)}
        </div>
        ${field(`<label for="tf-description">Beschreibung</label>`, `<textarea id="tf-description" rows="2" maxlength="2000" placeholder="Wofür ist dieser Ablauf, wann wird er gestartet?">${escapeHtml(tpl ? tpl.description : "")}</textarea>`)}
      </fieldset>

      <h3>Schritte</h3>
      <div class="table-wrap"><table class="data-table is-cards steps-editor" id="steps-table">
        <caption class="sr-only">Schritte der Vorlage</caption>
        <thead><tr><th scope="col" class="col-num">#</th><th scope="col" class="col-title">Titel *</th><th scope="col" class="col-desc">Beschreibung</th><th scope="col" class="col-role">Rolle</th><th scope="col" class="col-min">Minuten</th><th scope="col" class="col-req">Pflicht</th><th scope="col" class="col-logic">Felder &amp; Logik</th><th scope="col" class="col-tools"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody id="steps-body"></tbody>
      </table></div>
      ${readOnly ? "" : `<div class="cluster mt-3"><button type="button" class="btn btn-ghost btn-sm" id="step-add">${ICON_PLUS} Schritt hinzufügen</button><span class="editor-hint">Tastatur in einer Zeile: <kbd>Alt</kbd>+<kbd>↑</kbd>/<kbd>↓</kbd> verschieben, <kbd>Alt</kbd>+<kbd>Entf</kbd> entfernen, <kbd>Alt</kbd>+<kbd>N</kbd> Schritt darunter einfügen.</span></div>`}
      <p id="tf-error" class="form-error field-error mt-3" hidden></p>
      ${readOnly ? "" : `<div class="actions cluster mt-4 gap-2 justify-end">
        <button type="button" class="btn btn-ghost" id="tf-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${tpl ? "Speichern" : "Vorlage anlegen"}</button>
      </div>`}
    </form>
    ${tpl ? `<div id="sched-section"></div>` : ""}
  `;
  renderStepsTable(readOnly);
  if (tpl) loadScheduleSection(tpl);

  document.getElementById("step-add")?.addEventListener("click", () => {
    editorSteps.push(emptyStep());
    renderStepsTable(readOnly, { focus: { index: editorSteps.length - 1, field: "title" } });
  });
  document.getElementById("tf-cancel")?.addEventListener("click", () => navigate("#/templates"));
  document.getElementById("tpl-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (readOnly) return;
    const form = ev.currentTarget;
    stackDialog.clearFieldError(form);
    const body = {
      name: document.getElementById("tf-name").value,
      category: document.getElementById("tf-category").value,
      description: document.getElementById("tf-description").value,
      steps: stepsForSave(),
    };
    const submitBtn = ev.target.querySelector('button[type="submit"]');
    submitBtn.classList.add("is-busy");
    try {
      if (tpl) await api(`/api/templates/${tpl.id}`, { method: "PUT", body });
      else await api("/api/templates", { method: "POST", body });
      navigate("#/templates");
    } catch (err) {
      stackDialog.fieldError(form, err.message, fieldForError(err.message) || undefined);
    } finally {
      submitBtn.classList.remove("is-busy");
    }
  });

  if (tpl) {
    document.getElementById("tpl-versions").addEventListener("click", () => openVersionsDialog(tpl));
    document.getElementById("tpl-duplicate").addEventListener("click", async () => {
      try {
        const copy = await api(`/api/templates/${tpl.id}/duplicate`, { method: "POST" });
        navigate(`#/templates/${copy.id}`);
      } catch (err) {
        stackDialog.fieldError(view, err.message);
      }
    });
    document.getElementById("tpl-archive").addEventListener("click", async () => {
      const archive = !tpl.archived;
      if (archive && !(await stackDialog.confirm("Vorlage archivieren? Laufende Durchläufe bleiben unverändert; neue Durchläufe können aus ihr nicht mehr gestartet werden.", { confirmLabel: "Archivieren", danger: true }))) return;
      try {
        await api(`/api/templates/${tpl.id}/archive`, { method: "PATCH", body: { archived: archive } });
        // Beim Reaktivieren bleibt der Hash gleich; navigate() zeichnet dann selbst neu.
        navigate(archive ? "#/templates" : `#/templates/${tpl.id}`);
      } catch (err) {
        stackDialog.fieldError(view, err.message);
      }
    });
  }
}

function renderStepsTable(readOnly, { focus } = {}) {
  const body = document.getElementById("steps-body");
  const dis = readOnly ? "disabled" : "";
  body.innerHTML = editorSteps
    .map(
      (s, i) => `<tr data-index="${i}">
      <td class="col-num" data-label="Schritt">${i + 1}</td>
      <td class="col-title" data-label="Titel *"><label class="sr-only" for="st-title-${i}">Titel Schritt ${i + 1}</label><input id="st-title-${i}" data-field="title" maxlength="200" required value="${escapeHtml(s.title)}" ${dis}></td>
      <td class="col-desc" data-label="Beschreibung"><label class="sr-only" for="st-desc-${i}">Beschreibung Schritt ${i + 1}</label><textarea id="st-desc-${i}" data-field="description" rows="2" maxlength="2000" ${dis}>${escapeHtml(s.description)}</textarea></td>
      <td class="col-role" data-label="Rolle"><label class="sr-only" for="st-role-${i}">Rolle Schritt ${i + 1}</label><input id="st-role-${i}" data-field="role" maxlength="60" value="${escapeHtml(s.role)}" ${dis}></td>
      <td class="col-min" data-label="Minuten"><label class="sr-only" for="st-min-${i}">Minuten Schritt ${i + 1}</label><input id="st-min-${i}" data-field="estimate_minutes" type="number" min="0" max="100000" step="1" inputmode="numeric" value="${escapeHtml(String(s.estimate_minutes ?? ""))}" ${dis}></td>
      <td class="col-req" data-label="Pflicht"><label class="sr-only" for="st-req-${i}">Pflicht Schritt ${i + 1}</label><input id="st-req-${i}" data-field="required" type="checkbox" ${s.required ? "checked" : ""} ${dis}></td>
      <td class="col-logic"><button type="button" class="btn btn-ghost btn-sm step-logic" data-index="${i}" aria-label="Felder und Logik für Schritt ${i + 1}">${escapeHtml(stepLogicSummary(s))}</button></td>
      <td class="col-tools">${readOnly ? "" : `
        <button type="button" class="btn-icon step-up" data-index="${i}" title="Nach oben" aria-label="Schritt ${i + 1} nach oben" ${i === 0 ? "disabled" : ""}>${ICON_UP}</button>
        <button type="button" class="btn-icon step-down" data-index="${i}" title="Nach unten" aria-label="Schritt ${i + 1} nach unten" ${i === editorSteps.length - 1 ? "disabled" : ""}>${ICON_DOWN}</button>
        <button type="button" class="btn-icon step-remove" data-index="${i}" title="Entfernen" aria-label="Schritt ${i + 1} entfernen">${ICON_TRASH}</button>`}</td>
    </tr>`
    )
    .join("");
  if (readOnly) {
    body.querySelectorAll(".step-logic").forEach((b) => b.addEventListener("click", () => openStepLogicDialog(Number(b.dataset.index), true)));
    return;
  }

  body.querySelectorAll("input, textarea").forEach((el) => {
    const f = el.dataset.field;
    el.addEventListener(f === "required" ? "change" : "input", () => {
      const i = Number(el.closest("tr").dataset.index);
      editorSteps[i][f] = f === "required" ? el.checked : el.value;
    });
    // Nur „reines“ Alt: AltGr meldet sich unter Windows als Ctrl+Alt und tippt Zeichen wie @ oder €;
    // Alt+Buchstabe liefert auf macOS ein Sonderzeichen bzw. `key: "Dead"`, deshalb `code`.
    el.addEventListener("keydown", (ev) => {
      if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
      const i = Number(el.closest("tr").dataset.index);
      if (ev.key === "ArrowUp") { ev.preventDefault(); moveStep(i, -1, f); }
      else if (ev.key === "ArrowDown") { ev.preventDefault(); moveStep(i, 1, f); }
      else if (ev.key === "Delete") { ev.preventDefault(); removeStep(i, f); }
      else if (ev.code === "KeyN") { ev.preventDefault(); insertStepAfter(i); }
    });
  });
  body.querySelectorAll(".step-up").forEach((b) => b.addEventListener("click", () => moveStep(Number(b.dataset.index), -1, null, "up")));
  body.querySelectorAll(".step-down").forEach((b) => b.addEventListener("click", () => moveStep(Number(b.dataset.index), 1, null, "down")));
  body.querySelectorAll(".step-remove").forEach((b) => b.addEventListener("click", () => removeStep(Number(b.dataset.index), null, "remove")));
  body.querySelectorAll(".step-logic").forEach((b) => b.addEventListener("click", () => openStepLogicDialog(Number(b.dataset.index), false)));

  if (focus) {
    const row = body.querySelector(`tr[data-index="${focus.index}"]`);
    if (row) {
      row.classList.add("is-moved");
      const target = focus.field ? row.querySelector(`[data-field="${focus.field}"]`) : row.querySelector(`.step-${focus.button}:not(:disabled)`) || row.querySelector(`[data-field="title"]`);
      target?.focus();
    }
  }
}
// --- Felder & Logik je Vorlagenschritt (R4 + R8) --------------------------------------------------
let stepUidSeq = 0;
const FIELD_TYPE_OPTIONS = [
  { value: "text", label: "Text" }, { value: "number", label: "Zahl" }, { value: "bool", label: "Ja/Nein" },
  { value: "select", label: "Auswahl" }, { value: "date", label: "Datum" }, { value: "file", label: "Datei" },
];
function slugKey(label) {
  const base = String(label || "").toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  return base || "feld";
}
function stepLogicSummary(s) {
  const parts = [];
  if (s.fields && s.fields.length) parts.push(`${s.fields.length} ${s.fields.length === 1 ? "Feld" : "Felder"}`);
  if (s.condition && s.condition.ref) parts.push("Bedingung");
  if (s.role_group) parts.push(`Gruppe ${s.role_group}`);
  return parts.length ? parts.join(" · ") : "Felder & Logik …";
}
// Für das Speichern: uid-Verweise der Bedingungen zurück in Schrittnummern; eine Bedingung auf einen
// entfernten Schritt fällt weg.
function stepsForSave() {
  return editorSteps.map((s) => {
    const out = { title: s.title, description: s.description, role: s.role, required: s.required, estimate_minutes: s.estimate_minutes === "" ? null : Number(s.estimate_minutes) };
    if (s.fields && s.fields.length) out.fields = s.fields.map((f) => ({ key: f.key || slugKey(f.label), label: f.label, type: f.type, required: !!f.required, ...(f.type === "select" ? { options: f.options || [] } : {}) }));
    const refIdx = s.condition ? editorSteps.findIndex((x) => x.uid === s.condition.ref) : -1;
    if (refIdx >= 0) out.condition = { step: refIdx + 1, field: s.condition.field, equals: s.condition.equals };
    if (s.role_group) out.role_group = s.role_group;
    return out;
  });
}

function openStepLogicDialog(i, readOnly) {
  const step = editorSteps[i];
  // Arbeitskopie: erst „Übernehmen“ schreibt zurück.
  const fields = (step.fields || []).map((f) => ({ ...f, options: f.options ? [...f.options] : undefined }));
  let condition = step.condition ? { ...step.condition } : null;
  const dis = readOnly ? "disabled" : "";
  // Nur frühere Schritte mit Feldern (außer Datei) taugen als Bedingung.
  const earlier = editorSteps.slice(0, i).map((s, idx) => ({ s, idx })).filter(({ s }) => (s.fields || []).some((f) => f.type !== "file"));
  const overlay = stackDialog.open(`
    <h2>Felder &amp; Logik: Schritt ${i + 1}</h2>
    <p class="muted">${escapeHtml(step.title || "(ohne Titel)")}</p>
    <form id="logic-form" novalidate>
      <h3>Formularfelder</h3>
      <p class="hint">Werden beim Durchlauf je Schritt ausgefüllt und stehen im Nachweis. Pflichtfelder müssen gefüllt sein, bevor der Schritt als erledigt gilt.</p>
      <div id="lf-fields"></div>
      ${readOnly ? "" : `<button type="button" class="btn btn-ghost btn-sm" id="lf-add">${ICON_PLUS} Feld hinzufügen</button>`}
      <h3>Bedingung</h3>
      <div id="lf-condition"></div>
      <h3>Gruppe</h3>
      ${field(`<label for="lf-group">Nur diese Gruppe darf den Schritt bearbeiten</label>`, `<input id="lf-group" maxlength="60" value="${escapeHtml(step.role_group || "")}" placeholder="z. B. Buchhaltung" aria-describedby="lf-group-hint" ${dis}><span class="hint" id="lf-group-hint">Leer lassen: alle dürfen den Schritt bearbeiten. Name der Gruppe wie in der Anmeldung (Benutzer &amp; Rechte). Administratoren dürfen immer.</span>`)}
      <p id="lf-error" class="form-error field-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="lf-cancel">${readOnly ? "Schließen" : "Abbrechen"}</button>
        ${readOnly ? "" : `<button type="submit" class="btn btn-primary">Übernehmen</button>`}
      </div>
    </form>`, { wide: true });
  const drawFields = () => {
    const box = overlay.querySelector("#lf-fields");
    box.innerHTML = fields.length
      ? fields
          .map(
            (f, k) => `<div class="logic-field-row" data-k="${k}">
        ${field(`<label for="lf-label-${k}">Beschriftung</label>`, `<input id="lf-label-${k}" data-prop="label" maxlength="80" value="${escapeHtml(f.label || "")}" ${dis}>`)}
        ${field(`<label for="lf-type-${k}">Typ</label>`, `<select id="lf-type-${k}" data-prop="type" ${dis}>${selectOptions(FIELD_TYPE_OPTIONS, f.type || "text")}</select>`)}
        ${f.type === "select" ? field(`<label for="lf-opts-${k}">Optionen (durch Komma getrennt)</label>`, `<input id="lf-opts-${k}" data-prop="options" maxlength="1000" value="${escapeHtml((f.options || []).join(", "))}" ${dis}>`) : ""}
        <label class="check"><input type="checkbox" data-prop="required" ${f.required ? "checked" : ""} ${dis}> Pflichtfeld</label>
        ${readOnly ? "" : `<button type="button" class="btn-icon lf-remove" data-k="${k}" title="Feld entfernen" aria-label="Feld ${k + 1} entfernen">${ICON_TRASH}</button>`}
      </div>`
          )
          .join("")
      : `<p class="muted">Keine Felder.</p>`;
    box.querySelectorAll("[data-prop]").forEach((el) => {
      const k = Number(el.closest(".logic-field-row").dataset.k);
      el.addEventListener(el.type === "checkbox" || el.tagName === "SELECT" ? "change" : "input", () => {
        const prop = el.dataset.prop;
        if (prop === "required") fields[k].required = el.checked;
        else if (prop === "options") fields[k].options = el.value.split(",").map((o) => o.trim()).filter(Boolean);
        else fields[k][prop] = el.value;
        if (prop === "type") {
          if (el.value === "select" && !fields[k].options) fields[k].options = [];
          drawFields();
        }
      });
    });
    box.querySelectorAll(".lf-remove").forEach((b) =>
      b.addEventListener("click", () => {
        fields.splice(Number(b.dataset.k), 1);
        drawFields();
      })
    );
  };
  const drawCondition = () => {
    const box = overlay.querySelector("#lf-condition");
    if (!earlier.length) {
      box.innerHTML = `<p class="muted">Eine Bedingung braucht einen früheren Schritt mit Formularfeld (z. B. „Hat der Kunde ein Postfach? Ja/Nein“).</p>`;
      condition = null;
      return;
    }
    const refEntry = condition ? earlier.find(({ s }) => s.uid === condition.ref) : null;
    const refFields = refEntry ? refEntry.s.fields.filter((f) => f.type !== "file") : [];
    const refField = refFields.find((f) => (f.key || slugKey(f.label)) === (condition && condition.field));
    let valueControl = `<input id="lf-cond-value" maxlength="80" value="${escapeHtml(condition ? condition.equals || "" : "")}" ${dis}>`;
    if (refField && refField.type === "bool") valueControl = `<select id="lf-cond-value" ${dis}>${selectOptions([{ value: "ja", label: "Ja" }, { value: "nein", label: "Nein" }], condition.equals || "ja")}</select>`;
    if (refField && refField.type === "select") valueControl = `<select id="lf-cond-value" ${dis}>${selectOptions((refField.options || []).map((o) => ({ value: o, label: o })), condition.equals || "", { emptyLabel: "— Option —" })}</select>`;
    box.innerHTML = `<div class="field-row">
      ${field(`<label for="lf-cond-step">Nur zeigen, wenn in Schritt …</label>`, `<select id="lf-cond-step" ${dis}>${selectOptions(earlier.map(({ s, idx }) => ({ value: s.uid, label: `${idx + 1}. ${s.title || "(ohne Titel)"}` })), refEntry ? refEntry.s.uid : "", { emptyLabel: "— immer zeigen —" })}</select>`)}
      ${refEntry ? field(`<label for="lf-cond-field">… das Feld</label>`, `<select id="lf-cond-field" ${dis}>${selectOptions(refFields.map((f) => ({ value: f.key || slugKey(f.label), label: f.label })), condition.field || "", { emptyLabel: "— Feld —" })}</select>`) : ""}
      ${refField ? field(`<label for="lf-cond-value">… den Wert hat</label>`, valueControl) : ""}
    </div>`;
    box.querySelector("#lf-cond-step")?.addEventListener("change", (e) => {
      condition = e.target.value ? { ref: Number(e.target.value), field: "", equals: "" } : null;
      drawCondition();
    });
    box.querySelector("#lf-cond-field")?.addEventListener("change", (e) => {
      condition.field = e.target.value;
      const f = refFields.find((x) => (x.key || slugKey(x.label)) === e.target.value);
      condition.equals = f && f.type === "bool" ? "ja" : "";
      drawCondition();
    });
    box.querySelector("#lf-cond-value")?.addEventListener(refField && refField.type !== "text" && refField.type !== "number" && refField.type !== "date" ? "change" : "input", (e) => {
      condition.equals = e.target.value;
    });
  };
  drawFields();
  drawCondition();
  overlay.querySelector("#lf-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#lf-add")?.addEventListener("click", () => {
    fields.push({ label: "", type: "text", required: false });
    drawFields();
    overlay.querySelector(`#lf-label-${fields.length - 1}`)?.focus();
  });
  overlay.querySelector("#logic-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (readOnly) return;
    stackDialog.clearFieldError(overlay);
    const bad = fields.findIndex((f) => !String(f.label || "").trim() || (f.type === "select" && !(f.options || []).length));
    if (bad >= 0) {
      stackDialog.fieldError(overlay, `Feld ${bad + 1}: Beschriftung${fields[bad].type === "select" ? " und mindestens eine Option" : ""} erforderlich.`);
      return;
    }
    // Schlüssel beim ersten Übernehmen festlegen, damit Bedingungen späterer Schritte stabil bleiben.
    const used = new Set();
    for (const f of fields) {
      let key = f.key || slugKey(f.label);
      for (let n = 2; used.has(key); n++) key = `${slugKey(f.label).slice(0, 36)}_${n}`;
      used.add(key);
      f.key = key;
      f.label = f.label.trim();
    }
    if (condition && (!condition.ref || !condition.field || !String(condition.equals || "").trim())) {
      stackDialog.fieldError(overlay, "Bedingung unvollständig: Schritt, Feld und Wert wählen — oder „immer zeigen“.");
      return;
    }
    step.fields = fields;
    step.condition = condition;
    step.role_group = overlay.querySelector("#lf-group").value.trim();
    overlay.close();
    renderStepsTable(false, { focus: { index: i, button: "logic" } });
  });
}

function moveStep(i, dir, fieldToFocus, button) {
  const j = i + dir;
  if (j < 0 || j >= editorSteps.length) return;
  [editorSteps[i], editorSteps[j]] = [editorSteps[j], editorSteps[i]];
  renderStepsTable(false, { focus: { index: j, field: fieldToFocus, button } });
}
function removeStep(i, fieldToFocus, button) {
  if (editorSteps.length === 1) {
    editorSteps[0] = emptyStep();
    renderStepsTable(false, { focus: { index: 0, field: "title" } });
    return;
  }
  editorSteps.splice(i, 1);
  const idx = Math.min(i, editorSteps.length - 1);
  renderStepsTable(false, { focus: { index: idx, field: fieldToFocus, button } });
}
function insertStepAfter(i) {
  editorSteps.splice(i + 1, 0, emptyStep());
  renderStepsTable(false, { focus: { index: i + 1, field: "title" } });
}

async function openVersionsDialog(tpl) {
  const data = await api(`/api/templates/${tpl.id}/versions`);
  const overlay = stackDialog.open(
    `
    <h2>Versionshistorie: ${escapeHtml(tpl.name)}</h2>
    <p class="muted">Jede Änderung an den Schritten erzeugt eine neue Version. Ein Durchlauf behält die Version, mit der er gestartet wurde.</p>
    <div class="version-list">
      ${data.versions
        .map(
          (v) => `<details class="fold" ${v.version === data.currentVersion ? "open" : ""}>
        <summary>Version ${v.version}${v.version === data.currentVersion ? " (aktuell)" : ""} — ${v.stepCount} Schritte, ${fmtDate(v.createdAt)}</summary>
        <div class="fold-body"><ol>${v.steps.map((s) => `<li>${escapeHtml(s.title)}${s.required ? " <span class=\"muted\">(Pflicht)</span>" : ""}${s.role ? ` <span class="muted">— ${escapeHtml(s.role)}</span>` : ""}</li>`).join("")}</ol></div>
      </details>`
        )
        .join("")}
    </div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="ver-close">Schließen</button></div>
  `,
    { wide: true }
  );
  overlay.querySelector("#ver-close").addEventListener("click", () => overlay.close());
}

// --- Kunden ------------------------------------------------------------------------------------
// Stammdaten kommen ab jetzt aus dem zentralen Kundenstamm (customers.<domain>); diese Tabelle ist
// nur noch der Cache. Anlegen/Umbenennen/Löschen laufen über sync.* im Server, Löschen ist dort ein
// Soft-Delete (Kunde wird "inaktiv", nicht entfernt) — bestehende Datensätze zeigen ihn weiter an.
let showInactiveCustomers = false;

async function renderCustomers() {
  const gen = renderGen;
  await loadCustomers();
  if (isStale(gen)) return;
  const active = customersCache.filter((c) => c.active);
  const visible = showInactiveCustomers ? customersCache : active;
  const inactiveCount = customersCache.length - active.length;
  view.innerHTML = `
    <section class="card">
      <form id="customer-add-form" class="toolbar mb-2">
        <label class="sr-only" for="customer-name">Neuer Kunde</label>
        <input id="customer-name" required maxlength="120" placeholder="Neuer Kunde, z. B. Kunde Beispiel GmbH" class="mw-360">
        <button type="submit" class="btn btn-primary">Anlegen</button>
        <span class="spacer"></span>
        <span class="muted">${active.length} ${active.length === 1 ? "Kunde" : "Kunden"}</span>
        ${inactiveCount || showInactiveCustomers ? `<label class="switch-line"><input type="checkbox" role="switch" id="customer-show-inactive" ${showInactiveCustomers ? "checked" : ""}> Inaktive anzeigen (${inactiveCount})</label>` : ""}
      </form>
      <p class="hint mt-0 mb-4">Adresse und Ansprechpartner pflegst du im Kundenstamm.</p>
      <p id="customer-error" class="form-error field-error" hidden></p>
      <div id="customers-body"></div>
    </section>
  `;
  document.getElementById("customer-add-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    // Formular ist novalidate: leere Pflichtfelder hier melden, am Feld (dialog.js, invalid-Ereignis).
    if (!ev.target.reportValidity()) return;
    stackDialog.clearFieldError(view);
    try {
      await api("/api/customers", { method: "POST", body: { name: document.getElementById("customer-name").value } });
      renderCustomers();
    } catch (err) {
      stackDialog.fieldError(view, err.message);
    }
  });
  document.getElementById("customer-show-inactive")?.addEventListener("change", (ev) => {
    showInactiveCustomers = ev.target.checked;
    renderCustomers();
  });
  const body = document.getElementById("customers-body");
  if (visible.length === 0) {
    body.innerHTML = customersCache.length === 0
      ? `<div class="empty-state"><h2>Noch keine Kunden</h2><p>Kunden ordnen Durchläufe zu — etwa „Onboarding bei Musterbau GmbH“. Der Name genügt; alles Weitere pflegst du im Kundenstamm.</p></div>`
      : `<div class="empty-state"><h2>Keine aktiven Kunden</h2><p>Alle vorhandenen Kunden sind inaktiv.</p></div>`;
    return;
  }
  // Die Spalte „Status“ gibt es nur, wenn eine sichtbare Zeile etwas zu sagen hat (inaktive Kunden eingeblendet).
  const hasInactive = visible.some((c) => !c.active);
  body.innerHTML = `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Kunden</caption>
    <thead><tr><th scope="col">Nummer</th><th scope="col">Name</th>${hasInactive ? `<th scope="col">Status</th>` : ""}<th scope="col" class="num">Durchläufe</th><th scope="col">Angelegt</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${visible
      .map(
        (c) => `<tr>
      <td>${window.stackFormat.ident(c.number)}</td>
      <td>${escapeHtml(c.name)}</td>
      ${hasInactive ? `<td>${c.active ? "" : `<span class="badge">✕ im Papierkorb</span>`}</td>` : ""}
      <td class="num">${c.runCount}</td>
      <td>${fmtDay(c.createdAt)}</td>
      <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${c.name}`) : ""}<div data-row-actions hidden>
        <button type="button" class="cust-runs" data-id="${c.id}">Durchläufe anzeigen</button>
        <button type="button" class="cust-rename" data-perm="customers.bearbeiten" data-id="${c.id}">Umbenennen</button>
        ${c.centralId ? `<a href="${escapeHtml(window.stack.url("customers") + "#/kunden/" + c.centralId)}">Im Kundenstamm öffnen</a>` : ""}
        ${c.active ? `<button type="button" class="btn-danger cust-delete" data-perm="customers.deaktivieren" data-id="${c.id}">Löschen</button>` : ""}
      </div></td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
  body.querySelectorAll(".cust-runs").forEach((b) =>
    b.addEventListener("click", () => {
      runsFilter = { ...emptyRunsFilter(), customerId: b.dataset.id };
      navigate("#/runs");
    })
  );
  body.querySelectorAll(".cust-rename").forEach((b) => b.addEventListener("click", () => openRenameCustomerDialog(customersCache.find((c) => String(c.id) === b.dataset.id))));
  body.querySelectorAll(".cust-delete").forEach((b) =>
    b.addEventListener("click", async () => {
      const c = customersCache.find((x) => String(x.id) === b.dataset.id);
      const msg = c.runCount
        ? `Kunde „${c.name}“ löschen? ${c.runCount} Durchläufe bleiben erhalten, aber verschwinden aus Listen und Kennzahlen — der Kunde landet danach im ganzen Stack im Papierkorb (30 Tage, dann endgültig).`
        : `Kunde „${c.name}“ löschen? Er landet danach im ganzen Stack im Papierkorb (30 Tage, dann endgültig).`;
      if (!(await stackDialog.confirm(msg, { confirmLabel: "Löschen", danger: true }))) return;
      try {
        await api(`/api/customers/${c.id}`, { method: "DELETE" });
        renderCustomers();
      } catch (err) {
        stackDialog.fieldError(view, err.message);
      }
    })
  );
}

function openRenameCustomerDialog(c) {
  const overlay = stackDialog.open(`
    <h2>Kunde umbenennen</h2>
    <form id="rename-form" novalidate>
      ${field(`<label for="rn-name">Name *</label>`, `<input id="rn-name" required maxlength="120" value="${escapeHtml(c.name)}">`)}
      <p id="rn-error" class="form-error field-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rn-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#rn-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#rename-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    // Formular ist novalidate: leere Pflichtfelder hier melden, am Feld (dialog.js, invalid-Ereignis).
    if (!ev.target.reportValidity()) return;
    stackDialog.clearFieldError(overlay);
    try {
      await api(`/api/customers/${c.id}`, { method: "PUT", body: { name: overlay.querySelector("#rn-name").value } });
      overlay.close();
      renderCustomers();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message, overlay.querySelector("#rn-name"));
    }
  });
}

// --- Automatisierung: Zeitpläne (Durchläufe automatisch starten) und Regeln Kategorie → Vorlage ---
const INTERVAL_UI = { woechentlich: "Wöchentlich", monatlich: "Monatlich", quartal: "Quartalsweise", jaehrlich: "Jährlich" };
const WEEKDAY_UI = { 1: "Montag", 2: "Dienstag", 3: "Mittwoch", 4: "Donnerstag", 5: "Freitag", 6: "Samstag", 7: "Sonntag" };
const MONTH_UI = { 1: "Januar", 2: "Februar", 3: "März", 4: "April", 5: "Mai", 6: "Juni", 7: "Juli", 8: "August", 9: "September", 10: "Oktober", 11: "November", 12: "Dezember" };

function scheduleTableHtml(schedules, { showTemplate } = {}) {
  if (schedules.length === 0) return `<p class="muted">${showTemplate ? "Kein Zeitplan angelegt." : "Kein Zeitplan — dieser Durchlauf wird nur von Hand gestartet."}</p>`;
  return `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Zeitpläne</caption>
    <thead><tr>${showTemplate ? `<th scope="col">Vorlage</th>` : ""}<th scope="col">Takt</th><th scope="col">Kunden</th><th scope="col">Zuständig</th><th scope="col">Frist</th><th scope="col">Nächster Termin</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${schedules
      .map(
        (s) => `<tr data-id="${s.id}">
      ${showTemplate ? `<td>${escapeHtml(s.templateName || "—")}${s.templateArchived ? ` <span class="badge">– archiviert</span>` : ""}</td>` : ""}
      <td>${escapeHtml(s.rhythm)}</td>
      <td>${escapeHtml(s.customers.map((c) => c.name).join(", ") || "—")}</td>
      <td>${s.assignee ? `${s.assigneeKind === "group" ? "Gruppe " : ""}${escapeHtml(s.assignee)}` : "—"}</td>
      <td>${s.dueDays} ${s.dueDays === 1 ? "Tag" : "Tage"}${s.skipIfOpen ? `<span class="row-sub">kein Start, solange der vorige offen ist</span>` : ""}</td>
      <td>${fmtDay(s.nextRunAt)}${(s.skipped || []).map((k) => `<span class="row-sub st-text st-warn">! ${escapeHtml(k.customerName)}: Termin ${fmtDay(k.dueAt)} übersprungen — <a href="#/runs/${k.runId}">vorheriger Durchlauf</a> noch offen</span>`).join("")}</td>
      <td>${s.active ? `<span class="st-text st-ok is-quiet">✓ Aktiv</span>` : `<span class="badge">– Pausiert</span>`}</td>
      <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für Zeitplan ${s.rhythm}`) : ""}<div data-row-actions hidden>
        <button type="button" class="sched-edit" data-perm="runbooks.automatik" data-id="${s.id}">Bearbeiten</button>
        <button type="button" class="sched-toggle" data-perm="runbooks.automatik" data-id="${s.id}" data-active="${s.active ? 1 : 0}">${s.active ? "Pausieren" : "Aktivieren"}</button>
        <button type="button" class="btn-danger sched-delete" data-perm="runbooks.automatik" data-id="${s.id}">Löschen</button>
      </div></td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}

// Wired in zwei Kontexten: im Vorlagen-Editor (eine Vorlage, templateId fest) und im Reiter
// "Automatisierung" (Liste "Geplant" über alle Vorlagen, templateId kommt aus jedem Zeitplan
// selbst). `schedules` hält die zuletzt geladenen Zeilen für die Bearbeiten-Dialoge.
function wireScheduleActions(container, schedules, onChanged) {
  container.querySelectorAll(".sched-edit").forEach((b) =>
    b.addEventListener("click", () => {
      const s = schedules.find((x) => x.id === Number(b.dataset.id));
      if (s) openScheduleDialog({ templateId: s.templateId, templateName: s.templateName, existing: s, onSaved: onChanged });
    })
  );
  container.querySelectorAll(".sched-toggle").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await api(`/api/schedules/${b.dataset.id}`, { method: "PATCH", body: { active: b.dataset.active !== "1" } });
        onChanged();
      } catch (err) {
        await stackDialog.error(err.message);
      }
    })
  );
  container.querySelectorAll(".sched-delete").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!(await stackDialog.confirm("Zeitplan löschen? Bereits gestartete Durchläufe bleiben erhalten.", { confirmLabel: "Löschen", danger: true }))) return;
      try {
        await api(`/api/schedules/${b.dataset.id}`, { method: "DELETE" });
        onChanged();
      } catch (err) {
        await stackDialog.error(err.message);
      }
    })
  );
}

// Zeitplan-Abschnitt im Vorlagen-Editor (renderTemplateEditor ruft dies nur für eine gespeicherte
// Vorlage auf — bei "Neue Vorlage" gibt es noch keine templateId, an die sich ein Zeitplan binden
// könnte).
async function loadScheduleSection(tpl) {
  const section = document.getElementById("sched-section");
  if (!section) return;
  let schedules = [];
  try {
    schedules = (await api(`/api/templates/${tpl.id}/schedules`)).schedules;
  } catch {
    section.innerHTML = `<section class="card"><h2>Zeitplan</h2><p class="field-error">Zeitplan konnte nicht geladen werden.</p></section>`;
    return;
  }
  const draw = () => {
    section.innerHTML = `<section class="card">
      <div class="card-head"><h2>Zeitplan</h2><button type="button" class="btn btn-secondary btn-sm" id="sched-add" data-perm="runbooks.automatik">+ Zeitplan</button></div>
      <p class="hint mt-0">Legt automatisch einen Durchlauf an — monatlich, wöchentlich, quartalsweise oder jährlich, für eine Auswahl von Kunden.</p>
      ${scheduleTableHtml(schedules)}
    </section>`;
    document.getElementById("sched-add").addEventListener("click", () =>
      openScheduleDialog({ templateId: tpl.id, templateName: tpl.name, onSaved: reload })
    );
    wireScheduleActions(section, schedules, reload);
  };
  const reload = async () => {
    schedules = (await api(`/api/templates/${tpl.id}/schedules`)).schedules;
    draw();
  };
  draw();
}

function ruleTableHtml(rules) {
  if (rules.length === 0) return `<p class="muted">Noch keine Regel. Eine Regel schlägt im Service Desk bei passender Kategorie an, einen Durchlauf zu starten.</p>`;
  return `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Regeln Ticket-Kategorie → Vorlage</caption>
    <thead><tr><th scope="col">Ticket-Kategorie</th><th scope="col">Vorlage</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${rules
      .map(
        (r) => `<tr data-id="${r.id}">
      <td>${escapeHtml(r.category)}</td>
      <td>${escapeHtml(r.templateName || "—")}${r.templateArchived ? ` <span class="badge">– archiviert</span>` : ""}</td>
      <td>${r.active ? `<span class="st-text st-ok is-quiet">✓ Aktiv</span>` : `<span class="badge">– Aus</span>`}</td>
      <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für Regel ${r.category}`) : ""}<div data-row-actions hidden>
        <button type="button" class="rule-toggle" data-perm="runbooks.automatik" data-id="${r.id}" data-active="${r.active ? 1 : 0}">${r.active ? "Deaktivieren" : "Aktivieren"}</button>
        <button type="button" class="btn-danger rule-delete" data-perm="runbooks.automatik" data-id="${r.id}">Löschen</button>
      </div></td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}

// --- Regel „Neuer Kunde → Vorlage“ (2026-09-29) ------------------------------------------------------
// Zeilen nach Playbook 7a: der Vorlagenname öffnet den Bearbeiten-Dialog (.row-link), alles Weitere
// steht im Zeilenmenü (Rechtsklick/„⋯“, shared/row-menu.js).
function customerRuleTableHtml(rules) {
  if (rules.length === 0) return `<p class="muted">Noch keine Regel. Ohne Regel startet bei einem neuen Kunden nichts von selbst.</p>`;
  return `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Regeln bei neuem Kunden</caption>
    <thead><tr><th scope="col">Vorlage</th><th scope="col">Zuständig</th><th scope="col" class="num">Frist</th><th scope="col" class="num">Gestartet</th><th scope="col" class="num">Offen</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${rules
      .map(
        (r) => `<tr data-id="${r.id}" data-row-menu="">
      <td><button type="button" class="row-link cr-open" data-id="${r.id}">${escapeHtml(r.templateName || "—")}</button>${r.templateArchived ? ` <span class="badge">– archiviert, startet nicht</span>` : ""}</td>
      <td>${r.assignee ? `${r.assigneeKind === "group" ? "Gruppe " : ""}${escapeHtml(r.assignee)}` : "—"}</td>
      <td class="num">${r.dueDays} ${r.dueDays === 1 ? "Tag" : "Tage"}</td>
      <td class="num">${r.startedCount ?? 0}</td>
      <td class="num">${r.openCount ? `<a href="#/runs" class="cr-open-runs" title="Offene Durchläufe aus dieser Automatik zeigen">${r.openCount}</a>` : "0"}</td>
      <td>${r.active ? `<span class="st-text st-ok is-quiet">✓ Aktiv</span>` : `<span class="badge">– Aus</span>`}</td>
      <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für Regel ${r.templateName || r.id}`) : ""}<div data-row-actions hidden>
        <button type="button" class="cr-edit" data-perm="runbooks.automatik" data-id="${r.id}">Bearbeiten</button>
        <button type="button" class="cr-toggle" data-perm="runbooks.automatik" data-id="${r.id}" data-active="${r.active ? 1 : 0}">${r.active ? "Deaktivieren" : "Aktivieren"}</button>
        <button type="button" class="btn-danger cr-delete" data-perm="runbooks.automatik" data-id="${r.id}">Löschen</button>
      </div></td>
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}

function wireCustomerRuleActions(container, rules, onChanged) {
  const byId = (id) => rules.find((r) => String(r.id) === String(id));
  container.querySelectorAll(".cr-open, .cr-edit").forEach((b) =>
    b.addEventListener("click", () => openCustomerRuleDialog({ existing: byId(b.dataset.id), onSaved: onChanged }))
  );
  container.querySelectorAll(".cr-open-runs").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      runsFilter = { ...emptyRunsFilter(), status: "aktiv", source: "new_customer" };
      navigate("#/runs");
    })
  );
  container.querySelectorAll(".cr-toggle").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await api(`/api/customer-rules/${b.dataset.id}`, { method: "PATCH", body: { active: b.dataset.active !== "1" } });
        onChanged();
      } catch (err) {
        await stackDialog.error(err.message);
      }
    })
  );
  container.querySelectorAll(".cr-delete").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!(await stackDialog.confirm("Regel „Neuer Kunde“ löschen? Bereits gestartete Durchläufe bleiben erhalten."))) return;
      try {
        await api(`/api/customer-rules/${b.dataset.id}`, { method: "DELETE" });
        onChanged();
      } catch (err) {
        await stackDialog.error(err.message);
      }
    })
  );
}

async function openCustomerRuleDialog({ existing, onSaved } = {}) {
  await Promise.all([loadTemplates(false), loadUsers()]);
  const kind = existing ? existing.assigneeKind : "user";
  const overlay = stackDialog.open(`
    <h2>${existing ? "Regel bei neuem Kunden bearbeiten" : "Regel bei neuem Kunden anlegen"}</h2>
    <form id="cr-form" novalidate>
      ${field(`<label for="cr-template">Vorlage *</label>`, `<select id="cr-template" required>${selectOptions(templatesCache.map((t) => ({ value: t.id, label: t.name })), existing ? existing.templateId : "")}</select>`)}
      <div class="field-row">
        ${field(`<label for="cr-kind">Zuständig</label>`, `<select id="cr-kind">${selectOptions([{ value: "user", label: "Person" }, { value: "group", label: "Gruppe" }], kind)}</select>`)}
        <div class="field" id="cr-assignee-user-wrap" ${kind === "group" ? "hidden" : ""}>
          <label for="cr-assignee-user">Person</label>
          <select id="cr-assignee-user">${assigneeOptions(existing && existing.assigneeKind !== "group" ? existing.assignee : "")}</select>
        </div>
        <div class="field" id="cr-assignee-group-wrap" ${kind === "group" ? "" : "hidden"}>
          <label for="cr-assignee-group">Gruppe</label>
          <input id="cr-assignee-group" maxlength="120" placeholder="z. B. tool-runbooks" value="${existing && existing.assigneeKind === "group" ? escapeHtml(existing.assignee) : ""}">
        </div>
      </div>
      ${field(`<label for="cr-due-days">Frist (Tage nach dem Anlegen des Kunden) *</label>`, `<input id="cr-due-days" type="number" min="1" max="365" required value="${existing ? existing.dueDays : 14}">`)}
      <p class="hint">Der Durchlauf heißt „Vorlage – Kundenname“ und bleibt beim Kunden als offen sichtbar, bis er erledigt ist. Die Zuständigen bekommen eine Benachrichtigung.</p>
      <p id="cr-error" class="form-error field-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="cr-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>
  `);
  overlay.querySelector("#cr-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#cr-kind").addEventListener("change", (e) => {
    const isGroup = e.target.value === "group";
    overlay.querySelector("#cr-assignee-user-wrap").hidden = isGroup;
    overlay.querySelector("#cr-assignee-group-wrap").hidden = !isGroup;
  });
  overlay.querySelector("#cr-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    // Formular ist novalidate: leere Pflichtfelder hier melden, am Feld (dialog.js, invalid-Ereignis).
    if (!ev.target.reportValidity()) return;
    stackDialog.clearFieldError(overlay);
    const kindValue = overlay.querySelector("#cr-kind").value;
    const body = {
      templateId: Number(overlay.querySelector("#cr-template").value),
      assigneeKind: kindValue,
      assignee: kindValue === "group" ? overlay.querySelector("#cr-assignee-group").value : overlay.querySelector("#cr-assignee-user").value,
      dueDays: Number(overlay.querySelector("#cr-due-days").value),
    };
    // Validierung als eigener Schritt vor dem Speichern (der Server prüft ebenso).
    if (!body.templateId) return stackDialog.fieldError(overlay, "Vorlage erforderlich.", overlay.querySelector("#cr-template"));
    if (!Number.isInteger(body.dueDays) || body.dueDays < 1 || body.dueDays > 365) return stackDialog.fieldError(overlay, "Frist: ganze Zahl von 1 bis 365 Tagen.", overlay.querySelector("#cr-due-days"));
    try {
      if (existing) await api(`/api/customer-rules/${existing.id}`, { method: "PATCH", body });
      else await api("/api/customer-rules", { method: "POST", body });
      overlay.close();
      onSaved?.();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

async function renderAutomation() {
  const gen = renderGen;
  const [schedData, ruleData, customerRuleData] = await Promise.all([api("/api/schedules"), api("/api/rules"), api("/api/customer-rules"), loadTemplates(false)]);
  if (isStale(gen)) return;
  view.innerHTML = `
    <section class="card">
      <div class="card-head"><h2>Geplant</h2></div>
      <p class="hint mt-0">Automatisch gestartete Durchläufe je Vorlage, mit dem nächsten Termin. Zum Ändern der Schrittliste selbst zur Vorlage wechseln.</p>
      <div id="auto-schedules-body">${scheduleTableHtml(schedData.schedules, { showTemplate: true })}</div>
    </section>
    <section class="card mt-5">
      <div class="card-head"><h2>Bei neuem Kunden</h2><button type="button" class="btn btn-secondary btn-sm" id="auto-add-customer-rule" data-perm="runbooks.automatik" ${templatesCache.length === 0 ? "disabled" : ""}>+ Regel für neue Kunden</button></div>
      <p class="hint mt-0">Sobald ein Kunde neu angelegt ist, startet automatisch ein Durchlauf dieser Vorlage (z. B. Neukunden-Onboarding). Er steht beim Kunden in der Kundenakte und in „Heute“ als offen, bis er erledigt ist. Bestandskunden bekommen nichts nachträglich.</p>
      <div id="auto-customer-rules-body">${customerRuleTableHtml(customerRuleData.rules)}</div>
    </section>
    <section class="card mt-5">
      <div class="card-head"><h2>Regeln: Ticket-Kategorie → Vorlage</h2><button type="button" class="btn btn-secondary btn-sm" id="auto-add-rule" data-perm="runbooks.automatik" ${templatesCache.length === 0 ? "disabled" : ""}>+ Regel für Kategorie</button></div>
      <p class="hint mt-0">Passt die Kategorie eines Tickets, schlägt ${escapeHtml(window.stack.appName("tickets"))} in der Ticketakte vor, diese Vorlage zu starten — nie von selbst, erst auf Klick.</p>
      <div id="auto-rules-body">${ruleTableHtml(ruleData.rules)}</div>
    </section>
    ${can("runbooks.protokoll") ? `<section class="card mt-5">
      <h2>Protokoll</h2>
      <p class="hint mt-0">Wer hat Zeitpläne, Regeln und Vorlagen wann geändert — neueste zuerst.</p>
      <div id="auto-log-body">${stackText.loadingHtml()}</div>
    </section>` : ""}
  `;
  loadAutomationLog();
  const reloadSchedules = async () => {
    const data = await api("/api/schedules");
    const body = document.getElementById("auto-schedules-body");
    body.innerHTML = scheduleTableHtml(data.schedules, { showTemplate: true });
    wireScheduleActions(body, data.schedules, reloadSchedules);
    loadAutomationLog();
  };
  const reloadRules = async () => {
    const data = await api("/api/rules");
    const body = document.getElementById("auto-rules-body");
    body.innerHTML = ruleTableHtml(data.rules);
    wireRuleActions(body, data.rules, reloadRules);
    loadAutomationLog();
  };
  wireScheduleActions(document.getElementById("auto-schedules-body"), schedData.schedules, reloadSchedules);
  wireRuleActions(document.getElementById("auto-rules-body"), ruleData.rules, reloadRules);
  const reloadCustomerRules = async () => {
    const data = await api("/api/customer-rules");
    const body = document.getElementById("auto-customer-rules-body");
    body.innerHTML = customerRuleTableHtml(data.rules);
    wireCustomerRuleActions(body, data.rules, reloadCustomerRules);
    loadAutomationLog();
  };
  wireCustomerRuleActions(document.getElementById("auto-customer-rules-body"), customerRuleData.rules, reloadCustomerRules);
  setHeaderAction({ label: "Zeitplan anlegen", perm: "runbooks.automatik", disabled: templatesCache.length === 0, onClick: () => openScheduleDialog({ onSaved: reloadSchedules }) });
  document.getElementById("auto-add-rule").addEventListener("click", () => openRuleDialog({ onSaved: reloadRules }));
  document.getElementById("auto-add-customer-rule").addEventListener("click", () => openCustomerRuleDialog({ onSaved: reloadCustomerRules }));
}

const AUDIT_ENTITY_LABELS = { template: "Vorlage", schedule: "Zeitplan", rule: "Regel", customer_rule: "Regel „Neuer Kunde“" };
const AUDIT_ACTION_LABELS = {
  template_updated: "geändert", template_archived: "archiviert", template_restored: "wiederhergestellt",
  schedule_created: "angelegt", schedule_updated: "geändert", schedule_deleted: "gelöscht",
  rule_created: "angelegt", rule_enabled: "aktiviert", rule_disabled: "deaktiviert", rule_deleted: "gelöscht",
  customer_rule_created: "angelegt", customer_rule_updated: "geändert", customer_rule_enabled: "aktiviert",
  customer_rule_disabled: "deaktiviert", customer_rule_deleted: "gelöscht",
};
// „Vorlage „Onboarding“ archiviert“ statt „Vorlage #6 archiviert“; ohne Namen (gelöscht) bleibt die Nummer.
function auditSubject(e) {
  const kind = AUDIT_ENTITY_LABELS[e.entity] || e.entity;
  if (!e.entityName) return `${kind} #${e.entityId}`;
  return e.entity === "template" ? `${kind} „${e.entityName}“` : `${kind} für „${e.entityName}“`;
}
async function loadAutomationLog() {
  const body = document.getElementById("auto-log-body");
  if (!body) return;
  try {
    const { events } = await api("/api/audit-log?limit=50");
    body.innerHTML = events.length
      ? `<div class="table-wrap"><table class="data-table">
        <caption class="sr-only">Protokoll der Automatisierung</caption>
        <thead><tr><th scope="col">Zeitpunkt</th><th scope="col">Wer</th><th scope="col">Was</th></tr></thead>
        <tbody>${events.map((e) => `<tr><td>${fmtDate(e.at)}</td><td>${escapeHtml(e.actor || "—")}</td><td>${escapeHtml(auditSubject(e))} ${escapeHtml(AUDIT_ACTION_LABELS[e.action] || e.action)}${auditDiffHtml(e)}</td></tr>`).join("")}</tbody>
      </table></div>`
      : `<p class="muted">Noch keine Änderungen protokolliert.</p>`;
  } catch (err) {
    body.innerHTML = `<p class="field-error">Protokoll konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
}

// Vorher/Nachher eines Protokolleintrags als kurze Liste „Feld: alt → neu“.
const AUDIT_FIELD_LABELS = {
  assignee: "Zuständig", dueAt: "Fällig", notes: "Notizen", subject: "Betreff", ticketRef: "Ticket", status: "Status",
  note: "Notiz", proof_url: "Nachweis-Link", skip_reason: "Grund", dueDays: "Frist (Tage)", skipIfOpen: "Stapelschutz",
  active: "Aktiv", customerIds: "Kunden", interval: "Takt", category: "Kategorie", name: "Name", version: "Version",
  templateId: "Vorlage", assigneeKind: "Zuständig (Art)",
};
function auditValue(key, v) {
  if (v == null || v === "") return "—";
  if (key === "dueAt") return fmtDay(v);
  if (typeof v === "boolean") return v ? "ja" : "nein";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "object") return "…";
  return String(v);
}
function auditDiffHtml(e) {
  const before = e.before && typeof e.before === "object" ? e.before : {};
  const after = e.after && typeof e.after === "object" ? e.after : {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => AUDIT_FIELD_LABELS[k] && JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  if (!keys.length) return "";
  return `<ul class="audit-diff">${keys
    .map((k) => `<li>${escapeHtml(AUDIT_FIELD_LABELS[k])}: ${k in before ? `<del>${escapeHtml(auditValue(k, before[k]))}</del> → ` : ""}${k in after ? `<ins>${escapeHtml(auditValue(k, after[k]))}</ins>` : "entfernt"}</li>`)
    .join("")}</ul>`;
}

function wireRuleActions(container, rules, onChanged) {
  container.querySelectorAll(".rule-toggle").forEach((b) =>
    b.addEventListener("click", async () => {
      try {
        await api(`/api/rules/${b.dataset.id}`, { method: "PATCH", body: { active: b.dataset.active !== "1" } });
        onChanged();
      } catch (err) {
        await stackDialog.error(err.message);
      }
    })
  );
  container.querySelectorAll(".rule-delete").forEach((b) =>
    b.addEventListener("click", async () => {
      if (!(await stackDialog.confirm("Regel löschen?", { confirmLabel: "Löschen", danger: true }))) return;
      try {
        await api(`/api/rules/${b.dataset.id}`, { method: "DELETE" });
        onChanged();
      } catch (err) {
        await stackDialog.error(err.message);
      }
    })
  );
}

async function openRuleDialog({ existing, onSaved } = {}) {
  await loadTemplates(false);
  const overlay = stackDialog.open(`
    <h2>${existing ? "Regel bearbeiten" : "Regel anlegen"}</h2>
    <form id="rule-form" novalidate>
      ${field(`<label for="rule-category">Ticket-Kategorie *</label>`, `<input id="rule-category" required maxlength="60" value="${escapeHtml(existing ? existing.category : "")}" placeholder="z. B. Neuer Mitarbeiter">`)}
      ${field(`<label for="rule-template">Vorlage *</label>`, `<select id="rule-template" required>${selectOptions(templatesCache.map((t) => ({ value: t.id, label: t.name })), existing ? existing.templateId : "")}</select>`)}
      <p id="rule-error" class="form-error field-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rule-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>
  `);
  overlay.querySelector("#rule-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#rule-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    // Formular ist novalidate: leere Pflichtfelder hier melden, am Feld (dialog.js, invalid-Ereignis).
    if (!ev.target.reportValidity()) return;
    stackDialog.clearFieldError(overlay);
    const body = { category: overlay.querySelector("#rule-category").value, templateId: Number(overlay.querySelector("#rule-template").value) };
    try {
      if (existing) await api(`/api/rules/${existing.id}`, { method: "PATCH", body });
      else await api("/api/rules", { method: "POST", body });
      overlay.close();
      onSaved?.();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// templateId gesetzt (Aufruf aus dem Vorlagen-Editor) = Vorlage fest, sonst wählt der Dialog selbst
// eine aktive Vorlage aus (Aufruf aus dem Reiter "Automatisierung").
async function openScheduleDialog({ templateId, templateName, existing, onSaved } = {}) {
  await Promise.all([loadCustomers(), loadUsers()]);
  if (!templateId) await loadTemplates(false);
  const interval = existing ? existing.interval : "monatlich";
  const kind = existing ? existing.assigneeKind : "user";
  const overlay = stackDialog.open(
    `
    <h2>${existing ? "Zeitplan bearbeiten" : "Zeitplan anlegen"}</h2>
    ${templateName ? `<p class="muted">Vorlage „${escapeHtml(templateName)}“</p>` : ""}
    <form id="sched-form" novalidate>
      ${templateId ? `<input type="hidden" id="sd-template" value="${templateId}">` : field(`<label for="sd-template">Vorlage *</label>`, `<select id="sd-template" required>${selectOptions(templatesCache.map((t) => ({ value: t.id, label: t.name })), existing ? existing.templateId : "")}</select>`)}
      ${field(`<label for="sd-interval">Takt *</label>`, `<select id="sd-interval" required>${selectOptions(Object.entries(INTERVAL_UI).map(([value, label]) => ({ value, label })), interval)}</select>`)}
      <div class="field-row" id="sd-weekday-row" ${interval === "woechentlich" ? "" : "hidden"}>
        ${field(`<label for="sd-weekday">Wochentag *</label>`, `<select id="sd-weekday">${selectOptions(Object.entries(WEEKDAY_UI).map(([value, label]) => ({ value, label })), existing ? existing.weekday : 1)}</select>`)}
      </div>
      <div class="field-row" id="sd-day-row" ${interval === "woechentlich" ? "hidden" : ""}>
        ${field(`<label for="sd-day">Tag im Monat *</label>`, `<input id="sd-day" type="number" min="1" max="31" value="${existing && existing.dayOfMonth ? existing.dayOfMonth : 1}">`)}
        <div class="field" id="sd-month-wrap" ${interval === "jaehrlich" ? "" : "hidden"}>
          <label for="sd-month">Monat *</label>
          <select id="sd-month">${selectOptions(Object.entries(MONTH_UI).map(([value, label]) => ({ value, label })), existing ? existing.month : 1)}</select>
        </div>
      </div>
      <div class="field-row">
        ${field(`<label for="sd-kind">Zuständig</label>`, `<select id="sd-kind">${selectOptions([{ value: "user", label: "Person" }, { value: "group", label: "Gruppe" }], kind)}</select>`)}
        <div class="field" id="sd-assignee-user-wrap" ${kind === "group" ? "hidden" : ""}>
          <label for="sd-assignee-user">Person</label>
          <select id="sd-assignee-user">${assigneeOptions(existing && existing.assigneeKind !== "group" ? existing.assignee : "")}</select>
        </div>
        <div class="field" id="sd-assignee-group-wrap" ${kind === "group" ? "" : "hidden"}>
          <label for="sd-assignee-group">Gruppe</label>
          <input id="sd-assignee-group" maxlength="120" placeholder="z. B. tool-runbooks" value="${existing && existing.assigneeKind === "group" ? escapeHtml(existing.assignee) : ""}">
        </div>
      </div>
      <div class="field-row">
        ${field(`<label for="sd-due-days">Frist je Durchlauf (Tage) *</label>`, `<input id="sd-due-days" type="number" min="1" max="365" required value="${existing && existing.dueDays ? existing.dueDays : 7}" aria-describedby="sd-due-hint">`)}
      </div>
      <p class="hint" id="sd-due-hint">Ein gestarteter Durchlauf ist so viele Tage nach dem Termin fällig und wird danach als überfällig gemeldet.</p>
      <label class="switch-line"><input type="checkbox" role="switch" id="sd-skip-open" ${!existing || existing.skipIfOpen ? "checked" : ""}> Nicht starten, solange der vorige Durchlauf desselben Kunden offen ist</label>
      <fieldset class="field-group">
        <legend>Kunden *</legend>
        <div class="pick-checks">
          ${activeCustomers().map((c) => `<label class="check"><input type="checkbox" name="sd-customer" value="${c.id}" ${existing && existing.customerIds.includes(c.id) ? "checked" : ""}> ${escapeHtml(c.name)}</label>`).join("") || `<p class="muted">Keine aktiven Kunden.</p>`}
        </div>
      </fieldset>
      <p id="sd-error" class="form-error field-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="sd-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>
  `
    // kein { wide: true } mehr: die acht Felder lösen form.form-grid selbst aus (shared/form-layout.js),
    // das Dialoge bis 960px breit macht — is-wide (640px) würde das wieder einfangen.
  );
  overlay.querySelector("#sd-cancel").addEventListener("click", () => overlay.close());
  // Ausgeblendete Felder zusätzlich disabled: reportValidity() prüft sie dann nicht. Sonst blockierte
  // ein Tag „40“ im versteckten „Tag im Monat“ den Wochen-Takt, und die Meldung stünde unsichtbar.
  const syncIntervalRows = (value) => {
    const weekly = value === "woechentlich";
    const yearly = value === "jaehrlich";
    overlay.querySelector("#sd-weekday-row").hidden = !weekly;
    overlay.querySelector("#sd-weekday").disabled = !weekly;
    overlay.querySelector("#sd-day-row").hidden = weekly;
    overlay.querySelector("#sd-day").disabled = weekly;
    overlay.querySelector("#sd-month-wrap").hidden = !yearly;
    overlay.querySelector("#sd-month").disabled = !yearly;
  };
  syncIntervalRows(overlay.querySelector("#sd-interval").value);
  overlay.querySelector("#sd-interval").addEventListener("change", (e) => syncIntervalRows(e.target.value));
  overlay.querySelector("#sd-kind").addEventListener("change", (e) => {
    const isGroup = e.target.value === "group";
    overlay.querySelector("#sd-assignee-user-wrap").hidden = isGroup;
    overlay.querySelector("#sd-assignee-group-wrap").hidden = !isGroup;
  });
  overlay.querySelector("#sched-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    // Formular ist novalidate: leere Pflichtfelder hier melden, am Feld (dialog.js, invalid-Ereignis).
    if (!ev.target.reportValidity()) return;
    stackDialog.clearFieldError(overlay);
    const intervalValue = overlay.querySelector("#sd-interval").value;
    const kindValue = overlay.querySelector("#sd-kind").value;
    const body = {
      interval: intervalValue,
      weekday: intervalValue === "woechentlich" ? Number(overlay.querySelector("#sd-weekday").value) : undefined,
      dayOfMonth: intervalValue === "woechentlich" ? undefined : Number(overlay.querySelector("#sd-day").value),
      month: intervalValue === "jaehrlich" ? Number(overlay.querySelector("#sd-month").value) : undefined,
      assigneeKind: kindValue,
      assignee: kindValue === "group" ? overlay.querySelector("#sd-assignee-group").value : overlay.querySelector("#sd-assignee-user").value,
      customerIds: [...overlay.querySelectorAll('input[name="sd-customer"]:checked')].map((el) => Number(el.value)),
      dueDays: Number(overlay.querySelector("#sd-due-days").value),
      skipIfOpen: overlay.querySelector("#sd-skip-open").checked,
    };
    const tplId = templateId || Number(overlay.querySelector("#sd-template").value);
    try {
      if (existing) await api(`/api/schedules/${existing.id}`, { method: "PATCH", body });
      else await api(`/api/templates/${tplId}/schedules`, { method: "POST", body });
      overlay.close();
      onSaved?.();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// --- Boot ----------------------------------------------------------------------------------------
// Ein Modullink mit Kunden (https://runbooks.<d>/?customer=<uuid>, von der Shell an jeden Modullink
// gehängt) öffnet die Übersicht — nicht mehr ungefragt „Durchlauf anlegen" (bis 2026-09-29 leitete
// der Start dorthin um, sobald ein Kunde gewählt war). Anlegen gibt es nur per Knopf oder über die
// ausdrückliche Route #/runs/new?customer=<uuid> (Palettenaktion „Runbook starten").
(async function init() {
  wireTabs();
  window.addEventListener("hashchange", render);
  try {
    me = await api("/api/me");
    if (me.isAdmin) document.getElementById("admin-link")?.classList.remove("hidden");
    if (window.stackPerms) window.stackPerms.init(me);
  } catch {}
  render();
})();
