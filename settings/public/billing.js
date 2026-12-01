// Reiter „Abrechnung": Exportvorlagen (DATEV, CSV, PDF, lexoffice, sevDesk) zentral einrichten.
// Server: routes/billing.js, Modell lib/billing.js, Formate client/billing-formats.js. Die
// Abrechnung selbst (Läufe) macht der Service Desk; er holt sich hier nur die Vorlagen.
// Geladen von app.js wie roles.js; stellt window.settingsBilling.render(container, ctx) bereit.
(function () {
  "use strict";

  function render(container, ctx) {
    const { api, escapeHtml: esc, toast, secretField, showFieldErrors, formError, fmtDate } = ctx;
    const state = { templates: [], kinds: {}, csvColumns: {}, placeholders: [], defaults: {}, editing: null };

    container.innerHTML = `
      <div class="stack">
        <p class="muted">Exportvorlagen legen fest, wie der Service Desk einen festgeschriebenen Abrechnungslauf ausgibt: als DATEV-Buchungsstapel für das Steuerbüro, als CSV für ein Fakturaprogramm, als PDF-Beleg oder direkt als Rechnungsentwurf in lexoffice bzw. sevDesk. Die Rechnungsnummer vergibt weiter das Buchhaltungssystem.</p>
        <section class="card" aria-labelledby="bt-h">
          <div class="card-head"><h2 id="bt-h">Exportvorlagen</h2><button type="button" class="btn btn-primary btn-sm" id="bt-new">Vorlage anlegen</button></div>
          <div id="bt-list"></div>
        </section>
        <section class="card" id="bt-editor" hidden aria-live="polite"></section>
      </div>`;
    const listEl = container.querySelector("#bt-list");
    const editorEl = container.querySelector("#bt-editor");

    async function load() {
      const data = await api("/api/billing");
      Object.assign(state, { templates: data.templates, kinds: data.kinds, csvColumns: data.csvColumns, placeholders: data.placeholders, defaults: data.defaults });
      renderList();
    }

    function statusHtml(t) {
      if (!t.active) return '<span class="badge">– Inaktiv</span>';
      if (!t.capabilities.push) return '<span class="badge badge-ok">✓ bereit</span>';
      if (!t.hasSecret) return '<span class="badge">– Schlüssel fehlt (Demo-Modus)</span>';
      if (t.checkOk === true) return `<span class="badge badge-ok">✓ verbunden</span> <span class="muted">geprüft ${esc(fmtDate(t.checkedAt))}</span>`;
      if (t.checkOk === false) return `<span class="badge badge-danger">✕ Fehler</span> <span class="muted">${esc(t.checkError || "")}</span>`;
      return '<span class="badge">– nicht geprüft</span>';
    }

    function renderList() {
      if (!state.templates.length) {
        listEl.innerHTML = '<div class="empty-state"><h3>Noch keine Vorlage</h3><p>Ohne Vorlage exportiert der Service Desk Abrechnungsläufe nur als PDF-Beleg.</p><button type="button" class="btn btn-secondary" id="bt-new-empty">Vorlage anlegen</button></div>';
        listEl.querySelector("#bt-new-empty")?.addEventListener("click", () => openEditor(null));
        return;
      }
      listEl.innerHTML = `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Exportvorlagen</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Art</th><th scope="col">Standard</th><th scope="col">Zustand</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${state.templates.map((t) => `<tr data-row-menu="">
          <td data-label="Name"><button type="button" class="row-link" data-bt-edit="${t.id}">${esc(t.name)}</button></td>
          <td data-label="Art">${esc(t.kindLabel)}</td>
          <td data-label="Standard">${t.isDefault ? '<span class="badge badge-ok">✓ Standard</span>' : '<span class="muted">—</span>'}</td>
          <td data-label="Zustand">${statusHtml(t)}</td>
          <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml("Aktionen für " + t.name) : ""}<div data-row-actions hidden>
            ${t.isDefault || !t.active ? "" : `<button type="button" class="btn btn-secondary btn-sm" data-bt-default="${t.id}">Als Standard festlegen</button>`}
            ${["datev_csv", "csv"].includes(t.kind) ? `<button type="button" class="btn btn-secondary btn-sm" data-bt-sample="${t.id}">Beispieldatei herunterladen</button>` : ""}
            ${t.capabilities.push ? `<button type="button" class="btn btn-secondary btn-sm" data-bt-test="${t.id}">Verbindung testen</button>` : ""}
            <button type="button" class="btn btn-danger btn-sm" data-bt-delete="${t.id}">Löschen</button>
          </div></td>
        </tr>`).join("")}</tbody></table></div>`;
      listEl.querySelectorAll("[data-bt-edit]").forEach((b) => b.addEventListener("click", () => openEditor(state.templates.find((t) => t.id === Number(b.dataset.btEdit)))));
      listEl.querySelectorAll("[data-bt-default]").forEach((b) => b.addEventListener("click", () => act(`/api/billing/${b.dataset.btDefault}/default`, "Als Standard festgelegt.")));
      listEl.querySelectorAll("[data-bt-test]").forEach((b) => b.addEventListener("click", () => testConnection(Number(b.dataset.btTest))));
      listEl.querySelectorAll("[data-bt-sample]").forEach((b) => b.addEventListener("click", () => { window.location.href = `/api/billing/${b.dataset.btSample}/sample`; }));
      listEl.querySelectorAll("[data-bt-delete]").forEach((b) => b.addEventListener("click", () => removeTemplate(Number(b.dataset.btDelete))));
    }

    async function act(path, message) {
      try {
        await api(path, { method: "POST", body: {} });
        toast(message);
        await load();
      } catch (err) {
        window.stackDialog.error(err.message);
      }
    }

    async function testConnection(id) {
      try {
        const r = await api(`/api/billing/${id}/test`, { method: "POST", body: {} });
        if (r.ok) toast(r.demo ? "Demo-Modus: ohne API-Schlüssel wird nichts übertragen, die Prüfung ist simuliert." : "Verbindung in Ordnung.");
        else window.stackDialog.warn(`Verbindung fehlgeschlagen: ${r.error || "unbekannter Fehler"}`);
        await load();
      } catch (err) {
        window.stackDialog.error(err.message);
      }
    }

    async function removeTemplate(id) {
      const t = state.templates.find((x) => x.id === id);
      if (!t) return;
      const ok = await window.stackDialog.confirm(`Vorlage „${t.name}“ löschen? Schon festgeschriebene Abrechnungsläufe behalten ihre Kopie der Vorlage.`, { title: "Vorlage löschen", confirmLabel: "Löschen" });
      if (!ok) return;
      try {
        await api(`/api/billing/${id}`, { method: "DELETE" });
        toast("Vorlage gelöscht.");
        if (state.editing && state.editing.id === id) closeEditor();
        await load();
      } catch (err) {
        window.stackDialog.error(err.message);
      }
    }

    function closeEditor() {
      state.editing = null;
      editorEl.hidden = true;
      editorEl.innerHTML = "";
    }

    function field(name, label, input, hint) {
      return `<div class="field"><label for="bt-${name}">${esc(label)}</label>${input}${hint ? `<span class="hint">${hint}</span>` : ""}</div>`;
    }
    function text(name, label, value, { hint = "", placeholder = "", inputmode = "" } = {}) {
      return field(name, label, `<input id="bt-${name}" name="config.${name}" value="${esc(value == null ? "" : value)}"${placeholder ? ` placeholder="${esc(placeholder)}"` : ""}${inputmode ? ` inputmode="${inputmode}"` : ""}>`, hint);
    }
    function select(name, label, value, options) {
      return field(name, label, `<select id="bt-${name}" name="config.${name}">${options.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(value) ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`);
    }

    // Felder je Art. Werte aus der Vorlage, sonst die Vorgaben aus billing-formats.js.
    function kindFields(kind, cfg) {
      const c = { ...state.defaults.common, ...(state.defaults[kind] || {}), ...(cfg || {}) };
      const common = `
        ${text("positionText", "Positionstext", c.positionText, { hint: `Platzhalter: ${state.placeholders.map((p) => `{${p}}`).join(" ")}` })}
        <label class="switch-line"><input type="checkbox" role="switch" name="config.privacy" ${c.privacy ? "checked" : ""}> <span>Datensparsam: nur Zeitart, Datum und Ticketnummer statt Beschreibung und Mitarbeiter</span></label>
        ${text("paymentTermDays", "Zahlungsziel (Tage)", c.paymentTermDays, { inputmode: "numeric" })}`;
      if (kind === "datev_csv") {
        const acc = c.revenueAccounts || {};
        return `<div class="field-row">${text("consultantNo", "Beraternummer", c.consultantNo, { inputmode: "numeric" })}${text("clientNo", "Mandantennummer", c.clientNo, { inputmode: "numeric" })}</div>
          <div class="field-row">${text("fiscalYearStart", "Wirtschaftsjahr-Beginn (MM-TT)", c.fiscalYearStart)}${select("accountLength", "Sachkontenlänge", c.accountLength, [4, 5, 6, 7, 8].map((n) => [n, String(n)]))}${select("chart", "Kontenrahmen", c.chart, [["SKR03", "SKR 03"], ["SKR04", "SKR 04"]])}</div>
          <fieldset class="field-group" data-error-for="config.revenueAccounts"><legend>Erlöskonten je Steuersatz</legend><div class="field-row">
            ${[["1900", "19 %"], ["700", "7 %"], ["0", "0 %"], ["eu_reverse_charge", "EU-Reverse-Charge"], ["drittland", "Drittland"]].map(([bp, l]) => field(`acc-${bp}`, `Erlöskonto ${l}`, `<input id="bt-acc-${bp}" data-account="${bp}" inputmode="numeric" value="${esc(acc[bp] || "")}">`)).join("")}
          </div></fieldset>
          ${text("defaultDebtor", "Sammeldebitor (optional)", c.defaultDebtor, { inputmode: "numeric", hint: "Debitor ist die Kundennummer, wenn sie eine gültige Debitorennummer ist (Sachkontenlänge + 1 Ziffern). Sonst dieser Sammeldebitor; ohne ihn stoppt der Export mit einem Hinweis." })}
          ${common}`;
      }
      if (kind === "csv") {
        const chosen = c.columns || [];
        return `<div class="field-row">${select("delimiter", "Trennzeichen", c.delimiter, [[";", "Semikolon ;"], [",", "Komma ,"], ["\t", "Tabulator"]])}${select("decimal", "Dezimalzeichen", c.decimal, [[",", "Komma"], [".", "Punkt"]])}${select("dateFormat", "Datum", c.dateFormat, [["DD.MM.YYYY", "TT.MM.JJJJ"], ["YYYY-MM-DD", "JJJJ-MM-TT"]])}</div>
          <label class="check"><input type="checkbox" name="config.header" ${c.header ? "checked" : ""}> Kopfzeile ausgeben</label>
          <label class="check"><input type="checkbox" name="config.bom" ${c.bom ? "checked" : ""}> UTF-8 mit BOM (Excel erkennt Umlaute)</label>
          <fieldset class="field-group" data-error-for="config.columns"><legend>Spalten (Reihenfolge mit Hoch/Runter)</legend>
            <ol class="stack" id="bt-columns">${[...chosen, ...Object.keys(state.csvColumns).filter((k) => !chosen.includes(k))].map((k) => `<li class="cluster" data-col="${k}">
              <label class="check"><input type="checkbox" data-col-on="${k}" ${chosen.includes(k) ? "checked" : ""}> ${esc(state.csvColumns[k])}</label>
              <button type="button" class="btn btn-ghost btn-sm" data-col-up="${k}" aria-label="${esc(state.csvColumns[k])} nach oben">Hoch</button>
              <button type="button" class="btn btn-ghost btn-sm" data-col-down="${k}" aria-label="${esc(state.csvColumns[k])} nach unten">Runter</button>
            </li>`).join("")}</ol>
          </fieldset>
          ${common}`;
      }
      if (kind === "pdf") {
        return `${text("headerText", "Kopftext", c.headerText)}${text("footerText", "Fußtext", c.footerText)}${common}`;
      }
      return `<p class="muted">Legt je festgeschriebenem Lauf einen Rechnungs<strong>entwurf</strong> an (nie eine fertige Rechnung). Ziel-Server fest: ${kind === "lexoffice" ? "api.lexoffice.io" : "my.sevdesk.de"}. Ohne API-Schlüssel läuft die Vorlage im Demo-Modus: die Übertragung wird simuliert, nichts verlässt den Server.</p>
        ${secretField("secret", "API-Schlüssel", !!(state.editing && state.editing.hasSecret), state.editing && state.editing.hasSecret ? "clearSecret" : null)}
        ${common}`;
    }

    function openEditor(t) {
      state.editing = t || null;
      const kind = t ? t.kind : "datev_csv";
      editorEl.hidden = false;
      editorEl.innerHTML = `
        <div class="card-head"><h2>${t ? `Vorlage „${esc(t.name)}“` : "Neue Vorlage"}</h2></div>
        <form id="bt-form" class="stack" novalidate>
          <div class="field-row">
            <div class="field"><label for="bt-name">Name</label><input id="bt-name" name="name" maxlength="80" required value="${esc(t ? t.name : "")}" placeholder="z. B. DATEV Steuerbüro"></div>
            <div class="field"><label for="bt-kind">Art</label><select id="bt-kind" name="kind">${Object.entries(state.kinds).map(([k, v]) => `<option value="${k}"${k === kind ? " selected" : ""}>${esc(v.label)}</option>`).join("")}</select>
              ${t && t.hasSecret ? '<span class="hint">Beim Wechsel der Art wird der gespeicherte Schlüssel verworfen.</span>' : ""}</div>
          </div>
          <div id="bt-kind-fields" class="stack">${kindFields(kind, t ? t.config : null)}</div>
          <label class="check"><input type="checkbox" name="active" ${!t || t.active ? "checked" : ""}> Aktiv (im Service Desk wählbar)</label>
          <p class="field-error form-error" hidden></p>
          <div class="actions"><button type="button" class="btn btn-ghost" id="bt-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">${t ? "Speichern" : "Vorlage anlegen"}</button></div>
        </form>`;
      const form = editorEl.querySelector("#bt-form");
      form.querySelector("#bt-kind").addEventListener("change", (e) => {
        form.querySelector("#bt-kind-fields").innerHTML = kindFields(e.target.value, e.target.value === (t && t.kind) ? t.config : null);
        wireColumns(form);
      });
      form.querySelector("#bt-cancel").addEventListener("click", closeEditor);
      wireColumns(form);
      form.addEventListener("submit", (ev) => { ev.preventDefault(); save(form, t); });
      form.querySelector("#bt-name").focus();
    }

    // Spaltenliste des CSV: Hoch/Runter verschiebt den Listeneintrag (Reihenfolge = Ausgabe).
    function wireColumns(form) {
      const list = form.querySelector("#bt-columns");
      if (!list) return;
      list.addEventListener("click", (ev) => {
        const up = ev.target.closest("[data-col-up]");
        const down = ev.target.closest("[data-col-down]");
        const li = (up || down) && (up || down).closest("li");
        if (!li) return;
        if (up && li.previousElementSibling) li.parentNode.insertBefore(li, li.previousElementSibling);
        if (down && li.nextElementSibling) li.parentNode.insertBefore(li.nextElementSibling, li);
        (up || down).focus();
      });
    }

    function readConfig(form, kind) {
      const cfg = {};
      form.querySelectorAll('[name^="config."]').forEach((el) => {
        const key = el.name.slice(7);
        cfg[key] = el.type === "checkbox" ? el.checked : el.value;
      });
      if ("paymentTermDays" in cfg) cfg.paymentTermDays = cfg.paymentTermDays === "" ? "" : Number(cfg.paymentTermDays);
      if (kind === "datev_csv") {
        cfg.accountLength = Number(cfg.accountLength);
        cfg.revenueAccounts = {};
        form.querySelectorAll("[data-account]").forEach((el) => { if (el.value.trim()) cfg.revenueAccounts[el.dataset.account] = el.value.trim(); });
      }
      if (kind === "csv") cfg.columns = [...form.querySelectorAll("[data-col-on]")].filter((el) => el.checked).map((el) => el.dataset.colOn);
      return cfg;
    }

    async function save(form, t) {
      formError(form, "");
      const kind = form.querySelector("#bt-kind").value;
      const body = { name: form.querySelector("#bt-name").value, kind, config: readConfig(form, kind), active: form.querySelector('[name="active"]').checked };
      const secretEl = form.querySelector('[name="secret"]');
      if (secretEl && secretEl.value) body.secret = secretEl.value;
      const clear = form.querySelector('[name="clearSecret"]');
      if (clear && clear.checked) body.clearSecret = true;
      try {
        const r = t ? await api(`/api/billing/${t.id}`, { method: "PUT", body }) : await api("/api/billing", { method: "POST", body });
        toast(r.secretDropped ? "Gespeichert. Der API-Schlüssel wurde verworfen (Art gewechselt oder entfernt)." : "Vorlage gespeichert.");
        closeEditor();
        await load();
      } catch (err) {
        if (err.fields) showFieldErrors(form, err.fields);
        formError(form, err.message);
      }
    }

    container.querySelector("#bt-new").addEventListener("click", () => openEditor(null));
    load().catch((err) => {
      listEl.innerHTML = `<div class="callout callout-danger">! ${esc(err.message)}</div>`;
    });
  }

  window.settingsBilling = { render };
})();
