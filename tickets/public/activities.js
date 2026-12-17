// Tätigkeiten (Spec 2026-09-22-uebersicht-design.md, Abschnitt 2): Zeitarten, Dauer-Eingabe,
// „Betrifft"-Auswahl, Schnellformular, Tätigkeitsdialog, Tabelle mit Summenzeile und die
// Stammdatenseite „Zeitarten". Wird VOR app.js geladen und definiert nur Funktionen; die
// Hilfsfunktionen aus app.js (api, escapeHtml, openDialog, field, …) werden erst beim Aufruf
// gebraucht, dann sind sie da.
//
// Keine Inline-Skripte, keine Emojis; der Zustand einer Zeitart steht immer als Kürzel und Wort
// daneben, die Farbe ist nur Verstärkung.

/* eslint-disable no-unused-vars */

let activityTypesCache = [];
let activityTypesLoaded = false;

async function loadActivityTypes({ force = false, contractId = null } = {}) {
  if (activityTypesLoaded && !force && !contractId) return { types: activityTypesCache, default: null };
  const data = await api(`/api/activity-types${contractId ? `?contractId=${encodeURIComponent(contractId)}` : ""}`);
  activityTypesCache = data.activityTypes || [];
  activityTypesLoaded = true;
  return { types: activityTypesCache, default: data.default || null };
}

function activityType(code) {
  return activityTypesCache.find((t) => t.code === code) || null;
}

// „AZ0 – Normale Arbeit" → „Normale Arbeit": das Kürzel steht schon in der Pille davor.
function activityWord(code, label) {
  const text = String(label || code || "");
  const prefix = new RegExp(`^${String(code || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[–-]\\s*`);
  return text.replace(prefix, "") || text;
}

// Kürzel als Pille plus Wort. Farbe: gepflegte Farbe, sonst blau (abrechenbar) / grau (nicht).
function activityPillHtml(code, { label = null, withWord = true } = {}) {
  const t = activityType(code);
  const color = (t && t.color) || (t && !t.billable ? "grau" : "blau");
  const word = activityWord(code, label || (t ? t.label : code));
  return `<span class="act-type"><span class="badge act-pill tag-${escapeHtml(color)}">${escapeHtml(code)}</span>${withWord ? `<span class="act-word">${escapeHtml(word)}</span>` : ""}</span>`;
}

// Abrechnungsart in der Auswahl: der volle Name aus den Stammdaten („AZBeratung – Beratungen",
// „MSP Level 1"), seit 2026-09-29 ohne vorangestelltes Kürzel — die Kürzel sind kurze Schlüssel,
// die Namen sind das, was man kennt. Reisezeit (RZ) hat einen eigenen Dialog und steht hier nur,
// wenn sie an der Tätigkeit schon gewählt ist.
const OWN_DIALOG_TYPES = ["RZ"];
function activityOptionsHtml(selected, { includeInactive = false } = {}) {
  return activityTypesCache
    .filter((t) => t.code === selected || ((t.active || includeInactive) && !OWN_DIALOG_TYPES.includes(t.code)))
    .map((t) => `<option value="${escapeHtml(t.code)}" ${t.code === selected ? "selected" : ""}>${escapeHtml(t.label || t.code)}${t.billable ? "" : " (ohne Berechnung)"}${t.active ? "" : " – inaktiv"}</option>`)
    .join("");
}

// --- Dauer ---------------------------------------------------------------------------------------
// 90 → „1:30". Tabellen und Summen zeigen Stunden:Minuten wie auf einem Stundenzettel.
function fmtHm(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

// Eingabe der Dauer: „30" (Minuten), „1:30", „1,5" oder „1.5" (Stunden), „1h", „1h30", „45m",
// „1 h 15 min". Liefert ganze Minuten oder null.
function parseDuration(input) {
  const s = String(input || "").trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return null;
  let m;
  if ((m = /^(\d{1,2}):([0-5]\d)$/.exec(s))) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = /^(\d+)$/.exec(s))) return Number(m[1]);
  if ((m = /^(\d+)[.,](\d+)h?$/.exec(s))) return Math.round(Number(`${m[1]}.${m[2]}`) * 60);
  if ((m = /^(\d+)h(?:(\d+)(?:m|min)?)?$/.exec(s))) return Number(m[1]) * 60 + (m[2] ? Number(m[2]) : 0);
  if ((m = /^(\d+)(?:m|min)$/.exec(s))) return Number(m[1]);
  return null;
}

// Minuten zwischen zwei Uhrzeiten „HH:MM" oder null.
function clockSpan(from, to) {
  const re = /^([01]\d|2[0-3]):([0-5]\d)$/;
  const a = re.exec(from || "");
  const b = re.exec(to || "");
  if (!a || !b) return null;
  const span = Number(b[1]) * 60 + Number(b[2]) - (Number(a[1]) * 60 + Number(a[2]));
  return span > 0 ? span : null;
}

// Unterkategorie einer Tätigkeit (Spalte location) — für jede Abrechnungsart dieselben vier. Die
// Liste liefert /api/meta (lib/activity-types.js SUBCATEGORIES); das hier ist nur die Rückfallebene.
const SUBCATEGORY_FALLBACK = [
  { value: "remote", label: "Fernwartung" },
  { value: "vor_ort", label: "Vor-Ort-Service" },
  { value: "vor_ort_ohne_fahrzeit", label: "Vor-Ort-Service ohne Fahrzeit" },
  { value: "werkstatt", label: "Werkstatt-Service" },
];
function subcategories() {
  return (typeof meta !== "undefined" && meta && Array.isArray(meta.subcategories) && meta.subcategories.length) ? meta.subcategories : SUBCATEGORY_FALLBACK;
}
// Wort zur Unterkategorie — auch in app.js (Leistungsnachweis).
function locationLabel(value) {
  const c = subcategories().find((x) => x.value === value);
  return c ? c.label : value || "";
}

function subcategoryFieldHtml(prefix, value = "remote") {
  const current = value || "remote";
  return field(`<label for="${prefix}-loc">Unterkategorie</label>`, `<select id="${prefix}-loc" class="act-sub">${subcategories().map((c) => `<option value="${escapeHtml(c.value)}" ${c.value === current ? "selected" : ""}>${escapeHtml(c.label)}</option>`).join("")}</select>`);
}

// --- „Betrifft" ----------------------------------------------------------------------------------
// Auswahl aus doku (Geräte, Benutzer) plus „Anderes (Freitext)". Ist doku nicht angebunden oder
// nicht erreichbar, steht gleich ein Textfeld da. Werte: "" · "d:<id>" · "u:<id>" · "__text".
const subjectsCache = new Map();
function loadSubjects(url) {
  if (!subjectsCache.has(url)) {
    subjectsCache.set(url, api(url).catch(() => ({ available: false, devices: [], users: [] })));
  }
  return subjectsCache.get(url);
}

function subjectControlHtml(prefix, labelText = "Betrifft") {
  return `<div class="field subject-field" id="${prefix}-subject-field">
    <label for="${prefix}-subject">${labelText}</label>
    <select id="${prefix}-subject" class="subject-select" disabled><option value="">— lädt … —</option></select>
    <label class="sr-only" for="${prefix}-subject-text">${labelText} (Freitext)</label>
    <input id="${prefix}-subject-text" class="subject-text hidden" maxlength="200" placeholder="z. B. Empfangs-PC oder Frau Muster">
    <p class="hint hidden" id="${prefix}-subject-state"></p>
  </div>`;
}

// Füllt die Auswahl, sobald die Liste da ist. `current` = { kind, id, name } einer bestehenden
// Tätigkeit — steht sie nicht (mehr) in der Liste, bleibt sie als eigene Option wählbar.
async function wireSubjectControl(scope, prefix, url, current) {
  const select = scope.querySelector(`#${prefix}-subject`);
  const text = scope.querySelector(`#${prefix}-subject-text`);
  if (!select || !text) return;
  const data = url ? await loadSubjects(url) : { available: false, devices: [], users: [] };
  if (!select.isConnected) return;
  const showText = (on) => {
    text.classList.toggle("hidden", !on);
    if (on && select.value === "__text") text.focus();
  };
  if (!data.available || (data.devices.length === 0 && data.users.length === 0)) {
    // Kein doku: nur das Freitextfeld.
    select.classList.add("hidden");
    select.disabled = true;
    text.classList.remove("hidden");
    // Der Zustand steht als Hinweis unter dem Feld, nicht im Platzhalter (Design-Audit AX-02):
    // ein Platzhalter verschwindet beim Tippen und sieht im Dunklen fast wie ein Wert aus.
    const state = scope.querySelector(`#${prefix}-subject-state`);
    if (state) {
      state.textContent = data.available ? "In der IT-Dokumentation ist nichts hinterlegt — bitte als Freitext eintragen." : "IT-Dokumentation nicht erreichbar — bitte als Freitext eintragen.";
      state.classList.remove("hidden");
      text.setAttribute("aria-describedby", state.id);
    }
    if (current && current.name) text.value = current.name;
    return;
  }
  const opt = (value, label, sel) => `<option value="${escapeHtml(value)}" ${sel ? "selected" : ""}>${escapeHtml(label)}</option>`;
  const isCurrent = (kind, id) => current && current.kind === kind && String(current.id) === String(id);
  let known = false;
  let html = opt("", "— nichts Bestimmtes —", !current);
  if (data.devices.length) {
    html += `<optgroup label="Geräte">${data.devices.map((d) => { const sel = isCurrent("device", d.id); known = known || sel; return opt(`d:${d.id}`, [d.name, d.type].filter(Boolean).join(" · "), sel); }).join("")}</optgroup>`;
  }
  if (data.users.length) {
    html += `<optgroup label="Benutzer">${data.users.map((u) => { const sel = isCurrent("user", u.id); known = known || sel; return opt(`u:${u.id}`, [u.name, u.department].filter(Boolean).join(" · "), sel); }).join("")}</optgroup>`;
  }
  if (current && current.kind && !known) html += opt("keep", `${current.name} (gespeichert)`, true);
  html += opt("__text", "Anderes (Freitext) …", current && !current.kind && !!current.name);
  select.innerHTML = html;
  select.disabled = false;
  select._subjects = data;
  select._current = current || null;
  if (current && !current.kind && current.name) {
    text.value = current.name;
    showText(true);
  }
  select.addEventListener("change", () => showText(select.value === "__text"));
}

function readSubject(scope, prefix) {
  const select = scope.querySelector(`#${prefix}-subject`);
  const text = scope.querySelector(`#${prefix}-subject-text`);
  if (!select || !text) return null;
  const free = () => (text.value.trim() ? { name: text.value.trim() } : null);
  if (select.disabled || select.classList.contains("hidden")) return free();
  const v = select.value;
  if (!v) return null;
  if (v === "__text") return free();
  if (v === "keep") return select._current || null;
  const data = select._subjects || { devices: [], users: [] };
  if (v.startsWith("d:")) {
    const d = data.devices.find((x) => String(x.id) === v.slice(2));
    return d ? { kind: "device", id: d.id, name: d.name } : null;
  }
  if (v.startsWith("u:")) {
    const u = data.users.find((x) => String(x.id) === v.slice(2));
    return u ? { kind: "user", id: u.id, name: u.name } : null;
  }
  return null;
}

// --- Formularfelder einer Tätigkeit ----------------------------------------------------------------
// Ein Baukasten für drei Orte: Schnellformular in der Ticketakte, Dialog (Bearbeiten, Timer) und
// „Schon erledigt" im Anlegen-Dialog. `prefix` hält die Kennungen auseinander.
function durationFieldHtml(prefix, value) {
  return `<div class="field act-dur-field">
    <label for="${prefix}-dur">Dauer <span aria-hidden="true">*</span></label>
    <div class="act-dur">
      <input id="${prefix}-dur" inputmode="numeric" autocomplete="off" maxlength="8" placeholder="0:30" value="${escapeHtml(value || "")}" aria-describedby="${prefix}-dur-hint">
      <span class="act-quick" role="group" aria-label="Dauer anpassen">
        ${[[-15, "−15"], [15, "+15"], [30, "+30"], [60, "+1 h"]].map(([m, l]) => `<button type="button" class="chip act-quick-btn" data-add="${m}" data-target="${prefix}-dur" aria-label="${m < 0 ? `${-m} Minuten weniger` : `${m} Minuten mehr`}">${l}</button>`).join("")}
      </span>
    </div>
    <span class="hint sr-only" id="${prefix}-dur-hint">Minuten, h:mm oder Stunden mit Komma</span>
  </div>`;
}

function locationFieldHtml(prefix, value = "remote") {
  // Zentrale Komponenten: Legende wie ein Feldname, Auswahlknöpfe als .check in einem .cluster.
  return `<fieldset class="field"><legend class="field-label">Ort</legend>
    <div class="cluster">
      <label class="check"><input type="radio" name="${prefix}-loc" value="remote" ${value !== "vor_ort" ? "checked" : ""}> remote</label>
      <label class="check"><input type="radio" name="${prefix}-loc" value="vor_ort" ${value === "vor_ort" ? "checked" : ""}> vor Ort</label>
    </div>
  </fieldset>`;
}

function authorOptionsHtml(selected) {
  const list = usersCache.length ? usersCache : [{ username: me.username, name: me.name }];
  const hasSel = list.some((u) => u.username === selected);
  return (hasSel ? "" : `<option value="${escapeHtml(selected || "")}" selected>${escapeHtml(userLabel(selected) || selected || "")}</option>`) +
    list.map((u) => `<option value="${escapeHtml(u.username)}" ${u.username === selected ? "selected" : ""}>${escapeHtml(u.name || u.username)}</option>`).join("");
}

// Die „Erweitert"-Felder (Datum, Von–Bis, Mitarbeiter, interne Notiz). Die Unterkategorie steht
// seit 2026-09-29 als eigenes Feld neben der Abrechnungsart (subcategoryFieldHtml).
function activityExtraFieldsHtml(prefix, e = {}) {
  return `<div class="field-row">
      ${field(`<label for="${prefix}-date">Datum</label>`, `<input id="${prefix}-date" type="date" value="${escapeHtml(e.workedOn || todayIso())}">`)}
      ${field(`<label for="${prefix}-from">Von</label>`, `<input id="${prefix}-from" type="time" value="${escapeHtml(e.startedAt || "")}">`)}
      ${field(`<label for="${prefix}-to">Bis</label>`, `<input id="${prefix}-to" type="time" value="${escapeHtml(e.endedAt || "")}">`)}
    </div>
    <div class="field-row">
      ${field(`<label for="${prefix}-author">Mitarbeiter</label>`, `<select id="${prefix}-author">${authorOptionsHtml(e.author || me.username)}</select>`)}
    </div>
    ${field(`<label for="${prefix}-note">Interne Notiz</label>`, `<textarea id="${prefix}-note" rows="2" maxlength="2000" aria-describedby="${prefix}-note-hint">${escapeHtml(e.internalNote || "")}</textarea>`, `<p class="hint" id="${prefix}-note-hint">Erscheint nie im Leistungsnachweis.</p>`)}`;
}

// Verdrahtet Schnellwahl, Von–Bis → Dauer und das Mitwachsen der Beschreibung.
function wireActivityFields(scope, prefix) {
  const dur = scope.querySelector(`#${prefix}-dur`);
  scope.querySelectorAll(`.act-quick-btn[data-target="${prefix}-dur"]`).forEach((b) =>
    b.addEventListener("click", () => {
      // Addiert auf den aktuellen Wert (leer = 0); nie unter 0. Der Fokus bleibt auf dem Knopf,
      // damit man mehrmals hintereinander drücken kann.
      const next = Math.max(0, (parseDuration(dur.value) || 0) + Number(b.dataset.add));
      dur.value = next ? fmtHm(next) : "";
      dur.dispatchEvent(new Event("input"));
    })
  );
  const from = scope.querySelector(`#${prefix}-from`);
  const to = scope.querySelector(`#${prefix}-to`);
  const syncSpan = () => {
    const span = clockSpan(from && from.value, to && to.value);
    if (span != null && dur) dur.value = fmtHm(span);
  };
  from?.addEventListener("change", syncSpan);
  to?.addEventListener("change", syncSpan);
  const desc = scope.querySelector(`#${prefix}-desc`);
  if (desc && desc.tagName === "TEXTAREA") {
    const grow = () => { desc.style.height = "auto"; desc.style.height = `${Math.min(desc.scrollHeight + 2, 240)}px`; };
    desc.addEventListener("input", grow);
    grow();
  }
}

// Liest die Felder in die Form, die POST/PATCH /api/tickets/:id/time erwarten. Prüft vorab, was
// der Browser selbst sicher sagen kann (Dauer, Beschreibung) — die verbindliche Prüfung macht der
// Server.
function readActivity(scope, prefix, { withExtras = true } = {}) {
  const val = (id) => scope.querySelector(`#${prefix}-${id}`)?.value ?? "";
  const body = {
    activityType: val("type") || undefined,
    description: val("desc").trim(),
    subject: readSubject(scope, prefix),
  };
  const from = withExtras ? val("from") : "";
  const to = withExtras ? val("to") : "";
  const span = clockSpan(from, to);
  const minutes = parseDuration(val("dur"));
  if (from || to) {
    if (span == null) return { error: "Von und Bis bitte vollständig angeben, Bis nach Von." };
    body.startedAt = from;
    body.endedAt = to;
    body.minutes = span;
  } else {
    // Leere Von/Bis ausdrücklich senden: sonst ließe sich eine gespeicherte Uhrzeit an einer
    // bestehenden Tätigkeit nie wieder entfernen (PATCH lässt fehlende Felder, wie sie sind).
    if (withExtras) {
      body.startedAt = null;
      body.endedAt = null;
    }
    if (minutes == null || minutes <= 0) return { error: "Dauer angeben: Minuten (30), h:mm (1:30) oder Stunden (1,5)." };
    if (minutes > 1440) return { error: "Höchstens 24 Stunden je Tätigkeit." };
    body.minutes = minutes;
  }
  if (!body.description) return { error: "Beschreibung erforderlich — sie steht im Leistungsnachweis." };
  if (withExtras) {
    body.workedOn = val("date") || null;
    const author = val("author");
    if (author) body.author = author;
    body.internalNote = val("note");
  }
  // Unterkategorie (Fernwartung, Vor-Ort-Service …) — überall, wo das Feld steht, auch ohne Extras.
  const sub = scope.querySelector(`#${prefix}-loc`);
  if (sub) body.location = sub.value || "remote";
  return { value: body };
}

// --- Tabelle und Summenzeile --------------------------------------------------------------------
// „AZ0 1:30 · MSP2 0:45 · gesamt 2:15, abrechenbar 1:30" — abrechenbar ist die erfasste Zeit
// abrechenbarer Zeitarten; weicht die abgerechnete (Takt/Faktor) davon ab, steht sie dahinter.
function activitySummaryHtml(t) {
  if (!t.timeEntries.length) return "";
  const parts = t.activitySummary.map((s) => `<span class="act-sum-item">${activityPillHtml(s.code, { label: s.label, withWord: false })} ${fmtHm(s.minutes)}</span>`);
  const billedNote = t.billedMinutes !== t.billableMinutes ? ` <span class="muted">(abgerechnet ${fmtHm(t.billedMinutes)} nach Takt/Faktor)</span>` : "";
  const kmNote = t.totalKm > 0 ? ` <span class="act-sep" aria-hidden="true">·</span> <span>${t.totalKm.toLocaleString("de-DE")} km</span>` : "";
  return `<p class="act-sum">${parts.join('<span class="act-sep" aria-hidden="true">·</span>')}<span class="act-sep" aria-hidden="true">·</span><span>gesamt <strong>${fmtHm(t.totalMinutes)}</strong>, abrechenbar <strong>${fmtHm(t.billableMinutes)}</strong>${billedNote}</span>${kmNote}</p>`;
}

function mayEditActivity(e) {
  // In einem festgeschriebenen Abrechnungslauf gesperrt (Server antwortet sonst 409).
  if (e.billingRunId) return false;
  return can("zeiten.fremde-bearbeiten") || e.author === me.username || e.createdBy === me.username;
}
// Zeichen + Wort, nie nur Farbe: diese Zeile steht in einem festgeschriebenen Abrechnungslauf.
function billedRunBadge(row) {
  return row.billingRunId ? `<span class="badge badge-ok" title="In einem festgeschriebenen Abrechnungslauf — Änderung nur nach Storno">✓ festgeschrieben</span>` : "";
}

const DOTS_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"></circle><circle cx="12" cy="12" r="1.8"></circle><circle cx="19" cy="12" r="1.8"></circle></svg>';

function activityTableHtml(entries) {
  if (!entries.length) return `<p class="muted act-empty">Noch keine Tätigkeit erfasst.</p>`;
  const rows = [...entries].sort((a, b) => (a.workedOn < b.workedOn ? 1 : a.workedOn > b.workedOn ? -1 : b.id - a.id));
  return `<div class="table-wrap"><table class="data-table is-cards act-table"><caption class="sr-only">Tätigkeiten</caption>
    <thead><tr><th scope="col">Datum</th><th scope="col">Zeitart</th><th scope="col" class="num">Dauer</th><th scope="col">Mitarbeiter</th><th scope="col">Betrifft</th><th scope="col">Beschreibung</th><th scope="col" class="no-print"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${rows.map((e) => {
      const billed = e.billable && e.billedMinutes !== e.minutes ? `<span class="act-billed">abgerechnet ${fmtHm(e.billedMinutes)}</span>` : "";
      const noBill = e.billable ? "" : `<span class="act-billed">ohne Berechnung</span>`;
      const meta = [locationLabel(e.location), e.startedAt && e.endedAt ? `${e.startedAt}–${e.endedAt}` : ""].filter(Boolean).join(" · ");
      const travelMeta = e.activityType === TRAVEL_TYPE_CODE ? travelMetaHtml(e) : "";
      return `<tr>
        <td data-label="Datum" class="date-cell">${fmtDay(e.workedOn)}</td>
        <td data-label="Zeitart">${activityPillHtml(e.activityType, { label: e.activityLabel })}</td>
        <td data-label="Dauer" class="num"><strong>${fmtHm(e.minutes)}</strong>${billed}${noBill}${billedRunBadge(e)}</td>
        <td data-label="Mitarbeiter">${escapeHtml(e.authorName || e.author)}</td>
        <td data-label="Betrifft">${e.subject ? `${e.subject.kind === "user" ? '<span class="sr-only">Benutzer: </span>' : e.subject.kind === "device" ? '<span class="sr-only">Gerät: </span>' : ""}${escapeHtml(e.subject.name)}` : '<span class="muted">—</span>'}</td>
        <td data-label="Beschreibung" class="act-desc-cell"><span class="act-desc-text">${escapeHtml(e.description || "—")}</span>${meta ? `<span class="act-meta">${escapeHtml(meta)}</span>` : ""}${travelMeta ? `<span class="act-meta">${travelMeta}</span>` : ""}${e.internalNote ? `<span class="act-note"><span class="badge">intern</span> ${escapeHtml(e.internalNote)}</span>` : ""}</td>
        <td class="no-print act-actions">${mayEditActivity(e) ? `<div class="more-menu">
          <button type="button" class="btn-icon" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="am-${e.id}" aria-label="Aktionen für die Tätigkeit vom ${fmtDay(e.workedOn)}">${DOTS_ICON}</button>
          <div class="menu more-menu-list" id="am-${e.id}" role="menu" hidden>
            <button type="button" class="menu-item" role="menuitem" data-act-edit="${e.id}">Bearbeiten</button>
            <button type="button" class="menu-item is-danger" role="menuitem" data-act-del="${e.id}">Löschen</button>
          </div>
        </div>` : ""}</td>
      </tr>`;
    }).join("")}</tbody>
  </table></div>`;
}

// --- Schnellformular in der Ticketakte ------------------------------------------------------------
// Beschreibung bekommt eine eigene, volle Zeile (Nutzerwunsch 2026-09-23: „mehr Platz"); Zeitart ·
// Dauer (+15/30/60) · Betrifft · Erfassen stehen in einer sauber ausgerichteten Reihe darunter.
// „Erweitert" klappt Datum, Von–Bis, Mitarbeiter, Ort und interne Notiz auf. Strg+Enter erfasst.
let lastActivityTypeChoice = null; // bleibt nach dem Erfassen stehen (Spec 2.4)
let lastSubcategoryChoice = null; // ebenso die Unterkategorie

function quickActivityFormHtml(t, prefill = {}) {
  const type = prefill.activityType || lastActivityTypeChoice || (t.activityDefault && t.activityDefault.code) || "AZ0";
  return `<form id="act-form" class="act-form no-print" aria-label="Tätigkeit erfassen" novalidate>
    <div class="field act-desc-field">
      <label for="act-desc">Beschreibung <span aria-hidden="true">*</span></label>
      <textarea id="act-desc" rows="2" maxlength="2000" placeholder="Was wurde getan?" aria-describedby="act-desc-hint"></textarea>
      <p class="hint" id="act-desc-hint">Steht so im Leistungsnachweis.</p>
    </div>
    <div class="act-row">
      ${field(`<label for="act-type">Abrechnungsart</label>`, `<select id="act-type">${activityOptionsHtml(type)}</select>`)}
      ${subcategoryFieldHtml("act", prefill.location || lastSubcategoryChoice || "remote")}
      ${durationFieldHtml("act", prefill.minutes ? fmtHm(prefill.minutes) : "")}
      ${subjectControlHtml("act")}
      <div class="act-submit"><button type="submit" class="btn btn-primary">${PLUS_ICON} Erfassen</button></div>
    </div>
    <details class="act-more"${prefill.openExtras ? " open" : ""}><summary>Erweitert <span class="muted">Datum, Von–Bis, Mitarbeiter, interne Notiz</span></summary>
      ${activityExtraFieldsHtml("act", { workedOn: prefill.workedOn, startedAt: prefill.startedAt, endedAt: prefill.endedAt })}
    </details>
    <p class="hint">Strg+Enter erfasst. <span class="autosave-status" id="act-status" role="status" aria-live="polite"></span></p>
    <p class="field-error form-error" hidden></p>
  </form>`;
}

function wireQuickActivityForm(t, { onSaved }) {
  const form = document.getElementById("act-form");
  if (!form) return;
  wireActivityFields(form, "act");
  wireSubjectControl(form, "act", `/api/tickets/${t.id}/subjects`, null);
  wireTextTemplateButton(form.querySelector("#act-desc"), "activity", { ticket: t }); // text-templates.js
  // Entwurf (public/autosave.js): eine angefangene Tätigkeit überlebt Seitenwechsel und Neuladen.
  // Angelegt wird sie erst mit „Erfassen" — sie landet damit im Leistungsnachweis.
  const statusEl = form.querySelector("#act-status");
  const ids = ["desc", "type", "loc", "dur", "date", "from", "to", "note"];
  const draft = wireDraft(form, `tickets.actdraft.${t.id}`, {
    statusEl,
    collect: () => Object.fromEntries(ids.map((id) => [id, form.querySelector(`#act-${id}`)?.value ?? ""])),
    isEmpty: (v) => !v || (!String(v.desc || "").trim() && !String(v.dur || "").trim() && !String(v.note || "").trim()),
  });
  const saved = draft.read();
  // Eine gestoppte Zeitmessung (Vorbelegung im ersten HTML) hat Vorrang vor einem alten Entwurf.
  if (saved && !form.querySelector("#act-dur").value) {
    for (const id of ids) {
      const el = form.querySelector(`#act-${id}`);
      if (el && saved[id] != null && saved[id] !== "" && [...(el.options || [{ value: saved[id] }])].some((o) => o.value === saved[id])) el.value = saved[id];
    }
    if (saved.date || saved.from || saved.to || saved.note) form.querySelector(".act-more").open = true;
    setAutosaveStatus(statusEl, "saved", "Entwurf wiederhergestellt ✓");
    form.querySelector("#act-desc").dispatchEvent(new Event("input"));
  }
  const submit = async () => {
    const r = readActivity(form, "act");
    if (r.error) { stackDialog.fieldError(form, r.error); return; }
    stackDialog.clearFieldError(form);
    try {
      await api(`/api/tickets/${t.id}/time`, { method: "POST", body: r.value });
      draft.clear();
      lastActivityTypeChoice = r.value.activityType || null;
      lastSubcategoryChoice = r.value.location || null;
      pendingActivityFocus = true;
      onSaved();
    } catch (err) {
      stackDialog.fieldError(form, err.message);
      window.stackDialog.error(`Tätigkeit nicht erfasst: ${err.message}`);
    }
  };
  form.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
  form.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } });
  form.querySelector("#act-type").addEventListener("change", (e) => { lastActivityTypeChoice = e.target.value; });
  form.querySelector("#act-loc").addEventListener("change", (e) => { lastSubcategoryChoice = e.target.value; });
}

// Nach dem Erfassen baut die Ansicht neu; danach steht der Fokus wieder in der Beschreibung.
let pendingActivityFocus = false;
function restoreActivityFocus() {
  if (!pendingActivityFocus) return;
  pendingActivityFocus = false;
  const desc = document.getElementById("act-desc");
  if (desc) {
    desc.focus();
    const status = document.getElementById("act-status");
    if (status) { status.className = "autosave-status is-saved"; status.textContent = "Tätigkeit erfasst."; }
  }
}

// --- Tätigkeitsdialog (Bearbeiten, Timer außerhalb der Ticketakte) --------------------------------
// `fromTimer`: die Vorbelegung stammt aus einer gestoppten Zeitmessung (Liste stellt die Uhr auf ein
// anderes Ticket um, siehe app.js `stopTimerAndLog`). Schließen ohne Speichern — Verwerfen-Knopf,
// Escape, Klick daneben — fragt dann erst nach, ob die gemessene Zeit verworfen wird; sonst wäre sie
// ohne Warnung weg (Nutzerwunsch 2026-09-23: „kein stilles Verwerfen gemessener Zeit").
async function openActivityDialog({ ticketId, ticketLabel: label = "", entry = null, prefill = {}, fromTimer = false, onSaved }) {
  await Promise.all([loadActivityTypes(), usersCache.length ? null : loadUsers().catch(() => [])]);
  // Vorbelegung darf Mitarbeiter und Datum überschreiben („Als Tätigkeit erfassen" aus einem Termin).
  const e = entry || { author: me.username, workedOn: todayIso(), ...prefill };
  const type = e.activityType || prefill.activityType || lastActivityTypeChoice || "AZ0";
  const overlay = openDialog(`
    <h2>${entry ? "Tätigkeit bearbeiten" : "Tätigkeit erfassen"}</h2>
    ${label ? `<p class="muted">${escapeHtml(label)}${prefill.note ? ` — ${escapeHtml(prefill.note)}` : ""}</p>` : ""}
    <form id="actd-form" class="stack" novalidate>
      <div class="field-row">
        ${field(`<label for="actd-type">Abrechnungsart</label>`, `<select id="actd-type">${activityOptionsHtml(type)}</select>`)}
        ${subcategoryFieldHtml("actd", e.location || lastSubcategoryChoice || "remote")}
      </div>
      ${durationFieldHtml("actd", e.minutes ? fmtHm(e.minutes) : "")}
      ${field(`<label for="actd-desc">Beschreibung <span aria-hidden="true">*</span></label>`, `<textarea id="actd-desc" rows="3" maxlength="2000" placeholder="Was wurde getan?" aria-describedby="actd-desc-hint">${escapeHtml(e.description || "")}</textarea>`, `<p class="hint" id="actd-desc-hint">Steht so im Leistungsnachweis.</p>`)}
      ${subjectControlHtml("actd")}
      ${activityExtraFieldsHtml("actd", e)}
      <p class="field-error form-error" hidden></p>
      ${entry
        ? `<div class="actions"><span class="autosave-status" id="actd-status" role="status" aria-live="polite">Änderungen werden automatisch gespeichert.</span><span class="spacer"></span><button type="submit" class="btn btn-primary">Fertig</button></div>`
        : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Verwerfen</button><button type="submit" class="btn btn-primary">Erfassen</button></div>`}
    </form>
  `);
  wireActivityFields(overlay, "actd");
  wireSubjectControl(overlay, "actd", `/api/tickets/${ticketId}/subjects`, entry ? entry.subject : null);
  wireTextTemplateButton(overlay.querySelector("#actd-desc"), "activity", { ticketId }); // text-templates.js
  // Die Beschreibung ist das Feld, das beim Erfassen fehlt — dort beginnt die Eingabe.
  if (!entry) overlay.querySelector("#actd-desc").focus();
  // Echtes Schließen (Dialog-Stapel, Fokusrückgabe) — bei fromTimer erst nach Rückfrage aufgerufen.
  // overlay.remove() wird von openDialog selbst (Klick daneben) und der Fokusfalle (Escape) direkt
  // aufgerufen, deshalb hier ersetzt statt zusätzlich verdrahtet.
  const closeOverlay = overlay.remove.bind(overlay);
  if (fromTimer && !entry) {
    overlay.remove = () => {
      confirmDialog("Gemessene Zeit verwerfen?", "Verwerfen").then((ok) => { if (ok) closeOverlay(); });
    };
    // Ansichtswechsel (closeAllDialogs): ohne Rückfrage schließen, die Zeit aber als Vorbelegung
    // der Akte aufheben (app.js setPendingTimer) — sie ist serverseitig schon gestoppt.
    overlay.forceRemove = () => {
      if (typeof setPendingTimer === "function" && prefill.minutes) {
        setPendingTimer({ ticketId, minutes: prefill.minutes, activityType: prefill.activityType, workedOn: prefill.workedOn });
      }
      closeOverlay();
    };
  }
  // Bestehende Tätigkeit: jede Änderung speichert sich selbst (Nutzerwunsch 2026-09-29, public/
  // autosave.js) — „Fertig", Escape und Klick daneben speichern Ausstehendes und schließen.
  if (entry) {
    wireAutosaveDialog(overlay, "#actd-form", {
      validate: () => readActivity(overlay, "actd").error || "",
      save: async () => {
        const r = readActivity(overlay, "actd");
        if (r.error) throw new Error(r.error);
        await api(`/api/tickets/${ticketId}/time/${entry.id}`, { method: "PATCH", body: r.value, headers: { "X-Autosave": "1" } });
        if (r.value.activityType !== "RZ") lastActivityTypeChoice = r.value.activityType || lastActivityTypeChoice;
      },
      afterClose: () => { if (onSaved) onSaved(); },
    });
    return;
  }
  wireDialogForm(overlay, "#actd-form", async () => {
    const r = readActivity(overlay, "actd");
    if (r.error) { stackDialog.fieldError(overlay, r.error); return; }
    await api(`/api/tickets/${ticketId}/time`, { method: "POST", body: r.value });
    // Eine vorbelegte gemessene Zeit dieses Tickets ist damit erfasst (egal über welchen Weg).
    if (typeof clearPendingTimer === "function") clearPendingTimer(ticketId);
    if (r.value.activityType !== "RZ") lastActivityTypeChoice = r.value.activityType || lastActivityTypeChoice;
    lastSubcategoryChoice = r.value.location || lastSubcategoryChoice;
    closeOverlay();
    if (onSaved) onSaved();
  });
  overlay.querySelector("#actd-form").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); overlay.querySelector("#actd-form").requestSubmit(); }
  });
}

// --- Stammdaten: Zeitarten ------------------------------------------------------------------------
async function renderActivityTypesPage() {
  const data = await api("/api/activity-types");
  activityTypesCache = data.activityTypes;
  activityTypesLoaded = true;
  const types = data.activityTypes;
  const yesNo = (on, yes, no) => (on ? `<span class="status-ok">✓ ${yes}</span>` : `<span class="status-unknown">– ${no}</span>`);
  view.innerHTML = `
    <p class="muted page-intro">Die Zeitart einer Tätigkeit bestimmt, ob sie abgerechnet wird, ob sie das Vertragskontingent verbraucht und wie gerundet wird. Gespeichert wird immer die echte Dauer — Takt und Faktor gelten nur im Leistungsnachweis, in der Rechnungs-CSV und in den Berichten. Eine Zeitart mit Tätigkeiten lässt sich nur deaktivieren, nicht löschen.</p>
    <div class="table-wrap"><table class="data-table is-cards at-table"><caption class="sr-only">Zeitarten</caption>
      <thead><tr><th scope="col">Zeitart</th><th scope="col">Abrechnung</th><th scope="col">Kontingent</th><th scope="col" class="num">Faktor</th><th scope="col" class="num">Takt</th><th scope="col" class="num">Tätigkeiten</th><th scope="col">Zustand</th>${can("stammdaten.verwalten") ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
      <tbody>${types.map((t) => `<tr data-row-menu=""${t.active ? "" : ' class="is-inactive"'}>
        <td data-label="Zeitart">${can("stammdaten.verwalten") ? `<button type="button" class="row-link at-edit" data-code="${escapeHtml(t.code)}">${activityPillHtml(t.code, { label: t.label })}</button>` : activityPillHtml(t.code, { label: t.label })}</td>
        <td data-label="Abrechnung">${yesNo(t.billable, "abrechenbar", "ohne Berechnung")}</td>
        <td data-label="Kontingent">${yesNo(t.countsQuota, "zählt", "zählt nicht")}</td>
        <td data-label="Faktor" class="num">${Number(t.factor).toLocaleString("de-DE")} ×</td>
        <td data-label="Takt" class="num">${t.roundMinutes ? `${t.roundMinutes} min` : '<span class="muted">keiner</span>'}</td>
        <td data-label="Tätigkeiten" class="num">${t.entryCount}</td>
        <td data-label="Zustand">${yesNo(t.active, "aktiv", "inaktiv")}</td>
        ${can("stammdaten.verwalten") ? `<td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${t.label}`) : ""}<div data-row-actions hidden>
          <button type="button" class="btn btn-ghost btn-sm at-toggle" data-code="${escapeHtml(t.code)}" data-active="${t.active ? 1 : 0}">${t.active ? "Deaktivieren" : "Aktivieren"}</button>
          ${t.entryCount === 0 && t.code !== "AZ0" && t.code !== "AZOB" ? `<button type="button" class="btn btn-danger btn-sm at-del" data-code="${escapeHtml(t.code)}">Löschen</button>` : ""}
        </div></td>` : ""}
      </tr>`).join("")}</tbody>
    </table></div>
    ${can("stammdaten.verwalten") ? "" : `<p class="muted mt-3">Zeitarten pflegt die Administration.</p>`}
    <p class="field-error form-error" id="at-error" hidden></p>
  `;
  const fail = (msg) => stackDialog.fieldError(document.getElementById("at-error").parentElement, msg);
  view.querySelectorAll(".at-edit").forEach((b) => b.addEventListener("click", () => openActivityTypeDialog(types.find((t) => t.code === b.dataset.code))));
  view.querySelectorAll(".at-toggle").forEach((b) => b.addEventListener("click", async () => {
    if (b.dataset.active === "1" && !(await stackDialog.confirm(`Zeitart „${b.dataset.code}“ deaktivieren? Sie steht dann nicht mehr zur Auswahl; bestehende Tätigkeiten bleiben erhalten.`, { title: "Zeitart deaktivieren", confirmLabel: "Deaktivieren", danger: true }))) return;
    try {
      await api(`/api/activity-types/${encodeURIComponent(b.dataset.code)}`, { method: "PATCH", body: { active: b.dataset.active !== "1" } });
      render();
    } catch (err) { fail(err.message); }
  }));
  view.querySelectorAll(".at-del").forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog(`Zeitart „${b.dataset.code}“ löschen? Sie hat keine Tätigkeiten.`))) return;
    try {
      await api(`/api/activity-types/${encodeURIComponent(b.dataset.code)}`, { method: "DELETE" });
      render();
    } catch (err) { fail(err.message); }
  }));
}

function openActivityTypeDialog(existing) {
  const t = existing || { billable: true, countsQuota: true, factor: 1, roundMinutes: 15, sort: 100, active: true };
  const colors = ["", "grau", "blau", "gruen", "gelb", "rot"];
  const colorLabel = { "": "automatisch", grau: "Grau", blau: "Blau", gruen: "Grün", gelb: "Gelb", rot: "Rot" };
  const overlay = openDialog(`
    <h2>${existing ? `Zeitart ${escapeHtml(existing.code)} bearbeiten` : "Zeitart anlegen"}</h2>
    <form id="at-form" class="stack">
      <div class="field-row">
        ${existing ? `<div class="field"><span class="field-label">Kürzel</span><p>${activityPillHtml(existing.code, { withWord: false })} <span class="muted">(unveränderlich)</span></p></div>` : field(`<label for="at-code">Kürzel <span aria-hidden="true">*</span></label>`, `<input id="at-code" required maxlength="8" pattern="[A-Za-z0-9]{2,8}" placeholder="AZ0" class="mono">`, `<span class="hint">2–8 Zeichen, A–Z und 0–9</span>`)}
        ${field(`<label for="at-label">Bezeichnung <span aria-hidden="true">*</span></label>`, `<input id="at-label" required maxlength="80" value="${escapeHtml(t.label || "")}" placeholder="AZ0 – Normale Arbeit">`)}
      </div>
      <div class="stack stack-sm">
        <label class="check-line"><input type="checkbox" id="at-billable" ${t.billable ? "checked" : ""}> Abrechnen (sonst „ohne Berechnung")</label>
        <label class="check-line"><input type="checkbox" id="at-quota" ${t.countsQuota ? "checked" : ""}> Zählt gegen das Vertragskontingent</label>
      </div>
      <div class="field-row">
        ${field(`<label for="at-factor">Faktor</label>`, `<input id="at-factor" inputmode="decimal" value="${escapeHtml(String(t.factor).replace(".", ","))}">`, `<span class="hint">z. B. 1,5 für Notdienst</span>`)}
        ${field(`<label for="at-round">Takt (Minuten)</label>`, `<input id="at-round" type="number" min="0" max="240" step="1" value="${t.roundMinutes}">`, `<span class="hint">0 = keiner; nach oben gerundet</span>`)}
        ${field(`<label for="at-sort">Reihenfolge</label>`, `<input id="at-sort" type="number" min="0" step="10" value="${t.sort}">`)}
        ${field(`<label for="at-color">Farbe</label>`, `<select id="at-color">${colors.map((c) => `<option value="${c}" ${(t.color || "") === c ? "selected" : ""}>${colorLabel[c]}</option>`).join("")}</select>`)}
      </div>
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("at") : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Anlegen</button></div>`}
    </form>
  `);
  const readType = () => {
    const body = {
      label: overlay.querySelector("#at-label").value,
      billable: overlay.querySelector("#at-billable").checked,
      countsQuota: overlay.querySelector("#at-quota").checked,
      factor: overlay.querySelector("#at-factor").value,
      roundMinutes: overlay.querySelector("#at-round").value,
      sort: overlay.querySelector("#at-sort").value,
      color: overlay.querySelector("#at-color").value || null,
    };
    return body;
  };
  // Bestehende Zeitart: Bezeichnung, Reihenfolge und Farbe speichern sich selbst. Was Abrechnung und
  // Kontingent berührt (Abrechnen, Kontingent, Faktor, Takt — „Abrechnen" zieht offene Tätigkeiten
  // mit) gilt erst mit „Fertig".
  if (existing) {
    const HOLD = "#at-billable, #at-quota, #at-factor, #at-round";
    const form = overlay.querySelector("#at-form");
    const held = deferredValues(readType, ["billable", "countsQuota", "factor", "roundMinutes"]);
    wireAutosaveDialog(overlay, "#at-form", {
      deferred: HOLD,
      validate: ({ final }) => formValidityMessage(form, final ? "" : HOLD) || (!overlay.querySelector("#at-label").value.trim() ? "Bezeichnung: erforderlich." : ""),
      save: async ({ final }) => {
        const body = held.apply(readType(), final);
        await api(`/api/activity-types/${encodeURIComponent(existing.code)}`, { method: "PATCH", body });
        held.commit(body);
      },
      afterClose: async () => { await loadActivityTypes({ force: true }); render(); },
    });
    return;
  }
  wireDialogForm(overlay, "#at-form", async () => {
    const body = readType();
    await api("/api/activity-types", { method: "POST", body: { ...body, code: overlay.querySelector("#at-code").value } });
    overlay.remove();
    await loadActivityTypes({ force: true });
    render();
  });
}
