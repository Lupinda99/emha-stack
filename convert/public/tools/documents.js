// Dokumente <-> PDF (LibreOffice headless im Container). Zweistufig wie das Bild/Audio/Video-
// Werkzeug: erst hochladen und die möglichen Zielformate für DIESE Datei zeigen, dann umwandeln.
(function () {
  const LABELS = { pdf: "PDF", docx: "Word (.docx)", odt: "OpenDocument Text (.odt)", xlsx: "Excel (.xlsx)", ods: "OpenDocument Tabelle (.ods)", pptx: "PowerPoint (.pptx)", odp: "OpenDocument Präsentation (.odp)" };

  function renderIdle(error) {
    view.innerHTML = `
      ${toolBackLink()}
      <div class="card">
        <h1>Dokumente umwandeln</h1>
        <p class="muted">Word, Excel, PowerPoint, OpenDocument oder RTF hochladen — läuft lokal über LibreOffice im Container, nichts verlässt den Server.</p>
        ${dropzoneHtml("doc-input", "Datei hierher ziehen oder klicken", "DOCX, DOC, ODT, RTF, XLSX, XLS, ODS, PPTX, PPT, ODP, PDF")}
        ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
      </div>
    `;
    const dropzone = document.getElementById("doc-input-zone");
    const fileInput = document.getElementById("doc-input");
    wireDropzone(dropzone, fileInput, (files) => files[0] && upload(files[0]));
  }

  async function upload(file) {
    renderBusy(`Prüfe "${file.name}"...`);
    try {
      const res = await apiUpload("/api/documents/info", { file });
      const data = await res.json();
      renderOptions(file, data);
    } catch (err) {
      renderIdle(err.message);
    }
  }

  function renderOptions(file, info) {
    let target = info.targets[0];
    function draw() {
      view.innerHTML = `
        ${toolBackLink()}
        <div class="card">
          <h1>${escapeHtml(file.name)}</h1>
          <p class="muted">${info.label} erkannt · ${formatBytes(file.size)}</p>
          <p class="muted">In welches Format umwandeln?</p>
          <div class="target-grid">
            ${info.targets.map((t) => `<button type="button" class="btn ${t === target ? "btn-primary" : "btn-ghost"} target-btn" data-target="${t}">${LABELS[t] || t.toUpperCase()}</button>`).join("")}
          </div>
          <button type="button" class="btn btn-primary" id="go-btn" style="margin-top:var(--space-4);">Umwandeln</button>
          <button type="button" class="btn btn-ghost" id="cancel-btn" style="margin-top:var(--space-3);">Andere Datei wählen</button>
        </div>
      `;
      view.querySelectorAll(".target-btn").forEach((btn) => btn.addEventListener("click", () => { target = btn.dataset.target; draw(); }));
      document.getElementById("cancel-btn").addEventListener("click", () => renderIdle());
      document.getElementById("go-btn").addEventListener("click", () => convert(file, target));
    }
    draw();
  }

  async function convert(file, target) {
    renderBusy(`Wandle in ${LABELS[target] || target.toUpperCase()} um... das kann bei größeren Dateien etwas dauern.`);
    try {
      const res = await apiUpload("/api/documents/convert", { file, fields: { target } });
      await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "." + target);
      renderIdle();
    } catch (err) {
      renderIdle(err.message);
    }
  }

  window.renderDocuments = renderIdle;
})();
