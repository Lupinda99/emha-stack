// Schnellwerkzeuge ohne Datei-Upload: läuft komplett im Browser (kein Server-Roundtrip nötig für
// Base64/URL-Encode/Zeitstempel; Datei-Hash über die Web-Crypto-API des Browsers).
(function () {
  const OPS = [
    { id: "base64", label: "Base64" },
    { id: "url", label: "URL-Encode" },
    { id: "hash", label: "Hash" },
    { id: "timestamp", label: "Zeitstempel" },
  ];

  function renderHome() {
    let activeOp = OPS[0].id;
    function draw() {
      view.innerHTML = `
        ${toolBackLink()}
        ${toolHeader("Schnellwerkzeuge")}
        <div class="card">
          <div class="tabs" role="tablist" aria-label="Werkzeug" id="quick-tabs">
            ${OPS.map((o) => `<button class="tab-btn" role="tab" id="tab-${o.id}" aria-selected="${o.id === activeOp}" data-op="${o.id}">${escapeHtml(o.label)}</button>`).join("")}
          </div>
          <div id="quick-panel" style="margin-top:var(--space-4);"></div>
        </div>
      `;
      wireTablist(document.getElementById("quick-tabs"), (tab) => {
        activeOp = tab.dataset.op;
        draw();
        document.getElementById(`tab-${activeOp}`)?.focus();
      });
      const panel = document.getElementById("quick-panel");
      ({ base64: renderBase64, url: renderUrl, hash: renderHash, timestamp: renderTimestamp })[activeOp](panel);
    }
    draw();
  }

  function copyButtonHtml(id) {
    return `<button type="button" class="btn-icon" id="${id}" aria-label="Kopieren"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>`;
  }
  function wireCopy(btnId, getText) {
    document.getElementById(btnId)?.addEventListener("click", () => navigator.clipboard.writeText(getText()));
  }

  function renderBase64(panel) {
    panel.innerHTML = `
      <div class="options-row"><label for="b64-in">Text</label><textarea id="b64-in" rows="4" style="width:100%; font-family:var(--font-mono);"></textarea></div>
      <div class="cluster" style="margin-top:var(--space-3);">
        <button type="button" class="btn btn-primary" id="b64-enc">Kodieren →</button>
        <button type="button" class="btn btn-ghost" id="b64-dec">← Dekodieren</button>
      </div>
      <div class="options-row" style="margin-top:var(--space-4);">
        <label for="b64-out">Ergebnis</label>
        <div style="display:flex; gap:var(--space-2);"><textarea id="b64-out" rows="4" readonly style="width:100%; font-family:var(--font-mono);"></textarea>${copyButtonHtml("b64-copy")}</div>
      </div>
      <p class="field-error" id="b64-err" style="display:none;"></p>
    `;
    const err = document.getElementById("b64-err");
    document.getElementById("b64-enc").addEventListener("click", () => {
      err.style.display = "none";
      document.getElementById("b64-out").value = btoa(unescape(encodeURIComponent(document.getElementById("b64-in").value)));
    });
    document.getElementById("b64-dec").addEventListener("click", () => {
      try {
        document.getElementById("b64-out").value = decodeURIComponent(escape(atob(document.getElementById("b64-in").value)));
        err.style.display = "none";
      } catch {
        err.textContent = "Ungültiges Base64.";
        err.style.display = "block";
      }
    });
    wireCopy("b64-copy", () => document.getElementById("b64-out").value);
  }

  function renderUrl(panel) {
    panel.innerHTML = `
      <div class="options-row"><label for="url-in">Text</label><textarea id="url-in" rows="4" style="width:100%; font-family:var(--font-mono);"></textarea></div>
      <div class="cluster" style="margin-top:var(--space-3);">
        <button type="button" class="btn btn-primary" id="url-enc">Kodieren →</button>
        <button type="button" class="btn btn-ghost" id="url-dec">← Dekodieren</button>
      </div>
      <div class="options-row" style="margin-top:var(--space-4);">
        <label for="url-out">Ergebnis</label>
        <div style="display:flex; gap:var(--space-2);"><textarea id="url-out" rows="4" readonly style="width:100%; font-family:var(--font-mono);"></textarea>${copyButtonHtml("url-copy")}</div>
      </div>
    `;
    document.getElementById("url-enc").addEventListener("click", () => {
      document.getElementById("url-out").value = encodeURIComponent(document.getElementById("url-in").value);
    });
    document.getElementById("url-dec").addEventListener("click", () => {
      try {
        document.getElementById("url-out").value = decodeURIComponent(document.getElementById("url-in").value);
      } catch {
        document.getElementById("url-out").value = "";
      }
    });
    wireCopy("url-copy", () => document.getElementById("url-out").value);
  }

  function renderHash(panel) {
    panel.innerHTML = `
      <div class="options-row"><label for="hash-text">Text</label><textarea id="hash-text" rows="3" style="width:100%; font-family:var(--font-mono);"></textarea></div>
      ${dropzoneHtml("hash-input", "…oder eine Datei hierher ziehen", "beliebige Datei — Hash läuft im Browser, nichts wird hochgeladen")}
      <p class="muted" id="hash-file-name"></p>
      <div class="cluster" style="margin-top:var(--space-3);">
        <button type="button" class="btn btn-primary" id="hash-go">Berechnen</button>
      </div>
      <dl class="facts" id="hash-results" style="margin-top:var(--space-4);"></dl>
    `;
    let fileBytes = null;
    wireDropzone(document.getElementById("hash-input-zone"), document.getElementById("hash-input"), async (files) => {
      const file = files[0];
      if (!file) return;
      document.getElementById("hash-file-name").textContent = `Datei: ${file.name} (${formatBytes(file.size)})`;
      fileBytes = await file.arrayBuffer();
    });
    document.getElementById("hash-go").addEventListener("click", async () => {
      const bytes = fileBytes || new TextEncoder().encode(document.getElementById("hash-text").value);
      const results = document.getElementById("hash-results");
      results.innerHTML = `<div><dt colspan="1">Berechne...</dt><dd></dd></div>`;
      const algos = [["MD5", null], ["SHA-1", "SHA-1"], ["SHA-256", "SHA-256"]];
      const rows = [];
      for (const [label, subtleName] of algos) {
        if (subtleName) {
          const digest = await crypto.subtle.digest(subtleName, bytes);
          rows.push([label, [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")]);
        } else {
          rows.push([label, md5Hex(bytes)]);
        }
      }
      results.innerHTML = rows.map(([label, hex]) => `<div><dt>${label}</dt><dd class="mono">${hex}</dd></div>`).join("");
    });
  }

  // Minimal, dependency-free MD5 (Web Crypto has no MD5) — only used for this display-only hash
  // tool, never for anything security-relevant.
  function md5Hex(bytes) {
    function rotl(x, c) { return (x << c) | (x >>> (32 - c)); }
    function toHex(n) {
      let s = "";
      for (let i = 0; i < 4; i++) s += ((n >> (i * 8)) & 0xff).toString(16).padStart(2, "0");
      return s;
    }
    const K = new Uint32Array([
      0xd76aa478,0xe8c7b756,0x242070db,0xc1bdceee,0xf57c0faf,0x4787c62a,0xa8304613,0xfd469501,
      0x698098d8,0x8b44f7af,0xffff5bb1,0x895cd7be,0x6b901122,0xfd987193,0xa679438e,0x49b40821,
      0xf61e2562,0xc040b340,0x265e5a51,0xe9b6c7aa,0xd62f105d,0x02441453,0xd8a1e681,0xe7d3fbc8,
      0x21e1cde6,0xc33707d6,0xf4d50d87,0x455a14ed,0xa9e3e905,0xfcefa3f8,0x676f02d9,0x8d2a4c8a,
      0xfffa3942,0x8771f681,0x6d9d6122,0xfde5380c,0xa4beea44,0x4bdecfa9,0xf6bb4b60,0xbebfbc70,
      0x289b7ec6,0xeaa127fa,0xd4ef3085,0x04881d05,0xd9d4d039,0xe6db99e5,0x1fa27cf8,0xc4ac5665,
      0xf4292244,0x432aff97,0xab9423a7,0xfc93a039,0x655b59c3,0x8f0ccc92,0xffeff47d,0x85845dd1,
      0x6fa87e4f,0xfe2ce6e0,0xa3014314,0x4e0811a1,0xf7537e82,0xbd3af235,0x2ad7d2bb,0xeb86d391,
    ]);
    const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    const msgLen = bytes.length;
    const withOne = new Uint8Array(((msgLen + 8) >> 6 << 6) + 64);
    withOne.set(bytes);
    withOne[msgLen] = 0x80;
    const bitLen = BigInt(msgLen) * 8n;
    const dv = new DataView(withOne.buffer);
    dv.setUint32(withOne.length - 8, Number(bitLen & 0xffffffffn), true);
    dv.setUint32(withOne.length - 4, Number((bitLen >> 32n) & 0xffffffffn), true);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let chunk = 0; chunk < withOne.length; chunk += 64) {
      const M = new Uint32Array(16);
      for (let i = 0; i < 16; i++) M[i] = dv.getUint32(chunk + i * 4, true);
      let [A, B, C, D] = [a0, b0, c0, d0];
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + M[g]) >>> 0;
        A = D; D = C; C = B;
        B = (B + rotl(F, S[i])) >>> 0;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    return [a0, b0, c0, d0].map(toHex).join("");
  }

  function renderTimestamp(panel) {
    const now = Math.floor(Date.now() / 1000);
    panel.innerHTML = `
      <div class="options-row"><label for="ts-in">Unix-Zeitstempel (Sekunden)</label><input id="ts-in" type="number" value="${now}"></div>
      <button type="button" class="btn btn-ghost" id="ts-now" style="margin-bottom:var(--space-3);">Jetzt einsetzen</button>
      <dl class="facts" id="ts-out"></dl>
      <div class="options-row" style="margin-top:var(--space-4);">
        <label for="dt-in">…oder Datum/Uhrzeit</label>
        <input id="dt-in" type="datetime-local">
      </div>
      <p class="muted" id="dt-out"></p>
    `;
    function drawFromTimestamp() {
      const v = Number(document.getElementById("ts-in").value);
      if (!Number.isFinite(v)) return;
      const d = new Date(v * 1000);
      document.getElementById("ts-out").innerHTML = `
        <div><dt>ISO 8601</dt><dd class="mono">${d.toISOString()}</dd></div>
        <div><dt>Lokal</dt><dd>${d.toLocaleString("de-DE")}</dd></div>
        <div><dt>UTC</dt><dd>${d.toUTCString()}</dd></div>
      `;
    }
    document.getElementById("ts-in").addEventListener("input", drawFromTimestamp);
    document.getElementById("ts-now").addEventListener("click", () => {
      document.getElementById("ts-in").value = Math.floor(Date.now() / 1000);
      drawFromTimestamp();
    });
    document.getElementById("dt-in").addEventListener("input", (ev) => {
      const ts = Math.floor(new Date(ev.target.value).getTime() / 1000);
      document.getElementById("dt-out").textContent = Number.isFinite(ts) ? `Unix-Zeitstempel: ${ts}` : "";
    });
    drawFromTimestamp();
  }

  window.renderQuickTools = renderHome;
})();
