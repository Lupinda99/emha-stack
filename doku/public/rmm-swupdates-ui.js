// rmm-swupdates-ui.js — Software-Updates von Drittanbietern (WinGet) als Richtlinie (Welle 1,
// 2026-09-30). Abschnitt in Kunde › RMM für diesen Kunden (?abschnitt=software-updates): Übersicht je
// Paket, je Gerät mit Ring-Stand und Grund, Verlauf; „Jetzt suchen", „Jetzt freigeben",
// „Nie aktualisieren". Server: swupdate-routes.js; Regeln: swupdates.js.
//
// Geladen nach app.js (api, escapeHtml, can, loadingHtml) und rmm-tools-ui.js (rmmStatusBadge,
// rmmErrorHtml). Status nie nur per Farbe: rmmStatusBadge setzt ✓ / ! / ✕ / – vor das Wort.

const SWU_STATUS_KIND = { detected: "warn", failed: "danger", installing: "info", installed: "ok", reboot_required: "warn" };
const SWU_OUTCOME = {
  success: ["ok", "erfolgreich"], reboot: ["warn", "erfolgreich, Neustart nötig"], not_applicable: ["info", "nicht anwendbar"],
  failed: ["danger", "fehlgeschlagen"], cancelled: ["info", "abgebrochen"],
};
const SWU_VIEWS = [["pakete", "Nach Paket"], ["geraete", "Nach Gerät"], ["verlauf", "Verlauf"]];

function swuTime(v) {
  return v ? new Date(v).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "–";
}
function swuWindowText(p) {
  const end = (Number(p.hour) + Number(p.hours)) % 24;
  return `${p.day}, ${p.hour}–${end} Uhr`;
}
function swuPlural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function swuPackageCountsHtml(p) {
  const parts = [];
  if (p.open) parts.push(`${p.open} ausstehend`);
  if (p.failed) parts.push(`<span class="st-text st-crit"><span aria-hidden="true">✕</span> ${p.failed} fehlgeschlagen</span>`);
  if (p.installing) parts.push(`${p.installing} läuft`);
  if (p.updated) parts.push(`<span class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> ${p.updated} aktualisiert</span>`);
  return parts.join(" · ") || "–";
}

// Stand eines Pakets in einem Satz: Entscheidung (falls vorhanden), sonst was die Richtlinie sagt.
function swuPackageStateHtml(p) {
  if (!p.manageable) return rmmStatusBadge("info", "nicht verwaltbar");
  const a = p.approval;
  if (a && a.decision === "declined") return `${rmmStatusBadge("info", "nie aktualisieren")}<div class="text-xs muted">${escapeHtml(a.decidedBy || "")}, ${swuTime(a.decidedAt)}${a.scope === "global" ? " (alle Kunden)" : ""}</div>`;
  const d = p.decisions || {};
  const bits = [];
  if (d.approved) bits.push(`${d.approved} freigegeben`);
  if (d.pending) bits.push(`${d.pending} nur gemeldet`);
  if (d.excluded) bits.push(`${d.excluded} ausgeschlossen`);
  if (d.off) bits.push(`${d.off} Richtlinie aus`);
  const approved = a && a.decision === "approved"
    ? `<div class="text-xs muted">jetzt freigegeben von ${escapeHtml(a.decidedBy || "?")}, ${swuTime(a.decidedAt)}${a.effectiveAt && new Date(a.effectiveAt) > new Date() ? ` — wirkt ab ${swuTime(a.effectiveAt)} (Bedenkzeit)` : ""}${a.scope === "global" ? " (alle Kunden)" : ""}</div>`
    : "";
  const ready = p.ready ? `<div class="text-xs">${rmmStatusBadge("ok", `${p.ready} bereit fürs Fenster`)}</div>` : "";
  return `${escapeHtml(bits.join(", ") || "aktuell")}${ready}${approved}`;
}

function swuPackagesHtml(data, mayApprove) {
  if (!data.packages.length) return swuEmptyHtml(data);
  const offOnly = (p) => Object.keys(p.decisions || {}).length > 0 && Object.keys(p.decisions).every((k) => k === "off");
  return `<div class="table-wrap"><table class="data-table is-cards">
    <caption class="sr-only">Software-Updates je Paket</caption>
    <thead><tr><th scope="col">Paket</th><th scope="col">Verfügbar</th><th scope="col">Geräte</th><th scope="col">Stand</th>${mayApprove ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
    <tbody>${data.packages.map((p) => {
      const pending = p.open + p.failed;
      const own = p.approval && p.approval.scope === "customer";
      const actions = !mayApprove || !p.manageable ? "" : `
        ${pending && !offOnly(p) ? `<button type="button" class="btn btn-secondary btn-sm" data-swu-approve="${escapeHtml(p.packageId)}">Jetzt freigeben …</button>` : ""}
        ${pending && offOnly(p) ? `<span class="text-xs muted">Richtlinie aus — erst einschalten</span>` : ""}
        ${!(p.approval && p.approval.decision === "declined") ? `<button type="button" class="btn btn-ghost btn-sm" data-swu-decline="${escapeHtml(p.packageId)}">Nie aktualisieren …</button>` : ""}
        ${own ? `<button type="button" class="btn btn-ghost btn-sm" data-swu-reset="${escapeHtml(p.packageId)}">Entscheidung zurücknehmen …</button>` : ""}`;
      return `<tr>
        <th scope="row" data-label="Paket">${cardCellHtml(`${escapeHtml(p.name)}<div class="text-xs fw-normal muted mono">${escapeHtml(p.packageId)}${p.source && p.source !== "winget" ? ` · Quelle ${escapeHtml(p.source)}` : ""}</div>`)}</th>
        <td data-label="Verfügbar" class="mono">${escapeHtml(p.available || "–")}</td>
        <td data-label="Geräte">${cardCellHtml(swuPackageCountsHtml(p))}</td>
        <td data-label="Stand">${cardCellHtml(swuPackageStateHtml(p))}</td>
        ${mayApprove ? `<td data-label="Aktionen"><div class="cluster gap-2">${actions}</div></td>` : ""}
      </tr>`;
    }).join("")}</tbody></table></div>`;
}

function swuDevicesHtml(data, customerId) {
  if (!data.devices.length) return swuEmptyHtml(data);
  const order = { failed: 0, detected: 1, installing: 2, reboot_required: 3, installed: 4 };
  const rows = [...data.devices].sort((a, b) => (order[a.status] ?? 5) - (order[b.status] ?? 5) || a.deviceName.localeCompare(b.deviceName, "de") || a.name.localeCompare(b.name, "de"));
  return `<div class="table-wrap"><table class="data-table is-cards">
    <caption class="sr-only">Software-Updates je Gerät</caption>
    <thead><tr><th scope="col">Gerät</th><th scope="col">Paket</th><th scope="col">Version</th><th scope="col" class="num">Ring</th><th scope="col">Stand</th><th scope="col">Warum / wann</th><th scope="col">Letzter Versuch</th></tr></thead>
    <tbody>${rows.map((d) => `<tr>
      <th scope="row" data-label="Gerät">${d.deviceId ? `<a class="row-link" href="#/kunden/${customerId}/geraete/${d.deviceId}">${escapeHtml(d.deviceName)}</a>` : escapeHtml(d.deviceName)}</th>
      <td data-label="Paket">${cardCellHtml(`${escapeHtml(d.name)}<div class="text-xs muted mono">${escapeHtml(d.packageId)}</div>`)}</td>
      <td data-label="Version" class="mono nowrap">${escapeHtml(d.installed || "?")} → ${escapeHtml(d.available || "?")}</td>
      <td data-label="Ring" class="num">${escapeHtml(String(d.ring))}</td>
      <td data-label="Stand">${rmmStatusBadge(SWU_STATUS_KIND[d.status] || "info", d.statusLabel)}</td>
      <td data-label="Warum / wann" class="text-sm">${escapeHtml(d.reason || "–")}</td>
      <td data-label="Letzter Versuch" class="text-sm">${cardCellHtml(`${d.lastAttemptAt ? `${swuTime(d.lastAttemptAt)}: ` : ""}${escapeHtml(d.lastResult || "–")}${d.failStreak > 1 ? `<div class="text-xs muted">${d.failStreak}× in Folge fehlgeschlagen</div>` : ""}`)}</td>
    </tr>`).join("")}</tbody></table></div>`;
}

function swuHistoryHtml(data, customerId) {
  if (!data.history.length) return `<div class="empty-state"><p>Noch keine Aktualisierung über WinGet. Hier steht jede Aktualisierung mit Ergebnis — von der Richtlinie und von Hand am Gerät.</p></div>`;
  return `<div class="table-wrap"><table class="data-table is-cards">
    <caption class="sr-only">Verlauf der Software-Updates</caption>
    <thead><tr><th scope="col">Zeit</th><th scope="col">Gerät</th><th scope="col">Paket</th><th scope="col">Version</th><th scope="col">Ergebnis</th><th scope="col">Grund</th><th scope="col">Von</th></tr></thead>
    <tbody>${data.history.map((h) => {
      const [kind, word] = SWU_OUTCOME[h.outcome] || ["info", h.outcome];
      return `<tr>
        <td data-label="Zeit" class="nowrap">${swuTime(h.at)}</td>
        <th scope="row" data-label="Gerät">${h.deviceId ? `<a class="row-link" href="#/kunden/${customerId}/geraete/${h.deviceId}">${escapeHtml(h.hostname)}</a>` : escapeHtml(h.hostname || "–")}</th>
        <td data-label="Paket">${cardCellHtml(`${escapeHtml(h.name || h.packageId)}<div class="text-xs muted mono">${escapeHtml(h.packageId)}</div>`)}</td>
        <td data-label="Version" class="mono nowrap">${h.from || h.to ? `${escapeHtml(h.from || "?")} → ${escapeHtml(h.to || "?")}` : "–"}</td>
        <td data-label="Ergebnis">${rmmStatusBadge(kind, word)}</td>
        <td data-label="Grund" class="text-sm">${escapeHtml(h.reason || "–")}</td>
        <td data-label="Von" class="text-sm">${escapeHtml(h.by || "–")}</td>
      </tr>`;
    }).join("")}</tbody></table></div>`;
}

function swuEmptyHtml(data) {
  if (!data.counts.agents) return `<div class="empty-state"><p>Dieser Kunde hat noch keinen aktiven Agenten.</p></div>`;
  if (!data.counts.scannedAgents) return `<div class="empty-state"><p>Noch keine WinGet-Liste eingegangen. Die Geräte melden sie einmal am Tag — oder jetzt mit „Jetzt suchen“.</p></div>`;
  return `<div class="empty-state"><p>Alle Programme aus der WinGet-Quelle sind aktuell.</p></div>`;
}

function swuFactsHtml(data) {
  const p = data.policy;
  const list = (ids) => (ids.length ? ids.map((x) => `<code>${escapeHtml(x)}</code>`).join(", ") : "keine");
  return `<dl class="facts">
    <div><dt>Modus</dt><dd><strong>${escapeHtml(p.modeLabel)}</strong>${p.source ? ` <span class="text-xs muted">(${escapeHtml(p.source)})</span>` : ""}</dd></div>
    ${p.mode === "off" ? "" : `
    <div><dt>Wartungsfenster</dt><dd>${escapeHtml(swuWindowText(p))}${p.inWindow ? ` — ${rmmStatusBadge("info", "läuft gerade")}` : p.nextWindow ? ` <span class="text-xs muted">(nächstes ${swuTime(p.nextWindow)})</span>` : ""}</dd></div>
    <div><dt>Ringe</dt><dd>Ring n wartet n × ${escapeHtml(String(p.delayDays))} ${p.delayDays === 1 ? "Tag" : "Tage"}; Ring 0 = Testgeräte zuerst</dd></div>
    ${p.mode === "auto" ? `<div><dt>Freigabeliste</dt><dd>${p.allow.length ? list(p.allow) : "leer = alle Pakete"}</dd></div>` : ""}
    <div><dt>Ausschlussliste</dt><dd>${list(p.block)}</dd></div>
    <div><dt>Neustart</dt><dd>${escapeHtml(p.reboot)} — nie erzwungen</dd></div>
    <div><dt>Alarm</dt><dd>nach ${escapeHtml(String(p.alertAfter))} Fehlschlägen in Folge</dd></div>`}
    <div><dt>Notbremse</dt><dd>${data.brake ? `<span class="st-text st-crit"><span aria-hidden="true">✕</span> gezogen — nichts wird installiert</span>` : `<span class="st-text st-ok is-quiet"><span aria-hidden="true">✓</span> nicht gezogen</span>`}</dd></div>
  </dl>`;
}

// Kennzahl als Knopf (tokens.css .kpi): schaltet auf die passende Ansicht darunter um.
function swuKpiHtml({ label, value, sub, tone, view }) {
  return `<button type="button" class="kpi${tone ? ` ${tone}` : ""}" data-swu-view="${view}">
    <span class="kpi-value">${escapeHtml(String(value ?? ""))}</span>
    <span class="kpi-label">${escapeHtml(label)}</span>
    ${sub ? `<span class="kpi-meta">${escapeHtml(sub)}</span>` : ""}
  </button>`;
}

// Einstieg: el ist der Abschnitt in Kunde › RMM für diesen Kunden.
async function mountSwUpdates(el, customerId, { view = "pakete" } = {}) {
  if (!el) return;
  el.innerHTML = loadingHtml("Lädt Software-Updates …");
  let data;
  try {
    data = await api(`/api/rmm/swupdates?customerId=${encodeURIComponent(customerId)}`);
  } catch (err) {
    el.innerHTML = `<header class="dash-card-head"><h2>Software-Updates (Drittanbieter)</h2></header>${rmmErrorHtml(err.message || "Konnte nicht geladen werden.")}`;
    el.querySelector("[data-tool-retry]")?.addEventListener("click", () => mountSwUpdates(el, customerId, { view }));
    return;
  }
  const mayApprove = can("rmm.patch.approve");
  const mayScan = can("rmm.patch.scan");
  const counts = { pakete: data.packages.length, geraete: data.devices.length, verlauf: data.history.length };
  const body = view === "geraete" ? swuDevicesHtml(data, customerId) : view === "verlauf" ? swuHistoryHtml(data, customerId) : swuPackagesHtml(data, mayApprove);
  el.innerHTML = `
    <header class="dash-card-head"><h2>Software-Updates (Drittanbieter)</h2>
      <div class="cluster gap-2">
        ${mayScan ? `<button type="button" class="btn btn-ghost btn-sm" data-swu-scan>Jetzt suchen</button>` : ""}
        ${can("rmm.policies.edit") ? `<a class="btn btn-ghost btn-sm" href="#/kunden/${customerId}/rmm?abschnitt=richtlinie">Richtlinie ändern</a>` : ""}
      </div></header>
    <p class="mt-0 text-sm measure muted">Programme wie Browser, 7-Zip oder PDF-Anzeige über WinGet aktuell halten — nur Pakete aus der WinGet-Quelle, mit Ringen, Wartungsfenster und Notbremse wie bei Windows Update. Die Liste kommt einmal am Tag von jedem Gerät.</p>
    <div class="kpi-grid">
      ${swuKpiHtml({ label: "Ausstehend", value: data.counts.open, sub: data.counts.unmanaged ? `Gerät × Paket, ohne ${data.counts.unmanaged} nicht verwaltbare` : "Gerät × Paket", tone: data.counts.open ? "st-warn" : "", view: "geraete" })}
      ${swuKpiHtml({ label: "Fehlgeschlagen", value: data.counts.failed, sub: "letzter Versuch", tone: data.counts.failed ? "st-crit" : "", view: "geraete" })}
      ${swuKpiHtml({ label: "Bereit", value: data.counts.ready, sub: "fürs nächste Fenster", view: "pakete" })}
    </div>
    ${swuFactsHtml(data)}
    <div class="segmented mt-3 mb-3" role="group" aria-label="Ansicht">${SWU_VIEWS.map(([k, label]) =>
      `<button type="button" class="seg-btn${k === view ? " is-active" : ""}" aria-pressed="${k === view}" data-swu-view="${k}">${label} <span class="chip-count">${counts[k]}</span></button>`).join("")}</div>
    <div data-swu-body>${body}</div>`;

  const reload = (v = view) => mountSwUpdates(el, customerId, { view: v });
  el.querySelectorAll("[data-swu-view]").forEach((b) => b.addEventListener("click", () => reload(b.dataset.swuView)));
  el.querySelector("[data-swu-scan]")?.addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    try {
      const r = await api("/api/rmm/swupdates/scan", { method: "POST", body: JSON.stringify({ customerId: Number(customerId) }) });
      const refused = r.refused.length ? `\n\nAbgelehnt: ${r.refused.slice(0, 5).map((x) => `${x.hostname} (${x.reason})`).join(", ")}` : "";
      stackDialog.notice(`Suche an ${swuPlural(r.queued, "Gerät", "Geräten")} angestoßen${r.offline ? `, ${r.offline} offline` : ""}. Die Liste steht in ein paar Minuten hier.${refused}`);
    } catch (err) {
      stackDialog.error(err.message || "Suche konnte nicht angestoßen werden.");
    }
    reload();
  });
  const pkgOf = (id) => data.packages.find((p) => p.packageId === id) || { name: id, packageId: id, open: 0, failed: 0 };
  const decide = async (packageId, decision) => {
    try {
      const r = await api("/api/rmm/swupdates/approval", { method: "PUT", body: JSON.stringify({ customerId: Number(customerId), packageId, decision }) });
      if (r.effectiveAt) stackDialog.notice(`Freigegeben. Wegen der Bedenkzeit wirkt die Freigabe ab ${swuTime(r.effectiveAt)} — bis dahin kannst du sie zurücknehmen.`);
      reload();
    } catch (err) {
      stackDialog.error(err.message || "Konnte nicht gespeichert werden.");
      reload();
    }
  };
  el.querySelectorAll("[data-swu-approve]").forEach((b) => b.addEventListener("click", async () => {
    const p = pkgOf(b.dataset.swuApprove);
    const n = p.open + p.failed;
    const when = data.policy.nextWindow ? `im nächsten Wartungsfenster (${swuTime(data.policy.nextWindow)})` : "im nächsten Wartungsfenster";
    if (!await stackDialog.confirm(`„${p.name}“ (${p.packageId}) jetzt freigeben?

${swuPlural(n, "Gerät bekommt", "Geräte bekommen")} die Aktualisierung auf ${p.available || "die neueste Version"} ${when} — ohne Ring-Wartezeit. Fehlgeschlagene werden neu versucht. Neuere Versionen laufen danach wieder nach der Richtlinie.`,
    { title: "Software-Update freigeben", confirmLabel: "Jetzt freigeben" })) return;
    b.disabled = true;
    decide(p.packageId, "approved");
  }));
  el.querySelectorAll("[data-swu-decline]").forEach((b) => b.addEventListener("click", async () => {
    const p = pkgOf(b.dataset.swuDecline);
    if (!await stackDialog.confirm(`„${p.name}“ (${p.packageId}) bei diesem Kunden nie aktualisieren?

Das Paket bleibt in der Liste sichtbar, wird aber weder automatisch noch nach Freigabe installiert. Zurücknehmen geht jederzeit.`,
    { title: "Nie aktualisieren", confirmLabel: "Nie aktualisieren" })) return;
    b.disabled = true;
    decide(p.packageId, "declined");
  }));
  el.querySelectorAll("[data-swu-reset]").forEach((b) => b.addEventListener("click", async () => {
    const p = pkgOf(b.dataset.swuReset);
    if (!await stackDialog.confirm(`Entscheidung für „${p.name}“ zurücknehmen?

Danach gilt wieder die Richtlinie des Kunden.`, { title: "Entscheidung zurücknehmen", confirmLabel: "Zurücknehmen" })) return;
    b.disabled = true;
    decide(p.packageId, null);
  }));
}
