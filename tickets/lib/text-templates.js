"use strict";
// Textbausteine (Migration 12, erweitert in 54, Tabelle text_templates): wiederkehrende Antworten an
// den Melder ('reply') und Tätigkeitsbeschreibungen ('activity'). Die Routen heißen
// /api/text-templates, weil /api/templates die Ticket-Vorlagen (ticket_templates) sind.
//
// Bereiche (D3, 2026-10-01):
//   - 'team': für alle Techniker sichtbar (inaktive nur für Verwalter). Anlegen, ändern, löschen nur
//     mit dem Recht „Stammdaten verwalten“ (Administratoren immer) — sonst könnte jeder still den
//     Text ändern, den die Kollegen an Kunden schicken. (Davor, seit 2026-09-23: jeder legte an, der
//     Ersteller änderte; Zeilen aus dieser Zeit bleiben Team-Bausteine.)
//   - 'personal': gehört genau einem Nutzer (owner). Niemand sonst sieht, ändert, löscht oder fügt
//     ihn ein — auch Administratoren nicht; für alle anderen ist er schlicht nicht vorhanden (404).
//     Automatisierungsregeln können nur Team-Bausteine verwenden (server.js).
//   - Der Bereich lässt sich nach dem Anlegen nicht wechseln.
//
// Variablen ({{kunde}}, {{ticket.nummer}} …) löst der Server auf (lib/reply-templates.js): die
// Route /:id/render liefert den fertigen Text für die Vorschau, /:id/use zählt das tatsächliche
// Einfügen. Gespeichert wird immer der Text mit den Variablen.
//
// Löschen wird mit Titel und Person ins Container-Log geschrieben (es gibt keinen Papierkorb).
const R = require("./reply-templates");

const KINDS = ["reply", "activity"];
const SCOPES = ["team", "personal"];
const TITLE_MAX = 80;
const BODY_MAX = 4000;
const ACTIVITY_BODY_MAX = 2000;
const CATEGORY_MAX = 40;
const MAX_TEAM = 500;
const MAX_PERSONAL = 100;
const MANAGE = "stammdaten.verwalten";

// Wer Team-Bausteine pflegen darf.
const canManage = (req, u) => !!u.isAdmin || !!(req.perms && req.perms.has(MANAGE));

// Eigener, ablehnender Prüfschritt vor jedem Schreiben. `existing`: die Zeile beim Ändern (der
// Bereich bleibt, aktiv bleibt, wenn nichts gesendet wird); `defaultScope`: wenn der Aufruf keinen
// Bereich nennt (ältere Aufrufer).
function validateTextTemplate(body, { existing = null, defaultScope = "personal" } = {}) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const kind = typeof b.kind === "string" ? b.kind : "";
  if (!KINDS.includes(kind)) return { error: "Art muss „Antwort“ oder „Tätigkeit“ sein" };

  let scope;
  if (existing) {
    if (b.scope !== undefined && b.scope !== existing.scope) return { error: "Der Bereich (Team oder persönlich) lässt sich nicht ändern" };
    scope = existing.scope;
  } else {
    scope = b.scope === undefined || b.scope === null || b.scope === "" ? defaultScope : b.scope;
    if (!SCOPES.includes(scope)) return { error: "Bereich muss „Team“ oder „persönlich“ sein" };
  }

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

  let category = null;
  if (b.category !== undefined && b.category !== null) {
    if (typeof b.category !== "string") return { error: "Kategorie muss Text sein" };
    category = b.category.trim();
    if (category.length > CATEGORY_MAX) return { error: `Kategorie höchstens ${CATEGORY_MAX} Zeichen` };
    if (/[\u0000-\u001f\u007f]/.test(category)) return { error: "Kategorie enthält Steuerzeichen" };
    if (!category) category = null;
  }

  let shortcut = null;
  if (b.shortcut !== undefined && b.shortcut !== null) {
    if (typeof b.shortcut !== "string") return { error: "Kürzel muss Text sein" };
    shortcut = R.normalizeShortcut(b.shortcut);
    if (shortcut && !R.validShortcut(shortcut)) return { error: "Kürzel: 1 bis 20 Zeichen aus Buchstaben, Ziffern, - und _, ohne Leerzeichen" };
    if (!shortcut) shortcut = null;
  }

  let active = existing ? !!existing.active : true;
  if (b.active !== undefined) {
    if (typeof b.active !== "boolean") return { error: "aktiv muss ja oder nein sein" };
    active = b.active;
  }
  return { value: { kind, scope, title, body: text, category, shortcut, active } };
}

// deps.renderContext(req, ticketId) → { ctx } oder { status, error }: baut die Werte für die
// Variablen (server.js kennt Tickets, Kunden, Kontakte und die Firma).
function registerTextTemplateRoutes(app, { db, authUser, userDisplayNames, renderContext }) {
  const getOne = db.prepare("SELECT * FROM text_templates WHERE id = ?");
  const names = () => userDisplayNames(); // Map username -> Anzeigename

  // Was dieser Nutzer sieht: Team-Bausteine (inaktive nur für Verwalter) und die eigenen persönlichen.
  const visible = (row, u, manage) => {
    if (!row) return null;
    if (row.scope === "personal") return row.owner && row.owner === u.username ? row : null;
    return row.active || manage ? row : null;
  };
  const mayChange = (row, u, manage) => (row.scope === "personal" ? row.owner === u.username : manage);

  const rowOut = (row, u, n, manage) => ({
    id: row.id,
    kind: row.kind,
    scope: row.scope,
    owner: row.owner || null,
    title: row.title,
    body: row.body,
    category: row.category || null,
    shortcut: row.shortcut || null,
    active: !!row.active,
    usageCount: row.usage_count || 0,
    createdBy: row.created_by,
    createdByName: (row.created_by && n.get(row.created_by)) || row.created_by || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    canEdit: mayChange(row, u, manage),
    // Tippfehler wie {{kunde.name}}: der Editor warnt, gespeichert wird trotzdem (bleibt als [?name] sichtbar).
    unknownVariables: R.resolve(row.body, {}).unknown,
  });

  const noPermission = (res) => res.status(403).json({ error: "Dafür fehlt das Recht „Kategorien, Tags, Vorlagen, Gruppen und Zeitarten verwalten“.", permission: MANAGE });
  const uniqueError = (err) => String((err && err.message) || "").includes("UNIQUE");

  app.get("/api/text-templates", (req, res) => {
    const u = authUser(req);
    const manage = canManage(req, u);
    const kind = req.query.kind;
    if (kind !== undefined && !KINDS.includes(kind)) return res.status(400).json({ error: "Unbekannte Art" });
    const rows = (kind
      ? db.prepare("SELECT * FROM text_templates WHERE kind = ? ORDER BY title COLLATE NOCASE ASC").all(kind)
      : db.prepare("SELECT * FROM text_templates ORDER BY kind ASC, title COLLATE NOCASE ASC").all()
    ).filter((r) => visible(r, u, manage));
    const n = names();
    res.json({ templates: rows.map((r) => rowOut(r, u, n, manage)) });
  });

  app.post("/api/text-templates", (req, res) => {
    const u = authUser(req);
    if (!u.username) return res.status(401).json({ error: "Nicht angemeldet" });
    const manage = canManage(req, u);
    // Ältere Aufrufer ohne Bereich: Verwalter legen wie früher einen Team-Baustein an, alle anderen einen persönlichen.
    const v = validateTextTemplate(req.body, { defaultScope: manage ? "team" : "personal" });
    if (v.error) return res.status(400).json({ error: v.error });
    const t = v.value;
    if (t.scope === "team") {
      if (!manage) return noPermission(res);
      if (db.prepare("SELECT COUNT(*) AS n FROM text_templates WHERE scope = 'team'").get().n >= MAX_TEAM) {
        return res.status(400).json({ error: `Höchstens ${MAX_TEAM} Team-Textbausteine` });
      }
    } else if (db.prepare("SELECT COUNT(*) AS n FROM text_templates WHERE scope = 'personal' AND owner = ?").get(u.username).n >= MAX_PERSONAL) {
      return res.status(400).json({ error: `Höchstens ${MAX_PERSONAL} persönliche Textbausteine` });
    }
    const now = Date.now();
    try {
      const info = db
        .prepare("INSERT INTO text_templates (kind, scope, owner, title, body, category, shortcut, active, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(t.kind, t.scope, t.scope === "personal" ? u.username : null, t.title, t.body, t.category, t.shortcut, t.active ? 1 : 0, u.username, now, now);
      res.status(201).json(rowOut(getOne.get(info.lastInsertRowid), u, names(), manage));
    } catch (err) {
      if (uniqueError(err)) return res.status(409).json({ error: "Dieses Kürzel gibt es schon" });
      throw err;
    }
  });

  app.put("/api/text-templates/:id", (req, res) => {
    const u = authUser(req);
    const manage = canManage(req, u);
    const row = visible(getOne.get(Number(req.params.id) || 0), u, manage);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!mayChange(row, u, manage)) return noPermission(res);
    const v = validateTextTemplate(req.body, { existing: row });
    if (v.error) return res.status(400).json({ error: v.error });
    const t = v.value;
    try {
      db.prepare("UPDATE text_templates SET kind = ?, title = ?, body = ?, category = ?, shortcut = ?, active = ?, updated_at = ? WHERE id = ?")
        .run(t.kind, t.title, t.body, t.category, t.shortcut, t.active ? 1 : 0, Date.now(), row.id);
    } catch (err) {
      if (uniqueError(err)) return res.status(409).json({ error: "Dieses Kürzel gibt es schon" });
      throw err;
    }
    res.json(rowOut(getOne.get(row.id), u, names(), manage));
  });

  app.delete("/api/text-templates/:id", (req, res) => {
    const u = authUser(req);
    const manage = canManage(req, u);
    const row = visible(getOne.get(Number(req.params.id) || 0), u, manage);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    if (!mayChange(row, u, manage)) return noPermission(res);
    db.prepare("DELETE FROM text_templates WHERE id = ?").run(row.id);
    console.info(JSON.stringify({ at: new Date().toISOString(), event: "text_template_deleted", id: row.id, kind: row.kind, scope: row.scope, title: row.title, createdBy: row.created_by, by: u.username }));
    res.json({ ok: true });
  });

  // Vorschau: der Baustein mit aufgelösten Variablen für ein Ticket (oder ohne). Zählt nicht mit.
  // Einfügen dürfen nur aktive Bausteine — auch Verwalter sehen inaktive nur zum Pflegen.
  app.post("/api/text-templates/:id/render", async (req, res) => {
    try {
      const u = authUser(req);
      const manage = canManage(req, u);
      const row = visible(getOne.get(Number(req.params.id) || 0), u, manage);
      if (!row || !row.active) return res.status(404).json({ error: "Nicht gefunden" });
      const b = req.body && typeof req.body === "object" ? req.body : {};
      let ticketId = null;
      if (b.ticketId !== undefined && b.ticketId !== null && b.ticketId !== "") {
        ticketId = Number(b.ticketId);
        if (!Number.isInteger(ticketId) || ticketId < 1) return res.status(400).json({ error: "Ticket ungültig" });
      }
      // Ohne Ticket (z. B. im Angebot) darf die Oberfläche Kunde, Ansprechpartner und Nummer mitgeben —
      // reine Texte, die contextFrom wie jeden Wert bereinigt. Mit Ticket zählt das Ticket.
      let fallback = null;
      if (b.fallback !== undefined && b.fallback !== null) {
        if (typeof b.fallback !== "object" || Array.isArray(b.fallback)) return res.status(400).json({ error: "Rückfallwerte ungültig" });
        const str = (v) => (typeof v === "string" ? v.slice(0, 300) : "");
        fallback = { customerName: str(b.fallback.customerName), contactName: str(b.fallback.contactName), ticketLabel: str(b.fallback.ticketLabel) };
      }
      const c = await renderContext(req, ticketId, fallback);
      if (c.error) return res.status(c.status || 400).json({ error: c.error });
      const r = R.resolve(row.body, c.ctx);
      res.json({ id: row.id, title: row.title, text: r.text, used: r.used, unknown: r.unknown, missing: r.missing });
    } catch (err) {
      console.error("tickets: Textbaustein-Vorschau fehlgeschlagen:", (err && err.message) || err);
      res.status(500).json({ error: "Vorschau fehlgeschlagen" });
    }
  });

  // Zählt, dass ein Baustein wirklich eingefügt wurde (die Oberfläche ruft es nach dem Einfügen).
  app.post("/api/text-templates/:id/use", (req, res) => {
    const u = authUser(req);
    const row = visible(getOne.get(Number(req.params.id) || 0), u, canManage(req, u));
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    db.prepare("UPDATE text_templates SET usage_count = usage_count + 1 WHERE id = ?").run(row.id);
    res.json({ usageCount: getOne.get(row.id).usage_count });
  });
}

module.exports = { registerTextTemplateRoutes, validateTextTemplate, canManage, KINDS, SCOPES, TITLE_MAX, BODY_MAX, MAX_PERSONAL, MAX_TEAM };
