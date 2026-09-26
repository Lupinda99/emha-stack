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
            <div class="muted" style="font-size:var(--fs-sm);">Zuletzt gesucht: ${escapeHtml(data.agent.lastScanAt ? new Date(data.agent.lastScanAt).toLocaleString("de-DE") : "noch nie")}</div></div>
          <span class="spacer"></span>
          ${can("rmm.patch.scan") ? `<button type="button" class="btn btn-ghost btn-sm" data-scan>Jetzt suchen</button>` : ""}
          ${mayInstall && open.length ? `<button type="button" class="btn btn-primary btn-sm" data-install>Ausgewählte installieren …</button>` : ""}
        </div>
        <p class="muted" style="margin:0; font-size:var(--fs-sm);">${escapeHtml(patchPolicyText(data.policy))} — <a href="#/rmm/updates">Freigaben</a></p>
      </section>
      ${data.items.length === 0 ? `<div class="empty-state" style="margin-top:var(--space-4);"><h2>Keine Updates bekannt</h2><p>Nach der ersten Suche stehen hier die ausstehenden Windows-Updates.</p></div>` : `
      <section class="card" style="margin-top:var(--space-4);">
        <table class="data-table is-compact is-cards">
          <caption class="sr-only">Windows-Updates dieses Geräts</caption>
          <thead><tr>${mayInstall ? '<th scope="col"><span class="sr-only">Auswahl</span></th>' : ""}<th scope="col">Update</th><th scope="col">Schwere</th><th scope="col">Stand</th><th scope="col">Freigabe</th></tr></thead>
          <tbody>${data.items.map((p) => `<tr>
            ${mayInstall ? `<td data-label="Auswahl">${p.status === "detected" || p.status === "failed" ? `<input type="checkbox" data-upd="${escapeHtml(p.update_id)}" aria-label="${escapeHtml(p.title)} auswählen" ${p.decision === "approved" ? "checked" : ""}>` : ""}</td>` : ""}
            <th scope="row" data-label="Update">${escapeHtml(p.title)}
              <div class="muted" style="font-size:var(--fs-xs); font-weight:normal;">${p.kb ? `KB${escapeHtml(p.kb)} · ` : ""}${escapeHtml((p.categories || []).join(", "))}${p.size_mb ? ` · ${p.size_mb} MB` : ""}${p.last_result && p.status === "failed" ? ` · ${escapeHtml(p.last_result)}` : ""}</div></th>
            <td data-label="Schwere">${p.severity ? escapeHtml(SEVERITY_DE[p.severity] || p.severity) : '<span class="muted">–</span>'}</td>
            <td data-label="Stand">${patchBadge(PATCH_STATUS, p.status)}</td>
            <td data-label="Freigabe">${patchBadge(PATCH_DECISION, p.decision)}${p.held ? ` ${rmmStatusBadge("danger", "zurückgehalten")}` : p.decision === "approved" && !p.ringReady ? ` ${rmmStatusBadge("info", "wartet")} <span class="muted" style="font-size:var(--fs-xs);">${escapeHtml(p.waitReason || "wartet auf Ring")}</span>` : ""}${p.gateNote ? ` <span class="muted" style="font-size:var(--fs-xs);">${escapeHtml(p.gateNote)}</span>` : ""}</td>
          </tr>`).join("")}</tbody>
        </table>
      </section>`}`;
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

async function mountAgentReleases(container) {
  if (!container) return;
  container.innerHTML = loadingHtml("Lädt Releases …");
  let data;
  try { data = await api("/api/rmm/agent-releases"); } catch (err) { container.innerHTML = rmmErrorHtml(err.message, false); return; }
  const may = can("rmm.agent.update");
  container.innerHTML = `
    <section class="card stack" style="margin-top:var(--space-4);">
      <h2 style="margin:0;">Selbstupdate der Agenten</h2>
      <p style="margin:0;">Ein Release besteht aus MSI, Manifest und Signatur. Signiert wird auf dem Arbeitsplatz mit
        <code>agent/release/sign-release.mjs</code> — der Schlüssel liegt nie auf dem Server. Jeder Agent prüft die Signatur, die Prüfsumme
        und die <strong>Authenticode-Signatur</strong> der MSI; ohne sie installiert er nicht. Angeboten wird bis zum gewählten Ring
        (0 intern, 1 Pilot, 2 Teilmenge, 3 alle) im Kanal der Richtlinie.</p>
      <p class="muted" style="margin:0; font-size:var(--fs-sm);">Im Einsatz: ${data.fleet.map((f) => `${escapeHtml(f.agent_version || "?")} × ${f.n}`).join(" · ") || "keine Agenten"}</p>
      ${data.items.length ? `<div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Releases</caption>
        <thead><tr><th scope="col">Version</th><th scope="col">Kanal</th><th scope="col">Authenticode</th><th scope="col">Ring</th><th scope="col">Stand der Geräte</th>${may ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>${data.items.map((r) => `<tr>
          <th scope="row" data-label="Version">${escapeHtml(r.version)}${r.withdrawn_at ? ` ${rmmStatusBadge("warn", "zurückgezogen")}` : ""}
            <div class="muted" style="font-size:var(--fs-xs); font-weight:normal;">${escapeHtml(new Date(r.published_at).toLocaleString("de-DE"))} · ${escapeHtml(r.published_by)}</div></th>
          <td data-label="Kanal">${escapeHtml(r.channel)}</td>
          <td data-label="Authenticode">${r.authenticode ? rmmStatusBadge("ok", "signiert") : rmmStatusBadge("danger", "fehlt — wird nicht installiert")}</td>
          <td data-label="Ring">${may ? `<select data-ring="${r.id}" aria-label="Ring für ${escapeHtml(r.version)}">${[0, 1, 2, 3].map((n) => `<option value="${n}" ${n === r.rollout_ring ? "selected" : ""}>bis Ring ${n}</option>`).join("")}</select>` : `bis Ring ${r.rollout_ring}`}</td>
          <td data-label="Stand der Geräte"><div class="cluster">${Object.entries(r.states || {}).map(([k, n]) => { const [kind, t] = UPDATE_STATE[k] || ["info", k]; return `${rmmStatusBadge(kind, t)} ${n}`; }).join(" ") || '<span class="muted">–</span>'}</div></td>
          ${may ? `<td data-label="Aktionen"><button type="button" class="btn btn-ghost btn-sm" data-withdraw="${r.id}" data-on="${r.withdrawn_at ? 0 : 1}">${r.withdrawn_at ? "Wieder anbieten" : "Zurückziehen"}</button></td>` : ""}
        </tr>`).join("")}</tbody></table></div>` : `<p class="muted" style="margin:0;">Noch kein Release hochgeladen.</p>`}
      ${may ? `<form id="rel-form" class="stack">
        <h3 style="margin:0;">Release hochladen</h3>
        <div class="field-row">
          <div class="field"><label for="rel-msi">MSI</label><input id="rel-msi" type="file" accept=".msi" required></div>
          <div class="field"><label for="rel-manifest">Manifest (.manifest.json)</label><input id="rel-manifest" type="file" accept=".json" required></div>
          <div class="field"><label for="rel-sig">Signatur (.sig)</label><input id="rel-sig" type="file" accept=".sig" required></div>
          <div class="field"><label for="rel-ring">Zunächst bis Ring</label><select id="rel-ring"><option value="0">0 (intern)</option><option value="1">1 (Pilot)</option><option value="2">2</option><option value="3">3 (alle)</option></select></div>
        </div>
        <p class="field-error" id="rel-error" role="alert" hidden></p>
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
  container.querySelector("#rel-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = container.querySelector("#rel-error");
    err.hidden = true;
    const fd = new FormData();
    fd.append("msi", container.querySelector("#rel-msi").files[0]);
    fd.append("manifest", (await container.querySelector("#rel-manifest").files[0].text()).trim());
    fd.append("signature", (await container.querySelector("#rel-sig").files[0].text()).trim());
    fd.append("rolloutRing", container.querySelector("#rel-ring").value);
    const res = await fetch("/api/rmm/agent-releases", { method: "POST", body: fd });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { err.textContent = body.error || `Fehler ${res.status}`; err.hidden = false; return; }
    mountAgentReleases(container);
  });
}

// --- Übersicht und Freigaben (#/rmm/updates) -------------------------------------------------------

// Notbremse und Halte (Tiefen-Audit A8, P1-3). Steht über der Liste, damit ein gezogener
// Bremshebel nicht übersehen wird.
function patchBrakeHtml(brake, mayApprove) {
  const holds = brake.holds || [];
  const stopped = brake.stopped;
  const SOURCE = { gate: "Gesundheits-Tor", manual: "von Hand", withdraw: "Freigabe zurückgezogen" };
  return `
    <section class="card stack" id="upd-brake">
      <div class="cluster" style="justify-content:space-between;">
        <h2 style="margin:0;">Notbremse</h2>
        ${stopped ? rmmStatusBadge("danger", `gezogen für alle Kunden — ${stopped.by}, ${new Date(stopped.at).toLocaleString("de-DE")}`)
          : brake.customers.length ? rmmStatusBadge("warn", `gezogen für ${brake.customers.length} ${brake.customers.length === 1 ? "Kunde" : "Kunden"}`) : rmmStatusBadge("ok", "nicht gezogen")}
      </div>
      <p style="margin:0;">Hält jede Update-Installation sofort an — automatisch wie von Hand — und bricht wartende Installationen ab. Schon laufende Installationen laufen zu Ende. Suchen laufen weiter.</p>
      ${brake.customers.length ? `<p style="margin:0;">Gezogen für: ${brake.customers.map((c) => `<strong>${escapeHtml(c.customerName)}</strong> <span class="muted">(${escapeHtml(c.by)})</span>${mayApprove ? ` <button type="button" class="btn btn-ghost btn-sm" data-brake-release="${c.customerId}">lösen</button>` : ""}`).join(" · ")}</p>` : ""}
      ${mayApprove ? `<div class="cluster">
        ${stopped ? `<button type="button" class="btn btn-primary" data-brake="release">Notbremse lösen (alle Kunden) …</button>` : `<button type="button" class="btn btn-danger" data-brake="stop">Notbremse ziehen …</button>`}
      </div>` : ""}
      ${holds.length ? `<h3 style="margin:var(--space-2) 0 0;">Zurückgehaltene Updates</h3>
        <ul class="plain-list">${holds.map((h) => `<li>
          <div class="cluster" style="align-items:baseline;">${rmmStatusBadge(h.source === "gate" ? "danger" : "warn", SOURCE[h.source] || h.source)}
            <strong>${h.kb ? `KB${escapeHtml(h.kb)}` : ""} ${escapeHtml(h.title)}</strong> <span class="muted">${h.customerName ? escapeHtml(h.customerName) : "alle Kunden"} · ${escapeHtml(new Date(h.heldAt).toLocaleString("de-DE"))} · ${escapeHtml(h.heldBy)}</span>
            ${mayApprove ? `<button type="button" class="btn btn-ghost btn-sm" data-hold-release="${escapeHtml(h.updateId)}" data-hold-customer="${h.customerId || ""}">Halt aufheben …</button>` : ""}</div>
          <div style="font-size:var(--fs-sm);">${escapeHtml(h.reason)}</div></li>`).join("")}</ul>` : ""}
    </section>`;
}

function wirePatchBrake(root, customers, rerender) {
  root.querySelector('[data-brake="stop"]')?.addEventListener("click", async () => {
    const answer = await rmmDialog(`
      <h2>Patch-Notbremse ziehen</h2>
      <form id="brake-form" class="stack">
        <p style="margin:0;">Keine neuen Update-Installationen mehr, wartende werden abgebrochen. Lösen geht jederzeit hier.</p>
        <div class="field"><label for="brake-scope">Gilt für</label><select id="brake-scope"><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
        <div class="field"><label for="brake-note">Grund</label><input id="brake-note" maxlength="300" placeholder="z. B. Bluescreen nach KB… auf Testgeräten"></div>
        <div class="cluster"><button type="submit" class="btn btn-danger">Notbremse ziehen</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "brake-form", (form) => ({ customerId: form.querySelector("#brake-scope").value || null, note: form.querySelector("#brake-note").value.trim() }));
    if (!answer) return;
    try {
      const out = await api("/api/rmm/patches/brake", { method: "POST", body: JSON.stringify({ ...answer, stop: true }) });
      stackDialog.notice(`Notbremse gezogen: ${out.cancelled} wartende Installationen abgebrochen${out.running ? `, ${out.running} laufen zu Ende` : ""}.`);
      rerender();
    } catch (err) { stackDialog.error(err.message); }
  });
  const release = async (customerId) => {
    if (!(await stackDialog.confirm(`Notbremse lösen${customerId ? " für diesen Kunden" : " für alle Kunden"}? Installationen laufen ab dem nächsten Wartungsfenster wieder.`, { title: "Notbremse lösen", confirmLabel: "Lösen" }))) return;
    try {
      const out = await api("/api/rmm/patches/brake", { method: "POST", body: JSON.stringify({ customerId, stop: false }) });
      if (out.stopped) stackDialog.warn("Gelöst — die Bremse für alle Kunden ist aber weiter gezogen.");
      rerender();
    } catch (err) { stackDialog.error(err.message); }
  };
  root.querySelector('[data-brake="release"]')?.addEventListener("click", () => release(null));
  root.querySelectorAll("[data-brake-release]").forEach((b) => b.addEventListener("click", () => release(Number(b.dataset.brakeRelease))));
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
  const [data, customers, brake] = await Promise.all([
    api("/api/rmm/patches"), api("/api/customers").then((r) => r.customers).catch(() => []),
    api("/api/rmm/patches/brake").catch(() => ({ stopped: null, customers: [], holds: [] })),
  ]);
  const mayApprove = can("rmm.patch.approve");
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Windows Update</h1>
        <p>Ausstehende Updates über alle Geräte, Freigaben, Notbremse und zurückgehaltene Updates. Rollout-Ringe: Ring 0 sofort, Ring 1 nach 2, Ring 2 nach 5, Ring 3 nach 7 Tagen — und erst, wenn der Ring darunter das Update seit der Beobachtungszeit der Richtlinie hat (Gesundheits-Tor).</p></div>
    </div>
    ${patchBrakeHtml(brake, mayApprove)}
    ${mayApprove ? `<div class="toolbar" style="margin-top:var(--space-4);">
      <button type="button" class="btn btn-secondary" data-quick>Sicherheits- und kritische Updates des Monats freigeben …</button>
    </div>
    <div class="toolbar" id="upd-bulk" role="region" aria-label="Sammelfreigabe" hidden>
      <strong id="upd-count" role="status"></strong>
      <button type="button" class="btn btn-primary btn-sm" data-bulk-decide="approved">Freigeben …</button>
      <button type="button" class="btn btn-secondary btn-sm" data-bulk-decide="deferred">Zurückstellen …</button>
      <button type="button" class="btn btn-secondary btn-sm" data-bulk-decide="declined">Ablehnen …</button>
    </div>` : ""}
    <section class="card stack" style="margin-top:var(--space-4);">
      <p style="margin:0;">Freigaben gelten für alle Kunden oder für einen; die Kundenfreigabe gewinnt.
        Installiert wird im Wartungsfenster aus der <a href="#/rmm/richtlinien">Richtlinie</a> — bei „automatisch nach Regel" auch ohne ausdrückliche Freigabe, je nach Einstellung.
        Gehen nach einer Installation auffällig viele Geräte offline, scheitern oder bekommen einen Fehler-Alarm, hält das Gesundheits-Tor das Update überall an.</p>
    </section>
    ${data.items.length === 0 ? `<div class="empty-state" style="margin-top:var(--space-4);"><h2>Nichts ausstehend</h2><p>Kein Gerät meldet fehlende Updates — oder es hat noch keines gesucht.</p></div>` : `
    <section class="card" style="margin-top:var(--space-4);">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Ausstehende Updates</caption>
        <thead><tr>${mayApprove ? `<th class="select-cell"><input type="checkbox" id="upd-all" aria-label="Alle Updates auswählen"></th>` : ""}<th scope="col">Update</th><th scope="col">Schwere</th><th scope="col" class="num">Fehlt</th><th scope="col" class="num">Fehlgeschl.</th><th scope="col" class="num">Installiert</th><th scope="col">Freigabe</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${data.items.map((u) => `<tr data-row-menu="">
          ${mayApprove ? `<td class="select-cell"><input type="checkbox" class="upd-select" data-id="${escapeHtml(u.update_id)}" aria-label="${escapeHtml(u.title)} auswählen"></td>` : ""}
          <th scope="row" data-label="Update"><button type="button" class="row-link" data-devices="${escapeHtml(u.update_id)}">${escapeHtml(u.title)}</button>
            <div class="muted" style="font-size:var(--fs-xs); font-weight:normal;">${u.kb ? `KB${escapeHtml(u.kb)} · ` : ""}${escapeHtml((u.categories || []).join(", "))}${u.released_at ? ` · ${escapeHtml(new Date(u.released_at).toLocaleDateString("de-DE"))}` : ""}</div></th>
          <td data-label="Schwere">${u.severity ? escapeHtml(SEVERITY_DE[u.severity] || u.severity) : '<span class="muted">–</span>'}</td>
          <td data-label="Fehlt" class="num">${u.missing}</td>
          <td data-label="Fehlgeschl." class="num">${u.failed ? rmmStatusBadge("danger", String(u.failed)) : "0"}</td>
          <td data-label="Installiert" class="num">${u.installed}</td>
          <td data-label="Freigabe"><div class="cluster">${(u.holds || []).map((h) => `${rmmStatusBadge("danger", "zurückgehalten")}<span style="font-size:var(--fs-xs);">${h.customerName ? escapeHtml(h.customerName) : "alle Kunden"}</span>`).join(" ")}${u.approvals.length ? u.approvals.map((a) => `${patchBadge(PATCH_DECISION, a.decision)}<span style="font-size:var(--fs-xs);">${a.customerName ? escapeHtml(a.customerName) : "alle Kunden"}</span>`).join(" ") : '<span class="muted">nach Richtlinie</span>'}</div></td>
          <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${u.title}`) : ""}<div data-row-actions hidden>
            <button type="button" class="btn btn-ghost btn-sm" data-devices="${escapeHtml(u.update_id)}">Geräte anzeigen</button>
            ${mayApprove ? `<button type="button" class="btn btn-ghost btn-sm" data-decide="${escapeHtml(u.update_id)}">Entscheiden …</button>
            <button type="button" class="btn btn-ghost btn-sm" data-hold="${escapeHtml(u.update_id)}">Zurückhalten / Freigabe zurückziehen …</button>` : ""}</div></td>
        </tr>`).join("")}</tbody>
      </table>
    </section>`}`;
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
        <p style="margin:0;">Gibt alle ausstehenden Updates mit Schwere kritisch/wichtig oder der Kategorie Sicherheit/kritisch frei, die im gewählten Zeitraum erschienen sind. Bestehende Entscheidungen (auch Ablehnungen) bleiben unberührt.</p>
        <div class="field-row">
          <div class="field"><label for="q-scope">Gilt für</label><select id="q-scope"><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
          <div class="field"><label for="q-days">Erschienen in den letzten … Tagen</label><input id="q-days" type="number" min="1" max="365" value="31"></div>
        </div>
        <p class="muted" id="q-preview" role="status" style="margin:0;"></p>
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
  wirePatchBrake(view, customers, renderRmmUpdates);
  // Halt bzw. Rückzug einer Freigabe (P1-3).
  view.querySelectorAll("[data-hold]").forEach((b) => b.addEventListener("click", async () => {
    const u = data.items.find((x) => x.update_id === b.dataset.hold);
    const answer = await rmmDialog(`
      <h2>${escapeHtml(u.title)} zurückhalten</h2>
      <form id="hold-form" class="stack">
        <p style="margin:0;">Ein zurückgehaltenes Update installiert die Automatik nirgends mehr, bis jemand den Halt aufhebt — auch wenn es freigegeben ist.</p>
        <div class="field"><label for="hold-scope">Gilt für</label><select id="hold-scope"><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
        <div class="field"><label for="hold-reason">Grund</label><input id="hold-reason" maxlength="500" required placeholder="z. B. Bluescreen auf zwei Testgeräten"></div>
        <label class="check"><input type="checkbox" id="hold-withdraw" checked> Freigabe zurückziehen: wartende Installationen abbrechen</label>
        <p class="muted" style="margin:0;">Schon installiert? Bibliotheksskript „Windows-Update (KB) deinstallieren“ als Job auf die betroffenen Geräte.</p>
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
      <p class="muted" style="margin:0;">${u.kb ? `KB${escapeHtml(u.kb)} · ` : ""}${data.items.length} ${data.items.length === 1 ? "Gerät" : "Geräte"} kennen dieses Update.</p>
      ${data.items.length ? `<div class="table-scroll"><table class="data-table is-compact no-cards">
        <caption class="sr-only">Geräte zu diesem Update</caption>
        <thead><tr>${mayInstall ? `<th class="select-cell"><input type="checkbox" id="pd-all" aria-label="Alle ausstehenden Geräte auswählen"></th>` : ""}<th scope="col">Gerät</th><th scope="col">Kunde</th><th scope="col">Stand</th><th scope="col">Fehler</th></tr></thead>
        <tbody>${data.items.map((i) => `<tr>
          ${mayInstall ? `<td class="select-cell">${pending(i) ? `<input type="checkbox" class="pd-select" data-agent="${i.agent_id}" aria-label="${escapeHtml(i.hostname)} auswählen">` : ""}</td>` : ""}
          <td>${i.general_device_id ? `<a href="#/kunden/${i.customer_id}/geraet/g${i.general_device_id}" target="_blank" rel="noopener">${escapeHtml(i.hostname)}</a>` : escapeHtml(i.hostname)}</td>
          <td>${escapeHtml(i.customer_name)}</td>
          <td>${patchBadge(PATCH_STATUS, i.status)}${i.attempts ? ` <span class="muted" style="font-size:var(--fs-xs);">${i.attempts}×</span>` : ""}</td>
          <td>${i.status === "failed" ? `${i.errorText ? `<strong>${escapeHtml(i.errorText)}</strong><br>` : ""}<span class="muted mono" style="font-size:var(--fs-xs);">${escapeHtml(i.last_result || "")}</span>` : '<span class="muted">–</span>'}</td>
        </tr>`).join("")}</tbody></table></div>` : ""}
      ${mayInstall ? `<label class="check"><input type="checkbox" id="pd-reboot"> Falls nötig, danach neu starten (5 Minuten Vorwarnung)</label>
        <label class="check"><input type="checkbox" id="pd-servers"> Server und Domänencontroller einschließen (nur mit dem Recht „Massen-Neustarts ohne Obergrenze“)</label>
        <p class="field-hint" style="margin:0;">Mit Neustart — oder wenn die Richtlinie nach Frist neu startet — gelten die Regeln des Massen-Neustarts: Server werden ohne Haken ausgelassen, die Zahl der Geräte wird eingetippt, 5 Minuten Vorlauf.</p>` : ""}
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
