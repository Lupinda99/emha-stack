// Gemeinsame Fokusbehandlung für alles, was über der Seite liegt: Dialog, Sidepanel, Sheet,
// Command Palette.
//
// Warum als gemeinsame Datei: dasselbe Muster stand im Bestand mehrfach nebeneinander
// (know/public/app.js:632-659 `getFocusable`/`makeDialogKeydownHandler`, dazu eigene Varianten in
// tickets, customers, runbooks, emergency, doku, pass, convert) — und in `status` gar nicht, mit dem
// Ergebnis, dass dessen Dialoge weder ARIA noch Fokusrückgabe haben. Ein Muster, das siebenmal
// abgeschrieben wird, ist eine fehlende Bibliothek.
//
// Was eine Fokusfalle leisten muss, in drei Punkten:
//   1. Tab und Shift+Tab laufen im Rahmen des Dialogs im Kreis — sonst landet der Tastaturnutzer
//      hinter dem Dialog in einer Seite, die er optisch gar nicht sieht.
//   2. Escape schließt und der Fokus geht an das Element zurück, das geöffnet hat. Ohne Rückgabe
//      fällt der Fokus auf <body>, und der nächste Tabulatorschritt beginnt wieder ganz oben.
//   3. Der Fokus muss beim Öffnen INS Panel. Das macht der Aufrufer, weil nur er weiß, was das
//      sinnvolle erste Element ist (Eingabefeld, nicht der Schließen-Knopf).
//
// Benutzung:
//   window.stackDialog.trap(panelEl, { onClose: () => closeIt() });   // beim Öffnen
//   window.stackDialog.release();                                    // beim Schließen
// `release()` gibt den Fokus selbst zurück; `onClose` wird bei Escape aufgerufen und soll das
// Panel schließen (und dabei seinerseits `release()` rufen — doppeltes release ist wirkungslos).
//
// Bewusst eine Ebene, kein Stapel: zwei gleichzeitig offene modale Ebenen sind in diesem Stack
// nirgends vorgesehen und wären auch für den Bediener eine Sackgasse. Ein `trap()` auf ein zweites
// Panel löst deshalb das erste sauber ab, statt zwei Handler nebeneinander laufen zu lassen.
(function () {
  const FOCUSABLE =
    'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), ' +
    'select:not([disabled]), [tabindex]:not([tabindex="-1"])';

  // offsetParent === null filtert alles heraus, was gerade nicht sichtbar ist (display:none,
  // .hidden, ein eingeklappter Abschnitt). Ohne diesen Filter springt der Fokus in Elemente, die
  // niemand sieht, und die Falle wirkt wie ein Hänger. Ausnahme position:fixed — dort ist
  // offsetParent auch bei sichtbaren Elementen null, deshalb die zweite Bedingung.
  function getFocusable(container) {
    if (!container) return [];
    return Array.from(container.querySelectorAll(FOCUSABLE)).filter(
      (el) => el.offsetParent !== null || getComputedStyle(el).position === "fixed"
    );
  }

  let active = null; // { container, onClose, previouslyFocused, handler }

  function onKeydown(ev) {
    if (!active) return;
    // Schon behandelt (z. B. Esc schließt nur die Vorschlagsliste eines Feldes, combobox.js).
    if (ev.defaultPrevented) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      const onClose = active.onClose;
      if (typeof onClose === "function") onClose();
      else release();
      return;
    }
    if (ev.key !== "Tab") return;
    const focusable = getFocusable(active.container);
    if (focusable.length === 0) {
      // Ein Panel ohne bedienbares Element darf den Tabulator trotzdem nicht nach hinten lassen.
      ev.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    // Steht der Fokus (noch) außerhalb — etwa weil der Aufrufer ihn nicht gesetzt hat oder ein
    // Klick daneben ging —, holt ihn der nächste Tabulatorschritt herein statt hinauszulassen.
    if (!active.container.contains(document.activeElement)) {
      ev.preventDefault();
      (ev.shiftKey ? last : first).focus();
      return;
    }
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  }

  // options.returnFocusTo: das Element, an das der Fokus beim Schließen
  // zurückgeht. Ohne Angabe das, was gerade den Fokus hat. Die Angabe ist nötig,
  // sobald der Aufrufer den Fokus schon ins Panel gesetzt hat, bevor er trap()
  // ruft (oder trap() asynchron ruft, etwa weil diese Datei erst nachgeladen
  // wird) — sonst merkt sich die Falle ein Element IM Panel, und beim Schließen
  // fällt der Fokus auf <body> statt auf den Öffner.
  function trap(container, options) {
    if (!container) return;
    if (active) release({ restoreFocus: false });
    const wanted = options && options.returnFocusTo;
    active = {
      container,
      onClose: options && options.onClose,
      previouslyFocused: wanted && document.contains(wanted) ? wanted : document.activeElement,
    };
    // capture: true, damit die Falle vor den Escape-Handlern der App greift — sonst schließt eine
    // App-eigene Escape-Behandlung eine Ebene mit, die der Nutzer gar nicht gemeint hat.
    document.addEventListener("keydown", onKeydown, true);
  }

  function release(options) {
    if (!active) return;
    const restore = !options || options.restoreFocus !== false;
    const target = active.previouslyFocused;
    document.removeEventListener("keydown", onKeydown, true);
    active = null;
    if (restore && target && document.contains(target) && typeof target.focus === "function") {
      target.focus();
    }
  }

  function isOpen() {
    return active !== null;
  }

  window.stackDialog = Object.freeze({ trap, release, getFocusable, isOpen });
})();
