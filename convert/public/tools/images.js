// Bild-Presets, Wasserzeichen, EXIF/GPS entfernen, Favicon-Set — alles, was über die reine
// Formatumwandlung in tools/media.js hinausgeht.
(function () {
  const OPS = [
    { id: "preset", label: "Presets" },
    { id: "watermark", label: "Wasserzeichen" },
    { id: "exif", label: "EXIF/GPS entfernen" },
    { id: "favicon", label: "Favicon-Set" },
  ];
  const PRESETS = [
    { id: "email", label: "Für E-Mail", desc: "max. 1600 px, ≤ 500 KB, JPEG" },
    { id: "web", label: "Für Web", desc: "max. 1920 px, WebP" },
    { id: "doku", label: "Für Doku", desc: "max. 2000 px, JPEG" },
  ];

  function renderHome() {
    let activeOp = OPS[0].id;
    function draw() {
      view.innerHTML = `
        ${toolHeader("Bild-Presets & Wasserzeichen", "Bilder für E-Mail, Web oder Doku verkleinern, mit Wasserzeichen versehen, Metadaten entfernen oder ein Favicon-Set erzeugen.", { viewTitle: `Bild-Presets & Wasserzeichen · ${OPS.find((o) => o.id === activeOp).label}` })}
        <div class="tabs" role="tablist" aria-label="Bild-Aktion" id="img-tabs">
          ${OPS.map((o) => `<button class="tab-btn" role="tab" id="tab-${o.id}" aria-selected="${o.id === activeOp}" data-op="${o.id}">${escapeHtml(o.label)}</button>`).join("")}
        </div>
        <div class="card">
          <div class="mt-4" id="img-panel"></div>
        </div>
      `;
      // Reiter in der Adresse (#/images?tab=…, WZ-04): bleibt beim Neuladen; aus der Adresse kein Fokus (AX-07).
      wireTablist(document.getElementById("img-tabs"), (tab, info) => {
        activeOp = tab.dataset.op;
        draw();
        if (!info || info.source !== "hash") document.getElementById(`tab-${activeOp}`)?.focus();
      }, { hash: { param: "tab", path: "#/images" } });
      const panel = document.getElementById("img-panel");
      ({ preset: renderPreset, watermark: renderWatermark, exif: renderExif, favicon: renderFavicon })[activeOp](panel);
    }
    draw();
  }

  // --- Presets ---
  function renderPreset(panel) {
    panel.innerHTML = dropzoneHtml("preset-input", "Bild hierher ziehen oder klicken", "JPG, PNG, WebP, TIFF, HEIC", 'accept="image/*,.heic,.heif"');
    wireDropzone(document.getElementById("preset-input-zone"), document.getElementById("preset-input"), (files) => {
      const file = files[0];
      if (!file) return;
      panel.innerHTML = `
        <p class="muted">${escapeHtml(file.name)} · ${formatBytes(file.size)}</p>
        <div class="preset-choices">
          ${PRESETS.map((p) => `<button type="button" class="btn btn-secondary preset-choice" data-preset="${p.id}">${p.label} <span class="muted">— ${p.desc}</span></button>`).join("")}
        </div>
      `;
      panel.querySelectorAll(".preset-choice").forEach((btn) => {
        btn.addEventListener("click", async () => {
          panel.innerHTML = `<p class="muted">Wandle um...</p>`;
          try {
            const res = await apiUpload("/api/images/preset", { file, fields: { preset: btn.dataset.preset } });
            const out = await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "-" + btn.dataset.preset);
            showFileResult(panel, out, { againLabel: "Weiteres Bild umwandeln", onAgain: () => renderPreset(panel) });
          } catch (err) {
            resetPanelWithError(panel, renderPreset, err);
          }
        });
      });
    });
  }

  // --- Wasserzeichen ---
  function renderWatermark(panel) {
    panel.innerHTML = dropzoneHtml("wm-input", "Bild hierher ziehen oder klicken", "JPG, PNG, WebP, TIFF", "accept=\"image/*\"");
    wireDropzone(document.getElementById("wm-input-zone"), document.getElementById("wm-input"), (files) => {
      const file = files[0];
      if (!file) return;
      let type = "text";
      function draw() {
        panel.innerHTML = `
          <p class="muted">${escapeHtml(file.name)}</p>
          ${choiceChipsHtml([{ id: "text", label: "Text" }, { id: "image", label: "Logo-Bild" }], type, { attr: "data-type", label: "Art des Wasserzeichens", cls: "" })}
          ${
            type === "text"
              ? `<div class="options-row"><label for="wm-text">Text</label><input id="wm-text" type="text" placeholder="© Firma GmbH"></div>
                 <div class="options-row"><label for="wm-opacity">Deckkraft</label><input id="wm-opacity" type="number" min="0.1" max="1" step="0.1" value="0.6"></div>`
              : `<div class="options-row"><label for="wm-logo">Logo</label><input id="wm-logo" type="file" accept="image/*"></div>
                 <div class="options-row"><label for="wm-scale">Größe relativ zum Bild</label><input id="wm-scale" type="number" min="0.05" max="0.9" step="0.05" value="0.2"></div>`
          }
          <div class="options-row">
            <label for="wm-position">Position</label>
            <select id="wm-position">
              <option value="bottom-right" selected>unten rechts</option>
              <option value="bottom-left">unten links</option>
              <option value="top-right">oben rechts</option>
              <option value="top-left">oben links</option>
              <option value="center">Mitte</option>
            </select>
          </div>
          <button type="button" class="btn btn-primary mt-4" id="wm-go">Anwenden</button>
        `;
        panel.querySelectorAll("[data-type]").forEach((btn) => btn.addEventListener("click", () => { type = btn.dataset.type; draw(); }));
        document.getElementById("wm-go").addEventListener("click", async () => {
          const fields = { type, position: document.getElementById("wm-position").value };
          const fd = new FormData();
          fd.append("file", file);
          if (type === "text") {
            fields.text = document.getElementById("wm-text").value;
            if (!fields.text.trim()) return resetPanelWithError(panel, renderWatermark, new Error("Bitte einen Text für das Wasserzeichen eingeben."));
            fields.opacity = document.getElementById("wm-opacity").value;
          } else {
            const logo = document.getElementById("wm-logo").files[0];
            if (!logo) return resetPanelWithError(panel, renderWatermark, new Error("Bitte ein Logo-Bild auswählen."));
            fd.append("logo", logo);
            fields.scale = document.getElementById("wm-scale").value;
          }
          for (const [k, v] of Object.entries(fields)) fd.append(k, v);
          panel.innerHTML = `<p class="muted">Wende Wasserzeichen an...</p>`;
          try {
            const res = await api("/api/images/watermark", { method: "POST", body: fd });
            const out = await downloadResponse(res, file.name);
            showFileResult(panel, out, { againLabel: "Weiteres Bild bearbeiten", onAgain: () => renderWatermark(panel) });
          } catch (err) {
            resetPanelWithError(panel, renderWatermark, err);
          }
        });
      }
      draw();
    });
  }

  // --- EXIF/GPS entfernen ---
  function renderExif(panel) {
    panel.innerHTML = `
      <p class="muted">Entfernt EXIF-Metadaten inkl. GPS-Standort, ohne das Bild sonst zu verändern.</p>
      ${dropzoneHtml("exif-input", "Bild hierher ziehen oder klicken", "JPG, PNG, WebP, TIFF", "accept=\"image/*\"")}
    `;
    wireDropzone(document.getElementById("exif-input-zone"), document.getElementById("exif-input"), async (files) => {
      const file = files[0];
      if (!file) return;
      panel.innerHTML = `<p class="muted">Entferne Metadaten...</p>`;
      try {
        const res = await apiUpload("/api/images/strip-exif", { file });
        const out = await downloadResponse(res, file.name);
        showFileResult(panel, out, { againLabel: "Weiteres Bild bearbeiten", onAgain: () => renderExif(panel) });
      } catch (err) {
        resetPanelWithError(panel, renderExif, err);
      }
    });
  }

  // --- Favicon-Set ---
  function renderFavicon(panel) {
    panel.innerHTML = `
      <p class="muted">Aus einem quadratischen Bild ein komplettes Favicon-Set erzeugen (ICO, Apple-Touch-Icon, PNGs, Manifest).</p>
      ${dropzoneHtml("fav-input", "Bild hierher ziehen oder klicken", "JPG, PNG, WebP — möglichst quadratisch", "accept=\"image/*\"")}
    `;
    wireDropzone(document.getElementById("fav-input-zone"), document.getElementById("fav-input"), async (files) => {
      const file = files[0];
      if (!file) return;
      panel.innerHTML = `<p class="muted">Erzeuge Favicon-Set...</p>`;
      try {
        const res = await apiUpload("/api/images/favicon-set", { file });
        const out = await downloadResponse(res, "favicon-set.zip");
        showFileResult(panel, out, { againLabel: "Weiteres Set erzeugen", onAgain: () => renderFavicon(panel) });
      } catch (err) {
        resetPanelWithError(panel, renderFavicon, err);
      }
    });
  }

  window.renderImagePresets = renderHome;
})();
