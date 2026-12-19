// Operations Console: die drei internen Endpunkte dieses Moduls in einer Datei, damit sie ohne
// laufenden Server prüfbar sind (test/console.test.js) und server.js nur noch verdrahtet.
//
// Verbindlich aus dem Umsetzungsvertrag (docs/superpowers/specs/2026-09-22-ops-console-design.md,
// Abschnitt 2.2):
//   GET /api/internal/attention                      -> { items: [AttentionItem] }
//   GET /api/internal/search?q=&limit=               -> { results: [SearchResult] }
//   GET /api/internal/customers/:centralId/summary   -> { items: [{ kind, label, value, url, … }] }
// Alle URLs absolut und mit `?customer=<centralId>` (uuid), nie mit der lokalen Zahl — die Shell
// hängt den Parameter an, und jede App löst ihn über `central_id` auf.
//
// Keine Geheimnisse, keine Ticketbeschreibungen, keine Melder-Adressen in diesen Antworten: sie
// landen im Cockpit eines Nutzers, dessen Rechte diese App nicht kennt. Sichtbar ist nur, was auf
// einer Ticketliste ohnehin steht (Nummer, Titel, Status, Priorität, Kunde, Zuständiger) — plus
// seit 2026-09-22 die Beschreibung der letzten Tätigkeiten (Text des Leistungsnachweises, nie
// die interne Notiz).
const { ticketSla } = require("./sla");
const settings = require("./settings");
const { activeCustomerSql } = require("./visibility");
const { contractUsage, todayIso } = require("./contracts");
const PROJECTS = require("./projects");
const CSAT = require("./csat");
const { HOURLY_TICKET_CAP, sourceLabel } = require("./alerts");
const CONTRACT_REMINDERS = require("./contract-reminders");
const RECUR = require("./recurrence");

const MODULE = "tickets";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const STATUS_WORDS = { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde", geloest: "Gelöst", geschlossen: "Geschlossen" };
const PRIORITY_WORDS = { niedrig: "Niedrig", normal: "Normal", hoch: "Hoch", kritisch: "Kritisch" };

// Ein Ticket erzeugt HÖCHSTENS EIN Element in der Attention Queue — sonst stünde dasselbe Ticket
// dreimal untereinander (SLA verletzt + nicht zugewiesen + heute fällig). Gewinner ist die
// dringlichste zutreffende Regel, die Reihenfolge hier ist die Rangfolge.
const RULES = [
  { key: "sla_verletzt", severity: "critical" },
  { key: "sla_bald", severity: "warning" },
  { key: "unassigned", severity: "warning" },
  // Ein überschrittenes Fälligkeitsdatum ist ein eigener Befund: die SLA-Regeln darüber greifen
  // nur, wenn überhaupt SLA-Fristen gesetzt sind. Ohne diese Regel wäre „heute fällig" sichtbar,
  // „seit drei Tagen überfällig" aber nicht (Review 1, Befund 11).
  { key: "faellig_ueberfaellig", severity: "warning" },
  { key: "wartet_kunde", severity: "info" },
  { key: "faellig_heute", severity: "info" },
];
const RULE_RANK = Object.fromEntries(RULES.map((r, i) => [r.key, i]));

function iso(ms) {
  return ms ? new Date(ms).toISOString() : null;
}

// Tagesgrenzen in der Zeitzone des Dienstes. Die Container laufen mit derselben TZ wie der
// Betrieb, deshalb ist „heute" hier dasselbe „heute" wie in der Oberfläche.
function dayBounds(now) {
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return { start, end: start + DAY - 1 };
}

function ticketPath(ticket) {
  return `/#/tickets/${ticket.id}`;
}

// URL mit `?customer=<centralId>` im Hash-Query. Ohne zentrale Kennung (Kunde noch nicht im
// Kundenstamm) bleibt der Parameter weg statt eine lokale Zahl vorzutäuschen.
function absUrl(baseUrl, path, centralId) {
  const url = `${baseUrl}${path}`;
  if (!centralId) return url;
  return `${url}${path.includes("?") ? "&" : "?"}customer=${encodeURIComponent(centralId)}`;
}

function ticketLabel(number) {
  return `T-${number}`;
}

// --- Attention Queue ------------------------------------------------------------------------------

// Welche Regel greift bei diesem Ticket? `null`, wenn keine.
function classify(row, now, bounds) {
  // bounds.calendar: Geschäftszeiten-Kalender der SLA-Uhr (attentionItems); ohne ihn gilt die Vorgabe.
  const sla = ticketSla(row, now, bounds && bounds.calendar);
  if (sla.worst === "verletzt") {
    return {
      key: "sla_verletzt",
      problem: "SLA-Frist überschritten",
      since: row.sla_resolve_due_at && row.sla_resolve_due_at < now ? row.sla_resolve_due_at : row.sla_response_due_at,
      impact: `Priorität ${PRIORITY_WORDS[row.priority] || row.priority}`,
    };
  }
  // Pausiert (SLA-Pause bei „wartet auf Kunde"): keine „läuft bald ab"-Meldung, die Uhr steht.
  if (!sla.paused && sla.remainingMs != null && sla.remainingMs > 0 && sla.remainingMs < 2 * HOUR) {
    const minutes = Math.max(1, Math.round(sla.remainingMs / 60000));
    return {
      key: "sla_bald",
      problem: `SLA-Frist läuft in ${minutes} Minuten ab`,
      since: row.created_at,
      impact: `Priorität ${PRIORITY_WORDS[row.priority] || row.priority}`,
    };
  }
  if (!row.assignee && !row.team_id && row.created_at <= now - HOUR) {
    return {
      key: "unassigned",
      problem: "Seit über einer Stunde niemandem zugewiesen",
      since: row.created_at,
      impact: null,
    };
  }
  if (row.due_at && row.due_at < bounds.start) {
    const days = Math.max(1, Math.floor((bounds.start - row.due_at) / DAY));
    return {
      key: "faellig_ueberfaellig",
      problem: days === 1 ? "Seit gestern überfällig" : `Seit ${days} Tagen überfällig`,
      since: row.due_at,
      impact: null,
    };
  }
  if (row.status === "wartet_kunde" && row.updated_at <= now - 3 * DAY) {
    const days = Math.floor((now - row.updated_at) / DAY);
    return {
      key: "wartet_kunde",
      problem: `Wartet seit ${days} Tagen auf den Kunden`,
      since: row.updated_at,
      impact: null,
    };
  }
  if (row.due_at && row.due_at >= bounds.start && row.due_at <= bounds.end) {
    return { key: "faellig_heute", problem: "Heute fällig", since: row.due_at, impact: null };
  }
  return null;
}

// Vertrag 2.3 (Heute-Runde 2026-09-26): WANN reißt es, und welche Art von Frist ist es? Getrennt
// von classify(), damit die Regeln oben unverändert bleiben — hier wird nur der Zeitpunkt
// abgelesen, den die gewinnende Regel ohnehin meint.
//   sla_verletzt   die überschrittene SLA-Frist (liegt in der Vergangenheit)
//   sla_bald       jetzt + Restzeit der offenen SLA-Frist
//   unassigned     eine Stunde nach Anlage (ab da greift die Regel)
//   faellig_*      das Fälligkeitsdatum des Tickets
//   wartet_kunde   keine Frist — steht in der Queue, nicht in „Heute"
function dueFor(key, row, now, calendar = null) {
  if (key === "sla_verletzt") {
    const due = row.sla_resolve_due_at && row.sla_resolve_due_at < now ? row.sla_resolve_due_at : row.sla_response_due_at;
    return { dueAt: iso(due), kind: "sla" };
  }
  if (key === "sla_bald") {
    // Die offene Frist selbst (bei Geschäftszeit ist „jetzt + Restzeit" nicht der Fälligkeitszeitpunkt).
    const sla = ticketSla(row, now, calendar);
    return { dueAt: sla.openDueAt ? iso(sla.openDueAt) : null, kind: "sla" };
  }
  if (key === "unassigned") return { dueAt: iso(row.created_at + HOUR), kind: "eingang" };
  if (key === "faellig_ueberfaellig" || key === "faellig_heute") return { dueAt: iso(row.due_at), kind: "frist" };
  return { dueAt: null, kind: null };
}

// Alle offenen Tickets aktiver Kunden, bewertet. Ohne Kundenfilter — die Console filtert selbst
// (Vertrag 2.2). `names` ist die Anzeigenamen-Tabelle aus server.js (username -> Name).
// scope: Kundenkreis (Pflicht). Die Console-Routen sind Dienstpfade (Welle 2, P6) und geben bis dahin SYSTEM mit.
function attentionItems(db, { now = Date.now(), baseUrl, names = new Map(), limit = 200, scope } = {}) {
  const rows = db
    .prepare(
      `SELECT t.*, c.name AS customer_name, c.central_id AS customer_central_id
         FROM tickets t JOIN customers c ON c.id = t.customer_id
        WHERE t.deleted_at IS NULL AND t.status NOT IN ('geloest','geschlossen') AND ${activeCustomerSql("t.customer_id", scope)}
        ORDER BY t.updated_at DESC`
    )
    .all();
  const calendar = settings.slaCalendar(db);
  const bounds = { ...dayBounds(now), calendar };
  const items = [];
  for (const row of rows) {
    const hit = classify(row, now, bounds);
    if (!hit) continue;
    const rule = RULES[RULE_RANK[hit.key]];
    const url = absUrl(baseUrl, ticketPath(row), row.customer_central_id);
    items.push({
      id: `${MODULE}:ticket:${row.id}`,
      severity: rule.severity,
      module: MODULE,
      customer: row.customer_central_id ? { id: row.customer_central_id, name: row.customer_name } : null,
      object: { type: "ticket", label: `${ticketLabel(row.number)} · ${row.title}`, url },
      problem: hit.problem,
      since: iso(hit.since || row.created_at),
      impact: hit.impact,
      // `owner` ist der BENUTZERNAME, nicht der Anzeigename: die Console filtert „Meine Arbeit"
      // damit gegen `X-Authentik-Username` (Review 1, Befund 2 — vorher stand hier „Anna Schmidt"
      // gegen „a.schmidt", die Ansicht war im Betrieb immer leer). Der Anzeigename steht daneben
      // in `ownerName`, damit die Oberfläche nicht doch wieder den Benutzernamen anzeigen muss.
      owner: row.assignee || null,
      ownerName: row.assignee ? names.get(row.assignee) || row.assignee : null,
      action: { label: "Ticket öffnen", url },
      ...dueFor(hit.key, row, now, calendar),
      _rank: RULE_RANK[hit.key],
      _since: hit.since || row.created_at,
    });
  }
  items.push(...floodAttentionItems(db, { now, baseUrl, scope }));
  items.push(...csatAttentionItems(db, { now, baseUrl, names, scope }));
  // Vertragsablauf (Paket P17 fristen): ein Eintrag je Vertrag ab der Stufe 60 Tage; wie ein überfälliges
  // Fälligkeitsdatum einsortiert, älteste Frist zuerst.
  for (const it of CONTRACT_REMINDERS.attentionItems(db, { now, baseUrl, scope })) {
    items.push({ ...it, _rank: RULE_RANK.faellig_ueberfaellig, _since: Date.parse(it.dueAt) });
  }
  // Wiederkehrende Störungen (Paket D2, lib/recurrence.js): Schwere info, ganz hinten in der Rangfolge.
  items.push(...RECUR.attentionItems(db, { now, baseUrl, scope }).map((it) => ({ ...it, _rank: RULES.length, _since: Date.parse(it.since) || now })));
  items.sort((a, b) => a._rank - b._rank || a._since - b._since);
  return items.slice(0, limit).map(({ _rank, _since, ...rest }) => rest);
}

// Alarmflut (Paket P7 auto-vorgaenge, lib/alerts.js): je Kunde und Quelle der jüngste Eintrag der
// letzten 24 Stunden, solange sein Sammelticket offen ist. Schlüssel (id = dedupeKey) mit
// Stundenanteil, damit die Console eine neue Flut als neuen Eintrag sieht.
const FLOOD_MAX_AGE = DAY;
function floodAttentionItems(db, { now = Date.now(), baseUrl, scope } = {}) {
  const rows = db
    .prepare(
      `SELECT f.*, c.name AS customer_name, c.central_id AS customer_central_id, t.number AS storm_number
         FROM alert_floods f
         JOIN customers c ON c.id = f.customer_id
         JOIN tickets t ON t.id = f.storm_ticket_id AND t.deleted_at IS NULL
        WHERE f.last_at >= ? AND t.status NOT IN ('geloest','geschlossen') AND ${activeCustomerSql("f.customer_id", scope)}
          AND f.id = (SELECT f2.id FROM alert_floods f2 WHERE f2.customer_id = f.customer_id AND f2.source = f.source
                       ORDER BY f2.last_at DESC, f2.id DESC LIMIT 1)
        ORDER BY f.last_at DESC LIMIT 50`
    )
    .all(now - FLOOD_MAX_AGE);
  return rows.map((row) => {
    const key = `${MODULE}:alarmflut:${row.customer_central_id || `kunde-${row.customer_id}`}:${row.source}:${row.hour_key}`;
    const url = absUrl(baseUrl, `/#/tickets/${row.storm_ticket_id}`, row.customer_central_id);
    return {
      id: key,
      dedupeKey: key,
      severity: "warning",
      module: MODULE,
      customer: row.customer_central_id ? { id: row.customer_central_id, name: row.customer_name } : null,
      object: { type: "ticket", label: `${ticketLabel(row.storm_number)} · Sammelticket`, url },
      problem: `Alarmflut bei ${row.customer_name}: ${row.alert_count} Alarme/h`,
      since: iso(row.first_at),
      impact: `${sourceLabel(row.source)}: mehr als ${HOURLY_TICKET_CAP} Alarme in einer Stunde, weitere landen im Sammelticket`,
      owner: null,
      ownerName: null,
      action: { label: "Sammelticket öffnen", url },
      _rank: RULE_RANK.sla_bald,
      _since: row.first_at,
    };
  });
}

// Schlechte Bewertung im Kundenportal (P16 csat): 1 oder 2 von 5, 14 Tage lang, Warnung (severity
// "warning") ans Team; Eigentümer ist der aktuelle Zuständige. Id mit Ticketkennung am Ende, damit die
// Sichtbarkeitsprüfung der Route (server.js, /:ticket:(d+)$/) auch diesen Eintrag je Ticket filtert.
// Kein Kommentar des Kunden in der Antwort -- er steht als interne Notiz im Ticket.
function csatAttentionItems(db, { now = Date.now(), baseUrl, names = new Map(), scope } = {}) {
  return CSAT.badRatings(db, { now, scope }).map((row) => {
    const url = absUrl(baseUrl, ticketPath({ id: row.ticket_id }), row.customer_central_id);
    return {
      id: `${MODULE}:csat:ticket:${row.ticket_id}`,
      severity: "warning",
      module: MODULE,
      customer: row.customer_central_id ? { id: row.customer_central_id, name: row.customer_name } : null,
      object: { type: "ticket", label: `${ticketLabel(row.number)} · ${row.title}`, url },
      problem: `Schlechte Bewertung im Kundenportal: ${row.score} von 5 (${CSAT.SCORE_WORDS[row.score]})`,
      since: iso(row.created_at),
      impact: "Der Kunde ist unzufrieden – der Kommentar steht als interne Notiz im Ticket.",
      owner: row.assignee || null,
      ownerName: row.assignee ? names.get(row.assignee) || row.assignee : null,
      action: { label: "Ticket öffnen", url },
      _rank: RULE_RANK.sla_bald,
      _since: row.created_at,
    };
  });
}

// --- Meine Tickets (Dashboard) ----------------------------------------------------------------------

// Startseite „Meine Tickets" (2026-09-29): nur zwei Zahlen — mir zugewiesen und in meinen Gruppen.
// Dieselben Regeln wie der Umfang-Umschalter der Ticketliste (?umfang=mir|gruppen, public/saved-
// views.js scopeFilter) und die Kennzahlen in /api/dashboard: offene Tickets aktiver Kunden, als
// Gruppe zählen nur aktive Teams. `visible` ist die Sichtbarkeitsprüfung je Ticket-ID aus
// server.js (null = alles sichtbar), `customerCentralId` der Kunde aus der Shell (optional).
function myTicketCounts(db, { username, customerCentralId = null, visible = null, scope } = {}) {
  if (!username) return { assigned: 0, groups: 0, hasGroups: false };
  const teamIds = new Set(db
    .prepare("SELECT tm.team_id AS id FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.username = ? AND t.active = 1")
    .all(username)
    .map((r) => r.id));
  const rows = db
    .prepare(
      `SELECT t.id, t.assignee, t.team_id
         FROM tickets t JOIN customers c ON c.id = t.customer_id
        WHERE t.deleted_at IS NULL AND t.status NOT IN ('geloest','geschlossen') AND ${activeCustomerSql("t.customer_id", scope)}
          ${customerCentralId ? "AND c.central_id = ?" : ""}`
    )
    .all(...(customerCentralId ? [customerCentralId] : []))
    .filter((r) => !visible || visible(r.id));
  return {
    assigned: rows.filter((r) => r.assignee === username).length,
    groups: teamIds.size ? rows.filter((r) => r.team_id && teamIds.has(r.team_id)).length : 0,
    hasGroups: teamIds.size > 0,
  };
}

// --- Suche ----------------------------------------------------------------------------------------

// Tickets (Nummer, Titel, Melder) und Verträge. `q` mindestens zwei Zeichen, `limit` höchstens 20 —
// beides prüft der Aufrufer, hier wird nur noch gekappt.
function searchResults(db, { q, limit = 20, baseUrl, now = Date.now(), scope } = {}) {
  const term = String(q || "").trim().slice(0, 100);
  if (term.length < 2) return [];
  const max = Math.min(20, Math.max(1, Number(limit) || 20));
  // `%` und `_` aus der Eingabe sind in LIKE Platzhalter: ohne Maskierung liefert die Suche nach
  // „%" die gesamte Liste (Review 1, Befund 17). Der Gegenschrägstrich wird mit `ESCAPE '\'`
  // an jeder LIKE-Klausel zum Maskierzeichen erklärt.
  const like = `%${term.replace(/[%_\\]/g, "\\$&")}%`;
  const numeric = term.replace(/^t-?/i, "");

  const tickets = db
    .prepare(
      `SELECT t.id, t.number, t.title, t.status, t.priority, t.reporter_name, t.updated_at,
              c.name AS customer_name, c.central_id AS customer_central_id
         FROM tickets t JOIN customers c ON c.id = t.customer_id
        WHERE t.deleted_at IS NULL AND (t.title LIKE ? ESCAPE '\\' OR t.reporter_name LIKE ? ESCAPE '\\' OR CAST(t.number AS TEXT) = ?)
          AND ${activeCustomerSql("t.customer_id", scope)}
        ORDER BY (CAST(t.number AS TEXT) = ?) DESC, t.updated_at DESC
        LIMIT ?`
    )
    .all(like, like, numeric, numeric, max);

  const results = tickets.map((r, i) => ({
    type: "ticket",
    label: `${ticketLabel(r.number)} · ${r.title}`,
    sub: `${STATUS_WORDS[r.status] || r.status} · ${r.customer_name}`,
    url: absUrl(baseUrl, ticketPath(r), r.customer_central_id),
    customer: r.customer_central_id ? { id: r.customer_central_id, name: r.customer_name } : null,
    // Ein Nummerntreffer steht oben, danach fällt die Bewertung mit der Position.
    score: Math.round((1 - i / (max + 1)) * 100) / 100,
  }));

  if (results.length < max) {
    const contracts = db
      .prepare(
        `SELECT ct.id, ct.name, ct.kind, ct.active, c.name AS customer_name, c.central_id AS customer_central_id
           FROM contracts ct JOIN customers c ON c.id = ct.customer_id
          WHERE ct.name LIKE ? ESCAPE '\\' AND ${activeCustomerSql("ct.customer_id", scope)}
          ORDER BY ct.active DESC, ct.name COLLATE NOCASE ASC
          LIMIT ?`
      )
      .all(like, max - results.length);
    for (const [i, r] of contracts.entries()) {
      results.push({
        type: "contract",
        label: r.name,
        sub: `${r.customer_name}${r.active ? "" : " · inaktiv"}`,
        url: absUrl(baseUrl, "/#/contracts", r.customer_central_id),
        customer: r.customer_central_id ? { id: r.customer_central_id, name: r.customer_name } : null,
        score: Math.round((0.5 - i / ((max + 1) * 2)) * 100) / 100,
      });
    }
  }
  return results.slice(0, max);
}

// --- Cockpit-Kachel (summary) ---------------------------------------------------------------------

// `kind` je Element (Vertrag 2.2): die drei Zähler (`count`), danach offene Tickets einzeln
// (`ticket`), zuletzt die aktiven Verträge mit Restkontingent (`contract`).
//
// Die REIHENFOLGE ist nicht Geschmack: das Cockpit kappt die Kachel hart bei acht Elementen
// (`customers/lib/cockpit.js`, MAX_ITEMS = 8). Standen die Einzeltickets vorn, fiel die Zeile
// „Aktive Verträge" immer heraus und von den Verträgen blieb höchstens einer übrig — die Kachel
// verlor genau ihre Kernaussage (Review 1, Befund 10). Drei Zähler + drei Tickets lassen jetzt in
// jedem Fall zwei Vertragszeilen übrig.
const SUMMARY_TICKET_LIMIT = 3;
const SUMMARY_ACTIVITY_LIMIT = 5;

// projects: null = Aufrufer ohne „projekte.sehen" (keine Projektzeilen), sonst { withPrices }.
function summaryItems(db, { customer, baseUrl, now = Date.now(), today = todayIso(), ticketLimit = SUMMARY_TICKET_LIMIT, projects = null } = {}) {
  const centralId = customer.central_id || null;
  const listUrl = absUrl(baseUrl, "/#/tickets", centralId);
  const contractsUrl = absUrl(baseUrl, "/#/contracts", centralId);
  const items = [];

  const openTotal = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND customer_id = ? AND status NOT IN ('geloest','geschlossen')").get(customer.id).n;
  const totalTickets = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND customer_id = ?").get(customer.id).n;
  const contracts = db.prepare("SELECT * FROM contracts WHERE customer_id = ? AND active = 1 ORDER BY id ASC").all(customer.id);
  items.push({ kind: "count", label: "Offene Tickets", value: openTotal, url: listUrl });
  items.push({ kind: "count", label: "Tickets gesamt", value: totalTickets, url: listUrl });
  items.push({ kind: "count", label: "Aktive Verträge", value: contracts.length, url: contractsUrl });
  // Projekte light (Welle 4): laufende Projekte und die zwei mit dem höchsten Budgetverbrauch.
  if (projects) items.push(...PROJECTS.summaryItems(db, customer, { url: absUrl(baseUrl, "/#/projekte", centralId), withPrices: projects.withPrices === true }));

  const open = db
    .prepare(
      `SELECT * FROM tickets
        WHERE deleted_at IS NULL AND customer_id = ? AND status NOT IN ('geloest','geschlossen')
        ORDER BY updated_at DESC LIMIT ?`
    )
    .all(customer.id, ticketLimit);
  const slaCalendar = settings.slaCalendar(db);
  for (const row of open) {
    const sla = ticketSla(row, now, slaCalendar);
    items.push({
      kind: "ticket",
      label: `${ticketLabel(row.number)} · ${row.title}`,
      value: STATUS_WORDS[row.status] || row.status,
      url: absUrl(baseUrl, ticketPath(row), centralId),
      severity: sla.worst === "verletzt" ? "critical" : sla.worst === "bald_faellig" ? "warning" : null,
      meta: { priority: row.priority, status: row.status },
    });
  }

  for (const contract of contracts) {
    const usage = contractUsage(db, contract, today);
    const value = usage.includedMinutes == null
      ? "ohne Kontingent"
      : usage.remainingMinutes >= 0
        ? `${(usage.remainingMinutes / 60).toFixed(1)} h übrig`
        : `${(Math.abs(usage.remainingMinutes) / 60).toFixed(1)} h über Kontingent`;
    items.push({
      kind: "contract",
      label: contract.name,
      value,
      url: contractsUrl,
      severity: usage.exceeded ? "warning" : null,
      meta: { minutesUsed: usage.minutesUsed, includedMinutes: usage.includedMinutes, percent: usage.percent },
    });
  }

  // „Letzte Tätigkeiten" für das Cockpit (Übersicht-Runde 2026-09-22): bis zu fünf, neueste zuerst,
  // bewusst am Ende — die Zähler und Verträge oben müssen die Acht-Elemente-Kappung überleben.
  // Label ist die Beschreibung der Tätigkeit (derselbe Text, der im Leistungsnachweis beim Kunden
  // landet, einzeilig und gekürzt); die interne Notiz geht NIE mit.
  const activities = db
    .prepare(
      `SELECT e.id, e.minutes, e.description, e.worked_on, e.activity_type, e.billable, e.author, u.name AS author_name,
              t.id AS ticket_id, t.number
         FROM time_entries e
         JOIN tickets t ON t.id = e.ticket_id AND t.deleted_at IS NULL
         LEFT JOIN users_seen u ON u.username = e.author
        WHERE e.customer_id = ?
        ORDER BY e.worked_on DESC, e.created_at DESC, e.id DESC
        LIMIT ?`
    )
    .all(customer.id, SUMMARY_ACTIVITY_LIMIT);
  for (const a of activities) {
    const code = a.activity_type || (a.billable ? "AZ0" : "AZOB");
    const text = String(a.description || "Tätigkeit").replace(/\s+/g, " ").trim();
    items.push({
      kind: "activity",
      label: text.length > 120 ? `${text.slice(0, 119)}…` : text,
      value: `${code} · ${hmm(a.minutes)}`,
      url: absUrl(baseUrl, ticketPath({ id: a.ticket_id }), centralId),
      meta: { date: a.worked_on, author: a.author_name || a.author, ticket: ticketLabel(a.number) },
    });
  }
  return items;
}

// Dauer als h:mm (90 → „1:30"), wie in der Summenzeile der Ticketakte.
function hmm(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

module.exports = { MODULE, attentionItems, csatAttentionItems, myTicketCounts, searchResults, summaryItems, classify, dueFor, absUrl, dayBounds, hmm, SUMMARY_TICKET_LIMIT, SUMMARY_ACTIVITY_LIMIT, STATUS_WORDS, PRIORITY_WORDS };
