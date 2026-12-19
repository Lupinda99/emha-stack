// racks-print-ui.js — Schrankblatt zum Drucken (Schrank Stufe 1, 2026-12-19).
//
// Ein Blatt je Schrank: Vorder- und Rückansicht nebeneinander (Höhenraster, je Gerät Name, Typ,
// Leistung; Geräte der anderen Seite gestrichelt mit „von vorn/hinten"), darunter die Stromsumme
// und die Kabelliste (von–nach, Port, Zweck, Typ, Länge). Dasselbe Druckverfahren wie die
// Patchliste in rack-tools.js: eigener Druckbereich am body, #view während des Drucks .no-print.
// „Als PDF speichern" bietet der Druckdialog des Browsers.

function rackSheetElevationHtml(rack, devices, side) {
  const M = window.dokuRackModel;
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
      const facts = [TYPE_LABELS[d.type] || d.type, Number.isInteger(d.power_w) ? `${d.power_w} W` : ""].filter(Boolean).join(" · ");
      return `<div class="rs-dev${isOwn ? "" : " is-other"}" style="--row: ${d.position_u}; --span: ${d.height_u}; --type-color: var(--type-${d.type})">
        <strong>${escapeHtml(d.name)}</strong> <span class="rs-facts">${isOwn ? escapeHtml(facts) : `von ${M.SIDE_LABELS[M.sideOf(d)]}`}</span>
      </div>`;
    })
    .join("");
  return `<figure class="rs-side">
    <figcaption>${side === "rear" ? "Rückseite" : "Vorderseite"}</figcaption>
    <div class="rs-grid" style="--rows: ${rack.height_u}">${rows}${boxes}</div>
  </figure>`;
}

function rackSheetHtml(rack, devices, connections) {
  const C = window.dokuRackCables;
  const rows = C.cableRows(devices, connections, typeof rackPeerFor === "function" ? rackPeerFor : null);
  const today = new Date().toLocaleDateString("de-DE");
  const facts = [`${rack.height_u} HE`, rack.depth_mm ? `${rack.depth_mm} mm tief` : "", `Stand ${today}`].filter(Boolean).join(" · ");
  return `<div class="rack-sheet">
    <h1>Schrankblatt · ${escapeHtml(rack.name)}</h1>
    <div class="pl-head">${escapeHtml(rack.customer_name || "")} · ${facts}</div>
    <div class="rs-sides">
      ${rackSheetElevationHtml(rack, devices, "front")}
      ${rackSheetElevationHtml(rack, devices, "rear")}
    </div>
    ${rackPowerHtml(devices, connections)}
    <h2>Kabelliste</h2>
    ${
      rows.length
        ? `<table class="data-table rs-cables">
        <thead><tr><th>Von</th><th>Port</th><th>Nach</th><th>Port</th><th>Zweck</th><th>Typ</th><th>Länge</th><th>VLAN</th></tr></thead>
        <tbody>${rows
          .map(
            (r) => `<tr>
            <td>${escapeHtml(r.from.device)}${r.from.side === "rear" ? " (hinten)" : ""}</td>
            <td>${escapeHtml(r.from.port)}</td>
            <td>${escapeHtml(r.to.device)}${r.to.side === "rear" ? " (hinten)" : ""}</td>
            <td>${escapeHtml(r.to.port)}</td>
            <td>${r.mark} · ${escapeHtml(r.purposeLabel)}</td>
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
