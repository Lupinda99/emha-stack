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
// und öffnet ein gelöstes Ticket wieder (wie /t/, siehe VISIBLE_SQL-Kommentar unten). Ein Kommentar
// aus dem Portal bekommt `origin='portal'`, damit senderLabel() ihn nie mit einer
// Mitarbeiterantwort verwechselt (Autor ist der lesbare Kontaktname, kein "@", kein "melder" —
// ohne diese Markierung griffe die alte Heuristik "kein @, nicht 'melder' ⇒ Mitarbeiter").
"use strict";
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const multer = require("multer");
const VIS = require("./visibility");
const A = require("./attachments");
const V = require("./validate");
const N = require("./notify");
const portalContext = require("./portal-context");
const { STATUS_WORDS, PRIORITY_WORDS } = require("./console");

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
  }
) {
  const PORTAL_API_SECRET = process.env.PORTAL_API_SECRET || "";
  const router = express.Router();

  function authOk(req) {
    if (!PORTAL_API_SECRET) return false;
    const got = Buffer.from(req.header("X-Internal-Auth") || "");
    const want = Buffer.from(PORTAL_API_SECRET);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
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

  function ticketOut(row, ctx) {
    return {
      ref: row.portal_ref,
      label: ticketLabel(row.number),
      title: row.title,
      status: row.status,
      statusWord: STATUS_WORDS[row.status] || row.status,
      priorityWord: PRIORITY_WORDS[row.priority] || row.priority,
      category: row.category,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      reporterName: row.reporter_name,
      mine: !!row.contact_central_id && row.contact_central_id === ctx.contactId,
    };
  }

  // Absender einer öffentlichen Nachricht aus Sicht des Kontakts, der gerade liest — dieselbe
  // dreiwertige Logik wie /t/ (Statuslink für den Melder), nur um "Kollege derselben Firma"
  // erweitert. Nie eine E-Mail-Adresse und nie einen Mitarbeiter-Benutzernamen ausliefern.
  // `origin === "portal"` (Migration 17) überspringt die alte "kein @, nicht 'melder'"-Heuristik:
  // ein Kontaktname wie "Max Mustermann" hätte sie sonst als Mitarbeiterantwort eingestuft.
  function senderLabel(author, origin, ticket, ctx, staffNames) {
    const a = String(author || "").trim().toLowerCase();
    const isStaff = origin !== "portal" && (staffNames.has(author) || (!a.includes("@") && a !== "melder"));
    if (isStaff) return brandName;
    if (ticket.contact_central_id && ticket.contact_central_id === ctx.contactId) return "Sie";
    if (ticket.reporter_name) return ticket.reporter_name;
    return "Weitere Person";
  }

  // Review 2026-09-24, Befund 1 ("Stichtag"): EIN Fragment, das Liste und Detail identisch
  // anwenden, sonst könnten sie auseinanderlaufen. Sichtbar ist ein Ticket, wenn es NACH dem
  // Stichtag entstand ODER einzeln freigegeben wurde. `ctx.portalEnabledAt` kann null sein (Kontext
  // ohne Stichtag, sollte bei einem berechtigten Kontakt nicht vorkommen) — dann liefert der
  // Vergleich in SQLite NULL (nie wahr), also bleiben nur einzeln freigegebene Tickets sichtbar,
  // nie alle: fail closed, nicht fail open.
  const VISIBLE_SQL = "(t.created_at >= ? OR t.portal_visible = 1)";

  router.get("/tickets", (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    const wantsClosed = req.query.state === "erledigt";
    const statusIn = wantsClosed ? ["geloest", "geschlossen"] : ["neu", "offen", "wartet_kunde"];
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const number = String(req.query.number || "").replace(/\D/g, "").slice(0, NUMBER_FILTER_MAX);

    const params = [ctx.localCustomerId, ...statusIn, ctx.portalEnabledAt];
    let sql = `SELECT t.* FROM tickets t WHERE t.customer_id = ? AND t.status IN (${statusIn.map(() => "?").join(",")}) AND ${VISIBLE_SQL}`;
    if (ctx.scope === "own") {
      sql += " AND t.contact_central_id = ?";
      params.push(ctx.contactId);
    }
    if (number) {
      sql += " AND CAST(t.number AS TEXT) LIKE ?";
      params.push(`%${number}%`);
    }
    sql += " ORDER BY t.updated_at DESC LIMIT ? OFFSET ?";
    params.push(PAGE_SIZE, (page - 1) * PAGE_SIZE);
    const rows = db.prepare(sql).all(...params);
    res.json({ tickets: rows.map((r) => ticketOut(r, ctx)) });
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
    const comments = db
      .prepare("SELECT id, author, origin, body, created_at AS createdAt FROM ticket_comments WHERE ticket_id = ? AND internal = 0 ORDER BY created_at ASC, id ASC")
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
    res.json({
      ...ticketOut(ticket, ctx),
      description: ticket.description,
      closed: ticket.status === "geschlossen",
      attachments: ticketAttachments,
      messages: comments.map((c) => ({
        von: senderLabel(c.author, c.origin, ticket, ctx, staffNames),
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
    // "nicht bei geschlossen; bei gelöst öffnet eine Antwort wieder" (Spec Schritt 3) — dieselbe
    // Regel wie eine Mail- oder Statuslink-Antwort des Melders.
    if (ticket.status === "geschlossen") return res.status(404).end();
    // Befund 10 (Inhaltsprüfung): siehe filesPassContentCheck() oben.
    if (!filesPassContentCheck(req.files || [])) return res.status(400).json({ error: "Eine Datei passt inhaltlich nicht zu ihrer Endung." });
    const v = V.validatePortalReply(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const now = Date.now();
    // "Autor = Kontaktname" (Spec Schritt 3): der Name reist im signierten Kontext mit (siehe
    // portal-context.js) -- ohne ihn (sollte praktisch nie vorkommen) ein neutraler Rückfallwert,
    // der garantiert weder wie eine E-Mail-Adresse noch wie "melder" aussieht.
    const author = (ctx.name || "").trim().slice(0, 200) || "Kontakt im Kundenportal";
    const commentId = db.transaction(() => {
      // Nie `internal`: eine Antwort aus dem Portal ist immer ein öffentlicher Kommentar.
      // Review 2026-09-24, Befund 2+8: origin_contact_id (Migration 18) trägt die zentrale
      // Kontakt-Id des Verfassers mit -- server.js (senderLabel am Statuslink /t/) und die
      // Mitarbeiter-Oberfläche nutzen sie, um eine Portal-Antwort korrekt als "Sie"/"Weitere
      // Person" bzw. "über Kundenportal" auszuweisen, statt sie mit einer Mitarbeiterantwort zu
      // verwechseln.
      const info = db
        .prepare("INSERT INTO ticket_comments (ticket_id, author, origin, origin_contact_id, body, internal, created_at) VALUES (?, ?, 'portal', ?, ?, 0, ?)")
        .run(ticket.id, author, ctx.contactId, v.value.body, now);
      if (ticket.status === "geloest") {
        db.prepare("UPDATE tickets SET status = 'offen', resolved_at = NULL, closed_at = NULL, updated_at = ? WHERE id = ?").run(now, ticket.id);
        addEvent(ticket.id, null, "status", { from: "geloest", to: "offen", auto: true, grund: "Antwort über das Kundenportal" }, now);
      } else {
        db.prepare("UPDATE tickets SET updated_at = ? WHERE id = ?").run(now, ticket.id);
      }
      addEvent(ticket.id, null, "public_reply", { quelle: "portal", author }, now);
      return info.lastInsertRowid;
    })();

    const files = req.files || [];
    for (const f of files) {
      const verdict = A.checkFile({ filename: decodeFilename(f.originalname), mime: f.mimetype, size: f.size });
      if (verdict.error) continue;
      const stored = storeBuffer({ ticketId: ticket.id, commentId, filename: verdict.filename, mime: verdict.mime, size: f.size, content: f.buffer, uploadedBy: null, now });
      // Ein vom Kunden hochgeladener Anhang ist von Anfang an für den Kunden sichtbar (Spec §3:
      // "public=1 für Kunden-Uploads") — anders als ein Anhang eines Mitarbeiters (Vorgabe 0).
      if (stored && stored.id) db.prepare("UPDATE attachments SET public = 1 WHERE id = ?").run(stored.id);
    }

    const updated = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticket.id);
    // kind "mail" + event customerReply -- dieselbe Zuordnung wie bei einer Antwort per E-Mail oder
    // über den öffentlichen Statuslink (server.js mailHooks.addComment / POST /api/public/ticket/:token).
    N.notifyTicket(db, { ticket: updated, kind: "mail", event: N.EVENTS.customerReply, text: "Antwort über das Kundenportal", actor: null, url: ticketUrl(updated), now })
      .catch((err) => console.error("tickets: Benachrichtigung zur Portal-Antwort fehlgeschlagen:", err && err.message));
    res.status(201).json({ ok: true });
  });

  // Unbekannter Unterpfad innerhalb des Portal-Namensraums: 404, nicht an spätere App-Middleware
  // (die allgemeine INTERNAL_SECRET-Sperre weiter unten) durchreichen — sonst bekäme ein Tippfehler
  // im Pfad ein irreführendes 403 statt "gibt es nicht".
  router.use((req, res) => res.status(404).end());

  app.use("/api/internal/portal", router);
}

module.exports = { registerPortalRoutes, ticketLabel };
