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

function listCustomers(db) {
  return db
    .prepare(
      `SELECT c.id, c.name, c.created_at, c.central_id AS centralId, c.number, c.active,
              (SELECT COUNT(*) FROM library l WHERE l.customer_id = c.id
                 AND l.id NOT IN (SELECT parent_id FROM library WHERE parent_id IS NOT NULL)) AS itemCount
       FROM customers c ORDER BY c.name COLLATE NOCASE`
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

// --- Bibliothek ---

// "Head" = die jeweils neueste Version einer Ansage: jede Zeile, auf die keine andere Zeile per
// parent_id verweist. Wird die neueste Version gelöscht, taucht die davor automatisch wieder als
// Head auf — kein Zusatz-Bookkeeping nötig.
function listLibrary(db, filters = {}) {
  const rows = db
    .prepare(
      `SELECT l.*, c.name AS customerName, c.active AS customerActive, c.central_id AS customerCentralId
       FROM library l LEFT JOIN customers c ON c.id = l.customer_id
       WHERE l.id NOT IN (SELECT parent_id FROM library WHERE parent_id IS NOT NULL)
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
  };
  db.prepare(
    `INSERT INTO library (id, customer_id, name, text, engine, voice, bit_depth, speed, volume, preset, tags, version, parent_id, created_at, created_by)
     VALUES (@id, @customer_id, @name, @text, @engine, @voice, @bit_depth, @speed, @volume, @preset, @tags, @version, @parent_id, @created_at, @created_by)`
  ).run(row);
  return parseRow(row);
}

function deleteLibraryItem(db, id) {
  const info = db.prepare("DELETE FROM library WHERE id = ?").run(id);
  return info.changes > 0;
}

function distinctTags(db) {
  const rows = db.prepare("SELECT tags FROM library").all();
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
  distinctTags,
};
