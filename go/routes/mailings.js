// Mailings: a template + a recipient list. Round 1 produces per-recipient HTML snippets and a ZIP;
// the status/sent_at/from_address columns are pre-built for the later SMTP round but stay inert.
const archiver = require("archiver");
const { pool, newToken } = require("../lib/db");
const { sharedCustomersProxy } = require("../lib/customers");
const { trashClause, guardRow, hiddenIds, presentRow } = require("../lib/customer-trash");
const { renderMailing, recipientUrls, parseRecipientsCsv } = require("../lib/render");
const { BASE_URL, currentUser, randomCode, parseIntOrNull, trimOrNull } = require("../lib/util");

// Builds the carrier maps renderMailing needs, resolving every {{link:code}} / {{image:token}} /
// {{file:token}} named in the template plus the mailing's own pixel.
async function buildContext(mailing) {
  const body = mailing.body_html || "";
  const linkCodes = [...body.matchAll(/\{\{\s*link:([A-Za-z0-9_-]+)\s*\}\}/g)].map((m) => m[1]);
  const imageTokens = [...body.matchAll(/\{\{\s*image:([A-Za-z0-9_-]+)\s*\}\}/g)].map((m) => m[1]);
  const fileTokens = [...body.matchAll(/\{\{\s*file:([A-Za-z0-9_-]+)\s*\}\}/g)].map((m) => m[1]);
  const linksByCode = new Map();
  if (linkCodes.length) {
    const { rows } = await pool.query("SELECT short_code FROM links WHERE short_code = ANY($1)", [linkCodes]);
    rows.forEach((r) => linksByCode.set(r.short_code, r));
  }
  const imagesByToken = new Map();
  if (imageTokens.length) {
    const { rows } = await pool.query("SELECT token, ext FROM images WHERE token = ANY($1)", [imageTokens]);
    rows.forEach((r) => imagesByToken.set(r.token, r));
  }
  const filesByToken = new Map();
  if (fileTokens.length) {
    const { rows } = await pool.query("SELECT token, filename FROM files WHERE token = ANY($1)", [fileTokens]);
    rows.forEach((r) => filesByToken.set(r.token, r));
  }
  let pixelToken = null;
  if (mailing.pixel_id) {
    const { rows } = await pool.query("SELECT token FROM pixels WHERE id = $1", [mailing.pixel_id]);
    if (rows[0]) pixelToken = rows[0].token;
  }
  return { baseUrl: BASE_URL, pixelToken, linksByCode, imagesByToken, filesByToken };
}

// Zelle fuer empfaenger.csv: Trennzeichen raus, und ein Wert, der mit = + - @ beginnt, bekommt
// ein fuehrendes Hochkomma — Excel/LibreOffice werten ihn sonst als Formel aus (CSV-Injektion
// ueber importierte Empfaengernamen).
function csvCell(c) {
  const v = String(c).replace(/;/g, ",").replace(/[\r\n]+/g, " ");
  return /^[=+\-@\t]/.test(v) ? `'${v}` : v;
}

// Für Unterrouten eines Mailings (Empfänger): gehört es einem Kunden im Papierkorb, 404 mit Hinweis.
// Ein unbekanntes Mailing lässt die Route selbst mit ihrer eigenen Meldung scheitern.
async function mailingVisible(id, res) {
  const { rows } = await pool.query("SELECT customer_central_id FROM mailings WHERE id = $1", [id]);
  if (!rows[0]) return true;
  return guardRow(rows[0], await sharedCustomersProxy().trashedIds(), res);
}

function mount(app) {
  app.get("/api/mailings", async (req, res) => {
    const archived = req.query.archived === "1";
    // Mailings von Kunden im zentralen Papierkorb erscheinen nicht (lib/customer-trash.js), die
    // inaktiver Kunden nur mit ?inactive=1.
    const proxy = sharedCustomersProxy();
    const dir = await proxy.directory();
    const trash = trashClause(hiddenIds(await proxy.trashedIds(), dir, req.query.inactive === "1"), 1, "m.customer_central_id");
    const { rows } = await pool.query(
      `SELECT m.*, (SELECT COUNT(*)::int FROM mailing_recipients r WHERE r.mailing_id = m.id) AS recipient_count,
         (SELECT COUNT(*)::int FROM hits h JOIN mailing_recipients r ON r.id = h.recipient_id WHERE r.mailing_id = m.id AND h.event='open' AND h.is_bot=false) AS open_count
       FROM mailings m WHERE m.archived_at IS ${archived ? "NOT" : ""} NULL AND ${trash.sql} ORDER BY m.created_at DESC`,
      trash.params
    );
    res.json({ items: rows.map((r) => presentRow(r, dir)) });
  });

  app.post("/api/mailings", async (req, res) => {
    const b = req.body || {};
    const name = String(b.name || "").trim();
    if (!name) return res.status(400).json({ error: "Name ist erforderlich" });
    const campaignId = parseIntOrNull(b.campaign_id);
    const user = currentUser(req);
    const m = await pool.query(
      `INSERT INTO mailings (name, subject, body_html, campaign_id, customer_central_id, customer_name, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [name, trimOrNull(b.subject), String(b.body_html || ""), campaignId, trimOrNull(b.customer_central_id), trimOrNull(b.customer_name), user]
    );
    const mailing = m.rows[0];
    // Auto-create the mailing's open-tracking pixel.
    const px = await pool.query(
      "INSERT INTO pixels (name, token, created_by, campaign_id, customer_central_id, customer_name, mailing_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [`Mailing: ${name}`, newToken(), user, campaignId, trimOrNull(b.customer_central_id), trimOrNull(b.customer_name), mailing.id]
    );
    await pool.query("UPDATE mailings SET pixel_id = $1 WHERE id = $2", [px.rows[0].id, mailing.id]);
    mailing.pixel_id = px.rows[0].id;
    res.status(201).json({ item: mailing });
  });

  app.get("/api/mailings/:id", async (req, res) => {
    const { rows } = await pool.query("SELECT * FROM mailings WHERE id = $1", [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    if (!guardRow(rows[0], await sharedCustomersProxy().trashedIds(), res)) return;
    res.json({ item: rows[0] });
  });

  app.patch("/api/mailings/:id", async (req, res) => {
    const b = req.body || {};
    const cur = await pool.query("SELECT * FROM mailings WHERE id = $1", [req.params.id]);
    if (cur.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    const old = cur.rows[0];
    const set = {
      name: b.name !== undefined ? String(b.name).trim() || old.name : old.name,
      subject: b.subject !== undefined ? trimOrNull(b.subject) : old.subject,
      body_html: b.body_html !== undefined ? String(b.body_html) : old.body_html,
      from_address: b.from_address !== undefined ? trimOrNull(b.from_address) : old.from_address,
      campaign_id: b.campaign_id !== undefined ? parseIntOrNull(b.campaign_id) : old.campaign_id,
      customer_central_id: b.customer_central_id !== undefined ? trimOrNull(b.customer_central_id) : old.customer_central_id,
      customer_name: b.customer_name !== undefined ? trimOrNull(b.customer_name) : old.customer_name,
    };
    const keys = Object.keys(set);
    const { rows } = await pool.query(
      `UPDATE mailings SET ${keys.map((k, n) => `${k} = $${n + 1}`).join(", ")} WHERE id = $${keys.length + 1} RETURNING *`,
      [...keys.map((k) => set[k]), req.params.id]
    );
    res.json({ item: rows[0] });
  });

  app.post("/api/mailings/:id/archive", async (req, res) => {
    const { rows } = await pool.query("UPDATE mailings SET archived_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING *", [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ item: rows[0] });
  });
  app.post("/api/mailings/:id/restore", async (req, res) => {
    const { rows } = await pool.query("UPDATE mailings SET archived_at = NULL WHERE id = $1 RETURNING *", [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    res.json({ item: rows[0] });
  });
  app.delete("/api/mailings/:id", async (req, res) => {
    const { rowCount } = await pool.query("DELETE FROM mailings WHERE id = $1", [req.params.id]);
    if (rowCount === 0) return res.status(404).json({ error: "Nicht gefunden" });
    res.status(204).end();
  });

  // ---- recipients ----
  app.get("/api/mailings/:id/recipients", async (req, res) => {
    if (!(await mailingVisible(req.params.id, res))) return;
    const { rows } = await pool.query(
      `SELECT r.*, (SELECT COUNT(*)::int FROM hits h WHERE h.recipient_id = r.id AND h.event='open' AND h.is_bot=false) AS opens,
         (SELECT COUNT(*)::int FROM hits h WHERE h.recipient_id = r.id AND h.event='click' AND h.is_bot=false) AS clicks
       FROM mailing_recipients r WHERE r.mailing_id = $1 ORDER BY r.id`,
      [req.params.id]
    );
    res.json({ items: rows });
  });

  app.post("/api/mailings/:id/recipients", async (req, res) => {
    const m = await pool.query("SELECT id, customer_central_id FROM mailings WHERE id = $1", [req.params.id]);
    if (m.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    if (!guardRow(m.rows[0], await sharedCustomersProxy().trashedIds(), res)) return;
    const { recipients, errors } = parseRecipientsCsv((req.body || {}).csv || "");
    // „Bereits vorhanden" wird jetzt wirklich geprüft (gleiche Adresse schon im Mailing oder doppelt
    // in der CSV) — vorher meldete jeder Insert-Fehler das, während echte Dubletten mangels
    // Eindeutigkeitsregel still doppelt angelegt wurden (Audit A6).
    const existing = await pool.query("SELECT lower(email) AS email FROM mailing_recipients WHERE mailing_id = $1", [req.params.id]);
    const seen = new Set(existing.rows.map((row) => row.email));
    let added = 0;
    for (const r of recipients) {
      const key = String(r.email).toLowerCase();
      if (seen.has(key)) {
        errors.push({ line: 0, message: `Bereits vorhanden: ${r.email}` });
        continue;
      }
      let saved = false;
      // Zwei Versuche: ein 23505 kann hier nur noch eine Token-Kollision sein — dann neuer Token.
      for (let attempt = 0; attempt < 2 && !saved; attempt++) {
        try {
          await pool.query(
            "INSERT INTO mailing_recipients (mailing_id, email, name, fields, token) VALUES ($1,$2,$3,$4,$5)",
            [req.params.id, r.email, r.name || null, JSON.stringify(r.fields || {}), randomCode(12)]
          );
          saved = true;
        } catch (err) {
          if (err && err.code === "23505" && attempt === 0) continue;
          console.error("mailing recipient insert failed", err);
          break;
        }
      }
      if (saved) {
        seen.add(key);
        added++;
      } else {
        errors.push({ line: 0, message: `Konnte nicht gespeichert werden: ${r.email}` });
      }
    }
    res.status(201).json({ added, errors });
  });

  app.delete("/api/mailings/:id/recipients/:rid", async (req, res) => {
    const { rowCount } = await pool.query("DELETE FROM mailing_recipients WHERE id = $1 AND mailing_id = $2", [req.params.rid, req.params.id]);
    if (rowCount === 0) return res.status(404).json({ error: "Nicht gefunden" });
    res.status(204).end();
  });

  // Recipient timeline + forwarded-suspected heuristic.
  app.get("/api/mailings/:id/recipient/:rid", async (req, res) => {
    if (!(await mailingVisible(req.params.id, res))) return;
    const r = await pool.query("SELECT * FROM mailing_recipients WHERE id = $1 AND mailing_id = $2", [req.params.rid, req.params.id]);
    if (r.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    const hits = await pool.query(
      `SELECT id, carrier_type, event, occurred_at, country, region, city, os, browser, device_type, email_client, is_bot, bot_reason, proxied
       FROM hits WHERE recipient_id = $1 ORDER BY occurred_at`,
      [req.params.rid]
    );
    const real = hits.rows.filter((h) => !h.is_bot);
    let forwarded = false;
    for (let i = 1; i < real.length; i++) {
      const a = real[0];
      const b = real[i];
      if ((a.country && b.country && a.country !== b.country) || (a.os && b.os && (a.os !== b.os || a.browser !== b.browser))) forwarded = true;
    }
    res.json({ recipient: r.rows[0], hits: hits.rows, forwarded_suspected: forwarded });
  });

  // Preview a single recipient's rendered HTML (first recipient unless ?rid= given).
  app.post("/api/mailings/:id/preview", async (req, res) => {
    const m = await pool.query("SELECT * FROM mailings WHERE id = $1", [req.params.id]);
    if (m.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    if (!guardRow(m.rows[0], await sharedCustomersProxy().trashedIds(), res)) return;
    const rid = parseIntOrNull((req.body || {}).rid);
    const rq = rid
      ? await pool.query("SELECT * FROM mailing_recipients WHERE id = $1 AND mailing_id = $2", [rid, req.params.id])
      : await pool.query("SELECT * FROM mailing_recipients WHERE mailing_id = $1 ORDER BY id LIMIT 1", [req.params.id]);
    const real = rq.rows[0] || { email: "beispiel@kunde.de", name: "Beispiel", fields: {} };
    // Felder des echten Empfaengers fuer die Anzeige, aber nie sein Token: die Vorschau laedt
    // Bilder/Links in der Oberflaeche, jeder Abruf mit ?r=<Token> zaehlte sonst als Treffer
    // dieses Empfaengers (falsche Oeffnungen/Klicks in seiner Zeitleiste).
    const recipient = { ...real, token: "VORSCHAU" };
    const ctx = await buildContext(m.rows[0]);
    const { html, unknown } = renderMailing({ ...ctx, bodyHtml: m.rows[0].body_html, recipient, preview: true });
    res.json({ html, unknown, subject: m.rows[0].subject || "" });
  });

  // Per-recipient HTML + a recipients.csv, streamed as a ZIP.
  app.get("/api/mailings/:id/export.zip", async (req, res) => {
    const m = await pool.query("SELECT * FROM mailings WHERE id = $1", [req.params.id]);
    if (m.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    if (!guardRow(m.rows[0], await sharedCustomersProxy().trashedIds(), res)) return;
    const recipients = (await pool.query("SELECT * FROM mailing_recipients WHERE mailing_id = $1 ORDER BY id", [req.params.id])).rows;
    const ctx = await buildContext(m.rows[0]);
    res.set("Content-Type", "application/zip");
    res.set("Content-Disposition", `attachment; filename="mailing-${req.params.id}.zip"`);
    const zip = archiver("zip", { zlib: { level: 9 } });
    zip.on("error", () => res.status(500).end());
    zip.pipe(res);
    const csvRows = ["email;name;token;pixel_url;links"];
    recipients.forEach((recipient, idx) => {
      const { html } = renderMailing({ ...ctx, bodyHtml: m.rows[0].body_html, recipient });
      const safe = String(recipient.email).replace(/[^\w.@-]+/g, "_");
      zip.append(html, { name: `${String(idx + 1).padStart(3, "0")}-${safe}.html` });
      const urls = recipientUrls({ ...ctx, recipient });
      csvRows.push([recipient.email, recipient.name || "", recipient.token, urls.pixel || "", Object.values(urls.links).join(" ")].map(csvCell).join(";"));
    });
    zip.append("﻿" + csvRows.join("\r\n"), { name: "empfaenger.csv" });
    zip.finalize();
  });
}

module.exports = { mount, buildContext, csvCell };
