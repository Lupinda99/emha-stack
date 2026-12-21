const app = document.getElementById("app");

// Seitentitel je Ansicht (AX-07): "<Überschrift> · Anmeldung · <Marke>", nachgeführt nach jedem Rendern.
// Ladeanzeigen haben keine Überschrift und lassen den Titel stehen.
const APP_TITLE = "Anmeldung";
// Überschriften, die nur den App-Namen wiederholen („Anmelden · Anmeldung" las sich doppelt).
const SAME_AS_APP = new Set([APP_TITLE, "Anmelden"]);
function syncTitle() {
  const h1 = app.querySelector("h1");
  const heading = h1 ? h1.textContent.replace(/\s+/g, " ").trim() : "";
  if (!heading) return;
  const brand = (window.stack && window.stack.name) || "";
  document.title = [SAME_AS_APP.has(heading) ? "" : heading, APP_TITLE, brand !== APP_TITLE ? brand : ""].filter(Boolean).join(" · ");
}
new MutationObserver(syncTitle).observe(app, { childList: true });

// Touch-Geräte: kein automatischer Fokus. Ein Fokus per Skript öffnet dort weder Tastatur noch die
// Autofill-Leiste, und der erste Tipp auf das schon fokussierte Feld bleibt dann ohne Wirkung.
const TOUCH_ONLY = !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);

function el(html) {
  const div = document.createElement("div");
  div.innerHTML = html.trim();
  if (TOUCH_ONLY) div.querySelectorAll("[autofocus]").forEach((n) => n.removeAttribute("autofocus"));
  return div.firstElementChild;
}

// Auch Anführungszeichen maskieren: die Werte landen in Attributen (value="…", name="…",
// placeholder="…" der Prompt-Felder), und textContent→innerHTML maskiert nur & < >.
function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// The identification stage's query string carries the OAuth `redirect_uri` of the app that
// triggered this login (set by Authentik's forward_auth redirect chain) — its hostname is the
// actual app being logged into, not always emha.app itself (e.g. know.emha.app, doku.emha.app).
//
// The value is attacker-controlled: anyone can hand out a link to the real, TLS-valid
// auth.emha.app carrying any redirect_uri they like. Shown unchecked, that turns our own login
// screen into a convincing "Bei <fremde-marke.example> anmelden" phishing page. It is therefore
// only displayed when it is one of ours — the stack's base domain itself or any subdomain, which
// keeps the staging hosts (*.staging.emha.app) working — and otherwise falls back to the neutral
// default. URL.hostname is already lowercased and punycoded, so a homograph host arrives as xn--…
// and simply fails the check.
//
// The base domain comes from shared/links.js (window.stack: DOMAIN from the environment, else this
// page's own hostname minus its "auth." label) — no hostname is written into this file, the same
// build runs on emha.app, staging and on a customer's own domain.
const BASE_DOMAIN = (window.stack && window.stack.domain) || location.hostname.replace(/^auth\./, "");
const DASHBOARD_URL = `https://${BASE_DOMAIN}`;
function isOwnHost(host) {
  return host === BASE_DOMAIN || host.endsWith(`.${BASE_DOMAIN}`);
}
function getTargetHost() {
  try {
    const redirectUri = new URLSearchParams(location.search).get("redirect_uri");
    if (redirectUri) {
      const host = new URL(redirectUri).hostname;
      if (host && isOwnHost(host)) return host;
    }
  } catch (e) {
    /* fall through to default below */
  }
  return BASE_DOMAIN;
}

// Reads a cookie by name — used for authentik_csrf below, the same pattern authentik's own
// bundled frontend uses (`X-authentik-CSRF` header sourced from this cookie; readable by JS since
// CSRF_COOKIE_HTTPONLY is false). Only matters once a real session exists: an anonymous flow step
// (identification, password entry during login) isn't CSRF-checked by Django/DRF at all — only a
// POST from an *authenticated* session is — which is exactly why login always worked here but any
// POST while already logged in (password change, MFA re-enrollment, etc.) failed with a generic
// "Etwas ist schiefgelaufen" screen, the server rejecting it with "CSRF Failed: CSRF token
// missing" before authbrand's own code ever saw a response to render.
function getCookie(name) {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : "";
}

// Nur Authentik-Slugs (SlugField: Buchstaben, Ziffern, - und _). Der Slug stammt aus dem Pfad
// eines womöglich fremden Links und wandert in die API-Adresse — kein ../ oder %2F dorthin.
const SLUG_RE = /^[A-Za-z0-9_-]{1,100}$/;

// Liefert die JSON-Antwort oder null (ungültiger Slug, Netzfehler, keine JSON-Antwort): step()
// zeigt dann den Fehlerbildschirm statt einer endlos drehenden Ladeanzeige.
let lastRequestError = ""; // verständlicher Grund des letzten Fehlschlags (friendlyFetchError), leer = Sitzung ungültig
async function executorRequest(slug, query, body) {
  lastRequestError = "";
  if (!SLUG_RE.test(slug || "")) return null;
  const url = `/api/v3/flows/executor/${slug}/?query=${encodeURIComponent(query || "")}`;
  const opts = body
    ? {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-authentik-CSRF": getCookie("authentik_csrf") },
        body: JSON.stringify(body),
      }
    : { method: "GET" };
  try {
    const res = await fetch(url, opts);
    try {
      return await res.json();
    } catch (e) {
      lastRequestError = friendlyFetchError(null, res); // keine JSON-Antwort: meist der Proxy (502–504)
      return null;
    }
  } catch (e) {
    lastRequestError = friendlyFetchError(e);
    return null;
  }
}

// Ziel einer Weiterleitung aus einer Serverantwort: nur http(s), sonst null. Ein javascript:-URL
// in location.href liefe sonst im Kontext der Anmeldeseite.
function safeHttpUrl(raw) {
  try {
    const u = new URL(String(raw || ""), window.location.origin);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch (e) {
    return null;
  }
}

// Authentiks eigene Flow-Oberfläche für denselben Flow: gleicher Pfad, gleiche Query, dazu die
// Markierung `ui=authentik`, an der der äußere Caddy die Anfrage an authentik-server durchreicht
// statt index.html auszuliefern. Gleicher Host, gleiche Cookies — der Flow läuft in derselben
// Sitzung weiter. Authentik ignoriert den unbekannten Parameter.
function nativeFlowUrl(slug, query) {
  const params = new URLSearchParams(query || "");
  params.set("ui", "authentik");
  return `/if/flow/${encodeURIComponent(slug)}/?${params.toString()}`;
}

function fieldErrorId(key) {
  return `field-error-${key}`;
}

function fieldErrors(data, key) {
  const errs = data.response_errors && data.response_errors[key];
  if (!errs) return "";
  return `<div class="field-error" role="alert" id="${fieldErrorId(key)}">${escapeHtml(errs.map((e) => e.string).join(", "))}</div>`;
}

// Extra attributes to splice into an <input> so screen readers announce the error next to it.
function fieldA11yAttrs(data, key) {
  const hasError = !!(data.response_errors && data.response_errors[key]);
  return hasError ? ` aria-invalid="true" aria-describedby="${fieldErrorId(key)}"` : "";
}

function nonFieldErrors(data) {
  const errs = data.response_errors && data.response_errors.non_field_errors;
  if (!errs) return "";
  return `<div class="form-error" role="alert">${escapeHtml(errs.map((e) => e.string).join(", "))}</div>`;
}

// Drives one Authentik flow end-to-end, rendering each stage with our own UI.
// onRedirect receives the final "to" URL when the flow completes.
// Hinweis ohne Wiederherstellungsweg (Entscheidung Welle 5): wer sein Passwort vergessen hat, wendet sich an die Administration.
// Auf Modulebene: innerhalb von runFlow() läge die Konstante hinter dem ersten `await step(data)` und wäre beim
// ersten Schritt noch nicht belegt (ReferenceError, leere Karte).
const FORGOT_HINT = `<p class="sub-text is-spaced">Passwort vergessen? Wende dich an deine Administration.</p>`;

async function runFlow(slug, initialQuery, onRedirect, opts = {}) {
  // Must be declared before the first `await step(data)` below: step() can synchronously reach
  // renderPrompt() (for ak-stage-prompt, e.g. the password-change flow), which assigns to this
  // `let` — a `let` binding is in the temporal dead zone until its own statement line runs, and
  // that line used to sit textually after this call, so the very first prompt-stage flow hit
  // "Cannot access 'currentPromptData' before initialization" and rendered a blank page.
  let currentPromptData = {};
  let data = await executorRequest(slug, initialQuery);
  await step(data);

  async function step(data) {
    if (!data || data.detail) {
      renderError((!data && lastRequestError) || "Diese Anmeldesitzung ist abgelaufen oder ungültig.", opts.loginLink !== false);
      return;
    }
    switch (data.component) {
      case "xak-flow-redirect":
        onRedirect(data.to);
        return;
      case "ak-stage-identification":
        renderIdentification(data);
        return;
      case "ak-stage-password":
        renderPassword(data);
        return;
      case "ak-stage-prompt":
        renderPrompt(data);
        return;
      case "ak-stage-consent":
        renderConsent(data);
        return;
      case "ak-stage-authenticator-validate":
        if ((data.device_challenges || []).length === 0 && (data.configuration_stages || []).length === 0) {
          // Nothing to validate against — let the backend resolve/skip this stage.
          renderLoading("Anmeldung wird abgeschlossen …");
          const next = await executorRequest(slug, initialQuery);
          await step(next);
        } else {
          renderMfa(data);
        }
        return;
      case "ak-stage-authenticator-totp":
        renderTotpSetup(data);
        return;
      case "ak-stage-access-denied":
        renderError(data.error_message || "Zugriff verweigert.", true);
        return;
      case "ak-stage-flow-error":
        renderError(data.error_message || "Bei der Anmeldung ist ein Fehler aufgetreten.", true);
        return;
      default:
        // Unknown/auto-advancing stage (e.g. final internal login stage) — try to advance silently.
        renderLoading("Einen Moment …");
        {
          const next = await executorRequest(slug, initialQuery, {});
          if (JSON.stringify(next) === JSON.stringify(data)) {
            // Keine Sackgasse: eine Stage, die dieses UI nicht kennt (Consent, Captcha, WebAuthn,
            // E-Mail-Bestätigung …), beendet die Anmeldung nicht, sondern übergibt denselben Flow an
            // Authentiks Standardoberfläche.
            renderError("Dieser Schritt wird noch nicht unterstützt.", true, {
              href: nativeFlowUrl(slug, initialQuery),
              label: "Im Standard-Anmeldefenster fortsetzen",
            });
          } else {
            await step(next);
          }
        }
    }
  }

  function renderLoading(text) {
    app.innerHTML = "";
    app.appendChild(el(`<div class="center"><div class="spinner"></div><p class="sub">${escapeHtml(text)}</p></div>`));
  }

  // `fallback` ({href, label}) ist optional: ein Ausweg als Schaltfläche über dem Login-Link. Der
  // href wird als Eigenschaft gesetzt, nicht ins Markup interpoliert — escapeHtml maskiert keine
  // Anführungszeichen, und der Slug stammt aus der URL.
  function renderError(message, showLoginLink, fallback) {
    app.innerHTML = "";
    const node = el(`
      <div class="center">
        <div class="icon-big">${stackIcon("warn", 40)}</div>
        <h1>Etwas ist schiefgelaufen</h1>
        <p class="sub">${escapeHtml(message)}</p>
        ${fallback ? `<a class="btn btn-primary fallback-link">${escapeHtml(fallback.label)}</a>` : ""}
        ${showLoginLink ? `<a class="text-link" href="/if/flow/default-authentication-flow/">Zurück zum Login</a>` : ""}
      </div>
    `);
    if (fallback) node.querySelector(".fallback-link").href = fallback.href;
    app.appendChild(node);
  }

  // Passwortfeld mit Auge (Bauregel 4, RA-08): maskiert, mit Knopf zum Aufdecken (stackReveal aus shared/copy.js; deckt nach
  // kurzer Zeit oder beim Wechsel des Tabs wieder zu). Kein Kopieren-Knopf: ein Anmeldefeld ist kein Wert zum Weitergeben.
  function passwordField(attrs) {
    return `<div class="input-with-actions"><input type="password" ${attrs}><button type="button" class="btn-icon" data-reveal-pw aria-label="Passwort anzeigen" aria-pressed="false">${stackIcon("eye")}</button></div>`;
  }
  function wireRevealButtons(root) {
    if (!window.stackReveal) return;
    root.querySelectorAll("[data-reveal-pw]").forEach((btn) => {
      const input = btn.parentElement.querySelector("input");
      if (input) window.stackReveal(btn, input);
    });
  }

  function renderIdentification(data) {
    app.innerHTML = "";
    const wantsPassword = !!data.password_fields;
    app.appendChild(
      el(`
      <div>
        <h1>Anmelden</h1>
        <p class="sub">Bei ${escapeHtml(getTargetHost())} anmelden</p>
        ${nonFieldErrors(data)}
        <form id="id-form">
          <label for="field-uid_field">Benutzername oder E-Mail</label>
          <input name="uid_field" id="field-uid_field" type="text" autocomplete="username" autofocus required${fieldA11yAttrs(data, "uid_field")}>
          ${fieldErrors(data, "uid_field")}
          <label for="field-password">Passwort</label>
          ${passwordField(`name="password" id="field-password" autocomplete="current-password"${wantsPassword ? " required" : ""}${fieldA11yAttrs(data, "password")}`)}
          ${fieldErrors(data, "password")}
          <button type="submit" class="btn btn-primary">${wantsPassword ? "Weiter" : "Anmelden"}</button>
        </form>
        ${FORGOT_HINT}
      </div>
    `)
    );
    wireRevealButtons(app);
    document.getElementById("id-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const body = { uid_field: fd.get("uid_field") };
      if (wantsPassword) body.password = fd.get("password");
      renderLoading("Anmelden …");
      let next = await executorRequest(slug, initialQuery, body);
      // Benutzername und Passwort stehen auf einer Seite, damit Passwort-Manager (vor allem am Handy)
      // beides in einem Zug füllen. Authentik fragt das Passwort in einem eigenen Schritt ab: ist es
      // schon eingegeben und verlangt der nächste Schritt genau das, wird es direkt nachgereicht.
      // Verlangt der Ablauf etwas anderes, wird die Eingabe verworfen.
      const typedPassword = wantsPassword ? "" : fd.get("password");
      if (typedPassword && next && next.component === "ak-stage-password") {
        next = await executorRequest(slug, initialQuery, { password: typedPassword });
      }
      await step(next);
    });
  }

  function renderPassword(data) {
    app.innerHTML = "";
    app.appendChild(
      el(`
      <div>
        <div class="avatar-row">
          <div class="avatar-circle">${escapeHtml((data.pending_user || "?").slice(0, 1).toUpperCase())}</div>
          <strong>${escapeHtml(data.pending_user || "")}</strong>
        </div>
        <h1>Passwort eingeben</h1>
        ${nonFieldErrors(data)}
        <form id="pw-form">
          <input type="text" name="username" class="sr-only" autocomplete="username" value="${escapeHtml(data.pending_user || "")}" readonly tabindex="-1" aria-hidden="true">
          <label for="field-password">Passwort</label>
          ${passwordField(`name="password" id="field-password" autocomplete="current-password" autofocus required${fieldA11yAttrs(data, "password")}`)}
          ${fieldErrors(data, "password")}
          <button type="submit" class="btn btn-primary">Anmelden</button>
        </form>
        ${FORGOT_HINT}
      </div>
    `)
    );
    wireRevealButtons(app);
    document.getElementById("pw-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      renderLoading("Anmelden …");
      const next = await executorRequest(slug, initialQuery, { password: fd.get("password") });
      await step(next);
    });
  }

  function renderConsent(data) {
    app.innerHTML = "";
    app.appendChild(
      el(`
      <div class="center">
        <h1>${escapeHtml(data.header_text || "Zugriff bestätigen")}</h1>
        <p class="sub">${escapeHtml(data.description || "")}</p>
        <button id="consent-btn" class="btn btn-primary">Fortfahren</button>
      </div>
    `)
    );
    document.getElementById("consent-btn").addEventListener("click", async () => {
      renderLoading("Weiter …");
      const next = await executorRequest(slug, initialQuery, {});
      await step(next);
    });
  }

  function renderMfa(data) {
    app.innerHTML = "";
    const challenge = data.device_challenges[0];
    app.appendChild(
      el(`
      <div>
        <h1>Zwei-Faktor-Code</h1>
        <p class="sub">Code aus deiner Authenticator-App eingeben</p>
        ${nonFieldErrors(data)}
        <form id="mfa-form">
          <label for="field-code">Code</label>
          <input name="code" id="field-code" type="text" inputmode="numeric" autocomplete="one-time-code" autofocus required>
          <button type="submit" class="btn btn-primary">Bestätigen</button>
        </form>
      </div>
    `)
    );
    document.getElementById("mfa-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      renderLoading("Prüfe …");
      const next = await executorRequest(slug, initialQuery, {
        component: challenge.component,
        code: fd.get("code"),
      });
      await step(next);
    });
  }

  // Authenticator (TOTP) enrolment: only appears when a user has no MFA device yet
  // and the flow's not_configured_action is "configure". Renders a scannable QR
  // (generated fully client-side via the vendored qrcode.js — the secret never
  // leaves the browser via any third-party request) plus a manual-entry fallback.
  function renderTotpSetup(data) {
    app.innerHTML = "";
    // Nur otpauth:// — der Wert steht als href in einem Link.
    const configUrl = /^otpauth:\/\//i.test(data.config_url || "") ? data.config_url : "";
    let qrSvg = "";
    try {
      const qr = qrcode(0, "M");
      qr.addData(configUrl);
      qr.make();
      qrSvg = qr.createSvgTag(6, 8);
    } catch (e) {
      qrSvg = "";
    }
    let secret = "";
    try {
      secret = new URL(configUrl).searchParams.get("secret") || "";
    } catch (e) {
      /* not a valid otpauth URL, no manual fallback available */
    }
    app.appendChild(
      el(`
      <div>
        <h1>Zwei-Faktor-Authentifizierung einrichten</h1>
        <p class="sub">Auf diesem Gerät direkt in einer Authenticator-App öffnen, oder mit einer App auf einem anderen Gerät den QR-Code scannen.</p>
        ${nonFieldErrors(data)}
        ${
          configUrl
            ? `<a class="btn btn-primary" href="${escapeHtml(configUrl)}">In Authenticator-App öffnen</a>
               <p class="sub-text center">Öffnet Aegis, Authy, Google Authenticator o.&nbsp;ä., falls installiert.</p>
               <div class="totp-divider">oder</div>`
            : ""
        }
        ${qrSvg ? `<div class="qr-box">${qrSvg}</div>` : ""}
        ${
          secret
            ? `<details class="fold is-plain manual-entry"><summary>Kein Scanner zur Hand? Code manuell eingeben</summary><div class="fold-body"><code>${escapeHtml(
                secret
              )}</code></div></details>`
            : ""
        }
        <form id="totp-form">
          <label for="field-code">Code aus der App</label>
          <input name="code" id="field-code" type="text" inputmode="numeric" autocomplete="one-time-code" autofocus required${fieldA11yAttrs(
            data,
            "code"
          )}>
          ${fieldErrors(data, "code")}
          <button type="submit" class="btn btn-primary">Bestätigen</button>
        </form>
      </div>
    `)
    );
    document.getElementById("totp-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      renderLoading("Prüfe …");
      const next = await executorRequest(slug, initialQuery, {
        component: data.component,
        code: fd.get("code"),
      });
      await step(next);
    });
  }

  function renderField(f) {
    if (f.type === "static") {
      return `<p class="sub-text">${escapeHtml(f.label)}</p>`;
    }
    if (f.type === "hidden") {
      return `<input type="hidden" name="${escapeHtml(f.field_key)}" value="${escapeHtml(f.initial_value)}">`;
    }
    const inputType = { password: "password", email: "email", number: "number", text: "text" }[f.type] || "text";
    const fieldData = { response_errors: currentPromptData.response_errors };
    const fieldId = `field-${escapeHtml(f.field_key)}`;
    const inputAttrs = `name="${escapeHtml(f.field_key)}" id="${fieldId}" ${f.required ? "required" : ""}${fieldA11yAttrs(
      fieldData,
      f.field_key
    )} placeholder="${escapeHtml(f.placeholder || "")}" value="${escapeHtml(f.initial_value || "")}"`;
    return `
      <label for="${fieldId}">${escapeHtml(f.label)}</label>
      ${inputType === "password" ? passwordField(inputAttrs) : `<input type="${inputType}" ${inputAttrs}>`}
      ${f.sub_text ? `<div class="sub-text">${escapeHtml(f.sub_text)}</div>` : ""}
      ${fieldErrors(fieldData, f.field_key)}
    `;
  }

  function renderPrompt(data) {
    currentPromptData = data;
    app.innerHTML = "";
    app.appendChild(
      el(`
      <div>
        <h1>${escapeHtml(data.flow_info?.title || "Eingabe erforderlich")}</h1>
        ${nonFieldErrors(data)}
        <form id="prompt-form">
          ${(data.fields || []).map(renderField).join("")}
          <button type="submit" class="btn btn-primary">Weiter</button>
        </form>
      </div>
    `)
    );
    wireRevealButtons(app);
    document.getElementById("prompt-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const body = {};
      for (const f of data.fields || []) body[f.field_key] = fd.get(f.field_key) ?? f.initial_value ?? "";
      renderLoading("Speichere …");
      const next = await executorRequest(slug, initialQuery, body);
      if (next.component === "xak-flow-redirect" && opts.onPromptDone) {
        opts.onPromptDone();
      } else {
        await step(next);
      }
    });
  }
}

// --- Routing ---
const path = window.location.pathname;
const query = window.location.search.slice(1);

function goto(url) {
  window.location.href = url;
}

function showLoggedOut() {
  app.innerHTML = "";
  app.appendChild(
    el(`
    <div class="center">
      <div class="icon-big">${stackIcon("logout", 40)}</div>
      <h1>Abgemeldet</h1>
      <p class="sub">Du wurdest erfolgreich abgemeldet.</p>
      <button class="btn btn-primary" id="relogin-btn">Erneut anmelden</button>
    </div>
  `)
  );
  // Listener instead of an onclick= attribute: inline handlers are inline script as far as CSP
  // is concerned, and script-src here carries no 'unsafe-inline'.
  document.getElementById("relogin-btn").addEventListener("click", () => {
    window.location.href = DASHBOARD_URL;
  });
}

function showPasswordChanged() {
  app.innerHTML = "";
  app.appendChild(
    el(`
    <div class="center">
      <div class="icon-big">${stackIcon("check-circle", 40)}</div>
      <h1>Passwort geändert</h1>
      <a class="text-link" href="${DASHBOARD_URL}">Zurück zum Dashboard</a>
    </div>
  `)
  );
}

const INVALIDATION_SLUGS = ["default-invalidation-flow", "default-provider-invalidation-flow"];
const PASSWORD_CHANGE_SLUGS = ["default-password-change"];

if (path.startsWith("/if/flow/")) {
  const parts = path.split("/").filter(Boolean); // ["if", "flow", "<slug>"]
  const slug = parts[2];
  if (INVALIDATION_SLUGS.includes(slug)) {
    runFlow(slug, query, showLoggedOut);
  } else if (PASSWORD_CHANGE_SLUGS.includes(slug)) {
    runFlow(slug, query, showPasswordChanged, { onPromptDone: showPasswordChanged });
  } else {
    runFlow(slug, query, (to) => {
      goto(safeHttpUrl(to) || DASHBOARD_URL);
    });
  }
} else if (path.startsWith("/logout")) {
  runFlow("default-invalidation-flow", "", showLoggedOut);
} else if (path.startsWith("/account")) {
  app.innerHTML = "";
  app.appendChild(
    el(`
    <div class="center">
      <div class="icon-big">${stackIcon("lock", 40)}</div>
      <h1>Konto</h1>
      <p class="sub">Passwort ändern oder abmelden.</p>
      <button class="btn btn-primary" id="account-pwchange-btn">Passwort ändern</button>
      <button class="btn btn-ghost" id="account-logout-btn">Abmelden</button>
      <p class="sub-text is-spaced"><a class="text-link" href="${DASHBOARD_URL}">← Zurück zum Dashboard</a></p>
    </div>
  `)
  );
  // Listeners instead of onclick= attributes — see showLoggedOut() for why.
  document.getElementById("account-pwchange-btn").addEventListener("click", () => {
    window.location.href = "/if/flow/default-password-change/";
  });
  document.getElementById("account-logout-btn").addEventListener("click", () => {
    window.location.href = "/logout";
  });
} else {
  goto(DASHBOARD_URL);
}
