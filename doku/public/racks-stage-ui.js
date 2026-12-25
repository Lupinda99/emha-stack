// racks-stage-ui.js — die Zeichnung des Schranks (2026-12-23): EINE Fläche für einen Schrank und für mehrere nebeneinander
// (app-racks.js, racks-pair-ui.js). Maße ohne DOM in racks-stage.js (window.dokuRackStage).
//
//   - Namen, Menü (⋯) und Kurzangaben stehen in einer Spalte neben dem Schrank, die HE-Zahlen am Holm. Die Blende gehört
//     ganz der Zeichnung; Schrift bleibt in jeder Größe lesbar. Nebeneinander sieht jeder Schrank genauso aus wie allein.
//   - Kabel sind standardmäßig nicht eingezeichnet (Nutzerwunsch 2026-12-23). Gezeichnet wird, was gewählt ist: ein Kabel
//     aus der Kabelübersicht, ein gezeigter Weg, oder die Zwecke, deren Schalter an ist (racks-cables-ui.js).
//   - Zeigen auf einen Anschluss: sofort ein Hinweis mit Gegenstelle, Zweck und Dose, beide Enden hervorgehoben.
//   - Im Patch-Modus fallen freie Höheneinheiten zu einem Streifen zusammen, die Anschlüsse werden größer.
//
// Klassisches Skript im globalen Bereich der App. Eine Fläche ist ein Objekt { host, ws, u, units, draw(), … } (rackStage);
// `ws` beschreibt, was gezeigt wird: { units: [{ rack, devices, side, headHtml }], devices, connections, ctx }.

let rackStage = null; // die gerade gezeigte Fläche
let rackSelectedCableId = null; // gewähltes Kabel (Fläche und Kabelübersicht)
let rackSelectedAtPort = false; // seine Angaben stehen im Fenster am Anschluss: die Kabelübersicht markiert dann nur die Zeile

const RACK_LANE_ALL = 56; // Breite eines Kabelwegs in px, sobald ganze Zwecke eingezeichnet sind
// Zustand des Startpunkts im aria-label des Anschlusses.
const RACK_START_WORD = "Startpunkt, jetzt Zielport wählen (Esc bricht ab)";

// Größe: gemerkt je Betrachter, für einen Schrank und für mehrere nebeneinander getrennt (dort teilt sich die Breite).
const rackZoomKey = (many) => (many ? "doku_rack_zoom_neben" : "doku_rack_zoom");
function rackZoomChoice(many) {
  try {
    return window.dokuRackStage.parseChoice(localStorage.getItem(rackZoomKey(many)));
  } catch {
    return "auto";
  }
}
function setRackZoomChoice(v, many) {
  try {
    localStorage.setItem(rackZoomKey(many), String(v));
  } catch {
    /* Speicher gesperrt: es bleibt bei „Normal“ */
  }
}

// Die beiden Enden eines Kabels als Anschlüsse der Fläche, soweit sie dort zu sehen sind.
const rackCableEnds = (inner, c) => [c.port_a_id, c.port_b_id].map((id) => inner.querySelector(`.port[data-port-id="${id}"]`)).filter(Boolean);

// Höhe dessen, was oben klebt: Kopfleiste der Shell und die Leiste der Schrankansicht.
function rackStickyTop() {
  const head = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--shell-header-h")) || document.querySelector(".app-header")?.offsetHeight || 64;
  const bars = view.querySelector(".rack-bars");
  return head + (bars && getComputedStyle(bars).position === "sticky" ? bars.offsetHeight : 0);
}

// --- Aufbau ------------------------------------------------------------------------------------------------------------

// Ein Schrank der Fläche: Port-Lagen, was voll und was angedeutet gezeichnet wird, Zeilen der Höheneinheiten.
function rackUnitModel(unit, patching) {
  const M = window.dokuRackModel;
  const SH = window.dokuRackShelf;
  const S = window.dokuRackStage;
  const { rack, devices, side } = unit;
  const layouts = new Map(devices.map((d) => [d.id, window.dokuRackLibrary.portPositions(d)]));
  const inRack = devices.filter((d) => !SH.isDesk(d));
  return {
    ...unit, layouts,
    // Anschlüsse eines Geräts, die zur gezeigten Seite zeigen (Netzteile eines vorn eingebauten Servers erscheinen hinten).
    facing: (d) => layouts.get(d.id).ports.filter((pl) => pl.rackFace === side),
    map: S.rowMap(rack.height_u, S.usedSet(inRack), { compress: patching }),
    shown: inRack.filter((d) => M.sideOf(d) === side),
    ghosts: inRack.filter((d) => M.sideOf(d) !== side),
    // Tischgeräte stehen auf ihrem Fachboden: sitzt der auf der anderen Seite, liegen auch sie hinter dem, was hier eingebaut ist.
    desks: devices.filter((d) => SH.isDesk(d) && M.sideOf(d) === side),
    ghostDesks: devices.filter((d) => SH.isDesk(d) && M.sideOf(d) !== side),
  };
}

// Zeile und Höhe eines Geräts in der Zeichnung (in HE-Zeilen).
function rackDeviceRows(m, d) {
  const at = m.map.at(d.position_u);
  return { at, span: m.map.at(Math.min(m.rack.height_u, d.position_u + d.height_u - 1)) + 1 - at };
}

function rackPortHtml(d, port, label, placed, geom, connections) {
  const M = window.dokuRackModel;
  const S = window.dokuRackStage;
  const conn = connections.get(port.id) || null;
  const isPending = !conn && port.id === pendingPortId;
  const isExtra = port.port_number >= window.dokuRackLibrary.EXTRA_BASE;
  const box = S.portBox(placed, geom.w, geom.h, { drawn: geom.drawn });
  const nr = S.nrFont(port.kind === "power" ? box.w * 0.85 : box.w, box.h, label.length, window.devicePixelRatio);
  const cls = ["port", "is-placed", port.kind === "sfp" ? "sfp" : "", port.kind === "power" ? "power" : "", isExtra ? "is-extra" : "",
    placed.orient ? `is-jack-${placed.orient}` : "", nr ? "" : "is-bare", conn ? "connected" : isPending ? "pending" : "", conn && conn.planned ? "is-planned" : ""].filter(Boolean).join(" ");
  // Herstellermodell: der Name aus der Vorlage („LAN 1", „DSL", „FON 2 (seitlich)") statt „Port 5".
  const kindWord = placed.name
    ? (/^\d+$/.test(placed.name) ? `Port ${placed.name}` : placed.name)
    : M.portDisplay(port, d);
  const kindLabel = placed.group ? `${kindWord} (${placed.group})` : kindWord;
  // Trägt der Port nur den Namen aus der Vorlage als Beschriftung, nicht doppelt nennen.
  const ownLabel = port.label && placed.name !== port.label && port.label !== kindWord && !(isExtra && kindWord.includes(port.label)) ? ` (${port.label})` : "";
  const peer = conn ? rackPeerText(port.id) : "";
  // Reserviert oder defekt (racks-marks-ui.js): Zeichen am Anschluss, Wort und Grund im aria-label und im Hinweis.
  const marked = window.dokuRackPatch.markText(port);
  const state = conn
    ? [`${conn.planned ? "geplant" : "verbunden"}${peer ? ` → ${peer}` : ""}`, window.dokuRackCables.vlanText(conn), conn.speed, marked].filter(Boolean).join(", ")
    : isPending ? RACK_START_WORD : marked || "frei";
  const name = `${kindLabel}${ownLabel}`;
  const color = vlanColorMode && conn && conn.vlan ? `;--port-fill:${vlanColor(conn.vlan)}` : "";
  return `<button type="button" class="${cls}" data-port-id="${port.id}" style="--px:${placed.x};--py:${placed.y};--pw:${box.w}px;--ph:${box.h}px${nr ? `;--nr:${nr}px` : ""}${color}" data-name="${escapeHtml(name)}" aria-label="${escapeHtml(`${name} — ${state}`)}"${marked ? ` data-free="${escapeHtml(marked)}"` : ""}><span class="port-nr">${label}</span>${rackMarkHtml(window.dokuRackPatch.markOf(port))}</button>`;
}

// Ein Gerät: Herstellerzeichnung oder schlichte Blende, darauf die Anschlüsse an ihren Plätzen.
// opts.ghost = Gerät der anderen Seite, nur angedeutet; opts.desk = Tischgerät auf einem Fachboden { top, height, left, width }.
function rackDeviceHtml(m, d, geo, { ghost = false, desk = null } = {}) {
  const M = window.dokuRackModel;
  const { u, faceW, connections, simple } = geo;
  const rows = desk ? null : rackDeviceRows(m, d);
  const top = desk ? desk.top : rows.at * u;
  const h = desk ? desk.height : rows.span * u - 1;
  const w = desk ? desk.width * faceW : faceW;
  const layout = m.layouts.get(d.id);
  const face = layout.panel ? layout.panel[m.side === M.sideOf(d) ? "front" : "rear"] : null;
  const shelf = window.dokuRackShelf.isShelf(d);
  const portsHtml = rackLibraryPortsHtml(d, layout, m.side, (port, label, placed) => rackPortHtml(d, port, label, placed, { w, h, drawn: !!face }, connections));
  let area = "";
  if (face) {
    // Beschriftung der Platte nur, wo sie lesbar ist (Bildpunkte je mm); darunter nennt der Hinweis den Namen.
    const perMm = w / face.w;
    const tone = layout.tone === "light" ? "light" : "dark";
    const drawing = window.dokuRackPanel.svg(face, { tone: layout.tone, detail: simple ? "simple" : "full" }) + (perMm < 1.3 ? "" : window.dokuRackPanel.textsHtml(face));
    // Beschriftungsstreifen unter den Buchsen (racks-fronts.js): dort steht, welche Dose hinten aufliegt; ohne Streifen auf der Blende.
    const strip = !simple && face.items.some((it) => it.t === "lab");
    area = `<div class="port-area is-panel tone-${tone}${strip ? " has-strip" : ""}${simple ? " is-simple" : ""}${perMm < 2.6 ? " is-tiny" : ""}">${drawing}${portsHtml}</div>`;
  } else if (portsHtml) area = `<div class="port-area">${portsHtml}</div>`;
  const cls = ["device", ghost ? "is-ghost" : "", desk ? "is-desk" : "", shelf ? "is-shelf" : "", face ? "has-panel" : "", d.planned ? "is-planned" : ""].filter(Boolean).join(" ");
  const place = `--top:${top}px;--h:${h}px${desk ? `;--dl:${desk.left};--dw:${desk.width}` : ""}`;
  // Gerät ohne Zeichnung und ohne Anschlüsse auf dieser Seite: die Blende trägt seine Art als Wort.
  const plain = !area && !shelf && !ghost ? `<span class="device-plain">${escapeHtml(desk ? d.name : TYPE_LABELS[d.type] || d.type)}</span>` : "";
  // Das Wort steht auch am Schild daneben; hier, wo es neben den Anschlüssen Platz hat – in einer kleinen Zeichnung entsprechend klein.
  const xs = layout.ports.filter((pl) => pl.rackFace === m.side).map((pl) => pl.x);
  const room = !xs.length || Math.max(...xs) < 0.8 ? "" : Math.min(...xs) > 0.2 ? " is-left" : null;
  const plan = d.planned && !ghost && h >= 12 && w >= 120 && room !== null ? `<span class="rack-plan-tag${room}${h < 22 ? " is-tiny" : ""}">geplant</span>` : "";
  return `<div class="${cls}" data-device-id="${d.id}" style="${place};--type-color:var(--type-${d.type})">${area}${plain}${plan}</div>`;
}

// Kurzangaben eines Geräts unter dem Namen: IP als Verweis ins Inventar, Art, PoE, Leistung, Wissensdatenbank.
function rackTagFactsHtml(m, d, { ghost, onShelf = 0 }) {
  if (ghost) return `<span>${m.side === "front" ? "hinten" : "vorn"}${onShelf ? `, ${onShelf === 1 ? "1 Gerät" : `${onShelf} Geräte`} darauf` : d.planned ? " geplant" : " eingebaut"}</span>`;
  const facts = [];
  if (d.planned) facts.push(`<span class="rack-tag-plan">geplant${d.plan_note ? `: ${escapeHtml(d.plan_note)}` : ""}</span>`);
  if (d.inventory) {
    facts.push(`<a class="device-inv-link" href="#/kunden/${m.rack.customer_id}/geraete/${d.inventory.id}" title="${escapeHtml(`Inventar öffnen: ${inventoryTitle(d.inventory)}`)}">${escapeHtml(d.inventory.ip_adresse || "Inventar")}</a>`);
  }
  // Ein Fachboden hat keine eigene Geräteart („Sonstiges“); seine Tiefe sagt, was darauf passt.
  const shelf = window.dokuRackShelf.isShelf(d);
  facts.push(`<span>${escapeHtml(shelf ? (d.depth_mm ? `${d.depth_mm} mm tief` : "Fachboden") : TYPE_LABELS[d.type] || d.type)}</span>`);
  if (d.poe) facts.push("<span>PoE</span>");
  if (Number.isInteger(d.power_w)) facts.push(`<span>${d.power_w} W</span>`);
  if (d.know_url) facts.push(`<a class="device-know-link" href="${escapeHtml(d.know_url)}" target="_blank" rel="noopener noreferrer" title="In der Wissensdatenbank öffnen">Wissen</a>`);
  if (d.power_source) facts.push(`<span>${escapeHtml(d.power_source)}</span>`);
  return facts.join(" · ");
}

// Worte an den Namensschildern („ohne Netz“, „3/24 geprüft“). Danach die gekürzten Namen: rechtsbündig ragte das „…“ aus dem
// Schild, dort bekommt es eigenen Platz (styles.css .is-cut) – ein Wort darunter nimmt dem Namen eine Zeile.
function rackStageWords(inner) {
  rackImpactMark(inner);
  rackCheckMark(inner);
  const names = [...inner.querySelectorAll(".device-name")];
  names.forEach((el) => el.classList.remove("is-cut"));
  const cut = names.map((el) => el.scrollHeight > el.clientHeight + 2);
  names.forEach((el, i) => el.classList.toggle("is-cut", cut[i]));
}

// over = Zeile, die nur das ausgeklappte Schild zeigt; rest = so viele sind es, die diese Zeile mitnennt; wide = neben dem Namen ist Platz.
function rackTagRowHtml(d, { sub = false, over = false, rest = 0, wide = false } = {}) {
  const drag = meState.canWrite && !patchUi.on && !rackCheck.on;
  const cls = drag ? "device-handle" : meState.canWrite ? "" : "is-static";
  const hint = drag ? " — Klick bearbeitet, Ziehen verschiebt" : rackCheck.on ? " — Klick zeigt die Anschlüsse" : meState.canWrite ? " — Klick bearbeitet" : "";
  // Geräte auf einem Fachboden teilen sich ein Schild: das Wort steht bei jedem, für die Angaben darunter ist kein Platz.
  const plan = wide && d.planned && d.shelf_id ? `<span class="rack-tag-plan"${d.plan_note ? ` title="${escapeHtml(d.plan_note)}"` : ""}>geplant</span>` : "";
  return `<div class="rack-tag-row${sub ? " is-sub" : ""}${over ? " is-over" : ""}" data-device-id="${d.id}">
      <span class="device-name ${cls}"${drag ? ` draggable="true"` : ""} title="${escapeHtml(`${d.name}${hint}`)}">${escapeHtml(window.dokuRackStage.shortName(d.name))}</span>${plan}${rest ? `<span class="rack-tag-rest">+${rest}</span>` : ""}
      <button type="button" class="device-more-btn no-print" data-device-id="${d.id}" aria-label="${escapeHtml(`Weitere Aktionen für ${d.name}`)}" title="Weitere Aktionen">${stackIcon("more", 14)}</button>
    </div>`;
}

// Namensspalte: ein Schild je Gerät auf seiner Höhe. Ein Fachboden nennt zuerst, was darauf steht. Geräte der anderen
// Seite bekommen ein Schild, wo kein Gerät der gezeigten Seite davor sitzt.
function rackTagsHtml(m, { u, tagW }) {
  const SH = window.dokuRackShelf;
  const S = window.dokuRackStage;
  const covered = S.usedSet(m.shown);
  const byShelf = SH.devicesByShelf([...m.desks, ...m.ghostDesks]);
  const tag = (d, at, span, ghost) => {
    const onShelf = (SH.isShelf(d) && byShelf.get(d.id)) || [];
    const px = span * u;
    // Langer Name in einer HE: zwei Zeilen Name statt Name und Angaben (13 px halbfett ≈ 6,8 px je Zeichen).
    const long = !onShelf.length && S.shortName(d.name).length * 6.8 > tagW - 34;
    const facts = onShelf.length ? ghost : !(long && px < 48);
    // Reicht die HE dafür nicht (unter 33 px), wird die Schrift kleiner — „Switch…“ allein sagt nicht, welcher.
    const small = long && u >= 28 && px < 33;
    // Zwei Schränke nebeneinander: bei 28 bis 31 px rücken Name und Angaben zusammen, sonst ist die zweite Zeile angeschnitten.
    const low = u >= 28 && px < 32;
    let lines;
    // Fachboden: seine eigene Zeile bleibt einzeilig, den Rest teilen sich die Geräte darauf.
    const row = u < 28 ? 12 : 15;
    const rows = [...onShelf.map((x) => ({ d: x })), { d, sub: onShelf.length > 0 }];
    // Mehr Zeilen, als hineinpassen: die übrigen zeigt das Schild beim Zeigen oder mit dem Fokus, solange steht da, wie viele es sind. Von
    // einem Boden der anderen Seite genügt dann sein Name.
    const fits = Math.max(1, Math.floor((px - (ghost && u >= 28 ? 14 : 0)) / row));
    const short = onShelf.length > 0 && rows.length > fits;
    if (short) rows.forEach((r, i) => (r.over = ghost ? !r.sub : i >= fits));
    const rest = short && !ghost ? rows.length - fits : 0;
    if (onShelf.length) lines = short ? 1 : Math.min(2, Math.max(1, Math.floor((px - row - 1) / (row * onShelf.length))));
    else if (small) lines = 2;
    else if (u < 28) lines = Math.floor(px / 11);
    else lines = Math.max(1, Math.floor((px - (facts ? 14 : 0)) / 16));
    // Steht ein Wort unter dem Namen (Prüfung vor Ort, „Was hängt daran?“), gibt der Name ihm eine Zeile ab.
    const beside = Math.min(3, Math.max(1, Math.floor((px - 15) / 16)));
    return `<div class="rack-tag${ghost ? " is-ghost" : ""}${low ? " is-low" : ""}${small ? " is-small" : ""}" style="--at:${at};--span:${span};--lines:${Math.min(3, lines)};--lines-word:${beside};--type-color:var(--type-${d.type})">
      ${rows.map((r) => rackTagRowHtml(r.d, { sub: r.sub, over: r.over, wide: tagW >= 150, rest: rest && r === rows[fits - 1] ? rest : 0 })).join("")}
      <div class="rack-tag-facts${facts ? "" : " is-extra"}">${rackTagFactsHtml(m, d, { ghost, onShelf: short ? onShelf.length : 0 })}</div>
    </div>`;
  };
  const own = m.shown.map((d) => {
    const r = rackDeviceRows(m, d);
    return { u: d.position_u, html: tag(d, r.at, r.span, false) };
  });
  const others = m.ghosts.flatMap((d) => {
    const free = Array.from({ length: d.height_u }, (_, i) => d.position_u + i).filter((x) => !covered.has(x));
    if (!free.length) return [];
    let end = 0;
    while (free[end + 1] === free[end] + 1) end++;
    return [{ u: free[0], html: tag(d, m.map.at(free[0]), end + 1, true) }];
  });
  return [...own, ...others].sort((a, b) => a.u - b.u).map((x) => x.html).join("");
}

function rackRulerHtml(m, u) {
  // Ganz klein (Einpassen) steht nur jede zweite Zahl da, sonst laufen sie ineinander.
  const step = u < 14 ? 2 : 1;
  return Array.from({ length: m.rack.height_u }, (_, i) => i + 1)
    .filter((n) => !m.map.folded(n) && (n % step === 0 || n === 1))
    .map((n) => `<span class="tick" style="--at:${m.map.at(n)}">${n}</span>`)
    .join("");
}

// Freie Höheneinheiten: mit Schreibrecht Knöpfe zum Einbauen (racks-view-ui.js), sonst nur die Linie. Im Patch-Modus zählen
// sie nicht — lange freie Abschnitte sind ein Streifen.
function rackFreeRowsHtml(m) {
  if (meState.canWrite && !patchUi.on && !rackCheck.on) return rackSlotsHtml(m.rack, m.devices, m.side);
  const free = window.dokuRackModel.freeUnits(m.devices, m.rack.height_u, m.side)
    .filter((n) => !m.map.folded(n))
    .map((n) => `<div class="rack-free" style="--at:${m.map.at(n)}"></div>`);
  const strips = m.map.strips.map((s) => `<div class="rack-strip" style="--at:${s.at};--span:${s.rows}"><span>HE ${s.from}–${s.to} frei</span></div>`);
  return [...free, ...strips].join("");
}

// Schienen hinter den Geräten, je zusammenhängendem Abschnitt der Höheneinheiten ein Stück.
function rackRailsHtml(m) {
  const cuts = [...m.map.strips.map((s) => ({ from: s.at, to: s.at + s.rows })), { from: m.map.rows, to: m.map.rows }];
  let at = 0;
  return cuts.map((c) => {
    const html = c.from > at ? `<div class="rack-rails" style="--at:${at};--span:${c.from - at}"></div>` : "";
    at = c.to;
    return html;
  }).join("");
}

function rackUnitHtml(m, geo) {
  const { u, faceW, tagW, lane } = geo;
  return `<section class="rack-unit" data-rack-id="${m.rack.id}" aria-label="${escapeHtml(`Schrank ${m.rack.name}`)}">
    ${m.headHtml || ""}
    <div class="rack-elevation${u < 28 ? " is-tight" : ""}${u < 16 ? " is-mini" : ""}" style="--u:${u}px;--tag-w:${tagW}px;--lane:${lane}px;--rack-h:${Math.round(m.map.rows * u)}px;--face-w:${faceW}px">
      <div class="rack-tags">${rackTagsHtml(m, geo)}</div>
      <div class="rack-ruler" aria-hidden="true">${rackRulerHtml(m, u)}</div>
      <div class="rack-body" data-rack-body="${m.rack.id}">
        ${rackRailsHtml(m)}
        ${rackFreeRowsHtml(m)}
        ${m.ghosts.map((d) => rackDeviceHtml(m, d, geo, { ghost: true })).join("")}
        ${m.ghostDesks.map((d) => rackDeskHtml(m, d, geo, { ghost: true })).join("")}
        ${m.shown.map((d) => rackDeviceHtml(m, d, geo)).join("")}
        ${m.desks.map((d) => rackDeskHtml(m, d, geo)).join("")}
      </div>
    </div>
  </section>`;
}

// --- Fläche ------------------------------------------------------------------------------------------------------------

function rackStageMount(host, ws) {
  const S = window.dokuRackStage;
  host.innerHTML = `<div class="rack-stage-inner"></div>`;
  const inner = host.firstElementChild;
  const many = ws.units.length > 1;
  const byPort = new Map();
  for (const c of ws.connections) {
    byPort.set(c.port_a_id, c);
    byPort.set(c.port_b_id, c);
  }
  // u, lane, choice und units setzt draw().
  const stage = { host, inner, ws, many, byPort, draw, unitOf: (deviceId) => stage.units.find((m) => m.devices.some((d) => d.id === deviceId)) || null };

  // Maße: Platz je Schrank abzüglich Namensspalte, HE-Zahlen und Kabelwegen; auf dem Handy stehen Schränke untereinander.
  function measure() {
    const units = ws.units.map((unit) => rackUnitModel(unit, patchUi.on));
    const n = patchMobileNarrow() ? 1 : units.length;
    const width = Math.max(260, host.clientWidth - 2);
    const sp = S.spacing(width / n);
    const cell = (width - (n - 1) * sp.gap) / n;
    const lane = rackShownPurposes.size ? RACK_LANE_ALL : sp.lane;
    const tagW = S.tagWidth(cell, sp.ruler + 2 * (lane + sp.pad) + 2);
    const choice = rackZoomChoice(many);
    // Platz nach unten: beim Einpassen unter der klebenden Leiste (die Seite rollt dorthin), sonst ab der Stelle, an der die
    // Fläche beim Öffnen steht — was hineinpasst, ist dann ohne Rollen ganz zu sehen.
    const top = choice === "fit" ? rackStickyTop() : host.getBoundingClientRect().top + window.scrollY;
    const u = S.unitPx(choice, {
      rows: Math.max(...units.map((m) => m.map.rows)),
      availW: cell - 2 * sp.pad - 2 - tagW - sp.ruler - 2 * lane,
      availH: window.innerHeight - top - 2 * sp.pad - (many ? 60 : 16),
      patching: patchUi.on,
    });
    // Herstellerplatten mit Gitter, LEDs und Aufdruck nur, wo man sie sieht, und bis 40 Geräte — die Fläche bleibt flüssig.
    const simple = u < 22 || ws.devices.length > 40;
    return { units, geo: { u, faceW: S.faceWidth(u), tagW, lane, simple, connections: byPort }, sp, choice };
  }

  function draw() {
    const { units, geo, sp, choice } = measure();
    Object.assign(stage, { u: geo.u, lane: geo.lane, choice, units });
    for (const k of ["pad", "gap", "ruler"]) inner.style.setProperty(`--rack-${k}`, `${sp[k]}px`);
    // Am Handy rollt jeder Schrank für sich seitlich; er bleibt dabei, wo er war.
    const left = [...inner.children].map((el) => el.scrollLeft);
    inner.innerHTML = units.map((m) => rackUnitHtml(m, geo)).join("");
    [...inner.children].forEach((el, i) => {
      if (left[i]) el.scrollLeft = left[i];
    });
    // Köpfe nebeneinander: passt einer nicht in eine Zeile, bekommen alle zwei — die Schränke bleiben oben bündig.
    inner.classList.remove("has-tall-heads");
    inner.classList.toggle("has-tall-heads", [...inner.querySelectorAll(".rack-unit-head h2")].some((el) => el.scrollWidth > el.clientWidth + 1));
    patchDecorate(inner);
    rackStageWires(stage);
    patchHighlightPath(inner);
    rackStageWords(inner);
    rackStageZoomSync(stage);
    // „Ansicht drucken“: 42 HE bzw. zwei Schränke passen auf ein A4-Blatt hochkant.
    host.style.setProperty("--rack-print", S.printZoom({ units: units.length, unitW: geo.tagW + sp.ruler + geo.faceW + 2 * sp.pad, gap: sp.gap, height: inner.offsetHeight }));
    // Waagerecht rollen nur, wenn es nötig ist: ein Rollbereich schnitte sonst das aufgeklappte Schild am unteren Rand ab.
    host.classList.toggle("is-wide", inner.scrollWidth > host.clientWidth + 1);
  }

  rackStageWire(stage);
  rackStage = stage;
  draw();
  // Kommt die Schrift erst danach, stimmen die ausgemessenen Umbrüche nicht mehr (Köpfe, gekürzte Namen, Leiste).
  if (document.fonts && document.fonts.status !== "loaded") document.fonts.ready.then(() => host.isConnected && draw());
  return stage;
}

// Zustand der Anschlüsse nachziehen (Startpunkt, Patch-Zustände, gezeigter Weg, Kabel), ohne die Fläche neu zu bauen.
function rackStageState(stage) {
  const { inner } = stage;
  const mark = (el, on) => {
    el.classList.toggle("pending", on);
    el.setAttribute("aria-label", `${el.dataset.name} — ${on ? RACK_START_WORD : el.dataset.free || "frei"}`);
  };
  inner.querySelectorAll(".port.pending").forEach((el) => mark(el, false));
  const start = !patchUi.on && pendingPortId !== null ? inner.querySelector(`.port[data-port-id="${pendingPortId}"]`) : null;
  if (start) mark(start, true);
  patchDecorate(inner);
  rackStageWires(stage);
  patchHighlightPath(inner);
  rackStageWords(inner);
}

// Größe des Fensters (und Ein-/Ausblenden der Kabelübersicht): nur die Fläche neu zeichnen, nicht die Seite.
let rackStageTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(rackStageTimer);
  rackStageTimer = setTimeout(() => {
    rackBarsSync(); // auch im Raum, der keine Fläche dieser Art hat
    if (!rackStage || !rackStage.host.isConnected) return;
    // Tablet gedreht: die Kabelübersicht klappt ein oder aus.
    if (rackSideTight(rackStage.many) !== rackSide.tight) rackPatchCtx.render();
    else rackStage.draw();
  }, 120);
});

// Kabelübersicht neben der Fläche: klebt unter der Leiste (--rack-bars-h) und reicht von da, wo sie gerade steht, bis zum
// unteren Fensterrand (--rack-side-h) — auch solange der Seitenkopf noch darüber zu sehen ist.
function rackBarsSync() {
  const bars = view.querySelector(".rack-bars");
  if (!bars) return;
  view.style.setProperty("--rack-bars-h", `${bars.offsetHeight}px`);
  rackSideFit();
}
// Beim Aufbau einer Ansicht: messen und dranbleiben — die Leiste wird höher, wenn die Schrift nachlädt, sie umbricht oder die
// Zeile „Weg“ dazukommt.
let rackBarsObserver = null;
function rackBarsWatch() {
  rackBarsSync();
  const bars = view.querySelector(".rack-bars");
  if (!bars || !window.ResizeObserver) return;
  rackBarsObserver ??= new ResizeObserver(rackBarsSync);
  rackBarsObserver.disconnect();
  rackBarsObserver.observe(bars);
}
// Läuft bei jedem Rollen, deshalb nur am Streifen selbst: am `view` gesetzt, rechnete der Browser die ganze Zeichnung neu.
function rackSideFit() {
  const side = view.querySelector("#rack-side");
  if (side) side.style.setProperty("--rack-side-h", `${Math.max(280, Math.round(window.innerHeight - side.getBoundingClientRect().top - 16))}px`);
}
window.addEventListener("scroll", rackSideFit, { passive: true });

// --- Kabel -------------------------------------------------------------------------------------------------------------

// Kabel einzeichnen: gewähltes Kabel, gezeigter Weg, eingeschaltete Zwecke. Innerhalb eines Schranks in den Kabelwegen links und
// rechts (racks-cables.js), nach außen als Stummel mit Zielangabe (nur ein Schrank); diese Linien liegen im Schrank selbst und
// gehen mit, wenn er rollt oder gedruckt wird. Kabel zwischen zwei Schränken sind Bögen auf der Fläche.
function rackStageWires(stage) {
  const { inner, ws } = stage;
  stage.arcs = false;
  inner.querySelectorAll(".rack-wires").forEach((el) => el.remove());
  inner.querySelectorAll(".port.is-linked").forEach((el) => el.classList.remove("is-linked"));
  const M = window.dokuRackModel;
  const C = window.dokuRackCables;
  const path = new Set(patchPathFor(patchUi.pathPortId)?.path.connIds);
  const picked = (id) => id === rackSelectedCableId || path.has(id);
  const wanted = ws.connections.filter((c) => picked(c.id) || rackCableShown(c));
  const sel = ws.connections.find((c) => c.id === rackSelectedCableId);
  if (sel) rackCableEnds(inner, sel).forEach((el) => el.classList.add("is-linked"));
  if (!wanted.length) return;

  const origin = inner.getBoundingClientRect();
  const portsWanted = new Set(wanted.flatMap((c) => [c.port_a_id, c.port_b_id]));
  const at = new Map();
  inner.querySelectorAll(".port[data-port-id]").forEach((el) => {
    const id = Number(el.dataset.portId);
    if (!portsWanted.has(id)) return;
    const body = el.closest(".rack-body");
    const dev = el.closest(".device");
    const r = el.getBoundingClientRect();
    const dr = dev.getBoundingClientRect();
    const br = body.getBoundingClientRect();
    at.set(id, {
      rackId: Number(body.dataset.rackBody), deviceId: Number(dev.dataset.deviceId), body, br,
      // Lage im Schrank (für die Kabelwege); das Kabel endet an der Unterkante des Anschlusses, die Nummer bleibt lesbar …
      x: r.left + r.width / 2 - br.left, y: r.bottom - br.top - 1,
      yRoute: dr.bottom - br.top - 2, top: dr.top - br.top, bottom: dr.bottom - br.top,
      // … und auf der Fläche (für Bögen zwischen Schränken).
      gx: r.left + r.width / 2 - origin.left, gy: r.bottom - origin.top - 1,
    });
  });

  const byRack = new Map();
  const cross = [];
  for (const c of wanted) {
    const a = at.get(c.port_a_id);
    const b = at.get(c.port_b_id);
    if (!a && !b) continue;
    if (a && b && a.rackId !== b.rackId) {
      cross.push(c);
      continue;
    }
    if (!(a && b) && stage.many) continue; // nach außen: steht in der Kabelübersicht, neben zwei Schränken ist kein Platz dafür
    const local = a || b;
    if (!byRack.has(local.rackId)) byRack.set(local.rackId, { body: local.body, br: local.br, cables: [] });
    const { cables } = byRack.get(local.rackId);
    const purpose = M.effectivePurpose(c);
    if (a && b) cables.push({ id: c.id, purpose, a, b });
    else {
      const [localId, otherId] = a ? [c.port_a_id, c.port_b_id] : [c.port_b_id, c.port_a_id];
      cables.push({ id: c.id, purpose, a: local, b: null, target: { text: `→ ${rackStubText(stage, localId, otherId)}`, group: local.deviceId, top: local.top, bottom: local.bottom } });
    }
  }

  const lineHtml = (k) => {
    const conn = ws.connections.find((c) => c.id === k.id);
    const purpose = M.effectivePurpose(conn);
    const dash = M.PURPOSE_DASH[purpose];
    return `<g class="rack-cable ${C.purposeClass(purpose)}${k.id === rackSelectedCableId ? " is-selected" : ""}${path.has(k.id) ? " is-path" : ""}${conn.planned ? " is-planned" : ""}" data-conn-id="${k.id}"><title>${escapeHtml(`${conn.planned ? "Geplant, " : ""}${M.PURPOSE_LABELS[purpose]}: ${patchPortText(conn.port_a_id)} ↔ ${patchPortText(conn.port_b_id)}`)}</title>
      <path class="rack-cable-line" d="${k.d}"${dash ? ` stroke-dasharray="${dash}"` : ""}/><path class="rack-cable-hit" d="${k.hit || k.d}"/>
      ${k.ends.map((e) => `<circle class="rack-cable-end" cx="${e.x}" cy="${e.y}" r="2.5"/>`).join("")}
      ${k.mark ? `<text class="rack-cable-mark" x="${k.mark.x}" y="${k.mark.y}">${M.PURPOSE_MARKS[purpose]}</text>` : ""}
      ${k.label ? `<text class="rack-cable-label" x="${k.label.x}" y="${k.label.y}">${escapeHtml(k.label.text)}</text>` : ""}</g>`;
  };
  const svg = (lines, w, h) => `<svg class="rack-wires${patchUi.on ? " is-quiet" : ""}" width="${Math.round(w)}" height="${Math.round(h)}" aria-hidden="true" focusable="false">${lines.map(lineHtml).join("")}</svg>`;
  const { lane } = stage;
  for (const { body, br, cables } of byRack.values()) {
    // Bis zum Rand der Fläche, sonst läge die Schrift über der Kabelübersicht. Am Handy rollt die Fläche, dort darf sie hinausragen.
    const labelRoom = Math.max(origin.right - br.right, patchMobileNarrow() ? lane + 100 : 0);
    const lay = C.layoutCables(cables, { bodyWidth: body.clientWidth, pad: 5, laneMax: lane, labelRoom, lineH: 13, keep: picked });
    body.insertAdjacentHTML("beforeend", svg(lay.cables, br.width, br.height));
  }
  if (cross.length) {
    stage.arcs = true;
    const ends = new Map([...at].map(([id, e]) => [id, { x: e.gx, y: e.gy }]));
    const block = new Map([...at].map(([id, e]) => [id, e.rackId]));
    const direction = patchMobileNarrow() ? "column" : "row";
    const arcs = window.dokuRackCanvas.crossCables(cross, ends, block, { direction }).cables;
    inner.insertAdjacentHTML("beforeend", svg(arcs, origin.width, origin.height));
  }
}

// Ziel eines Kabels, dessen anderes Ende auf dieser Ansicht nicht zu sehen ist: andere Seite desselben Schranks oder anderer Schrank.
function rackStubText(stage, localId, otherId) {
  const { shortName } = window.dokuRackStage;
  const here = findPort(stage.ws.devices, otherId);
  if (here) return `${stage.unitOf(here.device.id).side === "front" ? "hinten" : "vorn"}: ${shortName(here.device.name)}, ${window.dokuRackModel.portDisplay(here.port, here.device)}`;
  const peer = rackPeerFor(localId);
  if (peer?.outside) return rackPeerText(localId);
  return peer ? `${peer.rack}: ${shortName(peer.device)}, ${peer.portText || `Port ${peer.port}`}` : "anderer Schrank";
}

// --- Auswahl und Hinweis -----------------------------------------------------------------------------------------------

// Ein Kabel wählen (Kabelübersicht, Linie, Anschluss) oder die Auswahl aufheben: die Ansicht hebt beide Enden hervor und
// zeichnet dieses Kabel ein (ws.onSelect), die Zeile der Kabelübersicht klappt auf (racks-side-ui.js) – außer das Fenster am
// Anschluss zeigt schon alles (atPort).
function rackSelectCable(connId, { scroll = false, atPort = false } = {}) {
  if (rackCheck.on) return; // bei der Prüfung vor Ort steht rechts die Prüfliste, nicht die Kabelübersicht
  rackSelectedCableId = connId;
  rackSelectedAtPort = atPort;
  if (!view.querySelector("#rack-side")) return;
  rackSide.ws.onSelect(connId, { scroll });
  rackSideSyncSelection();
}

// Beide Enden ins Bild holen: nur rollen, wenn eines verdeckt ist. Am Handy steht die Kabelübersicht unter dem Schrank; dort
// bliebe von der aufgeklappten Zeile nichts zu sehen, also rollt nichts.
function rackStageReveal(stage, connId) {
  if (patchMobileNarrow()) return;
  const c = stage.ws.connections.find((x) => x.id === connId);
  if (!c) return;
  const boxes = rackCableEnds(stage.inner, c).map((el) => el.getBoundingClientRect());
  if (!boxes.length) return;
  const top = rackStickyTop() + 12;
  const lo = Math.min(...boxes.map((r) => r.top));
  const hi = Math.max(...boxes.map((r) => r.bottom));
  if (lo < top) window.scrollBy(0, lo - top - 24);
  else if (hi > window.innerHeight - 12) window.scrollBy(0, Math.min(hi - window.innerHeight + 36, lo - top - 12));
  // Mehr Schränke, als in die Breite passen: seitlich zum Kabel.
  const box = stage.host.getBoundingClientRect();
  const l = Math.min(...boxes.map((r) => r.left)) - box.left - 24;
  const r = Math.max(...boxes.map((r) => r.right)) - box.right + 24;
  if (l < 0) stage.host.scrollLeft += l;
  else if (r > 0) stage.host.scrollLeft += Math.min(r, l);
}

// Inhalt des Hinweises: Gerät und Anschluss, Zustand als Wort, Gegenstelle, Angaben zum Kabel, was hinten aufliegt.
function rackPortTipHtml(portId) {
  const g = patchUi.graph;
  const hit = g && g.ports.get(portId);
  if (!hit) return "";
  const M = window.dokuRackModel;
  const P = window.dokuRackPatch;
  const c = g.connByPort.get(portId);
  const mark = P.markOf(hit.port);
  const name = M.portDisplay(hit.port, hit.device);
  const lines = [`<div class="rack-tip-head"><strong>${escapeHtml(hit.device.name)}</strong> <span>${escapeHtml(name)}</span><span class="rack-tip-state">${c ? (P.isPlanned(c) ? "geplant" : "belegt") : mark || "frei"}</span></div>`];
  if (hit.port.label && hit.port.label !== name) lines.push(`<div class="muted">${escapeHtml(hit.port.label)}</div>`);
  if (P.isPlanned(hit.device)) lines.push(`<div class="muted">Gerät ist nur geplant${hit.device.plan_note ? ` (${escapeHtml(hit.device.plan_note)})` : ""}</div>`);
  // Der Zustand steht schon rechts oben; hier der Grund, an einem belegten Anschluss die ganze Markierung.
  const why = c ? P.markText(hit.port) : mark && hit.port.mark_note;
  if (why) lines.push(`<div class="rack-tip-note">${escapeHtml(why)}</div>`);
  if (c) {
    const otherId = c.port_a_id === portId ? c.port_b_id : c.port_a_id;
    const other = g.ports.get(otherId);
    const rack = other && other.device.rack_id !== hit.device.rack_id ? g.racks.get(other.device.rack_id) : null;
    if (other?.device.outside) lines.push(`<div class="rack-tip-to">→ <strong>${escapeHtml(other.device.name)}</strong> <span class="muted">${escapeHtml([other.port.room, "nicht im Schrank"].filter(Boolean).join(" · "))}</span></div>`);
    else if (other) lines.push(`<div class="rack-tip-to">→ <strong>${escapeHtml(other.device.name)}</strong> ${escapeHtml(M.portDisplay(other.port, other.device))}${rack ? ` <span class="muted">in ${escapeHtml(rack.name)}</span>` : ""}</div>`);
    lines.push(`<div class="muted">${escapeHtml(rackCableText(c, { purposeAlways: true }))}</div>`);
    // Führt der Weg weiter (Dose, Strecke, zweites Kabel), steht er ganz da.
    const { path, text } = patchPathFor(portId);
    if (path.connIds.length > 1 || path.outletPortIds.length) lines.push(`<div class="rack-tip-way">${escapeHtml(text)}</div>`);
  } else {
    const rear = patchRearOf(portId);
    if (rear) lines.push(`<div class="muted">hinten: ${escapeHtml(rear.text)}</div>`);
    if (meState.canWrite && !patchUi.on && !rackCheck.on && !mark) lines.push(`<div class="muted">${pendingPortId === null ? "Klick beginnt ein Kabel" : pendingPortId === portId ? "Startpunkt – noch ein Klick hebt ihn auf" : "Klick verbindet mit dem Startpunkt"}</div>`);
  }
  // Was der Switch selbst sagt (racks-portstatus-ui.js); ein aktiver Anschluss ohne eingetragenes Kabel fällt auf.
  const live = rackPortStatusWord(portId);
  const early = P.isPlanned(c) && live === "am Switch aktiv";
  if (live) lines.push(rackPortInUse(portId) ? `<div class="rack-tip-note">! ${live}, aber kein Kabel eingetragen</div>` : early ? `<div class="rack-tip-note">! ${live} – das geplante Kabel steckt wohl schon</div>` : `<div class="muted">${live}</div>`);
  if (patchUi.on && (patchUi.pending || patchUi.moving)) {
    const st = patchPortState(portId);
    if (st.state === "unpassend" || st.state === "hinweis") lines.push(`<div class="rack-tip-note">${st.state === "hinweis" ? "! " : "✕ "}${escapeHtml(st.word.replace(/^passt (nicht|mit Hinweis): /, ""))}</div>`);
  }
  return lines.join("");
}

let rackTipEl = null;
function rackTipShow(portEl, otherEl) {
  const html = rackPortTipHtml(Number(portEl.dataset.portId));
  if (!html) return rackTipHide();
  if (!rackTipEl) {
    rackTipEl = document.createElement("div");
    rackTipEl.className = "rack-tip";
    // Der Text steht schon im aria-label des Anschlusses; der Hinweis ist nur fürs Auge.
    rackTipEl.setAttribute("aria-hidden", "true");
    document.body.appendChild(rackTipEl);
  }
  rackTipEl.innerHTML = html;
  rackTipEl.hidden = false;
  rackPlaceBeside(rackTipEl, portEl, otherEl);
}
// Hinweis und Fenster an einem Anschluss: unter, über, rechts oder links davon — die erste Lage, die im Fenster liegt und
// das andere Ende des Kabels (`otherEl`) nicht verdeckt.
function rackPlaceBeside(el, anchorEl, otherEl) {
  const a = anchorEl.getBoundingClientRect();
  const o = otherEl?.getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const x = (left) => Math.max(8, Math.min(left, window.innerWidth - w - 8));
  const mid = a.left + a.width / 2 - w / 2;
  const below = a.bottom + 9;
  const above = a.top - h - 9;
  const places = [[x(mid), below], [x(a.left - 12), below], [x(a.right + 12 - w), below], [x(mid), above], [a.right + 12, a.top - 4], [a.left - w - 12, a.top - 4]];
  const inside = ([left, top]) => left >= 8 && left + w <= window.innerWidth - 8 && top >= 8 && top + h <= window.innerHeight - 8;
  const clear = ([left, top]) => !o || left > o.right + 5 || left + w < o.left - 5 || top > o.bottom + 5 || top + h < o.top - 5;
  const at = places.find((p) => inside(p) && clear(p)) || places.find(inside) || [x(mid), 8];
  el.style.left = `${Math.round(at[0])}px`;
  el.style.top = `${Math.round(at[1])}px`;
}
function rackTipHide() {
  if (rackTipEl) rackTipEl.hidden = true;
}
window.addEventListener("scroll", rackTipHide, { passive: true, capture: true });
window.addEventListener("hashchange", rackTipHide);

// --- Bedienung ---------------------------------------------------------------------------------------------------------

function rackStageWire(stage) {
  const { inner, ws, byPort } = stage;
  const ctx = ws.ctx;
  const deviceOf = (id) => ws.devices.find((d) => d.id === id) || null;

  // Zeigen (Maus) und Fokus (Tastatur): Hinweis, beide Enden hervorgehoben, Zeile der Kabelübersicht markiert.
  let linked = [];
  const unlink = () => {
    linked.forEach((el) => el.classList.remove("is-hover"));
    linked = [];
    rackTipHide();
    rackSideHover(null);
  };
  const link = (portEl) => {
    unlink();
    const c = byPort.get(Number(portEl.dataset.portId));
    linked = c ? rackCableEnds(inner, c) : [portEl];
    linked.forEach((el) => el.classList.add("is-hover"));
    rackTipShow(portEl, linked.find((el) => el !== portEl));
    rackSideHover(c ? c.id : null);
  };
  inner.addEventListener("pointerover", (ev) => {
    if (ev.pointerType === "touch") return;
    const port = ev.target.closest(".port");
    if (port) link(port);
  });
  inner.addEventListener("pointerout", (ev) => {
    if (ev.target.closest(".port") && !ev.relatedTarget?.closest?.(".port")) unlink();
  });
  inner.addEventListener("focusin", (ev) => {
    const port = ev.target.closest(".port");
    if (port && port.matches(":focus-visible")) link(port);
  });
  inner.addEventListener("focusout", (ev) => {
    if (ev.target.closest(".port")) unlink();
  });

  const menu = (anchor, deviceId) => {
    const device = deviceOf(deviceId);
    const m = stage.unitOf(deviceId);
    if (device && m) openRackMenu(anchor, rackDeviceMenuItems(m, device, ws));
  };
  inner.addEventListener("click", (ev) => {
    const more = ev.target.closest(".device-more-btn");
    if (more) return menu(more, Number(more.dataset.deviceId));
    const name = ev.target.closest(".device-name");
    if (name) {
      const device = deviceOf(Number(name.closest("[data-device-id]").dataset.deviceId));
      if (device && rackCheck.on) return rackCheckShow(device.id, ws);
      if (device && meState.canWrite) openEditDeviceDialog(device, stage.unitOf(device.id).rack);
      return;
    }
    const wire = ev.target.closest(".rack-cable");
    if (wire) {
      const id = Number(wire.dataset.connId);
      return rackSelectCable(id === rackSelectedCableId ? null : id);
    }
    const port = ev.target.closest(".port") || rackNearestPort(ev);
    if (!port) return;
    rackTipHide();
    // Finger und Anschlüsse unter 28 px: erst das Gerät groß als Liste zeigen, dort trifft man sicher.
    if (patchUi.on && ev.pointerType === "touch" && port.offsetWidth < 28 && meState.canWrite) return patchPickPort(Number(port.closest(".device").dataset.deviceId), ctx);
    ctx.clickPort(Number(port.dataset.portId));
  });
  // Rechtsklick auf Schild oder Blende: dasselbe Menü wie „⋯“ (Playbook 7a). Auf einem Anschluss: was dort geht.
  inner.addEventListener("contextmenu", (ev) => {
    const port = meState.canWrite && !rackCheck.on && ev.target.closest(".port");
    if (port) {
      const items = rackPortMenuItems(Number(port.dataset.portId), ws);
      if (!items.length) return;
      ev.preventDefault();
      rackTipHide();
      openRackMenu(port, items);
      return;
    }
    const el = ev.target.closest(".rack-tag-row, .device:not(.is-ghost)");
    if (!el || ev.target.closest("a")) return;
    ev.preventDefault();
    const id = Number(el.dataset.deviceId);
    menu(inner.querySelector(`.device-more-btn[data-device-id="${id}"]`) || el, id);
  });
  // Rollt am Handy ein Schrank seitlich, wandern die Enden der Bögen zu den anderen Schränken mit („scroll“ steigt nicht auf).
  let frame = 0;
  inner.addEventListener("scroll", () => {
    if (!stage.arcs || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      rackStageWires(stage);
    });
  }, { passive: true, capture: true });
  rackStageSlots(stage);
  rackStageDrag(stage);
}

// Patch-Modus: ein Klick knapp neben einen Anschluss trifft den nächstgelegenen (bis 10 px, mit dem Finger bis 16 px).
function rackNearestPort(ev) {
  if (!patchUi.on) return null;
  const body = ev.target.closest(".rack-body");
  if (!body) return null;
  const reach = window.dokuRackCanvas.HIT_PX[ev.pointerType === "touch" ? "coarse" : "fine"];
  const rects = [...body.querySelectorAll(".port")]
    .map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, el };
    })
    .filter((r) => r.left - reach <= ev.clientX && r.right + reach >= ev.clientX && r.top - reach <= ev.clientY && r.bottom + reach >= ev.clientY)
    // Was ein anderes Gerät verdeckt (Rückansicht), zählt nicht — sonst steckte das Kabel an etwas, das man nicht sieht.
    .filter((r) => r.el.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)));
  const hit = window.dokuRackCanvas.nearestPort(rects, { x: ev.clientX, y: ev.clientY }, reach);
  return hit ? hit.el : null;
}

// Freie HE: Klick, Enter und Pfeiltasten (genau ein Tab-Stopp je Schrank).
function rackStageSlots(stage) {
  const { inner } = stage;
  inner.addEventListener("click", (ev) => {
    const slot = ev.target.closest(".rack-slot");
    if (!slot) return;
    const m = stage.units.find((x) => x.rack.id === Number(slot.closest(".rack-body").dataset.rackBody));
    openRackQuickAdd(m.rack, m.devices, {
      positionU: Number(slot.dataset.u),
      side: m.side,
      // Nach dem Einbau neu zeichnen und den Fokus auf die nächste freie HE darunter legen (der alte Knopf ist weg,
      // sonst landet der Fokus auf dem body und die Tastaturbedienung beginnt wieder ganz oben). Die Seite bleibt stehen.
      onDone: async () => {
        await rackReload();
        const slots = [...view.querySelectorAll(`.rack-body[data-rack-body="${m.rack.id}"] .rack-slot`)];
        const next = slots.find((el) => Number(el.dataset.u) > Number(slot.dataset.u)) || slots[slots.length - 1];
        if (!next) return;
        slots.forEach((el) => (el.tabIndex = el === next ? 0 : -1));
        next.focus({ preventScroll: true });
      },
    });
  });
  inner.addEventListener("keydown", (ev) => {
    const slot = ev.target.closest(".rack-slot");
    if (slot) rackSlotKey(ev, slot);
  });
}

// Gerät am Namen greifen und auf eine andere HE desselben Schranks ziehen (Tischgeräte auf einen Fachboden). Gegriffen
// wird das Schild, nicht die Blende: ein Klick auf einen Anschluss mit kleinem Ruck begänne sonst ein Ziehen.
function rackStageDrag(stage) {
  const { inner, ws } = stage;
  let drag = null;
  inner.addEventListener("dragstart", (ev) => {
    const handle = ev.target.closest(".device-handle");
    if (!handle) return;
    const id = Number(handle.closest("[data-device-id]").dataset.deviceId);
    const el = inner.querySelector(`.device[data-device-id="${id}"]`);
    if (!el) return;
    const r = el.getBoundingClientRect();
    drag = { el, m: stage.unitOf(id), d: ws.devices.find((x) => x.id === id), offsetY: Math.max(0, Math.min(ev.clientY - r.top, r.height)) };
    el.classList.add("dragging");
    rackTipHide();
    ev.dataTransfer.effectAllowed = "move";
    ev.dataTransfer.setData("text/plain", handle.textContent);
    ev.dataTransfer.setDragImage(handle, 10, 10);
  });
  inner.addEventListener("dragend", () => {
    drag?.el.classList.remove("dragging");
    inner.querySelector(".rack-drop")?.remove();
    drag = null;
  });
  // Ziel unter dem Zeiger, nur im eigenen Schrank: die HE, auf der die Oberkante des Geräts läge.
  const target = (ev) => {
    const body = drag && ev.target.closest(".rack-body");
    if (!body || Number(body.dataset.rackBody) !== drag.m.rack.id) return null;
    const { m, d } = drag;
    const u = Math.round((ev.clientY - body.getBoundingClientRect().top - drag.offsetY) / stage.u) + 1;
    return { body, m, d, u: Math.max(1, Math.min(u, m.rack.height_u - d.height_u + 1)) };
  };
  inner.addEventListener("dragover", (ev) => {
    const hit = target(ev);
    if (!hit) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "move";
    const { body, d, u } = hit;
    if (window.dokuRackShelf.isDesk(d)) return;
    let mark = body.querySelector(".rack-drop");
    if (!mark) {
      body.insertAdjacentHTML("beforeend", `<div class="rack-drop" aria-hidden="true"><span></span></div>`);
      mark = body.lastElementChild;
    }
    mark.style.setProperty("--at", u - 1);
    mark.style.setProperty("--span", d.height_u);
    mark.firstElementChild.textContent = d.height_u > 1 ? `HE ${u}–${u + d.height_u - 1}` : `HE ${u}`;
  });
  inner.addEventListener("drop", async (ev) => {
    const hit = target(ev);
    if (!hit) return;
    ev.preventDefault();
    const { body, m, d, u } = hit;
    body.querySelector(".rack-drop")?.remove();
    if (window.dokuRackShelf.isDesk(d)) return rackDeskDrop(ev, m, d, body, stage.u);
    if (u === d.position_u) return;
    try {
      await api(`/api/devices/${d.id}`, { method: "PATCH", body: JSON.stringify({ name: d.name, position_u: u }) });
      await rackReload();
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
}

// --- Größe -------------------------------------------------------------------------------------------------------------

function rackZoomToolsHtml(many) {
  const choice = rackZoomChoice(many);
  const seg = (v, label, title) => `<button type="button" class="seg-btn${choice === v ? " is-active" : ""}" data-rack-zoom="${v}" aria-pressed="${choice === v}" title="${title}">${label}</button>`;
  return `<div class="rack-zoom" role="group" aria-label="Größe des Schranks">
    <div class="segmented">${seg("auto", "Normal", "Lesbare Größe")}${seg("fit", "Einpassen", "Ganzer Schrank im Fenster")}</div>
    <button type="button" class="btn btn-ghost btn-sm btn-icon" data-rack-zoom="-1" aria-label="Kleiner" title="Kleiner">−</button>
    <button type="button" class="btn btn-ghost btn-sm btn-icon" data-rack-zoom="1" aria-label="Größer" title="Größer">+</button>
  </div>`;
}
function rackStageZoomSync(stage) {
  view.querySelectorAll(".rack-zoom .seg-btn").forEach((b) => {
    const on = b.dataset.rackZoom === String(stage.choice);
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-pressed", String(on));
  });
}
function wireRackZoomTools(container, stage) {
  container.querySelectorAll("[data-rack-zoom]").forEach((b) =>
    b.addEventListener("click", () => {
      const v = b.dataset.rackZoom;
      setRackZoomChoice(v === "fit" || v === "auto" ? v : window.dokuRackStage.zoomStep(stage.u, Number(v)), stage.many);
      stage.draw();
      if (v === "fit") {
        const top = stage.host.getBoundingClientRect().top + window.scrollY - rackStickyTop() - 8;
        window.scrollTo({ top: Math.max(0, top) });
      }
    })
  );
}
