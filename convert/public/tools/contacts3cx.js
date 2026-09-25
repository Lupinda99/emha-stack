// Kontakte -> 3CX-Import-CSV. Eigenständig vom allgemeinen Kontakte-Werkzeug (tools/contacts.js):
// feste Spaltenform, Umlaute vereinfacht, Rufnummern von der Amtsholung befreit — genau das
// Format, das die 3CX-Telefonanlage beim Import erwartet.
(function () {
  const PREVIEW_COLS = ["FirstName", "LastName", "Company", "Mobile", "Business", "Email"];
  const COL_LABELS = { FirstName: "Vorname", LastName: "Nachname", Company: "Firma", Mobile: "Mobil", Business: "Geschäftlich", Email: "E-Mail" };

  function renderIdle(error) {
    view.innerHTML = `
      ${toolBackLink()}
      <div class="card">
        <h1>Kontakte für 3CX</h1>
        <p class="muted">CSV oder Excel-Datei hochladen (Outlook-Export, alte TK-Anlage, CRM, eigene Tabelle) — wird ins 3CX-Import-Format gebracht: Umlaute vereinheitlicht, Anrede/Titel vom Namen getrennt, Rufnummern bereinigt (Amtsholung entfernt, Auslandsnummern erhalten), Mobilnummer immer an erster Stelle.</p>
        ${dropzoneHtml("contacts-file-input", "Datei hierher ziehen oder klicken", "CSV, XLSX, XLS", 'accept=".csv,.xlsx,.xls,.xlsm"')}
        ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
      </div>
    `;
    const dropzone = document.getElementById("contacts-file-input-zone");
    const fileInput = document.getElementById("contacts-file-input");
    wireDropzone(dropzone, fileInput, (files) => files[0] && uploadContacts(files[0]));
  }

  async function uploadContacts(file) {
    renderBusy(`Verarbeite "${file.name}"...`);
    try {
      const res = await apiUpload("/api/contacts/convert", { file });
      const data = await res.json();
      renderResult(data, file.name);
    } catch (err) {
      renderIdle(err.message);
    }
  }

  function renderResult(data, originalName) {
    const downloadName = originalName.replace(/\.[^./]+$/, "") + "_3cx.csv";
    view.innerHTML = `
      ${toolBackLink()}
      <div class="card">
        <h1>${data.count} Kontakt${data.count === 1 ? "" : "e"} umgewandelt</h1>
        <p class="muted">Kurz gegenprüfen — Namen sauber getrennt? Mobilnummer gefüllt?</p>
        ${
          data.preview.length > 0
            ? `<div class="table-scroll">
                 <table class="data-table no-cards">
                   <thead><tr>${PREVIEW_COLS.map((c) => `<th>${escapeHtml(COL_LABELS[c])}</th>`).join("")}</tr></thead>
                   <tbody>
                     ${data.preview
                       .map((row) => `<tr>${PREVIEW_COLS.map((c) => `<td>${escapeHtml(row[c] || "—")}</td>`).join("")}</tr>`)
                       .join("")}
                   </tbody>
                 </table>
               </div>
               ${data.count > data.preview.length ? `<p class="muted">… und ${data.count - data.preview.length} weitere.</p>` : ""}`
            : `<p class="field-error">Keine verwertbaren Kontakte gefunden — passt das Dateiformat?</p>`
        }
        <button type="button" class="btn btn-primary" id="dl-btn" style="margin-top:var(--space-4);" ${data.count === 0 ? "disabled" : ""}>3CX-CSV herunterladen</button>
        <button type="button" class="btn btn-ghost" id="another-btn" style="margin-top:var(--space-3);">Andere Datei</button>
      </div>
    `;
    const dlBtn = document.getElementById("dl-btn");
    if (data.count > 0) {
      dlBtn.addEventListener("click", () => downloadBlob(new Blob([data.csv], { type: "text/csv;charset=utf-8" }), downloadName));
    }
    document.getElementById("another-btn").addEventListener("click", () => renderIdle());
  }

  window.renderContacts3cx = renderIdle;
})();
