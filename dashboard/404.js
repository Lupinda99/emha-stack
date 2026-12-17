// Fehlerseite (404.html): Die Kopfleiste kommt aus app-shell.js und markiert über data-apex den
// Bereich „Übersicht“ als aktuellen Ort (aria-current="page"). Auf einer Seite, die es nicht gibt,
// stimmt das nicht: der Ort ist keiner der Bereiche. Das Skript nimmt die Markierung zurück, auch
// wenn die Leiste sie später neu setzt (Neuaufbau nach dem Laden der Rechte, Handy-Menü beim Öffnen).
(function () {
  "use strict";
  function clear() {
    document.querySelectorAll('[aria-current="page"]').forEach((el) => el.removeAttribute("aria-current"));
  }
  clear();
  new MutationObserver(clear).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-current"] });
})();
