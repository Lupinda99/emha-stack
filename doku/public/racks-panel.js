// racks-panel.js — Frontplatten der Herstellermodelle zeichnen (Schrank: Herstellervorlagen, 2026-12-20).
//
// Ein Modul für Browser UND Node (Tests), ohne DOM. Eine Platte ist { w, h, items } in Millimetern
// (racks-vendors.js); hier entsteht daraus
//   - svg(face, opts)      → SVG-Zeichnung für die 2D-Ansicht und das Schrankblatt (Druck). Die Buchsen
//                            selbst sind dort Knöpfe über der Zeichnung (app-racks.js), die Zeichnung
//                            liefert Gehäuse, Ohren, Schächte, Gitter, Display, LEDs, Tasten, Buchsen-
//                            gehäuse. Farben nur über Klassen → Marken in styles.css (hell UND dunkel).
//   - texts(face)          → Beschriftungen als Liste (Anteil der Fläche), damit sie als HTML über einer
//                            gestreckten Zeichnung stehen und nicht mitgezerrt werden.
//   - drawCanvas(ctx, face, box, tones) → dieselbe Platte auf einen Canvas (3D-Textur).
// Detailstufe „simple" (kleine Darstellung, großer Schrank): nur Gehäuse, Ohren, Schächte, Buchsen.
"use strict";

(function (root) {
  const r2 = (n) => Math.round(n * 100) / 100;
  const r4 = (n) => Math.round(n * 10000) / 10000; // Anteile der Fläche: zwei Stellen verschöben Texte um bis zu 2 mm
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  // Bauformen, die als „rund" gezeichnet werden (Kontaktbild statt Raste).
  const ROUND = new Set(["dc", "coax", "sma", "schuko", "schuko-in"]);

  // Buchse als Umriss (Geräte, die wie ihre Weboberfläche gezeichnet sind): RJ45 mit gestufter Raste oben (o: u)
  // oder unten (o: d), als Ecken in Anteilen der Buchsenfläche; SFP als Käfig (o: c).
  const JACK_UP = [[0, 1], [0, 0.34], [0.17, 0.34], [0.17, 0.18], [0.3, 0.18], [0.3, 0], [0.7, 0], [0.7, 0.18], [0.83, 0.18], [0.83, 0.34], [1, 0.34], [1, 1]];
  const CAGE_IN = 1; // Rahmen des SFP-Käfigs in mm
  const FRAME = 0.8; // Metallrahmen einer Buchse in mm
  // Zeichen in einem LED-Kästchen (wie in der Gerätegrafik): Wolke, Blitz oder ein Kürzel (UID, Spd, Stk, PoE).
  // Anteile der Kästchenfläche (0..1).
  const LED_BOLT = [[0.58, 0.12], [0.28, 0.55], [0.47, 0.55], [0.4, 0.88], [0.72, 0.42], [0.53, 0.42]];
  const LED_CLOUD = [[0.2, 0.68], [0.8, 0.68], [0.88, 0.52], [0.74, 0.4], [0.64, 0.4], [0.5, 0.28], [0.34, 0.36], [0.3, 0.46], [0.16, 0.5]];
  function ledIconPoints(it) {
    const shape = it.ic === "bolt" ? LED_BOLT : it.ic === "cloud" ? LED_CLOUD : null;
    return shape ? shape.map(([fx, fy]) => [r2(it.x + fx * it.w), r2(it.y + fy * it.h)]) : null;
  }
  function ledIconSvg(it) {
    if (!it.ic) return "";
    const pts = ledIconPoints(it);
    if (pts) return `<polygon class="pn-ledic${it.ic === "cloud" ? " is-line" : ""}" points="${pts.map((p) => p.join(",")).join(" ")}"/>`;
    return `<text class="pn-ledic" x="${r2(it.x + it.w / 2)}" y="${r2(it.y + it.h * 0.68)}" font-size="${r2(it.h * 0.5)}" text-anchor="middle">${esc(it.ic)}</text>`;
  }
  function jackPoints(p) {
    return JACK_UP.map(([fx, fy]) => [p.x + p.w * fx, p.y + p.h * (p.o === "d" ? 1 - fy : fy)]);
  }
  function outlineSocketSvg(p) {
    // Metallrahmen um die Buchse (eigene Fronten): hebt sie auf der dunklen Blende ab.
    if (p.fr) return `<rect class="pn-frame" x="${r2(p.x - FRAME)}" y="${r2(p.y - FRAME)}" width="${r2(p.w + 2 * FRAME)}" height="${r2(p.h + 2 * FRAME)}" rx="0.9"/>${outlineSocketSvg({ ...p, fr: 0 })}`;
    if (p.o === "c") {
      return `<rect class="pn-cage" x="${p.x}" y="${p.y}" width="${p.w}" height="${p.h}" rx="0.4"/>`
        + `<rect class="pn-jack" x="${r2(p.x + CAGE_IN)}" y="${r2(p.y + CAGE_IN * 0.7)}" width="${r2(p.w - 2 * CAGE_IN)}" height="${r2(p.h - 1.4 * CAGE_IN)}"/>`;
    }
    return `<path class="pn-jack" d="M${jackPoints(p).map(([x, y]) => `${r2(x)} ${r2(y)}`).join("L")}Z"/>`;
  }

  function socketSvg(p) {
    if (p.o) return outlineSocketSvg(p);
    const x = p.x, y = p.y, w = p.w, h = p.h;
    const out = [];
    const cls = `pn-sock s-${p.s}`;
    if (ROUND.has(p.s)) {
      out.push(`<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${r2(w / 2)}" ry="${r2(h / 2)}"/>`);
      out.push(`<rect class="pn-hole" x="${r2(x + w * 0.35)}" y="${r2(y + h * 0.35)}" width="${r2(w * 0.3)}" height="${r2(h * 0.3)}" rx="${r2(w * 0.15)}"/>`);
      return out.join("");
    }
    if (p.s === "c13" || p.s === "c14" || p.s === "c19" || p.s === "c20") {
      // Kaltgerätebuchse: oben schmaler (abgeschrägte Ecken)
      const c = Math.min(w, h) * 0.28;
      out.push(`<path class="${cls}" d="M${r2(x + c)} ${y}H${r2(x + w - c)}L${r2(x + w)} ${r2(y + c)}V${r2(y + h)}H${x}V${r2(y + c)}Z"/>`);
      for (const dx of p.s === "c19" || p.s === "c20" ? [0.3, 0.5, 0.7] : [0.28, 0.5, 0.72]) {
        out.push(`<rect class="pn-hole" x="${r2(x + w * dx - w * 0.04)}" y="${r2(y + h * (dx === 0.5 ? 0.3 : 0.5))}" width="${r2(w * 0.08)}" height="${r2(h * 0.28)}"/>`);
      }
      return out.join("");
    }
    out.push(`<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${r2(Math.min(w, h) * 0.08)}"/>`);
    if (p.s === "rj45" || p.s === "rj11") {
      out.push(`<rect class="pn-hole" x="${r2(x + w * 0.12)}" y="${r2(y + h * 0.18)}" width="${r2(w * 0.76)}" height="${r2(h * 0.6)}"/>`);
      out.push(`<rect class="pn-hole" x="${r2(x + w * 0.34)}" y="${r2(y + h * 0.72)}" width="${r2(w * 0.32)}" height="${r2(h * 0.2)}"/>`);
    } else if (p.s === "sfp") {
      out.push(`<rect class="pn-hole" x="${r2(x + w * 0.1)}" y="${r2(y + h * 0.25)}" width="${r2(w * 0.8)}" height="${r2(h * 0.5)}"/>`);
    } else if (p.s === "tae") {
      out.push(`<rect class="pn-hole" x="${r2(x + w * 0.2)}" y="${r2(y + h * 0.3)}" width="${r2(w * 0.6)}" height="${r2(h * 0.4)}"/>`);
    } else {
      out.push(`<rect class="pn-hole" x="${r2(x + w * 0.15)}" y="${r2(y + h * 0.3)}" width="${r2(w * 0.7)}" height="${r2(h * 0.4)}"/>`);
    }
    return out.join("");
  }

  function grilleSvg(g, detail) {
    const out = [`<rect class="pn-grille" x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="${g.r ? r2(Math.min(g.w, g.h) * 0.2) : 0.6}"/>`];
    if (detail !== "full") return out.join("");
    // Schlitze waagerecht (rund: Kreuz + Ring angedeutet)
    if (g.r) {
      out.push(`<rect class="pn-slit" x="${r2(g.x + g.w * 0.48)}" y="${r2(g.y + 1)}" width="${r2(g.w * 0.04)}" height="${r2(g.h - 2)}"/>`);
      out.push(`<rect class="pn-slit" x="${r2(g.x + 1)}" y="${r2(g.y + g.h * 0.48)}" width="${r2(g.w - 2)}" height="${r2(g.h * 0.04)}"/>`);
      out.push(`<rect class="pn-ring" x="${r2(g.x + g.w * 0.2)}" y="${r2(g.y + g.h * 0.2)}" width="${r2(g.w * 0.6)}" height="${r2(g.h * 0.6)}" rx="${r2(g.w * 0.3)}" ry="${r2(g.h * 0.3)}"/>`);
      return out.join("");
    }
    const n = Math.max(2, Math.min(24, Math.floor(g.h / 2.2)));
    for (let i = 1; i < n; i++) {
      out.push(`<rect class="pn-slit" x="${r2(g.x + 1)}" y="${r2(g.y + (g.h * i) / n - 0.35)}" width="${r2(g.w - 2)}" height="0.7"/>`);
    }
    return out.join("");
  }

  // Schraublöcher eines Montagewinkels (Mitte, Durchmesser in mm): zwei Reihen nahe der beiden Enden der Fläche.
  function bracketHoles(it) {
    const out = [];
    const d = 4.5;
    for (const fx of [7, it.w - 7]) {
      if (fx < d || fx > it.w - d) continue;
      for (const fy of [0.3, 0.7]) out.push({ x: it.x + fx, y: it.y + it.h * fy, d });
    }
    return out;
  }

  // Löcher einer Lochreihe: gleichmäßig über die Höhe verteilt, Durchmesser = Breite der Reihe.
  function ventHoles(it) {
    const n = Math.max(1, it.n || 1);
    const step = n > 1 ? (it.h - it.w) / (n - 1) : 0;
    return Array.from({ length: n }, (_, i) => ({ x: it.x, y: r2(it.y + i * step), d: it.w }));
  }

  // Teile der eigenen Fronten, die sich aus mehreren gleichen Formen zusammensetzen — als Rechtecke, für SVG und Canvas gleich.
  const SLIT_STEP = 7;
  function slitRects(it) {
    const n = Math.max(1, Math.floor(it.w / SLIT_STEP));
    return Array.from({ length: n }, (_, i) => ({ x: r2(it.x + i * SLIT_STEP), y: it.y, w: 2.6, h: it.h }));
  }
  function brushRects(it) {
    const n = Math.floor(it.w / 3);
    return Array.from({ length: n }, (_, i) => ({ x: r2(it.x + i * 3), y: r2(it.y + (i % 2 ? 1 : 0)), w: 1.2, h: r2(it.h - 1) }));
  }
  const screwSlots = (it) => [{ x: r2(it.x - it.r * 0.55), y: r2(it.y - 0.45), w: r2(it.r * 1.1), h: 0.9 }, { x: r2(it.x - 0.45), y: r2(it.y - it.r * 0.55), w: 0.9, h: r2(it.r * 1.1) }];
  // Luftschlitze eines Einschubs: drei Linien oben bzw. links.
  function bayLines(it) {
    return [0, 1, 2].map((i) => ({ x: r2(it.x + it.w * 0.12), y: r2(it.y + 4 + i * Math.min(3.6, it.h * 0.16)), w: r2(it.w * 0.76), h: 1.1 }));
  }
  const rectSvg = (cls, r, rx) => `<rect class="${cls}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"${rx ? ` rx="${rx}"` : ""}/>`;

  // Ein Bauteil (ohne Text) als SVG.
  function itemSvg(it, detail) {
    switch (it.t) {
      case "ln":
        return rectSvg("pn-line", it);
      case "scr":
        return `<circle class="pn-screw" cx="${it.x}" cy="${it.y}" r="${it.r}"/>` + (detail === "full" ? screwSlots(it).map((r) => rectSvg("pn-hole", r)).join("") : "");
      case "lab":
        return detail === "full" ? rectSvg("pn-lab", it, 0.4) : "";
      case "sl":
        return detail === "full" ? slitRects(it).map((r) => rectSvg("pn-hole", r, 1.2)).join("") : "";
      case "brush":
        return rectSvg("pn-hole", it, 1) + (detail === "full" ? brushRects(it).map((r) => rectSvg("pn-brush", r)).join("") : "");
      case "ring":
        return rectSvg("pn-ringout", it, 6) + rectSvg("pn-body is-own", { x: r2(it.x + 4), y: r2(it.y + 4), w: r2(it.w - 8), h: r2(it.h - 8) }, 3);
      case "rk":
        return rectSvg("pn-rocker", it, 1.5);
      case "body":
        return `<rect class="pn-body${it.rim ? " is-soft" : ""}${it.own ? " is-own" : ""}" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="${it.r || 1}"/>`
          // Doppelkontur: zweite Linie innen.
          + (it.rim && detail === "full" ? `<rect class="pn-rim" x="${r2(it.x + it.rim)}" y="${r2(it.y + it.rim)}" width="${r2(it.w - 2 * it.rim)}" height="${r2(it.h - 2 * it.rim)}" rx="${r2(Math.max(0.5, (it.r || 1) - it.rim))}"/>` : "");
      case "ear": {
        if (it.b) {
          // Montagewinkel eines Tischgeräts im 19"-Schrank: Blechfläche mit Schraublöchern an beiden Enden und einer Sicke.
          const holes = detail !== "full" ? "" : bracketHoles(it).map((h) => `<rect class="pn-hole" x="${r2(h.x - h.d / 2)}" y="${r2(h.y - h.d / 2)}" width="${h.d}" height="${h.d}" rx="${r2(h.d / 2)}"/>`).join("");
          const rib = detail !== "full" ? "" : `<rect class="pn-slit" x="${r2(it.x + 12)}" y="${r2(it.y + it.h / 2 - 0.4)}" width="${r2(Math.max(0, it.w - 24))}" height="0.8"/>`;
          return `<rect class="pn-ear is-bracket" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}"/>${rib}${holes}`;
        }
        const holes = detail !== "full" ? "" : [0.25, 0.75].map((f) => `<rect class="pn-hole" x="${r2(it.x + it.w / 2 - 2.5)}" y="${r2(it.y + it.h * f - 3)}" width="5" height="6" rx="2"/>`).join("");
        return `<rect class="pn-ear" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}"/>${holes}`;
      }
      case "bay": {
        const handle = it.v
          ? `<rect class="pn-handle" x="${r2(it.x + it.w * 0.2)}" y="${r2(it.y + it.h * 0.82)}" width="${r2(it.w * 0.6)}" height="${r2(Math.min(4, it.h * 0.05))}"/>`
          : `<rect class="pn-handle" x="${r2(it.x + it.w * 0.82)}" y="${r2(it.y + it.h * 0.2)}" width="${r2(Math.min(4, it.w * 0.05))}" height="${r2(it.h * 0.6)}"/>`;
        // Eigene Front: Griff und Luftschlitze, kein Lämpchen — die Zeichnung weiß nichts vom Zustand des Geräts.
        if (it.own) return rectSvg("pn-bay", it, 1.2) + (detail === "full" ? bayLines(it).map((r) => rectSvg("pn-hole", r)).join("") : "");
        const led = detail === "full" ? `<rect class="pn-led" x="${r2(it.x + 2)}" y="${r2(it.y + 2)}" width="1.8" height="1.8"/>` : "";
        return `<rect class="pn-bay" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="0.8"/>${handle}${led}`;
      }
      case "blank":
        // Blindblech: der Platz, den das Gehäuse nicht ausfüllt (1,5 HE in 2 HE).
        return `<rect class="pn-blank" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}"/>`;
      case "plate":
        // 2D: das Typenschild entsteht aus dem Text (CSS, passt sich der Schriftgröße an); die Fläche gilt für die 3D-Textur.
        return detail === "plate" ? `<rect class="pn-plate" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="0.8"/>` : "";
      case "gr":
        return grilleSvg(it, detail);
      case "lcd":
        return `<rect class="pn-lcd" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="0.8"/>`;
      case "led":
        return detail === "full" ? `<rect class="pn-led${it.off ? " is-off" : ""}" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="${it.sq ? 0.4 : r2(it.w / 2)}"/>${ledIconSvg(it)}` : "";
      case "blk":
        if (it.own) return rectSvg("pn-body is-own is-block", it, 0.8);
        // Portblock: abgesetzte Fläche hinter einer Buchsengruppe, bei zwei Reihen mit heller Trennlinie.
        return `<rect class="pn-blk" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="0.4"/>`
          + (it.sep && detail === "full" ? `<rect class="pn-sep" x="${it.x}" y="${it.sep}" width="${it.w}" height="0.45"/>` : "");
      case "pr":
        // Aufdruck in Originalgröße: wird mit der Zeichnung skaliert (nur in der vollen Stufe).
        return detail === "full" ? `<text class="pn-print${it.b ? " is-bold" : ""}${it.c ? " is-" + it.c : ""}" x="${it.x}" y="${it.y}" font-size="${it.s}" text-anchor="${it.a === "m" ? "middle" : it.a === "e" ? "end" : "start"}">${esc(it.v)}</text>` : "";
      case "pl":
        // Link-LED über einer Buchse (aus).
        return detail === "full" ? `<rect class="pn-pled" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}"/>` : "";
      case "vt":
        // Lochreihe (Lüftung): n Löcher untereinander.
        return detail === "full" ? ventHoles(it).map((v) => `<rect class="pn-vent" x="${v.x}" y="${v.y}" width="${v.d}" height="${v.d}" rx="${r2(v.d / 2)}"/>`).join("") : "";
      case "tab":
        // Lasche des Auszugsschilds.
        return detail === "full" ? `<rect class="pn-tab" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="0.4"/>` : "";
      case "btn":
        return `<rect class="pn-btn${it.ring ? " is-ring" : ""}" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="${r2(it.w / 2)}"/>`;
      case "slot":
        return `<rect class="pn-slot" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="0.5"/>`;
      case "p":
        return socketSvg(it) + (it.poe && !it.o && detail === "full" ? `<rect class="pn-poe" x="${r2(it.x)}" y="${r2(it.y + it.h + 0.3)}" width="${r2(it.w)}" height="0.8"/>` : "");
      default:
        return "";
    }
  }

  // SVG einer Platte. opts: { detail: 'full'|'simple', tone: 'dark'|'light', cls, mirror (Blick von hinten
  // auf eine Platte, die nach vorn zeigt — kommt hier nicht vor, Rückseiten haben ihre eigene Platte) }.
  function svg(face, opts = {}) {
    const detail = opts.detail || "full";
    const tone = opts.tone === "light" ? "tone-light" : "tone-dark";
    const body = face.items.map((it) => itemSvg(it, detail)).join("");
    const own = face.items.some((it) => it.t === "body" && it.own) ? " is-own" : "";
    return `<svg class="rk-panel ${tone}${own}${opts.cls ? " " + opts.cls : ""}" viewBox="0 0 ${face.w} ${face.h}" preserveAspectRatio="none" aria-hidden="true" focusable="false">${body}</svg>`;
  }

  // Beschriftungen als Anteil der Fläche: { x, y (Grundlinie), size (Anteil der Höhe), text, align }.
  function texts(face) {
    return face.items
      .filter((it) => it.t === "tx")
      .map((it) => ({ x: r4(it.x / face.w), y: r4(it.y / face.h), size: r4(it.s / face.h), text: it.v, key: !!it.key, cap: !!it.cap, align: it.a === "m" ? "middle" : it.a === "e" ? "end" : "start" }));
  }

  // HTML der Beschriftungen über der Zeichnung (eigene Klasse, Lage per Marken, keine Inline-Skripte).
  function textsHtml(face) {
    return texts(face)
      .map((t) => `<span class="pn-text is-${t.align}${t.key ? " is-key" : ""}${t.cap ? " is-cap" : ""}" style="--tx:${t.x};--ty:${t.y};--ts:${t.size}">${esc(t.text)}</span>`)
      .join("");
  }

  // Canvas: box = { x, y, w, h } in Bildpunkten, tones = { body, ear, hole, socket, grille, lcd, led, ink, edge }.
  function drawCanvas(ctx, face, box, tones) {
    const sx = box.w / face.w;
    const sy = box.h / face.h;
    const X = (mm) => box.x + mm * sx;
    const Y = (mm) => box.y + mm * sy;
    const rect = (it, fill, inset = 0) => {
      ctx.fillStyle = fill;
      ctx.fillRect(X(it.x) + inset, Y(it.y) + inset, it.w * sx - 2 * inset, it.h * sy - 2 * inset);
    };
    const circle = (x, y, r, fill) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(X(x), Y(y), r * Math.min(sx, sy), 0, Math.PI * 2);
      ctx.fill();
    };
    const rounded = (it, r, fill) => {
      ctx.fillStyle = fill;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(X(it.x), Y(it.y), it.w * sx, it.h * sy, r * Math.min(sx, sy));
      else ctx.rect(X(it.x), Y(it.y), it.w * sx, it.h * sy);
      ctx.fill();
    };
    for (const it of face.items) {
      const hole = tones.ownHole || tones.hole;
      if (it.t === "ln") {
        ctx.globalAlpha = 0.45;
        rect(it, hole);
        ctx.globalAlpha = 1;
      }
      else if (it.t === "scr") {
        circle(it.x, it.y, it.r, tones.metal || tones.ear);
        for (const r of screwSlots(it)) rect(r, hole);
      } else if (it.t === "lab") rounded(it, 0.4, tones.label || "#f3f5f4");
      else if (it.t === "sl") for (const r of slitRects(it)) rounded(r, 1.2, hole);
      else if (it.t === "brush") {
        rounded(it, 1, hole);
        for (const r of brushRects(it)) rect(r, tones.ownBay || tones.bay);
      } else if (it.t === "ring") {
        rounded(it, 6, tones.metal || tones.ear);
        rounded({ x: it.x + 4, y: it.y + 4, w: it.w - 8, h: it.h - 8 }, 3, tones.own || tones.body);
      } else if (it.t === "rk") rounded(it, 1.5, tones.rocker || tones.socket);
      else if (it.own && it.t === "bay") {
        rounded(it, 1.2, tones.ownBay || tones.bay);
        for (const r of bayLines(it)) rect(r, hole);
      } else if (it.own && (it.t === "body" || it.t === "blk")) rounded(it, it.r || 0.8, tones.own || tones.body);
      else if (it.t === "body") {
        if (it.r && ctx.roundRect) {
          // Gerundetes Gehäuse: die Ecken zeigen die Fläche darunter.
          ctx.fillStyle = tones.body;
          ctx.beginPath();
          ctx.roundRect(X(it.x), Y(it.y), it.w * sx, it.h * sy, it.r * Math.min(sx, sy));
          ctx.fill();
        } else rect(it, tones.body);
      } else if (it.t === "blk") rect(it, tones.blk || tones.socket);
      else if (it.t === "pr") {
        const px = it.s * sy;
        if (px < 5) continue;
        ctx.font = `${it.b ? 700 : 500} ${px}px system-ui, sans-serif`;
        ctx.fillStyle = it.c === "brand" ? tones.brand || tones.ink : tones.ink;
        ctx.textAlign = it.a === "m" ? "center" : it.a === "e" ? "right" : "left";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(it.v, X(it.x), Y(it.y));
        ctx.textAlign = "left";
      }
      else if (it.t === "pl") rect(it, tones.jack || tones.hole);
      else if (it.t === "tab") rect(it, tones.blk || tones.socket);
      else if (it.t === "vt") {
        ctx.fillStyle = tones.blk || tones.socket;
        for (const v of ventHoles(it)) {
          ctx.beginPath();
          ctx.arc(X(v.x + v.d / 2), Y(v.y + v.d / 2), (v.d / 2) * Math.min(sx, sy), 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (it.t === "blank") rect(it, tones.ear);
      else if (it.t === "plate") {
        // Typenschild: Gehäuseton, ein wenig zur Schriftfarbe hin.
        rect(it, tones.body);
        ctx.globalAlpha = 0.12;
        rect(it, tones.ink);
        ctx.globalAlpha = 1;
      }
      else if (it.t === "ear") {
        rect(it, tones.ear);
        if (it.b) {
          // Montagewinkel dezent: zum Gehäuseton hin abgedunkelt.
          ctx.globalAlpha = 0.45;
          rect(it, tones.body);
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = tones.hole;
        if (it.b) {
          // Montagewinkel: Sicke und Schraublöcher wie in der 2D-Zeichnung.
          ctx.fillRect(X(it.x + 12), Y(it.y + it.h / 2 - 0.4), Math.max(0, it.w - 24) * sx, Math.max(1, 0.8 * sy));
          for (const h of bracketHoles(it)) ctx.fillRect(X(h.x - h.d / 2), Y(h.y - h.d / 2), h.d * sx, h.d * sy);
        } else {
          for (const f of [0.25, 0.75]) ctx.fillRect(X(it.x + it.w / 2 - 2.5), Y(it.y + it.h * f - 3), 5 * sx, 6 * sy);
        }
      } else if (it.t === "bay") {
        rect(it, tones.socket);
        rect(it, tones.body, Math.max(1, Math.min(it.w * sx, it.h * sy) * 0.06));
        ctx.fillStyle = tones.socket;
        if (it.v) ctx.fillRect(X(it.x + it.w * 0.2), Y(it.y + it.h * 0.82), it.w * 0.6 * sx, Math.max(2, it.h * 0.04 * sy));
        else ctx.fillRect(X(it.x + it.w * 0.82), Y(it.y + it.h * 0.2), Math.max(2, it.w * 0.04 * sx), it.h * 0.6 * sy);
      } else if (it.t === "gr") {
        rect(it, tones.grille);
        ctx.fillStyle = tones.hole;
        const n = Math.max(2, Math.min(24, Math.floor(it.h / 2.2)));
        for (let i = 1; i < n; i++) ctx.fillRect(X(it.x + 1), Y(it.y + (it.h * i) / n) - 0.5, (it.w - 2) * sx, Math.max(1, 0.7 * sy));
      } else if (it.t === "lcd") rect(it, tones.lcd);
      else if (it.t === "led") {
        rect(it, it.off ? tones.jack || tones.hole : tones.led);
        const pts = it.ic && it.h * sy >= 6 ? ledIconPoints(it) : null;
        if (pts) {
          ctx.beginPath();
          pts.forEach(([px, py], i) => (i ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py))));
          ctx.closePath();
          if (it.ic === "cloud") { ctx.strokeStyle = tones.ledInk || "#f4f5f6"; ctx.lineWidth = 1; ctx.stroke(); } else { ctx.fillStyle = tones.ledInk || "#f4f5f6"; ctx.fill(); }
        } else if (it.ic && it.h * sy >= 10 && ctx.fillText) {
          ctx.font = `700 ${it.h * sy * 0.5}px system-ui, sans-serif`;
          ctx.fillStyle = tones.ledInk || "#f4f5f6";
          ctx.textAlign = "center";
          ctx.textBaseline = "alphabetic";
          ctx.fillText(it.ic, X(it.x + it.w / 2), Y(it.y + it.h * 0.68));
          ctx.textAlign = "left";
        }
      }
      else if (it.t === "btn" || it.t === "slot") rect(it, tones.socket);
      else if (it.t === "p" && it.o) {
        if (it.fr) rounded({ x: it.x - FRAME, y: it.y - FRAME, w: it.w + 2 * FRAME, h: it.h + 2 * FRAME }, 0.9, tones.metal || tones.ear);
        if (it.o === "c") {
          rect(it, tones.cage || tones.socket);
          ctx.fillStyle = tones.jack || tones.hole;
          ctx.fillRect(X(it.x + CAGE_IN), Y(it.y + CAGE_IN * 0.7), (it.w - 2 * CAGE_IN) * sx, (it.h - 1.4 * CAGE_IN) * sy);
        } else {
          ctx.fillStyle = tones.jack || tones.hole;
          ctx.beginPath();
          jackPoints(it).forEach(([px, py], i) => (i ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py))));
          ctx.closePath();
          ctx.fill();
        }
      } else if (it.t === "p") {
        rect(it, tones.socket);
        rect(it, tones.hole, Math.max(1, Math.min(it.w * sx, it.h * sy) * 0.14));
      } else if (it.t === "tx") {
        const px = Math.max(8, it.s * sy);
        if (px < 9) continue;
        ctx.font = `600 ${px}px system-ui, sans-serif`;
        ctx.fillStyle = tones.ink;
        ctx.textAlign = it.a === "m" ? "center" : it.a === "e" ? "right" : "left";
        ctx.textBaseline = "alphabetic";
        ctx.fillText(it.v, X(it.x), Y(it.y));
        ctx.textAlign = "left";
      }
    }
  }

  const api = { svg, texts, textsHtml, drawCanvas, itemSvg, jackPoints, ventHoles };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuRackPanel = api;
})(typeof window !== "undefined" ? window : globalThis);
