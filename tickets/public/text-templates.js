// Textbausteine (2026-09-23, erweitert D3 2026-10-01): häufige Antworten an den Melder ('reply') und
// Tätigkeitsbeschreibungen ('activity'). Server: /api/text-templates (lib/text-templates.js), die Variablen
// löst der Server auf (lib/reply-templates.js); die reine Logik (Variablenkatalog, Kürzel, Suche) steht in
// reply-template-core.js (window.replyTemplateCore, vor dieser Datei geladen).
//
//   - wireTextTemplateButton(textarea, kind, ctx) hängt neben das Label eines Textfelds den Knopf
//     „Textbaustein“. Er öffnet eine Auswahl mit Suche (shared/select-search.js) und eine Vorschau mit den
//     aufgelösten Variablen; „Einfügen“ setzt den Text an die Cursorposition (ein leeres Feld wird ersetzt)
//     und löst ein input-Ereignis aus — Entwurfspeicher und Mitwachsen der Textfelder laufen wie beim Tippen.
//   - Im Textfeld öffnet ein getipptes /kürzel + Tab (oder Enter) dieselbe Auswahl mit diesem Baustein; das
//     Kürzel wird beim Einfügen durch den Text ersetzt.
//   - Persönliche Bausteine gehören dem Nutzer, Team-Bausteine pflegt die Verwaltung („Stammdaten
//     verwalten“). renderTextTemplatesPage() ist die Pflegeseite #/textvorlagen (Einstellungen → Stammdaten).
//
// Wird VOR app.js geladen und definiert nur Funktionen; Helfer kommen zur Laufzeit aus app.js.

const TEXT_TEMPLATE_KINDS = {
  reply: { label: "Antwort", plural: "Antworten an den Melder", hint: "Im Kommentarfeld der Ticketakte über „Textbaustein“." },
  activity: { label: "Tätigkeit", plural: "Tätigkeitsbeschreibungen", hint: "Im Feld „Beschreibung“ beim Erfassen einer Tätigkeit über „Textbaustein“." },
};
const TEXT_TEMPLATE_SCOPES = {
  personal: { label: "Persönlich", hint: "Nur für dich sichtbar." },
  team: { label: "Team", hint: "Für alle Techniker; pflegt die Verwaltung." },
};

let textTemplatesPromise = null;
let textTemplatesLoaded = null; // zuletzt geladene Liste — das /kürzel im Textfeld braucht sie synchron (preventDefault)

function loadTextTemplates({ force = false } = {}) {
  if (!textTemplatesPromise || force) {
    textTemplatesPromise = api("/api/text-templates")
      .then((d) => (textTemplatesLoaded = Array.isArray(d.templates) ? d.templates : []))
      .catch((err) => { textTemplatesPromise = null; throw err; });
  }
  return textTemplatesPromise;
}

// Variablen als Liste mit Erklärung (Pflegeseite und Editor).
function textTemplateVariablesHtml() {
  return `<ul class="tt-vars">${window.replyTemplateCore.VARIABLES.map((v) => `<li><code>{{${escapeHtml(v.key)}}}</code> ${escapeHtml(v.label)}</li>`).join("")}</ul>`;
}

// Unbekannte Variablen im Text (Tippfehler wie {{kunde.name}}) — dasselbe, was der Server als unknownVariables meldet.
function unknownTextVariables(text) {
  const known = new Set(window.replyTemplateCore.VARIABLES.map((v) => v.key));
  const out = new Set();
  for (const m of String(text || "").matchAll(/\{\{\s*([A-Za-z0-9äöüÄÖÜß_.-]{1,60})\s*\}\}/g)) if (!known.has(m[1].toLowerCase())) out.add(m[1]);
  return [...out];
}

// Was der Server für die Variablen braucht: ein Ticket (dann kennt er alles) oder, ohne Ticket (z. B. im
// Angebot), Kunde/Ansprechpartner/Nummer als Rückfall.
function textTemplateRequestBody(ctx) {
  const t = ctx && ctx.ticket;
  const ticketId = (ctx && ctx.ticketId) || (t && t.id) || null;
  if (ticketId) return { ticketId };
  return t ? { fallback: { customerName: t.customerName || "", contactName: t.reporterName || "", ticketLabel: t.label || "" } } : {};
}

// Einfügen an der Cursorposition. range: { start, end } ersetzt das getippte /kürzel.
function insertIntoTextarea(textarea, text, range = null) {
  const value = textarea.value;
  let next;
  let caret;
  if (range && value.slice(range.start, range.end).startsWith("/")) {
    next = value.slice(0, range.start) + text + value.slice(range.end);
    caret = range.start + text.length;
  } else if (!value.trim()) {
    next = text;
    caret = text.length;
  } else {
    const start = textarea.selectionStart ?? value.length;
    const end = textarea.selectionEnd ?? start;
    next = value.slice(0, start) + text + value.slice(end);
    caret = start + text.length;
  }
  // maxlength greift bei gesetztem value nicht — hier nachziehen, sonst lehnt der Server ab.
  if (textarea.maxLength > 0 && next.length > textarea.maxLength) next = next.slice(0, textarea.maxLength);
  textarea.value = next;
  textarea.focus();
  const pos = Math.min(caret, next.length);
  textarea.setSelectionRange(pos, pos);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

// Vorschautext: maskiert, nicht Aufgelöstes ([?name]) hervorgehoben — das Wort selbst bleibt sichtbar.
function textTemplatePreviewHtml(text) {
  return escapeHtml(text).replace(/\[\?[^\]\s]+\]/g, (m) => `<mark class="rt-missing">${m}</mark>`);
}
function textTemplateProblemsHtml(r) {
  const parts = [];
  if (r.unknown && r.unknown.length) parts.push(`unbekannt: ${r.unknown.map((x) => `<code>${escapeHtml(x)}</code>`).join(", ")}`);
  if (r.missing && r.missing.length) parts.push(`kein Wert für: ${r.missing.map((x) => `<code>${escapeHtml(x)}</code>`).join(", ")}`);
  return parts.length ? `! Nicht aufgelöst — ${parts.join("; ")}. Diese Stellen stehen als [?name] im Text; bitte nach dem Einfügen ergänzen.` : "";
}

function textTemplateOptionLabel(t) {
  return `${t.title}${t.shortcut ? ` — /${t.shortcut}` : ""}${t.category ? ` (${t.category})` : ""}`;
}

// Auswahl + Vorschau. opts: { preselectId, range } (range: das getippte /kürzel im Textfeld).
async function openTextTemplatePicker(textarea, kind, ctx, opts = {}) {
  let all;
  try {
    all = await loadTextTemplates({ force: true });
  } catch (err) {
    window.stackDialog.error(`Textbausteine nicht erreichbar: ${err.message}`);
    return;
  }
  const core = window.replyTemplateCore;
  const list = core.searchTemplates(all.filter((t) => t.kind === kind), "");
  const group = (scope) => {
    const rows = list.filter((t) => t.scope === scope);
    return rows.length ? `<optgroup label="${TEXT_TEMPLATE_SCOPES[scope].label}">${rows.map((t) => `<option value="${t.id}"${String(opts.preselectId) === String(t.id) ? " selected" : ""}>${escapeHtml(textTemplateOptionLabel(t))}</option>`).join("")}</optgroup>` : "";
  };
  const empty = list.length === 0;
  const overlay = openDialog(`
    <h2>${escapeHtml((ctx && ctx.buttonLabel) || "Textbaustein")} einfügen</h2>
    <form id="rt-form" class="stack" novalidate>
      ${empty
        ? `<p class="muted">Noch keine Textbausteine dieser Art. Persönliche und Team-Bausteine legst du unter <a href="#/stammdaten/textbausteine">Einstellungen → Textbausteine</a> an.</p>`
        : `${field(`<label for="rt-pick">Textbaustein</label>`, `<select id="rt-pick" data-search>${group("personal")}${group("team")}</select>`, `<span class="hint">Suchen: Auswahl öffnen und tippen — Titel, Kürzel oder Kategorie. Im Textfeld geht auch <code>/kürzel</code> und Tab.</span>`)}
      <div class="field">
        <span class="field-label" id="rt-preview-label">Vorschau</span>
        <div class="rt-preview" id="rt-preview" role="region" aria-labelledby="rt-preview-label" aria-live="polite" tabindex="0"><span class="muted">${stackText.LOADING}</span></div>
        <p class="hint" id="rt-problems" role="status" hidden></p>
      </div>`}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>${empty ? "" : `<button type="submit" class="btn btn-primary" id="rt-insert" disabled>Einfügen</button>`}</div>
    </form>
  `);
  const cancel = overlay.querySelector("#dlg-cancel");
  cancel.addEventListener("click", () => overlay.remove());
  if (empty) return;
  const select = overlay.querySelector("#rt-pick");
  const preview = overlay.querySelector("#rt-preview");
  const problems = overlay.querySelector("#rt-problems");
  const insertBtn = overlay.querySelector("#rt-insert");
  let current = null; // { id, text } der zuletzt geladenen Vorschau
  let seq = 0;
  async function paint() {
    const id = Number(select.value);
    const mine = ++seq;
    insertBtn.disabled = true;
    current = null;
    preview.innerHTML = `<span class="muted">${stackText.LOADING}</span>`;
    problems.hidden = true;
    try {
      const r = await api(`/api/text-templates/${id}/render`, { method: "POST", body: textTemplateRequestBody(ctx) });
      if (mine !== seq || !overlay.isConnected) return; // inzwischen anders gewählt
      current = { id, text: r.text };
      preview.innerHTML = textTemplatePreviewHtml(r.text);
      const p = textTemplateProblemsHtml(r);
      problems.innerHTML = p;
      problems.hidden = !p;
      stackDialog.clearFieldError(overlay);
      insertBtn.disabled = false;
    } catch (err) {
      if (mine !== seq || !overlay.isConnected) return;
      preview.innerHTML = `<span class="muted">Keine Vorschau.</span>`;
      stackDialog.fieldError(overlay, err.message);
    }
  }
  select.addEventListener("change", paint);
  overlay.querySelector("#rt-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!current || !textarea.isConnected) return;
    const { id, text } = current;
    overlay.remove();
    insertIntoTextarea(textarea, text, opts.range || null);
    // Zähler: nur das tatsächliche Einfügen zählt; ein Fehler dabei stört niemanden.
    api(`/api/text-templates/${id}/use`, { method: "POST", body: {} }).then(() => { textTemplatesPromise = null; }).catch(() => {});
  });
  await paint();
  select.focus();
}

// Knopf neben dem Label und das /kürzel im Textfeld. Verändert nur das Label-Umfeld: das Label wandert in
// eine Zeile mit dem Knopf, das Feld selbst bleibt, wo es ist.
function wireTextTemplateButton(textarea, kind, ctx = {}) {
  if (!textarea || !textarea.id || textarea.dataset.textTpl) return;
  const label = (textarea.closest(".field") || document).querySelector(`label[for="${textarea.id}"]`);
  if (!label || !label.parentNode) return;
  textarea.dataset.textTpl = kind;
  const row = document.createElement("div");
  row.className = "tpl-label-row";
  label.parentNode.insertBefore(row, label);
  row.appendChild(label);
  label.classList.add("field-label"); // behält die Label-Schrift, obwohl es nicht mehr direkt in .field steht
  const btnLabel = (ctx && ctx.buttonLabel) || "Textbaustein";
  row.insertAdjacentHTML("beforeend", `<button type="button" class="btn btn-ghost btn-sm tpl-btn no-print" aria-haspopup="dialog" aria-label="${escapeHtml(btnLabel)} einfügen${ctx && ctx.buttonLabel ? "" : `: ${escapeHtml(TEXT_TEMPLATE_KINDS[kind].plural)}`}" title="${escapeHtml(btnLabel)} einfügen — oder /kürzel tippen und Tab drücken">${escapeHtml(btnLabel)}</button>`);
  row.querySelector(".tpl-btn").addEventListener("click", () => openTextTemplatePicker(textarea, kind, ctx));
  // /kürzel + Tab (oder Enter): nur bei einem bekannten Kürzel; sonst bleibt Tab ganz normal Tab.
  // Synchron: preventDefault muss vor dem Standardverhalten (Fokuswechsel/Zeilenumbruch) passieren, deshalb
  // arbeitet der Handler mit der zuletzt geladenen Liste; ist sie noch nicht da, bleibt Tab ganz normal Tab.
  textarea.addEventListener("keydown", (e) => {
    if ((e.key !== "Tab" && e.key !== "Enter") || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (!textTemplatesLoaded || textarea.selectionStart !== textarea.selectionEnd) return;
    const hit = window.replyTemplateCore.shortcutAt(textarea.value, textarea.selectionStart);
    if (!hit) return;
    const found = window.replyTemplateCore.findByShortcut(textTemplatesLoaded.filter((t) => t.kind === kind), hit.shortcut);
    if (!found.length) return;
    e.preventDefault();
    openTextTemplatePicker(textarea, kind, ctx, { preselectId: found[0].id, range: { start: hit.start, end: hit.end } });
  });
  // Liste vorladen, damit das erste Kürzel gleich greift.
  loadTextTemplates().catch(() => {});
}

// --- Pflegeseite #/textvorlagen --------------------------------------------------------------------
function textTemplateRowHtml(t) {
  const kind = TEXT_TEMPLATE_KINDS[t.kind];
  const unknown = (t.unknownVariables || []).length ? `<br><span class="muted text-xs">! Unbekannte Variable: ${t.unknownVariables.map((x) => `<code>${escapeHtml(x)}</code>`).join(", ")}</span>` : "";
  return `<tr data-row-menu="">
    <td data-label="Titel">${t.canEdit ? `<button type="button" class="row-link tt-edit" data-id="${t.id}">${escapeHtml(t.title)}</button>` : `<strong>${escapeHtml(t.title)}</strong>`}${t.category ? `<br><span class="muted text-xs">${escapeHtml(t.category)}</span>` : ""}${unknown}</td>
    <td data-label="Art">${escapeHtml(kind.label)}</td>
    <td data-label="Kürzel">${t.shortcut ? `<code>/${escapeHtml(t.shortcut)}</code>` : "—"}</td>
    <td data-label="Text" class="tt-body">${escapeHtml(t.body.length > 140 ? `${t.body.slice(0, 140)}…` : t.body)}</td>
    <td data-label="Eingefügt" class="num">${t.usageCount}×</td>
    <td data-label="Zustand">${t.active ? '<span class="st-text st-ok is-quiet">✓ Aktiv</span>' : '<span class="st-text st-none">– Stillgelegt</span>'}</td>
    <td class="row-menu-cell">${t.canEdit ? `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${t.title}`) : ""}<div data-row-actions hidden>
      <button type="button" class="btn btn-danger btn-sm tt-del" data-id="${t.id}">Löschen</button>
    </div>` : `<span class="muted">nur Verwaltung</span>`}</td>
  </tr>`;
}

async function renderTextTemplatesPage() {
  const all = await loadTextTemplates({ force: true });
  const section = (scope, intro) => {
    const s = TEXT_TEMPLATE_SCOPES[scope];
    const rows = all.filter((t) => t.scope === scope);
    return `<section class="card" aria-labelledby="h-tt-${scope}">
      <div class="card-head"><h2 id="h-tt-${scope}">${scope === "personal" ? "Meine Textbausteine" : "Team-Textbausteine"}</h2><span class="muted">${rows.length}</span></div>
      <p class="muted">${escapeHtml(intro)}</p>
      ${rows.length === 0 ? `<p class="muted">Noch keine Textbausteine. Mit „Textbaustein anlegen“ oben rechts entsteht der erste.</p>` : `<div class="table-wrap"><table class="data-table is-cards tt-table"><caption class="sr-only">${escapeHtml(s.label)}e Textbausteine</caption>
        <thead><tr><th scope="col">Titel</th><th scope="col">Art</th><th scope="col">Kürzel</th><th scope="col">Text</th><th scope="col" class="num">Eingefügt</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${rows.map(textTemplateRowHtml).join("")}</tbody>
      </table></div>`}
    </section>`;
  };
  view.innerHTML = `
    <section class="callout" aria-labelledby="h-tt-vars">
      <p id="h-tt-vars"><strong>Variablen</strong> — sie werden beim Einfügen mit den Angaben des jeweiligen Tickets gefüllt, die Vorschau zeigt das Ergebnis. Was sich nicht auflösen lässt, bleibt als <code>[?name]</code> stehen.</p>
      ${textTemplateVariablesHtml()}
      <p class="muted">Texte an Kunden bitte in Sie-Form schreiben. Kürzel: im Textfeld <code>/kürzel</code> tippen und Tab drücken.</p>
    </section>
    ${section("personal", "Nur für dich sichtbar. Ändern und löschen darfst nur du.")}
    ${section("team", can("stammdaten.verwalten") ? "Für alle Techniker. Du darfst sie anlegen, ändern und stilllegen." : "Für alle Techniker. Anlegen und ändern darf nur, wer „Stammdaten verwalten“ darf.")}
  `;
  view.querySelectorAll(".tt-edit").forEach((b) => b.addEventListener("click", () => openTextTemplateDialog(all.find((t) => String(t.id) === b.dataset.id))));
  view.querySelectorAll(".tt-del").forEach((b) => b.addEventListener("click", async () => {
    const t = all.find((x) => String(x.id) === b.dataset.id);
    if (!t || !(await window.stackDialog.confirm(`Textbaustein „${t.title}“ löschen? Das lässt sich nicht rückgängig machen.`, { title: "Textbaustein löschen", confirmLabel: "Löschen" }))) return;
    try {
      await api(`/api/text-templates/${t.id}`, { method: "DELETE" });
      flash(`Textbaustein „${t.title}“ gelöscht.`);
    } catch (err) {
      flash(err.message, "warn");
    }
    await renderTextTemplatesPage();
  }));
}

function openTextTemplateDialog(existing, { kind = "reply" } = {}) {
  const manage = can("stammdaten.verwalten");
  const t = existing || { kind, scope: manage ? "team" : "personal", title: "", body: "", category: "", shortcut: "", active: true };
  const scopeOptions = Object.entries(TEXT_TEMPLATE_SCOPES).filter(([k]) => existing || k === "personal" || manage)
    .map(([k, v]) => `<option value="${k}" ${t.scope === k ? "selected" : ""}>${escapeHtml(v.label)} — ${escapeHtml(v.hint)}</option>`).join("");
  const overlay = openDialog(`
    <h2>${existing ? "Textbaustein bearbeiten" : "Textbaustein anlegen"}</h2>
    <form id="tt-form" class="stack" novalidate>
      ${field(`<label for="tt-scope">Bereich</label>`, `<select id="tt-scope" ${existing ? "disabled" : ""}>${scopeOptions}</select>`, existing ? `<span class="hint">Der Bereich lässt sich nachträglich nicht ändern.</span>` : "")}
      ${field(`<label for="tt-kind">Art</label>`, `<select id="tt-kind">${Object.entries(TEXT_TEMPLATE_KINDS).map(([k, v]) => `<option value="${k}" ${t.kind === k ? "selected" : ""}>${escapeHtml(v.plural)}</option>`).join("")}</select>`)}
      ${field(`<label for="tt-title">Titel <span aria-hidden="true">*</span></label>`, `<input id="tt-title" required maxlength="80" value="${escapeHtml(t.title)}" placeholder="z. B. Rückruf vereinbart" autocomplete="off">`, `<span class="hint">Höchstens 80 Zeichen — so erscheint der Baustein in der Auswahl.</span>`)}
      ${field(`<label for="tt-shortcut">Kürzel</label>`, `<input id="tt-shortcut" maxlength="21" value="${escapeHtml(t.shortcut ? `/${t.shortcut}` : "")}" placeholder="/rueckruf" autocomplete="off" spellcheck="false">`, `<span class="hint">Im Textfeld <code>/kürzel</code> und Tab. 1 bis 20 Zeichen aus Buchstaben, Ziffern, - und _.</span>`)}
      ${field(`<label for="tt-category">Kategorie</label>`, `<input id="tt-category" maxlength="40" value="${escapeHtml(t.category || "")}" placeholder="z. B. Rückruf" autocomplete="off">`)}
      ${field(`<label for="tt-var">Variable einfügen</label>`, `<select id="tt-var" data-search><option value="">— Variable wählen —</option>${window.replyTemplateCore.VARIABLES.map((v) => `<option value="${escapeHtml(v.key)}">{{${escapeHtml(v.key)}}} — ${escapeHtml(v.label)}</option>`).join("")}</select>`, `<span class="hint">Setzt die Variable an die Cursorposition im Text.</span>`)}
      ${field(`<label for="tt-body">Text <span aria-hidden="true">*</span></label>`, `<textarea id="tt-body" rows="9" required maxlength="4000">${escapeHtml(t.body)}</textarea>`, `<span class="hint">Höchstens 4000 Zeichen (Tätigkeiten 2000). Texte an Kunden bitte in Sie-Form.</span><p class="hint" id="tt-unknown" role="status" hidden></p>`)}
      <div class="field"><label class="switch-line"><input type="checkbox" role="switch" id="tt-active" ${t.active !== false ? "checked" : ""}> Aktiv (in der Auswahl sichtbar)</label></div>
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("tt") : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Speichern</button></div>`}
    </form>
  `);
  const bodyEl = overlay.querySelector("#tt-body");
  const unknownEl = overlay.querySelector("#tt-unknown");
  const paintUnknown = () => {
    const u = unknownTextVariables(bodyEl.value);
    unknownEl.hidden = u.length === 0;
    unknownEl.innerHTML = u.length ? `! Unbekannte Variable: ${u.map((x) => `<code>${escapeHtml(x)}</code>`).join(", ")} — sie bleibt beim Einfügen als [?name] stehen.` : "";
  };
  bodyEl.addEventListener("input", paintUnknown);
  paintUnknown();
  // Variable einfügen: an die Cursorposition im Text (kein eigener Zustand — danach wieder auf „wählen“).
  const varSel = overlay.querySelector("#tt-var");
  varSel.addEventListener("change", () => {
    if (!varSel.value) return;
    const token = `{{${varSel.value}}}`;
    const start = bodyEl.selectionStart ?? bodyEl.value.length;
    const end = bodyEl.selectionEnd ?? start;
    bodyEl.value = bodyEl.value.slice(0, start) + token + bodyEl.value.slice(end);
    varSel.value = "";
    bodyEl.focus();
    bodyEl.setSelectionRange(start + token.length, start + token.length);
    bodyEl.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const readTemplate = () => ({
    kind: overlay.querySelector("#tt-kind").value,
    ...(existing ? {} : { scope: overlay.querySelector("#tt-scope").value }),
    title: overlay.querySelector("#tt-title").value.trim(),
    shortcut: overlay.querySelector("#tt-shortcut").value.trim(),
    category: overlay.querySelector("#tt-category").value.trim(),
    body: bodyEl.value.trim(),
    active: overlay.querySelector("#tt-active").checked,
  });
  const templateProblem = (body) => {
    if (!body.title) return "Titel: erforderlich.";
    if (!body.body) return "Text: erforderlich.";
    const sc = window.replyTemplateCore.normalizeShortcut(body.shortcut);
    if (sc && !window.replyTemplateCore.validShortcut(sc)) return "Kürzel: 1 bis 20 Zeichen aus Buchstaben, Ziffern, - und _, ohne Leerzeichen.";
    return "";
  };
  // Bestehender Baustein: speichert sich selbst; ein leerer Titel oder Text wird nicht gesendet.
  if (existing) {
    wireAutosaveDialog(overlay, "#tt-form", {
      validate: () => templateProblem(readTemplate()),
      save: async () => { await saveRecord("/api/text-templates", existing, readTemplate()); },
      afterClose: async () => {
        loadTextTemplates({ force: true }).catch(() => {});
        if (activeTab === "textvorlagen") await renderTextTemplatesPage();
      },
    });
    return;
  }
  wireDialogForm(overlay, "#tt-form", async () => {
    const body = readTemplate();
    const problem = templateProblem(body);
    if (problem) { stackDialog.fieldError(overlay, problem); return; }
    await saveRecord("/api/text-templates", null, body);
    overlay.remove();
    loadTextTemplates({ force: true }).catch(() => {});
    flash(`Textbaustein „${body.title}“ angelegt.`);
    if (activeTab === "textvorlagen") await renderTextTemplatesPage();
  });
}
