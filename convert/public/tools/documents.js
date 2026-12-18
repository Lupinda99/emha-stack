// Dokumente <-> PDF (LibreOffice headless im Container). Zweistufig wie das Bild/Audio/Video-
// Werkzeug: erst hochladen und die möglichen Zielformate für DIESE Datei zeigen, dann umwandeln.
(function () {
  const LABELS = { pdf: "PDF", docx: "Word (.docx)", odt: "OpenDocument Text (.odt)", xlsx: "Excel (.xlsx)", ods: "OpenDocument Tabelle (.ods)", pptx: "PowerPoint (.pptx)", odp: "OpenDocument Präsentation (.odp)" };

  const TITLE = "Dokumente umwandeln";
  const INTRO = "Word, Excel, PowerPoint, OpenDocument oder RTF hochladen — läuft lokal über LibreOffice im Container, nichts verlässt den Server.";

  function renderIdle(error) {
    view.innerHTML = `
      ${toolHeader(TITLE, INTRO)}
      <div class="card">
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
        ${toolHeader(TITLE, `<strong>${escapeHtml(file.name)}</strong> — ${escapeHtml(info.label)} erkannt · ${formatBytes(file.size)}`)}
        <div class="card">
          <p class="muted">In welches Format umwandeln?</p>
          ${choiceChipsHtml(info.targets.map((t) => ({ id: t, label: LABELS[t] || t.toUpperCase() })), target)}
          <button type="button" class="btn btn-primary mt-4" id="go-btn">Umwandeln</button>
          <button type="button" class="btn btn-ghost mt-4" id="cancel-btn">Andere Datei wählen</button>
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
      const out = await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "." + target);
      renderFileResultView(TITLE, INTRO, out, { onAgain: () => renderIdle() });
    } catch (err) {
      renderIdle(err.message);
    }
  }

  window.renderDocuments = renderIdle;
})();
