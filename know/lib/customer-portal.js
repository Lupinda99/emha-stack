// Kundenportal: Anleitungen und Handbuch-Kundenkapitel (Tiefe-Runde portal-inhalte, Audit A5 K2).
//
// NICHT zu verwechseln mit lib/portal.js (Wissensportal für Mitarbeiter hinter SSO) -- dies hier
// beliefert das öffentliche Kundenportal (App `portal`, Magic-Link) über eng geschnittene interne
// Endpunkte unter /api/internal/portal/*.
//
// Grenzen (Mandantentrennung):
//   - Zugang nur mit PORTAL_API_SECRET (nicht CUSTOMERS_INTERNAL_SECRET, nicht INTERNAL_SECRET)
//     UND einem von customers signierten, gerade gültigen Kontext (X-Portal-Context,
//     lib/portal-context.js, PORTAL_CONTEXT_SECRET). Jede Form von „nicht berechtigt“ ist 404.
//   - Ein Eintrag ist sichtbar, wenn ein Mitarbeiter „Im Kundenportal zeigen“ eingeschaltet hat
//     (entries.portal_visible, Vorgabe aus) UND er entweder für alle Kunden gilt (visibility
//     'alle') ODER genau dem Kunden des Kontexts gehört (visibility 'kunde' und
//     customer_central_id = signierte Kundenkennung). 'intern' nie. Der Filter steht in SQL, nicht
//     in JavaScript danach.
//   - FESTGESCHRIEBENE FASSUNG (Re-Audit R3 K-R1): Das Portal liest nie den Arbeitsstand
//     (title/context/solution_steps), sondern die beim Freigeben kopierte Fassung (portal_title,
//     portal_category, portal_template, portal_context, portal_steps, portal_released_at/_by).
//     Bearbeiten oder Wiederherstellen mit „know.schreiben“ ändert, was der Kunde sieht, erst nach
//     einer neuen Freigabe („know.portal“, PATCH /api/entries/:id/portal). Ohne Freigabezeitpunkt
//     zeigt das Portal nichts. Die Sichtbarkeit (Schalter, visibility, Kunde) gilt weiter LIVE:
//     Einschränken wirkt sofort, Erweitern nie ohne Freigabe (server.js setzt den Schalter zurück).
//   - Herausgegeben werden nur die hier ausdrücklich gewählten Felder -- nie raw_input, created_by,
//     Versionen, Kundennamen anderer Einträge.
//   - Anhänge nur mit eigenem Schalter (attachments.portal_visible) UND sichtbarem Eintrag.
//   - Handbuch: nur Kapitel mit zielgruppe „kunde“, die zusätzlich freigeschaltet sind
//     (Tabelle handbook_portal).
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");
const express = require("express");
const path = require("path");
const portalContext = require("@emha/stack-core/portal-context");

const LIST_LIMIT = 200;
const SEARCH_MAX = 100;

// WHERE-Fragment für „dieser Eintrag ist für den Kunden $n sichtbar“. `prefix` für Tabellen-Alias.
function visibleEntrySql(param, prefix = "") {
  return `(${prefix}portal_visible = true AND ${prefix}portal_released_at IS NOT NULL AND (${prefix}visibility = 'alle' OR (${prefix}visibility = 'kunde' AND ${prefix}customer_central_id = ${param})))`;
}

// Dienst-Token von portal (Paket service-auth), im Übergang PORTAL_API_SECRET.
function secretOk(req, secret) {
  return serviceAuth.authenticateService(req, { app: "know", allow: ["portal"], legacy: secret }).ok;
}

function steps(value) {
  return Array.isArray(value) ? value.map((s) => String(s)) : [];
}

// SET-Fragment: Arbeitsstand als freigegebene Portal-Fassung festschreiben. `byParam` = Platzhalter
// für den Freigeber (z. B. "$2").
function releaseSnapshotSql(byParam) {
  return `portal_title = title, portal_category = category, portal_template = template, portal_context = context,
          portal_steps = solution_steps, portal_released_at = now(), portal_released_by = ${byParam}`;
}

// Review kre-nachzug (Mandantentrennung): SET-Ausdruck für portal_visible beim Bearbeiten und
// Wiederherstellen. Der Schalter bleibt NUR, wenn der Sichtbarkeitsbereich gleich bleibt — 'alle'
// bleibt 'alle' bzw. 'kunde' mit derselben Kundenkennung. Jede Änderung (auch kunde → alle, eine
// Ausweitung auf alle Portal-Kunden) nimmt die Freigabe zurück; neu freigeben braucht know.portal.
// In einem UPDATE sehen `visibility`/`customer_central_id` rechts noch die ALTEN Werte.
function keepPortalSql(visParam, centralParam) {
  return `portal_visible AND ((${visParam} = 'alle' AND visibility = 'alle')
          OR (${visParam} = 'kunde' AND visibility = 'kunde' AND ${centralParam}::text IS NOT NULL AND customer_central_id IS NOT DISTINCT FROM ${centralParam}::text))`;
}

// Weicht der Arbeitsstand von der freigegebenen Fassung ab? (Hinweis „Änderungen seit Freigabe“.)
function portalChanged(row) {
  if (!row || !row.portal_visible || !row.portal_released_at) return false;
  const norm = (v) => JSON.stringify(steps(v));
  return (
    String(row.title || "") !== String(row.portal_title || "") ||
    String(row.category || "") !== String(row.portal_category || "") ||
    String(row.template || "") !== String(row.portal_template || "") ||
    String(row.context || "") !== String(row.portal_context || "") ||
    norm(row.solution_steps) !== norm(row.portal_steps)
  );
}

// deps: { pool, handbook: () => Handbuch-Objekt (lib/handbook.js), uploadDir,
//         streamEntryPdf(res, entry, attachmentNames), apiSecret, contextSecret }
function createCustomerPortalRouter({ pool, handbook, uploadDir, streamEntryPdf, apiSecret = process.env.PORTAL_API_SECRET || "", contextSecret = process.env.PORTAL_CONTEXT_SECRET || "" }) {
  const router = express.Router();
  // async-Handler an einem Router umhüllt der app.get-Wrapper in server.js nicht -- ohne das bliebe
  // eine Anfrage bei einem Datenbankfehler hängen (Review portal-inhalte).
  const wrap = (h) => (req, res, next) => Promise.resolve(h(req, res, next)).catch(next);

  router.use((req, res, next) => {
    if (!secretOk(req, apiSecret)) return res.status(404).end();
    res.set("Cache-Control", "no-store");
    next();
  });

  function ctxOf(req) {
    if (!contextSecret) return null;
    return portalContext.verify(req.header("X-Portal-Context"), contextSecret);
  }

  function entryId(raw) {
    const s = String(raw || "");
    return /^[1-9]\d{0,9}$/.test(s) && Number(s) <= 2147483647 ? Number(s) : null;
  }

  async function visibleEntry(ctx, id) {
    const { rows } = await pool.query(
      `SELECT id, portal_title AS title, portal_category AS category, portal_template AS template,
              portal_context AS context, portal_steps AS solution_steps, visibility, portal_released_at AS updated_at
         FROM entries WHERE id = $1 AND ${visibleEntrySql("$2")}`,
      [id, ctx.customerCentralId]
    );
    return rows[0] || null;
  }

  router.get("/entries", wrap(async (req, res) => {
    const ctx = ctxOf(req);
    if (!ctx) return res.status(404).end();
    const q = String(req.query.q || "").trim().slice(0, SEARCH_MAX);
    const params = [ctx.customerCentralId];
    let where = visibleEntrySql("$1");
    if (q) {
      // Nur Felder, die der Kunde auch sieht (Titel, Beschreibung, Schritte) -- nie Schlagwörter oder
      // Kundennamen (search_tsv/search_text enthalten beides). Platzhalter der Eingabe entschärft.
      params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      where += ` AND (portal_title ILIKE $2 ESCAPE '\\' OR portal_context ILIKE $2 ESCAPE '\\' OR coalesce(jsonb_text_array_join(portal_steps), '') ILIKE $2 ESCAPE '\\')`;
    }
    params.push(LIST_LIMIT);
    const { rows } = await pool.query(
      `SELECT id, portal_title AS title, portal_category AS category, visibility, portal_released_at AS updated_at
         FROM entries WHERE ${where} ORDER BY lower(portal_title) ASC LIMIT $${params.length}`,
      params
    );
    res.json({
      entries: rows.map((r) => ({ id: r.id, title: r.title, category: r.category, forYou: r.visibility === "kunde", updatedAt: r.updated_at })),
    });
  }));

  router.get("/entries/:id", wrap(async (req, res) => {
    const ctx = ctxOf(req);
    const id = entryId(req.params.id);
    if (!ctx || !id) return res.status(404).end();
    const e = await visibleEntry(ctx, id);
    if (!e) return res.status(404).end();
    const atts = await pool.query(
      "SELECT id, original_name, size_bytes FROM attachments WHERE entry_id = $1 AND portal_visible = true ORDER BY created_at",
      [e.id]
    );
    res.json({
      id: e.id,
      title: e.title,
      category: e.category,
      template: e.template,
      context: e.context || "",
      steps: steps(e.solution_steps),
      updatedAt: e.updated_at,
      attachments: atts.rows.map((a) => ({ id: a.id, name: a.original_name, size: Number(a.size_bytes) || 0 })),
    });
  }));

  router.get("/entries/:id/pdf", wrap(async (req, res) => {
    const ctx = ctxOf(req);
    const id = entryId(req.params.id);
    if (!ctx || !id) return res.status(404).end();
    const e = await visibleEntry(ctx, id);
    if (!e) return res.status(404).end();
    const atts = await pool.query("SELECT original_name FROM attachments WHERE entry_id = $1 AND portal_visible = true ORDER BY created_at", [e.id]);
    await streamEntryPdf(res, e, atts.rows.map((a) => a.original_name));
  }));

  router.get("/attachments/:id", wrap(async (req, res) => {
    const ctx = ctxOf(req);
    const id = entryId(req.params.id);
    if (!ctx || !id) return res.status(404).end();
    // Anhang UND Eintrag in einer Abfrage: eigener Schalter am Anhang, Sichtbarkeit des Eintrags.
    const { rows } = await pool.query(
      `SELECT a.filename, a.original_name FROM attachments a JOIN entries e ON e.id = a.entry_id
        WHERE a.id = $1 AND a.portal_visible = true AND ${visibleEntrySql("$2", "e.")}`,
      [id, ctx.customerCentralId]
    );
    if (!rows.length) return res.status(404).end();
    const file = path.join(typeof uploadDir === "function" ? uploadDir() : uploadDir, path.basename(rows[0].filename));
    // Immer als Download, nie inline (wie tickets' Portal-Anhänge).
    res.set("Content-Type", "application/octet-stream");
    res.set("X-Content-Type-Options", "nosniff");
    res.download(file, rows[0].original_name, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  }));

  async function enabledChapters() {
    const hb = handbook();
    const { rows } = await pool.query("SELECT slug FROM handbook_portal");
    const enabled = new Set(rows.map((r) => r.slug));
    return hb.chapters.filter((c) => c.audience === "kunde" && enabled.has(c.slug));
  }

  router.get("/handbuch", wrap(async (req, res) => {
    if (!ctxOf(req)) return res.status(404).end();
    const chapters = await enabledChapters();
    res.json({ chapters: chapters.map((c) => ({ slug: c.slug, title: c.title, summary: c.summary })) });
  }));

  router.get("/handbuch/:slug", wrap(async (req, res) => {
    if (!ctxOf(req)) return res.status(404).end();
    const slug = String(req.params.slug || "");
    const chapter = (await enabledChapters()).find((c) => c.slug === slug);
    if (!chapter) return res.status(404).end();
    res.json({ slug: chapter.slug, title: chapter.title, summary: chapter.summary, html: chapter.html });
  }));

  router.use((req, res) => res.status(404).end());
  return router;
}

module.exports = { createCustomerPortalRouter, visibleEntrySql, releaseSnapshotSql, portalChanged, keepPortalSql };
