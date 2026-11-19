// Automatisierungsregeln: „wenn ein Ticket so aussieht, dann tu das". Reine Auswertung, keine
// Datenbank und kein Express — der Aufrufer (server.js) holt die Regeln, fragt hier nach dem
// Ergebnis und führt es aus. Damit lässt sich jede Bedingung ohne laufenden Dienst prüfen.
//
// Auslöser (Ticket):
//   "anlage"            läuft synchron beim Anlegen eines Tickets (intern, Formular, E-Mail, Wartungsplan)
//   "geaendert"         läuft nach jeder Änderung der Ticketfelder durch einen Nutzer (Status, Zuständig,
//                       Gruppe, Priorität, Titel, Kunde, Vertrag …) — nie durch eine Regel selbst
//   "kunden_kommentar"  läuft, wenn der Kunde antwortet (Mail, Statuslink, Portal)
//   "inaktiv"           Minutenjob: an dem Ticket ist seit n Tagen nichts passiert (bestehend)
//   "zeit"              Minutenjob: alle offenen Tickets, Bedingungen mit Zeitbezug (Status seit x Stunden,
//                       SLA knapp/gerissen, Geschäftszeit)
//   "rmm_*"             Minutenjob gegen den Gerätezustand aus dem RMM (doku) — Auswertung in lib/rmm-rules.js
//
// Aufbau einer Ticket-Regel (gespeichert in conditions_json / actions_json, Version 2):
//   conditions: { v: 2, groups: [[Bedingung, …], …], days?, once }
//     Innerhalb einer Gruppe gilt UND, zwischen den Gruppen ODER. Keine Gruppe = trifft jedes Ticket.
//   actions:    { v: 2, steps: [Schritt, …] }   — der Reihe nach; „wait" schiebt den Rest auf später.
// Ältere Regeln (eine flache Bedingungsebene, feste Aktionsfelder) liest fromLegacy() verlustfrei als
// eine Gruppe und Schrittliste; die Migration 41 schreibt sie ebenso um.
const RMM = require("./rmm-rules");
const BC = require("@emha/stack-core/business-calendar");

const TICKET_TRIGGERS = ["anlage", "geaendert", "kunden_kommentar", "inaktiv", "zeit"];
const TRIGGERS = [...TICKET_TRIGGERS, ...RMM.TRIGGERS];
const TIMED_TRIGGERS = ["inaktiv", "zeit"];
const DAY_MS = 24 * 3600 * 1000;
const HOUR_MS = 3600 * 1000;

const TRIGGER_LABELS = {
  anlage: "Beim Anlegen",
  geaendert: "Bei Änderung",
  kunden_kommentar: "Kunde antwortet",
  inaktiv: "Bei Inaktivität",
  zeit: "Zeitgesteuert",
};

const COND_TYPES = ["customer", "contract", "category", "priority", "team", "source", "text", "status_since", "sla", "time"];
const STEP_TYPES = ["team", "assignee", "priority", "category", "tag", "note", "reply", "watcher", "status", "notify", "wait"];

const LIMITS = { groups: 8, conditionsPerGroup: 12, steps: 20, waitMinutes: 7 * 24 * 60, text: 200, note: 2000, hours: 8760, category: 60, username: 100 };

const CONTRACT_KIND_LABELS = { stundenpaket: "Stundenpaket", flatrate: "Flatrate", einzelabrechnung: "Einzelabrechnung" };
const SOURCE_LABELS = { intern: "intern", formular: "Meldeformular", email: "E-Mail", wartungsplan: "Wartungsplan", portal: "Kundenportal", monitoring: "Alarm (Monitoring)", telefon: "Telefon" };
const STATUS_LABELS = { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde", geloest: "Gelöst", geschlossen: "Geschlossen" };
const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

function parseJson(raw, fallback) {
  try {
    const parsed = JSON.parse(raw == null || raw === "" ? "null" : raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

// Eine Datenbankzeile in die Form bringen, mit der der Rest dieses Moduls arbeitet.
function fromRow(row) {
  return {
    id: row.id,
    name: row.name,
    trigger: row.trigger,
    conditions: parseJson(row.conditions_json, {}),
    actions: parseJson(row.actions_json, {}),
    active: !!row.active,
    createdAt: row.created_at,
  };
}

function sameText(a, b) {
  return String(a == null ? "" : a).trim().toLowerCase() === String(b == null ? "" : b).trim().toLowerCase();
}

function isTicketTrigger(trigger) {
  return TICKET_TRIGGERS.includes(trigger);
}

// --- Aufbau / Migration -----------------------------------------------------------------------------

function isV2(conditions, actions) {
  return !!(conditions && conditions.v === 2 && Array.isArray(conditions.groups)) || !!(actions && actions.v === 2 && Array.isArray(actions.steps));
}

// Alte, flache Regel → Gruppen und Schritte. Toleranz statt Prüfung: was nicht passt, wird
// übernommen und vom Prüfschritt (validateFlow) abgelehnt — die Migration selbst verwirft nichts.
function fromLegacy(conditions, actions) {
  const c = conditions && typeof conditions === "object" && !Array.isArray(conditions) ? conditions : {};
  const a = actions && typeof actions === "object" && !Array.isArray(actions) ? actions : {};
  const group = [];
  if (c.customerId != null && c.customerId !== "") group.push({ type: "customer", customerId: c.customerId });
  if (c.category) group.push({ type: "category", value: c.category });
  if (c.priority) group.push({ type: "priority", value: c.priority });
  if (c.source) group.push({ type: "source", value: c.source });
  const steps = [];
  if (a.assignee) steps.push({ type: "assignee", username: a.assignee });
  if (a.priority) steps.push({ type: "priority", value: a.priority });
  if (Array.isArray(a.addTags)) for (const t of a.addTags) steps.push({ type: "tag", tagId: t });
  if (typeof a.comment === "string" && a.comment.trim()) steps.push({ type: "note", text: a.comment.trim() });
  return { groups: group.length ? [group] : [], days: c.days, steps, legacyTagsInvalid: a.addTags != null && a.addTags !== "" && !Array.isArray(a.addTags) };
}

// Die Regel als { groups, days?, once, steps } — egal ob alt oder neu gespeichert. Für Ticket-Regeln.
function flowOf(rule) {
  const rawC = rule.conditions || {};
  const rawA = rule.actions || {};
  let groups;
  let steps;
  let days = rawC.days;
  let once = rawC.once;
  if (isV2(rawC, rawA)) {
    groups = Array.isArray(rawC.groups) ? rawC.groups.filter((g) => Array.isArray(g)) : [];
    steps = Array.isArray(rawA.steps) ? rawA.steps : [];
  } else {
    const legacy = fromLegacy(rawC, rawA);
    groups = legacy.groups;
    steps = legacy.steps;
    days = legacy.days;
  }
  return canonicalFlow(rule.trigger, { groups, days, once, steps });
}

// EINE Stelle für die gespeicherte Form: Reihenfolge der Schlüssel und Vorgaben sind fest, damit
// „hat sich der Inhalt der Regel geändert?" ein Vergleich der JSON-Texte sein kann.
function canonicalFlow(trigger, { groups, days, once, steps }) {
  const timed = TIMED_TRIGGERS.includes(trigger);
  const flow = { groups, once: timed ? true : typeof once === "boolean" ? once : false, steps };
  if (trigger === "inaktiv" && days != null && days !== "") flow.days = Number(days);
  return flow;
}

function storedForm(trigger, flow) {
  const conditions = { v: 2, groups: flow.groups };
  if (flow.days != null && trigger === "inaktiv") conditions.days = flow.days;
  conditions.once = flow.once;
  return { conditions, actions: { v: 2, steps: flow.steps } };
}

// Für die Migration und den Seed: alte Zeile → gespeicherte Form 2 (RMM-Regeln bleiben, wie sie sind).
function migrateStored(trigger, conditionsJson, actionsJson) {
  if (!isTicketTrigger(trigger)) return null;
  const c = parseJson(conditionsJson, {});
  const a = parseJson(actionsJson, {});
  if (isV2(c, a)) return null;
  const flow = flowOf({ trigger, conditions: c, actions: a });
  const s = storedForm(trigger, flow);
  return { conditionsJson: JSON.stringify(s.conditions), actionsJson: JSON.stringify(s.actions) };
}

// --- Auswertung -------------------------------------------------------------------------------------

function lazy(v) {
  return typeof v === "function" ? v : () => (v === undefined ? null : v);
}

// ctx: { now, contract, calendar, sla, statusSince, commentBody } — jeder Wert oder eine Funktion, die
// ihn erst bei Bedarf holt (nur wenige Bedingungen brauchen die Datenbank).
function makeCtx(ctx = {}) {
  return {
    now: ctx.now == null ? Date.now() : ctx.now,
    contract: lazy(ctx.contract),
    calendar: lazy(ctx.calendar),
    sla: lazy(ctx.sla),
    statusSince: lazy(ctx.statusSince),
    commentBody: lazy(ctx.commentBody),
  };
}

function inBusinessHours(cal, now) {
  const p = BC.localParts(now);
  return BC.intervalsOfDay(cal || BC.defaultCalendar(), p.y, p.m, p.d).some(([s, e]) => now >= s && now < e);
}

function checkCondition(c, ticket, cx) {
  let ok;
  switch (c.type) {
    case "customer":
      ok = Number(c.customerId) === Number(ticket.customer_id);
      break;
    case "contract":
      if (c.mode === "vorhanden") ok = !!ticket.contract_id;
      else if (c.mode === "keiner") ok = !ticket.contract_id;
      else {
        const contract = ticket.contract_id ? cx.contract() : null;
        ok = !!contract && contract.kind === c.kind;
      }
      break;
    case "category":
      ok = !!c.value && sameText(c.value, ticket.category);
      break;
    case "priority":
      ok = c.value === ticket.priority;
      break;
    case "team":
      ok = c.teamId ? Number(ticket.team_id) === Number(c.teamId) : !ticket.team_id;
      break;
    case "source":
      ok = c.value === ticket.source;
      break;
    case "text": {
      const needle = String(c.contains || "").trim().toLowerCase();
      const parts = [];
      if (c.field === "betreff" || c.field === "beides") parts.push(ticket.title || "");
      if (c.field === "text" || c.field === "beides") parts.push(ticket.description || "", cx.commentBody() || "");
      ok = !!needle && parts.join("\n").toLowerCase().includes(needle);
      break;
    }
    case "status_since": {
      if (ticket.status !== c.status) { ok = false; break; }
      const since = cx.statusSince();
      ok = since != null && cx.now - Number(since) >= Number(c.hours) * HOUR_MS;
      break;
    }
    case "sla": {
      const s = cx.sla();
      if (!s || s.paused) { ok = false; break; }
      ok = c.state === "gerissen" ? s.worst === "verletzt" : s.worst === "bald_faellig";
      break;
    }
    case "time": {
      const p = BC.localParts(cx.now);
      ok = true;
      if (Array.isArray(c.weekdays) && c.weekdays.length && !c.weekdays.includes(p.wd)) ok = false;
      if (ok && c.when) {
        const inside = inBusinessHours(cx.calendar(), cx.now);
        ok = c.when === "geschaeftszeit" ? inside : !inside;
      }
      break;
    }
    default:
      ok = false;
  }
  return c.not ? !ok : ok;
}

// Genaue Auswertung, auch für den Probelauf: welche Gruppe, welche Bedingung trifft zu?
function evaluate(rule, ticket, ctx = {}) {
  const cx = makeCtx(ctx);
  const flow = flowOf(rule);
  const groups = flow.groups
    .filter((g) => g.length)
    .map((g) => {
      const conditions = g.map((c) => ({ cond: c, ok: checkCondition(c, ticket, cx) }));
      return { conditions, ok: conditions.every((x) => x.ok) };
    });
  let daysCheck = null;
  if (rule.trigger === "inaktiv" && !ctx.ignoreDays) {
    const days = Number(flow.days);
    daysCheck = { days, ok: Number.isFinite(days) && days > 0 && cx.now - Number(ticket.updated_at || 0) >= days * DAY_MS };
  }
  const groupsOk = groups.length === 0 || groups.some((g) => g.ok);
  return { matched: groupsOk && (!daysCheck || daysCheck.ok), groups, daysCheck, flow };
}

// Passt das Ticket zu den Bedingungen? Keine Bedingung schränkt nicht ein: eine Regel ohne Gruppe
// trifft auf jedes Ticket zu — das ist gewollt und steht so in der Verwaltung als Hinweis.
function matches(rule, ticket, ctx = {}) {
  return evaluate(rule, ticket, ctx).matched;
}

// --- Texte ------------------------------------------------------------------------------------------

const q = (s) => `„${s}“`;

function describeCondition(c, names = {}) {
  let t;
  switch (c.type) {
    case "customer": t = `Kunde ist ${q((names.customer && names.customer(c.customerId)) || `Nr. ${c.customerId}`)}`; break;
    case "contract":
      t = c.mode === "vorhanden" ? "Ticket hat einen Vertrag" : c.mode === "keiner" ? "Ticket hat keinen Vertrag" : `Vertragsart ist ${q(CONTRACT_KIND_LABELS[c.kind] || c.kind)}`;
      break;
    case "category": t = `Kategorie ist ${q(c.value)}`; break;
    case "priority": t = `Priorität ist ${q(c.value)}`; break;
    case "team": t = c.teamId ? `Gruppe ist ${q((names.team && names.team(c.teamId)) || `Nr. ${c.teamId}`)}` : "Ticket hat keine Gruppe"; break;
    case "source": t = `Quelle ist ${q(SOURCE_LABELS[c.value] || c.value)}`; break;
    case "text": t = `${c.field === "betreff" ? "Betreff" : c.field === "text" ? "Text" : "Betreff oder Text"} enthält ${q(c.contains)}`; break;
    case "status_since": t = `Status ${q(STATUS_LABELS[c.status] || c.status)} seit mindestens ${c.hours} Stunde(n)`; break;
    case "sla": t = c.state === "gerissen" ? "SLA ist gerissen" : "SLA wird knapp"; break;
    case "time": {
      const days = Array.isArray(c.weekdays) && c.weekdays.length ? ` (${c.weekdays.map((d) => WEEKDAYS[d - 1]).join(", ")})` : "";
      t = `${c.when === "geschaeftszeit" ? "Jetzt ist Geschäftszeit" : c.when === "ausserhalb" ? "Jetzt ist außerhalb der Geschäftszeit" : "Wochentag passt"}${days}`;
      break;
    }
    default: t = "Unbekannte Bedingung";
  }
  return c.not ? `NICHT: ${t}` : t;
}

function describeStep(s, names = {}) {
  switch (s.type) {
    case "team": return `Gruppe setzen auf ${q((names.team && names.team(s.teamId)) || `Nr. ${s.teamId}`)}`;
    case "assignee": return `Zuständig setzen auf ${(names.user && names.user(s.username)) || s.username}`;
    case "priority": return `Priorität setzen auf ${q(s.value)}`;
    case "category": return `Kategorie setzen auf ${q(s.value)}`;
    case "tag": return `Tag ${q((names.tag && names.tag(s.tagId)) || `Nr. ${s.tagId}`)} hinzufügen`;
    case "note": return "Interne Notiz schreiben";
    case "reply": return `Vorlage ${q((names.template && names.template(s.templateId)) || `Nr. ${s.templateId}`)} als Antwort an den Melder senden (geht an den Kunden)`;
    case "watcher": return `${(names.user && names.user(s.username)) || s.username} als Beobachter hinzufügen`;
    case "status": return `Status setzen auf ${q(STATUS_LABELS[s.value] || s.value)}`;
    case "notify": return s.teamId ? `Gruppe ${q((names.team && names.team(s.teamId)) || `Nr. ${s.teamId}`)} benachrichtigen` : `${(names.user && names.user(s.username)) || s.username} benachrichtigen`;
    case "wait": return `Warten: nach ${s.minutes} Minute(n), wenn die Bedingung noch gilt`;
    default: return "Unbekannter Schritt";
  }
}

// Kurzer deutscher Satz für die Liste in der Verwaltung.
function describe(rule, names = {}) {
  if (RMM.isRmmTrigger(rule.trigger)) return RMM.describe(rule);
  const flow = flowOf(rule);
  const groups = flow.groups.filter((g) => g.length).map((g) => g.map((c) => describeCondition(c, names)).join(" und "));
  const when = groups.length > 1 ? groups.map((g) => `(${g})`).join(" oder ") : groups[0] || "";
  const days = rule.trigger === "inaktiv" && flow.days ? `seit ${flow.days} Tag(en) unverändert` : "";
  const cond = [when, days].filter(Boolean).join(", ");
  const then = flow.steps.map((s) => describeStep(s, names));
  return `${TRIGGER_LABELS[rule.trigger] || rule.trigger}${cond ? ` (${cond})` : ""}: ${then.join(", ") || "nichts"}`;
}

// --- Probelauf --------------------------------------------------------------------------------------

// Was PASSIERTE, wenn die Regel jetzt griffe? Schreibt nichts. `world`: { tagIds: [], watchers: [],
// replyBlocker(ticket) → Text|null, names }.
function dryRun(rule, ticket, ctx = {}, world = {}) {
  const ev = evaluate(rule, ticket, ctx);
  const names = world.names || {};
  const sim = { ...ticket };
  const tags = new Set(world.tagIds || []);
  const watchers = new Set(world.watchers || []);
  let waited = false;
  const steps = ev.flow.steps.map((s) => {
    const text = describeStep(s, names);
    if (waited) return { text, effect: "spaeter" };
    let effect = "wirkt";
    let note = null;
    switch (s.type) {
      case "team": if (Number(sim.team_id) === Number(s.teamId)) effect = "ohne_wirkung"; else sim.team_id = s.teamId; break;
      case "assignee": if (sim.assignee === s.username) effect = "ohne_wirkung"; else sim.assignee = s.username; break;
      case "priority": if (sim.priority === s.value) effect = "ohne_wirkung"; else sim.priority = s.value; break;
      case "category": if (sameText(sim.category, s.value)) effect = "ohne_wirkung"; else sim.category = s.value; break;
      case "status": if (sim.status === s.value) effect = "ohne_wirkung"; else sim.status = s.value; break;
      case "tag": if (tags.has(s.tagId)) effect = "ohne_wirkung"; else tags.add(s.tagId); break;
      case "watcher": if (watchers.has(s.username)) effect = "ohne_wirkung"; else watchers.add(s.username); break;
      case "reply": {
        const blocker = world.replyBlocker ? world.replyBlocker(sim) : null;
        if (blocker) { effect = "uebersprungen"; note = blocker; }
        break;
      }
      case "wait": effect = "wartet"; waited = true; break;
      default: break;
    }
    return { text, effect, ...(note ? { note } : {}) };
  });
  return { matched: ev.matched, groups: ev.groups.map((g) => ({ ok: g.ok, conditions: g.conditions.map((x) => ({ ok: x.ok, text: describeCondition(x.cond, names) })) })), daysCheck: ev.daysCheck, steps, once: ev.flow.once };
}

// --- Prüfschritt ------------------------------------------------------------------------------------

function clean(v, max) {
  if (v == null) return "";
  // eslint-disable-next-line no-control-regex
  return String(v).replace(/[\x00-\x1f\x7f]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, max);
}
function posInt(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function validateCondition(raw, n, k) {
  const at = `Bedingung ${n}.${k}`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: `${at}: ungültig` };
  const type = String(raw.type || "");
  if (!COND_TYPES.includes(type)) return { error: `${at}: unbekannte Art „${type}“` };
  const out = { type };
  if (type === "customer") {
    const id = posInt(raw.customerId);
    if (id == null) return { error: `${at}: Kunde ist ungültig` };
    out.customerId = id;
  } else if (type === "contract") {
    if (!["vorhanden", "keiner", "art"].includes(raw.mode)) return { error: `${at}: Vertrag muss „vorhanden“, „keiner“ oder eine Art sein` };
    out.mode = raw.mode;
    if (raw.mode === "art") {
      if (!Object.keys(CONTRACT_KIND_LABELS).includes(raw.kind)) return { error: `${at}: Vertragsart ist ungültig` };
      out.kind = raw.kind;
    }
  } else if (type === "category") {
    const v = clean(raw.value, LIMITS.category);
    if (!v) return { error: `${at}: Kategorie fehlt` };
    out.value = v;
  } else if (type === "priority") {
    if (!raw.value || !validateCondition.PRIORITIES.includes(raw.value)) return { error: `${at}: Priorität ist ungültig` };
    out.value = raw.value;
  } else if (type === "team") {
    const id = raw.teamId === 0 || raw.teamId === "0" || raw.teamId === "" || raw.teamId == null ? 0 : posInt(raw.teamId);
    if (id == null) return { error: `${at}: Gruppe ist ungültig` };
    out.teamId = id;
  } else if (type === "source") {
    if (!raw.value || !validateCondition.SOURCES.includes(raw.value)) return { error: `${at}: Quelle muss eine aus ${validateCondition.SOURCES.join(", ")} sein` };
    out.value = raw.value;
  } else if (type === "text") {
    if (!["betreff", "text", "beides"].includes(raw.field)) return { error: `${at}: Feld muss Betreff, Text oder beides sein` };
    const v = clean(raw.contains, LIMITS.text);
    if (!v) return { error: `${at}: Suchtext fehlt` };
    out.field = raw.field;
    out.contains = v;
  } else if (type === "status_since") {
    if (!validateCondition.STATUSES.includes(raw.status)) return { error: `${at}: Status ist ungültig` };
    const hours = Number(raw.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours > LIMITS.hours) return { error: `${at}: Stunden zwischen 1 und ${LIMITS.hours}` };
    out.status = raw.status;
    out.hours = hours;
  } else if (type === "sla") {
    if (!["knapp", "gerissen"].includes(raw.state)) return { error: `${at}: SLA muss „knapp“ oder „gerissen“ sein` };
    out.state = raw.state;
  } else if (type === "time") {
    const when = raw.when == null ? "" : String(raw.when);
    if (when && !["geschaeftszeit", "ausserhalb"].includes(when)) return { error: `${at}: Zeit muss Geschäftszeit oder außerhalb sein` };
    let weekdays = [];
    if (raw.weekdays != null && raw.weekdays !== "") {
      if (!Array.isArray(raw.weekdays) || raw.weekdays.some((d) => !Number.isInteger(Number(d)) || Number(d) < 1 || Number(d) > 7)) return { error: `${at}: Wochentage sind ungültig` };
      weekdays = [...new Set(raw.weekdays.map(Number))].sort((a, b) => a - b);
    }
    if (!when && weekdays.length === 0) return { error: `${at}: Geschäftszeit oder Wochentage wählen` };
    out.when = when;
    out.weekdays = weekdays;
  }
  if (raw.not === true) out.not = true;
  return { value: out };
}

function validateStep(raw, n) {
  const at = `Schritt ${n}`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: `${at}: ungültig` };
  const type = String(raw.type || "");
  if (!STEP_TYPES.includes(type)) return { error: `${at}: unbekannte Art „${type}“` };
  const out = { type };
  if (type === "team") {
    const id = posInt(raw.teamId);
    if (id == null) return { error: `${at}: Gruppe wählen` };
    out.teamId = id;
  } else if (type === "assignee" || type === "watcher") {
    const u = clean(raw.username, LIMITS.username);
    if (!u) return { error: `${at}: Person wählen` };
    out.username = u;
  } else if (type === "priority") {
    if (!validateCondition.PRIORITIES.includes(raw.value)) return { error: `${at}: Priorität ist ungültig` };
    out.value = raw.value;
  } else if (type === "category") {
    const v = clean(raw.value, LIMITS.category);
    if (!v) return { error: `${at}: Kategorie fehlt` };
    out.value = v;
  } else if (type === "tag") {
    const id = posInt(raw.tagId);
    if (id == null) return { error: `${at}: Tag wählen` };
    out.tagId = id;
  } else if (type === "note") {
    const t = String(raw.text == null ? "" : raw.text).replace(/\r\n?/g, "\n").trim().slice(0, LIMITS.note);
    if (!t) return { error: `${at}: Text der Notiz fehlt` };
    out.text = t;
  } else if (type === "reply") {
    const id = posInt(raw.templateId);
    if (id == null) return { error: `${at}: Antwortvorlage wählen` };
    // Ausdrückliche Option: nur mit gesetztem Haken geht etwas an den Kunden.
    if (raw.toCustomer !== true) return { error: `${at}: „Geht an den Kunden“ bitte ausdrücklich bestätigen` };
    out.templateId = id;
    out.toCustomer = true;
  } else if (type === "status") {
    if (!validateCondition.STATUSES.includes(raw.value)) return { error: `${at}: Status ist ungültig` };
    out.value = raw.value;
  } else if (type === "notify") {
    const teamId = raw.teamId == null || raw.teamId === "" ? null : posInt(raw.teamId);
    if (raw.teamId != null && raw.teamId !== "" && teamId == null) return { error: `${at}: Gruppe ist ungültig` };
    if (teamId) out.teamId = teamId;
    else {
      const u = clean(raw.username, LIMITS.username);
      if (!u) return { error: `${at}: Person oder Gruppe wählen` };
      out.username = u;
    }
  } else if (type === "wait") {
    const m = Number(raw.minutes);
    if (!Number.isInteger(m) || m < 1 || m > LIMITS.waitMinutes) return { error: `${at}: Wartezeit zwischen 1 und ${LIMITS.waitMinutes} Minuten` };
    out.minutes = m;
  }
  return { value: out };
}

// Nimmt alte (flache) wie neue Form und liefert { conditions, actions } in gespeicherter Form 2 —
// oder { error }. `consts`: { PRIORITIES, STATUSES, SOURCES }.
function validateFlow(trigger, rawConditions, rawActions, consts) {
  validateCondition.PRIORITIES = consts.PRIORITIES;
  validateCondition.STATUSES = consts.STATUSES;
  validateCondition.SOURCES = consts.SOURCES;
  let groupsRaw;
  let stepsRaw;
  let days = rawConditions.days;
  let onceRaw = rawConditions.once;
  if (isV2(rawConditions, rawActions)) {
    groupsRaw = rawConditions.groups == null ? [] : rawConditions.groups;
    stepsRaw = rawActions.steps == null ? [] : rawActions.steps;
  } else {
    const legacy = fromLegacy(rawConditions, rawActions);
    if (legacy.legacyTagsInvalid) return { error: "Aktion Tags: Liste erwartet" };
    groupsRaw = legacy.groups;
    stepsRaw = legacy.steps;
  }
  if (!Array.isArray(groupsRaw)) return { error: "Bedingungen: Gruppen erwartet" };
  if (!Array.isArray(stepsRaw)) return { error: "Aktionen: Schritte erwartet" };
  if (groupsRaw.length > LIMITS.groups) return { error: `Höchstens ${LIMITS.groups} Bedingungsgruppen` };
  if (stepsRaw.length > LIMITS.steps) return { error: `Höchstens ${LIMITS.steps} Aktionen` };
  const groups = [];
  for (let i = 0; i < groupsRaw.length; i++) {
    const g = groupsRaw[i];
    if (!Array.isArray(g)) return { error: `Bedingungsgruppe ${i + 1}: Liste erwartet` };
    if (g.length > LIMITS.conditionsPerGroup) return { error: `Bedingungsgruppe ${i + 1}: höchstens ${LIMITS.conditionsPerGroup} Bedingungen` };
    const out = [];
    for (let k = 0; k < g.length; k++) {
      const r = validateCondition(g[k], i + 1, k + 1);
      if (r.error) return { error: r.error };
      out.push(r.value);
    }
    if (out.length) groups.push(out);
  }
  const steps = [];
  for (let i = 0; i < stepsRaw.length; i++) {
    const r = validateStep(stepsRaw[i], i + 1);
    if (r.error) return { error: r.error };
    steps.push(r.value);
  }
  if (!steps.some((s) => s.type !== "wait")) return { error: "Mindestens eine Aktion angeben (Feld setzen, Notiz, Antwort, Beobachter, Status oder Benachrichtigung)" };
  if (steps[steps.length - 1].type === "wait") return { error: "Nach der Wartezeit muss noch eine Aktion folgen" };
  if (trigger === "inaktiv") {
    const d = Number(days);
    if (!Number.isInteger(d) || d < 1 || d > 365) return { error: "Bei „inaktiv\" sind Tage zwischen 1 und 365 Pflicht" };
    days = d;
  }
  if (onceRaw != null && typeof onceRaw !== "boolean") onceRaw = onceRaw === "1" || onceRaw === 1 || onceRaw === "true";
  const flow = canonicalFlow(trigger, { groups, days, once: onceRaw, steps });
  const stored = storedForm(trigger, flow);
  return { value: { conditions: stored.conditions, actions: stored.actions, flow } };
}

module.exports = {
  TRIGGERS, TICKET_TRIGGERS, TIMED_TRIGGERS, TRIGGER_LABELS, COND_TYPES, STEP_TYPES, LIMITS, DAY_MS, HOUR_MS,
  CONTRACT_KIND_LABELS, SOURCE_LABELS, STATUS_LABELS,
  fromRow, isTicketTrigger, isV2, fromLegacy, flowOf, canonicalFlow, storedForm, migrateStored,
  makeCtx, evaluate, matches, checkCondition, describe, describeCondition, describeStep, dryRun, validateFlow, parseJson, sameText,
};
