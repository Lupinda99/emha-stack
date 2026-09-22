const view = document.getElementById("view");
let me = { username: "", name: "", email: "", isAdmin: false, emailAvailable: false };
let customersCache = [];
let usersCache = [];
let tagsCache = [];
let templatesCache = [];
let meta = {
  statuses: ["neu", "offen", "wartet_kunde", "geloest", "geschlossen"],
  priorities: ["niedrig", "normal", "hoch", "kritisch"],
  categories: ["Störung", "Anfrage", "Änderung", "Projekt"],
  tagColors: ["grau", "blau", "gruen", "gelb", "rot"],
  limits: { attachmentBytes: 10485760, attachmentsPerRequest: 5, attachmentExtensions: [], checklistItems: 50 },
  mail: { outbound: false, inbound: false },
  pageSize: 50,
};

// textContent/innerHTML escaped nur & < > und geschützte Leerzeichen — Anführungszeichen bleiben
// stehen. Die Formularfelder setzen Fremddaten aber in `value="…"`, wo ein `"` aus dem Attribut
// ausbräche; deshalb hier zusätzlich beide Anführungszeichen.
function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function fmtDate(ts) {
  return ts ? new Date(ts).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "—";
}
function fmtDay(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}
function fmtMinutes(min) {
  if (min == null) return "—";
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
function fmtHours(min) {
  return (min / 60).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + " h";
}
function fmtRemaining(ms) {
  if (ms == null) return "—";
  const abs = Math.abs(ms);
  const h = Math.floor(abs / 3600000);
  const m = Math.floor((abs % 3600000) / 60000);
  const text = h >= 48 ? `${Math.floor(h / 24)} d` : h > 0 ? `${h} h ${m} min` : `${m} min`;
  return ms < 0 ? `−${text}` : text;
}
// Lokaler Kalendertag (nicht toISOString(): das wäre der UTC-Tag und kippt abends um einen Tag).
function localIsoDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function todayIso() {
  return localIsoDay(new Date());
}

function fmtBytes(bytes) {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString("de-DE", { maximumFractionDigits: 0 })} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;
}

async function api(path, opts) {
  const res = await fetch(path, {
    method: opts?.method || "GET",
    headers: opts?.body ? { "content-type": "application/json" } : undefined,
    body: opts?.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
  return data;
}

// Dateien hochladen: multipart, deshalb kein JSON-Header und kein JSON.stringify.
async function apiUpload(path, files) {
  const form = new FormData();
  for (const f of files) form.append("files", f, f.name);
  const res = await fetch(path, { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
  return data;
}

const EYE_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
const PLUS_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';
const PRINT_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"></polyline><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path><rect x="6" y="14" width="12" height="8"></rect></svg>';
const DOWNLOAD_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';
const X_ICON =
  '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
const TRASH_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>';
const CLIP_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"></path></svg>';
const MAIL_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"></rect><polyline points="22 6 12 13 2 6"></polyline></svg>';
const CLOCK_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline></svg>';
const LINK_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"></path><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"></path></svg>';
const BOOK_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>';
const SERVER_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="8" rx="2"></rect><rect x="2" y="13" width="20" height="8" rx="2"></rect><line x1="6" y1="7" x2="6.01" y2="7"></line><line x1="6" y1="17" x2="6.01" y2="17"></line></svg>';

// Masked-by-default field with reveal + copy — standing pattern for anything secret-shaped
// (form links with token), same markup/behavior as status/doku.
function maskedFieldHtml(id, value) {
  return `<div class="input-with-actions">
    <input id="${id}" type="password" class="mono" readonly value="${escapeHtml(value || "")}" aria-label="Meldeformular-Link">
    <button type="button" class="btn-icon reveal-btn" data-target="${id}" title="Anzeigen" aria-label="Anzeigen">${EYE_ICON}</button>
    <button type="button" class="btn-icon copy-btn" data-target="${id}" title="Kopieren" aria-label="Kopieren">${COPY_ICON}</button>
  </div>`;
}
function wireMaskedFields(scopeEl) {
  scopeEl.querySelectorAll(".reveal-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.target);
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      btn.classList.toggle("active", !showing);
      btn.title = showing ? "Anzeigen" : "Verbergen";
    });
  });
  scopeEl.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const input = document.getElementById(btn.dataset.target);
      try {
        await navigator.clipboard.writeText(input.value || "");
        btn.innerHTML = CHECK_ICON;
        setTimeout(() => (btn.innerHTML = COPY_ICON), 1200);
      } catch {
        btn.title = "Kopieren fehlgeschlagen";
      }
    });
  });
}

// --- Beschriftungen und Etiketten ---------------------------------------------------------------
const STATUS_LABELS = { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde", geloest: "Gelöst", geschlossen: "Geschlossen" };
const STATUS_BADGE = { neu: "badge-info", offen: "badge-warn", wartet_kunde: "", geloest: "badge-ok", geschlossen: "" };
const STATUS_SIGN = { neu: "•", offen: "›", wartet_kunde: "…", geloest: "✓", geschlossen: "–" };
const PRIORITY_LABELS = { niedrig: "Niedrig", normal: "Normal", hoch: "Hoch", kritisch: "Kritisch" };
const PRIORITY_BADGE = { niedrig: "", normal: "", hoch: "badge-warn", kritisch: "badge-danger" };
const PRIORITY_SIGN = { niedrig: "↓", normal: "–", hoch: "↑", kritisch: "!!" };
const SLA_LABELS = { verletzt: "✕ SLA verletzt", bald_faellig: "! bald fällig", ok: "✓ im Rahmen", erfuellt: "✓ erfüllt" };
const SLA_BADGE = { verletzt: "badge-danger", bald_faellig: "badge-warn", ok: "badge-ok", erfuellt: "badge-ok" };
// Zeichen vor der Restzeit: der Zustand darf nie allein an der Farbe des Etiketts hängen.
const SLA_SIGN = { verletzt: "✕", bald_faellig: "!", ok: "✓", erfuellt: "✓" };
const SOURCE_LABELS = { intern: "intern", formular: "Meldeformular", email: "E-Mail", wartungsplan: "Wartungsplan" };
const KIND_LABELS = { stundenpaket: "Stundenpaket", flatrate: "Flatrate", einzelabrechnung: "Einzelabrechnung" };
const PERIOD_LABELS = { monat: "je Monat", quartal: "je Quartal", jahr: "je Jahr", einmalig: "einmalig" };
const RENEWAL_LABELS = { abgelaufen: "✕ abgelaufen", laeuft_ab: "! läuft bald ab", ok: "✓ gültig" };
const RENEWAL_CLASS = { abgelaufen: "status-fail", laeuft_ab: "status-warn", ok: "status-ok" };
const LINK_KIND_LABELS = { bezug: "Bezug", duplikat: "Duplikat", blockiert: "Blockiert" };
const INTERVAL_LABELS = { woechentlich: "Wöchentlich", monatlich: "Monatlich", quartal: "Alle drei Monate", jaehrlich: "Jährlich" };
const WEEKDAY_LABELS = { 1: "Montag", 2: "Dienstag", 3: "Mittwoch", 4: "Donnerstag", 5: "Freitag", 6: "Samstag", 7: "Sonntag" };
const TRIGGER_LABELS = { anlage: "Beim Anlegen", inaktiv: "Bei Inaktivität" };

function statusBadge(status) {
  return `<span class="badge ${STATUS_BADGE[status] || ""}">${STATUS_SIGN[status] || ""} ${STATUS_LABELS[status] || status}</span>`;
}
function priorityBadge(priority) {
  return `<span class="badge ${PRIORITY_BADGE[priority] || ""}">${PRIORITY_SIGN[priority] || ""} ${PRIORITY_LABELS[priority] || priority}</span>`;
}
function slaCell(t) {
  const s = t.sla;
  if (!s || !s.worst) return "—";
  if (t.status === "geloest" || t.status === "geschlossen") return `<span class="badge ${SLA_BADGE[s.worst]}">${SLA_LABELS[s.worst]}</span>`;
  const rest = fmtRemaining(s.remainingMs);
  return `<span class="badge ${SLA_BADGE[s.worst]}" title="${SLA_LABELS[s.worst]}">${SLA_SIGN[s.worst] || "✓"} ${rest}</span>`;
}
function userLabel(username) {
  if (!username) return "—";
  const u = usersCache.find((x) => x.username === username);
  return u && u.name ? u.name : username;
}
function customerName(id) {
  const c = customersCache.find((c) => c.id === id);
  return c ? c.name : "—";
}
// Inaktive Kunden (im Kundenstamm deaktiviert) verschwinden aus Auswahlfeldern — außer es ist
// gerade der ausgewählte Wert eines bestehenden Datensatzes, sonst ginge die Zuordnung beim
// Öffnen eines alten Formulars stillschweigend verloren.
function customerOptionsHtml(selected, { empty = "— Kunde wählen —" } = {}) {
  const options = customersCache.filter((c) => c.active !== false || String(c.id) === String(selected));
  return (
    `<option value="">${empty}</option>` +
    options
      .map((c) => `<option value="${c.id}" ${String(selected) === String(c.id) ? "selected" : ""}>${c.number ? `${escapeHtml(c.number)} · ` : ""}${escapeHtml(c.name)}${c.active === false ? " (inaktiv)" : ""}</option>`)
      .join("")
  );
}
function userOptionsHtml(selected, { empty = "— niemand —" } = {}) {
  return `<option value="">${empty}</option>` + usersCache.map((u) => `<option value="${escapeHtml(u.username)}" ${selected === u.username ? "selected" : ""}>${escapeHtml(u.name || u.username)}</option>`).join("");
}
function tagOptionsHtml(selected, { empty = "— Tag wählen —" } = {}) {
  return `<option value="">${empty}</option>` + tagsCache.map((t) => `<option value="${t.id}" ${String(selected) === String(t.id) ? "selected" : ""}>${escapeHtml(t.name)}</option>`).join("");
}
function field(labelHtml, controlHtml, extra = "") {
  return `<div class="field">${labelHtml}${controlHtml}${extra}</div>`;
}
function quotaHtml(usage) {
  if (!usage) return "—";
  if (usage.percent == null) return `<span class="quota-text">${fmtHours(usage.minutesUsed)} verbraucht</span>`;
  const pct = Math.min(usage.percent, 100);
  const cls = usage.exceeded ? "is-over" : usage.percent >= 80 ? "is-warn" : "";
  const word = usage.exceeded ? "überschritten" : usage.percent >= 80 ? "fast aufgebraucht" : "verfügbar";
  return `<div class="quota" role="img" aria-label="${usage.percent} % des Kontingents verbraucht, ${word}">
    <div class="quota-bar"><div class="quota-fill ${cls}" style="width:${pct}%"></div></div>
    <span class="quota-text">${usage.percent.toLocaleString("de-DE")} % · ${fmtHours(usage.minutesUsed)} von ${fmtHours(usage.includedMinutes)} · ${word}</span>
  </div>`;
}

// Tag-Etikett: Farbe ist Verstärkung, der Name steht immer dabei.
function tagBadgeHtml(tag) {
  return `<span class="badge tag-${escapeHtml(tag.color || "grau")}">${escapeHtml(tag.name)}</span>`;
}
function tagListHtml(tags) {
  if (!tags || tags.length === 0) return "";
  return `<span class="tag-list">${tags.map(tagBadgeHtml).join("")}</span>`;
}
// Im Detail zusätzlich mit Entfernen-Knopf — ein echter <button>, also auch mit der Tastatur.
function tagChipHtml(tag) {
  return `<span class="badge tag-${escapeHtml(tag.color || "grau")} tag-chip">${escapeHtml(tag.name)}<button type="button" class="tag-remove" data-tag="${tag.id}" aria-label="Tag ${escapeHtml(tag.name)} entfernen" title="Entfernen">${X_ICON}</button></span>`;
}

async function loadCustomers() {
  const data = await api("/api/customers");
  customersCache = data.customers;
  return customersCache;
}
async function loadUsers() {
  const data = await api("/api/users");
  usersCache = data.users;
  return usersCache;
}
async function loadTags() {
  const data = await api("/api/tags");
  tagsCache = data.tags;
  return tagsCache;
}
async function loadTemplates() {
  const data = await api("/api/templates");
  templatesCache = data.templates;
  return templatesCache;
}
// Für den Vertragsfilter der Ticketliste. Scheitert der Abruf, bleibt das Auswahlfeld leer statt
// die ganze Liste zu verhindern.
async function loadContracts() {
  try {
    const data = await api("/api/contracts");
    contractsCache = data.contracts || [];
  } catch {
    contractsCache = [];
  }
  return contractsCache;
}

// --- Dialoge ------------------------------------------------------------------------------------
// Fokusfalle, Escape und Fokusrückgabe kommen aus `/shared/dialog.js` (`window.stackDialog`) statt
// aus einer eigenen Abschrift — das war in sieben Apps dasselbe Muster (Review 1 Frontend, B10).
//
// shared/dialog.js kennt bewusst nur EINE Ebene. Diese App öffnet an einer Stelle zwei (der
// Zusammenführen-Dialog lässt die Bestätigung darüber aufgehen), deshalb führt sie hier einen
// kleinen Stapel und hängt die Falle beim Schließen der oberen Ebene wieder an die darunter.
let dialogSeq = 0;
const dialogStack = [];

function trapDialog(entry) {
  if (!window.stackDialog) return;
  window.stackDialog.trap(entry.card, { onClose: () => entry.overlay.remove(), returnFocusTo: entry.opener });
}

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
  const entry = { overlay, card, opener };
  const remove = overlay.remove.bind(overlay);
  overlay.remove = () => {
    remove();
    const i = dialogStack.indexOf(entry);
    if (i >= 0) dialogStack.splice(i, 1);
    const below = dialogStack[dialogStack.length - 1];
    if (below) {
      // Zurück auf die Ebene darunter: erst den Fokus dorthin, dann die Falle wieder anhängen
      // (trap() löst die obere Ebene ohne Fokusrückgabe ab, deshalb diese Reihenfolge).
      if (opener && opener.isConnected && typeof opener.focus === "function") opener.focus();
      trapDialog(below);
    } else if (window.stackDialog) {
      window.stackDialog.release(); // gibt den Fokus an den Öffner zurück
    } else if (opener && opener.isConnected && typeof opener.focus === "function") {
      opener.focus();
    }
  };
  overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
  // Notbehelf, solange/falls shared/dialog.js nicht geladen ist: wenigstens Escape. Sobald die
  // Falle steht, behandelt sie Escape im Capture-Lauf und dieser Zuhörer kommt nie zum Zug.
  overlay.addEventListener("keydown", (e) => {
    if (window.stackDialog) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); overlay.remove(); }
  });
  document.body.appendChild(overlay);
  dialogStack.push(entry);
  // Der Fokus geht zuerst ins Panel (der Aufrufer weiß, was das sinnvolle erste Element ist),
  // danach merkt sich die Falle mit `returnFocusTo` den echten Öffner.
  const first = overlay.querySelector("input, select, textarea, button");
  if (first) first.focus();
  trapDialog(entry);
  return overlay;
}

// Ein Ansichtswechsel räumt alle Ebenen ab — sonst bliebe die Falle an einem Panel hängen, das
// nicht mehr im Dokument steht.
function closeAllDialogs() {
  while (dialogStack.length) dialogStack[dialogStack.length - 1].overlay.remove();
  document.querySelectorAll(".overlay").forEach((o) => o.remove());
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
function showFormError(overlay, message) {
  const el = overlay.querySelector(".form-error");
  if (el) { el.textContent = message; el.hidden = !message; }
}

// Jeder Dialog verdrahtet dasselbe: „Abbrechen" schließt, Absenden ruft `onSubmit`. Ein Fehler
// daraus bleibt IM Dialog stehen (der Nutzer soll seine Eingaben behalten) — geschlossen wird
// nur, wenn onSubmit selbst schließt.
function wireDialogForm(overlay, formSelector, onSubmit) {
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector(formSelector).addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await onSubmit();
    } catch (err) {
      showFormError(overlay, err.message);
    }
  });
}

// Anlegen oder Speichern: ein neuer Datensatz geht per POST an die Sammlung, ein bestehender
// per PUT an seine Kennung.
function saveRecord(collectionPath, existing, body) {
  if (existing) return api(`${collectionPath}/${existing.id}`, { method: "PUT", body });
  return api(collectionPath, { method: "POST", body });
}

// Kurze Rückmeldung, die einen Neuaufbau der Ansicht überlebt (z. B. „Antwort gesendet"). Wird
// beim nächsten render() oben in die Ansicht gesetzt und dann verbraucht.
let pendingFlash = null;
function flash(message, kind = "ok") {
  pendingFlash = { message, kind };
}
function drainFlash() {
  if (!pendingFlash) return;
  const { message, kind } = pendingFlash;
  pendingFlash = null;
  view.insertAdjacentHTML("afterbegin", `<p class="callout callout-${kind === "warn" ? "warn" : "ok"}" role="status">${escapeHtml(message)}</p>`);
}

// --- Routing (Hash) -----------------------------------------------------------------------------
// Sichtbar sind fünf Reiter: vier Arbeitsansichten und der Sammelreiter „Verwaltung". Dessen vier
// Unterpunkte behalten ihre bisherigen Adressen (#/customers, #/report, #/stats, #/admin) — ein
// alter Link, ein Lesezeichen oder eine E-Mail von gestern landet weiterhin genau dort, nur eben
// mit der Pillenleiste darüber. #/verwaltung öffnet den zuletzt benutzten Unterpunkt.
const TABS = ["overview", "tickets", "board", "contracts", "verwaltung", "customers", "report", "stats", "admin", "new"];
// Unterpunkt -> Reiter, unter dem er hängt.
const SUBTAB_PARENT = { customers: "verwaltung", report: "verwaltung", stats: "verwaltung", admin: "verwaltung" };
const ADMIN_SECTIONS = [
  { key: "customers", label: "Kunden", adminOnly: false },
  { key: "report", label: "Leistungsnachweis", adminOnly: false },
  { key: "stats", label: "Berichte", adminOnly: false },
  { key: "admin", label: "Einstellungen", adminOnly: true },
];
let activeTab = "overview";
let activeSection = "customers";
let activeTicketId = null;

// Query-Teil (z. B. "?customer=5") getrennt vom Pfad, damit ein von außen geöffneter Link wie
// "#/tickets?customer=5" (Cockpit-Kachel im Kundenstamm) nicht auf "overview" zurückfällt, weil
// "tickets?customer=5" kein bekannter Tab ist.
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [pathPart, queryPart] = raw.split("?");
  const [tab, id] = pathPart.split("/");
  return { tab: TABS.includes(tab) ? tab : "overview", id: id ? Number(id) : null, query: queryPart || "" };
}
function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

// Kundenparameter eines Deep-Links. Verbindlich ist seit dem Console-Vertrag die ZENTRALE Kennung
// (uuid); eine reine Zahl bleibt aus Kompatibilität die lokale Kennung. Gesucht wird in beiden
// Quellen: `?customer=` vor dem Rautezeichen (die Shell hängt es an Navigationslinks) und im
// Query-Teil hinter dem Hash (die Cockpit-Kacheln liefern es so).
function customerParamRaw(hashQuery) {
  const fromHash = hashQuery ? new URLSearchParams(hashQuery).get("customer") : null;
  return fromHash || new URLSearchParams(location.search).get("customer") || "";
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Liefert die LOKALE Kennung als Zeichenkette (für die Auswahlfelder) oder "" — eine uuid, zu der
// es hier keinen Kunden gibt, ergibt bewusst kein Filter statt eines falschen.
async function resolveCustomerParam(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  if (/^\d+$/.test(value)) return value;
  if (!UUID_RE.test(value)) return "";
  await loadCustomers();
  const hit = customersCache.find((c) => c.centralId === value);
  return hit ? String(hit.id) : "";
}

function syncTabAttrs() {
  const parent = SUBTAB_PARENT[activeTab] || activeTab;
  document.querySelectorAll('.tabs[role="tablist"] [role="tab"]').forEach((btn) => {
    const selected = btn.dataset.tab === parent;
    btn.setAttribute("aria-selected", String(selected));
    btn.classList.toggle("active", selected);
    btn.tabIndex = selected ? 0 : -1;
  });
}
function wireTabs() {
  const tablist = document.querySelector('.tabs[role="tablist"]');
  wireTablist(tablist, (tab) => {
    navigate(`#/${tab.dataset.tab}`);
    document.getElementById(tab.id)?.focus();
  });
}

// Pillen-Unternavigation des Sammelreiters. Kein zweites `role="tablist"`: die Pillen sind echte
// Navigationsknöpfe zu eigenen Adressen, kein Umschalten innerhalb einer Seite.
function adminPillsHtml() {
  const sections = ADMIN_SECTIONS.filter((s) => !s.adminOnly || me.isAdmin);
  return `<nav class="tabs is-pills no-print" aria-label="Verwaltung">
    ${sections.map((s) => `<button type="button" class="tab-btn${s.key === activeSection ? " active" : ""}" data-section="${s.key}"${s.key === activeSection ? ' aria-current="page"' : ""}>${s.label}</button>`).join("")}
  </nav>`;
}
function wireAdminPills(scope) {
  scope.querySelectorAll("[data-section]").forEach((b) => b.addEventListener("click", () => navigate(`#/${b.dataset.section}`)));
}

async function render() {
  const { tab, id, query } = parseHash();
  activeTab = tab;
  activeTicketId = tab === "tickets" ? id : null;
  if (ADMIN_SECTIONS.some((s) => s.key === tab)) activeSection = tab;
  // „Einstellungen" ist der einzige Unterpunkt, den nur Administratoren sehen.
  if (activeSection === "admin" && !me.isAdmin) activeSection = "customers";

  const rawCustomer = customerParamRaw(query);
  if (rawCustomer) {
    const localId = await resolveCustomerParam(rawCustomer);
    if (tab === "tickets" && !activeTicketId) ticketFilter = { ...EMPTY_FILTER, customerId: localId };
    else if (tab === "contracts") contractFilter = { customerId: localId };
    else if (tab === "report") reportState = { ...reportState, customerId: localId };
  }

  syncTabAttrs();
  // Ein offener Dialog gehört zur vorigen Ansicht — beim Wechsel (auch per Zurück-Taste) schließen.
  closeAllDialogs();
  view.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Lädt Service-Desk-Ansicht …</span><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
  try {
    if (tab === "new") await renderNewTicketRoute(query);
    else if (tab === "overview") await renderOverview();
    else if (tab === "tickets" && activeTicketId) await renderTicketDetail(activeTicketId);
    else if (tab === "tickets") await renderTickets();
    else if (tab === "board") await renderBoard();
    else if (tab === "contracts") await renderContracts();
    else if (tab === "verwaltung" || SUBTAB_PARENT[tab] === "verwaltung") await renderVerwaltung();
    else await renderOverview();
    drainFlash();
  } catch (err) {
    view.innerHTML = `<p class="field-error">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
}

// Sammelreiter: die gewählte Ansicht wird zuerst gebaut (die bestehenden Renderer schreiben nach
// `view` und verdrahten ihre Ereignisse dabei selbst), danach kommt die Pillenleiste davor.
// insertAdjacentHTML fügt nur neue Knoten ein und rührt die bestehenden nicht an — die Ereignisse
// der Ansicht bleiben also erhalten.
async function renderVerwaltung() {
  if (activeSection === "customers") await renderCustomers();
  else if (activeSection === "report") await renderReport();
  else if (activeSection === "stats") await renderStats();
  else await renderAdmin();
  view.insertAdjacentHTML("afterbegin", adminPillsHtml());
  wireAdminPills(view);
}

// `#/new?customer=<uuid|id>&title=<Text>&source=<monitoring|manual|…>`: öffnet das Anlegen-Formular
// mit vorbelegten Feldern. So verlinken Monitoring-Alarme und der Kundenchip hierher, ohne dass
// eine andere App ein Ticket anlegen dürfte — angelegt wird erst nach Absenden des Formulars.
async function renderNewTicketRoute(query) {
  const params = new URLSearchParams(query || "");
  const customerId = await resolveCustomerParam(customerParamRaw(query));
  const prefill = {
    customerId,
    title: (params.get("title") || "").slice(0, 200),
    source: (params.get("source") || "").slice(0, 40),
  };
  // Die Liste darunter ist die Ansicht, zu der der Dialog gehört — und die bleibt, wenn er
  // abgebrochen wird. Die Adresse wird dabei auf #/tickets gesetzt, damit ein Neuladen nicht
  // erneut den Dialog öffnet.
  activeTab = "tickets";
  syncTabAttrs();
  if (customerId) ticketFilter = { ...EMPTY_FILTER, customerId };
  await renderTickets();
  history.replaceState(null, "", `#/tickets${customerId ? `?customer=${encodeURIComponent(customerParamRaw(query))}` : ""}`);
  openTicketDialog(null, null, prefill);
}

// Ein Anhang in einer Liste: Name, Größe, Herkunft, Download; Löschen nur für den Ersteller
// oder einen Administrator.
function attachmentItemHtml(a) {
  const mayDelete = a.uploadedBy === me.username || me.isAdmin;
  return `<li class="file-item">
    <a href="${a.url}" download>${CLIP_ICON} ${escapeHtml(a.filename)}</a>
    <span class="muted">${fmtBytes(a.size)}${a.uploadedByName ? ` · ${escapeHtml(a.uploadedByName)}` : " · per E-Mail"} · ${fmtDate(a.createdAt)}</span>
    ${mayDelete ? `<button type="button" class="btn-icon attach-del no-print" data-id="${a.id}" title="Anhang löschen" aria-label="Anhang „${escapeHtml(a.filename)}“ löschen">${TRASH_ICON}</button>` : ""}
  </li>`;
}
function wireAttachmentDeletes(scope, onDone, onError) {
  scope.querySelectorAll(".attach-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog("Anhang wirklich löschen? Die Datei wird entfernt."))) return;
    try {
      await api(`/api/attachments/${b.dataset.id}`, { method: "DELETE" });
      onDone();
    } catch (err) {
      onError(err.message);
    }
  }));
}

// --- Ticketliste: Spalten, Dichte, Kartenansicht --------------------------------------------------
// `core: true` = Kernspalte, sie lässt sich nicht abwählen (ohne Nummer, Titel und Status ist die
// Liste unbrauchbar). `mobile: true` = steht auch in der Kartenansicht unter 640 px; alle übrigen
// Zellen tragen `col-desk` und sind dort ausgeblendet, statt neun Felder untereinander zu stapeln.
const TICKET_COLUMNS = [
  { key: "number", label: "Nr.", core: true, mobile: true },
  { key: "title", label: "Titel", core: true, mobile: true },
  { key: "customer", label: "Kunde", mobile: true },
  { key: "status", label: "Status", core: true, mobile: true },
  { key: "priority", label: "Priorität", mobile: true },
  { key: "assignee", label: "Zuständig" },
  { key: "sla", label: "SLA-Rest", mobile: true },
  { key: "category", label: "Kategorie", off: true },
  { key: "source", label: "Quelle", off: true },
  { key: "updated", label: "Aktualisiert" },
];
const TABLE_PREFS_KEY = "tickets.table";
// Spaltenwahl und Dichte sind eine Bequemlichkeit dieses einen Browsers — sie gehören nicht in die
// serverseitigen Prefs. Ein blockierter oder geleerter Speicher darf die Liste nie zerlegen.
function loadTablePrefs() {
  const fallback = { columns: TICKET_COLUMNS.filter((c) => !c.off).map((c) => c.key), compact: false };
  try {
    const raw = JSON.parse(localStorage.getItem(TABLE_PREFS_KEY) || "null");
    if (!raw || typeof raw !== "object") return fallback;
    const known = TICKET_COLUMNS.map((c) => c.key);
    const columns = Array.isArray(raw.columns) ? raw.columns.filter((k) => known.includes(k)) : fallback.columns;
    return { columns: columns.length ? columns : fallback.columns, compact: !!raw.compact };
  } catch {
    return fallback;
  }
}
function saveTablePrefs(prefs) {
  try {
    localStorage.setItem(TABLE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* privates Fenster o. Ä. — die Wahl gilt dann nur für diese Sitzung */
  }
}
let tablePrefs = loadTablePrefs();

function visibleColumns({ showCustomer = true } = {}) {
  return TICKET_COLUMNS.filter((c) => (c.core || tablePrefs.columns.includes(c.key)) && (c.key !== "customer" || showCustomer));
}

function ticketCellHtml(col, t) {
  if (col.key === "number") return `<a href="#/tickets/${t.id}" class="row-link">${escapeHtml(t.label)}</a>`;
  if (col.key === "title") return `<span class="title-text">${escapeHtml(t.title)}</span>${tagListHtml(t.tags)}`;
  if (col.key === "customer") return escapeHtml(t.customerName || "—");
  if (col.key === "status") return statusBadge(t.status);
  if (col.key === "priority") return priorityBadge(t.priority);
  if (col.key === "assignee") return escapeHtml(t.assigneeName || "—");
  if (col.key === "sla") return slaCell(t);
  if (col.key === "category") return escapeHtml(t.category || "—");
  if (col.key === "source") return escapeHtml(SOURCE_LABELS[t.source] || t.source || "—");
  return fmtDate(t.updatedAt);
}

// `selectable` ergänzt eine Auswahlspalte für die Massenaktionen. Das Kästchen ist 24 px groß und
// liegt in einer eigenen Zelle, damit es ein Fingerziel ist und nicht die Zeile öffnet.
function ticketTableHtml(tickets, { showCustomer = true, selectable = false, caption = "Ticketliste" } = {}) {
  const cols = visibleColumns({ showCustomer });
  const cls = `data-table is-cards${tablePrefs.compact ? " is-compact" : ""}`;
  return `<div class="table-wrap"><table class="${cls}">
    <caption class="sr-only">${escapeHtml(caption)}</caption>
    <thead><tr>${selectable ? `<th scope="col" class="select-cell"><label class="sr-only" for="bulk-all">Alle auswählen</label><input type="checkbox" id="bulk-all" class="bulk-all"></th>` : ""}${cols
      .map((c) => `<th scope="col"${c.mobile ? "" : ' class="col-desk"'}>${c.label}</th>`)
      .join("")}</tr></thead>
    <tbody>${tickets
      .map(
        (t) => `<tr class="ticket-row" data-id="${t.id}">
      ${selectable ? `<td class="select-cell"><label class="sr-only" for="bulk-${t.id}">${escapeHtml(t.label)} auswählen</label><input type="checkbox" id="bulk-${t.id}" class="bulk-box" data-id="${t.id}"></td>` : ""}
      ${cols
        .map((c) => {
          const classes = [c.key === "number" ? "ticket-number" : "", c.key === "title" ? "title-cell" : "", c.key === "updated" ? "date-cell" : "", c.mobile ? "" : "col-desk"].filter(Boolean).join(" ");
          return `<td data-label="${escapeHtml(c.label)}"${classes ? ` class="${classes}"` : ""}${c.key === "title" ? ` title="${escapeHtml(t.title)}"` : ""}>${ticketCellHtml(c, t)}</td>`;
        })
        .join("")}
    </tr>`
      )
      .join("")}</tbody>
  </table></div>`;
}
// Die erste Zelle ist ein echter Link — Strg-Klick, mittlere Maustaste und „Link in neuem Tab
// öffnen" funktionieren damit von selbst, und ein Screenreader liest einen benannten Link statt
// einer namenlosen Zeile. `tabindex` und der eigene Enter/Leertaste-Behandler auf der <tr>
// entfallen, der Link ist ohnehin fokussierbar.
//
// Die ganze Zeile bleibt klickbar, aber rein über CSS: `.row-link::after` spannt eine unsichtbare
// Fläche über die Zeile (shared/tokens.css), Bedienelemente derselben Zeile werden darüber
// angehoben. Ein zusätzlicher Klick-Zuhörer auf der <tr> wäre toter Code — sein Klickziel ist
// immer schon der <a> (Review 1 Frontend, B20), deshalb gibt es ihn hier nicht mehr.

// Spaltenwahl und Dichte, als Menü neben der Ticketzahl.
function tableMenuHtml() {
  return `<div class="table-menu no-print">
    <button type="button" class="btn btn-ghost btn-sm" id="cols-btn" aria-expanded="false" aria-haspopup="true" aria-controls="cols-panel">Spalten &amp; Dichte</button>
    <div class="table-menu-panel hidden" id="cols-panel" role="group" aria-label="Spalten und Dichte">
      <p class="muted">Nr., Titel und Status bleiben immer sichtbar.</p>
      ${TICKET_COLUMNS.filter((c) => !c.core)
        .map((c) => `<label class="check-line"><input type="checkbox" class="col-box" data-key="${c.key}" ${tablePrefs.columns.includes(c.key) ? "checked" : ""}> ${c.label}</label>`)
        .join("")}
      <hr>
      <label class="check-line"><input type="checkbox" id="density-box" ${tablePrefs.compact ? "checked" : ""}> Kompakte Darstellung</label>
    </div>
  </div>`;
}
function wireTableMenu(onChange) {
  const btn = document.getElementById("cols-btn");
  const panel = document.getElementById("cols-panel");
  if (!btn || !panel) return;
  const setOpen = (open) => { panel.classList.toggle("hidden", !open); btn.setAttribute("aria-expanded", String(open)); };
  btn.addEventListener("click", () => setOpen(panel.classList.contains("hidden")));
  // Escape und der Klick daneben hängen am Dokument, weil sie außerhalb des Menüs passieren.
  // Beim nächsten Neuzeichnen ist das Panel nicht mehr im Dokument — dann trägt sich der Hörer
  // selbst wieder aus, statt sich mit jeder Ansicht zu vervielfachen.
  const onKey = (e) => {
    if (!panel.isConnected) { document.removeEventListener("keydown", onKey); return; }
    if (e.key === "Escape" && !panel.classList.contains("hidden")) { setOpen(false); btn.focus(); }
  };
  const onClickAway = (e) => {
    if (!panel.isConnected) { document.removeEventListener("click", onClickAway); return; }
    if (!e.target.closest(".table-menu")) setOpen(false);
  };
  document.addEventListener("keydown", onKey);
  document.addEventListener("click", onClickAway);
  panel.querySelectorAll(".col-box").forEach((box) =>
    box.addEventListener("change", () => {
      const key = box.dataset.key;
      tablePrefs.columns = box.checked ? [...new Set([...tablePrefs.columns, key])] : tablePrefs.columns.filter((k) => k !== key);
      saveTablePrefs(tablePrefs);
      onChange();
    })
  );
  document.getElementById("density-box")?.addEventListener("change", (e) => {
    tablePrefs.compact = e.target.checked;
    saveTablePrefs(tablePrefs);
    onChange();
  });
}

// --- Übersicht ----------------------------------------------------------------------------------
// Der Server kappt die Listen bei 50 Zeilen, die Zähler bleiben vollständig — das Suffix sagt es.
function listCap(total, list) {
  return total > list.length ? ` · erste ${list.length} angezeigt` : "";
}

async function renderOverview() {
  const [dash] = await Promise.all([api("/api/dashboard"), loadCustomers(), loadUsers()]);
  const total = Object.values(dash.byStatus).reduce((a, b) => a + b, 0);
  if (total === 0) {
    view.innerHTML = `<div class="empty-state">
      <h2>Noch keine Tickets</h2>
      <p>Der Service Desk nimmt Störungen und Anfragen der Kunden als Tickets auf, überwacht Reaktions- und Lösungszeiten und erfasst die Arbeitszeit für den Leistungsnachweis. Zuerst einen Kunden anlegen, dann das erste Ticket.</p>
      ${customersCache.length === 0 ? `<button type="button" class="btn btn-primary" id="empty-customer-btn">Ersten Kunden anlegen</button>` : `<button type="button" class="btn btn-primary" id="empty-ticket-btn">Erstes Ticket anlegen</button>`}
    </div>`;
    document.getElementById("empty-customer-btn")?.addEventListener("click", () => openCustomerDialog(null));
    document.getElementById("empty-ticket-btn")?.addEventListener("click", () => openTicketDialog());
    return;
  }
  const kpi = (label, value, cls, hash) => `<li><button type="button" class="kpi ${cls}" data-hash="${hash}"><span class="kpi-value">${value}</span><span class="kpi-label">${label}</span></button></li>`;
  view.innerHTML = `
    <ul class="kpi-grid" aria-label="Kennzahlen">
      ${kpi("Offen gesamt", dash.openTotal, "", "#/tickets")}
      ${kpi("Neu", dash.byStatus.neu, dash.byStatus.neu > 0 ? "is-warn" : "is-neutral", "#/tickets?status=neu")}
      ${kpi("In Arbeit", dash.byStatus.offen, "is-neutral", "#/tickets?status=offen")}
      ${kpi("Wartet auf Kunde", dash.byStatus.wartet_kunde, "is-neutral", "#/tickets?status=wartet_kunde")}
      ${kpi("SLA verletzt", dash.slaViolatedCount, dash.slaViolatedCount > 0 ? "is-danger" : "is-ok", "#/tickets?sla=verletzt")}
      ${kpi("SLA bald fällig", dash.slaSoonCount, dash.slaSoonCount > 0 ? "is-warn" : "is-ok", "#/tickets?sla=bald_faellig")}
      ${kpi("Nicht zugewiesen", dash.unassignedCount, dash.unassignedCount > 0 ? "is-warn" : "is-ok", "#/tickets?open=1&unassigned=1")}
      ${kpi("Gelöst (7 Tage)", dash.resolvedLast7, "is-ok", "#/tickets?status=geloest")}
    </ul>
    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>SLA verletzt</h2><span class="muted">${dash.slaViolatedCount} Ticket(s)${listCap(dash.slaViolatedCount, dash.slaViolated)}</span></div>
      ${dash.slaViolated.length === 0 ? `<p class="muted">✓ Keine Frist überschritten.</p>` : ticketTableHtml(dash.slaViolated)}
    </section>
    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Mir zugewiesen</h2><span class="muted">${dash.mineCount} offen${listCap(dash.mineCount, dash.mine)}</span></div>
      ${dash.mine.length === 0 ? `<p class="muted">Keine offenen Tickets für ${escapeHtml(me.name || me.username || "mich")}.</p>` : ticketTableHtml(dash.mine)}
    </section>
    ${dash.overdue.length > 0 ? `<section class="card" style="margin-top:var(--space-5);"><div class="card-head"><h2>Fälligkeitsdatum überschritten</h2><span class="muted">${dash.overdueCount}${listCap(dash.overdueCount, dash.overdue)}</span></div>${ticketTableHtml(dash.overdue)}</section>` : ""}
  `;
  // Eine Kennzahl ist ein Filter: der Klick setzt genau den Filter, den die Kachel zählt, und
  // öffnet damit die Liste. `open=1` heißt „alle offenen" (dasselbe Wort wie im Auswahlfeld).
  view.querySelectorAll(".kpi").forEach((b) => b.addEventListener("click", () => {
    const [hash, query] = b.dataset.hash.split("?");
    ticketFilter = { ...EMPTY_FILTER };
    if (query) {
      const params = new URLSearchParams(query);
      if (params.get("open") === "1") ticketFilter.status = "open";
      for (const key of ["status", "sla", "unassigned", "dueToday", "unbilled"]) {
        const v = params.get(key);
        if (v) ticketFilter[key] = v;
      }
    }
    navigate(hash);
  }));
}

// --- Tickets ------------------------------------------------------------------------------------
const EMPTY_FILTER = {
  status: "", customerId: "", assignee: "", q: "",
  // „Weitere Filter" — sie stecken im aufklappbaren Bereich und erscheinen als entfernbare Chips.
  priority: "", tagId: "", category: "", contractId: "", source: "", from: "", to: "",
  // Von den gespeicherten Ansichten gesetzt, ohne eigenes Bedienelement in der Leiste.
  unassigned: "", sla: "", dueToday: "", unbilled: "",
  sort: "updated", dir: "desc", page: 1,
};
// Felder, die als Chip auftauchen, mit ihrer Beschriftung. Reihenfolge = Reihenfolge der Chips.
const EXTRA_FILTERS = [
  { key: "priority", label: "Priorität", value: (v) => PRIORITY_LABELS[v] || v },
  { key: "tagId", label: "Tag", value: (v) => (tagsCache.find((t) => String(t.id) === String(v)) || {}).name || v },
  { key: "category", label: "Kategorie", value: (v) => v },
  { key: "contractId", label: "Vertrag", value: (v) => (contractsCache.find((c) => String(c.id) === String(v)) || {}).name || v },
  { key: "source", label: "Quelle", value: (v) => SOURCE_LABELS[v] || v },
  { key: "from", label: "Angelegt ab", value: (v) => fmtDay(v) },
  { key: "to", label: "Angelegt bis", value: (v) => fmtDay(v) },
  { key: "unassigned", label: "Zuständigkeit", value: () => "nicht zugewiesen" },
  { key: "sla", label: "SLA", value: (v) => (v === "verletzt" ? "verletzt" : "bald fällig") },
  { key: "dueToday", label: "Fälligkeit", value: () => "heute" },
  { key: "unbilled", label: "Abrechnung", value: () => "gelöst, Zeit offen" },
];
let ticketFilter = { ...EMPTY_FILTER };
let filterPanelOpen = false;
let contractsCache = [];

// Gespeicherte Ansichten. Die sechs festen stehen im Code (sie leiten sich aus Feldern ab, die es
// ohnehin gibt); eigene kommen aus den Console-Prefs, ersatzweise aus dem lokalen Speicher.
function builtinViews() {
  return [
    { key: "mine", name: "Meine offenen", filter: { status: "open", assignee: me.username || "" } },
    { key: "unassigned", name: "Nicht zugewiesen", filter: { status: "open", unassigned: "1" } },
    { key: "sla", name: "SLA kritisch", filter: { sla: "verletzt" } },
    { key: "waiting", name: "Wartet auf Kunde", filter: { status: "wartet_kunde" } },
    { key: "due", name: "Heute fällig", filter: { status: "open", dueToday: "1" } },
    { key: "unbilled", name: "Gelöst, nicht abgerechnet", filter: { unbilled: "1" } },
  ];
}

const SAVED_VIEWS_KEY = "tickets.savedFilters";
let savedViews = [];
let savedViewsLocalOnly = false;
// Gespeicherte Ansichten liegen serverseitig in den Console-Prefs (`savedFilters.tickets`). Gibt es
// die Console-API auf diesem Host nicht (statischer Betrieb, 404), fällt die Ansicht auf den
// lokalen Speicher zurück — und sagt das auch, statt still nur in diesem Browser zu wirken.
async function loadSavedViews() {
  try {
    const res = await fetch("/api/console/prefs", { headers: { accept: "application/json" } });
    if (res.ok) {
      const data = await res.json();
      const list = ((data.savedFilters || {}).tickets) || [];
      savedViews = Array.isArray(list) ? list.filter((v) => v && v.name) : [];
      savedViewsLocalOnly = false;
      return;
    }
  } catch {
    /* kein Netz zur Console — unten weiter mit dem lokalen Speicher */
  }
  savedViewsLocalOnly = true;
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_VIEWS_KEY) || "[]");
    savedViews = Array.isArray(raw) ? raw.filter((v) => v && v.name) : [];
  } catch {
    savedViews = [];
  }
}
async function persistSavedViews() {
  if (!savedViewsLocalOnly) {
    try {
      const res = await fetch("/api/console/prefs", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ savedFilters: { tickets: savedViews } }),
      });
      if (res.ok) return true;
    } catch {
      /* siehe unten */
    }
    savedViewsLocalOnly = true;
  }
  try {
    localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(savedViews));
    return true;
  } catch {
    return false;
  }
}

// Filter -> Abfragezeichenkette (ohne Seite), damit sich eine Ansicht als Text speichern und
// später wieder einlesen lässt.
function filterToQuery(filter) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filter)) {
    if (k === "page" || !v) continue;
    params.set(k, String(v));
  }
  return params.toString();
}
function queryToFilter(query) {
  const params = new URLSearchParams(query || "");
  const out = { ...EMPTY_FILTER };
  for (const key of Object.keys(EMPTY_FILTER)) {
    if (key === "page") continue;
    const v = params.get(key);
    if (v) out[key] = v;
  }
  return out;
}
function sameFilter(a, b) {
  return filterToQuery(a) === filterToQuery({ ...EMPTY_FILTER, ...b });
}

function savedViewsHtml() {
  const views = [...builtinViews(), ...savedViews.map((v, i) => ({ key: `own-${i}`, name: v.name, filter: queryToFilter(v.query), own: true, index: i }))];
  return `<div class="chips view-chips no-print" role="group" aria-label="Gespeicherte Ansichten">
    <span class="chip-group-label">Ansichten</span>
    ${views
      .map((v) => `<button type="button" class="chip view-chip" data-view="${v.key}" aria-pressed="${sameFilter(ticketFilter, v.filter)}">${escapeHtml(v.name)}${v.own ? `<span class="sr-only"> (eigene Ansicht)</span>` : ""}</button>`)
      .join("")}
    <button type="button" class="chip" id="save-view-btn">${PLUS_ICON} Ansicht speichern</button>
    ${savedViewsLocalOnly ? `<span class="muted" style="font-size:var(--fs-xs)">nur in diesem Browser gespeichert</span>` : ""}
  </div>`;
}

function activeExtraChips() {
  return EXTRA_FILTERS.filter((f) => ticketFilter[f.key]).map((f) => ({ ...f, raw: ticketFilter[f.key] }));
}

async function renderTickets() {
  await Promise.all([loadCustomers(), loadUsers(), loadTags(), loadTemplates(), loadContracts(), loadSavedViews()]);
  const params = new URLSearchParams();
  if (ticketFilter.status === "open") params.set("open", "1");
  else if (ticketFilter.status) params.set("status", ticketFilter.status);
  for (const k of ["customerId", "assignee", "priority", "tagId", "category", "contractId", "source", "from", "to", "unassigned", "sla", "dueToday", "unbilled", "q", "sort", "dir"]) {
    if (ticketFilter[k]) params.set(k, ticketFilter[k]);
  }
  params.set("page", ticketFilter.page);
  const data = await api(`/api/tickets?${params}`);
  const chips = activeExtraChips();

  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">Tickets <span class="muted">(${data.total})</span></h2>
      <span class="spacer"></span>
      ${tableMenuHtml()}
      ${templatesCache.length > 0 ? `<button type="button" class="btn btn-ghost" id="new-from-template-btn">Neu aus Vorlage</button>` : ""}
      <button type="button" class="btn btn-primary" id="new-ticket-btn">${PLUS_ICON} Ticket anlegen</button>
    </div>
    ${savedViewsHtml()}
    <form class="filter-bar" id="filter-form" aria-label="Filter">
      <label class="sr-only" for="f-status">Status</label>
      <select id="f-status"><option value="">Alle Status</option><option value="open" ${ticketFilter.status === "open" ? "selected" : ""}>Alle offenen</option>${meta.statuses.map((s) => `<option value="${s}" ${ticketFilter.status === s ? "selected" : ""}>${STATUS_LABELS[s]}</option>`).join("")}</select>
      <label class="sr-only" for="f-customer">Kunde</label>
      <select id="f-customer">${customerOptionsHtml(ticketFilter.customerId, { empty: "Alle Kunden" })}</select>
      <label class="sr-only" for="f-assignee">Zuständig</label>
      <select id="f-assignee">${userOptionsHtml(ticketFilter.assignee, { empty: "Alle Zuständigen" })}</select>
      <label class="sr-only" for="f-q">Suche</label>
      <input id="f-q" type="search" placeholder="Suche: Titel, Text, Melder, T-1001" value="${escapeHtml(ticketFilter.q)}">
      <button type="button" class="btn btn-ghost btn-sm" id="more-btn" aria-expanded="${filterPanelOpen}" aria-controls="more-panel">Weitere Filter${chips.length ? ` (${chips.length})` : ""}</button>
      <button type="button" class="btn btn-ghost btn-sm" id="f-reset">Zurücksetzen</button>
    </form>
    <div class="filter-more${filterPanelOpen ? "" : " hidden"}" id="more-panel">
      <div class="field-row">
        ${field(`<label for="f-priority">Priorität</label>`, `<select id="f-priority"><option value="">Alle Prioritäten</option>${meta.priorities.map((p) => `<option value="${p}" ${ticketFilter.priority === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>`)}
        ${field(`<label for="f-tag">Tag</label>`, `<select id="f-tag">${tagOptionsHtml(ticketFilter.tagId, { empty: "Alle Tags" })}</select>`)}
        ${field(`<label for="f-category">Kategorie</label>`, `<select id="f-category"><option value="">Alle Kategorien</option>${(meta.categories || []).map((c) => `<option value="${escapeHtml(c)}" ${ticketFilter.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}</select>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="f-contract">Vertrag</label>`, `<select id="f-contract"><option value="">Alle Verträge</option>${contractsCache.map((c) => `<option value="${c.id}" ${String(ticketFilter.contractId) === String(c.id) ? "selected" : ""}>${escapeHtml(c.name)} — ${escapeHtml(c.customerName || "")}</option>`).join("")}</select>`)}
        ${field(`<label for="f-source">Quelle</label>`, `<select id="f-source"><option value="">Alle Quellen</option>${(meta.sources || []).map((s) => `<option value="${s}" ${ticketFilter.source === s ? "selected" : ""}>${SOURCE_LABELS[s] || s}</option>`).join("")}</select>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="f-from">Angelegt ab</label>`, `<input id="f-from" type="date" value="${escapeHtml(ticketFilter.from)}">`)}
        ${field(`<label for="f-to">Angelegt bis</label>`, `<input id="f-to" type="date" value="${escapeHtml(ticketFilter.to)}">`)}
      </div>
      <div class="field-row">
        ${field(`<label for="f-sort">Sortierung</label>`, `<select id="f-sort">${[["updated", "Zuletzt aktualisiert"], ["created", "Anlage"], ["number", "Nummer"], ["priority", "Priorität"], ["due", "SLA-Fälligkeit"], ["customer", "Kunde"]].map(([v, l]) => `<option value="${v}" ${ticketFilter.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        ${field(`<label for="f-dir">Richtung</label>`, `<select id="f-dir"><option value="desc" ${ticketFilter.dir === "desc" ? "selected" : ""}>↓ absteigend</option><option value="asc" ${ticketFilter.dir === "asc" ? "selected" : ""}>↑ aufsteigend</option></select>`)}
      </div>
    </div>
    ${chips.length ? `<div class="chips active-chips" role="group" aria-label="Aktive weitere Filter">${chips.map((c) => `<button type="button" class="chip chip-remove" data-clear="${c.key}">${escapeHtml(c.label)}: ${escapeHtml(String(c.value(c.raw)))} <span aria-hidden="true">✕</span><span class="sr-only">Filter entfernen</span></button>`).join("")}</div>` : ""}
    <div id="tickets-body"></div>
  `;
  document.getElementById("new-ticket-btn").addEventListener("click", () => openTicketDialog());
  document.getElementById("new-from-template-btn")?.addEventListener("click", () => openTemplatePicker());
  wireTableMenu(() => renderTickets());

  const val = (id) => document.getElementById(id)?.value || "";
  const apply = () => {
    ticketFilter = {
      ...ticketFilter,
      status: val("f-status"),
      customerId: val("f-customer"),
      assignee: val("f-assignee"),
      q: val("f-q").trim(),
      priority: val("f-priority"),
      tagId: val("f-tag"),
      category: val("f-category"),
      contractId: val("f-contract"),
      source: val("f-source"),
      from: val("f-from"),
      to: val("f-to"),
      sort: val("f-sort") || ticketFilter.sort,
      dir: val("f-dir") || ticketFilter.dir,
      page: 1,
    };
    renderTickets();
  };
  ["f-status", "f-customer", "f-assignee", "f-priority", "f-tag", "f-category", "f-contract", "f-source", "f-from", "f-to", "f-sort", "f-dir"].forEach((id) =>
    document.getElementById(id)?.addEventListener("change", apply)
  );
  document.getElementById("filter-form").addEventListener("submit", (e) => { e.preventDefault(); apply(); });
  let qTimer;
  document.getElementById("f-q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(apply, 350); });
  document.getElementById("more-btn").addEventListener("click", () => {
    filterPanelOpen = !filterPanelOpen;
    document.getElementById("more-panel").classList.toggle("hidden", !filterPanelOpen);
    document.getElementById("more-btn").setAttribute("aria-expanded", String(filterPanelOpen));
  });
  document.getElementById("f-reset").addEventListener("click", () => { ticketFilter = { ...EMPTY_FILTER }; renderTickets(); });
  view.querySelectorAll("[data-clear]").forEach((b) => b.addEventListener("click", () => { ticketFilter = { ...ticketFilter, [b.dataset.clear]: "", page: 1 }; renderTickets(); }));

  // Gespeicherte Ansichten
  const allViews = [...builtinViews(), ...savedViews.map((v, i) => ({ key: `own-${i}`, name: v.name, filter: queryToFilter(v.query) }))];
  view.querySelectorAll(".view-chip").forEach((b) =>
    b.addEventListener("click", () => {
      const v = allViews.find((x) => x.key === b.dataset.view);
      if (!v) return;
      ticketFilter = sameFilter(ticketFilter, v.filter) ? { ...EMPTY_FILTER } : { ...EMPTY_FILTER, ...v.filter };
      renderTickets();
    })
  );
  document.getElementById("save-view-btn").addEventListener("click", () => openSaveViewDialog());

  const body = document.getElementById("tickets-body");
  if (data.tickets.length === 0) {
    const filtered = Object.entries(ticketFilter).some(([k, v]) => !["sort", "dir", "page"].includes(k) && v);
    body.innerHTML = `<div class="empty-state"><h2>${filtered ? "Keine Tickets für diesen Filter" : "Noch keine Tickets"}</h2><p>${filtered ? "Filter anpassen oder zurücksetzen." : "Ein Ticket hält eine Störung oder Anfrage eines Kunden fest, mit Priorität, SLA-Fristen, Kommentaren und Arbeitszeit."}</p>${filtered ? "" : `<button type="button" class="btn btn-primary" id="empty-new-ticket">Erstes Ticket anlegen</button>`}</div>`;
    document.getElementById("empty-new-ticket")?.addEventListener("click", () => openTicketDialog());
    return;
  }
  const pager = data.pages > 1
    ? `<div class="toolbar" style="margin-top:var(--space-3);"><span class="muted">Seite ${data.page} von ${data.pages}</span><span class="spacer"></span>
        <button type="button" class="btn btn-ghost btn-sm" id="pg-prev" ${data.page <= 1 ? "disabled" : ""}>← Zurück</button>
        <button type="button" class="btn btn-ghost btn-sm" id="pg-next" ${data.page >= data.pages ? "disabled" : ""}>Weiter →</button></div>`
    : "";
  body.innerHTML = bulkBarHtml() + ticketTableHtml(data.tickets, { selectable: true }) + pager;
  wireBulkBar(body);
  document.getElementById("pg-prev")?.addEventListener("click", () => { ticketFilter.page -= 1; renderTickets(); });
  document.getElementById("pg-next")?.addEventListener("click", () => { ticketFilter.page += 1; renderTickets(); });
}

function openSaveViewDialog() {
  const query = filterToQuery(ticketFilter);
  if (!query) {
    const info = openDialog(`<h2>Nichts zu speichern</h2><p>Es ist gerade kein Filter gesetzt. Zuerst filtern, dann die Ansicht speichern.</p><div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Schließen</button></div>`);
    info.querySelector("#dlg-cancel").addEventListener("click", () => info.remove());
    return;
  }
  const chips = activeExtraChips();
  const overlay = openDialog(`
    <h2>Ansicht speichern</h2>
    <p class="muted">Gespeichert wird der aktuelle Filter: ${escapeHtml([
      ticketFilter.status ? `Status ${ticketFilter.status === "open" ? "alle offenen" : STATUS_LABELS[ticketFilter.status] || ticketFilter.status}` : "",
      ticketFilter.customerId ? `Kunde ${customerName(ticketFilter.customerId)}` : "",
      ticketFilter.assignee ? `Zuständig ${userLabel(ticketFilter.assignee)}` : "",
      ticketFilter.q ? `Suche „${ticketFilter.q}“` : "",
      ...chips.map((c) => `${c.label}: ${c.value(c.raw)}`),
    ].filter(Boolean).join(" · "))}</p>
    <form id="view-form" class="stack">
      ${field(`<label for="vf-name">Name <span aria-hidden="true">*</span></label>`, `<input id="vf-name" required maxlength="60" placeholder="z. B. Meine kritischen">`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Speichern</button></div>
    </form>
  `);
  wireDialogForm(overlay, "#view-form", async () => {
    const name = overlay.querySelector("#vf-name").value.trim();
    if (!name) { showFormError(overlay, "Name erforderlich."); return; }
    savedViews = [...savedViews.filter((v) => v.name !== name), { name, query }];
    const ok = await persistSavedViews();
    overlay.remove();
    flash(ok ? (savedViewsLocalOnly ? `Ansicht „${name}“ gespeichert — nur in diesem Browser.` : `Ansicht „${name}“ gespeichert.`) : "Die Ansicht konnte nicht gespeichert werden.", ok ? "ok" : "warn");
    await renderTickets();
    drainFlash();
  });
}

// --- Massenaktionen ------------------------------------------------------------------------------
// Die Leiste ist erst da, wenn etwas ausgewählt ist, und nennt die Zahl im Klartext. Angewandt
// wird genau das, was gefüllt ist — leere Felder bedeuten „nicht ändern".
function bulkBarHtml() {
  return `<div class="bulk-bar hidden no-print" id="bulk-bar" role="region" aria-label="Massenaktion">
    <strong id="bulk-count" aria-live="polite">0 Tickets ausgewählt</strong>
    <span class="spacer"></span>
    <label class="sr-only" for="bulk-status">Status setzen</label>
    <select id="bulk-status"><option value="">Status unverändert</option>${meta.statuses.map((s) => `<option value="${s}">${STATUS_LABELS[s]}</option>`).join("")}</select>
    <label class="sr-only" for="bulk-assignee">Zuständig setzen</label>
    <select id="bulk-assignee"><option value="">Zuständig unverändert</option><option value="__none__">— niemand —</option>${usersCache.map((u) => `<option value="${escapeHtml(u.username)}">${escapeHtml(u.name || u.username)}</option>`).join("")}</select>
    <label class="sr-only" for="bulk-priority">Priorität setzen</label>
    <select id="bulk-priority"><option value="">Priorität unverändert</option>${meta.priorities.map((p) => `<option value="${p}">${PRIORITY_LABELS[p]}</option>`).join("")}</select>
    ${tagsCache.length ? `<label class="sr-only" for="bulk-add-tag">Tag hinzufügen</label>
    <select id="bulk-add-tag">${tagOptionsHtml("", { empty: "Tag hinzufügen …" })}</select>
    <label class="sr-only" for="bulk-remove-tag">Tag entfernen</label>
    <select id="bulk-remove-tag">${tagOptionsHtml("", { empty: "Tag entfernen …" })}</select>` : ""}
    <label class="sr-only" for="bulk-customer">Kunde setzen</label>
    <select id="bulk-customer">${customerOptionsHtml("", { empty: "Kunde unverändert" })}</select>
    <button type="button" class="btn btn-primary btn-sm" id="bulk-apply">Auf Auswahl anwenden</button>
    <button type="button" class="btn btn-ghost btn-sm" id="bulk-clear">Auswahl aufheben</button>
    <p class="field-error" id="bulk-error" hidden></p>
  </div>`;
}

function wireBulkBar(scope) {
  const bar = scope.querySelector("#bulk-bar");
  const all = scope.querySelector(".bulk-all");
  const boxes = [...scope.querySelectorAll(".bulk-box")];
  const count = scope.querySelector("#bulk-count");
  const error = scope.querySelector("#bulk-error");
  const selected = () => boxes.filter((b) => b.checked).map((b) => Number(b.dataset.id));
  const sync = () => {
    const n = selected().length;
    bar.classList.toggle("hidden", n === 0);
    count.textContent = n === 1 ? "1 Ticket ausgewählt" : `${n} Tickets ausgewählt`;
    if (all) {
      all.checked = n > 0 && n === boxes.length;
      all.indeterminate = n > 0 && n < boxes.length;
    }
  };
  boxes.forEach((b) => b.addEventListener("change", sync));
  all?.addEventListener("change", () => { boxes.forEach((b) => { b.checked = all.checked; }); sync(); });
  scope.querySelector("#bulk-clear").addEventListener("click", () => { boxes.forEach((b) => { b.checked = false; }); sync(); });
  scope.querySelector("#bulk-apply").addEventListener("click", async () => {
    error.hidden = true;
    const ticketIds = selected();
    const body = { ticketIds };
    const status = scope.querySelector("#bulk-status").value;
    const assignee = scope.querySelector("#bulk-assignee").value;
    const priority = scope.querySelector("#bulk-priority").value;
    const addTagId = scope.querySelector("#bulk-add-tag")?.value || "";
    const removeTagId = scope.querySelector("#bulk-remove-tag")?.value || "";
    const customerId = scope.querySelector("#bulk-customer").value;
    if (status) body.status = status;
    if (assignee) body.assignee = assignee === "__none__" ? "" : assignee;
    if (priority) body.priority = priority;
    if (addTagId) body.addTagId = Number(addTagId);
    if (removeTagId) body.removeTagId = Number(removeTagId);
    if (customerId) body.customerId = Number(customerId);
    if (ticketIds.length === 0) { error.textContent = "Zuerst Tickets auswählen."; error.hidden = false; return; }
    const max = (meta.limits && meta.limits.bulkTickets) || 200;
    if (ticketIds.length > max) { error.textContent = `Höchstens ${max} Tickets auf einmal.`; error.hidden = false; return; }
    // Vor jeder Massenaktion steht, WIE VIELE Objekte betroffen sind und WAS sich ändert — das
    // fehlte bisher in jedem Modul (Sicherheitsbericht Abschnitt 4, Muster 4).
    const changes = [
      status ? `Status → ${STATUS_LABELS[status] || status}` : "",
      assignee ? `Zuständig → ${assignee === "__none__" ? "niemand" : userLabel(assignee)}` : "",
      priority ? `Priorität → ${PRIORITY_LABELS[priority] || priority}` : "",
      addTagId ? `Tag „${(tagsCache.find((t) => String(t.id) === addTagId) || {}).name || addTagId}“ hinzufügen` : "",
      removeTagId ? `Tag „${(tagsCache.find((t) => String(t.id) === removeTagId) || {}).name || removeTagId}“ entfernen` : "",
      customerId ? `Kunde → ${customerName(Number(customerId))}` : "",
    ].filter(Boolean);
    if (changes.length === 0) { error.textContent = "Nichts zu ändern (Status, Zuständiger, Priorität, Tag oder Kunde angeben)."; error.hidden = false; return; }
    const ok = await confirmDialog(
      `${ticketIds.length === 1 ? "1 Ticket ist betroffen" : `${ticketIds.length} Tickets sind betroffen`}: ${changes.join(", ")}. Die Änderung wird sofort wirksam.`,
      "Jetzt anwenden"
    );
    if (!ok) return;
    try {
      const r = await api("/api/tickets/bulk", { method: "POST", body });
      flash(`${r.changed} von ${r.requested} Ticket(s) geändert.`, r.changed === 0 ? "warn" : "ok");
      render(); // über render(), damit die Rückmeldung oben in der Ansicht landet (drainFlash)
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    }
  });
  sync();
}

// --- Board (Kanban) ------------------------------------------------------------------------------
// Eine Spalte je Status, Karten mit Nummer, Titel, Kunde, Priorität als WORT, Zuständigem und
// SLA-Rest. Verschieben geht per Maus (Ziehen), per Tastatur (Karte fokussieren, Pfeil links/
// rechts wählt die Zielspalte, Enter verschiebt) und über das Menü „Verschieben nach …". Jeder
// dieser drei Wege löst genau denselben Aufruf aus: PATCH /api/tickets/:id mit { status }.
const BOARD_LIMIT = 50;
const EMPTY_BOARD_FILTER = { customerId: "", assignee: "", priority: "", tagId: "", q: "" };
let boardFilter = { ...EMPTY_BOARD_FILTER };
// Zielspalte, die die Tastaturbedienung gerade vorschlägt: { ticketId, status } oder null.
let boardPending = null;

function boardCardHtml(t) {
  return `<li>
    <article class="board-card" tabindex="0" draggable="true" data-id="${t.id}" data-status="${t.status}"
      aria-label="${escapeHtml(t.label)}, ${escapeHtml(t.title)}, Priorität ${PRIORITY_LABELS[t.priority] || t.priority}, Status ${STATUS_LABELS[t.status] || t.status}">
      <div class="board-card-head">
        <span class="ticket-number">${escapeHtml(t.label)}</span>
        ${priorityBadge(t.priority)}
      </div>
      <p class="board-card-title">${escapeHtml(t.title)}</p>
      <p class="board-card-meta">${escapeHtml(t.customerName || "—")}</p>
      <p class="board-card-meta">Zuständig: ${escapeHtml(t.assigneeName || "niemand")}</p>
      <p class="board-card-meta">SLA-Rest: ${slaCell(t)}</p>
      ${tagListHtml(t.tags)}
      <div class="board-card-actions no-print">
        <button type="button" class="btn btn-ghost btn-sm board-open" data-id="${t.id}">Öffnen</button>
        <button type="button" class="btn btn-ghost btn-sm board-move" data-id="${t.id}" data-status="${t.status}">Verschieben nach …</button>
      </div>
      <p class="board-card-hint" hidden></p>
    </article>
  </li>`;
}

async function renderBoard() {
  await Promise.all([loadCustomers(), loadUsers(), loadTags()]);
  const params = new URLSearchParams();
  for (const k of ["customerId", "assignee", "priority", "tagId", "q"]) if (boardFilter[k]) params.set(k, boardFilter[k]);
  // Eine Abfrage je Spalte: so stimmt der Zähler je Status auch dann, wenn eine Spalte länger ist
  // als eine Seite.
  const columns = await Promise.all(
    meta.statuses.map(async (status) => {
      const qs = new URLSearchParams(params);
      qs.set("status", status);
      qs.set("sort", "priority");
      const data = await api(`/api/tickets?${qs}`);
      return { status, total: data.total, tickets: data.tickets.slice(0, BOARD_LIMIT) };
    })
  );
  const totalAll = columns.reduce((s, c) => s + c.total, 0);

  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">Board <span class="muted">(${totalAll} Ticket(s))</span></h2>
      <span class="spacer"></span>
      <button type="button" class="btn btn-primary" id="board-new">${PLUS_ICON} Ticket anlegen</button>
    </div>
    <form class="filter-bar" id="board-filter" aria-label="Filter">
      <label class="sr-only" for="b-customer">Kunde</label>
      <select id="b-customer">${customerOptionsHtml(boardFilter.customerId, { empty: "Alle Kunden" })}</select>
      <label class="sr-only" for="b-assignee">Zuständig</label>
      <select id="b-assignee">${userOptionsHtml(boardFilter.assignee, { empty: "Alle Zuständigen" })}</select>
      <label class="sr-only" for="b-priority">Priorität</label>
      <select id="b-priority"><option value="">Alle Prioritäten</option>${meta.priorities.map((p) => `<option value="${p}" ${boardFilter.priority === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>
      ${tagsCache.length ? `<label class="sr-only" for="b-tag">Tag</label>
      <select id="b-tag">${tagOptionsHtml(boardFilter.tagId, { empty: "Alle Tags" })}</select>` : ""}
      <label class="sr-only" for="b-q">Suche</label>
      <input id="b-q" type="search" placeholder="Suche: Titel, Text, Melder, T-1001" value="${escapeHtml(boardFilter.q)}">
      <button type="button" class="btn btn-ghost btn-sm" id="b-reset">Zurücksetzen</button>
    </form>
    <p class="hint" id="board-help">Karte anklicken und ziehen oder mit der Tastatur: Karte mit Tab ansteuern, mit Pfeil links/rechts die Zielspalte wählen, mit Enter verschieben, mit Escape abbrechen.</p>
    <p class="sr-only" id="board-live" role="status" aria-live="polite"></p>
    ${totalAll === 0
      ? `<div class="empty-state"><h2>Keine Tickets für diesen Filter</h2><p>Das Board zeigt dieselben Tickets wie die Liste, nur nach Status sortiert. Filter anpassen oder ein Ticket anlegen.</p><button type="button" class="btn btn-primary" id="board-empty-new">Ticket anlegen</button></div>`
      : `<div class="board">
      ${columns.map((c) => `<section class="board-col" data-status="${c.status}" aria-labelledby="col-${c.status}">
        <h3 class="board-col-head" id="col-${c.status}">${STATUS_SIGN[c.status]} ${STATUS_LABELS[c.status]} <span class="badge">${c.total}</span></h3>
        ${c.tickets.length === 0 ? `<p class="muted board-col-empty">Keine Tickets.</p>` : `<ul class="board-list">${c.tickets.map(boardCardHtml).join("")}</ul>`}
        ${c.total > c.tickets.length ? `<p class="muted board-col-more">erste ${c.tickets.length} von ${c.total} angezeigt</p>` : ""}
      </section>`).join("")}
    </div>`}
  `;

  document.getElementById("board-new").addEventListener("click", () => openTicketDialog());
  document.getElementById("board-empty-new")?.addEventListener("click", () => openTicketDialog());
  const apply = () => {
    boardFilter = {
      customerId: document.getElementById("b-customer").value,
      assignee: document.getElementById("b-assignee").value,
      priority: document.getElementById("b-priority").value,
      tagId: document.getElementById("b-tag")?.value || "",
      q: document.getElementById("b-q").value.trim(),
    };
    renderBoard();
  };
  ["b-customer", "b-assignee", "b-priority", "b-tag"].forEach((id) => document.getElementById(id)?.addEventListener("change", apply));
  document.getElementById("board-filter").addEventListener("submit", (e) => { e.preventDefault(); apply(); });
  let qTimer;
  document.getElementById("b-q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(apply, 350); });
  document.getElementById("b-reset").addEventListener("click", () => { boardFilter = { ...EMPTY_BOARD_FILTER }; renderBoard(); });

  wireBoard();
}

async function moveCard(ticketId, status, fromStatus) {
  if (status === fromStatus) return;
  const live = document.getElementById("board-live");
  try {
    await api(`/api/tickets/${ticketId}`, { method: "PATCH", body: { status } });
    flash(`Ticket verschoben nach „${STATUS_LABELS[status]}“.`);
    boardPending = null;
    render();
  } catch (err) {
    if (live) live.textContent = `Verschieben fehlgeschlagen: ${err.message}`;
    flash(`Verschieben fehlgeschlagen: ${err.message}`, "warn");
    render();
  }
}

function wireBoard() {
  const live = document.getElementById("board-live");
  const cards = [...view.querySelectorAll(".board-card")];
  const statuses = meta.statuses;

  view.querySelectorAll(".board-open").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); navigate(`#/tickets/${b.dataset.id}`); }));
  view.querySelectorAll(".board-move").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); openMoveDialog(Number(b.dataset.id), b.dataset.status); }));

  cards.forEach((card) => {
    const id = Number(card.dataset.id);
    const from = card.dataset.status;
    const hint = card.querySelector(".board-card-hint");

    card.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", String(id));
      e.dataTransfer.effectAllowed = "move";
      card.classList.add("is-dragging");
    });
    card.addEventListener("dragend", () => card.classList.remove("is-dragging"));

    card.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const base = boardPending && boardPending.ticketId === id ? boardPending.status : from;
        const next = statuses[Math.max(0, Math.min(statuses.length - 1, statuses.indexOf(base) + (e.key === "ArrowRight" ? 1 : -1)))];
        boardPending = { ticketId: id, status: next };
        const text = next === from ? "Zurück in die eigene Spalte — Enter tut nichts." : `Enter verschiebt nach „${STATUS_LABELS[next]}“.`;
        hint.textContent = text;
        hint.hidden = false;
        live.textContent = `Zielspalte ${STATUS_LABELS[next]}. ${text}`;
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (boardPending && boardPending.ticketId === id) moveCard(id, boardPending.status, from);
        else navigate(`#/tickets/${id}`);
      } else if (e.key === "Escape") {
        boardPending = null;
        hint.hidden = true;
        live.textContent = "Verschieben abgebrochen.";
      }
    });
    card.addEventListener("blur", () => { hint.hidden = true; });
  });

  view.querySelectorAll(".board-col").forEach((col) => {
    col.addEventListener("dragover", (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; col.classList.add("is-target"); });
    col.addEventListener("dragleave", () => col.classList.remove("is-target"));
    col.addEventListener("drop", (e) => {
      e.preventDefault();
      col.classList.remove("is-target");
      const id = Number(e.dataTransfer.getData("text/plain"));
      const card = view.querySelector(`.board-card[data-id="${id}"]`);
      if (card) moveCard(id, col.dataset.status, card.dataset.status);
    });
  });
}

function openMoveDialog(ticketId, fromStatus) {
  const overlay = openDialog(`
    <h2>Verschieben nach …</h2>
    <form id="move-form" class="stack">
      ${field(`<label for="mv-status">Neuer Status</label>`, `<select id="mv-status">${meta.statuses.map((s) => `<option value="${s}" ${s === fromStatus ? "selected" : ""}>${STATUS_SIGN[s]} ${STATUS_LABELS[s]}${s === fromStatus ? " (aktuell)" : ""}</option>`).join("")}</select>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Verschieben</button></div>
    </form>
  `);
  wireDialogForm(overlay, "#move-form", () => {
    const status = overlay.querySelector("#mv-status").value;
    overlay.remove();
    moveCard(ticketId, status, fromStatus);
  });
}

// Vorlage wählen: füllt danach denselben Anlegedialog vor und gibt die Vorlagen-Kennung mit,
// damit der Server Tags und Checkliste übernimmt.
async function openTemplatePicker() {
  await loadTemplates();
  if (templatesCache.length === 0) {
    const overlay = openDialog(`<h2>Keine Vorlagen</h2><p>Vorlagen legt ein Administrator im Reiter „Verwaltung“ an.</p><div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Schließen</button></div>`);
    overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
    return;
  }
  const overlay = openDialog(`
    <h2>Neu aus Vorlage</h2>
    <p class="muted">Die Vorlage füllt Titel, Beschreibung, Priorität, Kategorie, Tags und die Checkliste vor. Alles lässt sich danach noch ändern.</p>
    <ul class="pick-list">
      ${templatesCache.map((t) => `<li><button type="button" class="pick-item" data-id="${t.id}">
        <strong>${escapeHtml(t.name)}</strong>
        <span class="muted">${escapeHtml(t.title)}</span>
        <span class="muted">${PRIORITY_LABELS[t.priority] || t.priority}${t.category ? ` · ${escapeHtml(t.category)}` : ""} · ${t.checklist.length} Punkt(e)${t.tags.length ? ` · ${t.tags.map((x) => escapeHtml(x.name)).join(", ")}` : ""}</span>
      </button></li>`).join("")}
    </ul>
    <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button></div>
  `);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelectorAll(".pick-item").forEach((b) =>
    b.addEventListener("click", () => {
      const template = templatesCache.find((t) => t.id === Number(b.dataset.id));
      overlay.remove();
      openTicketDialog(null, template);
    })
  );
}

// Woher ein über `#/new?source=…` vorbelegtes Ticket kommt. Die Liste ist offen (jeder Wert wird
// angezeigt), diese hier bekommen nur eine deutsche Beschriftung und eine passende Kategorie.
const NEW_SOURCE_LABELS = { monitoring: "Monitoring", manual: "manuell", status: "Monitoring", doku: "Dokumentation", runbooks: "Runbooks", know: "Wissen" };
const NEW_SOURCE_CATEGORY = { monitoring: "Störung", status: "Störung" };

// `prefill` = { customerId, title, source } aus der Adresse (#/new?…). Es belegt nur Felder vor;
// angelegt wird erst beim Absenden, mit den Rechten des angemeldeten Nutzers.
async function openTicketDialog(existing, template, prefill) {
  await Promise.all([loadCustomers(), loadUsers()]);
  if (customersCache.length === 0) {
    const overlay = openDialog(`<h2>Zuerst einen Kunden anlegen</h2><p>Jedes Ticket gehört zu einem Kunden. Es gibt noch keinen.</p><div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="button" class="btn btn-primary" id="dlg-customer">Kunden anlegen</button></div>`);
    overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
    overlay.querySelector("#dlg-customer").addEventListener("click", () => { overlay.remove(); openCustomerDialog(null); });
    return;
  }
  const p = prefill || {};
  const t = existing || (template ? { title: template.title, description: template.description, priority: template.priority, category: template.category } : {});
  if (!existing) {
    if (p.customerId) t.customerId = p.customerId;
    if (p.title) t.title = p.title;
    if (!t.category && p.source && NEW_SOURCE_CATEGORY[p.source]) t.category = NEW_SOURCE_CATEGORY[p.source];
  }
  const sourceHint = !existing && p.source
    ? `<p class="callout" role="status">Vorbelegt aus <strong>${escapeHtml(NEW_SOURCE_LABELS[p.source] || p.source)}</strong>. Bitte prüfen und ergänzen — angelegt wird das Ticket erst mit „Ticket anlegen“.</p>`
    : "";
  const overlay = openDialog(`
    <h2>${existing ? "Ticket bearbeiten" : template ? `Ticket aus Vorlage „${escapeHtml(template.name)}“` : "Ticket anlegen"}</h2>
    ${sourceHint}
    ${template ? `<p class="muted">Übernommen werden ${template.checklist.length} Checklistenpunkt(e)${template.tags.length ? ` und die Tags ${template.tags.map((x) => escapeHtml(x.name)).join(", ")}` : ""}.</p>` : ""}
    <form id="ticket-form" class="stack">
      ${field(`<label for="tf-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="tf-customer" required>${customerOptionsHtml(t.customerId)}</select>`)}
      ${field(`<label for="tf-contract">Vertrag</label>`, `<select id="tf-contract"><option value="">— automatisch (erster aktiver Vertrag) —</option></select>`, `<span class="hint">Bestimmt SLA-Fristen und Kontingent.</span>`)}
      ${field(`<label for="tf-title">Titel <span aria-hidden="true">*</span></label>`, `<input id="tf-title" required maxlength="200" value="${escapeHtml(t.title || "")}" placeholder="Kurz: was ist das Problem?">`)}
      ${field(`<label for="tf-description">Beschreibung</label>`, `<textarea id="tf-description" rows="5" maxlength="20000">${escapeHtml(t.description || "")}</textarea>`)}
      <div class="field-row">
        ${existing ? "" : field(`<label for="tf-priority">Priorität</label>`, `<select id="tf-priority">${meta.priorities.map((p) => `<option value="${p}" ${(t.priority || "normal") === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>`)}
        ${field(`<label for="tf-category">Kategorie</label>`, `<input id="tf-category" list="tf-categories" maxlength="60" value="${escapeHtml(t.category || "")}" placeholder="Störung"><datalist id="tf-categories">${meta.categories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join("")}</datalist>`)}
      </div>
      ${existing ? "" : field(`<label for="tf-assignee">Zuständig</label>`, `<select id="tf-assignee">${userOptionsHtml(t.assignee || "")}</select>`)}
      <div class="field-row">
        ${field(`<label for="tf-reporter">Melder (Name)</label>`, `<input id="tf-reporter" maxlength="200" value="${escapeHtml(t.reporterName || "")}">`)}
        ${field(`<label for="tf-reporter-email">Melder (E-Mail)</label>`, `<input id="tf-reporter-email" type="email" maxlength="254" value="${escapeHtml(t.reporterEmail || "")}">`)}
      </div>
      ${field(`<label for="tf-due">Fälligkeitsdatum (optional)</label>`, `<input id="tf-due" type="date" value="${t.dueAt ? localIsoDay(new Date(t.dueAt)) : ""}">`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Ticket anlegen"}</button>
      </div>
    </form>
  `);
  const customerSel = overlay.querySelector("#tf-customer");
  const contractSel = overlay.querySelector("#tf-contract");
  async function loadContractOptions() {
    const cid = customerSel.value;
    contractSel.innerHTML = `<option value="">— automatisch (erster aktiver Vertrag) —</option>`;
    if (!cid) return;
    try {
      const data = await api(`/api/contracts?customerId=${cid}`);
      for (const c of data.contracts) {
        const opt = document.createElement("option");
        opt.value = c.id;
        opt.textContent = `${c.name} (${KIND_LABELS[c.kind]}${c.active ? "" : ", inaktiv"})`;
        if (String(t.contractId) === String(c.id)) opt.selected = true;
        contractSel.appendChild(opt);
      }
    } catch {}
  }
  customerSel.addEventListener("change", loadContractOptions);
  await loadContractOptions();
  wireDialogForm(overlay, "#ticket-form", async () => {
    const dueVal = overlay.querySelector("#tf-due").value;
    const body = {
      customerId: customerSel.value,
      contractId: contractSel.value || null,
      title: overlay.querySelector("#tf-title").value,
      description: overlay.querySelector("#tf-description").value,
      category: overlay.querySelector("#tf-category").value,
      reporterName: overlay.querySelector("#tf-reporter").value,
      reporterEmail: overlay.querySelector("#tf-reporter-email").value,
      dueAt: dueVal ? new Date(dueVal + "T17:00:00").getTime() : null,
    };
    if (!existing) {
      body.priority = overlay.querySelector("#tf-priority").value;
      body.assignee = overlay.querySelector("#tf-assignee").value;
      if (template) body.templateId = template.id;
    }
    if (existing) {
      await api(`/api/tickets/${existing.id}`, { method: "PUT", body });
      overlay.remove();
      render();
      return;
    }
    // Ein frisch angelegtes Ticket wird direkt geöffnet — es ist der nächste Handgriff.
    const created = await api("/api/tickets", { method: "POST", body });
    overlay.remove();
    navigate(`#/tickets/${created.id}`);
  });
}

// --- Ticketdetail -------------------------------------------------------------------------------
// Kunde als Link in die Kundenakte des Kundenstamms, sobald es eine zentrale Kennung gibt —
// sonst in die lokale Pflegeliste unter „Verwaltung".
function customerLinkHtml(t) {
  const name = escapeHtml(t.customerName || "—");
  if (t.customerCentralId && window.stack && window.stack.url) {
    return `<a href="${window.stack.url("customers")}/#/kunden/${encodeURIComponent(t.customerCentralId)}">${name}</a>`;
  }
  return `<a href="#/customers">${name}</a>`;
}
// Ziel eines Deep-Links in ein anderes Modul. Der Hostname kommt immer aus window.stack.url()
// (Bauregel 1: kein Hostname im Code); ohne links.js gibt es schlicht keinen Link.
function moduleUrl(slug, path, params = {}) {
  if (!(window.stack && window.stack.url)) return null;
  const base = window.stack.url(slug);
  if (!base) return null;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, String(v));
  const qs = q.toString();
  return `${base}${path}${qs ? (path.includes("?") ? "&" : "?") + qs : ""}`;
}

// Hinweis der Auto-Speicherung, der eine Neuzeichnung der Ticketakte überlebt (patch() ruft
// render(), das die Ansicht neu baut — sonst wäre die Rückmeldung sofort wieder weg).
let pendingAutosave = null;

// Welche Verlaufseinträge zur Kundenkommunikation gehören und welche zur technischen Arbeit.
// Alles, was der Melder sieht oder schickt, ist Kommunikation — der Rest ist Technik.
const LOG_CUSTOMER_KINDS = new Set(["mail_in", "public_reply", "created"]);
function logGroup(kind) {
  return LOG_CUSTOMER_KINDS.has(kind) ? "kunde" : "technik";
}
function timelineHtml(t, mode, eventText) {
  const rows = [
    ...t.events.map((e) => ({ at: e.createdAt, group: logGroup(e.kind), text: eventText(e), who: e.actorName || "" })),
    // Öffentliche Kommentare gehören sichtbar in den Kommunikationsstrang, interne Notizen in die
    // technische Aktivität.
    ...t.comments.map((c) => ({
      at: c.createdAt,
      group: c.internal ? "technik" : "kunde",
      text: `${c.internal ? "Interne Notiz" : "Kommentar an den Melder"}: ${String(c.body).slice(0, 120)}${String(c.body).length > 120 ? " …" : ""}`,
      who: c.authorName || "",
    })),
  ]
    .filter((r) => mode === "alle" || r.group === mode)
    .sort((a, b) => a.at - b.at);
  if (rows.length === 0) return `<li class="muted">Für diese Auswahl gibt es noch keine Einträge.</li>`;
  return rows
    .map((r) => `<li><span class="when">${fmtDate(r.at)}</span><span>${escapeHtml(r.text)}${r.who ? ` <span class="muted">· ${escapeHtml(r.who)}</span>` : ""}</span></li>`)
    .join("");
}

async function renderTicketDetail(id) {
  await Promise.all([loadCustomers(), loadUsers(), loadTags()]);
  let t;
  try {
    t = await api(`/api/tickets/${id}`);
  } catch (err) {
    view.innerHTML = `<div class="empty-state"><h2>Ticket nicht gefunden</h2><p>${escapeHtml(err.message)}</p><a class="btn btn-ghost" href="#/tickets">Zur Ticketliste</a></div>`;
    return;
  }
  const isClosed = t.status === "geloest" || t.status === "geschlossen";
  // „An Melder senden" braucht beides: eine Adresse am Ticket und ein eingerichtetes SMTP.
  const canReply = !!t.reporterEmail && !!meta.mail.outbound;
  const replyHint = !t.reporterEmail ? "keine Melder-E-Mail hinterlegt" : "kein E-Mail-Versand eingerichtet";
  const slaRow = (label, s) => {
    if (!s || !s.dueAt) return "";
    return `<div><dt>${label}</dt><dd><span class="badge ${SLA_BADGE[s.state] || ""}">${SLA_LABELS[s.state] || "—"}</span> <span class="muted">bis ${fmtDate(s.dueAt)}${s.doneAt ? `, erledigt ${fmtDate(s.doneAt)}` : ""}</span></dd></div>`;
  };
  const knowUrl = moduleUrl("know", "/", { customer: t.customerCentralId, title: t.title, fromTicket: t.number });
  const runbooksUrl = moduleUrl("runbooks", "/#/runs", { customer: t.customerCentralId });
  const eventText = (e) => {
    const p = e.payload || {};
    if (e.kind === "created") return `Ticket angelegt (${SOURCE_LABELS[p.source] || p.source || "intern"}, Priorität ${PRIORITY_LABELS[p.priority] || p.priority || "—"})`;
    if (e.kind === "status") return `Status ${STATUS_LABELS[p.from] || p.from || "—"} → ${STATUS_LABELS[p.to] || p.to}${p.auto ? " (automatisch)" : ""}`;
    if (e.kind === "assignee") return `Zuständig: ${userLabel(p.from)} → ${userLabel(p.to)}`;
    if (e.kind === "priority") return `Priorität ${PRIORITY_LABELS[p.from] || p.from} → ${PRIORITY_LABELS[p.to] || p.to}${p.auto ? ` (Regel „${p.regel || "automatisch"}“)` : ""}`;
    if (e.kind === "link") return `Verknüpft mit T-${p.other} (${LINK_KIND_LABELS[p.kind] || p.kind})`;
    if (e.kind === "merge") return p.richtung === "ziel" ? `T-${p.other} wurde hier eingegliedert (${p.comments} Kommentar(e), ${p.times} Zeiteintrag/-einträge)` : `In T-${p.other} zusammengeführt`;
    if (e.kind === "automation") return `Automatisierungsregel „${p.name}“ hat gegriffen`;
    if (e.kind === "wartungsplan") return `Aus Wartungsplan „${p.name}“ (${p.takt || ""})`;
    if (e.kind === "device") return `Gerät zugeordnet: ${p.name}`;
    if (e.kind === "public_reply") return "Antwort des Melders über den Statuslink";
    if (e.kind === "customer") return "Kunde geändert";
    if (e.kind === "tag") return p.added ? "Tag hinzugefügt" : "Tag entfernt";
    if (e.kind === "template") return `Aus Vorlage „${p.name}“ angelegt`;
    if (e.kind === "mail_in") return "Aus einer E-Mail angelegt";
    return e.kind;
  };
  view.innerHTML = `
    <div class="view-header no-print">
      <p class="crumb"><a href="#/tickets">Tickets</a> / ${escapeHtml(t.label)}</p>
    </div>
    <div class="ticket-head">
      <span class="ticket-number">${escapeHtml(t.label)}</span>
      <h2>${escapeHtml(t.title)}</h2>
      ${statusBadge(t.status)} ${priorityBadge(t.priority)}
      <span class="spacer"></span>
      <!-- Genau eine primäre Aktion: der nächste Schritt im Lebenszyklus. Ist das Ticket schon
           gelöst oder geschlossen, gibt es sie nicht — dann ist „Wieder öffnen" der ehrliche
           Weg über die Statusknöpfe weiter unten. -->
      ${isClosed ? "" : `<button type="button" class="btn btn-primary btn-sm no-print" id="resolve-btn">${CHECK_ICON} Lösen</button>`}
      <button type="button" class="btn btn-ghost btn-sm no-print" id="ticket-timer-btn" aria-pressed="${!!(t.timer && t.timer.running)}">${CLOCK_ICON} ${t.timer && t.timer.running ? "Zeitmessung stoppen" : "Zeit messen"}</button>
      <button type="button" class="btn btn-ghost btn-sm no-print" id="watch-btn" aria-pressed="${t.watching}">${EYE_ICON} ${t.watching ? "Beobachtet" : "Beobachten"}${t.watcherCount ? ` (${t.watcherCount})` : ""}</button>
      <button type="button" class="btn btn-ghost btn-sm no-print" id="edit-ticket-btn">Bearbeiten</button>
      <!-- Kritische Aktionen liegen hinter einem „⋯"-Menü, abgesetzt durch eine Trennlinie.
           Löschen gibt es in diesem Modul bewusst nicht (kein Papierkorb für Tickets). -->
      <div class="overflow-menu no-print">
        <button type="button" class="icon-btn" id="more-actions-btn" aria-haspopup="true" aria-expanded="false" aria-controls="more-actions" aria-label="Weitere Aktionen für ${escapeHtml(t.label)}">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"></circle><circle cx="12" cy="12" r="1.8"></circle><circle cx="19" cy="12" r="1.8"></circle></svg>
        </button>
        <div class="overflow-panel hidden" id="more-actions" role="group" aria-label="Weitere Aktionen">
          ${knowUrl ? `<a class="overflow-item" href="${escapeHtml(knowUrl)}">${BOOK_ICON} Aus Ticket dokumentieren</a>` : ""}
          ${runbooksUrl ? `<a class="overflow-item" href="${escapeHtml(runbooksUrl)}">Runbook empfehlen</a>` : ""}
          <hr>
          <button type="button" class="overflow-item is-critical" id="merge-btn">Zusammenführen …</button>
        </div>
      </div>
    </div>
    <!-- Der Kopf beantwortet auf einen Blick: wessen Ticket, welches Gerät, welcher Vertrag,
         wie viel SLA-Zeit bleibt. Vorher standen diese vier Angaben an drei Stellen verteilt. -->
    <dl class="facts-grid ticket-facts">
      <div><dt>Kunde</dt><dd>${customerLinkHtml(t)}</dd></div>
      <div><dt>Gerät</dt><dd>${t.deviceRef ? escapeHtml(t.deviceRef.name) : '<span class="is-empty">keins zugeordnet</span>'}</dd></div>
      <div><dt>Vertrag</dt><dd>${t.contract ? `${escapeHtml(t.contract.name)}${t.contract.usage && t.contract.usage.remainingMinutes != null ? ` <span class="muted">(${fmtHours(t.contract.usage.remainingMinutes)} übrig)</span>` : ""}` : '<span class="is-empty">kein Vertrag, Standard-SLA</span>'}</dd></div>
      <div><dt>SLA-Rest</dt><dd>${slaCell(t)}</dd></div>
    </dl>
    <div class="tag-bar" id="tag-bar">
      <span class="chip-group-label" id="tag-bar-label">Tags</span>
      <span class="tag-chips" id="tag-chips" aria-labelledby="tag-bar-label">${t.tags.length === 0 ? '<span class="muted">keine</span>' : t.tags.map(tagChipHtml).join("")}</span>
      ${tagsCache.length > 0 ? `<span class="no-print tag-add">
        <label class="sr-only" for="tag-select">Tag hinzufügen</label>
        <select id="tag-select">${tagOptionsHtml("")}</select>
        <button type="button" class="btn btn-ghost btn-sm" id="tag-add-btn">${PLUS_ICON} Hinzufügen</button>
      </span>` : `<span class="muted no-print">Tags legt ein Administrator in der Verwaltung an.</span>`}
      <span class="field-error" id="tag-error" hidden></span>
    </div>
    <div class="ticket-layout">
      <div class="stack">
        <section class="card">
          <h3>Beschreibung</h3>
          <p class="ticket-description">${t.description ? escapeHtml(t.description) : '<span class="muted">Keine Beschreibung.</span>'}</p>
        </section>
        <section class="card">
          <div class="card-head"><h3>Status</h3><span class="autosave-status" id="autosave" role="status" aria-live="polite"></span></div>
          <div class="status-actions no-print" role="group" aria-label="Status setzen">
            ${meta.statuses.map((s) => `<button type="button" class="btn ${s === t.status ? "btn-primary" : "btn-ghost"} btn-sm status-btn" data-status="${s}" aria-pressed="${s === t.status}" ${s === t.status ? "disabled" : ""}>${STATUS_SIGN[s]} ${STATUS_LABELS[s]}</button>`).join("")}
          </div>
          <div class="field-row" style="margin-top:var(--space-3);">
            ${field(`<label for="td-assignee">Zuständig</label>`, `<select id="td-assignee">${userOptionsHtml(t.assignee || "")}</select>`)}
            ${field(`<label for="td-priority">Priorität</label>`, `<select id="td-priority">${meta.priorities.map((p) => `<option value="${p}" ${t.priority === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>`)}
          </div>
          <p class="field-error" id="status-error" hidden></p>
        </section>
        <section class="card">
          <div class="card-head"><h3>Checkliste</h3><span class="muted">${t.checklist.length === 0 ? "keine Punkte" : `${t.checklistDone} von ${t.checklist.length} erledigt`}</span></div>
          ${t.checklist.length === 0
            ? `<p class="muted">Noch keine Punkte. Eine Checkliste hält fest, was zu diesem Ticket alles erledigt sein muss — Vorlagen bringen sie fertig mit.</p>`
            : `<ul class="checklist">${t.checklist.map((i) => `<li class="check-item${i.done ? " is-done" : ""}">
                <input type="checkbox" id="chk-${i.id}" data-id="${i.id}" class="check-box"${i.done ? " checked" : ""}>
                <label for="chk-${i.id}">${escapeHtml(i.text)}</label>
                <span class="check-meta muted">${i.done ? `✓ ${escapeHtml(i.doneByName || "")}${i.doneAt ? `, ${fmtDate(i.doneAt)}` : ""}` : ""}</span>
                <button type="button" class="btn-icon check-del no-print" data-id="${i.id}" title="Punkt löschen" aria-label="Punkt „${escapeHtml(i.text)}“ löschen">${TRASH_ICON}</button>
              </li>`).join("")}</ul>`}
          <form id="check-form" class="toolbar no-print" style="margin-top:var(--space-3);">
            <label class="sr-only" for="check-text">Neuer Punkt</label>
            <input id="check-text" maxlength="200" placeholder="Neuer Punkt, z. B. „Rückruf beim Kunden“" style="flex:1;">
            <button type="submit" class="btn btn-ghost btn-sm">${PLUS_ICON} Punkt hinzufügen</button>
          </form>
          <p class="field-error form-error" hidden></p>
        </section>
        <section class="card">
          <div class="card-head"><h3>Verknüpfte Tickets</h3><span class="muted">${t.links.length === 0 ? "keine" : `${t.links.length}`}</span></div>
          ${t.links.length === 0
            ? `<p class="muted">Noch keine Verknüpfung. Verknüpfungen halten fest, dass zwei Tickets zusammengehören — als Bezug, als Duplikat oder weil eines das andere blockiert.</p>`
            : `<ul class="link-list">${t.links.map((l) => `<li class="link-item">
                <span class="badge">${escapeHtml(l.word)}</span>
                <a href="#/tickets/${l.otherId}" class="mono">${escapeHtml(l.label)}</a>
                <span class="link-title">${escapeHtml(l.title)}</span>
                ${statusBadge(l.status)}
                <button type="button" class="btn-icon link-del no-print" data-id="${l.id}" title="Verknüpfung lösen" aria-label="Verknüpfung zu ${escapeHtml(l.label)} lösen">${TRASH_ICON}</button>
              </li>`).join("")}</ul>`}
          <form id="link-form" class="toolbar no-print" style="margin-top:var(--space-3);">
            <label class="sr-only" for="link-kind">Art der Verknüpfung</label>
            <select id="link-kind">${(meta.linkKinds || ["bezug", "duplikat", "blockiert"]).map((k) => `<option value="${k}">${LINK_KIND_LABELS[k] || k}</option>`).join("")}</select>
            <label class="sr-only" for="link-other">Ticketnummer</label>
            <input id="link-other" inputmode="numeric" maxlength="12" placeholder="Ticketnummer, z. B. 1001" style="flex:1;">
            <button type="submit" class="btn btn-ghost btn-sm">${LINK_ICON} Verknüpfen</button>
          </form>
          <p class="field-error form-error" hidden></p>
        </section>
        <section class="card">
          <div class="card-head"><h3>Anhänge</h3><span class="muted">${t.attachments.length === 0 ? "keine" : `${t.attachments.length} Datei(en)`}</span></div>
          ${t.attachments.length === 0
            ? `<p class="muted">Noch keine Dateien. Erlaubt sind ${escapeHtml((meta.limits.attachmentExtensions || []).map((e) => "." + e).join(", "))} bis ${fmtBytes(meta.limits.attachmentBytes)} je Datei.</p>`
            : `<ul class="file-list">${t.attachments.map((a) => attachmentItemHtml(a)).join("")}</ul>`}
          <form id="attach-form" class="toolbar no-print" style="margin-top:var(--space-3);">
            <label class="sr-only" for="attach-files">Dateien auswählen</label>
            <input id="attach-files" type="file" multiple style="flex:1;">
            <button type="submit" class="btn btn-ghost btn-sm">${CLIP_ICON} Hochladen</button>
          </form>
          <p class="field-error form-error" hidden></p>
        </section>
        <section class="card">
          <div class="card-head"><h3>Kommentare</h3><span class="muted">${t.comments.length}</span></div>
          <div class="stack stack-sm" id="comments-list">
            ${t.comments.length === 0 ? `<p class="muted">Noch keine Kommentare.</p>` : t.comments.map((c) => `<div class="comment ${c.internal ? "is-internal" : ""}">
              <div class="comment-meta"><strong>${escapeHtml(c.authorName)}</strong><span>${fmtDate(c.createdAt)}</span>${c.internal ? `<span class="badge">intern</span>` : `<span class="badge badge-info">öffentlich</span>`}</div>
              <div class="comment-body">${escapeHtml(c.body)}</div>
              ${c.attachments && c.attachments.length ? `<ul class="file-list file-list-sm">${c.attachments.map((a) => attachmentItemHtml(a)).join("")}</ul>` : ""}
            </div>`).join("")}
          </div>
          <form id="comment-form" class="stack no-print" style="margin-top:var(--space-4);">
            <p class="callout hidden" id="draft-note" role="status">Ein nicht abgeschickter Entwurf von diesem Rechner wurde wiederhergestellt. <button type="button" class="btn btn-ghost btn-sm" id="draft-discard">Entwurf verwerfen</button></p>
            ${field(`<label for="cf-body">Neuer Kommentar</label>`, `<textarea id="cf-body" rows="3" maxlength="20000" required placeholder="Antwort an den Melder oder interne Notiz"></textarea>`, `<span class="hint">Strg+Enter sendet. <span class="autosave-status" id="draft-status"></span></span>`)}
            ${field(`<label for="cf-files">Dateien anhängen (optional)</label>`, `<input id="cf-files" type="file" multiple>`)}
            <div class="stack stack-sm">
              <label class="check-line"><input type="checkbox" id="cf-internal"> Interne Notiz (zählt nicht als Reaktion, der Melder sieht sie nie)</label>
              <label class="check-line"${canReply ? "" : ' title="' + escapeHtml(replyHint) + '"'}><input type="checkbox" id="cf-send" ${canReply ? "" : "disabled"}> ${MAIL_ICON} An Melder senden${canReply ? ` (${escapeHtml(t.reporterEmail)})` : ` — ${escapeHtml(replyHint)}`}</label>
            </div>
            <div class="toolbar">
              <span class="spacer"></span>
              <button type="submit" class="btn btn-primary btn-sm">Kommentar speichern</button>
            </div>
            <p class="field-error form-error" hidden></p>
          </form>
        </section>
        <section class="card">
          <div class="card-head"><h3>Arbeitszeit</h3><span class="muted">${fmtMinutes(t.totalMinutes)} gesamt · ${fmtMinutes(t.billableMinutes)} abrechenbar</span></div>
          ${t.timeEntries.length === 0 ? `<p class="muted">Noch keine Zeit erfasst.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Erfasste Arbeitszeit</caption>
            <thead><tr><th scope="col">Datum</th><th scope="col">Mitarbeiter</th><th scope="col">Beschreibung</th><th scope="col" class="num">Minuten</th><th scope="col">Abrechenbar</th><th scope="col" class="no-print"><span class="sr-only">Aktionen</span></th></tr></thead>
            <tbody>${t.timeEntries.map((e) => `<tr><td>${fmtDay(e.workedOn)}</td><td>${escapeHtml(e.authorName)}</td><td>${escapeHtml(e.description || "—")}</td><td class="num">${e.minutes}</td><td>${e.billable ? "✓ ja" : "– nein"}</td><td class="no-print">${e.author === me.username || me.isAdmin ? `<button type="button" class="btn btn-ghost btn-sm time-delete-btn" data-id="${e.id}">Löschen</button>` : ""}</td></tr>`).join("")}</tbody>
          </table></div>`}
          <form id="time-form" class="no-print" style="margin-top:var(--space-4);">
            <div class="field-row">
              ${field(`<label for="tm-minutes">Minuten <span aria-hidden="true">*</span></label>`, `<input id="tm-minutes" type="number" min="1" max="1440" step="1" required placeholder="30">`)}
              ${field(`<label for="tm-date">Datum</label>`, `<input id="tm-date" type="date" value="${todayIso()}">`)}
            </div>
            ${field(`<label for="tm-desc">Beschreibung</label>`, `<input id="tm-desc" maxlength="200" placeholder="Fernwartung, Vor-Ort-Termin …">`)}
            <div class="toolbar" style="margin-top:var(--space-3);">
              <label style="display:flex;gap:8px;align-items:center;font-size:var(--fs-sm)"><input type="checkbox" id="tm-billable" checked> Abrechenbar</label>
              <span class="spacer"></span>
              <button type="submit" class="btn btn-ghost btn-sm">${PLUS_ICON} Zeit erfassen</button>
            </div>
            <p class="field-error form-error" hidden></p>
          </form>
        </section>
      </div>
      <aside class="stack">
        <section class="card card-sm">
          <h3>Fakten</h3>
          <dl class="facts">
            <div><dt>Kunde</dt><dd><a href="#/customers">${escapeHtml(t.customerName || "—")}</a></dd></div>
            <div><dt>Vertrag</dt><dd>${t.contract ? `${escapeHtml(t.contract.name)} <span class="muted">(${KIND_LABELS[t.contract.kind]})</span>` : '<span class="is-empty">kein Vertrag, Standard-SLA</span>'}</dd></div>
            ${t.contract && t.contract.usage ? `<div><dt>Kontingent</dt><dd>${quotaHtml(t.contract.usage)}</dd></div>` : ""}
            <div><dt>Kategorie</dt><dd>${t.category ? escapeHtml(t.category) : '<span class="is-empty">—</span>'}</dd></div>
            <div><dt>Quelle</dt><dd>${escapeHtml(SOURCE_LABELS[t.source] || t.source)}</dd></div>
            <div><dt>Melder</dt><dd>${t.reporterName ? escapeHtml(t.reporterName) : '<span class="is-empty">—</span>'}${t.reporterEmail ? `<br><a href="mailto:${escapeHtml(t.reporterEmail)}">${escapeHtml(t.reporterEmail)}</a>` : ""}</dd></div>
            <div><dt>Angelegt</dt><dd>${fmtDate(t.createdAt)}${t.createdBy ? ` <span class="muted">von ${escapeHtml(userLabel(t.createdBy))}</span>` : ""}</dd></div>
            <div><dt>Aktualisiert</dt><dd>${fmtDate(t.updatedAt)}</dd></div>
            ${t.dueAt ? `<div><dt>Fällig</dt><dd class="${t.dueAt < Date.now() && !isClosed ? "status-fail" : ""}">${fmtDate(t.dueAt)}${t.dueAt < Date.now() && !isClosed ? " (überschritten)" : ""}</dd></div>` : ""}
            ${t.resolvedAt ? `<div><dt>Gelöst</dt><dd>${fmtDate(t.resolvedAt)}</dd></div>` : ""}
            ${t.closedAt ? `<div><dt>Geschlossen</dt><dd>${fmtDate(t.closedAt)}</dd></div>` : ""}
          </dl>
        </section>
        <section class="card card-sm">
          <h3>SLA</h3>
          <dl class="facts">
            ${slaRow(`Reaktion (${t.slaHours.responseHours} h)`, t.sla.response)}
            ${slaRow(`Lösung (${t.slaHours.resolveHours} h)`, t.sla.resolve)}
            ${t.firstResponseAt ? `<div><dt>Erste Antwort</dt><dd>${fmtDate(t.firstResponseAt)}</dd></div>` : `<div><dt>Erste Antwort</dt><dd class="is-empty">noch keine öffentliche Antwort</dd></div>`}
          </dl>
        </section>
        ${t.customerCentralId ? `<section class="card card-sm no-print" id="device-card">
          <div class="card-head"><h3>Betroffenes Gerät</h3></div>
          <p id="device-current">${t.deviceRef ? `${SERVER_ICON} <strong>${escapeHtml(t.deviceRef.name)}</strong>` : '<span class="muted">Kein Gerät zugeordnet.</span>'}</p>
          <div class="cluster">
            <button type="button" class="btn btn-ghost btn-sm" id="device-pick">${t.deviceRef ? "Anderes Gerät wählen" : "Gerät zuordnen"}</button>
            ${t.deviceRef ? `<button type="button" class="btn btn-ghost btn-sm" id="device-clear">Zuordnung entfernen</button>` : ""}
          </div>
          <p class="field-error" id="device-error" hidden></p>
        </section>` : ""}
        <section class="card card-sm no-print" id="kb-card">
          <div class="card-head"><h3>Passendes Wissen</h3></div>
          <ul class="kb-list" id="kb-list"><li class="muted">Wird gesucht …</li></ul>
          <div class="cluster" style="margin-top:var(--space-3);">
            ${knowUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(knowUrl)}">${BOOK_ICON} Aus Ticket dokumentieren</a>` : ""}
            ${runbooksUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(runbooksUrl)}">Runbook empfehlen</a>` : ""}
          </div>
        </section>
        <section class="card card-sm">
          <h3>Statuslink für den Melder</h3>
          <p class="muted">Diesen Link bekommt der Melder in der Eingangsbestätigung. Er zeigt Nummer, Titel, Status und die öffentlichen Kommentare — sonst nichts.</p>
          ${maskedFieldHtml("status-link", t.statusUrl || "")}
        </section>
        <!-- Zwei Sichten auf denselben Verlauf: „Technische Aktivität" ist alles, was intern
             passiert ist (Status, Zeit, Zuweisung, Verknüpfung); „Kundenkommunikation" sind die
             Kommentare, die der Melder sieht, plus die Post in beide Richtungen. Vorher lief
             beides ungetrennt durcheinander. -->
        <section class="card card-sm">
          <div class="card-head"><h3>Verlauf</h3></div>
          <div class="chips no-print" role="group" aria-label="Verlauf filtern">
            <button type="button" class="chip log-chip" data-log="alle" aria-pressed="true">Alles</button>
            <button type="button" class="chip log-chip" data-log="technik" aria-pressed="false">Technische Aktivität</button>
            <button type="button" class="chip log-chip" data-log="kunde" aria-pressed="false">Kundenkommunikation</button>
          </div>
          <ul class="timeline" id="timeline">${timelineHtml(t, "alle", eventText)}</ul>
        </section>
      </aside>
    </div>
  `;

  const statusError = document.getElementById("status-error");
  const showStatusError = (msg) => { statusError.textContent = msg || ""; statusError.hidden = !msg; };
  // Statuswechsel, Zuständigkeit und Priorität werden sofort gespeichert — die Anzeige sagt das,
  // statt den Nutzer raten zu lassen, ob seine Auswahl angekommen ist.
  const autosave = document.getElementById("autosave");
  function setAutosave(state, text) {
    if (!autosave) return;
    autosave.className = `autosave-status${state ? ` is-${state}` : ""}`;
    autosave.textContent = text || "";
  }
  async function patch(body) {
    showStatusError("");
    setAutosave("", "Speichert …");
    try {
      await api(`/api/tickets/${t.id}`, { method: "PATCH", body });
      pendingAutosave = `Gespeichert ${new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`;
      render();
    } catch (err) {
      setAutosave("error", "Nicht gespeichert");
      showStatusError(err.message);
    }
  }
  if (pendingAutosave) { setAutosave("saved", pendingAutosave); pendingAutosave = null; }
  view.querySelectorAll(".status-btn").forEach((b) => b.addEventListener("click", () => patch({ status: b.dataset.status })));
  document.getElementById("resolve-btn")?.addEventListener("click", () => patch({ status: "geloest" }));
  document.getElementById("td-assignee").addEventListener("change", (e) => patch({ assignee: e.target.value }));
  document.getElementById("td-priority").addEventListener("change", (e) => patch({ priority: e.target.value }));
  document.getElementById("edit-ticket-btn").addEventListener("click", () => openTicketDialog(t));

  // „⋯"-Menü: öffnet und schließt sich wie das Kontomenü, Escape gibt den Fokus zurück.
  const moreBtn = document.getElementById("more-actions-btn");
  const morePanel = document.getElementById("more-actions");
  if (moreBtn && morePanel) {
    const setOpen = (open) => { morePanel.classList.toggle("hidden", !open); moreBtn.setAttribute("aria-expanded", String(open)); };
    moreBtn.addEventListener("click", () => setOpen(morePanel.classList.contains("hidden")));
    // Wie beim Spaltenmenü: der Hörer am Dokument trägt sich aus, sobald seine Ansicht weg ist.
    const onClickAway = (e) => {
      if (!morePanel.isConnected) { document.removeEventListener("click", onClickAway); return; }
      if (!e.target.closest(".overflow-menu")) setOpen(false);
    };
    document.addEventListener("click", onClickAway);
    morePanel.addEventListener("keydown", (e) => { if (e.key === "Escape") { setOpen(false); moreBtn.focus(); } });
  }

  // Verlauf: „Alles" / „Technische Aktivität" / „Kundenkommunikation"
  view.querySelectorAll(".log-chip").forEach((chip) =>
    chip.addEventListener("click", () => {
      view.querySelectorAll(".log-chip").forEach((c) => c.setAttribute("aria-pressed", String(c === chip)));
      document.getElementById("timeline").innerHTML = timelineHtml(t, chip.dataset.log, eventText);
    })
  );

  // --- Beobachten ---
  document.getElementById("watch-btn").addEventListener("click", async () => {
    try {
      await api(`/api/tickets/${t.id}/watch`, { method: "POST", body: { watch: !t.watching } });
      render();
    } catch (err) {
      showStatusError(err.message);
    }
  });

  // --- Tags ---
  const tagError = document.getElementById("tag-error");
  const showTagError = (msg) => { tagError.textContent = msg || ""; tagError.hidden = !msg; };
  document.getElementById("tag-add-btn")?.addEventListener("click", async () => {
    const tagId = document.getElementById("tag-select").value;
    if (!tagId) { showTagError("Bitte einen Tag wählen."); return; }
    showTagError("");
    try {
      await api(`/api/tickets/${t.id}/tags`, { method: "POST", body: { tagId: Number(tagId) } });
      render();
    } catch (err) {
      showTagError(err.message);
    }
  });
  view.querySelectorAll(".tag-remove").forEach((b) => b.addEventListener("click", async () => {
    try {
      await api(`/api/tickets/${t.id}/tags/${b.dataset.tag}`, { method: "DELETE" });
      render();
    } catch (err) {
      showTagError(err.message);
    }
  }));

  // --- Checkliste ---
  const checkForm = document.getElementById("check-form");
  checkForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = document.getElementById("check-text").value.trim();
    if (!text) { showFormError(checkForm.parentElement, "Text erforderlich."); return; }
    try {
      await api(`/api/tickets/${t.id}/checklist`, { method: "POST", body: { text } });
      render();
    } catch (err) {
      showFormError(checkForm.parentElement, err.message);
    }
  });
  view.querySelectorAll(".check-box").forEach((box) => box.addEventListener("change", async () => {
    try {
      await api(`/api/checklist/${box.dataset.id}`, { method: "PATCH", body: { done: box.checked } });
      render();
    } catch (err) {
      box.checked = !box.checked;
      showFormError(checkForm.parentElement, err.message);
    }
  }));
  view.querySelectorAll(".check-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog("Diesen Punkt aus der Checkliste löschen?"))) return;
    try {
      await api(`/api/checklist/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) {
      showFormError(checkForm.parentElement, err.message);
    }
  }));

  // --- Anhänge ---
  const attachForm = document.getElementById("attach-form");
  attachForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("attach-files");
    if (!input.files || input.files.length === 0) { showFormError(attachForm.parentElement, "Bitte mindestens eine Datei wählen."); return; }
    showFormError(attachForm.parentElement, "");
    try {
      await apiUpload(`/api/tickets/${t.id}/attachments`, [...input.files]);
      render();
    } catch (err) {
      showFormError(attachForm.parentElement, err.message);
    }
  });
  wireAttachmentDeletes(view, () => render(), (msg) => showFormError(attachForm.parentElement, msg));

  const commentForm = document.getElementById("comment-form");
  // Kommentarentwurf je Ticket im lokalen Speicher: ein versehentlich geschlossener Reiter oder
  // ein Klick auf „Zurück" mitten im Schreiben kostet sonst den halben Text. Der Entwurf lebt nur
  // in diesem Browser und verschwindet, sobald der Kommentar gespeichert ist.
  const draftKey = `tickets.draft.${t.id}`;
  const bodyEl = document.getElementById("cf-body");
  const draftStatus = document.getElementById("draft-status");
  const draftNote = document.getElementById("draft-note");
  function readDraft() {
    try { return localStorage.getItem(draftKey) || ""; } catch { return ""; }
  }
  function writeDraft(value) {
    try { if (value) localStorage.setItem(draftKey, value); else localStorage.removeItem(draftKey); } catch { /* privates Fenster */ }
  }
  const restored = readDraft();
  if (restored) {
    bodyEl.value = restored;
    draftNote.classList.remove("hidden");
  }
  document.getElementById("draft-discard")?.addEventListener("click", () => {
    writeDraft("");
    bodyEl.value = "";
    draftNote.classList.add("hidden");
    if (draftStatus) draftStatus.textContent = "";
    bodyEl.focus();
  });
  let draftTimer;
  bodyEl.addEventListener("input", () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      writeDraft(bodyEl.value.trim());
      if (draftStatus) draftStatus.textContent = bodyEl.value.trim() ? "Entwurf gesichert" : "";
    }, 800);
  });

  const submitComment = async () => {
    const body = document.getElementById("cf-body").value.trim();
    if (!body) { showFormError(commentForm, "Kommentartext erforderlich."); return; }
    const files = [...(document.getElementById("cf-files").files || [])];
    showFormError(commentForm, "");
    try {
      // Erst die Dateien hochladen, dann den Kommentar: so kennt er ihre Kennungen und die
      // Antwortmail kann sie mitnehmen.
      let attachmentIds = [];
      if (files.length) attachmentIds = (await apiUpload(`/api/tickets/${t.id}/attachments`, files)).attachments.map((a) => a.id);
      const result = await api(`/api/tickets/${t.id}/comments`, {
        method: "POST",
        body: { body, internal: document.getElementById("cf-internal").checked, sendMail: document.getElementById("cf-send").checked, attachmentIds },
      });
      if (result.mail && result.mail.sent === false) flash("Der Kommentar ist gespeichert, die E-Mail konnte aber nicht versendet werden.", "warn");
      else if (result.mail && result.mail.sent && result.mail.skipped && result.mail.skipped.length) {
        flash(`Antwort gesendet. Zu groß für die E-Mail und nur am Ticket abgelegt: ${result.mail.skipped.join(", ")}.`, "warn");
      } else if (result.mail && result.mail.sent) {
        flash(`Antwort an ${result.mail.to} gesendet.`, "ok");
      }
      writeDraft("");
      render();
    } catch (err) {
      showFormError(commentForm, err.message);
    }
  };
  commentForm.addEventListener("submit", (e) => { e.preventDefault(); submitComment(); });
  document.getElementById("cf-body").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitComment(); } });

  const timeForm = document.getElementById("time-form");
  timeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const minutes = Number(document.getElementById("tm-minutes").value);
    if (!Number.isInteger(minutes) || minutes <= 0) { showFormError(timeForm, "Minuten müssen eine ganze Zahl ab 1 sein."); return; }
    try {
      await api(`/api/tickets/${t.id}/time`, { method: "POST", body: { minutes, billable: document.getElementById("tm-billable").checked, description: document.getElementById("tm-desc").value, workedOn: document.getElementById("tm-date").value || null } });
      render();
    } catch (err) {
      showFormError(timeForm, err.message);
    }
  });
  // Eine Zeitbuchung ist abrechnungsrelevant und es gibt keinen Papierkorb für sie: die Frage
  // nennt deshalb Minuten, Tag und Mitarbeiter, damit klar ist, WAS verschwindet.
  view.querySelectorAll(".time-delete-btn").forEach((b) => b.addEventListener("click", async () => {
    const entry = t.timeEntries.find((e) => String(e.id) === String(b.dataset.id)) || {};
    const what = entry.minutes ? `${entry.minutes} Minuten vom ${fmtDay(entry.workedOn)}${entry.authorName ? ` (${entry.authorName})` : ""}` : "diesen Zeiteintrag";
    if (!(await confirmDialog(`${what} endgültig löschen? Die Zeit fällt aus dem Leistungsnachweis heraus; einen Papierkorb gibt es dafür nicht. Das Löschen steht danach im Verlauf des Tickets.`))) return;
    try {
      await api(`/api/time-entries/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) {
      showFormError(timeForm, err.message);
    }
  }));

  // --- Statuslink (maskiert, mit Aufdecken und Kopieren) ---
  wireMaskedFields(view);

  // --- Timer ---
  document.getElementById("ticket-timer-btn").addEventListener("click", async () => {
    try {
      if (t.timer && t.timer.running) await stopTimerAndLog();
      else {
        await api(`/api/tickets/${t.id}/timer/start`, { method: "POST" });
        await refreshTimerBar();
        render();
      }
    } catch (err) {
      showStatusError(err.message);
    }
  });

  // --- Verknüpfungen ---
  const linkForm = document.getElementById("link-form");
  linkForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = document.getElementById("link-other").value.trim().replace(/^t-?/i, "");
    const number = Number(raw);
    if (!Number.isInteger(number) || number <= 0) { showFormError(linkForm.parentElement, "Bitte eine Ticketnummer angeben, z. B. 1001."); return; }
    showFormError(linkForm.parentElement, "");
    try {
      const other = await findTicketByNumber(number);
      if (!other) { showFormError(linkForm.parentElement, `Kein Ticket mit der Nummer ${number} gefunden.`); return; }
      await api(`/api/tickets/${t.id}/links`, { method: "POST", body: { otherId: other.id, kind: document.getElementById("link-kind").value } });
      render();
    } catch (err) {
      showFormError(linkForm.parentElement, err.message);
    }
  });
  view.querySelectorAll(".link-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog("Verknüpfung lösen? Beide Tickets bleiben erhalten."))) return;
    try {
      await api(`/api/tickets/${t.id}/links/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) {
      showFormError(linkForm.parentElement, err.message);
    }
  }));
  document.getElementById("merge-btn").addEventListener("click", () => openMergeDialog(t));

  // --- Gerät und Wissenseinträge (beide optional, beide still bei Nichtverfügbarkeit) ---
  document.getElementById("device-pick")?.addEventListener("click", () => openDevicePicker(t));
  document.getElementById("device-clear")?.addEventListener("click", async () => {
    try {
      await api(`/api/tickets/${t.id}/device`, { method: "PUT", body: { deviceRef: null } });
      render();
    } catch (err) {
      const el = document.getElementById("device-error");
      el.textContent = err.message;
      el.hidden = false;
    }
  });
  loadKnowledge(t.id);
}

// Wissensvorschläge werden nachgeladen. Die Karte bleibt jetzt stehen (sie trägt auch „Aus Ticket
// dokumentieren" und „Runbook empfehlen"); nur die Liste sagt, ob etwas gefunden wurde.
async function loadKnowledge(ticketId) {
  const list = document.getElementById("kb-list");
  if (!list) return;
  let data;
  try {
    data = await api(`/api/tickets/${ticketId}/knowledge`);
  } catch {
    list.innerHTML = `<li class="muted">– Wissensdatenbank nicht erreichbar.</li>`;
    return;
  }
  if (!data.available) {
    list.innerHTML = `<li class="muted">– Wissensdatenbank nicht angebunden.</li>`;
    return;
  }
  if (data.items.length === 0) {
    list.innerHTML = `<li class="muted">Kein passender Eintrag gefunden.</li>`;
    return;
  }
  list.innerHTML = data.items
    .map((i) => `<li>${BOOK_ICON} ${i.url ? `<a href="${escapeHtml(i.url)}" target="_blank" rel="noopener">${escapeHtml(i.title)}</a>` : escapeHtml(i.title)}</li>`)
    .join("");
}

async function openDevicePicker(t) {
  const overlay = openDialog(`<h2>Gerät zuordnen</h2><div class="loading-state" role="status"><span class="sr-only">Lädt Geräte …</span><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`);
  let data;
  try {
    data = await api(`/api/customers/${t.customerId}/devices`);
  } catch (err) {
    overlay.querySelector(".dialog-card").innerHTML = `<h2>Geräte nicht verfügbar</h2><p>${escapeHtml(err.message)}</p><div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Schließen</button></div>`;
    overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
    return;
  }
  if (!data.available || data.devices.length === 0) {
    overlay.querySelector(".dialog-card").innerHTML = `<h2>Keine Geräte gefunden</h2>
      <p>${data.available ? "Für diesen Kunden ist in der IT-Dokumentation kein Gerät hinterlegt." : "Die IT-Dokumentation ist gerade nicht erreichbar oder kennt diesen Kunden nicht."}</p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Schließen</button></div>`;
    overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
    return;
  }
  overlay.querySelector(".dialog-card").innerHTML = `
    <h2>Gerät zuordnen</h2>
    <p class="muted">Die Liste kommt aus der IT-Dokumentation. Am Ticket bleibt nur ein Verweis stehen — Gerätedaten werden nicht kopiert.</p>
    <ul class="pick-list">
      ${data.devices.map((d) => `<li><button type="button" class="pick-item" data-device="${escapeHtml(JSON.stringify(d))}">
        <strong>${escapeHtml(d.name)}</strong>
        <span class="muted">${escapeHtml([d.type, d.location].filter(Boolean).join(" · ") || "ohne weitere Angaben")}</span>
      </button></li>`).join("")}
    </ul>
    <p class="field-error form-error" hidden></p>
    <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button></div>`;
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelectorAll(".pick-item").forEach((b) => b.addEventListener("click", async () => {
    try {
      const deviceRef = JSON.parse(b.dataset.device);
      await api(`/api/tickets/${t.id}/device`, { method: "PUT", body: { deviceRef } });
      overlay.remove();
      render();
    } catch (err) {
      showFormError(overlay, err.message);
    }
  }));
}

// Verknüpfen und Zusammenführen sprechen von der Ticketnummer, die Schnittstelle von der
// Kennung: die Suche liefert beides, gelten lassen wir nur den Treffer mit genau dieser Nummer.
async function findTicketByNumber(number) {
  const found = await api(`/api/tickets?q=${encodeURIComponent(String(number))}`);
  return found.tickets.find((x) => x.number === number) || null;
}

// Zusammenführen ist dauerhaft und nicht umkehrbar. Deshalb: Vorschau, sobald die Zielnummer
// steht (wie viele Kommentare, Minuten und Anhänge wandern, wechselt der Kunde?), und danach eine
// Bestätigung, die Objekt und Auswirkung beim Namen nennt.
function openMergeDialog(t) {
  const overlay = openDialog(`
    <h2>Ticket zusammenführen</h2>
    <p class="muted">${escapeHtml(t.label)} geht im Zielticket auf: Kommentare, Zeiten und Anhänge wandern dorthin, ${escapeHtml(t.label)} wird geschlossen und als Duplikat verknüpft. Gelöscht wird nichts — rückgängig machen lässt sich der Vorgang aber auch nicht.</p>
    <form id="merge-form" class="stack">
      ${field(`<label for="mg-target">Zielticket (Nummer) <span aria-hidden="true">*</span></label>`, `<input id="mg-target" required inputmode="numeric" maxlength="12" placeholder="1001">`, `<span class="hint">Das Ticket, das bestehen bleibt.</span>`)}
      <div class="callout hidden" id="mg-preview" role="status"></div>
      ${field(`<label for="mg-comment">Interne Notiz im Ziel (optional)</label>`, `<textarea id="mg-comment" rows="2" maxlength="2000" placeholder="Warum zusammengeführt?"></textarea>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Zusammenführen</button></div>
    </form>
  `);
  const preview = overlay.querySelector("#mg-preview");
  let previewData = null;
  let previewTimer;
  async function refreshPreview() {
    previewData = null;
    preview.classList.add("hidden");
    const number = Number(overlay.querySelector("#mg-target").value.trim().replace(/^t-?/i, ""));
    if (!Number.isInteger(number) || number <= 0) return;
    const target = await findTicketByNumber(number);
    if (!target || target.id === t.id) return;
    try {
      previewData = await api(`/api/tickets/${t.id}/merge-preview?targetId=${target.id}`);
    } catch {
      return;
    }
    const m = previewData.moves;
    preview.innerHTML = `<strong>Vorschau:</strong> ${escapeHtml(previewData.source.label)} → ${escapeHtml(previewData.target.label)} „${escapeHtml(previewData.target.title)}“.
      Es wandern ${m.comments} Kommentar(e), ${m.times} Zeiteintrag/-einträge (${fmtMinutes(m.minutes)}), ${m.attachments} Anhang/Anhänge, ${m.tags} Tag(s) und ${m.watchers} Beobachter.
      ${previewData.customerChanges ? `<br><strong>Achtung:</strong> Der Kunde wechselt von ${escapeHtml(previewData.source.customerName || "—")} zu ${escapeHtml(previewData.target.customerName || "—")} — die Zeiten landen im Leistungsnachweis des Ziels.` : ""}`;
    preview.classList.remove("hidden");
  }
  overlay.querySelector("#mg-target").addEventListener("input", () => { clearTimeout(previewTimer); previewTimer = setTimeout(refreshPreview, 400); });

  wireDialogForm(overlay, "#merge-form", async () => {
    const number = Number(overlay.querySelector("#mg-target").value.trim().replace(/^t-?/i, ""));
    if (!Number.isInteger(number) || number <= 0) { showFormError(overlay, "Bitte eine Ticketnummer angeben."); return; }
    const target = await findTicketByNumber(number);
    if (!target) { showFormError(overlay, `Kein Ticket mit der Nummer ${number} gefunden.`); return; }
    if (!previewData || previewData.target.id !== target.id) await refreshPreview();
    const m = (previewData && previewData.moves) || { comments: 0, times: 0, attachments: 0 };
    const ok = await confirmDialog(
      `${t.label} „${t.title}“ wird in T-${number} zusammengeführt und geschlossen. ${m.comments} Kommentar(e), ${m.times} Zeiteintrag/-einträge und ${m.attachments} Anhang/Anhänge wandern mit. Der Vorgang lässt sich nicht rückgängig machen.`,
      "Zusammenführen"
    );
    if (!ok) return;
    const r = await api(`/api/tickets/${t.id}/merge`, { method: "POST", body: { targetId: target.id, comment: overlay.querySelector("#mg-comment").value } });
    overlay.remove();
    flash(`Zusammengeführt: ${r.moved.comments} Kommentar(e), ${r.moved.times} Zeiteintrag/-einträge, ${r.moved.attachments} Anhang/Anhänge übernommen.`);
    navigate(`#/tickets/${r.targetId}`);
  });
}

// --- Kunden -------------------------------------------------------------------------------------
// Standardmäßig ausgeblendet: ein deaktivierter Kunde soll nicht im Weg stehen, bleibt aber über
// den Filter erreichbar (z. B. um seine alten Tickets/Verträge nachzuschlagen).
let customersShowInactive = false;

async function renderCustomers() {
  await loadCustomers();
  const inactiveCount = customersCache.filter((c) => c.active === false).length;
  const rows = customersCache.filter((c) => customersShowInactive || c.active !== false);
  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">Kunden <span class="muted">(${rows.length})</span></h2>
      <span class="spacer"></span>
      ${inactiveCount > 0 ? `<label class="check-line"><input type="checkbox" id="cust-show-inactive" ${customersShowInactive ? "checked" : ""}> Inaktive einblenden (${inactiveCount} im Papierkorb)</label>` : ""}
      <button type="button" class="btn btn-primary" id="new-customer-btn">${PLUS_ICON} Kunde anlegen</button>
    </div>
    <div id="customers-body"></div>
  `;
  document.getElementById("new-customer-btn").addEventListener("click", () => openCustomerDialog(null));
  // Über renderVerwaltung(), damit die Pillenleiste des Sammelreiters nicht verloren geht.
  document.getElementById("cust-show-inactive")?.addEventListener("change", (e) => { customersShowInactive = e.target.checked; renderVerwaltung(); });
  const body = document.getElementById("customers-body");
  if (customersCache.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Noch keine Kunden</h2><p>Ein Kunde bündelt Tickets, Verträge und den Leistungsnachweis. Jeder Kunde kann ein eigenes Meldeformular bekommen.</p><button type="button" class="btn btn-primary" id="empty-new-customer">Ersten Kunden anlegen</button></div>`;
    document.getElementById("empty-new-customer").addEventListener("click", () => openCustomerDialog(null));
    return;
  }
  if (rows.length === 0) {
    body.innerHTML = `<p class="muted">Keine aktiven Kunden — „Inaktive einblenden" oben zeigt die deaktivierten.</p>`;
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Kundenliste</caption>
    <thead><tr><th scope="col">Nummer</th><th scope="col">Name</th><th scope="col">Kontakt</th><th scope="col" class="num">Offene Tickets</th><th scope="col" class="num">Aktive Verträge</th><th scope="col">Meldeformular</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${rows.map((c) => `<tr>
      <td class="mono">${c.number ? escapeHtml(c.number) : "—"}</td>
      <td class="name-cell"><strong>${escapeHtml(c.name)}</strong>${c.active === false ? ` <span class="status-warn">● im Papierkorb</span>` : ""}${c.notes ? `<br><span class="muted" style="font-size:var(--fs-xs)">${escapeHtml(c.notes.slice(0, 80))}${c.notes.length > 80 ? "…" : ""}</span>` : ""}${c.active === false ? `<br><span class="muted" style="font-size:var(--fs-xs)">Daten ausgeblendet · ${c.trashUrl ? `<a href="${escapeHtml(c.trashUrl)}" target="_blank" rel="noopener">im Kundenstamm wiederherstellen</a>` : "im Kundenstamm wiederherstellen"}</span>` : ""}</td>
      <td>${c.contactName ? escapeHtml(c.contactName) : "—"}${c.contactEmail ? `<br><a href="mailto:${escapeHtml(c.contactEmail)}">${escapeHtml(c.contactEmail)}</a>` : ""}</td>
      <td class="num">${c.openTickets}</td>
      <td class="num">${c.activeContracts}</td>
      <td>${c.formEnabled ? `<span class="status-ok">✓ aktiv</span>` : `<span class="status-unknown">– aus</span>`}</td>
      <td><div class="cluster"><button type="button" class="btn btn-ghost btn-sm customer-edit-btn" data-id="${c.id}">Bearbeiten</button><button type="button" class="btn btn-ghost btn-sm customer-form-btn" data-id="${c.id}">Meldeformular</button>${me.isAdmin ? `<button type="button" class="btn btn-danger btn-sm customer-delete-btn" data-id="${c.id}">Deaktivieren</button>` : ""}</div></td>
    </tr>`).join("")}</tbody>
  </table></div>`;
  body.querySelectorAll(".customer-edit-btn").forEach((b) => b.addEventListener("click", () => openCustomerDialog(customersCache.find((c) => c.id === Number(b.dataset.id)))));
  body.querySelectorAll(".customer-form-btn").forEach((b) => b.addEventListener("click", () => openFormTokenDialog(Number(b.dataset.id))));
  body.querySelectorAll(".customer-delete-btn").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog("Kunden wirklich deaktivieren? Das geht nur ohne Tickets. Er verschwindet aus Auswahlfeldern; seine Daten (Verträge, Leistungsnachweis) bleiben erhalten."))) return;
    try {
      await api(`/api/customers/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) {
      view.querySelector("#customers-body").insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
    }
  }));
}

function openCustomerDialog(existing) {
  const c = existing || {};
  const centralLink = c.centralId && window.stack && window.stack.url
    ? `<a class="btn btn-ghost btn-sm" href="${window.stack.url("customers")}#/kunden/${encodeURIComponent(c.centralId)}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a>`
    : "";
  const overlay = openDialog(`
    <h2>${existing ? "Kunde bearbeiten" : "Kunde anlegen"}</h2>
    <form id="customer-form" class="stack">
      ${field(`<label for="cu-name">Name <span aria-hidden="true">*</span></label>`, `<input id="cu-name" required maxlength="120" value="${escapeHtml(c.name || "")}" placeholder="Kunde Beispiel GmbH">`)}
      <p class="muted" style="font-size:var(--fs-xs)">Adresse, weitere Ansprechpartner, Tags und Notizen im Firmenstammdatensatz pflegst du im Kundenstamm${centralLink ? "." : " (Link erscheint hier, sobald der Kunde übernommen ist)."} Ansprechpartner-E-Mail unten nutzt tickets nur für die automatische Zuordnung eingehender Mails.</p>
      ${c.active === false ? `<p class="status-unknown">● Dieser Kunde ist im Kundenstamm deaktiviert und steht in Auswahlfeldern nicht mehr zur Verfügung.</p>` : ""}
      ${centralLink ? `<div class="actions" style="justify-content:flex-start;">${centralLink}</div>` : ""}
      <div class="field-row">
        ${field(`<label for="cu-contact">Ansprechpartner</label>`, `<input id="cu-contact" maxlength="200" value="${escapeHtml(c.contactName || "")}">`)}
        ${field(`<label for="cu-email">E-Mail</label>`, `<input id="cu-email" type="email" maxlength="254" value="${escapeHtml(c.contactEmail || "")}">`)}
      </div>
      ${field(`<label for="cu-notes">Notizen</label>`, `<textarea id="cu-notes" rows="3" maxlength="5000">${escapeHtml(c.notes || "")}</textarea>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Kunde anlegen"}</button>
      </div>
    </form>
  `);
  wireDialogForm(overlay, "#customer-form", async () => {
    const body = { name: overlay.querySelector("#cu-name").value, contactName: overlay.querySelector("#cu-contact").value, contactEmail: overlay.querySelector("#cu-email").value, notes: overlay.querySelector("#cu-notes").value };
    await saveRecord("/api/customers", existing, body);
    overlay.remove();
    if (activeTab === "customers") render();
    else navigate("#/customers");
  });
}

async function openFormTokenDialog(customerId) {
  let c = await api(`/api/customers/${customerId}`);
  const overlay = openDialog(`<h2>Meldeformular: ${escapeHtml(c.name)}</h2><div id="ft-body"></div>`);
  function renderBody() {
    const body = overlay.querySelector("#ft-body");
    body.innerHTML = `
      <p class="muted">Über diesen Link melden Mitarbeiter des Kunden Störungen ohne Anmeldung. Der Link enthält ein Geheimnis — nur an den Kunden weitergeben.</p>
      <div class="facts" style="margin:var(--space-3) 0;"><div><dt>Zustand</dt><dd>${c.formEnabled ? `<span class="status-ok">✓ aktiv</span>` : `<span class="status-unknown">– deaktiviert</span>`}</dd></div></div>
      ${c.formEnabled ? field(`<label for="ft-url">Formular-Link</label>`, maskedFieldHtml("ft-url", c.formUrl)) : ""}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-close">Schließen</button>
        ${c.formEnabled ? `<button type="button" class="btn btn-ghost" id="ft-rotate">Link erneuern</button><button type="button" class="btn btn-danger" id="ft-disable">Deaktivieren</button>` : `<button type="button" class="btn btn-primary" id="ft-enable">Aktivieren</button>`}
      </div>`;
    wireMaskedFields(body);
    body.querySelector("#dlg-close").addEventListener("click", () => { overlay.remove(); if (activeTab === "customers") render(); });
    const act = async (action) => {
      try {
        c = { ...c, ...(await api(`/api/customers/${customerId}/form-token`, { method: "POST", body: { action } })) };
        renderBody();
      } catch (err) {
        showFormError(overlay, err.message);
      }
    };
    body.querySelector("#ft-enable")?.addEventListener("click", () => act("enable"));
    body.querySelector("#ft-disable")?.addEventListener("click", async () => { if (await confirmDialog("Meldeformular deaktivieren? Der bisherige Link funktioniert dann nicht mehr.", "Deaktivieren")) act("disable"); });
    body.querySelector("#ft-rotate")?.addEventListener("click", async () => { if (await confirmDialog("Link erneuern? Der bisherige Link wird sofort ungültig.", "Erneuern")) act("rotate"); });
  }
  renderBody();
}

// --- Verträge -----------------------------------------------------------------------------------
let contractFilter = { customerId: "" };

async function renderContracts() {
  await loadCustomers();
  const data = await api(`/api/contracts${contractFilter.customerId ? `?customerId=${contractFilter.customerId}` : ""}`);
  view.innerHTML = `
    <div class="toolbar" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">Verträge <span class="muted">(${data.contracts.length})</span></h2>
      <label class="sr-only" for="cf-customer">Kunde</label>
      <select id="cf-customer" style="max-width:220px;">${customerOptionsHtml(contractFilter.customerId, { empty: "Alle Kunden" })}</select>
      <span class="spacer"></span>
      <button type="button" class="btn btn-primary" id="new-contract-btn">${PLUS_ICON} Vertrag anlegen</button>
    </div>
    <div id="contracts-body"></div>
  `;
  document.getElementById("cf-customer").addEventListener("change", (e) => { contractFilter.customerId = e.target.value; renderContracts(); });
  document.getElementById("new-contract-btn").addEventListener("click", () => openContractDialog(null));
  const body = document.getElementById("contracts-body");
  if (data.contracts.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Noch keine Verträge</h2><p>Ein Vertrag legt fest, wie Arbeitszeit abgerechnet wird (Stundenpaket, Flatrate, Einzelabrechnung) und welche SLA-Fristen für Tickets des Kunden gelten.</p><button type="button" class="btn btn-primary" id="empty-new-contract">Ersten Vertrag anlegen</button></div>`;
    document.getElementById("empty-new-contract").addEventListener("click", () => openContractDialog(null));
    return;
  }
  const byCustomer = new Map();
  for (const c of data.contracts) {
    if (!byCustomer.has(c.customerId)) byCustomer.set(c.customerId, []);
    byCustomer.get(c.customerId).push(c);
  }
  body.innerHTML = [...byCustomer.entries()].map(([cid, list]) => `
    <section class="card" style="margin-bottom:var(--space-4);">
      <h3>${escapeHtml(customerName(cid))}</h3>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Verträge</caption>
        <thead><tr><th scope="col">Vertrag</th><th scope="col">Art</th><th scope="col">Periode</th><th scope="col">Kontingent (laufende Periode)</th><th scope="col">Ablauf</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${list.map((c) => `<tr>
          <td><strong>${escapeHtml(c.name)}</strong>${c.hourlyRate ? `<br><span class="muted" style="font-size:var(--fs-xs)">${c.hourlyRate.toLocaleString("de-DE")} €/h</span>` : ""}</td>
          <td>${KIND_LABELS[c.kind]}${c.hoursIncluded ? ` · ${c.hoursIncluded.toLocaleString("de-DE")} h` : ""}</td>
          <td>${PERIOD_LABELS[c.period]}${c.usage && c.usage.window ? `<br><span class="muted" style="font-size:var(--fs-xs)">${fmtDay(c.usage.window.start)}${c.usage.window.end ? ` – ${fmtDay(c.usage.window.end)}` : " – offen"}</span>` : ""}</td>
          <td>${quotaHtml(c.usage)}</td>
          <td>${c.renewsAt ? `${fmtDay(c.renewsAt)}<br><span class="${RENEWAL_CLASS[c.renewalState] || ""}">${RENEWAL_LABELS[c.renewalState] || ""}</span>` : '<span class="muted">unbefristet</span>'}</td>
          <td>${c.active ? `<span class="status-ok">✓ aktiv</span>` : `<span class="status-unknown">– inaktiv</span>`}</td>
          <td><div class="cluster"><button type="button" class="btn btn-ghost btn-sm contract-edit-btn" data-id="${c.id}">Bearbeiten</button>${me.isAdmin ? `<button type="button" class="btn btn-danger btn-sm contract-delete-btn" data-id="${c.id}">Löschen</button>` : ""}</div></td>
        </tr>`).join("")}</tbody>
      </table></div>
    </section>`).join("");
  body.querySelectorAll(".contract-edit-btn").forEach((b) => b.addEventListener("click", () => openContractDialog(data.contracts.find((c) => c.id === Number(b.dataset.id)))));
  body.querySelectorAll(".contract-delete-btn").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog("Vertrag wirklich löschen? Tickets und Zeiteinträge verlieren die Vertragszuordnung."))) return;
    try {
      await api(`/api/contracts/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) {
      body.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
    }
  }));
}

function openContractDialog(existing) {
  const c = existing || {};
  const slaInputs = (prefix, values) => `<div class="field-row">${meta.priorities.map((p) => field(`<label for="${prefix}-${p}">${PRIORITY_LABELS[p]}</label>`, `<input id="${prefix}-${p}" type="number" min="0.25" step="0.25" value="${values && values[p] != null ? values[p] : ""}" placeholder="Std.">`)).join("")}</div>`;
  const overlay = openDialog(`
    <h2>${existing ? "Vertrag bearbeiten" : "Vertrag anlegen"}</h2>
    <form id="contract-form" class="stack">
      ${existing ? `<p class="muted">Kunde: <strong>${escapeHtml(customerName(c.customerId))}</strong></p>` : field(`<label for="co-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="co-customer" required>${customerOptionsHtml("")}</select>`)}
      ${field(`<label for="co-name">Bezeichnung <span aria-hidden="true">*</span></label>`, `<input id="co-name" required maxlength="120" value="${escapeHtml(c.name || "")}" placeholder="Wartung Basis 10 h">`)}
      <div class="field-row">
        ${field(`<label for="co-kind">Art</label>`, `<select id="co-kind">${Object.entries(KIND_LABELS).map(([v, l]) => `<option value="${v}" ${(c.kind || "stundenpaket") === v ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        ${field(`<label for="co-hours">Enthaltene Stunden</label>`, `<input id="co-hours" type="number" min="0" step="0.5" value="${c.hoursIncluded ?? ""}" placeholder="10">`, `<span class="hint">Pflicht beim Stundenpaket.</span>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="co-period">Periode</label>`, `<select id="co-period">${Object.entries(PERIOD_LABELS).map(([v, l]) => `<option value="${v}" ${(c.period || "monat") === v ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        ${field(`<label for="co-start">Periodenbeginn <span aria-hidden="true">*</span></label>`, `<input id="co-start" type="date" required value="${c.periodStart || todayIso().slice(0, 8) + "01"}">`)}
      </div>
      <div class="field-row">
        ${field(`<label for="co-renews">Ablaufdatum</label>`, `<input id="co-renews" type="date" value="${c.renewsAt || ""}">`)}
        ${field(`<label for="co-rate">Stundensatz (€)</label>`, `<input id="co-rate" type="number" min="0" step="0.01" value="${c.hourlyRate ?? ""}" placeholder="95">`)}
      </div>
      <fieldset class="field-group"><legend>Reaktionszeit in Stunden (leer = Standard 1 / 4 / 8 / 24)</legend>${slaInputs("co-resp", c.slaResponseHours)}</fieldset>
      <fieldset class="field-group"><legend>Lösungszeit in Stunden (leer = Standard 8 / 24 / 72 / 168)</legend>${slaInputs("co-res", c.slaResolveHours)}</fieldset>
      ${field(`<label for="co-notes">Notizen</label>`, `<textarea id="co-notes" rows="2" maxlength="5000">${escapeHtml(c.notes || "")}</textarea>`)}
      <label style="display:flex;gap:8px;align-items:center;font-size:var(--fs-sm)"><input type="checkbox" id="co-active" ${c.active === false ? "" : "checked"}> Aktiv</label>
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Vertrag anlegen"}</button>
      </div>
    </form>
  `);
  overlay.querySelector(".dialog-card").style.maxWidth = "640px";
  const slaValues = (prefix) => {
    const out = {};
    for (const p of meta.priorities) {
      const v = overlay.querySelector(`#${prefix}-${p}`).value;
      if (v !== "") out[p] = Number(v);
    }
    return Object.keys(out).length ? out : null;
  };
  wireDialogForm(overlay, "#contract-form", async () => {
    const body = {
      customerId: existing ? c.customerId : overlay.querySelector("#co-customer").value,
      name: overlay.querySelector("#co-name").value,
      kind: overlay.querySelector("#co-kind").value,
      hoursIncluded: overlay.querySelector("#co-hours").value,
      period: overlay.querySelector("#co-period").value,
      periodStart: overlay.querySelector("#co-start").value,
      renewsAt: overlay.querySelector("#co-renews").value,
      hourlyRate: overlay.querySelector("#co-rate").value,
      slaResponseHours: slaValues("co-resp"),
      slaResolveHours: slaValues("co-res"),
      notes: overlay.querySelector("#co-notes").value,
      active: overlay.querySelector("#co-active").checked,
    };
    await saveRecord("/api/contracts", existing, body);
    overlay.remove();
    if (activeTab === "contracts") render();
    else navigate("#/contracts");
  });
}

// --- Leistungsnachweis --------------------------------------------------------------------------
let reportState = { customerId: "", from: "", to: "" };

async function renderReport() {
  await loadCustomers();
  const today = todayIso();
  if (!reportState.from) reportState.from = today.slice(0, 8) + "01";
  if (!reportState.to) reportState.to = today;
  view.innerHTML = `
    <form class="card report-form" id="report-form">
      <h2>Leistungsnachweis</h2>
      <p class="muted">Alle erfassten Arbeitszeiten eines Kunden im Zeitraum, je Ticket summiert, mit Kontingentstand.</p>
      <div class="field-row">
        ${field(`<label for="rp-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="rp-customer" required>${customerOptionsHtml(reportState.customerId)}</select>`)}
        ${field(`<label for="rp-from">Von</label>`, `<input id="rp-from" type="date" required value="${reportState.from}">`)}
        ${field(`<label for="rp-to">Bis</label>`, `<input id="rp-to" type="date" required value="${reportState.to}">`)}
      </div>
      <p class="field-error form-error" hidden></p>
      <div class="actions" style="justify-content:flex-start;">
        <button type="submit" class="btn btn-primary">Anzeigen</button>
        <button type="button" class="btn btn-ghost" id="rp-month">Laufender Monat</button>
        <button type="button" class="btn btn-ghost" id="rp-prev-month">Vormonat</button>
      </div>
    </form>
    <div id="report-body" style="margin-top:var(--space-5);"></div>
  `;
  const form = document.getElementById("report-form");
  const setRange = (from, to) => { document.getElementById("rp-from").value = from; document.getElementById("rp-to").value = to; };
  document.getElementById("rp-month").addEventListener("click", () => { setRange(today.slice(0, 8) + "01", today); form.requestSubmit(); });
  document.getElementById("rp-prev-month").addEventListener("click", () => {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
    const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0");
    const last = new Date(y, d.getMonth() + 1, 0).getDate();
    setRange(`${y}-${m}-01`, `${y}-${m}-${String(last).padStart(2, "0")}`);
    form.requestSubmit();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    reportState = { customerId: document.getElementById("rp-customer").value, from: document.getElementById("rp-from").value, to: document.getElementById("rp-to").value };
    if (!reportState.customerId) { showFormError(form, "Bitte einen Kunden wählen."); return; }
    showFormError(form, "");
    await loadReport();
  });
  if (reportState.customerId) {
    await loadReport();
    return;
  }
  document.getElementById("report-body").innerHTML = customersCache.length === 0
    ? `<div class="empty-state"><h2>Noch keine Kunden</h2><p>Ein Leistungsnachweis braucht einen Kunden mit erfassten Arbeitszeiten.</p><button type="button" class="btn btn-primary" id="rp-new-customer">Ersten Kunden anlegen</button></div>`
    : `<div class="empty-state"><h2>Kunde und Zeitraum wählen</h2><p>Dann erscheint hier die Aufstellung mit Summen, CSV-Export und Druckansicht.</p></div>`;
  document.getElementById("rp-new-customer")?.addEventListener("click", () => openCustomerDialog(null));
}

async function loadReport() {
  const body = document.getElementById("report-body");
  body.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Lädt Leistungsnachweis …</span><div class="skeleton-block"></div><div class="skeleton-line"></div></div>`;
  const qs = new URLSearchParams({ customerId: reportState.customerId, from: reportState.from, to: reportState.to }).toString();
  let r;
  try {
    r = await api(`/api/reports/leistungsnachweis?${qs}`);
  } catch (err) {
    body.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    return;
  }
  const period = `${fmtDay(r.from)} – ${fmtDay(r.to)}`;
  body.innerHTML = `
    <div class="report-head">
      <h1>Leistungsnachweis ${escapeHtml(r.customer.name)}</h1>
      <p>Zeitraum ${period} · erstellt ${fmtDate(r.generatedAt)} · ${escapeHtml(me.brandName || "")}</p>
    </div>
    <div class="toolbar no-print" style="margin-bottom:var(--space-3);">
      <h2 style="margin:0;">${escapeHtml(r.customer.name)} <span class="muted">${period}</span></h2>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="/api/reports/leistungsnachweis?${qs}&format=csv" download>${DOWNLOAD_ICON} CSV</a>
      <button type="button" class="btn btn-ghost btn-sm" id="rp-print">${PRINT_ICON} Drucken</button>
    </div>
    <ul class="kpi-grid" aria-label="Summen">
      <li><div class="kpi is-neutral"><span class="kpi-value">${fmtHours(r.totals.minutes)}</span><span class="kpi-label">Gesamt (${r.totals.entries} Einträge)</span></div></li>
      <li><div class="kpi is-ok"><span class="kpi-value">${fmtHours(r.totals.billableMinutes)}</span><span class="kpi-label">Abrechenbar</span></div></li>
      <li><div class="kpi is-neutral"><span class="kpi-value">${fmtHours(r.totals.nonBillableMinutes)}</span><span class="kpi-label">Nicht abrechenbar</span></div></li>
    </ul>
    ${r.contracts.length > 0 ? `<section class="card" style="margin-top:var(--space-4);"><h3>Verträge und Kontingent</h3><div class="table-wrap"><table class="data-table"><caption class="sr-only">Verträge im Zeitraum</caption>
      <thead><tr><th scope="col">Vertrag</th><th scope="col">Art</th><th scope="col" class="num">Abrechenbar im Zeitraum</th><th scope="col">Laufende Periode</th><th scope="col">Ablauf</th></tr></thead>
      <tbody>${r.contracts.map((c) => `<tr><td>${escapeHtml(c.name)}${c.active ? "" : ' <span class="badge">inaktiv</span>'}</td><td>${KIND_LABELS[c.kind]}</td><td class="num">${fmtHours(c.billableMinutesInRange)}${c.amountInRange != null ? `<br><span class="muted">${c.amountInRange.toLocaleString("de-DE", { style: "currency", currency: "EUR" })}</span>` : ""}</td><td>${quotaHtml(c.currentPeriod)}</td><td>${c.renewsAt ? `${fmtDay(c.renewsAt)} <span class="${RENEWAL_CLASS[c.renewalState] || ""}">${RENEWAL_LABELS[c.renewalState] || ""}</span>` : "—"}</td></tr>`).join("")}</tbody>
    </table></div></section>` : ""}
    <section class="card" style="margin-top:var(--space-4);">
      <h3>Leistungen je Ticket</h3>
      ${r.tickets.length === 0 ? `<p class="muted">Keine Zeiteinträge im Zeitraum.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Zeiteinträge im Zeitraum</caption>
        <thead><tr><th scope="col">Ticket</th><th scope="col">Datum</th><th scope="col">Mitarbeiter</th><th scope="col">Beschreibung</th><th scope="col" class="num">Minuten</th><th scope="col">Abrechenbar</th></tr></thead>
        <tbody>${r.tickets.map((t) => `
          <tr><td colspan="4"><strong>T-${t.number}</strong> ${escapeHtml(t.title)} ${statusBadge(t.status)}</td><td class="num"><strong>${t.minutes}</strong></td><td>${fmtMinutes(t.billableMinutes)} abr.</td></tr>
          ${t.entries.map((e) => `<tr><td></td><td>${fmtDay(e.workedOn)}</td><td>${escapeHtml(e.authorName)}</td><td>${escapeHtml(e.description || "—")}</td><td class="num">${e.minutes}</td><td>${e.billable ? "✓ ja" : "– nein"}</td></tr>`).join("")}
        `).join("")}
        <tr><td colspan="4"><strong>Summe</strong></td><td class="num"><strong>${r.totals.minutes}</strong></td><td>${fmtMinutes(r.totals.billableMinutes)} abr.</td></tr>
        </tbody>
      </table></div>`}
    </section>
  `;
  document.getElementById("rp-print").addEventListener("click", () => window.print());
}

// --- Laufende Zeitmessung (Leiste am unteren Rand) ------------------------------------------------
// Die Uhr zählt jede Sekunde sichtbar hoch, meldet sich aber nur alle 60 Sekunden bei
// Screenreadern: eine Sekundenansage wäre unbenutzbar. Deshalb steht die Zahl im `aria-live`-
// Feld nur dann neu drin, wenn eine volle Minute vergangen ist.
let timerState = null;
let timerTicker = null;
let timerLastSpokenMinute = -1;

function fmtClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function paintTimerBar() {
  const bar = document.getElementById("timer-bar");
  const clock = document.getElementById("timer-clock");
  const live = document.getElementById("timer-live");
  if (!bar || !clock || !live) return;
  if (!timerState) {
    bar.classList.add("hidden");
    clock.textContent = "00:00";
    live.textContent = "";
    timerLastSpokenMinute = -1;
    return;
  }
  bar.classList.remove("hidden");
  document.getElementById("timer-ticket").textContent = `${timerState.label} · ${timerState.title}`;
  const elapsed = Date.now() - timerState.startedAt;
  // Die sichtbaren Ziffern laufen jede Sekunde, stehen aber in einem `aria-hidden`-Element.
  clock.textContent = fmtClock(elapsed);
  // Angesagt wird nur die volle Minute: ein `aria-live`-Feld, dessen Text sich jede Sekunde
  // ändert, spricht auch jede Sekunde — damit wäre die Seite mit Screenreader unbenutzbar.
  const minutes = Math.floor(elapsed / 60000);
  if (minutes !== timerLastSpokenMinute) {
    timerLastSpokenMinute = minutes;
    live.textContent = `Zeitmessung läuft seit ${minutes} Minute${minutes === 1 ? "" : "n"}`;
  }
}

async function refreshTimerBar() {
  try {
    const data = await api("/api/timer");
    timerState = data.timer;
  } catch {
    timerState = null;
  }
  paintTimerBar();
}

async function stopTimerAndLog() {
  const r = await api("/api/timer/stop", { method: "POST" });
  timerState = null;
  paintTimerBar();
  openTimeEntryDialog(r.stopped);
}

// Der Stopp erfasst noch nichts — er öffnet den Zeiteintrag-Dialog mit den gelaufenen Minuten.
function openTimeEntryDialog(stopped) {
  const overlay = openDialog(`
    <h2>Zeit erfassen</h2>
    <p class="muted">Gemessen wurden ${stopped.minutes} Minute(n) auf ${escapeHtml(stopped.label)} — ${escapeHtml(stopped.title)}. Vor dem Speichern lässt sich alles noch ändern.</p>
    <form id="timer-time-form" class="stack">
      <div class="field-row">
        ${field(`<label for="tt-minutes">Minuten <span aria-hidden="true">*</span></label>`, `<input id="tt-minutes" type="number" min="1" max="1440" step="1" required value="${stopped.minutes}">`)}
        ${field(`<label for="tt-date">Datum</label>`, `<input id="tt-date" type="date" value="${todayIso()}">`)}
      </div>
      ${field(`<label for="tt-desc">Beschreibung</label>`, `<input id="tt-desc" maxlength="200" placeholder="Fernwartung, Vor-Ort-Termin …">`)}
      <label class="check-line"><input type="checkbox" id="tt-billable" checked> Abrechenbar</label>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Verwerfen</button><button type="submit" class="btn btn-primary">Zeit erfassen</button></div>
    </form>
  `);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => { overlay.remove(); render(); });
  overlay.querySelector("#timer-time-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api(`/api/tickets/${stopped.ticketId}/time`, {
        method: "POST",
        body: {
          minutes: Number(overlay.querySelector("#tt-minutes").value),
          billable: overlay.querySelector("#tt-billable").checked,
          description: overlay.querySelector("#tt-desc").value,
          workedOn: overlay.querySelector("#tt-date").value || null,
        },
      });
      overlay.remove();
      flash("Zeit erfasst.");
      render();
    } catch (err) {
      showFormError(overlay, err.message);
    }
  });
}

function wireTimerBar() {
  document.getElementById("timer-stop").addEventListener("click", async () => {
    try {
      await stopTimerAndLog();
    } catch (err) {
      flash(err.message, "warn");
      render();
    }
  });
  document.getElementById("timer-ticket").addEventListener("click", () => {
    if (timerState) navigate(`#/tickets/${timerState.ticketId}`);
  });
  timerTicker = setInterval(() => { if (timerState && !document.hidden) paintTimerBar(); }, 1000);
  refreshTimerBar();
}

// --- Berichte -------------------------------------------------------------------------------------
let statsState = { from: "", to: "" };

function pct(value) {
  return value == null ? "—" : `${value.toLocaleString("de-DE")} %`;
}
// Jede Zahl bekommt ihr Wort: „3 Tickets", „66,7 % eingehalten" — nie eine nackte Ziffer.
function statTile(label, value, word, cls = "is-neutral") {
  return `<li><div class="kpi ${cls}"><span class="kpi-value">${value}</span><span class="kpi-label">${escapeHtml(label)}${word ? ` · ${escapeHtml(word)}` : ""}</span></div></li>`;
}

function csvLink(table, label) {
  const qs = new URLSearchParams({ from: statsState.from, to: statsState.to, format: "csv", table }).toString();
  return `<a class="btn btn-ghost btn-sm" href="/api/reports/overview?${qs}" download>${DOWNLOAD_ICON} ${escapeHtml(label)}</a>`;
}

async function renderStats() {
  const today = todayIso();
  if (!statsState.from) statsState.from = `${Number(today.slice(0, 4)) - 1}${today.slice(4, 8)}01`;
  if (!statsState.to) statsState.to = today;
  view.innerHTML = `
    <form class="card report-form" id="stats-form">
      <h2>Berichte</h2>
      <p class="muted">Tickets je Kunde und Monat, Durchlaufzeit, SLA-Quote, Auslastung je Techniker und die häufigsten Kategorien — für einen frei gewählten Zeitraum. Jede Tabelle lässt sich einzeln als CSV herunterladen.</p>
      <div class="field-row">
        ${field(`<label for="st-from">Von</label>`, `<input id="st-from" type="date" required value="${statsState.from}">`)}
        ${field(`<label for="st-to">Bis</label>`, `<input id="st-to" type="date" required value="${statsState.to}">`)}
      </div>
      <p class="field-error form-error" hidden></p>
      <div class="actions" style="justify-content:flex-start;">
        <button type="submit" class="btn btn-primary">Anzeigen</button>
        <button type="button" class="btn btn-ghost" id="st-month">Laufender Monat</button>
        <button type="button" class="btn btn-ghost" id="st-year">Laufendes Jahr</button>
        <button type="button" class="btn btn-ghost" id="st-print">${PRINT_ICON} Drucken</button>
      </div>
    </form>
    <div id="stats-body" style="margin-top:var(--space-5);"></div>
  `;
  const form = document.getElementById("stats-form");
  const setRange = (from, to) => { document.getElementById("st-from").value = from; document.getElementById("st-to").value = to; };
  document.getElementById("st-month").addEventListener("click", () => { setRange(`${today.slice(0, 8)}01`, today); form.requestSubmit(); });
  document.getElementById("st-year").addEventListener("click", () => { setRange(`${today.slice(0, 4)}-01-01`, today); form.requestSubmit(); });
  document.getElementById("st-print").addEventListener("click", () => window.print());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    statsState = { from: document.getElementById("st-from").value, to: document.getElementById("st-to").value };
    showFormError(form, "");
    await loadStats();
  });
  await loadStats();
}

async function loadStats() {
  const body = document.getElementById("stats-body");
  body.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Lädt Berichte …</span><div class="skeleton-block"></div><div class="skeleton-line"></div></div>`;
  let r;
  try {
    r = await api(`/api/reports/overview?${new URLSearchParams({ from: statsState.from, to: statsState.to })}`);
  } catch (err) {
    body.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    return;
  }
  const months = r.byCustomerMonth.months;
  const period = `${fmtDay(r.from)} – ${fmtDay(r.to)}`;
  body.innerHTML = `
    <div class="report-head">
      <h1>Berichte</h1>
      <p>Zeitraum ${period} · erstellt ${fmtDate(r.generatedAt)} · ${escapeHtml(me.brandName || "")}</p>
    </div>
    <ul class="kpi-grid" aria-label="Kennzahlen">
      ${statTile("Tickets angelegt", r.byCustomerMonth.total, "im Zeitraum")}
      ${statTile("Tickets gelöst", r.cycleTime.count, "im Zeitraum", "is-ok")}
      ${statTile("Durchlaufzeit (Median)", r.cycleTime.medianHours == null ? "—" : fmtHours(r.cycleTime.medianHours * 60), r.cycleTime.medianHours == null ? "keine Daten" : "von Anlage bis Lösung")}
      ${statTile("SLA Reaktion", pct(r.sla.response.percent), `${r.sla.response.met} von ${r.sla.response.decided} eingehalten`, r.sla.response.percent != null && r.sla.response.percent < 90 ? "is-warn" : "is-ok")}
      ${statTile("SLA Lösung", pct(r.sla.resolve.percent), `${r.sla.resolve.met} von ${r.sla.resolve.decided} eingehalten`, r.sla.resolve.percent != null && r.sla.resolve.percent < 90 ? "is-warn" : "is-ok")}
      ${statTile("Erfasste Zeit", fmtHours(r.utilization.totals.minutes), `${fmtHours(r.utilization.totals.billableMinutes)} abrechenbar`)}
    </ul>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Tickets je Kunde und Monat</h2><span class="no-print">${csvLink("kunden", "CSV")}</span></div>
      ${r.byCustomerMonth.rows.length === 0 ? `<p class="muted">Im Zeitraum wurde kein Ticket angelegt.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Tickets je Kunde und Monat</caption>
        <thead><tr><th scope="col">Kunde</th>${months.map((m) => `<th scope="col" class="num">${escapeHtml(m)}</th>`).join("")}<th scope="col" class="num">Gesamt</th></tr></thead>
        <tbody>${r.byCustomerMonth.rows.map((row) => `<tr><td>${escapeHtml(row.customerName)}</td>${months.map((m) => `<td class="num">${row.months[m] || 0}</td>`).join("")}<td class="num"><strong>${row.total}</strong></td></tr>`).join("")}</tbody>
      </table></div>`}
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Durchlaufzeit (Median)</h2><span class="no-print">${csvLink("durchlaufzeit", "CSV")}</span></div>
      <p class="muted">Von der Anlage bis zur Lösung, gezählt über die im Zeitraum gelösten Tickets. Der Median sagt: die Hälfte war schneller, die Hälfte langsamer.</p>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Lösungszeit je Priorität</caption>
        <thead><tr><th scope="col">Priorität</th><th scope="col" class="num">Gelöste Tickets</th><th scope="col" class="num">Median</th></tr></thead>
        <tbody>
          <tr><td><strong>Alle</strong></td><td class="num">${r.cycleTime.count}</td><td class="num">${r.cycleTime.medianHours == null ? "keine Daten" : fmtHours(r.cycleTime.medianHours * 60)}</td></tr>
          ${meta.priorities.filter((p) => r.cycleTime.byPriority[p]).map((p) => `<tr><td>${PRIORITY_LABELS[p]}</td><td class="num">${r.cycleTime.byPriority[p].count}</td><td class="num">${r.cycleTime.byPriority[p].medianHours == null ? "keine Daten" : fmtHours(r.cycleTime.byPriority[p].medianHours * 60)}</td></tr>`).join("")}
        </tbody>
      </table></div>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>SLA-Quote</h2><span class="no-print">${csvLink("sla", "CSV")}</span></div>
      <p class="muted">Gezählt werden nur entschiedene Fristen: erfüllt oder verletzt. Noch laufende Fristen bleiben außen vor.</p>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">SLA-Einhaltung je Frist</caption>
        <thead><tr><th scope="col">Frist</th><th scope="col" class="num">Eingehalten</th><th scope="col" class="num">Verletzt</th><th scope="col" class="num">Quote</th></tr></thead>
        <tbody>
          <tr><td>Reaktion</td><td class="num">${r.sla.response.met}</td><td class="num">${r.sla.response.missed}</td><td class="num">${pct(r.sla.response.percent)}</td></tr>
          <tr><td>Lösung</td><td class="num">${r.sla.resolve.met}</td><td class="num">${r.sla.resolve.missed}</td><td class="num">${pct(r.sla.resolve.percent)}</td></tr>
        </tbody>
      </table></div>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Auslastung je Techniker</h2><span class="no-print">${csvLink("auslastung", "CSV")}</span></div>
      ${r.utilization.rows.length === 0 ? `<p class="muted">Im Zeitraum wurde keine Zeit erfasst.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Arbeitszeit je Mitarbeiter</caption>
        <thead><tr><th scope="col">Mitarbeiter</th><th scope="col" class="num">Einträge</th><th scope="col" class="num">Gesamt</th><th scope="col" class="num">Abrechenbar</th><th scope="col" class="num">Nicht abrechenbar</th><th scope="col" class="num">Anteil abrechenbar</th></tr></thead>
        <tbody>${r.utilization.rows.map((u) => `<tr><td>${escapeHtml(u.authorName)}</td><td class="num">${u.entries}</td><td class="num">${fmtHours(u.minutes)}</td><td class="num">${fmtHours(u.billableMinutes)}</td><td class="num">${fmtHours(u.nonBillableMinutes)}</td><td class="num">${pct(u.billablePercent)}</td></tr>`).join("")}
        <tr><td><strong>Summe</strong></td><td class="num"></td><td class="num"><strong>${fmtHours(r.utilization.totals.minutes)}</strong></td><td class="num">${fmtHours(r.utilization.totals.billableMinutes)}</td><td class="num">${fmtHours(r.utilization.totals.nonBillableMinutes)}</td><td class="num"></td></tr></tbody>
      </table></div>`}
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Häufigste Kategorien</h2><span class="no-print">${csvLink("kategorien", "CSV")}</span></div>
      ${r.topCategories.rows.length === 0 ? `<p class="muted">Im Zeitraum wurde kein Ticket angelegt.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Tickets je Kategorie</caption>
        <thead><tr><th scope="col">Kategorie</th><th scope="col" class="num">Tickets</th><th scope="col" class="num">Anteil</th></tr></thead>
        <tbody>${r.topCategories.rows.map((c) => `<tr><td>${escapeHtml(c.category)}</td><td class="num">${c.count}</td><td class="num">${pct(c.percent)}</td></tr>`).join("")}</tbody>
      </table></div>`}
    </section>
  `;
}

// --- Verwaltung ---------------------------------------------------------------------------------
async function renderAdmin() {
  if (!me.isAdmin) {
    view.innerHTML = `<div class="empty-state"><h2>Nur für Administratoren</h2><p>Kategorien, Tags, Vorlagen, SLA-Standardwerte und das E-Mail-Konto pflegt die Administration.</p><a class="btn btn-ghost" href="#/tickets">Zur Ticketliste</a></div>`;
    return;
  }
  const [cats, tags, templates, cfg, plans, rules] = await Promise.all([
    api("/api/categories"), api("/api/tags"), api("/api/templates"), api("/api/settings"), api("/api/recurring"), api("/api/automations"),
  ]);
  await Promise.all([loadCustomers(), loadUsers()]);
  tagsCache = tags.tags;
  templatesCache = templates.templates;
  const prios = meta.priorities;
  const slaInputs = (prefix, values) =>
    `<div class="field-row">${prios.map((p) => field(`<label for="${prefix}-${p}">${PRIORITY_LABELS[p]}</label>`, `<input id="${prefix}-${p}" type="number" min="0.25" step="0.25" required value="${values[p] != null ? values[p] : ""}">`)).join("")}</div>`;

  view.innerHTML = `
    <section class="card">
      <div class="card-head"><h2>Kategorien</h2><span class="muted">${cats.categories.length}</span></div>
      <p class="muted">Kategorien ordnen Tickets grob ein (Störung, Anfrage …). Deaktivierte stehen nicht mehr zur Auswahl, bleiben an bestehenden Tickets aber erhalten.</p>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Kategorien</caption>
        <thead><tr><th scope="col">Name</th><th scope="col" class="num">Reihenfolge</th><th scope="col" class="num">Tickets</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${cats.categories.map((c) => `<tr>
          <td><strong>${escapeHtml(c.name)}</strong></td>
          <td class="num">${c.sortOrder}</td>
          <td class="num">${c.ticketCount}</td>
          <td>${c.active ? '<span class="status-ok">✓ aktiv</span>' : '<span class="status-unknown">– inaktiv</span>'}</td>
          <td><div class="cluster">
            <button type="button" class="btn btn-ghost btn-sm cat-edit" data-id="${c.id}" data-name="${escapeHtml(c.name)}" data-sort="${c.sortOrder}" data-active="${c.active ? 1 : 0}">Bearbeiten</button>
            <button type="button" class="btn btn-danger btn-sm cat-del" data-id="${c.id}" data-name="${escapeHtml(c.name)}" data-count="${c.ticketCount}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>
      <form class="toolbar" id="cat-form" style="margin-top:var(--space-3);">
        <label class="sr-only" for="cat-name">Neue Kategorie</label>
        <input id="cat-name" maxlength="60" placeholder="Neue Kategorie" style="flex:1;">
        <label class="sr-only" for="cat-sort">Reihenfolge</label>
        <input id="cat-sort" type="number" min="0" step="10" placeholder="Reihenfolge" style="max-width:9rem;">
        <button type="submit" class="btn btn-ghost btn-sm">${PLUS_ICON} Anlegen</button>
      </form>
      <p class="field-error form-error" hidden></p>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Tags</h2><span class="muted">${tags.tags.length}</span></div>
      <p class="muted">Tags sind frei vergebbare Etiketten für die Ticketliste (z. B. „Hardware“, „Rückruf“). Die Farbe ist nur Verstärkung — der Name steht immer dabei.</p>
      ${tags.tags.length === 0 ? `<p class="muted">Noch keine Tags.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Tags</caption>
        <thead><tr><th scope="col">Tag</th><th scope="col">Farbe</th><th scope="col" class="num">Tickets</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${tags.tags.map((t) => `<tr>
          <td>${tagBadgeHtml(t)}</td>
          <td>${escapeHtml(TAG_COLOR_LABELS[t.color] || t.color)}</td>
          <td class="num">${t.ticketCount}</td>
          <td><div class="cluster">
            <button type="button" class="btn btn-ghost btn-sm tag-edit" data-id="${t.id}" data-name="${escapeHtml(t.name)}" data-color="${escapeHtml(t.color)}">Bearbeiten</button>
            <button type="button" class="btn btn-danger btn-sm tag-del" data-id="${t.id}" data-name="${escapeHtml(t.name)}" data-count="${t.ticketCount}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>`}
      <form class="toolbar" id="tag-form" style="margin-top:var(--space-3);">
        <label class="sr-only" for="tag-name">Neuer Tag</label>
        <input id="tag-name" maxlength="40" placeholder="Neuer Tag" style="flex:1;">
        <label class="sr-only" for="tag-color">Farbe</label>
        <select id="tag-color" style="max-width:10rem;">${(tags.colors || meta.tagColors).map((c) => `<option value="${c}">${TAG_COLOR_LABELS[c] || c}</option>`).join("")}</select>
        <button type="submit" class="btn btn-ghost btn-sm">${PLUS_ICON} Anlegen</button>
      </form>
      <p class="field-error form-error" hidden></p>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Ticket-Vorlagen</h2><span class="muted">${templates.templates.length}</span></div>
      <p class="muted">Eine Vorlage füllt ein neues Ticket vor: Titel, Beschreibung, Priorität, Kategorie, Tags und eine Checkliste. In der Ticketliste steht dafür „Neu aus Vorlage“.</p>
      ${templates.templates.length === 0 ? `<p class="muted">Noch keine Vorlagen.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Vorlagen</caption>
        <thead><tr><th scope="col">Vorlage</th><th scope="col">Titel</th><th scope="col">Priorität</th><th scope="col">Kategorie</th><th scope="col" class="num">Checkliste</th><th scope="col">Tags</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${templates.templates.map((t) => `<tr>
          <td><strong>${escapeHtml(t.name)}</strong></td>
          <td>${escapeHtml(t.title)}</td>
          <td>${priorityBadge(t.priority)}</td>
          <td>${t.category ? escapeHtml(t.category) : "—"}</td>
          <td class="num">${t.checklist.length}</td>
          <td>${t.tags.length ? tagListHtml(t.tags) : "—"}</td>
          <td><div class="cluster">
            <button type="button" class="btn btn-ghost btn-sm tpl-edit" data-id="${t.id}">Bearbeiten</button>
            <button type="button" class="btn btn-danger btn-sm tpl-del" data-id="${t.id}" data-name="${escapeHtml(t.name)}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>`}
      <div class="toolbar" style="margin-top:var(--space-3);"><button type="button" class="btn btn-ghost btn-sm" id="tpl-new">${PLUS_ICON} Vorlage anlegen</button></div>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Wartungspläne</h2><span class="muted">${plans.recurring.length}</span></div>
      <p class="muted">Ein Wartungsplan legt in festem Takt ein Ticket an — etwa die monatliche Serverprüfung. Der Dienst sieht jede Minute nach, ob ein Plan fällig ist; ein verpasster Termin wird beim nächsten Start nachgeholt, aber nie mehrfach.</p>
      ${plans.recurring.length === 0 ? `<p class="muted">Noch keine Wartungspläne.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Wartungspläne</caption>
        <thead><tr><th scope="col">Titel</th><th scope="col">Kunde</th><th scope="col">Takt</th><th scope="col">Nächster Termin</th><th scope="col">Priorität</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${plans.recurring.map((p) => `<tr>
          <td><strong>${escapeHtml(p.title)}</strong>${p.checklist.length ? `<br><span class="muted" style="font-size:var(--fs-xs)">${p.checklist.length} Checklistenpunkt(e)</span>` : ""}</td>
          <td>${escapeHtml(p.customerName || "—")}</td>
          <td>${escapeHtml(p.rhythm)}</td>
          <td class="date-cell">${fmtDate(p.nextRunAt)}</td>
          <td>${priorityBadge(p.priority)}</td>
          <td>${p.active ? '<span class="status-ok">✓ aktiv</span>' : '<span class="status-unknown">– pausiert</span>'}</td>
          <td><div class="cluster">
            <button type="button" class="btn btn-ghost btn-sm rec-run" data-id="${p.id}" data-title="${escapeHtml(p.title)}">Ausführen</button>
            <button type="button" class="btn btn-ghost btn-sm rec-edit" data-id="${p.id}">Bearbeiten</button>
            <button type="button" class="btn btn-danger btn-sm rec-del" data-id="${p.id}" data-title="${escapeHtml(p.title)}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>`}
      <div class="toolbar" style="margin-top:var(--space-3);"><button type="button" class="btn btn-ghost btn-sm" id="rec-new">${PLUS_ICON} Wartungsplan anlegen</button></div>
      <p class="field-error form-error" hidden></p>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <div class="card-head"><h2>Automatisierungsregeln</h2><span class="muted">${rules.automations.length}</span></div>
      <p class="muted">Eine Regel führt beim Anlegen eines Tickets oder bei längerer Inaktivität eine kleine Handlung aus — zuweisen, Priorität setzen, Tag vergeben, interne Notiz schreiben. Ohne Bedingung gilt sie für jedes Ticket.</p>
      ${rules.automations.length === 0 ? `<p class="muted">Noch keine Regeln.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Automatisierungsregeln</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Auslöser</th><th scope="col">Wirkung</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${rules.automations.map((a) => `<tr>
          <td><strong>${escapeHtml(a.name)}</strong>${a.customerName ? `<br><span class="muted" style="font-size:var(--fs-xs)">nur ${escapeHtml(a.customerName)}</span>` : ""}</td>
          <td>${escapeHtml(TRIGGER_LABELS[a.trigger] || a.trigger)}</td>
          <td>${escapeHtml(a.summary)}</td>
          <td>${a.active ? '<span class="status-ok">✓ aktiv</span>' : '<span class="status-unknown">– pausiert</span>'}</td>
          <td><div class="cluster">
            <button type="button" class="btn btn-ghost btn-sm aut-edit" data-id="${a.id}">Bearbeiten</button>
            <button type="button" class="btn btn-danger btn-sm aut-del" data-id="${a.id}" data-name="${escapeHtml(a.name)}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>`}
      <div class="toolbar" style="margin-top:var(--space-3);"><button type="button" class="btn btn-ghost btn-sm" id="aut-new">${PLUS_ICON} Regel anlegen</button></div>
      <p class="field-error form-error" hidden></p>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <h2>SLA-Standardwerte</h2>
      <p class="muted">Gelten für Tickets ohne Vertrag und für Prioritäten, die ein Vertrag nicht regelt. Ab Werk: Reaktion ${prios.map((p) => `${cfg.builtinSla.response[p]} h`).join(" / ")}, Lösung ${prios.map((p) => `${cfg.builtinSla.resolve[p]} h`).join(" / ")}.</p>
      <form id="sla-form" class="stack">
        <fieldset class="field-group"><legend>Reaktionszeit in Stunden</legend>${slaInputs("sla-resp", cfg.slaDefaults.response)}</fieldset>
        <fieldset class="field-group"><legend>Lösungszeit in Stunden</legend>${slaInputs("sla-res", cfg.slaDefaults.resolve)}</fieldset>
        <p class="field-error form-error" hidden></p>
        <div class="actions" style="justify-content:flex-start;"><button type="submit" class="btn btn-primary">Speichern</button></div>
      </form>
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <h2>E-Mail-Konto</h2>
      <p class="muted">Zugangsdaten stehen ausschließlich in der Umgebung des Dienstes (Datei <code>.env</code>) und lassen sich hier bewusst nicht ändern oder anzeigen. Nach einer Änderung dort den Dienst neu starten.</p>
      <dl class="facts">
        <div><dt>Versand (SMTP)</dt><dd>${cfg.mail.outbound.configured ? `<span class="status-ok">✓ eingerichtet</span> <span class="muted">Absender ${escapeHtml(cfg.mail.outbound.from || "")}</span>` : '<span class="status-unknown">– nicht eingerichtet</span>'}</dd></div>
        <div><dt>Eingang (IMAP)</dt><dd>${cfg.mail.inbound.configured ? `<span class="status-ok">✓ eingerichtet</span> <span class="muted">${escapeHtml(cfg.mail.inbound.user || "")} auf ${escapeHtml(cfg.mail.inbound.host || "")}:${cfg.mail.inbound.port}${cfg.mail.inbound.secure ? ", TLS" : ""}, Ordner ${escapeHtml(cfg.mail.inbound.folder || "INBOX")}</span>` : '<span class="status-unknown">– nicht eingerichtet</span>'}</dd></div>
        <div><dt>Abruf</dt><dd>${cfg.mail.inbound.configured ? "alle 60 Sekunden, nur ungelesene Nachrichten; gelesen markiert, nie gelöscht" : "aus"}</dd></div>
      </dl>
      ${cfg.mail.inbound.configured ? "" : `<p class="callout" style="margin-top:var(--space-3);">Für den Eingang setzen: <code>TICKETS_IMAP_HOST</code>, <code>TICKETS_IMAP_USER</code>, <code>TICKETS_IMAP_PASS</code>, optional <code>TICKETS_IMAP_PORT</code>, <code>TICKETS_IMAP_SECURE</code>, <code>TICKETS_IMAP_FOLDER</code>. Für den Versand: <code>TICKETS_SMTP_HOST</code>, <code>TICKETS_SMTP_PORT</code>, <code>TICKETS_SMTP_FROM</code>.</p>`}
    </section>

    <section class="card" style="margin-top:var(--space-5);">
      <h2>Signatur</h2>
      <p class="muted">Steht unter jeder E-Mail an den Melder (Eingangsbestätigung, Antwort, Lösungsmeldung), abgetrennt durch eine Trennzeile.</p>
      <form id="sig-form" class="stack">
        ${field(`<label for="sig-text">Signatur</label>`, `<textarea id="sig-text" rows="4" maxlength="1000" placeholder="Beispiel IT · Service Desk · 0731 000000">${escapeHtml(cfg.signature || "")}</textarea>`, `<span class="hint">Höchstens 1000 Zeichen.</span>`)}
        <p class="field-error form-error" hidden></p>
        <div class="actions" style="justify-content:flex-start;"><button type="submit" class="btn btn-primary">Speichern</button></div>
      </form>
    </section>
  `;

  const catSection = view.querySelector("#cat-form").closest("section");
  view.querySelector("#cat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/categories", { method: "POST", body: { name: document.getElementById("cat-name").value, sortOrder: document.getElementById("cat-sort").value } });
      render();
    } catch (err) { showFormError(catSection, err.message); }
  });
  view.querySelectorAll(".cat-edit").forEach((b) => b.addEventListener("click", () => openCategoryDialog(b.dataset)));
  view.querySelectorAll(".cat-del").forEach((b) => b.addEventListener("click", async () => {
    const count = Number(b.dataset.count);
    const message = count > 0
      ? `„${b.dataset.name}“ ist an ${count} Ticket(s) vergeben. Die Tickets behalten den Text, die Kategorie verschwindet nur aus der Auswahl. Trotzdem löschen?`
      : `Kategorie „${b.dataset.name}“ löschen?`;
    if (!(await confirmDialog(message))) return;
    try {
      await api(`/api/categories/${b.dataset.id}${count > 0 ? "?force=1" : ""}`, { method: "DELETE" });
      render();
    } catch (err) { showFormError(catSection, err.message); }
  }));

  const tagSection = view.querySelector("#tag-form").closest("section");
  view.querySelector("#tag-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/tags", { method: "POST", body: { name: document.getElementById("tag-name").value, color: document.getElementById("tag-color").value } });
      render();
    } catch (err) { showFormError(tagSection, err.message); }
  });
  view.querySelectorAll(".tag-edit").forEach((b) => b.addEventListener("click", () => openTagDialog(b.dataset)));
  view.querySelectorAll(".tag-del").forEach((b) => b.addEventListener("click", async () => {
    const count = Number(b.dataset.count);
    if (!(await confirmDialog(count > 0 ? `Tag „${b.dataset.name}“ löschen? Er verschwindet von ${count} Ticket(s).` : `Tag „${b.dataset.name}“ löschen?`))) return;
    try {
      await api(`/api/tags/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) { showFormError(tagSection, err.message); }
  }));

  view.querySelector("#tpl-new").addEventListener("click", () => openTemplateDialog(null));
  view.querySelectorAll(".tpl-edit").forEach((b) => b.addEventListener("click", () => openTemplateDialog(templatesCache.find((t) => t.id === Number(b.dataset.id)))));
  view.querySelectorAll(".tpl-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Vorlage „${b.dataset.name}“ löschen? Bereits angelegte Tickets bleiben unverändert.`))) return;
    await api(`/api/templates/${b.dataset.id}`, { method: "DELETE" });
    render();
  }));

  const recSection = view.querySelector("#rec-new").closest("section");
  view.querySelector("#rec-new").addEventListener("click", () => openRecurringDialog(null));
  view.querySelectorAll(".rec-edit").forEach((b) => b.addEventListener("click", () => openRecurringDialog(plans.recurring.find((p) => p.id === Number(b.dataset.id)))));
  view.querySelectorAll(".rec-run").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Wartungsplan „${b.dataset.title}“ jetzt ausführen? Es entsteht sofort ein Ticket.`, "Ausführen"))) return;
    try {
      const r = await api(`/api/recurring/${b.dataset.id}/run`, { method: "POST" });
      flash(`Ticket T-${r.number} aus dem Wartungsplan angelegt.`);
      render();
    } catch (err) { showFormError(recSection, err.message); }
  }));
  view.querySelectorAll(".rec-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Wartungsplan „${b.dataset.title}“ löschen? Bereits angelegte Tickets bleiben erhalten.`))) return;
    try {
      await api(`/api/recurring/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) { showFormError(recSection, err.message); }
  }));

  const autSection = view.querySelector("#aut-new").closest("section");
  view.querySelector("#aut-new").addEventListener("click", () => openAutomationDialog(null));
  view.querySelectorAll(".aut-edit").forEach((b) => b.addEventListener("click", () => openAutomationDialog(rules.automations.find((a) => a.id === Number(b.dataset.id)))));
  view.querySelectorAll(".aut-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Regel „${b.dataset.name}“ löschen? Bereits geänderte Tickets bleiben, wie sie sind.`))) return;
    try {
      await api(`/api/automations/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) { showFormError(autSection, err.message); }
  }));

  const slaForm = view.querySelector("#sla-form");
  slaForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const read = (prefix) => Object.fromEntries(prios.map((p) => [p, document.getElementById(`${prefix}-${p}`).value]));
    try {
      await api("/api/settings/sla", { method: "PUT", body: { response: read("sla-resp"), resolve: read("sla-res") } });
      const mt = await api("/api/meta");
      meta = { ...meta, ...mt };
      flash("SLA-Standardwerte gespeichert. Sie gelten ab sofort für neue Tickets.");
      render();
    } catch (err) { showFormError(slaForm, err.message); }
  });

  const sigForm = view.querySelector("#sig-form");
  sigForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/settings/signature", { method: "PUT", body: { signature: document.getElementById("sig-text").value } });
      flash("Signatur gespeichert.");
      render();
    } catch (err) { showFormError(sigForm, err.message); }
  });
}

const TAG_COLOR_LABELS = { grau: "Grau", blau: "Blau", gruen: "Grün", gelb: "Gelb", rot: "Rot" };

function openCategoryDialog(data) {
  const overlay = openDialog(`
    <h2>Kategorie bearbeiten</h2>
    <form id="cat-edit-form" class="stack">
      ${field(`<label for="ce-name">Name <span aria-hidden="true">*</span></label>`, `<input id="ce-name" required maxlength="60" value="${escapeHtml(data.name)}">`, `<span class="hint">Beim Umbenennen ziehen bestehende Tickets mit.</span>`)}
      ${field(`<label for="ce-sort">Reihenfolge</label>`, `<input id="ce-sort" type="number" min="0" step="10" value="${escapeHtml(data.sort)}">`)}
      <label class="check-line"><input type="checkbox" id="ce-active" ${data.active === "1" ? "checked" : ""}> Aktiv (steht zur Auswahl)</label>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Speichern</button></div>
    </form>
  `);
  wireDialogForm(overlay, "#cat-edit-form", async () => {
    await api(`/api/categories/${data.id}`, { method: "PUT", body: { name: overlay.querySelector("#ce-name").value, sortOrder: overlay.querySelector("#ce-sort").value, active: overlay.querySelector("#ce-active").checked } });
    overlay.remove();
    render();
  });
}

function openTagDialog(data) {
  const overlay = openDialog(`
    <h2>Tag bearbeiten</h2>
    <form id="tag-edit-form" class="stack">
      ${field(`<label for="te-name">Name <span aria-hidden="true">*</span></label>`, `<input id="te-name" required maxlength="40" value="${escapeHtml(data.name)}">`)}
      ${field(`<label for="te-color">Farbe</label>`, `<select id="te-color">${meta.tagColors.map((c) => `<option value="${c}" ${data.color === c ? "selected" : ""}>${TAG_COLOR_LABELS[c] || c}</option>`).join("")}</select>`, `<span class="hint">Feste Palette; der Name steht in jeder Anzeige dabei.</span>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Speichern</button></div>
    </form>
  `);
  wireDialogForm(overlay, "#tag-edit-form", async () => {
    await api(`/api/tags/${data.id}`, { method: "PUT", body: { name: overlay.querySelector("#te-name").value, color: overlay.querySelector("#te-color").value } });
    overlay.remove();
    render();
  });
}

function openTemplateDialog(existing) {
  const t = existing || { priority: "normal", checklist: [], tagIds: [] };
  const overlay = openDialog(`
    <h2>${existing ? "Vorlage bearbeiten" : "Vorlage anlegen"}</h2>
    <form id="tpl-form" class="stack">
      ${field(`<label for="tp-name">Name der Vorlage <span aria-hidden="true">*</span></label>`, `<input id="tp-name" required maxlength="120" value="${escapeHtml(t.name || "")}" placeholder="Neuer Mitarbeiter">`)}
      ${field(`<label for="tp-title">Titel des Tickets <span aria-hidden="true">*</span></label>`, `<input id="tp-title" required maxlength="200" value="${escapeHtml(t.title || "")}" placeholder="Arbeitsplatz einrichten">`)}
      ${field(`<label for="tp-desc">Beschreibung</label>`, `<textarea id="tp-desc" rows="3" maxlength="20000">${escapeHtml(t.description || "")}</textarea>`)}
      <div class="field-row">
        ${field(`<label for="tp-prio">Priorität</label>`, `<select id="tp-prio">${meta.priorities.map((p) => `<option value="${p}" ${t.priority === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>`)}
        ${field(`<label for="tp-cat">Kategorie</label>`, `<input id="tp-cat" list="tp-cats" maxlength="60" value="${escapeHtml(t.category || "")}"><datalist id="tp-cats">${meta.categories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join("")}</datalist>`)}
      </div>
      ${tagsCache.length ? `<fieldset class="field-group"><legend>Tags</legend><div class="chips">${tagsCache.map((x) => `<label class="check-line"><input type="checkbox" class="tp-tag" value="${x.id}" ${t.tagIds.includes(x.id) ? "checked" : ""}> ${escapeHtml(x.name)}</label>`).join("")}</div></fieldset>` : ""}
      ${field(`<label for="tp-check">Checkliste</label>`, `<textarea id="tp-check" rows="5" placeholder="Ein Punkt je Zeile">${escapeHtml((t.checklist || []).join("\n"))}</textarea>`, `<span class="hint">Ein Punkt je Zeile, höchstens ${meta.limits.checklistItems}.</span>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Vorlage anlegen"}</button></div>
    </form>
  `);
  overlay.querySelector(".dialog-card").style.maxWidth = "640px";
  wireDialogForm(overlay, "#tpl-form", async () => {
    const body = {
      name: overlay.querySelector("#tp-name").value,
      title: overlay.querySelector("#tp-title").value,
      description: overlay.querySelector("#tp-desc").value,
      priority: overlay.querySelector("#tp-prio").value,
      category: overlay.querySelector("#tp-cat").value,
      tagIds: [...overlay.querySelectorAll(".tp-tag")].filter((c) => c.checked).map((c) => Number(c.value)),
      checklist: overlay.querySelector("#tp-check").value.split("\n").map((s) => s.trim()).filter(Boolean),
    };
    await saveRecord("/api/templates", existing, body);
    overlay.remove();
    render();
  });
}

function openRecurringDialog(existing) {
  const p = existing || { priority: "normal", interval: "monatlich", dayOfMonth: 1, weekday: 1, checklist: [], tagIds: [], active: true };
  const overlay = openDialog(`
    <h2>${existing ? "Wartungsplan bearbeiten" : "Wartungsplan anlegen"}</h2>
    <form id="rec-form" class="stack">
      ${field(`<label for="rc-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="rc-customer" required>${customerOptionsHtml(p.customerId)}</select>`)}
      ${field(`<label for="rc-title">Titel des Tickets <span aria-hidden="true">*</span></label>`, `<input id="rc-title" required maxlength="200" value="${escapeHtml(p.title || "")}" placeholder="Monatliche Serverprüfung">`)}
      ${field(`<label for="rc-desc">Beschreibung</label>`, `<textarea id="rc-desc" rows="3" maxlength="20000">${escapeHtml(p.description || "")}</textarea>`)}
      <div class="field-row">
        ${field(`<label for="rc-interval">Takt</label>`, `<select id="rc-interval">${(meta.intervals || ["woechentlich", "monatlich", "quartal", "jaehrlich"]).map((i) => `<option value="${i}" ${p.interval === i ? "selected" : ""}>${INTERVAL_LABELS[i] || i}</option>`).join("")}</select>`)}
        <div class="field" id="rc-weekday-field">
          <label for="rc-weekday">Wochentag</label>
          <select id="rc-weekday">${[1, 2, 3, 4, 5, 6, 7].map((d) => `<option value="${d}" ${Number(p.weekday || 1) === d ? "selected" : ""}>${WEEKDAY_LABELS[d]}</option>`).join("")}</select>
        </div>
        <div class="field" id="rc-day-field">
          <label for="rc-day">Tag im Monat</label>
          <input id="rc-day" type="number" min="1" max="31" step="1" value="${p.dayOfMonth || 1}">
          <span class="hint">Ein Tag über der Monatslänge rutscht auf den letzten Tag.</span>
        </div>
      </div>
      <div class="field-row">
        ${field(`<label for="rc-priority">Priorität</label>`, `<select id="rc-priority">${meta.priorities.map((x) => `<option value="${x}" ${p.priority === x ? "selected" : ""}>${PRIORITY_LABELS[x]}</option>`).join("")}</select>`)}
        ${field(`<label for="rc-category">Kategorie</label>`, `<input id="rc-category" list="rc-cats" maxlength="60" value="${escapeHtml(p.category || "")}"><datalist id="rc-cats">${meta.categories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join("")}</datalist>`)}
        ${field(`<label for="rc-assignee">Zuständig</label>`, `<select id="rc-assignee">${userOptionsHtml(p.assignee || "")}</select>`)}
      </div>
      ${tagsCache.length ? `<fieldset class="field-group"><legend>Tags</legend><div class="chips">${tagsCache.map((x) => `<label class="check-line"><input type="checkbox" class="rc-tag" value="${x.id}" ${(p.tagIds || []).includes(x.id) ? "checked" : ""}> ${escapeHtml(x.name)}</label>`).join("")}</div></fieldset>` : ""}
      ${field(`<label for="rc-check">Checkliste</label>`, `<textarea id="rc-check" rows="4" placeholder="Ein Punkt je Zeile">${escapeHtml((p.checklist || []).join("\n"))}</textarea>`, `<span class="hint">Ein Punkt je Zeile, höchstens ${meta.limits.checklistItems}.</span>`)}
      <label class="check-line"><input type="checkbox" id="rc-active" ${p.active !== false ? "checked" : ""}> Aktiv (erzeugt Tickets)</label>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Wartungsplan anlegen"}</button></div>
    </form>
  `);
  overlay.querySelector(".dialog-card").style.maxWidth = "680px";
  const intervalSel = overlay.querySelector("#rc-interval");
  // Wöchentlich braucht einen Wochentag, alles andere einen Tag im Monat — es steht immer nur das
  // Feld da, das zum gewählten Takt gehört.
  const syncRhythmFields = () => {
    const weekly = intervalSel.value === "woechentlich";
    overlay.querySelector("#rc-weekday-field").hidden = !weekly;
    overlay.querySelector("#rc-day-field").hidden = weekly;
  };
  intervalSel.addEventListener("change", syncRhythmFields);
  syncRhythmFields();
  wireDialogForm(overlay, "#rec-form", async () => {
    const interval = intervalSel.value;
    const body = {
      customerId: overlay.querySelector("#rc-customer").value,
      title: overlay.querySelector("#rc-title").value,
      description: overlay.querySelector("#rc-desc").value,
      interval,
      weekday: interval === "woechentlich" ? Number(overlay.querySelector("#rc-weekday").value) : null,
      dayOfMonth: interval === "woechentlich" ? null : Number(overlay.querySelector("#rc-day").value),
      priority: overlay.querySelector("#rc-priority").value,
      category: overlay.querySelector("#rc-category").value,
      assignee: overlay.querySelector("#rc-assignee").value,
      tagIds: [...overlay.querySelectorAll(".rc-tag")].filter((c) => c.checked).map((c) => Number(c.value)),
      checklist: overlay.querySelector("#rc-check").value.split("\n").map((s) => s.trim()).filter(Boolean),
      active: overlay.querySelector("#rc-active").checked,
    };
    await saveRecord("/api/recurring", existing, body);
    overlay.remove();
    render();
  });
}

function openAutomationDialog(existing) {
  const a = existing || { trigger: "anlage", conditions: {}, actions: {}, active: true };
  const c = a.conditions || {};
  const act = a.actions || {};
  const overlay = openDialog(`
    <h2>${existing ? "Regel bearbeiten" : "Regel anlegen"}</h2>
    <form id="aut-form" class="stack">
      ${field(`<label for="au-name">Name <span aria-hidden="true">*</span></label>`, `<input id="au-name" required maxlength="120" value="${escapeHtml(a.name || "")}" placeholder="Kritische Störungen sofort zuweisen">`)}
      ${field(`<label for="au-trigger">Auslöser</label>`, `<select id="au-trigger">${(meta.triggers || ["anlage", "inaktiv"]).map((t) => `<option value="${t}" ${a.trigger === t ? "selected" : ""}>${TRIGGER_LABELS[t] || t}</option>`).join("")}</select>`, `<span class="hint">„Beim Anlegen“ läuft sofort, „Bei Inaktivität“ jede Minute im Hintergrund.</span>`)}
      <fieldset class="field-group">
        <legend>Bedingungen (leer = gilt für jedes Ticket)</legend>
        <div class="field-row">
          ${field(`<label for="au-customer">Kunde</label>`, `<select id="au-customer">${customerOptionsHtml(c.customerId || "", { empty: "Alle Kunden" })}</select>`)}
          ${field(`<label for="au-category">Kategorie</label>`, `<input id="au-category" list="au-cats" maxlength="60" value="${escapeHtml(c.category || "")}" placeholder="alle"><datalist id="au-cats">${meta.categories.map((x) => `<option value="${escapeHtml(x)}"></option>`).join("")}</datalist>`)}
        </div>
        <div class="field-row">
          ${field(`<label for="au-priority">Priorität</label>`, `<select id="au-priority"><option value="">Alle</option>${meta.priorities.map((p) => `<option value="${p}" ${c.priority === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>`)}
          ${field(`<label for="au-source">Quelle</label>`, `<select id="au-source"><option value="">Alle</option>${(meta.sources || ["intern", "formular", "email", "wartungsplan"]).map((s) => `<option value="${s}" ${c.source === s ? "selected" : ""}>${SOURCE_LABELS[s] || s}</option>`).join("")}</select>`)}
          <div class="field" id="au-days-field">
            <label for="au-days">Unverändert seit (Tagen) <span aria-hidden="true">*</span></label>
            <input id="au-days" type="number" min="1" max="365" step="1" value="${c.days || 7}">
          </div>
        </div>
      </fieldset>
      <fieldset class="field-group">
        <legend>Aktionen (mindestens eine)</legend>
        <div class="field-row">
          ${field(`<label for="au-assignee">Zuständig setzen</label>`, `<select id="au-assignee">${userOptionsHtml(act.assignee || "")}</select>`)}
          ${field(`<label for="au-set-priority">Priorität setzen</label>`, `<select id="au-set-priority"><option value="">unverändert</option>${meta.priorities.map((p) => `<option value="${p}" ${act.priority === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>`)}
        </div>
        ${tagsCache.length ? `<div class="chips">${tagsCache.map((x) => `<label class="check-line"><input type="checkbox" class="au-tag" value="${x.id}" ${(act.addTags || []).includes(x.id) ? "checked" : ""}> Tag ${escapeHtml(x.name)}</label>`).join("")}</div>` : ""}
        ${field(`<label for="au-comment">Interne Notiz</label>`, `<textarea id="au-comment" rows="2" maxlength="2000" placeholder="Steht als interne Notiz am Ticket.">${escapeHtml(act.comment || "")}</textarea>`)}
      </fieldset>
      <label class="check-line"><input type="checkbox" id="au-active" ${a.active !== false ? "checked" : ""}> Aktiv</label>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">${existing ? "Speichern" : "Regel anlegen"}</button></div>
    </form>
  `);
  overlay.querySelector(".dialog-card").style.maxWidth = "680px";
  const triggerSel = overlay.querySelector("#au-trigger");
  // „Unverändert seit" ergibt nur bei „Bei Inaktivität" Sinn und ist dort Pflicht.
  const syncTrigger = () => { overlay.querySelector("#au-days-field").hidden = triggerSel.value !== "inaktiv"; };
  triggerSel.addEventListener("change", syncTrigger);
  syncTrigger();
  wireDialogForm(overlay, "#aut-form", async () => {
    const trigger = triggerSel.value;
    const conditions = {};
    if (overlay.querySelector("#au-customer").value) conditions.customerId = Number(overlay.querySelector("#au-customer").value);
    if (overlay.querySelector("#au-category").value.trim()) conditions.category = overlay.querySelector("#au-category").value.trim();
    if (overlay.querySelector("#au-priority").value) conditions.priority = overlay.querySelector("#au-priority").value;
    if (overlay.querySelector("#au-source").value) conditions.source = overlay.querySelector("#au-source").value;
    if (trigger === "inaktiv") conditions.days = Number(overlay.querySelector("#au-days").value);
    const actions = {};
    if (overlay.querySelector("#au-assignee").value) actions.assignee = overlay.querySelector("#au-assignee").value;
    if (overlay.querySelector("#au-set-priority").value) actions.priority = overlay.querySelector("#au-set-priority").value;
    const addTags = [...overlay.querySelectorAll(".au-tag")].filter((x) => x.checked).map((x) => Number(x.value));
    if (addTags.length) actions.addTags = addTags;
    if (overlay.querySelector("#au-comment").value.trim()) actions.comment = overlay.querySelector("#au-comment").value.trim();
    const body = { name: overlay.querySelector("#au-name").value, trigger, conditions, actions, active: overlay.querySelector("#au-active").checked };
    await saveRecord("/api/automations", existing, body);
    overlay.remove();
    render();
  });
}

// --- Benachrichtigungen (Glocke) ------------------------------------------------------------------
let notifUnread = 0;

async function refreshNotifications({ open = false } = {}) {
  let data;
  try {
    data = await api("/api/notifications");
  } catch {
    return;
  }
  const countEl = document.getElementById("notif-count");
  const live = document.getElementById("notif-live");
  countEl.textContent = data.unread > 99 ? "99+" : String(data.unread);
  countEl.classList.toggle("hidden", data.unread === 0);
  document.getElementById("notif-btn").setAttribute("aria-label", data.unread === 0 ? "Benachrichtigungen, keine neuen" : `Benachrichtigungen, ${data.unread} neu`);
  // Nur bei einer Zunahme sprechen — sonst liest der Screenreader jede Runde denselben Stand vor.
  if (data.unread > notifUnread) live.textContent = `${data.unread} ungelesene Benachrichtigung${data.unread === 1 ? "" : "en"}`;
  notifUnread = data.unread;

  const list = document.getElementById("notif-list");
  list.innerHTML = data.notifications.length === 0
    ? `<li class="notif-empty muted">Keine Benachrichtigungen. Tickets, die Sie beobachten, melden sich hier.</li>`
    : data.notifications.map((n) => `<li class="notif-item${n.read ? "" : " is-unread"}">
        <button type="button" class="notif-link" data-ticket="${n.ticketId}" data-id="${n.id}">
          <span class="notif-text">${n.read ? "" : '<span class="badge badge-info">neu</span> '}${escapeHtml(n.text)}</span>
          <span class="muted">${n.number ? `T-${n.number} · ${escapeHtml(n.title || "")}` : "Ticket entfernt"} · ${fmtDate(n.createdAt)}</span>
        </button>
      </li>`).join("");
  list.querySelectorAll(".notif-link").forEach((b) => b.addEventListener("click", async () => {
    await api("/api/notifications/read", { method: "POST", body: { ids: [Number(b.dataset.id)] } }).catch(() => {});
    closeNotifications();
    if (b.dataset.ticket && b.dataset.ticket !== "null") navigate(`#/tickets/${b.dataset.ticket}`);
    refreshNotifications();
  }));
  if (open) document.getElementById("notif-dropdown").classList.remove("hidden");
}

function closeNotifications() {
  document.getElementById("notif-dropdown").classList.add("hidden");
  document.getElementById("notif-btn").setAttribute("aria-expanded", "false");
}

function wireNotifications() {
  const btn = document.getElementById("notif-btn");
  const dropdown = document.getElementById("notif-dropdown");
  btn.addEventListener("click", async () => {
    const open = dropdown.classList.contains("hidden");
    btn.setAttribute("aria-expanded", String(open));
    dropdown.classList.toggle("hidden", !open);
    if (open) await refreshNotifications({ open: true });
  });
  document.addEventListener("click", (e) => {
    if (!dropdown.classList.contains("hidden") && !dropdown.contains(e.target) && !btn.contains(e.target)) closeNotifications();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeNotifications(); });
  document.getElementById("notif-read-all").addEventListener("click", async () => {
    await api("/api/notifications/read", { method: "POST", body: {} }).catch(() => {});
    refreshNotifications({ open: true });
  });
  refreshNotifications();
  // Eine Minute Takt: neue Einträge entstehen durch das Zutun anderer, nicht durch Eile.
  setInterval(() => { if (!document.hidden) refreshNotifications(); }, 60000);
}

// --- Boot ---------------------------------------------------------------------------------------
// Freigabeliste für das Assistenten-Widget: nur diese drei Aufrufe darf eine Bestätigungskarte
// überhaupt anbieten. Die feste Aktionstabelle im Server bleibt die erste Instanz, das hier ist
// die zweite auf dem Rechner des Nutzers (siehe shared/assistant-widget.js).
window.opsAssistantAllowedActions = [
  { method: "POST", pattern: /^\/api\/tickets$/ },
  { method: "PATCH", pattern: /^\/api\/tickets\/\d+$/ },
  { method: "POST", pattern: /^\/api\/tickets\/\d+\/time$/ },
];
// Der Assistent bekommt mit, welches Ticket gerade offen ist.
window.opsAssistantContext = () => (activeTicketId ? { ticketId: activeTicketId } : undefined);

(async function init() {
  window.addEventListener("hashchange", render);
  try {
    const [m, mt] = await Promise.all([api("/api/me"), api("/api/meta")]);
    me = m;
    meta = { ...meta, ...mt };
    if (me.isAdmin) document.getElementById("admin-link")?.classList.remove("hidden");
  } catch {}
  // Der Sammelreiter „Verwaltung" ist für alle da — nur die Pille „Einstellungen" darin bleibt
  // Administratoren vorbehalten (siehe ADMIN_SECTIONS).
  wireTabs();
  // Die App-Shell meldet einen Kundenwechsel. Die Ticketliste zieht dann mit; steht schon derselbe
  // Kunde im Filter, passiert nichts (kein unnötiges Neuladen).
  document.addEventListener("stack:customer", async (ev) => {
    const localId = await resolveCustomerParam(ev.detail && ev.detail.id);
    if (String(ticketFilter.customerId || "") === String(localId || "")) return;
    ticketFilter = { ...EMPTY_FILTER, customerId: localId };
    contractFilter = { customerId: localId };
    if (activeTab === "tickets" && !activeTicketId) renderTickets();
    else if (activeTab === "contracts") renderContracts();
  });
  wireNotifications();
  wireTimerBar();
  if (!location.hash) history.replaceState(null, "", "#/overview");
  render();
})();
