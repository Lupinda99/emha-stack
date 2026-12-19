// Windows Update am Gerät und über alle Geräte (Masterplan Kap. 22, 90–94). Agent-Ausbau 2026-09-23.
//
// Geladen nach rmm-tools-ui.js; nutzt dessen Helfer (rmmStatusBadge, rmmErrorHtml, RMM_TOOLS).
"use strict";

const PATCH_STATUS = {
  detected: ["warn", "ausstehend"], installing: ["info", "wird installiert"], installed: ["ok", "installiert"],
  failed: ["danger", "fehlgeschlagen"], reboot_required: ["warn", "Neustart nötig"],
};
const PATCH_DECISION = {
  approved: ["ok", "freigegeben"], declined: ["danger", "abgelehnt"], deferred: ["info", "zurückgestellt"], pending: ["info", "wartet auf Freigabe"],
};
const SEVERITY_DE = { Critical: "kritisch", Important: "wichtig", Moderate: "mittel", Low: "gering" };
// KB-Nummer mit genau einem „KB“: der Agent liefert Ziffern, ältere Daten und Demo-Daten tragen das Präfix schon.
function kbLabel(kb) {
  const n = String(kb == null ? "" : kb).trim().replace(/^KB/i, "");
  return n ? `KB${n}` : "";
}
// Windows-Titel tragen die KB-Nummer meist schon („… (KB5034123)“): dann nicht noch einmal daneben, sonst steht sie zweimal.
function kbExtra(kb, title) {
  const label = kbLabel(kb);
  return label && !String(title || "").toUpperCase().includes(label.toUpperCase()) ? label : "";
}
const patchBadge = (map, key) => { const [k, t] = map[key] || ["info", key]; return rmmStatusBadge(k, t); };

function patchPolicyText(p) {
  const mode = { off: "nicht verwaltet", scan: "nur erkennen", approve: "nach Freigabe", auto: "automatisch nach Regel" }[p.patchMode] || p.patchMode;
  const day = { daily: "täglich", mon: "Mo", tue: "Di", wed: "Mi", thu: "Do", fri: "Fr", sat: "Sa", sun: "So" }[p.patchDay] || p.patchDay;
  const reboot = { never: "nie automatisch", window: "im Fenster", notify: "Benutzer benachrichtigen", force_after_deadline: "nach Frist erzwingen" }[p.rebootPolicy] || p.rebootPolicy;
  return `Windows Update: ${mode} · Fenster ${day} ${String(p.patchHour).padStart(2, "0")}:00 für ${p.patchHours} h · Neustart ${reboot} · Ring ${p.patchRing}`;
}

function renderUpdatesTool(panel, agent) {
  async function load() {
    panel.innerHTML = loadingHtml("Lädt Updates …");
    let data;
    try { data = await api(`/api/agents/${agent.id}/patches`); }
    catch (err) { panel.innerHTML = rmmErrorHtml(err.message, false); return; }
    const open = data.items.filter((p) => p.status === "detected" || p.status === "failed");
    const mayInstall = can("rmm.patch.install");
    panel.innerHTML = `
      <section class="card stack">
        <div class="toolbar">
          <div><strong>${open.length}</strong> ausstehend${data.agent.pendingReboot ? ` · ${rmmStatusBadge("warn", "Neustart ausstehend")}` : ""}
            <div class="text-sm muted">Zuletzt gesucht: ${escapeHtml(data.agent.lastScanAt ? window.stackFormat.dateTime(data.agent.lastScanAt) : "noch nie")}</div></div>
          <span class="spacer"></span>
          ${can("rmm.patch.scan") ? `<button type="button" class="btn btn-ghost btn-sm" data-scan>Jetzt suchen</button>` : ""}
          ${mayInstall && open.length ? `<button type="button" class="btn btn-primary btn-sm" data-install>Ausgewählte installieren …</button>` : ""}
        </div>
        <p class="m-0 text-sm muted">${escapeHtml(patchPolicyText(data.policy))} — <a href="#/rmm/updates">Freigaben</a></p>
      </section>
      ${data.items.length === 0 ? `<div class="mt-4 empty-state"><h2>Keine Updates bekannt</h2><p>Nach der ersten Suche stehen hier die ausstehenden Windows-Updates.</p></div>` : `
      <section class="mt-4 card"><div class="table-wrap">
        <table class="data-table is-compact is-cards">
          <caption class="sr-only">Windows-Updates dieses Geräts</caption>
          <thead><tr>${mayInstall ? '<th scope="col"><span class="sr-only">Auswahl</span></th>' : ""}<th scope="col">Update</th><th scope="col">Schwere</th><th scope="col">Stand</th><th scope="col">Freigabe</th></tr></thead>
          <tbody>${data.items.map((p) => `<tr>
            ${mayInstall ? `<td data-label="Auswahl">${p.status === "detected" || p.status === "failed" ? `<input type="checkbox" data-upd="${escapeHtml(p.update_id)}" aria-label="${escapeHtml(p.title)} auswählen" ${p.decision === "approved" ? "checked" : ""}>` : ""}</td>` : ""}
            <th scope="row" data-label="Update">${escapeHtml(p.title)}
              <div class="text-xs fw-normal muted">${kbExtra(p.kb, p.title) ? `${escapeHtml(kbExtra(p.kb, p.title))} · ` : ""}${escapeHtml((p.categories || []).join(", "))}${p.size_mb ? ` · ${p.size_mb} MB` : ""}${p.last_result && p.status === "failed" ? ` · ${escapeHtml(p.last_result)}` : ""}</div></th>
            <td data-label="Schwere">${p.severity ? escapeHtml(SEVERITY_DE[p.severity] || p.severity) : '<span class="muted">–</span>'}</td>
            <td data-label="Stand">${patchBadge(PATCH_STATUS, p.status)}</td>
            <td data-label="Freigabe">${patchBadge(PATCH_DECISION, p.decision)}${p.held ? ` ${rmmStatusBadge("danger", "zurückgehalten")}` : p.decision === "approved" && !p.ringReady ? ` ${rmmStatusBadge("info", "wartet")} <span class="text-xs muted">${escapeHtml(p.waitReason || "wartet auf Ring")}</span>` : ""}${p.gateNote ? ` <span class="text-xs muted">${escapeHtml(p.gateNote)}</span>` : ""}</td>
          </tr>`).join("")}</tbody>
        </table>
      </div></section>`}`;
    panel.querySelector("[data-scan]")?.addEventListener("click", async (e) => {
      e.target.disabled = true;
      try { await api(`/api/agents/${agent.id}/patches/scan`, { method: "POST" }); e.target.textContent = "Suche läuft — dauert einige Minuten"; }
      catch (err) { stackDialog.error(err.message); e.target.disabled = false; }
    });
    panel.querySelector("[data-install]")?.addEventListener("click", async () => {
      const ids = [...panel.querySelectorAll("[data-upd]:checked")].map((c) => c.dataset.upd);
      if (ids.length === 0) { stackDialog.warn("Keine Updates ausgewählt."); return; }
      const answer = await rmmDialog(`
        <h2>${ids.length} ${ids.length === 1 ? "Update" : "Updates"} installieren</h2>
        <form id="pi-form" class="stack">
          <p>Die Installation läuft im Hintergrund und kann dauern. Danach meldet der Agent das Ergebnis.</p>
          <label class="check"><input type="checkbox" id="pi-reboot"> Falls nötig, danach neu starten (5 Minuten Vorwarnung)</label>
          <div class="cluster"><button type="submit" class="btn btn-primary">Installieren</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
        </form>`, "pi-form", (form) => ({ reboot: form.querySelector("#pi-reboot").checked }));
      if (!answer) return;
      try {
        rmmHoldNotice(await api(`/api/agents/${agent.id}/patches/install`, { method: "POST", body: JSON.stringify({ updateIds: ids, reboot: answer.reboot ? "now" : "" }) }));
        load();
      } catch (err) { stackDialog.error(err.message); }
    });
  }
  load();
}

RMM_TOOLS.push({ key: "updates", label: "Windows Update", group: "Wartung", perm: "rmm.view", render: renderUpdatesTool });

// --- Agent-Releases (Selbstupdate, Kap. 24/96–98) — Teil der Seite Agent-Versionen ----------------

const UPDATE_STATE = {
  downloaded: ["info", "geladen"], blocked: ["warn", "abgelehnt"], installing: ["info", "installiert gerade"],
  installed: ["ok", "installiert"], rolled_back: ["danger", "zurückgerollt"], failed: ["danger", "fehlgeschlagen"],
};

// Dateifeld als zentrale Drop-Zone (shared/tokens.css): das echte Feld sitzt unsichtbar darin, der Text nennt die gewählte Datei.
// Das native Feld spricht die Sprache des Browsers („Choose File") — diese Fläche immer Deutsch.
function relFileFieldHtml(id, label, accept) {
  return `<div class="field"><span class="field-label" id="${id}-label">${label}</span>
    <label for="${id}" class="drop-zone drop-zone-sm" data-rel-drop aria-labelledby="${id}-label ${id}-name"><span id="${id}-name">Datei hierher ziehen oder hier klicken</span>
      <input type="file" id="${id}" accept="${accept}" class="sr-only" required></label></div>`;
}
function wireRelDropZones(scope) {
  scope.querySelectorAll("[data-rel-drop]").forEach((zone) => {
    const input = zone.querySelector("input[type=file]");
    const name = zone.querySelector("span");
    const show = () => { name.textContent = input.files && input.files[0] ? input.files[0].name : "Datei hierher ziehen oder hier klicken"; };
    for (const ev of ["dragenter", "dragover"]) zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add("drag-over"); });
    for (const ev of ["dragleave", "drop"]) zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove("drag-over"); });
    zone.addEventListener("drop", (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      try { const dt = new DataTransfer(); dt.items.add(files[0]); input.files = dt.files; } catch { return; }
      show();
    });
    input.addEventListener("change", show);
  });
}

async function mountAgentReleases(container) {
  if (!container) return;
  container.innerHTML = loadingHtml("Lädt Releases …");
  let data;
  try { data = await api("/api/rmm/agent-releases"); } catch (err) { container.innerHTML = rmmErrorHtml(err.message, false); return; }
  const may = can("rmm.agent.update");
  container.innerHTML = `
    <section class="mt-4 card stack">
      <h2 class="m-0">Selbstupdate der Agenten</h2>
      <p class="m-0">Ein Release besteht aus MSI, Manifest und Signatur. Signiert wird auf dem Arbeitsplatz mit dem Release-Schlüssel
        (Anleitung im <a href="${window.stack.url("know")}/handbuch/ueberwachen-und-alarmieren">Handbuch</a>) — der Schlüssel liegt nie auf dem Server. Jeder Agent prüft die Signatur, die Prüfsumme
        und die <strong>Authenticode-Signatur</strong> der MSI; ohne sie installiert er nicht. Angeboten wird bis zum gewählten Ring
        (0 intern, 1 Pilot, 2 Teilmenge, 3 alle) im Kanal der Richtlinie.</p>
      <p class="m-0 text-sm muted">Im Einsatz: ${data.fleet.map((f) => `${escapeHtml(f.agent_version || "?")} × ${f.n}`).join(" · ") || "keine Agenten"}</p>
      ${data.items.length ? `<div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Releases</caption>
        <thead><tr><th scope="col">Version</th><th scope="col">Kanal</th><th scope="col">Authenticode</th><th scope="col">Ring</th><th scope="col">Stand der Geräte</th>${may ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>${data.items.map((r) => `<tr>
          <th scope="row" data-label="Version">${escapeHtml(r.version)}${r.withdrawn_at ? ` ${rmmStatusBadge("warn", "zurückgezogen")}` : ""}
            <div class="text-xs fw-normal muted">${escapeHtml(window.stackFormat.dateTime(r.published_at))} · ${escapeHtml(r.published_by)}</div></th>
          <td data-label="Kanal">${escapeHtml(r.channel)}</td>
          <td data-label="Authenticode">${r.authenticode ? rmmStatusBadge("ok", "signiert") : rmmStatusBadge("danger", "fehlt — wird nicht installiert")}</td>
          <td data-label="Ring">${may ? `<select data-ring="${r.id}" aria-label="Ring für ${escapeHtml(r.version)}">${[0, 1, 2, 3].map((n) => `<option value="${n}" ${n === r.rollout_ring ? "selected" : ""}>bis Ring ${n}</option>`).join("")}</select>` : `bis Ring ${r.rollout_ring}`}</td>
          <td data-label="Stand der Geräte"><div class="cluster">${Object.entries(r.states || {}).map(([k, n]) => { const [kind, t] = UPDATE_STATE[k] || ["info", k]; return `${rmmStatusBadge(kind, t)} ${n}`; }).join(" ") || '<span class="muted">–</span>'}</div></td>
          ${may ? `<td data-label="Aktionen"><button type="button" class="btn btn-ghost btn-sm" data-withdraw="${r.id}" data-on="${r.withdrawn_at ? 0 : 1}">${r.withdrawn_at ? "Wieder anbieten" : "Zurückziehen"}</button></td>` : ""}
        </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 muted">Noch kein Release hochgeladen.</p>`}
      ${may ? `<form id="rel-form" class="stack">
        <h3 class="m-0">Release hochladen</h3>
        <div class="form-grid">
          ${relFileFieldHtml("rel-msi", "MSI-Installationsdatei", ".msi")}
          ${relFileFieldHtml("rel-manifest", "Manifest (.manifest.json)", ".json")}
          ${relFileFieldHtml("rel-sig", "Signatur (.sig)", ".sig")}
          <div class="field"><label for="rel-ring">Zunächst bis Ring</label><select id="rel-ring"><option value="0">0 (intern)</option><option value="1">1 (Pilot)</option><option value="2">2</option><option value="3">3 (alle)</option></select></div>
        </div>
        <p class="form-error field-error" id="rel-error" role="alert" hidden></p>
        <div class="cluster"><button type="submit" class="btn btn-primary">Hochladen und prüfen</button></div>
      </form>` : ""}
    </section>`;
  container.querySelectorAll("[data-ring]").forEach((sel) => sel.addEventListener("change", async () => {
    try { await api(`/api/rmm/agent-releases/${sel.dataset.ring}`, { method: "PATCH", body: JSON.stringify({ rolloutRing: Number(sel.value) }) }); }
    catch (err) { stackDialog.error(err.message); }
    mountAgentReleases(container);
  }));
  container.querySelectorAll("[data-withdraw]").forEach((b) => b.addEventListener("click", async () => {
    try { await api(`/api/rmm/agent-releases/${b.dataset.withdraw}`, { method: "PATCH", body: JSON.stringify({ withdrawn: b.dataset.on === "1" }) }); }
    catch (err) { stackDialog.error(err.message); }
    mountAgentReleases(container);
  }));
  wireRelDropZones(container);
  container.querySelector("#rel-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = container.querySelector("#rel-error");
    stackDialog.clearFieldError(errorScope(err));
    const fd = new FormData();
    fd.append("msi", container.querySelector("#rel-msi").files[0]);
    fd.append("manifest", (await container.querySelector("#rel-manifest").files[0].text()).trim());
    fd.append("signature", (await container.querySelector("#rel-sig").files[0].text()).trim());
    fd.append("rolloutRing", container.querySelector("#rel-ring").value);
    let res;
    try { res = await fetchRaw("/api/rmm/agent-releases", { method: "POST", body: fd }); } catch (e) { stackDialog.fieldError(errorScope(err), e.message); return; }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { stackDialog.fieldError(errorScope(err), friendlyFetchError.httpError(res, body).message); return; }
    mountAgentReleases(container);
  });
}

// --- Übersicht und Freigaben (#/rmm/updates) -------------------------------------------------------

// Notbremse und Halte (Tiefen-Audit A8, P1-3). Steht über der Liste, damit ein gezogener
// Bremshebel nicht übersehen wird.
// Rechte (wie Notaus): ziehen mit rmm.patch.approve oder rmm.flags.edit, lösen nur mit
// rmm.notaus.loesen — der Server erzwingt dasselbe (lib/brake-rights.js).
function patchBrakeHtml(brake, mayApprove) {
  const mayPull = can("rmm.patch.approve") || can("rmm.flags.edit");
  const mayRelease = can("rmm.notaus.loesen");
  const other = brake.other || 0;
  const holds = brake.holds || [];
  const stopped = brake.stopped;
  const SOURCE = { gate: "Gesundheits-Tor", manual: "von Hand", withdraw: "Freigabe zurückgezogen" };
  return `
    <section class="card stack" id="upd-brake">
      <div class="justify-between cluster">
        <h2 class="m-0">Notbremse</h2>
        ${stopped ? rmmStatusBadge("danger", `gezogen für alle Kunden — ${stopped.by}, ${window.stackFormat.dateTime(stopped.at)}`)
          : brake.customers.length || other ? rmmStatusBadge("warn", [brake.customers.length ? `gezogen für ${brake.customers.length} ${brake.customers.length === 1 ? "Kunde" : "Kunden"}` : "", other ? `${other} ${other === 1 ? "Standort/Gerät" : "Standorte/Geräte"}` : ""].filter(Boolean).join(" und ")) : rmmStatusBadge("ok", "nicht gezogen")}
      </div>
      <p class="m-0">Hält jede Update-Installation sofort an — automatisch wie von Hand — und bricht wartende Installationen ab. Schon laufende Installationen laufen zu Ende. Suchen laufen weiter.</p>
      ${brake.customers.length ? `<p class="m-0">Gezogen für: ${brake.customers.map((c) => `<a href="#/kunden/${c.customerId}/rmm?abschnitt=notaus"><strong>${escapeHtml(c.customerName)}</strong></a> <span class="muted">(${escapeHtml(c.by)})</span>`).join(" · ")} <span class="muted">— je Kunde ziehen und lösen: Kunde › RMM für diesen Kunden › Notaus.</span></p>` : ""}
      ${other ? `<p class="m-0">Außerdem bei <strong>${other} ${other === 1 ? "Standort oder Gerät" : "Standorten oder Geräten"}</strong> gezogen — zu sehen und zu lösen beim jeweiligen Kunden (RMM-Einstellungen › Notaus); die Liste steht unter <a href="#/rmm/flags">Funktionsschalter und Notaus</a>.</p>` : ""}
      ${stopped ? (mayPull && mayRelease ? `<div class="cluster"><button type="button" class="btn btn-primary" data-brake="release">Notbremse lösen (alle Kunden) …</button></div>` : mayPull ? `<p class="m-0 text-sm muted">Lösen darf nur, wer „Notaus lösen“ hat.</p>` : "")
        : mayPull ? `<div class="cluster"><button type="button" class="btn btn-danger" data-brake="stop">Notbremse ziehen …</button></div>` : ""}
      ${holds.length ? `<h3 class="mt-2 mb-0 mx-0">Zurückgehaltene Updates</h3>
        <ul class="plain-list">${holds.map((h) => `<li>
          <div class="items-baseline cluster">${rmmStatusBadge(h.source === "gate" ? "danger" : "warn", SOURCE[h.source] || h.source)}
            <strong>${kbExtra(h.kb, h.title) ? `${escapeHtml(kbExtra(h.kb, h.title))} ` : ""}${escapeHtml(h.title)}</strong> <span class="muted">${h.customerName ? escapeHtml(h.customerName) : "alle Kunden"} · ${escapeHtml(window.stackFormat.dateTime(h.heldAt))} · ${escapeHtml(h.heldBy)}</span>
            ${mayApprove ? `<button type="button" class="btn btn-ghost btn-sm" data-hold-release="${escapeHtml(h.updateId)}" data-hold-customer="${h.customerId || ""}">Halt aufheben …</button>` : ""}</div>
          <div class="text-sm">${escapeHtml(h.reason)}</div></li>`).join("")}</ul>` : ""}
    </section>`;
}

function wirePatchBrake(root, rerender) {
  root.querySelector('[data-brake="stop"]')?.addEventListener("click", async () => {
    const answer = await rmmDialog(`
      <h2>Patch-Notbremse ziehen</h2>
      <form id="brake-form" class="stack">
        <p class="m-0">Keine neuen Update-Installationen mehr, wartende werden abgebrochen. Lösen darf nur, wer „Notaus lösen“ hat.</p>
        <p class="m-0 muted">Gilt für alle Kunden. Für einen einzelnen Kunden, Standort oder ein Gerät: Kunde › RMM für diesen Kunden › Notaus.</p>
        <div class="field"><label for="brake-note">Grund</label><input id="brake-note" maxlength="300" placeholder="z. B. Bluescreen nach KB… auf Testgeräten"></div>
        <div class="cluster"><button type="submit" class="btn btn-danger">Notbremse ziehen</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "brake-form", (form) => ({ note: form.querySelector("#brake-note").value.trim() }));
    if (!answer) return;
    try {
      const out = await api("/api/rmm/patches/brake", { method: "POST", body: JSON.stringify({ ...answer, stop: true }) });
      stackDialog.notice(`Notbremse gezogen: ${out.cancelled} wartende Installationen abgebrochen${out.running ? `, ${out.running} laufen zu Ende` : ""}.`);
      rerender();
    } catch (err) { stackDialog.error(err.message); }
  });
  // Abschluss-Fixrunde 3 (N1): hier nur global; je Kunde in Kunde › RMM für diesen Kunden.
  const release = async () => {
    if (!(await stackDialog.confirm("Notbremse für alle Kunden lösen? Installationen laufen ab dem nächsten Wartungsfenster wieder. Bremsen einzelner Kunden bleiben bestehen.", { title: "Notbremse lösen", confirmLabel: "Lösen" }))) return;
    try {
      const out = await api("/api/rmm/patches/brake", { method: "POST", body: JSON.stringify({ stop: false }) });
      if (out.stopped) stackDialog.warn("Gelöst — die Bremse für alle Kunden ist aber weiter gezogen.");
      rerender();
    } catch (err) { stackDialog.error(err.message); }
  };
  root.querySelector('[data-brake="release"]')?.addEventListener("click", () => release());
  root.querySelectorAll("[data-hold-release]").forEach((b) => b.addEventListener("click", async () => {
    if (!(await stackDialog.confirm("Halt aufheben? Das Update wird danach wieder nach Freigabe und Ringen installiert. Ein Halt des Gesundheits-Tors zählt ab jetzt neu.", { title: "Halt aufheben", confirmLabel: "Aufheben" }))) return;
    try {
      await api(`/api/rmm/patches/${b.dataset.holdRelease}/release`, { method: "POST", body: JSON.stringify({ customerId: b.dataset.holdCustomer ? Number(b.dataset.holdCustomer) : null }) });
      rerender();
    } catch (err) { stackDialog.error(err.message); }
  }));
}

async function renderRmmUpdates() {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Updates …");
  // ?kunde=<id> (Kunde › RMM für diesen Kunden, Welle 2): nur die ausstehenden Updates der Geräte dieses
  // Kunden. Aus der Adresse gelesen, damit auch das Neuzeichnen nach einer Freigabe gefiltert bleibt.
  const kunde = Number(new URLSearchParams(String(location.hash).split("?")[1] || "").get("kunde")) || 0;
  const [data, customers, brake] = await Promise.all([
    api(`/api/rmm/patches${kunde ? `?customerId=${kunde}` : ""}`), api("/api/customers").then((r) => r.customers).catch(() => []),
    api("/api/rmm/patches/brake").catch(() => ({ stopped: null, customers: [], holds: [] })),
  ]);
  const mayApprove = can("rmm.patch.approve");
  view.innerHTML = `
    ${rmmAdminHead("updates", { introHtml: `Ausstehende Updates über alle Geräte, Freigaben, Notbremse und zurückgehaltene Updates. Rollout-Ringe: Ring 0 sofort, Ring 1 nach 2, Ring 2 nach 5, Ring 3 nach 7 Tagen — und erst, wenn der Ring darunter das Update seit der Beobachtungszeit der Richtlinie hat (Gesundheits-Tor).`, })}
    ${patchBrakeHtml(brake, mayApprove)}
    ${mayApprove ? `<div class="mt-4 toolbar">
      <button type="button" class="btn btn-secondary" data-quick>Sicherheits- und kritische Updates des Monats freigeben …</button>
    </div>
    <div class="toolbar" id="upd-bulk" role="region" aria-label="Sammelfreigabe" hidden>
      <strong id="upd-count" role="status"></strong>
      <button type="button" class="btn btn-primary btn-sm" data-bulk-decide="approved">Freigeben …</button>
      <button type="button" class="btn btn-secondary btn-sm" data-bulk-decide="deferred">Zurückstellen …</button>
      <button type="button" class="btn btn-secondary btn-sm" data-bulk-decide="declined">Ablehnen …</button>
    </div>` : ""}
    <section class="mt-4 card stack">
      <p class="m-0">Freigaben gelten für alle Kunden oder für einen; die Kundenfreigabe gewinnt.
        Installiert wird im Wartungsfenster aus der <a href="#/rmm/richtlinien">Richtlinie</a> — bei „automatisch nach Regel" auch ohne ausdrückliche Freigabe, je nach Einstellung.
        Gehen nach einer Installation auffällig viele Geräte offline, scheitern oder bekommen einen Fehler-Alarm, hält das Gesundheits-Tor das Update überall an.</p>
    </section>
    ${data.items.length === 0 ? `<div class="mt-4 empty-state"><h2>Nichts ausstehend</h2><p>Kein Gerät meldet fehlende Updates — oder es hat noch keines gesucht.</p></div>` : `
    <section class="mt-4 card"><div class="table-wrap">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Ausstehende Updates</caption>
        <thead><tr>${mayApprove ? `<th class="select-cell"><input type="checkbox" id="upd-all" aria-label="Alle Updates auswählen"></th>` : ""}<th scope="col">Update</th><th scope="col">Schwere</th><th scope="col" class="num">Fehlt</th><th scope="col" class="num">Fehlgeschl.</th><th scope="col" class="num">Installiert</th><th scope="col">Freigabe</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${data.items.map((u) => `<tr data-row-menu="">
          ${mayApprove ? `<td class="select-cell"><input type="checkbox" class="upd-select" data-id="${escapeHtml(u.update_id)}" aria-label="${escapeHtml(u.title)} auswählen"></td>` : ""}
          <th scope="row" data-label="Update"><button type="button" class="row-link" data-devices="${escapeHtml(u.update_id)}">${escapeHtml(u.title)}</button>
            <div class="text-xs fw-normal muted">${kbExtra(u.kb, u.title) ? `${escapeHtml(kbExtra(u.kb, u.title))} · ` : ""}${escapeHtml((u.categories || []).join(", "))}${u.released_at ? ` · ${escapeHtml(window.stackFormat.date(u.released_at))}` : ""}</div></th>
          <td data-label="Schwere">${u.severity ? escapeHtml(SEVERITY_DE[u.severity] || u.severity) : '<span class="muted">–</span>'}</td>
          <td data-label="Fehlt" class="num">${u.missing}</td>
          <td data-label="Fehlgeschl." class="num">${u.failed ? rmmStatusBadge("danger", String(u.failed)) : "0"}</td>
          <td data-label="Installiert" class="num">${u.installed}</td>
          <td data-label="Freigabe"><div class="cluster">${(u.holds || []).map((h) => `${rmmStatusBadge("danger", "zurückgehalten")}<span class="text-xs">${h.customerName ? escapeHtml(h.customerName) : "alle Kunden"}</span>`).join(" ")}${u.approvals.length ? u.approvals.map((a) => `${patchBadge(PATCH_DECISION, a.decision)}<span class="text-xs">${a.customerName ? escapeHtml(a.customerName) : "alle Kunden"}</span>`).join(" ") : '<span class="muted">nach Richtlinie</span>'}</div></td>
          <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${u.title}`) : ""}<div data-row-actions hidden>
            <button type="button" class="btn btn-ghost btn-sm" data-devices="${escapeHtml(u.update_id)}">Geräte anzeigen</button>
            ${mayApprove ? `<button type="button" class="btn btn-ghost btn-sm" data-decide="${escapeHtml(u.update_id)}">Entscheiden …</button>
            <button type="button" class="btn btn-ghost btn-sm" data-hold="${escapeHtml(u.update_id)}">Zurückhalten / Freigabe zurückziehen …</button>` : ""}</div></td>
        </tr>`).join("")}</tbody>
      </table>
    </div></section>`}`;
  // Sammelfreigabe (Tiefe-Runde R10).
  const selected = new Set();
  const bar = document.getElementById("upd-bulk");
  const refreshBar = () => {
    if (!bar) return;
    bar.hidden = selected.size === 0;
    document.getElementById("upd-count").textContent = `${selected.size} ${selected.size === 1 ? "Update" : "Updates"} ausgewählt`;
    const all = document.getElementById("upd-all");
    const boxes = [...view.querySelectorAll(".upd-select")];
    if (all) { all.checked = boxes.length > 0 && boxes.every((x) => x.checked); all.indeterminate = !all.checked && boxes.some((x) => x.checked); }
  };
  view.querySelectorAll(".upd-select").forEach((cb) => cb.addEventListener("change", () => { if (cb.checked) selected.add(cb.dataset.id); else selected.delete(cb.dataset.id); refreshBar(); }));
  document.getElementById("upd-all")?.addEventListener("change", (e) => {
    view.querySelectorAll(".upd-select").forEach((cb) => { cb.checked = e.target.checked; if (cb.checked) selected.add(cb.dataset.id); else selected.delete(cb.dataset.id); });
    refreshBar();
  });
  view.querySelectorAll("[data-bulk-decide]").forEach((b) => b.addEventListener("click", async () => {
    const decision = b.dataset.bulkDecide;
    const answer = await rmmDialog(`
      <h2>${selected.size} ${selected.size === 1 ? "Update" : "Updates"} ${PATCH_DECISION[decision][1] === "freigegeben" ? "freigeben" : decision === "declined" ? "ablehnen" : "zurückstellen"}</h2>
      <form id="bulk-ap-form" class="stack">
        <div class="field"><label for="bap-scope">Gilt für</label><select id="bap-scope"><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
        ${decision === "deferred" ? `<div class="field"><label for="bap-days">Zurückstellen um (Tage)</label><input id="bap-days" type="number" min="1" max="90" value="7"></div>` : ""}
        <div class="field"><label for="bap-note">Notiz</label><input id="bap-note" maxlength="500"></div>
        <div class="cluster"><button type="submit" class="btn btn-primary">Speichern</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "bulk-ap-form", (form) => ({
      customerId: form.querySelector("#bap-scope").value || null, decision,
      deferDays: decision === "deferred" ? Number(form.querySelector("#bap-days").value) : undefined,
      note: form.querySelector("#bap-note").value,
    }));
    if (!answer) return;
    try {
      const out = await api("/api/rmm/patches/approval-bulk", { method: "PUT", body: JSON.stringify({ ...answer, updateIds: [...selected] }) });
      stackDialog.notice(`${out.updated} ${out.updated === 1 ? "Update" : "Updates"} gespeichert.`);
      renderRmmUpdates();
    } catch (err) { stackDialog.error(err.message); }
  }));
  view.querySelector("[data-quick]")?.addEventListener("click", async () => {
    const answer = await rmmDialog(`
      <h2>Sicherheits- und kritische Updates freigeben</h2>
      <form id="quick-form" class="stack">
        <p class="m-0">Gibt alle ausstehenden Updates mit Schwere kritisch/wichtig oder der Kategorie Sicherheit/kritisch frei, die im gewählten Zeitraum erschienen sind. Bestehende Entscheidungen (auch Ablehnungen) bleiben unberührt.</p>
        <div class="field-row">
          <div class="field"><label for="q-scope">Gilt für</label><select id="q-scope"><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
          <div class="field"><label for="q-days">Erschienen in den letzten … Tagen</label><input id="q-days" type="number" min="1" max="365" value="31"></div>
        </div>
        <p class="m-0 muted" id="q-preview" role="status"></p>
        <div class="cluster"><button type="submit" class="btn btn-primary">Freigeben</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "quick-form", (form) => ({ customerId: form.querySelector("#q-scope").value || null, days: Number(form.querySelector("#q-days").value) }), (form) => {
      const preview = async () => {
        const out = await api("/api/rmm/patches/quick-approve", { method: "POST", body: JSON.stringify({ customerId: form.querySelector("#q-scope").value || null, days: Number(form.querySelector("#q-days").value), dryRun: true }) }).catch(() => null);
        form.querySelector("#q-preview").textContent = out ? `Trifft ${out.matching} ${out.matching === 1 ? "Update" : "Updates"}.` : "";
      };
      form.querySelector("#q-scope").addEventListener("change", preview);
      form.querySelector("#q-days").addEventListener("change", preview);
      preview();
    });
    if (!answer) return;
    try {
      const out = await api("/api/rmm/patches/quick-approve", { method: "POST", body: JSON.stringify(answer) });
      stackDialog.notice(out.approved ? `${out.approved} ${out.approved === 1 ? "Update" : "Updates"} freigegeben.` : "Nichts freizugeben.");
      renderRmmUpdates();
    } catch (err) { stackDialog.error(err.message); }
  });
  view.querySelectorAll("[data-devices]").forEach((b) => b.addEventListener("click", () => openPatchDevices(data.items.find((x) => x.update_id === b.dataset.devices))));
  wirePatchBrake(view, renderRmmUpdates);
  // Halt bzw. Rückzug einer Freigabe (P1-3).
  view.querySelectorAll("[data-hold]").forEach((b) => b.addEventListener("click", async () => {
    const u = data.items.find((x) => x.update_id === b.dataset.hold);
    const answer = await rmmDialog(`
      <h2>${escapeHtml(u.title)} zurückhalten</h2>
      <form id="hold-form" class="stack">
        <p class="m-0">Ein zurückgehaltenes Update installiert die Automatik nirgends mehr, bis jemand den Halt aufhebt — auch wenn es freigegeben ist.</p>
        <div class="field"><label for="hold-scope">Gilt für</label><select id="hold-scope"><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
        <div class="field"><label for="hold-reason">Grund</label><input id="hold-reason" maxlength="500" required placeholder="z. B. Bluescreen auf zwei Testgeräten"></div>
        <label class="check"><input type="checkbox" id="hold-withdraw" checked> Freigabe zurückziehen: wartende Installationen abbrechen</label>
        <p class="m-0 muted">Schon installiert? Bibliotheksskript „Windows-Update (KB) deinstallieren“ als Job auf die betroffenen Geräte.</p>
        <div class="cluster"><button type="submit" class="btn btn-danger">Zurückhalten</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "hold-form", (form) => {
      const reason = form.querySelector("#hold-reason").value.trim();
      if (!reason) return undefined;
      return { customerId: form.querySelector("#hold-scope").value || null, reason, withdraw: form.querySelector("#hold-withdraw").checked };
    });
    if (!answer) return;
    try {
      const out = await api(`/api/rmm/patches/${u.update_id}/hold`, { method: "POST", body: JSON.stringify(answer) });
      stackDialog.notice(answer.withdraw ? `Zurückgehalten: ${out.cancelled} wartende Installationen abgebrochen${out.running ? `, ${out.running} laufen zu Ende` : ""}.` : "Zurückgehalten.");
      renderRmmUpdates();
    } catch (err) { stackDialog.error(err.message); }
  }));

  view.querySelectorAll("[data-decide]").forEach((b) => b.addEventListener("click", async () => {
    const u = data.items.find((x) => x.update_id === b.dataset.decide);
    const answer = await rmmDialog(`
      <h2>${escapeHtml(u.title)}</h2>
      <form id="ap-form" class="stack">
        <div class="field"><label for="ap-scope">Gilt für</label><select id="ap-scope"><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
        <div class="field"><label for="ap-decision">Entscheidung</label><select id="ap-decision">
          <option value="approved">freigeben</option><option value="declined">ablehnen (nie installieren)</option>
          <option value="deferred">zurückstellen</option><option value="">Entscheidung zurücknehmen (Richtlinie gilt)</option></select></div>
        <div class="field"><label for="ap-days">Zurückstellen um (Tage)</label><input id="ap-days" type="number" min="1" max="90" value="7"></div>
        <div class="field"><label for="ap-note">Notiz</label><input id="ap-note" maxlength="500"></div>
        <div class="cluster"><button type="submit" class="btn btn-primary">Speichern</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "ap-form", (form) => ({
      customerId: form.querySelector("#ap-scope").value || null,
      decision: form.querySelector("#ap-decision").value || null,
      deferDays: Number(form.querySelector("#ap-days").value),
      note: form.querySelector("#ap-note").value,
    }));
    if (!answer) return;
    try {
      await api(`/api/rmm/patches/${u.update_id}/approval`, { method: "PUT", body: JSON.stringify(answer) });
      renderRmmUpdates();
    } catch (err) { stackDialog.error(err.message); }
  }));
}

// Drill-down je Update (Tiefe-Runde R10): wo fehlt es, wo ist es gescheitert (Fehlercode im
// Klartext), und von dort "jetzt installieren" für die ausgewählten Geräte.
async function openPatchDevices(u) {
  if (!u) return;
  let data;
  try { data = await api(`/api/rmm/patches/${u.update_id}/devices`); }
  catch (err) { stackDialog.error(err.message); return; }
  const mayInstall = can("rmm.patch.install");
  const pending = (i) => i.status === "detected" || i.status === "failed";
  openDialog(`
    <h2>${escapeHtml(u.title)}</h2>
    <div class="stack">
      <p class="m-0 muted">${kbExtra(u.kb, u.title) ? `${escapeHtml(kbExtra(u.kb, u.title))} · ` : ""}${data.items.length} ${data.items.length === 1 ? "Gerät" : "Geräte"} kennen dieses Update.</p>
      ${data.items.length ? `<div class="table-scroll"><table class="data-table is-compact no-cards">
        <caption class="sr-only">Geräte zu diesem Update</caption>
        <thead><tr>${mayInstall ? `<th class="select-cell"><input type="checkbox" id="pd-all" aria-label="Alle ausstehenden Geräte auswählen"></th>` : ""}<th scope="col">Gerät</th><th scope="col">Kunde</th><th scope="col">Stand</th><th scope="col">Fehler</th></tr></thead>
        <tbody>${data.items.map((i) => `<tr>
          ${mayInstall ? `<td class="select-cell">${pending(i) ? `<input type="checkbox" class="pd-select" data-agent="${i.agent_id}" aria-label="${escapeHtml(i.hostname)} auswählen">` : ""}</td>` : ""}
          <td>${i.general_device_id ? `<a href="#/kunden/${i.customer_id}/geraete/${i.general_device_id}">${escapeHtml(i.hostname)}</a>` : escapeHtml(i.hostname)}</td>
          <td>${escapeHtml(i.customer_name)}</td>
          <td>${patchBadge(PATCH_STATUS, i.status)}${i.attempts ? ` <span class="text-xs muted">${i.attempts}×</span>` : ""}</td>
          <td>${i.status === "failed" ? `${i.errorText ? `<strong>${escapeHtml(i.errorText)}</strong><br>` : ""}<span class="text-xs muted mono">${escapeHtml(i.last_result || "")}</span>` : '<span class="muted">–</span>'}</td>
        </tr>`).join("")}</tbody></table></div>` : ""}
      ${mayInstall ? `<label class="check"><input type="checkbox" id="pd-reboot"> Falls nötig, danach neu starten (5 Minuten Vorwarnung)</label>
        <label class="check"><input type="checkbox" id="pd-servers"> Server und Domänencontroller einschließen (nur mit dem Recht „Massen-Neustarts ohne Obergrenze“)</label>
        <p class="m-0 field-hint">Mit Neustart — oder wenn die Richtlinie nach Frist neu startet — gelten die Regeln des Massen-Neustarts: Server werden ohne Haken ausgelassen, die Zahl der Geräte wird eingetippt, 5 Minuten Vorlauf.</p>` : ""}
      <div class="cluster">
        ${mayInstall ? `<button type="button" class="btn btn-primary" id="pd-install">Auf ausgewählten Geräten jetzt installieren</button>` : ""}
        <button type="button" class="btn btn-ghost" id="pd-close">Schließen</button>
      </div>
    </div>`);
  document.getElementById("pd-close").addEventListener("click", closeDialog);
  document.getElementById("pd-all")?.addEventListener("change", (e) => document.querySelectorAll(".pd-select").forEach((cb) => (cb.checked = e.target.checked)));
  document.getElementById("pd-install")?.addEventListener("click", async () => {
    const agentIds = [...document.querySelectorAll(".pd-select:checked")].map((cb) => Number(cb.dataset.agent));
    if (!agentIds.length) { stackDialog.warn("Keine Geräte ausgewählt."); return; }
    const reboot = document.getElementById("pd-reboot").checked;
    if (!(await stackDialog.confirm(`„${u.title}" jetzt auf ${agentIds.length} ${agentIds.length === 1 ? "Gerät" : "Geräten"} installieren?`, { title: "Jetzt installieren", confirmLabel: "Installieren" }))) return;
    const body = { agentIds, reboot: reboot ? "now" : "", includeServers: document.getElementById("pd-servers").checked };
    const send = (more = {}) => api(`/api/rmm/patches/${u.update_id}/install`, { method: "POST", body: JSON.stringify({ ...body, ...more }) });
    try {
      let out;
      try {
        out = await send();
      } catch (ex) {
        // Review M1: Installation mit Neustart = Massen-Neustart → Zahl eintippen.
        if (!(ex.status === 409 && ex.data && ex.data.code === "power-confirm")) throw ex;
        const count = await rmmPowerConfirm(ex.data, ex.message);
        if (count === null) return;
        out = await send({ confirmCount: count });
      }
      if (out.held) stackDialog.notice(`${out.message} (${out.queued} ${out.queued === 1 ? "Gerät" : "Geräte"})`);
      else stackDialog.notice(`${out.queued} ${out.queued === 1 ? "Gerät" : "Geräte"} beauftragt${out.skipped.length ? `, ${out.skipped.length} abgewiesen (${out.skipped.map((x) => `${x.hostname}: ${x.reason}`).join("; ").slice(0, 200)})` : ""}.`);
      closeDialog();
      renderRmmUpdates();
    } catch (err) { stackDialog.error(err.message); }
  });
}
