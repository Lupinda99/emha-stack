// racks-canvas-ui.js — Zeichenfläche mit Zoom und Verschieben für Raumansicht und „Schränke nebeneinander“, dazu der
// Zoomregler der Schrankansicht (Höchstgröße, 2026-12-21). Rechnung ohne DOM in racks-canvas.js (window.dokuRackCanvas).
//
// Bedienung der Fläche: „Alles zeigen“ (Vorgabe beim Öffnen) passt alle Schränke in Breite und Höhe ein; Knöpfe + und −,
// Strg + Mausrad, Zwei-Finger-Zoom und die Tasten + − 0 zoomen; Ziehen auf der Fläche und die Pfeiltasten verschieben.
// „Vollbild“ klappt Kopf und Kennzahlen ein. Gezeigt wird mit CSS transform — die Zeichnung wird beim Zoomen nicht neu
// gebaut. Der Ausschnitt bleibt über Neuzeichnen (Patchen) erhalten und steht in der Adresse (?ausschnitt=…), sobald man
// selbst zoomt oder verschiebt.

const rcViews = new Map(); // Schlüssel der Ansicht → { t, user }
let rcFullOn = false;
const rcHandles = new Set();
const rcPointer = () => (window.matchMedia && window.matchMedia("(pointer: coarse)").matches ? "coarse" : "fine");

// Neue Ansicht geöffnet (nicht nur neu gezeichnet): Ausschnitt aus der Adresse, sonst „Alles zeigen“.
function rackCanvasOpen(key) {
  rcViews.delete(key);
  const q = new URLSearchParams((location.hash.split("?")[1] || ""));
  const v = window.dokuRackCanvas.parseViewParam(q.get("ausschnitt"));
  if (v) rcViews.set(key, { fromParam: v, user: true });
}

function rackCanvasHtml(key, inner, { label = "Zeichnung", help = "", tools = "" } = {}) {
  const id = `rc-help-${String(key).replace(/[^\w-]/g, "-")}`;
  return `<div class="rc${rcFullOn ? " is-full" : ""}" data-rc="${escapeHtml(key)}">
    <div class="rc-tools no-print" role="toolbar" aria-label="Ansicht: Zoom und Vollbild">
      <button type="button" class="btn btn-secondary btn-sm" data-rc-fit aria-pressed="false">Alles zeigen</button>
      <button type="button" class="btn btn-ghost btn-sm btn-icon" data-rc-zoom="-1" aria-label="Verkleinern" title="Verkleinern (−)">−</button>
      <output class="rc-zoom-value" aria-live="polite">100 %</output>
      <button type="button" class="btn btn-ghost btn-sm btn-icon" data-rc-zoom="1" aria-label="Vergrößern" title="Vergrößern (+)">+</button>
      <button type="button" class="btn btn-ghost btn-sm" data-rc-full aria-pressed="${rcFullOn}">${rcFullOn ? "Vollbild beenden" : "Vollbild"}</button>
      <span class="muted text-sm rc-ports-note" data-rc-ports-note aria-live="polite"></span>
      ${tools}
    </div>
    <div class="rc-viewport" tabindex="0" role="region" aria-label="${escapeHtml(label)}" aria-describedby="${id}">
      <div class="rc-stage">${inner}<svg class="rc-overlay" aria-hidden="true" width="1" height="1"><line class="rc-rubber" x1="0" y1="0" x2="0" y2="0" visibility="hidden"/></svg></div>
    </div>
    <p class="muted text-sm rc-help no-print" id="${id}">${help || "Strg + Mausrad, Zwei-Finger-Zoom oder + und − zoomen, 0 zeigt alles; Ziehen auf der Fläche oder die Pfeiltasten verschieben."}</p>
  </div>`;
}

// Fläche verdrahten. opts: fontPx (Schrift der Geräte in Zeichen-Pixeln), portPx (typische Anschlussgröße, 0 = keine
// Anschlüsse), fitMax (größter Maßstab beim Einpassen: Höchstgröße einer HE), onLive(live) (Anschlüsse klickbar?).
function wireRackCanvas(root, key, opts = {}) {
  const C = window.dokuRackCanvas;
  const vp = root.querySelector(".rc-viewport");
  const stage = root.querySelector(".rc-stage");
  const overlay = root.querySelector(".rc-overlay");
  const rubber = root.querySelector(".rc-rubber");
  const out = root.querySelector(".rc-zoom-value");
  const fitBtn = root.querySelector("[data-rc-fit]");
  const note = root.querySelector("[data-rc-ports-note]");
  const fontPx = opts.fontPx || 12;
  const portPx = opts.portPx || 0;
  const fitMax = opts.fitMax || 2;
  let content = { w: 1, h: 1 };
  let view = { w: 1, h: 1 };
  let t = { scale: 1, x: 0, y: 0 };
  let user = false;
  let rubberFrom = null;
  let lastLive = null;
  let lastScale = null;
  let addrTimer = null;
  // Seiten-Scroll (opts.pageScroll, Schränke nebeneinander): die Fläche ist so hoch wie die Zeichnung, senkrecht rollt
  // die Seite; gezoomt und waagerecht verschoben wird in der Fläche.
  const pageScroll = !!opts.pageScroll;
  root.classList.toggle("is-page-scroll", pageScroll);
  if (pageScroll) root.classList.remove("is-full"); // Vollbild gibt es hier nicht: die Seite rollt.

  const sizeViewport = () => {
    if (pageScroll) {
      view = { w: vp.clientWidth || 1, h: view.h || 1 };
      return;
    }
    const top = vp.getBoundingClientRect().top + window.scrollY;
    // Patch-Modus (kompakte, klebende Leiste): die Fläche füllt das Fenster unter der Leiste, wenn zu ihr gerollt ist.
    const sticky = !rcFullOn && document.querySelector("#view .patch-bar.is-compact");
    const tools = root.querySelector(".rc-tools");
    const h = sticky
      ? window.innerHeight - rcStickyTop() - (tools ? tools.offsetHeight + 8 : 0) - 16
      : window.innerHeight - Math.min(top, window.innerHeight * (rcFullOn ? 0.3 : 0.45)) - 16;
    vp.style.height = `${Math.max(260, Math.round(h))}px`;
    view = { w: vp.clientWidth || 1, h: vp.clientHeight || 1 };
  };
  // Mehrere Reihen (opts.arrange): untereinander oder nebeneinander — je nachdem, was im Fenster größer zeigt. Entschieden
  // wird nur beim Einpassen, damit ein gewählter Ausschnitt nicht verrutscht.
  const arrange = () => {
    if (!opts.arrange) return;
    const size = () => ({ w: Math.max(1, stage.offsetWidth), h: Math.max(1, stage.offsetHeight) });
    stage.classList.remove("is-across");
    const down = C.fit(size(), view, { max: fitMax }).scale;
    stage.classList.add("is-across");
    const across = C.fit(size(), view, { max: fitMax }).scale;
    stage.classList.toggle("is-across", across > down * 1.05);
  };
  const measure = () => {
    content = { w: Math.max(1, stage.offsetWidth), h: Math.max(1, stage.offsetHeight) };
    overlay.setAttribute("width", content.w);
    overlay.setAttribute("height", content.h);
  };
  const pageAvailH = () => Math.max(200, window.innerHeight - rcStickyTop() - 16);
  const fitT = () => {
    if (!pageScroll) return C.fit(content, view, { max: fitMax });
    const f = C.fit(content, { w: view.w, h: pageAvailH() }, { max: fitMax });
    return { scale: f.scale, x: f.x, y: 12 };
  };
  // Vorgabe beim Öffnen: alles zeigen — oder (opts.initialScale) ein lesbarer Maßstab, oben bündig und waagerecht mittig.
  const initialT = () => {
    if (pageScroll && opts.initialScale) {
      // Vorgabe: die Schränke füllen zusammen die Breite (Grenzen je HE in opts.initialScale), oben bündig.
      let scale = opts.initialScale((view.w - 24) / content.w);
      // Handy: nie breiter als der Bildschirm (Anschlüsse: Gerät antippen zoomt hinein).
      if (window.innerWidth < 640) scale = Math.min(scale, (view.w - 24) / content.w);
      const w = content.w * scale;
      return { scale, x: w <= view.w - 24 ? (view.w - w) / 2 : 12, y: 12 };
    }
    const f = fitT();
    if (!opts.initialScale) return f;
    let scale = opts.initialScale(f.scale);
    // Handy: höchstens so groß, dass die Breite genutzt wird (senkrecht wird verschoben).
    if (window.innerWidth < 640) scale = Math.max(f.scale, Math.min(scale, (view.w - 24) / content.w));
    if (scale <= f.scale + 1e-4) return f;
    return { scale, x: Math.max(12, (view.w - content.w * scale) / 2), y: 12 };
  };
  const writeAddress = () => {
    clearTimeout(addrTimer);
    addrTimer = setTimeout(() => {
      if (!root.isConnected) return;
      const next = C.withViewParam(location.hash, user ? C.viewParam(t, view) : null);
      if (next !== location.hash) history.replaceState(null, "", location.pathname + location.search + next);
    }, 350);
  };
  const apply = (next, { remember = true } = {}) => {
    if (pageScroll) {
      const h = Math.ceil(content.h * next.scale + 24);
      if (vp.style.height !== `${h}px`) vp.style.height = `${h}px`;
      view = { w: vp.clientWidth || view.w, h };
      next = { ...next, y: 12 };
    }
    t = C.clampPan(next, content, view);
    stage.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.scale})`;
    // Griffe (data-rc-grip) behalten so ihre Bildschirmgröße (CSS rechnet mit 1 / --rc-scale).
    root.style.setProperty("--rc-scale", String(t.scale));
    root.dataset.rcDetail = C.detail(t.scale, fontPx);
    const live = C.portsLive(t.scale, portPx, rcPointer());
    root.classList.toggle("is-ports-live", live);
    if (out) out.textContent = `${Math.round(t.scale * 100)} %`;
    if (fitBtn) fitBtn.setAttribute("aria-pressed", String(!user));
    if (note) note.textContent = portPx && !live ? "Anschlüsse zu klein: Gerät anklicken zoomt hinein." : "";
    if (live !== lastLive) {
      lastLive = live;
      if (opts.onLive) opts.onLive(live);
    }
    if (opts.onScale && t.scale !== lastScale) {
      lastScale = t.scale;
      opts.onScale(t.scale);
    }
    if (remember) rcViews.set(key, { t, user, across: stage.classList.contains("is-across") });
    if (rubberFrom) drawRubber(null);
    writeAddress();
  };
  // Mitte des sichtbaren Teils der Fläche (bei Seiten-Scroll kann sie größer als das Fenster sein).
  const center = () => {
    if (!pageScroll) return { x: view.w / 2, y: view.h / 2 };
    const top = vp.getBoundingClientRect().top;
    return { x: view.w / 2, y: Math.max(0, Math.min(view.h, (window.innerHeight + rcStickyTop()) / 2 - top)) };
  };
  const zoomBy = (factor, at = center()) => {
    user = true;
    if (!pageScroll) {
      apply(C.zoomAt(t, factor, at));
      return;
    }
    // Seiten-Scroll: waagerecht um den Punkt zoomen, senkrecht rollt die Seite so, dass der Punkt stehen bleibt.
    const stageY = (at.y - t.y) / t.scale;
    apply(C.zoomAt(t, factor, at));
    window.scrollBy(0, t.y + stageY * t.scale - at.y);
  };
  const fitNow = (first = false, scroll = false) => {
    user = false;
    arrange();
    measure();
    apply(first ? initialT() : fitT());
    // Seiten-Scroll: nach „Alles zeigen“ steht die ganze Zeichnung im Fenster.
    if (pageScroll && scroll) window.scrollTo({ top: Math.max(0, vp.getBoundingClientRect().top + window.scrollY - rcStickyTop() - 8) });
  };
  const restore = () => {
    const s = rcViews.get(key);
    if (s && s.fromParam) {
      user = true;
      arrange();
      measure();
      apply(C.fromViewParam(s.fromParam, view));
    } else if (s && s.user && s.t) {
      user = true;
      stage.classList.toggle("is-across", !!s.across);
      measure();
      apply(s.t);
    } else fitNow(true);
  };
  const clientPoint = (ev) => {
    const r = vp.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };
  let lastPointer = null;
  function drawRubber(ev) {
    if (ev) lastPointer = C.toStage(t, clientPoint(ev));
    if (!rubberFrom || !lastPointer) {
      rubber.setAttribute("visibility", "hidden");
      return;
    }
    rubber.setAttribute("x1", rubberFrom.x);
    rubber.setAttribute("y1", rubberFrom.y);
    rubber.setAttribute("x2", lastPointer.x);
    rubber.setAttribute("y2", lastPointer.y);
    rubber.setAttribute("visibility", "visible");
  }

  // Zeiger: ein Finger/Maus zieht (ab 6 px, danach wird der Klick geschluckt), zwei Finger zoomen.
  const pointers = new Map();
  let pan = null;
  let pinch = null;
  let swallowClick = false;
  vp.addEventListener("pointerdown", (ev) => {
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    if (ev.target.closest("[data-rc-nopan], button, a[href]:not(.rr-rack), input, select, textarea")) return;
    // Griff zum Umstellen: Maus und Stift ziehen dort den Schrank; ein Finger verschiebt auch hier die Fläche, bis ein
    // langer Druck das Umstellen auslöst (racks-canvas.js dragIntent, Halter ruft cancelPan).
    if (ev.pointerType !== "touch" && ev.target.closest("[data-rc-grip]")) return;
    pointers.set(ev.pointerId, clientPoint(ev));
    if (pointers.size === 1) pan = { start: clientPoint(ev), t, moved: false, id: ev.pointerId, lastY: ev.clientY };
    else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, t };
      pan = null;
    }
  });
  vp.addEventListener("pointermove", (ev) => {
    if (rubberFrom) drawRubber(ev);
    if (!pointers.has(ev.pointerId)) return;
    pointers.set(ev.pointerId, clientPoint(ev));
    if (pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      user = true;
      apply(C.zoomAt(pinch.t, d / pinch.dist, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }));
      swallowClick = true;
      return;
    }
    if (!pan) return;
    const p = clientPoint(ev);
    const dx = p.x - pan.start.x;
    const dy = p.y - pan.start.y;
    if (!pan.moved && Math.hypot(dx, dy) < 6) return;
    if (!pan.moved) {
      pan.moved = true;
      vp.classList.add("is-panning");
      try {
        vp.setPointerCapture(ev.pointerId);
      } catch {
        /* ohne Zeigerfang */
      }
    }
    user = true;
    if (pageScroll) {
      apply({ scale: pan.t.scale, x: pan.t.x + dx, y: 12 });
      window.scrollBy(0, pan.lastY - ev.clientY);
      pan.lastY = ev.clientY;
      return;
    }
    apply({ scale: pan.t.scale, x: pan.t.x + dx, y: pan.t.y + dy });
  });
  const end = (ev) => {
    if (!pointers.has(ev.pointerId)) return;
    pointers.delete(ev.pointerId);
    if (pan && pan.moved) swallowClick = true;
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) pan = null;
    vp.classList.remove("is-panning");
  };
  vp.addEventListener("pointerup", end);
  vp.addEventListener("pointercancel", end);
  vp.addEventListener(
    "click",
    (ev) => {
      if (!swallowClick) return;
      swallowClick = false;
      ev.preventDefault();
      ev.stopPropagation();
    },
    true
  );
  vp.addEventListener(
    "wheel",
    (ev) => {
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        zoomBy(Math.exp(-ev.deltaY * 0.0025), clientPoint(ev));
      } else if (rcFullOn && !pageScroll) {
        // Im Vollbild gibt es nichts zu scrollen: das Rad verschiebt die Fläche.
        ev.preventDefault();
        user = true;
        apply({ scale: t.scale, x: t.x - ev.deltaX, y: t.y - ev.deltaY });
      }
    },
    { passive: false }
  );
  // Tasten + − 0 und Pfeile: über rcKeydown (Dokument), auch ohne Fokus auf der Fläche. Gibt true zurück, wenn verbraucht.
  const onKey = (ev) => {
    const k = ev.key;
    const step = C.PAN_STEP;
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (k === "+" || k === "=") zoomBy(C.STEP);
    else if (k === "-" || k === "_") zoomBy(1 / C.STEP);
    else if (k === "0") fitNow(false, true);
    else if (moves[k]) {
      if (pageScroll && moves[k][1]) return false; // senkrecht rollt die Seite selbst
      user = true;
      apply({ scale: t.scale, x: t.x + moves[k][0], y: t.y + moves[k][1] });
    } else return false;
    return true;
  };
  root.querySelectorAll("[data-rc-zoom]").forEach((b) => b.addEventListener("click", () => zoomBy(Number(b.dataset.rcZoom) > 0 ? C.STEP : 1 / C.STEP)));
  // Nicht fitNow direkt übergeben: das Klick-Ereignis wäre sonst das Argument „first“ (Live-Befund: blieb auf 200 %).
  fitBtn?.addEventListener("click", () => fitNow(false, true));
  root.querySelector("[data-rc-full]")?.addEventListener("click", (ev) => {
    rcFullOn = !rcFullOn;
    root.classList.toggle("is-full", rcFullOn);
    ev.currentTarget.setAttribute("aria-pressed", String(rcFullOn));
    ev.currentTarget.textContent = rcFullOn ? "Vollbild beenden" : "Vollbild";
    handle.relayout();
    if (rcFullOn) vp.scrollIntoView({ block: "nearest" });
  });

  const handle = {
    root,
    get scale() {
      return t.scale;
    },
    get live() {
      return C.portsLive(t.scale, portPx, rcPointer());
    },
    key: onKey,
    relayout() {
      if (!root.isConnected) return;
      sizeViewport();
      measure();
      if (user) apply(t);
      else fitNow(true);
    },
    // Bildschirmrechteck (getBoundingClientRect) → Kasten in Bühnen-Koordinaten.
    stageBox(rect) {
      const r = vp.getBoundingClientRect();
      const a = C.toStage(t, { x: rect.left - r.left, y: rect.top - r.top });
      return { x: a.x, y: a.y, w: rect.width / t.scale, h: rect.height / t.scale };
    },
    // Auf ein Element zoomen, so weit, dass seine Anschlüsse klickbar werden.
    zoomToElement(el) {
      const box = handle.stageBox(el.getBoundingClientRect());
      user = true;
      apply(C.zoomToBox(box, view, { scale: Math.max(t.scale, C.scaleForPorts(portPx, rcPointer())) }));
    },
    // Gummilinie vom gewählten Anschluss zum Zeiger (null = keine).
    setRubberFrom(el) {
      if (!el) {
        rubberFrom = null;
        drawRubber(null);
        return;
      }
      const b = handle.stageBox(el.getBoundingClientRect());
      rubberFrom = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    },
    focus() {
      vp.focus({ preventScroll: true });
    },
    // Ein laufendes Verschieben abbrechen (langer Druck auf einen Griff übernimmt den Finger).
    cancelPan(pointerId) {
      pointers.delete(pointerId);
      if (pan && pan.id === pointerId) {
        if (pan.moved) apply(pan.t);
        pan = null;
      }
      pinch = null;
      vp.classList.remove("is-panning");
      try {
        vp.releasePointerCapture(pointerId);
      } catch {
        /* nicht gefangen */
      }
    },
  };
  sizeViewport();
  measure();
  restore();
  // Review K4: abgehängte Flächen (jedes Neuzeichnen legt eine neue an) gleich hier aufräumen, nicht erst beim Resize.
  for (const h of [...rcHandles]) if (!h.root.isConnected) rcHandles.delete(h);
  rcHandles.add(handle);
  return handle;
}

// Zur Fläche rollen (Patch-Modus, Live-Befund f6): Werkzeugzeile direkt unter der klebenden Leiste; am Handy gleich die
// Zeichnung (die Werkzeugzeile bricht dort in mehrere Zeilen um).
function rcScrollToCanvas(container) {
  const target = container.querySelector(window.innerWidth < 640 ? ".rc .rc-viewport" : ".rc .rc-tools");
  if (!target) return;
  const top = target.getBoundingClientRect().top + window.scrollY - rcStickyTop() - 8;
  if (top > 0) window.scrollTo({ top });
  // Nachmessen (Live-Befund n7): die Kopfleiste kann nach dem ersten Zeichnen zweizeilig werden, die Leiste klebt erst
  // nach dem Rollen — Ziel ist die tatsächliche Unterkante dessen, was oben klebt.
  const settle = () => {
    if (!target.isConnected) return;
    const d = target.getBoundingClientRect().top - rcStickyBottom() - 8;
    if (Math.abs(d) > 1 && window.scrollY + d >= 0) window.scrollBy(0, d);
  };
  requestAnimationFrame(settle);
  setTimeout(settle, 350);
}

// Unterkante (Bildschirm) dessen, was oben klebt: Kopfleiste, am Handy die Kundenzeile, die klebende Patch-Leiste.
function rcStickyBottom() {
  let bottom = 0;
  for (const el of document.querySelectorAll("header.app-header, .shell-customer-bar, #view .patch-bar.is-compact")) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || !(cs.position === "sticky" || cs.position === "fixed")) continue;
    const r = el.getBoundingClientRect();
    if (r.height && r.top <= (parseFloat(cs.top) || 0) + 1) bottom = Math.max(bottom, r.bottom);
  }
  return bottom || rcStickyTop();
}

// Oberkante unter allem, was oben klebt: Kopfleiste der Shell und die kompakte Patch-Leiste.
function rcStickyTop() {
  const bar = document.querySelector("#view .patch-bar.is-compact");
  if (bar) {
    const cs = getComputedStyle(bar);
    if (cs.position === "sticky") return (parseFloat(cs.top) || 0) + bar.offsetHeight;
  }
  const css = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--shell-header-h")) || 56;
  const cust = document.querySelector(".shell-customer-bar");
  return css + (cust ? cust.offsetHeight : 0);
}

// Tasten der Fläche ohne Fokus (Live-Befund): wirken auf die Fläche, in der der Fokus steht, sonst auf die zuletzt
// gezeichnete. Nicht in Eingabefeldern, nicht bei offenem Dialog, nicht mit Strg/Alt/Meta.
document.addEventListener("keydown", (ev) => {
  if (ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey) return;
  const a = document.activeElement;
  if (a && (/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) || a.isContentEditable)) return;
  const open = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  if ([...document.querySelectorAll("dialog[open], .overlay, .dialog-card, .sidepanel, .shell-palette")].some(open)) return;
  const live = [...rcHandles].filter((h) => h.root.isConnected);
  if (!live.length) return;
  const own = a && a.closest ? live.find((h) => h.root.contains(a)) : null;
  // Pfeile nur, wenn der Fokus in der Fläche steht oder auf nichts Bedienbarem (sonst gehören sie dem Element).
  if (/^Arrow/.test(ev.key) && !own && a && a !== document.body && a.closest("a, button, [tabindex], summary")) return;
  const h = own || live[live.length - 1];
  if (h.key(ev)) ev.preventDefault();
});

// Fenstergröße: jede sichtbare Fläche passt sich an (alte, nicht mehr eingehängte fallen dabei heraus).
window.addEventListener("resize", () => {
  for (const h of [...rcHandles]) {
    if (!h.root.isConnected) rcHandles.delete(h);
    else h.relayout();
  }
});

// --- Schrankansicht: Höchstgröße und Zoom (ein Regler, auch für den Patch-Modus) ----------------------------------------

const RACK_ZOOM_KEY = "doku_rack_zoom";
// Nach „Einpassen“ einmal zum Schrank rollen (nicht bei jedem Neuzeichnen, etwa nach einem Patch).
let rackZoomScrollOnce = false;
function rackZoomChoice() {
  try {
    return window.dokuRackCanvas.parseRackZoomChoice(localStorage.getItem(RACK_ZOOM_KEY));
  } catch {
    return "fit";
  }
}
function setRackZoomChoice(v) {
  try {
    localStorage.setItem(RACK_ZOOM_KEY, String(v));
  } catch {
    /* privater Modus: gilt nur für diese Seite */
  }
}
// Höhe der klebenden Kopfleiste der Shell.
function rackShellHeaderPx() {
  const css = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--shell-header-h")) || 0;
  return css || document.querySelector(".shell-header, .app-header")?.offsetHeight || 56;
}
// Verfügbare Höhe für den Schrank: Fenster ohne Kopfleiste, klebende Werkzeugleiste und etwas Luft. Erste Schätzung vor
// dem Zeichnen; rackZoomSettle misst danach nach.
function rackAvailableHeight() {
  const bar = document.querySelector(".rack-toolbar")?.offsetHeight || 56;
  return window.innerHeight - rackShellHeaderPx() - bar - 24;
}
// Wirksamer Zoom der Schrankansicht (relativ zu 76 bzw. 44 px je HE) und die gemerkte Wahl.
function rackViewZoom(heightU) {
  const C = window.dokuRackCanvas;
  const choice = rackZoomChoice();
  const geo = { heightU, unitPx: rackUnitPx(), availH: rackAvailableHeight() };
  const fitZoom = C.rackFitZoom(geo);
  const defaultZoom = C.rackDefaultZoom(geo);
  const touch = patchIsTouch();
  const zoom = C.rackZoomFrom(choice, { fitZoom, defaultZoom, patching: patchUi.on, touch });
  return { choice, fitZoom, defaultZoom, patching: patchUi.on, touch, zoom };
}
// Nach dem Zeichnen nachmessen (Rahmen, Kopf und Kabelwege kennt die Schätzung nicht):
// - Einpassen: das Schrankbild passt von seiner Oberkante (unter Kopf- und Werkzeugleiste) bis zur Fensterunterkante;
//   direkt nach dem Klick rollt die Seite dorthin.
// - Vorgabe am Handy (schmaler als 640 px): der Schrank nutzt die Breite (höchstens HE_MAX_PX je HE).
// Setzt --rack-zoom und die Anzeige neu.
function rackZoomSettle(view, z) {
  const C = window.dokuRackCanvas;
  const el = view.querySelector(".rack-elevation");
  const scroll = rackZoomScrollOnce;
  rackZoomScrollOnce = false;
  const bar0 = view.querySelector(".rack-toolbar");
  if (bar0) view.style.setProperty("--rack-toolbar-h", `${bar0.offsetHeight}px`);
  if (!el || typeof z.choice === "number" || (z.patching && z.touch)) return;
  const cap = C.HE_MAX_PX / rackUnitPx();
  const bar = view.querySelector(".rack-toolbar");
  // Was oben klebt: Kopfleiste (am Handy samt Kundenzeile) und — nur wo sie klebt — die Werkzeugleiste des Schranks.
  const barSticky = bar && getComputedStyle(bar).position === "sticky";
  const top = Math.max(rackShellHeaderPx(), rcStickyTop()) + (barSticky ? bar.offsetHeight : 0) + 8;
  // Ein paar Runden: der Zoom ändert die Breite, die der Schrank in Grundgröße bekommt.
  for (let round = 0; round < 4; round++) {
    const r = el.getBoundingClientRect();
    if (!r.height || !r.width) return;
    let next = z.zoom;
    if (z.choice === "fit") next = Math.min(cap, (z.zoom * (window.innerHeight - top - 8)) / r.height);
    // Handy: so breit, wie der Bildschirm erlaubt — aber nie unter 32 px je HE (Live-Befund f6; dann waagerecht schieben).
    else if (window.innerWidth < 640 && el.scrollWidth > el.clientWidth) next = Math.max(C.HE_DEFAULT.min / rackUnitPx(), Math.min(cap, (z.zoom * el.clientWidth) / el.scrollWidth));
    next = Math.max(C.RACK_ZOOM.min, Math.floor(next * 1000) / 1000);
    if (Math.abs(next - z.zoom) <= 0.002) break;
    el.style.setProperty("--rack-zoom", String(next));
    z.zoom = next;
  }
  const out = view.querySelector(".rack-zoom-tools .rc-zoom-value");
  if (out) out.textContent = `${Math.round(z.zoom * 100)} %`;
  if (scroll && z.choice === "fit") window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - top) });
}
function rackZoomToolsHtml(z) {
  const fit = z.choice === "fit";
  const kind = (on) => (on ? "btn-secondary" : "btn-ghost");
  return `<div class="rc-tools rack-zoom-tools no-print" role="group" aria-label="Größe des Schranks">
    <button type="button" class="btn ${kind(z.choice === "auto")} btn-sm" data-rack-zoom="auto" aria-pressed="${z.choice === "auto"}" title="Lesbare Größe: ${window.dokuRackCanvas.HE_DEFAULT.min} bis ${window.dokuRackCanvas.HE_DEFAULT.max} px je HE">Normal</button>
    <button type="button" class="btn ${kind(fit)} btn-sm" data-rack-zoom="fit" aria-pressed="${fit}" title="Ganzer Schrank ins Fenster">Einpassen</button>
    <button type="button" class="btn btn-ghost btn-sm btn-icon" data-rack-zoom="-1" aria-label="Verkleinern">−</button>
    <output class="rc-zoom-value">${Math.round(z.zoom * 100)} %</output>
    <button type="button" class="btn btn-ghost btn-sm btn-icon" data-rack-zoom="1" aria-label="Vergrößern">+</button>
    <button type="button" class="btn ${kind(z.choice === 1)} btn-sm" data-rack-zoom="1x" aria-pressed="${z.choice === 1}">100 %</button>
  </div>`;
}
function wireRackZoomTools(container, z, redraw) {
  const C = window.dokuRackCanvas;
  container.querySelectorAll("[data-rack-zoom]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = b.dataset.rackZoom;
      setRackZoomChoice(v === "fit" || v === "auto" ? v : v === "1x" ? 1 : C.rackZoomStep(z.zoom, Number(v)));
      rackZoomScrollOnce = v === "fit";
      redraw();
      // Ohne Rollen: „Einpassen“ hat eben zum Schrank gerollt (Live-Befund f6, Handy).
      document.querySelector(`[data-rack-zoom="${v}"]`)?.focus({ preventScroll: true });
    })
  );
}
