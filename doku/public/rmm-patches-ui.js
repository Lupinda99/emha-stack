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
            <td data-label="Freigabe">${patchBadge(PATCH_DECISION, p.decision)}${p.decision === "approved" && !p.ringReady ? ` <span class="muted" style="font-size:var(--fs-xs);">wartet auf Ring</span>` : ""}</td>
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
          <label class="checkbox"><input type="checkbox" id="pi-reboot"> Falls nötig, danach neu starten (5 Minuten Vorwarnung)</label>
          <div class="cluster"><button type="submit" class="btn btn-primary">Installieren</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
        </form>`, "pi-form", (form) => ({ reboot: form.querySelector("#pi-reboot").checked }));
      if (!answer) return;
      try {
        await api(`/api/agents/${agent.id}/patches/install`, { method: "POST", body: JSON.stringify({ updateIds: ids, reboot: answer.reboot ? "now" : "" }) });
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

async function renderRmmUpdates() {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Updates …");
  const [data, customers] = await Promise.all([api("/api/rmm/patches"), api("/api/customers").then((r) => r.customers).catch(() => [])]);
  const mayApprove = can("rmm.patch.approve");
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Windows Update</h1></div>
    </div>
    <section class="card stack">
      <p style="margin:0;">Ausstehende Updates über alle Geräte. Freigaben gelten für alle Kunden oder für einen; die Kundenfreigabe gewinnt.
        Installiert wird im Wartungsfenster aus der <a href="#/rmm/richtlinien">Richtlinie</a> — bei „automatisch nach Regel" auch ohne ausdrückliche Freigabe, je nach Einstellung.
        Rollout-Ringe: Ring 0 sofort, Ring 1 nach 2, Ring 2 nach 5, Ring 3 nach 7 Tagen.</p>
    </section>
    ${data.items.length === 0 ? `<div class="empty-state" style="margin-top:var(--space-4);"><h2>Nichts ausstehend</h2><p>Kein Gerät meldet fehlende Updates — oder es hat noch keines gesucht.</p></div>` : `
    <section class="card" style="margin-top:var(--space-4);">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Ausstehende Updates</caption>
        <thead><tr><th scope="col">Update</th><th scope="col">Schwere</th><th scope="col" class="num">Fehlt</th><th scope="col" class="num">Fehlgeschl.</th><th scope="col" class="num">Installiert</th><th scope="col">Freigabe</th>${mayApprove ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>${data.items.map((u) => `<tr>
          <th scope="row" data-label="Update">${escapeHtml(u.title)}
            <div class="muted" style="font-size:var(--fs-xs); font-weight:normal;">${u.kb ? `KB${escapeHtml(u.kb)} · ` : ""}${escapeHtml((u.categories || []).join(", "))}${u.released_at ? ` · ${escapeHtml(new Date(u.released_at).toLocaleDateString("de-DE"))}` : ""}</div></th>
          <td data-label="Schwere">${u.severity ? escapeHtml(SEVERITY_DE[u.severity] || u.severity) : '<span class="muted">–</span>'}</td>
          <td data-label="Fehlt" class="num">${u.missing}</td>
          <td data-label="Fehlgeschl." class="num">${u.failed}</td>
          <td data-label="Installiert" class="num">${u.installed}</td>
          <td data-label="Freigabe"><div class="cluster">${u.approvals.length ? u.approvals.map((a) => `${patchBadge(PATCH_DECISION, a.decision)}<span style="font-size:var(--fs-xs);">${a.customerName ? escapeHtml(a.customerName) : "alle Kunden"}</span>`).join(" ") : '<span class="muted">nach Richtlinie</span>'}</div></td>
          ${mayApprove ? `<td data-label="Aktionen"><button type="button" class="btn btn-ghost btn-sm" data-decide="${escapeHtml(u.update_id)}">Entscheiden …</button></td>` : ""}
        </tr>`).join("")}</tbody>
      </table>
    </section>`}`;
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
