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
(function (root) {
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
  // Abbruch-Knopf der Rückfrage. Heißt der Bestätigen-Knopf selbst „Abbrechen …" (einen laufenden
  // Befehl, eine Aktion abbrechen), stünden zwei „Abbrechen" nebeneinander — dann heißt der
  // Abbruch „Zurück" (Design-Audit TX-01). Ein eigenes cancelLabel gewinnt immer.
  function cancelLabelFor(confirmLabel, options) {
    const o = options || {};
    if (o.cancelLabel) return String(o.cancelLabel);
    return /^\s*abbrech/i.test(String(confirmLabel || "")) ? "Zurück" : "Abbrechen";
  }
  // Markup der Rückfrage. Der Fragetext trägt eine id und ist über aria-describedby mit dem Dialog
  // verbunden (Design-Audit AX-04): Vorlesehilfen hörten sonst nur „Bitte bestätigen, Dialog,
  // Abbrechen" — ohne die Frage, um die es geht.
  let modalSeq = 0;
  function confirmMarkup(message, options) {
    const o = options || {};
    const danger = o.danger !== undefined ? !!o.danger : DANGER_RE.test(String(message));
    const confirmLabel = o.confirmLabel || labelFor(message);
    const id = "stack-modal-" + ++modalSeq;
    return {
      danger,
      html: `<h2 id="${id}-title">${esc(o.title || "Bitte bestätigen")}</h2>
         <p class="stack-modal-text" id="${id}-text">${esc(message)}</p>
         <div class="actions">
           <button type="button" class="btn btn-ghost" data-act="no">${esc(cancelLabelFor(confirmLabel, o))}</button>
           <button type="button" class="btn ${danger ? "btn-danger-solid" : "btn-primary"}" data-act="yes">${esc(confirmLabel)}</button>
         </div>`,
    };
  }

  function esc(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function openModal(html, onCancel) {
    const overlay = document.createElement("div");
    overlay.className = "overlay stack-modal";
    overlay.innerHTML = `<div class="dialog-card" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(overlay);
    const card = overlay.firstElementChild;
    const title = card.querySelector("h2");
    if (title) {
      if (!title.id) title.id = "stack-modal-title-" + ++modalSeq;
      card.setAttribute("aria-labelledby", title.id);
    }
    // Der Fragetext beschreibt den Dialog (AX-04). In der Eingabe ist er schon die Beschriftung
    // des Feldes (<label>) — dort bleibt es dabei.
    const text = card.querySelector("p.stack-modal-text");
    if (text) {
      if (!text.id) text.id = "stack-modal-text-" + ++modalSeq;
      card.setAttribute("aria-describedby", text.id);
    }
    trap(card, { onClose: onCancel });
    overlay.addEventListener("mousedown", (ev) => {
      if (ev.target === overlay) onCancel();
    });
    return overlay;
  }

  function confirmDialog(message, options) {
    const { danger, html } = confirmMarkup(message, options);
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
      overlay = openModal(html, () => finish(false));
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

  // --- Meldungen (Toasts) ------------------------------------------------------------------
  // DIE eine Toast-Funktion des Stacks (Design-Audit AX-08, 2026-12-16); stackShell.toast leitet
  // hierher weiter. Status nie nur über die Farbe: Fehler tragen „✕", Warnungen „!", Erfolg „✓".
  //   Fehler       bleiben stehen, bis man sie schließt (WCAG 2.2.1), und werden über eine Region
  //                mit role="alert" sofort angesagt.
  //   Info, Erfolg, Warnung  verschwinden nach einigen Sekunden; unter dem Zeiger oder mit dem
  //                Fokus darin hält die Zeit an.
  // Jeder Toast hat einen Schließen-Knopf mit Namen. Die sichtbare Hülle #toast-region ist selbst
  // keine Live-Region mehr; angesagt wird über zwei unsichtbare Regionen darin (höflich/sofort),
  // damit der Schließen-Knopf nicht mit vorgelesen wird.
  const TOAST_MS = 6000;
  function toastSpec(variant) {
    const v = String(variant || "ok").toLowerCase();
    if (v === "danger" || v === "error") return { cls: "toast-danger", sign: "✕ ", persist: true, ms: 0, live: "alert" };
    if (v === "warn" || v === "warning") return { cls: "toast-warn", sign: "! ", persist: false, ms: TOAST_MS, live: "status" };
    if (v === "info") return { cls: "toast-info", sign: "", persist: false, ms: TOAST_MS, live: "status" };
    return { cls: "toast-ok", sign: "✓ ", persist: false, ms: TOAST_MS, live: "status" };
  }
  const CLOSE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  function toastRegion() {
    let region = document.getElementById("toast-region");
    if (!region) {
      region = document.createElement("div");
      region.id = "toast-region";
      region.className = "toast-region";
      document.body.appendChild(region);
    }
    // Ältere Markup-Fassung (role="status" an der Hülle, z. B. settings/index.html): die Hülle wird
    // zur reinen Ablage, angesagt wird über die beiden Regionen unten.
    region.removeAttribute("role");
    region.removeAttribute("aria-live");
    region.removeAttribute("aria-atomic");
    if (!region.querySelector(".toast-live-status")) {
      const polite = document.createElement("div");
      polite.className = "sr-only toast-live-status";
      polite.setAttribute("role", "status");
      polite.setAttribute("aria-live", "polite");
      const assertive = document.createElement("div");
      assertive.className = "sr-only toast-live-alert";
      assertive.setAttribute("role", "alert");
      region.append(polite, assertive);
    }
    return region;
  }
  function announce(region, live, text) {
    const target = region.querySelector(live === "alert" ? ".toast-live-alert" : ".toast-live-status");
    if (!target) return;
    // Erst leeren, dann setzen: dieselbe Meldung zweimal hintereinander wird sonst nicht erneut angesagt.
    target.textContent = "";
    setTimeout(() => { target.textContent = text; }, 100);
  }
  // Höchstens so viele Toasts stehen gleichzeitig. Ohne Grenze stapelten sich bei wiederholtem
  // Fehlschlag (Autosave, Suche bei jeder Eingabe) dauerhafte Fehler-Toasts über den Rand.
  const TOAST_MAX = 3;
  // Text eines zusammengefassten Toasts: dieselbe Meldung zum n-ten Mal trägt „(n×)“.
  function toastLabel(text, count) {
    return count > 1 ? `${text} (${count}×)` : text;
  }
  // Welcher Toast weicht, wenn ein neuer kommt und schon `max` stehen? `list` ist die Reihenfolge
  // auf dem Schirm (ältester zuerst), je Eintrag { persist }. Zuerst der älteste, der ohnehin von
  // selbst verginge; stehen nur Fehler da, der älteste Fehler. -1: niemand muss weichen.
  function toastEvictIndex(list, max = TOAST_MAX) {
    if (list.length < max) return -1;
    const transient = list.findIndex((x) => !x.persist);
    return transient >= 0 ? transient : 0;
  }
  // Zustand je sichtbarem Toast (Schlüssel, Zähler, Neustart der Zeit, Entfernen).
  const toastState = new WeakMap();
  function liveToasts(region) {
    return [...region.querySelectorAll(":scope > .toast")].filter((el) => toastState.has(el));
  }
  function show(message, variant) {
    const spec = toastSpec(variant);
    const text = spec.sign + String(message == null ? "" : message);
    const key = spec.cls + "\u0000" + text;
    const region = toastRegion();
    // Toasts stehen vor den beiden unsichtbaren Ansage-Regionen.
    const placeAtEnd = (el) => region.insertBefore(el, region.querySelector(".toast-live-status"));
    const others = liveToasts(region);

    // Gleiche Meldung steht schon: nur hochzählen, ans Ende rücken, Zeit neu starten, erneut ansagen.
    const same = others.find((el) => toastState.get(el).key === key);
    if (same) {
      const st = toastState.get(same);
      st.count += 1;
      const label = toastLabel(text, st.count);
      same.querySelector(".toast-text").textContent = label;
      placeAtEnd(same);
      st.restart();
      announce(region, spec.live, label);
      return same;
    }

    const evict = toastEvictIndex(others.map((el) => ({ persist: toastState.get(el).persist })));
    if (evict >= 0) toastState.get(others[evict]).remove();

    const t = document.createElement("div");
    t.className = "toast " + spec.cls;
    const body = document.createElement("span");
    body.className = "toast-text";
    body.textContent = text;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "toast-close";
    close.setAttribute("aria-label", "Meldung schließen");
    close.title = "Meldung schließen";
    close.innerHTML = CLOSE_ICON;
    t.append(body, close);
    placeAtEnd(t);
    announce(region, spec.live, text);

    let timer = null;
    let left = spec.ms;
    let startedAt = 0;
    const remove = () => { clearTimeout(timer); toastState.delete(t); t.remove(); };
    const run = () => {
      if (spec.persist || left <= 0) return;
      startedAt = Date.now();
      timer = setTimeout(remove, left);
    };
    const pause = () => {
      if (!timer) return;
      clearTimeout(timer);
      timer = null;
      left = Math.max(1500, left - (Date.now() - startedAt));
    };
    const resume = () => {
      if (timer || t.matches(":hover") || t.contains(document.activeElement)) return;
      run();
    };
    close.addEventListener("click", remove);
    t.addEventListener("mouseenter", pause);
    t.addEventListener("focusin", pause);
    t.addEventListener("mouseleave", resume);
    t.addEventListener("focusout", () => setTimeout(resume, 0));
    // Neustart bei einer Wiederholung: volle Zeit, außer Zeiger oder Fokus halten sie gerade an.
    const restart = () => {
      clearTimeout(timer);
      timer = null;
      left = spec.ms;
      resume();
    };
    toastState.set(t, { key, count: 1, persist: spec.persist, remove, restart });
    run();
    return t;
  }

  // In Node (Test shared/dialog.test.js) nur die reinen Helfer, ohne DOM.
  if (typeof module !== "undefined" && module.exports && typeof document === "undefined") {
    module.exports = { labelFor, cancelLabelFor, confirmMarkup, toastSpec, toastLabel, toastEvictIndex, TOAST_MAX, esc };
    return;
  }
  // Die Ansage-Regionen stehen schon vor der ersten Meldung im Dokument — eine Live-Region, die erst
  // zusammen mit ihrem Inhalt entsteht, sagen manche Vorlesehilfen nicht an.
  if (document.body) toastRegion();
  else document.addEventListener("DOMContentLoaded", toastRegion, { once: true });

  root.stackDialog = Object.freeze({
    trap, release, getFocusable, isOpen,
    confirm: confirmDialog,
    prompt: promptDialog,
    notice: (m) => { show(m, "info"); },
    warn: (m) => { show(m, "warn"); },
    error: (m) => { show(m, "danger"); },
    // Allgemeine Fassung für stackShell.toast(message, "ok|info|warn|danger").
    toast: (m, variant) => { show(m, variant); },
  });
})(typeof window !== "undefined" ? window : globalThis);

// ----------------------------------------------------------------------------
// Pflichtfelder im gemeinsamen Fehlerstil (Durchklick 2026-12-07/08)
// ----------------------------------------------------------------------------
// Bei leerem Pflichtfeld zeigte der Browser seine eigene Sprechblase (in der Sprache des Browsers),
// weil die Prüfung vor dem submit-Ereignis greift. Hier wird das invalid-Ereignis abgefangen und die
// Meldung als Fehlerzeile direkt am betroffenen Feld gezeigt — in langen Dialogen läge eine Zeile am
// Formularende außerhalb des Sichtbereichs. Ausnahme: <form data-native-validation>.
(function () {
  "use strict";
  if (typeof document === "undefined") return;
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
