// racks-canvas.js — Zeichenfläche für Raum und „Schränke nebeneinander“: Einpassen, Zoomen, Verschieben, Adresse; dazu die
// Höchstgröße der Schrankansicht (2026-12-21, Nutzerwünsche „ein Raum auf einmal sehen und direkt zwischen zwei Schränken
// patchen“ und „maximale Anzeigegröße für die Schränke“). Ohne DOM, damit die Rechnung getestet werden kann
// (racks-canvas.test.js); die Oberfläche steht in racks-canvas-ui.js.
//
// Eine Ansicht („Bühne“) hat eine natürliche Größe { w, h } in Zeichen-Pixeln. Gezeigt wird sie mit einer Verschiebung
// und einem Maßstab: Bildschirmpunkt = (x + s · Zeichenpunkt). Zoomen ändert nur diese drei Zahlen (CSS transform), die
// Zeichnung selbst bleibt — so bleibt auch ein Raum mit sechs vollen Schränken beim Zoomen und Verschieben flüssig.
"use strict";

(function (root) {
  const LIMITS = { min: 0.15, max: 8 };
  const STEP = 1.25; // ein Zoomschritt (Knopf, Taste)
  const PAN_STEP = 60; // Pfeiltaste: Bildschirm-Pixel
  // Anschlüsse sind direkt klickbar, sobald ihre kleinere Seite auf dem Bildschirm so groß ist (Maus / Finger). Die
  // Trefferfläche ist unsichtbar größer: ein Klick bis HIT_PX neben einem Anschluss trifft den nächstgelegenen (f6).
  const PORT_PX = { fine: 6, coarse: 12 };
  const HIT_PX = { fine: 10, coarse: 16 };
  // Beschriftungen erscheinen, sobald die Schrift auf dem Bildschirm mindestens so groß ist.
  const LABEL_PX = 7.5;
  const MAX_SIDE_BY_SIDE = 12;
  // Größe eines Schranks (Entscheidung 2026-12-21): Vorgabe beim Öffnen ist eine LESBARE Größe — so viel Höhe je HE, wie
  // der ganze Schrank im Fenster bekäme, aber mindestens HE_DEFAULT.min und höchstens HE_DEFAULT.max Bildschirm-Pixel (am
  // Notebook also 32 px mit senkrechtem Scrollen, auf großen Monitoren und für kleine Schränke höchstens 40 px).
  // Gemessen am 24-Port-Switch (Aruba Instant On 1930 24G) und am 24er-Patchfeld: bei 32 px je HE sind die Anschlüsse
  // rund 9 × 6 px und die Portnummern noch lesbar, bei 40 px rund 11 × 8 px. „Einpassen“ zeigt den ganzen Schrank (darf
  // kleiner werden), aber auch dort nie größer als HE_MAX_PX je HE.
  const HE_DEFAULT = { min: 32, max: 40 };
  const HE_MAX_PX = 40;
  // Schrankansicht: Zoom relativ zur Grundgröße (100 % = 76 px je HE), Stufen für + und −.
  const RACK_ZOOM = { min: 0.15, max: 3, steps: [0.15, 0.2, 0.25, 0.33, 0.4, 0.5, 0.6, 0.75, 0.9, 1, 1.25, 1.5, 2, 2.5, 3] };

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const round = (n, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

  // Alles zeigen: größter Maßstab, bei dem die Bühne samt Rand in Breite UND Höhe passt, mittig.
  function fit(content, viewport, { pad = 12, min = LIMITS.min, max = 2 } = {}) {
    const cw = Math.max(1, content.w);
    const ch = Math.max(1, content.h);
    const vw = Math.max(1, viewport.w - 2 * pad);
    const vh = Math.max(1, viewport.h - 2 * pad);
    const scale = round(clamp(Math.min(vw / cw, vh / ch), min, max), 4);
    return { scale, x: round((viewport.w - cw * scale) / 2, 1), y: round((viewport.h - ch * scale) / 2, 1) };
  }

  // Verschiebung begrenzen: von einer großen Bühne bleibt immer ein Rand im Fenster; eine kleine bleibt ganz darin.
  function clampPan(t, content, viewport, margin = 40) {
    const axis = (pos, size, view) => (size + 2 * margin > view ? clamp(pos, view - size - margin, margin) : clamp(pos, 0, view - size));
    return { scale: t.scale, x: round(axis(t.x, content.w * t.scale, viewport.w), 1), y: round(axis(t.y, content.h * t.scale, viewport.h), 1) };
  }

  // Um einen Bildschirmpunkt zoomen: der Zeichenpunkt unter dem Zeiger bleibt, wo er ist.
  function zoomAt(t, factor, point, { min = LIMITS.min, max = LIMITS.max } = {}) {
    const scale = round(clamp(t.scale * factor, min, max), 4);
    const k = scale / t.scale;
    return { scale, x: round(point.x - (point.x - t.x) * k, 1), y: round(point.y - (point.y - t.y) * k, 1) };
  }

  // Bildschirm → Bühne und zurück.
  const toStage = (t, p) => ({ x: (p.x - t.x) / t.scale, y: (p.y - t.y) / t.scale });
  const toScreen = (t, p) => ({ x: t.x + p.x * t.scale, y: t.y + p.y * t.scale });

  // Auf einen Kasten (Gerät, Schrank) zoomen, mittig: mit `scale` genau dieser Maßstab, sonst so groß, dass er ins Fenster passt.
  function zoomToBox(box, viewport, { scale, pad = 24, max = LIMITS.max } = {}) {
    const fitScale = Math.min((viewport.w - 2 * pad) / Math.max(1, box.w), (viewport.h - 2 * pad) / Math.max(1, box.h));
    const s = round(clamp(scale || fitScale, LIMITS.min, max), 4);
    return { scale: s, x: round(viewport.w / 2 - (box.x + box.w / 2) * s, 1), y: round(viewport.h / 2 - (box.y + box.h / 2) * s, 1) };
  }

  // Typische Anschlussgröße einer Zeichnung (Median der kleineren Seite) — ein einzelner winziger Anschluss soll das
  // direkte Klicken nicht für alle sperren.
  function typicalPortPx(ports) {
    const list = (ports || []).map((p) => Math.min(p.w, p.h)).filter((n) => n > 0).sort((a, b) => a - b);
    return list.length ? list[Math.floor(list.length / 2)] : 0;
  }

  // Sind die Anschlüsse bei diesem Maßstab direkt klickbar? Und welcher Maßstab macht sie es?
  const pointerPx = (pointer) => PORT_PX[pointer === "coarse" ? "coarse" : "fine"];
  const portsLive = (scale, portPx, pointer = "fine") => portPx > 0 && scale * portPx >= pointerPx(pointer) - 1e-9;
  const scaleForPorts = (portPx, pointer = "fine") => (portPx > 0 ? round((pointerPx(pointer) / portPx) * 1.15, 4) : 1);
  // Beschriftungen ab lesbarer Größe: near = alle, mid = nur Schrank- und Reihennamen, far = nur Reihennamen.
  function detail(scale, fontPx) {
    const px = scale * fontPx;
    if (px >= LABEL_PX) return "near";
    if (px * 1.6 >= LABEL_PX) return "mid";
    return "far";
  }

  // Blöcke (Schränke einer Ansicht) nebeneinander oder untereinander. Rückgabe Versatz je Block und Gesamtgröße.
  function stack(blocks, { direction = "row", gap = 0 } = {}) {
    let pos = 0;
    let cross = 0;
    const list = blocks || [];
    const offsets = list.map((b, i) => {
      const o = direction === "row" ? { x: pos, y: 0 } : { x: 0, y: pos };
      pos += (direction === "row" ? b.w : b.h) + (i < list.length - 1 ? gap : 0);
      cross = Math.max(cross, direction === "row" ? b.h : b.w);
      return o;
    });
    return { offsets, w: direction === "row" ? pos : cross, h: direction === "row" ? cross : pos };
  }

  // Kabel zwischen Schränken der Ansicht „nebeneinander“: hängender Bogen von Anschluss zu Anschluss. `ends` = Map
  // portId → { x, y } (nur Anschlüsse der gezeigten Seiten), `portBlock` = Map portId → Schrank (alle Anschlüsse).
  // Kabel innerhalb eines Schranks zeichnet die Schrankansicht; liegt ein Ende auf einer nicht gezeigten Seite, zählt es
  // als `hidden`.
  function crossCables(connections, ends, portBlock, { direction = "row" } = {}) {
    const out = [];
    let hidden = 0;
    const seen = new Set();
    for (const c of connections || []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      const ba = portBlock.get(c.port_a_id);
      const bb = portBlock.get(c.port_b_id);
      if (ba === undefined || bb === undefined || ba === bb) continue;
      const A = ends.get(c.port_a_id);
      const B = ends.get(c.port_b_id);
      if (!A || !B) {
        hidden++;
        continue;
      }
      let [p, q] = [A, B];
      if (direction === "row" ? q.x < p.x : q.y < p.y) [p, q] = [q, p];
      const span = direction === "row" ? q.x - p.x : q.y - p.y;
      const sag = Math.min(80, 12 + span * 0.12);
      const f = (n) => round(n, 1);
      const d =
        direction === "row"
          ? `M${f(p.x)} ${f(p.y)}C${f(p.x + span * 0.35)} ${f(p.y + sag)} ${f(q.x - span * 0.35)} ${f(q.y + sag)} ${f(q.x)} ${f(q.y)}`
          : `M${f(p.x)} ${f(p.y)}C${f(p.x + sag)} ${f(p.y + span * 0.35)} ${f(q.x + sag)} ${f(q.y - span * 0.35)} ${f(q.x)} ${f(q.y)}`;
      const mark = direction === "row" ? { x: f((p.x + q.x) / 2), y: f((p.y + q.y) / 2 + sag * 0.75) } : { x: f((p.x + q.x) / 2 + sag * 0.75), y: f((p.y + q.y) / 2) };
      out.push({ id: c.id, d, ends: [{ x: p.x, y: p.y }, { x: q.x, y: q.y }], mark });
    }
    return { cables: out, hidden };
  }

  // ------------------------------------------------------------------ Schrankansicht: Höchstgröße und Zoom

  // Einpassen: der ganze Schrank in die verfügbare Höhe, aber eine HE nie größer als HE_MAX_PX (kleine Schränke werden
  // nicht aufgeblasen). unitPx = Grundgröße einer HE (76 bzw. 44 kompakt), Rückgabe der Zoom relativ dazu.
  function rackFitZoom({ heightU, unitPx, availH, maxHePx = HE_MAX_PX, extraPx = 4 }) {
    const u = Math.max(1, unitPx);
    const byHeight = (Math.max(80, availH) - extraPx) / (Math.max(1, heightU) * u);
    return round(clamp(Math.min(byHeight, maxHePx / u), RACK_ZOOM.min, RACK_ZOOM.max), 3);
  }
  // Vorgabe beim Öffnen: Einpass-Höhe je HE, begrenzt auf HE_DEFAULT (Zoom relativ zur Grundgröße unitPx).
  function rackDefaultZoom({ heightU, unitPx, availH, extraPx = 4 }) {
    const u = Math.max(1, unitPx);
    const hePx = (Math.max(80, availH) - extraPx) / Math.max(1, heightU);
    return round(clamp(clamp(hePx, HE_DEFAULT.min, HE_DEFAULT.max) / u, RACK_ZOOM.min, RACK_ZOOM.max), 3);
  }
  // Dasselbe für eine Fläche, die mit unitPx je HE gezeichnet ist (Schränke nebeneinander): Maßstab aus dem Einpass-Maßstab.
  // Schränke nebeneinander (f6): Vorgabe = die Schränke füllen zusammen die Breite, je HE zwischen PAIR_HE.min und .max px.
  const PAIR_HE = { min: 32, max: 56 };
  const pageScale = (widthScale, unitPx) => round(clamp(widthScale * unitPx, PAIR_HE.min, PAIR_HE.max) / unitPx, 4);
  // Nächster Anschluss zum Klickpunkt: Abstand zum Rechteck (0 = darin) höchstens radius, bei Gleichstand die nähere Mitte.
  function nearestPort(rects, point, radius) {
    let best = null;
    let bestKey = Infinity;
    for (const r of rects || []) {
      const dx = Math.max(r.left - point.x, 0, point.x - r.right);
      const dy = Math.max(r.top - point.y, 0, point.y - r.bottom);
      const edge = Math.hypot(dx, dy);
      if (edge > radius) continue;
      const mid = Math.hypot((r.left + r.right) / 2 - point.x, (r.top + r.bottom) / 2 - point.y);
      const key = edge * 1000 + mid;
      if (key < bestKey) {
        bestKey = key;
        best = r;
      }
    }
    return best;
  }
  // Kurznamen, die unterscheidbar bleiben (Live-Befund n7): fit(name, max) kürzt einzeln; wo zwei verschiedene Namen
  // dieselbe Kurzform bekämen, fällt der gemeinsame Anfang (bis zur Wortgrenze) weg und das Unterscheidende bleibt:
  // „Demo-Schrank 3D (Test)“ / „Demo-Schrank 3D Gegenstelle (Test)“ → „…(Test)“ / „…Gegenstelle (Test)“.
  function distinctNames(names, maxes, fit) {
    const out = names.map((n, i) => fit(n, maxes[i]));
    const groups = new Map();
    out.forEach((t, i) => groups.set(t, [...(groups.get(t) || []), i]));
    for (const idx of groups.values()) {
      if (new Set(idx.map((i) => names[i])).size < 2) continue;
      const full = idx.map((i) => String(names[i]));
      let p = 0;
      while (full.every((n) => n[p] !== undefined && n[p] === full[0][p])) p++;
      const cut = Math.max(0, full[0].lastIndexOf(" ", p - 1) + 1, ...full.map((n) => (/[\s_-]/.test(n[p - 1] || "") ? p : 0)));
      for (const i of idx) {
        const rest = String(names[i]).slice(cut).trim();
        if (!rest) continue;
        const max = Math.max(3, maxes[i]);
        // Anfang (erstes Wort, höchstens 6 Zeichen) bleibt stehen, wenn daneben noch etwas vom Unterscheidenden passt.
        const head0 = (String(names[i]).match(/^[^\s_-]+/) || [""])[0].slice(0, 6);
        const head = cut > 0 && max - head0.length - 1 >= Math.min(rest.length, 5) ? head0 : "";
        const room = max - head.length - 1;
        out[i] = rest.length <= room ? `${head}…${rest}` : `${head}…${rest.slice(0, Math.max(1, room - 1)).trimEnd()}…`;
      }
    }
    return out;
  }
  const hePxScale = (fitScale, unitPx) => round(clamp(fitScale * unitPx, HE_DEFAULT.min, HE_DEFAULT.max) / unitPx, 4);
  // Ziehen auf der Fläche: verschieben (pan) oder einen Schrank umstellen (move)? Review W3 (2026-12-21):
  // - Patch-Modus oder nicht am Griff: immer verschieben — ein Finger bewegt immer die Fläche.
  // - Maus/Stift am Griff: umstellen, sobald der Zeiger MIN_DRAG_PX weit bewegt wurde (kurzer Klick stellt nichts um).
  // - Finger am Griff: nur nach langem Druck (LONG_PRESS_MS ohne Bewegung) umstellen; wer vorher wischt, verschiebt.
  // `pending` = noch keine Entscheidung. heldMs = Druckdauer, als der Weg erreicht wurde bzw. bisher.
  const MIN_DRAG_PX = 8;
  const LONG_PRESS_MS = 450;
  function dragIntent({ pointerType = "mouse", onGrip = false, patching = false, heldMs = 0, movedPx = 0 } = {}) {
    if (patching || !onGrip) return "pan";
    if (pointerType === "touch") {
      if (heldMs >= LONG_PRESS_MS) return movedPx >= MIN_DRAG_PX ? "move" : "pending";
      return movedPx >= MIN_DRAG_PX ? "pan" : "pending";
    }
    return movedPx >= MIN_DRAG_PX ? "move" : "pending";
  }
  // Nächste Zoomstufe nach oben (dir = 1) oder unten (dir = -1).
  function rackZoomStep(z, dir) {
    const s = RACK_ZOOM.steps;
    if (dir > 0) return s.find((x) => x > z + 1e-6) ?? s[s.length - 1];
    return [...s].reverse().find((x) => x < z - 1e-6) ?? s[0];
  }
  // Gemerkte Wahl („auto“ = Vorgabe, „fit“ = Einpassen, oder eine Zahl) → wirksamer Zoom. Eine Zahl gewinnt immer. Im
  // Patch-Modus auf Finger-/Schmalgeräten ohne eigene Zahl mindestens 2× (Anschlüsse ≥ 44 px) — derselbe Regler.
  function rackZoomFrom(choice, { fitZoom, defaultZoom, patching = false, touch = false } = {}) {
    if (typeof choice === "number" && Number.isFinite(choice)) return round(clamp(choice, RACK_ZOOM.min, RACK_ZOOM.max), 3);
    const z = choice === "fit" ? fitZoom : defaultZoom ?? fitZoom;
    return patching && touch ? Math.max(2, z) : z;
  }
  function parseRackZoomChoice(v) {
    if (v === "fit") return "fit";
    if (v === null || v === undefined || v === "" || v === "auto") return "auto";
    const n = Number(v);
    return Number.isFinite(n) && n >= RACK_ZOOM.min && n <= RACK_ZOOM.max ? n : "auto";
  }

  // ------------------------------------------------------------------ Adressen

  // Ausschnitt in der Adresse (?ausschnitt=<zoom in %>,<x>,<y>): Mitte des Fensters in Zeichen-Pixeln. Fehlt er, zeigt die
  // Ansicht beim Öffnen alles.
  function viewParam(t, viewport) {
    const c = toStage(t, { x: viewport.w / 2, y: viewport.h / 2 });
    return `${Math.round(t.scale * 100)},${Math.round(c.x)},${Math.round(c.y)}`;
  }
  function parseViewParam(s) {
    const m = /^(\d{1,4}),(-?\d{1,6}),(-?\d{1,6})$/.exec(String(s || ""));
    if (!m) return null;
    const scale = Number(m[1]) / 100;
    if (scale < LIMITS.min || scale > LIMITS.max) return null;
    return { scale, cx: Number(m[2]), cy: Number(m[3]) };
  }
  const fromViewParam = (v, viewport) => ({ scale: v.scale, x: round(viewport.w / 2 - v.cx * v.scale, 1), y: round(viewport.h / 2 - v.cy * v.scale, 1) });
  // Abfrage einer Adresse mit gesetztem oder entferntem Ausschnitt (für history.replaceState).
  function withViewParam(hash, value) {
    const i = hash.indexOf("?");
    const q = new URLSearchParams(i < 0 ? "" : hash.slice(i + 1));
    if (value) q.set("ausschnitt", value);
    else q.delete("ausschnitt");
    const s = q.toString().replace(/%2C/g, ",");
    return (i < 0 ? hash : hash.slice(0, i)) + (s ? `?${s}` : "");
  }

  // „Schränke nebeneinander“: #/schrank/<a>?neben=<b>[,<c> …][&seiten=vorn,hinten …][&modus=patchen]
  // Die Liste beginnt mit dem Schrank aus dem Pfad; `seiten` nennt je Schrank die Seite (fehlt = alle vorn).
  function uniqueIds(ids) {
    const out = [];
    for (const v of ids || []) {
      const n = Number(v);
      if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
    }
    return out.slice(0, MAX_SIDE_BY_SIDE);
  }
  function sideBySideHash(ids, { sides = [], patch = false } = {}) {
    const list = uniqueIds(ids);
    if (!list.length) return "#/";
    const q = new URLSearchParams();
    if (list.length > 1) q.set("neben", list.slice(1).join(","));
    if (list.some((_, i) => sides[i] === "rear")) q.set("seiten", list.map((_, i) => (sides[i] === "rear" ? "hinten" : "vorn")).join(","));
    if (patch) q.set("modus", "patchen");
    const s = q.toString().replace(/%2C/g, ",");
    return `#/schrank/${list[0]}${s ? `?${s}` : ""}`;
  }
  // Aus Pfad-Id und Abfrage: { ids, sides } oder null (keine Liste → normale Schrankansicht).
  function parseSideBySide(rackId, query) {
    const get = (k) => (query && typeof query.get === "function" ? query.get(k) : query ? query[k] : null);
    const neben = get("neben");
    if (!neben) return null;
    const ids = uniqueIds([rackId, ...String(neben).split(",")]);
    if (ids.length < 2) return null;
    const seiten = String(get("seiten") || "").split(",");
    return { ids, sides: ids.map((_, i) => (seiten[i] === "hinten" ? "rear" : "front")) };
  }

  // Auswahl „Zweiten Schrank daneben“: Schränke desselben Kunden, Nachbarn im Raum zuerst (gleiche Reihe nach Abstand,
  // dann übrige Reihen des Raums), dann derselbe Standort, dann der Rest; je Gruppe nach Name.
  const NEIGHBOUR_GROUPS = ["Nachbarn in der Reihe", "Im selben Raum", "Am selben Standort", "Weitere Schränke"];
  function neighbourOrder(rack, racks) {
    const rank = (r) => {
      if (rack.room_id != null && r.room_id === rack.room_id) return r.room_row === rack.room_row ? [0, Math.abs((r.room_pos || 0) - (rack.room_pos || 0))] : [1, r.room_row || 0];
      if (rack.location_id != null && r.location_id === rack.location_id) return [2, 0];
      return [3, 0];
    };
    return (racks || [])
      .filter((r) => r.id !== rack.id && (rack.customer_id == null || r.customer_id == null || r.customer_id === rack.customer_id))
      .map((r) => ({ r, k: rank(r) }))
      .sort((x, y) => x.k[0] - y.k[0] || x.k[1] - y.k[1] || String(x.r.name).localeCompare(String(y.r.name), "de") || x.r.id - y.r.id)
      .map((x) => ({ ...x.r, group: NEIGHBOUR_GROUPS[x.k[0]] }));
  }
  // Schränke einer Standort-Gruppe ohne Raum, nach Name (Schrankliste: „Alle nebeneinander“).
  const byName = (racks) => [...(racks || [])].sort((a, b) => String(a.name).localeCompare(String(b.name), "de", { numeric: true }) || a.id - b.id);

  const api = {
    LIMITS, STEP, PAN_STEP, PORT_PX, HIT_PX, PAIR_HE, LABEL_PX, MAX_SIDE_BY_SIDE, HE_MAX_PX, HE_DEFAULT, RACK_ZOOM,
    fit, clampPan, zoomAt, toStage, toScreen, zoomToBox, typicalPortPx, portsLive, scaleForPorts, detail, stack, crossCables,
    rackFitZoom, rackDefaultZoom, hePxScale, pageScale, nearestPort, distinctNames, rackZoomStep, dragIntent, MIN_DRAG_PX, LONG_PRESS_MS, rackZoomFrom, parseRackZoomChoice,
    viewParam, parseViewParam, fromViewParam, withViewParam, sideBySideHash, parseSideBySide, uniqueIds, neighbourOrder, byName,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuRackCanvas = api;
})(typeof window !== "undefined" ? window : globalThis);
