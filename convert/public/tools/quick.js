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
    stackCopy.wire(view); // data-copy-Knöpfe der Ergebnisse (Hash, Zeitstempel)
    let activeOp = OPS[0].id;
    function draw() {
      view.innerHTML = `
        ${toolHeader("Schnellwerkzeuge", "Base64, URL-Kodierung, Hashwerte und Zeitstempel — alles läuft im Browser, nichts wird hochgeladen.", { viewTitle: `Schnellwerkzeuge · ${OPS.find((o) => o.id === activeOp).label}` })}
        <div class="tabs" role="tablist" aria-label="Werkzeug" id="quick-tabs">
          ${OPS.map((o) => `<button class="tab-btn" role="tab" id="tab-${o.id}" aria-selected="${o.id === activeOp}" data-op="${o.id}">${escapeHtml(o.label)}</button>`).join("")}
        </div>
        <div class="card">
          <div class="mt-4" id="quick-panel"></div>
        </div>
      `;
      // Reiter in der Adresse (#/quick?tab=…, WZ-04): bleibt beim Neuladen; aus der Adresse kein Fokus (AX-07).
      wireTablist(document.getElementById("quick-tabs"), (tab, info) => {
        activeOp = tab.dataset.op;
        draw();
        if (!info || info.source !== "hash") document.getElementById(`tab-${activeOp}`)?.focus();
      }, { hash: { param: "tab", path: "#/quick" } });
      const panel = document.getElementById("quick-panel");
      ({ base64: renderBase64, url: renderUrl, hash: renderHash, timestamp: renderTimestamp })[activeOp](panel);
    }
    draw();
  }

  function copyButtonHtml(id, label = "Ergebnis kopieren") {
    return `<button type="button" class="btn-icon is-outlined" id="${id}" aria-label="${escapeHtml(label)}" title="Kopieren">${stackIcon("copy")}</button>`;
  }
  function wireCopy(btnId, getText) {
    const btn = document.getElementById(btnId);
    if (btn) btn.addEventListener("click", () => stackCopy(btn, getText));
  }
  // Kopieren-Knopf je Wert (data-copy, von stackCopy.wire(view) bedient) — für Hash und Zeitstempel.
  function copyValueHtml(value, label) {
    return `<button type="button" class="btn-icon is-outlined" data-copy="${escapeHtml(value)}" aria-label="${escapeHtml(label)} kopieren" title="Kopieren">${stackIcon("copy")}</button>`;
  }
  function factRowHtml(label, value, mono) {
    return `<div><dt>${escapeHtml(label)}</dt><dd class="fact-copy"><span${mono ? ' class="mono"' : ""}>${escapeHtml(value)}</span>${copyValueHtml(value, label)}</dd></div>`;
  }

  // Ein Umkodier-Werkzeug (Base64, URL): Eingabe → Ergebnis. Das Ergebnis erscheint erst, wenn es etwas zu zeigen gibt.
  function codecPanelHtml(prefix, { encLabel, decLabel, error }) {
    return `
      <div class="tool-input">
        <div class="field"><label for="${prefix}-in">Text</label><textarea class="mono" id="${prefix}-in" rows="4"></textarea></div>
        <button type="button" class="btn btn-primary" id="${prefix}-enc">${encLabel}</button>
        <button type="button" class="btn btn-secondary" id="${prefix}-dec">${decLabel}</button>
      </div>
      <p class="field-error" id="${prefix}-err" role="alert" hidden>${error}</p>
      <section class="tool-result" id="${prefix}-result" hidden>
        <div class="tool-result-head">
          <div class="tool-result-title"><h2>Ergebnis</h2><span class="tool-result-sub" id="${prefix}-sub"></span></div>
          <div class="tool-result-actions">${copyButtonHtml(`${prefix}-copy`)}</div>
        </div>
        <div class="tool-result-body"><textarea class="w-full mono" id="${prefix}-out" rows="4" readonly aria-label="Ergebnis"></textarea></div>
      </section>
    `;
  }
  function wireCodec(prefix, encode, decode, decodeError) {
    const err = document.getElementById(`${prefix}-err`);
    const result = document.getElementById(`${prefix}-result`);
    const out = document.getElementById(`${prefix}-out`);
    const sub = document.getElementById(`${prefix}-sub`);
    function show(text, what) {
      err.hidden = true;
      out.value = text;
      sub.textContent = what;
      result.hidden = false;
    }
    document.getElementById(`${prefix}-enc`).addEventListener("click", () => show(encode(document.getElementById(`${prefix}-in`).value), "kodiert"));
    document.getElementById(`${prefix}-dec`).addEventListener("click", () => {
      try {
        show(decode(document.getElementById(`${prefix}-in`).value), "dekodiert");
      } catch {
        result.hidden = true;
        err.textContent = decodeError;
        err.hidden = false;
      }
    });
    wireCopy(`${prefix}-copy`, () => out.value);
  }

  function renderBase64(panel) {
    panel.innerHTML = codecPanelHtml("b64", { encLabel: "Kodieren →", decLabel: "← Dekodieren", error: "Ungültiges Base64." });
    wireCodec("b64", (t) => btoa(unescape(encodeURIComponent(t))), (t) => decodeURIComponent(escape(atob(t))), "Ungültiges Base64.");
  }

  function renderUrl(panel) {
    panel.innerHTML = codecPanelHtml("url", { encLabel: "Kodieren →", decLabel: "← Dekodieren", error: "Ungültige URL-Kodierung." });
    wireCodec("url", encodeURIComponent, decodeURIComponent, "Ungültige URL-Kodierung.");
  }

  function renderHash(panel) {
    panel.innerHTML = `
      <div class="tool-input">
        <div class="field">
          <label for="hash-text">Text</label>
          <textarea class="mono" id="hash-text" rows="3"></textarea>
          ${dropzoneHtml("hash-input", "…oder eine Datei hierher ziehen", "beliebige Datei — der Hash läuft im Browser, nichts wird hochgeladen")}
          <p class="muted" id="hash-file-name"></p>
        </div>
        <button type="button" class="btn btn-primary" id="hash-go">Berechnen</button>
      </div>
      <section class="tool-result" id="hash-result" hidden>
        <div class="tool-result-head">
          <div class="tool-result-title"><h2>Ergebnis</h2><span class="tool-result-sub" id="hash-sub"></span></div>
          <div class="tool-result-actions"><button type="button" class="btn-icon is-outlined" id="hash-copy-all" aria-label="Alle Hashwerte kopieren" title="Alle kopieren">${stackIcon("copy")}</button></div>
        </div>
        <div class="tool-result-body"><dl class="facts" id="hash-results"></dl></div>
      </section>
    `;
    let fileBytes = null;
    let fileLabel = "";
    let allText = "";
    wireDropzone(document.getElementById("hash-input-zone"), document.getElementById("hash-input"), async (files) => {
      const file = files[0];
      if (!file) return;
      document.getElementById("hash-file-name").textContent = `Datei: ${file.name} (${formatBytes(file.size)})`;
      fileLabel = file.name;
      fileBytes = await file.arrayBuffer();
    });
    document.getElementById("hash-go").addEventListener("click", async () => {
      const bytes = fileBytes || new TextEncoder().encode(document.getElementById("hash-text").value);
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
      allText = rows.map(([label, hex]) => `${label}: ${hex}`).join("\n");
      document.getElementById("hash-results").innerHTML = rows.map(([label, hex]) => factRowHtml(label, hex, true)).join("");
      document.getElementById("hash-sub").textContent = fileBytes ? fileLabel : "Text";
      document.getElementById("hash-result").hidden = false;
    });
    wireCopy("hash-copy-all", () => allText);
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
      <div class="tool-input">
        <div class="field"><label for="ts-in">Unix-Zeitstempel (Sekunden)</label><input id="ts-in" type="number" value="${now}"></div>
        <div class="field"><label for="dt-in">…oder Datum/Uhrzeit</label><input id="dt-in" type="datetime-local"></div>
        <button type="button" class="btn btn-secondary" id="ts-now">Jetzt einsetzen</button>
      </div>
      <section class="tool-result" id="ts-result">
        <div class="tool-result-head">
          <div class="tool-result-title"><h2>Ergebnis</h2><span class="tool-result-sub" id="ts-sub"></span></div>
        </div>
        <div class="tool-result-body"><dl class="facts" id="ts-out"></dl></div>
      </section>
    `;
    function drawFromTimestamp() {
      const v = Number(document.getElementById("ts-in").value);
      const result = document.getElementById("ts-result");
      if (!Number.isFinite(v) || document.getElementById("ts-in").value === "") {
        result.hidden = true;
        return;
      }
      const d = new Date(v * 1000);
      if (Number.isNaN(d.getTime())) {
        result.hidden = true;
        return;
      }
      document.getElementById("ts-sub").textContent = `Zeitstempel ${v}`;
      document.getElementById("ts-out").innerHTML = [
        factRowHtml("Unix-Zeitstempel", String(v), true),
        factRowHtml("ISO 8601", d.toISOString(), true),
        factRowHtml("Lokal", d.toLocaleString("de-DE"), false),
        factRowHtml("UTC", d.toUTCString(), false),
      ].join("");
      result.hidden = false;
    }
    document.getElementById("ts-in").addEventListener("input", drawFromTimestamp);
    document.getElementById("ts-now").addEventListener("click", () => {
      document.getElementById("ts-in").value = Math.floor(Date.now() / 1000);
      drawFromTimestamp();
    });
    // Datum → Zeitstempel: füllt das Zeitstempel-Feld, das Ergebnis darunter folgt (vorher eigene Zeile „Unix-Zeitstempel: …“).
    document.getElementById("dt-in").addEventListener("input", (ev) => {
      const ts = Math.floor(new Date(ev.target.value).getTime() / 1000);
      if (!Number.isFinite(ts)) return;
      document.getElementById("ts-in").value = ts;
      drawFromTimestamp();
    });
    drawFromTimestamp();
  }

  window.renderQuickTools = renderHome;
})();
