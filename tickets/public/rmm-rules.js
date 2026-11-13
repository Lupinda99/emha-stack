// RMM-Automationen in der Verwaltung „Automationen" (Auftrag 2026-09-29): Regeln wie „Server länger
// als 20 min nicht erreichbar und nicht manuell heruntergefahren → Ticket kritisch" anlegen und
// ändern. Die Regel ist eine gewöhnliche Automationsregel mit einem rmm_*-Auslöser; ausgewertet
// wird im Minutenjob des Servers (lib/rmm-rules.js) gegen den Gerätezustand aus doku.
//
// Wird VOR app.js geladen und definiert nur Funktionen; Helfer aus app.js (openDialog, field,
// escapeHtml, userOptionsHtml, teamOptionsHtml, customerOptionsHtml, saveRecord …) werden erst beim
// Aufruf gebraucht.

/* eslint-disable no-unused-vars */

const RMM_TRIGGER_LABELS = {
  rmm_offline: "RMM: Gerät nicht erreichbar",
  rmm_check: "RMM: Monitor fehlgeschlagen",
  rmm_disk: "RMM: Festplatte knapp",
  rmm_memory: "RMM: Arbeitsspeicher knapp",
  rmm_alert: "RMM: Alarm ab Schwere",
  rmm_new_device: "RMM: Neues Gerät registriert",
};
const RMM_TRIGGERS = Object.keys(RMM_TRIGGER_LABELS);
function isRmmTrigger(t) {
  return RMM_TRIGGERS.includes(t);
}

// Monitor-Typen aus doku (checks.js). „alle" = jeder fehlgeschlagene Monitor.
const RMM_CHECK_TYPES = [
  ["", "alle Monitore"],
  ["service_running", "Dienst läuft"], ["process_running", "Prozess läuft"], ["ping_host", "Ping"],
  ["tcp_port", "TCP-Port"], ["http_check", "HTTP"], ["cert_expiry", "Zertifikat läuft ab"],
  ["disk_free_percent", "Festplatte frei"], ["disk_health", "Festplattenzustand"], ["cpu_percent", "CPU-Last"],
  ["mem_percent", "Arbeitsspeicher"], ["pending_reboot", "Neustart ausstehend"], ["defender_off", "Virenschutz aus"],
  ["firewall_off", "Firewall aus"], ["eventlog_match", "Ereignisprotokoll"], ["script_check", "Skript"],
  ["hyperv_vm", "Hyper-V-VM"], ["clock_skew", "Uhrzeit"], ["snmp_unreachable", "SNMP nicht erreichbar"],
  ["snmp_interface_down", "SNMP-Schnittstelle aus"], ["printer_supply_low", "Druckerverbrauchsmaterial"],
  ["ups_on_battery", "USV im Batteriebetrieb"], ["ups_charge_low", "USV-Ladung niedrig"],
];
const RMM_SEVERITIES = [["info", "Info"], ["warning", "Warnung"], ["error", "Fehler"], ["critical", "kritisch"]];

// Hinweiszeile über der Regelliste: ist doku angebunden, wann lief es zuletzt, wie viele Geräte.
function rmmStatusHtml(status, hasRules) {
  if (!hasRules) return "";
  if (!status || !status.configured) {
    return `<p class="callout callout-warn">! RMM-Regeln sind angelegt, aber die Anbindung an die IT-Dokumentation fehlt (die gemeinsame Verbindung ist nicht eingerichtet). Die Regeln laufen erst, wenn die Administration sie in Service Desk und IT-Dokumentation einträgt (Handbuch, „Einstellungen“).</p>`;
  }
  const r = status.lastRun;
  if (!r) return `<p class="muted">RMM-Regeln: noch kein Lauf seit dem letzten Start — sie laufen einmal je Minute.</p>`;
  if (!r.available) return `<p class="callout callout-warn">! Letzter RMM-Lauf ${escapeHtml(fmtDate(r.at))}: IT-Dokumentation nicht erreichbar (${escapeHtml(r.reason || "unbekannt")}). Solange werden keine Tickets angelegt oder gelöst.</p>`;
  return `<p class="muted">✓ Letzter RMM-Lauf ${escapeHtml(fmtDate(r.at))}: ${r.devices} Geräte geprüft, ${r.opened} Ticket(s) angelegt, ${r.closed} erledigt.</p>`;
}

function openRmmRuleDialog(existing, { name = "", trigger = "rmm_offline", converted = false, original = null } = {}) {
  const a = existing || { name, trigger, conditions: {}, actions: {}, active: true };
  const c = a.conditions || {};
  const act = a.actions || {};
  const defaults = { minutes: 20, freePercent: 10, memPercent: 95, minSeverity: "error" };
  const opt = (v, l, sel) => `<option value="${escapeHtml(v)}" ${sel ? "selected" : ""}>${escapeHtml(l)}</option>`;
  const overlay = openDialog(`
    <h2>${existing ? "RMM-Regel bearbeiten" : "RMM-Regel anlegen"}</h2>
    <p class="muted">Prüft einmal je Minute die Geräte mit Agent aus der IT-Dokumentation und legt bei einem Treffer ein Ticket an — je Regel und Gerät höchstens eins.</p>
    <form id="rmm-form" class="stack" novalidate data-search-selects>
      ${field(`<label for="rr-name">Name <span aria-hidden="true">*</span></label>`, `<input id="rr-name" required maxlength="120" value="${escapeHtml(a.name || "")}" placeholder="Server offline → kritisch">`)}
      <fieldset class="field-group">
        <legend>Auslöser</legend>
        <div class="field-row">
          ${field(`<label for="rr-trigger">Wenn</label>`, `<select id="rr-trigger">${RMM_TRIGGERS.map((t) => opt(t, RMM_TRIGGER_LABELS[t].replace(/^RMM: /, ""), a.trigger === t)).join("")}</select>`)}
          ${field(`<label for="rr-device">Gerätetyp</label>`, `<select id="rr-device">${[["alle", "alle Geräte"], ["server", "nur Server"], ["arbeitsplatz", "nur Arbeitsplätze"]].map(([v, l]) => opt(v, l, (c.device || "alle") === v)).join("")}</select>`, `<span class="hint">Server = RMM-Rolle Server/DC/Terminalserver/Hyper-V oder Gerätetyp „Server".</span>`)}
        </div>
        <div class="field-row">
          <div class="field" data-for="rmm_offline"><label for="rr-minutes">Länger als (Minuten) <span aria-hidden="true">*</span></label><input id="rr-minutes" type="number" min="1" max="10080" step="1" required value="${c.minutes || defaults.minutes}"></div>
          <div class="field" data-for="rmm_check"><label for="rr-check-type">Monitor</label><select id="rr-check-type">${RMM_CHECK_TYPES.map(([v, l]) => opt(v, l, (c.checkType || "") === v)).join("")}</select></div>
          <div class="field" data-for="rmm_check"><label for="rr-check-name">Name enthält</label><input id="rr-check-name" maxlength="80" value="${escapeHtml(c.checkName || "")}" placeholder="optional"></div>
          <div class="field" data-for="rmm_disk"><label for="rr-free">Frei unter (%) <span aria-hidden="true">*</span></label><input id="rr-free" type="number" min="1" max="99" step="1" required value="${c.freePercent || defaults.freePercent}"></div>
          <div class="field" data-for="rmm_disk"><label for="rr-drive">Laufwerk</label><input id="rr-drive" maxlength="8" value="${escapeHtml(c.drive || "")}" placeholder="alle, z. B. C:"></div>
          <div class="field" data-for="rmm_memory"><label for="rr-mem">Belegt ab (%) <span aria-hidden="true">*</span></label><input id="rr-mem" type="number" min="50" max="100" step="1" required value="${c.memPercent || defaults.memPercent}"></div>
          <div class="field" data-for="rmm_alert"><label for="rr-severity">Schwere ab</label><select id="rr-severity">${RMM_SEVERITIES.map(([v, l]) => opt(v, l, (c.minSeverity || defaults.minSeverity) === v)).join("")}</select></div>
        </div>
        <p class="hint" data-for="rmm_new_device">Greift für Geräte, die nach dem Anlegen der Regel registriert werden (bis 24 h danach).</p>
        <p class="hint" data-for="rmm_alert">doku legt für Monitore mit „Ticket anlegen" schon selbst Tickets an — diese Regel ist für alle übrigen Alarme gedacht.</p>
      </fieldset>
      <fieldset class="field-group">
        <legend>Bedingungen</legend>
        <div class="field-row">
          ${field(`<label for="rr-customer">Kunde</label>`, `<select id="rr-customer">${customerOptionsHtml(c.customerId || "", { empty: "Alle Kunden" })}</select>`)}
          ${field(`<label for="rr-name-contains">Gerätename enthält</label>`, `<input id="rr-name-contains" maxlength="80" value="${escapeHtml(c.nameContains || "")}" placeholder="optional, z. B. SRV">`)}
        </div>
        <label class="check" data-for="rmm_offline"><input type="checkbox" id="rr-skip-shutdown" ${c.skipShutdown !== false ? "checked" : ""}> Nicht, wenn das Gerät über das RMM heruntergefahren wurde</label>
        <label class="check"><input type="checkbox" id="rr-skip-maint" ${c.skipMaintenance !== false ? "checked" : ""}> Nicht im Wartungsmodus</label>
      </fieldset>
      <fieldset class="field-group">
        <legend>Aktion: Ticket anlegen</legend>
        <div class="field-row">
          ${field(`<label for="rr-priority">Priorität</label>`, `<select id="rr-priority">${meta.priorities.map((p) => opt(p, `${PRIORITY_SIGN[p] || ""} ${PRIORITY_LABELS[p]}`.trim(), (act.priority || (a.trigger === "rmm_offline" ? "kritisch" : "normal")) === p)).join("")}</select>`)}
          ${teamsCache.length ? field(`<label for="rr-team">Team</label>`, `<select id="rr-team">${teamOptionsHtml(act.teamId || "")}</select>`) : ""}
          ${field(`<label for="rr-assignee">Zuständig</label>`, `<select id="rr-assignee">${userOptionsHtml(act.assignee || "")}</select>`)}
        </div>
        <div class="field-row">
          ${field(`<label for="rr-fallback">Ersatzkunde</label>`, `<select id="rr-fallback">${customerOptionsHtml(act.customerId || "", { empty: "„Unzugeordnet“" })}</select>`, `<span class="hint">Für Geräte ohne Kundenzuordnung.</span>`)}
          ${field(`<label for="rr-title">Titel</label>`, `<input id="rr-title" maxlength="160" value="${escapeHtml(act.title || "")}" placeholder="Vorgabe: Auslöser">`, `<span class="hint">Der Gerätename wird angehängt.</span>`)}
        </div>
        <label class="check" data-not-for="rmm_new_device"><input type="checkbox" id="rr-autoclose" ${act.autoClose !== false ? "checked" : ""}> Ticket automatisch lösen, sobald wieder alles in Ordnung ist</label>
        <p class="hint">Keine Doppelten: solange die Bedingung anhält, entsteht für dasselbe Gerät kein zweites Ticket.</p>
      </fieldset>
      <label class="switch-line"><input type="checkbox" role="switch" id="rr-active" ${a.active !== false ? "checked" : ""}> Aktiv</label>
      ${existing ? `<p class="hint" id="rr-live"${a.active !== false ? "" : " hidden"}>! Die Regel ist aktiv: Änderungen an Auslöser, Bedingungen und Aktion werden erst mit „Fertig“ gespeichert (der Name sofort): jede Änderung wirkt sonst schon beim nächsten Minutenlauf auf alle Geräte.</p>` : ""}
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("rr") : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Regel anlegen</button></div>`}
    </form>
  `);
  const triggerSel = overlay.querySelector("#rr-trigger");
  const sync = () => {
    const t = triggerSel.value;
    overlay.querySelectorAll("[data-for]").forEach((el) => { el.hidden = el.dataset.for !== t; });
    overlay.querySelectorAll("[data-not-for]").forEach((el) => { el.hidden = el.dataset.notFor === t; });
  };
  triggerSel.addEventListener("change", sync);
  sync();
  const val = (id) => overlay.querySelector(`#${id}`)?.value ?? "";
  const checked = (id) => !!overlay.querySelector(`#${id}`)?.checked;
  const readRule = () => {
    const trigger = triggerSel.value;
    const conditions = { device: val("rr-device"), skipMaintenance: checked("rr-skip-maint") };
    if (val("rr-customer")) conditions.customerId = Number(val("rr-customer"));
    if (val("rr-name-contains").trim()) conditions.nameContains = val("rr-name-contains").trim();
    if (trigger === "rmm_offline") { conditions.minutes = Number(val("rr-minutes")); conditions.skipShutdown = checked("rr-skip-shutdown"); }
    if (trigger === "rmm_check") { if (val("rr-check-type")) conditions.checkType = val("rr-check-type"); if (val("rr-check-name").trim()) conditions.checkName = val("rr-check-name").trim(); }
    if (trigger === "rmm_disk") { conditions.freePercent = Number(val("rr-free")); if (val("rr-drive").trim()) conditions.drive = val("rr-drive").trim(); }
    if (trigger === "rmm_memory") conditions.memPercent = Number(val("rr-mem"));
    if (trigger === "rmm_alert") conditions.minSeverity = val("rr-severity");
    const actions = { priority: val("rr-priority"), autoClose: trigger !== "rmm_new_device" && checked("rr-autoclose") };
    if (val("rr-team")) actions.teamId = Number(val("rr-team"));
    if (val("rr-assignee")) actions.assignee = val("rr-assignee");
    if (val("rr-fallback")) actions.customerId = Number(val("rr-fallback"));
    if (val("rr-title").trim()) actions.title = val("rr-title").trim();
    return { name: val("rr-name"), trigger, conditions, actions, active: checked("rr-active") };
  };
  // Bestehende Regel: nur eine vollständige, gültige Regel wird gespeichert (Name, Schwellwerte im
  // erlaubten Bereich); der Aktiv-Schalter gilt erst mit „Fertig". Eine aktive Regel speichert mit
  // 2 s Entprellung, weil jede Änderung schon beim nächsten Minutenlauf wirkt.
  if (existing) {
    const form = overlay.querySelector("#rmm-form");
    // Aktive Regel (oder aus einer anderen Regel umgestellt): nur der Name von selbst, Auslöser,
    // Bedingungen und Aktion erst mit „Fertig“ — jede Änderung setzt den Gerätezustand zurück und
    // wirkt beim nächsten Minutenlauf. Der gespeicherte Stand kommt aus dem geladenen Datensatz.
    const RULE_KEYS = ["trigger", "conditions", "actions", "active"];
    const src = original || existing;
    const held = deferredValues(null, RULE_KEYS, { trigger: src.trigger, conditions: src.conditions || {}, actions: src.actions || {}, active: src.active !== false });
    let liveActive = src.active !== false;
    const holdAll = () => converted || liveActive;
    const saver = wireAutosaveDialog(overlay, "#rmm-form", {
      deferred: () => (holdAll() ? "input:not(#rr-name), select, textarea" : "#rr-active"),
      delay: () => (liveActive ? 2000 : 1000),
      validate: ({ final }) => {
        if (!final && holdAll()) return val("rr-name").trim() ? "" : "Name: erforderlich.";
        return formValidityMessage(form) || (!val("rr-name").trim() ? "Name: erforderlich." : "");
      },
      save: async ({ final }) => {
        const body = held.apply(readRule(), final, holdAll() ? RULE_KEYS : ["active"]);
        await api(`/api/automations/${existing.id}`, { method: "PUT", body, headers: final ? undefined : { "X-Autosave": "1" } });
        held.commit(body);
        liveActive = body.active;
      },
      afterClose: () => render(),
    });
    // Aus einer normalen Regel umgestellt: die neue Fassung steht erst mit „Fertig" — nicht verlieren.
    if (converted) saver.markDirty();
    return;
  }
  wireDialogForm(overlay, "#rmm-form", async () => {
    const body = readRule();
    await saveRecord("/api/automations", null, body);
    overlay.remove();
    render();
  });
}
