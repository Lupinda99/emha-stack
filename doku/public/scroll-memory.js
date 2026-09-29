// Scrollposition der Ansichten (Nutzermeldung 2026-09-29: „nach einem Klick auf ein Gerät springt
// die Seite ganz nach oben"). Rein, ohne DOM — getestet in doku/scroll-memory.test.js; app.js
// verdrahtet es in route()/dispatchRoute().
//
// Jede Route baut ihre Ansicht neu (erst ein Ladezustand, dann der Inhalt). Dabei schrumpfte die
// Seite kurz auf den Ladezustand zusammen, und der Browser setzte die Position auf 0. Regel jetzt:
//   - Zurück/Vorwärts (der Verlaufseintrag trägt eine gemerkte Position): genau dorthin zurück.
//   - Neuer Eintrag innerhalb DERSELBEN Ansicht (anderes Gerät in Kunde › Geräte, anderer
//     Abschnitt der IT-Doku, andere Gruppe): Position halten.
//   - Sonst (andere Ansicht): nach oben, wie bei jedem Seitenwechsel.
(function (root) {
  // Die Ansicht einer Adresse: bei Kundenseiten Kunde + Reiter (#/kunden/1/geraete/5 und
  // #/kunden/1/geraete/7 sind dieselbe), sonst die ersten zwei Segmente (#/rmm/gruppen/3).
  function viewKey(hash) {
    const path = String(hash || "").replace(/^#/, "").split("?")[0];
    const parts = path.split("/").filter(Boolean);
    if (parts[0] === "kunden" && parts.length >= 2) return parts.slice(0, 3).join("/");
    return parts.slice(0, 2).join("/");
  }

  // prevHash: Adresse vor dem Wechsel (null beim ersten Laden); nextHash: neue Adresse;
  // savedY: im Verlaufseintrag gemerkte Position (Zahl) oder null; currentY: aktuelle Position.
  // Ergebnis: { mode: "restore" | "keep" | "top", y }.
  function scrollPlan({ prevHash, nextHash, savedY, currentY }) {
    if (typeof savedY === "number" && Number.isFinite(savedY) && savedY >= 0) return { mode: "restore", y: savedY };
    if (prevHash != null && viewKey(prevHash) === viewKey(nextHash)) return { mode: "keep", y: Math.max(0, Number(currentY) || 0) };
    return { mode: "top", y: 0 };
  }

  const api = { viewKey, scrollPlan };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuScrollMemory = api;
})(typeof window !== "undefined" ? window : globalThis);
