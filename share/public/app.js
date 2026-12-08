const view = document.getElementById("view");

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  // Auch " und ': Werte landen in value="…" (Vorbefüllung aus der Adresse, Übergabe aus dem Assistenten).
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function formatSize(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(val < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

// Einzahl/Mehrzahl mit richtigem Wort statt Klammerform.
function plural(n, one, many) {
  return n + " " + (n === 1 ? one : many);
}

function formatRelativeExpiry(expiresAt) {
  const ms = expiresAt - Date.now();
  if (ms <= 0) return "abgelaufen";
  const hours = Math.round(ms / 3600e3);
  if (hours < 1) return "läuft in < 1 Std. ab";
  if (hours < 24) return `läuft in ${hours} Std. ab`;
  return `läuft in ${plural(Math.round(hours / 24), "Tag", "Tagen")} ab`;
}

function formatDateTime(ms) {
  return ms ? new Date(ms).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "–";
}

async function apiFetch(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `Fehler (${res.status})`);
  }
  if (res.status === 204) return null;
  return res.json();
}

// --- Passwort-Feld: maskiert + Auge + Kopieren (Standard fuer Zugangsdaten im ganzen Stack) -----
function passwordFieldHtml(id, placeholder) {
  return `
    <div class="pw-field">
      <input type="password" id="${id}" placeholder="${escapeHtml(placeholder)}" autocomplete="new-password">
      <button type="button" class="icon-btn-sm pw-toggle" data-for="${id}" aria-label="Passwort anzeigen"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg></button>
      <button type="button" class="icon-btn-sm pw-copy" data-for="${id}" aria-label="Passwort kopieren"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg></button>
    </div>`;
}
function wirePasswordFields(root) {
  root.querySelectorAll(".pw-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.for);
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      btn.setAttribute("aria-label", showing ? "Passwort anzeigen" : "Passwort verbergen");
    });
  });
  root.querySelectorAll(".pw-copy").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const input = document.getElementById(btn.dataset.for);
      if (!input.value) return;
      await navigator.clipboard.writeText(input.value);
      btn.classList.add("copied");
      setTimeout(() => btn.classList.remove("copied"), 900);
    });
  });
}

// --- Status ---------------------------------------------------------------------------------
let me = { smtpConfigured: false, isAdmin: false };
let shares = [];
let storageInfo = { usedBytes: 0, maxBytes: 0 };
let createKind = "send";
let queue = []; // { file, pct, status }
let filters = { status: "", kind: "", q: "", customer: "", customerName: "", ticket: "", share: "" };
let expanded = new Set();

// Zuordnung zu Kunde/Ticket (Ausbau-Runde 2026-09-24 "Rückverweise"): Vorbelegung beim Anlegen
// (aus tickets' "Datei sicher teilen") ODER Filter der bestehenden Liste (aus dem Kundenstamm/der
// Ticketakte, "N aktive Freigaben" bzw. "Freigaben zu diesem Ticket"). Zwei getrennte
// Parametergruppen, damit "neue Freigabe für diesen Kunden vorbereiten" nie mit "Liste nach diesem
// Kunden filtern" verwechselt wird.
const urlParams = new URLSearchParams(location.search);
let prefill = {
  customerCentralId: urlParams.get("prefillCustomer") || "",
  customerName: urlParams.get("prefillCustomerName") || "",
  ticketNumber: urlParams.get("prefillTicketNumber") || "",
  ticketUrl: urlParams.get("prefillTicketUrl") || "",
  title: "",
};
filters.customer = urlParams.get("customer") || "";
filters.customerName = urlParams.get("customerName") || "";
filters.ticket = urlParams.get("ticket") || "";
// ?share=<id>: Sprung aus „Heute", Posteingang oder Befehlspalette auf genau eine Freigabe.
filters.share = urlParams.get("share") || "";

// Übergabe aus dem Assistenten einer anderen App (Paket P5, shared/handoff.js, public/handoff-prefill.js):
// `?from=…&title=…&customer=…&ticket=…` befüllt das Formular „Neue Freigabe“. `customer` und `ticket`
// bedeuten sonst „Liste filtern“ (Kundenstamm-Kachel, Ticketakte); bei einer Übergabe will der Mensch
// anlegen, also fällt der Filter weg. Angelegt wird erst mit dem Klick, die Datei wählt er selbst.
const handoff = window.stackHandoff && window.stackHandoffPrefill
  ? window.stackHandoffPrefill.fromHandoff(window.stackHandoff.read())
  : null;
if (handoff) {
  prefill.title = handoff.title;
  prefill.customerCentralId = handoff.customerCentralId || prefill.customerCentralId;
  prefill.ticketNumber = handoff.ticketNumber || prefill.ticketNumber;
  filters.customer = "";
  filters.customerName = "";
  filters.ticket = "";
  // Die Übergabe steckt jetzt in prefill — aus der Adresse nehmen, sonst öffnet ein Neuladen nach dem
  // Speichern das Formular noch einmal vorbefüllt.
  window.stackHandoff.consume();
}

async function loadMe() {
  me = await apiFetch("/api/me");
  // Rechte (shared/perms-ui.js): deaktiviert Knöpfe mit data-perm, auch in später gerenderten Listen.
  if (window.stackPerms) window.stackPerms.init(me);
}

// Kundenstamm-Vorschlagsliste fürs Zuordnungsfeld (Server-Proxy /api/customers, dasselbe Muster
// wie know's lib/customersProxy.js). Ohne erreichbaren Kundenstamm bleibt das Feld reines
// Freitext — die Freigabe entsteht trotzdem, nur ohne central_id.
let knownCustomers = [];
async function loadCustomers() {
  try {
    const data = await apiFetch("/api/customers");
    knownCustomers = data.customers || [];
  } catch {
    knownCustomers = [];
  }
  // Zentrale Kennung aus einer Übergabe → Kundenname (das Feld zeigt Namen); nur bei einem Treffer.
  if (prefill.customerCentralId && !prefill.customerName) {
    const hit = knownCustomers.find((c) => c.id === prefill.customerCentralId);
    if (hit) {
      prefill.customerName = hit.name;
      const field = document.getElementById("opt-customer");
      if (field && !field.value) field.value = hit.name;
    }
  }
  const list = document.getElementById("opt-customer-datalist");
  if (!list) return;
  list.innerHTML = knownCustomers.map((c) => `<option value="${escapeHtml(c.name)}">`).join("");
}

async function loadShares() {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.kind) params.set("kind", filters.kind);
  if (filters.q) params.set("q", filters.q);
  if (filters.customer) params.set("customer", filters.customer);
  if (filters.ticket) params.set("ticket", filters.ticket);
  if (filters.share) params.set("id", filters.share);
  const data = await apiFetch(`/api/shares?${params.toString()}`);
  shares = data.items;
  storageInfo = data.storage;
  renderList();
}

function statusLabel(s) {
  return { active: "Aktiv", expired: "Abgelaufen", disabled: "Deaktiviert", trash: "Papierkorb" }[s] || s;
}

// Zustandsfarbe des zentralen .badge (tokens.css, --state-Muster) statt einer eigenen Kopie der
// Klasse (Re-Audit R4/D4, Paket share-5): aktiv passt zur Akzentfarbe (badge-info), Papierkorb zur
// Gefahrenfarbe (badge-danger); abgelaufen/deaktiviert bleiben ohne Modifikator (--neutral, die
// Vorgabe von .badge selbst).
function statusBadgeClass(s) {
  return { active: "badge-info", trash: "badge-danger" }[s] || "";
}

function tabsHtml() {
  const tabs = [
    { key: "", label: "Alle" },
    { key: "active", label: "Aktiv" },
    { key: "expired", label: "Abgelaufen" },
    { key: "trash", label: "Papierkorb" },
  ];
  return `
    <div class="tabs is-pills" role="tablist" aria-label="Freigaben filtern">
      ${tabs
        .map(
          (t) => `<button type="button" role="tab" id="filter-tab-${t.key || "all"}" aria-selected="${filters.status === t.key}" aria-controls="share-list"
            class="tab-btn ${filters.status === t.key ? "active" : ""}" data-status="${t.key}">${t.label}</button>`
        )
        .join("")}
    </div>`;
}

function createTabsHtml() {
  const tabs = [
    { key: "send", label: "Dateien senden" },
    { key: "request", label: "Datei-Anfrage erstellen" },
  ];
  return `
    <div class="tabs is-pills" role="tablist" aria-label="Art der Freigabe">
      ${tabs
        .map(
          (t) => `<button type="button" role="tab" id="create-tab-${t.key}" aria-selected="${createKind === t.key}" aria-controls="create-panel"
            class="tab-btn ${createKind === t.key ? "active" : ""}" data-kind="${t.key}">${t.label}</button>`
        )
        .join("")}
    </div>`;
}

function renderCreatePanel() {
  const isSend = createKind === "send";
  return `
    <div id="create-panel" role="tabpanel">
      <form id="create-options-form" class="form-grid" novalidate>
        <div class="field">
          <label for="opt-title" class="label">${isSend ? "Titel (optional)" : "Titel der Anfrage"}</label>
          <input type="text" id="opt-title" value="${escapeHtml(prefill.title)}" placeholder="${isSend ? "z. B. Rechnung September" : "z. B. Bitte Logs hochladen"}">
        </div>
        <div class="field">
          <label for="opt-message" class="label">Nachricht ${isSend ? "an den Empfänger" : "an den Absender"} <span class="muted">(optional)</span></label>
          <input type="text" id="opt-message" placeholder="wird auf der Seite angezeigt">
        </div>
        <div class="field-row">
          <div class="field">
            <label for="opt-ttl" class="label">Ablauf</label>
            <select id="opt-ttl">
              <option value="1h">1 Stunde</option>
              <option value="24h" selected>24 Stunden</option>
              <option value="7d">7 Tage</option>
              <option value="30d">30 Tage</option>
            </select>
          </div>
          ${
            isSend
              ? `<div class="field">
                  <label for="opt-max-downloads" class="label">Max. Downloads <span class="muted">(optional)</span></label>
                  <input type="number" id="opt-max-downloads" min="1" placeholder="unbegrenzt">
                </div>`
              : `<div class="field">
                  <label for="opt-max-files" class="label">Max. Dateien</label>
                  <input type="number" id="opt-max-files" min="1" placeholder="unbegrenzt">
                </div>`
          }
        </div>
        <div class="field">
          <label for="opt-password" class="label">Passwortschutz <span class="muted">(optional)</span></label>
          ${passwordFieldHtml("opt-password", "Leer = kein Passwort")}
        </div>
        <p class="label mt-4">Zuordnung <span class="muted">(optional)</span></p>
        <div class="field-row">
          <div class="field">
            <label for="opt-customer" class="label">Kunde</label>
            <input type="text" id="opt-customer" list="opt-customer-datalist" placeholder="Kunde suchen…" value="${escapeHtml(prefill.customerName)}">
            <datalist id="opt-customer-datalist"></datalist>
          </div>
          <div class="field">
            <label for="opt-ticket-number" class="label">Ticketnummer</label>
            <input type="text" id="opt-ticket-number" maxlength="20" placeholder="z. B. 1023" value="${escapeHtml(prefill.ticketNumber)}">
          </div>
        </div>
        <!-- Die Ticket-URL setzt nur der Sprung aus tickets („Datei sicher teilen“); von Hand reicht die Nummer. -->
        <input type="hidden" id="opt-ticket-url" value="${escapeHtml(prefill.ticketUrl)}">
        ${
          isSend
            ? `<label class="switch-line"><input type="checkbox" role="switch" id="opt-portal"> Im Kundenportal anzeigen für den gewählten Kunden</label>
               <p class="hint">Die Ansprechpartner des Kunden sehen die Freigabe dann zusätzlich im Kundenportal (Bereich „Dateien“, in der Kundenakte einzuschalten) und laden sie dort ohne Link herunter. Nur mit einem Kunden aus der Vorschlagsliste.</p>`
            : ""
        }
        ${
          me.smtpConfigured
            ? `<label class="checkbox-row-single"><input type="checkbox" id="opt-notify-download"> Per E-Mail benachrichtigen${isSend ? ", wenn heruntergeladen wird" : ", wenn eine Datei eingeht"}</label>`
            : ""
        }
      </form>
      <button type="button" class="btn btn-primary mt-4 w-full" id="create-share-btn" data-perm="share.anlegen">${isSend ? "Freigabe erstellen" : "Anfrage erstellen"}</button>
      <div id="create-result"></div>
      ${
        isSend
          ? `<div id="send-files-panel" class="is-disabled">
              <label for="file-input" id="drop-zone" class="drop-zone">
                <span>Dateien hierher ziehen oder <span class="text-link">zum Hochladen auswählen</span></span>
                <input type="file" id="file-input" class="sr-only" multiple disabled aria-label="Datei hierher ziehen oder zum Hochladen auswählen">
              </label>
              <p class="hint" id="send-files-hint">Wird aktiv, sobald die Freigabe unten erstellt ist.</p>
              <p id="upload-announce" class="sr-only" role="status" aria-live="polite"></p>
              <div id="upload-queue"></div>
            </div>`
          : ""
      }
    </div>`;
}

function renderList() {
  const el = document.getElementById("share-list");
  const storageEl = document.getElementById("storage-line");
  if (storageEl) storageEl.textContent = `${formatSize(storageInfo.usedBytes)} von ${formatSize(storageInfo.maxBytes)} belegt`;
  if (!el) return;
  if (shares.length === 0) {
    el.innerHTML = `<div class="empty-state">
      <h2>${filters.status === "trash" ? "Papierkorb ist leer" : "Keine Freigaben gefunden"}</h2>
      <p>${filters.status === "trash" ? "Gelöschte Freigaben erscheinen hier für 7 Tage." : "Erstelle oben eine neue Freigabe oder Datei-Anfrage."}</p>
    </div>`;
    return;
  }
  el.innerHTML = shares.map(renderShareCard).join("");
  wireListEvents(el);
}

function renderShareCard(s) {
  const isOpen = expanded.has(s.id);
  const kindLabel = s.kind === "send" ? "Senden" : "Anfrage";
  const badges = [
    `<span class="badge ${statusBadgeClass(s.status)}">${statusLabel(s.status)}</span>`,
    s.hasPassword ? `<span class="badge" title="Passwortgeschützt">${ICON_LOCK}</span>` : "",
    s.newCount > 0 ? `<span class="badge badge-info badge-solid">${s.newCount} neu</span>` : "",
    s.portalVisible ? `<span class="badge badge-info">✓ Im Kundenportal</span>` : "",
    s.portalInbox ? `<span class="badge">Eingang Kundenportal</span>` : "",
  ].join("");
  return `
    <div class="share-item" data-id="${s.id}">
      <button type="button" class="share-item-summary" aria-expanded="${isOpen}" aria-controls="share-detail-${s.id}" data-toggle="${s.id}">
        <div class="share-item-info">
          <div class="share-item-name">${escapeHtml(s.title)} <span class="kind-tag">${kindLabel}</span></div>
          <div class="muted">${plural(s.fileCount, "Datei", "Dateien")} · ${formatSize(s.size)} · ${s.status === "active" ? formatRelativeExpiry(s.expiresAt) : statusLabel(s.status)} · ${s.downloadCount}× heruntergeladen</div>
          ${
            s.customerName || s.ticketNumber
              ? `<div class="muted">${[s.customerName ? `Kunde: ${escapeHtml(s.customerName)}` : "", s.ticketNumber ? `Ticket ${escapeHtml(s.ticketNumber)}` : ""].filter(Boolean).join(" · ")}</div>`
              : ""
          }
        </div>
        <div class="share-item-badges">${badges}</div>
      </button>
      ${isOpen ? renderShareDetail(s) : ""}
    </div>`;
}

const ICON_LOCK = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>`;
const ICON_TRASH = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`;

const ICON_DOWNLOAD = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>`;

// Download- und Eingangsprotokoll (A7 P2, Härtung Welle 2): eingeklappt, neueste zuerst. IP ist
// serverseitig schon gekürzt, vom Browser nur die Familie. Status nie nur per Farbe — jede Zeile
// nennt die Art im Klartext.
const EVENT_LABELS = {
  download: "Heruntergeladen",
  zip: "Alles als ZIP geladen",
  aborted: "Download vor dem Start abgebrochen",
  preview: "Vorschau angesehen",
  upload: "Datei eingegangen",
  "staff-upload": "Datei hinzugefügt",
  "staff-download": "Intern heruntergeladen",
  "unlock-fail": "Falsches Passwort",
  locked: "Gesperrt nach zu vielen Fehlversuchen",
  "portal-download": "Im Kundenportal heruntergeladen",
  "portal-upload": "Über das Kundenportal eingegangen",
};
function renderEventLog(s) {
  const events = s.events || [];
  if (!events.length) return "";
  const rows = events
    .map((e) => {
      const when = new Date(e.at).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });
      const detail = [e.file ? escapeHtml(e.file) : "", e.count ? plural(e.count, "Datei", "Dateien") : "", e.by ? `von ${escapeHtml(e.by)}` : "", e.ip ? escapeHtml(e.ip) : "", e.ua ? escapeHtml(e.ua) : ""].filter(Boolean).join(" · ");
      return `<li><span class="muted">${when}</span> — ${escapeHtml(EVENT_LABELS[e.type] || e.type)}${detail ? ` <span class="muted">(${detail})</span>` : ""}</li>`;
    })
    .join("");
  return `<details class="fold share-log"><summary>Protokoll <span class="fold-count">${events.length}</span></summary><ul class="fold-body share-log-list">${rows}</ul></details>`;
}

function renderShareDetail(s) {
  const filesHtml = s.files
    .map(
      (f) => `
    <div class="file-row-manage" data-file-id="${f.id}">
      <span class="file-row-name">${!f.seen ? '<span class="new-dot" aria-hidden="true"></span>' : ""}${escapeHtml(f.filename)} <span class="muted">(${formatSize(f.size)})</span>${f.uploaderName ? ` · von ${escapeHtml(f.uploaderName)}` : ""}</span>
      <span class="file-row-actions">
        <a class="icon-btn-sm" href="/api/shares/${s.id}/files/${f.id}" download data-download aria-label="${escapeHtml(f.filename)} herunterladen" title="Herunterladen">${ICON_DOWNLOAD}</a>
        ${
          s.canManage === false
            ? ""
            : `${!f.seen ? `<button type="button" class="btn btn-ghost btn-xs" data-perm="share.anlegen" data-mark-seen="${f.id}">Gesehen</button>` : ""}
        <button type="button" class="icon-btn-sm" data-perm="share.loeschen" data-delete-file="${f.id}" aria-label="Datei löschen">${ICON_TRASH}</button>`
        }
      </span>
    </div>`
    )
    .join("") || `<p class="muted">Noch keine Dateien.</p>`;

  return `
    <div class="share-detail" id="share-detail-${s.id}">
      ${s.message ? `<p class="muted"><em>${escapeHtml(s.message)}</em></p>` : ""}
      ${
        s.ticketNumber && s.ticketUrl
          ? `<p class="muted">Ticket: <a href="${escapeHtml(s.ticketUrl)}" target="_blank" rel="noopener">${escapeHtml(s.ticketNumber)}</a></p>`
          : s.ticketNumber
          ? `<p class="muted">Ticket: ${escapeHtml(s.ticketNumber)}</p>`
          : ""
      }
      ${
        s.status === "trash"
          ? `<p class="muted">Im Papierkorb — der Link ist ungültig. Wiederherstellen oder endgültig löschen.</p>`
          : s.portalInbox
          ? `<p class="muted">Eingang aus dem Kundenportal („Datei an uns senden“) — ohne öffentlichen Link. Dateien bitte abholen und in der Dokumentation ablegen; ein Eingang ohne neue Datei läuft nach 30 Tagen ab und wird 30 Tage später entfernt.</p>`
          : `<div class="share-link-row">
        <input type="text" readonly value="${escapeHtml(s.url)}" id="link-${s.id}">
        <button type="button" class="btn btn-ghost" data-copy-link="${s.id}">Kopieren</button>
      </div>`
      }
      ${
        s.kind === "send" && s.customerCentralId
          ? `<p class="muted">Kundenportal: ${s.portalVisible ? `✓ sichtbar für ${escapeHtml(s.customerName || "den Kunden")}` : "– nicht sichtbar"}</p>`
          : ""
      }
      ${
        s.kind === "send" && s.canManage !== false && s.status !== "trash"
          ? `<div id="add-files-${s.id}" class="add-files-panel">
              <label for="add-file-input-${s.id}" class="drop-zone drop-zone-sm">
                <span>Weitere Dateien hinzufügen</span>
                <input type="file" id="add-file-input-${s.id}" class="sr-only" multiple>
              </label>
              <div id="add-queue-${s.id}"></div>
            </div>`
          : ""
      }
      <div class="file-list-manage">${filesHtml}</div>
      ${renderEventLog(s)}
      ${s.canManage === false ? `<p class="muted">Freigabe von ${escapeHtml(s.createdBy || "jemand anderem")} — ändern kann sie nur der Ersteller oder wer das Recht „Freigaben anderer ändern und löschen“ hat.</p>` : ""}
      <div class="detail-actions" ${s.canManage === false ? "hidden" : ""}>
        ${s.status !== "trash" ? `<button type="button" class="btn btn-ghost btn-xs" data-perm="share.anlegen" data-extend="${s.id}">+24 Std.</button>` : ""}
        ${s.status !== "trash" ? `<button type="button" class="btn btn-ghost btn-xs" data-perm="share.anlegen" data-toggle-disabled="${s.id}">${s.disabled ? "Aktivieren" : "Deaktivieren"}</button>` : ""}
        ${s.status !== "trash" && s.kind === "send" && s.customerCentralId ? `<button type="button" class="btn btn-ghost btn-xs" data-perm="share.anlegen" data-portal-toggle="${s.id}">${s.portalVisible ? "Aus dem Kundenportal nehmen" : "Im Kundenportal anzeigen"}</button>` : ""}
        ${s.status !== "trash" ? `<button type="button" class="btn btn-ghost btn-xs" data-perm="share.anlegen" data-branding="${s.id}">Logo…</button>` : ""}
        ${
          s.status === "trash"
            ? `<button type="button" class="btn btn-ghost btn-xs" data-perm="share.anlegen" data-restore="${s.id}">Wiederherstellen</button>
               <button type="button" class="btn btn-danger btn-xs" data-perm="share.loeschen" data-purge="${s.id}">Endgültig löschen</button>`
            : `<button type="button" class="btn btn-danger btn-xs" data-perm="share.loeschen" data-revoke="${s.id}">In Papierkorb</button>`
        }
      </div>
      <input type="file" id="branding-input-${s.id}" class="sr-only" accept="image/png,image/jpeg,image/gif,image/webp">
    </div>`;
}

// Getippter Kundenname -> central_id, exakt wie know's Composer (public/app.js dort): nur bei
// exaktem Treffer in der Vorschlagsliste wird die central_id mitgeschickt, sonst bleibt der Name
// reiner Freitext (kein central_id) -- ein halb getippter Name soll nie den falschen Kunden treffen.
function currentAssignmentOptions() {
  const customerName = document.getElementById("opt-customer")?.value.trim() || "";
  const matched = knownCustomers.find((c) => c.name === customerName);
  const ticketNumber = document.getElementById("opt-ticket-number")?.value.trim() || "";
  const ticketUrl = document.getElementById("opt-ticket-url")?.value.trim() || "";
  return {
    customer: customerName ? { centralId: matched ? matched.id : null, name: customerName } : null,
    ticket: ticketNumber ? { number: ticketNumber, url: ticketUrl } : null,
  };
}

function currentQueueOptions() {
  const title = document.getElementById("opt-title")?.value.trim() || "";
  const message = document.getElementById("opt-message")?.value.trim() || "";
  const ttl = document.getElementById("opt-ttl")?.value || "24h";
  const password = document.getElementById("opt-password")?.value || "";
  const notifyOnDownload = document.getElementById("opt-notify-download")?.checked || false;
  const assignment = currentAssignmentOptions();
  if (createKind === "send") {
    // P9 portal-eins: der Server prüft verbindlich (nur mit Kunde aus dem Kundenstamm).
    const portalVisible = document.getElementById("opt-portal")?.checked || false;
    return { kind: "send", title, message, ttl, password, maxDownloads: document.getElementById("opt-max-downloads")?.value || null, notifyOnDownload, portalVisible, ...assignment };
  }
  return { kind: "request", title, message, ttl, password, maxFiles: document.getElementById("opt-max-files")?.value || null, notifyOnUpload: notifyOnDownload, ...assignment };
}

function render() {
  view.innerHTML = `
    <div class="view-header"><div><h1>Dateiversand</h1><p>Dateien senden oder anfordern, Link erhalten, an Kunden schicken statt E-Mail-Anhang.</p></div></div>
    ${createTabsHtml()}
    <div class="card">
      ${renderCreatePanel()}
    </div>
    <div class="list-header">
      <h2 class="list-heading-flat">Freigaben</h2>
      <p class="muted" id="storage-line"></p>
    </div>
    <div class="list-toolbar">
      <div class="list-toolbar-filters">${tabsHtml()}</div>
      <div class="list-toolbar-search"><input type="search" id="search-input" placeholder="Suchen…" aria-label="Freigaben durchsuchen" value="${escapeHtml(filters.q)}"></div>
    </div>
    <div class="card">
      ${
        filters.customer || filters.ticket || filters.share
          ? `<p class="muted">Gefiltert: ${filters.share ? "eine Freigabe (aus Heute/Posteingang/Suche)" : filters.customer ? `Kunde ${escapeHtml(filters.customerName || filters.customer)}` : `Ticket ${escapeHtml(filters.ticket)}`} <button type="button" class="btn btn-ghost btn-xs" id="clear-filter-btn">Filter aufheben</button></p>`
          : ""
      }
      <div id="share-list" class="loading-state" role="status" aria-busy="true">
        <div class="skeleton-line" style="width:40%"></div>
        <div class="skeleton-block"></div>
      </div>
    </div>
  `;
  wirePasswordFields(view);
  wireCreateTabs();
  wireFilterTabs();
  wireCreateForm();
  wireFilterBanner();
  loadCustomers();
  if (handoff) window.stackHandoff.showNotice(handoff.from, document.getElementById("create-panel"));
  document.getElementById("search-input").addEventListener("input", (ev) => {
    filters.q = ev.target.value;
    clearTimeout(window.__shareSearchDebounce);
    window.__shareSearchDebounce = setTimeout(loadShares, 250);
  });
  loadShares().catch((e) => {
    document.getElementById("share-list").innerHTML = `<p class="field-error">${escapeHtml(e.message)}</p>`;
  });
}

// Filterbanner (Ausbau-Runde 2026-09-24 "Rückverweise"): sichtbar nur, wenn die Seite mit
// ?customer= oder ?ticket= aufgerufen wurde (Kundenstamm-Kachel bzw. Ticketakte). "Filter
// aufheben" entfernt die Query-Parameter aus der Adresse, kein Neuladen der Seite nötig.
function wireFilterBanner() {
  const btn = document.getElementById("clear-filter-btn");
  if (!btn) return;
  btn.addEventListener("click", () => {
    filters.customer = "";
    filters.customerName = "";
    filters.ticket = "";
    filters.share = "";
    history.replaceState(null, "", location.pathname);
    render();
  });
}

// wireTablist only adds keyboard/focus behavior — it deliberately never touches aria-selected or
// the active class itself (see shared/tablist.js), on the assumption that the caller's onActivate
// re-renders the tablist markup too. Replacing only the panel below it (as an earlier version of
// this code did) left the tab buttons permanently showing "send" as selected even after switching
// to "request": found live in the browser, aria-selected and the roving tabindex both stayed
// wrong. Fixed by re-rendering the tablist's own outerHTML on every activation and re-wiring it.
function wireCreateTabs() {
  const tablist = view.querySelector('[aria-label="Art der Freigabe"]');
  wireTablist(tablist, (tab) => {
    createKind = tab.dataset.kind;
    tablist.outerHTML = createTabsHtml();
    document.getElementById("create-panel").outerHTML = renderCreatePanel();
    wirePasswordFields(view);
    wireCreateForm();
    wireCreateTabs();
    loadCustomers();
    document.getElementById(tab.id)?.focus();
  });
}
function wireFilterTabs() {
  const tablist = view.querySelector('[aria-label="Freigaben filtern"]');
  wireTablist(tablist, (tab) => {
    filters.status = tab.dataset.status;
    tablist.outerHTML = tabsHtml();
    document.getElementById("share-list").innerHTML = `<div class="loading-state" role="status" aria-busy="true"><div class="skeleton-line" style="width:40%"></div></div>`;
    wireFilterTabs();
    loadShares();
    document.getElementById(tab.id)?.focus();
  });
}

// Datei auf die noch gesperrte Ablage gezogen (Freigabe noch nicht erstellt): der Browser würde die
// Datei sonst selbst öffnen und die Seite samt Formular verlassen. Abfangen und sagen, was fehlt.
function guardDisabledDropZone() {
  const panel = document.getElementById("send-files-panel");
  const zone = panel && panel.querySelector("#drop-zone");
  if (!zone) return;
  const locked = () => panel.classList.contains("is-disabled");
  zone.addEventListener("dragover", (ev) => { if (locked()) ev.preventDefault(); });
  zone.addEventListener("drop", (ev) => {
    if (!locked()) return;
    ev.preventDefault();
    const hint = document.getElementById("send-files-hint");
    if (hint) hint.textContent = "Erst Freigabe erstellen — danach die Dateien hierher ziehen.";
    if (window.stackDialog) window.stackDialog.warn("Erst Freigabe erstellen, dann Dateien hochladen.");
  });
}

function wireCreateForm() {
  guardDisabledDropZone();
  // Die Optionen stehen seit dem Formular-Raster in einem <form>: Enter darf die Seite nie neu laden.
  document.getElementById("create-options-form")?.addEventListener("submit", (e) => e.preventDefault());
  document.getElementById("create-share-btn").addEventListener("click", async () => {
    const btn = document.getElementById("create-share-btn");
    const resultEl = document.getElementById("create-result");
    btn.disabled = true;
    resultEl.innerHTML = "";
    try {
      const opts = currentQueueOptions();
      // Durchklick 2026-12-08: ein leeres Formular legte still eine namenlose Freigabe an.
      if (!opts.title) {
        // Meldung direkt am Feld: am Formularende lag sie auf dem Handy außerhalb der Sicht.
        const titleInput = document.getElementById("opt-title");
        if (!titleInput) {
          resultEl.innerHTML = `<p class="field-error" role="alert">„Titel“ fehlt.</p>`;
          return;
        }
        let line = titleInput.parentElement.querySelector("[data-title-missing]");
        if (!line) {
          line = document.createElement("p");
          line.className = "field-error";
          line.setAttribute("role", "alert");
          line.dataset.titleMissing = "";
          line.textContent = "„Titel“ fehlt.";
          titleInput.insertAdjacentElement("afterend", line);
        }
        titleInput.setAttribute("aria-invalid", "true");
        titleInput.focus();
        titleInput.addEventListener("input", () => { line.remove(); titleInput.removeAttribute("aria-invalid"); }, { once: true });
        return;
      }
      const created = await apiFetch("/api/shares", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(opts) });
      resultEl.innerHTML = `<div class="share-result"><p class="muted">${created.kind === "send" ? "Freigabe erstellt" : "Anfrage erstellt"}:</p>
        <div class="share-link-row"><input type="text" readonly value="${escapeHtml(created.url)}" id="new-link-input"><button type="button" class="btn btn-primary" id="copy-new-link-btn">Kopieren</button></div></div>`;
      document.getElementById("copy-new-link-btn").addEventListener("click", async () => {
        await navigator.clipboard.writeText(document.getElementById("new-link-input").value);
      });
      if (created.kind === "send") {
        const panel = document.getElementById("send-files-panel");
        panel.classList.remove("is-disabled");
        panel.dataset.shareId = created.id;
        const fileInput = panel.querySelector("#file-input");
        fileInput.disabled = false;
        document.getElementById("send-files-hint")?.remove();
        wireFileQueue(fileInput, panel.querySelector("#drop-zone"), panel.querySelector("#upload-queue"), created.id, panel.querySelector("#upload-announce"));
      }
      // Eingaben leeren: ein zweiter Klick legt sonst dieselbe Freigabe noch einmal an.
      document.getElementById("create-options-form")?.reset();
      loadShares();
    } catch (e) {
      resultEl.innerHTML = `<p class="field-error">${escapeHtml(e.message)}</p>`;
    } finally {
      btn.disabled = false;
    }
  });
}

function renderQueueHtml(fileQueue) {
  return fileQueue
    .map(
      (item, i) => `
    <div class="queue-item" data-i="${i}">
      <div>${escapeHtml(item.file.name)} <span class="muted">(${formatSize(item.file.size)})</span></div>
      <div class="progress-bar"><div class="progress-bar-fill" style="width:${item.pct || 0}%"></div></div>
      <div class="muted" data-role="status">${item.status || "wartet"}</div>
    </div>`
    )
    .join("");
}

function wireFileQueue(fileInput, dropZone, queueEl, shareId, announceEl) {
  const localQueue = [];
  const maxSize = me.limits && me.limits.maxFileSizeBytes;
  function addFiles(list) {
    for (const f of list) {
      const tooBig = maxSize && f.size > maxSize;
      localQueue.push({ file: f, pct: 0, status: tooBig ? `zu groß (max. ${formatSize(maxSize)})` : "wartet", skip: tooBig });
    }
    queueEl.innerHTML = renderQueueHtml(localQueue);
    if (announceEl) announceEl.textContent = `${plural(list.length, "Datei", "Dateien")} zur Warteschlange hinzugefügt.`;
    runQueue();
  }
  fileInput.addEventListener("change", () => fileInput.files.length && addFiles(fileInput.files));
  dropZone.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (ev) => {
    ev.preventDefault();
    dropZone.classList.remove("drag-over");
    if (ev.dataTransfer.files.length) addFiles(ev.dataTransfer.files);
  });
  let running = false;
  async function runQueue() {
    if (running) return;
    running = true;
    for (const item of localQueue) {
      if (item.status === "fertig" || item.skip) continue;
      item.status = "läuft…";
      queueEl.innerHTML = renderQueueHtml(localQueue);
      try {
        await uploadFileChunked(item.file, {
          initUrl: `/api/shares/${shareId}/uploads`,
          chunkUrl: (id) => `/api/shares/${shareId}/uploads/${id}`,
          completeUrl: (id) => `/api/shares/${shareId}/uploads/${id}/complete`,
          onProgress: ({ loaded, total, bytesPerSec }) => {
            item.pct = Math.round((loaded / total) * 100);
            const row = queueEl.querySelector(`[data-i="${localQueue.indexOf(item)}"]`);
            if (row) {
              row.querySelector(".progress-bar-fill").style.width = item.pct + "%";
              const speed = formatSpeed(bytesPerSec);
              const eta = formatEta(loaded, total, bytesPerSec);
              row.querySelector('[data-role="status"]').textContent = `${item.pct}%${speed ? " · " + speed : ""}${eta ? " · " + eta : ""}`;
            }
          },
        });
        item.status = "fertig";
      } catch (e) {
        item.status = "Fehler: " + e.message;
      }
      queueEl.innerHTML = renderQueueHtml(localQueue);
    }
    running = false;
    loadShares();
  }
}

function wireListEvents(el) {
  el.querySelectorAll("[data-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.toggle;
      if (expanded.has(id)) expanded.delete(id);
      else expanded.add(id);
      renderList();
    });
  });
  el.querySelectorAll("[data-copy-link]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(document.getElementById(`link-${btn.dataset.copyLink}`).value);
      const orig = btn.textContent;
      btn.textContent = "Kopiert!";
      setTimeout(() => (btn.textContent = orig), 1200);
    });
  });
  // A7-Audit ("Sicherheitsnetz in der Liste"): jede Listen-Aktion lief bisher als nacktes
  // `await apiFetch(...)` ohne try/catch — ein 403/500 wurde zur unbehandelten Ablehnung, die
  // Zeile blieb einfach stehen, ohne dass der Nutzer je erfuhr, dass nichts passiert ist. Eine
  // zentrale Hülle fängt das jetzt für alle Aktionen unten; Purge, Datei löschen und Sperren
  // fragen zusätzlich per stackDialog.confirm nach, weil sie destruktiv bzw. für den Empfänger
  // sofort wirksam sind.
  async function runShareAction(action) {
    try {
      await action();
      await loadShares();
    } catch (err) {
      stackDialog.error(err.message || "Aktion fehlgeschlagen.");
    }
  }

  el.querySelectorAll("[data-revoke]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const confirmed = await stackDialog.confirm(
        "Diese Freigabe in den Papierkorb legen? Der Freigabelink ist sofort ungültig, Empfänger können nichts mehr abrufen. Aus dem Papierkorb kannst du sie wiederherstellen.",
        { title: "In den Papierkorb", confirmLabel: "In den Papierkorb" }
      );
      if (!confirmed) return;
      runShareAction(() => apiFetch(`/api/shares/${btn.dataset.revoke}`, { method: "DELETE" }));
    })
  );
  el.querySelectorAll("[data-restore]").forEach((btn) =>
    btn.addEventListener("click", () =>
      runShareAction(() => apiFetch(`/api/shares/${btn.dataset.restore}/restore`, { method: "POST" }))
    )
  );
  el.querySelectorAll("[data-purge]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const confirmed = await stackDialog.confirm(
        "Diese Freigabe endgültig löschen? Die Dateien werden sofort entfernt — das lässt sich nicht rückgängig machen.",
        { title: "Endgültig löschen", confirmLabel: "Endgültig löschen" }
      );
      if (!confirmed) return;
      runShareAction(() => apiFetch(`/api/shares/${btn.dataset.purge}/purge`, { method: "DELETE" }));
    })
  );
  el.querySelectorAll("[data-extend]").forEach((btn) =>
    btn.addEventListener("click", () =>
      runShareAction(() =>
        apiFetch(`/api/shares/${btn.dataset.extend}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ extendHours: 24 }) })
      )
    )
  );
  // P9 portal-eins: Sichtbarkeit im Kundenportal für den zugeordneten Kunden umschalten.
  el.querySelectorAll("[data-portal-toggle]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const s = shares.find((x) => x.id === btn.dataset.portalToggle);
      if (!s.portalVisible) {
        const confirmed = await stackDialog.confirm(
          `Diese Freigabe im Kundenportal für „${s.customerName || "den Kunden"}“ anzeigen? Alle Ansprechpartner mit Portalzugang können sie dort herunterladen, solange sie gültig ist.`,
          { title: "Kundenportal", confirmLabel: "Anzeigen" }
        );
        if (!confirmed) return;
      }
      runShareAction(() =>
        apiFetch(`/api/shares/${btn.dataset.portalToggle}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ portalVisible: !s.portalVisible }) })
      );
    })
  );
  el.querySelectorAll("[data-toggle-disabled]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const s = shares.find((x) => x.id === btn.dataset.toggleDisabled);
      if (!s.disabled) {
        const confirmed = await stackDialog.confirm(
          "Diese Freigabe deaktivieren? Der Link funktioniert dann nicht mehr, bis sie wieder aktiviert wird.",
          { title: "Deaktivieren", confirmLabel: "Deaktivieren" }
        );
        if (!confirmed) return;
      }
      runShareAction(() =>
        apiFetch(`/api/shares/${btn.dataset.toggleDisabled}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ disabled: !s.disabled }) })
      );
    })
  );
  el.querySelectorAll("[data-delete-file]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const confirmed = await stackDialog.confirm("Diese Datei wirklich löschen? Sie wird sofort entfernt.", { title: "Datei löschen", confirmLabel: "Löschen" });
      if (!confirmed) return;
      const card = btn.closest(".share-item");
      runShareAction(() => apiFetch(`/api/shares/${card.dataset.id}/files/${btn.dataset.deleteFile}`, { method: "DELETE" }));
    })
  );
  // Herunterladen markiert die Datei serverseitig als gesehen; die Liste kurz danach neu laden.
  el.querySelectorAll("[data-download]").forEach((a) => a.addEventListener("click", () => setTimeout(() => loadShares().catch(() => {}), 1500)));
  el.querySelectorAll("[data-mark-seen]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const card = btn.closest(".share-item");
      return runShareAction(() => apiFetch(`/api/shares/${card.dataset.id}/files/${btn.dataset.markSeen}/seen`, { method: "POST" }));
    })
  );
  el.querySelectorAll("[data-branding]").forEach((btn) =>
    btn.addEventListener("click", () => document.getElementById(`branding-input-${btn.dataset.branding}`).click())
  );
  el.querySelectorAll('[id^="branding-input-"]').forEach((input) => {
    input.addEventListener("change", async () => {
      if (!input.files[0]) return;
      const id = input.id.replace("branding-input-", "");
      const fd = new FormData();
      fd.append("logo", input.files[0]);
      try {
        await apiFetch(`/api/shares/${id}/branding`, { method: "POST", body: fd });
      } catch (e) {
        stackDialog.error(e.message);
      }
    });
  });
  el.querySelectorAll('[id^="add-file-input-"]').forEach((input) => {
    const shareId = input.id.replace("add-file-input-", "");
    const dropZone = input.closest("label");
    const queueEl = document.getElementById(`add-queue-${shareId}`);
    wireFileQueue(input, dropZone, queueEl, shareId, null);
  });
}

loadMe()
  .then(render)
  .catch(() => render());
