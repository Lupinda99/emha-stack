// script-category.js — Skripte nach Kategorie filtern und gruppieren (Paket rl-suche-bericht).
//
// Die Bibliothek der Vorlagen (#/rmm/skripte/bibliothek) filtert schon nach Kategorie; die eigene
// Skriptbibliothek (#/rmm/skripte) gruppierte nur, der Dialog „Skript ausführen" am Gerät zeigte eine
// flache Liste. Beide benutzen jetzt dieselbe Einordnung (rmm_scripts.category, Migration 023):
// leer heißt „Ohne Kategorie" und steht zuletzt. Reiner Teil ohne DOM (script-category.test.js).
"use strict";

(function (root) {
  const NONE = "Ohne Kategorie";

  const categoryOf = (s) => String((s && s.category) || "").trim() || NONE;

  // Eindeutig, alphabetisch (de), „Ohne Kategorie" zuletzt.
  function categories(list) {
    const set = new Set((list || []).map(categoryOf));
    const named = [...set].filter((c) => c !== NONE).sort((a, b) => a.localeCompare(b, "de"));
    return set.has(NONE) ? [...named, NONE] : named;
  }

  const byName = (a, b) => String((a && a.name) || "").localeCompare(String((b && b.name) || ""), "de");

  // [[Kategorie, [Skripte nach Name]]] in der Reihenfolge von categories().
  function groupByCategory(list) {
    return categories(list).map((cat) => [cat, (list || []).filter((s) => categoryOf(s) === cat).sort(byName)]);
  }

  function filterByCategory(list, category) {
    return category ? (list || []).filter((s) => categoryOf(s) === category) : list || [];
  }

  // Auswahlfeld „Kategorie"; leer, wenn es nur eine Kategorie gibt (dann wäre der Filter Rauschen).
  function categorySelectHtml(list, selected, esc) {
    const cats = categories(list);
    if (cats.length < 2) return "";
    return `<option value="">alle Kategorien</option>${cats.map((c) => `<option value="${esc(c)}"${c === selected ? " selected" : ""}>${esc(c)}</option>`).join("")}`;
  }

  // Optionen des Skript-Auswahlfelds. Ohne Kategorie-Filter und mit mindestens zwei Kategorien in
  // Gruppen (optgroup), sonst flach. label(s) liefert den Text einer Option.
  function scriptOptionsHtml(list, { selectedId = null, category = "", label, esc } = {}) {
    const shown = filterByCategory(list, category).slice().sort(byName);
    const opt = (s) => `<option value="${esc(s.id)}"${selectedId != null && String(selectedId) === String(s.id) ? " selected" : ""}>${esc(label(s))}</option>`;
    const head = `<option value="">– wählen –</option>`;
    if (category || categories(shown).length < 2) return head + shown.map(opt).join("");
    return head + groupByCategory(shown).map(([cat, items]) => `<optgroup label="${esc(cat)}">${items.map(opt).join("")}</optgroup>`).join("");
  }

  // Nach einem Wechsel der Kategorie bleibt die Auswahl nur, wenn das Skript dort liegt.
  function selectedStays(list, selectedId, category) {
    if (selectedId == null) return false;
    const s = (list || []).find((x) => String(x.id) === String(selectedId));
    return Boolean(s) && (!category || categoryOf(s) === category);
  }

  const api = { NONE, categoryOf, categories, groupByCategory, filterByCategory, categorySelectHtml, scriptOptionsHtml, selectedStays };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuScriptCategory = api;
})(typeof window !== "undefined" ? window : globalThis);
