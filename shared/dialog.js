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

  // --- Rückfrage, Eingabe, Meldung (Ersatz für confirm/prompt/alert) -------------------------
  // Native Browser-Dialoge passen nicht zum Design, blockieren die ganze Seite (auch
  // Browser-Automatisierung) und lassen sich nicht gestalten. Diese drei liefern dasselbe im
  // Stil des Stacks, mit Fokusfalle und Escape:
  //   if (!(await stackDialog.confirm("Gerät löschen?"))) return;
  //   const name = await stackDialog.prompt("Name des Ordners:", { value: "neu" });  // null = Abbruch
  //   stackDialog.error(err.message);  stackDialog.warn("…");  stackDialog.notice("Gespeichert.");
  // confirm() erkennt zerstörerische Aktionen am Text (löschen, entfernen, sperren …) und macht den
  // Bestätigen-Knopf dann zum Gefahr-Knopf; über options lässt sich alles ausdrücklich setzen.
  const DANGER_RE = /lösch|entfern|sperr|widerruf|verwerf|papierkorb|quarantäne|neu starten|neu setzen|zusammenführen|ersetzen/i;
  // Beschriftung des Bestätigen-Knopfs aus dem Fragetext — „Löschen" statt eines nichtssagenden
  // „OK". Erste passende Zeile gewinnt; ohne Treffer „Bestätigen".
  const LABELS = [
    [/papierkorb/i, "In den Papierkorb"],
    [/lösch/i, "Löschen"],
    [/widerruf/i, "Widerrufen"],
    [/sperr/i, "Sperren"],
    [/quarantäne/i, "In Quarantäne"],
    [/verwerf/i, "Verwerfen"],
    [/entfern|aus dem katalog nehmen/i, "Entfernen"],
    [/neu starten/i, "Neu starten"],
    [/neu setzen/i, "Neu setzen"],
    [/zusammenführen/i, "Zusammenführen"],
    [/wiederherstell/i, "Wiederherstellen"],
    [/ausführen/i, "Ausführen"],
    [/anlegen/i, "Anlegen"],
    [/anhalten/i, "Anhalten"],
    [/hochladen/i, "Hochladen"],
  ];
  function labelFor(message) {
    const hit = LABELS.find(([re]) => re.test(String(message)));
    return hit ? hit[1] : "Bestätigen";
  }

  function esc(text) {
    const d = document.createElement("div");
    d.textContent = text == null ? "" : String(text);
    return d.innerHTML;
  }

  function openModal(html, onCancel) {
    const overlay = document.createElement("div");
    overlay.className = "overlay stack-modal";
    overlay.innerHTML = `<div class="dialog-card" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(overlay);
    const card = overlay.firstElementChild;
    const title = card.querySelector("h2");
    if (title) {
      title.id = "stack-modal-title-" + Date.now();
      card.setAttribute("aria-labelledby", title.id);
    }
    trap(card, { onClose: onCancel });
    overlay.addEventListener("mousedown", (ev) => {
      if (ev.target === overlay) onCancel();
    });
    return overlay;
  }

  function confirmDialog(message, options) {
    const o = options || {};
    const danger = o.danger !== undefined ? !!o.danger : DANGER_RE.test(String(message));
    return new Promise((resolve) => {
      let overlay = null;
      // Liegt schon ein Dialog der App offen, bekommt er nach der Rückfrage seine Fokusfalle
      // zurück (trap() kennt nur eine Ebene).
      const outer = active;
      const finish = (value) => {
        if (!overlay) return;
        overlay.remove();
        overlay = null;
        release();
        if (outer && document.contains(outer.container)) {
          trap(outer.container, { onClose: outer.onClose, returnFocusTo: outer.previouslyFocused });
        }
        resolve(value);
      };
      overlay = openModal(
        `<h2>${esc(o.title || "Bitte bestätigen")}</h2>
         <p class="stack-modal-text">${esc(message)}</p>
         <div class="actions">
           <button type="button" class="btn btn-ghost" data-act="no">${esc(o.cancelLabel || "Abbrechen")}</button>
           <button type="button" class="btn ${danger ? "btn-danger-solid" : "btn-primary"}" data-act="yes">${esc(o.confirmLabel || labelFor(message))}</button>
         </div>`,
        () => finish(false)
      );
      overlay.querySelector('[data-act="no"]').addEventListener("click", () => finish(false));
      overlay.querySelector('[data-act="yes"]').addEventListener("click", () => finish(true));
      // Bei zerstörerischen Aktionen liegt der Fokus auf „Abbrechen", damit ein versehentliches
      // Enter nichts löscht.
      overlay.querySelector(danger ? '[data-act="no"]' : '[data-act="yes"]').focus();
    });
  }

  function promptDialog(message, options) {
    const o = options || {};
    return new Promise((resolve) => {
      let overlay = null;
      // Liegt schon ein Dialog der App offen, bekommt er nach der Rückfrage seine Fokusfalle
      // zurück (trap() kennt nur eine Ebene).
      const outer = active;
      const finish = (value) => {
        if (!overlay) return;
        overlay.remove();
        overlay = null;
        release();
        if (outer && document.contains(outer.container)) {
          trap(outer.container, { onClose: outer.onClose, returnFocusTo: outer.previouslyFocused });
        }
        resolve(value);
      };
      overlay = openModal(
        `<h2>${esc(o.title || "Eingabe")}</h2>
         <form class="stack" novalidate>
           <div class="field">
             <label for="stack-modal-input" class="stack-modal-text">${esc(message)}</label>
             <input id="stack-modal-input" type="text" autocomplete="off" maxlength="${Number(o.maxLength) || 500}" value="${esc(o.value || "")}">
           </div>
           <p class="field-error" hidden></p>
           <div class="actions">
             <button type="button" class="btn btn-ghost" data-act="no">Abbrechen</button>
             <button type="submit" class="btn btn-primary">${esc(o.confirmLabel || "Übernehmen")}</button>
           </div>
         </form>`,
        () => finish(null)
      );
      const input = overlay.querySelector("input");
      overlay.querySelector('[data-act="no"]').addEventListener("click", () => finish(null));
      overlay.querySelector("form").addEventListener("submit", (ev) => {
        ev.preventDefault();
        const value = input.value.trim();
        if (!value && o.required !== false) {
          const err = overlay.querySelector(".field-error");
          err.textContent = "Bitte etwas eingeben.";
          err.hidden = false;
          input.focus();
          return;
        }
        finish(value);
      });
      input.focus();
      input.select();
    });
  }

  // Meldungen als Toast (shared/app-shell.js stellt die Region; ohne Shell eine eigene). Status nie
  // nur über die Farbe: Fehler tragen „✕", Warnungen „!". Fehler bleiben länger stehen.
  let ownRegion = null;
  function toastRegion() {
    let region = document.getElementById("toast-region");
    if (!region) {
      region = ownRegion || document.createElement("div");
      region.id = "toast-region";
      region.className = "toast-region";
      region.setAttribute("role", "status");
      region.setAttribute("aria-live", "polite");
      document.body.appendChild(region);
      ownRegion = region;
    }
    return region;
  }
  function show(message, variant) {
    const sign = variant === "danger" ? "✕ " : variant === "warn" ? "! " : "";
    const t = document.createElement("div");
    t.className = "toast toast-" + variant;
    t.textContent = sign + String(message == null ? "" : message);
    toastRegion().appendChild(t);
    setTimeout(() => t.remove(), variant === "danger" ? 10000 : 6000);
  }

  window.stackDialog = Object.freeze({
    trap, release, getFocusable, isOpen,
    confirm: confirmDialog,
    prompt: promptDialog,
    notice: (m) => show(m, "info"),
    warn: (m) => show(m, "warn"),
    error: (m) => show(m, "danger"),
  });
})();

// ----------------------------------------------------------------------------
// Pflichtfelder im gemeinsamen Fehlerstil (Durchklick 2026-12-07/08)
// ----------------------------------------------------------------------------
// Bei leerem Pflichtfeld zeigte der Browser seine eigene Sprechblase (in der Sprache des Browsers),
// weil die Prüfung vor dem submit-Ereignis greift. Hier wird das invalid-Ereignis abgefangen und die
// Meldung als Fehlerzeile direkt am betroffenen Feld gezeigt — in langen Dialogen läge eine Zeile am
// Formularende außerhalb des Sichtbereichs. Ausnahme: <form data-native-validation>.
(function () {
  "use strict";
  var pending = false;
  function labelOf(field) {
    var label = (field.labels && field.labels[0]) || (field.closest && field.closest("label"));
    var text = label ? label.textContent : field.getAttribute("aria-label") || field.placeholder || "";
    return text.replace(/\s+/g, " ").replace(/[*:]\s*$/, "").trim();
  }
  function messageFor(field) {
    var name = labelOf(field);
    var v = field.validity || {};
    if (v.valueMissing) return name ? "„" + name + "“ fehlt." : "Ein Pflichtfeld ist leer.";
    // Eigene Prüfung der App (setCustomValidity): ihr Text sagt genauer, was zu ändern ist.
    if (v.customError && field.validationMessage) return field.validationMessage;
    return name ? "„" + name + "“ ist ungültig." : "Eine Eingabe ist ungültig.";
  }
  // Eine Zeile je Formular, die zum jeweils gemeldeten Feld wandert.
  function lineFor(form, field) {
    var line = form.querySelector("[data-auto-invalid]");
    if (!line) {
      line = document.createElement("p");
      line.className = "form-error field-error";
      line.setAttribute("role", "alert");
      line.setAttribute("data-auto-invalid", "");
    }
    var box = field.closest(".field");
    if (box && form.contains(box)) box.appendChild(line);
    else (field.closest("label, .input-with-actions") || field).insertAdjacentElement("afterend", line);
    return line;
  }
  document.addEventListener("invalid", function (event) {
    var field = event.target;
    var form = field && field.form;
    if (!form || form.hasAttribute("data-native-validation")) return;
    event.preventDefault();
    if (pending) return; // nur das erste ungültige Feld je Absendeversuch melden
    pending = true;
    setTimeout(function () { pending = false; }, 0);
    var line = lineFor(form, field);
    line.textContent = messageFor(field);
    line.hidden = false;
    field.setAttribute("aria-invalid", "true");
    if (typeof field.focus === "function") field.focus();
    if (typeof line.scrollIntoView === "function") line.scrollIntoView({ block: "nearest" });
  }, true);
  function clear(event) {
    var field = event.target;
    var form = field && field.form;
    if (!form || !field.hasAttribute || !field.hasAttribute("aria-invalid")) return;
    field.removeAttribute("aria-invalid");
    var line = form.querySelector("[data-auto-invalid]");
    if (line) line.hidden = true;
  }
  document.addEventListener("input", clear);
  document.addEventListener("change", clear);
})();
