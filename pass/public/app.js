// pass.emha.app — Generator-Werkzeug. Erzeugung bleibt vollständig im Browser (crypto.getRandomValues,
// siehe lib/generators.js): kein fetch mit dem erzeugten Wert. Der optionale Verlauf (lib/history.js)
// ist opt-in, standardmäßig aus, lokal verschlüsselt und jederzeit löschbar — siehe dortiger Kommentar.
const view = document.getElementById("view");
const dialogOverlay = document.getElementById("dialog-overlay");
const dialogContent = document.getElementById("dialog-content");

const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
const QR_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect><path d="M14 14h3v3h-3zM20 14v3M14 20h3M20 20v.01"></path></svg>';
const TRASH_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>';
const EYE_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

async function copyToClipboard(btn, text) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    const original = btn.innerHTML;
    btn.innerHTML = CHECK_ICON;
    setTimeout(() => (btn.innerHTML = original), 1200);
    scheduleClipboardClear(text);
  } catch (e) {
    btn.title = "Kopieren fehlgeschlagen";
  }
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
let clipboardClearTimer = null;
function scheduleClipboardClear(justCopied) {
  if (!clipboardAutoClearEnabled()) return;
  if (clipboardClearTimer) clearTimeout(clipboardClearTimer);
  clipboardClearTimer = setTimeout(async () => {
    try {
      // Nur leeren, wenn seither niemand etwas anderes kopiert hat — sonst würde man dem Nutzer
      // ein frisches, komplett unabhängiges Clipboard-Ergebnis wegreißen.
      const current = await navigator.clipboard.readText();
      if (current === justCopied) await navigator.clipboard.writeText("");
    } catch {
      // Kein Lesezugriff auf die Zwischenablage (Berechtigung fehlt/Tab nicht fokussiert) —
      // dann lieber nichts tun als versehentlich etwas anderes löschen.
    }
  }, 30000);
}

// --- Dialog (Fokus-Falle + Escape ueber /shared/dialog.js, Review-Befund B10 2026-09-22: vorher
// eine lokale Kopie wie in know/customers/tickets/runbooks/emergency — jetzt die gemeinsame
// Bibliothek, damit z. B. Strg+K in der Shell die Falle sauber ablösen/zurückgeben kann.) ---
function openDialog(html) {
  dialogContent.innerHTML = html;
  dialogOverlay.classList.remove("hidden");
  if (window.stackDialog) {
    window.stackDialog.trap(dialogContent, { onClose: closeDialog });
    const focusable = window.stackDialog.getFocusable(dialogContent);
    (focusable[0] || dialogContent).focus();
  } else {
    dialogContent.focus();
  }
}
function closeDialog() {
  dialogOverlay.classList.add("hidden");
  dialogContent.innerHTML = "";
  if (window.stackDialog) window.stackDialog.release();
}
let dialogMouseDownOnBackdrop = false;
dialogOverlay.addEventListener("mousedown", (ev) => (dialogMouseDownOnBackdrop = ev.target === dialogOverlay));
dialogOverlay.addEventListener("click", (ev) => {
  if (dialogMouseDownOnBackdrop && ev.target === dialogOverlay) closeDialog();
  dialogMouseDownOnBackdrop = false;
});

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
  openDialog(`
    <h2>QR-Code</h2>
    <div class="qr-wrap">${svg || '<p class="empty-state">QR-Code konnte nicht erzeugt werden.</p>'}</div>
    <p class="hint">Enthält den erzeugten Wert im Klartext — nur auf einem vertrauenswürdigen Bildschirm zeigen.</p>
    <div class="actions"><button type="button" class="btn btn-primary" id="qr-close-btn">Schließen</button></div>
  `);
  document.getElementById("qr-close-btn").addEventListener("click", closeDialog);
}

// --- Werkzeug-Umschalter (oberste Ebene) ---
const TOOL_LABELS = { generator: "Generator", checker: "Prüfer", secret: "Einmal-Link", handout: "Übergabe-Zettel" };
let tool = "generator";
function toolTabsHtml() {
  return `
    <div class="tabs" role="tablist" aria-label="Werkzeug">
      ${Object.entries(TOOL_LABELS)
        .map(
          ([id, label]) => `
        <button type="button" role="tab" id="tool-tab-${id}" aria-selected="${tool === id}" aria-controls="tool-panel"
          class="tab-btn ${tool === id ? "active" : ""}" data-tool="${id}">${label}</button>`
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
        ${custom.length ? `<ul class="custom-preset-list">${custom.map((p) => `<li>${escapeHtml(p.name)} <button type="button" class="btn-icon" data-remove-preset="${p.id}" title="Löschen">${TRASH_ICON}</button></li>`).join("")}</ul>` : ""}
      </div>
    </details>`;
}

function presetSaveDialogHtml() {
  return `
    <h2>Preset speichern</h2>
    <div class="field"><label for="preset-name">Name</label><input id="preset-name" type="text" required autofocus></div>
    <div class="field"><label for="preset-why">Begründung (ein Satz, optional)</label><input id="preset-why" type="text" placeholder="Eigenes Preset."></div>
    <p class="field-error" id="preset-save-error"></p>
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
      openDialog(presetSaveDialogHtml());
      document.getElementById("preset-save-cancel").addEventListener("click", closeDialog);
      document.getElementById("preset-save-confirm").addEventListener("click", () => {
        const name = document.getElementById("preset-name").value.trim();
        if (!name) {
          document.getElementById("preset-save-error").textContent = "Name fehlt.";
          return;
        }
        const why = document.getElementById("preset-why").value.trim() || "Eigenes Preset.";
        PassPresets.addCustomPreset({ id: `custom-${Date.now()}`, category: "Eigene", name, why, mode, options: { ...options } });
        closeDialog();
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
                  <button type="button" class="btn-icon history-reveal" data-id="${e.id}" title="Anzeigen">${EYE_ICON}</button>
                  <button type="button" class="btn-icon history-copy" data-id="${e.id}" title="Kopieren">${COPY_ICON}</button>
                  <button type="button" class="btn-icon history-remove" data-id="${e.id}" title="Löschen">${TRASH_ICON}</button>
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
  view.querySelectorAll(".history-reveal").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const row = btn.closest(".history-row");
      const valueEl = row.querySelector(".history-value");
      const revealed = valueEl.dataset.revealed === "true";
      if (revealed) {
        valueEl.textContent = "••••••••";
        valueEl.dataset.revealed = "false";
      } else {
        valueEl.textContent = (await PassHistory.decryptEntry(localStorage, btn.dataset.id)) || "(nicht verfügbar)";
        valueEl.dataset.revealed = "true";
      }
    });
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
  if (count <= 1) {
    if (singleWrap) singleWrap.classList.remove("hidden");
    if (batchWrap) batchWrap.classList.add("hidden");
    if (batchActions) batchActions.classList.add("hidden");
    const result = currentBatch[0] || { value: "", entropyBits: 0 };
    const valueEl = document.getElementById("pass-value");
    const entropyEl = document.getElementById("pass-entropy");
    const barEl = document.getElementById("pass-strength-bar");
    if (valueEl) valueEl.textContent = result.value || "—";
    if (entropyEl) {
      entropyEl.textContent = result.value ? `~${Math.round(result.entropyBits)} Bit Entropie (${PassLib.strengthLabel(result.entropyBits)})` : "Mindestens eine Option auswählen";
    }
    if (barEl) barEl.style.setProperty("--fill", `${Math.min(100, Math.round((result.entropyBits / 100) * 100))}%`);
    if (result.value) recordHistory(result.value, result.entropyBits);
  } else {
    if (singleWrap) singleWrap.classList.add("hidden");
    if (batchActions) batchActions.classList.remove("hidden");
    if (batchWrap) {
      batchWrap.classList.remove("hidden");
      batchWrap.innerHTML = currentBatch
        .map((r, i) => `<div class="batch-row"><span class="batch-value">${escapeHtml(r.value) || "—"}</span><button type="button" class="btn-icon batch-copy" data-i="${i}" title="Kopieren">${COPY_ICON}</button></div>`)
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
    .map((s, i) => `<div class="batch-row"><span class="batch-value">${escapeHtml(s.value)} <span class="muted">(${escapeHtml(s.pattern)})</span></span><button type="button" class="btn-icon username-copy" data-i="${i}" title="Kopieren">${COPY_ICON}</button></div>`)
    .join("");
  wrap.querySelectorAll(".username-copy").forEach((btn) => btn.addEventListener("click", () => copyToClipboard(btn, suggestions[Number(btn.dataset.i)].value)));
}

const MODE_LABELS = { random: "Zufällig", passphrase: "Passphrase", template: "Schablone", pronounceable: "Aussprechbar", username: "Benutzername" };

function renderGenerator() {
  const panel = document.getElementById("tool-panel");
  panel.innerHTML = `
    <div class="tabs is-pills" role="tablist" aria-label="Generator-Art">
      ${Object.entries(MODE_LABELS)
        .map(([id, label]) => `<button type="button" role="tab" id="mode-tab-${id}" aria-selected="${mode === id}" aria-controls="pass-panel" class="tab-btn ${mode === id ? "active" : ""}" data-mode="${id}">${label}</button>`)
        .join("")}
    </div>
    <div class="card">
      <h2>Passwort-Generator</h2>
      <p class="muted">Erzeugt Passwörter, Passphrasen und Benutzernamen-Vorschläge direkt im Browser — nichts wird an den Server gesendet.</p>

      <section class="tool-result">
        <div id="pass-output">
          ${
            mode !== "username"
              ? `
          <div id="pass-single">
            <div class="pass-value" id="pass-value">—</div>
            <div class="pass-strength-bar" id="pass-strength-bar" aria-hidden="true"></div>
            <div class="pass-meta muted" id="pass-entropy"></div>
            <div class="pass-actions tool-result-actions">
              <button type="button" class="btn btn-primary" id="copy-btn">Kopieren</button>
              <button type="button" class="btn btn-ghost" id="regen-btn">Neu erzeugen</button>
              <button type="button" class="btn-icon" id="qr-btn" title="Als QR-Code anzeigen">${QR_ICON}</button>
            </div>
            <p class="hint">Kürzel: Leertaste = neu erzeugen, Eingabetaste = kopieren (wenn kein Eingabefeld fokussiert ist).</p>
          </div>
          <div id="pass-batch" class="hidden"></div>
          <div class="pass-actions batch-actions tool-result-actions hidden" id="batch-actions">
            <button type="button" class="btn btn-primary" id="copy-all-btn">Alle kopieren</button>
            <button type="button" class="btn btn-ghost" id="regen-all-btn">Alle neu erzeugen</button>
          </div>`
              : ""
          }
        </div>
      </section>

      <!-- Länge und Zeichen gehören sichtbar zum Generator (Review Runde 3) — das Tabpanel der
           Generator-Art. Zugeklappt sind nur Vorlagen und Verlauf darunter. -->
      <div class="pass-options" role="tabpanel" id="pass-panel" aria-labelledby="mode-tab-${mode}">
        ${optionsHtml()}
        ${mode !== "username" ? `<label for="opt-count">Anzahl <span class="muted" id="count-val">${batchCount}</span></label><input id="opt-count" type="range" min="1" max="50" step="1" value="${batchCount}">` : ""}
        <label class="switch-line"><input type="checkbox" role="switch" id="clipboard-autoclear-toggle" ${clipboardAutoClearEnabled() ? "checked" : ""}> Zwischenablage nach 30 Sekunden automatisch leeren</label>
      </div>

      ${presetsPanelHtml()}
      ${historyPanelHtml()}
    </div>`;

  wirePresetsPanel();
  wireHistoryPanel();

  wireTablist(panel.querySelector('[role="tablist"]'), (tab) => {
    mode = tab.dataset.mode;
    clearActivePreset();
    const targetId = tab.id;
    renderGenerator();
    document.getElementById(targetId)?.focus();
  });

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
  if (!dialogOverlay.classList.contains("hidden")) return;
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
  view.innerHTML = `<div class="view-header"><div><h1>Passwörter</h1><p>Erzeugen, prüfen und sicher übergeben — erzeugt wird im Browser, nichts davon wird gespeichert.</p></div></div>${toolTabsHtml()}<div role="tabpanel" id="tool-panel" aria-labelledby="tool-tab-${tool}"></div>`;
  wireTablist(view.querySelector('[role="tablist"]'), (tab) => {
    tool = tab.dataset.tool;
    const targetId = tab.id;
    renderTool();
    document.getElementById(targetId)?.focus();
  });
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
