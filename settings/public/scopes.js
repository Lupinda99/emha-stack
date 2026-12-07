// Kundenkreis (Spec „Rechte je Kunde"): gemeinsamer Baustein für „Benutzer" (Seitenpanel) und „Rollen"
// (Editor). Server: routes/roles.js (/api/roles/scopes, /api/roles/:id/scope, /api/roles/user/:name/scope),
// Modell lib/scopes.js. Stellt window.settingsScopes bereit; geladen von index.html vor app.js.
//
// Auswahl wie beim Kundenfilter der Chat-Kanäle: gewählte Einträge als .taginput-Chips, Hinzufügen über
// <select data-search> (shared/select-search.js). Standorte bietet die Oberfläche noch nicht an (Welle 3).
(function () {
  "use strict";

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  // Katalog (Kunden, Kundengruppen, Rollen-Kreise) einmal je Öffnen laden. api(path) wirft bei Fehlern.
  async function load(api) {
    return api("/api/roles/scopes");
  }

  function nameOf(catalog, kind, id) {
    const list = kind === "group" ? catalog.groups : catalog.customers;
    const hit = (list || []).find((x) => x.id === id);
    if (!hit) return null;
    return kind === "group" ? hit.name : hit.name + (hit.active === false ? " (im Papierkorb)" : "");
  }

  function chipsHtml(kind, ids, catalog, label) {
    if (!ids.length) return `<ul class="taginput-chips" aria-label="${esc(label)}"></ul><span class="muted small">Keine gewählt</span>`;
    return (
      `<ul class="taginput-chips" aria-label="${esc(label)}">` +
      ids
        .map((id) => {
          const name = nameOf(catalog, kind, id);
          const text = name || `nicht auffindbar (${id})`;
          return `<li class="taginput-chip"><span class="taginput-chip-text">${name ? "" : "! "}${esc(text)}</span>` +
            `<button type="button" class="taginput-remove" data-scope-remove="${esc(kind)}:${esc(id)}" aria-label="${esc(text)} entfernen" title="Entfernen">×</button></li>`;
        })
        .join("") +
      "</ul>"
    );
  }

  function optionsHtml(kind, taken, catalog) {
    const set = new Set(taken);
    const list = (kind === "group" ? catalog.groups : catalog.customers) || [];
    const first = kind === "group" ? "Kundengruppe hinzufügen …" : "Kunde suchen und hinzufügen …";
    return `<option value="">${first}</option>` +
      list
        .filter((x) => !set.has(x.id))
        .map((x) => `<option value="${esc(x.id)}">${esc(x.name)}${kind === "customer" && x.number ? ` (${esc(x.number)})` : ""}${x.active === false ? " – im Papierkorb" : ""}</option>`)
        .join("");
  }

  // o: { id (Präfix für ids), draft: { mode, customers, groups }, catalog, userMode, intro }
  function editorHtml(o) {
    const d = o.draft;
    const name = `${o.id}-mode`;
    const modes = o.userMode
      ? [
          ["rollen", "Wie seine Rollen", "Es gilt der Kundenkreis seiner Rollen (ohne Kundenkreis an einer Rolle: alle Kunden)."],
          ["alle", "Alle Kunden", "Übersteuert die Rollen."],
          ["beschraenkt", "Nur ausgewählte Kunden", "Übersteuert die Rollen. Ohne Auswahl sieht er keinen Kunden."],
        ]
      : [
          ["alle", "Alle Kunden", "Wie bisher."],
          ["beschraenkt", "Nur ausgewählte Kunden", "Ohne Auswahl sehen Benutzer dieser Rolle keinen Kunden."],
        ];
    const expired = o.catalog.mirror && o.catalog.mirror.expired
      ? '<div class="callout callout-warn" role="note">! Der letzte Abgleich mit dem Kundenstamm ist älter als 24 Stunden: Kundengruppen zählen in den Apps gerade nicht, bis der Kundenstamm wieder antwortet.</div>'
      : "";
    const warn = o.catalog.mirror && o.catalog.mirror.error
      ? `${expired}<div class="callout callout-warn" role="note">! Kundenstamm gerade nicht erreichbar (${esc(o.catalog.mirror.error)}). Die Auswahlliste ist ${o.catalog.mirror.at ? "vom letzten Abgleich" : "leer"}.</div>`
      : expired;
    return `<fieldset class="field-group scope-editor" data-scope-editor="${esc(o.id)}">
        <legend${o.hideLegend ? ' class="sr-only"' : ""}>Kundenkreis</legend>
        ${o.intro ? `<p class="hint">${o.intro}</p>` : ""}
        <div class="stack scope-modes">${modes
          .map(([value, label, hint]) => `<label class="check"><input type="radio" name="${esc(name)}" value="${value}"${d.mode === value ? " checked" : ""}> <span><strong>${esc(label)}</strong> <span class="hint">${esc(hint)}</span></span></label>`)
          .join("")}</div>
        <div class="stack scope-targets"${d.mode === "beschraenkt" ? "" : " hidden"}>
          ${warn}
          <div class="field">
            <label for="${esc(o.id)}-cust-add">Kunden</label>
            <div class="taginput" data-scope-chips="customer">${chipsHtml("customer", d.customers, o.catalog, "Gewählte Kunden")}</div>
            <select id="${esc(o.id)}-cust-add" data-search data-scope-add="customer" data-save-ignore>${optionsHtml("customer", d.customers, o.catalog)}</select>
          </div>
          <div class="field">
            <label for="${esc(o.id)}-group-add">Kundengruppen</label>
            <div class="taginput" data-scope-chips="group">${chipsHtml("group", d.groups, o.catalog, "Gewählte Kundengruppen")}</div>
            <select id="${esc(o.id)}-group-add" data-search data-scope-add="group" data-save-ignore>${optionsHtml("group", d.groups, o.catalog)}</select>
            <p class="hint">Kunden, die später in eine gewählte Gruppe kommen, gehören ohne weiteres Zutun dazu.</p>
          </div>
        </div>
        <input type="hidden" name="${esc(o.id)}-value" data-scope-value value="${esc(JSON.stringify(d))}">
      </fieldset>`;
  }

  // Verdrahtet einen Editor. onChange(draft) nach jeder Änderung. Das versteckte Feld data-scope-value
  // trägt den Stand, damit die gemeinsame Speichern-Leiste (shared/save-bar.js) die Änderung bemerkt.
  function wire(root, o, onChange) {
    const box = root.querySelector(`[data-scope-editor="${o.id}"]`);
    if (!box) return;
    const d = o.draft;
    const hidden = box.querySelector("[data-scope-value]");
    const emit = () => {
      hidden.value = JSON.stringify(d);
      hidden.dispatchEvent(new Event("input", { bubbles: true }));
      if (onChange) onChange(d);
    };
    const redraw = (kind) => {
      const ids = kind === "group" ? d.groups : d.customers;
      box.querySelector(`[data-scope-chips="${kind}"]`).innerHTML = chipsHtml(kind, ids, o.catalog, kind === "group" ? "Gewählte Kundengruppen" : "Gewählte Kunden");
      box.querySelector(`[data-scope-add="${kind}"]`).innerHTML = optionsHtml(kind, ids, o.catalog);
    };
    box.querySelectorAll('input[type="radio"]').forEach((r) =>
      r.addEventListener("change", () => {
        if (!r.checked) return;
        d.mode = r.value;
        box.querySelector(".scope-targets").hidden = d.mode !== "beschraenkt";
        emit();
      })
    );
    box.querySelectorAll("[data-scope-add]").forEach((sel) =>
      sel.addEventListener("change", () => {
        const kind = sel.dataset.scopeAdd;
        const list = kind === "group" ? d.groups : d.customers;
        if (sel.value && !list.includes(sel.value)) list.push(sel.value);
        redraw(kind);
        emit();
        box.querySelector(`[data-scope-add="${kind}"]`).focus();
      })
    );
    box.addEventListener("click", (ev) => {
      const x = ev.target.closest("[data-scope-remove]");
      if (!x) return;
      const [kind, id] = x.dataset.scopeRemove.split(/:(.*)/s);
      if (kind === "group") d.groups = d.groups.filter((g) => g !== id);
      else d.customers = d.customers.filter((c) => c !== id);
      redraw(kind);
      emit();
      box.querySelector(`[data-scope-add="${kind}"]`).focus();
    });
  }

  function missingHtml(missing) {
    if (!missing) return "";
    const n = missing.customers.length;
    const g = missing.groups.length;
    if (!n && !g) return "";
    const parts = [];
    if (n) parts.push(`${n} zugewiesene${n === 1 ? "r Kunde" : " Kunden"} nicht auffindbar`);
    if (g) parts.push(`${g} Kundengruppe${g === 1 ? "" : "n"} nicht auffindbar`);
    return `<div class="callout callout-warn" role="note">! ${parts.join(", ")} (gelöscht oder zusammengeführt). Die Apps finden sie nicht; bitte entfernen oder ersetzen.</div>`;
  }

  // Warnung im Rollen-Editor: Mitglieder, die über eine weitere Rolle ohne Kundenkreis doch alles sehen.
  function openedForHtml(names) {
    if (!names || !names.length) return "";
    const shown = names.slice(0, 5).map((n) => `„${esc(n)}“`).join(", ");
    return `<div class="callout callout-warn" role="note">! Für ${names.length === 1 ? "einen Benutzer" : `${names.length} Benutzer`} dieser Rolle bleibt es bei allen Kunden, weil ${names.length === 1 ? "er" : "sie"} noch eine Rolle ohne Kundenkreis ${names.length === 1 ? "hat" : "haben"}: ${shown}${names.length > 5 ? " …" : ""}. Rollen addieren sich.</div>`;
  }

  // Anzeige des WIRKSAMEN Kundenkreises (Antwort von GET /api/roles/user/:name/scope).
  function effectiveHtml(s, catalog) {
    if (s.superuser) return '<p class="scope-effective"><span class="badge badge-ok">✓ Alle Kunden</span> Administrator — sieht immer alle Kunden, unabhängig vom Kundenkreis.</p>';
    const from = {
      benutzer: "eigene Einstellung dieses Benutzers",
      "uid-abweichung": "eigene Einstellung — gehört aber zu einem früheren Konto mit diesem Namen",
      "uid-fehlt": "eigene Einstellung — Konto ohne Kennung angefragt",
      umbenannt: `eigene Einstellung, gespeichert unter dem früheren Namen „${esc(s.renamedFrom || "")}“`,
      rollen: `aus ${s.roles.length === 1 ? "der Rolle" : "den Rollen"} ${s.roles.map((r) => `„${esc(r.name)}“`).join(", ")}`,
      standard: "aus der Standard-Rolle (keine Rolle vergeben)",
    }[s.source] || "";
    let head;
    if (s.effective.mode === "alle") head = '<span class="badge badge-ok">✓ Alle Kunden</span>';
    else if (!s.effective.customers.length) head = '<span class="badge badge-danger">✕ Kein Kunde</span>';
    else head = `<span class="badge badge-warn">Nur ${s.effective.customers.length} ${s.effective.customers.length === 1 ? "Kunde" : "Kunden"}</span>`;
    const names = s.effective.mode === "beschraenkt"
      ? s.effective.customers.map((id) => esc(nameOf(catalog, "customer", id) || `nicht auffindbar (${id})`))
      : [];
    const list = names.length
      ? `<details class="fold"><summary>Welche Kunden?</summary><ul>${names.slice(0, 200).map((n) => `<li>${n}</li>`).join("")}${names.length > 200 ? `<li>… und ${names.length - 200} weitere</li>` : ""}</ul></details>`
      : "";
    const opened = s.openedBy && s.openedBy.length
      ? `<div class="callout callout-warn" role="note">! Eine Rolle ist auf Kunden beschränkt, aber ${s.openedBy.length === 1 ? "die Rolle" : "die Rollen"} ${s.openedBy.map((n) => `„${esc(n)}“`).join(", ")} ${s.openedBy.length === 1 ? "hat" : "haben"} keinen Kundenkreis und ${s.openedBy.length === 1 ? "öffnet" : "öffnen"} damit alle Kunden. Rollen addieren sich.</div>`
      : "";
    const uid = s.source === "uid-abweichung"
      ? '<div class="callout callout-warn" role="note">! Die Einstellung wurde für ein früheres Konto mit demselben Namen gespeichert. Bis sie neu gespeichert wird, sieht dieser Benutzer keinen Kunden.</div>'
      : "";
    const renamed = s.source === "umbenannt"
      ? `<div class="callout callout-warn" role="note">! Konto umbenannt: Die Einstellung wurde unter dem früheren Namen „${esc(s.renamedFrom || "")}“ gespeichert und gilt weiter. Rollen hängen am Namen — bitte unter dem neuen Namen neu vergeben.</div>`
      : "";
    const mirror = s.mirror && s.mirror.expired && s.effective.mode === "beschraenkt"
      ? '<div class="callout callout-warn" role="note">! Der letzte Abgleich mit dem Kundenstamm ist älter als 24 Stunden. Kundengruppen zählen deshalb gerade nicht — nur einzeln zugewiesene Kunden sind sichtbar.</div>'
      : s.mirror && s.mirror.error && s.effective.mode === "beschraenkt"
        ? `<p class="hint">Kundengruppen nach dem letzten Abgleich${s.mirror.at ? "" : " (noch keiner gelungen: Gruppen zählen nicht)"}; Kundenstamm gerade nicht erreichbar.</p>`
        : "";
    return `<div class="scope-effective stack"><p><strong>Wirksam:</strong> ${head} <span class="muted">${from}</span></p>${renamed}${opened}${uid}${missingHtml(s.missing)}${mirror}${list}</div>`;
  }

  window.settingsScopes = { load, editorHtml, wire, effectiveHtml, missingHtml, openedForHtml, chipsHtml, optionsHtml };
})();
