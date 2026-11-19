// Interne Endpunkte für das Kundenportal (App `portal`), Spec
// docs/superpowers/specs/2026-09-24-kundenportal-design.md §1.2, Schritt 1+2 (nur lesend) und
// Schritt 3 (Schreiben: neues Ticket, Antworten, Anhänge).
//
// Eigenes Geheimnis PORTAL_API_SECRET, geprüft in dieser Datei — nicht INTERNAL_SECRET (das
// App-Gate hinter Caddy) und nicht CUSTOMERS_INTERNAL_SECRET (die übrige interne API). Immer 404
// bei jeder Form von "nicht berechtigt", nie 403/400: ein falscher Aufrufer soll sich wie vor
// einem unbekannten Pfad fühlen.
//
// Mandantengrenze: JEDE Abfrage filtert in SQL auf `customer_id = <lokale Id zu X-Portal-Customer>`
// UND (VIS.isActiveCustomerId, schon beim Auflösen der Kontext-Header geprüft). "own" filtert
// zusätzlich auf `contact_central_id`. Herausgegeben werden ausschließlich die Felder, die diese
// Datei explizit in ticketOut()/messageOut() zusammenstellt — nie eine ganze Zeile.
//
// Review 2026-09-24, Befund 2: die Identität des Kontakts kommt NICHT mehr als Klartext-Header
// (X-Portal-Customer/-Contact/-Scope), sondern als EIN HMAC-signierter Kontext (X-Portal-Context),
// den customers beim Live-Check ausstellt (PORTAL_CONTEXT_SECRET, das nur customers und tickets
// kennen — das Portal selbst nie). Befund 1 ("Stichtag"): der Kontext trägt außerdem
// `portalEnabledAt` — Tickets vor diesem Zeitpunkt sind im Portal nur sichtbar, wenn ein Techniker
// sie einzeln freigegeben hat (tickets.portal_visible).
//
// Schritt 3 (Schreiben): der Kunde aus dem Rumpf wird NIE übernommen — jede Schreibaktion nutzt
// ausschließlich ctx.localCustomerId/ctx.contactId aus dem signierten Kontext. Ein neues Ticket
// trägt `source='portal'` und `contact_central_id = ctx.contactId`; eine Antwort ist nie `internal`
// und läuft über dieselbe Kundenantwort-Regel wie Mail und Statuslink (server.js onCustomerReply). Ein Kommentar
// aus dem Portal bekommt `origin='portal'`, damit senderLabel() ihn nie mit einer
// Mitarbeiterantwort verwechselt (Autor ist der lesbare Kontaktname, kein "@", kein "melder" —
// ohne diese Markierung griffe die alte Heuristik "kein @, nicht 'melder' ⇒ Mitarbeiter").
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");
const REPORT_FILES = require("./report-files");
const express = require("express");
const fs = require("fs");
const multer = require("multer");
const VIS = require("./visibility");
const A = require("./attachments");
const V = require("./validate");
const N = require("./notify");
const portalContext = require("@emha/stack-core/portal-context");
const { STATUS_WORDS, PRIORITY_WORDS } = require("./console");
const CSAT = require("./csat");

const PAGE_SIZE = 50;
const NUMBER_FILTER_MAX = 10;
const DOMAIN = process.env.DOMAIN || "localhost";
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `https://tickets.${DOMAIN}`;
function ticketUrl(ticket) {
  return `${PUBLIC_BASE_URL}/#/tickets/${ticket.id}`;
}

function ticketLabel(number) {
  return `T-${number}`;
}

// RFC 5987 für Content-Disposition — ein Dateiname mit Umlaut oder Anführungszeichen darf den
// Header nicht sprengen. Review 2026-09-24, Befund 9: der ASCII-Rückfall (`filename="…"`, für
// Clients ohne `filename*=`-Unterstützung) darf nur druckbares US-ASCII enthalten — ein Byte
// außerhalb von \x20-\x7e (z. B. ein Umlaut) landete vorher UNVERÄNDERT im Header-Wert. `filename*=`
// bleibt unverändert die vollständige UTF-8-Fassung.
function contentDisposition(filename) {
  const raw = String(filename || "datei");
  const safe = raw.replace(/["\r\n]/g, "_").replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(raw);
  return `attachment; filename="${safe}"; filename*=UTF-8''${encoded}`;
}

// Wie server.js decodeFilename(): busboy liefert den Namen als Latin-1-Bytefolge, moderne Browser
// schicken UTF-8 darin — nur umdeuten, wenn Bytes > 0x7F drin sind und etwas Gültiges herauskommt.
function decodeFilename(name) {
  const s = String(name || "");
  if (!/[-ÿ]/.test(s)) return s;
  const decoded = Buffer.from(s, "latin1").toString("utf8");
  return decoded.includes("�") ? s : decoded;
}

function registerPortalRoutes(
  app,
  {
    db,
    attachmentsDir,
    userDisplayNames,
    brandName,
    contextSecret = process.env.PORTAL_CONTEXT_SECRET || "",
    createTicket,
    addEvent,
    announceNewTicket,
    storeBuffer,
    portalCategories,
    onCustomerReply,
    customerContacts = () => [],
    // Tiefe-Runde portal-inhalte: Statuswechsel über den zentralen setStatus() (SLA-Pause, Ereignis,
    // ticket.closed) und Hinweis an Zuständige/Beobachter -- beides aus server.js hereingereicht.
    setStatus = null,
    notifyStaff = () => {},
    // Welle 4: Angebote im Portal (lib/quotes-routes.js portalExtension) hängen sich hier in den Router.
    extend = null,
    // P16 csat: wird in der Transaktion der Bewertung aufgerufen (Ereignis ticket.csat_answered).
    onRated = () => {},
  }
) {
  const PORTAL_API_SECRET = process.env.PORTAL_API_SECRET || "";
  const router = express.Router();

  // Seit Paket service-auth: Dienst-Token von portal, im Übergang PORTAL_API_SECRET.
  function authOk(req) {
    return serviceAuth.authenticateService(req, { app: "tickets", allow: ["portal"], legacy: PORTAL_API_SECRET }).ok;
  }

  // Kontext aus dem signierten X-Portal-Context-Header (server-zu-server, das Portal reicht ihn nur
  // unverändert durch, siehe portal/lib/tickets-client.js). Ohne gültigen, AKTIVEN Kunden zur
  // signierten customerCentralId gibt es nie einen Kontext, unabhängig vom Geheimnis — ein Ticket
  // eines Papierkorb-/inaktiven Kunden ist für das Portal so, als gäbe es die central_id nicht.
  function portalCtx(req) {
    if (!contextSecret) return null;
    const token = req.header("X-Portal-Context");
    const payload = portalContext.verify(token, contextSecret);
    if (!payload) return null;
    const customer = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(payload.customerCentralId);
    if (!customer || !VIS.isActiveCustomerId(db, customer.id)) return null;
    return {
      localCustomerId: customer.id, contactId: payload.contactCentralId, scope: payload.scope,
      portalEnabledAt: payload.portalEnabledAt, name: payload.name || null, email: payload.email || null,
    };
  }

  router.use((req, res, next) => {
    if (!authOk(req)) return res.status(404).end();
    res.set("Cache-Control", "no-store");
    next();
  });

  // Alarm- und RMM-Regel-Tickets (source 'monitoring', W0-6): der Kunde soll keinen rohen Alarmtext
  // ("C: unter 10 % frei — SRV-FILE01 …", Quelle, Schwere) lesen, sondern einen verständlichen Satz
  // in Sie-Form. Hat ein Techniker Titel oder Beschreibung von Hand geändert (Verlauf
  // "ticket_changed"), gilt sein Text unverändert.
  function alarmView(row) {
    if (row.source !== "monitoring") return null;
    const edited = new Set();
    for (const e of db.prepare("SELECT payload FROM ticket_events WHERE ticket_id = ? AND kind = 'ticket_changed'").all(row.id)) {
      try { Object.keys((JSON.parse(e.payload).felder) || {}).forEach((k) => edited.add(k)); } catch { /* defekter Payload: ignorieren */ }
    }
    let device = "";
    try { device = String((JSON.parse(row.device_ref_json || "null") || {}).name || "").trim().slice(0, 100); } catch { /* ohne Gerät */ }
    const done = DONE.has(row.status);
    const at = device ? ` an „${device}“` : "";
    return {
      title: edited.has("titel") ? row.title : `Hinweis unserer IT-Überwachung${device ? `: ${device}` : ""}`,
      description: edited.has("beschreibung") ? row.description
        : done ? `Unsere Überwachung hatte eine Auffälligkeit${at} gemeldet. Wir haben sie bearbeitet.`
          : `Unsere Überwachung hat eine Auffälligkeit${at} festgestellt. Wir prüfen sie und melden uns bei Ihnen, sobald sie behoben ist. Sie müssen nichts unternehmen.`,
      reporterName: "IT-Überwachung",
      category: "Überwachung",
    };
  }

  function ticketOut(row, ctx) {
    const alarm = alarmView(row);
    return {
      ref: row.portal_ref,
      label: ticketLabel(row.number),
      title: alarm ? alarm.title : row.title,
      status: row.status,
      statusWord: STATUS_WORDS[row.status] || row.status,
      priorityWord: PRIORITY_WORDS[row.priority] || row.priority,
      category: alarm ? alarm.category : row.category,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      reporterName: alarm ? alarm.reporterName : row.reporter_name,
      mine: !!row.contact_central_id && row.contact_central_id === ctx.contactId,
    };
  }

  // Absender einer öffentlichen Nachricht aus Sicht des Kontakts, der gerade liest. Nie eine
  // E-Mail-Adresse und nie einen Mitarbeiter-Benutzernamen ausliefern.
  //
  // Tiefe-Audit A4 (portal, Befund 2): "Sie" nur für den LESENDEN Kontakt selbst -- vorher sah A
  // bei einer Antwort seines Kollegen B "Sie" und B As Namen, und Mailantworten Dritter (CC,
  // Lieferant) erschienen unter dem Namen des Melders. Jetzt je Nachricht:
  //   - Portal-Antwort (origin 'portal', Migration 17/18): "Sie", wenn origin_contact_id der Lesende
  //     ist, sonst der gespeicherte Autorname (Kontaktname des Kollegen).
  //   - Mitarbeiter: der Firmenname.
  //   - Statuslink ('melder') bzw. Mail von der Melderadresse: der Melder -- "Sie", wenn der
  //     Lesende der Melder ist, sonst sein Name.
  //   - Mail von einer anderen Adresse: der Name des passenden Kontakts dieses Kunden ("Sie", wenn
  //     es der Lesende ist), sonst "Weitere Person".
  function senderLabel(c, ticket, ctx, staffNames, contacts) {
    const author = c.author;
    const a = String(author || "").trim().toLowerCase();
    const me = String(ctx.email || "").trim().toLowerCase();
    if (c.origin === "mail_unverified") return "Absender nicht bestätigt";
    if (c.origin === "portal") {
      if (c.origin_contact_id && String(c.origin_contact_id) === String(ctx.contactId)) return "Sie";
      return String(author || "").trim().slice(0, 200) || "Weitere Person";
    }
    if (staffNames.has(author) || (!a.includes("@") && a !== "melder")) return brandName;
    const reporter = String(ticket.reporter_email || "").trim().toLowerCase();
    if (a === "melder" || (reporter && a === reporter)) {
      const readerIsReporter = (ticket.contact_central_id && ticket.contact_central_id === ctx.contactId) || (me && reporter && me === reporter);
      if (readerIsReporter) return "Sie";
      return ticket.reporter_name || "Weitere Person";
    }
    if (me && a === me) return "Sie";
    const contact = contacts().find((k) => k && k.email && String(k.email).trim().toLowerCase() === a);
    if (contact) return String(contact.id) === String(ctx.contactId) ? "Sie" : (contact.name || "Weitere Person");
    return "Weitere Person";
  }

  // Review 2026-09-24, Befund 1 ("Stichtag"): EIN Fragment, das Liste und Detail identisch
  // anwenden, sonst könnten sie auseinanderlaufen. Sichtbar ist ein Ticket, wenn es NACH dem
  // Stichtag entstand ODER einzeln freigegeben wurde. `ctx.portalEnabledAt` kann null sein (Kontext
  // ohne Stichtag, sollte bei einem berechtigten Kontakt nicht vorkommen) — dann liefert der
  // Vergleich in SQLite NULL (nie wahr), also bleiben nur einzeln freigegebene Tickets sichtbar,
  // nie alle: fail closed, nicht fail open.
  //
  // Tiefe-Audit A4 (portal, Befund 1): "verborgen" (portal_hidden, Migration 19) schlägt beides --
  // weder Stichtag noch Einzelfreigabe öffnen ein verborgenes Ticket; Liste, Detail, Anhang und
  // Antwort sehen es alle nicht (404).
  const VISIBLE_SQL = "(COALESCE(t.portal_hidden, 0) = 0 AND (t.created_at >= ? OR t.portal_visible = 1))";
  // Status, aus denen der Kontakt einen Vorgang selbst schließen darf, und die „erledigten“, nach
  // denen er bewerten darf (Tiefe-Runde portal-inhalte).
  const CLOSABLE = new Set(["neu", "offen", "wartet_kunde"]);
  const DONE = new Set(["geloest", "geschlossen"]);

  // Tiefe-Runde portal-inhalte (A4 Paket 5, „Ticketliste mit Tiefe“): Reiter offen/erledigt/alle,
  // optional EIN Status daraus, Suche in Titel und Nummer, „nur meine“ (für all-Kontakte),
  // Sortierung nach letzter Änderung oder Anlage. Mandanten-/Sichtbarkeitsfilter bleiben
  // unverändert die ersten Bedingungen -- die neuen Filter können die Menge nur verkleinern.
  const STATE_STATUSES = {
    offen: ["neu", "offen", "wartet_kunde"],
    erledigt: ["geloest", "geschlossen"],
    alle: ["neu", "offen", "wartet_kunde", "geloest", "geschlossen"],
  };
  const SEARCH_MAX = 100;
  // LIKE-Platzhalter aus der Eingabe entschärfen (ESCAPE '\'), sonst fände "%" alles.
  function likePattern(text) {
    return `%${String(text).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  }

  router.get("/tickets", (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    const state = Object.prototype.hasOwnProperty.call(STATE_STATUSES, req.query.state) ? req.query.state : "offen";
    let statusIn = STATE_STATUSES[state];
    const status = String(req.query.status || "");
    if (status && statusIn.includes(status)) statusIn = [status];
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const number = String(req.query.number || "").replace(/\D/g, "").slice(0, NUMBER_FILTER_MAX);
    const search = String(req.query.q || "").trim().slice(0, SEARCH_MAX);

    const params = [ctx.localCustomerId, ...statusIn, ctx.portalEnabledAt];
    let sql = `SELECT t.* FROM tickets t WHERE t.customer_id = ? AND t.status IN (${statusIn.map(() => "?").join(",")}) AND ${VISIBLE_SQL}`;
    if (ctx.scope === "own" || req.query.mine === "1") {
      sql += " AND t.contact_central_id = ?";
      params.push(ctx.contactId);
    }
    if (number) {
      sql += " AND CAST(t.number AS TEXT) LIKE ?";
      params.push(`%${number}%`);
    }
    if (search) {
      // "T-1001", "1001" oder ein Wort aus dem Titel.
      const digits = /^\s*(t-?)?\d+\s*$/i.test(search) ? search.replace(/\D/g, "").slice(0, NUMBER_FILTER_MAX) : "";
      // Alarm-/Regel-Tickets (source 'monitoring') sind nach ihrem angezeigten Titel suchbar, nicht nach dem
      // rohen Alarmtitel: sonst ließen sich interne Texte und Gerätenamen per Suche erraten (siehe alarmView).
      const titleSql = "CASE WHEN t.source = 'monitoring' AND NOT EXISTS (SELECT 1 FROM ticket_events e WHERE e.ticket_id = t.id AND e.kind = 'ticket_changed' AND e.payload LIKE '%\"titel\"%') THEN 'Hinweis unserer IT-Überwachung' || COALESCE(': ' || json_extract(t.device_ref_json, '$.name'), '') ELSE t.title END";
      sql += digits ? ` AND (${titleSql} LIKE ? ESCAPE '\\' OR CAST(t.number AS TEXT) LIKE ?)` : ` AND ${titleSql} LIKE ? ESCAPE '\\'`;
      params.push(likePattern(search));
      if (digits) params.push(`%${digits}%`);
    }
    const order = req.query.sort === "created" ? "t.created_at DESC, t.id DESC" : "t.updated_at DESC, t.id DESC";
    // Tiefe-Audit A4 (portal, Befund 4): eine Zeile mehr lesen als gezeigt -- so weiß das Portal,
    // ob es "Weitere laden" anbieten muss, ohne eine eigene Zählung.
    sql += ` ORDER BY ${order} LIMIT ? OFFSET ?`;
    params.push(PAGE_SIZE + 1, (page - 1) * PAGE_SIZE);
    const rows = db.prepare(sql).all(...params);
    res.json({
      tickets: rows.slice(0, PAGE_SIZE).map((r) => ticketOut(r, ctx)),
      page,
      pageSize: PAGE_SIZE,
      hasMore: rows.length > PAGE_SIZE,
      // Für das Statusfeld im Portal: nur die Status des gewählten Reiters, mit Klartext.
      statuses: STATE_STATUSES[state].map((key) => ({ key, word: STATUS_WORDS[key] || key })),
    });
  });

  function ticketByRef(ref, ctx) {
    if (!ref || String(ref).length > 100) return null;
    const row = db
      .prepare(`SELECT t.* FROM tickets t WHERE t.portal_ref = ? AND t.customer_id = ? AND ${VISIBLE_SQL}`)
      .get(ref, ctx.localCustomerId, ctx.portalEnabledAt);
    if (!row) return null;
    if (ctx.scope === "own" && row.contact_central_id !== ctx.contactId) return null;
    return row;
  }

  router.get("/tickets/:ref", (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    const ticket = ticketByRef(req.params.ref, ctx);
    if (!ticket) return res.status(404).end();
    const staffNames = userDisplayNames();
    let contactsCache = null;
    const contacts = () => (contactsCache = contactsCache || customerContacts(ctx.localCustomerId) || []);
    const comments = db
      .prepare("SELECT id, author, origin, origin_contact_id, body, created_at AS createdAt FROM ticket_comments WHERE ticket_id = ? AND internal = 0 ORDER BY created_at ASC, id ASC")
      .all(ticket.id);
    const attStmt = db.prepare("SELECT portal_ref AS ref, filename, size FROM attachments WHERE comment_id = ? AND public = 1");
    // Review 2026-09-24, Befund 4: Anhänge, die DIREKT am Ticket hängen (comment_id IS NULL --
    // z. B. ein Upload beim Anlegen im Portal selbst, siehe POST /tickets unten) fehlten in der
    // Detailantwort bisher komplett -- nur Anhänge an KOMMENTAREN kamen mit. Dieselbe Whitelist
    // (nur ref/filename/size) und dieselbe Freigabe-Regel (public = 1) wie bei den Kommentar-
    // Anhängen; der Download selbst läuft über GET /attachments/:ref, das schon vorher denselben
    // VISIBLE_SQL-/Mandanten-/comment.internal-Filter anwendet (Befund 1/5 dort).
    const ticketAttachments = db
      .prepare("SELECT portal_ref AS ref, filename, size FROM attachments WHERE ticket_id = ? AND comment_id IS NULL AND public = 1")
      .all(ticket.id);
    const rating = db.prepare("SELECT score, comment, created_at AS createdAt FROM ticket_ratings WHERE ticket_id = ?").get(ticket.id) || null;
    res.json({
      ...ticketOut(ticket, ctx),
      description: (alarmView(ticket) || ticket).description,
      closed: ticket.status === "geschlossen",
      // Tiefe-Runde portal-inhalte (A4 Paket 6): was der Kontakt hier gerade tun darf.
      canConfirm: ticket.status === "geloest",
      canClose: CLOSABLE.has(ticket.status),
      // Bewerten nur, wer den Vorgang gemeldet hat; schließen darf auch ein Kollege mit „alle Tickets“.
      canRate: DONE.has(ticket.status) && !rating && !!ticket.contact_central_id && ticket.contact_central_id === ctx.contactId,
      rating,
      attachments: ticketAttachments,
      messages: comments.map((c) => ({
        von: senderLabel(c, ticket, ctx, staffNames, contacts),
        body: c.body,
        createdAt: c.createdAt,
        attachments: attStmt.all(c.id),
      })),
    });
  });

  router.get("/attachments/:ref", (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    const ref = String(req.params.ref || "");
    if (!ref || ref.length > 100) return res.status(404).end();
    // Review 2026-09-24, Befund 5: LEFT JOIN auf den (ggf. fehlenden) Kommentar — ein Anhang ohne
    // comment_id gehört direkt zum Ticket (weiter erlaubt, solange public=1); ein Anhang an einem
    // INTERNEN Kommentar bleibt gesperrt, selbst wenn er selbst als public markiert wäre. Vorher
    // prüfte diese Route nur a.public=1 und verließ sich darauf, dass die Ticketdetail-Antwort
    // interne Kommentare schon vorher herausfiltert — der Download-Pfad selbst prüfte das nie.
    //
    // Befund 1 ("Stichtag"): derselbe VISIBLE_SQL-Filter wie Liste/Detail -- ein Anhang eines
    // Tickets, das im Portal (noch) gar nicht sichtbar ist, darf über eine erratene/geleakte
    // portal_ref nicht trotzdem herunterladbar sein.
    const row = db
      .prepare(
        `SELECT a.*, t.customer_id AS ticket_customer_id, t.contact_central_id AS ticket_contact_central_id
           FROM attachments a
           JOIN tickets t ON t.id = a.ticket_id
           LEFT JOIN ticket_comments c ON c.id = a.comment_id
          WHERE a.portal_ref = ? AND a.public = 1 AND (a.comment_id IS NULL OR c.internal = 0) AND ${VISIBLE_SQL}`
      )
      .get(ref, ctx.portalEnabledAt);
    if (!row || row.ticket_customer_id !== ctx.localCustomerId) return res.status(404).end();
    if (ctx.scope === "own" && row.ticket_contact_central_id !== ctx.contactId) return res.status(404).end();
    const full = A.absolutePath(attachmentsDir, row.path);
    if (!full || !fs.existsSync(full)) return res.status(404).end();
    // Immer als Download, nie inline — der gespeicherte MIME-Typ wird bewusst NICHT gesetzt
    // (nosniff + application/octet-stream), ein Anhang wird nie im Browser ausgeführt/gerendert.
    res.set("Content-Type", "application/octet-stream");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Content-Disposition", contentDisposition(row.filename));
    fs.createReadStream(full).pipe(res);
  });

  // ================================================================================================
  // Schritt 3 — Schreiben: Meta (Kategorien/Grenzen), neues Ticket, Antwort mit Anhängen.
  // ================================================================================================

  router.get("/meta", (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    res.json({
      categories: portalCategories(),
      priorities: ["normal", "hoch"],
      maxFiles: A.MAX_FILES_PER_REQUEST,
      maxBytes: A.MAX_FILE_BYTES,
      types: A.ALLOWED_EXTENSIONS,
    });
  });

  // Speichert im Arbeitsspeicher (nicht auf Platte): bei einem neuen Ticket steht die Ticket-Id
  // erst NACH der Anlage fest, eine Antwort braucht sie zwar schon, aber derselbe Aufbau für beide
  // Routen hält den Code hier an einer Stelle. Auf die Platte kommt eine Datei erst über
  // storeBuffer() (lib/attachments.js schreibt sie, hier wird nur geprüft).
  const upload = multer({
    storage: multer.memoryStorage(),
    // Review 2026-09-24, Befund 1 (Speicher-DoS): dieselben zusätzlichen Grenzen wie im Portal
    // (portal/server.js) -- fields/fieldSize/parts gegen sehr viele/sehr große Formularfelder,
    // unabhängig von der Dateigröße. Dieser Endpunkt ist nur über PORTAL_API_SECRET erreichbar,
    // trotzdem NIE auf die Begrenzung des vorgelagerten Portals verlassen (Gürtel und Hosenträger).
    limits: { fileSize: A.MAX_FILE_BYTES, files: A.MAX_FILES_PER_REQUEST, fields: 10, fieldSize: 64 * 1024, parts: 15 },
    // Befund 5: wie im Portal -- busboy dekodiert Dateinamen sonst als Latin-1, was eine vom Portal
    // bereits korrekt (UTF-8) weitergereichte Zeichenfolge hier erneut falsch interpretieren würde.
    defParamCharset: "utf8",
    fileFilter: (req, file, cb) => {
      const verdict = A.checkFile({ filename: decodeFilename(file.originalname), mime: file.mimetype });
      if (verdict.error) return cb(Object.assign(new Error(verdict.error), { status: 400 }));
      cb(null, true);
    },
  });

  // Anders als der interne Upload für Mitarbeiter (server.js, lässt einzelne schlechte Dateien
  // stillschweigend weg) lehnt das Portal die GANZE Anfrage ab, sobald eine Datei nicht passt —
  // Spec-Test "SVG/EXE/falscher Inhaltstyp → 400": ein Kontakt soll eine klare Fehlermeldung sehen,
  // kein "3 von 4 Dateien wurden übernommen".
  function uploadFiles(req, res, next) {
    upload.array("files", A.MAX_FILES_PER_REQUEST)(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        const text =
          err.code === "LIMIT_FILE_SIZE" ? `Jede Datei darf höchstens ${Math.round(A.MAX_FILE_BYTES / (1024 * 1024))} MB groß sein.`
          : err.code === "LIMIT_FILE_COUNT" ? `Höchstens ${A.MAX_FILES_PER_REQUEST} Dateien je Anfrage.`
          : err.code === "LIMIT_FIELD_COUNT" || err.code === "LIMIT_FIELD_VALUE" || err.code === "LIMIT_PART_COUNT" ? "Die Anfrage enthält zu viele oder zu große Formularfelder."
          : "Anhang konnte nicht hochgeladen werden.";
        return res.status(400).json({ error: text });
      }
      return res.status(err.status === 400 ? 400 : 500).json({ error: err.status === 400 ? err.message : "Anhang konnte nicht hochgeladen werden." });
    });
  }

  // Review 2026-09-24, Befund 10 (Inhaltsprüfung): Endung + behaupteter MIME-Typ allein genügen
  // nicht -- ein Client kann beides frei setzen. Die tatsächlichen ersten Bytes ("Magic Bytes")
  // müssen zur Endung passen. Läuft NACH multer (der Puffer ist erst dann vollständig da) und VOR
  // jeder Datenbankänderung -- eine nicht passende Datei lehnt die GANZE Anfrage ab, dasselbe
  // Prinzip wie fileFilter oben (kein "3 von 4 Dateien wurden übernommen").
  function filesPassContentCheck(files) {
    for (const f of files) {
      const verdict = A.checkFile({ filename: decodeFilename(f.originalname), mime: f.mimetype, size: f.size });
      if (verdict.error) return false;
      if (!A.checkMagicBytes(f.buffer, verdict.extension)) return false;
    }
    return true;
  }

  router.post("/tickets", uploadFiles, (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    const files0 = req.files || [];
    if (!filesPassContentCheck(files0)) return res.status(400).json({ error: "Eine Datei passt inhaltlich nicht zu ihrer Endung." });
    // Der Kunde kommt ausschließlich aus dem signierten Kontext — ein Feld `customerId` im Rumpf
    // (gäbe es eines) wird nie gelesen, egal was darinsteht (Spec §3, Test "Kunde aus Rumpf wird
    // ignoriert").
    const v = V.validatePortalTicket(req.body, portalCategories());
    if (v.error) return res.status(400).json({ error: v.error });
    const now = Date.now();
    // Bugfix 2026-09-24, Befund 4: Melder = Kontaktname, Melder-E-Mail = Kontaktadresse -- beide
    // kommen NUR aus dem signierten Kontext (ctx.name/ctx.email), nie aus dem Rumpf.
    const result = createTicket({
      value: {
        customerId: ctx.localCustomerId, contractId: null, title: v.value.title, description: v.value.description,
        priority: v.value.priority, category: v.value.category, assignee: null, reporterName: ctx.name || null, reporterEmail: ctx.email || null,
        dueAt: null, tagIds: [], templateId: null, contactCentralId: ctx.contactId,
      },
      source: "portal",
      actor: null,
      now,
    });
    if (result.error) return res.status(result.status === 404 ? 404 : 400).json({ error: result.error });
    const ticket = result.ticket;
    addEvent(ticket.id, null, "portal_created", { contactName: ctx.name || null }, now);

    const files = req.files || [];
    for (const f of files) {
      const verdict = A.checkFile({ filename: decodeFilename(f.originalname), mime: f.mimetype, size: f.size });
      if (verdict.error) continue; // schon von fileFilter geprüft; Gürtel und Hosenträger
      const stored = storeBuffer({ ticketId: ticket.id, commentId: null, filename: verdict.filename, mime: verdict.mime, size: f.size, content: f.buffer, uploadedBy: null, now });
      // "public=1 für Kunden-Uploads" (Spec §3) -- storeBuffer() selbst kennt nur die bestehende,
      // interne Vorgabe (0); hier ausdrücklich nachziehen, wie bei der Antwort unten.
      if (stored && stored.id) db.prepare("UPDATE attachments SET public = 1 WHERE id = ?").run(stored.id);
    }
    if (files.length) db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(Date.now(), ticket.id);
    // Neue Portal-Tickets sind automatisch im Portal sichtbar: der Stichtag deckt das ab (das
    // Ticket entsteht ja JETZT, also nach jedem denkbaren Stichtag) — kein eigenes portal_visible
    // nötig. Dieselbe Benachrichtigung wie beim Meldeformular (announceNewTicket: an den
    // Zuständigen, sonst an die Gruppe tool-tickets) — keine zweite, abweichende Mail daneben.
    announceNewTicket(ticket.id, null);
    res.status(201).json({ ref: ticket.portal_ref, label: ticketLabel(ticket.number) });
  });

  router.post("/tickets/:ref/replies", uploadFiles, (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    const ticket = ticketByRef(req.params.ref, ctx);
    if (!ticket) return res.status(404).end();
    // Befund 10 (Inhaltsprüfung): siehe filesPassContentCheck() oben.
    if (!filesPassContentCheck(req.files || [])) return res.status(400).json({ error: "Eine Datei passt inhaltlich nicht zu ihrer Endung." });
    const v = V.validatePortalReply(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const now = Date.now();
    // "Autor = Kontaktname" (Spec Schritt 3): der Name reist im signierten Kontext mit (siehe
    // portal-context.js) -- ohne ihn (sollte praktisch nie vorkommen) ein neutraler Rückfallwert,
    // der garantiert weder wie eine E-Mail-Adresse noch wie "melder" aussieht.
    const author = (ctx.name || "").trim().slice(0, 200) || "Kontakt im Kundenportal";
    // Tiefe-Audit A3 Paket 4: Kundenantwort und Wiedereröffnung an EINER Stelle (server.js
    // onCustomerReply), dieselben Regeln wie Mail und Statuslink: "wartet auf Kunde" und "gelöst"
    // gehen auf "offen", ein kürzlich geschlossenes Ticket wird wieder geöffnet, ein länger
    // geschlossenes bekommt einen verknüpften Folgevorgang (dann hängt die Antwort dort).
    // Nie `internal`; origin_contact_id (Migration 18) trägt die zentrale Kontakt-Id des Verfassers.
    const reply = onCustomerReply(ticket, {
      channel: "portal",
      now,
      contactCentralId: ctx.contactId,
      insertComment: (ticketId) => db
        .prepare("INSERT INTO ticket_comments (ticket_id, author, origin, origin_contact_id, body, internal, created_at) VALUES (?, ?, 'portal', ?, ?, 0, ?)")
        .run(ticketId, author, ctx.contactId, v.value.body, now).lastInsertRowid,
      eventPayload: { quelle: "portal", author },
    });
    const commentId = reply.commentId;
    const targetId = reply.ticketId;

    const files = req.files || [];
    for (const f of files) {
      const verdict = A.checkFile({ filename: decodeFilename(f.originalname), mime: f.mimetype, size: f.size });
      if (verdict.error) continue;
      const stored = storeBuffer({ ticketId: targetId, commentId, filename: verdict.filename, mime: verdict.mime, size: f.size, content: f.buffer, uploadedBy: null, now });
      // Ein vom Kunden hochgeladener Anhang ist von Anfang an für den Kunden sichtbar (Spec §3:
      // "public=1 für Kunden-Uploads") — anders als ein Anhang eines Mitarbeiters (Vorgabe 0).
      if (stored && stored.id) db.prepare("UPDATE attachments SET public = 1 WHERE id = ?").run(stored.id);
    }

    const updated = db.prepare("SELECT * FROM tickets WHERE id = ?").get(targetId);
    if (reply.followUp) {
      // Ein neuer (Folge-)Vorgang meldet sich wie jedes neue Ticket (Zuständiger, sonst Gruppe).
      announceNewTicket(targetId, null);
      return res.status(201).json({ ok: true, followUp: true, ref: updated.portal_ref, label: ticketLabel(updated.number) });
    }
    // kind "mail" + event customerReply -- dieselbe Zuordnung wie bei einer Antwort per E-Mail oder
    // über den öffentlichen Statuslink.
    N.notifyTicket(db, { ticket: updated, kind: "mail", event: N.EVENTS.customerReply, text: "Antwort über das Kundenportal", actor: null, url: ticketUrl(updated), now })
      .catch((err) => console.error("tickets: Benachrichtigung zur Portal-Antwort fehlgeschlagen:", err && err.message));
    res.status(201).json({ ok: true });
  });

  // ================================================================================================
  // Tiefe-Runde portal-inhalte (A4 Paket 6): der Kontakt bestätigt „Problem gelöst“ oder schließt
  // einen Vorgang selbst, danach optional eine Zufriedenheit 1–5 mit Kommentar. Dieselbe
  // Mandanten-/Sichtbarkeitsprüfung wie Detail und Antwort (ticketByRef) -- ein fremder oder
  // verborgener Vorgang ist auch hier 404. „Besteht weiter“ ist KEIN eigener Endpunkt: das ist eine
  // normale Antwort (POST /tickets/:ref/replies), die ein gelöstes Ticket über onCustomerReply
  // wieder öffnet.
  // ================================================================================================
  const smallJson = express.json({ limit: "8kb" });
  const REASON_MAX = 1000;
  // P16 csat: Kommentar zur Bewertung höchstens 500 Zeichen (vorher 1000; die Oberfläche zählt mit).
  const RATING_COMMENT_MAX = CSAT.COMMENT_MAX;
  function cleanText(value, max) {
    return typeof value === "string" ? value.replace(/\r\n/g, "\n").trim().slice(0, max) : "";
  }

  router.post("/tickets/:ref/resolution", smallJson, (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    const ticket = ticketByRef(req.params.ref, ctx);
    if (!ticket) return res.status(404).end();
    if (typeof setStatus !== "function") return res.status(503).json({ error: "Gerade nicht möglich." });
    const body = req.body || {};
    const action = body.action;
    const reason = cleanText(body.reason, REASON_MAX + 1);
    if (reason.length > REASON_MAX) return res.status(400).json({ error: `Die Begründung darf höchstens ${REASON_MAX} Zeichen lang sein.` });
    const who = (ctx.name || "").trim().slice(0, 200) || "Kontakt im Kundenportal";
    const now = Date.now();
    if (action === "bestaetigen") {
      if (ticket.status !== "geloest") return res.status(409).json({ error: "Dieser Vorgang ist nicht als gelöst markiert." });
      const done = db.transaction(() => {
        // Status in der Transaktion neu lesen: zwei gleichzeitige Klicks sollen nichts doppelt anlegen.
        const fresh = q1(ticket.id);
        if (!fresh || fresh.status !== "geloest") return false;
        setStatus(fresh, "geschlossen", null, now, { auto: true, grund: "Vom Kunden im Kundenportal bestätigt", portal: true });
        addEvent(ticket.id, null, "portal_confirmed", { contactName: who, contactCentralId: ctx.contactId, eigenerVorgang: ticket.contact_central_id === ctx.contactId }, now);
        return true;
      })();
      if (!done) return res.status(409).json({ error: "Dieser Vorgang ist nicht als gelöst markiert." });
      notifyStaff(q1(ticket.id), "Lösung vom Kunden im Kundenportal bestätigt");
      return res.json({ ok: true, status: "geschlossen" });
    }
    if (action === "schliessen") {
      if (!CLOSABLE.has(ticket.status)) return res.status(409).json({ error: "Dieser Vorgang ist bereits erledigt." });
      const done = db.transaction(() => {
        const fresh = q1(ticket.id);
        if (!fresh || !CLOSABLE.has(fresh.status)) return false;
        const text = reason ? `Vorgang im Kundenportal geschlossen. Begründung: ${reason}` : "Vorgang im Kundenportal geschlossen.";
        db.prepare("INSERT INTO ticket_comments (ticket_id, author, origin, origin_contact_id, body, internal, created_at) VALUES (?, ?, 'portal', ?, ?, 0, ?)")
          .run(ticket.id, who, ctx.contactId, text, now);
        setStatus(fresh, "geschlossen", null, now, { auto: true, grund: "Vom Kunden im Kundenportal geschlossen", portal: true });
        addEvent(ticket.id, null, "portal_closed", { contactName: who, contactCentralId: ctx.contactId, eigenerVorgang: ticket.contact_central_id === ctx.contactId, grund: reason || null }, now);
        return true;
      })();
      if (!done) return res.status(409).json({ error: "Dieser Vorgang ist bereits erledigt." });
      notifyStaff(q1(ticket.id), "Vom Kunden im Kundenportal geschlossen");
      return res.json({ ok: true, status: "geschlossen" });
    }
    return res.status(400).json({ error: "Unbekannte Aktion." });
  });

  router.post("/tickets/:ref/rating", smallJson, (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    const ticket = ticketByRef(req.params.ref, ctx);
    if (!ticket) return res.status(404).end();
    if (!ticket.contact_central_id || ticket.contact_central_id !== ctx.contactId) return res.status(403).json({ error: "Bewerten kann nur, wer den Vorgang gemeldet hat." });
    if (!DONE.has(ticket.status)) return res.status(409).json({ error: "Eine Bewertung ist erst nach der Lösung möglich." });
    const body = req.body || {};
    const score = typeof body.score === "number" ? body.score : NaN;
    if (!Number.isInteger(score) || score < 1 || score > 5) return res.status(400).json({ error: "Bitte eine Bewertung von 1 bis 5 wählen." });
    const comment = cleanText(body.comment, RATING_COMMENT_MAX + 1);
    if (comment.length > RATING_COMMENT_MAX) return res.status(400).json({ error: `Der Kommentar darf höchstens ${RATING_COMMENT_MAX} Zeichen lang sein.` });
    const now = Date.now();
    const who = (ctx.name || "").trim().slice(0, 200) || "Kontakt im Kundenportal";
    const inserted = db.transaction(() => {
      // assignee: der Zuständige zum Zeitpunkt der Bewertung (Auswertung je Techniker, P16 csat).
      const info = db.prepare("INSERT OR IGNORE INTO ticket_ratings (ticket_id, contact_central_id, score, comment, created_at, assignee) VALUES (?, ?, ?, ?, ?, ?)")
        .run(ticket.id, ctx.contactId, score, comment, now, ticket.assignee || null);
      if (!info.changes) return false;
      // „Landet im Ticket“: als interne Notiz im Verlauf (Techniker sehen sie, der Kunde sieht
      // seine Bewertung im Portal ohnehin über `rating`).
      const text = `Zufriedenheit aus dem Kundenportal: ${score} von 5${comment ? `\nKommentar: ${comment}` : ""}`;
      db.prepare("INSERT INTO ticket_comments (ticket_id, author, origin, origin_contact_id, body, internal, created_at) VALUES (?, ?, 'portal', ?, ?, 1, ?)")
        .run(ticket.id, who, ctx.contactId, text, now);
      addEvent(ticket.id, null, "portal_rating", { contactName: who, score }, now);
      try {
        onRated({ ticket: q1(ticket.id), score, now });
      } catch (err) {
        console.error("tickets: Ereignis zur Bewertung fehlgeschlagen:", err && err.message);
      }
      return true;
    })();
    if (!inserted) return res.status(409).json({ error: "Dieser Vorgang wurde bereits bewertet." });
    res.status(201).json({ ok: true });
  });

  function q1(id) {
    return db.prepare("SELECT * FROM tickets WHERE id = ?").get(id);
  }

  // ================================================================================================
  // Tiefe-Runde portal-inhalte: freigegebene Monatsberichte (festgeschriebene PDFs, Tabelle
  // portal_reports). NUR für Kontakte mit Zugang „alle Tickets“ (scope all) -- ein Monatsbericht
  // zeigt alle Vorgänge und Tätigkeiten des Kunden, das geht über „eigene Vorgänge“ hinaus. Filter
  // in SQL auf den Kunden aus dem signierten Kontext; Download nur über die opake portal_ref.
  // ================================================================================================
  router.get("/reports", (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    if (ctx.scope !== "all") return res.json({ reports: [] });
    const rows = db.prepare("SELECT portal_ref, month, file_name, released_at FROM portal_reports WHERE customer_id = ? ORDER BY month DESC").all(ctx.localCustomerId);
    res.json({ reports: rows.map((r) => ({ ref: r.portal_ref, month: r.month, fileName: r.file_name, releasedAt: r.released_at })) });
  });

  router.get("/reports/:ref", (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx || ctx.scope !== "all") return res.status(404).end();
    const ref = String(req.params.ref || "");
    if (!ref || ref.length > 100) return res.status(404).end();
    const row = db.prepare("SELECT file_name, pdf, file_path FROM portal_reports WHERE portal_ref = ? AND customer_id = ?").get(ref, ctx.localCustomerId);
    if (!row) return res.status(404).end();
    // Paket H1: das PDF liegt als Datei (lib/report-files.js; Name aus der Zeile, nie aus der Anfrage,
    // gegen Muster und Verzeichnis geprüft). Altbestand ohne Datei: noch der BLOB, bis der
    // Datenschritt beim Start ihn verschoben hat. Fehlt die Datei, sauber 404 statt eines Fehlers.
    const pdf = row.file_path ? REPORT_FILES.readReport(REPORT_FILES.reportsDir(), row.file_path) : row.pdf;
    if (!pdf) return res.status(404).json({ error: "Der Bericht ist nicht mehr verfügbar." });
    res.set("Content-Type", "application/pdf");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Content-Disposition", contentDisposition(row.file_name));
    res.send(pdf);
  });

  if (typeof extend === "function") extend(router, { portalCtx, smallJson, contentDisposition });

  // Unbekannter Unterpfad innerhalb des Portal-Namensraums: 404, nicht an spätere App-Middleware
  // (die allgemeine INTERNAL_SECRET-Sperre weiter unten) durchreichen — sonst bekäme ein Tippfehler
  // im Pfad ein irreführendes 403 statt "gibt es nicht".
  router.use((req, res) => res.status(404).end());

  app.use("/api/internal/portal", router);
}

module.exports = { registerPortalRoutes, ticketLabel };
