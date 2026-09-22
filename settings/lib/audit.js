// Protokoll (Reiter „Protokoll"): wann, wer, was, Ziel, vorher/nachher — nie mit Geheimnissen.
//
// Aufruf in zwei Formen, damit auch der Router von „Benutzer & Rechte" es ohne Umwege nutzt:
//   audit(req, { action, target, before, after })     // Akteur aus den Authentik-Headern
//   audit({ actor, action, target, before, after })    // Akteur ausdrücklich (z. B. "system")
"use strict";

const SECRET_KEY_RE = /(pass(word)?|secret|token|key|enc)$/i;

// Entfernt alles, was nach Geheimnis aussieht, bevor es in die Tabelle geht. Der Wert wird durch
// "(geändert)" ersetzt, damit das Protokoll trotzdem zeigt, DASS sich etwas geändert hat.
function redact(value, depth = 0) {
  if (value === null || value === undefined || depth > 6) return value ?? null;
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => redact(v, depth + 1));
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k) && !(v && typeof v === "object" && "set" in v)) {
        out[k] = v ? "(gesetzt)" : null;
      } else out[k] = redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string") return value.slice(0, 2000);
  return value;
}

function createAudit(db, { actorOf }) {
  const insert = db.prepare("INSERT INTO audit (ts, actor, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?)");
  return function audit(reqOrEntry, maybeEntry) {
    const isReq = reqOrEntry && typeof reqOrEntry.header === "function";
    const entry = (isReq ? maybeEntry : reqOrEntry) || {};
    const actor = String(entry.actor || (isReq ? actorOf(reqOrEntry) : "") || "system").slice(0, 150);
    const action = String(entry.action || "unbekannt").slice(0, 80);
    const target = entry.target == null ? null : String(entry.target).slice(0, 300);
    const before = entry.before === undefined ? null : JSON.stringify(redact(entry.before));
    const after = entry.after === undefined ? null : JSON.stringify(redact(entry.after));
    try {
      insert.run(Date.now(), actor, action, target, before, after);
    } catch (err) {
      console.error("settings: Protokolleintrag fehlgeschlagen:", err.message);
    }
  };
}

function listAudit(db, { limit = 100, before = null, action = null } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const where = [];
  const args = [];
  if (before) {
    where.push("id < ?");
    args.push(Number(before));
  }
  if (action) {
    where.push("action LIKE ?");
    args.push(`${String(action).replace(/[%_]/g, "")}%`);
  }
  const sql = `SELECT id, ts, actor, action, target, before_json, after_json FROM audit ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...args, lim);
  const parse = (s) => {
    try {
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  };
  return rows.map((r) => ({ id: r.id, ts: r.ts, actor: r.actor, action: r.action, target: r.target, before: parse(r.before_json), after: parse(r.after_json) }));
}

module.exports = { createAudit, listAudit, redact };
