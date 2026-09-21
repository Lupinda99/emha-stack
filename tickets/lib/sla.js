// SLA-Berechnung: Reaktions- und Lösungsfristen je Priorität, aus dem Vertrag oder aus dem
// Standard. Ein Pausieren der Uhr bei "wartet_kunde" gibt es bewusst nicht — die Frist läuft
// durch, das ist einfacher zu erklären und für kleine Systemhäuser ausreichend (siehe Doku).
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

function computeDueDates({ createdAt, priority, contract, defaults }) {
  const { responseHours, resolveHours } = slaHoursFor(contract, priority, defaults);
  return {
    slaResponseDueAt: createdAt + responseHours * HOUR,
    slaResolveDueAt: createdAt + resolveHours * HOUR,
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

const STATE_RANK = { verletzt: 3, bald_faellig: 2, ok: 1, erfuellt: 0 };

// Beide Fristen eines Tickets plus ein "schlechtester" Gesamtzustand für die Liste. Bei
// geschlossenen Tickets ohne resolved_at gilt closed_at als Erledigung.
function ticketSla(ticket, now = Date.now()) {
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
    state: slaState({ startAt, dueAt: ticket.sla_resolve_due_at, doneAt: resolvedAt, now }),
  };
  const states = [response.state, resolve.state].filter(Boolean);
  const worst = states.sort((a, b) => STATE_RANK[b] - STATE_RANK[a])[0] || null;
  const openDue = resolvedAt ? null : ticket.first_response_at ? ticket.sla_resolve_due_at : ticket.sla_response_due_at;
  return { response, resolve, worst, remainingMs: openDue ? openDue - now : null };
}

module.exports = { PRIORITIES, DEFAULT_SLA, slaHoursFor, computeDueDates, slaState, ticketSla, parseHours };
