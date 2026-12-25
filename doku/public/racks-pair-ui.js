// racks-pair-ui.js — Schränke nebeneinander (2026-12-21): #/schrank/<a>?neben=<b>[,<c> …][&seiten=vorn,hinten …][&modus=patchen].
//
// Zwei oder mehr Schränke desselben Kunden in derselben Ansicht wie der einzelne Schrank (Nutzerwunsch 2026-12-23, vorher
// eine eigene Zeichnung): Fläche aus racks-stage-ui.js, Kabelübersicht rechts, Patchen von Anschluss zu Anschluss über
// Schrankgrenzen. Jeder Schrank hat über sich Namen und Vorn/Hinten. Geht auch für Schränke ohne Raum und an verschiedenen
// Standorten; Schränke fremder Kunden nie. Zu breit für das Fenster: die Fläche rollt waagerecht; am Handy untereinander.
// Adresse und Auswahl daneben: racks-canvas.js.

async function renderRackPair(ids, { sides = [], quiet = false } = {}) {
  const turn = routeTurn;
  room3dClose();
  rack3dClose();
  if (!quiet) {
    rackSelectedCableId = null;
    rackImpactId = null;
    view.innerHTML = loadingHtml("Lädt Schränke …");
  }
  const answers = await Promise.all(ids.map((id) => api(`/api/racks/${id}`)));
  if (turn !== routeTurn) return; // inzwischen ist eine andere Seite offen
  const customerId = answers[0].rack.customer_id;
  if (answers.some((a) => a.rack.customer_id !== customerId)) {
    view.innerHTML = `<div class="empty-state"><h2>Nicht nebeneinander</h2><p>Nebeneinander zeigen geht nur mit Schränken desselben Kunden.</p><p><a class="btn btn-secondary" href="#/schrank/${ids[0]}">Nur den ersten Schrank zeigen</a></p></div>`;
    return;
  }
  // Kabel zwischen zwei gezeigten Schränken stehen in beiden Antworten.
  const connections = window.dokuRackPatch.withOutsideEnds([...new Map(answers.flatMap((a) => a.connections).map((c) => [c.id, c])).values()]);
  const [info] = await Promise.all([
    // Standorte und übrige Schränke für „In einen Raum legen“; fehlt die Antwort, fehlt nur dieser Eintrag.
    api(`/api/customers/${customerId}`).catch(() => ({ racks: [], locations: [] })),
    loadRackSurroundings(customerId),
  ]);
  if (turn !== routeTurn) return;
  window.opsAssistantContext = { customerId, rackId: ids[0] };
  rackCheck.on = false;
  rackCheck.summary = null;
  rackSwaps = answers.flatMap((a) => (a.swaps || []).map((s) => ({ ...s, rack_id: a.rack.id })));
  const room = answers.every((a) => a.room && a.room.id === answers[0].room?.id) ? answers[0].room : null;
  const data = {
    ids, sides: ids.map((_, i) => (sides[i] === "rear" ? "rear" : "front")), answers, connections, room,
    customer: { id: customerId, name: answers[0].rack.customer_name },
    customerRacks: info.racks || [], locations: info.locations || [],
  };
  if (quiet) rackKeepPlace(() => drawRackPair(data));
  else drawRackPair(data);
}

// Kopf über einem Schrank: Name (öffnet ihn allein), Belegung, Seite, aus der Ansicht nehmen.
function pairUnitHeadHtml(data, i) {
  const { rack, devices } = data.answers[i];
  const M = window.dokuRackModel;
  const n = (s) => devices.filter((d) => M.sideOf(d) === s).length;
  const seg = (s, label) => `<button type="button" class="seg-btn${data.sides[i] === s ? " is-active" : ""}" aria-pressed="${data.sides[i] === s}" data-pair-side="${i}:${s}">${label} <span class="chip-count">${n(s)}</span></button>`;
  return `<header class="rack-unit-head">
    <h2><a href="#/schrank/${rack.id}${data.sides[i] === "rear" ? "?seite=hinten" : ""}" title="Nur diesen Schrank zeigen">${escapeHtml(rack.name)}</a></h2>
    <span class="muted">${M.usedUnits(devices)} von ${rack.height_u} HE${M.plannedUnits(devices) ? `, ${M.plannedUnits(devices)} geplant` : ""}</span>
    <div class="rack-unit-side no-print"><div class="segmented" role="group" aria-label="${escapeHtml(`Seite von ${rack.name}`)}">${seg("front", "Vorn")}${seg("rear", "Hinten")}</div></div>
    <button type="button" class="btn btn-ghost btn-sm btn-icon no-print" data-pair-drop="${i}" aria-label="${escapeHtml(`${rack.name} aus der Ansicht nehmen`)}" title="Aus der Ansicht nehmen">${stackIcon("close", 14)}</button>
  </header>`;
}

function drawRackPair(data) {
  const C = window.dokuRackCanvas;
  const { ids, sides, answers, connections, customer, room } = data;
  const racks = answers.map((a) => a.rack);
  const names = racks.map((r) => r.name);
  const title = racks.length === 2 ? `${names[0]} und ${names[1]}` : `${racks.length} Schränke nebeneinander`;
  const ws = {
    units: answers.map((a, i) => ({ rack: a.rack, devices: a.devices, side: sides[i], headHtml: pairUnitHeadHtml(data, i) })),
    devices: answers.flatMap((a) => a.devices), connections, customerId: customer.id,
  };
  const render = () => drawRackPair(data);
  ws.ctx = rackWorkCtx(ws, {
    render,
    reload: () => renderRackPair(ids, { sides, quiet: true }),
    hash: (on) => C.sideBySideHash(ids, { sides, patch: on }),
  });
  setHeaderPath([customer.name, `#/kunden/${customer.id}`], title);
  const crumbs = rackCrumbs({ ...racks[0], name: "Nebeneinander" }, room);
  if (patchUi.on && patchMobileNarrow()) return renderRackPatchMobile(ws, { crumbs, title });
  const mayRoom = meState.canWrite && data.customerRacks.length > 0 && answers.every((a) => !a.room);

  view.innerHTML = `
    ${pageHeadHtml({
      crumbs, title,
      cls: "rack-head",
      statusHtml: `<span>${racks.length === 2 ? "2 Schränke nebeneinander" : escapeHtml(names.join(", "))}</span>${room ? `<span>${escapeHtml(room.name)}</span>` : ""}${rackPlanStatusHtml(ids)}`,
      actionsCls: "no-print",
      actions: `
        ${toolsMenuHtml([
          ...(meState.canWrite ? [{ label: "Dose anschließen …", id: "pair-plug-btn" }, { label: "Viele Kabel stecken (Anklicken oder CSV) …", id: "pair-bulk-btn" }, { label: "Kabel nummerieren …", id: "pair-numbers-btn" }] : []),
          { label: "Planung: Liste zum Abhaken", href: rackPlanHref(ids[0], true) },
          { label: "Patchliste dieser Schränke …", id: "pair-patchlist-btn" },
          { group: "Drucken" },
          { label: "Ansicht drucken", id: "pair-print-btn" },
          { label: "Kabel-Beschriftung (Papier)", id: "pair-cablelabels-btn" },
          ...(rackLabelsHref("kabel", ids) ? [{ label: "Etiketten: Kabel, Dosen, Patchfelder …", href: rackLabelsHref("kabel", ids) }] : []),
          ...(mayRoom ? [{ sep: true }, { label: "In einen Raum legen …", id: "pair-room-btn" }] : []),
        ])}
        ${racks.length < C.MAX_SIDE_BY_SIDE ? `<button type="button" class="btn btn-secondary" id="pair-add-btn">Weiteren Schrank daneben …</button>` : ""}
        ${meState.canWrite && !patchUi.on ? `<button type="button" class="btn btn-primary" id="rack-patch-toggle">Patchen</button>` : ""}`,
    })}
    ${rackBarsHtml(ws, { left: "" })}
    ${rackWorkHtml(ws)}`;
  const { inner } = rackWorkMount(ws);

  inner.addEventListener("click", (ev) => {
    const side = ev.target.closest("[data-pair-side]");
    const drop = ev.target.closest("[data-pair-drop]");
    if (side) {
      const [i, s] = side.dataset.pairSide.split(":");
      sides[Number(i)] = s;
      history.pushState(null, "", C.sideBySideHash(ids, { sides, patch: patchUi.on }));
      rackKeepPlace(render);
      view.querySelector(`[data-pair-side="${i}:${s}"]`)?.focus({ preventScroll: true });
    } else if (drop) {
      const keep = (_, k) => k !== Number(drop.dataset.pairDrop);
      window.location.hash = pairHashFor(ids.filter(keep), sides.filter(keep), patchUi.on);
    }
  });
  const label = names.join(" + ");
  document.getElementById("pair-add-btn")?.addEventListener("click", () => openRackPairPicker(racks[racks.length - 1], ids, sides));
  document.getElementById("pair-plug-btn")?.addEventListener("click", () => openOutletPlugDialog(ws.ctx));
  document.getElementById("pair-bulk-btn")?.addEventListener("click", () => openPatchBulkDialog(ws.ctx));
  document.getElementById("pair-numbers-btn")?.addEventListener("click", () => openCableNumbersDialog(ws.ctx));
  document.getElementById("pair-print-btn")?.addEventListener("click", () => window.print());
  document.getElementById("pair-patchlist-btn")?.addEventListener("click", () => openPatchListDialog({ rackIds: ids, title: label }));
  document.getElementById("pair-cablelabels-btn")?.addEventListener("click", () => printPatchCableLabels({ rackIds: ids, title: label }));
  // Schränke ohne Raum: das vorhandene Angebot „in einen Raum legen“, diese Schränke vorgewählt.
  document.getElementById("pair-room-btn")?.addEventListener("click", () => {
    const locationId = racks[0].location_id;
    openRoomDialog(customer.id, {
      locations: data.locations,
      racks: data.customerRacks.filter((r) => r.room_id == null),
      preselect: ids,
      name: window.dokuRackRoom.defaultRoomName(data.locations.find((l) => l.id === locationId)?.name),
      locationId,
    });
  });
  wireToolsMenu();
}

// Adresse für eine Auswahl von Schränken (auch aus dem Raum); ist es nur einer, die gewöhnliche Schrankansicht.
function pairHashFor(ids, sides, patch) {
  return ids.length === 1 ? patchViewHash("rack", ids[0], sides[0], patch) : window.dokuRackCanvas.sideBySideHash(ids, { sides, patch });
}

// „Schrank daneben“ (Schrankansicht) und „Weiteren Schrank daneben“ (diese Ansicht): Auswahl aus den Schränken
// des Kunden, Nachbarn im Raum zuerst. `ids`/`sides` = was schon gezeigt wird.
async function openRackPairPicker(rack, ids, sides) {
  let info;
  try {
    info = await api(`/api/customers/${rack.customer_id}`);
  } catch (err) {
    stackDialog.error(err.message);
    return;
  }
  const C = window.dokuRackCanvas;
  const shown = new Set(ids);
  const list = C.neighbourOrder(rack, (info.racks || []).map((r) => ({ ...r, customer_id: rack.customer_id }))).filter((r) => !shown.has(r.id));
  if (!list.length) {
    stackDialog.notice(ids.length > 1 ? "Alle Schränke dieses Kunden sind schon in der Ansicht." : "Dieser Kunde hat nur diesen einen Schrank.");
    return;
  }
  const rooms = new Map((info.rooms || []).map((r) => [r.id, r]));
  const locName = (id) => ((info.locations || []).find((l) => l.id === id) || {}).name || "";
  const where = (r) => {
    const room = r.room_id != null ? rooms.get(r.room_id) : null;
    if (room) return `${room.name}, ${(room.row_names || [])[r.room_row - 1] || `Reihe ${r.room_row}`}, Platz ${r.room_pos}`;
    return [locName(r.location_id), "ohne Raum"].filter(Boolean).join(", ");
  };
  const groups = [...new Set(list.map((r) => r.group))];
  openDialog(`
    <h2>${ids.length > 1 ? "Weiteren Schrank daneben" : "Schrank daneben"}</h2>
    <p class="muted">Zeigt die Schränke nebeneinander — zum Vergleichen und zum Patchen direkt von Anschluss zu Anschluss. Auch Schränke ohne Raum oder an einem anderen Standort.</p>
    <form id="pair-form" class="form-grid">
      <label for="pair-rack">Schrank</label>
      <select id="pair-rack" name="rack" required>
        ${groups.map((g) => `<optgroup label="${escapeHtml(g)}">${list.filter((r) => r.group === g).map((r) => `<option value="${r.id}">${escapeHtml(`${r.name} — ${where(r)}`)}</option>`).join("")}</optgroup>`).join("")}
      </select>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="pair-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Nebeneinander zeigen</button>
      </div>
    </form>`);
  document.getElementById("pair-cancel").addEventListener("click", closeDialog);
  document.getElementById("pair-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const pick = Number(new FormData(ev.target).get("rack"));
    closeDialog();
    window.location.hash = C.sideBySideHash([...ids, pick], { sides: [...sides, "front"], patch: patchUi.on });
  });
}
