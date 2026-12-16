"use strict"; require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// portal — Kundenportal (Spec docs/superpowers/specs/2026-09-24-kundenportal-design.md). Anmeldung
// per Magic-Link (kein Authentik, kein Konto außer dem Kontakt im zentralen Kundenstamm),
// Ticketliste und -detail NUR LESEN (Schritt 2 -- Anlegen/Antworten ist Schritt 3, absichtlich
// nicht Teil dieser Version). Öffentlich erreichbar, ohne SSO -- deshalb die strengsten Header und
// die knappste Fläche im ganzen Stack.
"use strict";
// Dienst-Tokens (Paket service-auth 2026-10-01): eigene Identität und Prüfung eingehender Aufrufe.
const serviceAuth = require("@emha/stack-core/service-auth");
serviceAuth.configure({ app: "portal" });
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const multer = require("multer");
const { Readable } = require("stream");

const { getDb } = require("./lib/db");
const { normalizeEmail, randomToken, sha256Hex } = require("./lib/tokens");
const sessions = require("./lib/sessions");
const redeem = require("./lib/redeem");
const loginFlow = require("./lib/login-flow");
const invite = require("./lib/invite");
const RL = require("./lib/ratelimit");
const { bucketIp } = require("./lib/net");
const audit = require("./lib/audit");
const { createExportHandler: createAuditExport } = require("@emha/stack-core/audit-export");
const { auditSources } = require("./lib/audit-source");
const customersClient = require("./lib/customers-client");
const portalEvents = require("./lib/portal-events");
const ticketsClient = require("./lib/tickets-client");
const content = require("./lib/content-client");
const { createBranding } = require("@emha/stack-core/stack-branding");
const { appLock } = require("@emha/stack-core/http");

const DOMAIN = process.env.DOMAIN || "localhost";
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;
const PUBLIC_BASE_URL = String(process.env.PUBLIC_BASE_URL || `https://portal.${DOMAIN}`).replace(/\/+$/, "");
const SESSION_COOKIE = "__Host-portal_sid";
// Re-Audit R2, Paket R-P1: Nonce des Browsers, der den Anmeldelink angefordert hat.
const LOGIN_NONCE_COOKIE = "__Host-portal_ln";
const LOGIN_NONCE_RE = /^[A-Za-z0-9_-]{32,128}$/;
// security.txt (RFC 9116): Kontakt aus SECURITY_CONTACT (mailto:/https:), sonst security@<DOMAIN>.
const SECURITY_CONTACT = String(process.env.SECURITY_CONTACT || "").trim();
const EMAIL_MAX = 254;

// Dieselbe Prüfung wie customers/settings/server.js: Sec-Fetch-Site zuerst (fälschungssicher),
// sonst Origin gegen den tatsächlichen Host. Kein Header von beiden ⇒ kein Browser-Formular
// (Server-zu-Server, Tests) ⇒ bleibt erlaubt.
function crossSite(req) {
  const site = String(req.get("sec-fetch-site") || "").toLowerCase();
  if (site) return site !== "same-origin" && site !== "none";
  const origin = req.get("origin");
  if (!origin) return false;
  try {
    const host = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
    return !host || new URL(origin).host.toLowerCase() !== host;
  } catch {
    return true;
  }
}

function timingSafeEq(a, b) {
  const ba = Buffer.from(String(a || ""));
  const bb = Buffer.from(String(b || ""));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

function setCookie(res, value, maxAgeMs) {
  const parts = [`${SESSION_COOKIE}=${value}`, "Path=/", "HttpOnly", "Secure", "SameSite=Lax", `Max-Age=${Math.floor(maxAgeMs / 1000)}`];
  res.append("Set-Cookie", parts.join("; "));
}
function clearCookie(res) {
  res.append("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
}
function readCookie(req, cookieName = SESSION_COOKIE) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name === cookieName) return part.slice(eq + 1).trim();
  }
  return null;
}
function loginNonceOf(req) {
  const v = readCookie(req, LOGIN_NONCE_COOKIE);
  return v && LOGIN_NONCE_RE.test(v) ? v : null;
}
const OTHER_BROWSER_MESSAGE = "Dieser Anmeldelink gilt nur in dem Browser, in dem Sie ihn angefordert haben. Öffnen Sie ihn dort — oder geben Sie dort den 6-stelligen Code aus der E-Mail ein. Sie können hier auch einen neuen Link anfordern.";
const CODE_OTHER_BROWSER_MESSAGE = "Bitte geben Sie den Code in dem Browser ein, in dem Sie den Anmeldelink angefordert haben — oder fordern Sie hier einen neuen Link an.";

function createApp(options = {}) {
  const app = express();
  // Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).
  app.use(require("@emha/stack-core/http").apiPathGuard());
  const db = options.db || getDb();
  // Review 2026-09-24, Befund 3: das Portal darf in settings nicht den ganzen Mailversand öffnen.
  // Fürs Firmenlogo genügt das Dienst-Token von portal -- settings lässt portal nur für GENAU diesen
  // einen lesenden Pfad zu (settings/lib/internal-callers.js).
  const branding = createBranding({ app: "portal" });

  ["get", "post", "put", "patch", "delete"].forEach((method) => {
    const original = app[method].bind(app);
    app[method] = (routePath, ...handlers) => {
      const wrapped = handlers.map((h) => (typeof h === "function" && h.length < 4 ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next) : h));
      return original(routePath, ...wrapped);
    };
  });

  // Unauthenticated liveness probe, container-local only (siehe lookup/server.js) -- vor dem
  // Internal-Auth-Gate, braucht deshalb keinen Header.
  app.get("/healthz", (req, res) => res.status(200).send("ok"));

  // ================================================================================================
  // Kundenportal Schritt 4 -- Verwaltung: eng geschnittene Endpunkte, die NUR customers aufruft.
  // Review 2026-09-24, Befund 6: Zugang nur per Dienst-Token von customers --
  // ein Token anderer Apps (auch portal selbst) öffnet "Sitzungen beenden"/"Einladung"/DSGVO-Purge nicht. Registriert VOR dem allgemeinen INTERNAL_SECRET-Gate weiter unten
  // -- sonst käme customers (kennt PORTAL_INTERNAL_SECRET nicht) nie durch, dasselbe Muster wie
  // tickets/lib/portal-internal.js und customers/lib/portal-internal.js. Immer 404 bei jeder Form
  // von "nicht berechtigt", nie 403 -- ein falscher Aufrufer soll sich wie vor einem unbekannten
  // Pfad fühlen.
  // ================================================================================================
  {
    const router = express.Router();
    router.use(express.json({ limit: "8kb" }));
    // Dienst-Token von customers.
    function adminAuthOk(req) {
      return serviceAuth.authenticateService(req, { app: "portal", allow: ["customers"] }).ok;
    }
    router.use((req, res, next) => {
      if (!adminAuthOk(req)) return res.status(404).end();
      res.set("Cache-Control", "no-store");
      next();
    });

    // "Einladung senden" (Kundenakte, nur wenn Portal an und Zugang ≠ kein -- das prüft customers
    // VOR diesem Aufruf, hier nochmal per Live-Check als zweite Schranke): mintet denselben
    // Magic-Link-Token wie die Selbstanmeldung (lib/login-flow.js), liefert nur den fertigen Link
    // zurück -- customers verschickt ihn über settings' engen POST /api/internal/portal/invite-mail
    // (das Portal kennt weder Klartext-Adresse noch Mailversand für diesen Weg).
    router.post("/:id/invite-link", async (req, res) => {
      const contactId = String(req.params.id || "");
      if (!contactId) return res.status(404).end();
      const live = await customersClient.liveContact(contactId);
      if (!live.ok) return res.status(404).end();
      // Mint-Logik in lib/invite.js (Bauregel: derselbe Schreibweg wie seed-demo.js).
      const { token } = invite.mintInviteToken(db, { contactId, customerId: live.contact.customerId, emailHash: live.contact.emailHash });
      res.json({ link: `${PUBLIC_BASE_URL}/anmelden#t=${token}` });
    });

    // "Sitzungen beenden" (Kundenakte): alle Sitzungen UND offenen Anmelde-Token dieses Kontakts
    // sofort löschen -- wirkt beim nächsten Aufruf (requireSession() findet die Sitzung nicht mehr,
    // ein noch nicht eingelöster Link läuft ins Leere).
    router.post("/:id/revoke", (req, res) => {
      const contactId = String(req.params.id || "");
      if (!contactId) return res.status(404).end();
      const now = Date.now();
      sessions.destroyAllForContact(db, contactId);
      db.prepare("UPDATE login_tokens SET used_at = ? WHERE contact_id = ? AND used_at IS NULL").run(now, contactId);
      audit.record(db, { contactId, kind: "admin_revoke" });
      res.json({ ok: true });
    });

    // Portal-Aktivität eines Kontakts (Kundenakte: Anzeige "zuletzt angemeldet" + CSV-Auskunft nach
    // DSGVO). Nur die Art und der Zeitpunkt -- nie IP im Klartext (das Prüfprotokoll selbst hält
    // ohnehin nur das gekürzte Präfix, siehe lib/audit.js).
    const KIND_LABELS = {
      login: "Anmeldung", logout: "Abmeldung", logout_all: "Auf allen Geräten abgemeldet",
      ticket_view: "Vorgang angesehen", attachment_download: "Anhang heruntergeladen",
      ticket_created: "Neuen Vorgang angelegt", ticket_reply: "Auf Vorgang geantwortet",
      admin_revoke: "Sitzungen durch Administrator beendet",
      // Tiefe-Runde portal-inhalte
      ticket_confirmed: "Lösung bestätigt", ticket_closed: "Vorgang selbst geschlossen", ticket_rated: "Vorgang bewertet",
      document_download: "Dokument heruntergeladen", profile_update: "Eigene Angaben geändert",
      // P9 portal-eins
      file_download: "Datei heruntergeladen", file_sent: "Datei an uns gesendet",
    };
    router.get("/:id/activity", (req, res) => {
      const contactId = String(req.params.id || "");
      if (!contactId) return res.status(404).end();
      const rows = db.prepare("SELECT ts, kind FROM audit WHERE contact_id = ? ORDER BY ts DESC LIMIT 2000").all(contactId);
      const lastLogin = db.prepare("SELECT ts FROM audit WHERE contact_id = ? AND kind = 'login' ORDER BY ts DESC LIMIT 1").get(contactId);
      res.json({
        lastLoginAt: lastLogin ? lastLogin.ts : null,
        events: rows.map((r) => ({ ts: r.ts, kind: r.kind, label: KIND_LABELS[r.kind] || r.kind })),
      });
    });

    // DSGVO (Spec §6.4): ein endgültig gelöschter Kontakt räumt seine Portal-Spuren -- Sitzungen und
    // offene Token sofort weg, das Prüfprotokoll wird PSEUDONYMISIERT (Kontakt-Kennung → fester
    // Marker), nicht gelöscht: das Protokoll soll weiterhin zeigen, DASS etwas geschah, nur nicht
    // mehr WER es war.
    router.post("/:id/purge", (req, res) => {
      const contactId = String(req.params.id || "");
      if (!contactId) return res.status(404).end();
      sessions.destroyAllForContact(db, contactId);
      // Review 2026-09-24, Befund 9: DSGVO-Purge räumt jetzt vollständig auf, nicht nur die
      // Sitzungen -- Anmelde-Token werden GELÖSCHT (nicht nur als verbraucht markiert, ein
      // gelöschter Kontakt soll keine Zeile mehr hinterlassen) und die Mengenbremsen-Zähler dieses
      // Kontakts (neue Tickets/Antworten, siehe app.post("/api/tickets"|"/api/tickets/:ref/replies"))
      // fallen ebenfalls weg -- sonst bliebe ein personenbezogener Bucket-Schlüssel
      // (portal-ticket:<contactId>/portal-reply:<contactId>) stehen, bis er nach 2 Tagen (§6.4)
      // regulär verfällt.
      db.prepare("DELETE FROM login_tokens WHERE contact_id = ?").run(contactId);
      // P9 portal-eins: dazu der Download-Zähler je Kontakt (Bereich „Dateien“).
      db.prepare("DELETE FROM rate_events WHERE bucket IN (?, ?, ?)").run(`portal-ticket:${contactId}`, `portal-reply:${contactId}`, `portal-download:${contactId}`);
      db.prepare("UPDATE audit SET contact_id = 'geloescht' WHERE contact_id = ?").run(contactId);
      res.json({ ok: true });
    });

    router.use((req, res) => res.status(404).end());
    app.use("/api/internal/contacts", router);
  }

  // Zentrales Protokoll (P12): settings holt das Portal-Prüfprotokoll ab. Eigene Allowlist
  // (nur settings) — ein Token von settings öffnet nicht die Verwaltungspfade (Einladen/Sitzungen
  // beenden/Purge). Vor dem INTERNAL_SECRET-Gate, aus demselben Grund
  // wie der Verwaltungsrouter darüber. Dienst-Token mit Absender nur settings
  // (lib/service-auth.js).
  function auditAuthOk(req, allow = ["settings"]) {
    return serviceAuth.authenticateService(req, { app: "portal", allow }).ok;
  }
  app.get("/api/internal/audit-export", createAuditExport({ app: "portal", auth: auditAuthOk, sources: auditSources(db) }));

  // --- Bauregel 13: Internal-Auth-Middleware als ERSTE Middleware jeder App -----------------------
  // Ohne eigene Anmeldung (kein Authentik) prüft nur dieses gemeinsame Geheimnis, dass die Anfrage
  // tatsächlich über Caddy kam und nicht direkt gegen den Container im Docker-Netz.
  // App-Sperre (Caddy → portal): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
  const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
  app.use(appLock(INTERNAL_SECRET));

  // Nur den unmittelbaren Hop (Caddy) als Absender einer weitergereichten Adresse vertrauen (Spec
  // §2.3: "IP ist die von Caddy gesetzte Client-Adresse") -- kein Client kann sich über
  // X-Forwarded-For selbst eine andere IP zuschreiben.
  app.set("trust proxy", 1);

  // --- Sicherheitsheader (Spec §6.1) -- streng, keine Authentik-Formulare, kein fremder Host ------
  app.use((req, res, next) => {
    res.set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
    res.set("X-Frame-Options", "DENY");
    res.set("Referrer-Policy", "no-referrer");
    res.set("Cross-Origin-Opener-Policy", "same-origin");
    res.set("Cross-Origin-Resource-Policy", "same-origin");
    res.set("Cross-Origin-Embedder-Policy", "require-corp");
    res.set("X-Content-Type-Options", "nosniff");
    // ZAP-Baseline (Re-Audit R2, R-P1): keine Browser-Funktionen, die das Portal nicht braucht.
    res.set("Permissions-Policy", "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=(), interest-cohort=()");
    if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
    next();
  });
  // ZAP-Baseline: kein „X-Powered-By: Express".
  app.disable("x-powered-by");

  // Kein Suchmaschinen-Index für das Kundenportal (ZAP fand robots.txt nur als 404).
  app.get("/robots.txt", (req, res) => {
    res.set("Cache-Control", "public, max-age=86400");
    res.type("text/plain; charset=utf-8").send("User-agent: *\nDisallow: /\n");
  });

  // „Datei an uns senden“ (P9) reicht den Rumpf ungelesen an share weiter: dort darf der JSON-Parser
  // nie laufen -- eine .json-Datei kommt als application/json und wäre danach leer (Review Welle B).
  const jsonBody = express.json({ limit: "8kb" });
  app.use((req, res, next) => (req.path === "/api/dateien/senden" ? next() : jsonBody(req, res, next)));

  // --- CSRF: Origin-Prüfung für JEDE schreibende Anfrage (Spec §2.4) ------------------------------
  app.use((req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
    if (crossSite(req)) return res.status(403).json({ error: "Anfrage von fremder Seite abgelehnt." });
    next();
  });

  // ================================================================================================
  // Anmeldung (Spec §2.1-§2.3)
  // ================================================================================================

  const redeemLimiter = (req, res, next) => {
    if (!RL.allow(db, `token-redeem:${req.ip}`, [{ windowMs: 15 * 60 * 1000, limit: 20 }])) {
      return res.status(429).json({ error: "Zu viele Versuche. Bitte in ein paar Minuten erneut versuchen." });
    }
    next();
  };

  // Review 2026-09-24, Befund 3: kein Versand mehr über settings' allgemeinen Benachrichtigungsweg
  // (der bräuchte wieder einen breiteren Zugang zu settings). Ein Protokolleintrag ohne
  // Personenbezug reicht für diesen seltenen Fall -- wer den Stack betreibt, sieht ihn im Log oder
  // richtet sich bei Bedarf eine eigene Log-Warnung dafür ein.
  function notifyMailLimit() {
    console.warn("portal: Mail-Schutzschalter ausgelöst -- die letzte Stunde hat die Grenze für Anmeldemails (200) erreicht.");
    return Promise.resolve();
  }

  // Bugfix 2026-09-24: Datenschutz-Link im Fuss -- derselbe enge, lesende Weg wie das
  // Firmenlogo (Dienst-Token von portal, settings/server.js). Oeffentlich
  // (kein requireSession), damit der Link auch vor der Anmeldung erscheint. Kein Zwischen-
  // speicher -- die Antwort ist ein einzelnes, winziges JSON-Feld, settings bleibt die einzige
  // Quelle der Wahrheit; bei jeder Stoerung bleibt der Link einfach weg, nie ein Absturz.
  const SETTINGS_URL = String(process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, "");
  // Review-Befund R1 (Audit TK-02): der Fuss zeigt Firmenname, Telefon, Impressum und Datenschutz aus den
  // Firmendaten. settings liefert dafuer NUR diese vier Felder (/api/internal/company/portal-public);
  // aeltere settings-Staende kennen den Pfad noch nicht: deren Gate lehnt ihn mangels Eintrag in
  // lib/internal-callers.js mit 403 ab (404 nur der Vollstaendigkeit halber) -- dann gilt der alte,
  // noch engere Pfad /privacy-url und die uebrigen Felder bleiben leer. Jedes Feld ist einzeln
  // validiert. Zu lange Nummern und Adressen werden verworfen, nie abgeschnitten (sonst falscher
  // Link/Nummer); nur der Name wird gekuerzt, er ist reine Anzeige.
  const PUBLIC_MAX = 300;
  const EMPTY_PUBLIC = { name: null, phone: null, imprintUrl: null, privacyUrl: null };
  function httpUrl(v) {
    const url = typeof v === "string" ? v.trim() : "";
    return url.length <= PUBLIC_MAX && /^https?:\/\//i.test(url) ? url : null;
  }
  // truncate=false: zu lange Werte verwerfen statt kuerzen (Telefon: sonst tel:-Link auf eine
  // falsche Nummer).
  function plainText(v, max, re, truncate = true) {
    let s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
    if (s.length > max) {
      if (!truncate) return null;
      s = s.slice(0, max);
    }
    return s && (!re || re.test(s)) ? s : null;
  }
  async function settingsGet(pathname) {
    try {
      const res = await serviceAuth.serviceFetch("settings", `${SETTINGS_URL}${pathname}`, {
        headers: {},
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return { status: res.status, data: null };
      return { status: res.status, data: await res.json().catch(() => null) };
    } catch {
      return { status: 0, data: null }; // settings nicht erreichbar -- die Angaben bleiben einfach weg.
    }
  }
  async function fetchPublicCompany() {
    if (!serviceAuth.canCall("settings")) return { ...EMPTY_PUBLIC };
    const full = await settingsGet("/api/internal/company/portal-public");
    if (full.data && typeof full.data === "object") {
      const d = full.data;
      return {
        name: plainText(d.name, 120),
        // Nur Ziffern und uebliche Trennzeichen: das Feld wird als tel:-Link ausgegeben. Gleiche
        // Grenze wie settings (60 Zeichen), auch mit Vorwahl in Klammern wie "(0731) 12345".
        phone: plainText(d.phone, 60, /^\+?[0-9(][0-9 ()\/.\-]*$/, false),
        imprintUrl: httpUrl(d.imprintUrl),
        privacyUrl: httpUrl(d.privacyUrl),
      };
    }
    if (full.status !== 404 && full.status !== 403) return { ...EMPTY_PUBLIC };
    const legacy = await settingsGet("/api/internal/company/privacy-url");
    return { ...EMPTY_PUBLIC, privacyUrl: httpUrl(legacy.data && legacy.data.url) };
  }
  // Tiefe-Audit A4 (portal, Befund 7): ohne Sitzung erreichbar -- deshalb 60 s zwischengespeichert
  // und je IP gebremst, damit sich settings darüber nicht unauthentifiziert anstoßen lässt.
  const PUBLIC_CONFIG_TTL_MS = 60 * 1000;
  const PUBLIC_CONFIG_LIMITS = [{ windowMs: 60 * 1000, limit: 30 }];
  let publicConfigCache = null; // { at, value }
  app.get("/api/public-config", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const now = Date.now();
    if (publicConfigCache && now - publicConfigCache.at < PUBLIC_CONFIG_TTL_MS) return res.json(publicConfigCache.value);
    if (!RL.allow(db, `public-config:${bucketIp(req.ip)}`, PUBLIC_CONFIG_LIMITS, now)) return res.status(429).json({ error: "Zu viele Anfragen. Bitte einen Moment warten." });
    const value = await fetchPublicCompany();
    publicConfigCache = { at: now, value };
    res.json(value);
  });
  // Für Tests: eine in settings geänderte URL sofort sehen statt nach bis zu 60 s.
  app.clearPublicConfigCache = () => { publicConfigCache = null; };

  // Laufende Hintergrund-Verarbeitungen von POST /api/login (siehe dort). Nur für Tests: statt
  // fester Wartezeiten warten sie hierauf, bis Kandidatensuche und Mailversand wirklich durch sind
  // (Härtung 2026-09-26: feste Sleeps machten die Login-Tests unter CI-Last flaky).
  const pendingLogins = new Set();
  app.whenLoginsSettled = async () => {
    while (pendingLogins.size) await Promise.all([...pendingLogins]);
  };

  // Sicherheitskontakt nach RFC 9116 — ohne Sitzung, vor allem anderen erreichbar.
  app.get(["/.well-known/security.txt", "/security.txt"], (req, res) => {
    const contact = /^(mailto:|https:\/\/)/i.test(SECURITY_CONTACT) ? SECURITY_CONTACT : `mailto:security@${DOMAIN}`;
    // Ablauf: 180 Tage ab jetzt, auf den Monatsanfang gerundet (stabil über viele Anfragen).
    const d = new Date();
    const expires = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 6, 1)).toISOString();
    res.set("Cache-Control", "public, max-age=86400");
    res.type("text/plain; charset=utf-8").send([
      `Contact: ${contact}`,
      `Expires: ${expires}`,
      "Preferred-Languages: de, en",
      `Canonical: ${PUBLIC_BASE_URL}/.well-known/security.txt`,
      "",
    ].join("\n"));
  });

  app.post("/api/login", (req, res) => {
    const email = normalizeEmail((req.body || {}).email);
    // Browserbindung (R-P1): jeder Anmeldewunsch bekommt — unabhängig davon, ob die Adresse
    // bekannt ist (keine Auskunft über Adressen) — eine Nonce im Cookie; der Link gilt nur hier.
    // Ein vorhandenes gültiges Cookie wird weiterverwendet (zwei Links aus demselben Browser).
    const nonce = loginNonceOf(req) || randomToken();
    res.append("Set-Cookie", `${LOGIN_NONCE_COOKIE}=${nonce}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(loginFlow.TOKEN_TTL_MS / 1000)}`);
    const browserHash = sha256Hex(nonce);
    // Immer dieselbe Antwort, sofort -- die eigentliche Arbeit läuft NACH dem Response, damit
    // bekannte und unbekannte Adressen keinen messbaren Laufzeitunterschied ergeben (Spec §2.1).
    res.status(202).json({ ok: true, message: "Wenn die Adresse bei uns hinterlegt ist, kommt in wenigen Minuten eine E-Mail mit einem Anmeldelink." });
    if (!email || email.length > EMAIL_MAX) return;
    const ip = req.ip;
    const job = new Promise((resolve) => setImmediate(resolve))
      .then(() => loginFlow.requestLogin(db, { email, ip, publicBaseUrl: PUBLIC_BASE_URL, notifyFn: notifyMailLimit, browserHash }))
      .catch((err) => console.error("portal: Login-Verarbeitung fehlgeschlagen:", err && err.message))
      .finally(() => pendingLogins.delete(job));
    pendingLogins.add(job);
  });

  app.post("/api/session/preview", redeemLimiter, async (req, res) => {
    const token = (req.body || {}).token;
    const result = await redeem.preview(db, typeof token === "string" ? token : "", Date.now(), { browserNonce: loginNonceOf(req) });
    if (!result.ok) {
      if (result.otherBrowser) return res.status(401).json({ error: OTHER_BROWSER_MESSAGE, code: "anderer-browser" });
      if (result.unavailable) return res.status(503).json({ error: "Der Kundenstamm ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen." });
      return res.status(401).json({ error: "Der Link ist abgelaufen oder wurde schon benutzt." });
    }
    res.json({ ok: true, name: result.name, customerName: result.customerName });
  });

  app.post("/api/session", redeemLimiter, async (req, res) => {
    const token = (req.body || {}).token;
    const result = await redeem.consume(db, typeof token === "string" ? token : "", Date.now(), { browserNonce: loginNonceOf(req) });
    if (!result.ok) {
      if (result.otherBrowser) return res.status(401).json({ error: OTHER_BROWSER_MESSAGE, code: "anderer-browser" });
      if (result.unavailable) return res.status(503).json({ error: "Der Kundenstamm ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen." });
      return res.status(401).json({ error: "Der Link ist abgelaufen oder wurde schon benutzt." });
    }
    startSession(req, res, result);
  });

  function startSession(req, res, result, via = null) {
    const previousCookie = readCookie(req);
    const { cookie, csrfToken } = sessions.createSession(db, {
      contactId: result.contactId,
      customerId: result.customerId,
      emailHash: result.emailHash,
      previousCookie,
    });
    setCookie(res, cookie, sessions.ABSOLUTE_MS);
    // Die Nonce hat ihren Zweck erfüllt.
    res.append("Set-Cookie", `${LOGIN_NONCE_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    audit.record(db, { contactId: result.contactId, customerId: result.customerId, kind: "login", ip: req.ip, detail: via });
    portalEvents.login({ customerId: result.customerId, contactId: result.contactId, name: result.name, via });
    res.json({ ok: true, csrfToken, name: result.name, customerName: result.customerName });
  }

  // Code statt Link (Nahtstellen R3, S2-Audit Bug 6): wer den Link auf einem anderen Gerät geöffnet
  // hat, gibt hier — im Browser, in dem er die Anmeldung angefordert hat — den 6-stelligen Code aus
  // derselben Mail ein. Bindung und Einmaligkeit wie beim Link (lib/redeem.js consumeByCode). Je
  // Browser 5 Versuche in 15 Minuten, danach verfallen seine offenen Links/Codes; je Adresse 20.
  const CODE_LIMITS_BROWSER = [{ windowMs: 15 * 60 * 1000, limit: 5 }];
  const CODE_LIMITS_IP = [{ windowMs: 15 * 60 * 1000, limit: 20 }];
  const CODE_LIMITS_EMAIL = [{ windowMs: 24 * 60 * 60 * 1000, limit: 10 }];
  const CODE_WRONG_MESSAGE = "Der Code stimmt nicht oder ist abgelaufen. Bitte prüfen Sie die Ziffern oder fordern Sie einen neuen Link an.";
  app.post("/api/session/code", async (req, res) => {
    const nonce = loginNonceOf(req);
    if (!nonce) return res.status(401).json({ error: CODE_OTHER_BROWSER_MESSAGE, code: "anderer-browser" });
    const now = Date.now();
    if (!RL.allow(db, `login-code-ip:${bucketIp(req.ip)}`, CODE_LIMITS_IP, now)) {
      return res.status(429).json({ error: "Zu viele Versuche. Bitte in ein paar Minuten erneut versuchen." });
    }
    if (!RL.allow(db, `login-code:${sha256Hex(nonce)}`, CODE_LIMITS_BROWSER, now)) {
      redeem.burnCodes(db, nonce, now);
      return res.status(429).json({ error: "Zu viele falsche Codes. Bitte fordern Sie einen neuen Anmeldelink an." });
    }
    const code = redeem.normalizeCode((req.body || {}).code);
    if (!code) return res.status(400).json({ error: "Bitte den 6-stelligen Code aus der E-Mail eingeben." });
    // Adressen, um die es in diesem Browser geht — vor dem Einlösen gelesen (danach ist der Token verbraucht).
    const emailHashes = redeem.openEmailHashes(db, nonce, now);
    const result = await redeem.consumeByCode(db, code, now, { browserNonce: nonce });
    if (!result.ok) {
      // Fehlversuch zusätzlich je Adresse zählen (höchstens 10 am Tag, über alle Browser hinweg):
      // wer mit wechselnden Nonces immer neue Links für dieselbe Adresse anfordert und rät, verbrennt
      // danach alle offenen Links dieser Adresse.
      if (!result.unavailable) {
        let burned = false;
        for (const eh of emailHashes) {
          if (!RL.allow(db, `login-code-email:${eh}`, CODE_LIMITS_EMAIL, now)) {
            redeem.burnEmail(db, eh, now);
            burned = true;
          }
        }
        // Audit E10 (2026-12-02): verbrannt wird weiterhin, die Antwort ist aber dieselbe wie bei
        // einem falschen Code — ein 429 nur für bekannte Adressen verriet, ob es sie im Portal gibt.
        if (burned) return res.status(401).json({ error: CODE_WRONG_MESSAGE });
      }
      if (result.unavailable) return res.status(503).json({ error: "Der Kundenstamm ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen." });
      return res.status(401).json({ error: CODE_WRONG_MESSAGE });
    }
    startSession(req, res, result, "code");
  });

  // ================================================================================================
  // Sitzung (Spec §2.4)
  // ================================================================================================

  async function requireSession(req, res, next) {
    const cookie = readCookie(req);
    const row = cookie ? sessions.findByCookie(db, cookie) : null;
    if (!row) return res.status(401).json({ error: "Bitte erneut anmelden." });
    const live = await customersClient.liveContact(row.contact_id);
    if (!live.ok) {
      if (live.reason === "nicht-gefunden") {
        sessions.destroyByCookie(db, cookie);
        clearCookie(res);
        return res.status(401).json({ error: "Der Zugang wurde entzogen. Bitte erneut anmelden." });
      }
      // Kundenstamm nicht erreichbar: 503, NIE durchwinken (Spec §2.4).
      return res.status(503).json({ error: "Der Kundenstamm ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen." });
    }
    const contact = live.contact;
    if (contact.customerId !== row.customer_id || contact.emailHash !== row.email_hash) {
      sessions.destroyByCookie(db, cookie);
      clearCookie(res);
      return res.status(401).json({ error: "Der Zugang wurde entzogen. Bitte erneut anmelden." });
    }
    sessions.touch(db, row.id);
    req.portalSession = row;
    req.portalCookie = cookie;
    req.portalContact = contact;
    next();
  }

  function requireCsrf(req, res, next) {
    const header = req.header("X-Portal-CSRF");
    if (!timingSafeEq(header, req.portalSession.csrf_token)) return res.status(403).json({ error: "Ungültige Anfrage. Bitte die Seite neu laden." });
    next();
  }

  // P9 portal-eins: freigeschaltete Bereiche (Status, Dateien) aus dem Live-Check -- nur für die
  // Navigation; die Ziel-Apps prüfen den Bereich selbst im signierten Kontext.
  const KNOWN_SECTIONS = ["status", "files", "devices"];
  function sectionsOf(contact) {
    const list = contact && Array.isArray(contact.sections) ? contact.sections : [];
    return list.filter((s, i) => KNOWN_SECTIONS.includes(s) && list.indexOf(s) === i);
  }
  // Bereich aus: 404 wie ein unbekannter Pfad, ohne Aufruf der Ziel-App.
  function requireSection(name) {
    return (req, res, next) => {
      if (!sectionsOf(req.portalContact).includes(name)) return res.status(404).json({ error: "Nicht gefunden" });
      next();
    };
  }

  app.get("/api/me", requireSession, (req, res) => {
    res.json({
      name: req.portalContact.name,
      customerName: (req.portalContact.customer && req.portalContact.customer.name) || "",
      access: req.portalContact.access,
      sections: sectionsOf(req.portalContact),
      csrfToken: req.portalSession.csrf_token,
      brandName: BRAND_NAME,
    });
  });

  app.post("/api/logout", requireSession, requireCsrf, (req, res) => {
    sessions.destroyByCookie(db, req.portalCookie);
    clearCookie(res);
    audit.record(db, { contactId: req.portalSession.contact_id, customerId: req.portalSession.customer_id, kind: "logout", ip: req.ip });
    res.json({ ok: true });
  });

  app.post("/api/logout-all", requireSession, requireCsrf, (req, res) => {
    sessions.destroyAllForContact(db, req.portalSession.contact_id);
    clearCookie(res);
    audit.record(db, { contactId: req.portalSession.contact_id, customerId: req.portalSession.customer_id, kind: "logout_all", ip: req.ip });
    res.json({ ok: true });
  });

  // ================================================================================================
  // Tickets -- NUR LESEN (Schritt 2). Anlegen/Antworten ist Schritt 3.
  // ================================================================================================

  // Review 2026-09-24, Befund 2: kein Klartext-Kontext mehr, der 1:1 an tickets weitergereicht wird
  // (den hätte ein kompromittiertes Portal frei erfinden können). requireSession() hat den
  // Live-Check bei customers gerade erst gemacht -- dabei stellt customers eine kurzlebige,
  // HMAC-signierte Bestätigung aus (`req.portalContact.context`, PORTAL_CONTEXT_SECRET, das nur
  // customers und tickets kennen). Das Portal reicht sie nur unverändert durch.
  function ctxOf(req) {
    return { context: req.portalContact.context };
  }

  app.get("/api/tickets", requireSession, async (req, res) => {
    const r = await ticketsClient.ticketsList(ctxOf(req), {
      state: req.query.state, page: req.query.page, number: req.query.number,
      q: req.query.q, status: req.query.status, mine: req.query.mine, sort: req.query.sort,
    });
    // Ein 404 von tickets heißt hier "unser eigener Kontext passt nicht" (nicht "keine Tickets" --
    // die Liste liefert dafür ein leeres Array mit 200) -- also ein echter Fehler, nie stillschweigend
    // als leere Liste zeigen.
    if (!r.ok) return res.status(503).json({ error: "Vorgänge sind gerade nicht erreichbar." });
    res.json(r.data);
  });

  app.get("/api/tickets/:ref", requireSession, async (req, res) => {
    const r = await ticketsClient.ticketDetail(ctxOf(req), req.params.ref);
    if (!r.ok) return res.status(r.status === 404 ? 404 : 503).json({ error: r.status === 404 ? "Diesen Vorgang gibt es nicht (mehr)." : "Vorgänge sind gerade nicht erreichbar." });
    audit.record(db, { contactId: req.portalSession.contact_id, customerId: req.portalSession.customer_id, kind: "ticket_view", ip: req.ip });
    res.json(r.data);
  });

  app.get("/api/attachments/:ref", requireSession, async (req, res) => {
    const r = await ticketsClient.attachmentStream(ctxOf(req), req.params.ref);
    if (!r.ok) return res.status(r.status === 404 ? 404 : 503).json({ error: r.status === 404 ? "Diese Datei gibt es nicht (mehr)." : "Datei ist gerade nicht erreichbar." });
    audit.record(db, { contactId: req.portalSession.contact_id, customerId: req.portalSession.customer_id, kind: "attachment_download", ip: req.ip });
    res.set("Content-Type", r.response.headers.get("content-type") || "application/octet-stream");
    res.set("Content-Disposition", r.response.headers.get("content-disposition") || "attachment");
    res.set("X-Content-Type-Options", "nosniff");
    const length = r.response.headers.get("content-length");
    if (length) res.set("Content-Length", length);
    // Tiefe-Audit A4 (portal, Befund 8): durchreichen statt bis zu 10 MB je Download im Speicher
    // zu puffern.
    if (!r.response.body) return res.end();
    Readable.fromWeb(r.response.body).on("error", () => res.destroy()).pipe(res);
  });

  // ================================================================================================
  // Tickets -- SCHREIBEN (Schritt 3): neues Ticket, Antwort, Anhänge. Dieselben Grenzen wie in
  // tickets/lib/attachments.js -- KEIN gemeinsames Modul zwischen den Containern, bei einer
  // Änderung dort müssen diese Zahlen hier mitgezogen werden (tickets prüft ohnehin noch einmal
  // selbst, das hier ist nur eine frühe, freundliche Fehlermeldung plus der Mengenbremsen-Schutz).
  // ================================================================================================
  const MAX_FILE_BYTES = 10 * 1024 * 1024;
  const MAX_FILES_PER_REQUEST = 5;
  const UPLOAD_BYTES_PER_DAY = 50 * 1024 * 1024;
  // Review 2026-09-24, Befund 1 (Speicher-DoS über Uploads): multer puffert im Arbeitsspeicher
  // (memoryStorage) -- ohne Grenzen an Feldern/Feldgröße/Teilen könnte eine Anfrage mit sehr vielen
  // kleinen Formularfeldern oder Multipart-„parts" den Prozess unabhängig von der Dateigröße
  // aufblähen. `fields`/`fieldSize`/`parts` zusätzlich zu den bestehenden `fileSize`/`files`.
  const MULTER_LIMITS = { fileSize: MAX_FILE_BYTES, files: MAX_FILES_PER_REQUEST, fields: 10, fieldSize: 64 * 1024, parts: 15 };
  // Grobe Obergrenze für die GESAMTE Anfrage (Dateien + Feld-Overhead + Multipart-Rahmen), gegen
  // die der Content-Length-Header VOR dem Parsen geprüft wird (checkUploadBudget unten) -- knapp
  // unter der Caddy-Grenze `request_body { max_size 55MB }` (caddy/Caddyfile), damit ein
  // offensichtlich zu großer Rumpf gar nicht erst von multer gelesen wird.
  const UPLOAD_REQUEST_BUDGET_BYTES = MAX_FILES_PER_REQUEST * MAX_FILE_BYTES + 512 * 1024;

  // Review 2026-09-24, Befund 1: der Content-Length-Header wird geprüft, BEVOR multer die Anfrage
  // überhaupt liest -- fehlt er (z. B. Chunked Transfer-Encoding ohne Länge) oder überschreitet er
  // das Budget, gibt es sofort 413, ohne ein einziges Byte des Rumpfs in den Speicher zu lesen.
  function checkUploadBudget(req, res, next) {
    const len = Number(req.header("content-length"));
    if (!Number.isFinite(len) || len <= 0) return res.status(413).json({ error: "Anhang konnte nicht hochgeladen werden (fehlende Längenangabe)." });
    if (len > UPLOAD_REQUEST_BUDGET_BYTES) return res.status(413).json({ error: "Anhang konnte nicht hochgeladen werden (Anfrage zu groß)." });
    next();
  }

  // Review 2026-09-24, Befund 1: höchstens zwei gleichzeitige Uploads je Sitzung -- ein einzelner
  // Kontakt (oder ein gestohlenes Sitzungscookie) soll den Arbeitsspeicher nicht durch viele
  // parallele, langsam hochgeladene Anfragen aufblähen können. Rein im Prozessspeicher (kein
  // Neustart-Schutz nötig: nach einem Neustart laufen ohnehin keine Anfragen mehr).
  const uploadSlots = new Map();
  function limitConcurrentUploads(req, res, next) {
    const key = req.portalSession.contact_id;
    const n = uploadSlots.get(key) || 0;
    if (n >= 2) return res.status(429).json({ error: "Es läuft schon ein Upload für diese Sitzung. Bitte kurz warten und erneut versuchen." });
    uploadSlots.set(key, n + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const cur = uploadSlots.get(key) || 0;
      if (cur <= 1) uploadSlots.delete(key); else uploadSlots.set(key, cur - 1);
    };
    res.on("finish", release);
    res.on("close", release);
    next();
  }

  // defParamCharset: busboy dekodiert Feld-/Dateinamen sonst als Latin-1 (Befund 5) -- moderne
  // Browser senden sie als UTF-8. Ohne diese Option käme "Übersicht ä.txt" doppelt falsch kodiert
  // bei tickets an (Portal dekodiert falsch, reicht die Fehlkodierung weiter, tickets' eigener
  // Latin1→UTF-8-Rückfall kann eine bereits doppelt kodierte Zeichenfolge nicht mehr reparieren).
  const ticketUpload = multer({ storage: multer.memoryStorage(), limits: MULTER_LIMITS, defParamCharset: "utf8" });
  function uploadFiles(req, res, next) {
    ticketUpload.array("files", MAX_FILES_PER_REQUEST)(req, res, (err) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        const text =
          err.code === "LIMIT_FILE_SIZE" ? `Jede Datei darf höchstens ${Math.round(MAX_FILE_BYTES / (1024 * 1024))} MB groß sein.`
          : err.code === "LIMIT_FILE_COUNT" ? `Höchstens ${MAX_FILES_PER_REQUEST} Dateien je Anfrage.`
          : err.code === "LIMIT_FIELD_COUNT" || err.code === "LIMIT_FIELD_VALUE" || err.code === "LIMIT_PART_COUNT" ? "Die Anfrage enthält zu viele oder zu große Formularfelder."
          : "Anhang konnte nicht hochgeladen werden.";
        return res.status(400).json({ error: text });
      }
      return res.status(500).json({ error: "Anhang konnte nicht hochgeladen werden." });
    });
  }
  // Mengenbremsen §2.3 gegen den Upload-Anteil: je KUNDE (nicht je Kontakt), damit sich mehrere
  // Kontakte desselben Kunden das Tagesbudget teilen statt es zu vervielfachen.
  //
  // Tiefe-Audit A4 (portal, Befund 6): wie die Ticket-/Antwort-Kontingente erst NACH der Annahme
  // durch tickets buchen -- vorher verbrauchte ein abgelehnter Versuch (400, falsche Endung oder
  // falscher Inhalt) das Tagesbudget trotzdem. uploadBudgetOk() prüft nur, bookUpload() bucht.
  const UPLOAD_LIMITS = [{ windowMs: 24 * 60 * 60 * 1000, limit: UPLOAD_BYTES_PER_DAY }];
  const uploadBytes = (files) => files.reduce((sum, f) => sum + f.size, 0);
  function uploadBudgetOk(req, files) {
    const totalBytes = uploadBytes(files);
    if (totalBytes === 0) return true;
    return RL.peekAll(db, `portal-upload:${req.portalSession.customer_id}`, UPLOAD_LIMITS, Date.now(), totalBytes);
  }
  function bookUpload(req, files) {
    const totalBytes = uploadBytes(files);
    if (totalBytes > 0) RL.allow(db, `portal-upload:${req.portalSession.customer_id}`, UPLOAD_LIMITS, Date.now(), totalBytes);
  }

  app.get("/api/meta", requireSession, async (req, res) => {
    const r = await ticketsClient.ticketMeta(ctxOf(req));
    if (!r.ok) return res.status(503).json({ error: "Vorgänge sind gerade nicht erreichbar." });
    res.json(r.data);
  });

  // Review 2026-09-24, Befund 11: das Kontingent wird erst gebucht (RL.allow), wenn tickets die
  // Anfrage tatsächlich annimmt (2xx) -- vorher wurde JEDER Versuch gezählt, auch ein von tickets
  // abgelehnter (400, ungültige Eingabe). Wiederholte ungültige Eingaben hätten so das Kontingent
  // für echte neue Vorgänge/Antworten aufgebraucht, ohne dass auch nur einer entstanden wäre.
  // RL.peekAll() prüft VOR der Arbeit, ohne zu verbrauchen; gebucht wird erst nach bestätigtem
  // Erfolg -- ein abgelehnter Versuch (400/404/503) verbraucht dadurch nichts, kein Zurückbuchen
  // nötig.
  const TICKET_LIMITS = [{ windowMs: 60 * 60 * 1000, limit: 10 }, { windowMs: 24 * 60 * 60 * 1000, limit: 30 }];
  const REPLY_LIMITS = [{ windowMs: 60 * 60 * 1000, limit: 30 }];

  app.post("/api/tickets", requireSession, requireCsrf, checkUploadBudget, limitConcurrentUploads, uploadFiles, async (req, res) => {
    const files = req.files || [];
    const ticketBucket = `portal-ticket:${req.portalSession.contact_id}`;
    // Mengenbremsen §2.3: neue Tickets 10/Stunde, 30/Tag je KONTAKT.
    if (!RL.peekAll(db, ticketBucket, TICKET_LIMITS)) {
      return res.status(429).json({ error: "Zu viele neue Vorgänge in kurzer Zeit. Bitte später erneut versuchen." });
    }
    if (!uploadBudgetOk(req, files)) return res.status(413).json({ error: "Tagesgrenze für Uploads ist erreicht. Bitte morgen erneut versuchen." });
    const r = await ticketsClient.createTicket(ctxOf(req), { title: req.body.title, description: req.body.description, category: req.body.category, priority: req.body.priority }, files);
    if (!r.ok) {
      if (r.status === 400) return res.status(400).json((r.data && r.data.error) ? r.data : { error: "Bitte die Angaben prüfen." });
      return res.status(503).json({ error: "Vorgänge sind gerade nicht erreichbar." });
    }
    RL.allow(db, ticketBucket, TICKET_LIMITS);
    bookUpload(req, files);
    audit.record(db, { contactId: req.portalSession.contact_id, customerId: req.portalSession.customer_id, kind: "ticket_created", ip: req.ip });
    portalEvents.request({ customerId: req.portalSession.customer_id, contactId: req.portalSession.contact_id, ticketLabel: r.data && r.data.label });
    res.status(201).json(r.data);
  });

  app.post("/api/tickets/:ref/replies", requireSession, requireCsrf, checkUploadBudget, limitConcurrentUploads, uploadFiles, async (req, res) => {
    const files = req.files || [];
    const replyBucket = `portal-reply:${req.portalSession.contact_id}`;
    // Mengenbremsen §2.3: Antworten 30/Stunde je KONTAKT.
    if (!RL.peekAll(db, replyBucket, REPLY_LIMITS)) {
      return res.status(429).json({ error: "Zu viele Antworten in kurzer Zeit. Bitte später erneut versuchen." });
    }
    if (!uploadBudgetOk(req, files)) return res.status(413).json({ error: "Tagesgrenze für Uploads ist erreicht. Bitte morgen erneut versuchen." });
    const r = await ticketsClient.postReply(ctxOf(req), req.params.ref, { body: req.body.body }, files);
    if (!r.ok) {
      if (r.status === 400) return res.status(400).json((r.data && r.data.error) ? r.data : { error: "Bitte die Angaben prüfen." });
      if (r.status === 404) return res.status(404).json({ error: "Diesen Vorgang gibt es nicht (mehr)." });
      return res.status(503).json({ error: "Vorgänge sind gerade nicht erreichbar." });
    }
    RL.allow(db, replyBucket, REPLY_LIMITS);
    // Legt tickets für die Antwort einen Folgevorgang an, zählt der auch als neuer Vorgang
    // (Kontingent "neue Vorgänge", Opus-Review portal-rechte).
    if (r.data && r.data.followUp) RL.allow(db, `portal-ticket:${req.portalSession.contact_id}`, TICKET_LIMITS);
    bookUpload(req, files);
    audit.record(db, { contactId: req.portalSession.contact_id, customerId: req.portalSession.customer_id, kind: "ticket_reply", ip: req.ip });
    res.status(201).json(r.data);
  });

  // ================================================================================================
  // Tiefe-Runde portal-inhalte: „Problem gelöst“ bestätigen / selbst schließen, Zufriedenheit
  // (tickets), freigegebene Inhalte (know, emergency, runbooks, tickets-Monatsberichte) und
  // „Mein Profil“ (customers). Das Portal entscheidet über KEINE Sichtbarkeit -- es reicht den
  // signierten Kontext durch, jede Ziel-App filtert selbst in SQL (Kunde, Freigabe, Zugangsumfang).
  // ================================================================================================
  const ACTION_LIMITS = [{ windowMs: 60 * 60 * 1000, limit: 30 }];
  function actionAllowed(req) {
    return RL.allow(db, `portal-action:${req.portalSession.contact_id}`, ACTION_LIMITS);
  }
  function auditOf(req, kind) {
    audit.record(db, { contactId: req.portalSession.contact_id, customerId: req.portalSession.customer_id, kind, ip: req.ip });
  }
  const UNAVAILABLE = { error: "Dieser Bereich ist gerade nicht erreichbar. Bitte später erneut versuchen." };
  const NOT_FOUND = { error: "Diesen Inhalt gibt es nicht (mehr) oder er ist nicht freigegeben." };

  // Download weiterreichen (PDF, Anhang): immer als Anhang, nie inline, Länge und Name aus der
  // Ziel-App; kein Puffern im Speicher. 410 (abgelaufen, P9 share) gilt wie 404.
  function pipeDownload(req, res, r, kind = "document_download") {
    const gone = r.status === 404 || r.status === 410;
    if (!r.ok) return res.status(gone ? 404 : 503).json(gone ? NOT_FOUND : UNAVAILABLE);
    auditOf(req, kind);
    res.set("Content-Type", r.response.headers.get("content-type") || "application/octet-stream");
    const disposition = r.response.headers.get("content-disposition") || "attachment";
    res.set("Content-Disposition", disposition.replace(/^inline/i, "attachment"));
    res.set("X-Content-Type-Options", "nosniff");
    const length = r.response.headers.get("content-length");
    if (length) res.set("Content-Length", length);
    if (!r.response.body) return res.end();
    Readable.fromWeb(r.response.body).on("error", () => res.destroy()).pipe(res);
  }
  function sendJson(res, r) {
    if (!r.ok) return res.status(r.status === 404 ? 404 : 503).json(r.status === 404 ? NOT_FOUND : UNAVAILABLE);
    res.json(r.data);
  }
  // Nur Ziffern als Kennung der know-Einträge/-Anhänge, opake Kennungen (base64url) für Berichte
  // und Nachweise -- alles andere erreicht die Ziel-App gar nicht erst.
  const numericId = (v) => (/^[1-9]\d{0,9}$/.test(String(v || "")) ? String(v) : null);
  const opaqueRef = (v) => (/^[A-Za-z0-9_-]{8,100}$/.test(String(v || "")) ? String(v) : null);
  const slugOf = (v) => (/^[a-z0-9-]{1,80}$/.test(String(v || "")) ? String(v) : null);

  app.post("/api/tickets/:ref/resolution", requireSession, requireCsrf, async (req, res) => {
    if (!actionAllowed(req)) return res.status(429).json({ error: "Zu viele Aktionen in kurzer Zeit. Bitte später erneut versuchen." });
    const action = (req.body || {}).action;
    if (action !== "bestaetigen" && action !== "schliessen") return res.status(400).json({ error: "Unbekannte Aktion." });
    const reason = typeof (req.body || {}).reason === "string" ? req.body.reason : "";
    const r = await ticketsClient.resolution(ctxOf(req), req.params.ref, { action, reason });
    if (!r.ok) {
      if (r.status === 400 || r.status === 409) return res.status(r.status).json((r.data && r.data.error) ? { error: r.data.error } : { error: "Bitte die Angaben prüfen." });
      if (r.status === 404) return res.status(404).json({ error: "Diesen Vorgang gibt es nicht (mehr)." });
      return res.status(503).json({ error: "Vorgänge sind gerade nicht erreichbar." });
    }
    auditOf(req, action === "bestaetigen" ? "ticket_confirmed" : "ticket_closed");
    res.json(r.data);
  });

  // P16 csat: Kommentar zur Bewertung höchstens 500 Zeichen -- dieselbe Grenze wie public/rating.js und
  // tickets (lib/csat.js COMMENT_MAX). Hier wird zuerst geprüft, damit zu langer Text gar nicht erst an
  // tickets geht und keinen Aktionszähler verbraucht.
  const RATING_COMMENT_MAX = 500;
  app.post("/api/tickets/:ref/rating", requireSession, requireCsrf, async (req, res) => {
    const body = req.body || {};
    const comment = typeof body.comment === "string" ? body.comment : "";
    if (comment.trim().length > RATING_COMMENT_MAX) return res.status(400).json({ error: `Bitte fassen Sie Ihren Kommentar auf höchstens ${RATING_COMMENT_MAX} Zeichen zusammen.` });
    if (!actionAllowed(req)) return res.status(429).json({ error: "Zu viele Aktionen in kurzer Zeit. Bitte später erneut versuchen." });
    const r = await ticketsClient.rating(ctxOf(req), req.params.ref, { score: body.score, comment });
    if (!r.ok) {
      if (r.status === 400 || r.status === 409) return res.status(r.status).json((r.data && r.data.error) ? { error: r.data.error } : { error: "Bitte die Angaben prüfen." });
      if (r.status === 404) return res.status(404).json({ error: "Diesen Vorgang gibt es nicht (mehr)." });
      return res.status(503).json({ error: "Vorgänge sind gerade nicht erreichbar." });
    }
    auditOf(req, "ticket_rated");
    res.status(201).json(r.data);
  });

  // --- Anleitungen (know) ---------------------------------------------------------------------------
  app.get("/api/anleitungen", requireSession, async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 100);
    const [entries, chapters] = await Promise.all([
      content.getJson("know", ctxOf(req), `/entries${q ? `?q=${encodeURIComponent(q)}` : ""}`),
      content.getJson("know", ctxOf(req), "/handbuch"),
    ]);
    if (!entries.ok && !chapters.ok) return res.status(503).json(UNAVAILABLE);
    const needle = q.toLowerCase();
    const allChapters = chapters.ok ? chapters.data.chapters || [] : [];
    res.json({
      entries: entries.ok ? entries.data.entries || [] : [],
      chapters: needle ? allChapters.filter((c) => `${c.title} ${c.summary}`.toLowerCase().includes(needle)) : allChapters,
      partial: !entries.ok || !chapters.ok,
    });
  });
  app.get("/api/anleitungen/:id", requireSession, async (req, res) => {
    const id = numericId(req.params.id);
    if (!id) return res.status(404).json(NOT_FOUND);
    sendJson(res, await content.getJson("know", ctxOf(req), `/entries/${id}`));
  });
  app.get("/api/anleitungen/:id/pdf", requireSession, async (req, res) => {
    const id = numericId(req.params.id);
    if (!id) return res.status(404).json(NOT_FOUND);
    pipeDownload(req, res, await content.stream("know", ctxOf(req), `/entries/${id}/pdf`));
  });
  app.get("/api/anleitungen-anhang/:id", requireSession, async (req, res) => {
    const id = numericId(req.params.id);
    if (!id) return res.status(404).json(NOT_FOUND);
    pipeDownload(req, res, await content.stream("know", ctxOf(req), `/attachments/${id}`));
  });
  app.get("/api/handbuch/:slug", requireSession, async (req, res) => {
    const slug = slugOf(req.params.slug);
    if (!slug) return res.status(404).json(NOT_FOUND);
    sendJson(res, await content.getJson("know", ctxOf(req), `/handbuch/${slug}`));
  });

  // --- IT-Notfall (emergency) -- nur für Zugang „alle Tickets“, das prüft emergency selbst -----------
  app.get("/api/notfall", requireSession, async (req, res) => {
    sendJson(res, await content.getJson("emergency", ctxOf(req), "/notfall"));
  });
  app.get("/api/notfall/handbuch.pdf", requireSession, async (req, res) => {
    pipeDownload(req, res, await content.stream("emergency", ctxOf(req), "/notfall/handbuch.pdf"));
  });

  // --- Berichte & Nachweise (tickets-Monatsberichte, runbooks-Wartungsnachweise) -------------------
  app.get("/api/berichte", requireSession, async (req, res) => {
    const [reports, nachweise] = await Promise.all([
      content.getJson("tickets", ctxOf(req), "/reports"),
      content.getJson("runbooks", ctxOf(req), "/wartung"),
    ]);
    if (!reports.ok && !nachweise.ok) return res.status(503).json(UNAVAILABLE);
    res.json({
      reports: reports.ok ? reports.data.reports || [] : [],
      nachweise: nachweise.ok ? nachweise.data.nachweise || [] : [],
      partial: !reports.ok || !nachweise.ok,
    });
  });
  app.get("/api/berichte/monat/:ref", requireSession, async (req, res) => {
    const ref = opaqueRef(req.params.ref);
    if (!ref) return res.status(404).json(NOT_FOUND);
    pipeDownload(req, res, await content.stream("tickets", ctxOf(req), `/reports/${ref}`));
  });
  app.get("/api/wartung/:ref", requireSession, async (req, res) => {
    const ref = opaqueRef(req.params.ref);
    if (!ref) return res.status(404).json(NOT_FOUND);
    sendJson(res, await content.getJson("runbooks", ctxOf(req), `/wartung/${ref}`));
  });
  app.get("/api/wartung/:ref/pdf", requireSession, async (req, res) => {
    const ref = opaqueRef(req.params.ref);
    if (!ref) return res.status(404).json(NOT_FOUND);
    pipeDownload(req, res, await content.stream("runbooks", ctxOf(req), `/wartung/${ref}/nachweis.pdf`));
  });

  // --- Angebote (tickets, Welle 4) ------------------------------------------------------------------------
  // Sichtbarkeit und Entscheidung liegen bei tickets (Kunde und Ansprechpartner aus dem signierten
  // Kontext); das Portal reicht nur durch, prüft Kennung, Sitzung und CSRF und schreibt das Prüfprotokoll.
  app.get("/api/angebote", requireSession, async (req, res) => {
    const r = await content.getJson("tickets", ctxOf(req), "/quotes");
    if (!r.ok) return res.status(503).json(UNAVAILABLE);
    res.json({ quotes: r.data.quotes || [] });
  });
  app.get("/api/angebote/:ref", requireSession, async (req, res) => {
    const ref = opaqueRef(req.params.ref);
    if (!ref) return res.status(404).json(NOT_FOUND);
    const r = await content.getJson("tickets", ctxOf(req), `/quotes/${ref}`);
    if (r.ok) auditOf(req, "quote_view");
    sendJson(res, r);
  });
  app.get("/api/angebote/:ref/pdf", requireSession, async (req, res) => {
    const ref = opaqueRef(req.params.ref);
    if (!ref) return res.status(404).json(NOT_FOUND);
    pipeDownload(req, res, await content.stream("tickets", ctxOf(req), `/quotes/${ref}/pdf`));
  });
  app.post("/api/angebote/:ref/entscheidung", requireSession, requireCsrf, async (req, res) => {
    if (!actionAllowed(req)) return res.status(429).json({ error: "Zu viele Aktionen in kurzer Zeit. Bitte später erneut versuchen." });
    const ref = opaqueRef(req.params.ref);
    if (!ref) return res.status(404).json(NOT_FOUND);
    const body = req.body || {};
    if (body.action !== "annehmen" && body.action !== "ablehnen") return res.status(400).json({ error: "Unbekannte Aktion." });
    const r = await ticketsClient.quoteDecision(ctxOf(req), ref, {
      action: body.action,
      name: typeof body.name === "string" ? body.name.slice(0, 300) : "",
      confirm: body.confirm === true,
      optional: Array.isArray(body.optional) ? body.optional.filter((k) => typeof k === "string" && k.length <= 64).slice(0, 100) : [],
      reason: typeof body.reason === "string" ? body.reason.slice(0, 1100) : "",
      version: Number.isInteger(body.version) ? body.version : null,
      ip: req.ip || null,
    });
    if (!r.ok) {
      if (r.status === 400 || r.status === 409) return res.status(r.status).json((r.data && r.data.error) ? { error: r.data.error } : { error: "Bitte die Angaben prüfen." });
      if (r.status === 404) return res.status(404).json(NOT_FOUND);
      return res.status(503).json(UNAVAILABLE);
    }
    auditOf(req, body.action === "annehmen" ? "quote_accepted" : "quote_declined");
    res.json(r.data);
  });

  // --- Mein Profil (customers) ------------------------------------------------------------------------
  // Die Angaben stammen aus dem Live-Check dieser Anfrage (requireSession) -- nie aus einem Zwischenspeicher.
  app.get("/api/profil", requireSession, (req, res) => {
    const c = req.portalContact;
    const p = c.profile || {};
    res.json({
      name: c.name || "",
      customerName: (c.customer && c.customer.name) || "",
      access: c.access,
      email: p.email || "",
      phone: p.phone || "",
      mobile: p.mobile || "",
      notify: p.notify !== false,
    });
  });
  app.patch("/api/profil", requireSession, requireCsrf, async (req, res) => {
    if (!actionAllowed(req)) return res.status(429).json({ error: "Zu viele Änderungen in kurzer Zeit. Bitte später erneut versuchen." });
    const b = req.body || {};
    const body = {};
    for (const key of ["name", "phone", "mobile"]) if (typeof b[key] === "string") body[key] = b[key];
    if (typeof b.notify === "boolean") body.notify = b.notify;
    const r = await customersClient.updateProfile(req.portalSession.contact_id, req.portalContact.context, body);
    if (!r.ok) {
      if (r.status === 400) return res.status(400).json((r.data && r.data.error) ? { error: r.data.error } : { error: "Bitte die Angaben prüfen." });
      if (r.status === 404) return res.status(404).json({ error: "Der Zugang wurde entzogen. Bitte erneut anmelden." });
      return res.status(503).json({ error: "Der Kundenstamm ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen." });
    }
    if (r.data && Array.isArray(r.data.changed) && r.data.changed.length) auditOf(req, "profile_update");
    res.json(r.data);
  });

  // ================================================================================================
  // P9 portal-eins: Status (status) und Dateien (share). Beide Bereiche sind je Kunde in der
  // Kundenakte einzeln freizuschalten (Vorgabe aus) -- requireSection() prüft hier für die
  // Navigation, die Ziel-App prüft verbindlich im signierten Kontext. Kundenkennungen kommen nie
  // aus der Anfrage: der Kontext der Sitzung geht unverändert weiter.
  // ================================================================================================
  app.get("/api/status", requireSession, requireSection("status"), async (req, res) => {
    sendJson(res, await content.getJson("status", ctxOf(req), "/monitors"));
  });

  app.get("/api/dateien", requireSession, requireSection("files"), async (req, res) => {
    const [shares, uploads] = await Promise.all([
      content.getJson("share", ctxOf(req), "/shares"),
      content.getJson("share", ctxOf(req), "/uploads"),
    ]);
    if (!shares.ok && !uploads.ok) return res.status(shares.status === 404 ? 404 : 503).json(shares.status === 404 ? NOT_FOUND : UNAVAILABLE);
    res.json({
      shares: shares.ok ? shares.data.shares || [] : [],
      send: uploads.ok ? { open: uploads.data.open !== false, uploads: uploads.data.uploads || [], limits: uploads.data.limits || null } : null,
      partial: !shares.ok || !uploads.ok,
    });
  });

  // --- Geräte (doku, RMM-Abgleich Nr. 50) ----------------------------------------------------------
  // Den Kunden bestimmt allein die Sitzung: ctxOf(req) ist der von customers signierte Kontext der
  // Live-Prüfung dieser Anfrage; ein Parameter der Anfrage kommt nie bis doku. Ist doku nicht
  // angebunden oder nicht erreichbar, bekommt die Liste einen Leerzustand (200, available: false)
  // statt eines Fehlers. Die Kennung g<Zahl> prüft doku zusätzlich gegen den Kunden: fremd = 404.
  const deviceRef = (v) => (/^g[1-9]\d{0,9}$/.test(String(v || "")) ? String(v) : null);
  // Zweite Whitelist im Portal (öffentlich erreichbar): nur diese Felder gehen an den Browser, egal was doku liefert.
  const DEVICE_FIELDS = ["ref", "name", "type", "manufacturer", "model", "os", "location", "state", "stateLabel", "lastContact", "openAlerts", "patchState", "patchLabel", "purchaseDate", "ageYears", "ageText", "ageEstimated", "warrantyUntil", "warrantyState", "warrantyLabel"];
  const deviceOut = (d) => Object.fromEntries(DEVICE_FIELDS.map((k) => [k, d && d[k] !== undefined ? d[k] : null]));
  app.get("/api/geraete", requireSession, requireSection("devices"), async (req, res) => {
    const r = await content.getJson("doku", ctxOf(req), "/devices");
    if (!r.ok) return res.json({ available: false, devices: [] });
    res.json({ available: true, devices: Array.isArray(r.data.devices) ? r.data.devices.map(deviceOut) : [] });
  });
  app.get("/api/geraete/:ref", requireSession, requireSection("devices"), async (req, res) => {
    const ref = deviceRef(req.params.ref);
    if (!ref) return res.status(404).json(NOT_FOUND);
    const r = await content.getJson("doku", ctxOf(req), `/devices/${ref}`);
    if (r.ok && r.data.device) return res.json({ device: deviceOut(r.data.device) });
    if (r.status === 404 || r.ok) return res.status(404).json(NOT_FOUND);
    res.status(503).json(UNAVAILABLE);
  });

  // Download über das Portal (nie ein Direktlink auf share): je Kontakt höchstens 10 je Minute --
  // jeder Versuch zählt, auch ein abgelehnter (Raten von Kennungen).
  const FILE_DOWNLOAD_LIMITS = [{ windowMs: 60 * 1000, limit: 10 }];
  app.get("/api/dateien/:id/download", requireSession, requireSection("files"), async (req, res) => {
    const id = opaqueRef(req.params.id);
    const file = req.query.file === undefined ? "" : opaqueRef(req.query.file);
    if (!id || file === null) return res.status(404).json(NOT_FOUND);
    if (!RL.allow(db, `portal-download:${req.portalSession.contact_id}`, FILE_DOWNLOAD_LIMITS)) {
      return res.status(429).json({ error: "Zu viele Downloads in kurzer Zeit. Bitte warten Sie einen Moment und versuchen Sie es dann erneut." });
    }
    pipeDownload(req, res, await content.stream("share", ctxOf(req), `/shares/${id}/download${file ? `?file=${encodeURIComponent(file)}` : ""}`), "file_download");
  });

  // „Datei an uns senden“: Rumpf = Datei (application/octet-stream), Name im Kopf X-File-Name
  // (encodeURIComponent). Größe vorab aus Content-Length (höchstens 50 MB, ohne Länge kein Upload),
  // dann ungepuffert an share -- share prüft Typ und Inhalt mit denselben Regeln wie jeden
  // öffentlichen Upload. Mengenbremse je KUNDE (20 Dateien/Stunde, 500 MB/Tag), gebucht erst nach
  // Annahme durch share (wie bei Tickets: abgelehnte Versuche verbrauchen nichts).
  const FILE_SEND_MAX_BYTES = 50 * 1024 * 1024;
  const FILE_SEND_COUNT_LIMITS = [{ windowMs: 60 * 60 * 1000, limit: 20 }];
  const FILE_SEND_BYTE_LIMITS = [{ windowMs: 24 * 60 * 60 * 1000, limit: 500 * 1024 * 1024 }];
  const MIME_RE = /^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,63}$/i;
  app.post("/api/dateien/senden", requireSession, requireCsrf, requireSection("files"), limitConcurrentUploads, async (req, res) => {
    // Jede Ablehnung vor dem Weiterreichen schließt die Verbindung: der Rumpf wird nie gelesen.
    const refuse = (status, error) => {
      res.set("Connection", "close");
      return res.status(status).json({ error });
    };
    const len = Number(req.header("content-length"));
    if (!Number.isFinite(len) || len <= 0) return refuse(411, "Bitte wählen Sie eine Datei aus.");
    if (len > FILE_SEND_MAX_BYTES) return refuse(413, `Die Datei ist zu groß – höchstens ${FILE_SEND_MAX_BYTES / (1024 * 1024)} MB je Datei.`);
    const name = String(req.header("X-File-Name") || "");
    if (!name || name.length > 1024) return refuse(400, "Der Dateiname fehlt.");
    const countBucket = `portal-file-send:${req.portalSession.customer_id}`;
    const byteBucket = `portal-file-bytes:${req.portalSession.customer_id}`;
    if (!RL.peekAll(db, countBucket, FILE_SEND_COUNT_LIMITS) || !RL.peekAll(db, byteBucket, FILE_SEND_BYTE_LIMITS, Date.now(), len)) {
      return refuse(429, "Sie haben in kurzer Zeit sehr viele Dateien gesendet. Bitte versuchen Sie es später erneut.");
    }
    const type = String(req.header("content-type") || "").split(";")[0].trim();
    const r = await content.upload("share", ctxOf(req), "/uploads", req, {
      length: len,
      headers: { "X-File-Name": name, "Content-Type": MIME_RE.test(type) ? type : "application/octet-stream" },
    });
    if (!r.ok) {
      res.set("Connection", "close");
      if ([400, 409, 411, 413, 507].includes(r.status)) {
        const text = r.data && typeof r.data.error === "string" ? r.data.error.slice(0, 300) : "";
        return res.status(r.status).json({ error: text || "Die Datei konnte nicht angenommen werden." });
      }
      if (r.status === 404) return res.status(404).json(NOT_FOUND);
      return res.status(503).json(UNAVAILABLE);
    }
    RL.allow(db, countBucket, FILE_SEND_COUNT_LIMITS);
    RL.allow(db, byteBucket, FILE_SEND_BYTE_LIMITS, Date.now(), len);
    auditOf(req, "file_sent");
    const f = r.data && r.data.file ? r.data.file : {};
    res.status(201).json({ ok: true, file: { name: String(f.name || ""), size: Number(f.size) || len, uploadedAt: Number(f.uploadedAt) || Date.now() } });
  });

  // ================================================================================================
  // Branding (Spec §6.5): sitzungsgebundene Pfade, KEIN Pfad-Parameter für die Kundenkennung --
  // die kommt ausschließlich aus der eigenen Sitzung, sonst ließe sich jedes Kundenlogo erraten.
  //
  // Fehlt das Logo, gibt es 204 statt 404 (UX-Tiefe-Runde 2026-09-26): kein Fehler, nur nichts zum
  // Zeigen -- 404 erzeugte bei jedem Laden unnötiges Konsolen-Rauschen. Das <img> bleibt `hidden`,
  // bis `load` feuert (siehe header.js bzw. common.js).
  // ================================================================================================

  app.get("/logo/it", async (req, res) => {
    const logo = await branding.companyLogo();
    if (!logo) return res.status(204).end();
    res.set("Content-Type", logo.type);
    res.set("Cache-Control", "private, max-age=300");
    res.set("X-Content-Type-Options", "nosniff");
    res.send(logo.data);
  });

  app.get("/logo/kunde", requireSession, async (req, res) => {
    const logo = await customersClient.customerLogo(req.portalSession.customer_id);
    if (!logo.ok) return res.status(204).end();
    res.set("Content-Type", logo.contentType);
    res.set("Cache-Control", "private, max-age=300");
    res.set("X-Content-Type-Options", "nosniff");
    res.send(logo.buffer);
  });

  // ================================================================================================
  // Statische Oberfläche
  // ================================================================================================
  app.use(express.static(path.join(__dirname, "public"), {
    // Review 2026-09-24, Befund B0: die Anmeldemail (lib/mail-content.js) verlinkt auf
    // "/anmelden" ohne ".html" -- ohne `extensions` lieferte express.static dafür ein 404, der
    // Link in jeder Anmeldemail führte ins Leere.
    extensions: ["html"],
    maxAge: "5m",
    setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); },
  }));

  // Unbekannte Adresse im Browser: freundliche Seite im Portal-Layout (Sie-Form); API/Fetch/curl bekommen JSON.
  app.use((req, res) => {
    if (req.method !== "GET" || req.path.startsWith("/api") || req.accepts(["json", "html"]) !== "html") {
      return res.status(404).json({ error: "Nicht gefunden" });
    }
    res.status(404).set("Cache-Control", "no-cache").sendFile(path.join(__dirname, "public", "404.html"));
  });
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error("portal: unerwarteter Fehler:", err && err.stack ? err.stack : err);
    res.status(500).json({ error: "Unerwarteter Fehler." });
  });

  return app;
}

function startMaintenance(db) {
  const run = () => {
    try {
      sessions.purgeExpired(db);
      redeem.purgeExpired(db);
      RL.purgeOld(db);
      audit.purgeOld(db);
    } catch (err) {
      console.error("portal: Aufräumlauf fehlgeschlagen:", err && err.message);
    }
  };
  run();
  const timer = setInterval(run, 60 * 60 * 1000);
  if (timer.unref) timer.unref();
  return timer;
}

if (require.main === module) {
  const db = getDb();
  const app = createApp({ db });
  startMaintenance(db);
  // Ereignis-Rückgrat: Versand über den vorhandenen Kundenstamm-Client (Dienst-Token).
  portalEvents.start(db, { transport: customersClient.postEvents });
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`portal: läuft auf Port ${port}`));
}

module.exports = { createApp, startMaintenance };
