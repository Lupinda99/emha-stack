// racks-canvas-ui.js — Zeichenfläche mit Zoom und Verschieben für die Raumansicht (der Raum auf einen Blick, 2026-12-21).
// Rechnung ohne DOM in racks-canvas.js (window.dokuRackCanvas). Gearbeitet und gepatcht wird in der Schrankansicht
// (racks-stage-ui.js), auch mit mehreren Schränken nebeneinander.
//
// Bedienung der Fläche: „Alles zeigen“ (Vorgabe beim Öffnen) passt alle Schränke in Breite und Höhe ein; Knöpfe + und −,
// Strg + Mausrad, Zwei-Finger-Zoom und die Tasten + − 0 zoomen; Ziehen auf der Fläche und die Pfeiltasten verschieben.
// „Vollbild“ klappt den Kopf ein. Gezeigt wird mit CSS transform — die Zeichnung wird beim Zoomen nicht neu gebaut. Der
// Ausschnitt bleibt über Neuzeichnen erhalten und steht in der Adresse (?ausschnitt=…), sobald man selbst zoomt oder verschiebt.

const rcViews = new Map(); // Schlüssel der Ansicht → { t, user }
let rcFullOn = false;
const rcHandles = new Set();

// Neue Ansicht geöffnet (nicht nur neu gezeichnet): Ausschnitt aus der Adresse, sonst „Alles zeigen“.
function rackCanvasOpen(key) {
  rcViews.delete(key);
  const q = new URLSearchParams((location.hash.split("?")[1] || ""));
  const v = window.dokuRackCanvas.parseViewParam(q.get("ausschnitt"));
  if (v) rcViews.set(key, { fromParam: v, user: true });
}

function rackCanvasHtml(key, inner, { label = "Zeichnung" } = {}) {
  const id = `rc-help-${String(key).replace(/[^\w-]/g, "-")}`;
  return `<div class="rc${rcFullOn ? " is-full" : ""}" data-rc="${escapeHtml(key)}">
    <div class="rc-tools no-print" role="toolbar" aria-label="Ansicht: Zoom und Vollbild">
      <button type="button" class="btn btn-secondary btn-sm" data-rc-fit aria-pressed="false">Alles zeigen</button>
      <button type="button" class="btn btn-ghost btn-sm btn-icon" data-rc-zoom="-1" aria-label="Verkleinern" title="Verkleinern (−)">−</button>
      <output class="rc-zoom-value" aria-live="polite">100 %</output>
      <button type="button" class="btn btn-ghost btn-sm btn-icon" data-rc-zoom="1" aria-label="Vergrößern" title="Vergrößern (+)">+</button>
      <button type="button" class="btn btn-ghost btn-sm" data-rc-full aria-pressed="${rcFullOn}">${rcFullOn ? "Vollbild beenden" : "Vollbild"}</button>
    </div>
    <div class="rc-viewport" tabindex="0" role="region" aria-label="${escapeHtml(label)}" aria-describedby="${id}">
      <div class="rc-stage">${inner}</div>
    </div>
    <p class="muted text-sm rc-help no-print" id="${id}">Strg + Mausrad, Zwei-Finger-Zoom oder + und − zoomen, 0 zeigt alles; Ziehen auf der Fläche oder die Pfeiltasten verschieben.</p>
  </div>`;
}

// Fläche verdrahten. opts: fontPx (Schrift der Geräte in Zeichen-Pixeln), fitMax (größter Maßstab beim Einpassen:
// Höchstgröße einer HE), arrange (mehrere Reihen selbst anordnen), onScale(maßstab).
function wireRackCanvas(root, key, opts = {}) {
  const C = window.dokuRackCanvas;
  const vp = root.querySelector(".rc-viewport");
  const stage = root.querySelector(".rc-stage");
  const out = root.querySelector(".rc-zoom-value");
  const fitBtn = root.querySelector("[data-rc-fit]");
  const fontPx = opts.fontPx || 12;
  const fitMax = opts.fitMax || 2;
  let content = { w: 1, h: 1 };
  let view = { w: 1, h: 1 };
  let t = { scale: 1, x: 0, y: 0 };
  let user = false;
  let lastScale = null;
  let addrTimer = null;

  const sizeViewport = () => {
    const top = vp.getBoundingClientRect().top + window.scrollY;
    const h = window.innerHeight - Math.min(top, window.innerHeight * (rcFullOn ? 0.3 : 0.45)) - 16;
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
    t = C.clampPan(next, content, view);
    stage.style.transform = `translate(${t.x}px, ${t.y}px) scale(${t.scale})`;
    // Griffe (data-rc-grip) behalten so ihre Bildschirmgröße (CSS rechnet mit 1 / --rc-scale).
    root.style.setProperty("--rc-scale", String(t.scale));
    root.dataset.rcDetail = C.detail(t.scale, fontPx);
    if (out) out.textContent = `${Math.round(t.scale * 100)} %`;
    if (fitBtn) fitBtn.setAttribute("aria-pressed", String(!user));
    if (opts.onScale && t.scale !== lastScale) {
      lastScale = t.scale;
      opts.onScale(t.scale);
    }
    if (remember) rcViews.set(key, { t, user, across: stage.classList.contains("is-across") });
    writeAddress();
  };
  const zoomBy = (factor, at = { x: view.w / 2, y: view.h / 2 }) => {
    user = true;
    apply(C.zoomAt(t, factor, at));
  };
  const fitNow = () => {
    user = false;
    arrange();
    measure();
    apply(C.fit(content, view, { max: fitMax }));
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
    } else fitNow();
  };
  const clientPoint = (ev) => {
    const r = vp.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };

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
    if (pointers.size === 1) pan = { start: clientPoint(ev), t, moved: false, id: ev.pointerId };
    else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, t };
      pan = null;
    }
  });
  vp.addEventListener("pointermove", (ev) => {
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
      } else if (rcFullOn) {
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
    else if (k === "0") fitNow();
    else if (moves[k]) {
      user = true;
      apply({ scale: t.scale, x: t.x + moves[k][0], y: t.y + moves[k][1] });
    } else return false;
    return true;
  };
  root.querySelectorAll("[data-rc-zoom]").forEach((b) => b.addEventListener("click", () => zoomBy(Number(b.dataset.rcZoom) > 0 ? C.STEP : 1 / C.STEP)));
  fitBtn?.addEventListener("click", fitNow);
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
    key: onKey,
    relayout() {
      if (!root.isConnected) return;
      sizeViewport();
      measure();
      if (user) apply(t);
      else fitNow();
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
