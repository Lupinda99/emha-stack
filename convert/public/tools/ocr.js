// OCR: PDF oder Bild hochladen, Sprache(n) wählen, als durchsuchbares PDF oder reinen Text
// zurückbekommen. Bei vielen Seiten dauert die Erkennung — die Statusmeldung sagt das dazu.
(function () {
  function renderIdle(error) {
    view.innerHTML = `
      ${toolBackLink()}
      <div class="card">
        <h1>OCR — Text aus Scans</h1>
        <p class="muted">Gescanntes PDF oder Bild hochladen — Texterkennung läuft lokal über Tesseract im Container (Deutsch + Englisch).</p>
        ${dropzoneHtml("ocr-input", "Datei hierher ziehen oder klicken", "PDF, JPG, PNG, TIFF")}
        ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
      </div>
    `;
    wireDropzone(document.getElementById("ocr-input-zone"), document.getElementById("ocr-input"), (files) => files[0] && renderOptions(files[0]));
  }

  function renderOptions(file) {
    let langs = { deu: true, eng: true };
    let outputType = "pdf";
    function draw() {
      view.innerHTML = `
        ${toolBackLink()}
        <div class="card">
          <h1>${escapeHtml(file.name)}</h1>
          <p class="muted">${formatBytes(file.size)}</p>
          <div class="options-row">
            <label>Sprache(n)</label>
            <div class="checkbox-row"><input id="lang-deu" type="checkbox" ${langs.deu ? "checked" : ""}><label for="lang-deu">Deutsch</label></div>
            <div class="checkbox-row"><input id="lang-eng" type="checkbox" ${langs.eng ? "checked" : ""}><label for="lang-eng">Englisch</label></div>
          </div>
          <div class="options-row">
            <label>Ergebnis</label>
            <div class="target-grid">
              <button type="button" class="btn ${outputType === "pdf" ? "btn-primary" : "btn-ghost"}" data-type="pdf">Durchsuchbares PDF</button>
              <button type="button" class="btn ${outputType === "text" ? "btn-primary" : "btn-ghost"}" data-type="text">Reiner Text</button>
            </div>
          </div>
          <button type="button" class="btn btn-primary" id="go-btn" style="margin-top:var(--space-4);">Erkennen</button>
          <button type="button" class="btn btn-ghost" id="cancel-btn" style="margin-top:var(--space-3);">Andere Datei wählen</button>
        </div>
      `;
      view.querySelectorAll("[data-type]").forEach((btn) => btn.addEventListener("click", () => { outputType = btn.dataset.type; draw(); }));
      document.getElementById("cancel-btn").addEventListener("click", () => renderIdle());
      document.getElementById("go-btn").addEventListener("click", () => {
        const selected = [];
        if (document.getElementById("lang-deu").checked) selected.push("deu");
        if (document.getElementById("lang-eng").checked) selected.push("eng");
        run(file, selected, outputType);
      });
    }
    draw();
  }

  async function run(file, langs, outputType) {
    renderBusy("Erkenne Text... bei mehreren Seiten kann das eine Weile dauern.");
    try {
      const res = await apiUpload("/api/ocr", { file, fields: { langs: JSON.stringify(langs), outputType } });
      await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "-ocr." + (outputType === "text" ? "txt" : "pdf"));
      renderIdle();
    } catch (err) {
      renderIdle(err.message);
    }
  }

  window.renderOcr = renderIdle;
})();
