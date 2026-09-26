// App-Fabrik fuer profile: alles, was eine Anfrage beantwortet, ohne Nebenwirkung beim require
// (kein Pool, kein listen). server.js baut den echten Pool und startet; die Tests uebergeben einen
// gemockten Pool. Gleiches Muster wie sites-admin/lib/app.js.
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const QRCode = require("qrcode");

const MAX_FIELD_LEN = 200;
const PROFILE_FIELDS = ["strasse", "plz", "ort", "telefon"];

// A7-Audit (profile/lib/app.js:28-40): bislang wurde nur Typ und Länge geprüft — eine kaputte PLZ
// oder Telefonnummer landete ungeprüft im vCard-QR. Nur für die Felder mit einem klaren, engen
// Format gibt es ein Muster; Straße/Ort bleiben bewusst frei (zu viele gültige Schreibweisen).
// Review-Nachbesserung: 5 Ziffern hätte Kolleg:innen mit österreichischer/schweizer PLZ (4-stellig)
// ausgeschlossen -- 4-5 Ziffern deckt DE/AT/CH ab, ohne ein eigenes Länderfeld einzuführen.
// Telefon auf 30 statt 20 Zeichen angehoben (Durchwahl-Schreibweisen wie "+49 731 123456-4567").
const FIELD_PATTERNS = {
  plz: /^\d{4,5}$/,
  // Grosszuegig genug fuer +49/0-Schreibweisen, Durchwahlen und Trenner, aber lehnt Buchstaben-
  // Muell und Ein-Zeichen-Eingaben ab.
  telefon: /^\+?[\d\s()/-]{6,30}$/,
};
const FIELD_PATTERN_HINTS = {
  plz: "PLZ muss aus 4-5 Ziffern bestehen.",
  telefon: "Telefonnummer sieht ungültig aus (nur Ziffern, Leerzeichen und + ( ) / - erlaubt, max. 30 Zeichen).",
};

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

// Validierung als eigener, ablehnender Schritt (Bauregel 16): ein zu langes, nicht-textliches oder
// (bei plz/telefon) falsch formatiertes Feld wird mit 400 zurueckgewiesen, nicht stillschweigend
// gekuerzt oder unformatiert durchgelassen. Fehlende Felder gelten als leer und bleiben optional —
// die Angaben sind freiwillig (siehe Hinweistext im Formular).
//
// `currentValues` (Review-Nachbesserung): der schon gespeicherte Stand, falls vorhanden. Ein Wert,
// der unveraendert aus der DB zurueckkommt (der Nutzer hat z. B. nur die Strasse geaendert),
// blockiert das Speichern NICHT, selbst wenn er nach dem neuen, strengeren Muster ungueltig waere
// -- sonst kaeme niemand mit einer alten, vor dieser Pruefung gespeicherten Nummer mehr an sein
// Profil heran, ohne sie zwangsweise zu aendern. Nur ein NEU eingegebener, ungueltiger Wert wird
// abgelehnt.
function validateProfileBody(body, currentValues = {}) {
  const src = body && typeof body === "object" ? body : {};
  const values = {};
  for (const field of PROFILE_FIELDS) {
    const raw = src[field] == null ? "" : src[field];
    if (typeof raw !== "string") return { error: `Feld ${field} muss Text sein.` };
    const value = raw.trim();
    if (value.length > MAX_FIELD_LEN) return { error: `Feld ${field} darf höchstens ${MAX_FIELD_LEN} Zeichen haben.` };
    const pattern = FIELD_PATTERNS[field];
    const unchanged = currentValues[field] !== undefined && currentValues[field] !== null && value === currentValues[field];
    if (value && pattern && !unchanged && !pattern.test(value)) return { error: FIELD_PATTERN_HINTS[field] };
    values[field] = value;
  }
  return { values };
}

// vCard 3.0, minimal fields — same escaping/format as labels.emha.app's vCard label type
// (duplicated rather than cross-service-called, matching this stack's per-app-independence
// philosophy — see go.emha.app's own duplicated MAC-vendor lookup for the same reasoning).
function escapeVcardField(v) {
  // Zeilenumbrüche als \n (RFC 2426 5.8.4): roh würde ein Umbruch im Namen oder in der Telefonnummer
  // eine eigene vCard-Zeile beginnen (z. B. eine fremde URL: oder EMAIL: in den QR-Code schmuggeln).
  return String(v || "")
    .replace(/([\\;,])/g, "\\$1")
    .replace(/\r\n|\r|\n/g, "\\n");
}
function buildVcardQrContent({ name, phone, email }) {
  const lines = ["BEGIN:VCARD", "VERSION:3.0", `N:;${escapeVcardField(name)};;;`, `FN:${escapeVcardField(name)}`];
  if (phone) lines.push(`TEL:${escapeVcardField(phone)}`);
  if (email) lines.push(`EMAIL:${escapeVcardField(email)}`);
  lines.push("END:VCARD");
  return lines.join("\n");
}

function createApp({ pool, internalSecret = process.env.INTERNAL_SECRET || "", publicDir } = {}) {
  if (!pool) throw new Error("createApp: pool fehlt");
  const app = express();

  // Express 4's router does not catch a promise rejected inside an async handler — left alone, such a
  // request just hangs forever with no response ever sent, and the process-wide unhandledRejection net
  // in server.js only keeps the *process* alive, it does nothing for the *request*. Wrapping the route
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
  app.use((req, res, next) => {
    const got = Buffer.from(req.header("X-Internal-Auth") || "");
    const want = Buffer.from(internalSecret);
    if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      return res.status(403).type("text/plain").send("Forbidden");
    }
    next();
  });
  app.set("trust proxy", true);
  app.use(express.json({ limit: "16kb" }));
  // HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
  app.use(express.static(publicDir || path.join(__dirname, "..", "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));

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

  app.put("/api/profile", async (req, res) => {
    const username = currentUsername(req);
    if (!username) return res.status(401).json({ error: "Nicht angemeldet" });
    // Review-Nachbesserung: der schon gespeicherte Stand geht in die Validierung, damit ein
    // unveraendertes Altfeld (z. B. eine vor der Format-Pruefung gespeicherte PLZ) das Speichern
    // anderer Felder nicht blockiert -- siehe validateProfileBody().
    const { rows: currentRows } = await pool.query(
      "SELECT strasse, plz, ort, telefon FROM user_profiles WHERE authentik_username = $1",
      [username]
    );
    const { error, values } = validateProfileBody(req.body, currentRows[0] || {});
    if (error) return res.status(400).json({ error });
    await pool.query(
      `INSERT INTO user_profiles (authentik_username, strasse, plz, ort, telefon, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (authentik_username)
       DO UPDATE SET strasse = $2, plz = $3, ort = $4, telefon = $5, updated_at = now()`,
      [username, values.strasse, values.plz, values.ort, values.telefon]
    );
    res.json({ ok: true });
  });

  app.get("/api/vcard-qr", async (req, res) => {
    const username = currentUsername(req);
    if (!username) return res.status(401).json({ error: "Nicht angemeldet" });
    const name = headerUtf8(req, "X-Authentik-Name");
    const email = headerUtf8(req, "X-Authentik-Email");
    if (!name) return res.status(400).json({ error: "Kein Name im Konto hinterlegt" });
    const { rows } = await pool.query("SELECT telefon FROM user_profiles WHERE authentik_username = $1", [username]);
    const phone = rows[0] ? rows[0].telefon : "";
    const vcard = buildVcardQrContent({ name, phone, email });
    const qr = await QRCode.toDataURL(vcard, { margin: 1, width: 200 });
    res.json({ name, email, phone, qr, vcard });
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

  return app;
}

module.exports = { createApp, headerUtf8, validateProfileBody, escapeVcardField, buildVcardQrContent, MAX_FIELD_LEN, PROFILE_FIELDS };
