const rowsEl = document.getElementById("rows");
const rowsWrap = document.getElementById("rows-wrap");
const rowsLiveStatus = document.getElementById("rows-live-status");
const addRowBtn = document.getElementById("add-row-btn");
const generateBtn = document.getElementById("generate-btn");
const csvFile = document.getElementById("csv-file");
const csvImportWrap = document.getElementById("csv-import-wrap");
// Der Dateiauswahl-Knopf steht seit Design-Runde 3 im Mehr-Menü (Kopfzeile) statt in der
// Werkzeugleiste — er löst weiterhin nur das versteckte <input type="file"> aus.
document.getElementById("csv-import-btn").addEventListener("click", () => csvFile.click());
const formStatus = document.getElementById("form-status");
// Meldungen, die einen Fehler sagen, stehen im gemeinsamen Fehlerstil statt im grauen Hinweisstil (Durchklick 2026-12-08).
const STATUS_ERROR_RE = /^(Fehler|Ungültig|Keine gültigen|Maximal|Bitte )/;
new MutationObserver(() => {
  const isError = STATUS_ERROR_RE.test(formStatus.textContent);
  formStatus.classList.toggle("field-error", isError);
  formStatus.classList.toggle("muted", !isError);
  if (isError) formStatus.scrollIntoView({ block: "nearest" });
}).observe(formStatus, { childList: true, characterData: true, subtree: true });
const typeSelect = document.getElementById("type-select");
const codetypeWrap = document.getElementById("codetype-wrap");
const codetypeSelect = document.getElementById("codetype-select");
const codetypeNote = document.getElementById("codetype-note");
const patchFields = document.getElementById("patch-fields");
const formatSelect = document.getElementById("format-select");
// Ladewort des Formatfelds (im HTML leer; das Wort kommt aus der gemeinsamen Konstante).
if (formatSelect.options[0]) formatSelect.options[0].textContent = stackText.LOADING;
const outputformatWrap = document.getElementById("outputformat-wrap");
const outputformatSelect = document.getElementById("outputformat-select");
const formatNote = document.getElementById("format-note");
const calibrationWrap = document.getElementById("calibration-wrap");
const calibrationLink = document.getElementById("calibration-link");
const offsetXInput = document.getElementById("offset-x");
const offsetYInput = document.getElementById("offset-y");
const pdfResult = document.getElementById("pdf-result");
const pdfDownloadLink = document.getElementById("pdf-download-link");

// Das Kundenfeld der Vorlage folgt dem Kundenchip der Kopfzeile (Design-Welle 5, WZ-07): ein Wechsel dort ändert das Feld sofort,
// ohne Neuladen. Wer das Feld von Hand auf einen anderen Namen gesetzt hat, behält ihn, wenn der Chip geleert wird.
// Das Feld wird hier selbst nachgeschlagen: `templateCustomerInput` ist weiter unten als const deklariert (TDZ).
let chipCustomerName = "";
function followShellCustomer(c) {
  const input = document.getElementById("template-customer");
  if (!input) return;
  const name = c && c.id ? String(c.name || "") : "";
  if (name) {
    input.value = name;
    chipCustomerName = name;
  } else {
    if (chipCustomerName && input.value === chipCustomerName) input.value = "";
    chipCustomerName = "";
  }
}
document.addEventListener("stack:customer", (ev) => followShellCustomer(ev.detail));
if (window.stackShell && window.stackShell.customer) followShellCustomer(window.stackShell.customer);

// --- "Aus doku übernehmen" (Paket C, docs/plans/2026-09-24-ausbau-playbook.md) ------------------
const dokuImportToggleBtn = document.getElementById("doku-import-toggle-btn");
// Anzeigename statt App-Kurzname (Re-Audit R4, Nutzerbefund): der Knopftext im HTML ist nur ein
// Platzhalter, hier durch window.stack.appName() (shared/links.js) ersetzt.
dokuImportToggleBtn.textContent = `Aus ${window.stack.appName("doku")} übernehmen`;
const dokuImportPanel = document.getElementById("doku-import-panel");
const dokuCustomerSelect = document.getElementById("doku-customer-select");
const dokuImportStatus = document.getElementById("doku-import-status");
const dokuDeviceList = document.getElementById("doku-device-list");
const dokuDeviceAll = document.getElementById("doku-device-all");
const dokuDeviceRows = document.getElementById("doku-device-rows");
const dokuImportApplyBtn = document.getElementById("doku-import-apply-btn");
const dokuImportCancelBtn = document.getElementById("doku-import-cancel-btn");
const dokuRackSelect = document.getElementById("doku-rack-select");
const dokuSearch = document.getElementById("doku-search");
const dokuNoneBtn = document.getElementById("doku-none-btn");
const dokuAllWrap = document.getElementById("doku-all-wrap");
const dokuCableFilters = document.getElementById("doku-cable-filters");
const dokuOnlyNumbered = document.getElementById("doku-only-numbered");
const dokuOnlyPlanned = document.getElementById("doku-only-planned");
// Kabel-Etikett: Optionen für den ganzen Druck. Patchfeld-Streifen: eigene Aufdrucke je Port.
const cableOptions = document.getElementById("cable-options");
const cableCopiesSelect = document.getElementById("cable-copies");
const cableOnlyNumberCheck = document.getElementById("cable-only-number");
const patchCustomCheck = document.getElementById("patch-custom");
const patchCustomFields = document.getElementById("patch-custom-fields");
const patchLabelsInput = document.getElementById("patch-labels");
const patchLabelsCount = document.getElementById("patch-labels-count");

// Gruppiert (statt einer flachen Reiterleiste) — bei 11 Arten würden Reiter auf 375px Breite
// mehrzeilig umbrechen oder abgeschnitten werden, ein <select> skaliert dafür sauber.
const TYPE_GROUPS = [
  {
    label: "QR-Code",
    types: { text: "Asset-Label", wifi: "WLAN-Zugang", url: "URL", vcard: "Kontakt (vCard)", asset: "Asset-Tag", serial: "Seriennummer" },
  },
  { label: "Text-Etikett", types: { device: "Gerätename", socket: "Netzwerkdose", shelf: "Regal-/Lagerplatz" } },
  { label: "Kabel", types: { cable: "Kabel-Etikett" } },
  { label: "Sonderformat", types: { patch: "Patchfeld-Streifen" } },
];
const TYPE_LABELS = Object.fromEntries(TYPE_GROUPS.flatMap((g) => Object.entries(g.types)));

// Kabel- und Patchfeld-Etiketten sind auf ein durchgehendes Endlosband angewiesen (variable
// Länge/Fahnen-Geometrie bzw. ein einziger fortlaufender Streifen) — auf einem Bogen oder
// Einzeletikett fester Größe ergeben sie keinen Sinn.
const TAPE_ONLY_TYPES = new Set(["cable", "patch"]);
const DEFAULT_TAPE = "ptouch-12";

// Nur diese Arten tragen überhaupt einen QR-Code/Barcode — Text-Etiketten (device/socket/shelf)
// und Kabel/Patch haben kein Code-Feld, das man umschalten könnte.
const CODE_CAPABLE_TYPES = new Set(["text", "wifi", "url", "vcard", "asset", "serial"]);
const CODETYPE_NOTES = {
  ean13: "Nur 12- oder 13-stellige Ziffern — ungültige Zeilen werden übersprungen. Bei 12 Ziffern wird die Prüfziffer automatisch ergänzt.",
  code39: "Nur Großbuchstaben, Ziffern und - . $ / + % sowie Leerzeichen — ungültige Zeilen werden übersprungen.",
};

// Which fields each type's rows actually have, for the CSV column-mapping UI and the series
// generator (which fills whichever field is marked required — the row's natural identifier).
// wifi's encryption/hidden aren't listed: they're rarely present in a CSV export and already
// have sane defaults (WPA, not hidden) baked into the row template itself.
const TYPE_FIELDS = {
  text: [
    { key: "title", label: "Titel", required: true },
    { key: "subtitle", label: "Zusatz", required: false },
  ],
  wifi: [
    { key: "ssid", label: "WLAN-Name (SSID)", required: true },
    { key: "password", label: "Passwort", required: false },
  ],
  url: [
    { key: "title", label: "Titel", required: false },
    { key: "url", label: "URL", required: true },
  ],
  vcard: [
    { key: "name", label: "Name", required: true },
    { key: "company", label: "Firma", required: false },
    { key: "phone", label: "Telefon", required: false },
    { key: "email", label: "E-Mail", required: false },
  ],
  asset: [
    { key: "inventarnummer", label: "Inventarnummer", required: true },
    { key: "bezeichnung", label: "Bezeichnung", required: false },
    { key: "eigentuemer", label: "Eigentum von", required: false },
  ],
  serial: [
    { key: "seriennummer", label: "Seriennummer", required: true },
    { key: "geraet", label: "Gerät", required: false },
  ],
  device: [
    { key: "hostname", label: "Hostname", required: true },
    { key: "ip", label: "IP-Adresse", required: false },
  ],
  socket: [
    { key: "doseNr", label: "Dosen-Nr.", required: true },
    { key: "patchport", label: "Patchfeld-Port", required: false },
    { key: "raum", label: "Raum", required: false },
  ],
  shelf: [
    { key: "code", label: "Code", required: true },
    { key: "beschreibung", label: "Beschreibung", required: false },
  ],
  cable: [
    { key: "nr", label: "Nr.", required: false },
    { key: "von", label: "Von", required: false },
    { key: "nach", label: "Nach", required: false },
  ],
};

// Client-side safety cap matching the server's MAX_ENTRIES (lib/labelEntries.js maxEntriesFor) —
// kept in sync manually since this is the only place on the client that needs to know it (series
// generator, CSV import row count, Übernahme aus der Dokumentation). Kabel und Dosen: 1000.
function maxRowsFor(type) {
  return type === "cable" || type === "socket" ? 1000 : 200;
}

function primaryFieldFor(type) {
  const fields = TYPE_FIELDS[type] || [];
  return (fields.find((f) => f.required) || fields[0] || {}).key;
}

let labelType = "text";

// Zeichen aus dem gemeinsamen Satz (shared/icons.js), 14 px wie bisher in den Zeilenknöpfen.
const EYE_ICON = stackIcon("eye", 14);
const COPY_ICON = stackIcon("copy", 14);
const CLOSE_ICON = stackIcon("close", 14);

// Netz- und Serverfehler mit verständlichem Text (friendlyFetchError, shared/dialog.js): `labelsFetch` für
// Antworten, die der Aufrufer selbst liest (PDF-Download), `labelsJson` für JSON-Antworten.
async function labelsFetch(path, opts) {
  try {
    return await fetch(path, opts);
  } catch (e) {
    throw new Error(friendlyFetchError(e));
  }
}
async function labelsJson(path, opts) {
  const res = await labelsFetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw friendlyFetchError.httpError(res, data);
  return data;
}

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

// Human label per field class, used only to disambiguate identical fields across rows (see
// renumberRows below) — visible placeholder text stays exactly as before.
const FIELD_LABELS = {
  "f-title": "Titel",
  "f-subtitle": "Zusatz",
  "f-ssid": "WLAN-Name (SSID)",
  "f-password": "Passwort",
  "f-encryption": "Verschlüsselung",
  "f-hidden": "Versteckt",
  "f-url": "URL",
  "f-name": "Name",
  "f-company": "Firma",
  "f-phone": "Telefon",
  "f-email": "E-Mail",
  "f-inventarnummer": "Inventarnummer",
  "f-bezeichnung": "Bezeichnung",
  "f-eigentuemer": "Eigentum von",
  "f-seriennummer": "Seriennummer",
  "f-geraet": "Gerät",
  "f-hostname": "Hostname",
  "f-ip": "IP-Adresse",
  "f-doseNr": "Dosen-Nr.",
  "f-patchport": "Patchfeld-Port",
  "f-raum": "Raum",
  "f-code": "Code",
  "f-beschreibung": "Beschreibung",
  "f-nr": "Nr.",
  "f-von": "Von",
  "f-nach": "Nach",
  "f-layout": "Layout",
};

// Every row's fields otherwise share the exact same accessible name ("Titel", "Zusatz", ...) across
// however many rows exist — a screen reader user tabbing through the form can't tell which "Titel"
// they're in. Re-run after every add/remove/reorder so the row-relative numbers ("Zeile 2") always
// match current DOM position, not a value baked in at creation time.
function renumberRows() {
  const rows = Array.from(rowsEl.children);
  rows.forEach((row, i) => {
    const n = i + 1;
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", "Zeile " + n);
    row.querySelectorAll("input, select").forEach((field) => {
      const cls = Array.from(field.classList).find((c) => FIELD_LABELS[c]);
      if (cls) field.setAttribute("aria-label", `${FIELD_LABELS[cls]} – Zeile ${n}`);
    });
    const revealBtn = row.querySelector(".pw-reveal-btn");
    if (revealBtn) revealBtn.setAttribute("aria-label", `Passwort anzeigen – Zeile ${n}`);
    const copyBtn = row.querySelector(".pw-copy-btn");
    if (copyBtn) copyBtn.setAttribute("aria-label", `Passwort kopieren – Zeile ${n}`);
    const removeBtn = row.querySelector(".remove-row");
    if (removeBtn) {
      removeBtn.setAttribute("aria-label", `Zeile ${n} entfernen`);
      // Never let every row disappear — generate-btn would just silently produce zero labels, and
      // there'd be no way back to a usable form short of switching tabs.
      removeBtn.disabled = rows.length <= 1;
    }
  });
}

function fieldRowHtml(type) {
  if (type === "wifi") {
    return `
      <input type="text" class="f-ssid" placeholder="WLAN-Name">
      <div class="input-with-actions">
        <input type="password" class="f-password mono" placeholder="Passwort" autocomplete="new-password">
        <button type="button" class="btn-icon pw-reveal-btn" title="Anzeigen" aria-label="Passwort anzeigen" aria-pressed="false">${EYE_ICON}</button>
        <button type="button" class="btn-icon pw-copy-btn" title="Kopieren" aria-label="Passwort kopieren">${COPY_ICON}</button>
      </div>
      <select class="f-encryption">
        <option value="WPA">WPA/WPA2</option>
        <option value="WEP">WEP</option>
        <option value="nopass">Kein Passwort</option>
      </select>
      <label class="row-checkbox"><input type="checkbox" class="f-hidden"> versteckt</label>
    `;
  }
  if (type === "url") {
    return `
      <input type="text" class="f-title" placeholder="Titel (optional)">
      <input type="text" class="f-url" placeholder="https://...">
    `;
  }
  if (type === "vcard") {
    return `
      <input type="text" class="f-name" placeholder="Name">
      <input type="text" class="f-company" placeholder="Firma (optional)">
      <input type="text" class="f-phone" placeholder="Telefon (optional)">
      <input type="text" class="f-email" placeholder="E-Mail (optional)">
    `;
  }
  if (type === "asset") {
    return `
      <input type="text" class="f-inventarnummer" placeholder="Inventarnummer">
      <input type="text" class="f-bezeichnung" placeholder="Bezeichnung (optional)">
      <input type="text" class="f-eigentuemer" placeholder="Eigentum von (optional)">
    `;
  }
  if (type === "serial") {
    return `
      <input type="text" class="f-seriennummer" placeholder="Seriennummer">
      <input type="text" class="f-geraet" placeholder="Gerät (optional)">
    `;
  }
  if (type === "device") {
    return `
      <input type="text" class="f-hostname" placeholder="Hostname">
      <input type="text" class="f-ip" placeholder="IP-Adresse (optional)">
    `;
  }
  if (type === "socket") {
    return `
      <input type="text" class="f-doseNr" placeholder="Dosen-Nr.">
      <input type="text" class="f-patchport" placeholder="Patchfeld-Port (optional)">
      <input type="text" class="f-raum" placeholder="Raum (optional)">
    `;
  }
  if (type === "shelf") {
    return `
      <input type="text" class="f-code" placeholder="Code (z. B. R3-B2)">
      <input type="text" class="f-beschreibung" placeholder="Beschreibung (optional)">
    `;
  }
  if (type === "cable") {
    return `
      <input type="text" class="f-nr" placeholder="Nr." maxlength="20">
      <input type="text" class="f-von" placeholder="Von">
      <input type="text" class="f-nach" placeholder="Nach (optional)">
      <select class="f-layout">
        <option value="wrap">Wickel-Etikett</option>
        <option value="flag">Fahnen-Etikett</option>
      </select>
    `;
  }
  return `
    <input type="text" class="f-title" placeholder="Titel">
    <input type="text" class="f-subtitle" placeholder="Zusatz (optional)">
  `;
}

// Silent/raw row creation — used for batch seeding (CSV import, "zuletzt erzeugt" restore, tab
// switch) where focusing/announcing once per row would be noise, not help. renumberRows() is the
// caller's responsibility in those loops (once after the whole batch, not per row).
function addRow() {
  const row = document.createElement("div");
  row.className = "label-row label-row-" + labelType;
  row.innerHTML = fieldRowHtml(labelType) + `<button type="button" class="btn-icon remove-row" aria-label="Zeile entfernen" title="Zeile entfernen">${CLOSE_ICON}</button>`;
  row.querySelector(".remove-row").addEventListener("click", () => removeRow(row));
  wirePasswordField(row);
  rowsEl.appendChild(row);
  return row;
}

// Mask+eye+copy for the WLAN password field, matching the stack-wide credential-field pattern
// (see doku): a real type="password" input so even a screen share never shows it in the clear.
function wirePasswordField(row) {
  const input = row.querySelector(".f-password");
  if (!input) return;
  const revealBtn = row.querySelector(".pw-reveal-btn");
  const copyBtn = row.querySelector(".pw-copy-btn");
  // Aufdecken und Kopieren über shared/copy.js (aria-pressed, Ansage, nach 30 s wieder maskiert).
  stackReveal(revealBtn, input, { iconSize: 14 });
  copyBtn.addEventListener("click", () => stackCopy(copyBtn, () => input.value, { iconSize: 14, announce: "Passwort kopiert" }));
}

function removeRow(row) {
  const rows = Array.from(rowsEl.children);
  if (rows.length <= 1) return; // matches the disabled remove-button state — belt and suspenders
  const index = rows.indexOf(row);
  row.remove();
  renumberRows();
  // Keep focus inside the form instead of letting it fall back to <body> — land on the row that
  // shifted into the removed one's position, or the previous row if that was the last one.
  const remaining = Array.from(rowsEl.children);
  const target = remaining[index] || remaining[index - 1];
  const focusField = target && target.querySelector("input, select");
  if (focusField) focusField.focus();
  else addRowBtn.focus();
  rowsLiveStatus.textContent = "Zeile entfernt.";
}

// User-initiated add (the "+ Zeile" button) — the one place a new row should actually grab focus
// and get announced; addRow() itself stays silent for the batch-seeding callers above.
function addRowInteractive() {
  const row = addRow();
  renumberRows();
  const firstField = row.querySelector("input, select");
  if (firstField) firstField.focus();
  rowsLiveStatus.textContent = `Zeile ${rowsEl.children.length} hinzugefügt.`;
}

function renderTypeSelect() {
  typeSelect.innerHTML = TYPE_GROUPS.map(
    (g) =>
      `<optgroup label="${escapeHtml(g.label)}">${Object.entries(g.types)
        .map(([id, label]) => `<option value="${id}" ${id === labelType ? "selected" : ""}>${escapeHtml(label)}</option>`)
        .join("")}</optgroup>`
  ).join("");
}

function updateCodetypeUi() {
  codetypeWrap.classList.toggle("hidden", !CODE_CAPABLE_TYPES.has(labelType));
  const note = CODETYPE_NOTES[codetypeSelect.value];
  codetypeNote.textContent = note || "";
  codetypeNote.classList.toggle("hidden", !note);
}

codetypeSelect.addEventListener("change", updateCodetypeUi);

// Spaltenüberschriften statt Platzhaltertext als einzige Beschriftung (Design-Runde 3,
// 2026-09-28): eine Kopfzeile über der Liste statt einer Wiederholung je Zeile — TYPE_FIELDS ist
// dieselbe Quelle, die auch die CSV-Zuordnung und den Serien-Generator speist, bleibt also in
// Reihenfolge und Wortlaut zwangsläufig gleich. Auf dem Handy ausgeblendet (@media in styles.css):
// dort steht ohnehin nur ein Feld je Zeile im Bild.
function renderRowsHeader() {
  const rowsHeader = document.getElementById("rows-header");
  const fields = TYPE_FIELDS[labelType] || [];
  rowsHeader.dataset.type = labelType;
  // WLAN: die Verschlüsselungsauswahl hat keine Überschrift, nimmt aber eine Spalte ein — eine leere
  // Spalte hält „Passwort" über dem Passwortfeld.
  // Kabel: die Auswahl der Bauform bekommt eine eigene Überschrift, damit Kopf und Zeilen gleich viele Spalten haben.
  rowsHeader.innerHTML = fields.map((f) => `<span>${escapeHtml(f.label)}</span>`).join("") + (labelType === "wifi" ? "<span></span>" : labelType === "cable" ? "<span>Form</span>" : "");
}

function onTypeChanged() {
  const isPatch = labelType === "patch";
  rowsWrap.classList.toggle("hidden", isPatch);
  patchFields.classList.toggle("hidden", !isPatch);
  cableOptions.classList.toggle("hidden", labelType !== "cable");
  csvImportWrap.classList.toggle("hidden", isPatch);
  seriesPanel.classList.add("hidden");
  csvMapping.classList.add("hidden");
  csvParsed = null;
  renderRowsHeader();
  if (!isPatch) {
    rowsEl.innerHTML = "";
    addRow();
    addRow();
    renumberRows();
  }
  formStatus.textContent = "";
  refilterFormatsForType();
  updateCodetypeUi();
  refreshDokuPanelForType();
}

typeSelect.addEventListener("change", () => {
  labelType = typeSelect.value;
  onTypeChanged();
});

// Kein sichtbares Formularfeld — nur gesetzt, wenn "Aus doku übernehmen" einen Deep-Link auf das
// Gerät in doku als Code-Inhalt hinterlegt hat (siehe applyDokuDevicesToRows unten und
// lib/labelEntries.js, buildEntries "asset"/"serial"). Leer/fehlt bei jeder normal angelegten
// Zeile — {} statt {qrContent:""} lässt Object.keys() in den CSV-/Vorlage-Restore-Pfaden in Ruhe.
function qrContentOverride(row) {
  const input = row.querySelector(".f-qrContent");
  const value = input ? input.value.trim() : "";
  return value ? { qrContent: value } : {};
}

function readRow(row) {
  if (labelType === "wifi") {
    return {
      ssid: row.querySelector(".f-ssid").value.trim(),
      password: row.querySelector(".f-password").value.trim(),
      encryption: row.querySelector(".f-encryption").value,
      hidden: row.querySelector(".f-hidden").checked,
    };
  }
  if (labelType === "url") {
    return { title: row.querySelector(".f-title").value.trim(), url: row.querySelector(".f-url").value.trim() };
  }
  if (labelType === "vcard") {
    return {
      name: row.querySelector(".f-name").value.trim(),
      company: row.querySelector(".f-company").value.trim(),
      phone: row.querySelector(".f-phone").value.trim(),
      email: row.querySelector(".f-email").value.trim(),
    };
  }
  if (labelType === "asset") {
    return {
      inventarnummer: row.querySelector(".f-inventarnummer").value.trim(),
      bezeichnung: row.querySelector(".f-bezeichnung").value.trim(),
      eigentuemer: row.querySelector(".f-eigentuemer").value.trim(),
      ...qrContentOverride(row),
    };
  }
  if (labelType === "serial") {
    return {
      seriennummer: row.querySelector(".f-seriennummer").value.trim(),
      geraet: row.querySelector(".f-geraet").value.trim(),
      ...qrContentOverride(row),
    };
  }
  if (labelType === "device") {
    return { hostname: row.querySelector(".f-hostname").value.trim(), ip: row.querySelector(".f-ip").value.trim() };
  }
  if (labelType === "socket") {
    return {
      doseNr: row.querySelector(".f-doseNr").value.trim(),
      patchport: row.querySelector(".f-patchport").value.trim(),
      raum: row.querySelector(".f-raum").value.trim(),
    };
  }
  if (labelType === "shelf") {
    return { code: row.querySelector(".f-code").value.trim(), beschreibung: row.querySelector(".f-beschreibung").value.trim() };
  }
  if (labelType === "cable") {
    return {
      nr: row.querySelector(".f-nr").value.trim(),
      von: row.querySelector(".f-von").value.trim(),
      nach: row.querySelector(".f-nach").value.trim(),
      layout: row.querySelector(".f-layout").value,
    };
  }
  return { title: row.querySelector(".f-title").value.trim(), subtitle: row.querySelector(".f-subtitle").value.trim() };
}

addRowBtn.addEventListener("click", addRowInteractive);

// --- Serie erzeugen (Nummernkreis) ------------------------------------------
const seriesToggleBtn = document.getElementById("series-toggle-btn");
const seriesPanel = document.getElementById("series-panel");
const seriesPrefix = document.getElementById("series-prefix");
const seriesStart = document.getElementById("series-start");
const seriesEnd = document.getElementById("series-end");
const seriesStep = document.getElementById("series-step");
const seriesPadding = document.getElementById("series-padding");
const seriesPreview = document.getElementById("series-preview");
const seriesApplyBtn = document.getElementById("series-apply-btn");

function formatSeriesNumber(n, padding) {
  const s = String(n);
  return padding > 0 ? s.padStart(padding, "0") : s;
}

function seriesPlan() {
  const prefix = seriesPrefix.value || "";
  const start = parseInt(seriesStart.value, 10);
  const end = parseInt(seriesEnd.value, 10);
  const step = Math.max(1, parseInt(seriesStep.value, 10) || 1);
  const padding = Math.max(0, parseInt(seriesPadding.value, 10) || 0);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return { prefix, start, step, padding, count: Math.floor((end - start) / step) + 1 };
}

function updateSeriesPreview() {
  const plan = seriesPlan();
  if (!plan) {
    seriesPreview.textContent = "Ungültiger Bereich (Ende muss ≥ Start sein).";
    return;
  }
  if (plan.count > maxRowsFor(labelType)) {
    seriesPreview.textContent = `Zu viele Zeilen (${plan.count}) — maximal ${maxRowsFor(labelType)}.`;
    return;
  }
  const first = plan.prefix + formatSeriesNumber(plan.start, plan.padding);
  const last = plan.prefix + formatSeriesNumber(plan.start + (plan.count - 1) * plan.step, plan.padding);
  seriesPreview.textContent = `${plan.count} Zeile(n): erste „${first}“, letzte „${last}“.`;
}

[seriesPrefix, seriesStart, seriesEnd, seriesStep, seriesPadding].forEach((el) =>
  el.addEventListener("input", updateSeriesPreview)
);

seriesToggleBtn.addEventListener("click", () => {
  seriesPanel.classList.toggle("hidden");
  if (!seriesPanel.classList.contains("hidden")) updateSeriesPreview();
});

seriesApplyBtn.addEventListener("click", () => {
  const plan = seriesPlan();
  const field = primaryFieldFor(labelType);
  if (!plan || !field) {
    formStatus.textContent = "Ungültiger Nummernkreis.";
    return;
  }
  if (plan.count > maxRowsFor(labelType)) {
    formStatus.textContent = `Maximal ${maxRowsFor(labelType)} Zeilen auf einmal.`;
    return;
  }
  rowsEl.innerHTML = "";
  for (let i = 0; i < plan.count; i++) {
    const n = plan.start + i * plan.step;
    addRow();
    const input = rowsEl.lastElementChild.querySelector(`.f-${field}`);
    if (input) input.value = plan.prefix + formatSeriesNumber(n, plan.padding);
  }
  renumberRows();
  formStatus.textContent = `${plan.count} Zeile(n) erzeugt.`;
});

// --- CSV-Import mit Spaltenzuordnung -----------------------------------------
const csvMapping = document.getElementById("csv-mapping");
const csvMappingCols = document.getElementById("csv-mapping-cols");
const csvMappingPreview = document.getElementById("csv-mapping-preview");
const csvApplyBtn = document.getElementById("csv-apply-btn");
const csvCancelBtn = document.getElementById("csv-cancel-btn");
const csvErrorsEl = document.getElementById("csv-errors");

let csvParsed = null; // { headers: string[]|null, rows: string[][] }

csvFile.addEventListener("change", async () => {
  if (!csvFile.files[0]) return;
  const fd = new FormData();
  fd.append("file", csvFile.files[0]);
  formStatus.textContent = "Lese CSV...";
  try {
    const data = await labelsJson("/api/labels/parse-csv", { method: "POST", body: fd });
    csvParsed = data;
    renderCsvMapping();
    // A7-Audit ("ehrliche Mengenmeldung"): eine CSV mit mehr Datenzeilen, als diese Art auf einmal
    // verarbeitet (200, bei Kabeln und Dosen 1000), wurde bisher stillschweigend gekürzt — die
    // Meldung nennt jetzt beide Zahlen.
    const max = maxRowsFor(labelType);
    formStatus.textContent = data.truncated || data.rows.length > max
      ? `${Math.min(data.rows.length, max)} von ${data.totalRows} Zeilen übernommen — mehr als ${max} werden bei dieser Art nicht auf einmal verarbeitet. Bitte in mehreren Durchgängen importieren. Spalten unten zuordnen.`
      : `${data.rows.length} Zeile(n) gelesen — Spalten unten zuordnen.`;
  } catch (err) {
    formStatus.textContent = "Fehler: " + err.message;
  }
  csvFile.value = "";
});

// Best-effort default mapping: match a header's text to a field's key/label, else (no header, or
// no match) fall back to positional order — a header-less export is common enough that position
// is the only signal left in that case.
// Spaltenüberschriften, die eine Art anders nennt als das Feld heißt (Kabel: „Nummer“/„Kabelnummer“ für „Nr.“).
const CSV_HEADER_ALIASES = { nr: ["nr", "nr.", "nummer", "kabelnummer", "kabel-nr.", "kabel-nr"] };
function guessCsvMapping(fields, headers, columnCount) {
  const used = new Set();
  const mapping = [];
  for (let i = 0; i < columnCount; i++) {
    const header = headers ? String(headers[i] || "").trim().toLowerCase() : "";
    let match = fields.find(
      (f) => !used.has(f.key) && (f.key.toLowerCase() === header || f.label.toLowerCase() === header || (CSV_HEADER_ALIASES[f.key] || []).includes(header))
    );
    if (!match && !headers && fields[i] && !used.has(fields[i].key)) match = fields[i];
    if (match) used.add(match.key);
    mapping.push(match ? match.key : "");
  }
  return mapping;
}

function renderCsvMapping() {
  if (!csvParsed) return;
  const fields = TYPE_FIELDS[labelType] || [];
  const columnCount = Math.max(csvParsed.headers ? csvParsed.headers.length : 0, ...csvParsed.rows.map((r) => r.length), 1);
  const guessed = guessCsvMapping(fields, csvParsed.headers, columnCount);
  csvMappingCols.innerHTML = Array.from({ length: columnCount }, (_, i) => {
    const headerLabel = (csvParsed.headers && csvParsed.headers[i]) || `Spalte ${i + 1}`;
    const sample = (csvParsed.rows[0] || [])[i] || "";
    return `
      <div class="csv-col-row">
        <label>${escapeHtml(headerLabel)}${sample ? ` <span class="muted">(z. B. „${escapeHtml(sample)}“)</span>` : ""}</label>
        <select class="csv-col-select" data-col="${i}">
          <option value="">— ignorieren —</option>
          ${fields
            .map((f) => `<option value="${f.key}" ${guessed[i] === f.key ? "selected" : ""}>${escapeHtml(f.label)}${f.required ? " *" : ""}</option>`)
            .join("")}
        </select>
      </div>`;
  }).join("");
  csvMappingPreview.textContent = `${csvParsed.rows.length} Zeile(n) in der Datei. * = Pflichtfeld.`;
  csvErrorsEl.classList.add("hidden");
  csvErrorsEl.innerHTML = "";
  csvMapping.classList.remove("hidden");
}

csvCancelBtn.addEventListener("click", () => {
  csvMapping.classList.add("hidden");
  csvParsed = null;
  formStatus.textContent = "";
});

csvApplyBtn.addEventListener("click", () => {
  if (!csvParsed) return;
  const fields = TYPE_FIELDS[labelType] || [];
  const colToField = Array.from(csvMappingCols.querySelectorAll(".csv-col-select")).map((s) => s.value);
  const requiredKeys = fields.filter((f) => f.required).map((f) => f.key);
  const imported = [];
  const errors = [];
  csvParsed.rows.slice(0, maxRowsFor(labelType)).forEach((row, i) => {
    const values = {};
    colToField.forEach((key, col) => {
      if (key) values[key] = row[col] || "";
    });
    const missing = requiredKeys.filter((k) => !values[k]);
    // Cable has no single required field — a number, "von" or "nach" is enough.
    const cableOk = labelType !== "cable" || !!(values.nr || values.von || values.nach);
    if (missing.length > 0 || !cableOk) {
      const reason = !cableOk
        ? "„Nr.“, „Von“ oder „Nach“ erforderlich"
        : missing.map((k) => `„${(fields.find((f) => f.key === k) || {}).label}“`).join(", ") + " fehlt";
      errors.push(`Zeile ${i + 1}: ${reason}`);
      return;
    }
    imported.push(values);
  });
  csvErrorsEl.innerHTML = errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("");
  csvErrorsEl.classList.toggle("hidden", errors.length === 0);
  if (imported.length === 0) {
    formStatus.textContent = "Keine gültigen Zeilen gefunden.";
    return;
  }
  rowsEl.innerHTML = "";
  imported.forEach((values) => {
    addRow();
    const row = rowsEl.lastElementChild;
    Object.entries(values).forEach(([key, val]) => {
      const input = row.querySelector(`.f-${key}`);
      if (input) input.value = val;
    });
  });
  renumberRows();
  if (errors.length === 0) csvMapping.classList.add("hidden"); // keep it open on partial success so the errors stay visible
  formStatus.textContent = `${imported.length} Zeile(n) übernommen${errors.length ? `, ${errors.length} übersprungen` : ""}.`;
});

// --- Patchfeld-Streifen: eigene Aufdrucke je Port ----------------------------
// Eine Zeile je Port; ein Aufdruck hat höchstens 20 Zeichen, ein Streifen höchstens 96 Ports (wie der Server).
const PATCH_MAX_PORTS = 96;
const PATCH_MAX_LABEL = 20;
function patchLabelLines() {
  const lines = patchLabelsInput.value.replace(/\r/g, "").split("\n").map((l) => l.trim());
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines;
}
function updatePatchCustomUi() {
  const custom = patchCustomCheck.checked;
  patchCustomFields.classList.toggle("hidden", !custom);
  patchFields.querySelectorAll(".patch-number-only").forEach((el) => el.classList.toggle("hidden", custom));
  const lines = patchLabelLines();
  const tooLong = lines.filter((l) => l.length > PATCH_MAX_LABEL).length;
  const over = lines.length > PATCH_MAX_PORTS;
  const parts = [lines.length === 1 ? "1 Anschluss" : `${lines.length} Anschlüsse`];
  if (over) parts.push(`Zu viele Zeilen: höchstens ${PATCH_MAX_PORTS}.`);
  if (tooLong) parts.push(`${tooLong} ${tooLong === 1 ? "Zeile ist" : "Zeilen sind"} länger als ${PATCH_MAX_LABEL} Zeichen und ${tooLong === 1 ? "wird" : "werden"} gekürzt.`);
  patchLabelsCount.textContent = parts.join(" ");
  patchLabelsCount.classList.toggle("field-error", over);
  patchLabelsCount.classList.toggle("hint", !over);
}
patchCustomCheck.addEventListener("change", updatePatchCustomUi);
patchLabelsInput.addEventListener("input", updatePatchCustomUi);

// --- Bogen-/Band-/Rollenformate --------------------------------------------
const KIND_LABELS = { sheet: "Bogen", tape: "Endlosband", single: "Einzeletikett (Rolle)" };
let formats = [];

async function loadFormats() {
  try {
    const data = await labelsJson("/api/formats");
    formats = Array.isArray(data) ? data : [];
  } catch (err) {
    formats = [];
    // 403 der Kundenkreis-Sperre: wie bisher keine Liste und keine Meldung (die Seite zeigt die Sperre selbst).
    // Alles andere mit dem verständlichen Text aus friendlyFetchError statt rohem Parser-/Programmfehler.
    if (err && err.status !== 403) {
      formStatus.textContent = "Fehler: Die Formate konnten nicht geladen werden. " + friendlyFetchError(err);
    }
  }
  formatSelect.removeAttribute("aria-busy");
  refilterFormatsForType();
}

// Kabel-/Patchfeld-Typen können nur auf ein Endlosband gedruckt werden — beim Wechsel dorthin
// (und zurück) die Optionsliste entsprechend ein-/ausblenden, statt eine Auswahl zuzulassen, die
// die PDF-Route ohnehin mit 400 ablehnen würde.
function visibleFormats() {
  return TAPE_ONLY_TYPES.has(labelType) ? formats.filter((f) => f.kind === "tape") : formats;
}

function refilterFormatsForType() {
  const list = visibleFormats();
  const byKind = { sheet: [], tape: [], single: [] };
  list.forEach((f) => byKind[f.kind]?.push(f));
  const previous = formatSelect.value;
  formatSelect.innerHTML = Object.entries(byKind)
    .filter(([, l]) => l.length)
    .map(
      ([kind, l]) =>
        `<optgroup label="${KIND_LABELS[kind] || kind}">${l
          .map((f) => `<option value="${f.id}">${escapeHtml(f.brand ? `${f.brand} ${f.name}` : f.name)}</option>`)
          .join("")}</optgroup>`
    )
    .join("");
  const savedId = localStorage.getItem("labels_format");
  if (list.some((f) => f.id === previous)) formatSelect.value = previous;
  else if (savedId && list.some((f) => f.id === savedId)) formatSelect.value = savedId;
  // Sonst stünde bei Kabel und Patchfeld das schmalste Band vorn (3,5 mm): gängig sind 12 mm.
  else if (TAPE_ONLY_TYPES.has(labelType) && list.some((f) => f.id === DEFAULT_TAPE)) formatSelect.value = DEFAULT_TAPE;
  updateFormatUi();
}

function currentFormat() {
  return formats.find((f) => f.id === formatSelect.value);
}

function updateFormatUi() {
  const f = currentFormat();
  if (!f) return;
  localStorage.setItem("labels_format", f.id);
  if (f.note) {
    formatNote.textContent = f.note;
    formatNote.classList.remove("hidden");
  } else {
    formatNote.classList.add("hidden");
  }
  calibrationWrap.classList.toggle("hidden", f.kind !== "sheet");
  updateCalibrationLink();
  updateOutputformatUi(f);
}

// PDF is always available. PNG (300dpi, for Brother-/Dymo-Beschriftungssoftware) needs a
// fixed-or-per-entry label size, so sheet formats are excluded — a PNG export of one cell out of
// a whole sheet doesn't match how that software expects a label. ZPL (native Zebra printer
// commands) additionally needs a single FIXED size to place things in dots against, so it's
// restricted to "single" (die-cut) formats only — not the variable-length tape formats.
function updateOutputformatUi(f) {
  const isPatch = labelType === "patch"; // patch always uses its own dedicated PDF-only route
  outputformatWrap.classList.toggle("hidden", isPatch || f.kind === "sheet");
  const zplOption = outputformatSelect.querySelector('option[value="zpl"]');
  zplOption.disabled = f.kind !== "single";
  if (outputformatSelect.value === "zpl" && f.kind !== "single") outputformatSelect.value = "pdf";
  updateGenerateBtnLabel();
}

// Primärknopf klar statt eines allgemeinen „Erzeugen" (Design-Runde 3, 2026-09-28) — nennt genau
// das Dateiformat, das ein Klick tatsächlich herunterlädt.
function updateGenerateBtnLabel() {
  const outputFormat = labelType === "patch" || outputformatWrap.classList.contains("hidden") ? "pdf" : outputformatSelect.value;
  generateBtn.textContent = outputFormat === "png" ? "Als PNG erzeugen" : outputFormat === "zpl" ? "Als ZPL erzeugen" : "Als PDF erzeugen";
}
outputformatSelect.addEventListener("change", updateGenerateBtnLabel);

function updateCalibrationLink() {
  const f = currentFormat();
  if (!f || f.kind !== "sheet") return;
  const params = new URLSearchParams({
    formatId: f.id,
    offsetXMm: offsetXInput.value || "0",
    offsetYMm: offsetYInput.value || "0",
  });
  calibrationLink.href = "/api/labels/calibration.pdf?" + params.toString();
}

formatSelect.addEventListener("change", updateFormatUi);
offsetXInput.addEventListener("input", updateCalibrationLink);
offsetYInput.addEventListener("input", updateCalibrationLink);

function filenameFromResponse(res, fallback) {
  const match = (res.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/);
  return match ? match[1] : fallback;
}

async function downloadFile(res, fallbackFilename, rowsSent) {
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw friendlyFetchError.httpError(res, data);
  }
  const filename = filenameFromResponse(res, fallbackFilename);
  // A7-Audit ("ehrliche Mengenmeldung"): X-Labels-Count/X-Labels-Skipped sagen, wie viele der
  // gesendeten Zeilen tatsächlich zu einem Etikett wurden — z. B. weil das 200er-Limit gegriffen
  // hat oder eine Zeile fürs gewählte Format ungültig war (etwa Text bei einer EAN-13-Barcode).
  const count = Number(res.headers.get("X-Labels-Count"));
  const skipped = Number(res.headers.get("X-Labels-Skipped"));
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  pdfDownloadLink.href = url;
  pdfDownloadLink.download = filename;
  // Ergebnisbereich (WZ-02): Dateiname + Größe + Etikettenzahl im Kopf/Körper, „Erneut herunterladen“ rechts.
  document.getElementById("pdf-result-sub").textContent = "✓ erzeugt und heruntergeladen";
  document.getElementById("pdf-result-name").textContent = filename;
  document.getElementById("pdf-result-meta").textContent = [
    Number.isFinite(count) && count > 0 ? `${count} Etikett${count === 1 ? "" : "en"}` : "",
    blob.size >= 1024 * 1024 ? (blob.size / (1024 * 1024)).toFixed(1) + " MB" : Math.max(1, Math.round(blob.size / 1024)) + " KB",
  ].filter(Boolean).join(" · ");
  pdfResult.classList.remove("hidden");
  pdfDownloadLink.click(); // sofortiger Download — kein verlässlicher Inline-Viewer in jedem Chrome (Policy "immer extern öffnen" ist bei IT-Dienstleister-Kunden keine Seltenheit)
  // Mit „2 Stück je Kabel“ ist die Etikettenzahl ein Vielfaches der Zeilen: die Meldung zählt deshalb Zeilen, soweit bekannt.
  const rows = Number.isFinite(rowsSent) && rowsSent > 0 ? rowsSent : count + skipped;
  formStatus.textContent =
    Number.isFinite(skipped) && skipped > 0
      ? `${filename} heruntergeladen — ${rows - skipped} von ${rows} Zeilen verarbeitet, ${skipped} übersprungen (Limit oder ungültige Angaben). Bitte prüfen oder aufteilen.`
      : `${filename} heruntergeladen.`;
}

generateBtn.addEventListener("click", async () => {
  const format = currentFormat();
  if (!format) {
    formStatus.textContent = "Bitte zuerst ein Format wählen.";
    return;
  }
  generateBtn.disabled = true;
  formStatus.textContent = "Erzeuge...";
  pdfResult.classList.add("hidden");
  try {
    if (labelType === "patch") {
      const custom = patchCustomCheck.checked;
      const labels = custom ? patchLabelLines() : null;
      if (custom && labels.length === 0) {
        formStatus.textContent = "Bitte mindestens einen Aufdruck eintragen.";
        return;
      }
      if (custom && labels.length > PATCH_MAX_PORTS) {
        formStatus.textContent = `Maximal ${PATCH_MAX_PORTS} Zeilen: ein Patchfeld-Streifen trägt höchstens ${PATCH_MAX_PORTS} Anschlüsse.`;
        return;
      }
      await downloadFile(
        await labelsFetch("/api/labels/patch-pdf", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            formatId: format.id,
            prefix: document.getElementById("patch-prefix").value,
            portStart: document.getElementById("patch-start").value,
            portCount: document.getElementById("patch-count").value,
            spacingMm: document.getElementById("patch-spacing").value,
            ...(custom ? { labels } : {}),
          }),
        }),
        "patchfeld.pdf"
      );
    } else {
      // Ganz leere Zeilen werden gar nicht erst geschickt (der Server zählte sie sonst als „übersprungen“).
      const entries = Array.from(rowsEl.querySelectorAll(".label-row")).map(readRow)
        .filter((e) => !Object.entries(e).every(([k, v]) => typeof v !== "string" || v === "" || k === "encryption" || k === "layout"));
      if (entries.length > maxRowsFor(labelType)) {
        formStatus.textContent = `Maximal ${maxRowsFor(labelType)} Zeilen auf einmal — bitte in mehreren Durchgängen erzeugen.`;
        return;
      }
      if (entries.length === 0) {
        formStatus.textContent = "Bitte mindestens eine Zeile ausfüllen.";
        return;
      }
      const outputFormat = outputformatWrap.classList.contains("hidden") ? "pdf" : outputformatSelect.value;
      // Druckprotokoll (lib/printLog.js): derselbe Kundenkontext wie beim Vorlagen-Speichern
      // (templateCustomerInput — von Hand eingetragen oder per Deep-Link `?customer=` vorbelegt,
      // siehe applyUrlCustomer()) wandert hier mit, unabhängig davon, ob gerade eine Vorlage
      // gespeichert wird — das Feld existiert immer, das Panel ist nur eingeklappt.
      const customerName = templateCustomerInput.value.trim();
      const body = {
        type: labelType,
        entries,
        formatId: format.id,
        codeType: codetypeSelect.value,
        offsetXMm: Number(offsetXInput.value) || 0,
        offsetYMm: Number(offsetYInput.value) || 0,
        blackWhite: blackWhiteCheck.checked,
        templateId: activeTemplateId || undefined,
        customerName: customerName || undefined,
        customerCentralId: centralIdForCustomerName(customerName) || undefined,
        ...(labelType === "cable" ? { cableCopies: Number(cableCopiesSelect.value) === 2 ? 2 : 1, cableOnlyNumber: cableOnlyNumberCheck.checked } : {}),
      };
      if (outputFormat === "pdf") {
        await downloadFile(
          await labelsFetch("/api/labels/pdf", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
          "labels.pdf",
          entries.length
        );
      } else {
        await downloadFile(
          await labelsFetch("/api/labels/export", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, outputFormat }),
          }),
          outputFormat === "zpl" ? "labels.zpl" : "label.png",
          entries.length
        );
      }
      addRecent(labelType, entries);
    }
  } catch (err) {
    formStatus.textContent = "Fehler: " + err.message;
  } finally {
    generateBtn.disabled = false;
  }
});

// Per-viewer convenience only (like the theme toggle), never sent anywhere. WLAN passwords are
// deliberately never persisted here — re-using a recent WLAN entry still means retyping the
// password, same "don't leave secrets lying around in browser storage" reasoning as the rest of
// this stack (pass.emha.app doesn't even keep its own generated values in memory).
const RECENT_KEY = "labels_recent";
const MAX_RECENT = 15;

function getRecent() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
  } catch {
    return [];
  }
}
function addRecent(type, entries) {
  // Große Stapel (aus der Dokumentation übernommene Schränke) kommen von dort jederzeit wieder; sie
  // würden den Browser-Speicher füllen und ihn für die kleinen Einträge unbrauchbar machen.
  if (entries.length > 200) return;
  try {
    const sanitized = entries.map((e) => (type === "wifi" ? { ...e, password: "" } : e));
    const list = getRecent();
    list.unshift({ type, entries: sanitized, at: Date.now() });
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch {
    // localStorage unavailable (private mode etc.) — recent-labels is a convenience, fine to skip.
  }
  renderRecent();
}

function recentSummary(entry) {
  const first = entry.entries[0] || {};
  const label =
    first.title ||
    first.ssid ||
    first.name ||
    first.url ||
    first.inventarnummer ||
    first.seriennummer ||
    first.hostname ||
    first.doseNr ||
    first.code ||
    first.nr ||
    first.von ||
    first.nach ||
    "(leer)";
  const extra = entry.entries.length > 1 ? ` +${entry.entries.length - 1}` : "";
  return `${TYPE_LABELS[entry.type]}: ${label}${extra}`;
}

function renderRecent() {
  const recent = getRecent();
  const el = document.getElementById("recent-labels");
  if (!el) return;
  if (recent.length === 0) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML =
    `<h2>Zuletzt erzeugt</h2>` +
    `<div class="recent-chips">${recent
      .map((r, i) => `<button type="button" class="chip" data-i="${i}">${escapeHtml(recentSummary(r))}</button>`)
      .join("")}</div>`;
  el.querySelectorAll(".chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const entry = recent[Number(btn.dataset.i)];
      labelType = entry.type;
      renderTypeSelect();
      rowsEl.innerHTML = "";
      rowsWrap.classList.remove("hidden");
      patchFields.classList.add("hidden");
      csvImportWrap.classList.remove("hidden");
      cableOptions.classList.toggle("hidden", labelType !== "cable");
      seriesPanel.classList.add("hidden");
      csvMapping.classList.add("hidden");
      csvParsed = null;
      updateCodetypeUi();
      refilterFormatsForType();
      entry.entries.forEach((values) => {
        addRow();
        const row = rowsEl.lastElementChild;
        Object.keys(values).forEach((key) => {
          const input = row.querySelector(`.f-${key}`);
          if (!input) return;
          if (input.type === "checkbox") input.checked = !!values[key];
          else input.value = values[key] || "";
        });
      });
      renumberRows();
      formStatus.textContent = entry.type === "wifi" ? "Passwort bitte erneut eingeben." : "";
    });
  });
}

// --- Vorlagen ------------------------------------------------------------------
const templateSelect = document.getElementById("template-select");
const templateDuplicateBtn = document.getElementById("template-duplicate-btn");
const templateExportBtn = document.getElementById("template-export-btn");
const templateDeleteBtn = document.getElementById("template-delete-btn");
const templateActiveNote = document.getElementById("template-active-note");
const templateSaveToggleBtn = document.getElementById("template-save-toggle-btn");
const templateSavePanel = document.getElementById("template-save-panel");
const templateNameInput = document.getElementById("template-name");
const templateLogoFile = document.getElementById("template-logo-file");
const templateLogoNote = document.getElementById("template-logo-note");
const templateSaveBtn = document.getElementById("template-save-btn");
const templateImportFile = document.getElementById("template-import-file");
const templateCustomerInput = document.getElementById("template-customer");
const templateCustomerLink = document.getElementById("template-customer-link");
const blackWhiteCheck = document.getElementById("blackwhite-check");

let activeTemplateId = null;

// Duplizieren/Exportieren/Löschen brauchen eine gewählte Vorlage: ohne Auswahl sind sie deaktiviert
// und sagen warum (kein stummer Klick). Knöpfe, die schon wegen fehlenden Rechts gesperrt sind
// (shared/perms-ui.js), bleiben unangetastet.
const TEMPLATE_NEEDS_SELECTION_HINT = "Zuerst oben eine Vorlage auswählen.";
const TEMPLATE_NEEDS_PERM_HINT = "Duplizieren und Löschen sind gesperrt: Dafür fehlt dir das Recht „Vorlagen verwalten“ (Einstellungen → Rollen).";
// Der Grund steht sichtbar unter der Auswahl (Tastatur und Handy sehen keinen Tooltip) und hängt per
// aria-describedby an den gesperrten Knöpfen; der Tooltip (title) bleibt als Zugabe.
function syncTemplateButtons() {
  const none = !templateSelect.value;
  const hintEl = document.getElementById("template-needs-hint");
  const reasons = [];
  let lockedAny = false;
  for (const btn of [templateDuplicateBtn, templateExportBtn, templateDeleteBtn]) {
    const need = String(btn.getAttribute("data-perm") || "").split(/\s+/).filter(Boolean);
    const lockedByPerm = need.length > 0 && window.stackPerms && !need.every(window.stackPerms.can);
    if (lockedByPerm) {
      lockedAny = true;
      btn.setAttribute("aria-describedby", "template-needs-hint");
      continue;
    }
    btn.disabled = none;
    if (none) {
      btn.dataset.needsSelection = "1";
      btn.setAttribute("aria-disabled", "true");
      btn.setAttribute("title", TEMPLATE_NEEDS_SELECTION_HINT);
      btn.setAttribute("aria-description", TEMPLATE_NEEDS_SELECTION_HINT);
      btn.setAttribute("aria-describedby", "template-needs-hint");
    } else {
      delete btn.dataset.needsSelection;
      btn.removeAttribute("aria-disabled");
      btn.removeAttribute("title");
      btn.removeAttribute("aria-description");
      btn.removeAttribute("aria-describedby");
    }
  }
  if (none) reasons.push(TEMPLATE_NEEDS_SELECTION_HINT);
  if (lockedAny) reasons.push(TEMPLATE_NEEDS_PERM_HINT);
  if (hintEl) {
    hintEl.textContent = reasons.join(" ");
    hintEl.classList.toggle("hidden", reasons.length === 0);
  }
}
templateSelect.addEventListener("change", syncTemplateButtons);
syncTemplateButtons();

function clearActiveTemplate() {
  activeTemplateId = null;
  templateActiveNote.classList.add("hidden");
  templateCustomerLink.classList.add("hidden");
}

async function loadTemplateList() {
  try {
    const list = await (await labelsFetch("/api/labels/templates")).json();
    templateSelect.innerHTML =
      '<option value="">— keine Vorlage —</option>' +
      list
        .map(
          (t) =>
            `<option value="${t.id}">${escapeHtml(t.name)}${t.customerName ? ` — ${escapeHtml(t.customerName)}` : ""}${t.hasLogo ? " (mit Logo)" : ""}</option>`
        )
        .join("");
  } catch {
    // template list is a convenience — a failed fetch just leaves the placeholder option
  }
  syncTemplateButtons();
}

// Kundenstamm-Combobox (Variante B, GET /api/customers): Freitext bleibt möglich, ein Treffer aus
// der Liste liefert zusätzlich die central_id fürs Speichern. Einmal beim Laden der Seite geholt —
// der Server cacht ohnehin 60s.
let centralCustomers = [];
async function loadCentralCustomers() {
  try {
    // Reiner Komfort (siehe unten): jeder Fehler bleibt still, deshalb ohne friendlyFetchError.
    const res = await fetch("/api/customers");
    const data = await res.json();
    centralCustomers = Array.isArray(data.customers) ? data.customers : [];
  } catch {
    centralCustomers = [];
  }
  const datalist = document.getElementById("template-customer-options");
  if (datalist) datalist.innerHTML = centralCustomers.map((c) => `<option value="${escapeHtml(c.name)}">`).join("");
}
function centralIdForCustomerName(name) {
  const needle = String(name || "").trim().toLowerCase();
  if (!needle) return null;
  const hit = centralCustomers.find((c) => c.name.trim().toLowerCase() === needle);
  return hit ? hit.id : null;
}
// Deep-Link-Kundenkontext (Vertrag 2.5, `?customer=<centralId>`): labels hat keine Hash-Routen,
// also genuegt location.search. Uebernimmt den Namen ins Vorlagen-Kundenfeld, wenn die Shell mit
// aktivem Kunden hierher verlinkt hat — Review-Befund B9 (2026-09-22): vorher wurde der Chip
// angezeigt, aber die App las den Parameter gar nicht.
function customerIdFromUrl() {
  try {
    return new URLSearchParams(location.search).get("customer") || null;
  } catch {
    return null;
  }
}
function applyUrlCustomer() {
  const id = customerIdFromUrl();
  if (!id) return;
  const hit = centralCustomers.find((c) => c.id === id);
  if (hit) templateCustomerInput.value = hit.name;
}

// --- "Aus doku übernehmen" (Paket C, docs/plans/2026-09-24-ausbau-playbook.md) ------------------
// Geräte: Asset-Tag (Titel + Inventarnummer/Seriennummer als Code), Seriennummer, Gerätename
// (Text-Etikett) und URL (Titel + Deep-Link als Code). Verkabelung (seit 2026-12-25): Kabel-Etikett
// (mit Nummer und beiden Enden), Netzwerkdose und Patchfeld-Streifen aus den Schränken. Für die
// übrigen Arten (WLAN, Kontakt, Regal-/Lagerplatz) hat doku kein passendes Feld — der Knopf stellt
// dort auf „Gerätename“ um, statt eine leere Liste zu öffnen.
const DOKU_IMPORT_TYPES = new Set(["asset", "serial", "device", "url", "cable", "socket", "patch"]);
// Kabel, Dosen und Patchfeld kommen aus der Verkabelung (GET /api/doku/cabling), nicht aus der Geräteliste.
// Die Adresse von doku nennt sie `art=kabel|dosen|patchfeld`.
const DOKU_CABLING_TYPES = new Set(["cable", "socket", "patch"]);
const DOKU_ART_TO_TYPE = { kabel: "cable", dosen: "socket", patchfeld: "patch" };
const DOKU_TYPE_TO_ART = { cable: "kabel", socket: "dosen", patch: "patchfeld" };
// Namen für die Meldungen je Art.
const DOKU_ART_WORDS = { cable: ["Kabel", "Kabel"], socket: ["Dose", "Dosen"], patch: ["Patchfeld", "Patchfelder"] };

let dokuLoadedDevices = [];
let dokuDevicePreselect = null; // Geräteschlüssel aus der Adresse: nur diese sind zu Beginn angekreuzt
// Verkabelung des gewählten Kunden (nur für Kabel, Dosen, Patchfeld) und was davon gerade ausgewählt ist.
let dokuCabling = null; // { racks, cables, outlets, panels } des Kunden dokuCablingCustomer
let dokuCablingCustomer = "";
let dokuCablingTruncated = false; // doku hat mehr geliefert, als labels je Liste annimmt (5000)
let dokuRackFilter = null; // null = alle Schränke, sonst Set der Schrank-IDs
const dokuChecked = new Map(); // Schlüssel (art:id) -> angekreuzt; was nicht drinsteht, gilt als angekreuzt
let dokuPanelChoice = null; // Patchfeld: ID des gewählten Patchfelds
let dokuLoadToken = 0; // verwirft Antworten, die eintreffen, nachdem schon ein anderer Kunde oder eine andere Art gewählt wurde

function dokuIsCabling() {
  return DOKU_CABLING_TYPES.has(labelType);
}

// Live-Befund 9 (Geräteakte, Paket T2 2026-09-24): doku übergibt seit der Geräteakte Schlüssel
// (`g<id>`/`r<id>`, eindeutig über general_devices UND devices), nicht mehr die nackte id — die
// war über beide Tabellen NICHT eindeutig. Eine alte reine Zahl (Lesezeichen von vor Paket T)
// bleibt rückwärtskompatibel: sie galt vorher ausschließlich general_devices.id, also `g<Zahl>`.
// Dieselbe Regel wie doku/public/deep-link.js normalizeDeviceKey, hier als eigene kleine Kopie
// (labels teilt kein gemeinsames JS-Modul mit doku dafür).
function normalizeDokuDeviceKey(value) {
  const v = String(value || "").trim();
  if (/^[gr][1-9][0-9]*$/i.test(v)) return v.toLowerCase();
  if (/^[1-9][0-9]*$/.test(v)) return `g${v}`;
  return v;
}

// `?doku=<zentrale Kunden-ID>` plus entweder `devices=<Schlüssel,…>` (Geräte) oder `art=kabel|dosen|patchfeld`
// und `schrank=<Kennung,…>` (leer = alle), bei Kabeln dazu `geplant=1` (nur die geplanten). Was nicht lesbar ist, kommt als Hinweistext mit zurück
// (`hints`) statt still zu verschwinden; Kennungen sind positive ganze Zahlen, höchstens 50.
function dokuParamsFromUrl() {
  try {
    const params = new URLSearchParams(location.search);
    const centralId = params.get("doku");
    if (!centralId) return null;
    const devicesParam = params.get("devices");
    const deviceIds = devicesParam
      ? devicesParam.split(",").map((s) => s.trim()).filter(Boolean)
      : null;
    const hints = [];
    let type = null;
    const artParam = (params.get("art") || "").trim();
    if (artParam) {
      type = DOKU_ART_TO_TYPE[artParam.toLowerCase()] || null;
      if (!type) hints.push(`Die Art „${artParam.slice(0, 30)}“ in der Adresse gibt es nicht — es geht um Geräte.`);
    }
    let rackIds = null;
    const rackParam = (params.get("schrank") || "").trim();
    if (type && rackParam) {
      const parts = rackParam.split(",").map((x) => x.trim()).filter(Boolean);
      rackIds = [...new Set(parts.filter((x) => /^[1-9][0-9]{0,9}$/.test(x)).map(Number))].slice(0, 50);
      const bad = parts.filter((x) => !/^[1-9][0-9]{0,9}$/.test(x));
      if (bad.length) hints.push(`Schrank-Angabe „${bad.slice(0, 3).join(", ").slice(0, 40)}“ in der Adresse ist ungültig und wird ignoriert.`);
      if (!rackIds.length) rackIds = null;
    }
    return { centralId, deviceIds, type, rackIds, planned: type === "cable" && params.get("geplant") === "1", hints, fromUrl: true };
  } catch {
    return null;
  }
}

// Nach dem Übernehmen der Adresse: doku, devices, art, schrank und geplant raus (replaceState, kein neuer
// Verlaufseintrag), damit ein Neuladen die Auswahl nicht noch einmal über das Gewählte legt. `customer`
// und alles andere bleibt. Dieselbe Idee wie shared/handoff.js consume(), das nur seine eigenen Felder kennt.
function consumeDokuUrlParams() {
  try {
    const params = new URLSearchParams(location.search);
    let changed = false;
    for (const key of ["doku", "devices", "art", "schrank", "geplant"]) {
      if (params.has(key)) {
        params.delete(key);
        changed = true;
      }
    }
    if (!changed) return;
    const qs = params.toString();
    history.replaceState(null, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
  } catch {
    // Adresse nicht änderbar (sehr alte Browser, Vorschau): ein späteres Neuladen wendet sie eben noch einmal an.
  }
}

function populateDokuCustomerSelect(extraId) {
  const current = dokuCustomerSelect.value || extraId || "";
  dokuCustomerSelect.innerHTML =
    '<option value="">— Kunde wählen —</option>' +
    centralCustomers.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join("");
  // Ein Kunde aus der Adresse, den der Kundenstamm nicht kennt (oder nicht liefert): trotzdem wählbar, damit die Liste geladen werden kann.
  if (current && !centralCustomers.some((c) => c.id === current)) {
    const opt = document.createElement("option");
    opt.value = current;
    opt.textContent = "Kunde aus der Adresse";
    dokuCustomerSelect.appendChild(opt);
  }
  if (current) dokuCustomerSelect.value = current;
}

// --- Auswahlliste (gemeinsam für Geräte und Verkabelung) ---------------------
function updateDokuApplyBtn() {
  const checks = Array.from(dokuDeviceRows.querySelectorAll(".doku-device-check"));
  const checkedCount = checks.filter((cb) => cb.checked).length;
  dokuDeviceAll.checked = checks.length > 0 && checkedCount === checks.length;
  dokuDeviceAll.indeterminate = checkedCount > 0 && checkedCount < checks.length;
  dokuImportApplyBtn.disabled = checkedCount === 0;
  // Patchfeld: genau eines, die Zahl wäre immer 1.
  dokuImportApplyBtn.textContent = checkedCount > 0 && labelType !== "patch" ? `Übernehmen (${checkedCount})` : "Übernehmen";
}

function resetDokuList() {
  dokuDeviceList.classList.add("hidden");
  dokuDeviceRows.innerHTML = "";
  dokuLoadedDevices = [];
  dokuDevicePreselect = null;
  dokuSearch.value = "";
  dokuCabling = null;
  dokuCablingCustomer = "";
  dokuChecked.clear();
  dokuPanelChoice = null;
  dokuRackSelect.classList.add("hidden");
  dokuCableFilters.classList.add("hidden");
  dokuImportApplyBtn.disabled = true;
  dokuImportApplyBtn.textContent = "Übernehmen";
}

// Ohne Vorauswahl (normaler Aufruf über den Knopf) startet alles angekreuzt — der häufigste Fall
// ist "alle Geräte dieses Kunden bedrucken", "Alle" dient dann zum Abwählen. Mit Vorauswahl (Deep-
// Link aus doku, `?devices=…`) sind nur genau die übergebenen Geräte angekreuzt.
function renderDokuDeviceRows() {
  const preselect = dokuDevicePreselect ? new Set(dokuDevicePreselect.map(normalizeDokuDeviceKey)) : null;
  const needle = dokuSearch.value.trim().toLowerCase();
  dokuDeviceRows.innerHTML = dokuLoadedDevices
    .map((d) => {
      const bits = [d.kind, d.location, d.ip ? `IP: ${d.ip}` : "", d.serial ? `S/N: ${d.serial}` : ""]
        .filter(Boolean)
        .join(" · ");
      if (needle && !`${d.name} ${bits}`.toLowerCase().includes(needle)) return "";
      // d.key (Geräteakte, Paket T2): eindeutig über beide doku-Tabellen. Fehlt er (ältere doku-
      // Fassung), bleibt nur die id als Rückfall — dieselbe Vorher-Regel, nie über einen ganzen
      // Kunden hinweg falsch, nur bei sehr alten doku-Ständen ohne Geräteakte überhaupt relevant.
      const key = d.key || normalizeDokuDeviceKey(d.id);
      const checked = dokuChecked.has(key) ? dokuChecked.get(key) : preselect ? preselect.has(key) : true;
      return `<label class="check doku-device-row">
        <input type="checkbox" class="doku-device-check" value="${escapeHtml(key)}" ${checked ? "checked" : ""}>
        <span><span class="ident">${escapeHtml(d.name)}</span>${bits ? ` — <span class="muted">${escapeHtml(bits)}</span>` : ""}</span>
      </label>`;
    })
    .join("");
  wireDokuChecks();
}

function wireDokuChecks() {
  dokuDeviceRows.querySelectorAll(".doku-device-check").forEach((cb) =>
    cb.addEventListener("change", () => {
      if (cb.type === "radio") dokuPanelChoice = Number(cb.value);
      else dokuChecked.set(cb.value, cb.checked);
      updateDokuApplyBtn();
    })
  );
  updateDokuApplyBtn();
}

// Chip „Verknüpft" (Paket objektref, shared/related-chip.js) zum gewählten Kunden der Gerätewahl:
// Tickets, Geräte, Durchläufe … aus allen Apps, bevor man Etiketten druckt.
const dokuRelated = document.getElementById("doku-related");
function renderDokuRelated(centralId) {
  if (!dokuRelated) return;
  const R = window.stackRelated;
  const O = window.stackObjectRef;
  dokuRelated.innerHTML = centralId && R && O
    ? R.chipHtml({ ref: O.formatRef({ app: "customers", type: "customer", id: centralId }), customer: centralId, context: "Kunde" })
    : "";
}

// Alle Zugriffs- und Fehlerfälle der beiden Abrufe gleich: gibt den Text zurück, wenn es nichts anzuzeigen gibt.
function dokuUnavailableText(data) {
  const doku = window.stack.appName("doku");
  if (data.noAccess) return `Für die Übernahme aus ${doku} fehlt dir der Zugang zu ${doku}.`;
  if (!data.available) return `${doku} ist gerade nicht erreichbar.`;
  if (data.notFound) return "Dieser Kunde ist in der Dokumentation nicht angebunden oder liegt im Papierkorb.";
  return "";
}

async function loadDokuDevices(centralId, preselectIds) {
  const token = ++dokuLoadToken;
  renderDokuRelated(centralId);
  resetDokuList();
  dokuAllWrap.classList.remove("hidden");
  dokuNoneBtn.classList.remove("hidden");
  if (!centralId) {
    dokuImportStatus.textContent = "";
    return false;
  }
  dokuImportStatus.textContent = "Lädt Geräte …";
  try {
    const res = await labelsFetch(`/api/doku/devices?customerId=${encodeURIComponent(centralId)}`);
    const data = await res.json();
    if (token !== dokuLoadToken) return false;
    const unavailable = dokuUnavailableText(data);
    if (unavailable) {
      dokuImportStatus.textContent = unavailable;
      return false;
    }
    dokuLoadedDevices = Array.isArray(data.devices) ? data.devices : [];
    if (dokuLoadedDevices.length === 0) {
      dokuImportStatus.textContent = "Keine Geräte gefunden.";
      return false;
    }
    dokuImportStatus.textContent = `${dokuLoadedDevices.length} Gerät(e) gefunden — ankreuzen und übernehmen.`;
    dokuDevicePreselect = preselectIds || null;
    renderDokuDeviceRows();
    dokuDeviceList.classList.remove("hidden");
    return true;
  } catch (err) {
    if (token === dokuLoadToken) dokuImportStatus.textContent = "Fehler: " + err.message;
    return false;
  }
}

function dokuImportSkipReason() {
  if (labelType === "url") return "ohne Link in der Dokumentation";
  if (labelType === "device") return "";
  return "ohne Seriennummer";
}

// Füllt Zeilen aus fertigen Werten (je Zeile ein Objekt Feldname -> Wert, `qrContent` als verstecktes
// Feld): bestehende Zeilen werden ersetzt, wie beim CSV-Import (csvApplyBtn oben) — dieselbe
// Erwartung, dieselbe Stelle im Ablauf.
function fillRowsFromValues(values) {
  rowsEl.innerHTML = "";
  values.forEach((v) => {
    addRow();
    const row = rowsEl.lastElementChild;
    Object.entries(v).forEach(([key, val]) => {
      if (key === "qrContent") {
        if (!val) return;
        const hidden = document.createElement("input");
        hidden.type = "hidden";
        hidden.className = "f-qrContent";
        hidden.value = val;
        row.appendChild(hidden);
        return;
      }
      const input = row.querySelector(`.f-${key}`);
      if (input) input.value = val;
    });
  });
  renumberRows();
}

// Füllt die Etikettenzeilen passend zur gewählten Art (Auftrag Paket C).
// asset/serial bekommen die Kurzadresse der Scan-Seite (go /d/<token>, d.qrUrl; ältere doku-Stände
// liefern die lange Adresse) als QR-Inhalt (qrContentOverride/lib/labelEntries.js) statt der
// Inventar-/Seriennummer als Klartext im Code — der Code trägt nur die opake ID, nie Namen.
// Geräte ohne Seriennummer bzw. ohne Link werden übersprungen und gezählt, nicht stillschweigend
// mit einer leeren Pflichtangabe eingetragen.
function applyDokuDevicesToRows(devices) {
  const values = [];
  let skipped = 0;
  for (const d of devices) {
    if (labelType === "asset") {
      if (!d.serial) {
        skipped++;
        continue;
      }
      values.push({ inventarnummer: d.serial, bezeichnung: d.name, eigentuemer: "", qrContent: d.qrUrl || d.url || "" });
    } else if (labelType === "serial") {
      if (!d.serial) {
        skipped++;
        continue;
      }
      values.push({ seriennummer: d.serial, geraet: d.name, qrContent: d.qrUrl || d.url || "" });
    } else if (labelType === "device") {
      values.push({ hostname: d.name, ip: d.ip || "" });
    } else if (labelType === "url") {
      const link = d.qrUrl || d.url;
      if (!link) {
        skipped++;
        continue;
      }
      values.push({ title: d.name, url: link });
    }
  }
  if (values.length === 0) {
    formStatus.textContent = `Keine Geräte übernommen${skipped > 0 ? ` (${skipped} ${dokuImportSkipReason()})` : ""}.`;
    return;
  }
  fillRowsFromValues(values);
  formStatus.textContent = `${values.length} Gerät(e) aus der Dokumentation übernommen${skipped > 0 ? `, ${skipped} übersprungen (${dokuImportSkipReason()})` : ""}.`;
}

// --- Verkabelung: Kabel, Dosen, Patchfelder ------------------------------------
function dokuCablingKey(art, id) {
  return `${art}:${id}`;
}

// Zeilen, die zur Schrankwahl, den Schaltern und der Suche passen. Ohne Schrank in der Wahl (null) zählt alles,
// auch ein Kabel ohne Schrank-Zuordnung.
function dokuCablingVisible() {
  if (!dokuCabling) return [];
  const inRacks = (ids) => !dokuRackFilter || ids.some((id) => dokuRackFilter.has(id));
  const needle = dokuSearch.value.trim().toLowerCase();
  const match = (text) => !needle || text.toLowerCase().includes(needle);
  if (labelType === "cable") {
    const onlyNumbered = dokuOnlyNumbered.checked;
    const onlyPlanned = dokuOnlyPlanned.checked;
    return dokuCabling.cables
      .filter((c) => inRacks(c.rackIds) && (!onlyNumbered || c.no) && (!onlyPlanned || c.planned))
      .map((c) => ({ item: c, key: dokuCablingKey("kabel", c.id), text: dokuCableText(c), html: dokuCableHtml(c) }))
      .filter((r) => match(r.text));
  }
  if (labelType === "socket") {
    return dokuCabling.outlets
      .filter((o) => inRacks(o.rackId ? [o.rackId] : []))
      .map((o) => ({ item: o, key: dokuCablingKey("dosen", o.id), text: dokuOutletText(o), html: `<span class="ident">${escapeHtml(o.label)}</span>${dokuRestHtml([o.room, o.panel])}` }))
      .filter((r) => match(r.text));
  }
  return dokuCabling.panels
    .filter((p) => inRacks(p.rackId ? [p.rackId] : []))
    .map((p) => {
      const rest = [p.rack, `${p.ports.length} Anschlüsse`];
      return { item: p, key: dokuCablingKey("patchfeld", p.id), text: [p.name, ...rest].join(" · "), html: `<span class="ident">${escapeHtml(p.name)}</span>${dokuRestHtml(rest)}` };
    })
    .filter((r) => match(r.text));
}

function dokuRestHtml(parts) {
  const rest = parts.filter(Boolean);
  return rest.length ? ` · <span class="muted">${escapeHtml(rest.join(" · "))}</span>` : "";
}

// „Nr. 107 · PF1/7 → SW1/7 · Cat6a · 50 cm · Blau · geplant“ — „→“ steht nur hier in der Oberfläche, im Druck „->“ (Helvetica kennt den Pfeil nicht).
function dokuCableText(c) {
  return [c.no ? `Nr. ${c.no}` : "ohne Nr.", `${c.from} → ${c.to}`, c.type, c.length, c.color, c.planned ? "geplant" : ""].filter(Boolean).join(" · ");
}
function dokuCableHtml(c) {
  const head = c.no ? `<span class="ident">Nr. ${escapeHtml(c.no)}</span>` : `<span class="muted">ohne Nr.</span>`;
  const rest = [`${c.from} → ${c.to}`, c.type, c.length, c.color].filter(Boolean);
  return `${head} · ${escapeHtml(rest.join(" · "))}${c.planned ? ` · <strong>geplant</strong>` : ""}`;
}
function dokuOutletText(o) {
  return [o.label, o.room, o.panel].filter(Boolean).join(" · ");
}

function renderDokuCablingRows() {
  const rows = dokuCablingVisible();
  const isPatch = labelType === "patch";
  dokuAllWrap.classList.toggle("hidden", isPatch);
  dokuNoneBtn.classList.toggle("hidden", isPatch);
  dokuCableFilters.classList.toggle("hidden", labelType !== "cable");
  if (isPatch && !rows.some((r) => r.item.id === dokuPanelChoice)) dokuPanelChoice = rows.length ? rows[0].item.id : null;
  dokuDeviceRows.innerHTML = rows
    .map((r) => {
      if (isPatch) {
        return `<label class="check doku-device-row">
          <input type="radio" name="doku-panel" class="doku-device-check" value="${r.item.id}" ${r.item.id === dokuPanelChoice ? "checked" : ""}>
          <span>${r.html}</span>
        </label>`;
      }
      const checked = dokuChecked.has(r.key) ? dokuChecked.get(r.key) : true;
      return `<label class="check doku-device-row">
        <input type="checkbox" class="doku-device-check" value="${escapeHtml(r.key)}" ${checked ? "checked" : ""}>
        <span>${r.html}</span>
      </label>`;
    })
    .join("");
  wireDokuChecks();
  const [one, many] = DOKU_ART_WORDS[labelType];
  const total = dokuCablingTotal();
  const cutNote = dokuCablingTruncated ? " Die Dokumentation hat mehr; es werden höchstens 5000 je Liste gezeigt." : "";
  dokuImportStatus.textContent = (rows.length === 0
    ? total === 0 ? `Keine ${many} gefunden.` : `Keine ${many} zu dieser Auswahl.`
    : isPatch
      ? `${rows.length} ${rows.length === 1 ? one : many} — eines wählen und übernehmen.`
      : `${rows.length} ${rows.length === 1 ? one : many}${rows.length < total ? ` von ${total}` : ""} — ankreuzen und übernehmen.`) + cutNote;
}

function dokuCablingTotal() {
  if (!dokuCabling) return 0;
  return labelType === "cable" ? dokuCabling.cables.length : labelType === "socket" ? dokuCabling.outlets.length : dokuCabling.panels.length;
}

// Anzahl je Schrank für die Auswahl: damit man sieht, wo etwas liegt, bevor man wählt.
function dokuRackCount(rackId) {
  if (labelType === "cable") return dokuCabling.cables.filter((c) => c.rackIds.includes(rackId)).length;
  if (labelType === "socket") return dokuCabling.outlets.filter((o) => o.rackId === rackId).length;
  return dokuCabling.panels.filter((p) => p.rackId === rackId).length;
}

// Schrankauswahl neu aufbauen: „Alle Schränke“, jeder Schrank mit Anzahl und, wenn die Adresse mehrere
// nannte, eine zusammenfassende Zeile. `rackIds`: Auswahl aus der Adresse (nur Schränke, die es gibt).
function renderDokuRackSelect() {
  const racks = dokuCabling ? dokuCabling.racks : [];
  dokuRackSelect.classList.toggle("hidden", racks.length === 0);
  const wantsMulti = dokuRackFilter && dokuRackFilter.size > 1;
  const names = racks.filter((r) => dokuRackFilter && dokuRackFilter.has(r.id)).map((r) => r.name || `Schrank ${r.id}`);
  dokuRackSelect.innerHTML =
    `<option value="">Alle Schränke</option>` +
    (wantsMulti ? `<option value="multi">${escapeHtml(names.join(" + "))}</option>` : "") +
    racks.map((r) => `<option value="${r.id}">${escapeHtml(r.name || `Schrank ${r.id}`)} (${dokuRackCount(r.id)})</option>`).join("");
  dokuRackSelect.value = wantsMulti ? "multi" : dokuRackFilter && dokuRackFilter.size === 1 ? String([...dokuRackFilter][0]) : "";
}

async function loadDokuCabling(centralId, opts = {}) {
  const token = ++dokuLoadToken;
  renderDokuRelated(centralId);
  resetDokuList();
  if (!centralId) {
    dokuImportStatus.textContent = "";
    return false;
  }
  dokuImportStatus.textContent = "Lädt Verkabelung …";
  try {
    const res = await labelsFetch(`/api/doku/cabling?customerId=${encodeURIComponent(centralId)}`);
    const data = await res.json();
    if (token !== dokuLoadToken) return false;
    const unavailable = dokuUnavailableText(data);
    if (unavailable) {
      dokuImportStatus.textContent = unavailable;
      return false;
    }
    dokuCabling = {
      racks: Array.isArray(data.racks) ? data.racks : [],
      cables: Array.isArray(data.cables) ? data.cables : [],
      outlets: Array.isArray(data.outlets) ? data.outlets : [],
      panels: Array.isArray(data.panels) ? data.panels : [],
    };
    dokuCablingCustomer = centralId;
    dokuCablingTruncated = data.truncated === true;
    // Schrank aus der Adresse: nur Kennungen, die es bei diesem Kunden gibt; der Rest ist ein Hinweis, kein Fehler.
    dokuRackFilter = null;
    if (opts.rackIds && opts.rackIds.length) {
      const known = new Set(dokuCabling.racks.map((r) => r.id));
      const ok = opts.rackIds.filter((id) => known.has(id));
      const unknown = opts.rackIds.filter((id) => !known.has(id));
      if (unknown.length) opts.hints.push(`Schrank ${unknown.slice(0, 5).join(", ")} gibt es bei diesem Kunden nicht${ok.length ? "" : " — es werden alle Schränke gezeigt"}.`);
      if (ok.length) dokuRackFilter = new Set(ok);
    }
    // „Nur mit Nummer“ ist von Anfang an an, sobald in dieser Auswahl nummerierte Kabel sind (das ist, was man am Kabel sucht).
    dokuSearch.value = "";
    dokuOnlyPlanned.checked = opts.planned === true;
    dokuOnlyNumbered.checked = false;
    dokuOnlyNumbered.checked = labelType === "cable" && dokuCablingVisible().some((r) => r.item.no);
    renderDokuRackSelect();
    renderDokuCablingRows();
    dokuDeviceList.classList.remove("hidden");
    return true;
  } catch (err) {
    if (token === dokuLoadToken) dokuImportStatus.textContent = "Fehler: " + err.message;
    return false;
  }
}

// Übernimmt die sichtbaren, angekreuzten Zeilen (Patchfeld: das gewählte). Ergebnis: Zahl der übernommenen Zeilen.
function applyDokuCablingToRows() {
  const picked = dokuCablingVisible().filter((r) => (labelType === "patch" ? r.item.id === dokuPanelChoice : dokuChecked.has(r.key) ? dokuChecked.get(r.key) : true));
  if (picked.length === 0) return 0;
  if (labelType === "patch") {
    const panel = picked[0].item;
    patchLabelsInput.value = panel.ports.map((p) => p.text).join("\n");
    patchCustomCheck.checked = true;
    updatePatchCustomUi();
    formStatus.textContent = `„${panel.name}“: ${panel.ports.length} Aufdrucke übernommen, vor dem Druck änderbar.`;
    return 1;
  }
  const max = maxRowsFor(labelType);
  const used = picked.slice(0, max);
  if (labelType === "cable") {
    fillRowsFromValues(used.map((r) => ({ nr: r.item.no, von: r.item.from, nach: r.item.to })));
    cableCopiesSelect.value = "2"; // beide Enden: ein Kabel trägt an jedem Ende ein Etikett
  } else {
    fillRowsFromValues(used.map((r) => ({ doseNr: r.item.label, patchport: r.item.panel, raum: r.item.room })));
  }
  const [one, many] = DOKU_ART_WORDS[labelType];
  formStatus.textContent =
    `${used.length} ${used.length === 1 ? one : many} aus der Dokumentation übernommen` +
    (labelType === "cable" ? " — zwei Stück je Kabel (beide Enden)" : "") +
    (picked.length > used.length ? `. Die übrigen ${picked.length - used.length} passen nicht mehr hinein (höchstens ${max} auf einmal), bitte in weiteren Durchgängen übernehmen` : "") +
    ".";
  return used.length;
}

// Wechselt der Mensch bei offener Übernahme die Art, passt sich die Liste an (Geräte <-> Verkabelung); eine Art ohne
// Anbindung an die Dokumentation schließt sie.
function refreshDokuPanelForType() {
  if (dokuImportPanel.classList.contains("hidden")) return;
  if (!DOKU_IMPORT_TYPES.has(labelType)) {
    dokuImportPanel.classList.add("hidden");
    return;
  }
  loadDokuForCurrentType();
}

function loadDokuForCurrentType() {
  const centralId = dokuCustomerSelect.value;
  return dokuIsCabling() ? loadDokuCabling(centralId) : loadDokuDevices(centralId);
}

function openDokuImportPanel() {
  populateDokuCustomerSelect();
  dokuImportPanel.classList.remove("hidden");
  if (dokuCustomerSelect.value) loadDokuForCurrentType();
  else {
    dokuImportStatus.textContent = centralCustomers.length ? "" : "Kundenstamm nicht verfügbar.";
    dokuCustomerSelect.focus();
  }
}

dokuImportToggleBtn.addEventListener("click", () => {
  // Passt die gewählte Art nicht (Standard ist „Asset-Label“), stellt der Knopf selbst auf
  // „Gerätename“ um, statt nur zu warnen — wer auf „Aus doku übernehmen“ klickt, will Geräte.
  if (!DOKU_IMPORT_TYPES.has(labelType)) {
    typeSelect.value = "device";
    typeSelect.dispatchEvent(new Event("change"));
    openDokuImportPanel();
    dokuImportStatus.textContent = `Art auf „${TYPE_LABELS.device}“ gestellt — Asset-Tag, Seriennummer, URL, Kabel, Netzwerkdose und Patchfeld gehen ebenfalls.`;
    return;
  }
  if (dokuImportPanel.classList.contains("hidden")) openDokuImportPanel();
  else dokuImportPanel.classList.add("hidden");
});

dokuImportCancelBtn.addEventListener("click", () => {
  dokuImportPanel.classList.add("hidden");
});

dokuCustomerSelect.addEventListener("change", () => {
  loadDokuForCurrentType();
});

dokuRackSelect.addEventListener("change", () => {
  const v = dokuRackSelect.value;
  if (v === "multi") return; // bleibt, was die Adresse gewählt hat
  dokuRackFilter = v ? new Set([Number(v)]) : null;
  renderDokuRackSelect();
  renderDokuCablingRows();
});

function rerenderDokuList() {
  if (dokuIsCabling()) renderDokuCablingRows();
  else renderDokuDeviceRows();
}
[dokuOnlyNumbered, dokuOnlyPlanned].forEach((el) => el.addEventListener("change", rerenderDokuList));
dokuSearch.addEventListener("input", rerenderDokuList);

// Alle/Keine gelten für die Zeilen, die gerade zu sehen sind (Suche, Schalter): übernommen wird, was sichtbar angekreuzt ist.
function setAllVisibleChecks(on) {
  dokuDeviceRows.querySelectorAll(".doku-device-check").forEach((cb) => {
    cb.checked = on;
    dokuChecked.set(cb.value, on);
  });
  updateDokuApplyBtn();
}
dokuDeviceAll.addEventListener("change", () => setAllVisibleChecks(dokuDeviceAll.checked));
dokuNoneBtn.addEventListener("click", () => setAllVisibleChecks(false));

dokuImportApplyBtn.addEventListener("click", () => {
  if (dokuIsCabling()) {
    if (applyDokuCablingToRows() > 0) dokuImportPanel.classList.add("hidden");
    return;
  }
  const ids = new Set(
    Array.from(dokuDeviceRows.querySelectorAll(".doku-device-check:checked")).map((cb) => cb.value)
  );
  const selected = dokuLoadedDevices.filter((d) => ids.has(d.key || normalizeDokuDeviceKey(d.id)));
  if (selected.length === 0) return;
  applyDokuDevicesToRows(selected);
  dokuImportPanel.classList.add("hidden");
});

// Von doku aus verlinkt (`?doku=<centralId>&devices=1,2,3`, siehe doku/public/app.js
// openLabelsForDevices: "Etiketten drucken" in der Geräteliste bzw. im Mehr-Menü eines Geräts;
// `?doku=<centralId>&art=kabel|dosen|patchfeld&schrank=3,7` aus der Schrankansicht).
// Geräte: die Etiketten-Art wechselt nur auf „Asset-Tag", wenn die aktuelle (Vorgabe beim Laden:
// „Asset-Label") gar nicht zu doku passt — steht sie schon auf einer unterstützten Art, bleibt sie stehen.
// Verkabelung: Art, Kunde und Schränke sind gewählt, die Liste ist geladen und schon übernommen
// (Kabel mit Nummer, sonst alle; Dosen alle; Patchfeld das erste des Schranks). Erzeugt und gedruckt
// wird nichts — das bleibt der Klick auf „Erzeugen“.
async function applyDokuUrlParams(override) {
  const params = override || dokuParamsFromUrl();
  if (!params) return;
  if (params.fromUrl) consumeDokuUrlParams();
  const hints = params.hints || [];
  if (params.type) {
    labelType = params.type;
    typeSelect.value = params.type;
    onTypeChanged();
    populateDokuCustomerSelect(params.centralId);
    dokuCustomerSelect.value = params.centralId;
    dokuImportPanel.classList.remove("hidden");
    const ok = await loadDokuCabling(params.centralId, { rackIds: params.rackIds, planned: params.planned, hints });
    if (ok) {
      const done = dokuCablingVisible().length > 0 ? applyDokuCablingToRows() : 0;
      if (done === 0) formStatus.textContent = `Keine ${DOKU_ART_WORDS[labelType][1]} bei dieser Auswahl — es wurde nichts übernommen.`;
      else {
        // Schon übernommen: das steht hier statt „ankreuzen und übernehmen“.
        dokuImportStatus.textContent = labelType === "patch"
          ? "Schon übernommen. Ein anderes Patchfeld: hier wählen und noch einmal übernehmen."
          : `${done} ${DOKU_ART_WORDS[labelType][done === 1 ? 0 : 1]} schon übernommen. Andere Auswahl: hier ankreuzen und noch einmal übernehmen.`;
      }
    }
    if (hints.length) dokuImportStatus.textContent = [dokuImportStatus.textContent, ...hints].filter(Boolean).join(" ");
    return;
  }
  if (!DOKU_IMPORT_TYPES.has(labelType) || DOKU_CABLING_TYPES.has(labelType)) {
    labelType = "asset";
    typeSelect.value = "asset";
    onTypeChanged();
  }
  populateDokuCustomerSelect(params.centralId);
  dokuCustomerSelect.value = params.centralId;
  dokuImportPanel.classList.remove("hidden");
  await loadDokuDevices(params.centralId, params.deviceIds);
  if (hints.length) dokuImportStatus.textContent = [dokuImportStatus.textContent, ...hints].filter(Boolean).join(" ");
}

// Übergabe aus dem Assistenten einer anderen App (Paket P5, shared/handoff.js, public/handoff-prefill.js):
// `?from=…&customer=…&device=…` übernimmt das Gerät aus der Dokumentation (derselbe Weg wie der Link
// aus doku), `?from=…&title=…&text=…` füllt eine Zeile im Asset-Label. Erzeugt und gedruckt wird nichts —
// das bleibt der Klick auf „Erzeugen“.
function applyHandoff() {
  const handoff = window.stackHandoff && window.stackHandoffPrefill
    ? window.stackHandoffPrefill.fromHandoff(window.stackHandoff.read())
    : null;
  if (!handoff || handoff.mode === "none") return;
  // loadCentralCustomers() ist asynchron: hat der Mensch in der Zwischenzeit schon Zeilen getippt, bleiben sie.
  const typed = Array.from(rowsEl.querySelectorAll("input")).some((input) => input.type !== "checkbox" && input.type !== "hidden" && input.value);
  window.stackHandoff.consume();
  if (typed) return;
  if (handoff.mode === "doku") {
    applyDokuUrlParams({ centralId: handoff.centralId, deviceIds: handoff.deviceKeys });
  } else {
    labelType = "text";
    typeSelect.value = "text";
    onTypeChanged();
    rowsEl.innerHTML = "";
    addRow();
    const row = rowsEl.lastElementChild;
    const title = row.querySelector(".f-title");
    const subtitle = row.querySelector(".f-subtitle");
    if (title) title.value = handoff.title;
    if (subtitle) subtitle.value = handoff.subtitle;
    renumberRows();
  }
  window.stackHandoff.showNotice(handoff.from, rowsWrap);
}

loadCentralCustomers().then(() => {
  applyUrlCustomer();
  applyDokuUrlParams();
  applyHandoff();
});

// Die Vorlage wird schon beim Auswählen geladen (Design-Welle 5): kein eigener „Laden“-Schritt mehr. Weil das Laden Art, Format und
// Zeilen neu aufbaut, fragt labels vorher nach, wenn im Formular schon etwas getippt steht — nichts wird stillschweigend überschrieben.
function hasUnsavedLabelInput() {
  const typed = Array.from(rowsEl.querySelectorAll("input:not([type]), input[type=text], input[type=password], textarea")).some((i) => i.value.trim());
  const prefix = document.getElementById("patch-prefix");
  return typed || (!patchFields.classList.contains("hidden") && !!(prefix && prefix.value.trim()));
}

async function loadSelectedTemplate() {
  const id = templateSelect.value;
  if (!id) {
    clearActiveTemplate();
    return;
  }
  if (id === activeTemplateId) return;
  if (hasUnsavedLabelInput()) {
    const name = templateSelect.options[templateSelect.selectedIndex]?.textContent || "diese Vorlage";
    const ok = await stackDialog.confirm(`Die Eingaben im Formular gehen verloren, wenn „${name}“ geladen wird.`, {
      title: "Vorlage laden?",
      confirmLabel: "Vorlage laden",
      cancelLabel: "Eingaben behalten",
    });
    if (!ok) {
      templateSelect.value = activeTemplateId || "";
      syncTemplateButtons();
      return;
    }
  }
  try {
    const tpl = await labelsJson(`/api/labels/templates/${id}`);
    labelType = tpl.type;
    typeSelect.value = tpl.type;
    onTypeChanged();
    if (tpl.formatId) {
      formatSelect.value = tpl.formatId;
      updateFormatUi();
    }
    codetypeSelect.value = tpl.codeType || "qr";
    updateCodetypeUi();
    blackWhiteCheck.checked = !!tpl.blackWhite;
    activeTemplateId = tpl.id;
    templateActiveNote.textContent = `Vorlage „${tpl.name}“ geladen${tpl.logoBase64 ? " (Logo wird mitgedruckt)" : ""}.`;
    templateActiveNote.classList.remove("hidden");
    if (tpl.customerCentralId) {
      templateCustomerLink.href = `${window.stack.url("customers")}#/kunden/${encodeURIComponent(tpl.customerCentralId)}`;
      templateCustomerLink.classList.remove("hidden");
    } else {
      templateCustomerLink.classList.add("hidden");
    }
  } catch (err) {
    formStatus.textContent = "Fehler beim Laden der Vorlage: " + err.message;
  }
}
templateSelect.addEventListener("change", loadSelectedTemplate);

templateDuplicateBtn.addEventListener("click", async () => {
  const id = templateSelect.value;
  if (!id) return;
  try {
    await labelsJson(`/api/labels/templates/${id}/duplicate`, { method: "POST" });
    await loadTemplateList();
    formStatus.textContent = "Vorlage dupliziert.";
  } catch (err) {
    formStatus.textContent = "Fehler: " + err.message;
  }
});

// A7-Audit (labels/public/app.js:1272-1280): löschte bisher ohne Rückfrage, und ein fetch ohne
// res.ok-Prüfung meldete "Vorlage gelöscht." selbst bei 403/500.
templateDeleteBtn.addEventListener("click", async () => {
  const id = templateSelect.value;
  if (!id) return;
  const name = templateSelect.options[templateSelect.selectedIndex]?.textContent || "diese Vorlage";
  if (!(await stackDialog.confirm(`„${name}“ wirklich löschen?`, { title: "Vorlage löschen", confirmLabel: "Löschen" }))) return;
  try {
    await labelsJson(`/api/labels/templates/${id}`, { method: "DELETE" });
    if (activeTemplateId === id) clearActiveTemplate();
    await loadTemplateList();
    formStatus.textContent = "Vorlage gelöscht.";
  } catch (err) {
    stackDialog.error(err.message || "Vorlage konnte nicht gelöscht werden.");
  }
});

templateExportBtn.addEventListener("click", () => {
  const id = templateSelect.value;
  if (!id) return;
  // A same-origin navigation to an attachment response triggers the browser's normal download —
  // no need for fetch()+blob just to save a JSON file.
  window.location.href = `/api/labels/templates/${id}/export`;
});

templateSaveToggleBtn.addEventListener("click", () => {
  templateSavePanel.classList.toggle("hidden");
});

templateLogoFile.addEventListener("change", () => {
  const file = templateLogoFile.files[0];
  if (!file) {
    templateLogoNote.classList.add("hidden");
    return;
  }
  templateLogoNote.textContent = `${file.name} (${Math.round(file.size / 1024)} KB)`;
  templateLogoNote.classList.remove("hidden");
});

templateNameInput.addEventListener("input", () => {
  templateNameInput.removeAttribute("aria-invalid");
  templateNameInput.parentElement.querySelector("[data-name-missing]")?.remove();
});

templateSaveBtn.addEventListener("click", async () => {
  if (!templateNameInput.value.trim()) {
    // Meldung direkt am Feld; der Server lehnt einen leeren Namen ebenfalls ab.
    if (!templateNameInput.parentElement.querySelector("[data-name-missing]")) {
      const line = document.createElement("p");
      line.className = "field-error";
      line.setAttribute("role", "alert");
      line.dataset.nameMissing = "";
      line.textContent = "„Vorlagenname“ fehlt.";
      templateNameInput.insertAdjacentElement("afterend", line);
    }
    templateNameInput.setAttribute("aria-invalid", "true");
    templateNameInput.focus();
    return;
  }
  const fd = new FormData();
  fd.append("name", templateNameInput.value || "");
  fd.append("type", labelType);
  fd.append("formatId", formatSelect.value || "");
  fd.append("codeType", codetypeSelect.value || "qr");
  fd.append("blackWhite", blackWhiteCheck.checked ? "true" : "false");
  const customerName = templateCustomerInput.value.trim();
  fd.append("customerName", customerName);
  fd.append("customerCentralId", centralIdForCustomerName(customerName) || "");
  if (templateLogoFile.files[0]) fd.append("logo", templateLogoFile.files[0]);
  try {
    const data = await labelsJson("/api/labels/templates", { method: "POST", body: fd });
    templateSavePanel.classList.add("hidden");
    templateNameInput.value = "";
    templateCustomerInput.value = "";
    templateLogoFile.value = "";
    templateLogoNote.classList.add("hidden");
    await loadTemplateList();
    templateSelect.value = data.id;
    syncTemplateButtons();
    formStatus.textContent = "Vorlage gespeichert.";
  } catch (err) {
    formStatus.textContent = "Fehler: " + err.message;
  }
});

document.getElementById("template-import-btn").addEventListener("click", () => templateImportFile.click());

templateImportFile.addEventListener("change", async () => {
  const file = templateImportFile.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const result = await labelsJson("/api/labels/templates/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    await loadTemplateList();
    templateSelect.value = result.id;
    syncTemplateButtons();
    formStatus.textContent = "Vorlage importiert.";
  } catch (err) {
    formStatus.textContent = "Fehler beim Import: " + err.message;
  }
  templateImportFile.value = "";
});

// --- Druckprotokoll (lib/printLog.js, S4/A7 "Druckprotokoll je Kunde") -----------------------
// Wie das Protokoll in sites-admin: nur bei geöffnetem <details> laden, nicht bei jedem
// Seitenaufruf — das ist ein selten gebrauchtes Nachschlagewerk, kein Teil des üblichen Ablaufs.
const printLogFold = document.getElementById("print-log-fold");
const printLogBody = document.getElementById("print-log-body");
function fmtLogDateTime(iso) {
  try {
    return new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });
  } catch {
    return iso;
  }
}
async function loadPrintLog() {
  try {
    stackText.loading(printLogBody);
    const { entries } = await labelsJson("/api/labels/print-log");
    printLogBody.innerHTML = entries.length
      ? `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Druckprotokoll</caption>
        <thead><tr><th scope="col">Zeit</th><th scope="col">Kunde</th><th scope="col">Art</th><th scope="col">Anzahl</th><th scope="col">Von … bis</th><th scope="col">Wer</th></tr></thead>
        <tbody>${entries
          .map(
            (e) =>
              `<tr><td>${fmtLogDateTime(e.ts)}</td><td>${escapeHtml(e.customerName || "-")}</td><td>${escapeHtml(TYPE_LABELS[e.type] || e.type)}</td><td class="num">${e.count}</td><td>${escapeHtml(e.firstValue || "-")}${e.lastValue && e.lastValue !== e.firstValue ? ` … ${escapeHtml(e.lastValue)}` : ""}</td><td>${escapeHtml(e.user)}</td></tr>`
          )
          .join("")}</tbody>
      </table></div>`
      : `<p class="hint">Noch keine Einträge.</p>`;
  } catch (err) {
    printLogBody.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
  }
}
if (printLogFold) {
  printLogFold.addEventListener("toggle", () => {
    if (printLogFold.open) loadPrintLog();
  });
}

renderTypeSelect();
renderRowsHeader();
addRow();
addRow();
renumberRows();
renderRecent();
loadFormats();
updateCodetypeUi();
loadTemplateList();

// Rechte (shared/perms-ui.js, Re-Audit R4 Paket labels-1): deaktiviert Knöpfe mit data-perm, auch
// in später gerenderten Ansichten. Der Server prüft ohnehin; ohne Antwort bleibt alles wie gerendert.
fetch("/api/me")
  .then((r) => (r.ok ? r.json() : null))
  .then((me) => { if (me && window.stackPerms) { window.stackPerms.init(me); syncTemplateButtons(); } })
  .catch(() => {});

// Unbekannte Adresse („#/gibtsnicht", altes Lesezeichen): Hinweis und Rückfall auf die Startansicht (RA-01)
// statt stumm die Startansicht unter der falschen Adresse. „#/?…" (Reiter in der Adresse) und Sprungmarken
// wie „#main" sind keine Ansichten.
function checkUnknownHash() {
  if (/^#\/[^?]/.test(location.hash) && window.stackShell && window.stackShell.unknownRoute) window.stackShell.unknownRoute({ home: "#/" });
}
window.addEventListener("hashchange", checkUnknownHash);
setTimeout(checkUnknownHash, 0);
