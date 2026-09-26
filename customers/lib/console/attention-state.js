// Nutzerzustand zu Attention-Einträgen: „Quittiert" und „Zurückgestellt" (Heute-Runde 2026-09-26).
//
// Das ist ein ANZEIGE-Zustand je Nutzer, keine fachliche Erledigung: quittieren blendet einen
// Eintrag aus der eigenen „Heute"-Liste aus, im Modul bleibt er offen (erledigt wird dort — die
// Aktion „Öffnen" bzw. die Aktionen des Moduls führen hin). Deshalb liegt der Zustand zentral im
// Kundenstamm und nicht in jeder App: die Item-IDs sind stabil (`tickets:ticket:42`,
// `doku:alert:7`, `customers:finding-3`), der Fan-out muss nichts davon wissen.
//
// Quittieren merkt sich eine SIGNATUR (Schwere, Art, Fälligkeit). Eskaliert der Eintrag — aus
// „SLA läuft bald ab" (Warnung) wird „SLA-Frist überschritten" (kritisch) — oder verschiebt sich die
// Frist, ist die Quittung nicht mehr gültig und der Eintrag steht wieder da. Sonst verschwände
// genau die Eskalation, auf die es ankommt. Der Problemtext gehört bewusst NICHT hinein: er zählt
// bei manchen Modulen mit („läuft in 45 Minuten ab", die letzte Fehlermeldung eines Monitors) und
// würde jede Quittung nach einer Minute wieder aufheben.
"use strict";

const crypto = require("crypto");
const { SNOOZE_PRESETS, snoozeUntil } = require("./clock");

const ACTIONS = ["ack", "unack", "snooze", "unsnooze"];
const ID_RE = /^[a-z][a-z0-9-]{0,39}:\S{1,150}$/;
const SIG_RE = /^[0-9a-f]{16}$/;
// Eine Quittung lebt 30 Tage, eine Zurückstellung bis zu ihrem Ablauf. Danach räumt der tägliche
// Lauf (schedulePurge) die Zeile ab; steht der Eintrag dann noch offen, erscheint er wieder.
const ACK_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

function signature(item) {
  const basis = `${item.severity || ""}|${item.kind || ""}|${item.dueAt || ""}`;
  return crypto.createHash("sha256").update(basis).digest("hex").slice(0, 16);
}

function readStates(db, username) {
  const map = new Map();
  if (!username) return map;
  for (const row of db.prepare("SELECT item_id, acked_at, acked_sig, snoozed_until FROM attention_state WHERE username = ?").all(username)) {
    map.set(row.item_id, row);
  }
  return map;
}

// Eingabe prüfen (Bauregel 16: eigener, ablehnender Schritt vor dem Schreiben).
function validateStateChange(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const id = typeof b.id === "string" ? b.id.trim() : "";
  if (!ID_RE.test(id)) return { error: "id ist keine gültige Eintragskennung" };
  const action = typeof b.action === "string" ? b.action : "";
  if (!ACTIONS.includes(action)) return { error: "action muss ack, unack, snooze oder unsnooze sein" };
  const value = { id, action };
  if (action === "ack") {
    if (typeof b.sig !== "string" || !SIG_RE.test(b.sig)) return { error: "sig fehlt oder ist ungültig" };
    value.sig = b.sig;
  }
  if (action === "snooze") {
    if (!SNOOZE_PRESETS.includes(b.until)) return { error: `until muss ${SNOOZE_PRESETS.join(", ")} sein` };
    value.until = b.until;
  }
  return { value };
}

function applyStateChange(db, username, change, { now = Date.now(), tz } = {}) {
  const current = db.prepare("SELECT acked_at, acked_sig, snoozed_until FROM attention_state WHERE username = ? AND item_id = ?").get(username, change.id) || {};
  const next = {
    acked_at: current.acked_at ?? null,
    acked_sig: current.acked_sig ?? null,
    snoozed_until: current.snoozed_until ?? null,
  };
  if (change.action === "ack") { next.acked_at = now; next.acked_sig = change.sig; }
  if (change.action === "unack") { next.acked_at = null; next.acked_sig = null; }
  if (change.action === "snooze") next.snoozed_until = snoozeUntil(change.until, now, tz);
  if (change.action === "unsnooze") next.snoozed_until = null;

  if (next.acked_at == null && next.snoozed_until == null) {
    db.prepare("DELETE FROM attention_state WHERE username = ? AND item_id = ?").run(username, change.id);
  } else {
    db.prepare(
      `INSERT INTO attention_state (username, item_id, acked_at, acked_sig, snoozed_until, updated_at)
       VALUES (@username, @item_id, @acked_at, @acked_sig, @snoozed_until, @now)
       ON CONFLICT(username, item_id) DO UPDATE SET acked_at = excluded.acked_at, acked_sig = excluded.acked_sig,
         snoozed_until = excluded.snoozed_until, updated_at = excluded.updated_at`
    ).run({ username, item_id: change.id, ...next, now });
  }
  const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
  return { id: change.id, ackedAt: iso(next.acked_at), snoozedUntil: iso(next.snoozed_until) };
}

function purgeAttentionState(db, { now = Date.now() } = {}) {
  const info = db
    .prepare(
      `DELETE FROM attention_state
        WHERE (acked_at IS NULL OR acked_at < ?) AND (snoozed_until IS NULL OR snoozed_until < ?)`
    )
    .run(now - ACK_RETENTION_MS, now);
  return { purged: info.changes };
}

module.exports = { signature, readStates, validateStateChange, applyStateChange, purgeAttentionState, ACTIONS, ACK_RETENTION_MS };
