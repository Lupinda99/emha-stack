// customers — Oberfläche des zentralen Kundenstamms. Vanilla JS, kein Build-Schritt, keine
// Inline-Skripte (CSP script-src 'self'). Ansichten: Kundenliste, Kundenakte (#/kunden/:id),
// Import/Export, Einstellungen, Papierkorb.
const view = document.getElementById("view");
let me = { username: "", name: "", email: "", isAdmin: false, brandName: "" };
let meta = { statuses: ["aktiv", "inaktiv", "interessent"], statusLabels: {}, tagColors: ["grau"], industries: [], apps: [], numberPrefix: "K-", trashDays: 30 };
let tagsCache = [];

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
const BACK_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg>';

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
const TABS = ["kunden", "import", "einstellungen", "papierkorb"];
let activeTab = "kunden";

function parseHash() {
  const h = location.hash.replace(/^#\/?/, "");
  const [tab, id] = h.split("/");
  return { tab: TABS.includes(tab) ? tab : "kunden", id: id || null };
}
function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}
function syncTabAttrs() {
  document.querySelectorAll('[role="tablist"] [role="tab"]').forEach((btn) => {
    const selected = btn.dataset.tab === activeTab;
    btn.setAttribute("aria-selected", String(selected));
    btn.classList.toggle("active", selected);
    btn.tabIndex = selected ? 0 : -1;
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
  try {
    await loadTags();
    if (tab === "kunden" && id) await renderCustomerDetail(id);
    else if (tab === "kunden") await renderCustomers();
    else if (tab === "import") await renderImport();
    else if (tab === "einstellungen") await renderSettings();
    else if (tab === "papierkorb") await renderTrash();
  } catch (err) {
    view.innerHTML = `<p class="field-error">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
}

// --- Kundenliste ------------------------------------------------------------------------------------
let filter = { q: "", status: "", tag: "" };

async function renderCustomers() {
  const params = new URLSearchParams();
  for (const k of ["q", "status", "tag"]) if (filter[k]) params.set(k, filter[k]);
  const data = await api(`/api/customers?${params}`);

  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">Kunden <span class="muted">(${data.customers.length}${data.customers.length !== data.total ? ` von ${data.total}` : ""})</span></h2>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="/api/export.csv?${params}" download>${DOWNLOAD_ICON} CSV</a>
      <button type="button" class="btn btn-primary" id="new-customer-btn">${PLUS_ICON} Kunde anlegen</button>
    </div>
    <form class="filter-bar" id="filter-form" aria-label="Filter">
      <label class="sr-only" for="f-q">Suche</label>
      <input id="f-q" type="search" placeholder="Suche: Name, Nummer, Ort, Ansprechpartner" value="${escapeHtml(filter.q)}">
      <label class="sr-only" for="f-status">Status</label>
      <select id="f-status"><option value="">Alle Status</option>${meta.statuses.map((s) => `<option value="${s}" ${filter.status === s ? "selected" : ""}>${escapeHtml(STATUS_LABELS[s] || s)}</option>`).join("")}</select>
      <label class="sr-only" for="f-tag">Tag</label>
      <select id="f-tag"><option value="">Alle Tags</option>${tagsCache.map((t) => `<option value="${escapeHtml(t.name)}" ${filter.tag === t.name ? "selected" : ""}>${escapeHtml(t.name)} (${t.count})</option>`).join("")}</select>
      <button type="button" class="btn btn-ghost btn-sm" id="f-reset">Zurücksetzen</button>
    </form>
    <div id="customers-body"></div>
  `;
  document.getElementById("new-customer-btn").addEventListener("click", () => openCustomerDialog(null));
  const apply = () => {
    filter = { q: document.getElementById("f-q").value.trim(), status: document.getElementById("f-status").value, tag: document.getElementById("f-tag").value };
    renderCustomers();
  };
  document.getElementById("f-status").addEventListener("change", apply);
  document.getElementById("f-tag").addEventListener("change", apply);
  document.getElementById("filter-form").addEventListener("submit", (e) => { e.preventDefault(); apply(); });
  let qTimer;
  document.getElementById("f-q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(apply, 350); });
  document.getElementById("f-reset").addEventListener("click", () => { filter = { q: "", status: "", tag: "" }; renderCustomers(); });

  const body = document.getElementById("customers-body");
  if (data.customers.length === 0) {
    const filtered = filter.q || filter.status || filter.tag;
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
    <thead><tr><th>Nummer</th><th>Name</th><th>Ort</th><th>Ansprechpartner</th><th>Tags</th><th>Status</th></tr></thead>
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

  view.innerHTML = `
    <div class="view-header no-print">
      <p class="crumb"><a href="#/kunden">${BACK_ICON} Kunden</a> / ${escapeHtml(c.name)}</p>
    </div>
    ${c.purgedAt
      ? `<div class="callout is-purged"><strong>Endgültig gelöscht</strong> am ${fmtDay(c.purgedAt)}. Notizen, Anschrift, E-Mail und Telefon wurden entfernt; Name und Nummer bleiben als Verweis fürs Änderungsprotokoll stehen. Das lässt sich nicht rückgängig machen.</div>`
      : c.deletedAt
      ? `<div class="callout callout-warn"><strong>Im Papierkorb.</strong> Dieser Kunde ist für die Apps inaktiv und wird endgültig gelöscht am ${fmtDay(purgeDueDate(c.deletedAt))}. Im Reiter „Papierkorb“ lässt er sich wiederherstellen.</div>`
      : ""}
    ${c.mergedInto ? `<div class="callout"><strong>Zusammengeführt.</strong> Dieser Kunde wurde in einen anderen überführt.</div>` : ""}
    <div class="detail-head${c.purgedAt ? " is-purged" : ""}">
      <span class="mono customer-number">${escapeHtml(c.number || "—")}</span>
      <h2>${escapeHtml(c.name)}</h2>
      ${statusBadge(c.status)}
      <span class="spacer"></span>
      <div class="cluster no-print">
        ${!c.purgedAt ? `<button type="button" class="btn btn-ghost btn-sm" id="edit-btn">Bearbeiten</button>` : ""}
        ${me.isAdmin && !c.deletedAt ? `<button type="button" class="btn btn-ghost btn-sm" id="merge-btn">${MERGE_ICON} Zusammenführen</button>` : ""}
        ${me.isAdmin && !c.deletedAt ? `<button type="button" class="btn btn-danger btn-sm" id="delete-btn">Deaktivieren</button>` : ""}
        ${me.isAdmin && c.deletedAt && !c.purgedAt ? `<button type="button" class="btn btn-danger btn-sm" id="purge-btn">Jetzt endgültig löschen</button>` : ""}
      </div>
    </div>
    <div class="detail-layout">
      <div class="stack">
        <section class="card">
          <div class="card-head"><h3>Stammdaten</h3></div>
          <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
          <div class="field" style="margin-top:var(--space-4);">
            <span class="field-label">Tags</span>
            <div class="cluster">${tagChips(c.tags)}<button type="button" class="btn btn-ghost btn-sm" id="tags-btn">Tags ändern</button></div>
          </div>
          <div class="field" style="margin-top:var(--space-3);">
            <span class="field-label">Notizen</span>
            <p class="notes">${c.notes ? escapeHtml(c.notes) : '<span class="is-empty">Keine Notizen.</span>'}</p>
          </div>
        </section>

        <section class="card">
          <div class="card-head"><h3>Ansprechpartner</h3>${c.purgedAt ? "" : `<button type="button" class="btn btn-ghost btn-sm no-print" id="new-contact-btn">${PLUS_ICON} Hinzufügen</button>`}</div>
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
          <div class="card-head"><h3>In den Werkzeugen</h3><span class="muted" id="cockpit-note">${c.deletedAt ? "" : "wird geladen …"}</span></div>
          <div id="cockpit-body">${c.deletedAt
            ? `<p class="muted">Im Papierkorb — Cockpit ausgesetzt.</p>`
            : `<div class="loading-state" role="status"><span class="sr-only">Cockpit lädt …</span><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`}</div>
        </section>
      </div>
      <aside class="stack">
        <section class="card card-sm">
          <h3>Änderungsprotokoll</h3>
          ${data.changes.length === 0 ? '<p class="muted">Noch keine Einträge.</p>' : `<ul class="timeline">${data.changes.map((ch) => `<li><span class="when">${fmtDate(ch.ts)}</span><span>${escapeHtml(ch.summary)}${ch.actor ? ` <span class="muted">· ${escapeHtml(ch.actor)}</span>` : ""}${ch.app ? ` <span class="muted">· ${escapeHtml(ch.app)}</span>` : ""}</span></li>`).join("")}</ul>`}
        </section>
        ${data.mergedFrom.length ? `<section class="card card-sm"><h3>Hierher zusammengeführt</h3><ul class="list">${data.mergedFrom.map((m) => `<li class="list-row"><span>${escapeHtml(m.name)}</span><span class="mono muted">${escapeHtml(m.number || "")}</span></li>`).join("")}</ul></section>` : ""}
      </aside>
    </div>
  `;

  document.getElementById("edit-btn")?.addEventListener("click", () => openCustomerDialog(c));
  document.getElementById("tags-btn")?.addEventListener("click", () => openTagsDialog(c));
  document.getElementById("new-contact-btn")?.addEventListener("click", () => openContactDialog(c.id, null));
  document.getElementById("merge-btn")?.addEventListener("click", () => openMergeDialog(c));
  document.getElementById("delete-btn")?.addEventListener("click", async () => {
    if (!(await confirmDialog(`„${c.name}“ deaktivieren? Der Kunde wandert in den Papierkorb, die Apps setzen ihre Zeile auf inaktiv. Es gehen keine Daten verloren.`, "Deaktivieren"))) return;
    try {
      await api(`/api/customers/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      navigate("#/kunden");
    } catch (err) {
      view.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
    }
  });
  document.getElementById("purge-btn")?.addEventListener("click", async () => {
    if (!(await confirmDialog(`„${c.name}“ jetzt endgültig löschen? In allen Modulen werden Tickets, Dokumente, Geräte und Verläufe dieses Kunden entfernt. Das lässt sich nicht rückgängig machen.`, "Endgültig löschen"))) return;
    try {
      await api(`/api/customers/${encodeURIComponent(c.id)}/purge`, { method: "POST" });
      render();
    } catch (err) {
      view.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
    }
  });
  view.querySelectorAll(".contact-edit").forEach((b) => b.addEventListener("click", () => openContactDialog(c.id, data.contacts.find((k) => k.id === b.dataset.id))));
  view.querySelectorAll(".contact-delete").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Ansprechpartner „${b.dataset.name}“ entfernen?`, "Entfernen"))) return;
    await api(`/api/contacts/${encodeURIComponent(b.dataset.id)}`, { method: "DELETE" });
    render();
  }));

  if (!c.deletedAt) loadCockpit(c.id);
}

async function loadCockpit(id) {
  const body = document.getElementById("cockpit-body");
  const note = document.getElementById("cockpit-note");
  if (!body) return;
  let data;
  try {
    data = await api(`/api/customers/${encodeURIComponent(id)}/cockpit`);
  } catch (err) {
    body.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    if (note) note.textContent = "";
    return;
  }
  if (!document.getElementById("cockpit-body")) return;
  const reachable = data.apps.filter((a) => a.ok).length;
  if (note) note.textContent = `${reachable} von ${data.apps.length} Werkzeugen erreichbar · Stand ${fmtDate(data.checkedAt)}`;
  body.innerHTML = `<ul class="cockpit-grid">${data.apps.map((a) => {
    if (!a.ok) return `<li class="cockpit-tile is-down"><span class="cockpit-app">${escapeHtml(a.label)}</span><span class="status-unknown">✕ nicht erreichbar</span></li>`;
    if (!a.items.length) return `<li class="cockpit-tile"><span class="cockpit-app">${escapeHtml(a.label)}</span><span class="is-empty">keine Einträge</span></li>`;
    return `<li class="cockpit-tile"><span class="cockpit-app">${escapeHtml(a.label)}</span><ul class="cockpit-items">${a.items.map((i) => `<li>${i.url ? `<a href="${escapeHtml(i.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(i.label)} ${EXTERNAL_ICON}</a>` : escapeHtml(i.label)}<span class="cockpit-value">${escapeHtml(String(i.value))}</span></li>`).join("")}</ul></li>`;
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
      ${tagsCache.length === 0 ? '<p class="muted">Es gibt noch keine Tags. Im Reiter „Einstellungen“ lassen sich welche anlegen — oder hier einfach eintragen.</p>' : `<div class="field"><span class="field-label">Vorschläge</span><div class="chips">${tagsCache.map((t, i) => `<label class="chip chip-check tag-${escapeHtml(t.color || "grau")}"><input type="checkbox" id="tag-${i}" value="${escapeHtml(t.name)}" ${current.has(t.name.toLowerCase()) ? "checked" : ""}> ${escapeHtml(t.name)}</label>`).join("")}</div></div>`}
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

async function openMergeDialog(customer) {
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
  target.addEventListener("change", async () => {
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
  });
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
          <thead><tr><th>Zeile</th><th>Name</th><th>Ergebnis</th></tr></thead>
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
    <div class="toolbar" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">Papierkorb <span class="muted">(${data.customers.length})</span></h2>
    </div>
    <p class="muted">Diese Kunden sind für alle Werkzeuge inaktiv. Nach ${meta.trashDays} Tagen im Papierkorb werden sie automatisch endgültig gelöscht — systemweit, in allen Werkzeugen. Wiederherstellen macht sie vorher überall wieder sichtbar.</p>
    <div class="table-wrap"><table class="data-table">
      <thead><tr><th>Nummer</th><th>Name</th><th>Ort</th><th>Deaktiviert am</th><th>Papierkorb-Frist</th><th></th></tr></thead>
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
  window.addEventListener("hashchange", render);
  try {
    const [m, mt] = await Promise.all([api("/api/me"), api("/api/meta")]);
    me = m;
    meta = { ...meta, ...mt };
    if (me.isAdmin) document.getElementById("admin-link")?.classList.remove("hidden");
  } catch {}
  if (!location.hash) history.replaceState(null, "", "#/kunden");
  render();
})();
