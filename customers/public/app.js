// customers — Oberfläche des zentralen Kundenstamms. Vanilla JS, kein Build-Schritt, keine
// Inline-Skripte (CSP script-src 'self'). Ansichten: Kundenliste, Kundenakte (#/kunden/:id),
// Import/Export, Einstellungen, Papierkorb.
const view = document.getElementById("view");
let me = { username: "", name: "", email: "", isAdmin: false, brandName: "" };
let meta = { statuses: ["aktiv", "inaktiv", "interessent"], statusLabels: {}, tagColors: ["grau"], industries: [], apps: [], numberPrefix: "K-", trashDays: 30 };
let tagsCache = [];
const { KPI_TILES, buildKpis, activityItems } = window.customersKpi;

// textContent/innerHTML escaped nur & < > — Anführungszeichen bleiben stehen. Die Formularfelder
// setzen Fremddaten aber in value="…", wo ein " aus dem Attribut ausbräche; deshalb hier beide.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function fmtDate(ts) {
  return ts ? new Date(ts).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "—";
}
function fmtDay(ts) {
  return ts ? new Date(ts).toLocaleDateString("de-DE", { dateStyle: "medium" }) : "—";
}
// Fälligkeitsdatum des endgültigen Löschens: deletedAt + Papierkorb-Frist. Der Kunde selbst kennt
// diesen Termin nicht (er steht nirgends gespeichert) — er ergibt sich aus der Einstellung.
function purgeDueDate(deletedAt) {
  return deletedAt ? deletedAt + meta.trashDays * 24 * 60 * 60 * 1000 : null;
}

async function api(path, opts) {
  const res = await fetch(path, {
    method: opts?.method || "GET",
    headers: opts?.body ? { "content-type": opts.contentType || "application/json" } : undefined,
    body: opts?.body ? (typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body)) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Fehler (${res.status})`);
    err.status = res.status;
    err.existing = data.existing;
    throw err;
  }
  return data;
}

// --- Icons (Inline-SVG im Stil der übrigen Apps, nie Emoji) --------------------------------------
const PLUS_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';
const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';
const MERGE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3v6a6 6 0 0 0 6 6h6"></path><polyline points="15 12 18 15 15 18"></polyline><line x1="6" y1="15" x2="6" y2="21"></line></svg>';
const EXTERNAL_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>';
const MORE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true"><circle cx="5" cy="12" r="1.8"></circle><circle cx="12" cy="12" r="1.8"></circle><circle cx="19" cy="12" r="1.8"></circle></svg>';

// --- Etiketten ------------------------------------------------------------------------------------
// Status nie nur über Farbe: jedes Etikett trägt Zeichen UND Wort.
const STATUS_LABELS = { aktiv: "Aktiv", inaktiv: "Inaktiv", interessent: "Interessent" };
const STATUS_BADGE = { aktiv: "badge-ok", inaktiv: "", interessent: "badge-info" };
const STATUS_SIGN = { aktiv: "✓", inaktiv: "–", interessent: "•" };

function statusBadge(status) {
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

// --- Dialoge ---------------------------------------------------------------------------------------
let dialogSeq = 0;
function openDialog(html) {
  const opener = document.activeElement;
  const overlay = document.createElement("div");
  overlay.className = "overlay";
  overlay.innerHTML = `<div class="dialog-card" role="dialog" aria-modal="true">${html}</div>`;
  const card = overlay.firstElementChild;
  const heading = card.querySelector("h2");
  if (heading) {
    heading.id = heading.id || `dialog-title-${++dialogSeq}`;
    card.setAttribute("aria-labelledby", heading.id);
  }
  const remove = overlay.remove.bind(overlay);
  overlay.remove = () => {
    remove();
    if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus();
  };
  overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
  overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); overlay.remove(); } });
  document.body.appendChild(overlay);
  const first = overlay.querySelector("input, select, textarea, button");
  if (first) first.focus();
  return overlay;
}
function confirmDialog(message, confirmLabel = "Löschen") {
  return new Promise((resolve) => {
    const overlay = openDialog(`
      <h2>Bestätigen</h2>
      <p>${escapeHtml(message)}</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="confirm-no">Abbrechen</button>
        <button type="button" class="btn btn-danger" id="confirm-yes">${escapeHtml(confirmLabel)}</button>
      </div>
    `);
    const finish = (result) => { overlay.remove(); resolve(result); };
    overlay.querySelector("#confirm-no").addEventListener("click", () => finish(false));
    overlay.querySelector("#confirm-yes").addEventListener("click", () => finish(true));
  });
}
function showFormError(scope, message) {
  const el = scope.querySelector(".form-error");
  if (!el) return;
  el.textContent = message || "";
  el.hidden = !message;
  // Lange Dialoge scrollen: die Meldung muss sichtbar sein, sonst wirkt das Formular tot.
  if (message) el.scrollIntoView({ block: "nearest" });
}

// --- Routing --------------------------------------------------------------------------------------
// Reiter gibt es nur noch einen („Kunden"); Abgleich, Import/Export, Einstellungen und Papierkorb
// sind seltene Seiten im Mehr-Menü (Vertrag Übersicht-Runde, Abschnitt 4). Ihre Hash-Adressen
// bleiben gültig — Lesezeichen und Verweise aus anderen Apps laufen weiter.
const TABS = ["kunden", "abgleich", "import", "einstellungen", "papierkorb"];
const PAGE_TITLES = { abgleich: "Abgleich", import: "Import/Export", einstellungen: "Einstellungen", papierkorb: "Papierkorb" };
let activeTab = "kunden";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseHash() {
  const h = location.hash.replace(/^#\/?/, "").split("?")[0];
  const [tab, id] = h.split("/");
  return { tab: TABS.includes(tab) ? tab : "kunden", id: id || null };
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
// Auf den Mehr-Menü-Seiten ist kein Reiter aktiv; der erste bleibt dann per Tab erreichbar.
function syncTabAttrs() {
  const tabs = [...document.querySelectorAll('[role="tablist"] [role="tab"]')];
  const anySelected = tabs.some((btn) => btn.dataset.tab === activeTab);
  tabs.forEach((btn, i) => {
    const selected = btn.dataset.tab === activeTab;
    btn.setAttribute("aria-selected", String(selected));
    btn.classList.toggle("active", selected);
    btn.tabIndex = selected || (!anySelected && i === 0) ? 0 : -1;
  });
}

// --- Ansichtskopf: Brotkrume, H1, Aktionen, genau EIN Mehr-Menü ------------------------------------
// Der Kopf wird je Ansicht neu geschrieben. Knöpfe im Kopf tragen data-action; die Handler liegen
// in headActions und werden per Delegation am Kopf aufgerufen (wireHead), also ohne Neuverdrahten.
let headActions = {};
let reconcileOpen = 0;

function listParams() {
  const params = new URLSearchParams();
  for (const k of ["q", "status", "tag"]) if (filter[k]) params.set(k, filter[k]);
  return params;
}
function filterActive() {
  return Boolean(filter.q || filter.status || filter.tag);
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
function moreMenuHtml(extraGroups = []) {
  const page = activeTab;
  const groups = [
    ...extraGroups,
    { label: "Daten", items: [
      { href: "#/import", text: "Import/Export", hint: "CSV einlesen, Vorlage, Export", current: page === "import" },
      { href: exportHref(), download: true, id: "more-export", text: "Kundenliste als CSV", hint: filterActive() ? "mit aktuellem Filter" : "alle aktiven Kunden", hintId: "more-export-hint" },
    ] },
    { label: "Verwaltung", items: [
      { href: "#/abgleich", text: "Abgleich", hint: reconcileHint(), hintId: "more-abgleich-hint", current: page === "abgleich" },
      { href: "#/einstellungen", text: "Einstellungen", hint: "Nummernkreis, Papierkorb-Frist, Tags", current: page === "einstellungen" },
      { href: "#/papierkorb", text: "Papierkorb", current: page === "papierkorb" },
    ] },
  ];
  const body = groups
    .map((g, i) => `${i ? '<div class="menu-sep" role="separator"></div>' : ""}<div class="menu-label" role="presentation">${escapeHtml(g.label)}</div>${g.items.map(menuItemHtml).join("")}`)
    .join("");
  return `<div class="more-menu">
      <button type="button" class="btn btn-ghost btn-secondary" id="more-btn" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="more-menu-list">${MORE_ICON} Mehr<span class="more-count" id="more-count"${reconcileOpen ? "" : " hidden"}>${reconcileOpen || ""}</span></button>
      <div class="menu more-menu-list" id="more-menu-list" role="menu" aria-label="Weitere Funktionen" hidden>${body}</div>
    </div>`;
}

// opts: title, crumb (Text hinter „Kunden /"), metaHtml (neben dem H1), primary/secondary
// (fertiges Knopf-HTML mit data-action), groups (zusätzliche Mehr-Menü-Gruppen), actions (Handler).
function renderHead({ title, crumb = "", metaHtml = "", primary = "", secondary = "", groups = [], actions = {} }) {
  const head = document.getElementById("view-head");
  if (!head) return;
  headActions = actions;
  head.innerHTML = `
    <div class="view-title">
      ${crumb ? `<p class="crumb"><a href="#/kunden">Kunden</a> <span aria-hidden="true">/</span> ${escapeHtml(crumb)}</p>` : ""}
      <div class="title-line"><h1 id="view-title">${escapeHtml(title)}</h1>${metaHtml}</div>
    </div>
    <div class="head-actions no-print">${secondary}${primary}${moreMenuHtml(groups)}</div>`;
  updateReconcileCount(reconcileOpen);
  document.title = title === "Kunden" ? "Kunden" : `${title} · Kunden`;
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
function wireTabs() {
  const tablist = document.querySelector('[role="tablist"]');
  wireTablist(tablist, (tab) => {
    navigate(`#/${tab.dataset.tab}`);
    document.getElementById(tab.id)?.focus();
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

async function render() {
  const { tab, id } = parseHash();
  activeTab = tab;
  syncTabAttrs();
  document.querySelectorAll(".overlay").forEach((o) => o.remove());
  view.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Lädt …</span><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
  if (PAGE_TITLES[tab]) renderHead({ title: PAGE_TITLES[tab], crumb: PAGE_TITLES[tab] });
  try {
    await loadTags();
    if (tab === "kunden" && id) await renderCustomerDetail(id);
    else if (tab === "kunden") await renderCustomers();
    else if (tab === "abgleich") await renderReconcile();
    else if (tab === "import") await renderImport();
    else if (tab === "einstellungen") await renderSettings();
    else if (tab === "papierkorb") await renderTrash();
  } catch (err) {
    view.innerHTML = `<p class="field-error">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
}

// --- Kundenliste ------------------------------------------------------------------------------------
let filter = { q: "", status: "", tag: "" };

// Kopf und Werkzeugleiste werden einmal geschrieben; ein Filterwechsel lädt nur die Tabelle neu
// (loadCustomerList). Vorher baute jeder Tastendruck im Suchfeld die ganze Ansicht neu auf, und
// das Suchfeld verlor mitten im Tippen den Fokus.
async function renderCustomers() {
  renderHead({
    title: "Kunden",
    primary: `<button type="button" class="btn btn-primary" data-action="new-customer">${PLUS_ICON} Kunde anlegen</button>`,
    actions: { "new-customer": () => openCustomerDialog(null) },
  });
  view.innerHTML = `
    <form class="toolbar filter-bar list-toolbar no-print" id="filter-form" role="search" aria-label="Kunden filtern">
      <label class="sr-only" for="f-q">Suche</label>
      <input id="f-q" type="search" placeholder="Suche: Name, Nummer, Ort, Ansprechpartner" value="${escapeHtml(filter.q)}">
      <label class="sr-only" for="f-status">Status</label>
      <select id="f-status"><option value="">Alle Status</option>${meta.statuses.map((s) => `<option value="${s}" ${filter.status === s ? "selected" : ""}>${escapeHtml(STATUS_LABELS[s] || s)}</option>`).join("")}</select>
      <label class="sr-only" for="f-tag">Tag</label>
      <select id="f-tag"><option value="">Alle Tags</option>${tagsCache.map((t) => `<option value="${escapeHtml(t.name)}" ${filter.tag === t.name ? "selected" : ""}>${escapeHtml(t.name)} (${t.count})</option>`).join("")}</select>
      <button type="button" class="btn btn-ghost btn-sm" id="f-reset"${filterActive() ? "" : " hidden"}>Zurücksetzen</button>
      <span class="spacer"></span>
      <span class="muted small list-count" id="list-count" role="status"></span>
    </form>
    <div id="customers-body"></div>
  `;
  const apply = () => {
    filter = { q: document.getElementById("f-q").value.trim(), status: document.getElementById("f-status").value, tag: document.getElementById("f-tag").value };
    loadCustomerList();
  };
  document.getElementById("f-status").addEventListener("change", apply);
  document.getElementById("f-tag").addEventListener("change", apply);
  document.getElementById("filter-form").addEventListener("submit", (e) => { e.preventDefault(); apply(); });
  let qTimer;
  document.getElementById("f-q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(apply, 350); });
  document.getElementById("f-reset").addEventListener("click", () => {
    filter = { q: "", status: "", tag: "" };
    document.getElementById("f-q").value = "";
    document.getElementById("f-status").value = "";
    document.getElementById("f-tag").value = "";
    loadCustomerList();
    document.getElementById("f-q").focus();
  });
  await loadCustomerList();
}

let listSeq = 0;
async function loadCustomerList() {
  const seq = ++listSeq;
  const data = await api(`/api/customers?${listParams()}`);
  // Eine langsame ältere Antwort darf die neuere nicht überschreiben (schnelles Tippen).
  if (seq !== listSeq || !document.getElementById("customers-body")) return;

  document.getElementById("f-reset").hidden = !filterActive();
  document.getElementById("list-count").textContent = data.customers.length !== data.total
    ? `${data.customers.length} von ${data.total} Kunden`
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
      <p>${filtered ? "Filter anpassen oder zurücksetzen." : "Der Kundenstamm ist die eine Kundenakte für alle Werkzeuge: Stammdaten, Ansprechpartner und Tags stehen hier einmal und werden von Service Desk, Dokumentation, Monitoring und den übrigen Apps mitbenutzt. Zuerst einen Kunden anlegen oder eine CSV-Liste importieren."}</p>
      ${filtered ? "" : `<div class="cluster"><button type="button" class="btn btn-primary" id="empty-new">Ersten Kunden anlegen</button><button type="button" class="btn btn-ghost" id="empty-import">CSV importieren</button></div>`}
    </div>`;
    document.getElementById("empty-new")?.addEventListener("click", () => openCustomerDialog(null));
    document.getElementById("empty-import")?.addEventListener("click", () => navigate("#/import"));
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="data-table">
    <caption class="sr-only">Kundenliste, ${data.customers.length} Einträge — Zeile öffnet die Kundenakte</caption>
    <thead><tr><th scope="col">Nummer</th><th scope="col">Name</th><th scope="col">Ort</th><th scope="col">Ansprechpartner</th><th scope="col">Tags</th><th scope="col">Status</th></tr></thead>
    <tbody>${data.customers.map((c) => `<tr class="customer-row" data-id="${escapeHtml(c.id)}" tabindex="0">
      <td class="mono num-cell">${escapeHtml(c.number || "—")}</td>
      <td><strong>${escapeHtml(c.name)}</strong>${c.shortName ? `<br><span class="muted small">${escapeHtml(c.shortName)}</span>` : ""}</td>
      <td>${escapeHtml(c.city || "—")}</td>
      <td>${c.primaryContact ? `${escapeHtml(c.primaryContact.name)}${c.contactCount > 1 ? ` <span class="muted small">+${c.contactCount - 1}</span>` : ""}` : '<span class="is-empty">—</span>'}</td>
      <td>${tagChips(c.tags)}</td>
      <td>${statusBadge(c.status)}</td>
    </tr>`).join("")}</tbody>
  </table></div>`;
  body.querySelectorAll(".customer-row").forEach((row) => {
    const go = () => navigate(`#/kunden/${row.dataset.id}`);
    row.addEventListener("click", go);
    row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });
}

// --- Kundenakte -------------------------------------------------------------------------------------
async function renderCustomerDetail(id) {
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
    ["Kundennummer", c.number ? `<span class="mono">${escapeHtml(c.number)}</span>` : "—"],
    ["Kurzname", c.shortName ? escapeHtml(c.shortName) : '<span class="is-empty">—</span>'],
    ["Branche", c.industry ? escapeHtml(c.industry) : '<span class="is-empty">—</span>'],
    ["Anschrift", [c.street, [c.zip, c.city].filter(Boolean).join(" "), c.country].filter(Boolean).map(escapeHtml).join("<br>") || '<span class="is-empty">—</span>'],
    ["Telefon", c.phone ? `<a href="tel:${escapeHtml(c.phone.replace(/\s+/g, ""))}">${escapeHtml(c.phone)}</a>` : '<span class="is-empty">—</span>'],
    ["E-Mail", c.email ? `<a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>` : '<span class="is-empty">—</span>'],
    ["Website", c.website ? `<a href="${escapeHtml(c.website)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.website)} ${EXTERNAL_ICON}</a>` : '<span class="is-empty">—</span>'],
    ["USt-ID", c.vatId ? `<span class="mono">${escapeHtml(c.vatId)}</span>` : '<span class="is-empty">—</span>'],
    ["Angelegt", `${fmtDate(c.createdAt)}${c.originApp ? ` <span class="muted">über ${escapeHtml(c.originApp)}</span>` : ""}`],
    ["Geändert", fmtDate(c.updatedAt)],
  ];

  // Kopf: Kundenname als H1, Nummer + Status daneben. Sichtbar nur „Bearbeiten"; alles Seltene
  // (Tags, Zusammenführen, Deaktivieren, endgültig löschen) steht im Mehr-Menü unter „Dieser Kunde".
  const own = [];
  if (!c.purgedAt) {
    own.push({ action: "tags", text: "Tags ändern" });
    own.push({ action: "new-contact", text: "Ansprechpartner hinzufügen" });
  }
  if (me.isAdmin && !c.purgedAt) {
    if (!c.deletedAt) {
      own.push({ action: "merge", text: "Zusammenführen …", hint: "mit Vorschau, nur Administratoren", danger: true });
      own.push({ action: "delete", text: "Deaktivieren", hint: "in den Papierkorb, keine Daten gehen verloren", danger: true });
    } else {
      own.push({ action: "purge", text: "Jetzt endgültig löschen", hint: "in allen Modulen, nicht umkehrbar", danger: true });
    }
  }
  renderHead({
    title: c.name,
    crumb: c.number || c.name,
    metaHtml: `<span class="head-meta">${statusBadge(c.status)}</span>`,
    secondary: c.purgedAt ? "" : `<button type="button" class="btn btn-ghost btn-secondary" data-action="edit">Bearbeiten</button>`,
    groups: own.length ? [{ label: "Dieser Kunde", items: own }] : [],
    actions: {
      edit: () => openCustomerDialog(c),
      tags: () => openTagsDialog(c),
      "new-contact": () => openContactDialog(c.id, null),
      merge: () => openMergeDialog(c),
      delete: async () => {
        if (!(await confirmDialog(`„${c.name}“ deaktivieren? Der Kunde wandert in den Papierkorb, die Apps setzen ihre Zeile auf inaktiv. Es gehen keine Daten verloren.`, "Deaktivieren"))) return;
        try {
          await api(`/api/customers/${encodeURIComponent(c.id)}`, { method: "DELETE" });
          navigate("#/kunden");
        } catch (err) {
          view.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
        }
      },
      purge: async () => {
        if (!(await confirmDialog(`„${c.name}“ jetzt endgültig löschen? In allen Modulen werden Tickets, Dokumente, Geräte und Verläufe dieses Kunden entfernt. Das lässt sich nicht rückgängig machen.`, "Endgültig löschen"))) return;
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
    <div id="risk-callout"></div>
    <section class="kpi-section" aria-labelledby="kpi-heading">
      <h2 class="sr-only" id="kpi-heading">Auf einen Blick</h2>
      ${paused
        ? `<p class="muted">Im Papierkorb — Cockpit ausgesetzt.</p>`
        : `<ul class="kpi-row" id="kpi-row" aria-busy="true">${KPI_TILES.map((t) => `<li class="kpi-tile is-loading"><span class="kpi-body"><span class="kpi-label">${escapeHtml(t.label)}</span><span class="skeleton-line"></span></span></li>`).join("")}</ul>`}
    </section>
    <div class="detail-layout">
      <div class="stack">
        <section class="card">
          <div class="card-head"><h2>Ansprechpartner</h2>${c.purgedAt ? "" : `<button type="button" class="btn btn-ghost btn-sm no-print" id="new-contact-btn">${PLUS_ICON} Hinzufügen</button>`}</div>
          ${data.contacts.length === 0
            ? `<p class="muted">Noch keine Ansprechpartner. Der Hauptkontakt erscheint in der Kundenliste und in den Apps.</p>`
            : `<ul class="list contact-list">${data.contacts.map((k) => `<li class="list-row">
                <div class="contact-main">
                  <span class="contact-name"><strong>${escapeHtml(k.name)}</strong>${k.isPrimary ? ' <span class="badge badge-ok">✓ Hauptkontakt</span>' : ""}</span>
                  ${k.role ? `<span class="muted small">${escapeHtml(k.role)}</span>` : ""}
                  <span class="small">${k.email ? `<a href="mailto:${escapeHtml(k.email)}">${escapeHtml(k.email)}</a>` : ""}${k.email && (k.phone || k.mobile) ? " · " : ""}${k.phone ? `<span class="mono">${escapeHtml(k.phone)}</span>` : ""}${k.phone && k.mobile ? " · " : ""}${k.mobile ? `<span class="mono">${escapeHtml(k.mobile)}</span>` : ""}${!k.email && !k.phone && !k.mobile ? '<span class="is-empty">keine Kontaktdaten</span>' : ""}</span>
                  ${k.notes ? `<span class="muted small">${escapeHtml(k.notes)}</span>` : ""}
                </div>
                <span class="spacer"></span>
                <div class="cluster no-print"><button type="button" class="btn btn-ghost btn-sm contact-edit" data-id="${escapeHtml(k.id)}">Bearbeiten</button><button type="button" class="btn btn-ghost btn-sm contact-delete" data-id="${escapeHtml(k.id)}" data-name="${escapeHtml(k.name)}">Entfernen</button></div>
              </li>`).join("")}</ul>`}
        </section>

        <section class="card">
          <div class="card-head"><h2>Stammdaten</h2></div>
          <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
          <div class="field" style="margin-top:var(--space-4);">
            <span class="field-label">Tags</span>
            <div class="cluster">${tagChips(c.tags)}${c.purgedAt ? "" : `<button type="button" class="btn btn-ghost btn-sm no-print" id="tags-btn">Tags ändern</button>`}</div>
          </div>
          <div class="field" style="margin-top:var(--space-3);">
            <span class="field-label">Notizen</span>
            <p class="notes">${c.notes ? escapeHtml(c.notes) : '<span class="is-empty">Keine Notizen.</span>'}</p>
          </div>
        </section>
      </div>
      <aside class="stack" aria-label="Zuletzt beim Kunden">
        <section class="card card-sm" id="activities-card" hidden>
          <div class="card-head"><h2>Letzte Tätigkeiten</h2></div>
          <div id="activities-body"></div>
        </section>
        <section class="card card-sm">
          <div class="card-head"><h2>Ereignisse</h2><span class="muted small">aus allen Modulen</span></div>
          <div id="events-body">${paused
            ? `<p class="muted">Im Papierkorb — Ereignisse ausgesetzt.</p>`
            : `<div class="loading-state" role="status"><span class="sr-only">Ereignisse laden …</span><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`}</div>
        </section>
      </aside>
    </div>
    <div class="stack fold-stack">
      ${paused ? "" : `<details class="fold" id="tools-fold">
        <summary>Alle Werkzeuge <span class="fold-count" id="tools-count"></span></summary>
        <div class="fold-body">
          <p class="muted small" id="cockpit-note">wird geladen …</p>
          <div id="cockpit-body"><div class="loading-state" role="status"><span class="sr-only">Cockpit lädt …</span><div class="skeleton-line"></div><div class="skeleton-line"></div></div></div>
        </div>
      </details>`}
      <details class="fold">
        <summary>Änderungsprotokoll <span class="fold-count">(${data.changes.length})</span></summary>
        <div class="fold-body">${data.changes.length === 0 ? '<p class="muted">Noch keine Einträge.</p>' : `<ul class="timeline">${data.changes.map((ch) => `<li><span class="when">${fmtDate(ch.ts)}</span><span>${escapeHtml(ch.summary)}${ch.actor ? ` <span class="muted">· ${escapeHtml(ch.actor)}</span>` : ""}${ch.app ? ` <span class="muted">· ${escapeHtml(ch.app)}</span>` : ""}</span></li>`).join("")}</ul>`}</div>
      </details>
      ${data.mergedFrom.length ? `<details class="fold">
        <summary>Hierher zusammengeführt <span class="fold-count">(${data.mergedFrom.length})</span></summary>
        <div class="fold-body"><ul class="list">${data.mergedFrom.map((m) => `<li class="list-row"><span>${escapeHtml(m.name)}</span><span class="mono muted">${escapeHtml(m.number || "")}</span></li>`).join("")}</ul></div>
      </details>` : ""}
    </div>
  `;

  document.getElementById("tags-btn")?.addEventListener("click", () => openTagsDialog(c));
  document.getElementById("new-contact-btn")?.addEventListener("click", () => openContactDialog(c.id, null));
  view.querySelectorAll(".contact-edit").forEach((b) => b.addEventListener("click", () => openContactDialog(c.id, data.contacts.find((k) => k.id === b.dataset.id))));
  view.querySelectorAll(".contact-delete").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Ansprechpartner „${b.dataset.name}“ entfernen?`, "Entfernen"))) return;
    await api(`/api/contacts/${encodeURIComponent(b.dataset.id)}`, { method: "DELETE" });
    render();
  }));

  if (!paused) {
    loadCockpit(c.id);
    loadEvents(c.id);
    setShellCustomer(c);
  }
}

// Kundenkontext (Vertrag Übersicht-Runde, Regel 7): wer die Kundenakte öffnet, arbeitet an DIESEM
// Kunden — der Kundenchip der Shell darf keinen anderen zeigen. setCustomer() schreibt auch
// „Zuletzt geöffnet"; ohne Shell, oder wenn der Chip schon stimmt, bleibt rememberCustomer().
function setShellCustomer(c) {
  const shell = window.stackShell;
  const next = { id: c.id, name: c.name, number: c.number || "" };
  if (shell && typeof shell.setCustomer === "function") {
    const cur = shell.customer;
    if (!cur || cur.id !== next.id || cur.name !== next.name || (cur.number || "") !== next.number) {
      shell.setCustomer(next);
      return;
    }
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

// Zeichen und Wort je Zustand — die Farbe kommt nur dazu (Bauregel 21).
const KIND_SIGN = { alarm: "!", backup: "◱", device: "▣", license: "⧗", ticket: "◧", runbook: "☑", contract: "§", change: "↻", count: "" };
const SEVERITY_SIGN = { critical: "✕", warning: "!", info: "•" };

function cockpitItem(item) {
  const sign = SEVERITY_SIGN[item.severity] || KIND_SIGN[item.kind] || "";
  const cls = item.severity === "critical" ? "item-critical" : item.severity === "warning" ? "item-warning" : "";
  const label = item.url
    ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.label)} ${EXTERNAL_ICON}</a>`
    : escapeHtml(item.label);
  const meta = item.meta
    ? `<span class="cockpit-meta">${Object.entries(item.meta).map(([k, v]) => `${escapeHtml(k)}: ${escapeHtml(String(v))}`).join(" · ")}</span>`
    : "";
  return `<li class="${cls}"><span>${label}${meta}</span><span class="cockpit-value ${item.kind === "device" || item.kind === "count" ? "mono" : ""}">${sign ? `${sign} ` : ""}${escapeHtml(String(item.value))}</span></li>`;
}

function renderRisks(apps) {
  const box = document.getElementById("risk-callout");
  if (!box) return;
  const risks = [];
  for (const a of apps) {
    if (!a.ok || !a.items) continue;
    for (const i of a.items) {
      if (i.severity === "critical" || i.severity === "warning") risks.push({ app: a.label, ...i });
    }
  }
  if (!risks.length) {
    box.innerHTML = "";
    return;
  }
  const worst = risks.some((r) => r.severity === "critical");
  box.innerHTML = `<div class="callout ${worst ? "callout-danger" : "callout-warn"} risk-callout" role="status">
    <strong>${worst ? "✕" : "!"} ${risks.length} ${risks.length === 1 ? "Risiko" : "Risiken"}</strong>
    <ul>${risks.slice(0, 6).map((r) => `<li>${escapeHtml(r.label)}: <strong>${escapeHtml(String(r.value))}</strong> <span class="muted">· ${escapeHtml(r.app)}</span></li>`).join("")}</ul>
  </div>`;
}

async function loadCockpit(id) {
  const body = document.getElementById("cockpit-body");
  const note = document.getElementById("cockpit-note");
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
      kpiRow.innerHTML = `<li class="kpi-tile is-down"><span class="kpi-body"><span class="kpi-label">Cockpit</span><span class="kpi-sub">✕ ${escapeHtml(err.message)}</span></span></li>`;
    }
    return;
  }
  if (!document.getElementById("cockpit-body")) return;
  // Werkzeug-Kacheln ohne die Tätigkeiten — die stehen in der eigenen Karte „Letzte Tätigkeiten".
  const apps = data.apps.map((a) => ({ ...a, items: (a.items || []).filter((i) => i.kind !== "activity") }));
  renderKpis(buildKpis(data.apps, { centralId: id, appUrl }));
  renderActivities(activityItems(data.apps));
  const reachable = apps.filter((a) => a.ok).length;
  if (note) note.textContent = `${reachable} von ${apps.length} Werkzeugen erreichbar · Stand ${fmtDate(data.checkedAt)}`;
  const count = document.getElementById("tools-count");
  if (count) count.textContent = reachable === apps.length ? `(${apps.length})` : `(${apps.length}, ${apps.length - reachable} nicht erreichbar)`;
  body.innerHTML = `<ul class="cockpit-grid">${apps.map((a) => {
    if (!a.ok) return `<li class="cockpit-tile is-down"><span class="cockpit-app">${escapeHtml(a.label)}</span><span class="status-unknown">✕ nicht erreichbar</span></li>`;
    if (!a.items.length) return `<li class="cockpit-tile"><span class="cockpit-app">${escapeHtml(a.label)}</span><span class="is-empty">keine Einträge</span></li>`;
    const worst = a.items.some((i) => i.severity === "critical") ? " is-critical" : a.items.some((i) => i.severity === "warning") ? " is-warning" : "";
    return `<li class="cockpit-tile${worst}"><span class="cockpit-app">${escapeHtml(a.label)}</span><ul class="cockpit-items">${a.items.map(cockpitItem).join("")}</ul></li>`;
  }).join("")}</ul>`;
  renderRisks(apps);
}

// Kacheln „auf einen Blick": ganze Kachel ist der Link ins Modul (gleicher Tab — der Kundenkontext
// ist gesetzt, das Modul zeigt denselben Kunden). Zustand als Zeichen + Wort, Farbe nur zusätzlich.
function renderKpis(tiles) {
  const row = document.getElementById("kpi-row");
  if (!row) return;
  row.removeAttribute("aria-busy");
  row.innerHTML = tiles.map((t) => {
    const inner = `<span class="kpi-label">${escapeHtml(t.label)}</span>
      <span class="kpi-value">${t.sign ? `<span class="kpi-sign" aria-hidden="true">${escapeHtml(t.sign)}</span>` : ""}${escapeHtml(t.value)}</span>
      ${t.sub ? `<span class="kpi-sub">${escapeHtml(t.sub)}</span>` : ""}`;
    const body = t.url
      ? `<a class="kpi-body kpi-link" href="${escapeHtml(t.url)}">${inner}</a>`
      : `<span class="kpi-body">${inner}</span>`;
    return `<li class="kpi-tile is-${escapeHtml(t.state)}">${body}</li>`;
  }).join("");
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
    return `<li>${when ? `<span class="when">${when}</span>` : ""}<span>${label} <span class="muted">· ${escapeHtml(String(i.value))}</span>${m.ticket ? ` <span class="muted mono">${escapeHtml(String(m.ticket))}</span>` : ""}</span></li>`;
  }).join("")}</ul>`;
}

const EVENT_LABELS = {
  "customer.created": "Kunde angelegt",
  "customer.updated": "Kunde geändert",
  "customer.merged": "Kunde zusammengeführt",
  "customer.deleted": "In den Papierkorb gelegt",
  "customer.restored": "Wiederhergestellt",
  "customer.purged": "Endgültig gelöscht",
  "ticket.created": "Ticket angelegt",
  "ticket.closed": "Ticket geschlossen",
  "ticket.sla_at_risk": "SLA in Gefahr",
  "monitor.failed": "Monitor meldet Ausfall",
  "monitor.recovered": "Monitor wieder in Ordnung",
  "backup.heartbeat.missed": "Backup ohne Signal",
};

// Die Timeline läuft über /api/console/timeline und ist deshalb nur hinter Caddy erreichbar.
// Fällt sie aus, sagt die Karte das — die Kundenakte bleibt vollständig nutzbar.
async function loadEvents(id) {
  const body = document.getElementById("events-body");
  if (!body) return;
  let data;
  try {
    const res = await fetch(`/api/console/timeline?customer=${encodeURIComponent(id)}&limit=10`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch {
    body.innerHTML = `<p class="muted">Timeline nicht verfügbar.</p>`;
    return;
  }
  if (!document.getElementById("events-body")) return;
  if (!data.events || !data.events.length) {
    body.innerHTML = `<p class="muted">Noch keine Ereignisse zu diesem Kunden.</p>`;
    return;
  }
  body.innerHTML = `<ul class="timeline">${data.events.map((e) => {
    const label = EVENT_LABELS[e.type] || e.type;
    const subject = e.subject && e.subject.label
      ? (e.subject.url ? ` <a href="${escapeHtml(e.subject.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(e.subject.label)} ${EXTERNAL_ICON}</a>` : ` ${escapeHtml(e.subject.label)}`)
      : "";
    const who = e.actor && e.actor.name ? ` <span class="muted">· ${escapeHtml(e.actor.name)}</span>` : "";
    return `<li><span class="when">${fmtDate(Date.parse(e.ts))}</span><span>${escapeHtml(label)}${subject}${who} <span class="muted">· ${escapeHtml(e.app)}</span></span></li>`;
  }).join("")}</ul>`;
}

// --- Dialoge: Kunde, Kontakt, Tags, Merge ------------------------------------------------------------
function openCustomerDialog(existing) {
  const c = existing || {};
  const overlay = openDialog(`
    <h2>${existing ? "Kunde bearbeiten" : "Kunde anlegen"}</h2>
    <form id="customer-form" class="stack">
      ${field(`<label for="cf-name">Name <span aria-hidden="true">*</span></label>`, `<input id="cf-name" required maxlength="160" value="${escapeHtml(c.name || "")}" placeholder="Musterbau GmbH">`, `<span class="hint">Der Name ist der Schlüssel, über den die Apps ihre Kunden zuordnen.</span>`)}
      <div class="field-row">
        ${field(`<label for="cf-short">Kurzname</label>`, `<input id="cf-short" maxlength="60" value="${escapeHtml(c.shortName || "")}">`)}
        ${field(`<label for="cf-status">Status</label>`, `<select id="cf-status">${meta.statuses.map((s) => `<option value="${s}" ${(c.status || "aktiv") === s ? "selected" : ""}>${escapeHtml(STATUS_LABELS[s] || s)}</option>`).join("")}</select>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="cf-industry">Branche</label>`, `<input id="cf-industry" list="cf-industries" maxlength="80" value="${escapeHtml(c.industry || "")}"><datalist id="cf-industries">${meta.industries.map((i) => `<option value="${escapeHtml(i)}"></option>`).join("")}</datalist>`)}
        ${field(`<label for="cf-website">Website</label>`, `<input id="cf-website" maxlength="200" value="${escapeHtml(c.website || "")}" placeholder="musterbau.example">`)}
      </div>
      <div class="field-row">
        ${field(`<label for="cf-email">E-Mail</label>`, `<input id="cf-email" type="email" maxlength="254" value="${escapeHtml(c.email || "")}">`)}
        ${field(`<label for="cf-phone">Telefon</label>`, `<input id="cf-phone" maxlength="40" value="${escapeHtml(c.phone || "")}">`)}
      </div>
      ${field(`<label for="cf-street">Straße</label>`, `<input id="cf-street" maxlength="120" value="${escapeHtml(c.street || "")}">`)}
      <div class="field-row">
        ${field(`<label for="cf-zip">PLZ</label>`, `<input id="cf-zip" maxlength="20" value="${escapeHtml(c.zip || "")}">`)}
        ${field(`<label for="cf-city">Ort</label>`, `<input id="cf-city" maxlength="80" value="${escapeHtml(c.city || "")}">`)}
        ${field(`<label for="cf-country">Land</label>`, `<input id="cf-country" maxlength="60" value="${escapeHtml(c.country || "DE")}">`)}
      </div>
      ${field(`<label for="cf-vat">USt-ID</label>`, `<input id="cf-vat" maxlength="40" value="${escapeHtml(c.vatId || "")}">`)}
      ${field(`<label for="cf-notes">Notizen</label>`, `<textarea id="cf-notes" rows="4" maxlength="5000">${escapeHtml(c.notes || "")}</textarea>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Kunde anlegen"}</button>
      </div>
    </form>
  `);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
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
      notes: overlay.querySelector("#cf-notes").value,
    };
    try {
      if (existing) {
        await api(`/api/customers/${encodeURIComponent(existing.id)}`, { method: "PUT", body });
        overlay.remove();
        render();
      } else {
        const r = await api("/api/customers", { method: "POST", body });
        overlay.remove();
        navigate(`#/kunden/${r.customer.id}`);
      }
    } catch (err) {
      showFormError(overlay, err.existing ? `${err.message}: ${err.existing.name} (${err.existing.number || "ohne Nummer"})` : err.message);
    }
  });
}

function openContactDialog(customerId, existing) {
  const k = existing || {};
  const overlay = openDialog(`
    <h2>${existing ? "Ansprechpartner bearbeiten" : "Ansprechpartner hinzufügen"}</h2>
    <form id="contact-form" class="stack">
      ${field(`<label for="kf-name">Name <span aria-hidden="true">*</span></label>`, `<input id="kf-name" required maxlength="120" value="${escapeHtml(k.name || "")}">`)}
      <div class="field-row">
        ${field(`<label for="kf-role">Funktion</label>`, `<input id="kf-role" maxlength="80" value="${escapeHtml(k.role || "")}" placeholder="Verwaltungsleitung">`)}
        ${field(`<label for="kf-email">E-Mail</label>`, `<input id="kf-email" type="email" maxlength="254" value="${escapeHtml(k.email || "")}">`)}
      </div>
      <div class="field-row">
        ${field(`<label for="kf-phone">Telefon</label>`, `<input id="kf-phone" maxlength="40" value="${escapeHtml(k.phone || "")}">`)}
        ${field(`<label for="kf-mobile">Mobil</label>`, `<input id="kf-mobile" maxlength="40" value="${escapeHtml(k.mobile || "")}">`)}
      </div>
      ${field(`<label for="kf-notes">Notiz</label>`, `<textarea id="kf-notes" rows="2" maxlength="2000">${escapeHtml(k.notes || "")}</textarea>`)}
      <label class="check"><input type="checkbox" id="kf-primary" ${k.isPrimary ? "checked" : ""}> Hauptkontakt (erscheint in der Kundenliste und in den Apps)</label>
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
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
    };
    try {
      if (existing) await api(`/api/contacts/${encodeURIComponent(existing.id)}`, { method: "PUT", body });
      else await api(`/api/customers/${encodeURIComponent(customerId)}/contacts`, { method: "POST", body });
      overlay.remove();
      render();
    } catch (err) {
      showFormError(overlay, err.message);
    }
  });
}

function openTagsDialog(customer) {
  const current = new Set((customer.tags || []).map((t) => t.toLowerCase()));
  const overlay = openDialog(`
    <h2>Tags von ${escapeHtml(customer.name)}</h2>
    <form id="tags-form" class="stack">
      ${tagsCache.length === 0 ? '<p class="muted">Es gibt noch keine Tags. Unter „Mehr → Einstellungen“ lassen sich welche anlegen — oder hier einfach eintragen.</p>' : `<div class="field"><span class="field-label">Vorschläge</span><div class="chips">${tagsCache.map((t, i) => `<label class="chip chip-check tag-${escapeHtml(t.color || "grau")}"><input type="checkbox" id="tag-${i}" value="${escapeHtml(t.name)}" ${current.has(t.name.toLowerCase()) ? "checked" : ""}> ${escapeHtml(t.name)}</label>`).join("")}</div></div>`}
      ${field(`<label for="tf-extra">Weitere Tags (mit Komma getrennt)</label>`, `<input id="tf-extra" maxlength="400" value="${escapeHtml((customer.tags || []).filter((t) => !tagsCache.some((x) => x.name.toLowerCase() === t.toLowerCase())).join(", "))}">`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#tags-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const picked = [...overlay.querySelectorAll('.chip-check input[type="checkbox"]')].filter((i) => i.checked).map((i) => i.value);
    const extra = overlay.querySelector("#tf-extra").value.split(",").map((s) => s.trim()).filter(Boolean);
    try {
      await api(`/api/customers/${encodeURIComponent(customer.id)}`, { method: "PUT", body: { tags: picked.concat(extra) } });
      overlay.remove();
      render();
    } catch (err) {
      showFormError(overlay, err.message);
    }
  });
}

async function openMergeDialog(customer, preselectTarget = "") {
  const all = (await api("/api/customers")).customers.filter((c) => c.id !== customer.id);
  const overlay = openDialog(`
    <h2>Zusammenführen</h2>
    <p class="muted">„${escapeHtml(customer.name)}“ wird in einen anderen Kunden überführt. Das Ziel behält seine Kundennummer; dieser Kunde bleibt als Verweis stehen, damit die Apps ihre Einträge umhängen können.</p>
    <form id="merge-form" class="stack">
      ${field(`<label for="mf-target">Zielkunde <span aria-hidden="true">*</span></label>`, `<select id="mf-target" required><option value="">— Ziel wählen —</option>${all.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}${c.number ? ` (${escapeHtml(c.number)})` : ""}</option>`).join("")}</select>`)}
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
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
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
        <li>${p.tagsAdded.length ? `Tags ergänzt: ${p.tagsAdded.map(escapeHtml).join(", ")}` : "Keine neuen Tags"}</li>
        <li>${p.fieldsAdopted.length ? `Leere Felder des Ziels gefüllt: ${p.fieldsAdopted.map((f) => escapeHtml(f.label)).join(", ")}` : "Keine leeren Felder zu füllen"}</li>
        <li>${p.notesAppended ? "Notizen werden angehängt" : "Keine Notizen zu übernehmen"}</li>
        <li>${p.changesMoved} Protokolleinträge wandern mit</li>
        <li>Kundennummer nach der Zusammenführung: <span class="mono">${escapeHtml(p.target.number || "—")}</span></li>
      </ul></div>`;
      submit.disabled = false;
      showFormError(overlay, "");
    } catch (err) {
      showFormError(overlay, err.message);
    }
  }
  overlay.querySelector("#merge-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!target.value) return;
    try {
      const r = await api(`/api/customers/${encodeURIComponent(customer.id)}/merge`, { method: "POST", body: { targetId: target.value } });
      overlay.remove();
      navigate(`#/kunden/${r.customer.id}`);
    } catch (err) {
      showFormError(overlay, err.message);
    }
  });
}

// --- Abgleich -----------------------------------------------------------------------------------------
// Befunde sind Hinweise. Es gibt kein Auto-Merge: „Zusammenführen" führt in die bestehende
// Merge-Vorschau, die das einzige Tor bleibt.
const FINDING_TEXT = {
  "dubletten-verdacht": "Zwei Kunden sehen fast gleich aus. Prüfen und — wenn es wirklich derselbe ist — zusammenführen.",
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

async function renderReconcile() {
  const data = await api("/api/reconcile");
  updateReconcileCount(data.open);

  const byKind = new Map();
  for (const f of data.findings) {
    if (!byKind.has(f.kind)) byKind.set(f.kind, []);
    byKind.get(f.kind).push(f);
  }

  const states = data.syncStates || [];
  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-3);">
      <span class="muted" role="status">${data.open} ${data.open === 1 ? "offener Befund" : "offene Befunde"}</span>
      <span class="spacer"></span>
      ${me.isAdmin ? `<button type="button" class="btn btn-ghost btn-sm" id="rc-run">Jetzt prüfen</button>` : ""}
    </div>
    <p class="muted">Hier steht, wo Kundenzuordnungen auseinanderlaufen: fast gleiche Namen, Apps mit Abgleichfehlern, nicht übernommene Zeilen. <strong>Nichts davon wird automatisch zusammengeführt</strong> — jeder Befund ist ein Vorschlag, den ein Mensch entscheidet.</p>
    <div id="findings">${
      data.findings.length === 0
        ? `<div class="empty-state"><h2>✓ Keine offenen Befunde</h2><p>Alle Apps melden einen sauberen Abgleich, und im Kundenstamm gibt es keine verdächtig ähnlichen Namen.</p></div>`
        : [...byKind.entries()].map(([kind, list]) => `
            <section class="finding-group">
              <h3>${escapeHtml(data.kindLabels[kind] || kind)} <span class="muted">(${list.length})</span></h3>
              <p class="muted small">${escapeHtml(FINDING_TEXT[kind] || "")}</p>
              <ul class="list">${list.map((f) => renderFindingRow(f)).join("")}</ul>
            </section>`).join("")
    }</div>
    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h3>Abgleich-Zustand der Apps</h3></div>
      ${states.length === 0
        ? `<p class="muted">Noch keine Meldung. Jede App meldet ihren Stand nach dem nächsten Abgleich (spätestens nach einer Minute).</p>`
        : `<div class="table-wrap"><table class="data-table sync-table">
            <caption class="sr-only">Zuletzt gemeldeter Abgleich-Zustand je App</caption>
            <thead><tr><th scope="col">App</th><th scope="col">Zustand</th><th scope="col">Letzter Abgleich</th><th scope="col" class="num">Ohne Zuordnung</th></tr></thead>
            <tbody>${states.map((s) => `<tr>
              <td>${escapeHtml(s.app)}</td>
              <td>${s.lastError
                ? `<span class="badge badge-danger">✕ Fehler</span> <span class="muted small">${escapeHtml(s.lastError)}</span>`
                : `<span class="badge badge-ok">✓ In Ordnung</span>`}</td>
              <td>${s.lastPullAt ? fmtDate(s.lastPullAt) : '<span class="is-empty">—</span>'}</td>
              <td class="num">${s.unadopted || 0}</td>
            </tr>`).join("")}</tbody>
          </table></div>`}
    </section>
  `;

  document.getElementById("rc-run")?.addEventListener("click", async () => {
    await api("/api/reconcile/run", { method: "POST" });
    renderReconcile();
  });
  view.querySelectorAll(".rc-ignore").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Befund „${b.dataset.label}“ ignorieren? Er verschwindet aus der Liste und kommt nicht wieder — die Daten selbst bleiben unverändert.`, "Ignorieren"))) return;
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

function renderFindingRow(f) {
  const cand = (f.detail && Array.isArray(f.detail.candidates) ? f.detail.candidates : []).slice(0, 2);
  const target = f.app && f.app !== "customers" ? appUrl(f.app) : null;
  const detailText = f.detail && f.detail.reason ? f.detail.reason
    : f.detail && f.detail.lastError ? f.detail.lastError
    : f.detail && f.detail.unadopted ? `${f.detail.unadopted} Zeile(n) ohne central_id`
    : "";
  return `<li class="list-row finding-row">
    <div class="finding-main">
      <span><strong>${escapeHtml(f.subjectLabel || f.kindLabel)}</strong>${f.app ? ` <span class="muted small">· ${escapeHtml(f.app)}</span>` : ""}</span>
      ${detailText ? `<span class="finding-detail">${escapeHtml(detailText)}</span>` : ""}
      ${cand.length === 2 ? `<span class="finding-detail">${cand.map((c) => `${escapeHtml(c.name)}${c.number ? ` (${escapeHtml(c.number)})` : ""}`).join(" ↔ ")}</span>` : ""}
      <span class="muted small">Zuerst gesehen ${fmtDate(f.firstSeen)} · zuletzt ${fmtDate(f.lastSeen)}</span>
    </div>
    <span class="spacer"></span>
    <div class="cluster">
      ${cand.length === 2 && me.isAdmin ? `<button type="button" class="btn btn-ghost btn-sm rc-merge" data-source="${escapeHtml(cand[0].id)}" data-target="${escapeHtml(cand[1].id)}">${MERGE_ICON} Zusammenführen</button>` : ""}
      ${cand.length >= 1 ? `<a class="btn btn-ghost btn-sm" href="#/kunden/${escapeHtml(cand[0].id)}">Kundenakte</a>` : ""}
      ${target ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(target)}" target="_blank" rel="noopener noreferrer">In App öffnen ${EXTERNAL_ICON}</a>` : ""}
      ${me.isAdmin ? `<button type="button" class="btn btn-ghost btn-sm rc-ignore" data-id="${escapeHtml(String(f.id))}" data-label="${escapeHtml(f.subjectLabel || f.kindLabel)}">Ignorieren</button>` : ""}
    </div>
  </li>`;
}

// Offene Abgleich-Befunde: Zahl am Mehr-Knopf und als Wort im Menüeintrag (nie nur als Farbe).
function updateReconcileCount(open) {
  reconcileOpen = open || 0;
  const count = document.getElementById("more-count");
  if (count) {
    count.textContent = reconcileOpen ? String(reconcileOpen) : "";
    count.hidden = !reconcileOpen;
  }
  const btn = document.getElementById("more-btn");
  if (btn) {
    if (reconcileOpen) btn.setAttribute("aria-label", `Mehr, ${reconcileHint()} im Abgleich`);
    else btn.removeAttribute("aria-label");
  }
  const hint = document.getElementById("more-abgleich-hint");
  if (hint) hint.textContent = reconcileHint();
}

async function loadReconcileCount() {
  try {
    updateReconcileCount((await api("/api/reconcile")).open);
  } catch { /* Zähler ist Beiwerk */ }
}

// --- Import / Export ---------------------------------------------------------------------------------
async function renderImport() {
  view.innerHTML = `
    <div class="grid-two">
      <section class="card">
        <div class="card-head"><h2>CSV-Import</h2></div>
        <p class="muted">Eine Liste mit Kunden einlesen. Die Kopfzeile bestimmt die Spalten (Reihenfolge egal), Trennzeichen werden erkannt (Semikolon, Komma, Tabulator). Pflichtspalte ist <strong>Name</strong>. Kunden, die es dem Namen nach schon gibt, werden übersprungen — nie überschrieben.</p>
        ${me.isAdmin ? `
        <form id="import-form" class="stack">
          ${field(`<label for="im-file">CSV-Datei <span aria-hidden="true">*</span></label>`, `<input id="im-file" type="file" accept=".csv,text/csv" required>`)}
          <p class="field-error form-error" hidden></p>
          <div class="actions" style="justify-content:flex-start;">
            <button type="submit" class="btn btn-ghost" id="im-dry">Prüfen (nichts schreiben)</button>
            <button type="button" class="btn btn-primary" id="im-go">Importieren</button>
          </div>
        </form>` : `<div class="callout callout-warn"><strong>Nur für Administratoren.</strong> Der Import legt Kunden für alle Werkzeuge an; dafür braucht es die Gruppe „admins“.</div>`}
        <p><a href="/api/import/template.csv" download>${DOWNLOAD_ICON} Vorlage herunterladen</a></p>
        <div id="import-report"></div>
      </section>
      <section class="card">
        <div class="card-head"><h2>CSV-Export</h2></div>
        <p class="muted">Alle aktiven Kunden mit Anschrift, Tags und Notizen — UTF-8 mit BOM und Semikolon, also direkt in Excel zu öffnen. Gelöschte und zusammengeführte Kunden sind nicht enthalten.</p>
        <p><a class="btn btn-primary" href="/api/export.csv" download>${DOWNLOAD_ICON} Kundenliste herunterladen</a></p>
        <h3>Spalten</h3>
        <p class="muted small">Nummer, Name, Kurzname, Status, Branche, Website, E-Mail, Telefon, Straße, PLZ, Ort, Land, USt-ID, Tags, Notizen</p>
      </section>
    </div>
  `;
  const form = document.getElementById("import-form");
  if (!form) return;
  const fileInput = document.getElementById("im-file");
  const report = document.getElementById("import-report");

  async function send(dryRun) {
    showFormError(form, "");
    const file = fileInput.files && fileInput.files[0];
    if (!file) { showFormError(form, "Bitte eine CSV-Datei wählen."); return; }
    if (file.size > 2 * 1024 * 1024) { showFormError(form, "Die Datei ist größer als 2 MB."); return; }
    report.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Import läuft …</span><div class="skeleton-line"></div></div>`;
    try {
      const text = await file.text();
      const r = await api(`/api/import${dryRun ? "?dryRun=1" : ""}`, { method: "POST", body: text, contentType: "text/csv" });
      report.innerHTML = `
        <div class="callout ${r.failed ? "callout-warn" : ""}" style="margin-top:var(--space-4);">
          <strong>${r.dryRun ? "Prüflauf" : "Import"}: ${r.created} ${r.dryRun ? "anzulegen" : "angelegt"}, ${r.skipped} übersprungen, ${r.failed} fehlerhaft</strong>
          <span class="muted">(${r.rows} Zeilen, Trennzeichen „${r.delimiter === "\t" ? "Tabulator" : escapeHtml(r.delimiter)}“)</span>
        </div>
        <div class="table-wrap"><table class="data-table">
          <caption class="sr-only">Ergebnis je Zeile der eingelesenen CSV-Datei</caption>
          <thead><tr><th scope="col">Zeile</th><th scope="col">Name</th><th scope="col">Ergebnis</th></tr></thead>
          <tbody>${r.messages.map((m) => `<tr><td class="num">${m.line}</td><td>${escapeHtml(m.name || "—")}</td><td><span class="badge ${m.level === "error" ? "badge-danger" : m.level === "skip" ? "badge-warn" : "badge-ok"}">${m.level === "error" ? "✕ Fehler" : m.level === "skip" ? "– übersprungen" : "✓ ok"}</span> ${escapeHtml(m.text)}</td></tr>`).join("")}</tbody>
        </table></div>`;
      if (!r.dryRun && r.created > 0) await loadTags();
    } catch (err) {
      report.innerHTML = "";
      showFormError(form, err.message);
    }
  }
  form.addEventListener("submit", (e) => { e.preventDefault(); send(true); });
  document.getElementById("im-go").addEventListener("click", () => send(false));
}

// --- Einstellungen -------------------------------------------------------------------------------------
async function renderSettings() {
  const settings = await api("/api/settings");
  view.innerHTML = `
    <div class="grid-two">
      <section class="card">
        <div class="card-head"><h2>Nummernkreis und Papierkorb</h2></div>
        <p class="muted">Jeder neue Kunde bekommt eine fortlaufende Nummer. Das Präfix steht davor; vergebene Nummern bleiben unverändert und werden nie erneut vergeben.</p>
        <form id="settings-form" class="stack">
          ${field(`<label for="st-prefix">Präfix</label>`, `<input id="st-prefix" maxlength="8" value="${escapeHtml(settings.numberPrefix)}" placeholder="K-">`, `<span class="hint">Nächste Nummer: <span class="mono" id="st-preview">${escapeHtml(settings.nextNumberExample)}</span></span>`)}
          ${field(`<label for="st-trash">Papierkorb-Frist (Tage)</label>`, `<input id="st-trash" type="number" min="${settings.trashDaysMin}" max="${settings.trashDaysMax}" step="1" value="${escapeHtml(String(settings.trashDays))}">`, `<span class="hint">Gelöschte Kunden werden nach so vielen Tagen endgültig gelöscht — systemweit, in allen Werkzeugen (${settings.trashDaysMin}–${settings.trashDaysMax}).</span>`)}
          <p class="field-error form-error" hidden></p>
          <div class="actions" style="justify-content:flex-start;"><button type="submit" class="btn btn-primary">Speichern</button></div>
        </form>
      </section>
      <section class="card">
        <div class="card-head"><h2>Tags</h2><button type="button" class="btn btn-ghost btn-sm" id="new-tag-btn">${PLUS_ICON} Tag anlegen</button></div>
        <p class="muted">Tags ordnen Kunden nach Branche, Vertragsart oder Bedeutung. Die Farbe ist nur Beiwerk — gelesen wird der Name.</p>
        <div id="tags-body"></div>
      </section>
    </div>
  `;
  const form = document.getElementById("settings-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api("/api/settings", {
        method: "PUT",
        body: { numberPrefix: document.getElementById("st-prefix").value, trashDays: Number(document.getElementById("st-trash").value) },
      });
      meta.numberPrefix = r.numberPrefix;
      meta.trashDays = r.trashDays;
      showFormError(form, "");
      renderSettings();
    } catch (err) {
      showFormError(form, err.message);
    }
  });
  document.getElementById("new-tag-btn").addEventListener("click", () => openTagEditor(null));
  renderTagList();
}

function renderTagList() {
  const body = document.getElementById("tags-body");
  if (!body) return;
  if (tagsCache.length === 0) {
    body.innerHTML = `<p class="muted">Noch keine Tags angelegt.</p>`;
    return;
  }
  body.innerHTML = `<ul class="list">${tagsCache.map((t) => `<li class="list-row">
    <span class="chip tag-${escapeHtml(t.color || "grau")}">${escapeHtml(t.name)}</span>
    <span class="muted nowrap">${t.count} Kunde(n)</span>
    <span class="spacer"></span>
    <button type="button" class="btn btn-ghost btn-sm tag-edit" data-name="${escapeHtml(t.name)}">Bearbeiten</button>
    <button type="button" class="btn btn-ghost btn-sm tag-delete" data-name="${escapeHtml(t.name)}">Löschen</button>
  </li>`).join("")}</ul>`;
  body.querySelectorAll(".tag-edit").forEach((b) => b.addEventListener("click", () => openTagEditor(tagsCache.find((t) => t.name === b.dataset.name))));
  body.querySelectorAll(".tag-delete").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Tag „${b.dataset.name}“ löschen? Er wird auch bei allen Kunden entfernt.`))) return;
    await api(`/api/tags/${encodeURIComponent(b.dataset.name)}`, { method: "DELETE" });
    await loadTags();
    renderTagList();
  }));
}

function openTagEditor(existing) {
  const t = existing || { name: "", color: "grau" };
  const overlay = openDialog(`
    <h2>${existing ? "Tag bearbeiten" : "Tag anlegen"}</h2>
    <form id="tag-form" class="stack">
      ${field(`<label for="tg-name">Name <span aria-hidden="true">*</span></label>`, `<input id="tg-name" required maxlength="40" value="${escapeHtml(t.name)}">`)}
      ${field(`<label for="tg-color">Farbe</label>`, `<select id="tg-color">${meta.tagColors.map((c) => `<option value="${c}" ${t.color === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}</select>`, `<span class="hint">Die Farbe ersetzt nie den Namen — sie steht nur daneben.</span>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#tag-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = { name: overlay.querySelector("#tg-name").value, color: overlay.querySelector("#tg-color").value };
    try {
      if (existing) await api(`/api/tags/${encodeURIComponent(existing.name)}`, { method: "PUT", body });
      else await api("/api/tags", { method: "POST", body });
      overlay.remove();
      await loadTags();
      renderTagList();
    } catch (err) {
      showFormError(overlay, err.message);
    }
  });
}

// --- Papierkorb -----------------------------------------------------------------------------------------
async function renderTrash() {
  const data = await api("/api/trash");
  if (data.customers.length === 0) {
    view.innerHTML = `<div class="empty-state"><h2>Papierkorb ist leer</h2><p>Deaktivierte Kunden landen hier. Sie bleiben in den Apps als inaktive Zeile erhalten — es gehen keine Tickets, Dokumente oder Messwerte verloren.</p><a class="btn btn-ghost" href="#/kunden">Zur Kundenliste</a></div>`;
    return;
  }
  view.innerHTML = `
    <p class="muted">${data.customers.length} ${data.customers.length === 1 ? "Kunde" : "Kunden"} im Papierkorb. Diese Kunden sind für alle Werkzeuge inaktiv. Nach ${meta.trashDays} Tagen im Papierkorb werden sie automatisch endgültig gelöscht — systemweit, in allen Werkzeugen. Wiederherstellen macht sie vorher überall wieder sichtbar.</p>
    <div class="table-wrap"><table class="data-table">
      <caption class="sr-only">Papierkorb, ${data.customers.length} Kunden mit Frist zum endgültigen Löschen</caption>
      <thead><tr><th scope="col">Nummer</th><th scope="col">Name</th><th scope="col">Ort</th><th scope="col">Deaktiviert am</th><th scope="col">Papierkorb-Frist</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${data.customers.map((c) => `<tr class="${c.purgedAt ? "is-purged" : ""}">
        <td class="mono">${escapeHtml(c.number || "—")}</td>
        <td><a href="#/kunden/${escapeHtml(c.id)}">${escapeHtml(c.name)}</a></td>
        <td>${escapeHtml(c.city || "—")}</td>
        <td>${fmtDay(c.deletedAt)}</td>
        <td>${c.purgedAt
          ? `<span class="badge">✕ endgültig gelöscht am ${fmtDay(c.purgedAt)}</span>`
          : `<span class="muted">wird endgültig gelöscht am ${fmtDay(purgeDueDate(c.deletedAt))}</span>`}</td>
        <td>${c.purgedAt
          ? '<span class="muted">—</span>'
          : me.isAdmin
          ? `<div class="cluster"><button type="button" class="btn btn-ghost btn-sm restore-btn" data-id="${escapeHtml(c.id)}">Wiederherstellen</button><button type="button" class="btn btn-ghost btn-sm purge-btn" data-id="${escapeHtml(c.id)}" data-name="${escapeHtml(c.name)}">Jetzt endgültig löschen</button></div>`
          : '<span class="muted">nur Administratoren</span>'}</td>
      </tr>`).join("")}</tbody>
    </table></div>
  `;
  view.querySelectorAll(".restore-btn").forEach((b) => b.addEventListener("click", async () => {
    await api(`/api/customers/${encodeURIComponent(b.dataset.id)}/restore`, { method: "POST" });
    render();
  }));
  view.querySelectorAll(".purge-btn").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`„${b.dataset.name}“ jetzt endgültig löschen? In allen Modulen werden Tickets, Dokumente, Geräte und Verläufe dieses Kunden entfernt. Das lässt sich nicht rückgängig machen.`, "Endgültig löschen"))) return;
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
  wireTabs();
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
