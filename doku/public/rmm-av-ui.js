// rmm-av-ui.js — Virenschutz-Überwachung, herstellerunabhängig (Welle 4, 2026-09-30).
//   mountAv(el, customerId)        Kunde › RMM › Virenschutz (?abschnitt=virenschutz): Tabelle je
//                                  Gerät (Produkt, Stand mit Wort+Zeichen, Signaturen, letzter
//                                  Scan, Bedrohungen 30 Tage), „Jetzt abfragen", Schnellscan
//   mountDeviceAv(el, device)      Geräteansicht › Überblick: Abschnitt Virenschutz
//   openAvAgent(agentId)           Detail: Produkte, Defender, Firewall, Bedrohungen, Alarme
// Server: av-routes.js; Regeln: av.js.
//
// Geladen nach app.js (api, escapeHtml, can, loadingHtml, openDialog) und rmm-tools-ui.js
// (rmmStatusBadge, rmmErrorHtml, rmmDialog). Status nie nur per Farbe: rmmStatusBadge setzt
// ✓ / ! / ✕ / – vor das Wort.

function avTime(v, { year = false } = {}) {
  return v ? new Date(v).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", ...(year ? { year: "numeric" } : {}), hour: "2-digit", minute: "2-digit" }) : "–";
}
function avPlural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}
function avBool(v, yes = "an", no = "aus") {
  if (v === true) return `<span class="st-text st-ok"><span aria-hidden="true">✓</span> ${escapeHtml(yes)}</span>`;
  if (v === false) return `<span class="st-text st-crit"><span aria-hidden="true">✕</span> ${escapeHtml(no)}</span>`;
  return `<span class="muted">nicht prüfbar</span>`;
}

function avStatusHtml(a) {
  return rmmStatusBadge(a.statusKind || "info", a.statusLabel);
}

function avSigHtml(a) {
  if (a.sig.state === "outdated") return `<span class="st-text st-warn"><span aria-hidden="true">!</span> ${escapeHtml(a.sig.text)}</span>`;
  if (a.sig.state === "current") return escapeHtml(a.sig.text);
  return `<span class="muted">${escapeHtml(a.sig.text)}</span>`;
}

function avThreatsHtml(t) {
  if (!t.count) return `<span class="muted">keine</span>`;
  const kind = t.worst === "active" || t.worst === "failed" ? "danger" : t.worst === "unknown" || t.worst === "allowed" ? "warn" : "ok";
  return rmmStatusBadge(kind, `${t.count} · ${t.worstLabel}`);
}

function avHintHtml(a) {
  return a.hint ? `<div class="text-xs"><span class="st-text st-warn"><span aria-hidden="true">!</span> Hinweis: ${escapeHtml(a.hint)}</span></div>` : "";
}

function avProductHtml(a) {
  const active = a.products.filter((p) => p.active);
  const main = active[0] || a.products[0];
  if (!main) return `<span class="muted">–</span>`;
  const others = a.products.filter((p) => p !== main).map((p) => `${p.label}: ${p.stateLabel}`);
  return `${escapeHtml(main.label)}${main.version ? ` <span class="text-xs muted">${escapeHtml(main.version)}</span>` : ""}
    <div class="text-xs muted">${escapeHtml(main.stateLabel)}${others.length ? ` · ${escapeHtml(others.slice(0, 2).join(" · "))}` : ""}</div>`;
}

// Schnellscan: fehlt das Recht, gibt es keinen Knopf; sonst immer ein Knopf. Ist ein Scan nicht
// möglich (Demo-Kunde, Defender nicht aktiv, noch kein Ergebnis), steht er gesperrt da und der Grund
// daneben als Text (nicht nur als Tooltip, Live-Test 2026-09-30).
function avScanButtonHtml(a, demo) {
  if (!can("rmm.command.service")) return "";
  const reason = demo
    ? "Im Demo-Kunden nicht möglich (kein echter Agent)."
    : !a.scan.possible ? a.scan.reason : "";
  if (reason) {
    const id = `av-scan-why-${a.agentId}`;
    return `<button type="button" class="btn btn-ghost btn-sm" disabled aria-describedby="${id}">Schnellscan …</button> <span class="text-xs muted" id="${id}">${escapeHtml(reason)}</span>`;
  }
  return `<button type="button" class="btn btn-ghost btn-sm" data-av-scan="${a.agentId}" data-av-name="${escapeHtml(a.deviceName)}">Schnellscan …</button>`;
}

function avTableHtml(agents, customerId, demo) {
  return `<div class="table-wrap"><table class="data-table is-cards">
    <caption class="sr-only">Virenschutz je Gerät</caption>
    <thead><tr><th scope="col">Stand</th><th scope="col">Gerät</th><th scope="col">Produkt</th><th scope="col">Signaturen</th><th scope="col">Letzter Scan</th><th scope="col">Bedrohungen (30 Tage)</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
    <tbody>${agents.map((a) => `<tr>
      <td data-label="Stand">${cardCellHtml(`${avStatusHtml(a)}${a.alertOpen ? `<div class="text-xs muted">Alarm offen</div>` : ""}`)}</td>
      <th scope="row" data-label="Gerät">${cardCellHtml(`${a.deviceId ? `<a href="#/kunden/${customerId}/geraete/${a.deviceId}">${escapeHtml(a.deviceName)}</a>` : escapeHtml(a.deviceName)}
        <div class="text-xs fw-normal">${escapeHtml(a.reason)}</div>${avHintHtml(a)}`)}</th>
      <td data-label="Produkt">${cardCellHtml(avProductHtml(a))}</td>
      <td data-label="Signaturen" class="text-sm">${a.lastResultAt ? avSigHtml(a) : '<span class="muted">–</span>'}</td>
      <td data-label="Letzter Scan" class="nowrap text-sm">${a.lastScanAt ? cardCellHtml(`${avTime(a.lastScanAt)}<div class="text-xs muted">${escapeHtml(a.lastScanType)}</div>`) : '<span class="muted">–</span>'}</td>
      <td data-label="Bedrohungen (30 Tage)">${avThreatsHtml(a.threats)}</td>
      <td data-label="Aktionen"><div class="cluster gap-2"><button type="button" class="btn btn-ghost btn-sm" data-av-agent="${a.agentId}">Details …</button>${avScanButtonHtml(a, demo)}</div></td>
    </tr>`).join("")}</tbody></table></div>`;
}

function avFactsHtml(p) {
  return `<dl class="facts mt-3">
    <div><dt>Überwachung</dt><dd><strong>${escapeHtml(p.modeLabel)}</strong>${p.source ? ` <span class="text-xs muted">(${escapeHtml(p.source)})</span>` : ""}</dd></div>
    ${p.mode === "off" ? "" : `
    <div><dt>Abfrage</dt><dd>alle ${p.intervalMinutes % 60 === 0 ? `${p.intervalMinutes / 60} h` : `${p.intervalMinutes} min`} (nur erreichbare Geräte)</dd></div>
    <div><dt>Signaturen</dt><dd>Warnung, wenn älter als ${escapeHtml(avPlural(p.maxSigAgeDays, "Tag", "Tage"))}</dd></div>
    <div><dt>Alarm</dt><dd>kein Virenschutz oder Echtzeitschutz aus sofort (Fehler), veraltete Signaturen als Warnung, Bedrohung kritisch${p.ticket ? ", mit Ticket" : ", ohne Ticket"}</dd></div>`}
    <div><dt>Hersteller-Cloud</dt><dd class="text-sm muted">Sophos Central und ESET PROTECT: Anbindung kommt, sobald Zugangsdaten vorliegen. Bis dahin liest die Überwachung den Stand direkt am Gerät.</dd></div>
  </dl>`;
}

function avKpiHtml({ label, value, sub, tone, filter }) {
  return `<button type="button" class="kpi${tone ? ` ${tone}` : ""}" data-av-filter="${filter}">
    <span class="kpi-value">${escapeHtml(String(value ?? ""))}</span>
    <span class="kpi-label">${escapeHtml(label)}</span>
    ${sub ? `<span class="kpi-meta">${escapeHtml(sub)}</span>` : ""}
  </button>`;
}

const AV_FILTERS = [["alle", "Alle"], ["probleme", "Mit Problemen"], ["bedrohungen", "Mit Bedrohungen"], ["ok", "Geschützt"], ["unbekannt", "Unbekannt/aus"]];
function avFilter(agents, filter) {
  if (filter === "probleme") return agents.filter((a) => ["none", "rtp_off", "outdated"].includes(a.status));
  if (filter === "bedrohungen") return agents.filter((a) => a.threats.count);
  if (filter === "ok") return agents.filter((a) => a.status === "ok");
  if (filter === "unbekannt") return agents.filter((a) => a.status === "unknown" || a.status === "off");
  return agents;
}

function avEmptyHtml(data) {
  if (!data.agents.length) return `<div class="empty-state"><p>Dieser Kunde hat noch keinen aktiven Agenten.</p></div>`;
  if (data.policy.mode === "off") return `<div class="empty-state"><p>Die Virenschutz-Überwachung ist in der Richtlinie ausgeschaltet.</p></div>`;
  return `<div class="empty-state"><p>Noch keine Abfrage ausgewertet. Die Geräte werden im eingestellten Abstand gefragt, sobald sie erreichbar sind — oder jetzt mit „Jetzt abfragen“.</p></div>`;
}

async function avPoll(body, button) {
  if (button) button.disabled = true;
  try {
    const r = await api("/api/rmm/av/poll", { method: "POST", body: JSON.stringify(body) });
    const refused = r.refused.length ? `\n\nAbgelehnt: ${r.refused.slice(0, 5).map((x) => `${x.hostname} (${x.reason})`).join(", ")}` : "";
    const extra = [r.running ? `${r.running} schon unterwegs` : "", r.offline ? `${r.offline} offline` : "", r.off ? `${r.off} mit Überwachung aus` : ""].filter(Boolean).join(", ");
    stackDialog.notice(`Abfrage an ${avPlural(r.queued, "Gerät", "Geräten")} angestoßen${extra ? ` (${extra})` : ""}. Das Ergebnis steht in ein bis zwei Minuten hier.${refused}`);
  } catch (err) {
    stackDialog.error(err.message || "Abfrage konnte nicht angestoßen werden.");
  }
  if (button) button.disabled = false;
}

// „Schnellscan starten" (Defender) mit Rückfrage. Die Bedenkzeit entscheidet der Server.
async function avQuickScan(agentId, name, button, onDone) {
  const ok = await stackDialog.confirm(`Defender-Schnellscan auf „${name}“ starten?\n\nDas Gerät aktualisiert zuerst die Signaturen und prüft dann die üblichen Orte — das dauert einige Minuten, der Benutzer kann weiterarbeiten.`,
    { title: "Schnellscan starten", confirmLabel: "Schnellscan starten" });
  if (!ok) return;
  if (button) button.disabled = true;
  try {
    const r = await api(`/api/rmm/av/agents/${encodeURIComponent(agentId)}/quick-scan`, { method: "POST", body: "{}" });
    stackDialog.notice(r.held ? r.message : "Schnellscan angestoßen. Den neuen Stand (letzter Scan, Bedrohungen) zeigt die nächste Abfrage in etwa 30 Minuten.");
    if (onDone) onDone();
  } catch (err) {
    stackDialog.error(err.message || "Schnellscan konnte nicht gestartet werden.");
  }
  if (button) button.disabled = false;
}

function avWire(el, reload) {
  el.querySelectorAll("[data-av-agent]").forEach((b) => b.addEventListener("click", () => openAvAgent(Number(b.dataset.avAgent))));
  el.querySelectorAll("[data-av-scan]").forEach((b) => b.addEventListener("click", (e) => avQuickScan(Number(b.dataset.avScan), b.dataset.avName, e.currentTarget, reload)));
}

// Einstieg: el ist der Abschnitt in Kunde › RMM.
async function mountAv(el, customerId, { filter = "alle" } = {}) {
  if (!el) return;
  el.innerHTML = loadingHtml("Lädt Virenschutz …");
  let data;
  try {
    data = await api(`/api/rmm/av?customerId=${encodeURIComponent(customerId)}`);
  } catch (err) {
    el.innerHTML = `<header class="dash-card-head"><h2>Virenschutz</h2></header>${rmmErrorHtml(err.message || "Konnte nicht geladen werden.")}`;
    el.querySelector("[data-tool-retry]")?.addEventListener("click", () => mountAv(el, customerId, { filter }));
    return;
  }
  const c = data.counts;
  const known = data.agents.filter((a) => a.lastResultAt);
  const shown = avFilter(data.agents, filter);
  const reload = () => mountAv(el, customerId, { filter });
  el.innerHTML = `
    <header class="dash-card-head"><h2>Virenschutz</h2>
      <div class="cluster gap-2">
        ${can("rmm.command.inventory") && !data.demo && data.policy.mode !== "off" && data.agents.length ? `<button type="button" class="btn btn-ghost btn-sm" data-av-poll>Jetzt abfragen</button>` : ""}
        ${can("rmm.policies.edit") ? `<a class="btn btn-ghost btn-sm" href="#/kunden/${customerId}/rmm?abschnitt=richtlinie">Richtlinie ändern</a>` : ""}
      </div></header>
    <p class="mt-0 text-sm measure muted">Welcher Virenschutz auf jedem Gerät läuft — Microsoft Defender oder ein Drittprodukt —, ob der Echtzeitschutz an ist, wie alt die Signaturen sind und was Defender in den letzten 30 Tagen gefunden hat.</p>
    ${known.length ? `<div class="kpi-grid">
      ${avKpiHtml({ label: "Ohne wirksamen Virenschutz", value: c.noEffective, sub: c.noEffective ? [c.none ? `${c.none} ohne Virenschutz` : "", c.rtp_off ? `${c.rtp_off} Echtzeitschutz aus` : ""].filter(Boolean).join(" · ") : "keins", tone: c.noEffective ? "st-crit" : "", filter: "probleme" })}
      ${avKpiHtml({ label: "Signaturen veraltet", value: c.outdated, sub: `älter als ${avPlural(data.policy.maxSigAgeDays, "Tag", "Tage")}`, tone: c.outdated ? "st-warn" : "", filter: "probleme" })}
      ${avKpiHtml({ label: "Bedrohungen (30 Tage)", value: c.threats, sub: c.threats ? `auf ${avPlural(c.threatDevices, "Gerät", "Geräten")}${c.threatsOpen ? `, ${c.threatsOpen} nicht beseitigt` : ", alle beseitigt"}` : "keine", tone: c.threatsOpen ? "st-crit" : c.threats ? "st-warn" : "", filter: "bedrohungen" })}
      ${avKpiHtml({ label: "Geschützt", value: c.ok, sub: `von ${avPlural(c.devices, "Gerät", "Geräten")}`, filter: "ok" })}
    </div>` : ""}
    ${avFactsHtml(data.policy)}
    ${known.length ? `
      <div class="segmented mt-3 mb-3" role="group" aria-label="Filter">${AV_FILTERS.map(([k, label]) =>
        `<button type="button" class="seg-btn${k === filter ? " is-active" : ""}" aria-pressed="${k === filter}" data-av-filter="${k}">${label} <span class="chip-count">${avFilter(data.agents, k).length}</span></button>`).join("")}</div>
      ${shown.length ? avTableHtml(shown, customerId, data.demo) : `<div class="empty-state"><p>Kein Gerät in dieser Auswahl.</p></div>`}` : avEmptyHtml(data)}`;

  el.querySelectorAll("[data-av-filter]").forEach((b) => b.addEventListener("click", () => mountAv(el, customerId, { filter: b.dataset.avFilter })));
  el.querySelector("[data-av-poll]")?.addEventListener("click", (e) => avPoll({ customerId: Number(customerId) }, e.currentTarget));
  avWire(el, reload);
}

// Geräteansicht › Überblick: Virenschutz dieses Geräts.
async function mountDeviceAv(el, device) {
  if (!el) return;
  let data;
  try { data = await api(`/api/rmm/av?deviceId=${encodeURIComponent(device.id)}`); } catch { el.hidden = true; return; }
  const a = data.agents[0];
  if (!a) { el.hidden = true; return; }
  const cid = data.customer.id;
  const reload = () => mountDeviceAv(el, device);
  el.hidden = false;
  el.innerHTML = `
    <header class="dash-card-head"><h2>Virenschutz</h2>
      <div class="cluster gap-2">
        ${avStatusHtml(a)}
        ${can("rmm.command.inventory") && !data.demo && data.policy.mode !== "off" ? `<button type="button" class="btn btn-ghost btn-sm" data-av-poll>Jetzt abfragen</button>` : ""}
        ${avScanButtonHtml(a, data.demo)}
        ${a.lastResultAt ? `<button type="button" class="btn btn-ghost btn-sm" data-av-agent="${a.agentId}">Details …</button>` : ""}
        <a class="btn btn-ghost btn-sm" href="#/kunden/${cid}/rmm?abschnitt=virenschutz">Alle Geräte des Kunden</a>
      </div></header>
    <p class="mt-0 mb-2">${escapeHtml(a.reason)}</p>
    ${avHintHtml(a)}
    ${a.lastResultAt ? `<dl class="facts">
      <div><dt>Produkt</dt><dd>${avProductHtml(a)}</dd></div>
      <div><dt>Signaturen</dt><dd>${avSigHtml(a)}</dd></div>
      <div><dt>Letzter Scan</dt><dd>${a.lastScanAt ? `${avTime(a.lastScanAt, { year: true })} · ${escapeHtml(a.lastScanType)}` : "–"}</dd></div>
      ${a.defender.tamper !== null ? `<div><dt>Manipulationsschutz</dt><dd>${avBool(a.defender.tamper)}</dd></div>` : ""}
      <div><dt>Bedrohungen (30 Tage)</dt><dd>${avThreatsHtml(a.threats)}</dd></div>
      <div><dt>Stand</dt><dd class="text-sm">${avTime(a.lastResultAt, { year: true })} · Abfrage ${escapeHtml(a.monitoring)}</dd></div>
    </dl>` : `<p class="m-0 text-sm muted">Noch kein Ergebnis — die Überwachung fragt das Gerät ${escapeHtml(a.monitoring)}, sobald es erreichbar ist.</p>`}
    ${a.lastError ? `<p class="mt-2 mb-0 text-sm"><span class="st-text st-warn"><span aria-hidden="true">!</span> ${escapeHtml(a.lastError)}</span></p>` : ""}`;
  el.querySelector("[data-av-poll]")?.addEventListener("click", (e) => avPoll({ deviceId: Number(device.id) }, e.currentTarget));
  avWire(el, reload);
}

// Detail eines Geräts: alle Produkte, Defender, Firewall, Bedrohungen und Alarme.
async function openAvAgent(agentId) {
  let d;
  try { d = await api(`/api/rmm/av/agents/${encodeURIComponent(agentId)}`); } catch (err) { stackDialog.error(err.message || "Konnte nicht geladen werden."); return; }
  const a = d.agent;
  const productsHtml = a.products.length ? `<div class="table-wrap"><table class="data-table is-compact is-cards">
      <caption class="sr-only">Gefundene Virenschutzprogramme</caption>
      <thead><tr><th scope="col">Produkt</th><th scope="col">Zustand</th><th scope="col">Echtzeitschutz</th><th scope="col">Signaturen</th><th scope="col">Version</th><th scope="col">Quelle</th></tr></thead>
      <tbody>${a.products.map((p) => `<tr>
        <th scope="row" data-label="Produkt">${escapeHtml(p.label)}${p.name && p.name !== p.label ? `<div class="text-xs fw-normal muted">${escapeHtml(p.name)}</div>` : ""}${p.note ? `<div class="text-xs fw-normal muted">${escapeHtml(p.note)}</div>` : ""}</th>
        <td data-label="Zustand">${rmmStatusBadge(p.active ? "ok" : p.state === "passive" ? "info" : "danger", p.stateLabel)}</td>
        <td data-label="Echtzeitschutz">${p.active ? avBool(p.rtp) : '<span class="muted">–</span>'}</td>
        <td data-label="Signaturen" class="text-sm">${escapeHtml(p.sig.text)}</td>
        <td data-label="Version" class="text-sm">${escapeHtml(p.version || "–")}${p.service ? `<div class="text-xs muted">Dienst ${escapeHtml(p.service)}${p.running === true ? " läuft" : p.running === false ? " läuft nicht" : ""}</div>` : ""}</td>
        <td data-label="Quelle" class="text-sm">${escapeHtml(p.sourceLabel)}</td>
      </tr>`).join("")}</tbody></table></div>` : `<div class="empty-state"><p>Kein Virenschutzprogramm gefunden.</p></div>`;
  const profiles = Object.entries((d.firewall && d.firewall.profiles) || {});
  const fwProducts = (d.firewall && d.firewall.products) || [];
  const fwHtml = profiles.length || fwProducts.length ? `<dl class="facts">
      ${profiles.map(([name, on]) => `<div><dt>Profil ${escapeHtml(name)}</dt><dd>${avBool(on)}</dd></div>`).join("")}
      ${fwProducts.map((p) => `<div><dt>${escapeHtml(p.name)}</dt><dd>${avBool(p.decoded && p.decoded.enabled, "aktiv", "aus")}</dd></div>`).join("")}
    </dl>` : `<p class="m-0 muted">Keine Angaben zur Firewall.</p>`;
  const threatsHtml = d.threats.length ? `<div class="table-wrap"><table class="data-table is-compact is-cards">
      <caption class="sr-only">Erkennungen der letzten 30 Tage</caption>
      <thead><tr><th scope="col">Erkannt</th><th scope="col">Bedrohung</th><th scope="col">Pfad (gekürzt)</th><th scope="col">Status</th></tr></thead>
      <tbody>${d.threats.map((t) => `<tr>
        <td data-label="Erkannt" class="nowrap">${avTime(t.detectedAt, { year: true })}</td>
        <th scope="row" data-label="Bedrohung">${escapeHtml(t.name)}${t.severity ? `<div class="text-xs fw-normal muted">Schwere: ${escapeHtml(t.severity)}</div>` : ""}</th>
        <td data-label="Pfad (gekürzt)" class="text-sm">${escapeHtml(t.path || "–")}</td>
        <td data-label="Status">${rmmStatusBadge(t.statusKind, t.statusLabel)}${t.remediatedAt ? `<div class="text-xs muted">${avTime(t.remediatedAt)}</div>` : ""}</td>
      </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 muted">Keine Erkennungen in den letzten 30 Tagen.</p>`;
  const alertsHtml = d.alerts.length ? `<ul class="rel-list">${d.alerts.map((x) => `<li class="rel-item">${rmmStatusBadge(x.status === "resolved" ? "ok" : x.severity === "warning" ? "warn" : "danger", x.status === "resolved" ? "geschlossen" : "offen")}
      ${escapeHtml(x.title)} <span class="text-xs muted">${avTime(x.opened_at)}${x.resolved_at ? ` bis ${avTime(x.resolved_at)}` : ""}</span>
      ${x.ticket_url ? ` <a href="${escapeHtml(x.ticket_url)}">${escapeHtml(x.ticket_label || "Ticket")}</a>` : x.ticket_label ? ` ${escapeHtml(x.ticket_label)}` : ""}</li>`).join("")}</ul>` : `<p class="m-0 muted">Noch kein Alarm zu diesem Gerät.</p>`;
  const def = a.defender;
  await rmmDialog(`
    <h2>Virenschutz: ${escapeHtml(a.deviceName)}</h2>
    <form id="av-agent-form" class="stack">
      <p class="m-0">${avStatusHtml(a)} ${escapeHtml(a.reason)}</p>
      ${avHintHtml(a)}
      <h3 class="mb-0">Programme</h3>
      ${productsHtml}
      <h3 class="mb-0">Microsoft Defender</h3>
      <dl class="facts">
        <div><dt>Modus</dt><dd>${escapeHtml(def.mode || "–")}</dd></div>
        <div><dt>Manipulationsschutz</dt><dd>${avBool(def.tamper)}</dd></div>
        <div><dt>Signaturversion</dt><dd>${escapeHtml(def.sigVersion || "–")}</dd></div>
        <div><dt>Letzter Scan</dt><dd>${a.lastScanAt ? `${avTime(a.lastScanAt, { year: true })} · ${escapeHtml(a.lastScanType)}` : "–"}</dd></div>
        ${def.error ? `<div><dt>Hinweis</dt><dd class="text-sm">${escapeHtml(def.error)}</dd></div>` : ""}
      </dl>
      <h3 class="mb-0">Firewall</h3>
      ${fwHtml}
      <h3 class="mb-0">Bedrohungen (30 Tage)</h3>
      ${threatsHtml}
      <h3 class="mb-0">Alarme</h3>
      ${alertsHtml}
      <p class="m-0 text-xs muted">Stand ${avTime(a.lastResultAt, { year: true })}${a.securityCenter === "not_available" ? " · Server ohne Sicherheitscenter: Defender und Dienste" : ""}.</p>
      <div class="cluster">
        <button type="button" class="btn btn-ghost" data-cancel>Schließen</button>
      </div>
    </form>`, "av-agent-form", async () => null, null, { wide: true });
}
