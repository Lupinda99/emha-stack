// racks-plug-ui.js — „Dose anschließen“ (2026-12-24): Dose suchen, doku kennt den Weg bis zum Patchfeld und schlägt den nächsten
// freien Switch-Port vor (auf Wunsch nur mit PoE), ein Klick steckt das Kabel. Gesteckt wird wie im Patch-Modus (patchRun,
// Angaben aus „Nächstes Kabel“). Rechenteil: racks-plug.js.

async function openOutletPlugDialog(ctx, { outletPortId = null } = {}) {
  if (!meState.canWrite || !patchUi.customerId) return;
  const customerId = patchUi.customerId;
  const g = await patchLoadGraph(customerId);
  const D = window.dokuRackPlug;
  const M = window.dokuRackModel;
  const P = window.dokuRackPatch;
  if (!D.outletRows(g).length) {
    const panel = [...g.devices.values()].find((d) => d.type === "patchpanel" && (d.ports || []).length && ctx.rackIds.includes(d.rack_id));
    openDialog(`
      <h2>Dose anschließen</h2>
      <p>Bei diesem Kunden sind noch keine Dosen eingetragen. Welche Dose auf welchem Anschluss aufliegt, steht hinten am Patchfeld: „⋯“ am Patchfeld, dann „Dosen und Rückseite …“.</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="op-close">Schließen</button>
        ${panel ? `<button type="button" class="btn btn-primary" id="op-panel">Dosen an „${escapeHtml(panel.name)}“ eintragen …</button>` : ""}
      </div>`);
    document.getElementById("op-close").addEventListener("click", closeDialog);
    document.getElementById("op-panel")?.addEventListener("click", () => openPatchOutletDialog(panel.id, ctx));
    return;
  }

  openDialog(`
    <h2>Dose anschließen</h2>
    <form id="op-form" novalidate>
      <label class="field"><span>Dose oder Raum</span><input id="op-search" type="search" autocomplete="off" placeholder="z. B. 2.14" aria-controls="op-results"></label>
      <div id="op-results" class="list rack-qa-results" aria-label="Dosen"></div>
      <div data-op-choice hidden>
        <div class="form-grid">
          <label class="field"><span>Switch</span><select name="device"></select></label>
          <label class="field"><span>Anschluss</span><select name="port"></select></label>
          <label class="field"><span>VLAN (optional)</span><input name="vlan" type="number" min="1" max="4094" list="op-vlans"></label>
          <datalist id="op-vlans">${rackVlansCache.map((v) => `<option value="${escapeHtml(v.vlan_id)}">${escapeHtml(`${v.vlan_id}${v.name ? ` – ${v.name}` : ""}`)}</option>`).join("")}</datalist>
        </div>
        <label class="check"><input type="checkbox" name="poe"> Nur Switches mit PoE (Kamera, Access Point, Telefon)</label>
      </div>
      <div data-op-preview aria-live="polite"></div>
      <div data-op-plan hidden></div>
      <div id="op-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="op-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="op-go" disabled>Kabel stecken</button>
      </div>
    </form>`, { wide: true });
  const form = document.getElementById("op-form");
  const search = document.getElementById("op-search");
  const results = document.getElementById("op-results");
  const choice = form.querySelector("[data-op-choice]");
  const preview = form.querySelector("[data-op-preview]");
  const planBox = form.querySelector("[data-op-plan]");
  const go = document.getElementById("op-go");
  let onlyPlan = patchUi.plan; // Stand des Schalters; an einem geplanten Gerät steht statt seiner der Grund da
  const plugOp = (toId) => ({ ...patchConnectOp(chosen.portId, toId), planned: onlyPlan });
  let rows = [];
  let chosen = null; // Zeile aus outletRows
  let list = []; // mögliche Switches dazu
  let handPicked = null; // von Hand gewählter Switch zu dieser Dose
  const MAX_ROWS = 60;
  const freeEnd = () => !!chosen && !chosen.connected && !chosen.blocked;

  const drawRows = () => {
    rows = D.outletRows(g, search.value);
    results.innerHTML = rows.length
      ? rows.slice(0, MAX_ROWS).map((r) => `<button type="button" class="list-row rack-qa-hit${chosen && chosen.outlet.port_id === r.outlet.port_id ? " is-selected" : ""}" data-outlet="${r.outlet.port_id}" aria-pressed="${!!chosen && chosen.outlet.port_id === r.outlet.port_id}">
          <span class="name">${escapeHtml(P.outletText(r.outlet))}</span>
          <span class="meta">${r.connected ? `${r.planned ? "geplant" : "angeschlossen"} → ${escapeHtml(r.at)}` : r.blocked ? `${r.other ? "verbunden mit" : "endet an"} ${escapeHtml(r.at)}${r.planned ? " (geplant)" : ""}` : `frei · ${escapeHtml(r.at)}`}</span></button>`).join("") +
        (rows.length > MAX_ROWS ? `<p class="muted">Und ${rows.length - MAX_ROWS} weitere – bitte die Suche eingrenzen.</p>` : "")
      : `<p class="muted">Keine Dose gefunden.</p>`;
  };
  const fillPorts = () => {
    const t = list.find((x) => x.device.id === Number(form.device.value));
    // Ein Anschluss, an dem der Switch schon etwas sieht, ist nicht wirklich frei: er bleibt wählbar, vorgeschlagen wird der nächste.
    const first = t && (t.ports.find((p) => !rackPortInUse(p.id)) || t.ports[0]);
    form.port.innerHTML = t ? t.ports.map((p) => `<option value="${p.id}"${p === first ? " selected" : ""}>${escapeHtml([M.portDisplay(p, t.device), p.label, rackPortInUse(p.id) ? "am Switch aktiv" : ""].filter(Boolean).join(" · "))}</option>`).join("") : "";
  };
  const fillDevices = () => {
    const keep = handPicked;
    list = freeEnd() ? D.targets(g, chosen.portId, { poe: form.poe.checked }) : [];
    // Der nächste Switch, an dem wirklich etwas frei ist – sind laut Switch-Abgleich alle seine Anschlüsse aktiv, der übernächste.
    const best = list.find((x) => x.device.id === keep) || list.find((x) => x.ports.some((p) => !rackPortInUse(p.id))) || list[0];
    form.device.innerHTML = list
      .map(({ device, ports, where }) => `<option value="${device.id}"${best && device.id === best.device.id ? " selected" : ""}>${escapeHtml([device.name, P.isPlanned(device) ? "nur geplant" : "", `${ports.length} frei`, device.poe ? "PoE" : "", where && `${where}: ${(g.racks.get(device.rack_id) || {}).name || ""}`].filter(Boolean).join(" · "))}</option>`)
      .join("");
    fillPorts();
  };
  const draw = () => {
    const open = freeEnd();
    choice.hidden = !open;
    const toId = Number(form.port.value) || null;
    go.disabled = !open || !toId;
    planBox.hidden = go.disabled;
    if (!go.disabled) planBox.innerHTML = rackPlanCableFieldHtml([chosen.portId, toId], onlyPlan);
    go.textContent = `Kabel ${go.disabled ? (onlyPlan ? "planen" : "stecken") : patchVerb([plugOp(toId)])}`;
    if (!chosen) preview.innerHTML = "";
    else if (chosen.connected) preview.innerHTML = `<p>${chosen.planned ? `Für ${escapeHtml(`Dose ${chosen.outlet.label}`)} ist schon ein Kabel geplant` : `${escapeHtml(`Dose ${chosen.outlet.label}`)} ist schon angeschlossen`}: <span class="patch-path-text">${escapeHtml(P.pathText(g, P.tracePath(g, chosen.outlet.port_id)))}</span></p>`;
    else if (chosen.other) preview.innerHTML = `<p>! Diese Dose ist am Patchfeld mit ${escapeHtml(chosen.at)} verbunden, nicht mit einem Switch. Für einen Switch-Anschluss bitte erst dieses Kabel trennen oder umstecken.</p>`;
    else if (chosen.blocked) preview.innerHTML = `<p>! Das Kabel dieser Dose endet an ${escapeHtml(chosen.at)}, und hinter diesem Anschluss ist nichts eingetragen. Bitte dort die Strecke ergänzen („⋯“ am Patchfeld, „Dosen und Rückseite …“) oder das Kabel umstecken.</p>`;
    else if (!toId) preview.innerHTML = `<p class="form-error">! Kein freier Anschluss${form.poe.checked ? " an einem Switch mit PoE" : ""} gefunden. ${form.poe.checked ? "PoE ist je Gerät eingetragen (Gerät bearbeiten)." : "Reservierte und defekte Anschlüsse zählen nicht."}</p>`;
    else {
      const op = patchConnectOp(chosen.portId, toId);
      const facts = [M.PURPOSE_LABELS[op.purpose || "daten"], P.colorLabel(op.cable_color), op.cable_type, window.dokuRackCables.lengthText(op.length_cm)].filter(Boolean).join(" · ");
      const held = P.markText(g.ports.get(chosen.portId).port);
      preview.innerHTML = `<p class="op-way"><strong>Weg:</strong> <span class="patch-path-text">${escapeHtml(D.plannedPath(g, chosen.outlet, toId))}</span><br><span class="muted text-sm">Kabel: ${escapeHtml(facts)} (aus „Nächstes Kabel“)</span></p>
        ${held ? `<p class="text-sm">! ${escapeHtml(`${P.hopPortText(g, chosen.portId)} ist ${held}`)}${/^reserviert/.test(held) ? " — mit dem Stecken ist die Reservierung eingelöst." : ""}</p>` : ""}`;
      if (/^defekt/.test(held)) go.disabled = true;
    }
  };
  const choose = (portId) => {
    chosen = rows.find((r) => r.outlet.port_id === portId) || null;
    handPicked = null;
    drawRows();
    fillDevices();
    draw();
  };
  results.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-outlet]");
    if (!b) return;
    choose(Number(b.dataset.outlet));
    results.querySelector(`[data-outlet="${b.dataset.outlet}"]`)?.focus({ preventScroll: true });
  });
  // Enter nimmt den ersten Treffer; bleibt beim Tippen genau eine Dose übrig, ist sie schon gewählt.
  search.addEventListener("input", () => {
    drawRows();
    if (rows.length === 1) return choose(rows[0].outlet.port_id);
    // Was nicht mehr unter den Treffern ist, bleibt nicht heimlich gewählt.
    if (chosen && !rows.some((r) => r.outlet.port_id === chosen.outlet.port_id)) choose(null);
  });
  search.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" || (chosen && !go.disabled)) return;
    ev.preventDefault();
    const first = rows.find((r) => !r.connected && !r.blocked) || rows[0];
    if (first) choose(first.outlet.port_id);
  });
  form.device.addEventListener("change", () => {
    handPicked = Number(form.device.value);
    fillPorts();
    draw();
  });
  form.port.addEventListener("change", draw);
  planBox.addEventListener("change", (ev) => {
    onlyPlan = ev.target.checked;
    draw();
    planBox.querySelector("input")?.focus({ preventScroll: true });
  });
  form.poe.addEventListener("change", () => {
    fillDevices();
    draw();
  });
  document.getElementById("op-cancel").addEventListener("click", closeDialog);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (go.disabled || !chosen) return;
    const toId = Number(form.port.value);
    const vlan = form.vlan.value.trim();
    if (vlan && !(/^\d+$/.test(vlan) && Number(vlan) >= 1 && Number(vlan) <= 4094)) {
      return stackDialog.fieldError(errorScope(document.getElementById("op-error")), "VLAN muss eine Zahl zwischen 1 und 4094 sein.");
    }
    const way = D.plannedPath(g, chosen.outlet, toId);
    go.disabled = true;
    const res = await patchRun(customerId, [{ ...plugOp(toId), ...(vlan ? { vlan: Number(vlan) } : {}), reserved: [chosen.portId] }], { label: `Dose ${chosen.outlet.label} anschließen` });
    if (!res) {
      go.disabled = false;
      return;
    }
    closeDialog();
    const done = `${patchDoneWord(res.results[0].connection)}: ${way}`;
    if (patchUi.on) patchUi.status = `${done}. Strg+Z nimmt es zurück.`;
    await ctx.reload();
    if (!patchUi.on) {
      stackDialog.notice(done);
      if (view.querySelector("#rack-side")) rackSelectCable(res.results[0].connection.id, { scroll: true });
    }
  });

  drawRows();
  if (outletPortId) choose(outletPortId);
  search.focus();
}
