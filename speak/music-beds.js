// Verwaltung der Musikbett-Bibliothek (Tabelle music_beds, siehe db.js) — hochgeladene MP3/WAV-
// Dateien, global oder je Kunde, zum Mischen unter eine Ansage (lib/mixing.js). Dieses Modul
// verwaltet nur die Datenbankzeilen; server.js kümmert sich um Datei-I/O (Upload validieren,
// Datei ins Bibliotheks-Volume schreiben/löschen) — gleiche Aufteilung wie library.js/server.js
// bei den Ansagen selbst.
const crypto = require("crypto");

// Ohne customerId: nur globale Betten (der zweite Vergleich "= NULL" trifft in SQL nie, darum
// liefert "IS NULL OR customer_id = ?" mit einem gebundenen NULL automatisch nur die globalen).
function listMusicBeds(db, { customerId } = {}) {
  return db
    .prepare(
      `SELECT m.*, c.name AS customerName FROM music_beds m LEFT JOIN customers c ON c.id = m.customer_id
       WHERE m.customer_id IS NULL OR m.customer_id = ?
       ORDER BY m.customer_id IS NULL DESC, m.name COLLATE NOCASE`
    )
    .all(customerId || null);
}

function getMusicBed(db, id) {
  return db.prepare("SELECT * FROM music_beds WHERE id = ?").get(id);
}

function createMusicBed(db, { customerId, name, filename, durationSeconds, createdBy }) {
  const nm = String(name || "").trim();
  if (!nm) throw Object.assign(new Error("Name fehlt"), { code: "BAD_INPUT" });
  if (customerId && !db.prepare("SELECT id FROM customers WHERE id = ?").get(customerId)) {
    throw Object.assign(new Error("Kunde nicht gefunden"), { code: "NOT_FOUND" });
  }
  const id = crypto.randomUUID();
  db.prepare(
    "INSERT INTO music_beds (id, customer_id, name, filename, duration_seconds, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(id, customerId || null, nm, filename, durationSeconds || null, new Date().toISOString(), createdBy || null);
  return getMusicBed(db, id);
}

function deleteMusicBed(db, id) {
  const info = db.prepare("DELETE FROM music_beds WHERE id = ?").run(id);
  return info.changes > 0;
}

module.exports = { listMusicBeds, getMusicBed, createMusicBed, deleteMusicBed };
