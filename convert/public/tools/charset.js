// Zeichensatz (ANSI/CP1252/ISO-8859-1 <-> UTF-8, mit/ohne BOM) und Zeilenenden (CRLF/LF/CR) für
// Textdateien aus alten Exporten — erst Erkennung mit Vorschau, dann Zielformat wählen.
(function () {
  const ENCODING_OPTIONS = [
    { id: "utf-8", label: "UTF-8" },
    { id: "windows-1252", label: "Windows-1252 (ANSI)" },
    { id: "iso-8859-1", label: "ISO-8859-1 (Latin-1)" },
  ];
  const LINE_ENDING_LABELS = { crlf: "Windows (CRLF)", lf: "Unix/Mac (LF)", cr: "klassisches Mac (CR)", gemischt: "gemischt", keine: "keine Zeilenumbrüche" };

  function renderIdle(error) {
    view.innerHTML = `
      ${toolBackLink()}
      <div class="card">
        <h1>Zeichensatz & Zeilenenden</h1>
        <p class="muted">Textdatei aus einer alten TK-Anlage, einem CRM oder Unix-System hochladen — Zeichensatz und Zeilenenden werden erkannt und lassen sich gezielt umwandeln.</p>
        ${dropzoneHtml("charset-input", "Datei hierher ziehen oder klicken", "CSV, TXT und ähnliche Textdateien")}
        ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
      </div>
    `;
    wireDropzone(document.getElementById("charset-input-zone"), document.getElementById("charset-input"), (files) => files[0] && detect(files[0]));
  }

  async function detect(file) {
    renderBusy(`Erkenne "${file.name}"...`);
    try {
      const info = await (await apiUpload("/api/text/detect", { file })).json();
      renderOptions(file, info);
    } catch (err) {
      renderIdle(err.message);
    }
  }

  function renderOptions(file, info) {
    function draw() {
      view.innerHTML = `
        ${toolBackLink()}
        <div class="card">
          <h1>${escapeHtml(file.name)}</h1>
          <p class="muted">Erkannt: ${escapeHtml(info.encodingLabel)} · Zeilenenden: ${LINE_ENDING_LABELS[info.lineEnding] || info.lineEnding} · ${formatBytes(info.sizeBytes)}</p>
          <div class="table-scroll" style="max-height:200px; overflow-y:auto;"><pre style="margin:0; padding:var(--space-3); font-family:var(--font-mono); font-size:var(--fs-sm); white-space:pre-wrap;">${escapeHtml(info.preview.slice(0, 1000))}</pre></div>
          <div class="options-row" style="margin-top:var(--space-4);">
            <label for="cs-to">Ziel-Zeichensatz</label>
            <select id="cs-to">${ENCODING_OPTIONS.map((o) => `<option value="${o.id}" ${o.id === "utf-8" ? "selected" : ""}>${o.label}</option>`).join("")}</select>
          </div>
          <div class="options-row">
            <label for="cs-line">Ziel-Zeilenenden</label>
            <select id="cs-line">
              <option value="lf">Unix/Mac (LF)</option>
              <option value="crlf">Windows (CRLF)</option>
              <option value="cr">klassisches Mac (CR)</option>
            </select>
          </div>
          <div class="checkbox-row" id="bom-row" style="display:none;">
            <input id="cs-bom" type="checkbox">
            <label for="cs-bom">BOM voranstellen</label>
          </div>
          <button type="button" class="btn btn-primary" id="cs-go" style="margin-top:var(--space-4);">Umwandeln</button>
          <button type="button" class="btn btn-ghost" id="cs-cancel" style="margin-top:var(--space-3);">Andere Datei wählen</button>
        </div>
      `;
      const toSelect = document.getElementById("cs-to");
      const bomRow = document.getElementById("bom-row");
      const syncBom = () => { bomRow.style.display = toSelect.value === "utf-8" ? "flex" : "none"; };
      toSelect.addEventListener("change", syncBom);
      syncBom();
      document.getElementById("cs-cancel").addEventListener("click", () => renderIdle());
      document.getElementById("cs-go").addEventListener("click", () => {
        convert(file, {
          fromEncoding: info.encoding.replace("-bom", ""),
          toEncoding: toSelect.value,
          toLineEnding: document.getElementById("cs-line").value,
          addBom: document.getElementById("cs-bom") ? document.getElementById("cs-bom").checked : false,
        });
      });
    }
    draw();
  }

  async function convert(file, fields) {
    renderBusy("Wandle um...");
    try {
      const res = await apiUpload("/api/text/convert", { file, fields });
      await downloadResponse(res, file.name);
      renderIdle();
    } catch (err) {
      renderIdle(err.message);
    }
  }

  window.renderCharset = renderIdle;
})();
