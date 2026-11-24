"use strict";
// Artikelstamm (Tabelle articles, Migration 202611241200_articles): wiederkehrende Positionen
// (Hardware, Lizenzen, Pauschalen), die in Angeboten (lib/quotes.js) und im Ticket-Material
// ausgewählt werden. Die Auswahl kopiert Nummer, Name, Beschreibung, Einheit, Preis und
// Steuersatz in die Position; danach ist sie frei änderbar, es gibt keine Kopplung zurück zum Stamm.
//
// Rechte (lib/permissions.js, Tabelle Methode + Pfad → Recht): Lesen darf jede angemeldete Person
// (die Auswahl in Angebot und Material braucht die Liste; Preise fallen ohne „Preise sehen" per
// stripPrices heraus), Anlegen/Ändern/Deaktivieren mit „Stammdaten verwalten" und „Preise sehen".
// Inaktive Artikel sieht nur, wer verwalten darf. DELETE deaktiviert, gelöscht wird nie: alte
// Angebote und Material tragen die Artikelnummer als Text weiter.
const Q = require("./quotes");

const NO_MAX = 100;
const NAME_MAX = 200;
const DESCRIPTION_MAX = 1000;
const MAX_PRICE_CENTS = 100000000; // 1.000.000 €
const MAX_TAX_BP = 3000;
const LIST_MAX = 500;
const MANAGE = "stammdaten.verwalten";

const canManage = (req, u) => !!u.isAdmin || !!(req.perms && req.perms.has(MANAGE));

const text = (v) => (v == null ? "" : String(v).trim());
const isInt = (v) => (typeof v === "number" && Number.isInteger(v) && v >= 0) || (typeof v === "string" && /^\d{1,12}$/.test(v.trim()));

// Eigener, ablehnender Prüfschritt vor jedem Schreiben. `existing`: die Zeile beim Ändern; nicht
// gesendete Felder bleiben dann stehen. Liefert { error } oder { value }.
function validateArticle(body, { existing = null } = {}) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  const base = existing || { article_no: "", name: "", description: "", unit: "Stk", unit_price_cents: null, tax_rate_bp: Q.DEFAULT_TAX_BP, active: 1 };

  const articleNo = has("articleNo") ? text(b.articleNo) : base.article_no;
  if (!articleNo) return { error: "Artikelnummer erforderlich" };
  if (articleNo.length > NO_MAX) return { error: `Artikelnummer höchstens ${NO_MAX} Zeichen` };

  const name = has("name") ? text(b.name) : base.name;
  if (!name) return { error: "Bezeichnung erforderlich" };
  if (name.length > NAME_MAX) return { error: `Bezeichnung höchstens ${NAME_MAX} Zeichen` };

  const description = has("description") ? text(b.description) : base.description || "";
  if (description.length > DESCRIPTION_MAX) return { error: `Beschreibung höchstens ${DESCRIPTION_MAX} Zeichen` };

  let unit = base.unit;
  if (has("unit")) unit = b.unit == null || b.unit === "" ? "Stk" : text(b.unit);
  if (!Q.UNITS.includes(unit)) return { error: `Einheit muss eine von ${Q.UNITS.join(", ")} sein` };

  let price = base.unit_price_cents;
  if (has("unitPriceCents")) {
    if (b.unitPriceCents == null || b.unitPriceCents === "") price = null;
    else if (!isInt(b.unitPriceCents) || Number(b.unitPriceCents) > MAX_PRICE_CENTS) {
      return { error: "Einzelpreis muss zwischen 0 und 1.000.000 € liegen (oder leer für „Preis offen“)" };
    } else price = Number(b.unitPriceCents);
  }

  let tax = base.tax_rate_bp;
  if (has("taxRateBp") && b.taxRateBp != null && b.taxRateBp !== "") {
    if (!isInt(b.taxRateBp) || Number(b.taxRateBp) > MAX_TAX_BP) return { error: "Steuersatz muss zwischen 0 und 30 % liegen" };
    tax = Number(b.taxRateBp);
  }

  let active = !!base.active;
  if (has("active")) {
    if (typeof b.active !== "boolean" && b.active !== 0 && b.active !== 1) return { error: "„aktiv“ muss ja oder nein sein" };
    active = !!b.active;
  }
  return { value: { articleNo, name, description, unit, unitPriceCents: price, taxRateBp: tax, active } };
}

function rowOut(r) {
  return {
    id: r.id, articleNo: r.article_no, name: r.name, description: r.description || "", unit: r.unit,
    unitPriceCents: r.unit_price_cents, taxRateBp: r.tax_rate_bp, active: !!r.active,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

const likePattern = (term) => `%${String(term).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// Suche über Nummer und Name; ohne `all` nur aktive.
function search(db, { q = "", all = false, limit = LIST_MAX } = {}) {
  const term = text(q);
  const where = [];
  const args = [];
  if (!all) where.push("active = 1");
  if (term) {
    where.push("(article_no LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\')");
    args.push(likePattern(term), likePattern(term));
  }
  const sql = `SELECT * FROM articles ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY article_no COLLATE NOCASE ASC LIMIT ?`;
  return db.prepare(sql).all(...args, limit).map(rowOut);
}

function registerArticleRoutes(app, { db, authUser }) {
  const getOne = db.prepare("SELECT * FROM articles WHERE id = ?");
  const noPermission = (res) => res.status(403).json({ error: "Dafür fehlt das Recht „Kategorien, Tags, Vorlagen, Gruppen und Zeitarten verwalten“.", permission: MANAGE });
  const uniqueError = (err) => String((err && err.message) || "").includes("UNIQUE");

  app.get("/api/articles", (req, res) => {
    const u = authUser(req);
    const all = req.query.active === "all" && canManage(req, u);
    res.json({ articles: search(db, { q: req.query.q, all }) });
  });

  app.post("/api/articles", (req, res) => {
    const u = authUser(req);
    if (!canManage(req, u)) return noPermission(res);
    const v = validateArticle(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const a = v.value;
    const now = Date.now();
    try {
      const info = db
        .prepare("INSERT INTO articles (article_no, name, description, unit, unit_price_cents, tax_rate_bp, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(a.articleNo, a.name, a.description, a.unit, a.unitPriceCents, a.taxRateBp, a.active ? 1 : 0, now, now);
      res.status(201).json(rowOut(getOne.get(info.lastInsertRowid)));
    } catch (err) {
      if (uniqueError(err)) return res.status(409).json({ error: `Die Artikelnummer „${a.articleNo}“ gibt es schon` });
      throw err;
    }
  });

  function update(req, res) {
    const u = authUser(req);
    if (!canManage(req, u)) return noPermission(res);
    const row = getOne.get(Number(req.params.id) || 0);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const v = validateArticle(req.body, { existing: row });
    if (v.error) return res.status(400).json({ error: v.error });
    const a = v.value;
    try {
      db.prepare("UPDATE articles SET article_no = ?, name = ?, description = ?, unit = ?, unit_price_cents = ?, tax_rate_bp = ?, active = ?, updated_at = ? WHERE id = ?")
        .run(a.articleNo, a.name, a.description, a.unit, a.unitPriceCents, a.taxRateBp, a.active ? 1 : 0, Date.now(), row.id);
      res.json(rowOut(getOne.get(row.id)));
    } catch (err) {
      if (uniqueError(err)) return res.status(409).json({ error: `Die Artikelnummer „${a.articleNo}“ gibt es schon` });
      throw err;
    }
  }
  app.put("/api/articles/:id", update);
  app.patch("/api/articles/:id", update);

  // DELETE deaktiviert nur (alte Angebote und Material behalten die Nummer als Text).
  app.delete("/api/articles/:id", (req, res) => {
    const u = authUser(req);
    if (!canManage(req, u)) return noPermission(res);
    const row = getOne.get(Number(req.params.id) || 0);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    db.prepare("UPDATE articles SET active = 0, updated_at = ? WHERE id = ?").run(Date.now(), row.id);
    res.json({ ok: true, deactivated: true, article: rowOut(getOne.get(row.id)) });
  });
}

module.exports = { registerArticleRoutes, validateArticle, search, rowOut, NO_MAX, NAME_MAX, DESCRIPTION_MAX };
