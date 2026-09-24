// Interne Endpunkte für das Kundenportal (App `portal`), Spec
// docs/superpowers/specs/2026-09-24-kundenportal-design.md §1.2, Schritt 1+2. NUR LESEND in
// diesem Ausbauschritt (Liste, Detail, Anhang-Download) — Anlegen/Antworten ist Schritt 3.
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
"use strict";
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const VIS = require("./visibility");
const A = require("./attachments");
const { STATUS_WORDS, PRIORITY_WORDS } = require("./console");

const PAGE_SIZE = 50;
const NUMBER_FILTER_MAX = 10;

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

function ticketLabel(number) {
  return `T-${number}`;
}

// RFC 5987 für Content-Disposition — ein Dateiname mit Umlaut oder Anführungszeichen darf den
// Header nicht sprengen.
function contentDisposition(filename) {
  const safe = String(filename || "datei").replace(/["\r\n]/g, "_");
  const encoded = encodeURIComponent(String(filename || "datei"));
  return `attachment; filename="${safe}"; filename*=UTF-8''${encoded}`;
}

function registerPortalRoutes(app, { db, attachmentsDir, userDisplayNames, brandName }) {
  const PORTAL_API_SECRET = process.env.PORTAL_API_SECRET || "";
  const router = express.Router();

  function authOk(req) {
    if (!PORTAL_API_SECRET) return false;
    const got = Buffer.from(req.header("X-Internal-Auth") || "");
    const want = Buffer.from(PORTAL_API_SECRET);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }

  // Kontext aus den vom Portal gesetzten Kopfzeilen (server-zu-server, nie vom Browser gesetzt —
  // Caddy entfernt X-Portal-* nie selbst, aber der Aufrufer ist stets der Portal-Container). Ohne
  // gültigen, AKTIVEN Kunden zu X-Portal-Customer gibt es nie einen Kontext, unabhängig vom
  // Geheimnis — ein Ticket eines Papierkorb-/inaktiven Kunden ist für das Portal so, als gäbe es
  // die central_id nicht.
  function portalCtx(req) {
    const centralCustomerId = headerUtf8(req, "X-Portal-Customer");
    const contactId = headerUtf8(req, "X-Portal-Contact");
    const scope = headerUtf8(req, "X-Portal-Scope");
    if (!centralCustomerId || !contactId || (scope !== "own" && scope !== "all")) return null;
    if (centralCustomerId.length > 200 || contactId.length > 200) return null;
    const customer = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(centralCustomerId);
    if (!customer || !VIS.isActiveCustomerId(db, customer.id)) return null;
    return { localCustomerId: customer.id, contactId, scope };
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
  function senderLabel(author, ticket, ctx, staffNames) {
    const a = String(author || "").trim().toLowerCase();
    const isStaff = staffNames.has(author) || (!a.includes("@") && a !== "melder");
    if (isStaff) return brandName;
    if (ticket.contact_central_id && ticket.contact_central_id === ctx.contactId) return "Sie";
    if (ticket.reporter_name) return ticket.reporter_name;
    return "Weitere Person";
  }

  router.get("/tickets", (req, res) => {
    const ctx = portalCtx(req);
    if (!ctx) return res.status(404).end();
    const wantsClosed = req.query.state === "erledigt";
    const statusIn = wantsClosed ? ["geloest", "geschlossen"] : ["neu", "offen", "wartet_kunde"];
    const page = Math.max(1, Math.min(1000, Number(req.query.page) || 1));
    const number = String(req.query.number || "").replace(/\D/g, "").slice(0, NUMBER_FILTER_MAX);

    const params = [ctx.localCustomerId, ...statusIn];
    let sql = `SELECT * FROM tickets WHERE customer_id = ? AND status IN (${statusIn.map(() => "?").join(",")})`;
    if (ctx.scope === "own") {
      sql += " AND contact_central_id = ?";
      params.push(ctx.contactId);
    }
    if (number) {
      sql += " AND CAST(number AS TEXT) LIKE ?";
      params.push(`%${number}%`);
    }
    sql += " ORDER BY updated_at DESC LIMIT ? OFFSET ?";
    params.push(PAGE_SIZE, (page - 1) * PAGE_SIZE);
    const rows = db.prepare(sql).all(...params);
    res.json({ tickets: rows.map((r) => ticketOut(r, ctx)) });
  });

  function ticketByRef(ref, ctx) {
    if (!ref || String(ref).length > 100) return null;
    const row = db.prepare("SELECT * FROM tickets WHERE portal_ref = ? AND customer_id = ?").get(ref, ctx.localCustomerId);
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
      .prepare("SELECT id, author, body, created_at AS createdAt FROM ticket_comments WHERE ticket_id = ? AND internal = 0 ORDER BY created_at ASC, id ASC")
      .all(ticket.id);
    const attStmt = db.prepare("SELECT portal_ref AS ref, filename, size FROM attachments WHERE comment_id = ? AND public = 1");
    res.json({
      ...ticketOut(ticket, ctx),
      description: ticket.description,
      messages: comments.map((c) => ({
        von: senderLabel(c.author, ticket, ctx, staffNames),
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
    const row = db
      .prepare(
        `SELECT a.*, t.customer_id AS ticket_customer_id, t.contact_central_id AS ticket_contact_central_id
           FROM attachments a JOIN tickets t ON t.id = a.ticket_id
          WHERE a.portal_ref = ? AND a.public = 1`
      )
      .get(ref);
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

  // Unbekannter Unterpfad innerhalb des Portal-Namensraums: 404, nicht an spätere App-Middleware
  // (die allgemeine INTERNAL_SECRET-Sperre weiter unten) durchreichen — sonst bekäme ein Tippfehler
  // im Pfad ein irreführendes 403 statt "gibt es nicht".
  router.use((req, res) => res.status(404).end());

  app.use("/api/internal/portal", router);
}

module.exports = { registerPortalRoutes, ticketLabel };
