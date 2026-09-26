// Microsoft 365 über Microsoft Graph mit Client-Credentials (App-Registrierung in Entra ID,
// Anwendungsberechtigungen Mail.Send und für den Eingang Mail.ReadWrite). Kein Nutzer-OAuth,
// keine Redirect-URI.
//
// Senden geht im MIME-Format (POST /users/{postfach}/sendMail, Content-Type text/plain, Rumpf =
// base64-kodierte MIME-Nachricht). Warum nicht JSON: nur so bleiben In-Reply-To/References
// erhalten — die Graph-JSON-Nachricht erlaubt in internetMessageHeaders ausschließlich X-Header,
// und ohne diese Header sortiert der Mailclient des Kunden die Ticketantwort nicht in den Verlauf.
// Graph begrenzt die Anfrage auf 4 MB; größere Nachrichten lehnen wir vorher mit Klartext ab.
//
// Eingang: ungelesene Nachrichten des Posteingangs, Rohnachricht über /$value, erst nach
// erfolgreicher Verarbeitung PATCH isRead=true.
//
// Seit dem M365-Import (2026-09-26) zusätzlich createTenantGraph(): lesender Zugriff auf das
// Verzeichnis eines KUNDEN-Tenants über die mandantenfähige App-Registrierung (lib/m365/). Gleicher
// Token-Weg (Client-Credentials je Tenant, Cache je Tenant), wahlweise mit Zertifikat statt
// Clientschlüssel (Client-Assertion-JWT, RS256, Kopf x5t = SHA-1-Fingerabdruck des Zertifikats).
// getAll() folgt @odata.nextLink und hält sich bei 429/503/504 an Retry-After.
"use strict";

const crypto = require("crypto");
const GRAPH = "https://graph.microsoft.com/v1.0";
const LOGIN = "https://login.microsoftonline.com";
// MAPI-Eigenschaft PR_MESSAGE_SIZE: Größe der Nachricht in Byte (message hat in v1.0 kein size-Feld).
const PR_MESSAGE_SIZE = "Integer 0x0E08";
// 4 MB Anfragegrenze von Graph; base64 bläht um 4/3 auf.
const MAX_MIME_BYTES = Math.floor((4 * 1024 * 1024 * 3) / 4) - 16 * 1024;

class GraphError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code || null;
  }
}

// Token-Cache über alle Clients dieses Prozesses, Schlüssel ohne das Geheimnis im Klartext.
const tokenCache = new Map();

function cacheKey(tenantId, clientId, credential) {
  const h = crypto.createHash("sha256").update(String(credential)).digest("hex").slice(0, 16);
  return `${tenantId}|${clientId}|${h}`;
}

// --- Zertifikat (Client-Assertion) ----------------------------------------------------------------
// certificatePem: öffentliches Zertifikat (PEM), privateKeyPem: zugehöriger privater Schlüssel.
// Liefert { thumbprint (x5t, base64url SHA-1 über DER), notAfter, subject } oder wirft mit Klartext.
function certificateInfo(certificatePem, privateKeyPem) {
  let cert;
  try {
    cert = new crypto.X509Certificate(String(certificatePem || ""));
  } catch {
    throw new GraphError("Zertifikat ist kein gültiges PEM (-----BEGIN CERTIFICATE-----).", 400, "bad_certificate");
  }
  if (privateKeyPem !== undefined) {
    let key;
    try {
      key = crypto.createPrivateKey(String(privateKeyPem || ""));
    } catch {
      throw new GraphError("Privater Schlüssel ist kein gültiges, unverschlüsseltes PEM.", 400, "bad_private_key");
    }
    if (key.asymmetricKeyType !== "rsa") throw new GraphError("Microsoft verlangt einen RSA-Schlüssel.", 400, "bad_private_key");
    if (!cert.checkPrivateKey(key)) throw new GraphError("Privater Schlüssel passt nicht zum Zertifikat.", 400, "key_mismatch");
  }
  return {
    thumbprint: Buffer.from(cert.fingerprint.replace(/:/g, ""), "hex").toString("base64url"),
    notAfter: Date.parse(cert.validTo) || null,
    subject: cert.subject,
  };
}

// JWT für client_assertion (RFC 7523): aud = Token-Endpunkt des Tenants, iss = sub = Client-ID.
function clientAssertion({ tenantId, clientId, privateKeyPem, thumbprint }, nowMs = Date.now()) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const iat = Math.floor(nowMs / 1000);
  const head = b64({ alg: "RS256", typ: "JWT", x5t: thumbprint });
  const body = b64({
    aud: `${LOGIN}/${tenantId}/oauth2/v2.0/token`,
    iss: clientId,
    sub: clientId,
    jti: crypto.randomUUID(),
    nbf: iat - 60,
    iat,
    exp: iat + 600,
  });
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), crypto.createPrivateKey(privateKeyPem)).toString("base64url");
  return `${head}.${body}.${sig}`;
}

// Token-Quelle für einen Tenant: Clientschlüssel ODER Zertifikat ({ privateKeyPem, thumbprint }).
function createTokenSource({ tenantId, clientId, clientSecret, certificate }, { fetch: fetchImpl, now, timeoutMs }) {
  const credential = certificate ? `cert:${certificate.thumbprint}` : clientSecret;
  const key = cacheKey(tenantId, clientId, credential);
  return async function token({ fresh = false } = {}) {
    const cached = tokenCache.get(key);
    if (!fresh && cached && cached.expiresAt - 60000 > now()) return cached;
    const form = { client_id: clientId, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" };
    if (certificate) {
      form.client_assertion_type = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
      form.client_assertion = clientAssertion({ tenantId, clientId, privateKeyPem: certificate.privateKeyPem, thumbprint: certificate.thumbprint }, now());
    } else {
      form.client_secret = clientSecret;
    }
    const res = await fetchImpl(`${LOGIN}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const e = await readError(res);
      throw new GraphError(`Anmeldung bei Microsoft fehlgeschlagen: ${e.message}`, res.status, e.code);
    }
    const data = await res.json();
    const entry = { accessToken: data.access_token, expiresAt: now() + (Number(data.expires_in) || 3600) * 1000, roles: decodeRoles(data.access_token) };
    tokenCache.set(key, entry);
    return entry;
  };
}

function decodeRoles(accessToken) {
  try {
    const payload = JSON.parse(Buffer.from(String(accessToken).split(".")[1], "base64url").toString("utf8"));
    return Array.isArray(payload.roles) ? payload.roles : [];
  } catch {
    return [];
  }
}

async function readError(res) {
  const text = await res.text().catch(() => "");
  try {
    const data = JSON.parse(text);
    if (data.error && typeof data.error === "object") return { code: data.error.code, message: data.error.message };
    // Token-Endpunkt: { error: "invalid_client", error_description: "AADSTS7000215: … Trace ID …" }
    if (data.error_description) return { code: data.error, message: String(data.error_description).split(/\r?\n/)[0].replace(/\s*Trace ID:.*$/i, "") };
    if (data.error) return { code: data.error, message: String(data.error) };
  } catch {
    /* kein JSON */
  }
  return { code: null, message: text.slice(0, 200) || `HTTP ${res.status}` };
}

// OData-Zeichenkettenliterale verdoppeln ein enthaltenes `'` (kein Escaping mit Backslash wie bei
// JSON) — ein Ordnername mit Apostroph würde sonst den Filterausdruck vorzeitig beenden.
function odataLiteral(v) {
  return String(v).replace(/'/g, "''");
}

function createGraph({ tenantId, clientId, clientSecret, mailbox, folder }, deps = {}) {
  const fetchImpl = deps.fetch || ((...a) => globalThis.fetch(...a));
  const now = deps.now || (() => Date.now());
  const timeoutMs = deps.timeoutMs || 25000;
  const token = createTokenSource({ tenantId, clientId, clientSecret }, { fetch: fetchImpl, now, timeoutMs });
  const mb = encodeURIComponent(mailbox);
  // Ordner per Anzeigename finden (DMARC-Sammelberichte, lib/dmarc.js' `dmarcFolder` — derselbe
  // Gedanke wie bei IMAP, nur dass Graph keinen Pfad, sondern eine Ordner-ID kennt). "inbox" ist ein
  // literaler Sonderpfad, den Graph immer versteht, deshalb ohne Auflösung. Das Ergebnis wird für
  // die Lebensdauer dieses Clients gemerkt — ein neuer Poll-Durchlauf baut ohnehin einen neuen
  // `createGraph(...)`-Aufruf, ein umbenannter Ordner wird also spätestens beim nächsten Durchlauf
  // wieder gefunden (oder meldet sich klar als "nicht gefunden").
  let cachedFolderId = null;
  async function folderSegment() {
    if (!folder || folder.toLowerCase() === "inbox") return "inbox";
    if (cachedFolderId) return encodeURIComponent(cachedFolderId);
    const filterExpr = `displayName eq '${odataLiteral(folder)}'`;
    const res = await authed(`${GRAPH}/users/${mb}/mailFolders?$filter=${encodeURIComponent(filterExpr)}&$select=id&$top=1`);
    await expectOk(res, "Postfach-Ordner suchen");
    const data = await res.json();
    const match = (data.value || [])[0];
    if (!match || !match.id) throw new GraphError(`Ordner „${folder}“ wurde im Postfach nicht gefunden.`, 404, "folder_not_found");
    cachedFolderId = match.id;
    return encodeURIComponent(cachedFolderId);
  }

  async function call(url, opts = {}) {
    return fetchImpl(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
  }

  async function authed(url, opts = {}) {
    let t = await token();
    let res = await call(url, { ...opts, headers: { ...(opts.headers || {}), authorization: `Bearer ${t.accessToken}` } });
    if (res.status === 401) {
      t = await token({ fresh: true });
      res = await call(url, { ...opts, headers: { ...(opts.headers || {}), authorization: `Bearer ${t.accessToken}` } });
    }
    return res;
  }

  async function expectOk(res, what) {
    if (res.ok) return res;
    const e = await readError(res);
    let hint = "";
    if (res.status === 403) hint = " (Berechtigung fehlt oder Postfach durch Zugriffsrichtlinie gesperrt)";
    if (res.status === 404) hint = " (Postfach nicht gefunden)";
    throw new GraphError(`${what}: ${e.message}${hint}`, res.status, e.code);
  }

  return {
    // Token holen und die erteilten Anwendungsberechtigungen auswerten. Mit `inbound` zusätzlich
    // den Posteingang lesen (prüft Mail.ReadWrite und die Zugriffsrichtlinie auf dieses Postfach).
    async verify({ inbound = false } = {}) {
      const t = await token({ fresh: true });
      const missing = [];
      if (!t.roles.includes("Mail.Send")) missing.push("Mail.Send");
      if (inbound && !t.roles.includes("Mail.ReadWrite")) missing.push("Mail.ReadWrite");
      if (missing.length) {
        throw new GraphError(`Token erhalten, aber Anwendungsberechtigung fehlt: ${missing.join(", ")} (Administratorzustimmung erteilt?)`, 403, "missing_roles");
      }
      if (inbound) {
        const res = await authed(`${GRAPH}/users/${mb}/mailFolders/inbox?$select=totalItemCount,unreadItemCount`);
        await expectOk(res, "Posteingang lesen");
        const f = await res.json();
        return { ok: true, detail: `Anmeldung erfolgreich. Posteingang: ${f.totalItemCount ?? "?"} Nachrichten, ${f.unreadItemCount ?? "?"} ungelesen.` };
      }
      return { ok: true, detail: `Anmeldung erfolgreich, Berechtigung Mail.Send vorhanden.` };
    },

    // mime: Buffer einer vollständigen MIME-Nachricht (From = Postfach).
    async sendMime(mime) {
      if (mime.length > MAX_MIME_BYTES) {
        throw new GraphError("Nachricht zu groß für Microsoft 365 (höchstens etwa 3 MB inklusive Anhängen).", 413, "too_large");
      }
      const res = await authed(`${GRAPH}/users/${mb}/sendMail`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: mime.toString("base64"),
      });
      await expectOk(res, "Senden über Microsoft 365");
      return { ok: true };
    },

    // Ungelesene Nachrichten mit Größe. Die message-Ressource von Graph v1.0 hat kein Feld `size`;
    // die Größe steht in der MAPI-Eigenschaft PR_MESSAGE_SIZE (Integer 0x0E08), die per
    // singleValueExtendedProperties mitgeliefert wird — so wird eine Riesenmail gar nicht erst geladen.
    async listUnread(top = 25) {
      const seg = await folderSegment();
      const expand = encodeURIComponent(`singleValueExtendedProperties($filter=id eq '${PR_MESSAGE_SIZE}')`);
      const url = `${GRAPH}/users/${mb}/mailFolders/${seg}/messages?$filter=isRead%20eq%20false&$select=id&$expand=${expand}&$top=${Math.min(Number(top) || 25, 200)}`;
      const res = await authed(url);
      await expectOk(res, "Posteingang lesen");
      const data = await res.json();
      return (data.value || [])
        .filter((m) => m && m.id)
        .map((m) => {
          const p = (m.singleValueExtendedProperties || []).find((x) => String(x.id).toLowerCase() === PR_MESSAGE_SIZE.toLowerCase());
          const size = p ? Number(p.value) : NaN;
          return { id: m.id, size: Number.isFinite(size) ? size : null };
        });
    },

    // Rohnachricht; über `maxBytes` (Content-Length oder tatsächliche Länge) → null statt Puffer.
    async getMime(id, { maxBytes = Infinity } = {}) {
      const res = await authed(`${GRAPH}/users/${mb}/messages/${encodeURIComponent(id)}/$value`);
      await expectOk(res, "Nachricht abrufen");
      const len = Number(res.headers && res.headers.get && res.headers.get("content-length"));
      if (Number.isFinite(len) && len > maxBytes) {
        if (res.body && typeof res.body.cancel === "function") await res.body.cancel().catch(() => {});
        return null;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.length > maxBytes ? null : buf;
    },

    async markRead(id) {
      const res = await authed(`${GRAPH}/users/${mb}/messages/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isRead: true }),
      });
      await expectOk(res, "Als gelesen markieren");
    },

    // handle(raw|null, {size, tooLarge, key}) → "done" (als gelesen markieren) | "retry" | "skip".
    // isSkipped(key): dauerhaft übersprungene („giftige") Nachrichten werden nicht erneut geladen;
    // damit sie nicht die ganze Seite füllen, wird um ihre Zahl mehr abgefragt.
    async fetchUnread(handle, { limit = 25, maxBytes = 25 * 1024 * 1024, isSkipped = () => false, skippedCount = 0 } = {}) {
      const list = await this.listUnread(limit + skippedCount);
      const summary = { seen: 0, done: 0, retry: 0, skip: 0 };
      for (const m of list.filter((x) => !isSkipped(`graph:${x.id}`)).slice(0, limit)) {
        summary.seen += 1;
        const key = `graph:${m.id}`;
        let outcome;
        if (m.size != null && m.size > maxBytes) {
          outcome = await handle(null, { tooLarge: true, size: m.size, key });
        } else {
          const mime = await this.getMime(m.id, { maxBytes });
          outcome = mime ? await handle(mime, { size: mime.length, key }) : await handle(null, { tooLarge: true, size: m.size, key });
        }
        if (outcome === "done") {
          await this.markRead(m.id);
          summary.done += 1;
        } else if (outcome === "skip") {
          summary.skip += 1;
        } else {
          summary.retry += 1;
        }
      }
      return summary;
    },
  };
}

// --- Kunden-Tenant lesen (M365-Import) ------------------------------------------------------------
// opts: { tenantId, clientId, clientSecret } oder { tenantId, clientId, certificate: { privateKeyPem,
// thumbprint } }. deps: fetch, now, sleep (Tests), timeoutMs, maxRetries, maxPages.
const RETRY_STATUS = new Set([429, 503, 504]);
const MAX_RETRY_WAIT_S = 60;

function retryAfterSeconds(res, attempt) {
  const raw = res.headers && res.headers.get ? res.headers.get("retry-after") : null;
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 0) return Math.min(n, MAX_RETRY_WAIT_S);
  const date = raw ? Date.parse(raw) : NaN;
  if (Number.isFinite(date)) return Math.min(Math.max(0, Math.ceil((date - Date.now()) / 1000)), MAX_RETRY_WAIT_S);
  return Math.min(2 ** attempt, MAX_RETRY_WAIT_S);
}

function createTenantGraph(opts, deps = {}) {
  const fetchImpl = deps.fetch || ((...a) => globalThis.fetch(...a));
  const now = deps.now || (() => Date.now());
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const timeoutMs = deps.timeoutMs || 30000;
  const maxRetries = deps.maxRetries ?? 4;
  const maxPages = deps.maxPages || 200;
  const token = createTokenSource(opts, { fetch: fetchImpl, now, timeoutMs });

  // Eine Anfrage mit frischem Token bei 401 und Wartezeit bei Drosselung (429/503/504).
  async function request(url) {
    let t = await token();
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      let res = await fetchImpl(url, { headers: { authorization: `Bearer ${t.accessToken}`, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        t = await token({ fresh: true });
        res = await fetchImpl(url, { headers: { authorization: `Bearer ${t.accessToken}`, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
      }
      if (RETRY_STATUS.has(res.status) && attempt < maxRetries) {
        const wait = retryAfterSeconds(res, attempt);
        if (res.body && typeof res.body.cancel === "function") await res.body.cancel().catch(() => {});
        await sleep(wait * 1000);
        continue;
      }
      return res;
    }
  }

  async function getJson(path, what) {
    const res = await request(path.startsWith("https://") ? path : `${GRAPH}${path}`);
    if (!res.ok) {
      const e = await readError(res);
      throw new GraphError(`${what || path}: ${e.message}`, res.status, e.code);
    }
    return res.json();
  }

  return {
    token,
    getJson,
    // Alle Seiten einer Liste (@odata.nextLink). Nur Links auf graph.microsoft.com werden verfolgt.
    async getAll(path, what) {
      const out = [];
      let url = `${GRAPH}${path}`;
      for (let page = 0; url; page += 1) {
        if (page >= maxPages) throw new GraphError(`${what || path}: mehr als ${maxPages} Seiten — abgebrochen.`, 507, "too_many_pages");
        const data = await getJson(url, what);
        if (Array.isArray(data.value)) out.push(...data.value);
        const next = data["@odata.nextLink"];
        url = typeof next === "string" && next.startsWith(`${GRAPH}/`) ? next : null;
      }
      return out;
    },
  };
}

function clearTokenCache() {
  tokenCache.clear();
}

module.exports = {
  createGraph, createTenantGraph, GraphError, clearTokenCache, MAX_MIME_BYTES, decodeRoles,
  certificateInfo, clientAssertion, retryAfterSeconds, GRAPH_BASE: GRAPH, LOGIN_BASE: LOGIN,
};
