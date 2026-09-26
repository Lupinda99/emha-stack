// CRUD for the five carrier types. Links/pixels/sites are JSON; images/files take a raw body.
// All list endpoints share one query builder so search/filter/sort/archived behave identically.
const express = require("express");
const path = require("path");
const QRCode = require("qrcode");
const { pool, newToken } = require("../lib/db");
const { CARRIER_TABLE } = require("../lib/hits");
const { sniffImage, imageDimensions, saveUpload, deleteUpload, totalUploadBytes, MAX_IMAGE, MAX_FILE, QUOTA_BYTES } = require("../lib/uploads");
const { sharedCustomersProxy } = require("../lib/customers");
const { trashClause, guardRow, hiddenIds, presentRow, TRASH_MESSAGE } = require("../lib/customer-trash");
const { BASE_URL, RESERVED_CODES, CODE_RE, currentUser, isValidTargetUrl, isValidHttpsUrl, randomCode, parseIntOrNull, trimOrNull } = require("../lib/util");
const { hashPassword, sanitizeRules } = require("../lib/link-security");
const linkHealth = require("../lib/link-health");
const { rateLimit } = require("../lib/ratelimit");
// „Jetzt prüfen“ löst eine ausgehende Anfrage aus — gedrosselt (10 je Minute und Adresse).
const healthCheckLimit = rateLimit(10);

function urlFor(type, row) {
  if (type === "link") return { short_url: `${BASE_URL}/${row.short_code}` };
  if (type === "pixel") return { pixel_url: `${BASE_URL}/px/${row.token}.png` };
  if (type === "image") return { image_url: `${BASE_URL}/i/${row.token}.${row.ext}` };
  if (type === "file") return { file_url: `${BASE_URL}/f/${row.token}/${encodeURIComponent(row.filename)}` };
  if (type === "site") return { snippet: `<script src="${BASE_URL}/t.js" data-site="${row.site_key}" defer></script>` };
  return {};
}
// Nie den Passwort-Hash nach aussen geben (Bauregel: nichts Sensibles in oeffentlichen/normalen
// Antworten) — der Editor bekommt stattdessen nur password_set, wie das Muster fuer Secret-Felder
// in settings/public/app.js ("gespeichert — leer lassen = unveraendert").
function decorate(type, row) {
  if (type !== "link") return { ...row, ...urlFor(type, row) };
  const { password_hash, ...rest } = row;
  return { ...rest, ...urlFor(type, row), password_set: Boolean(password_hash) };
}

// Ablehnender Schritt vor dem Speichern (Audit A6): eine mitgeschickte Kundenkennung muss im
// Kundenstamm existieren und darf nicht im Papierkorb liegen. Ist der Kundenstamm nicht
// erreichbar (exists() = null), bleibt es beim bisherigen Verhalten — sonst ließe sich ohne
// Kundenstamm gar nichts mehr anlegen. Rückgabe: Fehlermeldung oder null.
async function customerError(centralId) {
  const id = trimOrNull(centralId);
  if (!id) return null;
  const proxy = sharedCustomersProxy();
  if ((await proxy.trashedIds()).has(String(id))) return TRASH_MESSAGE;
  const known = await proxy.exists(id);
  if (known === false) return "Unbekannter Kunde.";
  return null;
}

// Für ändernde Routen per :id (PATCH, archivieren, wiederherstellen, löschen): unbekannt → 404,
// Kunde im Papierkorb → 404 mit Hinweis. Liefert die Zeile oder null (Antwort ist gesendet).
async function loadGuarded(type, req, res) {
  const { rows } = await pool.query(`SELECT * FROM ${CARRIER_TABLE[type]} WHERE id = $1`, [parseIntOrNull(req.params.id)]);
  if (rows.length === 0) {
    res.status(404).json({ error: "Nicht gefunden" });
    return null;
  }
  if (!guardRow(rows[0], await sharedCustomersProxy().trashedIds(), res)) return null;
  return rows[0];
}

async function campaignExists(id) {
  if (id == null) return true;
  const { rows } = await pool.query("SELECT 1 FROM campaigns WHERE id = $1", [id]);
  return rows.length > 0;
}

// Seitenbildung der Listen (Audit A6): Standard 100, höchstens 500 Zeilen je Abruf.
function pageParams(query) {
  const limit = Math.min(Math.max(parseIntOrNull(query.limit) || 100, 1), 500);
  const offset = Math.max(parseIntOrNull(query.offset) || 0, 0);
  return { limit, offset };
}

// Generic list with search (q), campaign/customer/creator filters, archived toggle, sort.
// Serverseitig seitenweise; Trefferzahlen werden nur für die Zeilen der Seite gezählt (LATERAL),
// nicht per LEFT JOIN über alle Treffer aller Träger — außer beim Sortieren nach Treffern, wo die
// Zahl selbst die Reihenfolge bestimmt.
async function listCarrier(type, req, res) {
  const table = CARRIER_TABLE[type];
  const where = [];
  const params = [];
  let i = 1;
  const archived = req.query.archived === "1";
  where.push(archived ? "c.archived_at IS NOT NULL" : "c.archived_at IS NULL");
  if (req.query.q) {
    const cols = type === "link" ? ["short_code", "title", "target_url"] : ["name"];
    where.push("(" + cols.map((col) => `c.${col} ILIKE $${i}`).join(" OR ") + ")");
    params.push(`%${req.query.q}%`);
    i++;
  }
  if (parseIntOrNull(req.query.campaign_id) != null) {
    where.push(`c.campaign_id = $${i++}`);
    params.push(parseIntOrNull(req.query.campaign_id));
  }
  if (parseIntOrNull(req.query.customer_id) != null) {
    // Alte Integer-Spalte, kam bisher aus doku — für Altdaten filterbar, wird nicht mehr beschrieben.
    where.push(`c.customer_id = $${i++}`);
    params.push(parseIntOrNull(req.query.customer_id));
  }
  if (req.query.customer_central_id) {
    where.push(`c.customer_central_id = $${i++}`);
    params.push(String(req.query.customer_central_id));
  }
  if (req.query.created_by) {
    where.push(`c.created_by = $${i++}`);
    params.push(req.query.created_by);
  }
  // Träger von Kunden im zentralen Papierkorb erscheinen in keiner Liste (lib/customer-trash.js),
  // die inaktiver Kunden nur mit ?inactive=1 oder gewähltem Kunden.
  const proxy = sharedCustomersProxy();
  const dir = await proxy.directory();
  const includeInactive = req.query.inactive === "1" || Boolean(req.query.customer_central_id);
  const trash = trashClause(hiddenIds(await proxy.trashedIds(), dir, includeInactive), i, "c.customer_central_id");
  where.push(trash.sql);
  params.push(...trash.params);
  i = trash.next;
  const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";
  const { limit, offset } = pageParams(req.query);
  const total = (await pool.query(`SELECT COUNT(*)::int AS n FROM ${table} c ${whereSql}`, params)).rows[0].n;
  const typeIdx = i;
  const limitIdx = i + 1;
  const offsetIdx = i + 2;
  let sql;
  if (req.query.sort === "hits") {
    sql = `
      SELECT c.*, COUNT(h.id)::int AS hit_count, COUNT(DISTINCT h.visitor_id)::int AS unique_count
      FROM ${table} c
      LEFT JOIN hits h ON h.carrier_type = $${typeIdx} AND h.carrier_id = c.id AND h.is_bot = false
      ${whereSql}
      GROUP BY c.id ORDER BY hit_count DESC, c.id DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}`;
  } else {
    const order = req.query.sort === "name" ? (type === "link" ? "c.short_code, c.id" : "c.name, c.id") : "c.created_at DESC, c.id DESC";
    const pageOrder = req.query.sort === "name" ? (type === "link" ? "p.short_code, p.id" : "p.name, p.id") : "p.created_at DESC, p.id DESC";
    sql = `
      WITH p AS (SELECT c.* FROM ${table} c ${whereSql} ORDER BY ${order} LIMIT $${limitIdx} OFFSET $${offsetIdx})
      SELECT p.*, COALESCE(h.hit_count, 0) AS hit_count, COALESCE(h.unique_count, 0) AS unique_count
      FROM p
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS hit_count, COUNT(DISTINCT visitor_id)::int AS unique_count
        FROM hits WHERE carrier_type = $${typeIdx} AND carrier_id = p.id AND is_bot = false
      ) h ON true
      ORDER BY ${pageOrder}`;
  }
  const { rows } = await pool.query(sql, [...params, type, limit, offset]);
  res.json({ items: rows.map((r) => decorate(type, presentRow(r, dir))), total, limit, offset });
}

async function archiveCarrier(type, req, res) {
  const table = CARRIER_TABLE[type];
  if (!(await loadGuarded(type, req, res))) return;
  const { rows } = await pool.query(`UPDATE ${table} SET archived_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING *`, [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
  res.json({ item: decorate(type, rows[0]) });
}
async function restoreCarrier(type, req, res) {
  const table = CARRIER_TABLE[type];
  if (!(await loadGuarded(type, req, res))) return;
  const { rows } = await pool.query(`UPDATE ${table} SET archived_at = NULL WHERE id = $1 RETURNING *`, [req.params.id]);
  if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
  res.json({ item: decorate(type, rows[0]) });
}
// Erst die Datenbank, dann die Datei (Audit A6): vorher verschwand die Upload-Datei auch dann,
// wenn das DELETE scheiterte. Die Treffer des Trägers gehen in derselben Transaktion mit — sie
// hingen sonst verwaist ohne Träger in der Tabelle (die Oberfläche sagt das in der Rückfrage).
async function deleteCarrier(type, req, res) {
  const table = CARRIER_TABLE[type];
  const row = await loadGuarded(type, req, res);
  if (!row) return;
  const client = await pool.connect();
  let storagePath = null;
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM hits WHERE carrier_type = $1 AND carrier_id = $2", [type, row.id]);
    const del = await client.query(`DELETE FROM ${table} WHERE id = $1 RETURNING *`, [row.id]);
    if (del.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Nicht gefunden" });
    }
    storagePath = del.rows[0].storage_path || null;
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  if ((type === "image" || type === "file") && storagePath) deleteUpload(storagePath);
  res.status(204).end();
}

// Validierung der neuen Link-Felder (Ausbau 2026-09-24 Paket H) als eigener, ablehnender Schritt
// vor dem Persistieren (Bauregel 16) — für POST und PATCH gleichermaßen. `old` liefert die
// bisherigen Werte für PATCH (undefined-Felder bleiben unverändert); bei POST ist `old` {}.
function parseLinkExtras(b, old = {}) {
  const out = {};
  if (b.password !== undefined) {
    const pw = typeof b.password === "string" ? b.password : "";
    if (!pw) {
      out.password_hash = null; // leer = kein Passwort (mehr)
    } else {
      if (pw.length < 4 || pw.length > 200) return { error: "Passwort muss 4–200 Zeichen lang sein." };
      out.password_hash = hashPassword(pw);
    }
  } else {
    out.password_hash = old.password_hash ?? null;
  }
  if (b.click_limit !== undefined) {
    if (b.click_limit === null || b.click_limit === "") {
      out.click_limit = null;
    } else {
      const n = parseIntOrNull(b.click_limit);
      if (n === null || n < 1) return { error: "Klick-Limit muss eine positive Zahl sein." };
      out.click_limit = n;
    }
  } else {
    out.click_limit = old.click_limit ?? null;
  }
  out.og_title = b.og_title !== undefined ? trimOrNull(b.og_title, 200) : (old.og_title ?? null);
  out.og_description = b.og_description !== undefined ? trimOrNull(b.og_description, 500) : (old.og_description ?? null);
  if (b.og_image_url !== undefined) {
    const url = trimOrNull(b.og_image_url, 2048);
    if (url && !isValidHttpsUrl(url)) return { error: "Vorschaubild-URL muss mit https:// beginnen und gültig sein." };
    out.og_image_url = url;
  } else {
    out.og_image_url = old.og_image_url ?? null;
  }
  if (b.rules !== undefined) {
    const { rules, error } = sanitizeRules(b.rules);
    if (error) return { error };
    out.rules = rules;
  } else {
    out.rules = old.rules ?? [];
  }
  out.weekly_report = b.weekly_report !== undefined ? Boolean(b.weekly_report) : Boolean(old.weekly_report);
  return { value: out };
}

function mount(app) {
  // ---------- LINKS ----------
  app.get("/api/links", (req, res) => listCarrier("link", req, res));
  app.post("/api/links", async (req, res) => {
    const b = req.body || {};
    const targetUrl = String(b.target_url || "").trim();
    if (!isValidTargetUrl(targetUrl)) return res.status(400).json({ error: "Ziel-URL muss mit http:// oder https:// beginnen und gültig sein." });
    let code = String(b.custom_code || "").trim();
    if (code) {
      if (!CODE_RE.test(code)) return res.status(400).json({ error: "Eigener Code darf nur Buchstaben, Zahlen, - und _ enthalten (3–32 Zeichen)." });
      if (RESERVED_CODES.has(code.toLowerCase())) return res.status(400).json({ error: `"${code}" ist reserviert, bitte einen anderen Code wählen.` });
      const ex = await pool.query("SELECT 1 FROM links WHERE short_code = $1", [code]);
      if (ex.rows.length) return res.status(409).json({ error: "Dieser Code ist bereits vergeben." });
    } else {
      for (let n = 0; n < 10 && !code; n++) {
        const c = randomCode();
        const ex = await pool.query("SELECT 1 FROM links WHERE short_code = $1", [c]);
        if (!ex.rows.length) code = c;
      }
      if (!code) return res.status(500).json({ error: "Konnte keinen freien Code finden" });
    }
    let capture = String(b.capture_mode || "").trim();
    if (b.gps_enabled === true) capture = "gps";
    if (!["redirect", "beacon", "gps"].includes(capture)) capture = "redirect";
    const campaignId = parseIntOrNull(b.campaign_id);
    if (!(await campaignExists(campaignId))) return res.status(400).json({ error: "Unbekannte Kampagne." });
    const custErr = await customerError(b.customer_central_id);
    if (custErr) return res.status(400).json({ error: custErr });
    const expiresAt = b.expires_at ? new Date(b.expires_at) : null;
    const extras = parseLinkExtras(b, {});
    if (extras.error) return res.status(400).json({ error: extras.error });
    const x = extras.value;
    const { rows } = await pool.query(
      `INSERT INTO links (short_code, target_url, title, capture_mode, utm_source, utm_medium, utm_campaign, utm_term, utm_content, created_by, expires_at, campaign_id, customer_central_id, customer_name,
         password_hash, click_limit, og_title, og_description, og_image_url, rules, weekly_report)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
      [code, targetUrl, trimOrNull(b.title), capture, trimOrNull(b.utm_source), trimOrNull(b.utm_medium), trimOrNull(b.utm_campaign), trimOrNull(b.utm_term), trimOrNull(b.utm_content),
        currentUser(req), expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt.toISOString() : null, campaignId, trimOrNull(b.customer_central_id), trimOrNull(b.customer_name),
        x.password_hash, x.click_limit, x.og_title, x.og_description, x.og_image_url, JSON.stringify(x.rules), x.weekly_report]
    );
    res.status(201).json({ item: decorate("link", rows[0]) });
  });

  app.get("/api/links/:id", async (req, res) => {
    const { rows } = await pool.query("SELECT * FROM links WHERE id = $1", [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    if (!guardRow(rows[0], await sharedCustomersProxy().trashedIds(), res)) return;
    res.json({ item: decorate("link", rows[0]) });
  });

  app.patch("/api/links/:id", async (req, res) => {
    const b = req.body || {};
    const old = await loadGuarded("link", req, res);
    if (!old) return;
    if (b.customer_central_id !== undefined) {
      const custErr = await customerError(b.customer_central_id);
      if (custErr) return res.status(400).json({ error: custErr });
    }
    if (b.target_url !== undefined && !isValidTargetUrl(String(b.target_url))) return res.status(400).json({ error: "Ziel-URL ungültig." });
    if (b.expires_at && Number.isNaN(new Date(b.expires_at).getTime())) return res.status(400).json({ error: "Ablaufdatum ungültig." });
    let code = old.short_code;
    if (b.short_code !== undefined && b.short_code !== old.short_code) {
      code = String(b.short_code).trim();
      if (!CODE_RE.test(code)) return res.status(400).json({ error: "Code ungültig (3–32, nur A–Z 0–9 - _)." });
      if (RESERVED_CODES.has(code.toLowerCase())) return res.status(400).json({ error: `"${code}" ist reserviert.` });
      const ex = await pool.query("SELECT 1 FROM links WHERE short_code = $1 AND id <> $2", [code, req.params.id]);
      if (ex.rows.length) return res.status(409).json({ error: "Code bereits vergeben." });
    }
    let capture = old.capture_mode;
    if (b.capture_mode !== undefined && ["redirect", "beacon", "gps"].includes(String(b.capture_mode))) capture = String(b.capture_mode);
    const campaignId = b.campaign_id !== undefined ? parseIntOrNull(b.campaign_id) : old.campaign_id;
    if (b.campaign_id !== undefined && !(await campaignExists(campaignId))) return res.status(400).json({ error: "Unbekannte Kampagne." });
    const extras = parseLinkExtras(b, old);
    if (extras.error) return res.status(400).json({ error: extras.error });
    const x = extras.value;
    const set = {
      short_code: code,
      target_url: b.target_url !== undefined ? String(b.target_url).trim() : old.target_url,
      title: b.title !== undefined ? trimOrNull(b.title) : old.title,
      capture_mode: capture,
      utm_source: b.utm_source !== undefined ? trimOrNull(b.utm_source) : old.utm_source,
      utm_medium: b.utm_medium !== undefined ? trimOrNull(b.utm_medium) : old.utm_medium,
      utm_campaign: b.utm_campaign !== undefined ? trimOrNull(b.utm_campaign) : old.utm_campaign,
      utm_term: b.utm_term !== undefined ? trimOrNull(b.utm_term) : old.utm_term,
      utm_content: b.utm_content !== undefined ? trimOrNull(b.utm_content) : old.utm_content,
      expires_at: b.expires_at !== undefined ? (b.expires_at ? new Date(b.expires_at).toISOString() : null) : old.expires_at,
      campaign_id: campaignId,
      customer_central_id: b.customer_central_id !== undefined ? trimOrNull(b.customer_central_id) : old.customer_central_id,
      customer_name: b.customer_name !== undefined ? trimOrNull(b.customer_name) : old.customer_name,
      password_hash: x.password_hash,
      click_limit: x.click_limit,
      og_title: x.og_title,
      og_description: x.og_description,
      og_image_url: x.og_image_url,
      rules: JSON.stringify(x.rules),
      weekly_report: x.weekly_report,
    };
    const keys = Object.keys(set);
    const { rows } = await pool.query(
      `UPDATE links SET ${keys.map((k, n) => `${k} = $${n + 1}`).join(", ")} WHERE id = $${keys.length + 1} RETURNING *`,
      [...keys.map((k) => set[k]), req.params.id]
    );
    // Link-Gesundheit (G-6): neues Ziel → alter Befund gilt nicht mehr.
    if (set.target_url !== old.target_url) {
      await linkHealth.resetHealth(pool, rows[0].id);
      Object.assign(rows[0], { health_status: null, health_code: null, health_detail: null, health_checked_at: null, health_fail_count: 0, health_broken_since: null });
    }
    res.json({ item: decorate("link", rows[0]) });
  });

  // Link-Gesundheit (G-6): Ziel sofort prüfen statt auf den Tageslauf zu warten.
  app.post("/api/links/:id/health-check", healthCheckLimit, async (req, res) => {
    const link = await loadGuarded("link", req, res);
    if (!link) return;
    const result = await linkHealth.checkUrl(link.target_url);
    await linkHealth.recordResult(pool, link.id, result);
    const { rows } = await pool.query("SELECT * FROM links WHERE id = $1", [link.id]);
    res.json({ item: decorate("link", rows[0]), result });
  });

  app.post("/api/links/:id/archive", (req, res) => archiveCarrier("link", req, res));
  app.post("/api/links/:id/restore", (req, res) => restoreCarrier("link", req, res));
  app.delete("/api/links/:id", (req, res) => deleteCarrier("link", req, res));
  app.get("/api/links/:id/qr.png", async (req, res) => {
    const { rows } = await pool.query("SELECT short_code FROM links WHERE id = $1", [req.params.id]);
    if (rows.length === 0) return res.status(404).end();
    const buf = await QRCode.toBuffer(`${BASE_URL}/${rows[0].short_code}`, { type: "png", width: 320, margin: 1 });
    res.type("png").send(buf);
  });

  // ---------- PIXELS ----------
  app.get("/api/pixels", (req, res) => listCarrier("pixel", req, res));
  app.post("/api/pixels", async (req, res) => {
    const name = String((req.body || {}).name || "").trim();
    if (!name) return res.status(400).json({ error: "Name ist erforderlich" });
    const campaignId = parseIntOrNull(req.body.campaign_id);
    if (!(await campaignExists(campaignId))) return res.status(400).json({ error: "Unbekannte Kampagne." });
    const custErr = await customerError(req.body.customer_central_id);
    if (custErr) return res.status(400).json({ error: custErr });
    const { rows } = await pool.query(
      "INSERT INTO pixels (name, token, created_by, campaign_id, customer_central_id, customer_name) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *",
      [name, newToken(), currentUser(req), campaignId, trimOrNull(req.body.customer_central_id), trimOrNull(req.body.customer_name)]
    );
    res.status(201).json({ item: decorate("pixel", rows[0]) });
  });
  app.get("/api/pixels/:id", async (req, res) => {
    const { rows } = await pool.query("SELECT * FROM pixels WHERE id = $1", [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    if (!guardRow(rows[0], await sharedCustomersProxy().trashedIds(), res)) return;
    res.json({ item: decorate("pixel", rows[0]) });
  });
  app.post("/api/pixels/:id/archive", (req, res) => archiveCarrier("pixel", req, res));
  app.post("/api/pixels/:id/restore", (req, res) => restoreCarrier("pixel", req, res));
  app.delete("/api/pixels/:id", (req, res) => deleteCarrier("pixel", req, res));

  // ---------- SITES ----------
  app.get("/api/sites", (req, res) => listCarrier("site", req, res));
  app.post("/api/sites", async (req, res) => {
    const name = String((req.body || {}).name || "").trim();
    if (!name) return res.status(400).json({ error: "Name ist erforderlich" });
    const campaignId = parseIntOrNull(req.body.campaign_id);
    if (!(await campaignExists(campaignId))) return res.status(400).json({ error: "Unbekannte Kampagne." });
    const custErr = await customerError(req.body.customer_central_id);
    if (custErr) return res.status(400).json({ error: custErr });
    const { rows } = await pool.query(
      "INSERT INTO sites (name, domain, site_key, created_by, campaign_id, customer_central_id, customer_name) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [name, trimOrNull(req.body.domain), randomCode(16), currentUser(req), campaignId, trimOrNull(req.body.customer_central_id), trimOrNull(req.body.customer_name)]
    );
    res.status(201).json({ item: decorate("site", rows[0]) });
  });
  app.get("/api/sites/:id", async (req, res) => {
    const { rows } = await pool.query("SELECT * FROM sites WHERE id = $1", [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    if (!guardRow(rows[0], await sharedCustomersProxy().trashedIds(), res)) return;
    res.json({ item: decorate("site", rows[0]) });
  });
  app.post("/api/sites/:id/archive", (req, res) => archiveCarrier("site", req, res));
  app.post("/api/sites/:id/restore", (req, res) => restoreCarrier("site", req, res));
  app.delete("/api/sites/:id", (req, res) => deleteCarrier("site", req, res));

  // ---------- IMAGES (raw upload) ----------
  const rawImage = express.raw({ type: "*/*", limit: MAX_IMAGE + 1024 });
  app.get("/api/images", (req, res) => listCarrier("image", req, res));
  app.post("/api/images", rawImage, async (req, res) => {
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || buf.length === 0) return res.status(400).json({ error: "Keine Bilddaten" });
    if (buf.length > MAX_IMAGE) return res.status(413).json({ error: "Bild zu groß (max. 5 MB)" });
    const kind = sniffImage(buf);
    if (!kind) return res.status(400).json({ error: "Nur PNG, JPEG, GIF oder WebP erlaubt (kein SVG)." });
    if ((await totalUploadBytes(pool)) + buf.length > QUOTA_BYTES) return res.status(413).json({ error: "Speicherkontingent erschöpft." });
    const name = String(req.query.name || "").trim() || "Bild";
    const campaignId = parseIntOrNull(req.query.campaign_id);
    if (!(await campaignExists(campaignId))) return res.status(400).json({ error: "Unbekannte Kampagne." });
    const custErr = await customerError(req.query.customer_central_id);
    if (custErr) return res.status(400).json({ error: custErr });
    const token = newToken();
    const p = saveUpload("image", token, buf, kind.ext);
    const dim = imageDimensions(buf, kind.mime) || {};
    const { rows } = await pool.query(
      `INSERT INTO images (name, token, mime, ext, size_bytes, width, height, storage_path, created_by, campaign_id, customer_central_id, customer_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [name, token, kind.mime, kind.ext, buf.length, dim.width ?? null, dim.height ?? null, p, currentUser(req), campaignId, trimOrNull(req.query.customer_central_id), trimOrNull(req.query.customer_name)]
    );
    res.status(201).json({ item: decorate("image", rows[0]) });
  });
  app.get("/api/images/:id", async (req, res) => {
    const { rows } = await pool.query("SELECT * FROM images WHERE id = $1", [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    if (!guardRow(rows[0], await sharedCustomersProxy().trashedIds(), res)) return;
    res.json({ item: decorate("image", rows[0]) });
  });
  app.post("/api/images/:id/archive", (req, res) => archiveCarrier("image", req, res));
  app.post("/api/images/:id/restore", (req, res) => restoreCarrier("image", req, res));
  app.delete("/api/images/:id", (req, res) => deleteCarrier("image", req, res));

  // ---------- FILES (raw upload) ----------
  const rawFile = express.raw({ type: "*/*", limit: MAX_FILE + 4096 });
  app.get("/api/files", (req, res) => listCarrier("file", req, res));
  app.post("/api/files", rawFile, async (req, res) => {
    const buf = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buf || buf.length === 0) return res.status(400).json({ error: "Keine Dateidaten" });
    if (buf.length > MAX_FILE) return res.status(413).json({ error: "Datei zu groß (max. 100 MB)" });
    if ((await totalUploadBytes(pool)) + buf.length > QUOTA_BYTES) return res.status(413).json({ error: "Speicherkontingent erschöpft." });
    const filename = path.basename(String(req.query.filename || "datei")).replace(/[ -]/g, "").slice(0, 255) || "datei";
    const name = String(req.query.name || "").trim() || filename;
    const mime = String(req.headers["x-file-type"] || req.query.mime || "application/octet-stream").slice(0, 120);
    const campaignId = parseIntOrNull(req.query.campaign_id);
    if (!(await campaignExists(campaignId))) return res.status(400).json({ error: "Unbekannte Kampagne." });
    const custErr = await customerError(req.query.customer_central_id);
    if (custErr) return res.status(400).json({ error: custErr });
    const token = newToken();
    const ext = (path.extname(filename).replace(".", "") || "bin").toLowerCase();
    const p = saveUpload("file", token, buf, ext);
    const { rows } = await pool.query(
      `INSERT INTO files (name, token, filename, mime, size_bytes, storage_path, created_by, campaign_id, customer_central_id, customer_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [name, token, filename, mime, buf.length, p, currentUser(req), campaignId, trimOrNull(req.query.customer_central_id), trimOrNull(req.query.customer_name)]
    );
    res.status(201).json({ item: decorate("file", rows[0]) });
  });
  app.get("/api/files/:id", async (req, res) => {
    const { rows } = await pool.query("SELECT * FROM files WHERE id = $1", [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    if (!guardRow(rows[0], await sharedCustomersProxy().trashedIds(), res)) return;
    res.json({ item: decorate("file", rows[0]) });
  });
  app.post("/api/files/:id/archive", (req, res) => archiveCarrier("file", req, res));
  app.post("/api/files/:id/restore", (req, res) => restoreCarrier("file", req, res));
  app.delete("/api/files/:id", (req, res) => deleteCarrier("file", req, res));
}

module.exports = { mount, decorate, campaignExists, parseLinkExtras, pageParams, customerError };
