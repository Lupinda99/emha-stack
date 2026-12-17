// Disposition: die Dispositionstafel (Reiter „Planung" → Ansicht „Tafel", #/planung?ansicht=tafel).
//
// Zeilen sind Techniker, Spalten Stunden (Tag) oder Tage (Woche), Termine stehen als Blöcke darin.
// Links steht die Liste „zu planende Tickets" (offen, ohne Termin, nach SLA-Fälligkeit). Ziehen
// legt einen Termin an (Ticket → Zelle, mit Dialog), verschiebt ihn (Zeit/Techniker) oder ändert
// seine Länge (Griff am rechten Rand). Gespeichert wird erst beim Loslassen — genau EIN PATCH, also
// auch nur eine Benachrichtigung. Hinweise (Überschneidung, Abwesenheit, außerhalb der
// Geschäftszeit) erscheinen mit Zeichen und Wort und blockieren nie.
//
// Bedienung ohne Maus: Termin fokussieren, Leertaste nimmt ihn auf, Pfeiltasten verschieben, Enter
// legt ab, Esc bricht ab; „M" oder der Knopf „Verschieben nach…" öffnet einen Dialog. Touch (Tablet):
// gedrückt halten, dann ziehen — die Zeigerlogik ist für Maus, Stift und Finger dieselbe. Auf dem
// Handy gibt es statt der Tafel eine Tagesliste je Techniker.
//
// Wie planning.js ohne Module: globale Funktionen, die planning.js/app.js aufrufen. Die
// Konfliktlogik kommt aus dispatch-core.js (dieselbe Datei prüft auch der Server).

/* eslint-disable no-unused-vars */

const DISP_STEP_MIN = 15;
const DISP_LONGPRESS_MS = 350;
const DISP_MOVE_PX = 5;
const DISP_DEFAULT_MIN = 60;
const DISP_KIND_SIGN = { ueberschneidung: "!", abwesend: "!", ausserhalb: "!" };
const DISP_DUE_BADGE = { ueberfaellig: "badge-danger", bald: "badge-warn", ok: "", pausiert: "", keine: "" };
const DISP_DUE_SIGN = { ueberfaellig: "!", bald: "◔", ok: "○", pausiert: "‖", keine: "–" };

let dispAnchor = null; // Ankertag (JJJJ-MM-TT) der Tafel
let dispMode = "woche"; // "tag" | "woche"
let dispWait = false; // „Wartet auf Kunde" in der Ticketliste mitzeigen
let dispQuery = ""; // Suchtext der Ticketliste
let dispSel = null; // ausgewählter Termin (Id)
let dispFocusId = null; // nach dem Neuaufbau wieder fokussieren
let dispMqBound = false;

function dispNarrow() {
  return typeof matchMedia === "function" && matchMedia("(max-width: 639px)").matches;
}
function dispHourMs(iso, hour) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, hour, 0, 0, 0).getTime();
}
function dispSnapUp(ts) {
  const step = DISP_STEP_MIN * 60000;
  return Math.ceil(ts / step) * step;
}
function dispFmtClockSpan(a) {
  return `${apptClock(a.startsAt)}–${apptClock(a.endsAt)}`;
}
// Wort und Zeichen eines Hinweises: „! Überschneidung mit …".
function dispWarnText(w) {
  return `${DISP_KIND_SIGN[w.kind] || "!"} ${w.text}`;
}

// --- Achse eines Tages (Tagesansicht) -------------------------------------------------------------
function dispAxisOf(iso, board, dayAppts) {
  let h0 = 7;
  let h1 = 19;
  const info = board.days.find((d) => d.iso === iso);
  if (info && info.windows.length) {
    h0 = Math.min(h0, new Date(info.windows[0][0]).getHours());
    const end = new Date(info.windows[info.windows.length - 1][1]);
    h1 = Math.max(h1, end.getHours() + (end.getMinutes() || end.getSeconds() ? 1 : 0), 1);
  }
  const nextIso = planAddDays(iso, 1);
  for (const a of dayAppts) {
    h0 = Math.min(h0, localIsoDay(new Date(a.startsAt)) === iso ? new Date(a.startsAt).getHours() : 0);
    if (localIsoDay(new Date(a.endsAt - 1)) !== iso) h1 = 24;
    else {
      const e = new Date(a.endsAt);
      h1 = Math.max(h1, e.getHours() + (e.getMinutes() || e.getSeconds() ? 1 : 0));
    }
  }
  h0 = Math.max(0, Math.min(h0, 23));
  h1 = Math.min(24, Math.max(h1, h0 + 1));
  return { iso, h0, h1, startMs: dispHourMs(iso, h0), endMs: h1 >= 24 ? dispHourMs(nextIso, 0) : dispHourMs(iso, h1) };
}
function dispPct(axis, from, to) {
  const span = axis.endMs - axis.startMs;
  const a = Math.max(from, axis.startMs);
  const b = Math.min(to, axis.endMs);
  if (b <= a) return null;
  return { l: ((a - axis.startMs) / span) * 100, w: ((b - a) / span) * 100 };
}

// --- Bausteine ------------------------------------------------------------------------------------
function dispBlockHtml(a, { week, warns, lane = 0, pos = null, selected = false, canDrag = false }) {
  const s = APPT_STATUS[a.status] || APPT_STATUS.geplant;
  const words = warns.map((w) => w.word).join(", ");
  const label = `${a.ticketLabel}, ${a.customerName || "ohne Kunde"}, ${apptSpan(a)}, ${apptWho(a)}, ${apptLocationWord(a.location)}, ${s.word}${words ? `, Hinweis: ${words}` : ""}`;
  const flags = warns.length ? `<span class="disp-flag" aria-hidden="true">!</span><span class="sr-only"> Hinweis: ${escapeHtml(words)}</span>` : "";
  const vars = pos ? ` style="--l: ${pos.l.toFixed(3)}; --w: ${pos.w.toFixed(3)}; --lane: ${lane}"` : "";
  return `<div class="disp-block is-${escapeHtml(a.status)}${warns.length ? " has-warn" : ""}${selected ? " is-selected" : ""}${canDrag ? " is-draggable" : ""}${week ? " is-stacked" : ""}" role="button" tabindex="0" aria-pressed="${selected}" aria-label="${escapeHtml(label)}" data-appt-id="${a.id}" title="${escapeHtml(`${label}${warns.length ? ` — ${warns.map(dispWarnText).join("; ")}` : ""}`)}"${vars}>
    <span class="disp-block-time">${dispFmtClockSpan(a)}<span class="disp-block-sign" aria-hidden="true">${s.sign}</span>${flags}</span>
    <span class="disp-block-title"><strong>${escapeHtml(a.ticketLabel)}</strong> ${escapeHtml(a.customerName || "")}</span>
    <span class="disp-block-meta">${apptLocationWord(a.location)}${warns.length ? ` · ! ${escapeHtml(warns[0].word)}` : ""}</span>
    ${canDrag && !week ? '<span class="disp-resize" data-resize aria-hidden="true"></span>' : ""}
  </div>`;
}

function dispTicketHtml(t) {
  const badge = DISP_DUE_BADGE[t.dueState] || "";
  return `<li class="disp-ticket" data-ticket-id="${t.id}">
    <span class="disp-grip" aria-hidden="true">⋮⋮</span>
    <div class="disp-ticket-body">
      <p class="disp-ticket-due"><span class="badge ${badge}">${DISP_DUE_SIGN[t.dueState] || ""} ${escapeHtml(t.dueWord)}</span></p>
      <p class="disp-ticket-title"><a href="#/tickets/${t.id}"><strong>${escapeHtml(t.label)}</strong></a> ${escapeHtml(t.title)}</p>
      <p class="disp-ticket-meta muted">${escapeHtml(t.customerName || "—")} · ${escapeHtml(PRIORITY_LABELS[t.priority] || t.priority)}${t.assignee ? ` · ${escapeHtml((usersCache.find((u) => u.username === t.assignee) || {}).name || t.assignee)}` : t.teamName ? ` · Team ${escapeHtml(t.teamName)}` : " · nicht zugewiesen"}</p>
      <button type="button" class="btn btn-secondary btn-sm" data-plan="${t.id}">${PLAN_CAL_ICON} Einplanen…</button>
    </div>
  </li>`;
}

// --- Vorschlag für einen neuen Termin ---------------------------------------------------------------
function dispFreeStart(board, appts, username, iso, durMs) {
  const info = board.days.find((d) => d.iso === iso);
  let start = info && info.windows.length ? info.windows[0][0] : dispHourMs(iso, 9);
  const mine = appts.filter((a) => a.username === username && a.status !== "abgesagt").sort((x, y) => x.startsAt - y.startsAt);
  for (const a of mine) if (a.startsAt < start + durMs && a.endsAt > start) start = a.endsAt;
  return start;
}
function dispSuggest(board, appts, username) {
  const durMs = DISP_DEFAULT_MIN * 60000;
  const today = todayIso();
  const iso = board.from > today ? board.from : board.to < today ? board.to : today;
  let start = dispFreeStart(board, appts, username, iso, durMs);
  if (iso === today) start = Math.max(start, dispSnapUp(Date.now()));
  return { username, startsAt: start, endsAt: start + durMs };
}
function dispTicketForDialog(t) {
  return { id: t.id, label: t.label, title: t.title, assignee: t.assignee, teamId: t.teamId };
}

// --- Rendern -----------------------------------------------------------------------------------------
async function renderDispatch() {
  const qp = new URLSearchParams(currentQuery || "");
  if (qp.get("zeit") === "tag" || qp.get("zeit") === "woche") dispMode = qp.get("zeit");
  if (/^\d{4}-\d{2}-\d{2}$/.test(qp.get("datum") || "")) dispAnchor = qp.get("datum");
  if (!dispAnchor) dispAnchor = todayIso();
  const narrow = dispNarrow();
  const mode = narrow ? "tag" : dispMode;
  const from = mode === "tag" ? dispAnchor : planMonday(dispAnchor);
  const to = mode === "tag" ? dispAnchor : planAddDays(from, 6);
  const params = { from, to };
  if (contextCustomerId) params.customerId = contextCustomerId;
  const boardParams = { ...params, q: dispQuery, ...(dispWait ? { wartend: "1" } : {}) };
  const [board, apptData] = await Promise.all([
    api(`/api/dispatch/board?${new URLSearchParams(boardParams)}`),
    api(`/api/appointments?${new URLSearchParams(params)}`),
    usersCache.length ? null : loadUsers().catch(() => []),
    teamsCache.length ? null : loadTeams().catch(() => []),
  ]);
  const appts = (apptData.appointments || []).filter((a) => a.status !== "abgesagt");
  // Abgesagte stehen nicht auf der Tafel — die Zahl nennt sie (Woche/Monat zeigen sie durchgestrichen, N2).
  const cancelledCount = (apptData.appointments || []).length - appts.length;
  const days = [];
  for (let d = from; d <= to; d = planAddDays(d, 1)) days.push(d);
  const today = todayIso();
  const canPlan = can("tickets.planen");

  // Auswahl der Zeilen: „Zeigen"-Chips wie in der Planung (gemeinsamer Merker), „Mir zugewiesen"
  // wählt die eigene Zeile.
  const selected = planSelection({ usersOnly: true }); // planning.js: Umfang/Ansicht einmal, danach die Chips
  const counts = new Map([["all", appts.length]]);
  for (const a of appts) if (a.username) counts.set(`user:${a.username}`, (counts.get(`user:${a.username}`) || 0) + 1);
  const techs = board.technicians.slice().sort((x, y) => (y.isMe ? 1 : 0) - (x.isMe ? 1 : 0) || (x.name || x.username).localeCompare(y.name || y.username, "de"));
  const shownTechs = selected.size ? techs.filter((t) => selected.has(`user:${t.username}`)) : techs;
  const shownUsers = new Set(shownTechs.map((t) => t.username));
  const groupAppts = appts.filter((a) => !a.username);

  const ctx = {
    appts: appts.map((a) => ({ id: a.id, username: a.username, startsAt: a.startsAt, endsAt: a.endsAt, status: a.status, ticketLabel: a.ticketLabel })),
    absences: board.absences, days: board.days, fmtClock: apptClock,
  };
  const warnsOf = (a) => (a.status === "geplant" ? DispatchCore.analyze({ username: a.username, startsAt: a.startsAt, endsAt: a.endsAt, excludeId: a.id }, ctx) : []);
  const warnMap = new Map(appts.map((a) => [a.id, warnsOf(a)]));
  const warnLines = [];
  for (const a of appts) for (const w of warnMap.get(a.id) || []) warnLines.push(`${apptWho(a)}, ${apptSpan(a)} (${a.ticketLabel}): ${dispWarnText(w)}`);

  const dayHead = (iso) => {
    const d = planDayDate(iso);
    return `${APPT_WEEKDAYS[d.getDay()]} ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.`;
  };
  const info = (iso) => board.days.find((d) => d.iso === iso) || null;
  const absenceOf = (username, iso) => {
    const ab = board.absences[username];
    return ab && ab.fromMs < dispHourMs(planAddDays(iso, 1), 0) && ab.toMs > dispHourMs(iso, 0) ? ab : null;
  };
  const absenceBadge = (username, fromIso, toIso) => {
    const ab = board.absences[username];
    if (!ab || !(ab.fromMs < dispHourMs(planAddDays(toIso, 1), 0) && ab.toMs > dispHourMs(fromIso, 0))) return "";
    const who = ab.vertreterName || ab.vertreter;
    return `<span class="badge badge-warn disp-absent-badge">! Abwesend ${DispatchCore.shortDay(ab.von)}–${DispatchCore.shortDay(ab.bis)}${who ? ` · Vertretung ${escapeHtml(who)}` : ""}</span>`;
  };
  const chip = (key, label) => barChipHtml(key, label, counts.get(key) || 0, key === "all" ? selected.size === 0 : selected.has(key));
  const week = planIsoWeek(from);
  const rangeText = `${planDayDate(from).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" })}–${planDayDate(to).toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" })}`;
  const title = mode === "tag" ? `${apptDayLong(planDayDate(from).getTime())}` : `KW ${week} <span class="muted">· ${rangeText}</span>`;
  const seg3 = (key, label, on) => `<button type="button" class="seg-btn${on ? " is-active" : ""}" data-ansicht="${key}" aria-pressed="${on}">${label}</button>`;
  const segZ = (key, label) => `<button type="button" class="seg-btn${dispMode === key ? " is-active" : ""}" data-zeit="${key}" aria-pressed="${dispMode === key}">${label}</button>`;

  // --- Tafel: Tag (Zeitachse) oder Woche (Tage nebeneinander) ---
  let gridHtml = "";
  let axis = null;
  if (shownTechs.length === 0 && groupAppts.length === 0) {
    gridHtml = '<div class="empty-state"><h2>Niemand ausgewählt</h2><p>Oben „Alle" wählen oder eine Person.</p></div>';
  } else if (mode === "tag") {
    const dayAppts = appts.filter((a) => (!a.username ? true : shownUsers.has(a.username)));
    axis = dispAxisOf(from, board, dayAppts);
    const hours = axis.h1 - axis.h0;
    const dinfo = info(from);
    const bands = (rowAbsentUser) => {
      const out = [];
      if (dinfo) {
        const gaps = [];
        let at = axis.startMs;
        for (const w of DispatchCore.mergeWindows(dinfo.windows)) {
          if (w[0] > at) gaps.push([at, Math.min(w[0], axis.endMs)]);
          at = Math.max(at, w[1]);
        }
        if (at < axis.endMs) gaps.push([at, axis.endMs]);
        for (const g of gaps) {
          const p = dispPct(axis, g[0], g[1]);
          if (p) out.push(`<span class="disp-off" aria-hidden="true" title="${escapeHtml(dinfo.freeLabel || "Außerhalb der Geschäftszeit")}" style="--l: ${p.l.toFixed(3)}; --w: ${p.w.toFixed(3)}"></span>`);
        }
      }
      const ab = rowAbsentUser ? board.absences[rowAbsentUser] : null;
      if (ab) {
        const p = dispPct(axis, ab.fromMs, ab.toMs);
        if (p) out.push(`<span class="disp-absent" aria-hidden="true" style="--l: ${p.l.toFixed(3)}; --w: ${p.w.toFixed(3)}"></span>`);
      }
      return out.join("");
    };
    const ticks = Array.from({ length: hours }, (_, i) => `<span class="disp-tick" style="--l: ${((i / hours) * 100).toFixed(3)}">${String(axis.h0 + i).padStart(2, "0")}</span>`).join("");
    const laneRow = (label, badge, user, list, isGroup) => {
      const { lane, count } = DispatchCore.assignLanes(list);
      const blocks = list.map((a) => dispBlockHtml(a, {
        week: false, warns: warnMap.get(a.id) || [], lane: lane.get(a.id), pos: dispPct(axis, a.startsAt, a.endsAt) || { l: 0, w: 0.5 },
        selected: dispSel === a.id, canDrag: canPlan && mayEditAppointment(a),
      })).join("");
      return `<div class="disp-row${isGroup ? " is-group" : ""}" role="row">
        <div class="disp-who" role="rowheader"><span class="disp-who-name">${escapeHtml(label)}</span> <span class="chip-count">${list.length}</span>${badge}</div>
        <div class="disp-lane" role="cell" ${user ? `data-user="${escapeHtml(user)}"` : ""} data-day="${from}" style="--lanes: ${count}; --hours: ${hours}" aria-label="${escapeHtml(label)}, ${list.length} ${list.length === 1 ? "Termin" : "Termine"}">${bands(user)}${blocks}${list.length ? "" : '<span class="sr-only">frei</span>'}</div>
      </div>`;
    };
    gridHtml = `<div class="disp-scroll"><div class="disp-board is-day" role="table" aria-label="Disposition ${escapeHtml(apptDayLong(planDayDate(from).getTime()))}, Techniker nach Uhrzeit" data-mode="tag" data-axis-start="${axis.startMs}" data-axis-end="${axis.endMs}">
      <div class="disp-row disp-head" role="row"><div class="disp-who" role="columnheader">Techniker</div><div class="disp-axis" role="columnheader" style="--hours: ${hours}">${ticks}</div></div>
      ${shownTechs.map((t) => laneRow(t.name || t.username, absenceBadge(t.username, from, from), t.username, appts.filter((a) => a.username === t.username), false)).join("")}
      ${groupAppts.length ? laneRow("Teamtermine (ohne Person)", "", "", groupAppts, true) : ""}
    </div></div>`;
  } else {
    const head = days.map((iso) => {
      const di = info(iso);
      return `<div class="disp-dayhead${iso === today ? " is-today" : ""}${di && di.freeLabel ? " is-free" : ""}" role="columnheader">${dayHead(iso)}${iso === today ? ' <span class="plan-today">heute</span>' : ""}${di && di.freeLabel ? `<small class="disp-free-word">${escapeHtml(di.freeLabel)}</small>` : ""}</div>`;
    }).join("");
    const weekRow = (label, badge, user, isGroup) => {
      const mine = appts.filter((a) => (user ? a.username === user : !a.username));
      const cells = days.map((iso) => {
        const list = mine.filter((a) => localIsoDay(new Date(a.startsAt)) === iso || (iso === from && a.startsAt < dispHourMs(from, 0))).sort((x, y) => x.startsAt - y.startsAt);
        const ab = user ? absenceOf(user, iso) : null;
        const di = info(iso);
        return `<div class="disp-cell${iso === today ? " is-today" : ""}${di && di.freeLabel ? " is-free" : ""}${ab ? " is-absent" : ""}" role="cell" ${user ? `data-user="${escapeHtml(user)}"` : ""} data-day="${iso}">
          ${ab ? '<span class="disp-cell-note">! abwesend</span>' : ""}
          ${list.map((a) => dispBlockHtml(a, { week: true, warns: warnMap.get(a.id) || [], selected: dispSel === a.id, canDrag: canPlan && mayEditAppointment(a) })).join("")}
          ${list.length || ab ? "" : '<span class="sr-only">frei</span>'}
        </div>`;
      }).join("");
      return `<div class="disp-row${isGroup ? " is-group" : ""}" role="row"><div class="disp-who" role="rowheader"><span class="disp-who-name">${escapeHtml(label)}</span> <span class="chip-count">${mine.length}</span>${badge}</div>${cells}</div>`;
    };
    gridHtml = `<div class="disp-scroll"><div class="disp-board is-week" role="table" aria-label="Disposition KW ${week}, Techniker nach Tagen" data-mode="woche">
      <div class="disp-row disp-head" role="row"><div class="disp-who" role="columnheader">Techniker</div>${head}</div>
      ${shownTechs.map((t) => weekRow(t.name || t.username, absenceBadge(t.username, from, to), t.username, false)).join("")}
      ${groupAppts.length ? weekRow("Teamtermine (ohne Person)", "", "", true) : ""}
    </div></div>`;
  }

  // --- Tagesliste je Techniker (Handy) ---
  const mobileHtml = `<div class="disp-mobile" aria-label="Tagesliste je Techniker">
    ${shownTechs.map((t) => {
      const mine = appts.filter((a) => a.username === t.username).sort((x, y) => x.startsAt - y.startsAt);
      return `<section class="card disp-mobile-tech" aria-label="${escapeHtml(t.name || t.username)}">
        <h3>${escapeHtml(t.name || t.username)} <span class="chip-count">${mine.length}</span></h3>
        ${absenceBadge(t.username, from, from)}
        ${mine.length ? `<ul class="disp-mobile-list">${mine.map((a) => {
          const w = warnMap.get(a.id) || [];
          const s = APPT_STATUS[a.status] || APPT_STATUS.geplant;
          return `<li class="disp-mobile-item is-${escapeHtml(a.status)}">
            <p><strong>${dispFmtClockSpan(a)}</strong> <span class="badge ${s.badge}">${s.sign} ${s.word}</span></p>
            <p><a href="#/tickets/${a.ticketId}"><strong>${escapeHtml(a.ticketLabel)}</strong></a> ${escapeHtml(a.customerName || "")} <span class="muted">· ${apptLocationWord(a.location)}</span></p>
            ${w.map((x) => `<p class="disp-mobile-warn"><span class="badge badge-warn">${escapeHtml(dispWarnText(x))}</span></p>`).join("")}
            ${canPlan && mayEditAppointment(a) ? `<button type="button" class="btn btn-secondary btn-sm" data-move="${a.id}">Verschieben nach…</button>` : ""}
          </li>`;
        }).join("")}</ul>` : '<p class="muted">Keine Termine.</p>'}
      </section>`;
    }).join("")}
    ${groupAppts.length ? `<section class="card disp-mobile-tech"><h3>Teamtermine (ohne Person)</h3><ul class="disp-mobile-list">${groupAppts.map((a) => `<li class="disp-mobile-item"><p><strong>${dispFmtClockSpan(a)}</strong> · <a href="#/tickets/${a.ticketId}">${escapeHtml(a.ticketLabel)}</a> ${escapeHtml(apptWho(a))}</p></li>`).join("")}</ul></section>` : ""}
  </div>`;

  const freeDay = mode === "tag" && info(from) && info(from).freeLabel ? `<p class="callout callout-warn disp-dayinfo">! ${escapeHtml(dayHead(from))} ist kein Geschäftstag (${escapeHtml(info(from).freeLabel)}).</p>` : "";

  view.innerHTML = `<div class="disp" id="disp-page">
    <div class="list-toolbar is-dense plan-bar no-print">
      <div class="list-toolbar-filters">
        <div class="segmented" role="group" aria-label="Woche, Monat oder Tafel">${seg3("woche", "Woche", false)}${seg3("monat", "Monat", false)}${seg3("tafel", "Tafel", true)}</div>
        ${narrow ? "" : `<div class="segmented" role="group" aria-label="Tag oder Woche">${segZ("tag", "Tag")}${segZ("woche", "Woche")}</div>`}
        <div class="plan-toolbar" role="group" aria-label="${mode === "tag" ? "Tag wählen" : "Woche wählen"}">
          <button type="button" class="btn btn-secondary btn-sm" id="disp-prev" aria-label="${mode === "tag" ? "Voriger Tag" : "Vorige Woche"}">${PLAN_PREV_ICON} Zurück</button>
          <button type="button" class="btn btn-secondary btn-sm" id="disp-today"${(mode === "tag" ? from === today : from === planMonday(today)) ? ' aria-pressed="true"' : ""}>Heute</button>
          <button type="button" class="btn btn-secondary btn-sm" id="disp-next" aria-label="${mode === "tag" ? "Folgender Tag" : "Nächste Woche"}">Weiter ${PLAN_NEXT_ICON}</button>
          <h2 class="plan-week" id="disp-title" aria-live="polite">${title}</h2>
        </div>
      </div>
      <div class="list-toolbar-actions">
        <button type="button" class="btn btn-secondary btn-sm" id="disp-feed">${PLAN_CAL_ICON} Kalender abonnieren (Outlook)</button>
      </div>
    </div>
    <div class="bar-row resp-bar plan-filter no-print" role="group" aria-label="Techniker (Mehrfachauswahl)">
      <span class="chip-group-label">Zeigen</span>
      ${chip("all", "Alle")}
      ${me.username ? chip(`user:${me.username}`, "Meine") : ""}
      ${techs.filter((t) => !t.isMe).length ? `<span class="bar-sep" aria-hidden="true"></span><span class="chip-group-label">Personen</span>${techs.filter((t) => !t.isMe).map((t) => chip(`user:${t.username}`, t.name || t.username)).join("")}` : ""}
    </div>
    ${planSelectionNote()}
    ${freeDay}
    <div class="disp-layout">
      <section class="card disp-side" aria-labelledby="disp-u-h">
        <div class="card-head"><h2 class="card-title" id="disp-u-h">Zu planende Tickets <span class="muted" id="disp-u-count">(${board.unplanned.length})</span></h2></div>
        <p class="hint">Offen, ohne Termin, nach SLA-Fälligkeit. Auf die Tafel ziehen oder „Einplanen…“ wählen.</p>
        <div class="field"><label for="disp-q" class="sr-only">Tickets suchen</label><input id="disp-q" type="search" placeholder="Nummer, Titel oder Kunde" value="${escapeHtml(dispQuery)}" autocomplete="off"></div>
        <label class="switch-line"><input type="checkbox" role="switch" id="disp-wait" ${dispWait ? "checked" : ""}> auch „Wartet auf Kunde“</label>
        <ul class="disp-tickets" id="disp-tickets">${board.unplanned.length ? board.unplanned.map(dispTicketHtml).join("") : '<li class="muted disp-empty">Nichts zu planen — alle offenen Tickets haben einen Termin.</li>'}</ul>
      </section>
      <div class="disp-main">
        ${warnLines.length ? `<div class="callout callout-warn disp-warnings" id="disp-warnings" role="status"><strong>! ${warnLines.length} ${warnLines.length === 1 ? "Hinweis" : "Hinweise"}</strong><ul>${warnLines.slice(0, 8).map((l) => `<li>${escapeHtml(l)}</li>`).join("")}${warnLines.length > 8 ? `<li>… und ${warnLines.length - 8} weitere</li>` : ""}</ul></div>` : ""}
        <div class="disp-preview-bar is-idle" id="disp-preview" role="status" aria-live="polite">&nbsp;</div>
        <p class="list-count" role="status"><strong>${appts.length}</strong> ${appts.length === 1 ? "Termin" : "Termine"}${mode === "tag" ? "" : ` in KW ${week}`}${cancelledCount ? ` (ohne ${cancelledCount} abgesagte)` : ""}</p>
        <div class="disp-desktop">${gridHtml}</div>
        ${mobileHtml}
        <div class="card disp-actions no-print" id="disp-actions" hidden></div>
        <p class="hint disp-keys">Ziehen: Termin auf eine andere Zeile oder Zeit legen; rechter Rand = Länge${mode === "tag" ? "" : " (in der Tagesansicht)"}. Tastatur: Termin fokussieren, Leertaste nimmt ihn auf, Pfeiltasten verschieben${mode === "tag" ? " (Umschalt+Pfeil links/rechts ändert die Länge)" : ""}, Enter legt ab, Esc bricht ab; „M“ öffnet „Verschieben nach…“. Hinweise blockieren nie. Zeichen: ${Object.values(APPT_STATUS).map((s) => `${s.sign} ${s.word}`).join(", ")}.</p>
      </div>
    </div>
    <div class="sr-only" id="disp-live" role="status" aria-live="polite"></div></div>
  `;

  wireDispatch({ board, appts, ctx, warnMap, mode, from, to, days, axis, shownTechs, canPlan, apptById: new Map(appts.map((a) => [a.id, a])) });
  if (dispFocusId) {
    const el = view.querySelector(`.disp-block[data-appt-id="${dispFocusId}"]`);
    if (el) { el.focus(); dispSelect(dispFocusId, appts); }
    dispFocusId = null;
  } else if (dispSel) dispSelect(dispSel, appts);

  if (!dispMqBound && typeof matchMedia === "function") {
    dispMqBound = true;
    matchMedia("(max-width: 639px)").addEventListener("change", () => { if (document.getElementById("disp-page")) render(); });
  }
}

// --- Auswahl und Aktionsleiste ------------------------------------------------------------------
let dispApptsRef = [];
function dispSelect(id, appts) {
  dispSel = id;
  if (appts) dispApptsRef = appts;
  const a = dispApptsRef.find((x) => x.id === id);
  view.querySelectorAll(".disp-block.is-selected").forEach((b) => { b.classList.remove("is-selected"); b.setAttribute("aria-pressed", "false"); });
  const bar = document.getElementById("disp-actions");
  if (!a || !bar) return;
  view.querySelectorAll(`.disp-block[data-appt-id="${id}"]`).forEach((b) => { b.classList.add("is-selected"); b.setAttribute("aria-pressed", "true"); });
  const mayEdit = can("tickets.planen") && mayEditAppointment(a);
  bar.hidden = false;
  bar.innerHTML = `<p class="disp-actions-text"><strong>Ausgewählt:</strong> ${escapeHtml(a.ticketLabel)} · ${escapeHtml(a.customerName || "—")} · ${escapeHtml(apptSpan(a))} · ${escapeHtml(apptWho(a))} · ${apptLocationWord(a.location)}</p>
    <div class="cluster">
      ${mayEdit ? `<button type="button" class="btn btn-primary btn-sm" data-act="move" data-id="${a.id}">Verschieben nach…</button><button type="button" class="btn btn-secondary btn-sm" data-act="edit" data-id="${a.id}">Bearbeiten</button>` : ""}
      <a class="btn btn-ghost btn-sm" href="#/tickets/${a.ticketId}">Ticket öffnen</a>
      <button type="button" class="btn btn-ghost btn-sm" data-act="close">Schließen</button>
    </div>`;
}

// --- Speichern (EIN PATCH beim Loslassen) ---------------------------------------------------------
async function dispCommit(a, slot, ctx) {
  const body = {
    startsAt: slot.startsAt, endsAt: slot.endsAt, username: slot.username !== undefined ? slot.username : a.username,
    teamId: a.teamId, location: a.location, note: a.note || "", status: a.status,
  };
  dispFocusId = a.id;
  try {
    const r = await api(`/api/appointments/${a.id}`, { method: "PATCH", body });
    const w = ctx ? DispatchCore.analyze({ username: r.appointment.username, startsAt: r.appointment.startsAt, endsAt: r.appointment.endsAt, excludeId: a.id }, ctx) : [];
    const okText = `Termin verschoben: ${apptSpan(r.appointment)} · ${apptWho(r.appointment)}.`;
    if (w.length) flash(`${w.map(dispWarnText).join(" ")} ${okText}`, "warn");
    else flashAppointmentConflicts(r.conflicts, okText);
  } catch (err) {
    flash(err.message, "warn");
  }
  render();
}

// --- „Verschieben nach…" (Dialog, auch für Tastatur und Handy) --------------------------------------
async function openApptMoveDialog(a, { onDone = null } = {}) {
  await Promise.all([usersCache.length ? null : loadUsers().catch(() => [])]);
  const overlay = openDialog(`
    <h2>Termin verschieben</h2>
    <p class="muted">${escapeHtml(`${a.ticketLabel} · ${a.ticketTitle || ""}`)} — jetzt ${escapeHtml(apptSpan(a))} · ${escapeHtml(apptWho(a))}</p>
    <form id="mv-form" class="stack" novalidate>
      <div class="field-row">
        ${field('<label for="mv-date">Datum <span aria-hidden="true">*</span></label>', `<input id="mv-date" type="date" required value="${localIsoDay(new Date(a.startsAt))}">`)}
        ${field('<label for="mv-from">Von <span aria-hidden="true">*</span></label>', `<input id="mv-from" type="time" required step="300" value="${apptClock(a.startsAt)}">`)}
        ${field('<label for="mv-to">Bis <span aria-hidden="true">*</span></label>', `<input id="mv-to" type="time" required step="300" value="${apptClock(a.endsAt)}">`)}
      </div>
      ${field('<label for="mv-user">Techniker</label>', `<select id="mv-user">${apptTechOptionsHtml(a.username || "")}</select>`)}
      <p class="hint">Endet „Bis“ vor „Von“, gilt der Folgetag. Der Techniker wird einmal benachrichtigt.</p>
      <p class="callout callout-warn" id="mv-warn" role="status" hidden></p>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Verschieben</button></div>
    </form>`);
  const $ = (id) => overlay.querySelector(`#${id}`);
  const read = () => {
    const date = $("mv-date").value;
    const from = $("mv-from").value;
    const to = $("mv-to").value;
    if (!date || !from || !to) return { error: "Datum, Von und Bis angeben." };
    const startsAt = new Date(`${date}T${from}:00`).getTime();
    let endsAt = new Date(`${date}T${to}:00`).getTime();
    if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) return { error: "Datum oder Uhrzeit ungültig." };
    if (endsAt <= startsAt) endsAt = new Date(`${planAddDays(date, 1)}T${to}:00`).getTime();
    const username = $("mv-user").value || null;
    if (!username && a.teamId == null) return { error: "Techniker wählen." };
    return { slot: { startsAt, endsAt, username } };
  };
  let timer = null;
  let seq = 0;
  const check = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const r = read();
      const box = $("mv-warn");
      if (r.error) { box.hidden = true; return; }
      const mine = ++seq;
      try {
        const res = await api("/api/dispatch/check", { method: "POST", body: { ...r.slot, excludeId: a.id } });
        if (mine !== seq || !box.isConnected) return;
        box.hidden = res.warnings.length === 0;
        box.innerHTML = res.warnings.map((w) => `<span class="disp-warn-line">${escapeHtml(dispWarnText(w))}</span>`).join("<br>");
      } catch { box.hidden = true; }
    }, 250);
  };
  ["mv-date", "mv-from", "mv-to", "mv-user"].forEach((id) => $(id).addEventListener("input", check));
  $("mv-user").addEventListener("change", check);
  check();
  wireDialogForm(overlay, "#mv-form", async () => {
    const r = read();
    if (r.error) { stackDialog.fieldError(overlay, r.error); return; }
    const body = { startsAt: r.slot.startsAt, endsAt: r.slot.endsAt, username: r.slot.username, teamId: a.teamId, location: a.location, note: a.note || "", status: a.status };
    const res = await api(`/api/appointments/${a.id}`, { method: "PATCH", body });
    overlay.remove();
    flashAppointmentConflicts(res.conflicts, `Termin verschoben: ${apptSpan(res.appointment)} · ${apptWho(res.appointment)}.`);
    dispFocusId = a.id;
    if (onDone) onDone(res); else render();
  });
}

// --- Verdrahten ---------------------------------------------------------------------------------------
function wireDispatch(s) {
  const { board, appts, ctx, warnMap, mode, from, days, axis, shownTechs, canPlan, apptById } = s;
  const root = document.getElementById("disp-page");
  const live = (text) => { const el = document.getElementById("disp-live"); if (el) el.textContent = text; };
  const previewBar = () => document.getElementById("disp-preview");

  // Kopf: Ansicht, Zeitraum, Filter
  view.querySelectorAll("[data-ansicht]").forEach((b) => b.addEventListener("click", () => {
    const qp = new URLSearchParams(currentQuery || "");
    if (b.dataset.ansicht === "woche") qp.delete("ansicht"); else qp.set("ansicht", b.dataset.ansicht);
    navigate(`#/planung${qp.toString() ? `?${qp}` : ""}`);
  }));
  view.querySelectorAll("[data-zeit]").forEach((b) => b.addEventListener("click", () => {
    dispMode = b.dataset.zeit;
    render().then(() => document.querySelector(`[data-zeit="${b.dataset.zeit}"]`)?.focus());
  }));
  const go = (iso, focusId) => {
    dispAnchor = iso;
    render().then(() => document.getElementById(focusId)?.focus());
  };
  const step = mode === "tag" ? 1 : 7;
  document.getElementById("disp-prev").addEventListener("click", () => go(planAddDays(from, -step), "disp-prev"));
  document.getElementById("disp-next").addEventListener("click", () => go(planAddDays(from, step), "disp-next"));
  document.getElementById("disp-today").addEventListener("click", () => go(todayIso(), "disp-today"));
  view.querySelectorAll(".plan-filter [data-key]").forEach((b) => b.addEventListener("click", () => {
    const key = b.dataset.key;
    const next = planFilterLoad();
    if (key === "all") next.clear();
    else if (next.has(key)) next.delete(key);
    else next.add(key);
    planFilterSave(next);
    render().then(() => document.querySelector(`.plan-filter [data-key="${CSS.escape(key)}"]`)?.focus());
  }));
  document.getElementById("disp-feed").addEventListener("click", () => openFeedDialog());

  // Ticketliste: Suche, „wartet", Einplanen
  const listEl = document.getElementById("disp-tickets");
  let searchTimer = null;
  document.getElementById("disp-q").addEventListener("input", (e) => {
    dispQuery = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      try {
        const p = new URLSearchParams({ q: dispQuery, ...(dispWait ? { wartend: "1" } : {}), ...(contextCustomerId ? { customerId: contextCustomerId } : {}) });
        const r = await api(`/api/dispatch/unplanned?${p}`);
        board.unplanned = r.unplanned;
        listEl.innerHTML = r.unplanned.length ? r.unplanned.map(dispTicketHtml).join("") : '<li class="muted disp-empty">Kein Ticket gefunden.</li>';
        document.getElementById("disp-u-count").textContent = `(${r.unplanned.length})`;
        live(`${r.unplanned.length} Tickets in der Liste.`);
      } catch (err) { flash(err.message, "warn"); }
    }, 250);
  });
  document.getElementById("disp-wait").addEventListener("change", (e) => {
    dispWait = e.target.checked;
    render().then(() => document.getElementById("disp-wait")?.focus());
  });
  const planTicket = (t, prefill) => openAppointmentDialog({ ticket: dispTicketForDialog(t), prefill: prefill || dispSuggest(board, appts, t.assignee || me.username || null) });
  root.addEventListener("click", (ev) => {
    const plan = ev.target.closest("[data-plan]");
    if (plan) {
      const t = board.unplanned.find((x) => x.id === Number(plan.dataset.plan));
      if (t) planTicket(t);
      return;
    }
    const mv = ev.target.closest("[data-move]");
    if (mv) { const a = apptById.get(Number(mv.dataset.move)); if (a) openApptMoveDialog(a); return; }
    const act = ev.target.closest("#disp-actions [data-act]");
    if (act) {
      const a = apptById.get(Number(act.dataset.id));
      if (act.dataset.act === "move" && a) openApptMoveDialog(a);
      else if (act.dataset.act === "edit" && a) openAppointmentDialog({ ticket: { id: a.ticketId, label: a.ticketLabel, title: a.ticketTitle, assignee: a.username, teamId: a.teamId }, appointment: a });
      else if (act.dataset.act === "close") {
        dispSel = null;
        document.getElementById("disp-actions").hidden = true;
        view.querySelectorAll(".disp-block.is-selected").forEach((b) => { b.classList.remove("is-selected"); b.setAttribute("aria-pressed", "false"); });
      }
    }
  });

  // --- Vorschau (Ziehen und Tastatur teilen sich sie) ---
  const boardEl = view.querySelector(".disp-board");
  let previewEl = null;
  const clearPreview = () => {
    if (previewEl) { previewEl.remove(); previewEl = null; }
    view.querySelectorAll(".disp-cell.is-drop, .disp-lane.is-drop").forEach((c) => c.classList.remove("is-drop"));
    view.querySelectorAll(".disp-block.is-moving").forEach((c) => c.classList.remove("is-moving"));
    // Nie `hidden`: die Leiste behält ihren Platz, sonst rutschen die Zeilen beim ersten Ziehen um
    // ihre Höhe nach unten und der Zeiger läge über dem falschen Techniker (Welle 3b, B1).
    const bar = previewBar();
    if (bar) bar.classList.add("is-idle");
  };
  const laneFor = (username, iso) => (boardEl ? [...boardEl.querySelectorAll("[data-user]")].find((el) => el.dataset.user === username && el.dataset.day === iso) : null);
  // slot = { username, startsAt, endsAt, label }
  const paintPreview = (slot, exclude) => {
    const warns = DispatchCore.analyze({ username: slot.username, startsAt: slot.startsAt, endsAt: slot.endsAt, excludeId: exclude }, ctx);
    const targetIso = localIsoDay(new Date(slot.startsAt));
    const target = laneFor(slot.username, mode === "tag" ? from : targetIso);
    view.querySelectorAll(".disp-cell.is-drop, .disp-lane.is-drop").forEach((c) => c.classList.remove("is-drop"));
    if (previewEl) { previewEl.remove(); previewEl = null; }
    if (target) {
      target.classList.add("is-drop");
      if (mode === "tag" && axis) {
        const p = dispPct(axis, slot.startsAt, slot.endsAt);
        if (p) {
          previewEl = document.createElement("div");
          previewEl.className = `disp-preview${warns.length ? " has-warn" : ""}`;
          previewEl.setAttribute("aria-hidden", "true");
          previewEl.style.setProperty("--l", p.l.toFixed(3));
          previewEl.style.setProperty("--w", p.w.toFixed(3));
          previewEl.textContent = `${apptClock(slot.startsAt)}–${apptClock(slot.endsAt)}${warns.length ? " !" : ""}`;
          target.appendChild(previewEl);
        }
      }
    }
    const bar = previewBar();
    if (bar) {
      const who = shownTechs.find((t) => t.username === slot.username);
      bar.classList.remove("is-idle");
      bar.innerHTML = `<strong>${escapeHtml(slot.label || "Ziel")}:</strong> ${escapeHtml(who ? who.name || who.username : slot.username || "")}, ${escapeHtml(apptDayShort(slot.startsAt))} ${dispFmtClockSpan(slot)}${warns.length ? ` — ${warns.map((w) => escapeHtml(dispWarnText(w))).join(" · ")}` : " — keine Hinweise"}`;
    }
    return warns;
  };

  // Zielberechnung aus der Zeigerposition
  const targetAt = (x, y) => {
    const el = document.elementFromPoint(x, y);
    const zone = el && el.closest ? el.closest(".disp-lane[data-user], .disp-cell[data-user]") : null;
    if (!zone || !boardEl || !boardEl.contains(zone)) return null;
    return zone;
  };
  const timeAtX = (zone, x) => {
    const rect = zone.getBoundingClientRect();
    const t = axis.startMs + ((x - rect.left) / Math.max(rect.width, 1)) * (axis.endMs - axis.startMs);
    return Math.min(Math.max(t, axis.startMs), axis.endMs);
  };
  const shiftDays = (ts, n) => { const d = new Date(ts); d.setDate(d.getDate() + n); return d.getTime(); };
  const dayDiff = (a, b) => Math.round((planDayDate(b).getTime() - planDayDate(a).getTime()) / 86400000);

  // --- Zeiger: Ziehen mit Maus, Stift, Finger ---
  let drag = null;
  const endDrag = () => {
    if (!drag) return;
    clearTimeout(drag.timer);
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onUp);
    document.removeEventListener("pointercancel", onCancel);
    document.removeEventListener("keydown", onDragKey, true);
    document.removeEventListener("touchmove", onTouchMove);
    if (drag.ghost) drag.ghost.remove();
    document.body.classList.remove("disp-dragging");
    clearPreview();
    drag = null;
  };
  const onTouchMove = (ev) => { if (drag && drag.started && ev.cancelable) ev.preventDefault(); };
  const onDragKey = (ev) => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); endDrag(); live("Ziehen abgebrochen."); } };
  const begin = () => {
    if (!drag || drag.started) return;
    drag.started = true;
    document.body.classList.add("disp-dragging");
    const src = drag.source;
    const ghost = document.createElement("div");
    ghost.className = "disp-ghost";
    ghost.setAttribute("aria-hidden", "true");
    ghost.textContent = drag.kind === "ticket" ? `${drag.ticket.label} ${drag.ticket.title}` : `${drag.appt.ticketLabel} ${dispFmtClockSpan(drag.appt)}`;
    document.body.appendChild(ghost);
    drag.ghost = ghost;
    if (drag.kind !== "ticket") src.classList.add("is-moving");
    try { src.setPointerCapture(drag.pointerId); } catch { /* egal */ }
    document.addEventListener("keydown", onDragKey, true);
    document.addEventListener("touchmove", onTouchMove, { passive: false });
  };
  const slotFor = (x, y) => {
    const zone = targetAt(x, y);
    if (!zone) return null;
    const username = zone.dataset.user;
    if (drag.kind === "resize") {
      if (zone.dataset.user !== drag.appt.username || mode !== "tag") return null;
      const end = Math.max(DispatchCore.snap(timeAtX(zone, x), DISP_STEP_MIN), drag.appt.startsAt + DISP_STEP_MIN * 60000);
      return { username: drag.appt.username, startsAt: drag.appt.startsAt, endsAt: Math.min(end, drag.appt.startsAt + 24 * 3600000), label: "Neue Länge" };
    }
    if (mode === "tag") {
      const t = timeAtX(zone, x);
      if (drag.kind === "ticket") {
        const startsAt = DispatchCore.snap(t, DISP_STEP_MIN);
        return { username, startsAt, endsAt: startsAt + DISP_DEFAULT_MIN * 60000, label: `${drag.ticket.label} einplanen` };
      }
      const dur = drag.appt.endsAt - drag.appt.startsAt;
      const startsAt = DispatchCore.snap(t - drag.grabMs, DISP_STEP_MIN);
      return { username, startsAt, endsAt: startsAt + dur, label: "Ziel" };
    }
    // Woche: nur der Tag ändert sich (Uhrzeit bleibt), oder bei einem Ticket die erste freie Zeit.
    const iso = zone.dataset.day;
    if (drag.kind === "ticket") {
      const durMs = DISP_DEFAULT_MIN * 60000;
      const startsAt = dispFreeStart(board, appts, username, iso, durMs);
      return { username, startsAt, endsAt: startsAt + durMs, label: `${drag.ticket.label} einplanen` };
    }
    const shift = dayDiff(localIsoDay(new Date(drag.appt.startsAt)), iso);
    return { username, startsAt: shiftDays(drag.appt.startsAt, shift), endsAt: shiftDays(drag.appt.endsAt, shift), label: "Ziel" };
  };
  function onMove(ev) {
    if (!drag || ev.pointerId !== drag.pointerId) return;
    const dx = ev.clientX - drag.x0;
    const dy = ev.clientY - drag.y0;
    if (!drag.started) {
      if (Math.hypot(dx, dy) > (drag.touch ? 12 : DISP_MOVE_PX)) {
        if (drag.touch) { endDrag(); return; } // Finger bewegt sich vor dem langen Druck: das ist Scrollen
        begin();
      } else return;
    }
    drag.ghost.style.left = `${ev.clientX + 12}px`;
    drag.ghost.style.top = `${ev.clientY + 12}px`;
    const slot = slotFor(ev.clientX, ev.clientY);
    drag.slot = slot;
    if (slot) paintPreview(slot, drag.appt ? drag.appt.id : undefined);
    else clearPreview();
  }
  function onUp(ev) {
    if (!drag || ev.pointerId !== drag.pointerId) return;
    const d = drag;
    const wasStarted = d.started;
    // Ziel aus der Zeigerposition BEIM LOSLASSEN, nicht aus dem zuletzt gemalten Stand (B1).
    const slot = wasStarted ? slotFor(ev.clientX, ev.clientY) : null;
    endDrag();
    if (!wasStarted) {
      if (d.kind === "appt") dispSelect(d.appt.id, appts);
      return;
    }
    d.source.dataset.dragged = "1";
    setTimeout(() => { delete d.source.dataset.dragged; }, 0);
    if (!slot) return;
    if (d.kind === "ticket") {
      planTicket(d.ticket, { username: slot.username, startsAt: slot.startsAt, endsAt: slot.endsAt });
      return;
    }
    const a = d.appt;
    if (slot.startsAt === a.startsAt && slot.endsAt === a.endsAt && slot.username === a.username) return;
    dispCommit(a, { startsAt: slot.startsAt, endsAt: slot.endsAt, username: slot.username }, ctx);
  }
  function onCancel(ev) { if (drag && ev.pointerId === drag.pointerId) endDrag(); }
  const down = (ev) => {
    if (drag) return;
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    const resize = ev.target.closest("[data-resize]");
    const block = ev.target.closest(".disp-block[data-appt-id]");
    const item = ev.target.closest(".disp-ticket[data-ticket-id]");
    let kind = null;
    let appt = null;
    let ticket = null;
    let source = null;
    if (item && !ev.target.closest("a, button")) {
      ticket = board.unplanned.find((x) => x.id === Number(item.dataset.ticketId));
      if (!ticket || !canPlan) return;
      kind = "ticket";
      source = item;
    } else if (block) {
      appt = apptById.get(Number(block.dataset.apptId));
      if (!appt) return;
      if (!(canPlan && mayEditAppointment(appt))) return;
      kind = resize ? "resize" : "appt";
      source = block;
    } else return;
    let grabMs = 0;
    if (kind === "appt" && mode === "tag") {
      const zone = block.closest(".disp-lane");
      if (zone) grabMs = timeAtX(zone, ev.clientX) - appt.startsAt;
    }
    drag = { kind, appt, ticket, source, grabMs, x0: ev.clientX, y0: ev.clientY, started: false, pointerId: ev.pointerId, touch: ev.pointerType === "touch", slot: null, ghost: null, timer: null };
    if (drag.touch) drag.timer = setTimeout(begin, DISP_LONGPRESS_MS);
    if (kind === "resize") ev.preventDefault();
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onCancel);
  };
  view.querySelectorAll(".disp-desktop, .disp-side").forEach((zone) => zone.addEventListener("pointerdown", down));
  // Ein Klick nach dem Ziehen darf den Termin nicht zusätzlich auswählen/öffnen.
  root.addEventListener("click", (ev) => {
    const src = ev.target.closest && ev.target.closest("[data-dragged]");
    if (src) ev.stopPropagation();
  }, true);
  view.querySelectorAll(".disp-block, .disp-ticket").forEach((el) => el.addEventListener("dragstart", (ev) => ev.preventDefault()));

  // --- Tastatur: Aufnehmen, Bewegen, Ablegen ---
  let kb = null;
  const rowUsers = shownTechs.map((t) => t.username);
  const kbSlot = () => ({ username: kb.username, startsAt: kb.startsAt, endsAt: kb.endsAt, label: "Ziel" });
  const kbPaint = (prefix = "") => {
    const warns = paintPreview(kbSlot(), kb.appt.id);
    const who = shownTechs.find((t) => t.username === kb.username);
    live(`${prefix}${who ? who.name || who.username : ""}, ${apptDayShort(kb.startsAt)} ${dispFmtClockSpan(kb)}${warns.length ? `. Hinweis: ${warns.map((w) => w.text).join("; ")}` : ". Keine Hinweise."}`);
  };
  const kbStop = () => { kb = null; clearPreview(); };
  root.addEventListener("keydown", (ev) => {
    const block = ev.target.closest && ev.target.closest(".disp-block[data-appt-id]");
    if (!block) return;
    const a = apptById.get(Number(block.dataset.apptId));
    if (!a) return;
    const mayMove = canPlan && mayEditAppointment(a);
    if (kb && kb.appt.id === a.id) {
      const day = mode === "tag" ? 0 : 1;
      let handled = true;
      if (ev.key === "Escape") { kbStop(); live("Verschieben abgebrochen."); }
      else if (ev.key === "Enter" || ev.key === " ") {
        const slot = kbSlot();
        kbStop();
        if (slot.startsAt === a.startsAt && slot.endsAt === a.endsAt && slot.username === a.username) live("Termin unverändert abgelegt.");
        else dispCommit(a, slot, ctx);
      } else if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
        const dir = ev.key === "ArrowRight" ? 1 : -1;
        if (ev.shiftKey && mode === "tag") kb.endsAt = Math.max(kb.startsAt + DISP_STEP_MIN * 60000, kb.endsAt + dir * DISP_STEP_MIN * 60000);
        else if (day) { kb.startsAt = shiftDays(kb.startsAt, dir); kb.endsAt = shiftDays(kb.endsAt, dir); }
        else { kb.startsAt += dir * DISP_STEP_MIN * 60000; kb.endsAt += dir * DISP_STEP_MIN * 60000; }
        kbPaint();
      } else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") {
        const i = rowUsers.indexOf(kb.username);
        const j = Math.min(rowUsers.length - 1, Math.max(0, (i < 0 ? 0 : i) + (ev.key === "ArrowDown" ? 1 : -1)));
        kb.username = rowUsers[j];
        kbPaint();
      } else handled = false;
      if (handled) { ev.preventDefault(); ev.stopPropagation(); }
      return;
    }
    if (ev.key === " " && mayMove) {
      ev.preventDefault();
      if (rowUsers.length === 0) return;
      kb = { appt: a, username: a.username || rowUsers[0], startsAt: a.startsAt, endsAt: a.endsAt };
      block.classList.add("is-moving");
      kbPaint(`Termin ${a.ticketLabel} aufgenommen. Pfeiltasten verschieben, Enter legt ab, Escape bricht ab. Aktuell: `);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      dispSelect(a.id, appts);
    } else if ((ev.key === "m" || ev.key === "M") && mayMove && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      openApptMoveDialog(a);
    }
  });
  root.addEventListener("focusout", (ev) => {
    if (kb && ev.target.closest && ev.target.closest(".disp-block") && !(ev.relatedTarget && ev.relatedTarget.closest && ev.relatedTarget.closest(".disp-block"))) {
      kbStop();
      live("Verschieben abgebrochen.");
    }
  });
}

// --- Kalender-Abo (Outlook) -------------------------------------------------------------------------
function dispFeedMaskedHtml(id, label, value) {
  return field(`<label for="${id}">${label}</label>`, `<div class="input-with-actions">
      <input id="${id}" type="password" class="mono" readonly value="${escapeHtml(value)}" autocomplete="off">
      <button type="button" class="btn-icon reveal-btn" data-target="${id}" title="Anzeigen" aria-label="${label} anzeigen">${EYE_ICON}</button>
      <button type="button" class="btn-icon copy-btn" data-target="${id}" title="Kopieren" aria-label="${label} kopieren">${COPY_ICON}</button>
    </div>`);
}
function dispFeedHelpHtml() {
  return `<div class="stack disp-help">
    <h3>So abonnierst du den Kalender in Outlook</h3>
    <ol>
      <li><strong>Outlook (Windows, neu):</strong> Kalender → <em>Kalender hinzufügen</em> → <em>Aus dem Internet abonnieren</em> → Link einfügen (die Adresse mit https).</li>
      <li><strong>Outlook (klassisch):</strong> Datei → Kontoeinstellungen → Internetkalender → <em>Neu</em> → Link einfügen.</li>
      <li><strong>Outlook im Web:</strong> Kalender hinzufügen → <em>Aus dem Internet abonnieren</em>. <strong>iPhone/Mac:</strong> den webcal-Link antippen bzw. in Kalender → Abonnement.</li>
    </ol>
    <p class="hint">Der Abgleich läuft nur in eine Richtung: Termine aus dem Service Desk erscheinen in Outlook, Änderungen in Outlook kommen nicht zurück. Outlook holt abonnierte Kalender selbst neu, meist nach einigen Stunden; eine Verschiebung hier ist dort nicht sofort sichtbar. Im Kalender stehen nur Ticketnummer, Titel, Kunde, Ort (remote/vor Ort) und der Ticketlink — nie die Notiz des Termins.</p>
  </div>`;
}
async function openFeedDialog() {
  let st;
  try { st = await api("/api/ical/feed"); } catch (err) { flash(err.message, "warn"); return; }
  const when = (ts) => (ts ? new Date(ts).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
  const overlay = openDialog(`
    <h2>Kalender abonnieren (Outlook)</h2>
    <div class="stack" id="feed-body">
      <p>Ein privater Link zeigt deine Termine in Outlook, Apple Kalender, Google Kalender oder Thunderbird an. Wer den Link kennt, sieht deine Termine — behandle ihn wie ein Passwort.</p>
      ${st.scopeRestricted ? `<p class="hint">Dein Konto ist auf bestimmte Kunden beschränkt: Das Abo enthält nur deine Termine bei diesen Kunden. Termine zu anderen Kunden erscheinen dort nicht, auch wenn sie dir zugewiesen sind.</p>` : ""}
      <div id="feed-state"></div>
      ${dispFeedHelpHtml()}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="feed-close">Schließen</button></div>
    </div>`);
  const stateEl = overlay.querySelector("#feed-state");
  const paintState = (status, keys) => {
    if (keys) {
      stateEl.innerHTML = `<p class="callout callout-warn">! Der vollständige Link wird nur jetzt angezeigt. Kopiere ihn, bevor du das Fenster schließt; später lässt er sich nur durch einen neuen ersetzen.</p>
        ${dispFeedMaskedHtml("feed-url", "Link (https, für „Aus dem Internet abonnieren“)", keys.url)}
        ${dispFeedMaskedHtml("feed-webcal", "Link (webcal, zum Antippen auf iPhone/Mac)", keys.webcal)}
        <div class="actions"><button type="button" class="btn btn-secondary" id="feed-rotate">Neuen Link erzeugen</button><button type="button" class="btn btn-danger" id="feed-revoke">Widerrufen</button></div>`;
      wireMaskedFields(stateEl);
    } else if (status.exists) {
      stateEl.innerHTML = `${status.bound === false ? `<p class="callout callout-warn">! Dieser Link ist älter als die Bindung an dein Konto und liefert nur noch einen Hinweis-Termin. Erzeuge einen neuen Link und richte den Kalender damit neu ein.</p>` : ""}<p>Es gibt einen Link (<span class="mono">${escapeHtml(status.hint)}</span>), erzeugt am ${escapeHtml(when(status.createdAt))}; zuletzt abgerufen: ${escapeHtml(when(status.lastUsedAt))}. Aus Sicherheitsgründen ist er nicht mehr lesbar — erzeuge einen neuen, wenn du ihn erneut brauchst.</p>
        <div class="actions"><button type="button" class="btn btn-secondary" id="feed-rotate">Neuen Link erzeugen</button><button type="button" class="btn btn-danger" id="feed-revoke">Widerrufen</button></div>`;
    } else {
      stateEl.innerHTML = `<p class="muted">Noch kein Link erzeugt.</p><div class="actions"><button type="button" class="btn btn-primary" id="feed-rotate">Link erzeugen</button></div>`;
    }
    stateEl.querySelector("#feed-rotate")?.addEventListener("click", async () => {
      if (status.exists && !(await stackDialog.confirm("Der alte Link funktioniert dann nicht mehr; abonnierte Kalender müssen neu eingerichtet werden.", { title: "Neuen Link erzeugen?", confirmLabel: "Neuen Link erzeugen" }))) return;
      try {
        const k = await api("/api/ical/feed", { method: "POST" });
        paintState({ exists: true, hint: k.hint, createdAt: Date.now(), lastUsedAt: null }, k);
      } catch (err) { stackDialog.fieldError(overlay, err.message); }
    });
    stateEl.querySelector("#feed-revoke")?.addEventListener("click", async () => {
      if (!(await stackDialog.confirm("Abonnierte Kalender bekommen ab sofort keine Termine mehr.", { title: "Link widerrufen?", confirmLabel: "Widerrufen" }))) return;
      try {
        await api("/api/ical/feed", { method: "DELETE" });
        paintState({ exists: false });
      } catch (err) { stackDialog.fieldError(overlay, err.message); }
    });
  };
  paintState(st, null);
  overlay.querySelector("#feed-close").addEventListener("click", () => overlay.remove());
}
