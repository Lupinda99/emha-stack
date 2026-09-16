// Internal link shortener (go.emha.app) with click/UTM/geo/conversion tracking and optional
// per-link precise-location capture. Short codes live at the site root (e.g. go.emha.app/a1b2c3),
// so the admin UI and its API are deliberately namespaced under /app and /api to keep that
// root path space free for links — see caddy/Caddyfile's go.emha.app block for how the three
// surfaces (public redirect, public conversion pixel, authenticated admin) are split.
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const { Pool } = require("pg");
const QRCode = require("qrcode");
const geoip = require("geoip-lite");

const app = express();

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth. Reveals nothing but process liveness.
app.get("/healthz", (req, res) => res.status(200).send("ok"));

// --- Interne Aufruf-Sperre ---
// Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
// nach bestandener forward_auth-Pruefung setzt. Alles im web-Netz kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch. Das
// gilt auch fuer die oeffentlichen Pfade (Redirect, Pixel, Conversion) — Caddy stempelt das
// Secret in JEDEM handle-Block, nicht nur im SSO-geschuetzten.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use((req, res, next) => {
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(INTERNAL_SECRET);
  if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    return res.status(403).type("text/plain").send("Forbidden");
  }
  next();
});
app.set("trust proxy", true);
app.use(express.json());

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}
function currentUser(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
}

const pool = new Pool({
  host: process.env.PGHOST || "postgresql",
  user: process.env.PGUSER || "go",
  password: process.env.PGPASSWORD,
  database: process.env.PGDATABASE || "go",
});

async function initDb() {
  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(schema);
}

const BASE_URL = "https://go.emha.app";
const RESERVED_CODES = new Set(["app", "api", "pixel.js", "gps-redirect.js", "healthz", "favicon.ico", "px"]);

// Lightweight UA classification (browser/OS/device type) for the click and pixel-open breakdowns
// — deliberately a small hand-rolled classifier rather than a UA-parsing library: "good enough for
// an analytics chart" doesn't need perfect accuracy, and it avoids a new dependency + its own
// audit surface for what's a nice-to-have breakdown, not a security-relevant classification.
function parseUserAgent(ua) {
  ua = ua || "";
  let browser = "Sonstige";
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/OPR\//.test(ua) || /Opera/.test(ua)) browser = "Opera";
  else if (/Chrome\//.test(ua)) browser = "Chrome";
  else if (/Firefox\//.test(ua)) browser = "Firefox";
  else if (/Safari\//.test(ua)) browser = "Safari";

  let os = "Sonstige";
  if (/Windows/.test(ua)) os = "Windows";
  else if (/Mac OS X/.test(ua) && !/iPhone|iPad|iPod/.test(ua)) os = "macOS";
  else if (/Android/.test(ua)) os = "Android";
  else if (/iPhone|iPad|iPod/.test(ua)) os = "iOS";
  else if (/Linux/.test(ua)) os = "Linux";

  let deviceType = "Desktop";
  if (/iPad|Tablet/.test(ua)) deviceType = "Tablet";
  else if (/Mobi|Android|iPhone/.test(ua)) deviceType = "Mobile";

  return { browser, os, deviceType };
}
const CODE_ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function randomCode(len = 7) {
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

// Validated before insert rather than left to the FK constraint: a bogus campaign_id would
// otherwise raise a Postgres foreign-key-violation inside this async handler, which used to have
// no safety net at all and (per the doku ambiguous-column incident) could take the whole service
// down for every request, not just this one.
async function campaignExists(id) {
  const { rows } = await pool.query("SELECT 1 FROM campaigns WHERE id = $1", [id]);
  return rows.length > 0;
}

async function generateUniqueCode() {
  for (let i = 0; i < 10; i++) {
    const code = randomCode();
    const { rows } = await pool.query("SELECT 1 FROM links WHERE short_code = $1", [code]);
    if (rows.length === 0) return code;
  }
  throw new Error("Konnte keinen freien Short-Code finden");
}

function isValidTargetUrl(u) {
  try {
    const parsed = new URL(u);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

// Merges the click-tracking token into the target URL's existing query string (a link created
// with its own query params keeps them; we only ever add ours).
function appendParam(targetUrl, key, value) {
  const u = new URL(targetUrl);
  u.searchParams.set(key, value);
  return u.toString();
}

const CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;

app.get("/api/me", (req, res) => {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  res.json({
    user: currentUser(req),
    name: headerUtf8(req, "X-Authentik-Name"),
    isAdmin: groups.includes("admins"),
  });
});

// --- Admin API (/api/links/*) — reached only via the SSO-gated Caddy handle block ---

app.get("/api/links", async (req, res) => {
  const { rows } = await pool.query(`
    SELECT l.*,
      COUNT(c.id)::int AS click_count,
      COUNT(DISTINCT c.visitor_hash)::int AS unique_count
    FROM links l
    LEFT JOIN clicks c ON c.link_id = l.id
    WHERE l.archived_at IS NULL
    GROUP BY l.id
    ORDER BY l.created_at DESC
  `);
  res.json({ items: rows.map((r) => ({ ...r, short_url: `${BASE_URL}/${r.short_code}` })) });
});

app.post("/api/links", async (req, res) => {
  const b = req.body || {};
  const targetUrl = String(b.target_url || "").trim();
  if (!isValidTargetUrl(targetUrl)) {
    return res.status(400).json({ error: "Ziel-URL muss mit http:// oder https:// beginnen und gültig sein." });
  }
  let code = String(b.custom_code || "").trim();
  if (code) {
    if (!CODE_RE.test(code)) {
      return res.status(400).json({ error: "Eigener Code darf nur Buchstaben, Zahlen, - und _ enthalten (3–32 Zeichen)." });
    }
    if (RESERVED_CODES.has(code.toLowerCase())) {
      return res.status(400).json({ error: `"${code}" ist reserviert, bitte einen anderen Code wählen.` });
    }
    const existing = await pool.query("SELECT 1 FROM links WHERE short_code = $1", [code]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: "Dieser Code ist bereits vergeben." });
    }
  } else {
    code = await generateUniqueCode();
  }
  const expiresAt = b.expires_at ? new Date(b.expires_at) : null;
  const campaignId = b.campaign_id ? parseInt(b.campaign_id, 10) || null : null;
  if (campaignId !== null && !(await campaignExists(campaignId))) {
    return res.status(400).json({ error: "Unbekannte Kampagne." });
  }
  const { rows } = await pool.query(
    `INSERT INTO links (short_code, target_url, title, gps_enabled, utm_source, utm_medium, utm_campaign, utm_term, utm_content, created_by, expires_at, campaign_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [
      code,
      targetUrl,
      String(b.title || "").trim() || null,
      !!b.gps_enabled,
      String(b.utm_source || "").trim() || null,
      String(b.utm_medium || "").trim() || null,
      String(b.utm_campaign || "").trim() || null,
      String(b.utm_term || "").trim() || null,
      String(b.utm_content || "").trim() || null,
      currentUser(req),
      expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt.toISOString() : null,
      campaignId,
    ]
  );
  const item = rows[0];
  res.status(201).json({ item: { ...item, short_url: `${BASE_URL}/${item.short_code}` } });
});

app.get("/api/links/:id", async (req, res) => {
  const linkRes = await pool.query("SELECT * FROM links WHERE id = $1", [req.params.id]);
  if (linkRes.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
  const link = linkRes.rows[0];

  const totals = await pool.query(
    `SELECT COUNT(*)::int AS clicks, COUNT(DISTINCT visitor_hash)::int AS unique_visitors
     FROM clicks WHERE link_id = $1`,
    [link.id]
  );
  const byDay = await pool.query(
    `SELECT date_trunc('day', clicked_at) AS day, COUNT(*)::int AS clicks
     FROM clicks WHERE link_id = $1 AND clicked_at > now() - interval '30 days'
     GROUP BY day ORDER BY day`,
    [link.id]
  );
  const byCountry = await pool.query(
    `SELECT COALESCE(country, 'Unbekannt') AS country, COUNT(*)::int AS clicks
     FROM clicks WHERE link_id = $1 GROUP BY country ORDER BY clicks DESC LIMIT 10`,
    [link.id]
  );
  const byUtmSource = await pool.query(
    `SELECT COALESCE(utm_source, '(ohne)') AS utm_source, COUNT(*)::int AS clicks
     FROM clicks WHERE link_id = $1 GROUP BY utm_source ORDER BY clicks DESC LIMIT 10`,
    [link.id]
  );
  const byBrowser = await pool.query(
    `SELECT COALESCE(browser, 'Unbekannt') AS browser, COUNT(*)::int AS clicks
     FROM clicks WHERE link_id = $1 GROUP BY browser ORDER BY clicks DESC LIMIT 10`,
    [link.id]
  );
  const byOs = await pool.query(
    `SELECT COALESCE(os, 'Unbekannt') AS os, COUNT(*)::int AS clicks
     FROM clicks WHERE link_id = $1 GROUP BY os ORDER BY clicks DESC LIMIT 10`,
    [link.id]
  );
  const conversions = await pool.query(
    `SELECT COUNT(*)::int AS count, COALESCE(SUM(value), 0)::float AS total_value
     FROM conversions co JOIN clicks c ON c.id = co.click_id WHERE c.link_id = $1`,
    [link.id]
  );
  const recentGps = await pool.query(
    `SELECT gps_lat, gps_lng, gps_accuracy_m, gps_captured_at FROM clicks
     WHERE link_id = $1 AND gps_lat IS NOT NULL ORDER BY gps_captured_at DESC LIMIT 20`,
    [link.id]
  );

  res.json({
    item: { ...link, short_url: `${BASE_URL}/${link.short_code}` },
    stats: {
      clicks: totals.rows[0].clicks,
      unique_visitors: totals.rows[0].unique_visitors,
      by_day: byDay.rows,
      by_country: byCountry.rows,
      by_utm_source: byUtmSource.rows,
      by_browser: byBrowser.rows,
      by_os: byOs.rows,
      conversions: conversions.rows[0],
      recent_gps: recentGps.rows,
    },
  });
});

app.patch("/api/links/:id", async (req, res) => {
  const b = req.body || {};
  const existing = await pool.query("SELECT * FROM links WHERE id = $1", [req.params.id]);
  if (existing.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });

  if (b.target_url !== undefined && !isValidTargetUrl(String(b.target_url))) {
    return res.status(400).json({ error: "Ziel-URL muss mit http:// oder https:// beginnen und gültig sein." });
  }
  const targetUrl = b.target_url !== undefined ? String(b.target_url).trim() : existing.rows[0].target_url;
  const title = b.title !== undefined ? String(b.title).trim() || null : existing.rows[0].title;
  const gpsEnabled = b.gps_enabled !== undefined ? !!b.gps_enabled : existing.rows[0].gps_enabled;
  const expiresAt =
    b.expires_at !== undefined
      ? b.expires_at
        ? new Date(b.expires_at).toISOString()
        : null
      : existing.rows[0].expires_at;

  const { rows } = await pool.query(
    `UPDATE links SET target_url = $1, title = $2, gps_enabled = $3, expires_at = $4 WHERE id = $5 RETURNING *`,
    [targetUrl, title, gpsEnabled, expiresAt, req.params.id]
  );
  res.json({ item: { ...rows[0], short_url: `${BASE_URL}/${rows[0].short_code}` } });
});

app.post("/api/links/:id/archive", async (req, res) => {
  const { rows } = await pool.query(
    "UPDATE links SET archived_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING *",
    [req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
  res.json({ item: rows[0] });
});

app.delete("/api/links/:id", async (req, res) => {
  const { rowCount } = await pool.query("DELETE FROM links WHERE id = $1", [req.params.id]);
  if (rowCount === 0) return res.status(404).json({ error: "Nicht gefunden" });
  res.status(204).end();
});

app.get("/api/links/:id/qr.png", async (req, res) => {
  const { rows } = await pool.query("SELECT short_code FROM links WHERE id = $1", [req.params.id]);
  if (rows.length === 0) return res.status(404).end();
  const buf = await QRCode.toBuffer(`${BASE_URL}/${rows[0].short_code}`, { type: "png", width: 320, margin: 1 });
  res.type("png").send(buf);
});

// --- Public conversion tracking (called from customers' own external sites, not behind SSO) ---

const PUBLIC_CORS_ORIGIN = "*";
function withCors(req, res) {
  res.set("Access-Control-Allow-Origin", PUBLIC_CORS_ORIGIN);
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");
}

app.options("/api/conversions", (req, res) => {
  withCors(req, res);
  res.status(204).end();
});

app.post("/api/conversions", async (req, res) => {
  withCors(req, res);
  const b = req.body || {};
  const token = typeof b.token === "string" ? b.token : "";
  if (!token) return res.status(400).json({ error: "token fehlt" });
  const { rows } = await pool.query("SELECT id FROM clicks WHERE token = $1", [token]);
  if (rows.length === 0) return res.status(404).json({ error: "unbekannter Klick" });
  let value = null;
  if (b.value !== undefined && b.value !== null) {
    value = Number(b.value);
    if (!Number.isFinite(value)) return res.status(400).json({ error: "ungültiger Wert" });
  }
  const label = typeof b.label === "string" ? b.label.slice(0, 200) : null;
  await pool.query("INSERT INTO conversions (click_id, value, label) VALUES ($1, $2, $3)", [rows[0].id, value, label]);
  res.status(201).json({ ok: true });
});

// Small conversion-tracking snippet for customers to drop on their own thank-you/checkout page:
//   <script src="https://go.emha.app/pixel.js"></script>
//   <script>goTrack({ value: 49.90 })</script>
// It reads our tracking token from the landing page's URL (appended to every redirect target)
// and remembers it in a first-party cookie on the CUSTOMER's own domain, so goTrack() still works
// a few steps later in a checkout flow, not just on the immediate landing page.
app.get("/pixel.js", (req, res) => {
  res.type("application/javascript").set("Cache-Control", "public, max-age=3600").send(`(function(){
  function getParam(name){var m=new RegExp('[?&]'+name+'=([^&]+)').exec(window.location.search);return m?decodeURIComponent(m[1]):null;}
  var fromUrl = getParam('_gk');
  if (fromUrl) { try { document.cookie = '_gk=' + fromUrl + ';path=/;max-age=2592000;SameSite=Lax'; } catch(e){} }
  window.goTrack = function(opts){
    opts = opts || {};
    var fromCookie = (document.cookie.match(/(?:^|; )_gk=([^;]+)/) || [])[1];
    var token = fromUrl || fromCookie;
    if (!token) return;
    fetch('${BASE_URL}/api/conversions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token, value: opts.value != null ? opts.value : null, label: opts.label || null })
    }).catch(function(){});
  };
})();`);
});

// External script for the GPS-consent interstitial below — go.emha.app's CSP has no
// 'unsafe-inline' in script-src (matches every other app since the A3/A4 hardening pass), so this
// can't be an inline <script> block on the interstitial page itself. Reads target/token from the
// data-attributes on #gps-card rather than from embedded JS variables, same "data, not code"
// pattern account-menu.js uses for injected identity.
app.get("/gps-redirect.js", (req, res) => {
  res.type("application/javascript").set("Cache-Control", "public, max-age=3600").send(`(function(){
  var card = document.getElementById("gps-card");
  var target = card.dataset.target;
  var token = card.dataset.token;
  function proceed(){ window.location.href = target; }
  document.getElementById("skip").addEventListener("click", proceed);
  document.getElementById("allow").addEventListener("click", function(){
    if (!("geolocation" in navigator)) return proceed();
    navigator.geolocation.getCurrentPosition(
      function(pos){
        fetch("/api/clicks/" + token + "/gps", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy })
        }).catch(function(){}).finally(proceed);
      },
      function(){ proceed(); },
      { timeout: 8000 }
    );
  });
})();`);
});

app.post("/api/clicks/:token/gps", async (req, res) => {
  const b = req.body || {};
  const lat = Number(b.lat);
  const lng = Number(b.lng);
  const accuracy = b.accuracy != null ? Number(b.accuracy) : null;
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    return res.status(400).json({ error: "ungültige Koordinaten" });
  }
  const { rowCount } = await pool.query(
    `UPDATE clicks SET gps_lat = $1, gps_lng = $2, gps_accuracy_m = $3, gps_captured_at = now() WHERE token = $4`,
    [lat, lng, Number.isFinite(accuracy) ? accuracy : null, req.params.token]
  );
  if (rowCount === 0) return res.status(404).json({ error: "unbekannter Klick" });
  res.status(204).end();
});

// --- Tracking pixel (email-open tracking) ---
// Same trust model as the conversion pixel below: an <img> tag in an email has no cookies, no
// CORS, nothing but a GET request — so this stays deliberately unauthenticated at the Caddy layer,
// same as /pixel.js and /api/conversions. Admin CRUD (/api/pixels*) is reached only through the
// SSO-gated Caddy handle block, same as /api/links*.

app.get("/api/pixels", async (req, res) => {
  const { rows } = await pool.query(`
    SELECT p.*,
      COUNT(o.id)::int AS open_count,
      COUNT(DISTINCT o.visitor_hash)::int AS unique_count
    FROM pixels p
    LEFT JOIN pixel_opens o ON o.pixel_id = p.id
    WHERE p.archived_at IS NULL
    GROUP BY p.id
    ORDER BY p.created_at DESC
  `);
  res.json({ items: rows.map((r) => ({ ...r, pixel_url: `${BASE_URL}/px/${r.token}.png` })) });
});

app.post("/api/pixels", async (req, res) => {
  const name = String((req.body || {}).name || "").trim();
  if (!name) return res.status(400).json({ error: "Name ist erforderlich" });
  const campaignId = req.body.campaign_id ? parseInt(req.body.campaign_id, 10) || null : null;
  if (campaignId !== null && !(await campaignExists(campaignId))) {
    return res.status(400).json({ error: "Unbekannte Kampagne." });
  }
  const token = crypto.randomBytes(16).toString("hex");
  const { rows } = await pool.query(
    "INSERT INTO pixels (name, token, created_by, campaign_id) VALUES ($1, $2, $3, $4) RETURNING *",
    [name, token, currentUser(req), campaignId]
  );
  res.status(201).json({ item: { ...rows[0], pixel_url: `${BASE_URL}/px/${rows[0].token}.png` } });
});

app.get("/api/pixels/:id", async (req, res) => {
  const pixelRes = await pool.query("SELECT * FROM pixels WHERE id = $1", [req.params.id]);
  if (pixelRes.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
  const pixel = pixelRes.rows[0];

  const totals = await pool.query(
    `SELECT COUNT(*)::int AS opens, COUNT(DISTINCT visitor_hash)::int AS unique_opens FROM pixel_opens WHERE pixel_id = $1`,
    [pixel.id]
  );
  const byDay = await pool.query(
    `SELECT date_trunc('day', opened_at) AS day, COUNT(*)::int AS opens
     FROM pixel_opens WHERE pixel_id = $1 AND opened_at > now() - interval '30 days'
     GROUP BY day ORDER BY day`,
    [pixel.id]
  );
  const byCountry = await pool.query(
    `SELECT COALESCE(country, 'Unbekannt') AS country, COUNT(*)::int AS opens
     FROM pixel_opens WHERE pixel_id = $1 GROUP BY country ORDER BY opens DESC LIMIT 10`,
    [pixel.id]
  );
  const byBrowser = await pool.query(
    `SELECT COALESCE(browser, 'Unbekannt') AS browser, COUNT(*)::int AS opens
     FROM pixel_opens WHERE pixel_id = $1 GROUP BY browser ORDER BY opens DESC LIMIT 10`,
    [pixel.id]
  );
  const byOs = await pool.query(
    `SELECT COALESCE(os, 'Unbekannt') AS os, COUNT(*)::int AS opens
     FROM pixel_opens WHERE pixel_id = $1 GROUP BY os ORDER BY opens DESC LIMIT 10`,
    [pixel.id]
  );

  res.json({
    item: { ...pixel, pixel_url: `${BASE_URL}/px/${pixel.token}.png` },
    stats: {
      opens: totals.rows[0].opens,
      unique_opens: totals.rows[0].unique_opens,
      by_day: byDay.rows,
      by_country: byCountry.rows,
      by_browser: byBrowser.rows,
      by_os: byOs.rows,
    },
  });
});

app.post("/api/pixels/:id/archive", async (req, res) => {
  const { rows } = await pool.query(
    "UPDATE pixels SET archived_at = now() WHERE id = $1 AND archived_at IS NULL RETURNING *",
    [req.params.id]
  );
  if (rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
  res.json({ item: rows[0] });
});

app.delete("/api/pixels/:id", async (req, res) => {
  const { rowCount } = await pool.query("DELETE FROM pixels WHERE id = $1", [req.params.id]);
  if (rowCount === 0) return res.status(404).json({ error: "Nicht gefunden" });
  res.status(204).end();
});

// --- Campaigns (group several links/pixels from one push for combined reporting) ---

app.get("/api/campaigns", async (req, res) => {
  const { rows } = await pool.query(`
    SELECT c.*,
      COALESCE(lk.click_count, 0)::int AS click_count,
      COALESCE(px.open_count, 0)::int AS open_count
    FROM campaigns c
    LEFT JOIN (
      SELECT l.campaign_id, COUNT(cl.id) AS click_count
      FROM links l JOIN clicks cl ON cl.link_id = l.id
      WHERE l.campaign_id IS NOT NULL GROUP BY l.campaign_id
    ) lk ON lk.campaign_id = c.id
    LEFT JOIN (
      SELECT p.campaign_id, COUNT(po.id) AS open_count
      FROM pixels p JOIN pixel_opens po ON po.pixel_id = p.id
      WHERE p.campaign_id IS NOT NULL GROUP BY p.campaign_id
    ) px ON px.campaign_id = c.id
    ORDER BY c.created_at DESC
  `);
  res.json({ items: rows });
});

app.post("/api/campaigns", async (req, res) => {
  const name = String((req.body || {}).name || "").trim();
  if (!name) return res.status(400).json({ error: "Name ist erforderlich" });
  const { rows } = await pool.query("INSERT INTO campaigns (name, created_by) VALUES ($1, $2) RETURNING *", [
    name,
    currentUser(req),
  ]);
  res.status(201).json({ item: rows[0] });
});

app.get("/api/campaigns/:id", async (req, res) => {
  const campaignRes = await pool.query("SELECT * FROM campaigns WHERE id = $1", [req.params.id]);
  if (campaignRes.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
  const linksRes = await pool.query(
    `SELECT l.*, COUNT(cl.id)::int AS click_count
     FROM links l LEFT JOIN clicks cl ON cl.link_id = l.id
     WHERE l.campaign_id = $1 AND l.archived_at IS NULL GROUP BY l.id ORDER BY l.created_at DESC`,
    [req.params.id]
  );
  const pixelsRes = await pool.query(
    `SELECT p.*, COUNT(po.id)::int AS open_count
     FROM pixels p LEFT JOIN pixel_opens po ON po.pixel_id = p.id
     WHERE p.campaign_id = $1 AND p.archived_at IS NULL GROUP BY p.id ORDER BY p.created_at DESC`,
    [req.params.id]
  );
  res.json({
    item: campaignRes.rows[0],
    links: linksRes.rows.map((r) => ({ ...r, short_url: `${BASE_URL}/${r.short_code}` })),
    pixels: pixelsRes.rows.map((r) => ({ ...r, pixel_url: `${BASE_URL}/px/${r.token}.png` })),
  });
});

app.delete("/api/campaigns/:id", async (req, res) => {
  // Unlinks its links/pixels (ON DELETE SET NULL) rather than deleting them — a campaign is just
  // a grouping label, deleting it should never take real tracked links/pixels down with it.
  const { rowCount } = await pool.query("DELETE FROM campaigns WHERE id = $1", [req.params.id]);
  if (rowCount === 0) return res.status(404).json({ error: "Nicht gefunden" });
  res.status(204).end();
});

// The smallest possible valid PNG: a single transparent pixel, decoded once at startup. Always
// returned regardless of whether the token is known/archived — an email client loading a broken
// image looks suspicious to a recipient, and a differing response would let anyone probe which
// tokens are valid.
const TRANSPARENT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

app.get("/px/:token.png", async (req, res) => {
  res.set("Content-Type", "image/png");
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  res.set("Pragma", "no-cache");
  try {
    const { rows } = await pool.query("SELECT id FROM pixels WHERE token = $1 AND archived_at IS NULL", [req.params.token]);
    if (rows.length > 0) {
      const ip = req.ip || "";
      const ua = req.header("user-agent") || "";
      const geo = geoip.lookup(ip.replace("::ffff:", "")) || {};
      const { browser, os, deviceType } = parseUserAgent(ua);
      const daySalt = new Date().toISOString().slice(0, 10);
      const visitorHash = crypto.createHash("sha256").update(`${ip}|${ua}|${daySalt}`).digest("hex");
      await pool.query(
        `INSERT INTO pixel_opens (pixel_id, visitor_hash, country, region, city, user_agent, browser, os, device_type)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [rows[0].id, visitorHash, geo.country || null, geo.region || null, geo.city || null, ua, browser, os, deviceType]
      );
    }
  } catch {
    // Never let a logging failure surface as a broken image in someone's inbox.
  }
  res.send(TRANSPARENT_PNG);
});

// --- Admin SPA static assets ---
app.use("/app", express.static(path.join(__dirname, "public"), { maxAge: "5m" }));

function notFoundPage() {
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Link nicht gefunden</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font-family:system-ui,sans-serif;background:#0b0b0c;color:#eee;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{text-align:center;padding:2rem}h1{font-size:1.3rem}p{color:#999}</style></head>
<body><div class="card"><h1><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-4px;margin-right:0.4rem"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>Link nicht gefunden</h1><p>Dieser Kurzlink existiert nicht (mehr) oder ist abgelaufen.</p></div></body></html>`;
}

function escapeHtmlAttr(str) {
  return String(str).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// No inline <script> here on purpose — go.emha.app's CSP (like every other app since the A3/A4
// hardening pass) has no 'unsafe-inline' in script-src. The target URL and click token are handed
// to /gps-redirect.js via data-attributes instead of embedded JS, so nothing here needs the CSP
// relaxed just for this one page.
function gpsInterstitialPage({ target, token }) {
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Weiterleitung …</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{font-family:system-ui,sans-serif;background:#0b0b0c;color:#eee;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:1rem}
.card{max-width:380px;text-align:center;background:#161618;border:1px solid #2a2a2d;border-radius:14px;padding:1.75rem}
h1{font-size:1.1rem;margin:0 0 0.5rem}p{color:#aaa;font-size:0.92rem;line-height:1.5}
button{display:block;width:100%;margin-top:0.9rem;padding:0.7rem 1rem;border-radius:8px;border:none;font-size:0.95rem;font-weight:600;cursor:pointer;font-family:inherit}
.primary{background:#e07b39;color:#fff}.ghost{background:transparent;color:#999;border:1px solid #333}
</style></head>
<body>
  <div class="card" id="gps-card" data-target="${escapeHtmlAttr(target)}" data-token="${escapeHtmlAttr(token)}">
    <h1><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-4px;margin-right:0.4rem"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>Standortfreigabe</h1>
    <p>Dieser Link möchte deinen ungefähren Standort abrufen, bevor du weitergeleitet wirst. Du kannst das ablehnen und trotzdem fortfahren.</p>
    <button class="primary" id="allow">Standort freigeben &amp; weiter</button>
    <button class="ghost" id="skip">Ohne Standort fortfahren</button>
  </div>
  <script src="/gps-redirect.js"></script>
</body></html>`;
}

// --- Public short-code redirect — must be the LAST route registered so it never shadows /app,
// /api, /pixel.js or /healthz above it. ---
app.get("/:code", async (req, res) => {
  const code = req.params.code;
  const { rows } = await pool.query("SELECT * FROM links WHERE short_code = $1", [code]);
  const link = rows[0];
  if (!link || link.archived_at || (link.expires_at && new Date(link.expires_at) <= new Date())) {
    res.set("X-Robots-Tag", "noindex, nofollow");
    return res.status(404).send(notFoundPage());
  }

  const ip = req.ip || "";
  const ua = req.header("user-agent") || "";
  const geo = geoip.lookup(ip.replace("::ffff:", "")) || {};
  const { browser, os, deviceType } = parseUserAgent(ua);
  const daySalt = new Date().toISOString().slice(0, 10);
  const visitorHash = crypto.createHash("sha256").update(`${ip}|${ua}|${daySalt}`).digest("hex");
  const token = crypto.randomUUID();

  await pool.query(
    `INSERT INTO clicks (link_id, token, visitor_hash, country, region, city, referrer, user_agent,
       browser, os, device_type, utm_source, utm_medium, utm_campaign, utm_term, utm_content)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      link.id,
      token,
      visitorHash,
      geo.country || null,
      geo.region || null,
      geo.city || null,
      req.header("referer") || null,
      ua,
      browser,
      os,
      deviceType,
      req.query.utm_source ? String(req.query.utm_source) : link.utm_source,
      req.query.utm_medium ? String(req.query.utm_medium) : link.utm_medium,
      req.query.utm_campaign ? String(req.query.utm_campaign) : link.utm_campaign,
      req.query.utm_term ? String(req.query.utm_term) : link.utm_term,
      req.query.utm_content ? String(req.query.utm_content) : link.utm_content,
    ]
  );

  const targetWithToken = appendParam(link.target_url, "_gk", token);
  res.set("X-Robots-Tag", "noindex, nofollow");

  if (link.gps_enabled) {
    return res.send(gpsInterstitialPage({ target: targetWithToken, token }));
  }
  res.redirect(302, targetWithToken);
});

// Safety net (2026-09-12, stack-wide after the doku ambiguous-column crash): Express 4 doesn't
// catch a rejected promise inside an async route handler, so one bad query (e.g. a bogus
// campaign_id violating the FK, or a non-numeric :id) would otherwise take the whole process
// down for every request, not just the one that triggered it.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (request failed, service kept running):", err);
});

initDb()
  .then(() => app.listen(3000, () => console.log("go listening on 3000")))
  .catch((err) => {
    console.error("DB init failed", err);
    process.exit(1);
  });
