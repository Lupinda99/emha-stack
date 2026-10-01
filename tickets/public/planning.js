// Planung: Termine am Ticket (Karte „Planung" in der Akte, Dialog „Termin planen") und die
// Wochenansicht nach Technikern (Reiter „Planung", #/planung).
//
// Vorbild ist das Altsystem: am Ticket der Block „Planungs-Zeiten" (Hinzufügen / Kalender /
// Mitarbeiter), daneben eine Kalenderseite. Wie activities.js ohne Module: globale Funktionen, die
// app.js aufruft; umgekehrt nutzt diese Datei die Bausteine aus app.js (api, openDialog, field …),
// die zur Laufzeit längst stehen.
//
// Zeiten rechnet der Browser in seiner Ortszeit in ms um — der Server läuft in UTC und bekommt nie
// eine Uhrzeit ohne Zone.

const APPT_STATUS = {
  geplant: { sign: "○", word: "geplant", badge: "badge-info" },
  erledigt: { sign: "✓", word: "erledigt", badge: "badge-ok" },
  abgesagt: { sign: "✕", word: "abgesagt", badge: "" },
};
const APPT_WEEKDAYS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const PLAN_CAL_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>';
const PLAN_PREV_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"></polyline></svg>';
const PLAN_NEXT_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>';

// --- Zeit-Helfer (Ortszeit des Browsers) -----------------------------------------------------------
function apptClock(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function apptDayShort(ts) {
  const d = new Date(ts);
  return `${APPT_WEEKDAYS[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.`;
}
function apptDayLong(ts) {
  return `${apptDayShort(ts)}${new Date(ts).getFullYear()}`;
}
// „Mo 28.09. 09:00–11:00"; über Mitternacht mit dem Endtag.
function apptSpan(a) {
  const sameDay = localIsoDay(new Date(a.startsAt)) === localIsoDay(new Date(a.endsAt - 1));
  return `${apptDayShort(a.startsAt)} ${apptClock(a.startsAt)}–${sameDay ? "" : `${apptDayShort(a.endsAt)} `}${apptClock(a.endsAt)}`;
}
function apptWho(a) {
  return a.userName || a.username || a.teamName || "Gruppe";
}
function apptLocationWord(loc) {
  return loc === "remote" ? "remote" : "vor Ort";
}
function apptStatusHtml(status) {
  const s = APPT_STATUS[status] || { sign: "", word: status, badge: "" };
  return `<span class="badge ${s.badge} appt-status">${s.sign} ${s.word}</span>`;
}
// Tag als Date um 00:00 Ortszeit.
function planDayDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function planAddDays(iso, n) {
  const d = planDayDate(iso);
  return localIsoDay(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
}
// Monat für den Wechsel Woche → Monat (Live-Check 2026-10-01, B10): die Woche vom 28.09. enthält den 01.10.,
// der Montag lag aber im September — der Monat zeigte am Monatsersten den Vormonat. Enthält die Woche heute,
// gilt der heutige Monat, sonst der Monat ihres Donnerstags (wie die Kalenderwoche nach ISO).
function planMonthAnchorFor(weekStart, today) {
  const inWeek = today >= weekStart && today <= planAddDays(weekStart, 6);
  return `${(inWeek ? today : planAddDays(weekStart, 3)).slice(0, 7)}-01`;
}
function planMonday(iso) {
  const d = planDayDate(iso);
  return planAddDays(iso, -((d.getDay() + 6) % 7));
}
function planIsoWeek(iso) {
  const d = planDayDate(iso);
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - y0) / 86400000 + 1) / 7);
}
// Woche/Monat-Umschalter der Planung (F5, Fix-Runde): Monatsgrenzen eines "YYYY-MM-01"-Ankers.
function planMonthBounds(anchorIso) {
  const [y, m] = anchorIso.split("-").map(Number);
  return { from: localIsoDay(new Date(y, m - 1, 1)), to: localIsoDay(new Date(y, m, 0)) };
}
function planMonthAdd(anchorIso, n) {
  const [y, m] = anchorIso.split("-").map(Number);
  return localIsoDay(new Date(y, m - 1 + n, 1));
}
// 42 Zellen (6 Wochen), Montag zuerst, auch Tage aus dem Nachbarmonat für volle Wochen — wie die
// frühere Kalenderseite.
function planMonthGridDays(anchorIso) {
  const [y, m] = anchorIso.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const startOffset = (first.getDay() + 6) % 7; // 0 = Montag
  const gridStart = new Date(y, m - 1, 1 - startOffset);
  return Array.from({ length: 42 }, (_, i) => new Date(gridStart.getTime() + i * 86400000));
}

// --- Ticketliste: kleiner Hinweis unter dem Titel ------------------------------------------------
// „Termin Mo 14:00 · Bernd Keller" — innerhalb der nächsten sechs Tage reicht der Wochentag,
// danach steht das Datum dabei, sonst wäre „Mo" mehrdeutig.
function nextAppointmentHtml(t) {
  if (!t || !t.nextAppointmentAt) return "";
  const soon = t.nextAppointmentAt - Date.now() < 6 * 24 * 3600 * 1000;
  const when = soon ? `${APPT_WEEKDAYS[new Date(t.nextAppointmentAt).getDay()]} ${apptClock(t.nextAppointmentAt)}` : `${apptDayShort(t.nextAppointmentAt)} ${apptClock(t.nextAppointmentAt)}`;
  return `<span class="next-appt">${PLAN_CAL_ICON}Termin ${escapeHtml(when)}${t.nextAppointmentWho ? ` · ${escapeHtml(t.nextAppointmentWho)}` : ""}</span>`;
}

// --- Verlauf -------------------------------------------------------------------------------------
function appointmentEventText(e) {
  const p = e.payload || {};
  const span = p.startsAt && p.endsAt ? apptSpan(p) : "";
  const who = p.userName || p.username || p.teamName || "";
  const tail = `${span}${who ? ` · ${who}` : ""}${p.location ? ` (${apptLocationWord(p.location)})` : ""}`;
  if (e.kind === "appointment_added") return `Termin geplant: ${tail}`;
  if (e.kind === "appointment_deleted") return `Termin gelöscht: ${tail}`;
  const from = p.from || {};
  if (from.status && from.status !== p.status) return `Termin ${(APPT_STATUS[p.status] || { word: p.status }).word}: ${tail}`;
  if (from.startsAt && (from.startsAt !== p.startsAt || from.endsAt !== p.endsAt)) return `Termin verschoben: ${apptSpan(from)} → ${tail}`;
  if ((from.username || null) !== (p.username || null)) return `Termin umgeplant: ${from.userName || from.username || "Gruppe"} → ${tail}`;
  return `Termin geändert: ${tail}`;
}

// --- Karte „Planung" in der Ticketakte -----------------------------------------------------------
function mayEditAppointment(a) {
  return can("tickets.planen") || (a.createdBy && a.createdBy === me.username) || (a.username && a.username === me.username);
}

function appointmentItemHtml(a) {
  const conflict = a.conflictCount > 0
    ? `<span class="badge badge-warn appt-conflict" title="Der Techniker hat zur selben Zeit einen anderen Termin">! Überschneidung${a.conflictCount > 1 ? ` (${a.conflictCount})` : ""}</span>`
    : "";
  const actions = mayEditAppointment(a) ? `<div class="more-menu">
      <button type="button" class="btn-icon" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="apm-${a.id}" aria-label="Aktionen für den Termin ${escapeHtml(apptSpan(a))}">${DOTS_ICON}</button>
      <div class="menu more-menu-list" id="apm-${a.id}" role="menu" hidden>
        <button type="button" class="menu-item" role="menuitem" data-appt-edit="${a.id}">Bearbeiten</button>
        ${a.status !== "erledigt" ? `<button type="button" class="menu-item" role="menuitem" data-appt-status="erledigt" data-id="${a.id}">Erledigt</button>` : ""}
        ${a.status !== "abgesagt" ? `<button type="button" class="menu-item" role="menuitem" data-appt-status="abgesagt" data-id="${a.id}">Absagen</button>` : ""}
        ${a.status !== "geplant" ? `<button type="button" class="menu-item" role="menuitem" data-appt-status="geplant" data-id="${a.id}">Wieder auf geplant</button>` : ""}
        <button type="button" class="menu-item is-danger" role="menuitem" data-appt-del="${a.id}">Löschen</button>
      </div>
    </div>` : "";
  return `<li class="appt-item is-${escapeHtml(a.status)}">
    <div class="appt-main">
      <p class="appt-when"><strong>${escapeHtml(apptDayLong(a.startsAt))}</strong> <span class="appt-clock">${apptClock(a.startsAt)}–${localIsoDay(new Date(a.startsAt)) === localIsoDay(new Date(a.endsAt - 1)) ? "" : `${escapeHtml(apptDayShort(a.endsAt))} `}${apptClock(a.endsAt)}</span></p>
      <p class="appt-who">${escapeHtml(a.userName || a.username || "")}${a.teamName ? teamBadgeHtml(a.teamName) : ""}${!a.username && !a.teamName ? '<span class="muted">Gruppe gelöscht</span>' : ""} <span class="muted">· ${apptLocationWord(a.location)}</span></p>
      <p class="appt-state">${apptStatusHtml(a.status)} ${conflict}</p>
      ${a.note ? `<p class="appt-note">${escapeHtml(a.note)}</p>` : ""}
    </div>
    <div class="appt-actions no-print">
      ${a.status === "erledigt" ? `<button type="button" class="btn btn-secondary btn-sm" data-appt-log="${a.id}">${PLUS_ICON} Als Tätigkeit erfassen</button>` : ""}
      ${actions}
    </div>
  </li>`;
}

function appointmentCardHtml(t) {
  const list = t.appointments || [];
  return `<section class="card" id="planning" data-fold="planning" aria-labelledby="h-plan">
    <div class="card-head"><h2 class="card-title" id="h-plan">Planung <span class="muted">(${list.length})</span></h2></div>
    <div class="appt-toolbar no-print">
      <button type="button" class="btn btn-secondary btn-sm" id="appt-new">${PLAN_CAL_ICON} Termin planen</button>
      <a class="btn btn-ghost btn-sm" href="#/planung">Wochenplan</a>
    </div>
    ${list.length === 0 ? '<p class="muted appt-empty">Noch kein Termin geplant.</p>' : `<ul class="appt-list">${list.map(appointmentItemHtml).join("")}</ul>`}
  </section>`;
}

// Meldet eine Überschneidung nach dem Speichern — mit Zeichen und Wort, nicht nur als Farbe.
// Kein "! " im Text (Review-Nachbesserung): flash(…, "warn") ruft stackDialog.warn() auf, das
// setzt das Zeichen selbst — stand hier doppelt ("! ! Überschneidung: …").
function flashAppointmentConflicts(conflicts, okText) {
  if (conflicts && conflicts.length) {
    const list = conflicts.slice(0, 3).map((c) => `T-${c.ticketNumber} ${apptClock(c.startsAt)}–${apptClock(c.endsAt)}`).join(", ");
    flash(`Überschneidung: ${conflicts[0].userName || "Der Techniker"} hat zur selben Zeit schon ${conflicts.length === 1 ? "einen Termin" : `${conflicts.length} Termine`} (${list}${conflicts.length > 3 ? ", …" : ""}). ${okText}`, "warn");
  } else flash(okText);
}

function wireAppointmentCard(t) {
  const section = document.getElementById("planning");
  if (!section) return;
  const byId = (id) => (t.appointments || []).find((a) => a.id === Number(id));
  section.querySelector("#appt-new")?.addEventListener("click", () => openAppointmentDialog({ ticket: t }));
  section.addEventListener("click", async (ev) => {
    const edit = ev.target.closest("[data-appt-edit]");
    const st = ev.target.closest("[data-appt-status]");
    const del = ev.target.closest("[data-appt-del]");
    const log = ev.target.closest("[data-appt-log]");
    if (edit) openAppointmentDialog({ ticket: t, appointment: byId(edit.dataset.apptEdit) });
    else if (st) {
      if (st.dataset.apptStatus === "abgesagt") {
        const a = byId(st.dataset.id);
        const who = a && (a.userName || a.username || a.teamName) ? ` (${apptWho(a)})` : "";
        if (!(await confirmDialog(`Termin${a ? " " + apptSpan(a) : ""}${who} absagen? Der eingeplante Techniker wird benachrichtigt.`, "Absagen"))) return;
      }
      try {
        const r = await api(`/api/appointments/${st.dataset.id}`, { method: "PATCH", body: { status: st.dataset.apptStatus } });
        flashAppointmentConflicts(r.conflicts, `Termin ${APPT_STATUS[st.dataset.apptStatus].word}.`);
        render();
      } catch (err) {
        flash(err.message, "warn");
        render();
      }
    } else if (del) {
      const a = byId(del.dataset.apptDel);
      if (!a || !(await confirmDialog(`Termin ${apptSpan(a)} (${apptWho(a)}) löschen?`))) return;
      try {
        await api(`/api/appointments/${a.id}`, { method: "DELETE" });
        flash("Termin gelöscht.");
      } catch (err) {
        flash(err.message, "warn");
      }
      render();
    } else if (log) {
      const a = byId(log.dataset.apptLog);
      if (a) openActivityFromAppointment(t, a);
    }
  });
}

// „Als Tätigkeit erfassen": Tätigkeitsdialog mit Datum, Von/Bis, Dauer, Mitarbeiter und Ort aus dem
// Termin. Über Mitternacht bleibt Von/Bis leer (die Tätigkeit kennt nur einen Tag), die Dauer steht.
function openActivityFromAppointment(t, a) {
  const minutes = Math.round((a.endsAt - a.startsAt) / 60000);
  const sameDay = localIsoDay(new Date(a.startsAt)) === localIsoDay(new Date(a.endsAt - 1)) && apptClock(a.endsAt) !== "00:00";
  openActivityDialog({
    ticketId: t.id,
    ticketLabel: `${t.label} · ${t.title}`,
    prefill: {
      minutes,
      workedOn: localIsoDay(new Date(a.startsAt)),
      startedAt: sameDay ? apptClock(a.startsAt) : "",
      endedAt: sameDay ? apptClock(a.endsAt) : "",
      author: a.username || me.username,
      location: a.location,
      note: `aus Termin ${apptSpan(a)}`,
    },
    onSaved: () => { flash("Tätigkeit aus dem Termin erfasst."); render(); },
  });
}

// --- Dialog „Termin planen" / „Termin bearbeiten" ------------------------------------------------
function apptTechOptionsHtml(selected) {
  const list = usersCache.length ? usersCache : [{ username: me.username, name: me.name }];
  const known = list.some((u) => u.username === selected);
  return `<option value="">— nur Gruppe —</option>` +
    (selected && !known ? `<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option>` : "") +
    list.map((u) => `<option value="${escapeHtml(u.username)}" ${u.username === selected ? "selected" : ""}>${escapeHtml(u.name || u.username)}${u.username === me.username ? " (ich)" : ""}</option>`).join("");
}

async function openAppointmentDialog({ ticket, appointment = null, onSaved = null, prefill = null }) {
  await Promise.all([usersCache.length ? null : loadUsers().catch(() => []), teamsCache.length ? null : loadTeams().catch(() => [])]);
  const a = appointment;
  // Vorschlag für einen neuen Termin: nächste volle Stunde, eine Stunde lang, beim Zuständigen des
  // Tickets (sonst bei mir); hat das Ticket nur eine Gruppe, gilt der Termin der Gruppe.
  const nextHour = new Date();
  nextHour.setMinutes(0, 0, 0);
  nextHour.setHours(nextHour.getHours() + 1);
  // `prefill` (Dispositionstafel, dispatch.js): Zeit und Techniker des Zieldrops bzw. des Vorschlags.
  const pre = !a && prefill ? prefill : null;
  const startsAt = a ? a.startsAt : pre && pre.startsAt ? pre.startsAt : nextHour.getTime();
  const endsAt = a ? a.endsAt : pre && pre.endsAt ? pre.endsAt : startsAt + 3600 * 1000;
  const tech = a ? a.username || "" : pre && pre.username ? pre.username : ticket.assignee || (ticket.teamId ? "" : me.username);
  const teamId = a ? a.teamId || "" : pre && pre.username ? "" : ticket.assignee ? "" : ticket.teamId || "";
  const overlay = openDialog(`
    <h2>${a ? "Termin bearbeiten" : "Termin planen"}</h2>
    <p class="muted">${escapeHtml(`${ticket.label} · ${ticket.title}`)}</p>
    <form id="apd-form" class="stack" novalidate>
      <div class="field-row">
        ${field('<label for="apd-date">Datum <span aria-hidden="true">*</span></label>', `<input id="apd-date" type="date" required value="${localIsoDay(new Date(startsAt))}">`)}
        ${field('<label for="apd-from">Von <span aria-hidden="true">*</span></label>', `<input id="apd-from" type="time" required step="300" value="${apptClock(startsAt)}">`)}
        ${field('<label for="apd-to">Bis <span aria-hidden="true">*</span></label>', `<input id="apd-to" type="time" required step="300" value="${apptClock(endsAt)}">`)}
      </div>
      <p class="hint" id="apd-span-hint">Endet „Bis" vor „Von", gilt der Folgetag (z. B. Nachtarbeit 22:00–02:00). Höchstens 24 Stunden.</p>
      <div class="cluster" role="group" aria-label="Dauer setzen"><span class="chip-group-label">Dauer</span>${[30, 60, 90, 120, 240].map((m) => `<button type="button" class="btn btn-ghost btn-sm" data-apd-dur="${m}">${m < 60 ? `${m} Min` : `${m / 60} Std`}</button>`).join("")}</div>
      <p class="callout callout-warn" id="apd-warn" role="status" hidden></p>
      <div class="field-row">
        ${field('<label for="apd-user">Techniker</label>', `<select id="apd-user">${apptTechOptionsHtml(tech)}</select>`)}
        ${teamsCache.length ? field('<label for="apd-team">Gruppe</label>', `<select id="apd-team">${teamOptionsHtml(teamId, { empty: "— keine Gruppe —" })}</select>`) : ""}
      </div>
      <div class="field-row">
        ${locationFieldHtml("apd", a ? a.location : "vor_ort")}
        ${a ? field('<label for="apd-status">Status</label>', `<select id="apd-status">${Object.entries(APPT_STATUS).map(([k, s]) => `<option value="${k}" ${a.status === k ? "selected" : ""}>${s.sign} ${s.word}</option>`).join("")}</select>`, '<span class="hint">Gilt mit „Fertig“ (Absagen benachrichtigt sofort).</span>') : ""}
      </div>
      ${field('<label for="apd-note">Notiz</label>', `<textarea id="apd-note" rows="2" maxlength="2000" placeholder="z. B. Ansprechpartner, Zugang, mitzubringen">${escapeHtml(a && a.note ? a.note : "")}</textarea>`)}
      <p class="field-error form-error" hidden></p>
      ${a
        ? `<div class="actions"><span class="autosave-status" id="apd-status-line" role="status" aria-live="polite">Änderungen werden automatisch gespeichert.</span><span class="spacer"></span><button type="submit" class="btn btn-primary">Fertig</button></div>`
        : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Termin planen</button></div>`}
    </form>
  `);
  // Liest die Felder und prüft sie (ablehnend): { error } oder { body }.
  const readAppointment = () => {
    const val = (id) => overlay.querySelector(`#${id}`)?.value ?? "";
    const date = val("apd-date");
    const from = val("apd-from");
    const to = val("apd-to");
    if (!date || !from || !to) return { error: "Datum, Von und Bis angeben." };
    const start = new Date(`${date}T${from}:00`).getTime();
    let end = new Date(`${date}T${to}:00`).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end)) return { error: "Datum oder Uhrzeit ungültig." };
    if (end <= start) end = new Date(`${planAddDays(date, 1)}T${to}:00`).getTime();
    const username = val("apd-user");
    const team = val("apd-team");
    if (!username && !team) return { error: "Techniker oder Gruppe wählen." };
    const loc = overlay.querySelector('input[name="apd-loc"]:checked');
    const body = {
      startsAt: start,
      endsAt: end,
      username: username || null,
      teamId: team ? Number(team) : null,
      location: loc ? loc.value : "vor_ort",
      note: val("apd-note").trim(),
    };
    if (a) body.status = val("apd-status") || a.status;
    return { body };
  };

  // Dauer-Knöpfe setzen „Bis" ab „Von"; die Hinweise (Überschneidung, Abwesenheit, außerhalb der
  // Geschäftszeit) fragt der Server ab, bevor gespeichert wird — sie blockieren nie.
  overlay.querySelectorAll("[data-apd-dur]").forEach((b) => b.addEventListener("click", () => {
    const from = overlay.querySelector("#apd-from").value;
    const date = overlay.querySelector("#apd-date").value;
    if (!from || !date) return;
    const end = new Date(new Date(`${date}T${from}:00`).getTime() + Number(b.dataset.apdDur) * 60000);
    overlay.querySelector("#apd-to").value = apptClock(end.getTime());
    overlay.querySelector("#apd-to").dispatchEvent(new Event("input", { bubbles: true }));
  }));
  let warnTimer = null;
  let warnSeq = 0;
  const checkWarn = () => {
    clearTimeout(warnTimer);
    warnTimer = setTimeout(async () => {
      const box = overlay.querySelector("#apd-warn");
      const r = readAppointment();
      if (!box) return;
      if (r.error) { box.hidden = true; return; }
      const mine = ++warnSeq;
      try {
        const res = await api("/api/dispatch/check", { method: "POST", body: { startsAt: r.body.startsAt, endsAt: r.body.endsAt, username: r.body.username, excludeId: a ? a.id : null } });
        if (mine !== warnSeq || !box.isConnected) return;
        box.hidden = !res.warnings.length;
        box.innerHTML = res.warnings.map((w) => `<span class="disp-warn-line">! ${escapeHtml(w.text)}</span>`).join("<br>");
      } catch { box.hidden = true; }
    }, 250);
  };
  ["apd-date", "apd-from", "apd-to", "apd-user"].forEach((id) => overlay.querySelector(`#${id}`)?.addEventListener("input", checkWarn));
  checkWarn();

  // Bestehender Termin: jede Änderung speichert sich selbst (Nutzerwunsch 2026-09-29). Der Server
  // fasst Änderungen desselben Termins im Verlauf zusammen und benachrichtigt den Techniker nicht
  // bei jedem Zwischenstand.
  if (a) {
    let lastResult = null;
    wireAutosaveDialog(overlay, "#apd-form", {
      validate: () => readAppointment().error || "",
      // Der Status (Absagen benachrichtigt sofort) wird erst mit „Fertig" mitgeschickt.
      deferred: "#apd-status",
      save: async ({ final }) => {
        const body = readAppointment().body;
        if (!final) delete body.status;
        lastResult = await api(`/api/appointments/${a.id}`, { method: "PATCH", body, headers: { "X-Autosave": "1" } });
        // Überschneidungen sind erlaubt, aber sichtbar: gleich im Dialog, nicht erst beim Schließen.
        const hint = overlay.querySelector("#apd-span-hint");
        if (hint) hint.textContent = lastResult.conflicts && lastResult.conflicts.length
          ? `Achtung: überschneidet sich mit ${lastResult.conflicts.length} anderen Termin(en) dieser Person.`
          : "Endet „Bis“ vor „Von“, gilt der Folgetag (z. B. Nachtarbeit 22:00–02:00). Höchstens 24 Stunden.";
      },
      afterClose: () => {
        flashAppointmentConflicts(lastResult && lastResult.conflicts, "Termin gespeichert.");
        if (onSaved) onSaved(lastResult);
        else render();
      },
    });
    return;
  }

  wireDialogForm(overlay, "#apd-form", async () => {
    const r0 = readAppointment();
    if (r0.error) { showFormError(overlay, r0.error); return; }
    const r = await api(`/api/tickets/${ticket.id}/appointments`, { method: "POST", body: r0.body });
    overlay.remove();
    flashAppointmentConflicts(r.conflicts, `Termin ${apptSpan(r.appointment)} geplant.`);
    if (onSaved) onSaved(r);
    else render();
  });
}

// --- Wochenansicht (#/planung) ------------------------------------------------------------------
const PLAN_FILTER_KEY = "tickets.planning.filter.v1";
let planWeekStart = null;
// Woche/Monat-Umschalter (F5, Fix-Runde): "YYYY-MM-01" des angezeigten Monats, unabhängig von
// `planWeekStart` — ein Wechsel der Ansicht merkt sich beide Positionen getrennt.
let planMonthAnchor = null;
// Merkt die Auswahl auch dann für diese Sitzung, wenn localStorage gesperrt ist (privates Fenster).
let planFilterMem = null;

function planFilterLoad() {
  if (planFilterMem) return new Set(planFilterMem);
  try {
    const raw = JSON.parse(localStorage.getItem(PLAN_FILTER_KEY) || "[]");
    planFilterMem = Array.isArray(raw) ? raw.filter((k) => typeof k === "string").slice(0, 100) : [];
  } catch {
    planFilterMem = [];
  }
  return new Set(planFilterMem);
}
function planFilterSave(set) {
  planFilterMem = [...set];
  try { localStorage.setItem(PLAN_FILTER_KEY, JSON.stringify(planFilterMem)); } catch { /* nur diese Sitzung */ }
}

// Zeilenschlüssel eines Termins: Person, sonst Gruppe, sonst „ohne Zuordnung" (Gruppe gelöscht).
function planRowKey(a) {
  if (a.username) return `user:${a.username}`;
  if (a.teamId != null) return `team:${a.teamId}`;
  return "none";
}

function planCardHtml(a, { withWho = false, draggable = false } = {}) {
  const s = APPT_STATUS[a.status] || APPT_STATUS.geplant;
  const prio = a.priority === "hoch" || a.priority === "kritisch" ? `<span class="plan-prio" title="Priorität ${escapeHtml(PRIORITY_LABELS[a.priority])}">${PRIORITY_SIGN[a.priority]}<span class="sr-only"> Priorität ${escapeHtml(PRIORITY_LABELS[a.priority])}</span></span>` : "";
  const title = a.ticketTitle.length > 48 ? `${a.ticketTitle.slice(0, 46)}…` : a.ticketTitle;
  const drag = draggable && mayEditAppointment(a) ? ` draggable="true" data-appt-id="${a.id}"` : "";
  return `<a class="plan-card is-${escapeHtml(a.status)}"${drag} href="#/tickets/${a.ticketId}" title="${escapeHtml(`${a.ticketLabel} · ${a.ticketTitle} · ${s.word}`)}">
    <span class="plan-card-top"><span class="plan-card-time">${apptClock(a.startsAt)}–${apptClock(a.endsAt)}</span><span class="plan-card-status" aria-hidden="true">${s.sign}</span><span class="sr-only">${s.word}</span>${prio}</span>
    <span class="plan-card-ticket"><strong>${escapeHtml(a.ticketLabel)}</strong> · ${escapeHtml(a.customerName || "—")}</span>
    <span class="plan-card-title">${escapeHtml(title)}</span>
    <span class="plan-card-meta">${apptLocationWord(a.location)}${withWho ? ` · ${escapeHtml(apptWho(a))}` : ""}</span>
  </a>`;
}

// Wartungen als Ebene (Task 11, Entscheidung Spec 2026-09-28 #2): dieselbe Quelle wie die frühere
// eigene Kalenderseite (#/kalender, `/api/recurring/calendar`), zuschaltbar über „Wartungen
// einblenden" statt einer eigenen Seite. Zugeordnete Wartungen stehen in der Zeile ihres
// Zuständigen (Fix-Runde F5: respektiert den Zuständig-Filter wie ein normaler Termin), nur
// Wartungen ohne Zuständigen bleiben in einer eigenen Sammelzeile; kein Ziehen.
function wartungRowKey(e) {
  return e.assignee ? `user:${e.assignee}` : "wartungen";
}
function wartungCardHtml(e) {
  return `<a class="plan-card is-wartung" href="#/wartungsplaene?plan=${e.recurringId}" title="${escapeHtml(`Wartung: ${e.title} · ${e.customerName} · ${e.rhythm}`)}">
    <span class="plan-card-top"><span class="plan-card-time">Wartung</span></span>
    <span class="plan-card-ticket">${escapeHtml(e.customerName || "—")}</span>
    <span class="plan-card-title">${escapeHtml(e.title)}</span>
  </a>`;
}
// Kompakte Zeile für die Monatsansicht (F5: „nichts vom alten Wartungskalender darf fehlen" —
// dessen Monatsraster zeigte Wartungen genau so, als schmale klickbare Zeile je Tag).
function planMonthEntryHtml(kind, item) {
  if (kind === "wartung") {
    return `<a class="plan-month-event is-wartung" href="#/wartungsplaene?plan=${item.recurringId}" title="${escapeHtml(`Wartung: ${item.title} · ${item.customerName || "—"} · ${item.rhythm}`)}">Wartung: ${escapeHtml(item.customerName || item.title)}</a>`;
  }
  const s = APPT_STATUS[item.status] || APPT_STATUS.geplant;
  return `<a class="plan-month-event is-${escapeHtml(item.status)}" href="#/tickets/${item.ticketId}" title="${escapeHtml(`${item.ticketLabel} · ${item.ticketTitle} · ${s.word}`)}">${apptClock(item.startsAt)} ${s.sign} ${escapeHtml(item.ticketLabel)}</a>`;
}

// Ansicht in der Adresse (`view=`, eingebaut oder eigen — render() hat ihren Filter schon gesetzt):
// die Planung zeigt die Zeilen ihrer Personen und Gruppen, ohne Zuständigkeit alle (Review 2026-10-01,
// Befund 1). null = keine Ansicht, dann gilt der Umfang bzw. die gemerkte Auswahl wie bisher.
function planRowsOfView() {
  if (!(new URLSearchParams(currentQuery || "").get("view") || "").trim()) return null;
  return new Set([...splitList(ticketFilter.assignee).map((u) => `user:${u}`), ...splitList(ticketFilter.teamId).map((id) => `team:${id}`)]);
}
// Zeilen der Planung und Tafel. Fix-Runde 1, M-2: der Umfang der Adresse (bzw. eine Ansicht) wählt die
// Zeilen vor — „mir" die eigene, „gruppen" die eigenen Gruppen, „alle" alle. Seit dem Umbau 2026-10-01 nur
// beim Wechsel des Umfangs und als gemerkte Auswahl: vorher setzte jeder Neuaufbau ihn wieder durch, und die
// „Zeigen"-Chips blieben unter einer Adresse mit umfang= (alle Einträge der Seitenleiste) wirkungslos.
// Ohne umfang=/view= gilt die gemerkte Auswahl wie bisher.
let planScopeKey = null;
function planSelection({ usersOnly = false } = {}) {
  const viewKey = (new URLSearchParams(currentQuery || "").get("view") || "").trim();
  const key = `${currentUmfang || ""}|${viewKey}`;
  let selected = planFilterLoad();
  if (key !== planScopeKey) {
    planScopeKey = key;
    let scoped = planRowsOfView();
    if (!scoped && currentUmfang === "mir" && me.username) scoped = new Set([`user:${me.username}`]);
    else if (!scoped && currentUmfang === "gruppen") scoped = new Set((me.teamIds || []).map((id) => `team:${id}`));
    else if (!scoped && currentUmfang === "alle") scoped = new Set();
    if (scoped) { selected = scoped; planFilterSave(selected); }
  }
  return usersOnly ? new Set([...selected].filter((k) => k.startsWith("user:"))) : selected;
}
// Filter der Auswahl, die es für Termine nicht gibt (Priorität, SLA …): ein Satz statt stiller Abweichung.
function planSelectionNote() {
  const sel = boardSelection(ticketFilter, {});
  // „Nicht zugewiesen" (Leiste) meint Tickets ohne Zuständigen — ein Termin hat immer eine Person oder Gruppe
  // (Live-Check 2026-10-01, B1).
  const words = [ticketFilter.unassigned === "1" ? "Nicht zugewiesen" : "", sel.note].filter(Boolean).join(" · ");
  return words ? `<p class="hint plan-hint">Termine je Person — nicht angewandt: ${escapeHtml(words)} (gilt in Liste und Board).</p>` : "";
}

async function renderPlanning() {
  // „Meine Gruppen" ohne Mitgliedschaft (Navigation Welle 3, Review Focus 4): wie Liste/Board ein
  // Hinweis statt einer leeren Woche ohne Erklärung.
  if (scopeNoTeams) {
    view.innerHTML = groupsEmptyStateHtml();
    return;
  }
  const qp0 = new URLSearchParams(currentQuery || "");
  // Ansicht „Tafel" (Disposition, dispatch.js): eigene Seite mit Ticketliste, Ziehen und Hinweisen.
  if (qp0.get("ansicht") === "tafel") return renderDispatch();
  const wartungenOn = qp0.get("wartungen") === "1";
  // Woche/Monat-Umschalter (F5, Fix-Runde: „nichts vom alten Wartungskalender darf fehlen" — der
  // hatte eine Monatsansicht). `?ansicht=monat`, Vorgabe Woche.
  const monthView = qp0.get("ansicht") === "monat";
  if (!planWeekStart) planWeekStart = planMonday(todayIso());
  if (!planMonthAnchor) planMonthAnchor = planMonthAnchorFor(planWeekStart, todayIso());
  const monthAnchorAtRender = planMonthAnchor; // vor einer Navigation gemerkt, für den Fokus danach
  const { from, to } = monthView ? planMonthBounds(planMonthAnchor) : { from: planWeekStart, to: planAddDays(planWeekStart, 6) };
  // Kunde oben in der Shell filtert Woche/Monat wie Liste und Board (Navigation Welle 3).
  const params = { from, to };
  if (contextCustomerId) params.customerId = contextCustomerId;
  const [data, wartungenData] = await Promise.all([
    api(`/api/appointments?${new URLSearchParams(params)}`),
    wartungenOn
      ? api(`/api/recurring/calendar?${new URLSearchParams({ from, to, ...(contextCustomerId ? { customer: contextCustomerId } : {}) })}`).catch(() => ({ events: [] }))
      : Promise.resolve({ events: [] }),
    usersCache.length ? null : loadUsers().catch(() => []),
    teamsCache.length ? null : loadTeams().catch(() => []),
  ]);
  const appts = data.appointments || [];
  const wartungen = wartungenData.events || [];
  const selected = planSelection();
  const days = []; // ISO-Tage im Zeitraum, Montag zuerst (7 in der Woche, 28–31 im Monat).
  for (let d = from; d <= to; d = planAddDays(d, 1)) days.push(d);
  const today = todayIso();

  // Zähler je Zeile (für die Chips) über ALLE Termine/Wartungen des Zeitraums — gefiltert wird
  // erst danach. Wartungen respektieren so denselben Zuständig-Filter wie ein normaler Termin
  // (Fix-Runde F5): sie zählen unter der Zeile ihres Zuständigen, nicht mehr separat.
  const counts = new Map([["all", appts.length]]);
  for (const a of appts) counts.set(planRowKey(a), (counts.get(planRowKey(a)) || 0) + 1);
  if (wartungenOn) for (const e of wartungen) counts.set(wartungRowKey(e), (counts.get(wartungRowKey(e)) || 0) + 1);

  // Zeilen: „Meine" immer; Personen mit Terminen im Zeitraum; je Gruppe eine Zeile für ihre
  // Gruppentermine (ohne Person); Zuständige einer Wartung, falls noch keine eigene Zeile (auch
  // ohne Termin); Wartungen ohne Zuständigen als Sammelzeile. Ein gewählter Filter schränkt auf
  // die gewählten Zeilen ein.
  const names = new Map(usersCache.map((u) => [u.username, u.name || u.username]));
  for (const a of appts) if (a.username && a.userName) names.set(a.username, a.userName);
  const rows = [];
  if (me.username) rows.push({ key: `user:${me.username}`, label: `Meine (${names.get(me.username) || me.name || me.username})` });
  const people = [...new Set(appts.filter((a) => a.username && a.username !== me.username).map((a) => a.username))]
    .sort((x, y) => (names.get(x) || x).localeCompare(names.get(y) || y, "de"));
  for (const u of people) rows.push({ key: `user:${u}`, label: names.get(u) || u });
  const teamIds = [...new Set(appts.filter((a) => !a.username && a.teamId != null).map((a) => a.teamId))];
  for (const id of teamIds) {
    const team = teamsCache.find((x) => x.id === id);
    rows.push({ key: `team:${id}`, label: `Gruppe ${team ? team.name : appts.find((a) => a.teamId === id).teamName || id}`, isTeam: true });
  }
  if (appts.some((a) => planRowKey(a) === "none")) rows.push({ key: "none", label: "Ohne Zuordnung", isTeam: true });
  if (wartungenOn) {
    const wAssignees = [...new Set(wartungen.filter((e) => e.assignee).map((e) => e.assignee))];
    for (const u of wAssignees) if (!rows.some((r) => r.key === `user:${u}`)) rows.push({ key: `user:${u}`, label: names.get(u) || u });
    if (wartungen.some((e) => !e.assignee) && !rows.some((r) => r.key === "wartungen")) rows.push({ key: "wartungen", label: "Wartungen ohne Zuständigen", isTeam: true });
  }
  // Gewählte Personen/Gruppen ohne Termine im Zeitraum trotzdem zeigen — sonst wirkte der Filter kaputt.
  for (const key of selected) {
    if (rows.some((r) => r.key === key)) continue;
    if (key.startsWith("user:")) rows.push({ key, label: names.get(key.slice(5)) || key.slice(5) });
    else if (key.startsWith("team:")) {
      const team = teamsCache.find((x) => String(x.id) === key.slice(5));
      if (team) rows.push({ key, label: `Gruppe ${team.name}`, isTeam: true });
    }
  }
  const shownRows = selected.size ? rows.filter((r) => selected.has(r.key)) : rows;
  const shownKeys = new Set(shownRows.map((r) => r.key));
  const shown = appts.filter((a) => shownKeys.has(planRowKey(a)));
  const shownWartungen = wartungenOn ? wartungen.filter((e) => shownKeys.has(wartungRowKey(e))) : [];
  // Woche/Monat zeigen abgesagte Termine durchgestrichen mit; die Tafel lässt sie weg — beide Zahlen sagen es
  // (Nachtest 2026-10-01, N2: 16 hier, 14 dort ohne Erklärung).
  const cancelledShown = shown.filter((a) => a.status === "abgesagt").length;

  // Tag-Schlüssel eines Zeitpunkts (ISO-Tag statt Index — Woche UND Monat nutzen dieselbe Logik).
  // Termine über Mitternacht oder knapp vor dem Zeitraum landen auf dem ersten sichtbaren Tag.
  const dayKeyOf = (ts) => {
    const iso = localIsoDay(new Date(ts));
    if (days.includes(iso)) return iso;
    return ts < planDayDate(from).getTime() ? days[0] : null;
  };
  const cell = new Map(); // "rowKey|iso" → Termine (Wochentabelle je Techniker/Gruppe)
  for (const a of shown) {
    const key = dayKeyOf(a.startsAt);
    if (!key) continue;
    const k = `${planRowKey(a)}|${key}`;
    if (!cell.has(k)) cell.set(k, []);
    cell.get(k).push(a);
  }
  const wartungCell = new Map();
  if (wartungenOn) {
    for (const e of shownWartungen) {
      const key = dayKeyOf(e.at);
      if (!key) continue;
      const k = `${wartungRowKey(e)}|${key}`;
      if (!wartungCell.has(k)) wartungCell.set(k, []);
      wartungCell.get(k).push(e);
    }
  }
  // Je Tag ALLE sichtbaren Termine/Wartungen zusammen (Mobil-Tagesliste und Monatsraster brauchen
  // keine Zeilenaufteilung nach Techniker).
  const apptByIso = new Map();
  for (const a of shown) {
    const key = dayKeyOf(a.startsAt);
    if (!key) continue;
    if (!apptByIso.has(key)) apptByIso.set(key, []);
    apptByIso.get(key).push(a);
  }
  const wartungByIso = new Map();
  for (const e of shownWartungen) {
    const key = dayKeyOf(e.at);
    if (!key) continue;
    if (!wartungByIso.has(key)) wartungByIso.set(key, []);
    wartungByIso.get(key).push(e);
  }

  const chip = (key, label) => barChipHtml(key, label, counts.get(key) || 0, key === "all" ? selected.size === 0 : selected.has(key));
  // Wie in der Ticketliste: nur Personen, die im Service Desk arbeiten, gewählt sind oder im
  // Zeitraum Termine haben — Test- und Zweitkonten bleiben draußen.
  const others = usersCache.filter((u) => u.username !== me.username
    && (u.workCount > 0 || selected.has(`user:${u.username}`) || (counts.get(`user:${u.username}`) || 0) > 0));
  const teams = teamsCache.filter((t) => t.active || selected.has(`team:${t.id}`));
  const dayHead = (iso) => {
    const d = planDayDate(iso);
    const isToday = iso === today;
    return `${APPT_WEEKDAYS[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${isToday ? ' <span class="plan-today">heute</span>' : ""}`;
  };
  const week = planIsoWeek(from);
  const rangeText = `${planDayDate(from).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" })}–${planDayDate(to).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" })}`;
  const monthLabel = () => {
    const [y, m] = planMonthAnchor.split("-").map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString("de-DE", { month: "long", year: "numeric" });
  };
  const seg = (key, label) => {
    const on = key === "tafel" ? false : monthView === (key === "monat");
    return `<button type="button" class="seg-btn${on ? " is-active" : ""}" data-ansicht="${key}" aria-pressed="${on}">${label}</button>`;
  };

  const monthGridHtml = () => {
    const cellDays = planMonthGridDays(planMonthAnchor);
    return `<div class="plan-month"><div class="plan-month-weekdays">${APPT_WEEKDAYS.slice(1).concat(APPT_WEEKDAYS[0]).map((w) => `<div class="plan-month-weekday">${w}</div>`).join("")}</div>
    <div class="plan-month-days" aria-label="Termine und Wartungen ${monthLabel()}">
      ${cellDays.map((d) => {
        const iso = localIsoDay(d);
        const inRange = iso >= from && iso <= to;
        const isToday = iso === today;
        const entries = [
          ...(apptByIso.get(iso) || []).map((a) => planMonthEntryHtml("appt", a)),
          ...(wartungByIso.get(iso) || []).map((e) => planMonthEntryHtml("wartung", e)),
        ];
        return `<div class="plan-month-cell${inRange ? "" : " is-outside"}${isToday ? " is-today" : ""}">
          <div class="plan-month-cell-head">${d.getDate()}${isToday ? ' <span class="plan-today">heute</span>' : ""}</div>
          ${entries.join("")}
        </div>`;
      }).join("")}
    </div></div>`;
  };

  // Eine kompakte Werkzeugleiste (Umbau Arbeitsansichten 2026-09-30, tokens.css 11.8): Woche ·
  // Monat · Tafel, Zurück/Heute/Weiter mit dem Zeitraum, rechts „Wartungen einblenden" und die Zahl.
  // Liste · Board · Planung sind die Reiter unter dem Kopf.
  view.innerHTML = `
    <div class="list-toolbar is-dense plan-bar no-print">
      <div class="list-toolbar-filters">
        <div class="segmented" role="group" aria-label="Woche, Monat oder Tafel">${seg("woche", "Woche")}${seg("monat", "Monat")}${seg("tafel", "Tafel")}</div>
        <div class="plan-toolbar" role="group" aria-label="${monthView ? "Monat wählen" : "Woche wählen"}">
          <button type="button" class="btn btn-secondary btn-sm" id="plan-prev" aria-label="${monthView ? "Vormonat" : "Vorige Woche"}">${PLAN_PREV_ICON} Zurück</button>
          <button type="button" class="btn btn-secondary btn-sm" id="plan-today"${(monthView ? planMonthAnchor === `${today.slice(0, 7)}-01` : from === planMonday(today)) ? ' aria-pressed="true"' : ""}>Heute</button>
          <button type="button" class="btn btn-secondary btn-sm" id="plan-next" aria-label="${monthView ? "Folgemonat" : "Nächste Woche"}">Weiter ${PLAN_NEXT_ICON}</button>
          <h2 class="plan-week" id="plan-week" aria-live="polite">${monthView ? escapeHtml(monthLabel()) : `KW ${week} <span class="muted">· ${rangeText}</span>`}</h2>
        </div>
      </div>
      <div class="list-toolbar-actions">
        <label class="switch-line"><input type="checkbox" role="switch" id="plan-wartungen" ${wartungenOn ? "checked" : ""}> Wartungen einblenden</label>
      </div>
    </div>
    <div class="bar-row resp-bar plan-filter no-print" role="group" aria-label="Personen und Gruppen (Mehrfachauswahl)">
      <span class="chip-group-label">Zeigen</span>
      ${chip("all", "Alle")}
      ${me.username ? chip(`user:${me.username}`, "Meine") : ""}
      ${teams.length ? `<span class="bar-sep" aria-hidden="true"></span><span class="chip-group-label">Gruppen</span>${teams.map((t) => chip(`team:${t.id}`, t.name)).join("")}` : ""}
      ${others.length ? `<span class="bar-sep" aria-hidden="true"></span><span class="chip-group-label">Personen</span>${others.map((u) => chip(`user:${u.username}`, u.name || u.username)).join("")}` : ""}
    </div>
    ${planSelectionNote()}
    <div class="work-body is-fit plan-body">
    <p class="list-count" role="status"><strong>${shown.length}</strong> ${shown.length === 1 ? "Termin" : "Termine"}${monthView ? ` in ${monthLabel()}` : ` in KW ${week}`}${cancelledShown ? `, davon ${cancelledShown} abgesagt` : ""}${selected.size ? " (gefiltert)" : ""}${wartungenOn ? ` · ${shownWartungen.length} ${shownWartungen.length === 1 ? "Wartung" : "Wartungen"}` : ""}</p>
    ${shownRows.length === 0
      ? '<div class="empty-state"><h2>Niemand ausgewählt</h2><p>Oben „Alle" wählen oder eine Person/Gruppe.</p></div>'
      : monthView ? monthGridHtml() : `<div class="plan-scroll"><table class="plan-grid">
      <caption class="sr-only">Termine KW ${week}, ${rangeText}, je Techniker und Wochentag</caption>
      <thead><tr><th scope="col" class="plan-who-head">Techniker</th>${days.map((iso) => `<th scope="col" class="plan-day-head${iso === today ? " is-today" : ""}">${dayHead(iso)}</th>`).join("")}</tr></thead>
      <tbody>${shownRows.map((r) => `<tr class="${r.isTeam ? "is-team" : ""}">
        <th scope="row" class="plan-who">${escapeHtml(r.label)} <span class="chip-count">${counts.get(r.key) || 0}</span></th>
        ${days.map((iso, i) => {
          const apptList = cell.get(`${r.key}|${iso}`) || [];
          const wList = wartungCell.get(`${r.key}|${iso}`) || [];
          const cardsHtml = [...apptList.map((a) => `<li>${planCardHtml(a, { draggable: true })}</li>`), ...wList.map((e) => `<li>${wartungCardHtml(e)}</li>`)].join("");
          return `<td class="plan-cell${iso === today ? " is-today" : ""}" data-row="${escapeHtml(r.key)}" data-day="${i}">${cardsHtml ? `<ul class="plan-cards">${cardsHtml}</ul>` : '<span class="sr-only">frei</span>'}</td>`;
        }).join("")}
      </tr>`).join("")}</tbody>
    </table></div>
    <div class="plan-days">${days.map((iso) => {
      const list = apptByIso.get(iso) || [];
      const events = wartungByIso.get(iso) || [];
      return `<section class="plan-day${iso === today ? " is-today" : ""}" aria-labelledby="pd-${iso}">
        <h3 id="pd-${iso}">${dayHead(iso)}</h3>
        ${list.length ? `<ul class="plan-cards">${list.map((a) => `<li>${planCardHtml(a, { withWho: true })}</li>`).join("")}</ul>` : '<p class="muted">Keine Termine.</p>'}
        ${events.length ? `<ul class="plan-cards">${events.map((e) => `<li>${wartungCardHtml(e)}</li>`).join("")}</ul>` : ""}
      </section>`;
    }).join("")}</div>`}
    <p class="hint plan-hint">Termine werden in der Ticketakte unter „Planung" angelegt.${monthView ? "" : " In der Tabelle lässt sich ein Termin mit der Maus auf einen anderen Tag oder Techniker ziehen; die Ansicht „Tafel“ bietet zusätzlich Uhrzeiten, Ticketliste und Bedienung per Tastatur."} Zeichen: ${Object.values(APPT_STATUS).map((s) => `${s.sign} ${s.word}`).join(", ")}.</p>
    </div>
  `;

  document.getElementById("plan-wartungen").addEventListener("change", (e) => {
    const qp = new URLSearchParams(currentQuery || "");
    if (e.target.checked) qp.set("wartungen", "1"); else qp.delete("wartungen");
    navigate(`#/planung${qp.toString() ? `?${qp}` : ""}`);
  });
  view.querySelectorAll("[data-ansicht]").forEach((b) => b.addEventListener("click", () => {
    const qp = new URLSearchParams(currentQuery || "");
    if (b.dataset.ansicht === "monat" || b.dataset.ansicht === "tafel") qp.set("ansicht", b.dataset.ansicht); else qp.delete("ansicht");
    navigate(`#/planung${qp.toString() ? `?${qp}` : ""}`);
  }));

  // Über render(): Ladezustand, Fehleranzeige und Kopf kommen so vom selben Weg wie beim Reiterwechsel.
  const goWeek = (iso) => {
    planWeekStart = iso;
    render().then(() => document.getElementById(iso === planMonday(todayIso()) ? "plan-today" : iso < from ? "plan-prev" : "plan-next")?.focus());
  };
  const goMonth = (iso) => {
    planMonthAnchor = iso;
    render().then(() => document.getElementById(iso === `${todayIso().slice(0, 7)}-01` ? "plan-today" : iso < monthAnchorAtRender ? "plan-prev" : "plan-next")?.focus());
  };
  if (monthView) {
    document.getElementById("plan-prev").addEventListener("click", () => goMonth(planMonthAdd(planMonthAnchor, -1)));
    document.getElementById("plan-next").addEventListener("click", () => goMonth(planMonthAdd(planMonthAnchor, 1)));
    document.getElementById("plan-today").addEventListener("click", () => goMonth(`${todayIso().slice(0, 7)}-01`));
  } else {
    document.getElementById("plan-prev").addEventListener("click", () => goWeek(planAddDays(from, -7)));
    document.getElementById("plan-next").addEventListener("click", () => goWeek(planAddDays(from, 7)));
    document.getElementById("plan-today").addEventListener("click", () => goWeek(planMonday(todayIso())));
    wirePlanDragDrop(view, appts, days);
  }
  view.querySelectorAll(".plan-filter [data-key]").forEach((b) =>
    b.addEventListener("click", () => {
      const key = b.dataset.key;
      const next = planFilterLoad();
      if (key === "all") next.clear();
      else if (next.has(key)) next.delete(key);
      else next.add(key);
      planFilterSave(next);
      render().then(() => document.querySelector(`.plan-filter [data-key="${CSS.escape(key)}"]`)?.focus());
    })
  );
}

// Ziehen & Ablegen in der Wochentabelle: ein Termin wandert auf einen anderen Tag (gleiche Uhrzeit)
// und/oder in eine andere Zeile (Person bzw. Gruppe). Gespeichert wird über dasselbe PATCH wie im
// Dialog, also mit denselben Rechten, Überschneidungs-Hinweisen und Benachrichtigungen. Nur Termine,
// die man ändern darf, sind ziehbar; die Tagesliste für schmale Bildschirme bleibt ohne Ziehen.
function wirePlanDragDrop(root, appts, days) {
  const grid = root.querySelector(".plan-grid");
  if (!grid) return;
  const byId = new Map(appts.map((a) => [String(a.id), a]));
  let dragged = null;
  grid.addEventListener("dragstart", (ev) => {
    const card = ev.target.closest && ev.target.closest(".plan-card[data-appt-id]");
    if (!card) return;
    dragged = byId.get(card.dataset.apptId) || null;
    if (!dragged) return;
    ev.dataTransfer.effectAllowed = "move";
    ev.dataTransfer.setData("text/plain", card.dataset.apptId);
    card.classList.add("is-dragging");
  });
  grid.addEventListener("dragend", (ev) => {
    ev.target.closest && ev.target.closest(".plan-card")?.classList.remove("is-dragging");
    grid.querySelectorAll(".plan-cell.is-drop").forEach((c) => c.classList.remove("is-drop"));
    dragged = null;
  });
  const targetCell = (ev) => {
    const cell = ev.target.closest && ev.target.closest(".plan-cell[data-row]");
    // „Ohne Zuordnung" und „Wartungen" sind keine Ziele — Wartungen sind keine Person/Gruppe und
    // werden in den Wartungsplänen gepflegt, nicht per Ziehen in der Planung.
    return cell && dragged && cell.dataset.row !== "none" && cell.dataset.row !== "wartungen" ? cell : null;
  };
  grid.addEventListener("dragover", (ev) => {
    const cell = targetCell(ev);
    if (!cell) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "move";
    if (!cell.classList.contains("is-drop")) {
      grid.querySelectorAll(".plan-cell.is-drop").forEach((c) => c.classList.remove("is-drop"));
      cell.classList.add("is-drop");
    }
  });
  grid.addEventListener("dragleave", (ev) => {
    const cell = ev.target.closest && ev.target.closest(".plan-cell");
    if (cell && !cell.contains(ev.relatedTarget)) cell.classList.remove("is-drop");
  });
  grid.addEventListener("drop", async (ev) => {
    const cell = targetCell(ev);
    if (!cell) return;
    ev.preventDefault();
    const a = dragged;
    dragged = null;
    cell.classList.remove("is-drop");
    const fromDay = days.indexOf(localIsoDay(new Date(a.startsAt)));
    const shift = Number(cell.dataset.day) - (fromDay >= 0 ? fromDay : 0);
    const row = cell.dataset.row;
    let username = a.username;
    let teamId = a.teamId;
    if (row.startsWith("user:")) username = row.slice(5);
    else if (row.startsWith("team:")) {
      username = null;
      teamId = Number(row.slice(5));
    }
    if (shift === 0 && username === a.username && teamId === a.teamId) return;
    // Über Date statt + n × 24 h, damit ein Wechsel der Sommerzeit die Uhrzeit nicht verschiebt.
    const moveDays = (ts) => {
      const d = new Date(ts);
      d.setDate(d.getDate() + shift);
      return d.getTime();
    };
    const body = {
      startsAt: moveDays(a.startsAt),
      endsAt: moveDays(a.endsAt),
      username,
      teamId,
      location: a.location,
      note: a.note || "",
      status: a.status,
    };
    try {
      const r = await api(`/api/appointments/${a.id}`, { method: "PATCH", body });
      flashAppointmentConflicts(r.conflicts, `Termin verschoben: ${apptSpan(r.appointment)} · ${apptWho(r.appointment)}.`);
    } catch (err) {
      flash(err.message, "warn");
    }
    render();
  });
}
