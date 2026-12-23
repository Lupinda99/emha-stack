// Schrank-Editor (Ansicht, Geräte, Ports, Verbindungen)
// Teil der früheren app.js (Vereinfachung Welle 3, M7): klassisches Skript im selben globalen
// Gültigkeitsbereich, in index.html direkt nach app-customers.js geladen — Reihenfolge nicht ändern.

// --- Schrank-Editor (rack elevation view) ---
let pendingPortId = null;
// Esc bricht die Portauswahl ab (Nutzerwunsch 2026-09-23). Ein einziger, global registrierter
// Zuhörer statt einem pro Render: vor jedem renderRackView() wird der alte abgemeldet und durch
// einen neuen mit frischem Closure (rack/devices/connections/templates) ersetzt.
let rackEscHandler = null;
let focusFirstSlotForRack = null; // gerade angelegter Schrank: Fokus auf die erste freie HE
let draggedDeviceId = null;
let dragGrabOffsetPx = 0;
// Per-viewer display preference (not shared data), same reasoning as the theme toggle — fine to
// keep in localStorage rather than the database.
let vlanColorMode = localStorage.getItem("doku_vlan_mode") === "1";
// Rückruf-Satz des Patch-Modus der gerade gezeichneten Schrankansicht (für „Umstecken“ aus dem Verbindungsdialog).
let rackPatchCtx = null;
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
      return { device: d, free };
    })
    .filter((entry) => entry.device.ports.length > 0);
}

function openFreePortDialog(devices, connections) {
  const entries = freePortsByDevice(devices, connections);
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
          return `<div class="list-row">
            <div>
              <div class="name">${escapeHtml(entry.device.name)}</div>
              <div class="meta">${parts.join(" · ")}</div>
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
function openCoveredPortsDialog(ghost, ports, rack, devices, connections, templates) {
  const RM = window.dokuRackModel;
  const sideWord = RM.SIDE_LABELS[RM.sideOf(ghost)];
  openDialog(`
    <h2>Anschlüsse von „${escapeHtml(ghost.name)}“</h2>
    <p class="muted">${escapeHtml(ghost.name)} ist ${sideWord} eingebaut; diese Anschlüsse liegen hinter einem Gerät auf derselben Höheneinheit.</p>
    <div class="list">
      ${ports
        .map((p) => {
          const conn = connectionForPort(connections, p.id);
          const state = conn ? `verbunden${rackPeerText(p.id) ? " → " + escapeHtml(rackPeerText(p.id)) : ""}` : p.id === pendingPortId ? "Startpunkt gewählt" : "frei";
          const action = conn ? "Verbindung ansehen" : meState.canWrite ? (pendingPortId === null ? "Als Startpunkt wählen" : "Hier verbinden") : "";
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
      onPortClick(Number(btn.dataset.coveredPort), rack, devices, connections, templates);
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
      const body = { name: fd.get("name"), height_u: fd.get("height_u"), depth_mm: fd.get("depth_mm") };
      if (fd.get("location_id") !== null) body.location_id = fd.get("location_id");
      await api(`/api/racks/${rack.id}`, { method: "PATCH", body: JSON.stringify(body) });
      closeDialog();
      renderRackEditor(rack.id);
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

// `openDeviceId` (Deep-Link `#/schrank/<id>?geraet=<geräte-id>`): ein Schrankgerät hat keinen
// eigenen Datensatz wie die Geräte der IT-Doku — „Bearbeiten" aus der Geräteakte führt deshalb in
// den Schrank und öffnet dort gleich den Bearbeiten-Dialog dieses Geräts (ohne Schreibrecht nur den
// Schrank).
// `side` ('front'|'rear') kommt aus der Adresse (?seite=hinten); fehlt es (Neuladen nach dem
// Speichern), bleibt die gerade gezeigte Seite.
async function renderRackEditor(rackId, { openDeviceId = null, side, view3d, wayPortId = null, quiet = false } = {}) {
  if (side === "front" || side === "rear") {
    rackViewSide = side;
    rackView3d = false;
  } else if (side === "3d") {
    rackView3d = true;
    if (view3d !== undefined) rack3dViewKey = rack3dViewFrom(view3d);
  }
  // quiet (Patch-Modus): kein Ladebild dazwischen, die Seite bleibt, wo sie war.
  const scrollY = window.scrollY;
  if (!quiet) view.innerHTML = loadingHtml("Lädt Schrank …");
  const [{ rack, devices, connections, room }, { templates }] = await Promise.all([
    api(`/api/racks/${rackId}`),
    api("/api/device-templates"),
  ]);
  // Raum (2026-12-20): Brotkrumen Kunde › Raum › Schrank und Nachbarschränke (racks-room-ui.js).
  rackRoomContext = room || null;
  rackVlansCache = (await api(`/api/customers/${rack.customer_id}/vlans`)).items;
  // Gegenstellen mit Namen statt „anderer Schrank" (Spec §5.3): die Schrankantwort kennt nur
  // Port-Kennungen, die Kundenliste der Verbindungen kennt zu jedem Port Schrank, Gerät und
  // Portnummer. Einmal je Schrankaufruf geholt, danach fragt jede Stelle den Index in
  // rack-tools.js.
  try {
    buildRackPeerIndex((await api(`/api/customers/${rack.customer_id}/connections`)).connections);
  } catch {
    buildRackPeerIndex([]);
  }
  window.opsAssistantContext = { customerId: rack.customer_id, rackId: rack.id };
  // Patchen (racks-patch-ui.js): Wege, Dosen und Rückseiten der Patchfelder des ganzen Kunden.
  await patchLoadGraph(rack.customer_id);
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
  renderRackView(rack, devices, connections, templates);
  if (quiet) window.scrollTo(0, scrollY);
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

// "Welches Patchfeld hängt an welchem Switch" — an aggregated overview, independent of the
// port-level detail in the elevation itself.
// Seit Runde 3 (Spec §5.3) fallen Verbindungen in einen ANDEREN Schrank nicht mehr stillschweigend
// heraus: sie bekommen eine eigene Zeile mit Schrankname · Gerätename. Anklickbar sind sie nicht —
// der Paardialog darunter arbeitet mit Gerätekennungen dieses Schranks, und die Gegenstelle liegt
// per Definition außerhalb.
function devicePairSummary(devices, connections) {
  const pairs = new Map();
  for (const c of connections) {
    const a = findPort(devices, c.port_a_id);
    const b = findPort(devices, c.port_b_id);
    if (a && b) {
      const key = [a.device.id, b.device.id].sort((x, y) => x - y).join("-");
      if (!pairs.has(key)) pairs.set(key, { a: a.device, b: b.device, count: 0, external: false });
      pairs.get(key).count++;
      continue;
    }
    const local = a || b;
    if (!local) continue;
    const peer = rackPeerFor(local.port.id);
    const peerName = peer ? `${peer.rack} / ${peer.device}` : "anderer Schrank";
    const key = `ext:${local.device.id}:${peerName}`;
    if (!pairs.has(key)) {
      pairs.set(key, { a: local.device, b: { id: null, name: peerName }, count: 0, external: true });
    }
    pairs.get(key).count++;
  }
  return Array.from(pairs.values()).sort((x, y) => y.count - x.count);
}

function connectionsForPair(devices, connections, deviceAId, deviceBId) {
  const target = [deviceAId, deviceBId].sort((x, y) => x - y).join("-");
  return connections.filter((c) => {
    const a = findPort(devices, c.port_a_id);
    const b = findPort(devices, c.port_b_id);
    if (!a || !b) return false;
    return [a.device.id, b.device.id].sort((x, y) => x - y).join("-") === target;
  });
}

function openPairConnectionsDialog(rack, devices, connections, templates, deviceAId, deviceBId) {
  const deviceA = devices.find((d) => d.id === deviceAId);
  const deviceB = devices.find((d) => d.id === deviceBId);
  const list = connectionsForPair(devices, connections, deviceAId, deviceBId);
  openDialog(`
    <h2>${escapeHtml(deviceA ? deviceA.name : "?")} ↔ ${escapeHtml(deviceB ? deviceB.name : "?")}</h2>
    <div class="list">
      ${list
        .map((c) => {
          const a = findPort(devices, c.port_a_id);
          const b = findPort(devices, c.port_b_id);
          if (!a || !b) return "";
          const meta = [
            c.trunk
              ? "Trunk · native " + (c.vlan || "—") + (c.tagged_vlans ? " · getaggt " + escapeHtml(c.tagged_vlans) : "")
              : c.vlan
              ? "VLAN " + c.vlan
              : "",
            c.speed ? escapeHtml(c.speed) : "",
            c.cable_type ? escapeHtml(c.cable_type) : "",
            c.note ? escapeHtml(c.note) : "",
          ]
            .filter(Boolean)
            .join(" · ");
          return `<div class="list-row">
            <div>
              <div class="name">${escapeHtml(a.device.name)} ${escapeHtml(window.dokuRackModel.portDisplay(a.port, a.device))} ↔ ${escapeHtml(
            b.device.name
          )} ${escapeHtml(window.dokuRackModel.portDisplay(b.port, b.device))}</div>
              ${meta ? `<div class="meta">${meta}</div>` : ""}
            </div>
            <button type="button" class="btn btn-danger" data-disconnect-id="${c.id}">Trennen</button>
          </div>`;
        })
        .join("")}
    </div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="p-close">Schließen</button></div>
  `);
  document.getElementById("p-close").addEventListener("click", closeDialog);
  dialogContent.querySelectorAll("[data-disconnect-id]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await api(`/api/connections/${btn.dataset.disconnectId}`, { method: "DELETE" });
      } catch (err) {
        stackDialog.error(err.message);
        return;
      }
      closeDialog();
      showTrashToast("Verbindung getrennt — sie liegt 30 Tage im Papierkorb (Werkzeuge › Papierkorb)");
      renderRackEditor(rack.id);
    });
  });
}

// Hinweiszeile über dem Schrank: normalerweise die kurze Erklärung, während eine Portauswahl
// läuft stattdessen Startpunkt + Anleitung (Nutzerwunsch 2026-09-23 — ersetzt die frühere
// Beschriftungsabfrage beim ersten Klick, die jetzt entfällt). `aria-live` sagt Screenreadern
// auch ohne Fokuswechsel, dass jetzt ein Zielport gefragt ist.
function rackHintHtml(pendingInfo) {
  if (patchUi.on) return ""; // im Patch-Modus erklärt die Vorgabeleiste (racks-patch-ui.js)
  if (!pendingInfo && !meState.canWrite) {
    // Lesende Konten: nur das, was sie tun können (kein Verbinden, kein Verschieben).
    return `<p class="muted no-print">Klick auf einen belegten Port zeigt die Verbindung.</p>`;
  }
  if (!pendingInfo) {
    return `<p class="muted no-print">Klick auf einen freien Port markiert ihn als Startpunkt, Klick auf einen zweiten freien Port verbindet beide. Klick auf einen belegten Port zeigt die Verbindung. Geräte lassen sich per Drag &amp; Drop verschieben.</p>`;
  }
  return `<p class="muted no-print rack-hint-pending" role="status" aria-live="polite">
    › Startpunkt: <strong>${escapeHtml(pendingInfo.device.name)}, ${escapeHtml(window.dokuRackModel.portDisplay(pendingInfo.port, pendingInfo.device))}</strong> —
    jetzt Zielport wählen. Esc oder Klick auf den Startport bricht ab.
    <button type="button" class="btn btn-ghost btn-sm" id="rack-hint-cross">Gegenstelle in anderem Schrank…</button>
    <button type="button" class="btn btn-ghost btn-sm" id="rack-hint-cancel">Abbrechen</button>
  </p>`;
}

// Patchen am Handy (2026-12-22, racks-patch-mobile-ui.js): unter 640 px zeigt der Patch-Modus Listen statt der
// Zeichnung — Geräte des Schranks, dann die Anschlüsse eines Geräts mit Nummer, Zustand und Weg. Gesteckt wird über
// dieselben Funktionen wie am Rechner; über 640 px wird diese Funktion nie aufgerufen.
function renderRackPatchMobile(rack, devices, connections, templates) {
  setHeaderPath([rack.customer_name, `#/kunden/${rack.customer_id}`], rack.name);
  pendingPortId = null;
  const ctx = {
    rackIds: [rack.id],
    redraw: () => renderRackView(rack, devices, connections, templates),
    reload: () => renderRackEditor(rack.id, { quiet: true }),
    setMode: (on) => {
      patchUi.on = on;
      patchUi.pending = on ? patchUi.pending : null;
      patchUi.moving = on ? patchUi.moving : null;
      patchUi.status = "";
      history.pushState(null, "", patchViewHash("rack", rack.id, rackViewSide, on));
      renderRackView(rack, devices, connections, templates);
      if (!on) window.scrollTo(0, 0);
    },
    focusPort: (id) => view.querySelector(`[data-pm-port="${id}"]`)?.focus({ preventScroll: true }),
    openDetails: (id) => onPortClick(id, rack, devices, connections, templates),
  };
  patchUi.ctx = ctx;
  const headHtml = pageHeadHtml({
    crumbs: rackCrumbs(rack, rackRoomContext),
    title: rack.name,
    intro: meState.canWrite ? "Patchen: Anschlüsse als Liste." : "Anschlüsse als Liste.",
    cls: "patch-m-head",
    actionsCls: "no-print",
    actions: `<button type="button" class="btn btn-primary" data-patch-off>${meState.canWrite ? "Fertig" : "Zur Schrankansicht"}</button>`,
  });
  renderPatchMobile(view, rack, ctx, headHtml);
}

function renderRackView(rack, devices, connections, templates) {
  rack3dClose();
  if (patchUi.on && !rackView3d && patchMobileNarrow()) return renderRackPatchMobile(rack, devices, connections, templates);
  const RM = window.dokuRackModel;
  // Vorder-/Rückansicht (Stufe 1): voll gezeichnet werden die Geräte der gezeigten Seite, die der
  // anderen Seite nur angedeutet — mit den Ports, die zu dieser Seite zeigen (Netzteile eines vorn
  // eingebauten Servers erscheinen hinten). Angedeutete Geräte liegen im DOM vor den vollen, damit
  // ein Gerät auf derselben HE sie überdeckt.
  const side = rackViewSide;
  // Tischgeräte auf Fachböden (2026-12-20) belegen keine HE: sie werden im Boden gezeichnet (racks-shelf-ui.js),
  // in beiden Ansichten voll — von vorn ihre Vorderseite, von hinten ihre Rückseite.
  const SH = window.dokuRackShelf;
  const rackDevices = devices.filter((d) => !SH.isDesk(d));
  const shownDevices = rackDevices.filter((d) => RM.sideOf(d) === side);
  const ghostDevices = rackDevices.filter((d) => RM.sideOf(d) !== side);
  // Port-Plätze (Stufe 2): jedes Gerät bekommt seine Lage je Port — nach Bibliotheksmodell, sonst als
  // Ersatzraster (racks-library.js). Welche Ports auf die gezeigte Seite zeigen, entscheidet dasselbe
  // Ergebnis; ohne Modell ist das genau die Regel aus Stufe 1 (portFace in racks-model.js).
  const LIB = window.dokuRackLibrary;
  const layouts = new Map(devices.map((d) => [d.id, LIB.portPositions(d)]));
  const isLayout = (d) => layouts.get(d.id).source === "library";
  const placedOnSide = (d) => layouts.get(d.id).ports.filter((pl) => pl.rackFace === side);
  const facing = (d) => {
    const ids = new Set(placedOnSide(d).map((pl) => pl.portId));
    return d.ports.filter((p) => ids.has(p.id));
  };
  const typesUsed = [...new Set(devices.map((d) => d.type))];
  setHeaderPath([rack.customer_name, `#/kunden/${rack.customer_id}`], rack.name);
  // Real 1U hardware with >24 ports (e.g. a 48-port switch) is physically two rows of ports, not
  // one wide row — mirror that so the rack stays a realistic, compact width instead of needing
  // to fit 48 ports side by side.
  const rj45PerRow = (count) => (count > 24 ? Math.ceil(count / 2) : count);
  const sfpRows = (device) => (device.sfp_port_count > 0 && device.port_count > 24 ? 2 : 1);
  // Beschriftete Ports brauchen eine zweite Zeile und damit breitere Kästchen — aber nur das
  // GERÄT, an dem wirklich etwas beschriftet ist (Spec §5.2). Innerhalb einer Blende sind alle
  // Kästchen gleich groß, zwischen zwei Geräten dürfen sie sich unterscheiden; sonst würde eine
  // einzige Dosenbeschriftung den ganzen Schrank auseinanderziehen. Im Kompakt-Modus steht die
  // Beschriftung nur im `title` — dort ist keine zweite Zeile mehr übrig. Die Zahlen hier und die
  // in styles.css (--port-w) gehören zusammen.
  const compact = rackCompactEnabled();
  // Herstellerplatten: volle Zeichnung (Gitter, LEDs, Beschriftung) nur in normaler Größe und bis 30 Geräte,
  // sonst die einfache Stufe (Gehäuse, Schächte, Buchsen) — der große Schrank bleibt flüssig.
  const panelSimple = compact || devices.length > 30;
  // Geräte mit Modell zeigen die Beschriftung nur im Tooltip und in der Kabelliste: ihre zwei Portreihen
  // haben in einer HE keine Zeile für den Text.
  const deviceHasLabels = (d) => !compact && !isLayout(d) && d.ports.some((p) => p.label);
  const portStepFor = (d) => (compact ? 20 : deviceHasLabels(d) ? 46 : 24);
  const u = rackUnitPx();
  // `f` (0,75 bis 1) streckt oder staucht nur Geräte mit Bibliotheksmodell: ihre Ports sitzen als Anteil der Blende
  // und werden mit ihr schmaler. Reihen ohne Modell behalten ihre feste Breite.
  const rowWidth = (d, f = 1) => {
    if (isLayout(d)) return 12 + LIB.layoutMinWidth(placedOnSide(d), portStepFor(d) * f);
    const ports = facing(d);
    const n = (kind) => ports.filter((p) => p.kind === kind).length;
    const rj45 = ports.length - n("sfp") - n("power");
    return 40 +
      rj45PerRow(rj45) * portStepFor(d) +
      (n("sfp") > 0 ? 16 + Math.ceil(n("sfp") / sfpRows(d)) * portStepFor(d) : 0) +
      (n("power") > 0 ? 16 + n("power") * portStepFor(d) : 0);
  };
  const widest = (f) => Math.max(280, rackDevices.reduce((max, d) => Math.max(max, rowWidth(d, f)), 0), rackShelfMinWidth(devices, layouts, side));
  // Passt der Schrank samt Kabelwegen und Zielangaben nicht in die Breite der Seite, wird er (bis auf drei Viertel)
  // schmaler gezeichnet, statt waagerecht zu scrollen. Die Zielangaben der Stummel brauchen 190 px, die Kabelwege ca. 60.
  const portIds = new Set(devices.flatMap((d) => d.ports.map((p) => p.id)));
  const hasStubs = connections.some((c) => portIds.has(c.port_a_id) !== portIds.has(c.port_b_id));
  // Größe (2026-12-21): ein Zoom für die ganze Zeichnung — Vorgabe 32–40 px je HE, „Einpassen“ oder die gemerkte
  // Wahl; im Patch-Modus am Handy mindestens 2× (racks-canvas-ui.js rackViewZoom). Gezeichnet wird in
  // Grundgröße, verkleinert per CSS zoom — die verfügbare Breite gilt deshalb in Grundgröße geteilt durch den Zoom.
  const zoom = rackViewZoom(rack.height_u);
  const room = rackAvailableWidth() / zoom.zoom - (hasStubs ? 190 : 0) - 60;
  let fitFactor = 1;
  while (fitFactor > 0.75 && widest(fitFactor) > room) fitFactor = Math.round((fitFactor - 0.05) * 100) / 100;
  const bodyWidth = widest(fitFactor);
  // Belegte HE: eine HE zählt, sobald vorn ODER hinten etwas steckt (gemeinsame Zählung, racks-model.js).
  const usedU = RM.usedUnits(devices);
  const pairs = devicePairSummary(devices, connections);
  const vlansInUse = usedVlans(connections);
  const today = new Date().toLocaleDateString("de-DE");

  view.innerHTML = `
    ${rackSkipHtml(rack, devices, side)}
    ${pageHeadHtml({
      crumbs: rackCrumbs(rack, rackRoomContext),
      title: rack.name,
      titleHtml: `${escapeHtml(rack.name)} <span class="muted text-base fw-normal">· ${rack.height_u} HE</span>`,
      belowHtml: rackUsageHtml(usedU, rack.height_u) + rackNeighboursHtml(rackRoomContext),
      actionsCls: "no-print",
      actions: `
        ${toolsMenuHtml([
          { label: "Freien Port finden", id: "free-port-btn" },
          { label: `Kompakt: ${compact ? "An" : "Aus"}`, id: "rack-compact-btn" },
          { label: "Änderungsverlauf", href: `#/verlauf/${rack.customer_id}` },
          { label: "QR-Code", id: "qr-btn" },
          { label: "Fotos", id: "rack-photos-btn" },
          { label: "Drucken", id: "print-btn" },
          { label: "Schrankblatt drucken (vorn, hinten, Kabelliste)", id: "rack-sheet-btn" },
          ...(meState.canWrite ? [{ label: "Viele Kabel stecken (Anklicken oder CSV) …", id: "rack-bulk-btn" }] : []),
          { label: "Patchliste dieses Schranks …", id: "rack-patchlist-btn" },
          { label: "Kabel-Beschriftung drucken", id: "rack-cablelabels-btn" },
          { label: "Dosenliste des Kunden …", id: "rack-outlets-btn" },
          ...(rackRoomContext ? [{ label: `Raum „${rackRoomContext.name}“ öffnen`, href: `#/raum/${rackRoomContext.id}` }] : []),
          ...(meState.canWrite ? [{ label: rackRoomContext ? "Im Raum verschieben …" : "In einen Raum stellen …", id: "rack-room-btn" }] : []),
          ...(meState.canWrite ? [{ label: "Schrank bearbeiten", id: "edit-rack-btn" }] : []),
          ...(meState.isAdmin ? [{ label: "Schrank löschen", id: "delete-rack-btn", danger: true }] : []),
        ])}
        ${meState.canWrite ? `<button class="btn btn-primary" id="add-device-btn">+ Gerät hinzufügen</button>` : ""}` })}
    ${rackView3d ? "" : `<p class="patch-m-entry no-print"><button type="button" class="btn btn-secondary" id="rack-patch-mobile">${meState.canWrite ? "Patchen: Anschlüsse als Liste" : "Anschlüsse als Liste"}</button></p>`}
    <div class="rack-toolbar no-print">
      ${rackSideSwitchHtml(devices, side, rackView3d)}
      ${rackCableLegendHtml(connections)}
      ${rackView3d ? "" : patchRearLegendHtml([rack.id])}
      ${rackView3d ? "" : rackZoomToolsHtml(zoom)}
      <div class="cluster">
        <button type="button" class="btn btn-ghost" id="rack-pair-btn">Zweiten Schrank daneben …</button>
        ${meState.canWrite && !rackView3d ? `<button type="button" class="btn ${patchUi.on ? "btn-primary" : "btn-secondary"}" id="rack-patch-toggle" aria-pressed="${patchUi.on}">Patchen${patchUi.on ? ": an" : ""}</button>` : ""}
        <a class="btn btn-ghost" href="#/kunden/${rack.customer_id}/verbindungen">Verbindungen</a>
        <button class="btn btn-ghost" id="vlan-mode-btn" aria-pressed="${vlanColorMode}">VLAN-Ansicht ${
    vlanColorMode ? "An" : "Aus"
  }</button>
      </div>
    </div>
    ${rackView3d ? "" : rackEmptyHintHtml(devices)}
    ${rackView3d || !patchUi.on ? "" : patchBarHtml("rack")}
    ${rackView3d ? "" : rackHintHtml(pendingPortId !== null ? findPort(devices, pendingPortId) : null)}
    ${patchPathBarHtml()}
    <div class="rack-print-header">
      <div>
        <strong>${escapeHtml(rack.customer_name)} · ${escapeHtml(rack.name)}</strong>
        <div class="muted">${rack.height_u} HE · Stand ${today}</div>
      </div>
      <img src="/api/racks/${rack.id}/qrcode.svg" alt="QR-Code" width="88" height="88">
    </div>
    ${rackView3d ? rack3dPanelHtml(rack, devices, connections) : `<p class="muted rack-scroll-hint no-print">Der Schrank ist breiter als der Bildschirm: in der Karte seitlich wischen.</p>
    <div class="rack-layout">
      <div class="rack-elevation${patchUi.on ? " is-patching" : ""}" role="region" aria-label="Schrank, seitlich scrollbar" tabindex="0" style="--rack-zoom:${zoom.zoom}">
        <div class="rack-ruler" style="height:${rack.height_u * u}px">
          ${Array.from({ length: rack.height_u }, (_, i) => {
            const he = i + 1;
            return `<span class="tick" style="top:${i * u + u / 2}px">${he}</span>`;
          }).join("")}
        </div>
        <div class="rack-body${compact ? " compact" : ""}" id="rack-body" style="height:${
    rack.height_u * u
  }px; width:${bodyWidth}px">
          ${rackSlotsHtml(rack, devices, side)}
          ${ghostDevices.map((d) => renderDevice(d, connections, rack, false, { ghost: true, ports: facing(d), layout: layouts.get(d.id), face: side, simple: panelSimple })).join("")}
          ${shownDevices.map((d) => renderDevice(d, connections, rack, deviceHasLabels(d), { ports: facing(d), layout: layouts.get(d.id), face: side, simple: panelSimple })).join("")}
          ${rackDeskDevicesHtml(rack, devices, connections, { layouts, side, facing, simple: panelSimple })}
        </div>
      </div>
      <div class="device-summary">
        ${rackPowerHtml(devices, connections)}
        ${rackCableListHtml(devices, connections)}
        <div class="rack-pairs">
        <h2>Verbindungsübersicht</h2>
        ${
          pairs.length === 0
            ? `<p class="muted">Noch keine Verbindungen.</p>`
            : pairs
                .map((p) =>
                  p.external
                    ? `<div class="summary-row is-external"><span>${escapeHtml(p.a.name)}</span><span class="muted">↔</span><span>${escapeHtml(
                        p.b.name
                      )}</span><span class="summary-count">${p.count}</span></div>`
                    : `<button type="button" class="summary-row" data-device-a="${p.a.id}" data-device-b="${
                        p.b.id
                      }"><span>${escapeHtml(p.a.name)}</span><span class="muted">↔</span><span>${escapeHtml(
                        p.b.name
                      )}</span><span class="summary-count">${p.count}</span></button>`
                )
                .join("")
        }
        </div>
      </div>
    </div>`}
    ${
      typesUsed.length > 0
        ? `<div class="rack-legend">${typesUsed
            .map(
              (t) =>
                `<span class="item"><span class="swatch" style="background:var(--type-${t})"></span>${TYPE_LABELS[t]}</span>`
            )
            .join("")}</div>`
        : ""
    }
    ${
      vlanColorMode && vlansInUse.length > 0
        ? `<div class="rack-legend">${vlansInUse
            .map(
              (v) =>
                `<span class="item"><span class="swatch" style="background:${vlanColor(v)}"></span>VLAN ${v}</span>`
            )
            .join("")}</div>`
        : ""
    }
  `;

  // Solange ein Startport vorgemerkt ist: Esc bricht ab (global, damit der Fokus nicht extra auf
  // dem Port liegen muss), die beiden Knöpfe im Hinweisstreifen decken ab, was vorher im
  // entfallenen Popover steckte (Gegenstelle in anderem Schrank / Abbrechen).
  if (rackEscHandler) document.removeEventListener("keydown", rackEscHandler);
  rackEscHandler = (ev) => {
    if (ev.key !== "Escape" || pendingPortId === null || patchUi.on) return;
    pendingPortId = null;
    renderRackView(rack, devices, connections, templates);
  };
  document.addEventListener("keydown", rackEscHandler);
  document.getElementById("rack-hint-cross")?.addEventListener("click", () => {
    const startId = pendingPortId;
    openRackTargetPicker(rack.customer_id, {
      excludePortId: startId,
      onPick: (targetPortId, targetText) => {
        pendingPortId = null;
        openCreateConnectionDialog(rack, devices, connections, templates, startId, targetPortId, targetText);
      },
    });
  });
  document.getElementById("rack-hint-cancel")?.addEventListener("click", () => {
    pendingPortId = null;
    renderRackView(rack, devices, connections, templates);
  });

  // Patchen (racks-patch-ui.js): Rückruf-Satz für Patch-Modus, Weg und Dosen dieser Ansicht.
  const patchCtx = {
    rackIds: [rack.id],
    redraw: () => renderRackView(rack, devices, connections, templates),
    reload: () => renderRackEditor(rack.id, { quiet: true }),
    setMode: (on) => {
      patchUi.on = on;
      patchUi.pending = on ? patchUi.pending : null;
      patchUi.moving = on ? patchUi.moving : null;
      patchUi.status = "";
      history.pushState(null, "", patchViewHash("rack", rack.id, rackViewSide, on));
      renderRackView(rack, devices, connections, templates);
      document.getElementById("rack-patch-toggle")?.focus();
    },
    focusPort: (id) => view.querySelector(`.port[data-port-id="${id}"]`)?.focus({ preventScroll: true }),
    openDetails: (id) => onPortClick(id, rack, devices, connections, templates),
  };
  rackPatchCtx = patchCtx;
  patchUi.ctx = patchUi.on ? patchCtx : null;
  pendingPortId = patchUi.on ? null : pendingPortId;
  document.getElementById("rack-patch-toggle")?.addEventListener("click", () => patchCtx.setMode(!patchUi.on));
  // Nur unter 640 px sichtbar (styles.css .patch-m-entry): öffnet den Patch-Modus als Liste, auch für Lesende.
  document.getElementById("rack-patch-mobile")?.addEventListener("click", () => patchCtx.setMode(true));
  if (!rackView3d) wireRackZoomTools(view, zoom, patchCtx.redraw);
  // Zweiter Schrank daneben (racks-pair-ui.js): Auswahl aus den Schränken des Kunden, Nachbarn im Raum zuerst.
  document.getElementById("rack-pair-btn")?.addEventListener("click", () =>
    openRackPairPicker({ ...rack, ...(rackRoomContext ? { room_id: rackRoomContext.id, room_row: rackRoomContext.row, room_pos: rackRoomContext.pos } : {}) }, [rack.id], [rackViewSide]));
  if (patchUi.on) patchWireBar(view, patchCtx);
  patchWirePathBar(view, patchCtx.redraw);
  document.getElementById("rack-bulk-btn")?.addEventListener("click", () => openPatchBulkDialog(patchCtx));
  document.getElementById("rack-patchlist-btn")?.addEventListener("click", () => openPatchListDialog({ rackIds: [rack.id], title: rack.name }));
  document.getElementById("rack-cablelabels-btn")?.addEventListener("click", () => printPatchCableLabels({ rackIds: [rack.id], title: rack.name }));
  document.getElementById("rack-outlets-btn")?.addEventListener("click", () => openPatchOutletListDialog(rack.customer_id, rack.customer_name));

  view.querySelectorAll(".port").forEach((el) => {
    el.addEventListener("click", () => (patchUi.on ? patchClick(Number(el.dataset.portId), patchCtx) : onPortClick(Number(el.dataset.portId), rack, devices, connections, templates)));
    el.addEventListener("mouseenter", () => {
      const conn = connectionForPort(connections, Number(el.dataset.portId));
      if (!conn) return;
      const portId = Number(el.dataset.portId);
      const otherId = conn.port_a_id === portId ? conn.port_b_id : conn.port_a_id;
      const otherEl = view.querySelector(`.port[data-port-id="${otherId}"]`);
      if (otherEl) otherEl.classList.add("highlight");
    });
    el.addEventListener("mouseleave", () => {
      const conn = connectionForPort(connections, Number(el.dataset.portId));
      if (!conn) return;
      const portId = Number(el.dataset.portId);
      const otherId = conn.port_a_id === portId ? conn.port_b_id : conn.port_a_id;
      const otherEl = view.querySelector(`.port[data-port-id="${otherId}"]`);
      if (otherEl) otherEl.classList.remove("highlight");
    });
  });
  view.querySelectorAll("button.summary-row").forEach((el) => {
    el.addEventListener("click", () => {
      openPairConnectionsDialog(
        rack,
        devices,
        connections,
        templates,
        Number(el.dataset.deviceA),
        Number(el.dataset.deviceB)
      );
    });
  });
  // Das Überfallmenü eines Geräts (⋯). Bis Runde 3 standen QR-Etikett und Löschen als zwei eigene
  // Knöpfe in der ohnehin engen Gerätezeile; seit die Patchliste und der Inventar-Sprung dazukommen
  // (Spec §5.2/§5.5), wären es vier — deshalb dasselbe Überfallmenü wie überall sonst, mit
  // ausgeschriebenen Beschriftungen statt zweier Kürzel.
  view.querySelectorAll(".device-more-btn").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const deviceId = Number(el.dataset.deviceId);
      const device = devices.find((d) => d.id === deviceId);
      if (!device) return;
      const items = [];
      // Anschlüsse eines Geräts der anderen Seite, die dieses Gerät auf derselben HE verdeckt (Rückansicht: Netzteile)
      for (const g of ghostDevices) {
        const overlaps = g.position_u < device.position_u + device.height_u && device.position_u < g.position_u + g.height_u;
        const hiddenPorts = overlaps && !el.closest(".is-ghost") ? facing(g) : [];
        if (hiddenPorts.length) items.push({ label: `Anschlüsse von „${g.name}“ (${window.dokuRackModel.SIDE_LABELS[window.dokuRackModel.sideOf(g)]} eingebaut) …`, onClick: () => openCoveredPortsDialog(g, hiddenPorts, rack, devices, connections, templates) });
      }
      if (meState.canWrite) items.push({ label: "Gerät bearbeiten", onClick: () => openEditDeviceDialog(device, rack) });
      if (meState.canWrite && window.dokuRackShelf.isDesk(device)) {
        items.push({ label: "Auf Fachboden umstellen …", onClick: () => openDeskMoveDialog(device, rack, devices) });
      }
      if (meState.canWrite && window.dokuRackShelf.isShelf(device)) {
        items.push({ label: "Tischgerät auf diesen Boden stellen …", onClick: () => openRackQuickAdd(rack, devices, { shelfId: device.id, side: rackViewSide, onDone: () => renderRackEditor(rack.id) }) });
      }
      if (device.ports.length > 0) {
        items.push({ label: "Patchliste drucken", onClick: () => printRackPatchlist(device.id) });
      }
      if (meState.canWrite && device.type === "patchpanel" && device.ports.length > 0) {
        items.push({ label: "Dosen und Rückseite …", onClick: () => openPatchOutletDialog(device.id, patchCtx) });
      }
      if (device.inventory) {
        items.push({
          label: "Inventar öffnen",
          href: `#/kunden/${rack.customer_id}/geraete/${device.inventory.id}`,
        });
      }
      items.push({ label: "Asset-Label drucken (QR)", onClick: () => printDeviceLabel(device.id) });
      if (meState.canWrite) {
        items.push({
          label: "Gerät löschen",
          danger: true,
          onClick: async () => {
            // Fachboden mit Geräten: die Rückfrage nennt sie, dann gehen sie mit (einzeln wiederherstellbar).
            const onShelf = devices.filter((d) => d.shelf_id === device.id);
            const question = onShelf.length
              ? `Auf dem Fachboden „${device.name}“ stehen ${onShelf.length === 1 ? "ein Gerät" : `${onShelf.length} Geräte`}: ${onShelf.map((d) => `„${d.name}“`).join(", ")}. Boden samt ${onShelf.length === 1 ? "diesem Gerät" : "diesen Geräten"}, Ports und Verbindungen in den Papierkorb legen? Alles lässt sich 30 Tage lang wiederherstellen (erst den Boden, dann die Geräte).`
              : `„${device.name}“ samt Ports und Verbindungen in den Papierkorb legen? Es lässt sich 30 Tage lang wiederherstellen.`;
            if (!await stackDialog.confirm(question, onShelf.length ? { title: "Fachboden ausbauen", confirmLabel: "Samt Geräten in den Papierkorb" } : undefined)) return;
            try {
              await api(`/api/devices/${device.id}${onShelf.length ? "?samt_geraeten=1" : ""}`, { method: "DELETE" });
              showTrashToast();
              renderRackEditor(rack.id);
            } catch (err) {
              stackDialog.error(err.message);
            }
          },
        });
      }
      openRackMenu(el, items);
    });
  });
  view.querySelectorAll(".device-name:not(.is-static)").forEach((el) => {
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const deviceId = Number(el.closest(".device").dataset.deviceId);
      const device = devices.find((d) => d.id === deviceId);
      if (device) openEditDeviceDialog(device, rack);
    });
  });

  if (!rackView3d) setupDragAndDrop(rack, devices);
  patchDecorate(view);
  patchMarkRear(view); // Dose/Strecke hinten auch ohne Patch-Modus (Zeichen am Anschluss, Wort im Tooltip)
  patchHighlightPath(view);
  wireRackSideSwitch(view, rack, (next) => {
    if (next === "3d") rackView3d = true;
    else {
      rackViewSide = next;
      rackView3d = false;
    }
    renderRackView(rack, devices, connections, templates);
  });
  // Kabel in 2D (Stufe 1): nach dem Zeichnen ausmessen. Klick auf ein Kabel oder eine Zeile der
  // Kabelliste öffnet die Verbindung über ihr Ende in diesem Schrank.
  if (!rackView3d) rackPanelDetailSync(view);
  // Größe nachmessen (Einpassen passt wirklich, am Handy volle Breite) — vor dem Ausmessen der Kabel.
  if (!rackView3d) rackZoomSettle(view, zoom);
  if (!rackView3d) wireRackCables(view, rack, devices, connections, {
    onOpen: (connId) => {
      const c = connections.find((x) => x.id === connId);
      if (!c) return;
      const local = findPort(devices, c.port_a_id) ? c.port_a_id : c.port_b_id;
      onPortClick(local, rack, devices, connections, templates);
    },
    onToggle: () => renderRackView(rack, devices, connections, templates),
  });
  // Am Handy noch einmal: die Zielangaben der Kabel machen den Schrank breiter (Kabel sind in Grundgröße gezeichnet).
  if (!rackView3d) rackZoomSettle(view, zoom);
  if (!rackView3d) requestAnimationFrame(() => patchHighlightPath(view));
  // 3D (Stufe 3): Szene laden, Auswahl und Sprung in die 2D-Ansicht. Kabelnetz und Legende verdrahtet die 3D-Oberfläche selbst.
  if (rackView3d) {
    wireRack3d(view, rack, devices, connections, {
      onTo2d: (sel) => rackShowIn2d(sel, rack, devices, connections, templates),
      onTo2dView: () => {
        rackView3d = false;
        history.pushState(null, "", patchViewHash("rack", rack.id, rackViewSide, patchUi.on));
        renderRackView(rack, devices, connections, templates);
      },
      onOpenConnection: (connId) => {
        const c = connections.find((x) => x.id === connId);
        if (!c) return;
        const local = findPort(devices, c.port_a_id) ? c.port_a_id : c.port_b_id;
        onPortClick(local, rack, devices, connections, templates);
      },
    });
  }
  // Schnell-Hinzufügen (Stufe 1): freie HE anklicken oder mit Enter wählen.
  wireRackSkip(view);
  wireRackSlots(view, (u) =>
    openRackQuickAdd(rack, devices, {
      positionU: u,
      side: rackViewSide,
      // Nach dem Einbau neu zeichnen und den Fokus auf die nächste freie HE legen (der alte Knopf ist weg,
      // sonst landet der Fokus auf dem body und die Tastaturbedienung beginnt wieder ganz oben).
      onDone: async () => {
        await renderRackEditor(rack.id);
        document.querySelector('.rack-slot[tabindex="0"]')?.focus();
      },
    })
  );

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
  document.getElementById("free-port-btn").addEventListener("click", () => openFreePortDialog(devices, connections));
  document.getElementById("rack-compact-btn").addEventListener("click", () => {
    setRackCompact(!rackCompactEnabled());
    renderRackView(rack, devices, connections, templates);
  });
  document.getElementById("qr-btn").addEventListener("click", () => openQrDialog(rack));
  document.getElementById("rack-photos-btn").addEventListener("click", () => openRackPhotosDialog(rack));
  document.getElementById("print-btn").addEventListener("click", () => window.print());
  document.getElementById("rack-sheet-btn")?.addEventListener("click", () => printRackSheet(rack, devices, connections));
  document.getElementById("rack-room-btn")?.addEventListener("click", () =>
    openPlaceRackDialog(rack, rackRoomContext, () => renderRackEditor(rack.id)));
  document.getElementById("vlan-mode-btn").addEventListener("click", () => {
    vlanColorMode = !vlanColorMode;
    localStorage.setItem("doku_vlan_mode", vlanColorMode ? "1" : "0");
    renderRackView(rack, devices, connections, templates);
  });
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
    try {
      await api(`/api/devices/${device.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: fd.get("name"),
          type: fd.get("type"),
          height_u: fd.get("height_u"),
          position_u: fd.get("position_u"),
          port_count: PORTLESS_TYPES.includes(fd.get("type")) ? 0 : fd.get("port_count"),
          sfp_port_count: PORTLESS_TYPES.includes(fd.get("type")) ? 0 : fd.get("sfp_port_count"),
          poe: fd.get("poe") === "on",
          know_url: fd.get("know_url"),
          power_source: fd.get("power_source"),
          library_model: fd.get("library_model") || "",
          ...(typeMismatch ? { confirm_type_mismatch: true } : {}),
          ...rackDeviceExtraValues(fd),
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
    renderRackEditor(rack.id);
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

function setupDragAndDrop(rack, devices) {
  const rackBody = document.getElementById("rack-body");
  // Only the name/handle area is draggable — not the whole (very wide) device row. Making the
  // full row draggable meant any ordinary click-with-tiny-mouse-move on a port button could
  // start a native HTML5 drag, whose default ghost image is a snapshot of the full-width row,
  // rendered semi-transparent and mis-positioned across the page.
  view.querySelectorAll(".device-handle").forEach((handle) => {
    const el = handle.closest(".device");
    handle.addEventListener("dragstart", (ev) => {
      draggedDeviceId = Number(el.dataset.deviceId);
      dragGrabOffsetPx = ev.clientY - el.getBoundingClientRect().top;
      rackDeskGrabX = ev.clientX - el.getBoundingClientRect().left;
      el.classList.add("dragging");
      ev.dataTransfer.effectAllowed = "move";
      ev.dataTransfer.setDragImage(handle, 10, 10);
    });
    handle.addEventListener("dragend", () => {
      el.classList.remove("dragging");
      draggedDeviceId = null;
    });
  });
  rackBody.addEventListener("dragover", (ev) => {
    if (draggedDeviceId === null) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = "move";
  });
  rackBody.addEventListener("drop", async (ev) => {
    ev.preventDefault();
    if (draggedDeviceId === null) return;
    const device = devices.find((d) => d.id === draggedDeviceId);
    if (!device) return;
    // Tischgerät: auf einen Fachboden fallen lassen (racks-shelf-ui.js) statt auf eine HE.
    if (window.dokuRackShelf.isDesk(device)) {
      draggedDeviceId = null;
      await rackDeskDrop(ev, rack, devices, device, rackBody);
      return;
    }
    const rackTop = rackBody.getBoundingClientRect().top;
    const offsetPx = ev.clientY - rackTop - dragGrabOffsetPx;
    let newPositionU = Math.round(offsetPx / rackUnitPx()) + 1;
    newPositionU = Math.max(1, Math.min(newPositionU, rack.height_u - device.height_u + 1));
    draggedDeviceId = null;
    if (newPositionU === device.position_u) return;
    try {
      await api(`/api/devices/${device.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: device.name, position_u: newPositionU }),
      });
      renderRackEditor(rack.id);
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
}

// Real 1U devices with more than 24 ports (e.g. a 48-port switch) physically stack two rows of
// ports rather than one wide row — split the same way here.
function splitIntoRows(ports, rowCount) {
  if (ports.length === 0) return [];
  const perRow = Math.ceil(ports.length / rowCount);
  const rows = [];
  for (let r = 0; r < rowCount; r++) {
    const slice = ports.slice(r * perRow, (r + 1) * perRow);
    if (slice.length > 0) rows.push(slice);
  }
  return rows;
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

// `opts.ports`: die Ports, die zur gezeigten Seite zeigen (Stufe 1, racks-model.js portFace);
// `opts.ghost`: Gerät der anderen Seite, nur angedeutet (nicht ziehbar, nur seine Ports klickbar);
// `opts.layout` + `opts.face`: Port-Plätze (racks-library.js portPositions) und gezeigte Schrankseite —
// hat das Gerät ein Bibliotheksmodell, sitzen die Ports an ihren Plätzen statt in Reihen (Stufe 2).
// Tischgeräte sind schmal: der Herstellername vorn fällt weg („Securepoint Black Dwarf G5“ → „Black Dwarf G5“), der Rest
// kürzt das CSS mit „…“. Der volle Name steht im Tooltip des Namens und im Dialog (Nachzug 2026-12-20).
function rackDeskShortName(device) {
  const m = window.dokuRackLibrary.findModel(device.library_model);
  const vendor = m && m.vendor ? String(m.vendor) : "";
  const name = String(device.name || "");
  if (vendor && name.toLowerCase().startsWith(vendor.toLowerCase() + " ") && name.length > vendor.length + 3) return name.slice(vendor.length + 1);
  return name;
}

function renderDevice(device, connections, rack, showPortLabels, opts = {}) {
  const u = rackUnitPx();
  const top = (device.position_u - 1) * u;
  const height = device.height_u * u - 1;
  const ghost = !!opts.ghost;
  const visiblePorts = opts.ports || device.ports;
  const EXTRA_BASE = window.dokuRackLibrary.EXTRA_BASE;
  // Sonderanschlüsse (DSL, TAE, USB …) eines Herstellermodells ohne Platte (Modell gelöst): eigene Reihe.
  const extraPorts = visiblePorts.filter((p) => p.port_number >= EXTRA_BASE);
  const rj45Ports = visiblePorts.filter((p) => p.kind !== "sfp" && p.kind !== "power" && p.port_number < EXTRA_BASE);
  const sfpPorts = device.ports.filter((p) => p.kind === "sfp");
  const powerPorts = device.ports.filter((p) => p.kind === "power");
  const visibleSfp = sfpPorts.filter((p) => visiblePorts.includes(p));
  const visiblePower = powerPorts.filter((p) => visiblePorts.includes(p));
  const sideWord = window.dokuRackModel.SIDE_LABELS[window.dokuRackModel.sideOf(device)];

  function portButton(p, displayLabel, placed) {
    const conn = connections.find((c) => c.port_a_id === p.id || c.port_b_id === p.id);
    const isPending = !conn && p.id === pendingPortId;
    const isExtra = p.port_number >= EXTRA_BASE;
    const cls = ["port", p.kind === "sfp" ? "sfp" : "", p.kind === "power" ? "power" : "", isExtra ? "is-extra" : "", placed ? "is-placed" : "", placed && placed.multi ? "is-multirow" : "", placed && placed.orient ? `is-jack-${placed.orient}` : "", conn ? "connected" : isPending ? "pending" : ""]
      .filter(Boolean)
      .join(" ");
    // Herstellermodell: der Name aus der Vorlage („LAN 1", „DSL", „FON 2 (seitlich)") statt „Port 5".
    const kindWord = placed && placed.name
      ? (/^\d+$/.test(placed.name) ? `Port ${placed.name}` : placed.name)
      : window.dokuRackModel.portDisplay(p, device);
    const kindLabel = placed && placed.group ? `${kindWord} (${placed.group})` : kindWord;
    const vlanInfo = conn
      ? conn.trunk
        ? `Trunk, native ${conn.vlan || "—"}${conn.tagged_vlans ? ", getaggt " + conn.tagged_vlans : ""}`
        : conn.vlan
        ? "VLAN " + conn.vlan
        : ""
      : "";
    // Die Gegenstelle steht seit Runde 3 mit im title — vorher stand da nur „verbunden", und wer
    // wissen wollte, wohin das Kabel geht, musste klicken (Spec §5.3).
    const peerText = conn ? rackPeerText(p.id) : "";
    // Trägt der Port nur den Namen aus der Vorlage als Beschriftung, nicht doppelt nennen.
    const ownLabel = p.label && !(placed && placed.name === p.label) && p.label !== kindWord && !(isExtra && kindWord.includes(p.label)) ? p.label : "";
    const title = conn
      ? `${kindLabel}${ownLabel ? " (" + ownLabel + ")" : ""} — verbunden${peerText ? " → " + peerText : ""}${
          vlanInfo ? ", " + vlanInfo : ""
        }${conn.speed ? ", " + conn.speed : ""}`
      : isPending
      ? `${kindLabel}${ownLabel ? " (" + ownLabel + ")" : ""} — Startpunkt, jetzt Zielport wählen (Esc bricht ab)`
      : `${kindLabel}${ownLabel ? " (" + ownLabel + ")" : ""} — frei`;
    const vlanStyle = vlanColorMode && conn && conn.vlan ? `background:${vlanColor(conn.vlan)};border-color:${vlanColor(conn.vlan)}` : "";
    const styleAttr = [placed ? placed.place : "", vlanStyle].filter(Boolean).join(";");
    const style = styleAttr ? ` style="${styleAttr}"` : "";
    // Die Beschriftung steht unter der Nummer (Spec §5.2) und wird per text-overflow gekürzt; im
    // Kompakt-Modus bleibt sie im title, weil in 44 px HE keine zweite Zeile mehr Platz hat.
    const labelLine = showPortLabels
      ? `<span class="port-label">${p.label ? escapeHtml(p.label) : ""}</span>`
      : "";
    return `<button type="button" class="${cls}" data-port-id="${p.id}"${style} title="${escapeHtml(
      title
    )}" aria-label="${escapeHtml(title)}"><span class="port-nr">${displayLabel}</span>${labelLine}</button>`;
  }

  const rj45RowCount = rj45Ports.length > 24 ? 2 : 1;
  const rj45Rows = splitIntoRows(rj45Ports, rj45RowCount);
  const rj45Html = rj45Rows
    .map((row) => `<div class="port-row">${row.map((p) => portButton(p, String(p.port_number))).join("")}</div>`)
    .join("");

  const sfpRowCount = visibleSfp.length > 0 && rj45Rows.length > 1 ? 2 : 1;
  const sfpRows = splitIntoRows(visibleSfp, sfpRowCount);
  const sfpHtml = sfpRows
    .map(
      (row) =>
        `<div class="port-row">${row
          .map((p) => portButton(p, `S${sfpPorts.indexOf(p) + 1}`))
          .join("")}</div>`
    )
    .join("");
  // Stromanschlüsse als eigene Gruppe am rechten Rand: „P1", „P2" … (im title „Strom 1").
  const powerHtml = visiblePower.length
    ? `<div class="port-row">${visiblePower.map((p) => portButton(p, `P${powerPorts.indexOf(p) + 1}`)).join("")}</div>`
    : "";
  const extraHtml = extraPorts.length
    ? `<div class="port-row">${extraPorts.map((p) => portButton(p, escapeHtml(p.label || window.dokuRackModel.portDisplay(p, device)))).join("")}</div>`
    : "";
  // Herstellerplatte (racks-panel.js): Zeichnung der Seite, die zur gezeigten Schrankseite zeigt.
  const layout = opts.layout;
  const panelFace = layout && layout.panel ? layout.panel[opts.face === window.dokuRackModel.sideOf(device) ? "front" : "rear"] : null;
  const panelHtml = panelFace
    ? window.dokuRackPanel.svg(panelFace, { tone: layout.tone, detail: opts.simple ? "simple" : "full" }) + (opts.simple ? "" : window.dokuRackPanel.textsHtml(panelFace))
    : "";
  // Tischgerät: Lage im Fachboden (Anteile, von racks-shelf-ui.js berechnet) statt über die ganze Breite.
  const deskStyle = opts.desk
    ? `top:${opts.desk.top}px; height:${opts.desk.height}px; --dl:${opts.desk.left}; --dw:${opts.desk.width}`
    : `top:${top}px; height:${height}px`;
  const shelfCls = window.dokuRackShelf.isShelf(device) ? " is-shelf" : "";
  const facts = [
    TYPE_LABELS[device.type] || device.type,
    device.poe ? "PoE" : "",
    Number.isInteger(device.power_w) ? `${device.power_w} W` : "",
    device.power_source ? escapeHtml(device.power_source) : "",
  ].filter(Boolean);
  const titleBits = [`Einbau ${sideWord}`, device.depth_mm ? `${device.depth_mm} mm tief` : ""].filter(Boolean).join(", ");

  return `
    <div class="device${showPortLabels ? " has-port-labels" : ""}${panelFace && layout.full && !ghost && !opts.desk && !opts.simple ? ` is-fullpanel is-tone-${layout.tone === "light" ? "light" : "dark"}` : ""}${ghost ? " is-ghost" : ""}${opts.desk ? " is-desk" : ""}${shelfCls}" data-device-id="${
    device.id
  }" style="${deskStyle}; --type-color:var(--type-${device.type})">
      <div class="device-header">
        ${
          ghost
            ? `<span class="device-name${meState.canWrite ? "" : " is-static"}" title="${escapeHtml(`${device.name} — eingebaut ${sideWord}${meState.canWrite ? "; Klick zum Bearbeiten" : ""}`)}">${escapeHtml(device.name)}</span>
               <span class="device-side-mark">${sideWord === "vorn" ? "von vorn eingebaut" : "von hinten eingebaut"}</span>`
            : `<span class="device-name ${meState.canWrite ? "device-handle" : "is-static"}"${meState.canWrite ? ` draggable="true"` : ""} title="${escapeHtml(meState.canWrite ? `Ziehen zum Verschieben, Klick zum Bearbeiten · ${device.name} · ${titleBits}` : `${device.name} · ${titleBits}`)}">${escapeHtml(
                opts.desk ? rackDeskShortName(device) : device.name
              )}</span>
        <span class="device-type">${facts.join(" · ")}</span>`
        }
        ${
          device.inventory
            ? `<span class="device-ip" title="${escapeHtml(inventoryTitle(device.inventory))}">${escapeHtml(
                device.inventory.ip_adresse || "ohne IP"
              )}</span>
               <a class="device-know-link device-inv-link" href="#/kunden/${rack.customer_id}/geraete/${
                device.inventory.id
              }" title="Inventar öffnen">INV</a>`
            : ""
        }
        ${
          device.know_url
            ? `<a class="device-know-link" href="${escapeHtml(
                device.know_url
              )}" target="_blank" rel="noopener noreferrer" title="In der Wissensdatenbank öffnen">KB</a>`
            : ""
        }
        <button type="button" class="device-more-btn no-print" data-device-id="${
          device.id
        }" aria-label="Weitere Aktionen für dieses Gerät" title="Weitere Aktionen">${stackIcon("more", 13)}</button>
      </div>
      ${
        panelFace
          ? `<div class="port-area is-layout is-panel tone-${layout.tone === "light" ? "light" : "dark"}${opts.simple ? " is-simple" : ""}" data-mm="${panelFace.w}">${panelHtml}${rackLibraryPortsHtml(device, layout, opts.face, portButton)}</div>`
          : visiblePorts.length > 0 && opts.layout && opts.layout.source === "library"
          ? `<div class="port-area is-layout">${rackLibraryPortsHtml(device, opts.layout, opts.face, portButton)}</div>`
          : visiblePorts.length > 0
          ? `<div class="port-area">
               ${rj45Html ? `<div class="port-rows">${rj45Html}</div>` : ""}
               ${sfpHtml ? `${rj45Html ? `<div class="port-divider"></div>` : ""}<div class="port-rows">${sfpHtml}</div>` : ""}
               ${powerHtml ? `<div class="port-divider"></div><div class="port-rows port-rows-power">${powerHtml}</div>` : ""}
               ${extraHtml ? `<div class="port-divider"></div><div class="port-rows">${extraHtml}</div>` : ""}
             </div>`
          : ""
      }
    </div>
  `;
}

async function onPortClick(portId, rack, devices, connections, templates) {
  const rackId = rack.id;
  const found = findPort(devices, portId);
  if (!found) return;
  const existingConn = connectionForPort(connections, portId);

  if (existingConn) {
    const otherId = existingConn.port_a_id === portId ? existingConn.port_b_id : existingConn.port_a_id;
    const other = findPort(devices, otherId);
    // Steht das andere Ende in einem anderen Schrank, kennt `devices` es nicht — der Name kommt
    // dann aus dem Gegenstellen-Index (Spec §5.3), nicht mehr als „anderer Schrank".
    const peer = rackPeerFor(portId) || {};
    const RM = window.dokuRackModel;
    const isPower = found.port.kind === "power";
    const purpose = RM.effectivePurpose(existingConn);
    const otherText = other
      ? `${escapeHtml(other.device.name)}, ${escapeHtml(RM.portDisplay(other.port, other.device))}`
      : escapeHtml(rackPeerText(portId) || "anderer Schrank");
    const otherLabel = other ? other.port.label || "" : peer.label || "";
    // Beide Seiten sind beschriftbar (Spec §5.2) — auch die in einem anderen Schrank: deren
    // Port-Kennung steht im Gegenstellen-Index.
    const otherPort = other ? other.port.id : peer.id || null;
    openDialog(`
      <h2>Verbindung</h2>
      <p class="conn-peer">${escapeHtml(found.device.name)}, ${escapeHtml(RM.portDisplay(found.port, found.device))}
        →
        ${otherText}</p>
      ${
        meState.canWrite
          ? `<form id="p-extra-form">
               ${rackConnPurposeFieldsHtml("pe", existingConn, { power: isPower })}
               ${isPower ? "" : rackConnNetFieldsHtml("pe", existingConn)}
               <label for="pe-note">Notiz <span class="muted">(optional)</span></label>
               <input id="pe-note" name="note" type="text" maxlength="2000" value="${escapeHtml(existingConn.note || "")}" placeholder="z.B. Access Point Flur 2">
               <div id="pe-error" class="form-error field-error"></div>
               <div class="actions"><button type="submit" class="btn btn-primary btn-sm">Änderungen speichern</button></div>
             </form>`
          : `<p><span class="rack-cable-badge ${window.dokuRackCables.purposeClass(purpose)}">${RM.PURPOSE_MARKS[purpose]}</span> ${RM.PURPOSE_LABELS[purpose]}${
              Number.isInteger(existingConn.length_cm) ? ` · ${window.dokuRackCables.lengthText(existingConn.length_cm)}` : ""
            }</p>
      ${
        existingConn.trunk
          ? `<p class="muted">Trunk · native VLAN ${existingConn.vlan || "—"}${
              existingConn.tagged_vlans ? " · getaggt " + escapeHtml(existingConn.tagged_vlans) : ""
            }</p>`
          : existingConn.vlan
          ? `<p class="muted">VLAN ${existingConn.vlan}</p>`
          : ""
      }
      ${existingConn.speed ? `<p class="muted">${escapeHtml(existingConn.speed)}</p>` : ""}
      ${existingConn.cable_type ? `<p class="muted">Kabel: ${escapeHtml(existingConn.cable_type)}</p>` : ""}
      ${existingConn.note ? `<p class="muted">${escapeHtml(existingConn.note)}</p>` : ""}`
      }
      ${patchPortBlockHtml(portId)}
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
        ${meState.canWrite && patchMayDelete() && patchUi.graph && rackPatchCtx ? `<button type="button" class="btn btn-secondary" id="p-move">Umstecken</button>` : ""}
        ${meState.canWrite ? `<button type="button" class="btn btn-danger" id="p-disconnect">Trennen</button>` : ""}
      </div>
    `);
    // Eine gespeicherte Beschriftung muss danach am Port stehen, nicht erst nach einem
    // Seitenwechsel — deshalb beim Schließen neu laden, aber nur dann.
    let labelChanged = false;
    const markChanged = () => {
      labelChanged = true;
    };
    patchWirePortBlock(dialogContent, {
      redraw: () => renderRackView(rack, devices, connections, templates),
      reload: () => renderRackEditor(rackId),
    });
    wireRackPortLabelField("pl-a", found.port.id, markChanged);
    if (otherPort) wireRackPortLabelField("pl-b", otherPort, markChanged);
    document.getElementById("p-extra-form")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const values = rackConnPurposeValues(fd);
      const errEl = document.getElementById("pe-error");
      if (values.error) return stackDialog.fieldError(errorScope(errEl), values.error);
      values.note = fd.get("note");
      if (!isPower) Object.assign(values, rackConnNetValues(fd));
      try {
        await api(`/api/connections/${existingConn.id}`, { method: "PATCH", body: JSON.stringify(values) });
      } catch (err) {
        return stackDialog.fieldError(errorScope(errEl), err.message);
      }
      closeDialog();
      renderRackEditor(rackId);
    });
    wireRackConnNetFields("pe");
    // Umstecken: dieses Ende lösen und auf einen anderen Anschluss setzen — derselbe Weg wie im Patch-Modus (das Kabel
    // behält Zweck, VLAN, Farbe und Länge). Der Patch-Modus geht dafür an, der nächste Klick wählt den neuen Anschluss.
    document.getElementById("p-move")?.addEventListener("click", () => {
      closeDialog();
      patchUi.pending = null;
      patchUi.moving = { connId: existingConn.id, fromPortId: portId, keepPortId: otherId, text: patchPortText(portId) };
      if (!patchUi.on) rackPatchCtx.setMode(true);
      else rackPatchCtx.redraw();
    });
    document.getElementById("p-close").addEventListener("click", () => {
      closeDialog();
      if (labelChanged) renderRackEditor(rackId);
    });
    document.getElementById("p-disconnect")?.addEventListener("click", async () => {
      try {
        await api(`/api/connections/${existingConn.id}`, { method: "DELETE" });
      } catch (err) {
        stackDialog.error(err.message);
        return;
      }
      closeDialog();
      showTrashToast("Verbindung getrennt — sie liegt 30 Tage im Papierkorb (Werkzeuge › Papierkorb)");
      renderRackEditor(rackId);
    });
    return;
  }

  // Freier Port, noch nichts vorgemerkt: der Klick markiert ihn direkt als Startpunkt — keine
  // Rückfrage mehr davor (Nutzerwunsch 2026-09-23: „beim ersten Klick auf den ersten Port kommt
  // eine Beschriftungsabfrage — die kann weg, die kommt ja am Ende schon"). Die Beschriftung steht
  // jetzt im Abschlussdialog (openCreateConnectionDialog), zusammen mit „Gegenstelle in anderem
  // Schrank", die aus dem Hinweisstreifen erreichbar ist, solange ein Port vorgemerkt ist.
  if (pendingPortId === null) {
    if (!meState.canWrite) return; // nur zum Ansehen da — der Titel zeigt die Beschriftung schon
    pendingPortId = portId;
    renderRackView(rack, devices, connections, templates);
    return;
  }
  if (pendingPortId === portId) {
    pendingPortId = null;
    renderRackView(rack, devices, connections, templates);
    return;
  }

  const wasPending = pendingPortId;
  pendingPortId = null;
  openCreateConnectionDialog(rack, devices, connections, templates, wasPending, portId, "");
}

// Der Dialog „Verbindung anlegen" — seit Runde 3 eine eigene Funktion, weil ihn zwei Wege
// erreichen: zwei Klicks im selben Schrank (wie bisher) und die Kaskade „Gegenstelle in anderem
// Schrank". `bText` ist gesetzt, wenn die Gegenstelle NICHT in diesem Schrank steht und deshalb
// nicht aus `devices` benannt werden kann.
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

function openCreateConnectionDialog(rack, devices, connections, templates, aId, bId, bText) {
  const aFound = findPort(devices, aId);
  const bFound = findPort(devices, bId);
  if (!aFound) return;
  const RM = window.dokuRackModel;
  const aPower = aFound.port.kind === "power";

  openDialog(`
    <h2>Verbindung anlegen</h2>
    <p class="conn-peer">${escapeHtml(aFound.device.name)}, ${escapeHtml(RM.portDisplay(aFound.port, aFound.device))}
      →
      ${bFound ? `${escapeHtml(bFound.device.name)}, ${escapeHtml(RM.portDisplay(bFound.port, bFound.device))}` : escapeHtml(bText || "anderer Schrank")}</p>
    <form id="conn-form">
      ${rackConnPurposeFieldsHtml("conn", null, { power: aPower })}
      <div id="conn-net-fields"${aPower ? " hidden" : ""}>
      <div class="checkbox-row">
        <input id="conn-trunk" name="trunk" type="checkbox">
        <label for="conn-trunk">Trunk (mehrere VLANs)</label>
      </div>
      <label for="conn-vlan" id="conn-vlan-label">VLAN <span class="muted">(optional)</span></label>
      <input id="conn-vlan" name="vlan" type="number" min="1" max="4094" list="conn-vlan-datalist">
      <datalist id="conn-vlan-datalist">
        ${rackVlansCache
          .map((v) => `<option value="${escapeHtml(v.vlan_id)}">${escapeHtml(v.vlan_id)}${v.name ? " – " + escapeHtml(v.name) : ""}</option>`)
          .join("")}
      </datalist>
      <div id="conn-tagged-row" class="hidden">
        <label for="conn-tagged">Getaggte VLANs <span class="muted">(kommagetrennt, optional)</span></label>
        <input id="conn-tagged" name="tagged_vlans" type="text" placeholder="z.B. 10,20,30">
        ${
          rackVlansCache.length > 0
            ? `<p class="mt-1 mb-0 mx-0 text-xs muted">Angelegte VLANs: ${rackVlansCache
                .map((v) => `${escapeHtml(v.vlan_id)}${v.name ? " (" + escapeHtml(v.name) + ")" : ""}`)
                .join(", ")}</p>`
            : ""
        }
      </div>
      <label for="conn-speed">Geschwindigkeit <span class="muted">(optional)</span></label>
      <select id="conn-speed" name="speed">${selectOptions(SPEED_OPTIONS)}</select>
      <label for="conn-cable">Kabeltyp <span class="muted">(optional)</span></label>
      <select id="conn-cable" name="cable_type">${selectOptions(CABLE_TYPES, "Cat7")}</select>
      </div>
      <label for="conn-note">Notiz <span class="muted">(optional)</span></label>
      <input id="conn-note" name="note" type="text" placeholder="z.B. Access Point Flur 2">
      <div id="conn-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="conn-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Verbinden</button>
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
  `);
  // Wie beim Dialog eines schon belegten Ports: eine unabhängig gespeicherte Beschriftung muss bei
  // „Abbrechen" trotzdem sichtbar werden — dafür reicht ein Re-Render mit den alten `devices` aus
  // dem Closure nicht, es braucht den vollen Neuladen (renderRackEditor).
  let labelChanged = false;
  const markLabelChanged = () => {
    labelChanged = true;
  };
  if (meState.canWrite) {
    // Unabhängig vom Verbinden-Formular speicherbar (eigener Knopf je Seite) — wie im
    // Verbindungsdialog eines schon belegten Ports. So kommt die Beschriftung wirklich am Ende
    // des Anlegens, statt vorher als eigene Abfrage zu stehen (Nutzerwunsch 2026-09-23).
    wireRackPortLabelField("cl-a", aId, markLabelChanged);
    wireRackPortLabelField("cl-b", bId, markLabelChanged);
  }
  const trunkCheckbox = document.getElementById("conn-trunk");
  const taggedRow = document.getElementById("conn-tagged-row");
  const vlanLabel = document.getElementById("conn-vlan-label");
  trunkCheckbox.addEventListener("change", () => {
    taggedRow.classList.toggle("hidden", !trunkCheckbox.checked);
    vlanLabel.innerHTML = trunkCheckbox.checked
      ? 'Native/Untagged VLAN <span class="muted">(optional)</span>'
      : 'VLAN <span class="muted">(optional)</span>';
  });
  document.getElementById("conn-cancel").addEventListener("click", () => {
    pendingPortId = null;
    closeDialog();
    if (labelChanged) renderRackEditor(rack.id);
    else renderRackView(rack, devices, connections, templates);
  });
  document.getElementById("conn-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const extras = rackConnPurposeValues(fd);
    if (extras.error) return stackDialog.fieldError(errorScope(document.getElementById("conn-error")), extras.error);
    try {
      await api("/api/connections", {
        method: "POST",
        body: JSON.stringify({
          port_a_id: aId,
          port_b_id: bId,
          ...extras,
          // Ein Stromkabel hat weder VLAN noch Geschwindigkeit noch Netzwerk-Kabeltyp (die Felder sind dann
          // ausgeblendet, die Vorgabe „Cat7" soll nicht an einem Stromkabel landen).
          vlan: aPower ? "" : fd.get("vlan"),
          speed: aPower ? "" : fd.get("speed"),
          cable_type: aPower ? "" : fd.get("cable_type"),
          note: fd.get("note"),
          trunk: !aPower && fd.get("trunk") === "on",
          tagged_vlans: aPower ? "" : fd.get("tagged_vlans"),
        }),
      });
      pendingPortId = null;
      closeDialog();
      renderRackEditor(rack.id);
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
      <div id="d-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="d-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Hinzufügen</button>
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

  document.getElementById("d-cancel").addEventListener("click", closeDialog);
  document.getElementById("device-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const portless = PORTLESS_TYPES.includes(typeSelect.value);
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
        }),
      });
      closeDialog();
      renderRackEditor(rack.id);
    } catch (err) {
      stackDialog.fieldError(errorScope(document.getElementById("d-error")), err.message);
    }
  });
}

