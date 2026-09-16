const crypto = require("crypto");
const { CATEGORIES } = require("./templates-data");

function listTemplates(db) {
  return db.prepare("SELECT * FROM templates ORDER BY category, builtin DESC, name COLLATE NOCASE").all();
}

function createTemplate(db, { category, name, body, createdBy }) {
  const cat = String(category || "").trim();
  const nm = String(name || "").trim();
  const bd = String(body || "").trim();
  if (!cat || !CATEGORIES.includes(cat)) throw Object.assign(new Error("Ungültige Kategorie"), { code: "BAD_INPUT" });
  if (!nm) throw Object.assign(new Error("Name fehlt"), { code: "BAD_INPUT" });
  if (!bd) throw Object.assign(new Error("Text fehlt"), { code: "BAD_INPUT" });
  const id = crypto.randomUUID();
  db.prepare(
    "INSERT INTO templates (id, category, name, body, builtin, created_at, created_by) VALUES (?, ?, ?, ?, 0, ?, ?)"
  ).run(id, cat, nm, bd, new Date().toISOString(), createdBy || null);
  return db.prepare("SELECT * FROM templates WHERE id = ?").get(id);
}

// Mitgelieferte Vorlagen (builtin=1) sind absichtlich nicht löschbar — sie werden bei jedem
// Serverstart aus templates-data.js neu geschrieben, ein Löschen würde beim nächsten Neustart
// unbemerkt rückgängig gemacht.
function deleteTemplate(db, id) {
  const row = db.prepare("SELECT builtin FROM templates WHERE id = ?").get(id);
  if (!row) return false;
  if (row.builtin) throw Object.assign(new Error("Mitgelieferte Vorlagen können nicht gelöscht werden"), { code: "FORBIDDEN" });
  const info = db.prepare("DELETE FROM templates WHERE id = ?").run(id);
  return info.changes > 0;
}

module.exports = { listTemplates, createTemplate, deleteTemplate };
