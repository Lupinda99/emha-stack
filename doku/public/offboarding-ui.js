// Offboarding (Paket rmm-p1-offboarding, Tiefe-Audit A8 Szenarien 7 und 8) — offboarding-routes.js.
//   #/ausscheiden[?user=<Anmeldename>]  Techniker scheidet aus (nur Admins). Einstieg: settings › Benutzer (Personen) —
//   die Oberfläche bleibt hier, weil jede Aktion die doku-API (Fernsteuerung, Jobs, Regeln, Kennwörter) braucht.
//   #/kunden/<id>/abbau                             Kunde kündigt: Checkliste + Massenaktion (nur Admins)
// Außerdem „Rotieren empfohlen" an Kennwortfeldern (decorateRotationFlags, aus app.js aufgerufen).
//
// Geladen nach app.js (api, escapeHtml, view, setHeaderPath, loadingHtml, meState, wireExportAllButton,
// confirmDeleteCustomer) und rmm-tools-ui.js (rmmStatusBadge).
"use strict";

function obDate(iso) {
  return iso ? new Date(iso).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "—";
}
function obBadge(kind, text) {
  return typeof rmmStatusBadge === "function" ? rmmStatusBadge(kind, text) : `<span class="badge">${escapeHtml(text)}</span>`;
}
function obEmpty(text) {
  return `<p class="m-0 muted">${escapeHtml(text)}</p>`;
}
// Tabelle mit Ankreuzfeldern (zentral gestaltet) — `rows`: [{id, cells:[html…]}].
function obTable(key, caption, heads, rows, { selectable = true } = {}) {
  if (!rows.length) return "";
  return `<div class="table-scroll"><table class="data-table is-cards" data-ob-table="${key}">
    <caption class="sr-only">${escapeHtml(caption)}</caption>
    <thead><tr>${selectable ? `<th scope="col"><label class="check"><input type="checkbox" data-ob-all="${key}"><span class="sr-only">Alle auswählen</span></label></th>` : ""}${heads.map((h) => `<th scope="col">${escapeHtml(h)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${selectable ? `<td data-label="Auswahl"><label class="check"><input type="checkbox" data-ob-pick="${key}" value="${escapeHtml(String(r.id))}"><span class="sr-only">Auswählen</span></label></td>` : ""}${r.cells.map((c, i) => `<td data-label="${escapeHtml(heads[i])}">${c}</td>`).join("")}</tr>`).join("")}</tbody>
  </table></div>`;
}
function obPicked(key) {
  return [...view.querySelectorAll(`[data-ob-pick="${key}"]:checked`)].map((i) => i.value);
}

// Pfadeintrag zurück zu den Benutzern in den Einstellungen (Host aus links.js, nie im Code); ohne Adresse nur das Wort.
function obUsersCrumb() {
  const url = window.stack && window.stack.url ? `${window.stack.url("settings")}/#/benutzer` : "";
  return url ? ["Benutzer", url] : "Benutzer";
}

// --- Techniker scheidet aus ------------------------------------------------------------------------

async function renderOffboarding(query) {
  setHeaderPath("Ausscheiden");
  if (!meState.isAdmin) {
    view.innerHTML = `${pageHeadHtml({ crumbs: [["Dokumentation", "#/"], "Ausscheiden"], title: "Ausscheiden" })}<div class="empty-state"><h2>Nur für Admins</h2><p>Das Offboarding greift in fremde Zuständigkeiten ein.</p></div>`;
    return;
  }
  const user = (query && query.get("user")) || "";
  const email = (query && query.get("email")) || "";
  if (!user && !email) return renderOffboardingPick();
  view.innerHTML = loadingHtml("Sammelt, was an dieser Person hängt …");
  const d = await api(`/api/offboarding/person?user=${encodeURIComponent(user)}&email=${encodeURIComponent(email)}`);
  const p = d.person;
  const who = p.name || p.username || p.email;
  const account = p.active === false ? obBadge("ok", "in Authentik deaktiviert")
    : p.active === true ? obBadge("warn", "in Authentik noch aktiv")
    : obBadge("info", "Authentik-Stand unbekannt");
  const settingsUrl = window.stack && window.stack.url ? `${window.stack.url("settings")}/#/benutzer` : "";
  const liveMesh = d.remote.meshUsers.filter((u) => !u.deletedAt);
  const remoteOpen = d.remote.grants.length || d.remote.openSessions || liveMesh.length;
  const s = d.secrets;
  const ext = (label, x) => !x.available
    ? obEmpty(`${label}: nicht erreichbar — bitte dort direkt nachsehen.`)
    : x.count
      ? `<p class="mt-0 mb-2 mx-0">${obBadge("warn", `${x.count} offen`)} ${x.listUrl ? `<a href="${escapeHtml(x.listUrl)}" target="_blank" rel="noopener">In ${escapeHtml(label)} gefiltert öffnen und per Sammelaktion umhängen</a>` : ""}</p>
         <ul class="stack m-0 list-indent">${x.items.slice(0, 10).map((i) => `<li><a href="${escapeHtml(i.url)}" target="_blank" rel="noopener">${escapeHtml(i.label || "")} ${escapeHtml(i.title)}</a>${i.customer ? ` <span class="muted">· ${escapeHtml(i.customer)}</span>` : ""} <span class="muted">· ${escapeHtml(i.statusWord || "")}</span></li>`).join("")}</ul>`
      : `<p class="m-0">${obBadge("ok", "nichts offen")}</p>`;

  view.innerHTML = `
    ${pageHeadHtml({ crumbs: [obUsersCrumb(), ["Ausscheiden", "#/ausscheiden"], `${who} scheidet aus`], title: `${who} scheidet aus`, introHtml: `Alles, was in der ${window.stack.appName("doku")} an dieser Person hängt — entziehen, übergeben, Kennwörter wechseln. Jede Aktion steht im Änderungsverlauf.`, actions: `<a class="btn btn-secondary" href="#/verlauf">Änderungsverlauf</a>`, })}
    <section class="card" data-fold="ob-account">
      <h2>1. Anmeldung sperren</h2>
      <p>${account} <span class="muted">${escapeHtml([p.username, p.email].filter(Boolean).join(" · "))}</span></p>
      ${p.active === false ? obEmpty("Die Anmeldung ist gesperrt; doku, Fernsteuerung und alle Apps sind zu.")
        : `<p class="m-0">Deaktiviert wird in den Einstellungen unter Benutzer &amp; Rechte (sperrt sofort alle Apps und beendet die Sitzungen).${settingsUrl ? ` <a href="${escapeHtml(settingsUrl)}" target="_blank" rel="noopener">Benutzer &amp; Rechte öffnen</a>` : ""}</p>`}
    </section>
    <section class="mt-4 card" data-fold="ob-remote">
      <h2>2. Fernsteuerung entziehen</h2>
      <p>${remoteOpen ? obBadge("warn", `${d.remote.grants.length} gültige Rechte, ${d.remote.openSessions} offene Sitzungen`) : obBadge("ok", "keine offenen Rechte")}
        ${liveMesh.length ? `<span class="muted">MeshCentral-Konto ${escapeHtml(liveMesh.map((u) => u.meshUser).join(", "))}</span>` : ""}</p>
      ${obTable("grants", "Gültige Fernsteuerungs-Rechte", ["Gerät", "Kunde", "Modus", "seit", "bis"], d.remote.grants.map((g) => ({
        id: g.id, cells: [escapeHtml(g.hostname || "—"), escapeHtml(g.customer || "—"), escapeHtml(g.mode), escapeHtml(obDate(g.granted_at)), g.revoke_pending ? obBadge("warn", "Entzug noch nicht bestätigt") : escapeHtml(obDate(g.expires_at))],
      })), { selectable: false })}
      ${remoteOpen ? `<div class="mt-3 cluster"><button type="button" class="btn btn-danger" id="ob-revoke">Alles entziehen und Konto löschen</button></div>` : ""}
    </section>
    <section class="mt-4 card" data-fold="ob-jobs">
      <h2>3. Jobs mit Zeitplan</h2>
      ${d.jobs.length ? `<p class="muted">Laufen sonst weiter unter seinem Namen.</p>` : obEmpty("Keine Jobs mit Zeitplan.")}
      ${obTable("jobs", "Jobs mit Zeitplan", ["Job", "Kunde", "Zustand", "nächster Lauf"], d.jobs.map((j) => ({
        id: j.id, cells: [`<a href="#/rmm/jobs/${j.id}">${escapeHtml(j.name)}</a>`, escapeHtml(j.customer), j.enabled ? obBadge("warn", "aktiv") : obBadge("info", "pausiert"), escapeHtml(obDate(j.next_run_at))],
      })))}
      ${d.jobs.length ? `<div class="mt-3 cluster"><button type="button" class="btn btn-secondary" data-ob-act="jobs:transfer">Ausgewählte übergeben …</button><button type="button" class="btn btn-secondary" data-ob-act="jobs:pause">Ausgewählte pausieren</button></div>` : ""}
    </section>
    <section class="mt-4 card" data-fold="ob-rules">
      <h2>4. Alarmregeln und Bereitschaft</h2>
      ${d.rules.length ? `<p class="muted">Regeln, die er angelegt hat oder die an seine Adresse gehen. Ein ntfy-Thema oder Webhook von ihm kann auf ein privates Gerät zeigen.</p>` : obEmpty("Keine Alarmregeln von ihm oder an ihn.")}
      ${obTable("rules", "Alarmregeln", ["Regel", "Kunde", "Kanal", "Empfänger", "Zustand"], d.rules.map((r) => ({
        id: r.id, cells: [escapeHtml(r.name), escapeHtml(r.customer), escapeHtml(r.channel), `${escapeHtml(r.recipients || "—")}${r.matchesRecipient ? `<br>${obBadge("warn", "seine Adresse")}` : ""}${r.reviewRecipient ? `<br>${obBadge("warn", "Empfänger prüfen")}` : ""}`, r.enabled ? obBadge("warn", "aktiv") : obBadge("info", "aus")],
      })))}
      ${d.rules.length ? `<div class="mt-3 cluster"><button type="button" class="btn btn-secondary" data-ob-act="rules:replace">Seine Adresse ersetzen …</button><button type="button" class="btn btn-secondary" data-ob-act="rules:disable">Ausgewählte abschalten</button></div>` : ""}
    </section>
    <section class="mt-4 card" data-fold="ob-resp">
      <h2>5. Regeln in seiner Verantwortung</h2>
      ${d.responsible.length ? `<p class="muted">Für diese Alarm- und Automatik-Regeln ist er verantwortlich. Fällt sein Konto weg, läuft die Regel nicht mehr (verwaist). Übergib sie an ein Konto oder lösche sie — erst dann lässt sich das Ausscheiden abschließen. Ein Konto mit beschränktem Kundenkreis kann nur Regeln übernehmen, die ganz in seinem Kreis liegen. Eine eingeschaltete Automatik wird bei der Übergabe ausgeschaltet; der Übernehmende schaltet sie nach Prüfung selbst wieder ein.</p>` : obEmpty(d.responsible_check === "ok" ? "Keine Alarm- oder Automatik-Regeln in seiner Verantwortung." : "Nicht prüfbar: ohne Konto im Verzeichnis sind nur Regeln unter seinem gespeicherten Namen sichtbar.")}
      ${d.responsible_check !== "ok" ? `<p>${obBadge("warn", "nicht prüfbar")} <span class="muted">${d.responsible_check === "unavailable" ? "Einstellungen nicht erreichbar." : "Konto steht nicht (mehr) im Verzeichnis."} Abschließen ist erst möglich, wenn das Konto im Verzeichnis steht.</span></p>` : ""}
      ${obTable("resp", "Regeln in Verantwortung", ["Regel", "Art", "Gilt für", "Zustand"], d.responsible.map((r) => ({
        id: `${r.kind}:${r.id}`, cells: [escapeHtml(r.name), escapeHtml(r.kindLabel), escapeHtml(r.customer), r.enabled ? obBadge("warn", "aktiv") : obBadge("info", "aus")],
      })))}
      ${d.responsible.length ? `<div class="mt-3 cluster"><button type="button" class="btn btn-primary" data-ob-resp="transfer:all">Alle übergeben …</button><button type="button" class="btn btn-secondary" data-ob-resp="transfer:picked">Ausgewählte übergeben …</button><button type="button" class="btn btn-danger" data-ob-resp="delete:picked">Ausgewählte löschen</button></div>` : ""}
    </section>
    <section class="mt-4 card" data-fold="ob-alerts">
      <h2>6. Zuständigkeiten</h2>
      <h3>Alarme</h3>
      ${d.alerts.length ? obTable("alerts", "Zugewiesene Alarme", ["Alarm", "Kunde", "Gerät", "Zustand"], d.alerts.map((a) => ({
        id: a.id, cells: [escapeHtml(a.title), escapeHtml(a.customer), escapeHtml(a.device_name || "—"), escapeHtml(a.status === "open" ? "offen" : "bestätigt")],
      }))) + `<div class="mt-3 cluster"><button type="button" class="btn btn-secondary" data-ob-act="alerts">Ausgewählte umhängen …</button></div>` : obEmpty("Keine offenen Alarme zugewiesen.")}
      <h3>Tickets</h3>${ext("tickets", d.external.tickets)}
      <h3>Runbooks</h3>${ext("runbooks", d.external.runbooks)}
      <h3>Wartungsfenster und Ausnahmen</h3>
      ${d.maintenance.length || d.overrides.length ? `<ul class="m-0 list-indent">
        ${d.maintenance.map((m) => `<li>${m.series ? `Wartungsserie ${escapeHtml(m.customer)}${m.target ? ` · ${escapeHtml(m.target)}` : ""}: ${escapeHtml(m.series)}` : `Wartung ${escapeHtml(m.customer)}${m.target ? ` · ${escapeHtml(m.target)}` : ""} bis ${escapeHtml(obDate(m.ends_at))}`}${m.reason ? ` <span class="muted">(${escapeHtml(m.reason)})</span>` : ""}</li>`).join("")}
        ${d.overrides.map((o) => `<li>Ausnahme „${escapeHtml(o.check_name)}“ an ${escapeHtml(o.device)} <span class="muted">· ${escapeHtml(o.customer)} · ${o.mode === "exclude" ? "ausgenommen" : "eigene Schwelle"}</span></li>`).join("")}
      </ul><p class="muted">Laufen von selbst aus bzw. bleiben fachlich gültig — prüfen, nicht übergeben. <a href="#/rmm/wartung">Wartungsfenster</a> · <a href="#/rmm/checks">Checks</a></p>` : obEmpty("Keine laufenden Wartungsfenster oder Ausnahmen von ihm.")}
    </section>
    <section class="mt-4 card" data-fold="ob-secrets">
      <h2>7. Kennwörter, die er kannte</h2>
      <p class="muted">In den letzten ${s.days} Tagen aufgedeckt oder kopiert (Änderungsverlauf). Markierte zeigen in der Doku „Rotieren empfohlen“, bis ein neuer Wert gespeichert ist.</p>
      ${s.records.length ? obTable("secrets", "Aufgedeckte Kennwörter", ["Datensatz", "Kunde", "wie oft", "zuletzt", "Zustand"], s.records.map((r) => ({
        id: `${r.table}:${r.recordId}`, cells: [`${escapeHtml(r.label)} „${escapeHtml(r.name)}“`, escapeHtml(r.customer || "—"), String(r.count), escapeHtml(obDate(r.lastAt)), r.flagged ? obBadge("warn", "rotieren empfohlen") : obBadge("info", "nicht markiert")],
      }))) + `<div class="mt-3 cluster"><button type="button" class="btn btn-primary" data-ob-act="secrets">„Rotieren empfohlen“ markieren</button></div>` : obEmpty("Keine Kennwörter aus der Doku aufgedeckt.")}
      <h3>LAPS und BitLocker</h3>
      ${s.devices.length ? obTable("laps", "Aufgedeckte Geräte-Geheimnisse", ["Gerät", "Kunde", "Art", "zuletzt", "LAPS neu setzen"], s.devices.map((x) => ({
        id: x.agentId, cells: [escapeHtml(x.hostname), escapeHtml(x.customer || "—"), escapeHtml(x.kinds.map((k) => (k === "laps" ? "LAPS" : "BitLocker")).join(", ")), escapeHtml(obDate(x.lastAt)),
          x.lapsRotatable ? obBadge("ok", "möglich") : x.kinds.includes("laps") ? obBadge("warn", x.lapsReason || "nicht möglich") : obBadge("info", "BitLocker: Schlüssel am Gerät neu erzeugen")],
      }))) + `<div class="mt-3 cluster"><button type="button" class="btn btn-secondary" data-ob-act="laps">LAPS für Ausgewählte neu setzen</button></div>` : obEmpty("Keine LAPS- oder BitLocker-Werte aufgedeckt.")}
      ${s.unmatchedCount ? `<details class="mt-3 fold"><summary>${s.unmatchedCount} ältere Abrufe ohne Datensatzbezug</summary>
        <ul>${s.unmatched.map((u) => `<li>${escapeHtml(u.entity)} <span class="muted">· ${escapeHtml(u.customer || "—")} · ${u.count}× · ${escapeHtml(obDate(u.lastAt))}</span></li>`).join("")}</ul>
        <p class="muted">Vor dem Offboarding-Paket protokolliert: bitte von Hand prüfen und wechseln.</p></details>` : ""}
    </section>
    <section class="mt-4 card" data-fold="ob-done">
      <h2>8. Ausscheiden abschließen</h2>
      <p>${d.responsible_check !== "ok" ? obBadge("warn", "nicht prüfbar") : d.responsible.length ? obBadge("warn", `noch ${d.responsible.length} Regel(n) offen`) : obBadge("ok", "keine Regel mehr in seiner Verantwortung")}${d.completed ? ` ${obBadge("info", `zuletzt abgeschlossen ${obDate(d.completed.at)} · ${d.completed.by}`)}` : ""}</p>
      <p class="muted m-0">${d.responsible_check !== "ok" ? "Die Regeln lassen sich ohne Konto im Verzeichnis nicht sicher prüfen — Abschließen ist gesperrt." : d.responsible.length ? "Abschließen geht erst, wenn jede Regel aus Abschnitt 5 übergeben oder gelöscht ist." : "Der Abschluss steht im Änderungsverlauf."}</p>
      <div class="mt-3 cluster"><button type="button" class="btn btn-primary" id="ob-complete"${d.responsible.length || d.responsible_check !== "ok" ? " disabled" : ""}>Ausscheiden abschließen</button></div>
    </section>`;
  if (window.stackFold) window.stackFold.wire(view, { storageKey: "doku.folds" });
  view.querySelectorAll("[data-ob-all]").forEach((all) => all.addEventListener("change", () => {
    view.querySelectorAll(`[data-ob-pick="${all.dataset.obAll}"]`).forEach((i) => { i.checked = all.checked; });
  }));
  const body = (extra) => JSON.stringify({ user: p.username || p.email, email: p.email, ...extra });
  const run = async (fn) => {
    try {
      const msg = await fn();
      if (msg) stackDialog.notice(msg);
      renderOffboarding(query);
    } catch (err) {
      stackDialog.error(err.message);
    }
  };
  document.getElementById("ob-revoke")?.addEventListener("click", async () => {
    if (!(await stackDialog.confirm(`Alle Fernsteuerungs-Rechte von ${who} entziehen, offene Desktop-Sitzungen trennen und das MeshCentral-Konto löschen?`, { title: "Fernsteuerung entziehen", confirmLabel: "Entziehen", danger: true }))) return;
    run(async () => {
      const r = await api("/api/offboarding/revoke-remote", { method: "POST", body: body({}) });
      const failed = r.results.filter((x) => !x.deleted || x.error);
      if (failed.length) stackDialog.warn(`MeshCentral hat noch nicht alles bestätigt: ${failed.map((x) => x.error).filter(Boolean).join("; ") || "keine Antwort"} — der Aufräumlauf versucht es beim nächsten Lauf (spätestens in 5 Minuten) wieder.`);
      return `${r.results.filter((x) => x.deleted).length} Konto gelöscht, ${r.closedSessions} Sitzungen geschlossen.`;
    });
  });
  view.querySelectorAll("[data-ob-resp]").forEach((btn) => btn.addEventListener("click", async () => {
    const [action, which] = btn.dataset.obResp.split(":");
    const picked = obPicked("resp").map((k) => { const [kind, id] = k.split(":"); return { kind, id: Number(id) }; });
    if (which === "picked" && !picked.length) return stackDialog.warn("Bitte zuerst Regeln auswählen.");
    const scope = which === "all" ? { all: true } : { items: picked };
    if (action === "delete") {
      if (!(await stackDialog.confirm(`${picked.length} Regel(n) endgültig löschen? Der Verlauf der Regeln geht mit; das Prüfprotokoll bleibt.`, { title: "Regeln löschen", confirmLabel: "Löschen", danger: true }))) return;
      return run(async () => `${(await api("/api/offboarding/responsible", { method: "POST", body: body({ action, ...scope }) })).deleted} Regel(n) gelöscht.`);
    }
    const to = await stackDialog.prompt(`Wer übernimmt ${which === "all" ? "alle Regeln" : `${picked.length} Regel(n)`}? (Anmeldename oder Mail)`, { title: "Regeln übergeben", value: "", confirmLabel: "Übergeben" });
    if (!to) return;
    return run(async () => {
      const r = await api("/api/offboarding/responsible", { method: "POST", body: body({ action, ...scope, to }) });
      return `${r.transferred} Regel(n) übergeben${r.disabled ? `, davon ${r.disabled} Automatik ausgeschaltet (der Übernehmende schaltet sie nach Prüfung ein)` : ""}.`;
    });
  }));
  document.getElementById("ob-complete")?.addEventListener("click", () => run(async () => {
    await api("/api/offboarding/complete", { method: "POST", body: body({}) });
    return `Ausscheiden von ${who} abgeschlossen.`;
  }));
  view.querySelectorAll("[data-ob-act]").forEach((btn) => btn.addEventListener("click", async () => {
    const [what, action] = btn.dataset.obAct.split(":");
    const ids = obPicked(what);
    if (!ids.length) return stackDialog.warn("Bitte zuerst etwas auswählen.");
    if (what === "jobs") {
      let to = "";
      if (action === "transfer") {
        to = await stackDialog.prompt("Wer übernimmt die Jobs? (Anmeldename oder Mail)", { title: "Jobs übergeben", value: "", confirmLabel: "Übergeben" });
        if (!to) return;
      }
      return run(async () => `${(await api("/api/offboarding/jobs", { method: "POST", body: body({ action, ids, to }) })).updated} Job(s) ${action === "transfer" ? "übergeben" : "pausiert"}.`);
    }
    if (what === "rules") {
      let to = "";
      if (action === "replace") {
        to = await stackDialog.prompt(`Neue Adresse statt ${p.email || "seiner Adresse"}:`, { title: "Empfänger ersetzen", value: "", confirmLabel: "Ersetzen" });
        if (!to) return;
      }
      return run(async () => `${(await api("/api/offboarding/rules", { method: "POST", body: body({ action, ids: ids.map(Number), to }) })).updated} Regel(n) angepasst.`);
    }
    if (what === "alerts") {
      const to = await stackDialog.prompt("An wen? (leer = niemand)", { title: "Alarme umhängen", value: "", confirmLabel: "Umhängen" });
      if (to === null) return;
      return run(async () => `${(await api("/api/offboarding/alerts", { method: "POST", body: body({ ids: ids.map(Number), to }) })).updated} Alarm(e) umgehängt.`);
    }
    if (what === "secrets") {
      const records = ids.map((k) => { const [table, id] = k.split(":"); return { table, recordId: Number(id) }; });
      return run(async () => `${(await api("/api/offboarding/flag-secrets", { method: "POST", body: body({ records }) })).flagged} Kennwort/Kennwörter markiert.`);
    }
    if (what === "laps") {
      if (!(await stackDialog.confirm(`LAPS-Kennwort auf ${ids.length} Gerät(en) neu setzen?`, { title: "LAPS neu setzen", confirmLabel: "Neu setzen" }))) return;
      return run(async () => {
        const r = await api("/api/offboarding/laps-rotate", { method: "POST", body: body({ agentIds: ids.map(Number) }) });
        const bad = r.results.filter((x) => !x.ok);
        if (bad.length) stackDialog.warn(bad.map((x) => `${x.hostname}: ${x.error}`).join("\n"));
        return `${r.results.filter((x) => x.ok).length} LAPS-Befehl(e) angelegt.`;
      });
    }
  }));
}

async function renderOffboardingPick() {
  view.innerHTML = loadingHtml("Lädt Benutzer …");
  const d = await api("/api/offboarding/people");
  view.innerHTML = `
    ${pageHeadHtml({ crumbs: [obUsersCrumb(), "Ausscheiden"], title: "Ausscheiden", introHtml: `Scheidet jemand aus, zeigt diese Seite alles, was in der ${window.stack.appName("doku")} an ihm hängt: Fernsteuerung, Jobs, Alarmregeln, Zuständigkeiten und Kennwörter, die er gesehen hat.`, })}
    <section class="card">
      ${d.directoryAvailable ? (d.people.length ? `<div class="table-scroll"><table class="data-table is-cards">
        <caption class="sr-only">Benutzer</caption>
        <thead><tr><th scope="col">Name</th><th scope="col">Anmeldename</th><th scope="col">Mail</th><th scope="col">Konto</th></tr></thead>
        <tbody>${d.people.map((u) => `<tr>
          <td data-label="Name"><a class="row-link" href="#/ausscheiden?user=${encodeURIComponent(u.username)}&amp;email=${encodeURIComponent(u.email || "")}">${escapeHtml(u.name || u.username)}</a></td>
          <td data-label="Anmeldename">${escapeHtml(u.username)}</td><td data-label="Mail">${escapeHtml(u.email || "—")}</td>
          <td data-label="Konto">${u.active ? obBadge("ok", "aktiv") : obBadge("info", "deaktiviert")}</td></tr>`).join("")}</tbody></table></div>`
        : `<div class="empty-state"><h2>Keine Benutzer</h2></div>`)
        : `<form id="ob-manual" class="stack">
            <p class="m-0 muted">Die Einstellungen sind gerade nicht erreichbar — Anmeldenamen von Hand eingeben.</p>
            <div class="field"><label for="ob-user">Anmeldename oder Mail</label><input id="ob-user" required maxlength="150"></div>
            <div class="cluster"><button type="submit" class="btn btn-primary">Anzeigen</button></div></form>`}
    </section>`;
  document.getElementById("ob-manual")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = document.getElementById("ob-user").value.trim();
    if (v) location.hash = `#/ausscheiden?${v.includes("@") ? "email" : "user"}=${encodeURIComponent(v)}`;
  });
}

// --- Kunde kündigt ---------------------------------------------------------------------------------

// Export-Schritt (Paket P13 on-offboarding): das Export-Paket entsteht in der Kundenakte (alle Apps);
// ein Paket jünger als 7 Tage hakt den Schritt ab. Der ZIP-Knopf hier bleibt für die IT-Doku MIT
// Passwörtern (eigenes Recht doku.export/doku.secrets), die das Paket bewusst nicht enthält.
function dcExportExtra(s) {
  const base = s.link && window.stack && window.stack.url ? window.stack.url(s.link.app) : "";
  const href = base ? `${String(base).replace(/\/+$/, "")}${s.link.path}` : "";
  const pkg = s.package || {};
  const state = pkg.available === false
    ? obBadge("warn", `Kundenstamm: ${pkg.reason || "nicht erreichbar"}`)
    : pkg.latest
      ? obBadge(pkg.fresh ? "ok" : "warn", `Letztes Paket ${obDate(new Date(pkg.latest.createdAt).toISOString())}${pkg.fresh ? "" : " — älter als 7 Tage"}`)
      : obBadge("info", "noch kein Export-Paket");
  const link = href ? `<a class="btn btn-secondary btn-sm" href="${escapeHtml(href)}">Export-Paket in der Kundenakte</a>` : "";
  return `${state} ${link} <button type="button" class="btn btn-ghost btn-sm" id="dc-export">Nur IT-Doku als ZIP (mit Passwörtern)</button>`;
}

async function renderDecommission(customerId) {
  view.innerHTML = loadingHtml();
  if (!meState.isAdmin) {
    view.innerHTML = `${pageHeadHtml({ crumbs: [["Kunden", "#/kunden"], "Kunde abbauen"], title: "Kunde abbauen" })}<div class="empty-state"><h2>Nur für Admins</h2></div>`;
    return;
  }
  const d = await api(`/api/customers/${customerId}/decommission`);
  const c = d.customer;
  setHeaderPath(["Kunden", "#/kunden"], [c.name, `#/kunden/${customerId}`], "Abbau");
  const active = d.agents.filter((a) => a.status === "active");
  const withMesh = active.filter((a) => a.mesh).length;
  const ready = active.filter((a) => a.uninstallReady).length;
  const stepHtml = (s) => {
    const done = Boolean(s.done_at);
    const extra = {
      export: dcExportExtra(s),
      handover: `<span class="muted">Kennwörter, LAPS- und BitLocker-Werte übergibt ihr von Hand (Übergabeprotokoll) — ein Schlüsselpaket gibt es noch nicht.</span>`,
      billing: `<span class="muted">${d.agentsSeenThisMonth} Geräte haben sich diesen Monat gemeldet. Abgerechnet wird im ${escapeHtml(window.stack.appName("tickets"))} (Abrechnung).</span>`,
      agents: `<span class="muted">${active.length} aktive Agenten, ${withMesh} mit Fernsteuerung.</span>`,
      profiles: d.openProfiles ? `<button type="button" class="btn btn-secondary btn-sm" id="dc-profiles">${d.openProfiles} Profil(e) widerrufen</button>` : `<span class="muted">Keine offenen Profile.</span>`,
      trash: c.deleted_at ? `<span class="muted">Liegt seit ${escapeHtml(obDate(c.deleted_at))} im Papierkorb.</span>` : `<button type="button" class="btn btn-danger btn-sm" id="dc-trash">Kunde in den Papierkorb …</button>`,
    }[s.key] || "";
    // Automatisch erledigt (Export-Paket): Häkchen gesetzt und gesperrt — abhaken ließe sich nichts.
    return `<li class="gap-1 stack">
      <label class="check"><input type="checkbox" data-dc-step="${s.key}"${done ? " checked" : ""}${s.auto ? ' disabled title="erledigt durch das Export-Paket"' : ""}> ${escapeHtml(s.label)}</label>
      <div class="cluster ob-indent">${done ? obBadge("ok", `erledigt ${obDate(s.done_at)} · ${s.done_by}`) : obBadge("info", "offen")} ${extra}</div>
      ${s.note ? `<p class="muted ob-indent">${escapeHtml(s.note)}</p>` : ""}</li>`;
  };
  view.innerHTML = `
    ${pageHeadHtml({ crumbs: [["Kunden", "#/kunden"], [c.name, `#/kunden/${customerId}`], "Kunde abbauen"], title: "Kunde abbauen", introHtml: `Der Kunde kündigt: Daten übergeben, Abrechnung abschließen, Agenten und Fernsteuerung entfernen, dann in den Papierkorb (30 Tage wiederherstellbar). Jeder Schritt steht im Änderungsverlauf.`, })}
    <section class="card">
      <h2>Checkliste</h2>
      ${d.completed ? `<p>${obBadge("ok", "Checkliste vollständig — Abbau abgeschlossen")}</p>` : ""}
      <ol class="stack list-plain">${d.steps.map(stepHtml).join("")}</ol>
    </section>
    <section class="mt-4 card">
      <h2>Agenten entfernen</h2>
      <p>Fernsteuerung entfernen geht heute auf jedem Agenten ab 2.4. Agenten ab Version 2.7 deinstallieren sich selbst (geplante Aufgabe, danach Abmeldung) — derselbe Befehl wie am einzelnen Gerät. Ältere Agenten bekommen nach dem Papierkorb nur noch Absagen (410) und müssen am Gerät entfernt werden.</p>
      <p>${obBadge(withMesh ? "warn" : "ok", `${withMesh} mit Fernsteuerung`)} ${obBadge(ready ? "warn" : "info", `${ready} von ${active.length} können sich selbst deinstallieren`)}</p>
      ${d.agents.length ? `<div class="table-scroll"><table class="data-table is-cards"><caption class="sr-only">Agenten</caption>
        <thead><tr><th scope="col">Gerät</th><th scope="col">Zustand</th><th scope="col">Version</th><th scope="col">Fernsteuerung</th><th scope="col">Selbst deinstallieren</th></tr></thead>
        <tbody>${d.agents.map((a) => `<tr><td data-label="Gerät">${escapeHtml(a.hostname)}</td><td data-label="Zustand">${escapeHtml(a.status)}</td><td data-label="Version">${escapeHtml(a.agentVersion || "—")}</td>
          <td data-label="Fernsteuerung">${a.mesh ? obBadge("warn", "eingerichtet") : obBadge("ok", "keine")}</td>
          <td data-label="Selbst deinstallieren">${a.uninstallReady ? obBadge("ok", "möglich") : obBadge("info", a.uninstallReason || "nicht möglich")}</td></tr>`).join("")}</tbody></table></div>` : obEmpty("Keine Agenten.")}
      ${d.uninstallCommands.length ? `<p class="muted">Bisher angelegt: ${d.uninstallCommands.map((x) => `${escapeHtml(x.type === "UNINSTALL_AGENT" ? "Agent deinstallieren" : "Fernsteuerung entfernen")} ${escapeHtml(x.status)} ${x.n}×`).join(", ")}</p>` : ""}
      ${active.length ? `<form id="dc-uninstall" class="stack mt-3">
        <label class="check"><input type="checkbox" id="dc-mesh" checked> Fernsteuerung entfernen (MeshCentral-Agent)</label>
        <label class="check"><input type="checkbox" id="dc-agent"${ready ? "" : " disabled"}> Agent deinstallieren${ready ? "" : " (kein Agent ab 2.7 dabei)"}</label>
        <div class="field"><label for="dc-confirm">Zur Bestätigung den Kundennamen eintippen</label><input id="dc-confirm" autocomplete="off" required maxlength="200" placeholder="${escapeHtml(c.name)}"></div>
        <div class="cluster"><button type="submit" class="btn btn-danger">Für alle aktiven Agenten anlegen</button></div>
      </form>` : ""}
    </section>`;
  wireExportAllButton("dc-export", customerId, c.name);
  view.querySelectorAll("[data-dc-step]").forEach((box) => box.addEventListener("change", async () => {
    let note = "";
    if (box.checked) {
      note = await stackDialog.prompt("Notiz (optional):", { title: "Schritt erledigt", value: "", confirmLabel: "Speichern", required: false });
      if (note === null) { box.checked = false; return; }
    }
    try {
      await api(`/api/customers/${customerId}/decommission/steps/${box.dataset.dcStep}`, { method: "POST", body: JSON.stringify({ done: box.checked, note }) });
      renderDecommission(customerId);
    } catch (err) {
      box.checked = !box.checked;
      stackDialog.error(err.message);
    }
  }));
  document.getElementById("dc-profiles")?.addEventListener("click", async () => {
    if (!(await stackDialog.confirm(`Alle offenen Registrierungs-Profile von „${c.name}“ widerrufen? Neue Agenten können sich dann nicht mehr anmelden.`, { title: "Profile widerrufen", confirmLabel: "Widerrufen" }))) return;
    try {
      const r = await api(`/api/customers/${customerId}/decommission/revoke-profiles`, { method: "POST", body: "{}" });
      stackDialog.notice(`${r.revoked} Profil(e) widerrufen.`);
      renderDecommission(customerId);
    } catch (err) { stackDialog.error(err.message); }
  });
  document.getElementById("dc-trash")?.addEventListener("click", () => confirmDeleteCustomer(customerId, c));
  document.getElementById("dc-uninstall")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const confirmName = document.getElementById("dc-confirm").value.trim();
    if (confirmName !== c.name) return stackDialog.warn("Der Kundenname stimmt nicht.");
    try {
      const r = await api(`/api/customers/${customerId}/decommission/uninstall`, {
        method: "POST", body: JSON.stringify({ confirm: confirmName, mesh: document.getElementById("dc-mesh").checked, agent: document.getElementById("dc-agent").checked }),
      });
      const ok = (k) => r.results.filter((x) => x[k] && x[k].ok).length;
      const bad = r.results.flatMap((x) => ["mesh", "agent"].filter((k) => x[k] && !x[k].ok).map((k) => `${x.hostname}: ${x[k].error}`));
      if (bad.length) stackDialog.warn(bad.slice(0, 8).join("\n") + (bad.length > 8 ? `\n… und ${bad.length - 8} weitere` : ""));
      stackDialog.notice(`${ok("mesh")} × Fernsteuerung entfernen, ${ok("agent")} × Agent deinstallieren angelegt.`);
      renderDecommission(customerId);
    } catch (err) { stackDialog.error(err.message); }
  });
}

// --- „Rotieren empfohlen" an Kennwortfeldern --------------------------------------------------------
// Aus wireSensitiveDisplays (app.js): EIN Abruf je Bereich für alle sichtbaren Einzelabruf-Pfade.
async function decorateRotationFlags(scopeEl) {
  if (!meState.canViewSecrets || !scopeEl) return;
  const wraps = [...scopeEl.querySelectorAll(".sensitive-wrap[data-reveal-url]")].filter((w) => !w.dataset.rotationChecked);
  if (!wraps.length) return;
  wraps.forEach((w) => { w.dataset.rotationChecked = "1"; });
  const paths = [...new Set(wraps.map((w) => w.dataset.revealUrl))].slice(0, 200);
  let flags = [];
  try {
    flags = (await api(`/api/secret-rotation-flags?paths=${encodeURIComponent(paths.join(","))}`)).flags || [];
  } catch {
    return;
  }
  for (const f of flags) {
    wraps.filter((w) => w.dataset.revealUrl === f.path).forEach((w) => {
      if (w.nextElementSibling && w.nextElementSibling.classList.contains("rotation-flag")) return;
      const b = document.createElement("span");
      b.className = "badge st-warn rotation-flag";
      b.title = f.reason || "";
      b.textContent = "! Rotieren empfohlen";
      w.insertAdjacentElement("afterend", b);
    });
  }
}
