// Progressive enhancement for the public /u/:token file-request page. The plain <form
// enctype="multipart/form-data" action="/u/:token/simple"> in the HTML already works with no JS
// at all (one request, one or more files, no progress) — this script only takes over when it can
// run, to add per-file progress/speed/ETA and chunked resumable upload for large files. Loaded
// only via <script src>, so if anything here throws before the submit listener attaches, the
// native form submission still goes through.
(function () {
  const root = document.getElementById("request-app");
  if (!root) return;
  const token = root.dataset.token;
  const maxFiles = Number(root.dataset.maxFiles) || Infinity;
  const form = document.getElementById("request-form");
  const dropZone = document.getElementById("req-drop-zone");
  const fileInput = document.getElementById("req-file-input");
  const queueEl = document.getElementById("req-queue");
  const submitBtn = document.getElementById("req-submit-btn");
  let queue = [];

  function formatSize(bytes) {
    const units = ["B", "KB", "MB", "GB"];
    let v = bytes;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i++;
    }
    return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
  }

  function esc(text) {
    const d = document.createElement("div");
    d.textContent = text == null ? "" : String(text);
    return d.innerHTML;
  }

  // Passwort anzeigen (Credential-Regel: maskiert, mit Auge-Aufdecken) — ohne Skript bleibt das Feld ein normales Passwortfeld.
  const pwField = document.getElementById("req-password");
  if (pwField) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "btn btn-ghost btn-sm";
    toggle.textContent = "Anzeigen";
    toggle.setAttribute("aria-pressed", "false");
    toggle.setAttribute("aria-controls", "req-password");
    toggle.addEventListener("click", () => {
      const show = pwField.type === "password";
      pwField.type = show ? "text" : "password";
      toggle.textContent = show ? "Verbergen" : "Anzeigen";
      toggle.setAttribute("aria-pressed", String(show));
    });
    pwField.insertAdjacentElement("afterend", toggle);
  }

  function renderQueue() {
    queueEl.innerHTML = queue
      .map(
        (item, i) => `
      <div class="queue-item" data-i="${i}">
        <div>${esc(item.file.name)} <span class="muted">(${formatSize(item.file.size)})</span></div>
        <div class="progress-bar"><div class="progress-bar-fill" style="width:${item.pct || 0}%"></div></div>
        <div class="${String(item.status).startsWith("Fehler") ? "field-error" : "muted"}" data-role="status">${esc(item.status || "wartet")}</div>
      </div>`
      )
      .join("");
  }

  function addFiles(fileList) {
    for (const f of fileList) {
      if (queue.length >= maxFiles) break;
      queue.push({ file: f, pct: 0, status: "wartet" });
    }
    renderQueue();
  }

  fileInput.addEventListener("change", () => addFiles(fileInput.files));
  dropZone.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (ev) => {
    ev.preventDefault();
    dropZone.classList.remove("drag-over");
    if (ev.dataTransfer.files.length) addFiles(ev.dataTransfer.files);
  });

  form.addEventListener("submit", (ev) => {
    if (typeof fetch !== "function" || queue.length === 0) return; // let the native multipart fallback handle it
    ev.preventDefault();
    runUpload();
  });

  async function runUpload() {
    const senderName = document.getElementById("req-sender").value.trim();
    const noteEl = document.getElementById("req-note");
    const pwEl = document.getElementById("req-password");
    if (!senderName) {
      document.getElementById("req-sender").focus();
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = "Wird hochgeladen…";
    let anyFailed = false;
    for (const item of queue) {
      if (item.status === "fertig") continue;
      item.status = "läuft…";
      renderQueue();
      try {
        await uploadFileChunked(item.file, {
          initUrl: `/u/${token}/uploads`,
          extraInit: { senderName, password: pwEl ? pwEl.value : undefined, note: noteEl ? noteEl.value : "" },
          chunkUrl: (id) => `/u/${token}/uploads/${id}`,
          completeUrl: (id) => `/u/${token}/uploads/${id}/complete`,
          onProgress: ({ loaded, total, bytesPerSec }) => {
            item.pct = Math.round((loaded / total) * 100);
            const row = queueEl.querySelector(`[data-i="${queue.indexOf(item)}"]`);
            if (row) {
              row.querySelector(".progress-bar-fill").style.width = item.pct + "%";
              const speed = formatSpeed(bytesPerSec);
              const eta = formatEta(loaded, total, bytesPerSec);
              row.querySelector('[data-role="status"]').textContent = `${item.pct}%${speed ? " · " + speed : ""}${eta ? " · " + eta : ""}`;
            }
          },
        });
        item.status = "fertig";
      } catch (e) {
        item.status = "Fehler: " + e.message;
        anyFailed = true;
      }
      renderQueue();
    }
    submitBtn.disabled = false;
    if (anyFailed) {
      submitBtn.textContent = "Erneut versuchen";
      return;
    }
    document.querySelector(".public-card").innerHTML = `
      <div class="public-center">
        <div class="public-icon"><svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg></div>
        <h1>Danke, Upload abgeschlossen</h1>
        <p class="public-sub">Die Dateien wurden übertragen. Dieses Fenster kann geschlossen werden.</p>
      </div>`;
  }
})();
