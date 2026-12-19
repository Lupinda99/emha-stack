// Rechte in tickets aus den Rollen der Einstellungen (Nutzerwunsch 2026-09-25). Katalog und
// Abfrage: lib/stack-perms.js (Kopie aus settings/client/). Admins dürfen immer alles.
//
// Statt jede Route einzeln zu bestücken, steht hier EINE Tabelle Methode + Pfad → Recht; die
// Middleware davor gilt damit auch für die Routen aus lib/*.js. Was hier nicht steht (Beobachten,
// eigene Ansichten, Benachrichtigungen, Lesen), braucht kein eigenes Recht.
"use strict";

const PERMS = require("@emha/stack-core/stack-perms");

// Rechte dieser App, die der zentrale Katalog (packages/stack-core/stack-perms.js) noch nicht kennt
// (Design-Welle 5: „Tickets löschen“, nicht im Standard). Admins bekommen sie trotzdem — sonst sperrte
// ein noch fehlender Katalogeintrag auch die Admins aus. Steht der Schlüssel im Katalog, ist diese
// Liste wirkungslos (Menge) und kann weg.
const LOCAL_ADMIN_KEYS = [["tickets.loeschen", "Tickets löschen (Papierkorb)"]];
const LABELS = new Map([...LOCAL_ADMIN_KEYS, ...PERMS.CATALOG.flatMap((a) => a.groups.flatMap((g) => g.perms.map((p) => [p.key, p.label])))]);
const ADMIN_KEYS = [...new Set([...PERMS.ALL_KEYS, ...LOCAL_ADMIN_KEYS.map(([k]) => k)])];
const WRITE = /^(POST|PUT|PATCH|DELETE)$/;

// Reihenfolge zählt: die erste passende Zeile entscheidet.
const RULES = [
  // Angebote (Welle 4): Lesen mit „Angebote ansehen"; alles, was ein Angebot ändert, versendet oder
  // als PDF herausgibt, zusätzlich mit „Preise sehen" (ein Angebot besteht aus Beträgen).
  [/^GET$/, /^\/api\/quotes\/\d+\/mail-preview$/, ["angebote.versenden", "preise.sehen"]],
  [/^GET$/, /^\/api\/quotes\/\d+\/pdf$/, ["angebote.sehen", "preise.sehen"]],
  [/^GET$/, /^\/api\/quotes(\/|$)/, "angebote.sehen"],
  [/^POST$/, /^\/api\/quotes\/\d+\/send$/, ["angebote.versenden", "preise.sehen"]],
  [WRITE, /^\/api\/quotes(\/|$)/, ["angebote.bearbeiten", "preise.sehen"]],
  // Abrechnungsläufe (Tiefe-Audit A3, Paket 1): alles nur mit „Abrechnungsläufe" und „Preise
  // sehen" (ein Lauf besteht aus Beträgen); das Storno zusätzlich mit eigenem Recht.
  [/^POST$/, /^\/api\/billing\/runs\/\d+\/cancel$/, ["abrechnung.laeufe", "abrechnung.storno", "preise.sehen"]],
  // Export eines Laufs (PDF/CSV/DATEV) gibt Beträge nach außen — wie der Monatsbericht zusätzlich
  // mit „Exportieren" (Re-Audit R2, Bug 14).
  [/^GET$/, /^\/api\/billing\/runs\/\d+\/export$/, ["abrechnung.laeufe", "abrechnung.export", "preise.sehen"]],
  [/./, /^\/api\/billing(\/|$)/, ["abrechnung.laeufe", "preise.sehen"]],
  [WRITE, /^\/api\/(teams|categories|tags|templates|activity-types)(\/|$)/, "stammdaten.verwalten"],
  // Artikelstamm: Lesen für alle (Auswahl in Angebot und Material, Preise fallen ohne „Preise sehen"
  // heraus); Anlegen, Ändern und Deaktivieren sind Stammdaten mit Preisen.
  [WRITE, /^\/api\/articles(\/|$)/, ["stammdaten.verwalten", "preise.sehen"]],
  [/./, /^\/api\/settings(\/|$)/, "einstellungen.verwalten"],
  // Die Kundenrouten von tickets ändern über sync.rename/remove den zentralen Kundenstamm — dafür
  // braucht es zusätzlich das passende Recht im Kundenstamm (Review 2026-09-25).
  [/^DELETE$/, /^\/api\/customers\/\d+$/, ["kunden.deaktivieren", "customers.deaktivieren"]],
  [/^PUT$/, /^\/api\/customers\/\d+$/, ["kunden.verwalten", "customers.bearbeiten"]],
  [/^POST$/, /^\/api\/customers$/, ["kunden.verwalten", "customers.anlegen"]],
  [/^POST$/, /^\/api\/customers\/\d+\/form-token$/, "kunden.verwalten"],
  [/^DELETE$/, /^\/api\/contracts\/\d+$/, "vertraege.loeschen"],
  [/^(POST|PUT)$/, /^\/api\/contracts(\/\d+)?$/, "vertraege.verwalten"],
  [/^POST$/, /^\/api\/contracts\/\d+\/unit-count$/, "vertraege.verwalten"],
  [WRITE, /^\/api\/recurring(\/|$)/, "wartungsplaene.verwalten"],
  [WRITE, /^\/api\/automations(\/|$)/, "automatisierungen.verwalten"],
  // Monatsbericht fürs Kundenportal freigeben/zurücknehmen (Tiefe-Runde portal-inhalte): gibt ein
  // PDF mit Beträgen nach außen -- dieselben Rechte wie ein PDF-Export.
  [WRITE, /^\/api\/reports\/monatsbericht\/portal$/, ["abrechnung.sehen", "abrechnung.export", "preise.sehen"]],
  [/^GET$/, /^\/api\/reports\//, "abrechnung.sehen"],
  // Zufriedenheit (P16 csat): die Auswertung braucht dasselbe Recht wie die Berichte.
  [/^GET$/, /^\/api\/csat\//, "abrechnung.sehen"],
  // Wiederkehrende Störungen (Paket D2): die Übersicht (Liste aller Muster) gehört zur Auswertung;
  // einzelne Muster, Wissenssuche und der Marker in der Ticketakte bleiben ohne Recht lesbar.
  [/^GET$/, /^\/api\/recurrences$/, "abrechnung.sehen"],
  // Projekte light (Welle 4): Lesen mit „Projekte sehen“, Schreiben mit „Projekte bearbeiten“
  // (Aufgaben inklusive). Die Zuordnung eines Tickets prüft server.js zusätzlich im PATCH.
  [WRITE, /^\/api\/(projects(\/\d+(\/tasks)?)?|project-tasks\/\d+)$/, "projekte.bearbeiten"],
  [/^GET$/, /^\/api\/projects(\/|$)/, "projekte.sehen"],
  // Papierkorb (Design-Welle 5): Löschen, Wiederherstellen, endgültig Löschen und die Liste nur mit
  // „Tickets löschen“ — nicht im Standard, also nur Admins, bis ein Admin es einer Rolle gibt.
  [/^DELETE$/, /^\/api\/tickets\/\d+$/, "tickets.loeschen"],
  [/^POST$/, /^\/api\/tickets\/\d+\/(restore|purge)$/, "tickets.loeschen"],
  [/^GET$/, /^\/api\/ticket-trash$/, "tickets.loeschen"],
  [/^POST$/, /^\/api\/tickets\/bulk$/, "tickets.massenaktionen"],
  [/^POST$/, /^\/api\/ortung\/visits\/\d+\/book$/, "zeiten.erfassen"],
  [/^POST$/, /^\/api\/tickets$/, "tickets.anlegen"],
  [/^POST$/, /^\/api\/tickets\/\d+\/merge$/, "tickets.zusammenfuehren"],
  [/^POST$/, /^\/api\/tickets\/\d+\/comments$/, "tickets.kommentieren"],
  [WRITE, /^\/api\/(tickets\/\d+\/time(\/\d+)?|tickets\/\d+\/calls\/\d+\/book|tickets\/\d+\/timer\/start|timer\/stop|time-entries\/\d+)$/, "zeiten.erfassen"],
  [WRITE, /^\/api\/(tickets\/\d+\/materials|materials\/\d+)$/, "material.erfassen"],
  [WRITE, /^\/api\/(tickets\/\d+\/appointments|appointments\/\d+)$/, "tickets.planen"],
  [/^DELETE$/, /^\/api\/protocols\/\d+$/, "tickets.protokolle-loeschen"],
  [/^(PUT|PATCH)$/, /^\/api\/tickets\/\d+$/, "tickets.bearbeiten"],
  // „Als Wissensartikel übernehmen" legt einen Eintrag in know an — dafür auch das know-Recht
  // (Audit C14). Vorschau und „Nicht nötig" bleiben reine Ticketbearbeitung (Regel darunter).
  [/^POST$/, /^\/api\/tickets\/\d+\/know-entry$/, ["tickets.bearbeiten", "know.schreiben"]],
  [WRITE, /^\/api\/(tickets\/\d+\/(tags|links|complaint|device|checklist|attachments|know-entry|runbook-start|protocols|ai-suggestion)(\/.*)?|checklist\/\d+)$/, "tickets.bearbeiten"],
  // Wiederkehrende Störungen (Paket D2): ein Problem-Ticket anlegen ist Bearbeiten UND Anlegen;
  // Hinzufügen, Ignorieren und Einhängen (Eltern/Kind) sind Bearbeiten.
  [/^POST$/, /^\/api\/recurrences\/\d+\/problem$/, ["tickets.bearbeiten", "tickets.anlegen"]],
  [WRITE, /^\/api\/(recurrences\/\d+\/(attach|dismiss)|tickets\/\d+\/parent)$/, "tickets.bearbeiten"],
];

// Express vergleicht Pfade ohne Groß-/Kleinschreibung und ignoriert einen Schrägstrich am Ende —
// die Tabelle muss denselben Pfad sehen, sonst ginge DELETE /api/contracts/5/ an ihr vorbei
// (Review 2026-09-25).
function normPath(p) {
  return String(p || "").toLowerCase().replace(/\/+$/, "") || "/";
}

// Liefert die nötigen Rechte als Liste (leer = keins).
function ruleFor(method, path) {
  const p = normPath(path);
  for (const [m, re, key] of RULES) if (m.test(method) && re.test(p)) return Array.isArray(key) ? key : [key];
  return [];
}

// Exporte mit Beträgen (PDF, CSV, ZIP der Monatsberichte) brauchen zusätzlich den Export und die
// Preise — ein PDF lässt sich nicht teilweise schwärzen.
function exportNeeds(path, query) {
  path = normPath(path);
  if (!path.startsWith("/api/reports/")) return [];
  const isExport = path.endsWith(".zip") || (query && query.format);
  return isExport ? ["abrechnung.export", "preise.sehen"] : [];
}

// `locked`: die Einstellungen waren nicht erreichbar (lib/stack-perms.js, fail-closed) -- ein
// vorübergehender Zustand, kein fehlendes Recht, deshalb 503 mit Klartext statt 403.
function deny(res, key, locked = false) {
  if (locked) return res.status(503).json({ error: "Die Rechteverwaltung (Einstellungen) ist gerade nicht erreichbar. Ändern ist vorübergehend gesperrt, bitte gleich noch einmal versuchen.", permission: key });
  return res.status(403).json({ error: `Dafür fehlt das Recht „${LABELS.get(key) || key}“.`, permission: key });
}

// Alles mit Geld in den JSON-Antworten; ohne „Preise sehen" fällt es heraus.
const PRICE_KEYS = new Set([
  "hourlyRate", "unitPriceCents", "totalCents", "materialsTotalCents", "materialCents", "amount", "amountInMonth", "amountInRange", "positionAmount",
  // Vertragsmodell in Cent und Abrechnungsläufe (Tiefe-Audit A3, Pakete 1 und 3).
  "hourlyRateCents", "periodFeeCents", "overageRateCents", "rateCents", "amountCents", "amountInRangeCents", "amountInMonthCents",
  "netCents", "feeCents", "overageCents", "timeCents", "fees", "overage",
  // Pauschalen je Gerät/Benutzer (Welle 3): Vertragskonfiguration mit Preisen und Summe im Monat.
  "unitPricing", "unitCents",
  // Projektbudget in Cent und der daraus verbrauchte Betrag (Welle 4, Projekte light).
  "budgetCents", "usedCents",
  // Angebote (Welle 4): Summen, Steuer, Rabatt und Zeilenbeträge.
  "grossCents", "taxCents", "taxLines", "lineNetCents", "lineGrossCents", "discountCents", "discountBp", "optionalNetCents",
]);
function stripPrices(value) {
  if (Array.isArray(value)) return value.map(stripPrices);
  if (value && typeof value === "object" && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (!PRICE_KEYS.has(k)) out[k] = stripPrices(v);
    return out;
  }
  return value;
}

// Setzt req.perms (Set) und prüft Tabelle, Exporte und Preise. authUser(req) muss { username,
// isAdmin } liefern.
function permissionMiddleware(authUser) {
  return async (req, res, next) => {
    const p = normPath(req.path);
    if (!p.startsWith("/api/") || p.startsWith("/api/internal/") || p.startsWith("/api/public/")) return next();
    try {
      const u = authUser(req);
      // Mit Authentik-Uid (Kundenkreis: ein neu angelegtes Konto mit altem Namen erbt nichts).
      const answer = u.isAdmin ? null : await PERMS.permissionsFor(u.username, PERMS.uidOf(req));
      // Dieselbe Antwort nutzt der Kundenkreis (stack-scope liest req.permAnswer).
      if (answer) req.permAnswer = answer;
      req.perms = answer ? answer.permissions : new Set(ADMIN_KEYS);
      const locked = PERMS.isLocked(answer);
      for (const key of ruleFor(req.method, p)) if (!req.perms.has(key)) return deny(res, key, locked);
      for (const need of exportNeeds(p, req.query)) if (!req.perms.has(need)) return deny(res, need, locked);
      if (!req.perms.has("preise.sehen")) {
        const json = res.json.bind(res);
        res.json = (body) => json(stripPrices(body));
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

// Sichtbarkeit ohne „Alle Tickets sehen": zugewiesen, selbst angelegt, oder — mit dem Recht dazu —
// noch niemandem zugewiesen. Liefert eine SQL-Bedingung für den Alias `t`, oder null (alles sichtbar).
function visibilityCondition(req, username) {
  const perms = req.perms;
  if (!perms || perms.has("tickets.alle-sehen")) return null;
  const parts = ["t.assignee = ?", "t.created_by = ?"];
  const values = [username, username];
  if (perms.has("tickets.offene-pool-sehen")) parts.push("(t.assignee IS NULL OR t.assignee = '')");
  return { sql: `(${parts.join(" OR ")})`, values };
}
// Dieselbe Bedingung als fertiger SQL-Text (für Abfragen ohne Parameterliste wie die Übersicht);
// der Benutzername wird als SQL-Zeichenkette maskiert.
function visibilitySqlInline(req, username) {
  const v = visibilityCondition(req, username);
  if (!v) return "";
  const lit = (x) => `'${String(x).replace(/'/g, "''")}'`;
  let i = 0;
  return ` AND ${v.sql.replace(/\?/g, () => lit(v.values[i++]))}`;
}
// Routen, die ein Kind-Objekt über dessen eigene ID ansprechen (Anhang, Protokoll, Termin …): die
// Sichtbarkeit hängt am Ticket dahinter (Review 2026-09-25 — sonst ließen sich z. B. Anhänge und
// unterschriebene Protokolle fremder Tickets über fortlaufende IDs abrufen).
const CHILD_LOOKUPS = [
  [/^\/api\/attachments\/(\d+)(\/|$)/, "SELECT ticket_id FROM attachments WHERE id = ?"],
  [/^\/api\/protocols\/(\d+)(\/|$)/, "SELECT ticket_id FROM ticket_protocols WHERE id = ?"],
  [/^\/api\/appointments\/(\d+)(\/|$)/, "SELECT ticket_id FROM ticket_appointments WHERE id = ?"],
  [/^\/api\/checklist\/(\d+)(\/|$)/, "SELECT ticket_id FROM ticket_checklist WHERE id = ?"],
  [/^\/api\/time-entries\/(\d+)(\/|$)/, "SELECT ticket_id FROM time_entries WHERE id = ?"],
  [/^\/api\/materials\/(\d+)(\/|$)/, "SELECT ticket_id FROM ticket_materials WHERE id = ?"],
];
// Ticket-ID hinter einem Pfad (Ticket selbst oder Kind-Objekt), sonst null.
function ticketIdForPath(db, path) {
  const p = normPath(path);
  const own = /^\/api\/tickets\/(\d+)(\/|$)/.exec(p);
  if (own) return Number(own[1]);
  for (const [re, sql] of CHILD_LOOKUPS) {
    const m = re.exec(p);
    if (m) {
      const row = db.prepare(sql).get(Number(m[1]));
      return row ? row.ticket_id : null;
    }
  }
  return null;
}
// Kundenkreis (Spec 2026-12-07, 4.2): „Pfad → Kunde". Je Objektart die Abfrage der LOKALEN
// Kunden-ID; Kind-Objekte gehen über ihr Ticket, Projektaufgaben über ihr Projekt. Ungültige oder
// unbekannte IDs → null (der Riegel antwortet dann wie bei einem fremden Kunden: 404).
const CUSTOMER_LOOKUPS = {
  ticket: "SELECT customer_id AS c FROM tickets /* mit Papierkorb: Pfad → Kunde, Papierkorb prüft server.js danach */ WHERE id = ?",
  attachment: "SELECT t.customer_id AS c FROM attachments x JOIN tickets t /* mit Papierkorb: Pfad → Kunde, Papierkorb prüft server.js danach */ ON t.id = x.ticket_id WHERE x.id = ?",
  protocol: "SELECT t.customer_id AS c FROM ticket_protocols x JOIN tickets t /* mit Papierkorb: Pfad → Kunde, Papierkorb prüft server.js danach */ ON t.id = x.ticket_id WHERE x.id = ?",
  appointment: "SELECT t.customer_id AS c FROM ticket_appointments x JOIN tickets t /* mit Papierkorb: Pfad → Kunde, Papierkorb prüft server.js danach */ ON t.id = x.ticket_id WHERE x.id = ?",
  checklist: "SELECT t.customer_id AS c FROM ticket_checklist x JOIN tickets t /* mit Papierkorb: Pfad → Kunde, Papierkorb prüft server.js danach */ ON t.id = x.ticket_id WHERE x.id = ?",
  // Zeit und Material tragen einen eigenen (Abrechnungs-)Kunden; wird das Ticket ohne Mitnahme zu
  // einem anderen Kunden verschoben, gehören sie zu zwei Kunden. Dann gilt der Eintrag für Beschränkte
  // als unbekannt (NULL → 404), damit weder Nummer/Titel des fremden Tickets noch ein Verlaufseintrag
  // dort erreichbar sind (Review Welle 1 Nr. 2).
  time: "SELECT CASE WHEN x.customer_id = t.customer_id THEN t.customer_id END AS c FROM time_entries x JOIN tickets t /* mit Papierkorb: Pfad → Kunde, Papierkorb prüft server.js danach */ ON t.id = x.ticket_id WHERE x.id = ?",
  material: "SELECT CASE WHEN x.customer_id = t.customer_id THEN t.customer_id END AS c FROM ticket_materials x JOIN tickets t /* mit Papierkorb: Pfad → Kunde, Papierkorb prüft server.js danach */ ON t.id = x.ticket_id WHERE x.id = ?",
  contract: "SELECT customer_id AS c FROM contracts WHERE id = ?",
  project: "SELECT customer_id AS c FROM projects WHERE id = ?",
  projectTask: "SELECT p.customer_id AS c FROM project_tasks x JOIN projects p ON p.id = x.project_id WHERE x.id = ?",
  quote: "SELECT customer_ref AS c FROM quotes WHERE id = ?",
  billingRun: "SELECT customer_ref AS c FROM billing_runs WHERE id = ?",
  recurring: "SELECT customer_id AS c FROM recurring_tickets WHERE id = ?",
  recurrence: "SELECT customer_id AS c FROM ticket_recurrences WHERE id = ?",
  visit: "SELECT customer_id AS c FROM ortung_visits WHERE id = ?",
};
const statementCache = new WeakMap();
function customerFor(db, kind, id) {
  if (kind === "central") {
    const ref = String(id == null ? "" : id).trim();
    if (!ref) return null;
    const row = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(ref);
    return row ? row.id : null;
  }
  const sql = CUSTOMER_LOOKUPS[kind];
  if (!sql) throw new TypeError(`customerFor: unbekannte Objektart ${kind}`);
  if (!/^[1-9][0-9]{0,15}$/.test(String(id))) return null;
  let cache = statementCache.get(db);
  if (!cache) statementCache.set(db, (cache = new Map()));
  if (!cache.has(kind)) cache.set(kind, db.prepare(sql));
  const row = cache.get(kind).get(Number(id));
  return row && row.c != null ? row.c : null;
}
// Kunde hinter einem Pfad (Ticket, Kind-Objekt, Vertrag, Projekt, Angebot, Lauf, Wiederkehrendes,
// Muster, Besuch); undefined = der Pfad trägt kein Objekt mit Kunden, null = Objekt unbekannt.
const PATH_KINDS = [
  [/^\/api\/tickets\/(\d+)(\/|$)/, "ticket"],
  [/^\/api\/attachments\/(\d+)(\/|$)/, "attachment"],
  [/^\/api\/protocols\/(\d+)(\/|$)/, "protocol"],
  [/^\/api\/appointments\/(\d+)(\/|$)/, "appointment"],
  [/^\/api\/checklist\/(\d+)(\/|$)/, "checklist"],
  [/^\/api\/time-entries\/(\d+)(\/|$)/, "time"],
  [/^\/api\/materials\/(\d+)(\/|$)/, "material"],
  [/^\/api\/contracts\/(\d+)(\/|$)/, "contract"],
  [/^\/api\/projects\/(\d+)(\/|$)/, "project"],
  [/^\/api\/project-tasks\/(\d+)(\/|$)/, "projectTask"],
  [/^\/api\/quotes\/(\d+)(\/|$)/, "quote"],
  [/^\/api\/billing\/runs\/(\d+)(\/|$)/, "billingRun"],
  [/^\/api\/recurring\/(\d+)(\/|$)/, "recurring"],
  [/^\/api\/recurrences\/(\d+)(\/|$)/, "recurrence"],
  [/^\/api\/ortung\/visits\/(\d+)(\/|$)/, "visit"],
  [/^\/api\/customers\/(\d+)(\/|$)/, null],
];
function customerIdForPath(db, path) {
  const p = normPath(path);
  for (const [re, kind] of PATH_KINDS) {
    const m = re.exec(p);
    if (!m) continue;
    if (kind === null) return db.prepare("SELECT id FROM customers WHERE id = ?").get(Number(m[1]))?.id ?? null;
    return customerFor(db, kind, m[1]);
  }
  return undefined;
}

function ticketVisible(req, row, username) {
  const perms = req.perms;
  if (!perms || perms.has("tickets.alle-sehen")) return true;
  if (!row) return false;
  if (row.assignee === username || row.created_by === username) return true;
  return perms.has("tickets.offene-pool-sehen") && !row.assignee;
}

module.exports = { permissionMiddleware, deny, visibilityCondition, visibilitySqlInline, ticketVisible, ticketIdForPath, customerFor, customerIdForPath, CUSTOMER_LOOKUPS, ruleFor, normPath, stripPrices, LABELS, PERMS };
