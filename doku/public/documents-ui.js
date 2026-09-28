// Kundendokumente — Oberfläche (Liste, Dokumentseite, Editor, Versionshistorie).
//
// Eigene Datei statt weiterer 900 Zeilen in app.js. Geladen NACH app.js; beide sind klassische
// Skripte ohne Modulgrenze, die Funktionen hier stehen deshalb im selben globalen Namensraum und
// benutzen die vorhandenen Bausteine (escapeHtml, api, openDialog, meState, formatDateDe, …)
// direkt — genau wie jede andere Ansicht dieser App. Aufgerufen wird nichts davon beim Laden,
// sondern erst aus route(), also lange nachdem beide Dateien geparst sind.
//
// Gerendert wird Markdown ausschließlich über DokuMarkdown (public/markdown.js): dieser Renderer
// escapet jeden Textknoten selbst. Nirgends in dieser Datei landet Text einer Eingabe unescapt in
// innerHTML.
"use strict";

// In Dokumenten stehen keine Geheimnisse — das ist eine Produktentscheidung (siehe Migration 014)
// und muss dort stehen, wo jemand gerade tippt, nicht in einer Anleitung.
const DOC_SECRET_HINT = "Keine Passwörter in Dokumente — dafür Zugangsdaten verwenden.";

const DOC_ICON_PIN =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"></path><path d="M9 10.76V5h6v5.76l2.5 3.24H6.5z"></path></svg>';
const DOC_ICON_FOLDER =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>';

// Filterzustand der Liste. Bewusst außerhalb der Render-Funktion: wer aus einem Dokument
// zurückkommt, soll seinen Ordner und seine Suche wiederfinden.
const docListState = { customerId: null, folder: "", tag: "", q: "", showDeleted: false, sort: "", sortDir: "asc" };

function docListStateFor(customerId) {
  if (String(docListState.customerId) !== String(customerId)) {
    docListState.customerId = String(customerId);
    docListState.folder = "";
    docListState.tag = "";
    docListState.q = "";
    docListState.showDeleted = false;
    docListState.sort = "";
    docListState.sortDir = "asc";
  }
  return docListState;
}

// Titel, Ordner, geändert am (Spec §4.2). Ohne Sortierung bleibt die Reihenfolge des Servers —
// angepinnte Dokumente zuerst, danach das zuletzt Geänderte.
const DOC_SORT_OPTIONS = [
  { key: "title", label: "Titel" },
  { key: "folder", label: "Ordner" },
  { key: "updated_at", label: "geändert am" },
];
function docSortValue(d, key) {
  if (key === "updated_at") return d.updated_at || "";
  return String(d[key] || "").trim();
}

function docDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? "—"
    : `${d.toLocaleDateString("de-DE")} ${d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`;
}

function docQuery(state) {
  const p = new URLSearchParams();
  if (state.folder) p.set("folder", state.folder);
  if (state.tag) p.set("tag", state.tag);
  if (state.q.length >= 2) p.set("q", state.q);
  if (state.showDeleted) p.set("deleted", "1");
  const s = p.toString();
  return s ? `?${s}` : "";
}

// ============================================================================
// Sortierung für die beiden Listen, die keine Datensatztabelle sind
// ============================================================================
//
// Dokumente und Assets sind Karten-/Listenansichten, keine `data-table` — die Sortier-Köpfe der
// Datensatzlisten (renderRecordListSection) haben hier also keine Spalte, an der sie hängen
// könnten. Dieselbe Bedienung trotzdem: ein Klick wählt das Feld, der nächste dreht die Richtung
// um, der Pfeil sagt welche — nur als Leiste über der Liste statt als Tabellenkopf.
//
// Steht in dieser Datei, weil sie vor assets-ui.js geladen wird; beide teilen sich den globalen
// Namensraum wie alles andere in dieser App auch.

// Wann die Leiste überhaupt dasteht: bei mehr als einem Eintrag — ODER solange eine Sortierung
// aktiv ist. Ohne den zweiten Teil verschwindet sie in dem Moment, in dem ein Filter die Liste auf
// einen Eintrag zusammenzieht, und die gesetzte Sortierung wäre nicht mehr zurückzunehmen; sie
// griffe aber weiter, sobald der Filter wieder aufgeht. Gilt für Dokumente und Assets gleich.
function listSortControlVisible(items, state) {
  return items.length > 1 || !!state.sort;
}

function listSortControlHtml(options, state) {
  return `
    <div class="sort-control" role="group" aria-label="Liste sortieren">
      <span class="chip-group-label">Sortieren</span>
      ${options
        .map((o) => {
          const active = state.sort === o.key;
          const dirWord = state.sortDir === "desc" ? "absteigend" : "aufsteigend";
          return `<button type="button" class="chip list-sort-btn" data-sort="${escapeHtml(o.key)}"
                    aria-pressed="${active}"
                    aria-label="${escapeHtml(o.label)}${active ? `, ${dirWord} sortiert` : ""}">${escapeHtml(o.label)}<span
                    class="sort-arrow" aria-hidden="true">${active ? (state.sortDir === "desc" ? "↓" : "↑") : ""}</span></button>`;
        })
        .join("")}
    </div>`;
}

function wireListSortControl(container, state, redraw) {
  container.querySelectorAll(".list-sort-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.sort;
      if (state.sort === key) {
        // Dritter Klick auf dasselbe Feld hebt die Sortierung wieder auf — zurück zur Reihenfolge,
        // die der Server liefert (bei Dokumenten: angepinnte zuerst).
        if (state.sortDir === "desc") {
          state.sort = "";
          state.sortDir = "asc";
        } else {
          state.sortDir = "desc";
        }
      } else {
        state.sort = key;
        state.sortDir = "asc";
      }
      redraw();
    });
  });
}

// Sortiert eine Kopie; `valueOf` liefert Text oder "" (Unbesetztes sinkt immer nach unten, in
// beide Richtungen — dieselbe Regel wie in recordSortValue/currentRows der Datensatzlisten).
function sortListItems(items, state, valueOf) {
  if (!state.sort) return items;
  const dir = state.sortDir === "desc" ? -1 : 1;
  return [...items].sort((a, b) => {
    const av = valueOf(a, state.sort);
    const bv = valueOf(b, state.sort);
    if (!av !== !bv) return av ? -1 : 1;
    if (!av && !bv) return 0;
    return dir * String(av).localeCompare(String(bv), "de", { numeric: true, sensitivity: "base" });
  });
}

// ============================================================================
// Liste
// ============================================================================

// Eigenständige Seite (#/kunden/:id/dokumente) — dieselbe Liste steckt auch im Reiter
// "Dokumente" der IT-Dokumentation, deshalb ist der eigentliche Inhalt eine Section-Funktion.
async function renderDocumentsView(customerId) {
  view.innerHTML = loadingHtml("Lädt Dokumente...");
  const { customer } = await api(`/api/customers/${customerId}`);
  setHeaderPath([customer.name, `#/kunden/${customerId}/it-doku`], ["Dokumente", `#/kunden/${customerId}/dokumente`]);
  setShellCustomer(customer);
  view.innerHTML = `
    <div class="view-header">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${customerId}/it-doku">${escapeHtml(customer.name)}</a></div>
        <h1>Dokumente</h1>
      </div>
      <div class="cluster">
        ${rmmButtonHtml(customerId)}
        <a class="btn btn-ghost" href="#/kunden/${customerId}/it-doku">IT-Dokumentation</a>
      </div>
    </div>
    <div id="doc-section"></div>`;
  await renderDocumentsSection(document.getElementById("doc-section"), customerId);
}

async function renderDocumentsSection(container, customerId) {
  const state = docListStateFor(customerId);
  // Auf der Kundenseite (Übersicht-Runde 2026-09-22) wandern die Knöpfe in den Seitenkopf.
  const itDokuHost = !!container.closest("#itdoku-content") && typeof setItDokuTabActions === "function";
  container.innerHTML = loadingTextHtml("Lädt Dokumente...");
  const tabToken = itDokuHost && typeof itDokuTabToken === "function" ? itDokuTabToken() : null;
  const data = await api(`/api/customers/${customerId}/documents${docQuery(state)}`);
  // Auf der Kundenseite: kam die Antwort erst nach einem Reiterwechsel, gehört sie nicht mehr
  // hierher — weder ihr Inhalt noch ihre Menüeinträge (Review P3, siehe setItDokuTabActions).
  if (tabToken !== null && tabToken !== itDokuTabToken()) return;

  container.innerHTML = `
    <div class="doc-layout">
      <aside class="doc-side" aria-label="Ordner und Schlagworte">
        <label class="sr-only" for="doc-search">Dokumente durchsuchen</label>
        <input id="doc-search" class="page-search-input" type="search" placeholder="Dokumente durchsuchen..."
               autocomplete="off" value="${escapeHtml(state.q)}">
        ${docFolderTreeHtml(data.folders, state)}
        ${docTagsHtml(data.tags, state)}
        ${
          data.deletedCount > 0 || state.showDeleted
            ? `<button type="button" class="btn btn-ghost btn-sm doc-trash-btn" id="doc-trash-btn" aria-pressed="${state.showDeleted}">
                 ${state.showDeleted ? "← Zurück zu den Dokumenten" : `Papierkorb (${data.deletedCount})`}
               </button>`
            : ""
        }
      </aside>
      <div class="doc-main">
        <div class="toolbar doc-toolbar">
          <span class="muted">${docCountLabel(data, state)}</span>
          ${
            // Auf der Kundenseite stehen „Dokument anlegen" (Hauptaktion) und „Vorlagen" (Mehr-Menü,
            // Gruppe „Dokumente") im Seitenkopf — siehe unten, setItDokuTabActions.
            itDokuHost
              ? ""
              : `<span class="cluster">
            ${meState.canWrite && !state.showDeleted ? `<button type="button" class="btn btn-ghost btn-sm" id="doc-templates-btn">Vorlagen</button>` : ""}
            ${meState.canWrite && !state.showDeleted ? `<button type="button" class="btn btn-primary btn-sm" id="doc-new-btn">+ Neues Dokument</button>` : ""}
          </span>`
          }
        </div>
        ${listSortControlVisible(data.items, state) ? listSortControlHtml(DOC_SORT_OPTIONS, state) : ""}
        <p class="hint doc-hint">${escapeHtml(DOC_SECRET_HINT)}</p>
        ${docListHtml(sortListItems(data.items, state, docSortValue), customerId, state)}
      </div>
    </div>`;

  const reload = () => renderDocumentsSection(container, customerId);
  wireListSortControl(container, state, reload);

  const search = container.querySelector("#doc-search");
  let searchTimer = null;
  search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    const value = search.value.trim();
    searchTimer = setTimeout(() => {
      if (value === state.q) return;
      state.q = value;
      reload();
    }, 300);
  });

  container.querySelectorAll(".doc-folder-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.folder = btn.dataset.folder === state.folder ? "" : btn.dataset.folder;
      reload();
    });
  });
  container.querySelectorAll(".doc-tag-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tag = btn.dataset.tag === state.tag ? "" : btn.dataset.tag;
      reload();
    });
  });
  container.querySelector("#doc-trash-btn")?.addEventListener("click", () => {
    state.showDeleted = !state.showDeleted;
    reload();
  });
  container.querySelector("#doc-new-btn")?.addEventListener("click", () => openNewDocumentDialog(customerId, state.folder));
  container.querySelector("#doc-new-empty")?.addEventListener("click", () => openNewDocumentDialog(customerId, state.folder));
  container.querySelector("#doc-filter-reset")?.addEventListener("click", () => {
    state.q = "";
    state.folder = "";
    state.tag = "";
    reload();
  });
  container.querySelector("#doc-templates-btn")?.addEventListener("click", () => openDocumentTemplatesDialog());
  if (itDokuHost) {
    const writable = meState.canWrite && !state.showDeleted;
    setItDokuTabActions({
      token: tabToken ?? undefined,
      primary: writable ? { label: "Dokument anlegen", run: () => openNewDocumentDialog(customerId, state.folder) } : null,
      key: "documents",
      groupLabel: "Dokumente",
      items: writable ? [{ label: "Vorlagen verwalten", run: () => openDocumentTemplatesDialog() }] : [],
    });
  }
  container.querySelectorAll(".doc-restore-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api(`/api/documents/${btn.dataset.id}/restore`, { method: "POST" });
      reload();
    });
  });
}

function docCountLabel(data, state) {
  if (state.showDeleted) return `${data.items.length} im Papierkorb`;
  const n = data.items.length;
  const filtered = state.folder || state.tag || state.q.length >= 2;
  return `${n} ${n === 1 ? "Dokument" : "Dokumente"}${filtered ? " (gefiltert)" : ""}`;
}

function docFolderTreeHtml(folders, state) {
  const rows = folders
    .map(
      (f) => `
      <button type="button" class="doc-folder-btn${f.path === state.folder ? " is-active" : ""}"
              style="padding-left:${0.4 + f.depth * 0.8}rem" data-folder="${escapeHtml(f.path)}"
              aria-pressed="${f.path === state.folder}">
        ${DOC_ICON_FOLDER}<span class="doc-folder-name">${escapeHtml(f.name)}</span>
        <span class="doc-folder-count">${f.total}</span>
      </button>`
    )
    .join("");
  return `
    <nav class="doc-folders">
      <button type="button" class="doc-folder-btn${state.folder ? "" : " is-active"}" data-folder="" aria-pressed="${!state.folder}">
        <span class="doc-folder-name">Alle Ordner</span>
      </button>
      ${rows || `<p class="muted doc-side-empty">Noch keine Ordner.</p>`}
    </nav>`;
}

function docTagsHtml(tags, state) {
  if (tags.length === 0) return "";
  return `
    <div class="doc-tags">
      <p class="section-label">Schlagworte</p>
      <div class="chips">
        ${tags
          .map(
            (t) => `<button type="button" class="chip doc-tag-btn${t.name === state.tag ? " is-active" : ""}"
                      data-tag="${escapeHtml(t.name)}" aria-pressed="${t.name === state.tag}">
                      ${escapeHtml(t.name)} <span class="chip-count">${t.count}</span></button>`
          )
          .join("")}
      </div>
    </div>`;
}

function docListHtml(items, customerId, state) {
  if (items.length === 0) {
    if (state.showDeleted) {
      return `<div class="empty-state"><h2>Der Papierkorb ist leer</h2><p>Gelöschte Dokumente erscheinen hier und lassen sich wiederherstellen.</p></div>`;
    }
    if (state.q.length >= 2 || state.folder || state.tag) {
      return `<div class="empty-state"><h2>Keine Treffer</h2><p>Kein Dokument passt zu diesem Filter. Suchbegriff oder Ordner ändern.</p><button type="button" class="btn btn-ghost" id="doc-filter-reset">Filter zurücksetzen</button></div>`;
    }
    return `<div class="empty-state">
        <h2>Noch keine Dokumente</h2>
        <p>Hier stehen die Texte zu diesem Kunden: Netzwerkübersicht, Backup-Konzept, Wartungsvertrag, Notfall-Kontakte.
           Am schnellsten geht es aus einer Vorlage.</p>
        ${meState.canWrite ? `<button type="button" class="btn btn-primary" id="doc-new-empty">Dokument anlegen</button>` : ""}
      </div>`;
  }
  return `<div class="list doc-items">
    ${items
      .map(
        (d) => `
      <div class="list-row doc-item">
        <div class="doc-item-main">
          ${
            state.showDeleted
              ? `<span class="doc-item-title">${escapeHtml(d.title)}</span>`
              : `<a class="doc-item-title" href="#/kunden/${customerId}/dokumente/${d.id}">${escapeHtml(d.title)}</a>`
          }
          ${d.pinned ? `<span class="badge doc-pin" title="Angepinnt">${DOC_ICON_PIN} angepinnt</span>` : ""}
          ${d.folder ? `<span class="badge">${escapeHtml(d.folder)}</span>` : ""}
          ${(d.tags_json || []).map((t) => `<span class="tag-badge">${escapeHtml(t)}</span>`).join("")}
        </div>
        ${d.excerpt ? `<p class="doc-item-excerpt muted">${escapeHtml(d.excerpt)}</p>` : ""}
        <p class="doc-item-meta muted">
          Fassung ${d.version} · zuletzt geändert ${docDateTime(d.updated_at)}${d.updated_by ? ` von ${escapeHtml(d.updated_by)}` : ""}
          ${state.showDeleted ? ` · gelöscht ${docDateTime(d.deleted_at)}${d.deleted_by ? ` von ${escapeHtml(d.deleted_by)}` : ""}` : ""}
        </p>
        ${
          state.showDeleted && meState.canWrite
            ? `<div class="doc-item-actions"><button type="button" class="btn btn-ghost btn-sm doc-restore-btn" data-id="${d.id}">Wiederherstellen</button></div>`
            : ""
        }
      </div>`
      )
      .join("")}
  </div>`;
}

// ============================================================================
// Neues Dokument (leer oder aus einer Vorlage)
// ============================================================================

async function openNewDocumentDialog(customerId, presetFolder) {
  const { items: templates } = await api("/api/document-templates");
  openDialog(`
    <h2>Neues Dokument</h2>
    <form id="doc-new-form">
      <label for="doc-new-template">Vorlage</label>
      <select id="doc-new-template">
        <option value="">Leeres Dokument</option>
        ${templates
          .map((t) => `<option value="${t.id}" data-name="${escapeHtml(t.name)}" data-folder="${escapeHtml(t.folder)}">${escapeHtml(t.name)}</option>`)
          .join("")}
      </select>
      <p class="hint" id="doc-new-template-hint"></p>
      <label for="doc-new-title">Titel</label>
      <input id="doc-new-title" type="text" required maxlength="200" autofocus placeholder="z.B. Backup-Konzept">
      <label for="doc-new-folder">Ordner (optional)</label>
      <input id="doc-new-folder" type="text" maxlength="120" placeholder="z.B. Betrieb oder Standorte/Ulm"
             value="${escapeHtml(presetFolder || "")}">
      <p class="hint">${escapeHtml(DOC_SECRET_HINT)}</p>
      <div class="field-error" id="doc-new-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="doc-new-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Anlegen</button>
      </div>
    </form>`);

  const select = document.getElementById("doc-new-template");
  const titleInput = document.getElementById("doc-new-title");
  const folderInput = document.getElementById("doc-new-folder");
  const hint = document.getElementById("doc-new-template-hint");

  select.addEventListener("change", () => {
    const opt = select.selectedOptions[0];
    const tpl = templates.find((t) => String(t.id) === select.value);
    hint.textContent = tpl ? tpl.description : "";
    if (!opt.value) return;
    if (!titleInput.value.trim()) titleInput.value = opt.dataset.name || "";
    if (!folderInput.value.trim()) folderInput.value = opt.dataset.folder || "";
  });

  document.getElementById("doc-new-cancel").addEventListener("click", closeDialog);
  document.getElementById("doc-new-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = {
      title: titleInput.value,
      folder: folderInput.value,
      template_id: select.value ? Number(select.value) : undefined,
    };
    try {
      const { document: created } = await api(`/api/customers/${customerId}/documents`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      closeDialog();
      window.location.hash = `/kunden/${customerId}/dokumente/${created.id}?bearbeiten=1`;
    } catch (err) {
      document.getElementById("doc-new-error").textContent = err.message;
    }
  });
}

// ============================================================================
// Vorlagen verwalten (Bearbeiten nur für Administratoren)
// ============================================================================

async function openDocumentTemplatesDialog() {
  const { items, canEdit } = await api("/api/document-templates");
  openDialog(`
    <h2>Vorlagen</h2>
    <p class="muted">Vorlagen gelten für alle Kunden.${canEdit ? "" : " Bearbeiten dürfen sie nur Administratoren."}</p>
    <div class="list doc-template-list">
      ${
        items.length === 0
          ? `<p class="muted">Keine Vorlagen vorhanden.</p>`
          : items
              .map(
                (t) => `
        <div class="list-row"${canEdit ? ' data-row-menu=""' : ""}>
          <div>
            ${canEdit ? `<button type="button" class="row-link doc-tpl-edit" data-id="${t.id}">${escapeHtml(t.name)}</button>` : `<strong>${escapeHtml(t.name)}</strong>`}
            ${t.folder ? ` <span class="badge">${escapeHtml(t.folder)}</span>` : ""}
            ${t.description ? `<p class="mt-1 mb-0 mx-0 muted">${escapeHtml(t.description)}</p>` : ""}
          </div>
        </div>`
              )
              .join("")
      }
    </div>
    <div class="actions">
      ${canEdit ? `<button type="button" class="btn btn-ghost" id="doc-tpl-new">+ Neue Vorlage</button>` : ""}
      <button type="button" class="btn btn-primary" id="doc-tpl-close">Schließen</button>
    </div>`);
  document.getElementById("doc-tpl-close").addEventListener("click", closeDialog);
  document.getElementById("doc-tpl-new")?.addEventListener("click", () => openTemplateEditDialog(null));
  document.querySelectorAll(".doc-tpl-edit").forEach((btn) => {
    btn.addEventListener("click", () => openTemplateEditDialog(items.find((t) => String(t.id) === btn.dataset.id)));
  });
}

function openTemplateEditDialog(template) {
  const isEdit = !!template;
  openDialog(`
    <h2>${isEdit ? "Vorlage bearbeiten" : "Neue Vorlage"}</h2>
    <form id="doc-tpl-form">
      <label for="tpl-name">Name</label>
      <input id="tpl-name" type="text" required maxlength="200" autofocus>
      <label for="tpl-desc">Kurzbeschreibung</label>
      <input id="tpl-desc" type="text" maxlength="200">
      <label for="tpl-folder">Vorgeschlagener Ordner</label>
      <input id="tpl-folder" type="text" maxlength="120">
      <label for="tpl-body">Text (Markdown)</label>
      <textarea id="tpl-body" rows="14" class="mono"></textarea>
      <div class="field-error" id="doc-tpl-error"></div>
      <div class="actions">
        ${isEdit ? `<button type="button" class="btn btn-danger" id="tpl-delete">Löschen</button>` : ""}
        <button type="button" class="btn btn-ghost" id="tpl-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>`);
  // Werte über .value setzen, nie ins Markup interpoliert — der Text einer Vorlage ist freier
  // Eingabetext und enthält regelmäßig spitze Klammern und Anführungszeichen.
  document.getElementById("tpl-name").value = template ? template.name : "";
  document.getElementById("tpl-desc").value = template ? template.description : "";
  document.getElementById("tpl-folder").value = template ? template.folder : "";
  document.getElementById("tpl-body").value = template ? template.body_md : "";

  document.getElementById("tpl-cancel").addEventListener("click", () => openDocumentTemplatesDialog());
  document.getElementById("tpl-delete")?.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`Vorlage „${template.name}" wirklich löschen? Bestehende Dokumente bleiben unverändert.`)) return;
    await api(`/api/document-templates/${template.id}`, { method: "DELETE" });
    openDocumentTemplatesDialog();
  });
  document.getElementById("doc-tpl-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = JSON.stringify({
      name: document.getElementById("tpl-name").value,
      description: document.getElementById("tpl-desc").value,
      folder: document.getElementById("tpl-folder").value,
      body_md: document.getElementById("tpl-body").value,
    });
    try {
      if (isEdit) await api(`/api/document-templates/${template.id}`, { method: "PATCH", body });
      else await api("/api/document-templates", { method: "POST", body });
      openDocumentTemplatesDialog();
    } catch (err) {
      document.getElementById("doc-tpl-error").textContent = err.message;
    }
  });
}

// ============================================================================
// Dokumentseite
// ============================================================================

// "ansicht" | "bearbeiten" | "verlauf" — kein eigener Hash-Abschnitt, weil der Editor denselben
// Datensatz zeigt; nur der Bearbeitungsmodus steht als ?bearbeiten=1 im Hash, damit ein frisch
// angelegtes Dokument direkt im Editor landet.
let docPageMode = "ansicht";

async function renderDocumentPage(customerId, documentId, opts) {
  docPageMode = opts && opts.edit ? "bearbeiten" : "ansicht";
  view.innerHTML = loadingHtml("Lädt Dokument...");
  const data = await api(`/api/documents/${documentId}`);
  const doc = data.document;
  if (String(doc.customer_id) !== String(customerId)) {
    // Ein Link mit der falschen Kundennummer (umgezogenes Lesezeichen) landet trotzdem richtig.
    window.location.hash = `/kunden/${doc.customer_id}/dokumente/${doc.id}`;
    return;
  }
  setHeaderPath(
    [doc.customer_name, `#/kunden/${doc.customer_id}`],
    ["Dokumente", `#/kunden/${doc.customer_id}/it-doku?tab=dokumente`],
    doc.title
  );
  drawDocumentPage(doc, data.versionCount);
}

function drawDocumentPage(doc, versionCount) {
  const backHref = `#/kunden/${doc.customer_id}/dokumente`;
  view.innerHTML = `
    <div class="view-header no-print">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${doc.customer_id}">${escapeHtml(doc.customer_name)}</a> / <a href="${backHref}">Dokumente</a></div>
        <h1 id="doc-heading">${escapeHtml(doc.title)}</h1>
        <p class="mt-1 mb-0 mx-0 muted">
          ${doc.folder ? `${escapeHtml(doc.folder)} · ` : ""}Fassung ${doc.version} · zuletzt geändert ${docDateTime(doc.updated_at)}${doc.updated_by ? ` von ${escapeHtml(doc.updated_by)}` : ""}
        </p>
      </div>
      <div class="cluster" id="doc-page-actions"></div>
    </div>
    ${doc.deleted_at ? `<div class="callout callout-warn no-print" role="status"><strong>Gelöscht</strong> — dieses Dokument liegt im Papierkorb (seit ${docDateTime(doc.deleted_at)}).</div>` : ""}
    <div class="doc-page">
      <aside class="doc-aside no-print" id="doc-aside"></aside>
      <div class="doc-content" id="doc-content"></div>
    </div>`;

  drawDocumentActions(doc, versionCount);
  drawDocumentAside(doc);

  const content = document.getElementById("doc-content");
  if (docPageMode === "bearbeiten") {
    drawDocumentEditor(content, doc);
  } else if (docPageMode === "verlauf") {
    // Eigener Nachladeschritt und deshalb eigene Fehlerbehandlung: dispatchRoute hat die Seite
    // längst als geladen abgehakt, eine abgewiesene Zusage hinge sonst still in der Konsole.
    drawDocumentHistory(content, doc).catch((err) => {
      content.innerHTML = `<div class="empty-state"><h2>Die Versionen konnten nicht geladen werden</h2><p>${escapeHtml(err.message)}</p></div>`;
    });
  } else {
    drawDocumentBody(content, doc);
  }
}

function drawDocumentActions(doc, versionCount) {
  const actions = document.getElementById("doc-page-actions");
  const canEdit = meState.canWrite && !doc.deleted_at;
  actions.innerHTML = `
    ${docPageMode === "ansicht" ? `<button type="button" class="btn btn-ghost" id="doc-print-btn">Drucken</button>` : ""}
    <button type="button" class="btn btn-ghost" id="doc-history-btn" aria-pressed="${docPageMode === "verlauf"}">
      ${docPageMode === "verlauf" ? "Zurück zum Dokument" : `Versionen (${versionCount})`}
    </button>
    ${toolsMenuHtml([
      ...(can("doku.export")
        ? [
            { label: "Als PDF herunterladen", href: `/api/documents/${doc.id}/export.pdf` },
            { label: "Als Markdown herunterladen", href: `/api/documents/${doc.id}/export.md` },
          ]
        : []),
      ...(canEdit ? [{ label: doc.pinned ? "Nicht mehr anpinnen" : "Anpinnen", id: "doc-pin-btn" }] : []),
      ...(canEdit ? [{ label: "Ablage ändern (Ordner, Schlagworte)", id: "doc-meta-btn" }] : []),
      ...(canEdit ? [{ label: "Löschen", id: "doc-delete-btn", danger: true }] : []),
      ...(meState.canWrite && doc.deleted_at ? [{ label: "Wiederherstellen", id: "doc-restore-btn" }] : []),
    ])}
    ${canEdit && docPageMode !== "bearbeiten" ? `<button type="button" class="btn btn-primary" id="doc-edit-btn">Bearbeiten</button>` : ""}`;
  wireToolsMenu();

  document.getElementById("doc-print-btn")?.addEventListener("click", () => window.print());
  document.getElementById("doc-edit-btn")?.addEventListener("click", () => {
    docPageMode = "bearbeiten";
    reloadDocumentPage(doc.id, doc.customer_id);
  });
  document.getElementById("doc-history-btn").addEventListener("click", () => {
    docPageMode = docPageMode === "verlauf" ? "ansicht" : "verlauf";
    reloadDocumentPage(doc.id, doc.customer_id);
  });
  document.getElementById("doc-pin-btn")?.addEventListener("click", async () => {
    await api(`/api/documents/${doc.id}`, { method: "PATCH", body: JSON.stringify({ pinned: !doc.pinned }) });
    reloadDocumentPage(doc.id, doc.customer_id);
  });
  document.getElementById("doc-meta-btn")?.addEventListener("click", () => openDocumentMetaDialog(doc));
  document.getElementById("doc-delete-btn")?.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`Dokument „${doc.title}" in den Papierkorb legen? Es lässt sich dort wiederherstellen.`)) return;
    await api(`/api/documents/${doc.id}`, { method: "DELETE" });
    window.location.hash = `/kunden/${doc.customer_id}/dokumente`;
  });
  document.getElementById("doc-restore-btn")?.addEventListener("click", async () => {
    await api(`/api/documents/${doc.id}/restore`, { method: "POST" });
    reloadDocumentPage(doc.id, doc.customer_id);
  });
}

function reloadDocumentPage(documentId, customerId) {
  dispatchRoute(renderDocumentPage(customerId, documentId, { edit: docPageMode === "bearbeiten" }));
}

// --- Inhaltsverzeichnis und Verknüpfungen -----------------------------------------------------

function drawDocumentAside(doc) {
  const aside = document.getElementById("doc-aside");
  const toc = window.DokuMarkdown.headings(doc.body_md).filter((h) => h.level >= 1 && h.level <= 4);
  aside.innerHTML = `
    <section class="doc-toc">
      <p class="section-label">Inhalt</p>
      ${
        toc.length === 0
          ? `<p class="muted doc-side-empty">Keine Überschriften. Mit <code>## Abschnitt</code> entsteht hier ein Verzeichnis.</p>`
          : `<ul class="doc-toc-list">${toc
              .map((h) => `<li class="doc-toc-l${h.level}"><a href="#md-${escapeHtml(h.id)}" data-anchor="md-${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`)
              .join("")}</ul>`
      }
    </section>
    <section class="doc-links" id="doc-relations"></section>
    <section class="doc-links">
      <p class="section-label">Anhänge</p>
      <div id="doc-attachments"></div>
    </section>`;

  // Der Hash gehört dem Router — ein normaler Ankerlink würde die Seite neu routen. Deshalb
  // selbst scrollen.
  aside.querySelectorAll("[data-anchor]").forEach((a) => {
    a.addEventListener("click", (ev) => {
      ev.preventDefault();
      const target = document.getElementById(a.dataset.anchor);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
  // Verknüpfungen (seit 2026-09-21) über den gemeinsamen Baustein aus assets-ui.js: er zeigt die
  // bestehenden document_links UND die neuen, allgemeinen Kanten aus der relations-Tabelle in
  // einer Liste (GET /api/related). Die alten Zeilen bleiben, wo sie sind — kein Datenumzug, und
  // ihr „entfernen" geht weiterhin an /api/document-links/:id. Neu hinzugefügt wird als Kante,
  // dafür stehen jetzt auch Assets und Benutzer als Ziel zur Auswahl.
  mountRelations(document.getElementById("doc-relations"), {
    customerId: doc.customer_id,
    type: "document",
    id: doc.id,
    canEdit: meState.canWrite && !doc.deleted_at,
  });
  // Anhänge (Runde 3, Spec §4.2): Dateien, die zum Dokument gehören, aber nicht in seinen Text
  // passen — Vertrags-PDF, Screenshot, Ausdruck. Im Papierkorb liegende Dokumente zeigen die Liste,
  // lassen aber nichts hinzufügen oder löschen (gleiche Regel wie bei den Verknüpfungen darüber).
  mountAttachments(document.getElementById("doc-attachments"), {
    urlPrefix: "documents",
    id: doc.id,
    canWrite: meState.canWrite && !doc.deleted_at,
  });
}

function openDocumentMetaDialog(doc) {
  openDialog(`
    <h2>Ablage ändern</h2>
    <form id="doc-meta-form">
      <label for="doc-meta-title">Titel</label>
      <input id="doc-meta-title" type="text" required maxlength="200">
      <label for="doc-meta-folder">Ordner</label>
      <input id="doc-meta-folder" type="text" maxlength="120" placeholder="z.B. Betrieb oder Standorte/Ulm">
      <label for="doc-meta-tags">Schlagworte (mit Komma getrennt)</label>
      <input id="doc-meta-tags" type="text" maxlength="400" placeholder="z.B. Backup, SLA">
      <div class="field-error" id="doc-meta-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="doc-meta-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>`);
  document.getElementById("doc-meta-title").value = doc.title;
  document.getElementById("doc-meta-folder").value = doc.folder || "";
  document.getElementById("doc-meta-tags").value = (doc.tags_json || []).join(", ");
  document.getElementById("doc-meta-cancel").addEventListener("click", closeDialog);
  document.getElementById("doc-meta-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      await api(`/api/documents/${doc.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          title: document.getElementById("doc-meta-title").value,
          folder: document.getElementById("doc-meta-folder").value,
          tags: document.getElementById("doc-meta-tags").value.split(","),
        }),
      });
      closeDialog();
      reloadDocumentPage(doc.id, doc.customer_id);
    } catch (err) {
      document.getElementById("doc-meta-error").textContent = err.message;
    }
  });
}

// --- Lesen ------------------------------------------------------------------------------------

function drawDocumentBody(container, doc) {
  if (!doc.body_md.trim()) {
    container.innerHTML = `<div class="empty-state">
      <h2>Dieses Dokument ist noch leer</h2>
      <p>${meState.canWrite ? "Über „Bearbeiten“ oben rechts öffnet sich der Editor." : "Es wurde noch nichts hineingeschrieben."}</p>
    </div>`;
    return;
  }
  // Einzige Stelle, an der gerenderter Dokumenttext ins DOM geht. window.DokuMarkdown.render
  // erzeugt ausschließlich selbst geschriebenes Markup und escapet jeden Textknoten.
  container.innerHTML = `<article class="md-body">${window.DokuMarkdown.render(doc.body_md)}</article>`;
  wireDocumentTasks(container, doc);
}

// Aufgabenlisten (`- [ ]` / `- [x]`) im Lesemodus abhakbar machen. Der Renderer liefert die
// Kästchen absichtlich `disabled` — er wird auch für Vorschau, Druck und Versionsvergleich
// benutzt, wo ein Klick nichts speichern könnte. Erst hier, auf der echten Dokumentseite und nur
// mit Schreibrecht, werden sie freigeschaltet.
//
// Häkchen gelten für alle: ein Klick ändert `body_md` des Dokuments, zählt die Fassung hoch und
// steht im Verlauf — genau wie bei den früheren Notiz-Schritten. Der Hinweis unter der Liste sagt
// das, weil man es einem Kästchen sonst nicht ansieht.
function wireDocumentTasks(container, doc) {
  const boxes = [...container.querySelectorAll("li.task > input[type=checkbox][data-task-index]")];
  if (boxes.length === 0) return;
  const canToggle = meState.canWrite && !doc.deleted_at;
  // Ein Hinweis je Dokument, unter der letzten Aufgabenliste. Und zwar unter der ÄUSSERSTEN:
  // `closest("ul, ol")` der letzten Checkbox trifft bei verschachtelten Aufgaben die innere
  // Liste, der Hinweis stünde dann mitten in einem <li> zwischen zwei Aufgaben. Deshalb von der
  // Checkbox aus so weit nach oben, wie noch Listen im Markdown-Körper liegen.
  const body = container.querySelector(".md-body") || container;
  let list = boxes[boxes.length - 1].closest("ul, ol");
  for (let up = list?.parentElement?.closest("ul, ol"); up && body.contains(up); up = up.parentElement?.closest("ul, ol")) {
    list = up;
  }
  const hint = document.createElement("p");
  hint.className = "muted md-task-hint";
  hint.textContent = canToggle
    ? "Häkchen gelten für alle — jeder Klick wird als neue Fassung gespeichert."
    : "Häkchen gelten für alle. Zum Abhaken fehlt dir das Schreibrecht.";
  (list || body).insertAdjacentElement(list ? "afterend" : "beforeend", hint);
  if (!canToggle) return;

  let busy = false;
  for (const box of boxes) {
    box.disabled = false;
    box.setAttribute("aria-label", `Aufgabe: ${box.parentElement.textContent.trim()}`);
    box.addEventListener("change", async () => {
      // Ein Klick nach dem anderen: die Antwort trägt das ganze Dokument, zwei gleichzeitige
      // Änderungen würden sich gegenseitig überschreiben.
      if (busy) {
        box.checked = !box.checked;
        return;
      }
      busy = true;
      const index = Number(box.dataset.taskIndex);
      const checked = box.checked;
      try {
        const data = await api(`/api/documents/${doc.id}/task`, {
          method: "POST",
          body: JSON.stringify({ index, checked }),
        });
        // Aus der Antwort neu zeichnen, nicht aus dem eigenen Zustand: Fassung, „zuletzt geändert"
        // und die Anzahl der Versionen in der Kopfzeile stimmen sonst nicht mehr. Die Antwort ist
        // die reine documents-Zeile — der Kundenname steckt nur im GET, deshalb hier darübergelegt.
        docPageMode = "ansicht";
        drawDocumentPage({ customer_name: doc.customer_name, ...data.document }, data.versionCount);
      } catch (err) {
        // Der Haken ist schon gesetzt — ein gescheitertes Speichern muss ihn zurücknehmen, sonst
        // behauptet der Bildschirm etwas, das nirgends steht.
        box.checked = !checked;
        stackDialog.error(err.message);
      } finally {
        busy = false;
      }
    });
  }
}

// --- Editor -----------------------------------------------------------------------------------

const DOC_TOOLBAR = [
  { cmd: "bold", label: "Fett", key: "Strg+B", text: "<strong>F</strong>" },
  { cmd: "italic", label: "Kursiv", key: "Strg+I", text: "<em>K</em>" },
  { cmd: "heading", label: "Überschrift", key: "", text: "H2" },
  { cmd: "ul", label: "Aufzählung", key: "", text: "•—" },
  { cmd: "ol", label: "Nummerierung", key: "", text: "1." },
  { cmd: "link", label: "Link", key: "", text: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>' },
  { cmd: "code", label: "Codeblock", key: "", text: "&lt;/&gt;" },
];

function docDraftKey(documentId) {
  return `doku:doc-draft:${documentId}`;
}

function drawDocumentEditor(container, doc, links, versionCount) {
  container.innerHTML = `
    <div class="doc-editor" id="doc-editor-wrap">
      <div class="doc-editor-bar no-print">
        <div class="doc-md-tools" role="group" aria-label="Textauszeichnung">
          ${DOC_TOOLBAR.map(
            (t) =>
              `<button type="button" class="btn btn-ghost btn-sm doc-md-btn" data-cmd="${t.cmd}"
                 title="${escapeHtml(t.label)}${t.key ? ` (${t.key})` : ""}" aria-label="${escapeHtml(t.label)}">${t.text}</button>`
          ).join("")}
        </div>
        <div class="cluster">
          <button type="button" class="btn btn-ghost btn-sm" id="doc-preview-btn" aria-pressed="false">Vorschau</button>
          <span class="muted doc-save-state" id="doc-save-state" role="status"></span>
        </div>
      </div>
      <p class="hint doc-hint no-print">${escapeHtml(DOC_SECRET_HINT)} Formatierung: Markdown (<code>## Überschrift</code>, <code>- Liste</code>, <code>**fett**</code>).</p>
      <div class="doc-draft-bar hidden" id="doc-draft-bar" role="status"></div>
      <label class="sr-only" for="doc-editor">Text des Dokuments</label>
      <textarea id="doc-editor" class="doc-textarea mono" rows="26" spellcheck="true"></textarea>
      <article class="md-body doc-preview hidden" id="doc-preview" aria-live="polite"></article>
      <div class="doc-editor-foot no-print">
        <label class="sr-only" for="doc-summary">Was hat sich geändert?</label>
        <input id="doc-summary" type="text" maxlength="200" placeholder="Was hat sich geändert? (optional)">
        <div class="cluster">
          <button type="button" class="btn btn-ghost" id="doc-cancel-btn">Abbrechen</button>
          <button type="button" class="btn btn-primary" id="doc-save-btn">Speichern (Strg+S)</button>
        </div>
      </div>
      <div class="field-error" id="doc-editor-error"></div>
    </div>`;

  const textarea = document.getElementById("doc-editor");
  const preview = document.getElementById("doc-preview");
  const saveState = document.getElementById("doc-save-state");
  const errorEl = document.getElementById("doc-editor-error");
  textarea.value = doc.body_md;

  // Entwurf: NUR im sessionStorage, nie am Server. Er überlebt ein versehentliches Wegklicken
  // innerhalb derselben Sitzung und verschwindet mit dem Schließen des Tabs — ein Entwurf ist
  // kein Stand der Dokumentation, und zwei Leute mit verschiedenen "Entwürfen" desselben
  // Dokuments wären genau das Durcheinander, das eine Versionshistorie verhindern soll.
  const draftKey = docDraftKey(doc.id);
  let draft = null;
  try {
    draft = sessionStorage.getItem(draftKey);
  } catch {
    draft = null; // privater Modus o.ä. — der Editor funktioniert ohne Entwurf genauso
  }
  if (draft !== null && draft !== doc.body_md) {
    const bar = document.getElementById("doc-draft-bar");
    bar.classList.remove("hidden");
    bar.innerHTML = `<span>Ein nicht gespeicherter Entwurf aus dieser Sitzung liegt vor.</span>
      <button type="button" class="btn btn-ghost btn-sm" id="doc-draft-use">Entwurf übernehmen</button>
      <button type="button" class="btn btn-ghost btn-sm" id="doc-draft-drop">Verwerfen</button>`;
    document.getElementById("doc-draft-use").addEventListener("click", () => {
      textarea.value = draft;
      bar.classList.add("hidden");
      updatePreview();
    });
    document.getElementById("doc-draft-drop").addEventListener("click", () => {
      try { sessionStorage.removeItem(draftKey); } catch { /* egal */ }
      bar.classList.add("hidden");
    });
  }

  let draftTimer = null;
  textarea.addEventListener("input", () => {
    clearTimeout(draftTimer);
    saveState.textContent = "nicht gespeichert";
    draftTimer = setTimeout(() => {
      try {
        sessionStorage.setItem(draftKey, textarea.value);
        saveState.textContent = "Entwurf gesichert";
      } catch {
        saveState.textContent = "nicht gespeichert";
      }
    }, 800);
    if (!preview.classList.contains("hidden")) updatePreview();
  });

  function updatePreview() {
    preview.innerHTML = window.DokuMarkdown.render(textarea.value);
  }

  document.getElementById("doc-preview-btn").addEventListener("click", (ev) => {
    const btn = ev.currentTarget;
    // classList.toggle gibt zurück, ob die Klasse JETZT gesetzt ist — true heißt also: Vorschau
    // wieder zu. Textfeld und Vorschau tauschen die Plätze, nebeneinander wäre auf einem
    // 13-Zoll-Bildschirm beides zu schmal.
    const previewHidden = preview.classList.toggle("hidden");
    textarea.classList.toggle("hidden", !previewHidden);
    btn.setAttribute("aria-pressed", String(!previewHidden));
    btn.textContent = previewHidden ? "Vorschau" : "Text bearbeiten";
    if (!previewHidden) updatePreview();
  });

  container.querySelectorAll(".doc-md-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyMarkdownCommand(textarea, btn.dataset.cmd);
      textarea.dispatchEvent(new Event("input"));
    });
  });

  async function save() {
    errorEl.textContent = "";
    saveState.textContent = "Speichert...";
    try {
      await api(`/api/documents/${doc.id}`, {
        method: "PATCH",
        body: JSON.stringify({ body_md: textarea.value, summary: document.getElementById("doc-summary").value }),
      });
      try { sessionStorage.removeItem(draftKey); } catch { /* egal */ }
      docPageMode = "ansicht";
      reloadDocumentPage(doc.id, doc.customer_id);
    } catch (err) {
      saveState.textContent = "";
      errorEl.textContent = err.message;
    }
  }

  document.getElementById("doc-save-btn").addEventListener("click", save);
  document.getElementById("doc-cancel-btn").addEventListener("click", async () => {
    if (textarea.value !== doc.body_md && !await stackDialog.confirm("Änderungen verwerfen? Der Entwurf bleibt in dieser Sitzung erhalten.")) return;
    docPageMode = "ansicht";
    reloadDocumentPage(doc.id, doc.customer_id);
  });

  textarea.addEventListener("keydown", (ev) => {
    if (!(ev.ctrlKey || ev.metaKey)) return;
    const key = ev.key.toLowerCase();
    if (key === "s") {
      ev.preventDefault();
      save();
    } else if (key === "b") {
      ev.preventDefault();
      applyMarkdownCommand(textarea, "bold");
      textarea.dispatchEvent(new Event("input"));
    } else if (key === "i") {
      ev.preventDefault();
      applyMarkdownCommand(textarea, "italic");
      textarea.dispatchEvent(new Event("input"));
    }
  });

  textarea.focus();
}

// Setzt die Auszeichnung um die Auswahl herum — und wieder ab, wenn sie schon dasteht (ein
// zweiter Klick auf "Fett" soll entfetten, nicht **\*\*doppelt\*\***).
function applyMarkdownCommand(textarea, cmd) {
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const value = textarea.value;
  const selected = value.slice(start, end);

  function wrap(marker, placeholder) {
    const already =
      selected.startsWith(marker) && selected.endsWith(marker) && selected.length >= marker.length * 2;
    const inner = already ? selected.slice(marker.length, -marker.length) : selected || placeholder;
    const next = already ? inner : `${marker}${inner}${marker}`;
    textarea.value = value.slice(0, start) + next + value.slice(end);
    const offset = already ? 0 : marker.length;
    textarea.setSelectionRange(start + offset, start + offset + inner.length);
  }

  function prefixLines(makePrefix) {
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = end === start ? (value.indexOf("\n", end) === -1 ? value.length : value.indexOf("\n", end)) : end;
    const block = value.slice(lineStart, lineEnd);
    const next = block
      .split("\n")
      .map((line, i) => {
        const bare = line.replace(/^(\s*)([-*+]\s+|\d{1,9}[.)]\s+|#{1,6}\s+)/, "$1");
        return makePrefix(bare, i);
      })
      .join("\n");
    textarea.value = value.slice(0, lineStart) + next + value.slice(lineEnd);
    textarea.setSelectionRange(lineStart, lineStart + next.length);
  }

  switch (cmd) {
    case "bold":
      wrap("**", "fett");
      break;
    case "italic":
      wrap("*", "kursiv");
      break;
    case "heading":
      prefixLines((line) => `## ${line}`);
      break;
    case "ul":
      prefixLines((line) => `- ${line}`);
      break;
    case "ol":
      prefixLines((line, i) => `${i + 1}. ${line}`);
      break;
    case "link": {
      const label = selected || "Beschriftung";
      const inserted = `[${label}](https://)`;
      textarea.value = value.slice(0, start) + inserted + value.slice(end);
      // Auswahl auf das "https://", damit direkt die Adresse getippt werden kann.
      textarea.setSelectionRange(start + label.length + 3, start + inserted.length - 1);
      break;
    }
    case "code": {
      const inner = selected || "Befehl";
      const inserted = `\n\`\`\`\n${inner}\n\`\`\`\n`;
      textarea.value = value.slice(0, start) + inserted + value.slice(end);
      textarea.setSelectionRange(start + 5, start + 5 + inner.length);
      break;
    }
    default:
      break;
  }
  textarea.focus();
}

// --- Versionshistorie mit Vergleich ------------------------------------------------------------

async function drawDocumentHistory(container, doc) {
  container.innerHTML = loadingTextHtml("Lädt Versionen...");
  const { items, current } = await api(`/api/documents/${doc.id}/versions`);
  if (items.length === 0) {
    container.innerHTML = `<div class="empty-state"><h2>Keine Fassungen</h2><p>Sobald das Dokument gespeichert wird, entsteht hier die Historie.</p></div>`;
    return;
  }
  const options = items.map((v) => `<option value="${v.version}">Fassung ${v.version} · ${docDateTime(v.saved_at)}</option>`).join("");
  const vorige = items.length > 1 ? items[1].version : items[0].version;
  container.innerHTML = `
    <div class="doc-history">
      <div class="toolbar doc-history-bar no-print">
        <span class="cluster">
          <label for="doc-diff-a">Von</label>
          <select id="doc-diff-a">${options}</select>
          <label for="doc-diff-b">Bis</label>
          <select id="doc-diff-b">${options}</select>
        </span>
        <span class="muted" id="doc-diff-stats"></span>
      </div>
      <div id="doc-diff-out"></div>
      <h2 class="doc-history-head">Alle Fassungen</h2>
      <div class="list doc-version-list">
        ${items
          .map(
            (v) => `
          <div class="list-row doc-version-row">
            <div>
              <strong>Fassung ${v.version}</strong>${v.version === current ? ` <span class="badge badge-ok">aktuell</span>` : ""}
              <p class="mt-1 mb-0 mx-0 muted">
                ${docDateTime(v.saved_at)}${v.saved_by ? ` · ${escapeHtml(v.saved_by)}` : ""}${v.summary ? ` · ${escapeHtml(v.summary)}` : ""}
              </p>
            </div>
            ${
              meState.canWrite && v.version !== current && !doc.deleted_at
                ? `<button type="button" class="btn btn-ghost btn-sm doc-version-restore" data-version="${v.version}">Wiederherstellen</button>`
                : ""
            }
          </div>`
          )
          .join("")}
      </div>
    </div>`;

  const selA = document.getElementById("doc-diff-a");
  const selB = document.getElementById("doc-diff-b");
  selA.value = String(vorige);
  selB.value = String(current);

  const bodyCache = new Map();
  async function bodyOf(version) {
    if (bodyCache.has(version)) return bodyCache.get(version);
    const row = items.find((v) => String(v.version) === String(version));
    const { version: full } = await api(`/api/document-versions/${row.id}`);
    bodyCache.set(version, full.body_md);
    return full.body_md;
  }

  async function renderDiff() {
    const out = document.getElementById("doc-diff-out");
    out.innerHTML = loadingTextHtml("Vergleicht...");
    const [a, b] = await Promise.all([bodyOf(selA.value), bodyOf(selB.value)]);
    const result = window.DokuDiff.diffLines(a, b);
    const stats = document.getElementById("doc-diff-stats");
    if (result.tooLarge) {
      stats.textContent = "";
      out.innerHTML = `<p class="muted">Dieses Dokument ist für einen zeilenweisen Vergleich zu groß.</p>`;
      return;
    }
    stats.textContent = window.DokuDiff.summarize(result.stats);
    const rows = window.DokuDiff.collapse(result.rows, 2);
    out.innerHTML = `<div class="doc-diff" role="table" aria-label="Unterschiede zwischen zwei Fassungen">
      ${rows.map(docDiffRowHtml).join("")}
    </div>`;
  }
  selA.addEventListener("change", renderDiff);
  selB.addEventListener("change", renderDiff);
  await renderDiff();

  container.querySelectorAll(".doc-version-restore").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`Fassung ${btn.dataset.version} wiederherstellen? Sie wird als neue Fassung obenauf gesetzt, nichts geht verloren.`)) return;
      await api(`/api/documents/${doc.id}/restore-version`, { method: "POST", body: JSON.stringify({ version: Number(btn.dataset.version) }) });
      docPageMode = "verlauf";
      reloadDocumentPage(doc.id, doc.customer_id);
    });
  });
}

// Zustand nie nur über Farbe: jede Zeile trägt zusätzlich ein Zeichen (+ − ·) und ein
// vorgelesenes Wort.
function docDiffRowHtml(row) {
  if (row.type === "luecke") {
    return `<div class="doc-diff-row is-gap"><span class="doc-diff-mark" aria-hidden="true">⋯</span>
      <span class="doc-diff-text muted">${row.count} unveränderte ${row.count === 1 ? "Zeile" : "Zeilen"}</span></div>`;
  }
  const mark = row.type === "neu" ? "+" : row.type === "weg" ? "−" : "·";
  const word = row.type === "neu" ? "neu" : row.type === "weg" ? "entfernt" : "unverändert";
  return `<div class="doc-diff-row is-${row.type}">
    <span class="doc-diff-line muted" aria-hidden="true">${row.newLine || row.oldLine || ""}</span>
    <span class="doc-diff-mark" aria-hidden="true">${mark}</span>
    <span class="sr-only">${word}:</span>
    <span class="doc-diff-text">${escapeHtml(row.text) || "&nbsp;"}</span>
  </div>`;
}

// ============================================================================
// Verknüpfte Dokumente in der Geräte-Detailansicht
// ============================================================================
// Wird aus deviceUeberblickHtml in app.js aufgerufen; die Daten kommen bereits mit
// /api/general-devices/:id/detail mit (siehe server.js).
function deviceDocumentsHtml(documents, customerId) {
  if (!Array.isArray(documents) || documents.length === 0) return "";
  // Als Unterabschnitt der vorhandenen Karte, nicht als eigene Karte: eine Karte in einer Karte
  // liest sich auf dieser Seite wie ein Fehler im Layout.
  return `<div class="dash-subsection">
    <h3>Dokumente</h3>
    <ul class="doc-link-list">
      ${documents
        .map(
          (d) => `<li class="doc-link-row">
            <a href="#/kunden/${customerId}/dokumente/${d.id}">${escapeHtml(d.title)}</a>
            ${d.folder ? `<span class="badge">${escapeHtml(d.folder)}</span>` : ""}
          </li>`
        )
        .join("")}
    </ul>
  </div>`;
}
