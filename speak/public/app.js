const view = document.getElementById("view");

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

let azureVoices = [];
let azureAvailable = false;
let azureDefaultVoiceId = null;
let azureDefaultVoiceLabel = "";
let elevenlabsVoices = [];
let elevenlabsAvailable = false;
let elevenlabsDefaultVoiceId = null;
let elevenlabsDefaultVoiceLabel = "";
let piperVoices = [];
let engine = "azure"; // falls back to whichever cloud engine is actually configured, else piper
let library = [];
let lastGenerated = null; // { text, engine, voice, speed, volume, bitDepth } — for "save to library"

// Shown immediately, before any of the 4 startup fetches below resolve — previously the page just
// stayed blank (<main id="view"></main> from index.html, untouched) until all of them finished,
// which reads as a hang rather than a load on a slow connection.
// Matches index.html's static initial markup exactly (same heading/intro, same skeleton shape) so
// replacing it here — which happens within milliseconds, as soon as this script runs — causes no
// visible layout shift. The static copy in index.html is what's actually on screen before this
// script has even finished parsing; this one is what covers every load after that (including a
// user-triggered retry).
function renderLoadingSkeleton() {
  view.innerHTML = `
    <div class="speak-card">
      <h1>Telefonansagen</h1>
      <p class="muted">Text eingeben, Ansage erzeugen. Zielformat ist fest auf <strong>WAV · Mono · 8&nbsp;kHz · 16-bit PCM</strong> eingestellt (per ffmpeg erzwungen, per ffprobe verifiziert) — passend für gängige TK-Anlagen.</p>
      <div class="loading-state" role="status" aria-busy="true">
        <span class="sr-only">Lädt verfügbare Stimmen...</span>
        <div class="skeleton-line" style="width:35%"></div>
        <div class="skeleton-block"></div>
      </div>
    </div>`;
}

function renderLoadError(err) {
  console.error("speak: initial load failed", err);
  view.innerHTML = `
    <div class="speak-card">
      <h1>Telefonansagen</h1>
      <p class="field-error" role="alert">Laden fehlgeschlagen. ${escapeHtml(err && err.message ? err.message : "Unbekannter Fehler.")}</p>
      <button type="button" class="btn btn-primary" id="retry-load-btn">Erneut versuchen</button>
    </div>`;
  document.getElementById("retry-load-btn").addEventListener("click", loadAll);
}

async function loadAll() {
  renderLoadingSkeleton();
  let azRes, elRes, piperRes, libRes;
  try {
    [azRes, elRes, piperRes, libRes] = await Promise.all([
      fetch("/api/azure-voices").then((r) => r.json()),
      fetch("/api/elevenlabs-voices").then((r) => r.json()),
      fetch("/api/piper-voices").then((r) => r.json()),
      fetch("/api/library").then((r) => r.json()),
    ]);
  } catch (err) {
    renderLoadError(err);
    return;
  }
  azureAvailable = azRes.available;
  azureVoices = azRes.voices || [];
  azureDefaultVoiceId = azRes.defaultVoiceId;
  azureDefaultVoiceLabel = azRes.defaultVoiceLabel || "";
  elevenlabsAvailable = elRes.available;
  elevenlabsVoices = elRes.voices || [];
  elevenlabsDefaultVoiceId = elRes.defaultVoiceId;
  elevenlabsDefaultVoiceLabel = elRes.defaultVoiceLabel || "";
  piperVoices = piperRes.voices || [];
  library = libRes.items || [];
  if (!azureAvailable) engine = elevenlabsAvailable ? "elevenlabs" : "piper";
  render();
}

async function reloadLibrary() {
  const res = await fetch("/api/library");
  library = (await res.json()).items;
  renderLibrary();
}

function engineLabel(e) {
  if (e === "piper") return "Piper (offline)";
  if (e === "azure") return "Azure";
  return "ElevenLabs";
}

function renderLibrary() {
  const el = document.getElementById("library-list");
  if (!el) return;
  el.innerHTML =
    library.length === 0
      ? `<p class="muted">Noch keine gespeicherten Ansagen.</p>`
      : library
          .map(
            (item) => `
      <div class="library-item">
        <div class="library-item-info">
          <div class="library-item-name">${escapeHtml(item.name)}</div>
          <div class="muted">${escapeHtml(item.text.slice(0, 80))}${item.text.length > 80 ? "…" : ""}</div>
          <div class="muted lib-meta">${escapeHtml(engineLabel(item.engine))} · ${item.bitDepth === "8" ? "8-bit" : "16-bit"}</div>
        </div>
        <div class="library-item-actions">
          <a class="btn btn-ghost" href="/api/library/${item.id}/download">Herunterladen</a>
          <button type="button" class="btn btn-ghost lib-delete" data-id="${item.id}" style="color:var(--danger);">Löschen</button>
        </div>
      </div>`
          )
          .join("");
  el.querySelectorAll(".lib-delete").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!confirm("Diese gespeicherte Ansage wirklich löschen?")) return;
      await fetch(`/api/library/${btn.dataset.id}`, { method: "DELETE" });
      reloadLibrary();
    });
  });
}

function cloudVoiceOptionsHtml(voices, defaultId, defaultLabel) {
  if (voices.length === 0) {
    return `<option value="${escapeHtml(defaultId || "")}">${escapeHtml(defaultLabel || "Standardstimme")}</option>`;
  }
  return voices
    .map((v) => {
      const label = v.id === defaultId ? `${v.name} (Standard)` : v.name;
      return `<option value="${escapeHtml(v.id)}" ${v.id === defaultId ? "selected" : ""}>${escapeHtml(label)}</option>`;
    })
    .join("");
}

function voiceOptionsHtml() {
  if (engine === "azure") return cloudVoiceOptionsHtml(azureVoices, azureDefaultVoiceId, azureDefaultVoiceLabel);
  if (engine === "elevenlabs") return cloudVoiceOptionsHtml(elevenlabsVoices, elevenlabsDefaultVoiceId, elevenlabsDefaultVoiceLabel);
  return piperVoices.map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.label)}</option>`).join("");
}

function engineHintHtml() {
  if (engine === "azure") {
    return `<p class="muted eleven-hint">Kostenpflichtig ab dem Freikontingent, für Telefonansagen ausgelegt — sehr natürliche deutsche Stimmen.</p>`;
  }
  if (engine === "elevenlabs") {
    return `<p class="muted eleven-hint">Kostenpflichtig (verbraucht ElevenLabs-Zeichen-Guthaben). Hinweis: manche Stimmen sind auf diesem Plan nur eingeschränkt per API nutzbar.</p>`;
  }
  if (!azureAvailable && !elevenlabsAvailable) {
    return `<p class="muted eleven-hint">Keine Cloud-Engine konfiguriert (kein API-Key hinterlegt) — es läuft nur die lokale Piper-Stimme, kostenlos und ohne Internetzugriff.</p>`;
  }
  return `<p class="muted eleven-hint">Läuft komplett lokal auf dem Server, keine Kosten, klingt synthetischer als Azure/ElevenLabs.</p>`;
}

function render() {
  view.innerHTML = `
    <div class="speak-card">
      <h1>Telefonansagen</h1>
      <p class="muted">Text eingeben, Ansage erzeugen. Zielformat ist fest auf <strong>WAV · Mono · 8&nbsp;kHz · 16-bit PCM</strong> eingestellt (per ffmpeg erzwungen, per ffprobe verifiziert) — passend für gängige TK-Anlagen.</p>

      <div class="tabs" role="tablist" aria-label="Sprach-Engine">
        ${
          azureAvailable
            ? `<button type="button" role="tab" id="tab-azure" aria-selected="${engine === "azure"}" aria-controls="engine-panel" class="tab-btn ${engine === "azure" ? "active" : ""}" data-engine="azure">Azure</button>`
            : ""
        }
        ${
          elevenlabsAvailable
            ? `<button type="button" role="tab" id="tab-elevenlabs" aria-selected="${engine === "elevenlabs"}" aria-controls="engine-panel" class="tab-btn ${engine === "elevenlabs" ? "active" : ""}" data-engine="elevenlabs">ElevenLabs</button>`
            : ""
        }
        <button type="button" role="tab" id="tab-piper" aria-selected="${engine === "piper"}" aria-controls="engine-panel" class="tab-btn ${engine === "piper" ? "active" : ""}" data-engine="piper">Piper (offline)</button>
      </div>
      <div role="tabpanel" id="engine-panel" aria-labelledby="tab-${engine}">
      ${engineHintHtml()}

      <details class="tips-box">
        <summary>Tipps für sprechfertigen Text</summary>
        <ul>
          <li>Zahlen und Uhrzeiten ausschreiben: "8:00" → "acht Uhr", "Mo–Fr" → "Montag bis Freitag"</li>
          <li>Sinnblöcke mit Punkt statt Komma trennen, für natürlichere Pausen</li>
          <li>E-Mail-Adressen vorlesbar schreiben: "info at firma punkt d-e"</li>
          <li>Keine Bindestriche oder GROSSBUCHSTABEN zur Betonung — die Stimme interpretiert normale Satzzeichen besser</li>
        </ul>
      </details>

      <form id="speak-form">
        <label for="sp-text">Ansagetext</label>
        <textarea id="sp-text" rows="5" maxlength="2000" placeholder="Text für die Ansage..." required></textarea>

        <label for="sp-voice">Stimme</label>
        <select id="sp-voice">${voiceOptionsHtml()}</select>

        ${
          engine === "piper"
            ? `<label for="sp-speed">Geschwindigkeit <span class="muted" id="speed-val">1.0×</span></label>
               <input id="sp-speed" type="range" min="0.5" max="2" step="0.1" value="1">`
            : ""
        }

        <label for="sp-volume">Lautstärke <span class="muted" id="volume-val">1.0×</span></label>
        <input id="sp-volume" type="range" min="0.2" max="3" step="0.1" value="1">

        <label class="checkbox-row-single"><input type="checkbox" id="sp-8bit"> 8-bit statt 16-bit (nur für ältere TK-Anlagen)</label>

        <button type="submit" class="btn btn-primary" id="sp-submit">Erzeugen</button>
      </form>
      <div id="speak-result"></div>
      </div>

      <h2 class="library-heading">Bibliothek</h2>
      <p class="muted">Gespeicherte Ansagen — für alle sichtbar, die diese App nutzen.</p>
      <div id="library-list"></div>
    </div>
  `;

  wireTablist(view.querySelector('[role="tablist"]'), (tab) => {
    engine = tab.dataset.engine;
    const targetId = tab.id;
    render();
    document.getElementById(targetId)?.focus();
  });

  const speedInput = document.getElementById("sp-speed");
  if (speedInput) {
    speedInput.addEventListener("input", (ev) => {
      document.getElementById("speed-val").textContent = Number(ev.target.value).toFixed(1) + "×";
    });
  }
  document.getElementById("sp-volume").addEventListener("input", (ev) => {
    document.getElementById("volume-val").textContent = Number(ev.target.value).toFixed(1) + "×";
  });

  document.getElementById("speak-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const text = document.getElementById("sp-text").value.trim();
    const voiceId = document.getElementById("sp-voice").value;
    const speed = speedInput ? speedInput.value : "1";
    const volume = document.getElementById("sp-volume").value;
    const bitDepth = document.getElementById("sp-8bit").checked ? "8" : "16";
    const resultEl = document.getElementById("speak-result");
    const submitBtn = document.getElementById("sp-submit");
    submitBtn.disabled = true;
    resultEl.innerHTML = `<p class="muted">Erzeuge Sprachausgabe...</p>`;
    try {
      const res = await fetch("/api/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, engine, voice: voiceId, speed, volume, bitDepth }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Fehler (${res.status})`);
      }
      lastGenerated = { text, engine, voice: voiceId, speed, volume, bitDepth };
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      resultEl.innerHTML = `
        <p class="format-badge"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;margin-right:0.3rem"><polyline points="20 6 9 17 4 12"></polyline></svg>WAV · Mono · 8&nbsp;kHz · ${bitDepth}-bit PCM (verifiziert)</p>
        <audio controls src="${url}" style="width:100%; margin-top:var(--space-2);"></audio>
        <div style="display:flex; gap:var(--space-2); margin-top:var(--space-3); flex-wrap:wrap;">
          <a class="btn btn-ghost" id="dl-link">Herunterladen</a>
          <button type="button" class="btn btn-ghost" id="save-lib-btn">In Bibliothek speichern</button>
        </div>
        <div id="save-lib-form"></div>
      `;
      const a = document.getElementById("dl-link");
      a.href = url;
      a.download = "ansage.wav";

      document.getElementById("save-lib-btn").addEventListener("click", () => {
        const formEl = document.getElementById("save-lib-form");
        formEl.innerHTML = `
          <label for="lib-name">Name für die Bibliothek</label>
          <input id="lib-name" type="text" placeholder="z.B. Warteschleife Support" maxlength="100">
          <button type="button" class="btn btn-primary" id="lib-save-confirm" style="margin-top:var(--space-2);">Speichern</button>
        `;
        document.getElementById("lib-save-confirm").addEventListener("click", async () => {
          const name = document.getElementById("lib-name").value.trim();
          if (!name) return;
          const btn = document.getElementById("lib-save-confirm");
          btn.disabled = true;
          try {
            await fetch("/api/library", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name, ...lastGenerated }),
            });
            formEl.innerHTML = `<p class="muted">Gespeichert.</p>`;
            reloadLibrary();
          } catch (err) {
            formEl.innerHTML = `<p class="field-error">Speichern fehlgeschlagen.</p>`;
          }
        });
      });
    } catch (err) {
      resultEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    } finally {
      submitBtn.disabled = false;
    }
  });

  renderLibrary();
}

loadAll();
