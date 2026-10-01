"use strict";
// Läufe des automatischen Monatsbericht-Versands (P10 monatsbericht, Migration 50). Bisher merkte sich
// runMonthlyReportSend den zuletzt verschickten Monat nur im Speicher: ein Neustart im Sendefenster
// (1. des Monats, 06:00-07:59), später als settings' Entdoppelung von 1 Stunde, schickte alles noch
// einmal. Jetzt steht der Monat in dieser Tabelle — je (Monat, Art) höchstens eine Zeile, vermerkt erst
// nach vollständigem Erfolg (scheitert ein Kunde, versucht es der nächste Takt im Fenster erneut,
// settings' dedupeKey schützt dabei die schon zugestellten).
//
// `kind` trägt die Art des Laufs, damit weitere Berichts-Läufe dieselbe Tabelle nutzen können.
// `sent_by`: Anmeldename oder „tageslauf“ für den Takt. Rein additiv, keine Fremdschlüssel: die Tabelle
// hängt an keinem Kunden (ein Lauf umfasst alle).

const KIND_MONTHLY_SEND = "monatsbericht_versand";

function migrate50(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS report_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month TEXT NOT NULL,
      kind TEXT NOT NULL,
      sent_at INTEGER NOT NULL,
      sent_by TEXT NOT NULL DEFAULT 'tageslauf',
      detail TEXT,
      UNIQUE (month, kind)
    );
  `);
}

function hasRun(db, month, kind) {
  return !!db.prepare("SELECT 1 FROM report_runs WHERE month = ? AND kind = ?").get(month, kind);
}

// true = neu vermerkt, false = es gab den Eintrag schon (UNIQUE) — der zweite Schreiber ändert nichts.
function recordRun(db, { month, kind, by = "tageslauf", now = Date.now(), detail = null }) {
  const info = db
    .prepare("INSERT OR IGNORE INTO report_runs (month, kind, sent_at, sent_by, detail) VALUES (?, ?, ?, ?, ?)")
    .run(month, kind, now, String(by).slice(0, 120), detail == null ? null : JSON.stringify(detail));
  return info.changes === 1;
}

module.exports = { KIND_MONTHLY_SEND, migrate50, hasRun, recordRun };
