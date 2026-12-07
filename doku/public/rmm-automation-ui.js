// Skriptbibliothek, Skript- und Befehlsläufe am Gerät, Jobs, Massenaktionen
// (Masterplan Kap. 65, 67, 73, 86–89, 93, 126). Agent-Ausbau 2026-09-23.
//
// Geladen NACH app.js und rmm-tools-ui.js; `api`, `escapeHtml`, `can`, `loadingHtml`, `openDialog`,
// `closeDialog`, `rmmRun`, `rmmDialog`, `rmmStatusBadge`, `rmmErrorHtml`, `RMM_TOOLS` kommen von dort.
"use strict";

const SCRIPT_LANG = { powershell: "PowerShell", cmd: "CMD" };
const RUN_STATUS = {
  queued: ["info", "wartet"], delivered: ["info", "zugestellt"], running: ["warn", "läuft"],
  success: ["ok", "erfolgreich"], failed: ["danger", "fehlgeschlagen"], warning: ["warn", "Warnung"],
  expired: ["warn", "abgelaufen"], cancelled: ["info", "abgebrochen"], pending: ["info", "wartet"], skipped: ["warn", "übersprungen"],
  held: ["warn", "gehalten"], awaiting_signature: ["info", "wartet auf Signatur"],
};
const RUN_TRIGGER = { manual: "von Hand", schedule: "Zeitplan", onboarding: "Onboarding", "mass-action": "Massenaktion", retry: "Wiederholung" };

// Stufenweise Ausrollung (Tiefe-Runde R9): Felder und Auslesen, gemeinsam für Job-Start und Massenaktion.
function rolloutFieldsHtml(prefix) {
  return `<details class="fold" id="${prefix}-rollout"><summary>Stufenweise ausrollen</summary>
    <div class="mt-2 stack">
      <label class="check"><input type="checkbox" id="${prefix}-ro-on"> Erst eine Testgruppe, dann der Rest</label>
      <div class="field-row">
        <div class="field"><label for="${prefix}-ro-n">Testgruppe (Geräte)</label><input id="${prefix}-ro-n" type="number" min="1" max="1000" value="3"><span class="hint">Die ersten Geräte nach Name.</span></div>
        <div class="field"><label for="${prefix}-ro-max">Erlaubte Fehler in der Testgruppe (%)</label><input id="${prefix}-ro-max" type="number" min="0" max="100" value="0"><span class="hint">Mehr Fehler stoppen den Rest.</span></div>
      </div>
      <label class="check"><input type="checkbox" id="${prefix}-ro-auto"> Rest automatisch freigeben, wenn die Testgruppe gut durchläuft</label>
    </div></details>`;
}
function readRolloutFields(root, prefix) {
  if (!root.querySelector(`#${prefix}-ro-on`)?.checked) return null;
  return {
    testCount: Number(root.querySelector(`#${prefix}-ro-n`).value),
    maxFailPercent: Number(root.querySelector(`#${prefix}-ro-max`).value || 0),
    auto: root.querySelector(`#${prefix}-ro-auto`).checked,
  };
}
const runBadge = (status) => { const [k, t] = RUN_STATUS[status] || ["info", status]; return rmmStatusBadge(k, t); };
const fmtTime = (t) => window.stackFormat.dateTimeSeconds(t);

// Auge und Kopieren für geheime Felder (Bauregel 4: maskiert, aufdecken, kopieren) — EYE_ICON und
// COPY_ICON kommen aus app.js (dieselben Symbole wie bei den Zugängen).

// Formularfelder für die Parameter einer Skriptversion. prefix trennt mehrere Formulare.
// stored: Namen geheimer Parameter, für die ein Wert gespeichert ist (Job bearbeiten).
function scriptArgsFieldsHtml(parameters, prefix, values = {}, stored = []) {
  if (!parameters || parameters.length === 0) return `<p class="m-0 muted">Dieses Skript hat keine Parameter.</p>`;
  return parameters.map((p) => {
    const id = `${prefix}-${p.name}`;
    const label = `${escapeHtml(p.label || p.name)}${p.required ? " *" : ""}`;
    const v = values[p.name] !== undefined ? values[p.name] : p.default !== undefined ? p.default : "";
    const hint = `<p class="hint">Im Skript als <code>${p.type === "secret" ? "" : "$"}${escapeHtml(p.type === "secret" ? `$env:EMHA_${p.name.toUpperCase()}` : p.name)}</code>${p.type === "secret" ? " — wird verschlüsselt übertragen und nirgends angezeigt" : ""}</p>`;
    if (p.type === "boolean") {
      return `<div class="field"><label class="check"><input type="checkbox" id="${id}" data-arg="${escapeHtml(p.name)}" data-type="boolean" ${v === true ? "checked" : ""}> ${label}</label>${hint}</div>`;
    }
    if (p.type === "choice") {
      return `<div class="field"><label for="${id}">${label}</label><select id="${id}" data-arg="${escapeHtml(p.name)}" data-type="choice">
        ${p.required ? "" : '<option value="">–</option>'}${p.choices.map((c) => `<option ${String(v) === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}</select>${hint}</div>`;
    }
    if (p.type === "secret") {
      return `<div class="field"><label for="${id}">${label}</label>
        <div class="cluster secret-field" style="flex-wrap:nowrap;">
          <input id="${id}" type="password" autocomplete="off" data-arg="${escapeHtml(p.name)}" data-type="secret" style="flex:1;"
                 ${stored.includes(p.name) ? 'placeholder="gespeichert — leer lassen, um ihn zu behalten"' : ""}>
          <button type="button" class="icon-btn" data-reveal="${id}" aria-label="Wert anzeigen" aria-pressed="false">${EYE_ICON}</button>
          <button type="button" class="icon-btn" data-copy="${id}" aria-label="Wert kopieren">${COPY_ICON}</button>
        </div>${hint}</div>`;
    }
    return `<div class="field"><label for="${id}">${label}</label>
      <input id="${id}" ${p.type === "number" ? 'inputmode="decimal"' : ""} data-arg="${escapeHtml(p.name)}" data-type="${p.type}" value="${escapeHtml(String(v))}">${hint}</div>`;
  }).join("");
}

function wireSecretButtons(root) {
  root.querySelectorAll("[data-reveal]").forEach((b) => b.addEventListener("click", () => {
    const input = document.getElementById(b.dataset.reveal);
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    b.setAttribute("aria-pressed", String(show));
    b.setAttribute("aria-label", show ? "Wert verbergen" : "Wert anzeigen");
  }));
  root.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
    const input = document.getElementById(b.dataset.copy);
    try { await navigator.clipboard.writeText(input.value); b.setAttribute("aria-label", "Kopiert"); } catch { /* kein Zugriff aufs Clipboard */ }
  }));
}

function collectArgs(root) {
  const args = {};
  root.querySelectorAll("[data-arg]").forEach((el) => {
    if (el.dataset.type === "boolean") args[el.dataset.arg] = el.checked;
    else if (el.value !== "") args[el.dataset.arg] = el.dataset.type === "number" ? Number(el.value.replace(",", ".")) : el.value;
  });
  return args;
}

// Wert für <input type="datetime-local"> in ORTSZEIT. toISOString() wäre UTC, das Feld liest aber
// Ortszeit zurück — jedes Speichern verschob den Termin um ein, zwei Stunden (Review Befund 4).
function localDateTimeValue(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function outputBlockHtml(text) {
  if (!text) return `<p class="m-0 muted">(keine Ausgabe)</p>`;
  return `<pre class="run-output">${escapeHtml(text)}</pre>`;
}

// --- Werkzeuge am Gerät: Skripte und Befehl ------------------------------------------------------

function renderScriptsTool(panel, agent) {
  panel.innerHTML = loadingHtml("Lädt Skripte …");
  let list = [];
  let selected = null;
  let category = "";

  async function load() {
    try {
      const [lib, runs] = await Promise.all([api("/api/rmm/scripts"), api(`/api/agents/${agent.id}/script-runs`)]);
      list = lib.items.filter((s) => s.version_id);
      draw(runs.items);
    } catch (err) {
      panel.innerHTML = rmmErrorHtml(err.message, false);
    }
  }

  const SC = window.dokuScriptCategory;
  const scriptOptions = () => SC.scriptOptionsHtml(list, {
    selectedId: selected ? selected.id : null, category, esc: escapeHtml,
    label: (s) => `${s.name} (v${s.version}, ${SCRIPT_LANG[s.language]})`,
  });

  function draw(runs) {
    panel.innerHTML = `
      <section class="card stack">
        <h2 class="m-0">Skript ausführen</h2>
        ${list.length === 0 ? `<p class="m-0 muted">Die Bibliothek ist leer. ${can("rmm.scripts.edit") ? '<a href="#/rmm/skripte">Skript anlegen</a>' : ""}</p>` : `
        <form id="run-form" class="stack">
          ${SC.categorySelectHtml(list, category, escapeHtml) ? `<div class="field"><label for="run-cat">Kategorie</label>
            <select id="run-cat">${SC.categorySelectHtml(list, category, escapeHtml)}</select></div>` : ""}
          <div class="field"><label for="run-script">Skript</label>
            <select id="run-script">${scriptOptions()}</select></div>
          <div id="run-args" class="stack"></div>
          ${rmmRunAsFieldHtml("run-runas", agent, { hint: "Als angemeldeter Benutzer läuft das Skript in dessen Sitzung mit seinen Rechten. Skripte mit geheimen Parametern laufen nur als SYSTEM." })}
          <p class="field-error" id="run-error" role="alert" hidden></p>
          <div class="cluster"><button type="submit" class="btn btn-primary" id="run-go" disabled>Ausführen</button>
            <span class="text-sm muted">Nur wo die Richtlinie Skripte erlaubt.</span></div>
        </form>`}
      </section>
      <section class="mt-4 card">
        <h2 class="mt-0">Letzte Läufe</h2>
        ${runsListHtml(runs)}
      </section>`;
    const sel = panel.querySelector("#run-script");
    if (!sel) return;
    const argsBox = panel.querySelector("#run-args");
    const go = panel.querySelector("#run-go");
    const showArgs = () => {
      selected = list.find((s) => String(s.id) === sel.value) || null;
      go.disabled = !selected;
      argsBox.innerHTML = selected ? scriptArgsFieldsHtml(selected.parameters || [], "arg") : "";
      wireSecretButtons(argsBox);
    };
    sel.addEventListener("change", showArgs);
    // Kategorie gewählt: nur deren Skripte; die Auswahl bleibt, wenn das Skript dort liegt, sonst leer.
    panel.querySelector("#run-cat")?.addEventListener("change", (e) => {
      category = e.target.value;
      if (!SC.selectedStays(list, sel.value || null, category)) sel.value = "";
      selected = list.find((s) => String(s.id) === sel.value) || null;
      sel.innerHTML = scriptOptions();
      showArgs();
    });
    showArgs();
    wireRunDetails(panel);
    panel.querySelector("#run-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!selected) return;
      const err = panel.querySelector("#run-error");
      err.hidden = true;
      if (!await stackDialog.confirm(`„${selected.name}" v${selected.version} auf diesem Gerät ausführen?`)) return;
      go.disabled = true;
      go.textContent = "Läuft …";
      try {
        // Ohne wait: die Antwort samt Hinweis („Unsigniert gesendet …“, Modus warnen) kommt sofort, nicht erst nach der Zustellung;
        // danach höchstens 25 s auf das Ergebnis (wie rmmRun in rmm-tools-ui.js).
        const runAs = panel.querySelector("#run-runas").value;
        const r = await api(`/api/agents/${agent.id}/scripts/run`, { method: "POST", body: JSON.stringify({
          versionId: selected.version_id, args: collectArgs(argsBox), ...(runAs === "user" ? { runAs } : {}) }) });
        if (!rmmHoldNotice(r) && r && r.id && !r.done) await api(`/api/commands/${r.id}?wait=25`).catch(() => null);
        const runs = await api(`/api/agents/${agent.id}/script-runs`);
        draw(runs.items);
      } catch (ex) {
        err.textContent = ex.message;
        err.hidden = false;
        go.disabled = false;
        go.textContent = "Ausführen";
      }
    });
  }

  load();
}

function runsListHtml(runs) {
  if (!runs || runs.length === 0) return `<p class="m-0 muted">Noch keine Läufe.</p>`;
  return `<ul class="run-list">${runs.map((r) => {
    const what = r.type === "RUN_SCRIPT" ? `${escapeHtml(r.script_name || "Skript")} v${r.script_version || "?"}` : r.type === "RUN_POWERSHELL" ? "PowerShell" : "CMD";
    const cmd = r.type !== "RUN_SCRIPT" && r.params && r.params.command ? r.params.command.split(/\r?\n/)[0].slice(0, 80) : "";
    return `<li class="run-item">
      <details class="fold">
        <summary><span class="cluster" style="display:inline-flex;">${runBadge(r.status)} <strong>${what}</strong>${cmd ? ` <code>${escapeHtml(cmd)}</code>` : ""}
          <span class="text-xs muted">${escapeHtml(fmtTime(r.created_at))} · ${escapeHtml(r.created_by || "")}${r.params && r.params.runAs === "user" ? " · als angemeldeter Benutzer" : ""}${Number.isInteger(r.exit_code) ? ` · Exit ${r.exit_code}` : ""}</span></span></summary>
        ${r.type !== "RUN_SCRIPT" && r.params && r.params.command ? `<pre class="run-output is-command">${escapeHtml(r.params.command)}</pre>` : ""}
        ${window.dokuSigning && r.signature_info ? `<p class="run-signature text-sm m-0">${window.dokuSigning.commandSignatureHtml(r.signature_info)}</p>` : ""}
        ${outputBlockHtml(r.output)}
      </details></li>`;
  }).join("")}</ul>`;
}

function wireRunDetails() { /* <details> braucht kein Skript — Platzhalter für künftiges Nachladen */ }

// Job-Modus-Konsole (Kap. 86): ein Befehl → Ergebnis. Kein Live-Terminal — das ist ein eigenes
// Werkzeug über den Echtzeitkanal.
function renderCommandTool(panel, agent) {
  const shells = [
    ...(can("rmm.terminal.powershell") ? [["RUN_POWERSHELL", "PowerShell"]] : []),
    ...(can("rmm.terminal.cmd") ? [["RUN_CMD", "CMD"]] : []),
  ];
  panel.innerHTML = `
    <section class="card stack">
      <form id="cmd-form" class="stack">
        <div class="field-row">
          <div class="field"><label for="cmd-shell">Shell</label><select id="cmd-shell">${shells.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></div>
          <div class="field"><label for="cmd-timeout">Zeitlimit (Sekunden)</label><input id="cmd-timeout" type="number" min="10" max="3600" value="120"></div>
          ${rmmRunAsFieldHtml("cmd-runas", agent)}
        </div>
        <div class="field"><label for="cmd-text">Befehl</label>
          <textarea id="cmd-text" rows="5" class="mono" spellcheck="false" placeholder="Get-Service | Where-Object Status -eq 'Stopped'"></textarea>
          <p class="hint">Läuft ohne Fenster und ohne Eingabe. Strg+Enter führt aus.</p></div>
        <p class="field-error" id="cmd-error" role="alert" hidden></p>
        <div class="cluster"><button type="submit" class="btn btn-primary" id="cmd-go">Ausführen</button></div>
      </form>
    </section>
    <section class="mt-4 card"><h2 class="mt-0">Verlauf</h2><div id="cmd-runs">${loadingHtml("Lädt …")}</div></section>`;
  const runsBox = panel.querySelector("#cmd-runs");
  const loadRuns = async () => {
    try { runsBox.innerHTML = runsListHtml((await api(`/api/agents/${agent.id}/script-runs`)).items.filter((r) => r.type !== "RUN_SCRIPT")); }
    catch (err) { runsBox.innerHTML = rmmErrorHtml(err.message, false); }
  };
  loadRuns();
  const form = panel.querySelector("#cmd-form");
  const text = panel.querySelector("#cmd-text");
  text.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) form.requestSubmit(); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = panel.querySelector("#cmd-error");
    err.hidden = true;
    if (!text.value.trim()) return;
    const go = panel.querySelector("#cmd-go");
    go.disabled = true;
    go.textContent = "Läuft …";
    try {
      // runAs nur mitschicken, wenn nicht SYSTEM: ein Agent vor 2.9 kennt den Parameter nicht (der Server lehnt „user“ dort ab).
      const runAs = panel.querySelector("#cmd-runas").value;
      const c = await rmmRun(agent.id, panel.querySelector("#cmd-shell").value, {
        command: text.value, timeoutSeconds: Number(panel.querySelector("#cmd-timeout").value) || 120,
        ...(runAs === "user" ? { runAs } : {}),
      }, { rounds: 4 });
      if (!c.done) { err.textContent = rmmFailureText(c); err.hidden = false; }
      await loadRuns();
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    } finally {
      go.disabled = false;
      go.textContent = "Ausführen";
    }
  });
}

RMM_TOOLS.push(
  { key: "skripte", label: "Skripte", group: "Automatisierung", perm: "rmm.script.run", render: renderScriptsTool },
  { key: "befehl", label: "Befehl", group: "Automatisierung", perm: "rmm.terminal.powershell", render: renderCommandTool },
);

// --- Skriptbibliothek (#/rmm/skripte) ------------------------------------------------------------

async function renderRmmScripts(id) {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Skripte …");
  if (id === "neu") return renderScriptEditor(view, null);
  if (id) return renderScriptDetail(view, Number(id));
  const [data, customers] = await Promise.all([api("/api/rmm/scripts"), api("/api/customers").then((r) => r.customers).catch(() => [])]);
  // Spalte Signatur (Paket H2), sobald eine Richtlinie Signaturen verlangt (warnen/erzwingen).
  const signCol = Boolean(window.dokuSigning && data.signatureMode && data.signatureMode !== "off");
  const SC = window.dokuScriptCategory;
  const byCat = SC.groupByCategory(data.items);
  const catOptions = SC.categorySelectHtml(data.items, "", escapeHtml);
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Skriptbibliothek</h1></div>
      <div class="cluster">
        <a class="btn btn-ghost" href="#/rmm/skripte/bibliothek">Vorlagen durchsuchen …</a>
        ${can("rmm.scripts.edit") ? `<a class="btn btn-primary" href="#/rmm/skripte/neu">Neues Skript</a>` : ""}
      </div>
    </div>
    <section class="card stack">
      <p class="m-0">Jede veröffentlichte Version ist unveränderlich. Ein Lauf merkt sich genau die Version und ihre Prüfsumme —
        so bleibt nachvollziehbar, welcher Code wann auf welchem Gerät lief. Ausführen geht am Gerät (Werkzeuge → Skripte), in einem Job oder als Prüfskript.</p>
    </section>
    ${catOptions ? `<div class="list-toolbar mt-4" role="search"><div class="list-toolbar-filters">
      <label class="sr-only" for="scr-cat">Kategorie</label><select id="scr-cat">${catOptions}</select></div></div>` : ""}
    ${data.items.length === 0 ? `<div class="mt-4 empty-state"><h2>Noch keine Skripte</h2><p>Leg das erste selbst an oder übernimm einen fertigen Baustein aus der Bibliothek — etwa „Temp-Ordner leeren" oder „Windows-Update-Cache zurücksetzen".</p>
      <div class="cluster"><a class="btn btn-ghost" href="#/rmm/skripte/bibliothek">Bibliothek durchsuchen</a>
      ${can("rmm.scripts.edit") ? `<a class="btn btn-primary" href="#/rmm/skripte/neu">Eigenes Skript anlegen</a>` : ""}</div></div>` : byCat.map(([cat, items]) => `
      <section class="mt-4 card" data-cat="${escapeHtml(cat)}">
        <h2 class="mt-0">${escapeHtml(cat)}</h2>
        <table class="data-table is-compact is-cards">
          <caption class="sr-only">${escapeHtml(cat)}</caption>
          <thead><tr><th scope="col">Skript</th><th scope="col">Sprache</th><th scope="col" class="num">Version</th>${signCol ? '<th scope="col">Signatur</th>' : ""}<th scope="col">Gilt für</th><th scope="col">Veröffentlicht</th></tr></thead>
          <tbody>${items.map((s) => `<tr data-customer-id="${s.customer_id || ""}">
            <th scope="row" data-label="Skript"><a class="row-link" href="#/rmm/skripte/${s.id}">${escapeHtml(s.name)}</a>
              ${s.description ? `<div class="text-xs fw-normal muted">${escapeHtml(s.description.slice(0, 140))}</div>` : ""}</th>
            <td data-label="Sprache">${SCRIPT_LANG[s.language]}</td>
            <td data-label="Version" class="num">${s.version || "–"}</td>
            ${signCol ? `<td data-label="Signatur" class="text-xs">${s.version ? window.dokuSigning.versionSignatureHtml(s.signature) : "–"}</td>` : ""}
            <td data-label="Gilt für">${s.customer_name ? escapeHtml(s.customer_name) : '<span class="muted">alle Kunden</span>'}</td>
            <td data-label="Veröffentlicht" class="text-xs">${escapeHtml(fmtTime(s.published_at))}<br>${escapeHtml(s.published_by || "")}</td>
          </tr>`).join("")}</tbody>
        </table>
      </section>`).join("")}`;
  // Kategorie-Filter: andere Gruppen ausblenden (hidden, keine neue Abfrage).
  document.getElementById("scr-cat")?.addEventListener("change", (e) => {
    view.querySelectorAll("section[data-cat]").forEach((sec) => { sec.hidden = Boolean(e.target.value) && sec.dataset.cat !== e.target.value; });
  });
  void customers;
}

// Signatur einer Version (Paket H2): Zustand als Zeichen und Wort, Knopf „Signieren“ für Bearbeiter, solange
// eine Richtlinie Signaturen verlangt (warnen/erzwingen) oder die Version schon einmal signiert war.
function scriptSignatureLineHtml(s, v) {
  if (!window.dokuSigning || !v.signature) return "";
  const relevant = (s.signatureMode && s.signatureMode !== "off") || v.signature.signed;
  if (!relevant) return "";
  // Knopf nur, wo es etwas zu tun gibt: unsigniert oder Signatur ungültig (Schlüssel widerrufen).
  const needed = !(v.signature.signed && v.signature.valid);
  const canSign = needed && can("rmm.scripts.edit") && window.dokuSign && window.dokuSign.capable() && !s.archived_at;
  const label = v.signature.signed ? "Neu signieren …" : "Signieren …";
  return `<p class="text-sm cluster">${window.dokuSigning.versionSignatureHtml(v.signature)}
    ${canSign ? `<button type="button" class="btn btn-ghost btn-sm" data-sign-version="${Number(v.version)}">${label}</button>` : ""}</p>`;
}

// Nach dem Veröffentlichen gleich signieren, wenn der Server eine Nutzlast liefert (eigener Schlüssel in der
// Vertrauensliste); ohne Schlüssel zeigt api() den Hinweis des Servers. Ein Abbruch lässt die Version unsigniert.
async function signAfterPublish(scriptId, version, answer) {
  if (!answer || !answer.signing || !window.dokuSign || !window.dokuSign.capable()) return;
  try {
    await window.dokuSign.signVersion(scriptId, version, answer.signing);
    stackDialog.notice(`Version ${version} veröffentlicht und signiert.`);
  } catch (err) {
    stackDialog.warn(`Version ${version} veröffentlicht, aber nicht signiert${err && err.name === "NotAllowedError" ? " (abgebrochen)" : `: ${err.message}`}. Signieren geht jederzeit in der Versionsliste.`);
  }
}

async function renderScriptDetail(view, id) {
  const s = await api(`/api/rmm/scripts/${id}`);
  const latest = s.versions[0];
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/skripte">Skripte</a></div>
        <h1>${escapeHtml(s.name)}</h1></div>
      ${can("rmm.scripts.edit") ? `<div class="cluster">
        <button type="button" class="btn btn-primary" data-new-version>Neue Version …</button>
        <button type="button" class="btn btn-ghost" data-archive>${s.archived_at ? "Wiederherstellen" : "Archivieren"}</button></div>` : ""}
    </div>
    <section class="card stack">
      <div class="cluster">${rmmStatusBadge("info", SCRIPT_LANG[s.language])} ${s.category ? rmmStatusBadge("info", s.category) : ""}
        ${s.customer_name ? rmmStatusBadge("info", `nur ${s.customer_name}`) : rmmStatusBadge("info", "alle Kunden")}
        ${s.archived_at ? rmmStatusBadge("warn", "archiviert") : ""}</div>
      ${s.description ? `<p class="m-0">${escapeHtml(s.description)}</p>` : ""}
      ${s.library_id ? `<p class="m-0 text-sm muted">Herkunft: Bibliothek
        <a href="#/rmm/skripte/bibliothek/${encodeURIComponent(s.library_id)}">${escapeHtml(s.library_id)}</a>@${s.library_version}</p>` : ""}
    </section>
    ${s.library_id ? `<div id="library-outdated-hint"></div>` : ""}
    ${s.versions.map((v, i) => `
      <section class="mt-4 card" ${i > 0 ? 'data-fold="v' + v.id + '" data-fold-default="closed"' : ""}>
        <h2 class="mt-0">Version ${v.version}${i === 0 ? " (aktuell)" : ""}</h2>
        <p class="text-sm muted">${escapeHtml(fmtTime(v.published_at))} von ${escapeHtml(v.published_by || "–")} ·
          Zeitlimit ${v.timeout_seconds} s · SHA-256 <code>${escapeHtml(v.sha256.slice(0, 16))}…</code>${v.note ? ` · ${escapeHtml(v.note)}` : ""}</p>
        ${scriptSignatureLineHtml(s, v)}
        ${(v.parameters || []).length ? `<p class="text-sm"><strong>Parameter:</strong> ${v.parameters.map((p) => `${escapeHtml(p.name)} (${escapeHtml(p.type)}${p.required ? ", Pflicht" : ""})`).join(", ")}</p>` : ""}
        ${s.bodyVisible ? `<pre class="run-output is-command">${escapeHtml(v.body)}</pre>` : `<p class="muted">Den Skripttext sieht nur, wer Skripte ausführen oder bearbeiten darf.</p>`}
      </section>`).join("")}`;
  if (window.stackFold) window.stackFold.wire(view, { storageKey: "doku.folds" });
  view.querySelector("[data-new-version]")?.addEventListener("click", () => renderScriptEditor(view, s, latest));
  // Signierte Befehle (Paket H2): Version signieren (Windows Hello / Sicherheitsschlüssel) — auch neu nach einem Widerruf.
  view.querySelectorAll("[data-sign-version]").forEach((btn) => btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await window.dokuSign.signVersion(s.id, Number(btn.dataset.signVersion));
      stackDialog.notice(`Version ${btn.dataset.signVersion} signiert.`);
      renderRmmScripts(String(s.id));
    } catch (err) {
      btn.disabled = false;
      stackDialog.error(err && err.name === "NotAllowedError" ? "Abgebrochen — die Version bleibt unsigniert." : (err.message || "Signieren fehlgeschlagen."));
    }
  }));
  view.querySelector("[data-archive]")?.addEventListener("click", async () => {
    const archiving = !s.archived_at;
    if (archiving && !await stackDialog.confirm(`Skript „${s.name}" archivieren? Archivierte Skripte lassen sich nicht mehr ausführen; wiederherstellen kannst du sie jederzeit.`, { title: "Skript archivieren", confirmLabel: "Archivieren" })) return;
    try {
      await api(`/api/rmm/scripts/${s.id}`, { method: "PATCH", body: JSON.stringify({ archived: !s.archived_at }) });
      renderRmmScripts(String(s.id));
    } catch (err) { stackDialog.error(err.message); }
  });
  // Kommt dieses Skript aus der Bibliothek, prüfen, ob die Bibliothek inzwischen weiter ist —
  // getrennt vom eigentlichen Rendern, damit ein 404 (Bibliothekseintrag inzwischen entfernt)
  // die Detailseite nicht zum Absturz bringt.
  const hint = view.querySelector("#library-outdated-hint");
  if (hint) {
    api(`/api/rmm/script-library/${encodeURIComponent(s.library_id)}`).then((entry) => {
      if (entry.version > s.library_version) {
        hint.innerHTML = `<section class="card is-warn mt-4">
          <div class="justify-between cluster">
            <span>${rmmStatusBadge("warn", "Neue Bibliotheksversion verfügbar")} Bibliothek „${escapeHtml(entry.name)}" ist jetzt bei Version ${entry.version} (übernommen: ${s.library_version}).</span>
            <a class="btn btn-ghost btn-sm" href="#/rmm/skripte/bibliothek/${encodeURIComponent(s.library_id)}">Unterschied ansehen</a>
          </div></section>`;
      }
    }).catch(() => { /* Bibliothekseintrag nicht (mehr) lesbar — kein Hinweis, kein Fehler auf der Seite */ });
  }
}

// Editor für ein neues Skript oder eine neue Version eines bestehenden.
async function renderScriptEditor(view, script, base) {
  const isNew = !script;
  const customers = isNew ? await api("/api/customers").then((r) => r.customers).catch(() => []) : [];
  let params = base ? JSON.parse(JSON.stringify(base.parameters || [])) : [];
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/skripte">Skripte</a></div>
        <h1>${isNew ? "Neues Skript" : `Neue Version: ${escapeHtml(script.name)}`}</h1></div>
    </div>
    <form id="script-form" class="stack card">
      ${isNew ? `
      <div class="field-row">
        <div class="field"><label for="sc-name">Name *</label><input id="sc-name" required maxlength="120"></div>
        <div class="field"><label for="sc-lang">Sprache</label><select id="sc-lang"><option value="powershell">PowerShell</option><option value="cmd">CMD</option></select></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="sc-cat">Kategorie</label><input id="sc-cat" maxlength="60" placeholder="z. B. Wartung"></div>
        <div class="field"><label for="sc-cust">Gilt für</label><select id="sc-cust"><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
      </div>
      <div class="field"><label for="sc-desc">Beschreibung</label><textarea id="sc-desc" rows="2" maxlength="2000"></textarea></div>` : ""}
      <div class="field"><label for="sc-body">Skript *</label>
        <textarea id="sc-body" rows="16" class="mono" spellcheck="false" required>${escapeHtml(base ? base.body || "" : "")}</textarea>
        <p class="hint">Exitcode 0 heißt erfolgreich. Parameter stehen als Variablen bereit (PowerShell: <code>$Name</code>; CMD: <code>%EMHA_NAME%</code>).</p></div>
      <div class="field-row">
        <div class="field"><label for="sc-timeout">Zeitlimit (Sekunden)</label><input id="sc-timeout" type="number" min="10" max="14400" value="${base ? base.timeout_seconds : 300}"></div>
        <div class="field"><label for="sc-note">Änderungsnotiz</label><input id="sc-note" maxlength="500" placeholder="${isNew ? "Erste Fassung" : "Was ist neu?"}"></div>
      </div>
      <fieldset class="fieldset-plain stack"><legend><strong>Parameter</strong></legend>
        <div id="sc-params" class="stack"></div>
        <div><button type="button" class="btn btn-ghost btn-sm" data-add-param>Parameter hinzufügen</button></div>
      </fieldset>
      <p class="field-error" id="sc-error" role="alert" hidden></p>
      <div class="cluster"><button type="submit" class="btn btn-primary">${isNew ? "Anlegen und veröffentlichen" : "Version veröffentlichen"}</button>
        <a class="btn btn-ghost" href="#/rmm/skripte${script ? "/" + script.id : ""}">Abbrechen</a></div>
    </form>`;
  const box = view.querySelector("#sc-params");
  const types = { string: "Text", number: "Zahl", boolean: "Ja/Nein", choice: "Auswahl", secret: "Geheim" };
  function drawParams() {
    box.innerHTML = params.length === 0 ? `<p class="m-0 muted">Keine Parameter.</p>` : params.map((p, i) => `
      <div class="field-row param-row" data-i="${i}">
        <div class="field"><label for="p-name-${i}">Name</label><input id="p-name-${i}" data-k="name" value="${escapeHtml(p.name || "")}" maxlength="40"></div>
        <div class="field"><label for="p-label-${i}">Beschriftung</label><input id="p-label-${i}" data-k="label" value="${escapeHtml(p.label || "")}" maxlength="80"></div>
        <div class="field"><label for="p-type-${i}">Typ</label><select id="p-type-${i}" data-k="type">${Object.entries(types).map(([k, l]) => `<option value="${k}" ${p.type === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
        <div class="field"><label for="p-extra-${i}">${p.type === "choice" ? "Auswahl (mit ; trennen)" : "Vorgabe"}</label>
          <input id="p-extra-${i}" data-k="${p.type === "choice" ? "choices" : "default"}" value="${escapeHtml(p.type === "choice" ? (p.choices || []).join(";") : p.default === undefined ? "" : String(p.default))}" ${p.type === "secret" ? "disabled placeholder='keine Vorgabe bei Geheimnissen'" : ""}></div>
        <div class="field"><label class="check"><input type="checkbox" data-k="required" ${p.required ? "checked" : ""}> Pflicht</label>
          <button type="button" class="btn btn-ghost btn-sm" data-del="${i}">Entfernen</button></div>
      </div>`).join("");
    box.querySelectorAll("[data-k]").forEach((el) => el.addEventListener("change", () => {
      const i = Number(el.closest(".param-row").dataset.i);
      const k = el.dataset.k;
      params[i][k] = k === "required" ? el.checked : k === "choices" ? el.value.split(";").map((x) => x.trim()).filter(Boolean) : el.value;
      if (k === "type") drawParams();
    }));
    box.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { params.splice(Number(b.dataset.del), 1); drawParams(); }));
  }
  drawParams();
  view.querySelector("[data-add-param]").addEventListener("click", () => { params.push({ name: "", label: "", type: "string", required: false }); drawParams(); });
  view.querySelector("#sc-body").addEventListener("keydown", (e) => {
    // Tab rückt ein statt das Feld zu verlassen — in einem Skripteditor erwartet man das. Escape
    // verlässt das Feld wie gewohnt über Umschalt+Tab.
    if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      const t = e.target, a = t.selectionStart;
      t.setRangeText("    ", a, t.selectionEnd, "end");
    }
  });
  view.querySelector("#script-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = view.querySelector("#sc-error");
    err.hidden = true;
    const clean = params.map((p) => {
      const o = { name: p.name.trim(), label: (p.label || p.name).trim(), type: p.type, required: !!p.required };
      if (p.type === "choice") o.choices = p.choices || [];
      if (p.type !== "secret" && p.default !== undefined && p.default !== "") o.default = p.default;
      return o;
    });
    const body = {
      body: view.querySelector("#sc-body").value, parameters: clean,
      timeoutSeconds: Number(view.querySelector("#sc-timeout").value), note: view.querySelector("#sc-note").value,
    };
    try {
      if (isNew) {
        Object.assign(body, {
          name: view.querySelector("#sc-name").value, language: view.querySelector("#sc-lang").value,
          category: view.querySelector("#sc-cat").value, description: view.querySelector("#sc-desc").value,
          customerId: view.querySelector("#sc-cust").value || null,
        });
        const r = await api("/api/rmm/scripts", { method: "POST", body: JSON.stringify(body) });
        await signAfterPublish(r.id, r.version && r.version.version, r);
        location.hash = `#/rmm/skripte/${r.id}`;
      } else {
        const r = await api(`/api/rmm/scripts/${script.id}/versions`, { method: "POST", body: JSON.stringify(body) });
        await signAfterPublish(script.id, r.version, r);
        location.hash = `#/rmm/skripte/${script.id}`;
        renderRmmScripts(String(script.id));
      }
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });
}

// --- Jobs (#/rmm/jobs) -----------------------------------------------------------------------------

function countsText(counts) {
  if (!counts) return "–";
  const order = ["success", "warning", "failed", "running", "pending", "held", "skipped", "expired", "cancelled"];
  return `<div class="cluster">${order.filter((k) => counts[k]).map((k) => `${runBadge(k)}<span class="num">${counts[k]}</span>`).join(" ")}</div>`;
}

async function renderRmmJobs(id) {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Jobs …");
  if (id) return renderJobEditor(view, id === "neu" ? null : Number(id));
  const runQuery = new URLSearchParams(location.hash.split("?")[1] || "");
  const runState = runQuery.get("laeufe") || "";
  const runPage = Math.max(1, parseInt(runQuery.get("seite"), 10) || 1);
  const [data, runs] = await Promise.all([api("/api/rmm/jobs"), api(`/api/rmm/job-runs?limit=25&offset=${(runPage - 1) * 25}${runState ? `&state=${runState}` : ""}`)]);
  const mayEdit = can("rmm.jobs.edit");
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Jobs und Massenaktionen</h1></div>
      ${mayEdit ? `<div class="cluster"><a class="btn btn-primary" href="#/rmm/jobs/neu">Neuer Job</a>
        <button type="button" class="btn btn-ghost" data-mass>Massenaktion …</button></div>` : ""}
    </div>
    <section class="card">
      <h2 class="mt-0">Jobs</h2>
      ${data.items.length === 0 ? `<p class="m-0 muted">Noch keine Jobs. Ein Job ist eine Folge von Schritten (Dienst anhalten → Skript → Dienst starten) für eine Gruppe von Geräten — von Hand, nach Zeitplan oder bei jedem neuen Agenten.</p>` : `
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Jobs</caption>
        <thead><tr><th scope="col">Job</th><th scope="col">Schritte</th><th scope="col">Zeitplan</th><th scope="col">Nächster Lauf</th><th scope="col">Letzter Lauf</th></tr></thead>
        <tbody>${data.items.map((j) => `<tr>
          <th scope="row" data-label="Job"><a class="row-link" href="#/rmm/jobs/${j.id}">${escapeHtml(j.name)}</a>
            <div class="text-xs fw-normal muted">${j.customer_name ? escapeHtml(j.customer_name) : "kundenübergreifend"}${j.enabled ? "" : " · ausgeschaltet"}${!j.enabled && j.paused_reason ? ` — ${escapeHtml(j.paused_reason)}` : ""}</div></th>
          <td data-label="Schritte" class="text-sm">${j.steps.map((s) => escapeHtml(s.label || s.type)).join(" → ")}</td>
          <td data-label="Zeitplan">${escapeHtml(j.scheduleText)}</td>
          <td data-label="Nächster Lauf" class="text-sm">${escapeHtml(fmtTime(j.next_run_at))}</td>
          <td data-label="Letzter Lauf">${j.last_run_id ? `<a href="#/rmm/jobs/lauf/${j.last_run_id}">${countsText(j.last_run_counts)}</a>` : '<span class="muted">–</span>'}</td>
        </tr>`).join("")}</tbody>
      </table>`}
    </section>
    <section class="mt-4 card">
      <div class="mb-2 toolbar">
        <h2 class="m-0">Läufe</h2>
        <select id="runs-state" aria-label="Läufe filtern"><option value="">alle</option><option value="open"${runState === "open" ? " selected" : ""}>laufend</option><option value="finished"${runState === "finished" ? " selected" : ""}>beendet</option></select>
        <span class="spacer"></span>
        <span class="muted">${runs.total} ${runs.total === 1 ? "Lauf" : "Läufe"}</span>
        <button type="button" class="btn btn-secondary btn-sm" id="runs-prev"${runPage <= 1 ? " disabled" : ""}>Zurück</button>
        <button type="button" class="btn btn-secondary btn-sm" id="runs-next"${runPage * 25 >= runs.total ? " disabled" : ""}>Weiter</button>
      </div>
      ${runs.items.length === 0 ? `<p class="m-0 muted">Noch keine Läufe.</p>` : `
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Letzte Läufe</caption>
        <thead><tr><th scope="col">Lauf</th><th scope="col">Anlass</th><th scope="col">Gestartet</th><th scope="col">Stand</th></tr></thead>
        <tbody>${runs.items.map((r) => `<tr>
          <th scope="row" data-label="Lauf"><a class="row-link" href="#/rmm/jobs/lauf/${r.id}">#${r.id} ${escapeHtml(r.job_name)}</a></th>
          <td data-label="Anlass">${escapeHtml(RUN_TRIGGER[r.trigger] || r.trigger)}${r.rollout ? " · stufenweise" : ""}</td>
          <td data-label="Gestartet" class="text-sm">${escapeHtml(fmtTime(r.started_at))} · ${escapeHtml(r.started_by || "")}</td>
          <td data-label="Stand">${countsText(r.counts)}${r.cancelled_at ? ` ${rmmStatusBadge("info", "abgebrochen")}` : r.finished_at ? "" : ` ${rmmStatusBadge("warn", "läuft")}`}</td>
        </tr>`).join("")}</tbody>
      </table>`}
    </section>`;
  view.querySelector("[data-mass]")?.addEventListener("click", () => openMassAction(data.catalog));
  const goRuns = (state, page) => { location.hash = `#/rmm/jobs?${new URLSearchParams({ ...(state ? { laeufe: state } : {}), ...(page > 1 ? { seite: String(page) } : {}) })}`; };
  view.querySelector("#runs-state")?.addEventListener("change", (e) => goRuns(e.target.value, 1));
  view.querySelector("#runs-prev")?.addEventListener("click", () => goRuns(runState, runPage - 1));
  view.querySelector("#runs-next")?.addEventListener("click", () => goRuns(runState, runPage + 1));
}

// Schritte, die als Arbeitsschritt taugen (keine reinen Anzeigen wie Dienstliste).
// Befehle mit eigener Route gehen nicht als Schritt — außer Skript und Installation aus dem
// Softwarekatalog, deren Prüfung job-engine.prepareSteps nachbaut.
function stepTypes(catalog) {
  return Object.entries(catalog).filter(([k, d]) => !(d.lane === "interactive" && d.result) && can(d.permission)
    && (!d.dedicatedRoute || k === "RUN_SCRIPT" || k === "WINGET_INSTALL"));
}

// Softwarekatalog für die WinGet-Schritte; einmal je Editor geladen.
let rmmStepSoftware = [];
async function loadStepSoftware() {
  rmmStepSoftware = can("rmm.software.read") ? (await api("/api/rmm/software-catalog").catch(() => ({ items: [] }))).items : [];
}

function stepParamsHtml(type, params, i, scripts) {
  const p = params || {};
  switch (type) {
    case "RESTART_SERVICE": case "SERVICE_START": case "SERVICE_STOP":
      return `<div class="field"><label for="st-svc-${i}">Dienstname</label><input id="st-svc-${i}" data-p="service" value="${escapeHtml(p.service || "")}" placeholder="z. B. Spooler"></div>`;
    case "SERVICE_SET_STARTUP":
      return `<div class="field-row"><div class="field"><label for="st-svc-${i}">Dienstname</label><input id="st-svc-${i}" data-p="service" value="${escapeHtml(p.service || "")}"></div>
        <div class="field"><label for="st-st-${i}">Starttyp</label><select id="st-st-${i}" data-p="startup">${["auto", "delayed", "manual", "disabled"].map((v) => `<option ${p.startup === v ? "selected" : ""}>${v}</option>`).join("")}</select></div></div>`;
    case "PROCESS_KILL":
      return `<div class="field"><label for="st-pid-${i}">PID</label><input id="st-pid-${i}" data-p="pid" data-num="1" value="${escapeHtml(String(p.pid || ""))}"></div>`;
    case "WINGET_INSTALL":
      return rmmStepSoftware.length
        ? `<div class="field"><label for="st-sw-${i}">Paket aus dem Softwarekatalog</label><select id="st-sw-${i}" data-p="catalogId" data-num="1">
            ${rmmStepSoftware.map((k) => `<option value="${k.id}" ${Number(p.catalogId) === k.id ? "selected" : ""}>${escapeHtml(k.name)} (${escapeHtml(k.winget_id)})${k.customer_name ? ` – nur ${escapeHtml(k.customer_name)}` : ""}</option>`).join("")}</select></div>`
        : `<p class="hint">Der Softwarekatalog ist leer — erst unter RMM → Softwarekatalog Pakete aufnehmen.</p>`;
    case "WINGET_UPGRADE":
      return `<div class="field"><label for="st-pkg-${i}">WinGet-Paket-ID</label><input id="st-pkg-${i}" class="mono" data-p="packageId" value="${escapeHtml(p.packageId || "--all")}">
        <p class="hint">„--all" aktualisiert alles, was WinGet auf dem Gerät kennt — als geplanter Job das Drittanbieter-Patching.</p></div>`;
    case "WINGET_UNINSTALL":
      return `<div class="field"><label for="st-pkg-${i}">WinGet-Paket-ID</label><input id="st-pkg-${i}" class="mono" data-p="packageId" value="${escapeHtml(p.packageId || "")}" placeholder="z. B. 7zip.7zip"></div>`;
    case "RUN_POWERSHELL": case "RUN_CMD":
      return `<div class="field"><label for="st-cmd-${i}">Befehl</label><textarea id="st-cmd-${i}" data-p="command" rows="3" class="mono">${escapeHtml(p.command || "")}</textarea></div>`;
    case "RUN_SCRIPT": {
      const wanted = p.scriptVersionId || p.versionId;
      let cur = scripts.find((s) => s.version_id === wanted);
      // Ein Job, der auf eine ÄLTERE Version zeigt, steht nicht in der Liste (die kennt nur die
      // neueste je Skript). Die Angaben dazu bringt der Job selbst mit (step.script, Review
      // Befund 3) — sonst wählte der Editor still "nichts" und das Speichern scheiterte.
      const older = !cur && p.script && wanted ? { version_id: wanted, name: p.script.name, version: p.script.version, parameters: p.script.parameters } : null;
      if (older) cur = older;
      const newer = p.script && p.script.latestId && p.script.latestId !== wanted ? p.script.latestVersion : null;
      return `<div class="field"><label for="st-script-${i}">Skript</label><select id="st-script-${i}" data-script="1"><option value="">– wählen –</option>
        ${older ? `<option value="${older.version_id}" selected>${escapeHtml(older.name)} v${older.version} (ältere Version)</option>` : ""}
        ${scripts.map((s) => `<option value="${s.version_id}" ${cur && cur.version_id === s.version_id ? "selected" : ""}>${escapeHtml(s.name)} v${s.version}</option>`).join("")}</select>
        ${newer ? `<p class="hint">Es gibt eine neuere Version (v${newer}) — zum Umstellen oben auswählen.</p>` : ""}</div>
        <div class="stack" data-args="1">${cur ? scriptArgsFieldsHtml(cur.parameters || [], `st-arg-${i}`, p.args || {}, p.storedSecrets || []) : ""}</div>`;
    }
    default:
      return "";
  }
}

async function renderJobEditor(view, id) {
  const [job, catalogData, scriptsData, customers, groups] = await Promise.all([
    id ? api(`/api/rmm/jobs/${id}`) : Promise.resolve(null),
    api("/api/rmm/jobs"), api("/api/rmm/scripts").catch(() => ({ items: [] })),
    api("/api/customers").then((r) => r.customers).catch(() => []),
    api("/api/rmm/groups").then((r) => r.items).catch(() => []),
  ]);
  const catalog = catalogData.catalog;
  const scripts = scriptsData.items.filter((s) => s.version_id);
  await loadStepSoftware();
  const mayEdit = can("rmm.jobs.edit");
  let steps = job ? job.steps.map((s) => ({ ...s })) : [{ type: "RUN_INVENTORY", params: {} }];
  const t = job ? job.target : {};
  const sch = job ? job.schedule : { kind: "manual" };
  const targetKind = t.groupId ? "group" : t.agentIds ? "agents" : "customer";

  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/jobs">Jobs</a></div><h1>${job ? escapeHtml(job.name) : "Neuer Job"}</h1></div>
      ${job && mayEdit ? `<div class="cluster"><button type="button" class="btn btn-primary" data-run>Jetzt ausführen</button>
        <button type="button" class="btn btn-ghost" data-delete>Löschen</button></div>` : ""}
    </div>
    <form id="job-form" class="stack card">
      <div class="field-row">
        <div class="field"><label for="jb-name">Name *</label><input id="jb-name" required maxlength="120" value="${escapeHtml(job ? job.name : "")}"></div>
        <div class="field"><label for="jb-cust">Kunde</label><select id="jb-cust"><option value="">kundenübergreifend</option>
          ${customers.map((c) => `<option value="${c.id}" ${job && job.customer_id === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}</select></div>
      </div>
      <div class="field"><label for="jb-desc">Beschreibung</label><textarea id="jb-desc" rows="2">${escapeHtml(job ? job.description : "")}</textarea></div>

      <fieldset class="fieldset-plain stack"><legend><strong>Schritte</strong> — nacheinander je Gerät</legend>
        <div id="jb-steps" class="stack"></div>
        <div><button type="button" class="btn btn-ghost btn-sm" data-add-step>Schritt hinzufügen</button></div>
      </fieldset>

      <div class="field-groups">
      <fieldset class="fieldset-plain stack"><legend><strong>Ziel</strong></legend>
        <div class="field"><label for="jb-tkind">Welche Geräte</label><select id="jb-tkind">
          <option value="group" ${targetKind === "group" ? "selected" : ""}>Dynamische Gruppe</option>
          <option value="customer" ${targetKind === "customer" ? "selected" : ""}>Alle Geräte eines Kunden</option>
          <option value="agents" ${targetKind === "agents" ? "selected" : ""}>Einzelne Agenten (IDs)</option></select></div>
        <div class="field" data-tk="group"><label for="jb-group">Gruppe</label><select id="jb-group">${groups.map((g) => `<option value="${g.id}" ${t.groupId === g.id ? "selected" : ""}>${escapeHtml(g.name)}${g.customer_name ? ` (${escapeHtml(g.customer_name)})` : ""}</option>`).join("")}</select></div>
        <div class="field" data-tk="customer"><label for="jb-tcust">Kunde</label><select id="jb-tcust">${customers.map((c) => `<option value="${c.id}" ${t.customerId === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}</select></div>
        <div class="field" data-tk="agents"><label for="jb-agents">Agent-IDs (mit Komma)</label><input id="jb-agents" value="${escapeHtml((t.agentIds || []).join(", "))}"></div>
        <div class="cluster"><button type="button" class="btn btn-ghost btn-sm" data-preview>Welche Geräte?</button><span id="jb-preview" class="text-sm muted" role="status"></span></div>
      </fieldset>

      <fieldset class="fieldset-plain stack"><legend><strong>Zeitplan</strong></legend>
        <div class="field-row">
          <div class="field"><label for="jb-skind">Wann</label><select id="jb-skind">
            ${[["manual", "von Hand"], ["once", "einmalig"], ["hourly", "stündlich"], ["daily", "täglich"], ["weekly", "wöchentlich"], ["onboarding", "bei jedem neuen Agenten"]]
              .map(([k, l]) => `<option value="${k}" ${sch.kind === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>
          <div class="field" data-sk="once"><label for="jb-at">Zeitpunkt</label><input id="jb-at" type="datetime-local" value="${sch.at ? localDateTimeValue(new Date(sch.at)) : ""}"></div>
          <div class="field" data-sk="hourly"><label for="jb-every">Alle … Stunden</label><input id="jb-every" type="number" min="1" max="24" value="${sch.everyHours || 1}"></div>
          <div class="field" data-sk="daily weekly"><label for="jb-time">Uhrzeit</label><input id="jb-time" type="time" value="${sch.time || "22:00"}"></div>
        </div>
        <div class="cluster" data-sk="weekly" role="group" aria-label="Wochentage">
          ${[["mon", "Mo"], ["tue", "Di"], ["wed", "Mi"], ["thu", "Do"], ["fri", "Fr"], ["sat", "Sa"], ["sun", "So"]]
            .map(([k, l]) => `<label class="check"><input type="checkbox" data-day="${k}" ${(sch.days || []).includes(k) ? "checked" : ""}> ${l}</label>`).join("")}
        </div>
        <div class="field-row">
          <div class="field"><label for="jb-window">Gültig für (Minuten)</label><input id="jb-window" type="number" min="5" max="10080" value="${job ? job.window_minutes : 480}">
            <p class="hint">Ein Gerät, das in dieser Zeit online kommt, holt den Lauf nach.</p></div>
          <div class="field"><label class="check"><input type="checkbox" id="jb-enabled" ${!job || job.enabled ? "checked" : ""}> Eingeschaltet</label></div>
        </div>
      </fieldset>
      </div>
      <p class="field-error" id="jb-error" role="alert" hidden></p>
      ${mayEdit ? `<div class="cluster"><button type="submit" class="btn btn-primary">Speichern</button><a class="btn btn-ghost" href="#/rmm/jobs">Abbrechen</a></div>` : ""}
    </form>
    ${job && job.runs && job.runs.length ? `<section class="mt-4 card"><h2 class="mt-0">Läufe</h2>
      <ul class="run-list">${job.runs.map((r) => `<li class="run-item"><a href="#/rmm/jobs/lauf/${r.id}">#${r.id} · ${escapeHtml(fmtTime(r.started_at))} · ${escapeHtml(r.started_by || "")}</a> ${countsText(r.counts)}</li>`).join("")}</ul></section>` : ""}`;

  const types = stepTypes(catalog);
  const stepsBox = view.querySelector("#jb-steps");
  function readSteps() {
    stepsBox.querySelectorAll(".step-row").forEach((row) => {
      const i = Number(row.dataset.i);
      const s = steps[i];
      const params = {};
      row.querySelectorAll("[data-p]").forEach((el) => { if (el.value !== "") params[el.dataset.p] = el.dataset.num ? Number(el.value) : el.value; });
      const scriptSel = row.querySelector("[data-script]");
      if (scriptSel) {
        s.scriptVersionId = Number(scriptSel.value) || null;
        s.args = collectArgs(row.querySelector("[data-args]"));
      } else {
        s.params = params;
      }
      s.continueOnError = row.querySelector("[data-coe]").checked;
    });
  }
  function drawSteps() {
    stepsBox.innerHTML = steps.map((s, i) => `
      <div class="step-row stack" data-i="${i}">
        <div class="field-row">
          <div class="field"><label for="st-type-${i}">Schritt ${i + 1}</label>
            <select id="st-type-${i}" data-type>${types.map(([k, d]) => `<option value="${k}" ${s.type === k ? "selected" : ""}>${escapeHtml(d.label)}</option>`).join("")}</select></div>
          <div class="field"><label class="check"><input type="checkbox" data-coe ${s.continueOnError ? "checked" : ""}> Bei Fehler weitermachen</label>
            <div class="cluster">${i > 0 ? `<button type="button" class="btn btn-ghost btn-sm" data-up="${i}">Nach oben</button>` : ""}
              ${steps.length > 1 ? `<button type="button" class="btn btn-ghost btn-sm" data-del="${i}">Entfernen</button>` : ""}</div></div>
        </div>
        ${stepParamsHtml(s.type, { ...(s.params || {}), catalogId: (s.params && s.params.catalogId) || s.catalogId, scriptVersionId: s.scriptVersionId, args: s.args || (s.params && s.params.args), script: s.script, storedSecrets: s.storedSecrets }, i, scripts)}
      </div>`).join("");
    stepsBox.querySelectorAll("[data-type]").forEach((sel) => sel.addEventListener("change", () => {
      readSteps();
      const i = Number(sel.closest(".step-row").dataset.i);
      steps[i] = { key: steps[i].key, type: sel.value, params: {}, continueOnError: steps[i].continueOnError };
      drawSteps();
    }));
    stepsBox.querySelectorAll("[data-script]").forEach((sel) => sel.addEventListener("change", () => { readSteps(); drawSteps(); }));
    stepsBox.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => { readSteps(); steps.splice(Number(b.dataset.del), 1); drawSteps(); }));
    stepsBox.querySelectorAll("[data-up]").forEach((b) => b.addEventListener("click", () => {
      readSteps();
      const i = Number(b.dataset.up);
      [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]];
      drawSteps();
    }));
    wireSecretButtons(stepsBox);
  }
  drawSteps();
  view.querySelector("[data-add-step]").addEventListener("click", () => { readSteps(); steps.push({ type: types[0][0], params: {} }); drawSteps(); });

  const tkind = view.querySelector("#jb-tkind");
  const syncTarget = () => view.querySelectorAll("[data-tk]").forEach((el) => { el.hidden = el.dataset.tk !== tkind.value; });
  tkind.addEventListener("change", syncTarget);
  syncTarget();
  const skind = view.querySelector("#jb-skind");
  const syncSchedule = () => view.querySelectorAll("[data-sk]").forEach((el) => { el.hidden = !el.dataset.sk.split(" ").includes(skind.value); });
  skind.addEventListener("change", syncSchedule);
  syncSchedule();

  const readTarget = () => tkind.value === "group" ? { groupId: Number(view.querySelector("#jb-group").value) }
    : tkind.value === "customer" ? { customerId: Number(view.querySelector("#jb-tcust").value) }
    : { agentIds: view.querySelector("#jb-agents").value.split(/[\s,;]+/).map(Number).filter((n) => n > 0) };
  const readSchedule = () => {
    const k = skind.value;
    if (k === "once") return { kind: k, at: new Date(view.querySelector("#jb-at").value).toISOString() };
    if (k === "hourly") return { kind: k, everyHours: Number(view.querySelector("#jb-every").value) };
    if (k === "daily") return { kind: k, time: view.querySelector("#jb-time").value };
    if (k === "weekly") return { kind: k, time: view.querySelector("#jb-time").value, days: [...view.querySelectorAll("[data-day]:checked")].map((c) => c.dataset.day) };
    return { kind: k };
  };

  view.querySelector("[data-preview]").addEventListener("click", async () => {
    const out = view.querySelector("#jb-preview");
    out.textContent = "Zählt …";
    try {
      const r = await api("/api/rmm/jobs/preview-targets", { method: "POST", body: JSON.stringify({ target: readTarget(), customerId: view.querySelector("#jb-cust").value || null }) });
      out.textContent = `${r.total} ${r.total === 1 ? "Gerät" : "Geräte"}${r.sample.length ? `: ${r.sample.map((a) => a.hostname).join(", ")}${r.total > r.sample.length ? " …" : ""}` : ""}`;
    } catch (err) { out.textContent = err.message; }
  });

  view.querySelector("#job-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    readSteps();
    const err = view.querySelector("#jb-error");
    err.hidden = true;
    let schedule;
    try { schedule = readSchedule(); } catch { err.textContent = "Zeitpunkt ungültig."; err.hidden = false; return; }
    const body = {
      name: view.querySelector("#jb-name").value, description: view.querySelector("#jb-desc").value,
      customerId: view.querySelector("#jb-cust").value || null,
      // key: der stabile Schlüssel eines bestehenden Schritts — an ihm hängen gespeicherte geheime
      // Werte, nicht an der Position (Review Befund 1).
      steps: steps.map((s) => (s.type === "RUN_SCRIPT"
        ? { key: s.key, type: s.type, scriptVersionId: s.scriptVersionId, args: s.args, continueOnError: s.continueOnError }
        : { key: s.key, type: s.type, params: s.params || {}, continueOnError: s.continueOnError })),
      target: readTarget(), schedule, windowMinutes: Number(view.querySelector("#jb-window").value),
      enabled: view.querySelector("#jb-enabled").checked,
    };
    try {
      // Bedenkzeit: ein riskanter Job mit Zeitplan läuft erst nach Ablauf (rmm-hold-ui.js).
      if (job) {
        rmmHoldNotice(await api(`/api/rmm/jobs/${job.id}`, { method: "PUT", body: JSON.stringify(body) }));
        renderRmmJobs(String(job.id));
      } else {
        const r = await api("/api/rmm/jobs", { method: "POST", body: JSON.stringify(body) });
        rmmHoldNotice(r);
        location.hash = `#/rmm/jobs/${r.id}`;
      }
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });
  view.querySelector("[data-run]")?.addEventListener("click", async () => {
    const answer = await rmmDialog(`
      <h2>„${escapeHtml(job.name)}" jetzt ausführen</h2>
      <form id="jr-form" class="stack">
        <p class="m-0">Der Job läuft auf allen Zielgeräten — oder erst auf einer Testgruppe.</p>
        ${rolloutFieldsHtml("jr")}
        <div class="cluster"><button type="submit" class="btn btn-primary">Ausführen</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "jr-form", (form) => ({ rollout: readRolloutFields(form, "jr") }));
    if (!answer) return;
    try {
      const r = await api(`/api/rmm/jobs/${job.id}/run`, { method: "POST", body: JSON.stringify(answer) });
      rmmHoldNotice(r);
      location.hash = `#/rmm/jobs/lauf/${r.runId}`;
    } catch (ex) { stackDialog.error(ex.message); }
  });
  view.querySelector("[data-delete]")?.addEventListener("click", async () => {
    if (!await stackDialog.confirm(`Job „${job.name}" löschen? Bisherige Läufe bleiben sichtbar.`)) return;
    try { await api(`/api/rmm/jobs/${job.id}`, { method: "DELETE" }); location.hash = "#/rmm/jobs"; }
    catch (ex) { stackDialog.error(ex.message); }
  });
}

async function renderRmmJobRun(id) {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Lauf …");
  const run = await api(`/api/rmm/job-runs/${id}`);
  const open = !run.finished_at;
  const count = (st) => run.targets.filter((t) => t.status === st).length;
  const mayEdit = can("rmm.jobs.edit");
  const ro = run.rollout;
  const roText = !ro ? "" : ro.stage === "test"
    ? `Stufenweise: Testgruppe ${(ro.testAgentIds || []).length} ${(ro.testAgentIds || []).length === 1 ? "Gerät" : "Geräte"}, erlaubt ${ro.maxFailPercent} % Fehler, danach ${ro.auto ? "automatisch weiter" : "Freigabe von Hand"}${ro.waiting ? " — Testgruppe fertig, wartet auf Freigabe" : ""}.`
    : ro.stage === "rest" ? "Stufenweise: Testgruppe fertig, der Rest ist freigegeben."
    : "Stufenweise: gestoppt — zu viele Fehler in der Testgruppe.";
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/jobs">Jobs</a>${run.job_id ? ` / <a href="#/rmm/jobs/${run.job_id}">${escapeHtml(run.job_name)}</a>` : ""}</div>
        <h1>Lauf #${run.id}: ${escapeHtml(run.job_name)}</h1></div>
      <div class="cluster">
        ${mayEdit && open && count("held") ? `<button type="button" class="btn btn-primary" data-release>Rest freigeben (${count("held")})</button>` : ""}
        ${mayEdit && !open && (count("failed") + count("expired")) ? `<button type="button" class="btn btn-secondary" data-retry>Fehlgeschlagene erneut (${count("failed") + count("expired")})</button>` : ""}
        ${mayEdit && open ? `<button type="button" class="btn btn-danger" data-cancel-run>Lauf abbrechen</button>` : ""}
        <button type="button" class="btn btn-ghost" data-reload>Aktualisieren</button>
      </div>
    </div>
    <section class="card stack">
      <p class="m-0">Gestartet ${escapeHtml(fmtTime(run.started_at))} von ${escapeHtml(run.started_by || "–")} · gültig bis ${escapeHtml(fmtTime(run.expires_at))}
        · ${open ? rmmStatusBadge("warn", "läuft") : run.cancelled_at ? rmmStatusBadge("info", `abgebrochen ${fmtTime(run.cancelled_at)} von ${run.cancelled_by || "–"}`) : rmmStatusBadge("ok", `abgeschlossen ${fmtTime(run.finished_at)}`)}
        ${run.retry_of ? ` · Wiederholung von <a href="#/rmm/jobs/lauf/${run.retry_of}">Lauf #${run.retry_of}</a>` : ""}</p>
      ${roText ? `<p class="m-0">${escapeHtml(roText)}</p>` : ""}
      ${run.not_before && open && new Date(run.not_before) > new Date() ? `<p class="m-0">${rmmStatusBadge("warn", "Vorlauf")} Ausgeliefert wird ab ${escapeHtml(fmtTime(run.not_before))} — bis dahin lässt sich der Lauf ohne Folgen abbrechen.</p>` : ""}
      ${open ? `<p class="m-0 text-xs muted">Aktualisiert sich alle 15 Sekunden.</p>` : ""}
      <p class="m-0 text-sm">${run.steps.map((s, i) => `${i + 1}. ${escapeHtml(s.label || s.type)}`).join(" → ")}</p>
    </section>
    <section class="mt-4 card">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Geräte dieses Laufs</caption>
        <thead><tr><th scope="col">Gerät</th><th scope="col">Stand</th><th scope="col">Schritt</th><th scope="col">Ausgabe</th></tr></thead>
        <tbody>${run.targets.map((t) => `<tr>
          <th scope="row" data-label="Gerät">${t.general_device_id ? `<a href="#/kunden/${t.customer_id}/geraete/${t.general_device_id}">${escapeHtml(t.hostname)}</a>` : escapeHtml(t.hostname)}</th>
          <td data-label="Stand">${runBadge(t.status)}${t.detail ? `<div class="text-xs muted">${escapeHtml(t.detail)}</div>` : ""}</td>
          <td data-label="Schritt">${t.step_index + 1} / ${run.steps.length}</td>
          <td data-label="Ausgabe">${t.output ? `<details class="fold"><summary>${escapeHtml(t.output.split(/\r?\n/)[0].slice(0, 100))}</summary>${outputBlockHtml(t.output)}</details>` : '<span class="muted">–</span>'}</td>
        </tr>`).join("")}</tbody>
      </table>
    </section>`;
  view.querySelector("[data-reload]").addEventListener("click", () => renderRmmJobRun(id));
  view.querySelector("[data-cancel-run]")?.addEventListener("click", async () => {
    if (!(await stackDialog.confirm(`Lauf #${run.id} abbrechen? Wartende Befehle werden zurückgezogen; was auf einem Gerät gerade läuft, läuft zu Ende.`, { title: "Lauf abbrechen", confirmLabel: "Abbrechen", cancelLabel: "Weiterlaufen lassen", danger: true }))) return;
    try { const r = await api(`/api/rmm/job-runs/${run.id}/cancel`, { method: "POST" }); stackDialog.notice(`Abgebrochen: ${r.withdrawn} Befehle zurückgezogen${r.running ? `, ${r.running} laufen zu Ende` : ""}.`); renderRmmJobRun(id); }
    catch (ex) { stackDialog.error(ex.message); }
  });
  view.querySelector("[data-release]")?.addEventListener("click", async () => {
    if (!(await stackDialog.confirm(`Die übrigen ${count("held")} Geräte jetzt freigeben?`, { title: "Rest freigeben", confirmLabel: "Freigeben" }))) return;
    try { await api(`/api/rmm/job-runs/${run.id}/release`, { method: "POST" }); renderRmmJobRun(id); }
    catch (ex) { stackDialog.error(ex.message); }
  });
  view.querySelector("[data-retry]")?.addEventListener("click", async () => {
    const n = count("failed") + count("expired");
    if (!(await stackDialog.confirm(`Den Lauf auf den ${n} fehlgeschlagenen oder verfallenen Geräten wiederholen?`, { title: "Fehlgeschlagene erneut", confirmLabel: "Wiederholen" }))) return;
    const btn = view.querySelector("[data-retry]");
    btn.disabled = true;   // Doppelklick-Schutz; der Server lehnt eine zweite Wiederholung binnen 60 s ohnehin ab.
    try { const r = await api(`/api/rmm/job-runs/${run.id}/retry`, { method: "POST" }); location.hash = `#/rmm/jobs/lauf/${r.runId}`; }
    catch (ex) { btn.disabled = false; stackDialog.error(ex.message); }
  });
  // Auto-Aktualisierung, solange der Lauf offen ist und die Ansicht noch dieselbe ist.
  if (open) {
    const here = location.hash;
    setTimeout(() => { if (location.hash === here && !document.querySelector("#dialog-overlay:not(.hidden)")) renderRmmJobRun(id); }, 15000);
  }
}

// Rückfrage für Massen-Neustarts (Tiefen-Audit A8, P1-2): der Server antwortet mit 409
// „power-confirm" und allem, was man vor dem Bestätigen wissen muss. Die Zahl der Geräte wird
// eingetippt, nicht nur geklickt. Liefert die bestätigte Zahl oder null (abgebrochen oder falsch —
// dann meldet die Funktion das selbst). Auch von rmm-patches-ui.js benutzt.
async function rmmPowerConfirm(d, message) {
  const lines = [
    message,
    d.servers ? `Darunter ${d.servers} Server/DC: ${d.serverNames.join(", ")}${d.servers > d.serverNames.length ? " …" : ""}.` : "",
    d.skippedServers ? `${d.skippedServers} Server/DC werden ausgelassen.` : "",
    d.businessHours ? "Achtung: Es ist Geschäftszeit (laut Einstellungen › Unternehmen) — angemeldete Benutzer verlieren ungesicherte Arbeit." : "",
    d.delayMinutes ? `Start in ${d.delayMinutes} min; bis dahin lässt sich der Lauf abbrechen.` : "Start sofort, ohne Vorlauf.",
    d.overrideBrake ? "Die Neustart-Bremse wird dafür aufgehoben (Recht „Massen-Neustarts ohne Obergrenze“)." : "",
    `Zur Bestätigung ${d.total} eintippen:`,
  ].filter(Boolean);
  const typed = await stackDialog.prompt(lines.join("\n\n"), { title: "Massen-Neustart bestätigen", value: "", confirmLabel: "Neu starten" });
  if (typed === null) return null;
  if (String(typed).trim() !== String(d.total)) { stackDialog.error("Die eingetippte Anzahl stimmt nicht — nichts ausgeführt."); return null; }
  return d.total;
}

// Massenaktion: ein Befehl an eine Gruppe, einen ganzen Kunden oder ausgewählte Geräte (Kap. 65,
// 162). preset: { agentIds, label, customerId } aus der Mehrfachauswahl in "Alle Geräte" (R3).
// Skripte aus der Bibliothek gehen seit der Tiefe-Runde (R9) auch hier.
async function openMassAction(catalog, preset = null) {
  const [customers, groups, scriptsData] = await Promise.all([
    preset ? Promise.resolve([]) : api("/api/customers").then((r) => r.customers).catch(() => []),
    preset ? Promise.resolve([]) : api("/api/rmm/groups").then((r) => r.items).catch(() => []),
    can("rmm.script.run") ? api(`/api/rmm/scripts${preset && preset.customerId ? `?customerId=${preset.customerId}` : ""}`).catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
  ]);
  // Kundeneigene Skripte nur, wenn alle Geräte zu genau diesem Kunden gehören.
  const scriptList = scriptsData.items.filter((x) => x.version_id && !x.archived_at && (!x.customer_id || (preset && preset.customerId === x.customer_id)));
  const types = stepTypes(catalog).filter(([k]) => k !== "RUN_SCRIPT" || scriptList.length);
  await loadStepSoftware();
  const answer = await rmmDialog(`
    <h2>Massenaktion</h2>
    <form id="mass-form" class="stack">
      <div class="field"><label for="ma-type">Befehl</label><select id="ma-type">${types.map(([k, d]) => `<option value="${k}">${escapeHtml(d.label)}</option>`).join("")}</select></div>
      <div id="ma-params"></div>
      <div id="ma-power" class="stack" hidden>
        <label class="check"><input type="checkbox" id="ma-servers"> Server und Domänencontroller einschließen</label>
        <p class="m-0 field-hint">Ohne Haken werden Server, Domänencontroller, Terminalserver und Hyper-V-Hosts ausgelassen. Mit Haken nur mit dem Recht „Massen-Neustarts ohne Obergrenze“.</p>
        <div class="field"><label for="ma-delay">Vorlauf (Minuten)</label><input id="ma-delay" type="number" min="0" max="60" value="5" class="rmm-delay-input">
          <span class="field-hint">So lange wird nichts ausgeliefert — in der Laufansicht lässt sich der Lauf bis dahin abbrechen.</span></div>
      </div>
      ${preset ? `<p class="m-0"><strong>Ziel:</strong> ${escapeHtml(preset.label)}</p>` : `<div class="field"><label for="ma-target">Ziel</label><select id="ma-target">
        ${groups.map((g) => `<option value="g${g.id}">Gruppe: ${escapeHtml(g.name)}</option>`).join("")}
        ${customers.map((c) => `<option value="c${c.id}">Kunde: ${escapeHtml(c.name)}</option>`).join("")}</select></div>`}
      ${rolloutFieldsHtml("ma")}
      <p class="m-0 muted" id="ma-count" role="status"></p>
      <p class="field-error" id="ma-error" role="alert" hidden></p>
      <div class="cluster"><button type="submit" class="btn btn-primary">Ausführen</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "mass-form", async (form) => {
    const target = preset ? { agentIds: preset.agentIds } : readMassTarget(form);
    const type = form.querySelector("#ma-type").value;
    const params = {};
    form.querySelectorAll("[data-p]").forEach((el) => { if (el.value !== "") params[el.dataset.p] = el.dataset.num ? Number(el.value) : el.value; });
    const err = form.querySelector("#ma-error");
    const extra = {};
    if (type === "RUN_SCRIPT") {
      const sv = Number(form.querySelector("[data-script]")?.value);
      if (!sv) { err.textContent = "Bitte ein Skript wählen."; err.hidden = false; return undefined; }
      extra.scriptVersionId = sv;
      extra.args = collectArgs(form.querySelector("[data-args]") || form);
    }
    // Neustart/Abschalten (Tiefen-Audit A8, P1-2): Server nur mit Haken, Vorlauf, Bestätigung per Zahl.
    const isPower = type === "REBOOT" || type === "SHUTDOWN" || (type === "PATCH_INSTALL" && ["window", "force_after_deadline"].includes(params.reboot));
    if (isPower) {
      extra.includeServers = form.querySelector("#ma-servers").checked;
      extra.delayMinutes = Number(form.querySelector("#ma-delay").value || 0);
    }
    const body = { type, params, target, rollout: readRolloutFields(form, "ma"), ...extra, ...(preset && preset.customerId ? { customerId: preset.customerId } : {}) };
    if (preset && !isPower && !(await stackDialog.confirm(`„${form.querySelector("#ma-type").selectedOptions[0].textContent}" auf ${preset.agentIds.length} ${preset.agentIds.length === 1 ? "Gerät" : "Geräten"} ausführen?`, { title: "Massenaktion", confirmLabel: "Ausführen" }))) return undefined;
    const send = (confirmFlag, more = {}) => api("/api/rmm/mass-action", { method: "POST", body: JSON.stringify({ ...body, confirm: confirmFlag, ...more }) });
    try {
      return await send(false);
    } catch (ex) {
      if (ex.status === 409 && ex.data && ex.data.code === "power-confirm") {
        const count = await rmmPowerConfirm(ex.data, ex.message);
        if (count === null) return undefined;
        try { return await send(true, { confirmCount: count }); } catch (ex2) { err.textContent = ex2.message; err.hidden = false; return undefined; }
      }
      if (/bestätigen/.test(ex.message) && await stackDialog.confirm(`${ex.message}\n\nWirklich ausführen?`)) {
        try { return await send(true); } catch (ex2) { err.textContent = ex2.message; err.hidden = false; return undefined; }
      }
      err.textContent = ex.message;
      err.hidden = false;
      return undefined;
    }
  }, (form) => {
    const typeSel = form.querySelector("#ma-type");
    const drawParams = () => {
      form.querySelector("#ma-power").hidden = !["REBOOT", "SHUTDOWN", "PATCH_INSTALL"].includes(typeSel.value);
      form.querySelector("#ma-params").innerHTML = stepParamsHtml(typeSel.value, {}, "ma", scriptList);
      const sel = form.querySelector("[data-script]");
      if (sel) {
        sel.addEventListener("change", () => {
          const cur = scriptList.find((x) => x.version_id === Number(sel.value));
          form.querySelector("[data-args]").innerHTML = cur ? scriptArgsFieldsHtml(cur.parameters || [], "ma-arg", {}, []) : "";
          wireSecretButtons(form);
        });
      }
    };
    typeSel.addEventListener("change", drawParams);
    drawParams();
    if (preset) {
      form.querySelector("#ma-count").textContent = `Trifft ${preset.agentIds.length} ${preset.agentIds.length === 1 ? "Gerät" : "Geräte"} mit Agent.`;
      return;
    }
    const count = async () => {
      const out = form.querySelector("#ma-count");
      out.textContent = "Zählt Geräte …";
      try {
        const r = await api("/api/rmm/jobs/preview-targets", { method: "POST", body: JSON.stringify({ target: readMassTarget(form) }) });
        out.textContent = `Trifft ${r.total} ${r.total === 1 ? "Gerät" : "Geräte"}.`;
      } catch (ex) { out.textContent = ex.message; }
    };
    form.querySelector("#ma-target").addEventListener("change", count);
    count();
  });
  if (answer && answer.runId) {
    rmmHoldNotice(answer);
    location.hash = `#/rmm/jobs/lauf/${answer.runId}`;
  }
}

function readMassTarget(form) {
  const v = form.querySelector("#ma-target").value;
  return v.startsWith("g") ? { groupId: Number(v.slice(1)) } : { customerId: Number(v.slice(1)) };
}
