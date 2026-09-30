// Agent 2.6 in der Oberfläche: Werkzeuge "Hardware", "Benutzer", "Schlüssel", SNMP-Überwachung im
// Geräte-Überblick, Softwarebestand und Schwachstellen unter #/rmm/software.
//
// Geladen nach rmm-software-ui.js (rmmFollow, renderRmmSoftwareCatalog) und rmm-tools-ui.js
// (rmmRun, rmmDialog, rmmStatusBadge, rmmErrorHtml, rmmFailureText, RMM_TOOLS, RMM_ICON_REFRESH).
"use strict";

const DISK_HEALTH = { Healthy: ["ok", "in Ordnung"], Warning: ["warn", "Warnung"], Unhealthy: ["danger", "defekt"] };
const VM_STATE = { Running: ["ok", "läuft"], Off: ["info", "aus"], Saved: ["info", "gespeichert"], Paused: ["warn", "angehalten"] };

function fmtUptime(sec) {
  if (sec == null) return "–";
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600);
  return d ? `${d} T ${h} h` : `${h} h ${Math.floor((sec % 3600) / 60)} min`;
}

// --- Hardware: Festplatten und VMs -----------------------------------------------------------------

function renderHardwareTool(panel, agent) {
  async function load() {
    panel.innerHTML = loadingHtml("Lädt …");
    let h;
    try { h = await api(`/api/agents/${agent.id}/health`); } catch (err) { panel.innerHTML = rmmErrorHtml(err.message, false); return; }
    const disks = Array.isArray(h.disks) ? h.disks : null;
    const vms = Array.isArray(h.vms) ? h.vms : null;
    panel.innerHTML = `
      <p class="mt-0 muted">Stand ${h.collectedAt ? escapeHtml(window.stackFormat.dateTime(h.collectedAt)) : "–"} · kommt mit den Messwerten alle 5 Minuten (ab Agent 2.6).</p>
      <section class="card">
        <h3 class="mt-0">Festplatten</h3>
        ${!disks ? `<p class="m-0 muted">Noch keine Angaben${commandVersionHint(h.agentVersion)}.</p>` : `
        <div class="table-scroll"><table class="data-table is-compact is-cards">
          <caption class="sr-only">Festplattenzustand</caption>
          <thead><tr><th scope="col">Platte</th><th scope="col">Zustand</th><th scope="col" class="num">Größe</th><th scope="col" class="num">Temperatur</th><th scope="col" class="num">Verschleiß</th><th scope="col" class="num">Lesefehler</th><th scope="col" class="num">Betriebsstunden</th></tr></thead>
          <tbody>${disks.map((d) => {
            const [kind, text] = DISK_HEALTH[d.health] || ["info", d.health || "unbekannt"];
            return `<tr>
              <th scope="row" data-label="Platte">${escapeHtml(d.name)}<div class="text-xs fw-normal muted">${escapeHtml(d.media || "")}</div></th>
              <td data-label="Zustand">${rmmStatusBadge(kind, text)}${d.operational && d.operational !== "OK" ? ` <span class="text-xs muted">${escapeHtml(d.operational)}</span>` : ""}</td>
              <td data-label="Größe" class="num">${d.sizeGb != null ? `${escapeHtml(String(d.sizeGb))} GB` : "–"}</td>
              <td data-label="Temperatur" class="num">${d.temperature != null ? `${escapeHtml(String(d.temperature))} °C` : "–"}</td>
              <td data-label="Verschleiß" class="num">${d.wear != null ? `${escapeHtml(String(d.wear))} %` : "–"}</td>
              <td data-label="Lesefehler" class="num">${d.readErrors != null ? escapeHtml(String(d.readErrors)) : "–"}</td>
              <td data-label="Betriebsstunden" class="num">${d.powerOnHours != null ? escapeHtml(Number(d.powerOnHours).toLocaleString("de-DE")) : "–"}</td>
            </tr>`;
          }).join("")}</tbody></table></div>`}
      </section>
      ${vms ? `<section class="mt-4 card">
        <h3 class="mt-0">Hyper-V</h3>
        ${vms.length === 0 ? `<p class="m-0 muted">Keine virtuellen Maschinen.</p>` : `
        <div class="table-scroll"><table class="data-table is-compact is-cards">
          <caption class="sr-only">Virtuelle Maschinen</caption>
          <thead><tr><th scope="col">VM</th><th scope="col">Zustand</th><th scope="col">Laufzeit</th><th scope="col" class="num">CPU</th><th scope="col" class="num">RAM</th><th scope="col">Autostart</th><th scope="col">Replikation</th></tr></thead>
          <tbody>${vms.map((v) => {
            const [kind, text] = VM_STATE[v.state] || ["warn", v.state || "unbekannt"];
            return `<tr>
              <th scope="row" data-label="VM">${escapeHtml(v.name)}</th>
              <td data-label="Zustand">${rmmStatusBadge(kind, text)}</td>
              <td data-label="Laufzeit">${escapeHtml(fmtUptime(v.uptimeSec))}</td>
              <td data-label="CPU" class="num">${v.cpu != null ? `${escapeHtml(String(v.cpu))} %` : "–"}</td>
              <td data-label="RAM" class="num">${v.memMb != null ? `${escapeHtml((v.memMb / 1024).toFixed(1))} GB` : "–"}</td>
              <td data-label="Autostart">${v.autoStart ? "ja" : "nein"}</td>
              <td data-label="Replikation">${escapeHtml(v.replication && v.replication !== "NotApplicable" ? v.replication : "–")}</td>
            </tr>`;
          }).join("")}</tbody></table></div>`}
      </section>` : ""}`;
  }
  load();
}

function commandVersionHint(version) {
  return version && typeof version === "string" && version < "2.6" ? ` — der Agent (${escapeHtml(version)}) liefert das erst ab Version 2.6` : "";
}

// --- Benutzer: Nachricht, Neustart mit Rückfrage ------------------------------------------------------

function renderUserTool(panel, agent) {
  const state = { message: "" };
  async function load() {
    panel.innerHTML = loadingHtml("Lädt …");
    let r;
    try { r = await api(`/api/agents/${agent.id}/reboot-request`); } catch (err) { panel.innerHTML = rmmErrorHtml(err.message, false); return; }
    const open = r.items.find((x) => ["pending", "prompting", "rebooting"].includes(x.status));
    const STATUS = { pending: ["warn", "wartet auf Rückfrage"], prompting: ["warn", "Rückfrage läuft"], rebooting: ["info", "startet neu"], done: ["ok", "erledigt"], cancelled: ["info", "abgebrochen"] };
    panel.innerHTML = `
      ${state.message ? `<div class="mb-3 callout" role="status">${escapeHtml(state.message)}</div>` : ""}
      ${can("rmm.user.message") ? `<section class="card stack">
        <h3 class="m-0">Nachricht an den angemeldeten Benutzer</h3>
        <form data-msg class="stack">
          <div class="field"><label for="um-title">Titel</label><input id="um-title" maxlength="80" value="Nachricht Ihrer IT"></div>
          <div class="field"><label for="um-text">Text</label><textarea id="um-text" rows="3" maxlength="1000" required></textarea></div>
          <label class="check"><input type="checkbox" id="um-warn"> Als Warnung anzeigen</label>
          <div class="cluster"><button type="submit" class="btn btn-primary btn-sm">Senden</button></div>
        </form>
      </section>` : ""}
      <section class="mt-4 card stack">
        <h3 class="m-0">Neustart</h3>
        ${can("rmm.command.reboot") && agent.service_mode ? `<div class="cluster"><button type="button" class="btn btn-danger btn-sm" data-reboot-now>Sofort neu starten …</button>
          <span class="text-sm muted">ohne Rückfrage, 30 Sekunden nach Empfang</span></div>` : ""}
        <p class="m-0 hint"><strong>Mit Rückfrage:</strong> Der Benutzer wird gefragt „Jetzt neu starten?“. Bei „Nein“ fragt der Agent nach der Aufschubzeit erneut; ist die Frist erreicht, startet der Rechner mit einer Minute Vorwarnung neu. Ohne angemeldeten Benutzer startet er sofort neu.</p>
        ${open ? `<p class="m-0">${rmmStatusBadge(...(STATUS[open.status] || ["info", open.status]))} ${escapeHtml(open.reason)} · ${open.prompts} Rückfrage(n)${open.last_answer ? ` · zuletzt: ${escapeHtml(open.last_answer)}` : ""}${open.deadline_at ? ` · Frist ${escapeHtml(window.stackFormat.dateTime(open.deadline_at))}` : ""}
          ${can("rmm.command.reboot") ? `<button type="button" class="btn btn-ghost btn-sm" data-cancel-req="${open.id}">Abbrechen</button>` : ""}</p>`
          : can("rmm.command.reboot") ? `<form data-reboot class="items-end cluster">
            <div class="field"><label for="rr-reason">Grund</label><input id="rr-reason" maxlength="200" required placeholder="z. B. Wartung, Updates installieren"></div>
            <div class="field"><label for="rr-defer">Erneut fragen nach</label><select id="rr-defer">${[[30, "30 Minuten"], [60, "1 Stunde"], [120, "2 Stunden"], [240, "4 Stunden"]].map(([v, l]) => `<option value="${v}" ${v === 60 ? "selected" : ""}>${l}</option>`).join("")}</select></div>
            <div class="field"><label for="rr-deadline">Spätestens nach</label><select id="rr-deadline"><option value="">keine Frist</option>${[[4, "4 Stunden"], [8, "8 Stunden"], [24, "1 Tag"], [72, "3 Tagen"]].map(([v, l]) => `<option value="${v}" ${v === 24 ? "selected" : ""}>${l}</option>`).join("")}</select></div>
            <button type="submit" class="btn btn-primary btn-sm">Neustart anfragen</button>
          </form>` : ""}
        ${r.items.filter((x) => x !== open).length ? `<ul class="run-list">${r.items.filter((x) => x !== open).map((x) => `<li>${escapeHtml(window.stackFormat.dateTime(x.created_at))} · ${escapeHtml(x.reason)} · ${escapeHtml((STATUS[x.status] || ["", x.status])[1])}${x.last_answer ? ` (${escapeHtml(x.last_answer)})` : ""}</li>`).join("")}</ul>` : ""}
      </section>`;
    panel.querySelector("[data-msg]")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const c = await rmmRun(agent.id, "USER_MESSAGE", { title: panel.querySelector("#um-title").value, text: panel.querySelector("#um-text").value, warning: panel.querySelector("#um-warn").checked });
        state.message = c.status === "success" ? c.output : rmmFailureText(c);
      } catch (err) { state.message = err.message; }
      load();
    });
    panel.querySelector("[data-reboot]")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const reason = panel.querySelector("#rr-reason").value.trim();
      if (!reason) { await stackDialog.error("Bitte einen Grund für den Neustart angeben."); panel.querySelector("#rr-reason").focus(); return; }
      if (!await stackDialog.confirm(`Neustart für „${agent.hostname || "dieses Gerät"}" anfragen?

Der Benutzer wird gefragt „Jetzt neu starten?". Grund: ${reason}`, { title: "Neustart anfragen", confirmLabel: "Anfragen" })) return;
      try {
        const rr = await api(`/api/agents/${agent.id}/reboot-request`, { method: "POST", body: JSON.stringify({
          reason: panel.querySelector("#rr-reason").value, deferMinutes: Number(panel.querySelector("#rr-defer").value),
          deadlineHours: panel.querySelector("#rr-deadline").value ? Number(panel.querySelector("#rr-deadline").value) : null,
        }) });
        // Bedenkzeit (Server): die Anfrage entsteht erst nach Ablauf.
        state.message = rr && rr.held ? rr.message : "Neustart angefragt — die erste Rückfrage kommt innerhalb einer Minute.";
      } catch (err) { state.message = err.message; }
      load();
    });
    // Inventar 2 N4: der Sofort-Neustart ist eine Option dieses Werkzeugs (vorher eigener Knopf im Block „Agent“).
    panel.querySelector("[data-reboot-now]")?.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`„${agent.hostname || "dieses Gerät"}“ jetzt neu starten?\n\nDer Befehl gilt 10 Minuten; der Rechner startet 30 Sekunden nach Empfang neu.`, { title: "Sofort neu starten", confirmLabel: "Neu starten", danger: true })) return;
      try {
        const out = await api(`/api/agents/${agent.id}/commands`, { method: "POST", body: JSON.stringify({ type: "REBOOT", params: {} }) });
        state.message = out && out.held ? out.message : "Neustart eingereiht — der Rechner startet, sobald der Agent den Befehl abholt.";
      } catch (err) { state.message = err.message; }
      load();
    });
    panel.querySelector("[data-cancel-req]")?.addEventListener("click", async (e) => {
      try { await api(`/api/reboot-requests/${e.target.dataset.cancelReq}`, { method: "DELETE" }); } catch (err) { state.message = err.message; }
      load();
    });
  }
  load();
}

// --- Schlüssel: BitLocker und LAPS ----------------------------------------------------------------------

function renderKeysTool(panel, agent) {
  const state = { message: "", revealed: {} };
  async function load() {
    panel.innerHTML = loadingHtml("Lädt …");
    let r;
    try { r = await api(`/api/agents/${agent.id}/secrets`); } catch (err) { panel.innerHTML = rmmErrorHtml(err.message, false); return; }
    const mayReveal = can("doku.secrets");
    const STATE = { current: ["ok", "aktuell"], previous: ["info", "früher"], pending: ["warn", "noch nicht bestätigt"] };
    const row = (s) => `<tr>
      <th scope="row" data-label="${s.kind === "bitlocker" ? "Laufwerk" : "Konto"}">${escapeHtml(s.label || "–")}${s.key_id ? `<div class="text-xs fw-normal muted mono">${escapeHtml(s.key_id)}</div>` : ""}</th>
      <td data-label="Status">${rmmStatusBadge(...(STATE[s.state] || ["info", s.state]))}</td>
      <td data-label="Seit">${escapeHtml(window.stackFormat.dateTime(s.confirmed_at || s.created_at))}</td>
      <td data-label="Wert">${mayReveal ? `<div class="input-with-actions"><input id="sec-${s.id}" type="${state.revealed[s.id] ? "text" : "password"}" class="mono" readonly value="${escapeHtml(state.revealed[s.id] || "••••••••••••")}" aria-label="Geheimnis">
        <button type="button" class="btn-icon" data-reveal="${s.id}" title="${state.revealed[s.id] ? "Verbergen" : "Anzeigen"}">${EYE_ICON}</button>
        <button type="button" class="btn-icon" data-copy="${s.id}" title="Kopieren">${COPY_ICON}</button></div>` : '<span class="muted">nur mit Recht auf Kennwörter</span>'}</td>
    </tr>`;
    const table = (kind, caption, rows) => rows.length ? `<div class="table-scroll"><table class="data-table is-compact is-cards">
      <caption class="sr-only">${caption}</caption>
      <thead><tr><th scope="col">${kind === "bitlocker" ? "Laufwerk" : "Konto"}</th><th scope="col">Status</th><th scope="col">Seit</th><th scope="col">Wert</th></tr></thead>
      <tbody>${rows.map(row).join("")}</tbody></table></div>` : "";
    const bl = r.items.filter((s) => s.kind === "bitlocker");
    const laps = r.items.filter((s) => s.kind === "laps");
    panel.innerHTML = `
      ${state.message ? `<div class="mb-3 callout" role="status">${escapeHtml(state.message)}</div>` : ""}
      <section class="card stack">
        <div class="toolbar"><h3 class="m-0">BitLocker-Wiederherstellung</h3><span class="spacer"></span>
          ${can("rmm.secrets.backup") ? `<button type="button" class="btn btn-ghost btn-sm" data-bl>Jetzt sichern</button>` : ""}</div>
        ${table("bitlocker", "BitLocker-Schlüssel", bl) || `<p class="m-0 muted">Noch nichts gesichert. Der Agent sendet die Schlüssel, sobald BitLocker aktiv ist und die Richtlinie es erlaubt (Standard: an).</p>`}
      </section>
      <section class="mt-4 card stack">
        <div class="toolbar"><h3 class="m-0">Lokales Admin-Kennwort (LAPS)</h3><span class="spacer"></span>
          ${can("rmm.secrets.backup") ? `<button type="button" class="btn btn-ghost btn-sm" data-laps>Jetzt neu setzen</button>` : ""}</div>
        ${table("laps", "LAPS-Kennwörter", laps) || `<p class="m-0 muted">Nicht eingerichtet. In der Richtlinie „Lokales Admin-Kennwort verwalten (LAPS)“ einschalten.</p>`}
      </section>
      <p class="hint">Jedes Anzeigen steht mit Name und Zeit im Verlauf des Geräts.</p>`;
    panel.querySelectorAll("[data-reveal]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.dataset.reveal;
      if (state.revealed[id]) { delete state.revealed[id]; return load(); }
      try { state.revealed[id] = (await api(`/api/device-secrets/${id}/reveal`, { method: "POST" })).secret; } catch (err) { state.message = err.message; }
      load();
    }));
    panel.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.dataset.copy;
      try {
        const secret = state.revealed[id] || (await api(`/api/device-secrets/${id}/reveal`, { method: "POST" })).secret;
        await navigator.clipboard.writeText(secret);
        b.title = "Kopiert";
      } catch (err) { state.message = err.message; load(); }
    }));
    panel.querySelector("[data-bl]")?.addEventListener("click", async () => {
      try { const c = await rmmRun(agent.id, "BITLOCKER_BACKUP", {}); state.message = c.status === "success" ? c.output : rmmFailureText(c); } catch (err) { state.message = err.message; }
      load();
    });
    panel.querySelector("[data-laps]")?.addEventListener("click", async () => {
      if (!await stackDialog.confirm("Das lokale Admin-Kennwort jetzt neu setzen? Das bisherige gilt danach nicht mehr.")) return;
      try { const c = await rmmRun(agent.id, "LAPS_ROTATE", {}, { rounds: 4 }); state.message = c.status === "success" ? c.output : rmmFailureText(c); } catch (err) { state.message = err.message; }
      state.revealed = {};
      load();
    });
  }
  load();
}

RMM_TOOLS.push(
  { key: "hardware", label: "Hardware", group: "System", perm: "rmm.view", render: renderHardwareTool },
  { key: "benutzer", label: "Benutzer", group: "System", perm: "rmm.view", render: renderUserTool },
  { key: "schluessel", label: "Schlüssel", group: "Zugriff", perm: "rmm.view", render: renderKeysTool },
);

// --- Schnellaktionen am Gerät (Auftrag doku-rmm 2026-09-29) --------------------------------------
//
// Direkt unter dem Gerätekopf (neben „Aufwecken“ und „Bearbeiten“) die häufigen Befehle. Welche
// davon gerade gehen, sagt der Server (GET /api/agents/:id/quick-actions, lib/quick-actions.js:
// Recht, Agent, Feature Flag, Richtlinie, Notaus) — angeboten wird nur das; was fehlt, steht mit
// Grund eingeklappt darunter. Werkzeuge öffnen den Reiter Werkzeuge beim passenden Werkzeug,
// Befehle laufen sofort (Neustart und Herunterfahren nur nach Rückfrage).
const QUICK_TOOL_KEYS = { terminal: "terminal", script: "skripte", services: "dienste", message: "benutzer", remote: "fernsteuerung" };

async function mountDeviceQuickActions(el, agent, openTool) {
  if (!el || !agent || agent.status === "revoked") return;
  let data;
  try { data = await api(`/api/agents/${agent.id}/quick-actions`); } catch { return; }
  const items = data.items || [];
  const ok = items.filter((i) => i.ok);
  const missing = items.filter((i) => !i.ok);
  if (!ok.length && !missing.length) return;
  const label = (i) => (i.danger ? `${i.label} …` : i.label);
  el.innerHTML = `<nav class="dev-quick" aria-label="Schnellaktionen">
      <span class="dev-quick-label">Schnellaktionen</span>
      ${ok.map((i) => `<button type="button" class="btn ${i.danger ? "btn-ghost" : "btn-secondary"} btn-sm" data-quick="${escapeHtml(i.key)}">${escapeHtml(label(i))}</button>`).join("")}
      ${ok.length ? "" : `<span class="text-sm muted">Gerade keine verfügbar.</span>`}
    </nav>
    ${missing.length ? `<details class="dev-hint-more"><summary>Nicht verfügbar (${missing.length}) — warum?</summary>
      <ul class="m-0 text-sm list-plain stack">${missing.map((i) => `<li><strong>${escapeHtml(i.label)}:</strong> ${escapeHtml(i.reason)}</li>`).join("")}</ul></details>` : ""}`;
  el.hidden = false;
  const host = agent.hostname || "dieses Gerät";
  const done = (out, text) => { if (!rmmHoldNotice(out)) stackDialog.notice(text); };
  const run = async (btn, fn) => {
    btn.disabled = true;
    try { await fn(); } catch (err) { stackDialog.error(err.message); }
    btn.disabled = false;
  };
  el.querySelectorAll("[data-quick]").forEach((btn) => btn.addEventListener("click", () => run(btn, async () => {
    const key = btn.dataset.quick;
    const item = items.find((i) => i.key === key);
    if (key === "remote" && item.installed) {
      // Fenster sofort öffnen (sonst blockiert der Browser das Popup), die Adresse folgt.
      const win = window.open("about:blank", "_blank");
      try {
        const s = await api(`/api/agents/${agent.id}/remote/session`, { method: "POST", body: JSON.stringify({ mode: "desktop" }) });
        if (win) { win.opener = null; win.location.href = s.url; } else window.location.href = s.url;
      } catch (err) { if (win) win.close(); throw err; }
      return;
    }
    if (QUICK_TOOL_KEYS[key]) { openTool(QUICK_TOOL_KEYS[key]); return; }
    if (key === "patchScan") {
      const out = await api(`/api/agents/${agent.id}/patches/scan`, { method: "POST" });
      done(out, "Suche nach Updates gestartet. Das Ergebnis steht in einigen Minuten unter Werkzeuge › Windows Update.");
    } else if (key === "reboot") {
      if (!await stackDialog.confirm(`„${host}“ jetzt neu starten?\n\nDer Rechner startet 30 Sekunden nach Empfang neu — ohne Rückfrage, nicht gespeicherte Arbeit geht verloren. Soll der Benutzer gefragt werden: Werkzeuge › Benutzer › Neustart anfragen.`, { title: "Neu starten", confirmLabel: "Neu starten", danger: true })) return;
      const out = await api(`/api/agents/${agent.id}/commands`, { method: "POST", body: JSON.stringify({ type: "REBOOT", params: {} }) });
      done(out, "Neustart eingereiht — der Rechner startet, sobald der Agent den Befehl abholt.");
    } else if (key === "shutdown") {
      if (!await stackDialog.confirm(`„${host}“ jetzt herunterfahren?\n\nDanach ist das Gerät aus und meldet sich nicht mehr. Wieder einschalten geht nur vor Ort oder mit „Aufwecken“ (Wake-on-LAN muss eingerichtet sein).`, { title: "Herunterfahren", confirmLabel: "Herunterfahren", danger: true })) return;
      const out = await api(`/api/agents/${agent.id}/commands`, { method: "POST", body: JSON.stringify({ type: "SHUTDOWN", params: {} }) });
      done(out, "Herunterfahren eingereiht — das Gerät schaltet ab, sobald der Agent den Befehl abholt.");
    }
  })));
}

// --- SNMP-Überwachung im Geräte-Überblick ----------------------------------------------------------------

const SNMP_PROFILES = { generic: "Allgemein (Name, Laufzeit)", printer: "Drucker (Verbrauchsmaterial)", ups: "USV (Batterie, Netz)", switch: "Switch (Ports)" };

async function mountDeviceSnmp(el, device) {
  if (!el) return;
  let s;
  try { s = await api(`/api/devices/${device.id}/snmp`); } catch { el.innerHTML = ""; return; }
  const t = s.target;
  const mayEdit = can("rmm.checks.edit");
  if (!t && !mayEdit) { el.innerHTML = ""; return; }
  const d = t && t.data ? t.data : {};
  const fresh = t && t.collected_at && Date.now() - new Date(t.collected_at).getTime() < 20 * 60000;
  const status = !t ? "" : !t.collected_at ? rmmStatusBadge("info", "noch kein Ergebnis") : !fresh ? rmmStatusBadge("warn", "veraltet") : t.ok ? rmmStatusBadge("ok", "antwortet") : rmmStatusBadge("danger", `keine Antwort${t.error ? `: ${t.error}` : ""}`);
  el.innerHTML = `
    <div class="stack">
      <div class="toolbar"><h3 class="m-0">SNMP-Überwachung</h3> ${status}<span class="spacer"></span>
        ${mayEdit ? `<button type="button" class="btn btn-ghost btn-sm" data-snmp-edit>${t ? "Bearbeiten" : "Einrichten"}</button>` : ""}</div>
      ${!t ? `<p class="m-0 muted">Drucker, USV und Switches lassen sich über einen Agenten am Standort per SNMP überwachen (Toner, Batterie, Ports). Alarme dazu unter RMM → Checks (Typen „SNMP …“, „Drucker …“, „USV …“).</p>` : `
      <p class="m-0 muted">${escapeHtml(t.host)} · ${escapeHtml(SNMP_PROFILES[t.profile] || t.profile)} · abgefragt von ${escapeHtml(t.poller_hostname || "–")}${t.collected_at ? ` · Stand ${escapeHtml(window.stackFormat.dateTime(t.collected_at))}` : ""}${t.enabled ? "" : " · pausiert"}</p>
      ${d.sysName || d.sysDescr ? `<p class="m-0">${escapeHtml(d.sysName || "")}${d.uptimeSec != null ? ` · läuft seit ${escapeHtml(fmtUptime(d.uptimeSec))}` : ""}<br><span class="text-xs muted">${escapeHtml(d.sysDescr || "")}</span></p>` : ""}
      ${Array.isArray(d.supplies) && d.supplies.length ? `<ul class="run-list">${d.supplies.map((x) => `<li>${escapeHtml(x.name)}: ${x.percent == null ? "–" : `${rmmStatusBadge(x.percent < 10 ? "danger" : x.percent < 25 ? "warn" : "ok", `${x.percent} %`)}`}</li>`).join("")}</ul>` : ""}
      ${d.ups ? `<p class="m-0">${d.ups.onBattery ? rmmStatusBadge("danger", "auf Batterie") : rmmStatusBadge("ok", "Netzbetrieb")} ${d.ups.chargePercent != null ? `Ladung ${escapeHtml(String(d.ups.chargePercent))} %` : ""}${d.ups.minutesLeft != null ? ` · Restlaufzeit ${escapeHtml(String(d.ups.minutesLeft))} min` : ""}${d.ups.batteryLow ? ` ${rmmStatusBadge("warn", "Batterie schwach")}` : ""}</p>` : ""}
      ${Array.isArray(d.interfaces) && d.interfaces.length ? `<details><summary>${d.interfaces.filter((i) => i.operUp).length} von ${d.interfaces.length} Ports verbunden</summary>
        <ul class="run-list">${d.interfaces.map((i) => `<li>${escapeHtml(i.name)}: ${i.operUp ? rmmStatusBadge("ok", "verbunden") : i.adminUp ? rmmStatusBadge("warn", "keine Verbindung") : rmmStatusBadge("info", "abgeschaltet")}</li>`).join("")}</ul></details>` : ""}`}
    </div>`;
  el.querySelector("[data-snmp-edit]")?.addEventListener("click", async () => {
    const saved = await rmmDialog(`
      <h2>SNMP-Überwachung</h2>
      <form id="snmp-form" class="stack">
        <div class="field"><label for="snmp-host">Adresse</label><input id="snmp-host" class="mono" required maxlength="253" value="${escapeHtml(t ? t.host : s.defaultHost)}"></div>
        <div class="field"><label for="snmp-profile">Profil</label><select id="snmp-profile">${Object.entries(SNMP_PROFILES).map(([k, l]) => `<option value="${k}" ${(t ? t.profile : "generic") === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="field"><label for="snmp-community">Community (SNMP v2c)${t ? " — leer lassen zum Behalten" : ""}</label>
          <div class="input-with-actions"><input id="snmp-community" type="password" class="mono" autocomplete="off" maxlength="64">
            <button type="button" class="btn-icon pw-reveal-btn" data-target="snmp-community" title="Anzeigen">${EYE_ICON}</button>
            <button type="button" class="btn-icon pw-copy-btn" data-target="snmp-community" title="Kopieren">${COPY_ICON}</button></div></div>
        <div class="field"><label for="snmp-poller">Abgefragt von (Agent am Standort, ab Version 2.6)</label><select id="snmp-poller">
          ${s.pollers.map((p) => `<option value="${p.id}" ${t && t.poller_agent_id === p.id ? "selected" : ""}>${escapeHtml(p.hostname)}${p.location_id === device.location_id ? "" : " (anderer Standort)"}</option>`).join("")}</select></div>
        <label class="check"><input type="checkbox" id="snmp-enabled" ${!t || t.enabled ? "checked" : ""}> Überwachung aktiv</label>
        <p class="m-0 hint">SNMP v2c schickt die Community unverschlüsselt im LAN — nur eine Lese-Community verwenden.</p>
        <p class="form-error" role="alert" hidden></p>
        <div class="cluster"><button type="submit" class="btn btn-primary">Speichern</button>
          ${t ? `<button type="button" class="btn btn-ghost" data-snmp-del>Entfernen</button>` : ""}
          <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "snmp-form", async (form) => {
      try {
        await api(`/api/devices/${device.id}/snmp`, { method: "PUT", body: JSON.stringify({
          host: form.querySelector("#snmp-host").value.trim(), profile: form.querySelector("#snmp-profile").value,
          community: form.querySelector("#snmp-community").value, pollerAgentId: Number(form.querySelector("#snmp-poller").value),
          enabled: form.querySelector("#snmp-enabled").checked,
        }) });
        return true;
      } catch (err) {
        const e = form.querySelector(".form-error");
        e.textContent = err.message;
        e.hidden = false;
        return undefined;
      }
    }, (form) => {
      wirePasswordInputs(form);
      form.querySelector("[data-snmp-del]")?.addEventListener("click", async () => {
        if (!await stackDialog.confirm("SNMP-Überwachung für dieses Gerät entfernen?")) return;
        try { await api(`/api/devices/${device.id}/snmp`, { method: "DELETE" }); closeDialog(); mountDeviceSnmp(el, device); } catch (err) { stackDialog.error(err.message); }
      });
    });
    if (saved) mountDeviceSnmp(el, device);
  });
}

// --- #/rmm/software: Katalog | Bestand | Schwachstellen -------------------------------------------------

let rmmSoftwareTab = "katalog";

async function renderRmmSoftware() {
  const view = document.getElementById("view");
  if (rmmSoftwareTab === "katalog") {
    await renderRmmSoftwareCatalog();
  } else {
    view.innerHTML = `<div class="view-header"><div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Software</h1></div></div><div id="sw-body"></div>`;
    setHeaderPath("Software");
    const body = view.querySelector("#sw-body");
    if (rmmSoftwareTab === "bestand") await renderSoftwareInventory(body);
    else await renderVulnerabilities(body);
  }
  // Reiter über den Kopf der jeweiligen Ansicht legen.
  const header = view.querySelector(".view-header");
  if (!header) return;
  const tabs = document.createElement("div");
  tabs.className = "tabs";
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Software");
  tabs.innerHTML = [["katalog", "Katalog"], ["bestand", "Bestand"], ["schwachstellen", "Schwachstellen"]]
    .map(([k, l]) => `<button type="button" role="tab" class="tab-btn" id="swtab-${k}" data-swtab="${k}" aria-selected="${rmmSoftwareTab === k}">${l}</button>`).join("");
  header.after(tabs);
  window.wireTablist(tabs, (tab) => {
    rmmSoftwareTab = tab.dataset.swtab;
    renderRmmSoftware().then(() => document.getElementById(`swtab-${rmmSoftwareTab}`)?.focus());
  });
}

async function renderSoftwareInventory(body, q = "") {
  body.innerHTML = loadingHtml("Lädt Bestand …");
  const r = await api(`/api/rmm/software-inventory?q=${encodeURIComponent(q)}`);
  body.innerHTML = `
    <section class="mt-4 card stack">
      <div class="toolbar">
        <input type="search" class="tool-search" aria-label="Programme suchen" placeholder="Programm oder Hersteller" value="${escapeHtml(q)}">
        <span class="spacer"></span>
        <span class="text-sm muted">${r.items.length} Programme · Liste von ${r.scanned} von ${r.total} Geräten (täglich aktualisiert)</span>
      </div>
      ${r.items.length ? `<div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Softwarebestand über alle Geräte</caption>
        <thead><tr><th scope="col">Programm</th><th scope="col" class="num">Geräte</th><th scope="col">Versionen</th><th scope="col">Schwachstellen</th></tr></thead>
        <tbody>${r.items.map((s) => `<tr>
          <th scope="row" data-label="Programm"><button type="button" class="btn btn-ghost btn-sm" data-detail="${escapeHtml(s.name_key)}">${escapeHtml(s.name)}</button><div class="text-xs fw-normal muted">${escapeHtml(s.publisher || "")}</div></th>
          <td data-label="Geräte" class="num">${s.devices}</td>
          <td data-label="Versionen" class="text-xs mono">${escapeHtml((s.versions || []).filter(Boolean).slice(0, 6).join(", "))}${(s.versions || []).length > 6 ? " …" : ""}</td>
          <td data-label="Schwachstellen">${s.cves ? rmmStatusBadge("danger", `${s.cves} möglich`) : s.cpe_status === "mapped" ? rmmStatusBadge("ok", "keine bekannt") : '<span class="muted">nicht zugeordnet</span>'}</td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 muted">Noch keine Programmlisten. Agenten ab 2.5 melden sie einmal am Tag.</p>`}
    </section>`;
  const search = body.querySelector(".tool-search");
  let timer;
  search.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => renderSoftwareInventory(body, search.value).then(() => { const s = body.querySelector(".tool-search"); s.focus(); s.setSelectionRange(s.value.length, s.value.length); }), 300); });
  body.querySelectorAll("[data-detail]").forEach((b) => b.addEventListener("click", () => showSoftwareDetail(b.dataset.detail)));
}

async function showSoftwareDetail(key) {
  const d = await api(`/api/rmm/software-inventory/detail?key=${encodeURIComponent(key)}`);
  const byVersion = {};
  for (const c of d.cves) (byVersion[c.version] ||= []).push(c);
  await rmmDialog(`
    <h2>${escapeHtml(d.devices[0]?.name || key)}</h2>
    <form id="swd-form" class="stack">
      <p class="m-0 muted">Zuordnung für den Schwachstellenabgleich: ${d.cpe && d.cpe.status === "mapped" ? `<span class="mono">${escapeHtml(d.cpe.vendor)}:${escapeHtml(d.cpe.product)}</span>${d.cpe.manual ? " (von Hand)" : ""}` : d.cpe && d.cpe.status === "ignored" ? "ausgeschlossen" : "keine"}</p>
      ${can("rmm.software.catalog") ? `<div class="items-end cluster">
        <div class="field"><label for="swd-vendor">Hersteller (CPE)</label><input id="swd-vendor" class="mono" value="${escapeHtml(d.cpe?.vendor || "")}"></div>
        <div class="field"><label for="swd-product">Produkt (CPE)</label><input id="swd-product" class="mono" value="${escapeHtml(d.cpe?.product || "")}"></div>
        <button type="button" class="btn btn-ghost btn-sm" data-map>Zuordnen</button>
        <button type="button" class="btn btn-ghost btn-sm" data-ignore>Ausschließen</button></div>` : ""}
      <div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Geräte mit diesem Programm</caption>
        <thead><tr><th scope="col">Gerät</th><th scope="col">Kunde</th><th scope="col">Version</th><th scope="col">Schwachstellen</th></tr></thead>
        <tbody>${d.devices.map((x) => `<tr>
          <th scope="row" data-label="Gerät">${x.general_device_id ? `<a href="#/kunden/${x.customer_id}/geraete/${x.general_device_id}">${escapeHtml(x.hostname)}</a>` : escapeHtml(x.hostname)}</th>
          <td data-label="Kunde">${escapeHtml(x.customer_name)}</td>
          <td data-label="Version" class="mono">${escapeHtml(x.version || "–")}</td>
          <td data-label="Schwachstellen">${(byVersion[x.version] || []).length ? rmmStatusBadge((byVersion[x.version] || []).some((c) => c.kev) ? "danger" : "warn", `${byVersion[x.version].length}${byVersion[x.version].some((c) => c.kev) ? ", davon ausgenutzt" : ""}`) : "–"}</td>
        </tr>`).join("")}</tbody></table></div>
      ${d.cves.length ? `<h3 class="mb-0">Mögliche Schwachstellen</h3><ul class="run-list">${d.cves.slice(0, 40).map((c) => `<li><span class="mono">${escapeHtml(c.cve_id)}</span> · ${escapeHtml(c.version)} · CVSS ${c.cvss ?? "–"}${c.kev ? ` ${rmmStatusBadge("danger", "wird ausgenutzt")}` : ""}<div class="text-xs muted">${escapeHtml(c.summary)}</div></li>`).join("")}</ul>` : ""}
      <div class="cluster"><button type="button" class="btn btn-ghost" data-cancel>Schließen</button></div>
    </form>`, "swd-form", () => null, (form) => {
    const save = async (ignore) => {
      try {
        await api("/api/rmm/software-cpe", { method: "PUT", body: JSON.stringify({ key, ignore, vendor: form.querySelector("#swd-vendor").value.trim().toLowerCase(), product: form.querySelector("#swd-product").value.trim().toLowerCase() }) });
        stackDialog.notice(ignore ? "Ausgeschlossen." : "Zugeordnet — die Versionen werden beim nächsten Abgleich (spätestens in 2 Stunden) geprüft.");
      } catch (err) { stackDialog.error(err.message); }
    };
    form.querySelector("[data-map]")?.addEventListener("click", () => save(false));
    form.querySelector("[data-ignore]")?.addEventListener("click", () => save(true));
  });
}

async function renderVulnerabilities(body) {
  body.innerHTML = loadingHtml("Lädt Schwachstellen …");
  const r = await api("/api/rmm/vulnerabilities");
  body.innerHTML = `
    <section class="mt-4 card stack">
      <p class="m-0">Abgleich der installierten Programme mit der National Vulnerability Database (NIST) und der CISA-Liste bekannt ausgenutzter Lücken.
        Es ist ein Namens- und Versionsabgleich, kein Scan — „möglich“ heißt: prüfen und aktualisieren. Falsche Zuordnungen im Reiter „Bestand“ ausschließen.</p>
      <p class="m-0 text-sm muted">${r.mapped} Programme zugeordnet · ${r.checked} Versionen geprüft${r.last_check ? ` · zuletzt ${escapeHtml(window.stackFormat.dateTime(r.last_check))}` : " · der erste Abgleich läuft nach und nach (Ratenlimit der NVD)"}</p>
    </section>
    ${r.items.length ? `<section class="mt-4 card"><div class="table-scroll"><table class="data-table is-compact is-cards">
      <caption class="sr-only">Mögliche Schwachstellen</caption>
      <thead><tr><th scope="col">CVE</th><th scope="col">Programm</th><th scope="col" class="num">CVSS</th><th scope="col">Lage</th><th scope="col" class="num">Geräte</th></tr></thead>
      <tbody>${r.items.map((v) => `<tr>
        <th scope="row" data-label="CVE"><span class="mono">${escapeHtml(v.cve_id)}</span><div class="text-xs fw-normal muted">${escapeHtml((v.summary || "").slice(0, 160))}</div></th>
        <td data-label="Programm"><button type="button" class="btn btn-ghost btn-sm" data-detail="${escapeHtml(v.name_key)}">${escapeHtml(v.name)}</button> <span class="text-xs mono muted">${escapeHtml(v.version)}</span></td>
        <td data-label="CVSS" class="num">${v.cvss ?? "–"}</td>
        <td data-label="Lage">${v.kev ? rmmStatusBadge("danger", "wird ausgenutzt") : v.cvss >= 9 ? rmmStatusBadge("danger", "kritisch") : v.cvss >= 7 ? rmmStatusBadge("warn", "hoch") : rmmStatusBadge("info", "mittel/niedrig")}</td>
        <td data-label="Geräte" class="num">${v.devices}</td>
      </tr>`).join("")}</tbody></table></div></section>` : `<div class="mt-4 empty-state"><h2>Keine bekannten Schwachstellen</h2><p>Oder der Abgleich ist noch nicht durch — er arbeitet sich alle zwei Stunden ein Stück weiter.</p></div>`}`;
  body.querySelectorAll("[data-detail]").forEach((b) => b.addEventListener("click", () => showSoftwareDetail(b.dataset.detail)));
}
