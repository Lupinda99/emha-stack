const view = document.getElementById("view");

// textContent/innerHTML escaped nur & < > und geschützte Leerzeichen — Anführungszeichen bleiben
// stehen. Die Formularfelder setzen Fremddaten aber in `value="…"`, wo ein `"` aus dem Attribut
// ausbräche; deshalb hier zusätzlich beide Anführungszeichen.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function fmtDateTime(ts) {
  return ts ? new Date(ts).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" }) : "—";
}
function fmtDay(ts) {
  return ts ? new Date(ts).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—";
}
// valid_until ist ein reines Datum (JJJJ-MM-TT) ohne Uhrzeit — nicht über Date() drehen, sonst
// rutscht es je nach Zeitzone einen Tag.
function fmtIsoDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "—";
}
// „Gültig bis“ als Zustand (E2), gleiche Regel wie lib/reminders.js: gültig bis Tagesende.
function validityInfo(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return { state: "missing" };
  const end = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1);
  const now = Date.now();
  if (end <= now) return { state: "expired" };
  const daysLeft = Math.ceil((end - now) / 86400000) - 1;
  return { state: daysLeft < 30 ? "expiring" : "ok", daysLeft };
}
function validityHtml(iso) {
  const v = validityInfo(iso);
  if (v.state === "expired") return ` <span class="status-fail">✕ abgelaufen</span>`;
  if (v.state === "expiring") return ` <span class="status-warn">! läuft ${v.daysLeft === 0 ? "heute" : `in ${v.daysLeft} ${v.daysLeft === 1 ? "Tag" : "Tagen"}`} ab</span>`;
  return "";
}
// Freigabestatus (E1) als Text mit Zeichen — nie nur Farbe.
function releaseStatusHtml(release) {
  if (!release || !release.released) return `<span class="status-warn">– noch nicht freigegeben</span>`;
  const label = release.latest ? release.latest.versionLabel : release.versionLabel;
  // Re-Audit R3 E-R1: Alt-Freigabe aus der Umstellung — hat niemand geprüft.
  if (release.legacy || (release.latest && release.latest.legacy)) {
    return `<span class="status-warn">! Version ${escapeHtml(label || "—")} übernommen, nicht geprüft — bitte einmal freigeben</span>`;
  }
  if (release.current) return `<span class="status-ok">✓ freigegeben (Version ${escapeHtml(label || "—")})</span>`;
  const n = release.changesSince;
  return `<span class="status-warn">! geändert seit Freigabe ${escapeHtml(label || "")}${n ? ` (${n} ${n === 1 ? "Änderung" : "Änderungen"})` : ""}</span>`;
}

function tsToInputDate(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function inputDateToTs(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0).getTime() : null;
}
function todayInputDate() {
  return tsToInputDate(Date.now());
}
function fmtHours(v) {
  if (v == null) return "—";
  return `${String(v).replace(".", ",")} h`;
}
// Mehrzeilige Felder: eine Zeile je Schritt. Eine vorhandene Nummerierung („1.“, „2)“) wird
// entfernt, weil die Liste sie selbst erzeugt — sonst stünde sie doppelt.
function lines(text) {
  return String(text || "")
    .split("\n")
    .map((l) => l.replace(/^\s*\d+[.)]\s*/, "").trim())
    .filter(Boolean);
}
function listHtml(text, tag = "ol") {
  const items = lines(text);
  if (items.length === 0) return `<p class="muted">—</p>`;
  return `<${tag}>${items.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</${tag}>`;
}

async function api(path, opts) {
  const res = await fetch(path, {
    method: opts?.method || "GET",
    headers: opts?.body ? { "content-type": "application/json" } : undefined,
    body: opts?.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Fehler (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// --- Icons (24er viewBox, stroke currentColor, wie in status) ---------------------------------
function icon(paths, size = 16) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}
const ICON_UP = icon('<polyline points="18 15 12 9 6 15"></polyline>');
const ICON_DOWN = icon('<polyline points="6 9 12 15 18 9"></polyline>');
const ICON_EDIT = icon('<path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"></path>');
const ICON_TRASH = icon('<polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>');
const ICON_PRINT = icon('<polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect>');
const ICON_CHECK = icon('<polyline points="20 6 9 17 4 12"></polyline>', 18);
const ICON_CROSS = icon('<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>', 18);
const ICON_PHONE = icon('<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"></path>', 24);
const ICON_BOOK = icon('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path>', 40);

// --- Konstanten vom Server ---------------------------------------------------------------------
let kinds = { systemKinds: ["Server", "Dienst", "Netz", "Cloud", "Telefonie", "Sonstiges"], criticalities: ["hoch", "mittel", "niedrig"], scenarioKinds: [], scenarioKindLabels: {}, standardScenarioKinds: [], brandName: "", customersSyncEnabled: false };
async function loadKinds() {
  if (kinds.scenarioKinds.length > 0) return kinds;
  try {
    kinds = await api("/api/kinds");
  } catch {
    // Fallback oben bleibt — das Formular ist dann trotzdem benutzbar.
  }
  return kinds;
}
const CRITICALITY_BADGE = { hoch: "badge-danger", mittel: "badge-warn", niedrig: "" };
function criticalityBadge(c) {
  return `<span class="badge ${CRITICALITY_BADGE[c] || ""}">${escapeHtml(c)}</span>`;
}
function scenarioKindLabel(kind) {
  return kinds.scenarioKindLabels[kind] || kind;
}
// Rückverweis (Auftrag Punkt 1): jeder aus doku übernommene Kontakt/System behält seinen Link.
function dokuSourceLinkHtml(row) {
  if (!row.source_url) return "";
  return `<br><a href="${escapeHtml(row.source_url)}" target="_blank" rel="noopener" class="muted" style="font-size:var(--fs-xs)">aus der Dokumentation ↗</a>`;
}

// --- Dialoge -----------------------------------------------------------------------------------
// Schließen geht immer über overlay.close(): Escape, Klick auf den Hintergrund, Abbrechen und
// erfolgreiches Speichern laufen durch dieselbe Stelle, damit der Fokus zuverlässig zum auslösenden
// Element zurückkehrt und ein wartendes confirmDialog() nie unaufgelöst hängen bleibt.
function openDialog(html, { wide = false, onClose } = {}) {
  const opener = document.activeElement;
  const overlay = document.createElement("div");
  overlay.className = "overlay";
  overlay.innerHTML = `<div class="dialog-card${wide ? " is-wide" : ""}" role="dialog" aria-modal="true">${html}</div>`;
  overlay.close = () => {
    if (!overlay.isConnected) return;
    overlay.remove();
    if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus();
    if (onClose) onClose();
  };
  overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.close(); });
  overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); overlay.close(); } });
  document.body.appendChild(overlay);
  const first = overlay.querySelector("input:not([type=hidden]), select, textarea, button");
  if (first) first.focus();
  return overlay;
}

// Never window.confirm()/alert() — those block the whole tab and don't match the app's look.
// Der Fokus liegt auf „Abbrechen“: Enter aus Versehen darf nichts löschen.
function confirmDialog(message, { confirmLabel = "Löschen" } = {}) {
  return new Promise((resolve) => {
    let result = false;
    const overlay = openDialog(
      `<h2>Bestätigen</h2>
      <p>${escapeHtml(message)}</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="confirm-no">Abbrechen</button>
        <button type="button" class="btn btn-danger" id="confirm-yes">${escapeHtml(confirmLabel)}</button>
      </div>`,
      { onClose: () => resolve(result) }
    );
    overlay.querySelector("#confirm-no").addEventListener("click", () => overlay.close());
    overlay.querySelector("#confirm-yes").addEventListener("click", () => { result = true; overlay.close(); });
    overlay.querySelector("#confirm-no").focus();
  });
}

function field(labelHtml, controlHtml, hint) {
  return `<div class="field">${labelHtml}${controlHtml}${hint ? `<span class="hint">${hint}</span>` : ""}</div>`;
}
function required(label) {
  return `${label} <span aria-hidden="true">*</span><span class="sr-only"> (Pflichtfeld)</span>`;
}

// Formular-Dialog: Enter speichert (submit), Escape bricht ab, Fehler als Text unter dem Formular.
function formDialog({ title, bodyHtml, wide = false, submitLabel = "Speichern", onSubmit }) {
  const overlay = openDialog(
    `<h2>${escapeHtml(title)}</h2>
     <form id="dlg-form" class="field-group" novalidate>
       ${bodyHtml}
       <p id="dlg-error" class="field-error" role="alert"></p>
       <div class="actions">
         <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
         <button type="submit" class="btn btn-primary">${escapeHtml(submitLabel)}</button>
       </div>
     </form>`,
    { wide }
  );
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.close());
  overlay.querySelector("#dlg-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const btn = overlay.querySelector('button[type="submit"]');
    btn.classList.add("is-busy");
    try {
      await onSubmit(overlay);
      overlay.close();
    } catch (err) {
      overlay.querySelector("#dlg-error").textContent = err.message;
      btn.classList.remove("is-busy");
    }
  });
  return overlay;
}
function val(overlay, id) {
  const el = overlay.querySelector("#" + id);
  return el ? el.value : "";
}

// --- Router ------------------------------------------------------------------------------------
// #/                          Kundenliste
// #/kunden/:id                Kundenansicht mit Reitern
// #/kunden/:id/karte[/dl]     Notfallkarte (A4, mit /dl DIN lang)
// #/kunden/:id/handbuch       Handbuch (Druck)
let activeTab = "kontakte";
let activeCustomerId = null;

function parseRoute() {
  const hash = location.hash.replace(/^#/, "") || "/";
  const [pathPart, queryPart] = hash.split("?");
  const m = /^\/kunden\/(\d+)(?:\/(karte|handbuch))?(?:\/(dl))?\/?$/.exec(pathPart);
  if (m) return { page: m[2] || "customer", id: Number(m[1]), format: m[3] || "a4" };
  // Console-Deep-Link (Z5, verbindliche Konvention): ?customer=<centralId> statt der lokalen ID —
  // neben #/kunden/:id, sowohl auf #/kunden als auch auf der Wurzel #/.
  const params = new URLSearchParams(queryPart || "");
  const uuid = params.get("customer");
  if (uuid && (pathPart === "/kunden" || pathPart === "/")) return { page: "customer-uuid", uuid };
  return { page: "list" };
}

// Schnelles Vor/Zurück im Verlauf startet mehrere route()-Aufrufe parallel; nur der jüngste darf
// am Ende noch in #view schreiben, sonst überholt eine ältere, langsamere Antwort die aktuelle.
let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  const r = parseRoute();
  view.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Lädt …</span><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
  try {
    await loadKinds();
    if (seq !== routeSeq) return;
    if (r.page === "list") await renderList();
    else if (r.page === "customer") await renderCustomer(r.id);
    else if (r.page === "karte") await renderCard(r.id, r.format);
    else if (r.page === "handbuch") await renderHandbook(r.id);
    else if (r.page === "customer-uuid") await renderCustomerByUuid(r.uuid);
  } catch (err) {
    if (seq !== routeSeq) return;
    if (err.status === 404) {
      const inTrash = err.message === "Kunde im Papierkorb";
      view.innerHTML = `<div class="empty-state">
        <h2>${inTrash ? "Kunde im Papierkorb" : "Kunde nicht gefunden"}</h2>
        <p>${inTrash ? "Der Kunde wurde im Kundenstamm gelöscht — seine Notfalldaten sind bis zur Wiederherstellung dort nicht mehr erreichbar." : "Der Eintrag existiert nicht mehr oder der Link ist veraltet."}</p>
        <a class="btn btn-primary" href="#/">Zur Kundenliste</a>
      </div>`;
      return;
    }
    view.innerHTML = `<p class="field-error" role="alert">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
}
window.addEventListener("hashchange", route);

// uuid → central_id → #/kunden/<lokal> (Z5). Ohne Treffer (Kunde noch nicht synchronisiert oder
// im Papierkorb) ein eigener Leerzustand statt eines generischen 404.
async function renderCustomerByUuid(uuid) {
  const { customers } = await api("/api/customers");
  const match = customers.find((c) => c.centralId === uuid && c.active !== false);
  if (!match) {
    view.innerHTML = `<div class="empty-state"><h2>Kunde nicht gefunden</h2><p>Der Kunde ist im Notfallhandbuch noch nicht bekannt oder liegt im Papierkorb.</p><a class="btn btn-primary" href="#/">Zur Kundenliste</a></div>`;
    return;
  }
  location.hash = `#/kunden/${match.id}`;
}

// --- Kundenliste -------------------------------------------------------------------------------
// Inaktive Kunden (im Kundenstamm deaktiviert) sind standardmäßig ausgeblendet — die Daten
// bleiben, nur die Liste zeigt sie nicht ungefragt. Ein Filter blendet sie bei Bedarf wieder ein.
let showInactive = false;

async function renderList() {
  const { customers } = await api("/api/customers");
  const hasInactive = customers.some((c) => !c.active);
  const visible = showInactive ? customers : customers.filter((c) => c.active);
  view.innerHTML = `
    <div class="view-header">
      <h1>Notfallhandbuch</h1>
      <div class="cluster">
        ${hasInactive ? `<label class="cluster" style="font-size:var(--fs-sm)"><input type="checkbox" id="show-inactive" ${showInactive ? "checked" : ""}> Inaktive anzeigen</label>` : ""}
        <button type="button" class="btn btn-primary" id="customer-new" data-perm="customers.anlegen emergency.bearbeiten">Kunde anlegen</button>
      </div>
    </div>
    ${
      visible.length === 0
        ? `<div class="empty-state" style="margin-top:var(--space-5)">
             <span class="icon">${ICON_BOOK}</span>
             <h2>${customers.length === 0 ? "Noch kein Kunde" : "Kein aktiver Kunde"}</h2>
             <p>Das Notfallhandbuch hält je Kunde fest, wer im Ernstfall in welcher Reihenfolge anzurufen ist, welche Systeme kritisch sind und wie sie wieder anlaufen, und was bei Ransomware, Stromausfall oder Internetausfall sofort zu tun ist. Daraus entstehen zwei Druckstücke: die einseitige Notfallkarte zum Aushängen und das mehrseitige Handbuch.</p>
             ${customers.length === 0 ? `<button type="button" class="btn btn-primary" id="customer-new-empty" data-perm="customers.anlegen emergency.bearbeiten">Ersten Kunden anlegen</button>` : ""}
           </div>`
        : `<ul class="customer-grid" style="margin-top:var(--space-5)">${visible.map(customerCardHtml).join("")}</ul>`
    }
  `;
  view.querySelectorAll("#customer-new, #customer-new-empty").forEach((btn) => btn.addEventListener("click", () => openCustomerDialog(null)));
  view.querySelector("#show-inactive")?.addEventListener("change", (e) => { showInactive = e.target.checked; renderList(); });
}

function customerNumberHtml(number) {
  return number ? `<span class="badge badge-info mono">${escapeHtml(number)}</span> ` : "";
}

// Ein Kunde im Papierkorb (active = false) ist über die Kundenliste nicht mehr in die App hinein
// verlinkt — GET /api/customers/:id würde 404 "Kunde im Papierkorb" liefern. Die Karte zeigt nur
// das Nötigste zum Wiedererkennen; Wiederherstellen geht ausschließlich im Kundenstamm.
function trashedCustomerCardHtml(c) {
  const centralLink = c.centralId ? `${window.stack.url("customers")}#/kunden/${encodeURIComponent(c.centralId)}` : null;
  return `<li>
    <div class="customer-card is-trashed">
      <h2>${customerNumberHtml(c.number)}${escapeHtml(c.name)}</h2>
      <span class="status-warn">! im Papierkorb</span>
      ${centralLink ? `<a class="btn btn-ghost" href="${centralLink}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a>` : ""}
    </div>
  </li>`;
}

function customerCardHtml(c) {
  if (!c.active) return trashedCustomerCardHtml(c);
  const pct = c.completeness.percent;
  const word = c.completeness.complete ? "vollständig" : "lückenhaft";
  return `<li>
    <a class="customer-card" href="#/kunden/${c.id}">
      <h2>${customerNumberHtml(c.number)}${escapeHtml(c.name)}</h2>
      <span class="address">${escapeHtml(c.address || "Keine Adresse hinterlegt")}</span>
      <span class="completeness-bar ${c.completeness.complete ? "is-complete" : ""}" aria-hidden="true"><span style="width:${pct}%"></span></span>
      <span><strong class="num">${pct} %</strong> <span class="${c.completeness.complete ? "status-ok" : "status-warn"}">${c.completeness.complete ? "✓" : "!"} ${word}</span></span>
      <span class="meta-row">
        <span>Letzte Prüfung: ${fmtDay(c.last_reviewed_at)}</span>
        <span>Gültig bis: ${fmtIsoDay(c.valid_until)}${validityHtml(c.valid_until)}</span>
      </span>
      <span class="meta-row"><span>${releaseStatusHtml(c.release)}</span></span>
      <span class="meta-row">
        <span>${c.counts.contacts} Kontakte · ${c.counts.systems} Systeme · ${c.counts.scenarios} Szenarien</span>
      </span>
    </a>
  </li>`;
}

// Beim Anlegen (Kundenstamm angebunden) nur Name + App-eigene Felder (Notizen); die Adresse kommt
// aus dem Kundenstamm. Das Adressfeld hier bleibt für die Notfallkarte trotzdem verfügbar — die
// Bibliothek synchronisiert es nicht zentral —, nur eben erst beim Bearbeiten (Befund: siehe Abgabe).
function openCustomerDialog(customer) {
  const isEdit = !!customer;
  const showAddress = isEdit || !kinds.customersSyncEnabled;
  formDialog({
    title: isEdit ? "Kunde bearbeiten" : "Kunde anlegen",
    bodyHtml: `
      ${field(`<label for="cf-name">${required("Name")}</label>`, `<input id="cf-name" required maxlength="120" value="${escapeHtml(customer?.name || "")}">`)}
      ${!showAddress ? `<p class="hint" style="margin:0">Adresse und Ansprechpartner pflegst du im Kundenstamm.</p>` : field(`<label for="cf-address">Adresse</label>`, `<input id="cf-address" maxlength="500" value="${escapeHtml(customer?.address || "")}">`, "Erscheint auf der Notfallkarte.")}
      ${field(`<label for="cf-notes">Notizen</label>`, `<textarea id="cf-notes" rows="3" maxlength="2000">${escapeHtml(customer?.notes || "")}</textarea>`, "Interne Hinweise, erscheinen nicht im Druck.")}
    `,
    submitLabel: isEdit ? "Speichern" : "Anlegen",
    onSubmit: async (o) => {
      const body = { name: val(o, "cf-name"), notes: val(o, "cf-notes") };
      if (showAddress) body.address = val(o, "cf-address");
      if (isEdit) {
        await api(`/api/customers/${customer.id}`, { method: "PUT", body });
        await route();
      } else {
        const { id } = await api("/api/customers", { method: "POST", body });
        location.hash = `#/kunden/${id}`;
      }
    },
  });
}

// --- Kundenansicht -----------------------------------------------------------------------------
const TABS = [
  { key: "kontakte", label: "Kontakte" },
  { key: "systeme", label: "Systeme" },
  { key: "szenarien", label: "Szenarien" },
  { key: "handbuch", label: "Handbuch" },
];

// Wer ich bin, ändert sich innerhalb einer Sitzung nicht — einmal laden reicht.
let mePromise = null;
function loadMe() {
  if (!mePromise) mePromise = api("/api/me").catch(() => ({ isAdmin: false }));
  return mePromise;
}

async function renderCustomer(id) {
  if (activeCustomerId !== id) activeTab = "kontakte";
  activeCustomerId = id;
  const [customer, me] = await Promise.all([api(`/api/customers/${id}`), loadMe()]);
  const [revisions, releaseData] = activeTab === "handbuch"
    ? await Promise.all([api(`/api/customers/${id}/revisions`).then((r) => r.revisions), api(`/api/customers/${id}/releases`)])
    : [[], null];
  const comp = customer.completeness;
  const centralLink = customer.centralId ? `${window.stack.url("customers")}#/kunden/${encodeURIComponent(customer.centralId)}` : null;
  const deleteLabel = kinds.customersSyncEnabled ? "Deaktivieren" : "Löschen";
  view.innerHTML = `
    <div class="view-header">
      <div>
        <p class="crumb"><a href="#/">Kunden</a> / ${escapeHtml(customer.name)}</p>
        <h1>${customerNumberHtml(customer.number)}${escapeHtml(customer.name)}</h1>
        <p class="muted" style="margin:var(--space-1) 0 0">${escapeHtml(customer.address || "Keine Adresse hinterlegt")} · <strong class="num">${comp.percent} %</strong> <span class="${comp.complete ? "status-ok" : "status-warn"}">${comp.complete ? "✓ vollständig" : "! lückenhaft"}</span> · ${releaseStatusHtml(customer.release)}${validityHtml(customer.meta.valid_until)}</p>
      </div>
      <div class="cluster">
        <a class="btn btn-ghost" data-perm="emergency.exportieren" href="#/kunden/${id}/karte">${ICON_PRINT} Notfallkarte</a>
        <a class="btn btn-ghost" data-perm="emergency.exportieren" href="#/kunden/${id}/handbuch">${ICON_PRINT} Handbuch</a>
        ${centralLink ? `<a class="btn btn-ghost" href="${centralLink}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a>` : ""}
        <button type="button" class="btn btn-ghost" id="customer-edit" data-perm="customers.bearbeiten emergency.bearbeiten">Kunde bearbeiten</button>
        ${me.isAdmin ? `<button type="button" class="btn btn-danger" id="customer-delete">${deleteLabel}</button>` : ""}
      </div>
    </div>
    <div class="tabs" role="tablist" aria-label="Bereich">
      ${TABS.map((t) => `<button type="button" role="tab" id="tab-${t.key}" aria-selected="${t.key === activeTab}" aria-controls="panel" class="tab-btn ${t.key === activeTab ? "active" : ""}" data-tab="${t.key}">${t.label}</button>`).join("")}
    </div>
    <div id="panel" role="tabpanel" aria-labelledby="tab-${activeTab}" style="margin-top:var(--space-5)"></div>
  `;
  view.querySelector("#customer-edit").addEventListener("click", () => openCustomerDialog(customer));
  view.querySelector("#customer-delete")?.addEventListener("click", async () => {
    const message = kinds.customersSyncEnabled
      ? `Kunde „${customer.name}“ deaktivieren? Die Notfalldaten bleiben erhalten, der Kunde erscheint als inaktiv.`
      : `Kunde „${customer.name}“ mit allen Kontakten, Systemen, Szenarien und dem Änderungsprotokoll löschen?`;
    if (!(await confirmDialog(message, { confirmLabel: deleteLabel }))) return;
    await api(`/api/customers/${id}`, { method: "DELETE" });
    location.hash = "#/";
  });
  wireTablist(view.querySelector('[role="tablist"]'), async (tab) => {
    activeTab = tab.dataset.tab;
    await renderCustomer(id);
    document.getElementById(tab.id)?.focus();
  });

  const panel = view.querySelector("#panel");
  if (activeTab === "kontakte") renderContacts(panel, customer);
  else if (activeTab === "systeme") renderSystems(panel, customer);
  else if (activeTab === "szenarien") renderScenarios(panel, customer);
  else renderHandbookTab(panel, customer, revisions, releaseData);
}

// Hoch/Runter: Liste lokal umsortieren und komplett als PATCH schicken — der Server prüft, dass
// die Liste genau die vorhandenen Einträge enthält.
async function moveItem(customerId, kind, items, index, delta) {
  const ids = items.map((i) => i.id);
  const target = index + delta;
  if (target < 0 || target >= ids.length) return;
  [ids[index], ids[target]] = [ids[target], ids[index]];
  await api(`/api/customers/${customerId}/${kind}/order`, { method: "PATCH", body: { ids } });
  await renderCustomer(customerId);
}
function orderButtons(kindLabel, index, total) {
  return `<span class="row-actions">
    <button type="button" class="btn-icon move-up" data-perm="emergency.bearbeiten" data-index="${index}" aria-label="${kindLabel} nach oben" ${index === 0 ? "disabled" : ""}>${ICON_UP}</button>
    <button type="button" class="btn-icon move-down" data-perm="emergency.bearbeiten" data-index="${index}" aria-label="${kindLabel} nach unten" ${index === total - 1 ? "disabled" : ""}>${ICON_DOWN}</button>
  </span>`;
}
function wireOrder(panel, customerId, kind, items) {
  panel.querySelectorAll(".move-up").forEach((b) => b.addEventListener("click", () => moveItem(customerId, kind, items, Number(b.dataset.index), -1)));
  panel.querySelectorAll(".move-down").forEach((b) => b.addEventListener("click", () => moveItem(customerId, kind, items, Number(b.dataset.index), 1)));
}

// --- Kontakte ----------------------------------------------------------------------------------
function renderContacts(panel, customer) {
  const contacts = customer.contacts;
  panel.innerHTML = `
    <div class="toolbar">
      <p class="muted" style="margin:0">Reihenfolge = Anrufreihenfolge auf der Notfallkarte. Mindestens ein Kontakt mit Rolle „Bereitschaft“.</p>
      <span class="spacer"></span>
      <button type="button" class="btn btn-primary" id="contact-new" data-perm="emergency.bearbeiten">Kontakt anlegen</button>
    </div>
    ${
      contacts.length === 0
        ? `<div class="empty-state" style="margin-top:var(--space-4)"><h2>Noch keine Kontakte</h2><p>Wer ist im Notfall zu erreichen — Systemhaus-Bereitschaft, IT-Verantwortliche(r) beim Kunden, Geschäftsführung, Internetanbieter, Versicherung?</p><button type="button" class="btn btn-primary" id="contact-new-empty" data-perm="emergency.bearbeiten">Ersten Kontakt anlegen</button></div>`
        : `<div class="table-wrap" style="margin-top:var(--space-4)"><table class="data-table">
            <caption class="sr-only">Kontakte</caption>
            <thead><tr><th scope="col" class="num">#</th><th scope="col">Rolle</th><th scope="col">Name</th><th scope="col">Telefon</th><th scope="col">E-Mail</th><th scope="col">Erreichbarkeit</th><th scope="col"><span class="sr-only">Reihenfolge</span></th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
            <tbody>${contacts
              .map(
                (c, i) => `<tr>
                  <td class="num">${i + 1}</td>
                  <td>${escapeHtml(c.role)}</td>
                  <td>${escapeHtml(c.name)}${c.is_primary ? ` <span class="badge badge-info">Hauptkontakt</span>` : ""}${dokuSourceLinkHtml(c)}</td>
                  <td class="mono phone-cell">${escapeHtml(c.phone)}${c.phone_alt ? `<br>${escapeHtml(c.phone_alt)}` : ""}</td>
                  <td>${escapeHtml(c.email || "—")}</td>
                  <td>${escapeHtml(c.availability || "—")}</td>
                  <td>${orderButtons("Kontakt", i, contacts.length)}</td>
                  <td><span class="row-actions">
                    <button type="button" class="btn-icon edit-btn" data-perm="emergency.bearbeiten" data-id="${c.id}" aria-label="Kontakt ${escapeHtml(c.name)} bearbeiten">${ICON_EDIT}</button>
                    <button type="button" class="btn-icon is-danger delete-btn" data-perm="emergency.bearbeiten" data-id="${c.id}" aria-label="Kontakt ${escapeHtml(c.name)} löschen">${ICON_TRASH}</button>
                  </span></td>
                </tr>`
              )
              .join("")}</tbody>
          </table></div>`
    }
  `;
  panel.querySelectorAll("#contact-new, #contact-new-empty").forEach((b) => b.addEventListener("click", () => openContactDialog(customer, null)));
  panel.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", () => openContactDialog(customer, contacts.find((c) => c.id === Number(b.dataset.id)))));
  panel.querySelectorAll(".delete-btn").forEach((b) =>
    b.addEventListener("click", async () => {
      const c = contacts.find((x) => x.id === Number(b.dataset.id));
      if (!(await confirmDialog(`Kontakt „${c.name}“ löschen?`))) return;
      await api(`/api/customers/${customer.id}/contacts/${c.id}`, { method: "DELETE" });
      await renderCustomer(customer.id);
    })
  );
  wireOrder(panel, customer.id, "contacts", contacts);
}

const ROLE_SUGGESTIONS = ["Systemhaus Bereitschaft", "IT-Verantwortlicher Kunde", "Geschäftsführung", "Internetanbieter (Störung)", "Versicherung (Cyber)", "Stromversorger (Störung)", "Datenschutzbeauftragte(r)"];

// Kolleg:innen aus „Mein Konto" (profile): nur wer der Übernahme zugestimmt hat. Die Werte
// werden in die Felder KOPIERT — keine Verknüpfung, keine automatische Aktualisierung.
async function wireStaffPicker(overlay) {
  const wrap = overlay.querySelector("#kf-staff-wrap");
  if (!wrap) return;
  let data;
  try {
    data = await api("/api/staff-contacts");
  } catch {
    data = { available: false, contacts: [] };
  }
  if (!data.available) {
    wrap.remove();
    return;
  }
  if (!data.contacts.length) {
    wrap.innerHTML = `<p class="hint">Noch keine Kolleg:innen haben in „Mein Profil“ zugestimmt, dass ihre Nummern in Notfallhandbücher übernommen werden dürfen.</p>`;
    return;
  }
  const select = wrap.querySelector("#kf-staff");
  select.innerHTML = `<option value="">— Kolleg:in wählen —</option>` + data.contacts.map((c, i) => `<option value="${i}">${escapeHtml(c.name)}${c.telefon ? ` · ${escapeHtml(c.telefon)}` : ""}${c.mobil ? ` · ${escapeHtml(c.mobil)}` : ""}</option>`).join("");
  select.disabled = false;
  select.addEventListener("change", () => {
    const c = data.contacts[Number(select.value)];
    if (!c) return;
    const set = (id, v) => { const el = overlay.querySelector(`#${id}`); if (el) el.value = v || ""; };
    if (!overlay.querySelector("#kf-role").value.trim()) set("kf-role", "Systemhaus Bereitschaft");
    set("kf-name", c.name);
    set("kf-phone", c.telefon || c.mobil);
    set("kf-phone-alt", c.telefon && c.mobil ? c.mobil : "");
    if (c.email) set("kf-email", c.email);
  });
}

function openContactDialog(customer, contact) {
  const overlay = formDialog({
    title: contact ? "Kontakt bearbeiten" : "Kontakt anlegen",
    bodyHtml: `
      <div id="kf-staff-wrap">${field(`<label for="kf-staff">Aus Mitarbeiterprofil übernehmen</label>`, `<select id="kf-staff" disabled><option value="">Lädt …</option></select>`, "Nur Kolleg:innen, die in „Mein Profil“ zugestimmt haben. Die Nummern werden kopiert, nicht verknüpft; die Notfallkarte kann an den Kunden gehen (PDF, Kundenportal).")}</div>
      ${field(`<label for="kf-role">${required("Rolle")}</label>`, `<input id="kf-role" list="role-list" required maxlength="80" value="${escapeHtml(contact?.role || "")}"><datalist id="role-list">${ROLE_SUGGESTIONS.map((r) => `<option value="${escapeHtml(r)}">`).join("")}</datalist>`, "Enthält die Rolle „Bereitschaft“, zählt der Kontakt als Bereitschaft.")}
      ${field(`<label for="kf-name">${required("Name")}</label>`, `<input id="kf-name" required maxlength="120" value="${escapeHtml(contact?.name || "")}">`)}
      <div class="field-row">
        ${field(`<label for="kf-phone">${required("Telefon")}</label>`, `<input id="kf-phone" type="tel" required maxlength="40" class="mono" value="${escapeHtml(contact?.phone || "")}">`)}
        ${field(`<label for="kf-phone-alt">Telefon (alternativ)</label>`, `<input id="kf-phone-alt" type="tel" maxlength="40" class="mono" value="${escapeHtml(contact?.phone_alt || "")}">`)}
      </div>
      ${field(`<label for="kf-email">E-Mail</label>`, `<input id="kf-email" type="email" maxlength="200" value="${escapeHtml(contact?.email || "")}">`)}
      ${field(`<label for="kf-avail">Erreichbarkeit</label>`, `<input id="kf-avail" maxlength="200" placeholder="z. B. rund um die Uhr, Mo–Fr 8–17 Uhr" value="${escapeHtml(contact?.availability || "")}">`)}
      <label class="cluster" style="font-size:var(--fs-sm)"><input type="checkbox" id="kf-primary" ${contact?.is_primary ? "checked" : ""}> Hauptkontakt (wird auf der Notfallkarte hervorgehoben)</label>
    `,
    submitLabel: contact ? "Speichern" : "Anlegen",
    onSubmit: async (o) => {
      const body = {
        role: val(o, "kf-role"),
        name: val(o, "kf-name"),
        phone: val(o, "kf-phone"),
        phone_alt: val(o, "kf-phone-alt"),
        email: val(o, "kf-email"),
        availability: val(o, "kf-avail"),
        is_primary: o.querySelector("#kf-primary").checked,
      };
      if (contact) await api(`/api/customers/${customer.id}/contacts/${contact.id}`, { method: "PUT", body });
      else await api(`/api/customers/${customer.id}/contacts`, { method: "POST", body });
      await renderCustomer(customer.id);
    },
  });
  wireStaffPicker(overlay);
}

// --- Systeme -----------------------------------------------------------------------------------
function renderSystems(panel, customer) {
  const systems = customer.systems;
  panel.innerHTML = `
    <div class="toolbar">
      <p class="muted" style="margin:0">Reihenfolge = Wiederanlauf-Reihenfolge (zuerst Netz und Speicher, dann Server, dann Dienste).</p>
      <span class="spacer"></span>
      <button type="button" class="btn btn-primary" id="system-new" data-perm="emergency.bearbeiten">System anlegen</button>
    </div>
    ${
      systems.length === 0
        ? `<div class="empty-state" style="margin-top:var(--space-4)"><h2>Noch keine Systeme</h2><p>Welche Server, Dienste, Netzkomponenten und Cloud-Dienste sind für den Betrieb kritisch, und wie werden sie nach einem Ausfall wieder in Betrieb genommen?</p><button type="button" class="btn btn-primary" id="system-new-empty" data-perm="emergency.bearbeiten">Erstes System anlegen</button></div>`
        : `<div class="table-wrap" style="margin-top:var(--space-4)"><table class="data-table">
            <caption class="sr-only">Systeme</caption>
            <thead><tr><th scope="col" class="num">Reihenfolge</th><th scope="col">System</th><th scope="col">Art</th><th scope="col">Kritikalität</th><th scope="col">Standort</th><th scope="col" class="num">RTO</th><th scope="col" class="num">RPO</th><th scope="col">Wiederanlauf</th><th scope="col"><span class="sr-only">Reihenfolge</span></th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
            <tbody>${systems
              .map(
                (s, i) => `<tr>
                  <td class="num">${i + 1}</td>
                  <td><strong>${escapeHtml(s.name)}</strong>${dokuSourceLinkHtml(s)}${s.depends_on ? `<br><span class="muted" style="font-size:var(--fs-xs)">abhängig von: ${escapeHtml(s.depends_on)}</span>` : ""}</td>
                  <td>${escapeHtml(s.kind)}</td>
                  <td>${criticalityBadge(s.criticality)}</td>
                  <td>${escapeHtml(s.location || "—")}</td>
                  <td class="num">${fmtHours(s.rto_hours)}</td>
                  <td class="num">${fmtHours(s.rpo_hours)}</td>
                  <td>${lines(s.recovery_steps).length > 0 ? `<span class="status-ok">✓ ${lines(s.recovery_steps).length} Schritte</span>` : `<span class="status-warn">! fehlt</span>`}</td>
                  <td>${orderButtons("System", i, systems.length)}</td>
                  <td><span class="row-actions">
                    <button type="button" class="btn-icon edit-btn" data-perm="emergency.bearbeiten" data-id="${s.id}" aria-label="System ${escapeHtml(s.name)} bearbeiten">${ICON_EDIT}</button>
                    <button type="button" class="btn-icon is-danger delete-btn" data-perm="emergency.bearbeiten" data-id="${s.id}" aria-label="System ${escapeHtml(s.name)} löschen">${ICON_TRASH}</button>
                  </span></td>
                </tr>`
              )
              .join("")}</tbody>
          </table></div>`
    }
  `;
  panel.querySelectorAll("#system-new, #system-new-empty").forEach((b) => b.addEventListener("click", () => openSystemDialog(customer, null)));
  panel.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", () => openSystemDialog(customer, systems.find((s) => s.id === Number(b.dataset.id)))));
  panel.querySelectorAll(".delete-btn").forEach((b) =>
    b.addEventListener("click", async () => {
      const s = systems.find((x) => x.id === Number(b.dataset.id));
      if (!(await confirmDialog(`System „${s.name}“ löschen?`))) return;
      await api(`/api/customers/${customer.id}/systems/${s.id}`, { method: "DELETE" });
      await renderCustomer(customer.id);
    })
  );
  wireOrder(panel, customer.id, "systems", systems);
}

function optionsHtml(list, selected) {
  return list.map((v) => `<option value="${escapeHtml(v)}" ${v === selected ? "selected" : ""}>${escapeHtml(v)}</option>`).join("");
}

function openSystemDialog(customer, system) {
  formDialog({
    title: system ? "System bearbeiten" : "System anlegen",
    wide: true,
    bodyHtml: `
      ${field(`<label for="sf-name">${required("Name")}</label>`, `<input id="sf-name" required maxlength="120" value="${escapeHtml(system?.name || "")}">`)}
      <div class="field-row">
        ${field(`<label for="sf-kind">Art</label>`, `<select id="sf-kind">${optionsHtml(kinds.systemKinds, system?.kind || "Server")}</select>`)}
        ${field(`<label for="sf-crit">Kritikalität</label>`, `<select id="sf-crit">${optionsHtml(kinds.criticalities, system?.criticality || "mittel")}</select>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="sf-location">Standort</label>`, `<input id="sf-location" maxlength="200" placeholder="z. B. Serverraum EG, Rack 1" value="${escapeHtml(system?.location || "")}">`)}
        ${field(`<label for="sf-depends">Abhängig von</label>`, `<input id="sf-depends" maxlength="500" placeholder="z. B. Core-Switch, USV" value="${escapeHtml(system?.depends_on || "")}">`)}
      </div>
      ${field(`<label for="sf-steps">Wiederanlaufschritte</label>`, `<textarea id="sf-steps" rows="6" maxlength="5000" placeholder="Ein Schritt je Zeile">${escapeHtml(system?.recovery_steps || "")}</textarea>`, "Ein Schritt je Zeile; die Nummerierung entsteht im Druck von selbst.")}
      <div class="field-row">
        ${field(`<label for="sf-rto">RTO (Stunden)</label>`, `<input id="sf-rto" type="number" min="0" step="0.5" value="${system?.rto_hours ?? ""}">`, "Wie lange darf es maximal ausfallen?")}
        ${field(`<label for="sf-rpo">RPO (Stunden)</label>`, `<input id="sf-rpo" type="number" min="0" step="0.5" value="${system?.rpo_hours ?? ""}">`, "Wie viel Datenverlust ist maximal hinnehmbar?")}
      </div>
      ${field(`<label for="sf-backup">Sicherungsort</label>`, `<input id="sf-backup" maxlength="300" placeholder="z. B. täglich auf NAS + Offsite-Kopie" value="${escapeHtml(system?.backup_location || "")}">`)}
      ${field(`<label for="sf-notes">Notizen</label>`, `<textarea id="sf-notes" rows="2" maxlength="2000">${escapeHtml(system?.notes || "")}</textarea>`)}
    `,
    submitLabel: system ? "Speichern" : "Anlegen",
    onSubmit: async (o) => {
      const body = {
        name: val(o, "sf-name"),
        kind: val(o, "sf-kind"),
        criticality: val(o, "sf-crit"),
        location: val(o, "sf-location"),
        depends_on: val(o, "sf-depends"),
        recovery_steps: val(o, "sf-steps"),
        rto_hours: val(o, "sf-rto"),
        rpo_hours: val(o, "sf-rpo"),
        backup_location: val(o, "sf-backup"),
        notes: val(o, "sf-notes"),
      };
      if (system) await api(`/api/customers/${customer.id}/systems/${system.id}`, { method: "PUT", body });
      else await api(`/api/customers/${customer.id}/systems`, { method: "POST", body });
      await renderCustomer(customer.id);
    },
  });
}

// --- Szenarien ---------------------------------------------------------------------------------
function renderScenarios(panel, customer) {
  const scenarios = customer.scenarios;
  const missingStandard = kinds.standardScenarioKinds.filter((k) => !scenarios.some((s) => s.kind === k));
  panel.innerHTML = `
    <div class="toolbar">
      <p class="muted" style="margin:0">Sofortmaßnahmen je Notfall — geschrieben für Menschen ohne IT-Kenntnisse.</p>
      <span class="spacer"></span>
      ${scenarios.length > 0 && missingStandard.length > 0 ? `<button type="button" class="btn btn-ghost" id="scenario-template" data-perm="emergency.bearbeiten">Fehlende Standard-Szenarien ergänzen (${missingStandard.length})</button>` : ""}
      <button type="button" class="btn btn-primary" id="scenario-new" data-perm="emergency.bearbeiten">Szenario anlegen</button>
    </div>
    ${
      scenarios.length === 0
        ? `<div class="empty-state" style="margin-top:var(--space-4)"><h2>Noch keine Szenarien</h2><p>Die Standard-Szenarien Ransomware, Stromausfall, Internetausfall und Datenverlust bringen praxistaugliche Sofortmaßnahmen mit und lassen sich danach je Kunde anpassen.</p><div class="cluster" style="justify-content:center"><button type="button" class="btn btn-primary" id="scenario-template-empty" data-perm="emergency.bearbeiten">Standard-Szenarien einfügen</button><button type="button" class="btn btn-ghost" id="scenario-new-empty" data-perm="emergency.bearbeiten">Eigenes Szenario anlegen</button></div></div>`
        : `<div class="stack" style="margin-top:var(--space-4)">${scenarios.map((s, i) => scenarioCardHtml(s, i, scenarios.length)).join("")}</div>`
    }
  `;
  panel.querySelectorAll("#scenario-new, #scenario-new-empty").forEach((b) => b.addEventListener("click", () => openScenarioDialog(customer, null)));
  panel.querySelectorAll("#scenario-template, #scenario-template-empty").forEach((b) =>
    b.addEventListener("click", async () => {
      b.classList.add("is-busy");
      try {
        await api(`/api/customers/${customer.id}/scenarios/from-template`, { method: "POST", body: {} });
        await renderCustomer(customer.id);
      } catch (err) {
        b.classList.remove("is-busy");
        b.insertAdjacentHTML("afterend", `<p class="field-error">${escapeHtml(err.message)}</p>`);
      }
    })
  );
  panel.querySelectorAll(".edit-btn").forEach((b) => b.addEventListener("click", () => openScenarioDialog(customer, scenarios.find((s) => s.id === Number(b.dataset.id)))));
  panel.querySelectorAll(".delete-btn").forEach((b) =>
    b.addEventListener("click", async () => {
      const s = scenarios.find((x) => x.id === Number(b.dataset.id));
      if (!(await confirmDialog(`Szenario „${s.title}“ löschen?`))) return;
      await api(`/api/customers/${customer.id}/scenarios/${s.id}`, { method: "DELETE" });
      await renderCustomer(customer.id);
    })
  );
  wireOrder(panel, customer.id, "scenarios", scenarios);
}

function scenarioCardHtml(s, i, total) {
  return `<section class="card scenario-card">
    <div class="card-head">
      <h3><span class="badge">${escapeHtml(scenarioKindLabel(s.kind))}</span> ${escapeHtml(s.title)}</h3>
      <span class="cluster">
        ${orderButtons("Szenario", i, total)}
        <span class="row-actions">
          <button type="button" class="btn-icon edit-btn" data-perm="emergency.bearbeiten" data-id="${s.id}" aria-label="Szenario ${escapeHtml(s.title)} bearbeiten">${ICON_EDIT}</button>
          <button type="button" class="btn-icon is-danger delete-btn" data-perm="emergency.bearbeiten" data-id="${s.id}" aria-label="Szenario ${escapeHtml(s.title)} löschen">${ICON_TRASH}</button>
        </span>
      </span>
    </div>
    <p class="section-label" style="margin:var(--space-3) 0 0">Sofortmaßnahmen</p>
    ${listHtml(s.immediate_steps, "ol")}
    ${s.dont_do ? `<p class="section-label dont-do" style="margin:var(--space-3) 0 0">Auf keinen Fall</p>${listHtml(s.dont_do, "ul")}` : ""}
    ${s.escalation ? `<p class="section-label" style="margin:var(--space-3) 0 0">Eskalation</p><p style="margin:var(--space-1) 0 0;font-size:var(--fs-sm)">${escapeHtml(s.escalation)}</p>` : ""}
  </section>`;
}

function openScenarioDialog(customer, scenario) {
  const kindOptions = kinds.scenarioKinds.map((k) => `<option value="${k}" ${(scenario?.kind || "sonstiges") === k ? "selected" : ""}>${escapeHtml(scenarioKindLabel(k))}</option>`).join("");
  formDialog({
    title: scenario ? "Szenario bearbeiten" : "Szenario anlegen",
    wide: true,
    bodyHtml: `
      <div class="field-row">
        ${field(`<label for="zf-kind">Art</label>`, `<select id="zf-kind">${kindOptions}</select>`)}
        ${field(`<label for="zf-title">${required("Titel")}</label>`, `<input id="zf-title" required maxlength="120" value="${escapeHtml(scenario?.title || "")}">`)}
      </div>
      ${field(`<label for="zf-steps">${required("Sofortmaßnahmen")}</label>`, `<textarea id="zf-steps" rows="7" required maxlength="5000" placeholder="Ein Schritt je Zeile">${escapeHtml(scenario?.immediate_steps || "")}</textarea>`, "Ein Schritt je Zeile, in der Reihenfolge, in der er ausgeführt wird.")}
      ${field(`<label for="zf-dont">Auf keinen Fall</label>`, `<textarea id="zf-dont" rows="3" maxlength="5000" placeholder="Ein Punkt je Zeile">${escapeHtml(scenario?.dont_do || "")}</textarea>`)}
      ${field(`<label for="zf-esc">Eskalation</label>`, `<input id="zf-esc" maxlength="1000" placeholder="z. B. Bereitschaft → Geschäftsführung → Versicherung" value="${escapeHtml(scenario?.escalation || "")}">`)}
    `,
    submitLabel: scenario ? "Speichern" : "Anlegen",
    onSubmit: async (o) => {
      const body = { kind: val(o, "zf-kind"), title: val(o, "zf-title"), immediate_steps: val(o, "zf-steps"), dont_do: val(o, "zf-dont"), escalation: val(o, "zf-esc") };
      if (scenario) await api(`/api/customers/${customer.id}/scenarios/${scenario.id}`, { method: "PUT", body });
      else await api(`/api/customers/${customer.id}/scenarios`, { method: "POST", body });
      await renderCustomer(customer.id);
    },
  });
}

// --- Handbuch (Meta, Prüfliste, Protokoll) ----------------------------------------------------
function checklistHtml(comp) {
  return `<ul class="checklist">${comp.items
    .map(
      (i) => `<li class="${i.ok ? "is-ok" : "is-missing"}">${i.ok ? ICON_CHECK : ICON_CROSS}<span>${escapeHtml(i.label)}</span><span class="check-word">${i.ok ? "erfüllt" : "fehlt"}</span></li>`
    )
    .join("")}</ul>`;
}

// Änderungsprotokoll mit alten/neuen Werten (E2): Alteinträge haben nur den Satz.
const REVISION_FIELD_LABELS = {
  role: "Rolle", name: "Name", phone: "Telefon", phone_alt: "Telefon (alt.)", email: "E-Mail", availability: "Erreichbarkeit",
  is_primary: "Hauptkontakt", kind: "Art", criticality: "Kritikalität", location: "Standort", depends_on: "Abhängig von",
  recovery_steps: "Wiederanlaufschritte", rto_hours: "RTO (h)", rpo_hours: "RPO (h)", backup_location: "Sicherung", notes: "Notizen",
  restart_order: "Reihenfolge", title: "Titel", immediate_steps: "Sofortmaßnahmen", dont_do: "Auf keinen Fall", escalation: "Eskalation",
  version: "Version", valid_until: "Gültig bis", approved_by: "Freigegeben durch", last_reviewed_at: "Letzte Prüfung",
  storage_note: "Aufbewahrung", custom_intro: "Einleitung", address: "Adresse", reihenfolge: "Reihenfolge", szenarien: "Szenarien", eintraege: "Einträge",
};
function revisionValue(key, v) {
  if (v == null || v === "") return "—";
  if (key === "last_reviewed_at") return fmtDay(v);
  if (key === "valid_until") return fmtIsoDay(v);
  if (key === "is_primary") return v ? "ja" : "nein";
  if (Array.isArray(v)) return v.join(", ");
  const s = String(v);
  return s.length > 160 ? s.slice(0, 157) + "…" : s;
}
function revisionDiffHtml(r) {
  const before = r.before || {};
  const after = r.after || {};
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  if (!keys.length) return "";
  return `<details class="revision-diff"><summary>Details</summary><ul>${keys
    .map((k) => {
      const label = escapeHtml(REVISION_FIELD_LABELS[k] || k);
      const hasB = k in before;
      const hasA = k in after;
      return `<li>${label}: ${hasB ? `<del>${escapeHtml(revisionValue(k, before[k]))}</del>` : ""}${hasB && hasA ? " → " : ""}${hasA ? `<ins>${escapeHtml(revisionValue(k, after[k]))}</ins>` : " (entfernt)"}</li>`;
    })
    .join("")}</ul></details>`;
}

function releaseCardHtml(customer, releaseData) {
  const status = (releaseData && releaseData.status) || customer.release;
  const list = (releaseData && releaseData.releases) || [];
  const realReleases = list.filter((r) => !r.legacy);
  const legacyOnly = list.length > 0 && realReleases.length === 0;
  return `<section class="card" id="release-card">
    <div class="card-head"><h2>Freigabe</h2><button type="button" class="btn btn-primary" id="release-btn" data-perm="emergency.freigeben">Freigeben …</button></div>
    <p style="margin:var(--space-2) 0">${releaseStatusHtml(status)}</p>
    <p class="muted" style="margin:0 0 var(--space-3); font-size:var(--fs-xs)">Freigeben schreibt den aktuellen Stand als neue Version fest (Version, Freigegeben durch, Prüfdatum). Jede spätere Änderung zeigt „geändert seit Freigabe“; frühere Fassungen bleiben als PDF abrufbar.</p>
    <label class="switch-line"><input type="checkbox" role="switch" id="portal-visible" data-perm="emergency.freigeben"${customer.meta && customer.meta.portal_visible ? " checked" : ""}> Im Kundenportal zeigen</label>
    <p class="muted" id="portal-visible-hint" style="margin:var(--space-1) 0 var(--space-3); font-size:var(--fs-xs)">Nur für Kontakte mit Zugang „alle Tickets“. Gezeigt werden Anrufliste und Handbuch-PDF der jüngsten <strong>freigegebenen</strong> Fassung, nie der Entwurf und nie das Änderungsprotokoll.${list.length === 0 ? " Noch keine Freigabe — im Portal erscheint erst nach der ersten Freigabe etwas." : ""}</p>
    ${legacyOnly ? `<div class="callout callout-warn legacy-release-note">Die vorhandene Fassung wurde bei der Umstellung auf Freigaben <strong>übernommen, nicht geprüft</strong>. Das Kundenportal zeigt nichts, bis das Handbuch einmal echt freigegeben ist.</div>` : ""}
    ${
      list.length === 0
        ? ""
        : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Freigegebene Fassungen</caption><thead><tr><th scope="col">Version</th><th scope="col">Freigegeben</th><th scope="col">Durch</th><th scope="col"><span class="sr-only">PDF</span></th></tr></thead><tbody>${list
            .map(
              (r) => `<tr><td class="num">${escapeHtml(r.versionLabel)}</td><td>${fmtIsoDay(r.approvedOn)}<br><small class="muted">erfasst ${fmtDateTime(r.releasedAt)} von ${escapeHtml(r.releasedBy || "—")}</small></td><td>${escapeHtml(r.approvedBy)}${r.legacy ? `<br><span class="status-warn">! übernommen, nicht geprüft</span>` : ""}${r.note ? `<br><small class="muted">${escapeHtml(r.note)}</small>` : ""}</td><td><a class="btn btn-ghost btn-sm" data-perm="emergency.exportieren" href="/api/customers/${customer.id}/releases/${r.id}/handbook.pdf">${ICON_PRINT} PDF</a></td></tr>`
            )
            .join("")}</tbody></table></div>`
    }
  </section>`;
}

function openReleaseDialog(customer) {
  const m = customer.meta;
  formDialog({
    title: "Notfallhandbuch freigeben",
    submitLabel: "Freigeben",
    bodyHtml: `
      <p class="muted" style="margin:0">Der aktuelle Stand wird als neue Version festgeschrieben. Name und Datum der Freigabe beim Kunden stehen danach auf Deckblatt und Notfallkarte.</p>
      ${field(`<label for="rl-by">${required("Freigegeben durch (beim Kunden)")}</label>`, `<input id="rl-by" maxlength="120" required placeholder="Name, Funktion" value="${escapeHtml(m.approved_by || "")}">`)}
      ${field(`<label for="rl-on">Freigabedatum</label>`, `<input id="rl-on" type="date" value="${todayInputDate()}">`)}
      ${field(`<label for="rl-note">Bemerkung</label>`, `<textarea id="rl-note" rows="2" maxlength="1000" placeholder="z. B. Jahresprüfung mit Geschäftsführung"></textarea>`)}
    `,
    onSubmit: async (overlay) => {
      const r = await api(`/api/customers/${customer.id}/releases`, {
        method: "POST",
        body: { approvedBy: val(overlay, "rl-by"), approvedOn: val(overlay, "rl-on"), note: val(overlay, "rl-note") },
      });
      stackDialog.notice(`Freigegeben als Version ${r.versionLabel}.`);
      await renderCustomer(customer.id);
    },
  });
}

function renderHandbookTab(panel, customer, revisions, releaseData) {
  const m = customer.meta;
  const comp = customer.completeness;
  panel.innerHTML = `
    <div class="grid-auto" style="--col-min: 320px">
      <section class="card">
        <div class="card-head"><h2>Handbuch-Angaben</h2></div>
        <form id="meta-form" class="field-group" novalidate style="margin:var(--space-3) 0 0">
          <dl class="facts" style="margin:0">
            <div><dt>Version</dt><dd>${escapeHtml(m.version || "—")}</dd></div>
            <div><dt>Freigegeben durch</dt><dd>${escapeHtml(m.approved_by || "—")}</dd></div>
          </dl>
          <p class="hint" style="margin:0">Version und „Freigegeben durch“ setzt die Freigabe (Karte „Freigabe“).</p>
          ${field(`<label for="mf-valid">Gültig bis</label>`, `<input id="mf-valid" type="date" value="${escapeHtml(m.valid_until || "")}">`, validityHtml(m.valid_until).trim() || undefined)}
          <div class="field-row">
            ${field(`<label for="mf-reviewed">Letzte Prüfung</label>`, `<input id="mf-reviewed" type="date" value="${tsToInputDate(m.last_reviewed_at)}">`)}
            <div class="field" style="justify-content:flex-end"><button type="button" class="btn btn-ghost" id="mf-today" data-perm="emergency.bearbeiten">Heute geprüft</button></div>
          </div>
          ${field(`<label for="mf-storage">Aufbewahrungsort der gedruckten Fassung</label>`, `<input id="mf-storage" maxlength="500" placeholder="z. B. roter Ordner im Sekretariat, Notfallkarte am Schwarzen Brett" value="${escapeHtml(m.storage_note || "")}">`)}
          ${field(`<label for="mf-intro">Einleitung (Deckblatt)</label>`, `<textarea id="mf-intro" rows="3" maxlength="5000">${escapeHtml(m.custom_intro || "")}</textarea>`)}
          <p id="meta-error" class="field-error" role="alert"></p>
          <div class="cluster" style="margin-top:var(--space-3)">
            <button type="submit" class="btn btn-primary" data-perm="emergency.bearbeiten">Speichern</button>
            <span id="meta-saved" class="flash" hidden>✓ Gespeichert</span>
          </div>
        </form>
      </section>
      <div class="stack">
        ${releaseCardHtml(customer, releaseData)}
        <section class="card">
          <div class="card-head"><h2>Vollständigkeit</h2><span><strong class="num">${comp.percent} %</strong> <span class="${comp.complete ? "status-ok" : "status-warn"}">${comp.complete ? "✓ vollständig" : "! lückenhaft"}</span></span></div>
          ${checklistHtml(comp)}
        </section>
        <section class="card">
          <div class="card-head"><h2>Drucken</h2></div>
          <p class="muted" style="margin:var(--space-2) 0 var(--space-3)">Die Notfallkarte ist eine Seite zum Aushängen (A4 oder DIN lang); das Handbuch enthält alles inklusive Wiederanlaufplan und Änderungsprotokoll.</p>
          <div class="cluster">
            <a class="btn btn-primary" data-perm="emergency.exportieren" href="#/kunden/${customer.id}/karte">${ICON_PRINT} Notfallkarte drucken</a>
            <a class="btn btn-ghost" data-perm="emergency.exportieren" href="#/kunden/${customer.id}/handbuch">${ICON_PRINT} Handbuch drucken</a>
            <a class="btn btn-ghost" data-perm="emergency.exportieren" href="/api/customers/${customer.id}/handbook.pdf">${ICON_PRINT} Offline-PDF (mit Logos)</a>
          </div>
          <p class="muted" style="margin:var(--space-2) 0 0; font-size:var(--fs-xs)">Das Offline-PDF ist druckfertig fürs Ordner im Serverraum — mit Deckblatt, Logos und großer Anrufliste, unabhängig vom Browser.</p>
        </section>
        ${customer.dokuAvailable ? `
        <section class="card" id="doku-import-card">
          <div class="card-head"><h2>Aus doku übernehmen</h2></div>
          <p class="muted" style="margin:var(--space-2) 0 var(--space-3)">Holt Kontakte, kritische Systeme, Internetanschluss, Backup, Microsoft 365 und Dienstleister aus der IT-Dokumentation — nie Passwörter. Jede Übernahme mit Vorschau, nichts wird ohne Auswahl geschrieben.</p>
          <div id="doku-freshness" class="hidden" style="margin-bottom:var(--space-3)"></div>
          <div class="cluster">
            <button type="button" class="btn btn-primary" id="doku-import-btn" data-perm="emergency.bearbeiten">Aus doku übernehmen</button>
          </div>
        </section>` : ""}
      </div>
    </div>
    <section class="card" style="margin-top:var(--space-5)">
      <div class="card-head"><h2>Änderungsprotokoll</h2></div>
      ${
        revisions.length === 0
          ? `<p class="muted" style="margin:var(--space-2) 0 0">Noch keine Einträge.</p>`
          : `<div class="table-wrap" style="margin-top:var(--space-3)"><table class="data-table"><caption class="sr-only">Änderungsprotokoll</caption><thead><tr><th scope="col">Zeitpunkt</th><th scope="col">Wer</th><th scope="col">Was</th></tr></thead><tbody>${revisions
              .map((r) => `<tr><td class="num">${fmtDateTime(r.created_at)}</td><td>${escapeHtml(r.actor)}</td><td>${escapeHtml(r.summary)}${revisionDiffHtml(r)}</td></tr>`)
              .join("")}</tbody></table></div>`
      }
    </section>
  `;
  panel.querySelector("#release-btn").addEventListener("click", () => openReleaseDialog(customer));
  const portalBox = panel.querySelector("#portal-visible");
  portalBox.addEventListener("change", async () => {
    const want = portalBox.checked;
    portalBox.checked = !want;
    if (want) {
      const ok = await stackDialog.confirm("Die jüngste freigegebene Fassung (Anrufliste und Handbuch-PDF) im Kundenportal zeigen? Sichtbar für Kontakte des Kunden mit Zugang „alle Tickets“.", { title: "Im Kundenportal zeigen", confirmLabel: "Zeigen" });
      if (!ok) return;
    }
    portalBox.disabled = true;
    try {
      const r = await api(`/api/customers/${customer.id}/portal`, { method: "PUT", body: { visible: want } });
      portalBox.checked = r.portalVisible;
      if (customer.meta) customer.meta.portal_visible = r.portalVisible ? 1 : 0;
      stackDialog.notice(r.portalVisible ? "Im Kundenportal sichtbar." : "Im Kundenportal ausgeblendet.");
    } catch (err) {
      stackDialog.error(err.message);
    } finally {
      portalBox.disabled = false;
    }
  });
  panel.querySelector("#mf-today").addEventListener("click", () => { panel.querySelector("#mf-reviewed").value = todayInputDate(); });
  panel.querySelector("#meta-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const errEl = panel.querySelector("#meta-error");
    errEl.textContent = "";
    const body = {
      valid_until: panel.querySelector("#mf-valid").value,
      last_reviewed_at: inputDateToTs(panel.querySelector("#mf-reviewed").value),
      storage_note: panel.querySelector("#mf-storage").value,
      custom_intro: panel.querySelector("#mf-intro").value,
    };
    try {
      await api(`/api/customers/${customer.id}/handbook-meta`, { method: "PUT", body });
      await renderCustomer(customer.id);
      const saved = document.getElementById("meta-saved");
      if (saved) { saved.hidden = false; setTimeout(() => (saved.hidden = true), 2000); }
    } catch (err) {
      errEl.textContent = err.message;
    }
  });
  const dokuBtn = panel.querySelector("#doku-import-btn");
  if (dokuBtn) {
    dokuBtn.addEventListener("click", () => openDokuImportDialog(customer.id));
    checkDokuFreshness(customer.id, panel);
  }
}

// --- „Aus doku übernehmen" (Paket K) ------------------------------------------------------------
// Aktualitäts-Hinweis: beim Öffnen des Handbuch-Reiters abgefragt, mit serverseitigem Zeitlimit
// (lib/doku-import.js). Ein Fehler zeigt bewusst KEINEN Hinweis, statt die Ansicht zu blockieren.
async function checkDokuFreshness(customerId, panel) {
  const banner = panel.querySelector("#doku-freshness");
  if (!banner) return;
  try {
    const status = await api(`/api/customers/${customerId}/doku-import/status`);
    if (!banner.isConnected) return; // Reiter inzwischen gewechselt
    if (status.checked && status.changed) {
      banner.classList.remove("hidden");
      const n = status.openCount || 0;
      banner.innerHTML = `<span class="status-warn">! ${n} ${n === 1 ? "Änderung" : "Änderungen"} in der Dokumentation offen</span> <span class="muted">${status.everImported ? "Noch nicht übernommen — auch bewusst abgewählte Einträge zählen, bis sie übernommen sind." : "Noch nie aus der Dokumentation übernommen."}</span>`;
    }
  } catch {
    // Kein Hinweis statt Blockade (Auftrag Punkt 2).
  }
}

const DOKU_CATEGORY_ORDER = ["device", "firewall", "internet", "backup", "m365", "provider"];
function groupDokuPreview(preview) {
  const contacts = preview.contacts.filter((c) => c.status !== "unveraendert").map((c) => ({ ...c, table: "contacts" }));
  const byCategory = new Map();
  for (const s of preview.systems) {
    if (s.status === "unveraendert") continue;
    const key = s.category || "device";
    if (!byCategory.has(key)) byCategory.set(key, { label: s.categoryLabel || key, items: [] });
    byCategory.get(key).items.push({ ...s, table: "systems" });
  }
  const systemGroups = DOKU_CATEGORY_ORDER.filter((k) => byCategory.has(k)).map((k) => byCategory.get(k));
  return [{ label: "Ansprechpartner", items: contacts }, ...systemGroups].filter((g) => g.items.length > 0);
}
function dokuFieldSummary(table, fields) {
  return table === "contacts"
    ? `${fields.name || "—"} — ${fields.role || "—"}`
    : [fields.name, fields.kind, fields.location].filter(Boolean).join(" · ");
}
function dokuImportItemHtml(it) {
  const key = `${it.table}:${it.source_key}`;
  const summary = dokuFieldSummary(it.table, it.fields);
  const before = it.existing ? dokuFieldSummary(it.table, it.existing) : null;
  const badge = it.status === "neu" ? `<span class="badge badge-info">neu</span>` : `<span class="badge badge-warn">! geändert</span>`;
  return `<li class="doku-import-item" style="padding:var(--space-2) 0; border-bottom:1px solid var(--border)">
    <label class="check">
      <input type="checkbox" name="doku-import-key" value="${escapeHtml(key)}" checked>
      <span>${escapeHtml(summary)}</span>
    </label>
    ${badge}
    ${before ? `<p class="muted" style="margin:2px 0 0 28px; font-size:var(--fs-xs)">Bisher hier: ${escapeHtml(before)}</p>` : ""}
    ${it.source_url ? `<p style="margin:2px 0 0 28px; font-size:var(--fs-xs)"><a href="${escapeHtml(it.source_url)}" target="_blank" rel="noopener">In doku ansehen ↗</a></p>` : ""}
  </li>`;
}

// Alte "loc:*:admin"-Kontakte, die vor K2 (2026-09-24) übernommen wurden: doku liefert sie nicht
// mehr als Fakt (Domänen-Admin-KONTO, keine Person). Nur eine informative Liste, keine
// Auswahl-Checkbox — nichts wird hier automatisch geschrieben oder gelöscht (Auftrag), der Nutzer
// entfernt so einen Kontakt bei Bedarf selbst über die reguläre Kontaktverwaltung (Reiter Kontakte).
function orphanedContactsHtml(orphaned) {
  if (!orphaned || orphaned.length === 0) return "";
  return `<section class="card" style="margin-bottom:var(--space-3)">
    <div class="card-head"><h2>Nicht mehr in der Quelle</h2></div>
    <p class="muted" style="margin:var(--space-2) 0 var(--space-2)">Diese Kontakte kamen früher aus dem Domänen-Admin-Konto je Standort — doku liefert sie seither nicht mehr. Sie werden nicht automatisch entfernt; bei Bedarf bitte selbst im Reiter „Kontakte" löschen.</p>
    <ul style="list-style:none; margin:0; padding:0">${orphaned
      .map((c) => `<li style="padding:var(--space-2) 0; border-bottom:1px solid var(--border)">${escapeHtml(c.name || "—")} — ${escapeHtml(c.role || "—")}</li>`)
      .join("")}</ul>
  </section>`;
}

async function openDokuImportDialog(customerId) {
  let preview;
  try {
    preview = await api(`/api/customers/${customerId}/doku-import/preview`);
  } catch (err) {
    stackDialog.error(err.message || "doku ist gerade nicht erreichbar.");
    return;
  }
  const groups = groupDokuPreview(preview);
  const orphaned = preview.orphanedContacts || [];
  if (groups.length === 0 && orphaned.length === 0) {
    stackDialog.notice("Keine neuen oder geänderten Fakten in der Dokumentation gefunden.");
    return;
  }
  const overlay = openDialog(
    `<h2>Aus doku übernehmen</h2>
     <form id="doku-import-form">
       <p class="muted">Vorschau der Fakten aus der Dokumentation — nie Passwörter. Ausgewählte Einträge werden als Kontakt bzw. System angelegt oder aktualisiert; alles andere bleibt unverändert.</p>
       ${groups.length > 0 ? `<div class="cluster" style="margin:var(--space-2) 0">
         <button type="button" class="btn btn-ghost" id="doku-select-all">Alle auswählen</button>
         <button type="button" class="btn btn-ghost" id="doku-select-none">Keine auswählen</button>
       </div>` : ""}
       ${groups
         .map(
           (g) => `<section class="card" style="margin-bottom:var(--space-3)">
              <div class="card-head"><h2>${escapeHtml(g.label)}</h2></div>
              <ul style="list-style:none; margin:var(--space-2) 0 0; padding:0">${g.items.map(dokuImportItemHtml).join("")}</ul>
            </section>`
         )
         .join("")}
       ${orphanedContactsHtml(orphaned)}
       <p id="doku-import-error" class="field-error" role="alert"></p>
       <div class="actions">
         <button type="button" class="btn btn-ghost" id="doku-import-cancel">${groups.length > 0 ? "Abbrechen" : "Schließen"}</button>
         ${groups.length > 0 ? `<button type="submit" class="btn btn-primary">Ausgewählte übernehmen</button>` : ""}
       </div>
     </form>`,
    { wide: true }
  );
  overlay.querySelector("#doku-import-cancel").addEventListener("click", () => overlay.close());
  // Ohne neue/geänderte Fakten (nur die "Nicht mehr in der Quelle"-Liste) gibt es weder die
  // Auswahl-Knöpfe noch den Absenden-Knopf — nur "Schließen" oben.
  overlay.querySelector("#doku-select-all")?.addEventListener("click", () => {
    overlay.querySelectorAll('input[name="doku-import-key"]').forEach((cb) => (cb.checked = true));
  });
  overlay.querySelector("#doku-select-none")?.addEventListener("click", () => {
    overlay.querySelectorAll('input[name="doku-import-key"]').forEach((cb) => (cb.checked = false));
  });
  overlay.querySelector("#doku-import-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (groups.length === 0) return;
    const errEl = overlay.querySelector("#doku-import-error");
    errEl.textContent = "";
    const keys = [...overlay.querySelectorAll('input[name="doku-import-key"]:checked')].map((cb) => cb.value);
    if (keys.length === 0) {
      errEl.textContent = "Bitte mindestens einen Eintrag auswählen.";
      return;
    }
    const btn = overlay.querySelector('button[type="submit"]');
    btn.classList.add("is-busy");
    try {
      const result = await api(`/api/customers/${customerId}/doku-import/apply`, { method: "POST", body: { keys } });
      overlay.close();
      const rest = result.openCount ? ` ${result.openCount} ${result.openCount === 1 ? "Änderung bleibt" : "Änderungen bleiben"} offen.` : "";
      stackDialog.notice(`${result.added} neu übernommen, ${result.updated} aktualisiert.${rest}`);
      if (activeCustomerId === customerId) await renderCustomer(customerId);
    } catch (err) {
      errEl.textContent = err.message;
      btn.classList.remove("is-busy");
    }
  });
}

// --- Druck: Notfallkarte -----------------------------------------------------------------------
const CARD_STEPS = [
  "Ruhe bewahren – nichts überstürzen, nichts „schnell noch“ ausprobieren.",
  "Betroffene Geräte vom Netz trennen: Netzwerkkabel ziehen, WLAN aus. Geräte NICHT ausschalten.",
  "Sofort anrufen – in der Reihenfolge unten. Nicht erreichbar? Nächste Nummer.",
  "Festhalten: Was ist passiert? Seit wann? Welche Geräte? Foto vom Bildschirm machen.",
  "Keine Lösegeldforderung beantworten, keine Passwörter eingeben, nichts löschen.",
];

function printToolbar(customerId, extraHtml = "") {
  return `<div class="toolbar print-toolbar no-print">
    <a class="btn btn-ghost" href="#/kunden/${customerId}">← Zurück zum Kunden</a>
    ${extraHtml}
    <span class="spacer"></span>
    <button type="button" class="btn btn-primary" id="print-btn">${ICON_PRINT} Drucken</button>
  </div>`;
}
function wirePrint() {
  view.querySelector("#print-btn").addEventListener("click", () => window.print());
}

async function renderCard(id, format) {
  const hb = await api(`/api/customers/${id}/handbook`);
  const c = hb.customer;
  const isDl = format === "dl";
  view.innerHTML = `
    ${printToolbar(id, `<nav class="tabs is-pills" aria-label="Format" style="margin:0">
      <a class="tab-btn ${!isDl ? "active" : ""}" ${!isDl ? 'aria-current="page"' : ""} href="#/kunden/${id}/karte">A4</a>
      <a class="tab-btn ${isDl ? "active" : ""}" ${isDl ? 'aria-current="page"' : ""} href="#/kunden/${id}/karte/dl">DIN lang</a>
    </nav>`)}
    <article class="print-sheet emergency-card ${isDl ? "is-dl" : ""}" lang="de">
      <h1>IT-Notfallkarte</h1>
      <p class="customer-line"><strong>${escapeHtml(c.name)}</strong>${c.address ? ` · ${escapeHtml(c.address)}` : ""}</p>
      <h2>Im Notfall</h2>
      <ol class="card-steps">${CARD_STEPS.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ol>
      <h2 class="call-heading">${ICON_PHONE} Sofort anrufen – in dieser Reihenfolge</h2>
      ${
        hb.contacts.length === 0
          ? `<p>Noch keine Kontakte hinterlegt.</p>`
          : `<ol class="call-list">${hb.contacts
              .map(
                (k, i) => `<li>
                  <span class="call-nr num">${i + 1}.</span>
                  <span class="call-body">
                    <span class="call-head"><span class="call-role">${escapeHtml(k.role)}${k.is_primary ? " · Hauptkontakt" : ""}</span> <span class="call-name">${escapeHtml(k.name)}</span></span>
                    <span class="call-line"><span class="call-phone">${escapeHtml(k.phone)}</span>${k.phone_alt ? ` <span class="call-alt">alt. ${escapeHtml(k.phone_alt)}</span>` : ""}${k.availability ? ` <span class="call-avail">${escapeHtml(k.availability)}</span>` : ""}</span>
                  </span>
                </li>`
              )
              .join("")}</ol>`
      }
      <p class="card-footer">
        <span>Version ${escapeHtml(hb.meta.version || "—")}</span>
        <span>Stand ${fmtDay(hb.meta.last_reviewed_at || hb.generatedAt)}</span>
        <span>Gültig bis ${fmtIsoDay(hb.meta.valid_until)}</span>
        ${hb.meta.storage_note ? `<span class="dl-hide">Handbuch: ${escapeHtml(hb.meta.storage_note)}</span>` : ""}
        ${hb.brandName ? `<span class="dl-hide">Erstellt von ${escapeHtml(hb.brandName)}</span>` : ""}
      </p>
    </article>
  `;
  wirePrint();
}

// --- Druck: Handbuch ---------------------------------------------------------------------------
async function renderHandbook(id) {
  const hb = await api(`/api/customers/${id}/handbook`);
  const c = hb.customer;
  const m = hb.meta;
  view.innerHTML = `
    ${printToolbar(id)}
    <article class="print-sheet handbook" lang="de">
      <section class="cover no-break">
        <p class="section-label">IT-Notfallhandbuch</p>
        <h1>${escapeHtml(c.name)}</h1>
        <p class="customer-line">${escapeHtml(c.address || "")}</p>
        <dl class="facts">
          <div><dt>Version</dt><dd>${escapeHtml(m.version || "—")}</dd></div>
          <div><dt>Stand</dt><dd>${fmtDay(m.last_reviewed_at || hb.generatedAt)}</dd></div>
          <div><dt>Gültig bis</dt><dd>${fmtIsoDay(m.valid_until)}</dd></div>
          <div><dt>Freigegeben durch</dt><dd class="${m.approved_by ? "" : "is-empty"}">${escapeHtml(m.approved_by || "nicht hinterlegt")}</dd></div>
          <div><dt>Freigabestatus</dt><dd>${releaseStatusHtml(hb.release)}</dd></div>
          <div><dt>Aufbewahrung</dt><dd class="${m.storage_note ? "" : "is-empty"}">${escapeHtml(m.storage_note || "nicht hinterlegt")}</dd></div>
          ${hb.brandName ? `<div><dt>Erstellt von</dt><dd>${escapeHtml(hb.brandName)}</dd></div>` : ""}
        </dl>
        ${m.custom_intro ? `<p class="prewrap" style="margin-top:var(--space-5)">${escapeHtml(m.custom_intro)}</p>` : ""}
        <p class="small" style="margin-top:var(--space-5)">Erstellt am ${fmtDateTime(hb.generatedAt)}. Vollständigkeit der Angaben: ${hb.completeness.percent} % (${hb.completeness.complete ? "vollständig" : "lückenhaft"}).</p>
      </section>

      <section class="toc">
        <h2>Inhalt</h2>
        <ol>
          <li>Notfallkontakte und Anrufreihenfolge</li>
          <li>Kritische Systeme und Wiederanlaufplan</li>
          <li>Notfallszenarien und Sofortmaßnahmen</li>
          <li>Anhang: Änderungsprotokoll</li>
        </ol>
      </section>

      <section>
        <h2>1. Notfallkontakte und Anrufreihenfolge</h2>
        <p>Im Notfall in dieser Reihenfolge anrufen. Ist ein Kontakt nicht erreichbar, den nächsten wählen.</p>
        ${
          hb.contacts.length === 0
            ? `<p class="muted">Keine Kontakte hinterlegt.</p>`
            : `<table class="data-table"><caption class="sr-only">Notfallkontakte</caption><thead><tr><th scope="col" class="num">#</th><th scope="col">Rolle</th><th scope="col">Name</th><th scope="col">Telefon</th><th scope="col">E-Mail</th><th scope="col">Erreichbarkeit</th></tr></thead><tbody>${hb.contacts
                .map(
                  (k, i) => `<tr><td class="num">${i + 1}</td><td>${escapeHtml(k.role)}${k.is_primary ? "<br><small>Hauptkontakt</small>" : ""}</td><td>${escapeHtml(k.name)}</td><td class="mono">${escapeHtml(k.phone)}${k.phone_alt ? `<br>${escapeHtml(k.phone_alt)}` : ""}</td><td>${escapeHtml(k.email || "—")}</td><td>${escapeHtml(k.availability || "—")}</td></tr>`
                )
                .join("")}</tbody></table>`
        }
      </section>

      <section>
        <h2>2. Kritische Systeme und Wiederanlaufplan</h2>
        <p>Wiederanlauf in der angegebenen Reihenfolge — erst wenn ein System läuft, das nächste starten. RTO = maximal tolerierbare Ausfallzeit, RPO = maximal tolerierbarer Datenverlust.</p>
        ${
          hb.systems.length === 0
            ? `<p class="muted">Keine Systeme hinterlegt.</p>`
            : `<table class="data-table"><caption class="sr-only">Kritische Systeme</caption><thead><tr><th scope="col" class="num">Reihenfolge</th><th scope="col">System</th><th scope="col">Art</th><th scope="col">Kritikalität</th><th scope="col">Standort</th><th scope="col" class="num">RTO</th><th scope="col" class="num">RPO</th></tr></thead><tbody>${hb.systems
                .map((s, i) => `<tr><td class="num">${i + 1}</td><td>${escapeHtml(s.name)}</td><td>${escapeHtml(s.kind)}</td><td>${escapeHtml(s.criticality)}</td><td>${escapeHtml(s.location || "—")}</td><td class="num">${fmtHours(s.rto_hours)}</td><td class="num">${fmtHours(s.rpo_hours)}</td></tr>`)
                .join("")}</tbody></table>
              ${hb.systems
                .map(
                  (s, i) => `<div class="system-block">
                    <h3>2.${i + 1} ${escapeHtml(s.name)} <span class="small">(${escapeHtml(s.kind)}, Kritikalität ${escapeHtml(s.criticality)})</span></h3>
                    <dl class="facts">
                      ${s.location ? `<div><dt>Standort</dt><dd>${escapeHtml(s.location)}</dd></div>` : ""}
                      ${s.depends_on ? `<div><dt>Abhängig von</dt><dd>${escapeHtml(s.depends_on)}</dd></div>` : ""}
                      ${s.backup_location ? `<div><dt>Sicherung</dt><dd>${escapeHtml(s.backup_location)}</dd></div>` : ""}
                      ${s.notes ? `<div><dt>Hinweise</dt><dd class="prewrap">${escapeHtml(s.notes)}</dd></div>` : ""}
                    </dl>
                    <p class="section-label" style="margin-top:var(--space-2)">Wiederanlaufschritte</p>
                    ${listHtml(s.recovery_steps, "ol")}
                  </div>`
                )
                .join("")}`
        }
      </section>

      <section>
        <h2>3. Notfallszenarien und Sofortmaßnahmen</h2>
        ${
          hb.scenarios.length === 0
            ? `<p class="muted">Keine Szenarien hinterlegt.</p>`
            : hb.scenarios
                .map(
                  (s, i) => `<div class="scenario-block">
                    <h3>3.${i + 1} ${escapeHtml(s.title)}${scenarioKindLabel(s.kind) !== s.title ? ` <span class="small">(${escapeHtml(scenarioKindLabel(s.kind))})</span>` : ""}</h3>
                    <p class="section-label">Sofortmaßnahmen</p>
                    ${listHtml(s.immediate_steps, "ol")}
                    ${s.dont_do ? `<p class="section-label dont-do">Auf keinen Fall</p>${listHtml(s.dont_do, "ul")}` : ""}
                    ${s.escalation ? `<p class="section-label">Eskalation</p><p>${escapeHtml(s.escalation)}</p>` : ""}
                  </div>`
                )
                .join("")
        }
      </section>

      <section>
        <h2>4. Anhang: Änderungsprotokoll</h2>
        ${
          hb.revisions.length === 0
            ? `<p class="muted">Keine Einträge.</p>`
            : `<table class="data-table"><caption class="sr-only">Änderungsprotokoll</caption><thead><tr><th scope="col">Zeitpunkt</th><th scope="col">Wer</th><th scope="col">Was</th></tr></thead><tbody>${hb.revisions
                .slice(0, 50)
                .map((r) => `<tr><td class="num">${fmtDateTime(r.created_at)}</td><td>${escapeHtml(r.actor)}</td><td>${escapeHtml(r.summary)}</td></tr>`)
                .join("")}</tbody></table>`
        }
      </section>
    </article>
  `;
  wirePrint();
}

// Wurzel-Deep-Link ?customer=<uuid> (ohne Hash, z. B. von einer Kundenchip-Aktion) — vor dem
// ersten route()-Aufruf in die Hash-Variante übersetzen, dann normal weiterrouten.
(function redirectRootCustomerDeepLink() {
  if (location.hash) return;
  const params = new URLSearchParams(location.search);
  const customer = params.get("customer");
  if (!customer) return;
  history.replaceState(null, "", location.pathname);
  location.hash = `#/kunden?customer=${encodeURIComponent(customer)}`;
})();

// Rechte (shared/perms-ui.js): deaktiviert Knöpfe mit data-perm, auch in später gerenderten Ansichten.
loadMe().then((me) => window.stackPerms && window.stackPerms.init(me));
route();
