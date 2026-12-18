// OCR: PDF oder Bild hochladen, Sprache(n) wählen, als durchsuchbares PDF oder reinen Text
// zurückbekommen. Bei vielen Seiten dauert die Erkennung — die Statusmeldung sagt das dazu.
(function () {
  const TITLE = "OCR — Text aus Scans";
  const INTRO = "Gescanntes PDF oder Bild hochladen — Texterkennung läuft lokal über Tesseract im Container (Deutsch + Englisch).";

  function renderIdle(error) {
    view.innerHTML = `
      ${toolHeader(TITLE, INTRO)}
      <div class="card">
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
        ${toolHeader(TITLE, `<strong>${escapeHtml(file.name)}</strong> — ${formatBytes(file.size)}`)}
        <div class="card">
          <div class="options-row">
            <label>Sprache(n)</label>
            <div class="checkbox-row"><input id="lang-deu" type="checkbox" ${langs.deu ? "checked" : ""}><label for="lang-deu">Deutsch</label></div>
            <div class="checkbox-row"><input id="lang-eng" type="checkbox" ${langs.eng ? "checked" : ""}><label for="lang-eng">Englisch</label></div>
          </div>
          <div class="options-row">
            <label>Ergebnis</label>
            ${choiceChipsHtml([{ id: "pdf", label: "Durchsuchbares PDF" }, { id: "text", label: "Reiner Text" }], outputType, { attr: "data-type", label: "Ergebnis", cls: "" })}
          </div>
          <button type="button" class="btn btn-primary mt-4" id="go-btn">Erkennen</button>
          <button type="button" class="btn btn-ghost mt-4" id="cancel-btn">Andere Datei wählen</button>
        </div>
      `;
      view.querySelectorAll("[data-type]").forEach((btn) => btn.addEventListener("click", () => {
        // Sprachwahl vor dem Neuzeichnen merken (sonst springt sie bei jedem Wechsel der Ausgabeart zurück).
        langs = { deu: document.getElementById("lang-deu").checked, eng: document.getElementById("lang-eng").checked };
        outputType = btn.dataset.type;
        draw();
      }));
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
      const out = await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "-ocr." + (outputType === "text" ? "txt" : "pdf"));
      renderFileResultView(TITLE, INTRO, out, { onAgain: () => renderIdle() });
    } catch (err) {
      renderIdle(err.message);
    }
  }

  window.renderOcr = renderIdle;
})();
