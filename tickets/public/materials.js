// Materialien je Ticket (Vorbild Altsystem Docbee, Block „Materialien" mit „Hinzufügen" in der
// Ticketakte). Auswahl aus dem Artikelstamm (articles.js, kopiert Nummer, Name, Einheit, Preis);
// daneben Vorschläge aus den zuletzt benutzten Kombinationen (GET /api/materials/suggest). Wird VOR app.js
// geladen und definiert nur Funktionen; die Hilfsfunktionen aus app.js (api, escapeHtml,
// openDialog, field, …) werden erst beim Aufruf gebraucht, dann sind sie da (wie activities.js).
//
// Keine Inline-Skripte, keine Emojis; Beträge deutsch formatiert (1.234,50 €), Preis darf offen
// bleiben ("Preis offen" statt einer erfundenen 0).

/* eslint-disable no-unused-vars */

const MATERIAL_UNITS = ["Stk", "m", "h", "Pausch.", "kg", "l", "Pkg."];

// 1.234,50 € — leer bleibt leer (Preis offen wird vom Aufrufer selbst beschriftet).
function fmtEuroCents(cents) {
  if (cents == null) return "";
  return (cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}
// Menge ohne unnötige Nachkommastellen, höchstens drei (wie bei der Erfassung).
function fmtQty(q) {
  return Number(q).toLocaleString("de-DE", { maximumFractionDigits: 3 });
}
// „1.234,56", „1234,5", „12.5", „12" → Zahl oder null (kein gültiges Format).
function parseGermanNumber(input) {
  const s = String(input == null ? "" : input).trim();
  if (!s) return null;
  let norm = s.replace(/\s/g, "");
  // „1.234" ohne Komma ist deutsch geschrieben tausendzweihundertvierunddreißig, nicht 1,234.
  if (/,/.test(norm) || /^\d{1,3}(\.\d{3})+$/.test(norm)) norm = norm.replace(/\./g, "").replace(",", ".");
  const n = Number(norm);
  return Number.isFinite(n) ? n : null;
}
// Euro-Eingabe → Cent. Leer = { value: null } ("Preis offen"), ungültig/negativ = { error }.
function parseEuroToCents(input) {
  const s = String(input == null ? "" : input).trim();
  if (!s) return { value: null };
  const n = parseGermanNumber(s);
  if (n == null || n < 0) return { error: "Ungültiger Preis" };
  const cents = Math.round(n * 100);
  if (cents > 100000000) return { error: "Preis darf höchstens 1.000.000 € sein" };
  return { value: cents };
}

// Cent → Eingabetext für das Preisfeld („12,50"); offen bleibt leer.
function centsToEuroInput(cents) {
  return cents != null ? (cents / 100).toLocaleString("de-DE", { minimumFractionDigits: 2 }) : "";
}

function materialUnitOptionsHtml(selected) {
  return MATERIAL_UNITS.map((u) => `<option value="${u}" ${u === (selected || "Stk") ? "selected" : ""}>${u}</option>`).join("");
}

function mayEditMaterial(m) {
  if (m.billingRunId) return false; // festgeschrieben (Abrechnungslauf)
  return can("zeiten.fremde-bearbeiten") || m.createdBy === me.username;
}

// --- Tabelle in der Ticketakte ---------------------------------------------------------------
function materialsTableHtml(materials) {
  if (!materials.length) return `<p class="muted act-empty">Noch kein Material erfasst.</p>`;
  const rows = [...materials].sort((a, b) => (a.usedOn < b.usedOn ? 1 : a.usedOn > b.usedOn ? -1 : b.id - a.id));
  const total = materials.reduce((s, m) => s + (m.totalCents || 0), 0);
  const openCount = materials.filter((m) => m.unitPriceCents == null).length;
  return `<div class="table-wrap"><table class="data-table is-cards act-table" id="mat-table"><caption class="sr-only">Materialien</caption>
    <thead><tr><th scope="col" class="num">Menge</th><th scope="col">Einheit</th><th scope="col">Bezeichnung</th><th scope="col">Seriennr.</th><th scope="col" class="num">Einzelpreis</th><th scope="col" class="num">Summe</th><th scope="col" class="no-print"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${rows.map((m) => `<tr>
      <td data-label="Menge" class="num">${fmtQty(m.quantity)}</td>
      <td data-label="Einheit">${escapeHtml(m.unit)}</td>
      <td data-label="Bezeichnung" class="act-desc-cell"><span class="act-desc-text">${escapeHtml(m.name)}</span>${m.articleNo ? `<span class="act-meta">Art.-Nr. ${escapeHtml(m.articleNo)}</span>` : ""}${m.note ? `<span class="act-note">${escapeHtml(m.note)}</span>` : ""}</td>
      <td data-label="Seriennr.">${m.serialNo ? escapeHtml(m.serialNo) : '<span class="muted">—</span>'}</td>
      <td data-label="Einzelpreis" class="num">${m.unitPriceCents != null ? fmtEuroCents(m.unitPriceCents) : '<span class="muted">Preis offen</span>'}</td>
      <td data-label="Summe" class="num">${m.totalCents != null ? `<strong>${fmtEuroCents(m.totalCents)}</strong>` : '<span class="muted">—</span>'}${billedRunBadge(m)}</td>
      <td class="no-print act-actions">${mayEditMaterial(m) ? `<div class="more-menu">
        <button type="button" class="btn-icon" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="mm-${m.id}" aria-label="Aktionen für ${escapeHtml(m.name)}">${DOTS_ICON}</button>
        <div class="menu more-menu-list" id="mm-${m.id}" role="menu" hidden>
          <button type="button" class="menu-item" role="menuitem" data-mat-edit="${m.id}">Bearbeiten</button>
          <button type="button" class="menu-item is-danger" role="menuitem" data-mat-del="${m.id}">Löschen</button>
        </div>
      </div>` : ""}</td>
    </tr>`).join("")}</tbody>
  </table></div>
  <p class="mat-sum">Summe netto <strong>${fmtEuroCents(total)}</strong>${openCount ? ` <span class="muted">(${openCount}× Preis offen, nicht enthalten)</span>` : ""}</p>`;
}

function materialsCardHtml(t) {
  return `<section class="card" id="materials" data-fold="materials" aria-labelledby="h-mat">
    <div class="card-head"><h2 class="card-title" id="h-mat">Materialien <span class="muted">(${t.materials.length})</span></h2>
      <button type="button" class="btn btn-ghost btn-sm no-print" id="mat-add">${PLUS_ICON} Material hinzufügen</button>
    </div>
    ${materialsTableHtml(t.materials)}
    <p class="field-error form-error" id="mat-error" hidden></p>
  </section>`;
}

// Neues Material zum Ticket — gemeinsamer Einstieg für Karte, Detailleiste und Ticketmenü.
function openAddMaterialDialog(t, onSaved) {
  openMaterialDialog({
    ticketId: t.id, ticketLabel: `${t.label} · ${t.title}`,
    onSaved: () => { flash("Material hinzugefügt."); onSaved(); },
  });
}

function wireMaterialsCard(t, { onSaved }) {
  const btn = document.getElementById("mat-add");
  if (btn) btn.addEventListener("click", () => openAddMaterialDialog(t, onSaved));
}

// Zeilenmenü (Bearbeiten/Löschen), wie bei Tätigkeiten EIN Zuhörer am dauerhaften #view.
async function onMaterialRowAction(ev) {
  const edit = ev.target.closest("[data-mat-edit]");
  const del = ev.target.closest("[data-mat-del]");
  const t = currentDetailTicket;
  if ((!edit && !del) || !t || activeTicketId !== t.id) return;
  const entry = t.materials.find((m) => String(m.id) === (edit ? edit.dataset.matEdit : del.dataset.matDel));
  if (!entry) return;
  if (edit) {
    openMaterialDialog({
      ticketId: t.id, ticketLabel: `${t.label} · ${t.title}`, entry,
      onSaved: () => { flash("Material gespeichert."); render(); },
    });
    return;
  }
  const what = `${fmtQty(entry.quantity)} ${entry.unit} ${entry.name}`;
  if (!(await confirmDialog(`Material „${what}“ endgültig löschen? Das Löschen steht danach im Verlauf des Tickets.`))) return;
  try {
    await api(`/api/materials/${entry.id}`, { method: "DELETE" });
    flash("Material gelöscht.");
    render();
  } catch (err) {
    const el = document.getElementById("mat-error");
    if (el) stackDialog.fieldError(el.parentElement, err.message);
    else stackDialog.error(err.message);
  }
}

// --- Vorschläge -----------------------------------------------------------------------------
let materialSuggestCache = [];
async function loadMaterialSuggestions(q) {
  try {
    const data = await api(`/api/materials/suggest?q=${encodeURIComponent(q || "")}`);
    materialSuggestCache = data.suggestions || [];
  } catch {
    materialSuggestCache = [];
  }
  return materialSuggestCache;
}
function materialSuggestOptionsHtml() {
  return materialSuggestCache.map((s) => `<option value="${escapeHtml(s.name)}"></option>`).join("");
}

// --- Dialog (Anlegen/Bearbeiten) --------------------------------------------------------------
async function openMaterialDialog({ ticketId, ticketLabel: label = "", entry = null, onSaved }) {
  const m = entry || { unit: "Stk", usedOn: todayIso() };
  await loadMaterialSuggestions("");
  const pickable = await loadPickableArticles();
  const overlay = openDialog(`
    <h2>${entry ? "Material bearbeiten" : "Material hinzufügen"}</h2>
    ${label ? `<p class="muted">${escapeHtml(label)}</p>` : ""}
    <form id="matd-form" class="stack" novalidate>
      ${articlePickerHtml("matd", pickable)}
      ${field(`<label for="matd-name">Bezeichnung <span aria-hidden="true">*</span></label>`, `<input id="matd-name" list="matd-suggest" maxlength="200" required value="${escapeHtml(m.name || "")}" placeholder="z. B. Netzteil 65W"><datalist id="matd-suggest">${materialSuggestOptionsHtml()}</datalist>`)}
      <div class="field-row">
        ${field(`<label for="matd-article">Artikel-Nr.</label>`, `<input id="matd-article" maxlength="100" value="${escapeHtml(m.articleNo || "")}">`)}
        ${field(`<label for="matd-qty">Menge <span aria-hidden="true">*</span></label>`, `<input id="matd-qty" inputmode="decimal" required value="${m.quantity != null ? String(m.quantity).replace(".", ",") : ""}" placeholder="1">`)}
        ${field(`<label for="matd-unit">Einheit</label>`, `<select id="matd-unit">${materialUnitOptionsHtml(m.unit)}</select>`)}
      </div>
      <div class="field-row">
        ${field(`<label for="matd-price">Einzelpreis, netto (€)</label>`, `<input id="matd-price" inputmode="decimal" value="${centsToEuroInput(m.unitPriceCents)}" aria-describedby="matd-price-hint">`, `<span class="hint" id="matd-price-hint">Leer lassen: Preis offen.</span>`)}
        ${field(`<label for="matd-serial">Seriennummer</label>`, `<input id="matd-serial" maxlength="100" value="${escapeHtml(m.serialNo || "")}">`)}
        ${field(`<label for="matd-date">Datum</label>`, `<input id="matd-date" type="date" value="${escapeHtml(m.usedOn || todayIso())}">`)}
      </div>
      ${field(`<label for="matd-note">Notiz</label>`, `<textarea id="matd-note" rows="2" maxlength="2000">${escapeHtml(m.note || "")}</textarea>`)}
      <p class="field-error form-error" hidden></p>
      ${entry
        ? `<div class="actions"><span class="autosave-status" id="matd-status" role="status" aria-live="polite">Änderungen werden automatisch gespeichert.</span><span class="spacer"></span><button type="submit" class="btn btn-primary">Fertig</button></div>`
        : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Verwerfen</button><button type="submit" class="btn btn-primary">Hinzufügen</button></div>`}
    </form>
  `);
  wireArticlePicker(overlay, "matd", pickable, { articleNo: "matd-article", name: "matd-name", unit: "matd-unit", price: "matd-price" });
  if (!entry) overlay.querySelector("#matd-name").focus();

  // Vorschläge live nachladen und bei exaktem Namenstreffer Artikelnummer/Einheit/Preis vorbelegen
  // (nur leere Felder — eine schon getippte Eingabe wird nie überschrieben).
  const nameInput = overlay.querySelector("#matd-name");
  let suggestTimer = null;
  nameInput.addEventListener("input", () => {
    clearTimeout(suggestTimer);
    suggestTimer = setTimeout(async () => {
      await loadMaterialSuggestions(nameInput.value);
      if (!overlay.isConnected) return;
      const dl = overlay.querySelector("#matd-suggest");
      if (dl) dl.innerHTML = materialSuggestOptionsHtml();
      const exact = materialSuggestCache.find((s) => s.name === nameInput.value);
      if (exact) {
        const articleEl = overlay.querySelector("#matd-article");
        const unitEl = overlay.querySelector("#matd-unit");
        const priceEl = overlay.querySelector("#matd-price");
        if (articleEl && !articleEl.value && exact.articleNo) articleEl.value = exact.articleNo;
        if (unitEl && exact.unit) unitEl.value = exact.unit;
        if (priceEl && !priceEl.value && exact.unitPriceCents != null) priceEl.value = centsToEuroInput(exact.unitPriceCents);
      }
    }, 200);
  });

  // Gemeinsam für Anlegen und automatisches Speichern: liest die Felder, prüft sie (ablehnend) und
  // liefert entweder { error } oder { body }.
  const readMaterial = () => {
    const name = overlay.querySelector("#matd-name").value.trim();
    if (!name) return { error: "Bezeichnung erforderlich" };
    const quantity = parseGermanNumber(overlay.querySelector("#matd-qty").value);
    if (quantity == null || quantity <= 0) return { error: "Menge muss größer als 0 sein" };
    const priceResult = parseEuroToCents(overlay.querySelector("#matd-price").value);
    if (priceResult.error) return { error: priceResult.error };
    return {
      body: {
        name,
        articleNo: overlay.querySelector("#matd-article").value.trim() || null,
        quantity,
        unit: overlay.querySelector("#matd-unit").value,
        unitPriceCents: priceResult.value,
        serialNo: overlay.querySelector("#matd-serial").value.trim() || null,
        note: overlay.querySelector("#matd-note").value.trim() || null,
        usedOn: overlay.querySelector("#matd-date").value || null,
      },
    };
  };

  // Bestehendes Material: jede Änderung speichert sich selbst (Nutzerwunsch 2026-09-29, autosave.js).
  // Ungültige Zwischenstände (leere Bezeichnung, Menge 0, Preis „1,") werden nicht geschickt.
  if (entry) {
    wireAutosaveDialog(overlay, "#matd-form", {
      validate: () => readMaterial().error || "",
      save: async () => {
        await api(`/api/materials/${entry.id}`, { method: "PATCH", body: readMaterial().body, headers: { "X-Autosave": "1" } });
      },
      afterClose: () => { if (onSaved) onSaved(); },
    });
    return;
  }

  wireDialogForm(overlay, "#matd-form", async () => {
    const r = readMaterial();
    if (r.error) { stackDialog.fieldError(overlay, r.error); return; }
    await api(`/api/tickets/${ticketId}/materials`, { method: "POST", body: r.body });
    overlay.remove();
    if (onSaved) onSaved();
  });
}
