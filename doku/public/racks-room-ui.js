// racks-room-ui.js — Räume mit mehreren Schränken (2026-12-20): Raumansicht (#/raum/<id>?seite=vorn|hinten|3d),
// Dialoge zum Anlegen, Umstellen und Zusammenlegen, Raumblatt zum Drucken, Brotkrumen und Nachbarn in der Schrankansicht.
//
// Regeln und Zeichnung ohne DOM in racks-room.js (window.dokuRackRoom) — dieselben prüft der Server vor dem Speichern.
// Die Reihen werden als SVG gezeichnet: alle Schränke einer Reihe im selben Maßstab, HE-bündig am Boden, Geräte mit
// derselben Herstellerzeichnung wie im Schrank (einfache Stufe). Kabel zwischen Schränken laufen über die Trasse oberhalb
// der Reihe; Farbe nach Zweck UND Strichmuster UND Kurzzeichen (nie nur Farbe).

// Lage des gerade geöffneten Schranks im Raum (GET /api/racks/:id → room), gesetzt von renderRackEditor.
let rackRoomContext = null;
let roomViewSide = "front"; // "front" | "rear" | "3d"
let room3dHandle = null;
let room3dModule = null;

// Zeichenmaßstab der Reihen (Pixel je HE). Seit 2026-12-21 zoomt die Fläche (racks-canvas-ui.js) per transform; gezeichnet
// wird einmal in dieser Größe, die Schrift der Geräte (12 px) wird erst ab lesbarer Bildschirmgröße eingeblendet.
const ROOM_UNIT_PX = 16;
const ROOM_FONT_PX = 12;
// Platz über den Schränken (Zeichen-px): Schrankname bis ROOM_NAME_MAX hoch, darüber der Griff (24 Bildschirm-px, beim
// kleinsten Maßstab mit Griff — rund 40 % — also bis 60 Zeichen-px).
const ROOM_NAME_MAX = 26;
const ROOM_GRIP_STAGE_PX = 60;
// Schrankname auf dem Bildschirm zwischen 11 und 16 px (sonst ROOM_FONT_PX mitskaliert), höchstens ROOM_NAME_MAX Zeichen-px.
const ROOM_NAME_SCREEN = { min: 11, max: 16 };
const roomNamePx = (scale) => {
  const s = scale || 1;
  return Math.min(ROOM_NAME_MAX, Math.max(ROOM_NAME_SCREEN.min, Math.min(ROOM_NAME_SCREEN.max, ROOM_FONT_PX * s)) / s);
};

// Namen je Maßstab (Live-Befund f6): Schriftgröße als --rr-name-px an der Fläche, Text passend gekürzt (voller Name im title).
function roomNamesSync(root, scale) {
  const px = Math.round(roomNamePx(scale) * 10) / 10;
  root.style.setProperty("--rr-name-px", String(px));
  // Unterscheidbar kürzen: gleiche Kurzform für verschiedene Namen → das Unterscheidende zeigen (Live-Befund n7).
  const els = [...root.querySelectorAll(".rr-rack-name[data-full]")];
  const texts = window.dokuRackCanvas.distinctNames(
    els.map((t) => t.dataset.full),
    els.map((t) => roomNameMax(Number(t.dataset.w) || 0, px + 1)),
    roomFitNameMax
  );
  els.forEach((t, i) => {
    if (t.textContent !== texts[i]) t.textContent = texts[i];
  });
}

// --- Schrankansicht: Brotkrumen und Nachbarn --------------------------------------------------------------------------

function rackCrumbs(rack, ctx) {
  const crumbs = [["Kunden", "#/kunden"], [rack.customer_name, `#/kunden/${rack.customer_id}`], ["Schränke", `#/kunden/${rack.customer_id}/it-doku?tab=racks`]];
  if (ctx) crumbs.push([ctx.name, `#/raum/${ctx.id}`]);
  crumbs.push(rack.name);
  return crumbs;
}

// Platz im Raum und die Nachbarn in der Reihe, als Angaben der Statuszeile; „beide zeigen“ stellt sie nebeneinander.
function rackNeighboursHtml(rack, ctx) {
  if (!ctx) return "";
  const both = (r, dir) => window.dokuRackCanvas.sideBySideHash(dir === "left" ? [r.id, rack.id] : [rack.id, r.id]);
  const link = (r, dir) =>
    r
      ? `<span>${dir === "left" ? "links" : "rechts"} daneben: <a href="#/schrank/${r.id}" rel="${dir === "left" ? "prev" : "next"}">${escapeHtml(r.name)}</a> <span class="no-print">(<a href="${both(r, dir)}">beide zeigen</a>)</span></span>`
      : "";
  return `<span>${escapeHtml(ctx.rowName)}, Platz ${ctx.pos}</span>${link(ctx.left, "left")}${link(ctx.right, "right")}`;
}

// --- Raumansicht -----------------------------------------------------------------------------------------------------
//
// Der Raum auf einen Blick: Reihen und Schränke auf einer Fläche mit Zoom, rechts die Kabelübersicht (racks-side-ui.js),
// darunter die Schränke als Tabelle. Gearbeitet wird im Schrank: „Nebeneinander“ und „Patchen“ öffnen die Schränke des
// Raums groß in der gewohnten Ansicht (racks-pair-ui.js) — bis 2026-12-23 gab es hier eine zweite, kleinere Patch-Fläche.

async function renderRoomView(roomId, { side, quiet = false } = {}) {
  const turn = routeTurn;
  if (side === "front" || side === "rear" || side === "3d") roomViewSide = side;
  room3dClose();
  if (!quiet) {
    rackSelectedCableId = null;
    view.innerHTML = loadingHtml("Lädt Raum …");
    rackCanvasOpen(`raum:${roomId}`);
  }
  const data = await api(`/api/rack-rooms/${roomId}`);
  if (turn !== routeTurn) return;
  data.connections = window.dokuRackPatch.withOutsideEnds(data.connections);
  await loadRackSurroundings(data.room.customer_id);
  if (turn !== routeTurn) return; // inzwischen ist eine andere Seite offen
  window.opsAssistantContext = { customerId: data.room.customer_id };
  if (quiet) rackKeepPlace(() => drawRoomView(data));
  else drawRoomView(data);
}

// Die Schränke des Raums groß nebeneinander (höchstens MAX_SIDE_BY_SIDE), von links nach rechts wie auf der gezeigten Seite.
function roomWorkHash(data, patch) {
  const rear = roomViewSide === "rear";
  const ids = window.dokuRackRoom.rowsOf(data.room, data.racks).flatMap((row) => (rear ? [...row.racks].reverse() : row.racks).map((r) => r.id));
  return pairHashFor(ids, ids.map(() => (rear ? "rear" : "front")), patch);
}

// Alte Adresse #/raum/<id>?modus=patchen: weiter zu den Schränken im Patch-Modus, ohne Eintrag im Verlauf.
async function openRoomPatch(roomId, side) {
  const turn = routeTurn;
  const data = await api(`/api/rack-rooms/${roomId}`);
  if (turn !== routeTurn) return;
  roomViewSide = side === "rear" ? "rear" : "front";
  location.replace(data.racks.length ? roomWorkHash(data, true) : `#/raum/${roomId}`);
}

function drawRoomView(data) {
  // Jede neue Zeichnung (Kabel-Schalter, Auswahl, Seitenwechsel) gibt die alte 3D-Szene frei: sonst bleiben Renderer,
  // WebGL-Kontext und der stack:theme-Listener liegen und der Browser verliert nach etwa 16 Umschaltungen Kontexte.
  room3dClose();
  const RR = window.dokuRackRoom;
  const { room, racks, connections } = data;
  const rows = RR.rowsOf(room, racks);
  const metrics = RR.metrics(racks, connections);
  const t = metrics.total;
  const between = new Set(RR.betweenRows(racks, connections).map((b) => b.id));
  const in3d = roomViewSide === "3d";
  rackSide.tight = false; // die Fläche des Raums zoomt, sie braucht keinen festen Platz
  const ws = {
    units: rows.flatMap((row) => row.racks).map((r) => ({ rack: { ...r, customer_id: room.customer_id }, devices: r.devices, side: roomViewSide === "rear" ? "rear" : "front" })),
    devices: racks.flatMap((r) => r.devices), connections, customerId: room.customer_id,
    overview: true, // Überblick: Anschlüsse werden hier nicht angeklickt (Kabelübersicht, Zeichenerklärung)
  };
  ws.ctx = {
    rackIds: racks.map((r) => r.id),
    reload: whileHere(() => renderRoomView(room.id, { quiet: true })),
    redraw: whileHere(() => rackKeepPlace(() => drawRoomView(data))),
    // Umstecken aus der Kabelübersicht: im Patch-Modus der Schränke weiter, dort wird der neue Anschluss angeklickt.
    setMode: (on) => on && (window.location.hash = roomWorkHash(data, true)),
    openDetails: (id) => onPortClick(id, ws),
  };
  // Gewähltes Kabel: in 3D hervorheben, sonst die Reihen mit genau diesem Kabel neu zeichnen.
  ws.onSelect = (id) => {
    if (room3dHandle) room3dHandle.select(id != null ? { type: "cable", id } : null);
    else ws.ctx.redraw();
  };
  setHeaderPath([room.customer_name, `#/kunden/${room.customer_id}`], room.name);
  const mayDelete = meState.canWrite && can("doku.delete");
  const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const facts = [
    room.location_name ? `Standort ${escapeHtml(room.location_name)}` : "",
    `${n(racks.length, "Schrank", "Schränke")} in ${n(rows.length, "Reihe", "Reihen")}`,
    `${t.usedU} von ${t.heightU} HE belegt${t.plannedU ? `, ${t.plannedU} geplant` : ""}`,
    `${t.powerW.toLocaleString("de-DE")} W${t.withoutPower ? ` <span class="muted">(${n(t.withoutPower, "Gerät", "Geräte")} ohne Angabe)</span>` : ""}`,
  ].filter(Boolean);
  const max = window.dokuRackCanvas.MAX_SIDE_BY_SIDE;
  const many = racks.length > max ? ` title="Zeigt die ersten ${max} der ${racks.length} Schränke; weitere über „Schrank daneben …“ im Schrank"` : "";
  const sideBtn = (s, label) => `<button type="button" class="seg-btn${roomViewSide === s ? " is-active" : ""}" aria-pressed="${roomViewSide === s}" data-room-side="${s}">${label}</button>`;

  view.innerHTML = `
    ${pageHeadHtml({
      cls: "rack-head",
      crumbs: [["Kunden", "#/kunden"], [room.customer_name, `#/kunden/${room.customer_id}`], ["Schränke", `#/kunden/${room.customer_id}/it-doku?tab=racks`], room.name],
      title: room.name,
      lineHtml: placeStarHtml("room", room.id),
      statusHtml: facts.map((f) => `<span>${f}</span>`).join("") + (racks.length ? rackPlanStatusHtml(racks.map((r) => r.id)) : ""),
      actionsCls: "no-print",
      actions: `
        ${toolsMenuHtml([
          ...(meState.canWrite ? [{ label: "Dose anschließen …", id: "room-plug-btn" }, { label: "Viele Kabel stecken (Anklicken oder CSV) …", id: "room-bulk-btn" }, { label: "Kabel nummerieren …", id: "room-numbers-btn" }] : []),
          ...(racks.length ? [{ label: "Planung: Liste zum Abhaken", href: rackPlanHref(racks[0].id, true) }] : []),
          { label: "Patchliste des Raums …", id: "room-patchlist-btn" },
          { label: "Dosenliste des Kunden …", id: "room-outlets-btn" },
          { group: "Drucken" },
          { label: "Raumblatt (Reihen vorn, Kabel zwischen Schränken)", id: "room-sheet-btn" },
          { label: "Kabel-Beschriftung (Papier)", id: "room-cablelabels-btn" },
          ...(racks.length && rackLabelsHref("kabel", racks.map((r) => r.id)) ? [{ label: "Etiketten: Kabel, Dosen, Patchfelder …", href: rackLabelsHref("kabel", racks.map((r) => r.id)) }] : []),
          { group: "Raum" },
          { label: "Änderungsverlauf", href: `#/verlauf/${room.customer_id}` },
          ...(meState.canWrite ? [{ label: "Raum bearbeiten", id: "room-edit-btn" }, { label: "Vorhandenen Schrank hineinstellen …", id: "room-add-existing-btn" }] : []),
          ...(mayDelete ? [{ label: "Raum in den Papierkorb", id: "room-delete-btn", danger: true }] : []),
        ])}
        ${racks.length > 1 ? `<a class="btn btn-secondary" href="${roomWorkHash(data, false)}"${many}>Nebeneinander</a>` : ""}
        ${meState.canWrite && racks.length ? `<a class="btn btn-secondary" href="${roomWorkHash(data, true)}"${many}>Patchen</a>` : ""}
        ${meState.canWrite ? `<button type="button" class="btn btn-primary" id="room-new-rack-btn">+ Schrank in diesem Raum</button>` : ""}`,
    })}
    ${room.notes ? `<p class="muted room-notes" data-rc-collapse>${escapeHtml(room.notes)}</p>` : ""}
    <div class="rack-bars no-print">
      <div class="rack-toolbar">
        <div class="segmented" role="group" aria-label="Ansicht des Raums">${sideBtn("front", "Vorn")}${sideBtn("rear", "Hinten")}${sideBtn("3d", "3D")}</div>
        ${in3d ? "" : rackCableLegendHtml(connections.filter((c) => between.has(c.id))) + rackPlannedChipHtml(connections.filter((c) => between.has(c.id)))}
        <div class="rack-toolbar-end">${rackSideToggleHtml()}</div>
      </div>
      <div data-rack-path>${patchPathBarHtml()}</div>
    </div>
    <div class="rack-work${rackSideVisible() ? "" : " is-side-hidden"}">
      <div class="room-main">
        ${
          racks.length === 0
            ? `<div class="empty-state"><h2>Noch kein Schrank in diesem Raum</h2><p>Lege einen neuen Schrank direkt hier an oder stelle einen vorhandenen hinein.</p></div>`
            : in3d
              ? room3dPanelHtml(data)
              : rackCanvasHtml(`raum:${room.id}`, rows.map((row) => roomRowHtml(row, data)).join(""), { label: `Raum ${room.name}: alle Reihen` })
        }
        <section class="card room-racks" aria-labelledby="room-racks-h" data-rc-collapse>
          <h2 id="room-racks-h">Schränke im Raum</h2>
          ${roomRackTableHtml(rows, metrics)}
        </section>
      </div>
      ${rackSideHtml(ws)}
    </div>`;
  wireRoomView(data, ws);
}

function roomRackTableHtml(rows, metrics) {
  const byId = new Map(metrics.racks.map((x) => [x.id, x]));
  const lines = rows.flatMap((row) =>
    row.racks.map((r) => {
      const m = byId.get(r.id);
      return `<tr>
        <td><a href="#/schrank/${r.id}">${escapeHtml(r.name)}</a></td>
        <td>${escapeHtml(row.name)}, Platz ${r.room_pos}</td>
        <td class="num">${m.usedU} / ${m.heightU}${m.plannedU ? ` <span class="muted">(+${m.plannedU} geplant)</span>` : ""}</td>
        <td class="num">${m.freeU}</td>
        <td class="num">${m.devices}</td>
        <td class="num">${m.powerW.toLocaleString("de-DE")} W${m.withoutPower ? ` <span class="muted" title="${m.withoutPower} ohne Leistungsangabe">(+${m.withoutPower} ohne Angabe)</span>` : ""}</td>
        ${meState.canWrite ? `<td class="no-print"><button type="button" class="btn btn-ghost btn-sm" data-room-move="${r.id}">Verschieben …</button></td>` : ""}
      </tr>`;
    })
  );
  if (!lines.length) return `<p class="muted">Noch keine Schränke.</p>`;
  return `<div class="table-scroll"><table class="data-table room-rack-table">
    <thead><tr><th>Schrank</th><th>Reihe, Platz</th><th class="num">HE belegt</th><th class="num">HE frei</th><th class="num">Geräte</th><th class="num">Leistung</th>${meState.canWrite ? `<th class="no-print"><span class="sr-only">Aktionen</span></th>` : ""}</tr></thead>
    <tbody>${lines.join("")}</tbody>
  </table></div>`;
}

// Kurzform eines Namens für eine Breite in px (Zeichen ≈ 0,58 × Schriftgröße). Der volle Name steht im <title>.
// Endet der Name auf eine Nummer oder ein kurzes Kennwort („Schrank 23“, „Rack B“), bleibt dieses Ende stehen und gekürzt
// wird in der Mitte („Hersteller-Vor… 23“) — sonst sähen zwei Schränke derselben Reihe gleich aus.
function roomFitName(name, widthPx, fontPx) {
  return roomFitNameMax(name, roomNameMax(widthPx, fontPx));
}
const roomNameMax = (widthPx, fontPx) => Math.max(3, Math.floor(widthPx / (fontPx * 0.58)));
function roomFitNameMax(name, max) {
  const s = String(name || "").trim();
  if (s.length <= max) return s;
  const tail = (s.match(/[\s_-]([^\s_-]{1,6})$/) || [])[1] || "";
  if (tail && /\d/.test(tail) && max >= tail.length + 5) return `${s.slice(0, max - tail.length - 2).trimEnd()}… ${tail}`;
  return `${s.slice(0, max - 1).trimEnd()}…`;
}

function roomPanelSvg(d, face, box) {
  const lay = window.dokuRackLibrary.builtPositions(d);
  const panel = lay.panel && lay.panel[face];
  if (!panel) return "";
  const svg = window.dokuRackPanel.svg(panel, { tone: lay.tone, detail: "simple", cls: "rr-panel" });
  return svg.replace("<svg ", `<svg x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" `);
}

// Schränke einer Zeichnung (rowDrawing) als SVG-Inhalt: Name, Rahmen, Geräte mit Herstellerzeichnung; ein Klick öffnet den
// Schrank. `drag`: mit Griff zum Umstellen. `linked`: Geräte an den Enden des gewählten Kabels.
function rrRacksSvg(dr, side, { drag, linked }) {
  const M = window.dokuRackModel;
  const fontPx = ROOM_FONT_PX;
  return dr.racks
    .map((r) => {
      // Der Name eines Fachbodens liegt in einem eigenen Durchgang zuoberst, am oberen Rand des Bodens: Tischgeräte
      // (später gezeichnet, auf dem Boden stehend) verdecken ihn sonst. Zusätzlich nennt ihr Tooltip den Boden.
      const shelfNames = r.boxes
        .filter((b) => b.shelf && b.own && b.h >= fontPx + 2)
        .map((b) => `<text class="rr-dev-name rr-shelf-name" x="${b.x + 4}" y="${b.y + fontPx / 2 + 1}">${escapeHtml(roomFitName(b.device.name, b.w - 8, fontPx))}</text>`)
        .join("");
      const shelfOf = new Map(r.boxes.filter((b) => b.shelf).map((b) => [b.device.id, b.device.name]));
      const withPorts = new Set((r.ports || []).map((p) => p.deviceId));
      const devs = r.boxes
        .map((b) => {
          const d = b.device;
          // Gerät der gezeigten Seite, auch auf einem Fachboden: seine Blende. Was auf der anderen Seite sitzt, ist nur angedeutet.
          const panel = b.own && b.h >= 6 ? roomPanelSvg(d, "front", b) : "";
          // Geräte mit Buchsen: der Name läge über den Anschlüssen — er steht im Tooltip.
          const label = !panel && !b.shelf && b.own && b.h >= fontPx + 2 && !withPorts.has(d.id) ? `<text class="rr-dev-name" x="${b.x + 4}" y="${b.y + b.h / 2}">${escapeHtml(roomFitName(d.name, b.w - 8, fontPx))}</text>` : "";
          const where = b.desk ? `auf Fachboden${shelfOf.get(d.shelf_id) ? ` „${shelfOf.get(d.shelf_id)}“` : ""}` : `HE ${d.position_u}${d.height_u > 1 ? `–${d.position_u + d.height_u - 1}` : ""}, ${M.SIDE_LABELS[M.sideOf(d)]}`;
          return `<g class="rr-dev${b.own ? "" : " is-other"}${b.shelf ? " is-shelf" : ""}${linked.has(d.id) ? " is-linked" : ""}${d.planned ? " is-planned" : ""}" data-device-id="${d.id}" style="--rr-type: var(--type-${escapeHtml(d.type)})"><title>${escapeHtml(d.name)} (${escapeHtml(where)}${d.planned ? ", nur geplant" : ""})</title><rect class="rr-dev-box" x="${b.x}" y="${b.y}" width="${b.w}" height="${Math.max(1, b.h)}" rx="1"/>${panel}${label}</g>`;
        })
        .join("") + shelfNames;
      // Geräte ohne Herstellerzeichnung (z. B. generische Patchfelder): Buchsen und Nummern wie in der Schrankansicht.
      const plain = new Set(r.boxes.filter((b) => b.own && !b.shelf && !(b.h >= 6 && window.dokuRackLibrary.builtPositions(b.device).panel?.front)).map((b) => b.device.id));
      const plainPorts = (r.ports || []).filter((p) => plain.has(p.deviceId));
      const sockets = plainPorts.map(rrSocketSvg).join("");
      const numbers = plainPorts.map(rrPortNrSvg).join("");
      // Name: so viel, wie über Schrank und halben Abstand passt; gekürzt in der Mitte, damit eine Endnummer bleibt.
      const name = roomFitName(r.rack.name, r.w + 14, fontPx + 1);
      const inner = `<title>${escapeHtml(r.rack.name)} · ${r.rack.height_u} HE${r.rack.room_pos ? ` · Platz ${r.rack.room_pos}` : ""}</title>
        <text class="rr-rack-name" x="${r.x + r.w / 2}" y="${r.y - 6}" data-full="${escapeHtml(r.rack.name)}" data-w="${r.w + 14}">${escapeHtml(name)}</text>
        <rect class="rr-frame" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="3"/>
        <rect class="rr-body" x="${r.faceX}" y="${r.bodyTop}" width="${dr.faceW}" height="${r.rack.height_u * dr.unitPx}"/>
        ${devs}<g class="rr-sockets" aria-hidden="true">${sockets}</g><g class="rr-port-nrs" aria-hidden="true">${numbers}</g>`;
      // Umstellen per Ziehen nur am Griff oben im Schrank (Review W3): sonst verschiebt Ziehen immer die Fläche.
      const grip = drag
        ? `<g class="rr-grip" data-rc-grip data-rack-id="${r.id}" transform="translate(${r.x + r.w / 2} ${r.y - 9})"><g class="rr-grip-in"><title>Schrank umstellen: am Griff ziehen (am Touchscreen erst lange drücken)</title><rect class="rr-grip-hit" x="-22" y="-26" width="44" height="24" rx="6"/>${[-6, 0, 6].map((x) => [-18, -10].map((y) => `<circle class="rr-grip-dot" cx="${x}" cy="${y}" r="1.6"/>`).join("")).join("")}</g></g>`
        : "";
      return `<a class="rr-rack" href="#/schrank/${r.id}${side === "rear" ? "?seite=hinten" : ""}" data-rack-id="${r.id}" aria-label="Schrank ${escapeHtml(r.rack.name)}${r.rack.room_pos ? `, Platz ${r.rack.room_pos}` : ""}, öffnen${drag ? " (Alt + Pfeil links/rechts verschiebt)" : ""}">
        ${inner}
      </a>${grip}`;
    })
    .join("");
}

// Buchse eines Geräts ohne Herstellerzeichnung: nur Bild, belegt gefüllt.
function rrSocketSvg(p) {
  const w = Math.max(2.5, p.w);
  const h = Math.max(2.5, p.h);
  const used = patchUi.graph && patchUi.graph.connByPort.get(p.portId);
  return `<rect class="rr-socket${used ? (used.planned ? " is-planned" : " is-used") : ""}" x="${Math.round((p.x - w / 2) * 10) / 10}" y="${Math.round((p.y - h / 2) * 10) / 10}" width="${w}" height="${h}" rx="0.8"/>`;
}

// Portnummer in der Buchse (nur Netzwerkanschlüsse mit Nummer), so groß, wie sie hineinpasst.
function rrPortNrSvg(p) {
  if (p.nr == null) return "";
  const t = String(p.nr);
  const size = Math.round(Math.min(p.h * 0.72, (p.w * 0.95) / (t.length * 0.62)) * 100) / 100;
  if (!(size > 0)) return "";
  const used = patchUi.graph && patchUi.graph.connByPort.get(p.portId);
  return `<text class="rr-port-nr${used && !used.planned ? " is-used" : ""}" x="${p.x}" y="${p.y}" font-size="${size}">${t}</text>`;
}

function roomRowHtml(row, data) {
  const RR = window.dokuRackRoom;
  const M = window.dokuRackModel;
  const side = roomViewSide === "rear" ? "rear" : "front";
  // Eingezeichnet: das gewählte Kabel, ein gezeigter Weg und die Zwecke, deren Schalter an ist (Vorgabe: keine).
  const way = new Set(patchPathFor(patchUi.pathPortId)?.path.connIds);
  const conns = data.connections.filter((c) => c.id === rackSelectedCableId || way.has(c.id) || rackCableShown(c));
  const planned = new Set(conns.filter((c) => c.planned).map((c) => c.id));
  const sel = data.connections.find((c) => c.id === rackSelectedCableId);
  const linked = new Set(sel ? row.racks.flatMap((r) => r.devices).filter((d) => d.ports.some((p) => p.id === sel.port_a_id || p.id === sel.port_b_id)).map((d) => d.id) : []);
  // Mit Griff (Schreibrecht): über dem Schranknamen Platz für den Griff lassen, damit er weder Namen noch Geräte verdeckt.
  const dr = RR.rowDrawing(row.racks, conns, { unitPx: ROOM_UNIT_PX, side, nameH: ROOM_NAME_MAX + 8 + (meState.canWrite ? ROOM_GRIP_STAGE_PX : 0), peerText: (portId) => rackPeerText(portId) });
  const racksSvg = rrRacksSvg(dr, side, { drag: meState.canWrite, linked });
  const cablesSvg = dr.cables
    .map((k) => {
      const dash = M.PURPOSE_DASH[k.purpose];
      const title = k.stub ? `${M.PURPOSE_LABELS[k.purpose]}: nach ${k.text || "außerhalb dieser Reihe"}` : `${M.PURPOSE_LABELS[k.purpose]}: Kabel zwischen Schränken`;
      return `<g class="rack-cable ${window.dokuRackCables.purposeClass(k.purpose)}${rackSelectedCableId === k.id ? " is-selected" : ""}${planned.has(k.id) ? " is-planned" : ""}" data-conn-id="${k.id}"><title>${escapeHtml(`${planned.has(k.id) ? "Geplant, " : ""}${title}`)}</title>
        <path class="rack-cable-line" d="${k.d}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>
        <path class="rack-cable-hit" d="${k.hit}"/>
        ${k.ends.map((e) => `<circle class="rack-cable-end" cx="${e.x}" cy="${e.y}" r="2.5"/>`).join("")}
        <text class="rack-cable-mark" x="${k.mark.x}" y="${k.mark.y}">${M.PURPOSE_MARKS[k.purpose]}</text>
      </g>`;
    })
    .join("");
  // Kabel der anderen Seite (Befund 2026-12-20): sagen, wie viele es sind, und direkt dorthin springen lassen.
  const otherSide = dr.hiddenOtherSide
    ? `<p class="muted text-sm room-other-side">${dr.hiddenOtherSide} ${dr.hiddenOtherSide === 1 ? "Kabel liegt" : "Kabel liegen"} auf der ${side === "rear" ? "Vorderseite" : "Rückseite"} und ${dr.hiddenOtherSide === 1 ? "ist" : "sind"} hier nicht gezeichnet. <button type="button" class="btn btn-ghost btn-sm" data-room-side="${side === "rear" ? "front" : "rear"}">${side === "rear" ? "Vorderseite" : "Rückseite"} zeigen</button></p>`
    : "";
  // In der Fläche (racks-canvas-ui.js): alle Reihen untereinander, gemeinsam gezoomt; die Reihe ist keine eigene Karte mehr.
  return `<section class="room-row" data-room-row="${row.row}" aria-labelledby="room-row-h-${row.row}">
    <div class="room-row-head">
      <h2 id="room-row-h-${row.row}">${escapeHtml(row.name)} <span class="chip-count">${row.racks.length}</span></h2>
      <span class="muted text-sm">${side === "rear" ? "Blick von hinten: Reihenfolge gespiegelt" : "Blick von vorn"}</span>
    </div>
    ${
      row.racks.length
        ? `<svg class="room-row-svg" viewBox="0 0 ${dr.width} ${dr.height}" width="${dr.width}" height="${dr.height}" data-row="${row.row}">
              ${racksSvg}${cablesSvg}
              <line class="room-drop-mark" x1="0" y1="${dr.rackTop}" x2="0" y2="${dr.height - 6}" visibility="hidden"/>
            </svg>${otherSide}`
        : `<p class="muted room-row-empty" data-room-row-empty="${row.row}">Noch kein Schrank in dieser Reihe.${meState.canWrite ? " Einen Schrank hierher ziehen oder über „Verschieben …“ hineinstellen." : ""}</p>`
    }
  </section>`;
}

function wireRoomView(data, ws) {
  const { room } = data;
  const { ctx } = ws;
  const reload = () => renderRoomView(room.id);
  rackPatchCtx = ctx;
  patchUi.ctx = null;
  rackBarsWatch();
  view.querySelectorAll("[data-room-side]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const next = btn.dataset.roomSide;
      const hash = patchViewHash("room", room.id, next, false);
      // Eigener Verlaufseintrag (2026-12-21): „Zurück" führt zur vorigen Seite, nicht aus dem Raum hinaus.
      if (window.location.hash !== hash) history.pushState(null, "", hash);
      roomViewSide = next;
      ctx.redraw();
      view.querySelector(`.seg-btn[data-room-side="${next}"]`)?.focus();
    })
  );
  wireRackCableLegend(view, (p) => {
    ctx.redraw();
    view.querySelector(`[data-cable-purpose="${p}"]`)?.focus();
  });
  wireRackSideToggle(view, () => {
    ctx.redraw();
    view.querySelector("[data-rack-side-toggle]")?.focus();
  });
  rackSideWire(view);
  view.querySelectorAll(".room-row-svg .rack-cable").forEach((g) =>
    g.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const id = Number(g.dataset.connId);
      rackSelectCable(id === rackSelectedCableId ? null : id);
    })
  );

  document.getElementById("room-sheet-btn")?.addEventListener("click", () => printRoomSheet(data));
  document.getElementById("room-edit-btn")?.addEventListener("click", () =>
    openRoomDialog(room.customer_id, { room, locations: data.locations, onDone: ctx.reload })
  );
  document.getElementById("room-add-existing-btn")?.addEventListener("click", () => openAddExistingToRoomDialog(data, reload));
  document.getElementById("room-new-rack-btn")?.addEventListener("click", () =>
    openNewRackDialog(room.customer_id, data.locations, { room })
  );
  document.getElementById("room-delete-btn")?.addEventListener("click", async () => {
    const n = data.racks.length;
    const ok = await stackDialog.confirm(
      `Raum „${room.name}“ in den Papierkorb legen? ${n ? `${n} ${n === 1 ? "Schrank bleibt" : "Schränke bleiben"} mit allen Geräten erhalten und ${n === 1 ? "steht" : "stehen"} danach ohne Raum. ` : ""}Wiederherstellen stellt ${n === 1 ? "ihn an seinen Platz" : "sie an ihre Plätze"} zurück, soweit frei.`,
      { title: "Raum in den Papierkorb?", confirmLabel: "In den Papierkorb" }
    );
    if (!ok) return;
    try {
      await api(`/api/rack-rooms/${room.id}`, { method: "DELETE" });
    } catch (err) {
      stackDialog.error(err.message);
      return;
    }
    showTrashToast();
    window.location.hash = `#/kunden/${room.customer_id}/it-doku?tab=racks`;
  });
  view.querySelectorAll("[data-room-move]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const rack = data.racks.find((r) => r.id === Number(btn.dataset.roomMove));
      openPlaceRackDialog({ ...rack, customer_id: room.customer_id }, { id: room.id, row: rack.room_row, pos: rack.room_pos }, reload);
    })
  );
  patchWirePathBar(view.querySelector("[data-rack-path]"), ctx.redraw);
  patchHighlightPath(view);
  document.getElementById("room-plug-btn")?.addEventListener("click", () => openOutletPlugDialog(ctx));
  document.getElementById("room-bulk-btn")?.addEventListener("click", () => openPatchBulkDialog(ctx));
  document.getElementById("room-numbers-btn")?.addEventListener("click", () => openCableNumbersDialog(ctx));
  document.getElementById("room-patchlist-btn")?.addEventListener("click", () => openPatchListDialog({ rackIds: ctx.rackIds, title: room.name }));
  document.getElementById("room-cablelabels-btn")?.addEventListener("click", () => printPatchCableLabels({ rackIds: ctx.rackIds, title: room.name }));
  document.getElementById("room-outlets-btn")?.addEventListener("click", () => openPatchOutletListDialog(room.customer_id, room.customer_name, ctx));
  if (roomViewSide === "3d") {
    wireRoom3d(data);
    return;
  }
  const rc = view.querySelector(".rc");
  if (!rc) return;
  const canvas = wireRackCanvas(rc, `raum:${room.id}`, {
    fontPx: ROOM_FONT_PX,
    fitMax: window.dokuRackCanvas.HE_MAX_PX / ROOM_UNIT_PX,
    arrange: true,
    onScale: (scale) => roomNamesSync(rc, scale),
  });
  if (meState.canWrite) wireRoomDrag(data, reload, canvas);
}

// Verschieben: Schrank in der Reihe greifen und an den neuen Platz ziehen (auch in eine andere Reihe), oder per Tastatur
// Alt + Pfeil links/rechts um einen Platz. Gezogen wird nur am Griff oben im Schrank (Maus: ab 8 px Weg; Finger: erst
// nach langem Druck) — sonst verschiebt Ziehen die Fläche, ein Klick öffnet den Schrank.
function wireRoomDrag(data, reload, canvas) {
  const RR = window.dokuRackRoom;
  const side = roomViewSide === "rear" ? "rear" : "front";
  const move = async (rack, row, pos) => {
    if (rack.room_row === row && rack.room_pos === pos) return;
    try {
      await api(`/api/racks/${rack.id}/room`, { method: "POST", body: JSON.stringify({ room_id: data.room.id, row, pos }) });
    } catch (err) {
      stackDialog.error(err.message);
    }
    await reload();
    view.querySelector(`.rr-rack[data-rack-id="${rack.id}"]`)?.focus();
  };
  const drawingFor = (rowNo) => {
    const row = RR.rowsOf(data.room, data.racks).find((r) => r.row === rowNo);
    return RR.rowDrawing(row ? row.racks : [], [], { unitPx: ROOM_UNIT_PX, side });
  };
  view.querySelectorAll(".rr-rack").forEach((el) => {
    const rack = data.racks.find((r) => r.id === Number(el.dataset.rackId));
    el.addEventListener("keydown", (ev) => {
      if (!ev.altKey || (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight")) return;
      ev.preventDefault();
      // Von hinten gesehen ist links und rechts vertauscht.
      const step = (ev.key === "ArrowLeft" ? -1 : 1) * (side === "rear" ? -1 : 1);
      const count = data.racks.filter((r) => r.room_row === rack.room_row).length;
      const pos = Math.max(1, Math.min(count, rack.room_pos + step));
      move(rack, rack.room_row, pos);
    });
  });
  // Ziehen am Griff (racks-canvas.js dragIntent): Maus/Stift nach Mindestweg, Finger erst nach langem Druck.
  view.querySelectorAll(".rr-grip[data-rc-grip]").forEach((grip) => {
    const rack = data.racks.find((r) => r.id === Number(grip.dataset.rackId));
    const el = view.querySelector(`.rr-rack[data-rack-id="${rack.id}"]`);
    let start = null;
    let dragging = false;
    let target = null;
    let timer = null;
    const decide = (ev) =>
      window.dokuRackCanvas.dragIntent({
        pointerType: start.type,
        onGrip: true,
        heldMs: start.armed ? Infinity : performance.now() - start.at,
        movedPx: Math.hypot(ev.clientX - start.x, ev.clientY - start.y),
      });
    const begin = (pointerId) => {
      dragging = true;
      grip.classList.add("is-dragging");
      if (el) el.classList.add("is-dragging");
      try {
        grip.setPointerCapture(pointerId);
      } catch {
        /* ältere Browser: ohne Zeigerfang */
      }
    };
    grip.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "mouse" && ev.button !== 0) return;
      start = { x: ev.clientX, y: ev.clientY, at: performance.now(), type: ev.pointerType, armed: false, id: ev.pointerId };
      dragging = false;
      if (ev.pointerType === "touch") {
        // Langer Druck: der Finger gehört ab jetzt dem Griff, nicht mehr der Fläche.
        timer = setTimeout(() => {
          if (!start || start.moved) return;
          start.armed = true;
          canvas.cancelPan(start.id);
          grip.classList.add("is-armed");
          try {
            grip.setPointerCapture(start.id);
          } catch {
            /* ohne Zeigerfang */
          }
        }, window.dokuRackCanvas.LONG_PRESS_MS);
      } else {
        // Maus/Stift: Zeiger gleich fangen, sonst verlässt eine schnelle Bewegung den Griff vor dem Mindestweg.
        ev.preventDefault();
        try {
          grip.setPointerCapture(ev.pointerId);
        } catch {
          /* ohne Zeigerfang */
        }
      }
    });
    const onMove = (ev) => {
      if (!start || ev.pointerId !== start.id) return;
      if (!dragging) {
        const intent = decide(ev);
        if (intent === "pan") {
          // Gewischt, bevor der lange Druck um war: die Fläche verschiebt, der Griff tut nichts.
          clearTimeout(timer);
          start = null;
          return;
        }
        if (intent !== "move") return;
        begin(ev.pointerId);
      }
      ev.preventDefault();
      view.querySelectorAll(".room-drop-mark").forEach((m) => m.setAttribute("visibility", "hidden"));
      view.querySelectorAll(".room-row").forEach((s) => s.classList.remove("is-drop"));
      const under = document.elementFromPoint(ev.clientX, ev.clientY);
      const section = under && under.closest(".room-row");
      target = null;
      if (!section) return;
      const rowNo = Number(section.dataset.roomRow);
      section.classList.add("is-drop");
      const svg = section.querySelector(".room-row-svg");
      if (!svg) {
        target = { row: rowNo, pos: 1 };
        return;
      }
      const box = svg.getBoundingClientRect();
      const x = ((ev.clientX - box.left) / box.width) * Number(svg.getAttribute("width"));
      const dr = drawingFor(rowNo);
      const pos = RR.dropPosition(dr, x, rack.id);
      target = { row: rowNo, pos };
      const mark = svg.querySelector(".room-drop-mark");
      const others = dr.racks.filter((r) => r.id !== rack.id);
      const idx = side === "rear" ? others.length - pos + 1 : pos - 1;
      const mx = idx <= 0 ? (others[0] ? others[0].x - 4 : 8) : others[idx - 1].x + others[idx - 1].w + 4;
      mark.setAttribute("x1", mx);
      mark.setAttribute("x2", mx);
      mark.setAttribute("visibility", "visible");
    };
    const onUp = (ev) => {
      clearTimeout(timer);
      if (!start) return;
      start = null;
      grip.classList.remove("is-dragging", "is-armed");
      if (el) el.classList.remove("is-dragging");
      view.querySelectorAll(".room-drop-mark").forEach((m) => m.setAttribute("visibility", "hidden"));
      view.querySelectorAll(".room-row").forEach((s) => s.classList.remove("is-drop"));
      if (dragging && target) move(rack, target.row, target.pos);
      else if (dragging && ev.type === "pointerup") {
        // Außerhalb einer Reihe losgelassen: der Schrank bleibt, wo er war — kurz zeigen und sagen.
        if (el) {
          el.classList.add("is-snapback");
          setTimeout(() => el.classList.remove("is-snapback"), 600);
        }
        stackDialog.notice("Nicht umgestellt: zum Umstellen den Griff in einer Reihe loslassen.");
      }
      dragging = false;
    };
    grip.addEventListener("pointermove", onMove);
    grip.addEventListener("pointerup", onUp);
    grip.addEventListener("pointercancel", onUp);
    // Ein Klick auf den Griff öffnet nichts.
    grip.addEventListener("click", (ev) => ev.stopPropagation());
  });
}

// --- 3D ---------------------------------------------------------------------------------------------------------------

function room3dClose() {
  if (room3dHandle) room3dHandle.dispose();
  room3dHandle = null;
}

function room3dPanelHtml(data) {
  const RR = window.dokuRackRoom;
  const rows = RR.rowsOf(data.room, data.racks);
  return `<section class="card room-3d" aria-label="Raum in 3D">
    <div class="room-3d-bar">
      <div class="segmented" role="group" aria-label="Blick">
        <button type="button" class="seg-btn is-active" aria-pressed="true" data-room-view="raum">Raum</button>
        <button type="button" class="seg-btn" aria-pressed="false" data-room-view="vorn">Vorn</button>
      </div>
      <label class="room-3d-into"><span>Hinein in</span>
        <select id="room-3d-rack">
          <option value="">Schrank wählen …</option>
          ${rows.map((row) => `<optgroup label="${escapeHtml(row.name)}">${row.racks.map((r) => `<option value="${r.id}">${escapeHtml(r.name)}</option>`).join("")}</optgroup>`).join("")}
        </select>
      </label>
    </div>
    <div class="rack-3d-stage room-3d-stage" id="room-3d-stage" tabindex="0" aria-describedby="room-3d-keys"></div>
    <p class="muted text-sm" id="room-3d-keys">Ziehen dreht, Rad oder + und − zoomt, Pfeiltasten drehen, 1 = Raum, 2 = Vorn. Klick auf ein Namensschild öffnet den Schrank; Klick auf ein Kabel zeigt es rechts in der Kabelübersicht.</p>
    <p class="muted text-sm" id="room-3d-pick" aria-live="polite"></p>
  </section>`;
}

async function wireRoom3d(data) {
  const stage = view.querySelector("#room-3d-stage");
  if (!stage) return;
  const status = view.querySelector("#room-3d-pick");
  const setActive = (key) =>
    view.querySelectorAll("[data-room-view]").forEach((b) => {
      const on = b.dataset.roomView === key;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", String(on));
    });
  try {
    const mod = room3dModule || (await import("/racks-3d.js?v=__BUILD__"));
    room3dModule = mod;
    if (!stage.isConnected) return;
    room3dHandle = mod.open3dRoom(stage, { room: data.room, racks: data.racks, connections: data.connections, view: "raum" }, {
      onView: setActive,
      onError: (msg) => (status.textContent = msg),
      onSelect: (sel) => {
        if (!sel) {
          status.textContent = "";
          return;
        }
        if (sel.type === "rack") {
          window.location.hash = `#/schrank/${sel.id}`;
          return;
        }
        if (sel.type === "cable") {
          rackSelectCable(sel.id);
          status.textContent = "Kabel ausgewählt — Angaben rechts in der Kabelübersicht.";
          return;
        }
        const rack = data.racks.find((r) => r.devices.some((d) => d.id === sel.id));
        const dev = rack && rack.devices.find((d) => d.id === sel.id);
        status.textContent = dev ? `${dev.name} — ${rack.name}, HE ${dev.position_u}` : "";
      },
    });
    const way = patchPathFor(patchUi.pathPortId);
    if (way && way.path.connIds.length) {
      room3dHandle.select({ type: "path", ids: way.path.connIds });
      status.textContent = `Weg hervorgehoben: ${way.text}`;
    }
  } catch (err) {
    stage.innerHTML = `<div class="empty-state"><h2>3D nicht verfügbar</h2><p>${escapeHtml(err.message || String(err))} Die Reihenansicht zeigt dieselben Angaben.</p></div>`;
    return;
  }
  view.querySelectorAll("[data-room-view]").forEach((b) => b.addEventListener("click", () => room3dHandle && room3dHandle.setView(b.dataset.roomView)));
  view.querySelector("#room-3d-rack")?.addEventListener("change", (ev) => {
    if (ev.target.value && room3dHandle) {
      room3dHandle.setView(`rack:${ev.target.value}`);
      setActive("");
    }
  });
}

// --- Dialoge -------------------------------------------------------------------------------------------------------

// Raum anlegen oder bearbeiten. Beim Anlegen optional mit Schränken (`racks` = Auswahl, `preselect` = ids angehakt).
function openRoomDialog(customerId, { room = null, locations = [], racks = [], preselect = [], name = "", locationId = null, onDone } = {}) {
  const RR = window.dokuRackRoom;
  const rowsText = (room ? room.row_names : ["Reihe 1"]).join("\n");
  const loc = room ? room.location_id : locationId;
  openDialog(`
    <h2>${room ? "Raum bearbeiten" : "Neuer Raum"}</h2>
    <form id="room-form" class="form-grid">
      <label for="room-name">Name</label>
      <input id="room-name" name="name" type="text" required maxlength="${RR.LIMITS.name}" value="${escapeHtml(room ? room.name : name)}" placeholder="z.B. Serverraum EG" autofocus>
      ${
        locations.length
          ? `<label for="room-location">Standort</label>
             <select id="room-location" name="location_id">
               ${locations.map((l) => `<option value="${l.id}"${l.id === loc ? " selected" : ""}>${escapeHtml(l.name)}</option>`).join("")}
             </select>
             <span class="hint">Schränke im Raum stehen an diesem Standort; wer hineinkommt, übernimmt ihn.</span>`
          : ""
      }
      <label for="room-rows">Reihen <span class="muted">(eine je Zeile, höchstens ${RR.LIMITS.rows[1]})</span></label>
      <textarea id="room-rows" name="rows" rows="3" required>${escapeHtml(rowsText)}</textarea>
      <label for="room-notes">Notiz <span class="muted">(optional)</span></label>
      <textarea id="room-notes" name="notes" rows="2" maxlength="${RR.LIMITS.notes}">${escapeHtml(room ? room.notes || "" : "")}</textarea>
      ${
        !room && racks.length
          ? `<fieldset class="room-pick"><legend>Schränke hineinstellen <span class="muted">(Reihe 1, von links nach rechts)</span></legend>
              ${racks.map((r) => `<label class="check"><input type="checkbox" name="rack_ids" value="${r.id}"${preselect.includes(r.id) ? " checked" : ""}> ${escapeHtml(r.name)}</label>`).join("")}
            </fieldset>`
          : ""
      }
      <div id="room-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="room-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="room-submit">${room ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>`);
  document.getElementById("room-cancel").addEventListener("click", closeDialog);
  document.getElementById("room-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const body = {
      name: fd.get("name"),
      notes: fd.get("notes"),
      row_names: String(fd.get("rows") || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
    };
    if (fd.get("location_id")) body.location_id = fd.get("location_id");
    if (!room) body.rack_ids = fd.getAll("rack_ids").map(Number);
    // Ablehnende Prüfung schon hier (dieselbe Regel wie der Server), damit der Fehler am Feld steht.
    const check = RR.roomFieldsFrom(body, null);
    const errEl = document.getElementById("room-error");
    if (check.error) return stackDialog.fieldError(errorScope(errEl), check.error);
    const submit = document.getElementById("room-submit");
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const res = await api(room ? `/api/rack-rooms/${room.id}` : `/api/customers/${customerId}/rack-rooms`, { method: room ? "PATCH" : "POST", body: JSON.stringify(body) });
      closeDialog();
      if (onDone) onDone(res.room);
      else window.location.hash = `#/raum/${res.room.id}`;
    } catch (err) {
      submit.disabled = false;
      stackDialog.fieldError(errorScope(errEl), err.message);
    }
  });
}

// Schrank in einen Raum stellen, im Raum verschieben (Reihe, Platz) oder herausnehmen. `ctx` = heutige Lage oder null.
async function openPlaceRackDialog(rack, ctx, onDone) {
  let info;
  try {
    info = await api(`/api/customers/${rack.customer_id}`);
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  const rooms = info.rooms || [];
  if (!rooms.length) {
    if (await stackDialog.confirm("Für diesen Kunden gibt es noch keinen Raum. Jetzt einen anlegen und den Schrank hineinstellen?", { title: "Noch kein Raum", confirmLabel: "Raum anlegen" })) {
      openRoomDialog(rack.customer_id, { locations: info.locations, racks: [rack], preselect: [rack.id], locationId: rack.location_id, onDone: () => onDone && onDone() });
    }
    return;
  }
  const racksIn = (roomId, row) => info.racks.filter((r) => r.room_id === roomId && r.room_row === row && r.id !== rack.id).sort((a, b) => a.room_pos - b.room_pos);
  const locName = (id) => (info.locations.find((l) => l.id === id) || {}).name || "";
  const curRoom = ctx ? ctx.id : rooms[0].id;
  openDialog(`
    <h2>${ctx ? "Schrank verschieben" : "Schrank in einen Raum stellen"}</h2>
    <p class="muted">${escapeHtml(rack.name)}</p>
    <form id="place-form" class="form-grid">
      <label for="place-room">Raum</label>
      <select id="place-room" name="room_id">
        ${rooms.map((r) => `<option value="${r.id}"${r.id === curRoom ? " selected" : ""}>${escapeHtml(r.name)}</option>`).join("")}
        ${ctx ? `<option value="">Ohne Raum (herausnehmen)</option>` : ""}
      </select>
      <label for="place-row">Reihe</label>
      <select id="place-row" name="row"></select>
      <label for="place-pos">Platz <span class="muted">(von vorn gesehen, links = 1)</span></label>
      <select id="place-pos" name="pos"></select>
      <p class="hint" id="place-hint" aria-live="polite"></p>
      <div id="place-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="place-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="place-submit">Hinstellen</button>
      </div>
    </form>`);
  const roomSel = document.getElementById("place-room");
  const rowSel = document.getElementById("place-row");
  const posSel = document.getElementById("place-pos");
  const hint = document.getElementById("place-hint");
  const fillPos = () => {
    const room = rooms.find((r) => r.id === Number(roomSel.value));
    if (!room) return;
    const list = racksIn(room.id, Number(rowSel.value));
    const keep = ctx && ctx.id === room.id && ctx.row === Number(rowSel.value) ? ctx.pos : list.length + 1;
    posSel.innerHTML = Array.from({ length: list.length + 1 }, (_, i) => {
      const label = i < list.length ? `Platz ${i + 1} — links von „${list[i].name}“` : `Platz ${i + 1} — ganz rechts`;
      return `<option value="${i + 1}"${i + 1 === keep ? " selected" : ""}>${escapeHtml(label)}</option>`;
    }).join("");
  };
  const fill = () => {
    const room = rooms.find((r) => r.id === Number(roomSel.value));
    rowSel.disabled = posSel.disabled = !room;
    if (!room) {
      rowSel.innerHTML = posSel.innerHTML = "";
      hint.textContent = "Der Schrank steht danach ohne Raum; die Nachbarn rücken auf.";
      return;
    }
    rowSel.innerHTML = room.row_names.map((n, i) => `<option value="${i + 1}"${ctx && ctx.id === room.id && ctx.row === i + 1 ? " selected" : ""}>${escapeHtml(n)}</option>`).join("");
    fillPos();
    hint.textContent = room.location_id && room.location_id !== rack.location_id ? `Der Schrank übernimmt den Standort des Raums: ${locName(room.location_id)}.` : "";
  };
  roomSel.addEventListener("change", fill);
  rowSel.addEventListener("change", fillPos);
  fill();
  document.getElementById("place-cancel").addEventListener("click", closeDialog);
  document.getElementById("place-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const submit = document.getElementById("place-submit");
    if (submit.disabled) return;
    submit.disabled = true;
    const body = roomSel.value ? { room_id: Number(roomSel.value), row: Number(rowSel.value), pos: Number(posSel.value) } : { room_id: null };
    try {
      await api(`/api/racks/${rack.id}/room`, { method: "POST", body: JSON.stringify(body) });
      closeDialog();
      if (onDone) onDone();
    } catch (err) {
      submit.disabled = false;
      stackDialog.fieldError(errorScope(document.getElementById("place-error")), err.message);
    }
  });
}

// Aus der Raumansicht: einen Schrank des Kunden, der noch in keinem (oder einem anderen) Raum steht, hineinstellen.
function openAddExistingToRoomDialog(data, onDone) {
  const others = data.customerRacks.filter((r) => r.room_id !== data.room.id);
  if (!others.length) {
    stackDialog.notice("Alle Schränke dieses Kunden stehen schon in diesem Raum.");
    return;
  }
  openDialog(`
    <h2>Schrank hineinstellen</h2>
    <form id="add-existing-form" class="form-grid">
      <label for="ae-rack">Schrank</label>
      <select id="ae-rack" name="rack_id">
        ${others.map((r) => `<option value="${r.id}">${escapeHtml(r.name)}${r.room_name ? ` (heute: ${escapeHtml(r.room_name)})` : " (ohne Raum)"}</option>`).join("")}
      </select>
      <label for="ae-row">Reihe</label>
      <select id="ae-row" name="row">${data.room.row_names.map((n, i) => `<option value="${i + 1}">${escapeHtml(n)}</option>`).join("")}</select>
      <p class="hint">Der Schrank kommt ans rechte Ende der Reihe; ziehen oder „Verschieben …“ setzt ihn danach an seinen Platz.</p>
      <div id="ae-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="ae-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="ae-submit">Hineinstellen</button>
      </div>
    </form>`);
  document.getElementById("ae-cancel").addEventListener("click", closeDialog);
  document.getElementById("add-existing-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const submit = document.getElementById("ae-submit");
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await api(`/api/racks/${fd.get("rack_id")}/room`, { method: "POST", body: JSON.stringify({ room_id: data.room.id, row: Number(fd.get("row")) }) });
      closeDialog();
      onDone();
    } catch (err) {
      submit.disabled = false;
      stackDialog.fieldError(errorScope(document.getElementById("ae-error")), err.message);
    }
  });
}

// Schrankliste des Kunden: „Schränke in einen Raum legen“ — Vorschlag je Standort mit mindestens zwei Schränken ohne Raum.
function openGroupRacksDialog(customerId, racks, locations, onDone) {
  const RR = window.dokuRackRoom;
  const groups = RR.suggestGroups(racks, locations);
  const free = racks.filter((r) => r.room_id == null);
  const first = groups[0];
  openRoomDialog(customerId, {
    locations,
    racks: free,
    preselect: first ? first.racks.map((r) => r.id) : [],
    name: RR.defaultRoomName(first ? first.locationName : ""),
    locationId: first ? first.locationId : null,
    onDone,
  });
}

// --- Raumblatt -----------------------------------------------------------------------------------------------------

function printRoomSheet(data) {
  const RR = window.dokuRackRoom;
  const M = window.dokuRackModel;
  const { room, racks, connections } = data;
  const rows = RR.rowsOf(room, racks);
  const metrics = RR.metrics(racks, connections);
  const between = RR.betweenRows(racks, connections);
  const today = new Date().toLocaleDateString("de-DE");
  // Geräteliste (Befund 2026-12-20): jedes Gerät bekommt im Bild eine Nummer, die Liste darunter nennt es. So hat auch ein
  // flaches Gerät (Patchfeld, 1-HE-Switch) eine Beschriftung, und Fachboden-Namen werden nicht von Tischgeräten verdeckt.
  const legend = [];
  const rowSheets = rows
    .filter((row) => row.racks.length)
    .map((row) => {
      const dr = RR.rowDrawing(row.racks, connections, { unitPx: 7, side: "front" });
      const racksSvg = dr.racks
        .map((r) => {
          const own = r.boxes.filter((b) => b.own);
          const marks = own.map((b) => {
            legend.push({ nr: legend.length + 1, rack: r.rack.name, device: b.device, desk: !!b.desk, shelfName: b.desk ? (own.find((x) => x.shelf && x.device.id === b.device.shelf_id) || { device: {} }).device.name || "" : "" });
            const nr = legend.length;
            const fits = b.h >= 7 && b.w >= 40;
            return { b, nr, fits };
          });
          // Erst die Kästen, dann Nummern und Namen obenauf: Fachböden zuerst, ihre Tischgeräte danach.
          const boxes = marks.map(({ b }) => `<rect class="rs-room-dev" x="${b.x}" y="${b.y}" width="${b.w}" height="${Math.max(1, b.h)}"/>`).join("");
          const texts = marks
            .map(({ b, nr, fits }) => fits && !b.shelf
              ? `<text class="rs-room-dev-name" x="${b.x + 2}" y="${b.y + b.h / 2}">${nr} ${escapeHtml(roomFitName(b.device.name, b.w - 12, 6))}</text>`
              : `<text class="rs-room-dev-nr" x="${b.x + b.w - 2}" y="${b.y + Math.max(1, b.h) / 2}">${nr}</text>`)
            .join("");
          return `<g><rect class="rs-room-frame" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"/><text class="rs-room-name" x="${r.x + r.w / 2}" y="${r.y - 4}">${escapeHtml(roomFitName(r.rack.name, r.w + 14, 8))}</text>${boxes}${texts}</g>`;
        })
        .join("");
      const cablesSvg = dr.cables
        .filter((k) => !k.stub)
        .map((k) => `<path class="rs-room-cable" d="${k.d}"${M.PURPOSE_DASH[k.purpose] ? ` stroke-dasharray="${M.PURPOSE_DASH[k.purpose]}"` : ""}/><text class="rs-room-mark" x="${k.mark.x}" y="${k.mark.y - 2}">${M.PURPOSE_MARKS[k.purpose]}</text>`)
        .join("");
      return `<figure class="rs-room-row"><figcaption>${escapeHtml(row.name)} — von vorn</figcaption>
        <svg viewBox="0 0 ${dr.width} ${dr.height}" width="100%" preserveAspectRatio="xMinYMin meet">${racksSvg}${cablesSvg}</svg></figure>`;
    })
    .join("");
  const t = metrics.total;
  const html = `<div class="rack-sheet room-sheet">
    <header class="rs-head"><div><h1>${escapeHtml(room.name)}</h1><p>${escapeHtml(room.customer_name)}${room.location_name ? ` · ${escapeHtml(room.location_name)}` : ""} · Stand ${today}</p></div></header>
    <p>${t.racks} Schränke · ${t.usedU} / ${t.heightU} HE belegt (${t.freeU} frei) · ${t.powerW.toLocaleString("de-DE")} W${t.withoutPower ? ` (+${t.withoutPower} Geräte ohne Angabe)` : ""} · ${t.cablesBetween} Kabel zwischen Schränken</p>
    ${rowSheets}
    <h2>Geräte im Bild</h2>
    <table class="data-table rs-room-legend"><thead><tr><th>Nr.</th><th>Schrank</th><th>Lage</th><th>Gerät</th></tr></thead><tbody>
      ${legend.map((l) => `<tr><td>${l.nr}</td><td>${escapeHtml(l.rack)}</td><td>${l.desk ? `auf Fachboden${l.shelfName ? ` „${escapeHtml(l.shelfName)}“` : ""}` : `HE ${l.device.position_u}${l.device.height_u > 1 ? `–${l.device.position_u + l.device.height_u - 1}` : ""}`}</td><td>${escapeHtml(l.device.name)}</td></tr>`).join("")}
    </tbody></table>
    <h2>Schränke</h2>
    <table class="data-table"><thead><tr><th>Schrank</th><th>Reihe, Platz</th><th>HE belegt</th><th>HE frei</th><th>Leistung</th></tr></thead><tbody>
      ${rows.flatMap((row) => row.racks.map((r) => {
        const m = metrics.racks.find((x) => x.id === r.id);
        return `<tr><td>${escapeHtml(r.name)}</td><td>${escapeHtml(row.name)}, ${r.room_pos}</td><td>${m.usedU} / ${m.heightU}</td><td>${m.freeU}</td><td>${m.powerW} W</td></tr>`;
      })).join("")}
    </tbody></table>
    <h2>Kabel zwischen Schränken</h2>
    ${
      between.length
        ? `<table class="data-table"><thead><tr><th>Zweck</th><th>Von</th><th>Nach</th><th>Kabel</th><th>Länge</th></tr></thead><tbody>
            ${between.map((b) => `<tr><td>${b.mark} ${escapeHtml(b.purposeLabel)}</td><td>${escapeHtml(b.from.rack)} / ${escapeHtml(b.from.device)}, ${escapeHtml(b.from.port)}</td><td>${escapeHtml(b.to.rack)} / ${escapeHtml(b.to.device)}, ${escapeHtml(b.to.port)}</td><td>${escapeHtml(b.cableType)}</td><td>${escapeHtml(b.length)}</td></tr>`).join("")}
          </tbody></table>`
        : `<p>Keine.</p>`
    }
  </div>`;
  let area = document.getElementById("rack-sheet-print");
  if (!area) {
    area = document.createElement("div");
    area.id = "rack-sheet-print";
    document.body.appendChild(area);
  }
  area.innerHTML = html;
  document.getElementById("patchlist-print")?.replaceChildren();
  const viewEl = document.getElementById("view");
  viewEl.classList.add("no-print");
  const cleanup = () => {
    viewEl.classList.remove("no-print");
    area.innerHTML = "";
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.print();
}
