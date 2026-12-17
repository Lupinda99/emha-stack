// Formular-Raster für alle Dialoge (2026-09-29, Nutzerwunsch „weg von schmalen, langen Listen").
// Seit dem Abend desselben Tages Standard überall: Dialoge, Seitenpanels UND Seitenformulare.
// Jedes Formular mit fünf oder mehr Feldern bekommt die Klasse .form-grid (tokens.css: Felder
// nebeneinander, Dialog/Panel breit; das Raster passt sich der Breite an, in schmalen Spalten
// bleibt es eine Spalte). Such- und Filterleisten bleiben, wie sie sind (siehe SKIP). Viele ältere Dialoge — vor allem in
// doku — schreiben ihre Felder als nackte Folge <label for="x">…</label><input id="x">
// <p class="hint">…</p> ohne Hülle; genau diese Folgen fasst das Skript vorher zu
// <div class="field"> zusammen. Alles andere (Überschriften, Gruppen, Schalter, Knöpfe) bleibt.
//
// Ebenso <label>Text <input></label> (Beschriftung um das Feld): wird selbst ein .field. Kurze
// Formulare (unter fünf Feldern) bleiben unverändert; <form data-form-layout="off"> schaltet ab. Knoten werden
// verschoben, nicht neu gebaut: ids, Werte und Klick-Handler bleiben.
//
// Geladen von app-shell.js (loadCommon). planFields() ist rein und in shared/form-layout.test.js
// geprüft.
(function (root) {
  "use strict";

  const MIN_FIELDS = 5;
  // Was nach der Eingabe noch zum Feld gehört: Hinweis, Fehler, Vorschau, kleine Zusatzzeile.
  const EXTRA = /^(hint|field-error|md-preview|muted)$/;

  // items: [{ tag, id, htmlFor, classes: [], containsIds: [], hiddenInput, wrapsControl }] — die
  // Kinder eines Formulars.
  // Ergebnis: Liste von [start, end] (inklusive), je eine künftige .field-Gruppe.
  const isExtra = (n) => n.tag === "datalist" || n.tag === "small" || n.classes.some((c) => EXTRA.test(c));

  function planFields(items) {
    const groups = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const plain = it.tag === "label" && !it.classes.includes("check") && !it.classes.includes("switch-line") && !it.classes.includes("field");
      // Beschriftung, die ihr Feld selbst umschließt: allein schon ein Feld (plus Zusatzzeilen).
      if (plain && it.wrapsControl) {
        let end = i;
        while (end + 1 < items.length && isExtra(items[end + 1])) end++;
        groups.push([i, end]);
        i = end;
        continue;
      }
      if (it.tag !== "label" || !it.htmlFor || it.classes.includes("check") || it.classes.includes("switch-line")) continue;
      // Versteckte Werteträger (z. B. das Originalfeld der Tag-Eingabe) zwischen Beschriftung und
      // sichtbarer Eingabe gehören mit ins Feld.
      let c = i + 1;
      while (items[c] && items[c].hiddenInput) c++;
      const ctrl = items[c];
      if (!ctrl || ctrl.tag === "label") continue;
      if (ctrl.classes.includes("field") || ctrl.classes.includes("actions") || ctrl.tag === "fieldset") continue;
      if (ctrl.id !== it.htmlFor && !ctrl.containsIds.includes(it.htmlFor)) continue;
      let end = c;
      while (end + 1 < items.length && isExtra(items[end + 1])) end++;
      groups.push([i, end]);
      i = end;
    }
    return groups;
  }

  const pure = { planFields, MIN_FIELDS };
  if (typeof module === "object" && module.exports) module.exports = pure;
  if (typeof document === "undefined") return;
  if (root.stackFormLayout) return;

  function describe(el) {
    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || "",
      htmlFor: el.tagName === "LABEL" ? el.htmlFor || "" : "",
      hiddenInput: el.tagName === "INPUT" && el.type === "hidden",
      classes: Array.from(el.classList),
      containsIds: el.tagName === "LABEL" ? [] : Array.from(el.querySelectorAll("[id]"), (n) => n.id),
      wrapsControl: el.tagName === "LABEL" && !!el.querySelector('select, textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"])'),
    };
  }

  function wrapGroups(container, kids, groups) {
    // Verschieben nimmt einem Feld den Fokus. Der Dialog hat ihn aber schon ins erste Feld gesetzt
    // (stackDialog.open), bevor dieser Beobachter läuft — danach stand er auf <body> (doku „Zugang
    // anlegen", „Gerät erfassen"). Also merken und zurückgeben.
    const focused = document.activeElement;
    const restore = focused && focused !== document.body && container.contains(focused) ? focused : null;
    for (const [start, end] of groups) {
      const wrap = document.createElement("div");
      wrap.className = "field";
      container.insertBefore(wrap, kids[start]);
      for (let i = start; i <= end; i++) wrap.appendChild(kids[i]);
    }
    if (restore && document.activeElement !== restore && restore.isConnected) restore.focus({ preventScroll: true });
  }

  // Such-, Filter- und Werkzeugleisten sind keine Eingabeformulare — nie ins Raster.
  const SKIP = '[role="search"], .toolbar, .filter-bar, .filters, .list-toolbar, .inline-form, .search-form';
  function layout(form) {
    if (form.dataset.formLayout) return; // schon erledigt oder data-form-layout="off"
    if (form.matches(SKIP) || form.closest("table, nav, .toolbar")) return;
    // Das Formular selbst und seine Bereiche (<fieldset>, z. B. „Identität“, „Zugang“ in doku):
    // in jedem werden die nackten Folgen gesucht, jeder Bereich mit zwei oder mehr Feldern wird
    // selbst ein Raster (über die volle Breite des Formulars).
    const containers = [form, ...form.querySelectorAll(":scope > fieldset")];
    const plans = containers.map((c) => {
      const kids = Array.from(c.children);
      return { c, kids, groups: planFields(kids.map(describe)) };
    });
    const added = plans.reduce((n, p) => n + p.groups.length, 0);
    // Felder insgesamt: vorhandene .field (auch in .field-row/.field-group) plus die neuen.
    // Zu kurz: noch nicht markieren — füllt ein Dialog sein Formular erst nach einem await, wird
    // bei der nächsten Änderung erneut geprüft.
    // Außerhalb von Dialogen zählen nur Felder, die das Raster wirklich anordnet (direkt im
    // Formular, in .field-row oder <fieldset>): ein Formular aus eigenen Bereichen (Karten,
    // .form-sections) behält sein Layout — dort setzt die App .form-grid an die Bereiche.
    const countSel = form.parentElement && form.parentElement.matches(".dialog-card") ? ".field"
      : ":scope > .field, :scope > .field-row > .field, :scope > fieldset > .field, :scope > fieldset > .field-row > .field";
    if (form.querySelectorAll(countSel).length + added < MIN_FIELDS) return;
    form.dataset.formLayout = "1";
    for (const p of plans) wrapGroups(p.c, p.kids, p.groups);
    form.classList.add("form-grid");
    for (const fs of form.querySelectorAll(":scope > fieldset")) {
      if (fs.querySelectorAll(":scope > .field, :scope > .field-row > .field").length >= 2) fs.classList.add("form-grid");
    }
  }

  const SEL = "form";
  function scan(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.matches(SEL)) layout(node);
    else if (node.parentElement) {
      // Felder, die ein schon eingehängtes Formular erst später bekommt (Dialog füllt nach await).
      const host = node.parentElement.closest(SEL);
      if (host) layout(host);
    }
    node.querySelectorAll(SEL).forEach(layout);
  }

  scan(document.body);
  new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach(scan);
  }).observe(document.body, { childList: true, subtree: true });

  root.stackFormLayout = Object.assign({ layout, scan }, pure);
})(typeof window !== "undefined" ? window : globalThis);
