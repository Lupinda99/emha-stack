// customers — Oberfläche des zentralen Kundenstamms. Vanilla JS, kein Build-Schritt, keine
// Inline-Skripte (CSP script-src 'self'). Ansichten: Kundenliste, Kundenakte (#/kunden/:id),
// Import/Export, Papierkorb. Die Einstellungen liegen zentral in settings (Reiter „Werkzeuge").
const view = document.getElementById("view");
let me = { username: "", name: "", email: "", isAdmin: false, permissions: [], brandName: "" };
// Recht aus den Rollen der Einstellungen (Server: lib/permissions.js, über /api/me). Nur zum
// Ausblenden — entscheiden tut der Server.
function can(key) {
  return me.isAdmin || (Array.isArray(me.permissions) && me.permissions.includes(key));
}
let meta = { statuses: ["aktiv", "inaktiv", "interessent"], statusLabels: {}, tagColors: ["grau"], industries: [], apps: [], numberPrefix: "K-", trashDays: 30 };
let tagsCache = [];
// Zusatzfelder (Karte „Weitere Angaben" in der Kundenakte). Definitionen kommen von /api/fields
// (Katalog, gepflegt in settings -> Werkzeuge); die Werte je Kunde stehen in c.customFields.
let customFieldDefs = [];
const FIELD_TYPE_LABELS = { text: "Text", multiline: "Mehrzeilig", number: "Zahl", date: "Datum", bool: "Ja/Nein", select: "Auswahl mit Werten", link: "Link" };
const { KPI_TILES, buildKpis, activityItems, cockpitRow, riskItems, withoutRmmItems } = window.customersKpi;
// Fristen-Zentrale (Paket P17 fristen): Tabelle und Kennzahl aus public/fristen.js.
const FRISTEN = window.customersFristen;
let fristenKpiTile = null;

// textContent/innerHTML escaped nur & < > — Anführungszeichen bleiben stehen. Die Formularfelder
// setzen Fremddaten aber in value="…", wo ein " aus dem Attribut ausbräche; deshalb hier beide.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function fmtDate(ts) {
  return window.stackFormat.dateTime(ts);
}
function fmtDay(ts) {
  return window.stackFormat.date(ts);
}
// Fälligkeitsdatum des endgültigen Löschens: deletedAt + Papierkorb-Frist. Der Kunde selbst kennt
// diesen Termin nicht (er steht nirgends gespeichert) — er ergibt sich aus der Einstellung.
function purgeDueDate(deletedAt) {
  return deletedAt ? deletedAt + meta.trashDays * 24 * 60 * 60 * 1000 : null;
}

async function api(path, opts) {
  let res;
  try {
    res = await fetch(path, {
      method: opts?.method || "GET",
      headers: opts?.body ? { "content-type": opts.contentType || "application/json" } : undefined,
      body: opts?.body ? (typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body)) : undefined,
    });
  } catch (e) {
    throw new Error(friendlyFetchError(e));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = friendlyFetchError.httpError(res, data);
    err.existing = data.existing;
    throw err;
  }
  return data;
}

// --- Icons (Inline-SVG im Stil der übrigen Apps, nie Emoji) --------------------------------------
const PLUS_ICON = stackIcon("plus");
const DOWNLOAD_ICON = stackIcon("download");
const MERGE_ICON = stackIcon("merge");
const EXTERNAL_ICON = stackIcon("external", 14);
const MORE_ICON = stackIcon("more");

// --- Etiketten ------------------------------------------------------------------------------------
// Status nie nur über Farbe: jedes Etikett trägt Zeichen UND Wort.
const STATUS_LABELS = { aktiv: "Aktiv", inaktiv: "Inaktiv", interessent: "Interessent" };
const STATUS_BADGE = { aktiv: "st-ok", inaktiv: "", interessent: "badge-info" };
// Schwere aus den Modul-Antworten (kpi.js: "danger"/"warn") → Stufe der Zustandsleiter.
const TONE_STATE = { danger: "st-crit", crit: "st-crit", warn: "st-warn", ok: "st-ok", info: "badge-info" };
// Kundenportal (Ausbau, Review 2026-09-24): Zugriffsumfang je Ansprechpartner.
const PORTAL_ACCESS_LABELS = { none: "kein Zugang", own: "eigene Tickets", all: "alle Tickets" };
const STATUS_SIGN = { aktiv: "✓", inaktiv: "–", interessent: "•" };

function statusBadge(status) {
  if (status === "aktiv") return okText(STATUS_LABELS.aktiv);
  return `<span class="badge ${STATUS_BADGE[status] || ""}">${STATUS_SIGN[status] || ""} ${escapeHtml(STATUS_LABELS[status] || status)}</span>`;
}
function tagColor(name) {
  const t = tagsCache.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
  return t ? t.color || "grau" : "grau";
}
function tagChips(tags) {
  if (!tags || !tags.length) return '<span class="is-empty">—</span>';
  return `<span class="chips">${tags.map((t) => `<span class="chip tag-${escapeHtml(tagColor(t))}">${escapeHtml(t)}</span>`).join("")}</span>`;
}
function field(labelHtml, controlHtml, extra = "") {
  return `<div class="field">${labelHtml}${controlHtml}${extra}</div>`;
}

// CSV-Datei: die Ablage .drop-zone aus shared/tokens.css statt des rohen Dateifelds. Das echte Feld sitzt
// unsichtbar (.sr-only) in der Fläche; ein abgelegte Datei geht denselben change-Weg wie die Auswahl, der
// Dateiname steht danach als Text in der Fläche. Verdrahten mit wireCsvDrop(scope).
function csvDropHtml(inputId) {
  return `<div class="field"><span class="field-label">CSV-Datei <span aria-hidden="true">*</span></span>
    <label for="${inputId}" class="drop-zone drop-zone-sm" data-csv-drop><span data-drop-text>CSV-Datei hierher ziehen oder hier klicken</span><input type="file" id="${inputId}" accept=".csv,text/csv" class="sr-only" required></label></div>`;
}
function wireCsvDrop(scope) {
  const zone = scope.querySelector("[data-csv-drop]");
  if (!zone) return;
  const input = zone.querySelector("input[type=file]");
  const text = zone.querySelector("[data-drop-text]");
  const idle = text.textContent;
  for (const t of ["dragenter", "dragover"]) zone.addEventListener(t, (ev) => { ev.preventDefault(); zone.classList.add("drag-over"); });
  for (const t of ["dragleave", "drop"]) zone.addEventListener(t, (ev) => { ev.preventDefault(); zone.classList.remove("drag-over"); });
  zone.addEventListener("drop", (ev) => {
    const files = ev.dataTransfer && ev.dataTransfer.files;
    if (!files || !files.length) return;
    try {
      const dt = new DataTransfer();
      dt.items.add(files[0]);
      input.files = dt.files;
    } catch { return; }
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  input.addEventListener("change", () => {
    const file = input.files && input.files[0];
    text.textContent = file ? `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB) — andere Datei: hierher ziehen oder klicken` : idle;
  });
}

// --- Dialoge ---------------------------------------------------------------------------------------
// Dialoge und Rückfragen kommen aus shared/dialog.js (stackDialog.open/confirm/fieldError): Fokusfalle,
// Esc, Klick daneben, Fokusrückgabe und aria-Beschriftung sind dort eingebaut.
// Bestätigung mit zerstörerischem Knopf (Löschen, Entfernen, Deaktivieren …).
function confirmDelete(message, confirmLabel = "Löschen") {
  return stackDialog.confirm(message, { confirmLabel, danger: true });
}

// --- Routing --------------------------------------------------------------------------------------
// Keine Reiterleiste mehr: die Kundenliste ist die Startansicht; Abgleich, Import/Export und
// Papierkorb sind seltene Seiten im Mehr-Menü (Vertrag Übersicht-Runde, Abschnitt 4). Ihre Hash-Adressen
// bleiben gültig — Lesezeichen und Verweise aus anderen Apps laufen weiter.
// Die Einstellungen (Nummernkreis, Papierkorb-Frist, Tags) leben seit 2026-09-23 zentral in der
// App settings, Reiter „Werkzeuge"; die alte Adresse #/einstellungen leitet dorthin weiter.
const TABS = ["kunden", "abgleich", "import", "einstellungen", "papierkorb"];
// Wer nicht importieren darf, sieht „Export“: der Name nennt nur, was das Konto kann.
const importPageTitle = () => (can("customers.import") ? "Import/Export" : "Export");
const PAGE_TITLES = { abgleich: "Abgleich", get import() { return importPageTitle(); }, papierkorb: "Papierkorb" };

function settingsHref(section = "werkzeuge") {
  const base = appUrl("settings");
  return base ? `${base}/#/${section}` : null;
}
let activeTab = "kunden";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseHash() {
  const h = location.hash.replace(/^#\/?/, "").split("?")[0];
  const [tab, id] = h.split("/");
  // unknown: eine Adresse „#/irgendwas“, die es nicht gibt (Tippfehler, altes Lesezeichen) — Sprungmarken wie
  // „#main“ zählen nicht.
  return { tab: TABS.includes(tab) ? tab : "kunden", id: id || null, unknown: Boolean(tab) && !TABS.includes(tab) && location.hash.startsWith("#/") };
}

// Deep-Link-Konvention der Console: `?customer=<centralId>` (uuid) führt in die Kundenakte.
// Der Parameter wird EINMAL beim Laden in die bestehende Hash-Route übersetzt und dann aus der
// Adresse entfernt — bliebe er stehen, zöge er jeden späteren Reiterwechsel wieder in die Akte.
function adoptCustomerParam() {
  const params = new URLSearchParams(location.search);
  const id = params.get("customer");
  if (!id || !UUID_RE.test(id)) return false;
  params.delete("customer");
  const query = params.toString();
  history.replaceState(null, "", `${location.pathname}${query ? "?" + query : ""}#/kunden/${id}`);
  return true;
}
function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}
// --- Ansichtskopf: Brotkrume, H1, Aktionen, genau EIN Mehr-Menü ------------------------------------
// Der Kopf wird je Ansicht neu geschrieben. Knöpfe im Kopf tragen data-action; die Handler liegen
// in headActions und werden per Delegation am Kopf aufgerufen (wireHead), also ohne Neuverdrahten.
let headActions = {};
// Kennungen (Kundennummer, USt-ID, Ticketnummer) einheitlich als .ident (ID-R2, shared/format.js).
function identHtml(value) {
  return window.stackFormat.ident(value);
}
let reconcileOpen = 0;

function listParams() {
  const params = new URLSearchParams();
  for (const k of ["q", "status", "tag", "owner", "group"]) if (filter[k]) params.set(k, filter[k]);
  if (listState.sort !== "name" || listState.dir !== "asc") {
    params.set("sort", listState.sort);
    params.set("dir", listState.dir);
  }
  return params;
}
function filterActive() {
  return Boolean(filter.q || filter.status || filter.tag || filter.owner || filter.group);
}
function exportHref() {
  const params = listParams().toString();
  return `/api/export.csv${params ? `?${params}` : ""}`;
}
function reconcileHint() {
  return reconcileOpen ? `${reconcileOpen} ${reconcileOpen === 1 ? "offener Befund" : "offene Befunde"}` : "keine offenen Befunde";
}

function menuItemHtml(item) {
  const hint = item.hint ? `<span class="menu-hint"${item.hintId ? ` id="${item.hintId}"` : ""}>${escapeHtml(item.hint)}</span>` : "";
  const cls = `menu-item${item.danger ? " is-danger" : ""}`;
  const current = item.current ? ' aria-current="page"' : "";
  const id = item.id ? ` id="${item.id}"` : "";
  if (item.href) {
    return `<a class="${cls}" role="menuitem"${id} href="${escapeHtml(item.href)}"${item.download ? " download" : ""}${current}>${escapeHtml(item.text)}${hint}</a>`;
  }
  return `<button type="button" class="${cls}" role="menuitem"${id} data-action="${escapeHtml(item.action)}">${escapeHtml(item.text)}${hint}</button>`;
}

// `extraGroups` stehen oben (z. B. „Dieser Kunde" in der Kundenakte), darunter immer dieselben
// Einträge des Moduls. Der CSV-Export folgt dem aktuellen Filter der Liste.
function moreMenuHtml(extraGroups = [], manage = []) {
  const page = activeTab;
  const groups = [
    ...extraGroups,
    { label: "Daten", items: [
      { href: "#/import", text: importPageTitle(), hint: can("customers.import") ? "CSV einlesen, Vorlage, Export" : "Kundenliste und Ansprechpartner als CSV", current: page === "import" },
      { href: exportHref(), download: true, id: "more-export", text: "Kundenliste als CSV", hint: filterActive() ? "mit aktuellem Filter" : "alle aktiven Kunden", hintId: "more-export-hint" },
    ] },
    { label: "Verwaltung", items: [
      ...manage,
      ...(reconcileShown() ? [{ href: "#/abgleich", text: "Abgleich", hint: reconcileHint(), hintId: "more-abgleich-hint", current: page === "abgleich" }] : []),
      // Nur Administratoren: der Reiter „Werkzeuge" in settings ist ihnen vorbehalten.
      ...(me.isAdmin && settingsHref() ? [{ href: settingsHref("kundenstamm"), text: "Einstellungen", hint: "zentral: Nummernkreis, Papierkorb-Frist, Tags" }] : []),
      // Wie serverseitig: wiederherstellen dürfen Kunden „deaktivieren“ und Ansprechpartner „Kontakte“ (lib/permissions.js),
      // endgültig löschen nur Admins. Wer nichts davon darf, findet dort nichts zu tun (die Adresse #/papierkorb bleibt lesbar).
      ...(can("customers.deaktivieren") || can("customers.kontakte") ? [{ href: "#/papierkorb", text: "Papierkorb", current: page === "papierkorb" }] : []),
    ] },
  ];
  const body = groups
    .filter((g) => g.items.length)
    .map((g, i) => `${i ? '<div class="menu-sep" role="separator"></div>' : ""}<div class="menu-label" role="presentation">${escapeHtml(g.label)}</div>${g.items.map(menuItemHtml).join("")}`)
    .join("");
  return `<div class="more-menu">
      <button type="button" class="btn btn-secondary" id="more-btn" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="more-menu-list">${MORE_ICON} Mehr<span class="more-count" id="more-count"${reconcileOpen ? "" : " hidden"}>${reconcileOpen ? `${reconcileOpen} ${reconcileOpen === 1 ? "Befund" : "Befunde"}` : ""}</span></button>
      <div class="menu more-menu-list" id="more-menu-list" role="menu" aria-label="Weitere Funktionen" hidden>${body}</div>
    </div>`;
}

// opts: title, crumb (Text hinter „Kunden /"), metaHtml (neben dem H1), primary/secondary
// (fertiges Knopf-HTML mit data-action), groups (zusätzliche Mehr-Menü-Gruppen), actions (Handler).
function renderHead({ title, crumb = "", crumbHtml = "", lead = "", metaHtml = "", primary = "", secondary = "", groups = [], manage = [], actions = {} }) {
  const head = document.getElementById("view-head");
  if (!head) return;
  headActions = actions;
  head.innerHTML = `
    <div class="view-title">
      ${crumb || crumbHtml ? `<p class="crumb"><a href="#/kunden">Kunden</a> <span aria-hidden="true">/</span> ${crumbHtml || escapeHtml(crumb)}</p>` : ""}
      <div class="title-line"><h1 id="view-title">${escapeHtml(title)}</h1>${metaHtml}</div>
      ${lead ? `<p>${escapeHtml(lead)}</p>` : ""}
    </div>
    <div class="view-header-actions no-print">${secondary}${primary}${moreMenuHtml(groups, manage)}</div>`;
  updateReconcileCount(reconcileOpen);
  // Marke am Ende, wie know/handbuch.js es vormacht -- nicht hart codiert (window.stack.name).
  const brand = (window.stack && window.stack.name) || "";
  document.title = [title === "Kunden" ? null : title, "Kunden", brand].filter(Boolean).join(" · ");
}

function wireHead() {
  const head = document.getElementById("view-head");
  head.addEventListener("click", (e) => {
    const el = e.target.closest("[data-action]");
    if (!el || !head.contains(el)) return;
    const handler = headActions[el.dataset.action];
    if (!handler) return;
    // Aus dem Menü heraus: Fokus auf den Mehr-Knopf, damit ein Dialog ihn beim Schließen
    // zurückbekommt (der Menüeintrag selbst ist dann schon verborgen).
    if (el.closest(".more-menu-list")) document.getElementById("more-btn")?.focus();
    handler();
  });
}

async function loadTags() {
  try {
    tagsCache = (await api("/api/tags")).tags;
  } catch {
    tagsCache = [];
  }
  return tagsCache;
}

async function loadFieldDefs() {
  try {
    customFieldDefs = (await api("/api/fields")).fields;
  } catch {
    customFieldDefs = [];
  }
  return customFieldDefs;
}

async function render() {
  const { tab, id: hashId, unknown } = parseHash();
  // RA-01: unbekannte Adresse → Hinweis und zurück auf die Kundenliste.
  if (unknown) { stackShell.unknownRoute({ home: "#/kunden" }); return; }
  // „Neuen Kunden anlegen“ als Adresse (#/kunden/neu, z. B. aus doku „Kunde anbinden“): Kundenliste zeigen
  // und den Anlegedialog öffnen; die Adresse wird auf die Liste zurückgesetzt (Zurück-Taste öffnet ihn nicht erneut).
  const openNew = tab === "kunden" && hashId === "neu";
  const id = openNew ? null : hashId;
  if (openNew) history.replaceState(null, "", "#/kunden");
  // Alte Adresse der Einstellungen: weiter in die zentralen Einstellungen (replace, damit „Zurück"
  // nicht wieder hierher und sofort erneut weiter führt).
  if (tab === "einstellungen") {
    const href = settingsHref();
    if (href) location.replace(href);
    else navigate("#/kunden");
    return;
  }
  activeTab = tab;
  stackDialog.closeAll();
  view.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">${stackText.LOADING}</span><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
  if (PAGE_TITLES[tab]) renderHead({ title: PAGE_TITLES[tab], crumb: PAGE_TITLES[tab] });
  try {
    await Promise.all([loadTags(), loadFieldDefs()]);
    if (tab === "kunden" && id) await renderCustomerDetail(id);
    else if (tab === "kunden") {
      await renderCustomers();
      if (openNew) {
        if (can("customers.anlegen")) openCustomerDialog(null);
        else stackDialog.notice("Dir fehlt das Recht, Kunden anzulegen (Einstellungen → Rollen).");
      }
    }
    else if (tab === "abgleich") await renderReconcile();
    else if (tab === "import") await renderImport();
    else if (tab === "papierkorb") await renderTrash();
  } catch (err) {
    view.innerHTML = `<p class="field-error">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
}

// --- Kundenliste ------------------------------------------------------------------------------------
// Tiefe-Runde 2026-09-26 (Paket 8): Sortierung, Seiten und Filter laufen serverseitig
// (/api/customers?page=…); Auswahl-Häkchen für Massenaktionen bleiben über Seitenwechsel erhalten;
// gespeicherte Filter liegen je Nutzer in den Console-Einstellungen (/api/saved-filters).
let filter = { q: "", status: "", tag: "", owner: "", group: "" };
let listState = { sort: "name", dir: "asc", page: 1, pageSize: 50 };
let ownersCache = [];
let savedFilters = [];
const selectedIds = new Set();
const SORT_COLUMNS = { number: "Nummer", name: "Name", city: "Ort", updated: "Geändert" };

function ownerOptionsHtml(current) {
  const names = new Set(ownersCache.map((o) => o.name));
  const mine = me.username && !names.has(me.username) ? [{ name: me.username, count: 0 }] : [];
  return `<option value="">Alle Zuständigen</option>
    ${me.username ? `<option value="${escapeHtml(me.username)}" ${current === me.username ? "selected" : ""}>Mir zugewiesen</option>` : ""}
    <option value="-" ${current === "-" ? "selected" : ""}>Ohne Zuständigen</option>
    ${ownersCache.concat(mine).filter((o) => o.name !== me.username).map((o) => `<option value="${escapeHtml(o.name)}" ${current === o.name ? "selected" : ""}>${escapeHtml(o.name)}${o.count ? ` (${o.count})` : ""}</option>`).join("")}`;
}
function savedFilterOptionsHtml() {
  return `<option value="">Gespeicherte Filter …</option>${savedFilters.map((f, i) => `<option value="${i}">${escapeHtml(f.name)}</option>`).join("")}`;
}

// Wählbare Zuständige (/api/staff): aktive Benutzer aus Authentik plus schon vergebene. Einmal je
// Seitenaufruf geladen; ohne Antwort bleibt wenigstens der Angemeldete wählbar.
let staffCache = null;
async function loadStaff() {
  if (staffCache) return staffCache;
  try {
    staffCache = await api("/api/staff");
  } catch {
    staffCache = { staff: me.username ? [{ username: me.username, name: me.name || "" }] : [], directory: false };
  }
  return staffCache;
}
function staffLabel(u) {
  return u.name && u.name !== u.username ? `${u.name} (${u.username})` : u.username;
}
// <option>-Liste für ein Zuständig-<select>. Ein gesetzter Wert, den die Liste nicht kennt, bleibt
// als eigener Eintrag erhalten — Speichern darf ihn nie stillschweigend leeren.
function staffOptionsHtml(current, emptyLabel) {
  const list = (staffCache && staffCache.staff) || [];
  const dir = !!(staffCache && staffCache.directory);
  const opt = (u) => `<option value="${escapeHtml(u.username)}"${u.username === current ? " selected" : ""}>${escapeHtml(staffLabel(u))}${dir && u.inDirectory === false ? " – ohne aktiven Zugang" : ""}</option>`;
  const known = !current || list.some((u) => u.username === current);
  return `<option value="">${escapeHtml(emptyLabel)}</option>${known ? "" : opt({ username: current, name: "", inDirectory: false })}${list.map(opt).join("")}`;
}

async function loadListHelpers() {
  const [o, f] = await Promise.all([api("/api/owners").catch(() => ({ owners: [] })), api("/api/saved-filters").catch(() => ({ filters: [] })), loadStaff(), loadGroups()]);
  ownersCache = o.owners || [];
  savedFilters = f.filters || [];
}

// Adresse des Kunden-Starters in doku (selber Tab); leer, wenn die App-Adresse nicht bekannt ist.
function dokuStarterUrl() {
  const base = window.stack && typeof window.stack.url === "function" ? window.stack.url("doku") : "";
  return base ? `${String(base).replace(/\/$/, "")}/#/kunde-einrichten` : "";
}

// Kopf und Werkzeugleiste werden einmal geschrieben; ein Filterwechsel lädt nur die Tabelle neu
// (loadCustomerList). Vorher baute jeder Tastendruck im Suchfeld die ganze Ansicht neu auf, und
// das Suchfeld verlor mitten im Tippen den Fokus.
async function renderCustomers() {
  // Mehr › Kundengruppen verwalten: danach Katalog und Filterauswahl neu zeichnen, die Liste bleibt. Vor renderHead
  // definiert, damit ein früher Klick (während loadListHelpers lädt) nicht in die TDZ läuft.
  const afterGroupsManaged = () => {
    const sel = document.getElementById("f-group");
    if (sel) {
      if (filter.group && filter.group !== "-" && !groupsCache.some((g) => g.id === filter.group)) filter.group = "";
      sel.innerHTML = groupFilterOptionsHtml(filter.group);
    }
    loadCustomerList();
  };
  renderHead({
    title: "Kunden",
    lead: "Alle Kunden mit Status und Ansprechpartnern. Suche oder filtere und öffne die Kundenakte.",
    // „Neuen Kunden einrichten“ (wie der Einstieg in doku) führt in den Kunden-Starter der Dokumentation (alles auf einmal einrichten). Das schlanke
    // Anlegeformular bleibt über dessen Link „Nur Stammdaten anlegen“ (#/kunden/neu) erreichbar.
    primary: can("customers.anlegen") ? (dokuStarterUrl()
      ? `<a class="btn btn-primary" href="${escapeHtml(dokuStarterUrl())}" data-shortcut="new">${PLUS_ICON} Neuen Kunden einrichten</a>`
      : `<button type="button" class="btn btn-primary" data-action="new-customer" data-shortcut="new">${PLUS_ICON} Kunde anlegen</button>`) : "",
    manage: can("customers.bearbeiten") ? [{ action: "groups", text: "Kundengruppen verwalten", hint: "Gruppen anlegen, umbenennen, löschen" }] : [],
    actions: { "new-customer": () => openCustomerDialog(null), groups: () => openGroupsManager(afterGroupsManaged) },
  });
  await loadListHelpers();
  view.innerHTML = `
    <form class="list-toolbar no-print" id="filter-form" role="search" aria-label="Kunden filtern">
      <div class="list-toolbar-search filter-search">
        <label class="sr-only" for="f-q">Suche</label>
        <input id="f-q" type="search" placeholder="Suche: Name, Nummer, Ort …" title="Name, Nummer, Ort, Debitor, Ansprechpartner" value="${escapeHtml(filter.q)}">
        <button type="button" class="btn btn-secondary filter-toggle" id="f-toggle" aria-expanded="false" aria-controls="f-panel">Filter</button>
      </div>
      <div class="filter-panel" id="f-panel">
      <div class="list-toolbar-filters">
      <label class="sr-only" for="f-status">Status</label>
      <select id="f-status"><option value="">Alle Status</option>${meta.statuses.map((s) => `<option value="${s}" ${filter.status === s ? "selected" : ""}>${escapeHtml(STATUS_LABELS[s] || s)}</option>`).join("")}</select>
      <label class="sr-only" for="f-tag">Tag</label>
      <select id="f-tag"><option value="">Alle Tags</option>${tagsCache.map((t) => `<option value="${escapeHtml(t.name)}" ${filter.tag === t.name ? "selected" : ""}>${escapeHtml(t.name)} (${t.count})</option>`).join("")}</select>
      <label class="sr-only" for="f-owner">Zuständig</label>
      <select id="f-owner">${ownerOptionsHtml(filter.owner)}</select>
      <label class="sr-only" for="f-group">Kundengruppe</label>
      <select id="f-group" title="Kundengruppe">${groupFilterOptionsHtml(filter.group)}</select>
      </div>
      <div class="list-toolbar-actions">
      <button type="button" class="btn btn-ghost btn-sm" id="f-reset"${filterActive() ? "" : " hidden"}>Zurücksetzen</button>
      <span class="saved-filters">
        <label class="sr-only" for="f-saved">Gespeicherten Filter anwenden</label>
        <select id="f-saved">${savedFilterOptionsHtml()}</select>
        <button type="button" class="btn btn-ghost btn-sm" id="f-save">Filter speichern</button>
        <button type="button" class="btn btn-ghost btn-sm" id="f-saved-delete" hidden>Entfernen</button>
      </span>
      </div>
      </div>
    </form>
    <p class="callout callout-warn no-print" id="reconcile-strip" role="status" hidden><span aria-hidden="true">!</span> <span id="reconcile-strip-text"></span> · <a href="#/abgleich">ansehen</a></p>
    <div class="list-head"><p class="list-count" id="list-count" role="status"></p></div>
    ${bulkBarHtml()}
    <div id="customers-body"></div>
  `;
  const controls = () => ({ q: document.getElementById("f-q"), status: document.getElementById("f-status"), tag: document.getElementById("f-tag"), owner: document.getElementById("f-owner"), group: document.getElementById("f-group") });
  const apply = () => {
    const c = controls();
    filter = { q: c.q.value.trim(), status: c.status.value, tag: c.tag.value, owner: c.owner.value, group: c.group.value };
    listState.page = 1;
    loadCustomerList();
  };
  ["f-status", "f-tag", "f-owner", "f-group"].forEach((id) => document.getElementById(id).addEventListener("change", apply));
  document.getElementById("filter-form").addEventListener("submit", (e) => { e.preventDefault(); apply(); });
  let qTimer;
  document.getElementById("f-q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(apply, 350); });
  document.getElementById("f-reset").addEventListener("click", () => {
    filter = { q: "", status: "", tag: "", owner: "", group: "" };
    listState = { ...listState, sort: "name", dir: "asc", page: 1 };
    const c = controls();
    c.q.value = ""; c.status.value = ""; c.tag.value = ""; c.owner.value = ""; c.group.value = "";
    document.getElementById("f-saved").value = "";
    document.getElementById("f-saved-delete").hidden = true;
    loadCustomerList();
    c.q.focus();
  });
  // Gespeicherte Filter: die Abfrage ist derselbe Query-String wie die Liste selbst.
  const saved = document.getElementById("f-saved");
  saved.addEventListener("change", () => {
    const f = savedFilters[Number(saved.value)];
    document.getElementById("f-saved-delete").hidden = !f;
    if (!f) return;
    const p = new URLSearchParams(f.query || "");
    filter = { q: p.get("q") || "", status: p.get("status") || "", tag: p.get("tag") || "", owner: p.get("owner") || "", group: p.get("group") || "" };
    listState = { ...listState, sort: SORT_COLUMNS[p.get("sort")] ? p.get("sort") : "name", dir: p.get("dir") === "desc" ? "desc" : "asc", page: 1 };
    const c = controls();
    c.q.value = filter.q; c.status.value = filter.status; c.tag.value = filter.tag; c.owner.value = filter.owner; c.group.value = filter.group;
    loadCustomerList();
  });
  // Handy: die Filterfelder hinter einem Knopf „Filter (n aktiv)“ (Suche bleibt sichtbar), ab 640 px immer offen.
  document.getElementById("f-toggle").addEventListener("click", (ev) => {
    const panel = document.getElementById("f-panel");
    const open = !panel.classList.contains("is-open");
    panel.classList.toggle("is-open", open);
    ev.currentTarget.setAttribute("aria-expanded", open ? "true" : "false");
  });
  document.getElementById("f-save").addEventListener("click", async () => {
    const name = await stackDialog.prompt("Unter welchem Namen soll der aktuelle Filter (mit Sortierung) gespeichert werden?", { title: "Filter speichern", value: "" });
    if (!name || !name.trim()) return;
    const next = savedFilters.filter((f) => f.name !== name.trim()).concat({ name: name.trim().slice(0, 60), query: listParams().toString() });
    try {
      savedFilters = (await api("/api/saved-filters", { method: "PUT", body: { filters: next } })).filters;
      saved.innerHTML = savedFilterOptionsHtml();
      saved.value = String(savedFilters.findIndex((f) => f.name === name.trim()));
      document.getElementById("f-saved-delete").hidden = false;
      stackDialog.notice(`Filter „${name.trim()}“ gespeichert.`);
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
  document.getElementById("f-saved-delete").addEventListener("click", async () => {
    const f = savedFilters[Number(saved.value)];
    if (!f || !(await stackDialog.confirm(`Gespeicherten Filter „${f.name}“ entfernen?`, { title: "Filter entfernen", confirmLabel: "Entfernen" }))) return;
    try {
      savedFilters = (await api("/api/saved-filters", { method: "PUT", body: { filters: savedFilters.filter((x) => x !== f) } })).filters;
      saved.innerHTML = savedFilterOptionsHtml();
      document.getElementById("f-saved-delete").hidden = true;
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
  wireBulkBar();
  updateReconcileCount(reconcileOpen);
  await loadCustomerList();
}

function sortHeadHtml(key) {
  const active = listState.sort === key;
  const aria = active ? (listState.dir === "asc" ? "ascending" : "descending") : "none";
  const arrow = active ? (listState.dir === "asc" ? "↑" : "↓") : "";
  return `<th scope="col" aria-sort="${aria}"><button type="button" class="th-sort${active ? " is-active" : ""}" data-sort="${key}">${SORT_COLUMNS[key]}<span class="th-arrow" aria-hidden="true">${arrow}</span></button></th>`;
}

let listSeq = 0;
async function loadCustomerList() {
  const seq = ++listSeq;
  const params = listParams();
  params.set("page", String(listState.page));
  params.set("pageSize", String(listState.pageSize));
  const data = await api(`/api/customers?${params}`);
  // Eine langsame ältere Antwort darf die neuere nicht überschreiben (schnelles Tippen).
  if (seq !== listSeq || !document.getElementById("customers-body")) return;
  listState.page = data.page;

  document.getElementById("f-reset").hidden = !filterActive() && listState.sort === "name" && listState.dir === "asc";
  const activeFilters = ["status", "tag", "owner", "group"].filter((k) => filter[k]).length;
  const toggle = document.getElementById("f-toggle");
  if (toggle) toggle.textContent = activeFilters ? `Filter (${activeFilters} aktiv)` : "Filter";
  document.getElementById("list-count").textContent = data.matched !== data.total
    ? `${data.matched} von ${data.total} Kunden`
    : `${data.total} ${data.total === 1 ? "Kunde" : "Kunden"}`;
  const exportLink = document.getElementById("more-export");
  if (exportLink) exportLink.setAttribute("href", exportHref());
  const exportHint = document.getElementById("more-export-hint");
  if (exportHint) exportHint.textContent = filterActive() ? "mit aktuellem Filter" : "alle aktiven Kunden";

  const body = document.getElementById("customers-body");
  if (data.customers.length === 0) {
    const filtered = filterActive();
    body.innerHTML = `<div class="empty-state">
      <h2>${filtered ? "Keine Kunden für diesen Filter" : "Noch keine Kunden"}</h2>
      <p>${filtered ? "Filter anpassen oder zurücksetzen." : "Der Kundenstamm ist die eine Kundenakte für alle Apps: Stammdaten, Ansprechpartner und Tags stehen hier einmal und werden von Service Desk, Dokumentation, Monitoring und den übrigen Apps mitbenutzt. Zuerst einen Kunden anlegen oder eine CSV-Liste importieren."}</p>
      ${filtered
        ? `<button type="button" class="btn btn-ghost" id="empty-filter-reset">Filter zurücksetzen</button>`
        : can("customers.anlegen") || can("customers.import") ? `<div class="cluster">${can("customers.anlegen") ? '<button type="button" class="btn btn-secondary" id="empty-new">Ersten Kunden anlegen</button>' : ""}${can("customers.import") ? '<button type="button" class="btn btn-ghost" id="empty-import">CSV importieren</button>' : ""}</div>` : ""}
    </div>`;
    document.getElementById("empty-new")?.addEventListener("click", () => openCustomerDialog(null));
    document.getElementById("empty-import")?.addEventListener("click", () => navigate("#/import"));
    // Dieselbe Rückstellung wie der Werkzeugleisten-Knopf „Zurücksetzen" (#f-reset) — kein zweiter
    // Weg, der Filter zurückzusetzen, nur ein zweiter Ort dafür.
    document.getElementById("empty-filter-reset")?.addEventListener("click", () => document.getElementById("f-reset")?.click());
    updateBulkBar();
    return;
  }
  const selectable = bulkActions().length > 0;
  const pageIds = data.customers.map((c) => c.id);
  const allOnPage = selectable && pageIds.every((id) => selectedIds.has(id));
  // Design-Runde 2: Spalten, die auf dieser Seite für KEINEN Kunden einen Wert haben (z. B. „Zuständig"
  // in einem frisch importierten Bestand), fallen weg, statt eine Spalte voller „—" zu zeigen. Die
  // Zeile auf dem Handy ist eine Karte mit Rollen (tokens.css 7c): Name als Überschrift, Status
  // rechts, Nummer · Ort · Ansprechpartner · Zuständig als eine Metazeile.
  const rows = data.customers;
  const OPTIONAL = {
    number: rows.some((c) => c.number),
    city: rows.some((c) => c.city),
    contact: rows.some((c) => c.primaryContact),
    owner: rows.some((c) => c.owner),
    tags: rows.some((c) => c.tags && c.tags.length),
  };
  const head = [
    OPTIONAL.number ? sortHeadHtml("number") : "",
    sortHeadHtml("name"),
    OPTIONAL.city ? sortHeadHtml("city") : "",
    OPTIONAL.contact ? `<th scope="col">Ansprechpartner</th>` : "",
    OPTIONAL.owner ? `<th scope="col">Zuständig</th>` : "",
    OPTIONAL.tags ? `<th scope="col">Tags</th>` : "",
    `<th scope="col">Status</th>`,
    sortHeadHtml("updated"),
  ].join("");
  const cells = (c) => [
    OPTIONAL.number ? `<td class="num-cell" data-card="${c.number ? "meta" : "hide"}">${identHtml(c.number)}</td>` : "",
    `<td data-card="title"><a class="row-link" href="#/kunden/${encodeURIComponent(c.id)}">${escapeHtml(c.name)}</a>${c.shortName ? `<br><span class="muted small">${escapeHtml(c.shortName)}</span>` : ""}</td>`,
    OPTIONAL.city ? `<td${c.city ? ' data-card="meta"' : ' data-card="hide"'}>${escapeHtml(c.city || "—")}</td>` : "",
    OPTIONAL.contact ? `<td${c.primaryContact ? ' data-card="meta"' : ' data-card="hide"'}>${c.primaryContact ? `${escapeHtml(c.primaryContact.name)}${c.contactCount > 1 ? ` <span class="muted small">+${c.contactCount - 1}</span>` : ""}` : '<span class="is-empty">—</span>'}</td>` : "",
    OPTIONAL.owner ? `<td${c.owner ? ' data-card="meta"' : ' data-card="hide"'}>${c.owner ? escapeHtml(c.owner) : '<span class="is-empty">—</span>'}</td>` : "",
    OPTIONAL.tags ? `<td${c.tags && c.tags.length ? "" : ' data-card="hide"'}>${tagChips(c.tags)}</td>` : "",
    `<td data-card="status">${statusBadge(c.status)}</td>`,
    `<td class="small nowrap" data-card="hide">${fmtDay(c.updatedAt)}</td>`,
  ].join("");
  body.innerHTML = `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Kundenliste, Seite ${data.page} von ${data.pages}, ${rows.length === 1 ? "1 Eintrag" : rows.length + " Einträge"} — Zeile öffnet die Kundenakte</caption>
    <thead><tr>${selectable ? `<th scope="col" class="select-cell"><label class="sr-only" for="sel-all">Alle Kunden dieser Seite auswählen</label><input type="checkbox" id="sel-all" ${allOnPage ? "checked" : ""}></th>` : ""}${head}<th scope="col" class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${rows.map((c) => `<tr class="customer-row" data-id="${escapeHtml(c.id)}" data-row-menu="customer">
      ${selectable ? `<td class="select-cell"><label class="sr-only" for="sel-${escapeHtml(c.id)}">${escapeHtml(c.name)} auswählen</label><input type="checkbox" class="row-select" id="sel-${escapeHtml(c.id)}" data-id="${escapeHtml(c.id)}" ${selectedIds.has(c.id) ? "checked" : ""}></td>` : ""}
      ${cells(c)}
      <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${c.name}`) : ""}</td>
    </tr>`).join("")}</tbody>
  </table></div>
  ${data.pages > 1 ? `<nav class="toolbar pager no-print" aria-label="Seiten der Kundenliste">
    <span class="muted small">Seite ${data.page} von ${data.pages}</span>
    <button type="button" class="btn btn-ghost btn-sm" id="page-prev" ${data.page <= 1 ? "disabled" : ""}>Zurück</button>
    <button type="button" class="btn btn-ghost btn-sm" id="page-next" ${data.page >= data.pages ? "disabled" : ""}>Weiter</button>
    <span class="spacer"></span>
    <label class="muted small" for="page-size">Je Seite</label>
    <select id="page-size">${(meta.pageSizes || [25, 50, 100, 200]).map((n) => `<option value="${n}" ${n === listState.pageSize ? "selected" : ""}>${n}</option>`).join("")}</select>
  </nav>` : ""}`;
  body.querySelectorAll(".th-sort").forEach((b) => b.addEventListener("click", () => {
    const key = b.dataset.sort;
    listState.dir = listState.sort === key && listState.dir === "asc" ? "desc" : "asc";
    listState.sort = key;
    listState.page = 1;
    loadCustomerList().then(() => document.querySelector(`.th-sort[data-sort="${key}"]`)?.focus());
  }));
  document.getElementById("page-prev")?.addEventListener("click", () => { listState.page = Math.max(1, listState.page - 1); loadCustomerList(); });
  document.getElementById("page-next")?.addEventListener("click", () => { listState.page += 1; loadCustomerList(); });
  document.getElementById("page-size")?.addEventListener("change", (e) => { listState.pageSize = Number(e.target.value) || 50; listState.page = 1; loadCustomerList(); });
  body.querySelectorAll(".row-select").forEach((box) => box.addEventListener("change", () => {
    if (box.checked) selectedIds.add(box.dataset.id);
    else selectedIds.delete(box.dataset.id);
    const all = document.getElementById("sel-all");
    if (all) all.checked = pageIds.every((id) => selectedIds.has(id));
    updateBulkBar();
  }));
  document.getElementById("sel-all")?.addEventListener("change", (e) => {
    for (const id of pageIds) {
      if (e.target.checked) selectedIds.add(id);
      else selectedIds.delete(id);
    }
    body.querySelectorAll(".row-select").forEach((box) => { box.checked = e.target.checked; });
    updateBulkBar();
  });
  updateBulkBar();
}

// --- Massenaktionen ------------------------------------------------------------------------------------
function bulkActions() {
  const list = [];
  if (can("customers.bearbeiten")) {
    list.push(["tag-add", "Tag hinzufügen"], ["tag-remove", "Tag entfernen"], ["status", "Status setzen"], ["owner", "Zuständigen setzen"]);
  }
  if (can("customers.deaktivieren")) list.push(["trash", "In den Papierkorb"]);
  return list;
}
function bulkBarHtml() {
  const actions = bulkActions();
  if (!actions.length) return "";
  return `<div class="bulk-bar no-print" id="bulk-bar" role="region" aria-label="Massenaktion" hidden>
    <strong id="bulk-count" aria-live="polite"></strong>
    <label class="sr-only" for="bulk-action">Aktion</label>
    <select id="bulk-action"><option value="">Aktion wählen …</option>${actions.map(([v, l]) => `<option value="${v}">${escapeHtml(l)}</option>`).join("")}</select>
    <label class="sr-only" for="bulk-tag">Tag</label>
    <select id="bulk-tag" hidden>${tagsCache.map((t) => `<option value="${escapeHtml(t.name)}">${escapeHtml(t.name)}</option>`).join("")}</select>
    <label class="sr-only" for="bulk-status">Status</label>
    <select id="bulk-status" hidden>${meta.statuses.map((st) => `<option value="${st}">${escapeHtml(STATUS_LABELS[st] || st)}</option>`).join("")}</select>
    <label class="sr-only" for="bulk-owner">Zuständig</label>
    <select id="bulk-owner" data-search hidden>${staffOptionsHtml("", "— niemand —")}</select>
    <button type="button" class="btn btn-secondary btn-sm" id="bulk-run" disabled>Ausführen</button>
    <button type="button" class="btn btn-ghost btn-sm" id="bulk-clear">Auswahl aufheben</button>
  </div>`;
}
function updateBulkBar() {
  const bar = document.getElementById("bulk-bar");
  if (!bar) return;
  bar.hidden = selectedIds.size === 0;
  document.getElementById("bulk-count").textContent = `${selectedIds.size} ${selectedIds.size === 1 ? "Kunde" : "Kunden"} ausgewählt`;
}
function wireBulkBar() {
  const bar = document.getElementById("bulk-bar");
  if (!bar) return;
  const action = document.getElementById("bulk-action");
  const fields = { "tag-add": "bulk-tag", "tag-remove": "bulk-tag", status: "bulk-status", owner: "bulk-owner" };
  action.addEventListener("change", () => {
    for (const id of ["bulk-tag", "bulk-status", "bulk-owner"]) document.getElementById(id).hidden = fields[action.value] !== id;
    document.getElementById("bulk-run").disabled = !action.value || ((action.value === "tag-add" || action.value === "tag-remove") && !tagsCache.length);
  });
  document.getElementById("bulk-clear").addEventListener("click", () => {
    selectedIds.clear();
    document.querySelectorAll(".row-select, #sel-all").forEach((b) => { b.checked = false; });
    updateBulkBar();
  });
  document.getElementById("bulk-run").addEventListener("click", async () => {
    const a = action.value;
    if (!a || !selectedIds.size) return;
    const value = fields[a] ? document.getElementById(fields[a]).value.trim() : null;
    const label = action.options[action.selectedIndex].textContent;
    const what = a === "trash" ? "in den Papierkorb legen (in allen Apps inaktiv, wiederherstellbar)" : `${label}${value ? `: „${a === "status" ? STATUS_LABELS[value] || value : value}“` : a === "owner" ? ": niemand" : ""}`;
    if (!(await stackDialog.confirm(`${selectedIds.size} ${selectedIds.size === 1 ? "Kunde" : "Kunden"} ${a === "trash" ? what : `— ${what}`}?`, { title: "Massenaktion", confirmLabel: a === "trash" ? "In den Papierkorb" : "Ausführen" }))) return;
    try {
      const r = await api("/api/customers/bulk", { method: "POST", body: { ids: [...selectedIds], action: a, value } });
      selectedIds.clear();
      stackDialog.notice(`${r.changed} geändert${r.unchanged ? `, ${r.unchanged} ohne Änderung` : ""}.`);
      if (a === "owner") await loadListHelpers();
      renderCustomers();
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
}

// Zeilenmenü (shared/row-menu.js): Öffnen / neuer Tab / Link kopieren kommen vom gemeinsamen Menü,
// hier die Wege in die anderen Module — dieselben, die die Kacheln der Kundenakte nehmen.
function customerModuleLinks(centralId) {
  const at = (slug, path) => {
    const base = appUrl(slug);
    return base ? `${String(base).replace(/\/+$/, "")}${path}?customer=${encodeURIComponent(centralId)}` : null;
  };
  return [
    { label: "IT-Dokumentation", href: at("doku", "/#/it-doku") },
    { label: "Tickets dieses Kunden", href: at("tickets", "/#/tickets") },
    // Nur mit dem Recht „Tickets anlegen“ (Regressionslauf 2026-09-30, F3): `#/new` öffnet in tickets
    // direkt den Anlegedialog, ohne das Recht bliebe nur die Liste.
    can("tickets.anlegen") ? { label: "Neues Ticket", href: at("tickets", "/#/new") } : null,
  ].filter(Boolean);
}
if (window.stackRowMenu) {
  window.stackRowMenu.define("customer", (row) => customerModuleLinks(row.dataset.id));
}

// --- Kundenakte -------------------------------------------------------------------------------------
// Kundenportal-Karte (Ausbau, Review 2026-09-24 "Zusätzlich"): Schalter fürs Portal insgesamt, je
// Ansprechpartner der Zugriffsumfang, Anzeige des Stichtags. Schalter und Zugriffsumfang sind nur
// für Administratoren änderbar (wie Zusammenführen/Deaktivieren oben) -- der Status ist nie nur an
// der Farbe erkennbar, immer mit Zeichen UND Wort.
//
// P9 portal-eins: Bereiche des Portals je Kunde (Vorgabe aus). Ein Bereich zeigt im Portal nur, was
// zusätzlich in der Ziel-App für das Portal markiert ist (status: Monitor, share: Freigabe).
const PORTAL_SECTION_LABELS = {
  status: "Status der überwachten Dienste",
  files: "Dateien (Freigaben und „Datei an uns senden“)",
  devices: "Geräte (Zustand, Updates, Alter und Garantie)",
};
function portalSectionsFieldHtml(c) {
  const keys = Object.keys(PORTAL_SECTION_LABELS);
  // Zustand immer als Zeichen UND Wort, auch neben dem Schalter (wie die Karte Automatik).
  const state = (key) => (c.portalSections[key] ? okText("an") : offText("aus"));
  return `<div class="field">
      <span class="field-label">Bereiche im Portal</span>
      ${can("customers.portal")
        ? keys.map((key) => `<div class="cluster"><label class="switch-line"><input type="checkbox" role="switch" class="portal-section-toggle" data-section="${key}" ${c.portalSections[key] ? "checked" : ""}> ${escapeHtml(PORTAL_SECTION_LABELS[key])}</label>${state(key)}</div>`).join("")
        : `<ul class="list">${keys.map((key) => `<li class="list-row"><span>${escapeHtml(PORTAL_SECTION_LABELS[key])}</span><span class="spacer"></span>${state(key)}</li>`).join("")}</ul>`}
      <p class="muted small">Vorgabe: aus. Sichtbar wird nur, was zusätzlich ${window.appPhrases.inApp("status")} („Im Kundenportal zeigen“) bzw. im Dateiversand („Im Kundenportal anzeigen“) für diesen Kunden markiert ist. „Geräte“ zeigt alle dokumentierten Geräte des Kunden, nur mit Name, Typ, Zustand, Updates, Alter und Garantie (nie Zugänge, Passwörter, Notizen, IP oder Seriennummer).</p>
    </div>`;
}

function portalCardHtml(c, contacts) {
  return `
    <section class="card stack" data-fold="portal">
      <div class="card-head"><h2>Kundenportal</h2></div>
      <div class="field" id="starter-invite" hidden></div>
      <div class="field">
        <span class="field-label">Zugang</span>
        <div class="cluster">
          ${c.portalEnabled ? okText("eingeschaltet") : offText("ausgeschaltet")}
          ${c.portalEnabled && c.portalEnabledAt ? `<span class="muted small">freigeschaltet seit ${fmtDay(c.portalEnabledAt)}</span>` : ""}
        </div>
        ${can("customers.portal") ? `<label class="switch-line"><input type="checkbox" id="portal-toggle" role="switch" ${c.portalEnabled ? "checked" : ""}> Portal für diesen Kunden</label>` : ""}
      </div>
      ${c.portalEnabled ? portalSectionsFieldHtml(c) : ""}
      ${c.portalEnabled
        ? `<div class="field">
            <span class="field-label">Zugang je Ansprechpartner</span>
            ${contacts.length === 0
              ? '<p class="muted">Noch keine Ansprechpartner — ohne einen kann sich niemand im Portal anmelden.</p>'
              : `<ul class="list">${contacts.map((k) => `<li class="list-row portal-contact-row" data-row-menu="">
                  <span>${escapeHtml(k.name)}</span>
                  <span class="muted small" id="portal-lastlogin-${escapeHtml(k.id)}"></span>
                  <span class="spacer"></span>
                  ${can("customers.portal")
                    ? `<select class="portal-access-select" data-id="${escapeHtml(k.id)}" aria-label="Portalzugang für ${escapeHtml(k.name)}">${Object.entries(PORTAL_ACCESS_LABELS).map(([v, label]) => `<option value="${v}" ${(k.portalAccess || "none") === v ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select>`
                    : `<span class="muted">${escapeHtml(PORTAL_ACCESS_LABELS[k.portalAccess] || PORTAL_ACCESS_LABELS.none)}</span>`}
                  ${can("customers.portal") && k.portalAccess && k.portalAccess !== "none"
                    ? `<div class="cluster no-print">
                        <button type="button" class="btn btn-ghost btn-sm portal-invite-btn" data-id="${escapeHtml(k.id)}" data-name="${escapeHtml(k.name)}">Einladung senden</button>
                        ${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Weitere Aktionen: ${k.name}`) : ""}<div data-row-actions hidden>
                          <a href="/api/contacts/${escapeHtml(k.id)}/activity.csv" download>Portal-Aktivität (CSV)</a>
                          <button type="button" class="btn-danger portal-revoke-btn" data-id="${escapeHtml(k.id)}" data-name="${escapeHtml(k.name)}">Sitzungen beenden …</button>
                        </div>
                      </div>`
                    : ""}
                </li>`).join("")}</ul>`}
          </div>`
        : ""}
    </section>
  `;
}

// Kundenakte: Hash-Query ?einladen=<id,id> (Kunden-Starter aus doku): öffnet die Karte „Kundenportal“
// und bietet die Sammel-Einladung an. Es wird nichts von selbst verschickt — der Knopf fragt nach,
// schaltet bei Bedarf das Portal ein (Recht „Kundenportal freischalten“), gibt Kontakten ohne Zugang
// „eigene Tickets“ und ruft dann je Kontakt die vorhandene Einladungs-Route auf.
function starterInviteIds() {
  const q = location.hash.split("?")[1] || "";
  const raw = new URLSearchParams(q).get("einladen") || "";
  return raw.split(",").map((x) => x.trim()).filter(Boolean);
}
function wireStarterInvites(c, contacts) {
  const ids = starterInviteIds();
  const box = document.getElementById("starter-invite");
  if (!box || !ids.length) return;
  const targets = (contacts || []).filter((k) => ids.includes(k.id) && k.email);
  window.stackFold?.open("portal", view);
  box.hidden = false;
  if (!targets.length) {
    box.innerHTML = '<span class="field-label">Einladungen</span><p class="muted">Keiner der angegebenen Ansprechpartner hat eine E-Mail-Adresse — es gibt niemanden einzuladen.</p>';
    return;
  }
  if (!can("customers.portal")) {
    box.innerHTML = '<span class="field-label">Einladungen</span><p class="muted">Einladungen verschicken braucht das Recht „Kundenportal freischalten“.</p>';
    return;
  }
  box.innerHTML = `<span class="field-label">Einladungen aus dem Kunden-Starter</span>
    <p class="muted">${targets.length} Ansprechpartner mit E-Mail-Adresse: ${targets.map((k) => escapeHtml(k.name)).join(", ")}.</p>
    <div class="cluster"><button type="button" class="btn btn-primary btn-sm" id="starter-invite-btn">Einladungen verschicken (${targets.length})</button></div>
    <ul class="list" id="starter-invite-result" aria-live="polite"></ul>`;
  document.getElementById("starter-invite-btn").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    const needsPortal = !c.portalEnabled;
    const needsAccess = targets.filter((k) => !k.portalAccess || k.portalAccess === "none");
    const notes = [];
    if (needsPortal) notes.push("Das Kundenportal wird eingeschaltet (ab jetzt gilt ein Stichtag für sichtbare Tickets).");
    if (needsAccess.length) notes.push(`${needsAccess.length} Ansprechpartner ohne Zugang bekommen „eigene Tickets“.`);
    const text = `Einladungen zum Kundenportal an ${targets.length} Ansprechpartner von „${c.name}“ verschicken? ${notes.join(" ")}`.trim();
    if (!(await stackDialog.confirm(text, { title: "Einladungen verschicken", confirmLabel: "Verschicken" }))) return;
    btn.disabled = true;
    const out = document.getElementById("starter-invite-result");
    const line = (ok, name, msg) => {
      const li = document.createElement("li");
      li.className = "list-row";
      li.textContent = `${ok ? "✓ gesendet" : "✕ fehlgeschlagen"}: ${name}${msg ? " — " + msg : ""}`;
      out.appendChild(li);
    };
    try {
      if (needsPortal) await api(`/api/customers/${encodeURIComponent(c.id)}`, { method: "PUT", body: { portalEnabled: 1 } });
    } catch (err) {
      stackDialog.error(err.message);
      btn.disabled = false;
      return;
    }
    let okCount = 0;
    for (const k of targets) {
      try {
        if (!k.portalAccess || k.portalAccess === "none") await api(`/api/contacts/${encodeURIComponent(k.id)}`, { method: "PUT", body: { portalAccess: "own" } });
        await api(`/api/contacts/${encodeURIComponent(k.id)}/invite`, { method: "POST" });
        okCount++;
        line(true, k.name);
      } catch (err) {
        line(false, k.name, err.message);
      }
    }
    if (okCount === targets.length) stackDialog.notice(`${okCount} Einladungen wurden verschickt.`);
    else stackDialog.warn(`${okCount} von ${targets.length} Einladungen verschickt — Details stehen unter dem Knopf.`);
    btn.disabled = okCount === targets.length;
  });
}

async function renderCustomerDetail(id) {
  fristenKpiTile = null;
  onboardingStepsOpen = false;
  let data;
  try {
    data = await api(`/api/customers/${encodeURIComponent(id)}`);
  } catch (err) {
    renderHead({ title: "Kunde nicht gefunden", crumb: "Nicht gefunden" });
    view.innerHTML = `<div class="empty-state"><h2>Kunde nicht gefunden</h2><p>${escapeHtml(err.message)}</p><a class="btn btn-ghost" href="#/kunden">Zur Kundenliste</a></div>`;
    return;
  }
  const c = data.customer;
  const facts = [
    ["Kundennummer", identHtml(c.number)],
    ["Kurzname", c.shortName ? escapeHtml(c.shortName) : '<span class="is-empty">—</span>'],
    ["Branche", c.industry ? escapeHtml(c.industry) : '<span class="is-empty">—</span>'],
    ["Anschrift", (c.street || c.zip || c.city ? [c.street, [c.zip, c.city].filter(Boolean).join(" "), c.country].filter(Boolean).map(escapeHtml).join("<br>") : "") || '<span class="is-empty">—</span>'],
    ["Telefon", c.phone ? `<a href="tel:${escapeHtml(c.phone.replace(/\s+/g, ""))}">${escapeHtml(c.phone)}</a>` : '<span class="is-empty">—</span>'],
    ["E-Mail", c.email ? `<a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>` : '<span class="is-empty">—</span>'],
    ["Website", c.website ? `<a href="${escapeHtml(c.website)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.website)} ${EXTERNAL_ICON}</a>` : '<span class="is-empty">—</span>'],
    ["USt-ID", c.vatId ? identHtml(c.vatId) : '<span class="is-empty">—</span>'],
    ["Zuständig", c.owner ? escapeHtml(c.owner) : '<span class="is-empty">—</span>'],
    ["Angelegt", `${fmtDate(c.createdAt)}${c.originApp ? ` <span class="muted">über ${escapeHtml(window.appPhrases.theApp(c.originApp))}</span>` : ""}`],
    ["Geändert", fmtDate(c.updatedAt)],
  ];

  // Kopf: Kundenname als H1, Nummer + Status daneben. Sichtbar nur „Bearbeiten"; alles Seltene
  // (Tags, Zusammenführen, Deaktivieren, endgültig löschen) steht im Mehr-Menü unter „Dieser Kunde".
  // „Tags ändern“ und „Ansprechpartner hinzufügen“ stehen an ihren Karten (Stammdaten, Ansprechpartner) und nicht doppelt hier.
  const own = [];
  if (!c.purgedAt) {
    if (!c.deletedAt) {
      if (can("customers.zusammenfuehren")) own.push({ action: "merge", text: "Zusammenführen …", hint: "mit Vorschau", danger: true });
      if (can("customers.deaktivieren")) own.push({ action: "delete", text: "Deaktivieren", hint: "in den Papierkorb, keine Daten gehen verloren", danger: true });
    } else if (me.isAdmin) {
      own.push({ action: "purge", text: "Jetzt endgültig löschen", hint: "in allen Apps, nicht umkehrbar", danger: true });
    }
  }
  renderHead({
    title: c.name,
    crumbHtml: c.number ? identHtml(c.number) : escapeHtml(c.name),
    metaHtml: `<span class="head-meta">${statusBadge(c.status)}</span>`,
    secondary: c.purgedAt || !can("customers.bearbeiten") ? "" : `<button type="button" class="btn btn-secondary" data-action="edit">Bearbeiten</button>`,
    groups: [
      ...(own.length ? [{ label: "Dieser Kunde", items: own }] : []),
      ...(c.deletedAt ? [] : [{ label: "In anderen Apps", items: customerModuleLinks(c.id).filter((l) => l.href).map((l) => ({ href: l.href, text: l.label })) }]),
    ],
    actions: {
      edit: () => openCustomerDialog(c),
      merge: () => openMergeDialog(c),
      delete: async () => {
        if (!(await confirmDelete(`„${c.name}“ deaktivieren? Der Kunde wandert in den Papierkorb, die Apps setzen ihre Zeile auf inaktiv. Es gehen keine Daten verloren.`, "Deaktivieren"))) return;
        try {
          await api(`/api/customers/${encodeURIComponent(c.id)}`, { method: "DELETE" });
          navigate("#/kunden");
        } catch (err) {
          view.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
        }
      },
      purge: async () => {
        if (!(await confirmDelete(`„${c.name}“ jetzt endgültig löschen? In allen Apps werden Tickets, Dokumente, Geräte und Verläufe dieses Kunden entfernt. Das lässt sich nicht rückgängig machen.`, "Endgültig löschen"))) return;
        try {
          await api(`/api/customers/${encodeURIComponent(c.id)}/purge`, { method: "POST" });
          render();
        } catch (err) {
          view.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
        }
      },
    },
  });

  const paused = Boolean(c.deletedAt);
  view.innerHTML = `
    ${c.purgedAt
      ? `<div class="callout is-purged"><strong>Endgültig gelöscht</strong> am ${fmtDay(c.purgedAt)}. Notizen, Anschrift, E-Mail und Telefon wurden entfernt; Name und Nummer bleiben als Verweis fürs Änderungsprotokoll stehen. Das lässt sich nicht rückgängig machen.</div>`
      : c.deletedAt
      ? `<div class="callout callout-warn"><strong>Im Papierkorb.</strong> Dieser Kunde ist für die Apps inaktiv und wird endgültig gelöscht am ${fmtDay(purgeDueDate(c.deletedAt))}. Im Papierkorb (Menü „Mehr“) lässt er sich wiederherstellen.</div>`
      : ""}
    ${c.mergedInto ? `<div class="callout"><strong>Zusammengeführt.</strong> Dieser Kunde wurde in einen anderen überführt.</div>` : ""}
    <section class="card overview-card" data-fold="overview" aria-labelledby="overview-heading">
      <div class="card-head"><h2 id="overview-heading">Überblick</h2><span class="muted small" id="overview-note"></span></div>
      ${paused
        ? `<p class="muted">Im Papierkorb — Cockpit ausgesetzt.</p>`
        : `<ul class="kpi-grid" id="kpi-row" aria-label="Auf einen Blick" aria-busy="true">${KPI_TILES.map((t) => `<li><div class="kpi"><span class="skeleton-line"></span><span class="kpi-label">${escapeHtml(t.label)}</span></div></li>`).join("")}</ul>
          <div id="risk-list" class="risk-block"></div>`}
    </section>
    <div class="detail-layout">
      <div class="stack">
        <section class="card" data-fold="contacts">
          <div class="card-head"><h2>Ansprechpartner</h2>${c.purgedAt || !can("customers.kontakte") ? "" : `<button type="button" class="btn btn-ghost btn-sm no-print" id="new-contact-btn">${PLUS_ICON} Hinzufügen</button>`}</div>
          ${data.contacts.length === 0
            ? `<p class="muted">Noch keine Ansprechpartner. Der Hauptkontakt erscheint in der Kundenliste und in den Apps.</p>`
            // Kompakt (Nutzerwunsch 2026-09-29): eine Zeile je Ansprechpartner — Name, Funktion,
            // Hauptkontakt-Rollen und Erreichbarkeit hintereinander. Notiz, bevorzugter Kanal und
            // Erreichbarkeitszeiten stehen im Dialog, den die Zeile öffnet (.row-link, Playbook 7a).
            : `<div class="table-wrap"><table class="data-table is-compact is-cards contact-table"><caption class="sr-only">Ansprechpartner</caption>
              <thead><tr><th scope="col">Name</th><th scope="col">Rollen</th><th scope="col">Kontakt</th><th scope="col" class="row-menu-cell no-print"><span class="sr-only">Aktionen</span></th></tr></thead>
              <tbody>${data.contacts.map((k) => `<tr data-row-menu="">
                <td data-label="Name" data-card="title" class="contact-name-cell">${can("customers.kontakte") ? `<button type="button" class="row-link contact-edit" data-id="${escapeHtml(k.id)}">${escapeHtml(k.name)}</button>` : `<strong>${escapeHtml(k.name)}</strong>`}${k.role ? `<span class="muted small"> · ${escapeHtml(k.role)}</span>` : ""}</td>
                <td data-label="Rollen">${contactRolesCompactHtml(k)}</td>
                <td data-label="Kontakt" class="small">${contactLineHtml(k)}</td>
                <td class="row-menu-cell no-print">${contactRowMenuHtml(k, data.contacts)}</td>
              </tr>`).join("")}</tbody>
            </table></div>`}
        </section>

        ${paused || c.purgedAt || c.mergedInto ? "" : onboardingSlotHtml()}

        ${paused ? "" : fristenCardHtml()}

        <section class="card" data-fold="masterdata">
          <div class="card-head"><h2>Stammdaten</h2></div>
          <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
          <div class="field masterdata-tags">
            <span class="field-label">Tags</span>
            <div class="cluster">${tagChips(c.tags)}${c.purgedAt || !can("customers.bearbeiten") ? "" : `<button type="button" class="btn btn-ghost btn-sm no-print" id="tags-btn">Tags ändern</button>`}</div>
          </div>
          ${groupsFieldHtml(c)}
          <div class="field masterdata-logo">
            <span class="field-label">Logo</span>
            <div class="cluster">
              <span class="logo-preview">${data.logo && data.logo.set ? `<img src="/api/customers/${encodeURIComponent(c.id)}/logo?v=${escapeHtml(String(data.logo.updatedAt))}" alt="Logo von ${escapeHtml(c.name)}">` : '<span class="is-empty">Kein Logo — erscheint in PDFs rechts oben, z. B. im Leistungsnachweis.</span>'}</span>
              ${c.purgedAt || !can("customers.bearbeiten") ? "" : `<label class="btn btn-ghost btn-sm no-print" for="logo-file">${data.logo && data.logo.set ? "Ersetzen" : "Logo hochladen"}</label><input id="logo-file" type="file" accept="image/png,image/jpeg" class="sr-only">${data.logo && data.logo.set ? '<button type="button" class="btn btn-ghost btn-sm no-print" id="logo-remove">Entfernen</button>' : ""}`}
            </div>
          </div>
          <div class="field masterdata-notes">
            <span class="field-label">Notizen</span>
            <p class="notes">${c.notes ? escapeHtml(c.notes) : '<span class="is-empty">Keine Notizen.</span>'}</p>
          </div>
        </section>

        ${customFieldDefs.length ? `<section class="card" data-fold="customfields">
          <div class="card-head"><h2>Weitere Angaben</h2>${c.purgedAt || !can("customers.bearbeiten") ? "" : `<button type="button" class="btn btn-ghost btn-sm no-print" id="customfields-btn">Bearbeiten</button>`}</div>
          <dl class="facts">${customFieldDefs.map((f) => `<div><dt>${escapeHtml(f.label)}</dt><dd>${renderCustomFieldValue(f, c.customFields[f.key])}</dd></div>`).join("")}</dl>
        </section>` : ""}

        ${c.purgedAt ? "" : billingCardHtml(c)}

        ${c.purgedAt ? "" : automationCardHtml(c)}

        ${c.purgedAt ? "" : portalCardHtml(c, data.contacts)}
      </div>
      <aside class="stack" aria-label="Zuletzt beim Kunden">
        <section class="card" id="activities-card" data-fold="activities" hidden>
          <div class="card-head"><h2>Letzte Tätigkeiten</h2></div>
          <div id="activities-body"></div>
        </section>
        <section class="card" data-fold="events">
          <div class="card-head"><h2>Ereignisse</h2><span class="muted small">aus allen Apps</span><span id="events-filter"></span></div>
          <div id="events-body">${paused
            ? `<p class="muted">Im Papierkorb — Ereignisse ausgesetzt.</p>`
            : `<div class="loading-state" role="status"><span class="sr-only">Lädt Ereignisse …</span><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`}</div>
        </section>
      </aside>
    </div>
    <div class="stack fold-stack">
      ${paused ? "" : `<details class="fold" id="tools-fold">
        <summary>Alle Apps <span class="fold-count" id="tools-count"></span></summary>
        <div class="fold-body">
          <p class="muted small" id="cockpit-note">${stackText.LOADING}</p>
          <div id="cockpit-body"><div class="loading-state" role="status"><span class="sr-only">Lädt Cockpit …</span><div class="skeleton-line"></div><div class="skeleton-line"></div></div></div>
        </div>
      </details>`}
      ${me.isAdmin && !c.purgedAt ? exportFoldHtml(c) : ""}
      ${changeLogFoldHtml(data)}
      ${data.mergedFrom.length ? `<details class="fold">
        <summary>Hierher zusammengeführt <span class="fold-count">(${data.mergedFrom.length})</span></summary>
        <div class="fold-body"><ul class="list">${data.mergedFrom.map((m) => `<li class="list-row"><span>${escapeHtml(m.name)}</span><span class="muted">${m.number ? identHtml(m.number) : ""}</span></li>`).join("")}</ul></div>
      </details>` : ""}
    </div>
  `;

  // Überblick, Ansprechpartner, Stammdaten, Tätigkeiten und Ereignisse lassen sich einklappen
  // (shared/fold.js, Zustand je Browser). Die Ladefunktionen unten schreiben in die Körper hinein —
  // die IDs bleiben beim Verdrahten erhalten, fold.js verschiebt die Knoten nur.
  window.stackFold?.wire(view, { storageKey: "customers.folds" });
  if (!c.purgedAt) wireStarterInvites(c, data.contacts);
  document.getElementById("tags-btn")?.addEventListener("click", () => openTagsDialog(c));
  document.getElementById("groups-btn")?.addEventListener("click", () => openGroupsDialog(c));
  // Kundenlogo: eigener Upload (PNG/JPEG, ≤ 1 MB), serverseitig geprüft (lib/stack-branding.js).
  document.getElementById("logo-file")?.addEventListener("change", async (ev) => {
    const f = ev.target.files && ev.target.files[0];
    if (!f) return;
    if (!/^image\/(png|jpeg)$/.test(f.type)) { stackDialog.warn("Bitte ein PNG- oder JPEG-Bild wählen."); return; }
    if (f.size > 1024 * 1024) { stackDialog.warn("Das Logo ist größer als 1 MB."); return; }
    let res;
    try {
      res = await fetch(`/api/customers/${encodeURIComponent(c.id)}/logo`, { method: "PUT", headers: { "content-type": f.type }, body: f });
    } catch (e) {
      stackDialog.error(friendlyFetchError(e));
      return;
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { stackDialog.error(friendlyFetchError(null, res, body)); return; }
    stackDialog.notice("Logo gespeichert.");
    render();
  });
  document.getElementById("logo-remove")?.addEventListener("click", async () => {
    if (!(await stackDialog.confirm(`Logo von „${c.name}“ entfernen?`))) return;
    try {
      await api(`/api/customers/${encodeURIComponent(c.id)}/logo`, { method: "DELETE" });
      render();
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
  document.getElementById("customfields-btn")?.addEventListener("click", () => openCustomFieldsDialog(c));
  document.getElementById("billing-btn")?.addEventListener("click", () => openBillingDialog(c));
  wireAutomationCard(c);
  wireContactRowActions(view, c, data.contacts);
  wireChangeLog(c);
  document.getElementById("new-contact-btn")?.addEventListener("click", () => openContactDialog(c.id, null));
  view.querySelectorAll(".contact-edit").forEach((b) => b.addEventListener("click", () => openContactDialog(c.id, data.contacts.find((k) => k.id === b.dataset.id))));
  view.querySelectorAll(".contact-delete").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDelete(`Ansprechpartner „${b.dataset.name}“ entfernen? Er wandert in den Papierkorb (dort wiederherstellbar) und wird nach ${meta.trashDays} Tagen anonymisiert. Portalzugang und Hauptkontakt-Merker entfallen sofort.`, "Entfernen"))) return;
    try {
      await api(`/api/contacts/${encodeURIComponent(b.dataset.id)}`, { method: "DELETE" });
      render();
    } catch (err) {
      stackDialog.error(err.message);
    }
  }));

  // Kundenportal (Ausbau, Review 2026-09-24 "Zusätzlich").
  document.getElementById("portal-toggle")?.addEventListener("change", async (ev) => {
    const turningOn = ev.target.checked;
    const hint = turningOn
      ? "Ab jetzt gilt ein Stichtag: nur ab jetzt neu entstehende Tickets sind im Portal sichtbar (ältere lassen sich einzeln in der Ticketakte freigeben). Der Hauptansprechpartner bekommt automatisch Zugang zu allen Tickets."
      : "Bestehende Zugänge der Ansprechpartner bleiben gespeichert, wirken aber erst wieder, wenn das Portal erneut eingeschaltet wird — der ursprüngliche Stichtag bleibt dabei erhalten.";
    if (!(await stackDialog.confirm(`Kundenportal für „${c.name}“ ${turningOn ? "einschalten" : "ausschalten"}? ${hint}`, { title: "Kundenportal", confirmLabel: turningOn ? "Einschalten" : "Ausschalten" }))) {
      ev.target.checked = !turningOn;
      return;
    }
    try {
      await api(`/api/customers/${encodeURIComponent(c.id)}`, { method: "PUT", body: { portalEnabled: turningOn ? 1 : 0 } });
      render();
    } catch (err) {
      ev.target.checked = !turningOn;
      stackDialog.error(err.message);
    }
  });
  // P9 portal-eins: Bereiche des Portals einzeln schalten. Einschalten fragt nach (macht Inhalte für
  // die Ansprechpartner des Kunden sichtbar), Ausschalten wirkt sofort beim nächsten Portal-Aufruf.
  view.querySelectorAll(".portal-section-toggle").forEach((box) => box.addEventListener("change", async (ev) => {
    const key = ev.target.dataset.section;
    const on = ev.target.checked;
    if (on && !(await stackDialog.confirm(`Bereich „${PORTAL_SECTION_LABELS[key]}“ im Kundenportal von „${c.name}“ einschalten? Sichtbar wird nur, was in der jeweiligen App ausdrücklich für das Kundenportal markiert ist.`, { title: "Kundenportal", confirmLabel: "Einschalten" }))) {
      ev.target.checked = false;
      return;
    }
    try {
      await api(`/api/customers/${encodeURIComponent(c.id)}/portal-sections`, { method: "PUT", body: { [key]: on } });
      render();
    } catch (err) {
      ev.target.checked = !on;
      stackDialog.error(err.message);
    }
  }));
  view.querySelectorAll(".portal-access-select").forEach((sel) => sel.addEventListener("change", async (ev) => {
    try {
      await api(`/api/contacts/${encodeURIComponent(ev.target.dataset.id)}`, { method: "PUT", body: { portalAccess: ev.target.value } });
      render();
    } catch (err) {
      stackDialog.error(err.message);
      render();
    }
  }));
  view.querySelectorAll(".portal-invite-btn").forEach((b) => b.addEventListener("click", async () => {
    if (!(await stackDialog.confirm(`Einladung zum Kundenportal an „${b.dataset.name}“ senden?`, { title: "Einladung senden", confirmLabel: "Senden" }))) return;
    try {
      await api(`/api/contacts/${encodeURIComponent(b.dataset.id)}/invite`, { method: "POST" });
      stackDialog.notice("Einladung wurde verschickt.");
    } catch (err) {
      stackDialog.error(err.message);
    }
  }));
  view.querySelectorAll(".portal-revoke-btn").forEach((b) => b.addEventListener("click", async () => {
    if (!(await stackDialog.confirm(`Alle Portal-Sitzungen von „${b.dataset.name}“ sofort beenden? Der Kontakt muss sich danach neu anmelden.`, { title: "Sitzungen beenden", confirmLabel: "Beenden" }))) return;
    try {
      await api(`/api/contacts/${encodeURIComponent(b.dataset.id)}/revoke-sessions`, { method: "POST" });
      stackDialog.notice("Sitzungen wurden beendet.");
    } catch (err) {
      stackDialog.error(err.message);
    }
  }));
  // "zuletzt angemeldet" je Kontakt: lazy, nach dem eigentlichen Rendern -- ein nicht erreichbares
  // Portal soll die Kundenakte selbst nicht verzögern oder abbrechen lassen.
  // Nur mit dem Recht „Kundenportal“: ohne es antwortet der Server 403 (Konsolenfehler bei jedem Kontakt, Welle 3b).
  if (can("customers.portal")) view.querySelectorAll("[id^='portal-lastlogin-']").forEach((el) => {
    const contactId = el.id.replace("portal-lastlogin-", "");
    api(`/api/contacts/${encodeURIComponent(contactId)}/activity`)
      .then((a) => { if (a.lastLoginAt) el.textContent = `zuletzt angemeldet ${fmtDate(a.lastLoginAt)}`; })
      .catch(() => {});
  });

  if (!paused) {
    loadCockpit(c.id);
    loadDeadlines(c.id);
    loadEvents(c.id);
    setShellCustomer(c);
    // P13 on-offboarding: „Kunde einrichten" (lifecycle.js).
    if (!c.purgedAt && !c.mergedInto) loadOnboarding(c);
  }
  if (me.isAdmin && !c.purgedAt) wireExport(c);
}

// Kundenkontext: die Kundenakte meldet ihren Kunden an die Shell. Seit 2026-09-23 setzt das den
// Kundenchip nicht mehr von selbst (er bleibt leer, bis jemand einen Kunden wählt); ist schon einer
// gewählt, folgt der Chip. followCustomer() pflegt auch „Zuletzt geöffnet"; ohne Shell bleibt
// rememberCustomer().
function setShellCustomer(c) {
  const shell = window.stackShell;
  if (shell && typeof shell.followCustomer === "function") {
    shell.followCustomer({ id: c.id, name: c.name, number: c.number || "" });
    return;
  }
  rememberCustomer(c);
}

// „Zuletzt geöffnet" der Console. Läuft über /api/console/*, das nur hinter Caddy erreichbar ist
// (dort setzt das Snippet das Console-Geheimnis). Ohne Caddy — lokale Prüfung — scheitert der
// Aufruf still; er ist Beiwerk, keine Voraussetzung für die Kundenakte.
function rememberCustomer(c) {
  fetch("/api/console/recent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ customer: { id: c.id, name: c.name, number: c.number } }),
  }).catch(() => {});
}

// Eine Zeile in den Werkzeug-Kacheln und in der Risikoliste: zweispaltiges Raster, Bezeichnung
// links, kurzer Wert rechtsbündig (tabular-nums), darunter über die ganze Breite die Etiketten
// und die Metazeile. Aufbereitung (Übersetzung der Modul-`meta`) in kpi.js → cockpitRow().
// Zustand immer als Zeichen + Wort, die Farbe kommt nur dazu (Bauregel 21).
function cockpitRowHtml(item, { app = "" } = {}) {
  const r = cockpitRow(item);
  const label = r.url
    ? `<a href="${escapeHtml(r.url)}">${escapeHtml(r.label)}</a>`
    : escapeHtml(r.label);
  const signed = (text) => `${r.sign ? `<span aria-hidden="true">${r.sign}</span> ` : ""}${escapeHtml(text)}`;
  const badges = r.badges.map((b) => `<span class="badge${TONE_STATE[b.tone] ? ` ${TONE_STATE[b.tone]}` : ""}">${escapeHtml(b.text)}</span>`).join("");
  const meta = [r.meta, app].filter(Boolean).map(escapeHtml).join(" · ");
  const sub = badges || r.detail || meta
    ? `<span class="cockpit-sub">${badges}${r.detail ? `<span class="cockpit-detail">${signed(r.detail)}</span>` : ""}${meta ? `<span class="cockpit-meta">${meta}</span>` : ""}</span>`
    : "";
  return `<li class="cockpit-row${TONE_STATE[r.tone] ? ` ${TONE_STATE[r.tone]}` : ""}"><span class="cockpit-label">${label}</span>${r.value ? `<span class="cockpit-value">${signed(r.value)}</span>` : ""}${sub}</li>`;
}

// Risiken im Überblick: was die Module als kritisch/Warnung melden, kritisch zuerst, höchstens 6.
function renderRisks(apps) {
  const box = document.getElementById("risk-list");
  if (!box) return;
  const risks = riskItems(apps);
  if (!risks.length) {
    box.innerHTML = `<p class="risk-none">${okText("Keine Risiken")} <span class="muted small">Keine App meldet etwas Kritisches.</span></p>`;
    return;
  }
  const worst = risks.some((r) => r.severity === "critical");
  const more = risks.length > 6 ? `<p class="muted small">… und ${risks.length - 6} weitere unter „Alle Apps“.</p>` : "";
  box.innerHTML = `<h3 class="risk-head"><span class="badge ${worst ? "st-crit" : "st-warn"}">${worst ? "✕" : "!"} ${risks.length} ${risks.length === 1 ? "Risiko" : "Risiken"}</span></h3>
    <ul class="cockpit-items risk-items">${risks.slice(0, 6).map((r) => cockpitRowHtml(r, { app: r.app })).join("")}</ul>${more}`;
}

function toolTileHtml(a) {
  const head = `<span class="cockpit-app">${escapeHtml(a.label)}</span>`;
  if (!a.ok) return `<li class="cockpit-tile st-none">${head}<span class="st-text st-none">✕ nicht erreichbar</span></li>`;
  if (!a.items.length) return `<li class="cockpit-tile">${head}<span class="is-empty">keine Einträge</span></li>`;
  const worst = a.items.some((i) => i.severity === "critical") ? " st-crit" : a.items.some((i) => i.severity === "warning") ? " st-warn" : "";
  return `<li class="cockpit-tile${worst}">${head}<ul class="cockpit-items">${a.items.map((i) => cockpitRowHtml(i)).join("")}</ul></li>`;
}

async function loadCockpit(id) {
  const body = document.getElementById("cockpit-body");
  const note = document.getElementById("cockpit-note");
  const overviewNote = document.getElementById("overview-note");
  const kpiRow = document.getElementById("kpi-row");
  if (!body) return;
  let data;
  try {
    data = await api(`/api/customers/${encodeURIComponent(id)}/cockpit`);
  } catch (err) {
    body.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    if (note) note.textContent = "";
    if (kpiRow) {
      kpiRow.removeAttribute("aria-busy");
      kpiRow.innerHTML = `<li><div class="kpi st-none"><span class="kpi-value">—</span><span class="kpi-label">Cockpit</span><span class="kpi-meta">✕ ${escapeHtml(err.message)}</span></div></li>`;
    }
    return;
  }
  if (!document.getElementById("cockpit-body")) return;
  // Werkzeug-Kacheln ohne die Tätigkeiten — die stehen in der eigenen Karte „Letzte Tätigkeiten".
  // Ohne Recht „RMM ansehen“ führt „Offene Alarme“ in doku nur zu „Kein Zugriff“ (F2): Kachel weglassen.
  const visible = can("rmm.view") ? data.apps : withoutRmmItems(data.apps);
  const apps = visible.map((a) => ({ ...a, items: (a.items || []).filter((i) => i.kind !== "activity") }));
  renderKpis(buildKpis(visible, { centralId: id, appUrl }));
  renderActivities(activityItems(visible));
  const reachable = apps.filter((a) => a.ok).length;
  if (note) note.textContent = `${reachable} von ${apps.length} Apps erreichbar · Stand ${fmtDate(data.checkedAt)}`;
  if (overviewNote) overviewNote.textContent = `Stand ${fmtDate(data.checkedAt)}`;
  const count = document.getElementById("tools-count");
  if (count) count.textContent = reachable === apps.length ? `(${apps.length})` : `(${apps.length}, ${apps.length - reachable} nicht erreichbar)`;
  body.innerHTML = `<ul class="cockpit-grid">${apps.map(toolTileHtml).join("")}</ul>`;
  renderRisks(apps);
}

// Kacheln „auf einen Blick": ganze Kachel ist der Link ins Modul (gleicher Tab — der Kundenkontext
// ist gesetzt, das Modul zeigt denselben Kunden). Zustand als Zeichen + Wort, Farbe nur zusätzlich.
// Kennzahlen-Kacheln aus shared/tokens.css (.kpi-grid/.kpi, Design-Runde 2): Zahl oben, Modul
// darunter, Zustandswort als Metazeile. Bei crit/warn setzt tokens.css das Zeichen (✕ / !) vor das
// Wort; die übrigen Zeichen aus kpi.js (✓, –) bleiben vor dem Wert.
const KPI_TONE = { crit: "st-crit", warn: "st-warn", ok: "st-ok", neutral: "is-info", none: "st-none", down: "st-none" };
function kpiItemHtml(t) {
  // Gesund mit Wert 0 (keine offenen Tickets, keine Fristen): „0 ist nie grün“ — grau, ohne Streifen und Häkchen.
  const quiet = t.state === "ok" && /^0$/.test(String(t.value).trim());
  const tone = quiet ? "" : KPI_TONE[t.state] || "";
  const sign = !quiet && t.sign && t.state !== "crit" && t.state !== "warn" ? `<span aria-hidden="true">${escapeHtml(t.sign)} </span>` : "";
  const inner = `<span class="kpi-value">${sign}${escapeHtml(t.value)}</span>
      <span class="kpi-label">${escapeHtml(t.label)}</span>
      ${t.sub ? `<span class="kpi-meta">${escapeHtml(t.sub)}</span>` : ""}`;
  const cls = `kpi${tone ? ` ${tone}` : ""}${quiet ? " is-quiet" : ""}`;
  return `<li${t.key === "fristen" ? ' data-kpi="fristen"' : ""}>${t.url ? `<a class="${cls}" href="${escapeHtml(t.url)}">${inner}</a>` : `<div class="${cls}">${inner}</div>`}</li>`;
}
function renderKpis(tiles) {
  const row = document.getElementById("kpi-row");
  if (!row) return;
  row.removeAttribute("aria-busy");
  // Die Fristen-Kachel kommt aus einer eigenen Abfrage (loadDeadlines) und bleibt bei jedem Neuzeichnen erhalten.
  row.innerHTML = (fristenKpiTile ? tiles.concat([fristenKpiTile]) : tiles).map(kpiItemHtml).join("");
}
// Setzt/ersetzt die Fristen-Kachel, sobald die Cockpit-Kacheln schon stehen; sonst zeichnet renderKpis sie mit.
function setFristenKpi(tile) {
  fristenKpiTile = tile;
  const row = document.getElementById("kpi-row");
  if (!row || row.hasAttribute("aria-busy")) return;
  const existing = row.querySelector('li[data-kpi="fristen"]');
  if (existing) existing.remove();
  row.insertAdjacentHTML("beforeend", kpiItemHtml(tile));
}

// --- Fristen (Paket P17 fristen) ---------------------------------------------------------------------
// Alle Fristen dieses Kunden aus doku, status, tickets und emergency in einer Tabelle. Geladen wird
// einmal für 365 Tage; Art und Zeitraum filtern im Browser, die Kennzahl „≤ 30 Tage" zählt aus
// derselben Antwort. Ein Modul, das nicht antwortet, steht als Wort unter der Tabelle (nie eine stille
// Null); Module ohne Berechtigung des Nutzers werden serverseitig gar nicht erst gefragt.
function fristenCardHtml() {
  return `<section class="card" id="deadlines-card" data-fold="deadlines" aria-labelledby="deadlines-heading">
          <div class="card-head"><h2 id="deadlines-heading">Fristen</h2><span class="muted small" id="deadlines-note"></span></div>
          <div class="list-toolbar no-print" id="deadlines-filter" role="group" aria-label="Fristen filtern" hidden>
            <div class="list-toolbar-filters">
              <label class="sr-only" for="dl-kind">Art</label>
              <select id="dl-kind"><option value="">Alle Arten</option></select>
              <label class="sr-only" for="dl-days">Zeitraum</label>
              <select id="dl-days">${FRISTEN.RANGES.map((d) => `<option value="${d}"${d === 90 ? " selected" : ""}>nächste ${d} Tage</option>`).join("")}</select>
            </div>
          </div>
          <div id="deadlines-body"><div class="loading-state" role="status"><span class="sr-only">Lädt Fristen …</span><div class="skeleton-line"></div><div class="skeleton-line"></div></div></div>
        </section>`;
}

async function loadDeadlines(id) {
  const body = document.getElementById("deadlines-body");
  if (!body) return;
  let data;
  try {
    data = await api(`/api/customers/${encodeURIComponent(id)}/deadlines?days=365`);
  } catch (err) {
    body.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    setFristenKpi({ key: "fristen", label: "Fristen ≤ 30 Tage", url: null, state: "down", sign: "✕", value: "—", sub: "nicht erreichbar" });
    return;
  }
  if (!document.getElementById("deadlines-body")) return;
  const items = Array.isArray(data.items) ? data.items : [];
  const degraded = Array.isArray(data.degraded) ? data.degraded : [];
  setFristenKpi(FRISTEN.kpiTile({ due30: data.due30, overdue: data.overdue, degraded, total: data.total }));
  const kindSel = document.getElementById("dl-kind");
  const daysSel = document.getElementById("dl-days");
  const note = document.getElementById("deadlines-note");
  kindSel.innerHTML = `<option value="">Alle Arten</option>${FRISTEN.kindsOf(items).map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(FRISTEN.kindLabel(k))}</option>`).join("")}`;
  document.getElementById("deadlines-filter").hidden = false;
  const draw = () => {
    const days = Number(daysSel.value) || 90;
    const list = FRISTEN.filterItems(items, { kind: kindSel.value, days });
    const warn = FRISTEN.degradedText(degraded);
    body.innerHTML = `${list.length ? FRISTEN.tableHtml(list) : FRISTEN.emptyHtml({ days, degraded: [] })}${warn ? `<p class="muted small" role="status">✕ ${escapeHtml(warn)}</p>` : ""}`;
    if (note) note.textContent = `${list.length} ${list.length === 1 ? "Frist" : "Fristen"} · Stand ${fmtDate(data.checkedAt)}`;
  };
  kindSel.addEventListener("change", draw);
  daysSel.addEventListener("change", draw);
  draw();
}

// „Letzte Tätigkeiten" aus der tickets-Antwort (kind "activity"). Liefert tickets keine, bleibt
// die Karte verborgen — die Ereignisse darunter erzählen dann den Verlauf.
function renderActivities(items) {
  const card = document.getElementById("activities-card");
  const body = document.getElementById("activities-body");
  if (!card || !body) return;
  if (!items.length) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  body.innerHTML = `<ul class="timeline activity-list">${items.map((i) => {
    const m = i.meta || {};
    const when = [m.date, m.author].filter(Boolean).map((v) => escapeHtml(String(v))).join(" · ");
    const label = i.url ? `<a href="${escapeHtml(i.url)}">${escapeHtml(i.label)}</a>` : escapeHtml(i.label);
    return `<li>${when ? `<span class="when">${when}</span>` : ""}<span>${label} <span class="muted">· ${escapeHtml(String(i.value))}</span>${m.ticket ? ` <span class="muted">${identHtml(m.ticket)}</span>` : ""}</span></li>`;
  }).join("")}</ul>`;
}

// Titel und Schwere kommen aus dem Ereigniskatalog des Servers (client/stack-events.js) — der
// Browser führt keine zweite Liste. Schwere immer als Zeichen UND Wort, Farbe nur zusätzlich.
const EVENT_TONE = {
  critical: ["st-crit", "✕ kritisch"],
  warning: ["st-warn", "! Warnung"],
  ok: ["st-ok", "✓ in Ordnung"],
  info: ["badge-info", "– Hinweis"],
};
// Apps, die in dieser Kundenakte schon Ereignisse hatten — die Auswahl des Filters.
const eventApps = new Map();

// Die Timeline läuft über /api/console/timeline und ist deshalb nur hinter Caddy erreichbar.
// Fällt sie aus, sagt die Karte das — die Kundenakte bleibt vollständig nutzbar.
async function loadEvents(id, app = "") {
  const body = document.getElementById("events-body");
  if (!body) return;
  let data;
  try {
    const res = await fetch(`/api/console/timeline?customer=${encodeURIComponent(id)}&limit=10${app ? `&app=${encodeURIComponent(app)}` : ""}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch {
    body.innerHTML = `<p class="muted">Timeline nicht verfügbar.</p>`;
    return;
  }
  if (!document.getElementById("events-body")) return;
  // App-Filter aus ALLEN Apps mit Ereignissen dieses Kunden (data.apps, Server), nicht nur aus den
  // zehn neuesten Einträgen; ältere Server ohne `apps` liefern die Liste wie bisher aus den Einträgen.
  if (Array.isArray(data.apps)) {
    eventApps.clear();
    for (const a of data.apps) eventApps.set(a.app, a.label || a.app);
  } else if (!app) {
    eventApps.clear();
    for (const e of data.events || []) eventApps.set(e.app, e.appLabel || e.app);
  }
  renderEventFilter(id, app);
  if (!data.events || !data.events.length) {
    body.innerHTML = `<p class="muted">${app ? "Keine Ereignisse aus dieser App." : "Noch keine Ereignisse zu diesem Kunden."}</p>`;
    return;
  }
  body.innerHTML = `<ul class="timeline">${data.events.map((e) => {
    const label = e.title || e.type;
    const [toneClass, toneWord] = EVENT_TONE[e.severity] || EVENT_TONE.info;
    const toneHtml = e.severity === "ok" ? `<span class="st-text st-ok is-quiet">${escapeHtml(toneWord)}</span>` : `<span class="badge ${toneClass}">${escapeHtml(toneWord)}</span>`;
    const subject = e.subject && e.subject.label
      ? (e.subject.url ? ` <a href="${escapeHtml(e.subject.url)}">${escapeHtml(e.subject.label)}</a>` : ` ${escapeHtml(e.subject.label)}`)
      : "";
    // Meldet eine App selbst (Akteur = Dienst, Name = Kürzel), steht nur ihr Anzeigename da – einmal, nicht „tickets · Service Desk“.
    const appShown = e.appLabel || window.stack.appName(e.app);
    const actorName = e.actor && e.actor.name ? (e.actor.kind === "user" ? e.actor.name : window.stack.appName(e.actor.name)) : "";
    const who = actorName && actorName !== appShown ? ` <span class="muted">· ${escapeHtml(actorName)}</span>` : "";
    return `<li><span class="when">${fmtDate(Date.parse(e.ts))}</span><span>${toneHtml} ${escapeHtml(label)}${subject}${who} <span class="muted">· ${escapeHtml(appShown)}</span></span></li>`;
  }).join("")}</ul>`;
}

// Filter nach App über der Liste (erst ab zwei Apps sinnvoll). Der Server filtert ohnehin nur
// innerhalb der Module, die der Nutzer sehen darf.
function renderEventFilter(id, app) {
  const slot = document.getElementById("events-filter");
  if (!slot) return;
  if (eventApps.size < 2 && !app) {
    slot.innerHTML = "";
    return;
  }
  const options = [["", "Alle Apps"], ...[...eventApps.entries()].sort((a, b) => a[1].localeCompare(b[1], "de"))];
  slot.innerHTML = `<label class="sr-only" for="events-app">Ereignisse nach App filtern</label><select id="events-app">${options
    .map(([v, l]) => `<option value="${escapeHtml(v)}"${v === app ? " selected" : ""}>${escapeHtml(l)}</option>`).join("")}</select>`;
  slot.querySelector("select").addEventListener("change", (ev) => loadEvents(id, ev.target.value));
}

// --- Dialoge: Kunde, Kontakt, Tags, Merge ------------------------------------------------------------
// Breiter Dialog mit thematischen Bereichen nebeneinander (Nutzermeldung 2026-09-29: vorher eine
// schmale, lange Spalte). .dialog-card.is-form und .field-groups kommen aus tokens.css.
async function openCustomerDialog(existing) {
  const c = existing || {};
  await loadStaff();
  const overlay = stackDialog.open(`
    <h2>${existing ? "Kunde bearbeiten" : "Kunde anlegen"}</h2>
    <form id="customer-form">
      <div class="field-groups">
        <fieldset class="field-group">
          <legend>Stammdaten</legend>
          ${field(`<label for="cf-name">Name <span aria-hidden="true">*</span></label>`, `<input id="cf-name" required maxlength="160" value="${escapeHtml(c.name || "")}" placeholder="Musterbau GmbH">`, `<span class="hint">Der Name ist der Schlüssel, über den die Apps ihre Kunden zuordnen.</span>`)}
          <div class="field-row">
            ${field(`<label for="cf-short">Kurzname</label>`, `<input id="cf-short" maxlength="60" value="${escapeHtml(c.shortName || "")}">`)}
            ${field(`<label for="cf-status">Status</label>`, `<select id="cf-status">${meta.statuses.map((s) => `<option value="${s}" ${(c.status || "aktiv") === s ? "selected" : ""}>${escapeHtml(STATUS_LABELS[s] || s)}</option>`).join("")}</select>`)}
          </div>
          <div class="field-row">
            ${field(`<label for="cf-industry">Branche</label>`, `<input id="cf-industry" list="cf-industries" maxlength="80" value="${escapeHtml(c.industry || "")}"><datalist id="cf-industries">${meta.industries.map((i) => `<option value="${escapeHtml(i)}"></option>`).join("")}</datalist>`)}
            ${field(`<label for="cf-owner">Zuständig</label>`, `<select id="cf-owner" data-search>${staffOptionsHtml(c.owner || "", "— niemand —")}</select>`, staffCache && !staffCache.directory ? `<span class="hint">Benutzerverzeichnis gerade nicht erreichbar — nur bekannte Namen.</span>` : "")}
          </div>
        </fieldset>
        <fieldset class="field-group">
          <legend>Kontakt</legend>
          <div class="field-row">
            ${field(`<label for="cf-email">E-Mail</label>`, `<input id="cf-email" type="email" maxlength="254" value="${escapeHtml(c.email || "")}">`)}
            ${field(`<label for="cf-phone">Telefon</label>`, `<input id="cf-phone" maxlength="40" value="${escapeHtml(c.phone || "")}">`)}
          </div>
          ${field(`<label for="cf-website">Website</label>`, `<input id="cf-website" maxlength="200" value="${escapeHtml(c.website || "")}" placeholder="musterbau.example">`)}
        </fieldset>
        <fieldset class="field-group">
          <legend>Anschrift</legend>
          ${field(`<label for="cf-street">Straße</label>`, `<input id="cf-street" maxlength="120" value="${escapeHtml(c.street || "")}">`)}
          <div class="field-row address-row">
            ${field(`<label for="cf-zip">PLZ</label>`, `<input id="cf-zip" maxlength="20" value="${escapeHtml(c.zip || "")}">`)}
            ${field(`<label for="cf-city">Ort</label>`, `<input id="cf-city" maxlength="80" value="${escapeHtml(c.city || "")}">`)}
            ${field(`<label for="cf-country">Land</label>`, `<input id="cf-country" maxlength="60" value="${escapeHtml(c.country || "DE")}">`)}
          </div>
        </fieldset>
        <fieldset class="field-group">
          <legend>Steuer und Abrechnung</legend>
          ${field(`<label for="cf-vat">USt-ID</label>`, `<input id="cf-vat" maxlength="40" value="${escapeHtml(c.vatId || "")}">`, `<span class="hint">Debitor, Rechnungsanschrift und Zahlungsziel stehen in der Karte „Abrechnung" der Kundenakte.</span>`)}
        </fieldset>
        <fieldset class="field-group is-full">
          <legend>Notizen</legend>
          ${field(`<label for="cf-notes" class="sr-only">Notizen</label>`, `<textarea id="cf-notes" rows="3" maxlength="5000">${escapeHtml(c.notes || "")}</textarea>`)}
        </fieldset>
      </div>
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Kunde anlegen"}</button>
      </div>
    </form>
  `, { className: "is-form" });
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#customer-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      name: overlay.querySelector("#cf-name").value,
      shortName: overlay.querySelector("#cf-short").value,
      status: overlay.querySelector("#cf-status").value,
      industry: overlay.querySelector("#cf-industry").value,
      website: overlay.querySelector("#cf-website").value,
      email: overlay.querySelector("#cf-email").value,
      phone: overlay.querySelector("#cf-phone").value,
      street: overlay.querySelector("#cf-street").value,
      zip: overlay.querySelector("#cf-zip").value,
      city: overlay.querySelector("#cf-city").value,
      country: overlay.querySelector("#cf-country").value,
      vatId: overlay.querySelector("#cf-vat").value,
      owner: overlay.querySelector("#cf-owner").value,
      notes: overlay.querySelector("#cf-notes").value,
    };
    try {
      if (existing) {
        await api(`/api/customers/${encodeURIComponent(existing.id)}`, { method: "PUT", body });
        overlay.close();
        render();
      } else {
        const r = await api("/api/customers", { method: "POST", body });
        overlay.close();
        navigate(`#/kunden/${r.customer.id}`);
      }
    } catch (err) {
      // Doppelter Name: die Meldung hängt am Namensfeld (aria-invalid, Fokus), sonst steht sie über den Knöpfen.
      if (err.existing) stackDialog.fieldError(overlay, `${err.message}: ${err.existing.name} (${err.existing.number || "ohne Nummer"})`, "cf-name");
      else stackDialog.fieldError(overlay, err.message);
    }
  });
}

function openContactDialog(customerId, existing) {
  const k = existing || {};
  const portalContact = !!existing && !!k.portalAccess && k.portalAccess !== "none";
  const overlay = stackDialog.open(`
    <h2>${existing ? "Ansprechpartner bearbeiten" : "Ansprechpartner hinzufügen"}</h2>
    <form id="contact-form" class="stack">
      ${field(`<label for="kf-name">Name <span aria-hidden="true">*</span></label>`, `<input id="kf-name" required maxlength="120" value="${escapeHtml(k.name || "")}">`)}
      <div class="field-row">
        ${field(`<label for="kf-role">Funktion</label>`, `<input id="kf-role" maxlength="80" value="${escapeHtml(k.role || "")}" placeholder="Verwaltungsleitung">`)}
        ${field(`<label for="kf-email">E-Mail</label>`, `<input id="kf-email" type="email" maxlength="254" value="${escapeHtml(k.email || "")}"${portalContact && !can("customers.portal") ? " readonly aria-describedby=\"kf-email-hint\"" : ""}>`)}
      </div>
      ${portalContact ? `<p class="muted small" id="kf-email-hint">${can("customers.portal") ? "Dieser Ansprechpartner hat Portalzugang. Eine neue Adresse beendet alle Portal-Sitzungen, die bisherige Adresse bekommt einen Hinweis." : "Dieser Ansprechpartner hat Portalzugang. Die Adresse ändert nur, wer das Kundenportal freischalten darf."}</p>` : ""}
      <div class="field-row">
        ${field(`<label for="kf-phone">Telefon</label>`, `<input id="kf-phone" maxlength="40" value="${escapeHtml(k.phone || "")}">`)}
        ${field(`<label for="kf-mobile">Mobil</label>`, `<input id="kf-mobile" maxlength="40" value="${escapeHtml(k.mobile || "")}">`)}
      </div>
      ${contactFormExtrasHtml(k)}
      ${field(`<label for="kf-notes">Notiz</label>`, `<textarea id="kf-notes" rows="2" maxlength="2000">${escapeHtml(k.notes || "")}</textarea>`)}
      <label class="check"><input type="checkbox" id="kf-primary" ${k.isPrimary ? "checked" : ""}> Hauptkontakt (erscheint in der Kundenliste und in den Apps)</label>
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.close());
  wireContactFormExtras(overlay);
  overlay.querySelector("#contact-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      name: overlay.querySelector("#kf-name").value,
      role: overlay.querySelector("#kf-role").value,
      email: overlay.querySelector("#kf-email").value,
      phone: overlay.querySelector("#kf-phone").value,
      mobile: overlay.querySelector("#kf-mobile").value,
      notes: overlay.querySelector("#kf-notes").value,
      isPrimary: overlay.querySelector("#kf-primary").checked,
      ...readContactFormExtras(overlay),
    };
    if (portalContact && body.email.trim().toLowerCase() !== String(k.email || "").trim().toLowerCase()) {
      const ok = await stackDialog.confirm(`Die Anmeldelinks für das Kundenportal gehen danach an „${body.email.trim() || "keine Adresse"}“. Alle Portal-Sitzungen von ${k.name} werden beendet, die bisherige Adresse bekommt einen Hinweis.`, { title: "Adresse eines Portal-Kontakts ändern?", confirmLabel: "Adresse ändern" });
      if (!ok) return;
    }
    try {
      if (existing) await api(`/api/contacts/${encodeURIComponent(existing.id)}`, { method: "PUT", body });
      else await api(`/api/customers/${encodeURIComponent(customerId)}/contacts`, { method: "POST", body });
      overlay.close();
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

function openTagsDialog(customer) {
  const current = new Set((customer.tags || []).map((t) => t.toLowerCase()));
  // Tags außerhalb des Katalogs (Altbestand/Import). Neue legen nur Administratoren an — normale
  // Nutzer sehen das Freitextfeld nur, damit vorhandene Sondertags nicht verloren gehen.
  const extras = (customer.tags || []).filter((t) => !tagsCache.some((x) => x.name.toLowerCase() === t.toLowerCase()));
  const adminHint = '<p class="hint">Fehlt ein Tag? Neue Tags legt die Administration unter Einstellungen → Kundenstamm an.</p>';
  const extraField = can("customers.tags-neu")
    ? field(`<label for="tf-extra">Neue oder weitere Tags</label>`, `<input id="tf-extra" type="text" data-tag-input placeholder="Tag eingeben, Enter übernimmt" value="${escapeHtml(extras.join(", "))}">`)
    : extras.length
      ? field(`<label for="tf-extra">Bereits vergebene Sondertags</label>`, `<input id="tf-extra" type="text" data-tag-input placeholder="Zum Entfernen „×“ am Tag" value="${escapeHtml(extras.join(", "))}">`) + adminHint
      : adminHint;
  const overlay = stackDialog.open(`
    <h2>Tags von ${escapeHtml(customer.name)}</h2>
    <form id="tags-form" class="stack">
      ${tagsCache.length === 0 ? (can("customers.tags-neu") ? '<p class="muted">Es gibt noch keine Tags. Unten eintragen oder zentral unter Einstellungen → Kundenstamm anlegen.</p>' : '<p class="muted">Es gibt noch keine Tags.</p>') : `<div class="field"><span class="field-label">Vorschläge</span><div class="chips">${tagsCache.map((t, i) => `<label class="chip chip-check tag-${escapeHtml(t.color || "grau")}"><input type="checkbox" id="tag-${i}" value="${escapeHtml(t.name)}" ${current.has(t.name.toLowerCase()) ? "checked" : ""}> ${escapeHtml(t.name)}</label>`).join("")}</div></div>`}
      ${extraField}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#tags-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const picked = [...overlay.querySelectorAll('.chip-check input[type="checkbox"]')].filter((i) => i.checked).map((i) => i.value);
    const extraInput = overlay.querySelector("#tf-extra");
    const extra = extraInput ? extraInput.value.split(",").map((s) => s.trim()).filter(Boolean) : [];
    try {
      await api(`/api/customers/${encodeURIComponent(customer.id)}`, { method: "PUT", body: { tags: picked.concat(extra) } });
      overlay.close();
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// --- Weitere Angaben (Zusatzfelder) ------------------------------------------------------------------
function renderCustomFieldValue(def, value) {
  if (value === undefined || value === null || value === "") return '<span class="is-empty">—</span>';
  if (def.type === "bool") return value ? okText("Ja") : offText("Nein");
  if (def.type === "date") return escapeHtml(fmtDay(Date.parse(`${value}T00:00:00`)));
  if (def.type === "link") return `<a href="${escapeHtml(value)}" target="_blank" rel="noopener noreferrer">${escapeHtml(value)} ${EXTERNAL_ICON}</a>`;
  if (def.type === "multiline") return `<p class="notes">${escapeHtml(value)}</p>`;
  if (def.type === "number") return `<span class="mono">${escapeHtml(String(value))}</span>`;
  return escapeHtml(String(value));
}

function customFieldInputHtml(f, value) {
  const id = "cf-x-" + f.key;
  const req = f.required ? ' <span aria-hidden="true">*</span>' : "";
  const label = `<label for="${id}">${escapeHtml(f.label)}${req}</label>`;
  if (f.type === "bool") {
    return `<label class="check"><input type="checkbox" id="${id}" ${value ? "checked" : ""}> ${escapeHtml(f.label)}</label>`;
  }
  if (f.type === "multiline") {
    return field(label, `<textarea id="${id}" rows="3" maxlength="5000">${escapeHtml(value || "")}</textarea>`);
  }
  if (f.type === "select") {
    return field(label, `<select id="${id}"><option value="">– Bitte wählen –</option>${(f.options || []).map((o) => `<option value="${escapeHtml(o)}" ${value === o ? "selected" : ""}>${escapeHtml(o)}</option>`).join("")}</select>`);
  }
  if (f.type === "date") {
    return field(label, `<input id="${id}" type="date" value="${escapeHtml(value || "")}">`);
  }
  if (f.type === "number") {
    return field(label, `<input id="${id}" type="number" step="any" value="${value == null ? "" : escapeHtml(String(value))}">`);
  }
  if (f.type === "link") {
    return field(label, `<input id="${id}" type="text" maxlength="300" value="${escapeHtml(value || "")}" placeholder="https://…">`);
  }
  return field(label, `<input id="${id}" type="text" maxlength="300" value="${escapeHtml(value || "")}">`);
}

function openCustomFieldsDialog(customer) {
  if (!customFieldDefs.length) return;
  const values = customer.customFields || {};
  const overlay = stackDialog.open(`
    <h2>Weitere Angaben von ${escapeHtml(customer.name)}</h2>
    <form id="customfields-form" class="stack">
      ${customFieldDefs.map((f) => customFieldInputHtml(f, values[f.key])).join("")}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#customfields-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = { values: {} };
    for (const f of customFieldDefs) {
      const el = overlay.querySelector("#cf-x-" + f.key);
      if (!el) continue;
      body.values[f.key] = f.type === "bool" ? el.checked : el.value;
    }
    try {
      await api(`/api/customers/${encodeURIComponent(customer.id)}/custom-fields`, { method: "PUT", body });
      overlay.close();
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

async function openMergeDialog(customer, preselectTarget = "") {
  const all = (await api("/api/customers")).customers.filter((c) => c.id !== customer.id);
  const overlay = stackDialog.open(`
    <h2>Zusammenführen</h2>
    <p class="muted">„${escapeHtml(customer.name)}“ wird in einen anderen Kunden überführt. Das Ziel behält seine Kundennummer; dieser Kunde bleibt als Verweis stehen, damit die Apps ihre Einträge umhängen können.</p>
    <form id="merge-form" class="stack">
      ${field(`<label for="mf-target">Zielkunde <span aria-hidden="true">*</span></label>`, `<select id="mf-target" required><option value="">— Ziel wählen —</option>${all.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}${c.number ? ` (${identHtml(c.number)})` : ""}</option>`).join("")}</select>`)}
      <div id="merge-preview"></div>
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="mf-submit" disabled>Zusammenführen</button>
      </div>
    </form>
  `);
  const target = overlay.querySelector("#mf-target");
  const preview = overlay.querySelector("#merge-preview");
  const submit = overlay.querySelector("#mf-submit");
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.close());
  target.addEventListener("change", loadPreview);
  // Aus dem Abgleich heraus ist das Ziel schon bekannt — die Vorschau bleibt trotzdem Pflicht.
  if (preselectTarget && all.some((c) => c.id === preselectTarget)) {
    target.value = preselectTarget;
    loadPreview();
  }

  async function loadPreview() {
    submit.disabled = true;
    preview.innerHTML = "";
    if (!target.value) return;
    try {
      const r = await api(`/api/customers/${encodeURIComponent(customer.id)}/merge-preview`, { method: "POST", body: { targetId: target.value } });
      const p = r.preview;
      preview.innerHTML = `<div class="callout"><strong>Was passiert:</strong><ul class="plain-list">
        <li>${p.contactsMoved} Ansprechpartner wandern zu „${escapeHtml(p.target.name)}“</li>
        ${(p.portalAccessRevoked || []).length ? `<li>Portalzugang wird entzogen (bei Bedarf danach neu vergeben): ${p.portalAccessRevoked.map(escapeHtml).join(", ")}</li>` : ""}
        <li>${p.tagsAdded.length ? `Tags ergänzt: ${p.tagsAdded.map(escapeHtml).join(", ")}` : "Keine neuen Tags"}</li>
        <li>${p.fieldsAdopted.length ? `Leere Felder des Ziels gefüllt: ${p.fieldsAdopted.map((f) => escapeHtml(f.label)).join(", ")}` : "Keine leeren Felder zu füllen"}</li>
        ${(p.billingConflicts || []).length ? `<li><strong>! Abweichend</strong> — das Ziel behält seine Nummer, Belege der Quelle liefen auf die andere: ${p.billingConflicts.map((f) => `${escapeHtml(f.label)} ${escapeHtml(String(f.kept))} (Quelle: ${escapeHtml(String(f.dropped))})`).join(", ")}</li>` : ""}
        ${(p.billingAdopted || []).length ? `<li>Abrechnungsstamm in leere Felder übernommen: ${p.billingAdopted.map((f) => escapeHtml(f.label)).join(", ")}</li>` : ""}
        <li>${p.customFieldsAdopted.length ? `Weitere Angaben übernommen: ${p.customFieldsAdopted.map((f) => escapeHtml(f.label)).join(", ")}` : "Keine Zusatzfelder zu übernehmen"}</li>
        <li>${p.notesAppended ? "Notizen werden angehängt" : "Keine Notizen zu übernehmen"}</li>
        <li>${p.changesMoved} Protokolleinträge wandern mit</li>
        <li>Kundennummer nach der Zusammenführung: ${identHtml(p.target.number)}</li>
      </ul></div>`;
      submit.disabled = false;
      stackDialog.clearFieldError(overlay);
    } catch (err) {
      stackDialog.fieldError(overlay, err.message, "mf-target");
    }
  }
  overlay.querySelector("#merge-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!target.value) return;
    try {
      const r = await api(`/api/customers/${encodeURIComponent(customer.id)}/merge`, { method: "POST", body: { targetId: target.value } });
      overlay.close();
      navigate(`#/kunden/${r.customer.id}`);
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// --- Abgleich -----------------------------------------------------------------------------------------
// Befunde sind Hinweise. Es gibt kein Auto-Merge: „Zusammenführen" führt in die bestehende
// Merge-Vorschau, die das einzige Tor bleibt.
const FINDING_TEXT = {
  "dubletten-verdacht": "Zwei Kunden sehen fast gleich aus. Prüfen und — wenn es wirklich derselbe ist — zusammenführen.",
  "kontakt-dublette": "Zwei Ansprechpartner haben dieselbe E-Mail-Adresse oder Telefonnummer. Beim selben Kunden lassen sie sich zusammenführen (mit Vorschau); bei verschiedenen Kunden ist es nur ein Hinweis — etwa ein Steuerbüro, das mehrere Kunden betreut.",
  "debitor-konflikt": "Mehrere Kunden landen in DATEV auf demselben Debitor (DATEV-Debitorenkonto, sonst Debitoren- bzw. Kundennummer). Die offenen Posten vermischen sich — in der Karte „Abrechnung“ je Kunde ein eigenes Debitorenkonto eintragen.",
  "sync-fehler": "Der Abgleich einer App meldet einen Fehler. Solange er besteht, arbeitet die App mit ihrem letzten Stand.",
  "merge-nicht-nachgezogen": "Eine Zusammenführung ist in einer App nicht angekommen. Die Datensätze hängen dort noch am alten Kunden.",
  unadoptiert: "Eine App führt Kunden, die dem Kundenstamm nicht zugeordnet sind.",
  waise: "Ein Datensatz zeigt auf einen Kunden, den es im Kundenstamm nicht (mehr) gibt.",
};

function appUrl(slug) {
  try {
    return window.stack && typeof window.stack.url === "function" ? window.stack.url(slug) : null;
  } catch {
    return null;
  }
}

// Der Abgleich nennt Kundenpaare und Abgleichfehler aller Apps: Konten mit beschränktem Kundenkreis
// bekommen ihn nicht (der Server antwortet ihnen 404). /api/me sagt es vorab, damit weder der Eintrag
// unter „Mehr“ noch der Zähler ins Leere greift.
function mayReconcile() {
  return !(me.abilities && me.abilities.abgleich === false);
}
// Im Menü, am Mehr-Knopf und im Hinweisstreifen nur, wer dort handeln darf (wie serverseitig): Ignorieren und „Jetzt prüfen“
// sind Admin-Sache (requireAdmin), Zusammenführen braucht „customers.zusammenfuehren“ (lib/permissions.js; can() schließt
// Admins ein). Alle anderen fänden dort nur eine Liste ohne Handlung. Die Seite #/abgleich selbst bleibt lesbar.
function reconcileShown() {
  return mayReconcile() && can("customers.zusammenfuehren");
}

async function renderReconcile() {
  if (!mayReconcile()) {
    view.innerHTML = `<div class="empty-state"><h2>Abgleich nicht verfügbar</h2><p>Der Abgleich vergleicht alle Kunden miteinander. Dein Konto ist auf einzelne Kunden beschränkt und sieht ihn deshalb nicht.</p><a class="btn btn-ghost" href="#/kunden">Zur Kundenliste</a></div>`;
    return;
  }
  const data = await api("/api/reconcile");
  updateReconcileCount(data.open);

  const byKind = new Map();
  for (const f of data.findings) {
    if (!byKind.has(f.kind)) byKind.set(f.kind, []);
    byKind.get(f.kind).push(f);
  }

  const states = data.syncStates || [];
  view.innerHTML = `
    <div class="toolbar mb-3">
      <span class="muted" role="status">${data.open} ${data.open === 1 ? "offener Befund" : "offene Befunde"}</span>
      <span class="spacer"></span>
      ${me.isAdmin ? `<button type="button" class="btn btn-ghost btn-sm" id="rc-run">Jetzt prüfen</button>` : ""}
    </div>
    <p class="muted">Hier steht, wo Kundenzuordnungen auseinanderlaufen: fast gleiche Namen, doppelte Ansprechpartner, Apps mit Abgleichfehlern, nicht übernommene Zeilen. <strong>Nichts davon wird automatisch zusammengeführt</strong> — jeder Befund ist ein Vorschlag, den ein Mensch entscheidet.</p>
    <div id="findings">${
      data.findings.length === 0
        ? `<div class="empty-state"><h2>✓ Keine offenen Befunde</h2><p>Alle Apps melden einen sauberen Abgleich, und im Kundenstamm gibt es keine verdächtig ähnlichen Namen.</p></div>`
        : [...byKind.entries()].map(([kind, list]) => `
            <section class="finding-group">
              <h3>${escapeHtml(data.kindLabels[kind] || kind)} <span class="muted">(${list.length})</span></h3>
              <p class="muted small">${escapeHtml(FINDING_TEXT[kind] || "")}</p>
              <ul class="list">${list.map((f) => (f.kind === "kontakt-dublette" ? contactFindingHtml(f) : renderFindingRow(f))).join("")}</ul>
            </section>`).join("")
    }</div>
    <section class="card mt-5">
      <div class="card-head"><h3>Abgleich-Zustand der Apps</h3></div>
      ${states.length === 0
        ? `<p class="muted">Noch keine Meldung. Jede App meldet ihren Stand nach dem nächsten Abgleich (spätestens nach einer Minute).</p>`
        : `<div class="table-wrap"><table class="data-table sync-table">
            <caption class="sr-only">Zuletzt gemeldeter Abgleich-Zustand je App</caption>
            <thead><tr><th scope="col">App</th><th scope="col">Zustand</th><th scope="col">Letzter Abgleich</th><th scope="col" class="num">Ohne Zuordnung</th></tr></thead>
            <tbody>${states.map((s) => `<tr>
              <td>${escapeHtml(window.stack.appName(s.app))}</td>
              <td>${s.lastError
                ? `<span class="badge st-crit">✕ Fehler</span> <span class="muted small">${escapeHtml(s.lastError)}</span>`
                : okText("In Ordnung")}</td>
              <td>${s.lastPullAt ? fmtDate(s.lastPullAt) : '<span class="is-empty">—</span>'}</td>
              <td class="num">${s.unadopted || 0}</td>
            </tr>`).join("")}</tbody>
          </table></div>`}
    </section>
  `;

  wireContactFindings(view);
  document.getElementById("rc-run")?.addEventListener("click", async () => {
    try {
      await api("/api/reconcile/run", { method: "POST" });
      renderReconcile();
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
  view.querySelectorAll(".rc-ignore").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDelete(`Befund „${b.dataset.label}“ ignorieren? Er verschwindet aus der Liste und kommt nicht wieder — die Daten selbst bleiben unverändert.`, "Ignorieren"))) return;
    try {
      await api(`/api/reconcile/${encodeURIComponent(b.dataset.id)}/ignore`, { method: "POST" });
      renderReconcile();
    } catch (err) {
      view.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
    }
  }));
  view.querySelectorAll(".rc-merge").forEach((b) => b.addEventListener("click", async () => {
    try {
      const r = await api(`/api/customers/${encodeURIComponent(b.dataset.source)}`);
      openMergeDialog(r.customer, b.dataset.target);
    } catch (err) {
      view.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
    }
  }));
}

// Befundzeile: der erste Eintrag ist der sichtbare Knopf, die übrigen stehen im Zeilenmenü (⋯); „Ignorieren“ immer zuletzt.
// Die Knöpfe bleiben im Markup (data-row-actions, unsichtbar), die Handler hängen weiter an .rc-merge / .rc-ignore.
function findingActionsHtml(actions, label) {
  const list = actions.filter(Boolean);
  if (!list.length) return "";
  const [lead, ...rest] = [...list.filter((a) => !a.last), ...list.filter((a) => a.last)];
  const menuBtn = rest.length && window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Weitere Aktionen: ${label}`) : "";
  return `<div class="cluster">${lead.html("btn btn-ghost btn-sm ")}${rest.length ? `${menuBtn}<div data-row-actions hidden>${rest.map((a) => a.html("")).join("")}</div>` : ""}</div>`;
}

function renderFindingRow(f) {
  const cand = (f.detail && Array.isArray(f.detail.candidates) ? f.detail.candidates : []).slice(0, 2);
  const target = f.app && f.app !== "customers" ? appUrl(f.app) : null;
  const detailText = f.detail && f.detail.reason ? f.detail.reason
    : f.detail && f.detail.lastError ? f.detail.lastError
    : f.detail && f.detail.unadopted ? `${f.detail.unadopted === 1 ? "1 Zeile" : f.detail.unadopted + " Zeilen"} ohne central_id`
    : "";
  return `<li class="list-row finding-row" data-row-menu="">
    <div class="finding-main">
      <span><strong>${escapeHtml(f.subjectLabel || f.kindLabel)}</strong>${f.app ? ` <span class="muted small">· ${escapeHtml(window.stack.appName(f.app))}</span>` : ""}</span>
      ${detailText ? `<span class="finding-detail">${escapeHtml(detailText)}</span>` : ""}
      ${cand.length === 2 ? `<span class="finding-detail">${cand.map((c) => `${escapeHtml(c.name)}${c.number ? ` (${escapeHtml(c.number)})` : ""}`).join(" ↔ ")}</span>` : ""}
      <span class="muted small">Zuerst gesehen ${fmtDate(f.firstSeen)} · zuletzt ${fmtDate(f.lastSeen)}</span>
    </div>
    <span class="spacer"></span>
    ${findingActionsHtml([
      cand.length === 2 && can("customers.zusammenfuehren") ? { btn: true, html: (c) => `<button type="button" class="${c}rc-merge" data-source="${escapeHtml(cand[0].id)}" data-target="${escapeHtml(cand[1].id)}">${c ? MERGE_ICON + " " : ""}Zusammenführen</button>` } : null,
      target ? { html: (c) => (f.kind === "merge-nicht-nachgezogen" ? `<a class="${c}" href="${escapeHtml(target)}/#/uebernahme">Datensätze übernehmen</a>` : `<a class="${c}" href="${escapeHtml(target)}">${escapeHtml(window.appPhrases.inApp(f.app, true))} öffnen</a>`) } : null,
      cand.length >= 1 ? { html: (c) => `<a class="${c}" href="#/kunden/${escapeHtml(cand[0].id)}">Kundenakte</a>` } : null,
      me.isAdmin ? { last: true, html: (c) => `<button type="button" class="${c}rc-ignore" data-id="${escapeHtml(String(f.id))}" data-label="${escapeHtml(f.subjectLabel || f.kindLabel)}">Ignorieren</button>` } : null,
    ], f.subjectLabel || f.kindLabel)}
  </li>`;
}

// Offene Abgleich-Befunde: Zahl am Mehr-Knopf und als Wort im Menüeintrag (nie nur als Farbe).
function updateReconcileCount(open) {
  reconcileOpen = open || 0;
  const count = document.getElementById("more-count");
  if (count) {
    count.textContent = reconcileOpen ? `${reconcileOpen} ${reconcileOpen === 1 ? "Befund" : "Befunde"}` : "";
    count.hidden = !reconcileOpen;
  }
  const btn = document.getElementById("more-btn");
  if (btn) {
    if (reconcileOpen) btn.setAttribute("aria-label", `Mehr, ${reconcileHint()} im Abgleich`);
    else btn.removeAttribute("aria-label");
  }
  const hint = document.getElementById("more-abgleich-hint");
  if (hint) hint.textContent = reconcileHint();
  // Auf der Kundenliste steht der Hinweis auch als Streifen über der Tabelle (TK-14): Wort statt nur Zahl am Mehr-Knopf.
  const strip = document.getElementById("reconcile-strip");
  if (strip) {
    strip.hidden = !reconcileOpen || !reconcileShown();
    const text = document.getElementById("reconcile-strip-text");
    if (text) text.textContent = `${reconcileOpen} ${reconcileOpen === 1 ? "offener Befund" : "offene Befunde"} im Abgleich`;
  }
}

async function loadReconcileCount() {
  if (!reconcileShown()) return;
  try {
    updateReconcileCount((await api("/api/reconcile")).open);
  } catch { /* Zähler ist Beiwerk */ }
}

// --- Import / Export ---------------------------------------------------------------------------------
async function renderImport() {
  view.innerHTML = `
    <div class="grid-two">
      ${can("customers.import") ? `<section class="card">
        <div class="card-head"><h2>CSV-Import</h2></div>
        <p class="muted">Eine Liste mit Kunden einlesen. Die Kopfzeile bestimmt die Spalten (Reihenfolge egal), Trennzeichen werden erkannt (Semikolon, Komma, Tabulator). Pflichtspalte ist <strong>Name</strong>. Kunden, die es dem Namen nach schon gibt, werden übersprungen — nie überschrieben.</p>
        <form id="import-form" class="stack">
          ${csvDropHtml("im-file")}
          <p class="field-error form-error" hidden></p>
          <div class="actions actions-start">
            <button type="submit" class="btn btn-secondary" id="im-dry">Vorschau (nichts schreiben)</button>
            <button type="button" class="btn btn-primary" id="im-go" disabled>Importieren</button>
          </div>
        </form>
        <p class="mt-4"><a href="/api/import/template.csv" download>${DOWNLOAD_ICON} Vorlage herunterladen</a></p>
        <div id="import-report"></div>
      </section>` : ""}
      <section class="card">
        <div class="card-head"><h2>CSV-Export</h2></div>
        <p class="muted">Alle aktiven Kunden mit Anschrift, Tags und Notizen — UTF-8 mit BOM und Semikolon, also direkt in Excel zu öffnen. Gelöschte und zusammengeführte Kunden sind nicht enthalten.</p>
        <p><a class="btn btn-secondary" href="/api/export.csv" download>${DOWNLOAD_ICON} Kundenliste herunterladen</a></p>
        <h3>Spalten</h3>
        <p class="muted small">Nummer, Name, Kurzname, Status, Branche, Website, E-Mail, Telefon, Straße, PLZ, Ort, Land, USt-ID, Tags, Notizen${customFieldDefs.length ? `, sowie jedes angelegte Zusatzfeld (${customFieldDefs.map((f) => escapeHtml(f.label)).join(", ")})` : ""}</p>
      </section>
      ${contactsIoCardHtml()}
    </div>
  `;
  wireContactsIo();
  const form = document.getElementById("import-form");
  if (!form) return;
  wireCsvDrop(form);
  const fileInput = document.getElementById("im-file");
  const report = document.getElementById("import-report");
  const goBtn = document.getElementById("im-go");
  // Wie bei den Ansprechpartnern: Importieren erst nach einer Vorschau derselben Datei, mit Rückfrage vor dem Schreiben.
  fileInput.addEventListener("change", () => { goBtn.disabled = true; });

  async function send(dryRun) {
    stackDialog.clearFieldError(form);
    const file = fileInput.files && fileInput.files[0];
    if (!file) { stackDialog.fieldError(form, "Bitte eine CSV-Datei wählen.", "im-file"); return; }
    if (file.size > 2 * 1024 * 1024) { stackDialog.fieldError(form, "Die Datei ist größer als 2 MB.", "im-file"); return; }
    report.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Import läuft …</span><div class="skeleton-line"></div></div>`;
    try {
      const text = await file.text();
      const r = await api(`/api/import${dryRun ? "?dryRun=1" : ""}`, { method: "POST", body: text, contentType: "text/csv" });
      // Eine unerwartete Antwort bekommt einen verständlichen Satz statt der Meldung des Browsers.
      if (!r || !Array.isArray(r.messages)) throw new Error("Der Server hat eine unerwartete Antwort geschickt. Bitte lade die Seite neu und versuche es noch einmal.");
      report.innerHTML = `
        <div class="callout ${r.failed ? "callout-warn" : ""} mt-4">
          <strong>${r.dryRun ? "Prüflauf" : "Import"}: ${r.created} ${r.dryRun ? "anzulegen" : "angelegt"}, ${r.skipped} übersprungen, ${r.failed} fehlerhaft</strong>
          <span class="muted">(${r.rows} ${r.rows === 1 ? "Zeile" : "Zeilen"}, Trennzeichen „${r.delimiter === "\t" ? "Tabulator" : escapeHtml(r.delimiter)}“)</span>
        </div>
        <div class="table-wrap"><table class="data-table">
          <caption class="sr-only">Ergebnis je Zeile der eingelesenen CSV-Datei</caption>
          <thead><tr><th scope="col">Zeile</th><th scope="col">Name</th><th scope="col">Ergebnis</th></tr></thead>
          <tbody>${r.messages.map((m) => `<tr><td class="num">${m.line}</td><td>${escapeHtml(m.name || "—")}</td><td>${m.level === "error" ? `<span class="badge st-crit">✕ Fehler</span>` : m.level === "skip" ? `<span class="badge st-warn">– übersprungen</span>` : okText("ok")} ${escapeHtml(m.text)}</td></tr>`).join("")}</tbody>
        </table></div>`;
      if (r.dryRun) goBtn.disabled = !(r.created > 0);
      else { goBtn.disabled = true; if (r.created > 0) await loadTags(); }
    } catch (err) {
      report.innerHTML = "";
      stackDialog.fieldError(form, err.message);
    }
  }
  form.addEventListener("submit", (e) => { e.preventDefault(); send(true); });
  goBtn.addEventListener("click", async () => {
    if (goBtn.disabled) return;
    if (!(await stackDialog.confirm("Die Vorschau jetzt ausführen? Die Kunden werden für alle Apps angelegt.", { title: "Kunden importieren", confirmLabel: "Importieren" }))) return;
    send(false);
  });
}

// --- Papierkorb -----------------------------------------------------------------------------------------
async function renderTrash() {
  const [data, contactsHtml] = await Promise.all([api("/api/trash"), contactTrashHtml()]);
  // Wiederherstellbares zuerst; endgültig gelöschte Kunden bleiben nur als Nachweis stehen, eingeklappt darunter.
  const open = data.customers.filter((c) => !c.purgedAt);
  const purged = data.customers.filter((c) => c.purgedAt);
  const maySee = can("customers.deaktivieren");
  // Zeilenaktionen im gemeinsamen Zeilenmenü (⋯): Wiederherstellen vorn, Endgültig löschen als letzter, roter Eintrag.
  // Die Knöpfe bleiben unsichtbar im Markup (data-row-actions), ihre Handler unten bleiben unverändert.
  const rowMenu = (c) => (maySee
    ? `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${c.name}`) : ""}<div data-row-actions hidden><button type="button" class="restore-btn" data-id="${escapeHtml(c.id)}">Wiederherstellen</button>${me.isAdmin ? `<button type="button" class="btn-danger purge-btn" data-id="${escapeHtml(c.id)}" data-name="${escapeHtml(c.name)}">Endgültig löschen …</button>` : ""}</div>`
    : '<span class="muted">– fehlendes Recht</span>');
  const customersHtml = data.customers.length === 0
    ? `<p class="muted">Keine Kunden im Papierkorb. Deaktivierte Kunden landen hier. Sie bleiben in den Apps als inaktive Zeile erhalten — es gehen keine Tickets, Dokumente oder Messwerte verloren.</p>`
    : `
    <p class="muted">${open.length} ${open.length === 1 ? "Kunde" : "Kunden"} im Papierkorb. Diese Kunden sind in allen Apps inaktiv. Nach ${meta.trashDays} Tagen im Papierkorb werden sie automatisch endgültig gelöscht — systemweit, in allen Apps. Wiederherstellen macht sie vorher überall wieder sichtbar.</p>
    ${open.length ? `<div class="table-wrap"><table class="data-table">
      <caption class="sr-only">Papierkorb, ${open.length === 1 ? "1 Kunde" : open.length + " Kunden"} mit Frist zum endgültigen Löschen</caption>
      <thead><tr><th scope="col">Nummer</th><th scope="col">Name</th><th scope="col">Ort</th><th scope="col">Deaktiviert am</th><th scope="col">Papierkorb-Frist</th><th scope="col" class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${open.map((c) => `<tr>
        <td>${identHtml(c.number)}</td>
        <td><a class="row-link" href="#/kunden/${escapeHtml(c.id)}">${escapeHtml(c.name)}</a></td>
        <td>${escapeHtml(c.city || "—")}</td>
        <td>${fmtDay(c.deletedAt)}</td>
        <td><span class="muted">wird endgültig gelöscht am ${fmtDay(purgeDueDate(c.deletedAt))}</span></td>
        <td class="row-menu-cell">${rowMenu(c)}</td>
      </tr>`).join("")}</tbody>
    </table></div>` : ""}
    ${purged.length ? `<details class="fold">
      <summary>Endgültig gelöscht — nur noch als Nachweis <span class="fold-count">(${purged.length})</span></summary>
      <div class="fold-body"><div class="table-wrap"><table class="data-table">
        <caption class="sr-only">Endgültig gelöschte Kunden, nur noch als Nachweis</caption>
        <thead><tr><th scope="col">Nummer</th><th scope="col">Name</th><th scope="col">Deaktiviert am</th><th scope="col">Endgültig gelöscht</th></tr></thead>
        <tbody>${purged.map((c) => `<tr class="is-purged">
          <td>${identHtml(c.number)}</td>
          <td><a class="row-link" href="#/kunden/${escapeHtml(c.id)}">${escapeHtml(c.name)}</a></td>
          <td>${fmtDay(c.deletedAt)}</td>
          <td><span class="muted"><span aria-hidden="true">✕</span> am ${fmtDay(c.purgedAt)}</span></td>
        </tr>`).join("")}</tbody>
      </table></div></div>
    </details>` : ""}`;
  view.innerHTML = `
    <section class="card trash-section" aria-labelledby="trash-customers">
      <div class="card-head"><h2 id="trash-customers">Kunden</h2></div>
      ${customersHtml}
    </section>
    <section class="card trash-section" aria-labelledby="trash-contacts">
      <div class="card-head"><h2 id="trash-contacts">Ansprechpartner</h2></div>
      ${contactsHtml}
    </section>
  `;
  wireContactTrash(view);
  view.querySelectorAll(".restore-btn").forEach((b) => b.addEventListener("click", async () => {
    await api(`/api/customers/${encodeURIComponent(b.dataset.id)}/restore`, { method: "POST" });
    render();
  }));
  view.querySelectorAll(".purge-btn").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDelete(`„${b.dataset.name}“ jetzt endgültig löschen? In allen Apps werden Tickets, Dokumente, Geräte und Verläufe dieses Kunden entfernt. Das lässt sich nicht rückgängig machen.`, "Endgültig löschen"))) return;
    try {
      await api(`/api/customers/${encodeURIComponent(b.dataset.id)}/purge`, { method: "POST" });
      render();
    } catch (err) {
      view.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
    }
  }));
}

// --- Boot -------------------------------------------------------------------------------------------------
(async function init() {
  wireHead();
  window.addEventListener("hashchange", render);
  try {
    const [m, mt] = await Promise.all([api("/api/me"), api("/api/meta")]);
    me = m;
    meta = { ...meta, ...mt };
    if (me.isAdmin) document.getElementById("admin-link")?.classList.remove("hidden");
  } catch {}
  loadReconcileCount();
  if (!adoptCustomerParam() && !location.hash) history.replaceState(null, "", "#/kunden");
  render();
})();
