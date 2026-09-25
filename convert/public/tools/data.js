// CSV <-> JSON <-> Excel <-> XML <-> YAML, mit Vorschau und Spaltenauswahl.
(function () {
  const FORMATS = [
    { id: "csv", label: "CSV" },
    { id: "json", label: "JSON" },
    { id: "xlsx", label: "Excel (.xlsx)" },
    { id: "xml", label: "XML" },
    { id: "yaml", label: "YAML" },
  ];

  function renderIdle(error) {
    view.innerHTML = `
      ${toolBackLink()}
      <div class="card">
        <h1>Datenformate</h1>
        <p class="muted">CSV, JSON, Excel, XML oder YAML hochladen — Trennzeichen und Kodierung werden bei CSV automatisch erkannt.</p>
        ${dropzoneHtml("data-input", "Datei hierher ziehen oder klicken", "CSV, JSON, XLSX, XML, YAML")}
        ${error ? `<p class="field-error">${escapeHtml(error)}</p>` : ""}
      </div>
    `;
    wireDropzone(document.getElementById("data-input-zone"), document.getElementById("data-input"), (files) => files[0] && parse(files[0]));
  }

  async function parse(file) {
    renderBusy(`Lese "${file.name}"...`);
    try {
      const info = await (await apiUpload("/api/data/parse", { file })).json();
      renderOptions(file, info);
    } catch (err) {
      renderIdle(err.message);
    }
  }

  function renderOptions(file, info) {
    let target = "json";
    const selectedCols = new Set(info.columns);
    function draw() {
      view.innerHTML = `
        ${toolBackLink()}
        <div class="card">
          <h1>${escapeHtml(file.name)}</h1>
          <p class="muted">${info.rowCount} Zeile${info.rowCount === 1 ? "" : "n"} · ${info.columns.length} Spalten</p>
          ${
            info.preview.length > 0
              ? `<div class="table-scroll">
                   <table class="data-table no-cards">
                     <thead><tr>${info.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr></thead>
                     <tbody>${info.preview
                       .slice(0, 5)
                       .map((row) => `<tr>${info.columns.map((c) => `<td>${escapeHtml(row[c] ?? "")}</td>`).join("")}</tr>`)
                       .join("")}</tbody>
                   </table>
                 </div>`
              : ""
          }
          <div class="options-row" style="margin-top:var(--space-4);">
            <label>Spalten <span class="muted">(abwählen, um sie wegzulassen)</span></label>
            <div class="chips">
              ${info.columns
                .map((c) => `<button type="button" class="chip" data-col="${escapeHtml(c)}" aria-pressed="${selectedCols.has(c)}">${escapeHtml(c)}</button>`)
                .join("")}
            </div>
          </div>
          <p class="muted">In welches Format umwandeln?</p>
          <div class="target-grid">
            ${FORMATS.map((f) => `<button type="button" class="btn ${f.id === target ? "btn-primary" : "btn-ghost"} target-btn" data-target="${f.id}">${f.label}</button>`).join("")}
          </div>
          <button type="button" class="btn btn-primary" id="go-btn" style="margin-top:var(--space-4);">Umwandeln</button>
          <button type="button" class="btn btn-ghost" id="cancel-btn" style="margin-top:var(--space-3);">Andere Datei wählen</button>
        </div>
      `;
      view.querySelectorAll(".target-btn").forEach((btn) => btn.addEventListener("click", () => { target = btn.dataset.target; draw(); }));
      view.querySelectorAll("[data-col]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const col = btn.dataset.col;
          if (selectedCols.has(col)) selectedCols.delete(col);
          else selectedCols.add(col);
          btn.setAttribute("aria-pressed", selectedCols.has(col));
        });
      });
      document.getElementById("cancel-btn").addEventListener("click", () => renderIdle());
      document.getElementById("go-btn").addEventListener("click", () => {
        if (selectedCols.size === 0) return;
        convert(file, target, info.columns.filter((c) => selectedCols.has(c)));
      });
    }
    draw();
  }

  async function convert(file, target, columns) {
    renderBusy(`Wandle in ${target.toUpperCase()} um...`);
    try {
      const res = await apiUpload("/api/data/convert", { file, fields: { target, columns: JSON.stringify(columns) } });
      await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "." + target);
      renderIdle();
    } catch (err) {
      renderIdle(err.message);
    }
  }

  window.renderDataFormats = renderIdle;
})();
