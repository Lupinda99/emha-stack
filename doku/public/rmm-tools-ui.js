// Fernwartung am Gerät: Hintergrund-Werkzeuge (Masterplan Kap. 79–85) und Richtlinien (Kap. 58–62).
//
// Eigene Datei statt weiterer Zeilen in app.js (Hausregel). Geladen NACH app.js; `api`,
// `escapeHtml`, `can`, `loadingHtml`, `openDialog`, `closeDialog` kommen von dort.
//
// Jedes Werkzeug ist ein Befehl aus dem Katalog (doku/rmm/command-state.js). Die Oberfläche legt ihn mit
// `wait` an und bekommt das Ergebnis in derselben Antwort, sobald der Agent es geliefert hat — über
// den Long-Poll des Agenten dauert das typischerweise eine bis zwei Sekunden.
"use strict";

// --- Befehl ausführen und auf das Ergebnis warten --------------------------------------------

// Liefert den Befehl mit Ergebnis ({status, output, result, done}). `onWaiting` wird gerufen,
// wenn der Agent nach der ersten Wartezeit noch nichts geliefert hat — die Oberfläche kann dann
// sagen, dass das Gerät vermutlich aus ist, statt stumm zu hängen.
async function rmmRun(agentId, type, params = {}, { onWaiting, rounds = 3 } = {}) {
  // Anlegen ohne Wartezeit: die Antwort — und ein Hinweis wie „Unsigniert gesendet …“ (Modus warnen), den api() mit der Antwort
  // zeigt — kommt sofort. Mit `wait: 25` im POST hing sie bei einem Offline-Gerät bis zu 25 s an der Zustellung (Staging-Check
  // Welle H, Befund 5). Gewartet wird danach über GET /api/commands/:id?wait=25: dieselbe Gesamtwartezeit, die Zustell-Logik
  // des Servers bleibt unberührt.
  let c = await api(`/api/agents/${agentId}/commands`, {
    method: "POST",
    body: JSON.stringify({ type, params }),
  });
  // Bedenkzeit (rmm-hold-ui.js): nicht warten — der Befehl geht frühestens nach Ablauf raus.
  if (c && c.held) { rmmHoldNotice(c); return c; }
  for (let i = 0; i <= rounds && !c.done; i++) {
    // „Gerät vermutlich aus“ erst, wenn die erste Wartezeit ohne Ergebnis blieb.
    if (i > 0 && onWaiting) onWaiting(c);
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

// Wer eine Einstellung zuletzt geändert hat: die Einträge der ersten Datenbank-Einrichtung heißen intern „migration NNN“ — für Menschen „Grundeinstellung“.
function rmmAuthorName(name) {
  return /^migration [0-9]+/i.test(String(name || "")) ? "Grundeinstellung" : String(name || "");
}

function rmmStatusBadge(kind, text) {
  const sign = { ok: "✓", warn: "!", danger: "✕", info: "–" }[kind] || "–";
  const cls = { ok: "badge-ok", warn: "badge-warn", danger: "badge-danger", info: "" }[kind] || "";
  return `<span class="badge ${cls}">${sign} ${escapeHtml(text)}</span>`;
}

// Inhalt einer Kartenzelle (.is-cards, Handy) mit gemischtem Inhalt — Text neben Elementen wie „geerbt von: <a>…</a>“, die
// Kurzfassung einer Richtlinie („Dateizugriff: <strong>…</strong> · …“), eine Marke mit Zusatzzeile oder ein Datum mit Hinweis —
// in EIN Hüllelement. Die Zelle ist auf dem Handy eine Flex-Zeile (Beschriftung | Wert, tokens.css 7c); jedes lose Textstück und
// jedes Element darin wäre eine eigene Spalte und schrumpfte neben dem langen Rest Buchstabe für Buchstabe (Nachbesserung Welle J,
// Befund 1; ui-playbook 7d.5). Oberhalb von 640 px ändert die Hülle nichts: ein Block in der Tabellenzelle. Titelzellen
// (data-card="title", Zeilenlink) brauchen sie nicht – dort stehen die Teile ohnehin untereinander.
function cardCellHtml(html) {
  return `<div>${html}</div>`;
}

// Kann der Agent dieses Geräts das schon? (Mindestversion aus dem Katalog, command-state.js minAgent.)
// Numerisch je Stelle wie compareVersions auf dem Server — „2.10" ist neuer als „2.9".
function rmmAgentAtLeast(agent, min) {
  const a = String((agent && agent.agent_version) || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const b = String(min).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
}

// Auswahl „Ausführen als" (Agent 2.9, runAs). Vor 2.9 nur SYSTEM — die Option ist dann gesperrt und
// sagt warum, statt still zu fehlen.
function rmmRunAsFieldHtml(id, agent, { hint = "" } = {}) {
  const ok = rmmAgentAtLeast(agent, "2.9.0");
  return `<div class="field"><label for="${id}">Ausführen als</label>
    <select id="${id}">
      <option value="system">SYSTEM (ohne Fenster)</option>
      <option value="user"${ok ? "" : " disabled"}>Angemeldeter Benutzer${ok ? "" : " (ab Agent 2.9)"}</option>
    </select>
    <p class="hint">${hint || "Als angemeldeter Benutzer läuft es in dessen Sitzung mit seinen Rechten; ohne angemeldeten Benutzer wird nichts ausgeführt."}</p></div>`;
}

function rmmErrorHtml(message, retry = true) {
  return `<div class="callout callout-danger" role="alert">
    <p class="m-0">${escapeHtml(message)}</p>
    ${retry ? `<p class="mt-2 mb-0 mx-0"><button type="button" class="btn btn-ghost btn-sm" data-tool-retry>Erneut versuchen</button></p>` : ""}
  </div>`;
}

// --- Werkzeuge am Gerät ----------------------------------------------------------------------------

// Welche Werkzeuge es gibt (Registry). Weitere Dateien hängen ihre an (Dateien, Registry, Terminal …);
// ein Werkzeug ohne Recht erscheint gar nicht erst. Seit dem Ninja-Umbau (2026-09-30) ordnet die
// Geräteseite (device-page-ui.js) sie ein: Werkzeuge ▾ (Zugriff, System, Automatisierung) mit
// Seitenleiste und eigener Adresse je Werkzeug, Windows Update unter Patching, Software als eigener
// Reiter, Hardware/Benutzer/Netzwerk unter Details.
const RMM_TOOLS = [
  { key: "dienste", label: "Dienste", group: "System", perm: "rmm.service.read", render: renderServicesTool },
  { key: "prozesse", label: "Prozesse", group: "System", perm: "rmm.process.read", render: renderProcessesTool },
  { key: "ereignisse", label: "Ereignisse", group: "System", perm: "rmm.eventlog.read", render: renderEventsTool },
];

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
// endet das Promise still, ohne den neuen zu schließen. opts.wide: breiter Formulardialog.
function rmmDialog(html, formId, collect, setup, opts = {}) {
  return new Promise((resolve) => {
    openDialog(html, opts);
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
    if (setup) setup(form, finish);
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

// Schritt-für-Schritt-Dialog (Auftrag doku-rmm 2026-09-29: Checks und Richtlinien „Schritt für
// Schritt, klare Texte"). Anlegen geht Schritt für Schritt mit Zurück/Weiter; Bearbeiten
// (linear: false) zeigt alle Schritte untereinander mit einem Speichern-Knopf — derselbe Inhalt.
//   steps: [{ title, hint?, html, enter?(section, state), check?(section, state) → [Fehlertexte] }]
//   onSubmit(form, state) → Wert (schließt) oder undefined (bleibt offen, Fehler steht im Dialog)
// Liefert wie rmmDialog den Wert oder null.
function rmmWizard({ id = "wiz-form", title, intro = "", steps, submitLabel, onSubmit, state = {}, linear = true, startAt = 0 }) {
  let at = linear ? startAt : steps.length - 1;
  const html = `
    <h2>${escapeHtml(title)}</h2>
    <form id="${id}" class="stack" novalidate>
      ${intro ? `<p class="m-0 muted measure">${intro}</p>` : ""}
      ${linear ? `<p class="m-0 text-sm fw-semibold muted" data-wiz-pos aria-live="polite"></p>` : ""}
      ${steps.map((st, i) => `<section class="stack" data-step="${i}"${linear ? " hidden" : ""}>
        <h3 class="m-0">${linear ? "" : `${i + 1}. `}${escapeHtml(st.title)}</h3>
        ${st.hint ? `<p class="m-0 text-sm muted measure">${st.hint}</p>` : ""}
        <div class="stack" data-step-body>${st.html || ""}</div></section>`).join("")}
      <p class="field-error" data-wiz-error role="alert" hidden></p>
      <div class="cluster">
        ${linear ? `<button type="button" class="btn btn-ghost" data-wiz-back hidden>Zurück</button>` : ""}
        <button type="submit" class="btn btn-primary" data-wiz-next>${escapeHtml(linear && at < steps.length - 1 ? "Weiter" : submitLabel)}</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`;
  let form = null;
  const section = (i) => form.querySelector(`[data-step="${i}"]`);
  const showErrors = (errors) => {
    const el = form.querySelector("[data-wiz-error]");
    el.textContent = errors.join(" ");
    el.hidden = !errors.length;
  };
  async function go(i) {
    at = i;
    showErrors([]);
    steps.forEach((_, n) => { section(n).hidden = n !== i; });
    if (steps[i].enter) await steps[i].enter(section(i), state);
    form.querySelector("[data-wiz-pos]").textContent = `Schritt ${i + 1} von ${steps.length}`;
    form.querySelector("[data-wiz-back]").hidden = i === 0;
    form.querySelector("[data-wiz-next]").textContent = i < steps.length - 1 ? "Weiter" : submitLabel;
    section(i).querySelector("input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea")?.focus();
  }
  return rmmDialog(html, id, async () => {
    const todo = linear ? [at] : steps.map((_, i) => i);
    const errors = todo.flatMap((i) => (steps[i].check ? steps[i].check(section(i), state) || [] : []));
    if (errors.length) { showErrors(errors); return undefined; }
    if (linear && at < steps.length - 1) { await go(at + 1); return undefined; }
    showErrors([]);
    try {
      return await onSubmit(form, state);
    } catch (err) {
      showErrors([err.message || "Konnte nicht gespeichert werden."]);
      return undefined;
    }
  }, (f) => {
    form = f;
    if (linear) {
      form.querySelector("[data-wiz-back]").addEventListener("click", () => go(at - 1));
      go(at);
    } else {
      steps.forEach((st, i) => st.enter && st.enter(section(i), state));
    }
  }, { wide: true });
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
        ${can("rmm.script.run") ? (rmmAgentAtLeast(agent, "2.9.0")
          ? `<button type="button" class="btn btn-ghost btn-sm" data-start>Programm starten …</button>`
          : `<button type="button" class="btn btn-ghost btn-sm" disabled title="Ab Agent 2.9">Programm starten (ab Agent 2.9)</button>`) : ""}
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
    panel.querySelector("[data-start]")?.addEventListener("click", async () => {
      const answer = await rmmStartProcessDialog(agent);
      if (!answer) return;
      try {
        const c = await rmmRun(agent.id, "PROCESS_START", answer);
        if (c.held) return;
        if (c.status === "success") stackDialog.notice(c.output || "Gestartet."); else stackDialog.error(rmmFailureText(c));
      } catch (err) {
        stackDialog.error(err.message);
      }
      load();
    });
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

// Programm starten (PROCESS_START, Agent 2.9). Liefert {path, args?, asUser?} oder null. Der Agent
// startet nur eine .exe unter „Programme" oder im Windows-Ordner, die kein normaler Benutzer ändern kann.
const RMM_EXE_PATH = /^[A-Za-z]:\\[^*?"<>|]*\.exe$/i;
function rmmStartProcessDialog(agent) {
  return rmmDialog(`
    <h2>Programm starten</h2>
    <form id="pstart-form" class="stack" novalidate>
      <div class="field"><label for="pstart-path">Programm (.exe)</label>
        <input id="pstart-path" class="mono" required placeholder="C:\\Program Files\\…\\programm.exe" autocomplete="off" spellcheck="false">
        <p class="hint">Nur unter „Programme“ oder im Windows-Ordner.</p></div>
      <div class="field"><label for="pstart-args">Argumente <span class="muted">(optional)</span></label>
        <input id="pstart-args" class="mono" autocomplete="off" spellcheck="false" maxlength="2000"></div>
      ${rmmRunAsFieldHtml("pstart-runas", agent, { hint: "Als angemeldeter Benutzer öffnet sich das Programm sichtbar auf dessen Bildschirm; als SYSTEM läuft es unsichtbar im Hintergrund." })}
      <p class="field-error" id="pstart-error" role="alert" hidden></p>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Starten</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "pstart-form", (form) => {
    const path = form.querySelector("#pstart-path").value.trim();
    const args = form.querySelector("#pstart-args").value;
    const err = form.querySelector("#pstart-error");
    if (!RMM_EXE_PATH.test(path)) {
      err.textContent = "Vollständigen Pfad zu einer .exe angeben, z. B. C:\\Windows\\System32\\notepad.exe.";
      err.hidden = false;
      return undefined;
    }
    return { path, ...(args.trim() ? { args } : {}), ...(form.querySelector("#pstart-runas").value === "user" ? { asUser: true } : {}) };
  });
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

// --- Richtlinien: Begriffe und Herkunft (Kap. 60/61) ---------------------------------------------
//
// Auftrag doku-rmm (2026-09-29, „ich blick da stand jetzt 0 durch"): wenige Begriffe, überall gleich.
//   Globale Einstellungen  gelten für alle Geräte (die globale Ebene)
//   Richtlinie             ändert einzelne Werte für eine Geräterolle, einen Kunden, einen Standort
//                          oder ein Gerät — alles andere ist geerbt
//   geerbt von: …          der Wert kommt von weiter oben; der Name führt zur Richtlinie (Link)
//   Werkseinstellung       eingebauter Wert, solange nirgends etwas eingestellt ist
// Die Reihenfolge Global → Geräterolle → Kunde → Standort → Gerät ist unverändert (policies.js);
// die genaueste gewinnt.

const POLICY_SCOPE_ORDER = ["global", "role", "customer", "location", "device"];
const POLICY_INHERIT_TEXT = "Geerbt heißt: an dieser Stelle ist nichts Eigenes eingestellt, der Wert kommt von weiter oben. "
  + "Oben stehen die Globalen Einstellungen (gelten für alle Geräte), darunter Richtlinien für eine Geräterolle, einen Kunden, "
  + "einen Standort oder ein einzelnes Gerät. Die genaueste gewinnt: Gerät vor Standort vor Kunde vor Geräterolle vor Global.";

function policyValueText(def, value) {
  if (!def) return String(value);
  if (def.type === "idlist" || Array.isArray(value)) return Array.isArray(value) && value.length ? value.join(", ") : "keine";
  if (def.type === "bool") return value ? "ja" : "nein";
  if (def.type === "enum") return (def.valueLabels && def.valueLabels[value]) || String(value);
  return String(value);
}

// Eine Zeile aus /api/rmm/policies als Ebene — dieselbe Form wie `layers` aus
// /api/rmm/policies/effective (policy-store.js loadLayers), samt Bezug für den Link.
function policyLayerOf(row, roles = {}) {
  const label = row.scope === "global" ? "Globale Einstellungen"
    : row.scope === "role" ? `Richtlinie Geräterolle ${roles[row.role] || row.role}`
    : row.scope === "customer" ? `Richtlinie Kunde ${row.customer_name || row.customer_id}`
    : row.scope === "location" ? `Richtlinie Standort ${row.location_name || row.location_id}`
    : `Richtlinie Gerät ${row.device_name || row.general_device_id}`;
  return {
    id: row.id, scope: row.scope, label, role: row.role || null,
    customerId: row.owner_customer_id || row.customer_id || null, locationId: row.location_id || null,
    deviceId: row.general_device_id || null, settings: row.settings || {},
    // Soll-Vorgaben dieser Ebene (Grundschutz, Paket G2).
    rules: Array.isArray(row.rules) ? row.rules : [],
  };
}

// Wo eine Ebene bearbeitet wird: Global und Geräterollen unter Richtlinien, Kunde und Standort
// beim Kunden, ein Gerät an diesem.
function policyLayerHref(layer) {
  if (!layer) return "";
  if (layer.scope === "global" || layer.scope === "role") return "#/rmm/richtlinien";
  // Signierter Mindestmodus der Vertrauensliste (Review M3) — eingestellt auf der Seite Signierschlüssel.
  if (layer.scope === "trustlist") return "#/rmm/signierschluessel";
  if (layer.scope === "device" && layer.customerId && layer.deviceId) return `#/kunden/${layer.customerId}/geraete/${layer.deviceId}/einstellungen/richtlinie`;
  if ((layer.scope === "customer" || layer.scope === "location") && layer.customerId) return `#/kunden/${layer.customerId}/rmm?abschnitt=richtlinie`;
  return "";
}

// „geerbt von: <Link>" bzw. „Werkseinstellung". newTab: Links aus einem offenen Dialog (Playbook 7a).
function policyOriginHtml(layer, { newTab = false } = {}) {
  if (!layer) return `<span title="Eingebauter Wert — gilt, solange keine Richtlinie etwas anderes sagt.">Werkseinstellung</span>`;
  const href = policyLayerHref(layer);
  const name = escapeHtml(layer.label);
  return `geerbt von: ${href ? `<a href="${href}"${newTab ? ' target="_blank" rel="noopener"' : ""}>${name}</a>` : name}`;
}
function policyOriginText(layer) {
  return layer ? `von ${layer.label}` : "Werkseinstellung";
}

function policyInheritFoldHtml() {
  return `<details class="fold"><summary>Was heißt „geerbt“?</summary><p class="m-0 text-sm measure">${escapeHtml(POLICY_INHERIT_TEXT)}</p></details>`;
}

// Werte und Herkunft aus Ebenen, wie policies.effectivePolicy auf dem Server. sources[k] ist die
// Ebene, von der der Wert kommt, oder null (Werkseinstellung).
function policyResolve(settings, layers) {
  const values = {};
  const sources = {};
  for (const [k, def] of Object.entries(settings)) { values[k] = def.default; sources[k] = null; }
  const rank = (l) => POLICY_SCOPE_ORDER.indexOf(l.scope);
  for (const layer of [...(layers || [])].sort((a, b) => rank(a) - rank(b))) {
    for (const [k, v] of Object.entries(policyExpand(settings, layer.settings))) {
      if (!settings[k] || v === null || v === undefined) continue;
      values[k] = v;
      sources[k] = layer;
    }
  }
  if (settings.remoteLevel) {
    const levelKeys = Object.keys(settings).filter((k) => settings[k].level);
    values.remoteLevel = policyLevelOf(settings, values);
    sources.remoteLevel = levelKeys.map((k) => sources[k])
      .reduce((a, b) => (b && (!a || rank(b) > rank(a)) ? b : a), null);
  }
  return { values, sources };
}

function policyLevelOf(settings, values) {
  const levelKeys = Object.keys(settings).filter((k) => settings[k].level);
  const presets = (settings.remoteLevel && settings.remoteLevel.presets) || {};
  return Object.keys(presets).find((lvl) => levelKeys.every((k) => values[k] === presets[lvl][k])) || "custom";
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

// Kurzfassung einer Richtlinie: „Windows Update: nach Freigabe · Neustart nach Updates: nie".
function policySummaryHtml(settings, obj, empty = "ändert nichts") {
  const entries = Object.entries(obj || {});
  if (!entries.length) return `<span class="muted">${escapeHtml(empty)}</span>`;
  return entries.map(([k, v]) => `${escapeHtml(settings[k]?.label || k)}: <strong>${escapeHtml(policyValueText(settings[k], v))}</strong>`).join(" · ");
}

// --- Richtlinie am Gerät (Geräteseite › Einstellungen › Richtlinie) -------------------------------

// opts.onChange: nach Speichern/Rollenwechsel statt nur neu zu zeichnen (die Geräteseite lädt dann
// ganz neu — die Richtlinie entscheidet mit, welche Schnellaktionen im Kopf gehen).
async function mountDevicePolicy(el, data, opts = {}) {
  if (!el) return;
  const changed = () => (opts.onChange ? opts.onChange() : mountDevicePolicy(el, data, opts));
  el.innerHTML = loadingHtml("Lädt Richtlinie …");
  let eff;
  try {
    eff = await api(`/api/rmm/policies/effective?deviceId=${data.device.id}`);
  } catch (err) {
    el.innerHTML = rmmErrorHtml(err.message, false);
    return;
  }
  const mayEdit = can("rmm.policies.edit");
  const layerOf = (src) => (!src || src.scope === "default" ? null : eff.layers.find((l) => l.scope === src.scope) || { scope: src.scope, label: src.label });
  const ownLayer = eff.layers.find((l) => l.scope === "device");
  // Was gerade nichts bewirkt (LAPS-Konto bei LAPS aus …), bleibt weg; Technisches unter Erweitert.
  const visible = (k) => policyShown(eff.settings[k], (key) => eff.values[key]);
  const groupSection = (g) => `
      <section class="mt-4 card">
        <h2 class="mt-0">${escapeHtml(g.name)}</h2>
        <table class="data-table is-compact is-cards">
          <caption class="sr-only">${escapeHtml(g.name)}</caption>
          <thead><tr><th scope="col">Einstellung</th><th scope="col">Wert</th><th scope="col">Woher</th></tr></thead>
          <tbody>${g.keys.filter(visible).map((k) => {
            const def = eff.settings[k];
            const src = eff.sources[k];
            const help = k === "remoteLevel" ? (def.valueHelp || {})[eff.values[k]] : def.help;
            return `<tr>
              <th scope="row" data-label="Einstellung" data-card="title">${escapeHtml(def.label)}${help ? `<div class="text-xs fw-normal muted">${escapeHtml(help)}</div>` : ""}</th>
              <td data-label="Wert"><strong>${escapeHtml(policyValueText(def, eff.values[k]))}</strong></td>
              <td data-label="Woher">${cardCellHtml(src && src.scope === "device" ? rmmStatusBadge("info", "an diesem Gerät eingestellt") : policyOriginHtml(layerOf(src)))}</td>
            </tr>`;
          }).join("")}</tbody>
        </table>
      </section>`;
  const advanced = policyGroups(eff.settings, { advanced: true });
  el.innerHTML = `
    <section class="card stack">
      <div class="toolbar">
        <div><strong>Geräterolle:</strong> ${escapeHtml(eff.roles[eff.role] || eff.role)}
          <span class="text-sm muted">${eff.explicitRole ? "(von Hand gesetzt)" : "(vom Agenten erkannt)"}</span></div>
        <span class="spacer"></span>
        ${mayEdit && eff.agentId ? `<button type="button" class="btn btn-ghost btn-sm" data-role>Rolle ändern …</button>` : ""}
        ${mayEdit ? `<button type="button" class="btn btn-secondary btn-sm" data-edit-device>${ownLayer ? "Richtlinie dieses Geräts bearbeiten …" : "Richtlinie für dieses Gerät anlegen …"}</button>` : ""}
        <a class="btn btn-ghost btn-sm" href="#/rmm/richtlinien">Alle Richtlinien</a>
      </div>
      <p class="m-0 text-sm muted measure">Was auf diesem Gerät gilt. Die Spalte „Woher“ zeigt, wo ein Wert eingestellt ist — ein Klick führt dorthin.
        ${ownLayer ? `Dieses Gerät hat eine eigene Richtlinie: ${policySummaryHtml(eff.settings, ownLayer.settings)}.` : "Dieses Gerät hat keine eigene Richtlinie; alles ist geerbt."}</p>
      ${policyInheritFoldHtml()}
    </section>
    ${policyGroups(eff.settings).map(groupSection).join("")}
    ${advanced.length ? `<details class="fold mt-4"><summary>Erweitert: Intervalle, Rollout-Ringe, Agent-Updates</summary>${advanced.map(groupSection).join("")}</details>` : ""}`;

  el.querySelector("[data-edit-device]")?.addEventListener("click", async () => {
    const saved = await rmmEditPolicyLayer({
      title: `Richtlinie für ${data.device.name || "dieses Gerät"}`,
      scope: "device", ref: { deviceId: data.device.id }, target: `das Gerät ${data.device.name || ""}`.trim(),
      current: ownLayer ? ownLayer.settings : {},
      inherited: policyResolve(eff.settings, eff.layers.filter((l) => l.scope !== "device")), settings: eff.settings,
      removable: Boolean(ownLayer),
      rules: ownLayer && Array.isArray(ownLayer.rules) ? ownLayer.rules : [], rulesAbove: eff.layers.filter((l) => l.scope !== "device"), ruleCatalog: eff,
    });
    if (saved) changed();
  });
  el.querySelector("[data-role]")?.addEventListener("click", async () => {
    const role = await rmmChooseRole(eff.roles, eff.explicitRole, eff.detectedRole);
    if (role === null) return;
    try {
      await api(`/api/agents/${eff.agentId}/role`, { method: "PUT", body: JSON.stringify({ role }) });
      changed();
    } catch (err) {
      stackDialog.error(err.message);
    }
  });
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
        <p class="hint">Die Rolle entscheidet, welche Richtlinie für Geräterollen gilt (z. B. Server: kein automatischer Neustart).</p>
      </div>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Speichern</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "role-form", (form) => form.querySelector("#role-select").value);
}

// --- Felder des Richtlinien-Editors --------------------------------------------------------------
//
// Einmal gebaut, zweimal genutzt: im Dialog „Richtlinie bearbeiten" (rmmEditPolicyLayer) und im
// letzten Schritt von „Richtlinie anlegen" (rmmPolicyWizard). Fernwartung als Stufe
// (Eingeschränkt/Standard/Voll) oder Individuell mit den Einzelschaltern; Technisches unter
// „Erweitert"; Einstellungen, die gerade nichts bewirken, ausgeblendet. Jedes leere Feld sagt, was
// dann gilt und woher: „geerbt: ja (von Globale Einstellungen)".
//   ctx: { settings, current, inherited: {values, sources} }

function policyFieldsHtml({ settings, current, inherited }) {
  const has = (key) => Object.prototype.hasOwnProperty.call(current, key);
  const levelDef = settings.remoteLevel;
  const levelKeys = Object.keys(settings).filter((k) => settings[k].level);
  const iv = inherited.values;
  const inheritedLevel = levelDef ? policyLevelOf(settings, iv) : "";
  const startLevel = has("remoteLevel") ? current.remoteLevel : levelKeys.some(has) ? "custom" : "";
  const inhText = (key, valueText) => `geerbt: ${valueText} (${policyOriginText(inherited.sources[key])})`;

  const control = (key) => {
    const def = settings[key];
    const inh = inhText(key, policyValueText(def, iv[key]));
    const showIf = def.showIf ? ` data-show-if="${escapeHtml(JSON.stringify(def.showIf))}"` : "";
    if (def.type === "idlist" || def.type === "hostlist") {
      // Paket-IDs (Software-Updates) bzw. Hostnamen/IPv4 (Köderdateien): kommagetrennt; leer = geerbt.
      // Geprüft in policyFieldsCheck und auf dem Server (policies.validateLayer).
      const what = def.type === "hostlist" ? "Hostnamen oder IPv4-Adressen" : "Paket-IDs wie in WinGet";
      return `<div class="field"${showIf}><label for="pol-${key}">${escapeHtml(def.label)}</label>
        <input id="pol-${key}" data-key="${key}" data-list type="text" autocomplete="off" spellcheck="false"
               value="${has(key) ? escapeHtml((current[key] || []).join(", ")) : ""}" placeholder="${escapeHtml(inh)}">
        <p class="hint">Leer lassen = ${escapeHtml(inh)}. ${what}, mit Komma getrennt${def.help ? `. ${escapeHtml(def.help)}` : ""}</p></div>`;
    }
    if (def.type === "pathlist") {
      // Ordner (Köderdateien): einer je Zeile — Pfade dürfen Leerzeichen und Kommas enthalten.
      return `<div class="field"${showIf}><label for="pol-${key}">${escapeHtml(def.label)}</label>
        <textarea id="pol-${key}" data-key="${key}" data-pathlist rows="3" autocomplete="off" spellcheck="false"
                  placeholder="${escapeHtml(inh)}">${has(key) ? escapeHtml((current[key] || []).join("\n")) : ""}</textarea>
        <p class="hint">Leer lassen = ${escapeHtml(inh)}. Ein Ordner je Zeile, höchstens ${def.max}${def.help ? `. ${escapeHtml(def.help)}` : ""}</p></div>`;
    }
    if (def.type === "int") {
      return `<div class="field"${showIf}><label for="pol-${key}">${escapeHtml(def.label)}</label>
        <input id="pol-${key}" data-key="${key}" type="number" min="${def.min}" max="${def.max}" step="1"
               value="${has(key) ? current[key] : ""}" placeholder="${escapeHtml(inh)}">
        <p class="hint">Leer lassen = ${escapeHtml(inh)}. Erlaubt ${def.min}–${def.max}${def.help ? `. ${escapeHtml(def.help)}` : ""}</p></div>`;
    }
    const opts = def.type === "bool" ? [[true, "ja"], [false, "nein"]] : def.values.map((v) => [v, policyValueText(def, v)]);
    return `<div class="field"${showIf}><label for="pol-${key}">${escapeHtml(def.label)}</label>
      <select id="pol-${key}" data-key="${key}">
        <option value="">${escapeHtml(inh)}</option>
        ${opts.map(([v, label]) => `<option value="${escapeHtml(JSON.stringify(v))}" ${has(key) && current[key] === v ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}
      </select>${def.help ? `<p class="hint">${escapeHtml(def.help)}</p>` : ""}</div>`;
  };
  const levelControl = () => `
    <div class="field"><label for="pol-level">Stufe der Fernwartung</label>
      <select id="pol-level">
        <option value="">${escapeHtml(inhText("remoteLevel", levelDef.valueLabels[inheritedLevel] || inheritedLevel))}</option>
        ${levelDef.values.map((v) => `<option value="${v}" ${startLevel === v ? "selected" : ""}>${escapeHtml(levelDef.valueLabels[v])}</option>`).join("")}
        <option value="custom" ${startLevel === "custom" ? "selected" : ""}>Individuell — jeden Schalter einzeln …</option>
      </select>
      <p class="hint" id="pol-level-help"></p></div>
    <div class="stack" id="pol-level-keys">${levelKeys.map(control).join("")}</div>`;
  const groupHtml = (g) => `<fieldset class="field-group"><legend>${escapeHtml(g.name)}</legend>
    ${g.name === levelDef?.group ? levelControl() : ""}
    ${g.keys.filter((k) => k !== "remoteLevel" && !settings[k].level).map(control).join("")}</fieldset>`;
  const advancedGroups = policyGroups(settings, { advanced: true });
  return `<div class="field-groups">${policyGroups(settings).map(groupHtml).join("")}</div>
    ${advancedGroups.length ? `<details class="fold"><summary>Erweitert: Intervalle, Rollout-Ringe, Agent-Updates</summary>
      <div class="field-groups">${advancedGroups.map(groupHtml).join("")}</div></details>` : ""}`;
}

function policyFieldsWire(root, { settings, inherited }) {
  const levelSel = root.querySelector("#pol-level");
  const levelDef = settings.remoteLevel;
  const levelKeys = Object.keys(settings).filter((k) => settings[k].level);
  const inheritedLevel = levelDef ? policyLevelOf(settings, inherited.values) : "";
  const valueOf = (key) => {
    const input = root.querySelector(`[data-key="${key}"]`);
    if (!input || input.value === "") return inherited.values[key];
    return policyInputValue(settings[key], input);
  };
  const sync = () => {
    for (const el of root.querySelectorAll("[data-show-if]")) el.hidden = !policyShown({ showIf: JSON.parse(el.dataset.showIf) }, valueOf);
    if (!levelSel) return;
    const lvl = levelSel.value;
    root.querySelector("#pol-level-keys").hidden = lvl !== "custom";
    const shown = lvl === "" ? inheritedLevel : lvl;
    root.querySelector("#pol-level-help").textContent = shown === "custom"
      ? "Jeder Schalter einzeln; leer = geerbt."
      : (levelDef.valueHelp || {})[shown] || "";
  };
  levelSel?.addEventListener("change", () => {
    // Von einer Stufe zu Individuell: mit den Werten der bisherigen Stufe beginnen.
    if (levelSel.value === "custom") {
      const from = levelSel.dataset.prev || inheritedLevel;
      if (from && from !== "custom") {
        for (const k of levelKeys) {
          const input = root.querySelector(`[data-key="${k}"]`);
          if (input && input.value === "") input.value = JSON.stringify(policyLevelValue(settings, from, k));
        }
      }
    }
    levelSel.dataset.prev = levelSel.value;
    sync();
  });
  if (levelSel) levelSel.dataset.prev = levelSel.value;
  root.addEventListener("change", sync);
  sync();
}

// Was im Formular steht, als Ebene (nur Felder mit eigenem Wert).
function policyFieldsCollect(root, { settings }) {
  const level = root.querySelector("#pol-level")?.value || "";
  const next = {};
  for (const input of root.querySelectorAll("[data-key]")) {
    const key = input.dataset.key;
    if (input.value === "") continue;
    // Stufe gewählt oder geerbt: die Einzelschalter gehören nicht in diese Ebene.
    if (settings[key].level && level !== "custom") continue;
    next[key] = policyInputValue(settings[key], input);
  }
  if (level && level !== "custom") next.remoteLevel = level;
  return next;
}

// Wert eines Editorfelds: Zahl, Liste von Paket-IDs oder JSON-Wert einer Auswahl.
const POLICY_PACKAGE_ID = /^[A-Za-z0-9][A-Za-z0-9.+_-]{1,120}$/;
function policyListValue(text) {
  return String(text || "").split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
}
function policyPathListValue(text) {
  return String(text || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
}
function policyInputValue(def, input) {
  if (def.type === "int") return Number(input.value);
  if (def.type === "idlist" || def.type === "hostlist") return policyListValue(input.value);
  if (def.type === "pathlist") return policyPathListValue(input.value);
  return JSON.parse(input.value);
}

// Köderdateien (Paket H4): dieselben Regeln wie der Server (lib/canary.js validPath/normHost) und der
// Agent — lokaler Ordner (Laufwerk oder %VARIABLE%), keine Freigaben, Platzhalter oder "..".
const POLICY_HOST = /^([A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3})$/;
function policyPathOk(raw) {
  const p = String(raw || "").trim().replace(/\\+$/, "");
  if (p.length < 3 || p.length > 240 || /[\u0000-\u001f*?"<>|]/.test(p)) return false;
  if (p.replace(/\//g, "\\").split("\\").some((seg) => seg === "..")) return false;
  return /^[A-Za-z]:\\/.test(p) || /^%[A-Za-z_][A-Za-z0-9_]{0,40}%(\\|$)/.test(p);
}

// Prüfung vor dem Speichern (der Server prüft dasselbe noch einmal: policies.validateLayer).
function policyFieldsCheck(root, { settings }) {
  const errors = [];
  for (const input of root.querySelectorAll("input[data-list][data-key]")) {
    const def = settings[input.dataset.key];
    const hosts = def.type === "hostlist";
    const bad = policyListValue(input.value).filter((x) => !(hosts ? POLICY_HOST : POLICY_PACKAGE_ID).test(x));
    if (bad.length) errors.push(`${def.label}: ${hosts ? "kein Hostname und keine IPv4-Adresse" : "keine gültige Paket-ID"}: ${bad.slice(0, 3).join(", ")}.`);
    else if (policyListValue(input.value).length > def.max) errors.push(`${def.label}: höchstens ${def.max} Einträge.`);
  }
  for (const input of root.querySelectorAll("textarea[data-pathlist][data-key]")) {
    const def = settings[input.dataset.key];
    const list = policyPathListValue(input.value);
    const bad = list.filter((x) => !policyPathOk(x));
    if (bad.length) errors.push(`${def.label}: kein lokaler Ordner (so beginnen: D:\\… oder %PUBLIC%\\…; keine Freigaben, keine Platzhalter): ${bad.slice(0, 3).join("; ")}.`);
    else if (list.length > def.max) errors.push(`${def.label}: höchstens ${def.max} Ordner.`);
  }
  for (const input of root.querySelectorAll('input[type="number"][data-key]')) {
    if (input.value === "") continue;
    const def = settings[input.dataset.key];
    const n = Number(input.value);
    if (!Number.isInteger(n) || n < def.min || n > def.max) errors.push(`${def.label}: erlaubt sind ${def.min} bis ${def.max}.`);
  }
  return errors;
}

// Dialog „Richtlinie bearbeiten" für EINE Ebene. Liefert true, wenn gespeichert wurde.
//   inherited  {values, sources} — was ohne diese Ebene gälte und woher (policyResolve)
//   target     Wortlaut für den Hinweis („den Kunden Muster GmbH")
//   removable  Knopf „Richtlinie entfernen" (nicht bei den Globalen Einstellungen)
//   rules      Soll-Vorgaben dieser Ebene (Grundschutz, Paket G2) — mit `ruleCatalog` erscheint der Reiter
//   rulesAbove Ebenen darüber mit ihren Vorgaben ([{ scope, label, rules }]) für „geerbt: …“
//   startTab   "soll" öffnet direkt den Reiter „Soll-Vorgaben“ (Kunde › RMM-Einstellungen › Grundschutz)
async function rmmEditPolicyLayer({ title, scope, ref, current, inherited, settings, target = "", removable = false, rules = undefined, rulesAbove = [], ruleCatalog = null, startTab = "einstellungen" }) {
  const ctx = { settings, current: current || {}, inherited };
  const gs = Array.isArray(rules) && ruleCatalog && ruleCatalog.ruleKinds && typeof gsRulesPanelHtml === "function"
    ? { catalog: ruleCatalog, own: rules, above: rulesAbove || [] } : null;
  const onSoll = gs && startTab === "soll";
  const intro = `<p class="m-0 muted measure">${scope === "global"
    ? "Die Globalen Einstellungen gelten für alle Geräte, solange keine Richtlinie für eine Geräterolle, einen Kunden, einen Standort oder ein Gerät etwas anderes sagt. Leere Felder nehmen die Werkseinstellung."
    : `Nur was hier einen eigenen Wert bekommt, gilt anders${target ? ` für ${escapeHtml(target)}` : ""}. Leere Felder bleiben geerbt — dahinter steht, welcher Wert dann gilt und woher er kommt.`}</p>`;
  // Zwei Reiter (Einstellungen | Soll-Vorgaben), ein Speichern für beides — der Server speichert beides in
  // EINER Transaktion (policy-routes.js).
  const body = gs ? `
      <div class="tabs" role="tablist" aria-label="Bereiche der Richtlinie">
        <button type="button" class="tab-btn" role="tab" id="pol-tab-einstellungen" aria-controls="pol-panel-einstellungen" aria-selected="${onSoll ? "false" : "true"}">Einstellungen</button>
        <button type="button" class="tab-btn" role="tab" id="pol-tab-soll" aria-controls="pol-panel-soll" aria-selected="${onSoll ? "true" : "false"}">Soll-Vorgaben${rules.length ? ` <span class="tab-count">${rules.length}</span>` : ""}</button>
      </div>
      <div class="stack" role="tabpanel" id="pol-panel-einstellungen" aria-labelledby="pol-tab-einstellungen"${onSoll ? " hidden" : ""}>
        ${intro}${policyInheritFoldHtml()}${policyFieldsHtml(ctx)}
      </div>
      <div class="stack" role="tabpanel" id="pol-panel-soll" aria-labelledby="pol-tab-soll"${onSoll ? "" : " hidden"}>${gsRulesPanelHtml(gs)}</div>`
    : `${intro}${policyInheritFoldHtml()}${policyFieldsHtml(ctx)}`;
  // Der Fuß (.dialog-foot) klebt am unteren Fensterrand, solange das Formular länger ist als das Fenster (tokens.css):
  // Speichern/Abbrechen und die Fehlermeldung sind immer erreichbar (Nachbesserung Welle G). Er sitzt in einem
  // Blockbehälter (.stack) statt direkt im Formular, weil shared/form-layout.js das Formular zum Raster macht und
  // ein klebendes Rasterkind nur innerhalb seiner eigenen Zeile kleben könnte. „Richtlinie entfernen …“ steht
  // bewusst NICHT im klebenden Fuß: eine Handlung, die man nicht aus Versehen treffen soll, gehört nicht
  // dauerhaft unter den Daumen (und hielt den Fuß auf dem Handy zweizeilig).
  const saved = await rmmDialog(`
    <h2>${escapeHtml(title)}</h2>
    <form id="pol-form" novalidate>
      <div class="stack">
        ${body}
        ${removable ? `<div class="cluster"><button type="button" class="btn btn-danger ml-auto" data-pol-remove>Richtlinie entfernen …</button></div>` : ""}
        <div class="dialog-foot">
          <p class="field-error" id="pol-error" role="alert" hidden></p>
          <div class="cluster">
            <button type="submit" class="btn btn-primary">Speichern</button>
            <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
          </div>
        </div>
      </div>
    </form>`, "pol-form", async (form) => {
    const errEl = form.querySelector("#pol-error");
    const errors = [...policyFieldsCheck(form, ctx), ...(gs ? gsRulesCheck(form, gs) : [])];
    if (errors.length) { errEl.textContent = errors.join(" "); errEl.hidden = false; return undefined; }
    try {
      const payload = { scope, ...ref, settings: policyFieldsCollect(form, ctx), ...(gs ? { rules: gsRulesCollect(form, gs) } : {}) };
      await api("/api/rmm/policies", { method: "PUT", body: JSON.stringify(payload) });
      return true;
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      return undefined;
    }
  }, (form, finish) => {
    policyFieldsWire(form, ctx);
    if (gs) {
      gsRulesWire(form, gs);
      const tablist = form.querySelector('[role="tablist"]');
      const show = (tab) => {
        for (const t of tablist.querySelectorAll('[role="tab"]')) {
          const on = t === tab;
          t.setAttribute("aria-selected", on ? "true" : "false");
          t.tabIndex = on ? 0 : -1;
          form.querySelector(`#${t.getAttribute("aria-controls")}`).hidden = !on;
        }
        tab.focus();
      };
      wireTablist(tablist, show);
    }
    // Entfernen wirkt wie Speichern: der Dialog schließt, die Seite lädt neu.
    form.querySelector("[data-pol-remove]")?.addEventListener("click", async () => {
      if (await rmmRemovePolicy({ scope, ref, name: title })) finish(true);
    });
  }, { wide: true });
  return saved === true;
}

// Richtlinie entfernen = leere Ebene speichern, Einstellungen UND Soll-Vorgaben (der Server löscht die
// Zeile). Liefert true.
async function rmmRemovePolicy({ scope, ref, name }) {
  if (!await stackDialog.confirm(`„${name}“ entfernen?\n\nDanach gelten dort wieder die geerbten Werte und Soll-Vorgaben (Globale Einstellungen bzw. die nächste Richtlinie darüber).`, { title: "Richtlinie entfernen", confirmLabel: "Entfernen", danger: true })) return false;
  try {
    await api("/api/rmm/policies", { method: "PUT", body: JSON.stringify({ scope, ...ref, settings: {}, rules: {} }) });
    return true;
  } catch (err) {
    stackDialog.error(err.message);
    return false;
  }
}

// --- Richtlinie anlegen: Schritt für Schritt (Auftrag doku-rmm 2026-09-29) ----------------------
//
// Wie „Check anlegen": 1. Für welche Geräte? 2. Vorlage wählen 3. Werte prüfen und speichern.
// Die Vorlagen kommen vom Server (policies.POLICY_TEMPLATES) und sind nur Startwerte im Formular.
// Gibt es für das Ziel schon eine Richtlinie, sind ihre Werte vorausgefüllt (die Vorlage legt
// sich darüber) — anlegen und ergänzen ist derselbe Weg.
//   catalog  { settings, roles, templates } aus /api/rmm/policies
//   rows     Zeilen aus /api/rmm/policies (bestehende Richtlinien, Vererbung für Kunde/Standort)
//   preset   { scope, customerId, customerName, locationId? } — Ziel steht schon fest (Kundenseite)
const POLICY_TARGETS = {
  role: { label: "Eine Geräterolle bei allen Kunden", hint: "z. B. alle Windows-Server: Updates nur nach Freigabe, kein automatischer Neustart." },
  customer: { label: "Alle Geräte eines Kunden", hint: "z. B. ein Kunde mit Vollbetreuung: voller Fernzugriff." },
  location: { label: "Alle Geräte an einem Standort", hint: "z. B. eine Filiale, die nur überwacht wird." },
  device: { label: "Ein einzelnes Gerät", hint: "Ausnahme für genau ein Gerät mit Agent, z. B. ein Server ohne automatische Updates." },
};
const POLICY_ROLE_TEMPLATE = {
  "windows-workstation": "workstation", "windows-notebook": "workstation",
  "windows-server": "server", "domain-controller": "server", "terminal-server": "server", "hyper-v-host": "server",
};

async function rmmPolicyWizard({ catalog, rows, preset = null }) {
  const { settings, roles, templates = {} } = catalog;
  const layers = rows.map((r) => policyLayerOf(r, roles));
  const globalLayer = layers.find((l) => l.scope === "global");
  let customers = null;
  const loadCustomers = async () => {
    if (!customers) customers = await api("/api/customers").then((r) => r.customers || []).catch(() => []);
    return customers;
  };
  const opt = (v, label, sel) => `<option value="${escapeHtml(String(v))}"${sel ? " selected" : ""}>${escapeHtml(label)}</option>`;

  // Ziel aus Schritt 1 → { scope, ref, name, existing, inherited }
  async function resolveTarget(sec, state) {
    const scope = preset ? preset.scope : sec.querySelector("input[name=pw-scope]:checked")?.value;
    const t = { scope };
    if (scope === "role") {
      const role = sec.querySelector("#pw-role").value;
      Object.assign(t, { ref: { role }, name: `Geräterolle ${roles[role]}`, role });
      t.existing = layers.find((l) => l.scope === "role" && l.role === role);
      t.inherited = policyResolve(settings, globalLayer ? [globalLayer] : []);
    } else if (scope === "customer") {
      const cid = Number(preset ? preset.customerId : sec.querySelector("#pw-cust").value);
      const name = preset ? preset.customerName : sec.querySelector("#pw-cust").selectedOptions[0]?.textContent;
      Object.assign(t, { ref: { customerId: cid }, name: `Kunde ${name}`, customerId: cid });
      t.existing = layers.find((l) => l.scope === "customer" && l.customerId === cid);
      t.inherited = policyResolve(settings, globalLayer ? [globalLayer] : []);
    } else if (scope === "location") {
      const cid = Number(preset ? preset.customerId : sec.querySelector("#pw-cust").value);
      const lid = Number(preset && preset.locationId ? preset.locationId : sec.querySelector("#pw-loc").value);
      const lname = preset && preset.locationName ? preset.locationName : sec.querySelector("#pw-loc").selectedOptions[0]?.textContent;
      Object.assign(t, { ref: { locationId: lid }, name: `Standort ${lname}`, customerId: cid });
      t.existing = layers.find((l) => l.scope === "location" && l.locationId === lid);
      t.inherited = policyResolve(settings, layers.filter((l) => l.scope === "global" || (l.scope === "customer" && l.customerId === cid)));
    } else if (scope === "device") {
      const did = Number(sec.querySelector("#pw-dev").value);
      const dname = sec.querySelector("#pw-dev").selectedOptions[0]?.textContent || "";
      const eff = await api(`/api/rmm/policies/effective?deviceId=${did}`);
      Object.assign(t, { ref: { deviceId: did }, name: `Gerät ${dname.replace(/ \(.*\)$/, "")}` });
      t.existing = eff.layers.find((l) => l.scope === "device");
      t.inherited = policyResolve(settings, eff.layers.filter((l) => l.scope !== "device"));
    }
    state.target = t;
  }

  const step1 = {
    title: "Für welche Geräte?",
    hint: "Eine Richtlinie ändert einzelne Werte der Globalen Einstellungen für eine Auswahl von Geräten. Alles, was sie nicht ändert, bleibt geerbt.",
    html: `
      <fieldset class="fieldset-plain stack stack-sm"><legend class="sr-only">Für welche Geräte?</legend>
        ${Object.entries(POLICY_TARGETS).map(([k, t], i) => `<label class="check"><input type="radio" name="pw-scope" value="${k}"${i === 0 ? " checked" : ""}>
          <span><strong>${escapeHtml(t.label)}</strong><br><span class="text-sm muted">${escapeHtml(t.hint)}</span></span></label>`).join("")}
      </fieldset>
      <div class="field" data-pw-for="role"><label for="pw-role">Geräterolle</label>
        <select id="pw-role">${Object.entries(roles).map(([k, l]) => opt(k, l, false)).join("")}</select>
        <span class="hint">Die Rolle erkennt der Agent selbst (Server, Arbeitsplatz, Domain Controller …); ändern lässt sie sich auf der Geräteseite unter Einstellungen › Richtlinie.</span></div>
      <div class="field" data-pw-for="customer location device"><label for="pw-cust">Kunde</label>
        <select id="pw-cust" data-search><option value="">Lädt …</option></select></div>
      <div class="field" data-pw-for="location"><label for="pw-loc">Standort</label><select id="pw-loc"></select></div>
      <div class="field" data-pw-for="device"><label for="pw-dev-q">Gerät suchen</label>
        <input id="pw-dev-q" type="search" placeholder="Name, IP, Seriennummer" autocomplete="off"></div>
      <div class="field" data-pw-for="device"><label for="pw-dev">Gerät</label><select id="pw-dev"><option value="">erst suchen …</option></select></div>`,
    async enter(sec) {
      if (sec.dataset.wired) return;
      sec.dataset.wired = "1";
      const custSel = sec.querySelector("#pw-cust");
      const locSel = sec.querySelector("#pw-loc");
      const devSel = sec.querySelector("#pw-dev");
      const scopeNow = () => sec.querySelector("input[name=pw-scope]:checked").value;
      const fillLocations = async () => {
        if (!custSel.value) { locSel.innerHTML = `<option value="">erst einen Kunden wählen</option>`; return; }
        const r = await api(`/api/customers/${encodeURIComponent(custSel.value)}/locations`).catch(() => ({ locations: [] }));
        const list = r.locations || [];
        locSel.innerHTML = list.length ? list.map((l) => opt(l.id, l.name, false)).join("") : `<option value="">keine Standorte angelegt</option>`;
      };
      const sync = () => {
        const sc = scopeNow();
        sec.querySelectorAll("[data-pw-for]").forEach((el) => { el.hidden = !el.dataset.pwFor.split(" ").includes(sc); });
        custSel.options[0].textContent = sc === "device" ? "alle Kunden" : "Kunde wählen …";
      };
      sec.querySelectorAll("input[name=pw-scope]").forEach((r) => r.addEventListener("change", sync));
      sync();
      custSel.addEventListener("change", () => { fillLocations(); devSel.innerHTML = `<option value="">erst suchen …</option>`; });
      let timer = null;
      sec.querySelector("#pw-dev-q").addEventListener("input", (e) => {
        clearTimeout(timer);
        timer = setTimeout(async () => {
          const qv = e.target.value.trim();
          const p = new URLSearchParams({ q: qv, agent: "any", pageSize: "20" });
          if (custSel.value) p.set("customer", custSel.value);
          const r = qv ? await api(`/api/device-file-list-all?${p}`).catch(() => ({ items: [] })) : { items: [] };
          const list = (r.items || []).filter((i) => i.source === "general");
          devSel.innerHTML = list.length
            ? list.map((i) => opt(i.key.slice(1), `${i.name} (${i.customerName || ""})`, false)).join("")
            : `<option value="">kein Treffer</option>`;
        }, 250);
      });
      const list = await loadCustomers();
      custSel.innerHTML = `<option value="">Kunde wählen …</option>${list.map((c) => opt(c.id, c.name, false)).join("")}`;
      sync();
      await fillLocations();
    },
    check(sec) {
      const sc = sec.querySelector("input[name=pw-scope]:checked")?.value;
      if (!sc) return ["Bitte wählen, für welche Geräte die Richtlinie gilt."];
      if ((sc === "customer" || sc === "location") && !sec.querySelector("#pw-cust").value) return ["Bitte einen Kunden wählen."];
      if (sc === "location" && !Number(sec.querySelector("#pw-loc").value)) return ["Bitte einen Standort wählen (der Kunde braucht dafür einen angelegten Standort)."];
      if (sc === "device" && !Number(sec.querySelector("#pw-dev").value)) return ["Bitte ein Gerät suchen und wählen."];
      return [];
    },
  };

  const step2 = {
    title: "Vorlage wählen",
    hint: "Eine Vorlage füllt die Werte vor — im nächsten Schritt lässt sich alles ändern.",
    html: `<div data-pw-templates class="stack stack-sm"></div>`,
    async enter(sec, state) {
      const t = state.target;
      const fitting = Object.entries(templates).filter(([, tpl]) => !tpl.for || tpl.for.includes(t.scope));
      const suggested = t.existing ? "empty" : (t.scope === "role" && POLICY_ROLE_TEMPLATE[t.role]) || "empty";
      const chosen = state.template && fitting.some(([k]) => k === state.template) ? state.template : suggested;
      sec.querySelector("[data-pw-templates]").innerHTML = `
        <p class="m-0">Richtlinie für <strong>${escapeHtml(t.name)}</strong>${t.existing ? ` — gibt es schon (${policySummaryHtml(settings, t.existing.settings)}). Ihre Werte bleiben; eine Vorlage ersetzt nur, was sie selbst einstellt.` : "."}</p>
        <fieldset class="fieldset-plain stack stack-sm"><legend class="sr-only">Vorlage</legend>
        ${fitting.map(([k, tpl]) => `<label class="check"><input type="radio" name="pw-tpl" value="${escapeHtml(k)}"${k === chosen ? " checked" : ""}>
          <span><strong>${escapeHtml(tpl.label)}</strong>${k === suggested && k !== "empty" ? ` ${rmmStatusBadge("ok", "empfohlen")}` : ""}<br>
          <span class="text-sm muted">${escapeHtml(tpl.description)}</span></span></label>`).join("")}</fieldset>`;
    },
    check(sec, state) {
      state.template = sec.querySelector("input[name=pw-tpl]:checked")?.value || "empty";
      return [];
    },
  };

  const step3 = {
    title: "Werte prüfen und speichern",
    hint: "Felder mit eigenem Wert gelten für diese Geräte. Leere Felder bleiben geerbt — dahinter steht, welcher Wert dann gilt und woher.",
    html: `<div data-pw-fields></div>`,
    async enter(sec, state) {
      const t = state.target;
      const tpl = templates[state.template] || { settings: {} };
      state.ctx = { settings, current: { ...(t.existing ? t.existing.settings : {}), ...tpl.settings }, inherited: t.inherited };
      const box = sec.querySelector("[data-pw-fields]");
      box.classList.add("stack");
      box.innerHTML = `<p class="m-0 text-sm">Richtlinie für <strong>${escapeHtml(t.name)}</strong> · Vorlage: ${escapeHtml(tpl.label || "keine")}</p>
        ${policyInheritFoldHtml()}${policyFieldsHtml(state.ctx)}`;
      policyFieldsWire(box, state.ctx);
    },
    check(sec, state) {
      const errors = policyFieldsCheck(sec, state.ctx);
      if (!errors.length && !Object.keys(policyFieldsCollect(sec, state.ctx)).length) {
        // Leer gespeichert hieße beim Server: bestehende Richtlinie löschen — das geht nur bewusst
        // über „Entfernen" mit Rückfrage, nie still aus dem Assistenten.
        errors.push(state.target.existing
          ? "Alle Werte sind leer. Zum Löschen der Richtlinie „Entfernen“ in der Übersicht verwenden."
          : "Die Richtlinie ändert noch nichts. Stell mindestens einen Wert ein oder geh zurück und wähl eine Vorlage.");
      }
      return errors;
    },
  };

  // Schritt 1 entfällt, wenn das Ziel schon feststeht (Kundenseite): das Ziel wird dann in Schritt 2
  // aufgelöst.
  const steps = preset ? [step2, step3] : [step1, step2, step3];
  if (!preset) {
    const enter2 = step2.enter;
    step2.enter = async (sec, state) => {
      await resolveTarget(sec.closest("form").querySelector('[data-step="0"]'), state);
      return enter2(sec, state);
    };
  } else {
    const enter2 = step2.enter;
    step2.enter = async (sec, state) => {
      if (!state.target) await resolveTarget(null, state);
      return enter2(sec, state);
    };
  }
  return rmmWizard({
    id: "pol-wiz", title: "Richtlinie anlegen", steps, submitLabel: "Richtlinie speichern",
    async onSubmit(form, state) {
      const sec = form.querySelector(`[data-step="${steps.length - 1}"]`);
      const t = state.target;
      await api("/api/rmm/policies", { method: "PUT", body: JSON.stringify({ scope: t.scope, ...t.ref, settings: policyFieldsCollect(sec, state.ctx) }) });
      stackDialog.notice(`Richtlinie für ${t.name} gespeichert.`);
      return t;
    },
  });
}

// --- Übersicht aller Richtlinien (#/rmm/richtlinien) ---------------------------------------------

const RMM_ICON_PLUS = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

async function renderRmmPolicies() {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Richtlinien …");
  const data = await api("/api/rmm/policies");
  const mayEdit = can("rmm.policies.edit");
  const { settings, roles } = data;
  const layers = data.items.map((p) => policyLayerOf(p, roles));
  const globalRow = data.items.find((p) => p.scope === "global");
  const others = data.items.filter((p) => p.scope !== "global");
  const scopeWord = { role: "Geräterolle", customer: "Kunde", location: "Standort", device: "Gerät" };
  const whoText = (p) =>
    p.scope === "role" ? roles[p.role] || p.role
    : p.scope === "customer" ? p.customer_name || `#${p.customer_id}`
    : p.scope === "location" ? p.location_name || `#${p.location_id}`
    : p.device_name || `#${p.general_device_id}`;
  const changed = (p) => `${escapeHtml(rmmAuthorName(p.updated_by) || "–")} · ${escapeHtml(window.stackFormat.date(p.updated_at))}`;

  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm/konfiguration">RMM-Einstellungen</a></div><h1>Richtlinien</h1>
        <p class="measure">Eine Richtlinie legt fest, was der Agent auf den Geräten darf und wie Windows-Updates laufen.
          Die <strong>Globalen Einstellungen</strong> gelten für alle Geräte. Eine Richtlinie für eine Geräterolle, einen Kunden,
          einen Standort oder ein einzelnes Gerät ändert davon nur einzelne Werte — alles andere wird <strong>geerbt</strong>.</p></div>
      ${mayEdit ? `<div class="view-header-actions"><button type="button" class="btn btn-primary" data-new data-shortcut="new">${RMM_ICON_PLUS}Richtlinie anlegen</button></div>` : ""}
    </div>
    <section class="card stack">
      <div class="card-head"><h2 class="m-0">Globale Einstellungen</h2>
        ${mayEdit ? `<button type="button" class="btn btn-secondary btn-sm" data-edit-global>Bearbeiten …</button>` : ""}</div>
      <p class="m-0 text-sm">Gelten für alle Geräte aller Kunden. Geändert gegenüber der Werkseinstellung:
        ${policySummaryHtml(settings, globalRow && globalRow.settings, "nichts — es gilt überall die Werkseinstellung")}</p>
      <p class="m-0 text-sm">${globalRow && (globalRow.rules || []).length && window.dokuGrundschutz
        ? `${escapeHtml(window.dokuGrundschutz.rulesSummaryText(globalRow.rules))} — Grundschutz für alle Geräte (Reiter „Soll-Vorgaben“).`
        : "Keine Soll-Vorgaben für alle Geräte. Den Grundschutz (verbotene Software, Virenschutz, BitLocker …) legst du im Reiter „Soll-Vorgaben“ fest."}</p>
      <p class="m-0 text-sm muted">Reihenfolge: Globale Einstellungen → Geräterolle → Kunde → Standort → Gerät. Die genaueste Richtlinie gewinnt.</p>
      ${policyInheritFoldHtml()}
    </section>
    <section class="mt-4 card">
      <h2 class="mt-0">Richtlinien</h2>
      ${others.length ? `<div class="table-scroll"><table class="data-table is-cards" id="pol-table">
        <caption class="sr-only">Richtlinien</caption>
        <thead><tr><th scope="col">Gilt für</th><th scope="col">Art</th><th scope="col">Ändert</th><th scope="col">Geändert</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${others.map((p) => {
          const layer = policyLayerOf(p, roles);
          const href = policyLayerHref(layer);
          const name = escapeHtml(whoText(p));
          const open = mayEdit ? `<button type="button" class="row-link" data-edit="${p.id}">${name}</button>` : href ? `<a class="row-link" href="${href}">${name}</a>` : name;
          return `<tr data-row-menu="" data-customer-id="${p.owner_customer_id || ""}">
            <th scope="row" data-label="Gilt für">${open}</th>
            <td data-label="Art">${cardCellHtml(`${escapeHtml(scopeWord[p.scope] || p.scope)}${p.scope === "location" || p.scope === "device" ? `<div class="text-xs muted">${escapeHtml(p.customer_name || "")}</div>` : ""}`)}</td>
            <td data-label="Ändert" class="text-sm">${cardCellHtml(`${policySummaryHtml(settings, p.settings, (p.rules || []).length ? "keine Einstellung" : "ändert nichts")}${(p.rules || []).length && window.dokuGrundschutz ? `<div class="text-xs muted">${escapeHtml(window.dokuGrundschutz.rulesSummaryText(p.rules))}</div>` : ""}`)}</td>
            <td data-label="Geändert" class="text-xs muted">${changed(p)}</td>
            <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${whoText(p)}`) : ""}<div data-row-actions hidden>
              ${mayEdit ? `<button type="button" class="btn btn-ghost btn-sm" data-edit="${p.id}">Bearbeiten</button>` : ""}
              ${href && p.scope !== "role" ? `<a class="btn btn-ghost btn-sm" href="${href}">${p.scope === "device" ? "Am Gerät anzeigen" : "Beim Kunden anzeigen"}</a>` : ""}
              ${mayEdit ? `<button type="button" class="btn btn-danger btn-sm" data-remove="${p.id}">Entfernen …</button>` : ""}</div></td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>` : `<div class="empty-state"><p>Noch keine Richtlinie — alle Geräte folgen den Globalen Einstellungen.</p>
        ${mayEdit ? `<button type="button" class="btn btn-primary" data-new>${RMM_ICON_PLUS}Erste Richtlinie anlegen</button>` : ""}</div>`}
    </section>`;

  const refFor = (p) =>
    p.scope === "role" ? { role: p.role }
    : p.scope === "customer" ? { customerId: p.customer_id }
    : p.scope === "location" ? { locationId: p.location_id }
    : p.scope === "device" ? { deviceId: p.general_device_id } : {};
  // Was ohne diese Ebene gälte: Global für Rolle und Kunde, dazu der Kunde beim Standort; beim
  // Gerät rechnet der Server (Rolle und Standort des Geräts kennt nur er).
  const inheritedFor = async (p) => {
    if (p.scope === "global") return policyResolve(settings, []);
    if (p.scope === "device") {
      const eff = await api(`/api/rmm/policies/effective?deviceId=${p.general_device_id}`);
      return policyResolve(settings, eff.layers.filter((l) => l.scope !== "device"));
    }
    const up = layers.filter((l) => l.scope === "global" || (p.scope === "location" && l.scope === "customer" && l.customerId === p.owner_customer_id));
    return policyResolve(settings, up);
  };
  // Soll-Vorgaben darüber (für „geerbt: …“) — dieselbe Auswahl wie bei den Einstellungen.
  const rulesAboveFor = async (p) => {
    if (p.scope === "global") return [];
    if (p.scope === "device") {
      const eff = await api(`/api/rmm/policies/effective?deviceId=${p.general_device_id}`);
      return eff.layers.filter((l) => l.scope !== "device");
    }
    return layers.filter((l) => l.scope === "global" || (p.scope === "location" && l.scope === "customer" && l.customerId === p.owner_customer_id));
  };
  const edit = async (p) => {
    const layer = policyLayerOf(p, roles);
    const saved = await rmmEditPolicyLayer({
      title: p.scope === "global" ? "Globale Einstellungen" : layer.label, scope: p.scope, ref: refFor(p),
      target: p.scope === "global" ? "" : `${scopeWord[p.scope]} ${whoText(p)}`,
      current: p.settings || {}, inherited: await inheritedFor(p), settings, removable: p.scope !== "global",
      rules: Array.isArray(p.rules) ? p.rules : [], rulesAbove: await rulesAboveFor(p), ruleCatalog: data,
    });
    if (saved) renderRmmPolicies();
  };
  view.querySelector("[data-edit-global]")?.addEventListener("click", () => edit(globalRow || { scope: "global", settings: {} }));
  view.querySelectorAll("[data-edit]").forEach((btn) => btn.addEventListener("click", () => {
    const p = data.items.find((x) => String(x.id) === btn.dataset.edit);
    if (p) edit(p).catch((err) => stackDialog.error(err.message));
  }));
  view.querySelectorAll("[data-remove]").forEach((btn) => btn.addEventListener("click", async () => {
    const p = data.items.find((x) => String(x.id) === btn.dataset.remove);
    if (p && await rmmRemovePolicy({ scope: p.scope, ref: refFor(p), name: policyLayerOf(p, roles).label })) renderRmmPolicies();
  }));
  view.querySelectorAll("[data-new]").forEach((btn) => btn.addEventListener("click", async () => {
    const done = await rmmPolicyWizard({ catalog: data, rows: data.items });
    if (done) renderRmmPolicies();
  }));
}
