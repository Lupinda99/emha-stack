// Fernwartung am Gerät: Hintergrund-Werkzeuge (Masterplan Kap. 79–85) und Richtlinien (Kap. 58–62).
//
// Eigene Datei statt weiterer Zeilen in app.js (Hausregel). Geladen NACH app.js; `api`,
// `escapeHtml`, `can`, `loadingHtml`, `openDialog`, `closeDialog` kommen von dort.
//
// Jedes Werkzeug ist ein Befehl aus dem Katalog (doku/command-state.js). Die Oberfläche legt ihn mit
// `wait` an und bekommt das Ergebnis in derselben Antwort, sobald der Agent es geliefert hat — über
// den Long-Poll des Agenten dauert das typischerweise eine bis zwei Sekunden.
"use strict";

// --- Befehl ausführen und auf das Ergebnis warten --------------------------------------------

// Liefert den Befehl mit Ergebnis ({status, output, result, done}). `onWaiting` wird gerufen,
// wenn der Agent nach der ersten Wartezeit noch nichts geliefert hat — die Oberfläche kann dann
// sagen, dass das Gerät vermutlich aus ist, statt stumm zu hängen.
async function rmmRun(agentId, type, params = {}, { onWaiting, rounds = 3 } = {}) {
  let c = await api(`/api/agents/${agentId}/commands`, {
    method: "POST",
    body: JSON.stringify({ type, params, wait: 25 }),
  });
  // Bedenkzeit (rmm-hold-ui.js): nicht warten — der Befehl geht frühestens nach Ablauf raus.
  if (c && c.held) { rmmHoldNotice(c); return c; }
  for (let i = 0; i < rounds && !c.done; i++) {
    if (onWaiting) onWaiting(c);
    c = await api(`/api/commands/${c.id}?wait=25`);
  }
  return c;
}

function rmmFailureText(c) {
  if (!c) return "Keine Antwort.";
  if (c.status === "held") return c.message || "Gehalten (Bedenkzeit) — wird später ausgeführt, falls niemand abbricht.";
  if (c.status === "queued") return "Der Agent hat den Auftrag nicht abgeholt — ist das Gerät eingeschaltet und online?";
  if (c.status === "delivered" || c.status === "running") return "Der Agent arbeitet noch daran. Später erneut laden.";
  if (c.status === "expired") return "Der Auftrag ist abgelaufen, bevor der Agent ihn ausführen konnte.";
  return c.output || "Fehlgeschlagen.";
}

// Inline-SVG im Stil der übrigen Icons (Hausregel 21: keine Emojis).
const RMM_ICON_REFRESH =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"></path><path d="M21 4v5h-5"></path></svg>';

function rmmStatusBadge(kind, text) {
  const sign = { ok: "✓", warn: "!", danger: "✕", info: "–" }[kind] || "–";
  const cls = { ok: "badge-ok", warn: "badge-warn", danger: "badge-danger", info: "" }[kind] || "";
  return `<span class="badge ${cls}">${sign} ${escapeHtml(text)}</span>`;
}

function rmmErrorHtml(message, retry = true) {
  return `<div class="callout callout-danger" role="alert">
    <p class="m-0">${escapeHtml(message)}</p>
    ${retry ? `<p class="mt-2 mb-0 mx-0"><button type="button" class="btn btn-ghost btn-sm" data-tool-retry>Erneut versuchen</button></p>` : ""}
  </div>`;
}

// --- Werkzeug-Reiter am Gerät ------------------------------------------------------------------

// Welche Werkzeuge es gibt. Spätere Runden hängen hier weitere an (Dateien, Registry, Terminal …);
// ein Werkzeug ohne Recht erscheint gar nicht erst.
const RMM_TOOLS = [
  { key: "dienste", label: "Dienste", group: "System", perm: "rmm.service.read", render: renderServicesTool },
  { key: "prozesse", label: "Prozesse", group: "System", perm: "rmm.process.read", render: renderProcessesTool },
  { key: "ereignisse", label: "Ereignisse", group: "System", perm: "rmm.eventlog.read", render: renderEventsTool },
];

let rmmToolKey = "dienste";

function deviceToolsHtml(data) {
  const a = data.agent;
  if (!a) {
    return `<div class="empty-state"><h2>Kein Agent</h2>
      <p>Die Werkzeuge brauchen einen EMHA-Agenten auf diesem Gerät. Installieren lässt er sich über
      den Standort (Agenten → Installationsdatei).</p></div>`;
  }
  if (!a.service_mode) {
    return `<div class="empty-state"><h2>Agent läuft nur als geplante Aufgabe</h2>
      <p>Die Werkzeuge brauchen den Agenten als Windows-Dienst (ab Version 2.0). Eine aktuelle
      Installationsdatei stellt das um.</p></div>`;
  }
  return `<div id="rmm-tools" data-agent-id="${a.id}"></div>`;
}

function mountDeviceTools(el, data) {
  if (!el) return;
  const agent = data.agent;
  const tools = RMM_TOOLS.filter((t) => can(t.perm));
  if (tools.length === 0) {
    el.innerHTML = `<div class="empty-state"><h2>Keine Werkzeuge freigegeben</h2><p>Für die Werkzeuge fehlt das Recht (Gruppe rmm-operator oder rmm-admin).</p></div>`;
    return;
  }
  if (!tools.some((t) => t.key === rmmToolKey)) rmmToolKey = tools[0].key;

  const groups = [];
  for (const t of tools) {
    if (!groups.includes(t.group)) groups.push(t.group);
  }
  el.innerHTML = `
    <div class="tabs is-pills" role="tablist" aria-label="Werkzeuge">
      ${groups.map((g) => `<p class="tab-group-label">${escapeHtml(g)}</p>${tools
        .filter((t) => t.group === g)
        .map((t) => `<button type="button" role="tab" class="tab-btn" id="rmmtool-${t.key}" data-tool="${t.key}"
                       aria-selected="${t.key === rmmToolKey}" aria-controls="rmm-tool-panel">${escapeHtml(t.label)}</button>`)
        .join("")}`).join("")}
    </div>
    <div id="rmm-tool-panel" role="tabpanel" aria-labelledby="rmmtool-${rmmToolKey}" class="mt-4"></div>`;

  const tablist = el.querySelector('[role="tablist"]');
  window.wireTablist(tablist, (tab) => {
    rmmToolKey = tab.dataset.tool;
    mountDeviceTools(el, data);
    document.getElementById(tab.id)?.focus();
  });
  const tool = tools.find((t) => t.key === rmmToolKey);
  tool.render(el.querySelector("#rmm-tool-panel"), agent);
}

// --- Dienste (Kap. 84) ---------------------------------------------------------------------------

const SERVICE_STATE = {
  Running: ["ok", "läuft"], Stopped: ["info", "angehalten"], "Start Pending": ["warn", "startet"],
  "Stop Pending": ["warn", "hält an"], Paused: ["warn", "pausiert"],
};
const SERVICE_STARTUP = { auto: "Automatisch", delayed: "Automatisch (verzögert)", manual: "Manuell", disabled: "Deaktiviert", system: "System" };

function renderServicesTool(panel, agent) {
  const state = { items: null, filter: "", view: "all", at: null };

  async function load() {
    panel.innerHTML = loadingHtml("Lädt Dienste …");
    try {
      const c = await rmmRun(agent.id, "SERVICE_LIST", {}, {
        onWaiting: () => { panel.innerHTML = `<p class="muted" role="status">Warte auf den Agenten …</p>`; },
      });
      if (c.status !== "success" || !c.result) {
        panel.innerHTML = rmmErrorHtml(rmmFailureText(c));
        panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
        return;
      }
      state.items = c.result.services || [];
      state.at = new Date(c.finished_at || Date.now());
      draw();
    } catch (err) {
      panel.innerHTML = rmmErrorHtml(err.message);
      panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
    }
  }

  function visible() {
    const q = state.filter.trim().toLowerCase();
    return state.items.filter((s) => {
      if (q && !`${s.name} ${s.displayName} ${s.description}`.toLowerCase().includes(q)) return false;
      if (state.view === "running") return s.state === "Running";
      if (state.view === "stopped") return s.state !== "Running";
      if (state.view === "problem") return (s.startup === "auto" || s.startup === "delayed") && s.state !== "Running";
      return true;
    });
  }

  function draw() {
    const list = visible();
    const problems = state.items.filter((s) => (s.startup === "auto" || s.startup === "delayed") && s.state !== "Running").length;
    const mayControl = can("rmm.service.control");
    const chip = (key, label, count) =>
      `<button type="button" class="chip" data-view="${key}" aria-pressed="${state.view === key}">${label}${
        count !== undefined ? `<span class="chip-count">${count}</span>` : ""}</button>`;
    panel.innerHTML = `
      <div class="toolbar">
        <input type="search" class="tool-search" aria-label="Dienste durchsuchen" placeholder="Dienst suchen" value="${escapeHtml(state.filter)}">
        <div class="chips" role="group" aria-label="Filter">
          ${chip("all", "Alle", state.items.length)}
          ${chip("running", "Laufend")}
          ${chip("stopped", "Angehalten")}
          ${chip("problem", "Automatisch, läuft nicht", problems)}
        </div>
        <span class="spacer"></span>
        <span class="text-sm muted">${list.length} von ${state.items.length} · Stand ${escapeHtml(state.at.toLocaleTimeString("de-DE"))}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-reload>${RMM_ICON_REFRESH} Aktualisieren</button>
      </div>
      <div class="table-scroll">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Dienste auf diesem Gerät</caption>
        <thead><tr><th scope="col">Dienst</th><th scope="col">Status</th><th scope="col">Starttyp</th><th scope="col">Konto</th>${mayControl ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>
          ${list.map((s) => {
            const [kind, text] = SERVICE_STATE[s.state] || ["info", s.state || "unbekannt"];
            const autoStopped = (s.startup === "auto" || s.startup === "delayed") && s.state !== "Running";
            const actions = [];
            if (mayControl && !s.protected) {
              if (s.state === "Running") {
                actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-svc="restart" data-name="${escapeHtml(s.name)}">Neu starten</button>`);
                actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-svc="stop" data-name="${escapeHtml(s.name)}">Anhalten</button>`);
              } else if (s.startup !== "disabled") {
                actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-svc="start" data-name="${escapeHtml(s.name)}">Starten</button>`);
              }
              actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-svc="startup" data-name="${escapeHtml(s.name)}" data-startup="${escapeHtml(s.startup)}">Starttyp …</button>`);
            }
            return `<tr>
              <th scope="row" data-label="Dienst"><span>${escapeHtml(s.displayName || s.name)}</span>
                <div class="text-xs muted mono">${escapeHtml(s.name)}${s.pid ? ` · PID ${s.pid}` : ""}</div></th>
              <td data-label="Status"><div class="cluster">${rmmStatusBadge(kind, text)}${autoStopped ? rmmStatusBadge("warn", "sollte laufen") : ""}</div></td>
              <td data-label="Starttyp">${escapeHtml(SERVICE_STARTUP[s.startup] || s.startup || "–")}</td>
              <td data-label="Konto" class="text-xs mono">${escapeHtml(s.account || "–")}</td>
              ${mayControl ? `<td data-label="Aktionen"><div class="cluster">${s.protected ? '<span class="text-xs muted">geschützt</span>' : actions.join("")}</div></td>` : ""}
            </tr>`;
          }).join("")}
        </tbody>
      </table>
      </div>
      ${list.length === 0 ? `<p class="muted">Kein Dienst passt zum Filter.</p>` : ""}`;

    const search = panel.querySelector(".tool-search");
    search.addEventListener("input", () => {
      state.filter = search.value;
      const pos = search.selectionStart;
      draw();
      const again = panel.querySelector(".tool-search");
      again.focus();
      again.setSelectionRange(pos, pos);
    });
    panel.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => { state.view = b.dataset.view; draw(); }));
    panel.querySelector("[data-reload]").addEventListener("click", load);
    panel.querySelectorAll("[data-svc]").forEach((btn) => btn.addEventListener("click", () => serviceAction(btn)));
  }

  async function serviceAction(btn) {
    const name = btn.dataset.name;
    const action = btn.dataset.svc;
    let type, params = { service: name }, question;
    if (action === "startup") {
      const choice = await rmmChooseStartup(name, btn.dataset.startup);
      if (!choice) return;
      type = "SERVICE_SET_STARTUP";
      params.startup = choice;
    } else {
      type = { start: "SERVICE_START", stop: "SERVICE_STOP", restart: "RESTART_SERVICE" }[action];
      question = { stop: `Dienst „${name}" anhalten?`, restart: `Dienst „${name}" neu starten?` }[action];
      if (question && !await stackDialog.confirm(question)) return;
    }
    btn.disabled = true;
    btn.textContent = "Läuft …";
    try {
      const c = await rmmRun(agent.id, type, params);
      if (c.status !== "success") stackDialog.error(rmmFailureText(c));
    } catch (err) {
      stackDialog.error(err.message);
    }
    load();
  }

  load();
}

// Ein Dialog als Promise. `collect(form)` liefert den Wert (auch asynchron); `undefined` heißt
// "bleib offen" (etwa nach einem Fehler, den collect selbst anzeigt). Abbrechen, Escape und ein
// Klick daneben liefern null. Schließt NUR den eigenen Dialog: wird er durch einen anderen ersetzt,
// endet das Promise still, ohne den neuen zu schließen.
function rmmDialog(html, formId, collect, setup) {
  return new Promise((resolve) => {
    openDialog(html);
    const form = document.getElementById(formId);
    let answered = false;
    const observer = new MutationObserver(() => {
      if (document.getElementById(formId)) return;
      observer.disconnect();
      if (!answered) { answered = true; resolve(null); }
    });
    const finish = (v) => {
      if (answered) return;
      answered = true;
      observer.disconnect();
      closeDialog();
      resolve(v);
    };
    form.querySelector("[data-cancel]")?.addEventListener("click", () => finish(null));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const v = await collect(form);
      if (v !== undefined) finish(v);
    });
    if (setup) setup(form);
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

// Kleiner Auswahldialog für den Starttyp. Liefert den gewählten Wert oder null.
function rmmChooseStartup(name, current) {
  return rmmDialog(`
    <h2>Starttyp von ${escapeHtml(name)}</h2>
    <form id="startup-form" class="stack">
      <div class="field">
        <label for="startup-select">Starttyp</label>
        <select id="startup-select">
          ${["auto", "delayed", "manual", "disabled"].map((v) => `<option value="${v}" ${v === current ? "selected" : ""}>${SERVICE_STARTUP[v]}</option>`).join("")}
        </select>
      </div>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Übernehmen</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "startup-form", (form) => form.querySelector("#startup-select").value);
}

// --- Prozesse (Kap. 83) --------------------------------------------------------------------------

function renderProcessesTool(panel, agent) {
  const state = { items: null, filter: "", sort: "cpu", at: null, cores: 1 };

  async function load() {
    panel.innerHTML = loadingHtml("Lädt Prozesse …");
    try {
      const c = await rmmRun(agent.id, "PROCESS_LIST", {}, {
        onWaiting: () => { panel.innerHTML = `<p class="muted" role="status">Warte auf den Agenten …</p>`; },
      });
      if (c.status !== "success" || !c.result) {
        panel.innerHTML = rmmErrorHtml(rmmFailureText(c));
        panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
        return;
      }
      state.items = c.result.processes || [];
      state.cores = c.result.cores || 1;
      state.at = new Date(c.finished_at || Date.now());
      draw();
    } catch (err) {
      panel.innerHTML = rmmErrorHtml(err.message);
      panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
    }
  }

  function draw() {
    const q = state.filter.trim().toLowerCase();
    let list = state.items.filter((p) => !q || `${p.name} ${p.user} ${p.path} ${p.pid}`.toLowerCase().includes(q));
    const by = {
      cpu: (a, b) => (b.cpu || 0) - (a.cpu || 0),
      mem: (a, b) => (b.memMb || 0) - (a.memMb || 0),
      name: (a, b) => String(a.name).localeCompare(String(b.name), "de"),
    }[state.sort];
    list = [...list].sort(by);
    const mayKill = can("rmm.process.kill");
    const totalMem = state.items.reduce((n, p) => n + (p.memMb || 0), 0);
    panel.innerHTML = `
      <div class="toolbar">
        <input type="search" class="tool-search" aria-label="Prozesse durchsuchen" placeholder="Name, Benutzer, PID" value="${escapeHtml(state.filter)}">
        <label class="sr-only" for="proc-sort">Sortieren nach</label>
        <select id="proc-sort">
          <option value="cpu" ${state.sort === "cpu" ? "selected" : ""}>nach CPU</option>
          <option value="mem" ${state.sort === "mem" ? "selected" : ""}>nach Arbeitsspeicher</option>
          <option value="name" ${state.sort === "name" ? "selected" : ""}>nach Name</option>
        </select>
        <span class="spacer"></span>
        <span class="text-sm muted">${list.length} Prozesse · ${Math.round(totalMem / 1024 * 10) / 10} GB · ${state.cores} Kerne · Stand ${escapeHtml(state.at.toLocaleTimeString("de-DE"))}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-reload>${RMM_ICON_REFRESH} Aktualisieren</button>
      </div>
      <div class="table-scroll">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Prozesse auf diesem Gerät</caption>
        <thead><tr><th scope="col">Prozess</th><th scope="col" class="num">PID</th><th scope="col">Benutzer</th>
          <th scope="col" class="num">CPU %</th><th scope="col" class="num">RAM MB</th>${mayKill ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>
          ${list.slice(0, 400).map((p) => `<tr>
            <th scope="row" data-label="Prozess">${escapeHtml(p.name)}
              ${p.path || p.commandLine ? `<details class="fold proc-details"><summary class="text-xs muted">Pfad und Befehlszeile</summary>
                <div class="text-xs break-all mono">${escapeHtml(p.path || "–")}</div>
                ${p.commandLine ? `<div class="text-xs break-all mono muted">${escapeHtml(p.commandLine)}</div>` : ""}
              </details>` : ""}</th>
            <td data-label="PID" class="num">${p.pid}</td>
            <td data-label="Benutzer" class="text-xs">${escapeHtml(p.user || "–")}</td>
            <td data-label="CPU %" class="num">${p.cpu == null ? "–" : p.cpu.toLocaleString("de-DE")}</td>
            <td data-label="RAM MB" class="num">${p.memMb == null ? "–" : Math.round(p.memMb).toLocaleString("de-DE")}</td>
            ${mayKill ? `<td data-label="Aktionen">${p.critical ? '<span class="text-xs muted">System</span>'
              : `<button type="button" class="btn btn-ghost btn-sm" data-kill="${p.pid}" data-name="${escapeHtml(p.name)}">Beenden …</button>`}</td>` : ""}
          </tr>`).join("")}
        </tbody>
      </table>
      </div>
      ${list.length > 400 ? `<p class="muted">Die ersten 400 von ${list.length} — Suche eingrenzen.</p>` : ""}`;

    const search = panel.querySelector(".tool-search");
    search.addEventListener("input", () => {
      state.filter = search.value;
      const pos = search.selectionStart;
      draw();
      const again = panel.querySelector(".tool-search");
      again.focus();
      again.setSelectionRange(pos, pos);
    });
    panel.querySelector("#proc-sort").addEventListener("change", (e) => { state.sort = e.target.value; draw(); });
    panel.querySelector("[data-reload]").addEventListener("click", load);
    panel.querySelectorAll("[data-kill]").forEach((btn) => btn.addEventListener("click", async () => {
      const pid = Number(btn.dataset.kill);
      const answer = await rmmConfirmKill(btn.dataset.name, pid);
      if (!answer) return;
      btn.disabled = true;
      try {
        const c = await rmmRun(agent.id, "PROCESS_KILL", { pid, tree: answer.tree });
        if (c.status !== "success") stackDialog.error(rmmFailureText(c));
      } catch (err) {
        stackDialog.error(err.message);
      }
      load();
    }));
  }

  load();
}

// Bestätigung mit Wahl "samt untergeordneten Prozessen". Liefert {tree} oder null (abgebrochen).
function rmmConfirmKill(name, pid) {
  return rmmDialog(`
    <h2>Prozess beenden</h2>
    <form id="kill-form" class="stack">
      <p>„${escapeHtml(name)}" (PID ${pid}) wird sofort beendet. Nicht gespeicherte Daten in diesem Programm gehen verloren.</p>
      <label class="check"><input type="checkbox" id="kill-tree"> Untergeordnete Prozesse ebenfalls beenden</label>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Beenden</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "kill-form", (form) => ({ tree: form.querySelector("#kill-tree").checked }));
}

// --- Ereignisanzeige (Kap. 85) ------------------------------------------------------------------

const EVENT_LEVEL = { critical: ["danger", "kritisch"], error: ["danger", "Fehler"], warning: ["warn", "Warnung"], info: ["info", "Information"], verbose: ["info", "Ausführlich"] };

function renderEventsTool(panel, agent) {
  const q = { log: "System", level: "error", sinceHours: 24, eventId: "", source: "", text: "" };
  let logs = null;

  panel.innerHTML = `
    <form id="ev-form" class="gap-3 stack">
      <div class="field-row">
        <div class="field"><label for="ev-log">Protokoll</label>
          <select id="ev-log"><option value="System">System</option><option value="Application">Application</option><option value="Security">Security</option></select></div>
        <div class="field"><label for="ev-level">Stufe</label>
          <select id="ev-level">
            <option value="all">alle</option><option value="critical">nur kritisch</option>
            <option value="error" selected>Fehler und kritisch</option><option value="warning">ab Warnung</option><option value="info">nur Information</option>
          </select></div>
        <div class="field"><label for="ev-since">Zeitraum</label>
          <select id="ev-since"><option value="1">letzte Stunde</option><option value="24" selected>letzte 24 Stunden</option>
            <option value="168">letzte 7 Tage</option><option value="720">letzte 30 Tage</option></select></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="ev-id">Ereignis-ID</label><input id="ev-id" inputmode="numeric" pattern="[0-9]*" maxlength="5"></div>
        <div class="field"><label for="ev-source">Quelle</label><input id="ev-source" maxlength="120" placeholder="z. B. Service Control Manager"></div>
        <div class="field"><label for="ev-text">Text enthält</label><input id="ev-text" maxlength="200"></div>
      </div>
      <div class="cluster"><button type="submit" class="btn btn-primary">Abfragen</button>
        <span class="text-sm muted" id="ev-logs-state"></span></div>
    </form>
    <div id="ev-result" class="mt-4"></div>`;

  const result = panel.querySelector("#ev-result");
  const logSelect = panel.querySelector("#ev-log");

  // Protokollliste im Hintergrund nachladen — die drei üblichen gehen sofort.
  (async () => {
    try {
      const c = await rmmRun(agent.id, "EVENTLOG_LOGS", {}, { rounds: 1 });
      if (c.status === "success" && c.result && Array.isArray(c.result.logs)) {
        logs = c.result.logs;
        const current = logSelect.value;
        logSelect.innerHTML = logs.map((l) => `<option value="${escapeHtml(l.name)}" ${l.name === current ? "selected" : ""}>${escapeHtml(l.name)} (${Number(l.records).toLocaleString("de-DE")})</option>`).join("");
      }
    } catch { /* die drei Standardprotokolle reichen dann */ }
  })();

  panel.querySelector("#ev-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    q.log = logSelect.value;
    q.level = panel.querySelector("#ev-level").value;
    q.sinceHours = Number(panel.querySelector("#ev-since").value);
    q.eventId = panel.querySelector("#ev-id").value.trim();
    q.source = panel.querySelector("#ev-source").value.trim();
    q.text = panel.querySelector("#ev-text").value.trim();
    if (q.eventId && !/^\d{1,5}$/.test(q.eventId)) { result.innerHTML = rmmErrorHtml("Die Ereignis-ID ist eine Zahl.", false); return; }
    const params = { log: q.log, level: q.level, sinceHours: q.sinceHours, max: 200 };
    if (q.eventId) params.eventId = Number(q.eventId);
    if (q.source) params.source = q.source;
    if (q.text) params.text = q.text;
    result.innerHTML = loadingHtml("Fragt Ereignisse ab …");
    try {
      const c = await rmmRun(agent.id, "EVENTLOG_QUERY", params);
      if (c.status !== "success" || !c.result) { result.innerHTML = rmmErrorHtml(rmmFailureText(c), false); return; }
      const events = c.result.events || [];
      if (events.length === 0) { result.innerHTML = `<div class="empty-state"><h2>Keine Ereignisse</h2><p>Im gewählten Zeitraum passt nichts zu diesem Filter.</p></div>`; return; }
      result.innerHTML = `
        <p class="text-sm muted">${escapeHtml(c.output || "")}${c.result.truncated ? " — gekürzt auf die neuesten 200" : ""}</p>
        <div class="table-scroll">
        <table class="data-table is-compact is-cards">
          <caption class="sr-only">Ereignisse aus ${escapeHtml(q.log)}</caption>
          <thead><tr><th scope="col">Zeit</th><th scope="col">Stufe</th><th scope="col" class="num">ID</th><th scope="col">Quelle</th><th scope="col">Meldung</th></tr></thead>
          <tbody>${events.map((ev) => {
            const [kind, label] = EVENT_LEVEL[ev.level] || ["info", ev.level];
            const msg = String(ev.message || "");
            const firstLine = msg.split(/\r?\n/)[0].slice(0, 180);
            return `<tr>
              <td data-label="Zeit" style="white-space:nowrap;">${escapeHtml(ev.time ? new Date(ev.time).toLocaleString("de-DE") : "–")}</td>
              <td data-label="Stufe">${rmmStatusBadge(kind, label)}</td>
              <td data-label="ID" class="num">${ev.id}</td>
              <td data-label="Quelle" class="text-xs">${escapeHtml(ev.source)}</td>
              <td data-label="Meldung">${msg.length > firstLine.length
                ? `<details class="fold"><summary>${escapeHtml(firstLine)}</summary><pre class="ev-message">${escapeHtml(msg)}</pre></details>`
                : escapeHtml(msg || "–")}</td>
            </tr>`;
          }).join("")}</tbody>
        </table>
        </div>`;
    } catch (err) {
      result.innerHTML = rmmErrorHtml(err.message, false);
    }
  });
}

// --- Richtlinie am Gerät (Kap. 60/61) ------------------------------------------------------------

function policyValueText(def, value) {
  if (!def) return String(value);
  if (def.type === "bool") return value ? "ja" : "nein";
  if (def.type === "enum") return (def.valueLabels && def.valueLabels[value]) || String(value);
  return String(value);
}

function devicePolicyHtml() {
  return `<div id="rmm-policy"></div>`;
}

async function mountDevicePolicy(el, data) {
  if (!el) return;
  el.innerHTML = loadingHtml("Lädt Richtlinie …");
  let eff;
  try {
    eff = await api(`/api/rmm/policies/effective?deviceId=${data.device.id}`);
  } catch (err) {
    el.innerHTML = rmmErrorHtml(err.message, false);
    return;
  }
  const mayEdit = can("rmm.policies.edit");
  // Was gerade nichts bewirkt (LAPS-Konto bei LAPS aus …), bleibt weg; Technisches unter Erweitert.
  const visible = (k) => policyShown(eff.settings[k], (key) => eff.values[key]);
  const groupSection = (g) => `
      <section class="mt-4 card">
        <h2 class="mt-0">${escapeHtml(g.name)}</h2>
        <table class="data-table is-compact is-cards">
          <caption class="sr-only">${escapeHtml(g.name)}</caption>
          <thead><tr><th scope="col">Einstellung</th><th scope="col">Wert</th><th scope="col">Herkunft</th></tr></thead>
          <tbody>${g.keys.filter(visible).map((k) => {
            const def = eff.settings[k];
            const src = eff.sources[k];
            const inherited = src.scope === "default" ? "Standard" : src.label;
            const help = k === "remoteLevel" ? (def.valueHelp || {})[eff.values[k]] : def.help;
            return `<tr>
              <th scope="row" data-label="Einstellung">${escapeHtml(def.label)}${help ? `<div class="text-xs fw-normal muted">${escapeHtml(help)}</div>` : ""}</th>
              <td data-label="Wert"><strong>${escapeHtml(policyValueText(def, eff.values[k]))}</strong></td>
              <td data-label="Herkunft"><div class="cluster">${escapeHtml(inherited)}${src.overrides ? ` ${rmmStatusBadge("info", "überschreibt")}` : ""}</div></td>
            </tr>`;
          }).join("")}</tbody>
        </table>
      </section>`;
  const advanced = policyGroups(eff.settings, { advanced: true });
  el.innerHTML = `
    <section class="card stack">
      <div class="toolbar">
        <div><strong>Geräterolle:</strong> ${escapeHtml(eff.roles[eff.role] || eff.role)}
          <span class="text-sm muted">${eff.explicitRole ? "(ausdrücklich gesetzt)" : "(automatisch erkannt)"}</span></div>
        <span class="spacer"></span>
        ${mayEdit && eff.agentId ? `<button type="button" class="btn btn-ghost btn-sm" data-role>Rolle ändern …</button>` : ""}
        ${mayEdit ? `<button type="button" class="btn btn-ghost btn-sm" data-edit-device>Für dieses Gerät ändern …</button>` : ""}
        <a class="btn btn-ghost btn-sm" href="#/rmm/richtlinien">Alle Richtlinien</a>
      </div>
      <p class="m-0 text-sm muted">Jede Einstellung kommt von genau einer Ebene: Global → Rolle → Kunde → Standort → Gerät. Die spezifischste gewinnt.</p>
    </section>
    ${policyGroups(eff.settings).map(groupSection).join("")}
    ${advanced.length ? `<details class="fold mt-4"><summary>Erweitert: Intervalle, Rollout-Ringe, Agent-Updates</summary>${advanced.map(groupSection).join("")}</details>` : ""}`;

  el.querySelector("[data-edit-device]")?.addEventListener("click", async () => {
    const layer = eff.layers.find((l) => l.scope === "device");
    const saved = await rmmEditPolicyLayer({
      title: `Richtlinie für ${data.device.name || "dieses Gerät"}`,
      scope: "device", ref: { deviceId: data.device.id },
      current: layer ? layer.settings : {}, inheritedValues: effectiveWithout(eff, "device"), settings: eff.settings,
    });
    if (saved) mountDevicePolicy(el, data);
  });
  el.querySelector("[data-role]")?.addEventListener("click", async () => {
    const role = await rmmChooseRole(eff.roles, eff.explicitRole, eff.detectedRole);
    if (role === null) return;
    try {
      await api(`/api/agents/${eff.agentId}/role`, { method: "PUT", body: JSON.stringify({ role }) });
      mountDevicePolicy(el, data);
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
}

// Was gälte, wenn es die Ebene `scope` nicht gäbe — für die Anzeige "geerbt: …" im Editor.
function effectiveWithout(eff, scope) {
  const order = ["global", "role", "customer", "location", "device"];
  const values = {};
  for (const [k, def] of Object.entries(eff.settings)) values[k] = def.default;
  for (const s of order) {
    if (s === scope) continue;
    const layer = eff.layers.find((l) => l.scope === s);
    if (!layer) continue;
    for (const [k, v] of Object.entries(policyExpand(eff.settings, layer.settings))) if (v !== null && v !== undefined) values[k] = v;
  }
  return values;
}

function rmmChooseRole(roles, explicitRole, detectedRole) {
  return rmmDialog(`
    <h2>Geräterolle</h2>
    <form id="role-form" class="stack">
      <div class="field">
        <label for="role-select">Rolle</label>
        <select id="role-select">
          <option value="">automatisch${detectedRole && roles[detectedRole] ? ` (erkannt: ${escapeHtml(roles[detectedRole])})` : ""}</option>
          ${Object.entries(roles).map(([k, label]) => `<option value="${k}" ${k === explicitRole ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
        </select>
        <p class="hint">Die Rolle wählt die Rollen-Ebene der Richtlinie (z. B. Server: kein automatischer Neustart).</p>
      </div>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Speichern</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "role-form", (form) => form.querySelector("#role-select").value);
}

// Einstellungen gruppiert, ohne die abgeleitete Stufe; `advanced` getrennt (Erweitert).
function policyGroups(settings, { advanced = false } = {}) {
  const groups = [];
  for (const [key, def] of Object.entries(settings)) {
    if (Boolean(def.advanced) !== advanced) continue;
    let g = groups.find((x) => x.name === def.group);
    if (!g) groups.push((g = { name: def.group, keys: [] }));
    g.keys.push(key);
  }
  return groups;
}

// Eine Ebene mit Stufe wie auf dem Server (policies.js expandLevel): die Stufe setzt die
// Einzelschalter, Einzelwerte derselben Ebene gehen vor.
function policyExpand(settings, layerSettings) {
  const s = layerSettings || {};
  const presets = (settings.remoteLevel && settings.remoteLevel.presets) || {};
  const out = { ...(presets[s.remoteLevel] || {}), ...s };
  delete out.remoteLevel;
  return out;
}

function policyLevelValue(settings, level, key) {
  const presets = (settings.remoteLevel && settings.remoteLevel.presets) || {};
  return presets[level] ? presets[level][key] : undefined;
}

// showIf: {key: [Werte]} — wirkt die Einstellung bei diesen Werten überhaupt?
function policyShown(def, valueOf) {
  if (!def.showIf) return true;
  return Object.entries(def.showIf).every(([k, allowed]) => allowed.includes(valueOf(k)));
}

// Editor für EINE Ebene. Fernwartung als Stufe (Eingeschränkt/Standard/Voll) oder Individuell mit
// den Einzelschaltern; technische Einstellungen unter „Erweitert"; Einstellungen, die gerade nichts
// bewirken, ausgeblendet. Liefert true, wenn gespeichert wurde.
async function rmmEditPolicyLayer({ title, scope, ref, current, inheritedValues, settings }) {
  const has = (key) => Object.prototype.hasOwnProperty.call(current, key);
  const levelDef = settings.remoteLevel;
  const levelKeys = Object.keys(settings).filter((k) => settings[k].level);
  const inheritedLevel = levelDef ? (Object.keys(levelDef.valueHelp || {}).find((lvl) => levelKeys.every((k) => inheritedValues[k] === policyLevelValue(settings, lvl, k))) || "custom") : "";
  const startLevel = has("remoteLevel") ? current.remoteLevel : levelKeys.some(has) ? "custom" : "";

  const control = (key) => {
    const def = settings[key];
    const inh = `geerbt (${policyValueText(def, inheritedValues[key])})`;
    const showIf = def.showIf ? ` data-show-if="${escapeHtml(JSON.stringify(def.showIf))}"` : "";
    if (def.type === "int") {
      return `<div class="field"${showIf}><label for="pol-${key}">${escapeHtml(def.label)}</label>
        <input id="pol-${key}" data-key="${key}" type="number" min="${def.min}" max="${def.max}" step="1"
               value="${has(key) ? current[key] : ""}" placeholder="${escapeHtml(inh)}">
        <p class="hint">leer = ${escapeHtml(inh)}; erlaubt ${def.min}–${def.max}${def.help ? `. ${escapeHtml(def.help)}` : ""}</p></div>`;
    }
    const opts = def.type === "bool" ? [[true, "ja"], [false, "nein"]] : def.values.map((v) => [v, policyValueText(def, v)]);
    return `<div class="field"${showIf}><label for="pol-${key}">${escapeHtml(def.label)}</label>
      <select id="pol-${key}" data-key="${key}">
        <option value="">${escapeHtml(inh)}</option>
        ${opts.map(([v, label]) => `<option value="${escapeHtml(JSON.stringify(v))}" ${has(key) && current[key] === v ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
      </select>${def.help ? `<p class="hint">${escapeHtml(def.help)}</p>` : ""}</div>`;
  };
  const levelControl = () => `
    <div class="field"><label for="pol-level">Stufe</label>
      <select id="pol-level">
        <option value="">geerbt (${escapeHtml(levelDef.valueLabels[inheritedLevel] || inheritedLevel)})</option>
        ${levelDef.values.map((v) => `<option value="${v}" ${startLevel === v ? "selected" : ""}>${escapeHtml(levelDef.valueLabels[v])}</option>`).join("")}
        <option value="custom" ${startLevel === "custom" ? "selected" : ""}>Individuell …</option>
      </select>
      <p class="hint" id="pol-level-help"></p></div>
    <div class="stack" id="pol-level-keys">${levelKeys.map(control).join("")}</div>`;
  const groupHtml = (g) => `<fieldset class="fieldset-plain stack"><legend><strong>${escapeHtml(g.name)}</strong></legend>
    ${g.name === levelDef?.group ? levelControl() : ""}
    ${g.keys.filter((k) => k !== "remoteLevel" && !settings[k].level).map(control).join("")}</fieldset>`;
  const advancedGroups = policyGroups(settings, { advanced: true });

  const saved = await rmmDialog(`
    <h2>${escapeHtml(title)}</h2>
    <form id="pol-form" class="stack">
      <p class="m-0 muted">Nur was hier einen eigenen Wert bekommt, überschreibt die höheren Ebenen.</p>
      ${policyGroups(settings).map(groupHtml).join("")}
      ${advancedGroups.length ? `<details class="fold"><summary>Erweitert: Intervalle, Rollout-Ringe, Agent-Updates</summary>
        <div class="stack">${advancedGroups.map(groupHtml).join("")}</div></details>` : ""}
      <p class="field-error" id="pol-error" role="alert" hidden></p>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Speichern</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "pol-form", async (form) => {
    const level = form.querySelector("#pol-level")?.value || "";
    const next = {};
    for (const input of form.querySelectorAll("[data-key]")) {
      const key = input.dataset.key;
      if (input.value === "") continue;
      // Stufe gewählt oder geerbt: die Einzelschalter gehören nicht in diese Ebene.
      if (settings[key].level && level !== "custom") continue;
      next[key] = settings[key].type === "int" ? Number(input.value) : JSON.parse(input.value);
    }
    if (level && level !== "custom") next.remoteLevel = level;
    const errEl = form.querySelector("#pol-error");
    try {
      await api("/api/rmm/policies", { method: "PUT", body: JSON.stringify({ scope, ...ref, settings: next }) });
      return true;
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      return undefined;
    }
  }, (form) => {
    const levelSel = form.querySelector("#pol-level");
    const valueOf = (key) => {
      const input = form.querySelector(`[data-key="${key}"]`);
      if (!input || input.value === "") return inheritedValues[key];
      return settings[key].type === "int" ? Number(input.value) : JSON.parse(input.value);
    };
    const sync = () => {
      for (const el of form.querySelectorAll("[data-show-if]")) el.hidden = !policyShown({ showIf: JSON.parse(el.dataset.showIf) }, valueOf);
      if (!levelSel) return;
      const lvl = levelSel.value;
      form.querySelector("#pol-level-keys").hidden = lvl !== "custom";
      const shown = lvl === "" ? inheritedLevel : lvl;
      form.querySelector("#pol-level-help").textContent = shown === "custom"
        ? "Jeder Schalter einzeln; leer = geerbt."
        : (levelDef.valueHelp || {})[shown] || "";
    };
    levelSel?.addEventListener("change", () => {
      // Von einer Stufe zu Individuell: mit den Werten der bisherigen Stufe beginnen.
      if (levelSel.value === "custom") {
        const from = levelSel.dataset.prev || inheritedLevel;
        if (from && from !== "custom") {
          for (const k of levelKeys) {
            const input = form.querySelector(`[data-key="${k}"]`);
            if (input && input.value === "") input.value = JSON.stringify(policyLevelValue(settings, from, k));
          }
        }
      }
      levelSel.dataset.prev = levelSel.value;
      sync();
    });
    if (levelSel) levelSel.dataset.prev = levelSel.value;
    form.addEventListener("change", sync);
    sync();
  });
  return saved === true;
}

// --- Übersicht aller Richtlinien (#/rmm/richtlinien) ---------------------------------------------

async function renderRmmPolicies() {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Richtlinien …");
  const data = await api("/api/rmm/policies");
  const mayEdit = can("rmm.policies.edit");
  const { settings, roles } = data;
  const label = (p) =>
    p.scope === "global" ? "Global"
    : p.scope === "role" ? `Rolle: ${roles[p.role] || p.role}`
    : p.scope === "customer" ? `Kunde: ${p.customer_name || p.customer_id}`
    : p.scope === "location" ? `Standort: ${p.location_name || p.location_id}`
    : `Gerät: ${p.device_name || p.general_device_id}`;
  const summary = (p) => {
    const entries = Object.entries(p.settings || {});
    if (entries.length === 0) return `<span class="muted">nur Standardwerte</span>`;
    return entries.map(([k, v]) => `${escapeHtml(settings[k]?.label || k)}: <strong>${escapeHtml(policyValueText(settings[k], v))}</strong>`).join(" · ");
  };
  // Standardwerte als Grundlage für "geerbt" im Editor einer Ebene ohne Gerätebezug.
  const defaults = {};
  for (const [k, def] of Object.entries(settings)) defaults[k] = def.default;
  const globalRow = data.items.find((p) => p.scope === "global");
  const withGlobal = { ...defaults, ...policyExpand(settings, globalRow && globalRow.settings) };

  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Richtlinien</h1></div>
      ${mayEdit ? `<div class="cluster"><button type="button" class="btn btn-primary" data-new>Neue Ebene …</button></div>` : ""}
    </div>
    <section class="card stack">
      <p class="m-0">Jedes Gerät bekommt seine Einstellungen aus bis zu fünf Ebenen: <strong>Global → Geräterolle → Kunde → Standort → Gerät</strong>.
        Jede Ebene enthält nur, was sie überschreibt; die spezifischste gewinnt. Die Fernwartung stellt man als Stufe ein —
        <strong>Eingeschränkt</strong>, <strong>Standard</strong> (Vorgabe) oder <strong>Voll</strong> — oder individuell je Schalter.</p>
    </section>
    <section class="mt-4 card">
      <table class="data-table is-cards">
        <caption class="sr-only">Richtlinien-Ebenen</caption>
        <thead><tr><th scope="col">Ebene</th><th scope="col">Überschreibt</th><th scope="col">Geändert</th>${mayEdit ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>${data.items.map((p) => `<tr>
          <th scope="row" data-label="Ebene">${escapeHtml(label(p))}</th>
          <td data-label="Überschreibt" class="text-sm">${summary(p)}</td>
          <td data-label="Geändert" class="text-xs muted">${escapeHtml(p.updated_by || "–")}<br>${escapeHtml(new Date(p.updated_at).toLocaleString("de-DE"))}</td>
          ${mayEdit ? `<td data-label="Aktionen"><button type="button" class="btn btn-ghost btn-sm" data-edit="${p.id}">Bearbeiten …</button></td>` : ""}
        </tr>`).join("")}</tbody>
      </table>
    </section>`;

  const refFor = (p) =>
    p.scope === "role" ? { role: p.role }
    : p.scope === "customer" ? { customerId: p.customer_id }
    : p.scope === "location" ? { locationId: p.location_id }
    : p.scope === "device" ? { deviceId: p.general_device_id } : {};

  view.querySelectorAll("[data-edit]").forEach((btn) => btn.addEventListener("click", async () => {
    const p = data.items.find((x) => String(x.id) === btn.dataset.edit);
    const saved = await rmmEditPolicyLayer({
      title: label(p), scope: p.scope, ref: refFor(p), current: p.settings || {},
      inheritedValues: p.scope === "global" ? defaults : withGlobal, settings,
    });
    if (saved) renderRmmPolicies();
  }));

  view.querySelector("[data-new]")?.addEventListener("click", async () => {
    const target = await rmmChooseLayerTarget(roles);
    if (!target) return;
    const existing = data.items.find((p) => p.scope === target.scope &&
      ((target.scope === "role" && p.role === target.ref.role) ||
       (target.scope === "customer" && p.customer_id === target.ref.customerId) ||
       (target.scope === "location" && p.location_id === target.ref.locationId)));
    const saved = await rmmEditPolicyLayer({
      title: target.title, scope: target.scope, ref: target.ref, current: existing ? existing.settings : {},
      inheritedValues: withGlobal, settings,
    });
    if (saved) renderRmmPolicies();
  });
}

// Neue Ebene: Rolle, Kunde oder Standort wählen. Geräte-Ebenen entstehen in der Geräteansicht.
async function rmmChooseLayerTarget(roles) {
  let customers = [];
  try { customers = (await api("/api/customers")).customers || []; } catch { /* dann nur Rollen */ }
  return rmmDialog(`
    <h2>Neue Richtlinien-Ebene</h2>
    <form id="layer-form" class="stack">
      <div class="field"><label for="layer-scope">Ebene</label>
        <select id="layer-scope">
          <option value="role">Geräterolle</option>
          <option value="customer">Kunde</option>
          <option value="location">Standort</option>
        </select>
        <p class="hint">Eine Ebene für ein einzelnes Gerät legt man in dessen Ansicht an (Reiter Richtlinie).</p></div>
      <div class="field" id="layer-role-field"><label for="layer-role">Rolle</label>
        <select id="layer-role">${Object.entries(roles).map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join("")}</select></div>
      <div class="field" id="layer-customer-field" hidden><label for="layer-customer">Kunde</label>
        <select id="layer-customer">${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
      <div class="field" id="layer-location-field" hidden><label for="layer-location">Standort</label>
        <select id="layer-location"></select></div>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Weiter</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "layer-form", (form) => {
    const s = form.querySelector("#layer-scope").value;
    const custSel = form.querySelector("#layer-customer");
    const locSel = form.querySelector("#layer-location");
    if (s === "role") {
      const r = form.querySelector("#layer-role").value;
      return { scope: "role", ref: { role: r }, title: `Rolle: ${roles[r]}` };
    }
    if (s === "customer") {
      if (!custSel.value) return undefined;
      return { scope: "customer", ref: { customerId: Number(custSel.value) }, title: `Kunde: ${custSel.selectedOptions[0].textContent}` };
    }
    if (!locSel.value) return undefined;
    return { scope: "location", ref: { locationId: Number(locSel.value) }, title: `Standort: ${locSel.selectedOptions[0].textContent}` };
  }, (form) => {
    const scopeSel = form.querySelector("#layer-scope");
    const custSel = form.querySelector("#layer-customer");
    const locSel = form.querySelector("#layer-location");
    async function loadLocations() {
      locSel.innerHTML = "";
      if (!custSel.value) return;
      try {
        const res = await api(`/api/customers/${custSel.value}/locations`);
        locSel.innerHTML = (res.locations || []).map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join("");
      } catch { /* bleibt leer */ }
    }
    const sync = () => {
      const v = scopeSel.value;
      form.querySelector("#layer-role-field").hidden = v !== "role";
      form.querySelector("#layer-customer-field").hidden = v === "role";
      form.querySelector("#layer-location-field").hidden = v !== "location";
      if (v === "location") loadLocations();
    };
    scopeSel.addEventListener("change", sync);
    custSel.addEventListener("change", () => { if (scopeSel.value === "location") loadLocations(); });
  });
}
