// Dienst-zu-Dienst-Auth mit signierten Kurzzeit-Tokens (Paket service-auth, 2026-10-01).
// Liegt einmal in packages/stack-core (Paket @emha/stack-core); die Apps laden sie mit
// require("@emha/stack-core/service-auth") — keine Kopien mehr (Architektur-Review M1, 2026-11-19).
// Wächter scripts/test/service-auth-env.test.js. Betrieb, Entwicklungsmodus, Rotation: docs/betrieb/service-auth.md.
//
// Token   v1.<base64url(payload)>.<base64url(signatur)>, payload {iss, aud, iat, exp, jti},
//         Ed25519-Signatur über die Bytes "v1.<payloadB64>", exp - iat ≤ 300 s, jti 16 Zufallsbytes.
//         Header X-Service-Token. Nur node:crypto, kein Token-Dienst, keine Laufzeitabhängigkeit.
// Schlüssel SERVICE_KEY_<APP> (base64 PKCS8-DER) nur im eigenen Container,
//         SERVICE_PUBKEYS=app1:<base64 SPKI-DER>,app2:… überall (eine App darf zweimal stehen:
//         Rotation). Erzeugt von scripts/secrets/add-service-keys.sh.
//
// Nur Tokens (seit 2026-11-19, Paket vf-w3b-auth; strikt seit 2026-11-18, vorher Übergang mit
// SERVICE_AUTH_STRICT und den alten Dienst-Geheimnissen): Ein Empfänger nimmt auf Dienst-Routen NUR
// ein gültiges Token eines erlaubten Absenders an, ein Absender schickt NUR das Token. Ohne eigenen
// Schlüssel geht nichts raus (die Gegenseite antwortet 401/404) und nichts rein; Tests richten
// Schlüssel mit ./service-auth-testkit.js ein.
//
// Die App-Sperre (Caddy → App, Geheimnis INTERNAL_SECRET im Header X-Internal-Auth) ist davon
// getrennt und bleibt dauerhaft: hasLegacySecret() bzw. appLock() in ./http.js.
"use strict";
const crypto = require("node:crypto");

const TOKEN_HEADER = "X-Service-Token";
const LEGACY_HEADER = "X-Internal-Auth";
// Alte Absender-Header: werden beim Senden entfernt, nie mehr ausgewertet.
const LEGACY_CALLER_HEADERS = ["X-Stack-Caller", "X-Origin-App"];
const OWN_HEADERS = new Set([TOKEN_HEADER, LEGACY_HEADER, ...LEGACY_CALLER_HEADERS].map((h) => h.toLowerCase()));
const MAX_TTL = 300;
const SKEW = 30;
const DEFAULT_TIMEOUT_MS = 15000;
const LOG_EVERY_MS = 10 * 60 * 1000;

function normalizeApp(v) {
  const s = String(v || "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(s) ? s : "";
}
const envName = (app) => app.toUpperCase().replace(/-/g, "_");
const keyVar = (app) => `SERVICE_KEY_${envName(app)}`;

// ---- Protokoll: einmalig bzw. höchstens alle 10 Minuten je Schlüssel ----------------------------
const warned = new Set();
const lastLog = new Map();
function warnOnce(key, msg, log = console) {
  if (warned.has(key)) return;
  warned.add(key);
  log.warn(msg);
}
function logLimited(key, msg, log = console) {
  const now = Date.now();
  const last = lastLog.get(key);
  if (last !== undefined && now - last < LOG_EVERY_MS) return;
  if (lastLog.size > 2000) lastLog.clear();
  lastLog.set(key, now);
  log.warn(msg);
}

// ---- Eigene Identität -------------------------------------------------------------------------
// Reihenfolge: configure({app}) (server.js bzw. customers-caller.install) > SERVICE_APP >
// genau ein gesetztes SERVICE_KEY_<APP> in der Umgebung.
let configuredApp = "";
function configure({ app, env = process.env, log = console } = {}) {
  configuredApp = normalizeApp(app);
  if (configuredApp) startupCheck({ app: configuredApp, env, log });
  return configuredApp || null;
}
function currentApp(env = process.env) {
  if (configuredApp) return configuredApp;
  const fromEnv = normalizeApp(env.SERVICE_APP);
  if (fromEnv) return fromEnv;
  const keys = Object.keys(env).filter((k) => /^SERVICE_KEY_[A-Z0-9_]+$/.test(k) && env[k]);
  return keys.length === 1 ? normalizeApp(keys[0].slice("SERVICE_KEY_".length).replace(/_/g, "-")) : "";
}

// ---- Schlüssel --------------------------------------------------------------------------------
const privCache = new Map();
function privateKeyFor(app, env = process.env) {
  if (!app) return null;
  const b64 = String(env[keyVar(app)] || "").trim();
  if (!b64) return null;
  if (privCache.has(b64)) return privCache.get(b64);
  let key = null;
  try {
    const parsed = crypto.createPrivateKey({ key: Buffer.from(b64, "base64"), format: "der", type: "pkcs8" });
    if (parsed.asymmetricKeyType === "ed25519") key = parsed;
  } catch { /* ungültig → null */ }
  if (!key) warnOnce(`badpriv:${app}`, `service-auth (${app}): ${keyVar(app)} ist kein gültiger Ed25519-Schlüssel — Dienstaufrufe gehen ohne Token raus und werden abgelehnt.`);
  if (privCache.size > 50) privCache.clear();
  privCache.set(b64, key);
  return key;
}

let pubCache = { raw: null, map: new Map() };
// SERVICE_PUBKEYS → Map app → [KeyObject, …]. Ungültige Einträge werden übersprungen (Warnung).
function publicKeys(env = process.env) {
  const raw = String(env.SERVICE_PUBKEYS || "");
  if (pubCache.raw === raw) return pubCache.map;
  const map = new Map();
  for (const part of raw.split(",")) {
    const i = part.indexOf(":");
    if (i < 1) continue;
    const app = normalizeApp(part.slice(0, i));
    const b64 = part.slice(i + 1).trim();
    if (!app || !b64) continue;
    try {
      const key = crypto.createPublicKey({ key: Buffer.from(b64, "base64"), format: "der", type: "spki" });
      if (key.asymmetricKeyType !== "ed25519") throw new Error("kein Ed25519");
      if (!map.has(app)) map.set(app, []);
      map.get(app).push(key);
    } catch {
      warnOnce(`badpub:${app}:${b64.slice(0, 16)}`, `service-auth: öffentlicher Schlüssel für ${app} in SERVICE_PUBKEYS ist ungültig — übersprungen.`);
    }
  }
  pubCache = { raw, map };
  return map;
}

function hasOwnKey(app, env = process.env) {
  return !!privateKeyFor(normalizeApp(app), env);
}
// „Dienstaufrufe eingerichtet": diese App (configure/SERVICE_APP) hat einen gültigen eigenen
// Schlüssel. Ersetzt die alten Prüfungen „Geheimnis gesetzt?" an den Aufrufstellen.
function isReady(env = process.env) {
  return hasOwnKey(currentApp(env), env);
}
// „Anbindung an <target> eingerichtet": isReady() UND der Zieldienst steht in SERVICE_PUBKEYS UND er
// ist nicht per SERVICE_OFF (Kommaliste, z. B. "customers,settings") gezielt abgeschaltet. Ersetzt die
// früheren Einzel-Schalter je Geheimnis (CUSTOMERS_INTERNAL_SECRET gesetzt? …); SERVICE_OFF nutzen
// vor allem Tests, im Betrieb ist es leer.
function canCall(target, env = process.env) {
  const normalized = normalizeApp(target);
  const t = normalized === "sites-gateway" ? "sites" : normalized;
  if (!t || !isReady(env)) return false;
  const off = String(env.SERVICE_OFF || "").split(",").map(normalizeApp).filter(Boolean);
  return !off.includes(t) && publicKeys(env).has(t);
}

function startupCheck({ app, env = process.env, log = console } = {}) {
  const me = normalizeApp(app) || currentApp(env);
  if (!me) return;
  if (!hasOwnKey(me, env)) {
    warnOnce(`start:key:${me}`, `service-auth (${me}): ${keyVar(me)} fehlt — Dienstaufrufe von und zu dieser App schlagen fehl (scripts/secrets/add-service-keys.sh).`, log);
  } else if (publicKeys(env).size === 0) {
    warnOnce(`start:pub:${me}`, `service-auth (${me}): SERVICE_PUBKEYS fehlt — eingehende Tokens sind nicht prüfbar, Dienst-Routen lehnen alles ab.`, log);
  } else if (typeof log.log === "function") {
    log.log(`service-auth (${me}): eingerichtet — Dienst-Routen nur per Token.`);
  }
}

// ---- Token ------------------------------------------------------------------------------------
function signServiceToken({ iss, aud, ttlSeconds = MAX_TTL, now = Date.now(), env = process.env } = {}) {
  const from = normalizeApp(iss) || currentApp(env);
  const to = normalizeApp(aud);
  if (!from || !to) return null;
  const key = privateKeyFor(from, env);
  if (!key) return null;
  const ttl = Math.max(1, Math.min(MAX_TTL, Math.floor(Number(ttlSeconds) || MAX_TTL)));
  const iat = Math.floor(now / 1000);
  const payload = { iss: from, aud: to, iat, exp: iat + ttl, jti: crypto.randomBytes(16).toString("base64url") };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.sign(null, Buffer.from(`v1.${body}`), key).toString("base64url");
  return `v1.${body}.${sig}`;
}

// Wiederholsperre: jti → exp (Sekunden), aufgeräumt bei jedem 100. Aufruf.
const seenJti = new Map();
let verifyCalls = 0;
function sweepJti(nowS) {
  for (const [jti, exp] of seenJti) if (exp + SKEW < nowS) seenJti.delete(jti);
}

const fail = (reason) => ({ ok: false, reason });
const B64URL = /^[A-Za-z0-9_-]+$/;

function verifyServiceToken(token, { aud, now = Date.now(), env = process.env } = {}) {
  const nowS = Math.floor(now / 1000);
  if (++verifyCalls % 100 === 0) sweepJti(nowS);
  if (typeof token !== "string" || token.length > 2048) return fail("malformed");
  const parts = token.trim().split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !B64URL.test(parts[1]) || !B64URL.test(parts[2])) return fail("malformed");
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")); } catch { return fail("malformed"); }
  if (!payload || typeof payload !== "object") return fail("malformed");
  const iss = normalizeApp(payload.iss);
  const { iat, exp, jti } = payload;
  if (!iss || iss !== payload.iss || typeof payload.aud !== "string" || !Number.isInteger(iat) || !Number.isInteger(exp)
    || typeof jti !== "string" || !B64URL.test(jti) || jti.length < 16 || jti.length > 64) return fail("malformed");
  const keys = publicKeys(env).get(iss);
  if (!keys || !keys.length) return fail("unknown-iss");
  const data = Buffer.from(`v1.${parts[1]}`);
  const sig = Buffer.from(parts[2], "base64url");
  let valid = false;
  for (const key of keys) {
    try { if (crypto.verify(null, data, key, sig)) valid = true; } catch { /* nächster Schlüssel */ }
  }
  if (!valid) return fail("bad-signature");
  const want = normalizeApp(aud);
  if (!want || payload.aud !== want) return fail("wrong-aud");
  if (exp <= iat || exp - iat > MAX_TTL) return fail("ttl");
  if (iat > nowS + SKEW) return fail("not-yet-valid");
  if (exp < nowS - SKEW) return fail("expired");
  if (seenJti.has(jti)) return fail("replay");
  seenJti.set(jti, exp);
  return { ok: true, iss };
}

// ---- Anfragen lesen ---------------------------------------------------------------------------
function headerOf(req, name) {
  let v;
  if (typeof req.get === "function") v = req.get(name);
  else if (typeof req.header === "function") v = req.header(name);
  else v = req.headers && req.headers[name.toLowerCase()];
  if (Array.isArray(v)) v = v[0];
  return v == null ? "" : String(v);
}
function safeEqual(a, b) {
  if (!a || !b) return false;
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
const listOf = (v) => (typeof v === "function" ? v() : v) || [];
const secretsOf = (v) => [].concat(listOf(v)).map((s) => String(s || "")).filter(Boolean);

// Geheimnis der App-Sperre (Caddy → App) im Header X-Internal-Auth (zeitkonstant, alle Kandidaten
// werden verglichen). Nur noch dafür — Dienst-Routen prüfen ausschließlich Tokens.
function hasLegacySecret(req, secrets) {
  const got = headerOf(req, LEGACY_HEADER);
  if (!got) return false;
  let ok = false;
  for (const s of secretsOf(secrets)) if (safeEqual(got, s)) ok = true;
  return ok;
}
// Per Token bestätigter Aufrufer einer Dienst-Route (sonst "").
function callerApp(req) {
  return (req && req.serviceCaller) || "";
}
function logPath(req) {
  const raw = String(req.originalUrl || req.url || req.path || "").split("?")[0];
  return raw.split("/").map((seg) => (/^[0-9]+$|^[0-9a-f-]{12,}$|@/i.test(seg) ? ":id" : seg)).join("/").slice(0, 120);
}
const ipOf = (req) => String(req.ip || (req.socket && req.socket.remoteAddress) || "?");

function accept(req, iss, via) {
  req.serviceCaller = iss || null;
  req.serviceAuthVia = via;
  return { ok: true, iss: iss || null, via };
}

// Baustein für Empfänger mit eigener Allowlist-Logik (customers/lib/caller-auth.js, settings):
// Token der Anfrage prüfen (null = keins mitgeschickt; ein ungültiges wird protokolliert) …
// Das Ergebnis hängt an der Anfrage: prüfen zwei Stellen dieselbe Anfrage (Router + Route), darf die
// zweite nicht an der eigenen Wiederholsperre (jti) scheitern.
const CHECKED = Symbol.for("stack.serviceAuth.checked");
function verifyRequestToken(req, { app, env = process.env, log = console } = {}) {
  const me = normalizeApp(app) || currentApp(env);
  const token = headerOf(req, TOKEN_HEADER);
  if (!token || !me) return null;
  const prev = req[CHECKED];
  if (prev && prev.token === token && prev.aud === me) return prev.result;
  const v = verifyServiceToken(token, { aud: me, env });
  if (!v.ok) logLimited(`bad:${v.reason}:${ipOf(req)}:${logPath(req)}`, `service-auth: Token abgelehnt (${v.reason}) ${ipOf(req)} ${logPath(req)}`, log);
  try { req[CHECKED] = { token, aud: me, result: v }; } catch { /* eingefrorenes Test-Double */ }
  return v;
}
// Kern der Empfängerprüfung. allow = erlaubte iss; "*" = jede App aus SERVICE_PUBKEYS.
// Fehlt allow (undefined/null), wird ABGELEHNT (Audit-Nachprüfung 2026-12-02, A1): die Aufrufer
// schlagen allow je Pfad in einer Tabelle nach — ein Pfad ohne Eintrag (z. B. in anderer
// Groß-/Kleinschreibung, die Express trotzdem zuordnet) lieferte undefined und galt als „alle".
// Setzt bei Erfolg req.serviceCaller/-AuthVia. Kein/ungültiges Token → 401, fremder Absender → 403.
function authenticateService(req, { app, allow, env = process.env, log = console } = {}) {
  const me = normalizeApp(app) || currentApp(env);
  const any = allow === "*";
  const allowList = any || allow == null ? [] : [].concat(listOf(allow)).map(normalizeApp).filter(Boolean);
  const v = verifyRequestToken(req, { app: me, env, log });
  if (!v) return { ok: false, status: 401, reason: "missing" };
  if (!v.ok) return { ok: false, status: 401, reason: v.reason };
  if (any || allowList.includes(v.iss)) return accept(req, v.iss, "token");
  logLimited(`deny:${v.iss}:${logPath(req)}`, `service-auth: ${v.iss} darf ${req.method || ""} ${logPath(req)} nicht aufrufen — abgelehnt.`, log);
  return { ok: false, status: 403, reason: "not-allowed", iss: v.iss };
}

// Express-Middleware. rejectStatus überschreibt den Status der Ablehnung (manche Endpunkte
// antworten bewusst immer 404, damit ein Fremdaufrufer nichts unterscheiden kann).
function serviceAuth({ app, allow, rejectStatus, env = process.env, log = console } = {}) {
  startupCheck({ app, env, log });
  return function serviceAuthMiddleware(req, res, next) {
    const r = authenticateService(req, { app, allow, env, log });
    if (r.ok) return next();
    const status = rejectStatus || r.status;
    if (status === 404) return res.status(404).end();
    return res.status(status).type("text/plain").send(status === 403 ? "Forbidden" : "Unauthorized");
  };
}

// Nutzer-/Gruppen-Kopfzeilen (X-Console-Actor/-Groups …) gelten nur vom legitimen Absender.
// Nur per Token bestätigt und nur iss ∈ trusted.
function trustCallerContext(req, trusted = ["customers"], { log = console } = {}) {
  if (req.serviceAuthVia === "token" && [].concat(trusted).includes(req.serviceCaller)) return true;
  if (headerOf(req, "X-Console-Actor") || headerOf(req, "X-Console-Groups")) {
    logLimited(`ctx:${req.serviceCaller || "?"}:${logPath(req)}`, `service-auth: Nutzer-Kopfzeilen von ${req.serviceCaller || "unbekannt"} ignoriert (${logPath(req)}).`, log);
  }
  return false;
}

// ---- Absender ---------------------------------------------------------------------------------
function plainHeaders(headers) {
  const out = {};
  if (!headers) return out;
  if (typeof headers.forEach === "function" && !Array.isArray(headers)) {
    headers.forEach((v, k) => { out[k] = v; });
    return out;
  }
  const entries = Array.isArray(headers) ? headers : Object.entries(headers);
  for (const [k, v] of entries) out[k] = v;
  return out;
}

// Header für einen Dienstaufruf: das Token (falls eigener Schlüssel). Vom Aufrufer gesetzte
// X-Service-Token/X-Internal-Auth/X-Stack-Caller/X-Origin-App werden entfernt — ein Dienst-Geheimnis
// geht nie mehr mit.
function serviceHeaders(targetApp, { headers, iss, env = process.env } = {}) {
  const out = {};
  for (const [k, v] of Object.entries(plainHeaders(headers))) if (!OWN_HEADERS.has(String(k).toLowerCase())) out[k] = v;
  const me = normalizeApp(iss) || currentApp(env);
  const token = signServiceToken({ iss: me, aud: targetApp, env });
  if (token) out[TOKEN_HEADER] = token;
  return out;
}

// Basis-URL wie bei den vorhandenen Wrappern: <APP>_URL, sonst http://<app>:3000.
function serviceUrl(targetApp, pathOrUrl = "/", env = process.env) {
  const s = String(pathOrUrl || "/");
  if (/^https?:\/\//i.test(s)) return s;
  const app = normalizeApp(targetApp);
  const base = String(env[`${envName(app)}_URL`] || `http://${app}:3000`).replace(/\/+$/, "");
  return base + (s.startsWith("/") ? s : `/${s}`);
}

// fetch für Dienstaufrufe. init wie fetch plus timeoutMs (Vorgabe 15 s, wenn kein
// eigenes signal), fetch (Ersatz für Tests), iss. Kein Redirect (manual). Liefert die Response;
// Verbindungsfehler/Timeout werfen den Originalfehler mit .status (502 bzw. 504) und .service.
async function serviceFetch(targetApp, pathOrUrl, init = {}) {
  const { timeoutMs, fetch: fetchImpl, iss, env = process.env, ...rest } = init || {};
  const aud = normalizeApp(targetApp);
  if (!aud) throw new TypeError(`serviceFetch: ungültiger Zieldienst „${targetApp}"`);
  const url = serviceUrl(aud, pathOrUrl, env);
  const headers = serviceHeaders(aud, { headers: rest.headers, iss, env });
  let signal = rest.signal || undefined;
  const ms = timeoutMs != null ? Number(timeoutMs) : signal ? 0 : DEFAULT_TIMEOUT_MS;
  if (ms > 0) signal = signal ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);
  const opts = { ...rest, headers, redirect: rest.redirect || "manual" };
  if (signal) opts.signal = signal;
  const f = fetchImpl || globalThis.fetch;
  try {
    return await f(url, opts);
  } catch (err) {
    if (err && typeof err === "object" && err.status == null) {
      try {
        err.status = /abort|timeout/i.test(`${err.name} ${err.message}`) ? 504 : 502;
        err.service = aud;
      } catch { /* eingefrorener Fehler */ }
    }
    throw err;
  }
}

// Nur für Tests: Zustand zurücksetzen.
function _reset() {
  configuredApp = "";
  privCache.clear();
  pubCache = { raw: null, map: new Map() };
  seenJti.clear();
  warned.clear();
  lastLog.clear();
  verifyCalls = 0;
}
const _jtiCount = () => seenJti.size;

module.exports = {
  TOKEN_HEADER,
  MAX_TTL,
  configure,
  currentApp,
  signServiceToken,
  verifyServiceToken,
  authenticateService,
  verifyRequestToken,
  serviceAuth,
  trustCallerContext,
  serviceFetch,
  serviceHeaders,
  serviceUrl,
  hasLegacySecret,
  callerApp,
  hasOwnKey,
  isReady,
  canCall,
  startupCheck,
  publicKeys,
  logLimited,
  _reset,
  _jtiCount,
};
