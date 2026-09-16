// Password/passphrase generator — runs entirely in the browser. Nothing generated here is ever
// sent anywhere: no fetch, no localStorage of values, no history. That's the whole point of the
// tool, so keep it that way even if a "recent passwords" feature seems convenient later.
const view = document.getElementById("view");

const AMBIGUOUS = "O0oIl1|`'\"";
const CHARSETS = {
  upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  lower: "abcdefghijklmnopqrstuvwxyz",
  digits: "0123456789",
  symbols: "!@#$%^&*()-_=+[]{};:,.<>/?",
};

let wordlist = [];
let mode = "random";
let random = { length: 20, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false };
let passphrase = { words: 5, separator: "-", capitalize: true, appendNumber: false };
let currentValue = "";
let batchCount = 1;
let currentBatch = [];

// Unbiased random integer in [0, maxExclusive) via rejection sampling on crypto.getRandomValues.
// Safe here because every maxExclusive we ever pass in is small (<= 7776), well inside 32-bit math.
function secureRandomInt(maxExclusive) {
  const bits = Math.max(1, Math.ceil(Math.log2(maxExclusive)));
  const bytesNeeded = Math.ceil(bits / 8);
  const mask = (1 << bits) - 1;
  let val;
  do {
    const buf = new Uint8Array(bytesNeeded);
    crypto.getRandomValues(buf);
    val = 0;
    for (let i = 0; i < bytesNeeded; i++) val = (val << 8) | buf[i];
    val = val & mask;
  } while (val >= maxExclusive);
  return val;
}

function buildCharset(opts) {
  let set = "";
  if (opts.upper) set += CHARSETS.upper;
  if (opts.lower) set += CHARSETS.lower;
  if (opts.digits) set += CHARSETS.digits;
  if (opts.symbols) set += CHARSETS.symbols;
  if (opts.excludeAmbiguous) set = [...set].filter((c) => !AMBIGUOUS.includes(c)).join("");
  return set;
}

function generateRandom(opts) {
  const charset = buildCharset(opts);
  if (!charset) return { value: "", entropyBits: 0 };
  const chars = [...charset];
  let value = "";
  for (let i = 0; i < opts.length; i++) value += chars[secureRandomInt(chars.length)];
  const entropyBits = opts.length * Math.log2(chars.length);
  return { value, entropyBits };
}

function generatePassphrase(opts) {
  if (wordlist.length === 0) return { value: "", entropyBits: 0 };
  const words = [];
  for (let i = 0; i < opts.words; i++) {
    let w = wordlist[secureRandomInt(wordlist.length)];
    if (opts.capitalize) w = w.slice(0, 1).toUpperCase() + w.slice(1);
    words.push(w);
  }
  let value = words.join(opts.separator);
  let entropyBits = opts.words * Math.log2(wordlist.length);
  if (opts.appendNumber) {
    const n = secureRandomInt(100);
    value += opts.separator + String(n).padStart(2, "0");
    entropyBits += Math.log2(100);
  }
  return { value, entropyBits };
}

function strengthLabel(bits) {
  if (bits < 28) return "schwach";
  if (bits < 36) return "mäßig";
  if (bits < 60) return "gut";
  if (bits < 100) return "stark";
  return "sehr stark";
}

function generateOne() {
  return mode === "random" ? generateRandom(random) : generatePassphrase(passphrase);
}

function regenerate() {
  const count = Math.min(Math.max(batchCount, 1), 50);
  currentBatch = [];
  for (let i = 0; i < count; i++) currentBatch.push(generateOne());
  currentValue = currentBatch[0] ? currentBatch[0].value : "";

  const singleWrap = document.getElementById("pass-single");
  const batchWrap = document.getElementById("pass-batch");
  const batchActions = document.getElementById("batch-actions");
  if (count <= 1) {
    if (singleWrap) singleWrap.classList.remove("hidden");
    if (batchWrap) batchWrap.classList.add("hidden");
    if (batchActions) batchActions.classList.add("hidden");
    const result = currentBatch[0] || { value: "", entropyBits: 0 };
    const valueEl = document.getElementById("pass-value");
    const entropyEl = document.getElementById("pass-entropy");
    if (valueEl) valueEl.textContent = result.value || "—";
    if (entropyEl) {
      entropyEl.textContent = result.value
        ? `~${Math.round(result.entropyBits)} Bit Entropie (${strengthLabel(result.entropyBits)})`
        : "Mindestens eine Option auswählen";
    }
  } else {
    if (singleWrap) singleWrap.classList.add("hidden");
    if (batchActions) batchActions.classList.remove("hidden");
    if (batchWrap) {
      batchWrap.classList.remove("hidden");
      batchWrap.innerHTML = currentBatch
        .map(
          (r, i) => `
        <div class="batch-row">
          <span class="batch-value">${r.value || "—"}</span>
          <button type="button" class="btn-icon batch-copy" data-i="${i}" title="Kopieren"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg></button>
        </div>`
        )
        .join("");
      batchWrap.querySelectorAll(".batch-copy").forEach((btn) => {
        btn.addEventListener("click", async () => {
          await navigator.clipboard.writeText(currentBatch[Number(btn.dataset.i)].value);
          const original = btn.innerHTML;
          btn.innerHTML =
            '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
          setTimeout(() => (btn.innerHTML = original), 1000);
        });
      });
    }
  }
}

function optionsHtml() {
  if (mode === "random") {
    return `
      <label for="opt-length">Länge <span class="muted" id="length-val">${random.length}</span></label>
      <input id="opt-length" type="range" min="8" max="64" step="1" value="${random.length}">
      <div class="checkbox-row">
        <label><input type="checkbox" id="opt-upper" ${random.upper ? "checked" : ""}> Großbuchstaben (A-Z)</label>
        <label><input type="checkbox" id="opt-lower" ${random.lower ? "checked" : ""}> Kleinbuchstaben (a-z)</label>
        <label><input type="checkbox" id="opt-digits" ${random.digits ? "checked" : ""}> Zahlen (0-9)</label>
        <label><input type="checkbox" id="opt-symbols" ${random.symbols ? "checked" : ""}> Sonderzeichen (!@#...)</label>
        <label><input type="checkbox" id="opt-ambiguous" ${random.excludeAmbiguous ? "checked" : ""}> Ähnliche Zeichen ausschließen (O/0, l/1/I)</label>
      </div>
    `;
  }
  return `
    <label for="opt-words">Anzahl Wörter <span class="muted" id="words-val">${passphrase.words}</span></label>
    <input id="opt-words" type="range" min="3" max="8" step="1" value="${passphrase.words}">
    <label for="opt-separator">Trennzeichen</label>
    <select id="opt-separator">
      <option value="-" ${passphrase.separator === "-" ? "selected" : ""}>Bindestrich (-)</option>
      <option value=" " ${passphrase.separator === " " ? "selected" : ""}>Leerzeichen</option>
      <option value="." ${passphrase.separator === "." ? "selected" : ""}>Punkt (.)</option>
    </select>
    <div class="checkbox-row">
      <label><input type="checkbox" id="opt-capitalize" ${passphrase.capitalize ? "checked" : ""}> Wörter großschreiben</label>
      <label><input type="checkbox" id="opt-appendnumber" ${passphrase.appendNumber ? "checked" : ""}> Zahl anhängen</label>
    </div>
  `;
}

function render() {
  view.innerHTML = `
    <div class="pass-card">
      <h1>Passwort-Generator</h1>
      <p class="muted">Erzeugt Passwörter und Passphrasen direkt im Browser — nichts wird an den Server gesendet oder gespeichert.</p>
      <div class="tabs" role="tablist" aria-label="Passwort-Art">
        <button type="button" role="tab" id="tab-random" aria-selected="${mode === "random"}" aria-controls="pass-panel"
          class="tab-btn ${mode === "random" ? "active" : ""}" data-mode="random">Zufälliges Passwort</button>
        <button type="button" role="tab" id="tab-passphrase" aria-selected="${mode === "passphrase"}" aria-controls="pass-panel"
          class="tab-btn ${mode === "passphrase" ? "active" : ""}" data-mode="passphrase">Passphrase</button>
      </div>
      <div role="tabpanel" id="pass-panel" aria-labelledby="tab-${mode}">${optionsHtml()}</div>

      <label for="opt-count">Anzahl <span class="muted" id="count-val">${batchCount}</span></label>
      <input id="opt-count" type="range" min="1" max="50" step="1" value="${batchCount}">

      <div id="pass-output">
        <div id="pass-single">
          <div class="pass-value" id="pass-value">—</div>
          <div class="pass-meta muted" id="pass-entropy"></div>
          <div class="pass-actions">
            <button type="button" class="btn btn-primary" id="copy-btn">Kopieren</button>
            <button type="button" class="btn btn-ghost" id="regen-btn">Neu erzeugen</button>
          </div>
        </div>
        <div id="pass-batch" class="hidden"></div>
        <div class="pass-actions batch-actions hidden" id="batch-actions">
          <button type="button" class="btn btn-primary" id="copy-all-btn">Alle kopieren</button>
          <button type="button" class="btn btn-ghost" id="regen-all-btn">Alle neu erzeugen</button>
        </div>
      </div>
    </div>
  `;

  wireTablist(view.querySelector('[role="tablist"]'), (tab) => {
    mode = tab.dataset.mode;
    const targetId = tab.id;
    render();
    regenerate();
    document.getElementById(targetId)?.focus();
  });

  if (mode === "random") {
    const lengthInput = document.getElementById("opt-length");
    lengthInput.addEventListener("input", (ev) => {
      random.length = Number(ev.target.value);
      document.getElementById("length-val").textContent = random.length;
      regenerate();
    });
    ["upper", "lower", "digits", "symbols", "ambiguous"].forEach((key) => {
      const id = key === "ambiguous" ? "excludeAmbiguous" : key;
      document.getElementById(`opt-${key}`).addEventListener("change", (ev) => {
        random[id] = ev.target.checked;
        regenerate();
      });
    });
  } else {
    const wordsInput = document.getElementById("opt-words");
    wordsInput.addEventListener("input", (ev) => {
      passphrase.words = Number(ev.target.value);
      document.getElementById("words-val").textContent = passphrase.words;
      regenerate();
    });
    document.getElementById("opt-separator").addEventListener("change", (ev) => {
      passphrase.separator = ev.target.value;
      regenerate();
    });
    document.getElementById("opt-capitalize").addEventListener("change", (ev) => {
      passphrase.capitalize = ev.target.checked;
      regenerate();
    });
    document.getElementById("opt-appendnumber").addEventListener("change", (ev) => {
      passphrase.appendNumber = ev.target.checked;
      regenerate();
    });
  }

  document.getElementById("opt-count").addEventListener("input", (ev) => {
    batchCount = Number(ev.target.value);
    document.getElementById("count-val").textContent = batchCount;
    regenerate();
  });
  document.getElementById("regen-btn").addEventListener("click", regenerate);
  document.getElementById("regen-all-btn").addEventListener("click", regenerate);
  document.getElementById("copy-btn").addEventListener("click", async () => {
    if (!currentValue) return;
    const btn = document.getElementById("copy-btn");
    try {
      await navigator.clipboard.writeText(currentValue);
      const original = btn.textContent;
      btn.textContent = "Kopiert!";
      setTimeout(() => (btn.textContent = original), 1200);
    } catch (e) {
      btn.textContent = "Kopieren fehlgeschlagen";
    }
  });
  document.getElementById("copy-all-btn").addEventListener("click", async () => {
    const btn = document.getElementById("copy-all-btn");
    try {
      await navigator.clipboard.writeText(currentBatch.map((r) => r.value).join("\n"));
      const original = btn.textContent;
      btn.textContent = "Kopiert!";
      setTimeout(() => (btn.textContent = original), 1200);
    } catch (e) {
      btn.textContent = "Kopieren fehlgeschlagen";
    }
  });
}

async function init() {
  render();
  regenerate();
  try {
    const res = await fetch("/wordlist.json");
    wordlist = await res.json();
    if (mode === "passphrase") regenerate();
  } catch (e) {
    // Passphrase mode just stays empty if the wordlist somehow fails to load — random mode
    // (the default tab) doesn't depend on it at all.
  }
}

init();
