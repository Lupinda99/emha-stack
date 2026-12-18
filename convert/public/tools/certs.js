// Zertifikats-Werkzeuge: Infos anzeigen, PEM<->DER umwandeln, Zertifikat+Schlüssel zu PFX
// zusammenführen, PFX in seine Teile zerlegen. Alles über openssl im Container.
(function () {
  const OPS = [
    { id: "info", label: "Infos anzeigen" },
    { id: "convert", label: "PEM ↔ DER" },
    { id: "to-pfx", label: "Zu PFX zusammenführen" },
    { id: "from-pfx", label: "PFX zerlegen" },
  ];

  function renderHome() {
    let activeOp = OPS[0].id;
    function draw() {
      view.innerHTML = `
        ${toolHeader("Zertifikate", "Zertifikate prüfen, zwischen PEM und DER wechseln oder mit Schlüssel zu einer PFX-Datei zusammenführen — per openssl im Container.", { viewTitle: `Zertifikate · ${OPS.find((o) => o.id === activeOp).label}` })}
        <div class="tabs" role="tablist" aria-label="Zertifikat-Aktion" id="certs-tabs">
          ${OPS.map((o) => `<button class="tab-btn" role="tab" id="tab-${o.id}" aria-selected="${o.id === activeOp}" data-op="${o.id}">${escapeHtml(o.label)}</button>`).join("")}
        </div>
        <div class="card">
          <div class="mt-4" id="certs-panel"></div>
        </div>
      `;
      // Reiter in der Adresse (#/certs?tab=…, WZ-04): bleibt beim Neuladen; aus der Adresse kein Fokus (AX-07).
      wireTablist(document.getElementById("certs-tabs"), (tab, info) => {
        activeOp = tab.dataset.op;
        draw();
        if (!info || info.source !== "hash") document.getElementById(`tab-${activeOp}`)?.focus();
      }, { hash: { param: "tab", path: "#/certs" } });
      const panel = document.getElementById("certs-panel");
      ({ info: renderInfo, convert: renderConvert, "to-pfx": renderToPfx, "from-pfx": renderFromPfx })[activeOp](panel);
    }
    draw();
  }

  // --- Infos anzeigen ---
  function renderInfo(panel) {
    panel.innerHTML = dropzoneHtml("certinfo-input", "Zertifikat hierher ziehen oder klicken", "PEM, CRT, CER, DER", 'accept=".pem,.crt,.cer,.der"');
    wireDropzone(document.getElementById("certinfo-input-zone"), document.getElementById("certinfo-input"), async (files) => {
      const file = files[0];
      if (!file) return;
      panel.innerHTML = `<p class="muted">Lese Zertifikat...</p>`;
      try {
        const info = await (await apiUpload("/api/certs/info", { file })).json();
        panel.innerHTML = toolResultHtml({
          sub: file.name,
          actions: `<button type="button" class="btn-icon is-outlined" id="cert-fp-copy" aria-label="SHA-256-Fingerabdruck kopieren" title="SHA-256-Fingerabdruck kopieren">${stackIcon("copy")}</button>`,
          body: `
          <dl class="facts">
            <div><dt>Aussteller</dt><dd>${escapeHtml(info.issuer)}</dd></div>
            <div><dt>Inhaber</dt><dd>${escapeHtml(info.subject)}</dd></div>
            <div><dt>Gültig ab</dt><dd>${escapeHtml(info.notBefore)}</dd></div>
            <div><dt>Gültig bis</dt><dd>${escapeHtml(info.notAfter)}</dd></div>
            <div><dt>SANs</dt><dd>${info.subjectAltNames.length ? escapeHtml(info.subjectAltNames.join(", ")) : '<span class="is-empty">keine</span>'}</dd></div>
            <div><dt>SHA-256-Fingerabdruck</dt><dd class="mono">${escapeHtml(info.fingerprintSha256)}</dd></div>
            <div><dt>Seriennummer</dt><dd class="mono">${escapeHtml(info.serial)}</dd></div>
          </dl>`,
        }) + `<div class="cluster mt-4"><button type="button" class="btn btn-ghost" id="another-btn">Andere Datei</button></div>`;
        const fpBtn = document.getElementById("cert-fp-copy");
        fpBtn.addEventListener("click", () => stackCopy(fpBtn, info.fingerprintSha256));
        document.getElementById("another-btn").addEventListener("click", () => renderInfo(panel));
      } catch (err) {
        resetPanelWithError(panel, renderInfo, err);
      }
    });
  }

  // --- PEM <-> DER ---
  function renderConvert(panel) {
    panel.innerHTML = dropzoneHtml("certconv-input", "Zertifikat hierher ziehen oder klicken", "PEM oder DER", 'accept=".pem,.crt,.cer,.der"');
    wireDropzone(document.getElementById("certconv-input-zone"), document.getElementById("certconv-input"), (files) => {
      const file = files[0];
      if (!file) return;
      const looksPem = /\.(pem|crt|cer)$/i.test(file.name);
      panel.innerHTML = `
        <p class="muted">${escapeHtml(file.name)}</p>
        <div class="options-row">
          <label for="certconv-from">Quellformat</label>
          <select id="certconv-from"><option value="PEM" ${looksPem ? "selected" : ""}>PEM</option><option value="DER" ${!looksPem ? "selected" : ""}>DER</option></select>
        </div>
        <div class="options-row">
          <label for="certconv-to">Zielformat</label>
          <select id="certconv-to"><option value="DER" ${looksPem ? "selected" : ""}>DER</option><option value="PEM" ${!looksPem ? "selected" : ""}>PEM</option></select>
        </div>
        <button type="button" class="btn btn-primary mt-4" id="certconv-go">Umwandeln</button>
      `;
      document.getElementById("certconv-go").addEventListener("click", async () => {
        const from = document.getElementById("certconv-from").value;
        const to = document.getElementById("certconv-to").value;
        panel.innerHTML = `<p class="muted">Wandle um...</p>`;
        try {
          const res = await apiUpload("/api/certs/convert", { file, fields: { from, to } });
          const out = await downloadResponse(res, file.name.replace(/\.[^./]+$/, "") + "." + (to === "PEM" ? "pem" : "der"));
          showFileResult(panel, out, { againLabel: "Weiteres Zertifikat umwandeln", onAgain: () => renderConvert(panel) });
        } catch (err) {
          resetPanelWithError(panel, renderConvert, err);
        }
      });
    });
  }

  // --- Zu PFX ---
  function renderToPfx(panel) {
    panel.innerHTML = `
      <p class="muted">Zertifikat und privaten Schlüssel (beide PEM) hochladen — optional die Zwischenzertifikatkette dazu.</p>
      <div class="options-row"><label for="pfx-cert">Zertifikat (PEM)</label><input id="pfx-cert" type="file" accept=".pem,.crt,.cer"></div>
      <div class="options-row"><label for="pfx-key">Privater Schlüssel (PEM)</label><input id="pfx-key" type="file" accept=".pem,.key"></div>
      <div class="options-row"><label for="pfx-chain">Zertifikatkette <span class="muted">(optional)</span></label><input id="pfx-chain" type="file" accept=".pem,.crt,.cer"></div>
      ${passwordFieldHtml("pfx-pw", "Passwort für die PFX-Datei")}
      <button type="button" class="btn btn-primary mt-4" id="topfx-go">PFX erstellen</button>
    `;
    wirePasswordToggle("pfx-pw");
    document.getElementById("topfx-go").addEventListener("click", async () => {
      const cert = document.getElementById("pfx-cert").files[0];
      const key = document.getElementById("pfx-key").files[0];
      const chain = document.getElementById("pfx-chain").files[0];
      const password = document.getElementById("pfx-pw").value;
      if (!cert || !key) return resetPanelWithError(panel, renderToPfx, new Error("Bitte Zertifikat und Schlüssel auswählen."));
      if (!password) return resetPanelWithError(panel, renderToPfx, new Error("Bitte ein Passwort angeben."));
      panel.innerHTML = `<p class="muted">Erstelle PFX...</p>`;
      try {
        const fd = new FormData();
        fd.append("cert", cert);
        fd.append("key", key);
        if (chain) fd.append("chain", chain);
        fd.append("password", password);
        const res = await api("/api/certs/to-pfx", { method: "POST", body: fd });
        const out = await downloadResponse(res, "zertifikat.pfx");
        showFileResult(panel, out, { againLabel: "Weitere PFX-Datei erstellen", onAgain: () => renderToPfx(panel) });
      } catch (err) {
        resetPanelWithError(panel, renderToPfx, err);
      }
    });
  }

  // --- PFX zerlegen ---
  function renderFromPfx(panel) {
    panel.innerHTML = `
      <div class="options-row"><label for="frompfx-file">PFX/P12-Datei</label><input id="frompfx-file" type="file" accept=".pfx,.p12"></div>
      ${passwordFieldHtml("frompfx-pw", "Passwort")}
      <button type="button" class="btn btn-primary mt-4" id="frompfx-go">Zerlegen</button>
    `;
    wirePasswordToggle("frompfx-pw");
    document.getElementById("frompfx-go").addEventListener("click", async () => {
      const pfx = document.getElementById("frompfx-file").files[0];
      if (!pfx) return resetPanelWithError(panel, renderFromPfx, new Error("Bitte eine PFX/P12-Datei auswählen."));
      panel.innerHTML = `<p class="muted">Zerlege PFX...</p>`;
      try {
        const fd = new FormData();
        fd.append("pfx", pfx);
        fd.append("password", document.getElementById("frompfx-pw").value);
        const res = await api("/api/certs/from-pfx", { method: "POST", body: fd });
        const out = await downloadResponse(res, "pfx-inhalt.zip");
        showFileResult(panel, out, { againLabel: "Weitere PFX-Datei zerlegen", onAgain: () => renderFromPfx(panel) });
      } catch (err) {
        resetPanelWithError(panel, renderFromPfx, err);
      }
    });
  }

  window.renderCerts = renderHome;
})();
