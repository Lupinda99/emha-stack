// customer-exit — Baustein „Ausweg für Endkunden“ (Design-Welle 4, TX-10).
// Eine serverseitig gerenderte Endkunden-Seite, die in einer Sackgasse endet („Link nicht mehr gültig“),
// bekommt hier den Block mit dem nächsten Schritt: den Satz „Bitten Sie den Absender um einen neuen Link.“,
// die Firmendaten (Telefon als tel-Link, E-Mail als mailto-Link) und — nur wenn das Kundenportal
// eingerichtet ist — „Zum Kundenportal“. Gedacht für share (lib/render.js) und pass (server.js).
//
//   const { createCustomerExit } = require("@emha/stack-core/customer-exit");
//   const exit = createCustomerExit({ app: "share" });          // einmal je Prozess
//   exit.warm();                                                // beim Start: erste Seite wartet nicht
//   …
//   const block = await exit.html();                            // nie ein Fehler, nie länger als timeoutMs
//   res.send(invalidPage({ reason, exitHtml: block }));         // der Block steht UNTER der Begründung
//
// Die Firmendaten kommen aus settings (GET /api/internal/company/portal-public: name, phone, email —
// settings bleibt die einzige Quelle) über serviceFetch (Dienst-Token, Allowlist
// settings/lib/internal-callers.js). Grundsatz wie stack-company: nie werfen, nie warten lassen.
//   - Zeitgrenze (Vorgabe 1,5 s) gilt für den ganzen Abruf; die Seite hängt nie am Abruf.
//   - Zwischengespeichert: 5 Minuten bei Erfolg, 1 Minute nach einem Fehlschlag (so bremst ein
//     ausgefallenes settings nicht jede Seite aus); ein älterer Stand bleibt bei Fehlschlag gültig. Ist der
//     Stand abgelaufen, bekommt die Seite ihn trotzdem sofort, der neue kommt im Hintergrund — nur die
//     allererste Seite nach dem Start (ohne warm()) wartet auf den Abruf.
//   - Ohne Dienst-Schlüssel (canCall("settings") ist falsch), bei 403/404 oder Netzfehler: ohne Firmendaten,
//     nur der Satz. Nichts davon ist für den Besucher sichtbar.
//   - Jeder Wert wird einzeln geprüft (Telefon: Ziffern und übliche Trennzeichen, zu lange Werte fallen
//     weg statt gekürzt zu werden) und HTML-escaped ausgegeben; keine Inline-Skripte oder -Styles —
//     die Klassen .exit-help* stehen in shared/tokens.css.
//   - Das Protokoll nennt höchstens einen Fehlercode (alle 10 Minuten einmal), nie Adressen, Token
//     oder Antwortinhalte.
"use strict";
const serviceAuth = require("./service-auth");

const SENTENCE = "Bitten Sie den Absender um einen neuen Link.";
const OK_TTL_MS = 5 * 60 * 1000;
const FAIL_TTL_MS = 60 * 1000;
const TIMEOUT_MS = 1500;
const WARN_EVERY_MS = 10 * 60 * 1000;
const PATH = "/api/internal/company/portal-public";

const EMPTY = Object.freeze({ name: null, phone: null, email: null });
const DOMAIN_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const PHONE_RE = /^\+?[0-9(][0-9 ()/.\-]*$/;
// Lokaler Teil bewusst eng (keine ? # % & / = …): der Wert landet in einem mailto:-Link, ein „?“ hängte dort
// sonst Kopfzeilen (cc, subject) an.
const MAIL_RE = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Reiner Text einer Zeile: Steuerzeichen und Mehrfach-Leerraum weg, zu lang → gekürzt (nur der Name).
function cleanName(value, max = 120) {
  const s = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";
  return s ? s.slice(0, max) : null;
}
// Telefon wird zum tel:-Link: eine zu lange oder fremde Eingabe fällt weg (nie kürzen — falsche Nummer).
function cleanPhone(value) {
  const s = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return s && s.length <= 60 && PHONE_RE.test(s) ? s : null;
}
function cleanMail(value) {
  const s = typeof value === "string" ? value.trim() : "";
  return s && s.length <= 120 && MAIL_RE.test(s) ? s : null;
}
function telHref(phone) {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

// Antwort von settings → die drei Felder, einzeln geprüft. Alles Fremde bleibt draußen.
function companyOf(data) {
  const d = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  return { name: cleanName(d.name), phone: cleanPhone(d.phone), email: cleanMail(d.email) };
}

// Adresse des Kundenportals aus der Umgebung (Whitelabel: nie ein Hostname im Code). Eine ausdrücklich
// übergebene Adresse (Option portalUrl) muss http(s) sein; ohne beides gibt es keinen Link.
function portalUrlOf({ portalUrl, env }) {
  if (typeof portalUrl === "string" && portalUrl) {
    const s = portalUrl.trim().replace(/\/+$/, "");
    return s.length <= 300 && /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : "";
  }
  const domain = String((env && env.DOMAIN) || "").trim();
  return DOMAIN_RE.test(domain) ? `https://portal.${domain}` : "";
}

/** Der Block als HTML. `company` aus companyOf (oder leer), `portalUrl` leer = ohne Portal-Link.
 *  Alles escaped; ohne Firmendaten bleibt nur der Satz. */
function renderExit({ company = EMPTY, portalUrl = "", sentence = SENTENCE } = {}) {
  const c = companyOf(company);
  const rows = [];
  if (c.phone) rows.push(`<li><span class="exit-help-key">Telefon</span> <a href="${escapeHtml(telHref(c.phone))}">${escapeHtml(c.phone)}</a></li>`);
  if (c.email) rows.push(`<li><span class="exit-help-key">E-Mail</span> <a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a></li>`);
  const parts = [`<p class="exit-help-lead">${escapeHtml(sentence)}</p>`];
  if (rows.length) {
    const head = c.name ? `Oder wenden Sie sich direkt an ${escapeHtml(c.name)}:` : "Oder wenden Sie sich direkt an uns:";
    parts.push(`<div class="exit-help-contact"><p class="exit-help-title">${head}</p><ul class="exit-help-list">${rows.join("")}</ul></div>`);
  } else if (c.name) {
    parts.push(`<p class="exit-help-title">${escapeHtml(c.name)}</p>`);
  }
  if (portalUrl) parts.push(`<p class="exit-help-portal"><a class="btn btn-ghost" href="${escapeHtml(portalUrl)}">Zum Kundenportal</a></p>`);
  return `<div class="exit-help">${parts.join("")}</div>`;
}

function createCustomerExit({
  app = "",
  baseUrl, // Vorgabe: SETTINGS_URL bzw. http://settings:3000 (serviceFetch)
  fetchImpl, // Ersatz für fetch (Tests)
  env = process.env,
  portalUrl, // Vorgabe: https://portal.<DOMAIN>, wenn serviceAuth.canCall("portal")
  ttlMs = OK_TTL_MS,
  failTtlMs = FAIL_TTL_MS,
  timeoutMs = TIMEOUT_MS,
  now = () => Date.now(),
  log = console,
} = {}) {
  let cache = null; // { at, retryAt, data }
  let inflight = null;
  let lastReason = null;
  let lastWarn = 0;

  function warn(reason) {
    lastReason = reason;
    const t = now();
    if (lastWarn && t - lastWarn < WARN_EVERY_MS) return;
    lastWarn = t;
    try { log.warn(`customer-exit${app ? ` (${app})` : ""}: Firmendaten nicht abrufbar (${reason}) — die Seite zeigt nur den Hinweissatz.`); } catch { /* nie werfen */ }
  }

  async function load() {
    if (!serviceAuth.canCall("settings", env)) return { ok: false, reason: "nicht-eingerichtet" };
    try {
      const res = await serviceAuth.serviceFetch("settings", baseUrl ? `${String(baseUrl).replace(/\/+$/, "")}${PATH}` : PATH, {
        iss: app || undefined,
        env,
        headers: { accept: "application/json" },
        timeoutMs,
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      });
      if (!res || !res.ok) return { ok: false, reason: `http-${res && res.status}` };
      return { ok: true, data: companyOf(await res.json().catch(() => null)) };
    } catch (err) {
      return { ok: false, reason: err && /abort|timeout/i.test(`${err.name} ${err.message}`) ? "zeitueberschreitung" : "nicht-erreichbar" };
    }
  }

  // Ein Abruf endet spätestens nach timeoutMs + 250 ms — auch wenn ein fetch-Ersatz das Abbruchsignal
  // überhört. Sonst bliebe `inflight` für immer offen und jede Seite wartete erneut bis zur Zeitgrenze.
  async function loadBounded() {
    let timer = null;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: "zeitueberschreitung" }), timeoutMs + 250);
      if (typeof timer.unref === "function") timer.unref();
    });
    try {
      return await Promise.race([load(), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  function refresh() {
    if (inflight) return inflight;
    inflight = (async () => {
      const t = now();
      const r = await loadBounded();
      if (r.ok) {
        cache = { at: t, retryAt: t + ttlMs, data: r.data };
        lastReason = null;
      } else {
        // Älterer Stand bleibt gültig; ohne ihn: leer. Erst nach failTtlMs neu versuchen.
        cache = { at: cache ? cache.at : t, retryAt: t + failTtlMs, data: cache ? cache.data : EMPTY };
        if (r.reason !== "nicht-eingerichtet") warn(r.reason);
        else lastReason = r.reason;
      }
      return cache.data;
    })().finally(() => { inflight = null; });
    return inflight;
  }

  /** Firmendaten (name, phone, email; je null, wenn unbekannt). Wirft nie. Gibt es schon einen (auch
   *  abgelaufenen) Stand, kommt er sofort und der neue wird im Hintergrund geholt; nur der allererste
   *  Abruf wartet, höchstens timeoutMs + 250 ms. */
  async function company() {
    if (cache) {
      if (now() >= cache.retryAt) refresh().catch(() => {});
      return cache.data;
    }
    try {
      return await refresh();
    } catch {
      return EMPTY;
    }
  }

  /** Der Block als HTML-Text (escaped). Wirft nie; im Zweifel nur der Satz. */
  async function html() {
    let data = EMPTY;
    try { data = await company(); } catch { /* nur der Satz */ }
    let portal = "";
    try { portal = serviceAuth.canCall("portal", env) ? portalUrlOf({ portalUrl, env }) : ""; } catch { /* ohne Portal-Link */ }
    return renderExit({ company: data, portalUrl: portal });
  }

  /** Beim Start aufrufen: holt die Firmendaten im Hintergrund, damit die erste Seite nicht wartet. */
  function warm() {
    refresh().catch(() => {});
  }

  function status() {
    return { cachedAt: cache ? cache.at : null, lastReason };
  }

  return { html, company, refresh, warm, status };
}

module.exports = { createCustomerExit, renderExit, companyOf, portalUrlOf, SENTENCE, PATH };
