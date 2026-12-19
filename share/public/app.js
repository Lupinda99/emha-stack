const view = document.getElementById("view");
// Ladewort der Startansicht (im HTML leer, das Wort kommt aus der gemeinsamen Konstante).
const bootLoading = document.getElementById("boot-loading");
if (bootLoading) bootLoading.textContent = stackText.LOADING;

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
  let res;
  try {
    res = await fetch(url, opts);
  } catch (e) {
    throw new Error(friendlyFetchError(e));
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw friendlyFetchError.httpError(res, body);
  }
  if (res.status === 204) return null;
  return res.json();
}

// --- Passwort-Feld: maskiert + Auge + Kopieren (Standard fuer Zugangsdaten im ganzen Stack) -----
// Aufdecken und Kopieren laufen ueber stackReveal/stackCopy (shared/copy.js): aria-pressed, Ansage,
// nach 30 s und beim Tab-Wechsel wieder maskiert.
// hint: Bedeutung des Felds (z. B. was „leer“ heißt) als Hinweis mit aria-describedby, nie im Platzhalter (AX-02).
function passwordFieldHtml(id, placeholder, hint) {
  return `
    <div class="input-with-actions">
      <input type="password" id="${id}"${placeholder ? ` placeholder="${escapeHtml(placeholder)}"` : ""}${hint ? ` aria-describedby="${id}-hint"` : ""} autocomplete="new-password">
      <button type="button" class="btn-icon pw-toggle" data-for="${id}" aria-label="Passwort anzeigen" title="Anzeigen">${stackIcon("eye")}</button>
      <button type="button" class="btn-icon pw-copy" data-for="${id}" aria-label="Passwort kopieren" title="Kopieren">${stackIcon("copy")}</button>
    </div>${hint ? `<span class="hint" id="${id}-hint">${escapeHtml(hint)}</span>` : ""}`;
}
function wirePasswordFields(root) {
  root.querySelectorAll(".pw-toggle").forEach((btn) => {
    stackReveal(btn, document.getElementById(btn.dataset.for));
  });
  root.querySelectorAll(".pw-copy").forEach((btn) => {
    btn.addEventListener("click", () => stackCopy(btn, () => document.getElementById(btn.dataset.for).value, { announce: "Passwort kopiert" }));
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

// Kundenfeld folgt dem Kundenchip der Kopfzeile (Design-Welle 5, WZ-07): ein Wechsel in der Kopfzeile ändert das Feld „Kunde“
// des Formulars sofort, ohne Neuladen. Eine Vorbelegung aus Übergabe/Adresse bleibt, solange kein Chip gewählt ist;
// wird der Chip geleert, räumt nur das Feld auf, das er selbst gefüllt hat.
let chipCustomerName = "";
function followShellCustomer(c) {
  const next = c && c.id ? { id: String(c.id), name: c.name || "" } : null;
  const field = document.getElementById("opt-customer");
  if (next) {
    prefill.customerCentralId = next.id;
    prefill.customerName = next.name;
    chipCustomerName = next.name;
  } else if (chipCustomerName && prefill.customerName === chipCustomerName) {
    prefill.customerCentralId = "";
    prefill.customerName = "";
    chipCustomerName = "";
  } else {
    chipCustomerName = "";
  }
  if (field) field.value = prefill.customerName;
}
document.addEventListener("stack:customer", (ev) => followShellCustomer(ev.detail));
if (!prefill.customerName && !prefill.customerCentralId && window.stackShell && window.stackShell.customer) followShellCustomer(window.stackShell.customer);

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
// Gefahrenfarbe (Zustandsleiter st-crit); abgelaufen/deaktiviert bleiben ohne Modifikator (--neutral, die
// Vorgabe von .badge selbst).
function statusBadgeClass(s) {
  return { active: "badge-info", trash: "st-crit" }[s] || "";
}

function tabsHtml() {
  const tabs = [
    { key: "", label: "Alle" },
    { key: "active", label: "Aktiv" },
    { key: "expired", label: "Abgelaufen" },
    { key: "trash", label: "Papierkorb" },
  ];
  return `
    <div class="tabs is-pills" role="tablist" aria-label="Freigaben filtern" id="filter-tabs">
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
    { key: "send", label: "Dateien senden", hash: "senden" },
    { key: "request", label: "Datei-Anfrage erstellen", hash: "anfrage" },
  ];
  return `
    <div class="tabs" role="tablist" aria-label="Art der Freigabe" id="create-tabs">
      ${tabs
        .map(
          (t) => `<button type="button" role="tab" id="create-tab-${t.key}" aria-selected="${createKind === t.key}" aria-controls="create-panel"
            class="tab-btn ${createKind === t.key ? "active" : ""}" data-kind="${t.key}" data-hash="${t.hash}">${t.label}</button>`
        )
        .join("")}
    </div>`;
}

// Ablage zuerst (WZ-01): Dateien werden schon vor dem Anlegen angenommen und mit „Freigabe erstellen“
// hochgeladen. `staged` hält die gewählten Dateien, `lastCreate` den Stand der zuletzt angelegten Freigabe
// (Link, Dateizeilen, Fortschritt) — beides außerhalb des Markups, damit ein Wechsel des Reiters mitten im
// Hochladen weder Dateien noch Fortschritt verliert.
function renderCreatePanel() {
  const isSend = createKind === "send";
  // Die Zuordnung (Kunde/Ticket) kommt oft vorbelegt (Sprung aus tickets, Übergabe): dann steht der Bereich offen.
  const moreOpen = !!(prefill.customerName || prefill.customerCentralId || prefill.ticketNumber);
  return `
    <div id="create-panel" role="tabpanel">
      <div class="tool-input">
        ${
          isSend
            ? `<div class="create-files">
                <label for="file-input" id="drop-zone" class="drop-zone">
                  <span>Dateien hierher ziehen oder <span class="text-link">zum Hochladen auswählen</span></span>
                  <input type="file" id="file-input" class="sr-only" multiple aria-label="Datei hierher ziehen oder zum Hochladen auswählen">
                </label>
                <ul class="file-queue" id="upload-queue" aria-label="Ausgewählte Dateien"></ul>
                <p class="hint" id="upload-summary" hidden></p>
                <p id="upload-announce" class="sr-only" role="status" aria-live="polite"></p>
              </div>`
            : ""
        }
        <form id="create-options-form" class="form-grid" novalidate>
          <div class="field">
            <label for="opt-title" class="label">${isSend ? "Titel" : "Titel der Anfrage"}</label>
            <input type="text" id="opt-title" required value="${escapeHtml(prefill.title)}" placeholder="${isSend ? "z. B. Rechnung September" : "z. B. Bitte Logs hochladen"}">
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
          <!-- Die Ticket-URL setzt nur der Sprung aus dem Service Desk („Datei sicher teilen“); von Hand reicht die Nummer. -->
          <input type="hidden" id="opt-ticket-url" value="${escapeHtml(prefill.ticketUrl)}">
          <details class="fold" id="create-more"${moreOpen ? " open" : ""}>
            <summary>Passwort, Zuordnung und Benachrichtigung</summary>
            <div class="fold-body form-grid">
              <div class="field">
                <label for="opt-password" class="label">Passwortschutz <span class="muted">(optional)</span></label>
                ${passwordFieldHtml("opt-password", "", "Leer lassen: der Link funktioniert ohne Passwort.")}
              </div>
              <p class="label">Zuordnung <span class="muted">(optional)</span></p>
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
              ${
                isSend
                  ? `<label class="switch-line"><input type="checkbox" role="switch" id="opt-portal"> Im Kundenportal anzeigen für den gewählten Kunden</label>
                     <p class="hint">Die Ansprechpartner des Kunden sehen die Freigabe dann zusätzlich im Kundenportal (Bereich „Dateien“, in der Kundenakte einzuschalten) und laden sie dort ohne Link herunter. Nur mit einem Kunden aus der Vorschlagsliste.</p>`
                  : ""
              }
              ${
                me.smtpConfigured
                  ? `<label class="check"><input type="checkbox" id="opt-notify-download"> Per E-Mail benachrichtigen${isSend ? ", wenn heruntergeladen wird" : ", wenn eine Datei eingeht"}</label>`
                  : ""
              }
            </div>
          </details>
        </form>
        <button type="button" class="btn btn-primary" id="create-share-btn" data-perm="share.anlegen">${isSend ? "Freigabe erstellen" : "Anfrage erstellen"}</button>
      </div>
      <section class="tool-result" id="create-result" hidden></section>
    </div>`;
}

function renderList() {
  const el = document.getElementById("share-list");
  const storageEl = document.getElementById("storage-line");
  if (storageEl) storageEl.textContent = `${formatSize(storageInfo.usedBytes)} von ${formatSize(storageInfo.maxBytes)} belegt`;
  if (!el) return;
  // Das Gerüst der Ladeanzeige trägt aria-busy und role="status": mit der Liste (oder dem Leerzustand) ist das Laden vorbei,
  // sonst bleibt der Bereich für Vorlesegeräte dauerhaft „beschäftigt“ und jede Karte würde als Statusmeldung vorgelesen.
  el.removeAttribute("aria-busy");
  el.removeAttribute("role");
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
              ? `<div class="muted">${[s.customerName ? `Kunde: ${escapeHtml(s.customerName)}` : "", s.ticketNumber ? `Ticket <span class="ident">${escapeHtml(s.ticketNumber)}</span>` : ""].filter(Boolean).join(" · ")}</div>`
              : ""
          }
        </div>
        <div class="share-item-badges">${badges}</div>
      </button>
      ${isOpen ? renderShareDetail(s) : ""}
    </div>`;
}

const ICON_LOCK = stackIcon("lock", 12);
const ICON_TRASH = stackIcon("trash", 14);

const ICON_DOWNLOAD = stackIcon("download", 14);
const ICON_MORE = stackIcon("more", 14);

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

// Selteneres je Freigabe im „⋯“-Menü (shared/more-menu.js): sichtbar bleiben nur die häufigen Handgriffe
// (+24 Std., Deaktivieren, im Papierkorb Wiederherstellen); Gefährliches steht als roter, letzter Eintrag.
// Die Knöpfe behalten ihre data-Attribute: die Handler in wireListEvents hängen daran.
function shareMoreMenuHtml(s) {
  const items = [];
  if (s.status !== "trash" && s.kind === "send" && s.customerCentralId) {
    items.push(`<button type="button" class="menu-item" role="menuitem" data-perm="share.anlegen" data-portal-toggle="${s.id}">${s.portalVisible ? "Aus dem Kundenportal nehmen" : "Im Kundenportal anzeigen"}</button>`);
  }
  if (s.status !== "trash") items.push(`<button type="button" class="menu-item" role="menuitem" data-perm="share.anlegen" data-branding="${s.id}">Logo…</button>`);
  if (items.length) items.push('<div class="menu-sep" role="separator"></div>');
  items.push(
    s.status === "trash"
      ? `<button type="button" class="menu-item is-danger" role="menuitem" data-perm="share.loeschen" data-purge="${s.id}">Endgültig löschen</button>`
      : `<button type="button" class="menu-item is-danger" role="menuitem" data-perm="share.loeschen" data-revoke="${s.id}">In Papierkorb</button>`
  );
  return `<div class="more-menu">
      <button type="button" class="btn btn-ghost btn-xs" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="share-more-${s.id}">${ICON_MORE} Mehr</button>
      <div class="menu more-menu-list" id="share-more-${s.id}" role="menu" aria-label="Weitere Aktionen" hidden>${items.join("")}</div>
    </div>`;
}

function renderShareDetail(s) {
  const filesHtml = s.files
    .map(
      (f) => `
    <div class="file-row-manage" data-file-id="${f.id}">
      <span class="file-row-name">${!f.seen ? '<span class="new-dot" aria-hidden="true"></span>' : ""}${escapeHtml(f.filename)} <span class="muted">(${formatSize(f.size)})</span>${f.uploaderName ? ` · von ${escapeHtml(f.uploaderName)}` : ""}</span>
      <span class="file-row-actions">
        <a class="btn-icon is-outlined is-touch" href="/api/shares/${s.id}/files/${f.id}" download data-download aria-label="${escapeHtml(f.filename)} herunterladen" title="Herunterladen">${ICON_DOWNLOAD}</a>
        ${
          s.canManage === false
            ? ""
            : `${!f.seen ? `<button type="button" class="btn btn-ghost btn-xs" data-perm="share.anlegen" data-mark-seen="${f.id}">Gesehen</button>` : ""}
        <button type="button" class="btn-icon is-outlined is-touch" data-perm="share.loeschen" data-delete-file="${f.id}" aria-label="Datei löschen">${ICON_TRASH}</button>`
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
          ? `<p class="muted">Ticket: <a href="${escapeHtml(s.ticketUrl)}" target="_blank" rel="noopener"><span class="ident">${escapeHtml(s.ticketNumber)}</span></a></p>`
          : s.ticketNumber
          ? `<p class="muted">Ticket: <span class="ident">${escapeHtml(s.ticketNumber)}</span></p>`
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
        ${s.status === "trash" ? `<button type="button" class="btn btn-ghost btn-xs" data-perm="share.anlegen" data-restore="${s.id}">Wiederherstellen</button>` : ""}
        ${shareMoreMenuHtml(s)}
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

// Tab-Titel je Reiter („Datei-Anfrage · Dateiversand · Marke“): die H1 bleibt der Werkzeugname.
function createViewTitle() {
  return createKind === "request" ? "Datei-Anfrage" : "Dateiversand";
}
function updateCreateTitle() {
  const h1 = view.querySelector(".view-header h1");
  if (h1) h1.setAttribute("data-view-title", createViewTitle());
  if (window.stackShell && window.stackShell.updateViewTitle) window.stackShell.updateViewTitle();
}

function render() {
  view.innerHTML = `
    <div class="view-header"><div><h1 data-view-title="${createViewTitle()}">Dateiversand</h1><p>Dateien senden oder anfordern, Link erhalten, an Kunden schicken statt E-Mail-Anhang.</p></div></div>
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
    const list = document.getElementById("share-list");
    list.removeAttribute("aria-busy");
    list.innerHTML = `<p class="field-error">${escapeHtml(e.message)}</p>`;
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
    history.replaceState(null, "", location.pathname + location.hash);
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
  // Adresse: #?modus=senden | anfrage (WZ-04). Aus der Adresse (Laden, Zurück) kein Fokus auf den Reiter.
  wireTablist(
    tablist,
    (tab, { source } = {}) => {
      createKind = tab.dataset.kind;
      updateCreateTitle();
      tablist.outerHTML = createTabsHtml();
      document.getElementById("create-panel").outerHTML = renderCreatePanel();
      wirePasswordFields(view);
      wireCreateForm();
      wireCreateTabs();
      loadCustomers();
      if (source !== "hash") document.getElementById(tab.id)?.focus();
    },
    { hash: { param: "modus" } }
  );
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

// --- Ablage zuerst, ein Knopf legt an und lädt hoch (WZ-01) ------------------------------------
// Der alte Ablauf hatte zwei Stufen: erst „Freigabe erstellen“, dann wurde die Ablage freigeschaltet. Die
// Reihenfolge ist jetzt nur im Browser anders (Dateien wählen, ein Klick: anlegen, dann je Datei hochladen);
// der Server prüft jede Datei wie bisher an der bestehenden Freigabe (Eigentümer, Größe, Speicher).
// Schlägt etwas nach dem Anlegen fehl, bleibt die Freigabe bestehen und der Fehler steht im Ergebnis
// (Datei für Datei, mit Zeichen und Wort) samt „Erneut hochladen“ — nie eine halbe Freigabe ohne Hinweis.
let staged = []; // gewählte Dateien, noch nicht hochgeladen
let lastCreate = null; // { id, kind, url, title, rows: [{ file, state, pct, speed, error }], running, noteText }
let creating = false;

window.addEventListener("beforeunload", (ev) => {
  if (lastCreate && lastCreate.running) {
    ev.preventDefault();
    ev.returnValue = "";
  }
});
// Eine Datei, die neben die Ablage fällt, würde der Browser selbst öffnen und die Seite verlassen.
function hasFiles(ev) {
  return !!(ev.dataTransfer && Array.from(ev.dataTransfer.types || []).includes("Files"));
}
document.addEventListener("dragover", (ev) => { if (hasFiles(ev)) ev.preventDefault(); });
document.addEventListener("drop", (ev) => { if (hasFiles(ev)) ev.preventDefault(); });

function maxFileSize() {
  return me.limits && me.limits.maxFileSizeBytes;
}
function isTooBig(file) {
  const max = maxFileSize();
  return !!(max && file.size > max);
}
function fileKey(f) {
  return `${f.name}|${f.size}|${f.lastModified}`;
}

function renderStaged() {
  const list = document.getElementById("upload-queue");
  if (!list) return;
  list.innerHTML = staged
    .map(
      (f, i) => `<li${isTooBig(f) ? ' class="st-crit"' : ""}>
        <span class="file-queue-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</span>
        <span class="file-queue-size">${isTooBig(f) ? `✕ zu groß (max. ${formatSize(maxFileSize())})` : formatSize(f.size)}</span>
        <button type="button" class="btn-icon is-outlined is-touch" data-remove-staged="${i}" aria-label="${escapeHtml(f.name)} aus der Auswahl entfernen" title="Entfernen">${stackIcon("close", 14)}</button>
      </li>`
    )
    .join("");
  const summary = document.getElementById("upload-summary");
  if (summary) {
    const total = staged.reduce((sum, f) => sum + f.size, 0);
    summary.textContent = staged.length ? `${plural(staged.length, "Datei", "Dateien")} · ${formatSize(total)} — werden beim Erstellen hochgeladen.` : "";
    summary.hidden = !staged.length;
  }
  list.querySelectorAll("[data-remove-staged]").forEach((btn) =>
    btn.addEventListener("click", () => {
      staged.splice(Number(btn.dataset.removeStaged), 1);
      renderStaged();
      document.getElementById("drop-zone")?.querySelector("input")?.focus();
    })
  );
}
function addStaged(files) {
  const known = new Set(staged.map(fileKey));
  let added = 0;
  for (const f of files) {
    if (known.has(fileKey(f))) continue;
    known.add(fileKey(f));
    staged.push(f);
    added++;
  }
  renderStaged();
  const announce = document.getElementById("upload-announce");
  if (announce && added) announce.textContent = `${plural(added, "Datei", "Dateien")} ausgewählt, insgesamt ${plural(staged.length, "Datei", "Dateien")}.`;
}

function wireDropTargets() {
  const panel = document.getElementById("create-panel");
  const zone = document.getElementById("drop-zone");
  const input = document.getElementById("file-input");
  // Die ganze Karte nimmt Dateien an, nicht nur die Fläche: wer daneben loslässt, soll nichts verlieren.
  panel.addEventListener("dragover", (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    if (zone) zone.classList.add("drag-over");
  });
  panel.addEventListener("dragleave", (ev) => {
    if (zone && !panel.contains(ev.relatedTarget)) zone.classList.remove("drag-over");
  });
  panel.addEventListener("drop", (ev) => {
    if (!hasFiles(ev)) return;
    ev.preventDefault();
    if (zone) zone.classList.remove("drag-over");
    if (createKind !== "send") {
      stackDialog.notice("Bei einer Datei-Anfrage lädt der Empfänger die Dateien hoch. Eigene Dateien gehören zu „Dateien senden“.");
      return;
    }
    addStaged(Array.from(ev.dataTransfer.files));
  });
  if (input) {
    input.addEventListener("change", () => {
      addStaged(Array.from(input.files));
      input.value = ""; // dieselbe Datei lässt sich nach dem Entfernen erneut wählen
    });
  }
  renderStaged();
}

// --- Ergebnis: Link, Dateizeilen, Fortschritt ---------------------------------------------------
function rowStatusText(r) {
  if (r.state === "fertig") return "✓ fertig";
  if (r.state === "fehler") return `✕ Fehler: ${r.error}`;
  if (r.state === "läuft") return `${r.pct}%${r.speed ? " · " + r.speed : ""}${r.eta ? " · " + r.eta : ""}`;
  return "wartet";
}
function resultNote(r) {
  const failed = r.rows.filter((x) => x.state === "fehler").length;
  if (r.running) {
    const at = r.rows.findIndex((x) => x.state === "läuft");
    return `Dateien werden hochgeladen (${at >= 0 ? at + 1 : r.rows.length} von ${r.rows.length}). Bitte diese Seite offen lassen — der Link ist erst danach vollständig.`;
  }
  if (failed) {
    return `✕ ${plural(failed, "Datei", "Dateien")} konnte${failed === 1 ? "" : "n"} nicht hochgeladen werden. Die Freigabe besteht bereits; Empfänger sehen nur die angekommenen Dateien. Erneut versuchen, oder die Freigabe unten in der Liste über „⋯“ in den Papierkorb legen.`;
  }
  if (r.rows.length) return `✓ ${plural(r.rows.length, "Datei", "Dateien")} hochgeladen. Der Link ist bereit.`;
  if (r.kind === "send") return "Die Freigabe hat noch keine Dateien. Dateien kannst du unten in der Liste über „Weitere Dateien hinzufügen“ ergänzen.";
  return "Wer den Link bekommt, kann dir Dateien schicken.";
}
function renderCreateResult() {
  const el = document.getElementById("create-result");
  if (!el) return;
  const r = lastCreate;
  if (!r) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  const failed = r.rows.some((x) => x.state === "fehler");
  el.hidden = false;
  el.innerHTML = `
    <div class="tool-result-head">
      <div class="tool-result-title"><h2>${r.kind === "send" ? "Freigabe erstellt" : "Anfrage erstellt"}</h2><span class="tool-result-sub">${escapeHtml(r.title)}</span></div>
      <div class="tool-result-actions"><button type="button" class="btn btn-primary" id="copy-new-link-btn"${r.running ? " disabled" : ""}>Link kopieren</button></div>
    </div>
    <div class="tool-result-body">
      <div class="share-link-row"><input type="text" readonly value="${escapeHtml(r.url)}" id="new-link-input" aria-label="Link der neuen ${r.kind === "send" ? "Freigabe" : "Anfrage"}"></div>
      <p class="hint" id="create-result-note" role="status">${escapeHtml(resultNote(r))}</p>
      ${
        r.rows.length
          ? `<ul class="tool-files" id="create-result-files">${r.rows
              .map(
                (row, i) => `<li class="tool-file${row.state === "fehler" ? " st-crit" : ""}" data-i="${i}">
                  <span class="tool-file-name">${escapeHtml(row.file.name)}</span>
                  <span class="tool-file-meta" data-role="status">${escapeHtml(rowStatusText(row))}</span>
                  ${row.state === "läuft" ? `<div class="progress-bar"><div class="progress-bar-fill"></div></div>` : ""}
                </li>`
              )
              .join("")}</ul>`
          : ""
      }
      ${failed && !r.running ? `<div class="actions"><button type="button" class="btn btn-secondary" id="retry-upload-btn" data-perm="share.anlegen">Fehlgeschlagene erneut hochladen</button></div>` : ""}
    </div>`;
  r.rows.forEach((row, i) => {
    const fill = el.querySelector(`[data-i="${i}"] .progress-bar-fill`);
    if (fill) fill.style.width = row.pct + "%";
  });
  const copyBtn = document.getElementById("copy-new-link-btn");
  copyBtn.addEventListener("click", () => stackCopy(copyBtn, () => document.getElementById("new-link-input").value, { announce: "Link kopiert" }));
  const retry = document.getElementById("retry-upload-btn");
  if (retry) retry.addEventListener("click", () => retryCreateUploads(r));
}

// „Erneut hochladen“ sperrt wie das Anlegen den Knopf „Freigabe erstellen“: sonst könnte während der Wiederholung
// eine zweite Freigabe angelegt werden, deren Ergebnis das laufende überdeckt (Fortschritt und Warnung beim
// Verlassen gingen verloren).
async function retryCreateUploads(r) {
  if (creating) return;
  creating = true;
  const btn = document.getElementById("create-share-btn");
  if (btn) btn.disabled = true;
  try {
    await runCreateUploads(r);
  } finally {
    finishCreating();
  }
}

// Ende von Anlegen bzw. Wiederholen: den Knopf neu suchen, ein Reiterwechsel kann ihn inzwischen ersetzt haben.
function finishCreating() {
  creating = false;
  const btn = document.getElementById("create-share-btn");
  if (btn) btn.disabled = false;
}

async function runCreateUploads(r) {
  r.running = true;
  r.rows.forEach((row) => { if (row.state === "fehler") { row.state = "wartet"; row.error = ""; row.pct = 0; } });
  renderCreateResult();
  for (const row of r.rows) {
    if (row.state === "fertig") continue;
    row.state = "läuft";
    row.pct = 0;
    row.speed = "";
    row.eta = "";
    renderCreateResult();
    try {
      await uploadFileChunked(row.file, {
        initUrl: `/api/shares/${r.id}/uploads`,
        chunkUrl: (id) => `/api/shares/${r.id}/uploads/${id}`,
        completeUrl: (id) => `/api/shares/${r.id}/uploads/${id}/complete`,
        onProgress: ({ loaded, total, bytesPerSec }) => {
          row.pct = Math.round((loaded / total) * 100);
          row.speed = formatSpeed(bytesPerSec);
          row.eta = formatEta(loaded, total, bytesPerSec); // Restzeit wie im alten Ablauf
          const el = document.getElementById("create-result");
          const li = el && el.querySelector(`.tool-file[data-i="${r.rows.indexOf(row)}"]`);
          if (li) {
            li.querySelector('[data-role="status"]').textContent = rowStatusText(row);
            const fill = li.querySelector(".progress-bar-fill");
            if (fill) fill.style.width = row.pct + "%";
          }
        },
      });
      row.state = "fertig";
    } catch (e) {
      row.state = "fehler";
      row.error = (e && e.message) || "Unbekannter Fehler.";
    }
  }
  r.running = false;
  if (lastCreate === r) renderCreateResult();
  loadShares().catch(() => {});
}

function wireCreateForm() {
  wireDropTargets();
  // Die Optionen stehen seit dem Formular-Raster in einem <form>: Enter darf die Seite nie neu laden.
  document.getElementById("create-options-form")?.addEventListener("submit", (e) => e.preventDefault());
  const btn = document.getElementById("create-share-btn");
  if (creating) btn.disabled = true;
  renderCreateResult();
  btn.addEventListener("click", createShare);
}

async function createShare() {
  if (creating) return;
  const btn = document.getElementById("create-share-btn");
  const panel = document.getElementById("create-panel");
  stackDialog.clearFieldError(panel);
  const opts = currentQueueOptions();
  // Durchklick 2026-12-08: ein leeres Formular legte still eine namenlose Freigabe an.
  // Meldung direkt am Feld (role=alert, aria-invalid, Fokus): am Formularende lag sie auf dem Handy
  // außerhalb der Sicht.
  if (!opts.title) {
    stackDialog.fieldError(panel, "„Titel“ fehlt.", document.getElementById("opt-title"));
    return;
  }
  const files = createKind === "send" ? staged.slice() : [];
  // Zu große Dateien VOR dem Anlegen abweisen: sonst entstünde eine Freigabe, die nie vollständig wird.
  const big = files.find(isTooBig);
  if (big) {
    stackDialog.fieldError(panel, `„${big.name}“ ist zu groß (höchstens ${formatSize(maxFileSize())}). Bitte aus der Auswahl entfernen.`, document.getElementById("file-input"));
    return;
  }
  creating = true;
  btn.disabled = true;
  let created;
  try {
    created = await apiFetch("/api/shares", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(opts) });
  } catch (e) {
    stackDialog.fieldError(panel, e.message);
    creating = false;
    btn.disabled = false;
    return;
  }
  // Ab hier gibt es die Freigabe. Eingaben leeren: ein zweiter Klick legt sonst dieselbe noch einmal an.
  // `creating` bleibt bis zum Ende des Hochladens gesetzt (der Knopf bleibt aus), damit nie zwei Freigaben
  // gleichzeitig hochladen und das Ergebnis der einen das der anderen überschreibt.
  lastCreate = { id: created.id, kind: created.kind, url: created.url, title: opts.title, running: false, rows: files.map((file) => ({ file, state: "wartet", pct: 0, speed: "", error: "" })) };
  staged = [];
  document.getElementById("create-options-form")?.reset();
  renderStaged();
  renderCreateResult();
  loadShares().catch(() => {});
  try {
    if (lastCreate.rows.length) await runCreateUploads(lastCreate);
  } finally {
    finishCreating();
  }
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
    btn.addEventListener("click", () => stackCopy(btn, () => document.getElementById(`link-${btn.dataset.copyLink}`).value, { announce: "Link kopiert" }));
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

// Unbekannte Adresse („#/gibtsnicht", altes Lesezeichen): Hinweis und Rückfall auf die Startansicht (RA-01)
// statt stumm die Startansicht unter der falschen Adresse. „#/?…" (Reiter in der Adresse) und Sprungmarken
// wie „#main" sind keine Ansichten.
function checkUnknownHash() {
  if (/^#\/[^?]/.test(location.hash) && window.stackShell && window.stackShell.unknownRoute) window.stackShell.unknownRoute({ home: "#/" });
}
window.addEventListener("hashchange", checkUnknownHash);
setTimeout(checkUnknownHash, 0);
