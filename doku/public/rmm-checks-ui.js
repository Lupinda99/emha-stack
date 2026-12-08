// Checks per Formular statt JSON (Tiefe-Runde R5, Paket rmm-tiefe, 2026-09-26): typisierte Felder je
// Check-Art mit Validierung, Geltungsbereich (Kunde, Rolle, Gruppe, Standort), Ausnahmen je Gerät,
// Vorlagen, Bearbeiten und Duplizieren. Route #/rmm/checks. Seit dem Auftrag doku-rmm (2026-09-29)
// im Dialog, Anlegen Schritt für Schritt (rmmWizard aus rmm-tools-ui.js).
//
// Geladen nach app.js, rmm-tools-ui.js und rmm-worklist-ui.js; nutzt deren Helfer (api, escapeHtml,
// can, rmmDialog, rmmStatusBadge, severityBadgeHtml, SEVERITY_LABELS, openDialog, closeDialog).
"use strict";

let ckState = null;
// Wie checks.ALWAYS_REPORT_TYPES (Server): neue Checks dieser Arten melden auch in der Wartung.
const CK_ALWAYS_REPORT_TYPES = new Set(["defender_off", "firewall_off"]);
// Hardware-Checks (ab Agent 2.9) zählen je Tagesinventar, nicht je Messung: Vorgabe 1 statt 3, sonst käme der
// Alarm erst nach drei Tagen.
const ckThresholdHint = (t) => (t && t.hardware
  ? "Gezählt wird je Inventar — der Agent schickt es einmal am Tag: 1 heißt Alarm mit dem nächsten Inventar, 3 erst nach drei Tagen."
  : "Der Agent misst etwa alle fünf Minuten: 3 heißt rund 15 Minuten. So löst eine kurze Spitze keinen Alarm aus.");

function ckParamText(meta, c) {
  const def = meta.types[c.type];
  if (!def) return JSON.stringify(c.params || {});
  const parts = Object.keys(def.params).filter((k) => c.params && c.params[k] !== undefined && c.params[k] !== "").map((k) => {
    const f = meta.paramFields[k] || { label: k };
    if (f.kind === "script") {
      const s = (ckState?.scripts || []).find((x) => x.version_id === Number(c.params[k]));
      return `${f.label}: ${s ? `${s.name} v${s.version}` : `Version #${c.params[k]}`}`;
    }
    if (f.kind === "select") return `${f.label}: ${(f.options.find((o) => o[0] === c.params[k]) || [0, c.params[k]])[1]}`;
    return `${f.label}: ${c.params[k]}`;
  });
  return parts.join(" · ") || "—";
}

function ckScopeText(meta, c) {
  const parts = [c.customer_name || "alle Kunden"];
  if (c.scope_role) parts.push(meta.roleGroups[c.scope_role] || meta.roles[c.scope_role] || c.scope_role);
  if (c.scope_group_id) parts.push(`Gruppe ${c.scope_group_name || `#${c.scope_group_id} (gelöscht)`}`);
  if (c.scope_location_id) parts.push(`Standort ${c.scope_location_name || `#${c.scope_location_id} (gelöscht)`}`);
  return parts.map(escapeHtml).join(" · ");
}

const CK_ICON_PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

// Ticket bei Alarm als Dreistufe (Paket P7 auto-vorgaenge; Server: lib/alert-tickets.js modeFor).
// customerAuto: Kundenschalter „Automatische Vorgänge“ — true/false, null = Check für alle Kunden,
// undefined = noch unbekannt.
const CK_TICKET_MODES = { inherit: "Kundenvorgabe", always: "immer", never: "nie" };
function ckTicketModeOptionsHtml(mode, customerAuto) {
  const extra = customerAuto === true ? " (derzeit an)" : customerAuto === false ? " (derzeit aus)" : customerAuto === null ? " (je Kunde nach dessen Schalter)" : "";
  return Object.entries(CK_TICKET_MODES)
    .map(([value, word]) => `<option value="${value}"${value === mode ? " selected" : ""}>${escapeHtml(word + (value === "inherit" ? extra : ""))}</option>`)
    .join("");
}
// Tabellenzelle: Zustand mit Zeichen UND Wort.
function ckTicketCellHtml(c) {
  const mode = CK_TICKET_MODES[c.ticket_mode] ? c.ticket_mode : "inherit";
  if (mode === "always") return '<span class="status-ok">✓ immer</span>';
  if (mode === "never") return '<span class="muted">– nie</span>';
  return '<span>Kundenvorgabe</span>';
}
// Kundenschalter für die Auswahl nachladen (Check eines Kunden) bzw. null (alle Kunden).
async function ckCustomerAuto(customerId) {
  if (!customerId) return null;
  try {
    return (await api(`/api/rmm/customer-automation?customer=${encodeURIComponent(customerId)}`)).autoTickets;
  } catch {
    return undefined;
  }
}

async function renderRmmChecks() {
  view.innerHTML = loadingHtml("Lädt Checks …");
  setHeaderPath(["RMM", "#/rmm"], "Checks");
  const [meta, customers, groups, scripts] = await Promise.all([
    api("/api/rmm/checks"),
    api("/api/customers").then((r) => r.customers).catch(() => []),
    api("/api/rmm/groups").then((r) => r.items).catch(() => []),
    api("/api/rmm/scripts").then((r) => r.items.filter((s) => s.version_id && !s.archived_at)).catch(() => []),
  ]);
  const editable = can("rmm.checks.edit");
  const items = meta.items;
  ckState = { meta, customers, groups, scripts, editing: null, byId: (id) => items.find((c) => c.id === Number(id)) };
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm/konfiguration">RMM-Einstellungen</a></div><h1>Checks</h1>
        <p class="measure">Ein Check prüft regelmäßig etwas auf den Geräten — etwa, ob genug Platz auf der Festplatte ist oder ein Dienst läuft.
          Schlägt er mehrmals hintereinander fehl, entsteht ein Alarm; ist wieder alles gut, löst sich der Alarm von selbst.
          Am schnellsten geht es mit einer Vorlage (Grundschutz für Server und Arbeitsplätze).</p></div>
      ${editable ? `<div class="view-header-actions"><button type="button" class="btn btn-secondary" id="ck-templates">Vorlage anwenden …</button><button type="button" class="btn btn-primary" id="ck-new" data-shortcut="new">${CK_ICON_PLUS}Check anlegen</button></div>` : ""}
    </div>
    <section class="card">
      ${items.length ? `<div class="table-scroll"><table class="data-table is-cards" id="ck-table">
        <caption class="sr-only">Checks</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Was wird geprüft</th><th scope="col">Schwere</th><th scope="col" class="num">Alarm nach</th><th scope="col">Gilt für</th><th scope="col" class="num">Trifft</th><th scope="col">Behebung</th><th scope="col">Ticket</th><th scope="col" class="num">Offen</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${items.map((c) => `<tr class="${c.enabled ? "" : "is-disabled"}" data-row-menu="" data-customer-id="${c.customer_id || ""}">
          <td data-label="Name">${editable ? `<button type="button" class="row-link" data-ck-edit="${c.id}">${escapeHtml(c.name)}</button>` : `<strong>${escapeHtml(c.name)}</strong>`}${c.enabled ? "" : ` ${rmmStatusBadge("info", "aus")}`}</td>
          <td data-label="Was wird geprüft">${escapeHtml(meta.types[c.type]?.label || c.type)}<div class="text-xs muted">${escapeHtml(ckParamText(meta, c))}</div></td>
          <td data-label="Schwere">${severityBadgeHtml(c.severity)}</td>
          <td data-label="Alarm nach" class="num">${c.failure_threshold}× <span class="text-xs muted">Fehler</span></td>
          <td data-label="Gilt für">${ckScopeText(meta, c)}${c.scope_broken ? ` ${rmmStatusBadge("warn", "Bezug gelöscht — trifft nichts")}` : ""}</td>
          <td data-label="Trifft" class="num">${c.matches} ${c.matches === 1 ? "Gerät" : "Geräte"}${c.override_count ? `<div class="text-xs muted">${c.override_count} ${c.override_count === 1 ? "Ausnahme" : "Ausnahmen"}</div>` : ""}</td>
          <td data-label="Behebung">${c.remediation ? escapeHtml(c.remediation.label || c.remediation.type) : `<span class="muted">—</span>`}</td>
          <td data-label="Ticket">${ckTicketCellHtml(c)}${c.ignore_maintenance ? `<div class="text-xs muted">meldet auch in Wartung</div>` : ""}</td>
          <td data-label="Offen" class="num">${c.open_alerts ? `<a href="#/rmm/alarme?q=${encodeURIComponent(c.name)}">${c.open_alerts}</a>` : ""}</td>
          <td class="row-menu-cell">${editable ? `${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${c.name}`) : ""}<div data-row-actions hidden>
            <button type="button" class="btn btn-ghost btn-sm" data-ck-edit="${c.id}">Bearbeiten</button>
            <button type="button" class="btn btn-ghost btn-sm" data-ck-dup="${c.id}">Duplizieren</button>
            ${meta.types[c.type]?.snmp ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-ck-ovr="${c.id}">Ausnahmen je Gerät …</button>`}
            <button type="button" class="btn btn-ghost btn-sm" data-ck-toggle="${c.id}" data-enabled="${c.enabled ? 0 : 1}">${c.enabled ? "Deaktivieren" : "Aktivieren"}</button>
            ${Object.entries(CK_TICKET_MODES).filter(([m]) => m !== (c.ticket_mode || "inherit")).map(([m, w]) => `<button type="button" class="btn btn-ghost btn-sm" data-ck-ticket="${c.id}" data-mode="${m}">Ticket bei Alarm: ${w}</button>`).join("")}
            <button type="button" class="btn btn-danger btn-sm" data-ck-del="${c.id}">Löschen</button></div>` : ""}</td>
        </tr>`).join("")}</tbody></table></div>`
        : `<div class="empty-state"><h2>Noch keine Checks</h2><p>Ohne Check meldet das RMM keine Alarme. Am einfachsten: eine Vorlage anwenden.</p>
          ${editable ? `<button type="button" class="btn btn-primary" data-ck-empty-tpl>Vorlage anwenden …</button>` : ""}</div>`}
    </section>
    <section class="card stack" id="ck-snmp-profiles"></section>`;
  // Eigene SNMP-OIDs (Agent 2.9, Nr. 16) bei den SNMP-Checks: rmm-snmp-profiles-ui.js.
  mountSnmpProfiles(document.getElementById("ck-snmp-profiles"));
  if (!editable) return;
  document.getElementById("ck-table")?.addEventListener("click", ckTableClick);
  document.getElementById("ck-new").addEventListener("click", () => ckOpenDialog(null));
  document.getElementById("ck-templates").addEventListener("click", ckTemplatesDialog);
  view.querySelector("[data-ck-empty-tpl]")?.addEventListener("click", ckTemplatesDialog);
}

async function ckTableClick(e) {
  const t = e.target.closest("[data-ck-edit],[data-ck-dup],[data-ck-ovr],[data-ck-toggle],[data-ck-ticket],[data-ck-del]");
  if (!t || !ckState) return;
  const c = ckState.byId(t.dataset.ckEdit || t.dataset.ckDup || t.dataset.ckOvr || t.dataset.ckToggle || t.dataset.ckTicket || t.dataset.ckDel);
  if (!c) return;
  if (t.dataset.ckEdit) ckOpenDialog(c);
  else if (t.dataset.ckDup) ckOpenDialog({ ...c, id: null, name: `${c.name} (Kopie)` });
  else if (t.dataset.ckOvr) ckOverridesDialog(c);
  else if (t.dataset.ckToggle) {
    try { rmmHoldNotice(await api(`/api/rmm/checks/${c.id}`, { method: "PATCH", body: JSON.stringify({ enabled: t.dataset.enabled === "1" }) })); renderRmmChecks(); }
    catch (err) { stackDialog.error(err.message); }
  } else if (t.dataset.ckTicket) {
    // Alarm → Ticket: Ticket-Regel je Check (Dreistufe, Paket P7).
    try {
      const r = await api(`/api/rmm/checks/${c.id}/ticket-rule`, { method: "PUT", body: JSON.stringify({ mode: t.dataset.mode }) });
      if (r.ticket_mode !== "never" && !r.intake) stackDialog.warn("Gespeichert. Die Ticket-Anbindung ist aber noch nicht eingerichtet (Dienst-Schlüssel fehlt) — bis dahin entsteht kein Ticket.");
      renderRmmChecks();
    } catch (err) { stackDialog.error(err.message); }
  } else if (t.dataset.ckDel) {
    if (!(await stackDialog.confirm(`Check „${c.name}" löschen? Offene Alarme bleiben bestehen, verlieren aber ihren Check.`))) return;
    try { await api(`/api/rmm/checks/${c.id}`, { method: "DELETE" }); renderRmmChecks(); }
    catch (err) { stackDialog.error(err.message); }
  }
}

// Eingabefelder der Parameter einer Check-Art. values: bisherige Parameter (Bearbeiten) oder Beispiel.
function ckParamFieldsHtml(type, values, customerId) {
  const { meta, scripts } = ckState;
  const def = meta.types[type];
  if (!def) return "";
  const entries = Object.entries(def.params);
  if (!entries.length) return `<p class="m-0 muted">Diese Art braucht keine weiteren Angaben.</p>`;
  return `<div class="field-row">${entries.map(([name, kind]) => {
    const f = meta.paramFields[name] || { label: name };
    const optional = kind.endsWith("?");
    const v = values && values[name] !== undefined ? values[name] : "";
    const id = `ck-p-${name}`;
    const label = `<label for="${id}">${escapeHtml(f.label)}${optional ? ` <span class="muted">(optional)</span>` : ""}</label>`;
    let input;
    if (f.kind === "script") {
      const list = scripts.filter((s) => !s.customer_id || String(s.customer_id) === String(customerId || ""));
      input = `<select id="${id}" data-param="${name}" data-kind="number"${optional ? "" : " required"}><option value="">Skript wählen …</option>${list.map((s) => `<option value="${s.version_id}"${Number(v) === s.version_id ? " selected" : ""}>${escapeHtml(s.name)} (v${s.version}${s.customer_name ? `, ${escapeHtml(s.customer_name)}` : ""})</option>`).join("")}</select>`;
    } else if (f.kind === "select") {
      input = `<select id="${id}" data-param="${name}" data-kind="string">${f.options.map(([ov, ol]) => `<option value="${ov}"${String(v) === ov ? " selected" : ""}>${escapeHtml(ol)}</option>`).join("")}</select>`;
    } else if (kind.startsWith("number")) {
      input = `<input id="${id}" type="number" data-param="${name}" data-kind="number" value="${escapeHtml(String(v))}"${f.min !== undefined ? ` min="${f.min}"` : ""}${f.max !== undefined ? ` max="${f.max}"` : ""}${f.step ? ` step="${f.step}"` : ""}${optional ? "" : " required"}>`;
    } else {
      input = `<input id="${id}" data-param="${name}" data-kind="string" value="${escapeHtml(String(v))}" maxlength="${name === "url" ? 500 : 200}" placeholder="${escapeHtml(f.placeholder || "")}"${optional ? "" : " required"}>`;
    }
    return `<div class="field">${label}${input}${f.hint ? `<span class="hint">${escapeHtml(f.hint)}</span>` : ""}</div>`;
  }).join("")}</div>`;
}

function ckRemediationHtml(rem, customerId) {
  const { meta, scripts } = ckState;
  if (!can("rmm.automation.edit")) {
    return rem ? `<p class="m-0 muted">Behebung: ${escapeHtml(rem.label || rem.type)} (ändern nur mit dem Recht „Automatik bearbeiten")</p>` : "";
  }
  const type = rem ? rem.type : "";
  const list = scripts.filter((s) => !s.customer_id || String(s.customer_id) === String(customerId || ""));
  return `<div class="field-row">
    <div class="field"><label for="ck-rem-type">Automatisch beheben</label>
      <select id="ck-rem-type"><option value="">nein — nur Alarm</option>${meta.remediationTypes.map((r) => `<option value="${r.type}"${type === r.type ? " selected" : ""}>${escapeHtml(r.label)}</option>`).join("")}</select>
      <span class="hint">Läuft einmal, wenn der Alarm aufgeht — nur wo der Funktionsschalter „Automatische Behebung“ an ist.</span></div>
    <div class="field" data-rem-for="SERVICE_START"${type === "SERVICE_START" ? "" : " hidden"}><label for="ck-rem-service">Dienstname</label><input id="ck-rem-service" value="${escapeHtml(rem?.params?.service || "")}" placeholder="Spooler"></div>
    <div class="field" data-rem-for="RUN_SCRIPT"${type === "RUN_SCRIPT" ? "" : " hidden"}><label for="ck-rem-script">Skript</label>
      <select id="ck-rem-script"><option value="">Skript wählen …</option>${list.map((s) => `<option value="${s.version_id}"${Number(rem?.params?.versionId) === s.version_id ? " selected" : ""}>${escapeHtml(s.name)} (v${s.version})</option>`).join("")}</select></div>
  </div>`;
}

async function ckLocationsOptions(customerId, selected) {
  if (!customerId) return `<option value="">alle Standorte</option>`;
  const r = await api(`/api/customers/${customerId}/locations`).catch(() => ({ locations: [] }));
  return `<option value="">alle Standorte</option>${(r.locations || []).map((l) => `<option value="${l.id}"${Number(selected) === l.id ? " selected" : ""}>${escapeHtml(l.name)}</option>`).join("")}`;
}

// Check anlegen, bearbeiten oder duplizieren — im Dialog statt unten an der Seite (Auftrag doku-rmm
// 2026-09-29). Anlegen geht Schritt für Schritt (Was? · Für welche Geräte? · Was passiert?),
// Bearbeiten und Duplizieren zeigen dieselben drei Abschnitte untereinander.
async function ckOpenDialog(c) {
  const { meta, customers } = ckState;
  const editing = c && c.id ? c : null;
  ckState.editing = editing;
  const types = meta.types;
  const type = c ? c.type : "disk_free_percent";
  const values = c ? c.params : types[type].example || { drive: "C:", lessThan: 10 };
  const cust = c ? c.customer_id : null;
  const sel = (a, b) => (String(a ?? "") === String(b ?? "") ? " selected" : "");
  const step1 = `
    <div class="field"><label for="ck-type">Art des Checks</label><select id="ck-type" data-search>${Object.entries(types).map(([k, t]) => `<option value="${k}"${sel(k, type)}>${escapeHtml(t.label)}</option>`).join("")}</select></div>
    <div id="ck-params">${ckParamFieldsHtml(type, values, cust)}</div>
    <div class="field"><label for="ck-name">Name <span class="muted">(optional)</span></label><input id="ck-name" maxlength="120" value="${escapeHtml(c ? c.name : "")}" placeholder="z. B. Plattenplatz knapp">
      <span class="hint">Steht im Alarm und in der Liste. Leer lassen = Art und Werte.</span></div>`;
  const step2 = `
    <div class="field-row">
      <div class="field"><label for="ck-cust">Kunde</label><select id="ck-cust" data-search><option value="">alle Kunden</option>${customers.map((x) => `<option value="${x.id}"${sel(x.id, cust)}>${escapeHtml(x.name)}</option>`).join("")}</select></div>
      <div class="field" data-scope-extra><label for="ck-role">Geräterolle</label><select id="ck-role"><option value="">alle Rollen</option>
        ${Object.entries(meta.roleGroups).map(([k, l]) => `<option value="${k}"${sel(k, c?.scope_role)}>${escapeHtml(l)}</option>`).join("")}
        ${Object.entries(meta.roles).map(([k, l]) => `<option value="${k}"${sel(k, c?.scope_role)}>${escapeHtml(l)}</option>`).join("")}</select></div>
    </div>
    <details class="fold" data-scope-extra${c && (c.scope_group_id || c.scope_location_id) ? " open" : ""}><summary>Weiter eingrenzen: Gerätegruppe oder Standort</summary>
      <div class="field-row">
        <div class="field"><label for="ck-group">Gerätegruppe</label><select id="ck-group"></select><span class="hint">Gruppen entstehen unter RMM-Einstellungen › Dynamische Gruppen.</span></div>
        <div class="field"><label for="ck-loc">Standort</label><select id="ck-loc"></select><span class="hint">Nur mit einem Kunden.</span></div>
      </div></details>
    <p class="m-0 muted" id="ck-snmp-hint" hidden>SNMP-Checks gelten für die SNMP-Ziele des Kunden (Drucker, USV, Switches); Rolle, Gruppe und Standort gibt es dort nicht.</p>`;
  const step3 = `
    <div class="field-row">
      <div class="field"><label for="ck-sev">Schwere des Alarms</label><select id="ck-sev">${meta.severities.map((s) => `<option value="${s}"${sel(s, c ? c.severity : "warning")}>${SEVERITY_LABELS[s]}</option>`).join("")}</select></div>
      <div class="field"><label for="ck-th">Alarm nach … Fehlern hintereinander</label><input id="ck-th" type="number" min="1" max="100" required value="${c ? c.failure_threshold : 3}">
        <span class="hint" id="ck-th-hint">${escapeHtml(ckThresholdHint(types[type]))}</span></div>
    </div>
    <div class="field"><label for="ck-ticket-mode">Ticket im Service Desk bei Alarm</label><select id="ck-ticket-mode">${ckTicketModeOptionsHtml((c && c.ticket_mode) || "inherit", undefined)}</select>
      <span class="hint">„Kundenvorgabe“ folgt dem Schalter „Automatische Vorgänge“ in der Kundenakte (Vorgabe an); „immer“ und „nie“ gelten unabhängig davon.</span></div>
    <label class="switch-line"><input type="checkbox" role="switch" id="ck-maint" aria-describedby="ck-maint-hint"${(c ? c.ignore_maintenance : CK_ALWAYS_REPORT_TYPES.has(type)) ? " checked" : ""}> Auch im Wartungsfenster melden</label>
    <p class="m-0 hint" id="ck-maint-hint">Für Sicherheits- und Backup-Prüfungen: Alarm und Benachrichtigung auch während einer Wartung. Eine automatische Behebung startet in der Wartung trotzdem nicht.</p>
    <div id="ck-rem">${ckRemediationHtml(c ? c.remediation : null, cust)}</div>`;

  const saved = await rmmWizard({
    id: "ck-form",
    title: editing ? `Check bearbeiten: ${c.name}` : c ? "Check duplizieren" : "Check anlegen",
    linear: !c,
    submitLabel: editing ? "Speichern" : "Check anlegen",
    steps: [
      { title: "Was soll geprüft werden?", hint: "Art wählen — die passenden Felder erscheinen darunter.", html: step1,
        enter: (sec) => ckWireForm(sec.closest("form"), c), check: (sec) => ckValidate(sec.closest("form"), 1) },
      { title: "Für welche Geräte?", hint: "Ohne Einschränkung gilt der Check für alle Geräte aller Kunden. Die Liste zeigt danach, wie viele Geräte er trifft.", html: step2,
        check: (sec) => ckValidate(sec.closest("form"), 2) },
      { title: "Was passiert bei einem Problem?", html: step3, check: (sec) => ckValidate(sec.closest("form"), 3) },
    ],
    onSubmit: (form) => ckSave(form, editing),
  });
  if (saved) renderRmmChecks();
}

// Abhängigkeiten im Formular: Art → Felder und SNMP-Hinweis, Kunde → Gruppen, Standorte, Skripte.
// Einmal je Dialog (auch beim Bearbeiten, wo alle Abschnitte zugleich „betreten" werden).
async function ckWireForm(form, c) {
  if (form.dataset.wired) return;
  form.dataset.wired = "1";
  const { meta, groups } = ckState;
  const types = meta.types;
  const sel = (a, b) => (String(a ?? "") === String(b ?? "") ? " selected" : "");
  const typeSel = form.querySelector("#ck-type");
  const custSel = form.querySelector("#ck-cust");
  const groupSel = form.querySelector("#ck-group");
  const locSel = form.querySelector("#ck-loc");
  const fillScope = async () => {
    const cid = custSel.value;
    groupSel.innerHTML = `<option value="">keine Einschränkung</option>${groups.filter((g) => !g.customer_id || String(g.customer_id) === cid).map((g) => `<option value="${g.id}"${sel(g.id, c?.scope_group_id)}>${escapeHtml(g.name)}${g.customer_name ? ` (${escapeHtml(g.customer_name)})` : ""}</option>`).join("")}`;
    locSel.innerHTML = await ckLocationsOptions(cid, c?.scope_location_id);
    locSel.disabled = !cid;
  };
  const applySnmp = () => {
    const snmp = !!types[typeSel.value]?.snmp;
    form.querySelectorAll("[data-scope-extra]").forEach((el) => (el.hidden = snmp));
    form.querySelector("#ck-snmp-hint").hidden = !snmp;
  };
  const wireRem = () => {
    const rt = form.querySelector("#ck-rem-type");
    if (rt) rt.addEventListener("change", () => form.querySelectorAll("[data-rem-for]").forEach((el) => (el.hidden = el.dataset.remFor !== rt.value)));
  };
  // „Kundenvorgabe (derzeit an/aus)“ nach dem gewählten Kunden (P7).
  const fillTicketMode = async () => {
    const sel = form.querySelector("#ck-ticket-mode");
    if (!sel) return;
    const auto = await ckCustomerAuto(custSel.value);
    sel.innerHTML = ckTicketModeOptionsHtml(sel.value, auto);
  };
  typeSel.addEventListener("change", () => {
    // Neue Checks der Art Defender aus / Firewall aus melden standardmäßig auch in der Wartung.
    if (!c && CK_ALWAYS_REPORT_TYPES.has(typeSel.value)) form.querySelector("#ck-maint").checked = true;
    if (!c) form.querySelector("#ck-th").value = types[typeSel.value]?.hardware ? "1" : "3";
    form.querySelector("#ck-th-hint").textContent = ckThresholdHint(types[typeSel.value]);
    form.querySelector("#ck-params").innerHTML = ckParamFieldsHtml(typeSel.value, types[typeSel.value].example || {}, custSel.value);
    applySnmp();
  });
  custSel.addEventListener("change", () => {
    fillScope();
    fillTicketMode();
    // Skriptlisten hängen am Kunden (kundeneigene Skripte nur beim selben Kunden).
    form.querySelector("#ck-params").innerHTML = ckParamFieldsHtml(typeSel.value, ckCollectParams(form), custSel.value);
    form.querySelector("#ck-rem").innerHTML = ckRemediationHtml(ckCollectRemediation(form) || null, custSel.value);
    wireRem();
  });
  wireRem();
  applySnmp();
  fillTicketMode();
  await fillScope();
}

function ckCollectParams(form) {
  const params = {};
  form.querySelectorAll("[data-param]").forEach((el) => {
    const v = el.value.trim();
    if (v === "") return;
    params[el.dataset.param] = el.dataset.kind === "number" ? Number(v) : v;
  });
  return params;
}

// undefined = kein Feld (Recht fehlt) → nicht mitschicken; null = keine Behebung.
function ckCollectRemediation(form) {
  const rt = form.querySelector("#ck-rem-type");
  if (!rt) return undefined;
  if (!rt.value) return null;
  if (rt.value === "SERVICE_START") return { type: "SERVICE_START", params: { service: form.querySelector("#ck-rem-service").value.trim() } };
  if (rt.value === "RUN_SCRIPT") {
    const id = Number(form.querySelector("#ck-rem-script").value) || null;
    return { type: "RUN_SCRIPT", scriptVersionId: id, params: { versionId: id } };
  }
  return { type: rt.value, params: {} };
}

// Validierung im Formular (eigener, ablehnender Schritt vor dem Speichern); der Server prüft
// dasselbe noch einmal (checks.validateCheck). part: 1 Was · 2 Für wen · 3 Was passiert.
function ckValidate(form, part) {
  const errors = [];
  if (part === 1) {
    form.querySelectorAll("[data-param]").forEach((el) => {
      const label = (form.querySelector(`label[for="${el.id}"]`)?.textContent || el.dataset.param).replace("(optional)", "").trim();
      if (el.required && !el.value.trim()) errors.push(`${label} fehlt.`);
      if (el.type === "number" && el.value !== "") {
        const n = Number(el.value);
        if (!Number.isFinite(n)) errors.push(`${label}: keine Zahl.`);
        else if ((el.min !== "" && n < Number(el.min)) || (el.max !== "" && n > Number(el.max))) errors.push(`${label}: ${el.min} bis ${el.max}.`);
      }
    });
  }
  if (part === 2 && form.querySelector("#ck-loc").value && !form.querySelector("#ck-cust").value) errors.push("Ein Standort geht nur mit einem Kunden.");
  if (part === 3) {
    const th = Number(form.querySelector("#ck-th").value);
    if (!Number.isInteger(th) || th < 1 || th > 100) errors.push("Alarm nach … Fehlern: 1 bis 100.");
    const rem = ckCollectRemediation(form);
    if (rem && rem.type === "SERVICE_START" && !rem.params.service) errors.push("Dienstname der Behebung fehlt.");
    if (rem && rem.type === "RUN_SCRIPT" && !rem.scriptVersionId) errors.push("Skript der Behebung fehlt.");
  }
  return errors;
}

// Hat sich die Behebung gegenüber dem gespeicherten Stand geändert? (Gespeichert ist der vorbereitete
// Schritt mit Label, Schlüssel und Prüfsumme — verglichen werden nur Art und Ziel.)
function ckRemediationChanged(rem, saved) {
  const key = (r) => (!r ? "" : r.type === "RUN_SCRIPT" ? `S:${Number(r.params?.versionId) || ""}` : `${r.type}:${r.params?.service || ""}`);
  return key(rem) !== key(saved);
}

// Speichern aus dem Dialog. Liefert true; ein Fehler (throw) bleibt im Dialog stehen.
async function ckSave(form, editing) {
  const meta = ckState.meta;
  const type = form.querySelector("#ck-type").value;
  const snmp = !!meta.types[type]?.snmp;
  const params = ckCollectParams(form);
  const name = form.querySelector("#ck-name").value.trim()
    || `${meta.types[type]?.label || type}${Object.keys(params).length ? ` (${ckParamText(meta, { type, params })})` : ""}`.slice(0, 120);
  const body = {
    name, type, params, severity: form.querySelector("#ck-sev").value,
    failure_threshold: Number(form.querySelector("#ck-th").value),
    customer_id: form.querySelector("#ck-cust").value || null,
    scope_role: snmp ? "" : form.querySelector("#ck-role").value,
    scope_group_id: snmp ? null : form.querySelector("#ck-group").value || null,
    scope_location_id: snmp ? null : form.querySelector("#ck-loc").value || null,
    ignore_maintenance: !!form.querySelector("#ck-maint")?.checked,
  };
  const rem = ckCollectRemediation(form);
  // Behebung nur mitschicken, wenn sie sich ändert — sonst scheiterte ein Speichern ohne das Recht
  // "Automatik bearbeiten" an einer Behebung, die jemand anderes eingetragen hat.
  if (rem !== undefined && (!editing || ckRemediationChanged(rem, editing.remediation))) body.remediation = rem;
  const saved = editing
    ? await api(`/api/rmm/checks/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) })
    : await api("/api/rmm/checks", { method: "POST", body: JSON.stringify(body) });
  // Ticket-Regel (P7): nur wenn sie sich ändert; ein neuer Check steht ohne Angabe auf Kundenvorgabe.
  const wantMode = form.querySelector("#ck-ticket-mode")?.value || "inherit";
  const checkId = editing ? editing.id : saved && saved.id;
  if (checkId && wantMode !== ((editing && editing.ticket_mode) || "inherit")) {
    await api(`/api/rmm/checks/${checkId}/ticket-rule`, { method: "PUT", body: JSON.stringify({ mode: wantMode }) });
  }
  // Bedenkzeit (rmm-hold-ui.js): ein Check mit neuem Skript läuft erst nach Ablauf.
  if (!rmmHoldNotice(saved)) stackDialog.notice(editing ? "Check gespeichert." : `Check „${name}“ angelegt.`);
  return true;
}

async function ckTemplatesDialog() {
  const { meta, customers } = ckState;
  const answer = await rmmDialog(`
    <h2>Checks aus einer Vorlage anlegen</h2>
    <form id="ck-tpl-form" class="stack">
      <p class="m-0 muted">Eine Vorlage legt mehrere übliche Checks auf einmal an. Danach lässt sich jeder einzeln ändern oder abschalten.</p>
      ${Object.entries(meta.templates).map(([k, t], i) => `<label class="check"><input type="radio" name="tpl" value="${k}"${i === 0 ? " checked" : ""}> <span><strong>${escapeHtml(t.label)}</strong> (${t.count} Checks)<br><span class="text-sm muted">${escapeHtml(t.description)}</span></span></label>`).join("")}
      <div class="field"><label for="ck-tpl-cust">Für</label><select id="ck-tpl-cust"><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select>
        <span class="hint">Was es aus dieser Vorlage für diesen Bereich schon gibt, wird nicht doppelt angelegt. Die Checks lassen sich danach einzeln ändern oder abschalten.</span></div>
      <div class="cluster"><button type="submit" class="btn btn-primary">Anwenden</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "ck-tpl-form", (form) => ({ key: form.querySelector("input[name=tpl]:checked")?.value, customer_id: form.querySelector("#ck-tpl-cust").value || null }));
  if (!answer || !answer.key) return;
  try {
    const out = await api(`/api/rmm/check-templates/${answer.key}/apply`, { method: "POST", body: JSON.stringify({ customer_id: answer.customer_id }) });
    if (out.held) rmmHoldNotice(out);
    else stackDialog.notice(out.created ? `${out.created} Checks angelegt${out.skipped ? `, ${out.skipped} gab es schon` : ""}.` : "Alle Checks dieser Vorlage gibt es hier schon.");
    renderRmmChecks();
  } catch (err) { stackDialog.error(err.message); }
}

async function ckOverridesDialog(c) {
  const { meta } = ckState;
  const load = async () => (await api(`/api/rmm/checks/${c.id}/overrides`)).items;
  let items = await load().catch(() => []);
  const thresholdParams = Object.keys(meta.types[c.type]?.params || {}).filter((p) => meta.overridableParams.includes(p));
  const render = () => {
    openDialog(`
      <h2>Ausnahmen: ${escapeHtml(c.name)}</h2>
      <div class="stack">
        <p class="m-0">Ein ausgenommenes Gerät prüft dieser Check nicht mehr; ein dort offener Alarm schließt sich beim nächsten Lauf. Eine eigene Schwelle gilt nur für dieses Gerät.</p>
        ${items.length ? `<ul class="plain-list">${items.map((o) => `<li class="justify-between cluster">
            <span><a href="#/kunden/${o.customer_id}/geraete/${o.general_device_id}">${escapeHtml(o.device_name)}</a> <span class="muted">(${escapeHtml(o.customer_name)})</span> —
              ${o.mode === "exclude" ? rmmStatusBadge("info", "ausgenommen") : rmmStatusBadge("warn", `eigene Schwelle ${Object.entries(o.params || {}).map(([k, v]) => `${meta.paramFields[k]?.label || k} ${v}`).join(", ")}${o.failure_threshold ? `, ${o.failure_threshold}×` : ""}`)}
              ${o.note ? `<span class="muted">· ${escapeHtml(o.note)}</span>` : ""}</span>
            <button type="button" class="btn btn-ghost btn-sm" data-ovr-del="${o.general_device_id}">Entfernen</button></li>`).join("")}</ul>` : `<p class="m-0 muted">Noch keine Ausnahme.</p>`}
        <form id="ovr-form" class="stack">
          <h3 class="m-0">Ausnahme hinzufügen</h3>
          <div class="field"><label for="ovr-search">Gerät suchen</label><input id="ovr-search" type="search" placeholder="Name, IP, Seriennummer" autocomplete="off"></div>
          <div class="field"><label for="ovr-device">Gerät</label><select id="ovr-device"><option value="">erst suchen …</option></select></div>
          <div class="field"><span class="label">Art</span>
            <label class="check"><input type="radio" name="ovr-mode" value="exclude" checked> Gerät ausnehmen</label>
            <label class="check"><input type="radio" name="ovr-mode" value="threshold"> Eigene Schwelle</label></div>
          <div class="field-row" id="ovr-th" hidden>
            ${thresholdParams.map((p) => `<div class="field"><label for="ovr-p-${p}">${escapeHtml(meta.paramFields[p]?.label || p)}</label><input id="ovr-p-${p}" type="number" data-ovr-param="${p}" placeholder="${escapeHtml(String(c.params[p] ?? ""))}"></div>`).join("")}
            <div class="field"><label for="ovr-fth">Fehl-Messungen bis Alarm</label><input id="ovr-fth" type="number" min="1" max="100" placeholder="${c.failure_threshold}"></div>
          </div>
          <div class="field"><label for="ovr-note">Grund</label><input id="ovr-note" maxlength="300" placeholder="z. B. Rendermaschine, immer voll ausgelastet"></div>
          <p class="field-error" id="ovr-error" role="alert" hidden></p>
          <div class="cluster"><button type="submit" class="btn btn-primary">Hinzufügen</button><button type="button" class="btn btn-ghost" id="ovr-close">Schließen</button></div>
        </form>
      </div>`);
    const form = document.getElementById("ovr-form");
    document.getElementById("ovr-close").addEventListener("click", () => { closeDialog(); renderRmmChecks(); });
    form.querySelectorAll("input[name=ovr-mode]").forEach((r) => r.addEventListener("change", () => {
      document.getElementById("ovr-th").hidden = form.querySelector("input[name=ovr-mode]:checked").value !== "threshold";
    }));
    let timer = null;
    document.getElementById("ovr-search").addEventListener("input", (e) => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const qv = e.target.value.trim();
        const p = new URLSearchParams({ q: qv, agent: "any", pageSize: "20" });
        if (c.customer_id) p.set("customer", String(c.customer_id));
        const r = qv ? await api(`/api/device-file-list-all?${p}`).catch(() => ({ items: [] })) : { items: [] };
        const list = r.items.filter((i) => i.source === "general");
        document.getElementById("ovr-device").innerHTML = list.length
          ? list.map((i) => `<option value="${i.key.slice(1)}">${escapeHtml(i.name)} (${escapeHtml(i.customerName || "")})</option>`).join("")
          : `<option value="">kein Treffer</option>`;
      }, 250);
    });
    document.querySelectorAll("[data-ovr-del]").forEach((b) => b.addEventListener("click", async () => {
      const ovr = items.find((o) => String(o.general_device_id) === b.dataset.ovrDel);
      if (!await stackDialog.confirm(`Ausnahme${ovr ? ` für „${ovr.device_name}"` : ""} entfernen? Der Check gilt dort danach wieder mit den normalen Werten.`, { title: "Ausnahme entfernen", confirmLabel: "Entfernen", danger: true })) return;
      try { await api(`/api/rmm/checks/${c.id}/overrides/${b.dataset.ovrDel}`, { method: "DELETE" }); items = await load(); render(); }
      catch (err) { stackDialog.error(err.message); }
    }));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = document.getElementById("ovr-error");
      const deviceId = document.getElementById("ovr-device").value;
      if (!deviceId) { err.textContent = "Bitte ein Gerät suchen und wählen."; err.hidden = false; return; }
      const mode = form.querySelector("input[name=ovr-mode]:checked").value;
      const params = {};
      form.querySelectorAll("[data-ovr-param]").forEach((el) => { if (el.value !== "") params[el.dataset.ovrParam] = Number(el.value); });
      const fth = document.getElementById("ovr-fth").value;
      if (mode === "threshold" && !Object.keys(params).length && !fth) { err.textContent = "Eigene Schwelle: mindestens einen Wert angeben."; err.hidden = false; return; }
      try {
        await api(`/api/rmm/checks/${c.id}/overrides/${deviceId}`, {
          method: "PUT", body: JSON.stringify({ mode, params, failure_threshold: fth ? Number(fth) : null, note: document.getElementById("ovr-note").value }),
        });
        items = await load();
        render();
      } catch (e2) { err.textContent = e2.message; err.hidden = false; }
    });
  };
  render();
}
