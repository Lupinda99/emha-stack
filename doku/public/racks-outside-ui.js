// racks-outside-ui.js — Gerät außerhalb des Schranks (2026-12-24): ein Kabel geht vom Switch direkt zu einem PC, einem Drucker oder
// einer Kamera, ohne Patchfeld und Dose. Das Gerät kommt aus dem Inventar des Kunden oder bekommt hier einen Namen; Raum, VLAN,
// Zweck, Farbe und Länge gelten wie an jedem Kabel.
//
// Gesteckt wird über patchRun wie im Patch-Modus (mit Rückgängig), geändert im Verbindungsdialog (app-racks.js onPortClick) mit
// denselben Feldern. Regeln: racks-patch.js „Gerät außerhalb des Schranks“.

// Knopf neben einem gewählten Startpunkt. Am Patchfeld gibt es ihn nicht: dort steht hinten, wohin die Leitung geht („Dosen und
// Rückseite …“), und vorn gehört das Kabel zum Switch hinein.
const rackOutsideAllowed = (portId) => {
  const hit = patchUi.graph && patchUi.graph.ports.get(portId);
  return !!hit && hit.device.type !== "patchpanel";
};
const rackOutsideButtonHtml = (portId) =>
  rackOutsideAllowed(portId) ? `<button type="button" class="btn btn-ghost btn-sm" data-rack-outside title="Das Kabel geht direkt zu einem Gerät, das nicht im Schrank hängt: PC, Drucker, Kamera …">Gerät außerhalb …</button>` : "";

// Inventargeräte des Kunden zur Auswahl; die im Schrank eingebauten fehlen (dort steckt man am Gerät selbst). Ohne Antwort leer –
// ein Name lässt sich trotzdem eintragen.
async function rackOutsideChoices(customerId) {
  try {
    return (await api(`/api/customers/${customerId}/general-devices-list`)).items.filter((g) => !g.in_rack);
  } catch {
    return [];
  }
}

// Felder „Gerät“, „Name“ und „Raum/Ort“. `end` = { end_device_id, end_name, end_room } eines vorhandenen Kabels oder null.
function rackOutsideFieldsHtml(p, items, end) {
  const g = patchUi.graph;
  const current = end && end.end_device_id;
  // Schon angeschlossene Geräte bleiben wählbar (zwei Netzwerkkarten), sagen es aber.
  const plugged = new Map([...((g && g.devices.values()) || [])].filter((d) => d.outside && d.inventory_id).map((d) => {
    const conn = g.connByPort.get(d.ports[0].id);
    return [d.inventory_id, window.dokuRackPatch.hopPortText(g, conn.port_a_id)];
  }));
  const label = (d) => [d.name || "Ohne Namen", d.geraetetyp, d.ip_adresse, d.location_name || d.standort, plugged.has(d.id) && d.id !== current ? `hängt an ${plugged.get(d.id)}` : ""].filter(Boolean).join(" · ");
  const known = !current || items.some((d) => d.id === current);
  return `<div class="form-grid" data-outside-fields="${p}">
    ${items.length || current ? `<div class="field">
      <label for="${p}-end-device">Gerät aus dem Inventar</label>
      <select id="${p}-end-device" name="end_device_id" data-search>
        <option value="">— nicht im Inventar —</option>
        ${known ? "" : `<option value="${current}" selected>${escapeHtml(end.end_name)}</option>`}
        ${items.map((d) => `<option value="${d.id}"${d.id === current ? " selected" : ""}>${escapeHtml(label(d))}</option>`).join("")}
      </select>
    </div>` : ""}
    <div class="field" data-outside-name>
      <label for="${p}-end-name">Name</label>
      <input id="${p}-end-name" name="end_name" type="text" maxlength="${window.dokuRackPatch.LIMITS.endName}" autocomplete="off" placeholder="z.B. PC Empfang" value="${escapeHtml(end && !current ? end.end_name : "")}">
    </div>
    <div class="field">
      <label for="${p}-end-room">Raum/Ort <span class="muted">(optional)</span></label>
      <input id="${p}-end-room" name="end_room" type="text" maxlength="${window.dokuRackPatch.LIMITS.endRoom}" autocomplete="off" placeholder="z.B. Büro 2" value="${escapeHtml(end ? end.end_room : "")}">
    </div>
  </div>`;
}

// Der Name wird nur gebraucht, solange kein Inventargerät gewählt ist.
function wireRackOutsideFields(p) {
  const select = document.getElementById(`${p}-end-device`);
  const row = document.querySelector(`[data-outside-fields="${p}"] [data-outside-name]`);
  if (!select || !row) return;
  const sync = () => {
    row.hidden = !!select.value;
  };
  select.addEventListener("change", sync);
  sync();
}

function rackOutsideValues(fd) {
  const id = Number(fd.get("end_device_id")) || null;
  return { device_id: id, name: id ? "" : String(fd.get("end_name") || ""), room: String(fd.get("end_room") || "") };
}

// Ein freier Anschluss bekommt ein Kabel nach draußen. `ctx` = Rückrufe der Arbeitsfläche (app-racks.js rackWorkCtx).
async function openRackOutsideDialog(portId, ctx) {
  const customerId = patchUi.customerId;
  const g = patchUi.graph;
  const hit = g && g.ports.get(portId);
  if (!hit || !meState.canWrite) return;
  const turn = routeTurn;
  const items = await rackOutsideChoices(customerId);
  if (turn !== routeTurn) return; // inzwischen ist eine andere Seite offen
  const P = window.dokuRackPatch;
  const power = hit.port.kind === "power";
  const d = patchDefaults();
  const reserved = P.markOf(hit.port) === "reserviert";
  openDialog(`
    <h2>Gerät außerhalb anschließen</h2>
    <p class="conn-peer">${escapeHtml(P.portText(g, portId))} → Gerät, das nicht im Schrank hängt</p>
    ${reserved ? `<p class="text-sm">! ${escapeHtml(P.markText(hit.port))} — mit dem Stecken ist die Reservierung eingelöst.</p>` : ""}
    <form id="oe-form" novalidate>
      ${rackOutsideFieldsHtml("oe", items, null)}
      ${rackConnPurposeFieldsHtml("oe", { purpose: "", cable_color: d.cable_color }, { power })}
      ${power ? "" : rackConnNetFieldsHtml("oe", { cable_type: d.cable_type })}
      <label for="oe-note">Notiz <span class="muted">(optional)</span></label>
      <input id="oe-note" name="note" type="text" maxlength="2000">
      ${rackPlanCableFieldHtml([portId], patchUi.plan)}
      <div id="oe-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="oe-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="oe-go">Kabel stecken</button>
      </div>
    </form>`, { wide: true });
  wireRackOutsideFields("oe");
  wireRackConnNetFields("oe");
  wireRackPlanCable(document.getElementById("oe-form"), document.getElementById("oe-go"), ["Kabel stecken", "Kabel planen"]);
  document.getElementById(items.length ? "oe-end-device" : "oe-end-name").focus();
  document.getElementById("oe-cancel").addEventListener("click", closeDialog);
  const form = document.getElementById("oe-form");
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const go = form.querySelector('[type="submit"]');
    if (go.disabled) return;
    const fd = new FormData(form);
    const errEl = document.getElementById("oe-error");
    const end = rackOutsideValues(fd);
    const cable = rackConnPurposeValues(fd);
    const { error } = P.outsideEndFrom(end).error ? P.outsideEndFrom(end) : cable;
    if (error) return stackDialog.fieldError(errorScope(errEl), error);
    go.disabled = true;
    const res = await patchRun(
      customerId,
      [{ op: "connect", port_a_id: portId, end, ...cable, ...(power ? {} : rackConnNetValues(fd)), note: fd.get("note"), ...rackPlanCableValue(fd), reserved: reserved ? [portId] : [] }],
      { label: `${patchPortText(portId)} ↔ ${end.name || items.find((x) => x.id === end.device_id)?.name || "Gerät außerhalb"}` }
    );
    go.disabled = false;
    if (!res) return;
    const { connection } = res.results[0];
    const text = `${patchDoneWord(connection)}: ${patchPortText(portId)} → ${P.outsideText(connection)}`;
    closeDialog();
    patchUi.pending = null;
    pendingPortId = null;
    if (patchUi.on) patchUi.status = `${text}. Strg+Z nimmt es zurück.`;
    await ctx.reload();
    if (patchUi.on) return ctx.focusPort?.(portId);
    stackDialog.notice(text);
    if (view.querySelector("#rack-side")) rackSelectCable(connection.id, { scroll: true });
  });
}
