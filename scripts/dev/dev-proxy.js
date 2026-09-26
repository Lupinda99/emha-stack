#!/usr/bin/env node
// Lokaler Entwicklungs-Proxy: spielt fuer GENAU EINE App das, was im Stack Caddy + Authentik +
// shared-Container zusammen tun, damit eine App-Oberflaeche ohne Docker und ohne SSO im Browser
// geprueft werden kann (hell/dunkel, Leerzustaende, Formulare).
//
//   node scripts/dev/dev-proxy.js --app tickets --upstream 3000 --port 8080
//   (die App selbst vorher starten: INTERNAL_SECRET=dev-secret TICKETS_DATA_DIR=... node server.js)
//
// Was er tut:
//   - /shared/*  aus ./shared ausliefern; brand.js wird wie im shared-Container aus der Umgebung
//                gerendert (DOMAIN/BRAND_* aus der Umgebung, sonst Platzhalter).
//   - alles andere an http://127.0.0.1:<upstream> weiterreichen und dabei die Header setzen, die
//                sonst Caddy nach forward_auth setzt: X-Internal-Auth (= INTERNAL_SECRET, Vorgabe
//                "dev-secret") und X-Authentik-* fuer einen fiktiven Benutzer.
//
// Nur fuer die lokale Entwicklung. Nichts hiervon laeuft im Stack, nichts landet in einem Image.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf("--" + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const APP = arg("app", "app");
const UPSTREAM = Number(arg("upstream", "3000"));
const PORT = Number(arg("port", "8080"));
const SECRET = process.env.INTERNAL_SECRET || "dev-secret";
// Console-API (Ops-Console, seit 2026-09-22): im Stack leitet Caddy /api/console/* auf JEDEM Host
// an den Kundenstamm weiter (Snippet console_api). Lokal uebernimmt das --console <port> — der Port
// einer lokal laufenden customers-Instanz; ohne Angabe geht /api/console/* wie alles andere an die
// App (die dann 404 liefert, die Shell laeuft trotzdem im statischen Modus).
const CONSOLE = Number(arg("console", "0"));
const CONSOLE_SECRET = process.env.CUSTOMERS_UI_SECRET || process.env.CUSTOMERS_INTERNAL_SECRET || SECRET;
// Zweites Console-Geheimnis (X-Console-Auth, nur Caddy + customers): die customers-Instanz muss
// mit demselben CONSOLE_PROXY_SECRET laufen (Vorgabe "dev-secret").
const CONSOLE_PROXY_SECRET = process.env.CONSOLE_PROXY_SECRET || "dev-secret";
const SHARED_DIR = path.resolve(__dirname, "../../shared");
const USER = {
  "X-Authentik-Username": process.env.DEV_USERNAME || "mmustermann",
  "X-Authentik-Name": process.env.DEV_NAME || "Max Mustermann",
  "X-Authentik-Email": process.env.DEV_EMAIL || "max.mustermann@example.com",
  "X-Authentik-Groups": process.env.DEV_GROUPS || `admins|tool-${APP}`,
  "X-Authentik-Uid": "dev-uid-1",
};
const MIME = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".html": "text/html", ".woff2": "font/woff2", ".woff": "font/woff", ".png": "image/png", ".md": "text/plain" };

function renderBrand(src) {
  const env = (k, d) => JSON.stringify(process.env[k] ?? d);
  return src
    .replace('{{env "DOMAIN" | toJson}}', env("DOMAIN", "localhost"))
    .replace('{{env "BRAND_NAME" | toJson}}', env("BRAND_NAME", "Demo-Stack"))
    .replace('{{env "BRAND_WORDMARK" | toJson}}', env("BRAND_WORDMARK", "demo"))
    .replace('{{env "BRAND_TAGLINE" | toJson}}', env("BRAND_TAGLINE", "Werkzeuge fuer Systemhaeuser"));
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname.startsWith("/shared/")) {
      const rel = path.normalize(url.pathname.slice("/shared/".length)).replace(/^([.][.][\\/])+/, "");
      const file = path.join(SHARED_DIR, rel);
      if (!file.startsWith(SHARED_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404).end("not found");
        return;
      }
      let body = fs.readFileSync(file);
      if (rel === "brand.js") body = Buffer.from(renderBrand(body.toString("utf8")));
      res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
      res.end(body);
      return;
    }
    const toConsole = CONSOLE > 0 && url.pathname.startsWith("/api/console/");
    const headers = { ...req.headers, "x-internal-auth": toConsole ? CONSOLE_SECRET : SECRET, "x-forwarded-proto": "http", "x-forwarded-host": `localhost:${PORT}` };
    for (const [k, v] of Object.entries(USER)) headers[k.toLowerCase()] = Buffer.from(v, "utf8").toString("latin1");
    if (toConsole) headers["x-console-auth"] = CONSOLE_PROXY_SECRET;
    const up = http.request({ host: "127.0.0.1", port: toConsole ? CONSOLE : UPSTREAM, method: req.method, path: req.url, headers }, (ur) => {
      res.writeHead(ur.statusCode, ur.headers);
      ur.pipe(res);
    });
    up.on("error", (err) => {
      res.writeHead(502, { "content-type": "text/plain" }).end("upstream nicht erreichbar: " + err.message);
    });
    req.pipe(up);
  })
  .listen(PORT, "127.0.0.1", () => {
    console.log(`dev-proxy fuer ${APP}: http://localhost:${PORT} -> 127.0.0.1:${UPSTREAM} (Benutzer ${USER["X-Authentik-Name"]}, Gruppen ${USER["X-Authentik-Groups"]})`);
  });
