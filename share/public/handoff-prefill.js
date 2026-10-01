// Übergabe aus dem Assistenten (Paket P5): was das Formular „Neue Freigabe“ aus der Adresse
// `/?from=…&title=…&customer=…&ticket=…` übernimmt. Reine Abbildung von stackHandoff.read()
// (shared/handoff.js) auf die Felder dieser App, ohne DOM — in Node testbar. Befüllt wird nur; die
// Freigabe entsteht erst mit dem Klick des Menschen, die Datei wählt er dort selbst.
// Achtung: `customer` und `ticket` bedeuten in share sonst „Liste filtern“ (Kundenstamm-Kachel,
// Ticketakte). Bei einer Übergabe will der Mensch anlegen, nicht filtern — der Aufrufer in app.js
// setzt die Filter deshalb zurück.
(function (root) {
  "use strict";

  // null, wenn die Adresse keine Übergabe ist (kein gültiges from).
  function fromHandoff(h) {
    if (!h || !h.from) return null;
    const v = h.values || {};
    return { title: v.title || "", customerCentralId: v.customer || "", ticketNumber: v.ticket || "", from: h.from };
  }

  const api = { fromHandoff };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.stackHandoffPrefill = api;
})(typeof window !== "undefined" ? window : globalThis);
