// maintenance-ui.js — der reine Teil der Wartungsoberfläche (Paket G1 „Wartung-Delta“): Zustandsworte
// aktiv · geplant · Serie · beendet mit Zeichen, die Zeilen der Liste „Wartungsfenster“, die Eingabe des
// Dialogs (einmalig oder wöchentlich, „Patches bevorzugt“) als Anfrage an /api/rmm/maintenance.
//
// Ohne DOM und ohne Abhängigkeiten, geprüft in doku/maintenance-ui.test.js (window.dokuMaintenance im Browser,
// module.exports in Node). Datumsformat und Zeilenmenü kommen vom Aufrufer (ctx.fmt, ctx.rowMenuButton) — so
// bleibt die Datei im nackten Node ladbar. Den Zustand (state) und den Klartext des Rhythmus (recurrence_text)
// rechnet der Server (lib/maintenance.js stateOf, lib/maintenance-series.js describeRecurrence); hier steht
// nichts doppelt.
(function (root) {
  "use strict";

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const deDate = (iso) => `${String(iso).slice(8, 10)}.${String(iso).slice(5, 7)}.${String(iso).slice(0, 4)}`;

  // Wochentage ISO: 1 Montag … 7 Sonntag (wie der Server).
  const WEEKDAYS = [[1, "Mo"], [2, "Di"], [3, "Mi"], [4, "Do"], [5, "Fr"], [6, "Sa"], [7, "So"]];
  // Dauer eines Serienfensters in Minuten (Server: 5 Minuten bis 24 Stunden).
  const DURATIONS = [[60, "1 Stunde"], [120, "2 Stunden"], [180, "3 Stunden"], [240, "4 Stunden"], [360, "6 Stunden"], [480, "8 Stunden"], [720, "12 Stunden"], [1440, "24 Stunden"]];
  const TONE_CLASS = { warn: "badge-warn", ok: "badge-ok", info: "badge-info" };
  // Grenzen des Servers (lib/maintenance.js MAX_DAYS, lib/maintenance-series.js MAX_DURATION_MIN): der Dialog meldet
  // sie vorab im Dialog, mit denselben Worten wie der Server (Nachbesserung Welle G; maintenance-ui.test.js prüft
  // Gleichheit der Zahlen und der Texte). Der Server prüft trotzdem alles noch einmal.
  const MAX_DAYS = 30;
  const MAX_DURATION_MIN = 1440;
  const MSG_WHOLE_WEEK = "Die Serie deckt die ganze Woche ab — das wäre Dauerwartung. Bitte die Dauer oder die Tage verkleinern.";
  const MSG_UNTIL_PAST = "Das Enddatum liegt in der Vergangenheit.";
  const MSG_MAX_DAYS = `Höchstens ${MAX_DAYS} Tage am Stück.`;

  // Kalendertag in Berlin (JJJJ-MM-TT) — wie der Server rechnet; der Browser kann in einer anderen Zeitzone stehen.
  function berlinToday(now = new Date()) {
    const p = {};
    for (const x of new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now)) p[x.type] = x.value;
    return `${p.year}-${p.month}-${p.day}`;
  }
  function isRealDate(text) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ""));
    if (!m) return false;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const probe = new Date(Date.UTC(y, mo - 1, d, 12));
    return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
  }

  function scopeText(m) {
    if (m.scope === "device") return `Gerät ${m.device_name || `#${m.general_device_id}`}`;
    if (m.scope === "location") return `Standort ${m.location_name || `#${m.location_id}`}`;
    return "ganzer Kunde";
  }

  function targetHref(m) {
    return m.scope === "device" ? `#/kunden/${m.customer_id}/geraete/${m.general_device_id}` : `#/kunden/${m.customer_id}`;
  }

  // Zustand als Abzeichen: Zeichen UND Wort (Status nie nur per Farbe). state kommt vom Server.
  function stateBadgeHtml(state) {
    if (!state || !state.word) return "";
    return `<span class="badge ${TONE_CLASS[state.tone] || ""}"><span aria-hidden="true">${esc(state.sign)}</span> ${esc(state.word)}</span>`;
  }

  const isSeries = (m) => Boolean(m.recurrence);
  const isInstance = (m) => Boolean(m.series_id) && !m.recurrence;
  // Beendbar: eine Serie, solange sie läuft; ein Fenster, solange es nicht zu Ende ist.
  const isLive = (m) => (m.state ? m.state.key !== "ended" : !m.ended_at);

  // Aktionen je Zeile (Beschriftung = Eintrag im Zeilenmenü). data-Attribute hängt die Seite verdrahtet an.
  function rowActions(m) {
    if (!isLive(m)) return [];
    if (isSeries(m)) {
      return [
        { key: "edit-series", label: "Serie bearbeiten …", danger: false },
        { key: "end-series", label: "Serie beenden", danger: true },
        { key: "delete-series", label: "Serie löschen", danger: true },
      ];
    }
    return [{ key: "end", label: "Wartung beenden", danger: true }];
  }

  function actionButtonHtml(a, m) {
    return `<button type="button" class="btn ${a.danger ? "btn-danger" : "btn-ghost"} btn-sm" data-mw-action="${esc(a.key)}" data-mw-id="${esc(m.id)}">${esc(a.label)}</button>`;
  }

  // Eine Zeile der Liste „Wartungsfenster“ (Seite RMM › Wartung). ctx: { may, fmt: { dateTime }, rowMenuButton(label) }.
  function listRowHtml(m, ctx) {
    const fmt = (ctx && ctx.fmt) || { dateTime: (v) => String(v || "") };
    const series = isSeries(m);
    const untilText = series ? (m.recurrence.until ? `bis ${deDate(m.recurrence.until)}` : "unbefristet") : "";
    const begin = series
      ? esc(m.recurrence_text || "")
      : `${esc(fmt.dateTime(m.starts_at))}${isInstance(m) ? `<div class="text-xs muted">Termin einer Serie</div>` : ""}`;
    const end = series
      ? esc(untilText)
      : `${esc(fmt.dateTime(m.ended_at || m.ends_at))}${m.ended_at ? ` <span class="muted">(vorzeitig, ${esc(m.ended_by)})</span>` : ""}`;
    const state = `${stateBadgeHtml(m.state)}${m.prefer_patching ? `<div class="text-xs muted">Patches bevorzugt</div>` : ""}`;
    const actions = ctx && ctx.may ? rowActions(m) : [];
    const menu = actions.length
      ? `${ctx.rowMenuButton ? ctx.rowMenuButton(`Aktionen für ${scopeText(m)}`) : ""}<div data-row-actions hidden>${actions.map((a) => actionButtonHtml(a, m)).join("")}</div>`
      : "";
    return `<tr data-row-menu="" data-customer-id="${esc(m.customer_id || "")}">
            <td data-label="Bereich"><a class="row-link" href="${esc(targetHref(m))}">${esc(scopeText(m))}</a></td>
            <td data-label="Kunde">${esc(m.customer_name)}</td>
            <td data-label="Zustand">${state}</td>
            <td data-label="Wann">${begin}</td>
            <td data-label="Ende">${end}</td>
            <td data-label="Grund">${esc(m.reason || "—")}</td>
            <td data-label="Von">${esc(m.created_by)}</td>
            <td class="row-menu-cell">${menu}</td>
          </tr>`;
  }

  // Der Dialog liefert seine Werte, daraus wird die Anfrage. v: { kind: "once" | "weekly", reason, preferPatching,
  //   once:   dur ("1" … "72" Stunden oder "until"), until (datetime-local),
  //   weekly: weekdays [1..7], startTime "HH:MM", durationMin, untilDate ("JJJJ-MM-TT" oder leer) }.
  // Rückgabe { payload } oder { error } (Text für das Fehlerfeld des Dialogs). Der Server prüft alles noch einmal.
  function payloadFromForm(v, now = new Date()) {
    const base = { reason: String(v.reason || "").trim() };
    if (v.preferPatching) base.preferPatching = true;
    if (v.kind === "weekly") {
      const weekdays = [...new Set((v.weekdays || []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7))].sort((a, b) => a - b);
      if (!weekdays.length) return { error: "Bitte mindestens einen Wochentag wählen." };
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v.startTime || ""))) return { error: "Bitte die Startzeit als Uhrzeit angeben (z. B. 02:00)." };
      const durationMin = Number(v.durationMin);
      if (!Number.isInteger(durationMin) || durationMin < 5 || durationMin > 1440) return { error: "Die Dauer eines Fensters beträgt höchstens 24 Stunden." };
      // Wie der Server (validateRecurrence): rund um die Uhr an allen sieben Tagen wäre abgeschaltete Überwachung.
      if (weekdays.length * durationMin >= 7 * MAX_DURATION_MIN) return { error: MSG_WHOLE_WEEK };
      const recurrence = { weekdays, startTime: v.startTime, durationMin };
      if (v.untilDate) {
        if (!isRealDate(v.untilDate)) return { error: "Enddatum als JJJJ-MM-TT." };
        if (String(v.untilDate) < berlinToday(now)) return { error: MSG_UNTIL_PAST };
        recurrence.until = String(v.untilDate);
      }
      return { payload: { ...base, recurrence } };
    }
    if (v.dur === "until") {
      const until = v.until ? new Date(v.until) : null;
      if (!until || Number.isNaN(until.getTime()) || until <= now) return { error: "Bitte einen Zeitpunkt in der Zukunft wählen." };
      if (until.getTime() - now.getTime() > MAX_DAYS * 86400000) return { error: MSG_MAX_DAYS };
      return { payload: { ...base, until: until.toISOString() } };
    }
    const hours = Number(v.dur);
    if (!Number.isFinite(hours) || hours <= 0) return { error: "Bitte eine Dauer wählen." };
    return { payload: { ...base, hours } };
  }

  // Dialog „Serie bearbeiten“: Rückgabe { payload } oder { error } wie payloadFromForm. v: { until ("JJJJ-MM-TT" oder
  // leer = unbefristet), reason, preferPatching }. Ein Enddatum vor dem Beginn der Serie lehnt der Server ab (der
  // Browser kennt den Beginn nicht); alles Übrige wird vorab gemeldet.
  function seriesPatchFromForm(v, now = new Date()) {
    const out = { reason: String(v.reason || "").trim(), preferPatching: Boolean(v.preferPatching) };
    if (v.until) {
      if (!isRealDate(v.until)) return { error: "Enddatum als JJJJ-MM-TT." };
      if (String(v.until) < berlinToday(now)) return { error: MSG_UNTIL_PAST };
      out.until = String(v.until);
    } else {
      out.until = null;
    }
    return { payload: out };
  }

  // Hinweis unter der Liste, wenn der Server sie gekappt hat (data: Antwort von GET /api/rmm/maintenance). Beim Kappen gehen
  // laufende und geplante Einzelfenster allem anderen vor (keep_rank in rmm-routes.js), deshalb fehlen im Zweifel Serien und ihre
  // Termine; der Kundenfilter engt die Liste ein.
  function truncatedNoteHtml(data) {
    if (!data || !data.truncated) return "";
    const shown = Array.isArray(data.items) ? data.items.length : 0;
    return `<p class="muted text-sm mt-3 mb-0" role="note">Angezeigt werden ${shown} von ${Number(data.total) || shown} Einträgen — Einzelfenster gehen vor, gekürzt werden zuerst Serien und ihre Termine. Mit dem Kundenfilter wird die Liste kürzer.</p>`;
  }

  // Rückmeldung nach dem Anlegen. out: Antwort des Servers ({ created, series?, text? }).
  function createdNotice(out) {
    const n = Number(out && out.created) || 0;
    if (out && out.series) return n === 1 ? `Wartungsserie angelegt: ${out.text || ""}.` : `Wartungsserie für ${n} Geräte angelegt: ${out.text || ""}.`;
    return n === 1 ? "Wartung gestartet." : `Wartung für ${n} Geräte gestartet.`;
  }

  const api = { WEEKDAYS, DURATIONS, MAX_DAYS, MAX_DURATION_MIN, scopeText, targetHref, stateBadgeHtml, rowActions, listRowHtml, payloadFromForm, seriesPatchFromForm, berlinToday, truncatedNoteHtml, createdNotice, isSeries, isInstance, isLive };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.dokuMaintenance = api;
})(typeof window !== "undefined" ? window : null);
