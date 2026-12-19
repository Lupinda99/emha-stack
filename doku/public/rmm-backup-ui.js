// rmm-backup-ui.js — Backup-Überwachung als Integration (Welle 2, 2026-09-30).
//   mountBackups(el, customerId)   Kunde › RMM › Datensicherung (?abschnitt=datensicherung):
//                                  Ampel je Job mit Wort, letzte 14 Läufe als Leiste, Geräte mit
//                                  gefundenen Sicherungsprogrammen, „Jetzt abfragen"
//   mountDeviceBackup(el, device)  Geräteansicht › Überblick: Abschnitt Datensicherung (nur, wenn
//                                  am Gerät ein Sicherungsprogramm gefunden wurde)
//   openBackupJob(id, onChange)    Detail eines Jobs: Stand, Verlauf 30 Tage, Alarme, Schwelle
// Server: backup-routes.js; Regeln: backups.js.
//
// Geladen nach app.js (api, escapeHtml, can, loadingHtml, openDialog) und rmm-tools-ui.js
// (rmmStatusBadge, rmmErrorHtml, rmmDialog). Status nie nur per Farbe: rmmStatusBadge setzt
// ✓ / ! / ✕ / – vor das Wort, die Laufleiste trägt je Zelle ein Zeichen und ein Wort.

const BK_STATUS_KIND = { ok: "ok", warning: "warn", failed: "danger", overdue: "danger", unknown: "info", off: "info" };
const BK_STRIP_CLASS = { success: "st-ok", warning: "st-warn", failed: "st-crit", running: "is-running" };
const BK_PRODUCT_SHORT = { veeam_br: "Veeam B&R", veeam_agent: "Veeam Agent", wsb: "Windows-Server-Sicherung" };

function bkTime(v, { year = false } = {}) {
  return v ? new Date(v).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", ...(year ? { year: "numeric" } : {}), hour: "2-digit", minute: "2-digit" }) : "–";
}
function bkSize(bytes) {
  if (bytes === null || bytes === undefined) return "–";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = Number(bytes), i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toLocaleString("de-DE", { maximumFractionDigits: i >= 3 ? 1 : 0 })} ${units[i]}`;
}
function bkDuration(sec) {
  if (sec === null || sec === undefined) return "–";
  const m = Math.round(Number(sec) / 60);
  if (m < 60) return `${Math.max(1, m)} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
function bkPlural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

// Leiste der letzten Läufe, ältester links. Jede Zelle: Zeichen (sichtbar) + Zeit und Wort
// (Tooltip und für Screenreader).
function bkStripHtml(strip) {
  if (!strip || !strip.length) return `<span class="text-xs muted">noch kein Lauf</span>`;
  return `<ol class="run-strip" aria-label="Letzte ${strip.length} Läufe, ältester zuerst">${strip.map((r) =>
    `<li class="run-strip-cell ${BK_STRIP_CLASS[r.result] || ""}" title="${escapeHtml(`${bkTime(r.at)}: ${r.label}`)}"><span aria-hidden="true">${escapeHtml(r.sign)}</span><span class="sr-only">${escapeHtml(`${bkTime(r.at)} ${r.label}`)}</span></li>`).join("")}</ol>`;
}

function bkStatusHtml(j) {
  return rmmStatusBadge(BK_STATUS_KIND[j.status] || "info", j.statusLabel);
}

function bkNextRunText(j) {
  if (j.nextRunAt) return bkTime(j.nextRunAt);
  if (j.nextRunNote) return j.nextRunNote;
  return j.scheduleEnabled === false ? "Zeitplan aus" : "–";
}

function bkJobsTableHtml(jobs, customerId, { device = false } = {}) {
  return `<div class="table-wrap"><table class="data-table is-cards">
    <caption class="sr-only">Sicherungsjobs</caption>
    <thead><tr><th scope="col">Stand</th><th scope="col">Job</th>${device ? "" : '<th scope="col">Gerät</th>'}<th scope="col">Letzte Läufe</th><th scope="col">Letzte erfolgreiche Sicherung</th><th scope="col">Nächster Lauf</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${jobs.map((j) => `<tr>
      <td data-label="Stand">${cardCellHtml(`${bkStatusHtml(j)}${j.running ? `<div class="text-xs">${rmmStatusBadge("info", "läuft gerade")}</div>` : ""}${j.alertOpen ? `<div class="text-xs muted">Alarm offen</div>` : ""}`)}</td>
      <th scope="row" data-label="Job">${cardCellHtml(`${escapeHtml(j.name)}<div class="text-xs fw-normal muted">${escapeHtml([BK_PRODUCT_SHORT[j.product] || j.productLabel, j.typeLabel, j.target ? `Ziel ${j.target}` : ""].filter(Boolean).join(" · "))}</div>
        <div class="text-xs fw-normal">${escapeHtml(j.reason)}</div>`)}</th>
      ${device ? "" : `<td data-label="Gerät">${j.deviceId ? `<a href="#/kunden/${customerId}/geraete/${j.deviceId}">${escapeHtml(j.deviceName)}</a>` : escapeHtml(j.deviceName)}</td>`}
      <td data-label="Letzte Läufe">${bkStripHtml(j.strip)}</td>
      <td data-label="Letzte erfolgreiche Sicherung" class="nowrap">${cardCellHtml(`${j.lastSuccessAt ? bkTime(j.lastSuccessAt) : `<span class="muted">keine im Verlauf</span>`}${j.warningAfterSuccess ? `<div class="text-xs"><span class="st-text st-warn"><span aria-hidden="true">!</span> danach nur Warnung ${bkTime(j.lastWarningAt)}</span></div>` : ""}<div class="text-xs muted">Schwelle ${escapeHtml(String(j.maxAgeHours))} h${j.ownMaxAge ? " (eigene)" : ""}</div>`)}</td>
      <td data-label="Nächster Lauf" class="text-sm">${escapeHtml(bkNextRunText(j))}</td>
      <td data-label="Aktionen"><button type="button" class="btn btn-ghost btn-sm" data-bk-job="${j.id}">Details …</button></td>
    </tr>`).join("")}</tbody></table></div>`;
}

function bkProductCellHtml(p) {
  const kind = p.state === "ok" ? "ok" : p.state === "error" ? "danger" : p.state === "not_configured" ? "warn" : "info";
  return `${rmmStatusBadge(kind, p.stateLabel)}${p.detail ? `<div class="text-xs muted">${escapeHtml(p.detail)}</div>` : ""}`;
}

function bkAgentsTableHtml(agents, customerId) {
  const keys = ["veeam_br", "veeam_agent", "wsb"];
  return `<div class="table-wrap"><table class="data-table is-compact is-cards">
    <caption class="sr-only">Sicherungsprogramme je Gerät</caption>
    <thead><tr><th scope="col">Gerät</th>${keys.map((k) => `<th scope="col">${escapeHtml(BK_PRODUCT_SHORT[k])}</th>`).join("")}<th scope="col">Abfrage</th></tr></thead>
    <tbody>${agents.map((a) => {
      const byKey = Object.fromEntries(a.products.map((p) => [p.key, p]));
      return `<tr>
        <th scope="row" data-label="Gerät">${a.deviceId ? `<a class="row-link" href="#/kunden/${customerId}/geraete/${a.deviceId}">${escapeHtml(a.deviceName)}</a>` : escapeHtml(a.deviceName)}</th>
        ${keys.map((k) => `<td data-label="${escapeHtml(BK_PRODUCT_SHORT[k])}">${a.lastResultAt ? cardCellHtml(bkProductCellHtml(byKey[k])) : '<span class="muted">–</span>'}</td>`).join("")}
        <td data-label="Abfrage" class="text-sm">${cardCellHtml(`${escapeHtml(a.monitoring)}${a.lastResultAt ? `<div class="text-xs muted">Stand ${bkTime(a.lastResultAt)}</div>` : `<div class="text-xs muted">noch kein Ergebnis</div>`}
          ${a.lastError ? `<div class="text-xs"><span class="st-text st-warn"><span aria-hidden="true">!</span> ${escapeHtml(a.lastError)}</span></div>` : ""}`)}</td>
      </tr>`;
    }).join("")}</tbody></table></div>`;
}

function bkFactsHtml(p) {
  return `<dl class="facts mt-3">
    <div><dt>Überwachung</dt><dd><strong>${escapeHtml(p.modeLabel)}</strong>${p.source ? ` <span class="text-xs muted">(${escapeHtml(p.source)})</span>` : ""}</dd></div>
    ${p.mode === "off" ? "" : `
    <div><dt>Abfrage</dt><dd>alle ${p.intervalMinutes % 60 === 0 ? `${p.intervalMinutes / 60} h` : `${p.intervalMinutes} min`}</dd></div>
    <div><dt>Überfällig nach</dt><dd>${escapeHtml(String(p.maxAgeHours))} h ohne abgeschlossene Sicherung, eine Sicherung mit Warnung zählt als abgeschlossen (je Job änderbar)</dd></div>
    <div><dt>Alarm</dt><dd>Fehler sofort, Warnung nach ${escapeHtml(String(p.warnAfter))}× in Folge${p.ticket ? ", mit Ticket" : ", ohne Ticket"}</dd></div>`}
  </dl>`;
}

function bkKpiHtml({ label, value, sub, tone, filter }) {
  return `<button type="button" class="kpi${tone ? ` ${tone}` : ""}" data-bk-filter="${filter}">
    <span class="kpi-value">${escapeHtml(String(value ?? ""))}</span>
    <span class="kpi-label">${escapeHtml(label)}</span>
    ${sub ? `<span class="kpi-meta">${escapeHtml(sub)}</span>` : ""}
  </button>`;
}

const BK_FILTERS = [["alle", "Alle"], ["probleme", "Mit Problemen"], ["ok", "Erfolgreich"], ["unbekannt", "Unbekannt/aus"]];
function bkFilterJobs(jobs, filter) {
  if (filter === "probleme") return jobs.filter((j) => ["failed", "overdue", "warning"].includes(j.status));
  if (filter === "ok") return jobs.filter((j) => j.status === "ok");
  if (filter === "unbekannt") return jobs.filter((j) => j.status === "unknown" || j.status === "off");
  return jobs;
}

// Die ältere Check-Vorlage läuft zusätzlich: ihre Alarme sind auf diesen Geräten unterdrückt.
function bkLegacyHtml(data, customerId) {
  const l = data.legacy;
  if (!l || !l.checks || !l.suppressedDevices) return "";
  return `<div class="callout callout-warn mt-3" role="note"><p class="m-0"><span aria-hidden="true">!</span> <strong>Doppelt überwacht:</strong>
    Die ältere Check-Vorlage „Backup-Überwachung Server“ (${bkPlural(l.checks, "Check", "Checks")}) gilt auch hier. Auf ${bkPlural(l.suppressedDevices, "Gerät", "Geräten")}, die die Datensicherung überwacht, sind ihre Alarme unterdrückt — der Check zeigt dort „unterdrückt“.
    ${can("rmm.checks.edit") ? `<a href="#/rmm/checks">Checks der Vorlage entfernen</a>` : "Entfernen kann, wer Checks bearbeiten darf."}</p></div>`;
}

function bkEmptyHtml(data) {
  if (!data.agents.length) return `<div class="empty-state"><p>Dieser Kunde hat noch keinen aktiven Agenten.</p></div>`;
  if (data.policy.mode === "off") return `<div class="empty-state"><p>Die Backup-Überwachung ist in der Richtlinie ausgeschaltet.</p></div>`;
  if (!data.agents.some((a) => a.lastResultAt)) return `<div class="empty-state"><p>Noch keine Abfrage ausgewertet. Server werden im eingestellten Abstand gefragt, andere Geräte einmal am Tag — oder jetzt mit „Jetzt abfragen“.</p></div>`;
  return `<div class="empty-state"><p>Auf keinem Gerät wurde ein Sicherungsjob gefunden (Veeam Backup & Replication, Veeam Agent, Windows-Server-Sicherung). Welche Programme gefunden wurden, steht unten je Gerät.</p></div>`;
}

async function bkPoll(body, button) {
  if (button) button.disabled = true;
  try {
    const r = await api("/api/rmm/backups/poll", { method: "POST", body: JSON.stringify(body) });
    const refused = r.refused.length ? `\n\nAbgelehnt: ${r.refused.slice(0, 5).map((x) => `${x.hostname} (${x.reason})`).join(", ")}` : "";
    const extra = [r.running ? `${r.running} schon unterwegs` : "", r.offline ? `${r.offline} offline` : "", r.off ? `${r.off} mit Überwachung aus` : ""].filter(Boolean).join(", ");
    stackDialog.notice(`Abfrage an ${bkPlural(r.queued, "Gerät", "Geräten")} angestoßen${extra ? ` (${extra})` : ""}. Das Ergebnis steht in ein bis zwei Minuten hier.${refused}`);
  } catch (err) {
    stackDialog.error(err.message || "Abfrage konnte nicht angestoßen werden.");
  }
  if (button) button.disabled = false;
}

// Einstieg: el ist der Abschnitt in Kunde › RMM für diesen Kunden.
async function mountBackups(el, customerId, { filter = "alle" } = {}) {
  if (!el) return;
  el.innerHTML = loadingHtml("Lädt Datensicherung …");
  let data;
  try {
    data = await api(`/api/rmm/backups?customerId=${encodeURIComponent(customerId)}`);
  } catch (err) {
    el.innerHTML = `<header class="dash-card-head"><h2>Datensicherung</h2></header>${rmmErrorHtml(err.message || "Konnte nicht geladen werden.")}`;
    el.querySelector("[data-tool-retry]")?.addEventListener("click", () => mountBackups(el, customerId, { filter }));
    return;
  }
  const c = data.counts;
  const shown = bkFilterJobs(data.jobs, filter);
  const withProducts = data.agents.filter((a) => a.lastResultAt || a.lastError);
  el.innerHTML = `
    <header class="dash-card-head"><h2>Datensicherung</h2>
      <div class="cluster gap-2">
        ${can("rmm.command.inventory") && !data.demo && data.policy.mode !== "off" ? `<button type="button" class="btn btn-ghost btn-sm" data-bk-poll>Jetzt abfragen</button>` : ""}
        ${can("rmm.policies.edit") ? `<a class="btn btn-ghost btn-sm" href="#/kunden/${customerId}/rmm?abschnitt=richtlinie">Richtlinie ändern</a>` : ""}
      </div></header>
    <p class="mt-0 text-sm measure muted">Sicherungsjobs aus Veeam Backup & Replication, Veeam Agent und der Windows-Server-Sicherung — mit Ampel je Job, den letzten Läufen und Alarm, wenn eine Sicherung fehlschlägt oder zu lange keine erfolgreiche kam.</p>
    ${data.jobs.length ? `<div class="kpi-grid">
      ${bkKpiHtml({ label: "Mit Problemen", value: c.problems, sub: c.problems ? [c.failed ? `${c.failed} Fehler` : "", c.overdue ? `${c.overdue} überfällig` : "", c.warning ? `${c.warning} Warnung` : ""].filter(Boolean).join(" · ") : "alles in Ordnung", tone: c.failed + c.overdue ? "st-crit" : c.warning ? "st-warn" : "", filter: "probleme" })}
      ${bkKpiHtml({ label: "Erfolgreich", value: c.ok, sub: `von ${bkPlural(c.jobs, "Job", "Jobs")}`, filter: "ok" })}
      ${bkKpiHtml({ label: "Unbekannt oder aus", value: c.unknown + c.off, sub: "kein aktueller Stand", filter: "unbekannt" })}
    </div>` : ""}
    ${bkFactsHtml(data.policy)}
    ${bkLegacyHtml(data, customerId)}
    ${data.jobs.length ? `
      <div class="segmented mt-3 mb-3" role="group" aria-label="Filter">${BK_FILTERS.map(([k, label]) =>
        `<button type="button" class="seg-btn${k === filter ? " is-active" : ""}" aria-pressed="${k === filter}" data-bk-filter="${k}">${label} <span class="chip-count">${bkFilterJobs(data.jobs, k).length}</span></button>`).join("")}</div>
      ${shown.length ? bkJobsTableHtml(shown, customerId) : `<div class="empty-state"><p>Kein Job in dieser Auswahl.</p></div>`}` : bkEmptyHtml(data)}
    ${withProducts.length ? `<details class="fold mt-4"${data.jobs.length ? "" : " open"}><summary>Sicherungsprogramme je Gerät (${withProducts.length})</summary>
      <div class="fold-body">${bkAgentsTableHtml(withProducts, customerId)}</div></details>` : ""}`;

  el.querySelectorAll("[data-bk-filter]").forEach((b) => b.addEventListener("click", () => mountBackups(el, customerId, { filter: b.dataset.bkFilter })));
  el.querySelector("[data-bk-poll]")?.addEventListener("click", (e) => bkPoll({ customerId: Number(customerId) }, e.currentTarget));
  el.querySelectorAll("[data-bk-job]").forEach((b) => b.addEventListener("click", () => openBackupJob(Number(b.dataset.bkJob), () => mountBackups(el, customerId, { filter }))));
}

// Geräteansicht: nur sichtbar, wenn am Gerät etwas gefunden wurde (Job oder Sicherungsprogramm).
async function mountDeviceBackup(el, device) {
  if (!el) return;
  let data;
  try { data = await api(`/api/rmm/backups?deviceId=${encodeURIComponent(device.id)}`); } catch { el.hidden = true; return; }
  const found = data.agents.filter((a) => a.products.some((p) => p.state === "ok" || p.state === "not_configured" || p.state === "error"));
  if (!data.jobs.length && !found.length) { el.hidden = true; return; }
  const cid = data.customer.id;
  const worst = data.jobs[0];
  el.hidden = false;
  el.innerHTML = `
    <header class="dash-card-head"><h2>Datensicherung</h2>
      <div class="cluster gap-2">
        ${worst ? bkStatusHtml(worst) : ""}
        ${can("rmm.command.inventory") && !data.demo && data.policy.mode !== "off" ? `<button type="button" class="btn btn-ghost btn-sm" data-bk-poll>Jetzt abfragen</button>` : ""}
        <a class="btn btn-ghost btn-sm" href="#/kunden/${cid}/rmm?abschnitt=datensicherung">Alle Sicherungen des Kunden</a>
      </div></header>
    ${data.jobs.length ? bkJobsTableHtml(data.jobs, cid, { device: true }) : ""}
    ${found.length ? `<p class="mt-3 mb-0 text-sm">${found[0].products.map((p) => `${escapeHtml(BK_PRODUCT_SHORT[p.key])}: ${escapeHtml(p.stateLabel)}`).join(" · ")}${found[0].lastResultAt ? ` <span class="text-xs muted">(Stand ${bkTime(found[0].lastResultAt)})</span>` : ""}</p>` : ""}
    ${found.length && found[0].lastError ? `<p class="m-0 text-sm"><span class="st-text st-warn"><span aria-hidden="true">!</span> ${escapeHtml(found[0].lastError)}</span></p>` : ""}`;
  el.querySelector("[data-bk-poll]")?.addEventListener("click", (e) => bkPoll({ deviceId: Number(device.id) }, e.currentTarget));
  el.querySelectorAll("[data-bk-job]").forEach((b) => b.addEventListener("click", () => openBackupJob(Number(b.dataset.bkJob), () => mountDeviceBackup(el, device))));
}

// Detail eines Jobs mit Verlauf; mit rmm.checks.edit auch Schwelle und „überwachen".
async function openBackupJob(jobId, onChange) {
  let d;
  try { d = await api(`/api/rmm/backups/jobs/${encodeURIComponent(jobId)}`); } catch (err) { stackDialog.error(err.message || "Job konnte nicht geladen werden."); return; }
  const j = d.job;
  const mayEdit = can("rmm.checks.edit");
  const runsHtml = d.runs.length ? `<div class="table-wrap"><table class="data-table is-compact is-cards">
      <caption class="sr-only">Läufe der letzten 30 Tage</caption>
      <thead><tr><th scope="col">Start</th><th scope="col">Ergebnis</th><th scope="col">Dauer</th><th scope="col">Größe</th><th scope="col">Meldung</th></tr></thead>
      <tbody>${d.runs.map((r) => `<tr>
        <td data-label="Start" class="nowrap">${bkTime(r.startedAt, { year: true })}</td>
        <td data-label="Ergebnis">${rmmStatusBadge(r.result === "success" ? "ok" : r.result === "warning" ? "warn" : r.result === "failed" ? "danger" : "info", r.resultLabel)}</td>
        <td data-label="Dauer">${bkDuration(r.durationSeconds)}</td>
        <td data-label="Größe">${bkSize(r.sizeBytes)}</td>
        <td data-label="Meldung" class="text-sm">${escapeHtml(r.message || "–")}</td>
      </tr>`).join("")}</tbody></table></div>` : `<div class="empty-state"><p>In den letzten 30 Tagen kein Lauf gemeldet.</p></div>`;
  const alertsHtml = d.alerts.length ? `<ul class="rel-list">${d.alerts.map((a) => `<li class="rel-item">${rmmStatusBadge(a.status === "resolved" ? "ok" : a.severity === "warning" ? "warn" : "danger", a.status === "resolved" ? "geschlossen" : "offen")}
      ${escapeHtml(a.title)} <span class="text-xs muted">${bkTime(a.opened_at)}${a.resolved_at ? ` bis ${bkTime(a.resolved_at)}` : ""}</span>
      ${a.ticket_url ? ` <a href="${escapeHtml(a.ticket_url)}">${escapeHtml(a.ticket_label || "Ticket")}</a>` : a.ticket_label ? ` ${escapeHtml(a.ticket_label)}` : ""}</li>`).join("")}</ul>` : `<p class="m-0 muted">Noch kein Alarm zu diesem Job.</p>`;
  await rmmDialog(`
    <h2>${escapeHtml(j.name)}</h2>
    <form id="bk-job-form" class="stack">
      <p class="m-0">${bkStatusHtml(j)} ${escapeHtml(j.reason)}</p>
      <dl class="facts">
        <div><dt>Gerät</dt><dd>${escapeHtml(j.deviceName)}</dd></div>
        <div><dt>Programm</dt><dd>${escapeHtml(j.productLabel)}${j.typeLabel ? ` · ${escapeHtml(j.typeLabel)}` : ""}</dd></div>
        <div><dt>Ziel</dt><dd>${escapeHtml(j.target || "–")}</dd></div>
        <div><dt>Letzter Lauf</dt><dd>${bkTime(j.lastRunAt, { year: true })} · ${escapeHtml(j.lastResultLabel)} · ${bkDuration(j.durationSeconds)} · ${bkSize(j.sizeBytes)}</dd></div>
        <div><dt>Letzte erfolgreiche Sicherung</dt><dd>${j.lastSuccessAt ? `${bkTime(j.lastSuccessAt, { year: true })} <span class="text-xs muted">(Start des Laufs)</span>` : "keine im Verlauf"}</dd></div>
        ${j.lastWarningAt ? `<div><dt>Letzte Warnung</dt><dd>${bkTime(j.lastWarningAt, { year: true })} <span class="text-xs muted">(Start des Laufs)</span></dd></div>` : ""}
        <div><dt>Nächster Lauf</dt><dd>${escapeHtml(bkNextRunText(j))}</dd></div>
        ${j.lastMessage ? `<div><dt>Meldung</dt><dd>${escapeHtml(j.lastMessage)}</dd></div>` : ""}
      </dl>
      ${mayEdit ? `<fieldset class="stack">
        <legend>Überwachung dieses Jobs</legend>
        <div class="field"><label for="bk-maxage">Überfällig nach … Stunden ohne erfolgreiche Sicherung</label>
          <input id="bk-maxage" type="number" min="1" max="720" step="1" inputmode="numeric" value="${j.ownMaxAge ? escapeHtml(String(j.ownMaxAge)) : ""}" placeholder="Richtlinie: ${escapeHtml(String(j.policyMaxAgeHours))}">
          <p class="hint m-0">Leer lassen = Wert der Richtlinie (${escapeHtml(String(j.policyMaxAgeHours))} h). Für wöchentliche Kopien z. B. 170.</p></div>
        <label class="check"><input type="checkbox" id="bk-monitored" ${j.monitored ? "checked" : ""}> Diesen Job überwachen (aus = keine Ampel, kein Alarm)</label>
      </fieldset>` : ""}
      <h3 class="mb-0">Verlauf (30 Tage)</h3>
      ${runsHtml}
      <h3 class="mb-0">Alarme</h3>
      ${alertsHtml}
      <p class="form-error field-error" role="alert" hidden></p>
      <div class="cluster">
        ${mayEdit ? `<button type="submit" class="btn btn-primary">Speichern</button>` : ""}
        <button type="button" class="btn btn-ghost" data-cancel>${mayEdit ? "Abbrechen" : "Schließen"}</button>
      </div>
    </form>`, "bk-job-form", async (form) => {
    if (!mayEdit) return null;
    const err = form.querySelector(".form-error");
    const raw = form.querySelector("#bk-maxage").value.trim();
    if (raw && !(/^\d+$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 720)) {
      stackDialog.fieldError(errorScope(err), "Bitte ganze Stunden von 1 bis 720 eingeben — oder leer lassen.");
      return undefined;
    }
    try {
      await api(`/api/rmm/backups/jobs/${encodeURIComponent(jobId)}`, { method: "PATCH", body: JSON.stringify({
        maxAgeHours: raw ? Number(raw) : null, monitored: form.querySelector("#bk-monitored").checked,
      }) });
    } catch (e) {
      stackDialog.fieldError(errorScope(err), e.message || "Konnte nicht gespeichert werden.");
      return undefined;
    }
    if (onChange) onChange();
    return true;
  }, null, { wide: true });
}
