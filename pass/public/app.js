// pass.emha.app — Generator-Werkzeug. Erzeugung bleibt vollständig im Browser (crypto.getRandomValues,
// siehe lib/generators.js): kein fetch mit dem erzeugten Wert. Der optionale Verlauf (lib/history.js)
// ist opt-in, standardmäßig aus, lokal verschlüsselt und jederzeit löschbar — siehe dortiger Kommentar.
const view = document.getElementById("view");
// Ladewort der Startansicht (im HTML leer, das Wort kommt aus der gemeinsamen Konstante).
const bootLoading = document.getElementById("boot-loading");
if (bootLoading) bootLoading.textContent = stackText.LOADING;

// Zeichen aus dem gemeinsamen Satz (shared/icons.js).
const COPY_ICON = stackIcon("copy");
const QR_ICON = stackIcon("qr");
const TRASH_ICON = stackIcon("trash", 14);
const EYE_ICON = stackIcon("eye");
const REFRESH_ICON = stackIcon("refresh");

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

// Kopieren über stackCopy (Häkchen + „Kopiert“, Ansage, Fehlerdialog); danach optional die
// Zwischenablage nach 30 s leeren, wenn dann noch derselbe Wert drinsteht (stackCopy.scheduleClear).
async function copyToClipboard(btn, text, announce) {
  if ((await stackCopy(btn, text, { announce })) && clipboardAutoClearEnabled()) stackCopy.scheduleClear(text, 30000);
}

// --- Zwischenablage automatisch leeren (Komfort-Einstellung, per-Gerät in localStorage) ---
const CLIPBOARD_CLEAR_KEY = "pass_clipboard_autoclear";
function clipboardAutoClearEnabled() {
  try {
    return localStorage.getItem(CLIPBOARD_CLEAR_KEY) === "true";
  } catch {
    return false;
  }
}
function setClipboardAutoClear(on) {
  try {
    localStorage.setItem(CLIPBOARD_CLEAR_KEY, on ? "true" : "false");
  } catch {}
}

// --- Dialog: stackDialog.open (shared/dialog.js) — Fokusfalle, Escape, Hintergrundklick, Fokusrückgabe. ---
let activeDialog = null;
function openDialog(html) {
  if (activeDialog) activeDialog.close("replace");
  const dlg = stackDialog.open(html, { onClose: () => { if (activeDialog === dlg) activeDialog = null; } });
  activeDialog = dlg;
  return dlg;
}
function closeDialog() {
  if (activeDialog) activeDialog.close();
}

// --- QR-Code-Anzeige (rein clientseitig, siehe lib/qrcode.js) ---
function qrSvg(text) {
  for (const typeNumber of [0, 4, 10, 20, 40]) {
    try {
      const qr = qrcode(typeNumber, "M");
      qr.addData(text);
      qr.make();
      return qr.createSvgTag(6, 8);
    } catch (e) {
      continue;
    }
  }
  return "";
}
function showQrModal(text) {
  if (!text) return;
  const svg = qrSvg(text);
  const dlg = openDialog(`
    <h2>QR-Code</h2>
    <div class="qr-wrap">${svg || '<p class="empty-state">QR-Code konnte nicht erzeugt werden.</p>'}</div>
    <p class="hint">Enthält den erzeugten Wert im Klartext — nur auf einem vertrauenswürdigen Bildschirm zeigen.</p>
    <div class="actions"><button type="button" class="btn btn-primary" id="qr-close-btn">Schließen</button></div>
  `);
  document.getElementById("qr-close-btn").addEventListener("click", () => dlg.close());
}

// --- Werkzeug-Umschalter (oberste Ebene) ---
const TOOL_LABELS = { generator: "Generator", checker: "Prüfer", secret: "Einmal-Link", handout: "Übergabe-Zettel" };
let tool = "generator";
function toolTabsHtml() {
  return `
    <div class="tabs" role="tablist" aria-label="Werkzeug" id="tool-tabs">
      ${Object.entries(TOOL_LABELS)
        .map(
          ([id, label]) => `
        <button type="button" role="tab" id="tool-tab-${id}" aria-selected="${tool === id}" aria-controls="tool-panel"
          class="tab-btn ${tool === id ? "active" : ""}" data-tool="${id}" data-hash="${id}">${label}</button>`
        )
        .join("")}
    </div>`;
}

// --- Generator-Zustand ---
let wordlists = { "en-long": [], "en-short": [], de: [] };
let commonPasswordsList = [];
const WORDLIST_LABELS = { "en-long": "Englisch, lang (7776 Wörter)", "en-short": "Englisch, kurz (1296 Wörter)", de: "Deutsch, Diceware (~7500 Wörter)" };

let mode = "random";
let random = { length: 20, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false, symbolSet: null };
let passphrase = { words: 5, separator: "-", capitalize: true, appendNumber: false, wordlist: "en-long" };
let template = { pattern: "Aa9#-xxxx-9999" };
let pronounceable = { syllables: 5, appendDigits: true };
let usernameInput = { vorname: "", nachname: "" };
let currentValue = "";
let batchCount = 1;
let currentBatch = [];
let activePresetId = null;
let activePresetWhy = "";

function applyPreset(preset) {
  activePresetId = preset.id;
  activePresetWhy = preset.why;
  mode = preset.mode;
  const opts = preset.options;
  if (mode === "random") random = { ...random, ...opts };
  else if (mode === "passphrase") passphrase = { ...passphrase, ...opts };
  else if (mode === "pronounceable") pronounceable = { ...pronounceable, ...opts };
  renderGenerator();
}
function clearActivePreset() {
  activePresetId = null;
  activePresetWhy = "";
}

function presetsPanelHtml() {
  const custom = PassPresets.loadCustomPresets();
  const all = [...PassPresets.BUILTIN_PRESETS, ...custom];
  const byCategory = {};
  for (const p of all) (byCategory[p.category || "Eigene"] = byCategory[p.category || "Eigene"] || []).push(p);
  return `
    <details class="fold" id="presets-details">
      <summary>Richtlinien-Presets</summary>
      <div class="fold-body">
        <p class="muted">Setzt Modus und Optionen passend zur gewählten Richtlinie — die Begründung steht jeweils dabei.</p>
        ${Object.entries(byCategory)
          .map(
            ([cat, presets]) => `
          <div class="preset-group">
            <div class="preset-group-label">${escapeHtml(cat)}</div>
            <div class="preset-chips">
              ${presets.map((p) => `<button type="button" class="chip preset-chip" aria-pressed="${activePresetId === p.id}" data-preset="${p.id}" title="${escapeHtml(p.why)}">${escapeHtml(p.name)}</button>`).join("")}
            </div>
          </div>`
          )
          .join("")}
        ${activePresetId ? `<p class="preset-why muted">${escapeHtml(activePresetWhy)}</p>` : ""}
        <div class="preset-actions">
          <button type="button" class="btn btn-ghost" id="save-preset-btn">Aktuelle Einstellungen als Preset speichern</button>
          <button type="button" class="btn btn-ghost" id="export-presets-btn">Eigene Presets exportieren</button>
          <label class="btn btn-ghost file-btn">Eigene Presets importieren<input type="file" id="import-presets-input" accept="application/json" hidden></label>
        </div>
        <p class="hint" id="preset-status"></p>
        ${custom.length ? `<ul class="custom-preset-list">${custom.map((p) => `<li>${escapeHtml(p.name)} <button type="button" class="btn-icon" data-remove-preset="${p.id}" title="Löschen" aria-label="Preset „${escapeHtml(p.name)}“ löschen">${TRASH_ICON}</button></li>`).join("")}</ul>` : ""}
      </div>
    </details>`;
}

function presetSaveDialogHtml() {
  return `
    <h2>Preset speichern</h2>
    <div class="field"><label for="preset-name">Name</label><input id="preset-name" type="text" required autofocus></div>
    <div class="field"><label for="preset-why">Begründung (ein Satz, optional)</label><input id="preset-why" type="text" placeholder="Eigenes Preset."></div>
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="preset-save-cancel">Abbrechen</button>
      <button type="button" class="btn btn-primary" id="preset-save-confirm">Speichern</button>
    </div>`;
}

function wirePresetsPanel() {
  const details = document.getElementById("presets-details");
  if (details) {
    details.open = presetsWasOpen;
    details.addEventListener("toggle", () => (presetsWasOpen = details.open));
  }
  view.querySelectorAll(".preset-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const preset = [...PassPresets.BUILTIN_PRESETS, ...PassPresets.loadCustomPresets()].find((p) => p.id === btn.dataset.preset);
      if (preset) applyPreset(preset);
    });
  });
  const saveBtn = document.getElementById("save-preset-btn");
  if (saveBtn) {
    saveBtn.addEventListener("click", () => {
      const options = mode === "random" ? random : mode === "passphrase" ? passphrase : mode === "pronounceable" ? pronounceable : null;
      if (!options) {
        document.getElementById("preset-status").textContent = `Für „${MODE_LABELS[mode]}“ können aktuell keine Presets gespeichert werden.`;
        return;
      }
      const dlg = openDialog(presetSaveDialogHtml());
      document.getElementById("preset-save-cancel").addEventListener("click", () => dlg.close());
      document.getElementById("preset-save-confirm").addEventListener("click", () => {
        const name = document.getElementById("preset-name").value.trim();
        if (!name) {
          stackDialog.fieldError(dlg, "Name fehlt.", "preset-name");
          return;
        }
        const why = document.getElementById("preset-why").value.trim() || "Eigenes Preset.";
        PassPresets.addCustomPreset({ id: `custom-${Date.now()}`, category: "Eigene", name, why, mode, options: { ...options } });
        dlg.close();
        renderGenerator();
      });
    });
  }
  const exportBtn = document.getElementById("export-presets-btn");
  if (exportBtn) {
    exportBtn.addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(PassPresets.loadCustomPresets(), null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "pass-presets.json";
      a.click();
      URL.revokeObjectURL(url);
    });
  }
  const importInput = document.getElementById("import-presets-input");
  if (importInput) {
    importInput.addEventListener("change", async () => {
      const file = importInput.files[0];
      if (!file) return;
      const status = document.getElementById("preset-status");
      try {
        const imported = JSON.parse(await file.text());
        if (!Array.isArray(imported)) throw new Error("Keine Liste");
        const existing = PassPresets.loadCustomPresets();
        const ids = new Set(existing.map((p) => p.id));
        const merged = existing.concat(imported.filter((p) => p && p.id && !ids.has(p.id)));
        PassPresets.saveCustomPresets(merged);
        renderGenerator();
      } catch (e) {
        status.textContent = "Import fehlgeschlagen: Datei ist keine gültige Preset-Liste.";
      }
    });
  }
  view.querySelectorAll("[data-remove-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      PassPresets.removeCustomPreset(btn.dataset.removePreset);
      if (activePresetId === btn.dataset.removePreset) clearActivePreset();
      renderGenerator();
    });
  });
}
let presetsWasOpen = false;

// --- Verlauf (lib/history.js) ---
let historyWasOpen = false;
function historyPanelHtml() {
  const enabled = PassHistory.isEnabled();
  const list = enabled ? PassHistory.loadList() : [];
  return `
    <details class="fold" id="history-details">
      <summary>Verlauf</summary>
      <div class="fold-body">
        <label class="switch-line"><input type="checkbox" role="switch" id="history-toggle" ${enabled ? "checked" : ""}> Verlauf auf diesem Gerät speichern (lokal verschlüsselt, max. ${PassHistory.MAX_ENTRIES} Einträge)</label>
        ${
          enabled
            ? list.length
              ? `<ul class="history-list">${list
                  .map(
                    (e) => `
                <li class="history-row" data-id="${e.id}">
                  <span class="history-meta muted">${new Date(e.ts).toLocaleString("de-DE")} · ${MODE_LABELS[e.mode] || e.mode} · ~${Math.round(e.entropyBits)} Bit</span>
                  <span class="history-value mono" data-revealed="false">••••••••</span>
                  <button type="button" class="btn-icon history-reveal" data-id="${e.id}" title="Anzeigen" aria-label="Eintrag anzeigen">${EYE_ICON}</button>
                  <button type="button" class="btn-icon history-copy" data-id="${e.id}" title="Kopieren" aria-label="Eintrag kopieren">${COPY_ICON}</button>
                  <button type="button" class="btn-icon history-remove" data-id="${e.id}" title="Löschen" aria-label="Eintrag löschen">${TRASH_ICON}</button>
                </li>`
                  )
                  .join("")}</ul><button type="button" class="btn btn-ghost" id="history-clear-btn">Verlauf löschen</button>`
              : `<p class="empty-state">Noch keine Einträge.</p>`
            : `<p class="hint">Aus — es wird nichts gespeichert.</p>`
        }
      </div>
    </details>`;
}
function wireHistoryPanel() {
  const details = document.getElementById("history-details");
  if (details) {
    details.open = historyWasOpen;
    details.addEventListener("toggle", () => (historyWasOpen = details.open));
  }
  const toggle = document.getElementById("history-toggle");
  if (toggle) {
    toggle.addEventListener("change", () => {
      PassHistory.setEnabled(localStorage, toggle.checked);
      renderGenerator();
    });
  }
  // Aufdecken über stackReveal: aria-pressed, nach 30 s und beim Tab-Wechsel wieder maskiert; der
  // entschlüsselte Wert wird danach vergessen (forget) und bei jedem Aufdecken neu entschlüsselt.
  view.querySelectorAll(".history-reveal").forEach((btn) => {
    const valueEl = btn.closest(".history-row").querySelector(".history-value");
    stackReveal(btn, valueEl, { forget: true, load: async () => (await PassHistory.decryptEntry(localStorage, btn.dataset.id)) || "(nicht verfügbar)" });
  });
  view.querySelectorAll(".history-copy").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const value = await PassHistory.decryptEntry(localStorage, btn.dataset.id);
      copyToClipboard(btn, value || "");
    });
  });
  view.querySelectorAll(".history-remove").forEach((btn) => {
    btn.addEventListener("click", () => {
      PassHistory.removeEntry(localStorage, btn.dataset.id);
      renderGenerator();
    });
  });
  const clearBtn = document.getElementById("history-clear-btn");
  if (clearBtn) clearBtn.addEventListener("click", () => (PassHistory.clearAll(localStorage), renderGenerator()));
}
function recordHistory(value, entropyBits) {
  if (!value) return;
  PassHistory.recordEntry(localStorage, { mode, value, entropyBits })
    .then(() => {
      // Nur nachziehen, wenn der Nutzer die Liste gerade aufgeklappt hat — sonst würde jede
      // einzelne Neu-Erzeugung das ganze Panel unnötig neu aufbauen.
      const details = document.getElementById("history-details");
      if (details && details.open) {
        details.outerHTML = historyPanelHtml();
        const fresh = document.getElementById("history-details");
        if (fresh) fresh.open = true;
        wireHistoryPanel();
      }
    })
    .catch(() => {});
}

function generateOne() {
  if (mode === "random") return PassLib.generateRandom(random);
  if (mode === "passphrase") return PassLib.generatePassphrase(passphrase, wordlists[passphrase.wordlist]);
  if (mode === "template") return PassLib.generateTemplate(template.pattern);
  if (mode === "pronounceable") return PassLib.generatePronounceable(pronounceable);
  return { value: "", entropyBits: 0 };
}

function regenerate() {
  if (mode === "username") return renderUsernameResults();
  const count = Math.min(Math.max(batchCount, 1), 50);
  currentBatch = [];
  for (let i = 0; i < count; i++) currentBatch.push(generateOne());
  currentValue = currentBatch[0] ? currentBatch[0].value : "";

  const singleWrap = document.getElementById("pass-single");
  const batchWrap = document.getElementById("pass-batch");
  const batchActions = document.getElementById("batch-actions");
  const singleActions = document.getElementById("pass-actions");
  const entropyEl = document.getElementById("pass-entropy");
  if (count <= 1) {
    if (singleWrap) singleWrap.classList.remove("hidden");
    if (singleActions) singleActions.classList.remove("hidden");
    if (batchWrap) batchWrap.classList.add("hidden");
    if (batchActions) batchActions.classList.add("hidden");
    const result = currentBatch[0] || { value: "", entropyBits: 0 };
    const valueEl = document.getElementById("pass-value");
    const barEl = document.getElementById("pass-strength-bar");
    if (valueEl) valueEl.textContent = result.value || "—";
    if (entropyEl) {
      entropyEl.textContent = result.value ? `~${Math.round(result.entropyBits)} Bit Entropie (${PassLib.strengthLabel(result.entropyBits)})` : "Mindestens eine Option auswählen";
    }
    if (barEl) barEl.style.setProperty("--fill", `${Math.min(100, Math.round((result.entropyBits / 100) * 100))}%`);
    if (result.value) recordHistory(result.value, result.entropyBits);
  } else {
    if (singleWrap) singleWrap.classList.add("hidden");
    if (singleActions) singleActions.classList.add("hidden");
    if (batchActions) batchActions.classList.remove("hidden");
    if (entropyEl) entropyEl.textContent = `${count} Passwörter`;
    if (batchWrap) {
      batchWrap.classList.remove("hidden");
      batchWrap.innerHTML = currentBatch
        .map((r, i) => `<div class="batch-row"><span class="batch-value">${escapeHtml(r.value) || "—"}</span><button type="button" class="btn-icon batch-copy" data-i="${i}" title="Kopieren" aria-label="Kopieren">${COPY_ICON}</button></div>`)
        .join("");
      batchWrap.querySelectorAll(".batch-copy").forEach((btn) => btn.addEventListener("click", () => copyToClipboard(btn, currentBatch[Number(btn.dataset.i)].value)));
      for (const r of currentBatch) if (r.value) recordHistory(r.value, r.entropyBits);
    }
  }
}

function optionsHtml() {
  if (mode === "random") {
    return `
      <label for="opt-length">Länge <span class="muted" id="length-val">${random.length}</span></label>
      <input id="opt-length" type="range" min="4" max="64" step="1" value="${random.length}">
      <div class="checkbox-row">
        <label><input type="checkbox" id="opt-upper" ${random.upper ? "checked" : ""}> Großbuchstaben (A-Z)</label>
        <label><input type="checkbox" id="opt-lower" ${random.lower ? "checked" : ""}> Kleinbuchstaben (a-z)</label>
        <label><input type="checkbox" id="opt-digits" ${random.digits ? "checked" : ""}> Zahlen (0-9)</label>
        <label><input type="checkbox" id="opt-symbols" ${random.symbols ? "checked" : ""}> Sonderzeichen ${random.symbolSet ? `(eingeschränkt: ${escapeHtml(random.symbolSet)})` : "(!@#...)"}</label>
        <label><input type="checkbox" id="opt-ambiguous" ${random.excludeAmbiguous ? "checked" : ""}> Ähnliche Zeichen ausschließen (O/0, l/1/I)</label>
      </div>`;
  }
  if (mode === "passphrase") {
    return `
      <label for="opt-words">Anzahl Wörter <span class="muted" id="words-val">${passphrase.words}</span></label>
      <input id="opt-words" type="range" min="3" max="8" step="1" value="${passphrase.words}">
      <label for="opt-wordlist">Wortliste</label>
      <select id="opt-wordlist">${Object.entries(WORDLIST_LABELS).map(([id, label]) => `<option value="${id}" ${passphrase.wordlist === id ? "selected" : ""}>${label}</option>`).join("")}</select>
      <label for="opt-separator">Trennzeichen</label>
      <select id="opt-separator">
        <option value="-" ${passphrase.separator === "-" ? "selected" : ""}>Bindestrich (-)</option>
        <option value=" " ${passphrase.separator === " " ? "selected" : ""}>Leerzeichen</option>
        <option value="." ${passphrase.separator === "." ? "selected" : ""}>Punkt (.)</option>
      </select>
      <div class="checkbox-row">
        <label><input type="checkbox" id="opt-capitalize" ${passphrase.capitalize ? "checked" : ""}> Wörter großschreiben</label>
        <label><input type="checkbox" id="opt-appendnumber" ${passphrase.appendNumber ? "checked" : ""}> Zahl anhängen</label>
      </div>`;
  }
  if (mode === "template") {
    return `
      <label for="opt-pattern">Schablone</label>
      <input id="opt-pattern" type="text" class="mono" value="${escapeHtml(template.pattern)}" maxlength="64">
      <p class="hint">A = Großbuchstabe, a = Kleinbuchstabe, 9 = Ziffer, # = Sonderzeichen, x = alphanumerisch — jedes andere Zeichen bleibt wörtlich stehen.</p>`;
  }
  if (mode === "pronounceable") {
    return `
      <label for="opt-syllables">Silben <span class="muted" id="syllables-val">${pronounceable.syllables}</span></label>
      <input id="opt-syllables" type="range" min="2" max="8" step="1" value="${pronounceable.syllables}">
      <div class="checkbox-row"><label><input type="checkbox" id="opt-appenddigits" ${pronounceable.appendDigits ? "checked" : ""}> Zwei Ziffern anhängen</label></div>`;
  }
  if (mode === "username") {
    return `
      <div class="field-row">
        <div class="field"><label for="opt-vorname">Vorname</label><input id="opt-vorname" type="text" value="${escapeHtml(usernameInput.vorname)}"></div>
        <div class="field"><label for="opt-nachname">Nachname</label><input id="opt-nachname" type="text" value="${escapeHtml(usernameInput.nachname)}"></div>
      </div>`;
  }
  return "";
}

function renderUsernameResults() {
  const wrap = document.getElementById("pass-output");
  if (!wrap) return;
  if (!usernameInput.vorname || !usernameInput.nachname) {
    wrap.innerHTML = `<p class="empty-state">Vor- und Nachnamen eingeben, um Vorschläge zu erhalten.</p>`;
    return;
  }
  const suggestions = PassUsername.suggestUsernames(usernameInput.vorname, usernameInput.nachname);
  if (suggestions.length === 0) {
    wrap.innerHTML = `<p class="empty-state">Aus diesen Namen lassen sich keine Vorschläge bilden.</p>`;
    return;
  }
  wrap.innerHTML = suggestions
    .map((s, i) => `<div class="batch-row"><span class="batch-value">${escapeHtml(s.value)} <span class="muted">(${escapeHtml(s.pattern)})</span></span><button type="button" class="btn-icon username-copy" data-i="${i}" title="Kopieren" aria-label="Kopieren">${COPY_ICON}</button></div>`)
    .join("");
  wrap.querySelectorAll(".username-copy").forEach((btn) => btn.addEventListener("click", () => copyToClipboard(btn, suggestions[Number(btn.dataset.i)].value)));
}

const MODE_LABELS = { random: "Zufällig", passphrase: "Passphrase", template: "Schablone", pronounceable: "Aussprechbar", username: "Benutzername" };

function renderGenerator() {
  const panel = document.getElementById("tool-panel");
  panel.innerHTML = `
    <div class="tabs is-pills" role="tablist" aria-label="Generator-Art" id="mode-tabs">
      ${Object.entries(MODE_LABELS)
        .map(([id, label]) => `<button type="button" role="tab" id="mode-tab-${id}" aria-selected="${mode === id}" aria-controls="pass-panel" class="tab-btn ${mode === id ? "active" : ""}" data-mode="${id}">${label}</button>`)
        .join("")}
    </div>
    <div class="card">
      <!-- Ergebnis (WZ-12): Kopfzeile mit dem Ergebnis links und den Aktionen rechts — Kopieren ist die eine
           Hauptaktion, Neu erzeugen und QR sind Symbolknöpfe. Die Überschrift „Passwort-Generator“ und der Satz darunter
           wiederholten nur die Einleitung der Ansicht und sind weg. -->
      <section class="tool-result">
        <div class="tool-result-head">
          <div class="tool-result-title">
            <h2 id="pass-result-title">${mode === "username" ? "Vorschläge" : "Ergebnis"}</h2>
            <span class="tool-result-sub" id="pass-entropy"></span>
          </div>
          ${
            mode !== "username"
              ? `
          <div class="tool-result-actions" id="pass-actions">
            <button type="button" class="btn btn-primary" id="copy-btn">Kopieren</button>
            <button type="button" class="btn-icon is-outlined is-touch" id="regen-btn" title="Neu erzeugen (Leertaste)" aria-label="Neu erzeugen">${REFRESH_ICON}</button>
            <button type="button" class="btn-icon is-outlined is-touch" id="qr-btn" title="Als QR-Code anzeigen" aria-label="Als QR-Code anzeigen">${QR_ICON}</button>
          </div>
          <div class="tool-result-actions batch-actions hidden" id="batch-actions">
            <button type="button" class="btn btn-primary" id="copy-all-btn">Alle kopieren</button>
            <button type="button" class="btn-icon is-outlined is-touch" id="regen-all-btn" title="Alle neu erzeugen" aria-label="Alle neu erzeugen">${REFRESH_ICON}</button>
          </div>`
              : ""
          }
        </div>
        <div class="tool-result-body" id="pass-output">
          ${
            mode !== "username"
              ? `
          <div id="pass-single">
            <div class="pass-value" id="pass-value">—</div>
            <div class="pass-strength-bar" id="pass-strength-bar" aria-hidden="true"></div>
            <p class="hint">Kürzel: Leertaste = neu erzeugen, Eingabetaste = kopieren (wenn kein Eingabefeld fokussiert ist).</p>
          </div>
          <div id="pass-batch" class="hidden"></div>`
              : ""
          }
        </div>
      </section>

      <!-- Länge und Zeichen gehören sichtbar zum Generator (Review Runde 3) — das Tabpanel der
           Generator-Art. Zugeklappt sind nur Vorlagen und Verlauf darunter. -->
      <div class="pass-options" role="tabpanel" id="pass-panel" aria-labelledby="mode-tab-${mode}">
        ${optionsHtml()}
        ${mode !== "username" ? `<label for="opt-count" class="range-label">Anzahl <span class="muted" id="count-val">${batchCount}</span></label><input id="opt-count" type="range" min="1" max="50" step="1" value="${batchCount}">` : ""}
        <label class="switch-line"><input type="checkbox" role="switch" id="clipboard-autoclear-toggle" ${clipboardAutoClearEnabled() ? "checked" : ""}> Zwischenablage nach 30 Sekunden automatisch leeren</label>
      </div>

      ${presetsPanelHtml()}
      ${historyPanelHtml()}
    </div>`;

  wirePresetsPanel();
  wireHistoryPanel();

  // Adresse: #/?modus=… (WZ-04).
  wireTablist(
    panel.querySelector('[role="tablist"]'),
    (tab, { source } = {}) => {
      mode = tab.dataset.mode;
      clearActivePreset();
      const targetId = tab.id;
      renderGenerator();
      if (source !== "hash") document.getElementById(targetId)?.focus();
    },
    { hash: { param: "modus" } }
  );

  document.getElementById("clipboard-autoclear-toggle").addEventListener("change", (ev) => setClipboardAutoClear(ev.target.checked));

  if (mode === "random") {
    document.getElementById("opt-length").addEventListener("input", (ev) => {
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
    regenerate();
  } else if (mode === "passphrase") {
    document.getElementById("opt-words").addEventListener("input", (ev) => {
      passphrase.words = Number(ev.target.value);
      document.getElementById("words-val").textContent = passphrase.words;
      regenerate();
    });
    document.getElementById("opt-wordlist").addEventListener("change", (ev) => {
      passphrase.wordlist = ev.target.value;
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
    regenerate();
  } else if (mode === "template") {
    document.getElementById("opt-pattern").addEventListener("input", (ev) => {
      template.pattern = ev.target.value;
      regenerate();
    });
    regenerate();
  } else if (mode === "pronounceable") {
    document.getElementById("opt-syllables").addEventListener("input", (ev) => {
      pronounceable.syllables = Number(ev.target.value);
      document.getElementById("syllables-val").textContent = pronounceable.syllables;
      regenerate();
    });
    document.getElementById("opt-appenddigits").addEventListener("change", (ev) => {
      pronounceable.appendDigits = ev.target.checked;
      regenerate();
    });
    regenerate();
  } else if (mode === "username") {
    document.getElementById("opt-vorname").addEventListener("input", (ev) => {
      usernameInput.vorname = ev.target.value;
      regenerate();
    });
    document.getElementById("opt-nachname").addEventListener("input", (ev) => {
      usernameInput.nachname = ev.target.value;
      regenerate();
    });
    regenerate();
  }

  if (mode !== "username") {
    document.getElementById("opt-count").addEventListener("input", (ev) => {
      batchCount = Number(ev.target.value);
      document.getElementById("count-val").textContent = batchCount;
      regenerate();
    });
    document.getElementById("regen-btn").addEventListener("click", regenerate);
    document.getElementById("regen-all-btn").addEventListener("click", regenerate);
    document.getElementById("copy-btn").addEventListener("click", () => copyToClipboard(document.getElementById("copy-btn"), currentValue));
    document.getElementById("copy-all-btn").addEventListener("click", () => copyToClipboard(document.getElementById("copy-all-btn"), currentBatch.map((r) => r.value).join("\n")));
    document.getElementById("qr-btn").addEventListener("click", () => showQrModal(currentValue));
  }
}

// Leertaste = neu erzeugen, Eingabetaste = kopieren — nur im Generator-Werkzeug, nur außerhalb
// von Eingabefeldern (sonst könnte man in der Schablone/den Namensfeldern kein Leerzeichen mehr
// tippen), und nicht während ein Dialog offen ist (dort haben Enter/Escape eigene Bedeutung).
document.addEventListener("keydown", (ev) => {
  if (tool !== "generator" || mode === "username") return;
  if (activeDialog || document.querySelector(".overlay")) return;
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (ev.key === " ") {
    ev.preventDefault();
    regenerate();
  } else if (ev.key === "Enter") {
    ev.preventDefault();
    document.getElementById("copy-btn")?.click();
  }
});

// --- Router ---
function renderTool() {
  view.innerHTML = `<div class="view-header"><div><h1 data-view-title="${TOOL_LABELS[tool]}">Passwörter</h1><p>Erzeugen, prüfen und sicher übergeben — erzeugt wird im Browser, nichts davon wird gespeichert.</p></div></div>${toolTabsHtml()}<div role="tabpanel" id="tool-panel" aria-labelledby="tool-tab-${tool}"></div>`;
  // Adresse: #/?werkzeug=… (WZ-04); aus der Adresse (Laden, Zurück) kein Fokus auf den Reiter.
  wireTablist(
    view.querySelector('[role="tablist"]'),
    (tab, { source } = {}) => {
      tool = tab.dataset.tool;
      const targetId = tab.id;
      renderTool();
      if (source !== "hash") document.getElementById(targetId)?.focus();
    },
    { hash: { param: "werkzeug" } }
  );
  if (tool === "generator") renderGenerator();
  else if (tool === "checker") renderChecker();
  else if (tool === "secret") renderSecret();
  else if (tool === "handout") renderHandout();
}
function render() {
  renderTool();
}

async function loadWordlist(name, url) {
  try {
    const res = await fetch(url);
    wordlists[name] = await res.json();
  } catch (e) {
    // Betroffener Modus bleibt leer nutzbar — nur Passphrase mit genau dieser Liste liefert
    // dann nichts, alle anderen Modi brauchen keine Wortliste.
  }
}
async function loadCommonPasswords() {
  try {
    const res = await fetch("/wordlist-common-passwords.json");
    commonPasswordsList = await res.json();
  } catch (e) {
    // Prüfer erkennt dann nur noch Wörterbuch-/Muster-Treffer, keine exakten Top-10k-Treffer.
  }
}

// Lokalen Verlauf an das angemeldete Konto binden, bevor er angezeigt wird (Audit E8).
async function bindHistoryOwner() {
  try {
    const res = await fetch("/api/me");
    if (!res.ok) return;
    const me = await res.json();
    PassHistory.bindOwner(localStorage, me.uid);
  } catch {
    // Ohne Antwort bleibt der Verlauf, wie er ist.
  }
}

async function init() {
  await bindHistoryOwner();
  render();
  await Promise.all([
    loadWordlist("en-long", "/wordlist.json"),
    loadWordlist("en-short", "/wordlist-en-short.json"),
    loadWordlist("de", "/wordlist-de.json"),
    loadCommonPasswords(),
  ]);
  if (typeof checkerDict !== "undefined") checkerDict = null; // Wortlisten sind jetzt vollständig — beim nächsten Tippen neu aufbauen.
  if (tool === "generator" && mode === "passphrase") regenerate();
  if (tool === "checker") renderCheckerResult();
}

init();

// Unbekannte Adresse („#/gibtsnicht", altes Lesezeichen): Hinweis und Rückfall auf die Startansicht (RA-01)
// statt stumm die Startansicht unter der falschen Adresse. „#/?…" (Reiter in der Adresse) und Sprungmarken
// wie „#main" sind keine Ansichten.
function checkUnknownHash() {
  if (/^#\/[^?]/.test(location.hash) && window.stackShell && window.stackShell.unknownRoute) window.stackShell.unknownRoute({ home: "#/" });
}
window.addEventListener("hashchange", checkUnknownHash);
setTimeout(checkUnknownHash, 0);
