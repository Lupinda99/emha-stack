// Prüfer-Ansicht: offline gegen lib/strength.js. Das eingegebene Passwort verlässt nie den
// Browser — kein fetch, kein Logging. Der HIBP-Abgleich (k-Anonymity) ist als Schalter angelegt,
// aber absichtlich hart deaktiviert (kein Netzwerk-Code vorhanden), bis das explizit freigegeben
// wird — siehe die Erklärung direkt neben dem Schalter.
let checkerPassword = "";
let checkerDict = null;

function ensureCheckerDict() {
  if (checkerDict) return checkerDict;
  checkerDict = PassStrength.buildDictionarySet(wordlists["en-long"], wordlists["en-short"], wordlists.de, commonPasswordsList);
  return checkerDict;
}

function crackTimesHtml(result) {
  if (!result.crackTimes.length) return "";
  return `
    <table class="crack-times">
      <caption class="muted">Geschätzte Zeit bis zum Erraten, je nach Angriffsart</caption>
      <tbody>
        ${result.crackTimes.map((c) => `<tr><th scope="row">${escapeHtml(c.label)}</th><td>${escapeHtml(c.duration)}</td></tr>`).join("")}
      </tbody>
    </table>`;
}

function renderChecker() {
  const panel = document.getElementById("tool-panel");
  panel.innerHTML = `
    <div class="card">
      <h1>Passwort-Prüfer</h1>
      <p class="muted">Prüft ein eingegebenes Passwort komplett offline im Browser — nichts wird gesendet oder gespeichert. Grobe Heuristik, kein Ersatz für einen echten Kompromittierungs-Check.</p>
      <div class="field">
        <label for="checker-input">Zu prüfendes Passwort</label>
        <div class="input-with-actions">
          <input id="checker-input" type="password" class="mono" autocomplete="off" spellcheck="false">
          <button type="button" class="btn-icon" id="checker-reveal-btn" title="Anzeigen">${EYE_ICON}</button>
        </div>
      </div>
      <label class="switch-row" title="Vergleicht nur die ersten 5 Zeichen eines SHA-1-Hashes mit Have I Been Pwned (k-Anonymity) — noch nicht freigegeben.">
        <input type="checkbox" id="hibp-toggle" disabled> Gegen Have I Been Pwned prüfen (k-Anonymity) — noch nicht freigegeben, deshalb aus
      </label>
      <div id="checker-result"></div>
    </div>`;

  const input = document.getElementById("checker-input");
  const revealBtn = document.getElementById("checker-reveal-btn");
  revealBtn.addEventListener("click", () => {
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    revealBtn.classList.toggle("active", !showing);
    revealBtn.title = showing ? "Anzeigen" : "Verbergen";
  });
  input.addEventListener("input", () => {
    checkerPassword = input.value;
    renderCheckerResult();
  });
  renderCheckerResult();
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
