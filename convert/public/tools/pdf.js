// PDF-Werkzeuge: zehn Aktionen auf einer Seite, per Pillen-Reiter umgeschaltet (siehe
// shared/design.html "Reiter und Filter" — Pillen statt Unterstrich, weil es mehr als sechs sind
// und sie in Gruppen zerfallen). Jede Aktion rendert nur ihr eigenes Panel neu.
(function () {
  const OPS = [
    { id: "merge", label: "Zusammenführen", group: "Zusammenfügen" },
    { id: "from-images", label: "Aus Bildern", group: "Zusammenfügen" },
    { id: "split", label: "Teilen", group: "Aufteilen" },
    { id: "remove", label: "Seiten entfernen", group: "Aufteilen" },
    { id: "to-images", label: "In Bilder", group: "Aufteilen" },
    { id: "rotate", label: "Drehen", group: "Bearbeiten" },
    { id: "compress", label: "Komprimieren", group: "Bearbeiten" },
    { id: "metadata", label: "Metadaten", group: "Bearbeiten" },
    { id: "protect", label: "Passwort setzen", group: "Schützen" },
    { id: "unprotect", label: "Passwort entfernen", group: "Schützen" },
  ];
  const GROUPS = [...new Set(OPS.map((o) => o.group))];

  function renderHome() {
    let activeOp = OPS[0].id;

    function draw() {
      view.innerHTML = `
        ${toolHeader("PDF-Werkzeuge", "PDFs zusammenführen, teilen, drehen, komprimieren oder mit Passwort schützen — oben die Aktion wählen, Datei hochladen, fertig.", { viewTitle: `PDF-Werkzeuge · ${OPS.find((o) => o.id === activeOp).label}` })}
        <div class="tabs is-pills" role="tablist" aria-label="PDF-Aktion" id="pdf-tabs">
          ${GROUPS.map(
            (g) => `
            <div class="tab-group" role="none">
              <span class="tab-group-label">${escapeHtml(g)}</span>
              <div class="tab-group-tabs" role="none">
                ${OPS.filter((o) => o.group === g)
                  .map(
                    (o) =>
                      `<button class="tab-btn" role="tab" id="tab-${o.id}" aria-selected="${o.id === activeOp}" data-op="${o.id}">${escapeHtml(o.label)}</button>`
                  )
                  .join("")}
              </div>
            </div>`
          ).join("")}
        </div>
        <div class="card">
          <div class="mt-4" id="pdf-panel"></div>
        </div>
      `;
      // Reiter in der Adresse (#/pdf?tab=…, WZ-04): bleibt beim Neuladen; aus der Adresse kein Fokus (AX-07).
      wireTablist(document.getElementById("pdf-tabs"), (tab, info) => {
        activeOp = tab.dataset.op;
        draw();
        if (!info || info.source !== "hash") document.getElementById(`tab-${activeOp}`)?.focus();
      }, { hash: { param: "tab", path: "#/pdf" } });
      renderPanel(activeOp);
    }
    draw();
  }

  function panelEl() {
    return document.getElementById("pdf-panel");
  }

  function renderPanel(op) {
    const panel = panelEl();
    const renderers = {
      merge: renderMerge, "from-images": renderFromImages, split: renderSplit, remove: renderRemove,
      "to-images": renderToImages, rotate: renderRotate, compress: renderCompress, metadata: renderMetadata,
      protect: renderProtect, unprotect: renderUnprotect,
    };
    panel.innerHTML = "";
    renderers[op](panel);
  }

  function busyPanel(msg) {
    panelEl().innerHTML = `<p class="muted">${escapeHtml(msg)}</p>`;
  }
  function errorInPanel(msg, retry) {
    panelEl().innerHTML = `<p class="field-error">${escapeHtml(msg)}</p>`;
    if (retry) retry();
  }
  // resetPanelWithError() comes from shared.js.

  // --- Zusammenführen ---
  function renderMerge(panel) {
    const list = makeReorderableFileList([]);
    function draw() {
      panel.innerHTML = `
        <p class="muted">Mindestens zwei PDFs hochladen. Reihenfolge per Ziehen ändern.</p>
        ${dropzoneHtml("merge-input", "PDFs hierher ziehen oder klicken", "PDF, mehrere möglich", 'accept="application/pdf" multiple')}
        ${list.getFiles().length > 0 ? list.html("merge-list") : ""}
        <button type="button" class="btn btn-primary mt-4" id="merge-go" ${list.getFiles().length < 2 ? "disabled" : ""}>Zusammenführen</button>
      `;
      wireDropzone(document.getElementById("merge-input-zone"), document.getElementById("merge-input"), (files) => {
        list.addFiles(Array.from(files));
        draw();
      });
      list.wire("merge-list", draw);
      document.getElementById("merge-go").addEventListener("click", async () => {
        busyPanel("Führe zusammen...");
        try {
          const res = await apiUpload("/api/pdf/merge", { files: list.getFiles() });
          const out = await downloadResponse(res, "zusammengefuehrt.pdf");
          showFileResult(panel, out, { onAgain: () => renderMerge(panel) });
        } catch (err) {
          resetPanelWithError(panel, renderMerge, err);
        }
      });
    }
    draw();
  }

  // --- Aus Bildern ---
  function renderFromImages(panel) {
    const list = makeReorderableFileList([]);
    function draw() {
      panel.innerHTML = `
        <p class="muted">Ein PDF mit einer Seite pro Bild. Reihenfolge per Ziehen ändern.</p>
        ${dropzoneHtml("fromimg-input", "Bilder hierher ziehen oder klicken", "JPG, PNG, WebP, TIFF — mehrere möglich", 'accept="image/*" multiple')}
        ${list.getFiles().length > 0 ? list.html("fromimg-list") : ""}
        <button type="button" class="btn btn-primary mt-4" id="fromimg-go" ${list.getFiles().length < 1 ? "disabled" : ""}>PDF erstellen</button>
      `;
      wireDropzone(document.getElementById("fromimg-input-zone"), document.getElementById("fromimg-input"), (files) => {
        list.addFiles(Array.from(files));
        draw();
      });
      list.wire("fromimg-list", draw);
      document.getElementById("fromimg-go").addEventListener("click", async () => {
        busyPanel("Erstelle PDF...");
        try {
          const res = await apiUpload("/api/pdf/from-images", { files: list.getFiles() });
          const out = await downloadResponse(res, "bilder.pdf");
          showFileResult(panel, out, { onAgain: () => renderFromImages(panel) });
        } catch (err) {
          resetPanelWithError(panel, renderFromImages, err);
        }
      });
    }
    draw();
  }

  // --- Teilen ---
  function renderSplit(panel) {
    panel.innerHTML = dropzoneHtml("split-input", "PDF hierher ziehen oder klicken", "PDF", 'accept="application/pdf"');
    wireDropzone(document.getElementById("split-input-zone"), document.getElementById("split-input"), async (files) => {
      const file = files[0];
      if (!file) return;
      busyPanel("Lese Seitenzahl...");
      try {
        const info = await (await apiUpload("/api/pdf/info", { file })).json();
        panel.innerHTML = `
          <p class="muted">${escapeHtml(file.name)} · ${info.pageCount} Seiten</p>
          <div class="options-row">
            <label for="split-ranges">Seitenbereiche <span class="muted">(z. B. 1-3,5,7-9)</span></label>
            <input id="split-ranges" type="text" placeholder="1-${info.pageCount}">
          </div>
          <button type="button" class="btn btn-primary mt-4" id="split-go">Teilen</button>
        `;
        document.getElementById("split-go").addEventListener("click", async () => {
          const ranges = document.getElementById("split-ranges").value.trim();
          if (!ranges) return errorInPanel("Bitte mindestens einen Seitenbereich angeben.");
          busyPanel("Teile PDF...");
          try {
            const res = await apiUpload("/api/pdf/split", { file, fields: { ranges } });
            const out = await downloadResponse(res, "geteilt.zip");
            showFileResult(panel, out, { onAgain: () => renderSplit(panel) });
          } catch (err) {
            resetPanelWithError(panel, renderSplit, err);
          }
        });
      } catch (err) {
        errorInPanel(err.message, () => renderSplit(panel));
      }
    });
  }

  // --- Seiten entfernen ---
  function renderRemove(panel) {
    panel.innerHTML = dropzoneHtml("remove-input", "PDF hierher ziehen oder klicken", "PDF", 'accept="application/pdf"');
    wireDropzone(document.getElementById("remove-input-zone"), document.getElementById("remove-input"), async (files) => {
      const file = files[0];
      if (!file) return;
      busyPanel("Lese Seitenzahl...");
      try {
        const info = await (await apiUpload("/api/pdf/info", { file })).json();
        const pages = new Array(info.pageCount).fill(false);
        function draw() {
          panel.innerHTML = `
            <p class="muted">${escapeHtml(file.name)} · welche Seiten entfernen?</p>
            <div class="chips page-chips" role="group" aria-label="Seiten zum Entfernen">
              ${pages.map((sel, i) => `<button type="button" class="chip page-btn" data-i="${i}" aria-pressed="${sel}" aria-label="Seite ${i + 1}${sel ? ", wird entfernt" : ""}">${sel ? "✕ " : ""}${i + 1}</button>`).join("")}
            </div>
            <button type="button" class="btn btn-primary mt-4" id="remove-go" ${pages.every((p) => !p) ? "disabled" : ""}>Ausgewählte entfernen</button>
          `;
          panel.querySelectorAll(".page-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
              pages[Number(btn.dataset.i)] = !pages[Number(btn.dataset.i)];
              draw();
            });
          });
          const goBtn = document.getElementById("remove-go");
          if (goBtn) {
            goBtn.addEventListener("click", async () => {
              const toRemove = pages.map((sel, i) => (sel ? i : -1)).filter((i) => i >= 0);
              busyPanel("Entferne Seiten...");
              try {
                const res = await apiUpload("/api/pdf/remove-pages", { file, fields: { pages: JSON.stringify(toRemove) } });
                const out = await downloadResponse(res, file.name);
                showFileResult(panel, out, { onAgain: () => renderRemove(panel) });
              } catch (err) {
                resetPanelWithError(panel, renderRemove, err);
              }
            });
          }
        }
        draw();
      } catch (err) {
        errorInPanel(err.message, () => renderRemove(panel));
      }
    });
  }

  // --- In Bilder ---
  function renderToImages(panel) {
    panel.innerHTML = dropzoneHtml("toimg-input", "PDF hierher ziehen oder klicken", "PDF", 'accept="application/pdf"');
    wireDropzone(document.getElementById("toimg-input-zone"), document.getElementById("toimg-input"), (files) => {
      const file = files[0];
      if (!file) return;
      panel.innerHTML = `
        <p class="muted">${escapeHtml(file.name)}</p>
        <div class="options-row">
          <label for="toimg-format">Bildformat</label>
          <select id="toimg-format"><option value="png">PNG</option><option value="jpeg">JPEG</option></select>
        </div>
        <div class="options-row">
          <label for="toimg-dpi">Auflösung (DPI)</label>
          <select id="toimg-dpi"><option value="100">100</option><option value="150" selected>150</option><option value="300">300</option></select>
        </div>
        <button type="button" class="btn btn-primary mt-4" id="toimg-go">Seiten als Bilder</button>
      `;
      document.getElementById("toimg-go").addEventListener("click", async () => {
        // Werte lesen, bevor busyPanel() das Formular ersetzt.
        const fields = { format: document.getElementById("toimg-format").value, dpi: document.getElementById("toimg-dpi").value };
        busyPanel("Wandle Seiten um...");
        try {
          const res = await apiUpload("/api/pdf/to-images", {
            file,
            fields,
          });
          const out = await downloadResponse(res, "seiten.zip");
          showFileResult(panel, out, { onAgain: () => renderToImages(panel) });
        } catch (err) {
          resetPanelWithError(panel, renderToImages, err);
        }
      });
    });
  }

  // --- Drehen ---
  function renderRotate(panel) {
    panel.innerHTML = dropzoneHtml("rotate-input", "PDF hierher ziehen oder klicken", "PDF", 'accept="application/pdf"');
    wireDropzone(document.getElementById("rotate-input-zone"), document.getElementById("rotate-input"), async (files) => {
      const file = files[0];
      if (!file) return;
      busyPanel("Lese Seitenzahl...");
      try {
        const info = await (await apiUpload("/api/pdf/info", { file })).json();
        const rotations = new Array(info.pageCount).fill(0);
        function draw() {
          panel.innerHTML = `
            <p class="muted">${escapeHtml(file.name)} · auf eine Seite klicken, um sie um 90° zu drehen</p>
            <div class="chips page-chips" role="group" aria-label="Seiten zum Drehen">
              ${rotations.map((deg, i) => `<button type="button" class="chip page-btn" data-i="${i}" aria-pressed="${deg > 0}" aria-label="Seite ${i + 1}${deg ? `, ${deg} Grad gedreht` : ""}">${i + 1}${deg ? ` ↻ ${deg}°` : ""}</button>`).join("")}
            </div>
            <button type="button" class="btn btn-primary mt-4" id="rotate-go" ${rotations.every((d) => !d) ? "disabled" : ""}>Drehung anwenden</button>
          `;
          panel.querySelectorAll(".page-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
              const i = Number(btn.dataset.i);
              rotations[i] = (rotations[i] + 90) % 360;
              draw();
            });
          });
          const goBtn = document.getElementById("rotate-go");
          if (goBtn) {
            goBtn.addEventListener("click", async () => {
              const map = {};
              rotations.forEach((deg, i) => { if (deg) map[i] = deg; });
              busyPanel("Drehe Seiten...");
              try {
                const res = await apiUpload("/api/pdf/rotate", { file, fields: { rotations: JSON.stringify(map) } });
                const out = await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "-gedreht.pdf");
                showFileResult(panel, out, { onAgain: () => renderRotate(panel) });
              } catch (err) {
                resetPanelWithError(panel, renderRotate, err);
              }
            });
          }
        }
        draw();
      } catch (err) {
        errorInPanel(err.message, () => renderRotate(panel));
      }
    });
  }

  // --- Komprimieren ---
  function renderCompress(panel) {
    panel.innerHTML = dropzoneHtml("compress-input", "PDF hierher ziehen oder klicken", "PDF", 'accept="application/pdf"');
    wireDropzone(document.getElementById("compress-input-zone"), document.getElementById("compress-input"), (files) => {
      const file = files[0];
      if (!file) return;
      panel.innerHTML = `
        <p class="muted">${escapeHtml(file.name)} · ${formatBytes(file.size)}</p>
        <div class="options-row">
          <label for="compress-level">Stufe</label>
          <select id="compress-level">
            <option value="screen">Bildschirm — kleinste Datei, für die Ansicht am Bildschirm</option>
            <option value="ebook" selected>E-Book — guter Mittelweg, meist die richtige Wahl</option>
            <option value="printer">Druck — beste Qualität, größere Datei</option>
          </select>
        </div>
        <button type="button" class="btn btn-primary mt-4" id="compress-go">Komprimieren</button>
      `;
      document.getElementById("compress-go").addEventListener("click", async () => {
        const level = document.getElementById("compress-level").value; // vor busyPanel(): danach gibt es das Feld nicht mehr
        busyPanel("Komprimiere...");
        try {
          const res = await apiUpload("/api/pdf/compress", { file, fields: { level } });
          const out = await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "-komprimiert.pdf");
          showFileResult(panel, out, { onAgain: () => renderCompress(panel) });
        } catch (err) {
          resetPanelWithError(panel, renderCompress, err);
        }
      });
    });
  }

  // --- Metadaten ---
  function renderMetadata(panel) {
    panel.innerHTML = dropzoneHtml("meta-input", "PDF hierher ziehen oder klicken", "PDF", 'accept="application/pdf"');
    wireDropzone(document.getElementById("meta-input-zone"), document.getElementById("meta-input"), async (files) => {
      const file = files[0];
      if (!file) return;
      busyPanel("Lese Metadaten...");
      try {
        const meta = await (await apiUpload("/api/pdf/metadata", { file })).json();
        panel.innerHTML = `
          <p class="muted">${escapeHtml(file.name)} · ${meta.pageCount} Seiten</p>
          <div class="options-row"><label for="meta-title">Titel</label><input id="meta-title" type="text" value="${escapeHtml(meta.title)}"></div>
          <div class="options-row"><label for="meta-author">Autor</label><input id="meta-author" type="text" value="${escapeHtml(meta.author)}"></div>
          <div class="options-row"><label for="meta-subject">Betreff</label><input id="meta-subject" type="text" value="${escapeHtml(meta.subject)}"></div>
          <div class="options-row"><label for="meta-keywords">Schlagworte</label><input id="meta-keywords" type="text" value="${escapeHtml(meta.keywords)}"></div>
          <div class="cluster mt-4">
            <button type="button" class="btn btn-primary" id="meta-save">Speichern</button>
            <button type="button" class="btn btn-ghost" id="meta-strip">Alle Metadaten entfernen</button>
          </div>
        `;
        document.getElementById("meta-save").addEventListener("click", async () => {
          // Werte lesen, bevor busyPanel() das Formular ersetzt.
          const fields = {
            title: document.getElementById("meta-title").value,
            author: document.getElementById("meta-author").value,
            subject: document.getElementById("meta-subject").value,
            keywords: document.getElementById("meta-keywords").value,
          };
          busyPanel("Speichere...");
          try {
            const res = await apiUpload("/api/pdf/metadata/set", { file, fields });
            const out = await downloadResponse(res, file.name);
            showFileResult(panel, out, { onAgain: () => renderMetadata(panel) });
          } catch (err) {
            resetPanelWithError(panel, renderMetadata, err);
          }
        });
        document.getElementById("meta-strip").addEventListener("click", async () => {
          busyPanel("Entferne Metadaten...");
          try {
            const res = await apiUpload("/api/pdf/strip-metadata", { file });
            const out = await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "-ohne-metadaten.pdf");
            showFileResult(panel, out, { onAgain: () => renderMetadata(panel) });
          } catch (err) {
            resetPanelWithError(panel, renderMetadata, err);
          }
        });
      } catch (err) {
        errorInPanel(err.message, () => renderMetadata(panel));
      }
    });
  }

  // --- Passwort setzen ---
  function renderProtect(panel) {
    panel.innerHTML = dropzoneHtml("protect-input", "PDF hierher ziehen oder klicken", "PDF", 'accept="application/pdf"');
    wireDropzone(document.getElementById("protect-input-zone"), document.getElementById("protect-input"), (files) => {
      const file = files[0];
      if (!file) return;
      panel.innerHTML = `
        <p class="muted">${escapeHtml(file.name)}</p>
        ${passwordFieldHtml("protect-pw", "Neues Passwort")}
        <button type="button" class="btn btn-primary mt-4" id="protect-go">Passwort setzen</button>
      `;
      wirePasswordToggle("protect-pw");
      document.getElementById("protect-go").addEventListener("click", async () => {
        const password = document.getElementById("protect-pw").value;
        if (!password) return errorInPanel("Bitte ein Passwort angeben.");
        busyPanel("Verschlüssele...");
        try {
          const res = await apiUpload("/api/pdf/protect", { file, fields: { password } });
          const out = await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "-geschuetzt.pdf");
          showFileResult(panel, out, { onAgain: () => renderProtect(panel) });
        } catch (err) {
          resetPanelWithError(panel, renderProtect, err);
        }
      });
    });
  }

  // --- Passwort entfernen ---
  function renderUnprotect(panel) {
    panel.innerHTML = dropzoneHtml("unprotect-input", "PDF hierher ziehen oder klicken", "PDF", 'accept="application/pdf"');
    wireDropzone(document.getElementById("unprotect-input-zone"), document.getElementById("unprotect-input"), (files) => {
      const file = files[0];
      if (!file) return;
      panel.innerHTML = `
        <p class="muted">${escapeHtml(file.name)}</p>
        ${passwordFieldHtml("unprotect-pw", "Aktuelles Passwort")}
        <button type="button" class="btn btn-primary mt-4" id="unprotect-go">Passwort entfernen</button>
      `;
      wirePasswordToggle("unprotect-pw");
      document.getElementById("unprotect-go").addEventListener("click", async () => {
        const password = document.getElementById("unprotect-pw").value; // vor busyPanel(): danach gibt es das Feld nicht mehr
        busyPanel("Entschlüssele...");
        try {
          const res = await apiUpload("/api/pdf/unprotect", { file, fields: { password } });
          const out = await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "-entsperrt.pdf");
          showFileResult(panel, out, { onAgain: () => renderUnprotect(panel) });
        } catch (err) {
          resetPanelWithError(panel, renderUnprotect, err);
        }
      });
    });
  }

  window.renderPdfTools = renderHome;
})();
