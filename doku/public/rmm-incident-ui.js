// Vorfall-Modus (Tiefen-Audit A8, P1-1, Szenario 1 „Ransomware-Verdacht"):
//   Geräteakte   Banner „Vorfall offen seit …" bzw. Knopf „Vorfall melden …" (mountDeviceIncident)
//   #/rmm/alarme?ansicht=vorfaelle  Liste aller Vorfälle (RMM › Alarme, Segment Vorfälle)
//   #/rmm/vorfaelle/<id>   Vorfall mit Zeitleiste, Beweisen und Aktionen
//
// Geladen nach app.js, rmm-tools-ui.js und rmm-worklist-ui.js; nutzt deren Helfer (api,
// escapeHtml, can, rmmDialog, rmmStatusBadge, severityBadgeHtml, setHeaderPath, loadingHtml,
// openDialog, closeDialog, wlDateTime, wlAge).
"use strict";

const INC_ISOLATION_BADGE = {
  none: ["info", "nicht isoliert"], requested: ["info", "Isolierung beauftragt"], isolated: ["warn", "isoliert"],
  failed: ["danger", "Isolierung gescheitert"], "release-requested": ["info", "Aufhebung beauftragt"], released: ["ok", "Isolierung aufgehoben"],
};
const INC_STATUS_BADGE = {
  queued: ["info", "wartet"], delivered: ["info", "zugestellt"], running: ["info", "läuft"], success: ["ok", "fertig"],
  warning: ["warn", "Befund"], failed: ["danger", "gescheitert"], expired: ["danger", "nicht ausgeführt (abgelaufen)"], cancelled: ["danger", "abgebrochen"],
  isolated: ["warn", "isoliert"], released: ["ok", "aufgehoben"], resolved: ["ok", "geschlossen"], open: ["danger", "offen"],
  acknowledged: ["warn", "bestätigt"], suppressed: ["info", "unterdrückt"], installed: ["ok", "installiert"], reboot_required: ["warn", "Neustart nötig"],
};
const INC_SOURCE_LABEL = { incident: "Vorfall", alert: "Alarm", command: "Befehl", patch: "Update" };

// Ehrlich (Review M4): nach dem Isolieren gibt es keine automatische Rücknahme (erst mit Agent 2.7).
const INC_ROLLBACK_HTML = `<div class="callout callout-warn"><p class="m-0"><span aria-hidden="true">!</span> <strong>Rücknahme nur per Totmannschalter oder vor Ort.</strong>
  Fällt der Server später aus oder ändert sich seine Adresse, hebt das Gerät die Isolierung erst nach der eingestellten Zeit ohne Server-Kontakt selbst auf (Vorgabe 24 Stunden) —
  schneller geht es mit dem <a href="/api/rmm/incidents/rollback-script" download>Rücknahme-Skript</a>, am Gerät als Administrator ausgeführt.</p></div>`;

function incBadge(map, key) {
  const [kind, text] = map[key] || ["info", key || "–"];
  return rmmStatusBadge(kind, text);
}
function incIsolationText(inc) {
  return `${incBadge(INC_ISOLATION_BADGE, inc.isolation)}${inc.isolation === "isolated" && inc.isolated_at ? ` <span class="muted">seit ${escapeHtml(wlDateTime(inc.isolated_at))}</span>` : ""}`;
}

// --- Geräteakte --------------------------------------------------------------------------------

async function mountDeviceIncident(container, customerId, deviceId, deviceName) {
  if (!container) return;
  let data;
  try { data = await api(`/api/devices/${deviceId}/incident`); } catch { container.innerHTML = ""; return; }
  const inc = data.incident;
  if (inc) {
    container.innerHTML = `
      <div class="callout callout-danger" role="status">
        <p class="m-0"><span aria-hidden="true">✕</span> <strong>Vorfall offen seit ${escapeHtml(wlDateTime(inc.opened_at))}</strong> — ${escapeHtml(inc.kindLabel)}, gemeldet von ${escapeHtml(inc.opened_by)}.</p>
        <p class="mt-2 mb-0 mx-0 cluster">${incIsolationText(inc)}
          ${inc.automation_paused ? rmmStatusBadge("warn", "Automatik angehalten") : ""}
          ${inc.ticket_url ? `<a href="${escapeHtml(inc.ticket_url)}" target="_blank" rel="noopener">Ticket ${escapeHtml(inc.ticket_label)}</a>` : ""}
          <a class="btn btn-secondary btn-sm" href="#/rmm/vorfaelle/${inc.id}">Vorfall öffnen</a></p>
      </div>`;
    return;
  }
  if (!data.may || !data.prepare) { container.innerHTML = ""; return; }
  container.innerHTML = `<div class="cluster"><button type="button" class="btn btn-danger btn-sm" data-inc-start>Vorfall melden …</button></div>`;
  container.querySelector("[data-inc-start]").addEventListener("click", async () => {
    const id = await openIncidentDialog(deviceId, deviceName, data.prepare);
    if (id) location.hash = `#/rmm/vorfaelle/${id}`;
  });
}

async function openIncidentDialog(deviceId, deviceName, p) {
  const scriptsOk = p.agent && p.scripts;
  const answer = await rmmDialog(`
    <h2>Vorfall: ${escapeHtml(deviceName)}</h2>
    <form id="inc-form" class="stack">
      <p class="m-0">Für einen Verdacht wie Ransomware: das Gerät vom Netz trennen, Beweise sichern, ein kritisches Ticket mit Link zum Notfallhandbuch anlegen und die Automatik für das Gerät anhalten. Jeder Schritt steht danach in der Zeitleiste des Vorfalls.</p>
      ${p.reason ? `<div class="callout callout-warn"><p class="m-0"><span aria-hidden="true">!</span> ${escapeHtml(p.reason)}</p></div>` : ""}
      ${p.haltNote ? `<p class="m-0 muted"><span aria-hidden="true">!</span> ${escapeHtml(p.haltNote)}</p>` : ""}
      ${INC_ROLLBACK_HTML}
      <div class="field-row">
        <div class="field"><label for="inc-kind">Art</label><select id="inc-kind">${Object.entries(p.kinds).map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join("")}</select></div>
      </div>
      <div class="field"><label for="inc-summary">Beobachtung</label><textarea id="inc-summary" rows="3" maxlength="2000" placeholder="z. B. Dateien auf dem Laufwerk F: haben die Endung .locked, Defender meldet Ransom:Win32/…"></textarea></div>
      <label class="check"><input type="checkbox" id="inc-isolate"${scriptsOk ? " checked" : " disabled"}> Gerät isolieren — erreichbar bleiben nur ${escapeHtml((p.allowHosts || []).join(", ") || "der RMM-Server")}</label>
      <label class="check"><input type="checkbox" id="inc-shares"${scriptsOk ? " checked" : " disabled"}> Freigaben auf dem Gerät stoppen</label>
      <label class="check"><input type="checkbox" id="inc-snapshot"${p.agent ? " checked" : " disabled"}> Beweise sichern (Prozesse, Verbindungen, Sitzungen, Autostart, Ereignisse)</label>
      <label class="check"><input type="checkbox" id="inc-ticket"${p.ticketing ? " checked" : " disabled"}> Kritisches Ticket anlegen${p.ticketing ? "" : " (Ticket-Anbindung nicht eingerichtet)"}</label>
      <details class="fold"><summary>Weitere erlaubte Adressen (Proxy)</summary>
        <div class="field"><label for="inc-hosts">Hostnamen oder IPv4, durch Komma getrennt</label><input id="inc-hosts" maxlength="500" placeholder="proxy.firma.local">
          <span class="hint">Nur nötig, wenn das Gerät den RMM-Server über einen Proxy erreicht. Ist der Server gleich nach dem Isolieren nicht erreichbar, nimmt das Skript die Isolierung sofort zurück.</span></div>
      </details>
      <details class="fold"><summary>Totmannschalter (automatische Rücknahme)</summary>
        <div class="field"><label for="inc-deadman">Isolierung selbst aufheben nach … Stunden ohne Server-Kontakt</label><input id="inc-deadman" type="number" min="0" max="168" step="1" value="24" inputmode="numeric">
          <span class="hint">Eine geplante Aufgabe auf dem Gerät prüft alle 15 Minuten, ob der RMM-Server erreichbar ist. Ist er so lange nicht erreichbar (Serverausfall, neue Adresse), hebt sie die Isolierung auf — das Gerät bleibt nie dauerhaft ausgesperrt. 0 schaltet den Schalter ab.</span></div>
      </details>
      ${p.handbook ? `<p class="m-0 muted">Notfallhandbuch des Kunden: <a href="${escapeHtml(p.handbook)}" target="_blank" rel="noopener">öffnen</a></p>` : ""}
      <div class="field"><label for="inc-confirm">Zur Bestätigung den Gerätenamen eintippen: <strong>${escapeHtml(deviceName)}</strong></label><input id="inc-confirm" autocomplete="off" required></div>
      <p class="field-error" id="inc-error" role="alert" hidden></p>
      <div class="cluster"><button type="submit" class="btn btn-danger">Vorfall starten</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
    </form>`, "inc-form", (form) => {
    const err = form.querySelector("#inc-error");
    const confirmName = form.querySelector("#inc-confirm").value.trim();
    if (confirmName.toLowerCase() !== String(deviceName).trim().toLowerCase()) {
      err.textContent = "Der Gerätename stimmt nicht.";
      err.hidden = false;
      return undefined;
    }
    return {
      deviceId, confirmName, kind: form.querySelector("#inc-kind").value, summary: form.querySelector("#inc-summary").value.trim(),
      isolate: form.querySelector("#inc-isolate").checked, stopShares: form.querySelector("#inc-shares").checked,
      snapshot: form.querySelector("#inc-snapshot").checked, ticket: form.querySelector("#inc-ticket").checked,
      extraHosts: form.querySelector("#inc-hosts").value.trim(),
      deadmanHours: form.querySelector("#inc-deadman").value.trim(),
    };
  });
  if (!answer) return null;
  try {
    const out = await api("/api/rmm/incidents", { method: "POST", body: JSON.stringify(answer) });
    if (out.notes && out.notes.length) stackDialog.warn(out.notes.join(" "));
    else stackDialog.notice("Vorfall gestartet. Die Schritte laufen, sobald der Agent sich meldet.");
    return out.id;
  } catch (err) { stackDialog.error(err.message); return null; }
}

// --- Liste (RMM › Alarme › Vorfälle, #/rmm/alarme?ansicht=vorfaelle) ------------------------------

// Fix-Runde 1 (I3): eingebettet in Kunde › Alarme (opts.embedded) bleibt der Filter im
// Kundenkontext — kein eigener .view-header (der Rahmen liefert ihn), keine Kundenauswahl (der
// Kunde steht schon fest, opts.fixedCustomer), und der Statusfilter navigiert auf opts.baseHash
// statt auf die globale #/rmm/vorfaelle-Seite (die legacyRedirect ohnehin auf die RMM-Alarme ohne
// Vorfälle umleiten würde — genau das Herausfallen aus dem Kundenkontext, das dieser Fix behebt).
async function renderRmmIncidents(query, opts = {}) {
  view.innerHTML = loadingHtml("Lädt Vorfälle …");
  if (!opts.embedded) setHeaderPath(["RMM", "#/rmm"], "Vorfälle");
  const status = query && ["open", "closed"].includes(query.get("status")) ? query.get("status") : "";
  const customer = opts.fixedCustomer || (query && query.get("kunde")) || "";
  const [data, customers] = await Promise.all([
    api(`/api/rmm/incidents?${new URLSearchParams({ ...(status ? { status } : {}), ...(customer ? { customer_id: customer } : {}) })}`),
    opts.embedded ? Promise.resolve([]) : api("/api/customers").then((r) => r.customers).catch(() => []),
  ]);
  view.innerHTML = `
    ${opts.embedded ? "" : `<div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Vorfälle</h1>
        <p>Sicherheitsvorfälle je Gerät: Isolierung, Beweise, Ticket und Zeitleiste. Einen Vorfall meldet man in der Geräteakte („Vorfall melden …“).</p></div>
    </div>`}
    <div class="toolbar">
      <div class="field"><label for="inc-f-status" class="sr-only">Status</label><select id="inc-f-status">
        <option value=""${!status ? " selected" : ""}>Alle</option><option value="open"${status === "open" ? " selected" : ""}>Offen</option><option value="closed"${status === "closed" ? " selected" : ""}>Abgeschlossen</option></select></div>
      ${opts.embedded ? "" : `<div class="field"><label for="inc-f-cust" class="sr-only">Kunde</label><select id="inc-f-cust"><option value="">Alle Kunden</option>${customers.map((c) => `<option value="${c.id}"${String(c.id) === customer ? " selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}</select></div>`}
      <span class="spacer"></span><span class="muted" role="status">${data.items.length} ${data.items.length === 1 ? "Vorfall" : "Vorfälle"}</span>
    </div>
    <section class="card">
      ${data.items.length ? `<div class="table-scroll"><table class="data-table is-cards">
        <caption class="sr-only">Vorfälle</caption>
        <thead><tr><th scope="col">Gerät</th><th scope="col">Kunde</th><th scope="col">Art</th><th scope="col">Stand</th><th scope="col">Isolierung</th><th scope="col">Geöffnet</th><th scope="col">Ticket</th></tr></thead>
        <tbody>${data.items.map((i) => `<tr>
          <td data-label="Gerät"><a class="row-link" href="#/rmm/vorfaelle/${i.id}">${escapeHtml(i.device_name || `Vorfall #${i.id}`)}</a></td>
          <td data-label="Kunde">${escapeHtml(i.customer_name)}</td>
          <td data-label="Art">${escapeHtml(i.kindLabel)}</td>
          <td data-label="Stand">${i.status === "open" ? rmmStatusBadge("danger", "offen") : rmmStatusBadge("ok", `abgeschlossen ${wlDateTime(i.closed_at)}`)}</td>
          <td data-label="Isolierung">${incBadge(INC_ISOLATION_BADGE, i.isolation)}</td>
          <td data-label="Geöffnet">${escapeHtml(wlDateTime(i.opened_at))} <span class="muted">(${escapeHtml(i.opened_by)})</span></td>
          <td data-label="Ticket">${i.ticket_url ? `<a href="${escapeHtml(i.ticket_url)}" target="_blank" rel="noopener">${escapeHtml(i.ticket_label)}</a>` : '<span class="muted">–</span>'}</td>
        </tr>`).join("")}</tbody></table></div>` : `<div class="empty-state"><h2>Kein Vorfall${status === "open" ? " offen" : ""}</h2><p>Hoffentlich bleibt das so. Gemeldet wird ein Vorfall in der Geräteakte.</p></div>`}
    </section>`;
  const go = () => {
    const p = new URLSearchParams();
    const s = document.getElementById("inc-f-status").value;
    if (s) p.set("status", s);
    if (opts.embedded) {
      p.set("ansicht", "vorfaelle");
      location.hash = `${opts.baseHash}${p.toString() ? `?${p}` : ""}`;
      return;
    }
    const c = document.getElementById("inc-f-cust").value;
    if (c) p.set("kunde", c);
    // Welle 2: die Liste ist das Segment „Vorfälle" von RMM › Alarme (renderRmmAlarmsPage).
    p.set("ansicht", "vorfaelle");
    location.hash = `#/rmm/alarme?${p}`;
  };
  document.getElementById("inc-f-status").addEventListener("change", go);
  document.getElementById("inc-f-cust")?.addEventListener("change", go);
}

// --- Vorfall (#/rmm/vorfaelle/<id>) ------------------------------------------------------------

let incRefreshTimer = null;

async function renderRmmIncident(id) {
  clearTimeout(incRefreshTimer);
  view.innerHTML = loadingHtml("Lädt Vorfall …");
  let data;
  try { data = await api(`/api/rmm/incidents/${encodeURIComponent(id)}`); }
  catch (err) { view.innerHTML = `<div class="empty-state"><h2>Vorfall nicht gefunden</h2><p>${escapeHtml(err.message)}</p><a class="btn btn-primary" href="#/rmm/alarme?ansicht=vorfaelle">Zur Liste</a></div>`; return; }
  const inc = data.incident;
  const open = inc.status === "open";
  const may = data.may && open;
  setHeaderPath(["RMM", "#/rmm"], ["Vorfälle", "#/rmm/alarme?ansicht=vorfaelle"], inc.device_name || `#${inc.id}`);
  // Aufheben geht, solange etwas isoliert sein kann; nach einem Fehlschlag wird Isolieren wieder angeboten.
  const isolated = ["isolated", "requested", "release-requested"].includes(inc.isolation);
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/alarme?ansicht=vorfaelle">Vorfälle</a></div>
        <h1>Vorfall #${inc.id}: ${escapeHtml(inc.device_name)}</h1>
        <p>${escapeHtml(inc.kindLabel)} bei ${escapeHtml(inc.customer_name)}, geöffnet ${escapeHtml(wlDateTime(inc.opened_at))} von ${escapeHtml(inc.opened_by)}. ${open ? rmmStatusBadge("danger", "offen") : rmmStatusBadge("ok", `abgeschlossen ${wlDateTime(inc.closed_at)}`)}</p></div>
      <div class="cluster">
        ${may && isolated && inc.isolation !== "release-requested" ? `<button type="button" class="btn btn-secondary" data-inc="release">Isolierung aufheben …</button>` : ""}
        ${may && inc.isolation === "isolated" ? `<button type="button" class="btn btn-ghost" data-inc="verify">Stand vor Ort prüfen</button>` : ""}
        ${may && !isolated ? `<button type="button" class="btn btn-danger" data-inc="isolate">Isolieren …</button>` : ""}
        <button type="button" class="btn btn-ghost" data-inc="refresh">Aktualisieren</button>
      </div>
    </div>
    ${isolated && may ? INC_ROLLBACK_HTML : ""}
    ${inc.isolation === "isolated" && open ? `<p class="mt-2 mb-0 mx-0 hint"><span aria-hidden="true">!</span> „isoliert“ ist der zuletzt gemeldete Stand. Hat der Totmannschalter die Isolierung inzwischen selbst aufgehoben, erfährt doku das erst mit „Stand vor Ort prüfen“ (liest den Zustand am Gerät, ändert nichts).</p>` : ""}
    <div class="device-file-grid">
      <section class="card" data-fold="vorfall-ueberblick">
        <h2>Überblick</h2>
        <dl class="def-list">
          <dt>Gerät</dt><dd>${inc.general_device_id ? `<a href="#/kunden/${inc.customer_id}/geraet/g${inc.general_device_id}">${escapeHtml(inc.device_name)}</a>` : escapeHtml(inc.device_name)}</dd>
          <dt>Kunde</dt><dd><a href="#/kunden/${inc.customer_id}">${escapeHtml(inc.customer_name)}</a></dd>
          ${inc.summary ? `<dt>Beobachtung</dt><dd>${escapeHtml(inc.summary)}</dd>` : ""}
          <dt>Isolierung</dt><dd>${incIsolationText(inc)}</dd>
          <dt>Automatik</dt><dd>${inc.automation_paused ? rmmStatusBadge("warn", "angehalten") : rmmStatusBadge("ok", "läuft")}</dd>
          <dt>Ticket</dt><dd>${inc.ticket_url ? `<a href="${escapeHtml(inc.ticket_url)}" target="_blank" rel="noopener">${escapeHtml(inc.ticket_label)}</a>` : '<span class="muted">keins</span>'}</dd>
          <dt>Notfallhandbuch</dt><dd>${inc.handbook ? `<a href="${escapeHtml(inc.handbook)}" target="_blank" rel="noopener">beim Kunden öffnen</a>` : '<span class="muted">nicht verknüpft</span>'}</dd>
          ${!open ? `<dt>Abschluss</dt><dd>${escapeHtml(inc.close_note)} <span class="muted">(${escapeHtml(inc.closed_by)})</span></dd>` : ""}
        </dl>
      </section>
      ${may ? `<section class="card" data-fold="vorfall-aktionen">
        <h2>Aktionen</h2>
        <div class="stack">
          <div class="cluster">
            <button type="button" class="btn btn-secondary btn-sm" data-inc="evidence">Beweise erneut sichern</button>
            <button type="button" class="btn btn-secondary btn-sm" data-inc="note">Notiz …</button>
          </div>
          <label class="switch-line"><input type="checkbox" role="switch" id="inc-auto"${inc.automation_paused ? " checked" : ""}> Automatik für das Gerät angehalten</label>
          <p class="m-0 text-sm muted">Angehalten heißt: Jobs, Patch-Installationen, Prüfskripte, automatische Behebung und Neustart-Fristen reihen für dieses Gerät nichts ein. Werkzeuge von Hand gehen weiter.</p>
          <div class="cluster"><button type="button" class="btn btn-primary btn-sm" data-inc="close">Vorfall abschließen …</button></div>
        </div>
      </section>` : ""}
    </div>
    <section class="mt-4 card" data-fold="vorfall-meldepflichten">
      <h2>Meldepflichten und Fristen</h2>
      <div id="inc-duties-body"><p class="m-0 muted" role="status">Lädt Fristen aus dem Notfallhandbuch …</p></div>
    </section>
    <section class="mt-4 card" data-fold="vorfall-zeitleiste">
      <h2>Zeitleiste</h2>
      <p class="mt-0 mb-3 mx-0 muted">Schritte des Vorfalls, dazu Alarme, Befehle und Updates des Geräts ab 24 Stunden vor dem Öffnen. Neueste zuerst.</p>
      ${data.timeline.length ? `<ol class="plain-list">${data.timeline.map((t) => `<li>
        <div class="items-baseline cluster">
          <span class="num muted">${escapeHtml(wlDateTime(t.at))}</span>
          <span class="badge">${escapeHtml(INC_SOURCE_LABEL[t.source] || t.source)}</span>
          ${t.severity ? severityBadgeHtml(t.severity) : ""}
          <strong>${escapeHtml(t.title)}</strong>
          ${t.status ? incBadge(INC_STATUS_BADGE, t.status) : ""}
          ${t.hasData && data.mayEvidence ? `<button type="button" class="btn btn-ghost btn-sm" data-evidence="${escapeHtml(t.id.slice(1))}">Beweis ansehen</button>` : ""}
        </div>
        ${t.detail ? `<div class="text-sm pre-line">${escapeHtml(t.detail)}</div>` : ""}
        ${t.actor ? `<div class="text-xs muted">${escapeHtml(t.actor)}</div>` : ""}
      </li>`).join("")}</ol>` : `<p class="m-0 muted">Noch nichts.</p>`}
    </section>`;
  if (window.stackFold) window.stackFold.wire(view, { storageKey: "doku.folds" });
  const reload = () => { if (location.hash.startsWith(`#/rmm/vorfaelle/${id}`)) renderRmmIncident(id); };
  const post = async (path, body) => {
    try { await api(`/api/rmm/incidents/${inc.id}/${path}`, { method: "POST", body: JSON.stringify(body || {}) }); reload(); return true; }
    catch (err) { stackDialog.error(err.message); return false; }
  };
  // Feinschliff A (E11): Abschluss fragt offene Meldefristen ab. Entfällt die Pflicht, zuerst im
  // Abschnitt „Meldepflichten“ einschätzen; sonst bestätigen, dass die Fristen weiterlaufen.
  const closeIncident = async (body) => {
    try {
      const out = await api(`/api/rmm/incidents/${inc.id}/close`, { method: "POST", body: JSON.stringify(body) });
      if (out && out.dutiesUnchecked) {
        await stackDialog.warn("Abgeschlossen. Die Meldefristen konnten nicht geprüft werden (Notfallhandbuch nicht erreichbar) — bitte dort nachsehen.");
      }
      reload();
    } catch (err) {
      if (err.status === 409 && err.data && err.data.code === "open-duties") {
        const list = (err.data.openDuties || []).map((d) => {
          const late = d.state === "ueberfaellig" || d.state === "unverzueglich";
          return `• ${d.label} — ${d.deadlineText}${late ? " (! überfällig)" : ""}${d.check ? " (Einschätzung offen)" : ""}`;
        }).join("\n");
        const ok = await stackDialog.confirm(
          `Für diesen Vorfall sind noch Meldefristen offen:\n\n${list}\n\nEntfällt die Meldepflicht (z. B. Fehlalarm, keine personenbezogenen Daten betroffen), bitte zuerst unter „Meldepflichten“ einschätzen. Sonst jetzt abschließen — die Fristen laufen weiter und bleiben in „Heute“.`,
          { title: "Offene Meldefristen", confirmLabel: "Abschließen, Fristen laufen weiter" });
        if (ok) await closeIncident({ ...body, dutiesConfirmed: true });
        return;
      }
      stackDialog.error(err.message);
    }
  };
  view.querySelectorAll("[data-inc]").forEach((b) => b.addEventListener("click", async () => {
    const act = b.dataset.inc;
    if (act === "refresh") return reload();
    if (act === "verify") return post("verify", {});
    if (act === "isolate") {
      if (await stackDialog.confirm(`${inc.device_name} jetzt vom Netz trennen? Erreichbar bleiben nur der RMM-Server und die Fernsteuerung.`, { title: "Isolieren", confirmLabel: "Isolieren" })) await post("isolate", {});
    } else if (act === "release") {
      if (await stackDialog.confirm(`Isolierung von ${inc.device_name} aufheben? Das Gerät ist danach wieder normal im Netz.`, { title: "Isolierung aufheben", confirmLabel: "Aufheben" })) await post("release", {});
    } else if (act === "evidence") {
      if (await stackDialog.confirm("Prozessliste, Ereignisse und Beweis-Snapshot erneut anfordern?", { title: "Beweise sichern", confirmLabel: "Anfordern" })) await post("evidence", {});
    } else if (act === "note") {
      const text = await stackDialog.prompt("Notiz für die Zeitleiste", { value: "" });
      if (text && text.trim()) await post("note", { text: text.trim() });
    } else if (act === "close") {
      const answer = await rmmDialog(`
        <h2>Vorfall #${inc.id} abschließen</h2>
        <form id="inc-close" class="stack">
          <div class="field"><label for="inc-close-note">Ergebnis</label><textarea id="inc-close-note" rows="3" maxlength="4000" required placeholder="z. B. Fehlalarm; oder: Gerät neu aufgesetzt, Daten aus Sicherung vom …"></textarea></div>
          ${isolated ? `<label class="check"><input type="checkbox" id="inc-keep"> Gerät bleibt isoliert (z. B. wird neu aufgesetzt)</label>` : ""}
          <p class="m-0 muted">Die Automatik für das Gerät läuft danach wieder; der Vorfall-Alarm wird geschlossen.</p>
          <div class="cluster"><button type="submit" class="btn btn-primary">Abschließen</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
        </form>`, "inc-close", (form) => ({ note: form.querySelector("#inc-close-note").value.trim(), keepIsolated: !!form.querySelector("#inc-keep")?.checked }));
      if (answer) await closeIncident(answer);
    }
  }));
  document.getElementById("inc-auto")?.addEventListener("change", async (e) => {
    if (!(await post("automation", { paused: e.target.checked }))) e.target.checked = !e.target.checked;
  });
  view.querySelectorAll("[data-evidence]").forEach((b) => b.addEventListener("click", () => openIncidentEvidence(inc.id, b.dataset.evidence)));
  mountIncidentDuties(document.getElementById("inc-duties-body"), inc.id);
  // Solange Befehle unterwegs sind, alle 15 Sekunden nachsehen.
  if (open && data.timeline.some((t) => t.source === "incident" && ["queued", "delivered", "running"].includes(t.status))) {
    incRefreshTimer = setTimeout(reload, 15000);
  }
}

// --- Meldepflichten und Fristen (emergency-tiefe E4) ------------------------------------------------
// Fristen-Uhr und Meldeprotokoll kommen aus dem Notfallhandbuch (emergency): Einstufung des Kunden
// (NIS2, Aufsicht, Versicherung) und Meldepflicht-Matrix liegen dort. Start der Fristen ist die
// Kenntnisnahme (Vorgabe: Öffnen des Vorfalls), änderbar. Status immer mit Zeichen und Wort.
const DUTY_STATE = {
  ueberfaellig: ["danger", "überfällig"],
  unverzueglich: ["danger", "unverzüglich"],
  offen: ["warn", "offen"],
  pruefen: ["info", "prüfen"],
  gemeldet: ["ok", "gemeldet"],
  nicht_erforderlich: ["info", "nicht erforderlich"],
  entfaellt: ["info", "entfällt"],
  optional: ["info", "optional"],
};

function dutyStateHtml(r) {
  const [kind, word] = DUTY_STATE[r.state] || ["info", r.state];
  let extra = "";
  if (r.state === "offen" || r.state === "ueberfaellig") extra = `${r.remainingText.replace(/^überfällig /, "")} (Frist ${wlDateTime(r.dueAt)})`;
  else if (r.state === "gemeldet" && r.last) extra = `${wlDateTime(r.last.reportedAt)}${r.last.reference ? `, Az. ${r.last.reference}` : ""}`;
  return `${rmmStatusBadge(kind, word)}${extra ? ` <span class="text-sm">${escapeHtml(extra)}</span>` : ""}${r.check ? `<div class="text-xs muted"><span aria-hidden="true">?</span> ${escapeHtml(r.checkReason)}</div>` : ""}`;
}

async function mountIncidentDuties(container, incidentId) {
  if (!container) return;
  let data;
  try {
    data = await api(`/api/rmm/incidents/${incidentId}/duties`);
  } catch (err) {
    if (!container.isConnected) return;
    container.innerHTML = rmmErrorHtml(err.message || "Das Notfallhandbuch ist gerade nicht erreichbar — Fristen bitte dort prüfen.", true);
    container.querySelector("[data-tool-retry]")?.addEventListener("click", () => mountIncidentDuties(container, incidentId));
    return;
  }
  if (!container.isConnected) return;
  renderIncidentDuties(container, incidentId, data);
}

function renderIncidentDuties(container, incidentId, data) {
  if (!data.available) {
    container.innerHTML = `<p class="m-0 muted"><span aria-hidden="true">–</span> Keine Fristen-Uhr: ${escapeHtml(data.reason || "Notfallhandbuch nicht verfügbar.")}</p>`;
    return;
  }
  const inc = data.incident;
  const p = data.profile || {};
  const may = !!data.may;
  const labels = data.labels || { personalData: {}, significant: {} };
  const options = (map, sel) => Object.entries(map).map(([k, v]) => `<option value="${escapeHtml(k)}" ${k === sel ? "selected" : ""}>${escapeHtml(v)}</option>`).join("");
  const rows = data.clock.rows;
  container.innerHTML = `
    <p class="mt-0 mb-3 mx-0 text-sm muted"><span aria-hidden="true">i</span> ${escapeHtml(data.disclaimer || "")}</p>
    <dl class="def-list">
      <dt>Kenntnisnahme</dt>
      <dd>${escapeHtml(wlDateTime(inc.awareAt))}${inc.awareSetBy ? ` <span class="muted">(${escapeHtml(inc.awareSetBy)})</span>` : ""}
        ${may ? ` <button type="button" class="btn btn-ghost btn-sm" data-duty="aware">Ändern …</button>` : ""}</dd>
      <dt>Einstufung</dt>
      <dd>NIS2: ${escapeHtml(p.nis2Label || "noch nicht eingestuft")}${p.kritis ? " · KRITIS" : ""}
        ${p.dpaName ? `<br>Datenschutz-Aufsicht: ${p.dpaUrl ? `<a href="${escapeHtml(p.dpaUrl)}" target="_blank" rel="noopener">${escapeHtml(p.dpaName)}</a>` : escapeHtml(p.dpaName)}` : ""}
        ${p.insurer ? `<br>Cyberversicherung: ${escapeHtml(p.insurer)}${p.insurancePolicy ? `, Police ${escapeHtml(p.insurancePolicy)}` : ""}${p.insuranceHotline ? `, Hotline <a href="tel:${escapeHtml(p.insuranceHotline.replace(/[^\d+]/g, ""))}">${escapeHtml(p.insuranceHotline)}</a>` : ""}` : ""}
        ${data.handbookUrl ? `<br><a href="${escapeHtml(data.handbookUrl)}" target="_blank" rel="noopener">Einstufung und Meldepflichten im Notfallhandbuch</a>` : ""}</dd>
    </dl>
    <div class="mt-3 mb-3 mx-0 items-end cluster">
      <div class="m-0 field"><label for="duty-pd">Personenbezogene Daten betroffen?</label>
        <select id="duty-pd" ${may ? "" : "disabled"}>${options(labels.personalData, inc.personalData)}</select></div>
      <div class="m-0 field"><label for="duty-sig">Erheblicher Sicherheitsvorfall (NIS2)?</label>
        <select id="duty-sig" ${may ? "" : "disabled"}>${options(labels.significant, inc.significant)}</select></div>
    </div>
    ${rows.length ? `<div class="table-wrap"><table class="data-table">
      <caption class="sr-only">Meldepflichten mit Fristen</caption>
      <thead><tr><th scope="col">Meldung</th><th scope="col">An</th><th scope="col">Frist</th><th scope="col">Stand</th><th scope="col"><span class="sr-only">Aktion</span></th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td data-label="Meldung"><strong>${escapeHtml(r.label)}</strong><div class="text-xs muted">${escapeHtml(r.legalBasis)}</div></td>
        <td data-label="An">${escapeHtml(r.recipient)}${r.channel ? `<div class="text-xs muted">${escapeHtml(r.channel)}</div>` : ""}</td>
        <td data-label="Frist">${escapeHtml(r.deadlineText)}</td>
        <td data-label="Stand">${dutyStateHtml(r)}</td>
        <td>${may && r.state !== "gemeldet" && r.state !== "entfaellt" ? `<button type="button" class="btn btn-secondary btn-sm" data-duty-log="${escapeHtml(r.key)}">Protokollieren …</button>` : ""}</td>
      </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 muted">Für diesen Kunden sind keine Meldepflichten hinterlegt.</p>`}
    <h3 class="log-heading">Meldeprotokoll</h3>
    ${data.log.length ? `<div class="table-wrap"><table class="data-table">
      <caption class="sr-only">Meldeprotokoll</caption>
      <thead><tr><th scope="col">Gemeldet am</th><th scope="col">Meldung</th><th scope="col">An / Begründung</th><th scope="col">Referenz</th><th scope="col">Wer</th></tr></thead>
      <tbody>${data.log.map((l) => `<tr>
        <td data-label="Gemeldet am">${escapeHtml(wlDateTime(l.reportedAt))}</td>
        <td data-label="Meldung">${escapeHtml(l.dutyLabel)} ${rmmStatusBadge(l.outcome === "gemeldet" ? "ok" : "info", l.outcomeLabel)}</td>
        <td data-label="An / Begründung">${escapeHtml(l.outcome === "gemeldet" ? [l.recipient, l.channel].filter(Boolean).join(" · ") : l.note)}</td>
        <td data-label="Referenz">${escapeHtml(l.reference || "—")}</td>
        <td data-label="Wer">${escapeHtml(l.reportedBy || l.createdBy)}${l.createdBy && l.createdBy !== l.reportedBy ? ` <span class="muted">(erfasst: ${escapeHtml(l.createdBy)})</span>` : ""}</td>
      </tr>`).join("")}</tbody></table></div>` : `<p class="m-0 muted">Noch keine Meldung protokolliert.</p>`}`;

  const save = async (body) => {
    try {
      const next = await api(`/api/rmm/incidents/${incidentId}/duties`, { method: "PUT", body: JSON.stringify(body) });
      renderIncidentDuties(container, incidentId, next);
      return true;
    } catch (err) {
      stackDialog.error(err.message);
      return false;
    }
  };
  const pd = container.querySelector("#duty-pd");
  const sig = container.querySelector("#duty-sig");
  pd?.addEventListener("change", async () => { if (!(await save({ personalData: pd.value }))) pd.value = inc.personalData; });
  sig?.addEventListener("change", async () => { if (!(await save({ significant: sig.value }))) sig.value = inc.significant; });
  container.querySelector('[data-duty="aware"]')?.addEventListener("click", async () => {
    const answer = await rmmDialog(`
      <h2>Kenntnisnahme ändern</h2>
      <form id="duty-aware" class="stack">
        <div class="field"><label for="duty-aware-at">Wann wurde der Vorfall bekannt?</label>
          <input type="datetime-local" id="duty-aware-at" required value="${escapeHtml(wlLocalInput(new Date(inc.awareAt)))}"></div>
        <p class="m-0 muted">Alle Meldefristen (24 h, 72 h, Versicherung) rechnen ab diesem Zeitpunkt. Im Zweifel den früheren Zeitpunkt nehmen.</p>
        <div class="cluster"><button type="submit" class="btn btn-primary">Speichern</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "duty-aware", (form) => {
      const v = form.querySelector("#duty-aware-at").value;
      return v ? { awareAt: new Date(v).toISOString() } : undefined;
    });
    if (answer) await save(answer);
  });
  container.querySelectorAll("[data-duty-log]").forEach((b) => b.addEventListener("click", async () => {
    const r = rows.find((x) => x.key === b.dataset.dutyLog);
    const answer = await rmmDialog(`
      <h2>${escapeHtml(r.label)}</h2>
      <form id="duty-log" class="stack">
        <div class="field"><label for="duty-log-outcome">Ergebnis</label>
          <select id="duty-log-outcome"><option value="gemeldet">gemeldet</option><option value="nicht_erforderlich">nicht erforderlich (mit Begründung)</option></select></div>
        <div class="field"><label for="duty-log-recipient">Gemeldet an</label><input id="duty-log-recipient" maxlength="300" value="${escapeHtml(r.recipient)}"></div>
        <div class="field"><label for="duty-log-channel">Meldeweg</label><input id="duty-log-channel" maxlength="200" value="${escapeHtml(r.channel)}"></div>
        <div class="field"><label for="duty-log-ref">Aktenzeichen / Referenz</label><input id="duty-log-ref" maxlength="200" placeholder="z. B. Vorgangsnummer der Behörde"></div>
        <div class="field"><label for="duty-log-at">Gemeldet am</label><input type="datetime-local" id="duty-log-at" required value="${escapeHtml(wlLocalInput(new Date()))}"></div>
        <div class="field"><label for="duty-log-by">Gemeldet von</label><input id="duty-log-by" maxlength="120" placeholder="leer = ich; z. B. Geschäftsführung des Kunden"></div>
        <div class="field"><label for="duty-log-note">Bemerkung / Begründung</label><textarea id="duty-log-note" rows="2" maxlength="2000"></textarea></div>
        <p class="field-error" id="duty-log-error" role="alert"></p>
        <div class="cluster"><button type="submit" class="btn btn-primary">Protokollieren</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
      </form>`, "duty-log", async (form) => {
      const body = {
        dutyKey: r.key,
        outcome: form.querySelector("#duty-log-outcome").value,
        recipient: form.querySelector("#duty-log-recipient").value,
        channel: form.querySelector("#duty-log-channel").value,
        reference: form.querySelector("#duty-log-ref").value,
        reportedAt: form.querySelector("#duty-log-at").value ? new Date(form.querySelector("#duty-log-at").value).toISOString() : "",
        reportedBy: form.querySelector("#duty-log-by").value,
        note: form.querySelector("#duty-log-note").value,
      };
      try {
        return await api(`/api/rmm/incidents/${incidentId}/duties/notifications`, { method: "POST", body: JSON.stringify(body) });
      } catch (err) {
        form.querySelector("#duty-log-error").textContent = err.message;
        return undefined; // Dialog bleibt offen
      }
    });
    if (answer) renderIncidentDuties(container, incidentId, answer);
  }));
}

async function openIncidentEvidence(incidentId, eventId) {
  let e;
  try { e = await api(`/api/rmm/incidents/${incidentId}/evidence/${encodeURIComponent(eventId)}`); }
  catch (err) { stackDialog.error(err.message); return; }
  const d = e.data || {};
  const result = d.result === null || d.result === undefined ? "" : JSON.stringify(d.result, null, 2);
  openDialog(`
    <h2>${escapeHtml(e.title)}</h2>
    <div class="stack">
      <p class="m-0 muted">${escapeHtml(wlDateTime(e.finished_at || e.at))} · ${incBadge(INC_STATUS_BADGE, e.status)}${d.exitCode !== null && d.exitCode !== undefined ? ` · Exit ${escapeHtml(String(d.exitCode))}` : ""}</p>
      ${d.output ? `<pre class="mono pre-scroll">${escapeHtml(d.output)}</pre>` : ""}
      ${result ? `<details class="fold"${d.output ? "" : " open"}><summary>Daten (${Math.round(result.length / 1024)} KB)</summary><pre class="mono pre-scroll">${escapeHtml(result.slice(0, 400000))}</pre></details>` : ""}
      <div class="cluster"><button type="button" class="btn btn-ghost" id="inc-ev-close">Schließen</button></div>
    </div>`);
  document.getElementById("inc-ev-close").addEventListener("click", closeDialog);
}
