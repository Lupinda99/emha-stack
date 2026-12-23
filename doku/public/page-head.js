// page-head.js — EIN Kopf für jede Ansicht der Arbeitsfläche (Design-Welle 3, DK-02/DK-06).
//
// Vorher baute jede Ansicht ihren eigenen `.view-header` (großer Kopf, `.crumb`, Titel ganz verschieden) und
// Rahmen-Funktionen (withRmmTabs, withRmmAdmin, withDokuSettings, withCustomerTabs) bogen ihn nach dem Rendern
// per DOM-Umschreibung zurecht. Jetzt baut jede Ansicht ihren Kopf über pageHeadHtml; die Rahmen setzen nur noch
// die Reiter darunter ein.
//
//   pageHeadHtml({
//     crumbs,      // [["Kunden", "#/kunden"], ["MoLe GmbH", "#/kunden/3"], "Geräte"] — der LETZTE Eintrag ist immer die
//                  // aktuelle Seite (aria-current), auch wenn er ein Ziel trägt; fehlt crumbs, steht nur der Titel
//     title,       // H1 als Text (wird maskiert) …
//     titleHtml,   // … oder fertiges Markup (Symbol + Name); der Text für den Tab-Titel kommt dann aus viewTitle
//     viewTitle,   // data-view-title an der H1 (Tab-Titel, wenn die H1 allein die Ansicht nicht nennt)
//     icon,        // Markup des Symbols links vom Titel (stackIcon.svg …); iconTitle = sein Tooltip (Gerätetyp)
//     lineHtml,    // Markup hinter der H1 in der Titelzeile (Nummer, Stern, Schnellsymbole)
//     intro,       // Einleitung als Text — oder introHtml als Markup (Links, Fettdruck)
//     statusHtml,  // Statuszeile unter der Einleitung (<p class="page-status">)
//     belowHtml,   // weiteres Markup unter Einleitung/Status innerhalb des Titelblocks (Verknüpft-Chip)
//     actions,     // Markup rechts: höchstens EIN Hauptknopf (.btn-primary), dahinter das Mehr-Menü
//     stripe,      // Zustandsklasse (st-crit …) für den Streifen links am Titel
//     cls, attrs   // zusätzliche Klassen / Attribute am Kopf (z. B. 'no-print', 'data-dp-key="…"')
//     h1Attrs      // Attribute an der H1 (z. B. 'id="doc-heading"')
//     actionsCls   // zusätzliche Klasse am Aktionsplatz ('no-print')
//     actionsId    // id am Aktionsplatz, wenn ein Skript ihn nach dem Zeichnen füllt (#asset-page-actions)
//   }) → String
//
// Reine Funktion ohne DOM (Test: page-head.test.js; im Browser window.dokuPageHead, in Node module.exports).
(function (root) {
  "use strict";

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const SEP = '<span aria-hidden="true">›</span>';

  function crumbsHtml(crumbs, title) {
    const list = (crumbs && crumbs.length ? crumbs : [title || ""]).filter((c) => c != null && c !== "");
    return list.map((c, i) => {
      const [label, href] = Array.isArray(c) ? c : [c, null];
      const last = i === list.length - 1;
      if (last || !href) return `<span aria-current="page">${esc(label)}</span>`;
      return `<a href="${esc(href)}">${esc(label)}</a>`;
    }).join(SEP);
  }

  // Lange Einleitungen (Regelseiten der RMM-Einstellungen: bis zu sieben Zeilen) schoben den Inhalt aus dem Bild. Ab FOLD_FROM Zeichen
  // steht nur der erste Satz da, der Rest hinter „Mehr dazu“ (2026-12-23). Nichts geht verloren: der Text bleibt im Markup.
  // Geteilt wird nur an einem echten Satzende (Punkt nach einem Wort ab drei Buchstaben, danach ein Großbuchstabe oder ein Tag –
  // nicht in „z. B.“) und nur, wenn der erste Teil in sich geschlossenes Markup ist. Den Knopf bedient app.js (data-intro-more).
  const FOLD_FROM = 170;
  const SENTENCE_END = /[\p{L}\d“)%]{3,}(?:<\/[a-z]+>)*[.!?](?:<\/[a-z]+>)*\s+(?=[\p{Lu}„<])/gu;
  const plainText = (html) => html.replace(/<[^>]*>/g, "");
  function foldIntro(html) {
    const s = String(html || "").trim();
    if (plainText(s).replace(/\s+/g, " ").length < FOLD_FROM) return s;
    for (const m of s.matchAll(SENTENCE_END)) {
      const end = m.index + m[0].length;
      const first = s.slice(0, end).trimEnd();
      const rest = s.slice(end);
      const opened = (first.match(/<[a-z][^>]*>/g) || []).filter((t) => !/^<(?:br|img|input)\b|\/>$/.test(t)).length;
      const closed = (first.match(/<\/[a-z]+>/g) || []).length;
      if (opened !== closed) continue;
      if (plainText(rest).trim().length < 60) return s;
      return `${first} <button type="button" class="intro-more" data-intro-more aria-expanded="false">Mehr dazu</button><span class="intro-rest" hidden> ${rest}</span>`;
    }
    return s;
  }

  function pageHeadHtml(o = {}) {
    const title = o.title != null ? o.title : "";
    const h1Inner = o.titleHtml != null ? o.titleHtml : esc(title);
    const viewTitle = o.viewTitle ? ` data-view-title="${esc(o.viewTitle)}"` : "";
    const intro = foldIntro(o.introHtml != null ? o.introHtml : o.intro ? esc(o.intro) : "");
    const cls = ["view-header", "page-head", o.cls].filter(Boolean).join(" ");
    return `<div class="${cls}"${o.attrs ? ` ${o.attrs}` : ""}>
    <nav class="page-crumbs" aria-label="Pfad">${crumbsHtml(o.crumbs, title)}</nav>
    <div class="page-title-row">
      <div class="page-title${o.stripe ? ` has-stripe ${esc(o.stripe)}` : ""}">${o.icon ? `<span class="page-icon"${o.iconTitle ? ` title="${esc(o.iconTitle)}"` : ""}>${o.icon}</span>` : ""}
        <div>
          <div class="page-title-line"><h1${o.h1Attrs ? ` ${o.h1Attrs}` : ""}${viewTitle}>${h1Inner}</h1>${o.lineHtml || ""}</div>
          ${intro ? `<p class="page-intro">${intro}</p>` : ""}${o.statusHtml ? `<p class="page-status">${o.statusHtml}</p>` : ""}${o.belowHtml || ""}
        </div>
      </div>
      <div class="page-actions${o.actionsCls ? ` ${esc(o.actionsCls)}` : ""}"${o.actionsId ? ` id="${esc(o.actionsId)}"` : ""}>${o.actions || ""}</div>
    </div>
  </div>`;
  }

  // Kopf einer Ansicht, die im Kundenrahmen (customer-tabs-ui.js) sitzt: der Rahmen setzt statt seiner den Kundenkopf
  // (H1 = Kundenname) ein und übernimmt Titel, Einleitung und die Aktionen, die er kennt (.is-embedded). Der Pfad
  // ist der Titel allein — er wird nie angezeigt.
  function customerSlotHtml(o = {}) {
    return pageHeadHtml({ ...o, crumbs: [o.title || ""], cls: [o.cls, "is-embedded"].filter(Boolean).join(" ") });
  }

  const api = { pageHeadHtml, crumbsHtml, customerSlotHtml, foldIntro };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuPageHead = api;
})(typeof window !== "undefined" ? window : globalThis);

// Klassisches Skript: die Funktion steht global, wie escapeHtml & Co. in app.js.
if (typeof window !== "undefined") { window.pageHeadHtml = window.dokuPageHead.pageHeadHtml; window.customerSlotHtml = window.dokuPageHead.customerSlotHtml; }
