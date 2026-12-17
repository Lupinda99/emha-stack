// Flexible Assets, Verknüpfungen und Ablauf-Dashboard — Oberfläche.
//
// Eigene Datei statt weiterer tausend Zeilen in app.js, geladen NACH app.js und documents-ui.js.
// Alle drei sind klassische Skripte ohne Modulgrenze; die Funktionen hier stehen deshalb im selben
// globalen Namensraum und benutzen die vorhandenen Bausteine (escapeHtml, api, openDialog,
// meState, loadingHtml, toolsMenuHtml, …) direkt. Aufgerufen wird beim Laden nichts, sondern erst
// aus route().
//
// Durchgängig escapt: kein Feldwert, kein Feldname und kein Typname landet unescapt in innerHTML,
// und Werte von Eingabefeldern werden über .value gesetzt statt ins Markup interpoliert — ein
// Asset-Wert ist freier Text und enthält regelmäßig Anführungszeichen.
"use strict";

// In einem Asset steht kein Passwort — dieselbe Produktentscheidung wie bei den Dokumenten
// (Migration 015), und sie muss dort stehen, wo jemand gerade tippt.
const ASSET_SECRET_HINT = "Keine Passwörter in Assets — dafür Zugangsdaten verwenden.";

// Zwölf Symbole, derselbe Strichstil wie die übrigen Icons dieser App. Keine Emojis (Hausregel),
// kein fremder Host. Die Namen müssen zu ASSET_ICONS in assets.js passen.
const ASSET_ICON_PATHS = {
  box: '<path d="M21 8v8a2 2 0 0 1-1 1.73l-7 4a2 2 0 0 1-2 0l-7-4A2 2 0 0 1 3 16V8a2 2 0 0 1 1-1.73l7-4a2 2 0 0 1 2 0l7 4A2 2 0 0 1 21 8z"></path><polyline points="3.3 7 12 12 20.7 7"></polyline><line x1="12" y1="22" x2="12" y2="12"></line>',
  printer: '<polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>',
  cloud: '<path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"></path>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"></ellipse><path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5"></path><path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3"></path>',
  globe: '<circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path>',
  "file-text": '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="8" y1="13" x2="16" y2="13"></line><line x1="8" y1="17" x2="13" y2="17"></line>',
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.1 9.9a16 16 0 0 0 6 6l1.26-1.26a2 2 0 0 1 2.11-.45c.9.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"></path>',
  server: '<rect x="2" y="3" width="20" height="7" rx="1"></rect><rect x="2" y="14" width="20" height="7" rx="1"></rect><line x1="6" y1="6.5" x2="6.01" y2="6.5"></line><line x1="6" y1="17.5" x2="6.01" y2="17.5"></line>',
  wifi: '<path d="M5 12.55a11 11 0 0 1 14 0"></path><path d="M1.42 9a16 16 0 0 1 21.16 0"></path><path d="M8.53 16.11a6 6 0 0 1 6.95 0"></path><line x1="12" y1="20" x2="12.01" y2="20"></line>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line>',
};

function assetIconHtml(name, size) {
  const paths = ASSET_ICON_PATHS[name] || ASSET_ICON_PATHS.box;
  const s = size || 16;
  return stackIcon.svg(paths, s, { cls: "asset-icon" });
}

const ASSET_FIELD_TYPE_LABELS = {
  text: "Text", textarea: "Mehrzeiliger Text", number: "Zahl", date: "Datum", checkbox: "Ja/Nein",
  select: "Auswahl", url: "Adresse (URL)", email: "E-Mail", device_ref: "Verweis auf ein Gerät",
  document_ref: "Verweis auf ein Dokument",
};

// Die Auswahllisten je Verknüpfungsart kommen aus den jeweils vorhandenen Endpunkten — kein neuer
// serverseitiger Sammelpunkt nur für einen Dialog (dieselbe Entscheidung wie DOC_LINK_SOURCES).
const RELATION_SOURCES = {
  general_device: { label: "Gerät", path: (c) => `/api/customers/${c}/general-devices-list`, name: (r) => r.name },
  device: { label: "Rack-Gerät", path: (c) => `/api/customers/${c}/rack-devices`, name: (r) => `${r.rack_name} · ${r.name}` },
  asset: { label: "Asset", path: (c) => `/api/customers/${c}/assets`, name: (r) => `${r.name} (${r.type_name})` },
  credential: { label: "Zugangsdaten", path: (c) => `/api/customers/${c}/access-credentials`, name: (r) => r.anwendung || r.portal || `#${r.id}` },
  license: { label: "Lizenz", path: (c) => `/api/customers/${c}/licenses`, name: (r) => r.produkt || `#${r.id}` },
  document: { label: "Dokument", path: (c) => `/api/customers/${c}/documents`, name: (r) => r.title },
  location: { label: "Standort", path: (c) => `/api/customers/${c}/locations`, name: (r) => r.name },
  it_user: { label: "Benutzer", path: (c) => `/api/customers/${c}/users`, name: (r) => r.benutzer || r.email || `#${r.id}` },
};

// Zustand der Asset-Liste. Bewusst außerhalb der Render-Funktion: wer aus einem Asset zurückkommt,
// soll seinen Typ und seine Suche wiederfinden.
const assetListState = { customerId: null, typeId: "", tag: "", q: "", showDeleted: false, sort: "", sortDir: "asc" };

function assetListStateFor(customerId) {
  if (String(assetListState.customerId) !== String(customerId)) {
    assetListState.customerId = String(customerId);
    assetListState.typeId = "";
    assetListState.tag = "";
    assetListState.q = "";
    assetListState.showDeleted = false;
    assetListState.sort = "";
    assetListState.sortDir = "asc";
  }
  return assetListState;
}

// Name, Art, Ablauf (Spec §4.2). Gleiche Bedienung wie bei den Dokumenten — die Bausteine dafür
// stehen in documents-ui.js, das vor dieser Datei geladen wird.
const ASSET_SORT_OPTIONS = [
  { key: "name", label: "Name" },
  { key: "type_name", label: "Art" },
  { key: "expiry", label: "Ablauf" },
];
function assetSortValue(a, key) {
  // Sortiert nach dem nächsten Ablaufdatum eines Assets — das ist die Frist, die zuerst kommt,
  // und genau die zeigt die Spalte auch an erster Stelle.
  // `expiries` kommt vom Server bereits nach Datum sortiert (assets.js expiryEntries).
  if (key === "expiry") return (a.expiries || [])[0]?.date || "";
  return String(a[key] || "").trim();
}

function assetQuery(state) {
  const p = new URLSearchParams();
  if (state.typeId) p.set("type", state.typeId);
  if (state.tag) p.set("tag", state.tag);
  if (state.q.length >= 2) p.set("q", state.q);
  if (state.showDeleted) p.set("deleted", "1");
  const s = p.toString();
  return s ? `?${s}` : "";
}

function assetDateTime(value) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? "—"
    : `${d.toLocaleDateString("de-DE")} ${d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`;
}

// Zustand immer als WORT, die Farbe kommt nur dazu (Barrierefreiheits-Regel: nie nur Farbe).
function expiryLevelClass(level) {
  if (level === "abgelaufen" || level === "kritisch") return "st-text st-crit";
  if (level === "bald") return "st-text st-warn";
  return "muted";
}

function expiryBadgeHtml(entry) {
  if (!entry) return "";
  return `<span class="asset-expiry ${expiryLevelClass(entry.level)}">${escapeHtml(entry.word)}</span>`;
}

// ============================================================================
// Asset-Liste (Reiter „Assets" der IT-Dokumentation)
// ============================================================================

async function renderAssetsSection(container, customerId) {
  const state = assetListStateFor(customerId);
  // Auf der Kundenseite (Reiter „Lizenzen & Verträge") stehen Anlegen, CSV und Asset-Typen im
  // Mehr-Menü des Seitenkopfs (Gruppe „Verträge & Dienste") — ein Menümuster für ganz doku.
  const itDokuHost = !!container.closest("#itdoku-content") && typeof setItDokuTabActions === "function";
  container.innerHTML = loadingTextHtml("Lädt Assets...");
  const tabToken = itDokuHost && typeof itDokuTabToken === "function" ? itDokuTabToken() : null;
  const data = await api(`/api/customers/${customerId}/assets${assetQuery(state)}`);
  // Auf der Kundenseite: kam die Antwort erst nach einem Reiterwechsel, gehört sie nicht mehr
  // hierher — weder ihr Inhalt noch ihre Menüeinträge (Review P3, siehe setItDokuTabActions).
  if (tabToken !== null && tabToken !== itDokuTabToken()) return;

  // Ein Typ ist gewählt, wenn genau einer gefiltert ist — nur dann kann die Tabelle seine Spalten
  // zeigen und nur dann ergibt "neues Asset" ohne Rückfrage Sinn.
  const activeType = state.typeId ? data.types.find((t) => String(t.id) === String(state.typeId)) : null;

  container.innerHTML = `
    <div class="doc-layout">
      <aside class="doc-side" aria-label="Asset-Typen und Schlagworte">
        <label class="sr-only" for="asset-search">Assets durchsuchen</label>
        <input id="asset-search" class="page-search-input" type="search" placeholder="Assets durchsuchen..."
               autocomplete="off" value="${escapeHtml(state.q)}">
        ${assetTypeNavHtml(data.types, state)}
        ${assetTagsHtml(data.tags, state)}
        ${
          data.deletedCount > 0 || state.showDeleted
            ? `<button type="button" class="btn btn-ghost btn-sm doc-trash-btn" id="asset-trash-btn" aria-pressed="${state.showDeleted}">
                 ${state.showDeleted ? "← Zurück zu den Assets" : `Papierkorb (${data.deletedCount})`}
               </button>`
            : ""
        }
        ${meState.isAdmin && !itDokuHost ? `<a class="btn btn-ghost btn-sm" href="#/einstellungen/asset-typen">Asset-Typen verwalten</a>` : ""}
      </aside>
      <div class="doc-main">
        <div class="toolbar doc-toolbar">
          <span class="muted">${assetCountLabel(data, state)}</span>
          <span class="cluster"${itDokuHost ? ' style="display:none"' : ""}>
            ${
              activeType && !state.showDeleted && can("doku.export")
                ? `<a class="btn btn-ghost btn-sm" href="/api/customers/${customerId}/assets/export.csv?type=${activeType.id}" download>CSV</a>`
                : ""
            }
            ${meState.canWrite && !state.showDeleted ? `<button type="button" class="btn btn-primary btn-sm" id="asset-new-btn">+ Neues Asset</button>` : ""}
          </span>
        </div>
        ${listSortControlVisible(data.items, state) ? listSortControlHtml(ASSET_SORT_OPTIONS, state) : ""}
        <p class="hint doc-hint">${escapeHtml(ASSET_SECRET_HINT)}</p>
        ${assetListHtml({ ...data, items: sortListItems(data.items, state, assetSortValue) }, customerId, state, activeType)}
      </div>
    </div>`;

  const reload = () => renderAssetsSection(container, customerId);
  wireListSortControl(container, state, reload);

  const search = container.querySelector("#asset-search");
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

  container.querySelectorAll(".asset-type-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.typeId = btn.dataset.type === state.typeId ? "" : btn.dataset.type;
      reload();
    });
  });
  container.querySelectorAll(".asset-tag-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tag = btn.dataset.tag === state.tag ? "" : btn.dataset.tag;
      reload();
    });
  });
  container.querySelector("#asset-trash-btn")?.addEventListener("click", () => {
    state.showDeleted = !state.showDeleted;
    reload();
  });
  container.querySelector("#asset-new-btn")?.addEventListener("click", () =>
    openAssetDialog(customerId, data.types.filter((t) => !t.archived), activeType, null, reload)
  );
  container.querySelector("#asset-new-empty")?.addEventListener("click", () =>
    openAssetDialog(customerId, data.types.filter((t) => !t.archived), activeType, null, reload)
  );
  container.querySelector("#asset-filter-reset")?.addEventListener("click", () => {
    state.q = "";
    state.typeId = "";
    state.tag = "";
    reload();
  });
  if (itDokuHost) {
    const writable = meState.canWrite && !state.showDeleted;
    setItDokuTabActions({
      token: tabToken ?? undefined,
      key: "assets",
      groupLabel: "Verträge & Dienste",
      items: [
        writable && { label: "Asset anlegen", run: () => openAssetDialog(customerId, data.types.filter((t) => !t.archived), activeType, null, reload) },
        activeType && !state.showDeleted && can("doku.export") && { label: `${activeType.name} als CSV`, href: `/api/customers/${customerId}/assets/export.csv?type=${activeType.id}`, download: true },
        meState.isAdmin && { label: "Asset-Typen verwalten", href: "#/einstellungen/asset-typen" },
      ],
    });
  }
  container.querySelectorAll(".asset-restore-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await api(`/api/assets/${btn.dataset.id}/restore`, { method: "POST" });
      reload();
    });
  });
}

function assetCountLabel(data, state) {
  if (state.showDeleted) return `${data.items.length} im Papierkorb`;
  const n = data.items.length;
  const filtered = state.typeId || state.tag || state.q.length >= 2;
  return `${n} ${n === 1 ? "Asset" : "Assets"}${filtered ? " (gefiltert)" : ""}`;
}

function assetTypeNavHtml(types, state) {
  const rows = types
    .map(
      (t) => `
      <button type="button" class="doc-folder-btn asset-type-btn${String(t.id) === state.typeId ? " is-active" : ""}"
              data-type="${t.id}" aria-pressed="${String(t.id) === state.typeId}">
        ${assetIconHtml(t.icon, 14)}<span class="doc-folder-name">${escapeHtml(t.name)}${t.archived ? " (archiviert)" : ""}</span>
        <span class="doc-folder-count">${t.count}</span>
      </button>`
    )
    .join("");
  return `
    <nav class="doc-folders">
      <button type="button" class="doc-folder-btn asset-type-btn${state.typeId ? "" : " is-active"}" data-type="" aria-pressed="${!state.typeId}">
        <span class="doc-folder-name">Alle Arten</span>
      </button>
      ${rows || `<p class="muted doc-side-empty">Noch keine Asset-Typen.</p>`}
    </nav>`;
}

function assetTagsHtml(tags, state) {
  if (tags.length === 0) return "";
  return `
    <div class="doc-tags">
      <p class="section-label">Schlagworte</p>
      <div class="chips">
        ${tags
          .map(
            (t) => `<button type="button" class="chip asset-tag-btn${t.name === state.tag ? " is-active" : ""}"
                      data-tag="${escapeHtml(t.name)}" aria-pressed="${t.name === state.tag}">
                      ${escapeHtml(t.name)} <span class="chip-count">${t.count}</span></button>`
          )
          .join("")}
      </div>
    </div>`;
}

// Mit gewähltem Typ: eine echte Tabelle aus dessen show_in_list-Feldern. Ohne: eine gemischte
// Liste, in der eine feste Spaltenmenge nichts bedeuten würde.
function assetListHtml(data, customerId, state, activeType) {
  const items = data.items;
  if (items.length === 0) {
    if (state.showDeleted) {
      return `<div class="empty-state"><h2>Der Papierkorb ist leer</h2><p>Gelöschte Assets erscheinen hier und lassen sich wiederherstellen.</p></div>`;
    }
    if (state.q.length >= 2 || state.typeId || state.tag) {
      return `<div class="empty-state"><h2>Keine Treffer</h2><p>Kein Asset passt zu diesem Filter. Suchbegriff oder Art ändern.</p><button type="button" class="btn btn-ghost" id="asset-filter-reset">Filter zurücksetzen</button></div>`;
    }
    return `<div class="empty-state">
        <h2>Noch keine Assets</h2>
        <p>Assets sind die Dinge, die keine eigene Tabelle haben: Drucker, Firewalls, Microsoft-365-Tenants,
           Backup-Jobs, Domänen, Zertifikate, Wartungsverträge, Telefonanlagen. Acht Arten sind mitgeliefert.</p>
        ${meState.canWrite ? `<button type="button" class="btn btn-primary" id="asset-new-empty">Asset anlegen</button>` : ""}
      </div>`;
  }

  if (activeType) {
    const cols = activeType.listFields || [];
    return `<div class="table-wrap"><table class="data-table">
      <thead><tr>
        <th>Name</th>
        ${cols.map((f) => `<th>${escapeHtml(f.label)}</th>`).join("")}
        <th>Ablauf</th>
        ${state.showDeleted ? "<th>Papierkorb</th>" : ""}
      </tr></thead>
      <tbody>
        ${items
          .map(
            (a) => `<tr>
          <td>${assetNameCellHtml(a, customerId, state)}</td>
          ${cols.map((f) => `<td>${assetCellHtml(f, (a.values_json || {})[f.key], a.refs)}</td>`).join("")}
          <td>${a.expiries.map((e) => `${escapeHtml(e.label)}: ${expiryBadgeHtml(e)}`).join("<br>") || "<span class=\"muted\">—</span>"}</td>
          ${
            state.showDeleted
              ? `<td>${escapeHtml(assetDateTime(a.deleted_at))}${
                  meState.canWrite ? ` <button type="button" class="btn btn-ghost btn-sm asset-restore-btn" data-id="${a.id}">Wiederherstellen</button>` : ""
                }</td>`
              : ""
          }
        </tr>`
          )
          .join("")}
      </tbody>
    </table></div>`;
  }

  return `<div class="list doc-items">
    ${items
      .map(
        (a) => `
      <div class="list-row doc-item">
        <div class="doc-item-main">
          ${assetNameCellHtml(a, customerId, state)}
          <span class="badge">${assetIconHtml(a.icon, 13)} ${escapeHtml(a.type_name)}</span>
          ${(a.tags_json || []).length ? `<span class="tags">${a.tags_json.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}</span>` : ""}
          ${a.expiries.map((e) => expiryBadgeHtml(e)).join(" ")}
        </div>
        <p class="doc-item-meta muted">
          zuletzt geändert ${escapeHtml(assetDateTime(a.updated_at))}${a.updated_by ? ` von ${escapeHtml(a.updated_by)}` : ""}
          ${state.showDeleted ? ` · gelöscht ${escapeHtml(assetDateTime(a.deleted_at))}${a.deleted_by ? ` von ${escapeHtml(a.deleted_by)}` : ""}` : ""}
        </p>
        ${
          state.showDeleted && meState.canWrite
            ? `<div class="doc-item-actions"><button type="button" class="btn btn-ghost btn-sm asset-restore-btn" data-id="${a.id}">Wiederherstellen</button></div>`
            : ""
        }
      </div>`
      )
      .join("")}
  </div>`;
}

function assetNameCellHtml(asset, customerId, state) {
  const name = escapeHtml(asset.name || "(ohne Namen)");
  return state.showDeleted
    ? `<span class="doc-item-title">${name}</span>`
    : `<a class="doc-item-title" href="#/kunden/${customerId}/assets/${asset.id}">${name}</a>`;
}

// Ein einzelner Wert in der Tabelle bzw. auf der Asset-Seite. `refs` sind die serverseitig
// aufgelösten Verweise (Name plus Sprungziel); fehlen sie, steht dort die rohe Kennung — besser als
// gar nichts, aber vorkommen sollte es nicht.
function assetCellHtml(field, value, refs) {
  if (value === undefined || value === null || value === "") return `<span class="muted">—</span>`;
  switch (field.type) {
    case "checkbox":
      return value ? "ja" : "nein";
    case "date":
      // Dieselbe Umrechnung wie überall sonst in dieser App (app.js, formatDateDe).
      return escapeHtml(formatDateDe(value) || String(value));
    case "url":
      // rel="noopener" und target="_blank": die Adresse zeigt nach außen, und ohne noopener könnte
      // die Zielseite auf window.opener zugreifen.
      return `<a href="${escapeHtml(String(value))}" target="_blank" rel="noopener noreferrer">${escapeHtml(String(value))}</a>`;
    case "email":
      return `<a href="mailto:${escapeHtml(String(value))}">${escapeHtml(String(value))}</a>`;
    case "textarea":
      return `<span class="asset-multiline">${escapeHtml(String(value))}</span>`;
    case "device_ref":
    case "document_ref": {
      const ref = refs && refs[field.key];
      if (!ref) return `<span class="muted">${escapeHtml(String(value))}</span>`;
      if (!ref.name) return `<span class="muted">(entfernt)</span>`;
      return ref.href
        ? `<a href="${escapeHtml(ref.href)}">${escapeHtml(ref.name)}</a>`
        : escapeHtml(ref.name);
    }
    default:
      return escapeHtml(String(value));
  }
}

// ============================================================================
// Asset-Seite
// ============================================================================

async function renderAssetPage(customerId, assetId) {
  view.innerHTML = loadingHtml("Lädt Asset...");
  const data = await api(`/api/assets/${assetId}`);
  const asset = data.asset;
  if (String(asset.customer_id) !== String(customerId)) {
    // Ein Link mit der falschen Kundennummer (umgezogenes Lesezeichen) landet trotzdem richtig.
    window.location.hash = `/kunden/${asset.customer_id}/assets/${asset.id}`;
    return;
  }
  setHeaderPath(
    [asset.customer_name, `#/kunden/${asset.customer_id}`],
    ["Assets", `#/kunden/${asset.customer_id}/it-doku?tab=assets`],
    asset.name
  );
  drawAssetPage(data);
}

function drawAssetPage(data) {
  const asset = data.asset;
  const type = data.type;
  const canEdit = meState.canWrite && !asset.deleted_at;
  const backHref = `#/kunden/${asset.customer_id}/it-doku?tab=assets`;

  view.innerHTML = `
    <div class="view-header">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${asset.customer_id}">${escapeHtml(asset.customer_name)}</a> / <a href="${backHref}">Assets</a></div>
        <h1>${assetIconHtml(type.icon, 20)} ${escapeHtml(asset.name || "(ohne Namen)")}</h1>
        <p class="mt-1 mb-0 mx-0 muted">
          ${escapeHtml(type.name)} · zuletzt geändert ${escapeHtml(assetDateTime(asset.updated_at))}${asset.updated_by ? ` von ${escapeHtml(asset.updated_by)}` : ""}
        </p>
      </div>
      <div class="cluster" id="asset-page-actions"></div>
    </div>
    ${
      asset.deleted_at
        ? `<div class="callout callout-warn" role="status"><strong>Gelöscht</strong> — dieses Asset liegt im Papierkorb (seit ${escapeHtml(assetDateTime(asset.deleted_at))}).</div>`
        : ""
    }
    ${
      data.expiries.length > 0
        ? `<div class="callout ${data.expiries.some((e) => e.level === "abgelaufen" || e.level === "kritisch") ? "callout-warn" : ""}" role="status">
             ${data.expiries.map((e) => `<div><strong>${escapeHtml(e.label)}</strong>: ${escapeHtml(formatDateDe(e.date))} — ${expiryBadgeHtml(e)}</div>`).join("")}
           </div>`
        : ""
    }
    <div class="doc-page">
      <aside class="doc-aside">
        <section class="doc-links">
          <p class="section-label">Schlagworte</p>
          ${
            (asset.tags_json || []).length === 0
              ? `<p class="muted doc-side-empty">Keine.</p>`
              : `<div class="tags">${asset.tags_json.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}</div>`
          }
        </section>
        <section class="doc-links" id="asset-relations"></section>
        <section class="doc-links">
          <p class="section-label">Anhänge</p>
          <div id="asset-attachments"></div>
        </section>
      </aside>
      <div class="doc-content">
        <section class="dash-card">
          <header class="dash-card-head"><h2>Angaben</h2></header>
          ${
            type.fields.length === 0
              ? `<p class="muted">Dieser Typ hat noch keine Felder.</p>`
              : `<dl class="facts asset-facts">${type.fields
                  .map(
                    (f) => `<div class="fact">
                      <dt>${escapeHtml(f.label)}</dt>
                      <dd>${assetCellHtml(f, (asset.values_json || {})[f.key], data.refs)}</dd>
                    </div>`
                  )
                  .join("")}</dl>`
          }
        </section>
        ${
          asset.notes
            ? `<section class="mt-4 dash-card">
                 <header class="dash-card-head"><h2>Bemerkung</h2></header>
                 <p class="asset-multiline">${escapeHtml(asset.notes)}</p>
               </section>`
            : ""
        }
      </div>
    </div>`;

  const actions = document.getElementById("asset-page-actions");
  actions.innerHTML = `
    ${toolsMenuHtml([
      ...(can("doku.export") ? [{ label: "Alle Assets dieser Art als CSV", href: `/api/customers/${asset.customer_id}/assets/export.csv?type=${type.id}` }] : []),
      { label: "Fristen dieses Kunden", href: `#/fristen?kunde=${asset.customer_id}` },
      ...(canEdit ? [{ label: "Löschen", id: "asset-delete-btn", danger: true }] : []),
      ...(meState.canWrite && asset.deleted_at ? [{ label: "Wiederherstellen", id: "asset-restore-page-btn" }] : []),
    ])}
    ${canEdit ? `<button type="button" class="btn btn-primary" id="asset-edit-btn">Bearbeiten</button>` : ""}`;
  wireToolsMenu();

  document.getElementById("asset-edit-btn")?.addEventListener("click", () => {
    // openAssetDialog erwartet die Art so, wie sie die Listen-Antwort liefert (fields_json);
    // GET /api/assets/:id nennt dasselbe `fields`, weil es dort eine Art und keine Zeile ist.
    const forDialog = { ...type, fields_json: type.fields };
    openAssetDialog(asset.customer_id, [forDialog], forDialog, asset, () => reloadAssetPage(asset.customer_id, asset.id));
  });
  document.getElementById("asset-delete-btn")?.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`Asset „${asset.name}" in den Papierkorb legen? Es lässt sich dort wiederherstellen.`)) return;
    await api(`/api/assets/${asset.id}`, { method: "DELETE" });
    window.location.hash = `/kunden/${asset.customer_id}/it-doku?tab=assets`;
  });
  document.getElementById("asset-restore-page-btn")?.addEventListener("click", async () => {
    await api(`/api/assets/${asset.id}/restore`, { method: "POST" });
    reloadAssetPage(asset.customer_id, asset.id);
  });

  mountRelations(document.getElementById("asset-relations"), {
    customerId: asset.customer_id,
    type: "asset",
    id: asset.id,
    canEdit,
    preloaded: data.related,
  });
  // Anhänge (Runde 3, Spec §4.2) — Vertrag zum Wartungsvertrag, Zertifikatsdatei zum Zertifikat.
  // Sie hängen am Asset, nicht am Bearbeiten-Dialog: dort steht das, was in die Felder gehört,
  // hier das, was die Ansicht ausmacht — dieselbe Aufteilung wie bei den Verknüpfungen.
  mountAttachments(document.getElementById("asset-attachments"), {
    urlPrefix: "assets",
    id: asset.id,
    canWrite: canEdit,
  });
}

function reloadAssetPage(customerId, assetId) {
  dispatchRoute(renderAssetPage(customerId, assetId));
}

// ============================================================================
// Asset anlegen und bearbeiten — Formular aus fields_json
// ============================================================================

async function openAssetDialog(customerId, types, presetType, asset, onDone) {
  const usable = (types || []).filter((t) => !t.archived || (asset && t.id === asset.type_id));
  if (usable.length === 0) {
    openDialog(`<h2>Kein Asset-Typ vorhanden</h2>
      <p class="muted">Ein Asset braucht eine Art. Die Arten verwaltet ein Administrator unter „Asset-Typen".</p>
      <div class="actions"><button type="button" class="btn btn-primary" id="asset-no-type-close">Schließen</button></div>`);
    document.getElementById("asset-no-type-close").addEventListener("click", closeDialog);
    return;
  }

  const isEdit = !!asset;
  let type = isEdit
    ? usable.find((t) => String(t.id) === String(asset.type_id)) || usable[0]
    : presetType && usable.find((t) => String(t.id) === String(presetType.id)) || usable[0];

  openDialog(`
    <h2>${isEdit ? "Asset bearbeiten" : "Neues Asset"}</h2>
    <form id="asset-form">
      <label for="asset-type-select">Art</label>
      <select id="asset-type-select" ${isEdit ? "disabled" : ""}>
        ${usable.map((t) => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join("")}
      </select>
      ${isEdit ? `<p class="hint">Die Art eines bestehenden Assets lässt sich nicht wechseln — die Felder wären andere. Dafür ein neues anlegen.</p>` : ""}
      <label for="asset-name">Name</label>
      <input id="asset-name" type="text" required maxlength="200" placeholder="z.B. Drucker Empfang">
      <div id="asset-fields"></div>
      <label for="asset-tags">Schlagworte</label>
      <input id="asset-tags" type="text" data-tag-input placeholder="z.B. Kritisch, Enter übernimmt">
      <label for="asset-notes">Bemerkung</label>
      <textarea id="asset-notes" rows="3"></textarea>
      <p class="hint">${escapeHtml(ASSET_SECRET_HINT)}</p>
      <div class="form-error field-error" id="asset-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="asset-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>`);

  const typeSelect = document.getElementById("asset-type-select");
  typeSelect.value = String(type.id);
  document.getElementById("asset-name").value = isEdit ? asset.name : "";
  document.getElementById("asset-tags").value = isEdit ? (asset.tags_json || []).join(", ") : "";
  document.getElementById("asset-notes").value = isEdit ? asset.notes || "" : "";

  // Die Auswahllisten für Verweisfelder werden je Dialog einmal geholt, nicht je Feld.
  const refCache = new Map();
  async function refOptions(kind) {
    if (refCache.has(kind)) return refCache.get(kind);
    const load = (async () => {
      if (kind === "device_ref") {
        const [general, rack] = await Promise.all([
          api(`/api/customers/${customerId}/general-devices-list`).catch(() => ({ items: [] })),
          api(`/api/customers/${customerId}/rack-devices`).catch(() => ({ items: [] })),
        ]);
        return [
          ...(general.items || []).map((d) => ({ value: `general_device:${d.id}`, label: d.name || `#${d.id}` })),
          ...(rack.items || []).map((d) => ({ value: `device:${d.id}`, label: `${d.rack_name} · ${d.name}` })),
        ];
      }
      const data = await api(`/api/customers/${customerId}/documents`).catch(() => ({ items: [] }));
      return (data.items || []).map((d) => ({ value: String(d.id), label: d.title || `#${d.id}` }));
    })();
    refCache.set(kind, load);
    return load;
  }

  async function drawFields() {
    const host = document.getElementById("asset-fields");
    const values = isEdit ? asset.values_json || {} : {};
    host.innerHTML = type.fields_json.length === 0
      ? `<p class="hint">Dieser Typ hat noch keine Felder — Name, Schlagworte und Bemerkung genügen.</p>`
      : type.fields_json.map((f) => assetFieldInputHtml(f)).join("");

    for (const f of type.fields_json) {
      const el = document.getElementById(`af-${f.key}`);
      if (!el) continue;
      const value = values[f.key];
      if (f.type === "checkbox") {
        el.checked = value === true;
      } else if (f.type === "device_ref" || f.type === "document_ref") {
        const options = await refOptions(f.type);
        el.innerHTML =
          `<option value="">—</option>` +
          options.map((o) => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join("");
        el.value = value === undefined || value === null ? "" : String(value);
      } else {
        el.value = value === undefined || value === null ? "" : String(value);
      }
    }
  }

  typeSelect.addEventListener("change", async () => {
    type = usable.find((t) => String(t.id) === typeSelect.value) || type;
    await drawFields();
  });
  await drawFields();

  document.getElementById("asset-cancel").addEventListener("click", closeDialog);
  document.getElementById("asset-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const values = {};
    for (const f of type.fields_json) {
      const el = document.getElementById(`af-${f.key}`);
      if (!el) continue;
      values[f.key] = f.type === "checkbox" ? el.checked : el.value;
    }
    const body = JSON.stringify({
      type_id: type.id,
      name: document.getElementById("asset-name").value,
      values,
      tags: document.getElementById("asset-tags").value.split(","),
      notes: document.getElementById("asset-notes").value,
    });
    try {
      if (isEdit) await api(`/api/assets/${asset.id}`, { method: "PATCH", body });
      else await api(`/api/customers/${customerId}/assets`, { method: "POST", body });
      closeDialog();
      if (onDone) onDone();
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("asset-error")), err.message);
    }
  });
}

// Nur das Markup — die Werte setzt drawFields() danach über .value/.checked (freier Text darf nie
// in ein Attribut interpoliert werden).
function assetFieldInputHtml(field) {
  const id = `af-${field.key}`;
  const req = field.required ? " required" : "";
  const label = `<label for="${id}">${escapeHtml(field.label)}${field.required ? " *" : ""}</label>`;
  switch (field.type) {
    case "textarea":
      return `${label}<textarea id="${id}" rows="3"${req}></textarea>`;
    case "number":
      return `${label}<input id="${id}" type="number" step="any"${req}>`;
    case "date":
      return `${label}<input id="${id}" type="date"${req}>${
        field.expires ? `<p class="hint">Dieses Datum erscheint im Ablauf-Dashboard.</p>` : ""
      }`;
    case "checkbox":
      return `<label class="asset-check"><input id="${id}" type="checkbox"> ${escapeHtml(field.label)}</label>`;
    case "select":
      return `${label}<select id="${id}"${req}>
        <option value="">—</option>
        ${(field.options || []).map((o) => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join("")}
      </select>`;
    case "url":
      return `${label}<input id="${id}" type="url" placeholder="https://..."${req}>`;
    case "email":
      return `${label}<input id="${id}" type="email"${req}>`;
    case "device_ref":
    case "document_ref":
      return `${label}<select id="${id}"${req}><option value="">${stackText.LOADING}</option></select>`;
    default:
      return `${label}<input id="${id}" type="text" maxlength="500"${req}>`;
  }
}

// ============================================================================
// Verknüpfungen — ein Baustein für Gerät, Lizenz, Dokument und Asset
// ============================================================================

// `preloaded` spart die zusätzliche Anfrage dort, wo die Seite die Liste ohnehin schon hat
// (Asset-Seite). Bei jedem Neuzeichnen nach einer Änderung wird trotzdem frisch geladen.
async function mountRelations(container, opts) {
  if (!container) return;
  const { customerId, type, id, canEdit } = opts;
  let items = opts.preloaded;
  if (!items) {
    container.innerHTML = loadingTextHtml("Lädt Verknüpfungen...");
    try {
      items = (await api(`/api/related?type=${encodeURIComponent(type)}&id=${id}`)).items;
    } catch {
      container.innerHTML = `<p class="muted">Verknüpfungen konnten nicht geladen werden.</p>`;
      return;
    }
  }

  // opts.onChange: nach jeder Änderung Bescheid geben (die Geräteseite zeigt Abhängigkeiten auch im
  // Überblick und lädt sie dann beim nächsten Reiterwechsel frisch).
  const reload = () => {
    if (typeof opts.onChange === "function") opts.onChange();
    return mountRelations(container, { ...opts, preloaded: null });
  };

  container.innerHTML = `
    <p class="section-label">Verknüpfungen</p>
    ${
      items.length === 0
        ? `<p class="muted doc-side-empty">Nichts verknüpft.</p>`
        : `<ul class="doc-link-list">${items
            .map(
              (r) => `<li class="doc-link-row">
                <span class="doc-link-type muted">${escapeHtml(r.typeLabel)}</span>
                ${r.href ? `<a href="${escapeHtml(r.href)}">${escapeHtml(r.name)}</a>` : `<span>${escapeHtml(r.name)}</span>`}
                ${r.label ? `<span class="muted">${escapeHtml(r.label)}</span>` : ""}
                ${
                  canEdit
                    ? `<button type="button" class="btn-icon rel-remove-btn" data-id="${r.id}" data-source="${escapeHtml(r.source)}"
                         aria-label="Verknüpfung zu ${escapeHtml(r.name)} entfernen" title="Verknüpfung entfernen">${CLOSE_ICON}</button>`
                    : ""
                }
              </li>`
            )
            .join("")}</ul>`
    }
    ${canEdit ? `<button type="button" class="btn btn-ghost btn-sm rel-add-btn">+ Verknüpfen</button>` : ""}`;

  container.querySelectorAll(".rel-remove-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      // Eine Altlast aus document_links wird an ihrem eigenen Endpunkt entfernt — kein Datenumzug,
      // also auch keine gemeinsame Löschroute.
      const path = btn.dataset.source === "document_link" ? `/api/document-links/${btn.dataset.id}` : `/api/relations/${btn.dataset.id}`;
      if (!await stackDialog.confirm("Diese Beziehung entfernen?", { title: "Beziehung entfernen", confirmLabel: "Entfernen", danger: true })) return;
      try {
        await api(path, { method: "DELETE" });
      } catch (err) {
        await stackDialog.error(err.message || "Die Beziehung konnte nicht entfernt werden.");
        return;
      }
      reload();
    });
  });
  container.querySelector(".rel-add-btn")?.addEventListener("click", () =>
    openRelationDialog({ customerId, type, id }, reload)
  );
}

function openRelationDialog(anchor, onDone) {
  openDialog(`
    <h2>Verknüpfen</h2>
    <p class="muted">Womit hat das zu tun? Die Verknüpfung erscheint auch an der Gegenstelle.</p>
    <label for="rel-type">Art</label>
    <select id="rel-type">
      ${Object.entries(RELATION_SOURCES).map(([key, src]) => `<option value="${key}">${escapeHtml(src.label)}</option>`).join("")}
    </select>
    <label for="rel-search">Suchen</label>
    <input id="rel-search" type="search" autocomplete="off" placeholder="Name eingeben, um die Liste zu kürzen">
    <label for="rel-target">Ziel</label>
    <select id="rel-target" size="6"><option value="">${stackText.LOADING}</option></select>
    <label for="rel-label">Beschreibung (freiwillig)</label>
    <input id="rel-label" type="text" maxlength="60" placeholder="z.B. gehört zu, sichert, hängt an">
    <div class="form-error field-error" id="rel-error"></div>
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="rel-cancel">Abbrechen</button>
      <button type="button" class="btn btn-primary" id="rel-save">Verknüpfen</button>
    </div>`);

  const typeSelect = document.getElementById("rel-type");
  const searchInput = document.getElementById("rel-search");
  const targetSelect = document.getElementById("rel-target");
  const errorEl = document.getElementById("rel-error");
  let rows = [];

  function drawTargets() {
    const q = searchInput.value.trim().toLowerCase();
    const src = RELATION_SOURCES[typeSelect.value];
    const visible = rows
      .map((r) => ({ id: r.id, label: String(src.name(r) || `#${r.id}`) }))
      // Das Ding selbst gehört nicht in seine eigene Zielliste.
      .filter((r) => !(typeSelect.value === anchor.type && String(r.id) === String(anchor.id)))
      .filter((r) => !q || r.label.toLowerCase().includes(q))
      .slice(0, 200);
    targetSelect.innerHTML = visible.length === 0
      ? `<option value="">Nichts gefunden</option>`
      : visible.map((r) => `<option value="${r.id}">${escapeHtml(r.label)}</option>`).join("");
  }

  async function loadTargets() {
    targetSelect.innerHTML = `<option value="">${stackText.LOADING}</option>`;
    stackDialog.clearFieldError(errorScope(errorEl));
    try {
      const data = await api(RELATION_SOURCES[typeSelect.value].path(anchor.customerId));
      rows = data.items || data.locations || [];
      drawTargets();
    } catch (err) {
      rows = [];
      targetSelect.innerHTML = `<option value="">Fehler beim Laden</option>`;
      stackDialog.fieldError(errorScope(errorEl), err.message);
    }
  }

  typeSelect.addEventListener("change", loadTargets);
  searchInput.addEventListener("input", drawTargets);
  loadTargets();

  document.getElementById("rel-cancel").addEventListener("click", closeDialog);
  document.getElementById("rel-save").addEventListener("click", async () => {
    if (!targetSelect.value) {
      stackDialog.fieldError(errorScope(errorEl), "Bitte ein Ziel auswählen.");
      return;
    }
    try {
      await api("/api/relations", {
        method: "POST",
        body: JSON.stringify({
          a_type: anchor.type,
          a_id: Number(anchor.id),
          b_type: typeSelect.value,
          b_id: Number(targetSelect.value),
          label: document.getElementById("rel-label").value,
        }),
      });
      closeDialog();
      if (onDone) onDone();
    } catch (err) {
      stackDialog.fieldError(errorScope(errorEl), err.message);
    }
  });
}

// ============================================================================
// Ablauf-Dashboard (#/fristen)
// ============================================================================

const ABLAUF_RANGES = [30, 60, 90, 180, 365];

async function renderAblaufView(query) {
  setHeaderPath("Fristen");
  view.innerHTML = loadingHtml("Lädt Abläufe...");

  const days = ABLAUF_RANGES.includes(Number(query.get("tage"))) ? Number(query.get("tage")) : 90;
  // `kunde` ist der Parameter dieser Ansicht; `customerId` heißt er in der API und steht so in
  // Spec §4.1 — beide gelten, damit ein Link aus der Spezifikation nicht auf „Alle Kunden" landet.
  const rawCustomer = String(query.get("kunde") || query.get("customerId") || "");
  const customerId = /^\d+$/.test(rawCustomer) ? rawCustomer : "";
  const art = ["asset", "license", "credential", "m365", "warranty"].includes(String(query.get("art") || "")) ? String(query.get("art")) : "";

  const params = new URLSearchParams({ days: String(days) });
  if (customerId) params.set("customerId", customerId);
  if (art) params.set("art", art);

  const [data, customerData] = await Promise.all([
    api(`/api/ablauf?${params.toString()}`),
    api("/api/customers").catch(() => ({ customers: [] })),
  ]);

  const overdue = data.items.filter((i) => i.daysLeft < 0).length;
  const soon = data.items.filter((i) => i.daysLeft >= 0 && i.daysLeft <= 30).length;

  view.innerHTML = `
    <div class="view-header">
      <div>
        <h1>Fristen</h1>
        <p class="mt-1 mb-0 mx-0 muted">
          Alles, was in den nächsten ${days} Tagen abläuft oder schon abgelaufen ist — Ablauffelder der Assets,
          Ablaufdaten der Lizenzen, fällige Erneuerungen von Zugangsdaten und das Garantieende der Geräte, über alle Kunden.
        </p>
      </div>
      ${meState.isAdmin ? `<div class="view-header-actions"><a class="btn btn-ghost" href="#/einstellungen/fristen">Erinnerungen einstellen</a></div>` : ""}
    </div>

    <form class="toolbar ablauf-filter" id="ablauf-filter">
      <label for="ablauf-tage">Zeitraum</label>
      <select id="ablauf-tage">
        ${ABLAUF_RANGES.map((d) => `<option value="${d}" ${d === days ? "selected" : ""}>${d} Tage</option>`).join("")}
      </select>
      <label for="ablauf-kunde">Kunde</label>
      <select id="ablauf-kunde">
        <option value="">Alle Kunden</option>
        ${(customerData.customers || [])
          .map((c) => `<option value="${c.id}" ${String(c.id) === String(customerId) ? "selected" : ""}>${escapeHtml(c.name)}</option>`)
          .join("")}
      </select>
      <label for="ablauf-art">Art</label>
      <select id="ablauf-art">
        <option value="" ${art === "" ? "selected" : ""}>Assets, Lizenzen, Zugangsdaten und Garantien</option>
        <option value="asset" ${art === "asset" ? "selected" : ""}>nur Assets</option>
        <option value="license" ${art === "license" ? "selected" : ""}>nur Lizenzen</option>
        <option value="credential" ${art === "credential" ? "selected" : ""}>nur Zugangsdaten</option>
        <option value="m365" ${art === "m365" ? "selected" : ""}>nur Microsoft-365-Verlängerungen</option>
        <option value="warranty" ${art === "warranty" ? "selected" : ""}>nur Garantien (Geräte)</option>
      </select>
    </form>

    <div class="kpi-grid">
      ${kpiTileHtml({ label: "Insgesamt", value: data.items.length, href: "#/fristen", sub: `in ${days} Tagen` })}
      ${kpiTileHtml({
        label: "Abgelaufen",
        value: overdue,
        href: "#/fristen",
        sub: overdue > 0 ? "sofort ansehen" : "nichts überfällig",
        tone: overdue > 0 ? "st-crit" : "",
      })}
      ${kpiTileHtml({
        label: "Nächste 30 Tage",
        value: soon,
        href: "#/fristen?tage=30",
        sub: soon > 0 ? "läuft demnächst ab" : "nichts in Sicht",
        tone: soon > 0 ? "st-warn" : "",
      })}
    </div>

    ${
      data.items.length === 0
        ? `<div class="empty-state">
             <h2>Nichts läuft ab</h2>
             <p>In den nächsten ${days} Tagen steht bei dieser Auswahl kein Termin an.
                Ablauffelder legt ein Administrator je Asset-Typ fest.</p>
           </div>`
        : `<div class="table-wrap"><table class="data-table">
      <thead><tr><th>Datum</th><th>Zustand</th><th>Kunde</th><th>Was</th><th>Art</th><th>Feld</th><th>Erinnerung</th></tr></thead>
      <tbody>
        ${data.items
          .map(
            (i) => `<tr>
          <td class="mono">${escapeHtml(formatDateDe(i.date))}</td>
          <td><span class="${expiryLevelClass(i.level)}">${escapeHtml(i.word)}</span></td>
          <td><a href="#/kunden/${i.customerId}">${escapeHtml(i.customer)}</a></td>
          <td><a href="#${escapeHtml(i.url)}">${escapeHtml(i.title)}</a></td>
          <td>${assetIconHtml(i.icon, 13)} ${escapeHtml(i.typeName)}</td>
          <td class="muted">${escapeHtml(i.field)}</td>
          <td class="ablauf-erinnerung-zelle">${reminderBadgeHtml(i)} ${reminderEditButtonHtml(i)}</td>
        </tr>`
          )
          .join("")}
      </tbody>
    </table></div>`
    }`;

  view.querySelectorAll(".frist-reminder-edit").forEach((btn) => {
    btn.addEventListener("click", () => {
      const it = data.items.find(
        (i) => i.kind === btn.dataset.kind && String(i.id) === btn.dataset.id && (i.fieldKey || "") === btn.dataset.field
      );
      if (it) openFristUeberschreibungDialog(it, () => route());   // Review Welle 2 M1: ganze Seite samt Fristen-Karte
    });
  });

  function applyFilter() {
    const p = new URLSearchParams();
    p.set("tage", document.getElementById("ablauf-tage").value);
    const k = document.getElementById("ablauf-kunde").value;
    if (k) p.set("kunde", k);
    const a = document.getElementById("ablauf-art").value;
    if (a) p.set("art", a);
    window.location.hash = `/fristen?${p.toString()}`;
  }
  ["ablauf-tage", "ablauf-kunde", "ablauf-art"].forEach((id) =>
    document.getElementById(id).addEventListener("change", applyFilter)
  );
  document.getElementById("ablauf-filter").addEventListener("submit", (ev) => ev.preventDefault());
}

// ============================================================================
// Asset-Typen verwalten (#/einstellungen/asset-typen) — nur Administratoren
// ============================================================================

async function renderAssetTypesView() {
  setHeaderPath("Asset-Typen");
  view.innerHTML = loadingHtml("Lädt Asset-Typen...");
  const data = await api("/api/asset-types?archived=1");

  view.innerHTML = `
    <div class="view-header">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a></div>
        <h1>Asset-Typen</h1>
        <p class="mt-1 mb-0 mx-0 muted">
          Ein Typ gilt für ALLE Kunden. Wer hier ein Feld ändert, ändert es überall
          — bestehende Werte bleiben erhalten, auch wenn ihr Feld verschwindet.
        </p>
      </div>
      <div class="cluster">
        <a class="btn btn-ghost" href="#/fristen">Fristen</a>
        ${data.canEdit ? `<button type="button" class="btn btn-primary" id="asset-type-new">+ Neuer Typ</button>` : ""}
      </div>
    </div>
    ${data.canEdit ? "" : `<div class="callout" role="status">Ansehen darf jeder, ändern nur Administratoren.</div>`}
    <div class="list">
      ${data.items
        .map(
          (t) => `<div class="list-row"${data.canEdit ? ' data-row-menu=""' : ""}>
        <div>
          <div class="name">${assetIconHtml(t.icon, 15)} ${data.canEdit ? `<button type="button" class="row-link asset-type-edit" data-id="${t.id}">${escapeHtml(t.name)}</button>` : escapeHtml(t.name)}${t.archived ? ` <span class="badge">archiviert</span>` : ""}</div>
          <div class="meta">${escapeHtml(t.description || "Ohne Beschreibung")} · ${t.fields_json.length} ${
            t.fields_json.length === 1 ? "Feld" : "Felder"
          } · ${t.asset_count} ${t.asset_count === 1 ? "Asset" : "Assets"}${
            t.fields_json.some((f) => f.expires) ? " · mit Ablauf" : ""
          }</div>
        </div>
      </div>`
        )
        .join("")}
    </div>`;

  document.getElementById("asset-type-new")?.addEventListener("click", () => openAssetTypeDialog(null, data));
  view.querySelectorAll(".asset-type-edit").forEach((btn) => {
    btn.addEventListener("click", () => openAssetTypeDialog(data.items.find((t) => String(t.id) === btn.dataset.id), data));
  });
}

// Der Feld-Editor arbeitet auf einer Kopie im Speicher und schickt erst beim Speichern die ganze
// Liste — so bleibt "hoch/runter/entfernen" ein reines Umsortieren ohne eine Anfrage je Klick.
function openAssetTypeDialog(type, meta) {
  const isEdit = !!type;
  const fields = isEdit ? type.fields_json.map((f) => ({ ...f, options: [...(f.options || [])] })) : [];

  openDialog(`
    <h2>${isEdit ? "Asset-Typ bearbeiten" : "Neuer Asset-Typ"}</h2>
    <form id="at-form">
      <label for="at-name">Name</label>
      <input id="at-name" type="text" required maxlength="80" placeholder="z.B. USV">
      <label for="at-desc">Kurzbeschreibung</label>
      <input id="at-desc" type="text" maxlength="300">
      <label for="at-icon">Symbol</label>
      <select id="at-icon">
        ${(meta.icons || []).map((i) => `<option value="${escapeHtml(i)}">${escapeHtml(i)}</option>`).join("")}
      </select>
      <div id="at-icon-preview" class="at-icon-preview" aria-hidden="true"></div>
      <label for="at-sort">Reihenfolge (kleinere Zahl steht oben)</label>
      <input id="at-sort" type="number" min="0" max="9999" step="1">
      ${isEdit ? `<label class="asset-check"><input id="at-archived" type="checkbox"> Archiviert (nimmt keine neuen Assets mehr auf)</label>` : ""}

      <fieldset class="at-fields">
        <legend>Felder</legend>
        <p class="hint">Reihenfolge = Reihenfolge im Formular. „In der Liste" bestimmt die Tabellenspalten,
           „läuft ab" schickt ein Datumsfeld ins Ablauf-Dashboard.</p>
        <div id="at-field-rows"></div>
        <button type="button" class="btn btn-ghost btn-sm" id="at-add-field">+ Feld hinzufügen</button>
      </fieldset>

      <div class="form-error field-error" id="at-error"></div>
      <div class="actions">
        ${isEdit ? `<button type="button" class="btn btn-danger" id="at-delete">Löschen</button>` : ""}
        <button type="button" class="btn btn-ghost" id="at-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>`);

  const iconSelect = document.getElementById("at-icon");
  const preview = document.getElementById("at-icon-preview");
  document.getElementById("at-name").value = isEdit ? type.name : "";
  document.getElementById("at-desc").value = isEdit ? type.description || "" : "";
  iconSelect.value = isEdit ? type.icon : "box";
  document.getElementById("at-sort").value = isEdit ? type.sort_order : 100;
  if (isEdit) document.getElementById("at-archived").checked = !!type.archived;
  const drawPreview = () => { preview.innerHTML = assetIconHtml(iconSelect.value, 22); };
  iconSelect.addEventListener("change", drawPreview);
  drawPreview();

  const rowsHost = document.getElementById("at-field-rows");

  function drawRows() {
    if (fields.length === 0) {
      rowsHost.innerHTML = `<p class="muted">Noch kein Feld. Ein Typ ohne Felder hat nur Name, Schlagworte und Bemerkung.</p>`;
      return;
    }
    rowsHost.innerHTML = fields
      .map(
        (f, i) => `
      <div class="at-field-row" data-i="${i}">
        <div class="at-field-line">
          <input class="at-f-label" type="text" maxlength="80" placeholder="Beschriftung" aria-label="Beschriftung des ${i + 1}. Feldes">
          <select class="at-f-type" aria-label="Feldtyp">
            ${Object.entries(ASSET_FIELD_TYPE_LABELS)
              .map(([key, label]) => `<option value="${key}">${escapeHtml(label)}</option>`)
              .join("")}
          </select>
          <button type="button" class="btn-icon at-f-up" aria-label="Feld nach oben" title="Nach oben">↑</button>
          <button type="button" class="btn-icon at-f-down" aria-label="Feld nach unten" title="Nach unten">↓</button>
          <button type="button" class="btn-icon is-danger at-f-del" aria-label="Feld entfernen" title="Entfernen">${CLOSE_ICON}</button>
        </div>
        <div class="at-field-line at-field-flags">
          <label class="asset-check"><input class="at-f-req" type="checkbox"> Pflicht</label>
          <label class="asset-check"><input class="at-f-list" type="checkbox"> In der Liste</label>
          <label class="asset-check"><input class="at-f-exp" type="checkbox"${f.type === "date" ? "" : " disabled"}> läuft ab</label>
          <span class="muted at-f-key">Schlüssel: ${escapeHtml(f.key || "(wird aus der Beschriftung gebildet)")}</span>
        </div>
        <div class="at-field-line at-f-options-line" ${f.type === "select" ? "" : "hidden"}>
          <input class="at-f-options" type="text" maxlength="600" placeholder="Optionen, mit Komma getrennt" aria-label="Auswahloptionen">
        </div>
      </div>`
      )
      .join("");

    rowsHost.querySelectorAll(".at-field-row").forEach((row) => {
      const i = Number(row.dataset.i);
      const f = fields[i];
      row.querySelector(".at-f-label").value = f.label || "";
      row.querySelector(".at-f-type").value = f.type || "text";
      row.querySelector(".at-f-req").checked = !!f.required;
      row.querySelector(".at-f-list").checked = !!f.show_in_list;
      row.querySelector(".at-f-exp").checked = !!f.expires;
      row.querySelector(".at-f-options").value = (f.options || []).join(", ");

      row.querySelector(".at-f-label").addEventListener("input", (ev) => { f.label = ev.target.value; });
      row.querySelector(".at-f-type").addEventListener("change", (ev) => {
        f.type = ev.target.value;
        // "läuft ab" ergibt nur bei einem Datum einen Sinn — der Server lehnt alles andere ab, also
        // darf die Oberfläche es gar nicht erst anbieten.
        if (f.type !== "date") f.expires = false;
        if (f.type !== "select") f.options = [];
        drawRows();
      });
      row.querySelector(".at-f-req").addEventListener("change", (ev) => { f.required = ev.target.checked; });
      row.querySelector(".at-f-list").addEventListener("change", (ev) => { f.show_in_list = ev.target.checked; });
      row.querySelector(".at-f-exp").addEventListener("change", (ev) => { f.expires = ev.target.checked; });
      row.querySelector(".at-f-options").addEventListener("input", (ev) => {
        f.options = ev.target.value.split(",").map((o) => o.trim()).filter(Boolean);
      });
      row.querySelector(".at-f-up").addEventListener("click", () => {
        if (i === 0) return;
        [fields[i - 1], fields[i]] = [fields[i], fields[i - 1]];
        drawRows();
      });
      row.querySelector(".at-f-down").addEventListener("click", () => {
        if (i >= fields.length - 1) return;
        [fields[i + 1], fields[i]] = [fields[i], fields[i + 1]];
        drawRows();
      });
      row.querySelector(".at-f-del").addEventListener("click", async () => {
        if (f.key && isEdit && !await stackDialog.confirm(`Feld „${f.label}" entfernen? Bereits erfasste Werte bleiben in der Datenbank, werden aber nicht mehr angezeigt.`)) return;
        fields.splice(i, 1);
        drawRows();
      });
    });
  }

  document.getElementById("at-add-field").addEventListener("click", () => {
    fields.push({ key: "", label: "", type: "text", required: false, show_in_list: false, expires: false, options: [] });
    drawRows();
    rowsHost.querySelector(".at-field-row:last-child .at-f-label")?.focus();
  });
  drawRows();

  document.getElementById("at-cancel").addEventListener("click", closeDialog);
  document.getElementById("at-delete")?.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`Asset-Typ „${type.name}" löschen? Das geht nur, wenn kein Asset mehr daran hängt.`)) return;
    try {
      await api(`/api/asset-types/${type.id}`, { method: "DELETE" });
      closeDialog();
      dispatchRoute(renderAssetTypesView());
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("at-error")), err.message);
    }
  });
  document.getElementById("at-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const body = JSON.stringify({
      name: document.getElementById("at-name").value,
      description: document.getElementById("at-desc").value,
      icon: iconSelect.value,
      sort_order: document.getElementById("at-sort").value,
      archived: isEdit ? document.getElementById("at-archived").checked : false,
      fields: fields.map((f) => ({
        key: f.key || undefined,
        label: f.label,
        type: f.type,
        required: !!f.required,
        show_in_list: !!f.show_in_list,
        expires: !!f.expires,
        options: f.options || [],
      })),
    });
    try {
      if (isEdit) await api(`/api/asset-types/${type.id}`, { method: "PATCH", body });
      else await api("/api/asset-types", { method: "POST", body });
      closeDialog();
      dispatchRoute(renderAssetTypesView());
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("at-error")), err.message);
    }
  });
}
