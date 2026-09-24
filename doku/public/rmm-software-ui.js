// Software, Netzwerk und Compliance-Bericht (Masterplan Kap. 21, 95, 106–112; Agent-Ausbau Runde F).
//
// Geladen nach rmm-tools-ui.js (rmmRun, rmmDialog, rmmStatusBadge, rmmErrorHtml, rmmFailureText,
// RMM_TOOLS, RMM_ICON_REFRESH) und app.js (api, escapeHtml, can, loadingHtml, EYE_ICON, COPY_ICON,
// wirePasswordInputs, toolsMenuHtml). Der Monatsbericht-Knopf im Compliance-Bericht ruft
// openMonthlyReportDialog() aus rmm-monthly-report-ui.js auf — erst zur Laufzeit (Klick), die
// Ladereihenfolge der beiden Dateien untereinander ist also nur Ordnung, keine Bedingung.
"use strict";

// Auf einen Job-Befehl warten (Installation dauert Minuten): ein paar Runden, dann aufgeben und
// sagen, wo das Ergebnis später steht.
async function rmmFollow(commandId, rounds = 6) {
  let c = await api(`/api/commands/${commandId}?wait=25`);
  for (let i = 1; i < rounds && !c.done; i++) c = await api(`/api/commands/${commandId}?wait=25`);
  return c;
}

function fmtInstallDate(v) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v || "");
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "–";
}

// --- Software am Gerät --------------------------------------------------------------------------

function renderSoftwareTool(panel, agent) {
  const state = { items: null, winget: false, filter: "", upgrades: null, upgradesBusy: false, message: "" };
  const mayInstall = can("rmm.software.install");

  async function load() {
    panel.innerHTML = loadingHtml("Lädt Programme …");
    try {
      const c = await rmmRun(agent.id, "SOFTWARE_LIST", {}, {
        onWaiting: () => { panel.innerHTML = `<p class="muted" role="status">Warte auf den Agenten …</p>`; },
      });
      if (c.status !== "success" || !c.result) {
        panel.innerHTML = rmmErrorHtml(rmmFailureText(c));
        panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
        return;
      }
      state.items = c.result.software || [];
      state.winget = Boolean(c.result.winget);
      draw();
    } catch (err) {
      panel.innerHTML = rmmErrorHtml(err.message);
      panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
    }
  }

  function upgradesHtml() {
    if (state.upgradesBusy) return `<p class="muted" role="status">WinGet sucht nach Aktualisierungen … (bis zu einer Minute)</p>`;
    if (!state.upgrades) return "";
    if (!state.upgrades.length) return `<p class="muted" style="margin:0;">${rmmStatusBadge("ok", "alles aktuell")} WinGet kennt keine neueren Versionen.</p>`;
    return `
      <div class="toolbar"><strong>${state.upgrades.length} Aktualisierungen verfügbar</strong><span class="spacer"></span>
        ${mayInstall ? `<button type="button" class="btn btn-ghost btn-sm" data-upgrade="--all">Alle aktualisieren</button>` : ""}</div>
      <div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Verfügbare Aktualisierungen</caption>
        <thead><tr><th scope="col">Programm</th><th scope="col">Installiert</th><th scope="col">Verfügbar</th>${mayInstall ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>${state.upgrades.map((u) => `<tr>
          <th scope="row" data-label="Programm">${escapeHtml(u.name)}<div class="muted mono" style="font-size:var(--fs-xs); font-weight:normal;">${escapeHtml(u.id)}</div></th>
          <td data-label="Installiert" class="mono">${escapeHtml(u.version)}</td>
          <td data-label="Verfügbar" class="mono">${escapeHtml(u.available)}</td>
          ${mayInstall ? `<td data-label="Aktionen"><div class="cluster">
            <button type="button" class="btn btn-ghost btn-sm" data-upgrade="${escapeHtml(u.id)}">Aktualisieren</button>
            <button type="button" class="btn btn-ghost btn-sm" data-uninstall="${escapeHtml(u.id)}" data-name="${escapeHtml(u.name)}">Entfernen</button></div></td>` : ""}
        </tr>`).join("")}</tbody>
      </table></div>`;
  }

  function draw() {
    const q = state.filter.trim().toLowerCase();
    const list = state.items.filter((s) => !q || `${s.name} ${s.publisher}`.toLowerCase().includes(q));
    panel.innerHTML = `
      ${state.message ? `<div class="callout" role="status" style="margin-bottom:var(--space-3);">${escapeHtml(state.message)}</div>` : ""}
      ${!state.winget ? `<div class="callout callout-warn" style="margin-bottom:var(--space-3);">WinGet ist auf diesem Gerät nicht verfügbar (ältere Windows-Server- oder LTSC-Versionen). Die Liste der Programme geht trotzdem; installieren und aktualisieren nicht.</div>` : ""}
      <section class="card stack" style="margin-bottom:var(--space-4);">
        <div class="toolbar">
          <strong>Aktualisierungen</strong><span class="spacer"></span>
          ${state.winget ? `<button type="button" class="btn btn-ghost btn-sm" data-check-upgrades ${state.upgradesBusy ? "disabled" : ""}>${RMM_ICON_REFRESH} Prüfen</button>` : ""}
          ${state.winget && mayInstall ? `<button type="button" class="btn btn-primary btn-sm" data-catalog>Aus Katalog installieren …</button>` : ""}
        </div>
        <div data-upgrades>${upgradesHtml() || `<p class="muted" style="margin:0;">Noch nicht geprüft.</p>`}</div>
      </section>
      <div class="toolbar">
        <input type="search" class="tool-search" aria-label="Programme durchsuchen" placeholder="Programm suchen" value="${escapeHtml(state.filter)}">
        <span class="spacer"></span>
        <span class="muted" style="font-size:var(--fs-sm);">${list.length} von ${state.items.length}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-reload>${RMM_ICON_REFRESH} Aktualisieren</button>
      </div>
      <div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Installierte Programme</caption>
        <thead><tr><th scope="col">Programm</th><th scope="col">Version</th><th scope="col">Herausgeber</th><th scope="col">Installiert am</th><th scope="col" class="num">Größe</th></tr></thead>
        <tbody>${list.map((s) => `<tr>
          <th scope="row" data-label="Programm">${escapeHtml(s.name)}${s.arch === "x86" ? ' <span class="muted" style="font-size:var(--fs-xs); font-weight:normal;">32 Bit</span>' : ""}</th>
          <td data-label="Version" class="mono">${escapeHtml(s.version || "–")}</td>
          <td data-label="Herausgeber">${escapeHtml(s.publisher || "–")}</td>
          <td data-label="Installiert am">${fmtInstallDate(s.installDate)}</td>
          <td data-label="Größe" class="num">${s.sizeMb ? `${escapeHtml(String(s.sizeMb))} MB` : "–"}</td>
        </tr>`).join("")}</tbody>
      </table></div>
      ${list.length === 0 ? `<p class="muted">Kein Programm passt zur Suche.</p>` : ""}`;

    const search = panel.querySelector(".tool-search");
    search.addEventListener("input", () => {
      state.filter = search.value;
      const pos = search.selectionStart;
      draw();
      const again = panel.querySelector(".tool-search");
      again.focus();
      again.setSelectionRange(pos, pos);
    });
    panel.querySelector("[data-reload]").addEventListener("click", load);
    panel.querySelector("[data-check-upgrades]")?.addEventListener("click", checkUpgrades);
    panel.querySelector("[data-catalog]")?.addEventListener("click", installFromCatalog);
    panel.querySelectorAll("[data-upgrade]").forEach((b) => b.addEventListener("click", () => runPackage("WINGET_UPGRADE", b.dataset.upgrade, b.dataset.upgrade === "--all" ? "alle Programme" : b.dataset.upgrade)));
    panel.querySelectorAll("[data-uninstall]").forEach((b) => b.addEventListener("click", async () => {
      if (!await stackDialog.confirm(`„${b.dataset.name}" von diesem Gerät entfernen?`)) return;
      runPackage("WINGET_UNINSTALL", b.dataset.uninstall, b.dataset.name);
    }));
  }

  async function checkUpgrades() {
    state.upgradesBusy = true;
    draw();
    try {
      const c = await rmmRun(agent.id, "SOFTWARE_UPGRADES", {}, { rounds: 4 });
      state.upgrades = c.status === "success" && c.result ? c.result.upgrades || [] : null;
      state.message = c.status === "success" ? "" : rmmFailureText(c);
    } catch (err) {
      state.message = err.message;
    }
    state.upgradesBusy = false;
    draw();
  }

  // Aktualisieren/Entfernen: ein Job auf dem Gerät. Das Ergebnis kommt, wenn WinGet fertig ist.
  async function runPackage(type, packageId, label) {
    state.message = `${type === "WINGET_UNINSTALL" ? "Entfernen" : "Aktualisieren"} von ${label} läuft …`;
    draw();
    try {
      const c = await rmmRun(agent.id, type, { packageId }, { rounds: 6 });
      state.message = c.status === "success" ? `${label}: erledigt.` : `${label}: ${rmmFailureText(c)}`;
      if (c.status === "success") { state.upgrades = null; }
    } catch (err) {
      state.message = err.message;
    }
    draw();
  }

  async function installFromCatalog() {
    let items;
    try {
      items = (await api(`/api/rmm/software-catalog?customer=${agent.customer_id}`)).items;
    } catch (err) {
      stackDialog.error(err.message);
      return;
    }
    const choice = await rmmDialog(`
      <h2>Aus Softwarekatalog installieren</h2>
      <form id="swcat-form" class="stack">
        ${items.length ? `<div class="field"><label for="swcat-select">Paket</label><select id="swcat-select">
          ${items.map((k) => `<option value="${k.id}">${escapeHtml(k.name)} — ${escapeHtml(k.winget_id)}${k.version ? ` ${escapeHtml(k.version)}` : ""}${k.customer_name ? ` (nur ${escapeHtml(k.customer_name)})` : ""}</option>`).join("")}
        </select></div>
        <p class="hint" style="margin:0;">WinGet installiert still für alle Benutzer. Die Geräterichtlinie muss „Software installieren/entfernen" erlauben.</p>`
        : `<p>Der Katalog ist leer.${can("rmm.software.catalog") ? ` <a href="#/rmm/software">Pakete aufnehmen</a>` : ""}</p>`}
        <div class="cluster">${items.length ? `<button type="submit" class="btn btn-primary">Installieren</button>` : ""}<button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "swcat-form", (form) => Number(form.querySelector("#swcat-select")?.value) || null);
    if (!choice) return;
    const entry = items.find((k) => k.id === choice);
    state.message = `Installation von ${entry.name} läuft …`;
    draw();
    try {
      const out = await api(`/api/agents/${agent.id}/software/install`, { method: "POST", body: JSON.stringify({ catalogId: choice }) });
      const c = await rmmFollow(out.id);
      state.message = c.status === "success" ? `${entry.name}: installiert.`
        : c.done ? `${entry.name}: ${rmmFailureText(c)}` : `${entry.name}: läuft noch — das Ergebnis steht später im Befehlsverlauf des Geräts.`;
      if (c.status === "success") { load(); return; }
    } catch (err) {
      state.message = err.message;
    }
    draw();
  }

  load();
}

// --- Netzwerk am Standort (Wake-on-LAN, Netzwerksuche) --------------------------------------------

function renderNetworkTool(panel, agent) {
  const state = { onlyUnknown: false, busy: false, message: "" };

  async function load() {
    panel.innerHTML = loadingHtml("Lädt …");
    let wake, scan;
    try {
      [wake, scan] = await Promise.all([api(`/api/agents/${agent.id}/wake`), api(`/api/agents/${agent.id}/network-scan`)]);
    } catch (err) {
      panel.innerHTML = rmmErrorHtml(err.message, false);
      return;
    }
    draw(wake, scan);
  }

  function scanTable(scan) {
    const all = scan.devices || [];
    const list = state.onlyUnknown ? all.filter((d) => !d.known) : all;
    const unknown = all.filter((d) => !d.known).length;
    return `
      <div class="toolbar">
        <span>${escapeHtml(scan.network)} · ${all.length} Geräte · Stand ${escapeHtml(new Date(scan.created_at).toLocaleString("de-DE"))}</span>
        <span class="spacer"></span>
        <div class="chips" role="group" aria-label="Filter">
          <button type="button" class="chip" data-only="0" aria-pressed="${!state.onlyUnknown}">Alle<span class="chip-count">${all.length}</span></button>
          <button type="button" class="chip" data-only="1" aria-pressed="${state.onlyUnknown}">Nicht dokumentiert<span class="chip-count">${unknown}</span></button>
        </div>
      </div>
      <div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Gefundene Geräte</caption>
        <thead><tr><th scope="col">Adresse</th><th scope="col">MAC</th><th scope="col">Name</th><th scope="col">SNMP</th><th scope="col">Doku</th></tr></thead>
        <tbody>${list.map((d) => `<tr>
          <th scope="row" data-label="Adresse" class="mono">${escapeHtml(d.ip)}${d.ping ? "" : ' <span class="muted" style="font-size:var(--fs-xs); font-weight:normal;">(kein Ping)</span>'}</th>
          <td data-label="MAC"><span class="mono">${escapeHtml(d.mac || "–")}</span>${d.vendor ? `<div class="muted" style="font-size:var(--fs-xs);">${escapeHtml(d.vendor)}</div>` : ""}</td>
          <td data-label="Name">${escapeHtml(d.name || "–")}</td>
          <td data-label="SNMP">${d.snmpName || d.snmpDescr ? `${escapeHtml(d.snmpName)}<div class="muted" style="font-size:var(--fs-xs);">${escapeHtml((d.snmpDescr || "").slice(0, 120))}</div>` : "–"}</td>
          <td data-label="Doku">${d.known
            ? `${rmmStatusBadge("ok", d.known.kind === "agent" ? "Agent" : "dokumentiert")} ${d.known.kind === "device"
              ? `<a href="#/kunden/${agent.customer_id}/geraete/${d.known.id}">${escapeHtml(d.known.name)}</a>` : escapeHtml(d.known.name)}`
            : `${rmmStatusBadge("warn", "nicht dokumentiert")}${meState.canWrite ? ` <button type="button" class="btn btn-ghost btn-sm" data-adopt="${escapeHtml(d.ip)}">Übernehmen …</button>` : ""}`}</td>
        </tr>`).join("")}</tbody>
      </table></div>`;
  }

  function draw(wake, scan) {
    const mayWake = can("rmm.power.wake");
    const mayScan = can("rmm.network.scan");
    const last = scan.lastCommand;
    const running = last && ["queued", "delivered", "running"].includes(last.status);
    panel.innerHTML = `
      ${state.message ? `<div class="callout" role="status" style="margin-bottom:var(--space-3);">${escapeHtml(state.message)}</div>` : ""}
      <section class="card stack">
        <div class="toolbar">
          <div><strong>Aufwecken (Wake-on-LAN)</strong>
            <div class="muted" style="font-size:var(--fs-sm);">MAC ${escapeHtml(wake.mac || "unbekannt")} · ${wake.relay
              ? `weckt über ${escapeHtml(wake.relay.hostname)}` : "kein anderer Agent an diesem Standort online"}</div></div>
          <span class="spacer"></span>
          ${mayWake ? `<button type="button" class="btn btn-ghost btn-sm" data-wake ${wake.relay && wake.mac ? "" : "disabled"}>Aufwecken</button>` : ""}
        </div>
        <p class="hint" style="margin:0;">Ein ausgeschaltetes Gerät kann keinen Auftrag abholen. Ein anderer Agent im selben Netz schickt das Weck-Paket; im BIOS und an der Netzwerkkarte muss Wake-on-LAN an sein.</p>
      </section>
      <section class="card stack" style="margin-top:var(--space-4);">
        <div class="toolbar"><strong>Netzwerksuche von diesem Gerät aus</strong></div>
        ${mayScan ? `<form data-scan class="cluster" style="align-items:flex-end;">
          <div class="field"><label for="scan-cidr">Netz</label><input id="scan-cidr" class="mono" placeholder="eigenes Netz" pattern="(\\d{1,3}\\.){3}\\d{1,3}/(2[2-9]|30)" title="z. B. 192.168.1.0/24 (/22 bis /30)"></div>
          <div class="field"><label for="scan-community">SNMP-Community (optional)</label>
            <div class="input-with-actions"><input id="scan-community" type="password" class="mono" autocomplete="off" maxlength="64">
              <button type="button" class="btn-icon pw-reveal-btn" data-target="scan-community" title="Anzeigen">${EYE_ICON}</button>
              <button type="button" class="btn-icon pw-copy-btn" data-target="scan-community" title="Kopieren">${COPY_ICON}</button></div></div>
          <button type="submit" class="btn btn-primary btn-sm" ${running || state.busy ? "disabled" : ""}>Suchen</button>
        </form>` : ""}
        ${running || state.busy ? `<p class="muted" role="status" style="margin:0;">Suche läuft … (bei einem /24 etwa eine Minute)</p>` : ""}
        ${last && last.status === "failed" && !state.busy ? rmmErrorHtml("Letzte Suche fehlgeschlagen.", false) : ""}
        ${scan.scan ? scanTable(scan.scan) : `<p class="muted" style="margin:0;">Noch keine Suche.</p>`}
        <p class="hint" style="margin:0;">Gefundene Geräte werden nicht automatisch in die Doku übernommen. Abgeglichen wird über MAC-Adresse, sonst IP.
          SNMP v2c schickt die Community unverschlüsselt an jedes Gerät im Netz — nur eine reine Lese-Community verwenden.</p>
      </section>`;
    if (mayScan) wirePasswordInputs(panel);
    panel.querySelectorAll("[data-only]").forEach((b) => b.addEventListener("click", () => { state.onlyUnknown = b.dataset.only === "1"; draw(wake, scan); }));
    panel.querySelectorAll("[data-adopt]").forEach((b) => b.addEventListener("click", async () => {
      const d = scan.scan.devices.find((x) => x.ip === b.dataset.adopt);
      if (await adoptScannedDevice(agent, d, scan.scan)) load();
    }));
    panel.querySelector("[data-wake]")?.addEventListener("click", async () => {
      try {
        const out = await api(`/api/agents/${agent.id}/wake`, { method: "POST" });
        const c = await rmmFollow(out.id, 2);
        state.message = c.status === "success" ? `Weckruf über ${out.relay.hostname} gesendet. Das Gerät meldet sich in ein bis zwei Minuten.` : rmmFailureText(c);
      } catch (err) {
        state.message = err.message;
      }
      draw(wake, scan);
    });
    panel.querySelector("[data-scan]")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const cidr = panel.querySelector("#scan-cidr").value.trim();
      const community = panel.querySelector("#scan-community").value;
      state.busy = true;
      state.message = "";
      draw(wake, scan);
      try {
        const out = await api(`/api/agents/${agent.id}/network-scan`, { method: "POST", body: JSON.stringify({ cidr, community }) });
        const c = await rmmFollow(out.id, 8);
        if (!c.done) state.message = "Die Suche läuft noch — später erneut öffnen.";
        else if (c.status !== "success") state.message = rmmFailureText(c);
      } catch (err) {
        state.message = err.message;
      }
      state.busy = false;
      load();
    });
  }

  load();
}

RMM_TOOLS.push(
  { key: "software", label: "Software", group: "System", perm: "rmm.software.read", render: renderSoftwareTool },
  { key: "netzwerk", label: "Netzwerk", group: "System", perm: "rmm.view", render: renderNetworkTool },
);

// --- Softwarekatalog (#/rmm/software) -------------------------------------------------------------

async function renderRmmSoftwareCatalog() {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Softwarekatalog …");
  const [data, customers] = await Promise.all([
    api("/api/rmm/software-catalog"),
    api("/api/customers").then((r) => r.customers).catch(() => []),
  ]);
  setHeaderPath("Softwarekatalog");
  const mayEdit = can("rmm.software.catalog");
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Softwarekatalog</h1></div>
      ${mayEdit ? `<div class="cluster"><button type="button" class="btn btn-primary" data-new>Paket aufnehmen</button></div>` : ""}
    </div>
    <section class="card stack">
      <p style="margin:0;">Welche Programme sich mit einem Klick auf Geräte verteilen lassen (über WinGet). Nur was hier steht, kann installiert werden;
        Aktualisieren und Entfernen gehen für alles, was WinGet auf dem Gerät kennt. Zusätzlich muss die <a href="#/rmm/richtlinien">Richtlinie</a>
        „Software installieren/entfernen" für das Gerät erlauben. Paket-IDs findet man mit <span class="mono">winget search</span> oder auf winget.run.</p>
    </section>
    ${data.items.length === 0 ? `<div class="empty-state" style="margin-top:var(--space-4);"><h2>Noch leer</h2><p>Typische erste Pakete: Mozilla.Firefox, Google.Chrome, 7zip.7zip, Adobe.Acrobat.Reader.64-bit, Notepad++.Notepad++.</p></div>` : `
    <section class="card" style="margin-top:var(--space-4);"><div class="table-scroll">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Softwarekatalog</caption>
        <thead><tr><th scope="col">Programm</th><th scope="col">WinGet-ID</th><th scope="col">Version</th><th scope="col">Gilt für</th>${mayEdit ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>${data.items.map((k) => `<tr>
          <th scope="row" data-label="Programm">${escapeHtml(k.name)}${k.description ? `<div class="muted" style="font-size:var(--fs-xs); font-weight:normal;">${escapeHtml(k.description)}</div>` : ""}</th>
          <td data-label="WinGet-ID" class="mono">${escapeHtml(k.winget_id)}</td>
          <td data-label="Version" class="mono">${escapeHtml(k.version || "neueste")}</td>
          <td data-label="Gilt für">${k.customer_name ? escapeHtml(k.customer_name) : "alle Kunden"}</td>
          ${mayEdit ? `<td data-label="Aktionen"><div class="cluster"><button type="button" class="btn btn-ghost btn-sm" data-edit="${k.id}">Bearbeiten</button>
            <button type="button" class="btn btn-ghost btn-sm" data-archive="${k.id}">Entfernen</button></div></td>` : ""}
        </tr>`).join("")}</tbody>
      </table></div>
    </section>`}`;

  async function edit(entry) {
    const saved = await rmmDialog(`
      <h2>${entry ? "Paket bearbeiten" : "Paket aufnehmen"}</h2>
      <form id="swk-form" class="stack">
        <div class="field"><label for="swk-name">Name</label><input id="swk-name" required maxlength="120" value="${escapeHtml(entry?.name || "")}"></div>
        <div class="field"><label for="swk-id">WinGet-ID</label><input id="swk-id" class="mono" required maxlength="122" placeholder="z. B. Mozilla.Firefox" value="${escapeHtml(entry?.winget_id || "")}"></div>
        <div class="field"><label for="swk-version">Version (leer = jeweils neueste)</label><input id="swk-version" class="mono" maxlength="60" value="${escapeHtml(entry?.version || "")}"></div>
        <div class="field"><label for="swk-customer">Gilt für</label><select id="swk-customer"><option value="">alle Kunden</option>
          ${customers.map((c) => `<option value="${c.id}" ${entry?.customer_id === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}</select></div>
        <div class="field"><label for="swk-desc">Beschreibung</label><input id="swk-desc" maxlength="500" value="${escapeHtml(entry?.description || "")}"></div>
        <p class="form-error" role="alert" hidden></p>
        <div class="cluster"><button type="submit" class="btn btn-primary">Speichern</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "swk-form", async (form) => {
      const body = {
        name: form.querySelector("#swk-name").value, wingetId: form.querySelector("#swk-id").value,
        version: form.querySelector("#swk-version").value, customerId: form.querySelector("#swk-customer").value || null,
        description: form.querySelector("#swk-desc").value,
      };
      try {
        await api(entry ? `/api/rmm/software-catalog/${entry.id}` : "/api/rmm/software-catalog", { method: entry ? "PUT" : "POST", body: JSON.stringify(body) });
        return true;
      } catch (err) {
        const el = form.querySelector(".form-error");
        el.textContent = err.message;
        el.hidden = false;
        return undefined;
      }
    });
    if (saved) renderRmmSoftware();
  }

  view.querySelector("[data-new]")?.addEventListener("click", () => edit(null));
  view.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => edit(data.items.find((k) => k.id === Number(b.dataset.edit)))));
  view.querySelectorAll("[data-archive]").forEach((b) => b.addEventListener("click", async () => {
    const k = data.items.find((x) => x.id === Number(b.dataset.archive));
    if (!await stackDialog.confirm(`„${k.name}" aus dem Katalog nehmen? Bereits installierte Programme bleiben auf den Geräten.`)) return;
    try { await api(`/api/rmm/software-catalog/${k.id}`, { method: "DELETE" }); } catch (err) { stackDialog.error(err.message); }
    renderRmmSoftware();
  }));
}

// --- Compliance-Bericht je Kunde (#/kunden/:id/bericht) -------------------------------------------

const REPORT_STATE = { ok: ["ok", "ok"], warn: ["warn", "prüfen"], fail: ["danger", "Verstoß"], unknown: ["info", "keine Daten"] };

async function renderRmmReport(customerId) {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Erstellt Bericht …");
  const r = await api(`/api/customers/${customerId}/rmm-report`);
  setHeaderPath("Compliance-Bericht");
  const pct = r.total ? Math.round((r.compliant / r.total) * 100) : 0;
  const cell = ([s, text]) => {
    const [kind] = REPORT_STATE[s] || REPORT_STATE.unknown;
    return rmmStatusBadge(kind, text);
  };
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/kunden/${r.customer.id}">${escapeHtml(r.customer.name)}</a> / <a href="#/kunden/${r.customer.id}/agenten">Agenten</a></div>
        <h1>Compliance-Bericht</h1>
        <p class="muted" style="margin:0;">Stand ${escapeHtml(new Date(r.generatedAt).toLocaleString("de-DE"))}${r.recommended ? ` · empfohlene Agent-Version ${escapeHtml(r.recommended)}` : ""}</p></div>
      <div class="cluster no-print">
        <a class="btn btn-ghost" href="/api/customers/${r.customer.id}/rmm-report?format=csv" download>CSV</a>
        <button type="button" class="btn btn-ghost" data-print>Drucken</button>
        ${toolsMenuHtml([{ label: "Monatsbericht", id: "rmm-monthly-report-btn" }], { id: "rmm-report-more" })}
      </div>
    </div>
    ${r.total === 0 ? `<div class="empty-state"><h2>Keine Agenten</h2><p>Für diesen Kunden meldet noch kein Gerät.</p></div>` : `
    <section class="kpi-row">
      ${kpiTileHtml({ label: "Konform", href: `#/kunden/${r.customer.id}/agenten`, value: `${pct} %`, sub: `${r.compliant} von ${r.total} Geräten`, subClass: pct < 100 ? "is-warn" : "" })}
      ${r.criteria.map((c) => {
        const s = r.summary[c.key];
        return kpiTileHtml({ label: c.label, href: `#/kunden/${r.customer.id}/agenten`, value: `${s.ok}/${r.total}`, sub: [s.fail ? `${s.fail} Verstoß` : "", s.warn ? `${s.warn} prüfen` : "", s.unknown ? `${s.unknown} ohne Daten` : ""].filter(Boolean).join(" · ") || "alles in Ordnung",
          subClass: s.fail ? "is-danger" : s.warn ? "is-warn" : "" });
      }).join("")}
    </section>
    <section class="card" style="margin-top:var(--space-4);"><div class="table-scroll">
      <table class="data-table is-compact is-cards report-table">
        <caption class="sr-only">Compliance je Gerät</caption>
        <thead><tr><th scope="col">Gerät</th><th scope="col">Gesamt</th>${r.criteria.map((c) => `<th scope="col">${escapeHtml(c.label)}</th>`).join("")}</tr></thead>
        <tbody>${r.devices.map((d) => `<tr>
          <th scope="row" data-label="Gerät">${escapeHtml(d.hostname)}<div class="muted" style="font-size:var(--fs-xs); font-weight:normal;">${escapeHtml([d.location, d.os].filter(Boolean).join(" · "))}</div></th>
          <td data-label="Gesamt">${d.compliant ? rmmStatusBadge("ok", "konform") : rmmStatusBadge("danger", "nicht konform")}</td>
          ${r.criteria.map((c) => `<td data-label="${escapeHtml(c.label)}">${cell(d.checks[c.key])}</td>`).join("")}
        </tr>`).join("")}</tbody>
      </table></div>
    </section>
    <p class="hint">Konform heißt: kein Kriterium verletzt. „Keine Daten" zählt nicht als Verstoß — der Agent hat den Wert noch nicht gemeldet (Messwerte kommen nur von Geräten, die mit der Doku verknüpft sind).</p>`}`;
  view.querySelector("[data-print]")?.addEventListener("click", () => window.print());
  // Monatsbericht (rmm-monthly-report-ui.js): Monat wählen, PDF herunterladen.
  view.querySelector("#rmm-monthly-report-btn")?.addEventListener("click", () => openMonthlyReportDialog(r.customer.id, r.customer.name));
}

// --- Netzwerksuche: gefundenes Gerät in die Doku übernehmen ----------------------------------------

const ADOPT_TYPES = ["PC", "Notebook", "Server", "Drucker", "Switch", "Router", "Firewall", "Access Point", "NAS", "Telefon", "USV", "Kamera", "Sonstiges"];

// Legt über die normale Geräte-Route ein Gerät an (Audit, Pflichtprüfungen wie beim Anlegen von Hand).
async function adoptScannedDevice(agent, d, scan) {
  const suggestedName = (d.name || d.snmpName || "").split(".")[0] || d.ip;
  const note = [`Gefunden per Netzwerksuche am ${new Date(scan.created_at).toLocaleDateString("de-DE")}`,
    d.vendor ? `Hersteller laut MAC: ${d.vendor}` : "", d.snmpDescr ? `SNMP: ${d.snmpDescr}` : ""].filter(Boolean).join("\n");
  return rmmDialog(`
    <h2>Gerät übernehmen</h2>
    <form id="adopt-form" class="stack">
      <p class="muted" style="margin:0;"><span class="mono">${escapeHtml(d.ip)}</span>${d.mac ? ` · <span class="mono">${escapeHtml(d.mac)}</span>` : ""}${d.vendor ? ` · ${escapeHtml(d.vendor)}` : ""}</p>
      <div class="field"><label for="adopt-name">Name</label><input id="adopt-name" required maxlength="200" value="${escapeHtml(suggestedName)}"></div>
      <div class="field"><label for="adopt-type">Gerätetyp</label><input id="adopt-type" list="adopt-types" maxlength="80">
        <datalist id="adopt-types">${ADOPT_TYPES.map((t) => `<option value="${t}"></option>`).join("")}</datalist></div>
      <div class="field"><label for="adopt-note">Bemerkungen</label><textarea id="adopt-note" rows="3">${escapeHtml(note)}</textarea></div>
      <p class="form-error" role="alert" hidden></p>
      <div class="cluster"><button type="submit" class="btn btn-primary">In die Doku übernehmen</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "adopt-form", async (form) => {
    const body = {
      name: form.querySelector("#adopt-name").value.trim(), geraetetyp: form.querySelector("#adopt-type").value.trim(),
      ip_adresse: d.ip, mac_adresse: d.mac || "", bemerkungen: form.querySelector("#adopt-note").value,
      ...(agent.location_id ? { location_id: agent.location_id } : {}),
    };
    try {
      await api(`/api/customers/${agent.customer_id}/general-devices`, { method: "POST", body: JSON.stringify(body) });
      return true;
    } catch (err) {
      const el = form.querySelector(".form-error");
      el.textContent = err.message;
      el.hidden = false;
      return undefined;
    }
  });
}

// --- Aufwecken aus der Geräteansicht ---------------------------------------------------------------

// Mit Agent: dessen MAC; ohne Agent: die dokumentierte MAC. Geweckt wird über einen anderen Agenten
// am Standort, der gerade online ist.
function wireDeviceWake(btn, device, agent) {
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const base = agent ? `/api/agents/${agent.id}/wake` : `/api/devices/${device.id}/wake`;
    btn.disabled = true;
    btn.textContent = "Weckt …";
    try {
      const out = await api(base, { method: "POST" });
      const c = await rmmFollow(out.id, 2);
      stackDialog.notice(c.status === "success" ? `Weckruf über ${out.relay.hostname} gesendet. Das Gerät sollte in ein bis zwei Minuten erreichbar sein.` : rmmFailureText(c));
    } catch (err) {
      stackDialog.error(err.message);
    }
    btn.disabled = false;
    btn.textContent = "Aufwecken";
  });
}

// --- Compliance über alle Kunden (RMM-Übersicht) ---------------------------------------------------

async function mountComplianceOverview(el) {
  if (!el) return;
  let items;
  try {
    items = (await api("/api/rmm/compliance")).items;
  } catch {
    return;
  }
  if (!items.length) return;
  el.innerHTML = `
    <section class="dash-card" style="margin-top:var(--space-4);">
      <header class="dash-card-head"><h2>Compliance je Kunde</h2></header>
      <div class="table-wrap"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Anteil konformer Geräte je Kunde</caption>
        <thead><tr><th scope="col">Kunde</th><th scope="col">Konform</th><th scope="col">Verstöße</th></tr></thead>
        <tbody>${items.map((c) => {
          const pct = Math.round((c.compliant / c.total) * 100);
          return `<tr>
            <th scope="row" data-label="Kunde"><a href="#/kunden/${c.id}/bericht">${escapeHtml(c.name)}</a></th>
            <td data-label="Konform">${rmmStatusBadge(pct === 100 ? "ok" : pct >= 80 ? "warn" : "danger", `${pct} % (${c.compliant}/${c.total})`)}</td>
            <td data-label="Verstöße">${c.failing.length ? escapeHtml(c.failing.map((f) => `${f.label} ${f.n}`).join(" · ")) : '<span class="muted">keine</span>'}</td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>
    </section>`;
}
