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

  // Esc bei geöffnetem Menü (Mehr-Menü „⋯“, Zeilenmenü) in einem Dialog oder Seitenpanel schließt zuerst das Menü —
  // nicht den Dialog darunter (Design-Welle 4): wer Esc drückt, will die oberste Ebene los werden. Die Menüs melden
  // über escape(), ob eins offen war und nun zu ist (Fokus zurück an den Menüknopf).
  function closeOpenMenu() {
    for (const menu of [window.stackMoreMenu, window.stackRowMenu]) {
      if (menu && typeof menu.escape === "function" && menu.escape()) return true;
    }
    return false;
  }

  function onKeydown(ev) {
    if (!active) return;
    // Schon behandelt (z. B. Esc schließt nur die Vorschlagsliste eines Feldes, combobox.js).
    if (ev.defaultPrevented) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      if (closeOpenMenu()) return;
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
  // Überschrift der Rückfrage aus dem Knopfwort (AX-04): „Löschen bestätigen“ sagt beim Ansagen des
  // Dialogs schon, worum es geht — „Bitte bestätigen“ sagte nichts. Nur ein Tätigkeitswort (ein bis
  // drei Wörter, endet auf -en/-ern/-eln) wird so verlängert; Ortsangaben („In den Papierkorb“) bekommen
  // ihr Verb, alles andere (Sätze, „Weiter“, „Trotzdem …“) bleibt bei „Bitte bestätigen“.
  function titleFor(confirmLabel) {
    const label = String(confirmLabel || "").trim();
    if (/^in den papierkorb$/i.test(label)) return "In den Papierkorb legen";
    if (/^in quarantäne$/i.test(label)) return "In Quarantäne verschieben";
    if (!label || /bestätigen$/i.test(label)) return "Bitte bestätigen";
    if (/[,.!?:;]|\b(und|oder|ohne|trotzdem|weiter|ja|nein)\b/i.test(label)) return "Bitte bestätigen";
    const words = label.split(/\s+/);
    if (words.length > 3 || !/(en|ern|eln)$/i.test(words[words.length - 1])) return "Bitte bestätigen";
    return `${label} bestätigen`;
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
      html: `<h2 id="${id}-title">${esc(o.title || titleFor(confirmLabel))}</h2>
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

  // --- Dialog öffnen (AX-06) ----------------------------------------------------------------
  // DER Dialog des Stacks. Vorher hatten customers, runbooks, emergency und sites-admin je eine eigene
  // Fassung (Overlay, role, Beschriftung, Escape) — zwei davon ohne Fokusfalle, eine ohne Namen.
  //   const dlg = stackDialog.open(`<h2>Kunde bearbeiten</h2><form>…</form>`, { wide: true, onClose });
  //   dlg.querySelector("form") …;  dlg.close();       // Abbrechen, Speichern-Erfolg
  // Inhalt: HTML-Zeichenkette (nur aus eigenen, entschärften Teilen) oder ein Element.
  // Optionen:
  //   title        Überschrift, falls der Inhalt keine <h2> hat (wird zur Beschriftung)
  //   label        Name ohne sichtbare Überschrift (aria-label), selten
  //   wide         breite Karte (.dialog-card.is-wide); className: weitere Klassen an der Karte
  //   size         "xl": noch breiter (.dialog-card.is-xl, bis 880 px) für Import-Dialoge mit Vorschau-Tabelle
  //   onClose(reason)   nach dem Schließen; reason = "escape" | "backdrop" | "close" | "remove" | "route" | eigener Wert
  //   beforeClose(reason) → false hält den Dialog offen (z. B. ungespeicherte Eingaben); gilt nicht für close(…, {force:true})
  //   initialFocus Selektor, Element oder false; sonst [autofocus], erstes Feld, erstes bedienbares Element
  //   backdropClose false: Klick daneben schließt nicht
  //   describedBy  id eines Elements im Dialog, das ihn beschreibt
  // Rückgabe: das Overlay-Element mit .card, .close(reason) und .remove() (= close("remove"), damit
  // Aufrufer mit overlay.remove() weiter funktionieren). Fokusfalle, Escape, Klick daneben (nur wenn der
  // Klick auf dem Hintergrund BEGANN — Markieren über den Rand hinaus schließt nicht) und Fokusrückgabe
  // an den Öffner sind eingebaut. Ein Dialog aus einem Dialog heraus gibt beim Schließen die Falle an
  // den äußeren zurück.
  const openDialogs = [];
  const FIRST_FIELD = "input:not([type=hidden]):not([disabled]):not([readonly]), select:not([disabled]), textarea:not([disabled]):not([readonly])";
  function initialFocusIn(card, wanted) {
    if (wanted === false) return null;
    if (wanted && typeof wanted === "object") return wanted;
    const pick = (sel) => getFocusable(card).find((el) => el.matches(sel)) || null;
    if (typeof wanted === "string") return card.querySelector(wanted);
    return pick("[autofocus]") || pick(FIRST_FIELD) || getFocusable(card)[0] || null;
  }
  // Kommt der Öffner aus einem Aufklappmenü (more-menu: Eintrag „Kunde anbinden", „Deaktivieren"), ist er
  // beim Schließen versteckt und nimmt keinen Fokus an — der fiel dann auf <body>. Zurück geht es an den
  // Knopf, der das Menü geöffnet hat.
  function focusHome(el) {
    const menu = el && el.closest && el.closest('[role="menu"], .more-menu-list');
    if (!menu) return el;
    let btn = null;
    if (menu.id) {
      const id = menu.id.replace(/["\\]/g, "\\$&");
      btn = document.querySelector('[aria-controls="' + id + '"]');
    }
    if (!btn && menu.parentElement) btn = menu.parentElement.querySelector("[data-more-menu]");
    return btn || el;
  }
  function open(content, options) {
    const o = options || {};
    if (o.drawer) return openDrawer(content, o);
    const opener = focusHome(o.returnFocusTo || document.activeElement);
    const outer = active;
    const overlay = document.createElement("div");
    overlay.className = "overlay" + (o.overlayClass ? " " + o.overlayClass : "");
    const card = document.createElement("div");
    card.className = "dialog-card" + (o.size === "xl" ? " is-xl" : o.wide ? " is-wide" : "") + (o.className ? " " + o.className : "");
    card.setAttribute("role", o.role === "alertdialog" ? "alertdialog" : "dialog");
    card.setAttribute("aria-modal", "true");
    if (typeof content === "string") card.innerHTML = content;
    else if (content) card.appendChild(content);
    if (o.title && !card.querySelector("h2")) {
      const h = document.createElement("h2");
      h.textContent = o.title;
      card.prepend(h);
    }
    const title = card.querySelector("h2");
    if (title) {
      if (!title.id) title.id = "stack-modal-title-" + ++modalSeq;
      card.setAttribute("aria-labelledby", title.id);
    } else if (o.label) {
      card.setAttribute("aria-label", String(o.label));
    }
    if (o.describedBy) card.setAttribute("aria-describedby", o.describedBy);
    overlay.appendChild(card);

    let closed = false;
    const detach = overlay.remove.bind(overlay);
    function close(reason, closeOptions) {
      if (closed) return true;
      const why = reason == null ? "close" : reason;
      const force = closeOptions && closeOptions.force;
      if (!force && typeof o.beforeClose === "function" && o.beforeClose(why) === false) return false;
      closed = true;
      const i = openDialogs.indexOf(overlay);
      if (i >= 0) openDialogs.splice(i, 1);
      detach();
      // Eigene Falle lösen (gibt den Fokus an den Öffner zurück), dann die des äußeren Dialogs wieder
      // scharf stellen. Ohne Falle (anderer Dialog liegt darüber) nur den Fokus zurückgeben.
      if (active && active.container === card) release();
      else if (opener && document.contains(opener) && typeof opener.focus === "function") opener.focus();
      if (outer && outer.container !== card && document.contains(outer.container) && !active) {
        trap(outer.container, { onClose: outer.onClose, returnFocusTo: outer.previouslyFocused });
      }
      if (typeof o.onClose === "function") o.onClose(why);
      return true;
    }
    overlay.card = card;
    overlay.close = close;
    overlay.remove = () => { close("remove", { force: true }); };

    let downOnBackdrop = false;
    overlay.addEventListener("mousedown", (ev) => { downOnBackdrop = ev.target === overlay; });
    overlay.addEventListener("click", (ev) => {
      const begun = downOnBackdrop;
      downOnBackdrop = false;
      if (o.backdropClose !== false && begun && ev.target === overlay) close("backdrop");
    });

    (o.container || document.body).appendChild(overlay);
    openDialogs.push(overlay);
    trap(card, { onClose: () => close("escape"), returnFocusTo: opener });
    const first = initialFocusIn(card, o.initialFocus);
    if (first && typeof first.focus === "function") first.focus();
    return overlay;
  }
  // --- Seitenpanel ohne Sperre (AX-06 Rest, Design-Welle 3) ------------------------------------
  // stackDialog.open(inhalt, { drawer: true, … }): Panel am rechten Rand, das die Seite dahinter
  // bedienbar lässt — Detail neben der Liste (settings › Benutzer), Assistent neben den Einträgen
  // (know). Anders als der Dialog:
  //   - Rolle dialog OHNE aria-modal, keine Fokusfalle, kein abdunkelnder Hintergrund; Klicks und Tab
  //     dürfen in die Seite.
  //   - Escape schließt, solange der Fokus im Panel steht (Esc in der Seite gehört der Seite).
  //   - Fokusrückgabe an den Öffner nur, wenn der Fokus beim Schließen im Panel (oder nirgends) stand —
  //     wer schon in der Liste weiterarbeitet, wird nicht zurückgerissen.
  // Weitere Optionen wie bei open(): title, label, describedBy, className, initialFocus, onClose,
  // beforeClose, returnFocusTo, container. Dazu:
  //   inPlace  true + Element im Dokument: genau dieses Element wird das Panel (eigenes Aussehen, Inhalt
  //            bleibt zwischen zwei Öffnungen stehen, z. B. der Chatverlauf); Schließen versteckt es nur.
  //            Ein zweites open() auf ein offenes Panel gibt es zurück und setzt nur den Fokus.
  // Ohne inPlace: neues <aside class="sidepanel is-drawer">, Schließen entfernt es.
  // Rückgabe: das Panel-Element mit .close(reason, {force}) und .card (= das Panel selbst).
  //   const p = stackDialog.open(`<div class="sidepanel-head"><h2>Benutzer</h2>…</div>…`, { drawer: true, onClose });
  //   stackDialog.open(document.getElementById("assistant-panel"), { drawer: true, inPlace: true, label: "KI-Assistent" });
  const openDrawers = new WeakSet();
  function openDrawer(content, o) {
    const inPlace = !!(o.inPlace && content && typeof content === "object" && content.nodeType === 1);
    if (inPlace && openDrawers.has(content)) {
      const first = initialFocusIn(content, o.initialFocus);
      if (first && typeof first.focus === "function") first.focus();
      return content;
    }
    const opener = focusHome(o.returnFocusTo || document.activeElement);
    let panel;
    if (inPlace) {
      panel = content;
    } else {
      panel = document.createElement("aside");
      panel.className = "sidepanel is-drawer" + (o.className ? " " + o.className : "");
      if (typeof content === "string") panel.innerHTML = content;
      else if (content) panel.appendChild(content);
      if (o.title && !panel.querySelector("h2")) {
        const h = document.createElement("h2");
        h.textContent = o.title;
        panel.prepend(h);
      }
    }
    panel.setAttribute("role", "dialog");
    panel.removeAttribute("aria-modal");
    const title = panel.querySelector("h2");
    if (o.label || (o.title && !title)) {
      panel.setAttribute("aria-label", String(o.label || o.title));
    } else if (title) {
      if (!title.id) title.id = "stack-modal-title-" + ++modalSeq;
      panel.setAttribute("aria-labelledby", title.id);
    }
    if (o.describedBy) panel.setAttribute("aria-describedby", o.describedBy);
    const hadHiddenClass = inPlace && panel.classList.contains("hidden");

    let closed = false;
    const detach = inPlace ? null : panel.remove.bind(panel);
    function onKeydown(ev) {
      if (ev.key !== "Escape" || ev.defaultPrevented) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (closeOpenMenu()) return;
      close("escape");
    }
    function close(reason, closeOptions) {
      if (closed) return true;
      const why = reason == null ? "close" : reason;
      const force = closeOptions && closeOptions.force;
      if (!force && typeof o.beforeClose === "function" && o.beforeClose(why) === false) return false;
      closed = true;
      const i = openDialogs.indexOf(panel);
      if (i >= 0) openDialogs.splice(i, 1);
      openDrawers.delete(panel);
      panel.removeEventListener("keydown", onKeydown);
      const focusInside = panel.contains(document.activeElement);
      const focusNowhere = !document.activeElement || document.activeElement === document.body;
      if (inPlace) {
        panel.hidden = true;
        if (hadHiddenClass) panel.classList.add("hidden");
      } else {
        detach();
      }
      if ((focusInside || focusNowhere) && opener && document.contains(opener) && typeof opener.focus === "function") opener.focus();
      if (typeof o.onClose === "function") o.onClose(why);
      return true;
    }
    panel.addEventListener("keydown", onKeydown);
    panel.close = close;
    panel.card = panel;
    if (inPlace) {
      panel.hidden = false;
      panel.classList.remove("hidden");
    } else {
      panel.remove = () => { close("remove", { force: true }); };
      (o.container || document.body).appendChild(panel);
    }
    openDrawers.add(panel);
    openDialogs.push(panel);
    const first = initialFocusIn(panel, o.initialFocus);
    if (first && typeof first.focus === "function") first.focus();
    return panel;
  }

  // Alle über open() geöffneten Dialoge schließen (Routenwechsel: sonst läge das Overlay über der
  // neuen Ansicht und finge jeden Klick ab).
  function closeAll(reason) {
    [...openDialogs].reverse().forEach((d) => d.close(reason || "route", { force: true }));
  }

  // Rückfrage und Eingabe bauen auf open() auf.
  function openModal(html, onCancel) {
    const overlay = open(html, {
      overlayClass: "stack-modal",
      initialFocus: false,
      onClose: (reason) => { if (reason !== "done") onCancel(); },
    });
    const card = overlay.card;
    // Der Fragetext beschreibt den Dialog (AX-04). In der Eingabe ist er schon die Beschriftung
    // des Feldes (<label>) — dort bleibt es dabei.
    const text = card.querySelector("p.stack-modal-text");
    if (text) {
      if (!text.id) text.id = "stack-modal-text-" + ++modalSeq;
      card.setAttribute("aria-describedby", text.id);
    }
    return overlay;
  }

  function confirmDialog(message, options) {
    const { danger, html } = confirmMarkup(message, options);
    return new Promise((resolve) => {
      let overlay = null;
      const finish = (value) => {
        if (!overlay) return;
        const closing = overlay;
        overlay = null;
        closing.close("done", { force: true });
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
      const finish = (value) => {
        if (!overlay) return;
        const closing = overlay;
        overlay = null;
        closing.close("done", { force: true });
        resolve(value);
      };
      overlay = openModal(
        `<h2>${esc(o.title || "Eingabe")}</h2>
         <form class="stack" novalidate>
           <div class="field">
             <label for="stack-modal-input" class="stack-modal-text">${esc(message)}</label>
             <input id="stack-modal-input" type="text" autocomplete="off" maxlength="${Number(o.maxLength) || 500}" value="${esc(o.value || "")}">
           </div>
           <p class="form-error field-error" hidden></p>
           <div class="actions">
             <button type="button" class="btn btn-ghost" data-act="no">Abbrechen</button>
             <button type="submit" class="btn btn-primary">${esc(o.confirmLabel || "Übernehmen")}</button>
           </div>
         </form>`,
        () => finish(null)
      );
      const input = overlay.querySelector("input");
      const form = overlay.querySelector("form");
      overlay.querySelector('[data-act="no"]').addEventListener("click", () => finish(null));
      form.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const value = input.value.trim();
        if (!value && o.required !== false) {
          fieldError(form, "Bitte etwas eingeben.", input);
          return;
        }
        finish(value);
      });
      input.focus();
      input.select();
    });
  }

  // --- Fehler im Formular (AX-05) ----------------------------------------------------------
  // Serverfehler und eigene Prüfungen einer App am Formular melden — angesagt (role="alert"), mit dem
  // Feld verbunden (aria-invalid + aria-describedby) und mit dem Fokus auf dem Feld:
  //   stackDialog.fieldError(form, err.message);                  // Meldung für das ganze Formular
  //   stackDialog.fieldError(form, "Name ist schon vergeben.", "name");   // am Feld (name, id oder Element)
  //   stackDialog.fieldError(form, { "smtp.host": "fehlt", port: "1–65535" });  // mehrere Felder
  //   stackDialog.fieldError(form, "");   // = stackDialog.clearFieldError(form): alles zurücksetzen
  // form: das <form> oder der Bereich darum (Dialogkarte, Overlay). Die Meldung fürs ganze Formular
  // nutzt eine vorhandene .form-error-Zeile (sonst entsteht eine vor .actions). Feldmeldungen stehen
  // direkt am Feld wie die Meldungen der Browser-Prüfung (Handler unten) — es steht nie beides da:
  // jede Meldung räumt die andere weg. Tippen im Feld nimmt seine Meldung zurück.
  let errSeq = 0;
  function findField(scope, field) {
    if (!field) return null;
    if (typeof field !== "string") return field;
    const q = (sel) => { try { return scope.querySelector(sel); } catch (e) { return null; } };
    const name = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(field) : field.replace(/"/g, '\\"');
    return q(`[name="${name}"]`) || q(`#${name}`) || q(`[data-error-for="${name}"]`);
  }
  function describe(el, id, on) {
    const ids = (el.getAttribute("aria-describedby") || "").split(/\s+/).filter((x) => x && x !== id);
    if (on) ids.push(id);
    if (ids.length) el.setAttribute("aria-describedby", ids.join(" "));
    else el.removeAttribute("aria-describedby");
  }
  // Ort einer Meldung direkt am Feld: im .field-Kasten am Ende, sonst hinter Label/Feldgruppe.
  function placeNear(scope, field, line) {
    const box = field.closest && field.closest(".field");
    if (box && scope.contains(box)) box.appendChild(line);
    else (field.closest("label, .input-with-actions") || field).insertAdjacentElement("afterend", line);
  }
  function hideAutoLines(scope) {
    scope.querySelectorAll("[data-auto-invalid]").forEach((l) => { l.hidden = true; });
  }
  function clearFieldError(scope) {
    if (!scope) return;
    scope.querySelectorAll("[data-field-error-for]").forEach((f) => {
      describe(f, f.getAttribute("data-field-error-for"), false);
      f.removeAttribute("aria-invalid");
      f.removeAttribute("data-field-error-for");
    });
    scope.querySelectorAll("[data-field-error]").forEach((l) => l.remove());
    scope.querySelectorAll("[data-field-error-active]").forEach((l) => {
      l.removeAttribute("data-field-error-active");
      l.textContent = "";
      l.hidden = true;
    });
  }
  function markField(scope, field, message) {
    const line = document.createElement("p");
    line.className = "form-error field-error";
    line.id = "stack-field-error-" + ++errSeq;
    line.setAttribute("role", "alert");
    line.setAttribute("data-field-error", "");
    line.textContent = String(message);
    placeNear(scope, field, line);
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("data-field-error-for", line.id);
    describe(field, line.id, true);
    return line;
  }
  function formLine(scope) {
    let line = scope.querySelector(".form-error:not([data-auto-invalid]):not([data-field-error])");
    if (!line) {
      line = document.createElement("p");
      line.className = "form-error field-error";
      const actions = scope.querySelector(".actions, .dialog-actions, .form-actions");
      if (actions && actions.parentNode) actions.parentNode.insertBefore(line, actions);
      else (scope.querySelector("form") || scope).appendChild(line);
    }
    if (!line.id) line.id = "stack-form-error-" + ++errSeq;
    line.setAttribute("role", "alert");
    return line;
  }
  function showFormLine(scope, text) {
    const line = formLine(scope);
    line.textContent = text;
    line.hidden = false;
    line.setAttribute("data-field-error-active", "");
    return line;
  }
  function fieldError(scope, message, field, options) {
    if (!scope) return null;
    const opt = options || {};
    clearFieldError(scope);
    if (message == null || message === "" || (typeof message === "object" && !Object.keys(message).length)) return null;
    hideAutoLines(scope);
    let first = null, firstLine = null;
    if (typeof message === "object") {
      // Mehrere Felder; was sich keinem Feld zuordnen lässt, kommt in die Zeile des Formulars.
      const rest = [];
      Object.keys(message).forEach((key) => {
        const f = findField(scope, key);
        if (f) {
          const line = markField(scope, f, message[key]);
          if (!first) { first = f; firstLine = line; }
        } else rest.push(String(message[key]));
      });
      if (rest.length) {
        const line = showFormLine(scope, rest.join(" "));
        if (!firstLine) firstLine = line;
      }
    } else {
      const f = findField(scope, field);
      if (f) {
        first = f;
        firstLine = markField(scope, f, message);
      } else {
        firstLine = showFormLine(scope, String(message));
      }
    }
    if (first && opt.focus !== false && typeof first.focus === "function") first.focus();
    if (firstLine && typeof firstLine.scrollIntoView === "function") firstLine.scrollIntoView({ block: "nearest" });
    return firstLine;
  }

  // --- Verständliche Fehlertexte für fetch (TX-03) ------------------------------------------
  // Statt „Failed to fetch“, „Fehler (502)“ oder nacktem „Fehler“ ein Satz mit Ursache und Ausweg.
  // Tritt nach jedem Neustart eines Dienstes (502–504) und bei abgelaufener Sitzung auf.
  //   friendlyFetchError(err)              Netzfehler/Abbruch aus fetch() (catch-Zweig)
  //   friendlyFetchError(null, res, data)  Antwort mit !res.ok; data = gelesener JSON-Körper (optional)
  //   friendlyFetchError(err)              Error mit .status/.data aus einem api()-Helfer geht auch
  //   throw friendlyFetchError.httpError(res, data)   fertiges Error-Objekt mit .status und .data
  // Eine Meldung des Servers (data.error / data.message) gewinnt, außer bei 401. Bei 502–504 nur, wenn
  // die Antwort App-JSON mit eigenem Text ist (z. B. „Das Benutzerverzeichnis ist gerade nicht
  // erreichbar“); der Proxy liefert dort keinen oder keinen lesbaren Körper → allgemeiner Neustart-Satz.
  // Endkundenseiten (<html data-formal>) bekommen die Sie-Fassung (FETCH_TEXT_FORMAL).
  const FETCH_TEXT = {
    network: "Keine Verbindung zum Server – oder die Anmeldung ist abgelaufen. Bitte die Seite neu laden und es noch einmal versuchen.",
    session: "Deine Anmeldung ist abgelaufen. Bitte die Seite neu laden und dich erneut anmelden.",
    restart: "Der Dienst startet gerade neu oder ist kurz nicht erreichbar. Bitte in einigen Sekunden noch einmal versuchen.",
    forbidden: "Dafür fehlen dir die Rechte.",
    notFound: "Nicht gefunden – vielleicht wurde der Eintrag inzwischen gelöscht oder verschoben.",
    tooLarge: "Die Datei oder Eingabe ist zu groß.",
    tooMany: "Zu viele Anfragen in kurzer Zeit. Bitte einen Moment warten und dann noch einmal versuchen.",
    aborted: "Die Anfrage wurde abgebrochen.",
    server: (status) => `Der Server hat einen Fehler gemeldet (${status}). Bitte noch einmal versuchen; bleibt es dabei, Bescheid geben.`,
    other: (status) => `Die Anfrage ist fehlgeschlagen (${status}).`,
    unexpected: "Etwas ist schiefgelaufen. Bitte die Seite neu laden; bleibt es dabei, Bescheid geben.",
  };
  // Sie-Fassung für Endkundenseiten (portal, öffentliche Formulare): gleiche Schlüssel, nur gesiezt.
  const FETCH_TEXT_FORMAL = {
    ...FETCH_TEXT,
    network: "Keine Verbindung zum Server – oder Ihre Anmeldung ist abgelaufen. Bitte laden Sie die Seite neu und versuchen Sie es noch einmal.",
    session: "Ihre Anmeldung ist abgelaufen. Bitte laden Sie die Seite neu und melden Sie sich erneut an.",
    restart: "Der Dienst startet gerade neu oder ist kurz nicht erreichbar. Bitte versuchen Sie es in einigen Sekunden noch einmal.",
    forbidden: "Dafür fehlen Ihnen die Rechte.",
    tooMany: "Zu viele Anfragen in kurzer Zeit. Bitte warten Sie einen Moment und versuchen Sie es dann noch einmal.",
    server: (status) => `Der Server hat einen Fehler gemeldet (${status}). Bitte versuchen Sie es noch einmal; bleibt es dabei, melden Sie sich bei uns.`,
    unexpected: "Etwas ist schiefgelaufen. Bitte laden Sie die Seite neu; bleibt es dabei, melden Sie sich bei uns.",
  };
  // Die Fassung wird bei jedem Aufruf gewählt (das Attribut kann nach dem Laden von dialog.js gesetzt werden).
  function fetchTexts() {
    const html = root.document && root.document.documentElement;
    return html && typeof html.hasAttribute === "function" && html.hasAttribute("data-formal") ? FETCH_TEXT_FORMAL : FETCH_TEXT;
  }
  const PROGRAM_ERRORS = ["TypeError", "ReferenceError", "RangeError", "SyntaxError"];
  // Texte, die nichts sagen und deshalb ersetzt werden (aus dem Browser oder alten api()-Helfern).
  const RAW_ERROR_RE = /^(failed to fetch|fetch failed|networkerror.*|network error|load failed|network request failed|the network connection was lost|the internet connection appears to be offline|fehler|error|fehler \(\d{3}\)|http-\d{3}|session|internal server error|bad gateway|service unavailable|gateway time-?out)\.?$/i;
  function serverMessage(data) {
    if (!data || typeof data !== "object") return "";
    const m = typeof data.error === "string" ? data.error : typeof data.message === "string" ? data.message : "";
    const t = m.trim();
    return t && !RAW_ERROR_RE.test(t) ? t : "";
  }
  function friendlyFetchError(err, res, data) {
    const texts = fetchTexts();
    const e = err || null;
    const r = res || (e && typeof e.status === "number" ? { status: e.status, type: e.type } : null);
    const body = data !== undefined ? data : e && e.data;
    if (r) {
      const status = Number(r.status) || 0;
      if (r.type === "opaqueredirect" || status === 401) return texts.session;
      const own = serverMessage(body);
      // 502–504: nur ein Text aus dem gelesenen JSON-Körper gilt (die App hat geantwortet); err.message
      // allein reicht nicht – das kann ein „Bad Gateway“-Satz eines alten Helfers sein.
      if (status >= 502 && status <= 504) return own || texts.restart;
      if (own) return own;
      // Error mit .status, aber ohne .data (`throw Object.assign(new Error(data.error), { status })`):
      // der Servertext steckt in err.message und gewinnt ebenso vor den festen Statustexten.
      const msg = e && typeof e.message === "string" ? e.message.trim() : "";
      if (msg && !RAW_ERROR_RE.test(msg)) return msg;
      if (status === 0) return texts.network;
      if (status === 403) return texts.forbidden;
      if (status === 404) return texts.notFound;
      if (status === 413) return texts.tooLarge;
      if (status === 429) return texts.tooMany;
      if (status >= 500) return texts.server(status);
      return texts.other(status);
    }
    if (e && e.name === "AbortError") return texts.aborted;
    const msg = e && typeof e.message === "string" ? e.message.trim() : typeof e === "string" ? e.trim() : "";
    if (!msg || RAW_ERROR_RE.test(msg)) return texts.network;
    // Programmfehler (z. B. „Cannot read properties of undefined“ beim Rendern) sind kein Verbindungsproblem:
    // nicht als Netzfehler tarnen und nicht roh zeigen, sondern in die Konsole schreiben.
    if (e && PROGRAM_ERRORS.some((name) => e.name === name)) {
      if (root.console) root.console.error(e);
      return texts.unexpected;
    }
    return msg;
  }
  friendlyFetchError.httpError = function httpError(res, data) {
    const error = new Error(friendlyFetchError(null, res, data));
    error.status = res ? res.status : 0;
    error.data = data;
    return error;
  };
  friendlyFetchError.TEXT = FETCH_TEXT;
  friendlyFetchError.TEXT_FORMAL = FETCH_TEXT_FORMAL;

  // --- Ladewort (TX-14) ----------------------------------------------------------------------
  // Ein Wort für „wird geladen“ im ganzen Stack, mit echtem Auslassungszeichen:
  //   el.textContent = stackText.LOADING;               // „Lädt …“
  //   stackText.loading(tbodyOrBox);                     // setzt eine Ladezeile mit role="status"
  //   html += stackText.loadingHtml("Suche läuft");      // eigener Wortlaut nur, wenn er mehr sagt
  const LOADING = "Lädt …";
  function loadingHtml(text) {
    return `<p class="stack-loading muted" role="status">${esc(text || LOADING)}</p>`;
  }
  function setLoading(el, text) {
    if (!el) return;
    if (el.tagName === "TBODY") {
      const cols = (el.closest("table") && el.closest("table").querySelectorAll("thead th").length) || 1;
      el.innerHTML = `<tr class="stack-loading-row"><td colspan="${cols}">${loadingHtml(text)}</td></tr>`;
    } else {
      el.innerHTML = loadingHtml(text);
    }
  }

  // --- Dauer in Minuten (WB-09, Design-Welle 3) ----------------------------------------------
  // Ein Formatierer für Dauern statt roher Minuten („4320 min“) und statt app-eigener Fassungen
  // (runbooks fmtMinutes):
  //   stackText.duration(45)    → „45 Min.“        stackText.duration(90)   → „1 Std. 30 Min.“
  //   stackText.duration(4320)  → „3 Tage“         stackText.duration(1500) → „1 Tag 1 Std.“
  // Alle Teile ungleich null stehen da (die Angabe bleibt genau). Leer, null, ungültig oder ≤ 0 → ""
  // (die Stelle lässt die Angabe dann weg); Bruchteile werden auf ganze Minuten gerundet.
  function duration(minutes) {
    if (minutes == null || minutes === "") return "";
    const total = Math.round(Number(minutes));
    if (!Number.isFinite(total) || total <= 0) return "";
    const days = Math.floor(total / 1440);
    const hours = Math.floor((total % 1440) / 60);
    const mins = total % 60;
    const parts = [];
    if (days) parts.push(days === 1 ? "1 Tag" : `${days} Tage`);
    if (hours) parts.push(`${hours} Std.`);
    if (mins) parts.push(`${mins} Min.`);
    return parts.join(" ");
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
  // Zeichen aus dem gemeinsamen Satz (shared/icons.js, SY-09); fehlt er, bleibt das Wort im aria-label.
  const closeIcon = () => (root.stackIcon ? root.stackIcon("close", 16) : "");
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
    close.innerHTML = closeIcon();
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

  // --- Meldung zu einem ungültigen Feld (Design-Welle 3, Punkt 5) --------------------------------
  // „„Menge“ ist ungültig.“ ließ raten, was zu ändern ist. Die Meldung nennt jetzt den Grund: kleinster
  // bzw. größter Wert, Schrittweite, Länge, erwartetes Format. Rein (ohne DOM), damit der Test sie prüft;
  // die Pflichtfeld-Behandlung unten reicht name, validity und die Grenzen des Feldes herein.
  //   invalidMessage("Menge", { rangeUnderflow: true }, { min: "1", type: "number" })  → „„Menge“ muss mindestens 1 sein.“
  const decimal = (v) => String(v).replace(".", ",");
  function limitText(value, type) {
    const s = String(value);
    if (type === "date") {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
      return m ? `${m[3]}.${m[2]}.${m[1]}` : s;
    }
    if (type === "datetime-local") {
      const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(s);
      return m ? `${m[3]}.${m[2]}.${m[1]}, ${m[4]}` : s;
    }
    return /^-?\d+(\.\d+)?$/.test(s) ? decimal(s) : s;
  }
  const isTemporal = (type) => /^(date|datetime-local|time|month|week)$/.test(String(type || ""));
  // Schrittweite eines Zeit-/Datumsfelds in Worten: time/datetime-local in Sekunden (→ Minuten/Stunden),
  // date in Tagen, week in Wochen, month in Monaten. Unbekannt oder ungültig → "".
  function stepUnit(n, type) {
    if (!(n > 0)) return "";
    const word = (k, one, many) => `${decimal(k)} ${k === 1 ? one : many}`;
    if (type === "time" || type === "datetime-local") {
      if (n % 3600 === 0) return word(n / 3600, "Stunde", "Stunden");
      if (n % 60 === 0) return word(n / 60, "Minute", "Minuten");
      return word(n, "Sekunde", "Sekunden");
    }
    if (type === "date") return word(n, "Tag", "Tagen");
    if (type === "week") return word(n, "Woche", "Wochen");
    if (type === "month") return word(n, "Monat", "Monaten");
    return "";
  }
  function invalidMessage(name, validity, attrs) {
    const v = validity || {};
    const a = attrs || {};
    const who = name ? `„${name}“` : "Die Eingabe";
    const fallback = name ? `„${name}“ ist ungültig.` : "Eine Eingabe ist ungültig.";
    if (v.valueMissing) return name ? `„${name}“ fehlt.` : "Ein Pflichtfeld ist leer.";
    // Eigene Prüfung der App (setCustomValidity): ihr Text sagt genauer, was zu ändern ist.
    if (v.customError && a.validationMessage) return String(a.validationMessage);
    const zeichen = (n) => (Number(n) === 1 ? "1 Zeichen" : `${n} Zeichen`);
    const jetzt = a.valueLength != null ? ` (jetzt ${a.valueLength})` : "";
    if (v.badInput) {
      if (a.type === "time") return `${who} ist keine gültige Uhrzeit.`;
      return isTemporal(a.type) ? `${who} ist kein gültiges Datum.` : `${who} ist keine Zahl.`;
    }
    if (v.rangeUnderflow && a.min != null && a.min !== "") {
      return `${who} muss ${isTemporal(a.type) ? "frühestens" : "mindestens"} ${limitText(a.min, a.type)} sein.`;
    }
    if (v.rangeOverflow && a.max != null && a.max !== "") {
      return `${who} darf ${isTemporal(a.type) ? "spätestens" : "höchstens"} ${limitText(a.max, a.type)} sein.`;
    }
    if (v.stepMismatch && a.step != null && a.step !== "" && a.step !== "any") {
      const from = a.min ? ` ab ${limitText(a.min, a.type)}` : "";
      // Zeit- und Datumsfelder zählen step in Sekunden, Tagen, Wochen bzw. Monaten – nie als bloße Zahl nennen.
      if (isTemporal(a.type)) {
        const unit = stepUnit(Number(a.step), a.type);
        return unit ? `${who} geht nur in Schritten von ${unit}${from}.` : fallback;
      }
      // „ganze Zahl“ nur, wenn auch die Schrittbasis (min) ganzzahlig ist; bei min="0.5" sind 0,5 / 1,5 … gültig.
      if (/^1$/.test(String(a.step)) && (a.min == null || a.min === "" || Number.isInteger(Number(a.min)))) return `${who} muss eine ganze Zahl sein.`;
      return `${who} geht nur in Schritten von ${decimal(a.step)}${from}.`;
    }
    if (v.tooShort && a.minLength > 0) return `${who} braucht mindestens ${zeichen(a.minLength)}${jetzt}.`;
    if (v.tooLong && a.maxLength > 0) return `${who} darf höchstens ${zeichen(a.maxLength)} lang sein${jetzt}.`;
    if (v.typeMismatch) {
      if (a.type === "email") return `${who} ist keine gültige E-Mail-Adresse (Form: name@firma.de).`;
      if (a.type === "url") return `${who} braucht eine vollständige Adresse mit https://.`;
    }
    // Muster (pattern): das title-Attribut beschreibt die erwartete Form.
    if (v.patternMismatch && a.title) return `${who}: ${String(a.title).replace(/\.?$/, ".")}`;
    return fallback;
  }

  // In Node (Test shared/dialog.test.js) nur die reinen Helfer, ohne DOM.
  if (typeof module !== "undefined" && module.exports && typeof document === "undefined") {
    module.exports = { labelFor, titleFor, cancelLabelFor, confirmMarkup, toastSpec, toastLabel, toastEvictIndex, TOAST_MAX, esc, friendlyFetchError, LOADING, loadingHtml, invalidMessage, duration };
    return;
  }
  // Die Ansage-Regionen stehen schon vor der ersten Meldung im Dokument — eine Live-Region, die erst
  // zusammen mit ihrem Inhalt entsteht, sagen manche Vorlesehilfen nicht an.
  if (document.body) toastRegion();
  else document.addEventListener("DOMContentLoaded", toastRegion, { once: true });

  root.friendlyFetchError = friendlyFetchError;
  root.stackText = Object.freeze({ LOADING, loadingHtml, loading: setLoading, duration });

  root.stackDialog = Object.freeze({
    trap, release, getFocusable, isOpen,
    open, closeAll, fieldError, clearFieldError, invalidMessage,
    fetchError: friendlyFetchError,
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
  var autoSeq = 0;
  function labelOf(field) {
    var label = (field.labels && field.labels[0]) || (field.closest && field.closest("label"));
    var text = "";
    if (label) {
      // Pflicht-Sternchen (aria-hidden) und „(Pflichtfeld)" für Vorlesehilfen (sr-only) gehören nicht in
      // die Meldung („„Rolle * (Pflichtfeld)“ fehlt.").
      var copy = label.cloneNode(true);
      copy.querySelectorAll('[aria-hidden="true"], .sr-only, input, select, textarea').forEach(function (n) { n.remove(); });
      text = copy.textContent;
    } else text = field.getAttribute("aria-label") || field.placeholder || "";
    return text.replace(/\s+/g, " ").replace(/\(Pflichtfeld\)/, "").replace(/[*:\s]+$/, "").trim();
  }
  // Grund statt „ist ungültig“: kleinster/größter Wert, Schrittweite, Länge, Format (stackDialog.invalidMessage).
  function messageFor(field) {
    var type = field.type || "";
    var attr = function (n) { return field.getAttribute ? field.getAttribute(n) : null; };
    var attrs = {
      type: type,
      min: attr("min"),
      max: attr("max"),
      // Ohne step-Attribut gilt bei Zahlenfeldern Schrittweite 1 (ganze Zahl).
      step: attr("step") || (type === "number" ? "1" : ""),
      minLength: field.minLength,
      maxLength: field.maxLength,
      valueLength: typeof field.value === "string" ? field.value.length : null,
      title: attr("title"),
      validationMessage: field.validationMessage,
    };
    return window.stackDialog.invalidMessage(labelOf(field), field.validity, attrs);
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
    // Meldungen aus stackDialog.fieldError (Serverfehler) weichen — es steht nie beides da (AX-05).
    if (window.stackDialog && window.stackDialog.clearFieldError) window.stackDialog.clearFieldError(form);
    var line = lineFor(form, field);
    if (!line.id) line.id = "stack-auto-invalid-" + ++autoSeq;
    line.textContent = messageFor(field);
    line.hidden = false;
    field.setAttribute("aria-invalid", "true");
    var ids = (field.getAttribute("aria-describedby") || "").split(/\s+/).filter(function (x) { return x && x !== line.id; });
    ids.push(line.id);
    field.setAttribute("aria-describedby", ids.join(" "));
    if (typeof field.focus === "function") field.focus();
    if (typeof line.scrollIntoView === "function") line.scrollIntoView({ block: "nearest" });
  }, true);
  function unlink(field, id) {
    var ids = (field.getAttribute("aria-describedby") || "").split(/\s+/).filter(function (x) { return x && x !== id; });
    if (ids.length) field.setAttribute("aria-describedby", ids.join(" "));
    else field.removeAttribute("aria-describedby");
  }
  function clear(event) {
    var field = event.target;
    if (!field || !field.hasAttribute || !field.hasAttribute("aria-invalid")) return;
    field.removeAttribute("aria-invalid");
    // Meldung aus stackDialog.fieldError an genau diesem Feld: zurücknehmen.
    var own = field.getAttribute("data-field-error-for");
    if (own) {
      field.removeAttribute("data-field-error-for");
      unlink(field, own);
      var ownLine = document.getElementById(own);
      if (ownLine && ownLine.hasAttribute("data-field-error")) ownLine.remove();
    }
    var form = field.form;
    if (!form) return;
    var line = form.querySelector("[data-auto-invalid]");
    if (line) {
      unlink(field, line.id);
      line.hidden = true;
    }
  }
  document.addEventListener("input", clear);
  document.addEventListener("change", clear);
})();

// ----------------------------------------------------------------------------
// Fokus über eine laufende Anfrage halten (Vorschau Design-Welle 2)
// ----------------------------------------------------------------------------
// Viele Apps sperren den Absende-Knopf, solange die Anfrage läuft (disabled). Ein gesperrter Knopf
// verliert den Fokus an <body>; schlug die Anfrage fehl, mussten Tastaturnutzer von vorn tabben (go
// Erstellen, labels Erzeugen, sites Anlegen). Wird der Knopf wieder frei und steht der Fokus noch auf
// <body>, geht er an den Knopf zurück. Hat die App ihn inzwischen woandershin gesetzt (Feld mit Fehler,
// Erfolgsmeldung, neue Ansicht), bleibt er dort.
(function () {
  "use strict";
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  var held = null;
  function idle() { var a = document.activeElement; return !a || a === document.body || a === document.documentElement; }
  new MutationObserver(function (records) {
    for (var i = 0; i < records.length; i++) {
      var el = records[i].target;
      if (el.disabled) {
        if (el === document.activeElement) held = el;
      } else if (el === held) {
        held = null;
        if (el.isConnected && idle()) el.focus({ preventScroll: true });
      }
    }
  }).observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["disabled"] });
})();
