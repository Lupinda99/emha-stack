require("@emha/stack-core/log-scrub").install(); // Log-Wächter vor allem anderen (docs/betrieb/secrets.md)
// pass.emha.app — password/passphrase generator (static, see public/) plus the Einmal-
// Geheimnis-Link, which is what turns this into a real backend. Trust boundary: /api/* is only
// ever reached through Caddy's forward_auth on pass.emha.app — only logged-in staff can create,
// list or revoke a link. The public /s/:id and /s/:id/reveal routes are DELIBERATELY exempted
// from forward_auth in the Caddyfile (matched and routed around it, same pattern as share's
// /d/*) — a recipient with no emha.app account has to be able to open the link. What makes that
// safe: the id is 192 bits of crypto.randomBytes, unguessable and never enumerable; the server
// only ever stores AES-GCM ciphertext — the key lives solely in the link's URL fragment and is
// never sent in any request, so this process can decrypt nothing even if it wanted to; every
// link has a hard expiry, a read-count budget, and an optional passphrase with a rate-limited
// attempt cap; and GET /s/:id never consumes a read (so a Teams/Outlook/Slack link-preview bot
// can't silently burn a single-read link before the real recipient opens it).
// Eigenes Kundenstamm-Geheimnis dieses Dienstes (Ereignis-Rückgrat 2026-10-01, Muster der
// Härtung 2026-09-26): vor allen anderen Modulen, damit der Versand der Ereignisse an customers
// umgestempelt wird (lib/customers-caller.js; legt zugleich die Identität für Dienst-Tokens fest).
require("@emha/stack-core/customers-caller").install({ app: "pass" });
// Dienst-Tokens (Paket service-auth 2026-10-01): eigene Identität (pass ruft settings für Rechte).
const serviceAuth = require("@emha/stack-core/service-auth");
serviceAuth.configure({ app: "pass" });
const express = require("express");
const crypto = require("crypto");
const path = require("path");

const { getDb } = require("./lib/db");
const secrets = require("./lib/secrets");
const passEvents = require("./lib/pass-events");
const { rateLimiter } = require("./lib/ratelimit");
const { wrapRouteMethods, errorHandler } = require("@emha/stack-core/route-safety");
const { createHibpLookup, createHibpHandler } = require("./lib/hibp");
const { RULES: PERM_RULES, guard: perms } = require("./lib/permissions");
const { headerUtf8, appLock, pageTitle, sendNotFoundPage } = require("@emha/stack-core/http");
const { createCustomerExit } = require("@emha/stack-core/customer-exit");

const DOMAIN = process.env.DOMAIN || "localhost";
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;

// Ausweg für Endkunden (TX-10): ein verbrauchter, abgelaufener oder zurückgezogener Link endet nicht in einer
// Sackgasse, sondern nennt den nächsten Schritt (Satz, Firmendaten aus settings, Kundenportal). Fail-soft: ohne
// Antwort von settings bleibt nur der Satz, die Seite hängt nie am Abruf; warm() holt die Daten schon beim Start.
const customerExit = createCustomerExit({ app: "pass" });
customerExit.warm();

const app = express();

// Pfad-Wächter: /API/… und prozentkodierte Buchstaben/Ziffern im Pfad abweisen (stack-core/http.js).

app.use(require("@emha/stack-core/http").apiPathGuard());

// CSRF-Sperre (Audit-Nachprüfung 2026-12-02, B4/B5): das SSO-Cookie gilt für die ganze Basisdomain,

// eine Kundenseite unter *.sites.<domain> ist „same-site“ und könnte sonst schreibende Anfragen mit

// dem Cookie eines Mitarbeiters auslösen. Dienst-Aufrufe ohne Browser-Kopfzeilen gehen durch.

app.use(require("@emha/stack-core/same-origin").sameOriginGuard);
const db = getDb();
// Ereignis-Rückgrat (2026-10-01): secret.viewed beim Abruf eines Einmal-Geheimnisses (lib/pass-events.js).
passEvents.start(db);

// Siehe lib/route-safety.js: leitet eine abgelehnte Zusage aus einem async-Handler an die
// Fehler-Middleware am Dateiende weiter, statt die Anfrage haengen zu lassen. Synchrone Handler
// — also auch /s/:id/reveal mit dem unterbrechungsfreien Lese-und-Loesch-Block von
// secrets.reveal() — bleiben unveraendert synchron.
wrapRouteMethods(app);

// Unauthenticated liveness probe for Docker's healthcheck (runs from inside the container via
// localhost, never reachable from outside it) — registered before the internal-secret gate so
// it does not need X-Internal-Auth.
app.get("/healthz", (req, res) => res.status(200).send("ok"));

const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
if (!INTERNAL_SECRET) {
  console.error("pass: PASS_INTERNAL_SECRET ist nicht gesetzt — jede Anfrage wird mit 403 abgelehnt, bis das nachgeholt wird.");
}
// App-Sperre (Caddy → pass): dauerhaft das Geheimnis INTERNAL_SECRET, kein Dienst-Token.
app.use(appLock(INTERNAL_SECRET));
app.set("trust proxy", true);
app.use(express.json({ limit: "256kb" }));
// Rechte aus den Rollen der Einstellungen (lib/permissions.js, Rechte-Katalog 2026-09-26) — vor
// allen Routen; fail-closed: ohne Auskunft von settings (nach Cache) 503 statt Standardrechten.
app.use(perms.middleware(PERM_RULES));
// HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));

function authUser(req) {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  return {
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email") || headerUtf8(req, "X-Authentik-Username"),
    // Stabile Authentik-UID zusaetzlich zur E-Mail (Re-Audit R4, Paket pass-1): die E-Mail allein
    // verwaist "eigene" Links, wenn sich die Adresse in Authentik aendert (Bug aus dem Re-Audit).
    uid: req.header("X-Authentik-Uid") || "",
    // Delegiertes „alle Links sehen/widerrufen“ regeln seit dem Rechte-Katalog 2026-09-26 die
    // Rechte pass.alle-sehen und pass.fremde-verwalten (lib/permissions.js); admins dürfen alles.
    isAdmin: groups.includes("admins"),
  };
}

// Aktionskatalog für den Assistenten (Paket P5). Liegt hinter der App-Sperre oben — das ist das
// Geheimnis, das Caddy für jeden angemeldeten pass-Nutzer stempelt, kein Dienst-Geheimnis. Der
// Inhalt ist statisch (Titel, Pfad, keine Felder) und damit harmlos. pass kennt kein
// Fan-out-Geheimnis und ist bewusst von den übrigen Apps getrennt, customers sammelt diesen Katalog
// daher (noch) nicht ein. Die Datei steht bereit, falls das einmal gewollt ist (dann genügt ein
// Geheimnis in der compose-Datei und eine frühe Route wie in labels).
const ASSISTANT_CATALOG = require("./lib/assistant-catalog");
app.get("/api/internal/assistant-catalog", (req, res) => {
  res.json({ app: ASSISTANT_CATALOG.APP, actions: ASSISTANT_CATALOG.ACTIONS });
});

app.get("/api/me", async (req, res) => {
  const u = authUser(req);
  // Rechte für die Oberfläche (ausblenden/deaktivieren); geprüft wird im Server.
  // uid: der lokale Verlauf (public/lib/history.js bindOwner) gehört an das Konto, nicht ans Gerät.
  res.json({ name: u.name, email: u.email, uid: u.uid, isAdmin: u.isAdmin, ...(await perms.summary(req)) });
});

app.post("/api/secrets", (req, res) => {
  const { ciphertext, iv, ttl, maxReads, passphrase, label } = req.body || {};
  if (typeof ciphertext !== "string" || !ciphertext || typeof iv !== "string" || !iv) {
    return res.status(400).json({ error: "ciphertext/iv fehlen." });
  }
  if (!secrets.TTL_MS[ttl]) return res.status(400).json({ error: "Ungültige Gültigkeitsdauer." });
  // Eigener, ablehnender Schritt vor dem Persistieren (Bauregel 16, Re-Audit R4 Paket pass-1):
  // die Bezeichnung ist im UI Pflicht, damit "Meine Links" mehr ist als eine Liste von IDs.
  const labelCheck = secrets.validateLabel(label);
  if (!labelCheck.ok) return res.status(400).json({ error: labelCheck.error });
  const user = authUser(req);
  const result = secrets.createSecret(db, {
    ciphertext,
    iv,
    ttl,
    maxReads,
    passphrase: typeof passphrase === "string" && passphrase ? passphrase : undefined,
    label: labelCheck.value,
    createdBy: user.email || "unbekannt",
    createdByUid: user.uid || undefined,
  });
  res.json({
    id: result.id,
    expiresAt: result.expiresAt,
    maxReads: result.maxReads,
    hasPassphrase: result.hasPassphrase,
    url: `${req.protocol}://${req.get("host")}/s/${result.id}`,
  });
});

app.get("/api/secrets", async (req, res) => {
  const user = authUser(req);
  // „isAdmin“ heißt in lib/secrets.js „alle sehen“ — das ist jetzt das Recht pass.alle-sehen.
  const all = await perms.has(req, "pass.alle-sehen");
  // Optionaler Statusfilter fuer "Meine Links" (Re-Audit R4, Paket pass-1) -- ein unbekannter Wert
  // ergibt einfach eine leere Liste statt eines Fehlers, dasselbe Verhalten wie ein Filter, der
  // gerade nichts trifft.
  const status = typeof req.query.status === "string" && req.query.status ? req.query.status : undefined;
  const items = secrets.listActive(db, { createdBy: user.email, createdByUid: user.uid || undefined, isAdmin: all, status }).map((s) => ({
    ...s,
    url: `${req.protocol}://${req.get("host")}/s/${s.id}`,
  }));
  res.json({ items });
});

// Passwort-Pruefer: HIBP-Abgleich per k-Anonymity (siehe lib/hibp.js). Nur ein 5-Zeichen-
// Hash-Praefix kommt hier an; 60 Abfragen je Nutzer und Minute reichen fuer Tippen mit
// Verzoegerung und bremsen einen Massenabgleich.
const hibpLimiter = rateLimiter({ windowMs: 60000, max: 60, keyFn: (req) => headerUtf8(req, "X-Authentik-Username") || authUser(req).email });
app.get("/api/hibp/:prefix", hibpLimiter, createHibpHandler({ lookup: createHibpLookup() }));

app.delete("/api/secrets/:id", async (req, res) => {
  const user = authUser(req);
  // „isAdmin“ heißt in lib/secrets.js „fremde widerrufen“ — das ist jetzt pass.fremde-verwalten.
  const foreign = await perms.has(req, "pass.fremde-verwalten");
  const result = secrets.revoke(db, req.params.id, { createdBy: user.email, createdByUid: user.uid || undefined, isAdmin: foreign });
  if (result.status === 409) return res.status(409).json({ error: `Der Link ist nicht mehr aktiv (${result.current}) und kann nicht widerrufen werden.`, status: result.current });
  if (!result.ok) return res.status(result.status).json({ error: result.status === 403 ? "Nur eigene Links können widerrufen werden — Links anderer nur mit dem Recht „Einmal-Links anderer widerrufen“." : "Nicht gefunden." });
  res.status(204).end();
});


function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Plain server-rendered landing page — the one page on the whole stack a non-staff recipient
// will open, so (like share's /d/:token) it has to work with no login, no account menu, no
// assistant widget. Unlike share's download page it does need a little JS (reveal.js): the
// decryption key lives only in the URL fragment, which never reaches this server at all, so
// only the browser can turn the ciphertext this page's script fetches into the actual secret.
// exitHtml: fertiger Ausweg-Block (nur bei invalid), schon entschärftes Markup aus @emha/stack-core/customer-exit.
function landingPage({ invalid, id, hasPassphrase, expiresAt, exitHtml = "" }) {
  const body = invalid
    ? `
      <div class="center">
        <div class="icon-big"><svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg></div>
        <h1>Link nicht mehr gültig</h1>
        <p class="sub">Dieses Geheimnis wurde bereits vollständig abgerufen, ist abgelaufen oder wurde zurückgezogen.</p>
      </div>
      ${exitHtml}`
    : `
      <div class="center" id="reveal-start">
        <div class="icon-big"><svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path><circle cx="12" cy="16" r="1.5"></circle></svg></div>
        <h1>Jemand hat Ihnen ein Geheimnis geschickt</h1>
        <p class="sub">Es wird erst hier in Ihrem Browser entschlüsselt — der Server sieht den Inhalt nie.<br>Gültig bis ${escapeHtml(new Date(expiresAt).toLocaleString("de-DE", { timeZone: "Europe/Berlin" }))} Uhr (deutsche Zeit).</p>
        ${hasPassphrase ? `<input type="password" id="reveal-passphrase" placeholder="Zusätzliche Passphrase" class="pw-input" autofocus>` : ""}
        <p class="pw-error" id="reveal-error" hidden></p>
        <button type="button" class="btn btn-primary" id="reveal-btn">Geheimnis anzeigen</button>
      </div>
      <div class="center hidden" id="reveal-result">
        <p class="sub" id="reveal-meta"></p>
        <div class="input-with-actions">
          <input type="password" id="reveal-value" class="mono" readonly>
          <button type="button" class="btn-icon" id="reveal-eye-btn" title="Anzeigen" aria-label="Geheimnis anzeigen"></button>
          <button type="button" class="btn-icon" id="reveal-copy-btn" title="Kopieren" aria-label="Geheimnis kopieren"></button>
        </div>
      </div>
      <div id="reveal-root" data-id="${escapeHtml(id)}" hidden></div>`;
  return `<!doctype html>
<html lang="de" data-formal data-no-title>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(pageTitle(invalid ? "Link nicht mehr gültig" : "Geheimnis", BRAND_NAME))}</title>
<link rel="stylesheet" href="/shared/tokens.css">
<link rel="stylesheet" href="/shared/branding/brand.css">
<link rel="icon" type="image/svg+xml" href="/shared/branding/favicon.svg">
<style>
  body { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: var(--space-4); }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: var(--space-6); width: 100%; max-width: 420px; }
  .center { text-align: center; }
  .icon-big { display: flex; justify-content: center; margin-bottom: 0.6rem; color: var(--text); }
  h1 { font-size: 1.15rem; margin: 0 0 0.3rem; word-break: break-word; }
  .sub { color: var(--muted); font-size: 0.88rem; margin: 0 0 1.2rem; }
  .btn { width: 100%; margin-top: 0.4rem; cursor: pointer; font-family: inherit; font-size: 0.95rem; font-weight: 600; padding: 0.7rem 1.1rem; border-radius: var(--radius-sm); border: none; }
  .btn-primary { background: var(--accent-solid); color: white; }
  .btn-primary:hover { background: var(--accent-solid-hover); }
  .btn-ghost { background: transparent; border: 1px solid var(--border); color: var(--text); }
  .pw-input { width: 100%; box-sizing: border-box; font-family: inherit; font-size: 0.95rem; padding: 0.6rem 0.7rem; border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--bg); color: var(--text); margin-bottom: 0.8rem; }
  .pw-error { color: var(--danger); font-size: 0.82rem; margin: 0 0 0.6rem; }
  .pw-error:empty { display: none; }
  .input-with-actions input { font-family: var(--font-mono); font-size: 1rem; }
  .hidden { display: none; }
  footer { text-align: center; margin-top: var(--space-5); color: var(--muted); font-size: 0.75rem; }
</style>
</head>
<body>
  <div class="card">
    ${body}
    <footer>${escapeHtml(BRAND_NAME)}</footer>
  </div>
  ${invalid ? "" : `<script src="/shared/icons.js"></script><script src="/shared/dialog.js"></script><script src="/shared/copy.js"></script><script src="/lib/crypto-envelope.js"></script><script src="/reveal.js"></script>`}
</body>
</html>`;
}

const publicLimiter = rateLimiter({ windowMs: 60000, max: 30 });

// Eine Kennung, die der Form nach nie eine war (Leerzeichen, Umlaute, zu lang): wie jeder unbekannte Pfad "gibt es nicht"
// (404, Seite ohne Ausweg wie bei share). Wohlgeformte Kennungen werden unten gleich beantwortet, ob es sie gab oder nicht.
const OPAQUE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

app.get("/s/:id", publicLimiter, async (req, res) => {
  if (!OPAQUE_ID_RE.test(req.params.id)) return sendNotFoundPage(res, { customer: true, brandName: BRAND_NAME });
  const p = secrets.preview(db, req.params.id);
  res.set("X-Robots-Tag", "noindex, nofollow");
  if (p) return res.send(landingPage({ id: req.params.id, hasPassphrase: p.hasPassphrase, expiresAt: p.expiresAt }));
  // Unbekannt, verbraucht, abgelaufen und zurückgezogen sehen von außen gleich aus (nichts verrät, ob es den Link je gab).
  let exitHtml = "";
  try {
    exitHtml = await customerExit.html();
  } catch {
    exitHtml = "";
  }
  res.send(landingPage({ invalid: true, exitHtml }));
});

app.post("/s/:id/reveal", publicLimiter, (req, res) => {
  // Nur ein String ist eine Passphrase — ein Objekt/Array liess scryptSync werfen (500, ohne dass
  // der Fehlversuch gezaehlt wurde); jetzt zaehlt es als falsche Eingabe.
  const passphrase = req.body && typeof req.body.passphrase === "string" ? req.body.passphrase : undefined;
  const result = secrets.reveal(db, req.params.id, passphrase);
  if (!result.ok) {
    return res.status(result.reason === "wrong_passphrase" ? 401 : 410).json({ error: result.reason });
  }
  // Nach dem Abruf (Zähler/consumed_at stehen schon): nur Hash der Kennung, Bezeichnung, Zähler.
  passEvents.viewed(db.prepare("SELECT id, label, read_count, max_reads, consumed_at FROM secrets WHERE id = ?").get(req.params.id));
  res.json({ ciphertext: result.ciphertext, iv: result.iv });
});

// Zentrale Fehler-Middleware, als letztes registriert. Gibt nie etwas aus dem Fehlerobjekt
// heraus — hier besonders wichtig: nichts darf auf ein Geheimnis, seine Existenz oder die Zahl
// der Fehlversuche schliessen lassen (siehe lib/route-safety.js).
app.use(errorHandler);

// Letztes Netz fuer eine Ablehnung ausserhalb jeder Anfrage (Aufraeumjob, verirrte Zusage).
// Unter Node >= 15 beendet eine unbehandelte Ablehnung sonst den Prozess.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection (outside any request, service kept running):", err);
});

// Same TTL-sweep pattern as share/server.js — periodic cleanup rather than deleting only at
// read-time, so an expired link with nobody ever revisiting it doesn't linger.
setInterval(() => secrets.sweepExpired(db), 10 * 60 * 1000);

app.listen(3000, () => console.log("pass listening on 3000"));
