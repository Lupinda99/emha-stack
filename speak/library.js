const crypto = require("crypto");

function parseRow(row) {
  if (!row) return row;
  return { ...row, tags: JSON.parse(row.tags || "[]") };
}

// --- Kunden-Ordner ---

function createCustomer(db, name) {
  const trimmed = String(name || "").trim();
  if (!trimmed) throw Object.assign(new Error("Name fehlt"), { code: "BAD_INPUT" });
  const id = crypto.randomUUID();
  try {
    db.prepare("INSERT INTO customers (id, name, created_at) VALUES (?, ?, ?)").run(id, trimmed, new Date().toISOString());
  } catch (err) {
    if (String(err.message).includes("UNIQUE")) throw Object.assign(new Error("Kunde existiert bereits"), { code: "DUPLICATE" });
    throw err;
  }
  return { id, name: trimmed };
}

// includeInactive = false (Standard): Kunden im Papierkorb (active = 0) fehlen in der Liste, wie
// von überall sonst in der App auch (siehe VISIBLE_CUSTOMER_SQL unten). Der Kunden-Bereich der
// Bibliothek ruft mit includeInactive = true auf, um sie unter "Inaktive anzeigen" nachzuladen.
function listCustomers(db, { includeInactive = false } = {}) {
  return db
    .prepare(
      // Review-Nachbesserung (NIEDRIG): itemCount zaehlte bisher auch getrashte Ansagen mit
      // (deleted_at IS NULL fehlte) und liess einen getrashten Head weiterhin als "Kopf" gelten,
      // wodurch die Version davor (die eigentlich sichtbar sein sollte) doppelt gezaehlt wurde.
      // Gleiche Logik wie listLibrary().
      `SELECT c.id, c.name, c.created_at, c.central_id AS centralId, c.number, c.active,
              (SELECT COUNT(*) FROM library l WHERE l.customer_id = c.id AND l.deleted_at IS NULL
                 AND l.id NOT IN (SELECT parent_id FROM library WHERE parent_id IS NOT NULL AND deleted_at IS NULL)) AS itemCount
       FROM customers c ${includeInactive ? "" : "WHERE c.active = 1"} ORDER BY c.name COLLATE NOCASE`
    )
    .all();
}

function deleteCustomer(db, id) {
  const info = db.transaction(() => {
    db.prepare("UPDATE library SET customer_id = NULL WHERE customer_id = ?").run(id);
    return db.prepare("DELETE FROM customers WHERE id = ?").run(id);
  })();
  return info.changes > 0;
}

// --- Papierkorb: Datensätze eines Kunden im Papierkorb (active = 0) gelten überall in der App als
// nicht vorhanden — Listen, Kennzahlen, Auswahlfelder, Hintergrundjobs (Auftrag 2026-09-21).
// Zentraler Filter statt verstreuter Bedingungen: setzt einen Alias `c` für customers voraus
// (LEFT JOIN customers c ON c.id = <tabelle>.customer_id). Datensätze ganz ohne Kunden
// (customer_id IS NULL, also kein Join-Treffer) sind davon nie betroffen.
const VISIBLE_CUSTOMER_SQL = "(c.id IS NULL OR c.active = 1)";
// Direktaufruf eines Datensatzes per ID (Download, Versionen, neue Version, Löschen), dessen Kunde
// im Papierkorb ist: eigene 404-Meldung statt der generischen "Nicht gefunden", weil der
// Datensatz existiert, nur ausgeblendet ist — Wiederherstellen passiert im Kundenstamm.
const CUSTOMER_TRASHED_MESSAGE = "Kunde im Papierkorb";
// A7-Audit (Papierkorb für einzelne Einträge, nicht nur für Kunden-Ordner): eigene Meldung, damit
// die Oberfläche unterscheiden kann, WESHALB ein Eintrag nicht mehr da ist.
const ITEM_TRASHED_MESSAGE = "Eintrag im Papierkorb";
// Gleiche Frist wie beim Kunden-Ordner selbst (30 Tage) — eine Zahl für beide Papierkörbe.
const LIBRARY_TRASH_DAYS = 30;

function isCustomerActive(db, customerId) {
  if (!customerId) return true; // kein Kunde zugeordnet -> nie betroffen
  const row = db.prepare("SELECT active FROM customers WHERE id = ?").get(customerId);
  return !!row && !!row.active;
}

// Liefert { item, trashed, reason }: item ist null, wenn der Datensatz gar nicht existiert, er
// selbst im Papierkorb ist (reason "item") ODER sein Kunde im Papierkorb ist (reason "customer") —
// reason waehlt die passende Fehlermeldung am Aufrufer.
function visibleLibraryItem(db, id) {
  const item = getLibraryItem(db, id);
  if (!item) return { item: null, trashed: false };
  if (item.deleted_at) return { item: null, trashed: true, reason: "item" };
  if (!isCustomerActive(db, item.customer_id)) return { item: null, trashed: true, reason: "customer" };
  return { item, trashed: false };
}

// --- Bibliothek ---

// "Head" = die jeweils neueste Version einer Ansage: jede Zeile, auf die keine andere Zeile per
// parent_id verweist. Wird die neueste Version gelöscht, taucht die davor automatisch wieder als
// Head auf — kein Zusatz-Bookkeeping nötig.
function listLibrary(db, filters = {}) {
  const rows = db
    .prepare(
      // Die Head-Erkennung ("worauf zeigt keine andere, noch lebende Zeile per parent_id")
      // schließt trashte Zeilen aus dem Verweis-Kreis aus: wird die neueste Version in den
      // Papierkorb gelegt, taucht die Version davor automatisch wieder als Head auf — genau wie
      // vor dem Papierkorb beim harten Löschen, nur jetzt umkehrbar.
      `SELECT l.*, c.name AS customerName, c.active AS customerActive, c.central_id AS customerCentralId
       FROM library l LEFT JOIN customers c ON c.id = l.customer_id
       WHERE l.deleted_at IS NULL
         AND l.id NOT IN (SELECT parent_id FROM library WHERE parent_id IS NOT NULL AND deleted_at IS NULL)
         AND ${VISIBLE_CUSTOMER_SQL}
       ORDER BY l.created_at DESC`
    )
    .all()
    .map(parseRow);

  let result = rows;
  if (filters.customerId === "none") result = result.filter((r) => r.customer_id === null);
  else if (filters.customerId) result = result.filter((r) => r.customer_id === filters.customerId);
  if (filters.tag) result = result.filter((r) => r.tags.includes(filters.tag));
  if (filters.q) {
    const needle = String(filters.q).toLowerCase();
    result = result.filter((r) => r.name.toLowerCase().includes(needle) || r.text.toLowerCase().includes(needle));
  }
  return result.map((r) => ({ ...r, versionCount: versionCount(db, r.id) }));
}

function versionCount(db, headId) {
  let n = 1;
  let cur = db.prepare("SELECT parent_id FROM library WHERE id = ?").get(headId);
  while (cur && cur.parent_id) {
    n += 1;
    cur = db.prepare("SELECT parent_id FROM library WHERE id = ?").get(cur.parent_id);
  }
  return n;
}

function listVersions(db, headId) {
  const chain = [];
  let cur = parseRow(db.prepare("SELECT * FROM library WHERE id = ?").get(headId));
  while (cur) {
    chain.unshift(cur);
    cur = cur.parent_id ? parseRow(db.prepare("SELECT * FROM library WHERE id = ?").get(cur.parent_id)) : null;
  }
  return chain;
}

function getLibraryItem(db, id) {
  return parseRow(db.prepare("SELECT * FROM library WHERE id = ?").get(id));
}

// entry.id kann vorgegeben werden — server.js kennt die id schon, bevor der Eintrag in der DB
// steht, weil die erzeugte WAV-Datei unter genau dieser id im Bibliotheks-Volume liegt.
function insertLibraryItem(db, entry) {
  const id = entry.id || crypto.randomUUID();
  let version = 1;
  if (entry.parentId) {
    const parent = db.prepare("SELECT version FROM library WHERE id = ?").get(entry.parentId);
    if (!parent) throw Object.assign(new Error("Vorherige Version nicht gefunden"), { code: "NOT_FOUND" });
    version = parent.version + 1;
  }
  const row = {
    id,
    customer_id: entry.customerId || null,
    name: entry.name,
    text: entry.text,
    engine: entry.engine,
    voice: entry.voice,
    bit_depth: entry.bitDepth === "8" ? "8" : "16",
    speed: Number(entry.speed) || 1,
    volume: Number(entry.volume) || 1,
    preset: entry.preset || "generic",
    tags: JSON.stringify(Array.isArray(entry.tags) ? entry.tags : []),
    version,
    parent_id: entry.parentId || null,
    created_at: new Date().toISOString(),
    created_by: entry.createdBy || null,
    // Zweisprachige Sets (Paket O): "de" | "en" | "de+en", plus set_id, das die getrennten
    // Dateien eines Sets für den gemeinsamen ZIP-Download verbindet (siehe /api/library/sets/:id/zip).
    language: entry.language || "de",
    set_id: entry.setId || null,
    // Musikbett-Mischung (Paket O): welches Bett + mit welchen Einstellungen, damit "Neue
    // Version" dieselbe Mischung automatisch wiederholen kann (siehe /api/library/:id/new-version).
    music_bed_id: entry.musicBedId || null,
    music_db: Number.isFinite(entry.musicDb) ? entry.musicDb : null,
    music_lead_in: Number.isFinite(entry.musicLeadIn) ? entry.musicLeadIn : null,
    music_lead_out: Number.isFinite(entry.musicLeadOut) ? entry.musicLeadOut : null,
    music_fade: Number.isFinite(entry.musicFade) ? entry.musicFade : null,
  };
  db.prepare(
    `INSERT INTO library (id, customer_id, name, text, engine, voice, bit_depth, speed, volume, preset, tags, version, parent_id, created_at, created_by,
                           language, set_id, music_bed_id, music_db, music_lead_in, music_lead_out, music_fade)
     VALUES (@id, @customer_id, @name, @text, @engine, @voice, @bit_depth, @speed, @volume, @preset, @tags, @version, @parent_id, @created_at, @created_by,
             @language, @set_id, @music_bed_id, @music_db, @music_lead_in, @music_lead_out, @music_fade)`
  ).run(row);
  return parseRow(row);
}

// Harter Löschvorgang — nur für den internen Rückbau eines fehlgeschlagenen zweisprachigen Sets
// (server.js, bilingual-set-Rollback), NIE als Reaktion auf einen Nutzer-Klick. Der Nutzerpfad ist
// trashLibraryItem() (Papierkorb).
function deleteLibraryItem(db, id) {
  const info = db.prepare("DELETE FROM library WHERE id = ?").run(id);
  return info.changes > 0;
}

// --- Papierkorb für einzelne Einträge (A7-Audit: server.js:878-885 löschte bisher hart, ohne
// Papierkorb und ohne Protokoll) ---

function trashLibraryItem(db, id) {
  const info = db.prepare("UPDATE library SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL").run(new Date().toISOString(), id);
  return info.changes > 0;
}

function listTrash(db) {
  return db
    .prepare(
      `SELECT l.*, c.name AS customerName FROM library l LEFT JOIN customers c ON c.id = l.customer_id
       WHERE l.deleted_at IS NOT NULL AND ${VISIBLE_CUSTOMER_SQL}
       ORDER BY l.deleted_at DESC`
    )
    .all()
    .map(parseRow);
}

// Direkter, papierkorb-bewusster Nachschlag für restore/purge — visibleLibraryItem() liefert für
// einen bereits getrashten Eintrag bewusst null (er ist ja "nicht sichtbar"), hier wird er
// gebraucht.
function getTrashedItem(db, id) {
  const item = getLibraryItem(db, id);
  return item && item.deleted_at ? item : null;
}

function restoreLibraryItem(db, id) {
  const info = db.prepare("UPDATE library SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL").run(id);
  return info.changes > 0;
}

// Sofortiges, endgültiges Löschen aus dem Papierkorb (Nutzer-Aktion "endgültig löschen"). Gibt
// zurück, ob eine Zeile getroffen wurde — server.js löscht die WAV-Datei nur dann.
function purgeLibraryItem(db, id) {
  const info = db.prepare("DELETE FROM library WHERE id = ? AND deleted_at IS NOT NULL").run(id);
  return info.changes > 0;
}

// Periodischer Sweep (server.js): alle Einträge, deren Papierkorb-Frist abgelaufen ist, endgültig
// entfernen. Gibt die IDs zurück, damit der Aufrufer auch ihre WAV-Dateien löschen kann — die
// Datei-Löschung selbst passiert bewusst NICHT hier (library.js kennt keine Pfade).
function purgeExpiredLibraryItems(db, days = LIBRARY_TRASH_DAYS) {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const rows = db.prepare("SELECT id FROM library WHERE deleted_at IS NOT NULL AND deleted_at < ?").all(cutoff);
  const ids = rows.map((r) => r.id);
  if (ids.length) {
    const stmt = db.prepare("DELETE FROM library WHERE id = ?");
    const purgeAll = db.transaction((list) => {
      for (const id of list) stmt.run(id);
    });
    purgeAll(ids);
  }
  return ids;
}

// Alle Dateien eines zweisprachigen Sets (getrennter Modus) — für den gemeinsamen ZIP-Download.
// Kein Head/Version-Filter nötig: ein Set-Mitglied hat selbst nie eine eigene Versionshistorie
// (parent_id bleibt NULL, "Neue Version" bricht die Set-Zugehörigkeit ohnehin ab dort).
function listBySetId(db, setId) {
  const rows = db
    .prepare(
      `SELECT l.*, c.name AS customerName, c.active AS customerActive
       FROM library l LEFT JOIN customers c ON c.id = l.customer_id
       WHERE l.set_id = ? AND l.deleted_at IS NULL AND ${VISIBLE_CUSTOMER_SQL} ORDER BY l.language`
    )
    .all(setId)
    .map(parseRow);
  return rows;
}

function distinctTags(db) {
  const rows = db
    .prepare(`SELECT l.tags FROM library l LEFT JOIN customers c ON c.id = l.customer_id WHERE l.deleted_at IS NULL AND ${VISIBLE_CUSTOMER_SQL}`)
    .all();
  const set = new Set();
  for (const r of rows) {
    try {
      for (const t of JSON.parse(r.tags || "[]")) set.add(t);
    } catch {
      /* skip malformed row */
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, "de"));
}

module.exports = {
  createCustomer,
  listCustomers,
  deleteCustomer,
  listLibrary,
  listVersions,
  getLibraryItem,
  insertLibraryItem,
  deleteLibraryItem,
  listBySetId,
  distinctTags,
  isCustomerActive,
  visibleLibraryItem,
  CUSTOMER_TRASHED_MESSAGE,
  ITEM_TRASHED_MESSAGE,
  LIBRARY_TRASH_DAYS,
  trashLibraryItem,
  listTrash,
  getTrashedItem,
  restoreLibraryItem,
  purgeLibraryItem,
  purgeExpiredLibraryItems,
};
