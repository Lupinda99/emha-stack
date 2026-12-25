// racks-side-ui.js — die Kabelübersicht am rechten Rand der Schrankansicht (2026-12-23), für einen Schrank und für mehrere
// nebeneinander. Sie steht immer rechts (am Handy unter dem Schrank), klebt beim Rollen und rollt für sich.
//
// Oben im Patch-Modus die Angaben fürs nächste Kabel (racks-patch-ui.js), dann die Kabel nach Gerätepaaren — eine Zeile je
// Kabel: Anschluss → Anschluss, dahinter die Angaben. Ein Klick wählt das Kabel: beide Enden werden im Schrank
// hervorgehoben, nur dieses Kabel wird eingezeichnet, und die Zeile klappt mit den Aktionen auf. Darunter zum Aufklappen
// Strom (nicht im Patch-Modus, dort zählt der Platz) und die Erklärung von Zeichen und Bedienung. Bis 2026-12-23 standen Strom,
// eine Kabelliste und eine Verbindungsübersicht in einer 260 px schmalen Karte und rutschten bei wenig Platz über den Schrank.
//
// Rechenteil: cableGroups/filterCableGroups in racks-cables.js.

const RACK_SIDE_KEY = "doku_rack_side";
const rackSide = {
  ws: null,
  racks: "", // gezeigte Schränke; wechseln sie, beginnen Suche und Filter leer
  query: "",
  open: new Map(), // Gruppe → aufgeklappt? (nur was von Hand geändert wurde)
  folds: new Set(), // offene Klappzeilen darunter: "strom", "zeichen"
  tight: false, // mehrere Schränke auf einem hochkant gehaltenen Tablet
};

// Ausgeblendet lassen ist eine Vorliebe dieses Browsers (mehr Platz für den Schrank). Hochkant auf dem Tablet bliebe neben der
// Kabelübersicht für den zweiten Schrank kein Platz: dort beginnt sie eingeklappt, mit eigener Vorliebe.
const RACK_TIGHT_PX = 1000;
const rackSideTight = (many) => many && window.innerWidth < RACK_TIGHT_PX && !patchMobileNarrow();
const rackSideKey = () => (rackSide.tight ? `${RACK_SIDE_KEY}_hochkant` : RACK_SIDE_KEY);
function rackSideVisible() {
  try {
    const kept = localStorage.getItem(rackSideKey());
    return kept === null ? !rackSide.tight : kept !== "0";
  } catch {
    return !rackSide.tight;
  }
}

function rackSideToggleHtml() {
  const on = rackSideVisible();
  return `<button type="button" class="btn btn-ghost btn-sm rack-side-toggle" data-rack-side-toggle aria-expanded="${on}" aria-controls="rack-side" title="${on ? "Ausblenden: mehr Platz für den Schrank" : "Einblenden"}">Kabelübersicht <span aria-hidden="true">${on ? "»" : "«"}</span></button>`;
}

// `onToggle` zeichnet die Ansicht in der neuen Breite.
function wireRackSideToggle(container, onToggle) {
  container.querySelector("[data-rack-side-toggle]")?.addEventListener("click", (ev) => {
    const on = !rackSideVisible();
    try {
      localStorage.setItem(rackSideKey(), on ? "1" : "0");
    } catch {
      /* privater Modus: gilt nur für diese Seite */
    }
    const btn = ev.currentTarget;
    btn.setAttribute("aria-expanded", String(on));
    btn.title = on ? "Ausblenden: mehr Platz für den Schrank" : "Einblenden";
    btn.lastElementChild.textContent = on ? "»" : "«";
    container.querySelector(".rack-work")?.classList.toggle("is-side-hidden", !on);
    onToggle();
  });
}

// Offen ist eine Gruppe von selbst, wenn wenig zu zeigen ist, gesucht wird oder das gewählte Kabel darin liegt.
function rackSideGroupOpen(group, total) {
  if (rackSide.query.trim() || group.cables.some((k) => k.id === rackSelectedCableId)) return true;
  return rackSide.open.get(group.key) ?? total <= 12;
}

function rackSideSections() {
  const { ws } = rackSide;
  return window.dokuRackCables.cableGroups(ws.units, ws.connections, rackPeerFor);
}

function rackSideCableHtml(group, k) {
  const C = window.dokuRackCables;
  const outside = group.kind === "outside"; // Gerät, das in keinem Schrank hängt: sein Raum steht vorn in den Angaben
  const facts = [outside ? k.to.label : "", k.from.label && k.from.label !== k.from.short ? k.from.label : "", ...rackCableFacts(k)].filter(Boolean).join(" · ");
  const no = k.no ? `<b>Nr. ${escapeHtml(k.no)}</b>${facts || k.purpose !== "daten" ? " · " : ""}` : "";
  const on = k.id === rackSelectedCableId;
  const mark = k.purpose === "daten" ? "" : `<span class="rack-cable-badge ${C.purposeClass(k.purpose)}" aria-hidden="true">${k.mark}</span>`;
  const label = `${group.a.name} ${k.from.short} nach ${outside ? `Gerät außerhalb: ${k.to.short}${k.to.label ? `, ${k.to.label}` : ""}` : `${group.b.name} ${k.to.short}`}${group.b.rack && group.b.rack !== group.a.rack ? ` in ${group.b.rack}` : ""}, ${[k.no ? `Kabel ${k.no}` : "", k.planned ? "geplant" : "", ...rackCableFacts(k, { purposeAlways: true })].filter(Boolean).join(", ")}`;
  const open = on && !rackSelectedAtPort;
  return `<li><button type="button" class="rack-link${on ? " is-selected" : ""}${k.planned ? " is-planned" : ""}" data-conn-id="${k.id}" aria-expanded="${open}" aria-label="${escapeHtml(label)}">
      <span class="rack-link-from">${escapeHtml(k.from.short)}</span><span class="rack-link-arrow" aria-hidden="true">→</span><span class="rack-link-to">${escapeHtml(k.to.short)}</span>
      <span class="rack-link-facts">${rackPlanTagHtml(k.planned)}${no}${mark}${escapeHtml(facts)}</span></button>${open ? rackSideDetailHtml(group, k) : ""}</li>`;
}

// Aufgeklappte Zeile: der ganze Weg als Bild und die Aktionen. „Umstecken“ steht an dem Ende dieses Kabels, das man löst.
function rackSideDetailHtml(group, k) {
  const g = patchUi.graph;
  const conn = g && g.conns.get(k.id);
  const move = patchMayDelete() && conn;
  const { ws } = rackSide;
  const local = (portId) => findPort(ws.devices, portId);
  const action = (s) => {
    if (s.kind === "outside") return s.device.inventory_id ? `<a class="btn btn-ghost btn-sm" href="#/kunden/${ws.customerId}/geraete/${s.device.inventory_id}">Gerät öffnen</a>` : "";
    const own = conn && [conn.port_a_id, conn.port_b_id].includes(s.portId);
    return move && own && local(s.portId) ? `<button type="button" class="btn btn-ghost btn-sm" data-link-move="${s.portId}" title="Dieses Ende lösen und auf einen anderen Anschluss setzen">Umstecken</button>` : "";
  };
  const way = patchPathFor(k.from.portId);
  const longWay = way && (way.path.connIds.length > 1 || way.path.outletPortIds.length);
  return `<div class="rack-link-detail">
      ${rackWayHtml(k.from.portId, { connId: k.id, action })}
      <div class="cluster">
        ${k.planned && meState.canWrite ? `<button type="button" class="btn btn-primary btn-sm" data-link-done>Ist gesteckt</button>` : ""}
        <button type="button" class="btn btn-secondary btn-sm" data-link-edit>${meState.canWrite ? "Bearbeiten …" : "Ansehen …"}</button>
        ${longWay ? `<button type="button" class="btn btn-ghost btn-sm" data-link-way>Weg zeigen</button>` : ""}
        ${move ? `<button type="button" class="btn btn-ghost btn-sm" data-link-cut>Trennen</button>` : ""}
      </div>
    </div>`;
}

function rackSideListHtml() {
  const C = window.dokuRackCables;
  const { shortName } = window.dokuRackStage;
  const all = rackSideSections();
  const total = all.reduce((n, s) => n + s.count, 0);
  if (!total) return `<p class="muted rack-side-empty">Noch keine Kabel.${meState.canWrite && !rackSide.ws.overview ? " Einen freien Anschluss anklicken, dann den zweiten." : ""}</p>`;
  const shown = C.filterCableGroups(all, rackSide.query);
  if (!shown.length) return `<p class="muted rack-side-empty">Kein Kabel gefunden.</p>`;
  // Eine Überschrift nur, wenn es mehr als einen Abschnitt gibt („In diesem Schrank“ allein sagt nichts).
  const heads = all.length > 1;
  return shown
    .map(
      (s) => `${heads ? `<h3 class="rack-side-section">${escapeHtml(s.title)} <span class="chip-count">${s.count}</span></h3>` : ""}
      ${s.groups
        .map(
          (g) => `<details class="fold is-plain rack-pair" data-group="${escapeHtml(g.key)}"${rackSideGroupOpen(g, total) ? " open" : ""}>
            <summary title="${escapeHtml(`${g.a.name} ↔ ${g.b.rack && g.kind === "out" ? `${g.b.rack}: ` : ""}${g.b.name}`)}"><span class="rack-pair-names"><span class="rack-pair-a">${escapeHtml(shortName(g.a.name))}</span><span class="rack-pair-arrow" aria-hidden="true">↔</span><span class="rack-pair-b">${escapeHtml(shortName(g.b.name))}</span></span><span class="chip-count">${g.cables.length}</span></summary>
            <ul class="rack-links${g.kind === "outside" ? " is-outside" : ""}">${g.cables.map((k) => rackSideCableHtml(g, k)).join("")}</ul>
          </details>`
        )
        .join("")}`
    )
    .join("");
}

// Erklärung: wie man die Ansicht bedient, was an den Anschlüssen steht, welche Farbe welche Geräteart hat. Nur was vorkommt.
function rackSideKeyHtml() {
  const { ws } = rackSide;
  const M = window.dokuRackModel;
  const key = (state, word) => `<li><span class="patch-key pt pt-${state}" aria-hidden="true"></span> ${word}</li>`;
  const rackIds = ws.units.map((x) => x.rack.id);
  const rear = patchRearCounts(rackIds);
  const marks = rackMarkCounts(rackIds);
  const types = [...new Set(ws.devices.map((d) => d.type))];
  const purposes = window.dokuRackCables.purposeCounts(ws.connections);
  const list = (title, items) => (items.length ? `<h4>${title}</h4><ul class="rack-key">${items.join("")}</ul>` : "");
  const may = (text) => (meState.canWrite ? [text] : []);
  const help = ws.overview
    ? ["Schrank: öffnet ihn", ...may("Griff über dem Namen: Schrank umstellen")]
    : [
        "Netzwerkanschlüsse stehen immer vorn, auch wenn sie am Gerät hinten sitzen",
        ...may("Freier Anschluss: neues Kabel beginnen"), "Belegter Anschluss: seine Verbindung",
        ...may(`Name: Klick bearbeitet<span class="rack-hint-mouse">, Ziehen verschiebt</span>`), `⋯<span class="rack-hint-mouse"> oder Rechtsklick</span>: alles Weitere`,
      ];
  return `${patchUi.on ? "" : `<h4>Bedienung</h4><ul class="rack-key is-lines">${help.map((t) => `<li>${t}</li>`).join("")}</ul>`}
    ${list("Anschlüsse", [
      key("frei", "frei"), key("belegt", "belegt"),
      ...(ws.connections.some((c) => c.planned) ? [`<li><span class="patch-key pt pt-belegt is-planned" aria-hidden="true"></span> geplant</li>`] : []),
      ...(patchUi.on ? [key("gewaehlt", "ausgewählt"), key("passend", "passt"), key("hinweis", "passt mit Hinweis"), key("unpassend", "passt nicht")] : []),
      ...["reserviert", "defekt"].filter((m) => marks[m]).map((m) => `<li>${rackMarkHtml(m, "is-key")} ${m} (${marks[m]})</li>`),
      ...(rear.dose ? [`<li><i class="port-rear is-dose is-key" aria-hidden="true"></i> hinten: Dose (${rear.dose})</li>`] : []),
      ...(rear.strecke ? [`<li><i class="port-rear is-strecke is-key" aria-hidden="true"></i> hinten: Strecke (${rear.strecke})</li>`] : []),
    ])}
    ${patchUi.on ? `<h4>Anschlüsse hervorheben</h4><div class="rack-key-filter">${patchFilterHtml()}</div>` : ""}
    ${list("Geräte", types.map((t) => `<li><span class="rack-key-type" style="--type-color:var(--type-${t})" aria-hidden="true"></span> ${TYPE_LABELS[t] || t}</li>`))}
    ${list("Kabel", purposes.map(({ purpose }) => `<li>${rackCableSwatchSvg(purpose)} <span class="rack-cable-mark-text">${M.PURPOSE_MARKS[purpose]}</span> ${M.PURPOSE_LABELS[purpose]}</li>`))}
    <div data-side-vlan>${rackSideVlanHtml()}</div>`;
}
// Farben der VLANs, solange „VLAN-Farben“ an ist; der Schalter erneuert nur diesen Teil.
function rackSideVlanHtml() {
  const vlans = vlanColorMode && !rackSide.ws.overview ? usedVlans(rackSide.ws.connections) : [];
  return vlans.length ? `<h4>VLAN-Farben</h4><ul class="rack-key">${vlans.map((v) => `<li><span class="rack-key-vlan" style="--vlan:${vlanColor(v)}" aria-hidden="true"></span> VLAN ${v}</li>`).join("")}</ul>` : "";
}
function rackSideVlanSync() {
  const box = view.querySelector("[data-side-vlan]");
  if (box) box.innerHTML = rackSideVlanHtml();
}

function rackSidePowerHtml() {
  const { ws } = rackSide;
  const parts = ws.units.map((x) => ({ rack: x.rack, s: window.dokuRackModel.powerSummary(x.devices, ws.connections), html: rackPowerHtml(x.devices, ws.connections) })).filter((x) => x.s.devices);
  if (!parts.length) return "";
  const watts = parts.reduce((n, x) => n + x.s.totalW, 0);
  const missing = parts.reduce((n, x) => n + x.s.withoutPower, 0);
  const body = parts.map((x) => `${ws.units.length > 1 ? `<h4>${escapeHtml(x.rack.name)}</h4>` : ""}${x.html}`).join("");
  return rackSideFoldHtml("strom", "Strom", `${watts.toLocaleString("de-DE")} W${missing ? ` · ${missing} ohne Angabe` : ""}`, body);
}

function rackSideFoldHtml(key, title, summary, body) {
  return `<details class="fold is-plain rack-side-fold" data-side-fold="${key}"${rackSide.folds.has(key) ? " open" : ""}>
      <summary>${title}${summary ? ` <span class="fold-count">${summary}</span>` : ""}</summary><div class="fold-body">${body}</div></details>`;
}

// Der ganze Streifen. `ws` wie bei der Fläche (racks-stage-ui.js).
function rackSideHtml(ws) {
  const racks = ws.units.map((x) => x.rack.id).join();
  if (racks !== rackSide.racks) {
    rackSide.query = "";
    patchUi.filterFree = false;
    patchUi.filterPurpose = "";
  }
  rackSide.racks = racks;
  rackSide.ws = ws;
  const n = new Set(ws.connections.map((c) => c.id)).size;
  return `<aside class="rack-side no-print" id="rack-side" aria-label="Kabelübersicht">
    ${patchUi.on ? patchNextCableHtml() : ""}
    <section class="rack-side-cables" aria-labelledby="rack-side-h">
      <div class="rack-side-head">
        <h2 id="rack-side-h">Kabelübersicht <span class="chip-count">${n}</span></h2>
        ${n > 12 ? `<button type="button" class="btn btn-ghost btn-sm" data-side-all></button>` : ""}
      </div>
      ${n > 6 || rackSide.query ? `<input type="search" class="rack-side-search" data-side-search placeholder="Suchen, z. B. A 15" aria-label="Kabel suchen: Gerät, Anschluss, VLAN, Notiz" value="${escapeHtml(rackSide.query)}">` : ""}
      <div class="rack-side-list" data-side-list>${rackSideListHtml()}</div>
    </section>
    <div class="rack-side-foot">
      ${patchUi.on || ws.overview ? "" : rackPortStatusFoldHtml(ws)}
      ${patchUi.on ? "" : rackSidePowerHtml()}
      ${rackSideFoldHtml("zeichen", patchUi.on ? "Zeichen und Filter" : "Zeichen und Bedienung", "", rackSideKeyHtml())}
      ${patchUi.on ? "" : `<a class="rack-side-more" href="#/kunden/${ws.customerId}/verbindungen">Alle Verbindungen des Kunden</a>`}
    </div>
  </aside>`;
}

// Liste neu schreiben (Suche, Auswahl, Auf-/Zuklappen); Streifen, Suchfeld und Fokus bleiben.
function rackSideRefresh({ keepScroll = true } = {}) {
  const list = view.querySelector("[data-side-list]");
  if (!list) return;
  const top = list.scrollTop;
  list.innerHTML = rackSideListHtml();
  list.scrollTop = keepScroll ? top : 0;
  rackSideAllSync();
}

function rackSideAllSync() {
  const btn = view.querySelector("[data-side-all]");
  if (!btn) return;
  const pairs = [...view.querySelectorAll(".rack-pair")];
  const allOpen = pairs.length > 0 && pairs.every((d) => d.open);
  btn.textContent = allOpen ? "Zuklappen" : "Aufklappen";
  btn.dataset.sideAll = allOpen ? "zu" : "auf";
}

// Auswahl aus der Fläche oder aus der Liste: Zeile aufklappen und in der Liste ins Bild holen. Nur die Liste rollt, nie die
// Seite: der Schrank bleibt stehen, und ein Fenster am Anschluss (schließt beim Rollen) bleibt offen.
function rackSideSyncSelection() {
  // Auswahl aufgehoben und nichts aufgeklappt (das Fenster am Anschluss ging zu): nur die Markierung weg. Neu geschrieben ginge der Klick
  // auf eine Zeile verloren, der das Fenster gerade schließt.
  if (rackSelectedCableId === null && !view.querySelector(".rack-side-list .rack-link-detail")) {
    view.querySelectorAll(".rack-side-list .rack-link.is-selected").forEach((el) => el.classList.remove("is-selected"));
    return;
  }
  rackSideRefresh();
  const row = view.querySelector(".rack-side-list .rack-link.is-selected");
  if (!row) return;
  const list = row.closest(".rack-side-list");
  const box = list.getBoundingClientRect();
  const li = row.closest("li").getBoundingClientRect();
  const over = li.top - box.top - 4;
  const under = li.bottom - box.bottom + 4;
  if (over < 0) list.scrollTop += over;
  else if (under > 0) list.scrollTop += Math.min(under, over);
}

// Zeiger über einem Anschluss: seine Zeile in der (sichtbaren) Liste markieren, ohne etwas aufzuklappen oder zu rollen.
function rackSideHover(connId) {
  view.querySelectorAll(".rack-link.is-hover").forEach((el) => el.classList.remove("is-hover"));
  if (connId != null) view.querySelector(`.rack-link[data-conn-id="${connId}"]`)?.classList.add("is-hover");
}

function rackSideWire(container) {
  const side = container.querySelector("#rack-side");
  if (!side) return;
  const { ws } = rackSide;
  const { ctx } = ws;
  rackSideAllSync();
  side.querySelector("[data-side-search]")?.addEventListener("input", (ev) => {
    rackSide.query = ev.target.value;
    rackSideRefresh({ keepScroll: false });
  });
  side.querySelector("[data-side-all]")?.addEventListener("click", (ev) => {
    const open = ev.currentTarget.dataset.sideAll === "auf";
    rackSideSections().forEach((s) => s.groups.forEach((g) => rackSide.open.set(g.key, open)));
    if (!open && rackSelectedCableId != null) rackSelectCable(null);
    else rackSideRefresh({ keepScroll: false });
  });
  side.querySelectorAll("[data-side-fold]").forEach((d) =>
    d.addEventListener("toggle", () => (d.open ? rackSide.folds.add(d.dataset.sideFold) : rackSide.folds.delete(d.dataset.sideFold)))
  );
  wireRackPortStatus(side, ws);
  const list = side.querySelector("[data-side-list]");
  list.addEventListener("click", (ev) => {
    // Auf- und Zuklappen am Klick merken, nicht am „toggle“: das käme auch beim Neuschreiben der Liste.
    const sum = ev.target.closest("summary");
    if (sum) {
      const d = sum.closest("details");
      rackSide.open.set(d.dataset.group, !d.open);
      setTimeout(rackSideAllSync);
      return;
    }
    const row = ev.target.closest(".rack-link");
    if (row) {
      const id = Number(row.dataset.connId);
      rackSelectCable(id === rackSelectedCableId && !rackSelectedAtPort ? null : id, { scroll: true });
      // Die Raumansicht zeichnet dabei auch diesen Streifen neu, deshalb über `view`.
      view.querySelector(`.rack-side-list .rack-link[data-conn-id="${id}"]`)?.focus({ preventScroll: true });
      return;
    }
    const conn = ws.connections.find((c) => c.id === rackSelectedCableId);
    if (!conn) return;
    const local = [conn.port_a_id, conn.port_b_id].find((id) => findPort(ws.devices, id));
    const move = ev.target.closest("[data-link-move]");
    if (move) patchStartMove(conn, Number(move.dataset.linkMove), ctx);
    else if (ev.target.closest("[data-link-done]")) rackPlanTick({ cables: [conn.id] }, true, ctx);
    else if (ev.target.closest("[data-link-cut]")) patchCut(conn, local, ctx);
    else if (ev.target.closest("[data-link-edit]")) ctx.openDetails(local);
    else if (ev.target.closest("[data-link-way]")) {
      patchUi.pathPortId = local;
      ctx.redraw();
    }
  });
  list.addEventListener("pointerover", (ev) => {
    const row = ev.pointerType !== "touch" && ev.target.closest(".rack-link");
    rackStageHover(row ? Number(row.dataset.connId) : null);
  });
  list.addEventListener("pointerleave", () => rackStageHover(null));
}

// Zeiger über einer Zeile: beide Enden im Schrank hervorheben.
function rackStageHover(connId) {
  if (!rackStage) return;
  const { inner, ws } = rackStage;
  inner.querySelectorAll(".port.is-hover").forEach((el) => el.classList.remove("is-hover"));
  const c = ws.connections.find((x) => x.id === connId);
  if (c) rackCableEnds(inner, c).forEach((el) => el.classList.add("is-hover"));
}
