// Temporary file sharing for sending files to customers without email attachments.
//
// Trust boundary: /api/* (create/list/revoke) is only ever reached through Caddy's forward_auth
// on share.emha.app — only logged-in staff can create a share. The /d/:token download route is
// DELIBERATELY exempted from forward_auth in the Caddyfile (matched and routed around it, same
// pattern as auth.emha.app's @ownui split) — that's the whole point of the feature, a customer
// with no emha.app account has to be able to open the link. What makes that safe: the token is
// 192 bits of crypto.randomBytes, unguessable and never enumerable (no listing endpoint exists
// on the public side), the public surface can only ever READ a share a staff member deliberately
// created — it can never write/upload anything — and every share has a hard expiry plus an
// optional single-download mode.
const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth. Reveals nothing but process liveness.
app.get("/healthz", (req, res) => res.status(200).send("ok"));

// --- Interne Aufruf-Sperre ---
// Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
// nach bestandener forward_auth-Pruefung setzt. Alles im web-Netz kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
// Fehlt das Secret in der Umgebung, lehnt der Dienst alles ab (fail-closed) statt ungeschuetzt
// zu laufen.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use((req, res, next) => {
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(INTERNAL_SECRET);
  if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    return res.status(403).type("text/plain").send("Forbidden");
  }
  next();
});
// Caddy terminates TLS and proxies plain HTTP internally, setting X-Forwarded-Proto — without
// this, req.protocol always reports "http" and generated share links would be wrong/insecure.
app.set("trust proxy", true);

// Authentik sends UTF-8 header values, but Node's http parser decodes headers as latin1 —
// re-decode to fix mangled umlauts etc. in names (same fix as convert/server.js).
function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

const DATA_DIR = "/data/shares";
const FILES_DIR = path.join(DATA_DIR, "files");
const INDEX_PATH = path.join(DATA_DIR, "index.json");
fs.mkdirSync(FILES_DIR, { recursive: true });

const TTL_MS = { "1h": 3600e3, "24h": 24 * 3600e3, "7d": 7 * 24 * 3600e3 };
const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024; // 2 GB
const MAX_TOTAL_SIZE = 20 * 1024 * 1024 * 1024; // 20 GB across all active (non-expired) shares
const MIN_FREE_DISK = 2 * 1024 * 1024 * 1024; // refuse uploads if free disk would drop below this
// The download link's token is unguessable (192 bits), but a password-protected share adds a
// second, much weaker secret with no throttling at all until now — an attacker who already has
// the link could otherwise brute-force a short password with unlimited automated requests. Once
// tripped, the share reports as invalid rather than just refusing the password, same as an
// expired link — the creator has to re-share rather than the link staying visibly "alive" for an
// attacker to keep hammering.
const MAX_PASSWORD_ATTEMPTS = 10;

// Free space on the filesystem backing FILES_DIR. Guards against one user filling the whole
// disk with shares that individually pass the per-file and aggregate-quota checks (e.g. many
// staff uploading around the same time) — the last line of defense, checked right before write.
function freeDiskBytes() {
  const stat = fs.statfsSync(FILES_DIR);
  return stat.bavail * stat.bsize;
}

function loadIndex() {
  try {
    return JSON.parse(fs.readFileSync(INDEX_PATH, "utf8"));
  } catch (e) {
    return [];
  }
}
// Write to a temp file in the same directory, then rename over the target. rename() is atomic
// within a filesystem, so a crash (or a concurrent reader) can never observe a half-written
// index — the old file stays intact until the new one is complete.
function saveIndex(items) {
  const tmp = INDEX_PATH + ".tmp-" + process.pid + "-" + Date.now();
  fs.writeFileSync(tmp, JSON.stringify(items));
  fs.renameSync(tmp, INDEX_PATH);
}

const upload = multer({
  storage: multer.diskStorage({
    destination: FILES_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomUUID()),
  }),
  limits: { fileSize: MAX_FILE_SIZE },
});

app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m" }));
app.use(express.json());
// Needed for the zero-JS public download form's password field (application/x-www-form-urlencoded
// is the default enctype for a plain <form method="POST"> with no enctype attribute).
app.use(express.urlencoded({ extended: false }));

// Password hashing for optional per-share download passwords — scrypt (Node built-in, no new
// dependency) with a random salt per share. Only ever stores the hash+salt, never the password
// itself; there is deliberately no "reveal" path anywhere, since staff set it themselves and
// communicate it to the recipient out of band (phone, a separate message) rather than it being
// retrieved later.
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return { passwordHash: hash.toString("hex"), passwordSalt: salt.toString("hex") };
}
function verifyPassword(password, entry) {
  if (!entry.passwordHash) return true;
  if (!password) return false;
  const hash = crypto.scryptSync(password, Buffer.from(entry.passwordSalt, "hex"), 64);
  const stored = Buffer.from(entry.passwordHash, "hex");
  return hash.length === stored.length && crypto.timingSafeEqual(hash, stored);
}

app.get("/api/me", (req, res) => {
  res.json({
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: headerUtf8(req, "X-Authentik-Groups").split("|").includes("admins"),
  });
});

app.post("/api/upload", (req, res) => {
  // Cheap pre-check against the declared body size before spending any disk I/O on it — the
  // real, authoritative check runs again below on req.file.size once the upload has landed.
  const declaredSize = Number(req.header("content-length")) || 0;
  const totalNow = loadIndex()
    .filter((it) => it.expiresAt > Date.now())
    .reduce((sum, it) => sum + it.size, 0);
  if (totalNow + declaredSize > MAX_TOTAL_SIZE || declaredSize > freeDiskBytes() - MIN_FREE_DISK) {
    return res.status(507).json({ error: "Speicherplatz für Freigaben ist erschöpft. Bitte alte Freigaben löschen." });
  }
  upload.single("file")(req, res, (err) => {
    if (err) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? "Datei ist größer als 2 GB." : "Upload fehlgeschlagen.";
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: "Keine Datei hochgeladen." });
    // Re-check with the real file size now that it's fully written — the content-length header
    // is only an estimate (and can be absent/wrong), so this is the authoritative gate.
    const totalAfter = loadIndex()
      .filter((it) => it.expiresAt > Date.now())
      .reduce((sum, it) => sum + it.size, 0) + req.file.size;
    if (totalAfter > MAX_TOTAL_SIZE || freeDiskBytes() < MIN_FREE_DISK) {
      fs.unlink(req.file.path, () => {});
      return res.status(507).json({ error: "Speicherplatz für Freigaben ist erschöpft. Bitte alte Freigaben löschen." });
    }
    const ttlMs = TTL_MS[req.body.ttl] || TTL_MS["24h"];
    const deleteAfterDownload = req.body.deleteAfterDownload === "true";
    const password = String(req.body.password || "");
    const now = Date.now();
    const token = crypto.randomBytes(24).toString("base64url");
    const entry = {
      id: crypto.randomUUID(),
      token,
      filename: req.file.originalname,
      storedName: req.file.filename,
      size: req.file.size,
      mime: req.file.mimetype,
      uploadedAt: now,
      expiresAt: now + ttlMs,
      deleteAfterDownload,
      downloadCount: 0,
      createdBy: headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt",
      ...(password ? hashPassword(password) : {}),
    };
    const items = loadIndex();
    items.push(entry);
    saveIndex(items);
    res.json({
      id: entry.id,
      filename: entry.filename,
      size: entry.size,
      expiresAt: entry.expiresAt,
      url: `${req.protocol}://${req.get("host")}/d/${token}`,
    });
  });
});

app.get("/api/shares", (req, res) => {
  const items = loadIndex().filter((it) => it.expiresAt > Date.now());
  const out = items
    .sort((a, b) => b.uploadedAt - a.uploadedAt)
    .map((it) => ({
      id: it.id,
      filename: it.filename,
      size: it.size,
      uploadedAt: it.uploadedAt,
      expiresAt: it.expiresAt,
      downloadCount: it.downloadCount,
      deleteAfterDownload: it.deleteAfterDownload,
      hasPassword: !!it.passwordHash,
      createdBy: it.createdBy,
      url: `${req.protocol}://${req.get("host")}/d/${it.token}`,
    }));
  res.json({ items: out });
});

app.delete("/api/shares/:id", (req, res) => {
  const items = loadIndex();
  const idx = items.findIndex((it) => it.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: "Nicht gefunden." });
  const entry = items[idx];
  const requester = headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
  const isAdmin = headerUtf8(req, "X-Authentik-Groups").split("|").includes("admins");
  if (!isAdmin && entry.createdBy !== requester) {
    return res.status(403).json({ error: "Nur eigene Freigaben können gelöscht werden." });
  }
  items.splice(idx, 1);
  saveIndex(items);
  fs.unlink(path.join(FILES_DIR, entry.storedName), () => {});
  res.status(204).end();
});

function findValidEntry(token) {
  const items = loadIndex();
  const entry = items.find((it) => it.token === token);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) return null;
  if (entry.deleteAfterDownload && entry.downloadCount > 0) return null;
  if (entry.passwordHash && (entry.passwordAttempts || 0) >= MAX_PASSWORD_ATTEMPTS) return null;
  return entry;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function formatSize(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(val < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

// Plain server-rendered landing page — deliberately zero JavaScript. It's the one page on the
// whole stack a non-staff person will ever open, so it has to work with no login, no account
// menu, no assistant widget, and (since it needs no interactivity beyond one form submit) no
// script at all — nothing here for the CSP's script-src to even need to allow.
function landingPage({ entry, invalid, wrongPassword }) {
  const body = invalid
    ? `
      <div class="center">
        <div class="icon-big"><svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg></div>
        <h1>Link nicht mehr gültig</h1>
        <p class="sub">Diese Datei wurde bereits heruntergeladen, ist abgelaufen oder wurde zurückgezogen.</p>
      </div>`
    : `
      <div class="center">
        <div class="icon-big"><svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg></div>
        <h1>${escapeHtml(entry.filename)}</h1>
        <p class="sub">${formatSize(entry.size)}</p>
        <form method="POST" action="/d/${entry.token}/file">
          ${
            entry.passwordHash
              ? `<input type="password" name="password" placeholder="Passwort" required autofocus class="pw-input">
                 ${wrongPassword ? `<p class="pw-error">Falsches Passwort.</p>` : ""}`
              : ""
          }
          <button type="submit" class="btn btn-primary">Herunterladen</button>
        </form>
      </div>`;
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>emha.app — Datei-Freigabe</title>
<link rel="stylesheet" href="https://auth.emha.app/shared/tokens.css">
<style>
  body { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: var(--space-4); }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: var(--space-6); width: 100%; max-width: 380px; }
  .center { text-align: center; }
  .icon-big { display: flex; justify-content: center; margin-bottom: 0.6rem; color: var(--text); }
  h1 { font-size: 1.15rem; margin: 0 0 0.3rem; word-break: break-word; }
  .sub { color: var(--muted); font-size: 0.88rem; margin: 0 0 1.4rem; }
  .btn { width: 100%; margin-top: 0.4rem; cursor: pointer; font-family: inherit; font-size: 0.95rem; font-weight: 600; padding: 0.7rem 1.1rem; border-radius: var(--radius-sm); border: none; }
  .btn-primary { background: var(--accent-solid); color: white; }
  .btn-primary:hover { background: var(--accent-solid-hover); }
  .pw-input { width: 100%; box-sizing: border-box; font-family: inherit; font-size: 0.95rem; padding: 0.6rem 0.7rem; border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--bg); color: var(--text); margin-top: 0.6rem; }
  .pw-error { color: var(--danger); font-size: 0.82rem; margin: 0.4rem 0 0; }
  footer { text-align: center; margin-top: var(--space-5); color: var(--muted); font-size: 0.75rem; }
</style>
</head>
<body>
  <div class="card">
    ${body}
    <footer>emha.app</footer>
  </div>
</body>
</html>`;
}

app.get("/d/:token", (req, res) => {
  const entry = findValidEntry(req.params.token);
  res.set("X-Robots-Tag", "noindex, nofollow");
  res.send(landingPage(entry ? { entry } : { invalid: true }));
});

app.post("/d/:token/file", (req, res) => {
  // Load, validate and claim the download all synchronously (readFileSync/writeFileSync/
  // renameSync, no awaited I/O in between) so two concurrent requests for the same
  // single-use link can't both pass the deleteAfterDownload check before either one
  // increments downloadCount — Node won't interleave another request's handler into the
  // middle of this synchronous block. Incrementing here, before res.download even starts,
  // is what makes the claim atomic; incrementing only in the download callback (as before)
  // left a window where both requests had already read downloadCount === 0.
  const items = loadIndex();
  const idx = items.findIndex((it) => it.token === req.params.token);
  const entry = idx === -1 ? null : items[idx];
  if (
    !entry ||
    entry.expiresAt <= Date.now() ||
    (entry.deleteAfterDownload && entry.downloadCount > 0) ||
    (entry.passwordHash && (entry.passwordAttempts || 0) >= MAX_PASSWORD_ATTEMPTS)
  ) {
    return res.status(410).send(landingPage({ invalid: true }));
  }
  if (!verifyPassword(req.body.password, entry)) {
    if (entry.passwordHash) {
      entry.passwordAttempts = (entry.passwordAttempts || 0) + 1;
      saveIndex(items);
    }
    return res.status(401).send(landingPage({ entry, wrongPassword: true }));
  }
  const filePath = path.join(FILES_DIR, entry.storedName);
  if (!fs.existsSync(filePath)) return res.status(410).send(landingPage({ invalid: true }));
  entry.downloadCount += 1;
  saveIndex(items);
  res.download(filePath, entry.filename, (err) => {
    if (err) return;
    if (entry.deleteAfterDownload) {
      fs.unlink(filePath, () => {});
      const after = loadIndex();
      const i2 = after.findIndex((it) => it.id === entry.id);
      if (i2 !== -1) after.splice(i2, 1);
      saveIndex(after);
    }
  });
});

// Same TTL-sweep pattern as convert's temp jobs and speak's — periodic cleanup rather than
// deleting at read-time, so expired files don't linger even if nobody ever visits the link again.
setInterval(() => {
  const items = loadIndex();
  const now = Date.now();
  const keep = [];
  for (const it of items) {
    if (it.expiresAt <= now) fs.unlink(path.join(FILES_DIR, it.storedName), () => {});
    else keep.push(it);
  }
  if (keep.length !== items.length) saveIndex(keep);
}, 10 * 60 * 1000);

app.listen(3000, () => console.log("share listening on 3000"));
