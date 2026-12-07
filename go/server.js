require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// go.emha.app — multi-carrier tracking service. Short codes live at the site root, so the admin
// SPA + its API are namespaced under /app and /api; see caddy/Caddyfile's go.emha.app block for the
// public/authenticated split. This file only wires middleware + routers and starts the jobs; all
// logic lives in lib/ (unit-tested) and routes/ (integration-tested inside the container).
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "go" });
const express = require("express");
const path = require("path");
const { pool, initDb, getSetting } = require("./lib/db");
const { loadAsnDb } = require("./lib/asn");
const publicRoutes = require("./routes/public");
const admin = require("./routes/admin");
const carriers = require("./routes/carriers");
const mailings = require("./routes/mailings");
const campaigns = require("./routes/campaigns");
const stats = require("./routes/stats");
const internal = require("./routes/internal");
const reports = require("./routes/reports");
const { sameOriginGuard } = require("@emha/stack-core/same-origin");
const { RULES: PERM_RULES, guard: perms } = require("./lib/permissions");
const { BASE_URL, BRAND_NAME } = require("./lib/util");
const { notify } = require("@emha/stack-core/stack-mail");
const { createDigestJob } = require("./lib/link-digest");
const { runRetention: retentionPass } = require("./lib/retention");
const { createHealthJob } = require("./lib/link-health");
// Logos für die Druckansicht der Berichte (G-5): /api/branding/company-logo und …/customer-logo/:id,
// Kopie von settings/client/stack-branding.js.
const { createBranding } = require("@emha/stack-core/stack-branding");
const { appLock, headerUtf8 } = require("@emha/stack-core/http");

const app = express();

// Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).

app.use(require("@emha/stack-core/http").apiPathGuard());

// Express 4 faengt eine abgelehnte Zusage aus einem async-Handler nicht: die Anfrage haengt dann
// stillschweigend, statt sauber zu scheitern. Einmal hier, vor jeder Routenregistrierung, werden
// die Routenmethoden umhuellt, damit jede Ablehnung bei der Fehler-Middleware unten landet.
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

// "ok", bei betroffenem Kundenkreis (settings lange weg, kein Dienstschlüssel) mit Zusatz — bleibt 200.
app.get("/healthz", (req, res) => res.status(200).send(require("@emha/stack-core/stack-perms").healthLine()));
// Bereitschaft getrennt von Lebendigkeit (Masterplan Kap. 158): ohne Datenbank kein Verkehr.
app.get("/readyz", async (req, res) => {
  try {
    await Promise.race([pool.query("SELECT 1"), new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 2000))]);
    res.status(200).send("ready");
  } catch {
    res.status(503).send("db");
  }
});

// Kunden-Cockpit-Route für den zentralen Kundenstamm: eigene Auth-Sperre (nur
// Dienst-Token, siehe routes/internal.js), registriert VOR der normalen
// Internal-Auth-Sperre unten, damit der Kundenstamm sie direkt im Docker-Netz erreicht, ohne
// go's eigenes INTERNAL_SECRET zu kennen.
internal.mount(app);

// Internal-secret gate: this service has no login of its own, it trusts the X-Authentik-* headers
// Caddy sets after forward_auth. Anything on the `edge` network (Caddy and every app) could reach port 3000 directly and
// bypass that check, so Caddy stamps every legitimate request with a shared secret — in every
// handle block, including the public ones.
// App-Sperre (Caddy → go): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use(appLock(INTERNAL_SECRET));
app.set("trust proxy", true);

// Public routes register their own per-route body parsers (json 16kb / raw). Register them before
// the /api admin JSON parser so the admin parser can't swallow a raw upload or a public beacon.
publicRoutes.mount(app);
// Ab hier nur noch die angemeldete Oberflaeche: aendernde Anfragen muessen aus derselben Origin
// kommen (lib/same-origin.js). Die oeffentlichen Beacon-/Konversions-Routen sind oben schon
// registriert und werden davon nicht erreicht.
app.use("/api", sameOriginGuard);
app.use("/api", express.json({ limit: "1mb" }));
// Rechte aus den Rollen der Einstellungen (lib/permissions.js, Rechte-Katalog 2026-09-26) — vor
// den Routen der Oberfläche; fail-closed: ohne Auskunft von settings (nach Cache) 503.
app.use("/api", perms.middleware(PERM_RULES));
// Kundenkreis (Spec 2026-12-07, 4.5): Konten mit eingeschränktem Kundenkreis bekommen auf /api/* 403, weil diese App noch nicht nach Kunden filtert. Ohne Wirkung bei SCOPE_ENFORCE=off (Vorgabe).
app.use(require("@emha/stack-core/stack-scope").scopeLock({ app: "go", isAdmin: (req) => headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins"), username: (req) => headerUtf8(req, "X-Authentik-Username"), skip: /^\/api\/(internal|health|conversions|beacon|hits\/[^/]+\/(client|gps))(\/|$)/i }));
admin.mount(app);
carriers.mount(app);
mailings.mount(app);
campaigns.mount(app);
stats.mount(app);
reports.mount(app);
createBranding({ app: "go" }).mountRoutes(app);
// HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
app.use("/app", express.static(path.join(__dirname, "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));

// Short-code redirect + carrier delivery catch-alls (/:code) MUST be last so they never shadow
// /app, /api or the static assets above.
publicRoutes.mountCatchAll(app);

// Zentrale Fehler-Middleware (vierstellige Signatur, zuletzt registriert, wie Express es verlangt).
// Gibt niemals err.message nach aussen: was hier ankommt, hat keine Route in eine eigene klare
// Meldung uebersetzt, enthaelt also Interna (Stack, SQL-Fragmente, Pfade). Oeffentliche Traeger
// sind ueber diese Routen erreichbar — dort darf nichts durchsickern.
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

process.on("unhandledRejection", (err) => console.error("Unhandled rejection (request failed, service kept running):", err));

// Täglicher Aufbewahrungslauf (Standard aus): leert IP, Koordinaten, GPS und Geräte-Merkmale
// älterer Treffer sowie die IPs der Besucher (lib/retention.js); Land/Stadt/ASN bleiben.
const runRetention = () => retentionPass({ pool, getSetting }).catch((err) => console.error("retention failed", err));
setInterval(runRetention, 24 * 3600 * 1000).unref();

// Wöchentlicher Link-Bericht (Ausbau 2026-09-24, Paket H): kein eigener Sekret, nutzt
// das Dienst-Token wie tickets/status/share/doku (lib/stack-mail.js). Ohne Dienst-Schlüssel
// in der Umgebung bleibt start() ein No-Op — siehe Bericht.
const linkDigest = createDigestJob({ pool, notify, baseUrl: BASE_URL, brandName: BRAND_NAME });
linkDigest.start();

// Link-Gesundheit (G-6): täglich die Ziele aller aktiven Links prüfen, erster Lauf 15 min nach dem Start.
createHealthJob({ pool }).start();

// Endgültig gelöschte Kunden (Audit E6): stündlich und nach dem Start die go-Daten dieser Kunden
// samt Upload-Dateien löschen (lib/customer-purge.js). Ohne erfolgreichen Abruf des Kundenstamms
// ist die Menge leer — dann wird nichts gelöscht.
const { purgeCustomerData } = require("./lib/customer-purge");
const { sharedCustomersProxy } = require("./lib/customers");
const { UPLOAD_ROOT } = require("./lib/uploads");
const runCustomerPurge = () =>
  sharedCustomersProxy()
    .purgedIds()
    .then((purged) => purgeCustomerData({ pool, purged, uploadRoot: UPLOAD_ROOT }))
    .catch((err) => console.error("go: Kunden-Purge fehlgeschlagen", err));
setInterval(runCustomerPurge, 3600 * 1000).unref();

loadAsnDb();
initDb()
  .then(() => {
    runRetention();
    runCustomerPurge();
    app.listen(3000, () => console.log("go v2 listening on 3000"));
  })
  .catch((err) => {
    console.error("DB init failed", err);
    process.exit(1);
  });
