// Übergabe aus dem Assistenten (Paket P5): was der Editor „Neuen Eintrag erfassen“ aus der Adresse
// `/?from=…&title=…&text=…&customer=…&ticket=…` übernimmt. Reine Abbildung von
// stackHandoff.read() (shared/handoff.js) auf den Rohtext des Editors, ohne DOM — in Node
// testbar. Befüllt wird nur; gestrukturiert und gespeichert wird erst nach den Klicks des Menschen.
(function (root) {
  "use strict";

  // null, wenn die Adresse keine Übergabe ist (kein gültiges from).
  function fromHandoff(h) {
    if (!h || !h.from) return null;
    const v = h.values || {};
    // Der Rohtext ist die Eingabe für „Strukturieren lassen“: Titelzeile (mit Ticketbezug), dann Text.
    const first = v.ticket && v.title ? `Aus Ticket #${v.ticket}: ${v.title}` : v.title || (v.ticket ? `Aus Ticket #${v.ticket}` : "");
    return {
      title: v.title || "",
      rawText: [first, v.text || ""].filter(Boolean).join("\n\n"),
      customer: v.customer || "",
      fromTicket: v.ticket || "",
      from: h.from,
    };
  }

  const api = { fromHandoff };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.stackHandoffPrefill = api;
})(typeof window !== "undefined" ? window : globalThis);
