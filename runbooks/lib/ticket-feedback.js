// Rückkanal Durchlauf → Ticket (Tiefe-Runde runbooks-tiefe, Audit A5/S3 R3).
//
// Ein aus einem Ticket gestarteter Durchlauf (runs.ticket_id) meldet Beginn, Abschluss, erneutes
// Öffnen und Abbruch als INTERNEN Kommentar ins Ticket; beim Abschluss setzt tickets auf Wunsch den
// Ticket-Status (runs.ticket_status_on_complete, Vorgabe leer = nicht ändern).
//
// Zustellung über eine geordnete Outbox (Tabelle ticket_outbox, Migration 10) statt „feuern und
// vergessen": der Eintrag entsteht in DERSELBEN Transaktion wie der Statuswechsel und wird danach
// (und alle paar Minuten erneut) an tickets geschickt — POST /api/internal/tickets/:id/runbook-note
// mit Dienst-Token (Übergang: TICKETS_RUNBOOKS_SECRET). Ohne Secret bleibt der Rückkanal aus (es entstehen
// gar keine Einträge). tickets erkennt Wiederholungen am `key` (idempotent).
"use strict";

const { serviceFetch } = require("@emha/stack-core/service-auth");
const KINDS = {
  started: "Durchlauf begonnen",
  completed: "Durchlauf abgeschlossen",
  reopened: "Durchlauf wieder geöffnet",
  cancelled: "Durchlauf abgebrochen",
  resumed: "Durchlauf wieder aufgenommen",
};
const MAX_ATTEMPTS = 12;
const DEFAULT_TIMEOUT_MS = 5000;

// Wartezeit bis zum nächsten Versuch: 1, 2, 4 … Minuten, höchstens 6 Stunden.
function backoffMs(attempts) {
  return Math.min(6 * 60 * 60 * 1000, 60 * 1000 * 2 ** Math.max(0, attempts - 1));
}

// Welcher Rückkanal-Eintrag gehört zu einem Statuswechsel? null = keiner.
function kindForTransition(before, after) {
  if (before === after) return null;
  if (after === "erledigt") return "completed";
  if (after === "abgebrochen") return "cancelled";
  if (before === "erledigt") return "reopened";
  if (before === "abgebrochen") return "resumed";
  if (before === "offen" && after === "in_arbeit") return "started";
  return null;
}

// Kommentartext (intern, reiner Text — tickets rendert Kommentare escaped).
function buildNote({ kind, title, progressLabel, url, reason, actor, setStatus, openRequired }) {
  const lines = [`Runbook: ${KINDS[kind] || kind} — „${title}“`];
  if (progressLabel) lines.push(`Fortschritt: ${progressLabel} Schritte abgeschlossen`);
  if (kind === "completed" && openRequired) lines.push(`Hinweis: ${openRequired}`);
  if (reason) lines.push(`Begründung: ${reason}`);
  if (actor) lines.push(`Von: ${actor}`);
  if (setStatus) lines.push(`Ticket-Status wird auf „${setStatus === "geschlossen" ? "geschlossen" : "gelöst"}“ gesetzt (Einstellung am Durchlauf).`);
  if (url) lines.push(`Nachweis: ${url}`);
  return lines.join("\n");
}

function createTicketOutbox(db, { baseUrl, secret, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS, log = console } = {}) {
  const enabled = () => !!(typeof secret === "function" ? secret() : secret);
  const secretValue = () => (typeof secret === "function" ? secret() : secret) || "";
  const insert = db.prepare(
    `INSERT OR IGNORE INTO ticket_outbox (run_id, ticket_id, kind, payload_json, dedupe_key, created_at, attempts, next_attempt_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
  );
  const due = db.prepare(
    `SELECT * FROM ticket_outbox WHERE delivered_at IS NULL AND failed_at IS NULL AND next_attempt_at <= ?
      ORDER BY id ASC LIMIT ?`
  );
  const markDelivered = db.prepare("UPDATE ticket_outbox SET delivered_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?");
  const markRetry = db.prepare("UPDATE ticket_outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?");
  const markFailed = db.prepare("UPDATE ticket_outbox SET attempts = ?, failed_at = ?, last_error = ? WHERE id = ?");

  // Innerhalb der Transaktion des Aufrufers: nur schreiben, nie senden.
  function enqueue({ runId, ticketId, kind, payload, now = Date.now() }) {
    if (!enabled() || !ticketId || !KINDS[kind]) return false;
    const key = `runbooks:${runId}:${kind}:${now}`;
    insert.run(runId, ticketId, kind, JSON.stringify({ ...payload, key, kind, runId }), key, now, now);
    return true;
  }

  let chain = Promise.resolve();
  async function deliver(row, now) {
    let payload;
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      markFailed.run(row.attempts + 1, now, "Eintrag unlesbar", row.id);
      return "failed";
    }
    const root = String(baseUrl || "http://tickets:3000").replace(/\/+$/, "");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let status = 0;
    let error = "";
    try {
      const res = await serviceFetch("tickets", `${root}/api/internal/tickets/${Number(row.ticket_id)}/runbook-note`, {
        fetch: fetchImpl || globalThis.fetch,
        iss: "runbooks",
        legacySecret: secretValue(),
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      status = res.status;
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        error = (data && data.error) || `http-${res.status}`;
      }
    } catch (err) {
      error = err && err.name === "AbortError" ? "zeitueberschreitung" : "nicht erreichbar";
    } finally {
      clearTimeout(timer);
    }
    const attempts = row.attempts + 1;
    if (status >= 200 && status < 300) {
      markDelivered.run(now, row.id);
      return "delivered";
    }
    // 400/410: das Ticket gibt es nicht mehr bzw. die Meldung ist ungültig — nie erneut versuchen.
    if (status === 400 || status === 410 || attempts >= MAX_ATTEMPTS) {
      markFailed.run(attempts, now, error.slice(0, 200), row.id);
      log.warn(`runbooks: Rückmeldung an Ticket ${row.ticket_id} endgültig fehlgeschlagen (${error})`);
      return "failed";
    }
    markRetry.run(attempts, now + backoffMs(attempts), error.slice(0, 200), row.id);
    return "retry";
  }

  // Fällige Einträge der Reihe nach zustellen. Aufrufe laufen nacheinander (nie zwei Zustellungen
  // gleichzeitig, damit die Reihenfolge je Ticket erhalten bleibt); jeder Aufruf macht einen
  // eigenen Durchgang, sieht also auch Einträge, die während eines laufenden entstanden sind.
  function flush(now = Date.now(), limit = 50) {
    if (!enabled()) return Promise.resolve({ delivered: 0, failed: 0, retry: 0 });
    const pass = chain.then(async () => {
      const counts = { delivered: 0, failed: 0, retry: 0 };
      for (const row of due.all(now, limit)) counts[await deliver(row, now)]++;
      return counts;
    });
    chain = pass.catch(() => {});
    return pass;
  }

  const forRun = db.prepare("SELECT kind, created_at, delivered_at, failed_at, attempts, last_error FROM ticket_outbox WHERE run_id = ? ORDER BY id ASC");
  function statusForRun(runId) {
    return forRun.all(runId).map((r) => ({
      kind: r.kind,
      label: KINDS[r.kind] || r.kind,
      createdAt: r.created_at,
      deliveredAt: r.delivered_at,
      failedAt: r.failed_at,
      attempts: r.attempts,
      error: r.last_error || "",
      state: r.delivered_at ? "zugestellt" : r.failed_at ? "fehlgeschlagen" : "ausstehend",
    }));
  }

  return { enqueue, flush, statusForRun, enabled };
}

module.exports = { createTicketOutbox, kindForTransition, buildNote, backoffMs, KINDS, MAX_ATTEMPTS };
