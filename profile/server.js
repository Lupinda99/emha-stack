// profile.emha.app — self-service contact info (Straße/PLZ/Ort/Telefon) that Authentik itself
// doesn't store. Name/E-Mail stay Authentik's own fields (read-only here, sourced from the
// forward_auth headers) — this service only ever owns the columns Authentik doesn't have.
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const { Pool } = require("pg");
const QRCode = require("qrcode");

const app = express();

// Express 4's router does not catch a promise rejected inside an async handler — left alone, such a
// request just hangs forever with no response ever sent, and the process-wide unhandledRejection net
// below only keeps the *process* alive, it does nothing for the *request*. Wrapping the route
// methods here, once and before any route is registered, forwards every async rejection to the
// central error middleware at the bottom of this file instead (same pattern as doku).
["get", "post", "put", "patch", "delete"].forEach((method) => {
  const original = app[method].bind(app);
  app[method] = (routePath, ...handlers) => {
    const wrapped = handlers.map((h) =>
      typeof h === "function" && h.length < 4
        ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)
        : h
    );
    return original(routePath, ...wrapped);
  };
});

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth. Reveals nothing but process liveness.
app.get("/healthz", (req, res) => res.status(200).send("ok"));
// Bereitschaft getrennt von Lebendigkeit (Masterplan Kap. 158): ohne Datenbank kein Verkehr.
app.get("/readyz", async (req, res) => {
  try {
    await Promise.race([pool.query("SELECT 1"), new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 2000))]);
    res.status(200).send("ready");
  } catch {
    res.status(503).send("db");
  }
});

// --- Interne Aufruf-Sperre ---
// Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
// nach bestandener forward_auth-Pruefung setzt. Alles im web-Netz kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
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
app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m" }));

// Authentik sends UTF-8 header values, but Node's http parser decodes headers as latin1 —
// re-decode to fix mangled umlauts etc. in names.
function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}

// The row key is ALWAYS derived from this trusted, Caddy-set header — never from a client-
// supplied id/param anywhere in this file. That makes reading/editing another user's profile
// structurally impossible, not just checked: there is no code path that accepts a target user.
function currentUsername(req) {
  return headerUtf8(req, "X-Authentik-Username");
}

const pool = new Pool({
  host: process.env.PGHOST || "postgresql",
  user: process.env.PGUSER || "profile",
  password: process.env.PGPASSWORD,
  database: process.env.PGDATABASE || "profile",
});

async function initDb() {
  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(schema);
}

// Consumed by the shared account-menu.js widget (avatar initial, name/email in the dropdown,
// admin-link visibility) — every other backend-having app already has this route; profile was
// missing it, which is why its header avatar was stuck on the generic placeholder icon instead of
// showing an initial letter like everywhere else (render() in account-menu.js never ran because
// its fetch("/api/me") 404'd and the failure is caught-and-ignored by design).
app.get("/api/me", (req, res) => {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  res.json({
    user: currentUsername(req),
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: groups.includes("admins"),
  });
});

app.get("/api/profile", async (req, res) => {
  const username = currentUsername(req);
  if (!username) return res.status(401).json({ error: "Nicht angemeldet" });
  const { rows } = await pool.query(
    "SELECT strasse, plz, ort, telefon FROM user_profiles WHERE authentik_username = $1",
    [username]
  );
  const row = rows[0] || { strasse: "", plz: "", ort: "", telefon: "" };
  res.json({
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    strasse: row.strasse,
    plz: row.plz,
    ort: row.ort,
    telefon: row.telefon,
  });
});

const MAX_FIELD_LEN = 200;
function cleanField(v) {
  return String(v || "").slice(0, MAX_FIELD_LEN);
}

app.put("/api/profile", async (req, res) => {
  const username = currentUsername(req);
  if (!username) return res.status(401).json({ error: "Nicht angemeldet" });
  const strasse = cleanField(req.body.strasse);
  const plz = cleanField(req.body.plz);
  const ort = cleanField(req.body.ort);
  const telefon = cleanField(req.body.telefon);
  await pool.query(
    `INSERT INTO user_profiles (authentik_username, strasse, plz, ort, telefon, updated_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (authentik_username)
     DO UPDATE SET strasse = $2, plz = $3, ort = $4, telefon = $5, updated_at = now()`,
    [username, strasse, plz, ort, telefon]
  );
  res.json({ ok: true });
});

// vCard 3.0, minimal fields — same escaping/format as labels.emha.app's vCard label type
// (duplicated rather than cross-service-called, matching this stack's per-app-independence
// philosophy — see go.emha.app's own duplicated MAC-vendor lookup for the same reasoning).
function escapeVcardField(v) {
  return String(v || "").replace(/([\\;,])/g, "\\$1");
}
function buildVcardQrContent({ name, phone, email }) {
  const lines = ["BEGIN:VCARD", "VERSION:3.0", `N:;${escapeVcardField(name)};;;`, `FN:${escapeVcardField(name)}`];
  if (phone) lines.push(`TEL:${escapeVcardField(phone)}`);
  if (email) lines.push(`EMAIL:${escapeVcardField(email)}`);
  lines.push("END:VCARD");
  return lines.join("\n");
}

app.get("/api/vcard-qr", async (req, res) => {
  const username = currentUsername(req);
  if (!username) return res.status(401).json({ error: "Nicht angemeldet" });
  const name = headerUtf8(req, "X-Authentik-Name");
  const email = headerUtf8(req, "X-Authentik-Email");
  if (!name) return res.status(400).json({ error: "Kein Name im Konto hinterlegt" });
  const { rows } = await pool.query("SELECT telefon FROM user_profiles WHERE authentik_username = $1", [username]);
  const phone = rows[0] ? rows[0].telefon : "";
  const qr = await QRCode.toDataURL(buildVcardQrContent({ name, phone, email }), { margin: 1, width: 200 });
  res.json({ name, email, phone, qr });
});

// Central error handler (4-arg signature, registered last as Express requires). It never returns
// err.message: anything arriving here is by definition an error no route turned into its own clear
// message, so it carries internal detail (stack fragments, paths, library internals) that must not
// reach a client.
app.use((err, req, res, next) => {
  console.error("Unhandled route error:", err);
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const message = status === 500 ? "Ein interner Fehler ist aufgetreten." : "Ungültige Anfrage.";
  if (req.path.startsWith("/api") || (req.get("accept") || "").includes("application/json")) {
    return res.status(status).json({ error: message });
  }
  res.status(status).type("text/plain").send(message);
});

// Safety net (2026-09-12, stack-wide after the doku ambiguous-column crash): Express 4 doesn't
// catch a rejected promise inside an async route handler, so one bad query would otherwise take
// the whole process down for every request, not just the one that triggered it.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (request failed, service kept running):", err);
});

const PORT = 3000;
initDb()
  .then(() => {
    app.listen(PORT, () => console.log(`profile listening on ${PORT}`));
  })
  .catch((err) => {
    console.error("initDb failed", err);
    process.exit(1);
  });
