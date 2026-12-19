// Alarm → Ticket (Tiefe-Runde, Paket alarm-ticket): EIN zentraler Weg, auf dem status, doku (RMM)
// und lookup aus Alarmen Tickets machen — `POST /api/internal/alerts` (server.js, Dienst-Token). Hier liegen Prüfung, Einstellungen und die Verarbeitung; server.js reicht
// nur die Bausteine des Service Desks herein (createTicket, setStatus, addEvent …), damit ein
// Alarm-Ticket genau wie jedes andere entsteht: Nummer, Vertrag/SLA, Anlage-Regeln, Ereignis.
//
// Regeln:
//   • Dedupe je (Quelle, externe ID): gibt es dazu ein OFFENES Ticket (nicht gelöst/geschlossen),
//     wird es fortgeschrieben statt neu angelegt. Ein erneutes „firing" nach einer Erholung schreibt
//     „erneut ausgelöst (n×)" als interne Notiz; ein doppeltes „firing" ohne Erholung dazwischen
//     (Wiederholung des Senders) zählt nur mit, ohne Notiz — sonst füllt ein gesprächiger Sender
//     das Ticket.
//   • „resolved" schreibt „Erholt um …" als interne Notiz (mit `note` des Senders: „Aufgelöst um
//     … — <note>", etwa „Von Hand aufgelöst von …"). Lösen nur, wenn die Einstellung
//     „automatisch lösen" an ist (Vorgabe: aus) und alle Alarme des Tickets erholt sind.
//   • „stale" (Re-Audit R1, N8): der Sender hat den Alarm ohne Erholung geschlossen („Zustand seit
//     über 24 h unbekannt" — Gerät still). Nur interne Notiz; zählt weiter als NICHT erholt, löst
//     also nie automatisch. Ein späteres „firing" gilt als erneut ausgelöst, „resolved" als Erholung.
//   • Rückkanal (Einstellung „Alarm beim Lösen des Tickets auflösen", Vorgabe AN): wird ein
//     Alarm-Ticket von Hand gelöst oder geschlossen, meldet server.js die noch nicht erholten
//     doku-Alarme an doku (closeSourceAlerts) und vermerkt das Ergebnis als interne Notiz.
//   • Auto-Lösen je Kunde (Paket P7 auto-vorgaenge): ob ein Alarm-Ticket bei der Erholung gelöst
//     wird, entscheidet der Kundenschalter „Automatisch schließen bei Entwarnung" des Ticket-Kunden
//     (customers, lib/customer-automation.js: Cache 60 s, Ausfall → letzter Wert, sonst an). Die
//     globale Einstellung gilt nur noch als Rückfall: Ticket ohne zentralen Kunden (Unzugeordnet)
//     oder Kundenstamm nicht eingerichtet.
//   • Sturmschutz: mehr als N neue Alarm-Tickets je Kunde in M Minuten → weitere Alarme landen in
//     EINEM Sammelticket des Kunden (je Alarm eine Notiz). Solange es offen ist, gehen ALLE neuen
//     Alarme des Kunden dorthin, auch nach dem Zeitfenster. Für den Sammelkunden „Unzugeordnet"
//     zählt und sammelt jede Quelle getrennt (ein Sturm aus lookup legt status nicht still).
//   • Obergrenze (P7): höchstens HOURLY_TICKET_CAP (20) neue Alarm-Tickets je Kunde und Quelle in
//     60 Minuten — darüber greift derselbe Sammelticket-Weg. Kommen mehr als 20 Alarme einer Quelle
//     in 60 Minuten, steht die Alarmflut zusätzlich in der Attention Queue (Tabelle alert_floods,
//     Migration 48; Anzeige lib/console.js), Schlüssel mit Stundenanteil.
//   • Kundenportal: Alarm-Tickets (auch das Sammelticket) entstehen verborgen (portal_hidden),
//     außer die Einstellung „im Kundenportal zeigen" ist an. Interne Links stehen nie in der
//     Beschreibung (die sieht der Kunde), nur in der Alarm-Tabelle und internen Notizen.
//   • Deep-Links nur http(s) auf der eigenen Domain (DOMAIN bzw. *.DOMAIN).
//   • Priorität aus der Schwere (in der Verwaltung einstellbar), Kategorie „Alarm", Quelle
//     „monitoring"; Vertrag und SLA wie bei jedem Ticket (createTicket → resolveContract).
const { serviceFetch, canCall } = require("@emha/stack-core/service-auth");
const { appName } = require("@emha/stack-core/app-names");
const { PRIORITIES } = require("./sla");

const SOURCES = ["status", "doku-rmm", "lookup"];
// Welcher Dienst (Token-Absender, req.serviceCaller) welche Quelle melden darf: der Rumpfwert
// `source` allein beweist nichts — sonst löst lookup per „doku-rmm" fremde RMM-Alarme (Audit A6).
const SOURCE_OF_CALLER = { status: "status", doku: "doku-rmm", lookup: "lookup" };
function sourceMatchesCaller(caller, source) {
  return Object.prototype.hasOwnProperty.call(SOURCE_OF_CALLER, caller || "") && SOURCE_OF_CALLER[caller] === source;
}
const SOURCE_LABELS = { status: appName("status"), "doku-rmm": appName("doku"), lookup: "Watchlist", sammel: "Sammelticket" };
const SEVERITIES = ["critical", "error", "warning", "info"];
const SEVERITY_LABELS = { critical: "kritisch", error: "Fehler", warning: "Warnung", info: "Hinweis" };
const STATES = ["firing", "resolved", "stale"];
const CATEGORY = "Alarm";
const TICKET_SOURCE = "monitoring";
const COMMENT_AUTHOR = "Alarm";
const STORM_SOURCE = "sammel";
const CLOSED = ["geloest", "geschlossen"];

const SETTINGS_KEY = "alert_rules";
const DEFAULT_SETTINGS = Object.freeze({
  priorities: Object.freeze({ critical: "kritisch", error: "hoch", warning: "normal", info: "niedrig" }),
  autoResolve: false,
  portalVisible: false,
  stormLimit: 5,
  stormWindowMin: 5,
  // Rückkanal: Ticket gelöst/geschlossen → Alarm in doku auflösen (nur doku-rmm, keine Sonderalarme).
  // Vorgabe AN (W0-5): sonst blieb der Alarm nach dem Lösen des Tickets in doku offen; abschaltbar.
  resolveSourceOnClose: true,
});
const STORM_LIMIT_MAX = 100;
const STORM_WINDOW_MAX = 240;
// Paket P7: feste Obergrenze je Kunde und Quelle (nicht einstellbar, Spec).
const HOURLY_TICKET_CAP = 20;
const FLOOD_WINDOW_MS = 60 * 60 * 1000;

// Stundenanteil des Flut-Schlüssels, UTC: "2026-10-01T13".
function floodHourKey(ms) {
  return new Date(ms).toISOString().slice(0, 13);
}

const LIMITS = { externalId: 200, title: 200, text: 4000, url: 500, ref: 200, centralId: 64, note: 500 };
const EXTERNAL_ID_RE = /^[A-Za-z0-9._:\-\/]+$/;
const SEVERITY_RANK = { info: 0, warning: 1, error: 2, critical: 3 };

// Deep-Link nur auf die eigene Domain: http(s), Host = DOMAIN oder *.DOMAIN.
function allowedLink(url, domain) {
  let parsed = null;
  try { parsed = new URL(url); } catch { return false; }
  if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) return false;
  const d = String(domain || "").toLowerCase().replace(/^\.+|\.+$/g, "");
  const host = parsed.hostname.toLowerCase();
  return !!d && (host === d || host.endsWith(`.${d}`));
}

function str(v) {
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

// Ablehnender Schritt vor jeder Verarbeitung (Bauregel 16). `sanitizeDevice` ist
// lib/doku-devices.js sanitizeRef — dieselbe Form wie am normalen Ticket.
function validateAlert(body, { sanitizeDevice, domain = process.env.DOMAIN || "localhost" } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Rumpf muss ein Objekt sein" };
  const source = str(body.source);
  if (!SOURCES.includes(source)) return { error: `source muss eine aus ${SOURCES.join(", ")} sein` };
  const externalId = str(body.externalId != null ? body.externalId : body.alertId);
  if (!externalId) return { error: "externalId fehlt" };
  if (externalId.length > LIMITS.externalId || !EXTERNAL_ID_RE.test(externalId)) return { error: "externalId ist ungültig" };
  const state = body.state == null || body.state === "" ? "firing" : str(body.state);
  if (!STATES.includes(state)) return { error: "state muss firing, resolved oder stale sein" };
  const note = str(body.note);
  if (note.length > LIMITS.note) return { error: `note darf höchstens ${LIMITS.note} Zeichen haben` };
  const severity = body.severity == null || body.severity === "" ? "warning" : str(body.severity).toLowerCase();
  if (!SEVERITIES.includes(severity)) return { error: `severity muss eine aus ${SEVERITIES.join(", ")} sein` };
  const title = str(body.title);
  if (!title) return { error: "title fehlt" };
  if (title.length > LIMITS.title) return { error: `title darf höchstens ${LIMITS.title} Zeichen haben` };
  const text = str(body.text != null ? body.text : body.detail);
  if (text.length > LIMITS.text) return { error: `text darf höchstens ${LIMITS.text} Zeichen haben` };
  let url = null;
  if (body.url != null && body.url !== "") {
    url = str(body.url);
    if (url.length > LIMITS.url || !allowedLink(url, domain)) return { error: "url muss eine http(s)-Adresse auf der eigenen Domain sein" };
  }
  const customerCentralId = str(body.customerCentralId) || null;
  if (customerCentralId && customerCentralId.length > LIMITS.centralId) return { error: "customerCentralId ist zu lang" };
  const ref = str(body.ref) || null;
  if (ref && ref.length > LIMITS.ref) return { error: `ref darf höchstens ${LIMITS.ref} Zeichen haben` };
  let deviceRef = null;
  if (body.deviceRef != null && body.deviceRef !== "") {
    if (!customerCentralId) return { error: "deviceRef braucht customerCentralId" };
    if (typeof sanitizeDevice !== "function") return { error: "deviceRef wird nicht unterstützt" };
    const d = sanitizeDevice({ ...(typeof body.deviceRef === "object" ? body.deviceRef : {}), customerCentralId });
    if (!d || d.error) return { error: `deviceRef: ${(d && d.error) || "ungültig"}` };
    deviceRef = d.value;
  }
  let at = null;
  if (body.at != null && body.at !== "") {
    const n = typeof body.at === "number" ? body.at : Date.parse(body.at);
    if (!Number.isFinite(n) || n <= 0) return { error: "at ist kein gültiger Zeitpunkt" };
    at = Math.round(n);
  }
  return { value: { source, externalId, state, severity, title, text, url, customerCentralId, ref: ref || (deviceRef ? deviceRef.name : null), deviceRef, at, note } };
}

// --- Einstellungen (Verwaltung → „Alarme") -------------------------------------------------------
function readSettings(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(SETTINGS_KEY);
  const out = { priorities: { ...DEFAULT_SETTINGS.priorities }, autoResolve: DEFAULT_SETTINGS.autoResolve, portalVisible: DEFAULT_SETTINGS.portalVisible, stormLimit: DEFAULT_SETTINGS.stormLimit, stormWindowMin: DEFAULT_SETTINGS.stormWindowMin, resolveSourceOnClose: DEFAULT_SETTINGS.resolveSourceOnClose };
  if (!row) return out;
  let parsed;
  try { parsed = JSON.parse(row.value); } catch { return out; }
  if (!parsed || typeof parsed !== "object") return out;
  if (parsed.priorities && typeof parsed.priorities === "object") {
    for (const sev of SEVERITIES) if (PRIORITIES.includes(parsed.priorities[sev])) out.priorities[sev] = parsed.priorities[sev];
  }
  if (typeof parsed.autoResolve === "boolean") out.autoResolve = parsed.autoResolve;
  if (typeof parsed.portalVisible === "boolean") out.portalVisible = parsed.portalVisible;
  if (typeof parsed.resolveSourceOnClose === "boolean") out.resolveSourceOnClose = parsed.resolveSourceOnClose;
  if (Number.isInteger(parsed.stormLimit) && parsed.stormLimit >= 1 && parsed.stormLimit <= STORM_LIMIT_MAX) out.stormLimit = parsed.stormLimit;
  if (Number.isInteger(parsed.stormWindowMin) && parsed.stormWindowMin >= 1 && parsed.stormWindowMin <= STORM_WINDOW_MAX) out.stormWindowMin = parsed.stormWindowMin;
  return out;
}

function validateSettings(body) {
  if (!body || typeof body !== "object") return { error: "Rumpf muss ein Objekt sein" };
  const priorities = {};
  for (const sev of SEVERITIES) {
    const p = body.priorities && body.priorities[sev];
    if (!PRIORITIES.includes(p)) return { error: `Priorität für „${SEVERITY_LABELS[sev]}“ muss niedrig, normal, hoch oder kritisch sein` };
    priorities[sev] = p;
  }
  if (typeof body.autoResolve !== "boolean") return { error: "autoResolve muss ein Wahrheitswert sein" };
  if (body.portalVisible !== undefined && typeof body.portalVisible !== "boolean") return { error: "portalVisible muss ein Wahrheitswert sein" };
  if (body.resolveSourceOnClose !== undefined && typeof body.resolveSourceOnClose !== "boolean") return { error: "resolveSourceOnClose muss ein Wahrheitswert sein" };
  const stormLimit = Number(body.stormLimit);
  if (!Number.isInteger(stormLimit) || stormLimit < 1 || stormLimit > STORM_LIMIT_MAX) return { error: `Sturmschutz: Anzahl muss eine ganze Zahl von 1 bis ${STORM_LIMIT_MAX} sein` };
  const stormWindowMin = Number(body.stormWindowMin);
  if (!Number.isInteger(stormWindowMin) || stormWindowMin < 1 || stormWindowMin > STORM_WINDOW_MAX) return { error: `Sturmschutz: Zeitraum muss eine ganze Zahl von 1 bis ${STORM_WINDOW_MAX} Minuten sein` };
  return { value: { priorities, autoResolve: body.autoResolve, portalVisible: body.portalVisible === true, stormLimit, stormWindowMin, resolveSourceOnClose: body.resolveSourceOnClose !== false } };
}

function writeSettings(db, value, actor) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).run(SETTINGS_KEY, JSON.stringify(value), Date.now(), actor || null);
}

// Die Container setzen kein TZ — ohne timeZone stünde hier UTC (Audit A6).
function fmtTime(ms) {
  return new Date(ms).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function sourceLabel(source) {
  return SOURCE_LABELS[source] || source;
}

// Kurzbeschreibung eines Alarms für Notizen (eine Zeile).
function alertLine(a) {
  return `${a.title}${a.ref ? ` (${a.ref})` : ""} · ${sourceLabel(a.source)} · ${SEVERITY_LABELS[a.severity] || a.severity}`;
}

function ticketDescription(a) {
  const lines = [];
  if (a.text) lines.push(a.text, "");
  lines.push(`Quelle: ${sourceLabel(a.source)}`);
  if (a.ref) lines.push(`Betroffen: ${a.ref}`);
  lines.push(`Schwere: ${SEVERITY_LABELS[a.severity] || a.severity}`);
  lines.push(`Ausgelöst: ${fmtTime(a.at)}`);
  // Kein Deep-Link hier: die Beschreibung kann im Kundenportal stehen. Der Link steht in der
  // Alarm-Tabelle (Ticketakte, nur intern).
  return lines.join("\n");
}

// deps: { db, createTicket, setStatus, addEvent, unassignedCustomerId, ticketLabel, ticketUrl, linkTickets,
//         automation } — automation: lib/customer-automation.js (get(centralId)), optional (P7).
function createAlertIntake(deps) {
  const { db } = deps;
  const q = {
    openFor: db.prepare(
      `SELECT a.*, t.status AS ticket_status FROM ticket_alerts a JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
        WHERE a.source = ? AND a.external_id = ? AND a.active = 1 AND t.status NOT IN ('geloest', 'geschlossen')
        ORDER BY a.id DESC LIMIT 1`
    ),
    // Eindeutig je (source, external_id) ist nur die AKTIVE Zeile (partieller UNIQUE-Index,
    // Migration 23). Bevor ein neues Ticket für denselben Alarm entsteht, tritt die alte zurück.
    deactivate: db.prepare("UPDATE ticket_alerts SET active = 0 WHERE source = ? AND external_id = ? AND active = 1"),
    hide: db.prepare("UPDATE tickets SET portal_hidden = 1 WHERE id = ?"),
    severity: db.prepare("UPDATE ticket_alerts SET severity = ?, last_at = ? WHERE id = ?"),
    lastFor: db.prepare("SELECT ticket_id FROM ticket_alerts WHERE source = ? AND external_id = ? ORDER BY id DESC LIMIT 1"),
    insert: db.prepare(
      `INSERT INTO ticket_alerts (ticket_id, source, external_id, grouped, severity, title, ref_label, url, state, fire_count, first_at, last_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'firing', 1, ?, ?)`
    ),
    refire: db.prepare("UPDATE ticket_alerts SET fire_count = fire_count + 1, state = 'firing', resolved_at = NULL, last_at = ?, severity = ?, url = COALESCE(?, url) WHERE id = ?"),
    resolve: db.prepare("UPDATE ticket_alerts SET state = 'resolved', resolved_at = ?, last_at = ? WHERE id = ?"),
    stale: db.prepare("UPDATE ticket_alerts SET state = 'stale', last_at = ? WHERE id = ?"),
    bump: db.prepare("UPDATE ticket_alerts SET fire_count = fire_count + 1, last_at = ? WHERE id = ?"),
    comment: db.prepare("INSERT INTO ticket_comments (ticket_id, author, body, internal, created_at) VALUES (?, ?, ?, 1, ?)"),
    touch: db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?"),
    ticket: db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?"),
    customerByCentral: db.prepare("SELECT id, active FROM customers WHERE central_id = ?"),
    customer: db.prepare("SELECT id, name FROM customers WHERE id = ?"),
    stormCount: db.prepare(
      `SELECT COUNT(*) AS n FROM ticket_alerts a JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
        WHERE t.customer_id = ? AND a.grouped = 0 AND a.source <> 'sammel' AND a.first_at >= ?`
    ),
    stormCountBySource: db.prepare(
      `SELECT COUNT(*) AS n FROM ticket_alerts a JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
        WHERE t.customer_id = ? AND a.grouped = 0 AND a.source = ? AND a.first_at >= ?`
    ),
    ensureCategory: db.prepare("INSERT OR IGNORE INTO categories (name, sort_order, active, created_at) VALUES (?, 50, 1, ?)"),
    // „stale" zählt als nicht erholt: ein ohne Erholung geschlossener Alarm darf das Ticket nie
    // über die Erholung eines anderen Alarms automatisch lösen lassen.
    stillFiring: db.prepare("SELECT COUNT(*) AS n FROM ticket_alerts WHERE ticket_id = ? AND source <> 'sammel' AND state IN ('firing', 'stale')"),
    // Rückkanal: noch nicht erholte Alarme eines Tickets je Quelle.
    unresolvedFor: db.prepare("SELECT external_id FROM ticket_alerts WHERE ticket_id = ? AND source = ? AND active = 1 AND state IN ('firing', 'stale') ORDER BY id LIMIT 50"),
    // P7 Obergrenze: Einzeltickets bzw. alle Alarme (auch gesammelte) je Kunde und Quelle seit …
    hourTickets: db.prepare(
      `SELECT COUNT(*) AS n FROM ticket_alerts a JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
        WHERE t.customer_id = ? AND a.source = ? AND a.grouped = 0 AND a.first_at >= ?`
    ),
    hourAlerts: db.prepare(
      `SELECT COUNT(*) AS n FROM ticket_alerts a JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
        WHERE t.customer_id = ? AND a.source = ? AND a.first_at >= ?`
    ),
    floodFind: db.prepare("SELECT id FROM alert_floods WHERE customer_id = ? AND source = ? AND hour_key = ? ORDER BY id DESC LIMIT 1"),
    floodInsert: db.prepare("INSERT INTO alert_floods (customer_id, source, hour_key, alert_count, storm_ticket_id, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
    floodUpdate: db.prepare("UPDATE alert_floods SET alert_count = MAX(alert_count, ?), storm_ticket_id = ?, last_at = ? WHERE id = ?"),
    // P7 Auto-Lösen je Kunde: der Kunde des Tickets, an dem der offene Alarm hängt.
    openTicketCentral: db.prepare(
      `SELECT c.central_id FROM ticket_alerts a JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL JOIN customers c ON c.id = t.customer_id
        WHERE a.source = ? AND a.external_id = ? AND a.active = 1 AND t.status NOT IN ('geloest', 'geschlossen')
        ORDER BY a.id DESC LIMIT 1`
    ),
  };

  function addNote(ticketId, body, now) {
    q.comment.run(ticketId, COMMENT_AUTHOR, body, now);
    q.touch.run(now, ticketId);
  }

  function ticketInfo(id) {
    const t = q.ticket.get(id);
    if (!t) return null;
    return { id: t.id, number: t.number, label: deps.ticketLabel(t.number), url: deps.ticketUrl(t), status: t.status };
  }

  // Lokaler Kunde zur zentralen Kennung. Unbekannt, ohne Kennung oder im Papierkorb → der
  // Sammelkunde „Unzugeordnet" (wie beim Mail-Eingang); der Alarm geht nicht verloren, die
  // Zuordnung steht im Text.
  function customerFor(a) {
    if (a.customerCentralId) {
      const c = q.customerByCentral.get(a.customerCentralId);
      if (c && (c.active == null || c.active)) return { id: c.id, matched: true };
    }
    return { id: deps.unassignedCustomerId(db), matched: false };
  }

  function newTicket(a, customer, settings, now, { title, description, severity }) {
    // Kategorie „Alarm" beim ersten Alarm-Ticket anlegen; eine vorhandene (auch deaktivierte)
    // bleibt, wie sie ist.
    q.ensureCategory.run(CATEGORY, now);
    const result = deps.createTicket({
      value: {
        customerId: customer.id, contractId: null,
        title: title.slice(0, 200), description,
        priority: settings.priorities[severity] || "normal", category: CATEGORY,
        assignee: null, teamId: null, reporterName: sourceLabel(a.source), reporterEmail: null,
        dueAt: null, tagIds: [], templateId: null, contactCentralId: null,
      },
      source: TICKET_SOURCE,
      actor: null,
      now,
    });
    if (result.error) {
      const err = new Error(result.error);
      err.status = result.status || 400;
      throw err;
    }
    // Kundenportal: Alarm-Tickets bleiben verborgen, außer die Verwaltung will es anders.
    if (!settings.portalVisible) q.hide.run(result.ticket.id);
    return result.ticket;
  }

  // Sammelticket-Schlüssel: je Kunde; beim Sammelkunden „Unzugeordnet" je Kunde UND Quelle.
  function stormKey(customer, a) {
    return customer.matched ? `kunde:${customer.id}` : `kunde:${customer.id}:${a.source}`;
  }

  // capped: die Obergrenze je Quelle und Stunde (P7) hat gegriffen, nicht der einstellbare Sturmschutz.
  function stormTicketFor(customer, a, settings, now, { capped = false } = {}) {
    const key = stormKey(customer, a);
    const open = q.openFor.get(STORM_SOURCE, key);
    if (open) return { ticketId: open.ticket_id, markerId: open.id, created: false };
    q.deactivate.run(STORM_SOURCE, key);
    const name = (q.customer.get(customer.id) || {}).name || "Kunde";
    const reason = capped
      ? `Mehr als ${HOURLY_TICKET_CAP} neue Alarm-Tickets in einer Stunde (Quelle: ${sourceLabel(a.source)}). `
      : `Mehr als ${settings.stormLimit} neue Alarm-Tickets in ${settings.stormWindowMin} Minuten. `;
    const ticket = newTicket(a, customer, settings, now, {
      title: `Alarmsturm bei ${name}: weitere Alarme gesammelt`,
      description: reason + "Weitere Alarme dieses Kunden landen als Notiz in diesem Sammelticket, bis es gelöst oder geschlossen ist.",
      severity: a.severity,
    });
    const info = q.insert.run(ticket.id, STORM_SOURCE, key, 0, a.severity, "Sammelticket", name, null, now, now);
    deps.addEvent(ticket.id, null, "alarm_sammel", capped ? { limit: HOURLY_TICKET_CAP, minuten: 60 } : { limit: settings.stormLimit, minuten: settings.stormWindowMin }, now);
    return { ticketId: ticket.id, markerId: info.lastInsertRowid, created: true };
  }

  // Alarmflut (P7): mehr als HOURLY_TICKET_CAP Alarme einer Quelle in 60 Minuten. Eine Zeile je
  // Kunde, Quelle und Stunde; innerhalb der Stunde wird sie fortgeschrieben.
  function recordFlood(customerId, source, count, stormTicketId, now) {
    const hourKey = floodHourKey(now);
    const row = q.floodFind.get(customerId, source, hourKey);
    if (row) q.floodUpdate.run(count, stormTicketId, now, row.id);
    else q.floodInsert.run(customerId, source, hourKey, count, stormTicketId, now, now);
  }

  // Liefert { action, ticketId, created } — created: ein neues Ticket ist entstanden (für die
  // Anlage-Mail NACH dem Commit). opts.autoResolve: Kundenschalter (policyFor); fehlt er, gilt die
  // globale Einstellung.
  function handleInTx(a, now, opts = {}) {
    const at = a.at || now;
    const settings = readSettings(db);
    const autoResolve = typeof opts.autoResolve === "boolean" ? opts.autoResolve : settings.autoResolve;
    const open = q.openFor.get(a.source, a.externalId);

    if (a.state === "stale") {
      if (!open) return { action: "ignored", ticketId: null };
      if (open.state !== "firing") return { action: "duplicate", ticketId: open.ticket_id };
      q.stale.run(now, open.id);
      addNote(open.ticket_id, `Alarm ohne Erholung geschlossen um ${fmtTime(at)}: ${alertLine({ ...a, ref: a.ref || open.ref_label })}` +
        `\n${a.note || "Zustand unbekannt (keine aktuellen Messwerte) — das Problem kann weiter bestehen. Ticket bleibt offen."}`, now);
      deps.addEvent(open.ticket_id, null, "alarm_unbekannt", { quelle: a.source, alarm: a.externalId }, now);
      return { action: "stale", ticketId: open.ticket_id };
    }

    if (a.state === "resolved") {
      if (!open) return { action: "ignored", ticketId: null };
      if (open.state === "resolved") return { action: "duplicate", ticketId: open.ticket_id };
      q.resolve.run(at, now, open.id);
      addNote(open.ticket_id, a.note
        ? `Aufgelöst um ${fmtTime(at)}: ${alertLine({ ...a, ref: a.ref || open.ref_label })}\n${a.note}`
        : `Erholt um ${fmtTime(at)}: ${alertLine({ ...a, ref: a.ref || open.ref_label })}`, now);
      deps.addEvent(open.ticket_id, null, a.note ? "alarm_aufgeloest" : "alarm_erholt", { quelle: a.source, alarm: a.externalId }, now);
      let resolvedTicket = false;
      if (autoResolve && !open.grouped && q.stillFiring.get(open.ticket_id).n === 0) {
        const row = q.ticket.get(open.ticket_id);
        if (row && !CLOSED.includes(row.status)) {
          deps.setStatus(row, "geloest", null, now, { grund: "Alarm erholt" });
          resolvedTicket = true;
        }
      }
      return { action: resolvedTicket ? "resolved-ticket" : "resolved", ticketId: open.ticket_id };
    }

    // firing
    if (open) {
      if (open.state === "firing") {
        q.bump.run(now, open.id);
        // Schwere steigt (z. B. Zertifikat: Warnung → kritisch): als Notiz festhalten.
        if ((SEVERITY_RANK[a.severity] || 0) > (SEVERITY_RANK[open.severity] || 0)) {
          q.severity.run(a.severity, now, open.id);
          addNote(open.ticket_id, `Schwere erhöht um ${fmtTime(at)}: ${SEVERITY_LABELS[open.severity] || open.severity} → ${SEVERITY_LABELS[a.severity]} · ${alertLine({ ...a, ref: a.ref || open.ref_label })}${a.text ? `\n${a.text}` : ""}`, now);
          deps.addEvent(open.ticket_id, null, "alarm_schwere", { quelle: a.source, alarm: a.externalId, schwere: a.severity }, now);
          return { action: "escalated", ticketId: open.ticket_id };
        }
        return { action: "duplicate", ticketId: open.ticket_id };
      }
      q.refire.run(now, a.severity, a.url, open.id);
      const n = open.fire_count + 1;
      addNote(open.ticket_id, `Alarm erneut ausgelöst (${n}×) um ${fmtTime(at)}: ${alertLine({ ...a, ref: a.ref || open.ref_label })}${a.text ? `\n${a.text}` : ""}`, now);
      deps.addEvent(open.ticket_id, null, "alarm_erneut", { quelle: a.source, alarm: a.externalId, anzahl: n }, now);
      return { action: "refired", ticketId: open.ticket_id };
    }

    const customer = customerFor(a);
    const windowStart = now - settings.stormWindowMin * 60000;
    // Ein offenes Sammelticket des Kunden gewinnt immer — auch wenn das Zeitfenster schon vorbei
    // ist; erst wenn es erledigt ist, entstehen wieder Einzeltickets.
    const openStorm = q.openFor.get(STORM_SOURCE, stormKey(customer, a));
    const recent = customer.matched ? q.stormCount.get(customer.id, windowStart).n : q.stormCountBySource.get(customer.id, a.source, windowStart).n;
    // P7 Obergrenze je Kunde UND Quelle in 60 Minuten (zusätzlich zum einstellbaren Sturmschutz).
    const hourStart = now - FLOOD_WINDOW_MS;
    const capped = q.hourTickets.get(customer.id, a.source, hourStart).n >= HOURLY_TICKET_CAP;
    if (openStorm || recent >= settings.stormLimit || capped) {
      const storm = stormTicketFor(customer, a, settings, now, { capped: capped && !openStorm && recent < settings.stormLimit });
      q.deactivate.run(a.source, a.externalId);
      q.insert.run(storm.ticketId, a.source, a.externalId, 1, a.severity, a.title, a.ref, a.url, now, now);
      q.bump.run(now, storm.markerId);
      addNote(storm.ticketId, `Weiterer Alarm um ${fmtTime(at)}: ${alertLine(a)}${a.url ? `\nZum Alarm: ${a.url}` : ""}${a.text ? `\n${a.text}` : ""}`, now);
      const perHour = q.hourAlerts.get(customer.id, a.source, hourStart).n;
      if (perHour > HOURLY_TICKET_CAP) recordFlood(customer.id, a.source, perHour, storm.ticketId, now);
      return { action: "grouped", ticketId: storm.ticketId, created: storm.created };
    }

    const previous = q.lastFor.get(a.source, a.externalId);
    const description = ticketDescription({ ...a, at }) +
      (customer.matched ? "" : `\n\nKunde nicht zugeordnet${a.customerCentralId ? ` (Kennung ${a.customerCentralId} unbekannt)` : ""} — bitte umhängen.`);
    const ticket = newTicket(a, customer, settings, now, { title: a.title, description, severity: a.severity });
    if (a.deviceRef && customer.matched) {
      db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ?").run(JSON.stringify(a.deviceRef), ticket.id);
      deps.addEvent(ticket.id, null, "device", { name: a.deviceRef.name }, now);
    }
    q.deactivate.run(a.source, a.externalId);
    q.insert.run(ticket.id, a.source, a.externalId, 0, a.severity, a.title, a.ref, a.url, now, now);
    deps.addEvent(ticket.id, null, "alarm", { quelle: a.source, alarm: a.externalId, schwere: a.severity }, now);
    // Derselbe Alarm hatte schon ein (inzwischen erledigtes) Ticket: verknüpfen, damit die
    // Vorgeschichte einen Klick entfernt ist.
    if (previous && previous.ticket_id !== ticket.id && typeof deps.linkTickets === "function") deps.linkTickets(ticket.id, previous.ticket_id, now);
    return { action: "created", ticketId: ticket.id, created: true };
  }

  function handle(a, now = Date.now(), opts = {}) {
    const out = db.transaction(() => handleInTx(a, now, opts))();
    return { ...out, ticket: out.ticketId ? ticketInfo(out.ticketId) : null };
  }

  // P7: Kundenschalter VOR der (synchronen) Transaktion holen. Nur eine Erholung braucht ihn; es
  // zählt der Kunde des Tickets, an dem der offene Alarm hängt (es kann umgehängt worden sein).
  // Kein zentraler Kunde oder Kundenstamm nicht eingerichtet → {} (globale Einstellung). Wirft nie.
  async function policyFor(a) {
    if (a.state !== "resolved" || !deps.automation || typeof deps.automation.get !== "function") return {};
    try {
      const row = q.openTicketCentral.get(a.source, a.externalId);
      if (!row || !row.central_id) return {};
      const sw = await deps.automation.get(row.central_id);
      if (!sw || sw.source === "unconfigured" || sw.source === "none" || typeof sw.autoResolve !== "boolean") return {};
      return { autoResolve: sw.autoResolve };
    } catch (err) {
      console.error("Alarm: Kundenschalter Auto-Lösen nicht lesbar:", err.message);
      return {};
    }
  }

  async function receive(a, now) {
    const opts = await policyFor(a);
    return handle(a, now == null ? Date.now() : now, opts);
  }

  // Für die Ticketakte: die Alarme eines Tickets (beim Sammelticket die gesammelten).
  function alertsForTicket(ticketId) {
    return db
      .prepare("SELECT * FROM ticket_alerts WHERE ticket_id = ? AND source <> 'sammel' ORDER BY first_at ASC, id ASC")
      .all(ticketId)
      .map((r) => ({
        source: r.source, sourceLabel: sourceLabel(r.source), externalId: r.external_id, title: r.title, ref: r.ref_label,
        severity: r.severity, severityLabel: SEVERITY_LABELS[r.severity] || r.severity, state: r.state,
        fireCount: r.fire_count, grouped: !!r.grouped, firstAt: r.first_at, lastAt: r.last_at, resolvedAt: r.resolved_at, url: r.url,
      }));
  }

  // Rückkanal (Re-Audit R1, N9): ein Alarm-Ticket wurde von Hand gelöst oder geschlossen. Ist die
  // Einstellung „Alarm beim Lösen des Tickets auflösen" an, gehen die noch nicht erholten
  // doku-Alarme des Tickets an doku (POST /api/internal/rmm/alert-ticket-closed, Dienst-Token); doku löst normale Alarme auf und meldet Sonderalarme (Vorfall,
  // Gesundheits-Tor, Standort) als übersprungen. Beides landet als interne Notiz im Ticket.
  // Läuft nach dem Commit, wirft nie. opts: { baseUrl, fetchImpl, timeoutMs, now }.
  async function closeSourceAlerts(row, status, actor, opts = {}) {
    try {
      if (!row || !["geloest", "geschlossen"].includes(status) || !actor) return { skipped: "kein-anlass" };
      const settings = readSettings(db);
      if (!settings.resolveSourceOnClose) return { skipped: "aus" };
      if (!canCall("doku")) return { skipped: "kein-secret" };
      const ids = q.unresolvedFor.all(row.id, "doku-rmm").map((r) => r.external_id);
      if (!ids.length) return { skipped: "keine-alarme" };
      const doFetch = opts.fetchImpl || ((...args) => globalThis.fetch(...args));
      const root = String(opts.baseUrl || "http://doku:3000").replace(/\/+$/, "");
      let text;
      let out = null;
      try {
        const res = await serviceFetch("doku", `${root}/api/internal/rmm/alert-ticket-closed`, {
          fetch: doFetch,
          iss: "tickets",
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ externalIds: ids, status, ticketLabel: deps.ticketLabel(row.number), actor: String(actor).slice(0, 200) }),
          signal: AbortSignal.timeout(opts.timeoutMs || 5000),
        });
        out = res.ok ? await res.json().catch(() => null) : null;
        if (!out) text = `Alarme in ${SOURCE_LABELS["doku-rmm"]} nicht aufgelöst: ${appName("doku")} antwortet mit HTTP ${res.status}.`;
      } catch (err) {
        text = `Alarme in ${SOURCE_LABELS["doku-rmm"]} nicht aufgelöst: ${err && err.name === "TimeoutError" ? `${appName("doku")} antwortet nicht` : (err && err.message) || String(err)}.`;
      }
      if (out) {
        const skipped = Array.isArray(out.skipped) ? out.skipped : [];
        text = [
          `Ticket ${status === "geschlossen" ? "geschlossen" : "gelöst"}: ${Number(out.resolved) || 0} Alarm(e) in ${SOURCE_LABELS["doku-rmm"]} aufgelöst.`,
          ...skipped.slice(0, 10).map((s) => `Bleibt offen: ${String(s.title || s.externalId || "").slice(0, 120)} — ${String(s.reason || "").slice(0, 200)}`),
        ].join("\n");
      }
      addNote(row.id, text, opts.now || Date.now());
      return { ok: !!out, resolved: out ? Number(out.resolved) || 0 : 0 };
    } catch (err) {
      console.error("Alarm-Rückkanal:", err.message);
      return { error: err.message };
    }
  }

  return { handle, receive, policyFor, alertsForTicket, closeSourceAlerts };
}

module.exports = {
  SOURCES, SOURCE_LABELS, SEVERITIES, SEVERITY_LABELS, CATEGORY, TICKET_SOURCE, DEFAULT_SETTINGS, SETTINGS_KEY,
  HOURLY_TICKET_CAP, FLOOD_WINDOW_MS, floodHourKey, sourceLabel,
  validateAlert, sourceMatchesCaller, readSettings, validateSettings, writeSettings, createAlertIntake, fmtTime, allowedLink,
};
