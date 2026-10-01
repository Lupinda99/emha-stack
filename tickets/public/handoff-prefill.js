// Übergabe aus dem Assistenten (Paket P5): was das Formular „Ticket anlegen“ aus der Adresse
// `#/new?from=…&title=…&text=…&customer=…&device=…` übernimmt. Reine Abbildung von
// stackHandoff.read() (shared/handoff.js) auf die Felder dieser App, ohne DOM — deshalb in Node
// testbar. Befüllt wird nur; angelegt wird das Ticket erst mit dem Klick des Menschen.
(function (root) {
  "use strict";

  // null, wenn die Adresse keine Übergabe ist (kein gültiges from).
  function fromHandoff(h) {
    if (!h || !h.from) return null;
    const v = h.values || {};
    return {
      title: v.title || "",
      description: v.text || "",
      customer: v.customer || "",
      device: v.device || "",
      from: h.from,
    };
  }

  // Hinweiszeile im Dialog (dieselbe Form wie „Vorbelegt aus …“ bei Monitoring-Links).
  // `label` kommt von stackHandoff.sourceLabel, `escape` ist escapeHtml der App.
  function noticeHtml(label, escape) {
    return `<p class="callout" role="status" data-handoff-notice>Vorbefüllt aus <strong>${escape(label)}</strong>. Bitte prüfen und ergänzen — angelegt wird das Ticket erst mit „Ticket anlegen“.</p>`;
  }

  const api = { fromHandoff, noticeHtml };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.stackHandoffPrefill = api;
})(typeof window !== "undefined" ? window : globalThis);
