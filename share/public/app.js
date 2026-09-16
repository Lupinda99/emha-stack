const view = document.getElementById("view");

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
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

function formatRelativeExpiry(expiresAt) {
  const ms = expiresAt - Date.now();
  if (ms <= 0) return "abgelaufen";
  const hours = Math.round(ms / 3600e3);
  if (hours < 1) return "läuft in < 1 Std. ab";
  if (hours < 24) return `läuft in ${hours} Std. ab`;
  return `läuft in ${Math.round(hours / 24)} Tag(en) ab`;
}

let shares = [];
let pendingFile = null;

async function reloadShares() {
  const res = await fetch("/api/shares");
  shares = (await res.json()).items;
  renderShareList();
}

function renderShareList() {
  const el = document.getElementById("share-list");
  if (!el) return;
  el.innerHTML =
    shares.length === 0
      ? `<div class="empty-state">
          <h2>Noch keine aktiven Links</h2>
          <p>Lade oben eine Datei hoch, um einen Download-Link zu erzeugen.</p>
        </div>`
      : shares
          .map(
            (s) => `
      <div class="share-item">
        <div class="share-item-info">
          <div class="share-item-name">${escapeHtml(s.filename)}</div>
          <div class="muted">${formatSize(s.size)} · ${formatRelativeExpiry(s.expiresAt)} · ${s.downloadCount}× heruntergeladen${
              s.deleteAfterDownload ? " · löscht sich nach 1. Download" : ""
            }${
              s.hasPassword
                ? ' · <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-1px;margin-right:0.15rem"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>passwortgeschützt'
                : ""
            }</div>
        </div>
        <div class="share-item-actions">
          <button type="button" class="btn btn-ghost share-copy" data-url="${escapeHtml(s.url)}">Link kopieren</button>
          <button type="button" class="btn btn-ghost share-revoke" data-id="${s.id}" style="color:var(--danger);">Widerrufen</button>
        </div>
      </div>`
          )
          .join("");
  el.querySelectorAll(".share-copy").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(btn.dataset.url);
      const original = btn.textContent;
      btn.textContent = "Kopiert!";
      setTimeout(() => (btn.textContent = original), 1200);
    });
  });
  el.querySelectorAll(".share-revoke").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      await fetch(`/api/shares/${btn.dataset.id}`, { method: "DELETE" });
      reloadShares();
    });
  });
}

function render() {
  view.innerHTML = `
    <div class="share-card">
      <h1>Datei-Freigabe</h1>
      <p class="muted">Datei hochladen, Link erhalten, an Kunden schicken statt E-Mail-Anhang. Der Link läuft automatisch ab.</p>

      <label for="file-input" id="drop-zone" class="drop-zone">
        <span>Datei hierher ziehen oder <span class="text-link">zum Hochladen auswählen</span></span>
        <input type="file" id="file-input" class="sr-only" aria-label="Datei hierher ziehen oder zum Hochladen auswählen">
      </label>
      <p id="upload-announce" class="sr-only" role="status" aria-live="polite"></p>

      <div id="upload-options" class="hidden">
        <div class="pending-file" id="pending-file-info"></div>
        <label for="opt-ttl">Ablauf</label>
        <select id="opt-ttl">
          <option value="1h">1 Stunde</option>
          <option value="24h" selected>24 Stunden</option>
          <option value="7d">7 Tage</option>
        </select>
        <label class="checkbox-row-single"><input type="checkbox" id="opt-delete-after"> Nach erstem Download löschen</label>
        <label for="opt-password">Passwortschutz <span class="muted">(optional)</span></label>
        <input type="password" id="opt-password" placeholder="Ohne Passwort leer lassen" autocomplete="new-password">
        <div class="upload-actions">
          <button type="button" class="btn btn-ghost" id="cancel-upload-btn">Abbrechen</button>
          <button type="button" class="btn btn-primary" id="confirm-upload-btn">Link erstellen</button>
        </div>
      </div>

      <div id="upload-result"></div>

      <h2 class="list-heading">Aktive Links</h2>
      <p class="muted">Für alle sichtbar, die diese App nutzen.</p>
      <div id="share-list"></div>
    </div>
  `;

  const dropZone = document.getElementById("drop-zone");
  const fileInput = document.getElementById("file-input");
  const optionsEl = document.getElementById("upload-options");
  const resultEl = document.getElementById("upload-result");
  const announceEl = document.getElementById("upload-announce");

  // Coarse status only (file selected / upload started / done / failed) — deliberately NOT wired to
  // the upload-progress percentage below, which fires many times a second and would otherwise queue
  // up a flood of announcements in a screen reader instead of one useful one.
  function announce(msg) {
    announceEl.textContent = msg;
  }

  function selectFile(file) {
    pendingFile = file;
    resultEl.innerHTML = "";
    document.getElementById("pending-file-info").textContent = `${file.name} (${formatSize(file.size)})`;
    optionsEl.classList.remove("hidden");
    announce(`Datei ausgewählt: ${file.name}, ${formatSize(file.size)}.`);
  }

  fileInput.addEventListener("change", () => {
    if (fileInput.files[0]) selectFile(fileInput.files[0]);
  });
  dropZone.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (ev) => {
    ev.preventDefault();
    dropZone.classList.remove("drag-over");
    if (ev.dataTransfer.files[0]) selectFile(ev.dataTransfer.files[0]);
  });

  document.getElementById("cancel-upload-btn").addEventListener("click", () => {
    pendingFile = null;
    fileInput.value = "";
    optionsEl.classList.add("hidden");
  });

  document.getElementById("confirm-upload-btn").addEventListener("click", async () => {
    if (!pendingFile) return;
    const btn = document.getElementById("confirm-upload-btn");
    btn.disabled = true;
    resultEl.innerHTML = `
      <div class="progress-bar"><div class="progress-bar-fill" id="progress-fill"></div></div>
      <p class="progress-label" id="progress-label">Lade hoch... 0%</p>
    `;
    const fill = document.getElementById("progress-fill");
    const label = document.getElementById("progress-label");
    announce("Upload gestartet.");
    try {
      const fd = new FormData();
      fd.append("file", pendingFile);
      fd.append("ttl", document.getElementById("opt-ttl").value);
      fd.append("deleteAfterDownload", document.getElementById("opt-delete-after").checked ? "true" : "false");
      fd.append("password", document.getElementById("opt-password").value);
      // fetch() gives no reliable upload-progress signal across browsers — XHR's upload.progress
      // event is the one that actually fires as bytes leave the client, which matters here since
      // shares can be up to 2 GB and a silent "Lade hoch..." with no feedback for minutes reads as
      // a hang.
      const data = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/upload");
        xhr.upload.addEventListener("progress", (ev) => {
          if (!ev.lengthComputable) return;
          const pct = Math.round((ev.loaded / ev.total) * 100);
          fill.style.width = `${pct}%`;
          label.textContent = pct < 100 ? `Lade hoch... ${pct}%` : "Wird verarbeitet...";
        });
        xhr.addEventListener("load", () => {
          let body = {};
          try {
            body = JSON.parse(xhr.responseText);
          } catch (err) {
            /* non-JSON error page (e.g. a proxy error) — body stays {} */
          }
          if (xhr.status >= 200 && xhr.status < 300) resolve(body);
          else reject(new Error(body.error || `Fehler (${xhr.status})`));
        });
        xhr.addEventListener("error", () => reject(new Error("Upload fehlgeschlagen (Netzwerkfehler)")));
        xhr.send(fd);
      });
      resultEl.innerHTML = `
        <div class="share-result">
          <p class="muted">Link erstellt:</p>
          <div class="share-link-row">
            <input type="text" readonly value="${escapeHtml(data.url)}" id="new-link-input">
            <button type="button" class="btn btn-primary" id="copy-new-link-btn">Kopieren</button>
          </div>
        </div>
      `;
      document.getElementById("copy-new-link-btn").addEventListener("click", async () => {
        const input = document.getElementById("new-link-input");
        input.select();
        await navigator.clipboard.writeText(input.value);
        const b = document.getElementById("copy-new-link-btn");
        b.textContent = "Kopiert!";
        setTimeout(() => (b.textContent = "Kopieren"), 1200);
      });
      pendingFile = null;
      fileInput.value = "";
      optionsEl.classList.add("hidden");
      announce("Upload abgeschlossen. Link wurde erstellt.");
      reloadShares();
    } catch (err) {
      resultEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      announce(`Upload fehlgeschlagen: ${err.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  renderShareList();
}

render();
reloadShares();
