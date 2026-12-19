const rawInput = document.getElementById("raw-input");
const structureBtn = document.getElementById("structure-btn");
const structureStatus = document.getElementById("structure-status");
let structureFailed = false; // Meldung aus friendlyFetchError: im Fehlerstil zeigen (Beobachter unten)
// Fehlermeldungen („Bitte mindestens …“, „Fehler: …“) im gemeinsamen Fehlerstil statt im grauen Hinweisstil (Durchklick 2026-12-08).
new MutationObserver(() => {
  const isError = structureFailed || /^Bitte /.test(structureStatus.textContent);
  structureStatus.classList.toggle("field-error", isError);
  structureStatus.classList.toggle("muted", !isError);
}).observe(structureStatus, { childList: true, characterData: true, subtree: true });
const charCount = document.getElementById("char-count");
const previewHolder = document.getElementById("preview-holder");
const pTitle = document.getElementById("p-title");
const pCategory = document.getElementById("p-category");
const pTags = document.getElementById("p-tags");
const pContext = document.getElementById("p-context");
const pSolution = document.getElementById("p-solution");
const pVisibility = document.getElementById("p-visibility");
const pCustomerRow = document.getElementById("p-customer-row");
const pCustomer = document.getElementById("p-customer");
const duplicatesBox = document.getElementById("duplicates");
const duplicatesList = document.getElementById("duplicates-list");
const saveBtn = document.getElementById("save-btn");
const cancelBtn = document.getElementById("cancel-btn");
const searchInput = document.getElementById("search-input");
const filterCategory = document.getElementById("filter-category");
const filterCustomer = document.getElementById("filter-customer");
const customerDatalist = document.getElementById("customer-datalist");
const resultsEl = document.getElementById("results");
// Detail-Dialog (Eintrag, Verlauf, Freigabe, Prüf- und Importlisten): Inhalt und Schließen-Knopf liegen in
// einem verborgenen Halter (#detail-holder) und werden von stackDialog.open (showDetailOverlay) in den
// Dialog gesetzt und beim Schließen zurückgelegt. Alle Ansichten schreiben weiter in #detail-content.
const detailHolder = document.getElementById("detail-holder");
const detailContent = document.getElementById("detail-content");
const detailClose = document.getElementById("detail-close");
let detailDlg = null;
const importFile = document.getElementById("import-file");
const liveStatus = document.getElementById("live-status");

// --- Composer: schmale Zeile <-> voller Composer (Auftrag 2026-09-22, Standardsicht) ---
const composerToggleBtn = document.getElementById("composer-toggle-btn");
const composerWrap = document.getElementById("composer-wrap");
const composerCollapseBtn = document.getElementById("composer-collapse-btn");
const composerSensitiveNote = document.getElementById("composer-sensitive-note");

// --- Filter/Tags/Gespeicherte Suchen ---
const activeFiltersEl = document.getElementById("active-filters");
const moreTagsBtn = document.getElementById("more-tags-btn");
// „Weitere Tags“: kleiner Dialog (stackDialog.open); Suchfeld und Liste entstehen beim Öffnen.
let tagsPopoverDlg = null;
let tagsPopoverList = null;
const savedSearchSelect = document.getElementById("saved-search-select");

// Einzige aria-live-Region der Seite (index.html): Fehler, die nur als Inline-Text erscheinen,
// werden hier zusätzlich angesagt. Leeren + kurz warten erzwingt die Ansage auch bei zweimal
// derselben Meldung (Screenreader melden nur Änderungen).
function announce(message) {
  if (!liveStatus) return;
  liveStatus.textContent = "";
  setTimeout(() => {
    liveStatus.textContent = message;
  }, 50);
}

function showError(message) {
  announce(message);
  stackDialog.error(message);
}

// Sensible Daten (Passwörter/IPs/Tokens) vor jedem Aufruf der Anthropic-API abfangen -- geteilt von
// KI-Suche und Assistent-Chat (der Composer hat wegen der Vorschau-Übernahme seine eigene,
// ausführlichere Variante direkt im structureBtn-Handler). Verändert NICHT das sichtbare
// Eingabefeld (anders als im Composer): eine Suchanfrage/Chat-Frage ist flüchtig, nicht etwas, das
// gespeichert wird, also soll das Antippen selbst nicht überschrieben werden -- nur der an die
// KI geschickte Text wird bei Bestätigung maskiert.
async function guardSensitiveText(text) {
  const hits = scanText(text);
  if (hits.length === 0) return text;
  const types = [...new Set(hits.map((h) => h.type))].join(", ");
  const mask = await stackDialog.confirm(`Möglicherweise sensible Daten erkannt (${types}). Vor dem Senden an die KI maskieren?`, {
    title: "Sensible Daten",
    confirmLabel: "Maskieren",
    cancelLabel: "Unverändert senden",
  });
  return mask ? maskText(text) : text;
}

const MIN_LEN = 10;
const MAX_LEN = 10000;

let categories = [];
let meState = { user: "", isAdmin: false, permissions: [], permsLocked: false };
// Rechte aus den Rollen (Einstellungen → Rollen); der Server prüft ohnehin, hier nur ausblenden.
function can(key) {
  return meState.isAdmin || meState.permissions.includes(key);
}
// Menüpunkte und Composer tragen data-perm (index.html); shared/perms-ui.js blendet sie aus bzw.
// deaktiviert sie und zeigt bei nicht erreichbarer Rechteverwaltung den Hinweis. Die Detailansicht
// rendert Aktionen ohne Recht gar nicht erst (can()).
function applyPermissions() {
  if (window.stackPerms) window.stackPerms.init(meState);
}
// Kennung (E-Mail/Benutzername) → Anzeigename; unbekannte Kennungen bleiben wie gespeichert.
let people = {};
function authorName(key) {
  return (key && people[key]) || key || "";
}

async function loadMe() {
  const res = await fetch("/api/me");
  const data = await res.json();
  meState = {
    user: data.user || "",
    isAdmin: !!data.isAdmin,
    permissions: Array.isArray(data.permissions) ? data.permissions : [],
    permsLocked: !!data.permsLocked,
  };
  applyPermissions();
  // Erst nach /api/me: das trägt den eigenen Namen ein.
  try {
    const p = await fetch("/api/people");
    if (p.ok) people = (await p.json()).people || {};
  } catch { /* ohne Namen weiter — dann steht die Kennung da */ }
}

function updateCharCount() {
  const len = rawInput.value.trim().length;
  charCount.textContent = `${len} / ${MAX_LEN} Zeichen${len > 0 && len < MIN_LEN ? ` (mind. ${MIN_LEN})` : ""}`;
}
rawInput.addEventListener("input", updateCharCount);
updateCharCount();

// --- Composer: schmale Zeile <-> voller Composer -----------------------------------------------
// Auftrag 2026-09-22 (Standardsicht): der Composer sitzt als schmale, immer sichtbare Zeile
// ("＋ Neuen Eintrag erfassen") ÜBER der Ergebnisliste. Klick öffnet ihn zum vollen, bestehenden
// Composer-Markup -- ein Panel-Umschalten (Sichtbarkeit toggeln), KEIN <details> und kein
// verschachteltes Auf-/Zuklappen: ein Screenreader soll nichts "zuklappen", während mitten im
// Formular getippt wird. "Fokus" öffnet hier bewusst NICHT von selbst (reines Tab-Durchlaufen
// dürfte keine Layoutänderung auslösen, das wäre für Tastatur-/AT-Nutzer überraschend) -- ein
// normaler <button> öffnet ohnehin schon per Klick UND per Enter/Leertaste, das deckt "Klick/
// Fokus+Aktivierung" ab.
//
// Bleibt offen, solange raw-input Text enthält (kein automatisches Einklappen), schließt sich nur
// über Speichern (Erfolg) oder ausdrückliches Abbrechen/Einklappen. Zustand + Entwurfstext in
// sessionStorage, damit ein Reload während des Tippens nichts verliert.
const COMPOSER_STATE_KEY = "know.composer.open";
const COMPOSER_DRAFT_KEY = "know.composer.draft";

function composerHasUnsavedInput() {
  return rawInput.value.trim().length > 0 || previewFiles.length > 0;
}

function openComposer(opts) {
  const focusInput = !opts || opts.focus !== false;
  composerWrap.classList.remove("hidden");
  composerToggleBtn.setAttribute("aria-expanded", "true");
  try {
    sessionStorage.setItem(COMPOSER_STATE_KEY, "1");
  } catch {}
  if (focusInput) rawInput.focus();
}

function closeComposer() {
  composerWrap.classList.add("hidden");
  composerToggleBtn.setAttribute("aria-expanded", "false");
  try {
    sessionStorage.removeItem(COMPOSER_STATE_KEY);
    sessionStorage.removeItem(COMPOSER_DRAFT_KEY);
  } catch {}
}

// Die Hauptaktion im Kopf öffnet den Erfassen-Bereich (oder springt hinein, wenn er schon offen
// ist) — zugeklappt wird nur über „Einklappen"/„Abbrechen", damit kein Klick Getipptes versteckt.
composerToggleBtn.addEventListener("click", () => {
  openComposer();
  composerWrap.scrollIntoView({ block: "nearest" });
});
composerCollapseBtn.addEventListener("click", async () => {
  if (composerHasUnsavedInput() && !await stackDialog.confirm("Eingaben verwerfen und einklappen?")) return;
  discardPreview();
  rawInput.value = "";
  updateCharCount();
  closeComposer();
});

// Entwurf sichern, solange getippt wird -- sessionStorage statt localStorage: ein Entwurf soll nur
// diese Browser-Sitzung überleben, nicht auf Dauer irgendwo herumliegen.
rawInput.addEventListener("input", () => {
  try {
    if (rawInput.value) sessionStorage.setItem(COMPOSER_DRAFT_KEY, rawInput.value);
    else sessionStorage.removeItem(COMPOSER_DRAFT_KEY);
  } catch {}
});

// Navigationsschutz: ohne ihn geht ein Entwurf beim versehentlichen Schließen des Tabs verloren,
// ohne dass es vorher einen gab (Auftrag: "dieselbe Prüfung wie ... beforeunload ..., sonst neu zu
// ergänzen").
// Auch ein geändertes Bearbeiten-Formular (Neuladen, Tab schließen, Zurück nach einem Direktlink /?entry=…, der keinen
// eigenen Verlaufseintrag hat): Schlussreview W3.
window.addEventListener("beforeunload", (ev) => {
  if (!composerHasUnsavedInput() && !editFormDirty()) return;
  ev.preventDefault();
  ev.returnValue = "";
});

// ?title=&fromTicket=&customer= (Vertrag mit tickets: "Aus Ticket dokumentieren") -- Composer
// sofort offen und vorbelegt. Der Kundenwert wird erst nach dem Strukturieren in die Vorschau
// übernommen (siehe structureBtn-Handler), weil Sichtbarkeit/Kunde erst dort im Formular existieren.
let pendingComposerDeepLink = null;
function applyComposerDeepLink() {
  // Übergabe aus dem Assistenten einer anderen App (Paket P5, shared/handoff.js): Editor offen, Rohtext
  // und Kunde vorbefüllt, Hinweis „Vorbefüllt aus …“. Gestrukturiert und gespeichert wird erst nach
  // den Klicks des Menschen. Nur mit gültigem `from` — die Deep-Links unten bleiben, wie sie sind.
  const handoff = window.stackHandoff && window.stackHandoffPrefill
    ? window.stackHandoffPrefill.fromHandoff(window.stackHandoff.read())
    : null;
  if (handoff) {
    pendingComposerDeepLink = { title: handoff.title, fromTicket: handoff.fromTicket, customer: handoff.customer };
    openComposer({ focus: false });
    if (!rawInput.value.trim() && handoff.rawText) {
      rawInput.value = handoff.rawText;
      updateCharCount();
      try {
        sessionStorage.setItem(COMPOSER_DRAFT_KEY, rawInput.value);
      } catch {}
    }
    window.stackHandoff.showNotice(handoff.from, rawInput);
    window.stackHandoff.consume();
    rawInput.focus();
    return;
  }
  const params = new URLSearchParams(location.search);
  const title = params.get("title");
  const fromTicket = params.get("fromTicket");
  // Roh übernehmen (uuid ODER Freitextname) -- welches von beidem es ist, entscheidet erst der
  // structureBtn-Handler, wenn die Vorschau (mit Kundenfeld) tatsächlich existiert, siehe dort.
  const customer = params.get("customer");
  if (!title && !fromTicket && !customer) return;
  pendingComposerDeepLink = { title, fromTicket, customer };
  openComposer({ focus: false });
  if (!rawInput.value.trim() && title) {
    rawInput.value = `Aus Ticket${fromTicket ? " #" + fromTicket : ""} „${title}“ dokumentieren:\n\nProblem: \nLösung: `;
    updateCharCount();
    try {
      sessionStorage.setItem(COMPOSER_DRAFT_KEY, rawInput.value);
    } catch {}
  }
  rawInput.focus();
}

// Beim Laden: ein per sessionStorage gemerkter Entwurf (Reload während des Tippens) hat Vorrang vor
// dem Deep-Link-Prefill, sonst würde ein Reload den gerade getippten Text überschreiben.
function restoreComposerState() {
  let draft = "";
  let wasOpen = false;
  try {
    draft = sessionStorage.getItem(COMPOSER_DRAFT_KEY) || "";
    wasOpen = sessionStorage.getItem(COMPOSER_STATE_KEY) === "1";
  } catch {}
  // Übergabe aus dem Assistenten (Paket P5): ein früher geöffneter Editor darf sie nicht still verschlucken.
  // Ein ungesendeter Entwurf bleibt dagegen unangetastet — mit Hinweis, dass die Übergabe nicht eingefügt wurde.
  const hasHandoff = !!(window.stackHandoff && window.stackHandoff.read().from);
  if (draft) {
    rawInput.value = draft;
    updateCharCount();
    openComposer({ focus: false });
    if (hasHandoff) {
      window.stackHandoff.consume();
      window.stackDialog.notice("Die Übergabe wurde nicht eingefügt, weil im Editor noch ein ungespeicherter Entwurf steht. Speichere oder verwirf ihn und starte die Übergabe dann noch einmal.");
    }
    return;
  }
  if (wasOpen && !hasHandoff) {
    openComposer({ focus: false });
    return;
  }
  applyComposerDeepLink();
}

async function loadCategories() {
  const res = await fetch("/api/categories");
  const data = await res.json();
  // Eine Fehlerantwort (z. B. 403 der Kundenkreis-Sperre) trägt keine Liste.
  categories = Array.isArray(data.categories) ? data.categories : [];
  for (const el of [pCategory, filterCategory]) {
    for (const c of categories) {
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = c;
      el.appendChild(opt);
    }
  }
}

let templates = [];
const DEFAULT_TEMPLATE = "stoerung_loesung";

async function loadTemplates() {
  const res = await fetch("/api/templates");
  const data = await res.json();
  templates = data.templates || [];
  const templateSelect = document.getElementById("template-select");
  templateSelect.innerHTML = "";
  for (const t of templates) {
    const opt = document.createElement("option");
    opt.value = t.key;
    opt.textContent = t.label;
    templateSelect.appendChild(opt);
  }
  applyTemplateLabels(templateSelect.value, document.getElementById("p-context-label"), document.getElementById("p-solution-label"));
  templateSelect.addEventListener("change", () =>
    applyTemplateLabels(templateSelect.value, document.getElementById("p-context-label"), document.getElementById("p-solution-label"))
  );
}
function getTemplateInfo(key) {
  return templates.find((t) => t.key === key) || templates[0] || { contextLabel: "Problem", stepsLabel: "Lösung", stepsStyle: "numbered" };
}
function applyTemplateLabels(templateKey, contextLabelEl, solutionLabelEl) {
  const t = getTemplateInfo(templateKey);
  contextLabelEl.textContent = t.contextLabel;
  solutionLabelEl.textContent = `${t.stepsLabel}, **fett**, \`code\`, Tabellen, \`\`\`Codeblöcke\`\`\``;
}

// Live-Vorschau in Composer/Bearbeiten-Formular: renderMarkdown kommt aus markdown.js, das jeder
// Detail-Ansicht ohnehin schon lädt -- dieselbe Darstellung, bevor gespeichert wird.
function renderContextPreview(text) {
  const t = text.trim();
  return t ? renderMarkdown(t) : '<p class="muted">(leer)</p>';
}
function renderStepsPreview(text) {
  const steps = text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (steps.length === 0) return '<p class="muted">(leer)</p>';
  return `<ol>${steps.map((s) => `<li>${renderMarkdown(s)}</li>`).join("")}</ol>`;
}
function wireMarkdownPreview(textarea, previewEl, renderFn) {
  const update = () => {
    previewEl.innerHTML = renderFn(textarea.value);
  };
  textarea.addEventListener("input", update);
  update();
}
wireMarkdownPreview(pContext, document.getElementById("p-context-preview"), renderContextPreview);
wireMarkdownPreview(pSolution, document.getElementById("p-solution-preview"), renderStepsPreview);

// Codeblöcke sind in jeder gerenderten Ansicht (Vorschau hier, Detailansicht) mit demselben
// Kopieren-Button versehen -- ein einziger delegierter Listener statt Wiring pro Render-Aufruf.
document.addEventListener("click", (ev) => {
  const btn = ev.target.closest(".md-copy-btn");
  if (!btn) return;
  const code = btn.parentElement.querySelector("code");
  if (!code) return;
  stackCopy(btn, code.textContent);
});

// Bild aus der Zwischenablage direkt als Anhang hochladen und als Markdown-Bildreferenz einfügen --
// nur im Bearbeiten-Formular, wo der Eintrag (und damit eine entry_id für den Anhang) schon
// existiert; der Composer legt den Eintrag erst beim Speichern an, siehe Zusammenfassung.
function wireImagePaste(textarea, entryId, onInserted) {
  textarea.addEventListener("paste", async (ev) => {
    const items = Array.from(ev.clipboardData?.items || []);
    const imageItem = items.find((it) => it.type.startsWith("image/"));
    if (!imageItem) return;
    ev.preventDefault();
    const file = imageItem.getAsFile();
    if (!file) return;
    const ext = (file.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "");
    const fd = new FormData();
    fd.append("file", file, `eingefuegt-${Date.now()}.${ext}`);
    const res = await fetch(`/api/entries/${entryId}/attachments`, { method: "POST", body: fd });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      showError(data.error || "Bild-Upload fehlgeschlagen.");
      return;
    }
    const att = await res.json();
    const placeholder = `![${att.original_name}](attachment:${att.id})`;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    textarea.value = textarea.value.slice(0, start) + placeholder + textarea.value.slice(end);
    textarea.selectionStart = textarea.selectionEnd = start + placeholder.length;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    if (onInserted) onInserted();
  });
}

// --- Mehrere Anhänge auf einmal (2026-09-29) --------------------------------------------------
// Anlegen-Dialog und Detailansicht teilen sich Auswahl, Drag&Drop, Liste und Hochladen. Der Server
// bekommt jede Datei einzeln über die bestehende Route (/api/entries/:id/attachments) — dort gelten
// weiter 25 MB je Datei, die Gesamtgrenze aller Anhänge und der Mindest-Plattenplatz.
function wireDropZone(zone, input, onFiles) {
  input.addEventListener("change", () => {
    if (input.files.length) onFiles(input.files);
    input.value = "";
  });
  zone.addEventListener("dragover", (ev) => {
    if (input.disabled) return;
    ev.preventDefault();
    zone.classList.add("drag-over");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("drag-over"));
  zone.addEventListener("drop", (ev) => {
    if (input.disabled) return;
    ev.preventDefault();
    zone.classList.remove("drag-over");
    if (ev.dataTransfer?.files?.length) onFiles(ev.dataTransfer.files);
  });
}

function renderFileQueue(listEl, queue, { removable = false } = {}) {
  listEl.innerHTML = queue
    .map((item, i) => {
      const tone = queueStatusTone(item);
      const remove = removable && item.status !== "laeuft" && item.status !== "fertig"
        ? `<button type="button" class="btn-icon" data-remove-file="${i}" aria-label="${escapeHtml(item.file.name)} aus der Liste nehmen" title="Aus der Liste nehmen">${stackIcon("close", 16)}</button>`
        : "";
      return `<li>${CLIP_ICON}<span class="file-queue-name" title="${escapeHtml(item.file.name)}">${escapeHtml(item.file.name)}</span>
        <span class="file-queue-size">${formatFileSize(item.file.size)}</span>
        <span class="badge${tone ? " " + tone : ""}">${escapeHtml(queueStatusLabel(item))}</span>${remove}</li>`;
    })
    .join("");
}

// Lädt alle noch offenen Einträge der Warteschlange nacheinander hoch; rerender() nach jedem
// Statuswechsel. Liefert die Zahl der Fehlschläge (zu große Dateien zählen mit).
async function uploadQueue(entryId, queue, rerender) {
  for (const item of uploadableItems(queue)) {
    item.status = "laeuft";
    item.error = "";
    rerender();
    const fd = new FormData();
    fd.append("file", item.file, item.file.name);
    try {
      const res = await fetch(`/api/entries/${entryId}/attachments`, { method: "POST", body: fd });
      if (res.ok) {
        item.status = "fertig";
      } else {
        const data = await res.json().catch(() => ({}));
        item.status = "fehler";
        item.error = data.error || "Upload fehlgeschlagen.";
      }
    } catch {
      item.status = "fehler";
      item.error = "Upload fehlgeschlagen (keine Verbindung).";
    }
    rerender();
  }
  return queue.filter((q) => q.status === "fehler" || q.status === "zu-gross").length;
}

// Kommt seit 2026-09-21 aus dem zentralen Kundenstamm (Server-Proxy /api/customers, siehe
// server.js) statt aus lokal schon vergebenen entries.customer-Werten -- knownCustomers trägt
// jetzt {id, number, name, active} statt reiner Namen, damit beim Speichern die central_id
// mitgeschickt werden kann (siehe saveBtn/edit-save-btn unten). customersAvailable ist false ohne
// erreichbaren Kundenstamm; das Kundenfeld bleibt dann ein reines Freitextfeld.
let knownCustomers = [];
let customersAvailable = true;

async function loadCustomers() {
  const res = await fetch("/api/customers");
  const data = await res.json();
  knownCustomers = data.customers || [];
  customersAvailable = data.available !== false;
  customerDatalist.innerHTML = "";
  for (const c of knownCustomers) {
    const opt = document.createElement("option");
    opt.value = c.name;
    customerDatalist.appendChild(opt);
  }
  const oldGroup = filterCustomer.querySelector("optgroup");
  if (oldGroup) oldGroup.remove();
  if (knownCustomers.length > 0) {
    const group = document.createElement("optgroup");
    group.label = "Kunde";
    // K1: der Filter trägt die zentrale Kennung, nicht den Namen — Einträge bleiben nach
    // Umbenennen/Zusammenführen im Kundenstamm zugeordnet (Name steht in data-name).
    for (const c of knownCustomers) {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.dataset.name = c.name;
      opt.textContent = c.number ? `${c.number} · ${c.name}` : c.name;
      group.appendChild(opt);
    }
    filterCustomer.appendChild(group);
  }
}

// Kundenfilter-Wert → Kennung (Option aus dem Kundenstamm) oder Freitextname (Altbestand,
// gespeicherte Suchen von früher, Kundenstamm nicht erreichbar).
function customerFilterId(v) {
  return v && knownCustomers.some((c) => c.id === v) ? v : "";
}
function customerFilterLabel(v) {
  const c = knownCustomers.find((k) => k.id === v);
  return c ? c.name : v;
}
// Setzt den Filter auf einen Kunden — per Kennung oder (ältere gespeicherte Suchen, Links) per Namen.
function setCustomerFilter(value) {
  const v = String(value || "");
  if (!v || [...filterCustomer.options].some((o) => o.value === v)) {
    filterCustomer.value = v;
    return true;
  }
  const byName = [...filterCustomer.options].find((o) => o.dataset.name && o.dataset.name.toLowerCase() === v.toLowerCase());
  if (byName) {
    filterCustomer.value = byName.value;
    return true;
  }
  return false;
}

function toggleCustomerRow(visibilitySelect, customerRow) {
  customerRow.classList.toggle("hidden", visibilitySelect.value !== "kunde");
}
pVisibility.addEventListener("change", () => toggleCustomerRow(pVisibility, pCustomerRow));

// --- Tags: Wolke zum Filtern + Vorschläge beim Erfassen/Bearbeiten ---
let knownTags = [];
const TAG_CLOUD_LIMIT = 20;

async function loadTags() {
  const res = await fetch("/api/tags");
  const data = await res.json();
  knownTags = data.tags || [];
  renderTagCloud();
  // Vorschläge für die Tag-Felder (Erfassen/Bearbeiten): shared/tag-input.js zeigt die ersten
  // 20 als An/Aus-Chips — ein zweiter Klick wählt wieder ab.
  const options = document.getElementById("know-tag-options");
  if (options) {
    options.innerHTML = knownTags.map(({ tag }) => `<option value="${escapeHtml(tag)}"></option>`).join("");
  }
}

// Ein evtl. vorhandenes tag:-Token in der Sucheingabe, quoted falls es Leerzeichen enthält --
// dieselbe Regel wie der Server-seitige Operator-Parser (lib/search.js), hier nur fürs Hervorheben
// des aktiven Chips und zum Ein-/Ausschalten, nicht sicherheitsrelevant.
function activeSearchTag() {
  const m = searchInput.value.match(/\btag:("([^"]*)"|(\S+))/i);
  if (!m) return null;
  return (m[2] !== undefined ? m[2] : m[3]).trim();
}
function setSearchTag(tag) {
  const stripped = searchInput.value.replace(/\btag:("([^"]*)"|(\S+))\s*/i, "").trim();
  if (activeSearchTag() === tag) {
    searchInput.value = stripped;
  } else {
    const token = tag.includes(" ") ? `tag:"${tag}"` : `tag:${tag}`;
    searchInput.value = (stripped ? stripped + " " : "") + token;
  }
  runSearch();
  renderTagCloud();
}

function renderTagCloud() {
  const cloud = document.getElementById("tag-cloud");
  const active = activeSearchTag();
  // Eingeklappt als „Tags (n)" (Übersicht-Runde, Abschnitt 4); ein aktiver Tag-Filter klappt auf,
  // damit der hervorgehobene Chip sichtbar ist. Ohne Tags verschwindet der Abschnitt ganz.
  const fold = document.getElementById("tags-fold");
  if (fold) {
    fold.hidden = knownTags.length === 0;
    document.getElementById("tags-count").textContent = `(${knownTags.length})`;
    if (active) fold.open = true;
  }
  cloud.innerHTML = "";
  for (const { tag, count } of knownTags.slice(0, TAG_CLOUD_LIMIT)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tag-chip" + (active === tag ? " active" : "");
    btn.setAttribute("aria-pressed", active === tag ? "true" : "false");
    btn.title = active === tag ? "Klick hebt den Tag-Filter auf" : "Nach diesem Tag filtern";
    btn.textContent = `${active === tag ? "✓ " : ""}${tag} (${count})`;
    btn.addEventListener("click", () => setSearchTag(tag));
    cloud.appendChild(btn);
  }
}

// --- "Weitere Tags"-Popover (Frontend-Befund 4 / UX-Konzept Abschnitt 5) ---------------------
// Die sichtbare Wolke bleibt auf TAG_CLOUD_LIMIT begrenzt; das Popover zeigt ALLE Tags mit eigener
// Suche, statt nur "den Rest" -- einfacher als zwei verschiedene Listen synchron zu halten, und ein
// Tag, das schon in der Wolke sichtbar ist, findet man hier genauso.
function renderTagPopoverList(filterText) {
  const q = (filterText || "").trim().toLowerCase();
  const active = activeSearchTag();
  tagsPopoverList.innerHTML = "";
  const matches = knownTags.filter((t) => !q || t.tag.toLowerCase().includes(q));
  if (matches.length === 0) {
    tagsPopoverList.innerHTML = '<p class="muted">Keine Tags gefunden.</p>';
    return;
  }
  for (const { tag, count } of matches) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tag-chip" + (active === tag ? " active" : "");
    btn.setAttribute("aria-pressed", active === tag ? "true" : "false");
    btn.textContent = `${active === tag ? "✓ " : ""}${tag} (${count})`;
    btn.addEventListener("click", () => {
      setSearchTag(tag);
      closeTagsPopover();
    });
    tagsPopoverList.appendChild(btn);
  }
}

function openTagsPopover() {
  tagsPopoverDlg = stackDialog.open(
    `<button type="button" class="close" data-close aria-label="Schließen">${stackIcon("close", 18)}</button>
    <label for="tags-popover-search">Tag suchen</label>
    <input type="text" id="tags-popover-search" placeholder="Tag eingeben...">
    <div id="tags-popover-list" class="tag-cloud"></div>`,
    {
      label: "Weitere Tags",
      className: "popover-inner",
      initialFocus: "#tags-popover-search",
      onClose: () => {
        tagsPopoverDlg = null;
        tagsPopoverList = null;
        moreTagsBtn.setAttribute("aria-expanded", "false");
      },
    }
  );
  tagsPopoverList = tagsPopoverDlg.card.querySelector("#tags-popover-list");
  const search = tagsPopoverDlg.card.querySelector("#tags-popover-search");
  renderTagPopoverList("");
  moreTagsBtn.setAttribute("aria-expanded", "true");
  search.addEventListener("input", () => renderTagPopoverList(search.value));
  tagsPopoverDlg.card.querySelector("[data-close]").addEventListener("click", closeTagsPopover);
}
function closeTagsPopover() {
  if (tagsPopoverDlg) tagsPopoverDlg.close();
}
moreTagsBtn.addEventListener("click", () => {
  if (tagsPopoverDlg) closeTagsPopover();
  else openTagsPopover();
});

// --- Aktive Filter als entfernbare Chips (UX-Konzept Abschnitt 5) -----------------------------
// Nur Kategorie/Kunde (Selects) werden als Chip dargestellt -- ein aktiver Tag-Filter ist bereits
// am hervorgehobenen Tag-Chip selbst erkennbar (renderTagCloud/renderTagPopoverList), eine zweite
// Darstellung dafür wäre redundant.
function renderActiveFilters() {
  activeFiltersEl.innerHTML = "";
  const chips = [];
  if (filterCategory.value) chips.push({ key: "category", label: `Kategorie: ${filterCategory.value}` });
  const customerVal = filterCustomer.value;
  if (customerVal === "__intern__") chips.push({ key: "customer", label: "Nur intern" });
  else if (customerVal === "__alle__") chips.push({ key: "customer", label: "Nur für alle Kunden" });
  else if (customerVal === "__inaktiv__") chips.push({ key: "customer", label: "Auch inaktive Kunden" });
  else if (customerVal) chips.push({ key: "customer", label: `Kunde: ${customerFilterLabel(customerVal)}` });

  for (const { key, label } of chips) {
    const chip = document.createElement("span");
    chip.className = "chip active-filter-chip";
    const text = document.createElement("span");
    text.textContent = label;
    chip.appendChild(text);
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "chip-remove";
    removeBtn.setAttribute("aria-label", `Filter „${label}“ entfernen`);
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => {
      if (key === "category") filterCategory.value = "";
      if (key === "customer") filterCustomer.value = "";
      runSearch();
      renderActiveFilters();
      updateAssistantScopeNote();
    });
    chip.appendChild(removeBtn);
    activeFiltersEl.appendChild(chip);
  }
}

// --- Gespeicherte Suchen (UX-Konzept Abschnitt 5) ----------------------------------------------
// Speicherort laut Auftrag: PUT /api/console/prefs (savedFilters.know), same-origin -- existiert
// die Route noch nicht (404, z.B. bevor der Customers-Agent die Console-API ausgeliefert hat),
// fällt know automatisch auf localStorage zurück, ohne dass die Funktion dafür sichtbar anders
// aussieht.
const PREFS_URL = "/api/console/prefs";
const SAVED_SEARCHES_LOCAL_KEY = "know.savedSearches";
let prefsAvailable = true;
let savedSearches = [];

function readLocalSavedSearches() {
  try {
    return JSON.parse(localStorage.getItem(SAVED_SEARCHES_LOCAL_KEY) || "[]");
  } catch {
    return [];
  }
}
function writeLocalSavedSearches(list) {
  try {
    localStorage.setItem(SAVED_SEARCHES_LOCAL_KEY, JSON.stringify(list));
  } catch {}
}
async function loadSavedSearches() {
  try {
    const res = await fetch(PREFS_URL);
    if (res.status === 404) {
      prefsAvailable = false;
      return readLocalSavedSearches();
    }
    if (!res.ok) return readLocalSavedSearches();
    const data = await res.json();
    return (data.prefs && data.prefs.savedFilters && data.prefs.savedFilters.know) || (data.savedFilters && data.savedFilters.know) || [];
  } catch {
    return readLocalSavedSearches();
  }
}
async function persistSavedSearches(list) {
  if (prefsAvailable) {
    try {
      const res = await fetch(PREFS_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ savedFilters: { know: list } }),
      });
      if (res.status === 404) {
        prefsAvailable = false;
      } else if (res.ok) {
        return;
      }
    } catch {
      // Netzwerkfehler: unten auf localStorage zurückfallen statt den Vorgang scheitern zu lassen.
    }
  }
  writeLocalSavedSearches(list);
}
const SAVE_SEARCH_VALUE = "__speichern";
function renderSavedSearchOptions() {
  savedSearchSelect.innerHTML = '<option value="">Gespeicherte Suchen…</option>';
  savedSearches.forEach((s, i) => {
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = s.name;
    savedSearchSelect.appendChild(opt);
  });
  // Speichern ist ein Eintrag der Auswahl statt ein eigener Knopf daneben (weniger Knöpfe in der Suchleiste).
  const save = document.createElement("option");
  save.value = SAVE_SEARCH_VALUE;
  save.textContent = "+ Aktuelle Suche speichern …";
  savedSearchSelect.appendChild(save);
}
async function initSavedSearches() {
  savedSearches = await loadSavedSearches();
  renderSavedSearchOptions();
}
savedSearchSelect.addEventListener("change", () => {
  const idx = savedSearchSelect.value;
  if (idx === "") return;
  if (idx === SAVE_SEARCH_VALUE) {
    savedSearchSelect.value = "";
    saveCurrentSearch();
    return;
  }
  const entry = savedSearches[Number(idx)];
  if (!entry) return;
  searchInput.value = entry.query.q || "";
  filterCategory.value = entry.query.category || "";
  setCustomerFilter(entry.query.customer || "");
  runSearch();
  renderTagCloud();
  renderActiveFilters();
  updateAssistantScopeNote();
});
async function saveCurrentSearch() {
  const name = await stackDialog.prompt("Name für diese gespeicherte Suche:", { title: "Suche speichern", confirmLabel: "Speichern" });
  if (!name || !name.trim()) return;
  const entry = {
    name: name.trim(),
    query: { q: searchInput.value, category: filterCategory.value, customer: filterCustomer.value },
  };
  savedSearches = [...savedSearches.filter((s) => s.name !== entry.name), entry];
  renderSavedSearchOptions();
  await persistSavedSearches(savedSearches);
}

structureBtn.addEventListener("click", async () => {
  const text = rawInput.value.trim();
  if (text.length < MIN_LEN) {
    structureStatus.textContent = `Bitte mindestens ${MIN_LEN} Zeichen eingeben.`;
    return;
  }
  if (text.length > MAX_LEN) {
    structureStatus.textContent = `Bitte auf maximal ${MAX_LEN} Zeichen kürzen.`;
    return;
  }
  // Sensible Daten (Passwörter/IPs/Tokens) vor dem Senden an die Anthropic-API erkennen und die
  // Maskierung anbieten (Auftrag 2026-09-22, KI-Assistent-Aufgabe). Bewusst eine Warnung, kein
  // Blocker -- eine Rückfrage (stackDialog.confirm), wie sonst im Modul bei Löschen-Dialogen.
  let sendText = text;
  const sensitiveHits = scanText(text);
  if (sensitiveHits.length > 0) {
    const types = [...new Set(sensitiveHits.map((h) => h.type))].join(", ");
    composerSensitiveNote.textContent = `Möglicherweise sensible Daten erkannt: ${types}.`;
    composerSensitiveNote.classList.remove("hidden");
    const mask = await stackDialog.confirm(`Möglicherweise sensible Daten erkannt (${types}). Vor dem Senden an die KI maskieren?`, {
      title: "Sensible Daten",
      confirmLabel: "Maskieren",
      cancelLabel: "Unverändert senden",
    });
    if (mask) {
      sendText = maskText(text);
      rawInput.value = sendText;
      updateCharCount();
    }
  } else {
    composerSensitiveNote.classList.add("hidden");
  }

  structureBtn.disabled = true;
  structureFailed = false;
  structureStatus.textContent = "Strukturiere mit KI...";
  const templateKey = document.getElementById("template-select").value;
  try {
    const res = await fetch("/api/structure", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: sendText, template: templateKey }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw friendlyFetchError.httpError(res, data);

    pTitle.value = data.structured.title || "";
    pCategory.value = data.structured.category || "Sonstiges";
    let categoryNote = "";
    if (!pCategory.value) {
      // The <select> only has the fixed CATEGORIES list as options — assigning an unrecognised
      // string leaves nothing selected (value reads back as ""), which would otherwise silently
      // save as an empty category with no indication anything was off.
      pCategory.value = "Sonstiges";
      categoryNote = `Hinweis: KI-Kategorie "${data.structured.category}" ist unbekannt, auf "Sonstiges" gesetzt. `;
    }
    pTags.value = (data.structured.tags || []).join(", ");
    pContext.value = data.structured.context || "";
    pSolution.value = (data.structured.solution_steps || []).join("\n");
    // Kundenspezifische Besonderheit legt die Sichtbarkeit sinnvollerweise gleich auf "kunde" --
    // bleibt aber änderbar, ist nur ein Vorschlag passend zur gewählten Vorlage.
    pVisibility.value = templateKey === "kunde_besonderheit" ? "kunde" : "intern";
    pCustomer.value = "";
    toggleCustomerRow(pVisibility, pCustomerRow);
    applyTemplateLabels(templateKey, document.getElementById("p-context-label"), document.getElementById("p-solution-label"));

    const dups = [...(data.possible_duplicates || [])];
    if (data.structured.possible_duplicate_of) {
      duplicatesBox.dataset.aiNote = data.structured.possible_duplicate_of;
    } else {
      delete duplicatesBox.dataset.aiNote;
    }

    if (dups.length > 0 || duplicatesBox.dataset.aiNote) {
      duplicatesBox.classList.remove("hidden");
      duplicatesList.innerHTML = "";
      if (duplicatesBox.dataset.aiNote) {
        const li = document.createElement("li");
        li.textContent = `KI vermutet Überschneidung mit: "${duplicatesBox.dataset.aiNote}"`;
        duplicatesList.appendChild(li);
      }
      for (const d of dups) {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-ghost btn-sm know-title-btn";
        btn.textContent = `${d.title} (${d.category})`;
        btn.onclick = () => openDetail(d.id);
        li.appendChild(btn);
        duplicatesList.appendChild(li);
      }
    } else {
      duplicatesBox.classList.add("hidden");
    }

    // ?title=&customer= aus "Aus Ticket dokumentieren" (siehe applyComposerDeepLink): jetzt, wo die
    // Vorschau existiert, den Kunden/Titel als Vorbelegung übernehmen -- nur einmal, danach wieder
    // ein normales Formular ohne "hängenden" Deep-Link-Zustand.
    if (pendingComposerDeepLink) {
      const dl = pendingComposerDeepLink;
      if (dl.customer) {
        const resolvedName = isUuidLike(dl.customer)
          ? (knownCustomers.find((c) => c.id === dl.customer) || {}).name
          : dl.customer;
        if (resolvedName) {
          pVisibility.value = "kunde";
          pCustomer.value = resolvedName;
          toggleCustomerRow(pVisibility, pCustomerRow);
        }
      }
      if (dl.title && !pTitle.value) pTitle.value = dl.title;
      pendingComposerDeepLink = null;
    }

    structureStatus.textContent = "";
    showPreview(categoryNote);
  } catch (err) {
    structureFailed = true;
    structureStatus.textContent = friendlyFetchError(err);
    announce(friendlyFetchError(err));
  } finally {
    structureBtn.disabled = false;
  }
});

// --- Vorschau-Dialog (Nutzerwunsch 2026-09-25): nach dem Strukturieren als eigener Dialog über der
// Seite, nicht mehr unten im Erfassen-Bereich. stackDialog.open (verschachtelt): aus der Vorschau
// heraus öffnet „Ähnliche Einträge“ den Detail-Dialog darüber, und dessen Escape schließt nur ihn.
// Der Inhalt liegt in #preview-holder und wandert beim Öffnen in den Dialog (Eingaben bleiben erhalten).
const previewNote = document.getElementById("preview-note");
const reopenPreviewBtn = document.getElementById("reopen-preview-btn");
let previewDlg = null;

// Die gerenderten Vorschauen unter Problem/Lösung hören nur auf "input" — nach dem Befüllen per
// Skript (Strukturieren, Verwerfen) sonst stehen sie auf "(leer)".
function refreshMarkdownPreviews() {
  pContext.dispatchEvent(new Event("input"));
  pSolution.dispatchEvent(new Event("input"));
}

function showPreview(note) {
  refreshMarkdownPreviews();
  previewNote.textContent = note || "";
  previewNote.classList.toggle("hidden", !note);
  reopenPreviewBtn.classList.add("hidden");
  if (!previewDlg) {
    previewDlg = openFromHolder(previewHolder, {
      className: "preview-card",
      describedBy: "preview-intro",
      backdropClose: false, // in der Vorschau wird editiert: ein Fehlklick neben den Dialog soll nichts verstecken
      initialFocus: pTitle,
      onClose: () => {
        previewDlg = null;
        finishHidePreview();
      },
    });
  }
  pTitle.focus();
  announce("Vorschau geöffnet. Bitte prüfen und speichern.");
}

// Schließt nur den Dialog — Text und Vorschau bleiben, „Vorschau wieder öffnen“ holt sie zurück.
let previewKeep = true;
function hidePreview({ keep = true } = {}) {
  previewKeep = keep;
  if (previewDlg) previewDlg.close();
  else finishHidePreview();
}
// Läuft nach jedem Schließen (Knopf, Escape): „Vorschau wieder öffnen“ zeigen und den Fokus zurückgeben.
function finishHidePreview() {
  const keep = previewKeep;
  previewKeep = true;
  reopenPreviewBtn.classList.toggle("hidden", !keep || !pTitle.value);
  const back = keep && !reopenPreviewBtn.classList.contains("hidden") ? reopenPreviewBtn : rawInput;
  if (back && document.contains(back) && back.offsetParent !== null) back.focus();
  else rawInput.focus();
}

// Verwerfen: Vorschau leeren, damit „Vorschau wieder öffnen“ nichts Altes zurückbringt.
function discardPreview() {
  hidePreview({ keep: false });
  pTitle.value = "";
  pTags.value = "";
  pContext.value = "";
  pSolution.value = "";
  previewFiles = [];
  renderPreviewFiles();
  refreshMarkdownPreviews();
  reopenPreviewBtn.classList.add("hidden");
}

// Anhänge im Anlegen-Dialog: gesammelt, erst nach dem Speichern (dann gibt es die entry_id)
// hochgeladen.
// Zwei Stellen teilen sich dieselbe Warteschlange: der erste Schritt (Erfassen, c-*) und die
// Vorschau (p-*). Auswahl in einer erscheint in beiden Listen.
let previewFiles = [];
const attachZones = [["c", "c-drop-zone", "c-files", "c-file-queue"], ["p", "p-drop-zone", "p-files", "p-file-queue"]]
  .map(([key, zoneId, inputId, listId]) => ({ key, zone: document.getElementById(zoneId), input: document.getElementById(inputId), list: document.getElementById(listId) }));
function renderPreviewFiles() {
  for (const z of attachZones) renderFileQueue(z.list, previewFiles, { removable: true });
}
for (const z of attachZones) {
  wireDropZone(z.zone, z.input, (files) => {
    previewFiles = addToQueue(previewFiles, files);
    renderPreviewFiles();
    const tooBig = previewFiles.filter((q) => q.status === "zu-gross").length;
    announce(`${previewFiles.length} Datei(en) ausgewählt${tooBig ? `, ${tooBig} davon zu groß` : ""}.`);
  });
  z.list.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-remove-file]");
    if (!btn) return;
    previewFiles.splice(Number(btn.dataset.removeFile), 1);
    renderPreviewFiles();
    z.input.focus();
  });
}

document.getElementById("preview-close").addEventListener("click", () => hidePreview());
document.getElementById("preview-back-btn").addEventListener("click", () => hidePreview());
reopenPreviewBtn.addEventListener("click", () => showPreview(""));
// Klick auf den Hintergrund schließt bewusst NICHT: in der Vorschau wird editiert, ein
// Fehlklick neben den Dialog soll nichts verstecken.

cancelBtn.addEventListener("click", async () => {
  if (!await stackDialog.confirm("Text und Vorschau verwerfen?", { title: "Verwerfen", confirmLabel: "Verwerfen" })) return;
  discardPreview();
  rawInput.value = "";
  updateCharCount();
  closeComposer();
});

saveBtn.addEventListener("click", async () => {
  const customerName = pCustomer.value.trim();
  // Nur mitschicken, wenn der eingegebene Name exakt einer Combobox-Option aus dem Kundenstamm
  // entspricht -- Freitext (kein Treffer, oder Kundenstamm nicht erreichbar) bleibt ohne central_id.
  const matchedCustomer = knownCustomers.find((c) => c.name === customerName);
  const payload = {
    title: pTitle.value.trim(),
    category: pCategory.value,
    tags: pTags.value.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 5),
    context: pContext.value.trim(),
    solution_steps: pSolution.value.split("\n").map((s) => s.trim()).filter(Boolean),
    raw_input: rawInput.value,
    visibility: pVisibility.value,
    customer: customerName,
    customer_central_id: matchedCustomer ? matchedCustomer.id : null,
    template: document.getElementById("template-select").value,
  };
  if (!payload.title || payload.solution_steps.length === 0) {
    showError("Titel und mindestens ein Lösungsschritt sind Pflicht.");
    return;
  }
  if (payload.visibility === "kunde" && !payload.customer) {
    showError("Bei Sichtbarkeit 'Kundenspezifisch' ist ein Kundenname erforderlich.");
    return;
  }
  if (!payload.context && !await stackDialog.confirm('Kein "Problem"-Text angegeben — Einträge sollten einheitlich erst das Problem, dann die Lösung zeigen. Trotzdem ohne speichern?')) {
    return;
  }
  if (previewFiles.some((q) => q.status === "zu-gross")
    && !await stackDialog.confirm("Mindestens eine Datei ist größer als 25 MB und wird nicht hochgeladen. Trotzdem speichern?", { title: "Datei zu groß", confirmLabel: "Ohne diese speichern" })) {
    return;
  }
  saveBtn.disabled = true;
  const res = await fetch("/api/entries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).finally(() => { saveBtn.disabled = false; });
  if (res.ok) {
    const created = await res.json().catch(() => ({}));
    if (created.id && uploadableItems(previewFiles).length) {
      saveBtn.disabled = true;
      const failed = await uploadQueue(created.id, previewFiles, renderPreviewFiles);
      saveBtn.disabled = false;
      const done = previewFiles.filter((q) => q.status === "fertig").length;
      if (failed) {
        // Eintrag steht; Fehlgeschlagenes lässt sich in der Detailansicht erneut hochladen.
        stackDialog.warn(`Eintrag gespeichert, ${done} Anhang/Anhänge hochgeladen, ${failed} nicht: ${previewFiles.filter((q) => q.status === "fehler" || q.status === "zu-gross").map((q) => `${q.file.name} (${queueStatusLabel(q).replace(/^✕ /, "")})`).join(", ")}.`);
      } else {
        stackDialog.notice(`Eintrag gespeichert, ${done} Anhang/Anhänge hochgeladen.`);
      }
    }
    discardPreview();
    rawInput.value = "";
    updateCharCount();
    closeComposer();
    loadCustomers();
    loadTags();
    runSearch();
  } else {
    const data = await res.json().catch(() => ({}));
    showError(data.error || "Speichern fehlgeschlagen");
  }
});

// Übersetzt die Kunden-Filterauswahl (echter Kundenname vs. die beiden Sonderwerte) in den
// passenden Query-Parameter -- geteilt von Liste, KI-Suche und Assistent, damit alle drei
// dieselbe Sichtbarkeitsregel anwenden (siehe visibilityFilterClause in server.js).
//
// Deep-Link aus dem Kunden-Cockpit (?customer=<uuid>, siehe applyDeepLinkFromLocation): nur
// gesetzt, wenn der Filter selbst leer ist, und nur EINMAL wirksam -- der allererste Suchlauf nach
// dem Laden der Seite, danach verhält sich der Filter wieder normal (kein unsichtbar "hängender"
// Filter nach dem nächsten Klick).
let deepLinkCustomerCentralId = null;
function applyCustomerFilterParam(params) {
  const v = filterCustomer.value;
  if (v === "__intern__") return params.set("visibility", "intern");
  if (v === "__alle__") return params.set("visibility", "alle");
  // Einträge inaktiver Kunden blendet der Server sonst aus.
  if (v === "__inaktiv__") return params.set("inactive", "1");
  if (customerFilterId(v)) return params.set("customerCentralId", v);
  if (v) return params.set("customer", v);
  if (deepLinkCustomerCentralId) {
    params.set("customerCentralId", deepLinkCustomerCentralId);
    deepLinkCustomerCentralId = null;
  }
}

// ?customer=<uuid|Name>, ?entry=<id> in der Adresszeile -- Deep-Links aus dem Kunden-Cockpit im
// Kundenstamm bzw. aus KB-Vorschlägen in tickets (siehe /api/internal/customers/:centralId/summary
// und /api/internal/search in server.js). know hat keine Detail-Routen/pushState, das hier liest
// die Startparameter nur einmal beim Laden.
//
// 2026-09-22 (Ops-Console-Vertrag 1.4): einheitliche Konvention `?customer=<centralId>` (uuid) statt
// eines eigenen `?customerCentralId=`-Parameters -- resolveCustomerParam (consoleLink.js) erkennt am
// Wert selbst, ob es eine uuid oder ein Freitextname ist. `?customerCentralId=` bleibt zusätzlich
// lesbar, für Alt-Links, die noch die frühere Form verschicken.
function applyDeepLinkFromLocation() {
  const params = new URLSearchParams(location.search);
  const resolved = resolveCustomerParam(params.get("customer"));
  const legacyCentralId = params.get("customerCentralId");
  const entryId = params.get("entry");
  if (resolved && resolved.type === "name") {
    setCustomerFilter(resolved.value);
  } else if (resolved && resolved.type === "central") {
    // Sichtbar im Filter, wenn der Kunde in der Liste steht; sonst einmaliger Filter wie bisher.
    if (!setCustomerFilter(resolved.value)) deepLinkCustomerCentralId = resolved.value;
  } else if (legacyCentralId) {
    deepLinkCustomerCentralId = legacyCentralId;
  }
  if (entryId && /^\d+$/.test(entryId)) openDetail(Number(entryId));
}
// Kundenrahmen für KI-Suche und Assistent: zentrale Kennung, nur ohne sie der Freitextname.
function currentCustomerScope() {
  const v = filterCustomer.value;
  if (!v || v === "__intern__" || v === "__alle__" || v === "__inaktiv__") return {};
  return customerFilterId(v) ? { customerCentralId: v } : { customer: v };
}
function currentCustomerScopeName() {
  const v = filterCustomer.value;
  return v && v !== "__intern__" && v !== "__alle__" && v !== "__inaktiv__" ? customerFilterLabel(v) : "";
}

const ENTRIES_PAGE_SIZE = 50;
let searchOffset = 0;
let currentEntries = [];
// Design-Runde 2: die Liste zeigt 25 Treffer, „Mehr laden" legt 25 nach. Der Server liefert
// weiter 50 je Seite; erst wenn die geladenen aufgebraucht sind, holt „Mehr laden" die nächste.
const RESULTS_STEP = 25;
let resultsShown = RESULTS_STEP;
let resultsHasMore = false;

const resultsHeadingEl = document.getElementById("results-heading");

async function runSearch(reset = true) {
  if (reset) {
    searchOffset = 0;
    currentEntries = [];
    resultsShown = RESULTS_STEP;
    resultsEl.setAttribute("aria-busy", "true");
    if (currentEntries.length === 0) renderResultsSkeleton();
  }
  const q = searchInput.value.trim();
  const cat = filterCategory.value;
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (cat) params.set("category", cat);
  applyCustomerFilterParam(params);
  params.set("offset", String(searchOffset));
  try {
    const res = await fetch("/api/entries?" + params.toString());
    if (!res.ok) throw friendlyFetchError.httpError(res, null);
    const data = await res.json();
    currentEntries = reset ? data.entries || [] : currentEntries.concat(data.entries || []);
    resultsHasMore = !!data.hasMore;
    renderResults(currentEntries, resultsHasMore);
  } catch (err) {
    resultsEl.innerHTML = `
      <div class="empty">
        <p>${escapeHtml(friendlyFetchError(err))}</p>
        <button type="button" class="btn btn-primary" id="retry-search-btn">Erneut versuchen</button>
      </div>`;
    document.getElementById("retry-search-btn").addEventListener("click", () => runSearch(reset));
  } finally {
    resultsEl.removeAttribute("aria-busy");
  }
}

async function loadMoreResults() {
  resultsShown += RESULTS_STEP;
  if (currentEntries.length >= resultsShown || !resultsHasMore) {
    renderResults(currentEntries, resultsHasMore);
    return;
  }
  searchOffset += ENTRIES_PAGE_SIZE;
  await runSearch(false);
}


// Zeichen aus dem gemeinsamen Satz (shared/icons.js); was dort fehlt, im selben Rahmen (Strich 1.5).
const PIN_ICON = stackIcon.svg('<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>', 14, { cls: "know-ico" });
const CLIP_ICON = stackIcon.svg('<path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/>', 14, { cls: "know-ico" });
const THUMBS_UP_ICON = stackIcon.svg('<path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/>', 15);
const THUMBS_DOWN_ICON = stackIcon.svg('<path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3"/>', 15);
const CHECKBOX_ICON = stackIcon.svg('<rect x="3" y="3" width="18" height="18" rx="3"/>', 14, { cls: "know-ico" });
const WARN_ICON = stackIcon("warn", 16, { cls: "know-ico" });

// ts_headline liefert \x01/\x02 statt HTML rund um Treffer (siehe server.js) -- erst als Text
// escapen, dann die Marker durch echte <mark>-Tags ersetzen, statt dem Server-Snippet blind zu
// vertrauen (der Text darin stammt aus Problem/Lösung, also aus Nutzereingaben).
function renderSnippet(snippet) {
  if (!snippet) return "";
  const safe = escapeHtml(snippet).replace(/\x01/g, "<mark>").replace(/\x02/g, "</mark>");
  return `<div class="snippet">${safe}</div>`;
}

// removable=true fuer "Siehe auch" (selbst gesetzt, darf entfernt werden), false fuer "Verlinkt
// von" (automatischer Backlink der Gegenseite -- entfernen muesste dort geschehen, nicht hier).
function renderLinkRows(links, removable) {
  if (!links || links.length === 0) return `<p class="muted">Keine Verknüpfungen.</p>`;
  return links
    .map(
      (l) => `
      <div class="link-row">
        <button type="button" class="btn btn-ghost btn-sm know-title-btn link-open" data-id="${l.id}">${escapeHtml(l.title)}</button>
        ${removable ? `<button type="button" class="btn-icon is-danger link-remove" data-id="${l.id}" aria-label="Verknüpfung entfernen">${stackIcon("close", 16)}</button>` : ""}
      </div>`
    )
    .join("");
}

// Autocomplete-Feld zum Verknüpfen: die Vorschläge kommen live von /api/entries/lookup, ein
// Titel->ID-Cache merkt sich die zuletzt gesehenen Treffer, damit der Klick auf "Verknüpfen" die
// eingetippte Titel-Zeichenkette wieder in eine ID auflösen kann (ein <datalist> liefert nur Text).
function wireLinkAdd(entryId) {
  const input = document.getElementById("link-add-input");
  const addBtn = document.getElementById("link-add-btn");
  const suggestList = document.getElementById("link-suggest-list");
  if (!input || !addBtn) return; // ohne Recht „know.schreiben“ nicht angezeigt
  let titleToId = new Map();
  let lookupTimeout;
  input.addEventListener("input", () => {
    clearTimeout(lookupTimeout);
    const q = input.value.trim();
    if (!q) {
      suggestList.innerHTML = "";
      return;
    }
    lookupTimeout = setTimeout(async () => {
      const res = await fetch(`/api/entries/lookup?q=${encodeURIComponent(q)}&exclude=${entryId}`);
      const data = await res.json();
      titleToId = new Map((data.entries || []).map((it) => [it.title, it.id]));
      suggestList.innerHTML = (data.entries || [])
        .map((it) => `<option value="${escapeHtml(it.title)}">`)
        .join("");
    }, 250);
  });
  const commit = async () => {
    const linkedId = titleToId.get(input.value.trim());
    if (!linkedId) {
      showError("Bitte einen Eintrag aus der Liste auswählen.");
      return;
    }
    const res = await fetch(`/api/entries/${entryId}/links`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ linked_entry_id: linkedId }),
    });
    if (res.ok) {
      openDetail(entryId);
    } else {
      const data = await res.json().catch(() => ({}));
      showError(data.error || "Verknüpfen fehlgeschlagen");
    }
  };
  addBtn.addEventListener("click", commit);
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      commit();
    }
  });
}

// "Entstanden aus Ticket T-<Nr>" (Ausbau-Runde 2026-09-24 "Rückverweise"): nur wenn beides -- Nummer
// UND URL -- am Eintrag hängen (Altbestand vor diesem Feld hat keins von beiden, siehe schema.sql).
function ticketOriginLine(e) {
  if (!e.ticket_number || !e.ticket_url) return "";
  return `<div class="meta">Entstanden aus <a href="${escapeHtml(e.ticket_url)}" target="_blank" rel="noopener">Ticket ${window.stackFormat.ident(e.ticket_number)}</a></div>`;
}

function visibilityLabel(e) {
  if (e.visibility === "kunde") return `Kunde: ${escapeHtml(e.customer || "?")}${e.customer_inactive ? " (inaktiv)" : ""}`;
  if (e.visibility === "alle") return "Gilt für alle Kunden";
  return "Intern (kein Kundenbezug)";
}

// Skeleton statt reinem "Suche läuft..."-Text (Auftrag 2026-09-22, A11y/Shell): eine sichtbare,
// unaufdringliche Ladeandeutung für Sehende, plus eine sr-only-Ansage für Screenreader (das
// Pulsieren selbst ist rein dekorativ und über prefers-reduced-motion abgeschaltet, siehe
// styles.css) -- resultsEl trägt bereits aria-busy="true", das allein reicht als Ansage nicht immer.
function renderResultsSkeleton() {
  const rows = Array.from({ length: 4 }, () => `<div class="result-item skeleton-row" aria-hidden="true"></div>`).join("");
  resultsEl.innerHTML = `<span class="sr-only" role="status">Lädt Ergebnisse …</span>${rows}`;
}

// Kompakte Trefferzeilen (Design-Runde 2): Zeile 1 Titel, Kategorie, Kunde/Tags/Prüfung fällig
// und rechts Datum · Autor; Zeile 2 der Auszug, höchstens eine Zeile.
const RESULT_TAG_MAX = 3;
function renderResults(entries, hasMore) {
  resultsEl.innerHTML = "";
  const suffix = hasMore ? "+" : "";
  const shown = entries.slice(0, resultsShown);
  resultsHeadingEl.textContent =
    shown.length < entries.length || hasMore ? `Ergebnisse (${shown.length} von ${entries.length}${suffix})` : `Ergebnisse (${entries.length})`;
  if (entries.length === 0) {
    resultsEl.innerHTML = '<div class="empty">Keine Einträge gefunden.</div>';
    return;
  }
  for (const e of shown) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "result-item";
    item.addEventListener("click", () => openDetail(e.id));
    // Höchstens drei Tags je Treffer, der Rest als „+n“ (Titel nennt sie): sonst überlagern bis zu sechs Rahmen den Titel (WB-06).
    const allTags = e.tags || [];
    const rest = allTags.slice(RESULT_TAG_MAX);
    const tags =
      allTags.slice(0, RESULT_TAG_MAX).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("") +
      (rest.length ? `<span class="tag-more muted" title="${escapeHtml(rest.join(", "))}">+${rest.length}<span class="sr-only"> weitere Tags: ${escapeHtml(rest.join(", "))}</span></span>` : "");
    const customerBadge =
      e.visibility === "kunde" ? `<span class="tag customer-tag">${escapeHtml(e.customer)}${e.customer_inactive ? " · inaktiv" : ""}</span>` : "";
    // Verknüpfungen, soweit know sie kennt: nur Kunde (Badge) + "Siehe auch"-Verlinkungen zu
    // anderen Einträgen -- know hat kein Geräte-/Ticket-/Runbook-Datenmodell, anders als andere
    // Console-Module (UX-Konzept Abschnitt 5, "soweit Datenmodell es kennt").
    const linkCount = e.link_count || 0;
    const metaParts = [new Date(e.created_at).toLocaleDateString("de-DE"), escapeHtml(authorName(e.created_by))];
    if (linkCount > 0) metaParts.push(`${linkCount} Verknüpfung${linkCount === 1 ? "" : "en"}`);
    const feedbackLabel = feedbackSummaryLabel(e.helpful_count);
    if (feedbackLabel) metaParts.push(escapeHtml(feedbackLabel));
    const reviewOverdue = isEntryReviewDue(e, reviewIntervalMonthsFor(e.category));
    const overdueBadge = reviewOverdue ? `<span class="badge st-warn">${WARN_ICON}Prüfung fällig</span>` : "";
    item.innerHTML = `
      <span class="result-line">
        <span class="title">${e.pinned ? PIN_ICON : ""}${escapeHtml(e.title)}</span>
        <span class="result-cat">${escapeHtml(e.category)}</span>
        ${customerBadge}${tags}${overdueBadge}
        <span class="meta result-meta">${metaParts.join(" · ")}</span>
      </span>
      ${renderSnippet(e.snippet)}
    `;
    resultsEl.appendChild(item);
  }
  if (entries.length > shown.length || hasMore) {
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "btn btn-ghost load-more-btn";
    moreBtn.textContent = hasMore ? "Mehr laden" : `Mehr laden (${Math.min(RESULTS_STEP, entries.length - shown.length)} weitere)`;
    moreBtn.addEventListener("click", loadMoreResults);
    resultsEl.appendChild(moreBtn);
  }
}

// "Verwendet in Tickets" (Ausbau-Runde 2026-09-24 "Rückverweise"): eigener, nachgelagerter
// Ladeaufruf wie "Ähnliche Lösungen" -- ein Fehlschlag (tickets nicht erreichbar, Zeitlimit)
// blendet den ganzen Abschnitt aus statt einer Fehlermeldung (Vorgabe: Seite nie blockieren).
async function loadUsedInTicketsCard(entryId) {
  const section = document.getElementById("used-in-tickets-section");
  const container = document.getElementById("used-in-tickets-list");
  if (!section || !container) return;
  try {
    const res = await fetch(`/api/entries/${entryId}/tickets`);
    const data = await res.json().catch(() => ({}));
    const tickets = data && data.available !== false ? data.tickets || [] : [];
    if (tickets.length === 0) {
      section.hidden = true;
      return;
    }
    container.innerHTML = tickets
      .map(
        (t) =>
          `<div class="link-row"><a class="btn btn-ghost btn-sm" href="${escapeHtml(t.url || "#")}">${t.label || t.number ? window.stackFormat.ident(t.label || t.number) : "Ticket"}</a> ${escapeHtml(t.title || "")}${t.statusWord ? ` <span class="muted">— ${escapeHtml(t.statusWord)}</span>` : ""}</div>`
      )
      .join("");
    section.hidden = false;
  } catch {
    section.hidden = true;
  }
}

// "Ähnliche Lösungen" (UX-Konzept Abschnitt 5): eigener, nachgelagerter Ladeaufruf statt Teil von
// /api/entries/:id -- ein zusätzlicher Trigram-Scan muss die Detailansicht selbst nicht verzögern,
// und ein Fehlschlag hier soll nicht die ganze Detailansicht als "kaputt" erscheinen lassen.
async function loadSimilarEntries(entryId) {
  const container = document.getElementById("similar-list");
  if (!container) return;
  try {
    const res = await fetch(`/api/entries/${entryId}/similar`);
    if (!res.ok) throw friendlyFetchError.httpError(res, null);
    const data = await res.json();
    container.innerHTML = renderLinkRows(data.items, false);
    container.querySelectorAll(".link-open").forEach((btn) => {
      btn.addEventListener("click", () => openDetail(Number(btn.dataset.id)));
    });
  } catch {
    container.innerHTML = '<p class="muted">Ähnliche Einträge konnten nicht geladen werden.</p>';
  }
}

// Chips „Verknüpft" (Paket objektref, shared/related-chip.js): zum Eintrag (verknüpfte Tickets) und
// zu seinem Kunden (Tickets, Geräte, Durchläufe … aus allen Apps). Der Kunden-Chip nur mit zentraler
// Kennung — ein Freitext-Kunde hat keine Identität im Stack.
function entryRelatedHtml(e) {
  const R = window.stackRelated;
  const O = window.stackObjectRef;
  if (!R || !O) return "";
  const customer = e.customer_central_id || null;
  const chips = [R.chipHtml({ ref: O.formatRef({ app: "know", type: "entry", id: e.id }), customer, context: "Eintrag" })];
  if (customer) chips.push(R.chipHtml({ ref: O.formatRef({ app: "customers", type: "customer", id: customer }), customer, context: "Kunde" }));
  const html = chips.filter(Boolean).join("");
  return html ? `<div class="page-related">${html}</div>` : "";
}

// Adresse je Eintrag (WB-07): ?entry=<id> in der Adressleiste. Öffnen aus der Liste legt einen Verlaufseintrag an
// (Zurück schließt den Eintrag), ein Eintrag per Adresse beim Laden nicht (Schließen nimmt ?entry= nur heraus).
// Wechselt der offene Dialog auf einen anderen Eintrag (Verknüpfung, Ähnliche), ersetzt das den Eintrag in der
// Adresse, statt den Verlauf zu füllen.
let entryPushed = false;
let closingFromPopstate = false;
function entryLinkUrl(id) {
  const u = new URL(location.href);
  u.search = "";
  u.hash = "";
  u.searchParams.set("entry", String(id));
  return u.toString();
}
function entryParamFromLocation() {
  const v = new URLSearchParams(location.search).get("entry");
  return v && /^\d+$/.test(v) ? Number(v) : null;
}
// Adresse mit ?entry=<id>, alle übrigen Parameter (?customer=…) bleiben. entryLinkUrl dagegen ist der Link zum Teilen.
function entryPathWith(id) {
  const u = new URL(location.href);
  u.searchParams.set("entry", String(id));
  return u.pathname + u.search + u.hash;
}
function syncEntryUrl(id, wasOpen) {
  const current = entryParamFromLocation();
  if (current === id) return;
  const next = entryPathWith(id);
  if (wasOpen || current != null) history.replaceState({ entry: id }, "", next);
  else {
    history.pushState({ entry: id }, "", next);
    entryPushed = true;
  }
}
function unsyncEntryUrl() {
  if (closingFromPopstate) { closingFromPopstate = false; entryPushed = false; return; }
  if (entryPushed) {
    entryPushed = false;
    history.back();
  } else if (entryParamFromLocation() != null) {
    const u = new URL(location.href);
    u.searchParams.delete("entry");
    history.replaceState(null, "", u.pathname + u.search + u.hash);
  }
}
// Geändertes Bearbeiten-Formular: weder Zurück noch Esc, Klick daneben oder „Schließen“ verwerfen es still.
// editInitial = Stand der Felder beim Öffnen (editGuard.js), editEntryId = der Eintrag im Formular.
let editInitial = null;
let editEntryId = null;
let discardAsking = false;
function editFormDirty() {
  const form = detailDlg ? document.getElementById("edit-form") : null;
  return Boolean(form && form.isConnected && isFormDirty(editInitial, form));
}
function askDiscardEdit() {
  const p = DISCARD_PROMPT;
  return stackDialog.confirm(p.text, { title: p.title, confirmLabel: p.confirmLabel, cancelLabel: "Weiter bearbeiten" });
}
// Esc, Klick daneben, „Schließen“ (Dialog-Hook beforeClose): bei Änderungen erst fragen, dann erzwungen schließen.
function beforeCloseDetail(reason) {
  if (reason === "remove" || reason === "route" || !editFormDirty()) return true;
  if (!discardAsking) {
    discardAsking = true;
    mayDiscard({ dirty: true, ask: askDiscardEdit }).then((ok) => {
      discardAsking = false;
      if (ok && detailDlg) detailDlg.close(reason, { force: true });
    });
  }
  return false;
}
window.addEventListener("popstate", async () => {
  const id = entryParamFromLocation();
  // Der Browser ist schon zurück: bei ungespeicherten Änderungen fragen, bei „Weiter bearbeiten“ den
  // Eintrag wieder in die Adresse legen (neuer Verlaufseintrag, das Formular bleibt unangetastet).
  if (detailDlg && editFormDirty() && id !== editEntryId) {
    if (discardAsking) return;
    discardAsking = true;
    const ok = await mayDiscard({ dirty: true, ask: askDiscardEdit });
    discardAsking = false;
    if (!ok) {
      if (editEntryId != null && detailDlg) {
        history.pushState({ entry: editEntryId }, "", entryPathWith(editEntryId));
        entryPushed = true;
      }
      return;
    }
    editInitial = null;
  }
  if (id != null) {
    entryPushed = true;
    openDetail(id);
  } else if (detailDlg) {
    closingFromPopstate = true;
    detailDlg.close("popstate", { force: true });
  }
});

async function openDetail(id) {
  const wasOpen = detailDlg !== null;
  const res = await fetch(`/api/entries/${id}`);
  const e = await res.json().catch(() => ({}));
  // Kein Eintrag (gelöscht) oder Kunde im zentralen Papierkorb: Hinweis statt Daten.
  if (!res.ok) {
    detailContent.innerHTML = `<div class="empty-state"><h2>${escapeHtml(e.error === "Kunde im Papierkorb" ? "Kunde im Papierkorb" : "Eintrag nicht gefunden")}</h2>
      <p class="muted">${e.trashed ? "Der Kunde dieses Eintrags liegt im Papierkorb des Kundenstamms. Wird er dort wiederhergestellt, ist der Eintrag wieder sichtbar." : "Dieser Eintrag existiert nicht (mehr)."}</p></div>`;
    showDetailOverlay(wasOpen);
    return;
  }
  syncEntryUrl(e.id, wasOpen);
  const tInfo = getTemplateInfo(e.template);
  const isChecklist = tInfo.stepsStyle === "checklist";
  const steps = (e.solution_steps || []).map((s) => `<li>${isChecklist ? CHECKBOX_ICON : ""}${renderMarkdown(s)}</li>`).join("");
  const tags = (e.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join("");
  // Kundenportal (Tiefe-Runde portal-inhalte): Schalter je Eintrag; erlaubt nur für „alle Kunden“
  // oder einen aus dem Kundenstamm gewählten Kunden (zentrale Kennung).
  // Re-Audit R3 K-R1: eigenes Recht „know.portal“; der Kunde sieht die beim Freigeben
  // festgeschriebene Fassung, Änderungen erst nach „Neu freigeben“.
  const canPortal = can("know.portal");
  const portalAllowed = e.visibility === "alle" || (e.visibility === "kunde" && !!e.customer_central_id);
  const attachments = (e.attachments || [])
    .map(
      (a) => `
      <div class="attachment-row">
        <a href="/api/attachments/${a.id}/download" target="_blank">${CLIP_ICON}${escapeHtml(a.original_name)}</a>
        ${canPortal && e.portal_visible ? `<label class="check"><input type="checkbox" class="attachment-portal" data-id="${a.id}"${a.portal_visible ? " checked" : ""}> für Kunden</label>` : ""}
        ${can("know.anhaenge-loeschen") ? `<button type="button" class="btn-icon is-danger attachment-delete" data-id="${a.id}" aria-label="Anhang entfernen">${stackIcon("close", 16)}</button>` : ""}
      </div>`
    )
    .join("");
  const canDelete = can("know.loeschen") && (meState.isAdmin || (e.created_by && e.created_by === meState.user)) && (!e.portal_visible || canPortal);
  const releasedLine = e.portal_visible && e.portal_released_at
    ? `Freigegebene Fassung vom ${new Date(e.portal_released_at).toLocaleDateString("de-DE")}${e.portal_released_by ? ` (${escapeHtml(e.portal_released_by === "übernommen" ? "vor Einführung der Freigabe übernommen" : authorName(e.portal_released_by))})` : ""}`
    : "";
  const portalChangedNote = e.portal_changed
    ? `<div class="callout callout-warn portal-changed-note"><strong>Änderungen seit der Freigabe.</strong> Der Kunde sieht weiter die freigegebene Fassung${e.portal_released_at ? ` vom ${new Date(e.portal_released_at).toLocaleDateString("de-DE")}` : ""}.${canPortal ? ` <button type="button" class="btn btn-sm" id="portal-rerelease-btn">Neu freigeben</button>` : " Neu freigeben darf, wer das Recht „Anleitungen im Kundenportal freigeben“ hat."}</div>`
    : "";
  const canWrite = can("know.schreiben");
  const canShare = can("know.freigeben") && (meState.isAdmin || (e.created_by && e.created_by === meState.user));
  const reviewOverdue = isEntryReviewDue(e, e.review_interval_months);
  const reviewPending = needsInitialReview(e);
  const verifiedLine = e.last_verified_at
    ? `Zuletzt geprüft am ${new Date(e.last_verified_at).toLocaleDateString("de-DE")}${e.last_verified_by ? ` von ${escapeHtml(e.last_verified_by)}` : ""}`
    : "Noch nie geprüft";
  detailContent.innerHTML = `
    <h2>${e.pinned ? PIN_ICON : ""}${escapeHtml(e.title)}</h2>
    <div class="meta">${escapeHtml(e.category)} · erstellt von ${escapeHtml(authorName(e.created_by))} am ${new Date(e.created_at).toLocaleDateString("de-DE")}</div>
    <div class="meta">${visibilityLabel(e)}</div>
    ${entryRelatedHtml(e)}
    ${canPortal ? `<div class="meta portal-row">
      <label class="switch-line"><input type="checkbox" role="switch" id="detail-customer-portal"${e.portal_visible ? " checked" : ""}${portalAllowed ? "" : " disabled"}> Im Kundenportal zeigen</label>
      <span class="muted">${portalAllowed ? (e.visibility === "alle" ? "für alle Kunden mit Portalzugang" : "nur für diesen Kunden") : "nur bei „alle Kunden“ oder einem aus dem Kundenstamm gewählten Kunden"}${e.portal_visible ? " · Anhänge einzeln freigeben" : ""}</span>
    </div>` : e.portal_visible ? `<div class="meta">Im Kundenportal sichtbar</div>` : ""}
    ${releasedLine ? `<div class="meta muted">${releasedLine}</div>` : ""}
    ${portalChangedNote}
    ${ticketOriginLine(e)}
    ${
      reviewOverdue
        ? `<div class="review-overdue-banner">${WARN_ICON}${reviewPending ? "Prüfung ausstehend: automatisch aus einem Ticket erstellt, noch von niemandem geprüft" : `Prüfung überfällig (Intervall: ${e.review_interval_months} Monate)`}</div>`
        : ""
    }
    <div class="meta verify-row">
      <span>${verifiedLine}</span>
      ${canWrite ? `<button type="button" class="btn btn-ghost btn-sm" id="verify-btn">Als geprüft markieren</button>` : ""}
    </div>
    ${tags ? `<div class="entry-tags">${tags}</div>` : ""}
    ${e.context ? `<p><strong>${escapeHtml(tInfo.contextLabel)}:</strong></p>${renderMarkdown(e.context)}` : ""}
    <p><strong>${escapeHtml(tInfo.stepsLabel.replace(/ \(.*\)$/, ""))}:</strong></p>
    <ol class="${isChecklist ? "checklist" : ""}">${steps}</ol>
    <div class="attachment-list">${attachments}</div>
    <div class="links-section">
      <label>Siehe auch</label>
      <div id="links-outgoing" class="links-list">${renderLinkRows(e.links?.outgoing, canWrite)}</div>
      ${canWrite ? `<div class="link-add-row">
        <label for="link-add-input" class="sr-only">Eintrag verknüpfen</label>
        <input id="link-add-input" type="text" list="link-suggest-list" placeholder="Eintrag suchen und verknüpfen...">
        <datalist id="link-suggest-list"></datalist>
        <button type="button" class="btn btn-ghost" id="link-add-btn">Verknüpfen</button>
      </div>` : ""}
      ${
        (e.links?.incoming || []).length > 0
          ? `<label class="muted">Verlinkt von</label><div id="links-incoming" class="links-list">${renderLinkRows(e.links.incoming, false)}</div>`
          : ""
      }
    </div>
    <div class="links-section" id="similar-section">
      <label>Ähnliche Lösungen</label>
      <div id="similar-list" class="links-list">${stackText.loadingHtml()}</div>
    </div>
    <div class="links-section" id="used-in-tickets-section" hidden>
      <label>Verwendet in Tickets</label>
      <div id="used-in-tickets-list" class="links-list"></div>
    </div>
    <div class="feedback-row">
      <span class="muted">War das hilfreich?</span>
      <button type="button" class="btn-icon feedback-btn" id="feedback-yes" title="Hilfreich" aria-label="Hilfreich">${THUMBS_UP_ICON}</button>
      <button type="button" class="btn-icon feedback-btn" id="feedback-no" title="Nicht hilfreich" aria-label="Nicht hilfreich">${THUMBS_DOWN_ICON}</button>
      <span class="muted" id="feedback-counts">${e.feedback ? `${e.feedback.helpful_count} · ${e.feedback.not_helpful_count}` : ""}</span>
      <span class="muted" id="feedback-thanks" role="status"></span>
    </div>
    ${canWrite ? `<div class="field">
      <span class="field-label" id="detail-files-label">Dateien anhängen</span>
      <label for="file-input-${e.id}" class="drop-zone drop-zone-sm" id="detail-drop-zone">
        <span>Dateien hierher ziehen oder hier klicken — mehrere möglich, je Datei höchstens 25 MB</span>
        <input type="file" id="file-input-${e.id}" class="sr-only" multiple aria-labelledby="detail-files-label">
      </label>
      <ul class="file-queue" id="detail-file-queue" aria-live="polite"></ul>
    </div>` : ""}
    <div class="actions">
      ${canWrite ? `<button class="btn btn-primary" id="detail-edit-btn">Bearbeiten</button>` : ""}
      <div class="more-menu">
        <button type="button" class="btn btn-secondary" id="detail-more-btn" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="detail-more-list" aria-label="Weitere Aktionen zu diesem Eintrag">${stackIcon("more", 16)} Mehr</button>
        <div class="menu more-menu-list" id="detail-more-list" role="menu" aria-label="Weitere Aktionen zu diesem Eintrag" hidden>
          <button type="button" class="menu-item" role="menuitem" id="detail-link-btn">Link kopieren<span class="menu-hint">Adresse dieses Eintrags</span></button>
          <a class="menu-item" role="menuitem" href="/api/entries/${e.id}/pdf" target="_blank">Als PDF exportieren</a>
          <button type="button" class="menu-item" role="menuitem" id="detail-history-btn">Verlauf</button>
          ${canShare ? `<button type="button" class="menu-item" role="menuitem" id="detail-share-btn">Freigeben</button>` : ""}
          ${canWrite ? `<button type="button" class="menu-item" role="menuitem" id="detail-pin-btn">${e.pinned ? "Nicht mehr anpinnen" : "Anpinnen"}</button>` : ""}
          <button type="button" class="menu-item" role="menuitem" id="detail-portal-btn">Zum Wissensportal</button>
          ${canDelete ? `<button type="button" class="menu-item is-danger" role="menuitem" id="detail-delete-btn">Löschen</button>` : ""}
        </div>
      </div>
    </div>
  `;
  // Wired here rather than with onclick= attributes: inline handlers count as inline script
  // under CSP, and keeping them out is what allows script-src to stay strict.
  const detailDropZone = document.getElementById("detail-drop-zone");
  if (detailDropZone) {
    const input = document.getElementById(`file-input-${e.id}`);
    const listEl = document.getElementById("detail-file-queue");
    // Hochladen sofort nach Auswahl/Ablegen (vorher: eine Datei wählen, dann „Hochladen“).
    wireDropZone(detailDropZone, input, async (files) => {
      const queue = addToQueue([], files);
      const rerender = () => renderFileQueue(listEl, queue);
      input.disabled = true;
      const failed = await uploadQueue(e.id, queue, rerender);
      input.disabled = false;
      await openDetail(e.id);
      if (failed) {
        const reasons = queue.filter((q) => q.status === "fehler" || q.status === "zu-gross")
          .map((q) => `${q.file.name} (${queueStatusLabel(q).replace(/^✕ /, "")})`).join(", ");
        stackDialog.warn(`${failed} Datei(en) nicht hochgeladen: ${reasons}.`);
      }
    });
  }
  document.getElementById("detail-edit-btn")?.addEventListener("click", () => editEntry(e));
  document.getElementById("detail-link-btn").addEventListener("click", () => {
    stackCopy(document.getElementById("detail-more-btn"), entryLinkUrl(e.id), { announce: "Link zum Eintrag kopiert" });
  });
  document.getElementById("detail-history-btn").addEventListener("click", () => openHistory(e));
  document.getElementById("detail-share-btn")?.addEventListener("click", () => openSharePanel(e));
  document.getElementById("detail-pin-btn")?.addEventListener("click", () => togglePin(e.id, !e.pinned));
  // Wissensportal (portal.js): Eintrag in einen eigenen oder globalen Bereich legen.
  document.getElementById("detail-portal-btn").addEventListener("click", () => window.knowPortal && window.knowPortal.addEntry(e));
  document.getElementById("verify-btn")?.addEventListener("click", async () => {
    await fetch(`/api/entries/${e.id}/verify`, { method: "PATCH" });
    openDetail(e.id);
  });
  if (canDelete) {
    document.getElementById("detail-delete-btn").addEventListener("click", () => deleteEntry(e.id, { portalVisible: !!e.portal_visible }));
  }
  document.getElementById("portal-rerelease-btn")?.addEventListener("click", async () => {
    const who = e.visibility === "alle" ? "allen Kunden mit Portalzugang" : "den Kontakten dieses Kunden mit Portalzugang";
    if (!await stackDialog.confirm(`Den aktuellen Stand im Kundenportal ${who} zeigen? Er ersetzt die bisher freigegebene Fassung.`, { title: "Neu freigeben", confirmLabel: "Freigeben" })) return;
    const r = await fetch(`/api/entries/${e.id}/portal`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ visible: true }) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      stackDialog.error(data.error || "Freigeben fehlgeschlagen");
      return;
    }
    openDetail(e.id);
  });
  document.getElementById("detail-customer-portal")?.addEventListener("change", async (ev) => {
    const box = ev.target;
    const want = box.checked;
    box.checked = !want;
    if (want) {
      const who = e.visibility === "alle" ? "allen Kunden mit Portalzugang" : "den Kontakten dieses Kunden mit Portalzugang";
      if (!await stackDialog.confirm(`Diesen Eintrag im Kundenportal ${who} zeigen? Sichtbar sind Titel, Kategorie, Beschreibung und Schritte im jetzigen Stand, Anhänge nur einzeln freigegeben. Spätere Änderungen sieht der Kunde erst nach einer neuen Freigabe.`, { title: "Im Kundenportal zeigen", confirmLabel: "Zeigen" })) return;
    }
    const r = await fetch(`/api/entries/${e.id}/portal`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ visible: want }) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      stackDialog.error(data.error || "Speichern fehlgeschlagen");
      return;
    }
    openDetail(e.id);
  });
  detailContent.querySelectorAll(".attachment-portal").forEach((box) => {
    box.addEventListener("change", async () => {
      const want = box.checked;
      box.disabled = true;
      const r = await fetch(`/api/attachments/${box.dataset.id}/portal`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ visible: want }) });
      box.disabled = false;
      if (!r.ok) {
        box.checked = !want;
        const data = await r.json().catch(() => ({}));
        stackDialog.error(data.error || "Speichern fehlgeschlagen");
      }
    });
  });
  detailContent.querySelectorAll(".attachment-delete").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm("Anhang wirklich entfernen?")) return;
      await fetch(`/api/attachments/${btn.dataset.id}`, { method: "DELETE" });
      openDetail(e.id);
    });
  });
  detailContent.querySelectorAll(".link-open").forEach((btn) => {
    btn.addEventListener("click", () => openDetail(Number(btn.dataset.id)));
  });
  detailContent.querySelectorAll(".link-remove").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await fetch(`/api/entries/${e.id}/links/${btn.dataset.id}`, { method: "DELETE" });
      openDetail(e.id);
    });
  });
  wireLinkAdd(e.id);
  loadSimilarEntries(e.id);
  loadUsedInTicketsCard(e.id);
  ["feedback-yes", "feedback-no"].forEach((btnId, i) => {
    document.getElementById(btnId).addEventListener("click", async () => {
      await fetch(`/api/entries/${e.id}/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ helpful: i === 0 }),
      });
      document.getElementById("feedback-thanks").textContent = "Danke!";
      document.getElementById("feedback-yes").disabled = true;
      document.getElementById("feedback-no").disabled = true;
    });
  });
  showDetailOverlay(wasOpen);
}

// Inhalte eines festen Halters (Detail, Vorschau) in einen stackDialog.open setzen und beim Schließen
// zurücklegen: die Elemente (ids, Eingaben, Verlauf) bleiben dieselben, nur der Rahmen kommt aus shared.
function openFromHolder(holder, options) {
  const frag = document.createDocumentFragment();
  while (holder.firstChild) frag.appendChild(holder.firstChild);
  const dlg = stackDialog.open(frag, {
    ...options,
    onClose(reason) {
      while (dlg.card.firstChild) holder.appendChild(dlg.card.firstChild);
      if (options.onClose) options.onClose(reason);
    },
  });
  return dlg;
}

// Name des Dialogs folgt der Überschrift der gerade gezeigten Ansicht (Inhalt wird bei offenem Dialog getauscht).
function labelDetailDialog() {
  const card = detailDlg.card;
  const h = detailContent.querySelector("h2, h1");
  if (h) {
    if (!h.id) h.id = "detail-title";
    card.setAttribute("aria-labelledby", h.id);
    card.removeAttribute("aria-label");
  } else {
    card.removeAttribute("aria-labelledby");
    card.setAttribute("aria-label", "Eintrag-Details");
  }
}

function showDetailOverlay(wasOpen) {
  if (!detailDlg) {
    detailDlg = openFromHolder(detailHolder, {
      label: "Eintrag-Details",
      className: "detail-card",
      initialFocus: detailClose,
      beforeClose: beforeCloseDetail,
      onClose: () => { detailDlg = null; editInitial = null; editEntryId = null; unsyncEntryUrl(); },
    });
  }
  labelDetailDialog();
  detailClose.focus();
}

const HISTORY_FIELD_LABELS = { category: "Kategorie", visibility: "Sichtbarkeit", customer: "Kunde", template: "Vorlage" };

// diffWords kommt aus dem separat geladenen diff.js (siehe index.html) -- dieselbe Datei nutzt
// auch der node--test-Test, damit die Diff-Logik unabhängig vom DOM geprüft werden kann.
function renderDiffHtml(tokens) {
  if (!tokens || tokens.length === 0) return "";
  return tokens
    .map((t) => {
      const val = escapeHtml(t.value);
      if (t.type === "added") return `<ins class="diff-added">${val}</ins>`;
      if (t.type === "removed") return `<del class="diff-removed">${val}</del>`;
      return val;
    })
    .join("");
}

// Verlauf-Tab: reuses the detail overlay like editEntry/openGapsPanel. `versions` sind neueste
// zuerst; jede Zeile speichert den Stand VOR der jeweiligen Bearbeitung (siehe snapshotVersion in
// server.js), darum ist der Diff pro Zeile immer (diese Zeile → die davor/darüber in der Liste).
async function openHistory(entry) {
  const wasOpen = detailDlg !== null;
  const res = await fetch(`/api/entries/${entry.id}/versions`);
  const data = await res.json();
  const versions = data.versions || [];
  const timeline = [entry, ...versions];
  let rowsHtml = "";
  for (let k = 1; k < timeline.length; k++) {
    const newer = timeline[k - 1];
    const older = timeline[k];
    const titleDiff = renderDiffHtml(diffWords(older.title, newer.title));
    const contextDiff = renderDiffHtml(diffWords(older.context, newer.context));
    const stepsDiff = renderDiffHtml(
      diffWords((older.solution_steps || []).join("\n"), (newer.solution_steps || []).join("\n"))
    );
    const metaChanges = Object.keys(HISTORY_FIELD_LABELS)
      .filter((f) => older[f] !== newer[f])
      .map(
        (f) =>
          `<div class="diff-meta">${HISTORY_FIELD_LABELS[f]}: <del class="diff-removed">${escapeHtml(older[f] || "–")}</del> → <ins class="diff-added">${escapeHtml(newer[f] || "–")}</ins></div>`
      )
      .join("");
    const tInfo = getTemplateInfo(newer.template);
    rowsHtml += `
      <div class="history-entry">
        <div class="history-meta">${escapeHtml(authorName(older.changed_by) || "unbekannt")} · ${new Date(older.changed_at).toLocaleString("de-DE")}</div>
        <div class="diff-block"><strong>Titel:</strong> ${titleDiff}</div>
        <div class="diff-block"><strong>${escapeHtml(tInfo.contextLabel)}:</strong> ${contextDiff || '<span class="muted">(leer)</span>'}</div>
        <div class="diff-block"><strong>${escapeHtml(tInfo.stepsLabel.replace(/ \(.*\)$/, ""))}:</strong><br>${stepsDiff}</div>
        ${metaChanges}
        <button type="button" class="btn btn-ghost history-restore" data-version-id="${older.id}">Diese Version wiederherstellen</button>
      </div>`;
  }
  detailContent.innerHTML = `
    <h2>Verlauf</h2>
    ${rowsHtml || '<p class="muted">Noch keine Bearbeitungen – der Eintrag ist unverändert seit der Erstellung.</p>'}
    <p class="muted">Ursprünglich erstellt von ${escapeHtml(authorName(entry.created_by) || "unbekannt")} am ${new Date(entry.created_at).toLocaleDateString("de-DE")}.</p>
    <div class="actions"><button type="button" class="btn btn-ghost" id="history-back-btn">Zurück</button></div>
  `;
  document.getElementById("history-back-btn").addEventListener("click", () => openDetail(entry.id));
  detailContent.querySelectorAll(".history-restore").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const portalHint = entry.portal_visible ? " Der Kunde sieht im Kundenportal weiter die freigegebene Fassung, bis der Eintrag neu freigegeben wird." : "";
      if (!await stackDialog.confirm(`Diese Version wiederherstellen? Der aktuelle Stand wird dabei selbst als neue Verlaufsversion gesichert.${portalHint}`)) return;
      const restoreRes = await fetch(`/api/entries/${entry.id}/versions/${btn.dataset.versionId}/restore`, { method: "POST" });
      if (restoreRes.ok) {
        openDetail(entry.id);
        runSearch();
      } else {
        const errData = await restoreRes.json().catch(() => ({}));
        showError(errData.error || "Wiederherstellen fehlgeschlagen");
      }
    });
  });
  showDetailOverlay(wasOpen);
}

const SHARE_STATUS_LABELS = { aktiv: "Aktiv", abgelaufen: "Abgelaufen", widerrufen: "Widerrufen" };

// Freigabelinks: Verwaltung (erstellen/widerrufen) für den Ersteller -- die eigentliche, oeffentliche
// Leseseite ist server.js' /share/:token, kein Teil dieser (SSO-geschuetzten) SPA.
async function openSharePanel(entry) {
  const wasOpen = detailDlg !== null;
  const res = await fetch(`/api/entries/${entry.id}/share`);
  const data = await res.json();
  const links = data.links || [];
  const rows = links
    .map((l) => {
      const url = `${location.origin}/share/${l.token}`;
      const expiry = l.expires_at ? `läuft ab am ${new Date(l.expires_at).toLocaleDateString("de-DE")}` : "kein Ablauf";
      return `
      <div class="share-row">
        <div class="share-row-main">
          <span class="tag share-status-${l.status}">${SHARE_STATUS_LABELS[l.status]}</span>
          <span class="muted">${expiry} · ${l.view_count} Aufruf${l.view_count === 1 ? "" : "e"}${l.last_viewed_at ? `, zuletzt am ${new Date(l.last_viewed_at).toLocaleDateString("de-DE")}` : ""}</span>
        </div>
        ${
          l.status === "aktiv"
            ? `<div class="share-row-actions">
                 <input type="text" readonly value="${escapeHtml(url)}" class="share-url-input">
                 <button type="button" class="btn btn-ghost share-copy" data-url="${escapeHtml(url)}">Kopieren</button>
                 <button type="button" class="btn btn-ghost share-revoke" data-id="${l.id}">Widerrufen</button>
               </div>`
            : ""
        }
      </div>`;
    })
    .join("");
  detailContent.innerHTML = `
    <h2>Freigabelink</h2>
    <p class="muted">Read-only-Link ohne Login, z.B. für Kunden. Läuft nach Ablauf automatisch ab oder kann jederzeit widerrufen werden.</p>
    ${rows || '<p class="muted">Noch kein Freigabelink für diesen Eintrag.</p>'}
    <div class="share-create-row">
      <label for="share-expires-input">Ablauf in Tagen (leer = kein Ablauf)</label>
      <input type="number" id="share-expires-input" min="1" max="365" value="30">
      <button type="button" class="btn btn-primary" id="share-create-btn">Neuen Link erstellen</button>
    </div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="share-back-btn">Zurück</button></div>
  `;
  document.getElementById("share-back-btn").addEventListener("click", () => openDetail(entry.id));
  detailContent.querySelectorAll(".share-copy").forEach((btn) => {
    btn.addEventListener("click", () => stackCopy(btn, btn.dataset.url));
  });
  detailContent.querySelectorAll(".share-revoke").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!await stackDialog.confirm("Diesen Freigabelink wirklich widerrufen? Er funktioniert danach nicht mehr.")) return;
      await fetch(`/api/entries/${entry.id}/share/${btn.dataset.id}`, { method: "DELETE" });
      openSharePanel(entry);
    });
  });
  document.getElementById("share-create-btn").addEventListener("click", async () => {
    const raw = document.getElementById("share-expires-input").value.trim();
    const create = (confirmed) =>
      fetch(`/api/entries/${entry.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expires_in_days: raw === "" ? null : Number(raw), confirmed }),
      });
    let createRes = await create(false);
    // Interne und kundenspezifische Einträge: ausdrücklich bestätigen lassen (Server liefert den Grund).
    if (createRes.status === 409) {
      const warn = await createRes.json().catch(() => ({}));
      if (!warn.needsConfirm) return showError(warn.error || "Erstellen fehlgeschlagen");
      const ok = await stackDialog.confirm(`${warn.error} Trotzdem einen Freigabelink erstellen?`, { title: "Freigabelink bestätigen", confirmLabel: "Trotzdem freigeben" });
      if (!ok) return;
      createRes = await create(true);
    }
    if (createRes.ok) {
      openSharePanel(entry);
    } else {
      const errData = await createRes.json().catch(() => ({}));
      showError(errData.error || "Erstellen fehlgeschlagen");
    }
  });
  showDetailOverlay(wasOpen);
}

// Reuses the detail overlay's own content area rather than a separate modal, matching the
// gaps/low-feedback panels' pattern -- Abbrechen just re-renders the read-only detail view.
function editEntry(e) {
  const catOptions = categories
    .map((c) => `<option value="${escapeHtml(c)}" ${c === e.category ? "selected" : ""}>${escapeHtml(c)}</option>`)
    .join("");
  const templateOptions = templates
    .map((t) => `<option value="${escapeHtml(t.key)}" ${t.key === e.template ? "selected" : ""}>${escapeHtml(t.label)}</option>`)
    .join("");
  // Felder im Raster (tokens.css .form-grid, 2026-09-29): Titel/Kategorie/Vorlage/Sichtbarkeit
  // nebeneinander, Textbereiche und Tags über die volle Breite — statt einer langen Spalte.
  detailContent.innerHTML = `
    <h2>Eintrag bearbeiten</h2>
    ${e.portal_visible ? `<div class="callout callout-warn portal-changed-note">Dieser Eintrag ist im Kundenportal sichtbar. Der Kunde sieht Änderungen erst, wenn sie neu freigegeben werden.</div>` : ""}
    <form class="form-grid" id="edit-form" novalidate>
      <div class="field is-full"><label for="edit-title">Titel</label>
        <input id="edit-title" type="text" maxlength="70" value="${escapeHtml(e.title)}"></div>
      <div class="field"><label for="edit-category">Kategorie</label>
        <select id="edit-category">${catOptions}</select></div>
      <div class="field"><label for="edit-template">Vorlage</label>
        <select id="edit-template">${templateOptions}</select></div>
      <div class="field"><label for="edit-visibility">Sichtbarkeit</label>
        <select id="edit-visibility">
          <option value="intern" ${e.visibility === "intern" ? "selected" : ""}>Intern (allgemein, kein Kundenbezug)</option>
          <option value="kunde" ${e.visibility === "kunde" ? "selected" : ""}>Kundenspezifisch</option>
          <option value="alle" ${e.visibility === "alle" ? "selected" : ""}>Gilt für alle Kunden</option>
        </select></div>
      <div id="edit-customer-row" class="field ${e.visibility === "kunde" ? "" : "hidden"}">
        <label for="edit-customer">Kunde</label>
        <input id="edit-customer" type="text" list="customer-datalist" value="${escapeHtml(e.customer || "")}">
      </div>
      <div class="field"><label for="edit-tags">Tags (erstes = Marke/Produkt, höchstens 5)</label>
        <input id="edit-tags" type="text" value="${escapeHtml((e.tags || []).join(", "))}" data-tag-input data-tag-max="5" list="know-tag-options" data-tag-suggestions="know-tag-options"></div>
      <div class="field"><label for="edit-context" id="edit-context-label">Problem</label>
        <textarea id="edit-context" rows="3">${escapeHtml(e.context || "")}</textarea>
        <div class="md-preview" id="edit-context-preview"></div></div>
      <div class="field"><label for="edit-solution" id="edit-solution-label">Lösung</label>
        <textarea id="edit-solution" rows="7">${escapeHtml((e.solution_steps || []).join("\n"))}</textarea>
        <div class="md-preview" id="edit-solution-preview"></div>
        <span class="hint">Bild aus der Zwischenablage einfügen (Strg+V) fügt es direkt als Anhang ein.</span></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="edit-cancel-btn">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="edit-save-btn">Speichern</button>
      </div>
    </form>
  `;
  document.getElementById("edit-visibility").addEventListener("change", (ev) =>
    toggleCustomerRow(ev.target, document.getElementById("edit-customer-row"))
  );
  applyTemplateLabels(e.template, document.getElementById("edit-context-label"), document.getElementById("edit-solution-label"));
  document.getElementById("edit-template").addEventListener("change", (ev) =>
    applyTemplateLabels(ev.target.value, document.getElementById("edit-context-label"), document.getElementById("edit-solution-label"))
  );
  const editContextEl = document.getElementById("edit-context");
  const editSolutionEl = document.getElementById("edit-solution");
  wireMarkdownPreview(editContextEl, document.getElementById("edit-context-preview"), renderContextPreview);
  wireMarkdownPreview(editSolutionEl, document.getElementById("edit-solution-preview"), renderStepsPreview);
  wireImagePaste(editContextEl, e.id);
  wireImagePaste(editSolutionEl, e.id);
  editEntryId = e.id;
  editInitial = null;
  // Erst nach dem Einhängen der Felder-Bausteine (shared/tag-input.js ergänzt per MutationObserver das
  // Eingabefeld "edit-tags-entry"): sonst gilt ein unberührtes Formular sofort als geändert.
  const snapshotFor = e.id;
  setTimeout(() => {
    const form = document.getElementById("edit-form");
    if (form && editEntryId === snapshotFor) editInitial = formSnapshot(form);
  }, 0);
  // Wie Zurück: bei geänderten Feldern erst fragen (editGuard), „Weiter bearbeiten“ lässt alles stehen.
  document.getElementById("edit-cancel-btn").addEventListener("click", async () => {
    if (editFormDirty() && !(await mayDiscard({ dirty: true, ask: askDiscardEdit }))) return;
    editInitial = null;
    openDetail(e.id);
  });
  document.getElementById("edit-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const customerName = document.getElementById("edit-customer").value.trim();
    // Wie im Composer: central_id nur bei exaktem Treffer im Kundenstamm setzen. Blieb der Name
    // dabei unverändert (Nutzer hat das Feld gar nicht angefasst), die bereits vorhandene
    // Verknüpfung des Eintrags beibehalten -- sonst würde ein kurzzeitig nicht erreichbarer
    // Kundenstamm (leere knownCustomers-Liste) beim nächsten Speichern die Verknüpfung löschen.
    const matchedCustomer = knownCustomers.find((c) => c.name === customerName);
    const customerCentralId = matchedCustomer
      ? matchedCustomer.id
      : customerName === (e.customer || "").trim()
      ? e.customer_central_id || null
      : null;
    const payload = {
      title: document.getElementById("edit-title").value.trim(),
      category: document.getElementById("edit-category").value,
      tags: document.getElementById("edit-tags").value.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 5),
      context: document.getElementById("edit-context").value.trim(),
      solution_steps: document
        .getElementById("edit-solution")
        .value.split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
      visibility: document.getElementById("edit-visibility").value,
      customer: customerName,
      customer_central_id: customerCentralId,
      template: document.getElementById("edit-template").value,
      // Stand beim Öffnen — hat inzwischen jemand anderes gespeichert, antwortet der Server 409.
      expected_updated_at: e.updated_at || null,
    };
    if (!payload.title || payload.solution_steps.length === 0) {
      showError("Titel und mindestens ein Lösungsschritt sind Pflicht.");
      return;
    }
    if (payload.visibility === "kunde" && !payload.customer) {
      showError("Bei Sichtbarkeit 'Kundenspezifisch' ist ein Kundenname erforderlich.");
      return;
    }
    if (!payload.context && !await stackDialog.confirm('Kein "Problem"-Text angegeben — Einträge sollten einheitlich erst das Problem, dann die Lösung zeigen. Trotzdem ohne speichern?')) {
      return;
    }
    const res = await fetch(`/api/entries/${e.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      openDetail(e.id);
      loadCustomers();
      loadTags();
      runSearch();
    } else if (res.status === 409) {
      const data = await res.json().catch(() => ({}));
      const reload = await stackDialog.confirm(`${data.error || "Der Eintrag wurde inzwischen geändert."} Deine Änderungen sind nicht gespeichert — kopiere sie bei Bedarf, bevor du die aktuelle Fassung lädst.`, {
        title: "Bearbeitungskonflikt",
        confirmLabel: "Aktuelle Fassung laden",
      });
      if (reload) openDetail(e.id);
    } else {
      const data = await res.json().catch(() => ({}));
      showError(data.error || "Speichern fehlgeschlagen");
    }
  });
}

function closeDetailOverlay() {
  if (detailDlg) detailDlg.close();
}

window.togglePin = async (id, pinned) => {
  await fetch(`/api/entries/${id}/pin`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pinned }),
  });
  openDetail(id);
  runSearch();
};

window.deleteEntry = async (id, { portalVisible = false } = {}) => {
  const ok = portalVisible
    ? await stackDialog.confirm("Dieser Eintrag ist im Kundenportal sichtbar. Beim Löschen verschwindet die Anleitung auch beim Kunden. Wirklich löschen?", { title: "Portal-Eintrag löschen", confirmLabel: "Löschen" })
    : await stackDialog.confirm("Diesen Eintrag wirklich löschen?");
  if (!ok) return;
  const res = await fetch(`/api/entries/${id}`, { method: "DELETE" });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    showError(data.error || "Löschen fehlgeschlagen");
    return;
  }
  closeDetailOverlay();
  runSearch();
};

detailClose.addEventListener("click", closeDetailOverlay);
// Klick auf den Hintergrund schließt (nur wenn er dort begann) – das macht stackDialog.open.

// Reuses the same detail overlay (focus trap, Escape-to-close, etc. already wired for entries) to
// show the assistant's own unanswered-question log — a direct list of real KB gaps, not a guess.
async function openGapsPanel() {
  const wasOpen = detailDlg !== null;
  const res = await fetch("/api/assistant-log/gaps");
  const data = await res.json();
  const rows = (data.items || [])
    .map(
      (g) => `
      <div class="result-row">
        <span>${escapeHtml(g.question)}${g.times_asked > 1 ? ` <span class="muted">(${g.times_asked}×)</span>` : ""}</span>
        <span class="muted">${new Date(g.asked_at).toLocaleDateString("de-DE")}</span>
      </div>`
    )
    .join("");
  detailContent.innerHTML = `
    <h2>Wissenslücken</h2>
    <p class="muted">Fragen, auf die der KI-Assistent keine passende Antwort in euren Einträgen gefunden hat — zeigt, was in den Einträgen noch fehlt.</p>
    ${rows || `<p class="muted">Keine offenen Lücken — der Assistent fand bisher zu jeder Frage etwas Passendes.</p>`}
  `;
  showDetailOverlay(wasOpen);
}
document.getElementById("gaps-btn").addEventListener("click", () => {
  closeToolsMenu();
  openGapsPanel();
});

// Same overlay-reuse pattern as openGapsPanel — a triage queue for entries with at least one 👎,
// worst ratio first, so feedback collected on the detail view actually gets looked at somewhere.
async function openLowFeedbackPanel() {
  const wasOpen = detailDlg !== null;
  const res = await fetch("/api/entries-low-feedback");
  const data = await res.json();
  const rows = (data.items || [])
    .map(
      (e) => `
      <div class="result-row">
        <button type="button" class="btn btn-ghost btn-sm know-title-btn low-feedback-open" data-id="${e.id}">${escapeHtml(e.title)}</button>
        <span class="muted">${THUMBS_UP_ICON} ${e.helpful_count} · ${THUMBS_DOWN_ICON} ${e.not_helpful_count}</span>
      </div>`
    )
    .join("");
  detailContent.innerHTML = `
    <h2>Kritisches Feedback</h2>
    <p class="muted">Einträge mit mindestens einer "nicht hilfreich"-Rückmeldung, schlechtestes Verhältnis zuerst.</p>
    ${rows || `<p class="muted">Kein kritisches Feedback bisher.</p>`}
  `;
  detailContent.querySelectorAll(".low-feedback-open").forEach((btn) => {
    btn.addEventListener("click", () => openDetail(Number(btn.dataset.id)));
  });
  showDetailOverlay(wasOpen);
}
document.getElementById("low-feedback-btn").addEventListener("click", () => {
  closeToolsMenu();
  openLowFeedbackPanel();
});

// Triage-Liste für den Review-Zyklus: (zuletzt geprüft, sonst erstellt) + Kategorie-Intervall
// liegt in der Vergangenheit. "Bestätigen" direkt in der Zeile, kein Umweg über den Eintrag.
async function openReviewDuePanel() {
  const wasOpen = detailDlg !== null;
  const res = await fetch("/api/entries-review-due");
  const data = await res.json();
  const rows = (data.items || [])
    .map(
      (e) => `
      <div class="result-row">
        <span>
          <button type="button" class="btn btn-ghost btn-sm know-title-btn review-due-open" data-id="${e.id}">${escapeHtml(e.title)}</button>
          <span class="muted"> · ${escapeHtml(e.category)} · ${e.last_verified_at ? `zuletzt geprüft ${new Date(e.last_verified_at).toLocaleDateString("de-DE")}` : "noch nie geprüft"}${e.ticket_number ? ` · aus Ticket ${escapeHtml(e.ticket_number)}` : ""}</span>
        </span>
        <button type="button" class="btn btn-ghost review-due-confirm" data-id="${e.id}">Bestätigen</button>
      </div>`
    )
    .join("");
  detailContent.innerHTML = `
    <h2>Prüfung fällig</h2>
    <p class="muted">Einträge, deren Kategorie-Prüfintervall seit der letzten Prüfung (oder Erstellung) abgelaufen ist.</p>
    ${rows || `<p class="muted">Nichts fällig — alle Einträge wurden rechtzeitig geprüft.</p>`}
  `;
  detailContent.querySelectorAll(".review-due-open").forEach((btn) => {
    btn.addEventListener("click", () => openDetail(Number(btn.dataset.id)));
  });
  detailContent.querySelectorAll(".review-due-confirm").forEach((btn) => {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      await fetch(`/api/entries/${btn.dataset.id}/verify`, { method: "PATCH" });
      openReviewDuePanel();
    });
  });
  showDetailOverlay(wasOpen);
}
document.getElementById("review-due-btn").addEventListener("click", () => {
  closeToolsMenu();
  openReviewDuePanel();
});

// K1: Kundeneinträge ohne eindeutige Zuordnung zum Kundenstamm. know verknüpft Namen beim Start
// automatisch, wenn genau ein Kunde passt; Mehrdeutiges/Unbekanntes landet hier zur Klärung (im
// Eintrag den Kunden aus der Liste wählen und speichern).
const LINK_REASON_LABELS = { mehrdeutig: "! mehrdeutig", unbekannt: "? unbekannt" };
async function openCustomerLinksPanel() {
  const wasOpen = detailDlg !== null;
  const res = await fetch("/api/customer-links");
  const data = await res.json().catch(() => ({ issues: [] }));
  const rows = (data.issues || [])
    .map(
      (i) => `
      <div class="result-row">
        <span>
          <button type="button" class="btn btn-ghost btn-sm know-title-btn customer-link-open" data-id="${i.entry_id}">${escapeHtml(i.title)}</button>
          <span class="muted"> · Kunde „${escapeHtml(i.customer)}“ · ${escapeHtml(LINK_REASON_LABELS[i.reason] || i.reason)}${
            i.reason === "mehrdeutig" && Array.isArray(i.candidates) && i.candidates.length
              ? ` (${i.candidates.map((c) => escapeHtml(c.name || c.id)).join(", ")})`
              : ""
          }</span>
        </span>
      </div>`
    )
    .join("");
  detailContent.innerHTML = `
    <h2>Kundenzuordnung prüfen</h2>
    <p class="muted">Kundenspezifische Einträge, deren Kundenname keinem Kunden im Kundenstamm eindeutig zugeordnet werden konnte. Eintrag öffnen, bearbeiten und den Kunden aus der Liste wählen. ${data.autoLinked ? `${data.autoLinked} Einträge wurden per eindeutigem Namen automatisch verknüpft.` : ""}</p>
    ${meState.isAdmin ? `<p><button type="button" class="btn btn-ghost" id="customer-links-run">Jetzt erneut abgleichen</button></p>` : ""}
    ${rows || `<p class="muted">✓ Alle Kundeneinträge sind einem Kunden zugeordnet.</p>`}
  `;
  detailContent.querySelectorAll(".customer-link-open").forEach((btn) => {
    btn.addEventListener("click", () => openDetail(Number(btn.dataset.id)));
  });
  document.getElementById("customer-links-run")?.addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    const r = await fetch("/api/customer-links/run", { method: "POST" });
    const result = await r.json().catch(() => ({}));
    if (!r.ok) showError(result.error || "Abgleich fehlgeschlagen");
    else if (result.skipped) stackDialog.warn("Der Kundenstamm ist gerade nicht erreichbar — nichts geändert.");
    else stackDialog.notice(`${result.linked} verknüpft, ${result.issues} weiterhin unklar.`);
    openCustomerLinksPanel();
    runSearch();
  });
  showDetailOverlay(wasOpen);
}
document.getElementById("customer-links-btn").addEventListener("click", () => {
  closeToolsMenu();
  openCustomerLinksPanel();
});

// Prüfintervalle je Kategorie -- fehlt eine Zeile serverseitig, kommt "12" als Vorgabe zurück
// (siehe /api/review-intervals in server.js), kein separater "noch nicht konfiguriert"-Zustand hier.
async function openReviewIntervalsPanel() {
  const wasOpen = detailDlg !== null;
  const res = await fetch("/api/review-intervals");
  const data = await res.json();
  const rows = (data.intervals || [])
    .map(
      (i) => `
      <div class="result-row">
        <span class="interval-label">${escapeHtml(i.category)}</span>
        <span class="interval-edit">
          <input type="number" min="1" max="60" value="${i.months}" data-category="${escapeHtml(i.category)}" class="interval-input">
          <span class="muted">Monate</span>
          <button type="button" class="btn btn-ghost interval-save" data-category="${escapeHtml(i.category)}">Speichern</button>
        </span>
      </div>`
    )
    .join("");
  detailContent.innerHTML = `
    <h2>Prüfintervalle</h2>
    <p class="muted">Nach wie vielen Monaten ein Eintrag dieser Kategorie erneut geprüft werden sollte (Standard 12).</p>
    ${rows}
  `;
  detailContent.querySelectorAll(".interval-save").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const input = detailContent.querySelector(`.interval-input[data-category="${CSS.escape(btn.dataset.category)}"]`);
      const months = parseInt(input.value, 10);
      const saveRes = await fetch(`/api/review-intervals/${encodeURIComponent(btn.dataset.category)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ months }),
      });
      if (saveRes.ok) {
        btn.textContent = "Gespeichert";
        setTimeout(() => (btn.textContent = "Speichern"), 1500);
      } else {
        const errData = await saveRes.json().catch(() => ({}));
        showError(errData.error || "Speichern fehlgeschlagen");
      }
    });
  });
  showDetailOverlay(wasOpen);
}
document.getElementById("review-intervals-btn").addEventListener("click", () => {
  closeToolsMenu();
  openReviewIntervalsPanel();
});

// --- Mehr-Menü im Kopf (shared/more-menu.js) ------------------------------------------------------
// Öffnen, Schließen, Esc und Pfeiltasten macht das gemeinsame Skript. Die Einträge behalten ihre
// alten ids (gaps-btn, review-due-btn …); jeder Handler ruft zuerst closeToolsMenu(), das den Fokus
// auf den Mehr-Knopf legt — so bekommt ihn ein Dialog beim Schließen zurück, statt ihn an einen
// inzwischen verborgenen Menüeintrag zu verlieren.
function closeToolsMenu() {
  if (window.stackMoreMenu) window.stackMoreMenu.close();
  const btn = document.getElementById("more-btn");
  if (btn) btn.focus();
}

// Esc bei offenem Mehr-Menü schließt nur das Menü: das Menü liegt im Eintrags-Dialog, dessen Esc-Handler
// (Panel, vor dem Dokument) sonst im selben Tastendruck auch den Eintrag schließt. Capture-Phase, nur
// preventDefault – der Dialog überspringt behandelte Esc, more-menu.js schließt das Menü danach selbst.
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Escape" && !ev.defaultPrevented && document.querySelector('[data-more-menu][aria-expanded="true"]')) ev.preventDefault();
}, true);

// Rückmeldung nach einem Import: auch fehlerhafte Zeilen mit Grund (Validierung vor dem Speichern).
function importSummary(data) {
  let text = `${data.imported} Einträge importiert.`;
  if (data.skipped) text += ` ${data.skipped} übersprungen (Titel bereits vorhanden).`;
  if (data.invalid) {
    text += ` ${data.invalid} nicht übernommen (ungültig)`;
    if (Array.isArray(data.errors) && data.errors.length) text += `: ${data.errors.slice(0, 5).map((e) => `${e.row} — ${e.error}`).join("; ")}`;
    text += ".";
  }
  return text;
}

document.getElementById("import-trigger").addEventListener("click", () => {
  closeToolsMenu();
  importFile.click();
});

importFile.addEventListener("change", async () => {
  if (!importFile.files[0]) return;
  const fd = new FormData();
  fd.append("file", importFile.files[0]);
  const res = await fetch("/api/import", { method: "POST", body: fd });
  const data = await res.json();
  importFile.value = "";
  if (!res.ok) {
    showError("Import fehlgeschlagen: " + (data.error || ""));
    return;
  }
  if (data.candidates) {
    openImportPreview(data.candidates, data.truncated, data.cached);
    return;
  }
  stackDialog.notice(importSummary(data));
  runSearch();
});

// AI-parsed candidates from a non-CSV import (Excel/PDF/Text) — nothing here is written yet, this
// is purely the review step. Reuses the detail overlay like the gaps/low-feedback panels.
function openImportPreview(candidates, truncated, cached) {
  const wasOpen = detailDlg !== null;
  const rows = candidates
    .map(
      (c, i) => `
      <label class="import-preview-row">
        <input type="checkbox" class="import-preview-check" data-index="${i}" checked>
        <span>
          <strong>${escapeHtml(c.title || "(ohne Titel)")}</strong>
          <span class="muted"> · ${escapeHtml(c.category || "Sonstiges")}</span>
          ${c.context ? `<div class="muted">${escapeHtml(c.context)}</div>` : ""}
        </span>
      </label>`
    )
    .join("");
  detailContent.innerHTML = `
    <h2>Import-Vorschau</h2>
    <p class="muted">${candidates.length} Einträge aus der Datei erkannt. Bereits vorhandene Titel werden beim Import übersprungen.
    ${truncated ? " Die Datei war länger als ausgewertet werden konnte — nur der Anfang wurde berücksichtigt." : ""}
    ${cached ? " (Ergebnis aus dem Cache — diese Datei wurde schon einmal analysiert, keine erneute KI-Anfrage nötig.)" : ""}</p>
    <div class="import-preview-list">${rows}</div>
    <div class="actions">
      <button class="btn btn-primary" id="import-commit-btn">Ausgewählte importieren</button>
      <button class="btn btn-ghost" id="import-cancel-btn">Abbrechen</button>
    </div>
  `;
  document.getElementById("import-cancel-btn").addEventListener("click", closeDetailOverlay);
  document.getElementById("import-commit-btn").addEventListener("click", async (ev) => {
    const checks = detailContent.querySelectorAll(".import-preview-check:checked");
    const selected = Array.from(checks).map((c) => candidates[Number(c.dataset.index)]);
    if (selected.length === 0) {
      showError("Keine Einträge ausgewählt.");
      return;
    }
    ev.target.disabled = true;
    const res = await fetch("/api/import/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: selected }),
    });
    const data = await res.json();
    if (res.ok) {
      stackDialog.notice(importSummary(data));
      closeDetailOverlay();
      runSearch();
    } else {
      showError("Import fehlgeschlagen: " + (data.error || ""));
      ev.target.disabled = false;
    }
  });
  showDetailOverlay(wasOpen);
}

let searchTimeout;
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimeout);
  searchTimeout = setTimeout(runSearch, 300);
  document.getElementById("ai-answer").classList.add("hidden");
  renderTagCloud();
});
filterCategory.addEventListener("change", () => {
  runSearch();
  renderActiveFilters();
});
filterCustomer.addEventListener("change", () => {
  runSearch();
  renderActiveFilters();
  updateAssistantScopeNote();
});

// --- AI-powered search: ask the same question the search box has, answered only from stored entries ---
const aiSearchBtn = document.getElementById("ai-search-btn");
const aiAnswerBox = document.getElementById("ai-answer");

aiSearchBtn.addEventListener("click", async () => {
  let question = searchInput.value.trim();
  if (!question) {
    searchInput.focus();
    return;
  }
  question = await guardSensitiveText(question);
  aiAnswerBox.classList.remove("hidden");
  aiAnswerBox.innerHTML = '<span class="ai-label">KI-Antwort</span>Durchsuche Einträge...';
  aiSearchBtn.disabled = true;
  try {
    const res = await fetch("/api/assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, ...currentCustomerScope() }),
    });
    const data = await res.json();
    if (!res.ok) {
      aiAnswerBox.innerHTML = '<span class="ai-label">KI-Antwort</span>Fehler: ' + escapeHtml(data.error || "unbekannt");
      announce("KI-Antwort fehlgeschlagen: " + (data.error || "unbekannt"));
      return;
    }
    const sourcesHtml =
      data.sources && data.sources.length > 0
        ? `<div class="ai-sources">${data.sources
            .map((s) => `<button type="button" class="btn btn-ghost btn-sm ai-source" data-id="${s.id}">${escapeHtml(s.title)}</button>`)
            .join("")}${data.confidence ? `<span class="ai-confidence muted">${escapeHtml(data.confidence)}</span>` : ""}</div>`
        : "";
    aiAnswerBox.innerHTML =
      '<span class="ai-label">KI-Antwort</span>' + escapeHtml(data.answer).replace(/\n/g, "<br>") + sourcesHtml;
    aiAnswerBox.querySelectorAll(".ai-sources .ai-source").forEach((btn) => {
      btn.addEventListener("click", () => openDetail(Number(btn.dataset.id)));
    });
  } catch (err) {
    aiAnswerBox.innerHTML = '<span class="ai-label">KI-Antwort</span>Verbindungsfehler, bitte nochmal versuchen.';
  } finally {
    aiSearchBtn.disabled = false;
  }
});

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML;
}

// Prüfintervalle je Kategorie, fürs "⚠ Prüfung fällig"-Abzeichen direkt in der Ergebniszeile
// (UX-Konzept Abschnitt 5) -- dieselbe Fälligkeitsregel wie am Eintrag selbst (isReviewDue aus
// review.js), hier clientseitig pro Zeile statt eines zusätzlichen SQL-Joins in /api/entries.
let reviewIntervalsByCategory = new Map();
const DEFAULT_REVIEW_MONTHS_CLIENT = 12; // Spiegelt DEFAULT_REVIEW_MONTHS in server.js.
async function loadReviewIntervalsForBadges() {
  try {
    const res = await fetch("/api/review-intervals");
    const data = await res.json();
    reviewIntervalsByCategory = new Map((data.intervals || []).map((i) => [i.category, i.months]));
  } catch {
    reviewIntervalsByCategory = new Map();
  }
}
function reviewIntervalMonthsFor(category) {
  return reviewIntervalsByCategory.get(category) ?? DEFAULT_REVIEW_MONTHS_CLIENT;
}

Promise.all([loadCategories(), loadCustomers(), loadTags(), loadTemplates(), loadMe(), loadReviewIntervalsForBadges()]).then(
  () => {
    restoreComposerState();
    applyDeepLinkFromLocation();
    renderActiveFilters();
    initSavedSearches();
    runSearch();
  }
);

// --- Assistant chat ---
const assistantFab = document.getElementById("assistant-fab");
const assistantPanel = document.getElementById("assistant-panel");
const assistantClose = document.getElementById("assistant-close");
const assistantMessages = document.getElementById("assistant-messages");
const assistantForm = document.getElementById("assistant-form");
const assistantInput = document.getElementById("assistant-input");

let chatHistory = [];

assistantFab.addEventListener("click", () => {
  if (assistantDrawer) closeAssistantPanel();
  else openAssistantPanel();
});
assistantClose.addEventListener("click", closeAssistantPanel);

function updateAssistantScopeNote() {
  const scope = currentCustomerScopeName();
  document.getElementById("assistant-scope-note").textContent = scope
    ? `durchsucht nur Einträge für "${scope}" + allgemeine`
    : "durchsucht nur eure Einträge";
}

// Der Assistent ist ein Seitenpanel neben den Einträgen (shared stackDialog, drawer + inPlace): die Seite dahinter
// bleibt bedienbar, Escape schließt, der Verlauf bleibt zwischen zwei Öffnungen stehen.
let assistantDrawer = null;
function openAssistantPanel() {
  updateAssistantScopeNote();
  assistantDrawer = window.stackDialog.open(assistantPanel, {
    drawer: true,
    inPlace: true,
    label: "KI-Assistent",
    initialFocus: "#assistant-input",
    returnFocusTo: assistantFab,
    onClose: () => { assistantDrawer = null; },
  });
}

function closeAssistantPanel() {
  if (assistantDrawer) assistantDrawer.close("button");
}

function addAssistantMessage(text, role, sources, confidence) {
  const div = document.createElement("div");
  div.className = "assistant-msg " + (role === "user" ? "assistant-msg-user" : "assistant-msg-bot");
  div.innerHTML = escapeHtml(text).replace(/\n/g, "<br>");
  if (sources && sources.length > 0) {
    const srcDiv = document.createElement("div");
    srcDiv.className = "assistant-msg-sources";
    for (const s of sources) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-ghost btn-sm ai-source";
      btn.textContent = s.title;
      btn.onclick = () => {
        closeAssistantPanel();
        openDetail(s.id);
      };
      srcDiv.appendChild(btn);
    }
    if (confidence) {
      const confSpan = document.createElement("span");
      confSpan.className = "ai-confidence muted";
      confSpan.textContent = confidence;
      srcDiv.appendChild(confSpan);
    }
    div.appendChild(srcDiv);
  }
  assistantMessages.appendChild(div);
  assistantMessages.scrollTop = assistantMessages.scrollHeight;
  return div;
}

assistantForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  let question = assistantInput.value.trim();
  if (!question) return;
  assistantInput.value = "";
  question = await guardSensitiveText(question);
  addAssistantMessage(question, "user");
  chatHistory.push({ role: "user", content: question });

  const typing = addAssistantMessage("Durchsuche Einträge...", "bot");
  typing.classList.add("assistant-typing");

  try {
    const res = await fetch("/api/assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, history: chatHistory.slice(-6), ...currentCustomerScope() }),
    });
    const data = await res.json();
    typing.remove();
    if (!res.ok) {
      addAssistantMessage("Fehler: " + (data.error || "unbekannt"), "bot");
      announce("Assistent: Fehler: " + (data.error || "unbekannt"));
      return;
    }
    addAssistantMessage(data.answer, "bot", data.sources, data.confidence);
    chatHistory.push({ role: "assistant", content: data.answer });
  } catch (err) {
    typing.remove();
    addAssistantMessage("Verbindungsfehler, bitte nochmal versuchen.", "bot");
  }
});
