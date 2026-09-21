// Zeilenweiser Textvergleich für die Versionshistorie der Kundendokumente.
//
// Auch hier kein fremdes Paket (CSP `script-src 'self'`, siehe markdown.js). Der Bedarf ist
// überschaubar: "was stand vorher drin, was steht jetzt drin" bei zwei Fassungen desselben
// Dokuments — also ein klassischer LCS-Diff über ganze Zeilen.
//
// Größenbegrenzung: die LCS-Matrix ist O(n·m). Zwei Fassungen eines Kundendokuments sind einige
// hundert Zeilen; darüber hinaus (jemand fügt einen Logauszug ein) wird nicht mehr gerechnet,
// sondern ehrlich "zu groß für den Vergleich" gemeldet, statt den Browser einzufrieren.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DokuDiff = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MAX_LINES = 1200;

  function toLines(text) {
    if (text === null || text === undefined || text === "") return [];
    return String(text).replace(/\r\n?/g, "\n").split("\n");
  }

  // Ergebnis: [{ type: "gleich" | "neu" | "weg", text, oldLine, newLine }]
  // oldLine/newLine sind 1-basierte Zeilennummern oder null — die Anzeige stellt sie neben die
  // Zeile, damit man eine Änderung im Editor wiederfindet.
  function diffLines(oldText, newText) {
    const a = toLines(oldText);
    const b = toLines(newText);

    if (a.length > MAX_LINES || b.length > MAX_LINES) {
      return { tooLarge: true, rows: [], stats: { added: 0, removed: 0, unchanged: 0 } };
    }

    // Gemeinsame Anfänge und Enden kosten nichts und schrumpfen die Matrix meist drastisch.
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA--;
      endB--;
    }

    const midA = a.slice(start, endA);
    const midB = b.slice(start, endB);

    // LCS-Länge als Matrix (n+1)×(m+1), dann rückwärts durchlaufen.
    const n = midA.length;
    const m = midB.length;
    const lcs = [];
    for (let i = 0; i <= n; i++) lcs.push(new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i][j] = midA[i] === midB[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }

    const rows = [];
    for (let k = 0; k < start; k++) rows.push({ type: "gleich", text: a[k], oldLine: k + 1, newLine: k + 1 });

    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        rows.push({ type: "gleich", text: midA[i], oldLine: start + i + 1, newLine: start + j + 1 });
        i++;
        j++;
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
        rows.push({ type: "weg", text: midA[i], oldLine: start + i + 1, newLine: null });
        i++;
      } else {
        rows.push({ type: "neu", text: midB[j], oldLine: null, newLine: start + j + 1 });
        j++;
      }
    }
    while (i < n) rows.push({ type: "weg", text: midA[i], oldLine: start + i++ + 1, newLine: null });
    while (j < m) rows.push({ type: "neu", text: midB[j], oldLine: null, newLine: start + j++ + 1 });

    for (let k = 0; k < a.length - endA; k++) {
      rows.push({ type: "gleich", text: a[endA + k], oldLine: endA + k + 1, newLine: endB + k + 1 });
    }

    const stats = { added: 0, removed: 0, unchanged: 0 };
    for (const r of rows) {
      if (r.type === "neu") stats.added++;
      else if (r.type === "weg") stats.removed++;
      else stats.unchanged++;
    }
    return { tooLarge: false, rows, stats };
  }

  // Nur die geänderten Stellen mit etwas Kontext — eine Historie soll den Unterschied zeigen,
  // nicht das ganze Dokument noch einmal. `context` unveränderte Zeilen vor und nach jedem Block;
  // ausgelassene Bereiche kommen als { type: "luecke", count } zurück.
  function collapse(rows, context) {
    const ctx = Number.isInteger(context) ? Math.max(0, context) : 2;
    const keep = new Array(rows.length).fill(false);
    rows.forEach((r, idx) => {
      if (r.type === "gleich") return;
      for (let k = Math.max(0, idx - ctx); k <= Math.min(rows.length - 1, idx + ctx); k++) keep[k] = true;
    });
    const out = [];
    let skipped = 0;
    rows.forEach((r, idx) => {
      if (keep[idx]) {
        if (skipped > 0) {
          out.push({ type: "luecke", count: skipped });
          skipped = 0;
        }
        out.push(r);
      } else {
        skipped++;
      }
    });
    if (skipped > 0) out.push({ type: "luecke", count: skipped });
    return out;
  }

  // Eine kurze Zusammenfassung für die Änderungszusammenfassung eines Speichervorgangs, wenn der
  // Benutzer selbst keine eingetippt hat ("3 Zeilen ergänzt, 1 entfernt").
  function summarize(stats) {
    const parts = [];
    if (stats.added) parts.push(`${stats.added} Zeile${stats.added === 1 ? "" : "n"} ergänzt`);
    if (stats.removed) parts.push(`${stats.removed} Zeile${stats.removed === 1 ? "" : "n"} entfernt`);
    return parts.length ? parts.join(", ") : "keine Textänderung";
  }

  return { diffLines, collapse, summarize, MAX_LINES };
});
