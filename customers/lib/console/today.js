// „Heute": die Attention Queue, nach Fälligkeit geschnitten (Heute-Runde 2026-09-26).
//
// Quelle ist derselbe Fan-out wie die Attention Queue des Dashboards (`attention()`, gleicher
// 30-s-Cache je Modul) — es gibt keine zweite Abfrage an die Module. Hier kommt nur dazu:
//   - Fälligkeit: `dueAt` aus Vertrag 2.3. Ein Alarm ohne `dueAt` ist seit `since` fällig. Ein
//     Eintrag ohne jede Fälligkeit (z. B. „wartet seit Tagen auf den Kunden") gehört nicht in
//     „Heute", er bleibt in der Queue.
//   - Fenster: überfällig, heute (bis Mitternacht in der Betriebs-Zeitzone) und die nächsten 48 h.
//   - Nutzerzustand: quittiert (mit passender Signatur) und zurückgestellt. Diese Einträge kommen
//     MIT in der Antwort, als solche markiert — die Oberfläche zeigt sie eingeklappt, damit sich
//     beides zurücknehmen lässt. Gezählt werden nur die aktiven.
"use strict";

const { attention } = require("./attention");
const { signature, readStates } = require("./attention-state");
const { endOfDay, zoneOf } = require("./clock");
const { SEVERITY_ORDER } = require("./fanout");

const WINDOW_MS = 48 * 60 * 60 * 1000;
const MAX_ITEMS = 150;

function dueOf(item) {
  const due = item.dueAt ? Date.parse(item.dueAt) : NaN;
  if (Number.isFinite(due)) return due;
  if (item.kind === "alarm" && item.since) {
    const since = Date.parse(item.since);
    if (Number.isFinite(since)) return since;
  }
  return null;
}

// Reine Funktion über fertige Attention-Einträge — ohne Netz testbar.
function selectToday(items, { states = new Map(), username = "", now = Date.now(), tz = zoneOf() } = {}) {
  const horizon = now + WINDOW_MS;
  const todayEnd = endOfDay(now, tz);
  const counts = { overdue: 0, today: 0, soon: 0, total: 0, mine: 0, acked: 0, snoozed: 0, severe: { overdue: 0, today: 0 } };
  const out = [];
  for (const item of items) {
    const due = dueOf(item);
    if (due == null || due > horizon) continue;
    const sig = signature(item);
    const st = states.get(item.id);
    const snoozedUntil = st && st.snoozed_until && st.snoozed_until > now ? st.snoozed_until : null;
    const acked = !!(st && st.acked_at && st.acked_sig === sig);
    const bucket = due < now ? "overdue" : due <= todayEnd ? "today" : "soon";
    const mine = !!(username && item.owner && item.owner === username);
    const entry = {
      ...item,
      due: new Date(due).toISOString(),
      bucket,
      mine,
      sig,
      state: snoozedUntil ? "snoozed" : acked ? "acked" : "open",
      snoozedUntil: snoozedUntil ? new Date(snoozedUntil).toISOString() : null,
    };
    out.push(entry);
    if (snoozedUntil) counts.snoozed += 1;
    else if (acked) counts.acked += 1;
    else {
      counts[bucket] += 1;
      counts.total += 1;
      if (mine) counts.mine += 1;
      // Zähler der Glocke (Design-Runde 2, Nachbesserung d2-fix): Kritisch+Warnung getrennt
      // gezählt, damit der 60-s-Poll (/api/console/bell) nicht wieder alle Schweregrade mitzählt.
      if ((bucket === "overdue" || bucket === "today") && (item.severity === "critical" || item.severity === "warning")) {
        counts.severe[bucket] += 1;
      }
    }
  }
  out.sort((a, b) => Date.parse(a.due) - Date.parse(b.due) || (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { items: out.slice(0, MAX_ITEMS), counts };
}

async function today(db, opts = {}) {
  const { username = "", now = Date.now(), env = process.env } = opts;
  const tz = zoneOf(env);
  // Ohne Kundenfilter und ohne `mine`: „Heute" ist die ganze eigene Sicht, gefiltert wird in der
  // Oberfläche. `username` geht trotzdem mit, damit `mine` markiert werden kann.
  const base = await attention(db, { ...opts, customer: null, mine: false });
  const { items, counts } = selectToday(base.items, { states: readStates(db, username), username, now, tz });
  return { items, counts, degraded: base.degraded, timeZone: tz, generatedAt: new Date(now).toISOString() };
}

module.exports = { today, selectToday, dueOf, WINDOW_MS };
