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
const { pageTitle } = require("@emha/stack-core/http");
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

function pageShell({ title, body, scripts, wide, brandName = DEFAULT_BRAND_NAME }) {
  return `<!doctype html>
<html lang="de" data-formal data-no-title>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, interactive-widget=resizes-content">
<title>${escapeHtml(pageTitle(title, brandName))}</title>
<link rel="stylesheet" href="/shared/tokens.css">
<link rel="stylesheet" href="/shared/branding/brand.css">
<link rel="icon" type="image/svg+xml" href="/shared/branding/favicon.svg">
<style>
  body { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: var(--space-4); }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius-lg); padding: var(--space-6); width: 100%; max-width: ${wide ? "480px" : "380px"}; }
  .center { text-align: center; }
  .icon-big { display: flex; justify-content: center; margin-bottom: 0.6rem; color: var(--text); }
  .logo-img { max-width: 160px; max-height: 64px; margin: 0 auto 1rem; display: block; }
  h1 { font-size: 1.15rem; margin: 0 0 0.3rem; word-break: break-word; }
  .sub { color: var(--muted); font-size: 0.88rem; margin: 0 0 1rem; }
  .msg { background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 0.7rem 0.9rem; font-size: 0.88rem; margin: 0 0 1.2rem; text-align: left; white-space: pre-wrap; word-break: break-word; }
  .btn { cursor: pointer; font-family: inherit; font-size: 0.95rem; font-weight: 600; padding: 0.7rem 1.1rem; border-radius: var(--radius-sm); border: none; }
  .btn-primary { background: var(--accent-solid); color: white; width: 100%; margin-top: 0.4rem; }
  .btn-primary:hover { background: var(--accent-solid-hover); }
  .btn-ghost { background: transparent; border: 1px solid var(--border); color: var(--text); }
  .pw-input, input[type="text"], input[type="password"] { width: 100%; box-sizing: border-box; font-family: inherit; font-size: 0.95rem; padding: 0.6rem 0.7rem; border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--bg); color: var(--text); margin-top: 0.6rem; }
  .pw-error, .field-error { color: var(--danger); font-size: 0.82rem; margin: 0.4rem 0 0; }
  footer { text-align: center; margin-top: var(--space-5); color: var(--muted); font-size: 0.75rem; }
  .file-row { display: flex; align-items: center; gap: 0.6rem; padding: 0.55rem 0; border-bottom: 1px solid var(--border); text-align: left; }
  .file-row:last-child { border-bottom: none; }
  .file-row-name { flex: 1; min-width: 0; overflow-wrap: anywhere; font-size: 0.9rem; }
  .file-row-size { color: var(--muted); font-size: 0.78rem; }
  .file-row-actions { display: flex; gap: 0.4rem; flex-shrink: 0; }
  .file-list { margin: 0.8rem 0; text-align: left; }
  .zip-btn { width: 100%; margin: 0.6rem 0 0.2rem; }
  .qr-wrap { text-align: center; margin-top: 1rem; }
  .qr-wrap img { border-radius: var(--radius-sm); border: 1px solid var(--border); }
  .qr-wrap .muted { font-size: 0.75rem; }
  .label { display: block; font-size: 0.85rem; font-weight: 600; margin: 0.8rem 0 0.3rem; text-align: left; }
  .drop-zone { display: block; border: 2px dashed var(--border); border-radius: var(--radius-md); padding: var(--space-5) var(--space-3); text-align: center; color: var(--muted); cursor: pointer; margin-top: 0.6rem; }
  .drop-zone.drag-over { border-color: var(--accent-solid); color: var(--text); background: var(--accent-wash); }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
  .queue-item { text-align: left; font-size: 0.85rem; padding: 0.4rem 0; border-bottom: 1px solid var(--border); }
  .queue-item:last-child { border-bottom: none; }
  .progress-bar { height: 6px; border-radius: var(--radius-pill); background: var(--bg); border: 1px solid var(--border); overflow: hidden; margin-top: 0.3rem; }
  .progress-bar-fill { height: 100%; width: 0%; background: var(--accent-solid); }
  .preview-img { max-width: 100%; border-radius: var(--radius-sm); margin-top: 0.6rem; }
</style>
</head>
<body>
  <div class="card">
    ${body}
    <footer>${escapeHtml(brandName)}</footer>
  </div>
  ${(scripts || []).map((s) => `<script src="${s}"></script>`).join("\n  ")}
</body>
</html>`;
}

// exitHtml: Ausweg für Endkunden (@emha/stack-core/customer-exit: Satz „Bitten Sie den Absender um einen neuen Link.“,
// Firmendaten, Kundenportal). Fertiges, schon entschärftes Markup aus dem Baustein; steht unter der Begründung.
function invalidPage({ reason, exitHtml = "", brandName = DEFAULT_BRAND_NAME }) {
  return pageShell({
    title: "Link nicht mehr gültig",
    brandName,
    body: `
      <div class="center">
        <div class="icon-big">${ICONS.lock}</div>
        <h1>Link nicht mehr gültig</h1>
        <p class="sub">${escapeHtml(reason || "Dieser Link wurde bereits verwendet, ist abgelaufen oder wurde zurückgezogen.")}</p>
      </div>
      ${exitHtml}`,
  });
}

function passwordPage({ entry, action, wrongPassword, brandName = DEFAULT_BRAND_NAME }) {
  return pageShell({
    title: "Passwort erforderlich",
    brandName,
    body: `
      <div class="center">
        ${entry.brandingLogoUrl ? `<img class="logo-img" src="${escapeHtml(entry.brandingLogoUrl)}" alt="">` : `<div class="icon-big">${ICONS.lock}</div>`}
        <h1>${escapeHtml(entry.title)}</h1>
        <p class="sub">Diese Freigabe ist passwortgeschützt.</p>
        <form method="POST" action="${action}">
          <input type="password" name="password" placeholder="Passwort" required autofocus class="pw-input">
          ${wrongPassword ? `<p class="pw-error">Falsches Passwort.</p>` : ""}
          <button type="submit" class="btn btn-primary">Weiter</button>
        </form>
      </div>`,
  });
}

function downloadPage({ entry, files, brandName = DEFAULT_BRAND_NAME }) {
  const multi = files.length > 1;
  const fileRows = files
    .map(
      (f) => `
      <div class="file-row">
        <span aria-hidden="true">${ICONS.file}</span>
        <span class="file-row-name">${escapeHtml(f.filename)}<br><span class="file-row-size">${formatSize(f.size)}</span></span>
        <span class="file-row-actions">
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
      <div class="center">
        ${entry.brandingLogoUrl ? `<img class="logo-img" src="${escapeHtml(entry.brandingLogoUrl)}" alt="">` : `<div class="icon-big">${ICONS.file}</div>`}
        <h1>${escapeHtml(entry.title)}</h1>
        <p class="sub">${multi ? `${plural(files.length, "Datei", "Dateien")} · ${formatSize(totalSize)}` : formatSize(totalSize)} · ${formatRelativeExpiry(entry.expiresAt)}</p>
        ${entry.senderName ? `<p class="sub">Gesendet von ${escapeHtml(entry.senderName)}</p>` : ""}
      </div>
      ${entry.message ? `<div class="msg">${escapeHtml(entry.message)}</div>` : ""}
      <div class="file-list">${fileRows}</div>
      ${entry.maxDownloads && files.some((f) => f.previewable) ? `<p class="muted">Diese Freigabe gilt für eine begrenzte Zahl von Abrufen. Auch die Vorschau zählt als Abruf.</p>` : ""}
      ${multi ? `<a class="btn btn-ghost zip-btn" href="/d/${entry.token}/zip">Alle als ZIP herunterladen</a>` : ""}
      <div class="qr-wrap">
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
        <div class="center">
          <div class="icon-big">${ICONS.check}</div>
          <h1>Danke, Upload abgeschlossen</h1>
          <p class="sub">Die Dateien wurden übertragen. Dieses Fenster kann geschlossen werden.</p>
        </div>`,
    });
  }
  return pageShell({
    title: entry.title,
    brandName,
    scripts: ["/chunked-upload.js", "/upload-request.js"],
    body: `
      <div class="center">
        ${entry.brandingLogoUrl ? `<img class="logo-img" src="${escapeHtml(entry.brandingLogoUrl)}" alt="">` : `<div class="icon-big">${ICONS.upload}</div>`}
        <h1>${escapeHtml(entry.title)}</h1>
        <p class="sub">Datei-Anfrage von ${escapeHtml(brandName)}</p>
      </div>
      ${entry.message ? `<div class="msg">${escapeHtml(entry.message)}</div>` : ""}
      <div id="request-app" data-token="${entry.token}" data-max-files="${entry.maxFiles || ""}" data-max-total="${entry.maxTotalSize || ""}" data-has-password="${entry.passwordHash ? "1" : ""}">
        <form id="request-form" method="POST" action="/u/${entry.token}/simple" enctype="multipart/form-data">
          <label class="label" for="req-sender">Ihr Name</label>
          <input type="text" id="req-sender" name="senderName" value="${escapeHtml(senderName || "")}" required>
          <label class="label" for="req-note">Nachricht <span class="muted">(optional)</span></label>
          <input type="text" id="req-note" name="note" value="${escapeHtml(message || "")}">
          ${entry.passwordHash ? `<label class="label" for="req-password">Passwort</label><input type="password" id="req-password" name="password" required>` : ""}
          <label for="req-file-input" id="req-drop-zone" class="drop-zone">
            <span>Dateien hierher ziehen oder <span class="text-link" style="color:var(--accent);text-decoration:underline;">zum Hochladen auswählen</span></span>
            <input type="file" id="req-file-input" name="file" class="sr-only" multiple>
          </label>
          <div id="req-queue"></div>
          ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
          <button type="submit" class="btn btn-primary" id="req-submit-btn">Hochladen</button>
        </form>
      </div>`,
  });
}

module.exports = { escapeHtml, formatSize, formatRelativeExpiry, pageShell, invalidPage, passwordPage, downloadPage, requestPage, ICONS, DOMAIN, DEFAULT_BRAND_NAME };
