// Chat-Kanäle (P14): ein POST an die eingehende Webhook-Adresse eines Kanals — mit dem SSRF-Schutz
// der tickets-Webhooks (tickets/lib/webhooks.js, hier als Kopie des Musters, kein Import über die
// App-Grenze):
//   - nur https, keine Zugangsdaten und kein Anker in der Adresse, keine internen Namen
//   - vor JEDEM Versuch wird der Name aufgelöst und gegen lib/ssrf-guard.js geprüft (private,
//     lokale, Link-Local- und Metadaten-Adressen gesperrt); verbunden wird genau mit der geprüften
//     Adresse (DNS-Pinning über `lookup`), TLS prüft weiter den Hostnamen
//   - keine Weiterleitungen (ein 3xx ist ein Fehler, dem Ziel wird nie gefolgt)
//   - 5 s Zeitgrenze gesamt, Antwort höchstens 64 KB (darüber wird abgebrochen)
// Die Adresse ist ein Geheimnis (der Pfad trägt das Token): sie steht in keiner Fehlermeldung und in
// keinem Log — nur der Host.
"use strict";
const https = require("https");
const net = require("net");
const SSRF = require("@emha/stack-core/ssrf-guard");

const TIMEOUT_MS = 5000;
const MAX_RESPONSE = 64 * 1024;
const URL_MAX = 1000; // Teams-Workflow-Adressen mit Signatur sind lang

function hostOf(u) {
  return u.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
}

// Statische Prüfung; die DNS-Prüfung folgt vor jedem Versuch (createSender).
function checkUrl(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return { error: "Adresse: erforderlich." };
  if (s.length > URL_MAX) return { error: `Adresse: höchstens ${URL_MAX} Zeichen.` };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { error: "Adresse: keine gültige Adresse." };
  }
  if (u.protocol !== "https:") return { error: "Adresse: nur https:// ist erlaubt." };
  if (u.username || u.password) return { error: "Adresse: keine Zugangsdaten in der Adresse." };
  if (u.hash) return { error: "Adresse: ohne #-Anker." };
  const host = hostOf(u);
  if (!host) return { error: "Adresse: Hostname fehlt." };
  if (net.isIP(host)) {
    if (SSRF.isBlockedIp(host)) return { error: "Adresse: private, lokale und interne Adressen sind nicht erlaubt." };
  } else {
    if (!host.includes(".")) return { error: "Adresse: vollständigen Hostnamen angeben (z. B. hooks.example.com)." };
    if (/(^|\.)(localhost|local|internal|intranet|lan|home\.arpa|localdomain)$/.test(host)) return { error: "Adresse: interne Namen sind nicht erlaubt." };
  }
  return { value: u.toString(), host };
}

// Hinweis für die Oberfläche: nur Host (mit Port), nie Pfad oder Query.
function hostHint(raw) {
  try {
    const u = new URL(String(raw));
    return u.host.toLowerCase();
  } catch {
    return "";
  }
}

// Standard-Zustellung: POST mit fest aufgelöster Adresse (DNS-Pinning), ohne Weiterleitungen.
// `request` ist https.request; Tests reichen eine Attrappe herein.
function createTransport({ request = https.request } = {}) {
  return function transport({ url, ip, headers, body, timeoutMs = TIMEOUT_MS, maxResponse = MAX_RESPONSE }) {
    return new Promise((resolve) => {
      let u;
      try {
        u = new URL(url);
      } catch {
        return resolve({ error: "Adresse ungültig" });
      }
      const family = net.isIPv6(ip) ? 6 : 4;
      const payload = Buffer.from(String(body), "utf8");
      let done = false;
      let req = null;
      const timer = setTimeout(() => {
        try { if (req) req.destroy(); } catch { /* schon zu */ }
        finish({ error: "Zeitüberschreitung" });
      }, timeoutMs);
      if (timer.unref) timer.unref();
      function finish(result) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
      }
      req = request({
        protocol: "https:",
        hostname: hostOf(u),
        port: u.port || 443,
        path: `${u.pathname}${u.search}`,
        method: "POST",
        agent: false,
        headers: { ...headers, "Content-Length": String(payload.length) },
        lookup: (_host, opts, cb) => (opts && opts.all ? cb(null, [{ address: ip, family }]) : cb(null, ip, family)),
        timeout: timeoutMs,
      }, (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          if (done) return;
          size += chunk.length;
          if (size > maxResponse) {
            // Zu groß: nicht weiterlesen. Der Status steht, ausgewertet wird der Text nicht.
            try { res.destroy(); } catch { /* schon zu */ }
            finish({ status: res.statusCode, truncated: true });
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => finish({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", () => finish({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("timeout", () => {
        try { req.destroy(); } catch { /* schon zu */ }
        finish({ error: "Zeitüberschreitung" });
      });
      // Nur der Fehlercode (ECONNREFUSED …), nie err.message: dort kann die Adresse stehen.
      req.on("error", (err) => finish({ error: /^[A-Z][A-Z0-9_]{2,30}$/.test(String(err && err.code)) ? err.code : "Verbindungsfehler" }));
      req.end(payload);
    });
  };
}

// Ordnet eine Antwort ein. dauerhaft = Wiederholen ist sinnlos (Adresse widerrufen, Ziel gesperrt,
// Weiterleitung); vorübergehend = später noch einmal versuchen (5xx, 408, 425, 429, Netz, Zeit).
function classify(r) {
  if (r.error) return { ok: false, permanent: false, error: r.error };
  const status = r.status;
  if (status >= 200 && status < 300) return { ok: true, status };
  if (status >= 300 && status < 400) return { ok: false, permanent: true, status, error: `Weiterleitung (HTTP ${status}) wird nicht verfolgt` };
  const permanent = status >= 400 && status < 500 && ![408, 425, 429].includes(status);
  // Slack nennt den Grund als kurzes Wort („no_service“, „invalid_token“). Nur dieses Muster wird
  // übernommen — sonstiger Antworttext könnte die Adresse spiegeln.
  const code = String(r.body || "").trim();
  const reason = /^[a-z][a-z_]{2,40}$/.test(code) ? `: ${code}` : "";
  return { ok: false, permanent, status, error: `HTTP ${status}${reason}` };
}

// send(url, jsonString) → { ok, permanent?, status?, error?, host }
function createSender({ transport = createTransport(), resolveTarget = SSRF.resolveTarget, timeoutMs = TIMEOUT_MS } = {}) {
  return async function send(url, body) {
    const check = checkUrl(url);
    if (check.error) return { ok: false, permanent: true, error: check.error, host: "" };
    const host = check.host;
    let ip;
    try {
      ip = await resolveTarget(host);
    } catch (err) {
      if (err && err.code === "EBLOCKEDTARGET") return { ok: false, permanent: true, error: "Ziel zeigt auf eine interne Adresse — gesperrt", host };
      return { ok: false, permanent: false, error: "Hostname nicht auflösbar", host };
    }
    let result;
    try {
      result = await transport({
        url: check.value,
        ip,
        headers: { "Content-Type": "application/json", "User-Agent": "Einstellungen-Chat/1" },
        body,
        timeoutMs,
        maxResponse: MAX_RESPONSE,
      });
    } catch {
      result = { error: "Verbindungsfehler" };
    }
    return { ...classify(result || { error: "Verbindungsfehler" }), host };
  };
}

module.exports = { TIMEOUT_MS, MAX_RESPONSE, URL_MAX, checkUrl, hostHint, hostOf, createTransport, createSender, classify };
