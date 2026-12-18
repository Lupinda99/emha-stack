// shared/copy.js — Kopieren und Geheimnis aufdecken, einmal für alle Apps (WZ-03, DK-13, Welle 2).
//
// Vorher fünf verschiedene Kopier-Rückmeldungen (Häkchen ohne Wort, Farbe allein, nur Titel, gar
// keine), keine Ansage für Vorlesehilfen; aufgedeckte Passwörter blieben offen, bis neu gezeichnet wurde.
//
// Kopieren:
//   copyBtn.addEventListener("click", () => stackCopy(copyBtn, input.value));
//   stackCopy(btn, () => loadSecret("copy"), { announce: "Passwort kopiert" });   // Wert erst beim Klick holen
//   stackCopy.wire(scope);   // alle [data-copy="Text"] und [data-copy-target="#id"] im Bereich (einmalig)
//   stackCopy.scheduleClear(text, 30000);   // Zwischenablage leeren, wenn dann noch derselbe Text drinsteht
// Rückmeldung: Häkchen plus Wort „Kopiert“ (bei reinen Zeichenknöpfen als kleine Marke am Knopf), Ansage
// über eine höfliche Live-Region, nach 1,5 s zurück. Fehler: stackDialog.error mit verständlichem Text.
// Rückgabe: Promise<boolean> (true = kopiert).
//
// Geheimnis aufdecken:
//   const r = stackReveal(eyeBtn, input);                                   // Eingabefeld: type password ↔ text
//   const r = stackReveal(eyeBtn, input, { load: () => pristine ? fetchSecret() : undefined });  // Feldwert erst beim Aufdecken holen
//   const r = stackReveal(eyeBtn, valueEl, { load: () => fetchSecret() });  // Text in einem Element, Maske „••••••••“
//   r.hide(); r.show(); r.shown;  r.destroy();
// Der Knopf trägt aria-pressed (Name bleibt „Passwort anzeigen“), title „Anzeigen“/„Verbergen“, das Zeichen
// wechselt zwischen Auge und durchgestrichenem Auge. Nach 30 s (opts.ms) und sobald der Tab in den Hintergrund
// geht (visibilitychange), wird wieder maskiert.
(function (root) {
  "use strict";

  const COPIED_MS = 1500;
  const REVEAL_MS = 30000;
  const MASK = "••••••••";
  const TEXT = {
    copied: "Kopiert",
    copyFailed: "Kopieren hat nicht geklappt. Bitte den Text markieren und mit Strg+C kopieren.",
    nothing: "Es gibt nichts zu kopieren.",
    show: "Anzeigen",
    hide: "Verbergen",
    empty: "(leer)",
  };

  // Zustand der Rückmeldung je Knopf (zum Zurücksetzen bei schnellem Doppelklick).
  const flashState = typeof WeakMap === "function" ? new WeakMap() : null;

  // Kopierfehler sind meist technisch („Document is not focused“, NotAllowedError): dann der eigene Satz.
  // Ein Fehler aus dem Laden des Werts (z. B. Server sagt „Keine Berechtigung“) wird weitergegeben.
  function failText(err) {
    const msg = err && typeof err.message === "string" ? err.message : "";
    if (!msg || /clipboard|not focused|notallowed|permission|denied|secure context|writeText/i.test(msg) || (err && err.name === "NotAllowedError")) return TEXT.copyFailed;
    if (root && typeof root.friendlyFetchError === "function") return root.friendlyFetchError(err);
    return msg;
  }

  // Ist der Knopf ein reiner Zeichenknopf (kein sichtbarer Text)? Dann steht „Kopiert“ als Marke daneben,
  // statt den Knopf breiter zu machen und das Feld daneben zu verschieben.
  function iconOnly(btn) {
    return !String(btn.textContent || "").trim();
  }

  function liveRegion() {
    if (typeof document === "undefined") return null;
    let r = document.getElementById("stack-copy-live");
    if (!r && document.body) {
      r = document.createElement("div");
      r.id = "stack-copy-live";
      r.className = "sr-only";
      r.setAttribute("role", "status");
      r.setAttribute("aria-live", "polite");
      document.body.appendChild(r);
    }
    return r;
  }
  function announce(text) {
    const r = liveRegion();
    if (!r) return;
    r.textContent = "";
    setTimeout(() => { r.textContent = text; }, 60);
  }

  function icon(name, size) {
    return root && root.stackIcon ? root.stackIcon(name, size) : "";
  }

  // Nächster Vorfahr, der waagrecht abschneidet (z. B. .table-wrap mit overflow-x:auto), sonst null.
  function clippingAncestor(el) {
    const cs = root && typeof root.getComputedStyle === "function" ? root.getComputedStyle : null;
    for (let p = el && el.parentElement; cs && p && p.nodeType === 1; p = p.parentElement) {
      const ox = cs(p).overflowX;
      if (ox && ox !== "visible") return p;
    }
    return null;
  }

  // Linker Rand, an dem die Marke noch sichtbar ist: der Fensterrand oder der abschneidende Vorfahr,
  // je nachdem, was weiter rechts liegt.
  function visibleLeft(el) {
    const clip = clippingAncestor(el);
    return clip ? Math.max(0, clip.getBoundingClientRect().left) : 0;
  }

  // Rechter Rand, an dem die Marke noch sichtbar ist (Gegenstück zu visibleLeft).
  function visibleRight(el) {
    const right = root && typeof root.innerWidth === "number" ? root.innerWidth : Infinity;
    const clip = clippingAncestor(el);
    return clip ? Math.min(right, clip.getBoundingClientRect().right) : right;
  }

  // Wohin mit der Marke „✓ Kopiert“ (W3 Punkt 4)? Sie ist breiter als ein Zeichenknopf und lag bisher immer
  // links über dem Nachbarn – meist dem Auge-Knopf. Jetzt: zuerst links (rechtsbündig am Knopf), sonst rechts
  // (linksbündig), jeweils an den sichtbaren Rand geschoben; überdeckt sie auf beiden Seiten ein anderes
  // Bedienelement, entfällt sie: Häkchen im Knopf, das Wort kommt über die Live-Region (stackCopy sagt immer an).
  // Rein: btn = {left, right, top, bottom}, width = Breite der Marke, obstacles = Rechtecke anderer
  // Bedienelemente, bounds = {left, right} (sichtbarer Bereich). Rückgabe { side: "left"|"right"|null, shift }.
  // shift = Verschiebung in px nach rechts (+) bzw. links (−) gegenüber der bündigen Lage.
  function chooseFlagSide(btn, width, obstacles, bounds) {
    const edgeL = (bounds && Number.isFinite(bounds.left) ? bounds.left : -Infinity) + 4;
    const edgeR = (bounds && Number.isFinite(bounds.right) ? bounds.right : Infinity) - 4;
    const hits = (l, r) => (obstacles || []).some((o) => o && o.right - 0.5 > l && o.left + 0.5 < r && o.bottom - 0.5 > btn.top && o.top + 0.5 < btn.bottom);
    // links: rechtsbündig am Knopf, am linken Rand nach rechts geschoben
    const l = btn.right - width;
    const shiftL = l < edgeL ? edgeL - l : 0;
    if (!hits(l + shiftL, btn.right + shiftL)) return { side: "left", shift: shiftL };
    // rechts: linksbündig am Knopf, am rechten Rand nach links geschoben
    const r = btn.left + width;
    const shiftR = r > edgeR ? edgeR - r : 0;
    if (!hits(btn.left + shiftR, r + shiftR)) return { side: "right", shift: shiftR };
    return { side: null, shift: 0 };
  }

  // Andere Bedienelemente in der Nähe des Knopfs (Knöpfe, Links, Felder) – ihre Rechtecke. Nur aus dem
  // Stapel des Knopfs: steht er in einem Dialog, Panel oder Sheet, zählen die Knöpfe der Seite dahinter
  // nicht (sie sind verdeckt). Unsichtbares (visibility: hidden, z. B. die eingeklappte Seitenleiste der
  // Arbeitsfläche) zählt ebenfalls nicht.
  const CONTROLS = "button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [tabindex]:not([tabindex='-1'])";
  const LAYER = ".dialog-card, .overlay, .sidepanel, .sheet, [role=dialog], dialog";
  function isHidden(el) {
    if (typeof el.checkVisibility === "function") return !el.checkVisibility({ visibilityProperty: true });
    const cs = root && typeof root.getComputedStyle === "function" ? root.getComputedStyle : null;
    return !!(cs && cs(el).visibility === "hidden");
  }
  function obstaclesAround(btn) {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return [];
    const layer = (typeof btn.closest === "function" && btn.closest(LAYER)) || document;
    const out = [];
    for (const el of layer.querySelectorAll(CONTROLS)) {
      if (el === btn || (btn.contains && btn.contains(el)) || (el.contains && el.contains(btn))) continue;
      if (isHidden(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.height) out.push(r);
    }
    return out;
  }

  // Marke setzen: Seite wählen und verschieben, sonst entfernen. Rückgabe wie chooseFlagSide.
  function placeFlag(btn, flag) {
    if (!flag || typeof flag.getBoundingClientRect !== "function" || typeof btn.getBoundingClientRect !== "function") return { side: "left", shift: 0 };
    const b = btn.getBoundingClientRect();
    const width = flag.getBoundingClientRect().width;
    const pick = chooseFlagSide(b, width, obstaclesAround(btn), { left: visibleLeft(flag), right: visibleRight(flag) });
    if (pick.side === "left") {
      if (pick.shift) flag.style.right = `${-pick.shift}px`;
    } else if (pick.side === "right") {
      flag.style.right = "auto";
      flag.style.left = `${pick.shift}px`;
      flag.classList && flag.classList.add("is-right");
    } else {
      flag.remove();
    }
    return pick;
  }

  function flash(btn, opts) {
    const prev = flashState && flashState.get(btn);
    if (prev) { clearTimeout(prev.timer); prev.restore(); }
    const before = { html: btn.innerHTML, title: btn.getAttribute("title") };
    const size = Number(opts.iconSize) || 16;
    btn.classList.add("is-copied");
    btn.setAttribute("title", TEXT.copied);
    if (iconOnly(btn)) {
      // Reiner Zeichenknopf: Häkchen im Knopf, dazu die Marke (Häkchen + Wort) neben dem Knopf – aber nur
      // dort, wo sie kein anderes Bedienelement überdeckt (placeFlag); am Rand des Fensters eingefangen.
      btn.innerHTML = icon("check", size) + `<span class="copy-flag" aria-hidden="true">${icon("check", 14)}${TEXT.copied}</span>`;
      const flag = btn.querySelector && btn.querySelector(".copy-flag");
      if (flag) placeFlag(btn, flag);
    } else {
      btn.innerHTML = icon("check", size) + `<span aria-hidden="true">${TEXT.copied}</span>`;
    }
    const restore = () => {
      btn.classList.remove("is-copied");
      btn.innerHTML = before.html;
      if (before.title == null) btn.removeAttribute("title");
      else btn.setAttribute("title", before.title);
      if (flashState) flashState.delete(btn);
    };
    const timer = setTimeout(restore, Number(opts.ms) || COPIED_MS);
    if (flashState) flashState.set(btn, { timer, restore });
  }

  // Ältere Browser oder Seiten ohne Clipboard-API: unsichtbares Textfeld + execCommand.
  function legacyCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.className = "sr-only";
    document.body.appendChild(ta);
    const active = document.activeElement;
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } finally {
      ta.remove();
      if (active && typeof active.focus === "function") active.focus();
    }
    if (!ok) throw new Error("clipboard");
  }

  async function write(text) {
    const nav = root && root.navigator;
    if (typeof text === "function") {
      // Wert erst beim Klick laden (Geheimnis vom Server). Safari verlangt, dass clipboard.write noch im
      // Klick beginnt — deshalb ClipboardItem mit Promise, wo es das gibt.
      if (nav && nav.clipboard && typeof nav.clipboard.write === "function" && typeof root.ClipboardItem === "function") {
        let loaded = null;
        const blob = Promise.resolve(text()).then((v) => {
          loaded = String(v == null ? "" : v);
          if (!loaded) throw Object.assign(new Error(TEXT.nothing), { nothing: true });
          return new Blob([loaded], { type: "text/plain" });
        });
        // Das Versprechen geht an ClipboardItem; lehnt der Browser clipboard.write ab, bevor er es liest (Chrome bei leerem
        // Wert), blieb seine Ablehnung unbehandelt und löste einen pageerror aus – behandelt wird sie unten über write()/await.
        blob.catch(() => {});
        try {
          await nav.clipboard.write([new root.ClipboardItem({ "text/plain": blob })]);
          return;
        } catch (err) {
          if (err && err.nothing) throw err;
          if (loaded === null) await blob; // Ladefehler weitergeben
          // ClipboardItem abgelehnt (z. B. Firefox-Varianten): mit dem geladenen Text erneut.
          return write(loaded);
        }
      }
      return write(await text());
    }
    const value = String(text == null ? "" : text);
    if (!value) throw Object.assign(new Error(TEXT.nothing), { nothing: true });
    if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
      try {
        await nav.clipboard.writeText(value);
        return;
      } catch (err) {
        if (typeof document === "undefined" || typeof document.execCommand !== "function") throw err;
      }
    }
    legacyCopy(value);
  }

  async function stackCopy(btn, text, options) {
    const opts = options || {};
    try {
      await write(text);
    } catch (err) {
      const msg = err && err.nothing ? TEXT.nothing : failText(err);
      if (opts.onError) opts.onError(err, msg);
      else if (root && root.stackDialog) root.stackDialog.error(msg);
      return false;
    }
    if (btn && btn.nodeType === 1) flash(btn, opts);
    announce(opts.announce || TEXT.copied);
    return true;
  }

  // Delegation für einfache Fälle: data-copy="Text" kopiert den Text, data-copy-target="#id" den Wert
  // (input/textarea) bzw. den Text des Elements. data-copy-announce setzt die Ansage.
  function wire(scope) {
    const el = scope || (typeof document !== "undefined" ? document : null);
    if (!el || el.__stackCopyWired) return;
    el.__stackCopyWired = true;
    el.addEventListener("click", (ev) => {
      const btn = ev.target.closest && ev.target.closest("[data-copy], [data-copy-target]");
      if (!btn || !el.contains(btn)) return;
      ev.preventDefault();
      let value = btn.getAttribute("data-copy");
      if (value == null) {
        const sel = btn.getAttribute("data-copy-target");
        const target = sel ? document.querySelector(sel.startsWith("#") || /[.\[]/.test(sel) ? sel : `#${sel}`) : null;
        value = target ? ("value" in target ? target.value : target.textContent) : "";
      }
      stackCopy(btn, value, { announce: btn.getAttribute("data-copy-announce") || undefined });
    });
  }

  // Zwischenablage später leeren, aber nur, wenn noch derselbe Text drinsteht (sonst risse man ein
  // frisches, unabhängiges Kopierergebnis weg). Ein Zeitgeber für alle: ein neuer Aufruf ersetzt den alten.
  // Ohne Lesezugriff (Berechtigung fehlt, Tab nicht fokussiert) passiert nichts. Rückgabe: Abbrechen-Funktion.
  //   if (await stackCopy(btn, pw)) stackCopy.scheduleClear(pw, 30000);
  let clearTimer = null;
  function scheduleClear(text, ms) {
    if (clearTimer) clearTimeout(clearTimer);
    const expected = String(text == null ? "" : text);
    const timer = setTimeout(async () => {
      if (clearTimer === timer) clearTimer = null;
      const nav = root && root.navigator;
      if (!expected || !nav || !nav.clipboard || typeof nav.clipboard.readText !== "function") return;
      try {
        if ((await nav.clipboard.readText()) === expected) await nav.clipboard.writeText("");
      } catch {
        // lieber nichts tun als versehentlich etwas anderes löschen
      }
    }, ms === 0 ? 0 : Number(ms) || REVEAL_MS);
    clearTimer = timer;
    return () => { clearTimeout(timer); if (clearTimer === timer) clearTimer = null; };
  }

  // --- Geheimnis aufdecken -------------------------------------------------------------------
  // Ein einziger visibilitychange-Hörer für alle Aufdeckungen: Apps zeichnen ihre Listen neu und verdrahten
  // erneut, ohne destroy() zu rufen — ein Hörer je Aufruf sammelte sich sonst an document an.
  const revealed = new Set(); // { btn, target, hide }
  let visibilityWired = false;
  function prune() {
    revealed.forEach((r) => { if (r.btn.isConnected === false) revealed.delete(r); });
  }
  function onVisibility() {
    prune();
    if (document.hidden) revealed.forEach((r) => r.hide());
  }
  function track(entry) {
    prune();
    revealed.add(entry);
    if (!visibilityWired && typeof document !== "undefined") {
      visibilityWired = true;
      document.addEventListener("visibilitychange", onVisibility);
    }
  }
  // Nur das Zeichen tauschen: sichtbares Wort und sr-only-Beschriftung im Knopf bleiben stehen.
  function swapSvg(btn, html) {
    const svg = btn.querySelector("svg");
    if (svg && html) svg.outerHTML = html;
  }

  function stackReveal(btn, target, options) {
    const opts = options || {};
    const isInput = target && /^(INPUT|TEXTAREA)$/.test(target.tagName);
    const mask = opts.mask || MASK;
    const ms = opts.ms === 0 ? 0 : Number(opts.ms) || REVEAL_MS;
    const size = Number(opts.iconSize) || 16;
    let shown = false;
    let timer = null;
    let cached = null;
    let busy = false;

    function paint() {
      btn.setAttribute("aria-pressed", String(shown));
      btn.setAttribute("title", shown ? TEXT.hide : TEXT.show);
      btn.classList.toggle("active", shown);
      if (opts.swapIcon !== false) swapSvg(btn, icon(shown ? "eye-off" : "eye", size));
    }
    function hide() {
      clearTimeout(timer);
      timer = null;
      if (!shown) return;
      shown = false;
      if (isInput) {
        target.type = "password";
      } else {
        target.textContent = mask;
        target.setAttribute("data-revealed", "false");
      }
      if (opts.forget) cached = null;
      paint();
      if (typeof opts.onHide === "function") opts.onHide();
    }
    // Wert über opts.load holen; Ladeanzeige über aria-disabled/aria-busy. Fehler: Meldung, Rückgabe undefined.
    async function loadValue() {
      busy = true;
      // Nicht disabled: ein fokussierter Knopf verlöre dabei den Fokus (er fiele auf <body>).
      btn.setAttribute("aria-disabled", "true");
      btn.setAttribute("aria-busy", "true");
      try {
        return { value: await opts.load() };
      } catch (err) {
        const msg = root && root.friendlyFetchError ? root.friendlyFetchError(err) : (err && err.message) || TEXT.copyFailed;
        if (root && root.stackDialog) root.stackDialog.error(msg);
        return null;
      } finally {
        busy = false;
        btn.removeAttribute("aria-disabled");
        btn.removeAttribute("aria-busy");
      }
    }
    async function show() {
      if (shown || busy) return;
      if (!isInput) {
        let value = cached;
        if (value === null) {
          if (typeof opts.load === "function") {
            const got = await loadValue();
            if (!got) return;
            value = String(got.value ?? "");
          } else {
            value = target.getAttribute("data-secret") || "";
          }
          cached = value;
        }
        target.textContent = value || TEXT.empty;
        target.setAttribute("data-revealed", "true");
      } else {
        // Eingabefeld: load (falls gesetzt) läuft vor jedem Aufdecken und darf undefined liefern (= Feld hat
        // den Wert schon). Ein geliefertes Ergebnis kommt ins Feld – z. B. ein gespeichertes Passwort, das
        // erst beim ersten Aufdecken vom Server geholt wird.
        if (typeof opts.load === "function") {
          const got = await loadValue();
          if (!got) return;
          if (got.value != null) target.value = String(got.value);
        }
        target.type = "text";
      }
      shown = true;
      paint();
      if (ms > 0) timer = setTimeout(hide, ms);
      if (typeof opts.onShow === "function") opts.onShow();
    }
    const onClick = () => {
      if (busy) return;
      return shown ? hide() : show();
    };
    const entry = { btn, target, hide };
    btn.addEventListener("click", onClick);
    track(entry);
    // Fester Name: ohne aria-label und ohne sichtbaren Text käme er aus dem wechselnden title
    // („Verbergen, gedrückt“). So bleibt er „Anzeigen“/„Passwort anzeigen“, aria-pressed trägt den Zustand.
    if (!btn.hasAttribute("aria-label") && !btn.hasAttribute("aria-labelledby") && !String(btn.textContent || "").trim()) {
      btn.setAttribute("aria-label", btn.getAttribute("title") || TEXT.show);
    }
    if (!btn.hasAttribute("aria-pressed")) btn.setAttribute("aria-pressed", "false");
    if (!btn.getAttribute("title")) btn.setAttribute("title", TEXT.show);
    return {
      show, hide,
      get shown() { return shown; },
      // Wert für Kopieren ohne erneuten Abruf (null, solange nie aufgedeckt).
      get value() { return isInput ? target.value : cached; },
      destroy() {
        hide();
        btn.removeEventListener("click", onClick);
        revealed.delete(entry);
      },
    };
  }

  stackCopy.wire = wire;
  stackCopy.scheduleClear = scheduleClear;
  stackCopy.TEXT = TEXT;
  stackReveal.MASK = MASK;
  stackReveal.MS = REVEAL_MS;

  if (typeof module !== "undefined" && module.exports) module.exports = { stackCopy, stackReveal, revealed, failText, iconOnly, chooseFlagSide, placeFlag, obstaclesAround, TEXT, MASK, REVEAL_MS, COPIED_MS };
  if (root && typeof document !== "undefined") {
    root.stackCopy = stackCopy;
    root.stackReveal = stackReveal;
    // Live-Region schon beim Laden anlegen — eine Region, die erst mit ihrem Inhalt entsteht, sagen
    // manche Vorlesehilfen nicht an.
    if (document.body) liveRegion();
    else document.addEventListener("DOMContentLoaded", liveRegion, { once: true });
  }
})(typeof window !== "undefined" ? window : globalThis);
