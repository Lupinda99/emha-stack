// Schrank-Editor (Ansicht, Geräte, Ports, Verbindungen)
// Teil der früheren app.js (Vereinfachung Welle 3, M7): klassisches Skript im selben globalen
// Gültigkeitsbereich, in index.html direkt nach app-customers.js geladen — Reihenfolge nicht ändern.

// --- Schrank-Editor (rack elevation view) ---
let pendingPortId = null; // Startpunkt eines neuen Kabels außerhalb des Patch-Modus
let focusFirstSlotForRack = null; // gerade angelegter Schrank: Fokus auf die erste freie HE
// Per-viewer display preference (not shared data), same reasoning as the theme toggle — fine to
// keep in localStorage rather than the database.
let vlanColorMode = localStorage.getItem("doku_vlan_mode") === "1";
// Rückruf-Satz der gerade gezeigten Schrankansicht (ein Schrank, mehrere nebeneinander, Liste am Handy): neu laden, neu
// zeichnen, Patch-Modus umschalten, Anschluss anklicken. Dialoge kennen damit nur „dieselbe Ansicht noch einmal“.
let rackPatchCtx = null;
const rackReload = () => rackPatchCtx.reload();
const rackRedraw = () => rackPatchCtx.redraw();
// Rückruf, der nur wirkt, solange die Seite offen ist, auf der er entstand: Speichern dauert, und wer inzwischen weiter
// geklickt hat, soll nicht den Schrank über der neuen Seite sehen.
const whileHere = (fn) => {
  const turn = routeTurn;
  return () => (turn === routeTurn ? fn() : undefined);
};
// Vorder- oder Rückansicht (Schrank Stufe 1): steht in der Adresse (#/schrank/<id>?seite=hinten),
// renderRackEditor übernimmt sie von dort.
let rackViewSide = "front";
// 3D-Ansicht (Schrank Stufe 3): Reiter neben Vorn/Hinten, Adresse #/schrank/<id>?seite=3d[&blick=…].
// rackViewSide bleibt die zuletzt gezeigte 2D-Seite (dorthin führt „In 2D öffnen").
let rackView3d = false;

// Deterministic so the same VLAN always gets the same color across renders/devices, without
// needing to store a color anywhere.
function vlanColor(vlan) {
  const hue = (Number(vlan) * 47) % 360;
  return `hsl(${hue} 62% 37%)`;
}

function usedVlans(connections) {
  const set = new Set();
  connections.forEach((c) => {
    if (c.vlan) set.add(Number(c.vlan));
    if (c.trunk && c.tagged_vlans) {
      c.tagged_vlans
        .split(",")
        .filter(Boolean)
        .forEach((v) => set.add(Number(v)));
    }
  });
  return Array.from(set).sort((a, b) => a - b);
}

function freePortsByDevice(devices, connections) {
  return devices
    .map((d) => {
      const free = d.ports.filter((p) => !connections.some((c) => c.port_a_id === p.id || c.port_b_id === p.id));
      // Reservierte und defekte stehen mit ihrem Grund darunter, nicht unter „frei“.
      const { markOf } = window.dokuRackPatch;
      return { device: d, free: free.filter((p) => !markOf(p)), marked: free.filter((p) => markOf(p)) };
    })
    .filter((entry) => entry.device.ports.length > 0);
}

// „frei: 15 am Patchfeld, 11 am Switch“ im Seitenkopf; ein Klick zeigt, welche. Leer ohne Patchfeld und Switch.
function rackOpenPortsHtml(rackId) {
  const P = window.dokuRackPatch;
  const text = patchUi.graph ? P.openCountsText(P.openCounts(patchUi.graph, [rackId])) : "";
  return text ? `<span>frei: <button type="button" class="btn btn-ghost btn-sm" id="rack-open-ports" title="Welche Anschlüsse sind frei?">${text}</button></span>` : "";
}

function openFreePortDialog(devices, connections) {
  const { isPlanned } = window.dokuRackPatch;
  // Geräte, die noch nicht eingebaut sind, stehen hinten und zählen im Seitenkopf nicht mit.
  const entries = freePortsByDevice(devices, connections).sort((a, b) => isPlanned(a.device) - isPlanned(b.device));
  openDialog(`
    <h2>Freie Ports</h2>
    <div class="list">
      ${entries
        .map((entry) => {
          const extraBase = window.dokuRackLibrary.EXTRA_BASE;
          const RMf = window.dokuRackModel;
          const rj45 = entry.free.filter((p) => p.kind !== "sfp" && p.kind !== "power" && p.port_number < extraBase).map((p) => RMf.portShort(p, entry.device));
          const extra = entry.free.filter((p) => p.port_number >= extraBase);
          const sfp = entry.free.filter((p) => p.kind === "sfp");
          const power = entry.free.filter((p) => p.kind === "power");
          const parts = [];
          if (rj45.length) parts.push(`${rj45.length} frei: ${escapeHtml(rj45.join(", "))}`);
          else if (entry.device.port_count > 0) parts.push("keine RJ45 frei");
          const named = (list) => escapeHtml(list.map((p) => RMf.portShort(p, entry.device)).join(", "));
          if (sfp.length) parts.push(`${sfp.length} SFP frei: ${named(sfp)}`);
          if (power.length) parts.push(`${power.length} Stromanschl. frei: ${named(power)}`);
          if (extra.length) parts.push(`Sonderanschlüsse frei: ${named(extra)}`);
          if (!parts.length) parts.push("nichts frei");
          const marks = entry.marked.map((p) => `${RMf.portDisplay(p, entry.device)} ${window.dokuRackPatch.markText(p)}`);
          return `<div class="list-row">
            <div>
              <div class="name">${escapeHtml(entry.device.name)}${isPlanned(entry.device) ? ` ${rackPlanTagHtml(true)}` : ""}</div>
              <div class="meta">${parts.join(" · ")}</div>
              ${isPlanned(entry.device) ? `<div class="meta">Noch nicht eingebaut, zählt oben nicht mit.</div>` : ""}
              ${marks.length ? `<div class="meta">${escapeHtml(marks.join(" · "))}</div>` : ""}
            </div>
          </div>`;
        })
        .join("") || `<p class="muted">Keine Geräte mit Ports in diesem Schrank.</p>`}
    </div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="fp-close">Schließen</button></div>
  `);
  document.getElementById("fp-close").addEventListener("click", closeDialog);
}

// Anschlüsse eines Geräts der anderen Seite, die zur gezeigten Seite zeigen, aber hinter einem Gerät dieser Seite
// auf derselben HE liegen (z. B. Netzteil eines vorn eingebauten Servers, hinten verdeckt von der Steckdosenleiste):
// als Liste, aus der man den Anschluss wie am Gerät anklickt (Verbindung ansehen bzw. als Startpunkt wählen).
function openCoveredPortsDialog(ghost, ports, connections, ctx) {
  const RM = window.dokuRackModel;
  const sideWord = RM.SIDE_LABELS[RM.sideOf(ghost)];
  const started = patchUi.on ? !!(patchUi.pending || patchUi.moving) : pendingPortId !== null;
  openDialog(`
    <h2>Anschlüsse von „${escapeHtml(ghost.name)}“</h2>
    <p class="muted">${escapeHtml(ghost.name)} ist ${sideWord} eingebaut; diese Anschlüsse liegen hinter einem Gerät auf derselben Höheneinheit.</p>
    <div class="list">
      ${ports
        .map((p) => {
          const conn = connectionForPort(connections, p.id);
          const state = conn ? `verbunden${rackPeerText(p.id) ? " → " + escapeHtml(rackPeerText(p.id)) : ""}` : p.id === pendingPortId ? "Startpunkt gewählt" : "frei";
          const action = conn ? "Verbindung ansehen" : meState.canWrite ? (started ? "Hier verbinden" : "Als Startpunkt wählen") : "";
          const shown = RM.portDisplay(p, ghost);
          return `<div class="list-row"><div><div class="name">${escapeHtml(shown)}${p.label && p.label !== shown ? ` <span class="muted">(${escapeHtml(p.label)})</span>` : ""}</div><div class="meta">${state}</div></div>
            ${action ? `<button type="button" class="btn btn-secondary btn-sm" data-covered-port="${p.id}">${action}</button>` : ""}</div>`;
        })
        .join("")}
    </div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="cp-close">Schließen</button></div>
  `);
  document.getElementById("cp-close").addEventListener("click", closeDialog);
  document.querySelectorAll("[data-covered-port]").forEach((btn) =>
    btn.addEventListener("click", () => {
      closeDialog();
      ctx.clickPort(Number(btn.dataset.coveredPort));
    })
  );
}

function openQrDialog(rack) {
  openDialog(`
    <h2>QR-Code · ${escapeHtml(rack.name)}</h2>
    <p class="muted">Zum Ausdrucken und am Schrank anbringen — führt direkt zu dieser Ansicht.</p>
    <div class="qr-dialog-body">
      <img src="/api/racks/${rack.id}/qrcode.svg" alt="QR-Code für ${escapeHtml(rack.name)}" width="176" height="176">
    </div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="qr-close">Schließen</button></div>
  `);
  document.getElementById("qr-close").addEventListener("click", closeDialog);
}

function openRackPhotosDialog(rack) {
  openDialog(`
    <h2>Fotos &amp; Dateien · ${escapeHtml(rack.name)}</h2>
    <p class="muted">Für Übersichtsfotos des ganzen Schranks — für einzelne Geräte "Gerät bearbeiten" verwenden.</p>
    <div id="rack-attachments"></div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="rack-photos-close">Schließen</button></div>
  `);
  document.getElementById("rack-photos-close").addEventListener("click", closeDialog);
  mountAttachments(document.getElementById("rack-attachments"), {
    urlPrefix: "racks",
    id: rack.id,
    canWrite: meState.canWrite,
    // Hier ist wirklich ein Foto gemeint — nur an diesen beiden Stellen (Schrank und Rack-Gerät)
    // wird das Auswahlfeld auf Bilder und PDF verengt, überall sonst gilt kein Filter.
    accept: ATTACHMENT_ACCEPT_PHOTOS,
  });
}

// `onSaved` lets the caller decide what to redraw — the Schränke page redraws itself, the
// Kunden-Dashboard redraws itself; without it, saving a Standort from the dashboard would silently
// swap the page underneath you for the rack list.
function openLocationDialog(customerId, loc, onSaved) {
  const isEdit = !!loc;
  openDialog(`
    <h2>${isEdit ? "Standort bearbeiten" : "Neuer Standort"}</h2>
    <form id="location-form">
      <div class="form-grid">
        <div class="field">
          <label for="loc-name">Name</label>
          <input id="loc-name" name="name" type="text" required autofocus placeholder="z.B. Hauptstandort, Filiale Nord" value="${escapeHtml(
            loc?.name || ""
          )}">
        </div>
        <div class="field">
          <label for="loc-street">Straße</label>
          <input id="loc-street" name="street" type="text" autocomplete="off" maxlength="200" value="${escapeHtml(loc?.street || "")}">
        </div>
        <div class="field">
          <label for="loc-zip">PLZ</label>
          <input id="loc-zip" name="zip" type="text" inputmode="numeric" autocomplete="off" maxlength="20" value="${escapeHtml(loc?.zip || "")}">
        </div>
        <div class="field">
          <label for="loc-city">Ort</label>
          <input id="loc-city" name="city" type="text" autocomplete="off" maxlength="120" value="${escapeHtml(loc?.city || "")}">
        </div>
        <div class="field">
          <label for="loc-workplaces">Arbeitsplätze ca.</label>
          <input id="loc-workplaces" name="workplaces" type="number" min="0" max="100000" step="1" value="${loc?.workplaces ?? ""}">
        </div>
        <div class="field">
          <label for="loc-access">Zugang / Schlüssel</label>
          <input id="loc-access" name="access_notes" type="text" autocomplete="off" maxlength="2000" placeholder="z.B. Schlüssel beim Empfang" value="${escapeHtml(loc?.access_notes || "")}">
        </div>
      </div>
      <label for="loc-notes">Notizen</label>
      <textarea id="loc-notes" name="notes" rows="2">${escapeHtml(loc?.notes || "")}</textarea>
      <div id="loc-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="loc-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">${isEdit ? "Speichern" : "Anlegen"}</button>
      </div>
    </form>
  `);
  document.getElementById("loc-cancel").addEventListener("click", closeDialog);
  document.getElementById("location-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    try {
      const body = JSON.stringify(Object.fromEntries(["name", "notes", "street", "zip", "city", "workplaces", "access_notes"].map((k) => [k, fd.get(k)])));
      if (isEdit) await api(`/api/locations/${loc.id}`, { method: "PATCH", body });
      else await api(`/api/customers/${customerId}/locations`, { method: "POST", body });
      closeDialog();
      if (onSaved) onSaved();
      else route();
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("loc-error")), err.message);
    }
  });
}

// Der Standort steht seit Runde 3 mit im Dialog (Spec §5.6). `GET /api/racks/:id` liefert ihn
// nicht mit, deshalb kommen Standortliste UND die aktuelle Zuordnung dieses Schranks aus der
// Kundenantwort. Die wird NACHgeladen, nicht vorher abgewartet: Name und Höhe sind das, wofür
// der Dialog meistens geöffnet wird, und die sollen nicht auf eine zweite Abfrage warten. Bis
// die Liste da ist, steht an ihrer Stelle ein Hinweis; wird nichts daraus, sagt er das auch.
function openEditRackDialog(rack) {
  openDialog(`
    <h2>Schrank bearbeiten</h2>
    <form id="rack-edit-form">
      <label for="re-name">Name / Standort im Gebäude</label>
      <input id="re-name" name="name" type="text" required autofocus value="${escapeHtml(rack.name)}">
      <div id="re-location-slot"><p class="hint" role="status">Lädt Standorte …</p></div>
      <label for="re-height">Höhe (HE)</label>
      <input id="re-height" name="height_u" type="number" min="1" max="60" value="${rack.height_u}" required>
      <label for="re-depth">Innentiefe in mm <span class="muted">(optional)</span></label>
      <input id="re-depth" name="depth_mm" type="number" min="100" max="2000" step="1" value="${rack.depth_mm ?? ""}" aria-describedby="re-depth-hint">
      <span class="hint" id="re-depth-hint">Damit prüft die Ansicht, ob ein Gerät vorn und eines hinten auf derselben HE hintereinander passen.</span>
      <label for="re-check">Vor Ort prüfen</label>
      ${rackCheckIntervalSelectHtml("re-check", rack.check_months || null)}
      <span class="hint">Mit Abstand steht die nächste Prüfung unter „Fristen“, mit Erinnerung vorher.</span>
      <div id="re-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="re-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
  `);
  document.getElementById("re-cancel").addEventListener("click", closeDialog);
  fillRackLocationSelect(rack);
  document.getElementById("rack-edit-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    try {
      // Ist die Liste noch nicht da (oder gab es keine), steht kein Auswahlfeld im Formular —
      // dann wird `location_id` nicht mitgeschickt und der Server lässt den Standort, wie er ist.
      const body = { name: fd.get("name"), height_u: fd.get("height_u"), depth_mm: fd.get("depth_mm"), check_months: rackCheckIntervalValue(document.getElementById("re-check")) };
      if (fd.get("location_id") !== null) body.location_id = fd.get("location_id");
      await api(`/api/racks/${rack.id}`, { method: "PATCH", body: JSON.stringify(body) });
      closeDialog();
      rackReload();
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("re-error")), err.message);
    }
  });
}

// Zweiter Schritt von openEditRackDialog: Standortliste holen und an die Stelle des Hinweises
// setzen. Nach dem `await` wird die Stelle neu gesucht — der Dialog kann inzwischen geschlossen
// oder ein anderer geöffnet worden sein, und dann gehört das Ergebnis nicht mehr dorthin.
async function fillRackLocationSelect(rack) {
  let locations = [];
  let currentLocationId = null;
  try {
    const data = await api(`/api/customers/${rack.customer_id}`);
    locations = data.locations || [];
    const own = (data.racks || []).find((r) => r.id === rack.id);
    currentLocationId = own ? own.location_id : null;
  } catch {
    const failSlot = document.getElementById("re-location-slot");
    if (failSlot) failSlot.innerHTML = `<div class="field-error">Standorte konnten nicht geladen werden.</div>`;
    return;
  }
  const slot = document.getElementById("re-location-slot");
  if (!slot) return;
  if (locations.length === 0) {
    slot.innerHTML = "";
    return;
  }
  slot.innerHTML = `<label for="re-location">Standort</label>
    <select id="re-location" name="location_id">
      ${locations
        .map((l) => `<option value="${l.id}" ${l.id === currentLocationId ? "selected" : ""}>${escapeHtml(l.name)}</option>`)
        .join("")}
    </select>`;
}

// Was eine Schrankansicht über den Schrank hinaus braucht, je Kunde: VLAN-Liste, Gegenstellen mit Namen statt „anderer
// Schrank" (die Schrankantwort kennt nur Port-Kennungen; Index in rack-tools.js), Wege, Dosen und Rückseiten der
// Patchfelder (racks-patch-ui.js).
async function loadRackSurroundings(customerId) {
  const turn = routeTurn;
  const [vlans, conns] = await Promise.all([
    api(`/api/customers/${customerId}/vlans`),
    api(`/api/customers/${customerId}/connections`).catch(() => ({ connections: [] })),
    patchLoadGraph(customerId),
  ]);
  if (turn !== routeTurn) return; // inzwischen ist eine andere Seite offen — deren Daten bleiben
  rackVlansCache = vlans.items;
  buildRackPeerIndex(conns.connections);
}

// `openDeviceId` (Deep-Link `#/schrank/<id>?geraet=<geräte-id>`): ein Schrankgerät hat keinen
// eigenen Datensatz wie die Geräte der IT-Doku — „Bearbeiten" aus der Geräteakte führt deshalb in
// den Schrank und öffnet dort gleich den Bearbeiten-Dialog dieses Geräts (ohne Schreibrecht nur den
// Schrank).
// `side` ('front'|'rear') kommt aus der Adresse (?seite=hinten); fehlt es (Neuladen nach dem
// Speichern), bleibt die gerade gezeigte Seite.
async function renderRackEditor(rackId, { openDeviceId = null, side, view3d, wayPortId = null, quiet = false } = {}) {
  const turn = routeTurn;
  if (side === "front" || side === "rear") {
    rackViewSide = side;
    rackView3d = false;
  } else if (side === "3d") {
    rackView3d = true;
    if (view3d !== undefined) rack3dViewKey = rack3dViewFrom(view3d);
  }
  // quiet (nach einer Änderung): kein Ladebild dazwischen, die Seite bleibt, wo sie war.
  if (!quiet) {
    rackSelectedCableId = null;
    rackImpactId = null;
    view.innerHTML = loadingHtml("Lädt Schrank …");
  }
  const [{ rack, devices, connections: cables, room, swaps, check }, { templates }] = await Promise.all([
    api(`/api/racks/${rackId}`),
    api("/api/device-templates"),
    rackCheck.on ? loadRackCheck(rackId) : null,
  ]);
  const connections = window.dokuRackPatch.withOutsideEnds(cables);
  if (turn !== routeTurn) return; // vor dem Nachladen: sonst landen die Kabel dieses Kunden auf der Seite eines anderen
  await loadRackSurroundings(rack.customer_id);
  if (turn !== routeTurn) return; // inzwischen ist eine andere Seite offen
  // Raum (2026-12-20): Brotkrumen Kunde › Raum › Schrank und Nachbarschränke (racks-room-ui.js).
  rackRoomContext = room || null;
  rackSwaps = (swaps || []).map((s) => ({ ...s, rack_id: rack.id }));
  rackCheck.summary = check || null;
  window.opsAssistantContext = { customerId: rack.customer_id, rackId: rack.id };
  // Sprung auf einen Weg (?weg=<port-id>): die Seite zeigen, auf der dieser Port liegt.
  const wayHit = wayPortId ? findPort(devices, wayPortId) : null;
  if (wayHit && side === undefined) {
    rackViewSide = window.dokuRackLibrary.portRackFace(wayHit.device, wayHit.port);
    rackView3d = false;
  }
  // Deep-Link auf ein hinten eingebautes Gerät: gleich die Rückseite zeigen.
  if (openDeviceId) {
    const target = devices.find((d) => String(d.id) === String(openDeviceId));
    if (target) {
      rackViewSide = window.dokuRackModel.sideOf(target);
      rackView3d = false;
    }
  }
  const render = () => renderRackView(rack, devices, connections, templates);
  if (quiet) rackKeepPlace(render);
  else render();
  if (wayHit) view.querySelector(`.port[data-port-id="${wayHit.port.id}"]`)?.scrollIntoView({ block: "center" });
  if (focusFirstSlotForRack === rack.id) {
    focusFirstSlotForRack = null;
    view.querySelector('.rack-slot[tabindex="0"]')?.focus({ preventScroll: true });
  } else if (openDeviceId && meState.canWrite) {
    const device = devices.find((d) => String(d.id) === String(openDeviceId));
    if (device) openEditDeviceDialog(device, rack);
  }
}

// „In 2D öffnen" aus der 3D-Ansicht: zur Seite des Geräts (bzw. des Kabelendes) wechseln, Gerät oder Port
// in den Blick holen und fokussieren. Bearbeitet wird dort wie gewohnt.
function rackShowIn2d(sel, rack, devices, connections, templates) {
  if (!sel) return;
  const RM = window.dokuRackModel;
  let device = null;
  let port = null;
  if (sel.type === "device") device = devices.find((d) => d.id === sel.id) || null;
  else {
    const c = connections.find((x) => x.id === sel.id);
    if (!c) return;
    const local = findPort(devices, c.port_a_id) ? c.port_a_id : c.port_b_id;
    device = devices.find((d) => d.ports.some((p) => p.id === local)) || null;
    port = device ? device.ports.find((p) => p.id === local) : null;
    rackSelectedCableId = sel.id;
    rackSelectedAtPort = false;
  }
  if (!device) return;
  rackView3d = false;
  rackViewSide = port ? window.dokuRackLibrary.portRackFace(device, port) : RM.sideOf(device);
  history.pushState(null, "", patchViewHash("rack", rack.id, rackViewSide, patchUi.on));
  renderRackView(rack, devices, connections, templates);
  const target = port ? view.querySelector(`.port[data-port-id="${port.id}"]`) : view.querySelector(`.device-more-btn[data-device-id="${device.id}"]`) || view.querySelector(`.device[data-device-id="${device.id}"]`);
  if (target) {
    target.scrollIntoView({ block: "center" });
    if (typeof target.focus === "function") target.focus({ preventScroll: true });
  }
}

function connectionForPort(connections, portId) {
  return connections.find((c) => c.port_a_id === portId || c.port_b_id === portId) || null;
}

function findPort(devices, portId) {
  for (const d of devices) {
    const p = d.ports.find((p) => p.id === portId);
    if (p) return { port: p, device: d };
  }
  return null;
}

// --- Arbeitsfläche der Schrankansicht -----------------------------------------------------------------------------------
//
// Gleicher Aufbau für einen Schrank und für mehrere nebeneinander (racks-pair-ui.js): oben eine klebende Leiste (Ansicht,
// Kabel-Schalter, Größe) mit der schmalen Zeile für den laufenden Schritt, darunter links die Fläche (racks-stage-ui.js),
// rechts am Rand die Kabelübersicht (racks-side-ui.js). `ws` = { units, devices, connections, customerId, ctx }.

// Rückrufe einer Arbeitsfläche. reload = Daten neu holen (die Seite bleibt, wo sie war), render = mit denselben Daten ganz
// neu zeichnen, hash(on) = Adresse mit bzw. ohne Patch-Modus.
function rackWorkCtx(ws, { reload, render, hash }) {
  rackSide.tight = rackSideTight(ws.units.length > 1);
  const ctx = {
    rackIds: ws.units.map((x) => x.rack.id),
    reload: whileHere(reload),
    render: whileHere(render),
    redraw: whileHere(() => rackWorkSync(ws)),
    setMode: (on) => {
      patchModeSet(on);
      if (on) rackCheck.on = false; // die Prüfung bleibt offen, „Weiter prüfen“ steht über dem Schrank
      else {
        patchUi.pending = null;
        patchUi.moving = null;
      }
      patchUi.status = "";
      patchUi.filterFree = false;
      patchUi.filterPurpose = "";
      pendingPortId = null;
      history.pushState(null, "", hash(on));
      rackKeepPlace(render);
      // Den Knopf „Patchen“ gibt es im Patch-Modus nicht: dort steht der Fokus auf seinem Gegenstück „Fertig“.
      (on ? view.querySelector("[data-patch-off]") : document.getElementById("rack-patch-toggle"))?.focus({ preventScroll: true });
    },
    anchorFor: (id) => view.querySelector(`.rack-stage .port[data-port-id="${id}"]`),
    focusPort: (id) => ctx.anchorFor(id)?.focus({ preventScroll: true }),
    clickPort: (id) => (rackCheck.on ? rackCheckPort(id, ws) : patchUi.on ? patchClick(id, ctx) : onPortClick(id, ws)),
    // Kabel an genau diesem Anschluss beginnen, auch wenn er reserviert ist (racks-marks-ui.js hat es schon gesagt).
    beginCable: (id) => {
      if (patchUi.on) return patchBegin(id, ctx, { reservedOk: true });
      pendingPortId = id;
      rackRedraw();
    },
    openDetails: (id) => onPortClick(id, ws),
  };
  return ctx;
}

// Neu zeichnen, ohne dass etwas springt: Bildlauf der Seite, der Kabelübersicht bzw. Prüfliste und der Fläche, Fokus am Anschluss.
const RACK_LISTS = "[data-side-list], [data-check-list]";
function rackKeepPlace(render) {
  const pageTop = window.scrollY;
  const listTop = view.querySelector(RACK_LISTS)?.scrollTop || 0;
  const stageLeft = view.querySelector(".rack-stage")?.scrollLeft || 0;
  const port = document.activeElement?.closest?.(".rack-stage .port")?.dataset.portId;
  render();
  const list = view.querySelector(RACK_LISTS);
  if (list) list.scrollTop = listTop;
  const stage = view.querySelector(".rack-stage");
  if (stage) stage.scrollLeft = stageLeft;
  window.scrollTo(0, pageTop);
  if (port) view.querySelector(`.rack-stage .port[data-port-id="${port}"]`)?.focus({ preventScroll: true });
}

// Laufender Schritt. Im Patch-Modus eine feste Zeile unter der Leiste. Sonst gibt es sie nur, solange ein Startpunkt gewählt
// ist, und zwar unten schwebend — in der Leiste schöbe sie den Schrank beim ersten Klick unter dem Zeiger weg.
function rackStripHtml(ws) {
  if (patchUi.on) return patchStripHtml(ws.ctx.rackIds);
  const start = pendingPortId !== null ? findPort(ws.devices, pendingPortId) : null;
  if (!start) return "";
  return `<div class="patch-strip is-floating" role="group" aria-label="Neues Kabel">
    <p class="patch-status" role="status" aria-live="polite"><span class="patch-step">Von</span> <strong>${escapeHtml(start.device.name)}, ${escapeHtml(window.dokuRackModel.portDisplay(start.port, start.device))}</strong> <span>→ jetzt den zweiten Anschluss anklicken</span></p>
    <div class="cluster">
      <button type="button" class="btn btn-ghost btn-sm" data-strip-cross title="Zweiten Anschluss in einem anderen Schrank wählen">In anderem Schrank …</button>
      ${rackOutsideButtonHtml(pendingPortId)}
      <button type="button" class="btn btn-ghost btn-sm" data-strip-mark title="Diesen Anschluss reservieren oder als defekt markieren">Markieren …</button>
      <button type="button" class="btn btn-secondary btn-sm" data-strip-cancel title="Esc">Abbrechen</button>
    </div>
  </div>`;
}

// Zeilen zwischen Leiste und Schrank: gezeigter Weg, vorbereiteter oder eben ausgeführter Tausch, laufende Prüfung, „Was hängt
// daran?“.
const rackNoticeBarsHtml = (rackIds) => patchPathBarHtml() + rackSwapBarHtml(rackIds) + rackCheckBarHtml(rackIds) + rackImpactBarHtml();
function wireRackNoticeBars(container, ctx) {
  patchWirePathBar(container, ctx.redraw);
  wireRackSwapBar(container, ctx);
  wireRackImpactBar(container, ctx);
}

function rackBarsHtml(ws, { left, in3d = false }) {
  // „VLAN-Farben“ nur, wo es VLANs einzufärben gibt.
  const vlan = usedVlans(ws.connections).length
    ? `<button type="button" class="chip" id="vlan-mode-btn" aria-pressed="${vlanColorMode}" title="Belegte Anschlüsse nach VLAN einfärben">VLAN-Farben</button>`
    : "";
  return `<div class="rack-bars no-print">
    <div class="rack-toolbar">
      ${left}
      ${rackCableLegendHtml(ws.connections)}
      ${in3d ? "" : `${vlan}${rackPlannedChipHtml(ws.connections)}
      <div class="rack-toolbar-end">${rackZoomToolsHtml(ws.units.length > 1)}${rackCheck.on ? "" : rackSideToggleHtml()}</div>`}
    </div>
    ${in3d ? "" : `<div data-rack-strip>${rackStripHtml(ws)}</div>`}
    <div data-rack-path>${rackNoticeBarsHtml(ws.ctx.rackIds)}</div>
  </div>`;
}

function rackWorkHtml(ws) {
  return `<div class="rack-work${ws.units.length > 1 ? " is-many" : ""}${patchUi.on ? " is-patching" : ""}${rackCheck.on ? " is-checking" : rackSideVisible() ? "" : " is-side-hidden"}">
    <div class="rack-stage" data-rack-stage></div>
    ${rackCheck.on ? rackCheckSideHtml(ws) : rackSideHtml(ws)}
  </div>`;
}

// Leiste, Kabelübersicht und Fläche nach dem Einsetzen verdrahten. Rückgabe: die Fläche (racks-stage-ui.js).
function rackWorkMount(ws) {
  const { ctx } = ws;
  rackPatchCtx = ctx;
  patchUi.ctx = patchUi.on ? ctx : null;
  rackBarsWatch();
  const stage = rackStageMount(view.querySelector("[data-rack-stage]"), ws);
  ws.onSelect = (id, { scroll }) => {
    rackStageWires(stage);
    if (scroll && id != null) rackStageReveal(stage, id);
  };
  if (rackCheck.on) wireRackCheckList(view, ws);
  else rackSideWire(view);
  if (patchUi.on) patchWireBar(view.querySelector("#rack-side"), ctx);
  rackStripWire(ws);
  wireRackZoomTools(view, stage);
  wireRackSideToggle(view, () => {
    rackWorkSync(ws);
    stage.draw();
  });
  wireRackCableLegend(view, () => stage.draw());
  document.getElementById("vlan-mode-btn")?.addEventListener("click", (ev) => {
    vlanColorMode = !vlanColorMode;
    localStorage.setItem("doku_vlan_mode", vlanColorMode ? "1" : "0");
    ev.currentTarget.setAttribute("aria-pressed", String(vlanColorMode));
    rackSideVlanSync();
    stage.draw();
  });
  document.getElementById("rack-patch-toggle")?.addEventListener("click", () => ctx.setMode(true));
  return stage;
}

function rackStripWire(ws) {
  wireRackNoticeBars(view.querySelector("[data-rack-path]"), ws.ctx);
  const strip = view.querySelector("[data-rack-strip]");
  if (!strip) return;
  if (patchUi.on) patchWireBar(strip, ws.ctx);
  strip.querySelector("[data-patch-show-next]")?.addEventListener("click", () => view.querySelector("[data-rack-side-toggle]")?.click());
  strip.querySelector("[data-strip-cancel]")?.addEventListener("click", rackPendingCancel);
  strip.querySelector("[data-strip-mark]")?.addEventListener("click", () => {
    const start = findPort(ws.devices, pendingPortId);
    rackPendingCancel();
    if (start) openPortMarksDialog(start.device.id, ws.ctx, { portIds: [start.port.id] });
  });
  if (!patchUi.on) strip.querySelector("[data-rack-outside]")?.addEventListener("click", () => openRackOutsideDialog(pendingPortId, ws.ctx));
  strip.querySelector("[data-strip-cross]")?.addEventListener("click", () => {
    const startId = pendingPortId;
    openRackTargetPicker(ws.customerId, {
      excludePortId: startId,
      onPick: (targetPortId, targetText) => openCreateConnectionDialog(ws, startId, targetPortId, targetText),
    });
  });
}

// Nur der Zustand hat sich geändert (Startpunkt, Meldung, Weg, Filter): Zeile, Wegleiste und Anschlüsse nachziehen. Die Fläche
// wird nicht neu gebaut — Zeiger, Fokus und Bildlauf bleiben.
function rackWorkSync(ws) {
  const strip = view.querySelector("[data-rack-strip]");
  if (strip) strip.innerHTML = rackStripHtml(ws);
  const path = view.querySelector("[data-rack-path]");
  if (path) path.innerHTML = rackNoticeBarsHtml(ws.ctx.rackIds);
  rackStripWire(ws);
  rackBarsSync();
  if (rackStage && rackStage.host.isConnected) rackStageState(rackStage);
}

function rackPendingCancel() {
  pendingPortId = null;
  rackRedraw();
}

// Esc: erst einen vorgemerkten Startpunkt verwerfen (im Patch-Modus macht das racks-patch-ui.js), dann die Auswahl eines
// Kabels aufheben. Einmal angemeldet; wirkt nur, solange eine Schrankansicht offen ist.
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape" || ev.defaultPrevented || !view.querySelector("#rack-side") || document.querySelector(".overlay .dialog-card, dialog[open], .port-popover")) return;
  if (!patchUi.on && pendingPortId !== null) rackPendingCancel();
  else if (rackSelectedCableId !== null && !patchUi.pending && !patchUi.moving) rackSelectCable(null);
});

// Das Überfallmenü eines Geräts (⋯, Rechtsklick), mit ausgeschriebenen Beschriftungen statt Kürzeln.
function rackDeviceMenuItems(m, device, ws) {
  const { rack, devices } = m;
  const M = window.dokuRackModel;
  const items = [];
  // Anschlüsse eines Geräts der anderen Seite, die dieses Gerät auf derselben HE verdeckt (Rückansicht: Netzteile)
  for (const g of m.shown.includes(device) ? [...m.ghosts, ...m.ghostDesks] : []) {
    // Ein Tischgerät nimmt die Höhe seines Fachbodens ein.
    if (!M.overlapsU(devices.find((d) => d.id === g.shelf_id) || g, device)) continue;
    const ids = new Set(m.facing(g).map((pl) => pl.portId));
    const hiddenPorts = g.ports.filter((p) => ids.has(p.id));
    if (hiddenPorts.length) items.push({ label: `Anschlüsse von „${g.name}“ (${M.SIDE_LABELS[M.sideOf(g)]} eingebaut) …`, onClick: () => openCoveredPortsDialog(g, hiddenPorts, ws.connections, ws.ctx) });
  }
  items.push(...rackPlanMenuItems(device, ws.ctx));
  if (meState.canWrite) items.push({ label: "Gerät bearbeiten", onClick: () => openEditDeviceDialog(device, rack) });
  if (meState.canWrite && window.dokuRackShelf.isDesk(device)) {
    items.push({ label: "Auf Fachboden umstellen …", onClick: () => openDeskMoveDialog(device, rack, devices) });
  }
  if (meState.canWrite && window.dokuRackShelf.isShelf(device)) {
    items.push({ label: "Tischgerät auf diesen Boden stellen …", onClick: () => openRackQuickAdd(rack, devices, { shelfId: device.id, side: m.side, onDone: rackReload }) });
  }
  items.push(...rackSwapMenuItems(device, rack, devices, ws));
  if (device.ports.length > 0 && !device.planned) items.push({ label: "Was hängt daran? …", onClick: () => openRackImpactDialog(device.id, ws.ctx) });
  if (device.ports.length > 0) items.push({ label: "Patchliste drucken", onClick: () => printRackPatchlist(device.id) });
  if (meState.canWrite && device.type === "patchpanel" && device.ports.length > 0) {
    items.push({ label: "Dosen und Rückseite …", onClick: () => openPatchOutletDialog(device.id, ws.ctx) });
  }
  if (meState.canWrite && device.ports.length > 0) items.push({ label: "Anschlüsse markieren …", onClick: () => openPortMarksDialog(device.id, ws.ctx) });
  if (device.inventory) items.push({ label: "Inventar öffnen", href: `#/kunden/${rack.customer_id}/geraete/${device.inventory.id}` });
  items.push({ label: "Asset-Label drucken (QR)", onClick: () => printDeviceLabel(device.id) });
  if (patchMayDelete()) items.push({ label: "Gerät löschen", danger: true, onClick: () => deleteRackDevice(device, devices) });
  return items;
}

async function deleteRackDevice(device, devices) {
  // Fachboden mit Geräten: die Rückfrage nennt sie, dann gehen sie mit (einzeln wiederherstellbar).
  const onShelf = devices.filter((d) => d.shelf_id === device.id);
  const question = onShelf.length
    ? `Auf dem Fachboden „${device.name}“ stehen ${onShelf.length === 1 ? "ein Gerät" : `${onShelf.length} Geräte`}: ${onShelf.map((d) => `„${d.name}“`).join(", ")}. Boden samt ${onShelf.length === 1 ? "diesem Gerät" : "diesen Geräten"}, Ports und Verbindungen in den Papierkorb legen? Alles lässt sich 30 Tage lang wiederherstellen (erst den Boden, dann die Geräte).`
    : `„${device.name}“ samt Ports und Verbindungen in den Papierkorb legen? Es lässt sich 30 Tage lang wiederherstellen.`;
  if (!await stackDialog.confirm(question, onShelf.length ? { title: "Fachboden ausbauen", confirmLabel: "Samt Geräten in den Papierkorb" } : undefined)) return;
  try {
    await api(`/api/devices/${device.id}${onShelf.length ? "?samt_geraeten=1" : ""}`, { method: "DELETE" });
    showTrashToast();
    await rackReload();
  } catch (err) {
    stackDialog.error(err.message);
  }
}

// Patchen am Handy (2026-12-22, racks-patch-mobile-ui.js): unter 640 px zeigt der Patch-Modus Listen statt der
// Zeichnung — Geräte des Schranks (oder der Schränke nebeneinander), dann die Anschlüsse eines Geräts mit Nummer, Zustand
// und Weg. Gesteckt wird über dieselben Funktionen wie am Rechner; über 640 px wird diese Funktion nie aufgerufen.
function renderRackPatchMobile(ws, { crumbs, title }) {
  pendingPortId = null;
  const { ctx } = ws;
  // Liste statt Fläche: ein belegter Anschluss öffnet den Dialog (kein Fenster am Anschluss), jeder Schritt zeichnet neu.
  ctx.anchorFor = null;
  ctx.redraw = ctx.render;
  ctx.focusPort = (id) => view.querySelector(`[data-pm-port="${id}"]`)?.focus({ preventScroll: true });
  rackPatchCtx = ctx;
  patchUi.ctx = ctx;
  const headHtml = pageHeadHtml({
    crumbs, title,
    intro: meState.canWrite ? "Patchen: Anschlüsse als Liste." : "Anschlüsse als Liste.",
    cls: "patch-m-head",
    actionsCls: "no-print",
    actions: `<button type="button" class="btn btn-primary" data-patch-off>${meState.canWrite ? "Fertig" : "Zur Schrankansicht"}</button>`,
  });
  renderPatchMobile(view, ws.units.map((x) => x.rack), ctx, headHtml);
}

function renderRackView(rack, devices, connections, templates) {
  rack3dClose();
  const RM = window.dokuRackModel;
  // Vorder-/Rückansicht (Stufe 1): voll gezeichnet werden die Geräte der gezeigten Seite, die der anderen Seite nur
  // angedeutet — mit den Ports, die zu dieser Seite zeigen (racks-stage-ui.js).
  const side = rackViewSide;
  const ws = { units: [{ rack, devices, side }], devices, connections, customerId: rack.customer_id };
  const render = () => renderRackView(rack, devices, connections, templates);
  ws.ctx = rackWorkCtx(ws, {
    render,
    reload: () => renderRackEditor(rack.id, { quiet: true }),
    hash: (on) => patchViewHash("rack", rack.id, rackView3d ? "3d" : rackViewSide, on),
  });
  setHeaderPath([rack.customer_name, `#/kunden/${rack.customer_id}`], rack.name);
  const crumbs = rackCrumbs(rack, rackRoomContext);
  if (patchUi.on && !rackView3d && patchMobileNarrow()) return renderRackPatchMobile(ws, { crumbs, title: rack.name });
  if (rackView3d) rackCheck.on = false; // geprüft wird an der Zeichnung oder an der Liste
  const checking = rackCheck.on;
  if (checking && patchMobileNarrow()) return renderRackCheckMobile(ws, { crumbs, title: rack.name });
  // Belegte HE: eine HE zählt, sobald vorn ODER hinten etwas steckt (gemeinsame Zählung, racks-model.js).
  const usedU = RM.usedUnits(devices);
  const plannedU = RM.plannedUnits(devices);
  const patching = patchUi.on && !rackView3d;

  view.innerHTML = `
    ${rackView3d || patching || checking ? "" : rackSkipHtml(rack, devices, side)}
    ${pageHeadHtml({
      crumbs,
      title: rack.name,
      cls: "rack-head",
      lineHtml: placeStarHtml("rack", rack.id),
      statusHtml: checking
        ? "<span>Prüfung vor Ort: Anschluss anklicken oder rechts antippen, was mit der Doku übereinstimmt und was abweicht.</span>"
        : `<span>${usedU} von ${rack.height_u} HE belegt${plannedU ? `, ${plannedU} geplant` : ""}</span>${rackOpenPortsHtml(rack.id)}${rackPlanStatusHtml([rack.id])}${rackCheckStatusHtml(rack.id)}${rackNeighboursHtml(rack, rackRoomContext)}`,
      actionsCls: "no-print",
      actions: checking ? rackCheckActionsHtml(devices) : `
        ${toolsMenuHtml([
          { label: "Freien Port finden", id: "free-port-btn" },
          ...(meState.canWrite ? [{ label: "Dose anschließen …", id: "rack-plug-btn" }, { label: "Viele Kabel stecken (Anklicken oder CSV) …", id: "rack-bulk-btn" }] : []),
          ...(meState.canWrite ? [{ label: "Kabel nummerieren …", id: "rack-numbers-btn" }] : []),
          { label: "Planung: Liste zum Abhaken", href: rackPlanHref(rack.id) },
          { label: "Patchliste dieses Schranks …", id: "rack-patchlist-btn" },
          { label: "Dosenliste des Kunden …", id: "rack-outlets-btn" },
          { group: "Drucken" },
          { label: "Ansicht drucken", id: "print-btn" },
          { label: "Schrankblatt (vorn, hinten, Kabelliste)", id: "rack-sheet-btn" },
          { label: "Kabel-Beschriftung (Papier)", id: "rack-cablelabels-btn" },
          ...(rackLabelsHref("kabel", [rack.id]) ? [{ label: "Etiketten: Kabel, Dosen, Patchfelder …", href: rackLabelsHref("kabel", [rack.id]) }] : []),
          { label: "QR-Code", id: "qr-btn" },
          { group: "Schrank" },
          ...(meState.canWrite ? [{ label: "Vor Ort prüfen …", href: `#/schrank/${rack.id}?modus=pruefen` }] : []),
          { label: "Fotos", id: "rack-photos-btn" },
          { label: "Änderungen in diesem Schrank", href: `#/verlauf/${rack.customer_id}?q=${encodeURIComponent(`"${rack.name}"`)}` },
          ...(meState.canWrite ? [{ label: rackRoomContext ? "Im Raum verschieben …" : "In einen Raum stellen …", id: "rack-room-btn" }] : []),
          ...(meState.canWrite ? [{ label: "Schrank bearbeiten", id: "edit-rack-btn" }] : []),
          ...(meState.isAdmin ? [{ label: "Schrank löschen", id: "delete-rack-btn", danger: true }] : []),
        ])}
        <button type="button" class="btn btn-secondary" id="rack-pair-btn">Schrank daneben …</button>
        ${meState.canWrite && !rackView3d && !patching ? `<button type="button" class="btn btn-secondary" id="rack-patch-toggle">Patchen</button>` : ""}
        ${meState.canWrite && !patching ? `<button class="btn btn-primary" id="add-device-btn">+ Gerät hinzufügen</button>` : ""}` })}
    ${rackView3d || checking ? "" : `<p class="patch-m-entry no-print"><button type="button" class="btn btn-secondary" id="rack-patch-mobile">${meState.canWrite ? "Patchen: Anschlüsse als Liste" : "Anschlüsse als Liste"}</button></p>`}
    ${rackBarsHtml(ws, { left: rackSideSwitchHtml(devices, side, rackView3d, { no3d: checking }), in3d: rackView3d })}
    ${rackView3d ? "" : rackEmptyHintHtml(devices)}
    <div class="rack-print-header">
      <div>
        <strong>${escapeHtml(rack.customer_name)} · ${escapeHtml(rack.name)}</strong>
        <div class="muted">${rack.height_u} HE · Stand ${new Date().toLocaleDateString("de-DE")}${rackCheckedText()}</div>
      </div>
      <img src="/api/racks/${rack.id}/qrcode.svg" alt="QR-Code" width="88" height="88">
    </div>
    ${rackView3d ? rack3dPanelHtml(rack, devices, connections) : rackWorkHtml(ws)}`;

  if (rackView3d) {
    // 3D (Stufe 3): Szene laden, Auswahl und Sprung in die 2D-Ansicht. Kabelnetz und Legende verdrahtet die 3D-Oberfläche
    // selbst. Eine Änderung (Weg zeigen) baut die Szene neu; Umstecken geht nur in 2D, der Patch-Modus wechselt dorthin.
    const { setMode } = ws.ctx;
    ws.ctx.redraw = ws.ctx.render;
    ws.ctx.setMode = (on) => {
      if (on) rackView3d = false;
      setMode(on);
    };
    // Kabel stecken geht nur in 2D: dorthin, auf die Seite des Anschlusses.
    ws.ctx.beginCable = (id) => {
      const hit = findPort(devices, id);
      if (!hit) return;
      if (!patchUi.on) pendingPortId = id;
      rackView3d = false;
      rackViewSide = window.dokuRackLibrary.portRackFace(hit.device, hit.port);
      history.pushState(null, "", patchViewHash("rack", rack.id, rackViewSide, patchUi.on));
      render();
      if (patchUi.on) return patchBegin(id, rackPatchCtx, { reservedOk: true });
      view.querySelector(`.rack-stage .port[data-port-id="${id}"]`)?.focus();
    };
    rackPatchCtx = ws.ctx;
    patchUi.ctx = null;
    wireRackNoticeBars(view.querySelector("[data-rack-path]"), ws.ctx);
    wireRack3d(view, rack, devices, connections, {
      onTo2d: (sel) => rackShowIn2d(sel, rack, devices, connections, templates),
      onTo2dView: () => {
        rackView3d = false;
        history.pushState(null, "", patchViewHash("rack", rack.id, rackViewSide, patchUi.on));
        render();
      },
      onOpenConnection: (connId) => {
        const c = connections.find((x) => x.id === connId);
        if (c) onPortClick(findPort(devices, c.port_a_id) ? c.port_a_id : c.port_b_id, ws);
      },
    });
  } else rackWorkMount(ws);

  wireRackSideSwitch(view, rack, (next) => {
    rackView3d = next === "3d";
    if (!rackView3d) rackViewSide = next;
    render();
  });
  wireRackSkip(view);
  if (checking) return wireRackCheckActions(ws); // die übrigen Knöpfe im Kopf gibt es dann nicht
  document.getElementById("rack-check-issues")?.addEventListener("click", () => openRackCheckIssues(rack.id, ws));
  // Nur unter 640 px sichtbar (styles.css .patch-m-entry): öffnet den Patch-Modus als Liste, auch für Lesende.
  document.getElementById("rack-patch-mobile")?.addEventListener("click", () => ws.ctx.setMode(true));
  // Zweiter Schrank daneben (racks-pair-ui.js): Auswahl aus den Schränken des Kunden, Nachbarn im Raum zuerst.
  document.getElementById("rack-pair-btn")?.addEventListener("click", () => openRackPairPicker(rack, [rack.id], [rackViewSide]));
  document.getElementById("rack-plug-btn")?.addEventListener("click", () => openOutletPlugDialog(ws.ctx));
  document.getElementById("rack-bulk-btn")?.addEventListener("click", () => openPatchBulkDialog(ws.ctx));
  document.getElementById("rack-numbers-btn")?.addEventListener("click", () => openCableNumbersDialog(ws.ctx));
  document.getElementById("rack-patchlist-btn")?.addEventListener("click", () => openPatchListDialog({ rackIds: [rack.id], title: rack.name }));
  document.getElementById("rack-cablelabels-btn")?.addEventListener("click", () => printPatchCableLabels({ rackIds: [rack.id], title: rack.name }));
  document.getElementById("rack-outlets-btn")?.addEventListener("click", () => openPatchOutletListDialog(rack.customer_id, rack.customer_name, ws.ctx));
  document.getElementById("add-device-btn")?.addEventListener("click", () => openAddDeviceDialog(rack, devices, templates));
  document.getElementById("edit-rack-btn")?.addEventListener("click", () => openEditRackDialog(rack));
  document.getElementById("delete-rack-btn")?.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`Schrank „${rack.name}“ samt Geräten und Verbindungen in den Papierkorb legen? Er lässt sich 30 Tage lang wiederherstellen.`)) return;
    try {
      await api(`/api/racks/${rack.id}`, { method: "DELETE" });
      showTrashToast();
      window.location.hash = `#/kunden/${rack.customer_id}/it-doku?tab=racks`;
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
  view.querySelectorAll("#free-port-btn, #rack-open-ports").forEach((b) => b.addEventListener("click", () => openFreePortDialog(devices, connections)));
  document.getElementById("qr-btn").addEventListener("click", () => openQrDialog(rack));
  document.getElementById("rack-photos-btn").addEventListener("click", () => openRackPhotosDialog(rack));
  document.getElementById("print-btn").addEventListener("click", () => window.print());
  document.getElementById("rack-sheet-btn")?.addEventListener("click", () => printRackSheet(rack, devices, connections));
  document.getElementById("rack-room-btn")?.addEventListener("click", () => openPlaceRackDialog(rack, rackRoomContext, rackReload));
  wireToolsMenu();
}

// Seit Runde 3 (Spec §5.1) sind hier ALLE Stammdaten änderbar, nicht nur Name/Link/Strom: Typ,
// Höhe, Position, Portanzahlen und PoE mussten bis dahin über Löschen und Neuanlegen „geändert"
// werden — und damit gingen die Verbindungen des Geräts verloren. Die Regeln dahinter stehen im
// Server (Überlappung, Schrankhöhe, verkabelte wegfallende Ports); der Dialog zeigt dessen
// Meldungen wörtlich an, statt eigene Prüfungen daneben zu stellen.
async function openEditDeviceDialog(device, rack) {
  // Inventarliste erst beim Öffnen holen. Fehlt sie (z.B. kein Recht), bleibt der Dialog der von
  // vorher, nur ohne das Auswahlfeld.
  let inventoryItems = null;
  try {
    inventoryItems = (await api(`/api/customers/${rack.customer_id}/general-devices-list`)).items;
  } catch {
    inventoryItems = null;
  }
  const linkedId = device.inventory ? String(device.inventory.id) : "";
  openDialog(`
    <h2>Gerät bearbeiten</h2>
    <form id="rename-form">
      <label for="rn-name">Name</label>
      <input id="rn-name" name="name" type="text" required autofocus value="${escapeHtml(device.name)}">
      ${rackPlanDeviceFieldsHtml("rn", device)}
      <label for="rn-type">Typ</label>
      <select id="rn-type" name="type">${typeOptions(device.type)}</select>
      <label for="rn-height">Höhe (HE)</label>
      <input id="rn-height" name="height_u" type="number" min="1" max="${rack.height_u}" required value="${device.height_u}">
      <label for="rn-position">Position (HE, von oben gezählt)</label>
      <input id="rn-position" name="position_u" type="number" min="1" max="${rack.height_u}" required value="${
    device.position_u
  }">
      <fieldset id="rn-ports-fieldset" class="fieldset-plain">
        <label for="rn-ports">Anzahl Ports (RJ45)</label>
        <input id="rn-ports" name="port_count" type="number" min="0" max="96" required value="${device.port_count}">
        <label for="rn-sfp">Anzahl SFP/SFP+ Ports</label>
        <input id="rn-sfp" name="sfp_port_count" type="number" min="0" max="64" required value="${device.sfp_port_count}">
        <div class="checkbox-row">
          <input id="rn-poe" name="poe" type="checkbox" ${device.poe ? "checked" : ""}>
          <label for="rn-poe">PoE</label>
        </div>
        <div class="hint">Werden Ports weniger, fallen die obersten Nummern weg — hat einer davon eine Verbindung, lehnt der Server die Änderung ab und nennt die Ports.</div>
      </fieldset>
      ${rackDeviceExtraFieldsHtml("rn", device, rack)}
      ${rackLibraryModelFieldHtml("rn", device)}
      ${
        inventoryItems
          ? `<label for="rn-inventory">Inventargerät <span class="muted">(optional)</span></label>
             <select id="rn-inventory" name="general_device_id">
               <option value="">— keins —</option>
               ${inventoryItems
                 .map(
                   (g) =>
                     `<option value="${g.id}" ${String(g.id) === linkedId ? "selected" : ""}>${escapeHtml(g.name)}</option>`
                 )
                 .join("")}
             </select>
             <div class="hint">Verbindet dieses Schrankgerät mit dem Datensatz aus der IT-Dokumentation. War das gewählte Inventargerät schon mit einem anderen Schrankgerät verknüpft, wird diese Verknüpfung dabei gelöst.</div>`
          : ""
      }
      <label for="rn-know">Wissensdatenbank-Link <span class="muted">(optional)</span></label>
      <input id="rn-know" name="know_url" type="url" placeholder="${escapeHtml(knowUrlPlaceholder())}" value="${escapeHtml(
    device.know_url || ""
  )}">
      <label for="rn-power-source">Stromquelle <span class="muted">(optional)</span></label>
      <input id="rn-power-source" name="power_source" type="text" placeholder="z.B. USV, Steckdosenleiste A Port 3" value="${escapeHtml(
        device.power_source || ""
      )}">
      <div id="rn-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rn-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>
    <hr>
    <h3>Fotos &amp; Dateien</h3>
    <div id="device-attachments"></div>
  `);
  const nameInput = document.getElementById("rn-name");
  nameInput.select();
  const typeSelect = document.getElementById("rn-type");
  const portsFieldset = document.getElementById("rn-ports-fieldset");
  togglePortlessFields(typeSelect, portsFieldset);
  typeSelect.addEventListener("change", () => togglePortlessFields(typeSelect, portsFieldset));
  wireRackLibraryModelField("rn");
  wireRackPlanDeviceFields("rn");
  document.getElementById("rn-cancel").addEventListener("click", closeDialog);
  document.getElementById("rename-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const errorEl = document.getElementById("rn-error");
    // Modell eines anderen Gerätetyps (z.B. Patchfeld für einen Switch): erst nachfragen, der Server lehnt es sonst ab.
    const chosen = window.dokuRackLibrary.findModel(fd.get("library_model") || "");
    const typeMismatch = !!chosen && (fd.get("library_model") || "") !== (device.library_model || "") && chosen.type !== fd.get("type");
    if (typeMismatch) {
      const ok = await stackDialog.confirm(
        `„${chosen.name}“ ist ein Modell für ${TYPE_LABELS[chosen.type] || chosen.type}, das Gerät ist als ${TYPE_LABELS[fd.get("type")] || fd.get("type")} eingetragen. ` +
          "Die Ansicht zeichnet danach die Front dieses Modells; der Typ bleibt, wie er oben steht. Hat das Gerät mehr Anschlüsse als das Modell, entfallen die überzähligen freien (belegte verhindern den Wechsel). Trotzdem zuordnen?",
        { title: "Modell eines anderen Gerätetyps?", confirmLabel: "Trotzdem zuordnen" }
      );
      if (!ok) return;
    }
    // Wird ein Gerät zur USV, fallen seine Netzwerkports weg. War es schon eine, bleibt ihr Netzwerkanschluss: die Felder sind nur ausgeblendet.
    const portless = PORTLESS_TYPES.includes(fd.get("type")) && fd.get("type") !== device.type;
    try {
      await api(`/api/devices/${device.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: fd.get("name"),
          type: fd.get("type"),
          height_u: fd.get("height_u"),
          position_u: fd.get("position_u"),
          port_count: portless ? 0 : fd.get("port_count"),
          sfp_port_count: portless ? 0 : fd.get("sfp_port_count"),
          poe: fd.get("poe") === "on",
          know_url: fd.get("know_url"),
          power_source: fd.get("power_source"),
          library_model: fd.get("library_model") || "",
          ...(typeMismatch ? { confirm_type_mismatch: true } : {}),
          ...rackDeviceExtraValues(fd),
          ...rackPlanDeviceValues(fd, device),
        }),
      });
    } catch (err) {
      stackDialog.fieldError(errorScope(errorEl), err.message);
      return;
    }
    // Die Inventar-Verknüpfung ist ein eigener Endpunkt, kein Feld des Geräts: sie steht in
    // general_devices.linked_device_id, also auf der anderen Seite. Sie wird erst geschrieben,
    // wenn die Stammdaten durch sind — und nur, wenn sie sich überhaupt geändert hat.
    if (inventoryItems) {
      const wanted = String(fd.get("general_device_id") || "");
      if (wanted !== linkedId) {
        try {
          await api(`/api/devices/${device.id}/inventory`, {
            method: "PATCH",
            body: JSON.stringify({ general_device_id: wanted === "" ? null : Number(wanted) }),
          });
        } catch (err) {
          stackDialog.fieldError(errorScope(errorEl), `Stammdaten gespeichert, aber die Inventar-Verknüpfung nicht: ${err.message}`);
          return;
        }
      }
    }
    closeDialog();
    rackReload();
  });
  // Liste/Hochladen/Löschen kommen seit Runde 3 aus attachments-ui.js — dieselbe Komponente wie im
  // Schrank-Dialog, in jedem Datensatz-Dialog, an Dokumenten und an Assets.
  mountAttachments(document.getElementById("device-attachments"), {
    urlPrefix: "devices",
    id: device.id,
    canWrite: meState.canWrite,
    // Siehe openRackPhotosDialog: die zweite und letzte Stelle, an der nur ein Foto gemeint ist.
    accept: ATTACHMENT_ACCEPT_PHOTOS,
  });
}

// Prints a small physical asset label (QR + name/customer/rack) for one device — the QR links
// back to this device's rack view, so scanning the printed label at the hardware lands you where
// you'd actually look it up. Reuses the whole-page @media print approach the rack view itself
// already uses (`.no-print` hides chrome), just scoped to this one label instead of the rack.
async function printDeviceLabel(deviceId) {
  const data = await api(`/api/devices/${deviceId}/label`);
  let area = document.getElementById("device-label-print");
  if (!area) {
    area = document.createElement("div");
    area.id = "device-label-print";
    document.body.appendChild(area);
  }
  area.innerHTML = `
    <div class="device-label-sheet">
      <img src="${data.qr}" alt="">
      <div>
        <div class="dl-title">${escapeHtml(data.title)}</div>
        <div class="dl-subtitle">${escapeHtml(data.subtitle)}</div>
      </div>
    </div>
  `;
  const viewEl = document.getElementById("view");
  viewEl.classList.add("no-print");
  window.print();
  const cleanup = () => {
    viewEl.classList.remove("no-print");
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
}

// Klick auf einen Anschluss außerhalb des Patch-Modus: belegt → Verbindungsdialog, frei → Startpunkt bzw. „Verbindung
// anlegen“. `ws` = Arbeitsfläche (ein Schrank oder mehrere nebeneinander, das zweite Ende darf im anderen liegen).
async function onPortClick(portId, ws) {
  const { devices, connections } = ws;
  const found = findPort(devices, portId);
  if (!found) return;
  const existingConn = connectionForPort(connections, portId);

  if (existingConn) {
    const otherId = existingConn.port_a_id === portId ? existingConn.port_b_id : existingConn.port_a_id;
    const other = findPort(devices, otherId);
    // Gerät, das in keinem Schrank hängt (racks-outside-ui.js): Name und Raum statt Anschluss, hier auch änderbar.
    const outside = window.dokuRackPatch.isOutside(existingConn);
    const turn = routeTurn;
    const outsideItems = outside && meState.canWrite ? await rackOutsideChoices(ws.customerId) : [];
    if (turn !== routeTurn) return; // inzwischen ist eine andere Seite offen
    // Steht das andere Ende in einem nicht gezeigten Schrank, kennt `devices` es nicht — der Name kommt
    // dann aus dem Gegenstellen-Index (Spec §5.3), nicht mehr als „anderer Schrank".
    const peer = rackPeerFor(portId) || {};
    const RM = window.dokuRackModel;
    const isPower = found.port.kind === "power";
    const purpose = RM.effectivePurpose(existingConn);
    const otherText = other
      ? `${escapeHtml(other.device.name)}, ${escapeHtml(RM.portDisplay(other.port, other.device))}`
      : outside && existingConn.end_device_id
        ? `<a href="#/kunden/${ws.customerId}/geraete/${existingConn.end_device_id}">${escapeHtml(rackPeerText(portId))}</a>`
        : escapeHtml(rackPeerText(portId) || "anderer Schrank");
    const otherLabel = other ? other.port.label || "" : peer.label || "";
    // Beide Seiten sind beschriftbar (Spec §5.2) — auch die in einem anderen Schrank: deren
    // Port-Kennung steht im Gegenstellen-Index.
    const otherPort = other ? other.port.id : peer.id || null;
    // Eine gespeicherte Beschriftung muss danach am Port stehen, egal wie der Dialog zugeht (Knopf, Esc, Klick daneben).
    let labelChanged = false;
    const markChanged = () => {
      labelChanged = true;
    };
    const way = patchPortBlockHtml(portId);
    openDialog(`
      <h2>${existingConn.cable_no ? `Kabel ${escapeHtml(existingConn.cable_no)}` : "Verbindung"}</h2>
      ${way || `<p class="conn-peer">${escapeHtml(found.device.name)}, ${escapeHtml(RM.portDisplay(found.port, found.device))} → ${otherText}</p>`}
      ${
        meState.canWrite
          ? `<form id="p-extra-form">
               ${outside ? rackOutsideFieldsHtml("pe", outsideItems, existingConn) : ""}
               ${rackConnPurposeFieldsHtml("pe", existingConn, { power: isPower })}
               ${isPower ? "" : rackConnNetFieldsHtml("pe", existingConn)}
               <label for="pe-note">Notiz <span class="muted">(optional)</span></label>
               <input id="pe-note" name="note" type="text" maxlength="2000" value="${escapeHtml(existingConn.note || "")}" placeholder="z.B. Access Point Flur 2">
               ${rackPlanCableFieldHtml([existingConn.port_a_id, existingConn.port_b_id], existingConn.planned)}
               <div id="pe-error" class="form-error field-error"></div>
               <div class="actions"><button type="submit" class="btn btn-primary btn-sm">Änderungen speichern</button></div>
             </form>`
          : way ? "" : `<p>${escapeHtml(rackCableText(existingConn, { purposeAlways: true }))}</p>`
      }
      <hr>
      <h3>Beschriftung</h3>
      ${rackPortLabelFieldHtml(
        "pl-a",
        `Diese Seite (${window.dokuRackModel.portDisplay(found.port, found.device)})`,
        found.port.label || "",
        meState.canWrite
      )}
      ${
        otherPort
          ? rackPortLabelFieldHtml(
              "pl-b",
              other
                ? `Gegenstelle (${window.dokuRackModel.portDisplay(other.port, other.device)})`
                : `Gegenstelle (${peer.rack} / ${peer.device}, ${peer.portText || `Port ${peer.port}`})`,
              otherLabel,
              meState.canWrite
            )
          : ""
      }
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="p-close">Schließen</button>
        ${existingConn.planned && meState.canWrite ? `<button type="button" class="btn btn-secondary" id="p-done">Ist gesteckt</button>` : ""}
        ${patchMayDelete() && patchUi.graph ? `<button type="button" class="btn btn-secondary" id="p-move">Umstecken</button>` : ""}
        ${patchMayDelete() ? `<button type="button" class="btn btn-danger" id="p-disconnect">Trennen</button>` : ""}
      </div>
      ${meState.canWrite && !patchMayDelete() ? `<p class="muted text-sm">${PATCH_NO_DELETE}</p>` : ""}
    `, { onClose: () => labelChanged && rackReload() });
    patchWirePortBlock(dialogContent, ws.ctx);
    wireRackPortLabelField("pl-a", found.port.id, markChanged);
    if (otherPort) wireRackPortLabelField("pl-b", otherPort, markChanged);
    document.getElementById("p-extra-form")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const values = rackConnPurposeValues(fd, existingConn);
      const errEl = document.getElementById("pe-error");
      if (values.error) return stackDialog.fieldError(errorScope(errEl), values.error);
      values.note = fd.get("note");
      const { planned } = rackPlanCableValue(fd);
      if (ev.target.querySelector('[name="planned"]') && planned !== (existingConn.planned === true)) values.planned = planned;
      if (!isPower) Object.assign(values, rackConnNetValues(fd));
      if (outside) {
        values.end = rackOutsideValues(fd);
        const { error } = window.dokuRackPatch.outsideEndFrom(values.end);
        if (error) return stackDialog.fieldError(errorScope(errEl), error);
      }
      try {
        await api(`/api/connections/${existingConn.id}`, { method: "PATCH", body: JSON.stringify(values) });
      } catch (err) {
        return stackDialog.fieldError(errorScope(errEl), err.message);
      }
      markChanged(); // das Schließen lädt neu
      closeDialog();
    });
    wireRackConnNetFields("pe");
    wireRackOutsideFields("pe");
    // Umstecken: dieses Ende lösen und auf einen anderen Anschluss setzen — derselbe Weg wie im Patch-Modus (das Kabel
    // behält Zweck, VLAN, Farbe und Länge). Der Patch-Modus geht dafür an, der nächste Klick wählt den neuen Anschluss.
    document.getElementById("p-move")?.addEventListener("click", () => {
      closeDialog();
      patchStartMove(existingConn, portId, ws.ctx);
    });
    document.getElementById("p-close").addEventListener("click", closeDialog);
    document.getElementById("p-done")?.addEventListener("click", () => {
      closeDialog();
      rackPlanTick({ cables: [existingConn.id] }, ws.ctx);
    });
    document.getElementById("p-disconnect")?.addEventListener("click", async () => {
      try {
        await api(`/api/connections/${existingConn.id}`, { method: "DELETE" });
      } catch (err) {
        stackDialog.error(err.message);
        return;
      }
      markChanged();
      closeDialog();
      showTrashToast("Verbindung getrennt — sie liegt 30 Tage im Papierkorb (beim Kunden: Mehr › Papierkorb)");
    });
    return;
  }

  // Freier Port, noch nichts vorgemerkt: der Klick markiert ihn direkt als Startpunkt — keine
  // Rückfrage mehr davor (Nutzerwunsch 2026-09-23: „beim ersten Klick auf den ersten Port kommt
  // eine Beschriftungsabfrage — die kann weg, die kommt ja am Ende schon"). Die Beschriftung steht
  // jetzt im Abschlussdialog (openCreateConnectionDialog), zusammen mit „Gegenstelle in anderem
  // Schrank", die aus dem Hinweisstreifen erreichbar ist, solange ein Port vorgemerkt ist.
  if (!meState.canWrite) return; // nur zum Ansehen da — der Hinweis am Anschluss sagt schon alles
  // Markiert: am Anfang fragt ein Fenster am Anschluss, was werden soll; als Ziel lehnt ein defekter ab, ein reservierter steht
  // mit seinem Grund im Dialog.
  const mark = window.dokuRackPatch.markOf(found.port);
  if (mark && pendingPortId === null) return openPortMarkWindow(portId, ws.ctx);
  if (mark === "defekt" && pendingPortId !== portId) return stackDialog.warn(`${found.device.name}, ${window.dokuRackModel.portDisplay(found.port, found.device)} ist defekt${found.port.mark_note ? ` (${found.port.mark_note})` : ""}.`);
  if (pendingPortId === null || pendingPortId === portId) {
    pendingPortId = pendingPortId === portId ? null : portId;
    rackRedraw();
    return;
  }

  openCreateConnectionDialog(ws, pendingPortId, portId);
}

// Netz-Angaben einer Verbindung zum Bearbeiten (Trunk, VLAN, getaggte VLANs, Geschwindigkeit, Kabeltyp) — dieselben
// Felder wie beim Anlegen, mit den gespeicherten Werten. Ein Wert, den die Auswahlliste nicht kennt, bleibt wählbar.
function rackConnNetFieldsHtml(p, conn) {
  const withCurrent = (list, v) => (v && !list.includes(v) ? [v, ...list] : list);
  return `<div class="checkbox-row">
      <input id="${p}-trunk" name="trunk" type="checkbox"${conn.trunk ? " checked" : ""}>
      <label for="${p}-trunk">Trunk (mehrere VLANs)</label>
    </div>
    <label for="${p}-vlan" id="${p}-vlan-label">${conn.trunk ? "Native/Untagged VLAN" : "VLAN"} <span class="muted">(optional)</span></label>
    <input id="${p}-vlan" name="vlan" type="number" min="1" max="4094" list="${p}-vlan-datalist" value="${conn.vlan || ""}">
    <datalist id="${p}-vlan-datalist">${rackVlansCache.map((v) => `<option value="${escapeHtml(v.vlan_id)}">${escapeHtml(v.vlan_id)}${v.name ? " – " + escapeHtml(v.name) : ""}</option>`).join("")}</datalist>
    <div id="${p}-tagged-row"${conn.trunk ? "" : ' class="hidden"'}>
      <label for="${p}-tagged">Getaggte VLANs <span class="muted">(kommagetrennt, optional)</span></label>
      <input id="${p}-tagged" name="tagged_vlans" type="text" placeholder="z.B. 10,20,30" value="${escapeHtml(conn.tagged_vlans || "")}">
      ${rackVlansCache.length > 0 ? `<p class="mt-1 mb-0 mx-0 text-xs muted">Angelegte VLANs: ${rackVlansCache.map((v) => `${escapeHtml(v.vlan_id)}${v.name ? " (" + escapeHtml(v.name) + ")" : ""}`).join(", ")}</p>` : ""}
    </div>
    <label for="${p}-speed">Geschwindigkeit <span class="muted">(optional)</span></label>
    <select id="${p}-speed" name="speed">${selectOptions(withCurrent(SPEED_OPTIONS, conn.speed), conn.speed || "")}</select>
    <label for="${p}-cable">Kabeltyp <span class="muted">(optional)</span></label>
    <select id="${p}-cable" name="cable_type">${selectOptions(withCurrent(CABLE_TYPES, conn.cable_type), conn.cable_type || "")}</select>`;
}

function rackConnNetValues(fd) {
  return { vlan: fd.get("vlan"), trunk: fd.get("trunk") === "on", tagged_vlans: fd.get("tagged_vlans"), speed: fd.get("speed"), cable_type: fd.get("cable_type") };
}

function wireRackConnNetFields(p) {
  const trunk = document.getElementById(`${p}-trunk`);
  if (!trunk) return;
  trunk.addEventListener("change", () => {
    document.getElementById(`${p}-tagged-row`).classList.toggle("hidden", !trunk.checked);
    document.getElementById(`${p}-vlan-label`).innerHTML = `${trunk.checked ? "Native/Untagged VLAN" : "VLAN"} <span class="muted">(optional)</span>`;
  });
}

// Der Dialog „Verbindung anlegen“ — seit Runde 3 eine eigene Funktion, weil ihn zwei Wege
// erreichen: zwei Klicks in der gezeigten Ansicht und die Kaskade „Gegenstelle in anderem
// Schrank“. `bText` ist gesetzt, wenn die Gegenstelle in keinem gezeigten Schrank steht und deshalb
// nicht aus `devices` benannt werden kann.
function openCreateConnectionDialog(ws, aId, bId, bText) {
  const { devices } = ws;
  const aFound = findPort(devices, aId);
  const bFound = findPort(devices, bId);
  if (!aFound) return;
  // Der Startpunkt ist verbraucht: Zeile und Markierung gehen gleich weg, auch wenn der Dialog mit Esc zugeht.
  pendingPortId = null;
  rackRedraw();
  const RM = window.dokuRackModel;
  const aPower = aFound.port.kind === "power";
  // Reservierte Enden nennt der Dialog mit ihrem Grund; mit dem Verbinden gelten sie als eingelöst.
  const reserved = [aId, bId].map((id) => patchUi.graph?.ports.get(id)).filter((hit) => hit && window.dokuRackPatch.markOf(hit.port) === "reserviert");
  // Verbunden oder eine Beschriftung gespeichert (eigener Knopf je Seite, auch ohne zu verbinden): beim Schließen neu laden, egal wie.
  let changed = false;
  const markChanged = () => {
    changed = true;
  };

  openDialog(`
    <h2>Verbindung anlegen</h2>
    <p class="conn-peer">${escapeHtml(aFound.device.name)}, ${escapeHtml(RM.portDisplay(aFound.port, aFound.device))}
      →
      ${bFound ? `${escapeHtml(bFound.device.name)}, ${escapeHtml(RM.portDisplay(bFound.port, bFound.device))}` : escapeHtml(bText || "anderer Schrank")}</p>
    ${reserved.map((hit) => `<p class="text-sm">! ${escapeHtml(`${hit.device.name}, ${RM.portDisplay(hit.port, hit.device)}: ${window.dokuRackPatch.markText(hit.port)}`)} — mit dem Verbinden ist die Reservierung eingelöst.</p>`).join("")}
    <form id="conn-form">
      ${rackConnPurposeFieldsHtml("conn", null, { power: aPower })}
      ${aPower ? "" : rackConnNetFieldsHtml("conn", { cable_type: "Cat7" })}
      <label for="conn-note">Notiz <span class="muted">(optional)</span></label>
      <input id="conn-note" name="note" type="text" placeholder="z.B. Access Point Flur 2">
      ${rackPlanCableFieldHtml([aId, bId], false)}
      <div id="conn-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="conn-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="conn-go">Verbinden</button>
      </div>
    </form>
    ${
      meState.canWrite
        ? `<hr>
    <h3>Beschriftung</h3>
    ${rackPortLabelFieldHtml("cl-a", `Diese Seite (${RM.portDisplay(aFound.port, aFound.device)})`, aFound.port.label || "", true)}
    ${rackPortLabelFieldHtml(
      "cl-b",
      bFound ? `Gegenstelle (${RM.portDisplay(bFound.port, bFound.device)})` : "Gegenstelle",
      bFound ? bFound.port.label || "" : "",
      true
    )}`
        : ""
    }
  `, { onClose: () => changed && rackReload() });
  if (meState.canWrite) {
    // Unabhängig vom Verbinden-Formular speicherbar (eigener Knopf je Seite) — wie im
    // Verbindungsdialog eines schon belegten Ports. So kommt die Beschriftung wirklich am Ende
    // des Anlegens, statt vorher als eigene Abfrage zu stehen (Nutzerwunsch 2026-09-23).
    wireRackPortLabelField("cl-a", aId, markChanged);
    wireRackPortLabelField("cl-b", bId, markChanged);
  }
  wireRackConnNetFields("conn");
  wireRackPlanCable(document.getElementById("conn-form"), document.getElementById("conn-go"), ["Verbinden", "Kabel planen"]);
  document.getElementById("conn-cancel").addEventListener("click", closeDialog);
  document.getElementById("conn-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const extras = rackConnPurposeValues(fd);
    if (extras.error) return stackDialog.fieldError(errorScope(document.getElementById("conn-error")), extras.error);
    const send = (confirm) =>
      api("/api/connections", {
        method: "POST",
        body: JSON.stringify({
          port_a_id: aId,
          port_b_id: bId,
          ...extras,
          ...(aPower ? {} : rackConnNetValues(fd)), // ein Stromkabel hat weder VLAN noch Netzwerk-Kabeltyp
          note: fd.get("note"),
          ...rackPlanCableValue(fd),
          confirm,
        }),
      });
    try {
      try {
        await send(reserved.length > 0);
      } catch (err) {
        // Seit dem Öffnen der Seite hat jemand den Anschluss reserviert.
        if (!err.data || !err.data.needs_confirm) throw err;
        if (!(await stackDialog.confirm(`${err.message} Mit dem Verbinden ist die Reservierung eingelöst.`, { title: "Trotzdem verbinden?", confirmLabel: "Verbinden", danger: false }))) return;
        await send(true);
      }
      markChanged();
      closeDialog();
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("conn-error")), err.message);
    }
  });
}

function openAddDeviceDialog(rack, devices, templates) {
  openDialog(`
    <h2>Gerät hinzufügen</h2>
    <form id="device-form">
      <label for="d-template">Aus Vorlage <span class="muted">(optional)</span></label>
      <select id="d-template">
        <option value="">— manuell eingeben —</option>
        ${templates.length ? `<optgroup label="Eigene Vorlagen">${templates.map((t) => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join("")}</optgroup>` : ""}
        <optgroup label="Bibliothek (generische Modelle)">${window.dokuRackLibrary.OFFERED.filter((m) => !templates.some((t) => t.library_model === m.id))
          .map((m) => `<option value="lib:${m.id}">${escapeHtml(m.name)}</option>`).join("")}</optgroup>
      </select>
      ${rackCatalogPickHtml("d")}
      <label for="d-name">Name</label>
      <input id="d-name" name="name" type="text" required autofocus placeholder="z.B. Switch Rack 1">
      <label for="d-type">Typ</label>
      <select id="d-type" name="type">${typeOptions("switch")}</select>
      <label for="d-height">Höhe (HE)</label>
      <input id="d-height" name="height_u" type="number" min="1" max="${rack.height_u}" value="1" required>
      <fieldset id="d-ports-fieldset" class="fieldset-plain">
        <label for="d-ports">Anzahl Ports (RJ45)</label>
        <input id="d-ports" name="port_count" type="number" min="0" max="96" value="24" required>
        <label for="d-sfp">Anzahl SFP/SFP+ Ports</label>
        <input id="d-sfp" name="sfp_port_count" type="number" min="0" max="64" value="0" required>
        <div class="checkbox-row">
          <input id="d-poe" name="poe" type="checkbox">
          <label for="d-poe">PoE</label>
        </div>
      </fieldset>
      <label for="d-position">Position (HE, von oben gezählt)</label>
      <input id="d-position" name="position_u" type="number" min="1" max="${rack.height_u}" required>
      <div class="hint">Vorschlag: erster freier Platz wird automatisch vorbelegt.</div>
      ${rackDeviceExtraFieldsHtml("d", { mount_side: rackViewSide }, rack)}
      ${rackPlanDeviceFieldsHtml("d", null)}
      <div id="d-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="d-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="d-go">Hinzufügen</button>
      </div>
    </form>
  `);

  const typeSelect = document.getElementById("d-type");
  const portsFieldset = document.getElementById("d-ports-fieldset");
  const heightInput = document.getElementById("d-height");
  const positionInput = document.getElementById("d-position");
  let positionManuallyEdited = false;
  let heightManuallyEdited = false;

  const sideSelect = document.getElementById("d-side");
  function updateSuggestedPosition() {
    if (positionManuallyEdited) return;
    const h = parseInt(heightInput.value, 10) || 1;
    positionInput.value = window.dokuRackModel.nextFreeSlot(devices, h, rack.height_u, sideSelect.value) ?? "";
  }
  sideSelect.addEventListener("change", updateSuggestedPosition);
  heightInput.addEventListener("input", () => {
    heightManuallyEdited = true;
    updateSuggestedPosition();
  });
  positionInput.addEventListener("input", () => {
    positionManuallyEdited = true;
  });
  updateSuggestedPosition();

  typeSelect.addEventListener("change", () => {
    togglePortlessFields(typeSelect, portsFieldset);
    // A type carries a typical HE height (a server usually isn't 1U) — suggest it, but never
    // fight a height the user already typed themselves.
    if (!heightManuallyEdited) {
      heightInput.value = TYPE_DEFAULT_HEIGHT[typeSelect.value] || 1;
      updateSuggestedPosition();
    }
  });
  togglePortlessFields(typeSelect, portsFieldset);

  // Gewähltes Bibliotheksmodell (aus einer Vorlage mit Modell oder direkt aus der Bibliothek): wird
  // mit dem Gerät gespeichert und bestimmt die Lage der Ports in der Ansicht.
  wireRackCatalogPick("d", document.getElementById("d-template"), "lib:");
  let libraryModel = "";
  document.getElementById("d-template").addEventListener("change", (ev) => {
    const LIB = window.dokuRackLibrary;
    let t = templates.find((t) => String(t.id) === ev.target.value);
    if (!t && ev.target.value.startsWith("lib:")) {
      const m = LIB.findModel(ev.target.value.slice(4));
      t = m ? LIB.toTemplateFields(m) : null;
    }
    libraryModel = t && t.library_model ? t.library_model : "";
    if (!t) return;
    document.getElementById("d-name").value = t.name;
    typeSelect.value = t.type;
    document.getElementById("d-height").value = t.height_u;
    document.getElementById("d-ports").value = t.port_count;
    document.getElementById("d-sfp").value = t.sfp_port_count;
    document.getElementById("d-poe").checked = t.poe;
    document.getElementById("d-depth").value = t.depth_mm ?? "";
    document.getElementById("d-power").value = t.power_w ?? "";
    document.getElementById("d-pports").value = t.power_port_count || 0;
    togglePortlessFields(typeSelect, portsFieldset);
    updateSuggestedPosition();
  });

  wireRackPlanDeviceFields("d", { go: document.getElementById("d-go"), words: ["Hinzufügen", "Gerät planen"] });
  document.getElementById("d-cancel").addEventListener("click", closeDialog);
  document.getElementById("device-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    // Eine USV aus der Bibliothek bringt ihren Netzwerkanschluss mit, auch wenn die Felder dafür ausgeblendet sind.
    const portless = PORTLESS_TYPES.includes(typeSelect.value) && !libraryModel;
    try {
      await api(`/api/racks/${rack.id}/devices`, {
        method: "POST",
        body: JSON.stringify({
          name: fd.get("name"),
          type: fd.get("type"),
          height_u: fd.get("height_u"),
          port_count: portless ? 0 : fd.get("port_count"),
          sfp_port_count: portless ? 0 : fd.get("sfp_port_count"),
          poe: fd.get("poe") === "on",
          position_u: fd.get("position_u"),
          ...(libraryModel ? { library_model: libraryModel } : {}),
          ...rackDeviceExtraValues(fd),
          ...rackPlanDeviceValues(fd),
        }),
      });
      closeDialog();
      rackReload();
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("d-error")), err.message);
    }
  });
}

