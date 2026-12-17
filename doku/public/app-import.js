// Importe: Ergebnis, Excel, Gesamt-Mappe, Netzwerk-Scan, kombinierter Import
// Teil der früheren app.js (Vereinfachung Welle 3, M7): klassisches Skript im selben globalen
// Gültigkeitsbereich, in index.html direkt nach app-records.js geladen — Reihenfolge nicht ändern.

// --- Import-Ergebnis: gemeinsame "was wurde importiert"-Übersicht + Drucken/Exportieren ---
// Shared by the network-scan, Excel and Windows-Server importers below — each hands it one or
// more named sections (a heading + the imported rows + column definitions) once its commit step
// succeeds, instead of navigating straight back to the plain record list. Reuses the exact same
// @media-print isolation technique as printItDoku (a dedicated, normally-hidden print area).
function recordTypeColumns(rt) {
  return rt.fields.map((f) => ({
    label: f.label,
    value: (item) => {
      // Passwörter stehen in keiner Antwort mehr im Klartext (has_secret) — die Zusammenfassung
      // sagt nur, ob eins hinterlegt ist.
      if (f.sensitive) return item.has_secret ? "•••••• (hinterlegt)" : "";
      if (f.type === "date") return formatDateDe(item[f.name]);
      // Beschriftung statt Schlüssel — dieselbe Auflösung wie in der Liste und im Druck, sonst
      // stünde in der Import-Zusammenfassung „anwendung" und in der Tabelle daneben „Anwendung".
      if (f.type === "select") return (f.options || []).find((o) => o.value === item[f.name])?.label || item[f.name] || "";
      if (f.type === "device-select") {
        const d = rackDevicesCache.find((rd) => String(rd.id) === String(item[f.name]));
        return d ? `${d.rack_name} · ${d.name}` : "—";
      }
      if (f.type === "general-device-select") {
        const d = generalDevicesCache.find((gd) => String(gd.id) === String(item[f.name]));
        return d ? d.name : "—";
      }
      if (f.type === "location-select") {
        const l = locationsCache.find((x) => String(x.id) === String(item[f.name]));
        return l ? l.name : "—";
      }
      return item[f.name] || "";
    },
  }));
}

function sectionTableHtml(section, tableClass) {
  if (section.rows.length === 0) return `<p class="muted">Keine Einträge.</p>`;
  return `<table class="${tableClass}">
    <thead><tr>${section.columns.map((c) => `<th>${escapeHtml(c.label)}</th>`).join("")}</tr></thead>
    <tbody>
      ${section.rows
        .map(
          (r) => `<tr>${section.columns.map((c) => `<td>${escapeHtml(String(c.value(r) ?? ""))}</td>`).join("")}</tr>`
        )
        .join("")}
    </tbody>
  </table>`;
}

function importSummaryPrintArea() {
  let area = document.getElementById("import-summary-print");
  if (!area) {
    area = document.createElement("div");
    area.id = "import-summary-print";
    document.body.appendChild(area);
  }
  return area;
}

async function printImportSummary(customerId, title, sections) {
  const { customer } = await api(`/api/customers/${customerId}`);
  const today = new Date().toLocaleDateString("de-DE");
  importSummaryPrintArea().innerHTML = `
    <div class="itdoku-print">
      <h1>${escapeHtml(customer.name)} — ${escapeHtml(title)}</h1>
      <p class="muted">Stand: ${today}</p>
      ${sections.map((sec) => `<h3>${escapeHtml(sec.heading)}</h3>${sectionTableHtml(sec, "print-table")}`).join("")}
    </div>
  `;
  window.print();
}

function renderImportSummaryScreen(container, customerId, rt, { title, sections }) {
  const totalCount = sections.reduce((sum, sec) => sum + sec.rows.length, 0);
  container.innerHTML = `
    <div class="toolbar mt-0 mb-3">
      <div>
        <h2 class="m-0">${escapeHtml(title)}</h2>
        <p class="muted">${totalCount} ${totalCount === 1 ? "Eintrag" : "Einträge"} importiert.</p>
      </div>
      <span class="spacer"></span>
      <div class="cluster">
        <button type="button" class="btn btn-ghost" id="import-summary-print-btn">Drucken / Exportieren</button>
        <button type="button" class="btn btn-primary" id="import-summary-done-btn">Fertig</button>
      </div>
    </div>
    ${sections
      .map(
        (sec) => `
      <h2>${escapeHtml(sec.heading)}</h2>
      <div class="table-wrap">${sectionTableHtml(sec, "data-table")}</div>
    `
      )
      .join("")}
  `;
  document
    .getElementById("import-summary-print-btn")
    .addEventListener("click", () => printImportSummary(customerId, title, sections));
  document
    .getElementById("import-summary-done-btn")
    .addEventListener("click", () => renderRecordListSection(container, customerId, rt));
}

// Zentrale Drop-Zone (shared/tokens.css .drop-zone) für eine einzelne .xlsx-Datei: das echte Dateifeld sitzt
// unsichtbar in der Fläche, ein abgelegte Datei geht denselben change-Weg wie die Dateiauswahl.
function xlsxDropZoneHtml(inputId) {
  return `<label for="${inputId}" class="drop-zone drop-zone-sm" data-xlsx-drop><span>Excel-Datei (.xlsx) hierher ziehen oder hier klicken</span><input type="file" id="${inputId}" accept=".xlsx" class="sr-only"></label>`;
}
function wireXlsxDropZone(scope) {
  const zone = scope.querySelector("[data-xlsx-drop]");
  if (!zone) return;
  const input = zone.querySelector("input[type=file]");
  for (const t of ["dragenter", "dragover"]) zone.addEventListener(t, (ev) => { ev.preventDefault(); zone.classList.add("drag-over"); });
  for (const t of ["dragleave", "drop"]) zone.addEventListener(t, (ev) => { ev.preventDefault(); zone.classList.remove("drag-over"); });
  zone.addEventListener("drop", (ev) => {
    const files = ev.dataTransfer && ev.dataTransfer.files;
    if (!files || !files.length) return;
    try {
      const dt = new DataTransfer();
      dt.items.add(files[0]);
      input.files = dt.files;
    } catch { return; }
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

// --- Excel-Bulk-Import (alte Kunden-Vorlagen) — verfügbar für alle 5 Datensatz-Typen ---
// Same "admin reviews every row before anything is written" shape as the network-scan importer:
// upload → server does fuzzy header matching → editable preview table → explicit commit.
async function renderExcelImportStep1(container, customerId, rt) {
  container.innerHTML = `
    <div class="toolbar mt-0 mb-3">
      <a href="#" id="excel-import-back">← Zurück zur Liste</a>
    </div>
    <h2>Excel-Import: ${escapeHtml(rt.tabLabel)}</h2>
    <p class="muted">Sucht in der Excel-Datei das Blatt für ${escapeHtml(rt.tabLabel)} (nach Name oder Spalten),
      findet die Überschriftenzeile und ordnet die Spalten automatisch zu. Vorlagezeilen ohne echten Eintrag
      werden übersprungen. Die Datei wird nur auf diesem Server gelesen, nichts geht an externe Dienste.
      Gespeichert wird erst, wenn du im nächsten Schritt bestätigst.</p>
    <p class="muted">Mehrere Blätter auf einmal (Geräte, Benutzer, Zugänge …)?
      <button type="button" class="btn btn-ghost btn-sm" id="excel-import-all">Ganze Excel-Mappe importieren</button></p>
    ${xlsxDropZoneHtml("excel-import-file")}
    <div class="form-error field-error" id="excel-import-error" role="alert"></div>
  `;
  document.getElementById("excel-import-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });
  wireXlsxDropZone(container);
  document.getElementById("excel-import-all").addEventListener("click", () => renderWorkbookImportStep1(container, customerId, rt));
  document.getElementById("excel-import-file").addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    const errEl = document.getElementById("excel-import-error");
    errEl.textContent = "Wird gelesen …";
    try {
      const data = await uploadExcelFile(`/api/customers/${customerId}/bulk-import/${rt.key}/preview`, file);
      renderExcelImportStep2(container, customerId, rt, data);
    } catch (err) {
      stackDialog.fieldError(errorScope(errEl), err.message);
      ev.target.value = "";
    }
  });
}

// Excel-Datei hochladen und die Vorschau holen. Die Datei wird zuerst in den Speicher gelesen:
// Ist sie gerade gesperrt, verändert oder nur als OneDrive-Platzhalter vorhanden, meldete fetch()
// sonst bloß „Failed to fetch“. So gibt es eine Meldung, mit der man etwas anfangen kann.
async function uploadExcelFile(url, file) {
  if (!/\.xlsx$/i.test(file.name)) throw new Error("Bitte eine .xlsx-Datei wählen (ältere .xls-Dateien vorher in Excel als .xlsx speichern).");
  let bytes;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new Error("Die Datei ließ sich nicht lesen. Ist sie noch in Excel geöffnet oder liegt sie nur in OneDrive (nicht auf diesem Rechner)? Datei schließen bzw. lokal speichern und neu wählen.");
  }
  const fd = new FormData();
  fd.append("file", new Blob([bytes], { type: file.type || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), file.name);
  const res = await fetchRaw(url, { method: "POST", body: fd });
  let data = null;
  try { data = await res.json(); } catch { /* z. B. HTML-Fehlerseite des Proxys */ }
  if (res.status === 413) throw new Error("Die Datei ist zu groß.");
  if (!res.ok || !data) throw friendlyFetchError.httpError(res, data);
  return data;
}

// Auswahlfeld in der Import-Vorschau. `.excel-cell` sitzt auf dem <select>, damit das Einsammeln
// beim Übernehmen unverändert über dieselbe Klasse läuft (ein <select> hat `.value` genau wie ein
// <input>). Der Standardwert des Feldes greift, wenn die Datei zu dieser Spalte nichts mitbringt.
function excelSelectCellHtml(f, rawValue) {
  const raw = String(rawValue ?? "").trim();
  const known = (f.options || []).some((o) => o.value === raw);
  // Was in der Datei stand, bleibt gewählt — auch wenn die Liste es nicht kennt. Nur wo die Datei
  // nichts mitbringt, greift der Standardwert des Feldes.
  const current = raw || f.default || "";
  const extra = raw && !known ? [{ value: raw, label: `${raw} (unbekannt)` }] : [];
  return `<select class="excel-cell" data-field="${f.name}">
    ${[...extra, ...(f.options || [])]
      .map((o) => `<option value="${escapeHtml(o.value)}" ${o.value === current ? "selected" : ""}>${escapeHtml(o.label)}</option>`)
      .join("")}
  </select>`;
}

function renderExcelImportStep2(container, customerId, rt, data) {
  container.innerHTML = `
    <div class="toolbar mt-0 mb-3">
      <a href="#" id="excel-import-back">← Zurück zur Liste</a>
      <span class="spacer"></span>
      <div class="cluster">
        <button type="button" class="btn btn-ghost" id="excel-import-cancel">Abbrechen</button>
        <button type="button" class="btn btn-primary" id="excel-import-commit">Ausgewählte übernehmen</button>
      </div>
    </div>
    <h2>Vorschau: ${data.rowCount} Zeile(n) gefunden</h2>
    <p class="muted">
      ${data.sheet ? `Blatt „${escapeHtml(data.sheet)}“${data.headerRow ? `, Überschrift in Zeile ${data.headerRow}` : ""}.` : ""}
      ${data.skipped ? `${data.skipped} Vorlagezeile(n) ohne echten Eintrag übersprungen.` : ""}
      Automatisch zugeordnet: ${data.matchedFields.map((f) => escapeHtml(fieldLabel(rt, f))).join(", ") || "keine"}.
      ${
        data.unmatchedColumns.length > 0
          ? `Nicht zugeordnete Spalten aus der Datei (ignoriert): ${data.unmatchedColumns.map(escapeHtml).join(", ")}.`
          : ""
      }
      Alle Felder unten sind editierbar — bitte vor dem Übernehmen kurz gegenprüfen.
    </p>
    ${
      data.rows.length === 0
        ? `<p class="muted">Keine Datenzeilen gefunden.</p>`
        : `<div class="table-wrap"><table class="data-table" id="excel-import-table">
      <thead><tr>
        <th></th>
        ${rt.fields.map((f) => `<th>${escapeHtml(f.label)}</th>`).join("")}
      </tr></thead>
      <tbody>
        ${data.rows
          .map(
            (row, i) => `
          <tr data-i="${i}">
            <td><input type="checkbox" class="excel-row-check" checked></td>
            ${rt.fields
              .map((f) =>
                // Ein Feld mit fester Werteliste bekommt auch hier die Auswahl, nicht ein
                // Textfeld: sonst tippt jemand „Provider " in eine Spalte, die der Server gegen
                // die CHECK-Bedingung prüft, und der ganze Import scheitert an einem Leerzeichen.
                // Ein Wert aus der Datei, den die Liste nicht kennt, steht als eigener, gewählter
                // Eintrag darin — er geht so nicht still verloren, sondern ist sichtbar falsch.
                f.type === "select"
                  ? `<td>${excelSelectCellHtml(f, row[f.name])}</td>`
                  : `<td><input type="text" class="excel-cell" data-field="${f.name}" value="${escapeHtml(row[f.name] || "")}"></td>`
              )
              .join("")}
          </tr>`
          )
          .join("")}
      </tbody>
    </table></div>`
    }
    <div class="form-error field-error" id="excel-import-error"></div>
  `;
  document.getElementById("excel-import-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });
  document.getElementById("excel-import-cancel").addEventListener("click", () => renderRecordListSection(container, customerId, rt));
  document.getElementById("excel-import-commit").addEventListener("click", async () => {
    const rows = [];
    document.querySelectorAll("#excel-import-table tbody tr").forEach((tr) => {
      if (!tr.querySelector(".excel-row-check").checked) return;
      const obj = {};
      tr.querySelectorAll(".excel-cell").forEach((input) => (obj[input.dataset.field] = input.value));
      rows.push(obj);
    });
    if (rows.length === 0) {
      stackDialog.fieldError(errorScope(document.getElementById("excel-import-error")), "Nichts ausgewählt.");
      return;
    }
    try {
      const { items } = await api(`/api/customers/${customerId}/bulk-import/${rt.key}/commit`, {
        method: "POST",
        body: JSON.stringify({ rows }),
      });
      renderImportSummaryScreen(container, customerId, rt, {
        title: `Import-Ergebnis: Excel-Import (${rt.tabLabel})`,
        sections: [{ heading: rt.tabLabel, rows: items, columns: recordTypeColumns(rt) }],
      });
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("excel-import-error")), err.message);
    }
  });
}

// --- Gesamt-Import einer Excel-Mappe (2026-09-29) ---
// Eine Datei, alle Blätter: jedes Blatt wird einem Datentyp zugeordnet, dazu die Netzwerkangaben
// aus dem Kopf des Geräteblatts — eine Vorschau, ein Klick. Gelesen wird auf dem doku-Server,
// nicht bei einem externen Dienst.
const WORKBOOK_SECTIONS = [
  { key: "general-devices", rtKey: "general-devices", label: "Geräte" },
  { key: "users", rtKey: "users", label: "Benutzer" },
  { key: "providers", rtKey: "access-credentials", label: "Provider (als Zugänge)", fixed: ["kategorie"] },
  { key: "access-credentials", rtKey: "access-credentials", label: "Zugänge" },
  { key: "licenses", rtKey: "licenses", label: "Lizenzen" },
];
const WORKBOOK_OVERVIEW_LABELS = {
  telefonanlage: "Telefonanlage", mailsystem: "Mailsystem", azure_connect: "Azure Connect",
  oeffentliche_ip: "Öffentliche IP", ip_adressbereich: "IP-Adressbereich", dhcp_bereich: "DHCP-Bereich",
  dns: "DNS", gateway: "Gateway", domaene: "Domäne", domaenen_admin: "Domänen-Admin",
  domaenen_admin_passwort: "Passwort Domänen-Admin", backup: "Backup", managed_service: "Managed Service",
  cloud_bundle: "Cloud Bundle",
};

function renderWorkbookImportStep1(container, customerId, rt) {
  container.innerHTML = `
    <div class="toolbar mt-0 mb-3">
      <a href="#" id="wb-import-back">← Zurück zur Liste</a>
    </div>
    <h2>Excel-Mappe importieren</h2>
    <p class="muted">Liest alle Blätter der Datei auf einmal: Geräte, Benutzer, Provider, Zugangsdaten, Lizenzen
      und die Netzwerkangaben oben im Geräteblatt (Gateway, DNS, Domäne …). Leere Vorlagezeilen werden
      übersprungen. Die Datei wird nur auf diesem Server gelesen, nichts geht an externe Dienste.
      Gespeichert wird erst nach deiner Bestätigung in der Vorschau.</p>
    ${xlsxDropZoneHtml("wb-import-file")}
    <div class="form-error field-error" id="wb-import-error" role="alert"></div>
  `;
  document.getElementById("wb-import-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });
  wireXlsxDropZone(container);
  document.getElementById("wb-import-file").addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    const errEl = document.getElementById("wb-import-error");
    errEl.textContent = "Wird gelesen …";
    try {
      const data = await uploadExcelFile(`/api/customers/${customerId}/bulk-import-all/preview`, file);
      await renderWorkbookImportStep2(container, customerId, rt, data);
    } catch (err) {
      stackDialog.fieldError(errorScope(errEl), err.message);
      ev.target.value = "";
    }
  });
}

function workbookCellHtml(sectionKey, i, f, value) {
  if (f.type === "select") return excelSelectCellHtml(f, value).replace('class="excel-cell"', `class="excel-cell" name="${f.name}"`);
  if (f.sensitive) return passwordInputHtml(`wb-${sectionKey}-${i}-${f.name}`, f.name, value || "");
  return `<input type="text" class="excel-cell" name="${f.name}" aria-label="${escapeHtml(f.label)}" value="${escapeHtml(value || "")}">`;
}

async function renderWorkbookImportStep2(container, customerId, rt, data) {
  const sections = data.sections
    .map((s) => {
      const def = WORKBOOK_SECTIONS.find((d) => d.key === s.key);
      const srt = def && RECORD_TYPES.find((r) => r.key === def.rtKey);
      if (!srt) return null;
      // Nur Spalten, die die Datei wirklich hat — dazu Auswahlfelder mit Standardwert.
      const fields = srt.fields.filter(
        (f) => !(def.fixed || []).includes(f.name) && !f.hidden && (s.matchedFields.includes(f.name) || f.type === "select")
      );
      return { ...s, def, rt: srt, fields };
    })
    .filter(Boolean);
  const overviewKeys = Object.keys(data.overview || {}).filter((k) => WORKBOOK_OVERVIEW_LABELS[k]);
  let locations = [];
  let current = {};
  if (overviewKeys.length) {
    locations = (await api(`/api/customers/${customerId}/locations`)).locations || [];
    if (locations.length) current = (await api(`/api/locations/${locations[0].id}/network-overview`)).overview || {};
  }
  const total = sections.reduce((n, s) => n + s.rows.length, 0);
  const isEmpty = (k) => (k === "domaenen_admin_passwort" ? !current.has_secret : !String(current[k] || "").trim());

  container.innerHTML = `
    <div class="toolbar mt-0 mb-3">
      <a href="#" id="wb-import-back">← Zurück zur Liste</a>
      <span class="spacer"></span>
      <div class="cluster">
        <button type="button" class="btn btn-ghost" id="wb-import-cancel">Abbrechen</button>
        <button type="button" class="btn btn-primary" id="wb-import-commit">Ausgewählte übernehmen</button>
      </div>
    </div>
    <h2>Vorschau: ${total} ${total === 1 ? "Eintrag" : "Einträge"}${overviewKeys.length ? ` und ${overviewKeys.length} Netzwerkangabe(n)` : ""}</h2>
    <p class="muted">Alle Felder sind editierbar. Was nicht übernommen werden soll, einfach abhaken.</p>
    ${
      data.skippedSheets && data.skippedSheets.length
        ? `<p class="muted">Ohne Einträge: ${data.skippedSheets.map((s) => `„${escapeHtml(s.sheet)}“ (${escapeHtml(s.reason)})`).join(", ")}.</p>`
        : ""
    }
    ${
      overviewKeys.length
        ? `<section class="wb-section mt-4" id="wb-overview">
      <h3>Netzwerkangaben</h3>
      ${`${
              locations.length === 0
                ? `<p class="muted">Der Kunde hat noch keinen Standort — die Angaben kommen an einen neuen Standort „Hauptstandort“ (wie bei den übrigen Importen).</p>`
                : locations.length > 1
                ? `<div class="field"><label for="wb-location">Standort</label><select id="wb-location">${locations
                    .map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`)
                    .join("")}</select></div>`
                : `<p class="muted">Standort: <strong>${escapeHtml(locations[0].name)}</strong></p>`
            }
      <p class="muted">Vorhandene Werte werden nur überschrieben, wenn du den Haken setzt.</p>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th><span class="sr-only">Übernehmen</span></th><th>Feld</th><th>Aus der Datei</th><th>Bisher</th></tr></thead>
        <tbody>${overviewKeys
          .map(
            (k) => `<tr data-key="${k}">
          <td><label class="check"><input type="checkbox" class="wb-ov-check"${isEmpty(k) ? " checked" : ""}> <span class="sr-only">${escapeHtml(WORKBOOK_OVERVIEW_LABELS[k])} übernehmen</span></label></td>
          <td>${escapeHtml(WORKBOOK_OVERVIEW_LABELS[k])}</td>
          <td>${k === "domaenen_admin_passwort" ? passwordInputHtml(`wb-ov-${k}`, k, data.overview[k]) : `<input type="text" class="wb-ov-value" name="${k}" aria-label="${escapeHtml(WORKBOOK_OVERVIEW_LABELS[k])}" value="${escapeHtml(data.overview[k])}">`}</td>
          <td class="wb-ov-current">${k === "domaenen_admin_passwort" ? (current.has_secret ? "gesetzt" : "—") : escapeHtml(current[k] || "—")}</td>
        </tr>`
          )
          .join("")}</tbody>
      </table></div>`}
    </section>`
        : ""
    }
    ${sections
      .map(
        (s) => `<section class="wb-section mt-4" data-key="${s.key}">
      <h3>${escapeHtml(s.def.label)} <span class="muted">· ${s.rows.length} aus Blatt „${escapeHtml(s.sheet)}“</span></h3>
      <p class="muted">${s.skipped ? `${s.skipped} Vorlagezeile(n) ohne echten Eintrag übersprungen. ` : ""}${
        s.unmatchedColumns.length ? `Nicht zugeordnete Spalten (ignoriert): ${s.unmatchedColumns.map(escapeHtml).join(", ")}.` : ""
      }</p>
      ${
        s.fieldErrors && s.fieldErrors.length
          ? `<p class="callout callout-warn" role="status">! ${s.fieldErrors.length} Wert(e) passen nicht zur Auswahlliste — bitte in der Tabelle korrigieren.</p>`
          : ""
      }
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th><span class="sr-only">Übernehmen</span></th><th>Zeile</th>${s.fields.map((f) => `<th>${escapeHtml(f.label)}</th>`).join("")}</tr></thead>
        <tbody>${s.rows
          .map(
            (row, i) => `<tr>
          <td><label class="check"><input type="checkbox" class="wb-row-check" checked> <span class="sr-only">Zeile übernehmen</span></label></td>
          <td class="muted">${s.rowNumbers ? s.rowNumbers[i] : i + 1}</td>
          ${s.fields.map((f) => `<td>${workbookCellHtml(s.key, i, f, row[f.name])}</td>`).join("")}
        </tr>`
          )
          .join("")}</tbody>
      </table></div>
    </section>`
      )
      .join("")}
    ${total === 0 && !overviewKeys.length ? `<p class="muted">In der Datei steht nichts, was sich übernehmen ließe.</p>` : ""}
    <div class="form-error field-error" id="wb-import-error" role="alert"></div>
  `;
  wirePasswordInputs(container);
  // Anderer Standort: „Bisher" und die Vorauswahl der Haken folgen dessen Netzwerkangaben.
  document.getElementById("wb-location")?.addEventListener("change", async (ev) => {
    current = (await api(`/api/locations/${ev.target.value}/network-overview`)).overview || {};
    container.querySelectorAll("#wb-overview tbody tr").forEach((tr) => {
      const k = tr.dataset.key;
      tr.querySelector(".wb-ov-check").checked = isEmpty(k);
      tr.querySelector(".wb-ov-current").textContent = k === "domaenen_admin_passwort" ? (current.has_secret ? "gesetzt" : "—") : current[k] || "—";
    });
  });
  const back = () => renderRecordListSection(container, customerId, rt);
  document.getElementById("wb-import-back").addEventListener("click", (ev) => { ev.preventDefault(); back(); });
  document.getElementById("wb-import-cancel").addEventListener("click", back);

  const commitBtn = document.getElementById("wb-import-commit");
  commitBtn.addEventListener("click", async () => {
    const errEl = document.getElementById("wb-import-error");
    const payload = [];
    container.querySelectorAll(".wb-section[data-key]").forEach((sec) => {
      const rows = [];
      sec.querySelectorAll("tbody tr").forEach((tr) => {
        if (!tr.querySelector(".wb-row-check").checked) return;
        const obj = {};
        tr.querySelectorAll("input[name], select[name]").forEach((el) => (obj[el.name] = el.value));
        rows.push(obj);
      });
      if (rows.length) payload.push({ key: sec.dataset.key, rows });
    });
    const overview = {};
    container.querySelectorAll("#wb-overview tbody tr").forEach((tr) => {
      if (!tr.querySelector(".wb-ov-check").checked) return;
      const el = tr.querySelector("input[name]");
      if (el && el.value.trim()) overview[el.name] = el.value.trim();
    });
    const locSel = document.getElementById("wb-location");
    let locationId = locSel ? locSel.value : locations[0] && locations[0].id;
    const withOverview = Object.keys(overview).length > 0;
    if (!payload.length && !withOverview) {
      stackDialog.fieldError(errorScope(errEl), "Nichts ausgewählt.");
      return;
    }
    commitBtn.disabled = true;
    stackDialog.clearFieldError(errorScope(errEl));
    try {
      let items = {};
      if (payload.length) {
        items = (await api(`/api/customers/${customerId}/bulk-import-all/commit`, { method: "POST", body: JSON.stringify({ sections: payload }) })).items;
      }
      let overviewNote = "";
      if (withOverview) {
        try {
          if (!locationId) {
            locationId = (await api(`/api/customers/${customerId}/locations`, { method: "POST", body: JSON.stringify({ name: "Hauptstandort" }) })).location.id;
          }
          await api(`/api/locations/${locationId}/network-overview`, { method: "PUT", body: JSON.stringify(overview) });
          overviewNote = `${Object.keys(overview).length} Netzwerkangabe(n) übernommen`;
        } catch (err) {
          // Die Einträge sind schon gespeichert — nur die Netzwerkangaben fehlen.
          overviewNote = `Netzwerkangaben nicht übernommen: ${err.message}`;
        }
      }
      renderImportSummaryScreen(container, customerId, rt, {
        title: `Import-Ergebnis: Excel-Mappe${overviewNote ? ` (${overviewNote})` : ""}`,
        sections: sections
          .filter((s) => items[s.key] && items[s.key].length)
          .map((s) => ({ heading: s.def.label, rows: items[s.key], columns: recordTypeColumns(s.rt) })),
      });
    } catch (err) {
      stackDialog.fieldError(errorScope(errEl), err.message);
      commitBtn.disabled = false;
    }
  });
}

function fieldLabel(rt, fieldName) {
  const f = rt.fields.find((x) => x.name === fieldName);
  return f ? f.label : fieldName;
}

// --- Netzwerk-Scan-Import (Advanced IP Scanner) for the "Geräte" record type ---
// Status text is shown as-is (whatever the scanner printed, e.g. "On"/"Keine Reaktion") — this
// only controls the muted-vs-normal styling so a "no response" row stands out visually without
// being hidden or excluded; the admin still decides per row via the checkbox.
const ALIVE_STATUS_VALUES = new Set(["on", "alive", "up", "1", "true", "ja", "ein", "online"]);

async function renderScanImportStep1(container, customerId, rt) {
  const { locations } = await api(`/api/customers/${customerId}/locations`);
  container.innerHTML = `
    <div class="toolbar mt-0 mb-3">
      <a href="#" id="scan-import-back">← Zurück zur Liste</a>
    </div>
    <h2 class="mt-0">Import / Re-Scan aus Netzwerk-Scan</h2>
    <p class="muted">
      In Advanced IP Scanner: <strong>Datei → Speichern unter...</strong>, als CSV, XML oder HTML exportieren
      und hier hochladen. Neue Geräte werden vorgeschlagen (Gerätetyp anhand des MAC-Herstellers,
      bei Bedarf per Online-Abfrage ergänzt), und bei bereits dokumentierten Geräten wird angezeigt,
      falls sich IP-Adresse oder Name seit der letzten Dokumentation geändert haben. Auf der
      nächsten Seite kann noch alles angepasst werden, bevor etwas gespeichert wird.
    </p>
    ${
      locations.length > 1
        ? `<div class="field is-narrow">
             <label for="scan-location">Standort <span class="muted">(für DHCP-Filter)</span></label>
             <select id="scan-location">${locations.map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join("")}</select>
           </div>`
        : ""
    }
    <div class="toolbar">
      <input type="file" id="scan-file-input" accept=".csv,.xml,.txt,.html,.htm" hidden>
      <button type="button" class="btn btn-primary" id="scan-choose-btn">Datei auswählen</button>
      <span id="scan-filename" class="muted"></span>
    </div>
    <div class="form-error field-error" id="scan-error"></div>
  `;
  document.getElementById("scan-import-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });
  const fileInput = document.getElementById("scan-file-input");
  document.getElementById("scan-choose-btn").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    if (!file) return;
    document.getElementById("scan-filename").textContent = `${file.name} — ${stackText.LOADING}`;
    stackDialog.clearFieldError(errorScope(document.getElementById("scan-error")));
    const fd = new FormData();
    fd.append("file", file);
    const locationSelect = document.getElementById("scan-location");
    if (locationSelect) fd.append("location_id", locationSelect.value);
    try {
      const res = await fetchRaw(`/api/customers/${customerId}/general-devices/import-preview`, { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.needsLocation) throw new Error("Bitte zuerst einen Standort auswählen.");
      if (!res.ok) throw friendlyFetchError.httpError(res, data);
      const total = (data.newRows || []).length + (data.changedRows || []).length + (data.unchangedCount || 0);
      if (total === 0) {
        document.getElementById("scan-filename").textContent = file.name;
        stackDialog.fieldError(errorScope(document.getElementById("scan-error")), "Keine Geräte in der Datei gefunden.");
        return;
      }
      renderScanImportStep2(container, customerId, rt, data.newRows || [], data.changedRows || [], data.unchangedCount || 0);
    } catch (err) {
      document.getElementById("scan-filename").textContent = file.name;
      stackDialog.fieldError(errorScope(document.getElementById("scan-error")), err.message);
    }
  });
}

function renderScanImportStep2(container, customerId, rt, newRows, changedRows, unchangedCount) {
  const summaryParts = [];
  if (newRows.length) summaryParts.push(`${newRows.length} neu`);
  if (changedRows.length) summaryParts.push(`${changedRows.length} geändert`);
  if (unchangedCount) summaryParts.push(`${unchangedCount} unverändert`);

  container.innerHTML = `
    <div class="toolbar mt-0 mb-3">
      <div>
        <h2 class="m-0">Import-Vorschau (${summaryParts.join(", ")})</h2>
        <p class="muted">Gerätetyp ist ein Vorschlag anhand des MAC-Herstellers — bitte prüfen.</p>
      </div>
      <span class="spacer"></span>
      <div class="cluster">
        <button type="button" class="btn btn-ghost" id="scan-import-cancel">Abbrechen</button>
        <button type="button" class="btn btn-primary" id="scan-import-commit">Ausgewählte übernehmen</button>
      </div>
    </div>
    ${
      newRows.length === 0
        ? ""
        : `<h2>Neue Geräte</h2>
    <div class="table-wrap"><table class="data-table" id="scan-new-table">
      <thead><tr>
        <th></th><th>IP</th><th>MAC</th><th>Status</th><th>Hersteller</th><th>Name</th><th>Gerätetyp</th><th>Standort</th><th>Passwort</th>
      </tr></thead>
      <tbody>
        ${newRows
          .map(
            (r, i) => `
          <tr data-idx="${i}">
            <td><input type="checkbox" class="scan-include" checked></td>
            <td class="mono">${escapeHtml(r.ip)}</td>
            <td class="mono">${escapeHtml(r.mac)}</td>
            <td class="${ALIVE_STATUS_VALUES.has(r.status.toLowerCase()) ? "" : "muted"}">${escapeHtml(r.status)}</td>
            <td>${escapeHtml(r.manufacturer)}</td>
            <td><input type="text" class="scan-name" value="${escapeHtml(r.name)}"></td>
            <td><input type="text" class="scan-type" value="${escapeHtml(r.suggestedType)}"></td>
            <td><input type="text" class="scan-standort" value=""></td>
            <td>${passwordInputHtml(`scan-new-pw-${i}`, `scan-new-pw-${i}`, "")}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table></div>`
    }
    ${
      changedRows.length === 0
        ? ""
        : `<h2>Geänderte Geräte (Re-Scan)</h2>
    <div class="table-wrap"><table class="data-table" id="scan-changed-table">
      <thead><tr>
        <th></th><th>MAC</th><th>Hersteller</th><th>Name</th><th>IP</th>
      </tr></thead>
      <tbody>
        ${changedRows
          .map(
            (r, i) => `
          <tr data-idx="${i}" data-existing-id="${r.existingId}">
            <td><input type="checkbox" class="scan-include" checked></td>
            <td class="mono">${escapeHtml(r.mac)}</td>
            <td>${escapeHtml(r.manufacturer)}</td>
            <td>${diffCellHtml(r.changes.name, r.name)}</td>
            <td class="mono">${diffCellHtml(r.changes.ip, r.ip)}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table></div>`
    }
    <div class="form-error field-error" id="scan-import-error"></div>
  `;
  wirePasswordInputs(container);
  document
    .getElementById("scan-import-cancel")
    .addEventListener("click", () => renderRecordListSection(container, customerId, rt));
  document.getElementById("scan-import-commit").addEventListener("click", async () => {
    const creates = [];
    const newTable = document.getElementById("scan-new-table");
    if (newTable) {
      newTable.querySelectorAll("tbody tr").forEach((tr) => {
        if (!tr.querySelector(".scan-include").checked) return;
        const idx = Number(tr.dataset.idx);
        const r = newRows[idx];
        creates.push({
          ip_adresse: r.ip,
          mac_adresse: r.mac,
          name: tr.querySelector(".scan-name").value,
          geraetetyp: tr.querySelector(".scan-type").value,
          standort: tr.querySelector(".scan-standort").value,
          username: "",
          passwort: document.getElementById(`scan-new-pw-${idx}`).value,
          os: "",
          bemerkungen: r.manufacturer
            ? `Importiert via Netzwerk-Scan — Hersteller: ${r.manufacturer}`
            : "Importiert via Netzwerk-Scan",
        });
      });
    }
    const updates = [];
    const changedTable = document.getElementById("scan-changed-table");
    if (changedTable) {
      changedTable.querySelectorAll("tbody tr").forEach((tr) => {
        if (!tr.querySelector(".scan-include").checked) return;
        const idx = Number(tr.dataset.idx);
        const r = changedRows[idx];
        updates.push({ id: Number(tr.dataset.existingId), ip_adresse: r.ip, name: r.name });
      });
    }
    if (creates.length === 0 && updates.length === 0) {
      stackDialog.fieldError(errorScope(document.getElementById("scan-import-error")), "Nichts ausgewählt.");
      return;
    }
    try {
      await api(`/api/customers/${customerId}/general-devices/import-commit`, {
        method: "POST",
        body: JSON.stringify({ creates, updates }),
      });
      const summaryRows = [
        ...creates.map((r) => ({ ...r, _aktion: "Neu" })),
        ...updates.map((r) => ({ ...r, _aktion: "Aktualisiert" })),
      ];
      renderImportSummaryScreen(container, customerId, rt, {
        title: "Import-Ergebnis: Netzwerk-Scan",
        sections: [
          {
            heading: "Geräte",
            rows: summaryRows,
            columns: [
              { label: "Aktion", value: (r) => r._aktion },
              { label: "Name", value: (r) => r.name },
              { label: "IP-Adresse", value: (r) => r.ip_adresse },
              { label: "MAC-Adresse", value: (r) => r.mac_adresse },
              { label: "Gerätetyp", value: (r) => r.geraetetyp },
              { label: "Standort", value: (r) => r.standort },
            ],
          },
        ],
      });
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("scan-import-error")), err.message);
    }
  });
}

// change: {old, new} | undefined. Shows a strike-through old value → the new one when something
// changed, otherwise just the plain current value.
function diffCellHtml(change, currentValue) {
  if (!change) return escapeHtml(currentValue || "");
  return `<span class="diff-old">${escapeHtml(change.old || "–")}</span> → <span class="diff-new">${escapeHtml(
    change.new
  )}</span>`;
}

// --- Kombinierter Geräte-Import: Windows-Export + Netzwerk-Scan (Advanced IP Scanner) + RMM-Export ---
// One upload step accepting up to three optional files, merged server-side into one deduplicated
// device list (server.js's mergeDeviceSources) instead of three separate imports the admin would
// otherwise have to reconcile by hand. Server/Netzwerk-Übersicht/Benutzer only appear when a
// Windows-Export was included (only that source can provide them); the device list itself can come
// from any combination of the three, and merges across sources when the same physical device shows
// up in more than one (matched by MAC, else by name). An RMM export's "Letzte Anmeldung" auto-links
// the matching user to that device on commit — more reliable than guessing from name similarity.
async function renderCombinedImportStep1(container, customerId, rt, preselectLocationId) {
  const { locations } = await api(`/api/customers/${customerId}/locations`);
  container.innerHTML = `
    <div class="toolbar mt-0 mb-3">
      <a href="#" id="ci-back">← Zurück zur Liste</a>
    </div>
    <h2 class="mt-0">Geräte-Import</h2>
    <p class="muted">
      Bis zu drei Quellen gleichzeitig hochladen — werden zu einer gemeinsamen Übersicht
      zusammengeführt (Duplikate über MAC-Adresse/Name erkannt), bevor irgendetwas gespeichert wird.
      Mindestens eine Datei wählen.
    </p>
    ${
      locations.length > 1
        ? `<div class="field is-narrow">
             <label for="ci-location">Standort <span class="muted">(für DHCP-Filter &amp; Netzwerk-Übersicht)</span></label>
             <select id="ci-location">${locations
               .map(
                 (l) =>
                   `<option value="${l.id}" ${String(l.id) === String(preselectLocationId) ? "selected" : ""}>${escapeHtml(l.name)}</option>`
               )
               .join("")}</select>
           </div>`
        : ""
    }
    <div class="field-grid">
      <div class="field">
        <label>Windows-Server-Export</label>
        <p class="mt-0 mb-2 mx-0 text-sm muted">Server, Netzwerk-Daten, Benutzer, ggf. Domänen-PCs (PowerShell-Skript).</p>
        <div class="cluster">
          <a class="btn btn-ghost" href="/export-windows-server.ps1" download>Skript herunterladen</a>
          <input type="file" id="ci-windows-input" accept=".json" hidden>
          <button type="button" class="btn btn-ghost" id="ci-windows-choose">Datei wählen</button>
          <span id="ci-windows-name" class="muted"></span>
        </div>
      </div>
      <div class="field">
        <label>Netzwerk-Scan (Advanced IP Scanner)</label>
        <p class="mt-0 mb-2 mx-0 text-sm muted">Findet auch Geräte ohne Windows/Domäne (Drucker, NAS, PCs in Arbeitsgruppen ...).</p>
        <div class="cluster">
          <input type="file" id="ci-scan-input" accept=".csv,.xml,.html,.htm,.txt" hidden>
          <button type="button" class="btn btn-ghost" id="ci-scan-choose">Datei wählen</button>
          <span id="ci-scan-name" class="muted"></span>
        </div>
      </div>
      <div class="field">
        <label>RMM-Export</label>
        <p class="mt-0 mb-2 mx-0 text-sm muted">Nicht jeder Kunde hat unser RMM-Tool — falls ja, liefert es die reichhaltigsten Daten (Seriennummer, Garantie, letzter Benutzer).</p>
        <div class="cluster">
          <input type="file" id="ci-rmm-input" accept=".csv" hidden>
          <button type="button" class="btn btn-ghost" id="ci-rmm-choose">Datei wählen</button>
          <span id="ci-rmm-name" class="muted"></span>
        </div>
      </div>
    </div>
    <div class="mt-5">
      <button type="button" class="btn btn-primary" id="ci-continue" disabled>Weiter</button>
    </div>
    <div class="form-error field-error" id="ci-error"></div>
  `;
  document.getElementById("ci-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });

  const files = { windows: null, scan: null, rmm: null };
  const continueBtn = document.getElementById("ci-continue");
  function wireFilePicker(key, inputId, chooseId, nameId) {
    const input = document.getElementById(inputId);
    document.getElementById(chooseId).addEventListener("click", () => input.click());
    input.addEventListener("change", () => {
      files[key] = input.files[0] || null;
      document.getElementById(nameId).textContent = files[key] ? files[key].name : "";
      continueBtn.disabled = !files.windows && !files.scan && !files.rmm;
    });
  }
  wireFilePicker("windows", "ci-windows-input", "ci-windows-choose", "ci-windows-name");
  wireFilePicker("scan", "ci-scan-input", "ci-scan-choose", "ci-scan-name");
  wireFilePicker("rmm", "ci-rmm-input", "ci-rmm-choose", "ci-rmm-name");

  continueBtn.addEventListener("click", async () => {
    continueBtn.disabled = true;
    continueBtn.textContent = stackText.LOADING;
    stackDialog.clearFieldError(errorScope(document.getElementById("ci-error")));
    const fd = new FormData();
    if (files.windows) fd.append("windowsFile", files.windows);
    if (files.scan) fd.append("scanFile", files.scan);
    if (files.rmm) fd.append("rmmFile", files.rmm);
    const locationSelect = document.getElementById("ci-location");
    if (locationSelect) fd.append("location_id", locationSelect.value);
    try {
      const res = await fetchRaw(`/api/customers/${customerId}/combined-import/preview`, { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.needsLocation) throw new Error("Bitte zuerst einen Standort auswählen.");
      if (!res.ok) throw friendlyFetchError.httpError(res, data);
      renderCombinedImportStep2(container, customerId, rt, data);
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("ci-error")), err.message);
      continueBtn.disabled = false;
      continueBtn.textContent = "Weiter";
    }
  });
}

const CI_NETWORK_FIELDS = [
  { key: "domaene", label: "Domäne" },
  { key: "dns", label: "DNS" },
  { key: "gateway", label: "Gateway" },
  { key: "ip_adressbereich", label: "IP-Adressbereich" },
  { key: "dhcp_bereich", label: "DHCP-Bereich" },
  { key: "oeffentliche_ip", label: "Öffentliche IP" },
  { key: "domaenen_admin", label: "Domänen-Admin" },
];

// Warum ein Gerät aus dem Import einem vorhandenen zugeordnet wurde — in der Sprache, in der man es
// auch beurteilen kann: die MAC ist so nah an einem Beweis wie es hier wird, der Name ist verlässlich,
// die IP allein ist nur ein Verdacht (DHCP vergibt Adressen neu).
const MATCH_REASON_LABELS = {
  mac: "gleiche MAC-Adresse",
  name: "gleicher Name",
  ip: "nur gleiche IP — bitte prüfen",
};

function renderCombinedImportStep2(container, customerId, rt, data) {
  const { server, serverExisting, network, users, devices, locationId, duplicateGroups, locations } = data;
  const hasNetworkData = network && CI_NETWORK_FIELDS.some((f) => network[f.key]);
  const locationName = (id) => locations?.find((l) => String(l.id) === String(id))?.name || "";
  const matchedCount = devices.filter((d) => d.match && d.defaultMode === "update").length;
  const conflictCount = devices.reduce((n, d) => n + (d.defaultMode === "update" ? d.conflicts.length : 0), 0);
  const skippedCount = devices.filter((d) => d.skipReason).length;
  container.innerHTML = `
    <div class="toolbar mt-0 mb-3">
      <div>
        <h2 class="m-0">Import-Vorschau</h2>
        <p class="muted">${devices.length} Gerät(e)${users.length ? `, ${users.length} Benutzer` : ""} gefunden.</p>
      </div>
      <span class="spacer"></span>
      <div class="cluster">
        <button type="button" class="btn btn-ghost" id="ci-cancel">Abbrechen</button>
        <button type="button" class="btn btn-primary" id="ci-commit">Übernehmen</button>
      </div>
    </div>
    ${
      !server
        ? ""
        : `<h2>Server</h2>
    ${
      serverExisting
        ? `<p class="muted">Bereits dokumentiert als „${escapeHtml(
            serverExisting.name
          )}" — Benutzer werden damit verknüpft, es wird kein neues Gerät angelegt.</p>
           <input type="hidden" id="ci-server-existing-id" value="${serverExisting.id}">`
        : `<div class="table-wrap"><table class="data-table">
      <thead><tr><th></th><th>Name</th><th>IP-Adresse</th><th>Betriebssystem</th><th>Bemerkungen</th></tr></thead>
      <tbody><tr>
        <td><input type="checkbox" id="ci-server-include" checked></td>
        <td><input type="text" id="ci-server-name" value="${escapeHtml(server.name)}"></td>
        <td><input type="text" id="ci-server-ip" value="${escapeHtml(server.ip_adresse)}"></td>
        <td><input type="text" id="ci-server-os" value="${escapeHtml(server.os)}"></td>
        <td><input type="text" id="ci-server-bemerkungen" value="${escapeHtml(server.bemerkungen)}"></td>
      </tr></tbody>
    </table></div>`
    }
    <h2>Netzwerk-Übersicht</h2>
    <label class="check">
      <input type="checkbox" id="ci-network-include" ${hasNetworkData ? "checked" : ""}>
      Erkannte Werte in die Netzwerk-Übersicht des Kunden übernehmen (überschreibt nur leere Felder, nie bereits vorhandene Angaben)
    </label>
    <div class="table-wrap"><table class="data-table">
      <thead><tr>${CI_NETWORK_FIELDS.map((f) => `<th>${escapeHtml(f.label)}</th>`).join("")}</tr></thead>
      <tbody><tr>
        ${CI_NETWORK_FIELDS.map(
          (f) => `<td><input type="text" class="ci-network-field" data-key="${f.key}" value="${escapeHtml((network && network[f.key]) || "")}"></td>`
        ).join("")}
      </tr></tbody>
    </table></div>
    <h2>Benutzer</h2>
    ${
      users.length === 0
        ? `<p class="muted">Keine Benutzer in der Datei gefunden.</p>`
        : `<div class="table-wrap"><table class="data-table" id="ci-users-table">
      <thead><tr><th></th><th>Benutzer</th><th>E-Mail</th><th>Passwort</th><th>Sonstiges</th></tr></thead>
      <tbody>
        ${users
          .map(
            (u, i) => `
          <tr data-idx="${i}">
            <td><input type="checkbox" class="ci-user-include" ${!u.alreadyExists && u.includeDefault !== false ? "checked" : ""}></td>
            <td>
              <input type="text" class="ci-user-name" value="${escapeHtml(u.benutzer)}">
              ${u.alreadyExists ? `<div class="hint">bereits vorhanden</div>` : ""}
              ${
                // Karteileichen kommen abgewählt, aber mit Begründung — ein AD ohne je gelöschte
                // Konten ist der Normalfall, und 40 tote Benutzer in der Doku helfen niemandem.
                u.disabled ? `<div class="hint">im AD deaktiviert</div>` : ""
              }
              ${
                typeof u.inactiveDays === "number" && u.inactiveDays > 365
                  ? `<div class="hint">seit ${u.inactiveDays} Tagen nicht angemeldet</div>`
                  : ""
              }
            </td>
            <td><input type="text" class="ci-user-email" value="${escapeHtml(u.email)}"></td>
            <td>${passwordInputHtml(`ci-user-pw-${i}`, `ci-user-pw-${i}`, "")}</td>
            <td><input type="text" class="ci-user-sonstiges" value="${escapeHtml(u.sonstiges)}"></td>
          </tr>`
          )
          .join("")}
      </tbody>
    </table></div>`
    }`
    }
    ${
      !duplicateGroups || duplicateGroups.length === 0
        ? ""
        : `<h2>Doppel-Einträge im Bestand (${duplicateGroups.length})</h2>
    <p class="muted">Diese Geräte stehen schon vor diesem Import mehrfach in der Doku. Zusammenführen behält den ältesten Eintrag (mit seinen Tags, Verknüpfungen und Benutzern) und übernimmt aus den anderen alles, was dort ausgefüllt ist.</p>
    <div id="ci-duplicates">
      ${duplicateGroups
        .map(
          (g, gi) => `
        <div class="dup-group" data-idx="${gi}">
          <label class="dup-merge-toggle">
            <input type="checkbox" class="ci-dup-include"> Zusammenführen <span class="muted">(${MATCH_REASON_LABELS[g.reason] || g.reason})</span>
          </label>
          <table class="data-table">
            <thead><tr><th>Behalten</th><th>Name</th><th>IP-Adresse</th><th>MAC</th><th>Typ</th><th>Betriebssystem</th></tr></thead>
            <tbody>
              ${g.rows
                .map(
                  (r) => `
                <tr>
                  <td><input type="radio" name="ci-dup-keep-${gi}" value="${r.id}" ${r.id === g.keepId ? "checked" : ""}></td>
                  <td>${escapeHtml(r.name || "")}</td>
                  <td class="mono">${escapeHtml(r.ip_adresse || "")}</td>
                  <td class="mono">${escapeHtml(r.mac_adresse || "")}</td>
                  <td>${escapeHtml(r.geraetetyp || "")}</td>
                  <td>${escapeHtml(r.os || "")}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>`
        )
        .join("")}
    </div>`
    }
    <h2>Geräte</h2>
    ${
      matchedCount === 0
        ? ""
        : `<p class="muted">${matchedCount} davon sind schon dokumentiert und werden ergänzt statt neu angelegt${
            conflictCount > 0 ? ` — ${conflictCount} Feld(er) widersprechen der bisherigen Doku und stehen unten zur Wahl` : ""
          }.</p>`
    }
    ${
      skippedCount === 0
        ? ""
        : `<p class="muted">${skippedCount} Gerät(e) mit DHCP-Adresse stehen nicht in der Rechnerliste des Skripts und sind auf „Ignorieren" vorausgewählt — sie stehen unten mit Begründung und können einzeln übernommen werden.</p>`
    }
    ${
      devices.length === 0
        ? `<p class="muted">Keine Geräte gefunden.</p>`
        : `<div class="table-wrap"><table class="data-table" id="ci-devices-table">
      <thead><tr><th>Aktion</th><th>Name</th><th>IP-Adresse</th><th>MAC</th><th>Typ</th><th>Betriebssystem</th><th>Quelle(n)</th><th>Letzter Benutzer</th></tr></thead>
      <tbody>
        ${devices
          .map((d, i) => {
            const isUpdate = d.defaultMode === "update";
            const changeCount = d.fills.length + d.appends.length + d.conflicts.length;
            return `
          <tr class="ci-device-row" data-idx="${i}">
            <td>
              <select class="ci-device-mode">
                ${
                  d.match
                    ? `<option value="update" ${isUpdate && d.includeDefault ? "selected" : ""}>Ergänzen</option>`
                    : ""
                }
                <option value="create" ${!isUpdate && d.includeDefault ? "selected" : ""}>Neu anlegen</option>
                <option value="skip" ${d.includeDefault ? "" : "selected"}>Ignorieren</option>
              </select>
            </td>
            <td>
              <input type="text" class="ci-device-name" value="${escapeHtml(d.name)}">
              ${
                d.match
                  ? `<div class="hint">↔ „${escapeHtml(d.match.name)}" · ${escapeHtml(
                      MATCH_REASON_LABELS[d.match.reason] || d.match.reason
                    )}</div>`
                  : ""
              }
              ${
                d.skipReason ? `<div class="hint">${escapeHtml(d.skipReason)}</div>` : ""
              }
              ${
                typeof d.inactiveDays === "number" && d.inactiveDays > 365
                  ? `<div class="hint">seit ${d.inactiveDays} Tagen nicht angemeldet</div>`
                  : ""
              }
              ${d.disabled ? `<div class="hint">im AD deaktiviert</div>` : ""}
              ${
                d.suggestedLocationId
                  ? `<div class="hint">Standort: ${escapeHtml(locationName(d.suggestedLocationId))}</div>`
                  : ""
              }
            </td>
            <td><input type="text" class="ci-device-ip mono" value="${escapeHtml(d.ip_adresse)}"></td>
            <td class="mono">${escapeHtml(d.mac_adresse)}</td>
            <td><input type="text" class="ci-device-typ" value="${escapeHtml(d.geraetetyp)}"></td>
            <td><input type="text" class="ci-device-os" value="${escapeHtml(d.os)}"></td>
            <td>${escapeHtml(d.sources.join(", "))}</td>
            <td>${
              d.lastLogonUser
                ? `<span title="Wird beim Übernehmen automatisch mit diesem Gerät verknüpft, falls der Benutzername passt">${escapeHtml(
                    d.lastLogonUser
                  )}</span>`
                : "—"
            }</td>
          </tr>
          ${
            !d.match || changeCount === 0
              ? ""
              : `<tr class="ci-detail-row" data-for="${i}">
            <td colspan="8">
              <div class="import-diff">
                ${
                  d.fills.length + d.appends.length === 0
                    ? ""
                    : `<div class="diff-fills"><strong>Wird ergänzt:</strong> ${[...d.fills, ...d.appends]
                        .map((f) => `${escapeHtml(f.label)} → ${escapeHtml(f.value)}`)
                        .join(" · ")}</div>`
                }
                ${d.conflicts
                  .map(
                    (c) => `
                  <div class="diff-conflict">
                    <span class="diff-label">${escapeHtml(c.label)}</span>
                    <label><input type="radio" name="ci-conf-${i}-${escapeHtml(c.field)}" value="old" ${
                      c.defaultNew ? "" : "checked"
                    }> bisher: <span class="mono">${escapeHtml(c.oldValue)}</span></label>
                    <label><input type="radio" name="ci-conf-${i}-${escapeHtml(c.field)}" value="new" ${
                      c.defaultNew ? "checked" : ""
                    }> neu: <span class="mono">${escapeHtml(c.newValue)}</span></label>
                    <span class="muted">${c.sources.length ? `laut ${escapeHtml(c.sources.join(", "))}` : ""}</span>
                  </div>`
                  )
                  .join("")}
              </div>
            </td>
          </tr>`
          }`;
          })
          .join("")}
      </tbody>
    </table></div>`
    }
    <div class="form-error field-error" id="ci-import-error"></div>
  `;
  wirePasswordInputs(container);
  document.getElementById("ci-cancel").addEventListener("click", () => renderRecordListSection(container, customerId, rt));
  document.getElementById("ci-commit").addEventListener("click", async () => {
    const existingIdEl = document.getElementById("ci-server-existing-id");
    const serverIncludeEl = document.getElementById("ci-server-include");
    const serverPayload = !server
      ? { include: false }
      : existingIdEl
      ? { include: true, existingId: existingIdEl.value }
      : {
          include: serverIncludeEl ? serverIncludeEl.checked : false,
          name: document.getElementById("ci-server-name").value,
          ip_adresse: document.getElementById("ci-server-ip").value,
          os: document.getElementById("ci-server-os").value,
          bemerkungen: document.getElementById("ci-server-bemerkungen").value,
          anschaffungsdatum: server.anschaffungsdatum || "",
          geraetetyp: "Server",
        };
    const networkIncludeEl = document.getElementById("ci-network-include");
    const networkPayload = { include: networkIncludeEl ? networkIncludeEl.checked : false };
    document.querySelectorAll(".ci-network-field").forEach((input) => {
      networkPayload[input.dataset.key] = input.value;
    });
    const usersPayload = [];
    document.querySelectorAll("#ci-users-table tbody tr").forEach((tr) => {
      if (!tr.querySelector(".ci-user-include").checked) return;
      const idx = Number(tr.dataset.idx);
      usersPayload.push({
        include: true,
        benutzer: tr.querySelector(".ci-user-name").value,
        email: tr.querySelector(".ci-user-email").value,
        passwort: document.getElementById(`ci-user-pw-${idx}`).value,
        sonstiges: tr.querySelector(".ci-user-sonstiges").value,
      });
    });
    // Zwei Wege pro Gerät: "Ergänzen" schickt nur die tatsächlich gewählten Felder an den
    // vorhandenen Eintrag, "Neu anlegen" das ganze Gerät wie bisher. Die Werte aus den Eingabefeldern
    // gelten für den Neu-Anlegen-Weg; beim Ergänzen zählt ausschließlich, was der Abgleich
    // vorgeschlagen und der Nutzer bestätigt hat.
    const devicesPayload = [];
    document.querySelectorAll("#ci-devices-table tbody tr.ci-device-row").forEach((tr) => {
      const mode = tr.querySelector(".ci-device-mode").value;
      if (mode === "skip") return;
      const idx = Number(tr.dataset.idx);
      const d = devices[idx];
      if (mode === "update" && d.match) {
        // Geschickt wird das Kandidaten-Gerät plus die Konflikt-Entscheidungen, nicht die fertigen
        // Feldwerte: der Server rechnet den Abgleich beim Speichern gegen den dann aktuellen
        // Datenstand neu (siehe applyImportUpdate — ein vorher zusammengeführter Doppel-Eintrag hat
        // die Zeile womöglich gerade erst verändert).
        const choices = {};
        d.conflicts.forEach((c) => {
          const chosen = document.querySelector(`input[name="ci-conf-${idx}-${c.field}"]:checked`);
          if (chosen) choices[c.field] = chosen.value;
        });
        devicesPayload.push({
          include: true,
          mode: "update",
          matchId: d.match.id,
          candidate: {
            name: d.name,
            ip_adresse: d.ip_adresse,
            mac_adresse: d.mac_adresse,
            os: d.os,
            geraetetyp: d.geraetetyp,
            standort: d.standort,
            bemerkungen: d.bemerkungen,
          },
          choices,
          name: d.name,
          isVm: !!d.isVm,
          sources: d.sources,
        });
        return;
      }
      devicesPayload.push({
        include: true,
        mode: "create",
        name: tr.querySelector(".ci-device-name").value,
        ip_adresse: tr.querySelector(".ci-device-ip").value,
        mac_adresse: d.mac_adresse || "",
        geraetetyp: tr.querySelector(".ci-device-typ").value,
        os: tr.querySelector(".ci-device-os").value,
        standort: d.standort || "",
        bemerkungen: d.bemerkungen || "",
        anschaffungsdatum: d.anschaffungsdatum || "",
        sources: d.sources,
        lastLogonUser: d.lastLogonUser || "",
        isVm: !!d.isVm,
        location_id: d.suggestedLocationId || null,
      });
    });
    const mergesPayload = [];
    document.querySelectorAll("#ci-duplicates .dup-group").forEach((groupEl) => {
      if (!groupEl.querySelector(".ci-dup-include").checked) return;
      const gi = Number(groupEl.dataset.idx);
      const group = duplicateGroups[gi];
      const keepId = Number(document.querySelector(`input[name="ci-dup-keep-${gi}"]:checked`).value);
      mergesPayload.push({ keepId, dropIds: group.rows.map((r) => r.id).filter((id) => id !== keepId) });
    });
    if (
      !serverPayload.include &&
      usersPayload.length === 0 &&
      devicesPayload.length === 0 &&
      mergesPayload.length === 0 &&
      !networkPayload.include
    ) {
      stackDialog.fieldError(errorScope(document.getElementById("ci-import-error")), "Nichts ausgewählt.");
      return;
    }
    try {
      const result = await api(`/api/customers/${customerId}/combined-import/commit`, {
        method: "POST",
        body: JSON.stringify({
          server: serverPayload,
          networkOverview: networkPayload,
          users: usersPayload,
          devices: devicesPayload,
          merges: mergesPayload,
          location_id: locationId,
        }),
      });
      const sections = [];
      const deviceColumns = recordTypeColumns(RECORD_TYPES.find((r) => r.key === "general-devices"));
      if (result.server) sections.push({ heading: "Server", rows: [result.server], columns: deviceColumns });
      if (result.users.length > 0) {
        sections.push({
          heading: "Benutzer",
          rows: result.users,
          columns: recordTypeColumns(RECORD_TYPES.find((r) => r.key === "users")),
        });
      }
      if (result.devices.length > 0) sections.push({ heading: "Neu angelegte Geräte", rows: result.devices, columns: deviceColumns });
      if (result.updatedDevices && result.updatedDevices.length > 0) {
        sections.push({ heading: "Ergänzte Geräte", rows: result.updatedDevices, columns: deviceColumns });
      }
      const extras = [
        result.autoLinkedCount > 0 ? `${result.autoLinkedCount} Benutzer automatisch verknüpft` : "",
        result.vmLinks > 0 ? `${result.vmLinks} VMs mit ihrem Host verknüpft` : "",
        result.merges && result.merges.length > 0 ? `${result.merges.length} Doppel-Einträge zusammengeführt` : "",
      ].filter(Boolean);
      // Eine Gruppe mit zwei RMM-Agenten o. ä. bleibt unzusammengeführt (device-merge.js) — gesagt,
      // nicht verschwiegen.
      if (Array.isArray(result.mergeErrors) && result.mergeErrors.length > 0) {
        stackDialog.warn(`${result.mergeErrors.length} Doppel-Eintrag-Gruppe(n) nicht zusammengeführt: ${result.mergeErrors[0].error}`);
      }
      renderImportSummaryScreen(container, customerId, rt, {
        title: `Import-Ergebnis: Geräte-Import${extras.length > 0 ? ` (${extras.join(", ")})` : ""}`,
        sections,
      });
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("ci-import-error")), err.message);
    }
  });
}

