const view = document.getElementById("view");

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

function extractPlaceholdersClient(body) {
  const found = new Set();
  const re = /\{([^{}]+)\}/g;
  let m;
  while ((m = re.exec(body || ""))) found.add(m[1].trim());
  return Array.from(found);
}
function fillTemplateClient(body, values) {
  return String(body || "").replace(/\{([^{}]+)\}/g, (match, key) => {
    const v = values ? values[key.trim()] : undefined;
    return v === undefined || v === null || v === "" ? match : String(v);
  });
}

// Nummer vor dem Namen (Kundenstamm-Anbindung, siehe docs/module/customers.md). Kunden ohne
// Nummer (noch nicht im Kundenstamm übernommen) zeigen nur den Namen.
function customerOptionLabel(c) {
  return (c.number ? `${c.number} · ` : "") + c.name;
}
// Auswahlfelder/Filter blenden Kunden im Papierkorb aus — der Server liefert /api/customers ohne
// ?includeInactive=1 ohnehin schon gefiltert; dieser Client-Filter ist nur ein zweites Netz (z. B.
// falls `customers` mal aus einer includeInactive-Antwort befüllt wird).
function activeCustomers() {
  return customers.filter((c) => c.active !== 0);
}

// --- globaler Zustand ---
let azureVoices = [], azureAvailable = false, azureDefaultVoiceId = null, azureDefaultVoiceLabel = "";
let elevenlabsVoices = [], elevenlabsAvailable = false, elevenlabsDefaultVoiceId = null, elevenlabsDefaultVoiceLabel = "";
let elevenlabsModels = [], elevenlabsModel = "multilingual", elevenlabsDegraded = false;
let elevenlabsQuota = null; // { available, tier?, characterCount?, characterLimit?, reason? } — /api/elevenlabs-quota
let piperVoices = [];
let engine = "azure"; // falls back to whichever cloud engine is actually configured, else piper
let presets = [], presetsById = {};
let currentPreset = "generic";
let templates = [], templateCategories = [];
let customers = [];
let libraryTags = [];
let pricing = null;
let library = [];
let holidayStates = [];

let section = "erzeugen"; // erzeugen | vorlagen | feiertage | bibliothek
let selectedTemplateId = "";
let templatePlaceholderValues = {};
let currentText = "";
let lastGenerated = null; // { text, engine, voice, speed, volume, bitDepth, preset } — für "In Bibliothek speichern"
let libFilters = { customerId: "", tag: "", q: "" };
let holidayForm = { state: "", year: new Date().getFullYear(), templateId: "", customerId: "", engine: "azure", preset: "generic", placeholders: {} };
let bibSearchDebounce = null;

function renderLoadingSkeleton() {
  view.innerHTML = `
    <div class="view-header"><div><h1>Ansagen-Studio</h1><p>Vorlagen, TK-Anlagen-Presets, Kunden-Bibliothek und Feiertagsansagen — komplette Ansagen-Sets in wenigen Minuten.</p></div></div>
    <div class="card">
      <div class="loading-state" role="status" aria-busy="true">
        <span class="sr-only">Lädt...</span>
        <div class="skeleton-line" style="width:35%"></div>
        <div class="skeleton-block"></div>
      </div>
    </div>`;
}

function renderLoadError(err) {
  console.error("speak: initial load failed", err);
  view.innerHTML = `
    <div class="view-header"><div><h1>Ansagen-Studio</h1></div></div>
    <div class="card">
      <p class="field-error" role="alert">Laden fehlgeschlagen. ${escapeHtml(err && err.message ? err.message : "Unbekannter Fehler.")}</p>
      <button type="button" class="btn btn-primary" id="retry-load-btn">Erneut versuchen</button>
    </div>`;
  document.getElementById("retry-load-btn").addEventListener("click", loadAll);
}

function buildLibraryUrl() {
  const params = new URLSearchParams();
  if (libFilters.customerId) params.set("customerId", libFilters.customerId);
  if (libFilters.tag) params.set("tag", libFilters.tag);
  if (libFilters.q) params.set("q", libFilters.q);
  const qs = params.toString();
  return "/api/library" + (qs ? "?" + qs : "");
}

async function loadAll() {
  renderLoadingSkeleton();
  let azRes, elRes, quotaRes, piperRes, libRes, presetsRes, templatesRes, customersRes, tagsRes, pricingRes, statesRes;
  try {
    [azRes, elRes, quotaRes, piperRes, libRes, presetsRes, templatesRes, customersRes, tagsRes, pricingRes, statesRes] = await Promise.all([
      fetch("/api/azure-voices").then((r) => r.json()),
      fetch("/api/elevenlabs-voices").then((r) => r.json()),
      fetch("/api/elevenlabs-quota").then((r) => r.json()),
      fetch("/api/piper-voices").then((r) => r.json()),
      fetch("/api/library").then((r) => r.json()),
      fetch("/api/presets").then((r) => r.json()),
      fetch("/api/templates").then((r) => r.json()),
      fetch("/api/customers").then((r) => r.json()),
      fetch("/api/library/tags").then((r) => r.json()),
      fetch("/api/pricing").then((r) => r.json()),
      fetch("/api/holiday-states").then((r) => r.json()),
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
  elevenlabsModels = elRes.models || [];
  elevenlabsModel = elRes.defaultModelKey || "multilingual";
  elevenlabsDegraded = !!elRes.degraded;
  elevenlabsQuota = quotaRes || null;
  piperVoices = piperRes.voices || [];
  library = libRes.items || [];
  presets = presetsRes.items || [];
  presetsById = Object.fromEntries(presets.map((p) => [p.id, p]));
  templates = templatesRes.items || [];
  templateCategories = templatesRes.categories || [];
  customers = customersRes.items || [];
  libraryTags = tagsRes.items || [];
  pricing = pricingRes;
  holidayStates = statesRes.items || [];
  if (!azureAvailable) engine = elevenlabsAvailable ? "elevenlabs" : "piper";
  holidayForm.engine = engine;
  applyDeepLinkFromHash();
  render();
}

// Deep-Link aus dem zentralen Kundenstamm-Cockpit: #/bibliothek?customer=<centralId> springt direkt
// in die Bibliothek, gefiltert auf diesen Kunden (siehe GET /api/internal/customers/:id/summary).
// Verbindliche Konvention (Z5): der Parameter ist die zentrale Kunden-ID, nicht speaks eigene
// lokale ID — beide sind zufällig gleich geformt (uuid), deshalb hier immer über den bereits
// geladenen Kunden-Cache auflösen statt den Wert direkt zu übernehmen.
function resolveCustomerId(raw) {
  if (!raw) return raw;
  const match = customers.find((c) => c.centralId === raw);
  return match ? match.id : raw;
}
function applyDeepLinkFromHash() {
  const m = /^#\/(\w+)(?:\?(.*))?$/.exec(location.hash || "");
  const hashSection = m ? m[1] : null;
  const hashCustomer = new URLSearchParams((m && m[2]) || "").get("customer");
  // Vertrag 2.5: die Shell hängt ?customer= an die Wurzel-URL (vor dem #), nicht an den Hash —
  // ohne location.search zu lesen, geht der Kundenkontext beim Klick aus der Shell verloren
  // (dieselbe Lücke wie B3 in emergency/go).
  const searchCustomer = new URLSearchParams(location.search || "").get("customer");
  const customerParam = hashCustomer || searchCustomer;
  if (hashSection === "bibliothek" || (!hashSection && customerParam)) {
    section = "bibliothek";
    if (customerParam) libFilters.customerId = resolveCustomerId(customerParam);
  }
  // Wurzel-Query in die Hash-Form spiegeln, sonst geht der Kontext bei Neuladen/Lesezeichen
  // wieder verloren.
  if (searchCustomer && !hashCustomer) {
    history.replaceState(null, "", `${location.pathname}#/bibliothek?customer=${encodeURIComponent(searchCustomer)}`);
  }
}

async function reloadLibrary() {
  const res = await fetch(buildLibraryUrl());
  library = (await res.json()).items;
  renderLibraryList();
}
async function reloadCustomers() {
  customers = (await (await fetch("/api/customers")).json()).items;
}
async function reloadTags() {
  libraryTags = (await (await fetch("/api/library/tags")).json()).items;
}
async function reloadTemplates() {
  const data = await (await fetch("/api/templates")).json();
  templates = data.items;
  templateCategories = data.categories;
}

function engineLabel(e) {
  if (e === "piper") return "Piper (offline)";
  if (e === "azure") return "Azure";
  return "ElevenLabs";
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

function voiceOptionsHtmlFor(eng) {
  if (eng === "azure") return cloudVoiceOptionsHtml(azureVoices, azureDefaultVoiceId, azureDefaultVoiceLabel);
  if (eng === "elevenlabs") return cloudVoiceOptionsHtml(elevenlabsVoices, elevenlabsDefaultVoiceId, elevenlabsDefaultVoiceLabel);
  return piperVoices.map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.label)}</option>`).join("");
}
function voiceOptionsHtml() {
  return voiceOptionsHtmlFor(engine);
}

// Textual (never colour-only) quota line under the ElevenLabs tab. The account's API key is
// scoped down to voices/text-to-speech and doesn't have the "user_read" permission /v1/user/
// subscription needs, so this usually can't show a live number — but it says so explicitly
// instead of just omitting the line, with the fix (which permission to add) spelled out.
function elevenlabsQuotaHtml() {
  if (!elevenlabsQuota) return "";
  if (elevenlabsQuota.available && Number.isFinite(elevenlabsQuota.characterCount) && Number.isFinite(elevenlabsQuota.characterLimit)) {
    const used = elevenlabsQuota.characterCount.toLocaleString("de-DE");
    const limit = elevenlabsQuota.characterLimit.toLocaleString("de-DE");
    const tier = elevenlabsQuota.tier ? ` · Tarif: ${escapeHtml(elevenlabsQuota.tier)}` : "";
    return `<p class="muted eleven-hint">ElevenLabs-Kontingent: ${used} von ${limit} Zeichen genutzt${tier}</p>`;
  }
  if (elevenlabsQuota.reason === "permission") {
    return `<p class="muted eleven-hint">ElevenLabs-Kontingent: nicht abrufbar — der API-Key hat keine „user_read"-Berechtigung (in den ElevenLabs-Kontoeinstellungen ergänzen, um die Anzeige zu aktivieren).</p>`;
  }
  if (!elevenlabsQuota.available) {
    return `<p class="muted eleven-hint">ElevenLabs-Kontingent: aktuell nicht abrufbar.</p>`;
  }
  return "";
}

function engineHintHtml() {
  if (engine === "azure") {
    return `<p class="muted eleven-hint">Kostenpflichtig ab dem Freikontingent, für Telefonansagen ausgelegt — sehr natürliche deutsche Stimmen.</p>`;
  }
  if (engine === "elevenlabs") {
    return `
      <p class="muted eleven-hint">Kostenpflichtig (verbraucht ElevenLabs-Zeichen-Guthaben). Es werden nur Standard-Stimmen angeboten, die auf jedem ElevenLabs-Plan per API nutzbar sind.</p>
      ${elevenlabsDegraded ? `<p class="muted eleven-hint">Stimmenliste von ElevenLabs gerade nicht abrufbar — es wird eine bekannte, funktionierende Auswahl angezeigt.</p>` : ""}
      ${elevenlabsQuotaHtml()}
    `;
  }
  if (!azureAvailable && !elevenlabsAvailable) {
    return `<p class="muted eleven-hint">Keine Cloud-Engine konfiguriert (kein API-Key hinterlegt) — es läuft nur die lokale Piper-Stimme, kostenlos und ohne Internetzugriff.</p>`;
  }
  return `<p class="muted eleven-hint">Läuft komplett lokal auf dem Server, keine Kosten, klingt synthetischer als Azure/ElevenLabs.</p>`;
}

function presetOptionsHtmlFor(selected) {
  return presets.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === selected ? "selected" : ""}>${escapeHtml(p.label)}</option>`).join("");
}

function costLabelFor(eng, chars) {
  const e = (pricing && pricing.engines[eng]) || { currency: null, perThousandChars: 0 };
  if (!e.currency) return "kostenlos";
  const cost = (chars / 1000) * e.perThousandChars;
  if (cost <= 0) return "kostenlos";
  if (cost < 0.01) return "< $0,01";
  return `≈ $${cost.toFixed(2).replace(".", ",")}`;
}

function updateCostEstimate() {
  const el = document.getElementById("cost-estimate");
  if (!el) return;
  el.textContent = `${currentText.length} von 2000 Zeichen · ${costLabelFor(engine, currentText.length)}`;
}

// ============================== Seiten-Tabs ==============================

function render() {
  view.innerHTML = `
    <div class="view-header"><div><h1>Ansagen-Studio</h1><p>Vorlagen, TK-Anlagen-Presets, Kunden-Bibliothek und Feiertagsansagen — komplette Ansagen-Sets für jede Firma in wenigen Minuten. Das Zielformat richtet sich nach der gewählten Telefonanlage, wird per ffmpeg erzwungen und per ffprobe verifiziert.</p></div></div>
    <div class="card">
      <div class="tabs" role="tablist" aria-label="Bereich" id="page-tabs">
        <button type="button" role="tab" id="ptab-erzeugen" aria-selected="${section === "erzeugen"}" aria-controls="section-view" class="tab-btn ${section === "erzeugen" ? "active" : ""}" data-section="erzeugen">Erzeugen</button>
        <button type="button" role="tab" id="ptab-vorlagen" aria-selected="${section === "vorlagen"}" aria-controls="section-view" class="tab-btn ${section === "vorlagen" ? "active" : ""}" data-section="vorlagen">Vorlagen</button>
        <button type="button" role="tab" id="ptab-feiertage" aria-selected="${section === "feiertage"}" aria-controls="section-view" class="tab-btn ${section === "feiertage" ? "active" : ""}" data-section="feiertage">Feiertage</button>
        <button type="button" role="tab" id="ptab-bibliothek" aria-selected="${section === "bibliothek"}" aria-controls="section-view" class="tab-btn ${section === "bibliothek" ? "active" : ""}" data-section="bibliothek">Bibliothek</button>
      </div>
      <div role="tabpanel" id="section-view" aria-labelledby="ptab-${section}"></div>
    </div>
  `;

  wireTablist(view.querySelector("#page-tabs"), (tab) => {
    section = tab.dataset.section;
    const targetId = tab.id;
    render();
    document.getElementById(targetId)?.focus();
  });

  const panel = document.getElementById("section-view");
  if (section === "erzeugen") renderErzeugen(panel);
  else if (section === "vorlagen") renderVorlagenSection(panel);
  else if (section === "feiertage") renderFeiertageSection(panel);
  else renderBibliothekSection(panel);
}

function rerenderErzeugen() {
  const panel = document.getElementById("section-view");
  if (panel) renderErzeugen(panel);
}

// ============================== Erzeugen ==============================

function templateOptionsHtml() {
  let html = `<option value="">Keine Vorlage — freier Text</option>`;
  let lastCat = null;
  for (const t of templates) {
    if (t.category !== lastCat) {
      if (lastCat !== null) html += "</optgroup>";
      html += `<optgroup label="${escapeHtml(t.category)}">`;
      lastCat = t.category;
    }
    html += `<option value="${escapeHtml(t.id)}" ${t.id === selectedTemplateId ? "selected" : ""}>${escapeHtml(t.name)}${t.builtin ? "" : " (eigene)"}</option>`;
  }
  if (lastCat !== null) html += "</optgroup>";
  return html;
}

function placeholderFormHtml() {
  const tpl = templates.find((t) => t.id === selectedTemplateId);
  if (!tpl) return "";
  const placeholders = extractPlaceholdersClient(tpl.body);
  if (placeholders.length === 0) return `<p class="muted">Diese Vorlage hat keine Platzhalter.</p>`;
  return `
    <div class="placeholder-grid">
      ${placeholders
        .map(
          (p) => `
        <div>
          <label for="ph-${escapeHtml(p)}">${escapeHtml(p)}</label>
          <input type="text" id="ph-${escapeHtml(p)}" data-placeholder="${escapeHtml(p)}" value="${escapeHtml(templatePlaceholderValues[p] || "")}">
        </div>`
        )
        .join("")}
    </div>`;
}

function renderErzeugen(panel) {
  const preset = presetsById[currentPreset] || presetsById.generic;
  panel.innerHTML = `
    <div class="tpl-picker">
      <label for="tpl-select">Vorlage</label>
      <select id="tpl-select">${templateOptionsHtml()}</select>
    </div>
    <div id="placeholder-form">${placeholderFormHtml()}</div>

    <div class="tabs" role="tablist" aria-label="Sprach-Engine" id="engine-tabs">
      ${azureAvailable ? `<button type="button" role="tab" id="tab-azure" aria-selected="${engine === "azure"}" aria-controls="engine-panel" class="tab-btn ${engine === "azure" ? "active" : ""}" data-engine="azure">Azure</button>` : ""}
      ${elevenlabsAvailable ? `<button type="button" role="tab" id="tab-elevenlabs" aria-selected="${engine === "elevenlabs"}" aria-controls="engine-panel" class="tab-btn ${engine === "elevenlabs" ? "active" : ""}" data-engine="elevenlabs">ElevenLabs</button>` : ""}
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
      <textarea id="sp-text" rows="5" maxlength="2000" placeholder="Text für die Ansage..." required>${escapeHtml(currentText)}</textarea>
      <p class="muted cost-estimate" id="cost-estimate"></p>

      <label for="sp-voice">Stimme</label>
      <select id="sp-voice">${voiceOptionsHtml()}</select>

      ${
        engine === "elevenlabs" && elevenlabsModels.length
          ? `<label for="sp-model">Modell</label>
             <select id="sp-model">${elevenlabsModels.map((m) => `<option value="${escapeHtml(m.key)}" ${m.key === elevenlabsModel ? "selected" : ""}>${escapeHtml(m.label)}</option>`).join("")}</select>`
          : ""
      }

      <label for="sp-preset">Telefonanlage</label>
      <select id="sp-preset">${presetOptionsHtmlFor(currentPreset)}</select>
      <p class="muted preset-hint">${escapeHtml(preset.hint)}</p>

      ${
        engine === "piper"
          ? `<label for="sp-speed">Geschwindigkeit <span class="muted" id="speed-val">1.0×</span></label>
             <input id="sp-speed" type="range" min="0.5" max="2" step="0.1" value="1">`
          : ""
      }

      <label for="sp-volume">Lautstärke <span class="muted" id="volume-val">1.0×</span></label>
      <input id="sp-volume" type="range" min="0.2" max="3" step="0.1" value="1">

      ${preset.allowBitToggle ? `<label class="checkbox-row-single"><input type="checkbox" id="sp-8bit"> 8-bit statt 16-bit (nur für ältere TK-Anlagen)</label>` : ""}

      <button type="submit" class="btn btn-primary" id="sp-submit">Erzeugen</button>
    </form>
    <div id="speak-result"></div>
    </div>
  `;

  wireTablist(panel.querySelector("#engine-tabs"), (tab) => {
    engine = tab.dataset.engine;
    const targetId = tab.id;
    rerenderErzeugen();
    document.getElementById(targetId)?.focus();
  });

  document.getElementById("tpl-select").addEventListener("change", (ev) => {
    selectedTemplateId = ev.target.value;
    templatePlaceholderValues = {};
    const tpl = templates.find((t) => t.id === selectedTemplateId);
    currentText = tpl ? tpl.body : "";
    rerenderErzeugen();
  });
  panel.querySelectorAll("#placeholder-form [data-placeholder]").forEach((input) => {
    input.addEventListener("input", (ev) => {
      templatePlaceholderValues[ev.target.dataset.placeholder] = ev.target.value;
      const tpl = templates.find((t) => t.id === selectedTemplateId);
      currentText = fillTemplateClient(tpl.body, templatePlaceholderValues);
      const ta = document.getElementById("sp-text");
      ta.value = currentText;
      updateCostEstimate();
    });
  });
  document.getElementById("sp-preset").addEventListener("change", (ev) => {
    currentPreset = ev.target.value;
    rerenderErzeugen();
  });
  document.getElementById("sp-text").addEventListener("input", (ev) => {
    currentText = ev.target.value;
    updateCostEstimate();
  });
  updateCostEstimate();

  const speedInput = document.getElementById("sp-speed");
  if (speedInput) {
    speedInput.addEventListener("input", (ev) => {
      document.getElementById("speed-val").textContent = Number(ev.target.value).toFixed(1) + "×";
    });
  }
  document.getElementById("sp-volume").addEventListener("input", (ev) => {
    document.getElementById("volume-val").textContent = Number(ev.target.value).toFixed(1) + "×";
  });
  const modelSelect = document.getElementById("sp-model");
  if (modelSelect) {
    modelSelect.addEventListener("change", (ev) => {
      elevenlabsModel = ev.target.value;
    });
  }

  document.getElementById("speak-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const text = document.getElementById("sp-text").value.trim();
    const voiceId = document.getElementById("sp-voice").value;
    const speed = speedInput ? speedInput.value : "1";
    const volume = document.getElementById("sp-volume").value;
    const presetId = document.getElementById("sp-preset").value;
    const bitDepthBox = document.getElementById("sp-8bit");
    const bitDepth = bitDepthBox && bitDepthBox.checked ? "8" : "16";
    const model = engine === "elevenlabs" ? (document.getElementById("sp-model")?.value || elevenlabsModel) : undefined;
    const tplName = templates.find((t) => t.id === selectedTemplateId)?.name;
    const resultEl = document.getElementById("speak-result");
    const submitBtn = document.getElementById("sp-submit");
    submitBtn.disabled = true;
    resultEl.innerHTML = `<p class="muted">Erzeuge Sprachausgabe...</p>`;
    try {
      const res = await fetch("/api/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, engine, voice: voiceId, speed, volume, bitDepth, preset: presetId, name: tplName, model }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Fehler (${res.status})`);
      }
      lastGenerated = { text, engine, voice: voiceId, speed, volume, bitDepth, preset: presetId, model };
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const presetInfo = presetsById[presetId] || presetsById.generic;
      resultEl.innerHTML = `
        <p class="format-badge"><span class="badge badge-ok"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>${escapeHtml(presetInfo.label)} · Format verifiziert</span></p>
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
          <input id="lib-name" type="text" placeholder="z.B. Warteschleife Support" maxlength="100" value="${escapeHtml(tplName || "")}">
          <label for="lib-customer">Kunde (optional)</label>
          <select id="lib-customer">
            <option value="">Kein Kunde</option>
            ${activeCustomers().map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(customerOptionLabel(c))}</option>`).join("")}
          </select>
          <label for="lib-tags">Tags (Komma-getrennt, optional)</label>
          <input id="lib-tags" type="text" placeholder="z.B. support, warteschleife">
          <button type="button" class="btn btn-primary" id="lib-save-confirm" style="margin-top:var(--space-2);">Speichern</button>
        `;
        document.getElementById("lib-save-confirm").addEventListener("click", async () => {
          const name = document.getElementById("lib-name").value.trim();
          if (!name) return;
          const customerId = document.getElementById("lib-customer").value;
          const tags = document
            .getElementById("lib-tags")
            .value.split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          const btn = document.getElementById("lib-save-confirm");
          btn.disabled = true;
          try {
            const saveRes = await fetch("/api/library", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name, customerId: customerId || undefined, tags, ...lastGenerated }),
            });
            if (!saveRes.ok) {
              const err = await saveRes.json().catch(() => ({}));
              throw new Error(err.error || "Speichern fehlgeschlagen");
            }
            formEl.innerHTML = `<p class="muted">Gespeichert.</p>`;
            await reloadTags();
          } catch (err) {
            formEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
          }
        });
      });
    } catch (err) {
      resultEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    } finally {
      submitBtn.disabled = false;
    }
  });
}

// ============================== Vorlagen ==============================

function renderVorlagenSection(panel) {
  const grouped = {};
  for (const t of templates) (grouped[t.category] = grouped[t.category] || []).push(t);

  panel.innerHTML = `
    <p class="muted">Mitgelieferte deutsche Standardtexte je Kategorie, plus eigene Vorlagen. Platzhalter im Format <code>{Firma}</code> werden beim Erzeugen automatisch als Formularfeld angeboten.</p>
    ${templateCategories
      .map(
        (cat) => `
      <div class="tpl-category">
        <h3>${escapeHtml(cat)}</h3>
        ${
          (grouped[cat] || []).length === 0
            ? `<p class="muted">Keine Vorlagen.</p>`
            : (grouped[cat] || [])
                .map(
                  (t) => `
          <div class="tpl-item">
            <div class="tpl-item-info">
              <div class="tpl-item-name">${escapeHtml(t.name)}${t.builtin ? ` <span class="muted">(mitgeliefert)</span>` : ""}</div>
              <div class="muted tpl-item-body">${escapeHtml(t.body)}</div>
            </div>
            ${t.builtin ? "" : `<button type="button" class="btn btn-ghost tpl-delete" data-id="${t.id}" style="color:var(--danger);">Löschen</button>`}
          </div>`
                )
                .join("")
        }
      </div>`
      )
      .join("")}

    <h2 class="library-heading">Eigene Vorlage anlegen</h2>
    <form id="tpl-form">
      <label for="tpl-category">Kategorie</label>
      <select id="tpl-category">${templateCategories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}</select>
      <label for="tpl-name">Name</label>
      <input id="tpl-name" type="text" maxlength="100" required>
      <label for="tpl-body">Text (Platzhalter als {Name} schreiben)</label>
      <textarea id="tpl-body" rows="4" required></textarea>
      <button type="submit" class="btn btn-primary" id="tpl-submit">Vorlage speichern</button>
    </form>
    <div id="tpl-form-result"></div>
  `;

  panel.querySelectorAll(".tpl-delete").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm("Diese Vorlage wirklich löschen?")) return;
      await fetch(`/api/templates/${btn.dataset.id}`, { method: "DELETE" });
      await reloadTemplates();
      renderVorlagenSection(panel);
    });
  });

  document.getElementById("tpl-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const category = document.getElementById("tpl-category").value;
    const name = document.getElementById("tpl-name").value.trim();
    const body = document.getElementById("tpl-body").value.trim();
    const resultEl = document.getElementById("tpl-form-result");
    const btn = document.getElementById("tpl-submit");
    btn.disabled = true;
    try {
      const res = await fetch("/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, name, body }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Speichern fehlgeschlagen");
      }
      await reloadTemplates();
      renderVorlagenSection(panel);
    } catch (err) {
      resultEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      btn.disabled = false;
    }
  });
}

// ============================== Feiertage ==============================

async function updateHolidayPreview() {
  const el = document.getElementById("holiday-preview");
  if (!el) return;
  if (!holidayForm.state) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<p class="muted">Lade Feiertage...</p>`;
  try {
    const res = await fetch(`/api/holidays?state=${encodeURIComponent(holidayForm.state)}&year=${encodeURIComponent(holidayForm.year)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Feiertage konnten nicht geladen werden");
    el.innerHTML = `<p class="muted">${data.items.length} Feiertage: ${data.items.map((h) => escapeHtml(h.name)).join(", ")}</p>`;
  } catch (err) {
    el.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
  }
}

function renderFeiertageSection(panel) {
  const tplList = templates.filter((t) => t.category === "Feiertag");
  if (!holidayForm.templateId && tplList[0]) holidayForm.templateId = tplList[0].id;
  const tpl = templates.find((t) => t.id === holidayForm.templateId);
  const extraPlaceholders = tpl ? extractPlaceholdersClient(tpl.body).filter((p) => p !== "Feiertag" && p !== "Datum") : [];

  if (tplList.length === 0) {
    panel.innerHTML = `<p class="muted">Keine Vorlage der Kategorie „Feiertag" vorhanden. Unter „Vorlagen" eine anlegen.</p>`;
    return;
  }

  panel.innerHTML = `
    <p class="muted">Bundesland und Jahr wählen — die Feiertage werden lokal berechnet, ohne externe API. Für jeden Feiertag entsteht eine Ansage aus der gewählten Vorlage, direkt in der Bibliothek gespeichert.</p>
    <form id="holiday-form">
      <label for="hol-state">Bundesland</label>
      <select id="hol-state">
        <option value="">Bitte wählen…</option>
        ${holidayStates.map((s) => `<option value="${escapeHtml(s.id)}" ${s.id === holidayForm.state ? "selected" : ""}>${escapeHtml(s.name)}</option>`).join("")}
      </select>
      <div id="holiday-preview"></div>

      <label for="hol-year">Jahr</label>
      <input id="hol-year" type="number" min="2020" max="2100" value="${holidayForm.year}">

      <label for="hol-template">Vorlage</label>
      <select id="hol-template">${tplList.map((t) => `<option value="${escapeHtml(t.id)}" ${t.id === holidayForm.templateId ? "selected" : ""}>${escapeHtml(t.name)}</option>`).join("")}</select>

      ${
        extraPlaceholders.length
          ? `<div class="placeholder-grid">
        ${extraPlaceholders
          .map(
            (p) => `
          <div>
            <label for="hph-${escapeHtml(p)}">${escapeHtml(p)}</label>
            <input type="text" id="hph-${escapeHtml(p)}" data-placeholder="${escapeHtml(p)}" value="${escapeHtml(holidayForm.placeholders[p] || "")}">
          </div>`
          )
          .join("")}
      </div>`
          : ""
      }

      <label for="hol-customer">Kunde (optional)</label>
      <select id="hol-customer">
        <option value="">Kein Kunde</option>
        ${activeCustomers().map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === holidayForm.customerId ? "selected" : ""}>${escapeHtml(customerOptionLabel(c))}</option>`).join("")}
      </select>

      <label for="hol-engine">Sprach-Engine</label>
      <select id="hol-engine">
        ${azureAvailable ? `<option value="azure" ${holidayForm.engine === "azure" ? "selected" : ""}>Azure</option>` : ""}
        ${elevenlabsAvailable ? `<option value="elevenlabs" ${holidayForm.engine === "elevenlabs" ? "selected" : ""}>ElevenLabs</option>` : ""}
        <option value="piper" ${holidayForm.engine === "piper" ? "selected" : ""}>Piper (offline)</option>
      </select>

      <label for="hol-voice">Stimme</label>
      <select id="hol-voice">${voiceOptionsHtmlFor(holidayForm.engine)}</select>

      <label for="hol-preset">Telefonanlage</label>
      <select id="hol-preset">${presetOptionsHtmlFor(holidayForm.preset)}</select>

      <button type="submit" class="btn btn-primary" id="hol-submit">Set erzeugen</button>
    </form>
    <div id="holiday-result"></div>
  `;

  document.getElementById("hol-state").addEventListener("change", (ev) => {
    holidayForm.state = ev.target.value;
    updateHolidayPreview();
  });
  document.getElementById("hol-year").addEventListener("change", (ev) => {
    holidayForm.year = Number(ev.target.value) || holidayForm.year;
    updateHolidayPreview();
  });
  document.getElementById("hol-template").addEventListener("change", (ev) => {
    holidayForm.templateId = ev.target.value;
    renderFeiertageSection(panel);
  });
  document.getElementById("hol-customer").addEventListener("change", (ev) => {
    holidayForm.customerId = ev.target.value;
  });
  document.getElementById("hol-engine").addEventListener("change", (ev) => {
    holidayForm.engine = ev.target.value;
    renderFeiertageSection(panel);
  });
  document.getElementById("hol-preset").addEventListener("change", (ev) => {
    holidayForm.preset = ev.target.value;
  });
  panel.querySelectorAll("[data-placeholder]").forEach((input) => {
    input.addEventListener("input", (ev) => {
      holidayForm.placeholders[ev.target.dataset.placeholder] = ev.target.value;
    });
  });

  document.getElementById("holiday-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const resultEl = document.getElementById("holiday-result");
    const btn = document.getElementById("hol-submit");
    if (!holidayForm.state) {
      resultEl.innerHTML = `<p class="field-error">Bitte ein Bundesland wählen.</p>`;
      return;
    }
    const voice = document.getElementById("hol-voice").value;
    btn.disabled = true;
    resultEl.innerHTML = `<p class="muted">Erzeuge Feiertagsset — das kann je nach Anzahl der Feiertage etwas dauern...</p>`;
    try {
      const res = await fetch("/api/holiday-sets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          state: holidayForm.state,
          year: holidayForm.year,
          templateId: holidayForm.templateId,
          placeholders: holidayForm.placeholders,
          customerId: holidayForm.customerId || undefined,
          engine: holidayForm.engine,
          voice,
          speed: 1,
          volume: 1,
          preset: holidayForm.preset,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
      resultEl.innerHTML = `
        <p class="format-badge"><span class="badge badge-ok">${data.items.length} Ansage${data.items.length === 1 ? "" : "n"} erzeugt und in der Bibliothek gespeichert</span></p>
        <div class="holiday-items">
          ${data.items.map((it) => `<div class="library-item"><div class="library-item-info"><div class="library-item-name">${escapeHtml(it.name)}</div></div></div>`).join("")}
        </div>`;
      await reloadTags();
    } catch (err) {
      resultEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    } finally {
      btn.disabled = false;
    }
  });

  updateHolidayPreview();
}

// ============================== Bibliothek ==============================

function customerFilterOptionsHtml() {
  let html = `<option value="">Alle Kunden</option><option value="none" ${libFilters.customerId === "none" ? "selected" : ""}>Ohne Kunde</option>`;
  html += activeCustomers()
    .map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === libFilters.customerId ? "selected" : ""}>${escapeHtml(customerOptionLabel(c))} (${c.itemCount})</option>`)
    .join("");
  return html;
}

// Deep-Link zurück in den zentralen Kundenstamm (nur, wenn window.stack die Basis-URLs kennt und
// der Kunde dort bereits eine centralId hat — bei brandneuen, noch nicht abgeglichenen lokalen
// Kunden ist das nicht der Fall).
function customerCockpitUrl(centralId) {
  if (!centralId || !window.stack) return "";
  return `${window.stack.url("customers")}#/kunden/${encodeURIComponent(centralId)}`;
}

// "Im Kundenstamm öffnen": nur wenn ein einzelner Kunde gefiltert ist und dieser bereits eine
// centralId hat.
function selectedCustomerCockpitLinkHtml() {
  if (!libFilters.customerId || libFilters.customerId === "none") return "";
  const c = customers.find((x) => x.id === libFilters.customerId);
  const url = c && customerCockpitUrl(c.centralId);
  if (!url) return "";
  return `<a class="btn btn-ghost" href="${escapeHtml(url)}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a>`;
}

// "Inaktive anzeigen": Kunden im Papierkorb (active = 0) tauchen nirgends sonst mehr auf (siehe
// activeCustomers/VISIBLE_CUSTOMER_SQL) — dieser Bereich lädt sie gezielt nach, beschriftet sie
// klar als "im Papierkorb" und verlinkt zum Kundenstamm, wo das Wiederherstellen passiert.
async function toggleTrashedCustomers() {
  const el = document.getElementById("lib-trashed-list");
  if (!el) return;
  if (el.dataset.open === "1") {
    el.dataset.open = "0";
    el.innerHTML = "";
    return;
  }
  el.dataset.open = "1";
  el.innerHTML = `<p class="muted">Lade...</p>`;
  let items = [];
  try {
    const res = await fetch("/api/customers?includeInactive=1");
    const data = await res.json();
    items = (data.items || []).filter((c) => c.active === 0);
  } catch {
    el.innerHTML = `<p class="field-error">Papierkorb konnte nicht geladen werden.</p>`;
    return;
  }
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Papierkorb ist leer.</p>`;
    return;
  }
  el.innerHTML = items
    .map((c) => {
      const url = customerCockpitUrl(c.centralId);
      const link = url ? ` · <a href="${escapeHtml(url)}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a>` : "";
      return `<p class="muted">${escapeHtml(customerOptionLabel(c))} — im Papierkorb${link}</p>`;
    })
    .join("");
}

function renderBibliothekSection(panel) {
  panel.innerHTML = `
    <div class="lib-filters">
      <div>
        <label for="lib-filter-customer">Kunde</label>
        <select id="lib-filter-customer">${customerFilterOptionsHtml()}</select>
      </div>
      <div>
        <label for="lib-filter-tag">Tag</label>
        <select id="lib-filter-tag">
          <option value="">Alle Tags</option>
          ${libraryTags.map((t) => `<option value="${escapeHtml(t)}" ${t === libFilters.tag ? "selected" : ""}>${escapeHtml(t)}</option>`).join("")}
        </select>
      </div>
      <div class="lib-filter-search">
        <label for="lib-filter-q">Suche</label>
        <input id="lib-filter-q" type="search" placeholder="Name oder Text durchsuchen…" value="${escapeHtml(libFilters.q)}">
      </div>
    </div>

    <div class="lib-actions">
      <button type="button" class="btn btn-ghost" id="lib-new-customer-btn">+ Neuer Kunde</button>
      <button type="button" class="btn btn-ghost" id="lib-trashed-toggle">Inaktive anzeigen</button>
      ${libFilters.customerId && libFilters.customerId !== "none" ? `<a class="btn btn-ghost" href="/api/customers/${libFilters.customerId}/zip">Alle als ZIP herunterladen</a>` : ""}
      ${selectedCustomerCockpitLinkHtml()}
    </div>
    <div id="lib-new-customer-form"></div>
    <div id="lib-trashed-list" data-open="0"></div>

    <div id="library-list"><p class="muted">Lade...</p></div>
  `;

  document.getElementById("lib-filter-customer").addEventListener("change", (ev) => {
    libFilters.customerId = ev.target.value;
    renderBibliothekSection(panel); // ZIP-Aktion hängt von der Kundenauswahl ab, komplett neu rendern
  });
  document.getElementById("lib-filter-tag").addEventListener("change", async (ev) => {
    libFilters.tag = ev.target.value;
    await reloadLibrary();
  });
  document.getElementById("lib-filter-q").addEventListener("input", (ev) => {
    libFilters.q = ev.target.value;
    clearTimeout(bibSearchDebounce);
    bibSearchDebounce = setTimeout(reloadLibrary, 300);
  });
  document.getElementById("lib-trashed-toggle").addEventListener("click", toggleTrashedCustomers);
  document.getElementById("lib-new-customer-btn").addEventListener("click", () => {
    const el = document.getElementById("lib-new-customer-form");
    el.innerHTML = `
      <label for="new-cust-name">Name des Kunden</label>
      <input id="new-cust-name" type="text" maxlength="100">
      <p class="muted">Adresse und Ansprechpartner pflegst du im Kundenstamm.</p>
      <button type="button" class="btn btn-primary" id="new-cust-confirm" style="margin-top:var(--space-2);">Anlegen</button>`;
    document.getElementById("new-cust-confirm").addEventListener("click", async () => {
      const name = document.getElementById("new-cust-name").value.trim();
      if (!name) return;
      try {
        const res = await fetch("/api/customers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Anlegen fehlgeschlagen");
        await reloadCustomers();
        renderBibliothekSection(panel);
      } catch (err) {
        el.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
      }
    });
  });

  reloadLibrary();
}

function renderLibraryList() {
  const el = document.getElementById("library-list");
  if (!el) return;
  if (library.length === 0) {
    el.innerHTML = `<p class="muted">Keine gespeicherten Ansagen für diese Auswahl.</p>`;
    return;
  }
  el.innerHTML = library
    .map(
      (item) => `
    <div class="library-item" data-id="${item.id}">
      <div class="library-item-info">
        <div class="library-item-name">${escapeHtml(item.name)}${item.customerName ? ` <span class="muted">· ${escapeHtml(item.customerName)}</span>` : ""}</div>
        <div class="muted">${escapeHtml(item.text.slice(0, 80))}${item.text.length > 80 ? "…" : ""}</div>
        <div class="muted lib-meta">${escapeHtml(engineLabel(item.engine))} · ${escapeHtml((presetsById[item.preset] || {}).label || item.preset)}${item.versionCount > 1 ? ` · Version ${item.version} von ${item.versionCount}` : ""}</div>
        ${item.tags.length ? `<div class="lib-tags">${item.tags.map((t) => `<span class="tag-chip">${escapeHtml(t)}</span>`).join("")}</div>` : ""}
      </div>
      <div class="library-item-actions">
        ${item.versionCount > 1 ? `<button type="button" class="btn btn-ghost lib-versions" data-id="${item.id}">Versionen (${item.versionCount})</button>` : ""}
        <button type="button" class="btn btn-ghost lib-newversion" data-id="${item.id}">Neue Version</button>
        <a class="btn btn-ghost" href="/api/library/${item.id}/download">Herunterladen</a>
        <button type="button" class="btn btn-ghost lib-delete" data-id="${item.id}" style="color:var(--danger);">Löschen</button>
      </div>
      <div class="lib-versions-panel" id="versions-${item.id}"></div>
      <div class="lib-newversion-panel" id="newversion-${item.id}"></div>
    </div>`
    )
    .join("");

  el.querySelectorAll(".lib-delete").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm("Diese gespeicherte Ansage wirklich löschen?")) return;
      await fetch(`/api/library/${btn.dataset.id}`, { method: "DELETE" });
      await reloadLibrary();
      await reloadTags();
    });
  });

  el.querySelectorAll(".lib-versions").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const panelEl = document.getElementById(`versions-${btn.dataset.id}`);
      if (panelEl.dataset.open === "1") {
        panelEl.innerHTML = "";
        panelEl.dataset.open = "0";
        return;
      }
      panelEl.innerHTML = `<p class="muted">Lade...</p>`;
      const res = await fetch(`/api/library/${btn.dataset.id}/versions`);
      const data = await res.json();
      panelEl.innerHTML = (data.items || [])
        .map(
          (v) => `
        <div class="lib-version-row">
          <span>Version ${v.version} · ${new Date(v.created_at).toLocaleDateString("de-DE")}</span>
          <span class="muted">${escapeHtml(v.text.slice(0, 60))}${v.text.length > 60 ? "…" : ""}</span>
          <a class="btn btn-ghost" href="/api/library/${v.id}/download">Herunterladen</a>
        </div>`
        )
        .join("");
      panelEl.dataset.open = "1";
    });
  });

  el.querySelectorAll(".lib-newversion").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = library.find((i) => i.id === btn.dataset.id);
      const panelEl = document.getElementById(`newversion-${item.id}`);
      if (panelEl.dataset.open === "1") {
        panelEl.innerHTML = "";
        panelEl.dataset.open = "0";
        return;
      }
      panelEl.innerHTML = `
        <label for="nv-text-${item.id}">Neuer Text</label>
        <textarea id="nv-text-${item.id}" rows="4">${escapeHtml(item.text)}</textarea>
        <button type="button" class="btn btn-primary" id="nv-confirm-${item.id}" style="margin-top:var(--space-2);">Neue Version erzeugen</button>
        <div id="nv-result-${item.id}"></div>`;
      panelEl.dataset.open = "1";
      document.getElementById(`nv-confirm-${item.id}`).addEventListener("click", async () => {
        const text = document.getElementById(`nv-text-${item.id}`).value.trim();
        const resultEl = document.getElementById(`nv-result-${item.id}`);
        if (!text) return;
        const nvBtn = document.getElementById(`nv-confirm-${item.id}`);
        nvBtn.disabled = true;
        resultEl.innerHTML = `<p class="muted">Erzeuge...</p>`;
        try {
          const res = await fetch(`/api/library/${item.id}/new-version`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text, engine: item.engine, voice: item.voice, speed: item.speed, volume: item.volume, preset: item.preset, bitDepth: item.bit_depth }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || "Fehlgeschlagen");
          await reloadLibrary();
        } catch (err) {
          resultEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
          nvBtn.disabled = false;
        }
      });
    });
  });
}

loadAll();
