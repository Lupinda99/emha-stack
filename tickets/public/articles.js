// Artikelstamm (Stammdaten › Artikel, #/stammdaten/artikel): wiederkehrende Positionen — Hardware,
// Lizenzen, Pauschalen — einmal pflegen und im Angebots-Editor (quotes.js) und beim Material am
// Ticket (materials.js) auswählen. Die Auswahl KOPIERT Nummer, Bezeichnung, Beschreibung, Einheit,
// Preis und Steuersatz in die Position; danach ist sie frei änderbar, es gibt keine Kopplung zurück.
// Wird VOR app.js geladen und definiert nur Funktionen; die Hilfsfunktionen aus app.js (api,
// escapeHtml, openDialog, field, …) und materials.js (Preisformat) werden erst beim Aufruf gebraucht.
//
// Keine Inline-Skripte, keine Emojis; der Zustand steht immer als Zeichen und Wort daneben.

/* eslint-disable no-unused-vars */

const ARTICLE_TAX_CHOICES = [[1900, "19 %"], [700, "7 %"], [0, "0 %"]];

function articleTaxLabel(bp) {
  return `${(bp / 100).toLocaleString("de-DE")} %`;
}

function articleTaxOptionsHtml(selected) {
  const choices = ARTICLE_TAX_CHOICES.some(([bp]) => bp === selected) ? ARTICLE_TAX_CHOICES : [...ARTICLE_TAX_CHOICES, [selected, articleTaxLabel(selected)]];
  return choices.map(([bp, label]) => `<option value="${bp}" ${bp === selected ? "selected" : ""}>${label}</option>`).join("");
}

// --- Verwaltungsseite -------------------------------------------------------------------------------

function articleRowHtml(a, manage) {
  const priceSeen = a.unitPriceCents !== undefined; // ohne „Preise sehen" fehlt das Feld ganz
  return `<tr data-row-menu=""${a.active ? "" : ' class="is-inactive"'}>
    <td data-label="Artikel-Nr."><span class="ident">${escapeHtml(a.articleNo)}</span></td>
    <td data-label="Bezeichnung">${manage ? `<button type="button" class="row-link art-edit" data-id="${a.id}">${escapeHtml(a.name)}</button>` : `<strong>${escapeHtml(a.name)}</strong>`}${a.description ? `<br><span class="muted text-xs">${escapeHtml(a.description.length > 120 ? `${a.description.slice(0, 120)}…` : a.description)}</span>` : ""}</td>
    <td data-label="Einheit">${escapeHtml(a.unit)}</td>
    <td data-label="Einzelpreis" class="num">${!priceSeen ? '<span class="muted">—</span>' : a.unitPriceCents != null ? fmtEuroCents(a.unitPriceCents) : '<span class="muted">Preis offen</span>'}</td>
    <td data-label="USt" class="num">${escapeHtml(articleTaxLabel(a.taxRateBp))}</td>
    <td data-label="Zustand">${a.active ? '<span class="st-text st-ok is-quiet">✓ aktiv</span>' : '<span class="st-text st-none">– inaktiv</span>'}</td>
    ${manage ? `<td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${a.name}`) : ""}<div data-row-actions hidden>
      <button type="button" class="btn btn-ghost btn-sm art-toggle" data-id="${a.id}" data-active="${a.active ? 1 : 0}">${a.active ? "Deaktivieren" : "Aktivieren"}</button>
    </div></td>` : ""}
  </tr>`;
}

function articleTableHtml(articles, manage, { filtered = false } = {}) {
  if (!articles.length) {
    return filtered
      ? `<p class="muted act-empty">Kein Artikel passt zur Suche.</p>`
      : `<p class="muted act-empty">Noch keine Artikel.${manage ? " Mit „Artikel anlegen“ oben rechts entsteht der erste." : ""}</p>`;
  }
  return `<div class="table-wrap"><table class="data-table is-cards art-table"><caption class="sr-only">Artikelstamm</caption>
    <thead><tr><th scope="col">Artikel-Nr.</th><th scope="col">Bezeichnung</th><th scope="col">Einheit</th><th scope="col" class="num">Einzelpreis netto</th><th scope="col" class="num">USt</th><th scope="col">Zustand</th>${manage ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
    <tbody>${articles.map((a) => articleRowHtml(a, manage)).join("")}</tbody>
  </table></div>`;
}

async function renderArticlesPage() {
  const manage = can("stammdaten.verwalten") && can("preise.sehen");
  const load = async (q) => (await api(`/api/articles?${manage ? "active=all&" : ""}q=${encodeURIComponent(q || "")}`)).articles || [];
  let articles = await load("");
  view.innerHTML = `
    <div class="toolbar list-toolbar">
      <div class="list-toolbar-search"><label class="sr-only" for="art-q">Artikel suchen</label><input id="art-q" type="search" maxlength="100" placeholder="Nummer oder Bezeichnung suchen" autocomplete="off"></div>
      <p class="list-count" role="status"><strong id="art-count">${articles.length}</strong> Artikel</p>
    </div>
    <section class="card" aria-labelledby="h-art">
      <div class="card-head"><h2 class="card-title" id="h-art">Artikelstamm</h2></div>
      <div id="art-list">${articleTableHtml(articles, manage)}</div>
      ${manage ? "" : `<p class="muted mt-3">Den Artikelstamm pflegt, wer „Stammdaten verwalten“ und „Preise sehen“ darf.</p>`}
      <p class="field-error form-error" id="art-error" hidden></p>
    </section>
  `;
  const fail = (msg) => stackDialog.fieldError(document.getElementById("art-error").parentElement, msg);
  const list = document.getElementById("art-list");
  const paint = (q) => {
    list.innerHTML = articleTableHtml(articles, manage, { filtered: !!q });
    document.getElementById("art-count").textContent = String(articles.length);
  };
  // Ein Zuhörer an der Liste: bleibt gültig, wenn die Suche die Tabelle neu schreibt.
  list.addEventListener("click", async (ev) => {
    const edit = ev.target.closest(".art-edit");
    const toggle = ev.target.closest(".art-toggle");
    if (edit) {
      const a = articles.find((x) => String(x.id) === edit.dataset.id);
      if (a) openArticleDialog(a);
      return;
    }
    if (!toggle) return;
    const a = articles.find((x) => String(x.id) === toggle.dataset.id);
    if (!a) return;
    try {
      if (a.active) {
        if (!(await stackDialog.confirm(`Artikel „${a.articleNo}“ deaktivieren? Er steht dann nicht mehr zur Auswahl; bestehende Angebote und Material bleiben unverändert.`, { title: "Artikel deaktivieren", confirmLabel: "Deaktivieren", danger: true }))) return;
        await api(`/api/articles/${a.id}`, { method: "DELETE" });
      } else {
        await api(`/api/articles/${a.id}`, { method: "PUT", body: { active: true } });
      }
      render();
    } catch (err) { fail(err.message); }
  });
  let timer = null;
  document.getElementById("art-q").addEventListener("input", (ev) => {
    clearTimeout(timer);
    const q = ev.target.value.trim();
    timer = setTimeout(async () => {
      try { articles = await load(q); fail(""); paint(q); } catch (err) { fail(err.message); }
    }, 200);
  });
}

function openArticleDialog(existing) {
  const a = existing || { unit: "Stk", taxRateBp: 1900, active: true };
  const overlay = openDialog(`
    <h2>${existing ? `Artikel ${escapeHtml(existing.articleNo)} bearbeiten` : "Artikel anlegen"}</h2>
    <p class="dialog-subtitle muted">Angebote und Material übernehmen die Werte beim Auswählen als Kopie; eine spätere Änderung hier ändert bestehende Positionen nicht.</p>
    <form id="art-form" class="stack" novalidate>
      <div class="field-row">
        ${field(`<label for="art-no">Artikel-Nr. <span aria-hidden="true">*</span></label>`, `<input id="art-no" required maxlength="100" class="mono" value="${escapeHtml(a.articleNo || "")}" placeholder="z. B. SW-24-POE">`, `<span class="hint">Eindeutig, Groß-/Kleinschreibung egal</span>`)}
        ${field(`<label for="art-name">Bezeichnung <span aria-hidden="true">*</span></label>`, `<input id="art-name" required maxlength="200" value="${escapeHtml(a.name || "")}" placeholder="z. B. Switch 24 Port PoE">`)}
      </div>
      <div class="field-row">
        ${field(`<label for="art-unit">Einheit</label>`, `<select id="art-unit">${materialUnitOptionsHtml(a.unit)}</select>`)}
        ${field(`<label for="art-price">Einzelpreis, netto (€)</label>`, `<input id="art-price" inputmode="decimal" value="${centsToEuroInput(a.unitPriceCents)}" aria-describedby="art-price-hint">`, `<span class="hint" id="art-price-hint">Leer lassen: Preis offen.</span>`)}
        ${field(`<label for="art-tax">Umsatzsteuer</label>`, `<select id="art-tax">${articleTaxOptionsHtml(a.taxRateBp)}</select>`)}
      </div>
      ${field(`<label for="art-desc">Beschreibung (steht im Angebot unter der Bezeichnung)</label>`, `<textarea id="art-desc" rows="3" maxlength="1000">${escapeHtml(a.description || "")}</textarea>`)}
      <label class="check"><input type="checkbox" id="art-active" ${a.active ? "checked" : ""}> Aktiv (steht in Angebot und Material zur Auswahl)</label>
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("art") : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Anlegen</button></div>`}
    </form>
  `);
  if (!existing) overlay.querySelector("#art-no").focus();
  // Liest die Felder und prüft sie (ablehnend) — gemeinsam für Anlegen und automatisches Speichern.
  const readArticle = () => {
    const articleNo = overlay.querySelector("#art-no").value.trim();
    if (!articleNo) return { error: "Artikelnummer erforderlich" };
    const name = overlay.querySelector("#art-name").value.trim();
    if (!name) return { error: "Bezeichnung erforderlich" };
    const price = parseEuroToCents(overlay.querySelector("#art-price").value);
    if (price.error) return { error: price.error };
    return {
      body: {
        articleNo, name, description: overlay.querySelector("#art-desc").value.trim(),
        unit: overlay.querySelector("#art-unit").value, unitPriceCents: price.value,
        taxRateBp: Number(overlay.querySelector("#art-tax").value), active: overlay.querySelector("#art-active").checked,
      },
    };
  };
  if (existing) {
    wireAutosaveDialog(overlay, "#art-form", {
      validate: () => readArticle().error || "",
      save: async () => { await api(`/api/articles/${existing.id}`, { method: "PUT", body: readArticle().body }); },
      afterClose: () => { render(); },
    });
    return;
  }
  wireDialogForm(overlay, "#art-form", async () => {
    const r = readArticle();
    if (r.error) { stackDialog.fieldError(overlay, r.error); return; }
    await api("/api/articles", { method: "POST", body: r.body });
    overlay.remove();
    flash("Artikel angelegt.");
    render();
  });
}

// --- Auswahl im Angebots-Editor und beim Material ---------------------------------------------------
// Ein <select data-search> (shared/select-search.js) mit den aktiven Artikeln. Gibt es keinen
// Artikel (oder ist der Stamm nicht erreichbar), entfällt das Feld ganz — die Position lässt sich
// weiter frei erfassen.
async function loadPickableArticles() {
  try {
    return (await api("/api/articles")).articles || [];
  } catch {
    return [];
  }
}

function articlePickerHtml(prefix, articles) {
  if (!articles.length) return "";
  return field(
    `<label for="${prefix}-pick">Aus dem Artikelstamm</label>`,
    `<select id="${prefix}-pick" data-search><option value="">Artikel wählen … (oder unten frei erfassen)</option>${articles.map((a) => `<option value="${a.id}">${escapeHtml(a.articleNo)} – ${escapeHtml(a.name)}</option>`).join("")}</select>`,
    `<span class="hint">Übernimmt die Werte als Kopie; danach bleibt alles frei änderbar.</span>`
  );
}

// Trägt den gewählten Artikel in die Felder ein. `map` nennt je Wert die Feld-ID im Dialog
// (nur vorhandene Felder werden gefüllt); ein Eintrag wird als Eingabe gemeldet, damit Autosave und
// Vorschläge mitgehen. Danach springt die Auswahl zurück — es gibt keine bleibende Zuordnung.
function wireArticlePicker(overlay, prefix, articles, map) {
  const sel = overlay.querySelector(`#${prefix}-pick`);
  if (!sel) return;
  const setVal = (id, value) => {
    const el = id && overlay.querySelector(`#${id}`);
    if (!el || value === undefined) return;
    if (el.tagName === "SELECT" && ![...el.options].some((o) => o.value === String(value))) return;
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  sel.addEventListener("change", () => {
    const a = articles.find((x) => String(x.id) === sel.value);
    if (!a) return;
    setVal(map.articleNo, a.articleNo);
    setVal(map.name, a.name);
    setVal(map.description, a.description);
    setVal(map.unit, a.unit);
    setVal(map.price, a.unitPriceCents === undefined ? undefined : centsToEuroInput(a.unitPriceCents));
    setVal(map.tax, String(a.taxRateBp));
    sel.value = "";
  });
}
