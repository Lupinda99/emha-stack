"use strict";
// Textvorlagen (Migration 12, Tabelle text_templates): wiederkehrende Antworten an den Melder
// ('reply') und Tätigkeitsbeschreibungen ('activity'). Die Routen heißen /api/text-templates,
// weil /api/templates seit Stufe 1 die Ticket-Vorlagen (ticket_templates) sind.
//
// Rechte (Entscheidung 2026-09-23, angelehnt an Kommentare/Anhänge/Zeiteinträge in server.js):
//   - lesen und anlegen: jeder mit tickets-Zugang — eine Formulierung, die ein Techniker ständig
//     tippt, soll er selbst ablegen können, ohne auf die Administration zu warten;
//   - ändern und löschen: nur, wer die Vorlage angelegt hat, oder ein Administrator. Sonst könnte
//     jeder still den Text ändern, den die Kollegen an Kunden schicken.
//   - Löschen wird mit Titel und Person ins Container-Log geschrieben (es gibt keinen Papierkorb).
//
// Platzhalter ({kunde}, {ticket}, {melder}, {ich}) ersetzt erst der Browser beim Einfügen; hier
// werden sie nur als Text gespeichert.

const KINDS = ["reply", "activity"];
const TITLE_MAX = 80;
const BODY_MAX = 4000;
const ACTIVITY_BODY_MAX = 2000;
const MAX_TOTAL = 500;

// Eigener, ablehnender Prüfschritt vor jedem Schreiben.
function validateTextTemplate(body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const kind = typeof b.kind === "string" ? b.kind : "";
  if (!KINDS.includes(kind)) return { error: "Art muss „Antwort“ oder „Tätigkeit“ sein" };
  const title = typeof b.title === "string" ? b.title.trim() : "";
  if (!title) return { error: "Titel erforderlich" };
  if (title.length > TITLE_MAX) return { error: `Titel höchstens ${TITLE_MAX} Zeichen` };
  if (/[\u0000-\u001f\u007f]/.test(title)) return { error: "Titel enthält Steuerzeichen" };
  const text = typeof b.body === "string" ? b.body.replace(/\r\n?/g, "\n").trim() : "";
  if (!text) return { error: "Text erforderlich" };
  // Tätigkeitsbeschreibungen haben maxlength=2000 — eine längere Vorlage würde beim Einfügen still gekürzt.
  const max = kind === "activity" ? ACTIVITY_BODY_MAX : BODY_MAX;
  if (text.length > max) return { error: `Text höchstens ${max} Zeichen` };
  // Zeilenumbruch und Tab sind im Text erlaubt, andere Steuerzeichen nicht.
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) return { error: "Text enthält Steuerzeichen" };
  return { value: { kind, title, body: text } };
}

function registerTextTemplateRoutes(app, { db, authUser, userDisplayNames }) {
  const getOne = db.prepare("SELECT * FROM text_templates WHERE id = ?");
  const mayChange = (u, row) => u.isAdmin || (!!row.created_by && row.created_by === u.username);
  const rowOut = (row, u, names) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    createdBy: row.created_by,
    createdByName: (row.created_by && names.get(row.created_by)) || row.created_by || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    canEdit: mayChange(u, row),
  });
  const names = () => userDisplayNames(); // Map username -> Anzeigename

  app.get("/api/text-templates", (req, res) => {
    const u = authUser(req);
    const kind = req.query.kind;
    if (kind !== undefined && !KINDS.includes(kind)) return res.status(400).json({ error: "Unbekannte Art" });
    const rows = kind
      ? db.prepare("SELECT * FROM text_templates WHERE kind = ? ORDER BY title COLLATE NOCASE ASC").all(kind)
      : db.prepare("SELECT * FROM text_templates ORDER BY kind ASC, title COLLATE NOCASE ASC").all();
    const n = names();
    res.json({ templates: rows.map((r) => rowOut(r, u, n)) });
  });

  app.post("/api/text-templates", (req, res) => {
    const u = authUser(req);
    if (!u.username) return res.status(401).json({ error: "Nicht angemeldet" });
    const v = validateTextTemplate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    if (db.prepare("SELECT COUNT(*) AS n FROM text_templates").get().n >= MAX_TOTAL) {
      return res.status(400).json({ error: `Höchstens ${MAX_TOTAL} Textvorlagen` });
    }
    const now = Date.now();
    const info = db
      .prepare("INSERT INTO text_templates (kind, title, body, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(v.value.kind, v.value.title, v.value.body, u.username, now, now);
    res.status(201).json(rowOut(getOne.get(info.lastInsertRowid), u, names()));
  });

  app.put("/api/text-templates/:id", (req, res) => {
    const u = authUser(req);
    const row = getOne.get(Number(req.params.id) || 0);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!mayChange(u, row)) return res.status(403).json({ error: "Nur wer die Vorlage angelegt hat oder ein Administrator darf sie ändern" });
    const v = validateTextTemplate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    db.prepare("UPDATE text_templates SET kind = ?, title = ?, body = ?, updated_at = ? WHERE id = ?")
      .run(v.value.kind, v.value.title, v.value.body, Date.now(), row.id);
    res.json(rowOut(getOne.get(row.id), u, names()));
  });

  app.delete("/api/text-templates/:id", (req, res) => {
    const u = authUser(req);
    const row = getOne.get(Number(req.params.id) || 0);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!mayChange(u, row)) return res.status(403).json({ error: "Nur wer die Vorlage angelegt hat oder ein Administrator darf sie löschen" });
    db.prepare("DELETE FROM text_templates WHERE id = ?").run(row.id);
    console.info(JSON.stringify({ at: new Date().toISOString(), event: "text_template_deleted", id: row.id, kind: row.kind, title: row.title, createdBy: row.created_by, by: u.username }));
    res.json({ ok: true });
  });
}

module.exports = { registerTextTemplateRoutes, validateTextTemplate, KINDS, TITLE_MAX, BODY_MAX };
