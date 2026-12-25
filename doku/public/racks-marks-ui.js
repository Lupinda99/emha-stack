// racks-marks-ui.js — Anschlüsse markieren (2026-12-24): reserviert (für etwas, das noch kommt) oder defekt, mit Grund.
//
// Regeln in racks-patch.js (MARKS, markText, isOpen, checkConnect), gespeichert über PUT /api/devices/:id/port-marks – mehrere
// Anschlüsse in einem Schritt. Am Anschluss steht ein Zeichen (Ecke = reserviert, Kreuz = defekt), das Wort samt Grund im
// Hinweis, im aria-label und in der Anschlussliste am Handy. Wege dorthin: „⋯“ am Gerät, Rechtsklick auf einen Anschluss,
// „Markieren …“ neben einem gewählten Startpunkt, am Handy der Knopf über der Anschlussliste.

// Zeichen am Anschluss (racks-stage-ui.js) und in der Zeichenerklärung.
const rackMarkHtml = (mark, cls = "") => (mark ? `<i class="port-mark is-${mark}${cls ? ` ${cls}` : ""}" aria-hidden="true"></i>` : "");

// Speichern und neu laden; `saved` läuft dazwischen (Dialog schließen). Scheitert das Speichern, wirft es und nichts ändert sich.
async function savePortMarks(deviceId, portIds, mark, note, ctx, saved) {
  await api(`/api/devices/${deviceId}/port-marks`, { method: "PUT", body: JSON.stringify({ port_ids: portIds, mark, note }) });
  saved?.();
  const what = portIds.length === 1 ? patchPortText(portIds[0]) : `${portIds.length} Anschlüsse`;
  if (patchUi.on) patchUi.status = mark ? `${what} ${mark}${note ? `: ${note}` : ""}.` : `Markierung aufgehoben: ${what}.`;
  await ctx.reload();
  ctx.focusPort?.(portIds[0]);
}

// Anschlüsse eines Geräts markieren. `portIds` = vorausgewählt, `mark` = vorgewählte Art.
function openPortMarksDialog(deviceId, ctx, { portIds = [], mark = null } = {}) {
  const g = patchUi.graph;
  const dev = g && g.devices.get(deviceId);
  if (!dev || !meState.canWrite) return;
  const P = window.dokuRackPatch;
  const M = window.dokuRackModel;
  const ports = [...dev.ports].sort((a, b) => a.port_number - b.port_number);
  const chosen = new Set(portIds);
  const known = ports.find((p) => chosen.has(p.id) && P.markOf(p));
  let kind = mark ?? (known ? P.markOf(known) : "reserviert");
  const choices = [["reserviert", "Reserviert"], ["defekt", "Defekt"], ["", "Ohne Markierung"]];
  openDialog(`
    <h2>Anschlüsse markieren</h2>
    <p class="muted">${escapeHtml(dev.name)} — reservierte und defekte Anschlüsse schlägt doku beim Patchen nicht mehr vor. An einen defekten lässt sich nichts stecken, an einen reservierten nur nach Rückfrage.</p>
    <form id="pmk-form" novalidate>
      <div class="segmented" role="group" aria-label="Markierung">
        ${choices.map(([v, label]) => `<button type="button" class="seg-btn" data-mark-kind="${v}">${label}</button>`).join("")}
      </div>
      <div data-mark-ports></div>
      <label class="field" data-mark-note-row><span data-mark-note-label></span><input name="note" type="text" maxlength="${P.LIMITS.markNote}" autocomplete="off" value="${escapeHtml(known ? known.mark_note || "" : "")}"></label>
      <div id="pmk-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="pmk-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="pmk-save"></button>
      </div>
    </form>`, { wide: true });
  const form = document.getElementById("pmk-form");
  const grid = form.querySelector("[data-mark-ports]");
  const save = document.getElementById("pmk-save");
  // Reservieren geht nur an freien Anschlüssen, aufheben nur, wo etwas aufzuheben ist.
  const allowed = (p) => (kind === "reserviert" ? !g.connByPort.has(p.id) : kind === "defekt" ? true : !!P.markOf(p));
  const word = (p) => P.markOf(p) || (g.connByPort.has(p.id) ? "belegt" : "frei");
  const button = (p) => {
    const on = chosen.has(p.id);
    const text = P.markText(p) || word(p);
    return `<button type="button" class="btn patch-pick${on ? " is-chosen" : ""}" data-mark-port="${p.id}" aria-pressed="${on}"${allowed(p) ? "" : " disabled"} title="${escapeHtml(text)}" aria-label="${escapeHtml(`${M.portDisplay(p, dev)} — ${text}`)}">
      ${rackMarkHtml(P.markOf(p))}<span class="patch-pick-name">${escapeHtml(M.portShort(p, dev))}</span><span class="patch-pick-word">${word(p)}</span></button>`;
  };
  const draw = () => {
    for (const p of ports) if (!allowed(p)) chosen.delete(p.id);
    form.querySelectorAll("[data-mark-kind]").forEach((b) => {
      const on = b.dataset.markKind === kind;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    grid.innerHTML = ports.some(allowed)
      ? `<div class="patch-pick-grid">${ports.map(button).join("")}</div>`
      : `<p class="muted">${kind ? "Alle Anschlüsse sind belegt." : "Kein Anschluss dieses Geräts ist markiert."}</p>`;
    form.querySelector("[data-mark-note-row]").hidden = !kind;
    form.querySelector("[data-mark-note-label]").textContent = kind === "defekt" ? "Was ist kaputt? (optional)" : "Wofür? (optional)";
    form.note.placeholder = kind === "defekt" ? "z. B. Buchse wackelt" : "z. B. Kamera Halle 2";
    const n = chosen.size;
    const what = n === 1 ? "1 Anschluss" : `${n} Anschlüsse`;
    save.disabled = !n;
    save.textContent = !n ? "Anschluss wählen" : kind === "reserviert" ? `${what} reservieren` : kind === "defekt" ? `${what} als defekt markieren` : "Markierung aufheben";
  };
  form.addEventListener("click", (ev) => {
    const k = ev.target.closest("[data-mark-kind]");
    if (k) {
      kind = k.dataset.markKind;
      return draw();
    }
    const b = ev.target.closest("[data-mark-port]");
    if (!b) return;
    const id = Number(b.dataset.markPort);
    if (chosen.has(id)) chosen.delete(id);
    else chosen.add(id);
    draw();
    grid.querySelector(`[data-mark-port="${id}"]`)?.focus({ preventScroll: true });
  });
  document.getElementById("pmk-cancel").addEventListener("click", closeDialog);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    try {
      await savePortMarks(dev.id, [...chosen], kind, form.note.value.trim(), ctx, closeDialog);
    } catch (err) {
      save.disabled = false;
      stackDialog.fieldError(errorScope(document.getElementById("pmk-error")), err.message);
    }
  });
  draw();
  if (chosen.size) form.note.focus();
}

// Klick auf einen markierten, freien Anschluss: Grund nennen und fragen, was werden soll – am Rechner als Fenster am Anschluss,
// am Handy als Dialog. An einem reservierten lässt sich hier das Kabel beginnen, für das er gedacht war.
function openPortMarkWindow(portId, ctx) {
  const hit = patchUi.graph && patchUi.graph.ports.get(portId);
  if (!hit) return;
  const P = window.dokuRackPatch;
  const reserved = P.markOf(hit.port) === "reserviert";
  const acts = [
    ...(reserved ? [["cable", `Kabel ${patchVerb([{ port_a_id: portId, planned: patchUi.plan }])}`]] : []),
    ["edit", "Markierung ändern …"],
    ["clear", reserved ? "Aufheben" : "Wieder in Ordnung"],
  ];
  const run = (act) => {
    if (act === "cable") return ctx.beginCable(portId);
    if (act === "edit") return openPortMarksDialog(hit.device.id, ctx, { portIds: [portId] });
    savePortMarks(hit.device.id, [portId], "", "", ctx).catch((err) => stackDialog.error(err.message));
  };
  const buttons = (sm) => acts.map(([act, label], i) => `<button type="button" class="btn ${i === 0 ? "btn-secondary" : "btn-ghost"}${sm ? " btn-sm" : ""}" data-mark-act="${act}">${label}</button>`).join("");
  const wire = (el, close) =>
    el.addEventListener("click", (ev) => {
      const act = ev.target.closest("[data-mark-act]")?.dataset.markAct;
      if (!act) return;
      close();
      run(act);
    });
  const anchor = ctx.anchorFor?.(portId);
  if (anchor) {
    const el = openRackPopover(anchor, `${rackPortTipHtml(portId)}<div class="rack-pop-actions">${buttons(true)}</div>`, "rack-tip rack-pop");
    if (!el) return;
    rackPlaceBeside(el, anchor);
    el.setAttribute("role", "group");
    el.setAttribute("aria-label", patchPortText(portId));
    wire(el, closeRackPopover);
    return;
  }
  openDialog(`
    <h2>${reserved ? "Reservierter Anschluss" : "Defekter Anschluss"}</h2>
    <p class="conn-peer">${escapeHtml(patchPortText(portId))}</p>
    <p>${escapeHtml(hit.port.mark_note || (reserved ? "Reserviert, ohne Angabe wofür." : "Als defekt markiert, ohne Angabe warum."))}</p>
    <div class="actions"><button type="button" class="btn btn-ghost" data-mark-close>Schließen</button>${buttons(false)}</div>`);
  dialogContent.querySelector("[data-mark-close]").addEventListener("click", closeDialog);
  wire(dialogContent.querySelector(".actions"), closeDialog);
}

// Rechtsklick auf einen Anschluss: was man genau hier tun kann (das Gerät hat sein eigenes Menü am „⋯“).
function rackPortMenuItems(portId, ws) {
  const g = patchUi.graph;
  const hit = g && g.ports.get(portId);
  if (!hit) return [];
  const { ctx } = ws;
  const mark = window.dokuRackPatch.markOf(hit.port);
  const conn = g.connByPort.get(portId);
  const marks = (kind) => () => openPortMarksDialog(hit.device.id, ctx, { portIds: [portId], mark: kind });
  const items = [];
  if (conn) {
    if (conn.planned) items.push({ label: "Ist gesteckt", onClick: () => rackPlanTick({ cables: [conn.id] }, ctx) });
    items.push({ label: "Verbindung bearbeiten …", onClick: () => ctx.openDetails(portId) });
    if (patchMayDelete()) items.push({ label: "Umstecken", onClick: () => patchStartMove(conn, portId, ctx) });
  } else if (mark !== "defekt") {
    items.push({ label: "Kabel hier beginnen", onClick: () => ctx.beginCable(portId) });
    if (rackOutsideAllowed(portId)) items.push({ label: "Gerät außerhalb anschließen …", onClick: () => openRackOutsideDialog(portId, ctx) });
  }
  if (mark) {
    items.push({ label: "Markierung ändern …", onClick: marks(null) });
    items.push({ label: "Markierung aufheben", onClick: () => savePortMarks(hit.device.id, [portId], "", "", ctx).catch((err) => stackDialog.error(err.message)) });
  } else {
    if (!conn) items.push({ label: "Reservieren …", onClick: marks("reserviert") });
    items.push({ label: "Als defekt markieren …", onClick: marks("defekt") });
  }
  if (hit.device.type === "patchpanel" && hit.port.kind !== "power") items.push({ label: "Dosen und Rückseite …", onClick: () => openPatchOutletDialog(hit.device.id, ctx) });
  return items;
}

// Wie viele Anschlüsse der gezeigten Schränke markiert sind, je Art (Zeichenerklärung der Kabelübersicht).
function rackMarkCounts(rackIds) {
  const n = { reserviert: 0, defekt: 0 };
  const wanted = new Set(rackIds);
  for (const { port, device } of patchUi.graph ? patchUi.graph.ports.values() : []) {
    const mark = window.dokuRackPatch.markOf(port);
    if (mark && wanted.has(device.rack_id)) n[mark]++;
  }
  return n;
}
