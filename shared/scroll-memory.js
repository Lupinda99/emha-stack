// Scrollposition in allen Apps (Nutzermeldung 2026-09-29: „nach einem Klick auf ein Element, z. B.
// ein Gerät in einer Liste, springt die Seite wieder nach oben").
//
// Ursache war überall dieselbe: eine App baut ihre Ansicht per innerHTML neu, zeigt dabei kurz einen
// Ladezustand, die Seite schrumpft — und der Browser kappt die Scrollposition auf das, was noch da
// ist (meist 0). Keine App scrollt selbst nach oben. Vorher gab es nur in doku eine eigene Lösung
// (doku/public/scroll-memory.js); das hier ist dieselbe Regel für alle, ohne Verdrahten je App:
//
//   - Zurück/Vorwärts (und Neuladen): der Verlaufseintrag trägt die gemerkte Position
//     (history.state.stackScroll) → genau dorthin zurück, sobald die Ansicht wieder steht.
//   - Neue Adresse innerhalb DERSELBEN Ansicht (anderes Gerät in Kunde › Geräte, anderer Filter,
//     anderer Abschnitt): Position halten.
//   - Neue Adresse in einer anderen Ansicht: nach oben, wie bei jedem Seitenwechsel.
//   - Neuaufbau ohne Adresswechsel (nach Speichern, Filtern, Aufklappen): Position halten.
//
// Mittel: solange eine Ansicht neu aufgebaut wird, hält <html> seine bisherige Höhe (min-height),
// damit der Browser nichts kappt; steht der Inhalt (kurz keine DOM-Änderung und kein Ladezustand
// mehr, höchstens 4 s), wird die Sperre gelöst. Ist der neue Inhalt wirklich kürzer, kappt der
// Browser danach — richtig so. Scrollt oder tippt die Person währenddessen, gilt sofort ihre Position.
// Eine App kann das Ende ihres Aufbaus auch selbst melden: window.stackScroll.settled().
//
// Geladen von app-shell.js (loadCommon). Reine Regeln (viewKey, scrollPlan) ohne DOM, getestet in
// shared/scroll-memory.test.js.
(function (root) {
  "use strict";

  // Die Ansicht einer Adresse: bei Kundenseiten Kunde + Reiter (#/kunden/1/geraete/5 und
  // #/kunden/1/geraete/7 sind dieselbe), sonst die ersten zwei Segmente (#/rmm/gruppen/3). Die
  // Hash-Abfrage (?filter=) zählt nicht.
  function viewKey(hash) {
    const path = String(hash || "").replace(/^#/, "").split("?")[0];
    const parts = path.split("/").filter(Boolean);
    if (parts[0] === "kunden" && parts.length >= 2) return parts.slice(0, 3).join("/");
    return parts.slice(0, 2).join("/");
  }

  // prevHash: Adresse vor dem Wechsel (null beim ersten Laden); nextHash: neue Adresse;
  // savedY: im Verlaufseintrag gemerkte Position oder null; currentY: aktuelle Position.
  // Ergebnis: { mode: "restore" | "keep" | "top", y }.
  function scrollPlan({ prevHash, nextHash, savedY, currentY }) {
    if (typeof savedY === "number" && Number.isFinite(savedY) && savedY >= 0) return { mode: "restore", y: savedY };
    if (prevHash != null && viewKey(prevHash) === viewKey(nextHash)) return { mode: "keep", y: Math.max(0, Number(currentY) || 0) };
    return { mode: "top", y: 0 };
  }

  // Nur Routen-Adressen steuern die Position. Anker (#abschnitt) und Zustands-Hashes wie
  // #probleme=… (Dashboard-Dialog) enthalten keinen „/" — dort bleibt die Seite, wo sie ist, und die
  // letzte Routen-Adresse bleibt Vergleichsbasis.
  function isRoute(hash) {
    const h = String(hash || "");
    return h === "" || h === "#" || h.includes("/");
  }

  const pure = { viewKey, scrollPlan, isRoute };
  if (typeof module === "object" && module.exports) module.exports = pure;
  if (typeof document === "undefined" || !root.history) return;
  if (root.stackScroll) return;

  const QUIET_MS = 180;
  const MAX_LOCK_MS = 4000;
  // Woran man einen Ladezustand erkennt (tokens.css „ZUSTAND — laden“): solange so etwas in der
  // Seite steht, kommt der eigentliche Inhalt noch — die Sperre bleibt.
  const LOADING = 'main .loading-state, main [class^="skeleton"], main [class*=" skeleton"], main [aria-busy="true"]';
  const html = document.documentElement;
  let lastHash = location.hash;
  let knownY = window.scrollY;
  let target = null;        // Position, die während einer Sperre gilt
  let lockTimer = null;
  let quietTimer = null;
  let saveTimer = null;
  let moQueued = false;

  if ("scrollRestoration" in history) history.scrollRestoration = "manual";

  function savedY() {
    const s = history.state;
    return s && typeof s.stackScroll === "number" ? s.stackScroll : null;
  }
  function save(y) {
    try {
      history.replaceState(Object.assign({}, history.state || {}, { stackScroll: Math.round(y) }), "");
    } catch (e) { /* Safari drosselt replaceState — dann eben ohne */ }
  }

  function unlock() {
    clearTimeout(lockTimer);
    clearTimeout(quietTimer);
    lockTimer = quietTimer = null;
    target = null;
    html.style.minHeight = "";
  }
  // Inhalt steht: Sperre lösen und die gehaltene Position (so weit es die Seite hergibt) setzen.
  function release() {
    if (target == null) return unlock();
    const y = target;
    unlock();
    if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
    knownY = window.scrollY;
  }
  function settleSoon() {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      if (document.querySelector(LOADING)) return settleSoon(); // Daten kommen noch
      release();
    }, QUIET_MS);
  }
  // Seite mindestens so hoch halten, dass y erreichbar bleibt, und dorthin scrollen.
  function hold(y) {
    target = y;
    // Immer setzen: so kann der Browser während der Sperre nichts kappen, und jede Scrollbewegung
    // weg von target stammt von der Person oder der App selbst (siehe scroll-Handler).
    html.style.minHeight = Math.ceil(y + window.innerHeight) + "px";
    if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
    clearTimeout(lockTimer);
    lockTimer = setTimeout(release, MAX_LOCK_MS);
    settleSoon();
  }

  window.addEventListener("scroll", () => {
    if (target != null) {
      // Eigenes scrollTo landet auf target. Alles andere (Scrollbalken, scrollIntoView der App,
      // Sprung zu einem Abschnitt) ist gewollt — dann gilt diese Position, nicht dagegen ankämpfen.
      if (Math.abs(window.scrollY - target) <= 1) return;
      unlock();
    }
    knownY = window.scrollY;
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (target == null) save(window.scrollY);
    }, 250);
  }, { passive: true });

  // Scrollt oder tippt die Person selbst, gilt ihre Position — nie gegen sie ankämpfen.
  const userMoves = () => {
    if (target == null) return;
    unlock();
    knownY = window.scrollY;
  };
  for (const ev of ["wheel", "touchstart", "keydown", "pointerdown"]) window.addEventListener(ev, userMoves, { passive: true, capture: true });

  // Capture: vor dem hashchange-Handler der App, also bevor sie ihre Ansicht leert.
  window.addEventListener("hashchange", () => {
    const next = location.hash;
    if (!isRoute(next)) return;
    const plan = scrollPlan({ prevHash: lastHash, nextHash: next, savedY: savedY(), currentY: knownY });
    lastHash = next;
    if (plan.mode === "top") {
      unlock();
      knownY = 0;
      window.scrollTo(0, 0);
      return;
    }
    hold(plan.y);
  }, true);

  // Neuaufbau ohne Adresswechsel: kann die Seite die aktuelle Position nicht mehr tragen (Inhalt
  // geleert, Ladezustand), sofort halten, bis der Inhalt wieder steht.
  // Gebündelt je Frame: scrollHeight erzwingt ein Layout, und Apps mit Polling ändern oft das DOM.
  const mo = new MutationObserver(() => {
    if (moQueued) return;
    moQueued = true;
    requestAnimationFrame(onMutations);
  });
  function onMutations() {
    moQueued = false;
    if (target != null) {
      if (Math.abs(window.scrollY - target) > 1 && html.scrollHeight >= target + window.innerHeight) window.scrollTo(0, target);
      settleSoon();
      return;
    }
    if (knownY > 0 && html.scrollHeight < knownY + window.innerHeight) hold(knownY);
  }
  mo.observe(document.body, { childList: true, subtree: true });

  // Seiten, die per pushState navigieren (know/handbuch.js): Zurück/Vorwärts stellt die im
  // Verlaufseintrag gemerkte Position wieder her — scrollRestoration steht ja auf „manual".
  window.addEventListener("popstate", () => {
    const y = savedY();
    if (y != null) hold(y);
  });

  // Neuladen/Erstaufruf mit gemerkter Position (Zurück aus einer anderen App, F5).
  const initial = savedY();
  if (initial != null && initial > 0) hold(initial);

  root.stackScroll = Object.assign({ settled: release }, pure);
})(typeof window !== "undefined" ? window : globalThis);
