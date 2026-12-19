// Eintrags-Markdown (leichtgewichtig, kein Parser-Framework): **fett**, `code`, ```Codeblöcke```
// (mit Kopieren-Button in app.js verdrahtet, siehe .md-copy-btn), Pipe-Tabellen und
// ![Alt](attachment:ID)-Bilder, die auf bereits hochgeladene Anhänge zeigen. Dual-Modul wie
// diff.js/review.js -- Browser lädt es per <script>, node --test lädt es per require. server.js
// benutzt es nicht (Rendering ist reine Anzeige, passiert nur im Browser); der PDF-Export hat
// weiterhin seinen eigenen einfachen **fett**/`code`-Renderer in server.js und bekommt diese neuen
// Elemente (Tabellen/Bilder/Codeblöcke) bewusst nicht -- PDFKit hat keinen Tabellenlayoutmotor,
// das wäre ein eigenes, groesseres Vorhaben.
// Eigener Name statt "escapeHtml": app.js definiert (per <script>, kein Modul-Scope) selbst eine
// globale escapeHtml-Funktion -- eine zweite gleichnamige würde sie beim Laden stillschweigend
// überschreiben, funktional identisch, aber unnötig verwirrend.
function mdEscapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Reihenfolge wichtig: Bilder vor **fett**/`code`, damit deren Klammern/Sterne im Alt-Text nicht
// vorher schon als Formatierung verschluckt werden. attachmentUrlBase ist für die öffentliche
// Freigabeseite (server.js): dort zeigen Bilder auf /share/:token/attachments/:id statt auf das
// SSO-geschützte /api/attachments/:id/download, das ein anonymer Besucher nicht laden könnte.
function renderInlineMd(text, opts) {
  const attachmentUrlBase = (opts && opts.attachmentUrlBase) || "/api/attachments";
  let out = mdEscapeHtml(text);
  out = out.replace(/!\[([^\]]*)\]\(attachment:(\d+)\)/g, (m, alt, id) => `<img class="md-image" src="${attachmentUrlBase}/${id}/download" alt="${alt}" loading="lazy">`);
  out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/`([^`]+?)`/g, "<code>$1</code>");
  return out;
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line || "");
}

function parseTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

// Überschriften: "#" steht im gespeicherten Text, wird beim Rendern aber zu h2 abgestuft ("##" → h3,
// "###" und tiefer → h4): Der Eintragstitel ist selbst die Überschrift der Seite bzw. des Fensters, ein h1
// im Text würde die Gliederung sprengen. Der gespeicherte Inhalt bleibt unverändert (WB, Welle 5).
const MD_HEADING_RE = /^(#{1,6})[ \t]+(.+?)[ \t]*$/;
function mdHeadingLevel(hashes) {
  return Math.min(hashes.length + 1, 4);
}

function renderMarkdown(text, opts) {
  const lines = String(text || "").split("\n");
  const parts = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (/^```/.test(line.trim())) {
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        code.push(lines[i]);
        i++;
      }
      i++; // schließenden Zaun überspringen (falls vorhanden)
      parts.push(
        `<div class="md-codeblock"><button type="button" class="md-copy-btn">Kopieren</button><pre><code>${mdEscapeHtml(code.join("\n"))}</code></pre></div>`
      );
      continue;
    }

    if (line.includes("|") && isTableSeparator(lines[i + 1])) {
      const header = parseTableRow(line);
      let j = i + 2;
      const rows = [];
      while (j < lines.length && lines[j].trim() !== "" && lines[j].includes("|")) {
        rows.push(parseTableRow(lines[j]));
        j++;
      }
      const thead = `<thead><tr>${header.map((h) => `<th>${renderInlineMd(h, opts)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${renderInlineMd(c, opts)}</td>`).join("")}</tr>`).join("")}</tbody>`;
      parts.push(`<table class="md-table">${thead}${tbody}</table>`);
      i = j;
      continue;
    }

    if (line.trim() === "") {
      i++;
      continue;
    }

    const heading = MD_HEADING_RE.exec(line);
    if (heading) {
      const level = mdHeadingLevel(heading[1]);
      parts.push(`<h${level} class="md-heading${level > 2 ? " is-sub" : ""}">${renderInlineMd(heading[2].replace(/[ \t]+#+$/, ""), opts)}</h${level}>`);
      i++;
      continue;
    }

    const para = [];
    while (i < lines.length && lines[i].trim() !== "" && !/^```/.test(lines[i].trim()) && !(lines[i].includes("|") && isTableSeparator(lines[i + 1])) && !MD_HEADING_RE.test(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    parts.push(`<p>${para.map((l) => renderInlineMd(l, opts)).join("<br>")}</p>`);
  }
  return parts.join("\n");
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { mdEscapeHtml, renderInlineMd, renderMarkdown, mdHeadingLevel };
}
