const view = document.getElementById("view");

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

// fetch mit lesbaren Fehlern (TX-03): Netz-, Sitzungs- und Neustartfehler werden zu einem Satz mit Ausweg.
async function fetchJson(path, opts) {
  let res;
  try {
    res = await fetch(path, opts);
  } catch (err) {
    throw new Error(friendlyFetchError(err));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  return data;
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

// --- Pausen ("[pause 1s]") + Aussprache-Wörterbuch, Client-Spiegel für die Vorschau -------------
// Dieselbe Logik wie lib/pauses.js bzw. lib/pronunciation.js auf dem Server (genau angewandt wird
// serverseitig synthetisiert, siehe synth.js) — nach demselben Muster wie extractPlaceholdersClient/
// fillTemplateClient oben schon vorher: eine kleine, reine Spiegelfunktion fürs sofortige visuelle
// Feedback beim Tippen, ohne für jeden Tastendruck einen Netzwerk-Roundtrip zu brauchen. Die
// Vorschau kennt nur das GLOBALE Wörterbuch (kein Kunde ist beim Tippen schon ausgewählt) — die
// tatsächliche Synthese wendet zusätzlich die Regeln des gewählten Kunden an, siehe
// docs/module/speak.md.
const PAUSE_RE_CLIENT = /\[\s*pause\s+(\d+(?:[.,]\d+)?)\s*(ms|s)?\s*\]/gi;
function stripPauseMarkersClient(text) {
  PAUSE_RE_CLIENT.lastIndex = 0;
  return String(text || "").replace(PAUSE_RE_CLIENT, " ").replace(/\s+/g, " ").trim();
}
function escapeRegexClient(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function applyDictionaryClient(text, entries) {
  const input = String(text || "");
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.word) : [];
  if (!input || list.length === 0) return input;
  let result = input;
  const sensitive = list.filter((e) => e.caseSensitive);
  if (sensitive.length) {
    const map = new Map(sensitive.map((e) => [e.word, e.replacement]));
    const words = sensitive.map((e) => escapeRegexClient(e.word)).sort((a, b) => b.length - a.length);
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.join("|")})(?![\\p{L}\\p{N}_])`, "gu");
    result = result.replace(re, (m) => (map.has(m) ? map.get(m) : m));
  }
  const insensitive = list.filter((e) => !e.caseSensitive);
  if (insensitive.length) {
    const map = new Map(insensitive.map((e) => [e.word.toLowerCase(), e.replacement]));
    const words = insensitive.map((e) => escapeRegexClient(e.word)).sort((a, b) => b.length - a.length);
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.join("|")})(?![\\p{L}\\p{N}_])`, "gui");
    result = result.replace(re, (m) => {
      const rep = map.get(m.toLowerCase());
      return rep === undefined ? m : rep;
    });
  }
  return result;
}
// Für die Vorschau: Pausenmarker als kleines Zeichen mit Dauer statt der rohen "[pause 1s]"-Syntax.
function pauseMarkersAsGlyphsClient(text) {
  return String(text || "").replace(PAUSE_RE_CLIENT, (m, amount, unit) => {
    const n = parseFloat(String(amount).replace(",", "."));
    const seconds = unit === "ms" ? n / 1000 : n;
    return ` ‖ Pause ${Number.isFinite(seconds) ? seconds.toString().replace(".", ",") : "?"} s ‖ `;
  });
}
function speechPreviewHtml(text) {
  const withDict = applyDictionaryClient(text, pronunciationGlobal);
  const withGlyphs = pauseMarkersAsGlyphsClient(withDict);
  if (!withGlyphs.trim()) return "";
  return `<p class="muted speech-preview"><strong>Wird gesprochen als:</strong> ${escapeHtml(withGlyphs)}</p>`;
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
let pronunciationGlobal = []; // globales Aussprache-Wörterbuch, für die Vorschau in "Erzeugen"
let musicBedsGlobal = []; // globale Musikbetten, in "Erzeugen" wählbar (Kunde steht dort noch nicht fest)
let translateAvailable = false; // ANTHROPIC_API_KEY gesetzt? (siehe /api/me)
let isAdmin = false; // Design-Runde 3: die ElevenLabs-Kontingent-Fehlermeldung nennt einen API-Key-
// Berechtigungsschritt, der nur Admins etwas angeht — für alle anderen wäre sie nur Rauschen.

let section = "erzeugen"; // erzeugen | vorlagen | feiertage | zweisprachig | bibliothek | aussprache | musik
let selectedTemplateId = "";
let templatePlaceholderValues = {};
let currentText = "";
let lastGenerated = null; // { text, engine, voice, speed, volume, bitDepth, preset, musicBedId, musicDb, ... } — für "In Bibliothek speichern"
let libFilters = { customerId: "", tag: "", q: "" };
let holidayForm = { state: "", year: new Date().getFullYear(), templateId: "", customerId: "", engine: "azure", preset: "generic", placeholders: {} };
let bibSearchDebounce = null;
let bilingualForm = { customerId: "", engineDe: "azure", engineEn: "azure", mode: "separate", translate: false, preset: "generic" };
let bilingualMusicBeds = []; // global + Betten des gewählten Kunden, neu geladen bei Kundenwechsel
let feiertageMusicBeds = []; // dito für die Feiertage-Ansicht
let ausspracheScope = { customerId: "" }; // Bereich (global/Kunde) für die Wörterbuch-Verwaltung
let musikScope = { customerId: "" }; // Bereich (global/Kunde) für die Musikbett-Verwaltung

function renderLoadingSkeleton() {
  view.innerHTML = `
    <div class="view-header"><div><h1>Ansagen</h1><p>Vorlagen, TK-Anlagen-Presets, Kunden-Bibliothek und Feiertagsansagen — komplette Ansagen-Sets in wenigen Minuten.</p></div></div>
    <div class="card">
      <div class="loading-state" role="status" aria-busy="true">
        <span class="sr-only">${stackText.LOADING}</span>
        <div class="skeleton-line" style="width:35%"></div>
        <div class="skeleton-block"></div>
      </div>
    </div>`;
}

function renderLoadError(err) {
  console.error("speak: initial load failed", err);
  view.innerHTML = `
    <div class="view-header"><div><h1>Ansagen</h1></div></div>
    <div class="card">
      <p class="field-error" role="alert">Laden fehlgeschlagen. ${escapeHtml(friendlyFetchError(err))}</p>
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
  let azRes, elRes, quotaRes, piperRes, libRes, presetsRes, templatesRes, customersRes, tagsRes, pricingRes, statesRes, pronRes, musicRes, meRes;
  try {
    [azRes, elRes, quotaRes, piperRes, libRes, presetsRes, templatesRes, customersRes, tagsRes, pricingRes, statesRes, pronRes, musicRes, meRes] =
      await Promise.all([
        fetchJson("/api/azure-voices"),
        fetchJson("/api/elevenlabs-voices"),
        fetchJson("/api/elevenlabs-quota"),
        fetchJson("/api/piper-voices"),
        fetchJson("/api/library"),
        fetchJson("/api/presets"),
        fetchJson("/api/templates"),
        fetchJson("/api/customers"),
        fetchJson("/api/library/tags"),
        fetchJson("/api/pricing"),
        fetchJson("/api/holiday-states"),
        fetchJson("/api/pronunciation"),
        fetchJson("/api/music-beds"),
        fetchJson("/api/me"),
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
  // Bundesland aus settings › Unternehmen vorbelegen (nur solange noch nichts gewählt wurde).
  if (!holidayForm.state && holidayStates.some((st) => st.id === statesRes.defaultState)) holidayForm.state = statesRes.defaultState;
  pronunciationGlobal = pronRes.global || [];
  musicBedsGlobal = musicRes.items || [];
  bilingualMusicBeds = musicBedsGlobal;
  feiertageMusicBeds = musicBedsGlobal;
  translateAvailable = !!meRes.translateAvailable;
  isAdmin = !!meRes.isAdmin;
  if (!azureAvailable) engine = elevenlabsAvailable ? "elevenlabs" : "piper";
  holidayForm.engine = engine;
  bilingualForm.engineDe = engine;
  // Englisch kann nie Piper sein (voices.js hat nur deutsche Stimmen) — Standard ist die erste
  // verfügbare Cloud-Engine, damit die Dropdown-Vorauswahl und der tatsächlich ausgewählte Wert
  // im ersten Render übereinstimmen (bilingualEngineOptionsHtml lässt Piper hier ohnehin weg).
  bilingualForm.engineEn = azureAvailable ? "azure" : elevenlabsAvailable ? "elevenlabs" : "azure";
  applyDeepLinkFromHash();
  // Der Chip meldet sich oft vor dem Laden der Kundenliste; hier wird nachgeholt, was dabei übrig blieb.
  if (!shellCustomerEvent && window.stackShell && window.stackShell.customer) shellCustomerEvent = window.stackShell.customer;
  if (shellCustomerEvent && !libFilters.customerId) applyShellCustomer(shellCustomerEvent);
  render();
}

// Deep-Link aus dem zentralen Kundenstamm-Cockpit: #/bibliothek?customer=<centralId> springt direkt
// in die Bibliothek, gefiltert auf diesen Kunden (siehe GET /api/internal/customers/:id/summary).
// Verbindliche Konvention (Z5): der Parameter ist die zentrale Kunden-ID, nicht speaks eigene
// lokale ID — beide sind zufällig gleich geformt (uuid), deshalb hier immer über den bereits
// geladenen Kunden-Cache auflösen statt den Wert direkt zu übernehmen.
const SECTIONS = ["erzeugen", "vorlagen", "feiertage", "zweisprachig", "bibliothek", "aussprache", "musik"];
function resolveCustomerId(raw) {
  if (!raw) return raw;
  const match = customers.find((c) => c.centralId === raw);
  return match ? match.id : raw;
}
function applyDeepLinkFromHash() {
  // Ganzer Pfad bis „?“: „#/zzz-unbekannt“ und „#/bibliothek/x“ sind unbekannt, nicht „kein Bereich“ (RA-01).
  const m = /^#\/([^?]*)(?:\?(.*))?$/.exec(location.hash || "");
  const hashSection = m ? m[1] : null;
  const hashCustomer = new URLSearchParams((m && m[2]) || "").get("customer");
  // Vertrag 2.5: die Shell hängt ?customer= an die Wurzel-URL (vor dem #), nicht an den Hash —
  // ohne location.search zu lesen, geht der Kundenkontext beim Klick aus der Shell verloren
  // (dieselbe Lücke wie B3 in emergency/go).
  const searchCustomer = new URLSearchParams(location.search || "").get("customer");
  const customerParam = hashCustomer || searchCustomer;
  if (hashSection && SECTIONS.includes(hashSection)) section = hashSection;
  else if (hashSection && window.stackShell) window.stackShell.unknownRoute({ home: "#/erzeugen" });
  else if (customerParam) section = "bibliothek";
  if (section === "bibliothek" && customerParam) libFilters.customerId = resolveCustomerId(customerParam);
  // Wurzel-Query in die Hash-Form spiegeln, sonst geht der Kontext bei Neuladen/Lesezeichen
  // wieder verloren.
  if (searchCustomer && !hashCustomer) {
    history.replaceState(null, "", `${location.pathname}#/bibliothek?customer=${encodeURIComponent(searchCustomer)}`);
  }
}

// Kundenfelder folgen dem Kundenchip der Kopfzeile (Design-Welle 5, WZ-07): Speichern-Formular, Feiertage, Zweisprachig und der
// Bibliotheksfilter übernehmen den Kunden sofort, ohne Neuladen. Die Kopfzeile kennt die zentrale Kunden-ID; speak arbeitet mit
// eigenen IDs (resolveCustomerId). Ein Feld, das der Mensch von Hand auf einen anderen Kunden gestellt hat, wird beim Leeren
// des Chips nicht angefasst.
let chipLocalId = "";
const CHIP_FIELDS = [
  { id: "lib-customer", get: () => "", set: () => {} },
  { id: "lib-filter-customer", get: () => libFilters.customerId, set: (v) => { libFilters.customerId = v; } },
  { id: "hol-customer", get: () => holidayForm.customerId, set: (v) => { holidayForm.customerId = v; } },
  { id: "bs-customer", get: () => bilingualForm.customerId, set: (v) => { bilingualForm.customerId = v; } },
];
function applyShellCustomer(c) {
  const prev = chipLocalId;
  const next = c && c.id ? resolveCustomerId(String(c.id)) : "";
  if (next && !customers.some((x) => x.id === next)) return; // Kunde ohne speak-Datensatz: nichts zu belegen
  chipLocalId = next;
  for (const f of CHIP_FIELDS) {
    const el = document.getElementById(f.id);
    const cur = el ? el.value : f.get();
    const value = next || (cur === prev ? "" : cur);
    if (el) {
      if (el.value === value) continue;
      el.value = value;
      // Mit change-Zuhörer (Zustand, Musikbetten, Neuaufbau) wie von Hand ausgelöst; lib-customer hat keinen.
      if (f.id !== "lib-customer") el.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      f.set(value);
    }
  }
}
let shellCustomerEvent = null;
document.addEventListener("stack:customer", (ev) => {
  shellCustomerEvent = ev.detail || null;
  if (customers.length) applyShellCustomer(shellCustomerEvent);
});

async function reloadLibrary() {
  library = (await fetchJson(buildLibraryUrl())).items;
  renderLibraryList();
}
async function reloadCustomers() {
  customers = (await fetchJson("/api/customers")).items;
}
async function reloadTags() {
  libraryTags = (await fetchJson("/api/library/tags")).items;
}
async function reloadTemplates() {
  const data = await fetchJson("/api/templates");
  templates = data.items;
  templateCategories = data.categories;
}
async function reloadPronunciationGlobal() {
  const data = await fetchJson("/api/pronunciation");
  pronunciationGlobal = data.global || [];
}
async function reloadMusicBedsGlobal() {
  const data = await fetchJson("/api/music-beds");
  musicBedsGlobal = data.items || [];
}
// Global + (falls gewählt) die Betten dieses Kunden — für Formulare mit eigenem Kundenfeld
// (Feiertage, Zweisprachig). Ohne Kunde liefert der Server ohnehin nur die globalen.
async function loadMusicBedsFor(customerId) {
  const qs = customerId ? `?customerId=${encodeURIComponent(customerId)}` : "";
  const data = await fetchJson(`/api/music-beds${qs}`);
  return data.items || [];
}

// --- Pause einfügen: gemeinsamer Baustein neben jedem Ansagetext-Feld ---------------------------
const PAUSE_LENGTH_OPTIONS = [
  { value: "0.5", label: "0,5 s" },
  { value: "1", label: "1 s" },
  { value: "1.5", label: "1,5 s" },
  { value: "2", label: "2 s" },
  { value: "3", label: "3 s" },
];
function pauseInsertHtml(prefix) {
  return `
    <div class="pause-insert-row">
      <select id="${prefix}-pause-len" aria-label="Pausenlänge">
        ${PAUSE_LENGTH_OPTIONS.map((o) => `<option value="${o.value}" ${o.value === "1" ? "selected" : ""}>${o.label}</option>`).join("")}
      </select>
      <button type="button" class="btn btn-ghost btn-sm" id="${prefix}-pause-insert">Pause einfügen</button>
    </div>`;
}
// Fügt "[pause Xs]" an der Cursorposition ein (oder ersetzt die Auswahl) und löst danach ein
// "input"-Ereignis am Textfeld aus, damit Vorschau/Kostenschätzung sofort mitziehen.
function wirePauseInsert(container, prefix, textareaId) {
  const btn = container.querySelector(`#${prefix}-pause-insert`);
  const lenSelect = container.querySelector(`#${prefix}-pause-len`);
  const textarea = container.querySelector(`#${textareaId}`);
  if (!btn || !lenSelect || !textarea) return;
  btn.addEventListener("click", () => {
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const marker = `[pause ${lenSelect.value}s]`;
    textarea.value = textarea.value.slice(0, start) + marker + textarea.value.slice(end);
    const caret = start + marker.length;
    textarea.focus();
    textarea.setSelectionRange(caret, caret);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// --- Musikbett-Auswahl: gemeinsamer Baustein für Erzeugen/Feiertage/Zweisprachig -----------------
// Ein <details class="fold"> mit Bett-Auswahl + Ducking/Vor-Nachlauf/Ein-Ausblenden — überall
// exakt gleich aufgebaut (id-Präfix unterscheidet die Felder je Formular), damit "Musikbett
// mischen" nicht dreimal leicht unterschiedlich implementiert ist.
function musicFieldsHtml(prefix, beds) {
  return `
    <details class="fold fold-music" data-fold-default="closed">
      <summary>Musikbett (optional)</summary>
      <div class="fold-body">
      <p class="muted hint">Nur eigene oder lizenzfreie Musik verwenden — Hintergrundmusik unterliegt dem Urheberrecht (GEMA).</p>
      <label for="${prefix}-music-bed">Musikbett</label>
      <select id="${prefix}-music-bed">
        <option value="">Kein Musikbett</option>
        ${beds.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}${b.customer_id ? "" : " (global)"}</option>`).join("")}
      </select>
      <div class="placeholder-grid">
        <div>
          <label for="${prefix}-music-db">Lautstärke der Musik <span class="muted" id="${prefix}-music-db-val">−18 dB</span></label>
          <input type="range" id="${prefix}-music-db" min="-40" max="0" step="1" value="-18">
        </div>
        <div>
          <label for="${prefix}-music-leadin">Vorlauf (Sekunden)</label>
          <input type="number" id="${prefix}-music-leadin" min="0" max="10" step="0.5" value="1.5">
        </div>
        <div>
          <label for="${prefix}-music-leadout">Nachlauf (Sekunden)</label>
          <input type="number" id="${prefix}-music-leadout" min="0" max="10" step="0.5" value="1.5">
        </div>
        <div>
          <label for="${prefix}-music-fade">Ein-/Ausblenden (Sekunden)</label>
          <input type="number" id="${prefix}-music-fade" min="0" max="5" step="0.5" value="1">
        </div>
      </div>
      </div>
    </details>`;
}
function wireMusicFields(container, prefix) {
  const dbInput = container.querySelector(`#${prefix}-music-db`);
  const dbVal = container.querySelector(`#${prefix}-music-db-val`);
  if (dbInput && dbVal) {
    dbInput.addEventListener("input", (ev) => {
      dbVal.textContent = `${ev.target.value} dB`;
    });
  }
}
// Werte aus den Feldern lesen -> Request-Body-Fragment (musicBedId leer -> gar kein Musikbett).
function readMusicFields(container, prefix) {
  const bedId = container.querySelector(`#${prefix}-music-bed`)?.value || "";
  if (!bedId) return { musicBedId: undefined };
  return {
    musicBedId: bedId,
    musicDb: Number(container.querySelector(`#${prefix}-music-db`)?.value ?? -18),
    musicLeadIn: Number(container.querySelector(`#${prefix}-music-leadin`)?.value ?? 1.5),
    musicLeadOut: Number(container.querySelector(`#${prefix}-music-leadout`)?.value ?? 1.5),
    musicFade: Number(container.querySelector(`#${prefix}-music-fade`)?.value ?? 1),
  };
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
  // Nur Admins können die fehlende API-Key-Berechtigung überhaupt beheben (ElevenLabs-
  // Kontoeinstellungen) — für alle anderen wäre der Hinweis nur eine unverständliche Fehlermeldung
  // im Formular (Design-Runde 3, 2026-09-28).
  if (elevenlabsQuota.reason === "permission") {
    if (!isAdmin) return "";
    return `<p class="callout callout-warn">ElevenLabs-Kontingent nicht abrufbar — der API-Key hat keine „user_read"-Berechtigung (in den ElevenLabs-Kontoeinstellungen ergänzen, um die Anzeige zu aktivieren).</p>`;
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
  // Pausenmarker zählen für die Kostenschätzung nicht mit — sie werden nie an eine kostenpflichtige
  // Engine geschickt (lib/pauses.js schneidet sie vor der Synthese heraus).
  const spokenLength = stripPauseMarkersClient(currentText).length;
  el.textContent = `${currentText.length} von 2000 Zeichen · ${costLabelFor(engine, spokenLength)}`;
}

// ============================== Seiten-Tabs ==============================

// Leeres Pflichtfeld bei Knopf-Formularen ohne <form>: Meldung direkt am Feld (Durchklick 2026-12-08:
// vorher brach der Klick still ab) — über den gemeinsamen Helfer, damit sie angesagt wird und das Feld aria-invalid trägt.
function fieldMissing(input, text) {
  stackDialog.fieldError(input.parentElement, text, input);
}

// Tab-Titel je Bereich („Erzeugen · Ansagen · Marke“): die H1 heißt auf jedem Reiter „Ansagen“.
const SECTION_TITLES = { erzeugen: "Erzeugen", vorlagen: "Vorlagen", feiertage: "Feiertage", zweisprachig: "Zweisprachig", bibliothek: "Bibliothek", aussprache: "Aussprache-Wörterbuch", musik: "Musikbett-Bibliothek" };
const PAGE_TABS = ["erzeugen", "vorlagen", "feiertage", "zweisprachig", "bibliothek"];
function render() {
  const isTab = PAGE_TABS.includes(section);
  view.innerHTML = `
    <div class="view-header">
      <div><h1 data-view-title="${escapeHtml(SECTION_TITLES[section] || "")}">Ansagen</h1><p>Vorlagen, TK-Anlagen-Presets, Kunden-Bibliothek und Feiertagsansagen — komplette Ansagen-Sets im Format der gewählten Telefonanlage.</p></div>
      <div class="view-header-actions">
        <div class="more-menu">
          <button type="button" class="btn btn-secondary" id="speak-more-btn" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="speak-more-dropdown">
            ${stackIcon("more")}
            Mehr
          </button>
          <div class="menu more-menu-list" id="speak-more-dropdown" role="menu" aria-label="Weitere Funktionen" hidden>
            <button type="button" class="menu-item" role="menuitem" data-more-section="aussprache">Aussprache-Wörterbuch</button>
            <button type="button" class="menu-item" role="menuitem" data-more-section="musik">Musikbett-Bibliothek</button>
          </div>
        </div>
      </div>
    </div>
    <div class="tabs" role="tablist" aria-label="Bereich" id="page-tabs">
      <button type="button" role="tab" id="ptab-erzeugen" aria-selected="${section === "erzeugen"}" aria-controls="section-view" class="tab-btn ${section === "erzeugen" ? "active" : ""}" data-section="erzeugen" data-hash="erzeugen">Erzeugen</button>
      <button type="button" role="tab" id="ptab-vorlagen" aria-selected="${section === "vorlagen"}" aria-controls="section-view" class="tab-btn ${section === "vorlagen" ? "active" : ""}" data-section="vorlagen" data-hash="vorlagen">Vorlagen</button>
      <button type="button" role="tab" id="ptab-feiertage" aria-selected="${section === "feiertage"}" aria-controls="section-view" class="tab-btn ${section === "feiertage" ? "active" : ""}" data-section="feiertage" data-hash="feiertage">Feiertage</button>
      <button type="button" role="tab" id="ptab-zweisprachig" aria-selected="${section === "zweisprachig"}" aria-controls="section-view" class="tab-btn ${section === "zweisprachig" ? "active" : ""}" data-section="zweisprachig" data-hash="zweisprachig">Zweisprachig</button>
      <button type="button" role="tab" id="ptab-bibliothek" aria-selected="${section === "bibliothek"}" aria-controls="section-view" class="tab-btn ${section === "bibliothek" ? "active" : ""}" data-section="bibliothek" data-hash="bibliothek">Bibliothek</button>
    </div>
    <div class="card">
      <div role="tabpanel" id="section-view" ${isTab ? `aria-labelledby="ptab-${section}"` : ""}></div>
    </div>
  `;

  // Adresse „#/<bereich>“ (WZ-04): Neuladen, Zurück und Links landen im selben Reiter; beim Laden aus der
  // Adresse (source "hash") wandert der Fokus nicht (AX-07).
  wireTablist(
    view.querySelector("#page-tabs"),
    (tab, { source } = {}) => {
      section = tab.dataset.section;
      const targetId = tab.id;
      render();
      if (source !== "hash") document.getElementById(targetId)?.focus();
    },
    {
      hash: {
        // Bereiche ohne Reiter (Aussprache, Musik) über die Adresse öffnen; alles andere ist unbekannt (RA-01).
        unknown: (key) => {
          if (SECTIONS.includes(key)) {
            if (section !== key) { section = key; render(); }
            return;
          }
          if (window.stackShell) window.stackShell.unknownRoute({ home: "#/erzeugen" });
        },
      },
    }
  );
  view.querySelectorAll("[data-more-section]").forEach((btn) => {
    btn.addEventListener("click", () => {
      section = btn.dataset.moreSection;
      history.replaceState(history.state, "", `#/${section}`);
      render();
    });
  });

  const panel = document.getElementById("section-view");
  if (section === "erzeugen") renderErzeugen(panel);
  else if (section === "vorlagen") renderVorlagenSection(panel);
  else if (section === "feiertage") renderFeiertageSection(panel);
  else if (section === "zweisprachig") renderZweisprachigSection(panel);
  else if (section === "aussprache") renderAusspracheSection(panel);
  else if (section === "musik") renderMusikSection(panel);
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
    <div class="form-grid">
      ${placeholders
        .map(
          (p) => `
        <div class="field">
          <label for="ph-${escapeHtml(p)}">${escapeHtml(p)}</label>
          <input type="text" id="ph-${escapeHtml(p)}" data-placeholder="${escapeHtml(p)}" value="${escapeHtml(templatePlaceholderValues[p] || "")}">
        </div>`
        )
        .join("")}
    </div>`;
}

// Ergebnis eines Sets (Feiertage, Zweisprachig) im Werkzeug-Muster (WZ-02): Zähler im Kopf, „Als ZIP herunterladen“ als
// Hauptaktion rechts, die erzeugten Dateien als Liste darunter.
function languageLabel(language) {
  if (language === "de+en") return "Deutsch + Englisch";
  if (language === "en") return "Englisch";
  return "Deutsch";
}
function setResultHtml(items, { zipHref, withLanguage }) {
  const n = items.length;
  const [one, many] = withLanguage ? ["Datei", "Dateien"] : ["Ansage", "Ansagen"];
  return `
    <div class="tool-result-head">
      <div class="tool-result-title"><h2>Ergebnis</h2><span class="tool-result-sub">${stackIcon("check", 12)} ${n} ${n === 1 ? one : many} erzeugt und in der Bibliothek gespeichert</span></div>
      ${zipHref ? `<div class="tool-result-actions"><a class="btn btn-primary" href="${escapeHtml(zipHref)}">Als ZIP herunterladen</a></div>` : ""}
    </div>
    <div class="tool-result-body">
      <ul class="tool-files">
        ${items
          .map(
            (it) => `<li class="tool-file"><span class="tool-file-name">${escapeHtml(it.name)}</span>${withLanguage ? `<span class="tool-file-meta">${languageLabel(it.language)}</span>` : ""}${
              it.id ? `<span class="tool-file-actions"><a class="btn-icon is-outlined is-touch" href="/api/library/${escapeHtml(it.id)}/download" aria-label="${escapeHtml(it.name)} herunterladen" title="Herunterladen">${stackIcon("download", 16)}</a></span>` : ""
            }</li>`
          )
          .join("")}
      </ul>
    </div>`;
}

// Ergebnisbereich zeigen, solange erzeugt wird: Kopf mit Überschrift, darunter der Hinweis als Status.
function showResultPending(resultEl, title, text) {
  resultEl.hidden = false;
  resultEl.innerHTML = `<div class="tool-result-head"><div class="tool-result-title"><h2>${title}</h2></div></div><div class="tool-result-body"><p class="muted" role="status">${text}</p></div>`;
}

// Feiertage/Zweisprachig behalten ihr breites Formular-Raster (kein .tool-input, das wäre eine Flex-Zeile): die zentrale
// Regel „Eingabeknopf wird zweitrangig, solange das Ergebnis eine Hauptaktion zeigt“ greift dort nicht. Darum hier von
// Hand, damit „Set erzeugen“ und „Als ZIP herunterladen“ nie gleichzeitig Hauptaktion sind.
function syncSubmitEmphasis(btn, resultEl) {
  const hasPrimary = !resultEl.hidden && !!resultEl.querySelector(".tool-result-actions > .btn-primary");
  btn.classList.toggle("btn-primary", !hasPrimary);
  btn.classList.toggle("btn-secondary", hasPrimary);
}

// „⋯“ des gemeinsamen Zeilenmenüs (shared/row-menu.js); ohne das Skript bleibt die Stelle leer.
function rowMenuButtonHtml(label) {
  return window.stackRowMenu ? window.stackRowMenu.buttonHtml(label) : "";
}

let lastObjectUrl = null;
function fmtSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1).replace(".", ",") + " KB";
  return (bytes / 1024 / 1024).toFixed(1).replace(".", ",") + " MB";
}

function renderErzeugen(panel) {
  const preset = presetsById[currentPreset] || presetsById.generic;
  // WZ-10: drei Blöcke (Text · Stimme und Ausgabe · Erweitert) in EINEM Eingabeformular, darunter das Ergebnis
  // (WZ-02: .tool-input → .tool-result). ids und Handler der Felder sind unverändert.
  panel.innerHTML = `
    <form id="speak-form" class="tool-input" data-form-layout="off">
      <fieldset class="field-group speak-block">
        <legend>Text</legend>
        <div class="form-grid">
          <div class="field">
            <label for="tpl-select">Vorlage</label>
            <select id="tpl-select">${templateOptionsHtml()}</select>
          </div>
          <div id="placeholder-form">${placeholderFormHtml()}</div>
          <div class="field">
            <label for="sp-text">Ansagetext</label>
            <textarea id="sp-text" rows="5" maxlength="2000" placeholder="Text für die Ansage …" required>${escapeHtml(currentText)}</textarea>
            ${pauseInsertHtml("sp")}
            <p class="muted cost-estimate" id="cost-estimate"></p>
            <div id="sp-preview">${speechPreviewHtml(currentText)}</div>
          </div>
          <details class="fold speak-tips">
            <summary>Tipps für sprechfertigen Text</summary>
            <div class="fold-body"><ul>
              <li>Zahlen und Uhrzeiten ausschreiben: "8:00" → "acht Uhr", "Mo–Fr" → "Montag bis Freitag"</li>
              <li>Sinnblöcke mit Punkt statt Komma trennen, für natürlichere Pausen</li>
              <li>E-Mail-Adressen vorlesbar schreiben: "info at firma punkt d-e"</li>
              <li>Keine Bindestriche oder GROSSBUCHSTABEN zur Betonung — die Stimme interpretiert normale Satzzeichen besser</li>
            </ul></div>
          </details>
        </div>
      </fieldset>

      <fieldset class="field-group speak-block">
        <legend>Stimme und Ausgabe</legend>
        <div class="form-grid">
          <div class="field" id="engine-field">
            <label for="engine-select">Anbieter</label>
            <select id="engine-select">
              ${azureAvailable ? `<option value="azure" ${engine === "azure" ? "selected" : ""}>Azure</option>` : ""}
              ${elevenlabsAvailable ? `<option value="elevenlabs" ${engine === "elevenlabs" ? "selected" : ""}>ElevenLabs</option>` : ""}
              <option value="piper" ${engine === "piper" ? "selected" : ""}>Piper (offline)</option>
            </select>
          </div>
          <div class="field">
            <label for="sp-voice">Stimme</label>
            <select id="sp-voice">${voiceOptionsHtml()}</select>
          </div>
          ${
            engine === "elevenlabs" && elevenlabsModels.length
              ? `<div class="field">
                  <label for="sp-model">Modell</label>
                  <select id="sp-model">${elevenlabsModels.map((m) => `<option value="${escapeHtml(m.key)}" ${m.key === elevenlabsModel ? "selected" : ""}>${escapeHtml(m.label)}</option>`).join("")}</select>
                </div>`
              : ""
          }
          <div class="field">
            <label for="sp-preset">Telefonanlage</label>
            <select id="sp-preset">${presetOptionsHtmlFor(currentPreset)}</select>
            <p class="muted preset-hint">${escapeHtml(preset.hint)}</p>
          </div>
          <div id="engine-panel">${engineHintHtml()}</div>
        </div>
      </fieldset>

      <details class="fold speak-advanced">
        <summary>Erweitert <span class="fold-count">Lautstärke${engine === "piper" ? ", Geschwindigkeit" : ""}${preset.allowBitToggle ? ", Bittiefe" : ""}</span></summary>
        <div class="fold-body">
          <div class="form-grid">
            ${
              engine === "piper"
                ? `<div class="field">
                    <label for="sp-speed">Geschwindigkeit <span class="muted" id="speed-val">1.0×</span></label>
                    <input id="sp-speed" type="range" min="0.5" max="2" step="0.1" value="1">
                  </div>`
                : ""
            }
            <div class="field">
              <label for="sp-volume">Lautstärke <span class="muted" id="volume-val">1.0×</span></label>
              <input id="sp-volume" type="range" min="0.2" max="3" step="0.1" value="1">
            </div>
            ${preset.allowBitToggle ? `<label class="check"><input type="checkbox" id="sp-8bit"> 8-bit statt 16-bit (nur für ältere TK-Anlagen)</label>` : ""}
          </div>
        </div>
      </details>

      ${musicFieldsHtml("sp", musicBedsGlobal)}

      <button type="submit" class="btn btn-primary" id="sp-submit">Erzeugen</button>
    </form>
    <section class="tool-result" id="speak-result" aria-live="polite" hidden></section>
  `;

  panel.querySelector("#engine-select").addEventListener("change", (ev) => {
    engine = ev.target.value;
    rerenderErzeugen();
    // Neu gezeichnet: ohne das stünde der Tastaturfokus nach dem Wechsel auf <body>.
    const select = document.getElementById("engine-select");
    if (select) select.focus();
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
      document.getElementById("sp-preview").innerHTML = speechPreviewHtml(currentText);
    });
  });
  document.getElementById("sp-preset").addEventListener("change", (ev) => {
    currentPreset = ev.target.value;
    rerenderErzeugen();
  });
  document.getElementById("sp-text").addEventListener("input", (ev) => {
    currentText = ev.target.value;
    updateCostEstimate();
    document.getElementById("sp-preview").innerHTML = speechPreviewHtml(currentText);
  });
  wirePauseInsert(panel, "sp", "sp-text");
  wireMusicFields(panel, "sp");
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
    stackDialog.clearFieldError(ev.target);
    const text = document.getElementById("sp-text").value.trim();
    const voiceId = document.getElementById("sp-voice").value;
    const speed = speedInput ? speedInput.value : "1";
    const volume = document.getElementById("sp-volume").value;
    const presetId = document.getElementById("sp-preset").value;
    const bitDepthBox = document.getElementById("sp-8bit");
    const bitDepth = bitDepthBox && bitDepthBox.checked ? "8" : "16";
    const model = engine === "elevenlabs" ? (document.getElementById("sp-model")?.value || elevenlabsModel) : undefined;
    const music = readMusicFields(panel, "sp");
    const tplName = templates.find((t) => t.id === selectedTemplateId)?.name;
    const resultEl = document.getElementById("speak-result");
    const submitBtn = document.getElementById("sp-submit");
    submitBtn.disabled = true;
    showResultPending(resultEl, "Ansage", "Erzeuge Sprachausgabe …");
    try {
      const res = await fetch("/api/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, engine, voice: voiceId, speed, volume, bitDepth, preset: presetId, name: tplName, model, ...music }),
      });
      if (!res.ok) throw friendlyFetchError.httpError(res, await res.json().catch(() => ({})));
      lastGenerated = { text, engine, voice: voiceId, speed, volume, bitDepth, preset: presetId, model, ...music };
      const blob = await res.blob();
      if (lastObjectUrl) URL.revokeObjectURL(lastObjectUrl);
      const url = URL.createObjectURL(blob);
      lastObjectUrl = url;
      const presetInfo = presetsById[presetId] || presetsById.generic;
      // WZ-02: Ergebnis im Muster — Name und Größe im Kopf, Herunterladen als Hauptaktion rechts (der Knopf „Erzeugen“ wird
      // dadurch von selbst zweitrangig), Player und Formatzusage darunter.
      resultEl.innerHTML = `
        <div class="tool-result-head">
          <div class="tool-result-title"><h2>Ansage</h2><span class="tool-result-sub">ansage.wav · ${escapeHtml(fmtSize(blob.size))}</span></div>
          <div class="tool-result-actions">
            <button type="button" class="btn btn-secondary" id="save-lib-btn">In Bibliothek speichern</button>
            <a class="btn btn-primary" id="dl-link" download="ansage.wav">Herunterladen</a>
          </div>
        </div>
        <div class="tool-result-body">
          <p class="format-badge"><span class="badge st-ok">${stackIcon("check", 12)}${escapeHtml(presetInfo.label)} · Format verifiziert</span></p>
          <audio controls src="${url}" class="tool-player"></audio>
          <div class="form-grid" id="save-lib-form"></div>
        </div>
      `;
      document.getElementById("dl-link").href = url;

      document.getElementById("save-lib-btn").addEventListener("click", () => {
        const formEl = document.getElementById("save-lib-form");
        formEl.innerHTML = `
          <div class="field">
            <label for="lib-name">Name für die Bibliothek</label>
            <input id="lib-name" type="text" placeholder="z.B. Warteschleife Support" maxlength="100" value="${escapeHtml(tplName || "")}">
          </div>
          <div class="field">
            <label for="lib-customer">Kunde (optional)</label>
            <select id="lib-customer">
              <option value="">Kein Kunde</option>
              ${activeCustomers().map((c) => `<option value="${escapeHtml(c.id)}"${c.id === chipLocalId ? " selected" : ""}>${escapeHtml(customerOptionLabel(c))}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label for="lib-tags">Tags (optional)</label>
            <input id="lib-tags" type="text" data-tag-input placeholder="z.B. support, Enter übernimmt">
          </div>
          <div class="actions"><button type="button" class="btn btn-secondary" id="lib-save-confirm">Speichern</button></div>
        `;
        document.getElementById("lib-name").focus();
        document.getElementById("lib-save-confirm").addEventListener("click", async () => {
          const nameInput = document.getElementById("lib-name");
          const name = nameInput.value.trim();
          if (!name) return fieldMissing(nameInput, "„Name für die Bibliothek“ fehlt.");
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
            if (!saveRes.ok) throw friendlyFetchError.httpError(saveRes, await saveRes.json().catch(() => ({})));
            window.stackDialog.notice("✓ Gespeichert");
            formEl.innerHTML = "";
            await reloadTags();
          } catch (err) {
            stackDialog.fieldError(formEl, friendlyFetchError(err));
          }
        });
      });
    } catch (err) {
      resultEl.hidden = true;
      resultEl.innerHTML = "";
      stackDialog.fieldError(document.getElementById("speak-form"), friendlyFetchError(err));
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
          <div class="tpl-item" ${t.builtin ? "" : 'data-row-menu=""'}>
            <div class="tpl-item-info">
              <div class="tpl-item-name">${escapeHtml(t.name)}${t.builtin ? ` <span class="muted">(mitgeliefert)</span>` : ""}</div>
              <div class="muted tpl-item-body">${escapeHtml(t.body)}</div>
            </div>
            ${t.builtin ? "" : `<div class="tpl-item-actions">${rowMenuButtonHtml(`Aktionen für ${t.name}`)}<div data-row-actions hidden><button type="button" class="btn-danger tpl-delete" data-id="${t.id}">Löschen</button></div></div>`}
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
    stackDialog.clearFieldError(ev.target);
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
      if (!res.ok) throw friendlyFetchError.httpError(res, await res.json().catch(() => ({})));
      await reloadTemplates();
      renderVorlagenSection(panel);
    } catch (err) {
      resultEl.innerHTML = "";
      stackDialog.fieldError(document.getElementById("tpl-form"), friendlyFetchError(err));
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
  el.innerHTML = `<p class="muted">Lädt Feiertage …</p>`;
  try {
    const data = await fetchJson(`/api/holidays?state=${encodeURIComponent(holidayForm.state)}&year=${encodeURIComponent(holidayForm.year)}`);
    el.innerHTML = `<p class="muted">${data.items.length} Feiertage: ${data.items.map((h) => escapeHtml(h.name)).join(", ")}</p>`;
  } catch (err) {
    el.innerHTML = `<p class="field-error">${escapeHtml(friendlyFetchError(err))}</p>`;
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

      ${musicFieldsHtml("hol", feiertageMusicBeds)}

      <button type="submit" class="btn btn-primary" id="hol-submit">Set erzeugen</button>
    </form>
    <section class="tool-result" id="holiday-result" aria-live="polite" hidden></section>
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
  document.getElementById("hol-customer").addEventListener("change", async (ev) => {
    holidayForm.customerId = ev.target.value;
    feiertageMusicBeds = await loadMusicBedsFor(holidayForm.customerId);
    renderFeiertageSection(panel);
  });
  wireMusicFields(panel, "hol");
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
    stackDialog.clearFieldError(ev.target);
    const resultEl = document.getElementById("holiday-result");
    const btn = document.getElementById("hol-submit");
    if (!holidayForm.state) {
      stackDialog.fieldError(ev.target, "Bitte ein Bundesland wählen.", "hol-state");
      return;
    }
    const voice = document.getElementById("hol-voice").value;
    const music = readMusicFields(panel, "hol");
    // Durchklick 2026-12-08: ein Klick erzeugte ohne Rückfrage ein ganzes Set (je Feiertag eine Ansage, bei
    // Azure/ElevenLabs kostenpflichtig). Erst nachfragen.
    const paid = holidayForm.engine !== "piper";
    const sure = await stackDialog.confirm(
      `Feiertagsset ${holidayForm.year} erzeugen? Es entsteht je Feiertag eine Ansage${paid ? " — bei diesem Sprachdienst kostet jede Ansage Guthaben" : ""}.`,
      { title: "Feiertagsset erzeugen", confirmLabel: "Set erzeugen" }
    );
    if (!sure) return;
    btn.disabled = true;
    showResultPending(resultEl, "Ergebnis", "Erzeuge Feiertagsset — das kann je nach Anzahl der Feiertage etwas dauern …");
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
          ...music,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw friendlyFetchError.httpError(res, data);
      resultEl.innerHTML = setResultHtml(data.items, { zipHref: data.setId ? `/api/library/sets/${data.setId}/zip` : "", withLanguage: false });
      await reloadTags();
    } catch (err) {
      resultEl.hidden = true;
      resultEl.innerHTML = "";
      stackDialog.fieldError(document.getElementById("holiday-form"), friendlyFetchError(err));
    } finally {
      btn.disabled = false;
      syncSubmitEmphasis(btn, resultEl);
    }
  });

  updateHolidayPreview();
}

// ============================== Zweisprachig ==============================
// Ein Ansagen-Set in Deutsch + Englisch in einem Rutsch: getrennte Engines/Stimmen je Sprache
// (Piper kann nur Deutsch, siehe voices.js), optional KI-Übersetzung des englischen Texts
// (nur wenn ANTHROPIC_API_KEY gesetzt ist, siehe translateAvailable/api/me), Ausgabe als zwei
// Dateien + ZIP oder als eine Datei "Deutsch, dann Englisch".

function bilingualEngineOptionsHtml(selected, { allowPiper }) {
  const opts = [];
  if (azureAvailable) opts.push(["azure", "Azure"]);
  if (elevenlabsAvailable) opts.push(["elevenlabs", "ElevenLabs"]);
  if (allowPiper) opts.push(["piper", "Piper (offline)"]);
  return opts.map(([v, label]) => `<option value="${v}" ${v === selected ? "selected" : ""}>${label}</option>`).join("");
}

function renderZweisprachigSection(panel) {
  if (!bilingualForm.customerId) bilingualForm.customerId = "";
  panel.innerHTML = `
    <p class="muted">Ein Ansagen-Set in Deutsch und Englisch in einem Rutsch erzeugen — mit eigener Stimme je Sprache.</p>
    <form id="bilingual-form">
      <label for="bs-name">Name des Sets</label>
      <input id="bs-name" type="text" maxlength="100" placeholder="z.B. Öffnungszeiten" required>

      <label for="bs-text-de">Text Deutsch</label>
      <textarea id="bs-text-de" rows="4" maxlength="2000" required></textarea>
      ${pauseInsertHtml("bs-de")}
      <div id="bs-preview-de">${speechPreviewHtml("")}</div>

      <label for="bs-engine-de">Engine (Deutsch)</label>
      <select id="bs-engine-de">${bilingualEngineOptionsHtml(bilingualForm.engineDe, { allowPiper: true })}</select>
      <label for="bs-voice-de">Stimme (Deutsch)</label>
      <select id="bs-voice-de">${voiceOptionsHtmlFor(bilingualForm.engineDe)}</select>

      ${
        translateAvailable
          ? `<label class="check"><input type="checkbox" id="bs-translate"${bilingualForm.translate ? " checked" : ""}> Automatisch ins Englische übersetzen (KI)</label>`
          : `<p class="muted hint">Automatische Übersetzung ist nicht eingerichtet (kein ANTHROPIC_API_KEY) — englischen Text bitte von Hand eingeben.</p>`
      }

      <label for="bs-text-en">Text Englisch${translateAvailable ? " (leer lassen, wenn automatisch übersetzt werden soll)" : ""}</label>
      <textarea id="bs-text-en" rows="4" maxlength="2000"></textarea>
      ${pauseInsertHtml("bs-en")}
      <div id="bs-preview-en">${speechPreviewHtml("")}</div>

      <label for="bs-engine-en">Engine (Englisch)</label>
      <select id="bs-engine-en">${bilingualEngineOptionsHtml(bilingualForm.engineEn === "piper" ? "azure" : bilingualForm.engineEn, { allowPiper: false })}</select>
      <p class="muted hint">Piper spricht nur Deutsch — für Englisch Azure oder ElevenLabs wählen.</p>
      <label for="bs-voice-en">Stimme (Englisch)</label>
      <select id="bs-voice-en">${voiceOptionsHtmlFor(bilingualForm.engineEn === "piper" ? "azure" : bilingualForm.engineEn)}</select>

      <label for="bs-customer">Kunde (optional)</label>
      <select id="bs-customer">
        <option value="">Kein Kunde</option>
        ${activeCustomers().map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === bilingualForm.customerId ? "selected" : ""}>${escapeHtml(customerOptionLabel(c))}</option>`).join("")}
      </select>

      <label for="bs-preset">Telefonanlage</label>
      <select id="bs-preset">${presetOptionsHtmlFor(bilingualForm.preset)}</select>

      <label for="bs-mode">Ausgabe</label>
      <select id="bs-mode">
        <option value="separate" ${bilingualForm.mode === "separate" ? "selected" : ""}>Getrennte Dateien je Sprache (ZIP)</option>
        <option value="combined" ${bilingualForm.mode === "combined" ? "selected" : ""}>Eine Datei — Deutsch, dann Englisch</option>
      </select>
      ${
        bilingualForm.mode === "combined"
          ? `<label for="bs-pause-between">Pause zwischen den Sprachen (Sekunden)</label>
             <input id="bs-pause-between" type="number" min="0.3" max="5" step="0.5" value="1.5">`
          : ""
      }

      ${musicFieldsHtml("bs", bilingualMusicBeds)}

      <button type="submit" class="btn btn-primary" id="bs-submit">Set erzeugen</button>
    </form>
    <section class="tool-result" id="bilingual-result" aria-live="polite" hidden></section>
  `;

  document.getElementById("bs-text-de").addEventListener("input", (ev) => {
    document.getElementById("bs-preview-de").innerHTML = speechPreviewHtml(ev.target.value);
  });
  document.getElementById("bs-text-en").addEventListener("input", (ev) => {
    document.getElementById("bs-preview-en").innerHTML = speechPreviewHtml(ev.target.value);
  });
  wirePauseInsert(panel, "bs-de", "bs-text-de");
  wirePauseInsert(panel, "bs-en", "bs-text-en");
  wireMusicFields(panel, "bs");

  document.getElementById("bs-engine-de").addEventListener("change", (ev) => {
    bilingualForm.engineDe = ev.target.value;
    document.getElementById("bs-voice-de").innerHTML = voiceOptionsHtmlFor(bilingualForm.engineDe);
  });
  document.getElementById("bs-engine-en").addEventListener("change", (ev) => {
    bilingualForm.engineEn = ev.target.value;
    document.getElementById("bs-voice-en").innerHTML = voiceOptionsHtmlFor(bilingualForm.engineEn);
  });
  const translateBox = document.getElementById("bs-translate");
  if (translateBox) {
    translateBox.addEventListener("change", (ev) => {
      bilingualForm.translate = ev.target.checked;
    });
  }
  document.getElementById("bs-customer").addEventListener("change", async (ev) => {
    bilingualForm.customerId = ev.target.value;
    bilingualMusicBeds = await loadMusicBedsFor(bilingualForm.customerId);
    renderZweisprachigSection(panel);
  });
  document.getElementById("bs-preset").addEventListener("change", (ev) => {
    bilingualForm.preset = ev.target.value;
  });
  document.getElementById("bs-mode").addEventListener("change", (ev) => {
    bilingualForm.mode = ev.target.value;
    renderZweisprachigSection(panel);
  });

  document.getElementById("bilingual-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    stackDialog.clearFieldError(ev.target);
    const resultEl = document.getElementById("bilingual-result");
    const btn = document.getElementById("bs-submit");
    const name = document.getElementById("bs-name").value.trim();
    const textDe = document.getElementById("bs-text-de").value.trim();
    const textEn = document.getElementById("bs-text-en").value.trim();
    const translate = translateBox ? translateBox.checked : false;
    if (!textEn && !translate) {
      stackDialog.fieldError(ev.target, "Englischen Text eingeben oder automatische Übersetzung aktivieren.", "bs-text-en");
      return;
    }
    const music = readMusicFields(panel, "bs");
    btn.disabled = true;
    showResultPending(resultEl, "Ergebnis", "Erzeuge Set — das kann etwas dauern (zwei Sprachen, ggf. Übersetzung) …");
    try {
      const res = await fetch("/api/bilingual-sets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          textDe,
          textEn: textEn || undefined,
          translate,
          engineDe: bilingualForm.engineDe,
          voiceDe: document.getElementById("bs-voice-de").value,
          engineEn: bilingualForm.engineEn === "piper" ? "azure" : bilingualForm.engineEn,
          voiceEn: document.getElementById("bs-voice-en").value,
          customerId: bilingualForm.customerId || undefined,
          preset: bilingualForm.preset,
          mode: bilingualForm.mode,
          pauseBetween: document.getElementById("bs-pause-between")?.value,
          speed: 1,
          volume: 1,
          ...music,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw friendlyFetchError.httpError(res, data);
      resultEl.innerHTML = setResultHtml(data.items, { zipHref: data.setId ? `/api/library/sets/${data.setId}/zip` : "", withLanguage: true });
      await reloadTags();
    } catch (err) {
      resultEl.hidden = true;
      resultEl.innerHTML = "";
      stackDialog.fieldError(document.getElementById("bilingual-form"), friendlyFetchError(err));
    } finally {
      btn.disabled = false;
      syncSubmitEmphasis(btn, resultEl);
    }
  });
}

// ============================== Aussprache-Wörterbuch ==============================
// Erreichbar über das "Mehr"-Menü im Seitenkopf (kein eigener Reiter — selten gebraucht, siehe
// docs/ui-playbook.md). Bereich global ODER genau ein Kunde, nie beides gleichzeitig editierbar.

function pronunciationRowsHtml(entries) {
  if (entries.length === 0) return `<p class="muted">Keine Einträge.</p>`;
  return `
    <div class="table-scroll">
      <table class="data-table">
        <thead><tr><th scope="col">Wort</th><th scope="col">Sprechweise</th><th scope="col">Groß-/Kleinschreibung</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>
          ${entries
            .map(
              (e) => `
            <tr data-row-menu="">
              <td>${escapeHtml(e.word)}</td>
              <td>${escapeHtml(e.replacement)}</td>
              <td>${e.caseSensitive ? "✓ beachten" : "– egal"}</td>
              <td class="row-menu-cell">${rowMenuButtonHtml(`Aktionen für ${e.word}`)}<div data-row-actions hidden><button type="button" class="btn-danger pron-delete" data-id="${e.id}">Löschen</button></div></td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function renderAusspracheSection(panel) {
  panel.innerHTML = `
    <p class="muted">Wörter, die vor jeder Sprachausgabe automatisch ersetzt werden — z. B. „emha“ → „Emm-Ha“ oder „GmbH“ → „G m b H“. Kunden-Einträge überschreiben einen gleichnamigen globalen Eintrag nur für diesen Kunden.</p>
    <label for="pron-scope">Bereich</label>
    <select id="pron-scope">
      <option value="">Global (für alle)</option>
      ${activeCustomers().map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === ausspracheScope.customerId ? "selected" : ""}>${escapeHtml(customerOptionLabel(c))}</option>`).join("")}
    </select>

    <h2 class="library-heading">Einträge</h2>
    <div id="pron-list">${stackText.loadingHtml()}</div>

    <h2 class="library-heading">Eintrag hinzufügen</h2>
    <form id="pron-form">
      <label for="pron-word">Wort (wie es im Text steht)</label>
      <input id="pron-word" type="text" maxlength="100" required>
      <label for="pron-replacement">Sprechweise</label>
      <input id="pron-replacement" type="text" maxlength="200" required placeholder="z.B. Emm-Ha">
      <label class="check"><input type="checkbox" id="pron-case"> Groß-/Kleinschreibung beachten</label>
      <button type="submit" class="btn btn-primary mt-2" id="pron-submit">Hinzufügen</button>
    </form>
    <div id="pron-form-result"></div>
  `;

  async function reloadList() {
    const listEl = document.getElementById("pron-list");
    stackText.loading(listEl);
    const qs = ausspracheScope.customerId ? `?customerId=${encodeURIComponent(ausspracheScope.customerId)}` : "";
    const data = await fetchJson(`/api/pronunciation${qs}`);
    pronunciationGlobal = data.global || [];
    const entries = ausspracheScope.customerId ? data.customer || [] : data.global || [];
    listEl.innerHTML = pronunciationRowsHtml(entries);
    listEl.querySelectorAll(".pron-delete").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!(await stackDialog.confirm(`Eintrag „${btn.closest("tr").children[0].textContent}“ löschen?`))) return;
        await fetch(`/api/pronunciation/${btn.dataset.id}`, { method: "DELETE" });
        await reloadList();
      });
    });
  }

  document.getElementById("pron-scope").addEventListener("change", (ev) => {
    ausspracheScope.customerId = ev.target.value;
    reloadList();
  });

  document.getElementById("pron-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    stackDialog.clearFieldError(ev.target);
    const word = document.getElementById("pron-word").value.trim();
    const replacement = document.getElementById("pron-replacement").value.trim();
    const caseSensitive = document.getElementById("pron-case").checked;
    const resultEl = document.getElementById("pron-form-result");
    const btn = document.getElementById("pron-submit");
    btn.disabled = true;
    try {
      const res = await fetch("/api/pronunciation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ word, replacement, caseSensitive, customerId: ausspracheScope.customerId || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw friendlyFetchError.httpError(res, data);
      document.getElementById("pron-form").reset();
      resultEl.innerHTML = "";
      await reloadList();
    } catch (err) {
      resultEl.innerHTML = "";
      stackDialog.fieldError(document.getElementById("pron-form"), friendlyFetchError(err));
    } finally {
      btn.disabled = false;
    }
  });

  reloadList();
}

// ============================== Musikbett-Bibliothek ==============================
// Ebenfalls nur über das "Mehr"-Menü erreichbar. Upload per <input type="file">, direkt gesendet
// (kein eigenes Multipart-Wrapper-Modul nötig für eine einzelne Datei).

function musicBedRowsHtml(beds) {
  if (beds.length === 0) return `<p class="muted">Keine Musikbetten.</p>`;
  return beds
    .map(
      (b) => `
    <div class="library-item" data-id="${b.id}" data-row-menu="">
      <div class="library-item-info">
        <div class="library-item-name">${escapeHtml(b.name)}</div>
        <div class="muted">${b.duration_seconds ? Math.round(b.duration_seconds) + " s" : ""}</div>
        <audio controls src="/api/music-beds/${b.id}/audio" style="width:100%; max-width:320px; margin-top:var(--space-1);"></audio>
      </div>
      <div class="library-item-actions">
        ${rowMenuButtonHtml(`Aktionen für ${b.name}`)}<div data-row-actions hidden><button type="button" class="btn-danger music-delete" data-id="${b.id}">Löschen</button></div>
      </div>
    </div>`
    )
    .join("");
}

function renderMusikSection(panel) {
  panel.innerHTML = `
    <p class="muted">Hintergrundmusik zum Mischen unter eine Ansage — global oder je Kunde.</p>
    <p class="hint">Nur eigene oder lizenzfreie Musik hochladen. Hintergrundmusik unterliegt dem Urheberrecht (GEMA) — bei Kundenprojekten unbedingt eine passende Lizenz sicherstellen.</p>
    <label for="music-scope">Bereich</label>
    <select id="music-scope">
      <option value="">Global (für alle)</option>
      ${activeCustomers().map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === musikScope.customerId ? "selected" : ""}>${escapeHtml(customerOptionLabel(c))}</option>`).join("")}
    </select>

    <h2 class="library-heading">Musikbetten</h2>
    <div id="music-list">${stackText.loadingHtml()}</div>

    <h2 class="library-heading">Musikbett hochladen</h2>
    <form id="music-upload-form">
      <label for="music-name">Name</label>
      <input id="music-name" type="text" maxlength="100" required placeholder="z.B. Klassik leise">
      <label for="music-file">Datei (MP3 oder WAV)</label>
      <input id="music-file" type="file" accept="audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav" required>
      <button type="submit" class="btn btn-primary mt-2" id="music-submit">Hochladen</button>
    </form>
    <div id="music-form-result"></div>
  `;

  async function reloadList() {
    const listEl = document.getElementById("music-list");
    stackText.loading(listEl);
    const qs = musikScope.customerId ? `?customerId=${encodeURIComponent(musikScope.customerId)}` : "";
    const data = await fetchJson(`/api/music-beds${qs}`);
    const beds = musikScope.customerId ? data.items.filter((b) => b.customer_id) : data.items;
    listEl.innerHTML = musicBedRowsHtml(beds);
    if (!musikScope.customerId) musicBedsGlobal = data.items;
    listEl.querySelectorAll(".music-delete").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!(await stackDialog.confirm("Dieses Musikbett wirklich löschen?"))) return;
        await fetch(`/api/music-beds/${btn.dataset.id}`, { method: "DELETE" });
        await reloadList();
      });
    });
  }

  document.getElementById("music-scope").addEventListener("change", (ev) => {
    musikScope.customerId = ev.target.value;
    reloadList();
  });

  document.getElementById("music-upload-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    stackDialog.clearFieldError(ev.target);
    const name = document.getElementById("music-name").value.trim();
    const fileInput = document.getElementById("music-file");
    const file = fileInput.files[0];
    const resultEl = document.getElementById("music-form-result");
    const btn = document.getElementById("music-submit");
    if (!file) return;
    const form = new FormData();
    form.append("name", name);
    if (musikScope.customerId) form.append("customerId", musikScope.customerId);
    form.append("file", file);
    btn.disabled = true;
    resultEl.innerHTML = `<p class="muted">Lädt hoch …</p>`;
    try {
      const res = await fetch("/api/music-beds", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw friendlyFetchError.httpError(res, data);
      document.getElementById("music-upload-form").reset();
      resultEl.innerHTML = "";
      await reloadList();
    } catch (err) {
      resultEl.innerHTML = "";
      stackDialog.fieldError(document.getElementById("music-upload-form"), friendlyFetchError(err));
    } finally {
      btn.disabled = false;
    }
  });

  reloadList();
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
  return `<a class="menu-item" role="menuitem" href="${escapeHtml(url)}" target="_blank" rel="noopener">Im Kundenstamm öffnen</a>`;
}

// "Inaktive anzeigen": Kunden im Papierkorb (active = 0) tauchen nirgends sonst mehr auf (siehe
// activeCustomers/VISIBLE_CUSTOMER_SQL) — dieser Bereich lädt sie gezielt nach, beschriftet sie
// klar als "im Papierkorb" und verlinkt zum Kundenstamm, wo das Wiederherstellen passiert.
// Anzahl hinter dem Schalter „Inaktive anzeigen (n)“ (WB-10), einmal beim Aufbau der Bibliothek.
async function countTrashedCustomers() {
  try {
    const data = await fetchJson("/api/customers?includeInactive=1");
    const label = document.getElementById("lib-trashed-label");
    if (label) label.textContent = `Inaktive anzeigen (${(data.items || []).filter((c) => c.active === 0).length})`;
  } catch (_) {
    /* der Schalter funktioniert auch ohne Zahl */
  }
}
async function toggleTrashedCustomers(show) {
  const el = document.getElementById("lib-trashed-list");
  if (!el) return;
  if (!show) {
    el.dataset.open = "0";
    el.innerHTML = "";
    return;
  }
  el.dataset.open = "1";
  stackText.loading(el);
  let items = [];
  try {
    const data = await fetchJson("/api/customers?includeInactive=1");
    items = (data.items || []).filter((c) => c.active === 0);
  } catch (err) {
    el.innerHTML = `<p class="field-error">Papierkorb konnte nicht geladen werden. ${escapeHtml(friendlyFetchError(err))}</p>`;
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

// A7-Audit (Papierkorb für einzelne Ansagen): "Löschen" legt einen Eintrag jetzt für 30 Tage in
// diesen Papierkorb statt ihn samt WAV-Datei sofort und ohne Rückweg zu entfernen. Gleiches
// Auf/Zu-Muster wie toggleTrashedCustomers oben.
async function toggleLibraryTrash() {
  const el = document.getElementById("lib-item-trash-list");
  if (!el) return;
  if (el.dataset.open === "1") {
    el.dataset.open = "0";
    el.innerHTML = "";
    return;
  }
  el.dataset.open = "1";
  stackText.loading(el);
  await reloadLibraryTrash();
}

async function reloadLibraryTrash() {
  const el = document.getElementById("lib-item-trash-list");
  if (!el || el.dataset.open !== "1") return;
  let items = [];
  try {
    const res = await fetch("/api/library/trash");
    const data = await res.json();
    items = data.items || [];
  } catch {
    el.innerHTML = `<p class="field-error">Papierkorb konnte nicht geladen werden.</p>`;
    return;
  }
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Papierkorb ist leer.</p>`;
    return;
  }
  el.innerHTML = items
    .map(
      (item) => `
    <div class="library-item" data-id="${item.id}" data-row-menu="">
      <div class="library-item-info">
        <div class="library-item-name">${escapeHtml(item.name)}${item.customerName ? ` <span class="muted">· ${escapeHtml(item.customerName)}</span>` : ""}</div>
        <div class="muted">Gelöscht am ${new Date(item.deleted_at).toLocaleString("de-DE")}</div>
      </div>
      <div class="library-item-actions">
        <button type="button" class="btn btn-secondary lib-trash-restore" data-id="${item.id}">Wiederherstellen</button>
        ${rowMenuButtonHtml(`Aktionen für ${item.name}`)}
        <div data-row-actions hidden><button type="button" class="btn-danger lib-trash-purge" data-id="${item.id}">Endgültig löschen</button></div>
      </div>
    </div>`
    )
    .join("");

  el.querySelectorAll(".lib-trash-restore").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const res = await fetch(`/api/library/${btn.dataset.id}/restore`, { method: "POST" });
        if (!res.ok) throw friendlyFetchError.httpError(res, await res.json().catch(() => ({})));
        await reloadLibraryTrash();
        await reloadLibrary();
        await reloadTags();
      } catch (err) {
        stackDialog.error(friendlyFetchError(err), { title: "Nicht wiederhergestellt" });
      }
    });
  });
  el.querySelectorAll(".lib-trash-purge").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!(await stackDialog.confirm("Endgültig löschen? Das kann nicht mehr zurückgeholt werden.", { title: "Endgültig löschen", confirmLabel: "Endgültig löschen" }))) return;
      try {
        const res = await fetch(`/api/library/${btn.dataset.id}/purge`, { method: "DELETE" });
        if (!res.ok) throw friendlyFetchError.httpError(res, await res.json().catch(() => ({})));
        await reloadLibraryTrash();
      } catch (err) {
        stackDialog.error(friendlyFetchError(err), { title: "Nicht gelöscht" });
      }
    });
  });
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

    <div class="toolbar lib-actions">
      <button type="button" class="btn btn-secondary" id="lib-new-customer-btn">${stackIcon("plus")} Neuer Kunde</button>
      <div class="more-menu">
        <button type="button" class="btn btn-ghost" id="lib-more-btn" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="lib-more-dropdown">${stackIcon("more")} Mehr</button>
        <div class="menu more-menu-list" id="lib-more-dropdown" role="menu" aria-label="Weitere Funktionen der Bibliothek" hidden>
          <button type="button" class="menu-item" role="menuitem" id="lib-item-trash-toggle">Papierkorb (Ansagen)</button>
          ${libFilters.customerId && libFilters.customerId !== "none" ? `<a class="menu-item" role="menuitem" href="/api/customers/${libFilters.customerId}/zip">Alle als ZIP herunterladen</a>` : ""}
          ${selectedCustomerCockpitLinkHtml()}
        </div>
      </div>
      <label class="switch-line"><input type="checkbox" role="switch" id="lib-trashed-toggle"> <span id="lib-trashed-label">Inaktive anzeigen</span></label>
    </div>
    <div id="lib-new-customer-form"></div>
    <div id="lib-trashed-list" data-open="0"></div>
    <div id="lib-item-trash-list" data-open="0"></div>

    <div id="library-list">${stackText.loadingHtml()}</div>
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
  document.getElementById("lib-trashed-toggle").addEventListener("change", (ev) => toggleTrashedCustomers(ev.target.checked));
  countTrashedCustomers();
  document.getElementById("lib-item-trash-toggle").addEventListener("click", toggleLibraryTrash);
  document.getElementById("lib-new-customer-btn").addEventListener("click", () => {
    const el = document.getElementById("lib-new-customer-form");
    el.innerHTML = `
      <label for="new-cust-name">Name des Kunden</label>
      <input id="new-cust-name" type="text" maxlength="100">
      <p class="muted">Adresse und Ansprechpartner pflegst du im Kundenstamm.</p>
      <button type="button" class="btn btn-primary mt-2" id="new-cust-confirm">Anlegen</button>`;
    document.getElementById("new-cust-confirm").addEventListener("click", async () => {
      const nameInput = document.getElementById("new-cust-name");
      const name = nameInput.value.trim();
      if (!name) return fieldMissing(nameInput, "„Name des Kunden“ fehlt.");
      try {
        const res = await fetch("/api/customers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw friendlyFetchError.httpError(res, data);
        await reloadCustomers();
        renderBibliothekSection(panel);
      } catch (err) {
        stackDialog.fieldError(el, friendlyFetchError(err));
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
    <div class="library-item" data-id="${item.id}" data-row-menu="">
      <div class="library-item-info">
        <div class="library-item-name">${escapeHtml(item.name)}${item.customerName ? ` <span class="muted">· ${escapeHtml(item.customerName)}</span>` : ""}</div>
        <div class="muted">${escapeHtml(item.text.slice(0, 80))}${item.text.length > 80 ? "…" : ""}</div>
        <div class="muted lib-meta">${escapeHtml(engineLabel(item.engine))} · ${escapeHtml((presetsById[item.preset] || {}).label || item.preset)}${item.versionCount > 1 ? ` · Version ${item.version} von ${item.versionCount}` : ""}</div>
        ${item.tags.length ? `<div class="tags lib-tags">${item.tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("")}</div>` : ""}
      </div>
      <div class="library-item-actions">
        <a class="btn btn-secondary" href="/api/library/${item.id}/download">Herunterladen</a>
        ${rowMenuButtonHtml(`Aktionen für ${item.name}`)}
        <div data-row-actions hidden>
          ${item.versionCount > 1 ? `<button type="button" class="lib-versions" data-id="${item.id}">Versionen (${item.versionCount})</button>` : ""}
          <button type="button" class="lib-newversion" data-id="${item.id}">Neue Version</button>
          <button type="button" class="btn-danger lib-delete" data-id="${item.id}">Löschen</button>
        </div>
      </div>
      <div class="lib-versions-panel" id="versions-${item.id}"></div>
      <div class="lib-newversion-panel" id="newversion-${item.id}"></div>
    </div>`
    )
    .join("");

  el.querySelectorAll(".lib-delete").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm("Diese gespeicherte Ansage in den Papierkorb legen? Sie lässt sich 30 Tage lang über „Papierkorb (Ansagen)“ wiederherstellen.")) return;
      await fetch(`/api/library/${btn.dataset.id}`, { method: "DELETE" });
      await reloadLibrary();
      await reloadTags();
      await reloadLibraryTrash();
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
      stackText.loading(panelEl);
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
        <button type="button" class="btn btn-primary mt-2" id="nv-confirm-${item.id}">Neue Version erzeugen</button>
        <div id="nv-result-${item.id}"></div>`;
      panelEl.dataset.open = "1";
      // Aufruf kommt aus dem Zeilenmenü (⋯), der Fokus läge sonst wieder auf ⋯ statt im neuen Textfeld.
      document.getElementById(`nv-text-${item.id}`).focus();
      document.getElementById(`nv-confirm-${item.id}`).addEventListener("click", async () => {
        const text = document.getElementById(`nv-text-${item.id}`).value.trim();
        const resultEl = document.getElementById(`nv-result-${item.id}`);
        if (!text) return;
        const nvBtn = document.getElementById(`nv-confirm-${item.id}`);
        nvBtn.disabled = true;
        resultEl.innerHTML = `<p class="muted">Erzeuge …</p>`;
        try {
          const res = await fetch(`/api/library/${item.id}/new-version`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text, engine: item.engine, voice: item.voice, speed: item.speed, volume: item.volume, preset: item.preset, bitDepth: item.bit_depth }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw friendlyFetchError.httpError(res, data);
          await reloadLibrary();
        } catch (err) {
          resultEl.innerHTML = "";
      stackDialog.fieldError(resultEl.parentElement, friendlyFetchError(err));
          nvBtn.disabled = false;
        }
      });
    });
  });
}

loadAll();
