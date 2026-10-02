// Schlanker HTTP-Client für die Authentik-API (v3), ohne npm-Abhängigkeiten.
//
// Warum node:http statt fetch: Authentik wählt die Brand (und damit den Wiederherstellungs-
// Ablauf `flow_recovery`) nach dem Host-Kopf der Anfrage, und baut den Wiederherstellungslink mit
// `request.build_absolute_uri()` aus genau diesem Host. Im Docker-Netz sprechen wir aber
// `http://authentik-server:9000` an. fetch (undici) lässt den Host-Kopf nicht überschreiben,
// node:http schon. Wir schicken deshalb `Host: auth.<DOMAIN>` + `X-Forwarded-Proto: https`
// (Authentik vertraut allen privaten Bereichen, erreichbar ist es nur aus dem Netz auth — siehe
// docker-compose.yml AUTHENTIK_LISTEN__TRUSTED_PROXY_CIDRS und docs/betrieb/netze.md)
// und schreiben den zurückgegebenen Link zusätzlich auf die öffentliche Adresse um — doppelt hält.
//
// Belege (Authentik 2026.5.7, authentik/core/api/users.py `_create_recovery_link`,
// authentik/brands/utils.py `get_brand_for_request`): siehe docs/plans/2026-09-23-einstellungen-b.md.
"use strict";

const http = require("http");
const https = require("https");

class AuthentikError extends Error {
  constructor(message, { status = 0, data = null, code = "authentik-fehler" } = {}) {
    super(message);
    this.name = "AuthentikError";
    this.status = status;
    this.data = data;
    this.code = code;
  }
}

// DRF-Fehler sind {detail}, {non_field_errors:[…]} oder {feld:[…]}. Daraus ein lesbarer Satz —
// ohne Kopfzeilen oder Token, die Antwort enthält keine Geheimnisse.
function errorText(data) {
  if (!data || typeof data !== "object") return "";
  if (typeof data.detail === "string") return data.detail;
  const parts = [];
  for (const [key, val] of Object.entries(data)) {
    const msgs = Array.isArray(val) ? val : [val];
    const text = msgs.map((m) => (typeof m === "string" ? m : JSON.stringify(m))).join(" ");
    parts.push(key === "non_field_errors" ? text : `${key}: ${text}`);
  }
  return parts.join("; ");
}

function createClient({
  baseUrl = process.env.AUTHENTIK_API_URL || "http://authentik-server:9000",
  token = process.env.AUTHENTIK_SETTINGS_TOKEN || "",
  publicHost = process.env.AUTHENTIK_PUBLIC_HOST || (process.env.DOMAIN ? `auth.${process.env.DOMAIN}` : ""),
  timeoutMs = 10000,
} = {}) {
  const base = new URL(baseUrl);
  const lib = base.protocol === "https:" ? https : http;
  const prefix = base.pathname.replace(/\/+$/, "") + "/api/v3";

  function configured() {
    return Boolean(token);
  }

  function request(method, path, body) {
    if (!token) {
      return Promise.reject(
        new AuthentikError("Authentik-Zugang ist nicht eingerichtet (AUTHENTIK_SETTINGS_TOKEN fehlt).", {
          code: "nicht-eingerichtet",
          status: 503,
        })
      );
    }
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    };
    if (payload) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = payload.length;
    }
    if (publicHost) {
      headers.Host = publicHost;
      headers["X-Forwarded-Proto"] = "https";
    }
    return new Promise((resolve, reject) => {
      const req = lib.request(
        {
          protocol: base.protocol,
          hostname: base.hostname,
          port: base.port || (base.protocol === "https:" ? 443 : 80),
          method,
          path: prefix + path,
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let data = null;
            if (text) {
              try {
                data = JSON.parse(text);
              } catch {
                data = { detail: text.slice(0, 300) };
              }
            }
            if (res.statusCode >= 200 && res.statusCode < 300) return resolve(data);
            const code =
              res.statusCode === 401 || res.statusCode === 403
                ? "keine-berechtigung"
                : res.statusCode === 404
                  ? "nicht-gefunden"
                  : res.statusCode === 400
                    ? "abgelehnt"
                    : "authentik-fehler";
            reject(
              new AuthentikError(errorText(data) || `Authentik antwortete mit ${res.statusCode}.`, {
                status: res.statusCode,
                data,
                code,
              })
            );
          });
        }
      );
      req.on("timeout", () => req.destroy(new Error("Zeitüberschreitung")));
      req.on("error", (err) =>
        reject(
          new AuthentikError(`Authentik nicht erreichbar (${err.message}).`, { code: "nicht-erreichbar", status: 0 })
        )
      );
      if (payload) req.write(payload);
      req.end();
    });
  }

  // Alle Seiten einer Liste. Authentik paginiert mit {pagination:{next}, results}; next ist die
  // nächste Seitennummer oder 0. Obergrenze gegen Endlosschleifen bei kaputten Antworten.
  async function listAll(path, params = {}) {
    const out = [];
    let page = 1;
    for (let guard = 0; guard < 200 && page; guard++) {
      const qs = new URLSearchParams({ ...params, page: String(page), page_size: "100" });
      const data = await request("GET", `${path}?${qs}`);
      out.push(...((data && data.results) || []));
      page = (data && data.pagination && data.pagination.next) || 0;
    }
    return out;
  }

  // Link auf die öffentliche Adresse umschreiben (Pfad + Query bleiben).
  function publicLink(link) {
    if (!publicHost || typeof link !== "string") return link;
    try {
      const u = new URL(link);
      return `https://${publicHost}${u.pathname}${u.search}`;
    } catch {
      return link;
    }
  }

  return { request, listAll, publicLink, configured };
}

module.exports = { createClient, AuthentikError, errorText };
