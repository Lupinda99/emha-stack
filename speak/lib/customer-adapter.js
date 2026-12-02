// Kundenstamm-Adapter für speak (customers-sync.js, sqliteAdapter).
//
// insert(): sqliteAdapter().insert() geht von einer INTEGER-PRIMARY-KEY-Tabelle aus (liest die neu
// eingefügte Zeile über `lastInsertRowid` zurück) und schreibt nur die fünf Sync-Spalten. speaks
// customers-Tabelle hat aber `id TEXT PRIMARY KEY` und das zusätzliche NOT-NULL-Feld `created_at`
// — die ID wird hier deshalb selbst vergeben, genau wie createCustomer() in library.js.
//
// purge(): Endgültiges Löschen eines Kunden (Kundenstamm hat ihn nach 30 Tagen Papierkorb
// ausgeräumt). Vorher verschwanden nur die Zeilen; die WAV-Dateien der Ansagen und die
// Musikbett-Dateien blieben für immer im Volume und in jedem Backup (Audit E1). Jetzt: erst die
// Dateinamen einsammeln, dann die Zeilen in einer Transaktion löschen (library, music_beds,
// pronunciation_dictionary — speak schaltet foreign_keys nicht ein, ON DELETE CASCADE greift also
// nicht), danach die Dateien. Jede Datei in ihrem eigenen try/catch, wie beim Papierkorb-Sweep.
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { sqliteAdapter } = require("@emha/stack-core/customers-sync");

// library bleibt die einzige Referenz für remapRefs (Zusammenführen) — unverändert wie bisher.
// Beim Purge kommen die übrigen Kundentabellen hinzu.
const REFS = [["library", "customer_id"]];
const PURGE_ONLY = ["music_beds", "pronunciation_dictionary"];

function removeFile(fp) {
  try {
    fs.unlinkSync(fp);
  } catch (err) {
    if (err.code !== "ENOENT") console.error("speak: Kunden-Purge konnte Datei nicht löschen:", fp, err);
  }
}

function createCustomerAdapter(db, { libraryDir, musicDir }) {
  const base = sqliteAdapter(db, { table: "customers", refs: REFS });
  return {
    ...base,
    insert(row) {
      const id = crypto.randomUUID();
      db.prepare(
        "INSERT INTO customers (id, name, created_at, central_id, number, active, central_version) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).run(
        id,
        row.name,
        new Date().toISOString(),
        row.central_id || null,
        row.number || null,
        row.active == null ? 1 : row.active,
        row.central_version || null
      );
      return base.findByLocalId(id);
    },
    purge(localId) {
      const libraryIds = db.prepare("SELECT id FROM library WHERE customer_id = ?").all(localId).map((r) => r.id);
      const musicFiles = db.prepare("SELECT filename FROM music_beds WHERE customer_id = ?").all(localId).map((r) => r.filename);
      db.transaction(() => {
        for (const table of PURGE_ONLY) db.prepare(`DELETE FROM ${table} WHERE customer_id = ?`).run(localId);
        base.purge(localId);
      })();
      for (const id of libraryIds) removeFile(path.join(libraryDir, `${path.basename(String(id))}.wav`));
      for (const f of musicFiles) if (f) removeFile(path.join(musicDir, path.basename(String(f))));
    },
  };
}

module.exports = { createCustomerAdapter };
