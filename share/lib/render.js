// Server-rendered HTML for the two public, no-account pages: /d/:token (download) and
// /u/:token (file request / upload). Both must work with JavaScript disabled for the core action
// (download a file, or upload one small file via a plain form) — progressive enhancement scripts
// (public/download.js, public/upload-request.js) only add chunked resume, live progress, and
// inline preview on top.
// Whitelabel: no domain/brand name is hardcoded here. Every render.js function accepts an
// optional `brandName` (falls back to BRAND_NAME, then DOMAIN, then "localhost") so a caller —
// server.js in production, or a test with a throwaway value — can pin exactly what shows up in
// the page title, footer and upload-request copy without an env var round-trip.
const { plural } = require("@emha/stack-core/plural");
const { publicPageHtml } = require("@emha/stack-core/public-page");
const DOMAIN = process.env.DOMAIN || "localhost";
const DEFAULT_BRAND_NAME = process.env.BRAND_NAME || DOMAIN;

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function formatSize(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(val < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

function formatRelativeExpiry(expiresAt, now = Date.now()) {
  const ms = expiresAt - now;
  if (ms <= 0) return "abgelaufen";
  const hours = Math.round(ms / 3600e3);
  if (hours < 1) return "läuft in < 1 Std. ab";
  if (hours < 24) return `läuft in ${hours} Std. ab`;
  return `läuft in ${plural(Math.round(hours / 24), "Tag", "Tagen")} ab`;
}

const ICONS = {
  lock: `<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>`,
  file: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>`,
  upload: `<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>`,
  check: `<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>`,
};

// Gerüst über @emha/stack-core/public-page (Design-Welle 5, WZ-14): Wortmarke über der Karte, gemeinsame Karte
// `.public-card`, Hell/Dunkel nach Systemeinstellung. Die Inhaltsklassen (.public-center, .public-files …) stehen in
// public/pages/public-page.css; die Datei wird unter /d/ ausgeliefert, weil Caddy nur /d/*, /u/* und die beiden
// Upload-Skripte ohne Anmeldung durchlässt (server.js hängt sie dort ein). Kein Inline-Style, kein Inline-Skript.
const PAGE_CSS = "/d/public-page.css";
function pageShell({ title, body, scripts, wide, brandName = DEFAULT_BRAND_NAME }) {
  const html = publicPageHtml({ title, body, scripts, wide: !!wide, brandName });
  return html.replace("</head>", `<link rel="stylesheet" href="${PAGE_CSS}">\n</head>`);
}

// exitHtml: Ausweg für Endkunden (@emha/stack-core/customer-exit: Satz „Bitten Sie den Absender um einen neuen Link.“,
// Firmendaten, Kundenportal). Fertiges, schon entschärftes Markup aus dem Baustein; steht unter der Begründung.
function invalidPage({ reason, exitHtml = "", brandName = DEFAULT_BRAND_NAME }) {
  return pageShell({
    title: "Link nicht mehr gültig",
    brandName,
    body: `
      <div class="public-center">
        <div class="public-icon">${ICONS.lock}</div>
        <h1>Link nicht mehr gültig</h1>
        <p class="public-sub">${escapeHtml(reason || "Dieser Link wurde bereits verwendet, ist abgelaufen oder wurde zurückgezogen.")}</p>
      </div>
      ${exitHtml}`,
  });
}

function passwordPage({ entry, action, wrongPassword, brandName = DEFAULT_BRAND_NAME }) {
  return pageShell({
    title: "Passwort erforderlich",
    brandName,
    body: `
      <div class="public-center">
        ${entry.brandingLogoUrl ? `<img class="public-logo" src="${escapeHtml(entry.brandingLogoUrl)}" alt="">` : `<div class="public-icon">${ICONS.lock}</div>`}
        <h1>${escapeHtml(entry.title)}</h1>
        <p class="public-sub">Diese Freigabe ist passwortgeschützt.</p>
        <form method="POST" action="${action}">
          <div class="field">
            <label for="dl-password">Passwort</label>
            <input type="password" id="dl-password" name="password" required autofocus${wrongPassword ? ' aria-invalid="true" aria-describedby="dl-password-error"' : ""}>
            ${wrongPassword ? `<p class="field-error" id="dl-password-error" role="alert">Falsches Passwort.</p>` : ""}
          </div>
          <button type="submit" class="btn btn-primary public-full">Weiter</button>
        </form>
      </div>`,
  });
}

function downloadPage({ entry, files, brandName = DEFAULT_BRAND_NAME }) {
  const multi = files.length > 1;
  const fileRows = files
    .map(
      (f) => `
      <div class="public-file">
        <span aria-hidden="true">${ICONS.file}</span>
        <span class="public-file-name">${escapeHtml(f.filename)}<br><span class="public-file-size">${formatSize(f.size)}</span></span>
        <span class="public-file-actions">
          ${f.previewable ? `<a class="btn-icon is-outlined is-touch" href="/d/${entry.token}/preview/${f.id}" target="_blank" rel="noopener" aria-label="Vorschau von ${escapeHtml(f.filename)}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg></a>` : ""}
          <a class="btn-icon is-outlined is-touch" href="/d/${entry.token}/files/${f.id}" aria-label="${escapeHtml(f.filename)} herunterladen"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg></a>
        </span>
      </div>`
    )
    .join("");
  const totalSize = files.reduce((s, f) => s + f.size, 0);
  return pageShell({
    title: entry.title,
    brandName,
    wide: multi,
    body: `
      <div class="public-center">
        ${entry.brandingLogoUrl ? `<img class="public-logo" src="${escapeHtml(entry.brandingLogoUrl)}" alt="">` : `<div class="public-icon">${ICONS.file}</div>`}
        <h1>${escapeHtml(entry.title)}</h1>
        <p class="public-sub">${multi ? `${plural(files.length, "Datei", "Dateien")} · ${formatSize(totalSize)}` : formatSize(totalSize)} · ${formatRelativeExpiry(entry.expiresAt)}</p>
        ${entry.senderName ? `<p class="public-sub">Gesendet von ${escapeHtml(entry.senderName)}</p>` : ""}
      </div>
      ${entry.message ? `<div class="public-msg">${escapeHtml(entry.message)}</div>` : ""}
      <div class="public-files">${fileRows}</div>
      ${entry.maxDownloads && files.some((f) => f.previewable) ? `<p class="muted">Diese Freigabe gilt für eine begrenzte Zahl von Abrufen. Auch die Vorschau zählt als Abruf.</p>` : ""}
      ${multi ? `<a class="btn btn-ghost public-full" href="/d/${entry.token}/zip">Alle als ZIP herunterladen</a>` : ""}
      <div class="public-qr">
        <img src="/d/${entry.token}/qr.png" width="120" height="120" alt="QR-Code dieser Freigabe">
        <p class="muted">Zum Scannen bei der Übergabe vor Ort</p>
      </div>`,
  });
}

function requestPage({ entry, error, senderName, message, done, brandName = DEFAULT_BRAND_NAME }) {
  if (done) {
    return pageShell({
      title: "Danke",
      brandName,
      body: `
        <div class="public-center">
          <div class="public-icon">${ICONS.check}</div>
          <h1>Danke, Upload abgeschlossen</h1>
          <p class="public-sub">Die Dateien wurden übertragen. Dieses Fenster kann geschlossen werden.</p>
        </div>`,
    });
  }
  return pageShell({
    title: entry.title,
    brandName,
    scripts: ["/chunked-upload.js", "/upload-request.js"],
    body: `
      <div class="public-center">
        ${entry.brandingLogoUrl ? `<img class="public-logo" src="${escapeHtml(entry.brandingLogoUrl)}" alt="">` : `<div class="public-icon">${ICONS.upload}</div>`}
        <h1>${escapeHtml(entry.title)}</h1>
        <p class="public-sub">Datei-Anfrage von ${escapeHtml(brandName)}</p>
      </div>
      ${entry.message ? `<div class="public-msg">${escapeHtml(entry.message)}</div>` : ""}
      <div id="request-app" data-token="${entry.token}" data-max-files="${entry.maxFiles || ""}" data-max-total="${entry.maxTotalSize || ""}" data-has-password="${entry.passwordHash ? "1" : ""}">
        <form id="request-form" method="POST" action="/u/${entry.token}/simple" enctype="multipart/form-data">
          <div class="field">
            <label for="req-sender">Ihr Name</label>
            <input type="text" id="req-sender" name="senderName" value="${escapeHtml(senderName || "")}" required>
          </div>
          <div class="field">
            <label for="req-note">Nachricht <span class="muted">(optional)</span></label>
            <input type="text" id="req-note" name="note" value="${escapeHtml(message || "")}">
          </div>
          ${entry.passwordHash ? `<div class="field"><label for="req-password">Passwort</label><input type="password" id="req-password" name="password" required></div>` : ""}
          <label for="req-file-input" id="req-drop-zone" class="drop-zone">
            <span>Dateien hierher ziehen oder <span class="public-link">zum Hochladen auswählen</span></span>
            <input type="file" id="req-file-input" name="file" class="sr-only" multiple>
          </label>
          <div id="req-queue"></div>
          ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
          <button type="submit" class="btn btn-primary public-full" id="req-submit-btn">Hochladen</button>
        </form>
      </div>`,
  });
}

module.exports = { escapeHtml, formatSize, formatRelativeExpiry, pageShell, invalidPage, passwordPage, downloadPage, requestPage, ICONS, DOMAIN, DEFAULT_BRAND_NAME };
