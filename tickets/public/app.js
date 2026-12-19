const view = document.getElementById("view");
let me = { username: "", name: "", email: "", isAdmin: false, permissions: [], emailAvailable: false };
// Recht aus den Rollen der Einstellungen (Server: lib/permissions.js liefert sie über /api/me).
// Nur zum Ausblenden — entscheiden tut der Server.
function can(key) {
  return me.isAdmin || (Array.isArray(me.permissions) && me.permissions.includes(key));
}
let customersCache = [];
let usersCache = [];
let teamsCache = [];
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
  // Bug 2026-09-28: dateStyle:"short" lieferte ein zweistelliges Jahr ("26.09.26, 20:37").
  return window.stackFormat.dateTime(ts);
}
function fmtDay(iso) {
  return window.stackFormat.date(iso);
}
function fmtMinutes(min) {
  if (min == null) return "—";
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
// Stunden überall als h:mm („1:15 h") — so wie Dauer, Kontingent-Rest und Zeitspalte. Früher stand
// hier „1,25 h", daneben „8:45 h übrig": zwei Schreibweisen für dieselbe Sache.
function fmtHours(min) {
  return `${fmtHm(min)} h`;
}
function fmtRemaining(ms, businessTime = false) {
  if (ms == null) return "—";
  const abs = Math.abs(ms);
  const h = Math.floor(abs / 3600000);
  const m = Math.floor((abs % 3600000) / 60000);
  // Geschäftszeit: keine Umrechnung in Tage (ein Tag hat dort keine 24 Stunden), immer Stunden.
  const text = h >= 48 && !businessTime ? `${Math.floor(h / 24)} d` : h > 0 ? `${h} h ${m} min` : `${m} min`;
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

// Fehlertexte: Netz, abgelaufene Sitzung, 502–504 und Sonstiges kommen aus friendlyFetchError (shared/dialog.js, TX-03).
async function api(path, opts) {
  let res;
  try {
    res = await fetch(path, {
      method: opts?.method || "GET",
      // opts.headers: z. B. { "X-Autosave": "1" } — der Server fasst Verlaufseinträge nur dann zusammen.
      headers: opts?.body || opts?.headers ? { ...(opts?.body ? { "content-type": "application/json" } : {}), ...(opts?.headers || {}) } : undefined,
      body: opts?.body ? JSON.stringify(opts.body) : undefined,
    });
  } catch (e) { throw new Error(friendlyFetchError(e)); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  return data;
}

// Dateien hochladen: multipart, deshalb kein JSON-Header und kein JSON.stringify.
async function apiUpload(path, files) {
  const form = new FormData();
  for (const f of files) form.append("files", f, f.name);
  let res;
  try { res = await fetch(path, { method: "POST", body: form }); } catch (e) { throw new Error(friendlyFetchError(e)); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  return data;
}

const EYE_ICON = stackIcon("eye", 14);
const COPY_ICON = stackIcon("copy", 14);
const CHECK_ICON = stackIcon("check", 14);
const PLUS_ICON = stackIcon("plus", 16);
const EDIT_ICON = stackIcon("edit", 14);
const PRINT_ICON = stackIcon("print", 16);
const DOWNLOAD_ICON = stackIcon("download", 16);
const X_ICON = stackIcon("close", 12);
const TRASH_ICON = stackIcon("trash", 14);
const CLIP_ICON = stackIcon.svg('<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>', 14);
const MAIL_ICON = stackIcon("mail", 14);
const CLOCK_ICON = stackIcon("clock", 14);
const LINK_ICON = stackIcon("link", 14);
const BOOK_ICON = stackIcon("book", 14);
const SERVER_ICON = stackIcon.svg('<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01M6 17h.01"/>', 14);

// Masked-by-default field with reveal + copy — standing pattern for anything secret-shaped
// (form links with token), same markup/behavior as status/doku.
function maskedFieldHtml(id, value) {
  return `<div class="input-with-actions">
    <input id="${id}" type="password" class="mono" readonly value="${escapeHtml(value || "")}" aria-label="Meldeformular-Link">
    <button type="button" class="btn-icon reveal-btn" data-target="${id}" title="Anzeigen" aria-label="Anzeigen">${EYE_ICON}</button>
    <button type="button" class="btn-icon copy-btn" data-target="${id}" title="Kopieren" aria-label="Kopieren">${COPY_ICON}</button>
  </div>`;
}
// Aufdecken und Kopieren kommen aus shared/copy.js: aria-pressed, Wieder-Maskieren nach 30 s und beim Tab-Wechsel,
// „Kopiert“ als Wort und Ansage (WZ-03, DK-13).
function wireMaskedFields(scopeEl) {
  scopeEl.querySelectorAll(".reveal-btn").forEach((btn) => {
    const input = document.getElementById(btn.dataset.target);
    if (input) stackReveal(btn, input);
  });
  scopeEl.querySelectorAll(".copy-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.target);
      stackCopy(btn, input ? input.value || "" : "");
    });
  });
}

// --- Beschriftungen und Etiketten ---------------------------------------------------------------
const STATUS_LABELS = { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde", geloest: "Gelöst", geschlossen: "Geschlossen" };
const STATUS_BADGE = { neu: "badge-info", offen: "st-warn", wartet_kunde: "", geloest: "st-ok", geschlossen: "" };
const STATUS_SIGN = { neu: "•", offen: "›", wartet_kunde: "…", geloest: "✓", geschlossen: "–" };
const PRIORITY_LABELS = { niedrig: "Niedrig", normal: "Normal", hoch: "Hoch", kritisch: "Kritisch" };
const PRIORITY_BADGE = { niedrig: "", normal: "", hoch: "st-warn", kritisch: "st-crit" };
const PRIORITY_SIGN = { niedrig: "↓", normal: "–", hoch: "↑", kritisch: "!!" };
const SLA_LABELS = { verletzt: "✕ SLA verletzt", bald_faellig: "! bald fällig", ok: "✓ im Rahmen", erfuellt: "✓ erfüllt", pausiert: "‖ SLA pausiert" };
const SLA_BADGE = { verletzt: "st-crit", bald_faellig: "st-warn", ok: "st-ok", erfuellt: "st-ok", pausiert: "" };
// Zeichen vor der Restzeit: der Zustand darf nie allein an der Farbe des Etiketts hängen.
const SLA_SIGN = { verletzt: "✕", bald_faellig: "!", ok: "✓", erfuellt: "✓", pausiert: "‖" };
const SOURCE_LABELS = { intern: "intern", formular: "Meldeformular", email: "E-Mail", wartungsplan: "Wiederkehrendes Ticket", portal: "Kundenportal", monitoring: "Monitoring", telefon: "Telefon (3CX)" };
// Bugfix 2026-09-24, Befund 5: die vier Anzeigezustaende des Schalters "Im Kundenportal
// sichtbar" (server-seitig berechnet, siehe lib/portal-link.js portalVisibilityState()).
const PORTAL_VISIBILITY_LABELS = { stichtag: "✓ sichtbar (neu seit Freischaltung)", freigegeben: "✓ sichtbar (freigegeben)", nicht_sichtbar: "– nicht sichtbar", verborgen: "✕ verborgen" };
// Tiefe-Audit A4 (portal, Befund 1): drei Einstellungen je Ticket; "verborgen" schlägt den Stichtag.
const PORTAL_MODE_LABELS = { automatisch: "Automatisch (ab Freischaltung sichtbar)", freigegeben: "Freigegeben (auch ältere Tickets)", verborgen: "Verborgen (nie im Portal)" };
function portalVisibilityFor(t) {
  if (t.portalMode === "verborgen") return "verborgen";
  if (t.portalAutoVisible) return "stichtag";
  return t.portalMode === "freigegeben" ? "freigegeben" : "nicht_sichtbar";
}
const KIND_LABELS = { stundenpaket: "Stundenpaket", flatrate: "Flatrate", einzelabrechnung: "Einzelabrechnung" };
const PERIOD_LABELS = { monat: "je Monat", quartal: "je Quartal", jahr: "je Jahr", einmalig: "einmalig" };
const RENEWAL_LABELS = { abgelaufen: "✕ abgelaufen", laeuft_ab: "! läuft bald ab", ok: "✓ gültig" };
const RENEWAL_CLASS = { abgelaufen: "st-text st-crit", laeuft_ab: "st-text st-warn", ok: "st-text st-ok" };
// Paket P17 fristen: die Erinnerungsstufe des Vertragsablaufs als Wort („läuft in 20 Tagen ab · Stufe 30 Tage"),
// unter dem Zustand in der Vertragsliste. Leer, solange mehr als 60 Tage bleiben.
function renewalStageHtml(c) {
  const st = c && c.renewalStage;
  if (!st) return "";
  return `<br><span class="muted text-xs" data-renewal-stage="${escapeHtml(String(st.stage))}">${escapeHtml(st.word)} · ${escapeHtml(st.stageWord)}</span>`;
}
const LINK_KIND_LABELS = { bezug: "Bezug", duplikat: "Duplikat", blockiert: "Blockiert", reklamation: "Reklamation" };
const INTERVAL_LABELS = { woechentlich: "Wöchentlich", monatlich: "Monatlich", quartal: "Alle drei Monate", jaehrlich: "Jährlich" };
const WEEKDAY_LABELS = { 1: "Montag", 2: "Dienstag", 3: "Mittwoch", 4: "Donnerstag", 5: "Freitag", 6: "Samstag", 7: "Sonntag" };
const TRIGGER_LABELS = { anlage: "Beim Anlegen", geaendert: "Bei Änderung", kunden_kommentar: "Kunde antwortet", zeit: "Zeitgesteuert", inaktiv: "Bei Inaktivität", ...RMM_TRIGGER_LABELS };

function statusBadge(status) {
  return `<span class="badge ${STATUS_BADGE[status] || ""}">${STATUS_SIGN[status] || ""} ${STATUS_LABELS[status] || status}</span>`;
}
function priorityBadge(priority) {
  return `<span class="badge ${PRIORITY_BADGE[priority] || ""}">${PRIORITY_SIGN[priority] || ""} ${PRIORITY_LABELS[priority] || priority}</span>`;
}
// „ok ist leise“ (Playbook 5): ein gesunder SLA-Zustand steht als gedämpfter Text mit Zeichen, nur Abweichungen als Pille.
const slaTag = (cls) => (cls === "st-ok" ? "st-text st-ok is-quiet" : `badge ${cls}`);
function slaCell(t) {
  const s = t.sla;
  if (!s || !s.worst) return "—";
  if (t.status === "geloest" || t.status === "geschlossen") return `<span class="${slaTag(SLA_BADGE[s.worst])}">${SLA_LABELS[s.worst]}</span>`;
  const business = s.calendar === "business";
  const rest = fmtRemaining(s.remainingMs, business);
  const unit = business ? " · Restzeit in Geschäftszeit" : "";
  // SLA-Pause (Vertragsschalter): Zeichen UND Wort, der Rest steht eingefroren daneben.
  if (s.paused) return `<span class="${slaTag(SLA_BADGE[s.worst])}" title="Die SLA-Uhr steht, solange das Ticket auf den Kunden wartet${unit}">${SLA_SIGN[s.worst]} pausiert${s.remainingMs != null ? ` · ${rest}` : ""}</span>`;
  return `<span class="${slaTag(SLA_BADGE[s.worst])}" title="${SLA_LABELS[s.worst]}${unit}">${SLA_SIGN[s.worst] || "✓"} ${rest}</span>`;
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
// Abwesenheit aus „Mein Konto" (profile, Re-Audit S4): steht als Wort in der Auswahl, damit beim
// Zuweisen sichtbar ist, wer gerade (oder demnächst) nicht da ist und wer vertritt.
function fmtDayShort(iso) {
  const [y, m, d] = String(iso || "").split("-");
  return d && m ? `${d}.${m}.` : String(iso || "");
}
function absenceNote(u) {
  const a = u && u.absence;
  if (!a) return "";
  const today = todayIso();
  const range = a.von > today ? `abwesend ${fmtDayShort(a.von)}–${fmtDayShort(a.bis)}` : `abwesend bis ${fmtDayShort(a.bis)}`;
  return ` — ${range}${a.vertreterName || a.vertreter ? `, Vertretung: ${a.vertreterName || a.vertreter}` : ""}`;
}
function userOptionsHtml(selected, { empty = "— niemand —" } = {}) {
  return `<option value="">${empty}</option>` + usersCache.map((u) => `<option value="${escapeHtml(u.username)}" ${selected === u.username ? "selected" : ""}>${escapeHtml((u.name || u.username) + absenceNote(u))}</option>`).join("");
}
// Hinweis unter der Auswahl „Zuständig", wenn die gewählte Person abwesend ist.
function absenceHintHtml(username) {
  const u = usersCache.find((x) => x.username === username);
  if (!u || !u.absence) return "";
  return `<p class="callout callout-warn assign-absence" role="status">! ${escapeHtml(u.name || u.username)}${escapeHtml(absenceNote(u))}.${u.absence.vertreter ? ` <button type="button" class="btn btn-ghost btn-sm assign-substitute" data-user="${escapeHtml(u.absence.vertreter)}">Vertretung zuweisen</button>` : ""}</p>`;
}
function tagOptionsHtml(selected, { empty = "— Tag wählen —" } = {}) {
  return `<option value="">${empty}</option>` + tagsCache.map((t) => `<option value="${t.id}" ${String(selected) === String(t.id) ? "selected" : ""}>${escapeHtml(t.name)}</option>`).join("");
}
function field(labelHtml, controlHtml, extra = "") {
  return `<div class="field">${labelHtml}${controlHtml}${extra}</div>`;
}
// Erklärtext einer Einstellungsseite: höchstens zwei Sätze sichtbar, der Rest hinter „Mehr dazu“ (TK-08).
function introTextHtml(lead, more) {
  return `<p class="muted">${lead}</p>${more ? `<details class="fold is-plain"><summary>Mehr dazu</summary><div class="fold-body"><p class="muted">${more}</p></div></details>` : ""}`;
}
function quotaHtml(usage) {
  if (!usage) return "—";
  if (usage.percent == null) return `<span class="quota-text">${fmtHours(usage.minutesUsed)} verbraucht</span>`;
  const pct = Math.min(usage.percent, 100);
  const cls = usage.exceeded ? "st-crit" : usage.percent >= 80 ? "st-warn" : "";
  const word = usage.exceeded ? "überschritten" : usage.percent >= 80 ? "fast aufgebraucht" : "verfügbar";
  return `<div class="quota" role="img" aria-label="${usage.percent} % des Kontingents verbraucht, ${word}">
    <div class="quota-bar"><div class="quota-fill ${cls}" style="width:${pct}%"></div></div>
    <span class="quota-text">${usage.percent.toLocaleString("de-DE")} % · ${fmtHours(usage.minutesUsed)} von ${fmtHours(usage.includedMinutes + (usage.carryoverMinutes || 0))}${usage.carryoverMinutes ? ` (davon ${fmtHours(usage.carryoverMinutes)} Übertrag)` : ""} · ${word}</span>
  </div>`;
}

// Tag-Etikett (.tag.is-tinted in .tags, shared/tokens.css): die Farbe aus der Palette (tag-<farbe> setzt --state) ist
// Verstärkung, der Name steht immer dabei. Steht nur innerhalb eines .tags-Behälters.
function tagBadgeHtml(tag) {
  return `<span class="tag is-tinted tag-${escapeHtml(tag.color || "grau")}">${escapeHtml(tag.name)}</span>`;
}
function tagListHtml(tags) {
  if (!tags || tags.length === 0) return "";
  return `<span class="tags tag-list">${tags.map(tagBadgeHtml).join("")}</span>`;
}
// Im Detail zusätzlich mit Entfernen-Knopf — ein echter <button>, also auch mit der Tastatur.
function tagChipHtml(tag) {
  return `<span class="tag is-tinted tag-${escapeHtml(tag.color || "grau")}">${escapeHtml(tag.name)}<button type="button" class="tag-remove" data-tag="${tag.id}" aria-label="Tag ${escapeHtml(tag.name)} entfernen" title="Entfernen">${X_ICON}</button></span>`;
}

async function loadCustomers() {
  const data = await api("/api/customers");
  customersCache = data.customers;
  return customersCache;
}
// Die Nutzerliste ändert sich selten; jeder Klick auf einen Filter-Chip zeichnet die Liste neu —
// dafür reicht ein Stand, der höchstens eine Minute alt ist.
let usersLoadedAt = 0;
// Zwei Konten mit gleichem Anzeigenamen (etwa ein Notfallkonto und das persönliche Konto) wären in jeder
// Personenliste nicht zu unterscheiden: dann steht der Benutzername in Klammern dahinter. Zentral hier,
// wo die Liste entsteht — Zuständig, Termine, Filter und Tafel lesen alle aus usersCache (Welle 3b, B8).
function disambiguateUserNames(users) {
  const count = new Map();
  for (const u of users) { const k = String(u.name || u.username).toLowerCase(); count.set(k, (count.get(k) || 0) + 1); }
  return users.map((u) => (count.get(String(u.name || u.username).toLowerCase()) > 1 && u.name ? { ...u, name: `${u.name} (${u.username})` } : u));
}
async function loadUsers({ force = false } = {}) {
  if (!force && usersCache.length && Date.now() - usersLoadedAt < 60000) return usersCache;
  const data = await api("/api/users");
  usersCache = disambiguateUserNames(data.users);
  usersLoadedAt = Date.now();
  return usersCache;
}
async function loadTeams() {
  const data = await api("/api/teams");
  teamsCache = data.teams;
  // Eine gemerkte Auswahl kann eine inzwischen gelöschte Gruppe enthalten — ohne Chip wäre dieser
  // Filter unsichtbar und die Liste grundlos leer.
  if (typeof ticketFilter !== "undefined" && ticketFilter.teamId) {
    const known = new Set(teamsCache.map((t) => String(t.id)));
    const kept = String(ticketFilter.teamId).split(",").filter((id) => known.has(id)).join(",");
    if (kept !== ticketFilter.teamId) ticketFilter = { ...ticketFilter, teamId: kept };
  }
  return teamsCache;
}
// Gruppen-Auswahl: inaktive nur, wenn sie der aktuelle Wert sind (wie bei Kunden).
function teamOptionsHtml(selected, { empty = "— kein Team —" } = {}) {
  const options = teamsCache.filter((t) => t.active || String(t.id) === String(selected));
  return `<option value="">${empty}</option>` + options.map((t) => `<option value="${t.id}" ${String(selected) === String(t.id) ? "selected" : ""}>${escapeHtml(t.name)}</option>`).join("");
}
function teamBadgeHtml(name) {
  return name ? `<span class="badge team-badge">${escapeHtml(name)}</span>` : "";
}
// Gruppen sind Zuständige, keine Tags (2026-09-29): Tags mit dem Namen einer Gruppe (Altbestand,
// server.js groupTagName) stehen in keiner Tag-Auswahl — die Gruppe wählt man unter „Gruppe".
async function loadTags() {
  const data = await api("/api/tags");
  tagsCache = data.tags.filter((t) => !t.group);
  return tagsCache;
}
async function loadTemplates() {
  const data = await api("/api/templates");
  templatesCache = data.templates;
  return templatesCache;
}
// Für „neues Ticket“ nur aktive Vorlagen (D3: stillgelegte bleiben in der Verwaltung, lassen sich aber nicht mehr wählen).
function activeTemplatesForNewTicket() {
  return templatesCache.filter((tp) => tp.active !== false);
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
// Dialoge öffnet stackDialog.open (shared/dialog.js): Overlay, role=dialog, Beschriftung aus der <h2>,
// Fokusfalle, Escape, Klick daneben (nur wenn er dort begann), Fokusrückgabe und verschachtelte Ebenen
// (AX-06). openDialog setzt darüber nur die kleinen Haken dieser App:
//   overlay.guard = (reason) => false   hält den Dialog bei Escape, Klick daneben und remove() offen (z. B. für
//                                       eine Rückfrage); wer dann doch schließen will: overlay.close("done", { force: true })
//   overlay.onClosed((reason) => …)     läuft nach jedem Schließen; reason "route" = Ansichtswechsel (closeAllDialogs)
//   overlay.remove()                    schließt MIT guard (wie Escape), overlay.forceRemove() ohne
function openDialog(html, options = {}) {
  const closedHooks = [];
  const overlay = stackDialog.open(html, {
    ...options,
    beforeClose: (reason) => (typeof overlay.guard === "function" ? overlay.guard(reason) : undefined),
    onClose: (reason) => {
      closedHooks.forEach((fn) => fn(reason));
      if (typeof options.onClose === "function") options.onClose(reason);
    },
  });
  overlay.onClosed = (fn) => { closedHooks.push(fn); };
  overlay.remove = () => { overlay.close("remove"); };
  overlay.forceRemove = () => { overlay.close("route", { force: true }); };
  return overlay;
}

// Ein Ansichtswechsel räumt alle Ebenen ab — sonst läge ein Dialog der alten Ansicht über der neuen.
// Das Schließen ist erzwungen: ein guard (Rückfrage der Zeitmessung) darf den Wechsel nicht aufhalten.
function closeAllDialogs() {
  stackDialog.closeAll("route");
}

// Rückfrage mit Bestätigen-Knopf (Gefahr-Stufe): stackDialog.confirm bildet die Überschrift aus dem Knopfwort
// („Löschen bestätigen“) und liefert true/false.
function confirmDialog(message, confirmLabel = "Löschen") {
  return stackDialog.confirm(message, { confirmLabel, danger: true });
}

// Rückfrage vorm Lösen/Schließen (Nutzerwunsch 2026-09-23): zeigt die erfasste Zeit, warnt, wenn
// noch keine Tätigkeit erfasst ist, und nennt nur, was der Server tatsächlich auslöst — eine Mail
// an den Melder gibt es serverseitig ausschließlich beim Wechsel auf „gelöst" (setStatus/notify in
// server.js), nie beim direkten Schließen.
// Rückfragen vorm Lösen/Schließen (W0-2/W0-4). Reine Hilfen, damit test/close-prompts.test.js sie
// ohne Browser prüfen kann.
// Laufende Zeitmessung: Minuten (mindestens 1, wie POST /api/timer/stop) und der Fragetext.
function runningTimerMinutes(timer, now = Date.now()) {
  return Math.max(1, Math.min(1440, Math.round((now - timer.startedAt) / 60000)));
}
function runningTimerQuestion(timer, now = Date.now()) {
  return `Zeitmessung läuft (${fmtHm(runningTimerMinutes(timer, now))}) – stoppen und als Tätigkeit erfassen?`;
}
// Geplante Termine, die noch nicht vorbei sind (nur bei denen wird beim Abschluss gefragt; vergangene
// setzt der Server selbst auf „erledigt“).
function futureAppointmentsOf(ticket, now = Date.now()) {
  return (ticket.appointments || []).filter((a) => a.status === "geplant" && a.endsAt > now);
}
function appointmentsQuestion(list) {
  const n = list.length;
  return `${n === 1 ? "Es ist noch 1 geplanter Termin offen" : `Es sind noch ${n} geplante Termine offen`}: ${list.slice(0, 3).map((a) => `${fmtDate(a.startsAt)}${a.userName ? ` (${a.userName})` : ""}`).join(", ")}${n > 3 ? " …" : ""}. ${n === 1 ? "Termin" : "Termine"} absagen? Die eingeplanten Techniker werden dann benachrichtigt.`;
}
// Auswahldialog mit mehreren Antworten. Escape und Klick daneben zählen als „abbrechen“.
function choiceDialog({ title, text, options }) {
  return new Promise((resolve) => {
    let done = false;
    const settle = (value) => { if (!done) { done = true; resolve(value); } };
    // Escape und Klick daneben zählen als „abbrechen“ (onClose läuft nach jedem Schließen, settle nur einmal).
    const overlay = openDialog(`
      <h2>${escapeHtml(title)}</h2>
      <p>${escapeHtml(text)}</p>
      <div class="actions">${options.map((o, i) => `<button type="button" class="btn ${o.value === "cancel" ? "btn-ghost" : o.primary ? "btn-primary" : "btn-secondary"}" data-choice="${i}">${escapeHtml(o.label)}</button>`).join("")}</div>
    `, { onClose: () => settle("cancel") });
    overlay.querySelectorAll("[data-choice]").forEach((b) => b.addEventListener("click", () => {
      settle(options[Number(b.dataset.choice)].value);
      overlay.close("choice", { force: true });
    }));
  });
}

function confirmCloseDialog({ title, primaryLabel, totalMinutes, activityCount, mailTo }) {
  return new Promise((resolve) => {
    let done = false;
    const settle = (value) => { if (!done) { done = true; resolve(value); } };
    const overlay = openDialog(`
      <h2>${escapeHtml(title)}</h2>
      <dl class="facts">
        <div><dt>Erfasste Zeit</dt><dd>${fmtHm(totalMinutes)} h</dd></div>
      </dl>
      ${activityCount === 0 ? `<p class="callout callout-warn">! Noch keine Tätigkeit erfasst</p>` : ""}
      ${mailTo ? `<p class="hint">${MAIL_ICON} Melder ${escapeHtml(mailTo)} wird benachrichtigt</p>` : ""}
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="confirm-no">Abbrechen</button>
        <button type="button" class="btn btn-primary" id="confirm-yes">${escapeHtml(primaryLabel)}</button>
      </div>
    `, { onClose: () => settle(false) });
    const finish = (result) => { settle(result); overlay.close("done", { force: true }); };
    overlay.querySelector("#confirm-no").addEventListener("click", () => finish(false));
    overlay.querySelector("#confirm-yes").addEventListener("click", () => finish(true));
  });
}
// Fehler im Formular melden: stackDialog.fieldError(overlayOderForm, text[, feld]) / stackDialog.clearFieldError(…) (shared/dialog.js, AX-05).

// Native Feldprüfung (required, min, max, step) als Fehlertext für das automatische Speichern:
// "" = gültig. Ungültige Zwischenstände werden so nie an den Server geschickt.
// skip: Selektor von Feldern, die nicht mitgeprüft werden (zurückgehaltene Felder, deferred). Felder
// in ausgeblendeten Bereichen (hidden) zählen nie.
function formValidityMessage(form, skip = "") {
  if (form.checkValidity()) return "";
  const bad = [...form.querySelectorAll("input:invalid, select:invalid, textarea:invalid")].find((el) => !el.closest("[hidden]") && !(skip && el.matches(skip)));
  if (!bad) return "";
  const label = bad && bad.id ? form.querySelector(`label[for="${bad.id}"]`) : null;
  const name = label ? label.textContent.replace("*", "").trim() : "";
  // Deutsche Texte statt des Browser-Wortlauts („Fülle dieses Feld aus.“) — wie shared/dialog.js am Feld.
  const v = bad.validity || {};
  if (v.valueMissing) return name ? `„${name}“ fehlt.` : "Ein Pflichtfeld ist leer.";
  if (v.customError && bad.validationMessage) return bad.validationMessage;
  return name ? `„${name}“ ist ungültig.` : "Eine Eingabe ist ungültig.";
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
      stackDialog.fieldError(overlay, err.message);
    }
  });
}

// Anlegen oder Speichern: ein neuer Datensatz geht per POST an die Sammlung, ein bestehender
// per PUT an seine Kennung.
function saveRecord(collectionPath, existing, body) {
  if (existing) return api(`${collectionPath}/${existing.id}`, { method: "PUT", body });
  return api(collectionPath, { method: "POST", body });
}

// Kurze Rückmeldung nach einer Aktion (z. B. „Antwort gesendet"). Bis Design-Runde 4 ein eigener,
// view-lokaler Callout: pendingFlash/drainFlash mussten den Neuaufbau der Ansicht überleben, weil
// der Callout Teil von view.innerHTML war. Jetzt derselbe Toast wie überall im Stack
// (shared/dialog.js hängt ihn an document.body — der übersteht ein view.innerHTML von allein).
// Review-Nachbesserung: drainFlash() und alle Aufrufstellen entfernt, es gab dafür keinen Grund
// mehr — der Toast läuft unabhängig vom Rendern.
function flash(message, kind = "ok") {
  if (kind === "warn") window.stackDialog.warn(message);
  else window.stackDialog.notice("✓ " + message);
}

// --- Routing (Hash) -----------------------------------------------------------------------------
// Standardaufbau (Tickets-Leiste 2026-09-30): die Seitenleiste links (public/work-shell-ui.js) sagt „wo“
// (Umfang: Mir zugewiesen · Meine Gruppen · Alle Tickets · Nicht zugewiesen · SLA gerissen, dazu Projekte,
// Angebote, Serviceverträge, Auswertung, Einstellungen), die Reiter unter dem Kopf sagen „wie“ (Liste · Board ·
// Planung, und in der Auswertung Abrechnung · Leistungsnachweis · Berichte · Monatsberichte). Alle Seiten der
// früheren Mehr-Menüs haben ihre Adresse behalten: #/contracts, #/customers, #/report, #/stats, #/admin, und
// #/verwaltung (früherer Sammelreiter) führt zum Leistungsnachweis.
const DAILY_TABS = ["tickets", "board", "planung"];
// Seiten außer Liste/Board/Planung: Titel, Gruppe (Einstellungen: Allgemein · Abläufe · Stammdaten; dazu Service
// Desk und Auswertung) und das Recht, das sie öffnet (ohne Angabe: alle). Die Zuordnung zu Leiste, Reitern und
// Einstellungs-Unternavigation steht in work-shell-map.js (test/work-shell-map.test.js prüft, dass hier keine
// Seite fehlt).
const PAGES = {
  projekte: { title: "Projekte", group: "Service Desk", perm: "projekte.sehen" },
  wartungsplaene: { title: "Wiederkehrende Tickets", group: "Abläufe", perm: "wartungsplaene.verwalten" },
  automationen: { title: "Automationen", group: "Abläufe", perm: "automatisierungen.verwalten" },
  angebote: { title: "Angebote", group: "Service Desk", perm: "angebote.sehen" },
  email: { title: "E-Mail", group: "Eingang", perm: "einstellungen.verwalten" },
  kategorien: { title: "Kategorien & Ticket-Tags", group: "Stammdaten", perm: "stammdaten.verwalten" },
  teams: { title: "Teams", group: "Stammdaten", perm: "stammdaten.verwalten" },
  vorlagen: { title: "Ticket-Vorlagen", group: "Stammdaten", perm: "stammdaten.verwalten" },
  sla: { title: "Reaktions- und Lösungszeiten", group: "Service-Level", perm: "einstellungen.verwalten" },
  slacal: { title: "Geschäftszeiten & Feiertage", group: "Service-Level", perm: "einstellungen.verwalten" },
  alarme: { title: "Alarme als Tickets", group: "Abläufe", perm: "einstellungen.verwalten" },
  kundenantwort: { title: "Kundenantwort", group: "Abläufe", perm: "einstellungen.verwalten" },
  berichtsversand: { title: "Berichtsversand", group: "Abläufe", perm: "einstellungen.verwalten" },
  ki: { title: "KI-Einordnung", group: "Erweitert", perm: "einstellungen.verwalten" },
  zeitarten: { title: "Zeitarten", group: "Stammdaten" },
  textvorlagen: { title: "Textbausteine", group: "Stammdaten" },
  artikel: { title: "Artikel", group: "Stammdaten", perm: "stammdaten.verwalten" },
  contracts: { title: "Serviceverträge", group: "Service Desk" },
  customers: { title: "Meldeformulare", group: "Eingang" },
  abrechnung: { title: "Abrechnung", group: "Auswertung", perm: "abrechnung.laeufe" },
  report: { title: "Leistungsnachweis", group: "Auswertung", perm: "abrechnung.sehen" },
  stats: { title: "Berichte", group: "Auswertung", perm: "abrechnung.sehen" },
  monatsbericht: { title: "Monatsberichte", group: "Auswertung", perm: "abrechnung.sehen" },
  // Paket D2: Muster wiederkehrender Störungen (public/recurrences.js); die Übersicht ist Teil der Auswertung
  // und braucht deren Recht (Marker und Einzelfälle in der Ticketakte sieht jeder), Aktionen „Tickets bearbeiten“.
  wiederkehrend: { title: "Wiederkehrende Störungen", group: "Auswertung", perm: "abrechnung.sehen" },
  telefonie: { title: "Telefonie (3CX)", group: "Eingang", perm: "einstellungen.verwalten" },
  // Ortung (public/ortung.js): eigene Besuche für alle, die Verwaltung unter Einstellungen.
  besuche: { title: "Besuche", group: "Service Desk", intro: "Ankunft und Abfahrt bei Kunden, erkannt vom Handy. Prüfen, Ticket wählen, buchen." },
  papierkorb: { title: "Papierkorb", group: "Service Desk", perm: "tickets.loeschen", intro: "Gelöschte Tickets. Wiederherstellen holt ein Ticket mit allem zurück, endgültiges Löschen entfernt es samt Anhängen." },
  ortung: { title: "Ortung & Besuche", group: "Ortung", perm: "einstellungen.verwalten" },
  api: { title: "API & Webhooks", group: "Erweitert", perm: "einstellungen.verwalten" },
};
const PAGE_ALIASES = { verwaltung: "report" };
const TABS = [...DAILY_TABS, ...Object.keys(PAGES), ...Object.keys(PAGE_ALIASES), ...window.ticketsWorkShell.AREA_KEYS, "new", "zeit"];
let activeTab = "tickets";
let activeTicketId = null;
// { id, label } des zuletzt geladenen Tickets — für window.opsAssistantContext (Beispiele mit {ticket}).
let assistantTicket = null;

// Query-Teil (z. B. "?customer=5") getrennt vom Pfad, damit ein von außen geöffneter Link wie
// "#/tickets?customer=5" (Cockpit-Kachel im Kundenstamm) nicht auf "tickets" zurückfällt, weil
// "tickets?customer=5" kein bekannter Tab ist. Unbekannte/leere Pfade (auch die frühere Übersicht
// "#/overview", Navigation Welle 3) fallen auf "tickets" zurück — render() leitet einen wirklich
// leeren Aufruf zusätzlich auf "?umfang=mir" um (Startumleitung).
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [pathPart, queryPart] = raw.split("?");
  const [rawTab, id] = pathPart.split("/");
  // Einstellungen: „#/eingang/telefonie“ — das zweite Segment ist die Unterseite des Bereichs, keine Kennung.
  const sub = window.ticketsWorkShell.isSettingsArea(rawTab) ? id || "" : "";
  // Nur ein wirkliches "#/tickets/<id>" öffnet eine Akte — ein unbekannter Pfad mit einem zweiten
  // Segment (z. B. ein Tippfehler) fällt auf die Liste zurück, statt aus Versehen ein Ticket zu öffnen.
  // Zweite Ausnahme: „#/abrechnung/<id>“ ist die Laufakte (public/billing.js). Ohne sie fiel die Adresse
  // auf die Übersicht zurück, und die Detailansicht war weder per Link noch per Zeile erreichbar.
  // Angebote: „#/angebote/6“ ist derselbe Link wie „#/angebote?id=6“ (Regressionslauf 2026-09-30, F7).
  const quoteId = rawTab === "angebote" && /^\d+$/.test(id || "") ? id : "";
  const query = quoteId && !new URLSearchParams(queryPart || "").has("id") ? `id=${quoteId}${queryPart ? `&${queryPart}` : ""}` : queryPart || "";
  // unknown: eine wirklich fremde Adresse (Tippfehler, altes Lesezeichen) — render() meldet sie (RA-01); die frühere
  // Übersicht ("#/overview") und die leere Adresse bleiben stille Umleitungen auf die Liste.
  const unknown = !!rawTab && rawTab !== "overview" && !TABS.includes(rawTab);
  return { unknown, tab: TABS.includes(rawTab) ? rawTab : "tickets", sub, id: (rawTab === "tickets" || rawTab === "abrechnung" || rawTab === "projekte") && id ? Number(id) || null : null, query };
}
function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

// „Zeit erfassen" (Design-Runde 4, Paket d4-rest): Route für die Palettenaktion (shared/
// app-shell.js ACTIONS) und externe Links, die zum vorhandenen Zeiterfassungsdialog führt — ohne
// neue Dialoglogik. `#/zeit?ticket=<Id>` öffnet die Ticketakte und klickt danach denselben Knopf
// „Tätigkeit erfassen" im Kopf (id hdr-activity), den die Akte ohnehin hat (siehe render() oben,
// pendingActivityOpen). Ohne `ticket=` — die Palette kennt beim Aufruf kein bestimmtes Ticket —
// landet man auf der Ticketliste, wo Rechtsklick/„⋯" → „Tätigkeit erfassen" je Zeile funktioniert
// (Abschnitt 7a des Playbooks). Bewusst KEIN eigener Anlegen-Mechanismus: „Tätigkeit erfassen"
// legt kein neues Ticket an (Abschnitt 1b) und bekommt deshalb kein `data-shortcut="new"` — anders
// als `hdr-new-…`-Knöpfe holt sich dieser Knopf sein Klick-Ereignis nie über das Kürzel „n"/?neu=1.
// Review-Nachbesserung: location.replace() statt navigate() — #/zeit ist nur ein Umweg, kein
// eigener Zustand; mit navigate() (setzt location.hash, ein neuer Verlaufseintrag) müsste man beim
// Zurück-Knopf erst durch #/zeit?… zurück, bevor man dort ankommt, wo man vorher war.
let pendingActivityOpen = false;
async function renderZeitRoute(query) {
  const ticketId = Number(new URLSearchParams(query || "").get("ticket") || "");
  if (Number.isInteger(ticketId) && ticketId > 0) {
    pendingActivityOpen = true;
    location.replace(`#/tickets/${ticketId}`);
    return;
  }
  location.replace("#/tickets");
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

// --- Kopf der Ansicht ------------------------------------------------------------------------------
// Kompakte Kopfform .view-header.page-head (shared/tokens.css 11.2): Pfad, Titelzeile (Symbol, Name, Stern,
// Schnellsymbole, rechts die Aktionen), darunter Einleitung und Statuszeile, dann die Reiter (#view-tabs).
// Jede Ansicht ruft setHeader() genau einmal. Vertrag Paket R → Paket W (Tickets-Leiste 2026-09-30):
//   setHeader({
//     crumbs: [{ label, href }],   Pfad; der letzte Eintrag ohne href ist die aktuelle Seite (ersetzt crumb)
//     title | titleHtml,           H1
//     icon: "<svg …>",             Symbol vor dem Titel (.page-icon)
//     stripe: "st-ok|st-warn|st-crit|st-off|st-none",   Zustandsstreifen links vom Titel
//     fav: "ticket:35",            Stern (button.fav-star; Zustand und Klick verdrahtet shared/work-shell.js)
//     quick: [{ id, label, icon, attrs }],   Symbolknöpfe neben dem Titel (aria-label = label)
//     intro (Text, wird escaped) | introHtml (fertiges HTML),   Einleitung unter dem Titel
//     status: ["<span …>…</span>"],  Statuszeile: je Eintrag ein fertiges, escaptes HTML-Stück
//     primary, secondary, actions: [{ id, label, icon, attrs }],   Knöpfe rechts (actions, secondary, primary)
//     menuHtml, menuLabel = "Aktionen",   ein Menü rechts — KEIN Modul-Menü mehr als Vorgabe
//     tabs: [{ key, label, href, count, current }], tabsLabel,    Reiter unter dem Kopf (Links, aria-current)
//     docTitle,                    Text für document.title, wenn er vom Titel abweicht
//   })
// Bestehende Aufrufe (crumb als HTML mit „ / “, title, titleHtml, after, primary, secondary, menuHtml) bleiben
// gültig: crumb wird zu crumbs, after zur Einleitung.
const MORE_ICON = stackIcon("more", 16);

function headerButtonHtml(b, cls) {
  if (!b) return "";
  // Anlegen-Knöpfe (id hdr-new-…) tragen data-shortcut="new": Kürzel „n" und ?neu=1 der Shell.
  const attrs = (b.attrs ? ` ${b.attrs}` : "") + (cls === "btn-primary" && String(b.id).startsWith("hdr-new") ? ' data-shortcut="new"' : "");
  return `<button type="button" class="btn ${cls}" id="${b.id}"${attrs}>${b.icon || ""}${escapeHtml(b.label)}</button>`;
}

function moreMenuHtml(itemsHtml, { id = "hdr-more", label = "Mehr" } = {}) {
  return `<div class="more-menu">
    <button type="button" class="btn btn-secondary" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${id}">${MORE_ICON} ${escapeHtml(label)}</button>
    <div class="menu more-menu-list" id="${id}" role="menu" hidden>${itemsHtml}</div>
  </div>`;
}

// Alte Form: crumb = `<a href="#/tickets">Service Desk</a> / Arbeit` → crumbs (Label bleibt fertiges HTML).
function legacyCrumbs(html) {
  return String(html).split(" / ").map((seg) => {
    const m = /^<a href="([^"]*)">([\s\S]*)<\/a>$/.exec(seg.trim());
    return m ? { labelHtml: m[2], href: m[1].replace(/&amp;/g, "&") } : { labelHtml: seg.trim() };
  });
}
function crumbsHtml(crumbs) {
  const last = crumbs.length - 1;
  return `<nav class="page-crumbs" aria-label="Pfad">${crumbs.map((c, i) => {
    const label = c.labelHtml != null ? c.labelHtml : escapeHtml(c.label);
    if (c.href) return `<a href="${escapeHtml(c.href)}">${label}</a>`;
    return i === last ? `<span aria-current="page">${label}</span>` : `<span>${label}</span>`;
  }).join('<span aria-hidden="true">›</span>')}</nav>`;
}
function quickButtonsHtml(list) {
  return `<span class="page-quick no-print">${list.map((b) => `<button type="button" class="btn-icon" id="${b.id}" aria-label="${escapeHtml(b.label)}" title="${escapeHtml(b.label)}"${b.attrs ? ` ${b.attrs}` : ""}>${b.icon || ""}</button>`).join("")}</span>`;
}
function headTabsHtml(tabs) {
  return tabs.map((t) => `<a class="tab-btn${t.current ? " active" : ""}" href="${escapeHtml(t.href)}"${t.current ? ' aria-current="page"' : ""}>${escapeHtml(t.label)}${t.count != null && t.count !== "" ? ` <span class="tab-count">${escapeHtml(String(t.count))}</span>` : ""}</a>`).join("");
}
// Die Reiter stehen direkt nach dem Kopf (Geschwister, damit .page-head + .tabs greift); ohne Reiter ist der
// Container verborgen.
function setHeadTabs(tabs, label) {
  const el = document.getElementById("view-tabs");
  if (!el) return;
  const list = Array.isArray(tabs) ? tabs : [];
  el.hidden = !list.length;
  el.setAttribute("aria-label", label || "Reiter");
  el.innerHTML = headTabsHtml(list);
}

// Zahl der Kopfzeile „Heute geplant · Heute erfasst" (Module-Kopf): ist die Kopfzeile aktuell ein Modul-Kopf,
// zieht sie mit, sobald die Zahlen der Seitenleiste da sind oder sich ändern (Ereignis tickets:counts).
let moduleHeaderLive = false;

function setHeader(o = {}) {
  const head = document.getElementById("view-head");
  if (!head) return;
  const {
    crumb = null, crumbs = null, title = "", titleHtml = null, icon = "", stripe = "", fav = "", quick = null,
    intro = "", introHtml = "", after = "", status = null, related = "", primary = null, secondary = null, actions = null,
    menuHtml = null, menuLabel = "Aktionen", tabs = null, tabsLabel = "Reiter", docTitle = "",
  } = o;
  moduleHeaderLive = false;
  const trail = Array.isArray(crumbs) && crumbs.length ? crumbs : crumb ? legacyCrumbs(crumb) : [];
  const introParts = [intro ? escapeHtml(intro) : "", introHtml, after].filter(Boolean).join(" ");
  const stripeClass = /^st-(ok|warn|crit|off|none)$/.test(stripe) ? ` has-stripe ${stripe}` : "";
  const buttons = [
    ...(Array.isArray(actions) ? actions.map((a) => headerButtonHtml(a, "btn-secondary")) : []),
    headerButtonHtml(secondary, "btn-secondary"),
    headerButtonHtml(primary, "btn-primary"),
    menuHtml ? moreMenuHtml(menuHtml, { label: menuLabel }) : "",
  ].filter(Boolean).join("");
  head.innerHTML = `
    ${trail.length ? crumbsHtml(trail) : ""}
    <div class="page-title-row">
      <div class="page-title${stripeClass}">
        ${icon ? `<span class="page-icon">${icon}</span>` : ""}
        <div>
          <div class="page-title-line">
            <h1>${titleHtml || escapeHtml(title)}</h1>${fav ? `<button type="button" class="fav-star" data-fav="${escapeHtml(fav)}" aria-pressed="false" title="Zu Favoriten" aria-label="Favorit"></button>` : ""}${Array.isArray(quick) && quick.length ? quickButtonsHtml(quick) : ""}
          </div>
          ${introParts ? `<p class="page-intro">${introParts}</p>` : ""}
          ${Array.isArray(status) ? `<p class="page-status" id="hdr-status"${status.length ? "" : " hidden"}>${status.map((s) => (s && typeof s === "object" ? `<span class="${s.cls}">${s.html}</span>` : `<span>${s}</span>`)).join("")}</p>` : ""}
          ${related ? `<div class="page-related no-print">${related}</div>` : ""}
        </div>
      </div>
      ${buttons ? `<div class="page-actions no-print">${buttons}</div>` : ""}
    </div>`;
  setHeadTabs(tabs, tabsLabel);
  // Marke am Ende, wie know/handbuch.js es vormacht -- nicht hart codiert (window.stack.name).
  const brand = (window.stack && window.stack.name) || "";
  const docName = docTitle || title;
  document.title = [docName && docName !== APP_TITLE ? docName : null, APP_TITLE, brand].filter(Boolean).join(" · ");
}

// Darf die Person die Seite öffnen? (PAGES[key].perm; nur zum Ausblenden — entscheiden tut der Server.)
function pageAllowed(key) {
  return !!PAGES[key] && (!PAGES[key].perm || can(PAGES[key].perm));
}
const SERVICE_DESK_CRUMB = { label: "Service Desk", href: "#/tickets" };

// Name des Umfangs (Titel der Liste, Pfad der Akte). Die Ansichten-Namen liefert saved-views.js.
function viewLabelOf(viewKey) {
  try {
    const list = typeof sidebarViewItems === "function" ? sidebarViewItems() : [];
    const hit = list.find((v) => new URLSearchParams(String(v.href || "").split("?")[1] || "").get("view") === viewKey);
    if (hit) return hit.label;
    const all = [...(typeof ownViews === "function" ? ownViews() : []), ...(typeof builtinViews === "function" ? builtinViews() : [])];
    const v = all.find((x) => x.key === viewKey);
    return v ? v.name : "";
  } catch { return ""; }
}
function scopeInfoOf(query) {
  return window.ticketsWorkShell.scopeInfo(query, {
    today: todayIso(),
    viewLabel: viewLabelOf,
    nameOf: (username) => { const u = usersCache.find((x) => x.username === username); return u ? (u.name || u.username) : ""; },
  });
}
// Der Umfang der zuletzt geöffneten Liste als Pfadglied: { label, href } — die Akte setzt damit ihren Pfad
// „Service Desk › ‹Umfang› › T-…“; ohne vorherige Liste „Alle Tickets“.
function listScopeCrumb() {
  // Gleiche Quelle wie die Leiste (work-shell-map.js activeNav): ohne vorherige Liste DEFAULT_LIST_HASH.
  const hash = lastListHash || window.ticketsWorkShell.DEFAULT_LIST_HASH;
  const info = scopeInfoOf(hash.split("?")[1] || "");
  return { label: info.label, href: hash };
}

// Kennzahlen der Statuszeile: dieselben Ziele wie die früheren Kacheln (Heute geplant → Planung, Heute erfasst →
// die Liste mit den Tickets, auf die ich heute Zeit gebucht habe). Quelle: die Zahlen der Seitenleiste
// (work-shell-ui.js, window.ticketsCounts) — eine Anfrage für beide.
function moduleStatusParts() {
  const c = window.ticketsCounts && window.ticketsCounts.get();
  if (!c || !Number.isFinite(Number(c.todayPlannedCount))) return [];
  return [
    `<a class="hit-area" href="#/planung?umfang=alle">Heute geplant <b>${Number(c.todayPlannedCount)}</b></a>`,
    `<a class="hit-area" href="#/tickets?umfang=alle&timeDay=${encodeURIComponent(c.today || todayIso())}&timeAuthor=me">Heute erfasst <b>${fmtHm(c.todayMinutes)} h</b></a>`,
  ];
}
function refreshModuleStatus() {
  if (!moduleHeaderLive) return;
  const el = document.getElementById("hdr-status");
  if (!el) return;
  const parts = moduleStatusParts();
  el.innerHTML = parts.map((s) => `<span>${s}</span>`).join("");
  el.hidden = !parts.length;
}
document.addEventListener("tickets:counts", refreshModuleStatus);

// Kopf der Arbeitsansichten (Liste, Board, Planung): Titel = Umfang bzw. Ansicht, Pfad „Service Desk › Liste“,
// Statuszeile Heute geplant/erfasst, „Ticket anlegen“, Reiter Liste · Board · Planung (mit Query-Teil).
const TAB_WORD = { tickets: "Liste", board: "Board", planung: "Planung" };
function setModuleHeader() {
  const tab = DAILY_TABS.includes(activeTab) ? activeTab : "tickets";
  const info = scopeInfoOf(currentQuery);
  setHeader({
    crumbs: [SERVICE_DESK_CRUMB, { label: TAB_WORD[tab] }],
    title: info.label,
    // Board und Planung im Tab-Titel nennen („Board · Alle Tickets · Service Desk"); die Liste bleibt beim Umfang.
    docTitle: tab === "tickets" ? "" : `${TAB_WORD[tab]} · ${info.label}`,
    status: moduleStatusParts(),
    primary: can("tickets.anlegen") ? { id: "hdr-new-ticket", label: "Ticket anlegen", icon: PLUS_ICON } : null,
    tabs: window.ticketsWorkShell.listTabs(tab, currentQuery),
    tabsLabel: "Ansicht",
  });
  moduleHeaderLive = true;
  document.getElementById("hdr-new-ticket")?.addEventListener("click", () => openTicketDialog());
}

// Reiter der Auswertung (Abrechnung · Leistungsnachweis · Berichte · Monatsberichte, je nach Recht); billing.js
// übernimmt sie in seinen Kopf.
function evalHeaderTabs(activeKey) {
  return window.ticketsWorkShell.evalTabs(activeKey, PAGES, pageAllowed);
}
// Einstellungen: die Unterseiten eines Bereichs als Pillen (.tabs.is-pills) zwischen Kopf und Inhalt; ohne
// activeKey (alle anderen Seiten) oder mit nur einer Unterseite wird die Zeile weggenommen.
function setSettingsSub(activeKey) {
  const nav = document.getElementById("settings-sub");
  if (!nav) return;
  const list = activeKey ? window.ticketsWorkShell.settingsSubTabs(activeKey, pageAllowed, (k) => PAGES[k].title) : [];
  nav.hidden = !list.length;
  nav.innerHTML = headTabsHtml(list);
  const loc = activeKey && window.ticketsWorkShell.settingsLocation(activeKey);
  nav.setAttribute("aria-label", loc ? `${loc.area.title}: Bereich wählen` : "Bereich");
}
// Erste erlaubte Einstellungsseite (Ziel des Pfadglieds „Einstellungen“).
function settingsHomeHref() {
  const key = window.ticketsWorkShell.SETTINGS_KEYS.find(pageAllowed);
  return key ? window.ticketsWorkShell.settingsHref(key) : "#/tickets";
}

// Kopf einer Seite außer Liste/Board/Planung. Auswertung: ein Kopf „Auswertung“ mit den Reitern; Einstellungen:
// Pfad „Service Desk › Einstellungen › Seite“ (und die .side-nav links); sonst „Service Desk › Seite“.
function setPageHeader(key, { primary = null, secondary = null } = {}) {
  const page = PAGES[key];
  const M = window.ticketsWorkShell;
  if (M.isEvalPage(key)) {
    setHeader({ crumbs: [SERVICE_DESK_CRUMB, { label: "Auswertung" }], title: "Auswertung", docTitle: page.title, primary, secondary, tabs: evalHeaderTabs(key), tabsLabel: "Auswertung" });
    setSettingsSub(null);
  } else if (M.isSettingsPage(key)) {
    // Ein Bereich = ein Kopf: H1 ist der Name des Bereichs (wie sein Reiter), die Einleitung gehört zur Unterseite.
    const loc = M.settingsLocation(key);
    setHeader({
      crumbs: [SERVICE_DESK_CRUMB, { label: "Einstellungen", href: settingsHomeHref() }, { label: loc.area.title }],
      title: loc.area.title, intro: loc.tab.intro, primary, secondary,
      tabs: M.settingsAreaTabs(key, pageAllowed), tabsLabel: "Einstellungen",
      docTitle: loc.area.tabs.length > 1 ? `${loc.area.title} · ${page.title}` : loc.area.title,
    });
    setSettingsSub(key);
  } else {
    setHeader({ crumbs: [SERVICE_DESK_CRUMB, { label: page.title }], title: page.title, intro: page.intro || "", primary, secondary });
    setSettingsSub(null);
  }
}

// Wer einen Kunden öffnet (Ticketliste mit Kundenfilter, Ticketakte), meldet ihn an die Shell.
// Seit 2026-09-23 setzt das den Kundenchip nicht mehr von selbst (er bleibt leer, bis jemand einen
// Kunden wählt); ist schon einer gewählt, folgt der Chip, damit er keinen anderen Kunden als die
// Seite zeigt. Nur mit zentraler Kennung.
function syncShellCustomer(customer) {
  if (!customer || !customer.centralId || !window.stackShell || typeof window.stackShell.followCustomer !== "function") return;
  window.stackShell.followCustomer({ id: customer.centralId, name: customer.name || "", number: customer.number || "" });
}

// Zuletzt geöffnete Liste (Liste, Board oder Planung samt Filter) — dorthin führt das Abschließen
// eines Tickets zurück (Nutzerwunsch 2026-09-29).
let lastListHash = "";
function backToList() {
  navigate(lastListHash || "#/tickets");
}
// Vorschlagsliste der Kategorien für <datalist>: jeder Name genau einmal (ohne Groß-/Kleinschreibung),
// egal wie oft die Antwort ihn liefert (Regressionslauf 2026-09-30, F6).
function categoryOptionsHtml() {
  const seen = new Set();
  return (meta.categories || []).filter((c) => {
    const k = String(c).trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  }).map((c) => `<option value="${escapeHtml(c)}"></option>`).join("");
}
let renderedHash = null;
function showLoadingState() {
  view.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Lädt Service-Desk-Ansicht …</span><div class="skeleton-block"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
}
async function render() {
  // Kein Datenverlust beim Seitenwechsel (Nutzerwunsch 2026-09-29): Ausstehendes aus Feldern der
  // bisherigen Ansicht erst speichern, bevor sie ersetzt wird (public/autosave.js). Ließ sich etwas
  // nicht speichern (ungültiger Stand, Serverfehler), wird gefragt; bei „Bleiben" bleibt die alte
  // Ansicht samt Adresse stehen (replaceState löst kein hashchange aus).
  const unsaved = await flushAllAutosaves();
  if (unsaved.length) {
    const why = autosaveFailureReason(unsaved);
    const leave = await window.stackDialog.confirm(`${why ? `Nicht gespeichert: ${why} ` : "Es gibt Änderungen, die nicht gespeichert werden konnten. "}Trotzdem wechseln und sie verwerfen?`, { title: "Nicht gespeichert", confirmLabel: "Verwerfen und wechseln" });
    if (!leave) {
      if (renderedHash !== null && location.hash !== renderedHash) history.replaceState(null, "", renderedHash || "#");
      return;
    }
    discardAutosaves(unsaved);
  }
  renderedHash = location.hash;
  // Der Wartungskalender ist keine eigene Seite mehr (Task 11, Entscheidung Spec 2026-09-28 #2) —
  // die Planung zeigt dieselben Wartungen als zuschaltbare Ebene. "kalender" steht nicht mehr in
  // TABS, darum vor parseHash() prüfen (sonst ginge die Zielseite in der "tickets"-Ausweichadresse
  // unter) und Query wie den alten "customer="-Parameter mitnehmen.
  if (/^#\/?kalender(\?|$)/.test(location.hash)) {
    const qp = new URLSearchParams(location.hash.split("?")[1] || "");
    qp.set("wartungen", "1");
    history.replaceState(null, "", `#/planung?${qp}`);
    return render();
  }
  // Frühere Einstellungsadressen (#/admin, #/telefonie, #/wartungsplaene?plan=3 …) führen auf die neue Adresse.
  const movedTo = window.ticketsWorkShell.legacyRedirect(location.hash);
  if (movedTo) {
    history.replaceState(null, "", movedTo);
    return render();
  }
  const parsed = parseHash();
  // RA-01: unbekannte Adresse — Hinweis und Rückfall auf die Liste (location.replace, der hashchange zeichnet sie).
  if (parsed.unknown && window.stackShell && window.stackShell.unknownRoute) {
    window.stackShell.unknownRoute({ home: "#/tickets", render });
    return;
  }
  let tab = PAGE_ALIASES[parsed.tab] || parsed.tab;
  // Ein Bereich der Einstellungen (#/eingang[/telefonie]) zeigt die gewählte oder die erste erlaubte Unterseite.
  if (window.ticketsWorkShell.isSettingsArea(tab)) tab = window.ticketsWorkShell.resolveSettingsPage(tab, parsed.sub, pageAllowed);
  const { id, query } = parsed;
  activeTab = tab;
  activeTicketId = tab === "tickets" ? id : null;

  // Navigation Welle 3: Start = Liste, Vorgabe „mir". Alte Adressen laufen billig auf den
  // Umfang-Umschalter um statt auf eine Fehlerseite (Review Focus 5, Spec Abschnitt Tickets):
  // "?view=mine"/"?view=unassigned" gibt es als eingebaute Ansicht nicht mehr, und ein wirklich
  // leerer Aufruf von "#/tickets" bekommt seinen Umfang explizit in die Adresse geschrieben.
  // Gilt ebenso für Board und Planung (Fix-Runde nach dem Review): Kopf und Leiste benennen den Umfang aus der
  // Adresse, Board und Planung lesen ihn ebenfalls von dort (currentUmfang) — ohne ausdrücklichen Umfang hieße der
  // Kopf „Mir zugewiesen“, die Planung zeigte aber die zuletzt gemerkte Personenauswahl.
  if ((tab === "tickets" && !activeTicketId) || tab === "board" || tab === "planung") {
    const qp = new URLSearchParams(query || "");
    let legacy = null;
    const umfangRaw = (qp.get("umfang") || "").trim();
    if (qp.get("view") === "mine") { qp.delete("view"); qp.set("umfang", "mir"); legacy = qp; }
    else if (qp.get("view") === "unassigned") { qp.delete("view"); qp.set("umfang", "alle"); qp.set("unassigned", "1"); legacy = qp; }
    else if (!query) { legacy = new URLSearchParams({ umfang: "mir" }); }
    // Fix-Runde 1, M-1: ein unbekannter Wert filtert über scopeFilter() zwar wie „mir", ohne
    // Normalisierung stünde dabei aber kein Knopf im Umschalter gedrückt.
    else if (umfangRaw && !["mir", "gruppen", "alle"].includes(umfangRaw)) { qp.set("umfang", "mir"); legacy = qp; }
    // Fix-Runde 1, I-1: eine Adresse ganz ohne eigenen Zuständigkeits-Parameter (Kunden-Cockpit
    // „#/tickets?customer=5" aus customers/doku, o. Ä.) erbte sonst still den zuletzt gespeicherten
    // Umfang aus LIST_PREFS_KEY (localStorage) — der Umschalter zeigte dann keinen Knopf gedrückt,
    // obwohl heimlich „Mir zugewiesen" griff. „Alle" ausdrücklich in die Adresse schreiben: der
    // Kundenkontext will alle Tickets des Kunden zeigen, nicht nur die eigenen.
    else if (!umfangRaw && !qp.get("view") && !qp.get("sla") && !qp.get("assignee") && qp.get("unassigned") !== "1" && !qp.get("timeDay")) { qp.set("umfang", "alle"); legacy = qp; }
    if (legacy) {
      history.replaceState(null, "", `#/${tab}${legacy.toString() ? `?${legacy}` : ""}`);
      return render();
    }
  }

  // Erstladen: auf den Kunden der Shell warten, bevor eine Ansicht lädt, die ihn nutzt (die Shell holt ihn aus
  // /api/console/nav). Danach ist die Zusage sofort erfüllt. onShellCustomer() übernimmt den Kunden in dieser Phase nur
  // in die Filter und lässt das Rendern diesem Aufruf.
  const hashAtStart = renderedHash;
  if (!shellCustomerSettled && ((tab === "tickets" && !activeTicketId) || tab === "board" || tab === "planung" || tab === "contracts")) {
    showLoadingState();
    await shellCustomerPromise;
    if (renderedHash !== hashAtStart) return; // inzwischen eine andere Adresse
  }
  const rawCustomer = customerParamRaw(query);
  if (rawCustomer) {
    const localId = await resolveCustomerParam(rawCustomer);
    contextCustomerId = localId ? String(localId) : "";
    if ((tab === "tickets" && !activeTicketId) || tab === "board") ticketFilter = { ...EMPTY_FILTER, ...listPrefsOf(ticketFilter), customerId: localId };
    else if (tab === "contracts") {
      contractFilter = { customerId: localId };
      // Einrichtung in der Kundenakte (Paket P13): `vorlage=standard` öffnet „Vertrag anlegen“
      // vorbefüllt (Kunde, Bezeichnung „Standard“); gespeichert wird erst mit Klick.
      if (localId && new URLSearchParams(query || "").get("vorlage") === "standard") contractPrefill = { customerId: String(localId), name: "Standard" };
    }
    else if (tab === "report") reportState = { ...reportState, customerId: localId };
  }
  renderResolvedCustomer = true;
  settleCustomerContext();
  // Offboarding (doku, Paket rmm-p1-offboarding): #/tickets?assignee=<Anmeldename> zeigt die
  // Tickets eines Technikers — von dort aus per Sammelaktion umhängen.
  const assigneeParam = tab === "tickets" && !activeTicketId && query ? new URLSearchParams(query).get("assignee") : "";
  // Seit dem Umbau (Review 2026-10-01, Befund 4) immer die aktiven Tickets der Person — nicht der zuletzt
  // gemerkte Status; „Zurücksetzen" führt genau auf diese Menge zurück (scopeBaseFilter), Kopf und Liste
  // bleiben „Tickets von …". Alle Status über das Segment „Alle".
  if (assigneeParam) {
    ticketFilter = { ...EMPTY_FILTER, ...listPrefsOf(ticketFilter), customerId: ticketFilter.customerId || "", status: "open", assignee: assigneeParam.slice(0, 150) };
  }
  // Design-Runde 3 + Navigation Welle 3: #/tickets?umfang=<mir|gruppen|alle> (Umfang-Umschalter,
  // Vorgabe „mir"), ?sla=<gefaehrdet|gerissen|bald> (Kennzahl „SLA gerissen"), ?unassigned=1
  // (Kennzahl „Nicht zugewiesen") und ?view=<Schlüssel einer eingebauten Ansicht>. Liste · Board ·
  // Planung sind Ansichten derselben Auswahl (Spec Abschnitt Tickets) — beim Wechsel (Segment
  // „Ansicht") nimmt navigate() denselben Query-Teil mit, darum gilt das hier für alle drei Reiter.
  const scopedTab = (tab === "tickets" || tab === "board" || tab === "planung") && !activeTicketId;
  if (scopedTab) lastListHash = location.hash || "#/tickets";
  // Gleicher Umfang wie zuletzt (Reiter Liste ↔ Board, zurück aus der Akte): Priorität, Tag und Suche bleiben stehen —
  // Board und Liste teilen ihre Filter (TK-03); erst ein anderer Umfang führt auf dessen Grundstand zurück.
  const sameScope = scopedTab && (query || "") === (currentQuery || "");
  currentQuery = scopedTab ? query || "" : currentQuery;
  currentUmfang = scopedTab ? (new URLSearchParams(query || "").get("umfang") || "").trim() || null : null;
  // Nennt die Adresse eine Ansicht, erst die Ansichten laden (saved-views.js) — so gilt ihr Filter in Liste,
  // Board und Planung gleich, und der Kopf trägt ihren Namen (Review 2026-10-01, Befunde 1 und 3).
  if (scopedTab) await loadViewsForQuery(query);
  const rawListHashFilter = scopedTab && query ? hashListFilter(query, builtinViews(), me) : null;
  // „Meine Gruppen" ohne Mitgliedschaft: kein sinnloser Team-Filter, sondern ein Hinweis mit Link zur
  // Gruppenpflege statt einer leeren Liste ohne Erklärung (Review Focus 4) — renderTickets()/
  // renderBoard()/renderPlanning() prüfen dieses Feld VOR dem API-Aufruf.
  scopeNoTeams = !!(rawListHashFilter && rawListHashFilter.noTeams);
  const listHashFilter = rawListHashFilter && !scopeNoTeams ? rawListHashFilter : (rawListHashFilter ? { status: rawListHashFilter.status } : null);
  if (listHashFilter) {
    // Wie bei assignee=: gespeicherte Listen-Einstellungen (Sortierung) bleiben. Zuständigkeit und
    // Status legt dagegen allein die Adresse fest — die Kachel „SLA gefährdet" verspricht alle
    // gefährdeten Tickets, nicht nur die der zuletzt gewählten Person.
    const prefs = listPrefsOf(ticketFilter);
    for (const k of ["assignee", "teamId", "unassigned", "status"]) prefs[k] = EMPTY_FILTER[k];
    const kept = sameScope ? { priority: ticketFilter.priority || "", tagId: ticketFilter.tagId || "", q: ticketFilter.q || "" } : {};
    ticketFilter = { ...EMPTY_FILTER, ...prefs, customerId: ticketFilter.customerId || "", ...kept, ...listHashFilter };
    resolvePendingOwnView(listHashFilter);
  }

  // Ein offener Dialog gehört zur vorigen Ansicht — beim Wechsel (auch per Zurück-Taste) schließen.
  closeAllDialogs();
  if (window.stackMoreMenu) window.stackMoreMenu.close();
  // Die Einstellungs-Unternavigation gehört nur den Einstellungsseiten (setPageHeader setzt sie dort neu).
  if (!(PAGES[tab] && window.ticketsWorkShell.isSettingsPage(tab))) setSettingsSub(null);
  showLoadingState();
  try {
    if (tab === "new") { setModuleHeader(); await renderNewTicketRoute(query); }
    else if (tab === "zeit") { await renderZeitRoute(query); }
    else if (tab === "tickets" && activeTicketId) {
      // Vor dem await übernehmen und sofort zurücksetzen (Review-Nachbesserung): render() ist
      // re-entrant (hashchange kann mitten in einem laufenden renderTicketDetail() erneut feuern,
      // z. B. schnelles Weiterklicken) — ein Zwischenstand in der Modulvariable, der erst NACH dem
      // await gelesen und gelöscht wird, könnte von einem zweiten Durchlauf für ein anderes Ticket
      // überschrieben oder doppelt ausgelöst werden.
      const openActivityAfterLoad = pendingActivityOpen;
      pendingActivityOpen = false;
      const shown = await renderTicketDetail(activeTicketId);
      // „Zeit erfassen" mit ?ticket= (siehe renderZeitRoute): der Umweg über #/tickets/<id> ist
      // schon fertig, jetzt derselbe Klick wie auf den Kopf-Knopf „Tätigkeit erfassen" — keine
      // eigene Dialoglogik, nur der vorhandene Knopf wird ausgelöst. Nicht, wenn inzwischen eine
      // andere Akte gilt (renderTicketDetail meldet false).
      if (openActivityAfterLoad && shown !== false) document.getElementById("hdr-activity")?.click();
    }
    else if (DAILY_TABS.includes(tab)) {
      setModuleHeader();
      if (tab === "tickets") await renderTickets();
      else if (tab === "board") await renderBoard();
      else await renderPlanning(); // planning.js
    } else if (PAGES[tab]) {
      if (PAGES[tab].perm && !can(PAGES[tab].perm)) {
        renderNoAccess(tab);
      } else await renderPage(tab, query);
    } else {
      // Unerreichbar, solange parseHash() jeden unbekannten Pfad auf "tickets" abbildet — als
      // Sicherheitsnetz trotzdem lieber die Liste als eine leere Seite.
      navigate("#/tickets");
    }
    restoreActivityFocus();
  } catch (err) {
    view.innerHTML = `<p class="field-error">Ansicht konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
  }
}

// Seiten aus dem Mehr-Menü. Die Hauptaktion der Seite steht im Kopf, nicht mehr in einer eigenen
// Werkzeugleiste darunter.
async function renderPage(tab, query) {
  const params = new URLSearchParams(query || "");
  if (tab === "projekte") {
    await renderProjectsPage(query); // projects.js, setzt den Kopf selbst
  } else if (tab === "abrechnung") {
    await renderBillingPage(query); // billing.js, setzt den Kopf selbst
  } else if (tab === "angebote") {
    await renderQuotesPage(query); // quotes.js, setzt den Kopf selbst
  } else if (tab === "report") {
    // Rechnungs-Export: war ein Punkt im Mehr-Menü (#/report?export=invoice) — jetzt ein Knopf im Kopf des
    // Leistungsnachweises, dieselbe Adresse.
    setPageHeader(tab, can("abrechnung.export") && can("preise.sehen") ? { secondary: { id: "hdr-invoice-export", label: "Rechnungs-Export (CSV)", icon: DOWNLOAD_ICON } } : {});
    document.getElementById("hdr-invoice-export")?.addEventListener("click", () => navigate("#/report?export=invoice"));
    await renderReport({ focusInvoice: params.get("export") === "invoice" });
  } else if (tab === "monatsbericht") {
    setPageHeader(tab);
    await renderMonatsbericht(await resolveCustomerParam(params.get("customer")));
  } else if (tab === "stats") {
    setPageHeader(tab);
    await renderStats();
  } else if (tab === "wiederkehrend") {
    setPageHeader(tab);
    await window.ticketsRecurrence.renderPage(query); // recurrences.js
  } else if (tab === "contracts") {
    setPageHeader(tab, can("vertraege.verwalten") ? { primary: { id: "hdr-new-contract", label: "Vertrag anlegen", icon: PLUS_ICON } } : {});
    document.getElementById("hdr-new-contract")?.addEventListener("click", () => openContractDialog(null));
    await renderContracts();
  } else if (tab === "customers") {
    setPageHeader(tab, can("kunden.verwalten") ? { primary: { id: "hdr-new-customer", label: "Kunde anlegen", icon: PLUS_ICON } } : {});
    document.getElementById("hdr-new-customer")?.addEventListener("click", () => openCustomerDialog(null));
    await renderCustomers();
  } else if (tab === "zeitarten") {
    setPageHeader(tab, can("stammdaten.verwalten") ? { primary: { id: "hdr-new-type", label: "Zeitart anlegen", icon: PLUS_ICON } } : {});
    document.getElementById("hdr-new-type")?.addEventListener("click", () => openActivityTypeDialog(null));
    await renderActivityTypesPage();
  } else if (tab === "artikel") {
    setPageHeader(tab, can("stammdaten.verwalten") && can("preise.sehen") ? { primary: { id: "hdr-new-article", label: "Artikel anlegen", icon: PLUS_ICON } } : {});
    document.getElementById("hdr-new-article")?.addEventListener("click", () => openArticleDialog(null));
    await renderArticlesPage(); // articles.js
  } else if (tab === "besuche") {
    await renderBesuche(query); // ortung.js, setzt den Kopf selbst
  } else if (tab === "papierkorb") {
    setPageHeader(tab);
    await renderTicketTrash();
  } else if (tab === "ortung") {
    setPageHeader(tab);
    await renderOrtungSettings(); // ortung.js
  } else if (tab === "telefonie") {
    setPageHeader(tab, { primary: { id: "hdr-new-3cx", label: "3CX-Anlage anlegen", icon: PLUS_ICON } });
    await renderTelefonie(); // threecx.js
  } else if (tab === "api") {
    setPageHeader(tab, { primary: { id: "hdr-new-api-key", label: "API-Schlüssel anlegen", icon: PLUS_ICON } });
    await renderApiPage(); // api-webhooks.js
  } else if (tab === "textvorlagen") {
    // Für alle Nutzer (persönliche Bausteine; Team-Bausteine nur mit „Stammdaten verwalten“, Rechte siehe lib/text-templates.js), deshalb nicht auf der Admin-Seite.
    setPageHeader(tab, { primary: { id: "hdr-new-text-tpl", label: "Textbaustein anlegen", icon: PLUS_ICON } });
    document.getElementById("hdr-new-text-tpl").addEventListener("click", () => openTextTemplateDialog(null));
    await renderTextTemplatesPage();
  } else if (tab === "automationen") {
    setPageHeader(tab, { primary: { id: "hdr-new-rule", label: "Regel anlegen", icon: PLUS_ICON } });
    document.getElementById("hdr-new-rule").addEventListener("click", () => openAutomationDialog(null));
    await renderAdmin(["aut"]);
  } else if (tab === "wartungsplaene") {
    setPageHeader(tab, { primary: { id: "hdr-new-plan", label: "Wiederkehrendes Ticket anlegen", icon: PLUS_ICON } });
    document.getElementById("hdr-new-plan").addEventListener("click", () => openRecurringDialog(null));
    await renderAdmin(["rec"]);
    // F5 (Fix-Runde): Klick auf eine Wartung in der Planung öffnet genau diesen Plan
    // (#/wartungsplaene?plan=<id>) — wie früher openPlanFromCalendar() auf der Kalenderseite.
    const planId = Number(params.get("plan"));
    if (Number.isInteger(planId) && planId > 0) {
      const list = await api("/api/recurring");
      const plan = list.recurring.find((p) => p.id === planId);
      if (plan) openRecurringDialog(plan);
    }
  } else if (tab === "kategorien") {
    setPageHeader(tab);
    await renderAdmin(["cat", "tag"]);
  } else if (tab === "teams") {
    setPageHeader(tab);
    await renderAdmin(["team"]);
  } else if (tab === "vorlagen") {
    setPageHeader(tab, { primary: { id: "hdr-new-template", label: "Vorlage anlegen", icon: PLUS_ICON } });
    document.getElementById("hdr-new-template").addEventListener("click", () => openTemplateDialog(null));
    await renderAdmin(["tpl"]);
  } else if (tab === "email") {
    // Postfächer und Routing-Regeln (public/mailboxes.js) stehen zwischen dem Konto und der Signatur.
    setPageHeader(tab, can("einstellungen.verwalten") ? { primary: { id: "hdr-new-mailbox", label: "Postfach anlegen", icon: PLUS_ICON } } : {});
    await renderAdmin(["mail", "sig"]);
    if (can("einstellungen.verwalten")) await renderMailboxes();
  } else {
    // sla, slacal, alarme, kundenantwort, berichtsversand, ki: je eine Karte, die frühere Sammelseite „Einstellungen“.
    const SECTION_OF = { sla: "sla", slacal: "slacal", alarme: "alerts", kundenantwort: "reopen", berichtsversand: "reportauto", ki: "ai" };
    setPageHeader(tab);
    await renderAdmin([SECTION_OF[tab]]);
  }
}

// `#/new?customer=<uuid|id>&title=<Text>&source=<monitoring|manual|…>&device=<g<id>|r<id>>`: öffnet
// das Anlegen-Formular mit vorbelegten Feldern. So verlinken Monitoring-Alarme, der Kundenchip und
// (Geräteakte, Paket T2 2026-09-24) doku's "Ticket anlegen" hierher, ohne dass eine andere App ein
// Ticket anlegen dürfte — angelegt wird erst nach Absenden des Formulars. `device` ist derselbe
// Geräteakte-Schlüssel wie überall (lib/doku-devices.js normalizeKey) und wird erst nach dem Laden
// der Gerätliste im Dialog aufgelöst (siehe openTicketDialog/loadDevices), nicht hier — die Liste
// hängt vom gewählten Kunden ab, den es an dieser Stelle noch nicht zwingend als lokale ID gibt.
async function renderNewTicketRoute(query) {
  const params = new URLSearchParams(query || "");
  // Ohne das Recht „Tickets anlegen“ gibt es keinen Dialog, der beim Absenden nur scheitern würde:
  // stattdessen die Liste (des Kunden) mit einem Hinweis (Regressionslauf 2026-09-30, F3).
  if (!can("tickets.anlegen")) {
    const denied = await resolveCustomerParam(customerParamRaw(query));
    activeTab = "tickets";
    if (denied) ticketFilter = { ...EMPTY_FILTER, ...listPrefsOf(ticketFilter), customerId: denied };
    await renderTickets();
    history.replaceState(null, "", `#/tickets${denied ? `?customer=${encodeURIComponent(customerParamRaw(query))}` : ""}`);
    window.stackDialog.notice("Dir fehlt das Recht „Tickets anlegen“. Die Ticketliste ist geöffnet.");
    return;
  }
  const customerId = await resolveCustomerParam(customerParamRaw(query));
  const prefill = {
    customerId,
    title: (params.get("title") || "").slice(0, 200),
    source: (params.get("source") || "").slice(0, 40),
    reporterName: (params.get("reporter") || "").slice(0, 200),
    reporterEmail: (params.get("reporterEmail") || "").slice(0, 254),
    deviceKey: (params.get("device") || "").trim().slice(0, 40),
  };
  // Übergabe aus dem Assistenten (Paket P5, shared/handoff.js): Beschreibung und Herkunft. Betreff,
  // Kunde und Gerät stehen oben schon; gespeichert wird erst mit dem Klick im Dialog.
  const handoff = window.stackHandoff && window.stackHandoffPrefill
    ? window.stackHandoffPrefill.fromHandoff(window.stackHandoff.read("?" + (query || ""), ""))
    : null;
  if (handoff) {
    prefill.description = handoff.description;
    prefill.handoffFrom = handoff.from;
  }
  // Die Liste darunter ist die Ansicht, zu der der Dialog gehört — und die bleibt, wenn er
  // abgebrochen wird. Die Adresse wird dabei auf #/tickets gesetzt, damit ein Neuladen nicht
  // erneut den Dialog öffnet.
  activeTab = "tickets";
  if (customerId) ticketFilter = { ...EMPTY_FILTER, ...listPrefsOf(ticketFilter), customerId };
  await renderTickets();
  history.replaceState(null, "", `#/tickets${customerId ? `?customer=${encodeURIComponent(customerParamRaw(query))}` : ""}`);
  openTicketDialog(null, null, prefill);
}

// Ein Anhang in einer Liste: Name, Größe, Herkunft, Download; Löschen nur für den Ersteller
// oder einen Administrator.
// `withPortalToggle`: nur für die Anhänge direkt am Ticket (nicht an einem Kommentar) gesetzt --
// dort ist "intern" die Vorgabe und ein Techniker kann einen Anhang gezielt für den Kunden im
// Kundenportal freigeben (Kundenportal Schritt 3). Anhänge an einem Kommentar tragen ihren
// Sichtbarkeitsstatus schon aus der Anlage (öffentlicher Kommentar ⇒ öffentlich) und zeigen den
// Schalter deshalb nicht.
function attachmentItemHtml(a, withPortalToggle) {
  const mayDelete = a.uploadedBy === me.username || can("tickets.anhaenge-fremde");
  return `<li class="file-item">
    <a href="${a.url}" download>${CLIP_ICON} ${escapeHtml(a.filename)}</a>
    <span class="muted">${fmtBytes(a.size)}${a.uploadedByName ? ` · ${escapeHtml(a.uploadedByName)}` : " · per E-Mail"} · ${fmtDate(a.createdAt)}</span>
    ${a.warnBeforeOpen ? `<span class="badge st-warn no-print">! vom Kunden hochgeladen — vor dem Öffnen prüfen</span>` : ""}
    ${withPortalToggle ? `<span class="badge ${a.public ? "st-ok" : ""} no-print">${a.public ? "✓ für Kunden sichtbar" : "– intern"}</span>
    <button type="button" class="btn btn-ghost btn-sm attach-portal-toggle no-print" data-id="${a.id}" data-public="${a.public ? 1 : 0}">${a.public ? "Intern machen" : "Für Kunden freigeben"}</button>` : ""}
    ${mayDelete ? `<button type="button" class="btn-icon attach-del no-print" data-id="${a.id}" title="Anhang löschen" aria-label="Anhang „${escapeHtml(a.filename)}“ löschen">${TRASH_ICON}</button>` : ""}
  </li>`;
}
// Drop-Zone (.drop-zone aus tokens.css) um ein verstecktes Dateifeld: Ziehen setzt .drag-over, die gewählten
// Dateien stehen darunter als .file-queue (Name und Größe, eine Zeile je Datei).
function wireFileDrop(input, list) {
  const zone = input && input.closest(".drop-zone");
  if (!zone || !list) return;
  const paint = () => {
    list.textContent = "";
    for (const f of Array.from(input.files || [])) {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.className = "file-queue-name";
      name.textContent = f.name;
      const size = document.createElement("span");
      size.className = "file-queue-size";
      size.textContent = fmtBytes(f.size);
      li.append(name, size);
      list.appendChild(li);
    }
  };
  input.addEventListener("change", paint);
  zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("drag-over"); });
  zone.addEventListener("dragleave", () => zone.classList.remove("drag-over"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("drag-over");
    if (e.dataTransfer && e.dataTransfer.files.length) {
      input.files = e.dataTransfer.files;
      paint();
    }
  });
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
function wireAttachmentPortalToggles(scope, onDone, onError) {
  scope.querySelectorAll(".attach-portal-toggle").forEach((b) => b.addEventListener("click", async () => {
    try {
      await api(`/api/attachments/${b.dataset.id}`, { method: "PATCH", body: { public: b.dataset.public !== "1" } });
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
  // Zeit seit Design-Runde 2 standardmäßig aus (über „Spalten und Dichte" zuschaltbar): mit ihr passte
  // die Liste bei 1280 px nur in der kompakten Dichte ohne waagerechtes Scrollen.
  { key: "time", label: "Zeit", off: true },
  { key: "category", label: "Kategorie", off: true },
  { key: "source", label: "Quelle", off: true },
  { key: "updated", label: "Aktualisiert" },
];
// Zwischen 640 und 1480 px (siehe tokens.css .col-mid): weniger wichtige Spalten aus, damit die
// Liste in der Voreinstellung ohne waagerechtes Scrollen passt — Zuständig/SLA-Rest/Aktualisiert
// bleiben über die Spaltenauswahl bzw. in der Akte selbst einsehbar (Design-Runde „Einheitlich"
// 2026-09-28). Gilt nur, solange niemand in „Spalten und Dichte" war (tablePrefs.customized):
// wer die Spaltenwahl einmal ausdrücklich gespeichert hat, wollte alle dort angehakten Spalten
// sehen — die Liste darf ihm dann keine davon mehr wegnehmen (Nachbesserung e1-fix).
const MID_HIDE = new Set(["assignee", "sla", "updated"]);
const TABLE_PREFS_KEY = "tickets.table";
// Spaltenwahl je Benutzer (Umbau Arbeitsansichten 2026-09-30): serverseitig über
// /api/me/prefs/ticket-table-columns (Paket R, Migration 46), damit sie auf jedem Gerät gilt. Kennt
// der Server die Adresse nicht (404, älterer Stand) oder ist er nicht erreichbar, bleibt es still
// bei der Speicherung in diesem Browser. localStorage läuft immer mit — als Rückfall und damit die
// Liste beim nächsten Laden sofort mit der richtigen Spaltenwahl steht. Ein blockierter oder
// geleerter Speicher darf die Liste nie zerlegen.
// Dichte stand hier früher als eigener Schalter (`compact`), doppelt zum globalen „Kompakte
// Tabellen" im Kontomenü (window.stackDensity, html[data-density="compact"] in tokens.css) — zwei
// Schalter für dieselbe Sache (Nachbesserung d2-fix). Die Ticketliste folgt jetzt nur noch dem
// globalen Schalter, ganz ohne eigene Zeile in den Prefs.
const TABLE_PREFS_SERVER_KEY = "ticket-table-columns";
function defaultTablePrefs() {
  return { columns: TICKET_COLUMNS.filter((c) => !c.off).map((c) => c.key), customized: false };
}
// Gespeicherten Wert ({ columns, known }) prüfen; null, wenn er nicht taugt.
function parseTablePrefs(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.columns)) return null;
  const known = TICKET_COLUMNS.map((c) => c.key);
  let columns = raw.columns.filter((k) => known.includes(k));
  // Spalten, die es beim Speichern noch nicht gab, erscheinen mit ihrer Voreinstellung — sonst
  // sähe, wer die Spalten einmal angepasst hat, eine neue Spalte nie.
  const seen = Array.isArray(raw.known) ? raw.known : known.filter((k) => k !== "time");
  for (const c of TICKET_COLUMNS) if (!c.off && !seen.includes(c.key) && !columns.includes(c.key)) columns = [...columns, c.key];
  return { columns: [...new Set(columns.length ? columns : defaultTablePrefs().columns)], customized: true };
}
function tablePrefsValue(prefs) {
  return { columns: prefs.columns, known: TICKET_COLUMNS.map((c) => c.key) };
}
// Im Browser je Anmeldenamen (Review 2026-10-01, Befund 9): mit einem gemeinsamen Schlüssel übernahm ein
// zweites Konto im selben Browser die Wahl des ersten und lud sie als seine eigene auf den Server. Den
// früheren gemeinsamen Schlüssel liest nur noch das erste Konto als Anzeige (`legacy`), er wird nie
// hochgeladen und danach entfernt.
function tablePrefsStoreKey() {
  return me && me.username ? `${TABLE_PREFS_KEY}:${me.username}` : "";
}
function loadTablePrefs() {
  try {
    const own = tablePrefsStoreKey();
    const mine = own ? parseTablePrefs(JSON.parse(localStorage.getItem(own) || "null")) : null;
    if (mine) return mine;
    const legacy = parseTablePrefs(JSON.parse(localStorage.getItem(TABLE_PREFS_KEY) || "null"));
    return legacy ? { ...legacy, legacy: true } : defaultTablePrefs();
  } catch {
    return defaultTablePrefs();
  }
}
function storeTablePrefsLocally(prefs) {
  const key = tablePrefsStoreKey();
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify(tablePrefsValue(prefs)));
    localStorage.removeItem(TABLE_PREFS_KEY);
  } catch {
    /* privates Fenster o. Ä. — die Wahl gilt dann nur für diese Sitzung */
  }
}
// Zustand der Serverspeicherung: null = noch nicht gefragt, "ok", "off" (Rückfall localStorage).
let tablePrefsServer = null;
function saveTablePrefs(prefs) {
  storeTablePrefsLocally(prefs);
  if (tablePrefsServer === "ok") {
    api(`/api/me/prefs/${TABLE_PREFS_SERVER_KEY}`, { method: "PUT", body: { value: tablePrefsValue(prefs) } }).catch(() => { tablePrefsServer = "off"; });
  }
}
// Einmal je Sitzung vor der ersten Liste: Stand vom Server holen. Hat der Server noch nichts, aber
// dieser Browser schon eine eigene Wahl, wandert sie einmal auf den Server (sonst ginge sie beim
// ersten Gerätewechsel verloren).
async function syncTablePrefsFromServer() {
  if (tablePrefsServer) return;
  // Jetzt ist der Anmeldename bekannt (beim Laden der Datei noch nicht): die eigene Wahl dieses Browsers.
  tablePrefs = loadTablePrefs();
  try {
    const r = await api(`/api/me/prefs/${TABLE_PREFS_SERVER_KEY}`);
    tablePrefsServer = "ok";
    const fromServer = parseTablePrefs(r && r.value);
    if (fromServer) {
      tablePrefs = fromServer;
      storeTablePrefsLocally(fromServer);
    } else if (tablePrefs.customized && !tablePrefs.legacy) {
      saveTablePrefs(tablePrefs);
    } else if (tablePrefs.legacy) {
      storeTablePrefsLocally(tablePrefs);
    }
  } catch {
    tablePrefsServer = "off";
    if (tablePrefs.legacy) storeTablePrefsLocally(tablePrefs);
  }
}
let tablePrefs = loadTablePrefs();
// Nur solange tablePrefs.customized false ist (siehe MID_HIDE-Kommentar oben) blendet die Liste
// zwischen 640 und 1480 px etwas aus.
function isMidHide(key) {
  return !tablePrefs.customized && MID_HIDE.has(key);
}

// Handy-Karten (tokens.css 7c, data-card): Titel als Überschrift, Status rechts daneben, Nummer,
// Kunde, Priorität und SLA als eine Metazeile — rund 70 px je Ticket statt sechs gestapelter Zeilen.
const CARD_ROLE = { title: "title", status: "status", number: "meta", customer: "meta", priority: "meta", sla: "meta" };

// Die Zeitspalte gibt es nur in der Ticketliste — die Übersicht-Tabellen kennen die Summe nicht.
function visibleColumns({ showCustomer = true, showTime = false } = {}) {
  return TICKET_COLUMNS.filter((c) => (c.core || tablePrefs.columns.includes(c.key)) && (c.key !== "customer" || showCustomer) && (c.key !== "time" || showTime));
}

// Die Schnellaktionen „Tätigkeit erfassen" und „Zeit messen" stehen im Zeilenmenü „⋯" (und per
// Rechtsklick) — seit Design-Runde 2 nicht mehr als zwei Knöpfe in jeder Zeile der Zeitspalte.
function ticketCellHtml(col, t) {
  if (col.key === "time") {
    return t.totalMinutes == null ? "—" : t.totalMinutes ? `${fmtHm(t.totalMinutes)} h` : '<span class="muted">0:00 h</span>';
  }
  if (col.key === "number") return `<a href="#/tickets/${t.id}" class="row-link ident">${escapeHtml(t.label)}</a>`;
  if (col.key === "title") return `<span class="title-text">${escapeHtml(t.title)}</span>${tagListHtml(t.tags)}${nextAppointmentHtml(t)}`;
  if (col.key === "customer") return escapeHtml(t.customerName || "—");
  if (col.key === "status") return statusBadge(t.status);
  if (col.key === "priority") return priorityBadge(t.priority);
  if (col.key === "assignee") {
    if (!t.assigneeName && !t.teamName) return "—";
    return `${t.assigneeName ? `<span class="assignee-name">${escapeHtml(t.assigneeName)}</span>` : ""}${teamBadgeHtml(t.teamName)}`;
  }
  if (col.key === "sla") return slaCell(t);
  if (col.key === "category") return escapeHtml(t.category || "—");
  if (col.key === "source") return escapeHtml(SOURCE_LABELS[t.source] || t.source || "—");
  // Nur das Datum — die Uhrzeit im Tooltip. Spart rund 50 px, damit die Liste bei 1280 px ohne
  // waagerechtes Scrollen auskommt (Design-Runde 2).
  return `<span title="${escapeHtml(fmtDate(t.updatedAt))}">${fmtDay(t.updatedAt)}</span>`;
}

// Spalte → Sortierschlüssel des Servers (SORTABLE in server.js). Spalten ohne Eintrag sind nicht
// sortierbar.
const COLUMN_SORT = { number: "number", title: "title", customer: "customer", status: "status", priority: "priority", assignee: "assignee", sla: "due", updated: "updated" };
function columnHeadHtml(c, sort) {
  const key = sort && COLUMN_SORT[c.key];
  const names = [c.mobile ? "" : "col-desk", isMidHide(c.key) ? "col-mid" : "", c.key === "time" ? "num" : ""].filter(Boolean).join(" ");
  const cls = names ? ` class="${names}"` : "";
  if (!key) return `<th scope="col"${cls}>${c.label}</th>`;
  const active = sort.sort === key;
  const ariaSort = active ? (sort.dir === "asc" ? "ascending" : "descending") : "none";
  const arrow = active ? (sort.dir === "asc" ? "↑" : "↓") : "";
  return `<th scope="col"${cls} aria-sort="${ariaSort}"><button type="button" class="th-sort${active ? " is-active" : ""}" data-sort="${key}">${c.label}<span class="th-arrow" aria-hidden="true">${arrow}</span></button></th>`;
}

// Zustand einer Ticketzeile für den Streifen vorn (tokens.css 11.7, td.st-cell) und den Streifen am
// Titel der Akte: SLA gerissen ✕ rot, gefährdet ! gelb, im Rahmen ✓ grün, erledigt grau, ohne SLA
// (oder pausiert) neutral. Das Wort steht mit in der Zelle (Vorlesehilfe, Tooltip) — der Streifen
// ist nie die einzige Angabe; die SLA-Spalte nennt dasselbe mit Zeichen.
function ticketRowState(t) {
  if (t.status === "geloest" || t.status === "geschlossen") return { cls: "st-off", word: STATUS_LABELS[t.status] || "erledigt" };
  const s = t.sla || {};
  if (s.worst === "verletzt") return { cls: "st-crit", word: "SLA gerissen" };
  if (s.paused || s.worst === "pausiert") return { cls: "st-none", word: "SLA pausiert" };
  if (s.worst === "bald_faellig") return { cls: "st-warn", word: "SLA gefährdet" };
  if (s.worst === "ok" || s.worst === "erfuellt") return { cls: "st-ok", word: "SLA im Rahmen" };
  return { cls: "st-none", word: "ohne SLA" };
}

// Dichte Tabelle der Arbeitsfläche (tokens.css 11.7): Zeilen rund 30 px, Kopf klebt, ab 1181 px
// scrollt die Tabelle in ihrem Rahmen (.table-wrap.is-fill im .work-body.is-fit). Erste Zelle ist
// der Zustandsstreifen. `selectable` ergänzt die Auswahlspalte für die Massenaktionen (eigene
// Zelle, damit das Kästchen nicht die Zeile öffnet). `sort` ({ sort, dir }) macht die Spaltenköpfe
// zu Sortierknöpfen.
function ticketTableHtml(tickets, { showCustomer = true, selectable = false, showTime = false, caption = "Ticketliste", sort = null } = {}) {
  rememberTickets(tickets);
  const cols = visibleColumns({ showCustomer, showTime });
  return `<div class="table-wrap is-framed is-fill ticket-table-wrap"><table class="data-table is-dense is-cards ticket-table">
    <caption class="sr-only">${escapeHtml(caption)}</caption>
    <thead><tr><th scope="col" class="st-cell"><span class="sr-only">Zustand</span></th>${selectable ? `<th scope="col" class="select-cell"><label class="sr-only" for="bulk-all">Alle auswählen</label><input type="checkbox" id="bulk-all" class="bulk-all"></th>` : ""}${cols
      .map((c) => columnHeadHtml(c, sort))
      .join("")}<th scope="col" class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${tickets
      .map((t) => [t, ticketRowState(t)])
      .map(
        ([t, st]) => `<tr class="ticket-row ${st.cls}" data-id="${t.id}" data-row-menu="ticket">
      <td class="st-cell" title="${escapeHtml(st.word)}"><span class="sr-only">${escapeHtml(st.word)}</span></td>
      ${selectable ? `<td class="select-cell"><label class="sr-only" for="bulk-${t.id}">${escapeHtml(t.label)} auswählen</label><input type="checkbox" id="bulk-${t.id}" class="bulk-box" data-id="${t.id}"></td>` : ""}
      ${cols
        .map((c) => {
          const classes = [c.key === "number" ? "ticket-number" : "", c.key === "title" ? "title-cell" : "", c.key === "updated" ? "date-cell" : "", c.key === "time" ? "num" : "", c.key === "customer" ? "customer-cell" : "", c.key === "assignee" ? "assignee-cell" : "", c.mobile ? "" : "col-desk", isMidHide(c.key) ? "col-mid" : ""].filter(Boolean).join(" ");
          const card = CARD_ROLE[c.key] ? ` data-card="${CARD_ROLE[c.key]}"` : "";
          return `<td data-label="${escapeHtml(c.label)}"${card}${classes ? ` class="${classes}"` : ""}${c.key === "title" ? ` title="${escapeHtml(t.title)}"` : c.key === "customer" && t.customerName ? ` title="${escapeHtml(t.customerName)}"` : ""}>${ticketCellHtml(c, t)}</td>`;
        })
        .join("")}
      <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${t.label}`)}</td>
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

// Spaltenwahl: Symbolknopf „Spalten wählen" rechts in der Werkzeugleiste der Liste (Umbau
// Arbeitsansichten 2026-09-30 — vorher Symbolknopf über der Tabelle, die jetzt ohne eigene Kopfzeile
// direkt unter der Werkzeugleiste steht). Gespeichert wird je Benutzer (saveTablePrefs).
const COLUMNS_ICON = stackIcon.svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M15 4v16"/>', 16);
// Offen bleibt die Wahl über das Neuzeichnen der Liste hinweg (Live-Check 2026-10-01, B3: sie klappte nach
// jedem Haken zu) — zu geht sie mit dem Knopf, einem Klick daneben oder Escape.
let colsPanelOpen = false;
function tableMenuHtml() {
  return `<div class="table-menu no-print">
    <button type="button" class="btn btn-ghost btn-sm cols-btn" id="cols-btn" aria-expanded="${colsPanelOpen}" aria-haspopup="true" aria-controls="cols-panel" aria-label="Spalten wählen" title="Spalten wählen">${COLUMNS_ICON}</button>
    <div class="table-menu-panel${colsPanelOpen ? "" : " hidden"}" id="cols-panel" role="group" aria-label="Spalten">
      <p class="muted">Nr., Titel und Status bleiben immer sichtbar.</p>
      ${TICKET_COLUMNS.filter((c) => !c.core)
        .map((c) => `<label class="check-line"><input type="checkbox" class="col-box" data-key="${c.key}" ${tablePrefs.columns.includes(c.key) ? "checked" : ""}> ${c.label}</label>`)
        .join("")}
    </div>
  </div>`;
}
function wireTableMenu(onChange) {
  const btn = document.getElementById("cols-btn");
  const panel = document.getElementById("cols-panel");
  if (!btn || !panel) return;
  const setOpen = (open) => { colsPanelOpen = open; panel.classList.toggle("hidden", !open); btn.setAttribute("aria-expanded", String(open)); };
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
      // Ab hier gilt MID_HIDE nicht mehr (siehe isMidHide) — sofort, nicht erst nach Neuladen.
      tablePrefs.customized = true;
      saveTablePrefs(tablePrefs);
      // Nach dem Neuzeichnen steht der Fokus wieder auf demselben Haken.
      Promise.resolve(onChange()).then(() => document.querySelector(`#cols-panel .col-box[data-key="${key}"]`)?.focus());
    })
  );
}

// --- Kennzahlen, Umfang und Liste · Board · Planung -----------------------------------------------
// Seit dem Umbau Arbeitsansichten (2026-09-30) nicht mehr im Körper: die Zahlen „Mir zugewiesen",
// „Meine Gruppen", „Nicht zugewiesen", „SLA gerissen" stehen an den Einträgen der Seitenleiste,
// „Heute geplant"/„Heute erfasst" in der Statuszeile des Kopfs, der Umfang ist der Eintrag der
// Seitenleiste und Liste · Board · Planung sind die Reiter unter dem Kopf (Paket R, setModuleHeader).

// „Meine Gruppen" ohne Mitgliedschaft (Review Focus 4): derselbe Hinweis auf Liste, Board und
// Planung statt einer leeren Ansicht ohne Erklärung.
function groupsEmptyStateHtml() {
  return `<div class="empty-state">
    <h2>Du bist in keinem Team</h2>
    <p>„Mein Teamn" zeigt Tickets der Teams, in denen du Mitglied bist. Mitgliedschaften pflegt die Teamverwaltung.</p>
    <a class="btn btn-secondary" href="#/stammdaten/teams">Zur Teampflege</a>
  </div>`;
}

// --- Tickets ------------------------------------------------------------------------------------
const EMPTY_FILTER = {
  status: "", customerId: "", assignee: "", teamId: "", q: "",
  // „Weitere Filter" — sie stecken im aufklappbaren Bereich und erscheinen als entfernbare Chips.
  priority: "", tagId: "", category: "", contractId: "", source: "", from: "", to: "",
  // Von den gespeicherten Ansichten gesetzt, ohne eigenes Bedienelement in der Leiste.
  unassigned: "", sla: "", dueToday: "", unbilled: "", staleDays: "",
  // Ziel der Kachel „Heute erfasst": Tickets mit einer Tätigkeit an diesem Tag (von mir).
  timeDay: "", timeAuthor: "",
  // Eigene Ansicht aus der Adresse (`view=u<id>`), bis renderTickets() sie aufgelöst hat.
  ownView: "",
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
  { key: "sla", label: "SLA", value: (v) => ({ verletzt: "verletzt", gefahr: "in Gefahr" })[v] || "bald fällig" },
  { key: "staleDays", label: "Status unverändert", value: (v) => `seit ≥ ${v} Tagen` },
  { key: "dueToday", label: "Fälligkeit", value: () => "heute" },
  { key: "unbilled", label: "Abrechnung", value: () => "gelöst, Zeit offen" },
  { key: "timeDay", label: "Tätigkeit am", value: (v) => `${fmtDay(v)}${ticketFilter.timeAuthor === "me" ? " (von mir)" : ""}` },
];
// Zuständigkeit, Status und Sortierung der Liste merkt sich dieser Browser — wie im Altsystem steht
// beim nächsten Öffnen wieder die eigene Arbeitsliste da. Reine Bequemlichkeit: ein gesperrter
// Speicher heißt nur „ungefiltert".
const LIST_PREFS_KEY = "tickets.listFilter";
const LIST_PREF_FIELDS = ["assignee", "teamId", "unassigned", "status", "sort", "dir"];
function listPrefsOf(filter) {
  return Object.fromEntries(LIST_PREF_FIELDS.map((k) => [k, filter[k] || EMPTY_FILTER[k]]));
}
function loadListPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(LIST_PREFS_KEY) || "null");
    if (!raw || typeof raw !== "object") return {};
    return Object.fromEntries(LIST_PREF_FIELDS.filter((k) => typeof raw[k] === "string").map((k) => [k, raw[k]]));
  } catch {
    return {};
  }
}
function saveListPrefs(filter) {
  try { localStorage.setItem(LIST_PREFS_KEY, JSON.stringify(listPrefsOf(filter))); } catch { /* nur diese Sitzung */ }
}
let ticketFilter = { ...EMPTY_FILTER, ...loadListPrefs() };
// Oben in der Shell gewählter Kunde (lokale Kennung) — gilt für Liste, Board und Planung gleich.
let contextCustomerId = "";
// Umfang-Umschalter (Navigation Welle 3): aus der Adresse gelesen (?umfang=), nur für die Anzeige
// im Umschalter (aria-pressed) — was gilt, steht in ticketFilter. null außerhalb der Ticketliste.
let currentUmfang = null;
// Query-Teil der Adresse auf Liste/Board/Planung (umfang, sla, unassigned, wartungen …) — das
// Segment „Ansicht" nimmt ihn beim Wechsel mit (navigate("#/board?" + currentQuery)).
let currentQuery = "";
// „Meine Gruppen" ohne Mitgliedschaft: renderTickets() zeigt dann einen Hinweis mit Link zur
// Gruppenpflege statt einer leeren Liste (Review Focus 4).
let scopeNoTeams = false;
// Fenstertitel: derselbe App-Name wie in Navigation und Dashboard (shared/links.js).
// Anzeigename einer App für Texte (shared/links.js APP_NAMES): „in Dokumentation“ statt „in doku“ (TX-07).
const appLabel = (slug) => (window.stack && typeof window.stack.appName === "function" ? window.stack.appName(slug) : slug);
const APP_TITLE = (window.stack && typeof window.stack.appName === "function" && window.stack.appName("tickets")) || "Service Desk";
let filterPanelOpen = false;
let contractsCache = [];

// Gespeicherte Ansichten: eingebaute und eigene (serverseitig je Benutzer) stehen in
// public/saved-views.js — savedViewsHtml(), wireSavedViews(), loadSavedViews().

function activeExtraChips() {
  return EXTRA_FILTERS.filter((f) => ticketFilter[f.key]).map((f) => ({ ...f, raw: ticketFilter[f.key] }));
}

// Ist irgendein Filter gesetzt? (Sortierung und Seite zählen nicht.) „Zurücksetzen" erscheint nur
// dann (Spec 1, Regel 3).
// Leere Liste ohne eigenen Filter: nur der Umfang aus der Seitenleiste ist gesetzt, dann spricht der Text von ihm.
const EMPTY_SCOPE_TEXTS = {
  mir: ["Dir ist nichts zugewiesen", "Alle offenen Tickets stehen unter „Alle Tickets“."],
  gruppen: ["Deinen Teams ist nichts zugewiesen", "Alle offenen Tickets stehen unter „Alle Tickets“."],
  unassigned: ["Alles ist zugewiesen", "Es gibt kein offenes Ticket ohne Zuständige."],
  sla: ["Keine SLA gerissen", "Kein offenes Ticket hat seine Frist überschritten."],
};
function filterActive(filter) {
  return Object.entries(filter).some(([k, v]) => !["sort", "dir", "page"].includes(k) && v);
}

// Zuständigkeitsleiste: Mehrfachauswahl wie die Token im Altsystem — z. B. „Ad-hoc" + „Werkstatt" +
// „Moritz" zeigt alles aus beiden Gruppen und alles von Moritz. Leer = alle.
const splitList = (v) => String(v || "").split(",").filter(Boolean);
function respKeys(filter) {
  const keys = new Set();
  if (filter.unassigned === "1") keys.add("none");
  for (const id of splitList(filter.teamId)) keys.add(`team:${id}`);
  for (const u of splitList(filter.assignee)) keys.add(`user:${u}`);
  return keys;
}
function respFilter(keys) {
  const list = [...keys];
  return {
    unassigned: keys.has("none") ? "1" : "",
    teamId: list.filter((k) => k.startsWith("team:")).map((k) => k.slice(5)).join(","),
    assignee: list.filter((k) => k.startsWith("user:")).map((k) => k.slice(5)).join(","),
  };
}
function toggleResp(key) {
  if (key === "all") return respFilter(new Set());
  const keys = respKeys(ticketFilter);
  if (keys.has(key)) keys.delete(key); else keys.add(key);
  return respFilter(keys);
}
// Status: „Aktiv" und „Alle" sind Abkürzungen, die Einzelstatus lassen sich kombinieren.
function toggleStatus(key) {
  if (key === "all") return "";
  if (key === "open") return "open";
  const current = ticketFilter.status && ticketFilter.status !== "open" ? splitList(ticketFilter.status) : [];
  const next = current.includes(key) ? current.filter((s) => s !== key) : [...current, key];
  return meta.statuses.filter((s) => next.includes(s)).join(",");
}
function barChipHtml(key, label, count, pressed, cls = "resp-chip") {
  // Der Benutzername im Tooltip unterscheidet zwei Konten mit gleichem Anzeigenamen.
  const tip = key.startsWith("user:") ? ` title="${escapeHtml(key.slice(5))}"` : "";
  return `<button type="button" class="chip ${cls}" data-key="${escapeHtml(key)}" aria-pressed="${pressed}"${tip}>${pressed ? CHECK_ICON : ""}${escapeHtml(label)}<span class="chip-count">${count}</span></button>`;
}
function respBarHtml(facets) {
  const current = respKeys(ticketFilter);
  const f = facets || { all: 0, unassigned: 0, assignees: {}, teams: {} };
  const count = (map, k) => (map && map[k]) || 0;
  const chip = (key, label, n) => barChipHtml(key, label, n, key === "all" ? current.size === 0 : current.has(key));
  // Personen: alle, die tickets schon benutzt haben, dazu Zuständige aus den Treffern, die (noch)
  // nicht in users_seen stehen. Der Angemeldete steht als „Meine" vorn und nicht noch einmal.
  // Nur Personen mit Arbeit im Service Desk (Tickets, Tätigkeiten, Kommentare) — Test- und
  // Zweitkonten, die die App bloß einmal geöffnet haben, bleiben draußen. Wer gerade gewählt ist
  // oder in den Treffern Tickets hat, steht immer da.
  const people = usersCache
    .filter((u) => u.workCount > 0 || current.has(`user:${u.username}`) || count(f.assignees, u.username) > 0)
    .map((u) => ({ username: u.username, name: u.name || u.username }));
  for (const username of Object.keys(f.assignees || {})) if (!people.some((p) => p.username === username)) people.push({ username, name: username });
  const others = people.filter((p) => p.username !== me.username);
  const teams = teamsCache.filter((t) => t.active || current.has(`team:${t.id}`));
  return `<div class="bar-row resp-bar scroll-row no-print" role="group" aria-label="Zuständigkeit (Mehrfachauswahl)">
    <span class="chip-group-label">Zuständig</span>
    ${chip("all", "Alle", f.all)}
    ${me.username ? chip(`user:${me.username}`, "Meine", count(f.assignees, me.username)) : ""}
    ${chip("none", "Nicht zugewiesen", f.unassigned)}
    ${teams.length ? `<span class="bar-sep" aria-hidden="true"></span><span class="chip-group-label">Teams</span>${teams.map((t) => chip(`team:${t.id}`, t.name, count(f.teams, t.id))).join("")}` : ""}
    ${others.length ? `<span class="bar-sep" aria-hidden="true"></span><span class="chip-group-label">Personen</span>${others.map((p) => chip(`user:${p.username}`, p.name, count(f.assignees, p.username))).join("")}` : ""}
  </div>`;
}
// Statusleiste: „Aktiv" = alles außer gelöst und geschlossen; „Alle" ohne Statusfilter.
function statusBarHtml(facets) {
  const st = (facets && facets.status) || {};
  const active = (st.neu || 0) + (st.offen || 0) + (st.wartet_kunde || 0);
  const raw = ticketFilter.status || "all";
  const picked = raw === "all" || raw === "open" ? [raw] : splitList(raw);
  const seg = (key, label, n, full = "") => {
    const on = picked.includes(key);
    return `<button type="button" class="seg-btn status-seg${on ? " is-active" : ""}" data-key="${key}" aria-pressed="${on}"${full ? ` title="${escapeHtml(full)}"` : ""}>${label} <span class="chip-count">${n}</span></button>`;
  };
  // In der Werkzeugleiste zählt jede Breite: „Wartet auf Kunde" heißt hier kurz „Wartet" (voll im
  // Tooltip, in der Tabelle und im Filter-Klartext).
  const short = (s) => (s === "wartet_kunde" ? "Wartet" : STATUS_LABELS[s]);
  return `<div class="segmented status-bar scroll-row" role="group" aria-label="Status">
    ${seg("open", "Aktiv", active)}
    ${meta.statuses.map((s) => seg(s, `${STATUS_SIGN[s]} ${short(s)}`, st[s] || 0, short(s) !== STATUS_LABELS[s] ? STATUS_LABELS[s] : "")).join("")}
    ${seg("all", "Alle", (facets && facets.statusAll) || 0)}
  </div>`;
}
const SORT_OPTIONS = [
  ["updated", "Zuletzt aktualisiert"], ["created", "Anlage"], ["number", "Nummer"], ["title", "Titel"], ["status", "Status"],
  ["priority", "Priorität"], ["due", "SLA-Fälligkeit"], ["customer", "Kunde"], ["assignee", "Bearbeiter"], ["team", "Team"],
];
// Neue Sortierung: Texte von A nach Z, Zeiten und Priorität mit dem Neuesten/Dringendsten zuerst.
const SORT_DEFAULT_DIR = { updated: "desc", created: "desc", number: "desc", priority: "desc", due: "asc" };

// Team UND Person zusammen filtern (Nachbesserung d2-fix): das "Ansicht"-Select oben (Design-Runde
// 2) kann nur EINEN Zuständigen auf einmal setzen — eine Kombination landete seither als
// deaktivierter Platzhalter ohne Bedienelement, auch aus einer gespeicherten Ansicht. Diese beiden
// Selects unter „Weitere Filter" setzen teamId und assignee unabhängig voneinander, wie vor
// Design-Runde 2 — zusammen ergibt das wieder „Team X UND Person Y".
function teamOptionsForFilter() {
  return teamsCache.filter((t) => t.active || String(ticketFilter.teamId) === String(t.id)).map((t) => ({ id: t.id, name: t.name }));
}
function personOptionsForFilter() {
  const people = usersCache
    .filter((u) => u.workCount > 0 || ticketFilter.assignee === u.username)
    .map((u) => ({ username: u.username, name: u.name || u.username }));
  if (ticketFilter.assignee && !ticketFilter.assignee.includes(",") && !people.some((p) => p.username === ticketFilter.assignee)) people.push({ username: ticketFilter.assignee, name: ticketFilter.assignee });
  return people;
}

// Filter des Umfangs aus der Adresse (Seitenleiste: umfang=, unassigned=, sla=, view=) — der Stand,
// auf den „Zurücksetzen" zurückführt. Der Kunde aus dem Kundenchip der Shell bleibt stehen.
// Offboarding-Link `?assignee=`: aktive Tickets dieser Person (wie render() sie beim Öffnen setzt).
function scopeBaseFilter() {
  const hf = (currentQuery && hashListFilter(currentQuery, builtinViews(), me)) || {};
  const base = { ...EMPTY_FILTER, customerId: contextCustomerId || "" };
  const assignee = (new URLSearchParams(currentQuery || "").get("assignee") || "").slice(0, 150);
  if (assignee && !Object.keys(hf).length) return { ...base, status: "open", assignee };
  const { noTeams, ownView, ...rest } = hf;
  if (ownView) {
    const v = savedViews.find((x) => String(x.id) === String(ownView));
    return v ? { ...base, ...pickViewQuery(v.query), ...rest } : { ...base, ...rest };
  }
  return { ...base, ...rest };
}
// Weicht der Filter vom Umfang ab? Sortierung und Seite zählen nicht — „Zurücksetzen" erscheint nur
// dann (Spec 1, Regel 3).
function filterDiffersFromScope() {
  const base = scopeBaseFilter();
  return customerFilterSet() || Object.keys(EMPTY_FILTER).some((k) => !["sort", "dir", "page", "ownView", "customerId"].includes(k) && String(ticketFilter[k] || "") !== String(base[k] || ""));
}
// Der Kunde zählt als eigener Filter nur, wenn er vom Kundenchip der Shell abweicht (der gilt für
// Liste, Board, Planung und die Zahlen der Leiste gleich).
function customerFilterSet() {
  return String(ticketFilter.customerId || "") !== String(contextCustomerId || "");
}
// Auswahl „Gruppe"/„Person" unter „Weitere Filter". Eine Mehrfachauswahl (Zuständigkeitsleiste des
// Boards, kommagetrennt) steht als eigener, gewählter Eintrag oben — sonst wäre sie unsichtbar.
function teamFilterOptionsHtml() {
  const cur = String(ticketFilter.teamId || "");
  const multi = cur.includes(",");
  const names = splitList(cur).map((id) => (teamsCache.find((t) => String(t.id) === id) || {}).name || id);
  return `<option value="">Alle Teams</option>${multi ? `<option value="${escapeHtml(cur)}" selected>${escapeHtml(names.join(" + "))}</option>` : ""}${teamOptionsForFilter()
    .map((t) => `<option value="${t.id}" ${!multi && cur === String(t.id) ? "selected" : ""}>${escapeHtml(t.name)}</option>`)
    .join("")}`;
}
function personFilterOptionsHtml() {
  const cur = String(ticketFilter.assignee || "");
  const multi = cur.includes(",");
  return `<option value="">Alle Personen</option>${multi ? `<option value="${escapeHtml(cur)}" selected>${escapeHtml(splitList(cur).map(userLabel).join(" + "))}</option>` : ""}${personOptionsForFilter()
    .map((p) => `<option value="${escapeHtml(p.username)}" ${!multi && cur === p.username ? "selected" : ""}>${escapeHtml(p.name)}</option>`)
    .join("")}`;
}

async function renderTickets() {
  await Promise.all([
    loadCustomers(), loadUsers(), loadTeams(), loadTags(), loadTemplates(), loadContracts(), loadSavedViews(),
    syncTablePrefsFromServer(),
  ]);
  // Eigene Ansicht aus der Seitenleiste (`view=u<id>`): jetzt, wo die Ansichten geladen sind.
  resolvePendingOwnView();
  // „Meine Gruppen" ohne Mitgliedschaft (Navigation Welle 3, Review Focus 4): statt eines sinnlosen
  // Team-Filters ein Hinweis mit Link zur Gruppenpflege — kein API-Aufruf, keine leere Liste ohne
  // Erklärung. Umschalten geht über die Seitenleiste.
  if (scopeNoTeams) {
    view.innerHTML = groupsEmptyStateHtml();
    return;
  }
  const params = new URLSearchParams();
  if (ticketFilter.status === "open") params.set("open", "1");
  else if (ticketFilter.status) params.set("status", ticketFilter.status);
  for (const k of ["customerId", "assignee", "teamId", "priority", "tagId", "category", "contractId", "source", "from", "to", "unassigned", "sla", "dueToday", "unbilled", "staleDays", "timeDay", "timeAuthor", "q", "sort", "dir"]) {
    if (ticketFilter[k]) params.set(k, ticketFilter[k]);
  }
  params.set("page", ticketFilter.page);
  params.set("facets", "1");
  const data = await api(`/api/tickets?${params}`);
  saveListPrefs(ticketFilter);
  const chips = activeExtraChips();
  // Regel 1.7: Liste auf einen Kunden gefiltert → Kundenchip der Shell zieht mit.
  if (ticketFilter.customerId) syncShellCustomer(customersCache.find((c) => String(c.id) === String(ticketFilter.customerId)));

  // EINE kompakte Werkzeugleiste in einer Zeile (Umbau Arbeitsansichten 2026-09-30, tokens.css
  // 11.8 .list-toolbar.is-dense): links die Status-Segmente mit Zahlen, dann die Suche, rechts
  // „Weitere Filter" (Kunde, Gruppe, Person, Sortierung und Seltenes), „Zurücksetzen" nur bei
  // aktivem Filter, „Ansicht ▾" (speichern, umbenennen, löschen — gewählt wird in der Seitenleiste),
  // „Spalten" und die Zahl der Treffer. Umfang, Kennzahlen und Liste · Board · Planung stehen in
  // Seitenleiste und Kopf.
  const dirAsc = ticketFilter.dir === "asc";
  // Gruppe/Person stehen seit dem Umbau nur noch unter „Weitere Filter" — sie zählen dort mit, aber
  // nur, wenn sie vom Umfang der Seitenleiste abweichen („Mir zugewiesen" ist kein weiterer Filter).
  const base = scopeBaseFilter();
  const differs = (k) => String(ticketFilter[k] || "") !== String(base[k] || "");
  const moreCount = chips.length + (customerFilterSet() ? 1 : 0) + ["teamId", "assignee"].filter(differs).length;
  view.innerHTML = `
    <form class="list-toolbar is-dense no-print" id="filter-form" role="search" aria-label="Tickets filtern">
      <div class="list-toolbar-filters">
        ${statusBarHtml(data.facets)}
      </div>
      <div class="list-toolbar-search">
        <label class="sr-only" for="f-q">Suche</label>
        <input id="f-q" type="search" placeholder="Suchen: Titel, Text, Melder, T-1001" value="${escapeHtml(ticketFilter.q)}">
      </div>
      <div class="list-toolbar-actions">
        <button type="button" class="btn btn-ghost btn-sm" id="more-btn" aria-expanded="${filterPanelOpen}" aria-controls="more-panel">Weitere Filter${moreCount ? ` (${moreCount})` : ""}</button>
        ${filterDiffersFromScope() ? `<button type="button" class="btn btn-ghost btn-sm" id="f-reset">Zurücksetzen</button>` : ""}
        ${viewMenuHtml()}
        ${tableMenuHtml()}
        <p class="list-count is-inline" role="status"><strong>${data.total}</strong> ${data.total === 1 ? "Ticket" : "Tickets"}</p>
      </div>
    </form>
    <div class="filter-more${filterPanelOpen ? "" : " hidden"}" id="more-panel">
      <div class="field-row">
        ${field(`<label for="f-customer">Kunde</label>`, `<select id="f-customer">${customerOptionsHtml(ticketFilter.customerId, { empty: "Alle Kunden" })}</select>`)}
        ${field(`<label for="f-sort">Sortierung</label>`, `<select id="f-sort">${SORT_OPTIONS.map(([v, l]) => `<option value="${v}" ${ticketFilter.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        ${field(`<label for="f-dir">Richtung</label>`, `<select id="f-dir"><option value="desc" ${dirAsc ? "" : "selected"}>↓ absteigend</option><option value="asc" ${dirAsc ? "selected" : ""}>↑ aufsteigend</option></select>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="f-team">Team</label>`, `<select id="f-team">${teamFilterOptionsHtml()}</select>`)}
        ${field(`<label for="f-person">Person</label>`, `<select id="f-person">${personFilterOptionsHtml()}</select>`)}
      </div>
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
    </div>
    ${chips.length ? `<div class="chips active-chips" role="group" aria-label="Aktive weitere Filter">${chips.map((c) => `<button type="button" class="chip chip-remove" data-clear="${c.key}">${escapeHtml(c.label)}: ${escapeHtml(String(c.value(c.raw)))} <span aria-hidden="true">✕</span><span class="sr-only">Filter entfernen</span></button>`).join("")}</div>` : ""}
    <div class="work-body is-fit ticket-list-body" id="tickets-body"></div>
  `;
  wireTableMenu(() => renderTickets());

  const val = (id) => document.getElementById(id)?.value || "";
  const apply = () => {
    ticketFilter = {
      ...ticketFilter,
      customerId: val("f-customer"),
      q: val("f-q").trim(),
      priority: val("f-priority"),
      tagId: val("f-tag"),
      category: val("f-category"),
      contractId: val("f-contract"),
      source: val("f-source"),
      from: val("f-from"),
      to: val("f-to"),
      page: 1,
    };
    renderTickets();
  };
  ["f-customer", "f-priority", "f-tag", "f-category", "f-contract", "f-source", "f-from", "f-to"].forEach((id) =>
    document.getElementById(id)?.addEventListener("change", apply)
  );
  const setSort = (sort, dir) => { ticketFilter = { ...ticketFilter, sort, dir, page: 1 }; renderTickets(); };
  document.getElementById("f-sort").addEventListener("change", (e) => setSort(e.target.value, SORT_DEFAULT_DIR[e.target.value] || "asc"));
  document.getElementById("f-dir").addEventListener("change", (e) => setSort(ticketFilter.sort, e.target.value === "asc" ? "asc" : "desc"));
  // Eigene Handler statt in apply() (Nachbesserung d2-fix): teamId/assignee können aus dem Board
  // noch eine Mehrfachauswahl (kommagetrennt) tragen, die ein Select nicht abbilden kann — sie steht
  // dann als eigener Eintrag oben (teamFilterOptionsHtml) und bleibt, bis jemand hier etwas wählt.
  document.getElementById("f-team").addEventListener("change", (e) => { ticketFilter = { ...ticketFilter, teamId: e.target.value, page: 1 }; renderTickets(); });
  document.getElementById("f-person").addEventListener("change", (e) => { ticketFilter = { ...ticketFilter, assignee: e.target.value, page: 1 }; renderTickets(); });
  view.querySelectorAll(".status-seg").forEach((b) => b.addEventListener("click", () => {
    ticketFilter = { ...ticketFilter, status: toggleStatus(b.dataset.key), page: 1 };
    renderTickets();
  }));
  document.getElementById("filter-form").addEventListener("submit", (e) => { e.preventDefault(); apply(); });
  let qTimer;
  document.getElementById("f-q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(apply, 350); });
  document.getElementById("more-btn").addEventListener("click", () => {
    filterPanelOpen = !filterPanelOpen;
    document.getElementById("more-panel").classList.toggle("hidden", !filterPanelOpen);
    document.getElementById("more-btn").setAttribute("aria-expanded", String(filterPanelOpen));
  });
  // Zurücksetzen = zurück auf den Umfang aus der Seitenleiste (Adresse), nicht auf „alles": Kopf,
  // Leiste und Liste zeigen danach wieder dasselbe.
  document.getElementById("f-reset")?.addEventListener("click", () => { ticketFilter = scopeBaseFilter(); renderTickets(); });
  view.querySelectorAll("[data-clear]").forEach((b) => b.addEventListener("click", () => {
    ticketFilter = { ...ticketFilter, [b.dataset.clear]: "", page: 1 };
    if (b.dataset.clear === "timeDay") ticketFilter.timeAuthor = "";
    renderTickets();
  }));

  // Menü „Ansicht": speichern, umbenennen, löschen (public/saved-views.js)
  wireViewMenu(view);

  const body = document.getElementById("tickets-body");
  if (data.tickets.length === 0) {
    const filtered = filterActive(ticketFilter);
    const own = filtered && !filterDiffersFromScope() ? EMPTY_SCOPE_TEXTS[scopeInfoOf(currentQuery).key] : null;
    body.classList.remove("is-fit");
    body.innerHTML = `<div class="empty-state"><h2>${own ? own[0] : filtered ? "Keine Tickets für diesen Filter" : "Noch keine Tickets"}</h2><p>${own ? own[1] : filtered ? "Filter anpassen oder zurücksetzen." : `Ein Ticket hält eine Störung oder Anfrage eines Kunden fest, mit Priorität, SLA-Fristen, Kommentaren und den erfassten Tätigkeiten.${can("tickets.anlegen") ? " Das erste legst du mit „Ticket anlegen“ oben rechts an." : ""}`}</p></div>`;
    return;
  }
  const pager = data.pages > 1
    ? `<div class="toolbar list-pager"><span class="muted">Seite ${data.page} von ${data.pages}</span><span class="spacer"></span>
        <button type="button" class="btn btn-ghost btn-sm" id="pg-prev" ${data.page <= 1 ? "disabled" : ""}>← Zurück</button>
        <button type="button" class="btn btn-ghost btn-sm" id="pg-next" ${data.page >= data.pages ? "disabled" : ""}>Weiter →</button></div>`
    : "";
  // Mehrfachauswahl und Sammelleiste nur mit dem Recht dazu (Abnahme 2026-10-01, F4: Lesende landeten bei
  // „Auf Auswahl anwenden" in einer 403).
  const bulk = can("tickets.massenaktionen");
  body.innerHTML = (bulk ? bulkBarHtml() : "") + ticketTableHtml(data.tickets, { selectable: bulk, showTime: true, sort: { sort: ticketFilter.sort, dir: ticketFilter.dir } }) + pager;
  if (bulk) wireBulkBar(body);
  body.querySelectorAll(".th-sort").forEach((b) => b.addEventListener("click", () => {
    const key = b.dataset.sort;
    if (ticketFilter.sort === key) setSort(key, ticketFilter.dir === "asc" ? "desc" : "asc");
    else setSort(key, SORT_DEFAULT_DIR[key] || "asc");
  }));
  document.getElementById("pg-prev")?.addEventListener("click", () => { ticketFilter.page -= 1; renderTickets(); });
  document.getElementById("pg-next")?.addEventListener("click", () => { ticketFilter.page += 1; renderTickets(); });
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
    ${teamsCache.length ? `<label class="sr-only" for="bulk-team">Team setzen</label>
    <select id="bulk-team"><option value="">Team unverändert</option><option value="__none__">— kein Team —</option>${teamsCache.filter((t) => t.active).map((t) => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join("")}</select>` : ""}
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
    <p class="field-error form-error" id="bulk-error" hidden></p>
  </div>`;
}

function wireBulkBar(scope) {
  const bar = scope.querySelector("#bulk-bar");
  const all = scope.querySelector(".bulk-all");
  const boxes = [...scope.querySelectorAll(".bulk-box")];
  const count = scope.querySelector("#bulk-count");
  const fail = (msg) => stackDialog.fieldError(bar, msg);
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
    stackDialog.clearFieldError(bar);
    const ticketIds = selected();
    const body = { ticketIds };
    const status = scope.querySelector("#bulk-status").value;
    const assignee = scope.querySelector("#bulk-assignee").value;
    const priority = scope.querySelector("#bulk-priority").value;
    const teamId = scope.querySelector("#bulk-team")?.value || "";
    const addTagId = scope.querySelector("#bulk-add-tag")?.value || "";
    const removeTagId = scope.querySelector("#bulk-remove-tag")?.value || "";
    const customerId = scope.querySelector("#bulk-customer").value;
    if (status) body.status = status;
    if (assignee) body.assignee = assignee === "__none__" ? "" : assignee;
    if (priority) body.priority = priority;
    if (teamId) body.teamId = teamId === "__none__" ? null : Number(teamId);
    if (addTagId) body.addTagId = Number(addTagId);
    if (removeTagId) body.removeTagId = Number(removeTagId);
    if (customerId) body.customerId = Number(customerId);
    if (ticketIds.length === 0) { fail("Zuerst Tickets auswählen."); return; }
    const max = (meta.limits && meta.limits.bulkTickets) || 200;
    if (ticketIds.length > max) { fail(`Höchstens ${max} Tickets auf einmal.`); return; }
    // Vor jeder Massenaktion steht, WIE VIELE Objekte betroffen sind und WAS sich ändert — das
    // fehlte bisher in jedem Modul (Sicherheitsbericht Abschnitt 4, Muster 4).
    const changes = [
      status ? `Status → ${STATUS_LABELS[status] || status}` : "",
      assignee ? `Zuständig → ${assignee === "__none__" ? "niemand" : userLabel(assignee)}` : "",
      teamId ? `Team → ${teamId === "__none__" ? "keine" : (teamsCache.find((t) => String(t.id) === teamId) || {}).name || teamId}` : "",
      priority ? `Priorität → ${PRIORITY_LABELS[priority] || priority}` : "",
      addTagId ? `Tag „${(tagsCache.find((t) => String(t.id) === addTagId) || {}).name || addTagId}“ hinzufügen` : "",
      removeTagId ? `Tag „${(tagsCache.find((t) => String(t.id) === removeTagId) || {}).name || removeTagId}“ entfernen` : "",
      customerId ? `Kunde → ${customerName(Number(customerId))}` : "",
    ].filter(Boolean);
    if (changes.length === 0) { fail("Nichts zu ändern (Status, Zuständiger, Team, Priorität, Tag oder Kunde angeben)."); return; }
    const ok = await confirmDialog(
      `${ticketIds.length === 1 ? "1 Ticket ist betroffen" : `${ticketIds.length} Tickets sind betroffen`}: ${changes.join(", ")}. Die Änderung wird sofort wirksam.`,
      "Jetzt anwenden"
    );
    if (!ok) return;
    // Kundenwechsel: bestehende Zeiten/Material bleiben ohne ausdrückliche Wahl beim bisherigen
    // Kunden (abgerechnete ziehen nie mit).
    if (customerId && window.stackDialog) {
      body.moveEntries = await window.stackDialog.confirm(
        "Sollen bestehende, noch nicht abgerechnete Tätigkeiten und Materialien zum neuen Kunden mitgehen? Ohne Mitnahme bleiben sie beim bisherigen Kunden; neue Einträge gehen immer auf den neuen.",
        { title: "Tätigkeiten und Material", confirmLabel: "Mitnehmen", cancelLabel: "Beim bisherigen Kunden lassen" }
      ) === true;
    }
    try {
      const r = await api("/api/tickets/bulk", { method: "POST", body });
      flash(`${r.changed} von ${r.requested} Ticket(s) geändert.`, r.changed === 0 ? "warn" : "ok");
      refreshWorkView(); // Liste neu laden — Filter, Suche, Sortierung und Scrollstand bleiben (F5)
    } catch (err) {
      fail(err.message);
    }
  });
  sync();
}

// --- Board (Kanban) ------------------------------------------------------------------------------
// Eine Spalte je Status, Karten mit Nummer, Titel, Kunde, Priorität als WORT, Zuständigem und
// SLA-Rest. Verschieben geht per Maus (Ziehen), per Tastatur (Karte fokussieren, Pfeil links/
// rechts wählt die Zielspalte, Enter verschiebt) und über das Menü „Status ändern …". Jeder
// dieser drei Wege löst genau denselben Aufruf aus: PATCH /api/tickets/:id mit { status }.
const BOARD_LIMIT = 50;
// Zuständigkeit (Personen/Gruppen/niemand) teilt sich das Board mit der Liste (ticketFilter), damit
// „meine Arbeitsliste" in beiden Ansichten dieselbe ist. Hier nur Kunde, Priorität, Tag, Suche.
// Seit TK-03 ohne eigenen Stand: Kunde, Priorität, Tag und Suche des Boards sind die der Liste (ticketFilter) — wer von
// der Liste zum Board wechselt, sieht dieselbe Menge, und „Zurücksetzen“ führt in beiden auf den Umfang zurück.
const boardFilterOf = () => ({ customerId: String(ticketFilter.customerId || ""), priority: ticketFilter.priority || "", tagId: String(ticketFilter.tagId || ""), q: ticketFilter.q || "" });
// Gelöst/Geschlossen: bei der Vorgabe „aktiv“ steht „Geschlossen“ eingeklappt (nur Zahl) — sonst überdeckt das Archiv
// die Arbeit (Mir zugewiesen: Leiste 0, Board 25 Karten). Ein ausdrücklich gewählter Status gilt immer.
let boardClosedOpen = false;
const boardFoldedStatuses = (sel) => (sel && sel.statuses ? [] : boardClosedOpen ? [] : ["geschlossen"]);
// Zahlen über dem Board mit Wort: „12 aktiv · 3 gelöst · 25 geschlossen“ (nur Gruppen mit Tickets; Spalten außerhalb der Auswahl zählen nicht).
function boardCountParts(columns) {
  const sum = (list) => list.reduce((n, c) => n + (c.outside ? 0 : c.total), 0);
  const active = columns.filter((c) => c.status !== "geloest" && c.status !== "geschlossen");
  const parts = [
    { n: sum(active), word: "aktiv" },
    { n: sum(columns.filter((c) => c.status === "geloest")), word: "gelöst" },
    { n: sum(columns.filter((c) => c.status === "geschlossen")), word: "geschlossen" },
  ];
  // „0 aktiv“ steht, solange aktive Spalten zur Auswahl gehören (sonst wirkt ein Board nur mit Archiv wie „leer“); die anderen Gruppen nur mit Tickets.
  return parts.filter((p) => p.n > 0 || (p.word === "aktiv" && active.some((c) => !c.outside)));
}
function boardCountHtml(columns) {
  const parts = boardCountParts(columns);
  if (!parts.length) return `<p class="list-count is-inline" role="status"><strong>0</strong> Tickets</p>`;
  return `<p class="list-count is-inline" role="status">${parts.map((p, i) => (i === 0 ? `<strong>${p.n}</strong> ${p.word}` : `<span class="muted">${p.n} ${p.word}</span>`)).join(" · ")}</p>`;
}
// Zielspalte, die die Tastaturbedienung gerade vorschlägt: { ticketId, status } oder null.
let boardPending = null;

function boardCardHtml(t) {
  rememberTickets([t]);
  return `<li>
    <article class="board-card" tabindex="0" draggable="${can("tickets.bearbeiten")}" data-id="${t.id}" data-status="${t.status}" data-row-menu="ticket"
      aria-label="${escapeHtml(t.label)}, ${escapeHtml(t.title)}, Priorität ${PRIORITY_LABELS[t.priority] || t.priority}, Status ${STATUS_LABELS[t.status] || t.status}">
      <div class="board-card-head">
        <span class="ticket-number ident">${escapeHtml(t.label)}</span>
        ${priorityBadge(t.priority)}
        <span class="no-print board-card-menu">${rowMenuButtonHtml(`Aktionen für ${t.label}`)}</span>
      </div>
      <p class="board-card-title"><a class="row-link" href="#/tickets/${t.id}" draggable="false" tabindex="-1">${escapeHtml(t.title)}</a></p>
      <p class="board-card-meta">${escapeHtml(t.customerName || "—")}</p>
      <p class="board-card-meta">Zuständig: ${escapeHtml(t.assigneeName || (t.teamName ? "" : "niemand"))}${teamBadgeHtml(t.teamName)}</p>
      <p class="board-card-meta">SLA-Rest: ${slaCell(t)}</p>
      ${tagListHtml(t.tags)}
      <p class="board-card-hint" hidden></p>
    </article>
  </li>`;
}

// Was aus der Auswahl (ticketFilter: Adresse, Ansicht, Liste) über die Zuständigkeit hinaus aufs Board
// gehört: weitere Filter als Abfrageparameter (die eigene Leiste des Boards hat Vorrang), ein ausdrücklich
// gewählter Status als Spaltenbegrenzung (nicht die Vorgabe „aktiv") und ein Satz für den Hinweis.
const BOARD_SELECTION_KEYS = ["priority", "tagId", "q", "category", "contractId", "source", "from", "to", "sla", "dueToday", "unbilled", "staleDays", "timeDay", "timeAuthor"];
function boardSelection(filter, own) {
  const params = [];
  for (const k of BOARD_SELECTION_KEYS) if (filter[k] && !(own && own[k])) params.push([k, String(filter[k])]);
  const statuses = filter.status && filter.status !== "open" ? String(filter.status).split(",").filter(Boolean) : null;
  const words = EXTRA_FILTERS.filter((x) => params.some(([k]) => k === x.key)).map((x) => `${x.label}: ${x.value(filter[x.key])}`);
  if (params.some(([k]) => k === "q")) words.push(`Suche „${filter.q}“`);
  if (statuses) words.push(`Status ${statuses.map((st) => STATUS_LABELS[st] || st).join(" oder ")}`);
  return { params, statuses, note: words.join(" · ") };
}

async function renderBoard() {
  // „Meine Gruppen" ohne Mitgliedschaft (Navigation Welle 3, Review Focus 4): wie in der Liste ein
  // Hinweis statt eines sinnlosen Team-Filters — Board/Liste/Planung sind dieselbe Auswahl.
  if (scopeNoTeams) {
    view.innerHTML = groupsEmptyStateHtml();
    return;
  }
  await Promise.all([loadCustomers(), loadUsers(), loadTeams(), loadTags()]);
  const boardFilter = boardFilterOf();
  const params = new URLSearchParams();
  for (const k of ["customerId", "priority", "tagId", "q"]) if (boardFilter[k]) params.set(k, boardFilter[k]);
  for (const k of ["assignee", "teamId", "unassigned"]) if (ticketFilter[k]) params.set(k, ticketFilter[k]);
  // Dieselbe Auswahl wie die Liste (Review 2026-10-01, Befund 1): Filter aus der Adresse bzw. einer
  // Ansicht (SLA, fällig, nicht abgerechnet, Kategorie …) gelten auch hier; ein ausdrücklich gewählter
  // Status begrenzt die Spalten. Nur „aktiv" (Vorgabe jedes Umfangs) lässt wie bisher auch Gelöst und
  // Geschlossen stehen — das Board ordnet nach Status.
  const sel = boardSelection(ticketFilter, boardFilter);
  for (const [k, v] of sel.params) params.set(k, v);
  const facetQs = new URLSearchParams(params);
  // Begrenzt die Auswahl die Spalten (Status einer Ansicht), zählen die Chips nur diese (Live-Check B2).
  if (sel.statuses) facetQs.set("status", sel.statuses.join(","));
  // Ohne ausdrücklichen Status zählen die Zuständigkeits-Chips die aktiven Tickets — dieselbe Menge wie die Zahl der Seitenleiste
  // (sonst steht bei „Mir zugewiesen 0“ ein Chip „Meine 28“, weil das Archiv mitzählt).
  else facetQs.set("open", "1");
  facetQs.set("facets", "1");
  const facetsPromise = api(`/api/tickets?${facetQs}`).then((d) => d.facets).catch(() => null);
  // Eine Abfrage je Spalte: so stimmt der Zähler je Status auch dann, wenn eine Spalte länger ist
  // als eine Seite.
  const folded = boardFoldedStatuses(sel);
  const columns = await Promise.all(
    meta.statuses.map(async (status) => {
      if (sel.statuses && !sel.statuses.includes(status)) return { status, total: 0, tickets: [], outside: true };
      const qs = new URLSearchParams(params);
      qs.set("status", status);
      qs.set("sort", "priority");
      const data = await api(`/api/tickets?${qs}`);
      return { status, total: data.total, tickets: data.tickets.slice(0, BOARD_LIMIT), folded: folded.includes(status) };
    })
  );
  const totalAll = columns.reduce((s, c) => s + c.total, 0);
  const facets = await facetsPromise;

  // Werkzeugleiste wie in der Liste (Spec 1, Regel 3; seit dem Umbau 2026-09-30 kompakt, tokens.css
  // 11.8): oben die Zuständigkeitsleiste, dann Kunde, Priorität, Suche, der Tag-Filter unter
  // „Weitere Filter", „Zurücksetzen" nur bei aktivem Filter, rechts die Zahl. Liste · Board · Planung
  // sind die Reiter unter dem Kopf.
  const boardFiltered = filterDiffersFromScope();
  view.innerHTML = `
    ${respBarHtml(facets)}
    <form class="list-toolbar is-dense no-print" id="board-filter" role="search" aria-label="Board filtern">
      <div class="list-toolbar-filters">
        <label class="sr-only" for="b-customer">Kunde</label>
        <select id="b-customer">${customerOptionsHtml(boardFilter.customerId, { empty: "Alle Kunden" })}</select>
        <label class="sr-only" for="b-priority">Priorität</label>
        <select id="b-priority"><option value="">Alle Prioritäten</option>${meta.priorities.map((p) => `<option value="${p}" ${boardFilter.priority === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>
      </div>
      <div class="list-toolbar-search">
        <label class="sr-only" for="b-q">Suche</label>
        <input id="b-q" type="search" placeholder="Suchen: Titel, Text, Melder, T-1001" value="${escapeHtml(boardFilter.q)}">
      </div>
      <div class="list-toolbar-actions">
        ${tagsCache.length ? `<button type="button" class="btn btn-secondary btn-sm" id="b-more" aria-expanded="${!!boardFilter.tagId}" aria-controls="b-more-panel">Weitere Filter${boardFilter.tagId ? " (1)" : ""}</button>` : ""}
        ${boardFiltered ? `<button type="button" class="btn btn-ghost btn-sm" id="b-reset">Zurücksetzen</button>` : ""}
        ${boardCountHtml(columns)}
      </div>
    </form>
    ${tagsCache.length ? `<div class="filter-more${boardFilter.tagId ? "" : " hidden"}" id="b-more-panel"><div class="field-row">${field(`<label for="b-tag">Tag</label>`, `<select id="b-tag">${tagOptionsHtml(boardFilter.tagId, { empty: "Alle Tags" })}</select>`)}</div></div>` : ""}
    ${sel.note ? `<p class="hint board-help">Aus der Auswahl: ${escapeHtml(sel.note)}</p>` : ""}
    ${can("tickets.bearbeiten") ? `<p class="hint board-help" id="board-help">Karte ziehen oder mit der Tastatur: Karte mit Tab ansteuern, Pfeil links/rechts wählt die Zielspalte, Enter verschiebt, Escape bricht ab.</p>` : ""}
    <p class="sr-only" id="board-live" role="status" aria-live="polite"></p>
    ${totalAll === 0
      ? `<div class="empty-state"><h2>Keine Tickets für diesen Filter</h2><p>Das Board zeigt dieselben Tickets wie die Liste, nur nach Status sortiert. Filter anpassen${can("tickets.anlegen") ? " oder mit „Ticket anlegen“ oben rechts ein Ticket anlegen" : ""}.</p></div>`
      : `<div class="work-body is-fit board-body"><div class="board">
      ${columns.map((c) => `<section class="board-col" data-status="${c.status}" aria-labelledby="col-${c.status}">
        <h3 class="board-col-head" id="col-${c.status}">${STATUS_SIGN[c.status]} ${STATUS_LABELS[c.status]} <span class="badge">${c.total}</span></h3>
        ${!c.folded && !sel.statuses && c.status === "geschlossen" && c.total ? `<button type="button" class="btn btn-ghost btn-sm" id="b-hide-closed" aria-expanded="true">${STATUS_LABELS[c.status]} einklappen</button>` : ""}
        ${c.outside ? `<p class="muted board-col-empty">Nicht in dieser Auswahl.</p>` : c.folded ? `<p class="muted board-col-empty">${c.total === 0 ? "Keine Tickets." : `${c.total} ${c.total === 1 ? "Ticket" : "Tickets"} eingeklappt.`}</p>${c.total ? `<button type="button" class="btn btn-ghost btn-sm" id="b-show-closed" aria-expanded="false">${STATUS_LABELS[c.status]} einblenden</button>` : ""}` : c.tickets.length === 0 ? `<p class="muted board-col-empty">Keine Tickets.</p>` : `<ul class="board-list">${c.tickets.map(boardCardHtml).join("")}</ul>`}
        ${!c.folded && c.total > c.tickets.length ? `<p class="muted board-col-more">erste ${c.tickets.length} von ${c.total} angezeigt</p>` : ""}
      </section>`).join("")}
    </div></div>`}
  `;

  const apply = () => {
    ticketFilter = {
      ...ticketFilter,
      customerId: document.getElementById("b-customer").value,
      priority: document.getElementById("b-priority").value,
      tagId: document.getElementById("b-tag")?.value || "",
      q: document.getElementById("b-q").value.trim(),
      page: 1,
    };
    renderBoard();
  };
  view.querySelectorAll(".resp-chip").forEach((b) => b.addEventListener("click", () => {
    ticketFilter = { ...ticketFilter, ...toggleResp(b.dataset.key), page: 1 };
    saveListPrefs(ticketFilter);
    renderBoard();
  }));
  ["b-customer", "b-priority", "b-tag"].forEach((id) => document.getElementById(id)?.addEventListener("change", apply));
  document.getElementById("board-filter").addEventListener("submit", (e) => { e.preventDefault(); apply(); });
  let qTimer;
  document.getElementById("b-q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(apply, 350); });
  document.getElementById("b-reset")?.addEventListener("click", () => {
    ticketFilter = scopeBaseFilter();
    saveListPrefs(ticketFilter);
    renderBoard();
  });
  document.getElementById("b-hide-closed")?.addEventListener("click", () => { boardClosedOpen = false; renderBoard(); });
  document.getElementById("b-show-closed")?.addEventListener("click", () => { boardClosedOpen = true; renderBoard(); });
  document.getElementById("b-more")?.addEventListener("click", (e) => {
    const panel = document.getElementById("b-more-panel");
    const open = panel.classList.toggle("hidden") === false;
    e.currentTarget.setAttribute("aria-expanded", String(open));
  });

  wireBoard();
}

// Nach einer Aktion aus Liste oder Board (Sammelaktion, „Status ändern …", Ziehen, Tätigkeit aus dem
// Zeilenmenü) dieselbe Ansicht mit demselben Filter neu laden und den Scrollstand halten (Abnahme 2026-10-01,
// F5: render() wendete die Adresse neu an — Suche, Status-Segment und Chips waren danach weg). Sonst
// (Akte) wie bisher render().
async function refreshWorkView() {
  const onList = activeTab === "tickets" && !activeTicketId;
  if (!onList && activeTab !== "board") return render();
  const inner = view.querySelector(".ticket-table-wrap, .board");
  const innerTop = inner ? inner.scrollTop : 0;
  const lists = [...view.querySelectorAll(".board-list")].map((l) => l.scrollTop);
  const winY = window.scrollY;
  await (onList ? renderTickets() : renderBoard());
  const again = view.querySelector(".ticket-table-wrap, .board");
  if (again) again.scrollTop = innerTop;
  view.querySelectorAll(".board-list").forEach((l, i) => { if (lists[i]) l.scrollTop = lists[i]; });
  window.scrollTo(0, winY);
}

// Brett/Liste: der Server hat das Schließen wegen offener Pflicht-Aufgaben abgelehnt (409 tasks_open) — fragen,
// ob trotzdem. true = bestätigt; bei Abbruch (oder anderem Fehler) bleibt es bei der Fehlermeldung.
async function confirmMoveWithOpenTasks(err, status) {
  if (!err || !err.data || err.data.code !== "tasks_open" || !can("tickets.bearbeiten")) return false;
  const verb = status === "geloest" ? "lösen" : "schließen";
  return window.stackDialog.confirm(`${tasksOpenSentence(err.data.openTasks || 1)} Trotzdem ${verb}?`, { title: "Aufgaben noch offen", confirmLabel: `Trotzdem ${verb}` });
}

async function moveCard(ticketId, status, fromStatus, { confirmOpenTasks = false } = {}) {
  if (status === fromStatus) return;
  const live = document.getElementById("board-live");
  try {
    await api(`/api/tickets/${ticketId}`, { method: "PATCH", body: { status, ...(confirmOpenTasks ? { confirmOpenTasks: true } : {}) } });
    flash(`Ticket verschoben nach „${STATUS_LABELS[status]}“.`);
    boardPending = null;
    refreshWorkView();
  } catch (err) {
    // Offene Pflicht-Aufgaben der Vorlage (D3): einmal nachfragen, dann mit Bestätigung wiederholen.
    if (!confirmOpenTasks && (await confirmMoveWithOpenTasks(err, status))) return moveCard(ticketId, status, fromStatus, { confirmOpenTasks: true });
    if (live) live.textContent = `Verschieben fehlgeschlagen: ${err.message}`;
    flash(`Verschieben fehlgeschlagen: ${err.message}`, "warn");
    refreshWorkView();
  }
}

function wireBoard() {
  const live = document.getElementById("board-live");
  const cards = [...view.querySelectorAll(".board-card")];
  const statuses = meta.statuses;
  // Ohne „Tickets bearbeiten" (PATCH /api/tickets/:id) kein Ziehen und kein Verschieben per Tastatur — Enter
  // öffnet die Akte wie bisher (Abnahme 2026-10-01, F4).
  const canMove = can("tickets.bearbeiten");

  cards.forEach((card) => {
    const id = Number(card.dataset.id);
    const from = card.dataset.status;
    const hint = card.querySelector(".board-card-hint");
    if (!canMove) {
      card.addEventListener("keydown", (e) => { if (e.target === card && e.key === "Enter") { e.preventDefault(); navigate(`#/tickets/${id}`); } });
      return;
    }

    card.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", String(id));
      e.dataTransfer.effectAllowed = "move";
      card.classList.add("is-dragging");
    });
    card.addEventListener("dragend", () => card.classList.remove("is-dragging"));

    card.addEventListener("keydown", (e) => {
      // Tasten auf dem „⋯"-Knopf in der Karte gehören dem Knopf, nicht der Karte.
      if (e.target !== card) return;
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

  if (!canMove) return;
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
    <h2>Status ändern …</h2>
    <form id="move-form" class="stack">
      ${field(`<label for="mv-status">Neuer Status</label>`, `<select id="mv-status">${meta.statuses.map((s) => `<option value="${s}" ${s === fromStatus ? "selected" : ""}>${STATUS_SIGN[s]} ${STATUS_LABELS[s]}${s === fromStatus ? " (aktuell)" : ""}</option>`).join("")}</select>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Status ändern</button></div>
    </form>
  `);
  wireDialogForm(overlay, "#move-form", () => {
    const status = overlay.querySelector("#mv-status").value;
    overlay.remove();
    moveCard(ticketId, status, fromStatus);
  });
}

// Woher ein über `#/new?source=…` vorbelegtes Ticket kommt. Die Liste ist offen (jeder Wert wird
// angezeigt), diese hier bekommen nur eine deutsche Beschriftung und eine passende Kategorie.
const NEW_SOURCE_LABELS = { monitoring: "Monitoring", manual: "manuell", status: "Monitoring", doku: "Dokumentation", runbooks: "Runbooks", know: "Wissen", telefon: "Telefon (3CX)" };
const NEW_SOURCE_CATEGORY = { monitoring: "Störung", status: "Störung" };

// Vorbelegung des Kunden im Anlegen-Dialog: ausdrücklich übergeben → aktiver Kunde der Shell
// (Kundenchip) → Kundenfilter der Liste.
function defaultCustomerId(prefillId) {
  if (prefillId) return String(prefillId);
  const shell = window.stackShell && window.stackShell.customer;
  if (shell && shell.id) {
    const hit = customersCache.find((c) => c.centralId === shell.id && c.active !== false);
    if (hit) return String(hit.id);
  }
  return ticketFilter.customerId ? String(ticketFilter.customerId) : "";
}

// Anlegen (Spec 2.5): Kunde, Titel, Beschreibung, Priorität sichtbar; Kategorie, Vertrag,
// Zuständig, Melder, Fälligkeit, Vorlage und Gerät unter „Erweitert". Dazu der Schalter
// „Schon erledigt — Tätigkeit gleich erfassen": er blendet das Tätigkeitsformular ein, und das
// Absenden legt Ticket + Tätigkeit an und setzt „Gelöst" — in einer Transaktion auf dem Server.
//
// Bearbeiten (`existing`) nutzt denselben Dialog ohne Schalter, Vorlage und Gerät.
// `prefill` = { customerId, title, source } aus der Adresse (#/new?…) belegt nur Felder vor.
async function openTicketDialog(existing, template, prefill) {
  await Promise.all([loadCustomers(), loadUsers(), loadTeams().catch(() => []), loadTemplates().catch(() => []), loadActivityTypes().catch(() => ({}))]);
  if (customersCache.length === 0) {
    const overlay = openDialog(`<h2>Zuerst einen Kunden anlegen</h2><p>Jedes Ticket gehört zu einem Kunden. Es gibt noch keinen.</p><div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="button" class="btn btn-primary" id="dlg-customer">Kunden anlegen</button></div>`);
    overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
    overlay.querySelector("#dlg-customer").addEventListener("click", () => { overlay.remove(); openCustomerDialog(null); });
    return;
  }
  const p = prefill || {};
  const t = existing || (template ? { title: template.title, description: template.description, priority: template.priority, category: template.category } : {});
  if (!existing) {
    t.customerId = defaultCustomerId(p.customerId);
    if (p.title) t.title = p.title;
    if (p.description) t.description = p.description;
    if (p.reporterName) t.reporterName = p.reporterName;
    if (p.reporterEmail) t.reporterEmail = p.reporterEmail;
    if (!t.category && p.source && NEW_SOURCE_CATEGORY[p.source]) t.category = NEW_SOURCE_CATEGORY[p.source];
  }
  const handoffHint = !existing && p.handoffFrom && window.stackHandoffPrefill
    ? window.stackHandoffPrefill.noticeHtml(window.stackHandoff.sourceLabel(p.handoffFrom, window.stack && window.stack.appName), escapeHtml)
    : "";
  const sourceHint = handoffHint || (!existing && p.source
    ? `<p class="callout" role="status">Vorbelegt aus <strong>${escapeHtml(NEW_SOURCE_LABELS[p.source] || p.source)}</strong>. Bitte prüfen und ergänzen — angelegt wird das Ticket erst mit „Ticket anlegen“.</p>`
    : "");
  // „Erweitert" ist offen, wenn dort beim Bearbeiten schon etwas steht — sonst zu.
  const extrasFilled = !!((existing && (t.category || t.reporterName || t.reporterEmail || t.dueAt)) || p.reporterName || p.reporterEmail);
  const overlay = openDialog(`
    <h2>${existing ? "Ticket bearbeiten" : "Ticket anlegen"}</h2>
    ${existing ? "" : `<p class="dialog-subtitle muted">Leistung für einen Kunden</p>`}
    ${sourceHint}
    <form id="ticket-form" class="stack" novalidate data-search-selects>
      ${field(`<label for="tf-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="tf-customer" required>${customerOptionsHtml(t.customerId)}</select>`)}
      ${existing || activeTemplatesForNewTicket().length === 0 ? "" : field(`<label for="tf-template">Vorlage</label>`, `<select id="tf-template"><option value="">— keine —</option>${activeTemplatesForNewTicket().map((tp) => `<option value="${tp.id}" ${template && template.id === tp.id ? "selected" : ""}>${escapeHtml(tp.name)}${tp.checklist.length ? ` (${tp.checklist.length} ${tp.checklist.length === 1 ? "Aufgabe" : "Aufgaben"})` : ""}</option>`).join("")}</select>`, `<span class="hint" id="tf-template-hint">Füllt leere Felder vor und legt die Aufgaben der Vorlage an.</span>`)}
      ${field(`<label for="tf-title">Titel <span aria-hidden="true">*</span></label>`, `<input id="tf-title" required maxlength="200" value="${escapeHtml(t.title || "")}" placeholder="Kurz: worum geht es?">`)}
      ${field(`<label for="tf-description">Beschreibung</label>`, `<textarea id="tf-description" rows="4" maxlength="20000">${escapeHtml(t.description || "")}</textarea>`)}
      ${existing ? "" : `<div class="field-row">
        ${field(`<label for="tf-priority">Priorität</label>`, `<select id="tf-priority">${meta.priorities.map((pr) => `<option value="${pr}" ${(t.priority || "normal") === pr ? "selected" : ""}>${PRIORITY_LABELS[pr]}</option>`).join("")}</select>`)}
        ${field(`<label for="tf-assignee">Zuständig</label>`, `<select id="tf-assignee">${userOptionsHtml(t.assignee || me.username)}</select>`)}
      </div>`}
      <details class="fold" id="tf-more"${extrasFilled ? " open" : ""}>
        <summary>Erweitert <span class="fold-count">Kategorie, Vertrag, ${existing ? "" : "Team, "}Melder, Fälligkeit${existing ? "" : ", Gerät"}</span></summary>
        <div class="fold-body stack">
          <div class="field-row">
            ${field(`<label for="tf-category">Kategorie</label>`, `<input id="tf-category" list="tf-categories" maxlength="60" value="${escapeHtml(t.category || "")}" placeholder="Störung"><datalist id="tf-categories">${categoryOptionsHtml()}</datalist>`)}
            ${field(`<label for="tf-contract">Vertrag</label>`, `<select id="tf-contract"><option value="">— automatisch (erster aktiver Vertrag) —</option></select>`)}
          </div>
          <div class="field-row">
            ${existing || teamsCache.length === 0 ? "" : field(`<label for="tf-team">Team</label>`, `<select id="tf-team">${teamOptionsHtml(t.teamId || "")}</select>`)}
            ${field(`<label for="tf-due">Fälligkeitsdatum</label>`, `<input id="tf-due" type="date" value="${t.dueAt ? localIsoDay(new Date(t.dueAt)) : ""}">`)}
          </div>
          <div class="field-row">
            ${field(`<label for="tf-reporter">Melder (Name)</label>`, `<input id="tf-reporter" maxlength="200" value="${escapeHtml(t.reporterName || "")}">`)}
            ${field(`<label for="tf-reporter-email">Melder (E-Mail)</label>`, `<input id="tf-reporter-email" type="email" maxlength="254" value="${escapeHtml(t.reporterEmail || "")}">`)}
          </div>
          ${existing ? "" : field(`<label for="tf-device">Gerät</label>`, `<select id="tf-device" disabled><option value="">— keins —</option></select>`, `<span class="hint" id="tf-device-hint">Aus der IT-Dokumentation des Kunden.</span>`)}
        </div>
      </details>
      ${existing ? "" : `<div class="done-toggle">
        <label class="switch-line"><input type="checkbox" id="tf-done" role="switch" aria-controls="tf-activity"> <span><strong>Schon erledigt</strong> — Tätigkeit gleich erfassen</span></label>
        <div class="stack hidden" id="tf-activity" role="group" aria-label="Tätigkeit">
          <div class="field-row">
            ${field(`<label for="tfa-type">Abrechnungsart</label>`, `<select id="tfa-type">${activityOptionsHtml(lastActivityTypeChoice || "AZ0")}</select>`)}
            ${subcategoryFieldHtml("tfa", lastSubcategoryChoice || "remote")}
          </div>
          <div class="field-row">
            ${durationFieldHtml("tfa", "")}
          </div>
          ${field(`<label for="tfa-desc">Beschreibung der Tätigkeit <span aria-hidden="true">*</span></label>`, `<textarea id="tfa-desc" rows="2" maxlength="2000" placeholder="Was wurde getan? Steht so im Leistungsnachweis."></textarea>`)}
          ${subjectControlHtml("tfa")}
          <p class="hint">Das Ticket wird mit dieser Tätigkeit angelegt und gleich auf „Gelöst“ gesetzt.</p>
        </div>
      </div>`}
      ${existing ? `<div class="stack hidden" id="tf-move-wrap">
        <label class="check"><input type="checkbox" id="tf-move"> Bestehende, noch nicht abgerechnete Tätigkeiten und Material mitnehmen</label>
        <p class="hint">Ohne Haken bleiben sie beim bisherigen Kunden bzw. Vertrag (Kontingent und Nachweise vergangener Monate ändern sich nicht). Neue Einträge gehen immer auf den neuen.</p>
      </div>` : ""}
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("tf") : `<div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="tf-submit">Ticket anlegen</button>
      </div>`}
    </form>
  `);
  const customerSel = overlay.querySelector("#tf-customer");
  const contractSel = overlay.querySelector("#tf-contract");
  const deviceSel = overlay.querySelector("#tf-device");
  const typeSel = overlay.querySelector("#tfa-type");
  // Übergabe ohne Betreff (Assistent: „Lege ein Ticket zu diesem Gerät an“, kein Problem genannt): Kunde und
  // Gerät stehen schon, der Mensch tippt jetzt den Titel — der Fokus gehört ins Titelfeld, nicht ins erste Feld.
  if (!existing && p.handoffFrom && !t.title) overlay.querySelector("#tf-title").focus();
  let typeTouched = false;
  typeSel?.addEventListener("change", () => { typeTouched = true; });
  // Bearbeiten: die Mitnahme-Wahl erscheint erst, wenn Kunde oder Vertrag wirklich wechseln.
  const moveWrap = overlay.querySelector("#tf-move-wrap");
  const syncMoveChoice = () => {
    if (!moveWrap) return;
    const changed = String(customerSel.value) !== String(t.customerId) || (contractSel.value && String(contractSel.value) !== String(t.contractId || ""));
    moveWrap.classList.toggle("hidden", !changed);
  };
  customerSel.addEventListener("change", syncMoveChoice);
  contractSel.addEventListener("change", syncMoveChoice);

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
    } catch {
      /* ohne Vertragsliste bleibt „automatisch" */
    }
  }
  // Vorgabe-Zeitart folgt dem Vertrag (gewählter oder erster aktiver), solange der Nutzer die
  // Zeitart nicht selbst angefasst hat.
  async function refreshDefaultType() {
    if (!typeSel || typeTouched) return;
    let contractId = contractSel.value;
    if (!contractId && customerSel.value) {
      try {
        const first = (await api(`/api/contracts?customerId=${customerSel.value}`)).contracts.find((c) => c.active);
        contractId = first ? first.id : "";
      } catch { contractId = ""; }
    }
    try {
      const r = await loadActivityTypes({ contractId: contractId || null });
      if (!typeTouched && r.default) typeSel.innerHTML = activityOptionsHtml(r.default.code);
    } catch { /* Vorgabe bleibt */ }
  }
  // preselectKey (Geräteakte, Paket T2 2026-09-24): kommt nur beim ersten Aufruf aus `#/new?device=`
  // — ein Kundenwechsel danach ruft loadDevices() ohne Argument auf, die Vorauswahl gilt also nur
  // für den Kunden, mit dem der Dialog geöffnet wurde (für jeden anderen Kunden wäre der Schlüssel
  // ohnehin falsch).
  async function loadDevices(preselectKey) {
    if (!deviceSel) return;
    deviceSel.innerHTML = `<option value="">— keins —</option>`;
    deviceSel.disabled = true;
    const hint = overlay.querySelector("#tf-device-hint");
    const customer = customersCache.find((c) => String(c.id) === String(customerSel.value));
    if (!customer) return;
    try {
      const data = await api(`/api/customers/${customer.id}/devices`);
      if (!data.available || data.devices.length === 0) {
        hint.textContent = data.available ? "In der IT-Dokumentation ist für diesen Kunden kein Gerät hinterlegt." : "IT-Dokumentation nicht angebunden oder nicht erreichbar.";
        return;
      }
      deviceSel.innerHTML += data.devices.map((d, i) => `<option value="${i}">${escapeHtml([d.name, d.type].filter(Boolean).join(" · "))}</option>`).join("");
      deviceSel._devices = data.devices;
      deviceSel.disabled = false;
      hint.textContent = "Aus der IT-Dokumentation des Kunden.";
      if (preselectKey) {
        const idx = data.devices.findIndex((d) => d.key === preselectKey);
        if (idx >= 0) {
          deviceSel.value = String(idx);
          const more = overlay.querySelector("#tf-more");
          if (more) more.open = true;
        }
      }
    } catch {
      hint.textContent = "IT-Dokumentation nicht erreichbar.";
    }
  }
  function loadActivitySubjects() {
    // Erst geladen, wenn „Schon erledigt" an ist (siehe unten) — dann bei jedem Kundenwechsel neu.
    if (!overlay.querySelector("#tfa-subject") || !overlay.querySelector("#tf-done").checked) return;
    const field2 = overlay.querySelector("#tfa-subject-field");
    field2.outerHTML = subjectControlHtml("tfa");
    wireSubjectControl(overlay, "tfa", customerSel.value ? `/api/customers/${customerSel.value}/subjects` : null, null);
  }
  customerSel.addEventListener("change", async () => {
    await loadContractOptions();
    loadDevices();
    loadActivitySubjects();
    refreshDefaultType();
  });
  contractSel.addEventListener("change", refreshDefaultType);
  await loadContractOptions();
  loadDevices(!existing ? p.deviceKey : null);

  // Vorlage: füllt nur leere Felder, damit nichts Getipptes verloren geht.
  overlay.querySelector("#tf-template")?.addEventListener("change", (e) => {
    const tp = templatesCache.find((x) => String(x.id) === e.target.value);
    if (!tp) return;
    const setIfEmpty = (sel, value) => { const el = overlay.querySelector(sel); if (el && !el.value && value) el.value = value; };
    setIfEmpty("#tf-title", tp.title);
    setIfEmpty("#tf-description", tp.description);
    setIfEmpty("#tf-category", tp.category);
    const prio = overlay.querySelector("#tf-priority");
    if (prio && prio.value === "normal" && tp.priority) prio.value = tp.priority;
    // Gruppe der Vorlage (D3): nur, wenn die Auswahl noch leer ist.
    setIfEmpty("#tf-team", tp.teamId ? String(tp.teamId) : "");
    const bits = [`${tp.checklist.length} ${tp.checklist.length === 1 ? "Aufgabe" : "Aufgaben"}`];
    if (tp.tags.length) bits.push(`die Tags ${tp.tags.map((x) => x.name).join(", ")}`);
    if (tp.teamName) bits.push(`das Team ${tp.teamName}`);
    overlay.querySelector("#tf-template-hint").textContent = `Übernommen werden ${bits.join(", ")}.${tp.requireChecklistBeforeClose && tp.checklist.length ? " Die Aufgaben müssen vor dem Schließen erledigt sein." : ""}`;
  });

  // „Schon erledigt": Tätigkeitsfelder ein-/ausblenden, Knopf sagt, was passiert.
  const doneBox = overlay.querySelector("#tf-done");
  if (doneBox) {
    wireActivityFields(overlay, "tfa");
    let subjectsWired = false;
    doneBox.addEventListener("change", () => {
      const on = doneBox.checked;
      overlay.querySelector("#tf-activity").classList.toggle("hidden", !on);
      overlay.querySelector("#tf-submit").textContent = on ? "Anlegen und als gelöst erfassen" : "Ticket anlegen";
      if (on && !subjectsWired) {
        subjectsWired = true;
        wireSubjectControl(overlay, "tfa", customerSel.value ? `/api/customers/${customerSel.value}/subjects` : null, null);
        refreshDefaultType();
      }
      if (on) overlay.querySelector("#tfa-dur").focus();
    });
  }

  // Bestehendes Ticket: Titel, Beschreibung, Kategorie, Melder-Name und Fälligkeit speichern sich
  // selbst. Kunde, Vertrag (SLA-Neuberechnung, Mitnahme von Zeiten/Material) und Melder-E-Mail
  // (Benachrichtigungen) erst mit „Fertig"; bis dahin gehen die bisherigen Werte mit — kein Vertrag
  // heißt: der bisherige bleibt stehen.
  if (existing) {
    const HOLD = "#tf-customer, #tf-contract, #tf-reporter-email, #tf-move";
    const form = overlay.querySelector("#ticket-form");
    const readTicketEdit = () => {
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
      const move = overlay.querySelector("#tf-move");
      if (move && move.checked && !overlay.querySelector("#tf-move-wrap").classList.contains("hidden")) body.moveEntries = true;
      return body;
    };
    const held = deferredValues(() => ({ customerId: String(t.customerId), contractId: null, reporterEmail: t.reporterEmail || "" }), ["customerId", "contractId", "reporterEmail"]);
    wireAutosaveDialog(overlay, "#ticket-form", {
      deferred: HOLD,
      validate: ({ final }) => {
        if (final && !customerSel.value) return "Kunde: bitte einen Kunden wählen.";
        if (!overlay.querySelector("#tf-title").value.trim()) return "Titel: erforderlich.";
        return formValidityMessage(form, final ? "" : HOLD);
      },
      save: async ({ final }) => {
        const body = held.apply(readTicketEdit(), final);
        if (!final) delete body.moveEntries;
        await api(`/api/tickets/${existing.id}`, { method: "PUT", body, headers: { "X-Autosave": "1" } });
        held.commit(body);
      },
      afterClose: () => render(),
    });
    return;
  }
  wireDialogForm(overlay, "#ticket-form", async () => {
    if (!customerSel.value) { stackDialog.fieldError(overlay, "Bitte einen Kunden wählen.", customerSel); return; }
    if (!overlay.querySelector("#tf-title").value.trim()) { stackDialog.fieldError(overlay, "Titel erforderlich.", overlay.querySelector("#tf-title")); return; }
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
    body.priority = overlay.querySelector("#tf-priority").value;
    body.assignee = overlay.querySelector("#tf-assignee").value;
    const teamSel = overlay.querySelector("#tf-team");
    if (teamSel && teamSel.value) body.teamId = Number(teamSel.value);
    const templateId = overlay.querySelector("#tf-template")?.value;
    if (templateId) body.templateId = Number(templateId);
    if (deviceSel && deviceSel.value !== "" && deviceSel._devices) {
      const d = deviceSel._devices[Number(deviceSel.value)];
      // key/source: Geräteakte (Paket T 2026-09-24) — ohne sie verlinkt die Ticketakte später auf
      // g<deviceId>, was für ein Schrankgerät (r<id>) das falsche Gerät wäre.
      if (d) body.deviceRef = { deviceId: d.deviceId, customerCentralId: d.customerCentralId, name: d.name, key: d.key, source: d.source };
    }
    if (doneBox && doneBox.checked) {
      const a = readActivity(overlay, "tfa", { withExtras: false });
      if (a.error) { stackDialog.fieldError(overlay, a.error); return; }
      body.activity = a.value;
      lastActivityTypeChoice = a.value.activityType || lastActivityTypeChoice;
    }
    // Ein frisch angelegtes Ticket wird direkt geöffnet — es ist der nächste Handgriff.
    const created = await api("/api/tickets", { method: "POST", body });
    overlay.remove();
    if (body.activity) flash(`${created.label} angelegt, Tätigkeit erfasst und auf „Gelöst“ gesetzt.`);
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
  return `<a href="#/eingang/formulare">${name}</a>`;
}
// Gerät als Link in die Geräteakte (doku, Paket T 2026-09-24) statt nur als Text — `key` ist der
// eindeutige Schlüssel (`g<id>`/`r<id>`, siehe lib/doku-devices.js sanitizeRef). Ein Ticket, das
// vor der Geräteakte einem Gerät zugeordnet wurde, hat noch kein `key`-Feld im gespeicherten JSON
// (sanitizeRef normiert nur beim Schreiben, ein Altbestand wird beim Lesen nicht nachträglich
// angefasst) — dieselbe Rückwärtskompatibilitätsregel wie dort: ohne `key` gilt `g<deviceId>`.
function deviceLinkHtml(t) {
  if (!t.deviceRef) return '<span class="muted">keins</span>';
  const name = escapeHtml(t.deviceRef.name);
  const key = t.deviceRef.key || `g${t.deviceRef.deviceId}`;
  const url = t.customerCentralId ? moduleUrl("doku", "/#/geraet", { customer: t.customerCentralId, device: key }) : null;
  return url ? `<a href="${url}">${name}</a>` : name;
}
// Wiederkehrende Störungen (Paket D2, public/recurrences.js): Eltern-Chip, Marker und Kinder-Tabelle.
function recurrenceCardsHtml(t) {
  const R = window.ticketsRecurrence;
  if (!R) return "";
  const canEdit = can("tickets.bearbeiten");
  return `${R.parentHtml(t, { canEdit })}${R.markerHtml(t.recurrence, { canEdit, fmt: fmtDate })}${R.childrenHtml(t, { fmt: fmtDate })}`;
}
function problemEventText(p) {
  const other = p.other != null ? `T-${p.other}` : "einem Problem-Ticket";
  if (p.aktion === "eingehaengt") return `Als Einzelfall an Problem-Ticket ${other} gehängt`;
  if (p.aktion === "einzelfall") return `Einzelfall ${other} angehängt`;
  if (p.aktion === "ausgehaengt") return `Vom Problem-Ticket ${other} gelöst`;
  if (p.aktion === "einzelfall_entfernt") return `Einzelfall ${other} entfernt`;
  if (p.aktion === "mitgeloest") return `Mit Problem-Ticket ${other} ${p.status === "geschlossen" ? "geschlossen" : "gelöst"}`;
  return `Problem-Ticket ${other}`;
}
// Karte „Gerät“ in der rechten Spalte (Paket rmm-im-ticket, D4; Markup und Adressen in device-card.js):
// Zustand des Geräts aus doku und Knöpfe, die als Übergabe in doku weiterführen. Die Karte entsteht
// sofort mit Ladezustand und wird nach der Antwort von GET /api/tickets/:id/device-brief ersetzt.
function deviceCardHtml(t, result) {
  if (!t.deviceRef || !window.ticketDeviceCard) return "";
  return window.ticketDeviceCard.cardHtml({
    ticket: { id: t.id, number: t.number, deviceKey: t.deviceRef.key || `g${t.deviceRef.deviceId}`, deviceName: t.deviceRef.name || "", customerCentralId: t.customerCentralId || "" },
    result,
    base: window.stack && window.stack.url ? window.stack.url("doku") : null,
    escape: escapeHtml,
    fmt: window.stackFormat,
  });
}
async function loadDeviceCard(t) {
  if (!document.getElementById("ticket-device-card")) return;
  let result;
  try {
    result = await api(`/api/tickets/${t.id}/device-brief`);
  } catch {
    result = { available: false, degraded: true, word: "Gerätedaten gerade nicht verfügbar" };
  }
  const card = document.getElementById("ticket-device-card");
  if (!card || String(activeTicketId) !== String(t.id)) return; // inzwischen eine andere Akte
  card.outerHTML = deviceCardHtml(t, result);
  document.querySelectorAll("#ticket-device-card [data-device-why]").forEach((b) => b.addEventListener("click", () => window.stackDialog.warn(b.dataset.deviceWhy)));
}
// Alarm → Ticket (Paket alarm-ticket): woher das Ticket kam. Zustand mit Zeichen UND Wort, nicht
// nur Farbe; der Link führt zurück zum Alarm (Monitor in status, Alarm in doku, Watchlist in lookup).
const ALERT_STATE_HTML = { firing: '<span class="st-text st-crit">! ausgelöst</span>', resolved: '<span class="st-text st-ok">✓ erholt</span>' };
function alertOriginHtml(t) {
  if (!t.alerts || !t.alerts.length) return "";
  const grouped = t.alerts.some((a) => a.grouped);
  const items = t.alerts.map((a) => `<li>${ALERT_STATE_HTML[a.state] || escapeHtml(a.state)} <strong>${escapeHtml(a.title)}</strong>${a.ref ? ` · ${escapeHtml(a.ref)}` : ""}
      <span class="muted">· ${escapeHtml(a.sourceLabel)} · ${escapeHtml(a.severityLabel)}${a.fireCount > 1 ? ` · ${a.fireCount}× ausgelöst` : ""} · zuletzt ${fmtDate(a.lastAt)}${a.resolvedAt && a.state === "resolved" ? `, erholt ${fmtDate(a.resolvedAt)}` : ""}</span>
      ${a.url ? `<a href="${escapeHtml(a.url)}">Zum Alarm</a>` : ""}</li>`).join("");
  return `<div class="callout ${t.alerts.some((a) => a.state === "firing") ? "callout-warn" : "callout-ok"} alert-origin" aria-label="Alarm">
    <p><strong>${grouped ? "Gesammelte Alarme (Sturmschutz)" : "Aus Alarm entstanden"}</strong></p>
    <ul>${items}</ul>
  </div>`;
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

// --- Zeilenmenü (shared/row-menu.js): Rechtsklick und „⋯" in Liste, Übersicht und Board ---------
// Öffnen / neuer Tab / Link kopieren kommen vom gemeinsamen Menü; hier nur, was ein Ticket
// zusätzlich kann. Die Daten der zuletzt gezeichneten Tickets liegen in ticketsById, weil das Menü
// nur die Zeile (data-id) bekommt.
const ticketsById = new Map();
function rememberTickets(list) {
  for (const t of list) ticketsById.set(String(t.id), t);
}
function rowMenuButtonHtml(label) {
  return window.stackRowMenu ? window.stackRowMenu.buttonHtml(label) : "";
}
function addActivityFromList(t) {
  openActivityDialog({ ticketId: t.id, ticketLabel: `${t.label} · ${t.title}`, onSaved: () => { flash(`Tätigkeit zu ${t.label} erfasst.`); refreshWorkView(); } });
}
async function startTimerFromList(t) {
  try {
    if (timerState) {
      if (!(await confirmDialog(`Es läuft schon eine Zeitmessung. Stoppen und für ${t.label} neu starten?`, "Neu starten"))) return;
      // Beim Umstellen von der Liste aus nicht zum alten Ticket wegnavigieren — nur der Dialog
      // dafür öffnet sich, das Umstellen selbst bleibt auf der Liste.
      await stopTimerAndLog({ thenOpenTicket: false });
    }
    await api(`/api/tickets/${t.id}/timer/start`, { method: "POST" });
    await refreshTimerBar();
    flash(`Zeitmessung für ${t.label} läuft.`);
  } catch (err) {
    flash(err.message, "warn");
  }
}
if (window.stackRowMenu) {
  window.stackRowMenu.define("ticket", (row) => {
    const t = ticketsById.get(row.dataset.id);
    if (!t) return [];
    const central = (customersCache.find((c) => c.id === t.customerId) || {}).centralId || null;
    const deviceKey = t.deviceRef ? t.deviceRef.key || `g${t.deviceRef.deviceId}` : null;
    return [
      can("zeiten.erfassen") && { label: "Tätigkeit erfassen", run: () => addActivityFromList(t) },
      can("zeiten.erfassen") && { label: "Zeit messen", run: () => startTimerFromList(t) },
      can("tickets.bearbeiten") && { label: "Status ändern …", run: () => openMoveDialog(t.id, t.status) },
      central && { label: "Kundenakte öffnen", href: moduleUrl("customers", `/#/kunden/${encodeURIComponent(central)}`) },
      central && { label: "IT-Dokumentation des Kunden", href: moduleUrl("doku", "/#/it-doku", { customer: central }) },
      central && deviceKey && { label: "Gerät in der Dokumentation", href: moduleUrl("doku", "/#/geraet", { customer: central, device: deviceKey }) },
    ];
  });
}

// Hinweis der Auto-Speicherung, der eine Neuzeichnung der Ticketakte überlebt (patch() ruft
// render(), das die Ansicht neu baut — sonst wäre die Rückmeldung sofort wieder weg).
let pendingAutosave = null;
// Rückmeldung am Feld (TK-04): nach dem Speichern steht „✓ gespeichert“ hinter dem geänderten Feld, bei einem Fehler
// „✕ nicht gespeichert“ — immer Zeichen und Wort. { selector, ok } wartet auf das neu gezeichnete Feld.
let pendingFieldMark = null;
const PATCH_FIELD_SELECTORS = { status: "#td-status", assignee: "#td-assignee", teamId: "#td-team", priority: "#td-priority", projectId: "#td-project", contactCentralId: "#td-contact", portalMode: "#td-portal-mode" };
function patchFieldSelector(body) {
  const key = Object.keys(body || {}).find((k) => PATCH_FIELD_SELECTORS[k]);
  return key ? PATCH_FIELD_SELECTORS[key] : "";
}
function markField(selector, ok) {
  const el = selector && document.querySelector(selector);
  if (!el) return;
  document.querySelectorAll(".field-state").forEach((n) => n.remove());
  const mark = document.createElement("span");
  mark.className = `autosave-status field-state is-${ok ? "saved" : "error"} no-print`;
  mark.setAttribute("role", "status");
  mark.textContent = ok ? "✓ gespeichert" : "✕ nicht gespeichert";
  el.insertAdjacentElement("afterend", mark);
  if (ok) setTimeout(() => mark.remove(), 5000);
}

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

// Ticketakte (Spec 2.4). Kopf: Brotkrume, H1 Titel, Status + Priorität; rechts „Tätigkeit
// erfassen", „Zeit messen"/„Stoppen" und das Mehr-Menü. Darunter EINE Faktenzeile (inline
// änderbar). Hauptspalte: Beschreibung → Tätigkeiten → Kommunikation → eingeklappt Checkliste,
// Anhänge, Verknüpfte Tickets, Verlauf. Seitenspalte schmal: Melder/Details, SLA, Wissen, Runbook,
// Statuslink.
// Kunden-/Vertragswechsel: was an Zeiten und Material mitging oder beim bisherigen Kunden blieb.
function entryMoveText(p) {
  const parts = [];
  if (p.zeitenMitgenommen) parts.push(`${p.zeitenMitgenommen} Tätigkeit(en) mitgenommen`);
  if (p.materialMitgenommen) parts.push(`${p.materialMitgenommen} Material mitgenommen`);
  if (p.zeitenGeblieben) parts.push(`${p.zeitenGeblieben} Tätigkeit(en) beim bisherigen Kunden/Vertrag geblieben`);
  if (p.materialGeblieben) parts.push(`${p.materialGeblieben} Material beim bisherigen Kunden geblieben`);
  return parts.length ? ` (${parts.join(", ")})` : "";
}
const TICKET_FIELD_LABELS = { kunde: "Kunde", vertrag: "Vertrag", titel: "Titel", kategorie: "Kategorie", melder: "Melder", melderMail: "Melder-E-Mail", faellig: "Fällig" };
function ticketChangedText(p) {
  const f = p.felder || {};
  const parts = Object.keys(TICKET_FIELD_LABELS).filter((k) => f[k]).map((k) => {
    const show = (v) => (v == null || v === "" ? "—" : k === "faellig" ? fmtDate(v) : String(v));
    return `${TICKET_FIELD_LABELS[k]}: ${show(f[k].from)} → ${show(f[k].to)}`;
  });
  if (f.beschreibung) parts.push("Beschreibung geändert");
  return `Ticket bearbeitet: ${parts.join("; ") || "ohne sichtbare Änderung"}${entryMoveText(p)}`;
}

// Verlaufstexte der Alarm-Ereignisse (lib/alerts.js) und der Portal-Aktionen (lib/portal-internal.js).
// test/event-texts.test.js gleicht jede Ereignisart, die der Server anlegen kann, mit eventTextFor ab.
const ALERT_SOURCE_WORDS = { status: "Monitoring", "doku-rmm": "Dokumentation", lookup: "Watchlist", sammel: "Sammelticket" };
// Melder-Namen, die Alarm-Tickets früher mit Kürzel („<Name> (<Kürzel>)“) oder als „Dokumentation (RMM)“ gespeichert haben:
// nur Anzeige, die Daten bleiben. Das Kürzel in der Klammer bestimmt die Quelle.
const LEGACY_REPORTER_RE = /^(?:Monitoring|RMM|Dokumentation|Watchlist) \((status|doku|lookup|RMM)\)$/;
const LEGACY_REPORTER_SOURCE = { status: "status", doku: "doku-rmm", RMM: "doku-rmm", lookup: "lookup" };
function reporterShown(name) {
  const m = LEGACY_REPORTER_RE.exec(String(name || ""));
  return m ? ALERT_SOURCE_WORDS[LEGACY_REPORTER_SOURCE[m[1]]] : name;
}
const ALERT_SEVERITY_WORDS = { critical: "kritisch", error: "Fehler", warning: "Warnung", info: "Hinweis" };
function alertEventSuffix(p) {
  const parts = [];
  if (p.quelle) parts.push(`Quelle ${ALERT_SOURCE_WORDS[p.quelle] || p.quelle}`);
  if (p.schwere) parts.push(`Schwere ${ALERT_SEVERITY_WORDS[p.schwere] || p.schwere}`);
  return parts.length ? ` (${parts.join(", ")})` : "";
}
function eventTextFor(e) {
  const p = e.payload || {};
  if (e.kind === "created") return `Ticket angelegt (${SOURCE_LABELS[p.source] || p.source || "intern"}, Priorität ${PRIORITY_LABELS[p.priority] || p.priority || "—"})`;
  if (e.kind === "call") return `Anruf ${p.richtung === "ausgehend" ? "an" : "von"} ${p.nummer || "unbekannt"} (${({ Inbound: "eingehend", Outbound: "ausgehend", Missed: "verpasst", Notanswered: "nicht angenommen" })[p.art] || p.art}${p.dauerSekunden ? `, ${Math.floor(p.dauerSekunden / 60)}:${String(p.dauerSekunden % 60).padStart(2, "0")} min` : ""}${p.nebenstelle ? `, Nebenstelle ${p.nebenstelle}` : ""}) protokolliert`;
  if (e.kind === "geloescht") return "In den Papierkorb gelegt";
  if (e.kind === "wiederhergestellt") return "Aus dem Papierkorb wiederhergestellt";
  if (e.kind === "call_booked") return `Tätigkeit aus Anruf erfasst (${p.minutes} Minuten)`;
  if (e.kind === "status") return `Status ${STATUS_LABELS[p.from] || p.from || "—"} → ${STATUS_LABELS[p.to] || p.to}${p.auto ? " (automatisch)" : ""}${p.offeneAufgaben ? ` – trotz ${p.offeneAufgaben} offener ${p.offeneAufgaben === 1 ? "Aufgabe" : "Aufgaben"}` : ""}`;
  if (e.kind === "assignee") return `Zuständig: ${userLabel(p.from)} → ${userLabel(p.to)}`;
  if (e.kind === "team") return `Team: ${p.from || "keine"} → ${p.to || "keine"}`;
  if (e.kind === "project") return `Projekt: ${p.from || "keins"} → ${p.to || "keins"}${p.deleted ? " (Projekt gelöscht)" : ""}${p.customerChanged ? " (Kundenwechsel)" : ""}`;
  if (e.kind === "priority") return `Priorität ${PRIORITY_LABELS[p.from] || p.from} → ${PRIORITY_LABELS[p.to] || p.to}${p.auto ? ` (Regel „${p.regel || "automatisch"}“)` : ""}`;
  if (e.kind === "link") return `Verknüpft mit T-${p.other} (${LINK_KIND_LABELS[p.kind] || p.kind})`;
  if (e.kind === "problem") return problemEventText(p);
  if (e.kind === "merge") return p.richtung === "ziel" ? `T-${p.other} wurde hier eingegliedert (${p.comments} Kommentar(e), ${p.times} Tätigkeit(en)${p.materials ? `, ${p.materials} Material(ien)` : ""}${p.appointments ? `, ${p.appointments} Termin(e)` : ""})` : `In T-${p.other} zusammengeführt`;
  if (e.kind === "automation") {
    const steps = Array.isArray(p.schritte) && p.schritte.length ? `: ${p.schritte.join("; ")}` : "";
    const lead = ({ wartet: "wartet, danach laufen die weiteren Schritte", fortgesetzt: "hat nach der Wartezeit weitergemacht", abgebrochen: "wurde nach der Wartezeit abgebrochen", gebremst: "wurde gebremst (Rate-Bremse)", fehler: "hatte einen Fehler" })[p.ergebnis] || "hat gegriffen";
    return `Automatisierungsregel „${p.name}“ ${lead}${steps}`;
  }
  if (e.kind === "wartungsplan") return `Aus Wiederkehrendes Ticket „${p.name}“ (${p.takt || ""})`;
  if (e.kind === "device") {
    if (p.removed) return `Gerätezuordnung entfernt${p.from ? `: ${p.from}` : ""}`;
    return p.from ? `Gerät gewechselt: ${p.from} → ${p.name}` : `Gerät zugeordnet: ${p.name}`;
  }
  if (e.kind === "public_reply") return p.quelle === "portal" ? `Antwort über das Kundenportal${p.author ? ` (${p.author})` : ""}` : "Antwort des Melders über den Statuslink";
  if (e.kind === "customer") return `Kunde geändert${p.von || p.nach ? `: ${p.von || "—"} → ${p.nach || "—"}` : ""}${entryMoveText(p)}`;
  if (e.kind === "ticket_changed") return ticketChangedText(p);
  if (e.kind === "tag") return p.added ? "Tag hinzugefügt" : "Tag entfernt";
  if (e.kind === "template") return `Aus Vorlage „${p.name}“ angelegt`;
  if (e.kind === "task") return p.done ? `✓ Aufgabe erledigt: ${p.text}` : `Aufgabe wieder geöffnet: ${p.text}`;
  if (e.kind === "tasks_template") return `${p.count === 1 ? "1 Aufgabe" : `${p.count} Aufgaben`} aus Vorlage „${p.name}“ hinzugefügt`;
  if (e.kind === "mail_in") return `Aus einer E-Mail angelegt${p.postfach ? ` (Postfach „${p.postfach}“${p.regel ? `, Regel „${p.regel}“` : ""})` : p.regel ? ` (Regel „${p.regel}“)` : ""}`;
  if (e.kind === "mail_in_mismatch") return `Betreff nannte T-${p.betreffNummer}, Absender gehört aber nicht zu diesem Vorgang — als neuer Vorgang angelegt`;
  if (e.kind === "mail_attachment_rejected") return `Anhang „${p.filename}“ nicht übernommen: Inhalt passt nicht zur Dateiendung`;
  if (e.kind === "portal_created") return `Über das Kundenportal angelegt${p.contactName ? ` von ${p.contactName}` : ""}`;
  if (e.kind === "portal_visible") return p.to ? "Im Kundenportal sichtbar gemacht" : "Im Kundenportal wieder unsichtbar gemacht";
  if (e.kind === "mail_unverified") return "E-Mail mit nicht verifiziertem Absender angehängt (keine Statusänderung)";
  if (e.kind === "portal_mode") return `Im Kundenportal: ${PORTAL_MODE_LABELS[p.from] || p.from} → ${PORTAL_MODE_LABELS[p.to] || p.to}`;
  if (e.kind === "folgevorgang") return p.neu ? `Kundenantwort nach Abschluss: Folgevorgang T-${p.neu} angelegt` : `Folgevorgang zu T-${p.von} (${p.grund || "Antwort des Kunden"})`;
  if (e.kind === "sla_pause") return `‖ SLA-Uhr angehalten: Ticket wartet auf den Kunden${p.vertrag ? ` (Vertrag „${p.vertrag}“)` : ""}`;
  if (e.kind === "sla_resume") return `SLA-Uhr läuft wieder nach ${fmtHm(p.dauerMinuten || 0)} Pause${p.geschaeftszeitMinuten != null ? ` (davon ${fmtHm(p.geschaeftszeitMinuten)} Geschäftszeit)` : ""}${p.loesungBis ? ` · Lösungsfrist jetzt ${fmtDate(p.loesungBis)}` : ""}${p.reaktionBis ? ` · Reaktionsfrist jetzt ${fmtDate(p.reaktionBis)}` : ""}${p.grund ? ` (${p.grund})` : ""}`;
  if (e.kind === "abgerechnet") return `✓ Abgerechnet im Lauf ${p.lauf}: ${p.taetigkeiten || 0} Tätigkeit(en)${p.minuten ? ` (${fmtHm(p.minuten)})` : ""}${p.material ? `, ${p.material} Material` : ""} — festgeschrieben`;
  if (e.kind === "abrechnung_storniert") return `✕ Abrechnungslauf ${p.lauf || ""} storniert: ${p.grund || ""} — Positionen wieder frei`;
  if (e.kind === "sla_reset") return `Lösungsfrist nach Wiedereröffnung neu berechnet (bis ${fmtDate(p.neu)})`;
  if (e.kind === "contact") return p.to ? `Ansprechpartner: ${p.name || "geändert"}` : "Ansprechpartner entfernt";
  if (e.kind === "ai_suggested") return "KI-Vorschlag erstellt (noch nichts geändert)";
  if (e.kind === "ai_applied") return `KI-Vorschlag ${p.auto ? "automatisch übernommen" : `übernommen${e.actorName ? ` von ${e.actorName}` : ""}`}${Array.isArray(p.felder) && p.felder.length ? `: ${p.felder.map((f) => `${f.feld} ${f.von ? `${f.von} → ` : ""}${f.nach}`).join(", ")}` : ""}`;
  if (e.kind === "ai_discarded") return `KI-Vorschlag verworfen${e.actorName ? ` von ${e.actorName}` : ""}`;
  if (e.kind === "attachment_visibility") return `Anhang „${p.filename}“ ${p.public ? "für den Kunden sichtbar gemacht" : "wieder intern gemacht"}`;
  if (e.kind === "time_added") return `Tätigkeit erfasst: ${fmtHm(p.minutes)}${p.zeitart ? ` ${p.zeitart}` : p.billable === false ? " ohne Berechnung" : ""}${p.fuer ? ` für ${userLabel(p.fuer)}` : ""}${p.viaAssistant ? " (über den Assistenten)" : ""}`;
  if (e.kind === "time_changed") return `Tätigkeit geändert${p.minutes ? `: ${fmtHm(p.minutes.from)} → ${fmtHm(p.minutes.to)}` : ""}${p.zeitart ? ` (${p.zeitart.from} → ${p.zeitart.to})` : ""}`;
  if (e.kind === "time_deleted") return `Tätigkeit gelöscht: ${fmtHm(p.minutes)} vom ${fmtDay(p.workedOn)}`;
  if (e.kind === "material_added") return `Material erfasst: ${fmtQty(p.quantity)} ${p.unit || ""} ${p.name || ""}`.replace(/\s+/g, " ").trim();
  if (e.kind === "material_changed") return `Material geändert${p.name ? `: ${p.name.from} → ${p.name.to}` : ""}${p.quantity ? ` (Menge ${p.quantity.from} → ${p.quantity.to})` : ""}`;
  if (e.kind.startsWith("quote_")) return (e.payload && e.payload.text) || "Angebot bearbeitet";
  if (e.kind === "material_deleted") return `Material gelöscht: ${fmtQty(p.quantity)} ${p.unit || ""} ${p.name || ""}`.replace(/\s+/g, " ").trim();
  if (e.kind === "sla_at_risk") return p.frist === "reaktion" ? "SLA-Reaktionsfrist wird knapp" : p.frist === "loesung" ? "SLA-Lösungsfrist wird knapp" : "SLA-Frist wird knapp";
  if (e.kind === "sla_breached") return p.frist === "reaktion" ? "SLA-Reaktionsfrist überschritten" : "SLA-Lösungsfrist überschritten";
  if (e.kind === "assistant") return "Änderung über den Assistenten";
  if (e.kind === "know_entry") return `Als Wissensartikel übernommen: „${p.title || "Eintrag"}“${p.entfernt ? ` (${p.entfernt} ${p.entfernt === 1 ? "Stelle" : "Stellen"} vorher entfernt)` : ""}`;
  if (e.kind === "runbook") return `Runbook „${p.name || "Durchlauf"}“ gestartet`;
  if (e.kind === "runbook_update") return `Runbook „${p.name || "Durchlauf"}“: ${RUNBOOK_UPDATE_WORDS[p.kind] || "Rückmeldung"}${p.progress ? ` (${p.progress})` : ""}`;
  if (e.kind === "alarm") return `Alarm eingegangen${alertEventSuffix(p)}`;
  if (e.kind === "alarm_erneut") return `Alarm erneut ausgelöst${p.anzahl ? ` (${p.anzahl}×)` : ""}${p.quelle ? `, Quelle ${ALERT_SOURCE_WORDS[p.quelle] || p.quelle}` : ""}`;
  if (e.kind === "alarm_erholt") return `Alarm hat sich erholt${alertEventSuffix(p)}`;
  if (e.kind === "alarm_aufgeloest") return `Alarm wurde aufgelöst${alertEventSuffix(p)}`;
  if (e.kind === "alarm_unbekannt") return `Alarm ohne Erholung geschlossen, Zustand unbekannt${alertEventSuffix(p)} — das Problem kann weiter bestehen`;
  if (e.kind === "alarm_schwere") return `Schwere des Alarms geändert${alertEventSuffix(p)}`;
  if (e.kind === "alarm_sammel") return `Sammelticket angelegt: mehr als ${p.limit || "?"} Alarm-Tickets in ${p.minuten || "?"} Minuten, weitere Alarme landen hier als Notiz`;
  if (e.kind === "portal_confirmed") return `Im Kundenportal als behoben bestätigt${p.contactName ? ` von ${p.contactName}` : ""}`;
  if (e.kind === "portal_closed") return `Im Kundenportal geschlossen${p.contactName ? ` von ${p.contactName}` : ""}${p.grund ? `: ${p.grund}` : ""}`;
  if (e.kind === "portal_rating") return `Bewertung aus dem Kundenportal: ${p.score} von 5${p.contactName ? ` (${p.contactName})` : ""}`;
  if (e.kind === "csat_requested") return `Zufriedenheitsabfrage per Mail gesendet${p.contactName ? ` an ${p.contactName}` : ""}`;
  if (e.kind === "kontakt_anonymisiert") return `Kontaktdaten anonymisiert${p.grund ? ` (${p.grund})` : ""}`;
  if (e.kind.startsWith("appointment_")) return appointmentEventText(e); // planning.js
  if (e.kind.startsWith("protocol_")) return protocolEventText(e); // protocol.js
  // Nie den rohen Schlüssel zeigen; der Test (event-texts) hält diesen Zweig für unerreichbar.
  return `Weiteres Ereignis (${String(e.kind).replace(/_/g, " ")})`;
}

// Zeilenmenü der Tätigkeiten (Bearbeiten, Löschen). EIN Zuhörer am dauerhaften #view, einmal beim
// Start verdrahtet — die Akte wird bei jeder Änderung neu gebaut, ein Zuhörer je Aufbau würde sich
// sonst vervielfachen. Er liest die gerade angezeigte Akte aus currentDetailTicket.
let currentDetailTicket = null;
async function onActivityRowAction(ev) {
  const edit = ev.target.closest("[data-act-edit]");
  const del = ev.target.closest("[data-act-del]");
  const t = currentDetailTicket;
  if ((!edit && !del) || !t || activeTicketId !== t.id) return;
  const entry = t.timeEntries.find((e) => String(e.id) === (edit ? edit.dataset.actEdit : del.dataset.actDel));
  if (!entry) return;
  if (edit) {
    // Reisezeit hat einen eigenen Dialog (Reiseart, km) — der normale Tätigkeitsdialog kennt
    // diese Felder nicht und würde sie beim Speichern stillschweigend verlieren.
    if (entry.activityType === TRAVEL_TYPE_CODE) {
      openTravelDialog({ ticketId: t.id, ticketLabel: `${t.label} · ${t.title}`, entry, onSaved: () => { flash("Reisezeit gespeichert."); render(); } });
    } else {
      openActivityDialog({ ticketId: t.id, ticketLabel: `${t.label} · ${t.title}`, entry, onSaved: () => { flash("Tätigkeit gespeichert."); render(); } });
    }
    return;
  }
  // Abrechnungsrelevant und ohne Papierkorb: die Frage nennt Dauer, Tag, Zeitart und Mitarbeiter.
  const what = `${fmtHm(entry.minutes)} ${entry.activityType} vom ${fmtDay(entry.workedOn)}${entry.authorName ? ` (${entry.authorName})` : ""}`;
  if (!(await confirmDialog(`Tätigkeit ${what} endgültig löschen? Sie fällt aus dem Leistungsnachweis heraus; einen Papierkorb gibt es dafür nicht. Das Löschen steht danach im Verlauf des Tickets.`))) return;
  try {
    await api(`/api/time-entries/${entry.id}`, { method: "DELETE" });
    flash("Tätigkeit gelöscht.");
    render();
  } catch (err) {
    const form = document.getElementById("act-form");
    if (form) stackDialog.fieldError(form, err.message);
  }
}

// Ein- und ausgeklappte Bereiche der Akte merkt sich dieser Browser (Schlüssel = Bereich), damit
// jeder nur sieht, was er braucht — Seltenes bleibt zu, bis man es einmal aufklappt.
// Die Karten (<section data-fold="…">) klappt shared/fold.js (window.stackFold), gleicher Schlüssel
// wie zuvor, damit gespeicherte Zustände erhalten bleiben. Seit dem Umbau Arbeitsansichten
// (2026-09-30) sind auch Checkliste, Anhänge, Verknüpfungen und Verlauf solche Karten
// (foldCardHtml) — ihr Schlüssel ist die frühere Kennung der <details> (fold-check …).
const FOLD_STORAGE_KEY = "tickets.detailFolds";

// Strg+Klick (Mac: ⌘+Klick) auf ein Feld mit data-inline bearbeitet es an Ort und Stelle — ohne
// Umweg über „Bearbeiten". Mit der Tastatur: Feld fokussieren, F2. Enter speichert (in der
// Beschreibung Strg+Enter), Escape bricht ab. Gespeichert wird über denselben PUT wie der Dialog.
const INLINE_FIELDS = {
  title: { label: "Titel", kind: "text", max: 200, required: true },
  description: { label: "Beschreibung", kind: "textarea", max: 20000 },
  category: { label: "Kategorie", kind: "text", max: 60 },
  reporterName: { label: "Melder", kind: "text", max: 200 },
  reporterEmail: { label: "Melder-E-Mail", kind: "email", max: 254 },
  dueAt: { label: "Fälligkeit", kind: "date" },
};
function inlineAttrs(field) {
  return `data-inline="${field}" tabindex="0" title="Strg+Klick oder F2: direkt bearbeiten (am Handy: antippen)" aria-describedby="inline-help"`;
}
function startInlineEdit(el) {
  const t = currentDetailTicket;
  const field = el.dataset.inline;
  const spec = INLINE_FIELDS[field];
  if (!t || !spec || el.classList.contains("is-editing")) return;
  const current = field === "dueAt" ? (t.dueAt ? localIsoDay(new Date(t.dueAt)) : "") : t[field] || "";
  const input = document.createElement(spec.kind === "textarea" ? "textarea" : "input");
  if (spec.kind === "textarea") input.rows = Math.min(12, Math.max(4, String(current).split("\n").length + 1));
  else input.type = spec.kind;
  if (spec.max) input.maxLength = spec.max;
  if (field === "category") input.setAttribute("list", "inline-categories");
  input.value = current;
  input.className = "inline-editor";
  input.setAttribute("aria-label", `${spec.label} bearbeiten`);
  const hint = document.createElement("span");
  hint.className = "hint inline-hint";
  hint.textContent = spec.kind === "textarea" ? "Strg+Enter speichert, Escape bricht ab" : "Enter speichert, Escape bricht ab";
  el.classList.add("is-editing");
  el.hidden = true;
  // „mehr anzeigen“ gehört zum gekürzten Text, nicht unter den geöffneten Editor.
  const moreBtn = el.id === "desc-text" ? document.getElementById("desc-more") : null;
  if (moreBtn) moreBtn.hidden = true;
  el.after(input, hint);
  input.focus();
  if (input.select && spec.kind !== "textarea") input.select();
  // Automatisch speichern (Nutzerwunsch 2026-09-29): schon beim Tippen, entprellt, ohne die Akte
  // neu aufzubauen (sonst verschwände das Eingabefeld unter den Fingern). Enter/Blur speichert
  // sofort und zeigt den neuen Stand; Escape schließt das Feld — Gespeichertes bleibt gespeichert.
  let saved = String(current).trim();
  let savedAny = false;
  const valid = () => {
    const value = input.value.trim();
    if (spec.required && !value) return false;
    if (spec.kind === "email" && value && !input.checkValidity()) return false;
    return true;
  };
  const saver = createAutosave({
    statusEl: document.getElementById("autosave"),
    delay: 1200,
    ready: valid,
    save: async () => {
      const value = input.value.trim();
      if (value === saved) return;
      // Der PUT schreibt alle Stammfelder — deshalb unmittelbar vorher den frischen Stand holen,
      // damit eine Änderung von jemand anderem seit dem Öffnen der Akte nicht überschrieben wird.
      const fresh = await api(`/api/tickets/${t.id}`);
      const body = {
        customerId: fresh.customerId, contractId: fresh.contractId || null, title: fresh.title, description: fresh.description || "",
        category: fresh.category || "", reporterName: fresh.reporterName || "", reporterEmail: fresh.reporterEmail || "",
        dueAt: fresh.dueAt || null,
      };
      body[field] = field === "dueAt" ? (value ? new Date(`${value}T17:00:00`).getTime() : null) : value;
      await api(`/api/tickets/${t.id}`, { method: "PUT", body });
      saved = value;
      savedAny = true;
      t[field] = field === "dueAt" ? body.dueAt : value;
    },
  });
  input.addEventListener("input", () => saver.schedule());
  input.addEventListener("change", () => saver.schedule());
  let done = false;
  const close = () => {
    saver.dispose();
    input.remove(); hint.remove(); el.hidden = false; if (moreBtn) moreBtn.hidden = false; el.classList.remove("is-editing"); el.focus();
  };
  const finish = async (save) => {
    if (done) return;
    done = true;
    if (!save) {
      saver.cancel();
      if (savedAny) {
        pendingAutosave = `${spec.label} gespeichert ${autosaveTime()}`;
        pendingFieldMark = { selector: `[data-inline="${field}"]`, ok: true };
        saver.dispose();
        render();
      } else close();
      return;
    }
    if (!valid()) {
      done = false;
      hint.textContent = spec.required && !input.value.trim() ? `${spec.label} darf nicht leer sein.` : "Bitte eine gültige E-Mail-Adresse eingeben.";
      hint.classList.add("field-error");
      hint.setAttribute("role", "alert"); // Meldung wird angesagt und mit dem Feld verbunden (AX-05)
      hint.id = hint.id || `inline-hint-${field}`;
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", hint.id);
      input.focus();
      return;
    }
    saver.schedule();
    const ok = await saver.flush();
    if (!ok) {
      done = false;
      hint.textContent = "Nicht gespeichert — bitte erneut versuchen (Enter) oder mit Escape abbrechen.";
      hint.classList.add("field-error");
      hint.setAttribute("role", "alert"); // Meldung wird angesagt und mit dem Feld verbunden (AX-05)
      hint.id = hint.id || `inline-hint-${field}`;
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", hint.id);
      input.focus();
      return;
    }
    if (!savedAny) { close(); return; }
    pendingAutosave = `${spec.label} gespeichert ${autosaveTime()}`;
    pendingFieldMark = { selector: `[data-inline="${field}"]`, ok: true };
    saver.dispose();
    render();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); finish(false); }
    else if (e.key === "Enter" && (spec.kind !== "textarea" || e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(true); }
  });
  input.addEventListener("blur", () => finish(true));
}
// Einmal beim Start verdrahtet (wie onActivityRowAction): wirkt nur, solange eine Akte offen ist.
function wireInlineEditing() {
  const inAkte = () => !!(activeTicketId && currentDetailTicket);
  document.addEventListener("click", (e) => {
    // Ohne Strg-Taste (Handy, Tablet): Antippen genügt; ein Link im Feld (E-Mail) bleibt ein Link.
    const touch = window.matchMedia("(pointer: coarse), (max-width: 640px)").matches;
    if (!((e.ctrlKey || e.metaKey) || (touch && !e.target.closest("a, button"))) || !inAkte()) return;
    const el = e.target.closest("[data-inline]");
    if (!el) return;
    e.preventDefault();
    startInlineEdit(el);
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "F2" && inAkte() && document.activeElement && document.activeElement.matches("[data-inline]")) { e.preventDefault(); startInlineEdit(document.activeElement); }
    // Solange Strg gehalten wird, zeigt die Akte, was sich direkt bearbeiten lässt.
    if (e.key === "Control" || e.key === "Meta") document.body.classList.add("ctrl-held");
  });
  const release = () => document.body.classList.remove("ctrl-held");
  document.addEventListener("keyup", (e) => { if (e.key === "Control" || e.key === "Meta") release(); });
  window.addEventListener("blur", release);
}

// Aktionsleiste unten in der Akte: steht immer da (Nutzerwunsch 2026-09-29 — vorher erschien sie
// erst, wenn der Kopf aus dem Bild gescrollt war, und man suchte die Knöpfe).
// Drei sichtbare Hauptknöpfe (Tätigkeit erfassen, Kommentar, Schließen/Lösen je nach Status wie
// bisher) plus ein „Mehr"-Menü für den Rest (Nutzerwunsch 2026-09-23: „schlanker", eine Zeile auch
// auf schmalen Schirmen). Das Menü ist dasselbe Bauteil wie in der Kopfzeile (moreMenuHtml,
// shared/more-menu.js) — nur mit eigener Kennung, damit sie nicht mit „hdr-more" kollidiert.
// Seit dem Umbau Arbeitsansichten (2026-09-30) nur noch unter 1181 px zu sehen (styles.css): darüber
// hat die Akte feste Höhe, der Kopf mit denselben Knöpfen scrollt nie weg.
// Nächster Schritt am Status — derselbe für den Kopfknopf und die Aktionsleiste.
function nextStatusOf(t) {
  return t.status === "geloest" ? { status: "geschlossen", label: "Schließen" }
    : t.status === "geschlossen" ? { status: "offen", label: "Wieder öffnen" }
    : { status: "geloest", label: "Lösen" };
}
// „Lösen“ benachrichtigt den Melder (Server: nur beim Wechsel auf „gelöst“); Unterzeile nur, wenn eine Mail wirklich ginge.
function nextStatusHintHtml(t) {
  return nextStatusOf(t).status === "geloest" && t.reporterEmail && meta.mail && meta.mail.outbound ? `<span class="menu-hint">Melder wird benachrichtigt</span>` : "";
}
function detailBarHtml(t, timerRunning) {
  const next = nextStatusOf(t);
  // Der Hauptknopf der Akte ist „Erfassen“ im Tätigkeitsformular (offen) bzw. „Schließen“ im Kopf (gelöst): die Leiste wiederholt
  // ihn nur als zweitrangigen Sprung, damit nie zwei Hauptknöpfe zugleich stehen.
  // Auf dem Handy (< 641 px) steht die Leiste in einer Zeile: „Tätigkeit erfassen" und „Mehr"; Kommentar und
  // der Statusschritt wandern ins Menü (.is-phone, styles.css) — Live-Check 2026-10-01, B6.
  const moreItems = `
    <button type="button" class="menu-item is-phone" role="menuitem" data-bar="comment">${MAIL_ICON} Kommentar</button>
    <button type="button" class="menu-item is-phone" role="menuitem" data-bar="status" data-status="${next.status}">${CHECK_ICON} ${next.label}${nextStatusHintHtml(t)}</button>
    <button type="button" class="menu-item" role="menuitem" data-bar="travel">${TRAVEL_ICON} Reisezeit</button>
    <button type="button" class="menu-item" role="menuitem" data-bar="material">${PLUS_ICON} Material hinzufügen</button>
    <button type="button" class="menu-item" role="menuitem" data-bar="timer" aria-pressed="${timerRunning}">${CLOCK_ICON} ${timerRunning ? "Zeitmessung stoppen" : "Zeit messen"}</button>
    <button type="button" class="menu-item" role="menuitem" data-bar="plan">${PLAN_CAL_ICON} Termin planen</button>
    <button type="button" class="menu-item" role="menuitem" data-bar="top">Nach oben</button>`;
  return `<div class="detail-bar no-print" id="detail-bar" role="toolbar" aria-label="Aktionen zu ${escapeHtml(t.label)}">
    <span class="detail-bar-label">${escapeHtml(t.label)}</span>
    <button type="button" class="btn btn-secondary btn-sm" data-bar="activity">${PLUS_ICON} Tätigkeit erfassen</button>
    <button type="button" class="btn btn-secondary btn-sm bar-desk" data-bar="comment">${MAIL_ICON} Kommentar</button>
    <button type="button" class="btn btn-secondary btn-sm bar-desk" data-bar="status" data-status="${next.status}">${CHECK_ICON} ${next.label}</button>
    ${moreMenuHtml(moreItems, { id: "detail-bar-more" })}
  </div>`;
}
// Klappkarte mit Anzahl (Spec 1, Regel 4) für Checkliste, Anhänge, Verknüpfungen und Verlauf —
// seit dem Umbau Arbeitsansichten eine Karte wie alle anderen der Akte (shared/fold.js). Der
// Schlüssel ist die frühere Kennung der <details> (fold-check …), so bleibt der gemerkte Zustand.
function foldCardHtml(key, title, count, bodyHtml, { open = false } = {}) {
  return `<section class="card ticket-fold-card" id="${key}" data-fold="${key}"${open ? "" : ' data-fold-default="closed"'} aria-labelledby="h-${key}">
    <div class="card-head"><h2 class="card-title" id="h-${key}">${escapeHtml(title)} <span class="muted">(${count})</span></h2></div>
    <div class="stack stack-sm">${bodyHtml}</div>
  </section>`;
}

function ticketMenuItemsHtml(t, { knowUrl, runbooksUrl, timerRunning = false }) {
  const pdfUrl = `/api/reports/leistungsnachweis?${new URLSearchParams({ customerId: t.customerId, ticketId: t.id, from: "2000-01-01", to: todayIso(), format: "pdf" })}`;
  // "Als Wissensartikel übernehmen" (Ausbau-Playbook Paket B): nur an gelösten/geschlossenen
  // Tickets sinnvoll -- vorher gibt es meist noch keinen fertigen Lösungsweg zum Übernehmen. Schon
  // ein Eintrag draus entstanden (t.knowEntryId): statt der Aktion ein fertiger Link, kein zweiter
  // Versuch aus Versehen.
  const isClosed = t.status === "geloest" || t.status === "geschlossen";
  const knowEntryItem = !isClosed
    ? ""
    : t.knowEntryId
    ? `<a class="menu-item" role="menuitem" href="${escapeHtml(t.knowEntryUrl || "#")}">Wissensartikel öffnen<span class="menu-hint">aus diesem Ticket</span></a>`
    : `<button type="button" class="menu-item" role="menuitem" id="m-know-entry">Als Wissensartikel übernehmen …<span class="menu-hint">KI-Entwurf in ${appLabel("know")}</span></button>`;
  return `
    <button type="button" class="menu-item" role="menuitem" id="hdr-activity">Tätigkeit erfassen</button>
    <button type="button" class="menu-item" role="menuitem" id="hdr-timer" aria-pressed="${timerRunning}">${timerRunning ? "Zeitmessung stoppen" : "Zeit messen"}</button>
    <button type="button" class="menu-item" role="menuitem" id="hdr-comment">Kommentar schreiben</button>
    <div class="menu-sep" role="separator"></div>
    <button type="button" class="menu-item" role="menuitem" id="m-watch" aria-pressed="${t.watching}">${t.watching ? "Nicht mehr beobachten" : "Beobachten"}${t.watcherCount ? `<span class="menu-hint">${t.watcherCount} beobachten</span>` : ""}</button>
    <button type="button" class="menu-item" role="menuitem" id="m-plan">Termin planen …</button>
    <button type="button" class="menu-item" role="menuitem" id="m-travel">Reisezeit erfassen</button>
    <button type="button" class="menu-item" role="menuitem" id="m-material">Material hinzufügen</button>
    <button type="button" class="menu-item" role="menuitem" id="m-protocol">Protokoll anlegen …<span class="menu-hint">mit Unterschrift</span></button>
    <button type="button" class="menu-item" role="menuitem" id="m-link">Verknüpfen …</button>
    ${can("tickets.zusammenfuehren") ? '<button type="button" class="menu-item" role="menuitem" id="m-merge">Zusammenführen …</button>' : ""}
    ${can("angebote.bearbeiten") && can("preise.sehen") ? '<button type="button" class="menu-item" role="menuitem" id="m-quote">Angebot erstellen …<span class="menu-hint">aus diesem Ticket</span></button>' : ""}
    ${can("angebote.sehen") ? '<a class="menu-item" role="menuitem" href="#/angebote?ticket=' + t.id + '">Angebote zu diesem Ticket</a>' : ""}
    <button type="button" class="menu-item" role="menuitem" id="m-complaint">Reklamation anlegen …<span class="menu-hint">neues Ticket, verknüpft</span></button>
    <div class="menu-sep" role="separator"></div>
    <button type="button" class="menu-item" role="menuitem" id="m-status-link"${t.statusUrl ? "" : " disabled"}>Statuslink kopieren</button>
    <a class="menu-item" role="menuitem" href="${escapeHtml(pdfUrl)}" download>Leistungsnachweis dieses Tickets<span class="menu-hint">PDF, alle Tätigkeiten</span></a>
    ${knowEntryItem || knowUrl || runbooksUrl ? '<div class="menu-sep" role="separator"></div>' : ""}
    ${knowEntryItem}
    ${knowUrl ? `<a class="menu-item" role="menuitem" href="${escapeHtml(knowUrl)}">Aus Ticket dokumentieren<span class="menu-hint">neuer Wissenseintrag, von Hand</span></a>` : ""}
    ${runbooksUrl ? `<a class="menu-item" role="menuitem" href="${escapeHtml(runbooksUrl)}">Runbook empfehlen</a>` : ""}
    ${can("tickets.loeschen") ? '<div class="menu-sep" role="separator"></div><button type="button" class="menu-item is-danger" role="menuitem" id="m-trash">In den Papierkorb …<span class="menu-hint">wiederherstellbar</span></button>' : ""}`;
}

// Projekt unter den Eigenschaften der Akte (Migration 43): mit „Projekte bearbeiten“ eine Auswahl,
// die wie Zuständig/Gruppe sofort speichert; sonst nur der Name als Link. Ohne „Projekte sehen“
// liefert der Server weder Name noch Auswahl — dann gibt es das Feld nicht. Ohne vorhandenes
// Projekt des Kunden (und ohne Zuordnung) bleibt das Feld weg, statt eine leere Auswahl zu zeigen.
function projectFactHtml(t) {
  if (!t.projectChoices || (!t.projectChoices.length && !t.project)) return "";
  if (!can("projekte.bearbeiten")) {
    return `<dt>Projekt</dt><dd>${t.project ? `<a href="#/projekte/${t.project.id}">${escapeHtml(t.project.name)}</a>` : '<span class="muted">keins</span>'}</dd>`;
  }
  const options = t.projectChoices.map((p) => `<option value="${p.id}" ${t.project && t.project.id === p.id ? "selected" : ""}>${escapeHtml(p.name)}${p.status === "aktiv" ? "" : ` (${escapeHtml(p.status)})`}</option>`).join("");
  return `<dt><label for="td-project">Projekt</label></dt><dd><select id="td-project" class="fact-select"><option value="">— keins —</option>${options}</select>${t.project ? `<a class="btn btn-ghost btn-sm no-print prop-open" href="#/projekte/${t.project.id}">öffnen</a>` : ""}</dd>`;
}

// Kommentarformular der Akte (TK-01, Design-Welle 5): ein Segment wählt „Antwort an Kunde“ oder „Interne Notiz“
// (früher ein Kästchen), Beschriftung, Hinweis und Knopfwort folgen der Wahl.
const COMMENT_MODES = {
  public: { label: "Antwort an den Kunden", placeholder: "Antwort an den Melder", hint: "Der Kunde sieht die Antwort im Portal und über den Statuslink; sie zählt als Reaktion." },
  internal: { label: "Interne Notiz", placeholder: "Notiz fürs Team", hint: "Nur fürs Team: zählt nicht als Reaktion, der Melder sieht sie nie." },
};
function commentSubmitLabel(mode, sendMail) {
  if (mode === "internal") return "Notiz speichern";
  return sendMail ? "Antwort senden" : "Antwort speichern";
}

// Statuszeile im Kopf der Akte (Kopf-Vertrag, Paket R): Status · Kunde · Zuständig · SLA · Vertrag,
// jedes Stück fertiges, escaptes HTML mit Zeichen und Wort.
function ticketStatusLineHtml(t) {
  const team = t.teamName || ((teamsCache.find((x) => x.id === t.teamId) || {}).name) || "";
  const who = t.assignee ? escapeHtml(userLabel(t.assignee)) : team ? "" : '<span class="muted">niemand</span>';
  return [
    statusBadge(t.status),
    // TK-01: letzte öffentliche Nachricht ist die des Kunden (Server: customerReplyAt) — Zeichen und Wort, nicht nur Farbe.
    ...(t.customerReplyAt ? [{ cls: "st-text st-warn", html: `! Neue Antwort vom Kunden <span class="muted">${fmtDate(t.customerReplyAt)}</span>` }] : []),
    `<span>${customerLinkHtml(t)}</span>`,
    `<span>Zuständig: ${who}${team ? `${who ? " · " : ""}Team ${escapeHtml(team)}` : ""}</span>`,
    `<span>SLA ${t.sla && t.sla.worst ? slaCell(t) : '<span class="muted">keins</span>'}</span>`,
    `<span>${t.contract ? `Vertrag ${escapeHtml(t.contract.name)}` : '<span class="muted">kein Vertrag</span>'}</span>`,
    // Gesamtstand des Speicherns und Fehler der sofort speichernden Felder: im festen Kopf, nicht in einer scrollenden Spalte
    // (TK-04). Der Eintrag erscheint erst mit Text (styles.css .status-live); die Rückmeldung je Feld steht am Feld selbst.
    { cls: "status-live no-print", html: `<span class="autosave-status" id="autosave" role="status" aria-live="polite"></span><span class="field-error" id="status-error" hidden></span><span class="field-error" id="tag-error" hidden></span><span class="field-error" id="device-error" hidden></span>` },
  ];
}

// Schneller Wechsel zwischen Akten (Review 2026-10-01, Befund 8): jeder Aufruf bekommt eine Nummer; kommt die
// Antwort eines überholten Aufrufs später an, zeichnet er nichts mehr (sonst stünden Kopf, Stern, Pfad und
// Körper des alten Tickets unter der Adresse des neuen). Liefert false, wenn er überholt wurde.
let ticketDetailGen = 0;
// Chips „Verknüpft" (Paket objektref, shared/related-chip.js) im Kopf der Akte: einer für den Kunden,
// einer für das zugeordnete Gerät — was andere Apps dazu wissen (Tickets, Wissen, Durchläufe, Agent,
// Alarme, Zugangsdaten nur als Zahl). Ohne zentrale Kennung oder Gerät entfällt der jeweilige Chip.
function ticketRelatedHtml(t) {
  const R = window.stackRelated;
  const O = window.stackObjectRef;
  if (!R || !O || !t.customerCentralId) return "";
  const chips = [R.chipHtml({ ref: O.formatRef({ app: "customers", type: "customer", id: t.customerCentralId }), customer: t.customerCentralId, context: "Kunde" })];
  if (t.deviceRef) {
    const key = t.deviceRef.key || `g${t.deviceRef.deviceId}`;
    chips.push(R.chipHtml({ ref: O.formatRef({ app: "doku", type: "device", id: key }), customer: t.customerCentralId, label: t.deviceRef.name, context: `Gerät ${t.deviceRef.name || key}` }));
  }
  return chips.filter(Boolean).join("");
}

async function renderTicketDetail(id) {
  const gen = ++ticketDetailGen;
  const stale = () => gen !== ticketDetailGen || activeTicketId !== id;
  // loadTemplates: „Aufgaben aus Vorlage hinzufügen“ (tasks.js) braucht die Ticket-Vorlagen auch beim direkten Öffnen der Akte.
  await Promise.all([loadCustomers(), loadUsers(), loadTeams().catch(() => []), loadTags(), loadTemplates().catch(() => []), loadActivityTypes().catch(() => ({}))]);
  if (stale()) return false;
  let t;
  try {
    t = await api(`/api/tickets/${id}`);
  } catch (err) {
    if (stale()) return false;
    setHeader({ crumbs: [SERVICE_DESK_CRUMB, listScopeCrumb(), { label: "Ticket nicht gefunden" }], title: "Ticket nicht gefunden" });
    const inTrash = err.message === "Ticket im Papierkorb" && can("tickets.loeschen");
    view.innerHTML = `<div class="empty-state"><h2>Ticket nicht gefunden</h2><p>${escapeHtml(err.message)}</p>${inTrash ? '<a class="btn btn-secondary" href="#/papierkorb">Zum Papierkorb</a> ' : ""}<a class="btn btn-ghost" href="#/tickets">Zur Ticketliste</a></div>`;
    return;
  }
  if (stale()) return false;
  assistantTicket = { id, label: t.label };
  const customer = customersCache.find((c) => c.id === t.customerId) || null;
  // Regel 1.7: die Akte gehört zu genau einem Kunden — der Kundenchip der Shell zeigt ihn.
  if (customer) syncShellCustomer(customer);
  const isClosed = t.status === "geloest" || t.status === "geschlossen";
  // „An Melder senden" braucht beides: eine Adresse am Ticket und ein eingerichtetes SMTP.
  const canReply = !!t.reporterEmail && !!meta.mail.outbound;
  const replyHint = !t.reporterEmail ? "keine Melder-E-Mail hinterlegt" : "kein E-Mail-Versand eingerichtet";
  const mailSetupUrl = moduleUrl("settings", "/#/email");
  const knowUrl = moduleUrl("know", "/", { customer: t.customerCentralId, title: t.title, fromTicket: t.number });
  const runbooksUrl = moduleUrl("runbooks", "/#/runs", { customer: t.customerCentralId });
  // "Datei sicher teilen" (Ausbau-Runde 2026-09-24 "Rückverweise"): öffnet share mit Vorbelegung
  // statt Kunde/Ticketnummer erneut eintippen zu lassen -- prefill*-Parameter füllen nur das
  // Anlegen-Formular, sie filtern keine Liste (siehe share/public/app.js).
  const shareNewUrl = moduleUrl("share", "/", {
    prefillCustomer: t.customerCentralId,
    prefillCustomerName: t.customerName,
    prefillTicketNumber: t.number,
    prefillTicketUrl: location.href,
  });
  // Timer gerade für dieses Ticket gestoppt: Dauer/Zeitart/Von–Bis gehören schon ins erste HTML
  // des Schnellformulars (siehe timerPrefillFor in app.js, Abschnitt Zeitmessung).
  const timerPrefill = timerPrefillFor(t.id);
  const timerRunning = !!(t.timer && t.timer.running);

  // Kopf (Umbau Arbeitsansichten 2026-09-30, Kopf-Vertrag mit Paket R): Pfad Service Desk › Umfang
  // der zuletzt geöffneten Liste › T-…, Titel (Strg+Klick/F2 direkt bearbeiten), Zustandsstreifen
  // nach SLA, Stern, Statuszeile; rechts der nächste Statusschritt und „Aktionen". Der Kopf trägt
  // bewusst keinen Hauptknopf und keine Schnellsymbole mehr (Knopf-Runde 2026-12-01): der einzige
  // Hauptknopf der Akte ist „Erfassen" im Tätigkeitsformular direkt darunter; „Tätigkeit erfassen",
  // „Zeit messen" und „Kommentar schreiben" stehen oben im Menü „Aktionen" (Kennungen unverändert).
  const crumbs = [SERVICE_DESK_CRUMB, listScopeCrumb(), { label: t.label, labelHtml: stackFormat.ident(t.label) }]; // ID-R2: Kennung im Pfad
  const next = nextStatusOf(t);
  setHeader({
    crumbs,
    title: t.title,
    titleHtml: `<span class="sr-only">${escapeHtml(t.label)}: </span><span class="inline-field" ${inlineAttrs("title")}>${escapeHtml(t.title)}</span>`,
    stripe: ticketRowState(t).cls,
    fav: `ticket:${t.id}`,
    // Titel-Stift (Design-Welle 5): sichtbarer Weg zum Umbenennen neben Strg+Klick/F2 am Titel.
    quick: can("tickets.bearbeiten") ? [{ id: "title-edit", label: "Titel bearbeiten", icon: EDIT_ICON }] : null,
    status: ticketStatusLineHtml(t),
    related: ticketRelatedHtml(t),
    // Gelöst: „Schließen“ ist der eine nächste Schritt und damit die Hauptaktion; sonst bleibt „Lösen“ zweitrangig
    // (der Hauptknopf der Akte ist „Erfassen“ im Tätigkeitsformular, Knopf-Runde 2026-12-01).
    ...(() => {
      const btn = { id: "hdr-close", label: next.label, icon: next.status === "offen" ? "" : CHECK_ICON, attrs: `data-status="${next.status}"${t.reporterEmail && meta.mail && meta.mail.outbound && next.status === "geloest" ? ' title="Der Melder wird benachrichtigt"' : ""}` };
      return next.status === "geschlossen" ? { primary: btn } : { secondary: btn };
    })(),
    menuHtml: ticketMenuItemsHtml(t, { knowUrl, runbooksUrl, timerRunning }),
    menuLabel: "Aktionen",
  });
  document.title = [`${t.label} ${t.title}`, APP_TITLE, (window.stack && window.stack.name) || ""].filter(Boolean).join(" · ");

  const slaRow = (label, s) => {
    if (!s || !s.dueAt) return "";
    // Bei Geschäftszeiten steht das Wort dabei: die Frist ist Datum + Uhrzeit, gezählt in Geschäftszeit.
    const bizNote = t.sla && t.sla.calendar === "business" ? " (Geschäftszeit)" : "";
    return `<dt>${label}</dt><dd><span class="${slaTag(SLA_BADGE[s.state] || "")}">${SLA_LABELS[s.state] || "—"}</span> <span class="muted">bis ${fmtDate(s.dueAt)}${bizNote}${s.doneAt ? `, erledigt ${fmtDate(s.doneAt)}` : ""}</span></dd>`;
  };
  const quota = t.contract && t.contract.usage && t.contract.usage.remainingMinutes != null
    ? ` <span class="muted">· ${t.contract.usage.remainingMinutes >= 0 ? `${fmtHm(t.contract.usage.remainingMinutes)} h übrig` : `${fmtHm(-t.contract.usage.remainingMinutes)} h über Kontingent`}</span>`
    : "";
  const eventCount = t.events.length + t.comments.length;
  // Handy (< 640 px, eine Spalte): „Im Kundenportal" und „Details" starten eingeklappt, damit Beschreibung
  // und Tätigkeiten nahe oben stehen — eine gespeicherte Wahl (shared/fold.js) gilt trotzdem. Die
  // Reihenfolge im DOM bleibt (Tab-Reihenfolge = Sicht).
  const handyFold = window.matchMedia("(max-width: 640px)").matches ? ' data-fold-default="closed"' : "";

  // Drei Spalten (tokens.css 11.3, .work-cols.cols-121), ab 1181 px mit fester Höhe, jede Spalte
  // scrollt für sich: links die Eigenschaften (sofort speichernd), das Kundenportal und die Details;
  // in der Mitte die Arbeit (Beschreibung, Tätigkeiten, Kommunikation, Materialien, Verlauf);
  // rechts Planung, Checkliste, Anhänge, Verknüpfungen, Protokolle und Hilfen. Darunter eine Spalte
  // in derselben Reihenfolge.
  view.innerHTML = `
    <div class="work-body is-fit ticket-body">
    <span class="sr-only" id="inline-help">Mit F2 direkt bearbeiten, am Handy antippen.</span>
    <datalist id="inline-categories">${categoryOptionsHtml()}</datalist>
    <div class="work-cols cols-121 ticket-cols">
      <div class="work-col is-scroll ticket-col" role="region" aria-label="Eigenschaften und Details">
        <section class="card ticket-props-card" aria-labelledby="h-props">
          <div class="card-head"><h2 class="card-title" id="h-props">Eigenschaften</h2></div>
          <!-- Status, Zuständig, Gruppe, Priorität, Ansprechpartner, Projekt und Tags speichern sofort. -->
          <dl class="kv-list ticket-props">
            <dt><label for="td-status">Status</label></dt><dd><select id="td-status" class="fact-select">${meta.statuses.map((s) => `<option value="${s}" ${s === t.status ? "selected" : ""}>${STATUS_SIGN[s]} ${STATUS_LABELS[s]}</option>`).join("")}</select></dd>
            <dt><label for="td-assignee">Zuständig</label></dt><dd><select id="td-assignee" class="fact-select">${userOptionsHtml(t.assignee || "")}</select><div id="td-assignee-hint">${absenceHintHtml(t.assignee || "")}</div></dd>
            ${teamsCache.length ? `<dt><label for="td-team">Team</label></dt><dd><select id="td-team" class="fact-select">${teamOptionsHtml(t.teamId || "")}</select></dd>` : ""}
            <dt><label for="td-priority">Priorität</label></dt><dd><select id="td-priority" class="fact-select">${meta.priorities.map((p) => `<option value="${p}" ${t.priority === p ? "selected" : ""}>${PRIORITY_SIGN[p]} ${PRIORITY_LABELS[p]}</option>`).join("")}</select></dd>
            <dt>Kunde</dt><dd>${customerLinkHtml(t)}</dd>
            ${t.contacts && t.contacts.length ? `<dt><label for="td-contact">Ansprechpartner</label></dt><dd>
              <select id="td-contact" class="fact-select">
                <option value="">— kein —</option>
                ${t.contacts.map((c) => `<option value="${escapeHtml(c.id)}" ${String(t.contactCentralId || "") === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}
              </select></dd>` : ""}
            <dt>Gerät</dt><dd class="prop-inline">${deviceLinkHtml(t)}${t.customerCentralId ? ` <button type="button" class="btn btn-ghost btn-sm no-print" id="device-pick">${t.deviceRef ? "wechseln" : "zuordnen"}</button>` : ""}${t.deviceRef ? ` <button type="button" class="btn btn-ghost btn-sm no-print" id="device-clear" aria-label="Gerätezuordnung entfernen">entfernen</button>` : ""}</dd>
            ${projectFactHtml(t)}
            <dt id="tag-bar-label">Tags</dt><dd class="fact-tags">
              <span class="tags" id="tag-chips" aria-labelledby="tag-bar-label">${t.tags.length === 0 ? '<span class="muted">keine</span>' : t.tags.map(tagChipHtml).join("")}</span>
              ${tagsCache.length > 0 ? `<span class="no-print tag-add"><label class="sr-only" for="tag-select">Tag hinzufügen</label><select id="tag-select" class="fact-select">${tagOptionsHtml("", { empty: "+ Tag" })}</select></span>` : ""}
            </dd>
          </dl>
        </section>
        ${t.customerPortalEnabled ? `<section class="card no-print portal-mode-card" data-fold="portal"${handyFold} aria-labelledby="h-portal">
          <div class="card-head"><h2 class="card-title" id="h-portal">Im Kundenportal</h2></div>
          <p class="portal-mode-line">
          <label class="sr-only" for="td-portal-mode">Sichtbarkeit im Kundenportal</label>
          <select id="td-portal-mode" class="fact-select">${Object.entries(PORTAL_MODE_LABELS).map(([v, label]) => `<option value="${v}" ${t.portalMode === v ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select>
          <span class="badge ${t.portalVisibility === "stichtag" || t.portalVisibility === "freigegeben" ? "st-ok" : ""}">${PORTAL_VISIBILITY_LABELS[t.portalVisibility] || "– nicht sichtbar"}</span>
          <span class="muted small">${t.portalVisibility === "verborgen" ? "Der Kunde sieht dieses Ticket nie, auch nicht nach dem Stichtag." : t.portalVisibility === "stichtag" ? "Seit dem Einschalten des Portals sind neue Tickets automatisch sichtbar. „Verborgen“ nimmt dieses Ticket heraus." : "Ältere Tickets sind erst sichtbar, wenn sie freigegeben werden."}</span>
        </p></section>` : ""}
        <!-- „Melder & Details" und „SLA" in einer Karte (Nutzerwunsch 2026-09-23), seit dem Umbau als
             .kv-list wie die Geräteseite. -->
        <section class="card side-card" data-fold="side-details"${handyFold} aria-labelledby="h-details">
          <div class="card-head"><h2 class="card-title" id="h-details">Details</h2>${can("tickets.bearbeiten") ? `<button type="button" class="btn btn-ghost btn-sm no-print" id="m-edit" title="Titel, Melder, Kategorie, Fälligkeit und mehr bearbeiten">${EDIT_ICON} Bearbeiten</button>` : ""}</div>
          <dl class="kv-list">
            <dt>Melder</dt><dd><span class="inline-field" ${inlineAttrs("reporterName")}>${t.reporterName ? escapeHtml(reporterShown(t.reporterName)) : '<span class="is-empty">—</span>'}</span></dd>
            <dt>E-Mail</dt><dd><span class="inline-field" ${inlineAttrs("reporterEmail")}>${t.reporterEmail ? `<a href="mailto:${escapeHtml(t.reporterEmail)}">${escapeHtml(t.reporterEmail)}</a>` : '<span class="is-empty">—</span>'}</span></dd>
            ${t.contactPhones ? `<dt>Telefon</dt><dd>${t.contactPhones.phone ? telLinkHtml(t.contactPhones.phone, t.contactPhones.phoneHref) : ""}${t.contactPhones.phone && t.contactPhones.mobile ? "<br>" : ""}${t.contactPhones.mobile ? `${telLinkHtml(t.contactPhones.mobile, t.contactPhones.mobileHref)} <span class="muted">(mobil)</span>` : ""}</dd>` : ""}
            <dt>Kategorie</dt><dd><span class="inline-field" ${inlineAttrs("category")}>${t.category ? escapeHtml(t.category) : '<span class="is-empty">—</span>'}</span></dd>
            <dt>Quelle</dt><dd>${escapeHtml(SOURCE_LABELS[t.source] || t.source)}</dd>
            <dt>Angelegt</dt><dd>${fmtDate(t.createdAt)}${t.createdBy ? ` <span class="muted">von ${escapeHtml(userLabel(t.createdBy))}</span>` : ""}</dd>
            <dt>Fällig</dt><dd class="${t.dueAt && t.dueAt < Date.now() && !isClosed ? "st-text st-crit" : ""}"><span class="inline-field" ${inlineAttrs("dueAt")}>${t.dueAt ? `${fmtDate(t.dueAt)}${t.dueAt < Date.now() && !isClosed ? " (überschritten)" : ""}` : '<span class="is-empty">—</span>'}</span></dd>
            ${t.resolvedAt ? `<dt>Gelöst</dt><dd>${fmtDate(t.resolvedAt)}</dd>` : ""}
            ${t.closedAt ? `<dt>Geschlossen</dt><dd>${fmtDate(t.closedAt)}</dd>` : ""}
            <dt>Vertrag</dt><dd>${t.contract ? `${escapeHtml(t.contract.name)}${quota}` : '<span class="muted">kein Vertrag, Standard-SLA</span>'}</dd>
            ${t.contract && t.contract.usage ? `<dt>Kontingent</dt><dd>${quotaHtml(t.contract.usage)}</dd>` : ""}
          </dl>
          <h3 class="kv-heading">SLA</h3>
          <dl class="kv-list">
            ${slaRow(`Reaktion (${t.slaHours.responseHours} h)`, t.sla.response)}
            ${slaRow(`Lösung (${t.slaHours.resolveHours} h)`, t.sla.resolve)}
            ${t.firstResponseAt ? `<dt>Erste Antwort</dt><dd>${fmtDate(t.firstResponseAt)}</dd>` : `<dt>Erste Antwort</dt><dd class="is-empty">noch keine öffentliche Antwort</dd>`}
          </dl>
        </section>
      </div>

      <div class="work-col is-scroll ticket-col" role="region" aria-label="Arbeit am Ticket">
        ${alertOriginHtml(t)}
        ${recurrenceCardsHtml(t)}
        ${aiSuggestionCardHtml(t)}
        ${knowPromptCardHtml(t)}
        <section class="card" data-fold="desc" aria-labelledby="h-desc">
          <div class="card-head"><h2 class="card-title" id="h-desc">Beschreibung</h2>${can("tickets.bearbeiten") ? `<button type="button" class="btn btn-ghost btn-sm no-print" id="desc-edit" title="Beschreibung bearbeiten (Strg+Klick oder F2)">${EDIT_ICON} Bearbeiten</button>` : ""}</div>
          ${t.description
            ? `<div class="ticket-description desc-clamp inline-field" id="desc-text" ${inlineAttrs("description")}>${escapeHtml(t.description)}</div><button type="button" class="btn btn-ghost btn-sm hidden no-print" id="desc-more" aria-expanded="false" aria-controls="desc-text">mehr anzeigen</button>`
            : `<p class="muted inline-field" ${inlineAttrs("description")}>Keine Beschreibung.</p>`}
          ${t.descriptionFolded ? foldedTextHtml(t.descriptionFolded) : ""}
        </section>

        <!-- TK-01 (Design-Welle 5): Kommunikation offen direkt unter der Beschreibung — die Antwort an den Kunden ist
             neben den Tätigkeiten die häufigste Arbeit in der Akte (löst die Playbook-Regel „Kommunikation eingeklappt“ ab). -->
        <section class="card" data-fold="comm" aria-labelledby="h-comm">
          <div class="card-head"><h2 class="card-title" id="h-comm">Kommunikation <span class="muted">(${t.comments.length})</span></h2></div>
          <div class="stack stack-sm" id="comments-list">
            ${t.comments.length === 0 ? `<p class="muted">Noch keine Kommentare.</p>` : t.comments.map((c) => `<div class="comment ${c.internal ? "is-internal" : ""}">
              <div class="comment-meta"><strong>${escapeHtml(c.authorName)}</strong><span>${fmtDate(c.createdAt)}</span>${c.internal ? `<span class="badge">intern</span>` : `<span class="badge badge-info">öffentlich</span>${t.portalVisibility === "stichtag" || t.portalVisibility === "freigegeben" ? ` <span class="muted small">— für den Kunden im Portal sichtbar</span>` : ""}`}${c.origin === "portal" ? ` <span class="badge badge-info">über Kundenportal</span>` : ""}${c.origin === "mail_unverified" ? ` <span class="badge st-warn">! Absender nicht verifiziert</span>` : ""}</div>
              <div class="comment-body">${escapeHtml(c.body)}</div>
              ${c.bodyFolded ? foldedTextHtml(c.bodyFolded) : ""}
              ${c.attachments && c.attachments.length ? `<ul class="file-list file-list-sm">${c.attachments.map((a) => attachmentItemHtml(a)).join("")}</ul>` : ""}
            </div>`).join("")}
          </div>
          <form id="comment-form" class="stack no-print mt-4">
            <p class="callout hidden" id="draft-note" role="status">Ein nicht abgeschickter Entwurf von diesem Rechner wurde wiederhergestellt. <button type="button" class="btn btn-ghost btn-sm" id="draft-discard">Entwurf verwerfen</button></p>
            <div class="segmented" role="group" aria-label="Art der Nachricht" id="cf-mode">
              <button type="button" class="seg-btn is-active" aria-pressed="true" data-mode="public">Antwort an Kunde</button>
              <button type="button" class="seg-btn" aria-pressed="false" data-mode="internal">Interne Notiz</button>
            </div>
            <p class="hint" id="cf-mode-hint">${COMMENT_MODES.public.hint}</p>
            ${field(`<label for="cf-body">${COMMENT_MODES.public.label}</label>`, `<textarea id="cf-body" rows="3" maxlength="20000" required placeholder="${COMMENT_MODES.public.placeholder}"></textarea>`, `<span class="hint">Strg+Enter sendet. <span class="autosave-status" id="draft-status"></span></span>`)}
            <div class="comment-options">
              <label class="check-line" id="cf-send-line"${canReply ? "" : ' title="' + escapeHtml(replyHint) + '"'}><input type="checkbox" id="cf-send" ${canReply ? "" : "disabled"}> ${MAIL_ICON} An Melder senden${canReply ? ` (${escapeHtml(t.reporterEmail)})` : ` — ${escapeHtml(replyHint)}`}</label>
              ${!canReply && t.reporterEmail && me.isAdmin && mailSetupUrl ? `<p class="hint">Den Versand richtet die Administration unter <a href="${escapeHtml(mailSetupUrl)}">Einstellungen → E-Mail</a> ein (SMTP oder Microsoft 365).</p>` : ""}
              <label class="drop-zone drop-zone-sm"><span class="drop-zone-title">Dateien anhängen</span> (optional) — hierher ziehen oder wählen<input id="cf-files" type="file" multiple class="sr-only"></label>
              <ul class="file-queue" id="cf-files-list" aria-live="polite"></ul>
            </div>
            <div class="toolbar">
              <span class="spacer"></span>
              <button type="submit" class="btn btn-primary btn-sm" id="cf-submit">${commentSubmitLabel("public", false)}</button>
            </div>
            <p class="field-error form-error" hidden></p>
          </form>
        </section>

        <!-- Nach Beschreibung und Kommunikation (Nutzerwunsch 2026-09-23: „Tätigkeiten brauchen mehr Platz"):
             die breite Mittelspalte. -->
        <section class="card" id="activities" data-fold="activities" aria-labelledby="h-act">
          <div class="card-head"><h2 class="card-title" id="h-act">Tätigkeiten <span class="muted">(${t.timeEntries.length})</span></h2></div>
          ${activitySummaryHtml(t)}
          ${quickActivityFormHtml(t, timerPrefill)}
          ${activityTableHtml(t.timeEntries)}
        </section>

        ${materialsCardHtml(t)}

        ${foldCardHtml("fold-log", "Verlauf", eventCount, `
          <div class="chips no-print" role="group" aria-label="Verlauf filtern">
            <button type="button" class="chip log-chip" data-log="alle" aria-pressed="true">Alles</button>
            <button type="button" class="chip log-chip" data-log="technik" aria-pressed="false">Technische Aktivität</button>
            <button type="button" class="chip log-chip" data-log="kunde" aria-pressed="false">Kundenkommunikation</button>
          </div>
          <ul class="timeline" id="timeline">${timelineHtml(t, "alle", eventTextFor)}</ul>`)}

        ${callsCardHtml(t)}
      </div>

      <div class="work-col is-scroll ticket-col" role="region" aria-label="Planung, Anhänge und Hilfen">
        ${deviceCardHtml(t, null)}

        ${appointmentCardHtml(t)}

        ${foldCardHtml("fold-check", "Aufgaben", taskFoldCount(t.checklist.length, t.checklistDone), tasksBodyHtml(t, { editable: can("tickets.bearbeiten"), templates: taskTemplatesAvailable() }), { open: t.checklist.length > 0 })}

        ${foldCardHtml("fold-files", "Anhänge", t.attachments.length, `
          ${t.attachments.length === 0 ? `<p class="muted">Erlaubt sind ${escapeHtml((meta.limits.attachmentExtensions || []).map((e) => "." + e).join(", "))} bis ${fmtBytes(meta.limits.attachmentBytes)} je Datei.</p>` : `<ul class="file-list">${t.attachments.map((a) => attachmentItemHtml(a, t.customerPortalEnabled)).join("")}</ul>`}
          <div>
            <form id="attach-form" class="stack no-print">
              <label class="drop-zone drop-zone-sm"><span class="drop-zone-title">Dateien wählen</span> oder hierher ziehen<input id="attach-files" type="file" multiple class="sr-only"></label>
              <ul class="file-queue" id="attach-files-list" aria-live="polite"></ul>
              <div class="toolbar"><button type="submit" class="btn btn-ghost btn-sm">${CLIP_ICON} Hochladen</button></div>
            </form>
            <p class="field-error form-error" hidden></p>
          </div>`, { open: t.attachments.length > 0 })}

        ${foldCardHtml("fold-links", "Verknüpfte Tickets", t.links.length, `
          ${t.links.length === 0 ? "" : `<ul class="link-list">${t.links.map((l) => `<li class="link-item">
            <span class="badge">${escapeHtml(l.word)}</span>
            <a href="#/tickets/${l.otherId}" class="ident">${escapeHtml(l.label)}</a>
            <span class="link-title">${escapeHtml(l.title)}</span>
            ${statusBadge(l.status)}
            <button type="button" class="btn-icon link-del no-print" data-id="${l.id}" title="Verknüpfung lösen" aria-label="Verknüpfung zu ${escapeHtml(l.label)} lösen">${TRASH_ICON}</button>
          </li>`).join("")}</ul>`}
          <div>
            <form id="link-form" class="toolbar no-print">
              <label class="sr-only" for="link-kind">Art der Verknüpfung</label>
              <select id="link-kind">${(meta.linkKinds || ["bezug", "duplikat", "blockiert"]).map((k) => `<option value="${k}">${LINK_KIND_LABELS[k] || k}</option>`).join("")}</select>
              <label class="sr-only" for="link-other">Ticketnummer</label>
              <input id="link-other" inputmode="numeric" maxlength="12" placeholder="Ticketnummer, z. B. 1001" style="flex:1;">
              <button type="submit" class="btn btn-ghost btn-sm">${LINK_ICON} Verknüpfen</button>
            </form>
            <p class="field-error form-error" hidden></p>
          </div>`)}

        ${protocolsCardHtml(t)}

        <!-- „Passendes Wissen", „Runbook", „Freigaben" und „Statuslink" in einer Karte „Hilfen",
             eingeklappt startend — selten gebraucht, aber immer an derselben Stelle. -->
        <section class="card side-card no-print" data-fold="side-help" data-fold-default="closed" aria-labelledby="h-help">
          <div class="card-head"><h2 class="card-title" id="h-help">Hilfen</h2></div>
          <div class="side-sub">
            <h3 class="side-subtitle">Passendes Wissen</h3>
            <ul class="kb-list" id="kb-list"><li class="muted">Wird gesucht …</li></ul>
            ${knowUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(knowUrl)}">${BOOK_ICON} Aus Ticket dokumentieren</a>` : ""}
          </div>
          ${runbooksUrl ? `<div class="side-sub">
            <h3 class="side-subtitle">Runbook</h3>
            <ul class="kb-list" id="rb-list"><li class="muted">${stackText.LOADING}</li></ul>
            <div id="rb-suggest"></div>
            <a class="btn btn-ghost btn-sm" href="${escapeHtml(runbooksUrl)}">Alle Durchläufe öffnen</a>
          </div>` : ""}
          <div class="side-sub">
            <h3 class="side-subtitle">Freigaben</h3>
            <ul class="kb-list" id="share-list"><li class="muted">${stackText.LOADING}</li></ul>
            ${shareNewUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(shareNewUrl)}">Datei sicher teilen</a>` : ""}
          </div>
          <div class="side-sub">
            <h3 class="side-subtitle">Statuslink für den Melder</h3>
            <p class="muted side-hint">Zeigt Nummer, Titel, Status und die öffentlichen Kommentare — sonst nichts.</p>
            ${maskedFieldHtml("status-link", t.statusUrl || "")}
          </div>
        </section>
      </div>
    </div>
    </div>
    ${detailBarHtml(t, timerRunning)}
  `;
  window.stackFold.wire(view, { storageKey: FOLD_STORAGE_KEY });
  wireAppointmentCard(t); // planning.js

  const statusError = document.getElementById("status-error");
  const showStatusError = (msg) => { statusError.textContent = msg || ""; statusError.hidden = !msg; };
  // Statuswechsel, Zuständigkeit und Priorität werden sofort gespeichert — die Anzeige sagt das,
  // statt den Nutzer raten zu lassen, ob seine Auswahl angekommen ist.
  const autosave = document.getElementById("autosave");
  // Der Kopf zeigt die Meldung einzeilig mit Ellipse: der volle Text steht im title (TK-04).
  const statusLive = document.querySelector("#hdr-status > .status-live");
  if (statusLive) new MutationObserver(() => { statusLive.title = statusLive.innerText.trim(); }).observe(statusLive, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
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
      // Gelöst/geschlossen: die Arbeit an diesem Ticket ist fertig — direkt zurück zur Liste, aus
      // der man kam (Nutzerwunsch 2026-09-29), statt in der erledigten Akte stehen zu bleiben.
      if ((body.status === "geloest" || body.status === "geschlossen") && body.status !== t.status) {
        flash(`${t.label} ${body.status === "geloest" ? "gelöst" : "geschlossen"}.`);
        backToList();
        return true;
      }
      pendingAutosave = `Gespeichert ✓ ${autosaveTime()}`;
      pendingFieldMark = { selector: patchFieldSelector(body), ok: true };
      render();
      return true;
    } catch (err) {
      markField(patchFieldSelector(body), false);
      // Das Feld zeigt wieder den gespeicherten Wert — „✕ nicht gespeichert“ neben einem geänderten Wert wäre irreführend.
      for (const [key, value] of [["priority", t.priority], ["assignee", t.assignee || ""], ["teamId", t.teamId || ""], ["contactCentralId", t.contactCentralId || ""], ["portalMode", t.portalMode]]) {
        const field = key in body && document.querySelector(PATCH_FIELD_SELECTORS[key]);
        if (field && value != null) field.value = String(value);
      }
      setAutosave("error", "Speichern fehlgeschlagen ✕");
      showStatusError(err.message);
      window.stackDialog.error(`Nicht gespeichert: ${err.message}`);
      return false;
    }
  }
  if (pendingAutosave) { setAutosave("saved", pendingAutosave); pendingAutosave = null; }
  if (pendingFieldMark) { markField(pendingFieldMark.selector, pendingFieldMark.ok); pendingFieldMark = null; }
  // Rückfrage vorm Lösen/Schließen (Nutzerwunsch 2026-09-23): jeder Weg zu „geloest"/„geschlossen"
  // läuft hier durch — Status-Select, Aktionsleisten-Knopf. Bricht der Nutzer ab, ändert sich nichts.
  // Liefert false (abgebrochen, oder die Zeit wird gerade erfasst und der Abschluss danach wiederholt)
  // oder ein Objekt mit Begleitwünschen für das PATCH ({} bzw. { appointmentsOnClose }).
  // `confirmed`: die Abschlussfrage ist schon gestellt (Zeitmessung-Dialog nennt den Abschluss mit) —
  // dann keine zweite Bestätigung für denselben Vorgang.
  let capturedTaskExtra = {};
  async function confirmStatusIfNeeded(status, { confirmed = false } = {}) {
    if (status !== "geloest" && status !== "geschlossen") return {};
    // Offene Pflicht-Aufgaben der Vorlage (D3, tasks.js) zuerst: ohne Bestätigung lehnt der Server ab, ohne
    // Recht „Tickets bearbeiten“ gibt es kein „Trotzdem“. Nach der Zeitmessung (confirmed) wurde schon gefragt —
    // die Antwort wartet in capturedTaskExtra, damit dieselbe Frage nicht zweimal kommt.
    let taskExtra = {};
    if (confirmed) {
      taskExtra = capturedTaskExtra;
      capturedTaskExtra = {};
    } else {
      taskExtra = await confirmOpenTasksBeforeClose(t, status);
      if (!taskExtra) return false;
    }
    const closeVerb = status === "geloest" ? "lösen" : "schließen";
    const mailNote = status === "geloest" && canReply && t.reporterEmail ? ` Der Melder ${t.reporterEmail} wird benachrichtigt.` : "";
    // Laufende Zeitmessung dieses Tickets: sonst liefe sie nach dem Abschluss weiter (W0-2).
    if (t.timer && t.timer.running) {
      const choice = await choiceDialog({
        title: "Zeitmessung läuft",
        text: `${runningTimerQuestion(t.timer)} Danach wird das Ticket ${status === "geloest" ? "gelöst" : "geschlossen"}.${mailNote}`,
        options: [
          { value: "capture", label: `Erfassen und ${closeVerb}`, primary: true },
          { value: "discard", label: `Verwerfen und ${closeVerb}` },
          { value: "cancel", label: "Abbrechen" },
        ],
      });
      if (choice === "cancel") return false;
      confirmed = true;
      let stopped = null;
      try {
        stopped = (await api("/api/timer/stop", { method: "POST" })).stopped;
      } catch (err) {
        window.stackDialog.error(`Zeitmessung konnte nicht gestoppt werden: ${err.message}`);
        return false;
      }
      timerState = null;
      paintTimerBar();
      if (choice === "capture") {
        capturedTaskExtra = taskExtra; // der Abschluss wird nach dem Erfassen wiederholt (confirmed) — ohne die Aufgaben-Frage noch einmal
        const sameDay = localIsoDay(new Date(stopped.startedAt)) === localIsoDay(new Date());
        openActivityDialog({
          ticketId: t.id,
          ticketLabel: `${t.label} · ${t.title}`,
          prefill: { ticketId: t.id, minutes: stopped.minutes, activityType: stopped.activityDefault && stopped.activityDefault.code, ...(sameDay ? { workedOn: localIsoDay(new Date(stopped.startedAt)) } : {}), note: `gemessen ${fmtHm(stopped.minutes)} h` },
          fromTimer: true,
          onSaved: async () => {
            flash("Tätigkeit erfasst.");
            // Frische Akte (keine Zeitmessung, neue Tätigkeit), dann den Abschluss direkt wiederholen —
            // unabhängig davon, über welchen Weg (Select oder Leiste) der Status gewählt wurde.
            try {
              Object.assign(t, await api(`/api/tickets/${t.id}`));
            } catch { /* alte Daten reichen, der Server prüft ohnehin */ }
            t.timer = null;
            const extra = await confirmStatusIfNeeded(status, { confirmed: true });
            if (extra) await patch({ status, ...extra });
            else render();
          },
        });
        return false;
      }
      flash("Zeitmessung verworfen.", "warn");
    }
    const extra = { ...taskExtra };
    const future = futureAppointmentsOf(t);
    if (future.length) {
      const choice = await choiceDialog({
        title: future.length === 1 ? "Geplanter Termin" : "Geplante Termine",
        text: appointmentsQuestion(future),
        options: [
          { value: "absagen", label: future.length === 1 ? "Termin absagen" : "Termine absagen", primary: true },
          { value: "belassen", label: "Beibehalten" },
          { value: "cancel", label: "Abbrechen" },
        ],
      });
      if (choice === "cancel") return false;
      extra.appointmentsOnClose = choice;
    }
    // Eine angefangene Tätigkeit steht nur als Entwurf im Browser (autosave.js) — nach dem Abschließen
    // springt die Ansicht zur Liste, und sie fehlte im Leistungsnachweis.
    const actForm = document.getElementById("act-form");
    const pendingActivity = actForm && ["act-desc", "act-dur"].some((id) => String(actForm.querySelector(`#${id}`)?.value || "").trim());
    if (pendingActivity && !(await window.stackDialog.confirm("Im Feld „Tätigkeit erfassen“ steht noch eine nicht erfasste Tätigkeit. Trotzdem " + closeVerb + "? Der Entwurf bleibt erhalten, erscheint aber nicht im Leistungsnachweis.", { title: "Tätigkeit noch nicht erfasst", confirmLabel: `Trotzdem ${closeVerb}` }))) return false;
    // Problem-Ticket (Paket D2): offene Einzelfälle nur auf ausdrückliche Rückfrage mitlösen. „Nein“
    // bricht nicht ab — dann wird nur dieses Ticket gelöst bzw. geschlossen.
    const openChildren = (t.children || []).filter((c) => c.status !== "geloest" && c.status !== "geschlossen");
    if (openChildren.length && window.ticketsRecurrence) {
      extra.resolveChildren = await window.stackDialog.confirm(window.ticketsRecurrence.childrenQuestion(openChildren.length, status), {
        title: "Einzelfälle mitnehmen?", confirmLabel: `Ja, ${status === "geloest" ? "mitlösen" : "mitschließen"}`, cancelLabel: "Nein, nur dieses Ticket", danger: false,
      });
    }
    const ok = confirmed || await confirmCloseDialog({
      title: status === "geloest" ? "Ticket lösen?" : "Ticket schließen?",
      primaryLabel: status === "geloest" ? "Lösen" : "Schließen",
      totalMinutes: t.totalMinutes,
      activityCount: t.timeEntries.length,
      // Die Gelöst-Mail an den Melder löst der Server nur beim Wechsel auf „geloest" aus
      // (afterTicketChange/resolvedNow in server.js) — beim Schließen nie, deshalb hier so eng gefasst.
      mailTo: status === "geloest" && canReply ? t.reporterEmail : null,
    });
    return ok ? extra : false;
  }
  // Statusauswahl statt Segmentleiste (Nutzerwunsch 2026-09-23): dieselbe PATCH-Logik wie zuvor am
  // Segment-Knopf. Ein natives <select> zeigt den neuen Wert schon vor dem Speichern an — schlägt
  // das PATCH fehl (oder bricht eine künftige Rückfrage ab), springt es auf den alten Status zurück.
  document.getElementById("td-status").addEventListener("change", async (e) => {
    const select = e.target;
    const value = select.value;
    if (value === t.status) return;
    const extra = await confirmStatusIfNeeded(value);
    if (!extra) { select.value = t.status; return; }
    const ok = await patch({ status: value, ...extra });
    if (!ok) select.value = t.status;
  });
  document.getElementById("td-assignee").addEventListener("change", (e) => patch({ assignee: e.target.value }));
  document.getElementById("td-assignee-hint").addEventListener("click", (e) => {
    const b = e.target.closest(".assign-substitute");
    if (b) patch({ assignee: b.dataset.user });
  });
  document.getElementById("td-team")?.addEventListener("change", (e) => patch({ teamId: e.target.value ? Number(e.target.value) : null }));
  document.getElementById("td-priority").addEventListener("change", (e) => patch({ priority: e.target.value }));
  document.getElementById("td-project")?.addEventListener("change", async (e) => {
    const ok = await patch({ projectId: e.target.value ? Number(e.target.value) : null });
    if (!ok) e.target.value = t.project ? String(t.project.id) : "";
  });
  // Kundenportal Schritt 3: "Ansprechpartner" -- wer dieses Ticket im Portal als "eigenes" sieht.
  document.getElementById("td-contact")?.addEventListener("change", (e) => patch({ contactCentralId: e.target.value || null }));
  // Kundenportal (Ausbau, Review 2026-09-24 "Zusätzlich"): einzelne Freigabe unabhängig vom
  // Stichtag des Kunden (lib/portal-internal.js, tickets/server.js). Bugfix (Schritt 3): `patch()`
  // ruft render() mit dem VORHANDENEN `t`-Objekt auf, ohne die Ticketakte neu zu laden — ohne den
  // Wert hier selbst vorab zu setzen, zeigte Statuswort/Badge den alten Zustand bis zum nächsten
  // manuellen Neuladen der Seite.
  document.getElementById("td-portal-mode")?.addEventListener("change", async (e) => {
    const previous = t.portalMode;
    const previousState = t.portalVisibility;
    t.portalMode = e.target.value;
    t.portalVisibility = portalVisibilityFor(t);
    const ok = await patch({ portalMode: t.portalMode });
    if (!ok) { t.portalMode = previous; t.portalVisibility = previousState; render(); }
  });

  wireAiSuggestionCard(t, () => renderTicketDetail(t.id));
  wireKnowPromptCard(t, render);
  window.ticketsRecurrence?.wireTicket(t, { rerender: () => renderTicketDetail(t.id) });

  // --- Gemeinsame Wege für Kopf, Aktionsleiste und Menü „Aktionen" ---
  // Kopf (ab 1181 px immer sichtbar) und Aktionsleiste unten (nur darunter) lösen dieselben
  // Funktionen aus — kein Knopf ruft einen anderen per .click(), der gerade nicht da sein könnte.
  const openNewTravel = () => openTravelDialog({ ticketId: t.id, ticketLabel: `${t.label} · ${t.title}`, onSaved: () => { flash("Reisezeit erfasst."); render(); } });
  const toggleTimer = async () => {
    try {
      if (timerRunning) await stopTimerAndLog();
      else {
        await api(`/api/tickets/${t.id}/timer/start`, { method: "POST" });
        await refreshTimerBar();
        render();
      }
    } catch (err) {
      showStatusError(err.message);
    }
  };
  const goToComment = () => {
    window.stackFold.open("comm");
    const box = document.getElementById("cf-body");
    box.scrollIntoView({ block: "center" });
    box.focus({ preventScroll: true });
  };
  // Nächster Statusschritt (Knopf im Kopf oder in der Leiste, data-status am Knopf).
  const nextStatus = async (b) => { const extra = await confirmStatusIfNeeded(b.dataset.status); if (extra) patch({ status: b.dataset.status, ...extra }); };

  // --- Aktionsleiste unten (unter 1181 px) ---
  document.getElementById("detail-bar").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-bar]");
    if (!b) return;
    const act = b.dataset.bar;
    if (act === "status") nextStatus(b);
    else if (act === "activity") openActivityDialog({ ticketId: t.id, ticketLabel: `${t.label} · ${t.title}`, onSaved: () => { flash("Tätigkeit erfasst."); render(); } });
    else if (act === "travel") openNewTravel();
    else if (act === "material") openAddMaterialDialog(t, render);
    else if (act === "timer") toggleTimer();
    else if (act === "plan") openAppointmentDialog({ ticket: t });
    else if (act === "top") window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    else if (act === "comment") goToComment();
  });

  // --- Kopf: Tätigkeit erfassen, nächster Status, Schnellsymbole, Menü „Aktionen" ---
  document.getElementById("hdr-activity")?.addEventListener("click", () => {
    window.stackFold.open("activities");
    const form = document.getElementById("act-form");
    form.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    document.getElementById("act-desc").focus({ preventScroll: true });
  });
  document.getElementById("hdr-close")?.addEventListener("click", (e) => nextStatus(e.currentTarget));
  document.getElementById("hdr-timer")?.addEventListener("click", toggleTimer);
  document.getElementById("hdr-comment")?.addEventListener("click", goToComment);
  document.getElementById("m-watch").addEventListener("click", async () => {
    try {
      await api(`/api/tickets/${t.id}/watch`, { method: "POST", body: { watch: !t.watching } });
      flash(t.watching ? "Du beobachtest dieses Ticket nicht mehr." : "Du beobachtest dieses Ticket — Änderungen melden sich in der Glocke.");
      render();
    } catch (err) {
      showStatusError(err.message);
    }
  });
  document.getElementById("m-edit")?.addEventListener("click", () => openTicketDialog(t));
  // Eingeklappte Karte erst öffnen — sonst stünde das Eingabefeld unsichtbar im verborgenen Kartenkörper.
  document.getElementById("title-edit")?.addEventListener("click", () => { const el = document.querySelector("h1 [data-inline=title]"); if (el) startInlineEdit(el); });
  document.getElementById("desc-edit")?.addEventListener("click", () => { window.stackFold.open("desc", view); const el = document.querySelector("[data-inline=description]"); if (el) startInlineEdit(el); });
  document.getElementById("m-travel").addEventListener("click", openNewTravel);
  document.getElementById("m-material").addEventListener("click", () => openAddMaterialDialog(t, render));
  document.getElementById("m-protocol").addEventListener("click", () => openProtocolDialog(t, render));
  document.getElementById("m-merge")?.addEventListener("click", () => openMergeDialog(t));
  document.getElementById("m-quote")?.addEventListener("click", () => createQuoteFromTicket(t)); // quotes.js
  document.getElementById("m-complaint").addEventListener("click", () => openComplaintDialog(t));
  document.getElementById("m-trash")?.addEventListener("click", () => moveTicketToTrash(t));
  document.getElementById("m-plan").addEventListener("click", () => openAppointmentDialog({ ticket: t }));
  document.getElementById("m-link").addEventListener("click", () => {
    window.stackFold.open("fold-links");
    const input = document.getElementById("link-other");
    input.scrollIntoView({ block: "center" });
    input.focus({ preventScroll: true });
  });
  document.getElementById("m-status-link").addEventListener("click", async () => {
    const ok = await stackCopy(null, t.statusUrl || "", {
      announce: "Statuslink kopiert",
      onError: () => showStatusError("Kopieren nicht möglich — der Link steht in der Karte „Hilfen“."),
    });
    if (ok) setAutosave("saved", "Statuslink kopiert.");
  });
  // "Als Wissensartikel übernehmen" (nur sichtbar an gelösten/geschlossenen Tickets ohne
  // vorhandenen Eintrag, siehe ticketMenuItemsHtml): derselbe Ablauf wie die Karte „Wissen sichern?"
  // (public/know-prompt-ui.js) -- Vorschau der entfernten Stellen, Bestätigung (kostenpflichtiger
  // Modellaufruf, dieselbe Art Rückfrage wie vorm Lösen/Schließen), dann know.
  document.getElementById("m-know-entry")?.addEventListener("click", () => startKnowEntry(t, { reload: render }));

  // --- Beschreibung: gekürzt auf ~6 Zeilen, „mehr anzeigen" nur, wenn wirklich etwas fehlt ---
  const descText = document.getElementById("desc-text");
  const descMore = document.getElementById("desc-more");
  if (descText && descMore) {
    if (descText.scrollHeight > descText.clientHeight + 2) descMore.classList.remove("hidden");
    descMore.addEventListener("click", () => {
      const open = descText.classList.toggle("is-open");
      descMore.setAttribute("aria-expanded", String(open));
      descMore.textContent = open ? "weniger anzeigen" : "mehr anzeigen";
    });
  }

  // --- Tätigkeiten ---
  wireQuickActivityForm(t, { onSaved: () => { clearPendingTimer(t.id); render(); } });
  currentDetailTicket = t;

  // --- Materialien ---
  wireMaterialsCard(t, { onSaved: () => render() });

  // --- Einsatzprotokolle ---
  wireProtocolsCard(t, { onSaved: () => render() });

  // Verlauf: „Alles" / „Technische Aktivität" / „Kundenkommunikation"
  view.querySelectorAll(".log-chip").forEach((chip) =>
    chip.addEventListener("click", () => {
      view.querySelectorAll(".log-chip").forEach((c) => c.setAttribute("aria-pressed", String(c === chip)));
      document.getElementById("timeline").innerHTML = timelineHtml(t, chip.dataset.log, eventTextFor);
    })
  );

  // --- Tags ---
  const tagError = document.getElementById("tag-error");
  const showTagError = (msg) => { tagError.textContent = msg || ""; tagError.hidden = !msg; };
  document.getElementById("tag-select")?.addEventListener("change", async (e) => {
    const tagId = e.target.value;
    if (!tagId) return;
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

  // --- Aufgaben (public/tasks.js) ---
  wireTasks(view, t, { rerender: render });

  // --- Anhänge ---
  wireFileDrop(document.getElementById("attach-files"), document.getElementById("attach-files-list"));
  wireFileDrop(document.getElementById("cf-files"), document.getElementById("cf-files-list"));
  const attachForm = document.getElementById("attach-form");
  attachForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("attach-files");
    if (!input.files || input.files.length === 0) { stackDialog.fieldError(attachForm.parentElement, "Bitte mindestens eine Datei wählen."); return; }
    stackDialog.clearFieldError(attachForm.parentElement);
    try {
      await apiUpload(`/api/tickets/${t.id}/attachments`, [...input.files]);
      render();
    } catch (err) {
      stackDialog.fieldError(attachForm.parentElement, err.message);
    }
  });
  wireAttachmentDeletes(view, () => render(), (msg) => stackDialog.fieldError(attachForm.parentElement, msg));
  wireAttachmentPortalToggles(view, () => render(), (msg) => stackDialog.fieldError(attachForm.parentElement, msg));

  const commentForm = document.getElementById("comment-form");
  // Kommentarentwurf je Ticket im lokalen Speicher: ein versehentlich geschlossener Reiter oder
  // ein Klick auf „Zurück" mitten im Schreiben kostet sonst den halben Text. Der Entwurf lebt nur
  // in diesem Browser und verschwindet, sobald der Kommentar gespeichert ist.
  const draftKey = `tickets.draft.${t.id}`;
  const bodyEl = document.getElementById("cf-body");
  const draftStatus = document.getElementById("draft-status");
  const draftNote = document.getElementById("draft-note");
  wireTextTemplateButton(bodyEl, "reply", { ticket: t }); // „Vorlage" am Label (text-templates.js)
  function readDraft() {
    try { return localStorage.getItem(draftKey) || ""; } catch { return ""; }
  }
  // Die Art (Antwort/Notiz, TK-01) gehört zum Entwurf: eine als „Interne Notiz“ begonnene Nachricht darf
  // nach Neuladen nicht als Antwort an den Kunden wiederkommen.
  function writeDraft(value) {
    try {
      if (value) {
        localStorage.setItem(draftKey, value);
        localStorage.setItem(`${draftKey}.mode`, commentMode);
      } else {
        localStorage.removeItem(draftKey);
        localStorage.removeItem(`${draftKey}.mode`);
      }
    } catch { /* privates Fenster */ }
  }
  function readDraftMode() {
    try { return localStorage.getItem(`${draftKey}.mode`) === "internal" ? "internal" : "public"; } catch { return "public"; }
  }
  // Segment „Antwort an Kunde / Interne Notiz“ (TK-01). Vorgabe „Antwort an Kunde“ wie früher das leere
  // Kästchen; ein wiederhergestellter Entwurf bringt seine Art mit.
  let commentMode = "public";
  const restored = readDraft();
  if (restored) {
    bodyEl.value = restored;
    commentMode = readDraftMode();
    draftNote.classList.remove("hidden");
  }
  document.getElementById("draft-discard")?.addEventListener("click", () => {
    draftSaver.cancel();
    writeDraft("");
    bodyEl.value = "";
    draftNote.classList.add("hidden");
    if (draftStatus) draftStatus.textContent = "";
    bodyEl.focus();
  });
  // Über das Autosave-Register (public/autosave.js): ein Seitenwechsel spült den letzten
  // Tastendruck noch in den Entwurf, statt ihn mit dem Entprell-Timer zu verlieren.
  const draftSaver = createAutosave({
    delay: 800,
    save: async () => {
      const value = bodyEl.value.trim();
      writeDraft(value);
      setAutosaveStatus(draftStatus, value ? "saved" : "", value ? `Entwurf gesichert ✓ ${autosaveTime()}` : "");
    },
  });
  bodyEl.addEventListener("input", () => draftSaver.schedule());

  // Segment „Antwort an Kunde / Interne Notiz“ (TK-01): bei einer Notiz verschwindet „An Melder senden“.
  const sendBox = document.getElementById("cf-send");
  const updateCommentForm = () => {
    const spec = COMMENT_MODES[commentMode];
    document.querySelectorAll("#cf-mode .seg-btn").forEach((b) => {
      const on = b.dataset.mode === commentMode;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    document.getElementById("cf-mode-hint").textContent = spec.hint;
    document.querySelector('label[for="cf-body"]').textContent = spec.label;
    bodyEl.placeholder = spec.placeholder;
    document.getElementById("cf-send-line").hidden = commentMode === "internal";
    document.getElementById("cf-submit").textContent = commentSubmitLabel(commentMode, sendBox.checked && !sendBox.disabled);
  };
  document.querySelectorAll("#cf-mode .seg-btn").forEach((b) => b.addEventListener("click", () => {
    commentMode = b.dataset.mode;
    updateCommentForm();
    if (bodyEl.value.trim()) draftSaver.schedule(); // Art des Entwurfs mitsichern
  }));
  sendBox.addEventListener("change", updateCommentForm);
  if (commentMode !== "public") updateCommentForm();

  const submitComment = async () => {
    const body = document.getElementById("cf-body").value.trim();
    if (!body) { stackDialog.fieldError(commentForm, "Kommentartext erforderlich."); return; }
    const files = [...(document.getElementById("cf-files").files || [])];
    stackDialog.clearFieldError(commentForm);
    try {
      // Erst die Dateien hochladen, dann den Kommentar: so kennt er ihre Kennungen und die
      // Antwortmail kann sie mitnehmen.
      let attachmentIds = [];
      if (files.length) attachmentIds = (await apiUpload(`/api/tickets/${t.id}/attachments`, files)).attachments.map((a) => a.id);
      const result = await api(`/api/tickets/${t.id}/comments`, {
        method: "POST",
        body: { body, internal: commentMode === "internal", sendMail: commentMode === "public" && sendBox.checked, attachmentIds },
      });
      // Direkt stackDialog.error statt flash(..., "warn") (Review-Nachbesserung): der Melder hat
      // die erwartete Mail nicht bekommen — das darf nicht im 6-Sekunden-Toast der Warnung
      // untergehen. warn() hat in shared/dialog.js keine eigene Standzeit-Option, error() bleibt
      // 10 Sekunden stehen.
      if (result.mail && result.mail.sent === false) window.stackDialog.error("Der Kommentar ist gespeichert, die E-Mail konnte aber nicht versendet werden.");
      else if (result.mail && result.mail.sent && result.mail.skipped && result.mail.skipped.length) {
        window.stackDialog.error(`Antwort gesendet. Zu groß für die E-Mail und nur am Ticket abgelegt: ${result.mail.skipped.join(", ")}.`);
      } else if (result.mail && result.mail.sent) {
        flash(`Antwort an ${result.mail.to} gesendet.`, "ok");
      }
      draftSaver.cancel();
      writeDraft("");
      render();
    } catch (err) {
      stackDialog.fieldError(commentForm, err.message);
    }
  };
  commentForm.addEventListener("submit", (e) => { e.preventDefault(); submitComment(); });
  document.getElementById("cf-body").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitComment(); } });

  // --- Statuslink (maskiert, mit Aufdecken und Kopieren) ---
  wireMaskedFields(view);

  // --- Verknüpfungen ---
  const linkForm = document.getElementById("link-form");
  linkForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = document.getElementById("link-other").value.trim().replace(/^t-?/i, "");
    const number = Number(raw);
    if (!Number.isInteger(number) || number <= 0) { stackDialog.fieldError(linkForm.parentElement, "Bitte eine Ticketnummer angeben, z. B. 1001."); return; }
    stackDialog.clearFieldError(linkForm.parentElement);
    try {
      const other = await findTicketByNumber(number);
      if (!other) { stackDialog.fieldError(linkForm.parentElement, `Kein Ticket mit der Nummer ${number} gefunden.`); return; }
      await api(`/api/tickets/${t.id}/links`, { method: "POST", body: { otherId: other.id, kind: document.getElementById("link-kind").value } });
      render();
    } catch (err) {
      stackDialog.fieldError(linkForm.parentElement, err.message);
    }
  });
  view.querySelectorAll(".link-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog("Verknüpfung lösen? Beide Tickets bleiben erhalten."))) return;
    try {
      await api(`/api/tickets/${t.id}/links/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) {
      stackDialog.fieldError(linkForm.parentElement, err.message);
    }
  }));

  // --- Gerät und Wissenseinträge (beide optional, beide still bei Nichtverfügbarkeit) ---
  document.getElementById("device-pick")?.addEventListener("click", () => openDevicePicker(t));
  document.getElementById("device-clear")?.addEventListener("click", async () => {
    if (!(await window.stackDialog.confirm("Die Gerätezuordnung an diesem Ticket entfernen? Das Gerät selbst bleibt unverändert; du kannst es jederzeit wieder zuordnen.", { title: "Gerät entfernen?", confirmLabel: "Entfernen" }))) return;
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
  loadRunbooks(t);
  loadTicketShares(t);
  if (t.deviceRef) loadDeviceCard(t);
  // Ein laufender Timer, der hier gestoppt wurde, hat seine Minuten ins Schnellformular gelegt.
  applyPendingTimerPrefill(t.id);
  gateTicketWrites();
}

// Schreibaktionen der Ticketakte nach Recht (Live-Test 2026-09-30, F3): wer „Nur lesen" ist, sieht
// keine Knöpfe, die erst beim Klick mit 403 scheitern. Recht je Route: lib/permissions.js. Die
// Knöpfe bleiben im DOM (die Verdrahtung greift per getElementById), sie werden nur verborgen;
// Auswahlfelder und Kästchen bleiben sichtbar, aber gesperrt (der Wert steht weiter da).
// Nur zum Ausblenden — entscheiden tut der Server.
const TICKET_WRITE_GATES = [
  ["zeiten.erfassen", '#hdr-activity, #hdr-timer, [data-bar="activity"], [data-bar="timer"], [data-bar="travel"], #m-travel, #act-form, [data-call-book], [data-appt-log], [aria-controls^="am-"]'],
  ["tickets.kommentieren", '#hdr-comment, [data-bar="comment"], #comment-form'],
  ["material.erfassen", '#mat-add, [data-bar="material"], #m-material, [aria-controls^="mm-"]'],
  ["tickets.planen", '[data-bar="plan"], #m-plan, #appt-new, [aria-controls^="apm-"]'],
  // Wissenseintrag in know anlegen braucht zusätzlich das know-Recht (Audit C14).
  ["know.schreiben", "#m-know-entry, #know-prompt-suggest"],
  ["tickets.bearbeiten", '#hdr-close, [data-bar="status"], #m-edit, #m-link, #m-complaint, #m-protocol, #m-know-entry, #know-prompt, #prot-add, #check-form, .check-del, #attach-form, #link-form, .link-del, #device-pick, #device-clear, .tag-add, .tag-remove, .inline-tip, [data-ai-apply], .rb-start, .attach-del, .attach-portal-toggle'],
];
function applyTicketWriteGates(root) {
  for (const [perm, selector] of TICKET_WRITE_GATES) {
    if (can(perm)) continue;
    root.querySelectorAll(selector).forEach((el) => { el.hidden = true; });
  }
  if (!can("tickets.bearbeiten")) {
    root.querySelectorAll(".fact-select, #td-portal-mode, .check-box").forEach((el) => { el.disabled = true; });
    root.querySelectorAll("[data-inline]").forEach((el) => { el.removeAttribute("data-inline"); el.removeAttribute("tabindex"); el.removeAttribute("title"); });
  }
}
let ticketGateObserver = null;
function gateTicketWrites() {
  if (ticketGateObserver) ticketGateObserver.disconnect();
  const allowed = TICKET_WRITE_GATES.every(([perm]) => can(perm));
  if (allowed) return;
  applyTicketWriteGates(document);
  // Später nachgeladene Teile (Runbook-Vorschläge, Wissenseinträge) bekommen dieselbe Sperre.
  ticketGateObserver = new MutationObserver(() => applyTicketWriteGates(view));
  ticketGateObserver.observe(view, { childList: true, subtree: true });
}

const RUN_STATUS_LABELS = { offen: "Offen", in_arbeit: "In Arbeit", erledigt: "Erledigt", abgebrochen: "Abgebrochen" };
// Statuszeichen wie in runbooks (Status nie nur per Farbe).
const RUN_STATUS_MARK = { offen: "–", in_arbeit: "›", erledigt: "✓", abgebrochen: "✕" };
// Rückkanal runbooks → Ticket (Tiefe-Runde runbooks-tiefe): Verlaufseinträge „runbook_update“.
const RUNBOOK_UPDATE_WORDS = { started: "begonnen", completed: "abgeschlossen", reopened: "wieder geöffnet", cancelled: "abgebrochen", resumed: "wieder aufgenommen" };
// Dieselben Wörter wie share/public/app.js statusLabel().
const SHARE_STATUS_LABELS = { active: "Aktiv", expired: "Abgelaufen", disabled: "Deaktiviert", trash: "Papierkorb" };

// Freigaben zu diesem Ticket (Ausbau-Runde 2026-09-24 "Rückverweise"): still, wenn share nicht
// erreichbar ist -- wie loadKnowledge()/loadRunbooks() daneben.
async function loadTicketShares(t) {
  const list = document.getElementById("share-list");
  if (!list) return;
  let result;
  try {
    result = await api(`/api/tickets/${t.id}/shares`);
  } catch {
    result = { available: false, shares: [] };
  }
  if (!result.available) {
    list.innerHTML = `<li class="muted">– share nicht erreichbar.</li>`;
  } else if (result.shares.length === 0) {
    list.innerHTML = `<li class="muted">Noch keine Freigabe zu diesem Ticket.</li>`;
  } else {
    list.innerHTML = result.shares
      .map(
        (s) => `<li><a href="${escapeHtml(s.url)}">${escapeHtml(s.title)}</a>
      <span class="badge ${s.status === "active" ? "st-ok" : ""}">${escapeHtml(SHARE_STATUS_LABELS[s.status] || s.status)}</span></li>`
      )
      .join("");
  }
}

// Verknüpfte Durchläufe (mit Fortschritt) plus Vorschlag "Runbook R starten", wenn die Kategorie zu
// einer Regel in runbooks passt. Beides still, wenn runbooks nicht erreichbar ist oder der Kunde
// keine zentrale Kennung hat -- wie loadKnowledge() daneben.
async function loadRunbooks(t) {
  const list = document.getElementById("rb-list");
  const suggestBox = document.getElementById("rb-suggest");
  if (!list) return;
  let linked;
  try {
    linked = await api(`/api/tickets/${t.id}/runbook-runs`);
  } catch {
    linked = { available: false, runs: [] };
  }
  if (!linked.available) {
    list.innerHTML = `<li class="muted">– runbooks nicht erreichbar.</li>`;
  } else if (linked.runs.length === 0) {
    list.innerHTML = `<li class="muted">Noch kein Durchlauf verknüpft.</li>`;
  } else {
    list.innerHTML = linked.runs
      .map(
        (r) => `<li><a href="${escapeHtml(r.url)}">${escapeHtml(r.title)}</a>
      <span class="badge ${r.status === "erledigt" ? "st-ok" : r.status === "abgebrochen" ? "st-crit" : ""}">${RUN_STATUS_MARK[r.status] || ""} ${escapeHtml(RUN_STATUS_LABELS[r.status] || r.status)}</span>
      ${r.overdue ? `<span class="badge st-warn">! Überfällig</span>` : ""}
      <span class="muted">${r.progress.percent} %${r.assigneeName ? ` · ${escapeHtml(r.assigneeName)}` : ""}${r.dueAt ? ` · fällig ${escapeHtml(new Date(r.dueAt).toLocaleDateString("de-DE"))}` : ""}</span></li>`
      )
      .join("");
  }
  if (!suggestBox) return;
  let sug;
  try {
    sug = await api(`/api/tickets/${t.id}/runbook-suggestion`);
  } catch {
    sug = { available: false, templates: [] };
  }
  if (!sug.available || sug.templates.length === 0) {
    suggestBox.innerHTML = "";
    return;
  }
  // Rückkanal (Tiefe-Runde runbooks-tiefe): Zuständiger, Frist und Gerät gehen automatisch mit;
  // den Ticket-Status beim Abschluss setzt runbooks nur, wenn hier ausdrücklich angehakt.
  suggestBox.innerHTML = sug.templates
    .map((tpl) => `<button type="button" class="btn btn-primary btn-sm rb-start" data-template="${tpl.templateId}">Runbook „${escapeHtml(tpl.templateName)}“ starten</button>`)
    .join(" ") + `<label class="check rb-close"><input type="checkbox" id="rb-close-status"> Bei Abschluss Ticket auf „gelöst“ setzen</label>`;
  suggestBox.querySelectorAll(".rb-start").forEach((btn) =>
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const closeStatus = document.getElementById("rb-close-status")?.checked ? "geloest" : "";
        await api(`/api/tickets/${t.id}/runbook-start`, { method: "POST", body: { templateId: Number(btn.dataset.template), closeStatus } });
        flash("Runbook gestartet.");
        render();
      } catch (err) {
        btn.disabled = false;
        stackDialog.fieldError(suggestBox, err.message);
      }
    })
  );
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
    .map((i) => `<li>${BOOK_ICON} ${i.url ? `<a href="${escapeHtml(i.url)}">${escapeHtml(i.title)}</a>` : escapeHtml(i.title)}</li>`)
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
  // Auswahl mit Suchfeld (shared/select-search.js): lange Geräteliste, Name · Typ · Standort. Das Gerät
  // des Tickets ist vorgewählt; „Zuordnen“ geht erst bei einem anderen. Der Server schreibt den Verlauf.
  const P = window.ticketDeviceCard;
  const currentKey = t.deviceRef ? t.deviceRef.key || `g${t.deviceRef.deviceId}` : null;
  overlay.querySelector(".dialog-card").innerHTML = `
    <h2>${t.deviceRef ? "Gerät wechseln" : "Gerät zuordnen"}</h2>
    <p class="muted">Die Liste kommt aus der IT-Dokumentation. Am Ticket bleibt nur ein Verweis stehen — Gerätedaten werden nicht kopiert. Die Änderung steht im Verlauf.</p>
    <form id="device-form" class="stack">
      ${field(`<label for="device-select">Gerät</label>`, `<select id="device-select" data-search>${P.pickerOptionsHtml(data.devices, currentKey, escapeHtml)}</select>`, `<span class="hint">${data.devices.length} ${data.devices.length === 1 ? "Gerät" : "Geräte"} dieses Kunden. Zum Suchen einfach lostippen.</span>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="device-save" disabled>Zuordnen</button>
      </div>
    </form>`;
  const select = overlay.querySelector("#device-select");
  const save = overlay.querySelector("#device-save");
  const refresh = () => { save.disabled = !P.pickerState(data.devices, select.value, currentKey).changed; };
  select.addEventListener("change", refresh);
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#device-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const { ref, changed } = P.pickerState(data.devices, select.value, currentKey);
    if (!ref || !changed) return;
    save.disabled = true;
    try {
      await api(`/api/tickets/${t.id}/device`, { method: "PUT", body: { deviceRef: ref } });
      overlay.remove();
      render();
    } catch (err) {
      stackDialog.fieldError(overlay, err.message);
      refresh();
    }
  });
  select.focus();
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
// Reklamation: fragt nur, WAS reklamiert wird — alles andere (Kunde, Vertrag, Melder, Gerät,
// Zuständigkeit) übernimmt der Server vom Original und verknüpft beide Tickets.
function openComplaintDialog(t) {
  const overlay = openDialog(`
    <h2>Reklamation zu ${escapeHtml(t.label)}</h2>
    <p class="muted">Legt ein neues Ticket beim selben Kunden an (Priorität hoch, Kategorie „Reklamation“), übernimmt Melder, Gerät und Zuständigkeit und verknüpft es mit ${escapeHtml(t.label)}.</p>
    <form id="complaint-form" class="stack">
      ${field(`<label for="cp-desc">Was wird reklamiert? <span aria-hidden="true">*</span></label>`, `<textarea id="cp-desc" rows="4" maxlength="20000" required placeholder="z. B. Drucker druckt nach dem Einsatz wieder nicht"></textarea>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Reklamation anlegen</button></div>
    </form>
  `);
  overlay.querySelector("#cp-desc").focus();
  wireDialogForm(overlay, "#complaint-form", async () => {
    const description = overlay.querySelector("#cp-desc").value.trim();
    if (!description) { stackDialog.fieldError(overlay, "Bitte kurz beschreiben, was reklamiert wird."); return; }
    const created = await api(`/api/tickets/${t.id}/complaint`, { method: "POST", body: { description } });
    overlay.remove();
    flash(`${created.label} als Reklamation zu ${t.label} angelegt.`);
    navigate(`#/tickets/${created.id}`);
  });
}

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
      Es wandern ${m.comments} Kommentar(e), ${m.times} Zeiteintrag/-einträge (${fmtMinutes(m.minutes)}), ${m.materials || 0} Material(ien), ${m.appointments || 0} Termin(e), ${m.attachments} Anhang/Anhänge, ${m.tags} Tag(s) und ${m.watchers} Beobachter.
      ${m.protocolsStay ? `<br>${m.protocolsStay} Einsatzprotokoll(e) bleiben an ${escapeHtml(previewData.source.label)} — sie sind unveränderliche Schnappschüsse.` : ""}
      ${previewData.customerChanges ? `<br><strong>Achtung:</strong> Der Kunde wechselt von ${escapeHtml(previewData.source.customerName || "—")} zu ${escapeHtml(previewData.target.customerName || "—")} — die Zeiten landen im Leistungsnachweis des Ziels, Kommentare und Anhänge werden intern (der Melder des Ziels sieht sie nicht).` : ""}`;
    preview.classList.remove("hidden");
  }
  overlay.querySelector("#mg-target").addEventListener("input", () => { clearTimeout(previewTimer); previewTimer = setTimeout(refreshPreview, 400); });

  wireDialogForm(overlay, "#merge-form", async () => {
    const number = Number(overlay.querySelector("#mg-target").value.trim().replace(/^t-?/i, ""));
    if (!Number.isInteger(number) || number <= 0) { stackDialog.fieldError(overlay, "Bitte eine Ticketnummer angeben."); return; }
    const target = await findTicketByNumber(number);
    if (!target) { stackDialog.fieldError(overlay, `Kein Ticket mit der Nummer ${number} gefunden.`); return; }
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
    <div class="list-head">
      <p class="list-count" role="status"><strong>${rows.length}</strong> ${rows.length === 1 ? "Kunde" : "Kunden"} <span class="muted">· Meldeformular je Kunde über „Meldeformular"</span></p>
      ${inactiveCount > 0 ? `<label class="check-line"><input type="checkbox" id="cust-show-inactive" ${customersShowInactive ? "checked" : ""}> Inaktive einblenden (${inactiveCount} im Papierkorb)</label>` : ""}
    </div>
    <div id="customers-body"></div>
  `;
  document.getElementById("cust-show-inactive")?.addEventListener("change", (e) => { customersShowInactive = e.target.checked; render(); });
  const body = document.getElementById("customers-body");
  if (customersCache.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Noch keine Kunden</h2><p>Ein Kunde bündelt Tickets, Verträge und den Leistungsnachweis. Jeder Kunde kann ein eigenes Meldeformular bekommen.${can("kunden.verwalten") ? " Den ersten legst du mit „Kunde anlegen“ oben rechts an." : ""}</p></div>`;
    return;
  }
  if (rows.length === 0) {
    body.innerHTML = `<p class="muted">Keine aktiven Kunden — „Inaktive einblenden" oben zeigt die deaktivierten.</p>`;
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Kundenliste</caption>
    <thead><tr><th scope="col">Nummer</th><th scope="col">Name</th><th scope="col">Kontakt</th><th scope="col" class="num">Offene Tickets</th><th scope="col" class="num">Aktive Verträge</th><th scope="col">Meldeformular</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${rows.map((c) => `<tr data-row-menu="ticket-customer" data-id="${c.id}">
      <td>${stackFormat.ident(c.number)}</td>
      <td class="name-cell"><button type="button" class="row-link customer-edit-btn" data-id="${c.id}">${escapeHtml(c.name)}</button>${c.active === false ? ` <span class="st-text st-warn">● im Papierkorb</span>` : ""}${c.notes ? `<br><span class="muted text-xs">${escapeHtml(c.notes.slice(0, 80))}${c.notes.length > 80 ? "…" : ""}</span>` : ""}${c.active === false ? `<br><span class="muted text-xs">Daten ausgeblendet · ${c.trashUrl ? `<a href="${escapeHtml(c.trashUrl)}">im Kundenstamm wiederherstellen</a>` : "im Kundenstamm wiederherstellen"}</span>` : ""}</td>
      <td>${c.contactName ? escapeHtml(c.contactName) : "—"}${c.contactEmail ? `<br><a href="mailto:${escapeHtml(c.contactEmail)}">${escapeHtml(c.contactEmail).replace("@", "<wbr>@")}</a>` : ""}</td>
      <td class="num">${c.openTickets}</td>
      <td class="num">${c.activeContracts}</td>
      <td>${c.formEnabled ? `<span class="st-text st-ok is-quiet">✓ Aktiv</span>` : `<span class="st-text st-none">– aus</span>`}</td>
      <td class="row-menu-cell">${rowMenuButtonHtml(`Aktionen für ${c.name}`)}</td>
    </tr>`).join("")}</tbody>
  </table></div>`;
  body.querySelectorAll(".customer-edit-btn").forEach((b) => b.addEventListener("click", () => openCustomerDialog(customersCache.find((c) => c.id === Number(b.dataset.id)))));
}
// Zeilenmenü der Kundenverwaltung: was vorher als vier Knöpfe in jeder Zeile stand.
async function deactivateCustomer(id) {
  if (!(await confirmDialog("Kunden wirklich deaktivieren? Das geht nur ohne Tickets. Er verschwindet aus Auswahlfeldern; seine Daten (Verträge, Leistungsnachweis) bleiben erhalten.", "Deaktivieren"))) return;
  try {
    await api(`/api/customers/${id}`, { method: "DELETE" });
    render();
  } catch (err) {
    view.querySelector("#customers-body")?.insertAdjacentHTML("afterbegin", `<p class="field-error">${escapeHtml(err.message)}</p>`);
  }
}
if (window.stackRowMenu) {
  window.stackRowMenu.define("ticket-customer", (row) => {
    const c = customersCache.find((x) => String(x.id) === row.dataset.id);
    if (!c) return [];
    return [
      { label: "Meldeformular", run: () => openFormTokenDialog(c.id) },
      { label: "Monatsbericht", href: `#/monatsbericht?customer=${c.id}` },
      { label: "Tickets dieses Kunden", href: `#/tickets?customer=${c.id}` },
      c.centralId && { label: "Kundenakte öffnen", href: moduleUrl("customers", `/#/kunden/${encodeURIComponent(c.centralId)}`) },
      c.centralId && { label: "IT-Dokumentation des Kunden", href: moduleUrl("doku", "/#/it-doku", { customer: c.centralId }) },
      can("kunden.deaktivieren") && { label: "Deaktivieren", danger: true, run: () => deactivateCustomer(c.id) },
    ];
  });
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
      <p class="muted text-xs">Adresse, weitere Ansprechpartner, Tags und Notizen im Firmenstammdatensatz pflegst du im Kundenstamm${centralLink ? "." : " (Link erscheint hier, sobald der Kunde übernommen ist)."} Ansprechpartner-E-Mail unten nutzt tickets nur für die automatische Zuordnung eingehender Mails.</p>
      ${c.active === false ? `<p class="st-text st-none">● Dieser Kunde ist im Kundenstamm deaktiviert und steht in Auswahlfeldern nicht mehr zur Verfügung.</p>` : ""}
      ${centralLink ? `<div class="actions" style="justify-content:flex-start;">${centralLink}</div>` : ""}
      <div class="field-row">
        ${field(`<label for="cu-contact">Ansprechpartner</label>`, `<input id="cu-contact" maxlength="200" value="${escapeHtml(c.contactName || "")}">`)}
        ${field(`<label for="cu-email">E-Mail</label>`, `<input id="cu-email" type="email" maxlength="254" value="${escapeHtml(c.contactEmail || "")}">`)}
      </div>
      ${field(`<label for="cu-notes">Notizen</label>`, `<textarea id="cu-notes" rows="3" maxlength="5000">${escapeHtml(c.notes || "")}</textarea>`)}
      ${existing ? `<div class="field">
        <label class="switch-line"><input type="checkbox" role="switch" id="cu-csat" aria-describedby="cu-csat-hint" ${c.csatEnabled ? "checked" : ""}> <span>Zufriedenheitsabfrage per Mail nach dem Schließen</span></label>
        <p class="muted text-xs" id="cu-csat-hint">Beim Schließen eines Tickets bekommt der Ansprechpartner mit Portalzugang eine Mail mit Link zur Bewertung im Kundenportal (höchstens eine je Ticket und je Kontakt in 7 Tagen). Vorgabe: aus.</p>
      </div>` : ""}
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("cu") : `<div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Kunde anlegen</button>
      </div>`}
    </form>
  `);
  const readCustomer = () => ({ name: overlay.querySelector("#cu-name").value, contactName: overlay.querySelector("#cu-contact").value, contactEmail: overlay.querySelector("#cu-email").value, notes: overlay.querySelector("#cu-notes").value, csatEnabled: overlay.querySelector("#cu-csat") ? overlay.querySelector("#cu-csat").checked : undefined });
  // Bestehender Kunde: Ansprechpartner und Notizen speichern sich selbst. Name (geht als Umbenennung
  // an den Kundenstamm und damit an alle Apps) und E-Mail (Zuordnung eingehender Mails) erst mit
  // „Fertig" — bis dahin geht der bisherige Wert mit, der Abgleich läuft also höchstens einmal.
  if (existing) {
    const HOLD = "#cu-name, #cu-email";
    const form = overlay.querySelector("#customer-form");
    const held = deferredValues(readCustomer, ["name", "contactEmail"]);
    wireAutosaveDialog(overlay, "#customer-form", {
      deferred: HOLD,
      validate: ({ final }) => formValidityMessage(form, final ? "" : HOLD) || (final && !overlay.querySelector("#cu-name").value.trim() ? "Name: erforderlich." : ""),
      save: async ({ final }) => {
        const body = held.apply(readCustomer(), final);
        await api(`/api/customers/${existing.id}`, { method: "PUT", body });
        held.commit(body);
      },
      afterClose: () => { if (activeTab === "customers") render(); else navigate("#/eingang/formulare"); },
    });
    return;
  }
  wireDialogForm(overlay, "#customer-form", async () => {
    await saveRecord("/api/customers", null, readCustomer());
    overlay.remove();
    if (activeTab === "customers") render();
    else navigate("#/eingang/formulare");
  });
}

async function openFormTokenDialog(customerId) {
  let c = await api(`/api/customers/${customerId}`);
  const overlay = openDialog(`<h2>Meldeformular: ${escapeHtml(c.name)}</h2><div id="ft-body"></div>`);
  function renderBody() {
    const body = overlay.querySelector("#ft-body");
    body.innerHTML = `
      <p class="muted">Über diesen Link melden Mitarbeiter des Kunden Störungen ohne Anmeldung. Der Link enthält ein Geheimnis — nur an den Kunden weitergeben.</p>
      <div class="facts mt-3 mb-3 mx-0"><div><dt>Zustand</dt><dd>${c.formEnabled ? `<span class="st-text st-ok is-quiet">✓ Aktiv</span>` : `<span class="st-text st-none">– Deaktiviert</span>`}</dd></div></div>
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
        stackDialog.fieldError(overlay, err.message);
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
// Vorbefüllung aus der Einrichtung der Kundenakte (P13), einmalig; danach verschwindet `vorlage`
// aus der Adresse, damit ein erneutes Rendern den Dialog nicht wieder öffnet.
let contractPrefill = null;
function takeContractPrefill() {
  const p = contractPrefill;
  contractPrefill = null;
  if (!p) return null;
  const [hashPath, hashQuery] = location.hash.split("?");
  const qs = new URLSearchParams(hashQuery || "");
  qs.delete("vorlage");
  history.replaceState(null, "", `${location.pathname}${location.search}${hashPath}${qs.toString() ? `?${qs}` : ""}`);
  return p;
}

async function renderContracts() {
  await loadCustomers();
  const data = await api(`/api/contracts${contractFilter.customerId ? `?customerId=${contractFilter.customerId}` : ""}`);
  await loadActivityTypes().catch(() => ({}));
  view.innerHTML = `
    <div class="toolbar list-toolbar">
      <label class="sr-only" for="cf-customer">Kunde</label>
      <select id="cf-customer">${customerOptionsHtml(contractFilter.customerId, { empty: "Alle Kunden" })}</select>
      <p class="list-count" role="status"><strong>${data.contracts.length}</strong> ${data.contracts.length === 1 ? "Vertrag" : "Verträge"}</p>
    </div>
    <div id="contracts-body"></div>
  `;
  document.getElementById("cf-customer").addEventListener("change", (e) => { contractFilter.customerId = e.target.value; renderContracts(); });
  const body = document.getElementById("contracts-body");
  const prefill = takeContractPrefill();
  if (prefill) openContractDialog(null, prefill);
  if (data.contracts.length === 0) {
    body.innerHTML = `<div class="empty-state"><h2>Noch keine Verträge</h2><p>Ein Vertrag legt fest, wie Arbeitszeit abgerechnet wird (Stundenpaket, Flatrate, Einzelabrechnung) und welche SLA-Fristen für Tickets des Kunden gelten.${can("vertraege.verwalten") ? " Den ersten legst du mit „Vertrag anlegen“ oben rechts an." : ""}</p></div>`;
    return;
  }
  const byCustomer = new Map();
  for (const c of data.contracts) {
    if (!byCustomer.has(c.customerId)) byCustomer.set(c.customerId, []);
    byCustomer.get(c.customerId).push(c);
  }
  body.innerHTML = [...byCustomer.entries()].map(([cid, list]) => `
    <section class="card mb-4">
      <h3>${escapeHtml(customerName(cid))}</h3>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Verträge</caption>
        <thead><tr><th scope="col">Vertrag</th><th scope="col">Art</th><th scope="col">Periode</th><th scope="col">Kontingent (laufende Periode)</th><th scope="col">Ablauf</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${list.map((c) => `<tr data-row-menu="">
          <td><button type="button" class="row-link contract-edit-btn" data-id="${c.id}">${escapeHtml(c.name)}</button>${contractMoneyHint(c)}${unitOverviewHintHtml(c)}</td>
          <td>${KIND_LABELS[c.kind]}${c.hoursIncluded ? ` · ${c.hoursIncluded.toLocaleString("de-DE")} h` : ""}${c.defaultActivityType ? `<br><span class="muted text-xs">Vorgabe ${activityPillHtml(c.defaultActivityType, { withWord: false })}</span>` : ""}</td>
          <td>${PERIOD_LABELS[c.period]}${c.usage && c.usage.window ? `<br><span class="muted text-xs">${fmtDay(c.usage.window.start)}${c.usage.window.end ? ` – ${fmtDay(c.usage.window.end)}` : " – offen"}</span>` : ""}</td>
          <td>${quotaHtml(c.usage)}</td>
          <td>${c.renewsAt ? `${fmtDay(c.renewsAt)}<br><span class="${RENEWAL_CLASS[c.renewalState] || ""}">${RENEWAL_LABELS[c.renewalState] || ""}</span>${renewalStageHtml(c)}` : '<span class="muted">unbefristet</span>'}</td>
          <td>${c.active ? `<span class="st-text st-ok is-quiet">✓ Aktiv</span>` : `<span class="st-text st-none">– Inaktiv</span>`}</td>
<td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${c.name}`)}<div data-row-actions hidden>${can("vertraege.loeschen") ? `<button type="button" class="btn btn-danger btn-sm contract-delete-btn" data-id="${c.id}">Löschen</button>` : ""}</div></td>
        </tr>`).join("")}</tbody>
      </table></div>
    </section>`).join("");
  body.querySelectorAll(".contract-edit-btn").forEach((b) => b.addEventListener("click", () => openContractDialog(data.contracts.find((c) => c.id === Number(b.dataset.id)))));
  body.querySelectorAll("[data-unit-count]").forEach((b) => b.addEventListener("click", () => openUnitCountDialog(Number(b.dataset.unitCount), () => { if (activeTab === "contracts") render(); })));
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

// --- Papierkorb (Design-Welle 5) --------------------------------------------------------------------
// „In den Papierkorb“ im Menü „Aktionen“ der Akte (nur mit „Tickets löschen“). Der Server lehnt ab, wenn
// Zeiten, Material, Protokolle, eine laufende Zeitmessung oder eingehängte Tickets daran hängen — die
// Meldung nennt, was.
async function moveTicketToTrash(t) {
  const ok = await stackDialog.confirm(`${t.label} „${t.title}“ in den Papierkorb legen? Es verschwindet aus Listen, Suche, Berichten und dem Kundenportal. Im Papierkorb lässt es sich wiederherstellen.`, { title: "Ticket löschen", confirmLabel: "In den Papierkorb", danger: true });
  if (!ok) return;
  try {
    await api(`/api/tickets/${t.id}`, { method: "DELETE" });
    flash(`${t.label} liegt im Papierkorb.`);
    backToList();
  } catch (err) {
    stackDialog.error(err.message);
  }
}

async function renderTicketTrash() {
  view.innerHTML = `<section class="card"><div class="table-wrap" id="trash-body" aria-busy="true"><p class="muted">${stackText.LOADING}</p></div></section>`;
  const body = document.getElementById("trash-body");
  let items;
  try {
    items = (await api("/api/ticket-trash")).items;
  } catch (err) {
    body.removeAttribute("aria-busy");
    body.innerHTML = `<p class="field-error">Papierkorb konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    return;
  }
  body.removeAttribute("aria-busy");
  if (!items.length) {
    body.innerHTML = `<div class="empty-state"><h2>Der Papierkorb ist leer</h2><p>Gelöschte Tickets landen hier. Löschen geht in der Ticketakte über „Aktionen“ → „In den Papierkorb“.</p></div>`;
    return;
  }
  const names = new Map(items.map((i) => [String(i.id), i]));
  body.innerHTML = `<table class="data-table"><caption class="sr-only">Tickets im Papierkorb</caption>
    <thead><tr><th scope="col">Ticket</th><th scope="col">Titel</th><th scope="col">Kunde</th><th scope="col">Gelöscht</th><th scope="col">Anhänge</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${items.map((i) => `<tr data-row-menu="" data-id="${i.id}">
      <td>${stackFormat.ident(i.label)}</td>
      <td>${escapeHtml(i.title)}</td>
      <td>${escapeHtml(i.customerName || "")}</td>
      <td>${fmtDate(i.deletedAt)}${i.deletedBy ? ` <span class="muted">von ${escapeHtml(i.deletedBy)}</span>` : ""}</td>
      <td>${i.attachmentCount ? escapeHtml(String(i.attachmentCount)) : '<span class="muted">—</span>'}</td>
      <td class="row-menu-cell no-print"><button type="button" class="btn btn-secondary btn-sm trash-restore" data-id="${i.id}">Wiederherstellen</button>${rowMenuButtonHtml(`Aktionen für ${i.label}`)}<div data-row-actions hidden><button type="button" class="btn btn-danger btn-sm trash-purge" data-id="${i.id}">Endgültig löschen</button></div></td>
    </tr>`).join("")}</tbody>
  </table>`;
  body.querySelectorAll(".trash-restore").forEach((b) => b.addEventListener("click", async () => {
    const it = names.get(b.dataset.id);
    try {
      await api(`/api/tickets/${it.id}/restore`, { method: "POST" });
      flash(`${it.label} ist wiederhergestellt.`);
      renderTicketTrash();
    } catch (err) {
      stackDialog.error(err.message);
    }
  }));
  body.querySelectorAll(".trash-purge").forEach((b) => b.addEventListener("click", async () => {
    const it = names.get(b.dataset.id);
    const files = it.attachmentCount ? ` samt ${it.attachmentCount} ${it.attachmentCount === 1 ? "Anhang" : "Anhängen"}` : "";
    const ok = await stackDialog.confirm(`${it.label} „${it.title}“ endgültig löschen${files}? Kommentare, Verlauf und Dateien sind danach weg, das lässt sich nicht rückgängig machen.`, { title: "Endgültig löschen", confirmLabel: "Endgültig löschen", danger: true });
    if (!ok) return;
    try {
      await api(`/api/tickets/${it.id}/purge`, { method: "POST" });
      flash(`${it.label} ist endgültig gelöscht.`);
      renderTicketTrash();
    } catch (err) {
      stackDialog.error(err.message);
    }
  }));
}

// Kurzinfo unter dem Vertragsnamen: Stundensatz, Pauschale, Mehrstundensatz, Übertrag.
function contractMoneyHint(c) {
  const parts = [];
  if (c.hourlyRateCents) parts.push(`${fmtEuroCents(c.hourlyRateCents)}/h`);
  if (c.periodFeeCents) parts.push(`Pauschale ${fmtEuroCents(c.periodFeeCents)}/${PERIOD_LABELS[c.period] || c.period}`);
  if (c.overageRateCents) parts.push(`Mehrstunden ${fmtEuroCents(c.overageRateCents)}/h`);
  if (c.quotaCarryover) parts.push("mit Übertrag");
  if (c.slaCalendar === "business") {
    const always = (c.sla24x7Priorities || []).map((p) => PRIORITY_LABELS[p] || p);
    parts.push(`SLA in Geschäftszeit${always.length ? ` (${always.join(", ")} rund um die Uhr)` : ""}`);
  } else {
    parts.push("SLA rund um die Uhr (24/7)");
  }
  if (c.slaPauseWaiting) parts.push("‖ SLA-Pause bei „Wartet auf Kunde“");
  return parts.length ? `<br><span class="muted text-xs">${escapeHtml(parts.join(" · "))}</span>` : "";
}

async function openContractDialog(existing, prefill = null) {
  await loadActivityTypes().catch(() => ({}));
  const c = existing || prefill || {};
  // Neuer Vertrag: Vorgabe Geschäftszeiten; ein bestehender zeigt seinen gespeicherten Kalender.
  const slaCal = existing ? (c.slaCalendar === "business" ? "business" : "24x7") : "business";
  const slaInputs = (prefix, values) => `<div class="field-row">${meta.priorities.map((p) => field(`<label for="${prefix}-${p}">${PRIORITY_LABELS[p]}</label>`, `<input id="${prefix}-${p}" type="number" min="0.25" max="8760" step="0.25" value="${values && values[p] != null ? values[p] : ""}" placeholder="Std.">`)).join("")}</div>`;
  const overlay = openDialog(`
    <h2>${existing ? "Vertrag bearbeiten" : "Vertrag anlegen"}</h2>
    <form id="contract-form" class="stack">
      ${existing ? `<p class="muted">Kunde: <strong>${escapeHtml(customerName(c.customerId))}</strong></p>` : field(`<label for="co-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="co-customer" required>${customerOptionsHtml(prefill && prefill.customerId ? prefill.customerId : "")}</select>`)}
      ${prefill ? `<p class="muted small">Vorbefüllt aus der Einrichtung in der Kundenakte — erst „Speichern“ legt den Vertrag an.</p>` : ""}
      ${field(`<label for="co-name">Bezeichnung <span aria-hidden="true">*</span></label>`, `<input id="co-name" required maxlength="120" value="${escapeHtml(c.name || "")}" placeholder="Wartung Basis 10 h">`)}
      <div class="field-row">
        ${field(`<label for="co-kind">Art</label>`, `<select id="co-kind">${Object.entries(KIND_LABELS).map(([v, l]) => `<option value="${v}" ${(c.kind || "stundenpaket") === v ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        ${field(`<label for="co-hours">Enthaltene Stunden</label>`, `<input id="co-hours" type="number" min="0" step="0.5" value="${c.hoursIncluded ?? ""}" placeholder="10">`, `<span class="hint">Pflicht beim Stundenpaket.</span>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="co-period">Periode</label>`, `<select id="co-period">${Object.entries(PERIOD_LABELS).map(([v, l]) => `<option value="${v}" ${(c.period || "monat") === v ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        ${field(`<label for="co-start">Periodenbeginn <span aria-hidden="true">*</span></label>`, `<input id="co-start" type="date" required value="${c.periodStart || todayIso().slice(0, 8) + "01"}">`)}
      </div>
      ${field(`<label for="co-renews">Ablaufdatum</label>`, `<input id="co-renews" type="date" value="${c.renewsAt || ""}">`, `<span class="hint">Nach Ablauf wird der Vertrag neuen Tickets nicht mehr automatisch zugeordnet.</span>`)}
      ${can("preise.sehen") ? `<fieldset class="field-group"><legend>Abrechnung (Beträge netto)</legend>
        <div class="field-row">
          ${field(`<label for="co-rate">Stundensatz (€)</label>`, `<input id="co-rate" inputmode="decimal" value="${centsToEuroInput(c.hourlyRateCents)}" placeholder="95,00">`, `<span class="hint">Einzelabrechnung: jede Stunde. Stundenpaket: Mehrstunden, wenn kein eigener Satz.</span>`)}
          ${field(`<label for="co-fee">Pauschale je Periode (€)</label>`, `<input id="co-fee" inputmode="decimal" value="${centsToEuroInput(c.periodFeeCents)}" aria-describedby="co-fee-hint">`, `<span class="hint" id="co-fee-hint">Leer lassen: keine Pauschale.</span>`)}
        </div>
        <div class="field-row">
          ${field(`<label for="co-overage">Mehrstundensatz (€)</label>`, `<input id="co-overage" inputmode="decimal" value="${centsToEuroInput(c.overageRateCents)}" aria-describedby="co-overage-hint">`, `<span class="hint" id="co-overage-hint">Nur Stundenpaket: Stunden über dem Kontingent. Leer lassen: der Stundensatz gilt.</span>`)}
          ${field(`<label for="co-tax">Steuersatz</label>`, `<select id="co-tax">${[[1900, "19 %"], [700, "7 %"], [0, "0 % (steuerfrei/Reverse Charge)"]].map(([v, l]) => `<option value="${v}" ${(c.taxRateBp ?? 1900) === v ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
        </div>
        ${field(`<label for="co-article">Artikel im Buchhaltungssystem</label>`, `<input id="co-article" maxlength="60" value="${escapeHtml(c.billingArticle || "")}" placeholder="optional, z. B. WARTUNG-10">`)}
        <label class="switch-line"><input type="checkbox" role="switch" id="co-carry" ${c.quotaCarryover ? "checked" : ""}> <span>Kontingent-Übertrag: ungenutzte Stunden gehen eine Periode weiter</span></label>
      </fieldset>
      ${unitPricingFieldsetHtml(c)}` : ""}
      ${field(`<label for="co-type">Vorgabe-Zeitart für Tätigkeiten</label>`, `<select id="co-type"><option value="">— keine —</option>${activityOptionsHtml(c.defaultActivityType || "")}</select>`, `<span class="hint">Zum Beispiel MSP Level 2 bei einem MSP-Vertrag. Ohne Vorgabe gilt die zuletzt benutzte Zeitart, sonst AZ0.</span>`)}
      <fieldset class="field-group"><legend>Reaktionszeit in Stunden (leer = Standard 1 / 4 / 8 / 24)</legend>${slaInputs("co-resp", c.slaResponseHours)}</fieldset>
      <fieldset class="field-group"><legend>Lösungszeit in Stunden (leer = Standard 8 / 24 / 72 / 168)</legend>${slaInputs("co-res", c.slaResolveHours)}</fieldset>
      <fieldset class="field-group"><legend>Kalender der SLA-Uhr</legend>
        ${field(`<label for="co-cal">Fristen zählen in</label>`, `<select id="co-cal" aria-describedby="co-cal-hint"><option value="business" ${slaCal === "business" ? "selected" : ""}>Geschäftszeiten (ohne Wochenende, Feiertage und freie Tage)</option><option value="24x7" ${slaCal === "24x7" ? "selected" : ""}>24/7 (rund um die Uhr)</option></select>`, `<span class="hint" id="co-cal-hint">Geschäftszeiten, Feiertage und freie Tage stehen unter Einstellungen → Allgemein → Einstellungen, Abschnitt „Geschäftszeiten und Feiertage“. Ein neuer Wert gilt für neue Tickets und bei Prioritätswechsel; schon berechnete Fristen bleiben, wie sie sind.</span>`)}
        <div id="co-247-wrap" ${slaCal === "business" ? "" : "hidden"}>
          <p class="muted">Trotzdem rund um die Uhr für:</p>
          <div class="field-row">${meta.priorities.map((p) => `<label class="check"><input type="checkbox" id="co-247-${p}" ${(c.sla24x7Priorities || []).includes(p) ? "checked" : ""}> ${PRIORITY_LABELS[p]}</label>`).join("")}</div>
        </div>
      </fieldset>
      <label class="switch-line"><input type="checkbox" role="switch" id="co-sla-pause" aria-describedby="co-sla-pause-hint" ${c.slaPauseWaiting ? "checked" : ""}> <span>SLA-Uhr anhalten, solange das Ticket auf den Kunden wartet</span></label>
      <p class="hint" id="co-sla-pause-hint">Aus (Standard): die Fristen laufen durch. An: bei „Wartet auf Kunde“ steht die Uhr; danach verschieben sich die offenen Fristen um die Wartezeit, beides steht im Verlauf. Gilt für Pausen, die nach dem Umschalten beginnen.</p>
      ${field(`<label for="co-notes">Notizen</label>`, `<textarea id="co-notes" rows="2" maxlength="5000">${escapeHtml(c.notes || "")}</textarea>`)}
      <label class="check"><input type="checkbox" id="co-active" ${c.active === false ? "" : "checked"}> Aktiv</label>
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("co") : `<div class="actions">
        <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Vertrag anlegen</button>
      </div>`}
    </form>
  `);
  const calSelect = overlay.querySelector("#co-cal");
  calSelect.addEventListener("change", () => { overlay.querySelector("#co-247-wrap").hidden = calSelect.value !== "business"; });
  const slaValues = (prefix) => {
    const out = {};
    for (const p of meta.priorities) {
      const v = overlay.querySelector(`#${prefix}-${p}`).value;
      if (v !== "") out[p] = Number(v);
    }
    return Object.keys(out).length ? out : null;
  };
  // Liest den Vertrag; error = erste ungültige Angabe. Mit final = false zählen zurückgehaltene
  // Beträge nicht (deferredValues liefert dann die gespeicherten).
  const readContract = (final = true) => {
    const body = {
      customerId: existing ? c.customerId : overlay.querySelector("#co-customer").value,
      name: overlay.querySelector("#co-name").value,
      kind: overlay.querySelector("#co-kind").value,
      hoursIncluded: overlay.querySelector("#co-hours").value,
      period: overlay.querySelector("#co-period").value,
      periodStart: overlay.querySelector("#co-start").value,
      renewsAt: overlay.querySelector("#co-renews").value,
      slaResponseHours: slaValues("co-resp"),
      slaResolveHours: slaValues("co-res"),
      notes: overlay.querySelector("#co-notes").value,
      active: overlay.querySelector("#co-active").checked,
      defaultActivityType: overlay.querySelector("#co-type").value || null,
      slaPauseWaiting: overlay.querySelector("#co-sla-pause").checked,
      slaCalendar: overlay.querySelector("#co-cal").value,
      sla24x7Priorities: meta.priorities.filter((p) => overlay.querySelector(`#co-247-${p}`).checked),
    };
    // Beträge nur mit „Preise sehen" — sonst behält der Server die gespeicherten.
    if (can("preise.sehen")) {
      for (const [id, key, label] of [["co-rate", "hourlyRateCents", "Stundensatz"], ["co-fee", "periodFeeCents", "Pauschale"], ["co-overage", "overageRateCents", "Mehrstundensatz"]]) {
        const r = parseEuroToCents(overlay.querySelector(`#${id}`).value);
        if (r.error) {
          if (final) return { error: `${label}: ${r.error}`, focus: `#${id}` };
          continue;
        }
        body[key] = r.value;
      }
      body.taxRateBp = Number(overlay.querySelector("#co-tax").value);
      body.billingArticle = overlay.querySelector("#co-article").value;
      body.quotaCarryover = overlay.querySelector("#co-carry").checked;
      const unit = readUnitPricing(overlay, final);
      if (unit.error) {
        if (final) return { error: unit.error, focus: unit.focus };
      } else {
        body.unitPricing = unit.value;
      }
    }
    return { body };
  };
  // Bestehender Vertrag: Bezeichnung, Ablaufdatum, Vorgabe-Zeitart und Notizen speichern sich selbst.
  // Alles, was Abrechnung, Kontingent, Fristen oder Aktivität berührt, erst mit „Fertig".
  if (existing) {
    // Pauschalen je Gerät/Benutzer ([id^="co-up-"]) sind Abrechnungsfelder: ebenfalls erst mit „Fertig".
    const HOLD = "#co-kind, #co-hours, #co-period, #co-start, #co-rate, #co-fee, #co-overage, #co-tax, #co-article, #co-carry, [id^=\"co-up-\"], [id^=\"co-resp-\"], #co-sla-pause, #co-cal, [id^=\"co-247-\"], #co-active";
    const form = overlay.querySelector("#contract-form");
    // Zurückgehaltene Werte kommen aus dem geladenen Vertrag, nicht aus dem Formular (das schon
    // getippt sein kann, oder dessen Lesen scheitert): Zwischenstände schicken immer den gespeicherten Stand.
    const stored = {
      kind: c.kind, hoursIncluded: c.hoursIncluded ?? "", period: c.period, periodStart: c.periodStart,
      slaResponseHours: c.slaResponseHours || null, slaResolveHours: c.slaResolveHours || null,
      active: c.active !== false, slaPauseWaiting: !!c.slaPauseWaiting,
      slaCalendar: slaCal, sla24x7Priorities: c.sla24x7Priorities || [],
    };
    if (can("preise.sehen")) {
      Object.assign(stored, {
        hourlyRateCents: c.hourlyRateCents ?? null, periodFeeCents: c.periodFeeCents ?? null, overageRateCents: c.overageRateCents ?? null,
        taxRateBp: c.taxRateBp ?? 1900, billingArticle: c.billingArticle || "", quotaCarryover: !!c.quotaCarryover,
        unitPricing: c.unitPricing || null,
      });
    }
    const held = deferredValues(null, Object.keys(stored), stored);
    wireAutosaveDialog(overlay, "#contract-form", {
      deferred: HOLD,
      validate: ({ final }) => {
        const r = readContract(final);
        if (final && r.error) return r.error;
        return formValidityMessage(form, final ? "" : HOLD);
      },
      save: async ({ final }) => {
        const r = readContract(final);
        if (r.error) throw new Error(r.error);
        const body = held.apply(r.body, final);
        await api(`/api/contracts/${existing.id}`, { method: "PUT", body, headers: { "X-Autosave": "1" } });
        held.commit(body);
      },
      afterClose: () => { if (activeTab === "contracts") render(); else navigate("#/contracts"); },
    });
    return;
  }
  wireDialogForm(overlay, "#contract-form", async () => {
    const r = readContract(true);
    if (r.error) { stackDialog.fieldError(overlay, r.error, overlay.querySelector(r.focus)); return; }
    await saveRecord("/api/contracts", null, r.body);
    overlay.remove();
    if (activeTab === "contracts") render();
    else navigate("#/contracts");
  });
}

// --- Leistungsnachweis --------------------------------------------------------------------------
let reportState = { customerId: "", from: "", to: "" };

async function renderReport({ focusInvoice = false } = {}) {
  await Promise.all([loadCustomers(), loadActivityTypes().catch(() => ({}))]);
  const today = todayIso();
  if (!reportState.from) reportState.from = today.slice(0, 8) + "01";
  if (!reportState.to) reportState.to = today;
  view.innerHTML = `
    <form class="card report-form" id="report-form">
      <p class="muted">Alle Tätigkeiten eines Kunden im Zeitraum — gruppiert nach Zeitart, mit erfasster und abgerechneter Dauer (Takt und Faktor der Zeitart) und dem Kontingentstand. Nicht abrechenbare Zeitarten stehen mit „ohne Berechnung" drin und zählen nicht in die Rechnungssumme.</p>
      ${focusInvoice ? `<p class="callout" role="status">Rechnungs-Export: Kunde und Zeitraum wählen, dann „Rechnungs-CSV".</p>` : ""}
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
    <div id="report-body" class="mt-5"></div>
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
    if (!reportState.customerId) { stackDialog.fieldError(form, "Bitte einen Kunden wählen."); return; }
    stackDialog.clearFieldError(form);
    await loadReport({ focusInvoice });
  });
  if (reportState.customerId) {
    await loadReport({ focusInvoice });
    return;
  }
  document.getElementById("report-body").innerHTML = customersCache.length === 0
    ? `<div class="empty-state"><h2>Noch keine Kunden</h2><p>Ein Leistungsnachweis braucht einen Kunden mit erfassten Tätigkeiten.</p><button type="button" class="btn btn-secondary" id="rp-new-customer">Ersten Kunden anlegen</button></div>`
    : `<div class="empty-state"><h2>Kunde und Zeitraum wählen</h2><p>Dann erscheint hier die Aufstellung je Zeitart mit Summen, CSV, Rechnungs-CSV, PDF und Druckansicht.</p></div>`;
  document.getElementById("rp-new-customer")?.addEventListener("click", () => openCustomerDialog(null));
  if (focusInvoice) document.getElementById("rp-customer").focus();
}

async function loadReport({ focusInvoice = false } = {}) {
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
  const groups = r.activityTypes || [];
  body.innerHTML = `
    <div class="report-head">
      <h1>Leistungsnachweis ${escapeHtml(r.customer.name)}</h1>
      <p>Zeitraum ${period} · erstellt ${fmtDate(r.generatedAt)} · ${escapeHtml(me.brandName || "")}</p>
    </div>
    <div class="toolbar no-print report-actions">
      <h2 class="m-0">${escapeHtml(r.customer.name)} <span class="muted">${period}</span></h2>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="/api/reports/leistungsnachweis?${qs}&format=csv" download>${DOWNLOAD_ICON} CSV</a>
      <a class="btn btn-ghost btn-sm" id="rp-invoice" href="/api/reports/leistungsnachweis?${qs}&format=invoice-csv" download>${DOWNLOAD_ICON} Rechnungs-CSV</a>
      <a class="btn btn-ghost btn-sm" href="/api/reports/leistungsnachweis?${qs}&format=pdf" download>${DOWNLOAD_ICON} PDF</a>
      <button type="button" class="btn btn-ghost btn-sm" id="rp-print">${PRINT_ICON} Drucken</button>
    </div>
    <ul class="kpi-grid" aria-label="Summen">
      <li><div class="kpi"><span class="kpi-value">${fmtHm(r.totals.minutes)} h</span><span class="kpi-label">Erfasst (${r.totals.entries} Tätigkeiten)</span></div></li>
      <li><div class="kpi ${r.totals.billableMinutes ? "st-ok" : "is-quiet"}"><span class="kpi-value">${fmtHm(r.totals.billableMinutes)} h</span><span class="kpi-label">davon abrechenbar</span></div></li>
      <li><div class="kpi ${r.totals.billedMinutes ? "st-ok" : "is-quiet"}"><span class="kpi-value">${fmtHm(r.totals.billedMinutes)} h</span><span class="kpi-label">abgerechnet (Takt und Faktor)</span></div></li>
      <li><div class="kpi"><span class="kpi-value">${fmtHm(r.totals.nonBillableMinutes)} h</span><span class="kpi-label">ohne Berechnung</span></div></li>
    </ul>
    ${r.contracts.length > 0 ? `<section class="card mt-4"><h3>Verträge und Kontingent</h3><div class="table-wrap"><table class="data-table"><caption class="sr-only">Verträge im Zeitraum</caption>
      <thead><tr><th scope="col">Vertrag</th><th scope="col">Art</th><th scope="col" class="num">Abgerechnet im Zeitraum</th><th scope="col">Laufende Periode</th><th scope="col">Ablauf</th></tr></thead>
      <tbody>${r.contracts.map((c) => `<tr><td>${escapeHtml(c.name)}${c.active ? "" : ' <span class="badge">inaktiv</span>'}</td><td>${KIND_LABELS[c.kind]}</td><td class="num">${fmtHm(c.billedMinutesInRange)} h${c.amountInRange != null ? `<br><span class="muted">${c.amountInRange.toLocaleString("de-DE", { style: "currency", currency: "EUR" })}</span>` : ""}</td><td>${quotaHtml(c.currentPeriod)}</td><td>${c.renewsAt ? `${fmtDay(c.renewsAt)} <span class="${RENEWAL_CLASS[c.renewalState] || ""}">${RENEWAL_LABELS[c.renewalState] || ""}</span>` : "—"}</td></tr>`).join("")}</tbody>
    </table></div></section>` : ""}
    <section class="card mt-4">
      <h3>Leistungen je Zeitart</h3>
      ${groups.length === 0 ? `<p class="muted">Keine Tätigkeiten im Zeitraum.</p>` : `<div class="table-wrap"><table class="data-table report-table"><caption class="sr-only">Tätigkeiten im Zeitraum, nach Zeitart</caption>
        <thead><tr><th scope="col">Datum</th><th scope="col">Ticket</th><th scope="col">Mitarbeiter</th><th scope="col">Betrifft</th><th scope="col">Ort</th><th scope="col">Beschreibung</th><th scope="col" class="num">Erfasst</th><th scope="col" class="num">Abgerechnet</th></tr></thead>
        ${groups.map((g) => `<tbody>
          <tr class="group-row"><th scope="rowgroup" colspan="6">${activityPillHtml(g.code, { label: g.label })} <span class="muted">${g.billable ? "abrechenbar" : "ohne Berechnung"}</span></th><td class="num"><strong>${fmtHm(g.minutes)}</strong></td><td class="num"><strong>${g.billable ? fmtHm(g.billedMinutes) : "—"}</strong></td></tr>
          ${g.entries.map((e) => `<tr><td>${fmtDay(e.workedOn)}</td><td><a href="#/tickets/${e.ticketId || ""}" class="ident">T-${e.ticketNumber}</a></td><td>${escapeHtml(e.authorName)}</td><td>${e.subjectName ? escapeHtml(e.subjectName) : "—"}</td><td>${escapeHtml(locationLabel(e.location))}</td><td class="act-desc-cell">${escapeHtml(e.description || "—")}</td><td class="num">${fmtHm(e.minutes)}</td><td class="num">${g.billable ? fmtHm(e.billedMinutes) : '<span class="muted">ohne Berechnung</span>'}</td></tr>`).join("")}
        </tbody>`).join("")}
        <tfoot><tr><th scope="row" colspan="6">Summe</th><td class="num"><strong>${fmtHm(r.totals.minutes)}</strong></td><td class="num"><strong>${fmtHm(r.totals.billedMinutes)}</strong></td></tr></tfoot>
      </table></div>`}
    </section>
    ${r.materials && r.materials.length > 0 ? `<section class="card mt-4">
      <h3>Materialien</h3>
      <div class="table-wrap"><table class="data-table report-table"><caption class="sr-only">Materialien im Zeitraum</caption>
        <thead><tr><th scope="col">Datum</th><th scope="col">Ticket</th><th scope="col" class="num">Menge</th><th scope="col">Einheit</th><th scope="col">Bezeichnung</th><th scope="col">Seriennr.</th><th scope="col" class="num">Einzelpreis</th><th scope="col" class="num">Summe</th></tr></thead>
        <tbody>${r.materials.map((m) => `<tr><td>${fmtDay(m.usedOn)}</td><td><a href="#/tickets/${m.ticketId}" class="ident">T-${m.ticketNumber}</a></td><td class="num">${fmtQty(m.quantity)}</td><td>${escapeHtml(m.unit)}</td><td class="act-desc-cell">${escapeHtml(m.name)}${m.articleNo ? `<span class="act-meta">Art.-Nr. ${escapeHtml(m.articleNo)}</span>` : ""}</td><td>${m.serialNo ? escapeHtml(m.serialNo) : "—"}</td><td class="num">${m.unitPriceCents != null ? fmtEuroCents(m.unitPriceCents) : "Preis offen"}</td><td class="num">${m.totalCents != null ? `<strong>${fmtEuroCents(m.totalCents)}</strong>` : "—"}</td></tr>`).join("")}</tbody>
        <tfoot><tr><th scope="row" colspan="7">Summe netto</th><td class="num"><strong>${fmtEuroCents(r.materialsTotalCents)}</strong></td></tr></tfoot>
      </table></div>
    </section>` : ""}
  `;
  document.getElementById("rp-print").addEventListener("click", () => window.print());
  if (focusInvoice) document.getElementById("rp-invoice").focus();
}

// --- Monatsbericht (Paket Q, Ausbau-Runde 2026-09-24) ----------------------------------------------
// Vormonat als Vorgabe (im Browser gerechnet; Format/Zukunft prüft der Server ohnehin noch einmal).
function defaultReportMonth() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
let monatsberichtState = { customerId: "", month: "" };
const MONTHLY_SLA_LABELS = { erfuellt: "✓ erfüllt", teilweise: "! teilweise verletzt", offen: "– keine Daten" };

async function renderMonatsbericht(customerParam) {
  await loadCustomers();
  if (customerParam) monatsberichtState = { customerId: String(customerParam), month: monatsberichtState.month || defaultReportMonth() };
  if (!monatsberichtState.month) monatsberichtState.month = defaultReportMonth();
  view.innerHTML = `
    <form class="card report-form" id="mb-form">
      <p class="muted">Der Kundenbericht für einen Kalendermonat: Tickets und SLA, Zeiten, Verfügbarkeit, Geräte und Sicherheit, Fristen der nächsten 90 Tage und Zufriedenheit — mit Logos als PDF, wie der Leistungsnachweis. Die Monatsübersicht (CSV) zeigt alle Kunden in einer Tabelle.</p>
      <div class="field-row">
        ${field(`<label for="mb-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="mb-customer" required>${customerOptionsHtml(monatsberichtState.customerId)}</select>`)}
        ${field(`<label for="mb-month">Monat</label>`, `<input id="mb-month" type="month" required value="${monatsberichtState.month}" max="${todayIso().slice(0, 7)}">`)}
      </div>
      <p class="field-error form-error" hidden></p>
      <div class="actions" style="justify-content:flex-start;">
        <button type="submit" class="btn btn-primary">Anzeigen</button>
        <a class="btn btn-ghost" id="mb-zip" href="/api/reports/monatsberichte.zip?month=${monatsberichtState.month}">${DOWNLOAD_ICON} Alle als ZIP</a>
        <a class="btn btn-ghost" id="mb-csv" href="/api/reports/monatsuebersicht.csv?month=${monatsberichtState.month}">${DOWNLOAD_ICON} Monatsübersicht (CSV)</a>
      </div>
    </form>
    <div id="mb-body" class="mt-5"></div>
  `;
  const form = document.getElementById("mb-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    monatsberichtState = { customerId: document.getElementById("mb-customer").value, month: document.getElementById("mb-month").value };
    document.getElementById("mb-zip").href = `/api/reports/monatsberichte.zip?month=${monatsberichtState.month}`;
    document.getElementById("mb-csv").href = `/api/reports/monatsuebersicht.csv?month=${monatsberichtState.month}`;
    if (!monatsberichtState.customerId) { stackDialog.fieldError(form, "Bitte einen Kunden wählen."); return; }
    stackDialog.clearFieldError(form);
    await loadMonatsbericht();
  });
  document.getElementById("mb-month").addEventListener("change", (e) => {
    document.getElementById("mb-zip").href = `/api/reports/monatsberichte.zip?month=${e.target.value}`;
    document.getElementById("mb-csv").href = `/api/reports/monatsuebersicht.csv?month=${e.target.value}`;
  });
  if (monatsberichtState.customerId) {
    await loadMonatsbericht();
    return;
  }
  document.getElementById("mb-body").innerHTML = customersCache.length === 0
    ? `<div class="empty-state"><h2>Noch keine Kunden</h2><p>Ein Monatsbericht braucht einen Kunden mit Tickets oder Tätigkeiten.</p></div>`
    : `<div class="empty-state"><h2>Kunde und Monat wählen</h2><p>Dann erscheinen hier Kennzahlen, SLA-Einhaltung, Ticketliste und Tätigkeiten — mit PDF-Download.</p></div>`;
}

function monthlySlaHtml(s, label) {
  if (s.percent == null) return `<div><dt>SLA ${label}</dt><dd><span class="st-text st-none">${MONTHLY_SLA_LABELS.offen}</span></dd></div>`;
  const key = s.percent >= 100 ? "erfuellt" : "teilweise";
  const cls = s.percent >= 100 ? "st-text st-ok" : "st-text st-warn";
  return `<div><dt>SLA ${label}</dt><dd><span class="${cls}">${MONTHLY_SLA_LABELS[key]}</span> ${s.percent.toLocaleString("de-DE", { maximumFractionDigits: 1 })} % <span class="muted">(${s.met} von ${s.decided} entschieden)</span></dd></div>`;
}

// --- Kundenbericht: Abschnitte aus status, doku und CSAT (P10 monatsbericht) ----------------------------------
// Dieselben Inhalte wie im PDF (lib/monthly-report-pdf.js): Zustände mit Zeichen und Wort, ausgefallene
// Quellen als „Keine Daten verfügbar“ mit Grund, die Zufriedenheit nur, wenn es die Auswertung gibt.
const MB_REASONS = {
  "keine-central-id": "der Kunde ist nicht mit dem Kundenstamm verknüpft",
  "nicht-gefunden": "die Quelle kennt den Kunden nicht oder bietet die Auswertung noch nicht an",
  "kein-secret": "die Verbindung zur Quelle ist nicht eingerichtet",
};
const MB_MONITOR_KINDS = { http: "Website (HTTP)", tcp: "TCP-Port", ping: "Ping", dns: "DNS", smtp: "Mailserver (SMTP)" };
const MB_DEADLINE_KINDS = { contract: "Vertrag", license: "Lizenz", credential: "Zugang", warranty: "Garantie", domain: "Domain", certificate: "Zertifikat", tls: "Zertifikat", asset: "Asset" };
const MB_SEVERITY_WORDS = { critical: "kritisch", warning: "Warnung", error: "Fehler", info: "Hinweis" };
function mbPct(v, digits = 1) {
  return v == null ? "keine Daten" : `${v.toLocaleString("de-DE", { maximumFractionDigits: digits })} %`;
}
function mbNoData(reason) {
  return `<p class="muted"><span class="st-text st-none">– Keine Daten verfügbar</span> (${escapeHtml(MB_REASONS[reason] || "die Quelle war bei der Berichtserstellung nicht erreichbar")}).</p>`;
}
function mbFact(label, valueHtml) {
  return `<div><dt>${escapeHtml(label)}</dt><dd>${valueHtml}</dd></div>`;
}
function mbRestHtml(daysLeft) {
  if (daysLeft < 0) return `<span class="st-text st-crit">✕ überfällig seit ${-daysLeft} ${-daysLeft === 1 ? "Tag" : "Tagen"}</span>`;
  if (daysLeft === 0) return `<span class="st-text st-warn">! heute fällig</span>`;
  if (daysLeft <= 30) return `<span class="st-text st-warn">! in ${daysLeft} ${daysLeft === 1 ? "Tag" : "Tagen"}</span>`;
  return `<span class="st-text st-ok">✓ in ${daysLeft} Tagen</span>`;
}
function mbAvailabilityHtml(a) {
  if (!a) return "";
  let body;
  if (!a.available) body = mbNoData(a.reason);
  else if (!a.monitors.length) body = `<p class="muted">Für diesen Kunden sind keine überwachten Dienste eingerichtet.</p>`;
  else {
    body = `<div class="facts">${mbFact("Gesamtverfügbarkeit", `${escapeHtml(mbPct(a.total.availabilityPercent, 2))} <span class="muted">(${a.total.incidents} ${a.total.incidents === 1 ? "Störung" : "Störungen"}, ${a.total.downMinutes} Min. Ausfall)</span>`)}</div>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Verfügbarkeit je überwachtem Dienst</caption>
        <thead><tr><th scope="col">Dienst</th><th scope="col">Art</th><th scope="col" class="num">Verfügbarkeit</th><th scope="col" class="num">Störungen</th><th scope="col" class="num">Ausfall (Min.)</th><th scope="col" class="num">Längste (Min.)</th></tr></thead>
        <tbody>${a.monitors.map((m) => `<tr><td>${escapeHtml(m.name)}</td><td>${escapeHtml(MB_MONITOR_KINDS[m.kind] || m.kind)}</td><td class="num">${escapeHtml(mbPct(m.availabilityPercent, 2))}</td><td class="num">${m.incidents}</td><td class="num">${m.downMinutes}</td><td class="num">${m.longestMinutes}</td></tr>`).join("")}</tbody>
      </table></div>`;
  }
  return `<section class="card mt-4" id="mb-availability"><h3>Verfügbarkeit</h3>${body}</section>`;
}
function mbSecurityHtml(s) {
  if (!s) return "";
  let body;
  if (!s.available) body = mbNoData(s.reason);
  else {
    const d = s.devices;
    const p = s.patching;
    const b = s.backups;
    const av = s.antivirus;
    const sev = Object.entries(s.alerts.bySeverityOpen).map(([k, n]) => `${n} ${MB_SEVERITY_WORDS[k] || k}`).join(", ");
    body = `<div class="facts">
      ${mbFact("Geräte", d.total != null ? `${d.total} gesamt, ${d.withAgent} mit Agent${d.agents ? ` <span class="muted">(${d.online} online, ${d.offline} offline${d.unknown ? `, ${d.unknown} ohne Meldung` : ""})</span>` : ""}${d.orphaned ? `; ${d.orphaned} ohne Agent` : ""}` : `${d.agents} mit Agent (${d.online} online, ${d.offline} offline)`)}
      ${mbFact("Patch-Stand", p.devicesTotal ? `${escapeHtml(mbPct(p.complianceRate, 0))} der Geräte ohne ausstehende Updates (${p.devicesCompliant} von ${p.devicesTotal}) <span class="muted">· ${p.installedMonth} im Monat installiert, ${p.open} ausstehend${p.critical ? ` (${p.critical} kritisch)` : ""}, ${p.failed} fehlgeschlagen</span>` : "keine Geräte mit Agent")}
      ${mbFact("Datensicherung", b && b.jobs ? `${b.runs} ${b.runs === 1 ? "Lauf" : "Läufe"}: ${b.ok} erfolgreich, ${b.warning} mit Warnung, ${b.failed} fehlgeschlagen${b.rate != null ? ` (${b.rate} % erfolgreich)` : ""} <span class="muted">· ${b.problems ? `${b.problems} ${b.problems === 1 ? "Job" : "Jobs"} mit Problemen` : "alle Jobs in Ordnung"} (Stand heute)</span>` : "keine überwachten Sicherungsjobs")}
      ${mbFact("Virenschutz", av ? `${av.protected} von ${av.devices} ${av.devices === 1 ? "Gerät" : "Geräten"} wirksam geschützt, ${av.noEffective} ohne wirksamen Schutz${av.outdated ? `, ${av.outdated} mit veralteten Signaturen` : ""}; ${av.threatsMonth} ${av.threatsMonth === 1 ? "Fund" : "Funde"} im Monat${av.threatsMonth ? (av.threatsOpen ? ` (${av.threatsOpen} nicht beseitigt)` : " (alle beseitigt)") : ""}` : "keine überwachten Geräte")}
      ${mbFact("Offene Alarme am Monatsende", s.alerts.openAtMonthEnd == null ? "keine Daten" : `${s.alerts.openAtMonthEnd}${sev ? ` (${escapeHtml(sev)})` : ""} <span class="muted">· im Monat geöffnet: ${s.alerts.openedInMonth}</span>`)}
    </div>`;
  }
  return `<section class="card mt-4" id="mb-security"><h3>Geräte und Sicherheit</h3>${body}${s.available ? mbGrundschutzHtml(s.grundschutz) : ""}</section>`;
}
// Sicherheits-Grundschutz (doku Paket G2) auf dem Bildschirm, wie im PDF (lib/monthly-report-pdf.js grundschutzBlock): Prozentwert
// des letzten Abgleichs, dazu je Vorgabe die Zahl der Geräte. Ohne Soll-Vorgaben beim Kunden fehlt der Block ganz. Zustände stehen als
// Wort in der Spaltenüberschrift (Erfüllt · Abweichend · Unbekannt), nie als Farbe. Der Kundenbericht ist eine Lieferung an den
// Kunden, kein RMM-Werkzeug: wer ihn erzeugen darf (abrechnung.sehen), sieht diesen Block auch ohne das Recht rmm.view —
// Entscheidung der Nachbesserung Welle G, bewusst so gelassen.
function mbGrundschutzHtml(g) {
  if (!g) return "";
  const n = (v) => Number(v) || 0;
  const stand = g.checkedDay ? `; Stand ${fmtDay(g.checkedDay)}` : "";
  const high = n(g.high);
  const lead = g.percent == null
    ? `Noch kein Befund (${n(g.unknown)} Prüfungen unbekannt)${stand}`
    : `${n(g.percent)} % der geprüften Vorgaben erfüllt (${n(g.ok)} erfüllt, ${n(g.deviation)} abweichend, ${n(g.unknown)} unbekannt)${high ? `, davon ${high} ${high === 1 ? "Abweichung" : "Abweichungen"} mit Schwere hoch` : ""}${stand}`;
  const rules = Array.isArray(g.rules) && g.rules.length
    ? `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Sicherheits-Grundschutz: Geräte je Vorgabe</caption>
        <thead><tr><th scope="col">Vorgabe</th><th scope="col" class="num">Erfüllt</th><th scope="col" class="num">Abweichend</th><th scope="col" class="num">Unbekannt</th></tr></thead>
        <tbody>${g.rules.map((r) => `<tr><td>${escapeHtml(r.label)}</td><td class="num">${n(r.ok)}</td><td class="num">${n(r.deviation)}</td><td class="num">${n(r.unknown)}</td></tr>`).join("")}</tbody>
      </table></div>`
    : "";
  return `<h4 class="kv-heading" id="mb-grundschutz">Sicherheits-Grundschutz</h4><p class="m-0">${escapeHtml(lead)}</p>${rules}
    <p class="muted text-sm">Zahlen je Vorgabe: Geräte. „Unbekannt“ heißt: der Agent liefert das Feld noch nicht (ab Agent-Version 2.8) oder es gibt keinen aktuellen Messwert; unbekannt zählt nicht in den Prozentwert.</p>`;
}
function mbDeadlinesHtml(d) {
  if (!d) return "";
  let body;
  if (!d.available) body = mbNoData(d.sources && d.sources.doku ? d.sources.doku.reason : "fehler");
  else {
    body = d.items.length
      ? `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Fristen der nächsten ${d.days} Tage</caption>
        <thead><tr><th scope="col">Art</th><th scope="col">Frist</th><th scope="col">Fällig am</th><th scope="col">Rest</th></tr></thead>
        <tbody>${d.items.map((it) => `<tr><td>${escapeHtml(MB_DEADLINE_KINDS[String(it.kind).split(":")[0]] || String(it.kind).split(":")[0])}</td><td>${it.url ? `<a href="${escapeHtml(it.url)}">${escapeHtml(it.title)}</a>` : escapeHtml(it.title)}</td><td>${escapeHtml(fmtDay(it.due))}</td><td>${mbRestHtml(it.daysLeft)}</td></tr>`).join("")}</tbody>
      </table></div>`
      : `<p class="muted">Keine Fristen in den nächsten ${d.days} Tagen.</p>`;
    if (d.sources && d.sources.doku && !d.sources.doku.available) body += `<p class="muted"><span class="st-text st-none">– Keine Daten verfügbar</span> für die Fristen aus der Dokumentation.</p>`;
  }
  return `<section class="card mt-4" id="mb-deadlines"><h3>Fristen <span class="muted">(nächste ${d.days || 90} Tage)</span></h3>${body}</section>`;
}
function mbCsatHtml(c) {
  if (!c) return "";
  let body;
  if (!c.available) body = mbNoData(c.reason);
  else if (c.average == null) body = `<p class="muted">Im Monat liegt noch keine Bewertung vor${c.requested ? ` (${c.requested} ${c.requested === 1 ? "Anfrage" : "Anfragen"} verschickt)` : ""}.</p>`;
  else {
    const dist = Object.entries(c.distribution).sort((x, y) => Number(y[0]) - Number(x[0])).map(([k, n]) => `${k} Punkte: ${n}`).join(", ");
    body = `<div class="facts">${mbFact("Durchschnitt", `${c.average.toLocaleString("de-DE", { maximumFractionDigits: 1 })} <span class="muted">(${c.answered} ${c.answered === 1 ? "Bewertung" : "Bewertungen"}${c.responseRate != null ? `, Antwortquote ${mbPct(c.responseRate, 0)}` : ""})</span>`)}${dist ? mbFact("Verteilung", escapeHtml(dist)) : ""}</div>`;
  }
  return `<section class="card mt-4" id="mb-csat"><h3>Zufriedenheit</h3>${body}</section>`;
}
function mbNotesHtml(notes) {
  if (!notes || !notes.length) return "";
  return `<section class="card mt-4" id="mb-notes"><h3>Hinweise</h3><ul class="muted">${notes.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul></section>`;
}
function monthlyExtraHtml(r) {
  return mbAvailabilityHtml(r.availability) + mbSecurityHtml(r.security) + mbDeadlinesHtml(r.deadlines) + mbCsatHtml(r.csat) + mbNotesHtml(r.notes);
}

async function loadMonatsbericht() {
  const body = document.getElementById("mb-body");
  body.innerHTML = `<div class="loading-state" role="status"><span class="sr-only">Lädt Monatsbericht …</span><div class="skeleton-block"></div><div class="skeleton-line"></div></div>`;
  const qs = new URLSearchParams({ customerId: monatsberichtState.customerId, month: monatsberichtState.month }).toString();
  let r;
  try {
    r = await api(`/api/reports/monatsbericht?${qs}`);
  } catch (err) {
    body.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    return;
  }
  const t = r.tickets;
  const activityRows = [];
  for (const u of r.activities.byUser) {
    for (const code of Object.keys(u.types)) {
      const cell = u.types[code];
      const type = r.activities.types.find((g) => g.code === code);
      activityRows.push({ author: u.authorName, code, label: type ? type.label : code, billable: type ? type.billable : true, minutes: cell.minutes, billedMinutes: cell.billedMinutes });
    }
  }
  body.innerHTML = `
    <div class="report-head">
      <h1>Monatsbericht ${escapeHtml(r.customer.name)}</h1>
      <p>${escapeHtml(r.monthLabel)} · erstellt ${fmtDate(r.generatedAt)} · ${escapeHtml(me.brandName || "")}</p>
    </div>
    <div class="toolbar no-print report-actions">
      <h2 class="m-0">${escapeHtml(r.customer.name)} <span class="muted">${escapeHtml(r.monthLabel)}</span></h2>
      <span class="spacer"></span>
      <a class="btn btn-ghost btn-sm" href="/api/reports/monatsbericht?${qs}&format=pdf" download>${DOWNLOAD_ICON} PDF</a>
      <button type="button" class="btn btn-ghost btn-sm" id="mb-print">${PRINT_ICON} Drucken</button>
    </div>
    ${can("abrechnung.export") && can("preise.sehen") ? `<div class="toolbar no-print" id="mb-portal-row">
      <label class="switch-line"><input type="checkbox" role="switch" id="mb-portal"> Im Kundenportal zeigen</label>
      <label class="check"><input type="checkbox" id="mb-portal-techs"> Techniker anzeigen</label>
      <span class="muted" id="mb-portal-state" role="status"></span>
    </div>` : ""}
    <ul class="kpi-grid" aria-label="Tickets im Monat">
      <li><div class="kpi"><span class="kpi-value">${t.new}</span><span class="kpi-label">neu</span></div></li>
      <li><div class="kpi ${t.closed ? "st-ok" : "is-quiet"}"><span class="kpi-value">${t.closed}</span><span class="kpi-label">gelöst</span></div></li>
      <li><div class="kpi"><span class="kpi-value">${t.openNow}</span><span class="kpi-label">zurzeit offen (Stand: heute)</span></div></li>
    </ul>
    <section class="card mt-4">
      <h3>Reaktions- und Lösungszeit</h3>
      <div class="facts">
        <div><dt>Reaktionszeit Median</dt><dd>${r.responseTime.medianHours != null ? `${r.responseTime.medianHours.toLocaleString("de-DE", { maximumFractionDigits: 1 })} h` : "keine Daten"}</dd></div>
        <div><dt>Reaktionszeit 90 % der Fälle</dt><dd>${r.responseTime.p90Hours != null ? `${r.responseTime.p90Hours.toLocaleString("de-DE", { maximumFractionDigits: 1 })} h` : "keine Daten"}</dd></div>
        <div><dt>Lösungszeit Median</dt><dd>${r.resolutionTime.medianHours != null ? `${r.resolutionTime.medianHours.toLocaleString("de-DE", { maximumFractionDigits: 1 })} h` : "keine Daten"}</dd></div>
        <div><dt>Lösungszeit 90 % der Fälle</dt><dd>${r.resolutionTime.p90Hours != null ? `${r.resolutionTime.p90Hours.toLocaleString("de-DE", { maximumFractionDigits: 1 })} h` : "keine Daten"}</dd></div>
        ${monthlySlaHtml(r.sla.response, "Reaktion")}
        ${monthlySlaHtml(r.sla.resolve, "Lösung")}
      </div>
    </section>
    ${r.contracts.length > 0 ? `<section class="card mt-4"><h3>Kontingentverbrauch im Monat</h3><div class="table-wrap"><table class="data-table">
      <thead><tr><th scope="col">Vertrag</th><th scope="col">Art</th><th scope="col">Verbrauch im Monat</th><th scope="col" class="num">Betrag</th><th scope="col">Ablauf</th></tr></thead>
      <tbody>${r.contracts.map((c) => `<tr><td>${escapeHtml(c.name)}${c.active ? "" : ' <span class="badge">inaktiv</span>'}</td><td>${KIND_LABELS[c.kind]}</td><td>${quotaHtml(c.usageInMonth)}</td><td class="num">${c.amountInMonth != null ? c.amountInMonth.toLocaleString("de-DE", { style: "currency", currency: "EUR" }) : "—"}</td><td>${c.renewsAt ? `${fmtDay(c.renewsAt)} <span class="${RENEWAL_CLASS[c.renewalState] || ""}">${RENEWAL_LABELS[c.renewalState] || ""}</span>` : "—"}</td></tr>`).join("")}</tbody>
    </table></div></section>` : ""}
    <section class="card mt-4">
      <h3>Tickets im Monat</h3>
      ${t.list.length === 0 ? `<p class="muted">Keine Tickets im Monat.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Tickets im Berichtsmonat</caption>
        <thead><tr><th scope="col">Ticket</th><th scope="col">Kategorie</th><th scope="col">Priorität</th><th scope="col">Status</th><th scope="col" class="num">Erfasst</th><th scope="col" class="num">Abgerechnet</th></tr></thead>
        <tbody>${t.list.map((tk) => `<tr><td><a href="#/tickets/${tk.ticketId}" class="ident">T-${tk.number}</a> ${escapeHtml(tk.title)}</td><td>${tk.category ? escapeHtml(tk.category) : "—"}</td><td>${priorityBadge(tk.priority)}</td><td>${statusBadge(tk.status)}</td><td class="num">${fmtHm(tk.minutes)}</td><td class="num">${fmtHm(tk.billableMinutes)}</td></tr>`).join("")}</tbody>
      </table></div>`}
    </section>
    <section class="card mt-4">
      <h3>Tätigkeiten je Mitarbeiter und Zeitart</h3>
      ${activityRows.length === 0 ? `<p class="muted">Keine Tätigkeiten im Monat.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Tätigkeiten je Mitarbeiter und Zeitart</caption>
        <thead><tr><th scope="col">Mitarbeiter</th><th scope="col">Zeitart</th><th scope="col">Abrechnung</th><th scope="col" class="num">Erfasst</th><th scope="col" class="num">Abgerechnet</th></tr></thead>
        <tbody>${activityRows.map((a) => `<tr><td>${escapeHtml(a.author)}</td><td>${activityPillHtml(a.code, { label: a.label })}</td><td>${a.billable ? "abrechenbar" : "ohne Berechnung"}</td><td class="num">${fmtHm(a.minutes)}</td><td class="num">${a.billable ? fmtHm(a.billedMinutes) : "—"}</td></tr>`).join("")}</tbody>
      </table></div>`}
    </section>
    ${monthlyExtraHtml(r)}
  `;
  document.getElementById("mb-print").addEventListener("click", () => window.print());
  if (document.getElementById("mb-portal")) setupMonatsberichtPortal(qs);
}

// Monatsbericht im Kundenportal (Tiefe-Runde portal-inhalte): Schalter je Kunde und Monat, Vorgabe
// aus. Beim Einschalten wird das PDF festgeschrieben; der Kunde (nur Kontakte mit „alle Tickets“)
// sieht es unter „Berichte & Nachweise“. Enthält der Bericht im Portal verborgene Tickets, fragt
// der Dialog ausdrücklich nach — ihre Titel stehen sonst im PDF beim Kunden.
async function setupMonatsberichtPortal(qs) {
  const box = document.getElementById("mb-portal");
  const stateEl = document.getElementById("mb-portal-state");
  const showState = (st) => {
    box.checked = !!st.released;
    stateEl.textContent = st.released ? `✓ freigegeben am ${fmtDate(st.releasedAt)}${st.releasedBy ? ` von ${st.releasedBy}` : ""}` : "– nicht im Kundenportal";
  };
  let st;
  try {
    st = await api(`/api/reports/monatsbericht/portal?${qs}`);
  } catch (err) {
    stateEl.textContent = err.message;
    box.disabled = true;
    return;
  }
  showState(st);
  box.addEventListener("change", async () => {
    const want = box.checked;
    box.checked = !want;
    if (want) {
      const hidden = st.withheldTickets ? ` ${st.withheldTickets} im Portal nicht sichtbare${st.withheldTickets === 1 ? "r Vorgang erscheint" : " Vorgänge erscheinen"} nur als Sammelzeile mit Minuten, ohne Titel.` : "";
      const techs = document.getElementById("mb-portal-techs").checked ? " Technikernamen werden gezeigt." : " Technikernamen erscheinen nicht (nur „Unser Team“).";
      const ok = await stackDialog.confirm(`Den Monatsbericht in dieser Fassung im Kundenportal zeigen? Sichtbar für Kontakte mit Zugang „alle Tickets“. Spätere Nachbuchungen ändern die freigegebene Fassung nicht.${hidden}${techs}`, { title: "Im Kundenportal zeigen", confirmLabel: "Freigeben" });
      if (!ok) return;
    }
    box.disabled = true;
    try {
      const params = Object.fromEntries(new URLSearchParams(qs));
      const next = await api("/api/reports/monatsbericht/portal", { method: want ? "PUT" : "DELETE", body: { customerId: Number(params.customerId), month: params.month, showTechnicians: document.getElementById("mb-portal-techs").checked } });
      st = { ...st, ...next };
      showState(st);
    } catch (err) {
      stackDialog.error(err.message);
    } finally {
      box.disabled = false;
    }
  });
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

let timerBarHeight = "";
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
  // Die Aktionsleiste der Akte steht auf dem Handy über dieser Leiste (styles.css, --timer-bar-h): Höhe
  // weitergeben, sobald sie sich ändert (Umbruch, Drehen) — der Sekundentakt prüft es mit.
  const h = `${bar.offsetHeight}px`;
  if (h !== timerBarHeight) { timerBarHeight = h; document.documentElement.style.setProperty("--timer-bar-h", h); }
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

// „Stoppen und erfassen" erfasst noch nichts (Spec 2.4): steht die Akte dieses Tickets offen,
// landet die Dauer im Schnellformular und der Fokus in der Beschreibung; ist eine andere Seite
// offen, öffnet sich die Akte des Tickets und macht dasselbe (Nutzerwunsch 2026-09-23). Zeitart ist
// die Vertragsvorgabe (sonst die bisherige Vorbelegung), Von–Bis unter „Erweitert" nur, wenn Start
// und Ende am selben Kalendertag liegen — sonst passt kein einzelnes Datumsfeld dazu.
// Die gemessene Zeit darf nicht still verloren gehen: der Timer ist beim Stoppen serverseitig schon
// beendet. Deshalb bleibt die Vorbelegung in diesem Browser gespeichert, bis die Tätigkeit erfasst
// oder ausdrücklich verworfen ist — auch über Seitenwechsel und Neuladen hinweg.
// Je Ticket eine Vorbelegung: wer A stoppt, nicht erfasst und später B stoppt, verliert A nicht.
const TIMER_PENDING_KEY = "tickets.timerPendingByTicket";
let pendingTimers = readPendingTimers(); // { [ticketId]: { ticketId, minutes, activityType, workedOn? } }
function readPendingTimers() {
  try {
    const v = JSON.parse(localStorage.getItem(TIMER_PENDING_KEY) || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function savePendingTimers() {
  try {
    if (Object.keys(pendingTimers).length) localStorage.setItem(TIMER_PENDING_KEY, JSON.stringify(pendingTimers));
    else localStorage.removeItem(TIMER_PENDING_KEY);
  } catch { /* privates Fenster: nur diese Sitzung */ }
}
function setPendingTimer(prefill) {
  if (!prefill || prefill.ticketId == null) return;
  const prev = pendingTimers[prefill.ticketId];
  // Zweimal dasselbe Ticket gestoppt, ohne zu erfassen: die Minuten addieren sich, nichts geht verloren.
  pendingTimers[prefill.ticketId] = prev ? { ...prefill, minutes: Math.min(1440, prev.minutes + prefill.minutes) } : prefill;
  savePendingTimers();
}
function clearPendingTimer(ticketId) {
  if (!(ticketId in pendingTimers)) return;
  delete pendingTimers[ticketId];
  savePendingTimers();
}

// `thenOpenTicket: false` ist der Sonderfall der Ticketliste (Zeitmessung auf ein anderes Ticket
// umstellen, B19/row-act „timer"): dort soll das Umschalten nicht wegnavigieren — der Dialog bleibt
// wie bisher ein nicht blockierendes Fenster über der Liste, fragt aber jetzt beim Verwerfen nach.
async function stopTimerAndLog({ thenOpenTicket = true } = {}) {
  const r = await api("/api/timer/stop", { method: "POST" });
  timerState = null;
  paintTimerBar();
  const stopped = r.stopped;
  const stoppedAt = Date.now();
  // Nur das Datum: die gemessene Dauer bleibt führend. Mit vorbelegtem Von–Bis rechnete das Formular
  // die Dauer aus den Uhrzeiten neu (±1 min, bei < 1 min sogar „Bis nach Von"-Fehler).
  const sameDay = localIsoDay(new Date(stopped.startedAt)) === localIsoDay(new Date(stoppedAt));
  const extras = sameDay ? { workedOn: localIsoDay(new Date(stopped.startedAt)) } : {};
  const activityType = stopped.activityDefault && stopped.activityDefault.code;
  const prefill = { ticketId: stopped.ticketId, minutes: stopped.minutes, activityType, ...extras };
  if (activeTicketId === stopped.ticketId) {
    setPendingTimer(prefill);
    render();
    return;
  }
  if (!thenOpenTicket) {
    openActivityDialog({
      ticketId: stopped.ticketId,
      ticketLabel: `${stopped.label} · ${stopped.title}`,
      prefill: { ...prefill, note: `gemessen ${fmtHm(stopped.minutes)} h` },
      fromTimer: true,
      onSaved: () => { flash("Tätigkeit erfasst."); render(); },
    });
    return;
  }
  setPendingTimer(prefill);
  navigate(`#/tickets/${stopped.ticketId}`);
}

// Baut die Vorbelegung fürs Schnellformular, solange sie zum gerade angezeigten Ticket gehört —
// der Aufrufer (renderTicketDetail) braucht sie VOR dem Zeichnen, damit Dauer/Zeitart/Von–Bis
// gleich im ersten HTML stehen statt hinterher per JS nachgetragen zu werden.
function timerPrefillFor(ticketId) {
  const p = pendingTimers[ticketId];
  return p ? { ...p, openExtras: false } : {};
}

// Lenkt nach dem Zeichnen auf die Beschreibung — die fehlt dann noch. Die Vorbelegung bleibt stehen,
// bis erfasst (clearPendingTimer im onSaved) oder hier ausdrücklich verworfen wurde.
function applyPendingTimerPrefill(ticketId) {
  const pending = pendingTimers[ticketId];
  if (!pending) return;
  const { minutes } = pending;
  const desc = document.getElementById("act-desc");
  if (!desc) return;
  const status = document.getElementById("act-status");
  if (status) {
    status.className = "autosave-status";
    status.textContent = `Zeitmessung gestoppt: ${fmtHm(minutes)} h — Beschreibung ergänzen und erfassen. `;
    const discard = document.createElement("button");
    discard.type = "button";
    discard.className = "btn btn-ghost btn-sm";
    discard.textContent = "Gemessene Zeit verwerfen";
    discard.addEventListener("click", async () => {
      if (!(await confirmDialog(`Gemessene Zeit (${fmtHm(minutes)} h) verwerfen? Sie wird nicht erfasst.`, "Verwerfen"))) return;
      clearPendingTimer(ticketId);
      render();
    });
    status.appendChild(discard);
  }
  desc.scrollIntoView({ block: "center" });
  desc.focus({ preventScroll: true });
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
// Eine Kennzahl mit Wert 0 (oder ohne Wert) ist nie grün: „is-quiet“ statt der Stufe (ID-03, Playbook „ok ist leise“).
const kpiClass = (value, cls = "") => (value == null || value === "—" || Number(value) === 0 ? "is-quiet" : cls);
function statTile(label, value, word, cls = "") {
  if (cls === "st-ok") cls = kpiClass(value, cls);
  return `<li><div class="kpi${cls ? ` ${cls}` : ""}"><span class="kpi-value">${value}</span><span class="kpi-label">${escapeHtml(label)}</span>${word ? `<span class="kpi-meta">${escapeHtml(word)}</span>` : ""}</div></li>`;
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
      <p class="muted">Tickets je Kunde und Monat, Durchlaufzeit, SLA-Quote, Auslastung je Techniker, Tätigkeiten nach Zeitart und die häufigsten Kategorien — für einen frei gewählten Zeitraum. Jede Tabelle lässt sich einzeln als CSV herunterladen.</p>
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
    <div id="stats-body" class="mt-5"></div>
  `;
  const form = document.getElementById("stats-form");
  const setRange = (from, to) => { document.getElementById("st-from").value = from; document.getElementById("st-to").value = to; };
  document.getElementById("st-month").addEventListener("click", () => { setRange(`${today.slice(0, 8)}01`, today); form.requestSubmit(); });
  document.getElementById("st-year").addEventListener("click", () => { setRange(`${today.slice(0, 4)}-01-01`, today); form.requestSubmit(); });
  document.getElementById("st-print").addEventListener("click", () => window.print());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    statsState = { from: document.getElementById("st-from").value, to: document.getElementById("st-to").value };
    stackDialog.clearFieldError(form);
    await loadStats();
  });
  await loadStats();
}

// Tätigkeiten nach Zeitart (Berichte): Übersicht je Zeitart, dann Mitarbeiter × Zeitart und
// Kunde × Zeitart als Kreuztabelle. Jede Zelle nennt die erfasste Dauer; ist sie abrechenbar und
// weicht die abgerechnete (Takt/Faktor) ab, steht diese darunter. Nicht abrechenbare Zeitarten
// tragen das Wort „ohne Berechnung" — nie nur eine Farbe.
function activityStatsHtml(a) {
  if (!a || a.types.length === 0) {
    return `<section class="card mt-5"><div class="card-head"><h2>Tätigkeiten nach Zeitart</h2></div><p class="muted">Im Zeitraum wurde keine Tätigkeit erfasst.</p></section>`;
  }
  const typeOf = new Map(a.types.map((t) => [t.code, t]));
  const cell = (c, t) => {
    if (!c) return `<td class="num muted">—</td>`;
    const billed = t.billable && c.billedMinutes !== c.minutes ? `<span class="act-billed">abgerechnet ${fmtHm(c.billedMinutes)}</span>` : "";
    return `<td class="num">${fmtHm(c.minutes)}${billed}</td>`;
  };
  const cross = (title, csvTable, list, nameKey, caption) => `
    <section class="card mt-5">
      <div class="card-head"><h2>${title}</h2><span class="no-print">${csvLink(csvTable, "CSV")}</span></div>
      <div class="table-wrap"><table class="data-table cross-table"><caption class="sr-only">${caption}</caption>
        <thead><tr><th scope="col">${nameKey === "authorName" ? "Mitarbeiter" : "Kunde"}</th>${a.codes.map((code) => `<th scope="col" class="num">${activityPillHtml(code, { label: typeOf.get(code).label, withWord: false })}<span class="sr-only"> ${escapeHtml(typeOf.get(code).label)}</span></th>`).join("")}<th scope="col" class="num">Gesamt</th></tr></thead>
        <tbody>${list.map((row) => `<tr><th scope="row">${escapeHtml(row[nameKey])}</th>${a.codes.map((code) => cell(row.types[code], typeOf.get(code))).join("")}<td class="num"><strong>${fmtHm(row.minutes)}</strong>${row.billedMinutes ? `<span class="act-billed">abgerechnet ${fmtHm(row.billedMinutes)}</span>` : ""}</td></tr>`).join("")}</tbody>
      </table></div>
    </section>`;
  return `
    <section class="card mt-5">
      <div class="card-head"><h2>Tätigkeiten nach Zeitart</h2><span class="no-print">${csvLink("zeitarten", "CSV")}</span></div>
      <p class="muted">Erfasst ist die echte Dauer; abgerechnet nach Takt und Faktor der Zeitart — dieselbe Rechnung wie im Leistungsnachweis.</p>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Tätigkeiten je Zeitart</caption>
        <thead><tr><th scope="col">Zeitart</th><th scope="col">Abrechnung</th><th scope="col" class="num">Tätigkeiten</th><th scope="col" class="num">Erfasst</th><th scope="col" class="num">Abgerechnet</th></tr></thead>
        <tbody>${a.types.map((t) => `<tr><td>${activityPillHtml(t.code, { label: t.label })}</td><td>${t.billable ? '<span class="st-text st-ok">✓ abrechenbar</span>' : '<span class="st-text st-none">– ohne Berechnung</span>'}</td><td class="num">${t.entries}</td><td class="num">${fmtHm(t.minutes)}</td><td class="num">${t.billable ? fmtHm(t.billedMinutes) : '<span class="muted">—</span>'}</td></tr>`).join("")}
        <tr><td><strong>Summe</strong></td><td class="muted">${fmtHm(a.totals.billableMinutes)} abrechenbar · ${fmtHm(a.totals.nonBillableMinutes)} ohne Berechnung</td><td class="num">${a.totals.entries}</td><td class="num"><strong>${fmtHm(a.totals.minutes)}</strong></td><td class="num"><strong>${fmtHm(a.totals.billedMinutes)}</strong></td></tr></tbody>
      </table></div>
    </section>
    ${cross("Mitarbeiter × Zeitart", "mitarbeiter-zeitart", a.byUser, "authorName", "Erfasste Dauer je Mitarbeiter und Zeitart")}
    ${cross("Kunde × Zeitart", "kunden-zeitart", a.byCustomer, "customerName", "Erfasste Dauer je Kunde und Zeitart")}`;
}

async function loadStats() {
  await loadActivityTypes().catch(() => ({}));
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
      ${statTile("Tickets gelöst", r.cycleTime.count, "im Zeitraum", "st-ok")}
      ${statTile("Durchlaufzeit (Median)", r.cycleTime.medianHours == null ? "—" : fmtHours(r.cycleTime.medianHours * 60), r.cycleTime.medianHours == null ? "keine Daten" : "von Anlage bis Lösung")}
      ${statTile("SLA Reaktion", pct(r.sla.response.percent), `${r.sla.response.met} von ${r.sla.response.decided} eingehalten`, r.sla.response.percent != null && r.sla.response.percent < 90 ? "st-warn" : "st-ok")}
      ${statTile("SLA Lösung", pct(r.sla.resolve.percent), `${r.sla.resolve.met} von ${r.sla.resolve.decided} eingehalten`, r.sla.resolve.percent != null && r.sla.resolve.percent < 90 ? "st-warn" : "st-ok")}
      ${statTile("Erfasste Zeit", fmtHours(r.utilization.totals.minutes), `${fmtHours(r.utilization.totals.billableMinutes)} abrechenbar`)}
    </ul>

    <section class="card mt-5">
      <div class="card-head"><h2>Tickets je Kunde und Monat</h2><span class="no-print">${csvLink("kunden", "CSV")}</span></div>
      ${r.byCustomerMonth.rows.length === 0 ? `<p class="muted">Im Zeitraum wurde kein Ticket angelegt.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Tickets je Kunde und Monat</caption>
        <thead><tr><th scope="col">Kunde</th>${months.map((m) => `<th scope="col" class="num">${escapeHtml(m)}</th>`).join("")}<th scope="col" class="num">Gesamt</th></tr></thead>
        <tbody>${r.byCustomerMonth.rows.map((row) => `<tr><td>${escapeHtml(row.customerName)}</td>${months.map((m) => `<td class="num">${row.months[m] || 0}</td>`).join("")}<td class="num"><strong>${row.total}</strong></td></tr>`).join("")}</tbody>
      </table></div>`}
    </section>

    <section class="card mt-5">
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

    <section class="card mt-5">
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

    <section class="card mt-5">
      <div class="card-head"><h2>Auslastung je Techniker</h2><span class="no-print">${csvLink("auslastung", "CSV")}</span></div>
      ${r.utilization.rows.length === 0 ? `<p class="muted">Im Zeitraum wurde keine Zeit erfasst.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Arbeitszeit je Mitarbeiter</caption>
        <thead><tr><th scope="col">Mitarbeiter</th><th scope="col" class="num">Einträge</th><th scope="col" class="num">Gesamt</th><th scope="col" class="num">Abrechenbar</th><th scope="col" class="num">Nicht abrechenbar</th><th scope="col" class="num">Anteil abrechenbar</th></tr></thead>
        <tbody>${r.utilization.rows.map((u) => `<tr><td>${escapeHtml(u.authorName)}</td><td class="num">${u.entries}</td><td class="num">${fmtHours(u.minutes)}</td><td class="num">${fmtHours(u.billableMinutes)}</td><td class="num">${fmtHours(u.nonBillableMinutes)}</td><td class="num">${pct(u.billablePercent)}</td></tr>`).join("")}
        <tr><td><strong>Summe</strong></td><td class="num"></td><td class="num"><strong>${fmtHours(r.utilization.totals.minutes)}</strong></td><td class="num">${fmtHours(r.utilization.totals.billableMinutes)}</td><td class="num">${fmtHours(r.utilization.totals.nonBillableMinutes)}</td><td class="num"></td></tr></tbody>
      </table></div>`}
    </section>

    ${activityStatsHtml(r.activities)}

    <section class="card mt-5">
      <div class="card-head"><h2>Häufigste Kategorien</h2><span class="no-print">${csvLink("kategorien", "CSV")}</span></div>
      ${r.topCategories.rows.length === 0 ? `<p class="muted">Im Zeitraum wurde kein Ticket angelegt.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Tickets je Kategorie</caption>
        <thead><tr><th scope="col">Kategorie</th><th scope="col" class="num">Tickets</th><th scope="col" class="num">Anteil</th></tr></thead>
        <tbody>${r.topCategories.rows.map((c) => `<tr><td>${escapeHtml(c.category)}</td><td class="num">${c.count}</td><td class="num">${pct(c.percent)}</td></tr>`).join("")}</tbody>
      </table></div>`}
    </section>
  `;
}

// --- Verwaltung ---------------------------------------------------------------------------------
// --- Verwaltung: Geschäftszeiten und Feiertage der SLA-Uhr ----------------------------------------
const CAL_WEEKDAYS = [[1, "Montag"], [2, "Dienstag"], [3, "Mittwoch"], [4, "Donnerstag"], [5, "Freitag"], [6, "Samstag"], [7, "Sonntag"]];
function calBlocksToText(blocks) {
  return (blocks || []).map(([a, b]) => `${a}–${b}`).join(", ");
}
// Adresse in den Einstellungen (settings) — Firmenangaben pflegt nur settings › Unternehmen.
function settingsHref(hash) {
  return window.stack && typeof window.stack.url === "function" ? `${window.stack.url("settings")}/${hash}` : "#";
}
// „aus Unternehmen übernommen · ändern ↗“ samt Stand; bei einem Rückfall steht der Grund dabei.
function companySourceHtml(source, at) {
  const link = `<a href="${escapeHtml(settingsHref("#/unternehmen"))}">ändern ↗</a>`;
  if (source === "settings") return `<p class="muted">✓ Aus Einstellungen › Unternehmen übernommen${at ? ` (Stand ${escapeHtml(fmtDate(at))})` : ""} · ${link}</p>`;
  if (source === "tickets-alt") return `<p class="callout">! Einstellungen › Unternehmen war noch nicht erreichbar bzw. ist leer — bis dahin gilt der frühere Wert aus dem Service Desk. ${link}</p>`;
  return `<p class="callout">! Noch nichts aus Einstellungen › Unternehmen übernommen — es gilt die Vorgabe. ${link}</p>`;
}
function calHolidaysHtml(calCfg) {
  const years = Object.keys(calCfg.holidays || {}).sort();
  if (!years.length) return "";
  return years.map((y) => `<h3 class="side-subtitle">${y}</h3><dl class="facts">${calCfg.holidays[y].map((h) => `<div><dt>${escapeHtml(fmtDay(h.date))}</dt><dd>${escapeHtml(h.name)}</dd></div>`).join("")}</dl>`).join("");
}

// Seite ohne Recht, überall gleich (Vereinfachung Welle 2): Kopf des Bereichs (H1, Pfad, Reiter — ohne die
// Aktionsknöpfe, die sonst ins Leere führten) und darunter „Kein Zugriff“.
function renderNoAccess(tab) {
  if (tab && PAGES[tab]) setPageHeader(tab);
  view.innerHTML = `<div class="empty-state"><h2>Kein Zugriff</h2><p>Für diese Seite fehlt dir ein Recht. Rechte vergibt die Administration in den Einstellungen unter „Rollen“.</p><a class="btn btn-ghost" href="#/tickets">Zur Ticketliste</a></div>`;
}

async function renderAdmin(sections = ["cat", "tag", "tpl", "rec", "aut", "sla", "reopen", "alerts", "mail", "sig", "reportauto", "ai"]) {
  // Je Abschnitt ein eigenes Recht (Einstellungen → „Rollen“); nur was erlaubt ist, wird geladen
  // und gezeigt.
  const SEC_PERM = { slacal: "einstellungen.verwalten", cat: "stammdaten.verwalten", team: "stammdaten.verwalten", tag: "stammdaten.verwalten", tpl: "stammdaten.verwalten", rec: "wartungsplaene.verwalten", aut: "automatisierungen.verwalten", sla: "einstellungen.verwalten", mail: "einstellungen.verwalten", sig: "einstellungen.verwalten", reopen: "einstellungen.verwalten", alerts: "einstellungen.verwalten", reportauto: "einstellungen.verwalten", ai: "einstellungen.verwalten" };
  sections = sections.filter((s) => can(SEC_PERM[s]));
  if (!sections.length) {
    renderNoAccess(activeTab);
    return;
  }
  const needs = (...secs) => secs.some((s) => sections.includes(s));
  const noCfg = { builtinSla: { response: {}, resolve: {} }, slaDefaults: { response: {}, resolve: {} }, slaCalendar: { hours: {}, state: "BW", days: [], defaultMode: "24x7", states: {}, holidays: {}, source: "vorgabe" }, mail: { inbound: {}, outbound: {} }, signature: { text: "", source: "leer" }, reportMonthlyAuto: false, reopenWindowDays: 14, alerts: null, aiTriage: null };
  const [cats, tags, templates, cfg, plans, rules] = await Promise.all([
    needs("cat", "team", "tag", "tpl") ? api("/api/categories") : { categories: [] },
    needs("cat", "team", "tag", "tpl") ? api("/api/tags") : { tags: [] },
    needs("cat", "team", "tag", "tpl") ? api("/api/templates") : { templates: [] },
    needs("sla", "slacal", "reopen", "alerts", "mail", "sig", "reportauto", "ai") ? api("/api/settings") : noCfg,
    needs("rec") ? api("/api/recurring") : { recurring: [] },
    needs("aut") ? api("/api/automations") : { automations: [] },
  ]);
  await Promise.all([loadCustomers(), loadUsers(), needs("aut") ? loadTeams().catch(() => []) : null]);
  const hasRmmRules = rules.automations.some((a) => isRmmTrigger(a.trigger));
  const rmmStatus = hasRmmRules ? await api("/api/automations/rmm-status").catch(() => null) : null;
  tagsCache = tags.tags.filter((t) => !t.group);
  templatesCache = templates.templates;
  const prios = meta.priorities;
  const slaInputs = (prefix, values) =>
    `<div class="field-row">${prios.map((p) => field(`<label for="${prefix}-${p}">${PRIORITY_LABELS[p]}</label>`, `<input id="${prefix}-${p}" type="number" min="0.25" max="8760" step="0.25" required value="${values[p] != null ? values[p] : ""}">`)).join("")}</div>`;

  view.innerHTML = `
    <section class="card admin-sec" data-sec="cat">
      <div class="card-head"><h2>Kategorien</h2><span class="muted">${cats.categories.length}</span></div>
      <p class="muted">Kategorien ordnen Tickets grob ein (Störung, Anfrage …). Deaktivierte stehen nicht mehr zur Auswahl, bleiben an bestehenden Tickets aber erhalten.</p>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Kategorien</caption>
        <thead><tr><th scope="col">Name</th><th scope="col" class="num">Reihenfolge</th><th scope="col" class="num">Tickets</th><th scope="col">Zustand</th><th scope="col">Kundenportal</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${cats.categories.map((c) => `<tr data-row-menu="">
          <td><button type="button" class="row-link cat-edit" data-id="${c.id}" data-name="${escapeHtml(c.name)}" data-sort="${c.sortOrder}" data-active="${c.active ? 1 : 0}" data-portal="${c.portalVisible ? 1 : 0}">${escapeHtml(c.name)}</button></td>
          <td class="num">${c.sortOrder}</td>
          <td class="num">${c.ticketCount}</td>
          <td>${c.active ? '<span class="st-text st-ok is-quiet">✓ Aktiv</span>' : '<span class="st-text st-none">– Inaktiv</span>'}</td>
          <td>${c.portalVisible ? '<span class="st-text st-ok is-quiet">✓ wählbar</span>' : '<span class="muted">– nicht wählbar</span>'}</td>
          <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${c.name}`)}<div data-row-actions hidden>
            <button type="button" class="btn btn-danger btn-sm cat-del" data-id="${c.id}" data-name="${escapeHtml(c.name)}" data-count="${c.ticketCount}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>
      <form class="toolbar mt-3" id="cat-form">
        <label class="sr-only" for="cat-name">Neue Kategorie</label>
        <input id="cat-name" maxlength="60" placeholder="Neue Kategorie" style="flex:1;">
        <label class="sr-only" for="cat-sort">Reihenfolge</label>
        <input id="cat-sort" type="number" min="0" step="10" placeholder="Reihenfolge" class="mw-9rem">
        <button type="submit" class="btn btn-ghost btn-sm">${PLUS_ICON} Anlegen</button>
      </form>
      <p class="field-error form-error" hidden></p>
    </section>

    <section class="card admin-sec" data-sec="tag">
      <div class="card-head"><h2>Tags</h2><span class="muted">${tags.tags.length}</span></div>
      <p class="muted">Tags sind frei vergebbare Etiketten für die Ticketliste (z. B. „Hardware“, „Rückruf“). Die Farbe ist nur Verstärkung — der Name steht immer dabei.</p>
      ${tags.tags.length === 0 ? `<p class="muted">Noch keine Tags. Unten einen Namen eingeben und „Anlegen“ wählen.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Tags</caption>
        <thead><tr><th scope="col">Tag</th><th scope="col">Farbe</th><th scope="col" class="num">Tickets</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${tags.tags.map((t) => `<tr data-row-menu="">
          <td><button type="button" class="row-link tag-edit" data-id="${t.id}" data-name="${escapeHtml(t.name)}" data-color="${escapeHtml(t.color)}"><span class="tags">${tagBadgeHtml(t)}</span></button>${t.group ? ` <span class="badge" title="Heißt wie ein Team — Teams werden als Zuständig gewählt">– Team, nicht wählbar</span>` : ""}</td>
          <td>${escapeHtml(TAG_COLOR_LABELS[t.color] || t.color)}</td>
          <td class="num">${t.ticketCount}</td>
          <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${t.name}`)}<div data-row-actions hidden>
            <button type="button" class="btn btn-danger btn-sm tag-del" data-id="${t.id}" data-name="${escapeHtml(t.name)}" data-count="${t.ticketCount}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>`}
      <form class="toolbar mt-3" id="tag-form">
        <label class="sr-only" for="tag-name">Neuer Tag</label>
        <input id="tag-name" maxlength="40" placeholder="Neuer Tag" style="flex:1;">
        <label class="sr-only" for="tag-color">Farbe</label>
        <select id="tag-color" class="mw-10rem">${(tags.colors || meta.tagColors).map((c) => `<option value="${c}">${TAG_COLOR_LABELS[c] || c}</option>`).join("")}</select>
        <button type="submit" class="btn btn-ghost btn-sm">${PLUS_ICON} Anlegen</button>
      </form>
      <p class="field-error form-error" hidden></p>
    </section>

    <section class="card admin-sec" data-sec="tpl">
      <div class="card-head"><h2>Ticket-Vorlagen</h2><span class="muted">${templates.templates.length}</span></div>
      ${introTextHtml("Eine Vorlage füllt ein neues Ticket vor: Titel, Beschreibung, Priorität, Kategorie, Team, Tags und eine Liste von Aufgaben. Beim Anlegen eines Tickets steht die Vorlage unter „Vorlage“.", "Wer „Aufgaben vor dem Schließen erledigen“ einschaltet, wird beim Lösen oder Schließen gefragt, solange etwas offen ist. Aufgaben lassen sich auch später aus einer Vorlage hinzufügen. Stillgelegte Vorlagen sind nirgends mehr wählbar.")}
      ${templates.templates.length === 0 ? `<p class="muted">Noch keine Vorlagen. Mit „Vorlage anlegen“ oben rechts entsteht die erste.</p>` : `<div class="table-wrap"><table class="data-table is-compact"><caption class="sr-only">Vorlagen</caption>
        <thead><tr><th scope="col">Vorlage</th><th scope="col">Titel</th><th scope="col">Priorität</th><th scope="col">Team</th><th scope="col" class="num">Aufgaben</th><th scope="col">Tags</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${templates.templates.map((t) => `<tr data-row-menu="">
          <td><button type="button" class="row-link tpl-edit" data-id="${t.id}">${escapeHtml(t.name)}</button>${t.category ? `<br><span class="muted text-xs">${escapeHtml(t.category)}</span>` : ""}</td>
          <td>${escapeHtml(t.title)}</td>
          <td>${priorityBadge(t.priority)}</td>
          <td>${t.teamName ? escapeHtml(t.teamName) : "—"}</td>
          <td class="num">${t.checklist.length}${t.requireChecklistBeforeClose && t.checklist.length ? `<br><span class="muted text-xs">Pflicht vor dem Schließen</span>` : ""}</td>
          <td>${t.tags.length ? tagListHtml(t.tags) : "—"}</td>
          <td>${t.active ? '<span class="st-text st-ok is-quiet">✓ Aktiv</span>' : '<span class="st-text st-none">– Stillgelegt</span>'}</td>
          <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${t.name}`)}<div data-row-actions hidden>
            <button type="button" class="btn btn-danger btn-sm tpl-del" data-id="${t.id}" data-name="${escapeHtml(t.name)}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>`}
      <div class="toolbar hidden mt-3"><button type="button" class="btn btn-ghost btn-sm" id="tpl-new">${PLUS_ICON} Vorlage anlegen</button></div>
    </section>

    <section class="card admin-sec" data-sec="rec">
      <div class="card-head"><h2>Wiederkehrende Tickets</h2><span class="muted">${plans.recurring.length}</span></div>
      <p class="muted">Ein wiederkehrendes Ticket legt in festem Takt ein neues Ticket an — etwa die monatliche Serverprüfung. Der Dienst sieht jede Minute nach, ob ein Plan fällig ist; ein verpasster Termin wird beim nächsten Start nachgeholt, aber nie mehrfach.</p>
      ${plans.recurring.length === 0 ? `<p class="muted">Noch keine wiederkehrenden Tickets. Mit „Wiederkehrendes Ticket anlegen“ entsteht das erste.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Wiederkehrende Tickets</caption>
        <thead><tr><th scope="col">Titel</th><th scope="col">Kunde</th><th scope="col">Takt</th><th scope="col">Nächster Termin</th><th scope="col">Priorität</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${plans.recurring.map((p) => `<tr data-row-menu="">
          <td><button type="button" class="row-link rec-edit" data-id="${p.id}">${escapeHtml(p.title)}</button>${p.checklist.length ? `<br><span class="muted text-xs">${p.checklist.length} Checklistenpunkt(e)</span>` : ""}</td>
          <td>${escapeHtml(p.customerName || "—")}</td>
          <td>${escapeHtml(p.rhythm)}</td>
          <td class="date-cell">${fmtDate(p.nextRunAt)}</td>
          <td>${priorityBadge(p.priority)}</td>
          <td>${p.active ? '<span class="st-text st-ok is-quiet">✓ Aktiv</span>' : '<span class="st-text st-none">– Pausiert</span>'}</td>
          <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${p.title}`)}<div data-row-actions hidden>
            <button type="button" class="btn btn-ghost btn-sm rec-run" data-id="${p.id}" data-title="${escapeHtml(p.title)}">Jetzt ausführen</button>
            <button type="button" class="btn btn-danger btn-sm rec-del" data-id="${p.id}" data-title="${escapeHtml(p.title)}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>`}
      <div class="toolbar hidden mt-3"><button type="button" class="btn btn-ghost btn-sm" id="rec-new">${PLUS_ICON} Wiederkehrendes Ticket anlegen</button></div>
      <p class="field-error form-error" hidden></p>
    </section>

    <section class="card admin-sec" data-sec="aut">
      <div class="card-head"><h2>Automatisierungsregeln</h2><span class="muted">${rules.automations.length}</span></div>
      ${introTextHtml("Eine Regel prüft Bedingungen und führt dann mehrere Aktionen der Reihe nach aus. Auslöser sind Anlegen, Änderung, Antwort des Kunden und Zeitsteuerung; ohne Bedingung gilt sie für jedes Ticket.", "Bedingungen stehen in Gruppen (innerhalb einer Gruppe UND, untereinander ODER). Aktionen: Team, Zuständig, Priorität, Kategorie, Tag setzen, Notiz schreiben, dem Melder mit einer Vorlage antworten, Beobachter ergänzen, Status setzen, benachrichtigen, zwischendurch warten. Aktionen einer Regel lösen keine weitere Regel aus; je Regel und Ticket bremst sie nach 3 Ausführungen pro Stunde. Im Dialog probierst du eine Regel gegen ein Ticket, ohne etwas zu ändern. RMM-Regeln (Auslöser „RMM: …“) prüfen einmal je Minute die Geräte aus der IT-Dokumentation und legen bei einem Treffer ein Ticket an.")}
      ${rmmStatusHtml(rmmStatus, hasRmmRules)}
      ${rules.automations.length === 0 ? `<p class="muted">Noch keine Regeln. Mit „Regel anlegen“ oben rechts entsteht die erste.</p>` : `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Automatisierungsregeln</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Auslöser</th><th scope="col">Wirkung</th><th scope="col">Zuletzt</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${rules.automations.map((a) => `<tr data-row-menu="">
          <td><button type="button" class="row-link aut-edit" data-id="${a.id}">${escapeHtml(a.name)}</button>${a.customerName ? `<br><span class="muted text-xs">nur ${escapeHtml(a.customerName)}</span>` : ""}</td>
          <td>${escapeHtml(TRIGGER_LABELS[a.trigger] || a.trigger)}</td>
          <td class="cell-long">${escapeHtml(a.summary)}</td>
          <td>${a.lastRunAt ? `${escapeHtml(fmtDate(a.lastRunAt))}<br><span class="muted text-xs">${escapeHtml(AUT_OUTCOMES[a.lastOutcome] || a.lastOutcome || "")}</span>` : '<span class="muted">—</span>'}</td>
          <td>${a.active ? '<span class="st-text st-ok is-quiet">✓ Aktiv</span>' : '<span class="st-text st-none">– Pausiert</span>'}</td>
          <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${a.name}`)}<div data-row-actions hidden>
            <button type="button" class="btn btn-danger btn-sm aut-del" data-id="${a.id}" data-name="${escapeHtml(a.name)}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody>
      </table></div>`}
      <div class="toolbar hidden mt-3"><button type="button" class="btn btn-ghost btn-sm" id="aut-new">${PLUS_ICON} Regel anlegen</button></div>
      <p class="field-error form-error" hidden></p>
    </section>

    <section class="card admin-sec" data-sec="sla">
      <h2>SLA-Standardwerte</h2>
      <p class="muted">Gelten für Tickets ohne Vertrag und für Prioritäten, die ein Vertrag nicht regelt. Ab Werk: Reaktion ${prios.map((p) => `${cfg.builtinSla.response[p]} h`).join(" / ")}, Lösung ${prios.map((p) => `${cfg.builtinSla.resolve[p]} h`).join(" / ")}.</p>
      <form id="sla-form" class="stack">
        <fieldset class="field-group"><legend>Reaktionszeit in Stunden</legend>${slaInputs("sla-resp", cfg.slaDefaults.response)}</fieldset>
        <fieldset class="field-group"><legend>Lösungszeit in Stunden</legend>${slaInputs("sla-res", cfg.slaDefaults.resolve)}</fieldset>
        <p class="field-error form-error" hidden></p>
        ${autosaveNoteHtml("sla-status")}
      </form>
    </section>

    <section class="card admin-sec" data-sec="slacal">
      <h2>Geschäftszeiten und Feiertage</h2>
      <p class="muted">Für Verträge mit dem Kalender „Geschäftszeiten“: die SLA-Uhr läuft nur in diesen Zeiten, nicht am Wochenende, an Feiertagen und an freien Tagen. Schon berechnete Fristen bleiben bei einer Änderung stehen.</p>
      ${companySourceHtml(cfg.slaCalendar.source, cfg.slaCalendar.at)}
      <dl class="facts">
        ${CAL_WEEKDAYS.map(([wd, name]) => `<div><dt>${name}</dt><dd>${escapeHtml(calBlocksToText((cfg.slaCalendar.hours || {})[wd]) || "geschlossen")}</dd></div>`).join("")}
        <div><dt>Bundesland</dt><dd>${escapeHtml((cfg.slaCalendar.states || {})[cfg.slaCalendar.state] || cfg.slaCalendar.state || "")}</dd></div>
        <div><dt>Eigene freie Tage</dt><dd>${(cfg.slaCalendar.days || []).length ? (cfg.slaCalendar.days || []).map((d) => escapeHtml(`${fmtDay(d.from)}${d.to && d.to !== d.from ? `–${fmtDay(d.to)}` : ""}${d.label ? ` ${d.label}` : ""}`)).join("<br>") : "keine"}</dd></div>
      </dl>
      <details id="cal-holidays" class="fold is-plain"><summary>Gesetzliche Feiertage ansehen</summary><div class="fold-body" id="cal-holidays-body">${calHolidaysHtml(cfg.slaCalendar)}</div></details>
      <form id="slacal-form" class="stack mt-3">
        <div class="field-row">
          ${field(`<label for="cal-default">Kalender für Tickets ohne Vertrag</label>`, `<select id="cal-default"><option value="24x7" ${cfg.slaCalendar.defaultMode !== "business" ? "selected" : ""}>24/7 (rund um die Uhr)</option><option value="business" ${cfg.slaCalendar.defaultMode === "business" ? "selected" : ""}>Geschäftszeiten</option></select>`, `<span class="hint">Verträge wählen ihren Kalender selbst.</span>`)}
        </div>
        <p class="field-error form-error" hidden></p>
        ${autosaveNoteHtml("slacal-status")}
      </form>
    </section>

    <section class="card admin-sec" data-sec="mail">
      <h2>E-Mail-Konto</h2>
      <p>${cfg.mail.outbound.configured ? `<span class="st-text st-ok is-quiet">✓ Versand eingerichtet</span> <span class="muted">${cfg.mail.outbound.via === "zentral" ? "über den zentralen Konnektor" : "über die Umgebung (SMTP)"}${cfg.mail.outbound.from ? `, Absender ${escapeHtml(cfg.mail.outbound.from)}` : ""}${cfg.mail.inbound.configured ? ` · eigener Eingang ${escapeHtml(cfg.mail.inbound.user || "")}` : ""}</span>` : '<span class="st-text st-none">– Versand nicht eingerichtet</span>'} · <a href="${escapeHtml(settingsHref("#/email"))}">E-Mail-Konnektor ↗</a></p>
    </section>

    <section class="card admin-sec" data-sec="sig">
      <h2>Signatur</h2>
      <p class="muted">Steht unter jeder E-Mail an den Melder (Eingangsbestätigung, Antwort, Lösungsmeldung). Ein Postfach mit eigener Signatur ersetzt sie (E-Mail-Eingang → Postfach). Platzhalter wie <code>{{techniker.name}}</code> füllt der Service Desk mit der antwortenden Person.</p>
      ${cfg.signature.source === "leer" ? `<p class="callout">! Noch keine Signatur hinterlegt. <a href="${escapeHtml(settingsHref("#/unternehmen"))}">In Einstellungen › Unternehmen anlegen ↗</a></p>` : `${companySourceHtml(cfg.signature.source === "settings" ? "settings" : "tickets-alt", null)}<pre>${escapeHtml(cfg.signature.text || "")}</pre>`}
    </section>

    <section class="card admin-sec" data-sec="reopen">
      <h2>Kundenantwort auf erledigte Tickets</h2>
      <p class="muted">Antwortet der Kunde per E-Mail, Statuslink oder Kundenportal, geht ein Ticket in „Wartet auf Kunde“ oder „Gelöst“ wieder auf „Offen“. Ein geschlossenes Ticket wird bis zu dieser Frist wieder geöffnet, danach entsteht ein verknüpfter Folgevorgang. 0 heißt: immer ein Folgevorgang.</p>
      <form id="reopen-form" class="stack form-grid" data-form-layout="off">
        <div class="field-row">${field(`<label for="reopen-days">Wiedereröffnen bis (Tage)</label>`, `<input id="reopen-days" type="number" min="0" max="365" step="1" required value="${Number.isInteger(cfg.reopenWindowDays) ? cfg.reopenWindowDays : 14}">`, `<span class="hint">Tage nach dem Schließen. Vorgabe: 14.</span>`)}</div>
        <p class="field-error form-error" hidden></p>
        ${autosaveNoteHtml("reopen-status")}
      </form>
    </section>

    ${alertSettingsHtml(cfg.alerts)}

    ${aiSettingsHtml(cfg.aiTriage)}

    <section class="card admin-sec" data-sec="reportauto">
      <h2>Berichtsversand</h2>
      <p class="muted">Verschickt am 1. jedes Monats, 06:00–07:59 Uhr, automatisch den <a href="#/monatsbericht">Monatsbericht</a> jedes Kunden mit Aktivität im Vormonat an <code>tool-tickets</code> (PDF-Anhang). Vorgabe: aus.</p>
      <form id="ra-form" class="stack">
        <label class="switch-line"><input type="checkbox" role="switch" id="ra-enabled" ${cfg.reportMonthlyAuto ? "checked" : ""}> Monatsbericht automatisch versenden</label>
        <p class="field-error form-error" hidden></p>
        ${autosaveNoteHtml("ra-status")}
      </form>
    </section>
  `;
  // data-link im nachgeladenen Markup (Link zu den Einstellungen) auflösen.
  if (window.stack && typeof window.stack.apply === "function") window.stack.apply(view);

  const catSection = view.querySelector("#cat-form").closest("section");
  view.querySelector("#cat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/categories", { method: "POST", body: { name: document.getElementById("cat-name").value, sortOrder: document.getElementById("cat-sort").value } });
      render();
    } catch (err) { stackDialog.fieldError(catSection, err.message); }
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
    } catch (err) { stackDialog.fieldError(catSection, err.message); }
  }));

  const tagSection = view.querySelector("#tag-form").closest("section");
  view.querySelector("#tag-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/api/tags", { method: "POST", body: { name: document.getElementById("tag-name").value, color: document.getElementById("tag-color").value } });
      render();
    } catch (err) { stackDialog.fieldError(tagSection, err.message); }
  });
  view.querySelectorAll(".tag-edit").forEach((b) => b.addEventListener("click", () => openTagDialog(b.dataset)));
  view.querySelectorAll(".tag-del").forEach((b) => b.addEventListener("click", async () => {
    const count = Number(b.dataset.count);
    if (!(await confirmDialog(count > 0 ? `Tag „${b.dataset.name}“ löschen? Er verschwindet von ${count} Ticket(s).` : `Tag „${b.dataset.name}“ löschen?`))) return;
    try {
      await api(`/api/tags/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) { stackDialog.fieldError(tagSection, err.message); }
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
    if (!(await confirmDialog(`Wiederkehrendes Ticket „${b.dataset.title}“ jetzt ausführen? Es entsteht sofort ein Ticket.`, "Ausführen"))) return;
    try {
      const r = await api(`/api/recurring/${b.dataset.id}/run`, { method: "POST" });
      flash(`Ticket T-${r.number} aus dem wiederkehrenden Ticket angelegt.`);
      render();
    } catch (err) { stackDialog.fieldError(recSection, err.message); }
  }));
  view.querySelectorAll(".rec-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Wiederkehrendes Ticket „${b.dataset.title}“ löschen? Bereits angelegte Tickets bleiben erhalten.`))) return;
    try {
      await api(`/api/recurring/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) { stackDialog.fieldError(recSection, err.message); }
  }));

  const autSection = view.querySelector("#aut-new").closest("section");
  view.querySelector("#aut-new").addEventListener("click", () => openAutomationDialog(null));
  view.querySelectorAll(".aut-edit").forEach((b) => b.addEventListener("click", () => openAutomationDialog(rules.automations.find((a) => a.id === Number(b.dataset.id)))));
  view.querySelectorAll(".aut-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Regel „${b.dataset.name}“ löschen? Bereits geänderte Tickets bleiben, wie sie sind.`))) return;
    try {
      await api(`/api/automations/${b.dataset.id}`, { method: "DELETE" });
      render();
    } catch (err) { stackDialog.fieldError(autSection, err.message); }
  }));

  const slaForm = view.querySelector("#sla-form");
  // Einstellungen speichern sich selbst (Nutzerwunsch 2026-09-29, public/autosave.js); „Speichern"
  // bleibt als ausdrücklicher Weg. Kein render() im Speichern: das wartet selbst auf diesen Weg.
  wireAutosaveForm(slaForm, {
    statusEl: view.querySelector("#sla-status"),
    validate: () => formValidityMessage(slaForm),
    save: async () => {
      const read = (prefix) => Object.fromEntries(prios.map((p) => [p, document.getElementById(`${prefix}-${p}`).value]));
      await api("/api/settings/sla", { method: "PUT", body: { response: read("sla-resp"), resolve: read("sla-res") } });
      const mt = await api("/api/meta");
      meta = { ...meta, ...mt };
    },
  });

  const calForm = view.querySelector("#slacal-form");
  if (calForm) wireAutosaveForm(calForm, {
    statusEl: view.querySelector("#slacal-status"),
    save: async () => {
      await api("/api/settings/sla-calendar", { method: "PUT", body: { defaultMode: calForm.querySelector("#cal-default").value } });
    },
  });

  const reopenForm = view.querySelector("#reopen-form");
  if (reopenForm) wireAutosaveForm(reopenForm, {
    statusEl: view.querySelector("#reopen-status"),
    validate: () => formValidityMessage(reopenForm),
    save: async () => {
      await api("/api/settings/reopen-window", { method: "PUT", body: { days: Number(document.getElementById("reopen-days").value) } });
    },
  });

  wireAlertSettings(view);
  wireAiSettings(view);

  const raForm = view.querySelector("#ra-form");
  if (raForm) wireAutosaveForm(raForm, {
    statusEl: view.querySelector("#ra-status"),
    save: async () => {
      await api("/api/settings/report-monthly-auto", { method: "PUT", body: { enabled: document.getElementById("ra-enabled").checked } });
    },
  });

  // Die Seiten aus dem Mehr-Menü zeigen je nur ihre Abschnitte (Kategorien/Tags/Vorlagen,
  // Automationen, Wartungspläne, E-Mail, Einstellungen). Gebaut und verdrahtet wird alles wie
  // bisher; was nicht zur Seite gehört, fällt danach wieder heraus.
  view.querySelectorAll(".admin-sec[data-sec]").forEach((sec) => { if (!sections.includes(sec.dataset.sec)) sec.remove(); });
  if (sections.includes("team")) await mountTeamsAdmin(view.querySelector('.admin-sec[data-sec="cat"]'));
}

// Alarm → Ticket (Paket alarm-ticket): Schwere → Priorität, automatisch lösen, Sturmschutz.
const ALERT_SEVERITIES = [["critical", "Kritisch"], ["error", "Fehler"], ["warning", "Warnung"], ["info", "Hinweis"]];
function alertSettingsHtml(a) {
  if (!a) return "";
  return `<section class="card admin-sec" data-sec="alerts">
      <h2>Alarme als Tickets</h2>
      ${introTextHtml("Monitoring, die Dokumentation und die Watchlist legen hier Tickets an, wenn es dort für den Monitor, Check oder Eintrag eingeschaltet ist.", "Ein offenes Ticket je Alarm wird fortgeschrieben statt neu angelegt; die Erholung steht als interne Notiz im Ticket.")}
      <p>${a.intake ? '<span class="st-text st-ok is-quiet">✓ Eingang bereit</span>' : '<span class="st-text st-none">– Eingang aus</span> <span class="muted">(Die Administration muss die Verbindung zu Monitoring und RMM einrichten. Die Schritte stehen im Handbuch unter „Einstellungen“.)</span>'}</p>
      <form id="alerts-form" class="stack">
        <fieldset class="field-group"><legend>Priorität nach Schwere des Alarms</legend>
          <div class="field-row">${ALERT_SEVERITIES.map(([sev, label]) => field(`<label for="al-prio-${sev}">${label}</label>`, `<select id="al-prio-${sev}">${meta.priorities.map((p) => `<option value="${p}" ${a.priorities[sev] === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>`)).join("")}</div>
        </fieldset>
        <fieldset class="field-group"><legend>Sturmschutz</legend>
          <div class="field-row">
            ${field(`<label for="al-storm-limit">Neue Alarm-Tickets je Kunde, höchstens</label>`, `<input id="al-storm-limit" type="number" min="1" max="100" step="1" required value="${a.stormLimit}">`)}
            ${field(`<label for="al-storm-window">innerhalb von (Minuten)</label>`, `<input id="al-storm-window" type="number" min="1" max="240" step="1" required value="${a.stormWindowMin}">`)}
          </div>
          <p class="hint">Darüber hinaus landen weitere Alarme dieses Kunden als Notiz in einem Sammelticket. Vorgabe: 5 in 5 Minuten. Fest dazu: höchstens 20 neue Alarm-Tickets je Kunde und Quelle in einer Stunde; darüber gilt dasselbe Sammelticket, und die Alarmflut steht auf der Startseite unter „Offene Probleme“.</p>
        </fieldset>
        <label class="switch-line"><input type="checkbox" role="switch" id="al-auto-resolve" ${a.autoResolve ? "checked" : ""}> Ticket automatisch lösen, wenn sich alle seine Alarme erholt haben (nur Tickets ohne zugeordneten Kunden)</label>
        <p class="hint">Für Kunden entscheidet der Schalter „Automatisch schließen bei Entwarnung“ in der Kundenakte (Vorgabe: an). Diese Einstellung gilt nur noch für Alarm-Tickets ohne Kunden (Unzugeordnet). „Zustand unbekannt“ (Gerät meldet sich nicht) zählt nie als Erholung.</p>
        <label class="switch-line"><input type="checkbox" role="switch" id="al-resolve-source" ${a.resolveSourceOnClose ? "checked" : ""}> RMM-Alarm auflösen, wenn das Ticket gelöst oder geschlossen wird</label>
        <p class="hint">Vorgabe: an. Wer ein Alarm-Ticket löst oder schließt, löst die noch offenen RMM-Alarme dazu in ${appLabel("doku")} mit auf; aus: der Alarm bleibt in ${appLabel("doku")} offen. Vorfall-, Gesundheits-Tor- und Standort-Alarme bleiben offen, bis ihr Zustand endet; das Ergebnis steht als interne Notiz im Ticket.</p>
        <label class="switch-line"><input type="checkbox" role="switch" id="al-portal" ${a.portalVisible ? "checked" : ""}> Alarm-Tickets im Kundenportal zeigen</label>
        <p class="hint">Vorgabe: aus — Alarm-Tickets (auch Sammeltickets) entstehen im Portal verborgen; einzeln freigeben geht in der Ticketakte.</p>
        <p class="field-error form-error" hidden></p>
        ${autosaveNoteHtml("alerts-status")}
      </form>
    </section>`;
}
function wireAlertSettings(root) {
  const form = root.querySelector("#alerts-form");
  if (!form) return;
  wireAutosaveForm(form, {
    statusEl: root.querySelector("#alerts-status"),
    validate: () => formValidityMessage(form),
    save: async () => {
      const priorities = Object.fromEntries(ALERT_SEVERITIES.map(([sev]) => [sev, document.getElementById(`al-prio-${sev}`).value]));
      await api("/api/settings/alerts", { method: "PUT", body: {
        priorities,
        autoResolve: document.getElementById("al-auto-resolve").checked,
        portalVisible: document.getElementById("al-portal").checked,
        resolveSourceOnClose: document.getElementById("al-resolve-source").checked,
        stormLimit: Number(document.getElementById("al-storm-limit").value),
        stormWindowMin: Number(document.getElementById("al-storm-window").value),
      } });
    },
  });
}

// Gruppen (Warteschlangen wie „Ad-hoc", „Werkstatt"): anlegen, umbenennen, sortieren, deaktivieren.
// Löschen nur, solange kein Ticket die Gruppe trägt (der Server prüft das).
async function mountTeamsAdmin(afterEl) {
  const data = await api("/api/teams");
  const sec = document.createElement("section");
  sec.className = "card admin-sec";
  sec.dataset.sec = "team";
  sec.innerHTML = `
    <div class="card-head"><h2>Teams</h2><span class="muted">${data.teams.length}</span></div>
    <p class="muted">Teams sind Warteschlangen neben der Person (z. B. „Ad-hoc“, „Werkstatt“). Ein Ticket kann ein Team und zusätzlich einen Bearbeiter haben. Deaktivierte stehen nicht mehr zur Auswahl, bleiben an bestehenden Tickets aber erhalten.</p>
    <div class="table-wrap"><table class="data-table"><caption class="sr-only">Teams</caption>
      <thead><tr><th scope="col">Name</th><th scope="col" class="num">Reihenfolge</th><th scope="col" class="num">Tickets</th><th scope="col" class="num">Mitglieder</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${data.teams.map((g) => `<tr data-row-menu="">
        <td><button type="button" class="row-link team-edit" data-id="${g.id}">${escapeHtml(g.name)}</button></td>
        <td class="num">${g.sortOrder}</td>
        <td class="num">${g.ticketCount}</td>
        <td class="num"><button type="button" class="btn btn-ghost btn-sm team-members" data-id="${g.id}" aria-label="Mitglieder von ${escapeHtml(g.name)} bearbeiten (${g.members.length})">${g.members.length}</button></td>
        <td>${g.active ? '<span class="st-text st-ok is-quiet">✓ Aktiv</span>' : '<span class="st-text st-none">– Inaktiv</span>'}</td>
        <td class="row-menu-cell no-print">${rowMenuButtonHtml(`Aktionen für ${g.name}`)}<div data-row-actions hidden>
          <button type="button" class="btn btn-ghost btn-sm team-members" data-id="${g.id}">Mitglieder</button>
          <button type="button" class="btn btn-danger btn-sm team-del" data-id="${g.id}" ${g.ticketCount ? `disabled title="Hängt an ${g.ticketCount} Ticket(s) — deaktivieren statt löschen"` : ""}>Löschen</button>
        </div></td>
      </tr>`).join("")}</tbody>
    </table></div>
    <form class="toolbar mt-3" id="team-form">
      <label class="sr-only" for="team-name">Neues Team</label>
      <input id="team-name" maxlength="60" placeholder="Neues Team" style="flex:1;">
      <label class="sr-only" for="team-sort">Reihenfolge</label>
      <input id="team-sort" type="number" min="0" step="10" placeholder="Reihenfolge" class="mw-9rem">
      <button type="submit" class="btn btn-ghost btn-sm">${PLUS_ICON} Anlegen</button>
    </form>
    <p class="field-error form-error" hidden></p>`;
  if (afterEl) afterEl.after(sec); else view.prepend(sec);
  const fail = (m) => stackDialog.fieldError(sec, m);
  sec.querySelector("#team-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = sec.querySelector("#team-name").value.trim();
    if (!name) { fail("Name erforderlich."); return; }
    try {
      await api("/api/teams", { method: "POST", body: { name, sortOrder: sec.querySelector("#team-sort").value || 100, active: true } });
      teamsCache = [];
      render();
    } catch (x) { fail(x.message); }
  });
  sec.querySelectorAll(".team-edit").forEach((b) => b.addEventListener("click", () => {
    const g = data.teams.find((x) => String(x.id) === b.dataset.id);
    const overlay = openDialog(`
      <h2>Team bearbeiten</h2>
      <form id="team-edit-form" class="stack">
        ${field(`<label for="te-name">Name <span aria-hidden="true">*</span></label>`, `<input id="te-name" required maxlength="60" value="${escapeHtml(g.name)}">`, `<span class="hint">Tickets behalten die Team, nur der Name ändert sich.</span>`)}
        ${field(`<label for="te-sort">Reihenfolge</label>`, `<input id="te-sort" type="number" min="0" step="10" value="${escapeHtml(String(g.sortOrder))}">`)}
        <label class="check-line"><input type="checkbox" id="te-active" ${g.active ? "checked" : ""}> Aktiv (steht zur Auswahl)</label>
        <p class="field-error form-error" hidden></p>
        <div class="actions"><span class="autosave-status" id="te-status" role="status" aria-live="polite"></span><span class="spacer"></span><button type="submit" class="btn btn-primary">Fertig</button></div>
      </form>`);
    // Bestehende Gruppe: automatisch speichern (public/autosave.js); geschlossen wird mit „Fertig".
    wireAutosaveDialog(overlay, "#team-edit-form", {
      validate: () => formValidityMessage(overlay.querySelector("#team-edit-form")),
      save: async () => {
        await api(`/api/teams/${g.id}`, { method: "PUT", body: { name: overlay.querySelector("#te-name").value, sortOrder: overlay.querySelector("#te-sort").value, active: overlay.querySelector("#te-active").checked } });
        teamsCache = [];
      },
      afterClose: () => render(),
    });
  }));
  sec.querySelectorAll(".team-del").forEach((b) => b.addEventListener("click", async () => {
    const g = data.teams.find((x) => String(x.id) === b.dataset.id);
    if (!(await confirmDialog(`Team „${g.name}“ löschen?`))) return;
    try {
      await api(`/api/teams/${g.id}`, { method: "DELETE" });
      render();
    } catch (x) { fail(x.message); }
  }));
  sec.querySelectorAll(".team-members").forEach((b) => b.addEventListener("click", async () => {
    const g = data.teams.find((x) => String(x.id) === b.dataset.id);
    // Live-Check M4: je Konto ein Eintrag, gleiche Namen mit Benutzernamen (saved-views.js).
    const choices = teamMemberChoices(await loadUsers(), g.members);
    const overlay = openDialog(`
      <h2>Mitglieder von „${escapeHtml(g.name)}“</h2>
      <p class="muted">Wer hier steht, sieht das Team unter „Mein Teamn“.</p>
      <form id="team-members-form" class="stack">
        <div class="prot-pick">${choices.length ? choices.map((c) => `<label class="check"><input type="checkbox" value="${escapeHtml(c.username)}" ${c.checked ? "checked" : ""}> ${escapeHtml(c.label)}</label>`).join("") : '<p class="muted">Noch niemand in der Nutzerliste.</p>'}</div>
        <p class="field-error form-error" hidden></p>
        <div class="actions"><span class="autosave-status" id="tm-status" role="status" aria-live="polite"></span><span class="spacer"></span><button type="submit" class="btn btn-primary">Fertig</button></div>
      </form>`);
    wireAutosaveDialog(overlay, "#team-members-form", {
      save: async () => {
        const members = [...overlay.querySelectorAll('#team-members-form input[type="checkbox"]:checked')].map((c) => c.value);
        await api(`/api/teams/${g.id}/members`, { method: "PUT", body: { members } });
      },
      afterClose: () => render(),
    });
  }));
}

const TAG_COLOR_LABELS = { grau: "Grau", blau: "Blau", gruen: "Grün", gelb: "Gelb", rot: "Rot" };

function openCategoryDialog(data) {
  const overlay = openDialog(`
    <h2>Kategorie bearbeiten</h2>
    <form id="cat-edit-form" class="stack">
      ${field(`<label for="ce-name">Name <span aria-hidden="true">*</span></label>`, `<input id="ce-name" required maxlength="60" value="${escapeHtml(data.name)}">`, `<span class="hint">Beim Umbenennen ziehen bestehende Tickets mit.</span>`)}
      ${field(`<label for="ce-sort">Reihenfolge</label>`, `<input id="ce-sort" type="number" min="0" step="10" value="${escapeHtml(data.sort)}">`)}
      <label class="check-line"><input type="checkbox" id="ce-active" ${data.active === "1" ? "checked" : ""}> Aktiv (steht zur Auswahl)</label>
      <label class="check-line"><input type="checkbox" id="ce-portal" ${data.portal === "1" ? "checked" : ""}> Im Kundenportal wählbar</label>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><span class="autosave-status" id="ce-status" role="status" aria-live="polite"></span><span class="spacer"></span><button type="submit" class="btn btn-primary">Fertig</button></div>
    </form>
  `);
  wireAutosaveDialog(overlay, "#cat-edit-form", {
    validate: () => formValidityMessage(overlay.querySelector("#cat-edit-form")),
    save: async () => {
      await api(`/api/categories/${data.id}`, { method: "PUT", body: { name: overlay.querySelector("#ce-name").value, sortOrder: overlay.querySelector("#ce-sort").value, active: overlay.querySelector("#ce-active").checked, portalVisible: overlay.querySelector("#ce-portal").checked } });
    },
    afterClose: () => render(),
  });
}

function openTagDialog(data) {
  const overlay = openDialog(`
    <h2>Tag bearbeiten</h2>
    <form id="tag-edit-form" class="stack">
      ${field(`<label for="te-name">Name <span aria-hidden="true">*</span></label>`, `<input id="te-name" required maxlength="40" value="${escapeHtml(data.name)}">`)}
      ${field(`<label for="te-color">Farbe</label>`, `<select id="te-color">${meta.tagColors.map((c) => `<option value="${c}" ${data.color === c ? "selected" : ""}>${TAG_COLOR_LABELS[c] || c}</option>`).join("")}</select>`, `<span class="hint">Feste Palette; der Name steht in jeder Anzeige dabei.</span>`)}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><span class="autosave-status" id="tg-status" role="status" aria-live="polite"></span><span class="spacer"></span><button type="submit" class="btn btn-primary">Fertig</button></div>
    </form>
  `);
  wireAutosaveDialog(overlay, "#tag-edit-form", {
    validate: () => formValidityMessage(overlay.querySelector("#tag-edit-form")),
    save: async () => {
      await api(`/api/tags/${data.id}`, { method: "PUT", body: { name: overlay.querySelector("#te-name").value, color: overlay.querySelector("#te-color").value } });
    },
    afterClose: () => render(),
  });
}

function openTemplateDialog(existing) {
  const t = existing || { priority: "normal", checklist: [], tagIds: [], teamId: null, requireChecklistBeforeClose: false, active: true };
  const overlay = openDialog(`
    <h2>${existing ? "Ticket-Vorlage bearbeiten" : "Ticket-Vorlage anlegen"}</h2>
    <form id="tpl-form" class="stack">
      ${field(`<label for="tp-name">Name der Vorlage <span aria-hidden="true">*</span></label>`, `<input id="tp-name" required maxlength="120" value="${escapeHtml(t.name || "")}" placeholder="Neuer Mitarbeiter einrichten">`)}
      ${field(`<label for="tp-title">Titel des Tickets <span aria-hidden="true">*</span></label>`, `<input id="tp-title" required maxlength="200" value="${escapeHtml(t.title || "")}" placeholder="Arbeitsplatz einrichten">`)}
      ${field(`<label for="tp-desc">Beschreibung</label>`, `<textarea id="tp-desc" rows="3" maxlength="20000">${escapeHtml(t.description || "")}</textarea>`)}
      ${field(`<label for="tp-prio">Priorität</label>`, `<select id="tp-prio">${meta.priorities.map((p) => `<option value="${p}" ${t.priority === p ? "selected" : ""}>${PRIORITY_LABELS[p]}</option>`).join("")}</select>`)}
      ${field(`<label for="tp-cat">Kategorie</label>`, `<input id="tp-cat" list="tp-cats" maxlength="60" value="${escapeHtml(t.category || "")}"><datalist id="tp-cats">${categoryOptionsHtml()}</datalist>`)}
      ${teamsCache.length ? field(`<label for="tp-team">Team</label>`, `<select id="tp-team" data-search>${teamOptionsHtml(t.teamId || "")}</select>`, `<span class="hint">Neue Tickets aus dieser Vorlage gehen an die Team, wenn beim Anlegen keine andere gewählt wird.</span>`) : ""}
      ${tagsCache.length ? `<fieldset class="field-group"><legend>Tags</legend><div class="chips">${tagsCache.map((x) => `<label class="check"><input type="checkbox" class="tp-tag" value="${x.id}" ${t.tagIds.includes(x.id) ? "checked" : ""}> ${escapeHtml(x.name)}</label>`).join("")}</div></fieldset>` : ""}
      ${taskEditorHtml(t.checklist || [], { id: "tp-tasks", label: "Aufgaben", max: meta.limits.checklistItems })}
      <div class="field">
        <label class="switch-line"><input type="checkbox" role="switch" id="tp-required" ${t.requireChecklistBeforeClose ? "checked" : ""}> Aufgaben müssen vor dem Schließen erledigt sein</label>
        <span class="hint">Beim Lösen oder Schließen kommt eine Rückfrage, solange Aufgaben offen sind; per API und Massenaktion geht es dann gar nicht.</span>
      </div>
      <div class="field">
        <label class="switch-line"><input type="checkbox" role="switch" id="tp-active" ${t.active !== false ? "checked" : ""}> Vorlage ist aktiv</label>
        <span class="hint">Stillgelegte Vorlagen bleiben hier stehen, lassen sich aber nicht mehr auswählen.</span>
      </div>
      <p class="field-error form-error" hidden></p>
      ${existing
        ? `<div class="actions"><span class="autosave-status" id="tp-status" role="status" aria-live="polite"></span><span class="spacer"></span><button type="submit" class="btn btn-primary">Fertig</button></div>`
        : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Vorlage anlegen</button></div>`}
    </form>
  `);
  const readTemplate = () => {
    const team = overlay.querySelector("#tp-team");
    const body = {
      name: overlay.querySelector("#tp-name").value,
      title: overlay.querySelector("#tp-title").value,
      description: overlay.querySelector("#tp-desc").value,
      priority: overlay.querySelector("#tp-prio").value,
      category: overlay.querySelector("#tp-cat").value,
      teamId: team && team.value ? Number(team.value) : null,
      tagIds: [...overlay.querySelectorAll(".tp-tag")].filter((c) => c.checked).map((c) => Number(c.value)),
      checklist: readTaskEditor(overlay.querySelector("#tp-tasks")),
      requireChecklistBeforeClose: overlay.querySelector("#tp-required").checked,
      active: overlay.querySelector("#tp-active").checked,
    };
    return body;
  };
  // Zeilen-Editor (tasks.js): jede Änderung gilt dem Formular wie eine Eingabe (automatisches Speichern).
  wireTaskEditor(overlay.querySelector("#tp-tasks"), { onChange: () => overlay.querySelector("#tpl-form").dispatchEvent(new Event("input", { bubbles: true })) });
  // Bestehende Vorlage: automatisch speichern; eine neue wird erst mit „Vorlage anlegen" erzeugt.
  if (existing) {
    wireAutosaveDialog(overlay, "#tpl-form", {
      validate: () => formValidityMessage(overlay.querySelector("#tpl-form")),
      save: async () => { await saveRecord("/api/templates", existing, readTemplate()); },
      afterClose: () => render(),
    });
    return;
  }
  wireDialogForm(overlay, "#tpl-form", async () => {
    await saveRecord("/api/templates", existing, readTemplate());
    overlay.remove();
    render();
  });
}

function openRecurringDialog(existing) {
  const p = existing || { priority: "normal", interval: "monatlich", dayOfMonth: 1, weekday: 1, checklist: [], tagIds: [], active: true };
  const overlay = openDialog(`
    <h2>${existing ? "Wiederkehrendes Ticket bearbeiten" : "Wiederkehrendes Ticket anlegen"}</h2>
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
        ${field(`<label for="rc-category">Kategorie</label>`, `<input id="rc-category" list="rc-cats" maxlength="60" value="${escapeHtml(p.category || "")}"><datalist id="rc-cats">${categoryOptionsHtml()}</datalist>`)}
        ${field(`<label for="rc-assignee">Zuständig</label>`, `<select id="rc-assignee">${userOptionsHtml(p.assignee || "")}</select>`)}
      </div>
      ${tagsCache.length ? `<fieldset class="field-group"><legend>Tags</legend><div class="chips">${tagsCache.map((x) => `<label class="check-line"><input type="checkbox" class="rc-tag" value="${x.id}" ${(p.tagIds || []).includes(x.id) ? "checked" : ""}> ${escapeHtml(x.name)}</label>`).join("")}</div></fieldset>` : ""}
      ${field(`<label for="rc-check">Checkliste</label>`, `<textarea id="rc-check" rows="4" placeholder="Ein Punkt je Zeile">${escapeHtml((p.checklist || []).join("\n"))}</textarea>`, `<span class="hint">Ein Punkt je Zeile, höchstens ${meta.limits.checklistItems}.</span>`)}
      <label class="check-line"><input type="checkbox" id="rc-active" ${p.active !== false ? "checked" : ""}> Aktiv (erzeugt Tickets)</label>
      ${existing ? `<p class="hint" id="rc-live"${p.active !== false ? "" : " hidden"}>! Der Plan ist aktiv: Änderungen wirken sofort. Ein- oder Ausschalten gilt erst mit „Fertig“.</p>` : ""}
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("rc") : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Wiederkehrendes Ticket anlegen</button></div>`}
    </form>
  `);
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
  const readRecurring = () => {
    const interval = intervalSel.value;
    return {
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
      checklist: overlay.querySelector("#rc-check").value.split("\n").map((x) => x.trim()).filter(Boolean),
      active: overlay.querySelector("#rc-active").checked,
    };
  };
  // Nur ein vollständiger, gültiger Plan wird gespeichert; sonst bleibt die Änderung ausstehend und
  // der Fehler steht im Dialog.
  const recurringProblem = (body) => {
    if (!body.customerId) return "Kunde: erforderlich.";
    if (!body.title.trim()) return "Titel: erforderlich.";
    if (body.checklist.length > meta.limits.checklistItems) return `Checkliste: höchstens ${meta.limits.checklistItems} Punkte.`;
    return "";
  };
  if (existing) {
    // Aktiv-Schalter erst mit „Fertig"; ein aktiver Plan speichert mit 2 s Entprellung.
    const form = overlay.querySelector("#rec-form");
    const held = deferredValues(readRecurring, ["active"]);
    let liveActive = p.active !== false;
    wireAutosaveDialog(overlay, "#rec-form", {
      deferred: "#rc-active",
      delay: () => (liveActive ? 2000 : 1000),
      validate: () => formValidityMessage(form) || recurringProblem(readRecurring()),
      save: async ({ final }) => {
        const body = held.apply(readRecurring(), final);
        await api(`/api/recurring/${existing.id}`, { method: "PUT", body });
        held.commit(body);
        liveActive = body.active;
      },
      afterClose: () => render(),
    });
    return;
  }
  wireDialogForm(overlay, "#rec-form", async () => {
    const body = readRecurring();
    await saveRecord("/api/recurring", null, body);
    overlay.remove();
    render();
  });
}

// --- Regel-Editor (Workflow-Automationen, lib/automations.js) ----------------------------------------
// Eine Ticket-Regel besteht aus Bedingungsgruppen (in einer Gruppe müssen ALLE Bedingungen zutreffen,
// zwischen den Gruppen genügt EINE) und einer Schrittliste, die der Reihe nach läuft. Der Stand lebt
// als `state` im Dialog; die Zeilen werden aus ihm gezeichnet und geben jede Eingabe an ihn zurück.
const AUT_TRIGGER_OPTIONS = [
  ["anlage", "Beim Anlegen (sofort)"],
  ["geaendert", "Bei Änderung durch einen Nutzer (sofort)"],
  ["kunden_kommentar", "Wenn der Kunde antwortet (sofort)"],
  ["zeit", "Zeitgesteuert (jede Minute)"],
  ["inaktiv", "Bei Inaktivität (jede Minute)"],
];
const AUT_TRIGGER_HINTS = {
  anlage: "Läuft, sobald ein Ticket entsteht (intern, Formular, E-Mail, wiederkehrendes Ticket).",
  geaendert: "Läuft nach jeder Änderung eines Nutzers am Ticket (Status, Zuständig, Team, Priorität, Titel …), nie durch eine Regel selbst.",
  kunden_kommentar: "Läuft, wenn der Kunde per E-Mail, Statuslink oder Portal antwortet. „Text“ prüft dann auch diese Antwort.",
  zeit: "Prüft jede Minute alle offenen Tickets — für Bedingungen mit Zeitbezug wie „Status seit x Stunden“ oder „SLA wird knapp“. Je Ticket höchstens einmal.",
  inaktiv: "Prüft jede Minute, an welchen offenen Tickets seit n Tagen nichts passiert ist. Je Ticket höchstens einmal.",
};
const AUT_COND_TYPES = [
  ["customer", "Kunde"], ["contract", "Vertrag"], ["category", "Kategorie"], ["priority", "Priorität"], ["team", "Team"],
  ["source", "Quelle"], ["text", "Betreff/Text enthält"], ["status_since", "Status seit x Stunden"], ["sla", "SLA"], ["time", "Tag/Uhrzeit"],
];
const AUT_STEP_TYPES = [
  ["assignee", "Zuständig setzen"], ["team", "Team setzen"], ["priority", "Priorität setzen"], ["category", "Kategorie setzen"],
  ["tag", "Tag hinzufügen"], ["note", "Interne Notiz schreiben"], ["reply", "Vorlage-Antwort an den Melder"], ["watcher", "Beobachter hinzufügen"],
  ["status", "Status setzen"], ["notify", "Benachrichtigen (Person oder Team)"], ["wait", "Warten, dann weiter wenn Bedingung noch gilt"],
];
const AUT_CONTRACT_KINDS = [["stundenpaket", "Stundenpaket"], ["flatrate", "Flatrate"], ["einzelabrechnung", "Einzelabrechnung"]];
const AUT_SOURCE_LABELS = { ...SOURCE_LABELS, monitoring: "Alarm (Monitoring)" };
const AUT_OUTCOMES = {
  ausgefuehrt: "✓ Ausgeführt", wartet: "⏸ Wartet auf die Wartezeit", fortgesetzt: "✓ Nach Wartezeit fortgesetzt",
  abgebrochen: "– Abgebrochen (Bedingung gilt nicht mehr)", gebremst: "! Gebremst (Rate-Bremse)", fehler: "✕ Fehler",
};
const AUT_WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

function autNewCondition(type) {
  switch (type) {
    case "customer": return { type, customerId: "" };
    case "contract": return { type, mode: "vorhanden", kind: "stundenpaket" };
    case "category": return { type, value: "" };
    case "priority": return { type, value: "hoch" };
    case "team": return { type, teamId: 0 };
    case "source": return { type, value: "email" };
    case "text": return { type, field: "beides", contains: "" };
    case "status_since": return { type, status: "offen", hours: 4 };
    case "sla": return { type, state: "knapp" };
    default: return { type: "time", when: "geschaeftszeit", weekdays: [] };
  }
}
function autNewStep(type) {
  switch (type) {
    case "assignee": return { type, username: "" };
    case "team": return { type, teamId: "" };
    case "priority": return { type, value: "hoch" };
    case "category": return { type, value: "" };
    case "tag": return { type, tagId: "" };
    case "note": return { type, text: "" };
    case "reply": return { type, templateId: "", toCustomer: false };
    case "watcher": return { type, username: "" };
    case "status": return { type, value: "offen" };
    case "notify": return { type, teamId: 0, username: "" };
    default: return { type: "wait", minutes: 30 };
  }
}

// Ein Feld einer Zeile. Die Zeile trägt data-g/data-i (Bedingung) bzw. data-s (Aktion); jedes Feld
// hat ein Etikett mit `for` (kein Feld nur über aria-label).
let autSeq = 0;
function autControl(spec, obj, ctx) {
  const opt = (v, l, sel) => `<option value="${escapeHtml(String(v))}" ${sel ? "selected" : ""}>${escapeHtml(l)}</option>`;
  const id = `auf${++autSeq}`;
  const label = `<label for="${id}">${escapeHtml(spec.label)}</label>`;
  const key = `id="${id}" data-k="${spec.k}"`;
  const val = obj[spec.k];
  let control;
  switch (spec.kind) {
    case "select": control = `<select ${key}>${spec.options.map(([v, l]) => opt(v, l, String(val) === String(v))).join("")}</select>`; break;
    case "customer": control = `<select ${key}>${customerOptionsHtml(val || "", { empty: "— Kunde wählen —" })}</select>`; break;
    case "team": control = `<select ${key}>${teamOptionsHtml(val || "", { empty: spec.empty || "— Team wählen —" })}</select>`; break;
    case "user": control = `<select ${key}>${userOptionsHtml(val || "", { empty: "— Person wählen —" })}</select>`; break;
    case "tag": control = `<select ${key}><option value="">— Tag wählen —</option>${tagsCache.map((t) => opt(t.id, t.name, String(val) === String(t.id))).join("")}</select>`; break;
    case "template": control = `<select ${key}><option value="">— Vorlage wählen —</option>${ctx.templates.map((t) => opt(t.id, t.title, String(val) === String(t.id))).join("")}</select>`; break;
    case "number": control = `<input ${key} type="number" min="${spec.min}" max="${spec.max}" step="1" value="${escapeHtml(String(val ?? ""))}">`; break;
    case "textarea": control = `<textarea ${key} rows="2" maxlength="2000" placeholder="Steht als interne Notiz am Ticket.">${escapeHtml(val || "")}</textarea>`; break;
    case "weekdays":
      return `<fieldset class="field-group"><legend>${escapeHtml(spec.label)}</legend><div class="chips">${AUT_WEEKDAYS.map((d, n) => `<label class="check"><input type="checkbox" data-k="weekday" value="${n + 1}" ${(val || []).includes(n + 1) ? "checked" : ""}> ${d}</label>`).join("")}</div></fieldset>`;
    default: control = `<input ${key} maxlength="${spec.maxlength || 200}" value="${escapeHtml(val || "")}"${spec.list ? ` list="${spec.list}"` : ""}>`;
  }
  return `<div class="field">${label}${control}</div>`;
}

function autFields(scope, obj, ctx) {
  const prios = meta.priorities.map((p) => [p, PRIORITY_LABELS[p]]);
  const statuses = Object.entries(STATUS_LABELS);
  const sources = (meta.sources || Object.keys(AUT_SOURCE_LABELS)).map((s) => [s, AUT_SOURCE_LABELS[s] || s]);
  if (scope === "c") {
    switch (obj.type) {
      case "customer": return [{ k: "customerId", label: "Kunde", kind: "customer" }];
      case "contract": return [{ k: "mode", label: "Vertrag", kind: "select", options: [["vorhanden", "hat einen Vertrag"], ["keiner", "hat keinen Vertrag"], ["art", "hat einen Vertrag der Art …"]] }, ...(obj.mode === "art" ? [{ k: "kind", label: "Vertragsart", kind: "select", options: AUT_CONTRACT_KINDS }] : [])];
      case "category": return [{ k: "value", label: "Kategorie ist", kind: "text", list: "au-cats", maxlength: 60 }];
      case "priority": return [{ k: "value", label: "Priorität ist", kind: "select", options: prios }];
      case "team": return [{ k: "teamId", label: "Team ist", kind: "team", empty: "— ohne Team —" }];
      case "source": return [{ k: "value", label: "Quelle ist", kind: "select", options: sources }];
      case "text": return [{ k: "field", label: "Suchen in", kind: "select", options: [["betreff", "Betreff"], ["text", "Text (und Kundenantwort)"], ["beides", "Betreff oder Text"]] }, { k: "contains", label: "enthält", kind: "text", maxlength: 200 }];
      case "status_since": return [{ k: "status", label: "Status ist", kind: "select", options: statuses }, { k: "hours", label: "seit mindestens (Stunden)", kind: "number", min: 1, max: 8760 }];
      case "sla": return [{ k: "state", label: "SLA", kind: "select", options: [["knapp", "wird knapp (unter 25 % der Zeit)"], ["gerissen", "ist gerissen"]] }];
      default: return [{ k: "when", label: "Zeitpunkt (SLA-Kalender)", kind: "select", options: [["geschaeftszeit", "innerhalb der Geschäftszeit"], ["ausserhalb", "außerhalb der Geschäftszeit"], ["", "egal"]] }, { k: "weekdays", label: "Wochentage", kind: "weekdays" }];
    }
  }
  switch (obj.type) {
    case "assignee": return [{ k: "username", label: "Zuständig", kind: "user" }];
    case "team": return [{ k: "teamId", label: "Team", kind: "team" }];
    case "priority": return [{ k: "value", label: "Priorität", kind: "select", options: prios }];
    case "category": return [{ k: "value", label: "Kategorie", kind: "text", list: "au-cats", maxlength: 60 }];
    case "tag": return [{ k: "tagId", label: "Tag", kind: "tag" }];
    case "note": return [{ k: "text", label: "Interne Notiz", kind: "textarea" }];
    case "reply": return [{ k: "templateId", label: "Antwortvorlage", kind: "template" }];
    case "watcher": return [{ k: "username", label: "Beobachter", kind: "user" }];
    case "status": return [{ k: "value", label: "Status", kind: "select", options: statuses }];
    case "notify": return [{ k: "teamId", label: "Team benachrichtigen", kind: "team", empty: "— stattdessen eine Person —" }, ...(obj.teamId ? [] : [{ k: "username", label: "Person benachrichtigen", kind: "user" }])];
    default: return [{ k: "minutes", label: "Minuten warten", kind: "number", min: 1, max: 10080 }];
  }
}

function autConditionRowHtml(c, g, i, ctx) {
  const tid = `auf${++autSeq}`;
  const typeSel = `<div class="field"><label for="${tid}">Bedingung</label><select id="${tid}" data-k="type">${AUT_COND_TYPES.map(([v, l]) => `<option value="${v}" ${c.type === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>`;
  return `<div class="field-row aut-row" data-g="${g}" data-i="${i}">
    ${typeSel}
    ${autFields("c", c, ctx).map((spec) => autControl(spec, c, ctx)).join("")}
    <div class="field"><label class="check"><input type="checkbox" data-k="not" ${c.not ? "checked" : ""}> nicht (Bedingung umdrehen)</label>
      <button type="button" class="btn btn-ghost btn-sm aut-cond-del" data-g="${g}" data-i="${i}" aria-label="Bedingung ${i + 1} in Gruppe ${g + 1} entfernen">Entfernen</button></div>
  </div>`;
}

function autStepRowHtml(s, i, total, ctx) {
  const tid = `auf${++autSeq}`;
  const typeSel = `<div class="field"><label for="${tid}">Aktion ${i + 1}</label><select id="${tid}" data-k="type">${AUT_STEP_TYPES.map(([v, l]) => `<option value="${v}" ${s.type === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>`;
  const notes = [];
  if (s.type === "reply") {
    notes.push(`<p class="hint">! Geht an den Kunden: die Vorlage wird als öffentliche Antwort ans Ticket geschrieben und per E-Mail an den Melder gesendet (Platzhalter {kunde}, {ticket}, {melder}, {ich} werden ersetzt). Ohne Melder-E-Mail oder E-Mail-Versand wird der Schritt übersprungen.</p>`);
    notes.push(`<label class="check"><input type="checkbox" data-k="toCustomer" ${s.toCustomer ? "checked" : ""}> Ja, diese Antwort geht an den Kunden</label>`);
  }
  if (s.type === "status") notes.push(`<p class="hint">Setzt eine Regel den Status, bekommt der Kunde keine Gelöst-Mail — dafür die Aktion „Vorlage-Antwort“ nutzen.</p>`);
  if (s.type === "wait") notes.push(`<p class="hint">Danach laufen die weiteren Aktionen nur, wenn die Bedingungen der Regel dann noch gelten (sonst Abbruch mit Eintrag im Protokoll).</p>`);
  return `<div class="field-row aut-row" data-s="${i}">
    ${typeSel}
    ${autFields("s", s, ctx).map((spec) => autControl(spec, s, ctx)).join("")}
    <div class="field">
      <span class="btn-row">
        <button type="button" class="btn btn-ghost btn-sm aut-step-up" data-i="${i}" ${i === 0 ? "disabled" : ""} aria-label="Aktion ${i + 1} nach oben">Nach oben</button>
        <button type="button" class="btn btn-ghost btn-sm aut-step-down" data-i="${i}" ${i === total - 1 ? "disabled" : ""} aria-label="Aktion ${i + 1} nach unten">Nach unten</button>
        <button type="button" class="btn btn-ghost btn-sm aut-step-del" data-i="${i}" aria-label="Aktion ${i + 1} entfernen">Entfernen</button>
      </span>
    </div>
    ${notes.join("")}
  </div>`;
}

// Was der Server bekommt: nur ausgefüllte, sauber typisierte Felder.
function autCleanCondition(c) {
  const out = { type: c.type };
  if (c.type === "customer") out.customerId = Number(c.customerId) || 0;
  else if (c.type === "contract") { out.mode = c.mode; if (c.mode === "art") out.kind = c.kind; }
  else if (c.type === "category" || c.type === "priority" || c.type === "source") out.value = c.type === "category" ? String(c.value || "").trim() : c.value;
  else if (c.type === "team") out.teamId = Number(c.teamId) || 0;
  else if (c.type === "text") { out.field = c.field; out.contains = String(c.contains || "").trim(); }
  else if (c.type === "status_since") { out.status = c.status; out.hours = Number(c.hours); }
  else if (c.type === "sla") out.state = c.state;
  else if (c.type === "time") { out.when = c.when || ""; out.weekdays = [...(c.weekdays || [])].sort((a, b) => a - b); }
  if (c.not) out.not = true;
  return out;
}
function autCleanStep(s) {
  const out = { type: s.type };
  if (s.type === "assignee" || s.type === "watcher") out.username = s.username;
  else if (s.type === "team") out.teamId = Number(s.teamId) || 0;
  else if (s.type === "priority" || s.type === "status") out.value = s.value;
  else if (s.type === "category") out.value = String(s.value || "").trim();
  else if (s.type === "tag") out.tagId = Number(s.tagId) || 0;
  else if (s.type === "note") out.text = String(s.text || "").trim();
  else if (s.type === "reply") { out.templateId = Number(s.templateId) || 0; out.toCustomer = !!s.toCustomer; }
  else if (s.type === "notify") { if (Number(s.teamId)) out.teamId = Number(s.teamId); else out.username = s.username; }
  else if (s.type === "wait") out.minutes = Number(s.minutes);
  return out;
}

// Vollständigkeit, wie der Server sie verlangt — ein Zwischenstand mit Lücke wird nicht gespeichert.
function autFlowProblem(state, trigger) {
  const groups = state.groups.filter((g) => g.length);
  for (let g = 0; g < groups.length; g++) {
    for (let i = 0; i < groups[g].length; i++) {
      const c = groups[g][i];
      const at = `Bedingung ${g + 1}.${i + 1}`;
      if (c.type === "customer" && !Number(c.customerId)) return `${at}: Kunde wählen.`;
      if (c.type === "category" && !String(c.value || "").trim()) return `${at}: Kategorie fehlt.`;
      if (c.type === "text" && !String(c.contains || "").trim()) return `${at}: Suchtext fehlt.`;
      if (c.type === "status_since" && !(Number(c.hours) >= 1 && Number(c.hours) <= 8760)) return `${at}: Stunden zwischen 1 und 8760.`;
      if (c.type === "time" && !c.when && !(c.weekdays || []).length) return `${at}: Geschäftszeit oder Wochentage wählen.`;
    }
  }
  for (let i = 0; i < state.steps.length; i++) {
    const s = state.steps[i];
    const at = `Aktion ${i + 1}`;
    if ((s.type === "assignee" || s.type === "watcher") && !s.username) return `${at}: Person wählen.`;
    if (s.type === "team" && !Number(s.teamId)) return `${at}: Team wählen.`;
    if (s.type === "category" && !String(s.value || "").trim()) return `${at}: Kategorie fehlt.`;
    if (s.type === "tag" && !Number(s.tagId)) return `${at}: Tag wählen.`;
    if (s.type === "note" && !String(s.text || "").trim()) return `${at}: Text der Notiz fehlt.`;
    if (s.type === "reply" && !Number(s.templateId)) return `${at}: Antwortvorlage wählen.`;
    if (s.type === "reply" && !s.toCustomer) return `${at}: „Geht an den Kunden“ bitte ausdrücklich bestätigen.`;
    if (s.type === "notify" && !Number(s.teamId) && !s.username) return `${at}: Person oder Team wählen.`;
    if (s.type === "wait" && !(Number(s.minutes) >= 1 && Number(s.minutes) <= 10080)) return `${at}: Wartezeit zwischen 1 und 10080 Minuten.`;
  }
  if (!state.steps.some((s) => s.type !== "wait")) return "Mindestens eine Aktion angeben.";
  if (state.steps[state.steps.length - 1].type === "wait") return "Nach der Wartezeit muss noch eine Aktion folgen.";
  return "";
}

function autProbeHtml(r) {
  const yes = (ok) => (ok ? '<span class="st-text st-ok">✓</span>' : '<span class="st-text st-crit">✕</span>');
  const effects = { wirkt: '<span class="st-text st-ok">✓ würde ausgeführt:</span>', ohne_wirkung: '<span class="st-text st-none">– ohne Wirkung (schon so):</span>', wartet: '<span class="st-text st-warn">⏸ wartet:</span>', spaeter: '<span class="st-text st-none">… danach, falls die Bedingung noch gilt:</span>', uebersprungen: '<span class="st-text st-warn">! übersprungen:</span>' };
  const conds = r.groups.length === 0 && !r.daysCheck
    ? `<p class="muted">Keine Bedingung — die Regel gilt für jedes Ticket.</p>`
    : `${r.groups.map((g, gi) => `<div class="stack"><strong>${g.ok ? "✓" : "✕"} Gruppe ${gi + 1}: ${g.ok ? "alle Bedingungen treffen zu" : "nicht alle Bedingungen treffen zu"}</strong><ul>${g.conditions.map((c) => `<li>${yes(c.ok)} ${escapeHtml(c.text)}</li>`).join("")}</ul></div>`).join(r.groups.length > 1 ? '<p class="hint">ODER</p>' : "")}
       ${r.daysCheck ? `<p>${yes(r.daysCheck.ok)} Seit ${r.daysCheck.days} Tag(en) unverändert</p>` : ""}`;
  return `
    <p><strong>${escapeHtml(r.ticket.label)}</strong> ${escapeHtml(r.ticket.title)} — Auslöser „${escapeHtml(r.triggerLabel)}“</p>
    <p><strong>${r.matched ? '<span class="st-text st-ok">✓ Die Regel würde greifen.</span>' : '<span class="st-text st-crit">✕ Die Regel würde nicht greifen.</span>'}</strong>${r.alreadyRan ? " Sie ist an diesem Ticket aber schon gelaufen („höchstens einmal je Ticket“)." : ""}</p>
    ${conds}
    ${r.matched ? `<p><strong>Aktionen</strong></p><ol>${r.steps.map((s) => `<li>${effects[s.effect] || ""} ${escapeHtml(s.text)}${s.note ? ` — ${escapeHtml(s.note)}` : ""}</li>`).join("")}</ol>` : ""}
    <p class="hint">Probelauf: es wurde nichts geändert.</p>`;
}

function autLogHtml(data) {
  if (!data.log.length) return `<p class="muted">Noch keine Ausführung.${data.pending ? ` ${data.pending} Schritt(e) warten auf ihre Wartezeit.` : ""}</p>`;
  return `${data.pending ? `<p class="muted">${data.pending} Schritt(e) warten auf ihre Wartezeit.</p>` : ""}
    <div class="table-wrap"><table class="data-table"><caption class="sr-only">Protokoll der Regel</caption>
      <thead><tr><th scope="col">Zeit</th><th scope="col">Ticket</th><th scope="col">Ergebnis</th><th scope="col">Was</th></tr></thead>
      <tbody>${data.log.map((l) => `<tr>
        <td>${escapeHtml(fmtDate(l.at))}</td>
        <td>${l.ticketId && l.ticketLabel ? `<a class="row-link" href="#/tickets/${l.ticketId}">${escapeHtml(l.ticketLabel)}</a>` : "—"}${l.ticketTitle ? `<br><span class="muted text-xs">${escapeHtml(l.ticketTitle)}</span>` : ""}</td>
        <td>${escapeHtml(AUT_OUTCOMES[l.outcome] || l.outcome)}</td>
        <td>${l.details.map((d) => escapeHtml(d)).join("<br>")}</td>
      </tr>`).join("")}</tbody>
    </table></div>`;
}

async function openAutomationDialog(existing) {
  // RMM-Regeln haben eine eigene, einfache Maske (public/rmm-rules.js).
  if (existing && isRmmTrigger(existing.trigger)) return openRmmRuleDialog(existing);
  const templates = (await loadTextTemplates().catch(() => [])).filter((t) => t.kind === "reply" && t.scope === "team");
  await Promise.all([loadTeams().catch(() => []), loadTags().catch(() => [])]);
  const ctx = { templates };
  const a = existing || { trigger: "anlage", active: true };
  const flow = existing && existing.flow ? existing.flow : { groups: [], steps: [], once: false };
  const state = {
    groups: (flow.groups || []).map((g) => g.map((c) => ({ ...autNewCondition(c.type), ...c }))),
    steps: (flow.steps || []).map((s) => ({ ...autNewStep(s.type), ...s })),
    once: !!flow.once,
  };
  if (!state.groups.length) state.groups = [[]];
  if (!state.steps.length) state.steps = [autNewStep("note")];
  const days = flow.days || 7;
  const overlay = openDialog(`
    <h2>${existing ? "Regel bearbeiten" : "Regel anlegen"}</h2>
    <form id="aut-form" class="stack" novalidate data-search-selects>
      ${field(`<label for="au-name">Name <span aria-hidden="true">*</span></label>`, `<input id="au-name" required maxlength="120" value="${escapeHtml(a.name || "")}" placeholder="Kritische Störungen sofort zuweisen">`)}
      <fieldset class="field-group">
        <legend>Auslöser</legend>
        <div class="field-row">
          ${field(`<label for="au-trigger">Wann</label>`, `<select id="au-trigger"><optgroup label="Tickets">${AUT_TRIGGER_OPTIONS.map(([t, l]) => `<option value="${t}" ${a.trigger === t ? "selected" : ""}>${l}</option>`).join("")}</optgroup><optgroup label="Geräte (RMM)">${RMM_TRIGGERS.map((t) => `<option value="${t}">${escapeHtml(RMM_TRIGGER_LABELS[t])}</option>`).join("")}</optgroup></select>`)}
          <div class="field" id="au-days-field">
            <label for="au-days">Unverändert seit (Tagen) <span aria-hidden="true">*</span></label>
            <input id="au-days" type="number" min="1" max="365" step="1" value="${days}">
          </div>
        </div>
        <p class="hint" id="au-trigger-hint"></p>
        <label class="check"><input type="checkbox" id="au-once" ${state.once ? "checked" : ""}> Höchstens einmal je Ticket</label>
      </fieldset>
      <fieldset class="field-group">
        <legend>Bedingungen (keine Bedingung = gilt für jedes Ticket)</legend>
        <p class="hint">In einer Gruppe müssen alle Bedingungen zutreffen (UND). Es genügt, wenn eine der Gruppen zutrifft (ODER).</p>
        <datalist id="au-cats">${categoryOptionsHtml()}</datalist>
        <div id="au-groups" class="stack"></div>
        <div class="toolbar"><button type="button" class="btn btn-ghost btn-sm" id="au-group-add">${PLUS_ICON} Weitere Gruppe (ODER)</button></div>
      </fieldset>
      <fieldset class="field-group">
        <legend>Aktionen (der Reihe nach, mindestens eine)</legend>
        <div id="au-steps" class="stack"></div>
        <div class="toolbar"><button type="button" class="btn btn-ghost btn-sm" id="au-step-add">${PLUS_ICON} Aktion hinzufügen</button></div>
      </fieldset>
      <input type="hidden" id="au-struct" value="">
      <fieldset class="field-group" id="au-probe-box">
        <legend>Regel probieren</legend>
        <p class="hint">Prüft die Regel, wie sie hier steht, gegen ein Ticket und zeigt, welche Bedingungen zutreffen und was passieren würde. Es wird nichts geändert.</p>
        <div class="field-row">
          ${field(`<label for="au-probe-ticket">Ticketnummer</label>`, `<input id="au-probe-ticket" inputmode="numeric" maxlength="20" placeholder="z. B. T-1001">`)}
          <div class="field"><label class="sr-only" for="au-probe-go">Probelauf starten</label><button type="button" class="btn btn-ghost" id="au-probe-go">Probelauf</button></div>
        </div>
        <div id="au-probe-out" role="status" aria-live="polite"></div>
      </fieldset>
      ${existing ? `<fieldset class="field-group"><legend>Protokoll (letzte Ausführungen)</legend><div id="au-log"><p class="muted">${stackText.LOADING}</p></div></fieldset>` : ""}
      <label class="switch-line"><input type="checkbox" role="switch" id="au-active" ${existing && a.active !== false ? "checked" : ""}> Aktiv</label>
      ${existing ? "" : '<p class="hint">Neue Regeln starten ausgeschaltet: erst mit „Regel probieren“ prüfen, dann bewusst einschalten.</p>'}
      ${existing ? `<p class="hint" id="au-live"${a.active !== false ? "" : " hidden"}>! Die Regel ist aktiv: Änderungen an Auslöser, Bedingungen und Aktionen werden erst mit „Fertig“ gespeichert (der Name sofort), sonst würde sie schon mit jedem Zwischenstand auf alle Tickets wirken.</p>` : ""}
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("au") : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Regel anlegen</button></div>`}
    </form>
  `);
  const $ = (sel) => overlay.querySelector(sel);
  const triggerSel = $("#au-trigger");
  const struct = $("#au-struct");
  // Eine Änderung am Aufbau (Zeile dazu/weg) geht als Eingabe-Ereignis am versteckten Feld durch den
  // Autosave: bei einer AKTIVEN Regel wird es zurückgehalten (erst „Fertig“), sonst gespeichert.
  const touched = () => struct.dispatchEvent(new Event("input", { bubbles: true }));
  const draw = () => {
    $("#au-groups").innerHTML = state.groups.map((g, gi) => `
      ${gi > 0 ? '<p class="hint aut-or">ODER</p>' : ""}
      <fieldset class="field-group aut-group" data-g="${gi}">
        <legend>Gruppe ${gi + 1}${state.groups.length > 1 ? ` — alle folgenden müssen zutreffen` : ""}</legend>
        ${g.length ? g.map((c, i) => autConditionRowHtml(c, gi, i, ctx)).join("") : '<p class="muted">Keine Bedingung — trifft jedes Ticket.</p>'}
        <div class="toolbar">
          <button type="button" class="btn btn-ghost btn-sm aut-cond-add" data-g="${gi}">${PLUS_ICON} Bedingung hinzufügen</button>
          ${state.groups.length > 1 ? `<button type="button" class="btn btn-ghost btn-sm aut-group-del" data-g="${gi}">Gruppe ${gi + 1} entfernen</button>` : ""}
        </div>
      </fieldset>`).join("");
    $("#au-steps").innerHTML = state.steps.map((s, i) => autStepRowHtml(s, i, state.steps.length, ctx)).join("");
  };
  const syncTrigger = () => {
    const trigger = triggerSel.value;
    if (isRmmTrigger(trigger)) {
      const name = $("#au-name").value;
      // Eine bestehende Regel wird zur RMM-Regel (gleiche Kennung, Bedingungen und Aktionen neu);
      // gespeichert wird das mit „Fertig". Die halb getippten Werte dieser Maske gehen nicht mit.
      if (overlay.forceRemove) overlay.forceRemove(); else overlay.remove();
      if (existing) openRmmRuleDialog({ ...existing, name, trigger, conditions: {}, actions: {} }, { name, trigger, converted: true, original: existing });
      else openRmmRuleDialog(null, { name, trigger });
      return;
    }
    $("#au-days-field").hidden = trigger !== "inaktiv";
    $("#au-trigger-hint").textContent = AUT_TRIGGER_HINTS[trigger] || "";
    const timed = trigger === "inaktiv" || trigger === "zeit";
    const once = $("#au-once");
    if (timed) { once.checked = true; state.once = true; }
    once.disabled = timed;
  };
  triggerSel.addEventListener("change", syncTrigger);

  // Eingaben einer Zeile → Stand. Ein Wechsel der Art ersetzt die Zeile durch eine frische.
  const applyInput = (row, el) => {
    const k = el.dataset.k;
    if (!k) return false;
    const target = row.dataset.s != null ? state.steps[Number(row.dataset.s)] : state.groups[Number(row.dataset.g)][Number(row.dataset.i)];
    if (!target) return false;
    if (k === "type") {
      const fresh = row.dataset.s != null ? autNewStep(el.value) : autNewCondition(el.value);
      if (row.dataset.s != null) state.steps[Number(row.dataset.s)] = fresh; else state.groups[Number(row.dataset.g)][Number(row.dataset.i)] = fresh;
      return true; // neu zeichnen
    }
    if (k === "weekday") {
      const set = new Set(target.weekdays || []);
      if (el.checked) set.add(Number(el.value)); else set.delete(Number(el.value));
      target.weekdays = [...set].sort((x, y) => x - y);
      return false;
    }
    if (el.type === "checkbox") target[k] = el.checked;
    else target[k] = el.value;
    // Vertragsart erscheint erst bei „Art“, „Person“ erst ohne Gruppe: dann neu zeichnen.
    return (k === "mode" && target.type === "contract") || (k === "teamId" && target.type === "notify");
  };
  const onRowEvent = (ev) => {
    const row = ev.target.closest && ev.target.closest(".aut-row");
    if (!row || !ev.target.dataset || !ev.target.dataset.k) return;
    if (ev.type === "input" && ev.target.tagName === "SELECT") return; // select meldet sich über „change“
    if (ev.type === "input" && ev.target.type === "checkbox") return;
    const redraw = applyInput(row, ev.target);
    if (redraw) {
      const focusKey = ev.target.dataset.k;
      draw();
      const again = row.dataset.s != null ? $(`#au-steps [data-s="${row.dataset.s}"]`) : $(`#au-groups [data-g="${row.dataset.g}"][data-i="${row.dataset.i}"]`);
      const next = again && (again.querySelector(`[data-k="${focusKey}"]`) || again.querySelector("select"));
      if (next) next.focus();
    }
  };
  $("#au-groups").addEventListener("input", onRowEvent);
  $("#au-groups").addEventListener("change", onRowEvent);
  $("#au-steps").addEventListener("input", onRowEvent);
  $("#au-steps").addEventListener("change", onRowEvent);
  $("#au-once").addEventListener("change", () => { state.once = $("#au-once").checked; });
  const restructure = (fn) => { fn(); draw(); touched(); };
  overlay.addEventListener("click", (ev) => {
    const btn = ev.target.closest && ev.target.closest("button");
    if (!btn) return;
    const g = Number(btn.dataset.g);
    const i = Number(btn.dataset.i);
    if (btn.classList.contains("aut-cond-add")) restructure(() => state.groups[g].push(autNewCondition("priority")));
    else if (btn.classList.contains("aut-cond-del")) restructure(() => state.groups[g].splice(i, 1));
    else if (btn.classList.contains("aut-group-del")) restructure(() => state.groups.splice(g, 1));
    else if (btn.id === "au-group-add") restructure(() => state.groups.push([autNewCondition("priority")]));
    else if (btn.id === "au-step-add") restructure(() => state.steps.push(autNewStep("note")));
    else if (btn.classList.contains("aut-step-del")) restructure(() => state.steps.splice(i, 1));
    else if (btn.classList.contains("aut-step-up") && i > 0) restructure(() => { [state.steps[i - 1], state.steps[i]] = [state.steps[i], state.steps[i - 1]]; });
    else if (btn.classList.contains("aut-step-down") && i < state.steps.length - 1) restructure(() => { [state.steps[i + 1], state.steps[i]] = [state.steps[i], state.steps[i + 1]]; });
  });

  const readAutomation = () => {
    const trigger = triggerSel.value;
    const conditions = { v: 2, groups: state.groups.filter((g) => g.length).map((g) => g.map(autCleanCondition)), once: state.once };
    if (trigger === "inaktiv") conditions.days = Number($("#au-days").value);
    return { name: $("#au-name").value, trigger, conditions, actions: { v: 2, steps: state.steps.map(autCleanStep) }, active: $("#au-active").checked };
  };
  // Eine Regel wird nur vollständig gespeichert: Name da, „Unverändert seit" bei Inaktivität gültig,
  // jede Zeile ausgefüllt, mindestens eine Aktion.
  const automationProblem = (body) => {
    if (!body.name.trim()) return "Name: erforderlich.";
    if (body.trigger === "inaktiv" && !(Number(body.conditions.days) >= 1 && Number(body.conditions.days) <= 365)) return "Unverändert seit: Tage zwischen 1 und 365.";
    return autFlowProblem(state, body.trigger);
  };

  // Probelauf: der Entwurf geht direkt mit, gespeichert wird nichts. Eingaben hier lösen kein Autosave aus.
  $("#au-probe-box").addEventListener("input", (ev) => ev.stopPropagation());
  $("#au-probe-box").addEventListener("change", (ev) => ev.stopPropagation());
  const runProbe = async () => {
    const out = $("#au-probe-out");
    const number = $("#au-probe-ticket").value.trim();
    if (!number) { out.innerHTML = '<p class="st-text st-crit">! Bitte eine Ticketnummer angeben.</p>'; return; }
    const problem = automationProblem(readAutomation());
    if (problem) { out.innerHTML = `<p class="st-text st-crit">! Die Regel ist noch nicht vollständig: ${escapeHtml(problem)}</p>`; return; }
    out.innerHTML = '<p class="muted">Läuft …</p>';
    try {
      const r = await api("/api/automations/probe", { method: "POST", body: { ticket: number, rule: readAutomation(), id: existing ? existing.id : undefined } });
      out.innerHTML = autProbeHtml(r);
    } catch (err) {
      out.innerHTML = `<p class="st-text st-crit">! ${escapeHtml(err.message)}</p>`;
    }
  };
  $("#au-probe-go").addEventListener("click", runProbe);
  $("#au-probe-ticket").addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); ev.stopPropagation(); runProbe(); } });
  if (existing) {
    api(`/api/automations/${existing.id}/log?limit=20`)
      .then((data) => { $("#au-log").innerHTML = autLogHtml(data); })
      .catch((err) => { $("#au-log").innerHTML = `<p class="st-text st-crit">! Protokoll nicht geladen: ${escapeHtml(err.message)}</p>`; });
  }

  draw();
  syncTrigger();
  // Eine Fehlermeldung gilt nur für den Stand, in dem sie entstand: jede Änderung im Formular (etwa ein
  // Wechsel der Aktion) räumt sie weg (Welle 3b, B5).
  const clearFormError = () => stackDialog.clearFieldError(overlay);
  $("#aut-form").addEventListener("input", clearFormError);
  $("#aut-form").addEventListener("change", clearFormError);
  if (existing) {
    const form = $("#aut-form");
    // Eine AKTIVE Regel wirkt mit jeder Änderung von Auslöser, Bedingungen oder Aktionen sofort (und
    // vergisst dabei, was sie schon angewandt hat): dann nur der Name von selbst, der Rest erst mit
    // „Fertig“. Eine ausgeschaltete Regel speichert alles selbst, nur der Aktiv-Schalter wartet.
    const RULE_KEYS = ["trigger", "conditions", "actions", "active"];
    const held = deferredValues(null, RULE_KEYS, { trigger: existing.trigger, conditions: existing.conditions || {}, actions: existing.actions || {}, active: existing.active !== false });
    let liveActive = a.active !== false;
    wireAutosaveDialog(overlay, "#aut-form", {
      deferred: () => (liveActive ? "input:not(#au-name), select, textarea" : "#au-active"),
      delay: () => (liveActive ? 2000 : 1000),
      validate: ({ final }) => {
        if (!final && liveActive) return $("#au-name").value.trim() ? "" : "Name: erforderlich.";
        return formValidityMessage(form) || automationProblem(readAutomation());
      },
      save: async ({ final }) => {
        const body = held.apply(readAutomation(), final, liveActive ? RULE_KEYS : ["active"]);
        await api(`/api/automations/${existing.id}`, { method: "PUT", body, headers: final ? undefined : { "X-Autosave": "1" } });
        held.commit(body);
        liveActive = body.active;
      },
      afterClose: () => render(),
    });
    return undefined;
  }
  wireDialogForm(overlay, "#aut-form", async () => {
    const body = readAutomation();
    const problem = automationProblem(body);
    if (problem) throw new Error(problem);
    await saveRecord("/api/automations", null, body);
    overlay.remove();
    render();
  });
  return undefined;
}

// --- Benachrichtigungen ----------------------------------------------------------------------------
// Die frühere zweite Glocke im Kopf (#notif-btn/.notif-dropdown, refreshNotifications/
// wireNotifications) ist entfernt (Re-Audit R4, D1) — /api/notifications und die notifications-
// Tabelle bleiben im Backend bestehen (tickets/lib/notify.js), Zuweisung/Kundenantwort/Kommentar
// laufen aber zusätzlich über /api/internal/notify (settings, In-App-Kanal) in den Posteingang der
// Shell-Glocke, die jetzt der einzige Weg ist, auf dem tickets Beobachter im Kopf erreicht.

// --- Boot ---------------------------------------------------------------------------------------
// Freigabeliste für das Assistenten-Widget: nur diese drei Aufrufe darf eine Bestätigungskarte
// überhaupt anbieten. Die feste Aktionstabelle im Server bleibt die erste Instanz, das hier ist
// die zweite auf dem Rechner des Nutzers (siehe shared/assistant-widget.js).
window.opsAssistantAllowedActions = [
  { method: "POST", pattern: /^\/api\/tickets$/ },
  { method: "PATCH", pattern: /^\/api\/tickets\/\d+$/ },
  { method: "POST", pattern: /^\/api\/tickets\/\d+\/time$/ },
];
// Der Assistent bekommt mit, welches Ticket gerade offen ist — die Kennung für den Server, die Nummer
// („T-1021“) für die Beispiele im Widget (Platzhalter {ticket}, shared/assistant-widget.js).
// assistantTicket steht oben bei activeTicketId (renderTicketDetail setzt es, auch vor dieser Zeile).
window.opsAssistantContext = () => {
  if (!activeTicketId) return undefined;
  const label = assistantTicket && String(assistantTicket.id) === String(activeTicketId) ? assistantTicket.label : undefined;
  return label ? { ticketId: activeTicketId, ticket: label } : { ticketId: activeTicketId };
};

// Wird erfüllt, sobald /api/me und /api/meta geladen sind (Rechte): public/work-shell-ui.js baut die Seitenleiste
// erst dann auf.
let resolveAppReady = () => {};
const appReady = new Promise((resolve) => { resolveAppReady = resolve; });
// Wird erfüllt, sobald der Kundenkontext feststeht: die Zahlen der Seitenleiste zählen erst dann — vorher zeigten sie kurz
// alle Kunden und sprangen danach auf die des gewählten (9 → 5), mit drei Abfragen in zwei Sekunden. Dazu gehören zwei
// Dinge: render() hat ?customer= aus der Adresse aufgelöst, und die Shell hat ihren Kunden gemeldet (sie holt ihn aus
// /api/console/nav und meldet danach stack:customer, dann stack:shell-api; war er schon im Sitzungsspeicher oder in der
// Adresse, steht er beim Laden da). Ein Zeitgeber ist das Sicherheitsnetz, wenn die Shell nie antwortet.
let resolveCustomerContext = () => {};
const customerContextReady = new Promise((resolve) => { resolveCustomerContext = resolve; });
let renderResolvedCustomer = false;
let shellCustomerSettled = !window.stackShell || !!window.stackShell.customer || window.stackShell.apiAvailable === true;
// Dasselbe als Versprechen: render() wartet beim Erstladen darauf (Liste, Board, Planung, Verträge), damit die Liste nicht
// erst ohne und dann mit dem Kunden der Shell geladen wird (zwei Abrufe, kurz zehn statt sechs Zeilen).
let resolveShellSettled = () => {};
const shellCustomerPromise = new Promise((resolve) => { resolveShellSettled = resolve; });
let customerHandling = Promise.resolve();
function settleCustomerContext() {
  if (renderResolvedCustomer && shellCustomerSettled) resolveCustomerContext();
}
function markShellCustomerSettled() {
  shellCustomerSettled = true;
  resolveShellSettled();
  settleCustomerContext();
}
if (shellCustomerSettled) resolveShellSettled();
document.addEventListener("stack:shell-api", () => { customerHandling.then(markShellCustomerSettled); });
setTimeout(markShellCustomerSettled, 3000);
setTimeout(() => resolveCustomerContext(), 3000);

(async function init() {
  window.addEventListener("hashchange", render);
  try {
    const [m, mt] = await Promise.all([api("/api/me"), api("/api/meta")]);
    me = m;
    meta = { ...meta, ...mt };
    if (["stammdaten.verwalten", "wartungsplaene.verwalten", "automatisierungen.verwalten", "einstellungen.verwalten"].some(can)) document.getElementById("admin-link")?.classList.remove("hidden");
  } catch {}
  resolveAppReady();
  // Die App-Shell meldet einen Kundenwechsel. Die Ticketliste zieht dann mit; steht schon derselbe
  // Kunde im Filter, passiert nichts (kein unnötiges Neuladen).
  document.addEventListener("stack:customer", (ev) => { customerHandling = onShellCustomer(ev); });
  async function onShellCustomer(ev) {
    const localId = await resolveCustomerParam(ev.detail && ev.detail.id);
    const changedContext = String(contextCustomerId || "") !== String(localId || "");
    contextCustomerId = localId ? String(localId) : "";
    // Erstladen: render() wartet auf die Shell (shellCustomerPromise) und wendet danach die Adresse an — hier nur den
    // Kunden merken. Würde der Filter hier neu gebaut und die Liste gleich geladen, gingen die Adressfilter (Ansicht,
    // Heute erfasst, Nicht zugewiesen …) verloren: die Liste zeigte alle Tickets, Kopf und Leiste nannten die Ansicht.
    if (!shellCustomerSettled) {
      ticketFilter = { ...ticketFilter, customerId: localId };
      contractFilter = { customerId: localId };
      return;
    }
    const listCustomerChanged = String(ticketFilter.customerId || "") !== String(localId || "");
    if (listCustomerChanged) {
      // Fix-Runde 1, M-8: listPrefsOf() kennt „sla“ nicht (kein LIST_PREF_FIELD) — ohne die Ausnahme verschwände z. B. der
      // Filter aus „#/tickets?umfang=alle&sla=gerissen“ bei einer Kundenwahl oben in der Leiste.
      ticketFilter = { ...EMPTY_FILTER, ...listPrefsOf(ticketFilter), sla: ticketFilter.sla, customerId: localId };
      contractFilter = { customerId: localId };
    }
    // Liste, Board und Planung laden über render() neu: es wendet die Adresse (Ansicht, SLA, Heute erfasst, Person …) auf
    // den neuen Kunden an, statt die Liste mit einem leeren Filter zu laden.
    const onListView = !activeTicketId && (activeTab === "board" || activeTab === "planung" ? changedContext : activeTab === "tickets" && listCustomerChanged);
    if (onListView) render();
    else if (listCustomerChanged && activeTab === "contracts") renderContracts();
  }
  // Umbenannte oder gelöschte Ansicht: Kopf von Liste/Board/Planung trägt sonst den alten Namen
  // (Review 2026-10-01, Befund 3). setModuleHeader liest Adresse und Ansichten neu.
  document.addEventListener("tickets:views-changed", () => {
    if (DAILY_TABS.includes(activeTab) && !activeTicketId) setModuleHeader();
  });
  wireTimerBar();
  view.addEventListener("click", onActivityRowAction);
  view.addEventListener("click", onMaterialRowAction);
  wireInlineEditing();
  // Den beim Laden schon gewählten Kunden der Shell übernehmen — das Ereignis stack:customer kommt
  // nur bei einem Wechsel.
  const shellCustomer = window.stackShell && window.stackShell.customer;
  if (shellCustomer && shellCustomer.id) {
    try {
      const localId = await resolveCustomerParam(shellCustomer.id);
      if (localId) {
        contextCustomerId = String(localId);
        // Auch die Liste (Umbau Arbeitsansichten 2026-09-30): die Zahlen der Seitenleiste zählen mit
        // diesem Kunden — ohne ihn zeigte die Liste beim ersten Laden alle Kunden (Zahl ≠ Liste).
        if (!ticketFilter.customerId) ticketFilter = { ...ticketFilter, customerId: contextCustomerId };
      }
    } catch { /* ohne Kundenkontext weiter */ }
  }
  // Start = Liste, Vorgabe „mir" (Navigation Welle 3, Spec Abschnitt Tickets).
  if (!location.hash) history.replaceState(null, "", "#/tickets?umfang=mir");
  render();
})();
