// racks-plan-ui.js — Im Schrank planen (2026-12-25): Geräte und Kabel vormerken, vor Ort abhaken. Regeln auf dem Server (lib/rack-plan.js),
// Zählen und Listen in racks-plan.js.
//
//   Vormerken   Schalter „Nur planen“ beim Einbauen und Bearbeiten eines Geräts, beim Verbinden und im Patch-Modus (dort gilt er, bis er
//               wieder aus ist oder der Patch-Modus endet). Kabel an einem geplanten Gerät sind von selbst geplant.
//   Abhaken     Planliste (#/schrank/<id>?planung=1, mit planung=alle für alle Schränke des Kunden), „Ist gesteckt“ am Kabel, „Ist
//               eingebaut“ am Gerät. Der Haken macht Geplantes zu Vorhandenem; mit einem Kabel ist auch das Gerät daran eingebaut.
// Geplantes ist gestrichelt gezeichnet und trägt immer das Wort „geplant“.

const rackPlanHref = (rackId, all) => `#/schrank/${rackId}?planung=${all ? "alle" : "1"}`;

// Seitenkopf der Schrankansicht: „Planung: 2 Geräte, 5 Kabel“ (was noch offen ist, kurz, damit die Zeile reicht), leer ohne Offenes.
function rackPlanStatusHtml(rackIds) {
  const g = patchUi.graph;
  if (!g) return "";
  const text = window.dokuRackPlan.itemsText(window.dokuRackPlan.openOf(g, rackIds), ", ");
  return text ? `<span>Planung: <a href="${rackPlanHref(rackIds[0], rackIds.length > 1)}">${text}</a></span>` : "";
}

// --- Felder in den Dialogen -----------------------------------------------------------------------------------------------

// Gerät: Schalter und „für wann“. `d` = vorhandenes Gerät oder null.
function rackPlanDeviceFieldsHtml(p, d) {
  const on = !!d && window.dokuRackPatch.isPlanned(d);
  return `<div class="rack-plan-fields" data-plan-fields="${p}">
    <label class="switch-line"><input type="checkbox" role="switch" name="planned"${on ? " checked" : ""}> Nur planen – noch nicht eingebaut</label>
    <div class="field"${on ? "" : " hidden"} data-plan-note>
      <label for="${p}-plan-note">Für wann oder wofür <span class="muted">(optional)</span></label>
      <input id="${p}-plan-note" name="plan_note" type="text" maxlength="80" autocomplete="off" placeholder="z.B. Januar" value="${escapeHtml(d ? d.plan_note || "" : "")}">
    </div>
  </div>`;
}
function wireRackPlanDeviceFields(p) {
  const box = document.querySelector(`[data-plan-fields="${p}"]`);
  box?.querySelector('[name="planned"]').addEventListener("change", (ev) => {
    box.querySelector("[data-plan-note]").hidden = !ev.target.checked;
  });
}
// Werte für POST/PATCH. Beim Bearbeiten steht „geplant“ nur dabei, wenn es sich ändert – sonst nähme ein länger offener Dialog den Haken
// zurück, den inzwischen jemand gesetzt hat.
function rackPlanDeviceValues(fd, d = null) {
  const planned = fd.get("planned") === "on";
  const changed = !d || planned !== window.dokuRackPatch.isPlanned(d);
  return { ...(changed ? { planned } : {}), ...(planned ? { plan_note: String(fd.get("plan_note") || "") } : {}) };
}

// Kabel: Schalter; an einem geplanten Gerät steht er fest auf „an“. portIds = die Enden.
function rackPlanCableFieldHtml(portIds, planned) {
  const g = patchUi.graph;
  const at = portIds.map((id) => g && g.ports.get(id)?.device).find((d) => window.dokuRackPatch.isPlanned(d));
  if (at) return `<p class="hint">Das Kabel ist nur geplant: „${escapeHtml(at.name)}“ ist noch nicht eingebaut.</p>`;
  return `<label class="switch-line"><input type="checkbox" role="switch" name="planned"${planned ? " checked" : ""}> Nur planen – noch nicht gesteckt</label>`;
}
const rackPlanCableValue = (fd) => ({ planned: fd.get("planned") === "on" });

// --- Abhaken --------------------------------------------------------------------------------------------------------------

// Haken setzen (`done`) oder zurücknehmen. Rückgabe: was sich geändert hat, oder null, wenn es nicht ging.
async function rackPlanSave({ devices = [], cables = [] }, done) {
  try {
    return await api(`/api/customers/${patchUi.customerId}/plan/done`, { method: "POST", body: JSON.stringify({ devices, cables, done }) });
  } catch (err) {
    stackDialog.error(err.message);
    return null;
  }
}

// Aus der Schrankansicht: abhaken, sagen, was sich damit geändert hat, neu laden.
async function rackPlanTick(what, done, ctx) {
  const g = patchUi.graph;
  const res = await rackPlanSave(what, done);
  if (!res) return;
  const names = res.devices.map((d) => `„${g.devices.get(d.id)?.name || "Gerät"}“`);
  const cable = res.cables.length === 1 && g.conns.get(res.cables[0].id);
  const cables = cable ? `${patchPortText(cable.port_a_id)} ↔ ${patchPortText(cable.port_b_id)}` : res.cables.length ? `${res.cables.length} Kabel` : "";
  const text = [cables && `${done ? "Gesteckt" : "Wieder geplant"}: ${cables}.`, names.length && `${done ? "Eingebaut" : "Wieder geplant"}: ${names.join(", ")}.`].filter(Boolean).join(" ") || "Das war schon eingetragen.";
  if (patchUi.on) patchUi.status = text;
  else stackDialog.notice(text);
  await ctx.reload();
}

// Einträge im „⋯“ eines geplanten Geräts.
const rackPlanMenuItems = (device, ctx) => (window.dokuRackPatch.isPlanned(device) && meState.canWrite ? [{ label: "Ist eingebaut", onClick: () => rackPlanTick({ devices: [device.id] }, true, ctx) }] : []);

// --- Planliste (#/schrank/<id>?planung=1 | alle) ----------------------------------------------------------------------------

const planList = { open: false };

async function renderPlanList(rackId, { all = false } = {}) {
  const turn = routeTurn;
  view.innerHTML = loadingHtml("Lädt Planung …");
  const { rack } = await api(`/api/racks/${rackId}`);
  if (turn !== routeTurn) return;
  await patchLoadGraph(rack.customer_id);
  if (turn !== routeTurn) return;
  window.opsAssistantContext = { customerId: rack.customer_id, rackId: rack.id };
  drawPlanList(rack, all);
}

function planWhenHtml(x) {
  if (!x.done) return "";
  const at = new Date(x.at).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  return `<span class="patch-m-sub">✓ ${escapeHtml(rackPerson(x.by))}, ${escapeHtml(at)}</span>`;
}
function planStepHtml(kind, x, title, lines) {
  return `<li><label class="check patch-m-row swap-step${x.done ? " is-done" : ""}"><input type="checkbox" data-plan-${kind}="${x.id}"${x.done ? " checked" : ""}${meState.canWrite ? "" : " disabled"}>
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
        <p role="status" aria-live="polite"><strong>${plan.done} von ${total}</strong> erledigt</p>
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
        <p>Geräte und Kabel lassen sich vormerken, bevor jemand vor Ort ist: Schalter „Nur planen“ im Patch-Modus, beim Einbauen eines Geräts und beim Verbinden. Hier steht dann alles zum Abhaken, samt der Liste der Kabel, die man mitnehmen muss.</p>
        <p class="cluster">${all || elsewhere ? `<a class="btn btn-secondary" href="${rackPlanHref(rack.id, !all)}">${all ? "Dieser Schrank" : "Alle Schränke des Kunden"}</a>` : ""}${meState.canWrite ? `<a class="btn btn-primary" href="${patchViewHash("rack", rack.id, "front", true)}">Zum Patch-Modus</a>` : `<a class="btn btn-primary" href="#/schrank/${rack.id}">Zum Schrank</a>`}</p></section>`}`;

  const again = () => {
    const at = window.scrollY;
    drawPlanList(rack, all);
    window.scrollTo(0, at);
  };
  view.querySelector("[data-plan-open]")?.addEventListener("change", (ev) => {
    planList.open = ev.target.checked;
    again();
    view.querySelector("[data-plan-open]")?.focus({ preventScroll: true });
  });
  document.getElementById("plan-print")?.addEventListener("click", () => window.print());
  document.getElementById("plan-csv")?.addEventListener("click", () => rackDownloadCsv(`planung-${all ? rack.customer_name : rack.name}`, L.planCsv(plan)));
  view.querySelectorAll("[data-plan-device], [data-plan-cable]").forEach((box) => box.addEventListener("change", async () => {
    const [kind, id] = box.dataset.planDevice ? ["devices", Number(box.dataset.planDevice)] : ["cables", Number(box.dataset.planCable)];
    const turn = routeTurn;
    box.disabled = true;
    const res = await rackPlanSave({ [kind]: [id] }, box.checked);
    if (turn !== routeTurn) return;
    if (!res) {
      box.disabled = false;
      box.checked = !box.checked;
      return;
    }
    // Der Haken kann mehr geändert haben als diese Zeile (Gerät am Kabel, Kabel am Gerät): Stand im Graphen nachziehen.
    for (const d of res.devices) Object.assign(g.devices.get(d.id) || {}, d);
    for (const c of res.cables) Object.assign(g.conns.get(c.id) || {}, c);
    patchUi.undo = [];
    again();
    view.querySelector(kind === "devices" ? `[data-plan-device="${id}"]` : `[data-plan-cable="${id}"]`)?.focus({ preventScroll: true });
  }));
}
