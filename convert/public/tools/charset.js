// Zeichensatz (ANSI/CP1252/ISO-8859-1 <-> UTF-8, mit/ohne BOM) und Zeilenenden (CRLF/LF/CR) für
// Textdateien aus alten Exporten — erst Erkennung mit Vorschau, dann Zielformat wählen.
(function () {
  const ENCODING_OPTIONS = [
    { id: "utf-8", label: "UTF-8" },
    { id: "windows-1252", label: "Windows-1252 (ANSI)" },
    { id: "iso-8859-1", label: "ISO-8859-1 (Latin-1)" },
  ];
  const LINE_ENDING_LABELS = { crlf: "Windows (CRLF)", lf: "Unix/Mac (LF)", cr: "klassisches Mac (CR)", gemischt: "gemischt", keine: "keine Zeilenumbrüche" };

  const TITLE = "Zeichensatz & Zeilenenden";
  const INTRO = "Textdatei aus einer alten TK-Anlage, einem CRM oder Unix-System hochladen — Zeichensatz und Zeilenenden werden erkannt und lassen sich gezielt umwandeln.";

  function renderIdle(error) {
    view.innerHTML = `
      ${toolHeader(TITLE, INTRO)}
      <div class="card">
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
        ${toolHeader(TITLE, `<strong>${escapeHtml(file.name)}</strong> — erkannt: ${escapeHtml(info.encodingLabel)} · Zeilenenden: ${escapeHtml(LINE_ENDING_LABELS[info.lineEnding] || info.lineEnding)} · ${formatBytes(info.sizeBytes)}`)}
        <div class="card">
          <div class="table-scroll text-preview"><pre>${escapeHtml(info.preview.slice(0, 1000))}</pre></div>
          <div class="options-row mt-4">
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
          <div class="checkbox-row hidden" id="bom-row">
            <input id="cs-bom" type="checkbox">
            <label for="cs-bom">BOM voranstellen</label>
          </div>
          <button type="button" class="btn btn-primary mt-4" id="cs-go">Umwandeln</button>
          <button type="button" class="btn btn-ghost mt-4" id="cs-cancel">Andere Datei wählen</button>
        </div>
      `;
      const toSelect = document.getElementById("cs-to");
      const bomRow = document.getElementById("bom-row");
      const syncBom = () => { bomRow.classList.toggle("hidden", toSelect.value !== "utf-8"); };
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
      const out = await downloadResponse(res, file.name);
      renderFileResultView(TITLE, INTRO, out, { onAgain: () => renderIdle() });
    } catch (err) {
      renderIdle(err.message);
    }
  }

  window.renderCharset = renderIdle;
})();
