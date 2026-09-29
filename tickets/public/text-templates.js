// Textvorlagen (2026-09-23): häufige Antworten an den Melder ('reply') und Tätigkeits-
// beschreibungen ('activity'). Server: /api/text-templates (lib/text-templates.js).
//
//   - wireTextTemplateButton(textarea, kind, ctx) hängt neben das Label eines Textfelds einen
//     kleinen Knopf „Vorlage" mit Menü (shared/more-menu.js). Die Auswahl fügt den Text an der
//     Cursorposition ein (ein leeres Feld wird ersetzt) und löst ein input-Event aus — Entwurf-
//     speicher und Mitwachsen der Textfelder laufen dadurch wie beim Tippen.
//   - Platzhalter {kunde}, {ticket}, {melder}, {ich} ersetzt der Browser beim Einfügen. Was
//     unbekannt ist (z. B. kein Melder), bleibt als Platzhalter stehen, damit es auffällt.
//   - renderTextTemplatesPage() ist die Pflegeseite #/textvorlagen (Mehr-Menü → Stammdaten).
//
// Wird VOR app.js geladen und definiert nur Funktionen; Helfer kommen zur Laufzeit aus app.js.

const TEXT_TEMPLATE_KINDS = {
  reply: { label: "Antwort", plural: "Antworten an den Melder", hint: "Im Kommentarfeld der Ticketakte über „Vorlage“." },
  activity: { label: "Tätigkeit", plural: "Tätigkeitsbeschreibungen", hint: "Im Feld „Beschreibung“ beim Erfassen einer Tätigkeit über „Vorlage“." },
};
const TEXT_TEMPLATE_PLACEHOLDERS = [
  ["{kunde}", "Kundenname"],
  ["{ticket}", "Ticketnummer, z. B. T-1001"],
  ["{melder}", "Name des Melders"],
  ["{ich}", "dein Name"],
];

let textTemplatesPromise = null;
let textTemplateSeq = 0;

function loadTextTemplates({ force = false } = {}) {
  if (!textTemplatesPromise || force) {
    textTemplatesPromise = api("/api/text-templates")
      .then((d) => (Array.isArray(d.templates) ? d.templates : []))
      .catch((err) => { textTemplatesPromise = null; throw err; });
  }
  return textTemplatesPromise;
}

function fillTextPlaceholders(text, values) {
  return text.replace(/\{(kunde|ticket|melder|ich)\}/g, (m, key) => (values[key] ? String(values[key]) : m));
}

// ctx: { ticket } (Ticketobjekt der Akte) oder { ticketId } (Dialog außerhalb der Akte — dann
// wird das Ticket erst geholt, wenn eine Vorlage wirklich Platzhalter enthält).
async function textTemplateValues(ctx) {
  let t = ctx && ctx.ticket;
  if (!t && ctx && ctx.ticketId) {
    try { t = await api(`/api/tickets/${ctx.ticketId}`); } catch { t = null; }
  }
  return {
    kunde: t && t.customerName,
    ticket: t && t.label,
    melder: t && t.reporterName,
    ich: me.name || me.username,
  };
}

function insertIntoTextarea(textarea, text) {
  const value = textarea.value;
  let next;
  let caret;
  if (!value.trim()) {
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

function textTemplateMenuItemsHtml(list) {
  const items = list.length
    ? list.map((t) => `<button type="button" class="menu-item" role="menuitem" data-text-tpl="${t.id}">${escapeHtml(t.title)}<span class="menu-hint">${escapeHtml(t.body.replace(/\s+/g, " ").slice(0, 70))}${t.body.length > 70 ? "…" : ""}</span></button>`).join("")
    : `<p class="menu-label">Noch keine Vorlagen dieser Art.</p>`;
  return `${items}<div class="menu-sep" role="separator"></div><a class="menu-item" role="menuitem" href="#/textvorlagen">Vorlagen verwalten</a>`;
}

// Hängt den Knopf „Vorlage" neben das Label des Textfelds. Verändert nur das Label-Umfeld: das
// Label wandert in eine Zeile mit dem Knopf, das Feld selbst bleibt, wo es ist.
function wireTextTemplateButton(textarea, kind, ctx = {}) {
  if (!textarea || !textarea.id || textarea.dataset.textTpl) return;
  const label = (textarea.closest(".field") || document).querySelector(`label[for="${textarea.id}"]`);
  if (!label || !label.parentNode) return;
  textarea.dataset.textTpl = kind;
  const menuId = `text-tpl-menu-${++textTemplateSeq}`;
  const row = document.createElement("div");
  row.className = "tpl-label-row";
  label.parentNode.insertBefore(row, label);
  row.appendChild(label);
  label.classList.add("field-label"); // behält die Label-Schrift, obwohl es nicht mehr direkt in .field steht
  row.insertAdjacentHTML("beforeend", `<div class="more-menu tpl-menu no-print">
    <button type="button" class="btn btn-ghost btn-sm tpl-btn" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${menuId}" aria-label="Textvorlage einfügen: ${escapeHtml(TEXT_TEMPLATE_KINDS[kind].plural)}">Vorlage</button>
    <div class="menu more-menu-list" id="${menuId}" role="menu" hidden><p class="menu-label">Lädt …</p></div>
  </div>`);
  const list = row.querySelector(`#${menuId}`);
  let templates = [];
  loadTextTemplates()
    .then((all) => {
      templates = all.filter((t) => t.kind === kind);
      list.innerHTML = textTemplateMenuItemsHtml(templates);
    })
    .catch(() => { list.innerHTML = `<p class="menu-label">! Vorlagen nicht erreichbar.</p>`; });
  list.addEventListener("click", async (e) => {
    const item = e.target.closest("[data-text-tpl]");
    if (!item) return;
    const tpl = templates.find((t) => String(t.id) === item.dataset.textTpl);
    if (!tpl) return;
    const hasPlaceholder = /\{(kunde|ticket|melder|ich)\}/.test(tpl.body);
    const text = hasPlaceholder ? fillTextPlaceholders(tpl.body, await textTemplateValues(ctx)) : tpl.body;
    if (textarea.isConnected) insertIntoTextarea(textarea, text);
  });
}

// --- Pflegeseite #/textvorlagen --------------------------------------------------------------------
async function renderTextTemplatesPage() {
  const all = await loadTextTemplates({ force: true });
  const section = (kind) => {
    const k = TEXT_TEMPLATE_KINDS[kind];
    const rows = all.filter((t) => t.kind === kind);
    return `<section class="card" aria-labelledby="h-tt-${kind}">
      <div class="card-head"><h2 id="h-tt-${kind}">${escapeHtml(k.plural)}</h2><span class="muted">${rows.length}</span></div>
      <p class="muted">${escapeHtml(k.hint)}</p>
      ${rows.length === 0 ? `<p class="muted">Noch keine Vorlagen.</p>` : `<div class="table-wrap"><table class="data-table is-cards tt-table"><caption class="sr-only">${escapeHtml(k.plural)}</caption>
        <thead><tr><th scope="col">Titel</th><th scope="col">Text</th><th scope="col">Angelegt von</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${rows.map((t) => `<tr data-row-menu="">
          <td data-label="Titel">${t.canEdit ? `<button type="button" class="row-link tt-edit" data-id="${t.id}">${escapeHtml(t.title)}</button>` : `<strong>${escapeHtml(t.title)}</strong>`}</td>
          <td data-label="Text" class="tt-body">${escapeHtml(t.body.length > 160 ? `${t.body.slice(0, 160)}…` : t.body)}</td>
          <td data-label="Angelegt von">${escapeHtml(t.createdByName || "—")}</td>
          <td class="row-menu-cell">${t.canEdit ? `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${t.title}`) : ""}<div data-row-actions hidden>
            <button type="button" class="btn btn-danger btn-sm tt-del" data-id="${t.id}">Löschen</button>
          </div>` : `<span class="muted">nur Ersteller/Admin</span>`}</td>
        </tr>`).join("")}</tbody>
      </table></div>`}
    </section>`;
  };
  view.innerHTML = `
    <p class="muted">Vorlagen gelten für alle. Anlegen darf jeder; ändern und löschen nur, wer sie angelegt hat, oder die Administration.
      Platzhalter werden beim Einfügen ersetzt: ${TEXT_TEMPLATE_PLACEHOLDERS.map(([p, l]) => `<code>${p}</code> ${escapeHtml(l)}`).join(", ")}.</p>
    ${section("reply")}
    ${section("activity")}
  `;
  view.querySelectorAll(".tt-edit").forEach((b) => b.addEventListener("click", () => openTextTemplateDialog(all.find((t) => String(t.id) === b.dataset.id))));
  view.querySelectorAll(".tt-del").forEach((b) => b.addEventListener("click", async () => {
    const t = all.find((x) => String(x.id) === b.dataset.id);
    if (!t || !(await confirmDialog(`Textvorlage „${t.title}“ löschen? Das lässt sich nicht rückgängig machen.`, "Löschen"))) return;
    try {
      await api(`/api/text-templates/${t.id}`, { method: "DELETE" });
      flash(`Textvorlage „${t.title}“ gelöscht.`);
    } catch (err) {
      flash(err.message, "warn");
    }
    await renderTextTemplatesPage();
  }));
}

function openTextTemplateDialog(existing, { kind = "reply" } = {}) {
  const t = existing || { kind, title: "", body: "" };
  const overlay = openDialog(`
    <h2>${existing ? "Textvorlage bearbeiten" : "Textvorlage anlegen"}</h2>
    <form id="tt-form" class="stack" novalidate>
      ${field(`<label for="tt-kind">Art</label>`, `<select id="tt-kind">${Object.entries(TEXT_TEMPLATE_KINDS).map(([k, v]) => `<option value="${k}" ${t.kind === k ? "selected" : ""}>${escapeHtml(v.plural)}</option>`).join("")}</select>`)}
      ${field(`<label for="tt-title">Titel <span aria-hidden="true">*</span></label>`, `<input id="tt-title" required maxlength="80" value="${escapeHtml(t.title)}" placeholder="z. B. Rückruf vereinbart" autocomplete="off">`, `<span class="hint">Höchstens 80 Zeichen — so erscheint die Vorlage im Menü.</span>`)}
      ${field(`<label for="tt-body">Text <span aria-hidden="true">*</span></label>`, `<textarea id="tt-body" rows="7" required maxlength="4000">${escapeHtml(t.body)}</textarea>`, `<span class="hint">Höchstens 4000 Zeichen. Platzhalter: ${TEXT_TEMPLATE_PLACEHOLDERS.map(([p]) => p).join(" ")}</span>`)}
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("tt") : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Speichern</button></div>`}
    </form>
  `);
  const readTemplate = () => {
    const body = {
      kind: overlay.querySelector("#tt-kind").value,
      title: overlay.querySelector("#tt-title").value.trim(),
      body: overlay.querySelector("#tt-body").value.trim(),
    };
    return body;
  };
  const templateProblem = (body) => (!body.title ? "Titel: erforderlich." : !body.body ? "Text: erforderlich." : "");
  // Bestehende Textvorlage: speichert sich selbst; leerer Titel oder Text wird nicht gesendet.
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
    if (problem) { showFormError(overlay, problem); return; }
    await saveRecord("/api/text-templates", null, body);
    overlay.remove();
    loadTextTemplates({ force: true }).catch(() => {});
    flash(`Textvorlage „${body.title}“ angelegt.`);
    if (activeTab === "textvorlagen") await renderTextTemplatesPage();
  });
}
