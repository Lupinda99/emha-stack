// Outlook-Nachricht (.msg) -> .eml + PDF + Anhänge, als ein ZIP.
(function () {
  function renderIdle(error) {
    view.innerHTML = `
      ${toolBackLink()}
      <div class="card">
        <h1>Outlook-Nachricht (.msg)</h1>
        <p class="muted">.msg-Datei hochladen — kommt als ZIP zurück mit der Nachricht als .eml (in jedem Mailprogramm lesbar), als PDF (mit Kopfzeilen) und allen Anhängen im Original.</p>
        ${dropzoneHtml("msg-input", "Datei hierher ziehen oder klicken", ".msg", 'accept=".msg"')}
        ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
      </div>
    `;
    wireDropzone(document.getElementById("msg-input-zone"), document.getElementById("msg-input"), (files) => files[0] && convert(files[0]));
  }

  async function convert(file) {
    renderBusy(`Wandle "${file.name}" um...`);
    try {
      const res = await apiUpload("/api/msg/convert", { file });
      await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + ".zip");
      renderIdle();
    } catch (err) {
      renderIdle(err.message);
    }
  }

  window.renderMsg = renderIdle;
})();
