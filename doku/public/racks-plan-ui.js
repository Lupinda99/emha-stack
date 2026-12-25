// racks-plan-ui.js — Im Schrank planen (2026-12-25): Geräte und Kabel eintragen, bevor sie eingebaut sind, und vor Ort abhaken. Regeln auf
// dem Server (lib/rack-plan.js), Zählen und Listen in racks-plan.js.
//
//   Planen      Schalter „Nur planen“ beim Einbauen und Bearbeiten eines Geräts, beim Verbinden und im Patch-Modus (dort gilt er, bis er
//               wieder aus ist oder der Patch-Modus endet). Kabel an einem geplanten Gerät sind von selbst geplant.
//   Abhaken     Planliste (#/schrank/<id>?planung=1, mit planung=alle für alle Schränke des Kunden), „Ist gesteckt“ am Kabel, „Ist
//               eingebaut“ am Gerät. Der Haken macht Geplantes zu Vorhandenem; mit einem Kabel ist auch das Gerät daran eingebaut.
// Geplantes ist gestrichelt gezeichnet und trägt das Wort „geplant“. In Texten heißt es überall „planen“ und „geplant“; „vorgemerkt“ sagt nur
// „Viele Kabel“ (racks-bulk-ui.js) und meint dort: noch nicht gespeichert.

const rackPlanHref = (rackId, all) => `#/schrank/${rackId}?planung=${all ? "alle" : "1"}`;

// Seitenkopf der Schrankansicht: „Planung: 2 Geräte, 5 Kabel“ (was noch offen ist, kurz, damit die Zeile reicht), leer ohne Offenes.
function rackPlanStatusHtml(rackIds) {
  const g = patchUi.graph;
  if (!g) return "";
  const text = window.dokuRackPlan.itemsText(window.dokuRackPlan.openOf(g, rackIds), ", ");
  return text ? `<span>Planung: <a class="btn btn-ghost btn-sm" href="${rackPlanHref(rackIds[0], rackIds.length > 1)}" title="Liste zum Abhaken">${text}</a></span>` : "";
}

// --- Felder in den Dialogen -----------------------------------------------------------------------------------------------

// Gerät: Schalter und „für wann“. `d` = vorhandenes Gerät oder null. Ist es schon eingebaut, steht dabei, was mit ihm als geplant gälte.
function rackPlanDeviceFieldsHtml(p, d) {
  const L = window.dokuRackPlan;
  const on = !!d && window.dokuRackPatch.isPlanned(d);
  const bound = d && !on && patchUi.graph ? L.boundText(L.boundTo(patchUi.graph, d)) : "";
  return `<div class="rack-plan-fields" data-plan-fields="${p}">
    <label class="switch-line"><input type="checkbox" role="switch" name="planned"${on ? " checked" : ""}> Nur planen – noch nicht eingebaut</label>
    <p class="hint" data-plan-fixed hidden></p>
    <div data-plan-note${on ? "" : " hidden"}>
      ${bound ? `<p class="hint">${escapeHtml(bound)} Ist es wieder eingebaut, ist alles wie vorher.</p>` : ""}
      <div class="field">
        <label for="${p}-plan-note">Für wann oder wofür <span class="muted">(optional)</span></label>
        <input id="${p}-plan-note" name="plan_note" type="text" maxlength="80" autocomplete="off" placeholder="z.B. Januar" value="${escapeHtml(d ? d.plan_note || "" : "")}">
      </div>
    </div>
  </div>`;
}
// `go` = Absendeknopf, words = [sonst, beim Planen]: er sagt, was geschieht. Rückgabe: Funktion für Dialoge, in denen man den Platz wählt,
// aufzurufen mit dem gewählten Fachboden – ist der selbst nur geplant, steht statt des Schalters da, warum es das Gerät auch ist.
function wireRackPlanDeviceFields(p, { go = null, words = [] } = {}) {
  const box = document.querySelector(`[data-plan-fields="${p}"]`);
  if (!box) return () => {};
  const sw = box.querySelector('[name="planned"]');
  const fixed = box.querySelector("[data-plan-fixed]");
  let wanted = sw.checked;
  let boden = null;
  const draw = () => {
    sw.checked = wanted || !!boden;
    sw.closest("label").hidden = !!boden;
    fixed.hidden = !boden;
    fixed.textContent = boden ? `Nur geplant: Der Fachboden „${boden.name}“ ist noch nicht eingebaut.` : "";
    box.querySelector("[data-plan-note]").hidden = !sw.checked;
    if (go) go.textContent = words[sw.checked ? 1 : 0];
  };
  sw.addEventListener("change", () => {
    wanted = sw.checked;
    draw();
  });
  return (shelf) => {
    boden = window.dokuRackPatch.isPlanned(shelf) ? shelf : null;
    draw();
  };
}
// Werte für POST/PATCH. Beim Bearbeiten steht „geplant“ nur dabei, wenn es sich ändert – sonst nähme ein länger offener Dialog den Haken
// zurück, den inzwischen jemand gesetzt hat.
function rackPlanDeviceValues(fd, d = null) {
  const planned = fd.get("planned") === "on";
  const changed = !d || planned !== window.dokuRackPatch.isPlanned(d);
  return { ...(changed ? { planned } : {}), ...(planned ? { plan_note: String(fd.get("plan_note") || "") } : {}) };
}

// Kabel: Schalter; an einem geplanten Gerät steht stattdessen da, warum es nur geplant ist. portIds = die Enden.
function rackPlanCableFieldHtml(portIds, planned) {
  const g = patchUi.graph;
  const at = portIds.map((id) => g && g.ports.get(id)?.device).find((d) => window.dokuRackPatch.isPlanned(d));
  if (at) return `<p class="hint">Nur geplant: „${escapeHtml(at.name)}“ ist noch nicht eingebaut.</p>`;
  return `<label class="switch-line"><input type="checkbox" role="switch" name="planned"${planned ? " checked" : ""}> Nur planen – noch nicht gesteckt</label>`;
}
const rackPlanCableValue = (fd) => ({ planned: fd.get("planned") === "on" });
// Auch hier sagt der Absendeknopf, was geschieht: words = [sonst, beim Planen]. Ohne Schalter ist das Kabel auf jeden Fall geplant.
function wireRackPlanCable(form, go, words) {
  const draw = () => {
    const sw = form.querySelector('[name="planned"]');
    go.textContent = words[!sw || sw.checked ? 1 : 0];
  };
  form.addEventListener("change", draw);
  draw();
}

// Nach dem Umstellen eines Geräts: sagen, wenn es dadurch nur noch geplant ist.
function rackPlanMoved(before, after) {
  if (after && after.planned && !before.planned) stackDialog.notice(`„${before.name}“ gilt jetzt als geplant: Der Fachboden ist noch nicht eingebaut.`);
}

// --- Abhaken --------------------------------------------------------------------------------------------------------------

// { devices, cables, done }: Haken setzen oder wegnehmen; { undo }: ein Abhaken zurücknehmen (rack-plan-routes.js). Rückgabe: was sich geändert
// hat (und unter `now` der Stand des Angetippten), oder null, wenn es nicht ging. `onStale`: die Ansicht zeigt nicht mehr, was gilt (gelöscht,
// umgeplant) – ohne Verbindung wird er nicht gerufen, dann bleibt stehen, was da ist.
async function rackPlanSave(body, onStale) {
  const g = patchUi.graph;
  const { seatOf } = window.dokuRackPlan;
  const seen = [...(body.devices || []).map((id) => g.devices.get(id)), ...(body.cables || []).map((id) => g.conns.get(id))].filter(Boolean).map(seatOf);
  try {
    return await api(`/api/customers/${patchUi.customerId}/plan/done`, { method: "POST", body: JSON.stringify({ ...body, seen }) });
  } catch (err) {
    stackDialog.error(err.message);
    if (err.status === 404 || err.status === 409) await onStale?.();
    return null;
  }
}

// Aus der Schrankansicht: abhaken, sagen, was sich damit geändert hat, neu laden. „Rückgängig“ nimmt den Haken wieder weg (patchUndo).
async function rackPlanTick(what, ctx) {
  const g = patchUi.graph;
  const res = await rackPlanSave({ ...what, done: true }, () => ctx.reload());
  if (!res) return;
  const names = res.devices.map((d) => `„${g.devices.get(d.id)?.name || "Gerät"}“`);
  const cable = res.cables.length === 1 && g.conns.get(res.cables[0].id);
  const cables = cable ? `${patchPortText(cable.port_a_id)} ↔ ${patchPortText(cable.port_b_id)}` : res.cables.length ? `${res.cables.length} Kabel` : "";
  const text = [cables && `Gesteckt: ${cables}.`, names.length && `Eingebaut: ${names.join(", ")}.`].filter(Boolean).join(" ");
  if (res.undo) patchUi.undo.push({ label: `Haken bei ${cables || names.join(", ")}`, customerId: patchUi.customerId, ticked: res.undo });
  if (patchUi.on) patchUi.status = text ? `${text} Strg+Z nimmt es zurück.` : "Das war schon eingetragen.";
  else stackDialog.notice(text || "Das war schon eingetragen.");
  await ctx.reload();
}

// Einträge im „⋯“ eines geplanten Geräts.
const rackPlanMenuItems = (device, ctx) => (window.dokuRackPatch.isPlanned(device) && meState.canWrite ? [{ label: "Ist eingebaut", onClick: () => rackPlanTick({ devices: [device.id] }, ctx) }] : []);

// --- Planliste (#/schrank/<id>?planung=1 | alle) ----------------------------------------------------------------------------

// open = „Nur offene“; busy = angetippt, die Antwort steht noch aus („cable-12“ → gewünschter Haken); at = zuletzt angetippte Zeile;
// also = was der letzte Haken sonst noch geändert hat.
const planList = { open: false, busy: new Map(), at: "", also: "" };

async function renderPlanList(rackId, { all = false } = {}) {
  const turn = routeTurn;
  view.innerHTML = loadingHtml("Lädt Planung …");
  const { rack } = await api(`/api/racks/${rackId}`);
  if (turn !== routeTurn) return;
  await patchLoadGraph(rack.customer_id);
  if (turn !== routeTurn) return;
  window.opsAssistantContext = { customerId: rack.customer_id, rackId: rack.id };
  planList.busy.clear();
  planList.also = "";
  drawPlanList(rack, all);
}

function planWhenHtml(x) {
  if (!x.done) return "";
  const at = new Date(x.at).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return `<span class="patch-m-sub">✓ ${escapeHtml(rackPerson(x.by))}, ${escapeHtml(at)}</span>`;
}
function planStepHtml(kind, x, title, lines) {
  const step = `${kind}-${x.id}`;
  const busy = planList.busy.has(step);
  return `<li><label class="check patch-m-row swap-step${x.done ? " is-done" : ""}"><input type="checkbox" data-plan-${kind}="${x.id}" data-step="${step}"${(busy ? planList.busy.get(step) : x.done) ? " checked" : ""}${busy || !meState.canWrite ? " disabled" : ""}>
      <span class="patch-m-main"><span class="plan-what">${title}</span>${lines.filter(Boolean).map((l) => `<span class="patch-m-sub">${escapeHtml(l)}</span>`).join("")}${planWhenHtml(x)}</span></label></li>`;
}

function drawPlanList(rack, all) {
  const L = window.dokuRackPlan;
  const g = patchUi.graph;
  const plan = L.planOf(g, all ? null : [rack.id]);
  // Gibt es in den anderen Schränken des Kunden noch etwas Geplantes? Dann bietet die Liste den Umfang „Alle Schränke“ an.
  const allPlan = all ? plan : L.planOf(g, null);
  const elsewhere = !all && (L.itemsText(allPlan.open) !== L.itemsText(plan.open) || allPlan.done !== plan.done);
  const openCount = plan.open.devices + plan.open.cables;
  const total = openCount + plan.done;
  const list = (items) => items.filter((x) => !planList.open || !x.done);
  const [devices, cables] = [list(plan.devices), list(plan.cables)];
  const customer = [rack.customer_name, `#/kunden/${rack.customer_id}`];
  const many = all && new Set([...plan.devices, ...plan.cables].map((x) => x.rackId)).size > 1;
  // Ohne sichtbare Zeilen: „Alles erledigt“, wenn es überhaupt etwas gab (hasAny), sonst gar kein Abschnitt.
  const section = (title, items, hasAny, body) => {
    let inner;
    if (items.length) inner = `<ul class="patch-m-list">${items.map(body).join("")}</ul>`;
    else if (hasAny) inner = `<p class="muted">Alles erledigt.</p>`;
    else return "";
    return `<section class="card plan-section"><h2>${title}</h2>${inner}</section>`;
  };
  const scope = (value, label) => `<a class="seg-btn${all === value ? " is-active" : ""}" href="${rackPlanHref(rack.id, value)}"${all === value ? ` aria-current="page"` : ""}>${label}</a>`;
  setHeaderPath(customer, rack.name);
  view.innerHTML = `
    ${pageHeadHtml({
      crumbs: [["Kunden", "#/kunden"], customer, ["Schränke", `#/kunden/${rack.customer_id}/it-doku?tab=racks`], [rack.name, `#/schrank/${rack.id}`], "Planung"],
      title: "Planung",
      statusHtml: `<span>${all ? "Alle Schränke des Kunden" : escapeHtml(rack.name)}</span>${total ? `<span>${openCount ? `${L.itemsText(plan.open)} offen` : "alles erledigt"}</span>` : ""}`,
      intro: !total ? "" : meState.canWrite ? "Vor Ort abhaken, was eingebaut und gesteckt ist. Bis dahin zählt es nirgends als vorhanden." : "Was eingebaut und gesteckt werden soll.",
      actionsCls: "no-print",
      actions: `<a class="btn btn-ghost" href="#/schrank/${rack.id}">Zum Schrank</a>
        ${plan.open.cables && rackLabelsHref("kabel", [rack.id]) ? `<a class="btn btn-ghost" href="${escapeHtml(rackLabelsHref("kabel", all ? [] : [rack.id], { planned: true }))}">Etiketten</a>` : ""}
        ${total ? `<button type="button" class="btn btn-secondary" id="plan-csv">CSV herunterladen</button><button type="button" class="btn btn-secondary" id="plan-print">Drucken</button>` : ""}`,
    })}
    ${total ? `<section class="card plan-section" aria-label="Fortschritt"><div class="swap-list-head">
        <p role="status" aria-live="polite"><strong>${plan.done} von ${total}</strong> erledigt.${planList.also ? ` ${escapeHtml(planList.also)}` : ""}</p>
        ${rackProgressHtml(plan.done, total)}
        <div class="cluster no-print">
          ${all || elsewhere ? `<div class="segmented" role="group" aria-label="Umfang der Liste">${scope(false, "Dieser Schrank")}${scope(true, "Alle Schränke")}</div>` : ""}
          <label class="check"><input type="checkbox" data-plan-open${planList.open ? " checked" : ""}> Nur offene</label>
        </div></div></section>
      ${section("Geräte einbauen", devices, plan.devices.length > 0, (d) => planStepHtml("device", d, escapeHtml(d.name), [[many ? d.rack : "", d.place, TYPE_LABELS[d.type] || d.type].filter(Boolean).join(" · "), d.note]))}
      ${section("Kabel stecken", cables, plan.cables.length > 0, (c) => planStepHtml("cable", c, `${c.no ? `<span class="plan-no">Nr. ${escapeHtml(c.no)}</span> ` : ""}${escapeHtml(c.from)} → ${escapeHtml(c.to)}`,
        [[many ? c.rack : "", c.purpose, c.vlan, c.kind, c.length, c.color].filter(Boolean).join(" · "), c.note]))}
      ${plan.material.length ? `<section class="card plan-section"><h2>Kabel zum Mitnehmen</h2>
        <div class="table-wrap"><table class="data-table plan-material"><thead><tr><th>Anzahl</th><th>Kabelart</th><th>Länge</th><th>Farbe</th></tr></thead><tbody>
        ${plan.material.map((m) => `<tr><td>${m.count} ×</td><td>${escapeHtml(m.kind || "ohne Angabe")}</td><td>${escapeHtml(m.length) || `<span class="st-text st-warn">! Länge fehlt</span>`}</td><td>${escapeHtml(m.color || "egal")}</td></tr>`).join("")}</tbody></table></div></section>` : ""}`
    : `<section class="empty-state"><h2>Noch nichts geplant</h2>
        <p>Geräte und Kabel lassen sich eintragen, bevor jemand vor Ort ist: Schalter „Nur planen“ im Patch-Modus, beim Einbauen eines Geräts und beim Verbinden. Hier steht dann alles zum Abhaken, samt der Liste der Kabel, die man mitnehmen muss.</p>
        <p class="cluster">${all || elsewhere ? `<a class="btn btn-secondary" href="${rackPlanHref(rack.id, !all)}">${all ? "Dieser Schrank" : "Alle Schränke des Kunden"}</a>` : ""}${meState.canWrite ? `<a class="btn btn-primary" id="plan-start" href="${patchViewHash("rack", rack.id, "front", true)}">Im Patch-Modus planen</a>` : `<a class="btn btn-primary" href="#/schrank/${rack.id}">Zum Schrank</a>`}</p></section>`}`;

  view.querySelector("[data-plan-open]")?.addEventListener("change", (ev) => {
    planList.open = ev.target.checked;
    const at = window.scrollY;
    drawPlanList(rack, all);
    window.scrollTo(0, at);
    view.querySelector("[data-plan-open]")?.focus({ preventScroll: true });
  });
  // Von hier aus geht es ums Planen: der Schalter „Nur planen“ steht im Patch-Modus dann schon auf „an“.
  document.getElementById("plan-start")?.addEventListener("click", () => {
    patchUi.plan = true;
  });
  document.getElementById("plan-print")?.addEventListener("click", () => window.print());
  document.getElementById("plan-csv")?.addEventListener("click", () => rackDownloadCsv(`planung-${all ? rack.customer_name : rack.name}`, L.planCsv(plan)));
  view.querySelectorAll("[data-step]").forEach((box) => box.addEventListener("change", async () => {
    const own = { devices: [], cables: [] };
    if (box.dataset.planDevice) own.devices.push(Number(box.dataset.planDevice));
    else own.cables.push(Number(box.dataset.planCable));
    const { step } = box.dataset;
    const [done, turn] = [box.checked, routeTurn];
    planList.busy.set(step, done);
    planList.at = step;
    box.disabled = true;
    const res = await rackPlanSave({ ...own, done }, () => turn === routeTurn && patchLoadGraph(rack.customer_id));
    if (turn !== routeTurn) return;
    planList.busy.delete(step);
    if (res) {
      const now = patchUi.graph; // nicht g: eine andere Antwort kann ihn inzwischen neu geladen haben
      // Der Haken kann mehr geändert haben als diese Zeile (Gerät am Kabel, Kabel am Gerät); `now` nennt ihren Stand auch dann, wenn jemand
      // anders schneller war.
      for (const x of [res, res.now]) {
        for (const d of x.devices) Object.assign(now.devices.get(d.id) || {}, d);
        for (const c of x.cables) Object.assign(now.conns.get(c.id) || {}, c);
      }
      planList.also = L.alsoText(now, res, own, done);
      patchUi.undo = [];
    }
    rackRedrawSteps(document.activeElement?.dataset?.step || planList.at, () => drawPlanList(rack, all));
  }));
}
