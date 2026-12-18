// Alarm-Benachrichtigungen (#/rmm/benachrichtigungen): Regeln, Test, Versandprotokoll.
//
// Geladen nach rmm-tools-ui.js (rmmDialog, rmmStatusBadge) und app.js (api, escapeHtml, can,
// loadingHtml, setHeaderPath, EYE_ICON, COPY_ICON, wirePasswordInputs).
"use strict";

const NOTIFY_CHANNELS = {
  email: "E-Mail", teams: "Microsoft Teams", ntfy: "Push (ntfy)", webhook: "Webhook", sms: "SMS", settings: "Zentraler Kanal",
};
// Neue Regeln: E-Mail (Adressen/Gruppen), SMS oder ein zentraler Kanal. Eigene Adressen (Teams/ntfy/Webhook) gibt es
// nur noch bei Regeln, die noch nicht übernommen sind.
const NOTIFY_NEW_CHANNELS = ["settings", "email", "sms"];
const NOTIFY_SEVERITY = { info: "Hinweis", warning: "Warnung", error: "Fehler", critical: "Kritisch" };
// Kanäle, deren Ziel in `recipients` steht (Adressen/Gruppen bzw. Rufnummern) statt in einer geheimen Adresse.
const NOTIFY_RECIPIENT_CHANNELS = ["email", "sms"];
const NOTIFY_KIND = { opened: "Neu", escalated: "Eskaliert", repeat: "Erinnerung", resolved: "Behoben", test: "Test", stage: "Eskalationsstufe", "stage-resolved": "Entwarnung (Stufe)" };

function notifyChannelHint(channel) {
  return {
    email: "Adressen und/oder Authentik-Gruppen (z. B. rmm-admin), durch Komma getrennt. Gruppen gehen über die Benachrichtigungen in den Einstellungen — jeder kann sie dort für sich abschalten.",
    teams: "In Teams: Kanal → Workflows → „Benachrichtigungen erhalten, wenn eine Webhookanforderung empfangen wird“ → die erzeugte Adresse hier eintragen.",
    ntfy: "Push aufs Handy mit der App ntfy: ein schwer zu erratendes Thema abonnieren (z. B. https://ntfy.sh/emha-a8f3k2…) oder den eigenen ntfy-Server. Token nur bei geschütztem Thema.",
    webhook: "Beliebiger Empfänger, der JSON per POST annimmt (event, title, text, url, severity, alert). Optional mit Bearer-Token.",
    settings: "Teams, Slack, Discord, ntfy, E-Mail-Verteiler und Webhook pflegt der ganze Stack unter Einstellungen › Kanäle. Hier wird nur der Kanal gewählt; Adresse und Format liegen dort.",
    sms: "Rufnummern im internationalen Format (+491701234567), durch Komma getrennt, höchstens 5. Kurztext bis 160 Zeichen. Jede SMS kostet Geld: Erinnerungen gehen höchstens alle 6 Stunden raus, je Regel gibt es einen Tagesdeckel. Das Gateway richtet der Administrator ein.",
  }[channel] || "";
}

async function renderRmmNotifications() {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Benachrichtigungen …");
  const [data, log, customers, oncallData] = await Promise.all([
    api("/api/rmm/notification-rules"),
    api("/api/rmm/notification-log").catch(() => ({ items: [] })),
    api("/api/customers").then((r) => r.customers).catch(() => []),
    // Bereitschaftspläne (rmm-oncall-ui.js) für die Eskalationsstufen. can_edit: dieses Konto darf Pläne
    // pflegen (Recht und unbeschränkter Kundenkreis) — nur dann liefert der Server auch die Kontaktdaten.
    api("/api/rmm/oncall-plans").catch(() => ({ items: [], can_edit: false })),
  ]);
  const oncallPlans = oncallData.items || [];
  setHeaderPath("Benachrichtigungen");
  const mayEdit = can("rmm.notifications.edit");
  const quiet = (r) => (r.quiet_start == null ? "keine" : `${r.quiet_start}–${r.quiet_end} Uhr${r.quiet_except_critical ? ", Kritisches trotzdem" : ""}`);
  view.innerHTML = `
    ${rmmAdminHead("benachrichtigungen", { introHtml: `Wer bei welchem RMM-Alarm eine Nachricht bekommt: über einen zentralen Kanal aus den Einstellungen, per E-Mail oder per SMS.`, actions: `${mayEdit ? `<button type="button" class="btn btn-primary" data-new>Regel anlegen</button>` : ""}`, })}
    <section class="card stack">
      <p class="m-0">Eine Regel meldet offene Alarme, sobald sie entstehen, bei Eskalation, auf Wunsch als Erinnerung, solange niemand sie bestätigt hat,
        und wenn sie behoben sind. Eine neue Regel gilt für Alarme ab ihrem Anlegen.</p>
      <p class="callout m-0">Teams, Slack, Discord, ntfy, E-Mail-Verteiler und Webhooks pflegst du zentral unter <a href="${escapeHtml(window.stack && window.stack.url ? `${window.stack.url("settings")}/#/chat` : "#")}">Einstellungen › Kanäle ↗</a> — dieselben Kanäle nutzen auch die Monitoring-Alarme. Hier wählst du nur einen davon; E-Mail an Adressen oder Authentik-Gruppen und SMS trägst du direkt in der Regel ein.</p>
      ${data.channelsError ? `<div class="callout callout-warn"><strong>Kanäle nicht ladbar.</strong> ${escapeHtml(data.channelsError)} Bestehende Regeln senden weiter, sobald die Einstellungen wieder antworten.</div>` : ""}
      ${data.items.some((x) => ["teams", "ntfy", "webhook"].includes(x.channel)) ? `<div class="callout callout-warn"><strong>Noch nicht übernommen:</strong> Regeln mit eigener Teams-, ntfy- oder Webhook-Adresse werden beim Start automatisch nach Einstellungen › Kanäle übernommen. Regeln mit Token (Bearer) bleiben, bis du sie dort als Kanal anlegst und hier wählst.</div>` : ""}
      ${data.mailConfigured ? "" : `<div class="callout callout-warn">Der E-Mail-Konnektor ist noch nicht eingerichtet (Einstellungen → E-Mail). Mail-Regeln scheitern bis dahin; Teams, ntfy und Webhook gehen trotzdem.</div>`}
      ${data.smsConfigured || !data.items.some((r) => r.channel === "sms") ? "" : `<div class="callout callout-warn"><strong>SMS: nicht eingerichtet.</strong> Es ist kein SMS-Gateway hinterlegt. SMS-Regeln bleiben gespeichert, gesendet wird nichts — im Versandprotokoll steht „übersprungen“, bis der Administrator das Gateway einrichtet.</div>`}
    </section>
    ${data.items.length === 0 ? `<div class="mt-4 empty-state"><h2>Noch keine Regel</h2><p>Ohne Regel sieht man Alarme nur hier in der Oberfläche.${mayEdit ? " Die erste Regel legst du oben mit „Regel anlegen“ an." : ""}</p></div>` : `
    <section class="mt-4 card"><div class="table-scroll">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Alarmregeln</caption>
        <thead><tr><th scope="col">Regel</th><th scope="col">Kanal</th><th scope="col">Ab Schwere</th><th scope="col">Gilt für</th><th scope="col">Ruhezeit</th><th scope="col">Status</th>${mayEdit ? '<th scope="col" class="row-menu-cell"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>${data.items.map((r) => `<tr data-row-menu="" data-customer-id="${r.customer_id || ""}">
          <th scope="row" data-label="Regel"><div>${mayEdit ? `<button type="button" class="row-link" data-edit="${r.id}">${escapeHtml(r.name)}</button>` : escapeHtml(r.name)}<div class="text-xs fw-normal muted">${[r.channel === "settings" ? "" : escapeHtml(NOTIFY_RECIPIENT_CHANNELS.includes(r.channel) ? r.recipients : r.target_host)].filter(Boolean).join("")}${r.repeat_minutes ? `${r.channel === "settings" ? "" : " · "}Erinnerung alle ${r.channel === "sms" ? Math.max(r.repeat_minutes, 360) : r.repeat_minutes} min` : ""}${r.responsible_by && r.responsible_by !== r.created_by ? ` · verantwortlich: ${escapeHtml(r.responsible_by)}` : ""}</div>${(r.stages || []).length ? `<div class="text-xs fw-normal">${escapeHtml(oncallStageSummary(r.stages))}</div>` : ""}</div></th>
          <td data-label="Kanal">${escapeHtml(NOTIFY_CHANNELS[r.channel] || r.channel)}${r.channel === "settings" ? `<div class="text-xs">${escapeHtml(r.settings_channel_name || "")}</div>` : ""}${r.channel === "sms" ? `<div class="text-xs">${data.smsConfigured ? rmmStatusBadge("ok", "eingerichtet") : rmmStatusBadge("warn", "nicht eingerichtet")}</div>` : ""}</td>
          <td data-label="Ab Schwere">${escapeHtml(NOTIFY_SEVERITY[r.min_severity] || r.min_severity)}</td>
          <td data-label="Gilt für">${r.customer_name ? escapeHtml(r.customer_name) : "alle Kunden"}</td>
          <td data-label="Ruhezeit">${escapeHtml(quiet(r))}</td>
          <td data-label="Status">${r.enabled ? rmmStatusBadge("ok", "aktiv") : rmmStatusBadge("info", "aus")}${r.orphan ? `<div class="text-xs">${rmmStatusBadge("warn", r.orphan === "ambiguous" ? "Verantwortlicher nicht eindeutig, läuft nicht" : "verwaist, läuft nicht")}<div class="muted">${escapeHtml(r.responsible_by || "")}: Konto nicht mehr vorhanden — übernehmen oder löschen.</div></div>` : ""}${r.sms_cap_reached ? `<div class="text-xs">${rmmStatusBadge("warn", "Tagesdeckel erreicht")} <span class="muted">${r.sms_today} von ${data.smsDailyCap} heute</span></div>` : ""}</td>
          ${mayEdit ? `<td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${r.name}`) : ""}<div data-row-actions hidden>
            <button type="button" class="btn btn-ghost btn-sm" data-edit="${r.id}">Bearbeiten</button>
            <button type="button" class="btn btn-ghost btn-sm" data-test="${r.id}">Test senden</button>
            ${data.can_adopt && r.orphan ? `<button type="button" class="btn btn-ghost btn-sm" data-adopt="${r.id}">Übernehmen</button>` : ""}
            <button type="button" class="btn btn-danger btn-sm" data-del="${r.id}">Löschen</button></div></td>` : ""}
        </tr>`).join("")}</tbody>
      </table></div>
    </section>`}
    ${oncallSectionHtml(oncallPlans, mayEdit && oncallData.can_edit === true)}
    <section class="mt-4 card">
      <h2 class="mt-0">Versandprotokoll</h2>
      ${log.items.length ? `<div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Zuletzt versandte Benachrichtigungen</caption>
        <thead><tr><th scope="col">Zeit</th><th scope="col">Regel</th><th scope="col">Art</th><th scope="col">Alarm</th><th scope="col">Ergebnis</th></tr></thead>
        <tbody>${log.items.map((l) => `<tr>
          <td data-label="Zeit">${escapeHtml(window.stackFormat.dateTimeSeconds(l.created_at))}</td>
          <th scope="row" data-label="Regel">${escapeHtml(l.rule_name)}</th>
          <td data-label="Art">${escapeHtml(NOTIFY_KIND[l.kind] || l.kind)}</td>
          <td data-label="Alarm">${l.alert_title ? `${escapeHtml(l.device_name || "")}: ${escapeHtml(l.alert_title)}` : '<span class="muted">–</span>'}</td>
          <td data-label="Ergebnis">${l.ok ? rmmStatusBadge("ok", "gesendet") : l.skipped ? rmmStatusBadge("warn", "übersprungen") : rmmStatusBadge("danger", "fehlgeschlagen")} <span class="text-xs muted">${escapeHtml(l.detail)}</span></td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 muted">Noch nichts versandt.</p>`}
    </section>`;

  // querySelectorAll: mehrere Knöpfe mit demselben Attribut dürfen auf die Seite; der Leerzustand hat keinen eigenen mehr (Knopf-Inventar W3).
  view.querySelectorAll("[data-new]").forEach((b) => b.addEventListener("click", () => editNotifyRule(null, customers, data.channels || [], oncallPlans)));
  view.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => editNotifyRule(data.items.find((r) => r.id === Number(b.dataset.edit)), customers, data.channels || [], oncallPlans)));
  wireOncallSection(view, oncallPlans, renderRmmNotifications);
  view.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
    const r = data.items.find((x) => x.id === Number(b.dataset.del));
    if (!await stackDialog.confirm(`Regel „${r.name}" löschen?`)) return;
    try { await api(`/api/rmm/notification-rules/${r.id}`, { method: "DELETE" }); } catch (err) { stackDialog.error(err.message); }
    renderRmmNotifications();
  }));
  view.querySelectorAll("[data-adopt]").forEach((b) => b.addEventListener("click", async () => {
    const r = data.items.find((x) => x.id === Number(b.dataset.adopt));
    if (!await stackDialog.confirm(`Regel „${r.name}“ übernehmen? Du wirst ihr Verantwortlicher; sie läuft dann wieder und gilt für den Kundenkreis deines Kontos.`, { title: "Regel übernehmen", confirmLabel: "Übernehmen" })) return;
    try { await api(`/api/rmm/notification-rules/${r.id}/adopt`, { method: "POST", body: "{}" }); } catch (err) { stackDialog.error(err.message); }
    renderRmmNotifications();
  }));
  view.querySelectorAll("[data-test]").forEach((b) => b.addEventListener("click", async () => {
    const rule = data.items.find((x) => x.id === Number(b.dataset.test));
    const target = rule ? (NOTIFY_RECIPIENT_CHANNELS.includes(rule.channel) ? rule.recipients : rule.channel === "settings" ? rule.settings_channel_name : rule.target_host) : "";
    if (!await stackDialog.confirm(`Testnachricht der Regel „${rule ? rule.name : ""}" jetzt senden?${target ? `

Empfänger: ${target}` : ""}`, { title: "Test senden", confirmLabel: "Senden" })) return;
    b.disabled = true;
    b.textContent = "Sendet …";
    try {
      const r = await api(`/api/rmm/notification-rules/${b.dataset.test}/test`, { method: "POST" });
      stackDialog.notice(`Testnachricht gesendet (${r.detail}).`);
    } catch (err) {
      stackDialog.error(err.message);
    }
    renderRmmNotifications();
  }));
}

async function editNotifyRule(rule, customers, channels = [], oncallPlans = []) {
  const r = rule || { enabled: true, channel: "settings", min_severity: "error", quiet_except_critical: true, notify_resolved: true, repeat_minutes: 0 };
  const hours = (sel) => `<option value="">–</option>${Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${sel === h ? "selected" : ""}>${h} Uhr</option>`).join("")}`;
  const saved = await rmmDialog(`
    <h2>${rule ? "Regel bearbeiten" : "Regel anlegen"}</h2>
    <form id="nr-form" class="stack">
      <div class="field"><label for="nr-name">Name</label><input id="nr-name" required maxlength="120" value="${escapeHtml(r.name || "")}" placeholder="z. B. Bereitschaft kritisch"></div>
      <div class="field-row">
        <div class="field"><label for="nr-channel">Zustellung über</label><select id="nr-channel">${Object.entries(NOTIFY_CHANNELS).filter(([k]) => NOTIFY_NEW_CHANNELS.includes(k) || k === r.channel).map(([k, l]) => `<option value="${k}" ${r.channel === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="field"><label for="nr-sev">Ab Schwere</label><select id="nr-sev">${Object.entries(NOTIFY_SEVERITY).map(([k, l]) => `<option value="${k}" ${r.min_severity === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      </div>
      <div class="field" data-for="settings"><label for="nr-settings-channel">Kanal</label><select id="nr-settings-channel">
        <option value="">– wählen –</option>${channels.map((c) => `<option value="${escapeHtml(c.id)}" ${r.settings_channel_id === c.id ? "selected" : ""}>${escapeHtml(c.name)} (${escapeHtml(c.kindLabel || c.kind)}${c.active ? "" : ", abgeschaltet"})</option>`).join("")}</select>
        ${channels.length ? "" : `<p class="hint m-0">Noch kein Kanal angelegt oder die Einstellungen antworten nicht. Kanäle entstehen unter Einstellungen › Kanäle.</p>`}</div>
      <div class="field" data-for="email"><label for="nr-recipients" data-recipients-label>Empfänger</label><input id="nr-recipients" maxlength="1000" value="${escapeHtml(r.recipients || "")}" placeholder="bereitschaft@firma.de, rmm-admin"></div>
      <div class="field" data-for="url"><label for="nr-url">Adresse${rule && r.channel !== "email" && r.target_host ? ` (gespeichert: ${escapeHtml(r.target_host)} — leer lassen zum Behalten)` : ""}</label>
        <div class="input-with-actions"><input id="nr-url" type="password" class="mono" autocomplete="off" maxlength="1000" placeholder="https://…">
          <button type="button" class="btn-icon pw-reveal-btn" data-target="nr-url" title="Anzeigen" aria-label="Adresse anzeigen" aria-pressed="false">${EYE_ICON}</button>
          <button type="button" class="btn-icon pw-copy-btn" data-target="nr-url" title="Kopieren" aria-label="Adresse kopieren">${COPY_ICON}</button></div></div>
      <div class="field" data-for="token"><label for="nr-token">Token (optional)${r.has_token ? " — gespeichert, leer lassen zum Behalten" : ""}</label>
        <div class="input-with-actions"><input id="nr-token" type="password" class="mono" autocomplete="off" maxlength="500">
          <button type="button" class="btn-icon pw-reveal-btn" data-target="nr-token" title="Anzeigen" aria-label="Token anzeigen" aria-pressed="false">${EYE_ICON}</button>
          <button type="button" class="btn-icon pw-copy-btn" data-target="nr-token" title="Kopieren" aria-label="Token kopieren">${COPY_ICON}</button></div></div>
      <p class="m-0 hint" data-hint></p>
      <div class="field"><label for="nr-customer">Gilt für</label><select id="nr-customer"><option value="">alle Kunden</option>
        ${customers.map((c) => `<option value="${c.id}" ${r.customer_id === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}</select></div>
      <div class="field-row">
        <div class="field"><label for="nr-qs">Ruhezeit von</label><select id="nr-qs">${hours(r.quiet_start)}</select></div>
        <div class="field"><label for="nr-qe">bis</label><select id="nr-qe">${hours(r.quiet_end)}</select></div>
      </div>
      <label class="check"><input type="checkbox" id="nr-qc" ${r.quiet_except_critical ? "checked" : ""}> Kritische Alarme auch in der Ruhezeit senden</label>
      <div class="field"><label for="nr-repeat">Erinnerung, solange unbestätigt</label><select id="nr-repeat">
        ${[[0, "keine"], [15, "alle 15 Minuten"], [30, "alle 30 Minuten"], [60, "jede Stunde"], [240, "alle 4 Stunden"], [1440, "täglich"]].map(([v, l]) => `<option value="${v}" ${Number(r.repeat_minutes) === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <label class="check"><input type="checkbox" id="nr-resolved" ${r.notify_resolved ? "checked" : ""}> Melden, wenn der Alarm behoben ist</label>
      <label class="check"><input type="checkbox" id="nr-enabled" ${r.enabled ? "checked" : ""}> Regel aktiv</label>
      ${oncallStagesHtml(r.stages || [], oncallPlans)}
      <p class="form-error field-error" role="alert" hidden></p>
      <div class="cluster"><button type="submit" class="btn btn-primary">Speichern</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "nr-form", async (form) => {
    const v = (id) => form.querySelector(id).value;
    const body = {
      name: v("#nr-name"), channel: v("#nr-channel"), minSeverity: v("#nr-sev"), recipients: v("#nr-recipients"),
      settingsChannelId: v("#nr-settings-channel"), url: v("#nr-url"), token: v("#nr-token"), customerId: v("#nr-customer") || null,
      quietStart: v("#nr-qs"), quietEnd: v("#nr-qe"), quietExceptCritical: form.querySelector("#nr-qc").checked,
      repeatMinutes: Number(v("#nr-repeat")), notifyResolved: form.querySelector("#nr-resolved").checked,
      enabled: form.querySelector("#nr-enabled").checked,
      stages: readOncallStages(form),
    };
    try {
      await api(rule ? `/api/rmm/notification-rules/${rule.id}` : "/api/rmm/notification-rules", { method: rule ? "PUT" : "POST", body: JSON.stringify(body) });
      return true;
    } catch (err) {
      const el = form.querySelector(".form-error");
      stackDialog.fieldError(errorScope(el), err.message);
      return undefined;
    }
  }, (form) => {
    wirePasswordInputs(form);
    const sync = () => {
      const ch = form.querySelector("#nr-channel").value;
      form.querySelector("[data-hint]").textContent = notifyChannelHint(ch);
      form.querySelector("[data-recipients-label]").textContent = ch === "sms" ? "Rufnummern" : "Empfänger";
      form.querySelector("#nr-recipients").placeholder = ch === "sms" ? "+491701234567" : "bereitschaft@firma.de, rmm-admin";
      // style.display statt hidden: .field setzt display selbst und gewinnt sonst gegen [hidden].
      const show = (sel, on) => { form.querySelector(sel).style.display = on ? "" : "none"; };
      show('[data-for="email"]', NOTIFY_RECIPIENT_CHANNELS.includes(ch));
      show('[data-for="settings"]', ch === "settings");
      show('[data-for="url"]', !NOTIFY_RECIPIENT_CHANNELS.includes(ch) && ch !== "settings");
      show('[data-for="token"]', ch === "ntfy" || ch === "webhook");
    };
    form.querySelector("#nr-channel").addEventListener("change", sync);
    sync();
    wireOncallStages(form, oncallPlans);
  });
  if (saved) renderRmmNotifications();
}
