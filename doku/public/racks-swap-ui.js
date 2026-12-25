// racks-swap-ui.js — „Gerät tauschen“ (2026-12-24): neues Gerät wählen (racks-quickadd-ui.js), Anschlüsse zuordnen, sofort
// tauschen oder die Umsteckliste vorbereiten. Regeln in racks-swap.js, gespeichert über rack-swap-routes.js.
//
//   Jetzt tauschen            Kabel, Dosen, Beschriftungen wechseln in einem Schritt, das alte Gerät liegt im Papierkorb; eine
//                             Leiste über dem Schrank bietet „Zurücknehmen“ und die Umsteckliste an.
//   Für später vorbereiten    Die Doku bleibt, wie sie ist. Die Umsteckliste (#/schrank/<id>?umstecken=<tausch>) hakt man vor Ort
//                             ab, auch zu zweit; „Tausch abschließen“ stellt die Doku um.
// Zustände stehen immer als Wort am Anschluss (offen, → 7, entfällt), nie nur als Farbe.

let rackSwaps = []; // Tausche der gezeigten Schränke (GET /api/racks/:id → swaps)
let rackSwapJust = null; // eben ausgeführt: seine Leiste steht, bis man sie ausblendet oder die Seite verlässt

const rackSwapHref = (s, rackId) => `#/schrank/${rackId}?umstecken=${s.id}`;
const rackSwapPlanned = (deviceId) => rackSwaps.find((s) => s.status === "geplant" && s.device_id === deviceId) || null;
const rackSwapDone = (deviceId) => rackSwaps.filter((s) => s.status === "fertig" && s.device_id === deviceId && s.can_undo).at(-1) || null;

// Einträge im „⋯“ eines Geräts.
function rackSwapMenuItems(device, rack, devices, ws) {
  if (window.dokuRackShelf.isShelf(device)) return [];
  const items = [];
  const plan = rackSwapPlanned(device.id);
  const done = rackSwapDone(device.id);
  if (plan) {
    items.push({ label: `Umsteckliste (${plan.steps_done} von ${plan.steps} erledigt) …`, href: rackSwapHref(plan, rack.id) });
    if (meState.canWrite) items.push({ label: "Vorbereiteten Tausch ändern …", onClick: () => openSwapPlan(plan.id, device, rack, devices, ws) });
  } else if (meState.canWrite && !device.planned) items.push({ label: "Gerät tauschen …", onClick: () => openSwapChoose(device, rack, devices, ws) });
  if (done) {
    items.push({ label: "Umsteckliste vom letzten Tausch", href: rackSwapHref(done, rack.id) });
    if (patchMayDelete()) items.push({ label: "Tausch zurücknehmen …", onClick: () => undoRackSwap(done, ws.ctx) });
  }
  return items;
}

// --- Schritt 1: neues Gerät -----------------------------------------------------------------------------------------------

function openSwapChoose(device, rack, devices, ws) {
  const g = patchUi.graph;
  const M = window.dokuRackModel;
  const others = devices.filter((d) => d.id !== device.id);
  const mounted = others
    .filter((d) => d.rack_id === undefined || d.rack_id === rack.id)
    .filter((d) => !window.dokuRackShelf.isShelf(d) && d.ports.length)
    .map((d) => ({ id: d.id, name: d.name, type: d.type, position_u: d.position_u, library_model: d.library_model, planned: window.dokuRackPatch.isPlanned(d), free: d.ports.filter((p) => p.kind !== "power" && window.dokuRackPatch.isOpen(g, p.id)).length }));
  openRackQuickAdd(rack, others, {
    positionU: device.position_u, side: M.sideOf(device), shelfId: device.shelf_id ?? null,
    swap: { device, mounted, onChoose: (target) => openSwapMap({ device, rack, devices, ws, target }) },
  });
}

// Vorbereiteten Tausch wieder aufnehmen: gespeichertes Ziel und Zuordnung.
async function openSwapPlan(swapId, device, rack, devices, ws) {
  let swap;
  try {
    ({ swap } = await api(`/api/device-swaps/${swapId}`));
  } catch (err) {
    return stackDialog.error(err.message);
  }
  const known = [...swap.moves, ...swap.texts];
  const map = new Map(known.map((m) => [m.port_id, m.to === null ? window.dokuRackSwap.DROP : m.to]));
  const sigs = new Map(known.map((m) => [m.port_id, m.sig || ""]));
  // Sollte das neue an den Platz des alten, gilt das auch, wenn das alte inzwischen umgezogen ist.
  const place = device.shelf_id ? { shelf_id: device.shelf_id, shelf_x_mm: device.shelf_x_mm } : { position_u: device.position_u, mount_side: device.mount_side };
  openSwapMap({ device, rack, devices, ws, target: { ...swap.target, ...(swap.target.same_place ? place : {}) }, map, sigs, plan: true });
}

// --- Schritt 2: Anschlüsse zuordnen ---------------------------------------------------------------------------------------

// `map` mit `sigs`: eine frühere Zuordnung und was damals an den Anschlüssen steckte.
function openSwapMap({ device, rack, devices, ws, target, map = null, sigs = null, plan = false, error = "" }) {
  const S = window.dokuRackSwap;
  const M = window.dokuRackModel;
  const I = window.dokuRackImpact;
  const g = patchUi.graph;
  const old = g.devices.get(device.id);
  const neu = target.device_id ? g.devices.get(target.device_id) : S.plannedDevice(target);
  if (!old || !neu) return stackDialog.error("Das Gerät ist nicht mehr da. Bitte neu laden.");
  const title = S.titleOf(neu, old);
  const items = S.itemsOf(g, old);
  const proposal = () => S.suggest(g, old, neu, items);
  // Gespeicherte Zuordnung behalten; was seither dazukam oder jetzt ein anderes Kabel ist, bekommt den Vorschlag.
  const start = proposal();
  const anew = new Set(map ? S.unplaced(items, map, sigs).map((it) => it.portId) : []);
  const st = { map: new Map(items.map((it) => [it.portId, map?.has(it.portId) && !anew.has(it.portId) ? map.get(it.portId) : start.get(it.portId)])), sel: null, note: "" };
  const inventory = device.inventory && !target.general_device_id && !(target.device_id && neu.inventory_id) ? device.inventory : null;
  const impact = I.impactOf(g, device.id);
  const byId = new Map(items.map((it) => [it.portId, it]));
  const shortOld = (it) => M.portShort(it.port, old);
  const newPorts = [...neu.ports].sort((a, b) => a.port_number - b.port_number);
  const taken = S.takenPorts(g, neu);
  const mayNow = patchMayDelete();

  openDialog(`
    <h2>„${escapeHtml(old.name)}“ tauschen gegen „${escapeHtml(title)}“</h2>
    <p class="muted">Schritt 2 von 2: doku schlägt gleiche Namen und gleiche Nummern vor. Zum Ändern einen Anschluss des alten Geräts wählen, dann seinen Platz am neuen.</p>
    <p data-swap-sum aria-live="polite"></p>
    ${old.poe && !neu.poe && neu.type === old.type ? `<p>! „${escapeHtml(old.name)}“ liefert PoE, das neue Gerät laut Doku nicht: Telefone, Kameras und Access Points daran hätten keinen Strom.</p>` : ""}
    ${items.length ? `<div class="bulk-cols">
      <section class="bulk-col"><h3>Alt: ${escapeHtml(old.name)}</h3><div data-swap-old></div></section>
      <section class="bulk-col"><h3>Neu: ${escapeHtml(title)}</h3><div data-swap-new></div></section>
    </div>
    <p class="patch-status bulk-status" role="status" aria-live="polite" data-swap-status></p>
    <div class="cluster">
      <button type="button" class="btn btn-secondary btn-sm" data-swap-fill>Rest auffüllen</button>
      <button type="button" class="btn btn-ghost btn-sm" data-swap-drop>Nicht übernehmen</button>
      <button type="button" class="btn btn-ghost btn-sm" data-swap-reset>Zurück zum Vorschlag</button>
    </div>
    <details class="fold is-plain" data-swap-list><summary>Alle Anschlüsse als Liste <span class="fold-count">${items.length}</span></summary><div class="fold-body" data-swap-rows></div></details>` : `<p>An „${escapeHtml(old.name)}“ steckt nichts, es gibt nichts umzustecken.</p>`}
    ${impact ? `<details class="fold is-plain" data-swap-impact${impact.none ? " hidden" : ""}><summary>Während des Umbaus: <span>${escapeHtml(I.summary(impact))}</span></summary><div class="fold-body">${rackImpactGroupsHtml(impact)}</div></details>` : ""}
    ${inventory ? `<label class="check"><input type="checkbox" data-swap-inventory${target.keep_inventory === false ? "" : " checked"}> Inventareintrag „${escapeHtml(inventory.name)}“${inventory.ip_adresse ? ` (${escapeHtml(inventory.ip_adresse)})` : ""} gehört danach zum neuen Gerät – Seriennummer und MAC dort noch anpassen</label>` : ""}
    <p class="muted text-sm">Zweck, VLAN, Farbe, Länge und Notiz jedes Kabels kommen mit, ebenso eigene Beschriftungen, Reservierungen, Verknüpfungen und Dokumente. „${escapeHtml(old.name)}“ liegt danach mit seinen Fotos im Papierkorb.</p>
    ${mayNow ? "" : `<p class="muted text-sm">Zum Tauschen fehlt das Recht „Einträge in den Papierkorb legen“. Vorbereiten geht.</p>`}
    <div id="sw-error" class="form-error field-error"></div>
    <div class="actions">
      <button type="button" class="btn btn-ghost" id="sw-back">${plan ? "Anderes Gerät wählen …" : "Zurück"}</button>
      <button type="button" class="btn btn-ghost" id="sw-cancel">Abbrechen</button>
      <button type="button" class="btn ${mayNow ? "btn-secondary" : "btn-primary"}" id="sw-plan">${plan ? "Umsteckliste speichern" : "Für später vorbereiten"}</button>
      ${mayNow ? `<button type="button" class="btn btn-primary" id="sw-go">Jetzt tauschen</button>` : ""}
    </div>`, { wide: true });
  const q = (sel) => dialogContent.querySelector(sel);
  if (impact) rackImpactAddHosted(dialogContent, impact, (hosted) => {
    q("[data-swap-impact]").hidden = false;
    q("[data-swap-impact] > summary > span").textContent = I.summary(impact, hosted);
  });
  const rows = () => S.check(g, old, neu, items, st.map);
  const itemText = (it) => [M.portDisplay(it.port, old), it.peer && `→ ${it.peer}`, it.rear && it.rear.text, it.facts, it.label && `„${it.label}“`, it.reserved && `reserviert: ${it.reserved}`].filter(Boolean).join(" · ");
  const WORD = { offen: "offen", weg: "entfällt", fehler: "prüfen" };

  // Strom steht in einer eigenen Gruppe, nie in der Reihe der Datenanschlüsse (wie beim Patchen).
  const grouped = (list, portOf, html) => {
    const part = (power) => list.filter((x) => (portOf(x).kind === "power") === power);
    const grid = (rows) => `<div class="patch-pick-grid bulk-grid swap-grid">${rows.map(html).join("")}</div>`;
    return `${part(false).length ? grid(part(false)) : ""}${part(true).length ? `<h4 class="patch-pick-head">Strom</h4>${grid(part(true))}` : ""}`;
  };
  const nameHtml = (text) => `<span class="patch-pick-name${text.length > 5 ? " is-long" : ""}">${escapeHtml(text)}</span>`;

  const oldHtml = (checked) => grouped(checked, (x) => x.item.port, (x) => {
    const word = x.state === "ok" || x.state === "hinweis" ? `→ ${M.portShort(x.to, neu)}${x.state === "hinweis" ? " !" : ""}` : WORD[x.state];
    const on = st.sel === x.item.portId;
    const title = [itemText(x.item), x.text].filter(Boolean).join(" — ");
    return `<button type="button" class="btn patch-pick is-swap-${x.state}${on ? " is-chosen" : ""}" data-swap-item="${x.item.portId}" aria-pressed="${on}" title="${escapeHtml(title)}" aria-label="${escapeHtml(`${title}. ${word}`)}">
      ${nameHtml(shortOld(x.item))}<span class="patch-pick-word">${escapeHtml(word)}</span></button>`;
  });
  const newHtml = (checked) => {
    const at = new Map();
    for (const x of checked) if (x.to) at.set(x.to.port_number, x);
    return grouped(newPorts, (p) => p, (p) => {
      const x = at.get(p.port_number);
      const word = taken.has(p.port_number) ? (window.dokuRackPatch.markOf(p) || "belegt") : x ? `← ${shortOld(x.item)}` : (p.id > 0 && window.dokuRackPatch.markOf(p)) || "frei";
      const label = `${M.portDisplay(p, neu)} — ${x ? `bekommt ${itemText(x.item)}` : word}`;
      return `<button type="button" class="btn patch-pick${x ? " is-swap-used" : ""}${x && st.sel === x.item.portId ? " is-chosen" : ""}" data-swap-port="${p.port_number}"${taken.has(p.port_number) ? " disabled" : ""} title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}">
        ${nameHtml(M.portShort(p, neu))}<span class="patch-pick-word">${escapeHtml(word)}</span></button>`;
    });
  };
  const rowsHtml = (checked) => `<div class="table-scroll bulk-table"><table class="data-table"><thead><tr><th>Alt</th><th>Neu</th><th>Was hängt daran</th><th>Prüfung</th></tr></thead><tbody>${checked
    .map((x) => `<tr${x.state === "fehler" || x.state === "offen" ? ` class="is-error"` : ""}><td>${escapeHtml(M.portDisplay(x.item.port, old))}</td><td>${x.to ? escapeHtml(M.portDisplay(x.to, neu)) : "—"}</td><td>${escapeHtml(itemText(x.item).split(" · ").slice(1).join(" · "))}</td>
      <td>${x.state === "ok" ? "✓ passt" : x.state === "hinweis" ? `! ${escapeHtml(x.text)}` : x.state === "weg" ? `– entfällt${x.text ? `: ${escapeHtml(x.text)}` : ""}` : `✕ ${escapeHtml(x.text)}`}</td></tr>`).join("")}</tbody></table></div>`;

  const draw = () => {
    const checked = rows();
    const sum = S.summary(checked);
    const busy = items.filter((it) => it.busy).length;
    q("[data-swap-sum]").innerHTML = !items.length ? "" : [
      `<strong>${sum.moved} von ${busy} ${busy === 1 ? "Anschluss hat" : "Anschlüssen haben"} einen Platz</strong>`,
      sum.open ? `<span class="st-danger">✕ ${sum.open} noch offen</span>` : "", sum.bad ? `<span class="st-danger">✕ ${sum.bad} zu prüfen</span>` : "",
      sum.warn ? `! ${sum.warn} mit Hinweis` : "", sum.dropped ? `${sum.dropped} nicht übernommen` : "", sum.texts ? `${sum.texts} nur mit Beschriftung` : "",
    ].filter(Boolean).join(" · ");
    if (items.length) {
      q("[data-swap-old]").innerHTML = oldHtml(checked);
      q("[data-swap-new]").innerHTML = newHtml(checked);
      q("[data-swap-rows]").innerHTML = rowsHtml(checked);
      const sel = st.sel && checked.find((x) => x.item.portId === st.sel);
      q("[data-swap-status]").textContent = st.note || (sel ? `${itemText(sel.item)}${sel.text ? ` — ${sel.text}` : ""} — jetzt seinen Platz am neuen Gerät wählen.` : "Einen Anschluss des alten Geräts wählen, um seinen Platz zu ändern.");
      // Eine bloße Beschriftung ohne passenden Platz lässt sich nur von Hand zuordnen.
      const back = !!sel && sel.state === "weg";
      q("[data-swap-drop]").disabled = !sel || (back && !sel.item.busy && !Number.isInteger(start.get(st.sel)));
      q("[data-swap-drop]").textContent = back ? "Doch übernehmen" : "Nicht übernehmen";
      q("[data-swap-fill]").disabled = !sum.open;
    }
    for (const id of ["sw-plan", "sw-go"]) {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = sum.open + sum.bad > 0 || (id === "sw-plan" && !busy);
    }
  };
  // Nach jedem Schritt steht der nächste offene schon zur Wahl.
  const nextOpen = () => items.find((it) => st.map.get(it.portId) === null)?.portId ?? null;
  const focusOn = (sel) => q(sel)?.focus({ preventScroll: true });

  dialogContent.querySelector(".bulk-cols")?.addEventListener("click", (ev) => {
    const left = ev.target.closest("[data-swap-item]");
    const right = ev.target.closest("[data-swap-port]");
    if (!left && !right) return;
    st.note = "";
    if (left) {
      const id = Number(left.dataset.swapItem);
      st.sel = st.sel === id ? null : id;
      draw();
      return focusOn(`[data-swap-item="${id}"]`);
    }
    const nr = Number(right.dataset.swapPort);
    const holder = items.find((it) => st.map.get(it.portId) === nr);
    if (!st.sel) {
      if (holder) st.sel = holder.portId;
      else st.note = "Erst den Anschluss des alten Geräts wählen, der hierher soll.";
    } else {
      const moved = byId.get(st.sel);
      if (holder && holder.portId !== st.sel) {
        // Der bisherige Anschluss macht Platz: hing etwas daran, braucht es einen neuen.
        st.map.set(holder.portId, holder.busy ? null : S.DROP);
        st.note = holder.busy ? `${M.portDisplay(holder.port, old)} hat seinen Platz abgegeben und ist jetzt offen.` : "";
      }
      st.map.set(st.sel, nr);
      st.sel = nextOpen();
      if (!st.note && !st.sel) st.note = `${M.portDisplay(moved.port, old)} → ${M.portDisplay(neu.ports.find((p) => p.port_number === nr), neu)}.`;
    }
    draw();
    focusOn(`[data-swap-port="${nr}"]`);
  });
  q("[data-swap-fill]")?.addEventListener("click", () => {
    st.map = S.fillRest(g, neu, items, st.map);
    st.sel = nextOpen();
    st.note = st.sel ? "Für den Rest gibt es keinen freien Anschluss gleicher Art. Bitte selbst zuordnen oder nicht übernehmen." : "";
    draw();
  });
  q("[data-swap-drop]")?.addEventListener("click", () => {
    if (!st.sel) return;
    const it = byId.get(st.sel);
    if (st.map.get(st.sel) === S.DROP) st.map.set(st.sel, it.busy ? null : start.get(st.sel));
    else {
      st.map.set(st.sel, S.DROP);
      st.note = it.busy ? `${M.portDisplay(it.port, old)} wird nicht übernommen und kommt mit dem alten Gerät in den Papierkorb.` : "";
      st.sel = nextOpen();
    }
    draw();
  });
  q("[data-swap-reset]")?.addEventListener("click", () => {
    st.map = proposal();
    st.sel = nextOpen();
    st.note = "";
    draw();
  });
  document.getElementById("sw-cancel").addEventListener("click", closeDialog);
  document.getElementById("sw-back").addEventListener("click", () => openSwapChoose(device, rack, devices, ws));

  const send = async (asPlan) => {
    const buttons = ["sw-plan", "sw-go"].map((id) => document.getElementById(id)).filter(Boolean);
    buttons.forEach((b) => (b.disabled = true));
    const { keep_inventory: _k, same_place: _s, ...spec } = target;
    const moves = items.map((it) => ({ port_id: it.portId, to: st.map.get(it.portId) === S.DROP ? null : st.map.get(it.portId), sig: it.sig }));
    try {
      const res = await api(`/api/devices/${device.id}/swap`, {
        method: "POST", body: JSON.stringify({ target: spec, moves, plan: asPlan, keep_inventory: q("[data-swap-inventory]")?.checked }),
      });
      closeDialog();
      const list = `#/schrank/${rack.id}?umstecken=${res.swap_id}`;
      // Von der Umsteckliste aus geändert: die Adresse bleibt gleich, die Liste lädt neu.
      if (asPlan && window.location.hash === list) await ws.ctx.reload();
      else if (asPlan) window.location.hash = list;
      else if (window.location.hash.includes("umstecken=")) {
        rackSwapJust = res.swap_id;
        window.location.hash = `#/schrank/${rack.id}`;
      } else {
        rackSwapJust = res.swap_id;
        patchUi.undo = []; // die gemerkten Schritte nennen Anschlüsse, die es nicht mehr gibt
        await ws.ctx.reload();
      }
    } catch (err) {
      // Am alten Gerät steckt inzwischen etwas anderes: frischen Stand holen, die bisherige Zuordnung bleibt, der Rest ist offen.
      if (err.data && err.data.outdated) {
        const fresh = await patchLoadGraph(rack.customer_id).catch(() => null);
        if (fresh && fresh.devices.has(device.id)) return openSwapMap({ device, rack, devices, ws, target: { ...target, keep_inventory: q("[data-swap-inventory]")?.checked }, map: st.map, sigs: new Map(items.map((it) => [it.portId, it.sig])), plan, error: err.message });
      }
      draw();
      stackDialog.fieldError(errorScope(document.getElementById("sw-error")), err.message);
    }
  };
  document.getElementById("sw-plan").addEventListener("click", () => send(true));
  document.getElementById("sw-go")?.addEventListener("click", () => send(false));
  st.sel = nextOpen();
  draw();
  if (error) stackDialog.fieldError(errorScope(document.getElementById("sw-error")), error);
}

// --- Leiste über dem Schrank ----------------------------------------------------------------------------------------------

// Vorbereitete Tausche der gezeigten Schränke und der eben ausgeführte (neben „Weg“ und „Was hängt daran?“).
function rackSwapBarHtml(rackIds) {
  const shown = rackSwaps.filter((s) => rackIds.includes(s.rack_id));
  const bars = shown.filter((s) => s.status === "geplant").map((s) => `<div class="hint-bar no-print">
      <span class="hint-bar-text"><strong>Tausch vorbereitet:</strong> „${escapeHtml(s.old_name)}“ gegen „${escapeHtml(s.new_name)}“ <span class="muted">· ${s.steps_done} von ${s.steps} umgesteckt</span></span>
      <a class="btn btn-secondary btn-sm" href="${rackSwapHref(s, s.rack_id)}">Umsteckliste</a>
    </div>`);
  const just = shown.find((s) => s.id === rackSwapJust && s.status === "fertig");
  const left = just ? just.steps - just.steps_done : 0;
  if (just) bars.push(`<div class="hint-bar no-print" role="status">
      <span class="hint-bar-text"><strong>Getauscht:</strong> „${escapeHtml(just.old_name)}“ gegen „${escapeHtml(just.new_name)}“ <span class="muted">· ${!just.steps ? "" : left ? `noch ${left === 1 ? "ein" : left} Kabel umzustecken, ` : "alles umgesteckt, "}das alte Gerät liegt im Papierkorb</span></span>
      ${just.steps ? `<a class="btn btn-secondary btn-sm" href="${rackSwapHref(just, just.rack_id)}">Umsteckliste</a>` : ""}
      ${just.can_undo && patchMayDelete() ? `<button type="button" class="btn btn-ghost btn-sm" data-swap-undo="${just.id}">Zurücknehmen</button>` : ""}
      <button type="button" class="btn btn-ghost btn-sm" data-swap-hide>Ausblenden</button>
    </div>`);
  return bars.join("");
}

function wireRackSwapBar(container, ctx) {
  container?.querySelector("[data-swap-undo]")?.addEventListener("click", (ev) => {
    const s = rackSwaps.find((x) => x.id === Number(ev.currentTarget.dataset.swapUndo));
    if (s) undoRackSwap(s, ctx);
  });
  container?.querySelector("[data-swap-hide]")?.addEventListener("click", () => {
    rackSwapJust = null;
    ctx.redraw();
  });
}

async function undoRackSwap(swap, ctx) {
  const ok = await stackDialog.confirm(
    `„${swap.old_name}“ kommt aus dem Papierkorb zurück an seinen Platz, alle Kabel und Angaben stecken wieder wie vor dem Tausch. „${swap.new_name}“ räumt seinen Platz.`,
    { title: "Tausch zurücknehmen?", confirmLabel: "Zurücknehmen", danger: false }
  );
  if (!ok) return false;
  try {
    const res = await api(`/api/device-swaps/${swap.id}/undo`, { method: "POST", body: "{}" });
    if (rackSwapJust === swap.id) rackSwapJust = null;
    patchUi.undo = [];
    stackDialog.notice(`Tausch zurückgenommen.${(res.notes || []).length ? ` Hinweis: ${res.notes.join("; ")}.` : ""}`);
    await ctx.reload();
    return true;
  } catch (err) {
    stackDialog.error(err.message);
    return false;
  }
}

// --- Umsteckliste (#/schrank/<id>?umstecken=<tausch>) -----------------------------------------------------------------------

const swapList = { id: null, sort: "alt", open: false };

async function renderSwapList(rackId, swapId) {
  const turn = routeTurn;
  view.innerHTML = loadingHtml("Lädt Umsteckliste …");
  let swap;
  try {
    ({ swap } = await api(`/api/device-swaps/${swapId}`));
  } catch (err) {
    if (turn !== routeTurn) return;
    view.innerHTML = `<div class="empty-state"><h2>Keine Umsteckliste</h2><p>${escapeHtml(err.message)}</p><p><a class="btn btn-primary" href="#/schrank/${encodeURIComponent(rackId)}">Zum Schrank</a></p></div>`;
    return;
  }
  if (turn !== routeTurn) return;
  if (swapList.id !== swap.id) Object.assign(swapList, { id: swap.id, sort: "alt", open: false });
  window.opsAssistantContext = { customerId: swap.customer_id, rackId: swap.rack_id };
  // Hat sich am alten Gerät seit der Vorbereitung etwas geändert? Dafür braucht es den aktuellen Stand der Kabel.
  let drift = null;
  let fresh = (moves) => moves;
  if (swap.status === "geplant") {
    const g = await patchLoadGraph(swap.customer_id);
    if (turn !== routeTurn) return;
    const old = g.devices.get(swap.device_id);
    if (old) {
      drift = window.dokuRackSwap.planDrift(g, old, swap.moves, swap.texts);
      // Wurde die Gegenseite inzwischen umgesteckt oder anders beschriftet, nennt die Liste, was jetzt gilt.
      fresh = (moves) => window.dokuRackSwap.freshSteps(g, old, moves);
      swap.moves = fresh(swap.moves);
    }
  }
  drawSwapList(swap, drift, fresh);
}

function swapStepHtml(m) {
  const power = m.power ? " · Strom" : "";
  const where = [m.peer ? `zu ${m.peer}${m.peer_rack ? ` (Schrank ${m.peer_rack})` : ""}` : "", m.rear ? `hinten: ${m.rear}` : "", m.facts].filter(Boolean).join(" · ") + power;
  const way = m.to === null ? `${m.from} abziehen` : `${m.from} → ${m.dest}`;
  const done = m.done_at ? `<span class="patch-m-sub">✓ ${escapeHtml(rackPerson(m.done_by))}, ${escapeHtml(new Date(m.done_at).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }))}</span>` : "";
  return `<li><label class="check patch-m-row swap-step${m.done_at ? " is-done" : ""}"><input type="checkbox" data-swap-step="${m.port_id}" data-step="${m.port_id}"${m.done_at ? " checked" : ""}${meState.canWrite ? "" : " disabled"}>
      <span class="patch-m-main"><span class="swap-way">${escapeHtml(way)}</span>${where ? `<span class="patch-m-sub">${escapeHtml(where)}</span>` : ""}${done}</span></label></li>`;
}

// Fortschritt einer Liste (Umsteckliste, Prüfung vor Ort); die Zahl steht als Text daneben.
const rackProgressHtml = (done, total) => `<div class="bar-track" role="progressbar" aria-label="Fortschritt" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}">${done ? `<span class="bar-fill" style="--bar:${Math.round((done / total) * 100)}%"></span>` : ""}</div>`;

// Eine Liste zum Abhaken neu zeichnen, ohne dass etwas springt: die Seite bleibt stehen, der Fokus an der Zeile `step` – oder an der nächsten,
// wenn „Nur offene“ sie gerade wegnimmt.
function rackRedrawSteps(step, draw) {
  const at = window.scrollY;
  const order = [...view.querySelectorAll("[data-step]")].map((el) => el.dataset.step);
  draw();
  window.scrollTo(0, at);
  const left = new Map([...view.querySelectorAll("[data-step]:not(:disabled)")].map((el) => [el.dataset.step, el]));
  const i = Math.max(0, order.indexOf(step));
  const to = [...order.slice(i), ...order.slice(0, i).reverse()].find((x) => left.has(x));
  (left.get(to) || view.querySelector("[data-swap-open], [data-plan-open]"))?.focus({ preventScroll: true });
}

// Wer es war: „du“ oder der Teil vor dem @ – für eine kurze Zeile genügt das.
const rackPerson = (user) => (user && user === meState.user ? "du" : String(user || "").split("@")[0] || "unbekannt");
const rackByPerson = (user) => (rackPerson(user) === "du" ? "von dir" : `von ${rackPerson(user)}`);

function drawSwapList(swap, drift, fresh) {
  const planned = swap.status === "geplant";
  // Ein nur geplantes Kabel zieht in der Doku mit um; umzustecken gibt es daran nichts, außer hinten liegt etwas auf.
  const steps = swap.moves.filter((m) => !m.planned);
  const waiting = swap.moves.length - steps.length;
  const total = steps.length;
  const done = steps.filter((m) => m.done_at).length;
  const list = [...steps].sort((a, b) => (swapList.sort === "neu" ? (a.to ?? Infinity) - (b.to ?? Infinity) : 0)).filter((m) => !swapList.open || !m.done_at);
  const seg = (key, value, label) => `<button type="button" class="seg-btn${swapList[key] === value ? " is-active" : ""}" aria-pressed="${swapList[key] === value}" data-swap-${key}="${value}">${label}</button>`;
  const changed = drift && [drift.added, drift.changed, drift.noted, drift.removed].some((x) => x.length);
  setHeaderPath([swap.customer_name, `#/kunden/${swap.customer_id}`], swap.rack_name);
  view.innerHTML = `
    ${pageHeadHtml({
      crumbs: [["Kunden", "#/kunden"], [swap.customer_name, `#/kunden/${swap.customer_id}`], ["Schränke", `#/kunden/${swap.customer_id}/it-doku?tab=racks`], [swap.rack_name, `#/schrank/${swap.rack_id}`], "Umsteckliste"],
      title: "Umsteckliste",
      statusHtml: `<span>„${escapeHtml(swap.old_name)}“ gegen „${escapeHtml(swap.new_name)}“</span><span>${planned ? "vorbereitet" : "getauscht"} ${escapeHtml(rackByPerson(planned ? swap.created_by : swap.done_by))} am ${new Date(planned ? swap.created_at : swap.done_at).toLocaleDateString("de-DE")}</span>`,
      intro: !planned ? "Der Tausch ist eingetragen, der Schrank zeigt schon das neue Gerät. Hier steht, was wohin gehört."
        : !meState.canWrite ? "Welches Kabel wohin kommt. Das alte Gerät bleibt in der Doku, bis der Tausch abgeschlossen ist."
        : patchMayDelete() ? "Vor Ort abhaken, was umgesteckt ist. Das alte Gerät bleibt in der Doku, bis der Tausch abgeschlossen ist."
        : "Vor Ort abhaken, was umgesteckt ist. Abschließen braucht das Recht „Einträge in den Papierkorb legen“ – dorthin geht das alte Gerät.",
      actionsCls: "no-print",
      actions: `<a class="btn btn-ghost" href="#/schrank/${swap.rack_id}">Zum Schrank</a>
        <button type="button" class="btn btn-secondary" id="swl-print">Drucken</button>
        ${planned && meState.canWrite ? `<button type="button" class="btn btn-secondary" id="swl-edit">Zuordnung ändern …</button>` : ""}
        ${planned && patchMayDelete() ? `<button type="button" class="btn btn-primary" id="swl-finish">Tausch abschließen</button>` : ""}`,
    })}
    ${changed ? `<div class="hint-bar st-warn no-print"><span class="hint-bar-text">! Seit der Vorbereitung geändert: ${escapeHtml([drift.added.length ? `neu gesteckt ${drift.added.join(", ")}` : "", drift.changed.length ? `jetzt anders belegt ${drift.changed.join(", ")}` : "", drift.noted.length ? `neu reserviert oder beschriftet ${drift.noted.join(", ")}` : "", drift.removed.length ? `nicht mehr gesteckt ${drift.removed.join(", ")}` : ""].filter(Boolean).join("; "))}.</span>${meState.canWrite ? `<button type="button" class="btn btn-secondary btn-sm" id="swl-fix">Zuordnung anpassen …</button>` : ""}</div>` : ""}
    <section class="card swap-list" aria-label="Umsteckliste">
      <div class="swap-list-head">
        <p role="status" aria-live="polite" data-swap-progress><strong>${done} von ${total}</strong> umgesteckt</p>
        ${rackProgressHtml(done, total)}
        <div class="cluster no-print">
          <div class="segmented" role="group" aria-label="Reihenfolge der Liste">${seg("sort", "alt", "Alter Anschluss")}${seg("sort", "neu", "Neuer Anschluss")}</div>
          <label class="check"><input type="checkbox" data-swap-open${swapList.open ? " checked" : ""}> Nur offene</label>
        </div>
      </div>
      ${total ? list.length ? `<ul class="patch-m-list">${list.map(swapStepHtml).join("")}</ul>` : `<p class="muted">Alles umgesteckt.</p>` : `<p class="muted">An diesem Gerät steckte nichts.</p>`}
      ${waiting ? `<p class="muted">Dazu ${waiting === 1 ? "ein geplantes Kabel, es zieht" : `${waiting} geplante Kabel, sie ziehen`} mit um und ${waiting === 1 ? "steht" : "stehen"} in der <a href="${rackPlanHref(swap.rack_id)}">Planliste</a>.</p>` : ""}
    </section>
    ${planned && meState.canWrite ? `<p class="no-print"><button type="button" class="btn btn-ghost" id="swl-discard">Vorbereitung verwerfen</button></p>` : ""}`;

  const again = () => drawSwapList(swap, drift, fresh);
  view.querySelectorAll("[data-swap-sort]").forEach((b) => b.addEventListener("click", () => {
    swapList.sort = b.dataset.swapSort;
    again();
    view.querySelector(`[data-swap-sort="${swapList.sort}"]`)?.focus({ preventScroll: true });
  }));
  view.querySelector("[data-swap-open]")?.addEventListener("change", (ev) => {
    swapList.open = ev.target.checked;
    again();
    view.querySelector("[data-swap-open]")?.focus({ preventScroll: true });
  });
  view.querySelector(".patch-m-list")?.addEventListener("change", async (ev) => {
    const box = ev.target.closest("[data-swap-step]");
    if (!box) return;
    const id = Number(box.dataset.swapStep);
    const turn = routeTurn;
    try {
      const res = await api(`/api/device-swaps/${swap.id}/steps`, { method: "PATCH", body: JSON.stringify({ port_ids: [id], done: box.checked }) });
      if (turn !== routeTurn) return;
      swap.moves = fresh(res.moves);
      rackRedrawSteps(document.activeElement?.dataset?.step || box.dataset.step, again);
    } catch (err) {
      box.checked = !box.checked;
      stackDialog.error(err.message);
    }
  });
  document.getElementById("swl-print")?.addEventListener("click", () => window.print());
  const edit = async () => {
    // Zuordnen braucht den Schrank mit seinen Geräten; danach steht wieder diese Liste.
    const data = await api(`/api/racks/${swap.rack_id}`).catch((err) => stackDialog.error(err.message));
    const device = data && data.devices && data.devices.find((d) => d.id === swap.device_id);
    if (!device) return;
    const ctx = { rackIds: [swap.rack_id], reload: () => renderSwapList(swap.rack_id, swap.id), redraw() {} };
    openSwapPlan(swap.id, device, data.rack, data.devices, { ctx });
  };
  document.getElementById("swl-edit")?.addEventListener("click", edit);
  document.getElementById("swl-fix")?.addEventListener("click", edit);
  document.getElementById("swl-finish")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    const open = total - done;
    if (open && !(await stackDialog.confirm(`${open === 1 ? "Ein Schritt ist" : `${open} Schritte sind`} noch nicht abgehakt. Die Doku zeigt danach trotzdem alles am neuen Gerät.`, { title: "Trotzdem abschließen?", confirmLabel: "Abschließen", danger: false }))) return;
    btn.disabled = true;
    const finish = (confirm) => api(`/api/device-swaps/${swap.id}/finish`, { method: "POST", body: JSON.stringify({ confirm }) });
    try {
      try {
        await finish(false);
      } catch (err) {
        // Am schon eingebauten Ziel hat seit der Vorbereitung jemand einen der Anschlüsse reserviert.
        if (!err.data || !err.data.needs_confirm) throw err;
        if (!(await stackDialog.confirm(err.message, { title: "Trotzdem abschließen?", confirmLabel: "Abschließen", danger: false }))) {
          btn.disabled = false;
          return;
        }
        await finish(true);
      }
      rackSwapJust = swap.id;
      patchUi.undo = [];
      window.location.hash = `#/schrank/${swap.rack_id}`;
    } catch (err) {
      btn.disabled = false;
      stackDialog.error(err.message);
    }
  });
  document.getElementById("swl-discard")?.addEventListener("click", async () => {
    if (!(await stackDialog.confirm("Die Umsteckliste und ihre Haken gehen verloren, das Gerät und seine Kabel bleiben, wie sie sind.", { title: "Vorbereitung verwerfen?", confirmLabel: "Verwerfen" }))) return;
    try {
      await api(`/api/device-swaps/${swap.id}`, { method: "DELETE" });
      window.location.hash = `#/schrank/${swap.rack_id}`;
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
}
