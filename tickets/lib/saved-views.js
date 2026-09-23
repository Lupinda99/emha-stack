"use strict";
// Gespeicherte Ansichten der Ticketliste (Migration 11, Tabelle saved_views). Jede Ansicht gehört
// genau einem Benutzer (Authentik-Username) und ist nur für ihn sichtbar und änderbar — fremde
// Einträge antworten mit 404, damit nicht einmal ihre Existenz durchsickert.
//
// `query` ist die Filterkombination der Liste als flaches JSON-Objekt. Erlaubt sind nur die
// Schlüssel, die GET /api/tickets auch versteht; alles andere wird abgelehnt statt still
// verworfen, damit ein veralteter Client es merkt.

const NAME_MAX = 60;
const VALUE_MAX = 200;
const QUERY_MAX_BYTES = 2000;
const MAX_PER_OWNER = 50;
const QUERY_KEYS = new Set([
  "status", "customerId", "assignee", "teamId", "unassigned", "q",
  "priority", "tagId", "category", "contractId", "source", "from", "to",
  "sla", "dueToday", "unbilled", "staleDays", "sort", "dir",
]);

// Eigener, ablehnender Prüfschritt vor jedem Schreiben.
function validateView(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name) return { error: "Name erforderlich" };
  if (name.length > NAME_MAX) return { error: `Name höchstens ${NAME_MAX} Zeichen` };
  if (/[\u0000-\u001f\u007f]/.test(name)) return { error: "Name enthält Steuerzeichen" };
  const raw = b.query;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "Filter fehlen oder sind ungültig" };
  const query = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!QUERY_KEYS.has(key)) return { error: `Unbekannter Filter „${key.slice(0, 40)}“` };
    if (value === "" || value == null) continue;
    if (typeof value !== "string" && typeof value !== "number") return { error: `Filter „${key}“ hat einen ungültigen Wert` };
    const s = String(value);
    if (s.length > VALUE_MAX) return { error: `Filter „${key}“ ist zu lang` };
    if (/[\u0000-\u001f\u007f]/.test(s)) return { error: `Filter „${key}“ enthält Steuerzeichen` };
    query[key] = s;
  }
  const json = JSON.stringify(query);
  if (Buffer.byteLength(json, "utf8") > QUERY_MAX_BYTES) return { error: "Die Filterkombination ist zu groß" };
  return { value: { name, query: json } };
}

function viewRow(row) {
  let query = {};
  try {
    const parsed = JSON.parse(row.query);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) query = parsed;
  } catch {
    /* kaputte Zeile: als leere Ansicht ausliefern statt die Liste zu sprengen */
  }
  return { id: row.id, name: row.name, query, createdAt: row.created_at, updatedAt: row.updated_at };
}

function registerSavedViewRoutes(app, { db, authUser }) {
  const listOwn = db.prepare("SELECT * FROM saved_views WHERE owner = ? ORDER BY name COLLATE NOCASE ASC");
  const getOwn = db.prepare("SELECT * FROM saved_views WHERE id = ? AND owner = ?");
  const countOwn = db.prepare("SELECT COUNT(*) AS n FROM saved_views WHERE owner = ?");
  const insert = db.prepare("INSERT INTO saved_views (owner, name, query, created_at, updated_at) VALUES (?, ?, ?, ?, ?)");
  const update = db.prepare("UPDATE saved_views SET name = ?, query = ?, updated_at = ? WHERE id = ? AND owner = ?");
  const remove = db.prepare("DELETE FROM saved_views WHERE id = ? AND owner = ?");
  const duplicate = (err) => String(err && err.message).includes("UNIQUE");

  const owner = (req, res) => {
    const u = authUser(req);
    if (!u.username) {
      res.status(401).json({ error: "Nicht angemeldet" });
      return null;
    }
    return u.username;
  };

  app.get("/api/views", (req, res) => {
    const me = owner(req, res);
    if (!me) return;
    res.json({ views: listOwn.all(me).map(viewRow) });
  });

  app.post("/api/views", (req, res) => {
    const me = owner(req, res);
    if (!me) return;
    const v = validateView(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (countOwn.get(me).n >= MAX_PER_OWNER) return res.status(400).json({ error: `Höchstens ${MAX_PER_OWNER} eigene Ansichten` });
    const now = Date.now();
    try {
      const info = insert.run(me, v.value.name, v.value.query, now, now);
      res.status(201).json(viewRow(getOwn.get(info.lastInsertRowid, me)));
    } catch (err) {
      if (duplicate(err)) return res.status(409).json({ error: "Eine Ansicht mit diesem Namen gibt es schon" });
      throw err;
    }
  });

  // PUT ersetzt Name und Filter. Wer nur umbenennt, schickt die bisherige query mit.
  app.put("/api/views/:id", (req, res) => {
    const me = owner(req, res);
    if (!me) return;
    const row = getOwn.get(Number(req.params.id) || 0, me);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = validateView(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    try {
      update.run(v.value.name, v.value.query, Date.now(), row.id, me);
      res.json(viewRow(getOwn.get(row.id, me)));
    } catch (err) {
      if (duplicate(err)) return res.status(409).json({ error: "Eine Ansicht mit diesem Namen gibt es schon" });
      throw err;
    }
  });

  app.delete("/api/views/:id", (req, res) => {
    const me = owner(req, res);
    if (!me) return;
    const info = remove.run(Number(req.params.id) || 0, me);
    if (!info.changes) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ ok: true });
  });
}

module.exports = { registerSavedViewRoutes, validateView, QUERY_KEYS, NAME_MAX, MAX_PER_OWNER };
