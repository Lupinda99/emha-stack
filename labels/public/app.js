const rowsEl = document.getElementById("rows");
const rowsWrap = document.getElementById("rows-wrap");
const rowsLiveStatus = document.getElementById("rows-live-status");
const addRowBtn = document.getElementById("add-row-btn");
const generateBtn = document.getElementById("generate-btn");
const csvFile = document.getElementById("csv-file");
const csvImportWrap = document.getElementById("csv-import-wrap");
const formStatus = document.getElementById("form-status");
const typeSelect = document.getElementById("type-select");
const codetypeWrap = document.getElementById("codetype-wrap");
const codetypeSelect = document.getElementById("codetype-select");
const codetypeNote = document.getElementById("codetype-note");
const patchFields = document.getElementById("patch-fields");
const formatSelect = document.getElementById("format-select");
const formatNote = document.getElementById("format-note");
const calibrationWrap = document.getElementById("calibration-wrap");
const calibrationLink = document.getElementById("calibration-link");
const offsetXInput = document.getElementById("offset-x");
const offsetYInput = document.getElementById("offset-y");
const pdfResult = document.getElementById("pdf-result");
const pdfDownloadLink = document.getElementById("pdf-download-link");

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

// Nur diese Arten tragen überhaupt einen QR-Code/Barcode — Text-Etiketten (device/socket/shelf)
// und Kabel/Patch haben kein Code-Feld, das man umschalten könnte.
const CODE_CAPABLE_TYPES = new Set(["text", "wifi", "url", "vcard", "asset", "serial"]);
const CODETYPE_NOTES = {
  ean13: "Nur 12- oder 13-stellige Ziffern — ungültige Zeilen werden übersprungen. Bei 12 Ziffern wird die Prüfziffer automatisch ergänzt.",
  code39: "Nur Großbuchstaben, Ziffern und - . $ / + % sowie Leerzeichen — ungültige Zeilen werden übersprungen.",
};

let labelType = "text";

const EYE_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
const COPY_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
const CHECK_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';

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
      <input type="text" class="f-ssid" placeholder="WLAN-Name (SSID)">
      <div class="input-with-actions">
        <input type="password" class="f-password mono" placeholder="Passwort" autocomplete="new-password">
        <button type="button" class="btn-icon pw-reveal-btn" title="Anzeigen">${EYE_ICON}</button>
        <button type="button" class="btn-icon pw-copy-btn" title="Kopieren">${COPY_ICON}</button>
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
  row.innerHTML = fieldRowHtml(labelType) + `<button type="button" class="btn-icon remove-row">×</button>`;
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
  revealBtn.addEventListener("click", () => {
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    revealBtn.title = showing ? "Anzeigen" : "Verbergen";
    revealBtn.classList.toggle("active", !showing);
  });
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(input.value || "");
      copyBtn.innerHTML = CHECK_ICON;
      setTimeout(() => (copyBtn.innerHTML = COPY_ICON), 1200);
    } catch {
      copyBtn.title = "Kopieren fehlgeschlagen";
    }
  });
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

function onTypeChanged() {
  const isPatch = labelType === "patch";
  rowsWrap.classList.toggle("hidden", isPatch);
  patchFields.classList.toggle("hidden", !isPatch);
  csvImportWrap.classList.toggle("hidden", labelType !== "text");
  if (!isPatch) {
    rowsEl.innerHTML = "";
    addRow();
    addRow();
    renumberRows();
  }
  formStatus.textContent = "";
  refilterFormatsForType();
  updateCodetypeUi();
}

typeSelect.addEventListener("change", () => {
  labelType = typeSelect.value;
  onTypeChanged();
});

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
    };
  }
  if (labelType === "serial") {
    return {
      seriennummer: row.querySelector(".f-seriennummer").value.trim(),
      geraet: row.querySelector(".f-geraet").value.trim(),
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
      von: row.querySelector(".f-von").value.trim(),
      nach: row.querySelector(".f-nach").value.trim(),
      layout: row.querySelector(".f-layout").value,
    };
  }
  return { title: row.querySelector(".f-title").value.trim(), subtitle: row.querySelector(".f-subtitle").value.trim() };
}

addRowBtn.addEventListener("click", addRowInteractive);

csvFile.addEventListener("change", async () => {
  if (!csvFile.files[0]) return;
  const fd = new FormData();
  fd.append("file", csvFile.files[0]);
  formStatus.textContent = "Lese CSV...";
  try {
    const res = await fetch("/api/labels/parse-csv", { method: "POST", body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Fehler");
    data.entries.forEach((e) => {
      addRow();
      const last = rowsEl.lastElementChild;
      last.querySelector(".f-title").value = e.title;
      last.querySelector(".f-subtitle").value = e.subtitle;
    });
    renumberRows();
    formStatus.textContent = `${data.entries.length} Zeile(n) aus CSV übernommen.`;
  } catch (err) {
    formStatus.textContent = "Fehler: " + err.message;
  }
  csvFile.value = "";
});

// --- Bogen-/Band-/Rollenformate --------------------------------------------
const KIND_LABELS = { sheet: "Bogen", tape: "Endlosband", single: "Einzeletikett (Rolle)" };
let formats = [];

async function loadFormats() {
  try {
    formats = await (await fetch("/api/formats")).json();
  } catch {
    formats = [];
  }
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
}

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

async function downloadPdf(res) {
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Fehler");
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  pdfDownloadLink.href = url;
  pdfResult.classList.remove("hidden");
  pdfDownloadLink.click(); // sofortiger Download — kein verlässlicher Inline-PDF-Viewer in jedem Chrome (Policy "PDFs immer extern öffnen" ist bei IT-Dienstleister-Kunden keine Seltenheit)
  formStatus.textContent = "PDF heruntergeladen.";
}

generateBtn.addEventListener("click", async () => {
  const format = currentFormat();
  if (!format) {
    formStatus.textContent = "Bitte zuerst ein Format wählen.";
    return;
  }
  generateBtn.disabled = true;
  formStatus.textContent = "Erzeuge PDF...";
  pdfResult.classList.add("hidden");
  try {
    if (labelType === "patch") {
      await downloadPdf(
        await fetch("/api/labels/patch-pdf", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            formatId: format.id,
            prefix: document.getElementById("patch-prefix").value,
            portStart: document.getElementById("patch-start").value,
            portCount: document.getElementById("patch-count").value,
            spacingMm: document.getElementById("patch-spacing").value,
          }),
        })
      );
    } else {
      const entries = Array.from(rowsEl.querySelectorAll(".label-row")).map(readRow);
      await downloadPdf(
        await fetch("/api/labels/pdf", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: labelType,
            entries,
            formatId: format.id,
            codeType: codetypeSelect.value,
            offsetXMm: Number(offsetXInput.value) || 0,
            offsetYMm: Number(offsetYInput.value) || 0,
          }),
        })
      );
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
    `<p class="muted" style="margin-top:var(--space-4)">Zuletzt erzeugt:</p>` +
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
      csvImportWrap.classList.toggle("hidden", labelType !== "text");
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

renderTypeSelect();
addRow();
addRow();
renumberRows();
renderRecent();
loadFormats();
updateCodetypeUi();
