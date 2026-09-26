// SLA-Berechnung: Reaktions- und Lösungsfristen je Priorität, aus dem Vertrag oder aus dem
// Standard. Standard: die Uhr läuft auch bei „wartet auf Kunde" durch — einfach zu erklären.
// Pro Vertrag lässt sich die SLA-Pause einschalten (contracts.sla_pause_waiting, Vorgabe aus,
// Tiefe-Audit A3 Paket 5): dann steht die Uhr, solange das Ticket auf den Kunden wartet. Beim
// Verlassen des Zustands werden die noch offenen Fristen um die Pausendauer VERSCHOBEN und
// gespeichert (server.js setStatus) — Liste, Console, Portal, Berichte und Wachen rechnen danach
// ohne Sonderlogik weiter. Während der Pause meldet ticketSla() den Zustand eingefroren.
const PRIORITIES = ["niedrig", "normal", "hoch", "kritisch"];

const DEFAULT_SLA = {
  response: { kritisch: 1, hoch: 4, normal: 8, niedrig: 24 },
  resolve: { kritisch: 8, hoch: 24, normal: 72, niedrig: 168 },
};

const HOUR = 60 * 60 * 1000;

function parseHours(json) {
  if (!json) return null;
  if (typeof json === "object") return json;
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function pickHours(table, fallback, priority) {
  const v = table ? Number(table[priority]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : fallback[priority];
}

// Liefert { responseHours, resolveHours } für eine Priorität; der Vertrag darf einzelne
// Prioritäten weglassen, dann gilt dafür der Standard. `defaults` ist der in der Verwaltung
// gepflegte Standard (lib/settings.js); ohne Angabe gilt DEFAULT_SLA.
function slaHoursFor(contract, priority, defaults) {
  const prio = PRIORITIES.includes(priority) ? priority : "normal";
  const fallbackResponse = (defaults && defaults.response) || DEFAULT_SLA.response;
  const fallbackResolve = (defaults && defaults.resolve) || DEFAULT_SLA.resolve;
  const response = contract ? parseHours(contract.sla_response_hours) : null;
  const resolve = contract ? parseHours(contract.sla_resolve_hours) : null;
  return {
    responseHours: pickHours(response, fallbackResponse, prio),
    resolveHours: pickHours(resolve, fallbackResolve, prio),
  };
}

// `pausedMs`: bisher abgeschlossene SLA-Pausen des Tickets (tickets.sla_paused_ms) — bei einer
// Neuberechnung (Priorität, Vertrag) bleibt die schon pausierte Zeit so erhalten.
// `baseAt` (Re-Audit R2, Paket R-T1): Basiszeit der LÖSUNGSfrist, wenn sie nicht die Anlage ist —
// nach einer Wiedereröffnung durch den Kunden (tickets.sla_base_at). `basePausedMs` ist die bis
// dahin angesammelte Pausenzeit (tickets.sla_base_paused_ms): sie gehört zur alten Lösungsfrist und
// verschiebt die neue nicht. Die Reaktionsfrist rechnet immer ab der Anlage.
function computeDueDates({ createdAt, baseAt = null, basePausedMs = 0, priority, contract, defaults, pausedMs = 0 }) {
  const { responseHours, resolveHours } = slaHoursFor(contract, priority, defaults);
  const shift = Number(pausedMs) || 0;
  const base = Number(baseAt) || 0;
  const resolveShift = base ? Math.max(0, shift - (Number(basePausedMs) || 0)) : shift;
  return {
    slaResponseDueAt: createdAt + responseHours * HOUR + shift,
    slaResolveDueAt: (base || createdAt) + resolveHours * HOUR + resolveShift,
  };
}

// Basis einer Neuberechnung aus der Ticketzeile: Anlage, ggf. Wiedereröffnung, Pausen. EINE
// Stelle für alle Neuberechnungen (Priorität, Vertrag, Kunde, Regeln, Massenaktion) — vorher
// rechneten sie ab created_at und machten eine Wiedereröffnung rückgängig (Re-Audit R2, Bug 1).
// `pausedMs` überschreibt die gespeicherte Summe (wenn eine Pause gerade eben beendet wurde).
function slaBaseOf(row, pausedMs = null) {
  return {
    createdAt: row.created_at,
    baseAt: row.sla_base_at || null,
    basePausedMs: row.sla_base_paused_ms || 0,
    pausedMs: pausedMs == null ? row.sla_paused_ms || 0 : pausedMs,
  };
}

// Zustand einer einzelnen Frist:
//   "erfuellt"     erledigt, und zwar rechtzeitig
//   "verletzt"     Frist überschritten (egal ob inzwischen erledigt oder nicht)
//   "bald_faellig" offen, weniger als 25 % der Gesamtzeit übrig
//   "ok"           offen, noch genug Zeit
function slaState({ startAt, dueAt, doneAt, now }) {
  if (!dueAt) return null;
  if (doneAt) return doneAt <= dueAt ? "erfuellt" : "verletzt";
  if (now > dueAt) return "verletzt";
  const total = Math.max(dueAt - (startAt || 0), 1);
  const remaining = dueAt - now;
  return remaining < total * 0.25 ? "bald_faellig" : "ok";
}

// Eine eingetretene Verletzung heilt nie nachträglich (Review 2026-09-26): war eine Frist beim
// Neuberechnen (Priorität, Vertrag, Kunde, Automationen) schon überschritten — erledigt erst
// nach ihr oder noch offen und „jetzt" liegt dahinter —, bleibt die alte Frist stehen. Während
// einer SLA-Pause gilt als „jetzt" der Pausenbeginn (dieselbe Regel wie ticketSla und endSlaPause:
// eine vor der Pause gerissene Frist bleibt gerissen, eine offene wird nach der Pause verschoben).
function keepBreaches(row, due, now = Date.now()) {
  const at = row.sla_paused_at && row.sla_paused_at < now ? row.sla_paused_at : now;
  const resolvedAt = row.resolved_at || row.closed_at || null;
  const breached = (oldDue, doneAt) => !!oldDue && (doneAt ? doneAt > oldDue : at > oldDue);
  return {
    slaResponseDueAt: breached(row.sla_response_due_at, row.first_response_at || resolvedAt) ? row.sla_response_due_at : due.slaResponseDueAt,
    slaResolveDueAt: breached(row.sla_resolve_due_at, resolvedAt) ? row.sla_resolve_due_at : due.slaResolveDueAt,
  };
}

const STATE_RANK = { verletzt: 3, bald_faellig: 2, ok: 1, erfuellt: 0 };

// Beide Fristen eines Tickets plus ein "schlechtester" Gesamtzustand für die Liste. Bei
// geschlossenen Tickets ohne resolved_at gilt closed_at als Erledigung.
function ticketSla(ticket, realNow = Date.now()) {
  // Pausiert: offene Fristen werden zum Zeitpunkt des Pausenbeginns bewertet (eingefroren).
  const pausedAt = ticket.sla_paused_at || null;
  const now = pausedAt && pausedAt < realNow ? pausedAt : realNow;
  const startAt = ticket.created_at;
  const resolvedAt = ticket.resolved_at || ticket.closed_at || null;
  const response = {
    dueAt: ticket.sla_response_due_at || null,
    doneAt: ticket.first_response_at || null,
    state: slaState({ startAt, dueAt: ticket.sla_response_due_at, doneAt: ticket.first_response_at || resolvedAt, now }),
  };
  const resolve = {
    dueAt: ticket.sla_resolve_due_at || null,
    doneAt: resolvedAt,
    // Nach einer Wiedereröffnung misst „bald fällig" den Anteil an der neuen Laufzeit (sla_base_at).
    state: slaState({ startAt: ticket.sla_base_at || startAt, dueAt: ticket.sla_resolve_due_at, doneAt: resolvedAt, now }),
  };
  const states = [response.state, resolve.state].filter(Boolean);
  const worst = states.sort((a, b) => STATE_RANK[b] - STATE_RANK[a])[0] || null;
  const openDue = resolvedAt ? null : ticket.first_response_at ? ticket.sla_resolve_due_at : ticket.sla_response_due_at;
  const result = { response, resolve, worst, remainingMs: openDue ? openDue - now : null };
  if (pausedAt && !resolvedAt) {
    result.paused = true;
    result.pausedAt = pausedAt;
    // Eine schon vor der Pause verletzte Frist bleibt verletzt; sonst ist der Gesamtzustand „pausiert".
    if (worst !== "verletzt") result.worst = "pausiert";
  }
  return result;
}

module.exports = { PRIORITIES, DEFAULT_SLA, slaHoursFor, computeDueDates, slaBaseOf, keepBreaches, slaState, ticketSla, parseHours };
