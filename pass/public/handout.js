// Übergabe-Zettel: reine Druckansicht, komplett clientseitig (kein fetch, nichts gespeichert).
// window.print() + @media print aus shared/tokens.css blendet alles mit .no-print aus — gleiches
// Muster wie doku's Rack-/Geräte-Druckansichten.
let handoutSheets = [{ kunde: "", benutzername: "", passwort: "", hinweis: true }];

const AMBIGUOUS_EXPLAIN = {
  "0": "Ziffer Null",
  O: "großes O",
  o: "kleines o",
  "1": "Ziffer Eins",
  l: "kleines L",
  I: "großes i",
  "|": "senkrechter Strich",
  "`": "Gravis",
  "'": "Apostroph",
};

function handoutAmbiguousNotes(passwort) {
  const seen = new Set();
  for (const ch of passwort) if (AMBIGUOUS_EXPLAIN[ch]) seen.add(ch);
  return [...seen].map((ch) => `„${ch}“ = ${AMBIGUOUS_EXPLAIN[ch]}`);
}

function renderHandout() {
  const panel = document.getElementById("tool-panel");
  panel.innerHTML = `
    <div class="card no-print">
      <h2>Übergabe-Zettel</h2>
      <p class="muted">Druckbarer Zettel mit Zugang und Passwort für die Übergabe — bleibt im Browser, nichts wird gesendet. Mehrere Zettel für eine Onboarding-Runde möglich.</p>
      <div id="handout-form"></div>
      <div class="pass-actions">
        <button type="button" class="btn btn-ghost" id="handout-add-btn">+ Weiterer Zettel</button>
        <button type="button" class="btn btn-primary" id="handout-print-btn">Drucken</button>
      </div>
    </div>
    <div id="handout-preview" class="handout-preview"></div>`;
  renderHandoutForm();
  renderHandoutPreview();
  document.getElementById("handout-add-btn").addEventListener("click", () => {
    handoutSheets.push({ kunde: "", benutzername: "", passwort: "", hinweis: true });
    renderHandoutForm();
    renderHandoutPreview();
  });
  document.getElementById("handout-print-btn").addEventListener("click", () => window.print());
}

function renderHandoutForm() {
  const wrap = document.getElementById("handout-form");
  wrap.innerHTML = handoutSheets
    .map(
      (s, i) => `
    <fieldset class="field-group">
      <legend>Zettel ${i + 1}${handoutSheets.length > 1 ? ` <button type="button" class="btn-icon handout-remove-btn" data-i="${i}" title="Entfernen" aria-label="Zettel ${i + 1} entfernen">${TRASH_ICON}</button>` : ""}</legend>
      <div class="field-row">
        <div class="field"><label>Kunde / Firma</label><input type="text" class="handout-input" data-i="${i}" data-key="kunde" value="${escapeHtml(s.kunde)}"></div>
        <div class="field"><label>Benutzername</label><input type="text" class="handout-input" data-i="${i}" data-key="benutzername" value="${escapeHtml(s.benutzername)}"></div>
      </div>
      <div class="field"><label>Passwort</label><input type="text" class="handout-input mono" data-i="${i}" data-key="passwort" value="${escapeHtml(s.passwort)}"></div>
      <label class="switch-line"><input type="checkbox" role="switch" class="handout-hinweis" data-i="${i}" ${s.hinweis ? "checked" : ""}> Hinweis „Bitte nach der ersten Anmeldung ändern“ anzeigen</label>
    </fieldset>`
    )
    .join("");

  wrap.querySelectorAll(".handout-input").forEach((input) => {
    input.addEventListener("input", (ev) => {
      handoutSheets[Number(input.dataset.i)][input.dataset.key] = ev.target.value;
      renderHandoutPreview();
    });
  });
  wrap.querySelectorAll(".handout-hinweis").forEach((cb) => {
    cb.addEventListener("change", (ev) => {
      handoutSheets[Number(cb.dataset.i)].hinweis = ev.target.checked;
      renderHandoutPreview();
    });
  });
  wrap.querySelectorAll(".handout-remove-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      handoutSheets.splice(Number(btn.dataset.i), 1);
      renderHandoutForm();
      renderHandoutPreview();
    });
  });
}

function renderHandoutPreview() {
  const wrap = document.getElementById("handout-preview");
  wrap.innerHTML = handoutSheets
    .filter((s) => s.kunde || s.benutzername || s.passwort)
    .map((s) => {
      const notes = handoutAmbiguousNotes(s.passwort);
      return `
      <div class="handout-sheet">
        <div class="handout-sheet-header">${escapeHtml(s.kunde) || "&nbsp;"}</div>
        <div class="handout-sheet-row"><span class="handout-sheet-label">Benutzername</span><span class="handout-sheet-value">${escapeHtml(s.benutzername) || "—"}</span></div>
        <div class="handout-sheet-row"><span class="handout-sheet-label">Passwort</span><span class="handout-sheet-value handout-sheet-password mono">${escapeHtml(s.passwort) || "—"}</span></div>
        ${notes.length ? `<div class="handout-sheet-notes">${notes.join(" · ")}</div>` : ""}
        ${s.passwort ? `<div class="handout-sheet-qr">${qrSvg(s.passwort)}</div>` : ""}
        ${s.hinweis ? `<div class="handout-sheet-hint">Bitte nach der ersten Anmeldung ändern.</div>` : ""}
      </div>`;
    })
    .join("");
  if (!wrap.innerHTML) wrap.innerHTML = `<p class="empty-state no-print">Mindestens ein Feld ausfüllen, um die Vorschau zu sehen.</p>`;
  // Ein leerer Zettel wird nicht gedruckt: der Knopf ist aus, solange die Vorschau den Grund nennt.
  const printBtn = document.getElementById("handout-print-btn");
  if (printBtn) printBtn.disabled = !handoutSheets.some((s) => s.kunde || s.benutzername || s.passwort);
}
