// Allgemeiner Kontakte-Konverter: vCard <-> Google/Outlook-CSV <-> Excel <-> LDIF, mit
// Dubletten-Zusammenführung. Anders als tools/contacts3cx.js bleiben hier Umlaute und
// Originalnamen erhalten — jedes Zielformat hier kann UTF-8.
(function () {
  const TARGETS = [
    { id: "vcard", label: "vCard (.vcf)" },
    { id: "csv", label: "CSV" },
    { id: "xlsx", label: "Excel (.xlsx)" },
    { id: "ldif", label: "LDIF" },
  ];

  function renderIdle(error) {
    view.innerHTML = `
      ${toolBackLink()}
      <div class="card">
        <h1>Kontakte umwandeln</h1>
        <p class="muted">vCard (auch mehrere in einer Datei), Google- oder Outlook-CSV-Export, Excel-Tabelle oder LDIF hochladen — Namen, Firma, Telefonnummern und E-Mails werden erkannt.</p>
        ${dropzoneHtml("contacts-gen-input", "Datei hierher ziehen oder klicken", "vCard (.vcf), CSV, XLSX, LDIF", 'accept=".vcf,.vcard,.csv,.xlsx,.xls,.xlsm,.ldif"')}
        ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
      </div>
    `;
    const dropzone = document.getElementById("contacts-gen-input-zone");
    const fileInput = document.getElementById("contacts-gen-input");
    wireDropzone(dropzone, fileInput, (files) => files[0] && renderOptions(files[0]));
  }

  function renderOptions(file) {
    let target = "vcard";
    function draw() {
      view.innerHTML = `
        ${toolBackLink()}
        <div class="card">
          <h1>${escapeHtml(file.name)}</h1>
          <p class="muted">${formatBytes(file.size)}</p>
          <p class="muted">In welches Format umwandeln?</p>
          <div class="target-grid">
            ${TARGETS.map((t) => `<button type="button" class="btn ${t.id === target ? "btn-primary" : "btn-ghost"} target-btn" data-target="${t.id}">${t.label}</button>`).join("")}
          </div>
          ${
            target === "vcard"
              ? `<div class="options-row" style="margin-top:var(--space-4);">
                   <label for="opt-version">vCard-Version</label>
                   <select id="opt-version"><option value="3.0">3.0 (breite Kompatibilität)</option><option value="4.0">4.0</option></select>
                 </div>`
              : ""
          }
          <div class="checkbox-row" style="margin-top:var(--space-3);">
            <input id="opt-dedupe" type="checkbox" checked>
            <label for="opt-dedupe">Dubletten zusammenführen (gleicher Name + Firma)</label>
          </div>
          <button type="button" class="btn btn-primary" id="go-btn" style="margin-top:var(--space-4);">Umwandeln</button>
          <button type="button" class="btn btn-ghost" id="cancel-btn" style="margin-top:var(--space-3);">Andere Datei wählen</button>
        </div>
      `;
      view.querySelectorAll(".target-btn").forEach((btn) => btn.addEventListener("click", () => { target = btn.dataset.target; draw(); }));
      document.getElementById("cancel-btn").addEventListener("click", () => renderIdle());
      document.getElementById("go-btn").addEventListener("click", () => {
        const dedupe = document.getElementById("opt-dedupe").checked;
        const version = document.getElementById("opt-version") ? document.getElementById("opt-version").value : undefined;
        convert(file, target, dedupe, version);
      });
    }
    draw();
  }

  async function convert(file, target, dedupe, vcardVersion) {
    renderBusy(`Wandle "${file.name}" um...`);
    try {
      const res = await apiUpload("/api/contacts2/convert", { file, fields: { target, dedupe, vcardVersion } });
      const data = await res.json();
      renderResult(data);
    } catch (err) {
      renderIdle(err.message);
    }
  }

  function renderResult(data) {
    const rows = data.preview.map((r) => ({
      name: [r.firstName, r.lastName].filter(Boolean).join(" ") || "—",
      company: r.company || "—",
      email: (r.emails || [])[0] || "—",
      phone: (r.phones || [])[0] ? (r.phones[0].number + " (" + r.phones[0].type + ")") : "—",
    }));
    view.innerHTML = `
      ${toolBackLink()}
      <div class="card">
        <h1>${data.count} Kontakt${data.count === 1 ? "" : "e"} umgewandelt</h1>
        ${data.mergedCount > 0 ? `<p class="muted">${data.mergedCount} Dublette${data.mergedCount === 1 ? "" : "n"} zusammengeführt.</p>` : ""}
        ${
          rows.length > 0
            ? `<div class="table-scroll">
                 <table class="data-table no-cards">
                   <thead><tr><th>Name</th><th>Firma</th><th>E-Mail</th><th>Telefon</th></tr></thead>
                   <tbody>${rows.map((r) => `<tr><td>${escapeHtml(r.name)}</td><td>${escapeHtml(r.company)}</td><td>${escapeHtml(r.email)}</td><td>${escapeHtml(r.phone)}</td></tr>`).join("")}</tbody>
                 </table>
               </div>
               ${data.count > rows.length ? `<p class="muted">… und ${data.count - rows.length} weitere.</p>` : ""}`
            : `<p class="field-error">Keine verwertbaren Kontakte gefunden.</p>`
        }
        <button type="button" class="btn btn-primary" id="dl-btn" style="margin-top:var(--space-4);" ${data.count === 0 ? "disabled" : ""}>Herunterladen</button>
        <button type="button" class="btn btn-ghost" id="another-btn" style="margin-top:var(--space-3);">Andere Datei</button>
      </div>
    `;
    const dlBtn = document.getElementById("dl-btn");
    if (data.count > 0) {
      dlBtn.addEventListener("click", () => {
        const bytes = Uint8Array.from(atob(data.fileBase64), (c) => c.charCodeAt(0));
        downloadBlob(new Blob([bytes]), data.filename);
      });
    }
    document.getElementById("another-btn").addEventListener("click", () => renderIdle());
  }

  window.renderContactsGeneral = renderIdle;
})();
