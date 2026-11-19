"use strict"; require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// settings — Einstellungen des Werkzeug-Stacks: persönliche Benachrichtigungen, Unternehmensdaten,
// zentraler E-Mail-Konnektor (SMTP/IMAP oder Microsoft 365), Benutzer & Rechte (über die
// Authentik-API, routes/users.js), Werkzeuge (Kundenstamm-Einstellungen über lib/customers.js,
// Verweise in die Einstellungen der übrigen Apps), Protokoll.
// Vertrag: docs/superpowers/specs/2026-09-23-einstellungen-design.md
//
// PUBLIC PATHS: keine. Jeder Pfad (außer /healthz) verlangt X-Internal-Auth bzw. ein Dienst-Token.
//
// Zwei APIs hinter ZWEI getrennten Geheimnissen (beide im Header X-Internal-Auth; /api/internal/*
// seit Paket service-auth zuerst per Dienst-Token, lib/internal-callers.js):
//   /api/internal/*  nur mit SETTINGS_INTERNAL_SECRET — die App-Backends im Docker-Netz (Mail-Status,
//                    Versand, notify, Firmendaten). Caddy beantwortet diesen Pfad von außen mit 404.
//   alles andere     nur mit SETTINGS_PROXY_SECRET — die Oberfläche hinter Authentik; das kennen
//                    ausschließlich Caddy und settings.
// Warum getrennt: tickets/status/share/doku kennen SETTINGS_INTERNAL_SECRET. Öffnete es auch die
// Oberflächen-Routen, könnte jeder dieser Container mit selbst gesetzten X-Authentik-Groups: admins
// Nutzer und Rechte verwalten. Kein Geheimnis öffnet den Bereich des anderen.
// Admin-Routen prüft der Server selbst, ausschließlich über die frische Authentik-Auskunft
// is_superuser (lib/directory.js → lib/authentik, Cache ≤ 60 s), nicht über X-Authentik-Groups.
"use strict";
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Härtung 2026-09-26): muss vor allen anderen
// Modulen laufen, damit jeder fetch() an customers umgestempelt wird (lib/customers-caller.js).
require("@emha/stack-core/customers-caller").install({ app: "settings" });
// Dienst-Tokens (Paket service-auth): Prüfung eingehender Aufrufe, Allowlist je Pfad.
const serviceAuth = require("@emha/stack-core/service-auth");
const { matchInternal } = require("./lib/internal-callers");
const express = require("express");
const fs = require("fs");
const path = require("path");

const { getDb } = require("./lib/db");
const roles = require("./lib/roles");
const billingTemplates = require("./lib/billing");
const { createPush: createBillingPush } = require("./lib/billing-push");
const { EVENTS, APP_LABELS, getEvent } = require("./lib/events");
const V = require("./lib/validate");
const connector = require("./lib/connector");
const secrets = require("./lib/secrets");
const notify = require("./lib/notify");
const { createChat, validateChannel } = require("./lib/chat");
const inbound = require("./lib/inbound");
const dmarc = require("./lib/dmarc");
const { createDirectory } = require("./lib/directory");
const { createAudit, listAudit } = require("./lib/audit");
const auditCentral = require("./lib/audit-central");
const { createCollector } = require("./lib/audit-collector");
const { getCompany, saveCompany, brandInfo, getLogo, logoInfo, saveLogo, deleteLogo } = require("./lib/company");
const BC = require("@emha/stack-core/business-calendar");
const { checkLogo } = require("@emha/stack-core/stack-branding");
const { createLimiter } = require("./lib/ratelimit");
const { createCustomersClient } = require("./lib/customers");
const settingsEvents = require("./lib/settings-events");
const { loginMail, validLoginLink } = require("./lib/portal-login-mail");
const { replyMail, validReplyLink } = require("./lib/portal-reply-mail");
const { csatMail, validNumber: validCsatNumber, validSubject: validCsatSubject } = require("./lib/portal-csat-mail");
const { inviteMail, validInviteLink } = require("./lib/portal-invite-mail");
const { addressChangedMail } = require("./lib/portal-address-mail");

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}
function authUser(req) {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  const username = headerUtf8(req, "X-Authentik-Username");
  const email = headerUtf8(req, "X-Authentik-Email");
  return {
    username: username || email || "",
    name: headerUtf8(req, "X-Authentik-Name"),
    email,
    groups,
    // Kein isAdmin aus dem Header — siehe isAdmin() in createApp (frische Authentik-Auskunft).
  };
}

// Same-Origin-Prüfung für ändernde Oberflächen-Anfragen. Sec-Fetch-Site kann eine Webseite nicht
// fälschen (Forbidden Header); ohne ihn entscheidet Origin gegen den Host, den Caddy weiterreicht.
function sameOrigin(req) {
  const site = String(req.get("sec-fetch-site") || "").toLowerCase();
  if (site) return site === "same-origin";
  const origin = req.get("origin");
  if (!origin) return false;
  try {
    const host = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim().toLowerCase();
    return !!host && new URL(origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

function badRequest(res, errors) {
  return res.status(400).json({ error: "Bitte die markierten Felder prüfen.", fields: errors });
}

function createApp(options = {}) {
  const app = express();
  const db = options.db || getDb();
  const deps = options.deps || {};
  // Adapter über lib/authentik (kein zweiter Client), siehe lib/directory.js.
  const directory = options.directory || createDirectory();
  const internalSecretOf = () => (options.internalSecret !== undefined ? options.internalSecret : process.env.SETTINGS_INTERNAL_SECRET || "");
  const proxySecretOf = () => (options.proxySecret !== undefined ? options.proxySecret : process.env.SETTINGS_PROXY_SECRET || "");
  const customersSecretOf = () => (options.customersSecret !== undefined ? options.customersSecret : process.env.CUSTOMERS_INTERNAL_SECRET || "");
  // Review 2026-09-24, Befund 3: das Kundenportal bekommt SETTINGS_INTERNAL_SECRET NICHT mehr (das
  // öffnet den ganzen Mailversand und den Benachrichtigungsversand an jede Gruppe). Sein eigenes,
  // engeres Geheimnis PORTAL_API_SECRET öffnet hier unten NUR zwei ganz schmale, LESENDE/vom Portal
  // selbst ausgelöste Pfade (Firmenlogo, Anmeldemail).
  const portalSecretOf = () => (options.portalSecret !== undefined ? options.portalSecret : process.env.PORTAL_API_SECRET || "");
  // Review 2026-09-24, Befund 6: reply-notify (ausgelöst von TICKETS, nie vom Portal selbst) und
  // invite-mail (ausgelöst von CUSTOMERS) bekommen je ein EIGENES Geheimnis statt PORTAL_API_SECRET
  // bzw. CUSTOMERS_INTERNAL_SECRET -- sonst könnte das Portal (kennt PORTAL_API_SECRET) diese Wege
  // selbst auslösen, bzw. jeder Aufrufer mit CUSTOMERS_INTERNAL_SECRET (mehrere Apps) Einladungsmails
  // verschicken.
  const notifySecretOf = () => (options.notifySecret !== undefined ? options.notifySecret : process.env.PORTAL_NOTIFY_SECRET || "");
  const inviteSecretOf = () => (options.inviteSecret !== undefined ? options.inviteSecret : process.env.PORTAL_INVITE_SECRET || "");
  // M365-Import (2026-09-26): /api/internal/m365/* liefert Benutzer, Lizenzen und MFA-Stände fremder
  // Tenants. Dafür reicht das breite SETTINGS_INTERNAL_SECRET (kennen tickets/status/share/doku)
  // ausdrücklich NICHT — nur M365_SYNC_SECRET, das allein doku hat. Ohne gesetztes Geheimnis ist
  // der Pfad zu (fail-closed).
  const m365SecretOf = () => (options.m365Secret !== undefined ? options.m365Secret : process.env.M365_SYNC_SECRET || "");
  // Rechte-Katalog 2026-09-26: Apps, die weder SETTINGS_INTERNAL_SECRET noch
  // CUSTOMERS_INTERNAL_SECRET haben (pass), fragen ihre Rechte mit PERMS_READ_SECRET — öffnet NUR
  // GET /api/internal/permissions. Leer = zu.
  const permsReadSecretOf = () => (options.permsReadSecret !== undefined ? options.permsReadSecret : process.env.PERMS_READ_SECRET || "");
  // Re-Audit R2, Paket R-S1: Übertragen/Zurücknehmen von Rechnungsentwürfen beim
  // Buchhaltungsanbieter (POST /api/internal/billing/push|cancel) NUR mit BILLING_PUSH_SECRET, das
  // allein tickets kennt — vorher genügte SETTINGS_INTERNAL_SECRET (neun Container). Leer = zu.
  const billingPushSecretOf = () => (options.billingPushSecret !== undefined ? options.billingPushSecret : process.env.BILLING_PUSH_SECRET || "");
  // Rotationsprotokoll (Paket secret-hygiene): Pfad im Container, leer = Reiter „System“ aus.
  const secretRotationLogOf = () => (options.secretRotationLog !== undefined ? options.secretRotationLog : process.env.SECRETS_ROTATION_LOG || "").trim();
  const settingsPublicBase = () => (options.publicBase !== undefined ? options.publicBase
    : process.env.SETTINGS_PUBLIC_URL || process.env.PUBLIC_BASE_URL || (process.env.DOMAIN ? `https://settings.${process.env.DOMAIN}` : ""));

  // Express 4 fängt verworfene Promises nicht: jede async-Route an die Fehler-Middleware leiten
  // (dasselbe Muster wie customers/tickets).
  ["get", "post", "put", "patch", "delete"].forEach((method) => {
    const original = app[method].bind(app);
    app[method] = (routePath, ...handlers) => {
      const wrapped = handlers.map((h) =>
        typeof h === "function" && h.length < 4 ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next) : h
      );
      return original(routePath, ...wrapped);
    };
  });

  app.get("/healthz", (req, res) => res.status(200).send("ok"));

  // Internal-Auth als erste Middleware (Bauregel 13). Welches Geheimnis gilt, entscheidet allein
  // der Pfad; das jeweils andere wird abgelehnt, auch wenn es gültig wäre.
  // Seit Paket service-auth (2026-10-01) öffnet /api/internal/* zuerst ein Dienst-Token, dessen
  // Absender laut lib/internal-callers.js diesen Pfad nutzen darf. Die Geheimnis-Matrix darunter
  // ist nur noch Übergang (im strikten Betrieb — Standard — 401). Die Oberfläche bleibt dauerhaft am
  // Proxy-Geheimnis (Caddy).
  // Alte Geheimnis-Matrix für /api/internal/* (Übergang): true, wenn das Geheimnis diesen Pfad öffnet.
  function legacyInternalAllowed(req, p, matches) {
    // Paket H1: Schwärzen im zentralen Protokoll nur mit Dienst-Token — der Absender (doku oder
    // Kundenstamm) bestimmt den Umfang; ein geteiltes Geheimnis sagt nicht, wer fragt.
    if (/^\/api\/internal\/audit\/redact\/*$/.test(p)) return false;
    // Vor der allgemeinen Prüfung: hier gilt NUR das eigene Geheimnis, nie SETTINGS_INTERNAL_SECRET.
    if (p === "/api/internal/m365" || p.startsWith("/api/internal/m365/")) return req.method === "GET" && matches(m365SecretOf());
    // Aufmerksamkeit der Console (Paket secret-hygiene): nur der Fan-out des Kundenstamms.
    if (p === "/api/internal/attention") return req.method === "GET" && matches(customersSecretOf());
    // Dasselbe für den Buchhaltungsweg (R-S1): nur BILLING_PUSH_SECRET, timing-safe (matches).
    // Auch mit Schrägstrich am Ende (Express routet /push/ auf /push) — sonst ginge es am Gate vorbei.
    if (/^\/api\/internal\/billing\/(push|cancel)\/*$/.test(p)) return req.method === "POST" && matches(billingPushSecretOf());
    if (matches(internalSecretOf())) return true;
    // Nur lesend und nur das Firmenlogo: auch mit dem Kundenstamm-Geheimnis (alle Apps mit PDFs).
    if (req.method === "GET" && p === "/api/internal/company/logo" && matches(customersSecretOf())) return true;
    // Rollen/Rechte (client/stack-perms.js): customers hat bewusst nicht das breite interne
    // Geheimnis und fragt mit dem Kundenstamm-Geheimnis — nur lesend und nur dieser eine Pfad.
    if (req.method === "GET" && p === "/api/internal/permissions" && (matches(customersSecretOf()) || matches(permsReadSecretOf()))) return true;
    // Zuständigen-Auswahl im Kundenstamm (customers/lib/staff-directory.js): dieselbe Stufe, nur
    // lesend und nur die Nutzerliste — die Route gibt dann nur Kennung und Namen aktiver Konten
    // heraus (keine Mail, keine UID), siehe req.staffOnly unten.
    if (req.method === "GET" && p === "/api/internal/users" && matches(customersSecretOf())) {
      req.staffOnly = true;
      return true;
    }
    // Review 2026-09-24, Befund 3: das Kundenportal öffnet mit PORTAL_API_SECRET ausschließlich
    // diese zwei Pfade -- nie den allgemeinen internen Bereich (Mailversand, Benachrichtigungen,
    // Benutzer & Rechte). Dasselbe Firmenlogo wie oben (nur lesend), plus der eine enge
    // Mailversand-Pfad für die Anmeldemail (Betreff/Text baut settings selbst, siehe unten).
    if (req.method === "GET" && p === "/api/internal/company/logo" && matches(portalSecretOf())) return true;
    // Bugfix 2026-09-24: derselbe enge, lesende Weg wie das Firmenlogo -- der Datenschutz-Link
    // im Fuss des Kundenportals braucht nur diese eine URL, kein neues Geheimnis.
    if (req.method === "GET" && p === "/api/internal/company/privacy-url" && matches(portalSecretOf())) return true;
    if (req.method === "POST" && p === "/api/internal/portal/login-mail" && matches(portalSecretOf())) return true;
    // Kundenportal Schritt 3: tickets benachrichtigt einen Portal-Kontakt über eine neue
    // Techniker-Antwort. Review 2026-09-24, Befund 6: EIGENES Geheimnis PORTAL_NOTIFY_SECRET --
    // NICHT PORTAL_API_SECRET, sonst könnte das Portal (kennt PORTAL_API_SECRET für login-mail)
    // diesen Pfad ebenfalls selbst erreichen.
    if (req.method === "POST" && p === "/api/internal/portal/reply-notify" && matches(notifySecretOf())) return true;
    // P16 csat: dieselbe Seite (tickets) und dasselbe enge Geheimnis für die Zufriedenheitsabfrage.
    if (req.method === "POST" && p === "/api/internal/portal/csat-request" && matches(notifySecretOf())) return true;
    // Kundenportal Schritt 4: customers verschickt die Einladungsmail für einen Kontakt. Review
    // 2026-09-24, Befund 6: EIGENES Geheimnis PORTAL_INVITE_SECRET -- NICHT CUSTOMERS_INTERNAL_SECRET
    // (das kennen mehrere Apps fürs Firmenlogo) und NICHT das breite SETTINGS_INTERNAL_SECRET.
    if (req.method === "POST" && p === "/api/internal/portal/invite-mail" && matches(inviteSecretOf())) return true;
    // Tiefe-Audit A4 (customers, Befund 2): Hinweis an die bisherige Adresse eines Portal-Kontakts
    // nach einer Adressänderung -- derselbe Aufrufer (customers) und dasselbe enge Geheimnis.
    if (req.method === "POST" && p === "/api/internal/portal/address-changed-mail" && matches(inviteSecretOf())) return true;
    return false;
  }
  app.use((req, res, next) => {
    // Kleingeschrieben vergleichen: Express routet ohne Rücksicht auf Groß-/Kleinschreibung, sonst
    // erreichte /API/Internal/… die interne Route mit dem Proxy-Geheimnis.
    const p = req.path.toLowerCase();
    const internal = p === "/api/internal" || p.startsWith("/api/internal/");
    const matches = (secret) => serviceAuth.hasLegacySecret(req, secret);
    if (!internal) {
      if (matches(proxySecretOf())) return next();
      return res.status(403).type("text/plain").send("Forbidden");
    }
    const route = matchInternal(req.method, p.slice("/api/internal".length) || "/");
    const token = serviceAuth.verifyRequestToken(req, { app: "settings" });
    if (token && token.ok) {
      if (route && route.apps.includes(token.iss)) {
        req.serviceCaller = token.iss;
        req.serviceAuthVia = "token";
        if (route.staffOnly && route.staffOnly.includes(token.iss)) req.staffOnly = true;
        return next();
      }
      if (serviceAuth.isStrict("settings")) {
        serviceAuth.logLimited(`deny:${token.iss}:${req.method}:${p}`, `service-auth: ${token.iss} darf ${req.method} ${p} nicht aufrufen — abgelehnt.`);
        return res.status(403).type("text/plain").send("Forbidden");
      }
      serviceAuth.logLimited(`would:${token.iss}:${req.method}:${p}`, `service-auth: ${token.iss} steht nicht in der Allowlist von ${req.method} ${p} (würde ablehnen).`);
    }
    if (!legacyInternalAllowed(req, p, matches)) return res.status(403).type("text/plain").send("Forbidden");
    if (!serviceAuth.admitLegacy(req, { app: "settings" })) return res.status(401).type("text/plain").send("Unauthorized");
    req.serviceAuthVia = "legacy";
    next();
  });
  app.set("trust proxy", true);

  // CSRF-Schutz der Oberfläche (Sicherheitsreview): jede ändernde Anfrage (nicht GET/HEAD/OPTIONS)
  // außerhalb von /api/internal/* muss aus derselben Origin stammen. Moderne Browser senden
  // Sec-Fetch-Site; fehlt es, muss Origin zum eigenen Host passen. Sonst 403. Gilt auch für den
  // Router von Benutzer & Rechte, der dahinter hängt.
  app.use((req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const p = req.path.toLowerCase();
    if (p === "/api/internal" || p.startsWith("/api/internal/")) return next();
    if (sameOrigin(req)) return next();
    return res.status(403).json({ error: "Anfrage von fremder Seite abgelehnt." });
  });
  // Versand mit Anhängen: 10 MB Nutzlast sind base64 gut 13 MB. Nur dieser Pfad bekommt die große
  // Grenze; alle anderen bleiben bei 256 kB (body-parser überspringt schon gelesene Anfragen).
  app.use("/api/internal/mail/send", express.json({ limit: "16mb" }));
  // Beleg eines Abrechnungslaufs (bis 1000 Positionen) für die Übertragung (P2).
  app.use("/api/internal/billing/push", express.json({ limit: "2mb" }));
  app.use(express.json({ limit: "256kb" }));
  app.use(express.static(path.join(__dirname, "public"), {
    maxAge: "5m",
    setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); },
  }));

  const actorOf = (req) => authUser(req).username || "(unbekannt)";
  const audit = createAudit(db, { actorOf });

  // --- Admin-Prüfung -------------------------------------------------------------------------------
  // Admin nur nach frischer Authentik-Auskunft (is_superuser, Cache ≤ 60 s in lib/authentik) —
  // NICHT nach dem X-Authentik-Groups-Header: der stammt aus der Sitzung und bliebe nach einem
  // Entzug der Admin-Rechte bis zum Sitzungsende gültig (Sicherheitsreview). Die Gruppe admins
  // verleiht in diesem Stack Superuser-Status, fällt also hierunter.
  async function isAdmin(req) {
    const u = authUser(req);
    if (!u.username) return false;
    return directory.isSuperuser(u.username);
  }
  async function currentUserAsync(req) {
    if (req.user) return req.user;
    const u = authUser(req);
    req.user = { ...u, isAdmin: await isAdmin(req) };
    return req.user;
  }
  // Synchron für den Router von Benutzer & Rechte: nach requireAdmin steht req.user fest.
  function currentUser(req) {
    return req.user || authUser(req);
  }
  async function requireAdmin(req, res, next) {
    try {
      const u = await currentUserAsync(req);
      if (!u.isAdmin) return res.status(403).json({ error: "Nur für Administratoren" });
      next();
    } catch (err) {
      next(err);
    }
  }

  // Versand über den zentralen Konnektor, für interne API, Testmail und routes/users.js.
  const sendDeps = { deps, timeoutMs: options.sendTimeoutMs };
  async function sendValidated(value) {
    return connector.send(db, value, { company: getCompany(db), ...sendDeps });
  }
  const mail = {
    // msg im Format von Vertrag 5.2. Liefert { ok:true, messageId } | { ok:false, status, error, fields? }.
    async send(msg) {
      const v = V.validateSend({ app: "settings", ...msg });
      if (v.errors) return { ok: false, status: 400, error: "ungueltig", fields: v.errors };
      return sendValidated(v.value);
    },
    status: () => connector.status(db),
  };

  // --- Interne API (nur Docker-Netz) ----------------------------------------------------------------
  app.get("/api/internal/mail/status", (req, res) => res.json(connector.status(db)));

  // Wer in Authentik existiert und aktiv ist (Paket rmm-p1-offboarding): doku löscht damit die
  // MeshCentral-Konten deaktivierter Techniker und zeigt im Offboarding den Kontostand. Nur
  // Kennung, Name, Mail, aktiv — keine Gruppen, keine Rechte, keine internen Dienstkonten. Nur mit
  // dem breiten SETTINGS_INTERNAL_SECRET (Middleware oben), das die Apps im Docker-Netz haben.
  app.get("/api/internal/users", async (req, res) => {
    try {
      const dir = options.usersDirectory || require("./lib/authentik").getDirectory();
      const users = await dir.listUsers({ includeInternal: false });
      res.set("Cache-Control", "no-store");
      // Zuständige im Kundenstamm: aktive interne Konten (Mitarbeiter), keine externen. Bewusst
      // KEIN Filter auf eine tool-customers-Gruppe: den Zugang regelt der Rechte-Katalog, die
      // Gruppe hat live niemand (2026-09-29: der Filter ließ nur akadmin übrig).
      const staff = (u) => u.active && (u.type || "internal") === "internal";
      if (req.staffOnly) return res.json({ users: users.filter(staff).map((u) => ({ username: u.username, name: u.name || "" })) });
      res.json({ users: users.map((u) => ({ uid: u.uid || "", username: u.username, name: u.name || "", email: u.email || "", active: Boolean(u.active) })) });
    } catch (err) {
      const code = err && err.code === "nicht-eingerichtet" ? 503 : 502;
      res.status(code).json({ error: code === 503 ? "authentik-nicht-eingerichtet" : "authentik-nicht-erreichbar" });
    }
  });

  // „Mein Konto" in profile (Re-Audit S4): dieselben Benachrichtigungs-Vorlieben wie
  // /api/me/notifications, aber für den Benutzer, den profile aus SEINEM vertrauten Header
  // X-Authentik-Username nennt. Nur mit dem breiten SETTINGS_INTERNAL_SECRET (Middleware oben) —
  // dieselbe Stufe, mit der Apps ohnehin im Namen jedes Nutzers benachrichtigen dürfen.
  const internalUserOf = (req) => {
    const user = String((req.query && req.query.user) || "").trim();
    return user && user.length <= 150 ? user : null;
  };
  app.get("/api/internal/user-notifications", (req, res) => {
    const user = internalUserOf(req);
    if (!user) return res.status(400).json({ error: "user erforderlich" });
    res.set("Cache-Control", "no-store");
    res.json({ mailConfigured: connector.status(db).configured, events: notify.listForUser(db, user), apps: APP_LABELS });
  });
  app.put("/api/internal/user-notifications", (req, res) => {
    const user = internalUserOf(req);
    if (!user) return res.status(400).json({ error: "user erforderlich" });
    const v = notify.validatePrefChanges(req.body, { allowNull: true });
    if (v.errors) return badRequest(res, v.errors);
    notify.setPrefs(db, user, v.value);
    res.json({ events: notify.listForUser(db, user) });
  });
  // Sicherheitskarte in profile: letzte Anmeldung und ob das Konto aktiv ist (view_user genügt).
  // Der MFA-Stand ist mit den Rechten des Dienstkontos NICHT lesbar (Authenticator-Geräte bräuchten
  // eigene view_*device-Rechte im Blueprint) — `mfa: null` heißt „unbekannt", profile zeigt dann
  // nur die Links zu Authentik.
  app.get("/api/internal/user-security", async (req, res) => {
    const user = internalUserOf(req);
    if (!user) return res.status(400).json({ error: "user erforderlich" });
    try {
      const dir = options.usersDirectory || require("./lib/authentik").getDirectory();
      const u = await dir.findByUsername(user);
      res.set("Cache-Control", "no-store");
      if (!u) return res.status(404).json({ error: "unbekannt" });
      res.json({ username: u.username, active: Boolean(u.active), lastLogin: u.lastLogin || null, mfa: null });
    } catch (err) {
      const code = err && err.code === "nicht-eingerichtet" ? 503 : 502;
      res.status(code).json({ error: code === 503 ? "authentik-nicht-eingerichtet" : "authentik-nicht-erreichbar" });
    }
  });

  // Rechte eines Nutzers aus seinen Rollen (lib/roles.js). Die Apps fragen hier über
  // client/stack-perms.js nach; Admins prüfen sie selbst vorher.
  roles.ensureRolesSchema(db);
  app.get("/api/internal/permissions", (req, res) => {
    const user = String(req.query.user || "").trim();
    if (!user || user.length > 150) return res.status(400).json({ error: "user erforderlich" });
    res.json(roles.effectivePermissions(db, user));
  });

  // Mengenbremse je App und gesamt (lib/ratelimit.js), vor der Validierung: auch kaputte Anfragen
  // zählen, sonst ließe sich die Bremse mit Fehlversuchen umgehen.
  const limiter = options.limiter || createLimiter();
  function limit(route) {
    return (req, res, next) => {
      const app = String((req.body && req.body.app) || "?").toLowerCase().slice(0, 40);
      const wait = limiter.check(route, app);
      if (!wait) return next();
      res.setHeader("Retry-After", String(wait));
      return res.status(429).json({ error: `Zu viele Anfragen von „${app}“ — bitte in ${wait} s erneut versuchen.` });
    };
  }

  app.post("/api/internal/mail/send", limit("send"), async (req, res) => {
    const v = V.validateSend(req.body);
    if (v.errors) return badRequest(res, v.errors);
    const r = await sendValidated(v.value);
    if (r.ok) return res.json({ ok: true, messageId: r.messageId });
    return res.status(r.status || 502).json({ error: r.error });
  });

  // Kanal „In-App" (Glocke, Heute-Runde 2026-09-26): die Empfänger, die das Ereignis in der App
  // sehen wollen, gehen an den Posteingang im Kundenstamm. Im Hintergrund und ohne Einfluss auf die
  // Antwort — ein nicht erreichbarer Kundenstamm darf den Mailversand weder verzögern noch kippen.
  const inboxPending = new Set();
  function pushInbox(n, usernames) {
    const body = notify.inboxPayload(n, usernames);
    if (!body) return;
    const p = Promise.resolve()
      .then(() => customers.pushInbox(body))
      .then((r) => {
        // 503 = Kundenstamm nicht angebunden (kein Secret): dann gibt es keine Glocke, kein Grund zu warnen.
        if (r && r.status >= 400 && r.status !== 503) console.warn(`settings: Posteingang nicht befüllt (${r.status}): ${(r.data && r.data.error) || "?"}`);
      })
      .catch((err) => console.warn("settings: Posteingang nicht befüllt:", err && err.message))
      .finally(() => inboxPending.delete(p));
    inboxPending.add(p);
  }
  app.settleInbox = () => Promise.all([...inboxPending]);

  // --- Chat-Kanäle (P14 chat-kanaele): dritter Kanal neben Mail und Glocke ------------------------------
  // dispatch() läuft im Hintergrund und ohne Einfluss auf die Antwort (Teams/Slack können 5 s brauchen);
  // lib/chat.js hält Filter, Dedupe je Kanal, Wiederholung und Abschaltung. Die Abschalt-Meldung geht als
  // gewöhnliches Ereignis an die Administratoren (Mail + Glocke laut Katalog) und, wenn gewählt, in
  // andere Chat-Kanäle — nie in den abgeschalteten.
  const chatPending = new Set();
  function runChat(n, opts) {
    const p = Promise.resolve()
      .then(() => chat.dispatch(n, opts))
      .catch((err) => console.error("settings: Chat-Zustellung fehlgeschlagen:", err && err.message))
      .finally(() => chatPending.delete(p));
    chatPending.add(p);
  }
  // Wartet auch auf Zustellungen, die währenddessen neue anstoßen (Abschalt-Meldung → andere Kanäle).
  app.settleChat = async () => {
    while (chatPending.size) await Promise.all([...chatPending]);
  };
  async function notifyChatDisabled({ channel, error, failCount }) {
    audit({ actor: "system", action: "chat.channel.disabled", target: `Chat-Kanal „${channel.name}“`, after: { host: channel.url.hint, fehler: error, fehlschlaege: failCount } });
    const v = V.validateNotify(
      {
        app: "settings",
        event: "settings.chat_channel_disabled",
        recipients: { groups: ["admins"] },
        subject: `Chat-Kanal „${channel.name}“ abgeschaltet`,
        text: `Der Chat-Kanal „${channel.name}“ (${channel.kindLabel}) wurde nach ${failCount} Fehlschlägen in Folge abgeschaltet. Letzter Fehler: ${error}. Unter Einstellungen → Kanäle lässt er sich mit einer Testnachricht prüfen und wieder aktivieren.`,
        url: `${notify.settingsUrl()}/#/chat`,
        // Zeitanteil: die Glocke entdoppelt sonst 90 Tage lang (Vertrag in customers/lib/console/inbox.js).
        dedupeKey: `chat-disabled:${channel.id}:${Date.now()}`,
      },
      getEvent
    );
    if (v.errors) return;
    const n = v.value;
    const planned = await notify.plan(db, n, { directory });
    pushInbox(n, planned.inappTargets);
    runChat(n, { exclude: [channel.id] });
    await notify.deliver(db, n, planned.targets, { sendFn: (msg) => sendValidated(msg) });
  }
  const chat = createChat({
    db, sender: options.chatSender, schedule: options.chatSchedule, now: options.chatNow, onDisabled: notifyChatDisabled,
    // Kanäle der Art „E-Mail“ gehen über den zentralen Konnektor.
    mailer: (m) => mail.send({ app: "settings", to: m.to, subject: m.subject, text: m.text }),
  });

  // --- Kanäle für die Apps (Welle 2 Vereinfachung 2026-11-18) ----------------------------------------
  // status-Alarme und RMM-Regeln wählen nur noch Kanäle aus Einstellungen › Kanäle. Liste ohne Adressen,
  // Zustellung an einen Kanal und die einmalige Übernahme alter Kanäle aus den Apps (idempotent).
  app.get("/api/internal/channels", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ channels: chat.list().map((c) => ({ id: c.id, name: c.name, kind: c.kind, kindLabel: c.kindLabel, hint: c.url.hint, active: c.active, state: c.state, lastError: c.lastError })) });
  });
  const EVENT_RE = /^[a-z]+\.[a-z0-9_]{1,60}$/;
  const SEVERITIES = ["info", "warning", "critical"];
  app.post("/api/internal/channels/:id/send", limit("notify"), async (req, res) => {
    const b = req.body || {};
    const errors = {};
    const caller = req.serviceCaller || String(req.get("x-stack-app") || "").toLowerCase() || "app";
    const subject = typeof b.title === "string" ? b.title.trim() : "";
    if (!subject) errors.title = "Titel fehlt.";
    if (b.text != null && typeof b.text !== "string") errors.text = "Text muss Text sein.";
    if (b.severity != null && !SEVERITIES.includes(b.severity)) errors.severity = "info, warning oder critical.";
    if (b.event != null && !EVENT_RE.test(String(b.event))) errors.event = "Ereignisname ungültig.";
    if (Object.keys(errors).length) return badRequest(res, errors);
    const r = await chat.sendDirect(req.params.id, {
      app: caller, event: b.event || `${caller}.alarm`, subject, text: b.text || "", url: b.url || null,
      severity: b.severity || "info", customerName: b.customerName || null,
    });
    if (!r.ok) return res.status(r.status || 502).json({ error: r.error });
    res.json({ ok: true, state: r.state });
  });
  const IMPORT_KEY_RE = /^(status|doku):[A-Za-z0-9_-]{1,60}$/;
  app.post("/api/internal/channels/import", (req, res) => {
    const b = req.body || {};
    const key = String(b.key || "");
    const caller = req.serviceCaller || null;
    // Mit Dienst-Token nur die eigene Herkunft; im Übergang (Geheimnis) entscheidet das Präfix.
    if (!IMPORT_KEY_RE.test(key) || (caller && !key.startsWith(`${caller}:`))) return badRequest(res, { key: "Herkunft ungültig." });
    const v = validateChannel({ name: b.name, kind: b.kind, url: b.url, events: [], customers: [] });
    if (v.errors) return badRequest(res, v.errors);
    try {
      const out = chat.importChannel(key, v.value, `${key.split(":")[0]} (Übernahme)`);
      if (out.created) audit({ actor: "system", action: "chat.channel.import", target: `Kanal „${out.channel.name}“`, after: { herkunft: key, art: out.channel.kind, host: out.channel.url.hint } });
      res.status(out.created ? 201 : 200).json({ id: out.channel.id, created: out.created });
    } catch (err) {
      if (err && err.code === "NO_KEY") return res.status(503).json({ error: "Kein Schlüssel für Geheimnisse eingerichtet." });
      throw err;
    }
  });

  app.post("/api/internal/notify", limit("notify"), async (req, res) => {
    const v = V.validateNotify(req.body, getEvent);
    if (v.errors) return badRequest(res, v.errors);
    const n = v.value;
    const planned = await notify.plan(db, n, { directory });
    pushInbox(n, planned.inappTargets);
    runChat(n); // dritter Kanal „Chat": unabhängig von Mail und Glocke, auch bei „nur Posteingang"
    // Nur Posteingang (Nahtstellen R3): die App verschickt ihre Mails selbst.
    if (n.inappOnly) return res.json({ ok: true, inappOnly: true, recipients: planned.inappTargets.length, sent: 0, skipped: planned.skipped });
    const sendFn = (msg) => sendValidated(msg);
    if (planned.targets.length > 5) {
      res.status(202).json({ accepted: true, queued: true, recipients: planned.targets.length, sent: 0, skipped: planned.skipped });
      notify.deliver(db, n, planned.targets, { sendFn }).catch((err) => console.error("settings: notify im Hintergrund:", err.message));
      return;
    }
    const d = await notify.deliver(db, n, planned.targets, { sendFn });
    res.json({ sent: d.sent, skipped: planned.skipped.concat(d.skipped) });
  });

  // Review 2026-09-24, Befund 3: der EINZIGE Pfad, über den das Kundenportal Mail verschicken darf
  // (Auth: PORTAL_API_SECRET, siehe oben). Rumpf NUR {to, link} -- Betreff/Text kommen aus
  // lib/portal-login-mail.js, nie aus der Anfrage. `link` wird streng geprüft: nur
  // "https://portal.<domain>/anmelden#t=<Token>", sonst 400 -- ein kompromittiertes Portal könnte
  // sonst über dieses Feld jede beliebige URL im Namen des Betriebs verschicken lassen. Eigene,
  // engere Mengenbremse (Befund 4 gilt sinngemäß auch hier): 300/h insgesamt, 5/h je Empfänger,
  // unabhängig von der allgemeinen App-Bremse oben (die kennt "portal" als App gar nicht, das
  // Portal ruft /api/internal/mail/send nie auf).
  const portalMailLimiter = options.portalMailLimiter || createLimiter({ perApp: 5, total: 300, windowMs: 60 * 60 * 1000 });
  app.post("/api/internal/portal/login-mail", async (req, res) => {
    const body = req.body || {};
    const to = typeof body.to === "string" ? body.to.trim().toLowerCase() : "";
    if (!V.isEmail(to)) return badRequest(res, { to: "Ungültige Adresse." });
    const wait = portalMailLimiter.check("portal-login-mail", to);
    if (wait) {
      res.setHeader("Retry-After", String(wait));
      return res.status(429).json({ error: `Zu viele Anmeldemails an diese Adresse — bitte in ${wait} s erneut versuchen.` });
    }
    const { domain, brandName } = brandInfo();
    if (!validLoginLink(body.link, domain)) return badRequest(res, { link: "Ungültiger Anmeldelink." });
    // Optional der 6-stellige Code (Nahtstellen R3) — streng: genau 6 Ziffern, sonst 400.
    if (body.code !== undefined && !(typeof body.code === "string" && /^\d{6}$/.test(body.code))) return badRequest(res, { code: "Ungültiger Code." });
    const mail = loginMail({ brandName, link: body.link, code: body.code });
    const r = await sendValidated({ app: "portal", to: [to], subject: mail.subject, text: mail.text });
    if (r.ok) return res.json({ ok: true });
    // Review 2026-09-24, Befund 11: nie den rohen Fehlertext der Gegenstelle (kann von einem
    // SMTP-Server/einer Bounce-Nachricht stammen) protokollieren -- nur die grobe Klasse im
    // Statuscode, den Text nur in der Antwort (die sieht ausschließlich das rufende System, kein
    // Protokoll).
    return res.status(r.status || 502).json({ error: "Versand fehlgeschlagen." });
  });

  // Kundenportal Schritt 3: derselbe enge Aufbau wie login-mail oben, nur mit eigenem Text
  // (lib/portal-reply-mail.js) und eigener Link-Prüfung (portal.<domain>/ticket.html?ref=<uuid>).
  // Ausgelöst von tickets (Auth: PORTAL_API_SECRET), NIE vom Portal selbst -- das Portal kennt
  // diesen Pfad nicht und hat auch keinen Grund, ihn aufzurufen.
  const portalReplyMailLimiter = options.portalReplyMailLimiter || createLimiter({ perApp: 10, total: 300, windowMs: 60 * 60 * 1000 });
  app.post("/api/internal/portal/reply-notify", async (req, res) => {
    const body = req.body || {};
    const to = typeof body.to === "string" ? body.to.trim().toLowerCase() : "";
    if (!V.isEmail(to)) return badRequest(res, { to: "Ungültige Adresse." });
    const wait = portalReplyMailLimiter.check("portal-reply-notify", to);
    if (wait) {
      res.setHeader("Retry-After", String(wait));
      return res.status(429).json({ error: `Zu viele Benachrichtigungen an diese Adresse — bitte in ${wait} s erneut versuchen.` });
    }
    const { domain, brandName } = brandInfo();
    if (!validReplyLink(body.link, domain)) return badRequest(res, { link: "Ungültiger Link." });
    const mail = replyMail({ brandName, link: body.link });
    const r = await sendValidated({ app: "portal", to: [to], subject: mail.subject, text: mail.text });
    if (r.ok) return res.json({ ok: true });
    return res.status(r.status || 502).json({ error: "Versand fehlgeschlagen." });
  });

  // P16 csat: Zufriedenheitsabfrage nach Abschluss eines Tickets. Rumpf NUR {to, link, number, subject};
  // der Text kommt aus lib/portal-csat-mail.js (Sie-Form, vom Ticket nur Nummer und Betreff). Erst wird
  // alles geprüft (400), dann gilt die globale Admin-Vorgabe für `tickets.csat_request` (aus -> 200 mit
  // skipped, tickets gibt seine Reservierung frei), dann die Mengenbremse je Empfänger (5/h).
  const portalCsatMailLimiter = options.portalCsatMailLimiter || createLimiter({ perApp: 5, total: 100, windowMs: 60 * 60 * 1000 });
  app.post("/api/internal/portal/csat-request", async (req, res) => {
    const body = req.body || {};
    const to = typeof body.to === "string" ? body.to.trim().toLowerCase() : "";
    if (!V.isEmail(to)) return badRequest(res, { to: "Ungültige Adresse." });
    const { domain, brandName } = brandInfo();
    if (!validReplyLink(body.link, domain)) return badRequest(res, { link: "Ungültiger Link." });
    if (!validCsatNumber(body.number)) return badRequest(res, { number: "Ungültige Ticketnummer." });
    if (!validCsatSubject(body.subject)) return badRequest(res, { subject: "Ungültiger Betreff." });
    if (!notify.defaultsMap(db, "mail")["tickets.csat_request"]) return res.json({ ok: true, skipped: "abgeschaltet" });
    const wait = portalCsatMailLimiter.check("portal-csat-request", to);
    if (wait) {
      res.setHeader("Retry-After", String(wait));
      return res.status(429).json({ error: `Zu viele Zufriedenheitsabfragen an diese Adresse — bitte in ${wait} s erneut versuchen.` });
    }
    const mail = csatMail({ brandName, link: body.link, number: body.number, subject: body.subject });
    const r = await sendValidated({ app: "portal", to: [to], subject: mail.subject, text: mail.text });
    if (r.ok) return res.json({ ok: true });
    return res.status(r.status || 502).json({ error: "Versand fehlgeschlagen." });
  });

  // Kundenportal Schritt 4: "Einladung senden" je Kontakt in der Kundenakte. Ausgelöst von
  // customers (Auth: CUSTOMERS_INTERNAL_SECRET, dasselbe wie beim Firmenlogo oben), `link` kommt
  // von einem engen Endpunkt im Portal selbst (portal/server.js, POST
  // /api/internal/contacts/:id/invite-link) und wird hier ebenso streng geprüft wie eine Anmeldemail.
  const portalInviteMailLimiter = options.portalInviteMailLimiter || createLimiter({ perApp: 10, total: 300, windowMs: 60 * 60 * 1000 });
  app.post("/api/internal/portal/invite-mail", async (req, res) => {
    const body = req.body || {};
    const to = typeof body.to === "string" ? body.to.trim().toLowerCase() : "";
    if (!V.isEmail(to)) return badRequest(res, { to: "Ungültige Adresse." });
    const wait = portalInviteMailLimiter.check("portal-invite-mail", to);
    if (wait) {
      res.setHeader("Retry-After", String(wait));
      return res.status(429).json({ error: `Zu viele Einladungen an diese Adresse — bitte in ${wait} s erneut versuchen.` });
    }
    const { domain, brandName } = brandInfo();
    if (!validInviteLink(body.link, domain)) return badRequest(res, { link: "Ungültiger Anmeldelink." });
    const mail = inviteMail({ brandName, link: body.link });
    const r = await sendValidated({ app: "portal", to: [to], subject: mail.subject, text: mail.text });
    if (r.ok) return res.json({ ok: true });
    return res.status(r.status || 502).json({ error: "Versand fehlgeschlagen." });
  });

  // Tiefe-Audit A4 (customers, Befund 2): die Adresse eines Portal-Kontakts wurde in der Kundenakte
  // geändert -- die BISHERIGE Adresse erfährt davon (fester Text, kein Link, keine neue Adresse).
  // Rumpf NUR {to}; eigene, enge Mengenbremse wie bei der Einladung.
  const portalAddressMailLimiter = options.portalAddressMailLimiter || createLimiter({ perApp: 5, total: 100, windowMs: 60 * 60 * 1000 });
  app.post("/api/internal/portal/address-changed-mail", async (req, res) => {
    const body = req.body || {};
    const to = typeof body.to === "string" ? body.to.trim().toLowerCase() : "";
    if (!V.isEmail(to)) return badRequest(res, { to: "Ungültige Adresse." });
    const wait = portalAddressMailLimiter.check("portal-address-mail", to);
    if (wait) {
      res.setHeader("Retry-After", String(wait));
      return res.status(429).json({ error: `Zu viele Hinweise an diese Adresse — bitte in ${wait} s erneut versuchen.` });
    }
    const { brandName } = brandInfo();
    const mail = addressChangedMail({ brandName });
    const r = await sendValidated({ app: "portal", to: [to], subject: mail.subject, text: mail.text });
    if (r.ok) return res.json({ ok: true });
    return res.status(r.status || 502).json({ error: "Versand fehlgeschlagen." });
  });

  // DMARC-Sammelberichte für status (lib/dmarc.js): ausgewertete Berichte nach Kennung `after`.
  app.get("/api/internal/dmarc/reports", (req, res) => {
    res.json({ reports: dmarc.listReports(db, { after: req.query.after, limit: req.query.limit }) });
  });

  app.get("/api/internal/company", (req, res) => {
    const { configured, ...company } = getCompany(db);
    // `calendar`: Geschäftszeiten, Bundesland und freie Tage in der Rechenform von
    // client/business-calendar.js — tickets (SLA) und doku (Geschäftszeit-Hinweis) lesen nur sie.
    res.json({ ...company, configured, calendar: BC.fromCompany(company), ...brandInfo() });
  });

  // Bugfix 2026-09-24: einziges Feld statt der ganzen Firma -- das Kundenportal bekommt nie
  // mehr als diese URL (Adresse, Telefon, USt-ID, Signatur bleiben ihm verschlossen).
  app.get("/api/internal/company/privacy-url", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ url: getCompany(db).privacyUrl || null });
  });

  // --- Oberfläche: alle Mitarbeiter ---------------------------------------------------------------
  app.get("/api/me", async (req, res) => {
    const u = await currentUserAsync(req);
    const st = connector.status(db);
    res.json({
      username: u.username,
      name: u.name,
      email: u.email,
      isAdmin: u.isAdmin,
      mailConfigured: st.configured,
      usersModule: fs.existsSync(path.join(__dirname, "routes", "users.js")),
      secretRotation: !!secretRotationLogOf(),
      ...brandInfo(),
    });
  });

  // Eigene Rechte (Reiter „Mein Konto“): was darf ich, und aus welchen Rollen?
  app.get("/api/me/permissions", async (req, res) => {
    const u = await currentUserAsync(req);
    res.json({ isAdmin: !!u.isAdmin, ...roles.effectivePermissions(db, u.username), catalog: roles.CATALOG });
  });

  app.get("/api/me/notifications", async (req, res) => {
    const u = await currentUserAsync(req);
    res.json({ email: u.email, mailConfigured: connector.status(db).configured, events: notify.listForUser(db, u.username), apps: APP_LABELS });
  });

  app.put("/api/me/notifications", async (req, res) => {
    const u = await currentUserAsync(req);
    if (!u.username) return res.status(400).json({ error: "Kein angemeldeter Benutzer." });
    const v = notify.validatePrefChanges(req.body, { allowNull: true });
    if (v.errors) return badRequest(res, v.errors);
    notify.setPrefs(db, u.username, v.value);
    res.json({ events: notify.listForUser(db, u.username) });
  });

  // --- Oberfläche: Admin ----------------------------------------------------------------------------
  // Zur Kontrolle in der Oberfläche: Länderliste und die gesetzlichen Feiertage dieses und des
  // nächsten Jahres im gewählten Bundesland.
  function holidaysPayload(state) {
    const year = new Date().getFullYear();
    return { states: BC.STATES, list: { [year]: BC.holidayList(year, state), [year + 1]: BC.holidayList(year + 1, state) } };
  }
  app.get("/api/company", requireAdmin, (req, res) => {
    const company = getCompany(db);
    res.json({ company, brand: brandInfo(), logo: logoInfo(db), holidays: holidaysPayload(company.holidayState) });
  });

  // Logo des IT-Betriebs (Paket A des Ausbau-Playbooks): Oberfläche + interner Lesepfad für PDFs.
  const sendLogo = (res, logo) => {
    if (!logo) return res.status(404).json({ error: "Kein Logo hinterlegt." });
    res.set("Content-Type", logo.type);
    res.set("Cache-Control", "private, no-cache");
    res.set("X-Content-Type-Options", "nosniff");
    res.send(logo.data);
  };
  app.get("/api/company/logo", requireAdmin, (req, res) => sendLogo(res, getLogo(db)));
  app.get("/api/internal/company/logo", (req, res) => sendLogo(res, getLogo(db)));
  app.put("/api/company/logo", requireAdmin, express.raw({ type: ["image/png", "image/jpeg"], limit: "1100kb" }), (req, res) => {
    const check = checkLogo(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
    if (check.error) return res.status(400).json({ error: check.error });
    saveLogo(db, req.body, check, actorOf(req));
    audit(req, { action: "company.logo", target: "Unternehmen", after: { typ: check.type, breite: check.width, hoehe: check.height } });
    res.json({ logo: logoInfo(db) });
  });
  app.delete("/api/company/logo", requireAdmin, (req, res) => {
    deleteLogo(db, actorOf(req));
    audit(req, { action: "company.logo.delete", target: "Unternehmen" });
    res.json({ logo: logoInfo(db) });
  });

  app.put("/api/company", requireAdmin, (req, res) => {
    const before = getCompany(db);
    // Ältere Oberflächen schicken Feiertagsfelder nicht mit — dann bleiben die gespeicherten.
    const body = { ...(req.body || {}) };
    if (body.holidayState === undefined) body.holidayState = before.holidayState;
    if (body.freeDays === undefined) body.freeDays = before.freeDays;
    const v = V.validateCompany(body);
    if (v.errors) return badRequest(res, v.errors);
    const saved = saveCompany(db, v.value, actorOf(req));
    const { configured: _b, ...b } = before;
    const { configured: _a, ...a } = saved;
    audit(req, { action: "company.update", target: "Unternehmen", before: b, after: a });
    res.json({ company: saved, brand: brandInfo(), holidays: holidaysPayload(saved.holidayState) });
  });

  function mailView() {
    return {
      config: connector.publicConfig(db),
      status: connector.status(db),
      runtime: connector.runtimeStatus(db),
      inboundLockedByEnv: connector.inboundLockedByEnv(),
      ticketsInbound: connector.ticketsInboundState(),
      keyAvailable: connector.keyAvailable(),
      encryption: encryptionView(),
      inboundSkipped: inbound.skippedList(db),
      senderName: getCompany(db).senderName || "",
    };
  }
  // Zustand der Verschlüsselung für die Oberfläche — Zahlen und Key-IDs, nie Schlüsselmaterial.
  function encryptionView() {
    const t = secrets.selfTest(db);
    const { stores, ...inv } = t.inventory;
    return {
      level: t.level,
      locked: t.locked,
      keyAvailable: t.keyAvailable,
      activeKid: t.activeKid,
      retiredKids: t.retiredKids,
      pending: t.pending,
      rotationPending: t.rotationPending,
      inventory: inv,
      messages: t.messages,
      lastRekey: secrets.lastRekey(db),
    };
  }
  const backupDir = () => path.dirname(db.name);
  // Frisch bei tickets nachfragen, ob es den zentralen Eingang annimmt (Sperre „durch Umgebung
  // belegt"). In den Tests aus (SETTINGS_CHECK_TICKETS=0), dort gibt es kein tickets.
  async function refreshTickets() {
    if (process.env.SETTINGS_CHECK_TICKETS === "0") return;
    await connector.refreshTicketsInbound();
  }

  app.get("/api/mail", requireAdmin, async (req, res) => {
    await refreshTickets();
    res.json(mailView());
  });

  app.put("/api/mail", requireAdmin, async (req, res) => {
    await refreshTickets();
    // Sperre wie in doku (Befund 7): passen gespeicherte Geheimnisse zu keinem Schlüssel, ist fast
    // sicher der falsche SETTINGS_ENCRYPTION_KEY gesetzt. Neue Geheimnisse würden dann unter dem
    // falschen Schlüssel landen und nach der Korrektur ihrerseits unlesbar. Nur mit ausdrücklicher
    // Bestätigung („Schlüssel verloren") werden die unlesbaren Werte verworfen und ersetzt.
    const check = secrets.selfTest(db);
    const mailUnreadable = (check.inventory.stores.mail || {}).unreadableFields || [];
    const discard = !!(req.body && req.body.discardUnreadable === true) && mailUnreadable.length > 0;
    const existing = discard ? connector.withoutSecrets(connector.stored(db), mailUnreadable) : connector.stored(db);
    const v = V.validateMailConfig(req.body, existing);
    if (v.errors) return badRequest(res, v.errors);
    if (connector.inboundLockedByEnv() && v.value.inboundToTickets) {
      return badRequest(res, { inboundToTickets: "Der Eingang für den Service Desk ist durch die Umgebung belegt (tickets ruft über TICKETS_IMAP_* selbst ab)." });
    }
    const newSecrets = Object.entries(v.value.secrets).filter(([, val]) => val !== null);
    if (newSecrets.length && !connector.keyAvailable()) {
      return res.status(503).json({ error: "SETTINGS_ENCRYPTION_KEY fehlt auf dem Server — Geheimnisse können nicht gespeichert werden." });
    }
    if (newSecrets.length && mailUnreadable.length && !discard) {
      return res.status(409).json({
        code: "key-mismatch",
        unreadable: mailUnreadable.length,
        error:
          "Gespeicherte Geheimnisse lassen sich mit dem aktuellen Schlüssel nicht entschlüsseln. Es wurde nichts gespeichert — " +
          "sonst lägen neue Geheimnisse unter einem vermutlich falschen Schlüssel. Bitte SETTINGS_ENCRYPTION_KEY prüfen " +
          "(bzw. den alten Schlüssel in SETTINGS_ENCRYPTION_KEYS_RETIRED eintragen).",
      });
    }
    const before = connector.publicConfig(db);
    // Verwerfen ist nicht umkehrbar: vorher eine Kopie (dieselbe Aufbewahrung wie beim Umschlüsseln).
    if (discard) await secrets.backupDb(db, backupDir(), "verwerfen");
    let dropped = [];
    const after = db.transaction(() => {
      if (discard) dropped = secrets.dropUnreadable(db, { actor: actorOf(req), only: "mail" });
      return connector.saveConfig(db, v.value, actorOf(req));
    })();
    audit(req, {
      action: "mail.update",
      target: "E-Mail-Konnektor",
      before,
      after: { ...after, geaenderteGeheimnisse: Object.keys(v.value.secrets), ...(dropped.length ? { verworfeneUnlesbareGeheimnisse: dropped } : {}) },
    });
    res.json(mailView());
  });

  // --- Verschlüsselung der Geheimnisse (Schlüsselrotation) ---------------------------------------
  app.get("/api/secrets", requireAdmin, (req, res) => {
    res.json({ encryption: encryptionView() });
  });

  // „Jetzt umschlüsseln": alle Geheimnisse unter den aktiven Schlüssel. Idempotent, transaktional,
  // vorher eine Kopie der Datenbank (nur wenn es etwas zu tun gibt).
  app.post("/api/secrets/rekey", requireAdmin, async (req, res) => {
    if (!secrets.keyAvailable()) return res.status(503).json({ error: "SETTINGS_ENCRYPTION_KEY fehlt auf dem Server." });
    const r = await secrets.rekeyWithBackup(db, { actor: actorOf(req), backupDir: backupDir() });
    audit(req, {
      action: "secrets.rekey",
      target: "Geheimnisse",
      after: { umgeschluesselt: r.rekeyed, unveraendert: r.unchanged, fehlgeschlagen: r.failed, schluessel: r.activeKid, sicherung: !!r.backup },
    });
    res.json({ result: { rekeyed: r.rekeyed, unchanged: r.unchanged, failed: r.failed, activeKid: r.activeKid, backup: !!r.backup }, encryption: encryptionView() });
  });

  // Übersprungene („giftige") Eingangsmail erneut versuchen: der Zähler wird gelöscht, der nächste
  // Abruf (≤ 60 s) versucht die Mail wieder bis zu dreimal. Die Mail selbst lag die ganze Zeit
  // ungelesen im Postfach.
  app.post("/api/mail/inbound-skipped/retry", requireAdmin, (req, res) => {
    const key = req.body && typeof req.body.key === "string" ? req.body.key : "";
    if (!key || !inbound.retrySkipped(db, key)) return res.status(404).json({ error: "Diese übersprungene Mail ist nicht (mehr) vorhanden." });
    audit(req, { action: "mail.inbound.retry", target: "Mail-Eingang", after: { nachricht: key } });
    res.json(mailView());
  });

  app.post("/api/mail/verify", requireAdmin, async (req, res) => {
    const r = await connector.verify(db, sendDeps);
    audit(req, { action: "mail.verify", target: "E-Mail-Konnektor", after: { ok: r.ok, fehler: r.error || null } });
    res.json({ ...r, view: mailView() });
  });

  app.post("/api/mail/test-send", requireAdmin, async (req, res) => {
    const u = await currentUserAsync(req);
    if (!V.isEmail(String(u.email || "").toLowerCase())) return res.status(400).json({ error: "Für dein Konto ist keine E-Mail-Adresse hinterlegt." });
    const brand = brandInfo().brandName;
    const r = await sendValidated({
      app: "settings",
      to: [u.email.toLowerCase()],
      cc: [],
      subject: `Testmail aus den Einstellungen (${brand})`,
      text: `Guten Tag ${u.name || u.username},\n\ndiese Testmail bestätigt, dass der zentrale E-Mail-Konnektor funktioniert.\n\nGesendet am ${new Date().toLocaleString("de-DE", { timeZone: "Europe/Berlin" })}.`,
      references: [],
      attachments: [],
      signature: true,
    });
    audit(req, { action: "mail.test_send", target: u.email, after: { ok: r.ok, fehler: r.ok ? null : r.error } });
    if (r.ok) return res.json({ ok: true, to: u.email, view: mailView() });
    res.status(r.status === 503 ? 409 : 502).json({ ok: false, error: r.error === "kein-konnektor" ? "Der Konnektor ist nicht vollständig eingerichtet." : r.error, view: mailView() });
  });

  // Vorgaben je Ereignis und Kanal: `mail` wie bisher, `inapp` für den Posteingang der Glocke.
  function defaultsView() {
    const d = notify.defaultsMap(db, "mail");
    const di = notify.defaultsMap(db, "inapp");
    return {
      events: EVENTS.filter((e) => !e.chatOnly).map((e) => ({
        ...e, appLabel: APP_LABELS[e.app] || e.app,
        catalogDefault: e.mail, mail: d[e.event],
        catalogInapp: e.inapp, inapp: di[e.event],
      })),
    };
  }

  app.get("/api/notifications/defaults", requireAdmin, (req, res) => {
    res.json(defaultsView());
  });

  app.put("/api/notifications/defaults", requireAdmin, (req, res) => {
    const v = notify.validatePrefChanges(req.body, { allowNull: false });
    if (v.errors) return badRequest(res, v.errors);
    const before = notify.defaultsSnapshot(db);
    notify.setDefaults(db, v.value, actorOf(req));
    const after = notify.defaultsSnapshot(db);
    audit(req, { action: "notifications.defaults", target: "Benachrichtigungs-Vorgaben", before, after });
    res.json(defaultsView());
  });

  // --- Werkzeuge: Kundenstamm (lib/customers.js) ---------------------------------------------------
  // Nummernkreis, Papierkorb-Frist und Tags des Kundenstamms, zentral gepflegt. Admin prüft settings
  // hier selbst; customers bekommt den echten Nutzer als X-Actor für sein Änderungsprotokoll.
  // Nur bekannte Felder gehen weiter, validiert wird im Kundenstamm (dort lebt die Regel).
  const customers = options.customersClient || createCustomersClient();
  const pick = (body, keys) => Object.fromEntries(keys.filter((k) => body && Object.prototype.hasOwnProperty.call(body, k)).map((k) => [k, body[k]]));
  function relay(res, r) {
    return res.status(r.status).json(r.data);
  }

  app.get("/api/tools/customers", requireAdmin, async (req, res) => {
    const [s, t, f] = await Promise.all([customers.settings(), customers.tags(), customers.fields()]);
    const failed = [s, t, f].find((r) => r.status !== 200);
    if (failed) return relay(res, failed);
    res.json({ settings: s.data, tags: t.data.tags || [], fields: f.data.fields || [] });
  });

  app.put("/api/tools/customers/settings", requireAdmin, async (req, res) => {
    const body = pick(req.body, ["numberPrefix", "trashDays"]);
    const before = await customers.settings();
    const r = await customers.saveSettings(body, actorOf(req));
    if (r.status === 200) {
      const b = before.data || {};
      audit(req, { action: "tools.customers.settings", target: "Kundenstamm", before: { numberPrefix: b.numberPrefix, trashDays: b.trashDays }, after: { numberPrefix: r.data.numberPrefix, trashDays: r.data.trashDays } });
    }
    relay(res, r);
  });

  app.post("/api/tools/customers/tags", requireAdmin, async (req, res) => {
    const r = await customers.createTag(pick(req.body, ["name", "color"]), actorOf(req));
    if (r.status === 201) audit(req, { action: "tools.customers.tag.create", target: `Tag „${r.data.tag.name}“`, after: r.data.tag });
    relay(res, r);
  });

  app.put("/api/tools/customers/tags/:name", requireAdmin, async (req, res) => {
    const r = await customers.updateTag(req.params.name, pick(req.body, ["name", "color"]), actorOf(req));
    if (r.status === 200) audit(req, { action: "tools.customers.tag.update", target: `Tag „${req.params.name}“`, after: r.data.tag });
    relay(res, r);
  });

  app.delete("/api/tools/customers/tags/:name", requireAdmin, async (req, res) => {
    const r = await customers.deleteTag(req.params.name, actorOf(req));
    if (r.status === 200) audit(req, { action: "tools.customers.tag.delete", target: `Tag „${req.params.name}“` });
    relay(res, r);
  });

  app.post("/api/tools/customers/fields", requireAdmin, async (req, res) => {
    const r = await customers.createField(pick(req.body, ["label", "type", "required", "options", "order"]), actorOf(req));
    if (r.status === 201) audit(req, { action: "tools.customers.field.create", target: `Zusatzfeld „${r.data.field.label}“`, after: r.data.field });
    relay(res, r);
  });

  app.put("/api/tools/customers/fields/:id", requireAdmin, async (req, res) => {
    const r = await customers.updateField(req.params.id, pick(req.body, ["label", "type", "required", "options", "order"]), actorOf(req));
    if (r.status === 200) audit(req, { action: "tools.customers.field.update", target: `Zusatzfeld „${r.data.field.label}“`, after: r.data.field });
    relay(res, r);
  });

  app.delete("/api/tools/customers/fields/:id", requireAdmin, async (req, res) => {
    const r = await customers.deleteField(req.params.id, actorOf(req));
    if (r.status === 200) audit(req, { action: "tools.customers.field.delete", target: `Zusatzfeld ${req.params.id}` });
    relay(res, r);
  });

  // --- Ereignis-Rückgrat: Karte „Ereignisse" (Reiter Protokoll) ---------------------------------
  // Zustand der Outbox je App aus dem Kundenstamm (lib/customers.js eventsOverview), dazu die
  // eigene Outbox von settings direkt. „Erneut zustellen" ruft für settings die eigene Outbox,
  // sonst den Kundenstamm, der die App anruft (bzw. für pass/portal die Wiederholung vormerkt).
  app.get("/api/events", requireAdmin, async (req, res) => {
    const [r, local] = await Promise.all([customers.eventsOverview(), settingsEvents.localStatus().catch(() => null)]);
    const own = local ? { app: "settings", label: "Einstellungen", source: local.enabled === false ? "off" : "live", pending: local.pending, dead: local.dead, lastError: local.lastError || null, lastDeadAt: local.lastDeadAt || null, at: Date.now() } : null;
    if (r.status !== 200) return res.json({ ok: false, error: (r.data && r.data.error) || "Kundenstamm nicht erreichbar.", producers: own ? [own] : [], subscriptions: [], rejects: { last24h: 0, items: [] } });
    const producers = (r.data.producers || []).map((p) => (p.app === "settings" && own ? { ...own, retryRequestedAt: p.retryRequestedAt || null } : p));
    res.json({ ok: true, ...r.data, producers });
  });

  app.post("/api/events/retry", requireAdmin, async (req, res) => {
    const target = req.body && typeof req.body.app === "string" ? req.body.app.trim().slice(0, 32) : "";
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(target)) return res.status(400).json({ error: "App fehlt." });
    let result;
    if (target === "settings") {
      result = { status: 200, data: { app: "settings", mode: "direct", revived: await settingsEvents.retryLocal() } };
    } else {
      result = await customers.eventsRetry(target, actorOf(req));
    }
    if (result.status < 300) audit(req, { action: "events.retry", target: `Ereignisse ${target}`, after: { modus: result.data.mode, erneut: result.data.revived ?? null } });
    res.status(result.status).json(result.data);
  });

  app.get("/api/audit", requireAdmin, (req, res) => {
    res.json({ entries: listAudit(db, { limit: req.query.limit, before: req.query.before, action: req.query.action }) });
  });

  // --- Zentrales Protokoll aller Apps (P12, lib/audit-central.js + lib/audit-collector.js) ---------
  // Nur Administratoren: der Rechte-Katalog kennt für settings keine eigenen Rechte (Inventar 18).
  // Prüfen und Exportieren stehen im eigenen Protokoll; die Prüfung ist rein lesend.
  const collector = options.auditCollector || createCollector({ db, usersDirectory: options.usersDirectory || null });
  const centralFilters = (req, res) => {
    const p = auditCentral.parseFilters(req.query);
    if (p.error) {
      badRequest(res, { [p.field]: p.error });
      return null;
    }
    return p.filters;
  };
  app.get("/api/audit/central", requireAdmin, (req, res) => {
    const f = centralFilters(req, res);
    if (f) res.json(auditCentral.list(db, f));
  });
  app.get("/api/audit/central/meta", requireAdmin, async (req, res) => {
    const ids = db.prepare("SELECT DISTINCT customer_central_id AS id FROM audit_central WHERE customer_central_id IS NOT NULL").all().map((r) => r.id);
    const names = new Map();
    if (ids.length) {
      const r = await customers.list();
      if (r.status === 200) for (const c of r.data.customers || []) if (c && c.id) names.set(c.id, c.name || "");
    }
    const apps = db.prepare("SELECT DISTINCT app FROM audit_central ORDER BY app").all().map((r) => r.app);
    res.json({
      ...collector.status(),
      apps,
      customers: ids.map((id) => ({ id, name: names.get(id) || "" })).sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id, "de")),
      retention: auditCentral.retentionSettings(db),
      anchor: auditCentral.latestAnchor(db),
      head: auditCentral.chainHead(db),
      fts: auditCentral.hasFts(db),
      exportMax: auditCentral.EXPORT_MAX,
    });
  });
  app.get("/api/audit/central/export.csv", requireAdmin, (req, res) => {
    const f = centralFilters(req, res);
    if (!f) return;
    const out = auditCentral.exportCsv(db, f);
    const { limit, before, ...filter } = f;
    audit(req, { action: "audit.central.export", target: "Zentrales Protokoll", after: { zeilen: out.rows, gekuerzt: out.truncated, filter } });
    res.set("Cache-Control", "no-store");
    res.type("text/csv; charset=utf-8");
    res.attachment(`protokoll-alle-apps-${auditCentral.berlinDay(Date.now())}.csv`);
    res.send(out.csv);
  });
  app.post("/api/audit/verify", requireAdmin, async (req, res) => {
    const v = await auditCentral.verify(db);
    audit(req, { action: "audit.central.verify", target: "Zentrales Protokoll", after: { ergebnis: v.ok ? "unverändert" : "verändert", zeilen: v.rows, ab: v.firstBrokenId, anker: v.anchors } });
    res.json(v);
  });
  // Endgültig gelöschter Kunde (Paket H1, docs/betrieb/aufbewahrung.md): Details im zentralen
  // Protokoll schwärzen, die Hash-Kette bleibt gültig (sie läuft über detail_sha256). Nur mit
  // Dienst-Token von doku oder dem Kundenstamm (lib/internal-callers.js; die Geheimnis-Matrix oben
  // lässt diesen Pfad nie zu). doku schwärzt nur seine eigene Kopie, der Kundenstamm alle Apps.
  app.post("/api/internal/audit/redact", (req, res) => {
    if (req.serviceAuthVia !== "token" || !req.serviceCaller) return res.status(403).type("text/plain").send("Forbidden");
    const v = auditCentral.validateRedact(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const scope = auditCentral.redactScopeFor(req.serviceCaller);
    const n = auditCentral.redact(db, { customerCentralId: v.value.customerCentralId, app: scope, requestedBy: req.serviceCaller });
    audit({ actor: `dienst:${req.serviceCaller}`, action: "audit.central.redact", target: "Zentrales Protokoll",
      after: { kunde: v.value.customerCentralId, bereich: scope || "alle Apps", geschwaerzt: n } });
    res.json({ redacted: n, scope: scope || "alle" });
  });
  app.post("/api/audit/central/collect", requireAdmin, async (req, res) => {
    const result = await collector.runOnce();
    res.json({ result, ...collector.status() });
  });

  // --- Benutzer & Rechte (Agent B, Vertrag 8) ------------------------------------------------------
  // Eingebunden, sobald die Datei existiert; bis dahin zeigt die Oberfläche einen leeren Zustand.
  const usersRoute = path.join(__dirname, "routes", "users.js");
  if (options.usersRouter || fs.existsSync(usersRoute)) {
    const factory = options.usersRouter || require(usersRoute);
    // Kein `directory` durchreichen: der Router nutzt getDirectory() aus lib/authentik direkt
    // (dessen volle Schnittstelle), lib/directory.js ist nur die schmale notify-Sicht.
    app.use("/api/users", factory({ db, requireAdmin, audit, mail, currentUser }));
  }
  // Rollen (Rechtegruppen): Kippschalter je Recht, Zuordnung zu Nutzern.
  app.use("/api/roles", require("./routes/roles")({
    db, requireAdmin, audit,
    onRolesChanged: (req, info) => settingsEvents.roleChanged({ ...info, actor: actorOf(req) }),
  }));
  // Chat-Kanäle (P14): Teams, Slack, Mattermost, generisch.
  app.use("/api/chat", require("./routes/chat")({ db, requireAdmin, audit, chat, customers }));

  // Exportvorlagen der Abrechnung (Tiefe-Audit A3 Paket 2): Verwaltung für Admins, für tickets
  // intern lesbar — nie mit Geheimnis (routes/billing.js, lib/billing.js).
  // P2: Übertragung als Rechnungsentwurf nach lexoffice/sevDesk (lib/billing-push.js), ohne
  // API-Schlüssel im Demo-Modus. `options.billingFetch` ersetzt fetch in Tests.
  const billingPush = createBillingPush({ db, fetchImpl: options.billingFetch || null });
  app.use("/api/billing", require("./routes/billing")({ db, requireAdmin, audit, push: billingPush }));
  app.get("/api/internal/billing/templates", (req, res) => res.json({ templates: billingTemplates.list(db, { activeOnly: true }) }));
  app.get("/api/internal/billing/templates/:id", (req, res) => {
    const t = billingTemplates.get(db, req.params.id);
    if (!t) return res.status(404).json({ error: "Vorlage nicht gefunden" });
    res.json({ template: t });
  });
  app.post("/api/internal/billing/push", async (req, res) => {
    const b = req.body || {};
    const r = await billingPush.push({ runNo: String(b.runNo || ""), templateId: b.templateId, document: b.document });
    audit({ actor: `tickets:${String(b.actor || "").slice(0, 100)}`, action: "billing.push", target: `Abrechnungslauf ${String(b.runNo || "").slice(0, 20)}`, after: { vorlage: b.templateId, ergebnis: r.error ? "fehler" : "entwurf", demo: !!r.demo, fehler: r.error || null, extern: r.externalId || null } });
    if (r.error) return res.status(r.status || 400).json({ error: r.error, externalId: r.externalId || null });
    res.json(r);
  });
  app.post("/api/internal/billing/cancel", async (req, res) => {
    const r = await billingPush.cancel({ runNo: String((req.body || {}).runNo || "") });
    res.json(r);
  });

  // Microsoft 365: App-Registrierung, Tenant je Kunde, Consent-Rücksprung, interne API für doku.
  require("./routes/m365").register(app, {
    db, requireAdmin, isAdmin, audit, actorOf, customers,
    deps: options.m365Deps || {},
    env: options.env || process.env,
  });

  // System (Paket secret-hygiene): Rotationsstand der Geheimnisse, Aufmerksamkeit für Fällige.
  require("./routes/system").register(app, {
    requireAdmin, directory, logFileOf: secretRotationLogOf, publicBase: settingsPublicBase(),
    isCustomersCaller: (req) => req.serviceCaller === "customers" || (req.serviceAuthVia === "legacy" && serviceAuth.hasLegacySecret(req, customersSecretOf())),
  });

  app.get("*", (req, res) => {
    if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Nicht gefunden" });
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  // Zentrale Fehlerbehandlung: nie err.message an den Client.
  app.use((err, req, res, next) => {
    if (err && err.type === "entity.too.large") return res.status(413).json({ error: "Anfrage zu groß." });
    if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "Ungültiges JSON." });
    console.error("Unhandled route error:", (err && err.stack) || err);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: "Interner Fehler" });
  });

  app.locals.mail = mail;
  app.locals.audit = audit;
  app.locals.db = db;
  app.locals.auditCollector = collector;
  return app;
}

// Beim Start: Selbsttest der Verschlüsselung mit klarer Meldung im Log, danach die Umschlüsselung
// ausstehender Werte (nach einer Rotation: alter Schlüssel in SETTINGS_ENCRYPTION_KEYS_RETIRED,
// neuer in SETTINGS_ENCRYPTION_KEY, Neustart — fertig). Bei „error" (kein Schlüssel oder keiner
// der gespeicherten Werte lesbar) wird nichts umgeschlüsselt; der Dienst läuft weiter, die
// Oberfläche zeigt den Zustand und sperrt das Speichern neuer Geheimnisse.
async function startupEncryption(db) {
  const t = secrets.selfTest(db);
  const inv = t.inventory;
  const head = `Selbsttest Verschlüsselung: aktiver Schlüssel ${t.activeKid || "FEHLT"}, ${t.retiredKids.length} frühere, ` +
    `${inv.total} Geheimniswert(e) (${inv.active} aktuell, ${inv.retired} früherer Schlüssel, ${inv.legacy} Altformat, ${inv.unreadable} unlesbar)`;
  if (t.level === "ok") for (const m of [`${head} — in Ordnung.`, ...t.messages]) console.log(m);
  else for (const m of [head, ...t.messages]) console.error(`VERSCHLUESSELUNG: ${m}`);
  // Nur nach einer echten Rotation (Werte, die allein ein früherer Schlüssel öffnet). Reine
  // v1-Altwerte unter dem aktiven Schlüssel bleiben stehen, bis rotiert oder der Knopf gedrückt
  // wird — so kann ein Rückschritt auf den Code vor 2026-09-26 sie weiter lesen.
  if (t.level === "error" || t.rotationPending === 0) return null;
  const r = await secrets.rekeyWithBackup(db, { actor: "system:start", backupDir: path.dirname(db.name) });
  const line = `Umschlüsselung beim Start: ${r.rekeyed} umgeschlüsselt, ${r.unchanged} unverändert, ${r.failed} nicht lesbar (aktiver Schlüssel ${r.activeKid}).`;
  if (r.failed) console.error(`VERSCHLUESSELUNG: ${line}`);
  else console.log(line);
  return r;
}

function start() {
  process.on("unhandledRejection", (err) => {
    console.error("Unhandled rejection (request failed, service kept running):", err);
  });
  const app = createApp();
  startupEncryption(app.locals.db).catch((err) => console.error("VERSCHLUESSELUNG: Startschritt fehlgeschlagen:", err.message));
  // Ereignis-Rückgrat (2026-10-01): Outbox für user.role_changed (lib/settings-events.js).
  settingsEvents.start(app.locals.db, { publicBase: process.env.SETTINGS_PUBLIC_URL || `https://settings.${process.env.DOMAIN || "localhost"}` });
  // Zentraler Mail-Eingang für den Service Desk (läuft nur, wenn in der Oberfläche eingeschaltet;
  // die Prüfung passiert in jedem Takt neu, ein Umschalten braucht keinen Neustart).
  inbound.startPolling(app.locals.db, { audit: app.locals.audit });
  dmarc.startPolling(app.locals.db);
  // Zentrales Protokoll: jede Minute aus allen Apps abholen, danach Tagesanker/Aufbewahrung.
  app.locals.auditCollector.start();
  const PORT = Number(process.env.PORT) || 3000;
  return app.listen(PORT, () => console.log(`settings listening on ${PORT}`));
}

if (require.main === module) start();

module.exports = { createApp, start, startupEncryption, authUser, headerUtf8 };
