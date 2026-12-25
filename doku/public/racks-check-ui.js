// racks-check-ui.js — Schrank vor Ort prüfen (2026-12-24, #/schrank/<id>?modus=pruefen): jeden Anschluss mit der Doku
// vergleichen und antippen, ob er stimmt oder abweicht (mit Notiz). „Rest stimmt“ erledigt ein Gerät mit einem Tipp. Am Rechner
// steht die Liste rechts neben dem Schrank an der Stelle der Kabelübersicht, am Handy allein – es ist dieselbe Liste.
//
// Jedes Antippen wird sofort gespeichert (rack-check-routes.js): das Handy darf ausgehen, zwei Leute können zugleich prüfen,
// und wer die Seite verlässt, macht später weiter. Nach dem Abschluss steht am Schrank, wann und von wem geprüft wurde und wie
// viele Abweichungen offen sind. Rechenteil: racks-check.js.

const rackCheck = {
  on: false, // Prüf-Modus (Adresse ?modus=pruefen)
  check: null, // laufende Prüfung { id, results, … } oder null, solange noch nichts angetippt ist
  summary: null, // Stand aus GET /api/racks/:id → check: { open, last }
  deviceId: null, // gezeigtes Gerät, null = Geräteliste
  openOnly: false,
};
const rackCheckResults = () => (rackCheck.check && rackCheck.check.results) || {};
// Geprüft wird, was dasteht: Anschlüsse geplanter Geräte zählen nicht mit (wie auf dem Server).
const rackCheckPortIds = (devices) => devices.filter((d) => !d.planned).flatMap((d) => d.ports.map((p) => p.id));
const rackCheckCanFinish = (devices) => Object.keys(rackCheckResults()).length > 0 || !rackCheckPortIds(devices).length;

async function loadRackCheck(rackId) {
  const turn = routeTurn;
  const { open } = await api(`/api/racks/${rackId}/check`);
  if (turn === routeTurn) rackCheck.check = open;
}

// Ergebnisse speichern: [{ port_id, r, note }]. Die erste Antwort beginnt die Prüfung. Hat dort inzwischen jemand anders geantwortet,
// bleibt dessen Antwort stehen und wird gezeigt – beim zweiten Mal gilt die eigene. openOnly („Rest stimmt“): dasselbe ohne Hinweis.
async function saveRackCheck(ws, results, { openOnly = false } = {}) {
  const rackId = ws.units[0].rack.id;
  try {
    if (!rackCheck.check) ({ check: rackCheck.check } = await api(`/api/racks/${rackId}/check`, { method: "POST", body: "{}" }));
    const known = rackCheckResults();
    const res = await api(`/api/rack-checks/${rackCheck.check.id}`, {
      method: "PATCH", body: JSON.stringify({ results: results.map((x) => ({ ...x, seen: (known[x.port_id] && known[x.port_id].at) || "" })), open_only: openOnly }),
    });
    rackCheck.check.results = res.results; // auch, was andere inzwischen beantwortet haben
    const C = window.dokuRackCheck;
    // Die Zeile „Prüfung vor Ort läuft“ soll auch ohne Neuladen stimmen, wenn man die Prüfung unterbricht.
    rackCheck.summary = {
      last: null, ...rackCheck.summary,
      open: { id: rackCheck.check.id, started_by: rackCheck.check.started_by, started_at: rackCheck.check.started_at, ...C.countResults(res.results, rackCheckPortIds(ws.devices)) },
    };
    const other = (res.kept || []).map((id) => res.results[id]).filter(Boolean)[0];
    if (res.kept && res.kept.length) {
      rackCheckSync(ws);
      stackDialog.warn(other
        ? `${rackPerson(other.by) === "du" ? "Du hast" : `${rackPerson(other.by)} hat`} hier gerade geantwortet: ${other.r === "ok" ? "stimmt" : `weicht ab${other.note ? ` – ${other.note}` : ""}`}. Soll deine Antwort gelten, noch einmal antippen.`
        : "Diese Antwort wurde gerade zurückgenommen. Bitte noch einmal antippen.");
      return false;
    }
  } catch (err) {
    stackDialog.error(err.message);
    // Hat jemand anders abgeschlossen oder ein Gerät getauscht, hilft nur der frische Stand.
    if (err.status === 404 || err.status === 409) await ws.ctx.reload();
    return false;
  }
  rackCheckSync(ws);
  return true;
}

// Was laut Doku da sein müsste, was ist anders? Merken – oder gleich berichtigen.
function openRackCheckIssue(portId, ws) {
  const C = window.dokuRackCheck;
  const g = patchUi.graph;
  const hit = g.ports.get(portId);
  if (!hit) return;
  const conn = g.connByPort.get(portId);
  const busy = C.plugged(g, portId);
  const known = rackCheckResults()[portId];
  openDialog(`
    <h2>${escapeHtml(hit.device.name)}, ${escapeHtml(window.dokuRackModel.portDisplay(hit.port, hit.device))} weicht ab</h2>
    <p class="muted">Laut Doku: ${escapeHtml(C.expected(g, portId))}</p>
    <form id="rc-form" novalidate>
      <div class="chips" role="group" aria-label="Häufige Antworten">${C.suggestions(busy, !!conn && !busy).map((t) => `<button type="button" class="chip" data-check-say="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join("")}</div>
      <label class="field"><span>Was ist anders?</span><input name="note" type="text" maxlength="${C.MAX_NOTE}" autocomplete="off" value="${escapeHtml(known && known.r === "abw" ? known.note || "" : "")}" placeholder="z. B. Kabel geht nach Dose 2.14"></label>
      <p class="muted text-sm">Gemerkte Abweichungen stehen nach der Prüfung am Schrank, bis sie erledigt sind.</p>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="rc-cancel">Abbrechen</button>
        <button type="button" class="btn btn-secondary" id="rc-fix">Merken und gleich berichtigen …</button>
        <button type="submit" class="btn btn-primary">Merken</button>
      </div>
    </form>`);
  const form = document.getElementById("rc-form");
  form.addEventListener("click", (ev) => {
    const say = ev.target.closest("[data-check-say]");
    if (!say) return;
    form.note.value = say.dataset.checkSay;
    form.note.focus();
  });
  document.getElementById("rc-cancel").addEventListener("click", closeDialog);
  const keep = async (fix) => {
    const next = rackCheckNext(portId);
    if (!(await saveRackCheck(ws, [{ port_id: portId, r: "abw", note: form.note.value }]))) return;
    closeDialog();
    if (!fix) return rackCheckFocus(portId, next);
    // Berichtigt wird mit den gewohnten Werkzeugen: Kabel eingetragen → Verbindung (umstecken, trennen, „Ist gesteckt“), frei → Patchen
    // von hier aus.
    if (conn) return ws.ctx.openDetails(portId);
    rackCheckLeave(ws, { patch: true });
    patchBegin(portId, rackPatchCtx, { reservedOk: true });
  };
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    keep(false);
  });
  document.getElementById("rc-fix").addEventListener("click", () => keep(true));
  form.note.focus();
}

// --- Liste ------------------------------------------------------------------------------------------------------------------

function rackCheckDeviceRowHtml(row) {
  const state = row.done === row.total ? (row.issues ? "" : "✓ geprüft") : `${row.done}/${row.total}`;
  const issues = row.issues ? `<span class="check-issues">! ${row.issues}<span class="sr-only"> ${row.issues === 1 ? "Abweichung" : "Abweichungen"}</span></span>` : "";
  const sub = [row.place, row.rear ? "hinten eingebaut" : ""].filter(Boolean).join(" · ");
  return `<li><button type="button" class="patch-m-row" data-check-device="${row.id}">
      <span class="patch-m-main"><span class="patch-m-name">${escapeHtml(row.name)}</span>${sub ? `<span class="patch-m-sub">${escapeHtml(sub)}</span>` : ""}</span>
      <span class="patch-m-count">${issues} ${state}</span><span class="patch-m-go" aria-hidden="true">›</span></button></li>`;
}

function rackCheckPortRowHtml(p) {
  const r = p.result && p.result.r;
  const note = r === "abw" ? `weicht ab${p.result.note ? `: ${p.result.note}` : ""}` : "";
  const act = (kind, sign, word, on) => `<button type="button" class="btn btn-icon check-act" data-check-set="${kind}" data-port="${p.id}" aria-pressed="${on}" aria-label="${escapeHtml(`${p.display}: ${word}`)}" title="${word}">${sign}</button>`;
  return `<li class="patch-m-row is-port check-row" data-check-row="${p.id}">
      <span class="patch-m-nr">${escapeHtml(p.name)}</span>
      <span class="patch-m-main"><span class="check-expect">${escapeHtml(p.expect.main)}</span>${[p.expect.more, rackPortStatusWord(p.id)].some(Boolean) ? `<span class="patch-m-sub">${escapeHtml([p.expect.more, rackPortStatusWord(p.id)].filter(Boolean).join(" · "))}</span>` : ""}${note ? `<span class="patch-m-sub check-note">✕ ${escapeHtml(note)}</span>` : ""}</span>
      <span class="check-acts">${act("ok", "✓", "Stimmt", r === "ok")}${act("abw", "✕", "Weicht ab …", r === "abw")}</span></li>`;
}

function rackCheckListHtml(ws) {
  const C = window.dokuRackCheck;
  const g = patchUi.graph;
  const rackId = ws.units[0].rack.id;
  const rows = C.deviceProgress(g, window.dokuRackPatchMobile.deviceRows(g, rackId), rackCheckResults());
  const total = rows.reduce((n, r) => ({ total: n.total + r.total, done: n.done + r.done, ok: n.ok + r.ok, issues: n.issues + r.issues }), { total: 0, done: 0, ok: 0, issues: 0 });
  const head = `<div class="swap-list-head"><p role="status" aria-live="polite"><strong>${total.done} von ${total.total}</strong> Anschlüssen geprüft${total.issues ? ` · <span class="check-issues">! ${total.issues} ${total.issues === 1 ? "Abweichung" : "Abweichungen"}</span>` : ""}</p>${rackProgressHtml(total.done, total.total)}</div>`;
  const dev = rackCheck.deviceId !== null ? rows.find((r) => r.id === rackCheck.deviceId) : null;
  if (!dev) {
    rackCheck.deviceId = null;
    return `${head}<h2 class="patch-m-h" tabindex="-1" data-check-focus>Geräte</h2>
      ${rows.length ? `<ul class="patch-m-list">${rows.map(rackCheckDeviceRowHtml).join("")}</ul>` : `<p class="muted">In diesem Schrank hat kein Gerät Anschlüsse. Stimmt der Rest, schließ die Prüfung einfach ab.</p>`}`;
  }
  const ports = C.portRows(g, dev.id, rackCheckResults());
  const shown = ports.filter((p) => !rackCheck.openOnly || !p.result);
  const open = dev.total - dev.done;
  const list = (items) => `<ul class="patch-m-list">${items.map(rackCheckPortRowHtml).join("")}</ul>`;
  const power = shown.filter((p) => p.power);
  const data = shown.filter((p) => !p.power);
  return `${head}
    <div class="patch-m-devhead"><button type="button" class="btn btn-ghost" data-check-back><span aria-hidden="true">‹</span> Geräte</button><h2 class="patch-m-h" tabindex="-1" data-check-focus>${escapeHtml(dev.name)}</h2></div>
    <div class="cluster check-tools">
      ${open ? `<button type="button" class="btn btn-secondary btn-sm" data-check-rest>${dev.done ? "Rest" : "Alles"} stimmt (${open})</button>` : `<span class="muted">${dev.issues ? "Alle Anschlüsse geprüft." : "✓ Alles stimmt."}</span>`}
      ${dev.done ? `<label class="check"><input type="checkbox" data-check-open${rackCheck.openOnly ? " checked" : ""}> Nur ungeprüfte</label>` : ""}
    </div>
    ${shown.length ? "" : `<p class="muted">Kein ungeprüfter Anschluss mehr an diesem Gerät.</p>`}
    ${data.length ? list(data) : ""}${power.length ? `<h3 class="patch-pick-head">Strom</h3>${list(power)}` : ""}`;
}

const rackCheckSideHtml = (ws) => `<aside class="rack-side rack-check no-print" id="rack-side" aria-label="Prüfung vor Ort"><div class="rack-check-list" data-check-list>${rackCheckListHtml(ws)}</div></aside>`;

function wireRackCheckList(container, ws) {
  const list = container.querySelector("[data-check-list]");
  if (!list) return;
  const show = (deviceId) => rackCheckShow(deviceId, ws);
  list.addEventListener("click", async (ev) => {
    const dev = ev.target.closest("[data-check-device]");
    if (dev) return show(Number(dev.dataset.checkDevice));
    if (ev.target.closest("[data-check-back]")) return show(null);
    const rest = ev.target.closest("[data-check-rest]");
    if (rest) {
      rest.disabled = true;
      const open = window.dokuRackCheck.portRows(patchUi.graph, rackCheck.deviceId, rackCheckResults()).filter((p) => !p.result);
      if (!(await saveRackCheck(ws, open.map((p) => ({ port_id: p.id, r: "ok" })), { openOnly: true }))) rest.disabled = false;
      else list.querySelector("[data-check-focus]")?.focus({ preventScroll: true });
      return;
    }
    const set = ev.target.closest("[data-check-set]");
    if (set) await rackCheckSet(Number(set.dataset.port), set.dataset.checkSet, ws);
  });
  list.addEventListener("change", (ev) => {
    if (!ev.target.matches("[data-check-open]")) return;
    rackCheck.openOnly = ev.target.checked;
    rackCheckSync(ws);
    list.querySelector("[data-check-open]")?.focus({ preventScroll: true });
  });
}

// Ein Gerät in der Liste aufschlagen (null = alle Geräte).
function rackCheckShow(deviceId, ws) {
  rackCheck.deviceId = deviceId;
  rackCheck.openOnly = false;
  rackCheckSync(ws);
  const list = view.querySelector("[data-check-list]");
  if (!list) return;
  list.scrollTop = 0;
  if (patchMobileNarrow()) window.scrollTo(0, 0);
  list.querySelector("[data-check-focus]")?.focus({ preventScroll: true });
}

// Antippen: noch einmal auf dieselbe Antwort nimmt sie zurück.
async function rackCheckSet(portId, kind, ws) {
  if (kind === "abw") return openRackCheckIssue(portId, ws);
  const now = rackCheckResults()[portId];
  const next = rackCheckNext(portId);
  await saveRackCheck(ws, [{ port_id: portId, r: now && now.r === "ok" ? null : "ok" }]);
  rackCheckFocus(portId, next);
}
// Fokus zurück an den Anschluss; ist seine Zeile weg („Nur ungeprüfte“), an den nächsten (vor dem Speichern gemerkt).
function rackCheckNext(portId) {
  const row = view.querySelector(`[data-check-row="${portId}"]`);
  return (row?.nextElementSibling || row?.previousElementSibling)?.dataset.checkRow;
}
function rackCheckFocus(portId, next) {
  const button = (id) => id && view.querySelector(`[data-check-set="ok"][data-port="${id}"]`);
  (button(portId) || button(next) || view.querySelector("[data-check-focus]"))?.focus({ preventScroll: true });
}

// Liste und Zeichnung nachziehen, ohne dass etwas springt.
function rackCheckSync(ws) {
  const list = view.querySelector("[data-check-list]");
  if (list) {
    const top = list.scrollTop;
    list.innerHTML = rackCheckListHtml(ws);
    list.scrollTop = top;
  }
  // Mit der ersten Antwort läuft die Prüfung: erst dann gibt es „Später weiter“ und „Verwerfen“.
  const actions = document.getElementById("rack-check-later")?.parentElement;
  if (actions && !!document.getElementById("rack-check-discard") !== !!rackCheck.check) {
    actions.innerHTML = rackCheckActionsHtml(ws.devices);
    wireRackCheckActions(ws);
  }
  const finish = document.getElementById("rack-check-finish");
  if (finish) finish.disabled = !rackCheckCanFinish(ws.devices);
  if (rackStage && rackStage.host.isConnected) rackCheckMark(rackStage.inner);
}

// --- In der Zeichnung ------------------------------------------------------------------------------------------------------

// Häkchen bzw. Ausrufezeichen am Anschluss, der Stand am Namensschild.
function rackCheckMark(inner) {
  inner.querySelectorAll(".port-check, .check-word").forEach((el) => el.remove());
  if (!rackCheck.on) return;
  const C = window.dokuRackCheck;
  const results = rackCheckResults();
  inner.querySelectorAll(".device:not(.is-planned) .port[data-port-id]").forEach((el) => {
    const r = results[el.dataset.portId];
    el.classList.toggle("is-checked", !!r);
    if (r) el.insertAdjacentHTML("beforeend", `<i class="port-check${r.r === "abw" ? " is-issue" : ""}" aria-hidden="true">${r.r === "ok" ? "✓" : "!"}</i>`);
    el.setAttribute("aria-label", `${el.dataset.name} — ${r ? (r.r === "ok" ? "stimmt" : `weicht ab${r.note ? `: ${r.note}` : ""}`) : "noch nicht geprüft"}`);
  });
  inner.querySelectorAll(".rack-tag-row[data-device-id]").forEach((row) => {
    const d = patchUi.graph.devices.get(Number(row.dataset.deviceId));
    if (!d || d.planned || !d.ports.length || row.parentElement.querySelectorAll(".rack-tag-row").length > 1) return;
    const n = C.countResults(results, d.ports.map((p) => p.id));
    row.insertAdjacentHTML("afterend", `<div class="check-word">${n.done === n.total ? (n.issues ? `! ${n.issues} weicht ab` : "✓ geprüft") : `${n.done}/${n.total} geprüft`}</div>`);
  });
}

// Klick auf einen Anschluss im Prüf-Modus: Fenster mit dem, was laut Doku da ist, und den beiden Antworten; die Liste daneben
// zeigt das Gerät.
function rackCheckPort(portId, ws) {
  const g = patchUi.graph;
  const hit = g.ports.get(portId);
  const anchor = ws.ctx.anchorFor?.(portId);
  if (!hit || !anchor) return;
  if (hit.device.planned) return stackDialog.notice(`„${hit.device.name}“ ist nur geplant und wird nicht mitgeprüft.`);
  if (rackCheck.deviceId !== hit.device.id) {
    rackCheck.deviceId = hit.device.id;
    rackCheck.openOnly = false;
    rackCheckSync(ws);
  }
  view.querySelector(`[data-check-row="${portId}"]`)?.scrollIntoView({ block: "nearest" });
  const r = rackCheckResults()[portId];
  const btn = (act, label, cls) => `<button type="button" class="btn ${cls} btn-sm" data-check-pop="${act}">${label}</button>`;
  const el = openRackPopover(anchor, `${rackPortTipHtml(portId)}${r ? `<div class="rack-tip-note">${r.r === "ok" ? "✓ stimmt" : `✕ weicht ab${r.note ? `: ${escapeHtml(r.note)}` : ""}`}</div>` : ""}
    <div class="rack-pop-actions">${r && r.r === "ok" ? "" : btn("ok", "✓ Stimmt", "btn-secondary")}${btn("abw", r && r.r === "abw" ? "Notiz ändern …" : "✕ Weicht ab …", "btn-secondary")}${r ? btn("", "Zurücksetzen", "btn-ghost") : ""}</div>`, "rack-tip rack-pop");
  if (!el) return;
  rackPlaceBeside(el, anchor);
  el.setAttribute("role", "group");
  el.setAttribute("aria-label", patchPortText(portId));
  el.addEventListener("click", async (ev) => {
    const b = ev.target.closest("[data-check-pop]");
    if (!b) return;
    closeRackPopover();
    if (b.dataset.checkPop === "abw") return openRackCheckIssue(portId, ws);
    await saveRackCheck(ws, [{ port_id: portId, r: b.dataset.checkPop || null }]);
    ws.ctx.focusPort?.(portId);
  });
}

// --- Beginnen, verlassen, abschließen --------------------------------------------------------------------------------------

// Zurück zur Schrankansicht, die Prüfung bleibt offen.
function rackCheckLeave(ws, { patch = false } = {}) {
  rackCheck.on = false;
  patchModeSet(patch);
  const { rack } = ws.units[0];
  history.pushState(null, "", patchViewHash("rack", rack.id, rackViewSide, patch));
  if (!patch) return ws.ctx.reload();
  ws.ctx.render();
}

// Auswahl des Abstands (Monate) mit dem Wert des Schranks vorbelegt. Ein anderer gespeicherter Wert bleibt wählbar.
// finish: „nicht erinnern / in 3 Monaten“ beim Abschließen, sonst „nie / alle 3 Monate“ im Dialog Schrank bearbeiten.
function rackCheckIntervalSelectHtml(id, current, { finish = false } = {}) {
  const choices = [...new Set([...window.dokuRackCheck.INTERVAL_CHOICES, ...(current ? [current] : [])])].sort((a, b) => a - b);
  const text = (m) => (finish ? `in ${m} ${m === 1 ? "Monat" : "Monaten"}` : window.dokuRackCheck.intervalText(m));
  return `<select id="${id}" name="check_months">
    <option value=""${current ? "" : " selected"}>${finish ? "nicht erinnern" : "nie"}</option>
    ${choices.map((m) => `<option value="${m}"${m === current ? " selected" : ""}>${text(m)}</option>`).join("")}
  </select>`;
}
const rackCheckIntervalValue = (select) => (select && select.value ? Number(select.value) : null);

// Abschließen: ein Dialog mit der Auswahl „Nächste Prüfung“ (vorbelegt mit dem Wert des Schranks). Er ersetzt die frühere Rückfrage
// „Trotzdem abschließen?“ und nennt dort, wie viele Anschlüsse noch fehlen, damit es nicht einen Klick mehr braucht. Antwort: null =
// abgebrochen, sonst { months } (null = nicht erinnern).
function askFinishRackCheck(rack, open) {
  return new Promise((resolve) => {
    let answer = null;
    openDialog(`
      <h2>Prüfung abschließen</h2>
      ${open ? `<p>${open === 1 ? "Ein Anschluss ist" : `${open} Anschlüsse sind`} noch nicht geprüft.</p>` : ""}
      <form id="rack-check-finish-form">
        <label for="rcf-months">Nächste Prüfung</label>
        ${rackCheckIntervalSelectHtml("rcf-months", rack.check_months || null, { finish: true })}
        <span class="hint">Der Termin steht dann unter „Fristen“, mit Erinnerung vorher.</span>
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="rcf-cancel">Abbrechen</button>
          <button type="submit" class="btn btn-primary" id="rcf-ok">Abschließen</button>
        </div>
      </form>`, { onClose: () => resolve(answer) });
    document.getElementById("rcf-cancel").addEventListener("click", closeDialog);
    document.getElementById("rack-check-finish-form").addEventListener("submit", (ev) => {
      ev.preventDefault();
      answer = { months: rackCheckIntervalValue(document.getElementById("rcf-months")) };
      closeDialog();
    });
    document.getElementById("rcf-ok").focus();
  });
}

async function finishRackCheck(ws) {
  const C = window.dokuRackCheck;
  const n = C.countResults(rackCheckResults(), rackCheckPortIds(ws.devices));
  const rack = ws.units[0].rack;
  const answer = await askFinishRackCheck(rack, n.total - n.done);
  if (!answer) return;
  try {
    // Ohne Anschlüsse gab es noch keine Antwort und damit keine laufende Prüfung.
    if (!rackCheck.check) ({ check: rackCheck.check } = await api(`/api/racks/${rack.id}/check`, { method: "POST", body: "{}" }));
    const { count, carried, due } = await api(`/api/rack-checks/${rackCheck.check.id}/finish`, { method: "POST", body: JSON.stringify({ check_months: answer.months }) });
    stackDialog.notice(`Prüfung abgeschlossen: ${C.countText(count, carried)}.${due ? ` Nächste Prüfung ${C.germanDay(due.due)}.` : ""}`);
  } catch (err) {
    return stackDialog.error(err.message);
  }
  rackCheck.check = null;
  rackCheckLeave(ws);
}

async function discardRackCheck(ws) {
  if (!(await stackDialog.confirm("Alle Häkchen und Notizen dieser Prüfung gehen verloren.", { title: "Prüfung verwerfen?", confirmLabel: "Verwerfen" }))) return;
  try {
    if (rackCheck.check) await api(`/api/rack-checks/${rackCheck.check.id}`, { method: "DELETE" });
  } catch (err) {
    return stackDialog.error(err.message);
  }
  rackCheck.check = null;
  rackCheckLeave(ws);
}

const rackCheckActionsHtml = (devices) => `
  ${rackCheck.check ? `<button type="button" class="btn btn-ghost" id="rack-check-discard">Verwerfen</button>` : ""}
  <button type="button" class="btn btn-secondary" id="rack-check-later">${rackCheck.check ? "Später weiter" : "Zurück"}</button>
  <button type="button" class="btn btn-primary" id="rack-check-finish"${rackCheckCanFinish(devices) ? "" : " disabled"}>Prüfung abschließen</button>`;

function wireRackCheckActions(ws) {
  document.getElementById("rack-check-later")?.addEventListener("click", () => rackCheckLeave(ws));
  document.getElementById("rack-check-finish")?.addEventListener("click", () => finishRackCheck(ws));
  document.getElementById("rack-check-discard")?.addEventListener("click", () => discardRackCheck(ws));
}

// Handy: die Liste allein, unter derselben Adresse wie am Rechner.
function renderRackCheckMobile(ws, { crumbs, title }) {
  ws.ctx.anchorFor = null;
  ws.ctx.redraw = ws.ctx.render;
  rackPatchCtx = ws.ctx;
  patchUi.ctx = null;
  view.innerHTML = `${pageHeadHtml({ crumbs, title, intro: "Prüfung vor Ort: antippen, was mit der Doku übereinstimmt und was abweicht.", cls: "patch-m-head", actionsCls: "no-print", actions: rackCheckActionsHtml() })}
    <section class="card patch-m rack-check no-print" aria-label="Prüfung vor Ort"><div data-check-list>${rackCheckListHtml(ws)}</div></section>`;
  wireRackCheckActions(ws);
  wireRackCheckList(view, ws);
}

// Gerät gedreht oder Fenster über die Handy-Grenze gezogen: die laufende Prüfung wechselt zwischen Liste und Zeichnung.
if (window.matchMedia) {
  window.matchMedia(PATCH_MOBILE_QUERY).addEventListener("change", () => {
    if (rackCheck.on && view.querySelector("[data-check-list]") && !document.querySelector(".overlay .dialog-card, dialog[open]")) rackPatchCtx.render();
  });
}

// --- Am Schrank ------------------------------------------------------------------------------------------------------------

// Für die Köpfe der Ausdrucke: „ · vor Ort geprüft 24.12.2026“.
const rackCheckedText = () => (rackCheck.summary && rackCheck.summary.last ? ` · vor Ort geprüft ${new Date(rackCheck.summary.last.finished_at).toLocaleDateString("de-DE")}` : "");

// Statuszeile: „vor Ort geprüft 24.12.2026 von anna · nächste Prüfung 24.12.2027“, dahinter offene Abweichungen. Ist die nächste Prüfung
// fällig, steht dort „! Prüfung vor Ort fällig seit 12 Tagen“ (wer schreiben darf, mit Verweis auf die Prüfung). Ohne Abstand wie bisher;
// mit Abstand erscheint die Zeile auch, wenn noch nie geprüft wurde.
function rackCheckStatusHtml(rackId) {
  const sum = rackCheck.summary;
  const last = sum && sum.last;
  const due = window.dokuRackCheck.dueStatus(sum && sum.due);
  if (!last && !due) return "";
  const n = last ? last.issues : 0;
  const dueText = !due ? "" : due.overdue
    ? ` · <span class="st-text st-warn"><span aria-hidden="true">!</span> ${meState.canWrite && rackId ? `<a href="#/schrank/${rackId}?modus=pruefen">${due.text}</a>` : due.text}</span>`
    : ` · ${due.text}`;
  const lastText = last ? `vor Ort geprüft ${new Date(last.finished_at).toLocaleDateString("de-DE")} ${escapeHtml(rackByPerson(last.finished_by))}` : "noch nie vor Ort geprüft";
  return `<span>${lastText}${dueText}${n ? ` <button type="button" class="btn btn-ghost btn-sm" id="rack-check-issues">! ${n} ${n === 1 ? "Abweichung" : "Abweichungen"} offen</button>` : ""}</span>`;
}

function rackCheckBarHtml(rackIds) {
  const open = !rackCheck.on && rackIds.length === 1 && rackCheck.summary && rackCheck.summary.open;
  if (!open || !meState.canWrite) return "";
  return `<div class="hint-bar no-print">
    <span class="hint-bar-text"><strong>Prüfung vor Ort läuft:</strong> ${open.done} von ${open.total} Anschlüssen geprüft${open.issues ? `, ${open.issues} ${open.issues === 1 ? "Abweichung" : "Abweichungen"}` : ""} <span class="muted">· begonnen ${escapeHtml(rackByPerson(open.started_by))} am ${new Date(open.started_at).toLocaleDateString("de-DE")}</span></span>
    <a class="btn btn-secondary btn-sm" href="#/schrank/${rackIds[0]}?modus=pruefen">Weiter prüfen</a></div>`;
}

// Offene Abweichungen der letzten Prüfung: ansehen, zum Anschluss springen, als erledigt abhaken.
async function openRackCheckIssues(rackId, ws) {
  const C = window.dokuRackCheck;
  let last;
  try {
    ({ last } = await api(`/api/racks/${rackId}/check`));
  } catch (err) {
    return stackDialog.error(err.message);
  }
  let changed = false;
  const draw = () => {
    const list = last ? C.issues(patchUi.graph, last.results) : [];
    const rows = list.map((x) => `<div class="list-row check-issue"><div>
        <div class="name">${escapeHtml([x.device, x.port].filter(Boolean).join(", "))}</div>
        <div class="meta">${escapeHtml(x.note || "ohne Notiz")} · ${escapeHtml(rackPerson(x.by))}, ${new Date(x.at).toLocaleDateString("de-DE")}</div>
        <div class="meta">${x.gone ? "Diesen Anschluss gibt es nicht mehr (Gerät getauscht oder gelöscht)." : `Laut Doku jetzt: ${escapeHtml(x.expect)}`}</div></div>
      <div class="actions">${x.gone ? "" : `${meState.canWrite || patchUi.graph.connByPort.has(x.portId) ? `<button type="button" class="btn btn-ghost btn-sm" data-issue-open="${x.portId}">${meState.canWrite ? "Berichtigen …" : "Ansehen …"}</button>` : ""}`}${meState.canWrite ? `<button type="button" class="btn btn-secondary btn-sm" data-issue-done="${x.portId}">Erledigt</button>` : ""}</div></div>`);
    dialogContent.querySelector("[data-issues]").innerHTML = rows.length ? `<div class="list">${rows.join("")}</div>` : `<p>✓ Alle Abweichungen sind erledigt.</p>`;
  };
  openDialog(`
    <h2>Abweichungen aus der Prüfung</h2>
    <p class="muted">Vor Ort gefunden und noch offen. Erledigt ist eine, wenn Doku und Schrank wieder übereinstimmen.</p>
    <div data-issues></div>
    <div class="actions"><button type="button" class="btn btn-primary" id="ri-done">Fertig</button></div>`, { wide: true, onClose: () => changed && ws.ctx.reload() });
  draw();
  dialogContent.querySelector("[data-issues]").addEventListener("click", async (ev) => {
    const open = ev.target.closest("[data-issue-open]");
    const done = ev.target.closest("[data-issue-done]");
    if (open) {
      const id = Number(open.dataset.issueOpen);
      const busy = patchUi.graph.connByPort.has(id);
      closeDialog();
      if (busy || !meState.canWrite) return ws.ctx.openDetails(id);
      return ws.ctx.beginCable(id);
    }
    if (!done) return;
    done.disabled = true;
    try {
      const res = await api(`/api/rack-checks/${last.id}`, { method: "PATCH", body: JSON.stringify({ results: [{ port_id: Number(done.dataset.issueDone), r: "ok" }] }) });
      last.results = res.results;
      changed = true;
      draw();
    } catch (err) {
      done.disabled = false;
      stackDialog.error(err.message);
    }
  });
  document.getElementById("ri-done").addEventListener("click", closeDialog);
}
