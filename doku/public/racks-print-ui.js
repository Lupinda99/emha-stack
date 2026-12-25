// racks-print-ui.js — Schrankblatt zum Drucken (Schrank Stufe 1, 2026-12-19).
//
// Ein Blatt je Schrank: Vorder- und Rückansicht nebeneinander (Höhenraster, je Gerät Name, Typ,
// Leistung; Geräte der anderen Seite gestrichelt mit „von vorn/hinten"), darunter die Stromsumme
// und die Kabelliste (von–nach, Port, Zweck, Typ, Länge). Dasselbe Druckverfahren wie die
// Patchliste in rack-tools.js: eigener Druckbereich am body, #view während des Drucks .no-print.
// „Als PDF speichern" bietet der Druckdialog des Browsers.

// Zeichnung der Herstellerplatte für das Blatt (Detailstufe „simple", schwarz-weiß über das Druck-CSS).
function rackSheetPanelHtml(d, side) {
  const LIB = window.dokuRackLibrary;
  const lay = LIB.builtPositions(d);
  if (!lay.panel) return "";
  const face = lay.panel[side === window.dokuRackModel.sideOf(d) ? "front" : "rear"];
  return face ? window.dokuRackPanel.svg(face, { tone: "light", detail: "simple", cls: "rs-panel" }) : "";
}

function rackSheetElevationHtml(rack, allDevices, side) {
  const M = window.dokuRackModel;
  const SH = window.dokuRackShelf;
  // Tischgeräte stehen im Kasten ihres Fachbodens (Name, Lage), nicht als eigene HE.
  const devices = allDevices.filter((d) => !SH.isDesk(d));
  const desksOf = SH.devicesByShelf(allDevices);
  const rows = Array.from({ length: rack.height_u }, (_, i) => `<span class="rs-u" style="--row: ${i + 1}">${i + 1}</span>`).join("");
  // Geräte der anderen Seite zuerst. Teilt sich eines eine HE mit einem Gerät dieser Seite (vorn + hinten
  // auf derselben HE), bleibt es hier weg — sonst stehen zwei Namen übereinander; es steht auf der
  // Ansicht seiner eigenen Seite.
  const own = devices.filter((d) => M.sideOf(d) === side);
  const hidden = (d) => M.sideOf(d) !== side && own.some((o) => M.overlapsU(o, d));
  const ordered = devices.filter((d) => !hidden(d)).sort((a, b) => (M.sideOf(a) === side) - (M.sideOf(b) === side));
  const boxes = ordered
    .map((d) => {
      const isOwn = M.sideOf(d) === side;
      const facts = [d.planned ? "geplant" : "", TYPE_LABELS[d.type] || d.type, Number.isInteger(d.power_w) ? `${d.power_w} W` : ""].filter(Boolean).join(" · ");
      const desks = desksOf.get(d.id) || [];
      const deskText = desks.length
        ? `<span class="rs-desks">darauf: ${desks.map((x) => `${escapeHtml(x.name)} (${Math.round(x.shelf_x_mm || 0)} mm)`).join(", ")}</span>`
        : "";
      // Der Name steht in einer Zeile und endet bei Platzmangel mit „…“ (bei mehreren HE in zwei); der volle Name steht in der Geräteliste.
      return `<div class="rs-dev${isOwn ? "" : " is-other"}${d.height_u > 1 ? " is-tall" : ""}${d.planned ? " is-planned" : ""}" style="--row: ${d.position_u}; --span: ${d.height_u}; --type-color: var(--type-${d.type})">
        <span class="rs-name"><strong>${escapeHtml(d.name)}</strong></span> <span class="rs-facts">${isOwn ? escapeHtml(facts) : `von ${M.SIDE_LABELS[M.sideOf(d)]}`}</span>${deskText}
        ${isOwn ? rackSheetPanelHtml(d, side) : ""}
      </div>`;
    })
    .join("");
  return `<figure class="rs-side">
    <figcaption>${side === "rear" ? "Rückseite" : "Vorderseite"}</figcaption>
    <div class="rs-grid" style="--rows: ${rack.height_u}">${rows}${boxes}</div>
  </figure>`;
}

// Geräteliste des Blatts: der volle Name jedes Geräts (die Zeilen im Raster kürzen lange Namen), HE, Seite, Typ, Leistung.
function rackSheetDevicesHtml(devices) {
  const M = window.dokuRackModel;
  const SH = window.dokuRackShelf;
  const list = [...devices].sort((a, b) => a.position_u - b.position_u || (M.sideOf(a) === "front" ? 0 : 1) - (M.sideOf(b) === "front" ? 0 : 1) || a.name.localeCompare(b.name, "de"));
  if (!list.length) return "";
  const onShelf = (d) => (d.shelf_id ? devices.find((s) => s.id === d.shelf_id) : null);
  return `<h2>Geräte</h2>
    <table class="data-table rs-devices">
      <thead><tr><th>HE</th><th>Seite</th><th>Gerät</th><th>Typ</th><th>Leistung</th></tr></thead>
      <tbody>${list
        .map((d) => {
          const shelf = SH.isDesk(d) ? onShelf(d) : null;
          const he = shelf ? `auf „${escapeHtml(shelf.name)}“` : d.height_u > 1 ? `${d.position_u}–${d.position_u + d.height_u - 1}` : String(d.position_u);
          return `<tr><td>${he}</td><td>${M.SIDE_LABELS[M.sideOf(shelf || d)]}</td><td>${escapeHtml(d.name)}${d.planned ? ` (nur geplant${d.plan_note ? `: ${escapeHtml(d.plan_note)}` : ""})` : ""}</td><td>${escapeHtml(TYPE_LABELS[d.type] || d.type)}</td><td>${Number.isInteger(d.power_w) ? `${d.power_w} W` : ""}</td></tr>`;
        })
        .join("")}</tbody>
    </table>`;
}

function rackSheetHtml(rack, devices, connections) {
  const C = window.dokuRackCables;
  const rows = C.inNumberOrder(C.cableRows(devices, connections, typeof rackPeerFor === "function" ? rackPeerFor : null), (r) => r.no);
  const numbered = rows.some((r) => r.no);
  const today = new Date().toLocaleDateString("de-DE");
  const facts = [`${rack.height_u} HE`, rack.depth_mm ? `${rack.depth_mm} mm tief` : "", `Stand ${today}${rackCheckedText()}`].filter(Boolean).join(" · ");
  return `<div class="rack-sheet">
    <h1>Schrankblatt · ${escapeHtml(rack.name)}</h1>
    <div class="pl-head">${escapeHtml(rack.customer_name || "")} · ${facts}</div>
    <div class="rs-sides">
      ${rackSheetElevationHtml(rack, devices, "front")}
      ${rackSheetElevationHtml(rack, devices, "rear")}
    </div>
    ${rackPowerHtml(devices, connections)}
    ${rackSheetDevicesHtml(devices)}
    <h2>Kabelliste</h2>
    ${
      rows.length
        ? `<table class="data-table rs-cables">
        <thead><tr>${numbered ? "<th>Nr.</th>" : ""}<th>Von</th><th>Port</th><th>Nach</th><th>Port</th><th>Zweck</th><th>Typ</th><th>Länge</th><th>VLAN</th></tr></thead>
        <tbody>${rows
          .map(
            (r) => `<tr>
            ${numbered ? `<td>${escapeHtml(r.no)}</td>` : ""}
            <td>${escapeHtml(r.from.device)}${r.from.side === "rear" ? " (hinten)" : ""}</td>
            <td>${escapeHtml(r.from.port)}</td>
            <td>${escapeHtml(r.to.device)}${r.to.side === "rear" ? " (hinten)" : ""}</td>
            <td>${escapeHtml(r.to.port)}</td>
            <td>${r.mark} · ${escapeHtml(r.purposeLabel)}${r.planned ? ", geplant" : ""}</td>
            <td>${escapeHtml([r.cableType, r.speed].filter(Boolean).join(", "))}</td>
            <td>${escapeHtml(r.length)}</td>
            <td>${escapeHtml(r.vlan)}</td>
          </tr>`
          )
          .join("")}</tbody>
      </table>`
        : `<p>Keine Verbindungen in diesem Schrank.</p>`
    }
  </div>`;
}

function printRackSheet(rack, devices, connections) {
  let area = document.getElementById("rack-sheet-print");
  if (!area) {
    area = document.createElement("div");
    area.id = "rack-sheet-print";
    document.body.appendChild(area);
  }
  area.innerHTML = rackSheetHtml(rack, devices, connections);
  // Eine früher gedruckte Patchliste bleibt sonst im Dokument stehen und käme mit aufs Papier.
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
