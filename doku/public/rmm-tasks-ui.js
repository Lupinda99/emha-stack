// Geplante Aufgaben am Gerät (Agent 2.9, Paket B — Abgleich Nr. 33): ansehen, ausführen, ein-/ausschalten,
// löschen, anlegen. Befehle TASK_* aus dem Katalog (doku/rmm/command-state.js), ausgeführt vom Agenten
// (Tools/TaskTools.cs). Geladen NACH rmm-tools-ui.js (rmmRun, rmmDialog, rmmStatusBadge, rmmRunAsFieldHtml).
//
// Rechte wie bei Diensten: ansehen rmm.service.read, ausführen/schalten/löschen rmm.service.control.
// Anlegen hinterlegt einen Befehl, der später als SYSTEM laufen kann — Skriptrecht rmm.script.run und
// eine Signatur (signaturpflichtig wie Skripte). Angelegt wird nur unter \EMHA\Aufgaben\.
"use strict";

const TASK_STATE = { bereit: ["ok", "bereit"], "läuft": ["info", "läuft"], ausgeschaltet: ["info", "ausgeschaltet"], wartet: ["warn", "wartet"] };
const TASK_TRIGGERS = [["daily", "Täglich"], ["weekly", "Wöchentlich"], ["once", "Einmal"], ["logon", "Bei Anmeldung"], ["startup", "Beim Systemstart"]];
const TASK_GUARDED = /^\\Microsoft\\Windows\\(?:Windows Defender|WindowsUpdate|UpdateOrchestrator|WaaSMedic|Backup|FileHistory|SystemRestore|ExploitGuard)\\/i;
const TASK_DAYS =[["MON", "Montag"], ["TUE", "Dienstag"], ["WED", "Mittwoch"], ["THU", "Donnerstag"], ["FRI", "Freitag"], ["SAT", "Samstag"], ["SUN", "Sonntag"]];

function taskResultBadge(t) {
  if (t.lastResult === null || t.lastResult === undefined) return rmmStatusBadge("info", "–");
  if (/^Fehler/.test(t.resultText)) return rmmStatusBadge("danger", t.resultText);
  return rmmStatusBadge(t.lastResult === 0 ? "ok" : "info", t.resultText);
}

function renderTasksTool(panel, agent) {
  if (!rmmAgentAtLeast(agent, "2.9.0")) {
    panel.innerHTML = `<div class="empty-state"><h2>Ab Agent 2.9</h2>
      <p>Geplante Aufgaben zeigt und ändert der Agent ab Version 2.9. Dieses Gerät meldet ${escapeHtml(agent.agent_version || "keine Version")}.</p></div>`;
    return;
  }
  const state = { items: null, filter: "", includeMicrosoft: false, at: null };
  const mayControl = can("rmm.service.control");
  const mayCreate = can("rmm.script.run");

  async function load() {
    panel.innerHTML = loadingHtml("Lädt geplante Aufgaben …");
    try {
      const c = await rmmRun(agent.id, "TASK_LIST", state.includeMicrosoft ? { includeMicrosoft: true } : {}, {
        onWaiting: () => { panel.innerHTML = `<p class="muted" role="status">Warte auf den Agenten …</p>`; },
      });
      if (c.status !== "success" || !c.result) {
        panel.innerHTML = rmmErrorHtml(rmmFailureText(c));
        panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
        return;
      }
      state.items = c.result.tasks || [];
      state.at = new Date(c.finished_at || Date.now());
      draw();
    } catch (err) {
      panel.innerHTML = rmmErrorHtml(err.message);
      panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
    }
  }

  function draw() {
    const q = state.filter.trim().toLowerCase();
    const list = state.items.filter((t) => !q || `${t.path} ${t.action} ${t.runAs} ${t.trigger}`.toLowerCase().includes(q));
    const failing = state.items.filter((t) => /^Fehler/.test(t.resultText)).length;
    const fmt = (iso) => (iso ? new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "–");
    panel.innerHTML = `
      <div class="toolbar">
        <input type="search" class="tool-search" aria-label="Aufgaben durchsuchen" placeholder="Name, Programm, Konto" value="${escapeHtml(state.filter)}">
        <label class="check"><input type="checkbox" data-ms ${state.includeMicrosoft ? "checked" : ""}> Aufgaben von Windows zeigen</label>
        <span class="spacer"></span>
        <span class="text-sm muted">${list.length} von ${state.items.length}${failing ? ` · ${failing} mit Fehler` : ""}${state.items.some((t) => t.writable) ? ` · ${state.items.filter((t) => t.writable).length} mit beschreibbarem Programm` : ""} · Stand ${escapeHtml(state.at.toLocaleTimeString("de-DE"))}</span>
        ${mayCreate ? `<button type="button" class="btn btn-ghost btn-sm" data-create>Aufgabe anlegen …</button>` : ""}
        <button type="button" class="btn btn-ghost btn-sm" data-reload>${RMM_ICON_REFRESH} Aktualisieren</button>
      </div>
      <div class="table-scroll">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Geplante Aufgaben auf diesem Gerät</caption>
        <thead><tr><th scope="col">Aufgabe</th><th scope="col">Status</th><th scope="col">Auslöser</th><th scope="col">Letzter Lauf</th>
          <th scope="col">Nächster Lauf</th><th scope="col">Konto</th>${mayControl ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
        <tbody>
          ${list.slice(0, 500).map((t) => {
            const [kind, text] = TASK_STATE[t.state] || ["info", t.state || "unbekannt"];
            const actions = [];
            if (mayControl && !t.protected) {
              actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-task="run" data-path="${escapeHtml(t.path)}">Ausführen</button>`);
              // Schutz-Aufgaben von Windows (Virenschutz, Updates, Sicherung) nur ausführen — Server und Agent
              // lehnen Aus/Löschen ab (command-state.js taskChangeError).
              const guarded = TASK_GUARDED.test(t.path);
              if (t.state === "ausgeschaltet") actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-task="on" data-path="${escapeHtml(t.path)}">Einschalten</button>`);
              else if (!guarded) actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-task="off" data-path="${escapeHtml(t.path)}">Ausschalten</button>`);
              if (!guarded && !/^\\Microsoft\\/i.test(t.path)) actions.push(`<button type="button" class="btn btn-ghost btn-sm" data-task="delete" data-path="${escapeHtml(t.path)}">Löschen …</button>`);
            }
            return `<tr>
              <th scope="row" data-label="Aufgabe"><span>${escapeHtml(t.name)}</span>
                <div class="text-xs muted mono break-all">${escapeHtml(t.folder)}</div>
                ${t.writable ? `<div class="text-xs">${rmmStatusBadge("warn", "Programm inzwischen beschreibbar")} <span class="muted">${escapeHtml(t.writable)} — läuft als SYSTEM</span></div>` : ""}
                ${t.action ? `<details class="fold"><summary class="text-xs muted">Aktion</summary><div class="text-xs mono break-all">${escapeHtml(t.action)}</div></details>` : ""}</th>
              <td data-label="Status">${cardCellHtml(rmmStatusBadge(kind, text))}</td>
              <td data-label="Auslöser" class="text-sm">${escapeHtml(t.trigger || "–")}</td>
              <td data-label="Letzter Lauf">${cardCellHtml(`<div class="text-sm">${escapeHtml(fmt(t.lastRun))}</div>${taskResultBadge(t)}`)}</td>
              <td data-label="Nächster Lauf" class="text-sm">${escapeHtml(fmt(t.nextRun))}</td>
              <td data-label="Konto" class="text-xs">${escapeHtml(t.runAs)}${t.highest ? " · höchste Rechte" : ""}</td>
              ${mayControl ? `<td data-label="Aktionen"><div class="cluster">${t.protected ? '<span class="text-xs muted">Agent</span>' : actions.join("")}</div></td>` : ""}
            </tr>`;
          }).join("")}
        </tbody>
      </table>
      </div>
      ${list.length === 0 ? `<p class="muted">Keine Aufgabe passt zum Filter.</p>` : ""}
      ${list.length > 500 ? `<p class="muted">Die ersten 500 von ${list.length} — Suche eingrenzen.</p>` : ""}`;

    const search = panel.querySelector(".tool-search");
    search.addEventListener("input", () => {
      state.filter = search.value;
      const pos = search.selectionStart;
      draw();
      const again = panel.querySelector(".tool-search");
      again.focus();
      again.setSelectionRange(pos, pos);
    });
    panel.querySelector("[data-ms]").addEventListener("change", (e) => { state.includeMicrosoft = e.target.checked; load(); });
    panel.querySelector("[data-reload]").addEventListener("click", load);
    panel.querySelector("[data-create]")?.addEventListener("click", create);
    panel.querySelectorAll("[data-task]").forEach((btn) => btn.addEventListener("click", () => act(btn)));
  }

  async function act(btn) {
    const path = btn.dataset.path;
    const action = btn.dataset.task;
    const type = { run: "TASK_RUN", on: "TASK_ENABLE", off: "TASK_ENABLE", delete: "TASK_DELETE" }[action];
    const params = { path, ...(action === "on" ? { enabled: true } : action === "off" ? { enabled: false } : {}) };
    const question = {
      run: [`Aufgabe „${path}“ jetzt ausführen?`, "Ausführen"],
      off: [`Aufgabe „${path}“ ausschalten? Sie läuft dann nicht mehr von selbst.`, "Ausschalten"],
      delete: [`Aufgabe „${path}“ endgültig löschen?`, "Löschen"],
    }[action];
    if (question && !await stackDialog.confirm(question[0], { title: "Geplante Aufgabe", confirmLabel: question[1] })) return;
    btn.disabled = true;
    btn.textContent = "Läuft …";
    try {
      const c = await rmmRun(agent.id, type, params);
      if (!c.held && c.status !== "success") stackDialog.error(rmmFailureText(c));
    } catch (err) {
      stackDialog.error(err.message);
    }
    load();
  }

  async function create() {
    const answer = await rmmTaskCreateDialog(agent);
    if (!answer) return;
    try {
      const c = await rmmRun(agent.id, "TASK_CREATE", answer);
      if (c.held) return;
      if (c.status === "success") stackDialog.notice(c.output || "Aufgabe angelegt."); else stackDialog.error(rmmFailureText(c));
    } catch (err) {
      stackDialog.error(err.message);
    }
    load();
  }

  load();
}

// Anlegen-Dialog. Liefert die Parameter für TASK_CREATE oder null.
function rmmTaskCreateDialog(agent) {
  const opts = (list, sel) => list.map(([v, l]) => `<option value="${v}" ${v === sel ? "selected" : ""}>${l}</option>`).join("");
  return rmmDialog(`
    <h2>Geplante Aufgabe anlegen</h2>
    <form id="task-form" class="stack" novalidate>
      <p class="m-0 text-sm muted">Die Aufgabe entsteht im Ordner \\EMHA\\Aufgaben\\ der Aufgabenplanung. Eine Aufgabe gleichen Namens wird nicht überschrieben.</p>
      <div class="field-row">
        <div class="field"><label for="task-name">Name</label><input id="task-name" required maxlength="100" autocomplete="off"></div>
        <div class="field"><label for="task-folder">Unterordner <span class="muted">(optional)</span></label><input id="task-folder" maxlength="60" autocomplete="off"></div>
      </div>
      <div class="field"><label for="task-command">Programm (.exe)</label>
        <input id="task-command" class="mono" required autocomplete="off" spellcheck="false" placeholder="C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe">
        <p class="hint">Nur unter „Programme“ oder im Windows-Ordner, und nur, wenn kein normaler Benutzer die Datei ändern kann.</p></div>
      <div class="field"><label for="task-args">Argumente <span class="muted">(optional)</span></label>
        <input id="task-args" class="mono" maxlength="2000" autocomplete="off" spellcheck="false"></div>
      <div class="field-row">
        <div class="field"><label for="task-trigger">Auslöser</label><select id="task-trigger">${opts(TASK_TRIGGERS, "daily")}</select></div>
        <div class="field" data-for="daily weekly once"><label for="task-time">Uhrzeit</label><input id="task-time" type="time" value="03:00"></div>
        <div class="field" data-for="weekly" hidden><label for="task-day">Wochentag</label><select id="task-day">${opts(TASK_DAYS, "MON")}</select></div>
        <div class="field" data-for="once" hidden><label for="task-date">Datum</label><input id="task-date" type="date"></div>
      </div>
      ${rmmRunAsFieldHtml("task-runas", agent, { hint: "Als angemeldeter Benutzer läuft die Aufgabe für den, der gerade angemeldet ist; ohne Anmeldung gar nicht." })}
      <label class="check"><input type="checkbox" id="task-highest"> Mit höchsten Rechten (nur als Benutzer; ein Administrator bekommt dann seine vollen Rechte)</label>
      <p class="form-error field-error" id="task-error" role="alert" hidden></p>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Anlegen</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "task-form", (form) => {
    const v = (id) => form.querySelector(id).value.trim();
    const err = form.querySelector("#task-error");
    const fail = (text) => { stackDialog.fieldError(errorScope(err), text); return undefined; };
    const trigger = v("#task-trigger");
    const runAs = v("#task-runas");
    const p = { name: v("#task-name"), trigger, command: v("#task-command"), runAs };
    if (!/^[A-Za-z0-9ÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß ._-]{0,99}$/.test(p.name)) return fail("Name: Buchstaben, Ziffern, Leerzeichen, Punkt, Unterstrich, Bindestrich.");
    if (v("#task-folder")) {
      if (!/^[A-Za-z0-9ÄÖÜäöüß][A-Za-z0-9ÄÖÜäöüß ._-]{0,59}$/.test(v("#task-folder"))) return fail("Unterordner: dieselben Zeichen wie der Name, keine Schrägstriche.");
      p.folder = v("#task-folder");
    }
    if (!RMM_EXE_PATH.test(p.command)) return fail("Programm: vollständiger Pfad zu einer .exe.");
    if (form.querySelector("#task-args").value) p.args = form.querySelector("#task-args").value;
    if (["daily", "weekly", "once"].includes(trigger)) {
      if (!/^\d\d:\d\d$/.test(v("#task-time"))) return fail("Uhrzeit fehlt.");
      p.time = v("#task-time");
    }
    if (trigger === "weekly") p.day = v("#task-day");
    if (trigger === "once") {
      if (!/^\d{4}-\d\d-\d\d$/.test(v("#task-date"))) return fail("Datum fehlt.");
      p.date = v("#task-date");
    }
    if (runAs === "user" && trigger === "startup") return fail("Beim Systemstart ist niemand angemeldet — als SYSTEM anlegen.");
    if (runAs === "user" && form.querySelector("#task-highest").checked) p.highest = true;
    return p;
  }, (form) => {
    const trig = form.querySelector("#task-trigger");
    const sync = () => form.querySelectorAll("[data-for]").forEach((el) => { el.hidden = !el.dataset.for.split(" ").includes(trig.value); });
    trig.addEventListener("change", sync);
    sync();
  }, { wide: true });
}

RMM_TOOLS.push({ key: "aufgaben", label: "Geplante Aufgaben", group: "System", perm: "rmm.service.read", render: renderTasksTool });
