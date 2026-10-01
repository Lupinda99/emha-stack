// Übergabe aus dem Assistenten (Paket P5): was der Dialog „Durchlauf anlegen“ aus der Adresse
// `#/runs/new?from=…&title=…&customer=…&device=…` übernimmt. Reine Abbildung von
// stackHandoff.read() (shared/handoff.js) auf die Felder dieser App, ohne DOM — in Node testbar.
// Befüllt wird nur; der Durchlauf startet erst mit dem Klick des Menschen auf „Anlegen“.
(function (root) {
  "use strict";

  // null, wenn die Adresse keine Übergabe ist (kein gültiges from).
  function fromHandoff(h) {
    if (!h || !h.from) return null;
    const v = h.values || {};
    return { subject: v.title || "", customer: v.customer || "", deviceKey: v.device || "", from: h.from };
  }

  const api = { fromHandoff };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.stackHandoffPrefill = api;
})(typeof window !== "undefined" ? window : globalThis);
