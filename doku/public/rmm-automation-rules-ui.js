// RMM-Einstellungen › Automatisierung › Automatik (#/rmm/automatik): Regeln „Ereignis → Bedingung → Aktionen“
// (Paket P5 automation, Migration 075; Server: automation-routes.js, lib/automation-engine.js).
//
// Liste mit Auslöser, Aktionen als Wörtern, aktiv/aus, letztem Lauf, Läufen und Fehlern der letzten
// 24 h; Anlegen und Bearbeiten im Schritt-Dialog wie „Check anlegen" (rmmWizard): 1. Auslöser und
// Kunde, 2. Bedingungen, 3. Aktionen (Reihenfolge ▲▼, Felder je Art, Geheimes maskiert mit Auge
// und Kopieren) samt Abstand, Deckel, „auch in Wartung", „bei Fehler abbrechen". Trockenlauf gegen
// die letzten 100 Ereignisse, Verlauf je Regel (#/rmm/automatik/<id>), drei Vorlagen.
//
// Geladen NACH rmm-tools-ui.js (rmmWizard, rmmDialog, rmmStatusBadge) und rmm-automation-ui.js
// (scriptArgsFieldsHtml, collectArgs, wireSecretButtons, fmtTime); app.js liefert api, escapeHtml,
// can, loadingHtml, setHeaderPath, EYE_ICON, COPY_ICON, wirePasswordInputs.
"use strict";

const AM_RUN_STATUS = {
  queued: ["info", "wartet"], running: ["warn", "läuft"], success: ["ok", "erfolgreich"], failed: ["danger", "fehlgeschlagen"],
  skipped: ["warn", "übersprungen"], pending: ["info", "wartet"], sending: ["warn", "wird ausgeführt"],
};
const amBadge = (status) => { const [k, t] = AM_RUN_STATUS[status] || ["info", status]; return rmmStatusBadge(k, t); };
// Stand einer Regel: aus / in der Bedenkzeit (läuft noch nicht) / aktiv — immer mit Zeichen und Wort.
const amStandBadge = (r) => (!r.enabled ? rmmStatusBadge("info", "aus")
  : r.hold_id ? rmmStatusBadge("warn", r.hold_until ? `Bedenkzeit bis ${fmtTime(r.hold_until)}` : "Bedenkzeit")
  : rmmStatusBadge("ok", "aktiv"));
// Antwort 202 (Bedenkzeit): Hinweis wie bei Jobs und Checks (rmm-hold-ui.js).
function amHeld(r) {
  if (r && r.held && typeof rmmHoldNotice === "function") rmmHoldNotice(r);
  return r;
}
// Schleifenschutz wie der Server (automation-rules.loopRisk): Auslöser, den ein Neustart erzeugt, mit Skript oder Job.
function amLoopRisk(meta, event, actions) {
  return !!(meta.loop && meta.loop.triggers.includes(event) && actions.some((a) => meta.loop.actions.includes(a.kind)));
}
const AM_SEVERITY = { info: "Hinweis", warning: "Warnung", error: "Fehler", critical: "Kritisch" };
const AM_CHANNELS = { email: "E-Mail", teams: "Microsoft Teams", ntfy: "Push (ntfy)", webhook: "Webhook" };
const AM_ROLES = {
  "windows-workstation": "Windows-Arbeitsplatz", "windows-notebook": "Windows-Notebook", "windows-server": "Windows-Server",
  "domain-controller": "Domain Controller", "terminal-server": "Terminalserver", "hyper-v-host": "Hyper-V-Host",
};
let amState = null;

// Stammdaten für Liste und Dialog (einmal je Ansicht).
async function amLoadMeta() {
  const [meta, customers, scripts, jobs, notify, groups] = await Promise.all([
    api("/api/rmm/automation/meta"),
    api("/api/customers").then((r) => r.customers).catch(() => []),
    api("/api/rmm/scripts").then((r) => r.items.filter((s) => s.version_id && !s.archived_at)).catch(() => []),
    api("/api/rmm/jobs").then((r) => r.items).catch(() => []),
    api("/api/rmm/notification-rules").then((r) => r.items).catch(() => []),
    api("/api/rmm/groups").then((r) => r.items).catch(() => []),
  ]);
  return { meta, customers, scripts, jobs, notify, groups };
}

async function renderRmmAutomation(id) {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Automatik …");
  if (id) return renderAutomationRule(view, Number(id));
  const [data, base] = await Promise.all([api("/api/rmm/automation/rules"), amLoadMeta()]);
  amState = { ...base, items: data.items, canAdopt: data.can_adopt === true };
  const mayEdit = can("rmm.automation.edit");
  const items = data.items;
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm/konfiguration">RMM-Einstellungen</a></div><h1>Automatik</h1>
        <p class="measure">Eine Regel reagiert auf ein Ereignis (Alarm, Gerät offline, Update fehlgeschlagen …), prüft Bedingungen und führt dann
          Aktionen nacheinander aus — etwa einen Dienst starten, ein Bibliotheksskript ausführen, ein Ticket anlegen oder benachrichtigen.
          Je Gerät gilt ein Mindestabstand, je Regel ein Stundendeckel; in einer Wartung und im Vorfall-Modus läuft nichts, beim Notaus nur
          noch Regeln ohne Geräte-Aktion (Ticket, Benachrichtigung, Webhook). Regeln mit Geräte-Aktion warten beim Anlegen und Ändern die
          Bedenkzeit ab, wenn der Kunde sie eingeschaltet hat.</p></div>
      ${mayEdit ? `<div class="view-header-actions"><button type="button" class="btn btn-secondary" data-am-templates>Aus Vorlage …</button>
        <button type="button" class="btn btn-primary" data-am-new data-shortcut="new">Regel anlegen</button></div>` : ""}
    </div>
    ${data.flagHint ? `<div class="callout callout-warn mb-4" role="status"><p class="m-0"><span aria-hidden="true">!</span> ${escapeHtml(data.flagHint)} <a href="#/rmm/flags">Funktionsschalter und Notaus</a></p></div>` : ""}
    <section class="card">
      ${items.length ? `<div class="table-scroll"><table class="data-table is-cards" id="am-table">
        <caption class="sr-only">Automatik-Regeln</caption>
        <thead><tr><th scope="col">Regel</th><th scope="col">Auslöser</th><th scope="col">Aktionen</th><th scope="col">Stand</th><th scope="col">Letzter Lauf</th>
          <th scope="col" class="num">Läufe 24 h</th><th scope="col" class="num">Fehler 24 h</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${items.map((r) => `<tr class="${r.enabled ? "" : "is-disabled"}" data-row-menu="" data-customer-id="${r.customer_id || ""}">
          <td data-label="Regel"><a class="row-link" href="#/rmm/automatik/${r.id}">${escapeHtml(r.name)}</a>
            <div class="text-xs muted">${r.customer_name ? escapeHtml(r.customer_name) : "alle Kunden"}${r.responsible_by && r.responsible_by !== r.created_by ? ` · verantwortlich: ${escapeHtml(r.responsible_by)}` : ""}</div></td>
          <td data-label="Auslöser">${escapeHtml(r.triggerLabel)}${r.conditions.length ? `<div class="text-xs muted">${r.conditions.length} ${r.conditions.length === 1 ? "Bedingung" : "Bedingungen"}</div>` : ""}</td>
          <td data-label="Aktionen" class="text-sm">${escapeHtml(r.actionsText)}</td>
          <td data-label="Stand">${amStandBadge(r)}${r.orphan ? `<div class="text-xs">${rmmStatusBadge("warn", r.orphan === "ambiguous" ? "Verantwortlicher nicht eindeutig, läuft nicht" : "verwaist, läuft nicht")}<div class="muted">${escapeHtml(r.responsible_by || "")}: Konto nicht mehr vorhanden — übernehmen oder löschen.</div></div>` : ""}</td>
          <td data-label="Letzter Lauf">${r.last_id ? `${amBadge(r.last_status)}<div class="text-xs muted">${escapeHtml(fmtTime(r.last_started_at))}</div>` : '<span class="muted">–</span>'}</td>
          <td data-label="Läufe 24 h" class="num">${r.runs_24h}${r.skipped_24h ? `<div class="text-xs muted">${r.skipped_24h} übersprungen</div>` : ""}</td>
          <td data-label="Fehler 24 h" class="num">${r.failed_24h ? rmmStatusBadge("danger", String(r.failed_24h)) : "0"}</td>
          <td class="row-menu-cell">${mayEdit ? `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${r.name}`) : ""}<div data-row-actions hidden>
            ${amState.canAdopt && r.orphan ? `<button type="button" class="btn btn-ghost btn-sm" data-am-adopt="${r.id}">Übernehmen</button>` : ""}
            <button type="button" class="btn btn-ghost btn-sm" data-am-edit="${r.id}">Bearbeiten</button>
            <button type="button" class="btn btn-ghost btn-sm" data-am-toggle="${r.id}" data-enabled="${r.enabled ? 0 : 1}">${r.enabled ? "Ausschalten" : "Einschalten"}</button>
            <button type="button" class="btn btn-danger btn-sm" data-am-del="${r.id}">Löschen</button></div>` : ""}</td>
        </tr>`).join("")}</tbody></table></div>`
        : `<div class="empty-state"><h2>Noch keine Regel</h2><p>Am schnellsten geht es mit einer Vorlage, z. B. „Dienst gestoppt → Dienst starten, nach zweitem Fehlschlag Ticket“.</p>
          ${mayEdit ? `<button type="button" class="btn btn-primary" data-am-templates>Aus Vorlage …</button>` : ""}</div>`}
    </section>`;
  if (!mayEdit) return;
  view.querySelectorAll("[data-am-new]").forEach((b) => b.addEventListener("click", async () => { if (await amOpenDialog(null)) renderRmmAutomation(); }));
  view.querySelectorAll("[data-am-templates]").forEach((b) => b.addEventListener("click", amTemplatesDialog));
  document.getElementById("am-table")?.addEventListener("click", amTableClick);
}

async function amTableClick(e) {
  const t = e.target.closest("[data-am-edit],[data-am-toggle],[data-am-del],[data-am-adopt]");
  if (!t || !amState) return;
  const id = Number(t.dataset.amEdit || t.dataset.amToggle || t.dataset.amDel || t.dataset.amAdopt);
  const r = amState.items.find((x) => x.id === id);
  if (!r) return;
  if (t.dataset.amEdit) {
    const full = await api(`/api/rmm/automation/rules/${id}`);
    if (await amOpenDialog(full)) renderRmmAutomation();
  } else if (t.dataset.amToggle) {
    try { amHeld(await api(`/api/rmm/automation/rules/${id}/enabled`, { method: "POST", body: JSON.stringify({ enabled: t.dataset.enabled === "1" }) })); renderRmmAutomation(); }
    catch (err) { stackDialog.error(err.message); }
  } else if (t.dataset.amAdopt) {
    if (!(await stackDialog.confirm(`Regel „${r.name}“ übernehmen? Du wirst ihr Verantwortlicher; sie läuft dann wieder und gilt für den Kundenkreis deines Kontos.`, { title: "Regel übernehmen", confirmLabel: "Übernehmen" }))) return;
    try { await api(`/api/rmm/automation/rules/${id}/adopt`, { method: "POST", body: "{}" }); renderRmmAutomation(); }
    catch (err) { stackDialog.error(err.message); }
  } else if (t.dataset.amDel) {
    if (!(await stackDialog.confirm(`Regel „${r.name}“ löschen? Ihr Verlauf wird mit gelöscht; das Prüfprotokoll bleibt.`, { title: "Regel löschen", confirmLabel: "Löschen", danger: true }))) return;
    try { await api(`/api/rmm/automation/rules/${id}`, { method: "DELETE" }); renderRmmAutomation(); }
    catch (err) { stackDialog.error(err.message); }
  }
}

// --- Verlauf einer Regel --------------------------------------------------------------------------
function amStepsHtml(run) {
  return `<ol class="stack m-0">${(run.steps || []).map((s) => `<li>${amBadge(s.status)} ${escapeHtml(s.label || s.kind)}
    ${s.commandId && run.general_device_id ? ` · <a href="#/kunden/${run.customer_id}/geraete/${run.general_device_id}/aktivitaeten">Befehl in den Aktivitäten</a>` : s.commandId ? " · Befehl angelegt" : ""}
    ${s.jobRunId ? ` · <a href="#/rmm/jobs/lauf/${s.jobRunId}">Joblauf #${s.jobRunId}</a>` : ""}
    ${s.ticket ? ` · Ticket ${escapeHtml(s.ticket)}` : ""}
    ${s.error ? `<div class="text-xs muted">${escapeHtml(s.error)}</div>` : ""}</li>`).join("")}</ol>`;
}

async function renderAutomationRule(view, id, page = 1) {
  const [rule, runs, base] = await Promise.all([
    api(`/api/rmm/automation/rules/${id}`),
    api(`/api/rmm/automation/rules/${id}/runs?limit=25&offset=${(page - 1) * 25}`),
    amState ? Promise.resolve(amState) : amLoadMeta(),
  ]);
  amState = { ...base, items: amState ? amState.items : [] };
  setHeaderPath(["RMM", "#/rmm"], ["RMM-Einstellungen", "#/rmm/konfiguration"], ["Automatik", "#/rmm/automatik"], rule.name);
  const meta = amState.meta;
  const mayEdit = can("rmm.automation.edit");
  const fieldLabel = (f) => (meta.fields[f] ? meta.fields[f].label : f);
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm/konfiguration">RMM-Einstellungen</a> / <a href="#/rmm/automatik">Automatik</a></div>
        <h1>${escapeHtml(rule.name)}</h1>
        <p class="measure">${amStandBadge(rule)} · ${rule.customer_name ? escapeHtml(rule.customer_name) : "alle Kunden"}
          ${rule.description ? ` · ${escapeHtml(rule.description)}` : ""}</p></div>
      <div class="view-header-actions">
        <button type="button" class="btn btn-secondary" data-am-dry>Gegen die letzten 100 Ereignisse prüfen</button>
        ${mayEdit ? `<button type="button" class="btn btn-primary" data-am-edit>Bearbeiten</button>` : ""}
      </div>
    </div>
    <section class="card">
      <dl class="facts">
        <div><dt>Auslöser</dt><dd>${escapeHtml(rule.triggerLabel)}</dd></div>
        <div><dt>Bedingungen</dt><dd>${rule.conditions.length ? rule.conditions.map((c) => `${escapeHtml(fieldLabel(c.field))} <em>${escapeHtml(meta.operators[c.op] || c.op)}</em> ${escapeHtml(c.value)}`).join("<br>") : "keine — jedes Ereignis dieser Art"}</dd></div>
        <div><dt>Aktionen</dt><dd>${escapeHtml(rule.actionsText)}</dd></div>
        <div><dt>Grenzen</dt><dd>je Gerät höchstens alle ${rule.cooldown_minutes} min, je Regel höchstens ${rule.max_per_hour} Läufe in der Stunde${rule.run_in_maintenance ? " · läuft auch in Wartung" : ""}${rule.stop_on_error ? " · bricht nach einem Fehler ab" : ""}</dd></div>
      </dl>
    </section>
    <section class="mt-4 card">
      <div class="mb-2 toolbar"><h2 class="m-0">Verlauf</h2><span class="spacer"></span>
        <span class="muted">${runs.total} ${runs.total === 1 ? "Lauf" : "Läufe"}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-am-prev${page <= 1 ? " disabled" : ""}>Zurück</button>
        <button type="button" class="btn btn-secondary btn-sm" data-am-next${page * 25 >= runs.total ? " disabled" : ""}>Weiter</button></div>
      ${runs.items.length ? `<div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Läufe dieser Regel</caption>
        <thead><tr><th scope="col">Zeit</th><th scope="col">Gerät</th><th scope="col">Stand</th><th scope="col">Schritte</th></tr></thead>
        <tbody>${runs.items.map((r) => `<tr>
          <td data-label="Zeit">${escapeHtml(fmtTime(r.started_at))}<div class="text-xs muted">${escapeHtml(r.eventLabel)}</div></td>
          <td data-label="Gerät">${r.general_device_id ? `<a href="#/kunden/${r.customer_id}/geraete/${r.general_device_id}">${escapeHtml(r.device_name || `Gerät ${r.general_device_id}`)}</a>` : '<span class="muted">–</span>'}
            <div class="text-xs muted">${escapeHtml(r.customer_name || "")}</div></td>
          <td data-label="Stand">${amBadge(r.status)}${r.reason ? `<div class="text-xs muted">${escapeHtml(r.reason)}</div>` : ""}</td>
          <td data-label="Schritte" class="text-sm">${amStepsHtml(r)}</td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 muted">Noch keine Läufe. Die Regel läuft beim nächsten passenden Ereignis; „Gegen die letzten 100 Ereignisse prüfen“ zeigt, welche gepasst hätten.</p>`}
    </section>`;
  view.querySelector("[data-am-dry]").addEventListener("click", () => amDryRunDialog({ customerId: rule.customer_id, trigger: rule.trigger, conditions: rule.conditions }));
  view.querySelector("[data-am-edit]")?.addEventListener("click", async () => { if (await amOpenDialog(rule)) renderAutomationRule(view, id, page); });
  view.querySelector("[data-am-prev]").addEventListener("click", () => renderAutomationRule(view, id, page - 1));
  view.querySelector("[data-am-next]").addEventListener("click", () => renderAutomationRule(view, id, page + 1));
}

// --- Trockenlauf --------------------------------------------------------------------------------
async function amDryRunDialog(body) {
  let out;
  try { out = await api("/api/rmm/automation/dry-run", { method: "POST", body: JSON.stringify(body) }); }
  catch (err) { stackDialog.error(err.message); return; }
  await rmmDialog(`
    <h2>Trockenlauf</h2>
    <form id="am-dry-form" class="stack">
      <p class="m-0 measure">Die letzten ${out.total} Ereignisse dieser Art${body.customerId ? " beim gewählten Kunden" : ""}, geprüft mit dem heutigen Stand der Geräte —
        <strong>${out.matched}</strong> hätten gepasst. Ausgeführt wurde nichts.</p>
      ${out.items.length ? `<div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Ereignisse im Trockenlauf</caption>
        <thead><tr><th scope="col">Zeit</th><th scope="col">Gerät</th><th scope="col">Ereignis</th><th scope="col">Ergebnis</th></tr></thead>
        <tbody>${out.items.map((i) => `<tr>
          <td data-label="Zeit">${escapeHtml(fmtTime(i.at))}</td>
          <td data-label="Gerät">${escapeHtml(i.device || "–")}<div class="text-xs muted">${escapeHtml(i.customer)}</div></td>
          <td data-label="Ereignis">${escapeHtml(i.title || "")}</td>
          <td data-label="Ergebnis">${i.matched ? rmmStatusBadge("ok", "hätte gepasst") : `${rmmStatusBadge("info", "passt nicht")}<div class="text-xs muted">${escapeHtml(i.why)}</div>`}</td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 muted">Noch keine Ereignisse dieser Art gemerkt (gemerkt werden sie ab dem Einspielen der Automatik, 14 Tage lang).</p>`}
      <div class="cluster"><button type="button" class="btn btn-primary" data-cancel>Schließen</button></div>
    </form>`, "am-dry-form", () => null, null, { wide: true });
}

// --- Vorlagen -----------------------------------------------------------------------------------
async function amTemplatesDialog() {
  const templates = amState.meta.templates;
  const chosen = await rmmDialog(`
    <h2>Regel aus Vorlage</h2>
    <form id="am-tpl-form" class="stack">
      <p class="m-0 measure">Die Vorlage füllt den Dialog vor; gespeichert wird erst nach dem Prüfen. Kunde, Dienst- und Programmnamen anpassen.</p>
      <div class="field"><label for="am-tpl">Vorlage</label><select id="am-tpl">
        ${templates.map((t) => `<option value="${escapeHtml(t.id)}"${t.available ? "" : " disabled"}>${escapeHtml(t.title)}${t.available ? "" : " (nicht verfügbar)"}</option>`).join("")}</select></div>
      ${templates.filter((t) => !t.available).map((t) => `<p class="m-0 hint">${rmmStatusBadge("warn", "nicht verfügbar")} ${escapeHtml(t.title)}: ${escapeHtml(t.hint)}</p>`).join("")}
      <div class="cluster"><button type="submit" class="btn btn-primary">Weiter</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "am-tpl-form", (form) => form.querySelector("#am-tpl").value || null);
  const t = templates.find((x) => x.id === chosen);
  if (!t || !t.available) return;
  if (await amOpenDialog({ ...JSON.parse(JSON.stringify(t.rule)), id: null, fromTemplate: true })) renderRmmAutomation();
}

// --- Dialog ---------------------------------------------------------------------------------------
const amSel = (a, b) => (String(a ?? "") === String(b ?? "") ? " selected" : "");
let amSeq = 0;

function amSecretFieldHtml(id, label, name, stored) {
  return `<div class="field"><label for="${id}">${escapeHtml(label)}${stored ? " — gespeichert, leer lassen zum Behalten" : ""}</label>
    <div class="input-with-actions"><input id="${id}" type="password" class="mono" autocomplete="off" maxlength="1000" data-secret="${name}" placeholder="${stored ? "gespeichert" : name === "url" ? "https://…" : ""}">
      <button type="button" class="btn-icon pw-reveal-btn" data-target="${id}" title="Anzeigen" aria-label="Wert anzeigen" aria-pressed="false">${EYE_ICON}</button>
      <button type="button" class="btn-icon pw-copy-btn" data-target="${id}" title="Kopieren" aria-label="Wert kopieren">${COPY_ICON}</button></div></div>`;
}

function amScriptsFor(customerId) {
  return amState.scripts.filter((s) => !s.customer_id || String(s.customer_id) === String(customerId || ""));
}

function amActionParamsHtml(a, i, customerId) {
  const p = a.params || {};
  const stored = a.storedSecrets || [];
  const id = (n) => `am-a${i}-${n}`;
  switch (a.kind) {
    case "run_script": {
      const scripts = amScriptsFor(customerId);
      const wanted = p.scriptVersionId;
      let cur = scripts.find((s) => s.version_id === wanted);
      if (!cur && a.script && wanted) cur = { version_id: wanted, name: a.script.name, version: a.script.version, parameters: a.script.parameters };
      return `<div class="field"><label for="${id("script")}">Skript aus der Bibliothek</label><select id="${id("script")}" data-am-script>
          <option value="">– wählen –</option>
          ${cur && !scripts.includes(cur) ? `<option value="${cur.version_id}" selected>${escapeHtml(cur.name)} v${cur.version} (ältere Version)</option>` : ""}
          ${scripts.map((s) => `<option value="${s.version_id}"${amSel(s.version_id, cur && cur.version_id)}>${escapeHtml(s.name)} v${s.version}${s.customer_name ? ` – nur ${escapeHtml(s.customer_name)}` : ""}</option>`).join("")}</select>
        <span class="hint">Nur freigegebene Versionen mit Prüfsumme — kein Freitext.</span></div>
        <div class="stack" data-am-args>${cur ? scriptArgsFieldsHtml(cur.parameters || [], id("arg"), p.args || {}, stored) : ""}</div>`;
    }
    case "restart_service":
      return `<div class="field-row">
        <div class="field"><label for="${id("svc")}">Dienstname</label><input id="${id("svc")}" data-p="service" value="${escapeHtml(p.service || "")}" placeholder="leer = Dienst aus dem Check des Alarms">
          <span class="hint">Leer lassen bei einem Alarm „Dienst läuft“: dann der Dienst dieses Checks.</span></div>
        <div class="field"><label for="${id("mode")}">Wie</label><select id="${id("mode")}" data-p="mode">
          <option value="start"${amSel(p.mode, "start")}>starten</option><option value="restart"${amSel(p.mode, "restart")}>neu starten</option></select></div></div>`;
    case "run_job": {
      const jobs = amState.jobs.filter((j) => !j.customer_id || String(j.customer_id) === String(customerId || ""));
      return `<div class="field"><label for="${id("job")}">Job</label><select id="${id("job")}" data-p="jobId" data-num="1"><option value="">– wählen –</option>
        ${jobs.map((j) => `<option value="${j.id}"${amSel(j.id, p.jobId)}>${escapeHtml(j.name)}${j.customer_name ? ` (${escapeHtml(j.customer_name)})` : ""}</option>`).join("")}</select>
        <span class="hint">Läuft nur auf dem Gerät des Ereignisses; die Regel wartet, bis der Job dort fertig ist.</span></div>`;
    }
    case "create_ticket":
      return `<div class="field-row">
        <div class="field"><label for="${id("title")}">Titel <span class="muted">(optional)</span></label><input id="${id("title")}" data-p="title" maxlength="160" value="${escapeHtml(p.title || "")}" placeholder="leer = Regelname und Ereignis"></div>
        <div class="field"><label for="${id("sev")}">Schwere</label><select id="${id("sev")}" data-p="severity">${Object.entries(AM_SEVERITY).map(([k, l]) => `<option value="${k}"${amSel(k, p.severity || "warning")}>${l}</option>`).join("")}</select></div></div>
        <span class="hint">Ein Ticket je Regel und Gerät: weitere Läufe landen im offenen Ticket.</span>`;
    case "notify": {
      const rules = amState.notify.filter((r) => !r.customer_id || String(r.customer_id) === String(customerId || ""));
      const mode = p.ruleId ? String(p.ruleId) : p.channel ? `ch:${p.channel}` : rules.length ? String(rules[0].id) : "ch:email";
      return `<div class="field"><label for="${id("target")}">Wohin</label><select id="${id("target")}" data-am-notify>
          ${rules.length ? `<optgroup label="Benachrichtigungsregel">${rules.map((r) => `<option value="${r.id}"${amSel(r.id, mode)}>${escapeHtml(r.name)} (${escapeHtml(AM_CHANNELS[r.channel] || r.channel)})</option>`).join("")}</optgroup>` : ""}
          <optgroup label="Eigener Kanal">${Object.entries(AM_CHANNELS).map(([k, l]) => `<option value="ch:${k}"${amSel(`ch:${k}`, mode)}>${l}</option>`).join("")}</optgroup></select></div>
        <div class="field" data-am-for="email"><label for="${id("rcpt")}">Empfänger</label><input id="${id("rcpt")}" data-p="recipients" value="${escapeHtml(p.recipients || "")}" placeholder="bereitschaft@firma.de, rmm-admin"></div>
        <div data-am-for="url">${amSecretFieldHtml(id("url"), "Adresse", "url", stored.includes("url"))}${amSecretFieldHtml(id("tok"), "Token (optional)", "token", stored.includes("token"))}</div>`;
    }
    case "webhook":
      return `${amSecretFieldHtml(id("url"), "Adresse (https)", "url", stored.includes("url"))}${amSecretFieldHtml(id("tok"), "Bearer-Token (optional)", "token", stored.includes("token"))}
        <span class="hint">POST mit JSON: Ereignis, Gerät, Kunde, Regel. Nur https, keine internen Adressen.</span>`;
    case "add_tag": case "remove_tag":
      return `<div class="field"><label for="${id("tag")}">Tag</label><input id="${id("tag")}" data-p="tag" maxlength="60" value="${escapeHtml(p.tag || "")}" placeholder="z. B. prüfen"></div>`;
    case "set_maintenance":
      return `<div class="field-row">
        <div class="field"><label for="${id("min")}">Dauer (Minuten)</label><input id="${id("min")}" type="number" min="5" max="10080" data-p="minutes" data-num="1" value="${escapeHtml(String(p.minutes || 60))}"></div>
        <div class="field"><label for="${id("why")}">Grund</label><input id="${id("why")}" data-p="reason" maxlength="300" value="${escapeHtml(p.reason || "")}"></div></div>`;
    case "wake":
      return `<p class="m-0 hint">Weckt das Gerät per Wake-on-LAN über einen anderen Agenten am selben Standort.</p>`;
    default:
      return "";
  }
}

function amConditionsHtml(state) {
  const trig = state.meta.triggers.find((t) => t.event === state.event);
  const fields = trig ? trig.fields : [];
  if (!state.conditions.length) return `<p class="m-0 muted" data-am-cond-empty>Keine Bedingung — die Regel gilt für jedes Ereignis dieser Art.</p>`;
  return state.conditions.map((c, i) => {
    const f = state.meta.fields[c.field] || state.meta.fields[fields[0]];
    const ops = f ? f.ops : [];
    let valueHtml;
    if (f && f.kind === "group") {
      valueHtml = `<select id="am-c${i}-v" data-c="value" aria-label="Gerätegruppe"><option value="">– Gruppe –</option>${state.groups.filter((g) => !g.customer_id || String(g.customer_id) === String(state.customerId || "")).map((g) => `<option value="${g.id}"${amSel(g.id, c.value)}>${escapeHtml(g.name)}</option>`).join("")}</select>`;
    } else if (c.field === "device.role") {
      valueHtml = `<select id="am-c${i}-v" data-c="value" aria-label="Rolle">${Object.entries(AM_ROLES).map(([k, l]) => `<option value="${k}"${amSel(k, c.value)}>${escapeHtml(l)}</option>`).join("")}</select>`;
    } else {
      valueHtml = `<input id="am-c${i}-v" data-c="value" maxlength="200" value="${escapeHtml(c.value || "")}" aria-label="Wert"${c.op === "in" ? ' placeholder="Werte mit Komma"' : ""}>`;
    }
    return `<div class="field-row" data-am-cond="${i}">
      <div class="field"><label for="am-c${i}-f">Feld</label><select id="am-c${i}-f" data-c="field">${fields.map((k) => `<option value="${k}"${amSel(k, c.field)}>${escapeHtml(state.meta.fields[k].label)}</option>`).join("")}</select></div>
      <div class="field"><label for="am-c${i}-o">Vergleich</label><select id="am-c${i}-o" data-c="op">${ops.map((o) => `<option value="${o}"${amSel(o, c.op)}>${escapeHtml(state.meta.operators[o])}</option>`).join("")}</select></div>
      <div class="field"><label for="am-c${i}-v">Wert</label>${valueHtml}</div>
      <div class="field"><span class="sr-only">Bedingung ${i + 1}</span><button type="button" class="btn btn-ghost btn-sm" data-am-cond-del="${i}">Entfernen</button></div>
    </div>`;
  }).join("");
}

function amActionsHtml(state) {
  const kinds = Object.entries(state.meta.actions);
  return state.actions.map((a, i) => `<fieldset class="fieldset-plain stack step-row" data-am-act="${i}">
      <legend><strong>Aktion ${i + 1}</strong></legend>
      <div class="field-row">
        <div class="field"><label for="am-a${i}-kind">Was</label><select id="am-a${i}-kind" data-am-kind>${kinds.map(([k, d]) => `<option value="${k}"${amSel(k, a.kind)}>${escapeHtml(d.label)}</option>`).join("")}</select></div>
        <div class="field"><label for="am-a${i}-if">Wann</label><select id="am-a${i}-if" data-am-if${i === 0 ? " disabled" : ""}>${Object.entries(state.meta.onlyIf).map(([k, l]) => `<option value="${k}"${amSel(k, a.onlyIf || "always")}>${escapeHtml(l)}</option>`).join("")}</select></div>
        <div class="field"><span class="sr-only">Reihenfolge</span><div class="cluster">
          <button type="button" class="btn btn-ghost btn-sm" data-am-up="${i}"${i === 0 ? " disabled" : ""} aria-label="Aktion ${i + 1} nach oben">▲</button>
          <button type="button" class="btn btn-ghost btn-sm" data-am-down="${i}"${i === state.actions.length - 1 ? " disabled" : ""} aria-label="Aktion ${i + 1} nach unten">▼</button>
          ${state.actions.length > 1 ? `<button type="button" class="btn btn-ghost btn-sm" data-am-act-del="${i}">Entfernen</button>` : ""}</div></div>
      </div>
      <div class="stack" data-am-params>${amActionParamsHtml(a, i, state.customerId)}</div>
    </fieldset>`).join("");
}

// Formular → Zustand (vor jedem Neuzeichnen und vor dem Speichern).
function amReadForm(form, state) {
  state.name = form.querySelector("#am-name").value.trim();
  state.description = form.querySelector("#am-desc").value.trim();
  state.event = form.querySelector("#am-event").value;
  state.customerId = form.querySelector("#am-cust").value || null;
  form.querySelectorAll("[data-am-cond]").forEach((row) => {
    const c = state.conditions[Number(row.dataset.amCond)];
    if (!c) return;
    c.field = row.querySelector("[data-c=field]").value;
    c.op = row.querySelector("[data-c=op]").value;
    c.value = row.querySelector("[data-c=value]").value;
  });
  form.querySelectorAll("[data-am-act]").forEach((box) => {
    const a = state.actions[Number(box.dataset.amAct)];
    if (!a) return;
    a.onlyIf = box.querySelector("[data-am-if]").disabled ? "always" : box.querySelector("[data-am-if]").value;
    const params = {};
    box.querySelectorAll("[data-p]").forEach((el) => { if (el.value !== "") params[el.dataset.p] = el.dataset.num ? Number(el.value) : el.value; });
    if (a.kind === "run_script") {
      const sel = box.querySelector("[data-am-script]");
      params.scriptVersionId = Number(sel.value) || null;
      params.args = collectArgs(box.querySelector("[data-am-args]"));
    }
    if (a.kind === "notify") {
      const target = box.querySelector("[data-am-notify]").value;
      if (target.startsWith("ch:")) params.channel = target.slice(3);
      else params.ruleId = Number(target);
    }
    a.params = params;
    const secrets = {};
    box.querySelectorAll("[data-secret]").forEach((el) => { if (el.value) secrets[el.dataset.secret] = el.value; });
    a.secrets = secrets;
  });
  const num = (sel, def) => { const v = form.querySelector(sel).value; return v === "" ? def : Number(v); };
  state.cooldownMinutes = num("#am-cool", 60);
  state.maxPerHour = num("#am-max", 20);
  state.runInMaintenance = form.querySelector("#am-maint").checked;
  state.stopOnError = form.querySelector("#am-stop").checked;
  state.enabled = form.querySelector("#am-enabled").checked;
}

function amBody(state) {
  return {
    name: state.name, description: state.description, customerId: state.customerId, enabled: state.enabled,
    trigger: { event: state.event },
    conditions: state.conditions.map((c) => ({ field: c.field, op: c.op, value: c.value })),
    actions: state.actions.map((a) => ({ key: a.key, kind: a.kind, onlyIf: a.onlyIf || "always", params: a.params || {}, secrets: a.secrets || {} })),
    cooldownMinutes: state.cooldownMinutes, maxPerHour: state.maxPerHour, runInMaintenance: state.runInMaintenance, stopOnError: state.stopOnError,
  };
}

function amSyncNotify(box) {
  const sel = box.querySelector("[data-am-notify]");
  if (!sel) return;
  const v = sel.value;
  box.querySelectorAll("[data-am-for]").forEach((el) => {
    el.hidden = !(v.startsWith("ch:") && (el.dataset.amFor === "email" ? v === "ch:email" : v !== "ch:email"));
  });
}

// rule: gespeicherte Regel (bearbeiten), Vorlage (fromTemplate) oder null (neu). Liefert true nach dem Speichern.
async function amOpenDialog(rule) {
  if (!amState || !amState.meta) amState = { ...(await amLoadMeta()), items: amState ? amState.items : [] };
  const meta = amState.meta;
  const editing = rule && rule.id ? rule : null;
  const src = rule || { trigger: { event: "alarm.raised" }, conditions: [], actions: [{ kind: "create_ticket", params: {} }] };
  const state = {
    meta, groups: amState.groups,
    name: src.name || "", description: src.description || "",
    event: (src.trigger && src.trigger.event) || "alarm.raised",
    customerId: src.customer_id ?? src.customerId ?? null,
    conditions: (src.conditions || []).map((c) => ({ ...c })),
    actions: (src.actions || []).map((a) => ({ ...a, params: { ...(a.params || {}) }, key: editing ? a.key : undefined })),
    cooldownMinutes: src.cooldown_minutes ?? src.cooldownMinutes ?? 60,
    maxPerHour: src.max_per_hour ?? src.maxPerHour ?? 20,
    runInMaintenance: !!(src.run_in_maintenance ?? src.runInMaintenance),
    stopOnError: !!(src.stop_on_error ?? src.stopOnError),
    enabled: src.enabled !== false,
  };
  amSeq += 1;
  const mayAll = can("rmm.mass.unlimited");
  const step1 = `
    <div class="field-row">
      <div class="field"><label for="am-name">Name</label><input id="am-name" required maxlength="120" value="${escapeHtml(state.name)}" placeholder="z. B. Druckdienst wieder starten"></div>
      <div class="field"><label for="am-cust">Kunde</label><select id="am-cust" data-search>
        ${mayAll || (editing && !editing.customer_id) ? `<option value=""${state.customerId ? "" : " selected"}>alle Kunden</option>` : ""}
        ${amState.customers.map((c) => `<option value="${c.id}"${amSel(c.id, state.customerId)}>${escapeHtml(c.name)}</option>`).join("")}</select>
        <span class="hint">${mayAll ? "„Alle Kunden“ darf nur, wer Massen-Neustarts ohne Obergrenze darf." : "Eine Regel für alle Kunden braucht das Recht „Massen-Neustarts ohne Obergrenze“."}</span></div>
    </div>
    <div class="field"><label for="am-event">Auslöser</label><select id="am-event">${meta.triggers.map((t) => `<option value="${t.event}"${amSel(t.event, state.event)}>${escapeHtml(t.label)}</option>`).join("")}</select>
      <span class="hint">„Software installiert/entfernt“, „Gerät neu gestartet“ und „Hardware geändert“ kommen aus der Geräte-Zeitleiste.</span></div>
    <div class="field"><label for="am-desc">Beschreibung <span class="muted">(optional)</span></label><textarea id="am-desc" rows="2" maxlength="1000">${escapeHtml(state.description)}</textarea></div>`;
  const step2 = `
    <div class="stack" id="am-conds"></div>
    <div class="cluster"><button type="button" class="btn btn-ghost btn-sm" data-am-cond-add>Bedingung hinzufügen</button>
      <button type="button" class="btn btn-secondary btn-sm" data-am-dry>Gegen die letzten 100 Ereignisse prüfen</button></div>`;
  const step3 = `
    <div class="stack" id="am-acts"></div>
    <div><button type="button" class="btn btn-ghost btn-sm" data-am-act-add>Aktion hinzufügen</button></div>
    <div class="field-row">
      <div class="field"><label for="am-cool">Abstand je Gerät (Minuten)</label><input id="am-cool" type="number" min="5" max="10080" value="${state.cooldownMinutes}">
        <span class="hint">Mindestens 5. Kommt das Ereignis am selben Gerät früher wieder, wird der Lauf übersprungen. Bei „Gerät neu gestartet“,
          „offline“ oder „online“ mit Skript oder Job mindestens ${escapeHtml(String((meta.loop && meta.loop.cooldownMin) || 1440))} (24 Stunden) — das Skript könnte das Gerät selbst neu starten.</span></div>
      <div class="field"><label for="am-max">Höchstens Läufe je Stunde</label><input id="am-max" type="number" min="1" max="100" value="${state.maxPerHour}">
        <span class="hint">Deckel über alle Geräte, höchstens 100.</span></div>
    </div>
    <label class="switch-line"><input type="checkbox" role="switch" id="am-maint"${state.runInMaintenance ? " checked" : ""}> Auch im Wartungsfenster ausführen</label>
    <label class="switch-line"><input type="checkbox" role="switch" id="am-stop"${state.stopOnError ? " checked" : ""}> Bei Fehler abbrechen (übrige Aktionen auslassen)</label>
    <label class="switch-line"><input type="checkbox" role="switch" id="am-enabled"${state.enabled ? " checked" : ""}> Regel eingeschaltet</label>`;

  let form = null;
  const drawConds = () => {
    const box = form.querySelector("#am-conds");
    box.innerHTML = amConditionsHtml(state);
    box.querySelectorAll("[data-c=field]").forEach((sel) => sel.addEventListener("change", () => {
      amReadForm(form, state);
      const c = state.conditions[Number(sel.closest("[data-am-cond]").dataset.amCond)];
      c.op = meta.fields[c.field].ops[0];
      c.value = "";
      drawConds();
    }));
    box.querySelectorAll("[data-am-cond-del]").forEach((b) => b.addEventListener("click", () => {
      amReadForm(form, state);
      state.conditions.splice(Number(b.dataset.amCondDel), 1);
      drawConds();
    }));
  };
  const drawActs = () => {
    const box = form.querySelector("#am-acts");
    box.innerHTML = amActionsHtml(state);
    box.querySelectorAll("[data-am-act]").forEach((el) => amSyncNotify(el));
    box.querySelectorAll("[data-am-notify]").forEach((sel) => sel.addEventListener("change", () => amSyncNotify(sel.closest("[data-am-act]"))));
    box.querySelectorAll("[data-am-kind]").forEach((sel) => sel.addEventListener("change", () => {
      amReadForm(form, state);
      const i = Number(sel.closest("[data-am-act]").dataset.amAct);
      state.actions[i] = { key: state.actions[i].key, kind: sel.value, onlyIf: state.actions[i].onlyIf, params: {} };
      drawActs();
    }));
    box.querySelectorAll("[data-am-script]").forEach((sel) => sel.addEventListener("change", () => { amReadForm(form, state); drawActs(); }));
    const move = (i, d) => { amReadForm(form, state); [state.actions[i], state.actions[i + d]] = [state.actions[i + d], state.actions[i]]; drawActs(); };
    box.querySelectorAll("[data-am-up]").forEach((b) => b.addEventListener("click", () => move(Number(b.dataset.amUp), -1)));
    box.querySelectorAll("[data-am-down]").forEach((b) => b.addEventListener("click", () => move(Number(b.dataset.amDown), 1)));
    box.querySelectorAll("[data-am-act-del]").forEach((b) => b.addEventListener("click", () => { amReadForm(form, state); state.actions.splice(Number(b.dataset.amActDel), 1); drawActs(); }));
    wireSecretButtons(box);
    wirePasswordInputs(box);
  };
  const wire = (sec) => {
    form = sec.closest("form");
    if (form.dataset.wired) return;
    form.dataset.wired = "1";
    drawConds();
    drawActs();
    form.querySelector("#am-event").addEventListener("change", () => {
      amReadForm(form, state);
      const fields = new Set(meta.triggers.find((t) => t.event === state.event).fields);
      state.conditions = state.conditions.filter((c) => fields.has(c.field));
      drawConds();
      drawActs();
    });
    form.querySelector("#am-cust").addEventListener("change", () => { amReadForm(form, state); drawConds(); drawActs(); });
    form.querySelector("[data-am-cond-add]").addEventListener("click", () => {
      amReadForm(form, state);
      if (state.conditions.length >= meta.limits.maxConditions) return;
      const first = meta.triggers.find((t) => t.event === state.event).fields[0];
      state.conditions.push({ field: first, op: meta.fields[first].ops[0], value: "" });
      drawConds();
    });
    form.querySelector("[data-am-act-add]").addEventListener("click", () => {
      amReadForm(form, state);
      if (state.actions.length >= meta.limits.maxActions) return;
      state.actions.push({ kind: "create_ticket", onlyIf: "always", params: {} });
      drawActs();
    });
    form.querySelector("[data-am-dry]").addEventListener("click", () => {
      amReadForm(form, state);
      amDryRunDialogInline(form, amBody(state));
    });
  };
  const check = (n) => () => {
    amReadForm(form, state);
    const errors = [];
    if (n === 1 && !state.name) errors.push("Name fehlt.");
    if (n === 2 && state.conditions.some((c) => !String(c.value).trim())) errors.push("Jede Bedingung braucht einen Wert.");
    if (n === 3 && !state.actions.length) errors.push("Mindestens eine Aktion.");
    if (n === 3 && state.actions.some((a) => a.kind === "run_script" && !(a.params && a.params.scriptVersionId))) errors.push("Skript-Aktion: Skript wählen.");
    if (n === 3 && amLoopRisk(meta, state.event, state.actions) && Number(state.cooldownMinutes) < meta.loop.cooldownMin) {
      errors.push(`Schleifenschutz: bei diesem Auslöser mit Skript oder Job Abstand je Gerät mindestens ${meta.loop.cooldownMin} Minuten (24 Stunden).`);
    }
    return errors;
  };
  const saved = await rmmWizard({
    id: `am-form-${amSeq}`,
    title: editing ? `Regel bearbeiten: ${editing.name}` : "Regel anlegen",
    intro: "Ereignis → Bedingungen → Aktionen. Gespeichert wird erst am Ende; der Server prüft alles noch einmal.",
    linear: !editing,
    submitLabel: editing ? "Speichern" : "Regel anlegen",
    steps: [
      { title: "Bei welchem Ereignis?", html: step1, enter: wire, check: check(1) },
      { title: "Unter welchen Bedingungen?", hint: "Alle Bedingungen müssen passen. Gerätefelder (Rolle, Gruppe, Tag, Standort, Kunde, Betriebssystem) gibt es bei jedem Auslöser.", html: step2, enter: wire, check: check(2) },
      { title: "Was passiert?", hint: "Die Aktionen laufen nacheinander. Eine Befehls-Aktion wartet, bis der Agent fertig ist.", html: step3, enter: wire, check: check(3) },
    ],
    onSubmit: async () => {
      amReadForm(form, state);
      const body = amBody(state);
      if (editing) amHeld(await api(`/api/rmm/automation/rules/${editing.id}`, { method: "PUT", body: JSON.stringify(body) }));
      else amHeld(await api("/api/rmm/automation/rules", { method: "POST", body: JSON.stringify(body) }));
      return true;
    },
  });
  return !!saved;
}

// Trockenlauf aus dem offenen Dialog: Ergebnis unter den Knöpfen statt eines zweiten Dialogs.
async function amDryRunDialogInline(form, body) {
  let box = form.querySelector("[data-am-dry-out]");
  if (!box) {
    form.querySelector("[data-am-dry]").closest(".cluster").insertAdjacentHTML("afterend", `<div class="stack" data-am-dry-out role="status"></div>`);
    box = form.querySelector("[data-am-dry-out]");
  }
  box.innerHTML = `<p class="m-0 muted">Prüft …</p>`;
  try {
    const out = await api("/api/rmm/automation/dry-run", { method: "POST", body: JSON.stringify(body) });
    box.innerHTML = `<p class="m-0">${out.total ? `Von den letzten ${out.total} Ereignissen hätten <strong>${out.matched}</strong> gepasst (heutiger Gerätestand, nichts ausgeführt).` : "Noch keine Ereignisse dieser Art gemerkt."}</p>
      ${out.items.filter((i) => i.matched).slice(0, 10).map((i) => `<p class="m-0 text-sm">${rmmStatusBadge("ok", "passt")} ${escapeHtml(fmtTime(i.at))} · ${escapeHtml(i.device || i.customer)}${i.title ? ` · ${escapeHtml(i.title)}` : ""}</p>`).join("")}`;
  } catch (err) {
    box.innerHTML = `<p class="m-0">${rmmStatusBadge("danger", "Prüfung fehlgeschlagen")} ${escapeHtml(err.message)}</p>`;
  }
}
