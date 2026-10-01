// Übergabe aus dem Assistenten (Paket P5): was die Etikettenerstellung aus der Adresse
// `/?from=…&customer=…&device=…` bzw. `/?from=…&title=…&text=…` übernimmt. Reine Abbildung von
// stackHandoff.read() (shared/handoff.js), ohne DOM — in Node testbar. Befüllt wird nur; erzeugt
// und gedruckt wird erst nach dem Klick des Menschen.
//   mode "doku": Kunde + Gerät → das Gerät aus der Dokumentation übernehmen („Aus doku übernehmen“)
//   mode "text": Aufdruck und Zusatzzeile → eine Zeile im Asset-Label
//   mode "none": nur geöffnet, nichts vorbefüllt (kein Hinweis „Vorbefüllt“)
(function (root) {
  "use strict";

  function fromHandoff(h) {
    if (!h || !h.from) return null;
    const v = h.values || {};
    if (v.customer && v.device) return { mode: "doku", centralId: v.customer, deviceKeys: [v.device], from: h.from };
    if (v.title || v.text) return { mode: "text", title: v.title || "", subtitle: v.text || "", from: h.from };
    return { mode: "none", from: h.from };
  }

  const api = { fromHandoff };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined") root.stackHandoffPrefill = api;
})(typeof window !== "undefined" ? window : globalThis);
