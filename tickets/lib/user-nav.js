"use strict";
// Favoriten, „Zuletzt besucht“ und kleine Einstellungen je Benutzer — die Datenschicht der Seitenleiste im
// Service Desk (Tickets-Leiste, Paket R, 2026-09-30; Migration 46, public/work-shell-ui.js, shared/work-shell.js).
// Gleiche Schnittstelle wie doku/user-nav-routes.js, hier für SQLite und mit Tickets als einziger Art:
//
//   GET    /api/me/favorites               eigene Favoriten, aufgelöst (Anzeige, Kunde, Adresse)
//   POST   /api/me/favorites               { kind: "ticket", ref: "<Ticket-ID>" } — Stern setzen
//   DELETE /api/me/favorites/:kind/:ref    Stern entfernen (ohne Eintrag: trotzdem 200)
//   GET    /api/me/recent                  die 10 zuletzt geöffneten Tickets, neueste zuerst
//   POST   /api/me/recent                  { kind, ref } — Besuch melden (Upsert, Rest über 10 fliegt raus)
//   GET    /api/me/prefs/:key              { key, value } — value null, solange nichts gespeichert ist
//   PUT    /api/me/prefs/:key              { value } — JSON, höchstens 4 KB, Schlüssel aus fester Liste
//
// Jeder Zugriff filtert auf den eigenen user_key (Anmeldename aus dem Authentik-Kopf); es gibt keine Route, die
// Einträge anderer Benutzer liefert. Die Routen stehen in der Rechtetabelle (lib/permissions.js) nicht — ein Stern,
// ein Verlaufseintrag und eine Spaltenwahl sind persönliche Einstellungen, auch Lesende (ohne „Tickets
// bearbeiten“) dürfen sie setzen.
//
// Aufgelöst wird beim Lesen mit derselben Sicht- und Rechteprüfung wie die Akte: gelöschte Tickets, Tickets eines
// Kunden im Papierkorb und Tickets, die die Person ohne „Alle Tickets sehen“ nicht öffnen dürfte, fehlen in der
// Antwort. Die Zeile bleibt in der Datenbank und taucht mit der Wiederherstellung bzw. neuen Rechten wieder auf.
// Ein Besuch, den es für diese Person nicht gibt, ist kein Fehler: recorded false, damit die Oberfläche beim Öffnen
// einer veralteten Adresse nichts in die Konsole schreibt.

const { SYSTEM } = require("@emha/stack-core/stack-scope");
const KINDS = new Set(["ticket"]);
const PREF_KEYS = new Set(["work-side-collapsed", "ticket-table-columns"]);
// Angezeigt werden höchstens RECENT_MAX / FAVORITES_MAX SICHTBARE Einträge. Gespeichert wird mehr (…_STORE_MAX): erst
// wird nach Sichtbarkeit gefiltert, dann begrenzt — sonst belegen Tickets, die die Person nicht (mehr) öffnen darf
// (Kunde im Papierkorb, Recht entfallen), Plätze, die sie weder sieht noch freigeben kann.
const RECENT_MAX = 10;
const RECENT_STORE_MAX = 50;
const FAVORITES_MAX = 100;
const FAVORITES_STORE_MAX = 300;
const PREF_MAX_BYTES = 4096;
const SIDE_GROUPS = new Set(["views", "fav", "rec"]);
const ID = "[1-9]\\d{0,8}";
const TICKET_REF = new RegExp(`^(${ID})$`);

// Benutzerschlüssel: der Anmeldename. Leer (kein Authentik-Kopf) ist KEIN Benutzer — sonst teilten sich alle
// Anfragen ohne Kopf denselben Schlüssel.
function userKeyOf(authUser, req) {
  const u = authUser(req) || {};
  const key = String(u.username || "").trim();
  return key && key !== "unbekannt" ? key.slice(0, 200) : "";
}

// Validierung als eigener, ablehnender Schritt. Ergebnis: { ok, kind, ref, ticketId } oder { ok: false, error }.
function parseRef(kind, ref) {
  if (typeof kind !== "string" || !KINDS.has(kind)) return { ok: false, error: "Art: ticket." };
  if (typeof ref !== "string" && typeof ref !== "number") return { ok: false, error: "Verweis fehlt." };
  const m = TICKET_REF.exec(String(ref).trim());
  if (!m) return { ok: false, error: "Ticket: Verweis ist die Ticket-ID." };
  return { ok: true, kind, ref: m[1], ticketId: Number(m[1]) };
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// Einstellungswerte: nur die Schlüssel der festen Liste, JSON höchstens 4 KB (als Text gemessen).
// work-side-collapsed nimmt true/false oder { collapsed, groups: { views, fav, rec } }; ticket-table-columns eine
// Liste (höchstens 100 Einträge) oder ein einfaches Objekt — die Tabelle bestimmt den Inhalt.
function validatePref(key, value) {
  if (typeof key !== "string" || !PREF_KEYS.has(key)) return { ok: false, error: "Unbekannte Einstellung." };
  if (value === undefined) return { ok: false, error: "Wert fehlt." };
  let text;
  try { text = JSON.stringify(value); } catch { text = undefined; }
  if (typeof text !== "string") return { ok: false, error: "Wert ist kein speicherbares JSON." };
  if (Buffer.byteLength(text, "utf8") > PREF_MAX_BYTES) return { ok: false, error: "Wert ist größer als 4 KB." };
  if (key === "work-side-collapsed") {
    if (typeof value === "boolean") return { ok: true, value: { collapsed: value } };
    if (!isPlainObject(value)) return { ok: false, error: "Seitenleiste: true/false oder { collapsed, groups }." };
    const out = {};
    for (const k of Object.keys(value)) {
      if (k === "collapsed" && typeof value.collapsed === "boolean") out.collapsed = value.collapsed;
      else if (k === "groups" && isPlainObject(value.groups)) {
        out.groups = {};
        for (const g of Object.keys(value.groups)) {
          if (!SIDE_GROUPS.has(g) || typeof value.groups[g] !== "boolean") return { ok: false, error: "Seitenleiste: groups.views, groups.fav und groups.rec sind true/false." };
          out.groups[g] = value.groups[g];
        }
      } else return { ok: false, error: `Seitenleiste: unbekannte Angabe „${String(k).slice(0, 30)}“.` };
    }
    return { ok: true, value: out };
  }
  if (Array.isArray(value)) {
    if (value.length > 100) return { ok: false, error: "Zu viele Einträge." };
    return { ok: true, value };
  }
  if (isPlainObject(value)) return { ok: true, value };
  return { ok: false, error: "Spalten: Liste oder Objekt." };
}

// Zugriff auf die Datenbank an einer Stelle, damit die Routenlogik ohne SQLite testbar ist (Test: Speicher im RAM)
// und ein Test prüft, dass jede Anweisung auf den eigenen user_key filtert.
function createStore(db, { activeCustomerSql }) {
  const sql = {
    listFavorites: db.prepare("SELECT kind, ref FROM user_favorites WHERE user_key = ? ORDER BY created_at, id"),
    favoriteState: db.prepare("SELECT COUNT(*) AS n, COALESCE(MAX(kind = ? AND ref = ?), 0) AS has FROM user_favorites WHERE user_key = ?"),
    addFavorite: db.prepare("INSERT INTO user_favorites (user_key, kind, ref, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_key, kind, ref) DO NOTHING"),
    removeFavorite: db.prepare("DELETE FROM user_favorites WHERE user_key = ? AND kind = ? AND ref = ?"),
    listRecent: db.prepare("SELECT kind, ref FROM user_recent WHERE user_key = ? ORDER BY visited_at DESC, id DESC LIMIT ?"),
    touchRecent: db.prepare("INSERT INTO user_recent (user_key, kind, ref, visited_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_key, kind, ref) DO UPDATE SET visited_at = excluded.visited_at"),
    trimRecent: db.prepare("DELETE FROM user_recent WHERE user_key = ? AND id NOT IN (SELECT id FROM user_recent WHERE user_key = ? ORDER BY visited_at DESC, id DESC LIMIT ?)"),
    getPref: db.prepare("SELECT value FROM user_prefs WHERE user_key = ? AND key = ?"),
    setPref: db.prepare("INSERT INTO user_prefs (user_key, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_key, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"),
  };
  return {
    sql,
    listFavorites: (user) => sql.listFavorites.all(user),
    favoriteState(user, kind, ref) {
      const r = sql.favoriteState.get(kind, ref, user);
      return { count: r.n, has: !!r.has };
    },
    addFavorite: (user, kind, ref) => { sql.addFavorite.run(user, kind, ref, Date.now()); },
    removeFavorite: (user, kind, ref) => { sql.removeFavorite.run(user, kind, ref); },
    listRecent: (user) => sql.listRecent.all(user, RECENT_STORE_MAX),
    touchRecent(user, kind, ref) {
      db.transaction(() => {
        sql.touchRecent.run(user, kind, ref, Date.now());
        sql.trimRecent.run(user, user, RECENT_STORE_MAX);
      })();
    },
    getPref(user, key) {
      const row = sql.getPref.get(user, key);
      if (!row) return null;
      try { return JSON.parse(row.value); } catch { return null; }
    },
    setPref: (user, key, value) => { sql.setPref.run(user, key, JSON.stringify(value), Date.now()); },
    // Auflösung der Ziele: nur, was es gibt und zu keinem Kunden im Papierkorb gehört. Der Kundenkreis
    // greift danach in visible() (register: req.scope.has), deshalb hier der Kreis „alle“ (SYSTEM).
    findTickets(ids) {
      if (!ids.length) return [];
      return db.prepare(
        `SELECT t.id, t.number, t.title, t.customer_id, t.assignee, t.created_by, c.name AS customer_name
           FROM tickets t JOIN customers c ON c.id = t.customer_id
          WHERE t.deleted_at IS NULL AND t.id IN (${ids.map(() => "?").join(",")}) AND ${activeCustomerSql("t.customer_id", SYSTEM)}`
      ).all(...ids);
    },
  };
}

// rows: [{ kind, ref }] → aufgelöste Einträge in derselben Reihenfolge; Unauffindbares und Unsichtbares fehlt.
// visible(row) → darf die Person dieses Ticket öffnen (dieselbe Prüfung wie die Akte); label(number) → „T-1035“.
function resolveItems(store, rows, { visible, label }) {
  const parsed = [];
  for (const row of rows) {
    const p = parseRef(row.kind, row.ref);
    if (p.ok) parsed.push(p);
  }
  const byId = new Map(store.findTickets([...new Set(parsed.map((p) => p.ticketId))]).map((t) => [Number(t.id), t]));
  const out = [];
  for (const p of parsed) {
    const t = byId.get(p.ticketId);
    if (!t || !visible(t)) continue;
    const tag = label(t.number);
    out.push({
      kind: "ticket", ref: p.ref, label: `${tag} · ${t.title}`, number: tag, title: t.title,
      customerId: t.customer_id, customerName: t.customer_name, sub: t.customer_name, href: `#/tickets/${t.id}`,
    });
  }
  return out;
}

// Favoriten nach Ticketnummer (stabil, verschiebt sich nicht mit dem Zeitpunkt des Sterns).
function sortFavorites(items) {
  return [...items].sort((a, b) => String(a.number).localeCompare(String(b.number), "de", { numeric: true }) || Number(a.ref) - Number(b.ref));
}

function register(app, { db, authUser, PERMISSIONS, VIS, ticketLabel, store = createStore(db, { activeCustomerSql: VIS.activeCustomerSql }) }) {
  // Antwortet bei fehlendem Benutzer selbst (401). Rückgabe "" = Handler steigt aus.
  function requireUser(req, res) {
    const user = userKeyOf(authUser, req);
    if (!user) res.status(401).json({ error: "Nicht angemeldet." });
    return user;
  }
  const ctxOf = (req) => ({
    // Kundenkreis: Favoriten und zuletzt Besuchtes fremder Kunden erscheinen nicht (auch nicht nach einem Entzug).
    visible: (t) => req.scope.has(t.customer_id) && PERMISSIONS.ticketVisible(req, t, authUser(req).username),
    label: ticketLabel,
  });
  const favoriteItems = (user, req) => sortFavorites(resolveItems(store, store.listFavorites(user), ctxOf(req)));
  const recentItems = (user, req) => resolveItems(store, store.listRecent(user), ctxOf(req)).slice(0, RECENT_MAX);
  const bodyOf = (req) => (req.body && typeof req.body === "object" ? req.body : {});

  app.get("/api/me/favorites", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    res.json({ items: favoriteItems(user, req) });
  });

  app.post("/api/me/favorites", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const p = parseRef(bodyOf(req).kind, bodyOf(req).ref);
    if (!p.ok) return res.status(400).json({ error: p.error });
    // Ein Stern auf ein Ticket, das die Person nicht öffnen darf, ist wie ein unbekanntes: 404.
    if (!resolveItems(store, [p], ctxOf(req)).length) return res.status(404).json({ error: "Ticket nicht gefunden." });
    // Das Limit zählt, was die Person sieht (und entfernen kann), nicht jede gespeicherte Zeile.
    const visible = favoriteItems(user, req);
    if (!visible.some((i) => i.ref === p.ref) && visible.length >= FAVORITES_MAX) return res.status(409).json({ error: `Höchstens ${FAVORITES_MAX} Favoriten — erst einen entfernen.` });
    // Die Tabelle bleibt klein: wuchern unsichtbare Zeilen (Papierkorb, entzogenes Recht), räumt der nächste Stern sie auf.
    if (store.favoriteState(user, p.kind, p.ref).count >= FAVORITES_STORE_MAX) {
      const keep = new Set(visible.map((i) => i.ref));
      for (const row of store.listFavorites(user)) if (!keep.has(row.ref)) store.removeFavorite(user, row.kind, row.ref);
    }
    store.addFavorite(user, p.kind, p.ref);
    res.json({ ok: true, items: favoriteItems(user, req) });
  });

  app.delete("/api/me/favorites/:kind/:ref", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const p = parseRef(req.params.kind, req.params.ref);
    if (!p.ok) return res.status(400).json({ error: p.error });
    store.removeFavorite(user, p.kind, p.ref);
    res.json({ ok: true, items: favoriteItems(user, req) });
  });

  app.get("/api/me/recent", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    res.json({ items: recentItems(user, req) });
  });

  app.post("/api/me/recent", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const p = parseRef(bodyOf(req).kind, bodyOf(req).ref);
    if (!p.ok) return res.status(400).json({ error: p.error });
    const found = resolveItems(store, [p], ctxOf(req));
    if (found.length) store.touchRecent(user, p.kind, p.ref);
    res.json({ ok: true, recorded: found.length > 0, items: recentItems(user, req) });
  });

  app.get("/api/me/prefs/:key", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    if (!PREF_KEYS.has(req.params.key)) return res.status(404).json({ error: "Unbekannte Einstellung." });
    res.json({ key: req.params.key, value: store.getPref(user, req.params.key) });
  });

  app.put("/api/me/prefs/:key", (req, res) => {
    const user = requireUser(req, res);
    if (!user) return;
    const v = validatePref(req.params.key, bodyOf(req).value);
    if (!v.ok) return res.status(v.error === "Unbekannte Einstellung." ? 404 : 400).json({ error: v.error });
    store.setPref(user, req.params.key, v.value);
    res.json({ ok: true, key: req.params.key, value: v.value });
  });
}

// Die Tabellen (Migration 46).
function migrate46(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_favorites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_key TEXT NOT NULL CHECK (user_key <> ''),
      kind TEXT NOT NULL CHECK (kind IN ('ticket')),
      ref TEXT NOT NULL CHECK (ref <> ''),
      created_at INTEGER NOT NULL,
      UNIQUE (user_key, kind, ref)
    );
    CREATE INDEX IF NOT EXISTS idx_user_favorites_user ON user_favorites(user_key, created_at);
    CREATE TABLE IF NOT EXISTS user_recent (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_key TEXT NOT NULL CHECK (user_key <> ''),
      kind TEXT NOT NULL CHECK (kind IN ('ticket')),
      ref TEXT NOT NULL CHECK (ref <> ''),
      visited_at INTEGER NOT NULL,
      UNIQUE (user_key, kind, ref)
    );
    CREATE INDEX IF NOT EXISTS idx_user_recent_user ON user_recent(user_key, visited_at DESC);
    CREATE TABLE IF NOT EXISTS user_prefs (
      user_key TEXT NOT NULL CHECK (user_key <> ''),
      key TEXT NOT NULL CHECK (key <> '' AND length(key) <= 60),
      value TEXT NOT NULL CHECK (length(value) <= 8192),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_key, key)
    );
  `);
}

module.exports = {
  register, migrate46, userKeyOf, parseRef, validatePref, resolveItems, sortFavorites, createStore,
  KINDS, PREF_KEYS, RECENT_MAX, RECENT_STORE_MAX, FAVORITES_MAX, FAVORITES_STORE_MAX, PREF_MAX_BYTES,
};
