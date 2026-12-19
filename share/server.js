require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// File sharing for sending files to customers without email attachments, and for receiving
// files from them (upload requests) — both directions, chunked/resumable for large files.
//
// Trust boundary: /api/* (manage shares) is only ever reached through Caddy's forward_auth on
// share.emha.app — only logged-in staff can create/list/manage. /d/:token (download) and
// /u/:token (upload request) are DELIBERATELY exempted from forward_auth in the Caddyfile
// (matched and routed around it, same pattern as auth.emha.app's @ownui split) — that's the
// whole point of both features: a customer with no emha.app account has to be able to open a
// download link or submit files to a request link. What makes that safe: every token is 192 bits
// of crypto.randomBytes (unguessable, never enumerable — no listing endpoint exists on the
// public side), the public download side can only ever READ a share a staff member deliberately
// created, the public upload side can only ever ADD a file to a request a staff member
// deliberately created (never list/read/delete), and every share has a hard expiry plus optional
// password, download cap, and disable switch.
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "share" });
// Dienst-Tokens (Paket service-auth 2026-10-01): Prüfung eingehender Dienstaufrufe.
const serviceAuth = require("@emha/stack-core/service-auth");
const { plural } = require("@emha/stack-core/plural");
const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const archiver = require("archiver");
const QRCode = require("qrcode");

const { createStore } = require("./lib/store");
const shareEvents = require("./lib/share-events");
const { sanitizeFilename, rejectReason, sniffImage } = require("./lib/uploads");
const transfer = require("./lib/transfer");
const ASSISTANT_CATALOG = require("./lib/assistant-catalog");
const { createRateLimiter } = require("./lib/ratelimit");
const { sameOriginGuard } = require("@emha/stack-core/same-origin");
const { RULES: PERM_RULES, guard: perms, mayManageForeign, canViewShare, isShareOwner, PERMS } = require("./lib/permissions");
const { createNotifier } = require("./lib/notify");
const rawRender = require("./lib/render");
// Kundenstamm (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 3): eine Freigabe lässt sich
// optional einem Kunden zuordnen, siehe lib/customersProxy.js (Kopie von know/lib/, dort
// ausführlich begründet -- keine lokale Kundentabelle).
const { createCustomersProxy, blockedByCustomer } = require("./lib/customersProxy");
const { purgeCustomerShares } = require("./lib/customer-purge");
const { sanitizeAssignment } = require("./lib/assignment");
const shareConsole = require("./lib/console");
// Export-Paket der Kundenakte (Paket P13): Vertrag in lib/customer-export-kit.js.
const EXPORT_KIT = require("@emha/stack-core/customer-export-kit");
const { buildShareExport } = require("./lib/customer-export");
// P9 portal-eins: Dateien im Kundenportal (Liste, Download, „Datei an uns senden“).
const sharePortal = require("./lib/portal");
const shareRelated = require("./lib/related");
const OBJECT_REF = require("@emha/stack-core/object-ref");
const { headerUtf8, appLock, sendNotFoundPage } = require("@emha/stack-core/http");
const { createCustomerExit } = require("@emha/stack-core/customer-exit");

const DOMAIN = process.env.DOMAIN || "localhost";
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
// Used only in the plain-text notification emails below (a link back to the app for the staff
// member who gets pinged) — the download/upload pages themselves are already domain-relative.
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || `https://share.${DOMAIN}`;

// lib/render.js already falls back to BRAND_NAME/DOMAIN on its own (so a test can import it
// directly without going through server.js), but every call from here pins BRAND_NAME
// explicitly — one source of truth, no reliance on two modules reading the same env var in sync.
function withBrand(fn) {
  return (opts) => fn({ brandName: BRAND_NAME, ...opts });
}
const render = {
  ...rawRender,
  invalidPage: withBrand(rawRender.invalidPage),
  passwordPage: withBrand(rawRender.passwordPage),
  downloadPage: withBrand(rawRender.downloadPage),
  requestPage: withBrand(rawRender.requestPage),
};

// Ausweg für Endkunden (TX-10): „Link nicht mehr gültig“ endet nicht in einer Sackgasse, sondern nennt den
// nächsten Schritt (Satz, Firmendaten aus settings, Kundenportal). Fail-soft: ohne Antwort von settings
// bleibt nur der Satz, die Seite hängt nie am Abruf. warm() holt die Firmendaten schon beim Start.
const customerExit = createCustomerExit({ app: "share" });
customerExit.warm();
// Token, das der Form nach nie eins sein kann: wie jeder unbekannte Pfad „gibt es nicht“ (verrät nichts über Bestand).
function notFoundPublic(res) {
  return sendNotFoundPage(res, { customer: true, brandName: BRAND_NAME });
}
// Wohlgeformtes Token ohne abrufbare Freigabe der erwarteten Art — unbekannt, falsche Art, abgelaufen, zurückgezogen,
// gesperrt, im Papierkorb, endgültig gelöscht: EINE Antwort (404, Seite mit Ausweg), damit sich von außen nicht
// ablesen lässt, ob es ein Token je gab (Review dw4). Limit erreicht/Datei weg: eigene Begründung wie bisher.
// Wirft nie; ohne Firmendaten bleibt nur der Satz.
async function sendUnavailable(res, status, opts = {}) {
  let exitHtml = "";
  try {
    exitHtml = await customerExit.html();
  } catch {
    exitHtml = "";
  }
  if (res.headersSent) return;
  res.status(status).send(render.invalidPage({ ...opts, exitHtml }));
}
// „Bitte zuerst das Passwort eingeben.“ ist kein Sackgassen-Fall: kein Hinweis auf einen neuen Link.
function sendPlainInvalid(res, status, reason) {
  return res.status(status).send(render.invalidPage({ reason }));
}
// Eine Antwort für „Token führt nicht zu einer abrufbaren Freigabe der erwarteten Art“ (siehe oben).
function denyToken(res) {
  return sendUnavailable(res, 404);
}

const app = express();

// Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).

app.use(require("@emha/stack-core/http").apiPathGuard());

// Express 4's router does not catch a promise rejected inside an async handler — left alone, such a
// request just hangs forever with no response ever sent. Wrapping the route methods here, once and
// before any route is registered below, forwards every async rejection to the central error
// middleware at the bottom of this file instead (same pattern as doku).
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

// Keine Integer-IDs in dieser App: Freigaben/Dateien/Upload-Sitzungen tragen UUIDs, Tokens sind
// base64url aus randomBytes — seit der ersten Version, auch die migrierten v1-Eintraege. Alles
// ausserhalb dieses Zeichenvorrats kann also nie treffen und wird hier einmal abgewiesen, statt
// in jeder Route durch den Index zu laufen. Der oeffentliche :token antwortet wie ein unbekannter
// Link (404-Seite), damit die Form eines Tokens nichts preisgibt.
const OPAQUE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
for (const name of ["id", "fileId", "uploadId"]) {
  app.param(name, (req, res, next, value) => {
    if (!OPAQUE_ID_RE.test(value)) return res.status(400).json({ error: "Ungültige Kennung." });
    next();
  });
}
app.param("token", (req, res, next, value) => {
  if (!OPAQUE_ID_RE.test(value)) return notFoundPublic(res);
  next();
});

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth. Reveals nothing but process liveness.
app.get("/healthz", (req, res) => res.status(200).send("ok"));

// --- Kundenstamm/tickets: Cockpit-Kachel + Ticketakte-Fan-out (Ausbau-Runde 2026-09-24
// "Rückverweise") ----------------------------------------------------------------------------
// Eigene, frühe Middleware/Routen NUR für /api/internal/*: geprüft wird ausschließlich
// das Dienst-Token (nicht das app-eigene INTERNAL_SECRET weiter unten), läuft VOR der
// normalen Internal-Auth-Sperre -- dasselbe Muster wie doku/tickets/runbooks/emergency
// (docs/module/customers.md). Immer 404, nie 403, bei fehlendem/falschem Token -- verrät einem
// falschen Aufrufer nicht, dass es die Route überhaupt gibt.
const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";
const customersProxy = createCustomersProxy({ baseUrl: CUSTOMERS_URL });
// Papierkorb-Stand für die öffentlichen Links (Audit E6): alle 60 s erneuert; bis zum ersten
// erfolgreichen Abruf sind kundenbezogene Links gesperrt (fail-closed), alle anderen nicht.
let publicTrash = { loaded: false, ids: new Set() };
function refreshPublicTrash() {
  return customersProxy
    .trashState()
    .then((state) => {
      publicTrash = state;
    })
    .catch(() => {});
}
refreshPublicTrash();
setInterval(refreshPublicTrash, 60e3).unref();
// Seit Paket service-auth: Dienst-Token mit Absender je Route (`allow`; ohne: jede App aus
// SERVICE_PUBKEYS).
function customersAuthOk(req, allow) {
  return serviceAuth.authenticateService(req, { app: "share", allow }).ok;
}

// Cockpit-Kachel für customers' Kundenakte ("Alle Werkzeuge", customers/lib/apps.js): Zahl
// aktiver (nicht gelöschter, nicht abgelaufener/deaktivierter) Freigaben dieses Kunden, mit Link
// auf die nach diesem Kunden gefilterte Liste. Trägt NUR die Zahl -- keine Titel, keine Tokens.
app.get("/api/internal/customers/:centralId/summary", (req, res) => {
  if (!customersAuthOk(req, ["customers"])) return res.status(404).json({ error: "Nicht gefunden" });
  const now = Date.now();
  const centralId = req.params.centralId;
  const items = store.loadIndex().filter((s) => !s.deletedAt && s.customerCentralId === centralId);
  const active = items.filter((s) => shareStatus(s, now) === "active");
  const url = `${PUBLIC_BASE_URL}/?customer=${encodeURIComponent(centralId)}`;
  res.json({ items: [{ kind: "count", label: "Aktive Freigaben", value: active.length, url }] });
});

// Export-Paket der Kundenakte (Paket P13 on-offboarding): Liste der aktiven Freigaben eines Kunden
// (lib/customer-export.js), keine Dateiinhalte. Geheimnis wie oben (404), dann nur der Kundenstamm,
// 3 Exporte je Kunde und Stunde.
const exportCustomer = EXPORT_KIT.exportHandler({
  app: "share",
  version: require("./package.json").version,
  build: async (centralId, envelope) => buildShareExport(store.loadIndex(), centralId, envelope),
});
app.get("/api/internal/export", (req, res) => {
  if (!customersAuthOk(req, ["customers"])) return res.status(404).json({ error: "Nicht gefunden" });
  return exportCustomer(req, res);
});

// "Freigaben zu diesem Ticket" (tickets' Ticketakte): alle nicht gelöschten Freigaben mit
// genau dieser Ticketnummer. Nur, was eine Liste braucht -- kein Token, kein Passwort-Hash;
// `url` führt auf die nach diesem Ticket gefilterte Liste (share hat keine Einzelansicht je
// Freigabe, siehe public/app.js).
app.get("/api/internal/tickets/:number/shares", (req, res) => {
  if (!customersAuthOk(req, ["tickets"])) return res.status(404).json({ error: "Nicht gefunden" });
  const number = String(req.params.number || "").trim();
  if (!number) return res.json({ shares: [] });
  const now = Date.now();
  const items = store.loadIndex().filter((s) => !s.deletedAt && s.ticketNumber === number);
  const listUrl = `${PUBLIC_BASE_URL}/?ticket=${encodeURIComponent(number)}`;
  const shares = items.map((s) => ({
    id: s.id,
    title: s.title,
    kind: s.kind,
    status: shareStatus(s, now),
    createdAt: s.createdAt,
    url: listUrl,
  }));
  res.json({ shares });
});

// --- Console-Fan-out: attention/search (Re-Audit R4/S4, share P1) --------------------------------
// Der Kundenstamm reicht den Aufrufer durch (X-Console-Actor = Benutzername, X-Console-Groups).
// Sichtbar ist dasselbe wie in der Liste: mit „share.alle-sehen" alles, sonst nur eigene Freigaben
// (createdByUsername). Ohne Aufrufer: nichts — die Console fragt immer mit Aufrufer an.
async function consoleVisibility(req) {
  // Nutzer/Gruppen nur vom Kundenstamm (Dienst-Token iss customers; im Übergang wie bisher).
  if (!serviceAuth.trustCallerContext(req, ["customers"])) return () => false;
  const actor = headerUtf8(req, "X-Console-Actor");
  const groups = headerUtf8(req, "X-Console-Groups").split("|").filter(Boolean);
  if (!actor) return () => false;
  if (groups.includes("admins")) return () => true;
  const answer = await PERMS.permissionsFor(actor);
  if (answer.permissions.has("share.alle-sehen")) return () => true;
  return (entry) => entry.createdByUsername === actor;
}

// Ereignis-Rückgrat: Zustand der Outbox und „Erneut zustellen" (Karte „Ereignisse" in settings
// über customers) — dieselbe Prüfung wie der Console-Fan-out.
const shareOutboxRoutes = shareEvents.outboxHandlers();
app.get("/api/internal/events/outbox-status", (req, res) => {
  if (!customersAuthOk(req, ["customers"])) return res.status(404).end();
  if (!shareOutboxRoutes) return res.status(404).end();
  shareOutboxRoutes.status(req, res);
});
app.post("/api/internal/events/outbox-retry", (req, res) => {
  if (!customersAuthOk(req, ["customers"])) return res.status(404).end();
  if (!shareOutboxRoutes) return res.status(404).end();
  shareOutboxRoutes.retry(req, res);
});

app.get("/api/internal/attention", async (req, res) => {
  if (!customersAuthOk(req, ["customers"])) return res.status(404).end();
  const visible = await consoleVisibility(req);
  res.json(shareConsole.buildAttention(store.loadIndex(), { baseUrl: PUBLIC_BASE_URL, visible }));
});

// Aktionskatalog für den Assistenten (Paket P5): Übergabe-Ziele dieser App, gleicher Schutz.
app.get("/api/internal/assistant-catalog", (req, res) => {
  if (!customersAuthOk(req, ["customers"])) return res.status(404).end();
  res.json({ app: ASSISTANT_CATALOG.APP, actions: ASSISTANT_CATALOG.ACTIONS });
});

app.get("/api/internal/search", async (req, res) => {
  if (!customersAuthOk(req, ["customers"])) return res.status(404).end();
  const visible = await consoleVisibility(req);
  const limit = Number(req.query.limit) || 20;
  res.json(shareConsole.buildSearch(store.loadIndex(), req.query.q, { baseUrl: PUBLIC_BASE_URL, visible, limit }));
});

// --- Kundenportal (P9 portal-eins) -----------------------------------------------------------------
// Eigene Sperre (lib/portal.js: Dienst-Token von portal + von customers signierter Kontext mit Abschnitt
// „files“, Kunde nur aus dem Kontext), deshalb VOR der App-Sperre; jede Ablehnung ist 404. Der
// Router entsteht beim ersten Aufruf, weil Store und Grenzen weiter unten in dieser Datei stehen.
let portalRouter = null;
app.use("/api/internal/portal", (req, res, next) => {
  if (!portalRouter) {
    portalRouter = sharePortal.createPortalRouter({
      store,
      filesDir: FILES_DIR,
      tmpDir: TMP_DIR,
      hasRoom: (bytes) => activeStorageBytes(store.loadIndex()) + totalRunningSize() + bytes <= MAX_TOTAL_SIZE && bytes <= freeDiskBytes() - MIN_FREE_DISK,
      customerName: async (centralId) => {
        const { customers } = await customersProxy.list();
        const hit = (customers || []).find((c) => c && c.id === centralId);
        return hit ? hit.name : null;
      },
      onDownload: notifyPortalDownload,
      onUpload: announcePortalUpload,
    });
  }
  portalRouter(req, res, next);
});

// „Verknüpft" (Paket objektref, 2026-10-01): aktive Freigaben eines Kunden (lib/related.js). Abfrage
// als eigener, ablehnender Schritt (400); ohne Aufrufer oder ohne App-Recht leer, nie 403 mit Details.
app.get("/api/internal/related", async (req, res) => {
  if (!customersAuthOk(req, ["customers"])) return res.status(404).end();
  const query = OBJECT_REF.parseRelatedQuery(req.query);
  if (!query.ok) return res.status(400).json({ error: query.error });
  const groups = headerUtf8(req, "X-Console-Groups").split("|").filter(Boolean);
  if (!shareRelated.mayAsk(headerUtf8(req, "X-Console-Actor"), groups)) return res.json({ groups: [] });
  const visible = await consoleVisibility(req);
  res.json({ groups: shareRelated.relatedGroups(store.loadIndex(), query, { baseUrl: PUBLIC_BASE_URL, visible }) });
});

// --- Interne Aufruf-Sperre ---
// Dieser Dienst hat keine eigene Anmeldung: er vertraut den X-Authentik-*-Headern, die Caddy
// nach bestandener forward_auth-Pruefung setzt. Alles im Netz `edge` (Caddy und alle Apps) kann diesen Container aber
// direkt auf Port 3000 erreichen und damit die Pruefung komplett umgehen. Caddy stempelt daher
// jeden legitimen Request mit einem gemeinsamen Geheimnis; ohne das kommt hier nichts durch.
// Fehlt das Secret in der Umgebung, lehnt der Dienst alles ab (fail-closed) statt ungeschuetzt
// zu laufen.
// App-Sperre (Caddy → share): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
app.use(appLock(INTERNAL_SECRET));
// Caddy terminates TLS and proxies plain HTTP internally, setting X-Forwarded-Proto — without
// this, req.protocol always reports "http" and generated share links would be wrong/insecure.
// Härtung Welle 2: nur Caddy im Docker-Netz (private Adressen) und localhost gelten als Proxy.
// Mit `true` war req.ip der LINKESTE X-Forwarded-For-Eintrag — vom Client frei wählbar, sobald
// ein Proxy davor den Kopf durchreicht; jede Anfrage mit neuem Fantasie-Eintrag bekam einen
// frischen Topf im Rate-Limit (Passwort-Raten, Upload-Init). So zählt der Eintrag, den Caddy anhängt.
app.set("trust proxy", "loopback, uniquelocal");

const DATA_DIR = "/data/shares";
const store = createStore(DATA_DIR);
// Ereignis-Rückgrat (2026-10-01): share.created/share.downloaded, Outbox als Datei im Volume.
shareEvents.start({ dataDir: DATA_DIR, publicBase: PUBLIC_BASE_URL });
const { FILES_DIR, TMP_DIR, BRANDING_DIR } = store;

const TTL_MS = { "1h": 3600e3, "24h": 24 * 3600e3, "7d": 7 * 24 * 3600e3, "30d": 30 * 24 * 3600e3 };
// SHARE_MAX_FILE_SIZE_GB / SHARE_MAX_TOTAL_SIZE_GB let an operator tune this per host without a
// code change; both fall back to sane defaults when unset so the service starts clean either way.
const MAX_FILE_SIZE = (Number(process.env.SHARE_MAX_FILE_SIZE_GB) || 10) * 1024 * 1024 * 1024;
const MAX_TOTAL_SIZE = (Number(process.env.SHARE_MAX_TOTAL_SIZE_GB) || 100) * 1024 * 1024 * 1024;
const MIN_FREE_DISK = 5 * 1024 * 1024 * 1024; // refuse uploads if free disk would drop below this
const MAX_FILES_PER_SHARE = 200;
// The download link's token is unguessable (192 bits), but a password-protected share adds a
// second, much weaker secret with no throttling at all until now — an attacker who already has
// the link could otherwise brute-force a short password with unlimited automated requests. Once
// tripped, the share reports as invalid rather than just refusing the password, same as an
// expired link — the creator has to re-share rather than the link staying visibly "alive" for an
// attacker to keep hammering.
const MAX_PASSWORD_ATTEMPTS = 10;
const TRASH_RETENTION_MS = 7 * 24 * 3600e3;
const MAX_EXTEND_HOURS = 30 * 24; // eine Verlaengerung um hoechstens 30 Tage (laengste TTL)
const STALE_EXPIRED_PURGE_MS = 30 * 24 * 3600e3;
const CHUNK_SESSION_MAX_AGE_MS = 24 * 3600e3;
const CHUNK_SESSION_IDLE_MS = 30 * 60e3; // ohne Fortschritt verfällt eine Sitzung samt Reservierung
// Höchstens so viel dürfen die offenen Sitzungen EINES Anfrage-Links ohne eigenes maxTotalSize
// gleichzeitig reservieren (Review Welle 2): ein Viertel des Gesamtspeichers, mindestens eine Datei.
const REQUEST_PENDING_CAP = Math.max(MAX_FILE_SIZE, Math.floor(MAX_TOTAL_SIZE / 4));

const notifier = createNotifier();

// Benachrichtigung an den Ersteller einer Freigabe (share.activity). Mit Umgebungs-SMTP geht sie
// wie bisher direkt an seine Adresse, sonst über settings an seinen Benutzernamen. Kurz, deutsch,
// mit Link zur App; nie mit Dateiinhalten. `dedupeKey` bremst eine Download-Serie auf eine Mail
// je Freigabe und 10 Minuten.
const ACTIVITY_BUCKET_MS = 10 * 60 * 1000;
function notifyCreator(entry, { subject, text, dedupeKey, event, url = PUBLIC_BASE_URL }) {
  return notifier.notify({
    to: entry.createdByEmail,
    username: entry.createdByUsername,
    subject,
    text: `${text}\n\nZur Übersicht: ${url}\n\n${BRAND_NAME}`,
    url,
    dedupeKey,
    event,
  });
}

// Kunden-Upload zu einer Anfrage (Re-Audit R4/S4): mit „Bei Upload benachrichtigen" wie bisher
// share.activity (Mail + Posteingang); sonst share.upload.received — Werkseinstellung nur
// Posteingang, damit ein Eingang nie ungesehen bleibt, ohne ungefragt Mails zu schicken. Nur über
// den zentralen Weg (settings); der Umgebungs-SMTP kennt keinen Posteingang. Eine Serie von Dateien
// (Chunk-Upload: ein Aufruf je Datei) landet über den 10-Minuten-dedupeKey als EIN Eintrag.
function announceUpload(entry, { senderName, count, filename }) {
  const subject = count === 1 ? `Neue Datei bei „${entry.title}“` : `Neue Dateien bei „${entry.title}“`;
  const text = count === 1 && filename
    ? `${senderName || "Jemand"} hat eine Datei zu deiner Anfrage „${entry.title}“ hochgeladen: ${filename}`
    : `${senderName || "Jemand"} hat ${plural(count, "Datei", "Dateien")} zu deiner Anfrage „${entry.title}“ hochgeladen.`;
  const bucket = Math.floor(Date.now() / ACTIVITY_BUCKET_MS);
  const url = `${PUBLIC_BASE_URL}/?share=${encodeURIComponent(entry.id)}`;
  if (entry.notifyOnUpload) {
    return notifyCreator(entry, { subject, text, url, dedupeKey: `share.activity:${entry.id}:upload:${bucket}` });
  }
  if (notifier.via !== "zentral") return null;
  return notifyCreator(entry, { subject, text, url, event: "share.upload.received", dedupeKey: `share.upload.received:${entry.id}:${bucket}` });
}

// P9 portal-eins: Eingang „Datei an uns senden“ aus dem Kundenportal. Der Eingang hat keinen
// Ersteller -- Hinweis an alle mit share-Zugang (share.upload.received, Werkseinstellung nur
// Posteingang). Eine Serie wird über den 10-Minuten-dedupeKey zu einem Eintrag.
function announcePortalUpload(inbox, file) {
  if (notifier.via !== "zentral") return null;
  const bucket = Math.floor(Date.now() / ACTIVITY_BUCKET_MS);
  const url = `${PUBLIC_BASE_URL}/?share=${encodeURIComponent(inbox.id)}`;
  return notifier.notify({
    groups: ["admins", "tool-share"],
    subject: `Neue Datei aus dem Kundenportal (${inbox.customerName})`,
    text: `${file.uploaderName || "Ein Ansprechpartner"} (${inbox.customerName}) hat im Kundenportal eine Datei geschickt: ${file.filename}\n\nZur Übersicht: ${url}\n\n${BRAND_NAME}`,
    url,
    event: "share.upload.received",
    dedupeKey: `share.upload.received:${inbox.id}:${bucket}`,
  });
}

// P9 portal-eins: Download im Kundenportal -- dieselbe Benachrichtigung wie beim öffentlichen Link,
// wenn der Ersteller sie eingeschaltet hat.
function notifyPortalDownload(entry, ctx) {
  if (!entry.notifyOnDownload) return null;
  return notifyCreator(entry, {
    subject: `Freigabe „${entry.title}“ wurde im Kundenportal heruntergeladen`,
    text: `Deine Freigabe „${entry.title}“ wurde soeben im Kundenportal heruntergeladen${ctx && ctx.name ? ` (${ctx.name})` : ""}.`,
    dedupeKey: `share.activity:${entry.id}:download:${Math.floor(Date.now() / ACTIVITY_BUCKET_MS)}`,
  });
}

function freeDiskBytes() {
  const stat = fs.statfsSync(FILES_DIR);
  return stat.bavail * stat.bsize;
}

const upload = multer({
  storage: multer.diskStorage({ destination: TMP_DIR, filename: (req, file, cb) => cb(null, crypto.randomUUID()) }),
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_FILES_PER_SHARE },
});
const brandingUpload = multer({
  storage: multer.diskStorage({ destination: BRANDING_DIR, filename: (req, file, cb) => cb(null, crypto.randomUUID()) }),
  limits: { fileSize: 2 * 1024 * 1024 },
});

// HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));
// Stylesheet der Abruf-/Anfrageseiten (lib/render.js, WZ-14). Liegt unter /d/ (und /u/), weil Caddy nur diese Wege ohne
// Anmeldung durchlässt; ein Token kann nie „public-page.css“ heißen (Tokens kennen keinen Punkt), unbekannte Namen fallen durch.
app.use(["/d", "/u"], express.static(path.join(__dirname, "public", "pages"), { index: false, maxAge: "5m" }));
app.use(express.json());
// Needed for the zero-JS public forms' password/name fields (application/x-www-form-urlencoded
// is the default enctype for a plain <form method="POST"> with no enctype attribute). Chunk
// bodies are raw octet-stream and never hit this parser.
app.use(express.urlencoded({ extended: false }));
// CSRF-Sperre fuer die Mitarbeiter-API (lib/same-origin.js): der urlencoded-Parser oben nimmt
// auch ein Formular einer fremden Subdomain an — ohne Sperre liesse sich so mit dem Cookie eines
// angemeldeten Mitarbeiters eine Freigabe anlegen oder wiederherstellen. /d und /u bleiben frei.
app.use("/api", sameOriginGuard);
// Rechte aus den Rollen der Einstellungen (lib/permissions.js, Rechte-Katalog 2026-09-26) — vor
// allen Routen der Mitarbeiter-API; fail-closed: ohne Auskunft von settings (nach Cache) 503.
app.use(perms.middleware(PERM_RULES));
// Kundenkreis (Spec 2026-12-07, 4.5): Konten mit eingeschränktem Kundenkreis bekommen auf /api/* 403, weil diese App noch nicht nach Kunden filtert. Ohne Wirkung bei SCOPE_ENFORCE=off (Vorgabe).
app.use(require("@emha/stack-core/stack-scope").scopeLock({ app: "share", isAdmin: (req) => headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean).includes("admins"), username: (req) => headerUtf8(req, "X-Authentik-Username") }));

// --- Passwort-Hashing (lib/password.js) --------------------------------------------------------
const { hashPassword, verifyPassword } = require("./lib/password");

// --- Ablage-Helfer -----------------------------------------------------------------------------
function shareStatus(entry, now = Date.now()) {
  if (entry.deletedAt) return "trash";
  if (entry.disabled) return "disabled";
  if (entry.expiresAt <= now) return "expired";
  return "active";
}
// Der Kundenportal-Eingang (P9, lib/portal.js) hat nie einen öffentlichen Link -- nur das Portal
// schreibt hinein.
function isPubliclyServable(entry, now = Date.now()) {
  return shareStatus(entry, now) === "active" && !entry.portalInbox && !(entry.passwordHash && (entry.passwordAttempts || 0) >= MAX_PASSWORD_ATTEMPTS) && !blockedByCustomer(entry, publicTrash);
}
function activeStorageBytes(shares, now = Date.now()) {
  return shares
    .filter((s) => !s.deletedAt)
    .reduce((sum, s) => sum + s.files.reduce((fsum, f) => fsum + f.size, 0), 0);
}
function shareByToken(shares, token) {
  return shares.find((s) => s.token === token) || null;
}
function requesterOf(req) {
  return headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username") || "unbekannt";
}
// Für die Besitzprüfung (lib/permissions.js isShareOwner): uid zuerst, E-Mail nur für Altbestand.
function ownerKeyOf(req) {
  return { id: requesterOf(req), uid: headerUtf8(req, "X-Authentik-Uid") };
}
function isAdmin(req) {
  return headerUtf8(req, "X-Authentik-Groups").split("|").includes("admins");
}

// --- Passwort-Freigabe fuers Herunterladen (mehrere Dateien, ein Passwort) ----------------------
// Ein Klartext-Formular pro Datei waere schlechte Nutzung, aber GET-Downloadlinks koennen kein
// Passwort mitschicken. Nach einmaliger Eingabe wird ein zufaelliges Freigabe-Cookie gesetzt, das
// nur fuer diese eine Freigabe gilt (Pfad-gebunden) und mit ihr ablaeuft.
const grants = new Map(); // grantToken -> { shareId, expiresAt }
function parseCookies(req) {
  const out = {};
  (req.headers.cookie || "").split(";").forEach((pair) => {
    const idx = pair.indexOf("=");
    if (idx === -1) return;
    const k = pair.slice(0, idx).trim();
    if (!k) return;
    // Ein kaputt kodiertes fremdes Cookie (z. B. "%E0") liess decodeURIComponent werfen und machte
    // jede oeffentliche Download-Seite dieses Browsers zu einem 500.
    try {
      out[k] = decodeURIComponent(pair.slice(idx + 1).trim());
    } catch {
      // ignorieren — unsere eigenen Freigabe-Cookies sind base64url und immer dekodierbar
    }
  });
  return out;
}
function issueGrant(res, entry) {
  const g = crypto.randomBytes(24).toString("base64url");
  grants.set(g, { shareId: entry.id, expiresAt: Math.min(entry.expiresAt, Date.now() + 6 * 3600e3) });
  res.append("Set-Cookie", `sg_${entry.id}=${g}; Path=/d/${entry.token}; HttpOnly; Secure; SameSite=Lax; Max-Age=21600`);
}
function hasGrant(req, entry) {
  if (!entry.passwordHash) return true;
  const g = parseCookies(req)[`sg_${entry.id}`];
  if (!g) return false;
  const grant = grants.get(g);
  return !!grant && grant.shareId === entry.id && grant.expiresAt > Date.now();
}
// A7-Audit (Speicherleck + stehengebliebene Freigabe): grants wurde nie aufgeraeumt. Ein Sweep
// entfernt abgelaufene Eintraege stuendlich; revokeGrantsFor() entfernt gezielt alle Grants einer
// Freigabe, wenn ihr Passwort sich aendert oder sie gesperrt wird — sonst bliebe ein Cookie, das
// das ALTE Passwort belegt, bis zu 6 Stunden lang gueltig.
function revokeGrantsFor(shareId) {
  for (const [token, g] of grants) {
    if (g.shareId === shareId) grants.delete(token);
  }
}
const grantsSweepTimer = setInterval(() => {
  const now = Date.now();
  for (const [token, g] of grants) {
    if (g.expiresAt <= now) grants.delete(token);
  }
}, 60 * 60e3);
// Review: darf einen Testlauf, der server.js requirt, nicht am Beenden hindern (gleiches Muster
// wie der Temp-Sweep in convert/speak).
if (typeof grantsSweepTimer.unref === "function") grantsSweepTimer.unref();

// --- Rate-Limits fuer oeffentliche Pfade --------------------------------------------------------
const publicGetLimiter = createRateLimiter({ windowMs: 60e3, max: 90 });
const publicWriteLimiter = createRateLimiter({ windowMs: 60e3, max: 20 });
function clientIp(req) {
  return req.ip || req.socket.remoteAddress || "unknown";
}
function rateLimit(limiter) {
  return (req, res, next) => {
    const { limited } = limiter.hit(clientIp(req));
    if (limited) return res.status(429).type("text/plain").send("Zu viele Anfragen, bitte kurz warten.");
    next();
  };
}
setInterval(() => {
  publicGetLimiter.sweep();
  publicWriteLimiter.sweep();
}, 5 * 60e3);

// --- Chunk-Upload-Sitzungen ----------------------------------------------------------------------
// In-Memory, weil ein einzelner Prozess reicht: Sitzungen ueberleben keinen Neustart, was fuer
// "Verbindungsabbruch waehrend des Uploads" gedacht ist (derselbe Tab versucht automatisch erneut,
// Fortschritt bleibt erhalten), nicht fuer "Server neu gestartet mitten im Upload".
const pendingUploads = new Map(); // uploadId -> { tmpPath, shareId, filename, mime, declaredSize, receivedBytes, busy, createdAt, uploaderName }
function expireStaleUploads() {
  for (const u of transfer.expireSessions(pendingUploads, { idleMs: CHUNK_SESSION_IDLE_MS, maxAgeMs: CHUNK_SESSION_MAX_AGE_MS })) {
    fs.unlink(u.tmpPath, () => {});
  }
}
setInterval(expireStaleUploads, 5 * 60e3).unref();

// Nach einem Neustart gehört keine Datei in tmp/ mehr einer Sitzung (pendingUploads ist leer):
// alles weg. Danach stündlich, was keiner Sitzung gehört und älter als ein Tag ist (auch
// abgebrochene Multipart-Uploads von /u/:token/simple).
const tmpSwept = transfer.sweepTmpDir(TMP_DIR, new Set());
if (tmpSwept) console.log(`share: ${plural(tmpSwept, "verwaiste Teildatei", "verwaiste Teildateien")} aus tmp/ entfernt.`);
setInterval(() => {
  const active = new Set([...pendingUploads.values()].map((u) => u.tmpPath));
  transfer.sweepTmpDir(TMP_DIR, active, { minAgeMs: CHUNK_SESSION_MAX_AGE_MS });
}, 60 * 60e3).unref();

// Endgültig gelöschte Kunden (Audit E6): stündlich und nach dem Start deren Freigaben samt Dateien
// löschen (lib/customer-purge.js), dazu Passwort-Grants und laufende Upload-Sitzungen dieser
// Freigaben. Ohne erfolgreichen Abruf des Kundenstamms ist die Menge leer — dann wird nichts gelöscht.
function runCustomerPurge() {
  return customersProxy
    .purgedIds()
    .then((purged) => purgeCustomerShares({ store, purged }))
    .then((result) => {
      for (const shareId of result.removedShareIds) {
        revokeGrantsFor(shareId);
        for (const [uploadId, u] of pendingUploads) {
          if (u.shareId !== shareId) continue;
          pendingUploads.delete(uploadId);
          fs.unlink(u.tmpPath, () => {});
        }
      }
      return result;
    })
    .catch((err) => console.error("share: Kunden-Purge fehlgeschlagen:", err && err.message));
}
runCustomerPurge();
setInterval(runCustomerPurge, 60 * 60e3).unref();

// Belegung laufender Sitzungen mit ihrer angekündigten Größe (lib/transfer.js, reservedBytes).
function totalRunningSize() {
  return transfer.reservedBytes(pendingUploads);
}

// Download-/Eingangsprotokoll (A7 P2): nur innerhalb von store.mutate aufrufen. IP gekürzt,
// nur die Browserfamilie — genug als Nachweis gegenüber dem Kunden, kein Tracking.
function logEvent(entry, type, req, extra = {}) {
  transfer.appendEvent(entry, {
    type,
    ip: req ? transfer.truncateIp(clientIp(req)) : "",
    ua: req ? transfer.uaFamily(req.get("user-agent")) : "",
    ...extra,
  });
}

function startUpload({ shareId, filename, mime, declaredSize, uploaderName }) {
  const uploadId = crypto.randomUUID();
  const tmpPath = path.join(TMP_DIR, uploadId);
  fs.writeFileSync(tmpPath, Buffer.alloc(0));
  pendingUploads.set(uploadId, { tmpPath, shareId, filename, mime, declaredSize, receivedBytes: 0, busy: false, createdAt: Date.now(), lastProgressAt: Date.now(), uploaderName: uploaderName || null });
  return uploadId;
}

function appendChunk(uploadId, offset, req) {
  return new Promise((resolve, reject) => {
    const u = pendingUploads.get(uploadId);
    if (!u) return reject({ status: 404, message: "Upload nicht gefunden." });
    if (u.busy) return reject({ status: 409, message: "Ein Chunk wird bereits verarbeitet.", receivedBytes: u.receivedBytes });
    if (offset !== u.receivedBytes) return reject({ status: 409, message: "Offset stimmt nicht ueberein.", receivedBytes: u.receivedBytes });
    u.busy = true;
    const ws = fs.createWriteStream(u.tmpPath, { flags: "r+", start: offset });
    let written = 0;
    // Die Groessenpruefung unten laeuft erst nach dem letzten Byte — ein einzelner PUT (auch
    // oeffentlich unter /u/…) koennte sonst weit ueber die angekuendigte Groesse hinaus auf die
    // Platte schreiben. Deshalb schon waehrend des Empfangs abbrechen.
    const limit = Math.min(u.declaredSize, MAX_FILE_SIZE) - offset;
    req.on("data", (chunk) => {
      written += chunk.length;
      if (written > limit) {
        req.unpipe(ws);
        ws.destroy();
        req.destroy();
        fs.unlink(u.tmpPath, () => {});
        pendingUploads.delete(uploadId);
        u.busy = false;
        reject({ status: 400, message: "Datei ist groesser als angekuendigt/erlaubt." });
      }
    });
    req.on("aborted", () => {
      u.busy = false;
      ws.destroy();
    });
    ws.on("error", (err) => {
      u.busy = false;
      reject({ status: 500, message: "Schreibfehler." });
    });
    ws.on("finish", () => {
      u.receivedBytes = offset + written;
      if (written > 0) u.lastProgressAt = Date.now();
      u.busy = false;
      if (u.receivedBytes > u.declaredSize || u.receivedBytes > MAX_FILE_SIZE) {
        fs.unlink(u.tmpPath, () => {});
        pendingUploads.delete(uploadId);
        return reject({ status: 400, message: "Datei ist groesser als angekuendigt/erlaubt." });
      }
      resolve({ receivedBytes: u.receivedBytes });
    });
    req.pipe(ws);
  });
}

// entry/share must already be loaded fresh (caller re-reads the index right before calling this,
// then saves it right after) — keeps every mutation inside one load/mutate/save cycle so two
// concurrent requests can't clobber each other's changes to the same index.json.
function finalizeUpload(uploadId, { checkSecurity }) {
  const u = pendingUploads.get(uploadId);
  if (!u) throw { status: 404, message: "Upload nicht gefunden." };
  if (u.receivedBytes !== u.declaredSize) throw { status: 400, message: "Upload ist unvollstaendig." };
  const filename = sanitizeFilename(u.filename);
  if (checkSecurity) {
    const reason = rejectReason(u.tmpPath, filename);
    if (reason) {
      fs.unlink(u.tmpPath, () => {});
      pendingUploads.delete(uploadId);
      throw { status: 400, message: reason };
    }
  }
  const storedName = crypto.randomUUID();
  fs.renameSync(u.tmpPath, path.join(FILES_DIR, storedName));
  pendingUploads.delete(uploadId);
  return {
    id: crypto.randomUUID(),
    filename,
    storedName,
    size: u.receivedBytes,
    mime: u.mime || "application/octet-stream",
    uploadedAt: Date.now(),
    uploaderName: u.uploaderName,
    downloadCount: 0,
    lastDownloadAt: null,
    seenAt: u.uploaderName ? null : Date.now(),
  };
}

// --- Vorschau ------------------------------------------------------------------------------------
function isPreviewable(mime) {
  return /^image\/(png|jpeg|gif|webp)$/.test(mime || "") || mime === "application/pdf" || /^text\//.test(mime || "");
}

function publicFileList(entry) {
  return entry.files.map((f) => ({ id: f.id, filename: f.filename, size: f.size, previewable: isPreviewable(f.mime) }));
}

function brandingUrl(entry, prefix) {
  return entry.brandingLogo ? `/${prefix}/${entry.token}/logo` : null;
}

// =================================================================================================
// Staff-API (hinter forward_auth)
// =================================================================================================

app.get("/api/me", async (req, res) => {
  res.json({
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    isAdmin: isAdmin(req),
    smtpConfigured: notifier.enabled,
    limits: { maxFileSizeBytes: MAX_FILE_SIZE, maxTotalSizeBytes: MAX_TOTAL_SIZE },
    // Rechte für die Oberfläche (ausblenden/deaktivieren); geprüft wird im Server.
    ...(await perms.summary(req)),
  });
});

// Ohne „share.alle-sehen“ nur eigene Freigaben (Liste und Speicher-Übersicht).
async function visibleShares(req, items) {
  const seeAll = await perms.has(req, "share.alle-sehen");
  const me = ownerKeyOf(req);
  return items.filter((s) => canViewShare(s, me, { seeAll }));
}

function toApiShare(req, entry) {
  const now = Date.now();
  return {
    id: entry.id,
    kind: entry.kind,
    token: entry.token,
    title: entry.title,
    message: entry.message,
    status: shareStatus(entry, now),
    createdBy: entry.createdBy,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    maxDownloads: entry.maxDownloads,
    downloadCount: entry.downloadCount,
    lastDownloadAt: entry.lastDownloadAt,
    disabled: entry.disabled,
    hasPassword: !!entry.passwordHash,
    notifyOnDownload: entry.notifyOnDownload,
    notifyOnUpload: entry.notifyOnUpload,
    hasBranding: !!entry.brandingLogo,
    maxFiles: entry.maxFiles,
    maxTotalSize: entry.maxTotalSize,
    deletedAt: entry.deletedAt,
    // Zuordnung (Ausbau-Runde 2026-09-24 "Rückverweise"): NUR hier, in der Mitarbeiter-Ansicht
    // hinter der Internal-Auth-Sperre -- /d/:token und /u/:token bauen ihre renderEntry-Objekte
    // komplett getrennt und lesen diese Felder nie (siehe dort).
    customerCentralId: entry.customerCentralId || null,
    customerName: entry.customerName || null,
    ticketNumber: entry.ticketNumber || null,
    ticketUrl: entry.ticketUrl || null,
    // P9 portal-eins: im Kundenportal sichtbar (für welchen Kunden) bzw. Eingang aus dem Portal.
    portalVisible: !!entry.portalVisible,
    portalCustomerId: entry.portalCustomerId || null,
    portalInbox: !!entry.portalInbox,
    size: entry.files.reduce((s, f) => s + f.size, 0),
    fileCount: entry.files.length,
    newCount: entry.files.filter((f) => !f.seenAt).length,
    files: entry.files.map((f) => ({ id: f.id, filename: f.filename, size: f.size, mime: f.mime, uploadedAt: f.uploadedAt, uploaderName: f.uploaderName, downloadCount: f.downloadCount, lastDownloadAt: f.lastDownloadAt, seen: !!f.seenAt })),
    // Protokoll (neueste zuerst): nur hier in der Mitarbeiter-Ansicht, nie öffentlich.
    events: (entry.events || []).slice().reverse(),
    url: entry.kind === "send" ? `${req.protocol}://${req.get("host")}/d/${entry.token}` : `${req.protocol}://${req.get("host")}/u/${entry.token}`,
    canManage: mayManageForeign(req) || isShareOwner(entry, ownerKeyOf(req)),
  };
}

app.get("/api/shares", async (req, res) => {
  const now = Date.now();
  const status = req.query.status || "";
  const kind = req.query.kind || "";
  const q = (req.query.q || "").toLowerCase();
  // Zuordnungsfilter (Ausbau-Runde 2026-09-24 "Rückverweise"): aus Deep-Links des Kundenstamms
  // ("N aktive Freigaben") bzw. der Ticketakte ("Freigaben zu diesem Ticket"), siehe public/app.js.
  const customer = req.query.customer || "";
  const ticket = req.query.ticket || "";
  // ?share=<id> aus „Heute"/Posteingang/Palette: genau diese eine Freigabe (Liste hat keine
  // Einzelansicht); gilt unabhängig vom Status-Reiter, damit auch eine abgelaufene Anfrage erscheint.
  const shareId = typeof req.query.id === "string" ? req.query.id : "";
  let items = await visibleShares(req, store.loadIndex());
  if (shareId) items = items.filter((s) => s.id === shareId);
  items = items.filter((s) => (status === "trash" ? !!s.deletedAt : !s.deletedAt));
  if (status && status !== "trash" && status !== "all") items = items.filter((s) => shareStatus(s, now) === status);
  if (kind) items = items.filter((s) => s.kind === kind);
  if (q) items = items.filter((s) => s.title.toLowerCase().includes(q) || s.files.some((f) => f.filename.toLowerCase().includes(q)));
  if (customer) items = items.filter((s) => s.customerCentralId === customer);
  if (ticket) items = items.filter((s) => s.ticketNumber === String(ticket));
  const sort = req.query.sort || "recent";
  items = items.slice().sort((a, b) => {
    if (sort === "expiring") return a.expiresAt - b.expiresAt;
    if (sort === "name") return a.title.localeCompare(b.title, "de");
    return b.createdAt - a.createdAt;
  });
  res.json({ items: items.map((s) => toApiShare(req, s)), storage: { usedBytes: activeStorageBytes(store.loadIndex(), now), maxBytes: MAX_TOTAL_SIZE } });
});

// Kundenstamm-Vorschlagsliste fürs Zuordnungsfeld (Ausbau-Runde 2026-09-24 "Rückverweise").
// `available:false` (ohne Secret oder wenn der Dienst nicht erreichbar ist) lässt das Frontend auf
// Freitext zurückfallen -- share bleibt ohne Kundenstamm voll benutzbar.
app.get("/api/customers", async (req, res) => {
  try {
    res.json(await customersProxy.list());
  } catch (err) {
    console.error("customers proxy error", err);
    res.status(500).json({ error: "Laden fehlgeschlagen" });
  }
});

app.get("/api/stats", async (req, res) => {
  // Belegung und Grenze gelten für alle zusammen; die Aufschlüsselung nur über sichtbare Freigaben.
  const all = store.loadIndex().filter((s) => !s.deletedAt);
  const shares = await visibleShares(req, all);
  const byShare = shares
    .map((s) => ({ id: s.id, title: s.title, size: s.files.reduce((sum, f) => sum + f.size, 0) }))
    .sort((a, b) => b.size - a.size)
    .slice(0, 20);
  res.json({ usedBytes: activeStorageBytes(all), maxBytes: MAX_TOTAL_SIZE, freeDiskBytes: freeDiskBytes(), byShare });
});

app.post("/api/shares", async (req, res) => {
  const { kind, title, message, ttl, password, maxDownloads, maxFiles, maxTotalSize, notifyOnDownload, notifyOnUpload } = req.body || {};
  if (kind !== "send" && kind !== "request") return res.status(400).json({ error: "Ungültige Art der Freigabe." });
  // Zahlenfelder als eigener, ablehnender Schritt: "abc" landete sonst als NaN im Index
  // (maxDownloads NaN = Limit greift nie, maxTotalSize NaN = kein Speicherlimit der Anfrage).
  const optionalPositiveInt = (v) => (v === undefined || v === null || v === "" ? null : Number(v));
  const limits = { maxDownloads: optionalPositiveInt(maxDownloads), maxFiles: optionalPositiveInt(maxFiles), maxTotalSize: optionalPositiveInt(maxTotalSize) };
  const LIMIT_LABELS = { maxDownloads: "„Max. Downloads“", maxFiles: "„Max. Dateien“", maxTotalSize: "„Max. Gesamtgröße“" };
  for (const [key, v] of Object.entries(limits)) {
    if (v !== null && (!Number.isInteger(v) || v < 1)) return res.status(400).json({ error: `Ungültiger Wert für ${LIMIT_LABELS[key] || key}.` });
  }
  // P9 portal-eins: „Im Kundenportal anzeigen“ -- nur „send“, nur mit Kunde aus dem Kundenstamm.
  const assignment = sanitizeAssignment(req.body);
  const portal = sharePortal.portalCreateFields(req.body, { kind, customerCentralId: assignment.customerCentralId });
  if (portal.error) return res.status(400).json({ error: portal.error });
  const now = Date.now();
  const entry = {
    id: crypto.randomUUID(),
    kind,
    token: crypto.randomBytes(24).toString("base64url"),
    title: sanitizeFilename(title) || (kind === "send" ? "Freigabe" : "Datei-Anfrage"),
    message: String(message || "").slice(0, 2000),
    createdBy: requesterOf(req),
    // Unveränderliche Authentik-uid: daran hängt der Besitz (Audit C19), die E-Mail nur noch bei Altbestand.
    createdByUid: headerUtf8(req, "X-Authentik-Uid"),
    createdByEmail: headerUtf8(req, "X-Authentik-Email"),
    // Für Benachrichtigungen über settings (adressiert Benutzernamen, nicht Adressen).
    createdByUsername: headerUtf8(req, "X-Authentik-Username"),
    createdByName: headerUtf8(req, "X-Authentik-Name"),
    createdAt: now,
    expiresAt: now + (TTL_MS[ttl] || TTL_MS["24h"]),
    maxDownloads: limits.maxDownloads,
    downloadCount: 0,
    lastDownloadAt: null,
    disabled: false,
    passwordAttempts: 0,
    notifyOnDownload: notifier.enabled && !!notifyOnDownload,
    notifyOnUpload: notifier.enabled && !!notifyOnUpload,
    brandingLogo: null,
    maxFiles: kind === "request" ? Math.min(limits.maxFiles || MAX_FILES_PER_SHARE, MAX_FILES_PER_SHARE) : null,
    maxTotalSize: kind === "request" ? limits.maxTotalSize : null,
    deletedAt: null,
    files: [],
    ...assignment,
    ...portal.value,
    ...(password ? hashPassword(String(password)) : {}),
  };
  await store.mutate((items) => {
    items.push(entry);
  });
  shareEvents.created(entry);
  res.status(201).json(toApiShare(req, entry));
});

// Eigentuemerpruefung fuer lesende Routen (Chunk-Status, Upload-Start). Schreibende Routen nutzen
// mutateOwnedShare, damit Pruefung und Aenderung im selben Warteschlangenschritt liegen.
function findOwnedShare(req, res, { includeTrash } = {}) {
  const items = store.loadIndex();
  const idx = items.findIndex((s) => s.id === req.params.id);
  if (idx === -1 || (!includeTrash && items[idx].deletedAt)) {
    res.status(404).json({ error: "Nicht gefunden." });
    return null;
  }
  if (!mayManageForeign(req) && !isShareOwner(items[idx], ownerKeyOf(req))) {
    res.status(403).json({ error: "Nur eigene Freigaben." });
    return null;
  }
  return { items, idx };
}

// Gleiche Pruefung, aber innerhalb von store.mutate: fn(items, idx) aendert in-place und antwortet
// selbst; auf 404/403 wird nichts geschrieben. fn gibt store.UNCHANGED zurueck, wenn sie selbst
// abgelehnt hat (z.B. "Nicht im Papierkorb").
function mutateOwnedShare(req, res, { includeTrash } = {}, fn) {
  return store.mutate((items) => {
    const idx = items.findIndex((s) => s.id === req.params.id);
    if (idx === -1 || (!includeTrash && items[idx].deletedAt)) {
      res.status(404).json({ error: "Nicht gefunden." });
      return store.UNCHANGED;
    }
    if (!mayManageForeign(req) && !isShareOwner(items[idx], ownerKeyOf(req))) {
      res.status(403).json({ error: "Nur eigene Freigaben." });
      return store.UNCHANGED;
    }
    return fn(items, idx);
  });
}

// Fehlversuch beim Passwort zaehlen — aus /d/:token/unlock, guardRequest und /u/:token/simple, in
// allen drei Faellen auf dem frischen Index statt auf einer vorher geladenen Kopie.
function bumpPasswordAttempts(shareId, req) {
  return store.mutate((items) => {
    const entry = items.find((s) => s.id === shareId);
    if (!entry) return store.UNCHANGED;
    entry.passwordAttempts = (entry.passwordAttempts || 0) + 1;
    logEvent(entry, entry.passwordAttempts >= MAX_PASSWORD_ATTEMPTS ? "locked" : "unlock-fail", req);
  });
}

app.patch("/api/shares/:id", async (req, res) => {
  await mutateOwnedShare(req, res, { includeTrash: true }, (items, idx) => {
    const entry = items[idx];
    const b = req.body || {};
    // P9 portal-eins: Portal-Sichtbarkeit gegen die Zuordnung NACH diesem PATCH prüfen -- vor jeder
    // anderen Änderung, damit eine Ablehnung nichts halb geschrieben zurücklässt.
    let nextCustomerCentralId = entry.customerCentralId || null;
    if (b.customer === null) nextCustomerCentralId = null;
    else if (b.customer !== undefined) {
      const a = sanitizeAssignment({ customer: b.customer });
      if (a.customerName) nextCustomerCentralId = a.customerCentralId;
    }
    const portal = sharePortal.portalPatchFields(entry, b, nextCustomerCentralId);
    if (portal.error) {
      res.status(400).json({ error: portal.error });
      return store.UNCHANGED;
    }
    entry.portalVisible = portal.value.portalVisible;
    entry.portalCustomerId = portal.value.portalCustomerId;
    if (b.extendHours !== undefined && b.extendHours !== null && b.extendHours !== "") {
      // Validierung vor dem Schreiben: "abc" ergab NaN als Ablaufzeit — shareStatus() wertete
      // das als "aktiv", die Freigabe lief nie mehr ab. Negative Werte kuerzten sie stillschweigend.
      const hours = Number(b.extendHours);
      if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_EXTEND_HOURS) {
        res.status(400).json({ error: "Ungültige Verlängerung." });
        return store.UNCHANGED;
      }
      entry.expiresAt = Math.max(entry.expiresAt, Date.now()) + hours * 3600e3;
    }
    if (typeof b.disabled === "boolean") {
      entry.disabled = b.disabled;
      // Gesperrt: ein noch gueltiges Freigabe-Cookie darf die Sperre nicht umgehen (A7-Audit).
      if (b.disabled) revokeGrantsFor(entry.id);
    }
    if (typeof b.title === "string") entry.title = sanitizeFilename(b.title) || entry.title;
    if (typeof b.message === "string") entry.message = b.message.slice(0, 2000);
    if (typeof b.notifyOnDownload === "boolean") entry.notifyOnDownload = notifier.enabled && b.notifyOnDownload;
    if (typeof b.notifyOnUpload === "boolean") entry.notifyOnUpload = notifier.enabled && b.notifyOnUpload;
    // Zuordnung ändern/entfernen (Ausbau-Runde 2026-09-24 "Rückverweise"): `null` löscht sie,
    // ein Objekt ersetzt sie komplett (dieselbe Bereinigung wie beim Anlegen).
    if (b.customer !== undefined) {
      if (b.customer === null) {
        entry.customerCentralId = null;
        entry.customerName = null;
      } else {
        const a = sanitizeAssignment({ customer: b.customer });
        if (a.customerName) {
          entry.customerCentralId = a.customerCentralId;
          entry.customerName = a.customerName;
        }
      }
    }
    if (b.ticket !== undefined) {
      if (b.ticket === null) {
        entry.ticketNumber = null;
        entry.ticketUrl = null;
      } else {
        const a = sanitizeAssignment({ ticket: b.ticket });
        if (a.ticketNumber) {
          entry.ticketNumber = a.ticketNumber;
          entry.ticketUrl = a.ticketUrl;
        }
      }
    }
    if (b.password === "") {
      delete entry.passwordHash;
      delete entry.passwordSalt;
      entry.passwordAttempts = 0;
      revokeGrantsFor(entry.id);
    } else if (typeof b.password === "string" && b.password) {
      // Ein bestehendes Freigabe-Cookie bewies bisher nur "kannte irgendwann mal EIN gueltiges
      // Passwort" — nach einem Passwortwechsel muss es das NEUE beweisen, sonst bliebe der Zugang
      // mit dem alten Passwort bis zu 6 Stunden offen (A7-Audit).
      Object.assign(entry, hashPassword(b.password));
      entry.passwordAttempts = 0;
      revokeGrantsFor(entry.id);
    }
    res.json(toApiShare(req, entry));
  });
});

app.delete("/api/shares/:id", async (req, res) => {
  await mutateOwnedShare(req, res, {}, (items, idx) => {
    items[idx].deletedAt = Date.now();
    res.status(204).end();
  });
});

app.post("/api/shares/:id/restore", async (req, res) => {
  await mutateOwnedShare(req, res, { includeTrash: true }, (items, idx) => {
    if (!items[idx].deletedAt) {
      res.status(400).json({ error: "Nicht im Papierkorb." });
      return store.UNCHANGED;
    }
    items[idx].deletedAt = null;
    if (items[idx].expiresAt <= Date.now()) items[idx].expiresAt = Date.now() + TTL_MS["24h"];
    res.json(toApiShare(req, items[idx]));
  });
});

app.delete("/api/shares/:id/purge", async (req, res) => {
  await mutateOwnedShare(req, res, { includeTrash: true }, (items, idx) => {
    for (const f of items[idx].files) fs.unlink(path.join(FILES_DIR, f.storedName), () => {});
    if (items[idx].brandingLogo) fs.unlink(path.join(BRANDING_DIR, items[idx].brandingLogo), () => {});
    items.splice(idx, 1);
    res.status(204).end();
  });
});

app.delete("/api/shares/:id/files/:fileId", async (req, res) => {
  await mutateOwnedShare(req, res, { includeTrash: true }, (items, idx) => {
    const fi = items[idx].files.findIndex((f) => f.id === req.params.fileId);
    if (fi === -1) {
      res.status(404).json({ error: "Datei nicht gefunden." });
      return store.UNCHANGED;
    }
    const [removed] = items[idx].files.splice(fi, 1);
    fs.unlink(path.join(FILES_DIR, removed.storedName), () => {});
    res.status(204).end();
  });
});

app.post("/api/shares/:id/files/:fileId/seen", async (req, res) => {
  await mutateOwnedShare(req, res, { includeTrash: true }, (items, idx) => {
    const file = items[idx].files.find((f) => f.id === req.params.fileId);
    if (!file) {
      res.status(404).json({ error: "Datei nicht gefunden." });
      return store.UNCHANGED;
    }
    file.seenAt = Date.now();
    res.status(204).end();
  });
});

// Mitarbeiter-Download einer Datei (Härtung Welle 2): eingegangene Kundendateien liessen sich
// bisher nirgends abholen — /u/:token ist nur der Upload-Weg, /d/:token gibt es für Anfragen
// nicht. Sichtbar wie in der Liste (eigene, sonst „share.alle-sehen“ bzw. fremde verwalten).
// Immer als Anhang, nosniff und sandbox: eine hochgeladene .html/.svg darf nie im Kontext dieser
// Mitarbeiter-Oberfläche laufen. Zählt NICHT gegen das Download-Limit des Kunden-Links; der
// Abruf steht im Protokoll und markiert die Datei als gesehen.
app.get("/api/shares/:id/files/:fileId", async (req, res) => {
  const entry = store.loadIndex().find((s) => s.id === req.params.id);
  if (!canViewShare(entry, ownerKeyOf(req), { seeAll: await perms.has(req, "share.alle-sehen") })) return res.status(404).json({ error: "Nicht gefunden." });
  const file = entry.files.find((f) => f.id === req.params.fileId);
  const filePath = file && path.join(FILES_DIR, file.storedName);
  if (!file || !fs.existsSync(filePath)) return res.status(404).json({ error: "Datei nicht gefunden." });
  await store.mutate((items) => {
    const target = items.find((s) => s.id === entry.id);
    const f = target && target.files.find((x) => x.id === file.id);
    if (!f) return store.UNCHANGED;
    if (!f.seenAt) f.seenAt = Date.now();
    logEvent(target, "staff-download", null, { file: f.filename, by: requesterOf(req) });
  });
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Content-Security-Policy", "sandbox; default-src 'none'");
  res.set("Cache-Control", "private, no-store");
  res.set("Content-Type", "application/octet-stream");
  res.download(filePath, file.filename);
});

app.post("/api/shares/:id/branding", (req, res, next) => {
  const found = findOwnedShare(req, res, { includeTrash: true });
  if (!found) return;
  brandingUpload.single("logo")(req, res, (err) => {
    if (err || !req.file) return res.status(400).json({ error: "Logo-Upload fehlgeschlagen." });
    const sniffed = sniffImage(fs.readFileSync(req.file.path).subarray(0, 16));
    if (!sniffed) {
      fs.unlink(req.file.path, () => {});
      return res.status(400).json({ error: "Nur PNG, JPEG, GIF oder WebP als Logo." });
    }
    // Der Index wird erst NACH dem asynchronen Multipart-Parse angefasst, deshalb hier ueber die
    // Warteschlange und nicht ueber die Liste, die findOwnedShare oben geladen hat.
    store
      .mutate((items) => {
        const idx = items.findIndex((s) => s.id === req.params.id);
        if (idx === -1) {
          fs.unlink(req.file.path, () => {});
          res.status(404).json({ error: "Nicht gefunden." });
          return store.UNCHANGED;
        }
        const old = items[idx].brandingLogo;
        items[idx].brandingLogo = req.file.filename;
        items[idx].brandingLogoMime = sniffed.mime;
        if (old) fs.unlink(path.join(BRANDING_DIR, old), () => {});
        res.json({ ok: true });
      })
      .catch(next);
  });
});
app.delete("/api/shares/:id/branding", async (req, res) => {
  await mutateOwnedShare(req, res, { includeTrash: true }, (items, idx) => {
    if (items[idx].brandingLogo) fs.unlink(path.join(BRANDING_DIR, items[idx].brandingLogo), () => {});
    items[idx].brandingLogo = null;
    res.status(204).end();
  });
});

// --- Staff: Chunk-Upload einer Datei zu einer bestehenden Freigabe -------------------------------
app.post("/api/shares/:id/uploads", (req, res) => {
  const found = findOwnedShare(req, res, { includeTrash: true });
  if (!found) return;
  const entry = found.items[found.idx];
  const { filename, size, mime } = req.body || {};
  const declaredSize = Number(size) || 0;
  if (!filename || declaredSize <= 0) return res.status(400).json({ error: "Dateiname/Größe fehlt." });
  if (declaredSize > MAX_FILE_SIZE) return res.status(400).json({ error: `Datei ist groesser als das Limit von ${Math.round(MAX_FILE_SIZE / 1024 / 1024 / 1024)} GB.` });
  const totalNow = activeStorageBytes(store.loadIndex()) + totalRunningSize();
  if (totalNow + declaredSize > MAX_TOTAL_SIZE || declaredSize > freeDiskBytes() - MIN_FREE_DISK) {
    return res.status(507).json({ error: "Speicherplatz für Freigaben ist erschöpft. Bitte alte Freigaben löschen." });
  }
  const uploadId = startUpload({ shareId: entry.id, filename, mime, declaredSize });
  res.status(201).json({ uploadId });
});

// Die drei Chunk-Routen pruefen zusaetzlich findOwnedShare: die uploadId allein sagt nur, dass die
// Sitzung zu dieser Freigabe gehoert, nicht dass der Aufrufer die Freigabe besitzen darf. Ohne das
// koennte ein angemeldeter Mitarbeiter mit Kenntnis einer fremden uploadId in eine fremde Freigabe
// schreiben — dieselbe Eigentuemerpruefung wie bei allen anderen /api/shares/:id-Routen.
app.put("/api/shares/:id/uploads/:uploadId", (req, res) => {
  if (!findOwnedShare(req, res, { includeTrash: true })) return;
  const u = pendingUploads.get(req.params.uploadId);
  if (!u || u.shareId !== req.params.id) return res.status(404).json({ error: "Upload nicht gefunden." });
  const offset = Number(req.header("X-Chunk-Offset")) || 0;
  appendChunk(req.params.uploadId, offset, req)
    .then((r) => res.json(r))
    .catch((e) => res.status(e.status || 500).json({ error: e.message, receivedBytes: e.receivedBytes }));
});

app.get("/api/shares/:id/uploads/:uploadId", (req, res) => {
  if (!findOwnedShare(req, res, { includeTrash: true })) return;
  const u = pendingUploads.get(req.params.uploadId);
  if (!u || u.shareId !== req.params.id) return res.status(404).json({ error: "Upload nicht gefunden." });
  res.json({ receivedBytes: u.receivedBytes });
});

app.post("/api/shares/:id/uploads/:uploadId/complete", async (req, res) => {
  if (!findOwnedShare(req, res, { includeTrash: true })) return;
  const u = pendingUploads.get(req.params.uploadId);
  if (!u || u.shareId !== req.params.id) return res.status(404).json({ error: "Upload nicht gefunden." });
  let file;
  try {
    file = finalizeUpload(req.params.uploadId, { checkSecurity: false });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
  await store.mutate((items) => {
    const idx = items.findIndex((s) => s.id === req.params.id);
    if (idx === -1) {
      fs.unlink(path.join(FILES_DIR, file.storedName), () => {});
      res.status(404).json({ error: "Freigabe nicht mehr vorhanden." });
      return store.UNCHANGED;
    }
    items[idx].files.push(file);
    logEvent(items[idx], "staff-upload", null, { file: file.filename, by: requesterOf(req) });
    res.status(201).json(toApiShare(req, items[idx]));
  });
});

// =================================================================================================
// Oeffentlich: /d/:token — Herunterladen (kein Login)
// =================================================================================================

app.get("/d/:token", rateLimit(publicGetLimiter), (req, res) => {
  const entry = shareByToken(store.loadIndex(), req.params.token);
  res.set("X-Robots-Tag", "noindex, nofollow");
  if (!entry || entry.kind !== "send" || !isPubliclyServable(entry)) return denyToken(res);
  const renderEntry = { token: entry.token, title: entry.title, message: entry.message, expiresAt: entry.expiresAt, senderName: entry.createdByName, brandingLogoUrl: brandingUrl(entry, "d"), passwordHash: entry.passwordHash, maxDownloads: entry.maxDownloads };
  if (!hasGrant(req, entry)) return res.send(render.passwordPage({ entry: renderEntry, action: `/d/${entry.token}/unlock` }));
  res.send(render.downloadPage({ entry: renderEntry, files: publicFileList(entry) }));
});

app.post("/d/:token/unlock", rateLimit(publicWriteLimiter), async (req, res) => {
  const entry = shareByToken(store.loadIndex(), req.params.token);
  if (!entry || entry.kind !== "send" || !isPubliclyServable(entry)) return denyToken(res);
  if (!verifyPassword(req.body.password, entry)) {
    await bumpPasswordAttempts(entry.id, req);
    const renderEntry = { token: entry.token, title: entry.title, brandingLogoUrl: brandingUrl(entry, "d"), passwordHash: entry.passwordHash, maxDownloads: entry.maxDownloads };
    return res.status(401).send(render.passwordPage({ entry: renderEntry, action: `/d/${entry.token}/unlock`, wrongPassword: true }));
  }
  issueGrant(res, entry);
  res.redirect(303, `/d/${entry.token}`);
});

// A7-Audit (TOCTOU): guardDownload() las bisher eine Kopie des Index und prüfte maxDownloads
// darauf; die eigentliche Erhöhung passierte erst später in einem EIGENEN store.mutate(). Zwei
// gleichzeitige Anfragen auf einen Einmal-Download konnten beide die (noch alte) Kopie sehen und
// beide durchkommen. reserveDownload() macht Prüfung UND Erhöhung jetzt in EINEM store.mutate-
// Schritt — dieselbe Warteschlange serialisiert das wie jede andere Änderung, ein zweiter Aufruf
// sieht garantiert den schon erhöhten Stand. `selectFileIds(target)` läuft ebenfalls innerhalb
// des mutate-Schritts (braucht z. B. beim ZIP-Download die Dateiliste des frisch geladenen
// Eintrags). Bei Erfolg sendet die Funktion NICHTS; bei Ablehnung (nicht gefunden/kein Zugriff/
// Limit erreicht) schreibt sie die passende Antwort selbst und gibt null zurück.
// `preview: true` (Vorschau-Route): dieselbe Reservierung — die Vorschau liefert denselben Inhalt
// aus und zählt deshalb wie ein Download (Nutzerentscheidung 2026-12-03) —, im Protokoll und in der
// Benachrichtigung steht aber „angesehen“.
async function reserveDownload(req, res, selectFileIds, { preview = false } = {}) {
  let outcome = null;
  let reservedFileIds = null;
  const entry = await store.mutate((items) => {
    const target = shareByToken(items, req.params.token);
    if (!target || target.kind !== "send" || !isPubliclyServable(target)) {
      outcome = { status: 404 };
      return store.UNCHANGED;
    }
    if (!hasGrant(req, target)) {
      outcome = { status: 401, reason: "Bitte zuerst das Passwort eingeben." };
      return store.UNCHANGED;
    }
    if (target.maxDownloads && target.downloadCount >= target.maxDownloads) {
      outcome = { status: 410, reason: "Diese Freigabe hat ihr Download-Limit erreicht." };
      return store.UNCHANGED;
    }
    reservedFileIds = typeof selectFileIds === "function" ? selectFileIds(target) : selectFileIds;
    target.downloadCount += 1;
    target.lastDownloadAt = Date.now();
    for (const f of target.files) {
      if (reservedFileIds.includes(f.id)) {
        f.downloadCount += 1;
        f.lastDownloadAt = Date.now();
      }
    }
    const single = typeof selectFileIds !== "function" && target.files.find((f) => f.id === reservedFileIds[0]);
    logEvent(target, preview ? "preview" : single ? "download" : "zip", req, single ? { file: single.filename } : { count: reservedFileIds.length });
    return target;
  });
  if (!outcome && entry) {
    shareEvents.downloaded(entry, Array.isArray(reservedFileIds) ? reservedFileIds.length : 0);
    if (entry.notifyOnDownload) {
      notifyCreator(entry, {
        subject: preview ? `Freigabe „${entry.title}“ wurde angesehen` : `Freigabe „${entry.title}“ wurde heruntergeladen`,
        text: preview ? `Deine Freigabe „${entry.title}“ wurde soeben in der Vorschau geöffnet.` : `Deine Freigabe „${entry.title}“ wurde soeben heruntergeladen.`,
        dedupeKey: `share.activity:${entry.id}:download:${Math.floor(Date.now() / ACTIVITY_BUCKET_MS)}`,
      });
    }
    return { entry, fileIds: reservedFileIds };
  }
  if (!outcome || outcome.status === 404) await denyToken(res);
  else if (outcome.status === 401) sendPlainInvalid(res, 401, outcome.reason);
  else await sendUnavailable(res, outcome.status, { reason: outcome.reason });
  return null;
}

// Macht eine Reservierung rückgängig. Zwei Aufrufer:
// 1. Die Datei ist nach der Reservierung gar nicht mehr auffindbar (nichts wurde je gesendet).
// 2. Der Client trennt die Verbindung, BEVOR auch nur ein Byte der Antwort das Netz verlassen hat
//    (res.headersSent noch false beim "close"-Event der beiden Download-Routen).
// Sobald mit dem eigentlichen Senden begonnen wurde, bleibt die Reservierung stehen, auch wenn
// der Transfer danach abbricht (Review MITTEL, A7-Nachbesserung): sonst liesse sich ein
// Einmal-Download beliebig oft bis knapp vor Ende laden und dann absichtlich trennen, um ihn
// erneut zu "verbrauchen" — das war der ursprüngliche Fix (Zähler stieg vor dem Senden) zu grob.
function releaseReservation(shareId, fileIds) {
  return store.mutate((items) => {
    const target = items.find((s) => s.id === shareId);
    if (!target) return store.UNCHANGED;
    target.downloadCount = Math.max(0, target.downloadCount - 1);
    for (const f of target.files) {
      if (fileIds.includes(f.id)) f.downloadCount = Math.max(0, f.downloadCount - 1);
    }
    logEvent(target, "aborted", null);
    return target;
  });
}

// Once the download cap is used up, the share is already permanently inaccessible (reserveDownload
// and the preview route both check downloadCount >= maxDownloads) — free the disk space now rather
// than waiting for the 30-day stale-expired sweep. Metadata (title, counts, timestamps) stays so
// staff still see it happened; only the bytes are gone. MUST run only after the response that hit
// the limit has actually finished sending ("finish", not just "close") — deleting the file any
// earlier (e.g. right after reserveDownload(), before res.download()/the zip stream has read it)
// races the download itself and can turn the one download the limit was supposed to allow into a
// 404. If the transfer is aborted instead, releaseReservation() runs (see the two routes below),
// never this function — an aborted download must not free the disk space either.
function cleanupIfLimitReached(shareId) {
  const items = store.loadIndex();
  const entry = items.find((s) => s.id === shareId);
  if (!entry || !entry.maxDownloads || entry.downloadCount < entry.maxDownloads) return;
  for (const f of entry.files) fs.unlink(path.join(FILES_DIR, f.storedName), () => {});
}

async function guardDownload(req, res) {
  const entry = shareByToken(store.loadIndex(), req.params.token);
  if (!entry || entry.kind !== "send" || !isPubliclyServable(entry)) {
    await denyToken(res);
    return null;
  }
  if (!hasGrant(req, entry)) {
    sendPlainInvalid(res, 401, "Bitte zuerst das Passwort eingeben.");
    return null;
  }
  if (entry.maxDownloads && entry.downloadCount >= entry.maxDownloads) {
    await sendUnavailable(res, 410, { reason: "Diese Freigabe hat ihr Download-Limit erreicht." });
    return null;
  }
  return entry;
}

app.get("/d/:token/files/:fileId", rateLimit(publicGetLimiter), async (req, res) => {
  const reservation = await reserveDownload(req, res, [req.params.fileId]);
  if (!reservation) return; // reserveDownload hat die Antwort schon gesendet
  const { entry, fileIds } = reservation;
  const file = entry.files.find((f) => f.id === req.params.fileId);
  const filePath = file && path.join(FILES_DIR, file.storedName);
  if (!file || !fs.existsSync(filePath)) {
    await releaseReservation(entry.id, fileIds); // Reservierung war für nichts — Datei ist schon weg
    return sendUnavailable(res, 410);
  }
  res.on("finish", () => cleanupIfLimitReached(entry.id));
  // Review (MITTEL): "Freigabe bei Abbruch" galt bisher fuer JEDEN Abbruch, auch kurz vor dem
  // Ende — ein Einmal-Link liesse sich damit beliebig oft bis knapp vor Schluss laden und dann
  // absichtlich trennen, um ihn erneut zu "verbrauchen". Jetzt zaehlt die Uebertragung als
  // begonnen und damit verbraucht, sobald der erste Byte (bzw. die Kopfzeilen) das Netz verlassen
  // hat: res.headersSent wird erst beim ersten res.write() wahr, nicht beim reinen res.set()
  // vorher — ein Abbruch DAVOR (Client trennt, bevor überhaupt etwas gesendet wurde) gibt die
  // Reservierung weiterhin zurück, ein Abbruch DANACH nicht mehr.
  res.on("close", () => {
    if (!res.headersSent) releaseReservation(entry.id, fileIds).catch((err) => console.error("share: releaseReservation fehlgeschlagen", err));
  });
  res.set("X-Content-Type-Options", "nosniff");
  res.download(filePath, file.filename);
});

// Legacy single-file links created before multi-file shares existed keep working via this route.
app.post("/d/:token/file", rateLimit(publicGetLimiter), async (req, res) => {
  const entry = await guardDownload(req, res);
  if (!entry) return;
  const file = entry.files[0];
  if (!file) return sendUnavailable(res, 410);
  res.redirect(303, `/d/${entry.token}/files/${file.id}`);
});

app.get("/d/:token/zip", rateLimit(publicGetLimiter), async (req, res) => {
  const reservation = await reserveDownload(req, res, (target) => target.files.map((f) => f.id));
  if (!reservation) return; // reserveDownload hat die Antwort schon gesendet
  const { entry, fileIds } = reservation;
  // res.attachment kodiert den Namen nach RFC 6266 (ASCII-Ersatz + filename*=UTF-8): ein Titel
  // mit „…“ oder € liess res.set() vorher mit ERR_INVALID_CHAR scheitern — der ZIP-Download
  // endete dann als 500.
  res.attachment(`${entry.title}.zip`);
  res.set("Content-Type", "application/zip");
  res.set("X-Content-Type-Options", "nosniff");
  const archive = archiver("zip", { store: true }); // no re-compression, files are usually already compressed formats
  archive.on("error", () => res.end());
  archive.pipe(res);
  const usedNames = new Set();
  for (const f of entry.files) {
    const p = path.join(FILES_DIR, f.storedName);
    if (!fs.existsSync(p)) continue;
    let name = f.filename;
    let n = 1;
    while (usedNames.has(name)) name = `${f.filename} (${n++})`;
    usedNames.add(name);
    archive.file(p, { name });
  }
  res.on("finish", () => cleanupIfLimitReached(entry.id));
  // Siehe /d/:token/files/:fileId oben (Review MITTEL): nur ein Abbruch VOR dem ersten
  // gesendeten Byte gibt die Reservierung zurück, keiner mehr danach.
  res.on("close", () => {
    if (!res.headersSent) releaseReservation(entry.id, fileIds).catch((err) => console.error("share: releaseReservation fehlgeschlagen", err));
  });
  archive.finalize();
});

app.get("/d/:token/preview/:fileId", rateLimit(publicGetLimiter), async (req, res) => {
  const items = store.loadIndex();
  const seen = shareByToken(items, req.params.token);
  if (!seen || seen.kind !== "send" || !isPubliclyServable(seen) || !hasGrant(req, seen)) return res.status(404).end();
  if (seen.maxDownloads && seen.downloadCount >= seen.maxDownloads) return res.status(410).end();
  const file = seen.files.find((f) => f.id === req.params.fileId);
  const filePath = file && path.join(FILES_DIR, file.storedName);
  if (!file || !isPreviewable(file.mime) || !fs.existsSync(filePath)) return res.status(404).end();
  // Härtung Welle 2: der gespeicherte MIME-Typ kommt vom Client. Inline nur, was die Kopfbytes
  // bestätigen (lib/transfer.js previewType) — eine als image/png angekündigte HTML-/SVG-Datei
  // bekommt keine Vorschau mehr. Bilder und Text zusätzlich in einer CSP-Sandbox; PDF ohne, weil
  // der eingebaute PDF-Betrachter der Browser in einer Sandbox nicht startet.
  const head = Buffer.alloc(16);
  const fd = fs.openSync(filePath, "r");
  const n = fs.readSync(fd, head, 0, 16, 0);
  fs.closeSync(fd);
  const type = transfer.previewType(file.mime, head.subarray(0, n));
  if (!type) return res.status(404).end();
  // Die Vorschau zählt wie ein Download (Nutzerentscheidung 2026-12-03): sie liefert denselben
  // Inhalt aus — ein Einmal-Link ließ sich sonst beliebig oft ansehen, ohne je verbraucht zu sein
  // (Audit 2026-12-02, K6). Prüfung und Erhöhung in EINEM Schritt (reserveDownload), erst NACH den
  // Prüfungen oben: eine abgelehnte Vorschau verbraucht nichts.
  const reservation = await reserveDownload(req, res, [file.id], { preview: true });
  if (!reservation) return; // reserveDownload hat die Antwort schon gesendet
  const { entry, fileIds } = reservation;
  res.on("finish", () => cleanupIfLimitReached(entry.id));
  res.on("close", () => {
    if (!res.headersSent) releaseReservation(entry.id, fileIds).catch((err) => console.error("share: releaseReservation fehlgeschlagen", err));
  });
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Content-Disposition", "inline");
  res.set("Content-Type", type);
  if (type !== "application/pdf") res.set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
  const range = type.startsWith("text/plain") ? { start: 0, end: 2 * 1024 * 1024 } : {};
  fs.createReadStream(filePath, range).pipe(res);
});

// Same publicly-servable gate as every other public route: a logo is share content too, and kept
// being delivered after expiry, after the disable switch and after the password lockout while the
// page itself was already 404. It stays reachable without the password grant on purpose — the
// password form (line "Passwort noetig") shows the branding before anything is entered.
function serveLogo(kindExpected) {
  return (req, res) => {
    const entry = shareByToken(store.loadIndex(), req.params.token);
    if (!entry || entry.kind !== kindExpected || !isPubliclyServable(entry) || !entry.brandingLogo) return res.status(404).end();
    const p = path.join(BRANDING_DIR, entry.brandingLogo);
    if (!fs.existsSync(p)) return res.status(404).end();
    res.set("Content-Type", entry.brandingLogoMime || "image/png");
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "public, max-age=300");
    fs.createReadStream(p).pipe(res);
  };
}
// Was the only public route with no rate limit at all, although it hits the index and the disk.
app.get("/d/:token/logo", rateLimit(publicGetLimiter), serveLogo("send"));
app.get("/u/:token/logo", rateLimit(publicGetLimiter), serveLogo("request"));

app.get("/d/:token/qr.png", rateLimit(publicGetLimiter), async (req, res) => {
  const entry = shareByToken(store.loadIndex(), req.params.token);
  if (!entry || entry.kind !== "send" || !isPubliclyServable(entry)) return res.status(404).end();
  const url = `${req.protocol}://${req.get("host")}/d/${entry.token}`;
  res.set("Content-Type", "image/png");
  res.set("Cache-Control", "public, max-age=300");
  QRCode.toFileStream(res, url, { width: 240, margin: 1 });
});

// =================================================================================================
// Oeffentlich: /u/:token — Datei-Anfrage (Upload ohne Login)
// =================================================================================================

async function guardRequest(req, res, { needPassword } = {}) {
  const entry = shareByToken(store.loadIndex(), req.params.token);
  if (!entry || entry.kind !== "request" || !isPubliclyServable(entry)) {
    await denyToken(res);
    return null;
  }
  if (needPassword && !verifyPassword((req.body || {}).password, entry)) {
    await bumpPasswordAttempts(entry.id, req);
    res.status(401).json({ error: "Falsches Passwort." });
    return null;
  }
  return entry;
}

app.get("/u/:token", rateLimit(publicGetLimiter), (req, res) => {
  const entry = shareByToken(store.loadIndex(), req.params.token);
  res.set("X-Robots-Tag", "noindex, nofollow");
  if (!entry || entry.kind !== "request" || !isPubliclyServable(entry)) return denyToken(res);
  const renderEntry = { token: entry.token, title: entry.title, message: entry.message, brandingLogoUrl: brandingUrl(entry, "u"), passwordHash: entry.passwordHash, maxFiles: entry.maxFiles, maxTotalSize: entry.maxTotalSize };
  res.send(render.requestPage({ entry: renderEntry }));
});

// Offene Sitzungen derselben Anfrage zählen mit (lib/transfer.js) — sonst liessen sich maxFiles
// und maxTotalSize mit vielen parallel gestarteten Uploads überschreiten.
function requestRoomLeft(entry) {
  return transfer.requestRoomLeft(entry, pendingUploads, { maxTotal: MAX_TOTAL_SIZE, pendingCap: REQUEST_PENDING_CAP });
}

// Chunk-/Abschluss-Routen einer Anfrage: die uploadId allein reichte bisher. Eine inzwischen
// gesperrte, abgelaufene, gelöschte oder per Passwort-Fehlversuchen gesperrte Anfrage nahm über
// eine vorher gestartete Sitzung bis zu 24 Stunden lang weiter Dateien an.
function openRequestFor(req) {
  const entry = shareByToken(store.loadIndex(), req.params.token);
  const u = pendingUploads.get(req.params.uploadId);
  if (!entry || !u || u.shareId !== entry.id || entry.kind !== "request") return { status: 404 };
  if (!isPubliclyServable(entry)) {
    fs.unlink(u.tmpPath, () => {});
    pendingUploads.delete(req.params.uploadId);
    return { status: 410 };
  }
  return { entry, u };
}
function sendRequestClosed(res, status) {
  return res.status(status).json({ error: status === 410 ? "Diese Anfrage nimmt keine Dateien mehr an." : "Upload nicht gefunden." });
}

app.post("/u/:token/uploads", rateLimit(publicWriteLimiter), async (req, res) => {
  expireStaleUploads(); // verfallene Reservierungen sofort freigeben, nicht erst im Takt
  const entry = await guardRequest(req, res, { needPassword: true });
  if (!entry) return;
  const { filename, size, mime, senderName } = req.body || {};
  const declaredSize = Number(size) || 0;
  if (!filename || declaredSize <= 0 || !senderName) return res.status(400).json({ error: "Name/Dateiname/Größe fehlt." });
  const room = requestRoomLeft(entry);
  if (room.filesLeft <= 0) return res.status(400).json({ error: "Maximale Anzahl Dateien für diese Anfrage erreicht." });
  if (declaredSize > room.bytesLeft) return res.status(400).json({ error: "Speicherlimit dieser Anfrage erreicht." });
  if (declaredSize > MAX_FILE_SIZE) return res.status(400).json({ error: `Datei ist groesser als das Limit von ${Math.round(MAX_FILE_SIZE / 1024 / 1024 / 1024)} GB.` });
  const totalNow = activeStorageBytes(store.loadIndex()) + totalRunningSize();
  if (totalNow + declaredSize > MAX_TOTAL_SIZE || declaredSize > freeDiskBytes() - MIN_FREE_DISK) {
    return res.status(507).json({ error: "Speicherplatz ist erschöpft, bitte später erneut versuchen." });
  }
  const uploadId = startUpload({ shareId: entry.id, filename, mime, declaredSize, uploaderName: sanitizeFilename(senderName) });
  res.status(201).json({ uploadId });
});

// Deliberately NOT behind publicWriteLimiter (unlike init/complete/simple below): chunked-upload.js
// sends one PUT per 8 MB chunk, so any file past roughly 144 MB (20 req/min * 8 MB) or any request
// with several queued files ran head-first into that 20-requests-per-minute budget mid-transfer,
// with every further chunk answered 409/429 until the client's retry loop (max ~17s of backoff)
// gave up -- from the customer's side the file just silently never finished. Found live: a direct
// curl loop against this route hit "429 Zu viele Anfragen" on the ~21st chunk PUT and stayed there
// for dozens of follow-up attempts. The equivalent staff route (/api/shares/:id/uploads/:uploadId)
// never had this limiter and uploads fine at any size, because the real guards against abuse are
// already here: an uploadId is unguessable and only ever handed out by the (still rate-limited)
// init call above, and startUpload() already rejects anything over MAX_FILE_SIZE/MAX_TOTAL_SIZE/
// MIN_FREE_DISK before a chunk route is ever reached. A per-request counter on top added no
// additional protection, only broke every transfer big enough to need it.
app.put("/u/:token/uploads/:uploadId", (req, res) => {
  const open = openRequestFor(req);
  if (!open.entry) return sendRequestClosed(res, open.status);
  const offset = Number(req.header("X-Chunk-Offset")) || 0;
  appendChunk(req.params.uploadId, offset, req)
    .then((r) => res.json(r))
    .catch((e) => res.status(e.status || 500).json({ error: e.message, receivedBytes: e.receivedBytes }));
});

app.get("/u/:token/uploads/:uploadId", (req, res) => {
  const open = openRequestFor(req);
  if (!open.entry) return sendRequestClosed(res, open.status);
  res.json({ receivedBytes: open.u.receivedBytes });
});

app.post("/u/:token/uploads/:uploadId/complete", rateLimit(publicWriteLimiter), async (req, res) => {
  const open = openRequestFor(req);
  if (!open.entry) return sendRequestClosed(res, open.status);
  const { entry } = open;
  let file;
  try {
    file = finalizeUpload(req.params.uploadId, { checkSecurity: true });
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.message });
  }
  // Auf dem frischen Stand noch einmal: offen, und passt die Datei noch ins Kontingent (die eigene
  // Sitzung ist nach finalizeUpload schon aus pendingUploads entfernt)?
  const outcome = await store.mutate((items) => {
    const target = items.find((s) => s.id === entry.id);
    if (!target || !isPubliclyServable(target)) return { status: 410 };
    const room = requestRoomLeft(target);
    if (room.filesLeft <= 0 || file.size > room.bytesLeft) return { status: 409 };
    target.files.push(file);
    logEvent(target, "upload", req, { file: file.filename, by: file.uploaderName });
    return { status: 201 };
  });
  if (outcome.status !== 201) {
    // Anfrage inzwischen zu, gelöscht oder voll: Datei nicht verwaist liegen lassen.
    fs.unlink(path.join(FILES_DIR, file.storedName), () => {});
    return res.status(outcome.status).json({ error: outcome.status === 409 ? "Limit dieser Anfrage erreicht." : "Diese Anfrage nimmt keine Dateien mehr an." });
  }
  announceUpload(entry, { senderName: file.uploaderName, count: 1, filename: file.filename });
  res.status(201).json({ ok: true });
});

// Die Bytes des No-JS-Uploads liegen schon auf der Platte (tmp/ bzw. FILES_DIR, selbes Volume) —
// deshalb `alreadyOnDisk` (lib/transfer.js globalRoomOk).
function simpleUploadFits(items, bytes) {
  return transfer.globalRoomOk({
    usedBytes: activeStorageBytes(items) + totalRunningSize(),
    addBytes: bytes,
    maxTotal: MAX_TOTAL_SIZE,
    freeBytes: freeDiskBytes(),
    minFree: MIN_FREE_DISK,
    alreadyOnDisk: true,
  });
}

// No-JS-Fallback: ein einfacher <form multipart> reicht fuer kleinere Dateien ohne Chunking/Fortschritt.
app.post("/u/:token/simple", rateLimit(publicWriteLimiter), (req, res, next) => {
  const entry = shareByToken(store.loadIndex(), req.params.token);
  if (!entry || entry.kind !== "request" || !isPubliclyServable(entry)) return denyToken(res);
  // `entry` stammt von VOR dem Multipart-Parse; jede Aenderung am Index unten laeuft deshalb ueber
  // store.mutate auf dem frischen Stand (genau hier ging frueher ein parallel abgeschlossener
  // Chunk-Upload derselben Anfrage verloren).
  upload.array("file", MAX_FILES_PER_SHARE)(req, res, (err) => {
    handleSimpleUpload(err).catch((e) => {
      // Jeder unerwartete Fehler: noch nicht übernommene Dateien nicht in tmp/ liegen lassen
      // (bereits verschobene sind dort schon weg, unlink läuft dann ins Leere).
      (req.files || []).forEach((f) => fs.unlink(f.path, () => {}));
      next(e);
    });
  });
  async function handleSimpleUpload(err) {
    const senderName = sanitizeFilename(typeof req.body.senderName === "string" ? req.body.senderName : "");
    if (!verifyPassword(req.body.password, entry)) {
      await bumpPasswordAttempts(entry.id, req);
      (req.files || []).forEach((f) => fs.unlink(f.path, () => {}));
      const renderEntry = { token: entry.token, title: entry.title, message: entry.message, brandingLogoUrl: brandingUrl(entry, "u"), passwordHash: entry.passwordHash, maxFiles: entry.maxFiles, maxTotalSize: entry.maxTotalSize };
      return res.status(401).send(render.requestPage({ entry: renderEntry, error: "Falsches Passwort.", senderName }));
    }
    if (err || !req.files || req.files.length === 0 || !senderName) {
      (req.files || []).forEach((f) => fs.unlink(f.path, () => {}));
      const renderEntry = { token: entry.token, title: entry.title, message: entry.message, brandingLogoUrl: brandingUrl(entry, "u"), passwordHash: entry.passwordHash };
      return res.status(400).send(render.requestPage({ entry: renderEntry, error: "Bitte Name und mindestens eine Datei angeben.", senderName }));
    }
    const room = requestRoomLeft(entry);
    if (req.files.length > room.filesLeft || req.files.reduce((s, f) => s + f.size, 0) > room.bytesLeft) {
      req.files.forEach((f) => fs.unlink(f.path, () => {}));
      const renderEntry = { token: entry.token, title: entry.title, message: entry.message, brandingLogoUrl: brandingUrl(entry, "u"), passwordHash: entry.passwordHash };
      return res.status(400).send(render.requestPage({ entry: renderEntry, error: "Limit dieser Anfrage erreicht.", senderName }));
    }
    // Gesamtkontingent und Mindest-Freiplatz wie beim Chunk-Upload (Audit F9).
    if (!simpleUploadFits(store.loadIndex(), req.files.reduce((s, f) => s + f.size, 0))) {
      req.files.forEach((f) => fs.unlink(f.path, () => {}));
      const renderEntry = { token: entry.token, title: entry.title, message: entry.message, brandingLogoUrl: brandingUrl(entry, "u"), passwordHash: entry.passwordHash };
      return res.status(507).send(render.requestPage({ entry: renderEntry, error: "Speicherplatz ist erschöpft, bitte später erneut versuchen.", senderName }));
    }
    const accepted = [];
    for (const f of req.files) {
      const filename = sanitizeFilename(f.originalname);
      const reason = rejectReason(f.path, filename);
      if (reason) {
        fs.unlink(f.path, () => {});
        continue;
      }
      const storedName = crypto.randomUUID();
      fs.renameSync(f.path, path.join(FILES_DIR, storedName));
      accepted.push({ id: crypto.randomUUID(), filename, storedName, size: f.size, mime: f.mimetype, uploadedAt: Date.now(), uploaderName: senderName, downloadCount: 0, lastDownloadAt: null, seenAt: null });
    }
    if (accepted.length === 0) {
      const renderEntry = { token: entry.token, title: entry.title, message: entry.message, brandingLogoUrl: brandingUrl(entry, "u"), passwordHash: entry.passwordHash };
      return res.status(400).send(render.requestPage({ entry: renderEntry, error: "Keine der Dateien war erlaubt (Sicherheitsfilter).", senderName }));
    }
    // Nach dem (langen) Multipart-Parse auf dem frischen Stand erneut: noch offen und noch Platz?
    const saved = await store.mutate((items) => {
      const target = items.find((s) => s.id === entry.id);
      if (!target || !isPubliclyServable(target)) return store.UNCHANGED;
      const room = requestRoomLeft(target);
      const acceptedBytes = accepted.reduce((s, f) => s + f.size, 0);
      if (accepted.length > room.filesLeft || acceptedBytes > room.bytesLeft) return store.UNCHANGED;
      if (!simpleUploadFits(items, acceptedBytes)) return store.UNCHANGED;
      target.files.push(...accepted);
      for (const a of accepted) logEvent(target, "upload", req, { file: a.filename, by: senderName });
      return true;
    });
    if (!saved) {
      for (const a of accepted) fs.unlink(path.join(FILES_DIR, a.storedName), () => {});
      return sendUnavailable(res, 404);
    }
    announceUpload(entry, { senderName, count: accepted.length, filename: accepted[0].filename });
    res.send(render.requestPage({ entry: { token: entry.token, title: entry.title }, done: true }));
  }
});

// =================================================================================================
// Aufraeumen
// =================================================================================================
// Laeuft alle 10 Minuten (gleiches Muster wie bei convert/speak): Papierkorb-Eintraege werden nach
// 7 Tagen endgueltig geloescht, laengst abgelaufene und nie aufgeraeumte Freigaben (30 Tage nach
// Ablauf) ebenso — beides mit Log-Zeile, damit im Container-Log nachvollziehbar ist, was warum weg ist.
setInterval(() => {
  store
    .mutate((items) => {
      const now = Date.now();
      const keep = [];
      let purgedTrash = 0;
      let purgedStale = 0;
      for (const it of items) {
        const purgeAsTrash = it.deletedAt && now - it.deletedAt > TRASH_RETENTION_MS;
        const purgeAsStale = !it.deletedAt && it.expiresAt <= now - STALE_EXPIRED_PURGE_MS;
        if (purgeAsTrash || purgeAsStale) {
          for (const f of it.files) fs.unlink(path.join(FILES_DIR, f.storedName), () => {});
          if (it.brandingLogo) fs.unlink(path.join(BRANDING_DIR, it.brandingLogo), () => {});
          if (purgeAsTrash) purgedTrash++;
          else purgedStale++;
        } else {
          keep.push(it);
        }
      }
      if (keep.length === items.length) return store.UNCHANGED;
      items.splice(0, items.length, ...keep);
      console.log(`share: Aufraeumjob — ${purgedTrash} aus dem Papierkorb, ${plural(purgedStale, "lange abgelaufene Freigabe", "lange abgelaufene Freigaben")} entfernt.`);
    })
    .catch((err) => console.error("share: Aufraeumjob fehlgeschlagen", err));
}, 10 * 60 * 1000);

// Central error handler (4-arg signature, registered last as Express requires). It never returns
// err.message: an error arriving here is by definition one no route turned into its own clear
// message, so it carries internal detail (stack fragments, paths, library internals) that must not
// reach a client — least of all on the publicly reachable /d and /u routes.
app.use((err, req, res, next) => {
  console.error("Unhandled route error:", err);
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  const message = status === 500 ? "Ein interner Fehler ist aufgetreten." : "Ungueltige Anfrage.";
  const wantsJson = req.path.startsWith("/api/") || (req.get("accept") || "").includes("application/json");
  if (wantsJson) return res.status(status).json({ error: message });
  res.status(status).type("text/plain").send(message);
});

// Last-resort net for a rejection genuinely outside any request (background jobs, stray promises).
// Node >= 15 terminates the process on an unhandled rejection; the cleanup interval above must not
// be able to take the whole service down.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (outside any request, service kept running):", err);
});

// Zentraler Konnektor: Zustand im Minutentakt merken (nur ohne Umgebungs-SMTP und mit Secret).
if (typeof notifier.start === "function") notifier.start();

app.listen(3000, () => console.log("share listening on 3000"));
