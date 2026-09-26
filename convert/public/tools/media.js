// Bild/Audio/Video umwandeln — Einzel- und Batch-Upload mit Job-IDs (Server behält die hochgeladene
// Datei kurz vor, bis ein Zielformat gewählt ist; siehe server.js für den Grund: bei Bildern soll
// man Größe/Qualität sehen und wählen können, bevor überhaupt umgewandelt wird).
(function () {
  const CATEGORY_LABELS = { image: "Bild", audio: "Audio", video: "Video" };
  const FORMAT_LABELS = {
    jpeg: "JPEG", png: "PNG", webp: "WebP", avif: "AVIF", tiff: "TIFF",
    mp3: "MP3", wav: "WAV", ogg: "OGG", flac: "FLAC", aac: "AAC",
    mp4: "MP4", webm: "WebM", mov: "MOV", avi: "AVI",
  };
  const AUDIO_SAMPLE_RATES = [8000, 11025, 16000, 22050, 44100, 48000];

  function renderIdle(error) {
    view.innerHTML = `
      ${toolBackLink()}
      ${toolHeader("Bild, Audio & Video umwandeln", "Datei(en) hochladen (auch mehrere auf einmal) — passende Zielformate werden automatisch vorgeschlagen. Dateien werden direkt auf dem Server verarbeitet und spätestens 30 Minuten nach dem Hochladen gelöscht.")}
      <div class="card">
        ${dropzoneHtml("file-input", "Datei(en) hierher ziehen oder klicken", "Bilder: JPG, PNG, WebP, AVIF, TIFF, GIF, HEIC · Audio: MP3, WAV, OGG, FLAC, AAC, M4A · Video: MP4, MOV, AVI, MKV, WebM", "multiple")}
        ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
      </div>
    `;
    const dropzone = document.getElementById("file-input-zone");
    const fileInput = document.getElementById("file-input");
    wireDropzone(dropzone, fileInput, handleFileSelection);
  }

  function handleFileSelection(fileList) {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    if (files.length === 1) uploadFile(files[0]);
    else uploadBatch(files);
  }

  function optionsPanelHtml(job, target) {
    if (job.category === "image") {
      const dims = job.dimensions;
      return `
        <div class="options-panel">
          ${
            job.isBatch
              ? `<p class="muted">Größenänderung ist bei mehreren Dateien mit unterschiedlichen Maßen nicht sinnvoll — nur bei Einzeldateien verfügbar.</p>`
              : `${
                  dims
                    ? `<div class="options-row">
                         <label>Schnellauswahl</label>
                         <div class="preset-grid">
                           ${[100, 75, 50, 25].map((p) => `<button type="button" class="btn btn-ghost preset-btn" data-pct="${p}">${p}%</button>`).join("")}
                         </div>
                       </div>`
                    : ""
                }
                <div class="options-row">
                  <label for="opt-width">Breite <span class="muted">(optional, px)</span></label>
                  <input id="opt-width" type="number" min="1" placeholder="${dims ? dims.width : ""}">
                </div>
                <div class="options-row">
                  <label for="opt-height">Höhe <span class="muted">(optional, px)</span></label>
                  <input id="opt-height" type="number" min="1" placeholder="${dims ? dims.height : ""}">
                </div>
                ${
                  dims
                    ? `<div class="checkbox-row">
                         <input id="opt-lock" type="checkbox" checked>
                         <label for="opt-lock">Seitenverhältnis beibehalten</label>
                       </div>`
                    : ""
                }`
          }
          ${
            target !== "png"
              ? `<div class="options-row">
                   <label for="opt-quality">Qualität <span class="muted">(optional, 1-100)</span></label>
                   <input id="opt-quality" type="number" min="1" max="100" placeholder="Standard">
                 </div>`
              : ""
          }
        </div>
      `;
    }
    if (job.category === "video") {
      return `
        <div class="options-panel">
          <div class="options-row">
            <label for="opt-start">Start <span class="muted">(optional, Sekunden)</span></label>
            <input id="opt-start" type="number" min="0" step="0.1" placeholder="0">
          </div>
          <div class="options-row">
            <label for="opt-duration">Dauer <span class="muted">(optional, Sekunden — leer = bis Ende)</span></label>
            <input id="opt-duration" type="number" min="0.1" step="0.1" placeholder="ganzes Video">
          </div>
          <div class="options-row">
            <label for="opt-height">Auflösung</label>
            <select id="opt-height">
              <option value="">wie Original</option>
              <option value="1080">höchstens 1080p (Full HD)</option>
              <option value="720">höchstens 720p (HD)</option>
              <option value="480">höchstens 480p</option>
              <option value="360">höchstens 360p</option>
            </select>
          </div>
          <div class="options-row">
            <label for="opt-vquality">Qualität</label>
            <select id="opt-vquality">
              <option value="">automatisch</option>
              <option value="hoch">hoch (größer)</option>
              <option value="mittel">mittel</option>
              <option value="klein">klein (für E-Mail)</option>
            </select>
          </div>
          <div class="options-row">
            <label for="opt-fps">Bildrate</label>
            <select id="opt-fps">
              <option value="">wie Original</option>
              <option value="30">30 Bilder/s</option>
              <option value="25">25 Bilder/s</option>
              <option value="24">24 Bilder/s</option>
            </select>
          </div>
          <label class="check"><input type="checkbox" id="opt-mute"> Ton entfernen</label>
          <p class="muted small">Es wird nur verkleinert, nie vergrößert. „Klein“ und 480p ergeben meist eine Datei, die per E-Mail passt.</p>
        </div>
      `;
    }
    return `
      <div class="options-panel">
        <div class="options-row">
          <label for="opt-samplerate">Samplerate <span class="muted">(optional)</span></label>
          <select id="opt-samplerate">
            <option value="">Original</option>
            ${AUDIO_SAMPLE_RATES.map((r) => `<option value="${r}">${r} Hz</option>`).join("")}
          </select>
        </div>
        <div class="options-row">
          <label for="opt-channels">Kanäle <span class="muted">(optional)</span></label>
          <select id="opt-channels">
            <option value="">Original</option>
            <option value="1">Mono</option>
            <option value="2">Stereo</option>
          </select>
        </div>
        ${
          target === "wav"
            ? `<div class="options-row">
                 <label for="opt-bitdepth">Bit-Tiefe</label>
                 <select id="opt-bitdepth">
                   <option value="16">16 Bit</option>
                   <option value="8">8 Bit</option>
                 </select>
               </div>`
            : ""
        }
      </div>
    `;
  }

  // notice: nach einem Download (ok) oder einem Fehler bleibt die Datei gewählt — ein anderes
  // Zielformat oder ein zweiter Versuch braucht kein neues Hochladen (Server hält die Quelle 30 min).
  function renderReady(job, notice) {
    let selectedTarget = notice && notice.target ? notice.target : null;
    let applyPreset3cx = false;

    function draw() {
      view.innerHTML = `
        ${toolBackLink()}
        ${toolHeader(
          escapeHtml(job.originalName),
          `${CATEGORY_LABELS[job.category]} erkannt (.${job.sourceExt}) · ${formatBytes(job.size)}${
            job.dimensions ? ` · ${job.dimensions.width}×${job.dimensions.height}px` : ""
          }`
        )}
        <div class="card">
          ${notice && notice.error ? `<p class="callout callout-danger" role="alert"><strong>Fehler:</strong> ${escapeHtml(notice.error)}</p>` : ""}
          ${notice && notice.ok ? `<p class="callout callout-ok" role="status"><strong>✓ Heruntergeladen.</strong> Weiteres Format wählen oder eine andere Datei nehmen.</p>` : ""}
          ${
            job.category === "audio"
              ? `<button type="button" class="btn btn-ghost" id="preset-3cx-btn" style="margin-bottom:var(--space-4);">3CX-Ansage (WAV, 8 kHz, Mono, 8 Bit)</button>`
              : ""
          }
          <p class="muted">In welches Format umwandeln?</p>
          <div class="target-grid">
            ${job.targets
              .map(
                (t) =>
                  `<button type="button" class="btn ${t === selectedTarget ? "btn-primary" : "btn-ghost"} target-btn" data-target="${t}">${
                    FORMAT_LABELS[t] || t.toUpperCase()
                  }</button>`
              )
              .join("")}
          </div>
          ${
            selectedTarget
              ? `${optionsPanelHtml(job, selectedTarget)}
                 <button type="button" class="btn btn-primary" id="go-btn" style="margin-top:var(--space-4);">Umwandeln</button>`
              : ""
          }
          <button type="button" class="btn btn-ghost" id="cancel-btn" style="margin-top:var(--space-3);">Andere Datei wählen</button>
        </div>
      `;
      view.querySelectorAll(".target-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          selectedTarget = btn.dataset.target;
          applyPreset3cx = false;
          draw();
        });
      });
      document.getElementById("cancel-btn").addEventListener("click", () => {
        api(`/api/jobs/${encodeURIComponent(job.jobId)}`, { method: "DELETE" }).catch(() => {});
        renderIdle();
      });

      const preset3cxBtn = document.getElementById("preset-3cx-btn");
      if (preset3cxBtn) {
        preset3cxBtn.addEventListener("click", () => {
          selectedTarget = "wav";
          applyPreset3cx = true;
          draw();
        });
      }
      if (applyPreset3cx && selectedTarget === "wav") {
        document.getElementById("opt-samplerate").value = "8000";
        document.getElementById("opt-channels").value = "1";
        document.getElementById("opt-bitdepth").value = "8";
      }

      if (job.category === "image" && selectedTarget && job.dimensions) {
        const widthInput = document.getElementById("opt-width");
        const heightInput = document.getElementById("opt-height");
        const lockCheckbox = document.getElementById("opt-lock");
        const ratio = job.dimensions.width / job.dimensions.height;
        let syncing = false;
        widthInput.addEventListener("input", () => {
          if (syncing || !lockCheckbox.checked || !widthInput.value) return;
          syncing = true;
          heightInput.value = Math.round(Number(widthInput.value) / ratio);
          syncing = false;
        });
        heightInput.addEventListener("input", () => {
          if (syncing || !lockCheckbox.checked || !heightInput.value) return;
          syncing = true;
          widthInput.value = Math.round(Number(heightInput.value) * ratio);
          syncing = false;
        });
        view.querySelectorAll(".preset-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const pct = Number(btn.dataset.pct) / 100;
            widthInput.value = Math.round(job.dimensions.width * pct);
            heightInput.value = Math.round(job.dimensions.height * pct);
          });
        });
      }

      const goBtn = document.getElementById("go-btn");
      if (goBtn) {
        goBtn.addEventListener("click", () => {
          const options = { target: selectedTarget };
          if (job.category === "image") {
            const width = document.getElementById("opt-width").value;
            const height = document.getElementById("opt-height").value;
            const quality = document.getElementById("opt-quality") ? document.getElementById("opt-quality").value : "";
            if (width) options.width = width;
            if (height) options.height = height;
            if (quality) options.quality = quality;
          } else if (job.category === "video") {
            const start = document.getElementById("opt-start").value;
            const duration = document.getElementById("opt-duration").value;
            if (start) options.start = start;
            if (duration) options.duration = duration;
            const height = document.getElementById("opt-height").value;
            const vquality = document.getElementById("opt-vquality").value;
            const fps = document.getElementById("opt-fps").value;
            if (height) options.height = height;
            if (vquality) options.quality = vquality;
            if (fps) options.fps = fps;
            if (document.getElementById("opt-mute").checked) options.mute = "1";
          } else {
            const sampleRate = document.getElementById("opt-samplerate").value;
            const channels = document.getElementById("opt-channels").value;
            const bitDepth = document.getElementById("opt-bitdepth") ? document.getElementById("opt-bitdepth").value : "";
            if (sampleRate) options.sampleRate = sampleRate;
            if (channels) options.channels = channels;
            if (bitDepth) options.bitDepth = bitDepth;
          }
          convertJob(job, options);
        });
      }
    }

    draw();
  }

  async function uploadFile(file) {
    renderBusy(`Lade "${file.name}" hoch...`);
    try {
      const res = await apiUpload("/api/upload", { file });
      const data = await res.json();
      renderReady({ ...data, size: file.size });
    } catch (err) {
      renderIdle(err.message);
    }
  }

  async function uploadBatch(files) {
    renderBusy(`Lade ${files.length} Dateien hoch...`);
    try {
      const res = await apiUpload("/api/upload-batch", { files });
      const data = await res.json();
      renderBatchReady(data);
    } catch (err) {
      renderIdle(err.message);
    }
  }

  function renderBatchReady(batch) {
    let selectedTarget = null;

    function draw() {
      view.innerHTML = `
        ${toolBackLink()}
        ${toolHeader(`${batch.jobs.length} Dateien (${CATEGORY_LABELS[batch.category]})`)}
        <div class="card">
          <ul class="result-list" style="margin-bottom:var(--space-4);">
            ${batch.jobs.map((j) => `<li>${escapeHtml(j.originalName)}</li>`).join("")}
          </ul>
          <p class="muted">In welches Format umwandeln? (gilt für alle Dateien, Ergebnis als ZIP)</p>
          <div class="target-grid">
            ${batch.targets
              .map(
                (t) =>
                  `<button type="button" class="btn ${t === selectedTarget ? "btn-primary" : "btn-ghost"} target-btn" data-target="${t}">${
                    FORMAT_LABELS[t] || t.toUpperCase()
                  }</button>`
              )
              .join("")}
          </div>
          ${
            selectedTarget
              ? `${optionsPanelHtml({ category: batch.category, dimensions: null, isBatch: true }, selectedTarget)}
                 <div class="options-row">
                   <label for="opt-rename">Stapel-Umbenennung <span class="muted">(optional, {n} = Position)</span></label>
                   <input id="opt-rename" type="text" placeholder="z. B. Rechnung-{n}">
                 </div>
                 <button type="button" class="btn btn-primary" id="go-btn" style="margin-top:var(--space-4);">Alle umwandeln</button>`
              : ""
          }
          <button type="button" class="btn btn-ghost" id="cancel-btn" style="margin-top:var(--space-3);">Andere Dateien wählen</button>
        </div>
      `;
      view.querySelectorAll(".target-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          selectedTarget = btn.dataset.target;
          draw();
        });
      });
      document.getElementById("cancel-btn").addEventListener("click", () => renderIdle());
      const goBtn = document.getElementById("go-btn");
      if (goBtn) {
        goBtn.addEventListener("click", () => {
          const options = { target: selectedTarget, jobIds: batch.jobs.map((j) => j.jobId) };
          if (batch.category === "image") {
            const quality = document.getElementById("opt-quality") ? document.getElementById("opt-quality").value : "";
            if (quality) options.quality = quality;
          } else if (batch.category === "video") {
            const start = document.getElementById("opt-start").value;
            const duration = document.getElementById("opt-duration").value;
            if (start) options.start = start;
            if (duration) options.duration = duration;
            const height = document.getElementById("opt-height").value;
            const vquality = document.getElementById("opt-vquality").value;
            const fps = document.getElementById("opt-fps").value;
            if (height) options.height = height;
            if (vquality) options.quality = vquality;
            if (fps) options.fps = fps;
            if (document.getElementById("opt-mute").checked) options.mute = "1";
          } else {
            const sampleRate = document.getElementById("opt-samplerate").value;
            const channels = document.getElementById("opt-channels").value;
            const bitDepth = document.getElementById("opt-bitdepth") ? document.getElementById("opt-bitdepth").value : "";
            if (sampleRate) options.sampleRate = sampleRate;
            if (channels) options.channels = channels;
            if (bitDepth) options.bitDepth = bitDepth;
          }
          const renamePattern = document.getElementById("opt-rename").value.trim();
          if (renamePattern) options.renamePattern = renamePattern;
          convertBatch(options);
        });
      }
    }

    draw();
  }

  async function convertBatch(options) {
    renderBusy(`Wandle ${options.jobIds.length} Dateien um...`);
    try {
      const res = await api("/api/convert-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(options),
      });
      await downloadResponse(res, "umgewandelt.zip");
      renderIdle();
    } catch (err) {
      renderIdle(err.message);
    }
  }

  async function convertJob(job, options) {
    const target = options.target;
    renderBusy(`Wandle in ${FORMAT_LABELS[target] || target.toUpperCase()} um...`);
    try {
      const res = await api(`/api/convert/${job.jobId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(options),
      });
      await downloadResponse(res, job.originalName.replace(/\.[^./]+$/, "") + "." + target);
      renderReady(job, { ok: true });
    } catch (err) {
      // Job abgelaufen (404) → zurück zum Hochladen, sonst bleibt die Datei gewählt.
      if (/abgelaufen|nicht gefunden/i.test(err.message)) renderIdle(err.message);
      else renderReady(job, { error: err.message, target });
    }
  }

  window.renderMedia = renderIdle;
})();
