// Prüfer-Ansicht: offline gegen lib/strength.js. Das eingegebene Passwort verlässt nie den
// Browser — kein fetch, kein Logging. Optional dazu der HIBP-Abgleich per k-Anonymity: der
// Browser rechnet SHA-1 (WebCrypto), schickt nur die ersten 5 Hex-Zeichen an den eigenen Server
// (/api/hibp/:prefix, CSP connect-src 'self'), der sie an Have I Been Pwned weiterreicht, und
// vergleicht die zurückkommenden Hash-Suffixe lokal. Weder Passwort noch voller Hash verlassen
// den Browser.
let checkerPassword = "";
let checkerDict = null;
let hibpEnabled = false;
let hibpState = { status: "idle", count: 0, message: "" };
let hibpTimer = null;
let hibpRequestId = 0;
const HIBP_DEBOUNCE_MS = 450;

function ensureCheckerDict() {
  if (checkerDict) return checkerDict;
  checkerDict = PassStrength.buildDictionarySet(wordlists["en-long"], wordlists["en-short"], wordlists.de, commonPasswordsList);
  return checkerDict;
}

function crackTimesHtml(result) {
  if (!result.crackTimes.length) return "";
  return `
    <table class="crack-times data-table">
      <caption class="muted">Geschätzte Zeit bis zum Erraten, je nach Angriffsart</caption>
      <tbody>
        ${result.crackTimes.map((c) => `<tr><th scope="row">${escapeHtml(c.label)}</th><td>${escapeHtml(c.duration)}</td></tr>`).join("")}
      </tbody>
    </table>`;
}

async function sha1Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-1", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

// Läuft verzögert nach dem Tippen; ein älterer Aufruf darf ein neueres Ergebnis nicht überschreiben.
async function runHibpCheck() {
  const requestId = ++hibpRequestId;
  const password = checkerPassword;
  if (!hibpEnabled || !password) {
    hibpState = { status: "idle", count: 0, message: "" };
    return;
  }
  if (!(window.crypto && crypto.subtle)) {
    hibpState = { status: "error", count: 0, message: "Abgleich nicht möglich: dieser Browser bietet kein WebCrypto." };
    renderHibpResult();
    return;
  }
  hibpState = { status: "loading", count: 0, message: "" };
  renderHibpResult();
  try {
    const hash = await sha1Hex(password);
    const prefix = hash.slice(0, 5);
    const suffix = hash.slice(5);
    const res = await fetch(`/api/hibp/${prefix}`, { headers: { accept: "application/json" } });
    const data = await res.json().catch(() => ({}));
    if (requestId !== hibpRequestId) return;
    if (!res.ok) {
      hibpState = { status: "error", count: 0, message: data.error || (res.status === 429 ? "Zu viele Abfragen — bitte kurz warten." : "Prüfdienst nicht erreichbar") };
    } else {
      const count = (data.suffixes && data.suffixes[suffix]) || 0;
      hibpState = { status: "done", count, message: "" };
    }
  } catch {
    if (requestId !== hibpRequestId) return;
    hibpState = { status: "error", count: 0, message: "Prüfdienst nicht erreichbar" };
  }
  renderHibpResult();
}

function scheduleHibpCheck() {
  clearTimeout(hibpTimer);
  hibpRequestId += 1; // laufende Antwort verwerfen, Eingabe hat sich geändert
  if (!hibpEnabled || !checkerPassword) {
    hibpState = { status: "idle", count: 0, message: "" };
    renderHibpResult();
    return;
  }
  hibpState = { status: "pending", count: 0, message: "" };
  renderHibpResult();
  hibpTimer = setTimeout(runHibpCheck, HIBP_DEBOUNCE_MS);
}

function hibpResultHtml() {
  if (!hibpEnabled || !checkerPassword) return "";
  switch (hibpState.status) {
    case "pending":
    case "loading":
      return `<p class="hibp-result muted" role="status">Abgleich mit Have I Been Pwned läuft …</p>`;
    case "error":
      return `<p class="hibp-result field-error" role="status">${escapeHtml(hibpState.message)}</p>`;
    case "done":
      return hibpState.count > 0
        ? `<p class="hibp-result field-error" role="status"><strong>Kompromittiert:</strong> dieses Passwort kommt in ${hibpState.count.toLocaleString("de-DE")} bekannten Datenlecks vor — nicht verwenden.</p>`
        : `<p class="hibp-result muted" role="status">Nicht in den bekannten Datenlecks von Have I Been Pwned enthalten.</p>`;
    default:
      return "";
  }
}

function renderHibpResult() {
  const el = document.getElementById("hibp-result");
  if (el) el.innerHTML = hibpResultHtml();
}

function renderChecker() {
  const panel = document.getElementById("tool-panel");
  panel.innerHTML = `
    <div class="card">
      <h2>Passwort-Prüfer</h2>
      <p class="muted">Prüft ein eingegebenes Passwort offline im Browser — nichts wird gesendet oder gespeichert. Grobe Heuristik; ob ein Passwort bereits in einem Datenleck aufgetaucht ist, zeigt erst der optionale Abgleich unten.</p>
      <div class="tool-input">
        <div class="field">
          <label for="checker-input">Zu prüfendes Passwort</label>
          <div class="input-with-actions">
            <input id="checker-input" type="password" class="mono" autocomplete="off" spellcheck="false">
            <button type="button" class="btn-icon" id="checker-reveal-btn" title="Anzeigen">${EYE_ICON}</button>
          </div>
        </div>
      </div>
      <section class="tool-result">
        <div id="hibp-result"></div>
        <div id="checker-result"></div>
      </section>
      <details class="fold">
        <summary>Erweitert</summary>
        <div class="fold-body">
          <label class="switch-line">
            <input type="checkbox" role="switch" id="hibp-toggle" aria-describedby="hibp-hint"${hibpEnabled ? " checked" : ""}> Gegen Have I Been Pwned prüfen (k-Anonymity)
          </label>
          <p class="muted" id="hibp-hint">Übertragen werden dabei nur die ersten 5 Zeichen des SHA-1-Hashes (von 40) — an diesen Server und von dort an Have I Been Pwned. Das Passwort selbst und der vollständige Hash bleiben im Browser; der Vergleich der zurückgelieferten Hash-Suffixe passiert lokal.</p>
        </div>
      </details>
    </div>`;

  const input = document.getElementById("checker-input");
  const revealBtn = document.getElementById("checker-reveal-btn");
  const toggle = document.getElementById("hibp-toggle");
  revealBtn.addEventListener("click", () => {
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    revealBtn.classList.toggle("active", !showing);
    revealBtn.title = showing ? "Anzeigen" : "Verbergen";
  });
  input.addEventListener("input", () => {
    checkerPassword = input.value;
    renderCheckerResult();
    scheduleHibpCheck();
  });
  toggle.addEventListener("change", () => {
    hibpEnabled = toggle.checked;
    scheduleHibpCheck();
  });
  renderCheckerResult();
  renderHibpResult();
}

function renderCheckerResult() {
  const out = document.getElementById("checker-result");
  if (!out) return;
  const result = PassStrength.analyze(checkerPassword, ensureCheckerDict());
  if (!checkerPassword) {
    out.innerHTML = `<p class="empty-state">Ein Passwort eingeben, um es zu prüfen.</p>`;
    return;
  }
  out.innerHTML = `
    <div class="checker-summary">
      <div class="pass-strength-bar" style="--fill:${Math.min(100, Math.round((result.effectiveBits / 100) * 100))}%"></div>
      <p class="checker-label">Einschätzung: <strong>${escapeHtml(result.label)}</strong> — ~${result.effectiveBits} Bit effektive Entropie (roh: ~${result.bruteForceBits} Bit)</p>
      <p class="muted">Länge ${result.length} Zeichen · ${result.classCount} von 4 Zeichenklassen</p>
    </div>
    ${crackTimesHtml(result)}
    ${
      result.findings.length
        ? `<h2>Gefundene Schwachstellen</h2><ul class="finding-list">${result.findings.map((f) => `<li>${escapeHtml(f.detail)}</li>`).join("")}</ul>`
        : `<p class="empty-state">Keine offensichtlichen Muster gefunden.</p>`
    }
    <h2>Empfehlungen</h2>
    <ul class="finding-list">${result.suggestions.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`;
}
