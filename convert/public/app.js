const view = document.getElementById("view");

const CATEGORY_LABELS = { image: "Bild", audio: "Audio", video: "Video" };
const FORMAT_LABELS = {
  jpeg: "JPEG", png: "PNG", webp: "WebP", avif: "AVIF", tiff: "TIFF",
  mp3: "MP3", wav: "WAV", ogg: "OGG", flac: "FLAC", aac: "AAC",
  mp4: "MP4", webm: "WebM", mov: "MOV", avi: "AVI",
};

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

function formatBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}

async function api(path, opts) {
  const res = await fetch(path, opts);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Fehler (${res.status})`);
  }
  return res;
}

function renderIdle(error) {
  view.innerHTML = `
    <div class="convert-card">
      <h1>Dateien umwandeln</h1>
      <p class="muted">Bild, Audio oder Video hochladen (auch mehrere auf einmal) — passende Zielformate werden automatisch vorgeschlagen. Dateien werden direkt auf dem Server verarbeitet und danach sofort wieder gelöscht.</p>
      <label for="file-input" class="dropzone" id="dropzone">
        <span class="dropzone-title">Datei(en) hierher ziehen oder klicken</span>
        <span class="muted">Bilder: JPG, PNG, WebP, AVIF, TIFF, GIF · Audio: MP3, WAV, OGG, FLAC, AAC, M4A · Video: MP4, MOV, AVI, MKV, WebM</span>
        <input id="file-input" type="file" multiple class="visually-hidden">
      </label>
      ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
      <button type="button" class="btn btn-ghost" id="contacts-mode-btn" style="margin-top:var(--space-4);">Kontakte für 3CX konvertieren</button>
    </div>
  `;
  document.getElementById("contacts-mode-btn").addEventListener("click", () => renderContactsIdle());
  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("file-input");
  fileInput.addEventListener("change", () => {
    handleFileSelection(fileInput.files);
  });
  ["dragover", "dragenter"].forEach((evt) =>
    dropzone.addEventListener(evt, (ev) => {
      ev.preventDefault();
      dropzone.classList.add("drag-over");
    })
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropzone.addEventListener(evt, (ev) => {
      ev.preventDefault();
      dropzone.classList.remove("drag-over");
    })
  );
  dropzone.addEventListener("drop", (ev) => {
    handleFileSelection(ev.dataTransfer.files);
  });
}

function handleFileSelection(fileList) {
  const files = Array.from(fileList);
  if (files.length === 0) return;
  if (files.length === 1) uploadFile(files[0]);
  else uploadBatch(files);
}

function renderBusy(message) {
  view.innerHTML = `
    <div class="convert-card">
      <p class="muted">${escapeHtml(message)}</p>
    </div>
  `;
}

const AUDIO_SAMPLE_RATES = [8000, 11025, 16000, 22050, 44100, 48000];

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
                         ${[100, 75, 50, 25]
                           .map((p) => `<button type="button" class="btn btn-ghost preset-btn" data-pct="${p}">${p}%</button>`)
                           .join("")}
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

function renderReady(job) {
  let selectedTarget = null;
  let applyPreset3cx = false;

  function draw() {
    view.innerHTML = `
      <div class="convert-card">
        <h1>${escapeHtml(job.originalName)}</h1>
        <p class="muted">${CATEGORY_LABELS[job.category]} erkannt (.${job.sourceExt}) · ${formatBytes(job.size)}${
      job.dimensions ? ` · ${job.dimensions.width}×${job.dimensions.height}px` : ""
    }</p>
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
    document.getElementById("cancel-btn").addEventListener("click", () => renderIdle());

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
        } else {
          const sampleRate = document.getElementById("opt-samplerate").value;
          const channels = document.getElementById("opt-channels").value;
          const bitDepth = document.getElementById("opt-bitdepth") ? document.getElementById("opt-bitdepth").value : "";
          if (sampleRate) options.sampleRate = sampleRate;
          if (channels) options.channels = channels;
          if (bitDepth) options.bitDepth = bitDepth;
        }
        convertJob(job.jobId, options, job.originalName);
      });
    }
  }

  draw();
}

async function uploadFile(file) {
  renderBusy(`Lade "${file.name}" hoch...`);
  const fd = new FormData();
  fd.append("file", file);
  try {
    const res = await api("/api/upload", { method: "POST", body: fd });
    const data = await res.json();
    renderReady({ ...data, size: file.size });
  } catch (err) {
    renderIdle(err.message);
  }
}

async function uploadBatch(files) {
  renderBusy(`Lade ${files.length} Dateien hoch...`);
  const fd = new FormData();
  files.forEach((f) => fd.append("files", f));
  try {
    const res = await api("/api/upload-batch", { method: "POST", body: fd });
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
      <div class="convert-card">
        <h1>${batch.jobs.length} Dateien (${CATEGORY_LABELS[batch.category]})</h1>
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
        } else {
          const sampleRate = document.getElementById("opt-samplerate").value;
          const channels = document.getElementById("opt-channels").value;
          const bitDepth = document.getElementById("opt-bitdepth") ? document.getElementById("opt-bitdepth").value : "";
          if (sampleRate) options.sampleRate = sampleRate;
          if (channels) options.channels = channels;
          if (bitDepth) options.bitDepth = bitDepth;
        }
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
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "umgewandelt.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    renderIdle();
  } catch (err) {
    renderIdle(err.message);
  }
}

async function convertJob(jobId, options, originalName) {
  const target = options.target;
  renderBusy(`Wandle in ${FORMAT_LABELS[target] || target.toUpperCase()} um...`);
  try {
    const res = await api(`/api/convert/${jobId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(options),
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = originalName.replace(/\.[^./]+$/, "") + "." + target;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    renderIdle();
  } catch (err) {
    renderIdle(err.message);
  }
}

// --- Kontakte für 3CX ---
// Deliberately separate from the image/audio/video flow above (own dropzone, own endpoint, no
// target-format picker) — a contact list has exactly one possible output shape, so there's
// nothing to choose between, just upload -> check the preview -> download.
const CONTACTS_PREVIEW_COLS = ["FirstName", "LastName", "Company", "Mobile", "Business", "Email"];
const CONTACTS_COL_LABELS = { FirstName: "Vorname", LastName: "Nachname", Company: "Firma", Mobile: "Mobil", Business: "Geschäftlich", Email: "E-Mail" };

function renderContactsIdle(error) {
  view.innerHTML = `
    <div class="convert-card">
      <h1>Kontakte für 3CX</h1>
      <p class="muted">CSV oder Excel-Datei hochladen (Outlook-Export, alte TK-Anlage, CRM, eigene Tabelle) — wird ins 3CX-Import-Format gebracht: Umlaute vereinheitlicht, Anrede/Titel vom Namen getrennt, Rufnummern bereinigt (Amtsholung entfernt, Auslandsnummern erhalten), Mobilnummer immer an erster Stelle.</p>
      <label for="contacts-file-input" class="dropzone" id="contacts-dropzone">
        <span class="dropzone-title">Datei hierher ziehen oder klicken</span>
        <span class="muted">CSV, XLSX, XLS</span>
        <input id="contacts-file-input" type="file" accept=".csv,.xlsx,.xls,.xlsm" class="visually-hidden">
      </label>
      ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
      <button type="button" class="btn btn-ghost" id="back-btn" style="margin-top:var(--space-4);">← Zurück zu Bild/Audio/Video</button>
    </div>
  `;
  const dropzone = document.getElementById("contacts-dropzone");
  const fileInput = document.getElementById("contacts-file-input");
  fileInput.addEventListener("change", () => {
    if (fileInput.files[0]) uploadContacts(fileInput.files[0]);
  });
  ["dragover", "dragenter"].forEach((evt) =>
    dropzone.addEventListener(evt, (ev) => {
      ev.preventDefault();
      dropzone.classList.add("drag-over");
    })
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropzone.addEventListener(evt, (ev) => {
      ev.preventDefault();
      dropzone.classList.remove("drag-over");
    })
  );
  dropzone.addEventListener("drop", (ev) => {
    if (ev.dataTransfer.files[0]) uploadContacts(ev.dataTransfer.files[0]);
  });
  document.getElementById("back-btn").addEventListener("click", () => renderIdle());
}

async function uploadContacts(file) {
  renderBusy(`Verarbeite "${file.name}"...`);
  const fd = new FormData();
  fd.append("file", file);
  try {
    const res = await api("/api/contacts/convert", { method: "POST", body: fd });
    const data = await res.json();
    renderContactsResult(data, file.name);
  } catch (err) {
    renderContactsIdle(err.message);
  }
}

function renderContactsResult(data, originalName) {
  const downloadName = originalName.replace(/\.[^./]+$/, "") + "_3cx.csv";
  view.innerHTML = `
    <div class="convert-card">
      <h1>${data.count} Kontakt${data.count === 1 ? "" : "e"} umgewandelt</h1>
      <p class="muted">Kurz gegenprüfen — Namen sauber getrennt? Mobilnummer gefüllt?</p>
      ${
        data.preview.length > 0
          ? `<div class="table-scroll">
               <table class="preview-table">
                 <thead><tr>${CONTACTS_PREVIEW_COLS.map((c) => `<th>${escapeHtml(CONTACTS_COL_LABELS[c])}</th>`).join("")}</tr></thead>
                 <tbody>
                   ${data.preview
                     .map((row) => `<tr>${CONTACTS_PREVIEW_COLS.map((c) => `<td>${escapeHtml(row[c] || "—")}</td>`).join("")}</tr>`)
                     .join("")}
                 </tbody>
               </table>
             </div>
             ${data.count > data.preview.length ? `<p class="muted">… und ${data.count - data.preview.length} weitere.</p>` : ""}`
          : `<p class="field-error">Keine verwertbaren Kontakte gefunden — passt das Dateiformat?</p>`
      }
      <button type="button" class="btn btn-primary" id="dl-contacts-btn" style="margin-top:var(--space-4);" ${
        data.count === 0 ? "disabled" : ""
      }>3CX-CSV herunterladen</button>
      <button type="button" class="btn btn-ghost" id="another-btn" style="margin-top:var(--space-3);">Andere Datei</button>
    </div>
  `;
  const dlBtn = document.getElementById("dl-contacts-btn");
  if (data.count > 0) {
    dlBtn.addEventListener("click", () => {
      const blob = new Blob([data.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = downloadName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  }
  document.getElementById("another-btn").addEventListener("click", () => renderContactsIdle());
}

renderIdle();
