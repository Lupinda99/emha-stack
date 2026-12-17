// Reisezeit erfassen (Vorbild Altsystem Docbee, Dialog „Reisezeit hinzufügen"). Reisezeit ist eine
// Tätigkeit mit der Zeitart RZ (siehe lib/activity-types.js, lib/travel.js) — es gibt keine eigene
// Tabelle und keinen eigenen Endpunkt, nur einen eigenen Dialog, weil km und Reiseart Felder sind,
// die der normale Tätigkeitsdialog nicht kennt. Wird VOR app.js geladen wie activities.js; die
// Bausteine aus app.js/activities.js (field, openDialog, wireDialogForm, api, escapeHtml,
// durationFieldHtml, wireActivityFields, authorOptionsHtml, fmtHm, parseDuration, todayIso, me, …)
// sind erst beim Aufruf nötig, dann stehen sie bereit.

/* eslint-disable no-unused-vars */

const TRAVEL_TYPE_CODE = "RZ";

// Fest im Code, wie am Server (lib/travel.js) — keine Stammdatenseite dafür.
const TRAVEL_MODES = ["pkw", "firmenwagen", "oepnv", "fahrrad_fuss", "sonstige"];
const TRAVEL_MODE_LABELS = { pkw: "PKW", firmenwagen: "Firmenwagen", oepnv: "ÖPNV/Bahn", fahrrad_fuss: "Fahrrad/zu Fuß", sonstige: "Sonstige" };

function travelModeLabel(mode) {
  return TRAVEL_MODE_LABELS[mode] || mode;
}

function travelModeOptionsHtml(selected) {
  return TRAVEL_MODES.map((m) => `<option value="${m}" ${m === selected ? "selected" : ""}>${escapeHtml(travelModeLabel(m))}</option>`).join("");
}

const TRAVEL_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 13l1.6-4.8A2 2 0 0 1 6.5 7h11a2 2 0 0 1 1.9 1.2L21 13"></path><rect x="2" y="13" width="20" height="5" rx="1.5"></rect><circle cx="7" cy="18.5" r="1.7"></circle><circle cx="17" cy="18.5" r="1.7"></circle></svg>';

// „Von" + Dauer → „Bis", für die Von–Bis-Prüfung, die validateTimeEntry ohnehin macht. Läuft die
// Fahrt über Mitternacht, wird Von/Bis lieber ganz weggelassen als eine falsche Uhrzeit zu senden —
// die Dauer allein reicht dann als Beleg.
function addMinutesToClock(hhmm, minutes) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm || "");
  if (!m) return null;
  const total = Number(m[1]) * 60 + Number(m[2]) + Math.max(0, minutes || 0);
  if (total >= 1440) return null; // über Mitternacht: kein Bis senden
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

// „42 km" oder „PKW · 42 km" — für Tabelle und Zusammenfassung. km ohne Reiseart und umgekehrt
// bleiben möglich (km ist optional), deshalb hängt der Text nur die Teile an, die es gibt.
function travelMetaHtml(e) {
  const parts = [];
  if (e.travelMode) parts.push(escapeHtml(travelModeLabel(e.travelMode)));
  if (e.km != null) parts.push(`${e.km.toLocaleString("de-DE")} km`);
  return parts.join(" · ");
}

function readTravelActivity(scope) {
  const val = (id) => scope.querySelector(`#td-${id}`)?.value ?? "";
  const description = val("desc").trim();
  if (!description) return { error: "Beschreibung erforderlich — sie steht im Leistungsnachweis." };
  const minutes = parseDuration(val("dur"));
  if (minutes == null || minutes <= 0) return { error: "Dauer angeben: Minuten (30), h:mm (1:30) oder Stunden (1,5)." };
  if (minutes > 1440) return { error: "Höchstens 24 Stunden je Tätigkeit." };

  const kmRaw = val("km").trim();
  let km = null;
  if (kmRaw) {
    km = Number(kmRaw.replace(",", "."));
    if (!Number.isFinite(km) || km < 0 || km > 2000) return { error: "Kilometer: Zahl zwischen 0 und 2000 angeben." };
    km = Math.round(km * 10) / 10;
  }

  const body = {
    activityType: TRAVEL_TYPE_CODE,
    description,
    minutes,
    km,
    travelMode: val("mode") || null,
    workedOn: val("date") || null,
    // Wer fährt, ist unterwegs zum Kunden — „remote" wäre im Nachweis irreführend.
    location: "vor_ort",
  };
  const author = val("author");
  if (author) body.author = author;

  // Ohne gültiges Bis ausdrücklich leeren statt weglassen: sonst bliebe bei „Speichern" eine ältere
  // Von-Zeit stehen, die zur neuen Dauer nicht mehr passt (PATCH lässt fehlende Felder unverändert).
  const from = val("from");
  const to = from ? addMinutesToClock(from, minutes) : null;
  body.startedAt = to ? from : null;
  body.endedAt = to;
  return { value: body };
}

async function openTravelDialog({ ticketId, ticketLabel: label = "", entry = null, onSaved }) {
  await Promise.all([loadActivityTypes(), usersCache.length ? null : loadUsers().catch(() => [])]);
  const e = entry || { author: me.username, workedOn: todayIso(), travelMode: "pkw", description: "Anfahrt" };
  const overlay = openDialog(`
    <h2>${entry ? "Reisezeit bearbeiten" : "Reisezeit erfassen"}</h2>
    ${label ? `<p class="muted">${escapeHtml(label)}</p>` : ""}
    <form id="td-form" class="stack" novalidate>
      <div class="field-row">
        ${field(`<label for="td-author">Mitarbeiter</label>`, `<select id="td-author">${authorOptionsHtml(e.author || me.username)}</select>`)}
        ${field(`<label for="td-mode">Reiseart</label>`, `<select id="td-mode">${travelModeOptionsHtml(e.travelMode || "pkw")}</select>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="td-km">Gefahrene Kilometer</label>`, `<input id="td-km" inputmode="decimal" autocomplete="off" maxlength="8" placeholder="z. B. 42,5" value="${e.km != null ? escapeHtml(String(e.km).replace(".", ",")) : ""}">`)}
        ${durationFieldHtml("td", e.minutes ? fmtHm(e.minutes) : "")}
      </div>
      <div class="field-row">
        ${field(`<label for="td-date">Datum</label>`, `<input id="td-date" type="date" value="${escapeHtml(e.workedOn || todayIso())}">`)}
        ${field(`<label for="td-from">Startzeit (Von)</label>`, `<input id="td-from" type="time" value="${escapeHtml(e.startedAt || "")}">`)}
      </div>
      <div class="field">
        <label for="td-desc">Beschreibung <span aria-hidden="true">*</span></label>
        <textarea id="td-desc" rows="2" maxlength="2000" placeholder="Anfahrt">${escapeHtml(e.description || "")}</textarea>
        <span class="chips" role="group" aria-label="Beschreibung vorbelegen">
          <button type="button" class="chip" data-fill="Anfahrt">Anfahrt</button>
          <button type="button" class="chip" data-fill="Rückfahrt">Rückfahrt</button>
        </span>
      </div>
      <p class="field-error form-error" hidden></p>
      ${entry ? autosaveActionsHtml("td") : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Verwerfen</button><button type="submit" class="btn btn-primary">Erfassen</button></div>`}
    </form>
  `);
  wireActivityFields(overlay, "td");
  overlay.querySelectorAll("[data-fill]").forEach((b) => b.addEventListener("click", () => {
    const desc = overlay.querySelector("#td-desc");
    desc.value = b.dataset.fill;
    desc.dispatchEvent(new Event("input"));
    desc.focus();
  }));
  if (!entry) overlay.querySelector("#td-km").focus();
  // Bestehende Reisezeit: jede Änderung speichert sich selbst (autosave.js); ein unvollständiger
  // Stand (Kilometer, Dauer, Beschreibung) wird nicht gesendet.
  if (entry) {
    wireAutosaveDialog(overlay, "#td-form", {
      validate: () => readTravelActivity(overlay).error || "",
      save: async () => {
        const r = readTravelActivity(overlay);
        if (r.error) throw new Error(r.error);
        await api(`/api/tickets/${ticketId}/time/${entry.id}`, { method: "PATCH", body: r.value, headers: { "X-Autosave": "1" } });
      },
      afterClose: () => { if (onSaved) onSaved(); },
    });
    return;
  }
  wireDialogForm(overlay, "#td-form", async () => {
    const r = readTravelActivity(overlay);
    if (r.error) { stackDialog.fieldError(overlay, r.error); return; }
    await api(`/api/tickets/${ticketId}/time`, { method: "POST", body: r.value });
    overlay.remove();
    if (onSaved) onSaved();
  });
  overlay.querySelector("#td-form").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); overlay.querySelector("#td-form").requestSubmit(); }
  });
}
