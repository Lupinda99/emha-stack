// Planung: Termine am Ticket und die Wochenansicht nach Technikern.
//
// Vorbild ist der Block „Planungs-Zeiten" im Altsystem: am Ticket steht, wer wann (vor Ort oder
// remote) daran arbeiten soll; die Kalenderseite zeigt dieselben Termine als Woche je Techniker.
// Ein Termin gehört einer Person ODER einer Gruppe (Werkstatt, Ad-hoc) — mindestens eins davon.
//
// Überschneidungen sind bewusst NICHT verboten: im Alltag liegt ein kurzer Anruf gern mitten in
// einem Vor-Ort-Termin, und eine harte Sperre würde nur dazu führen, dass Termine gar nicht mehr
// eingetragen werden. Die API meldet sie stattdessen (`conflicts`), die Oberfläche warnt.
//
// Zeiten sind ms seit Epoche (wie überall in tickets). Die Tagesgrenzen der Wochenabfrage rechnen
// in der Zeitzone des Betriebs (TICKETS_TZ, Standard Europe/Berlin) und nicht in der des
// Containers — der läuft in UTC, und „Montag 00:00" wäre sonst Montag 02:00 Ortszeit.
const VIS = require("./visibility");
// Regression-Fix (Re-Audit R4, D1-Nacharbeit): Terminmeldungen liefen bisher NUR in die lokale
// notifications-Tabelle (die jetzt entfernte zweite Glocke) — ohne den zentralen Weg wären sie mit
// ihr spurlos verschwunden. N.sendEvent() ist die central-only Hälfte von notifyTicket() (kein
// zweiter lokaler Insert, den gibt es hier schon per insertNotification).
const N = require("./notify");

const STATUSES = ["geplant", "erledigt", "abgesagt"];
const LOCATIONS = ["remote", "vor_ort"];
const MAX_DURATION_MS = 24 * 3600 * 1000;
const NOTE_MAX = 2000;
const USERNAME_MAX = 150;
const RANGE_MAX_DAYS = 62;
const DAY_MS = 24 * 3600 * 1000;
// Plausibler Zeitraum: fängt Sekunden statt Millisekunden und Tippfehler im Jahr ab.
const MIN_TS = Date.UTC(2000, 0, 1);
const MAX_TS = Date.UTC(2100, 0, 1);

function timeZone() {
  return process.env.TICKETS_TZ || "Europe/Berlin";
}

// --- Zeitzone ------------------------------------------------------------------------------------
// Abstand der Zone zu UTC zum Zeitpunkt `ts` (ms). Über Intl statt einer festen Stunde, damit die
// Umstellung Sommer-/Winterzeit mitten in einer Woche stimmt.
function tzOffsetMs(ts, tz = timeZone()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ts));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(ts / 1000) * 1000;
}

// 00:00 Ortszeit des Tages `iso` (YYYY-MM-DD) als ms.
function zonedDayStart(iso, tz = timeZone()) {
  const [y, m, d] = iso.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - tzOffsetMs(guess, tz);
  const second = guess - tzOffsetMs(first, tz);
  return second;
}

function isIsoDay(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || ""))) return false;
  const [y, m, d] = String(v).split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function addDays(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

// „Mo 28.09. 14:00–15:30" in der Zone des Betriebs, für Glocke und Verlauf-Text auf dem Server.
function fmtSpan(startsAt, endsAt, tz = timeZone()) {
  const fmt = (ts, opts) => new Intl.DateTimeFormat("de-DE", { timeZone: tz, ...opts }).format(new Date(ts));
  const weekday = fmt(startsAt, { weekday: "short" }).replace(/\.$/, "");
  const hm = (ts) => fmt(ts, { hour: "2-digit", minute: "2-digit" });
  return `${weekday} ${fmt(startsAt, { day: "2-digit", month: "2-digit" })} ${hm(startsAt)}–${hm(endsAt)}`;
}

// --- Validierung ----------------------------------------------------------------------------------
// Eigener, ablehnender Schritt vor dem Persistieren (Muster lib/validate.js): { error } oder
// { value }, nie beides. Rein, ohne Datenbank — ob Person/Gruppe existieren, prüft resolve().
// `existing` (Zeile aus der Datenbank) macht daraus eine Teiländerung: nicht gesendete Felder
// bleiben, wie sie sind.
function parseTs(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v) : NaN;
  if (typeof v === "string") {
    if (/^\d+$/.test(v)) return Number(v);
    // Nur vollständige Zeitangaben MIT Zone — „2026-09-28T14:00" ohne Zone hinge sonst an der
    // Zeitzone des Containers.
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v)) return NaN;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : NaN;
  }
  return NaN;
}

function validateAppointment(body, { existing = null } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Ungültige Anfrage" };
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const out = {};

  if (has("username")) {
    const u = body.username == null ? "" : String(body.username).trim();
    if (u.length > USERNAME_MAX) return { error: "Techniker: Name zu lang" };
    out.username = u || null;
  } else out.username = existing ? existing.username : null;

  if (has("teamId")) {
    if (body.teamId == null || body.teamId === "") out.teamId = null;
    else {
      const n = Number(body.teamId);
      if (!Number.isInteger(n) || n <= 0) return { error: "Gruppe ungültig" };
      out.teamId = n;
    }
  } else out.teamId = existing ? existing.team_id : null;

  if (!out.username && out.teamId == null) return { error: "Techniker oder Gruppe angeben" };

  const startsAt = has("startsAt") ? parseTs(body.startsAt) : existing ? existing.starts_at : null;
  const endsAt = has("endsAt") ? parseTs(body.endsAt) : existing ? existing.ends_at : null;
  if (startsAt == null) return { error: "Beginn fehlt" };
  if (endsAt == null) return { error: "Ende fehlt" };
  if (Number.isNaN(startsAt) || startsAt < MIN_TS || startsAt > MAX_TS) return { error: "Beginn ungültig" };
  if (Number.isNaN(endsAt) || endsAt < MIN_TS || endsAt > MAX_TS) return { error: "Ende ungültig" };
  if (endsAt <= startsAt) return { error: "Das Ende muss nach dem Beginn liegen" };
  if (endsAt - startsAt > MAX_DURATION_MS) return { error: "Ein Termin dauert höchstens 24 Stunden" };
  out.startsAt = startsAt;
  out.endsAt = endsAt;

  if (has("location")) {
    const loc = body.location == null || body.location === "" ? "vor_ort" : String(body.location);
    if (!LOCATIONS.includes(loc)) return { error: "Ort ungültig (remote oder vor Ort)" };
    out.location = loc;
  } else out.location = existing ? existing.location : "vor_ort";

  if (has("note")) {
    const note = body.note == null ? "" : String(body.note).trim();
    if (note.length > NOTE_MAX) return { error: `Notiz zu lang (höchstens ${NOTE_MAX} Zeichen)` };
    out.note = note || null;
  } else out.note = existing ? existing.note : null;

  if (has("status")) {
    if (!STATUSES.includes(body.status)) return { error: "Status ungültig" };
    out.status = body.status;
  } else out.status = existing ? existing.status : "geplant";

  return { value: out };
}

// Zweiter Prüfschritt mit Datenbank: die Person muss tickets schon benutzt haben (users_seen),
// die Gruppe muss aktiv sein. Eine schon gesetzte, inzwischen inaktive Gruppe bleibt erlaubt —
// sonst ließe sich an einem alten Termin nicht einmal mehr der Status ändern.
function resolveAppointment(db, value, { existing = null } = {}) {
  if (value.username && !(existing && existing.username === value.username)) {
    const seen = db.prepare("SELECT 1 FROM users_seen WHERE username = ?").get(value.username);
    if (!seen) return { error: "Techniker nicht gefunden" };
  }
  if (value.teamId != null && !(existing && existing.team_id === value.teamId)) {
    const team = db.prepare("SELECT active FROM teams WHERE id = ?").get(value.teamId);
    if (!team || !team.active) return { error: "Gruppe nicht gefunden" };
  }
  return { value };
}

// --- Lesen ------------------------------------------------------------------------------------------
function rowOut(r, names) {
  return {
    id: r.id,
    ticketId: r.ticket_id,
    username: r.username || null,
    userName: r.username ? names.get(r.username) || r.username : null,
    teamId: r.team_id == null ? null : r.team_id,
    teamName: r.team_name || null,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    location: r.location,
    note: r.note || null,
    status: r.status,
    createdBy: r.created_by || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// Andere Termine derselben Person, die sich mit [startsAt, endsAt) überschneiden. Abgesagte zählen
// nicht (die Zeit ist wieder frei), erledigte schon (da war die Person ja wirklich unterwegs).
// Termine an Tickets eines Kunden im Papierkorb bleiben außen vor — die sieht niemand mehr.
// Kundenkreis (`scope`, Pflicht): Überschneidungen zählen immer (die Zeit ist belegt), Nummer und
// Titel eines Tickets außerhalb des Kreises fallen aber weg.
function conflictsFor(db, { username, startsAt, endsAt, excludeId = null, scope }, names = new Map()) {
  VIS.requireScope(scope, "conflictsFor");
  if (!username) return [];
  const rows = db
    .prepare(
      `SELECT a.*, t.number AS ticket_number, t.title AS ticket_title, t.customer_id AS ticket_customer_id
         FROM ticket_appointments a JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
        WHERE a.username = ? AND a.status <> 'abgesagt' AND a.starts_at < ? AND a.ends_at > ? AND a.id <> ?
          AND ${VIS.activeCustomerSql("t.customer_id", VIS.SYSTEM)}
        ORDER BY a.starts_at ASC LIMIT 20`
    )
    .all(username, endsAt, startsAt, excludeId || 0);
  return rows.map((r) => (scope.has(r.ticket_customer_id) ? r : { ...r, ticket_id: null, ticket_number: null, ticket_title: "Termin" })).map((r) => ({
    id: r.id, ticketId: r.ticket_id, ticketNumber: r.ticket_number, ticketTitle: r.ticket_title,
    startsAt: r.starts_at, endsAt: r.ends_at, status: r.status, userName: names.get(r.username) || r.username,
  }));
}

function forTicket(db, ticketId, names) {
  const rows = db
    .prepare(
      `SELECT a.*, tm.name AS team_name FROM ticket_appointments a LEFT JOIN teams tm ON tm.id = a.team_id
        WHERE a.ticket_id = ? ORDER BY a.starts_at ASC, a.id ASC`
    )
    .all(ticketId);
  // Überschneidungen je Termin mitliefern, damit die Akte das Warnzeichen ohne Zusatzabfrage zeigt.
  return rows.map((r) => {
    const out = rowOut(r, names);
    out.conflictCount = r.status === "abgesagt" ? 0 : conflictsFor(db, { username: r.username, startsAt: r.starts_at, endsAt: r.ends_at, excludeId: r.id, scope: VIS.SYSTEM }).length;
    return out;
  });
}

// Nächster geplanter Termin je Ticket (noch nicht vorbei) — für die Zeile in der Ticketliste. EINE
// Abfrage für alle Tickets der Seite.
function nextForTickets(db, ticketIds, now, names) {
  const map = new Map();
  const ids = ticketIds.filter((id) => Number.isInteger(id));
  if (ids.length === 0) return map;
  const rows = db
    .prepare(
      `SELECT a.*, tm.name AS team_name FROM ticket_appointments a LEFT JOIN teams tm ON tm.id = a.team_id
        WHERE a.ticket_id IN (${ids.map(() => "?").join(",")}) AND a.status = 'geplant' AND a.ends_at > ?
        ORDER BY a.starts_at ASC, a.id ASC`
    )
    .all(...ids, now);
  for (const r of rows) {
    if (map.has(r.ticket_id)) continue;
    map.set(r.ticket_id, { at: r.starts_at, who: r.username ? names.get(r.username) || r.username : r.team_name || null });
  }
  return map;
}

function listOf(v) {
  return String(v || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 50);
}

// --- Routen ----------------------------------------------------------------------------------------
// deps: { db, authUser, addEvent, addMergedEvent, userDisplayNames, ticketLabel, ticketUrl }
// Beim Lösen/Schließen eines Tickets (W0-4): geplante Termine, die schon vorbei sind, gelten als
// erledigt — es gibt nichts zu fragen und niemand wird benachrichtigt. Zukünftige Termine fasst
// dieses Modul nicht an; sie sagt nur cancelFutureOnClose() mit ausdrücklicher Zustimmung ab.
function eventFor(r, status, from, names) {
  const named = (username) => (username ? names.get(username) || username : null);
  return {
    startsAt: r.starts_at, endsAt: r.ends_at, location: r.location, status, username: r.username || null, userName: named(r.username),
    teamName: r.team_name || null, termin: r.id, notified: true,
    from: { startsAt: r.starts_at, endsAt: r.ends_at, status: from, location: r.location, username: r.username || null, userName: named(r.username) },
  };
}
function plannedFor(db, ticketId) {
  return db.prepare("SELECT a.*, tm.name AS team_name FROM ticket_appointments a LEFT JOIN teams tm ON tm.id = a.team_id WHERE a.ticket_id = ? AND a.status = 'geplant' ORDER BY a.starts_at, a.id").all(ticketId);
}
function completePastOnClose(db, ticketId, { now, actor, addEvent, names = new Map() }) {
  const rows = plannedFor(db, ticketId).filter((r) => r.ends_at <= now);
  for (const r of rows) {
    db.prepare("UPDATE ticket_appointments SET status = 'erledigt', updated_at = ? WHERE id = ?").run(now, r.id);
    addEvent(ticketId, actor || null, "appointment_changed", { ...eventFor(r, "erledigt", "geplant", names), auto: true }, now);
  }
  return rows.length;
}
// Zahl der Termine, die beim Lösen eine Rückfrage auslösen (geplant und noch nicht vorbei).
function futurePlannedCount(db, ticketId, now) {
  return plannedFor(db, ticketId).filter((r) => r.ends_at > now).length;
}

function registerAppointmentRoutes(app, deps) {
  const { db, authUser, addEvent, addMergedEvent, userDisplayNames, ticketLabel, ticketUrl } = deps;
  const getTicket = db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?");
  const getAppointment = db.prepare("SELECT a.*, tm.name AS team_name FROM ticket_appointments a LEFT JOIN teams tm ON tm.id = a.team_id WHERE a.id = ?");
  const touchTicket = db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?");
  const insertNotification = db.prepare("INSERT INTO notifications (username, ticket_id, kind, text, read, created_at) VALUES (?, ?, 'appointment', ?, 0, ?)");

  // Ändern und Löschen: wer den Termin angelegt hat, für wen er gilt, oder ein Admin. Anlegen darf
  // jeder mit Zugang — Disponieren für Kollegen ist gerade der Zweck.
  function mayEdit(row, u) {
    return u.isAdmin || (u.username && (row.created_by === u.username || row.username === u.username));
  }

  // Kurzform für den Verlauf: wann, wer, wo. Namen als Schnappschuss, damit der Verlauf lesbar
  // bleibt, auch wenn die Gruppe später umbenannt wird.
  function eventPayload(a, names) {
    const teamName = a.teamId != null ? (db.prepare("SELECT name FROM teams WHERE id = ?").get(a.teamId) || {}).name || null : null;
    return {
      startsAt: a.startsAt, endsAt: a.endsAt, location: a.location, status: a.status,
      username: a.username || null, userName: a.username ? names.get(a.username) || a.username : null, teamName,
    };
  }

  // Glocke für den Techniker, wenn ein ANDERER ihm einen Termin einträgt oder ihn verschiebt.
  // Nur In-App: eine Mail je verschobenem Termin wäre im Disponier-Alltag zu viel.
  function notifyTechnician(ticket, a, actorUser, verb, now) {
    if (!a.username || a.username === actorUser.username || a.status !== "geplant") return;
    const by = actorUser.name || actorUser.username || "jemand";
    const text = `${ticketLabel(ticket.number)}: Termin ${verb} – ${fmtSpan(a.startsAt, a.endsAt)} (${a.location === "remote" ? "remote" : "vor Ort"}), von ${by}`;
    insertNotification.run(a.username, ticket.id, text.slice(0, 300), now);
    N.sendEvent({
      event: "tickets.appointment_changed", ticket, text, url: ticketUrl(ticket), actor: actorUser.username,
      recipients: { users: [a.username] }, dedupeKey: `tickets.appointment_changed:${ticket.id}:${a.username}:${now}`,
    });
  }

  // Die BISHERIGE Person erfährt, wenn ihr Termin abgesagt, gelöscht oder jemand anderem gegeben
  // wird — sonst führe sie mit der alten Glocke „Termin geplant" im Kopf trotzdem hin.
  function notifyFormerTechnician(ticket, row, actorUser, what, now) {
    if (!row.username || row.username === actorUser.username || row.status !== "geplant") return;
    const by = actorUser.name || actorUser.username || "jemand";
    const text = `${ticketLabel(ticket.number)}: Termin ${fmtSpan(row.starts_at, row.ends_at)} ${what}, von ${by}`;
    insertNotification.run(row.username, ticket.id, text.slice(0, 300), now);
    N.sendEvent({
      event: "tickets.appointment_changed", ticket, text, url: ticketUrl(ticket), actor: actorUser.username,
      recipients: { users: [row.username] }, dedupeKey: `tickets.appointment_changed:${ticket.id}:${row.username}:${now}`,
    });
  }

  function loadTicketOr404(id, res) {
    const ticket = getTicket.get(id);
    if (!ticket) { res.status(404).json({ error: "Nicht gefunden" }); return null; }
    if (!VIS.guardCustomer(db, ticket.customer_id, res, VIS.SYSTEM)) return null; // Kundenkreis: Riegel (Pfad → Ticket → Kunde) hat schon geprüft
    return ticket;
  }

  app.get("/api/tickets/:id/appointments", (req, res) => {
    const ticket = loadTicketOr404(req.params.id, res);
    if (!ticket) return undefined;
    res.json({ appointments: forTicket(db, ticket.id, userDisplayNames()) });
  });

  app.post("/api/tickets/:id/appointments", (req, res) => {
    const ticket = loadTicketOr404(req.params.id, res);
    if (!ticket) return undefined;
    const v = validateAppointment(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const r = resolveAppointment(db, v.value);
    if (r.error) return res.status(400).json({ error: r.error });
    const a = r.value;
    const u = authUser(req);
    const now = Date.now();
    const names = userDisplayNames();
    const id = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO ticket_appointments (ticket_id, username, team_id, starts_at, ends_at, location, note, status, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(ticket.id, a.username, a.teamId, a.startsAt, a.endsAt, a.location, a.note, a.status, u.username || null, now, now);
      addEvent(ticket.id, u.username, "appointment_added", eventPayload(a, names), now);
      touchTicket.run(now, ticket.id);
      notifyTechnician(ticket, a, u, "geplant", now);
      return Number(info.lastInsertRowid);
    })();
    const conflicts = conflictsFor(db, { username: a.username, startsAt: a.startsAt, endsAt: a.endsAt, excludeId: id, scope: req.scope }, names);
    res.status(201).json({ appointment: rowOut(getAppointment.get(id), names), conflicts });
  });

  app.patch("/api/appointments/:id", (req, res) => {
    const row = getAppointment.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const ticket = loadTicketOr404(row.ticket_id, res);
    if (!ticket) return undefined;
    const u = authUser(req);
    if (!mayEdit(row, u)) return res.status(403).json({ error: "Nur wer den Termin angelegt hat, der eingeplante Techniker oder ein Administrator darf ihn ändern" });
    const v = validateAppointment(req.body, { existing: row });
    if (v.error) return res.status(400).json({ error: v.error });
    const r = resolveAppointment(db, v.value, { existing: row });
    if (r.error) return res.status(400).json({ error: r.error });
    const a = r.value;
    const now = Date.now();
    const names = userDisplayNames();
    const moved = a.startsAt !== row.starts_at || a.endsAt !== row.ends_at;
    const reassigned = a.username !== (row.username || null);
    db.transaction(() => {
      db.prepare(
        `UPDATE ticket_appointments SET username = ?, team_id = ?, starts_at = ?, ends_at = ?, location = ?, note = ?, status = ?, updated_at = ? WHERE id = ?`
      ).run(a.username, a.teamId, a.startsAt, a.endsAt, a.location, a.note, a.status, now, row.id);
      const before = { startsAt: row.starts_at, endsAt: row.ends_at, status: row.status, location: row.location, username: row.username || null, userName: row.username ? names.get(row.username) || row.username : null };
      const payload = eventPayload(a, names);
      payload.from = before;
      payload.termin = row.id;
      // Automatisch speichern (public/autosave.js, Kopf X-Autosave): mehrere Änderungen desselben
      // Termins kurz hintereinander ergeben EINEN Verlaufseintrag — der erste Vorher-Stand bleibt,
      // der letzte Nachher-Stand gewinnt. Ziehen im Kalender und Statusknöpfe bleiben einzelne
      // Einträge. Benachrichtigt wird immer aus dem Vergleich mit dem gespeicherten Stand; nur eine
      // zweite „verschoben"-Glocke für denselben Termin entfällt, wenn der zusammengeführte Eintrag
      // schon eine ausgelöst hat (Merker `notified` im Payload). Umplanen meldet immer.
      let notifyMoved = moved;
      payload.notified = moved || reassigned;
      const isEmpty = (m) => !!m.from && m.from.startsAt === m.startsAt && m.from.endsAt === m.endsAt && m.from.status === m.status
        && (m.from.username || null) === (m.username || null) && m.from.location === m.location;
      if (req.header("X-Autosave") === "1") {
        addMergedEvent(ticket.id, u.username, "appointment_changed", payload, now, (prev, next) => {
          if (prev.termin !== next.termin) return null;
          notifyMoved = moved && !prev.notified;
          return { ...next, from: prev.from, notified: !!prev.notified || moved || reassigned };
        }, isEmpty);
      } else addEvent(ticket.id, u.username, "appointment_changed", payload, now);
      touchTicket.run(now, ticket.id);
      if (a.status === "abgesagt" && row.status !== "abgesagt") notifyFormerTechnician(ticket, row, u, "abgesagt", now);
      else if (reassigned) {
        notifyFormerTechnician(ticket, row, u, `an ${a.username ? names.get(a.username) || a.username : "eine Gruppe"} übergeben`, now);
        notifyTechnician(ticket, a, u, "geplant", now);
      } else if (notifyMoved) notifyTechnician(ticket, a, u, "verschoben", now);
    })();
    const conflicts = a.status === "abgesagt" ? [] : conflictsFor(db, { username: a.username, startsAt: a.startsAt, endsAt: a.endsAt, excludeId: row.id, scope: req.scope }, names);
    res.json({ appointment: rowOut(getAppointment.get(row.id), names), conflicts });
  });

  // Zukünftige geplante Termine eines gerade gelösten/geschlossenen Tickets absagen — nur mit
  // ausdrücklicher Zustimmung des Nutzers (Rückfrage in der Ticketakte). Meldet dem eingeplanten
  // Techniker die Absage wie jede andere manuelle Absage.
  // Gibt die Benachrichtigungen als Funktion zurück: der Aufrufer sendet sie erst NACH dem Commit
  // seiner Transaktion (bei Rollback darf keine Absage verschickt sein).
  function cancelFutureOnClose(ticket, actorUser, now) {
    const names = userDisplayNames();
    const rows = [];
    for (const r of plannedFor(db, ticket.id).filter((x) => x.ends_at > now)) {
      db.prepare("UPDATE ticket_appointments SET status = 'abgesagt', updated_at = ? WHERE id = ?").run(now, r.id);
      addEvent(ticket.id, actorUser.username || null, "appointment_changed", { ...eventFor(r, "abgesagt", "geplant", names), notified: false }, now);
      rows.push(r);
    }
    return () => { for (const r of rows) notifyFormerTechnician(ticket, r, actorUser, "abgesagt (Ticket abgeschlossen)", now); };
  }

  app.delete("/api/appointments/:id", (req, res) => {
    const row = getAppointment.get(req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const ticket = loadTicketOr404(row.ticket_id, res);
    if (!ticket) return undefined;
    const u = authUser(req);
    if (!mayEdit(row, u)) return res.status(403).json({ error: "Nur wer den Termin angelegt hat, der eingeplante Techniker oder ein Administrator darf ihn löschen" });
    const now = Date.now();
    const names = userDisplayNames();
    db.transaction(() => {
      db.prepare("DELETE FROM ticket_appointments WHERE id = ?").run(row.id);
      notifyFormerTechnician(ticket, row, u, "gelöscht", now);
      addEvent(ticket.id, u.username, "appointment_deleted", eventPayload({
        startsAt: row.starts_at, endsAt: row.ends_at, location: row.location, status: row.status, username: row.username, teamId: row.team_id,
      }, names), now);
      touchTicket.run(now, ticket.id);
    })();
    res.json({ ok: true });
  });

  // Wochenansicht: alle Termine, die den Zeitraum [from 00:00, to 24:00) berühren, mit dem Nötigsten
  // zum Ticket. Filter username/teamId als Kommalisten, per ODER verbunden (wie die Zuständigkeit
  // in der Ticketliste). Tickets eines Kunden im Papierkorb fallen heraus.
  app.get("/api/appointments", (req, res) => {
    const f = req.query;
    if (!isIsoDay(f.from) || !isIsoDay(f.to)) return res.status(400).json({ error: "Zeitraum als from/to im Format JJJJ-MM-TT angeben" });
    if (f.to < f.from) return res.status(400).json({ error: "„bis“ liegt vor „von“" });
    const start = zonedDayStart(f.from);
    const end = zonedDayStart(addDays(f.to, 1));
    if (end - start > RANGE_MAX_DAYS * DAY_MS + 2 * 3600 * 1000) return res.status(400).json({ error: `Höchstens ${RANGE_MAX_DAYS} Tage auf einmal` });
    const where = ["a.starts_at < ?", "a.ends_at > ?", VIS.activeCustomerSql("t.customer_id", req.scope)];
    const params = [end, start];
    // Kunde oben in der Shell filtert die Planung wie Liste und Board (Navigation Welle 3).
    const customerId = Number(f.customerId);
    if (Number.isInteger(customerId) && customerId > 0) { req.scope.require(customerId); where.push("t.customer_id = ?"); params.push(customerId); }
    const parts = [];
    const users = listOf(f.username);
    if (users.length) { parts.push(`a.username IN (${users.map(() => "?").join(",")})`); params.push(...users); }
    const teamIds = listOf(f.teamId).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (teamIds.length) { parts.push(`a.team_id IN (${teamIds.map(() => "?").join(",")})`); params.push(...teamIds); }
    if (parts.length) where.push(`(${parts.join(" OR ")})`);
    // Ohne „Alle Tickets sehen" nur Termine sichtbarer Tickets (lib/permissions.js).
    const vis = require("./permissions").visibilityCondition(req, deps.authUser(req).username);
    if (vis) { where.push(vis.sql); params.push(...vis.values); }
    const rows = db
      .prepare(
        `SELECT a.*, tm.name AS team_name, t.number AS ticket_number, t.title AS ticket_title, t.status AS ticket_status,
                t.priority AS ticket_priority, c.name AS customer_name
           FROM ticket_appointments a
           JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
           JOIN customers c ON c.id = t.customer_id
           LEFT JOIN teams tm ON tm.id = a.team_id
          WHERE ${where.join(" AND ")}
          ORDER BY a.starts_at ASC, a.id ASC LIMIT 2000`
      )
      .all(...params);
    const names = userDisplayNames();
    res.json({
      from: f.from, to: f.to, rangeStart: start, rangeEnd: end, timeZone: timeZone(),
      appointments: rows.map((r) => ({
        ...rowOut(r, names),
        ticketNumber: r.ticket_number,
        ticketLabel: ticketLabel(r.ticket_number),
        ticketTitle: r.ticket_title,
        ticketStatus: r.ticket_status,
        priority: r.ticket_priority,
        customerName: r.customer_name,
      })),
    });
  });
  return { cancelFutureOnClose };
}

module.exports = {
  STATUSES, LOCATIONS, MAX_DURATION_MS,
  validateAppointment, resolveAppointment, conflictsFor, forTicket, nextForTickets,
  registerAppointmentRoutes, completePastOnClose, futurePlannedCount, zonedDayStart, tzOffsetMs, fmtSpan, isIsoDay, addDays,
};
