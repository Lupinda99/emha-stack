// Netzwerkplan (Paket R, Ausbau-Playbook 2026-09-24) — Oberfläche. Eigene Datei statt eines
// Blocks in app.js, aus demselben Grund wie device-file-ui.js: nach app.js geladen, benutzt
// dessen globale Bindungen (`view`, `api`, `escapeHtml`, `loadingHtml`, `dispatchRoute`,
// `setHeaderPath`, `setShellCustomer`, `moduleUrlDF`… — siehe device-file-ui.js Dateikopf für die
// vollständige Liste) direkt, ohne sie zu importieren.
//
// Das Layout (Knoten-/Kantenpositionen) kommt fertig vom Server (network-plan.js' layoutTopology,
// über /api/customers/:id/network-plan) — diese Datei zeichnet nur noch: baut aus dem JSON eine
// interaktive, selbst gerenderte SVG-Zeichnung (kein CDN, CSP bleibt script-src 'self'), mit
// Zoom/Pan über das viewBox-Attribut (Mausrad, Ziehen, Pfeiltasten, "Einpassen") und Klick auf
// einen Geräteknoten -> Geräteakte.
//
// ICON_SHAPES ist eine kleine, bewusste Kopie von network-plan.js' gleichnamiger Konstante
// (dieselbe Begründung wie device-file-ui.js' agentOnlineState: eine Serverdatei lässt sich hier
// nicht per <script> einbinden, und ein Build-Schritt nur dafür wäre mehr als der Nutzen).
"use strict";

const NETPLAN_ICON_SHAPES = {
  internet: [
    { op: "circle", cx: 12, cy: 12, r: 8 },
    { op: "line", x1: 4, y1: 12, x2: 20, y2: 12 },
    { op: "line", x1: 12, y1: 4, x2: 12, y2: 20 },
  ],
  firewall: [
    { op: "rect", x: 5, y: 4, w: 14, h: 16 },
    { op: "line", x1: 5, y1: 9, x2: 19, y2: 9 },
    { op: "line", x1: 5, y1: 14, x2: 19, y2: 14 },
    { op: "line", x1: 10, y1: 4, x2: 10, y2: 9 },
    { op: "line", x1: 15, y1: 9, x2: 15, y2: 14 },
    { op: "line", x1: 10, y1: 14, x2: 10, y2: 20 },
  ],
  router: [
    { op: "rect", x: 4, y: 10, w: 16, h: 8 },
    { op: "line", x1: 8, y1: 10, x2: 8, y2: 4 },
    { op: "line", x1: 16, y1: 10, x2: 16, y2: 4 },
    { op: "circle", cx: 9, cy: 16, r: 1 },
  ],
  switch: [
    { op: "rect", x: 4, y: 8, w: 16, h: 8 },
    { op: "circle", cx: 8, cy: 12, r: 1 },
    { op: "circle", cx: 12, cy: 12, r: 1 },
    { op: "circle", cx: 16, cy: 12, r: 1 },
  ],
  patchpanel: [
    { op: "rect", x: 4, y: 9, w: 16, h: 6 },
    { op: "line", x1: 7, y1: 9, x2: 7, y2: 15 },
    { op: "line", x1: 10, y1: 9, x2: 10, y2: 15 },
    { op: "line", x1: 13, y1: 9, x2: 13, y2: 15 },
    { op: "line", x1: 16, y1: 9, x2: 16, y2: 15 },
  ],
  server: [
    { op: "rect", x: 5, y: 4, w: 14, h: 6 },
    { op: "rect", x: 5, y: 14, w: 14, h: 6 },
    { op: "circle", cx: 16, cy: 7, r: 0.8 },
    { op: "circle", cx: 16, cy: 17, r: 0.8 },
  ],
  ap: [
    { op: "rect", x: 5, y: 15, w: 3, h: 5 },
    { op: "rect", x: 10.5, y: 11, w: 3, h: 9 },
    { op: "rect", x: 16, y: 6, w: 3, h: 14 },
  ],
  printer: [
    { op: "rect", x: 6, y: 9, w: 12, h: 7 },
    { op: "rect", x: 8, y: 4, w: 8, h: 5 },
    { op: "rect", x: 8, y: 16, w: 8, h: 5 },
  ],
  ups: [
    { op: "rect", x: 6, y: 4, w: 12, h: 16 },
    { op: "line", x1: 13, y1: 8, x2: 10, y2: 13 },
    { op: "line", x1: 10, y1: 13, x2: 14, y2: 13 },
    { op: "line", x1: 14, y1: 13, x2: 11, y2: 19 },
  ],
  other: [{ op: "rect", x: 5, y: 5, w: 14, h: 14 }],
};

const SVGNS = "http://www.w3.org/2000/svg";
function svgEl(name, attrs) {
  const el = document.createElementNS(SVGNS, name);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  return el;
}

function netplanIconEl(kind, x, y, size) {
  const g = svgEl("g", { class: "netplan-icon" });
  const scale = size / 24;
  const ops = NETPLAN_ICON_SHAPES[kind] || NETPLAN_ICON_SHAPES.other;
  for (const op of ops) {
    if (op.op === "rect") {
      g.appendChild(svgEl("rect", { x: x + op.x * scale, y: y + op.y * scale, width: op.w * scale, height: op.h * scale }));
    } else if (op.op === "circle") {
      g.appendChild(svgEl("circle", { cx: x + op.cx * scale, cy: y + op.cy * scale, r: Math.max(0.6, op.r * scale) }));
    } else {
      g.appendChild(svgEl("line", { x1: x + op.x1 * scale, y1: y + op.y1 * scale, x2: x + op.x2 * scale, y2: y + op.y2 * scale }));
    }
  }
  return g;
}

function netplanStatusSign(status) {
  if (!status) return "";
  if (status.kind === "ok") return "✓";
  if (status.kind === "bad") return "✕";
  return "–";
}
function netplanStatusClass(status) {
  if (!status) return "";
  if (status.kind === "ok") return "st-ok";
  if (status.kind === "bad") return "st-crit";
  return "is-stale";
}

// --- Zoom/Pan über viewBox ----------------------------------------------------------------------
// Kein Transform auf einer inneren <g>, sondern das viewBox-Attribut der <svg> selbst: Kanten/
// Text bleiben dadurch in Original-Benutzereinheiten, keine gesonderte Behandlung von
// stroke-width bei Zoomstufen nötig — das ist das übliche Vorgehen für selbst gebautes SVG-Pan/
// Zoom ohne Bibliothek.
function createNetplanViewport(svg, content) {
  let vb = { x: 0, y: 0, w: content.width || 100, h: content.height || 100 };
  const MIN_SCALE = 0.25;
  const MAX_SCALE = 4;
  let baseW = vb.w;

  function apply() {
    svg.setAttribute("viewBox", `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
  }
  function fit() {
    const pad = 16;
    vb = { x: -pad, y: -pad, w: (content.width || 100) + pad * 2, h: (content.height || 100) + pad * 2 };
    baseW = vb.w;
    apply();
  }
  function clientToSvg(clientX, clientY) {
    const rect = svg.getBoundingClientRect();
    const x = vb.x + ((clientX - rect.left) / rect.width) * vb.w;
    const y = vb.y + ((clientY - rect.top) / rect.height) * vb.h;
    return { x, y };
  }
  function zoomAt(clientX, clientY, factor) {
    const p = clientToSvg(clientX, clientY);
    const newScale = clamp((baseW / vb.w) * factor, MIN_SCALE, MAX_SCALE);
    const newW = baseW / newScale;
    const newH = newW * (vb.h / vb.w);
    vb = {
      x: p.x - ((p.x - vb.x) / vb.w) * newW,
      y: p.y - ((p.y - vb.y) / vb.h) * newH,
      w: newW,
      h: newH,
    };
    apply();
  }
  function pan(dxClient, dyClient) {
    const rect = svg.getBoundingClientRect();
    vb.x -= (dxClient / rect.width) * vb.w;
    vb.y -= (dyClient / rect.height) * vb.h;
    apply();
  }
  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }
  fit();
  return { fit, zoomAt, pan, apply, get box() { return vb; } };
}

function wireNetplanInteraction(svg, viewport) {
  svg.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
      viewport.zoomAt(ev.clientX, ev.clientY, factor);
    },
    { passive: false }
  );

  let dragging = false;
  let last = null;
  svg.addEventListener("mousedown", (ev) => {
    if (ev.button !== 0) return;
    dragging = true;
    last = { x: ev.clientX, y: ev.clientY };
    svg.classList.add("is-dragging");
  });
  window.addEventListener("mousemove", (ev) => {
    if (!dragging) return;
    viewport.pan(ev.clientX - last.x, ev.clientY - last.y);
    last = { x: ev.clientX, y: ev.clientY };
  });
  window.addEventListener("mouseup", () => {
    dragging = false;
    svg.classList.remove("is-dragging");
  });

  svg.setAttribute("tabindex", "0");
  svg.addEventListener("keydown", (ev) => {
    const step = 40;
    if (ev.key === "ArrowLeft") { viewport.pan(step, 0); ev.preventDefault(); }
    else if (ev.key === "ArrowRight") { viewport.pan(-step, 0); ev.preventDefault(); }
    else if (ev.key === "ArrowUp") { viewport.pan(0, step); ev.preventDefault(); }
    else if (ev.key === "ArrowDown") { viewport.pan(0, -step); ev.preventDefault(); }
    else if (ev.key === "+" || ev.key === "=") { const r = svg.getBoundingClientRect(); viewport.zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1.2); ev.preventDefault(); }
    else if (ev.key === "-") { const r = svg.getBoundingClientRect(); viewport.zoomAt(r.left + r.width / 2, r.top + r.height / 2, 1 / 1.2); ev.preventDefault(); }
    else if (ev.key === "0") { viewport.fit(); ev.preventDefault(); }
  });
}

function netplanNodeEl(customerId, n) {
  const g = svgEl("g", {
    class: `netplan-node netplan-node-${n.kind}${n.unwired ? " is-unwired" : ""}`,
    "data-node-id": n.id,
    tabindex: n.key ? "0" : null,
    role: n.key ? "link" : "img",
    "aria-label": [n.name, n.typeLabel, n.ip, n.status ? `${n.status.label}` : ""].filter(Boolean).join(", "),
  });
  g.appendChild(svgEl("rect", { class: "netplan-node-box", x: n.x, y: n.y, width: n.width, height: n.height, rx: 9 }));
  const iconSize = 16;
  const iconX = n.x + 8;
  const iconY = n.y + (n.height - iconSize) / 2;
  g.appendChild(netplanIconEl(n.icon, iconX, iconY, iconSize));
  const textX = iconX + iconSize + 8;
  // data-fit: so breit darf die Zeile werden (netplanFitTexts kürzt sie, sobald die Zeichnung steht; der volle Text ist im Hinweis).
  const line = (cls, y, text) => {
    const el = svgEl("text", { class: cls, x: textX, y: n.y + y, "data-fit": n.width - (textX - n.x) - 8 });
    el.textContent = text;
    g.appendChild(el);
  };
  line("netplan-node-name", 17, n.name);
  // Internet: Adressbereich und öffentliche Adresse untereinander, zusammen ragten sie aus dem Kästchen.
  (n.lines || [n.ip]).filter(Boolean).forEach((text, i) => line("netplan-node-ip", 31 + i * 14, text));
  if (n.kind === "device") line(`netplan-node-status ${netplanStatusClass(n.status)}`, 45, `${netplanStatusSign(n.status)} ${(n.status && n.status.label) || ""}`.trim());
  const title = svgEl("title");
  title.textContent = [n.name, n.typeLabel, n.ip, n.status ? n.status.label : ""].filter(Boolean).join(" · ");
  g.appendChild(title);

  if (n.key) {
    const go = () => { window.location.hash = `/kunden/${customerId}/geraete/${String(n.key).replace(/^g/, "")}`; };
    g.addEventListener("click", go);
    g.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); go(); }
    });
  }
  return g;
}

function netplanEdgeLabel(e) {
  const parts = [];
  if (e.portALabel || e.portBLabel) parts.push([e.portALabel, e.portBLabel].filter(Boolean).join(" ↔ "));
  if (e.vlanInfo) parts.push(e.vlanInfo);
  if (e.speed) parts.push(e.speed);
  if (e.cableType) parts.push(e.cableType);
  if (e.note) parts.push(e.note);
  return parts.join(" · ");
}

function netplanEdgeEl(e) {
  const label = netplanEdgeLabel(e);
  const g = svgEl("g", {
    class: `netplan-edge netplan-edge-${e.kind}`,
    tabindex: label ? "0" : null,
    role: label ? "img" : null,
    "aria-label": label || null,
  });
  g.appendChild(svgEl("line", { class: "netplan-edge-line", x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 }));
  // Ein breiterer, unsichtbarer Strich als eigentliches Ziel für Hover/Fokus — eine 1,25px-Linie
  // zu treffen ist mit Maus oder Tastaturfokus unrealistisch schmal.
  g.appendChild(svgEl("line", { class: "netplan-edge-hit", x1: e.x1, y1: e.y1, x2: e.x2, y2: e.y2 }));
  if (label) {
    const title = svgEl("title");
    title.textContent = label;
    g.appendChild(title);
    const text = svgEl("text", { class: "netplan-edge-label", x: e.midX, y: e.midY });
    text.textContent = label;
    g.appendChild(text);
  }
  return g;
}

function netplanGroupEl(g) {
  const wrap = svgEl("g", { class: "netplan-group" });
  wrap.appendChild(svgEl("rect", { class: "netplan-group-box", x: g.x, y: g.y, width: g.width, height: g.height, rx: 10 }));
  if (g.name) {
    const label = svgEl("text", { class: "netplan-group-label", x: g.x + 10, y: g.y + 16 });
    label.textContent = `Standort: ${g.name}`;
    wrap.appendChild(label);
  }
  if (g.unwiredBox) {
    wrap.appendChild(
      svgEl("rect", {
        class: "netplan-unwired-box",
        x: g.unwiredBox.x, y: g.unwiredBox.y, width: g.unwiredBox.width, height: g.unwiredBox.height, rx: 8,
      })
    );
    const label = svgEl("text", { class: "netplan-unwired-label", x: g.unwiredBox.x + 8, y: g.unwiredBox.y + 13 });
    label.textContent = g.unwiredBox.label;
    wrap.appendChild(label);
  }
  return wrap;
}

// Zeilen auf die Breite ihres Kästchens kürzen. Gemessen wird am fertigen Text, deshalb erst nach dem Einsetzen in die Seite.
function netplanFitTexts(svg) {
  svg.querySelectorAll("text[data-fit]").forEach((el) => {
    const max = Number(el.getAttribute("data-fit"));
    let text = el.textContent;
    let width = el.getComputedTextLength();
    while (width > max && text.length > 1) {
      text = text.slice(0, Math.min(text.length - 1, Math.max(1, Math.floor((text.length * max) / width))));
      el.textContent = `${text.trimEnd()}…`;
      width = el.getComputedTextLength();
    }
  });
}

function buildNetplanSvg(customerId, layout, { showLocationLabels }) {
  const svg = svgEl("svg", { class: "netplan-svg", role: "group", "aria-label": "Netzwerkplan" });
  const groupsLayer = svgEl("g", { class: "netplan-layer-groups" });
  const edgesLayer = svgEl("g", { class: "netplan-layer-edges" });
  const nodesLayer = svgEl("g", { class: "netplan-layer-nodes" });
  // Live-Check M1: `g` war const und wurde neu zugewiesen — TypeError bei nur einem Standort bzw.
  // gewähltem Standort (showLocationLabels false), der Netzwerkplan kam nie an.
  for (const g of layout.groups) {
    groupsLayer.appendChild(netplanGroupEl(showLocationLabels ? g : Object.assign({}, g, { name: "" })));
  }
  for (const e of layout.edges) edgesLayer.appendChild(netplanEdgeEl(e));
  for (const n of layout.nodes) nodesLayer.appendChild(netplanNodeEl(customerId, n));
  svg.appendChild(groupsLayer);
  svg.appendChild(edgesLayer);
  svg.appendChild(nodesLayer);
  return svg;
}

// --- Route: #/kunden/:id/netzwerkplan[?location=<id>&geraet=<key>] ------------------------------

// IT-Doku › Netzwerk (Task 4, Navigations-Umbau Welle 1, 2026-09-28): eingebettet als Abschnitt
// statt eigener Seite (`opts.embedded`), analog renderConnections in app.js. Die eigene Seite
// (`#/netzwerkplan` existiert nicht mehr, legacyRedirect leitet um) bleibt als Funktion.
async function renderNetworkPlan(customerId, query, opts = {}) {
  const container = opts.container || view;
  if (!opts.embedded) container.innerHTML = loadingHtml("Lädt Netzwerkplan …");
  const highlightKey = (query && query.get("geraet")) || null;
  // Ein Hervorhebungs-Sprung aus der Geräteakte soll das Gerät garantiert zeigen, unabhängig
  // davon, zu welchem Standort es gehört — deshalb ignoriert er einen Standort-Filter.
  const wantedLocation = highlightKey ? "" : (query && query.get("location")) || "";

  const [{ customer }, plan] = await Promise.all([
    api(`/api/customers/${customerId}`),
    api(`/api/customers/${customerId}/network-plan${wantedLocation ? `?location=${encodeURIComponent(wantedLocation)}` : ""}`),
  ]);
  if (!opts.embedded) {
    setShellCustomer(customer);
    setHeaderPath([customer.name, `#/kunden/${customerId}`], "Netzwerkplan");
  }

  const locations = plan.locations || [];
  const activeLocation = wantedLocation && locations.some((l) => String(l.id) === String(wantedLocation)) ? wantedLocation : "";

  // Steuerung (Standort, Einpassen, Export): im Kopf der Seite, eingebettet als eigene Zeile über dem Plan.
  const controls = `

        ${
          locations.length > 1
            ? `<select id="netplan-location" aria-label="Standort">
                 <option value=""${activeLocation === "" ? " selected" : ""}>Alle Standorte</option>
                 ${locations.map((l) => `<option value="${l.id}"${String(l.id) === String(activeLocation) ? " selected" : ""}>${escapeHtml(l.name)}</option>`).join("")}
               </select>`
            : ""
        }
        <button type="button" class="btn btn-secondary" id="netplan-fit">Einpassen</button>
        ${
          // Export braucht „doku.export" (lib/permission-gates.js) — ohne das Recht kein Menü.
          can("doku.export")
            ? moreMenuHtml([
                { label: "Als SVG exportieren", href: `/api/customers/${customerId}/network-plan/export.svg${activeLocation ? `?location=${activeLocation}` : ""}` },
                { label: "Als PDF exportieren (A4 quer)", href: `/api/customers/${customerId}/network-plan/export.pdf${activeLocation ? `?location=${activeLocation}` : ""}` },
                { label: "Als PDF exportieren (A3 quer)", href: `/api/customers/${customerId}/network-plan/export.pdf?size=A3${activeLocation ? `&location=${activeLocation}` : ""}` },
              ])
            : ""
        }

`;

  container.innerHTML = `
    ${opts.embedded ? `<div class="cluster no-print mb-2">${controls}</div>` : pageHeadHtml({
      crumbs: [["Kunden", "#/kunden"], [customer.name, `#/kunden/${customerId}`], "Netzwerkplan"], title: "Netzwerkplan", viewTitle: `Netzwerkplan · ${customer.name}`,
      intro: "Automatisch aus Schränken, Verbindungen und Geräteliste erzeugt — Internet, Firewalls/Router, Switches und Endgeräte, nach Standort und Schrank gruppiert.", actions: controls })}
    <p class="netplan-legend">
      <span><span class="dot st-ok" aria-hidden="true"></span> ✓ Online</span>
      <span><span class="dot is-stale" aria-hidden="true"></span> – Veraltet/kein Agent</span>
      <span><span class="dot st-crit" aria-hidden="true"></span> ✕ Offline</span>
    </p>
    <div class="netplan-canvas" id="netplan-canvas"></div>
  `;

  const canvas = document.getElementById("netplan-canvas");
  if (!plan.layout.nodes.length) {
    canvas.innerHTML = `<div class="empty-state"><h2>Noch kein Netzwerkplan</h2><p>Für ${activeLocation ? "diesen Standort" : "diesen Kunden"} sind noch keine Schränke, Geräte oder Verbindungen dokumentiert.</p></div>`;
    return;
  }

  const svg = buildNetplanSvg(customerId, plan.layout, { showLocationLabels: locations.length > 1 && !activeLocation });
  canvas.appendChild(svg);
  netplanFitTexts(svg);
  const viewport = createNetplanViewport(svg, plan.layout);
  wireNetplanInteraction(svg, viewport);
  document.getElementById("netplan-fit").addEventListener("click", () => viewport.fit());

  const locationSelect = document.getElementById("netplan-location");
  if (locationSelect) {
    locationSelect.addEventListener("change", () => {
      const v = locationSelect.value;
      window.location.hash = `/kunden/${customerId}/netzwerkplan${v ? `?location=${v}` : ""}`;
    });
  }

  if (highlightKey) {
    // Der Knotenschlüssel ist immer exakt der Geräteschlüssel (g<id>/r<id>) — ein verknüpftes
    // Schrankgerät leitet in device-file-ui.js schon vorher auf seine g<id>-Akte um, ein
    // r<id>-Schlüssel kommt hier also nur für ein unverknüpftes Schrankgerät an.
    const target = svg.querySelector(`[data-node-id="${escapeCssIdent(highlightKey)}"]`);
    if (target) {
      target.classList.add("is-highlighted");
      // Zentrieren statt nur "einpassen": das gesuchte Gerät soll ohne weiteres Scrollen/Zoomen
      // in der Mitte sichtbar sein.
      const box = target.querySelector(".netplan-node-box");
      if (box) {
        const x = Number(box.getAttribute("x")) + Number(box.getAttribute("width")) / 2;
        const y = Number(box.getAttribute("y")) + Number(box.getAttribute("height")) / 2;
        const vb = viewport.box;
        svg.setAttribute("viewBox", `${x - vb.w / 2} ${y - vb.h / 2} ${vb.w} ${vb.h}`);
      }
      if (typeof target.focus === "function") target.focus({ preventScroll: true });
    }
  }
}

function escapeCssIdent(s) {
  return String(s || "").replace(/[^a-zA-Z0-9_-]/g, "");
}
