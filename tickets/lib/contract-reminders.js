// Vertragsablauf (Paket P17 fristen): Verträge mit Ablaufdatum (`contracts.renews_at`) melden sich in
// Stufen, bevor sie auslaufen — vorher stand der Ablauf nur in der Vertragsansicht, ohne Erinnerung.
//
// STUFEN. 60, 30 und 7 Tage vor dem Ablaufdatum (Vorgabe aus dem Auftrag, bewusst fest: Verträge
// haben eine feste Kündigungs-/Verlängerungsrhythmik, eine Einstellung je Vertrag wäre mehr
// Oberfläche als Nutzen). Eine Stufe gilt als erreicht, sobald die Resttage kleiner oder gleich
// dem Vorlauf sind; überfällig heißt: alle drei erreicht.
//
// ZWEI AUSGÄNGE aus derselben Rechnung:
//   - Mail/Glocke: der Tagesjob (createContractReminderJob) schickt das Ereignis
//     `tickets.contract_renewal_due` je neu erreichter Stufe — einmal. Das Protokoll
//     `contract_reminder_log` (Migration 52) hält (Vertrag, Stufe, Ablaufdatum) fest; wird der
//     Vertrag verlängert, ist das Datum ein anderes und die Stufen laufen neu. Alte Zeilen bleiben
//     als Verlauf stehen.
//   - Attention Queue (attentionItems): ein Eintrag je Vertrag in seiner aktuellen Stufe; der
//     Schlüssel enthält Stufe und Ablaufdatum, damit die Glocke die nächste Stufe als NEUEN
//     Eintrag sieht (dedupeKey-Vertrag in customers/lib/console/inbox.js).
//
// UNTERGRENZE. Mails und Attention melden Verträge nur bis 14 Tage nach Ablauf: ein Vertrag, der
// seit Jahren „abläuft“, ohne dass ihn jemand deaktiviert hat, soll beim ersten Lauf keine Mail und
// keinen Dauer-Alarm erzeugen. Die Fristen-Liste (deadlineItems) zeigt ihn weiter als „überfällig“.
//
// Zeit: Kalendertage in Europe/Berlin, nicht UTC — dieselbe Lesart wie die Fristen in doku.
"use strict";

const { activeCustomerSql, SYSTEM } = require("./visibility");
const { isIsoDay } = require("./contracts");

const STAGES = [60, 30, 7];
const EVENT = "tickets.contract_renewal_due";
const MODULE = "tickets";
const OVERDUE_FLOOR = -14;
const LOCK_WINDOW_HOUR = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

// --- Tage und Wörter -----------------------------------------------------------------------------

function berlinParts(now) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(now));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") };
}

function berlinToday(now = Date.now()) {
  const p = berlinParts(now);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function inSendWindow(now) {
  return berlinParts(now).hour >= LOCK_WINDOW_HOUR;
}

function dayNumber(isoDay) {
  const [y, m, d] = isoDay.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

// Ganze Tage von `today` bis `isoDay` (negativ = überfällig); null bei ungültigem Datum.
function daysLeft(isoDay, today) {
  if (!isIsoDay(isoDay) || !isIsoDay(today)) return null;
  return dayNumber(isoDay) - dayNumber(today);
}

function germanDay(isoDay) {
  const [y, m, d] = String(isoDay).split("-");
  return `${d}.${m}.${y}`;
}

// Alle erreichten Stufen (absteigend, 60 vor 30 vor 7).
function reachedStages(left) {
  if (left === null || left === undefined) return [];
  return STAGES.filter((s) => left <= s);
}

// Die aktuelle, engste erreichte Stufe oder null (noch mehr als 60 Tage).
function currentStage(left) {
  const reached = reachedStages(left);
  return reached.length ? reached[reached.length - 1] : null;
}

// Erreichte, noch nicht protokollierte Stufen.
function dueStages(left, logged = new Set()) {
  return reachedStages(left).filter((s) => !logged.has(s));
}

function contractWord(left) {
  if (left < -1) return `seit ${-left} Tagen abgelaufen`;
  if (left === -1) return "seit 1 Tag abgelaufen";
  if (left === 0) return "läuft heute ab";
  if (left === 1) return "läuft morgen ab";
  return `läuft in ${left} Tagen ab`;
}

function stageWord(stage) {
  return stage ? `Stufe ${stage} Tage` : null;
}

// 60 Tage: Hinweis, 30: Warnung, 7 und überfällig: kritisch — als Wort in der Oberfläche, die Farbe
// ist nur Zugabe.
function severityFor(left) {
  if (left === null || left === undefined) return "info";
  if (left <= 7) return "critical";
  if (left <= 30) return "warning";
  return "info";
}

// Für die Vertragsansicht: Stufe als Wort. null ohne gültiges Datum oder bei mehr als 60 Tagen.
function renewalInfo(contract, today) {
  const left = daysLeft(contract && contract.renews_at, today);
  const stage = currentStage(left);
  if (stage === null) return null;
  return { stage, daysLeft: left, word: contractWord(left), stageWord: stageWord(stage), severity: severityFor(left) };
}

// --- Abfragen ------------------------------------------------------------------------------------

// scope: Kundenkreis (Pflicht; der Erinnerungsjob läuft als SYSTEM).
function activeContracts(db, scope) {
  return db
    .prepare(
      `SELECT ct.id, ct.customer_id, ct.name, ct.renews_at, c.name AS customer_name, c.central_id AS customer_central_id
         FROM contracts ct JOIN customers c ON c.id = ct.customer_id
        WHERE ct.active = 1 AND ct.renews_at IS NOT NULL AND ct.renews_at <> '' AND ${activeCustomerSql("ct.customer_id", scope)}
        ORDER BY ct.renews_at ASC, ct.id ASC`
    )
    .all();
}

function contractUrl(baseUrl, centralId) {
  const url = `${baseUrl || ""}/#/contracts`;
  return centralId ? `${url}?customer=${encodeURIComponent(centralId)}` : url;
}

// Attention-Einträge (Vertrag 2.1/2.3 der Console): ein Eintrag je Vertrag, der seine erste Stufe
// erreicht hat (<= 60 Tage) und nicht länger als 14 Tage abgelaufen ist.
function attentionItems(db, { now = Date.now(), baseUrl = "", scope } = {}) {
  const today = berlinToday(now);
  const items = [];
  for (const row of activeContracts(db, scope)) {
    const left = daysLeft(row.renews_at, today);
    const stage = currentStage(left);
    if (stage === null || left < OVERDUE_FLOOR) continue;
    const url = contractUrl(baseUrl, row.customer_central_id);
    const key = `${MODULE}:contract:${row.id}:${stage}:${row.renews_at}`;
    items.push({
      id: key,
      dedupeKey: key,
      severity: severityFor(left),
      module: MODULE,
      customer: row.customer_central_id ? { id: row.customer_central_id, name: row.customer_name } : null,
      object: { type: "vertrag", label: row.name, url },
      problem: `Vertrag ${row.name} ${contractWord(left)}`,
      since: null,
      impact: `Verlängerung am ${germanDay(row.renews_at)} · ${stageWord(stage)}`,
      owner: null,
      ownerName: null,
      action: { label: "Verträge öffnen", url },
      kind: "frist",
      dueAt: new Date(`${row.renews_at}T00:00:00Z`).toISOString(),
      _left: left,
    });
  }
  items.sort((a, b) => a._left - b._left);
  return items.map(({ _left, ...rest }) => rest);
}

// Normalform der Fristen-Route (GET /api/internal/deadlines): {kind, title, due, daysLeft, url,
// severity}. `customer` (zentrale Kennung + Name) kommt dazu, damit eine Antwort über alle Kunden
// (Dashboard-Kachel) die Zeilen zuordnen kann. Keine Beträge, keine Konditionen.
function deadlineItems(db, { customerCentralId = null, days = 90, now = Date.now(), baseUrl = "", scope } = {}) {
  const today = berlinToday(now);
  const out = [];
  for (const row of activeContracts(db, scope)) {
    if (customerCentralId && row.customer_central_id !== customerCentralId) continue;
    const left = daysLeft(row.renews_at, today);
    if (left === null || left > days) continue;
    out.push({
      kind: "contract",
      title: row.name,
      due: row.renews_at,
      daysLeft: left,
      url: contractUrl(baseUrl, row.customer_central_id),
      severity: severityFor(left),
      customer: row.customer_central_id ? { id: row.customer_central_id, name: row.customer_name } : null,
    });
  }
  return out;
}

// --- Mailtext ------------------------------------------------------------------------------------

function buildMail(events, { baseUrl = "" } = {}) {
  if (!events.length) return null;
  const sorted = events.slice().sort((a, b) => a.left - b.left || a.name.localeCompare(b.name, "de"));
  const lines = [`${sorted.length} ${sorted.length === 1 ? "Vertrag erreicht" : "Verträge erreichen"} heute eine Erinnerungsstufe:`, ""];
  for (const e of sorted) {
    lines.push(`- ${e.customer}: ${e.name} — ${contractWord(e.left)} (Ablauf ${germanDay(e.renewsAt)}, ${stageWord(e.stage)})`);
  }
  if (baseUrl) lines.push("", `Verträge ansehen: ${baseUrl}/#/contracts`);
  const first = sorted[0];
  const subject = sorted.length === 1
    ? `Vertrag „${first.name}“ (${first.customer}) ${contractWord(first.left)}`
    : `${sorted.length} Verträge laufen bald ab`;
  return { subject, text: lines.join("\n") };
}

// --- Tagesjob ------------------------------------------------------------------------------------

// Ein Durchlauf je Stunde (Aufrufer: server.js), gesendet wird höchstens einmal am Tag: ab 06:00
// Berlin (ein Dienst, der im engen Fenster aus war, darf eine Ablauf-Erinnerung nicht verlieren).
//   notify(payload)   settings-Ereignis wie stack-mail.notify; {ok:false} = nicht protokollieren
//   recipients(db)    {users, groups} (staffRecipients) — Rolle mit „abrechnung.sehen" + Admins
//   isDemoCustomer    (db, customerId) => bool; Demo-Kunden lösen nichts nach außen aus
// `force` umgeht Fenster und Tagesmerker (Tests, späterer „jetzt senden"-Knopf).
//   recipientScope    lib/notify-scope.js (Kundenkreis, Welle 2 P7); fehlt er oder ist der Modus off,
//                     bleibt alles wie bisher.
// Sammelmail und Kundenkreis: Unbeschränkte (und die Gruppen, die settings auflöst) bekommen die
// ganze Liste wie bisher; jeder einzeln genannte BESCHRÄNKTE Empfänger bekommt eine eigene Mail nur
// mit den Verträgen seiner Kunden (oder keine).
function createContractReminderJob({ db, notify, recipients, baseUrl = "", isDemoCustomer = () => false, log = console, recipientScope = null } = {}) {
  let lastDay = null;
  let running = false;

  async function runOnce({ now = Date.now(), force = false } = {}) {
    if (!force && !inSendWindow(now)) return { skipped: "ausserhalb-fenster" };
    const today = berlinToday(now);
    if (!force && lastDay === today) return { skipped: "schon-gelaufen" };
    if (running) return { skipped: "laeuft" };
    running = true;
    try {
      const logged = new Map();
      for (const r of db.prepare("SELECT contract_id, stage, renews_at FROM contract_reminder_log").all()) {
        const k = `${r.contract_id}:${r.renews_at}`;
        if (!logged.has(k)) logged.set(k, new Set());
        logged.get(k).add(r.stage);
      }
      const events = [];
      const toLog = [];
      for (const row of activeContracts(db, SYSTEM)) {
        const left = daysLeft(row.renews_at, today);
        if (left === null || left > STAGES[0] || left < OVERDUE_FLOOR) continue;
        if (isDemoCustomer(db, row.customer_id)) continue;
        const due = dueStages(left, logged.get(`${row.id}:${row.renews_at}`));
        if (!due.length) continue;
        // Erste Begegnung mit einem schon weit fortgeschrittenen Vertrag: EINE Zeile mit der
        // engsten Stufe, nicht drei — alle erreichten Stufen kommen ins Protokoll.
        events.push({ contractId: row.id, customerId: row.customer_id, customer: row.customer_name, name: row.name, renewsAt: row.renews_at, left, stage: due[due.length - 1] });
        for (const s of due) toLog.push({ contractId: row.id, stage: s, renewsAt: row.renews_at });
      }
      if (!events.length) {
        lastDay = today;
        return { skipped: "keine-faelligen-stufen", day: today };
      }
      const mail = buildMail(events, { baseUrl });
      let who = await recipients(db);
      const own = []; // eigene Mails für beschränkte Empfänger
      if (recipientScope && recipientScope.active() && who && Array.isArray(who.users) && who.users.length) {
        const keep = [];
        for (const [u, sc] of await recipientScope.scopesOf(who.users)) {
          if (!sc) continue; // nicht prüfbar: nicht zustellen
          if (sc.all) { keep.push(u); continue; }
          const mine = events.filter((e) => sc.has(e.customerId));
          if (mine.length) own.push({ user: u, mail: buildMail(mine, { baseUrl }) });
        }
        who = { ...who, users: keep };
        if (!keep.length) delete who.users;
      }
      for (const o of own) {
        const p = { app: "tickets", event: EVENT, recipients: { users: [o.user] }, subject: o.mail.subject, text: o.mail.text, dedupeKey: `${EVENT}:${today}:${o.user}` };
        if (baseUrl) p.url = `${baseUrl}/#/contracts`;
        const r = await notify(p);
        if (!r || !r.ok) log.error(`tickets: Vertragsablauf-Erinnerung (eigener Ausschnitt) nicht zugestellt: ${(r && r.reason) || "unbekannt"}`);
      }
      const payload = {
        app: "tickets", event: EVENT, recipients: who, subject: mail.subject, text: mail.text,
        dedupeKey: `${EVENT}:${today}`,
      };
      if (baseUrl) payload.url = `${baseUrl}/#/contracts`;
      const r = await notify(payload);
      if (!r || !r.ok) {
        log.error(`tickets: Vertragsablauf-Erinnerung nicht zugestellt: ${(r && r.reason) || "unbekannt"}`);
        return { error: true };
      }
      const insert = db.prepare("INSERT OR IGNORE INTO contract_reminder_log (contract_id, stage, renews_at, sent_at) VALUES (?, ?, ?, ?)");
      db.transaction(() => { for (const e of toLog) insert.run(e.contractId, e.stage, e.renewsAt, now); })();
      lastDay = today;
      return { sent: true, day: today, total: events.length };
    } catch (err) {
      log.error("tickets: Vertragsablauf-Erinnerung fehlgeschlagen:", err.message);
      return { error: true };
    } finally {
      running = false;
    }
  }

  return { runOnce };
}

module.exports = {
  STAGES, EVENT, OVERDUE_FLOOR,
  berlinToday, inSendWindow, daysLeft, reachedStages, currentStage, dueStages,
  contractWord, stageWord, severityFor, renewalInfo,
  attentionItems, deadlineItems, buildMail, createContractReminderJob,
};
