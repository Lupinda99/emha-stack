// Dateien, Registry und Live-Terminal am Gerät (Masterplan Kap. 80–82, 86). Agent-Ausbau 2026-09-23.
//
// Geladen nach rmm-tools-ui.js; nutzt dessen Helfer (rmmRun, rmmDialog, rmmStatusBadge,
// rmmErrorHtml, rmmFailureText, RMM_TOOLS).
"use strict";

const FOLDER_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>';
// FILE_ICON kommt aus app.js.
const DRIVE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="13" width="18" height="7" rx="2"></rect><path d="M5 13l2-8h10l2 8"></path><path d="M17 17h.01"></path></svg>';

function fmtBytes(n) {
  if (n == null) return "–";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0, v = Number(n);
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toLocaleString("de-DE", { maximumFractionDigits: i ? 1 : 0 })} ${u[i]}`;
}

// --- Dateien ------------------------------------------------------------------------------------

function renderFilesTool(panel, agent) {
  let current = "";
  const mayWrite = can("rmm.files.write");
  const mayDelete = can("rmm.files.delete");

  async function open(path) {
    panel.innerHTML = loadingHtml("Lädt Ordner …");
    let c;
    try { c = await rmmRun(agent.id, "FILE_LIST", path ? { path } : {}); }
    catch (err) { panel.innerHTML = rmmErrorHtml(err.message, false); return; }
    if (c.status !== "success" || !c.result) {
      panel.innerHTML = rmmErrorHtml(rmmFailureText(c));
      panel.querySelector("[data-tool-retry]")?.addEventListener("click", () => open(path));
      return;
    }
    current = c.result.path || "";
    draw(c.result);
  }

  function crumbs(path) {
    if (!path) return `<strong>Laufwerke</strong>`;
    const parts = path.replace(/\\+$/, "").split("\\");
    let acc = "";
    const links = parts.map((p, i) => {
      acc = i === 0 ? `${p}\\` : `${acc}${i > 1 ? "\\" : ""}${p}`;
      return `<button type="button" class="btn btn-ghost btn-sm" data-go="${escapeHtml(acc)}">${escapeHtml(p || "\\")}</button>`;
    });
    return `<button type="button" class="btn btn-ghost btn-sm" data-go="">Laufwerke</button> › ${links.join(" › ")}`;
  }

  function draw(result) {
    const entries = result.entries || [];
    const isDrives = !result.path;
    panel.innerHTML = `
      <div class="toolbar">
        <nav aria-label="Pfad" class="gap-1 cluster">${crumbs(result.path)}</nav>
        <span class="spacer"></span>
        <button type="button" class="btn btn-ghost btn-sm" data-reload>Aktualisieren</button>
        ${!isDrives && mayWrite ? `<button type="button" class="btn btn-ghost btn-sm" data-mkdir>Neuer Ordner …</button>
          <label class="btn btn-ghost btn-sm" style="cursor:pointer;">Hochladen …<input type="file" data-upload hidden></label>` : ""}
      </div>
      <p class="mt-2 mb-2 mx-0 text-sm muted">${entries.length} Einträge · Zugriff als SYSTEM</p>
      <div class="table-scroll">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">${isDrives ? "Laufwerke" : `Inhalt von ${escapeHtml(result.path)}`}</caption>
        <thead><tr><th scope="col">Name</th><th scope="col" class="num">Größe</th><th scope="col">Geändert</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>
          ${result.parent !== undefined && result.path ? `<tr><th scope="row" data-label="Name"><button type="button" class="btn btn-ghost btn-sm" data-go="${escapeHtml(result.parent)}">${FOLDER_ICON} ..</button></th><td></td><td></td><td></td></tr>` : ""}
          ${entries.map((e) => `<tr>
            <th scope="row" data-label="Name">${e.type === "file"
              ? `<span class="gap-1 cluster">${FILE_ICON} ${escapeHtml(e.name)}</span>`
              : `<button type="button" class="btn btn-ghost btn-sm" data-go="${escapeHtml(e.path)}">${e.type === "drive" ? DRIVE_ICON : FOLDER_ICON} ${escapeHtml(e.name)}${e.label ? ` (${escapeHtml(e.label)})` : ""}</button>`}
              ${e.hidden || e.system || e.link ? `<span class="text-xs muted">${[e.hidden && "versteckt", e.system && "System", e.link && "Verknüpfung"].filter(Boolean).join(", ")}</span>` : ""}</th>
            <td data-label="Größe" class="num">${e.type === "drive" ? `${fmtBytes(e.free)} frei von ${fmtBytes(e.size)}` : e.type === "file" ? fmtBytes(e.size) : ""}</td>
            <td data-label="Geändert" class="text-xs">${e.modified ? escapeHtml(window.stackFormat.dateTime(e.modified)) : ""}</td>
            <td data-label="Aktionen"><div class="cluster">
              ${e.type === "file" ? `<button type="button" class="btn btn-ghost btn-sm" data-download="${escapeHtml(e.path)}">Herunterladen</button>
                <button type="button" class="btn btn-ghost btn-sm" data-hash="${escapeHtml(e.path)}">SHA-256</button>` : ""}
              ${e.type !== "drive" && mayWrite ? `<button type="button" class="btn btn-ghost btn-sm" data-rename="${escapeHtml(e.path)}" data-name="${escapeHtml(e.name)}">Umbenennen</button>` : ""}
              ${e.type !== "drive" && mayDelete ? `<button type="button" class="btn btn-ghost btn-sm" data-delete="${escapeHtml(e.path)}" data-dir="${e.type === "dir" ? 1 : 0}">Löschen</button>` : ""}
            </div></td>
          </tr>`).join("")}
        </tbody>
      </table>
      </div>
      <p id="files-status" role="status" class="text-sm muted"></p>`;
    const status = panel.querySelector("#files-status");
    panel.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => open(b.dataset.go)));
    panel.querySelector("[data-reload]").addEventListener("click", () => open(current));
    panel.querySelector("[data-mkdir]")?.addEventListener("click", async () => {
      const name = await stackDialog.prompt("Name des neuen Ordners:", { title: "Neuer Ordner", confirmLabel: "Anlegen" });
      if (!name) return;
      await simple("FILE_MKDIR", { path: `${current.replace(/\\$/, "")}\\${name}` });
    });
    panel.querySelectorAll("[data-rename]").forEach((b) => b.addEventListener("click", async () => {
      const newName = await stackDialog.prompt("Neuer Name:", { title: "Umbenennen", value: b.dataset.name, confirmLabel: "Umbenennen" });
      if (!newName || newName === b.dataset.name) return;
      await simple("FILE_RENAME", { path: b.dataset.rename, newName });
    }));
    panel.querySelectorAll("[data-delete]").forEach((b) => b.addEventListener("click", async () => {
      const dir = b.dataset.dir === "1";
      if (!await stackDialog.confirm(`${dir ? "Ordner samt Inhalt" : "Datei"} löschen?\n\n${b.dataset.delete}\n\nDas lässt sich nicht rückgängig machen.`)) return;
      await simple("FILE_DELETE", { path: b.dataset.delete, recursive: dir });
    }));
    panel.querySelectorAll("[data-hash]").forEach((b) => b.addEventListener("click", async () => {
      status.textContent = "Berechnet …";
      const c = await rmmRun(agent.id, "FILE_HASH", { path: b.dataset.hash });
      status.textContent = c.status === "success" ? `${b.dataset.hash}: ${c.result.sha256}` : rmmFailureText(c);
    }));
    panel.querySelectorAll("[data-download]").forEach((b) => b.addEventListener("click", () => download(b.dataset.download, status)));
    panel.querySelector("[data-upload]")?.addEventListener("change", (e) => upload(e.target.files[0], status));
  }

  async function simple(type, params) {
    try {
      const c = await rmmRun(agent.id, type, params);
      if (c.status !== "success") stackDialog.error(rmmFailureText(c));
    } catch (err) { stackDialog.error(err.message); }
    open(current);
  }

  // Herunterladen: der Agent schickt die Datei in Blöcken an den Server; sobald sie dort
  // vollständig und geprüft ist, holt der Browser sie.
  async function download(path, status) {
    status.textContent = `Holt ${path} vom Gerät …`;
    try {
      const t = await api(`/api/agents/${agent.id}/files/pull`, { method: "POST", body: JSON.stringify({ path }) });
      for (let i = 0; i < 600; i++) {
        const s = await api(`/api/transfers/${t.transferId}`);
        if (s.status === "ready" || s.status === "done") {
          status.textContent = `${s.file_name}: ${fmtBytes(s.size)}, SHA-256 ${s.sha256.slice(0, 16)}… — Download startet.`;
          const a = document.createElement("a");
          a.href = `/api/transfers/${t.transferId}/file`;
          a.download = s.file_name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          return;
        }
        if (s.status === "failed" || s.status === "expired") { status.textContent = `Fehlgeschlagen: ${s.detail || s.status}`; return; }
        status.textContent = `Überträgt … ${fmtBytes(s.received)}`;
        await new Promise((r) => setTimeout(r, 1500));
      }
    } catch (err) { status.textContent = err.message; }
  }

  async function upload(file, status) {
    if (!file) return;
    if (file.size > 512 * 1024 * 1024) { stackDialog.warn("Höchstens 512 MB."); return; }
    const target = `${current.replace(/\\$/, "")}\\${file.name}`;
    const overwrite = await stackDialog.confirm(`„${file.name}" nach ${current} hochladen?\n\nEine vorhandene Datei gleichen Namens wird ersetzt.`, { title: "Datei hochladen", confirmLabel: "Hochladen und ersetzen" });
    if (!overwrite) return;
    status.textContent = `Lädt ${file.name} auf den Server …`;
    try {
      // Signierte Befehle (Paket H2): Datei aufs Gerät ist signaturpflichtig — der Kopf sagt dem Server, dass
      // dieser Browser signieren kann; eine Antwort „wartet auf Signatur“ führt dokuSign zu Ende.
      const sign = window.dokuSign && window.dokuSign.capable() ? { "X-Doku-Sign": "1" } : {};
      const res = await fetch(`/api/agents/${agent.id}/files/push?path=${encodeURIComponent(target)}&overwrite=1`, {
        method: "POST", headers: { "Content-Type": "application/octet-stream", ...sign }, body: file,
      });
      let body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `Fehler ${res.status}`);
      if (res.status === 202 && body.status === "awaiting_signature" && body.signing && window.dokuSign) {
        status.textContent = "Bitte mit Windows Hello oder dem Sicherheitsschlüssel signieren …";
        body = await window.dokuSign.complete(body);
      } else if (body.signatureNotice) {
        stackDialog.warn(body.signatureNotice);
      }
      status.textContent = "Auf dem Server — das Gerät holt die Datei …";
      const c = await api(`/api/commands/${body.commandId}?wait=25`);
      status.textContent = c.done ? (c.status === "success" ? c.output : rmmFailureText(c)) : "Das Gerät arbeitet noch daran — später aktualisieren.";
      open(current);
    } catch (err) { status.textContent = err.message; }
  }

  open("");
}

// --- Registry ------------------------------------------------------------------------------------

function renderRegistryTool(panel, agent) {
  let hive = "HKLM", path = "";
  const mayWrite = can("rmm.registry.write");
  // Suchen und als .reg exportieren (REG_SEARCH/REG_EXPORT) kann der Agent ab 2.9.
  const v29 = rmmAgentAtLeast(agent, "2.9.0");
  let lastSearch = null;

  function searchResultHtml(s) {
    const what = { key: "Schlüssel", value: "Wertname", data: "Daten" };
    return `<section class="card stack" aria-label="Suchergebnis">
      <div class="toolbar"><h3 class="m-0">Treffer für „${escapeHtml(s.pattern)}“ in ${escapeHtml(s.hive)}${s.path ? `\\${escapeHtml(s.path)}` : ""}</h3>
        <span class="spacer"></span><button type="button" class="btn btn-ghost btn-sm" data-search-close>Schließen</button></div>
      <p class="m-0 text-sm muted">${s.hits.length} Treffer in ${s.visited} Schlüsseln${s.complete ? "" : ` · ${rmmStatusBadge("warn", s.note || "unvollständig")}`}</p>
      ${s.hits.length ? `<div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Treffer der Registry-Suche</caption>
        <thead><tr><th scope="col">Schlüssel</th><th scope="col">Fundstelle</th><th scope="col">Name</th><th scope="col">Daten</th></tr></thead>
        <tbody>${s.hits.map((h) => `<tr>
          <th scope="row" data-label="Schlüssel"><button type="button" class="btn btn-ghost btn-sm mono break-all" data-key="${escapeHtml(h.path)}">${escapeHtml(h.path || "(Wurzel)")}</button></th>
          <td data-label="Fundstelle">${escapeHtml(what[h.match] || h.match)}</td>
          <td data-label="Name" class="mono text-xs">${h.match === "key" ? "–" : escapeHtml(h.name || "(Standard)")}</td>
          <td data-label="Daten" class="mono text-xs break-all">${escapeHtml(h.data || "")}</td></tr>`).join("")}</tbody>
      </table></div>` : `<p class="m-0 muted">Nichts gefunden.</p>`}
    </section>`;
  }

  async function search(r) {
    const answer = await rmmDialog(`
      <h2>Registry durchsuchen</h2>
      <form id="rs-form" class="stack" novalidate>
        <div class="field"><label for="rs-pattern">Suchtext</label><input id="rs-pattern" class="mono" required maxlength="200" autocomplete="off" spellcheck="false">
          <p class="hint">Groß-/Kleinschreibung egal, kein Muster. Gesucht wird ab ${escapeHtml(hive)}${r.path ? `\\${escapeHtml(r.path)}` : ""} abwärts.</p></div>
        <fieldset class="stack"><legend>Suchen in</legend>
          <label class="check"><input type="checkbox" name="rs-in" value="keys" checked> Schlüsselnamen</label>
          <label class="check"><input type="checkbox" name="rs-in" value="values" checked> Wertnamen</label>
          <label class="check"><input type="checkbox" name="rs-in" value="data" checked> Daten</label>
        </fieldset>
        <p class="field-error" id="rs-error" role="alert" hidden></p>
        <div class="cluster"><button type="submit" class="btn btn-primary">Suchen</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "rs-form", (form) => {
      const pattern = form.querySelector("#rs-pattern").value.trim();
      const where = [...form.querySelectorAll("[name=rs-in]:checked")].map((x) => x.value);
      const err = form.querySelector("#rs-error");
      if (!pattern || !where.length) { err.textContent = !pattern ? "Suchtext fehlt." : "Mindestens eine Fundstelle wählen."; err.hidden = false; return undefined; }
      return { pattern, in: where };
    });
    if (!answer) return;
    const status = panel.querySelector("#reg-status");
    status.textContent = "Sucht auf dem Gerät … (höchstens 30 Sekunden)";
    try {
      const c = await rmmRun(agent.id, "REG_SEARCH", { hive, ...(r.path ? { path: r.path } : {}), pattern: answer.pattern, in: answer.in, max: 200 });
      if (c.status !== "success" || !c.result) { status.textContent = rmmFailureText(c); return; }
      lastSearch = c.result;
      draw(r);
    } catch (err) { status.textContent = err.message; }
  }

  // Export: wie „Herunterladen“ bei Dateien — der Agent schickt die .reg-Datei an den Server, der
  // Browser holt sie dort ab. Scheitert der Befehl (zu groß, Schlüssel weg), steht der Grund im Befehl.
  async function exportKey(r) {
    const status = panel.querySelector("#reg-status");
    status.textContent = `Exportiert ${hive}\\${r.path} …`;
    try {
      const t = await api(`/api/agents/${agent.id}/registry/export`, { method: "POST", body: JSON.stringify({ hive, path: r.path }) });
      for (let i = 0; i < 200; i++) {
        const s = await api(`/api/transfers/${t.transferId}`);
        if (s.status === "ready" || s.status === "done") {
          status.textContent = `${s.file_name}: ${fmtBytes(s.size)} — Download startet.`;
          const a = document.createElement("a");
          a.href = `/api/transfers/${t.transferId}/file`;
          a.download = s.file_name;
          document.body.appendChild(a);
          a.click();
          a.remove();
          return;
        }
        if (s.status === "failed" || s.status === "expired") { status.textContent = `Fehlgeschlagen: ${s.detail || s.status}`; return; }
        const c = await api(`/api/commands/${t.commandId}`);
        if (c.done && c.status !== "success") { status.textContent = rmmFailureText(c); return; }
        status.textContent = s.received ? `Überträgt … ${fmtBytes(s.received)}` : "Wartet auf das Gerät …";
        await new Promise((res) => setTimeout(res, 1500));
      }
      status.textContent = "Das Gerät hat nicht geantwortet — später erneut versuchen.";
    } catch (err) { status.textContent = err.message; }
  }

  async function open(h, p) {
    hive = h; path = p;
    panel.innerHTML = loadingHtml("Lädt Schlüssel …");
    let c;
    try { c = await rmmRun(agent.id, "REG_LIST", p ? { hive: h, path: p } : { hive: h }); }
    catch (err) { panel.innerHTML = rmmErrorHtml(err.message, false); return; }
    if (c.status !== "success" || !c.result) {
      panel.innerHTML = rmmErrorHtml(rmmFailureText(c));
      panel.querySelector("[data-tool-retry]")?.addEventListener("click", () => open(h, p));
      return;
    }
    draw(c.result);
  }

  function draw(r) {
    const parts = r.path ? r.path.split("\\") : [];
    // Suche/Export in HKLM und HKU erst ab zwei Ebenen (Server: command-state.js registryDepthError).
    const regDeep = !["HKLM", "HKU"].includes(hive) || parts.filter((x) => x.trim()).length >= 2;
    panel.innerHTML = `
      <div class="toolbar">
        <label class="sr-only" for="reg-hive">Zweig</label>
        <select id="reg-hive">${["HKLM", "HKCU", "HKCR", "HKU", "HKCC"].map((x) => `<option ${x === hive ? "selected" : ""}>${x}</option>`).join("")}</select>
        <input type="text" id="reg-path" class="mono rmm-reg-path" aria-label="Pfad" value="${escapeHtml(r.path)}">
        <button type="button" class="btn btn-ghost btn-sm" data-goto>Öffnen</button>
        ${mayWrite ? `<button type="button" class="btn btn-ghost btn-sm" data-newkey>Neuer Schlüssel …</button><button type="button" class="btn btn-ghost btn-sm" data-newval>Neuer Wert …</button>` : ""}
        ${v29 && !regDeep ? `<button type="button" class="btn btn-ghost btn-sm" disabled title="In HKLM und HKU erst zwei Ebenen tief öffnen">Suchen und Exportieren (ab zwei Ebenen)</button>` : ""}
        ${v29 && regDeep ? `<button type="button" class="btn btn-ghost btn-sm" data-search>Suchen …</button>
          ${r.path ? `<button type="button" class="btn btn-ghost btn-sm" data-export>Exportieren (.reg)</button>` : ""}` : ""}
        ${v29 ? "" : `<button type="button" class="btn btn-ghost btn-sm" disabled title="Ab Agent 2.9">Suchen und Exportieren (ab Agent 2.9)</button>`}
      </div>
      <p class="text-sm muted">HKCU ist die Registry des Agenten (SYSTEM). Die Einstellungen angemeldeter Benutzer stehen unter HKU\\&lt;SID&gt;.</p>
      <p class="text-sm m-0" id="reg-status" role="status"></p>
      ${lastSearch ? searchResultHtml(lastSearch) : ""}
      <div class="grid-auto" style="grid-template-columns:minmax(12rem,1fr) 2fr; align-items:start;">
        <section class="card">
          <h3 class="mt-0">Schlüssel</h3>
          <ul class="run-list">
            ${parts.length ? `<li><button type="button" class="btn btn-ghost btn-sm" data-key="${escapeHtml(parts.slice(0, -1).join("\\"))}">..</button></li>` : ""}
            ${r.subkeys.map((k) => `<li><button type="button" class="btn btn-ghost btn-sm" data-key="${escapeHtml(r.path ? `${r.path}\\${k}` : k)}">${FOLDER_ICON} ${escapeHtml(k)}</button></li>`).join("") || '<li class="muted">keine Unterschlüssel</li>'}
          </ul>
          ${mayWrite && r.path ? `<button type="button" class="btn btn-ghost btn-sm" data-delkey>Diesen Schlüssel löschen …</button>` : ""}
        </section>
        <section class="card">
          <h3 class="mt-0">Werte</h3>
          <div class="table-scroll"><table class="data-table is-compact is-cards">
            <caption class="sr-only">Werte</caption>
            <thead><tr><th scope="col">Name</th><th scope="col">Typ</th><th scope="col">Daten</th>${mayWrite ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
            <tbody>${r.values.map((v) => `<tr>
              <th scope="row" data-label="Name" class="mono">${escapeHtml(v.name || "(Standard)")}</th>
              <td data-label="Typ" class="text-xs mono">${escapeHtml(v.type)}</td>
              <td data-label="Daten" class="text-xs break-all mono">${escapeHtml(v.data)}</td>
              ${mayWrite ? `<td data-label="Aktionen"><div class="cluster"><button type="button" class="btn btn-ghost btn-sm" data-edit="${escapeHtml(v.name)}" data-type="${escapeHtml(v.type)}">Ändern …</button>
                <button type="button" class="btn btn-ghost btn-sm" data-delval="${escapeHtml(v.name)}">Löschen</button></div></td>` : ""}
            </tr>`).join("") || `<tr><td colspan="4" class="muted">keine Werte</td></tr>`}</tbody>
          </table></div>
        </section>
      </div>`;
    panel.querySelector("#reg-hive").addEventListener("change", (e) => { lastSearch = null; open(e.target.value, ""); });
    panel.querySelector("[data-goto]").addEventListener("click", () => open(panel.querySelector("#reg-hive").value, panel.querySelector("#reg-path").value.replace(/^\\+|\\+$/g, "")));
    panel.querySelectorAll("[data-key]").forEach((b) => b.addEventListener("click", () => open(hive, b.dataset.key)));
    panel.querySelector("[data-search]")?.addEventListener("click", () => search(r));
    panel.querySelector("[data-export]")?.addEventListener("click", () => exportKey(r));
    panel.querySelector("[data-search-close]")?.addEventListener("click", () => { lastSearch = null; draw(r); });
    const write = async (type, params, question) => {
      if (question && !await stackDialog.confirm(question)) return;
      try {
        const c = await rmmRun(agent.id, type, { hive, ...params });
        if (c.status !== "success") stackDialog.error(rmmFailureText(c));
      } catch (err) { stackDialog.error(err.message); }
    };
    panel.querySelector("[data-newkey]")?.addEventListener("click", async () => {
      const name = await stackDialog.prompt("Name des neuen Unterschlüssels:", { title: "Neuer Schlüssel", confirmLabel: "Anlegen" });
      if (!name) return;
      await write("REG_CREATE_KEY", { path: r.path ? `${r.path}\\${name}` : name });
      open(hive, r.path);
    });
    panel.querySelector("[data-delkey]")?.addEventListener("click", async () => {
      await write("REG_DELETE_KEY", { path: r.path }, `Schlüssel ${hive}\\${r.path} samt allen Unterschlüsseln löschen?`);
      open(hive, parts.slice(0, -1).join("\\"));
    });
    const editValue = async (name, type, data) => {
      const answer = await rmmDialog(`
        <h2>${name === null ? "Neuer Wert" : `Wert ${escapeHtml(name || "(Standard)")}`}</h2>
        <form id="rv-form" class="stack">
          <div class="field"><label for="rv-name">Name</label><input id="rv-name" class="mono" value="${escapeHtml(name || "")}" ${name !== null ? "readonly" : ""}></div>
          <div class="field"><label for="rv-type">Typ</label><select id="rv-type">${["REG_SZ", "REG_EXPAND_SZ", "REG_DWORD", "REG_QWORD", "REG_MULTI_SZ", "REG_BINARY"].map((t) => `<option ${t === type ? "selected" : ""}>${t}</option>`).join("")}</select></div>
          <div class="field"><label for="rv-data">Daten</label><textarea id="rv-data" rows="4" class="mono">${escapeHtml(data || "")}</textarea>
            <p class="hint">DWORD/QWORD dezimal oder 0x…; Mehrfachzeichenfolge: eine Zeile je Eintrag; Binär: Hex-Ziffern.</p></div>
          <div class="cluster"><button type="submit" class="btn btn-primary">Speichern</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
        </form>`, "rv-form", (form) => ({ name: form.querySelector("#rv-name").value, type: form.querySelector("#rv-type").value, data: form.querySelector("#rv-data").value }));
      if (!answer) return;
      await write("REG_SET_VALUE", { path: r.path, name: answer.name, type: answer.type, data: answer.data });
      open(hive, r.path);
    };
    panel.querySelector("[data-newval]")?.addEventListener("click", () => editValue(null, "REG_SZ", ""));
    panel.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => {
      const v = r.values.find((x) => x.name === b.dataset.edit);
      // DWORD/QWORD werden als "0x… (dezimal)" angezeigt — zum Bearbeiten nur die Dezimalzahl.
      const m = /\((\d+)\)$/.exec(v.data || "");
      editValue(v.name, v.type, m && (v.type === "REG_DWORD" || v.type === "REG_QWORD") ? m[1] : v.data);
    }));
    panel.querySelectorAll("[data-delval]").forEach((b) => b.addEventListener("click", async () => {
      await write("REG_DELETE_VALUE", { path: r.path, name: b.dataset.delval }, `Wert „${b.dataset.delval || "(Standard)"}" löschen?`);
      open(hive, r.path);
    }));
  }

  open("HKLM", "");
}

// --- Live-Terminal ----------------------------------------------------------------------------

function renderTerminalTool(panel, agent) {
  const shells = [
    ...(can("rmm.terminal.powershell") ? [["powershell", "PowerShell"]] : []),
    ...(can("rmm.terminal.cmd") ? [["cmd", "CMD"]] : []),
  ];
  panel.innerHTML = `
    <section class="card stack">
      <div class="toolbar">
        <label class="sr-only" for="term-shell">Shell</label>
        <select id="term-shell">${shells.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
        <button type="button" class="btn btn-primary btn-sm" data-open>Terminal öffnen</button>
        <button type="button" class="btn btn-ghost btn-sm" data-close hidden>Beenden</button>
        <span class="spacer"></span>
        <span id="term-state" role="status" class="text-sm muted">nicht verbunden</span>
      </div>
      <pre id="term-out" class="terminal-screen" aria-live="polite" aria-label="Terminal-Ausgabe"></pre>
      <form id="term-form" class="cluster" style="flex-wrap:nowrap;">
        <label class="sr-only" for="term-in">Eingabe</label>
        <input id="term-in" class="mono" autocomplete="off" spellcheck="false" disabled placeholder="Befehl eingeben, Enter sendet" style="flex:1;">
        <button type="submit" class="btn btn-ghost btn-sm" disabled>Senden</button>
      </form>
      <p class="m-0 hint">Läuft als SYSTEM. Jede Eingabe wird protokolliert. Programme, die ein eigenes Konsolenfenster brauchen, gehen hier nicht — dafür gibt es Remote Desktop.</p>
    </section>`;
  const out = panel.querySelector("#term-out");
  const input = panel.querySelector("#term-in");
  const state = panel.querySelector("#term-state");
  const openBtn = panel.querySelector("[data-open]");
  const closeBtn = panel.querySelector("[data-close]");
  let sid = null, after = 0, alive = false;
  const history = [];
  let histPos = 0;

  const write = (text) => {
    out.textContent += text;
    if (out.textContent.length > 400000) out.textContent = out.textContent.slice(-300000);
    out.scrollTop = out.scrollHeight;
  };

  async function pump() {
    while (alive && sid) {
      try {
        const r = await api(`/api/terminal/${sid}/output?after=${after}&wait=20`);
        for (const c of r.chunks) { write(c.text); after = c.seq; }
        if (r.agentSeen) state.textContent = "verbunden";
        if (r.closed) { stop(`beendet: ${r.closeReason || ""}`); return; }
      } catch (err) {
        state.textContent = err.message;
        await new Promise((res) => setTimeout(res, 3000));
      }
      // Die Sitzung gehört zu dieser Ansicht — wird sie verlassen, endet auch das Lauschen.
      if (!document.body.contains(panel)) { alive = false; api(`/api/terminal/${sid}/close`, { method: "POST" }).catch(() => {}); }
    }
  }

  function stop(text) {
    alive = false;
    state.textContent = text;
    input.disabled = true;
    panel.querySelector("#term-form button").disabled = true;
    openBtn.hidden = false;
    closeBtn.hidden = true;
  }

  openBtn.addEventListener("click", async () => {
    openBtn.disabled = true;
    state.textContent = "öffnet …";
    try {
      const r = await api(`/api/agents/${agent.id}/terminal`, { method: "POST", body: JSON.stringify({ shell: panel.querySelector("#term-shell").value }) });
      sid = r.sessionId; after = 0; alive = true;
      out.textContent = "";
      // Bedenkzeit (Server beim Kunden mit Bedenkzeit): der Agent öffnet die Sitzung erst nach Ablauf.
      state.textContent = r.held ? `gehalten (Bedenkzeit) — öffnet sich um ${holdClock(r.holdUntil)} Uhr, falls niemand abbricht` : "wartet auf den Agenten …";
      rmmHoldNotice(r);
      input.disabled = false;
      panel.querySelector("#term-form button").disabled = false;
      openBtn.hidden = true;
      closeBtn.hidden = false;
      input.focus();
      pump();
    } catch (err) {
      state.textContent = err.message;
    } finally {
      openBtn.disabled = false;
    }
  });
  closeBtn.addEventListener("click", async () => {
    if (sid) await api(`/api/terminal/${sid}/close`, { method: "POST" }).catch(() => {});
    stop("beendet");
  });
  panel.querySelector("#term-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!sid || !alive) return;
    const text = input.value;
    input.value = "";
    if (text) { history.push(text); histPos = history.length; }
    write(`> ${text}\n`);
    try { await api(`/api/terminal/${sid}/input`, { method: "POST", body: JSON.stringify({ text }) }); }
    catch (err) { write(`[${err.message}]\n`); }
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowUp" && histPos > 0) { histPos--; input.value = history[histPos]; e.preventDefault(); }
    else if (e.key === "ArrowDown" && histPos < history.length) { histPos++; input.value = history[histPos] || ""; e.preventDefault(); }
    else if (e.key === "c" && e.ctrlKey && !input.value && sid) {
      e.preventDefault();
      api(`/api/terminal/${sid}/input`, { method: "POST", body: JSON.stringify({ text: "\u0003" }) }).catch(() => {});
    }
  });
}

// --- Fernsteuerung (MeshCentral, Kap. 26, 74–78) --------------------------------------------------

const CONSENT_TEXT = {
  unattended: "ohne Rückfrage", "user-consent": "immer mit Zustimmung",
  "user-consent-if-logged-in": "mit Zustimmung, wenn jemand angemeldet ist", disabled: "gesperrt",
};

function renderRemoteTool(panel, agent) {
  async function load() {
    panel.innerHTML = loadingHtml("Lädt …");
    let r;
    try { r = await api(`/api/agents/${agent.id}/remote`); } catch (err) { panel.innerHTML = rmmErrorHtml(err.message, false); return; }
    const may = can("rmm.remote.desktop");
    const disabled = r.consent === "disabled";
    const cmd = r.lastCommand;
    // Je Modus gesperrt? (Notaus, Quarantäne, Vorfall, Richtlinie, eigene Rechte — remote-routes.js)
    const blocked = r.blocked || {};
    const openBtn = (mode, label, cls) => blocked[mode]
      ? `<button type="button" class="btn ${cls} btn-sm" disabled title="${escapeHtml(blocked[mode])}">${label}</button>`
      : `<button type="button" class="btn ${cls} btn-sm" data-open="${mode}">${label}</button>`;
    const blockedList = Object.entries(blocked).filter(([, why]) => why);
    const MODE_NAMES = { desktop: "Bildschirm", terminal: "Konsole", files: "Dateien" };
    panel.innerHTML = `
      <section class="card stack">
        <div class="toolbar">
          <div><strong>Fernsteuerung</strong> ${r.installed ? rmmStatusBadge("ok", "eingerichtet") : rmmStatusBadge("info", "nicht eingerichtet")}
            <div class="text-sm muted">Richtlinie: ${escapeHtml(CONSENT_TEXT[r.consent] || r.consent)} (gesetzt durch: ${escapeHtml(r.consentSource)})</div></div>
          <span class="spacer"></span>
          ${may && r.installed && !disabled ? `${openBtn("desktop", "Bildschirm", "btn-primary")}
            ${openBtn("terminal", "Konsole", "btn-ghost")}
            ${openBtn("files", "Dateien", "btn-ghost")}` : ""}
          ${may && !disabled ? `<button type="button" class="btn btn-ghost btn-sm" data-install>${r.installed ? "Neu einrichten" : "Einrichten"}</button>` : ""}
          ${may && r.installed ? `<button type="button" class="btn btn-ghost btn-sm" data-uninstall>Entfernen</button>` : ""}
        </div>
        ${!r.configured ? `<div class="callout callout-warn">Auf diesem Server ist die Fernsteuerung noch nicht eingerichtet (scripts/remote-setup.sh).</div>` : ""}
        ${disabled ? `<div class="callout">Die Richtlinie sperrt die Fernsteuerung für dieses Gerät.</div>` : ""}
        ${may && r.installed && !disabled && blockedList.length ? `<div class="callout callout-warn"><p class="m-0"><span aria-hidden="true">!</span> <strong>Eingeschränkt:</strong></p>
          <ul class="mt-1 mb-0 mx-0">${blockedList.map(([mode, why]) => `<li>${escapeHtml(MODE_NAMES[mode] || mode)}: ${escapeHtml(why)}</li>`).join("")}</ul></div>` : ""}
        ${cmd && !["success", "failed", "expired", "cancelled"].includes(cmd.status) ? `<p class="m-0 muted" role="status">${escapeHtml(cmd.type === "REMOTE_INSTALL" ? "Einrichtung" : "Entfernen")} läuft …</p>` : ""}
        ${cmd && cmd.status === "failed" ? rmmErrorHtml(`Letzter Versuch fehlgeschlagen: ${cmd.output || ""}`, false) : ""}
        <p class="m-0 hint">Die Sitzung öffnet sich in einem neuen Fenster auf remote-Server. Jede Sitzung wird protokolliert${r.consent !== "unattended" ? "; der angemeldete Benutzer muss zustimmen" : ""}.</p>
      </section>
      ${r.sessions.length ? `<section class="mt-4 card"><h3 class="mt-0">Letzte Sitzungen</h3>
        <ul class="run-list">${r.sessions.map((s) => `<li>${escapeHtml(window.stackFormat.dateTime(s.opened_at))} · ${escapeHtml(s.opened_by)} · ${escapeHtml(s.mode)}</li>`).join("")}</ul></section>` : ""}`;
    panel.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", async () => {
      // Das Fenster sofort öffnen (sonst blockiert der Browser es als Popup), die Adresse folgt.
      const win = window.open("about:blank", "_blank");
      try {
        const s = await api(`/api/agents/${agent.id}/remote/session`, { method: "POST", body: JSON.stringify({ mode: b.dataset.open }) });
        if (win) { win.opener = null; win.location.href = s.url; } else location.href = s.url;
      } catch (err) {
        if (win) win.close();
        stackDialog.error(err.message);
      }
    }));
    panel.querySelector("[data-install]")?.addEventListener("click", async () => {
      try { await api(`/api/agents/${agent.id}/remote/install`, { method: "POST" }); } catch (err) { stackDialog.error(err.message); }
      setTimeout(load, 1500);
    });
    panel.querySelector("[data-uninstall]")?.addEventListener("click", async () => {
      if (!await stackDialog.confirm("Fernsteuerung von diesem Gerät entfernen?")) return;
      try { await api(`/api/agents/${agent.id}/remote/uninstall`, { method: "POST" }); } catch (err) { stackDialog.error(err.message); }
      setTimeout(load, 1500);
    });
  }
  load();
}

RMM_TOOLS.push(
  { key: "fernsteuerung", label: "Fernsteuerung", group: "Zugriff", perm: "rmm.view", render: renderRemoteTool },
  { key: "dateien", label: "Dateien", group: "Zugriff", perm: "rmm.files.read", render: renderFilesTool },
  { key: "registry", label: "Registry", group: "Zugriff", perm: "rmm.registry.read", render: renderRegistryTool },
  { key: "terminal", label: "Terminal", group: "Zugriff", perm: "rmm.terminal.powershell", render: renderTerminalTool },
);
