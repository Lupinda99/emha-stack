// Fristen-Zentrale der Kundenakte (Paket P17 fristen): Darstellung der Fristen aus allen Modulen
// (doku, status, tickets, emergency) als eine Tabelle, dazu die Kennzahl „Fristen ≤ 30 Tage".
//
// Reine Funktionen ohne DOM, damit sie im Browser (window.customersFristen) UND in node --test laufen
// (wie kpi.js). Zustand steht immer als Wort UND Zeichen: „✕ überfällig seit 3 Tagen", „! in 10 Tagen" —
// die Farbe kommt nur dazu. Texte aus fremden Apps werden maskiert, Links nur als echte Adresse
// (ohne Adresse bleibt der Titel Text, nie ein toter Link).
(function (root) {
  "use strict";

  const KIND_LABELS = {
    contract: "Vertrag",
    license: "Lizenz",
    credential: "Zugang",
    asset: "Asset",
    m365: "Microsoft 365",
    warranty: "Garantie",
    rackcheck: "Schrankprüfung",
    domain: "Domain",
    certificate: "Zertifikat",
    review: "Notfallkarte",
    validity: "Notfallhandbuch",
    exercise: "Notfallübung",
  };
  // Reihenfolge im Art-Filter.
  const KIND_ORDER = Object.keys(KIND_LABELS);
  const RANGES = [30, 90, 365];

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  function kindLabel(kind) {
    return KIND_LABELS[kind] || "Frist";
  }

  function dueWord(daysLeft) {
    if (!Number.isInteger(daysLeft)) return "—";
    if (daysLeft < 0) return daysLeft === -1 ? "überfällig seit 1 Tag" : `überfällig seit ${-daysLeft} Tagen`;
    if (daysLeft === 0) return "heute";
    if (daysLeft === 1) return "morgen";
    return `in ${daysLeft} Tagen`;
  }

  function germanDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    return m ? `${m[3]}.${m[2]}.${m[1]}` : esc(iso || "—");
  }

  // Zeichen + Wort je Schwere. Hinweis (info) bekommt nur das Wort: er ist keine Handlungsaufforderung.
  function dueHtml(item) {
    const word = esc(dueWord(item.daysLeft));
    if (item.severity === "critical") return `<span class="st-text st-crit"><span aria-hidden="true">✕</span> ${word}</span>`;
    if (item.severity === "warning") return `<span class="st-text st-warn"><span aria-hidden="true">!</span> ${word}</span>`;
    return `<span>${word}</span>`;
  }

  function filterItems(items, { kind = "", days = 90 } = {}) {
    return (Array.isArray(items) ? items : []).filter((i) => (!kind || i.kind === kind) && i.daysLeft <= days);
  }

  // „fällig ≤ n Tage": überfällige zählen mit (sie sind erst recht fällig).
  function countDue(items, days = 30) {
    return (Array.isArray(items) ? items : []).filter((i) => i.daysLeft <= days).length;
  }

  // Die tatsächlich vorkommenden Arten in fester Reihenfolge, für den Art-Filter.
  function kindsOf(items) {
    const present = new Set((Array.isArray(items) ? items : []).map((i) => i.kind));
    return KIND_ORDER.filter((k) => present.has(k));
  }

  function rowHtml(item) {
    const title = esc(item.title);
    const link = item.url ? `<a class="row-link" href="${esc(item.url)}">${title}</a>` : `<span>${title}</span>`;
    const where = item.moduleLabel ? ` <span class="muted small">· ${esc(item.moduleLabel)}</span>` : "";
    const menu = typeof window !== "undefined" && window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${item.title}`) : "";
    return `<tr data-kind="${esc(item.kind)}">
      <td data-label="Art">${esc(kindLabel(item.kind))}</td>
      <td data-label="Titel" data-card="title">${link}${where}</td>
      <td data-label="Fällig" class="mono">${germanDay(item.due)}</td>
      <td data-label="Resttage">${dueHtml(item)}</td>
      <td class="row-menu-cell no-print">${menu}</td>
    </tr>`;
  }

  function tableHtml(items) {
    return `<div class="table-wrap"><table class="data-table is-compact is-cards">
      <caption class="sr-only">Fristen dieses Kunden aus allen Apps, nach Fälligkeit sortiert</caption>
      <thead><tr><th scope="col">Art</th><th scope="col">Titel</th><th scope="col">Fällig</th><th scope="col">Resttage</th><th scope="col" class="row-menu-cell no-print"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${(Array.isArray(items) ? items : []).map(rowHtml).join("")}</tbody>
    </table></div>`;
  }

  function degradedText(degraded) {
    const names = (Array.isArray(degraded) ? degraded : []).map((d) => d.label || d.module).filter(Boolean);
    return names.length ? `${names.join(", ")} ${names.length === 1 ? "ist" : "sind"} nicht erreichbar — die Liste ist nicht vollständig.` : "";
  }

  function emptyHtml({ days = 90, degraded = [] } = {}) {
    const note = degradedText(degraded);
    return `<div class="empty-state"><p>Keine Fristen in den nächsten ${days} Tagen.</p>${note ? `<p class="muted">${esc(note)}</p>` : ""}</div>`;
  }

  // Kachel „auf einen Blick" im Format von kpi.js (Zustand als Zeichen UND Wort).
  function kpiTile({ due30 = 0, overdue = 0, degraded = [], total = 0 } = {}) {
    const partial = Array.isArray(degraded) && degraded.length > 0;
    const names = partial ? degraded.map((d) => d.label || d.module).join(", ") : "";
    let state = "ok";
    let sign = "✓";
    let sub = "keine Frist in den nächsten 30 Tagen";
    if (due30 > 0) {
      state = overdue > 0 ? "crit" : "warn";
      sign = "";
      sub = overdue > 0 ? `${overdue} überfällig, fällig in den nächsten 30 Tagen` : "fällig in den nächsten 30 Tagen";
    }
    if (partial) {
      if (due30 === 0) { state = "none"; sign = "–"; }
      sub = `${sub} · nicht vollständig (${names} nicht erreichbar)`;
    }
    return { key: "fristen", label: "Fristen ≤ 30 Tage", url: null, state, sign, value: String(due30), sub, total };
  }

  const api = { KIND_LABELS, KIND_ORDER, RANGES, kindLabel, dueWord, dueHtml, filterItems, countDue, kindsOf, rowHtml, tableHtml, emptyHtml, degradedText, kpiTile };
  root.customersFristen = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
