// Projekte light (Welle 4, Migration 43): Projektliste (#/projekte) und Projektseite
// (#/projekte/<id>). Ein Projekt bündelt Tickets eines Kunden, hat ein Budget (Stunden und/oder
// Betrag), eine einfache Aufgabenliste und einen Fortschritt aus den erfassten Zeiten. Abgerechnet
// wird wie bisher am Ticket — das Projekt ist Zuordnung und Anzeige. Globale Hilfen (api, setHeader,
// escapeHtml, fmtDay, fmtDate, fmtHours, can, navigate, flash, openDialog, field, customerOptionsHtml,
// userOptionsHtml, fmtEuroCents, parseEuroToCents, …) kommen aus app.js/materials.js/autosave.js.
/* eslint-disable no-unused-vars */

const PROJECT_STATUS = {
  geplant: { sign: "○", word: "geplant", badge: "" },
  aktiv: { sign: "●", word: "aktiv", badge: "badge-info" },
  pausiert: { sign: "‖", word: "pausiert", badge: "badge-warn" },
  abgeschlossen: { sign: "✓", word: "abgeschlossen", badge: "badge-ok" },
};
let projectFilter = { customerId: "", status: "offen", q: "" };

function projectStatusBadge(status) {
  const s = PROJECT_STATUS[status] || { sign: "–", word: status, badge: "" };
  return `<span class="badge ${s.badge}">${s.sign} ${escapeHtml(s.word)}</span>`;
}

// Fortschrittsbalken mit Zahl UND Wort (nie nur Farbe): ab 80 % Warnung, ab 100 % Überschreitung.
// Die Breite geht als Custom Property in die Klasse (.quota-fill.is-pct in styles.css).
function projectProgressHtml(p) {
  const pr = p.progress;
  if (!pr || pr.state === "none") return `<span class="quota-text muted">${escapeHtml(pr && pr.amountHidden ? pr.word : "kein Budget")} · ${escapeHtml(fmtHours(p.usedMinutes))} erfasst</span>`;
  const parts = [];
  if (pr.hours.budgetMinutes) parts.push(`${fmtHours(p.usedMinutes)} von ${fmtHours(pr.hours.budgetMinutes)}`);
  // Ohne Preisrecht liefert der Server keinen Betragsteil (euro = null).
  if (pr.euro && pr.euro.percent != null) {
    if (pr.euro.budgetCents != null && p.usedCents != null) parts.push(`${fmtEuroCents(p.usedCents)} von ${fmtEuroCents(pr.euro.budgetCents)}`);
    else parts.push(`Betrag ${pr.euro.percent} %`);
  }
  const cls = pr.state === "over" ? "is-over" : pr.state === "warn" ? "is-warn" : "";
  const pct = Math.min(pr.percent, 100);
  const text = `${pr.sign} ${pr.percent} % · ${parts.join(" · ")} · ${pr.word}`;
  return `<div class="quota" role="img" aria-label="${escapeHtml(text)}">
    <div class="quota-bar"><div class="quota-fill is-pct ${cls}" style="--pct:${pct}"></div></div>
    <span class="quota-text">${escapeHtml(text)}</span>
  </div>`;
}

function projectPeriodText(p) {
  if (p.startDate && p.endDate) return `${fmtDay(p.startDate)} – ${fmtDay(p.endDate)}`;
  if (p.startDate) return `ab ${fmtDay(p.startDate)}`;
  if (p.endDate) return `bis ${fmtDay(p.endDate)}`;
  return "";
}

// --- Liste ---------------------------------------------------------------------------------------
async function renderProjectsPage(query) {
  const id = parseHash().id;
  if (id) return renderProjectDetail(id);
  const params = new URLSearchParams(query || "");
  const customerParam = await resolveCustomerParam(customerParamRaw(query));
  if (customerParam) projectFilter = { ...projectFilter, customerId: customerParam };
  if (["offen", "alle", ...Object.keys(PROJECT_STATUS)].includes(params.get("status") || "")) projectFilter = { ...projectFilter, status: params.get("status") };
  await Promise.all([loadCustomers(), loadUsers()]);
  setHeader({
    crumb: `<a href="#/tickets">Service Desk</a> / Arbeit`, title: "Projekte",
    after: `<span class="muted">Projekte bündeln Tickets eines Kunden mit Budget, Aufgaben und Fortschritt. Die erfasste Zeit aller Projekt-Tickets läuft gegen das Budget; abgerechnet wird wie bisher.</span>`,
    primary: can("projekte.bearbeiten") ? { id: "hdr-new-project", label: "Projekt anlegen", icon: PLUS_ICON } : null,
  });
  document.getElementById("hdr-new-project")?.addEventListener("click", () => openProjectDialog(null));
  const qs = new URLSearchParams();
  if (projectFilter.customerId) qs.set("customerId", projectFilter.customerId);
  if (projectFilter.status && projectFilter.status !== "alle") qs.set("status", projectFilter.status);
  if (projectFilter.q) qs.set("q", projectFilter.q);
  const data = await api(`/api/projects?${qs}`);
  const statusOptions = [["offen", "Nicht abgeschlossen"], ["alle", "Alle Status"], ...Object.entries(PROJECT_STATUS).map(([k, v]) => [k, v.word])];
  view.innerHTML = `
    <div class="toolbar list-toolbar">
      <div class="list-toolbar-filters">
        <label class="sr-only" for="pf-customer">Kunde</label>
        <select id="pf-customer">${customerOptionsHtml(projectFilter.customerId, { empty: "Alle Kunden" })}</select>
        <label class="sr-only" for="pf-status">Status</label>
        <select id="pf-status">${statusOptions.map(([v, l]) => `<option value="${v}" ${projectFilter.status === v ? "selected" : ""}>${escapeHtml(l)}</option>`).join("")}</select>
      </div>
      <div class="list-toolbar-search"><label class="sr-only" for="pf-q">Suchen</label><input id="pf-q" type="search" placeholder="Projekt oder Kunde suchen" value="${escapeHtml(projectFilter.q)}"></div>
      <p class="list-count" role="status"><strong>${data.projects.length}</strong> Projekt${data.projects.length === 1 ? "" : "e"}</p>
    </div>
    <div id="projects-body"></div>`;
  document.getElementById("pf-customer").addEventListener("change", (e) => { projectFilter.customerId = e.target.value; renderProjectsPage(""); });
  document.getElementById("pf-status").addEventListener("change", (e) => { projectFilter.status = e.target.value; renderProjectsPage(""); });
  let searchTimer = null;
  document.getElementById("pf-q").addEventListener("input", (e) => {
    projectFilter.q = e.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => renderProjectsPage("").then(() => { const el = document.getElementById("pf-q"); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }), 350);
  });
  const body = document.getElementById("projects-body");
  if (!data.projects.length) {
    const filtered = projectFilter.customerId || projectFilter.q || projectFilter.status !== "offen";
    body.innerHTML = `<div class="empty-state"><h2>${filtered ? "Keine Projekte für diese Auswahl" : "Noch keine Projekte"}</h2><p>${filtered ? "Filter ändern oder ein neues Projekt anlegen." : "Ein Projekt bündelt mehrere Tickets eines Kunden, zum Beispiel einen Serverumzug, mit Budget, Aufgaben und Fortschritt."}</p>${can("projekte.bearbeiten") ? '<button type="button" class="btn btn-primary" id="empty-new-project">Projekt anlegen</button>' : ""}</div>`;
    document.getElementById("empty-new-project")?.addEventListener("click", () => openProjectDialog(null));
    return;
  }
  body.innerHTML = `<section class="card"><div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Projekte</caption>
    <thead><tr><th scope="col">Projekt</th><th scope="col">Kunde</th><th scope="col">Status</th><th scope="col">Zeitraum</th><th scope="col">Budget und Fortschritt</th><th scope="col">Aufgaben</th><th scope="col" class="num">Tickets</th></tr></thead>
    <tbody>${data.projects.map((p) => `<tr>
      <td data-label="Projekt"><a href="#/projekte/${p.id}"><strong>${escapeHtml(p.name)}</strong></a>${p.ownerName ? `<br><span class="muted text-xs">Verantwortlich: ${escapeHtml(p.ownerName)}</span>` : ""}</td>
      <td data-label="Kunde">${escapeHtml(p.customerName || "")}</td>
      <td data-label="Status">${projectStatusBadge(p.status)}</td>
      <td data-label="Zeitraum">${escapeHtml(projectPeriodText(p)) || '<span class="muted">—</span>'}</td>
      <td data-label="Budget">${projectProgressHtml(p)}</td>
      <td data-label="Aufgaben">${p.tasks.open + p.tasks.done ? `${p.tasks.open} offen · ${p.tasks.done} erledigt${p.tasks.overdue ? ` <span class="badge badge-warn">! ${p.tasks.overdue} überfällig</span>` : ""}` : '<span class="muted">keine</span>'}</td>
      <td data-label="Tickets" class="num">${p.ticketCount}</td>
    </tr>`).join("")}</tbody></table></div></section>`;
}

// --- Anlegen/Bearbeiten ----------------------------------------------------------------------------
function openProjectDialog(existing) {
  const p = existing || {};
  const canPrice = can("preise.sehen");
  const hoursText = p.budgetHours != null ? Number(p.budgetHours).toLocaleString("de-DE", { maximumFractionDigits: 2 }) : "";
  const overlay = openDialog(`
    <h2>${existing ? "Projekt bearbeiten" : "Projekt anlegen"}</h2>
    <form id="project-form" class="stack form-grid" novalidate>
      ${field(`<label for="pj-customer">Kunde <span aria-hidden="true">*</span></label>`, `<select id="pj-customer" required>${customerOptionsHtml(p.customerId || projectFilter.customerId || "")}</select>`)}
      ${field(`<label for="pj-name">Projektname <span aria-hidden="true">*</span></label>`, `<input id="pj-name" required maxlength="200" value="${escapeHtml(p.name || "")}" placeholder="Serverumzug">`)}
      ${field(`<label for="pj-owner">Verantwortlich</label>`, `<select id="pj-owner">${userOptionsHtml(p.owner || "", { empty: "— niemand —" })}</select>`)}
      ${field(`<label for="pj-status">Status</label>`, `<select id="pj-status">${Object.entries(PROJECT_STATUS).map(([k, v]) => `<option value="${k}" ${(p.status || "geplant") === k ? "selected" : ""}>${v.sign} ${v.word}</option>`).join("")}</select>`)}
      ${field(`<label for="pj-start">Start</label>`, `<input id="pj-start" type="date" value="${escapeHtml(p.startDate || "")}">`)}
      ${field(`<label for="pj-end">Ende</label>`, `<input id="pj-end" type="date" value="${escapeHtml(p.endDate || "")}">`)}
      ${field(`<label for="pj-hours">Budget in Stunden</label>`, `<input id="pj-hours" inputmode="decimal" value="${escapeHtml(hoursText)}" placeholder="z. B. 40">`, `<span class="hint">Leer = kein Stundenbudget.</span>`)}
      ${canPrice ? field(`<label for="pj-amount">Budget in Euro (netto)</label>`, `<input id="pj-amount" inputmode="decimal" value="${escapeHtml(centsToEuroInput(p.budgetCents))}" placeholder="z. B. 3.800,00">`, `<span class="hint">Leer = kein Betragsbudget. Gerechnet mit dem Stundensatz des Vertrags.</span>`) : ""}
      ${field(`<label for="pj-desc">Beschreibung</label>`, `<textarea id="pj-desc" rows="3" maxlength="5000">${escapeHtml(p.description || "")}</textarea>`)}
      <p class="field-error form-error" hidden></p>
      ${existing ? autosaveActionsHtml("pj") : `<div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary">Projekt anlegen</button></div>`}
    </form>`);
  const read = () => {
    const q = (id) => overlay.querySelector(id);
    const body = {
      customerId: Number(q("#pj-customer").value) || null,
      name: q("#pj-name").value,
      owner: q("#pj-owner").value || null,
      status: q("#pj-status").value,
      startDate: q("#pj-start").value || null,
      endDate: q("#pj-end").value || null,
      description: q("#pj-desc").value,
    };
    const h = q("#pj-hours").value.trim();
    if (h) {
      const n = parseGermanNumber(h);
      if (n == null || n < 0) return { error: "Budget in Stunden: bitte eine Zahl eingeben.", focus: "#pj-hours" };
      body.budgetHours = n;
    } else body.budgetHours = null;
    if (canPrice) {
      const r = parseEuroToCents(q("#pj-amount").value);
      if (r.error) return { error: `Budget in Euro: ${r.error}`, focus: "#pj-amount" };
      body.budgetCents = r.value;
    }
    if (body.startDate && body.endDate && body.endDate < body.startDate) return { error: "Das Ende liegt vor dem Start.", focus: "#pj-end" };
    return { body };
  };
  if (existing) {
    const form = overlay.querySelector("#project-form");
    wireAutosaveDialog(overlay, "#project-form", {
      validate: () => {
        const native = formValidityMessage(form);
        if (native) return native;
        return read().error || "";
      },
      save: async () => {
        const r = read();
        if (r.error) throw new Error(r.error);
        await api(`/api/projects/${existing.id}`, { method: "PUT", body: r.body, headers: { "X-Autosave": "1" } });
      },
      afterClose: () => render(),
    });
    return;
  }
  wireDialogForm(overlay, "#project-form", async () => {
    const native = formValidityMessage(overlay.querySelector("#project-form"));
    if (native) { showFormError(overlay, native); return; }
    const r = read();
    if (r.error) { showFormError(overlay, r.error); overlay.querySelector(r.focus)?.focus(); return; }
    const created = await api("/api/projects", { method: "POST", body: r.body });
    overlay.remove();
    flash("Projekt angelegt.");
    navigate(`#/projekte/${created.id}`);
  });
}

// --- Projektseite ---------------------------------------------------------------------------------
async function renderProjectDetail(id) {
  await Promise.all([loadCustomers(), loadUsers()]);
  const p = await api(`/api/projects/${id}`);
  const editable = can("projekte.bearbeiten");
  const deleteItem = editable ? `<button type="button" class="menu-item is-danger" role="menuitem" id="pj-delete">Projekt löschen …</button><div class="menu-sep" role="separator"></div>` : "";
  setHeader({
    crumb: `<a href="#/tickets">Service Desk</a> / <a href="#/projekte">Projekte</a>`, title: p.name,
    after: `${projectStatusBadge(p.status)} <span class="muted">${escapeHtml(p.customerName || "")}</span>`,
    primary: editable ? { id: "hdr-edit-project", label: "Bearbeiten" } : null,
    menuHtml: deleteItem + moduleMenuItemsHtml(),
  });
  document.getElementById("hdr-edit-project")?.addEventListener("click", () => openProjectDialog(p));
  document.getElementById("pj-delete")?.addEventListener("click", async () => {
    const ok = await stackDialog.confirm(`Projekt „${p.name}“ löschen? Die ${p.tickets.length} zugeordneten Tickets bleiben bestehen und verlieren nur die Zuordnung. Die Aufgaben des Projekts gehen mit.`, { title: "Projekt löschen", confirmLabel: "Löschen", danger: true });
    if (!ok) return;
    try {
      await api(`/api/projects/${p.id}`, { method: "DELETE" });
      flash("Projekt gelöscht.");
      navigate("#/projekte");
    } catch (err) { stackDialog.error(err.message); }
  });

  const pr = p.progress;
  const warn = pr.state === "over"
    ? `<p class="callout callout-danger" role="status">✕ Das Budget ist überschritten (${pr.percent} %). Absprache mit dem Kunden oder Budget anpassen.</p>`
    : pr.state === "warn"
      ? `<p class="callout callout-warn" role="status">! Über 80 % des Budgets verbraucht (${pr.percent} %).</p>`
      : "";
  const taskTotal = p.tasks.open + p.tasks.done;
  view.innerHTML = `
    <section class="card">
      <h2>Fortschritt</h2>
      ${projectProgressHtml(p)}
      ${warn}
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Kennzahlen</caption><tbody>
        <tr><th scope="row">Erfasste Zeit</th><td>${escapeHtml(fmtHours(p.usedMinutes))}${pr.hours.budgetMinutes ? ` von ${escapeHtml(fmtHours(pr.hours.budgetMinutes))} Budget` : ""}<span class="muted"> · davon abrechenbar ${escapeHtml(fmtHours(p.billableMinutes))}</span></td></tr>
        ${p.budgetCents != null || p.usedCents != null ? `<tr><th scope="row">Betrag (nach Vertragssatz)</th><td>${p.usedCents != null ? escapeHtml(fmtEuroCents(p.usedCents)) : ""}${p.budgetCents != null ? ` von ${escapeHtml(fmtEuroCents(p.budgetCents))} Budget` : ""}${p.openPriceEntries ? ` <span class="muted">(${p.openPriceEntries} Tätigkeit${p.openPriceEntries === 1 ? "" : "en"} ohne Preis nicht mitgerechnet: kein Stundensatz hinterlegt)</span>` : ""}${p.usedCents === 0 && !p.openPriceEntries && p.usedMinutes > 0 ? ` <span class="muted">(${p.includedMinutes ? "die erfasste Zeit ist im Vertrag enthalten, es gibt keinen Stundensatz" : "kein Stundensatz hinterlegt"})</span>` : ""}</td></tr>` : ""}
        <tr><th scope="row">Aufgaben</th><td>${taskTotal ? `${p.tasks.done} von ${taskTotal} erledigt · ${p.tasks.open} offen${p.tasks.overdue ? ` <span class="badge badge-warn">! ${p.tasks.overdue} überfällig</span>` : ""}` : '<span class="muted">keine angelegt</span>'}</td></tr>
        <tr><th scope="row">Tickets</th><td>${p.tickets.length}</td></tr>
      </tbody></table></div>
    </section>
    <section class="card">
      <h2>Projektdaten</h2>
      <div class="table-wrap"><table class="data-table"><caption class="sr-only">Projektdaten</caption><tbody>
        <tr><th scope="row">Kunde</th><td>${escapeHtml(p.customerName || "")}</td></tr>
        <tr><th scope="row">Verantwortlich</th><td>${p.ownerName ? escapeHtml(p.ownerName) : '<span class="muted">niemand</span>'}</td></tr>
        <tr><th scope="row">Status</th><td>${projectStatusBadge(p.status)}</td></tr>
        <tr><th scope="row">Zeitraum</th><td>${escapeHtml(projectPeriodText(p)) || '<span class="muted">nicht festgelegt</span>'}</td></tr>
        ${p.quoteId ? `<tr><th scope="row">Angebot</th><td>Nr. ${p.quoteId}</td></tr>` : ""}
        ${p.description ? `<tr><th scope="row">Beschreibung</th><td class="ticket-description">${escapeHtml(p.description)}</td></tr>` : ""}
      </tbody></table></div>
    </section>
    <section class="card" id="pj-tasks">
      <div class="toolbar"><h2>Aufgaben</h2><span class="spacer"></span><span class="autosave-status" id="pj-status" role="status" aria-live="polite"></span></div>
      ${projectTasksHtml(p, editable)}
    </section>
    <section class="card" id="pj-tickets">
      <div class="toolbar"><h2>Tickets im Projekt</h2><span class="spacer"></span>${editable ? '<button type="button" class="btn btn-secondary btn-sm" id="pj-assign">Ticket zuordnen …</button>' : ""}</div>
      ${projectTicketsHtml(p, editable)}
    </section>
    <section class="card">
      <h2>Nächste Termine</h2>
      ${projectAppointmentsHtml(p)}
    </section>`;
  wireProjectTasks(p, editable);
  document.getElementById("pj-assign")?.addEventListener("click", () => openProjectAssignDialog(p));
  view.querySelectorAll("[data-unassign]").forEach((b) => b.addEventListener("click", async () => {
    const ok = await stackDialog.confirm(`${b.dataset.label} aus dem Projekt herauslösen? Das Ticket und seine Zeiten bleiben bestehen.`, { title: "Ticket herauslösen", confirmLabel: "Herauslösen" });
    if (!ok) return;
    try {
      await api(`/api/tickets/${b.dataset.unassign}`, { method: "PATCH", body: { projectId: null } });
      flash("Ticket herausgelöst.");
      render();
    } catch (err) { stackDialog.error(err.message); }
  }));
}

function projectTasksHtml(p, editable) {
  const rows = p.taskList.map((t) => `<tr data-task="${t.id}">
      <td data-label="Erledigt">${editable ? `<label class="check"><input type="checkbox" data-f="done" ${t.done ? "checked" : ""} aria-label="Aufgabe „${escapeHtml(t.title)}“ erledigt"></label>` : (t.done ? "✓ erledigt" : "– offen")}</td>
      <td data-label="Aufgabe">${editable ? `<input data-f="title" maxlength="200" value="${escapeHtml(t.title)}" aria-label="Titel">` : `<span class="${t.done ? "muted" : ""}">${escapeHtml(t.title)}</span>`}</td>
      <td data-label="Zuständig">${editable ? `<select data-f="assignee" aria-label="Zuständig">${userOptionsHtml(t.assignee || "")}</select>` : escapeHtml(t.assigneeName || "—")}</td>
      <td data-label="Fällig">${editable ? `<input data-f="dueDate" type="date" value="${escapeHtml(t.dueDate || "")}" aria-label="Fällig am">` : escapeHtml(t.dueDate ? fmtDay(t.dueDate) : "—")}${t.overdue ? ' <span class="badge badge-warn">! überfällig</span>' : ""}</td>
      ${editable ? `<td class="num"><button type="button" class="btn btn-ghost btn-sm" data-del="${t.id}" aria-label="Aufgabe „${escapeHtml(t.title)}“ löschen">Löschen</button></td>` : ""}
    </tr>`).join("");
  const add = editable ? `<form id="pj-task-form" class="cluster" novalidate>
      <label class="sr-only" for="pj-new-title">Neue Aufgabe</label>
      <input id="pj-new-title" maxlength="200" placeholder="Neue Aufgabe, z. B. Daten migrieren" required>
      <label class="sr-only" for="pj-new-assignee">Zuständig</label>
      <select id="pj-new-assignee">${userOptionsHtml("")}</select>
      <label class="sr-only" for="pj-new-due">Fällig am</label>
      <input id="pj-new-due" type="date">
      <button type="submit" class="btn btn-primary btn-sm">Aufgabe hinzufügen</button>
    </form>` : "";
  if (!p.taskList.length) return `<p class="muted">Noch keine Aufgaben.${editable ? " Unten die erste anlegen." : ""}</p>${add}`;
  return `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Aufgaben</caption>
    <thead><tr><th scope="col">Erledigt</th><th scope="col">Aufgabe</th><th scope="col">Zuständig</th><th scope="col">Fällig</th>${editable ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
    <tbody>${rows}</tbody></table></div>${add}`;
}

// Jede Änderung an einer Aufgabe speichert sich selbst (Häkchen, Auswahl und Datum sofort, der Titel
// entprellt); nur Häkchen, Anlegen und Löschen bauen die Seite neu (Zähler, Sortierung).
function wireProjectTasks(p, editable) {
  if (!editable) return;
  const statusEl = document.getElementById("pj-status");
  const put = (id, body) => api(`/api/project-tasks/${id}`, { method: "PUT", body, headers: { "X-Autosave": "1" } });
  view.querySelectorAll("tr[data-task]").forEach((tr) => {
    const id = Number(tr.dataset.task);
    const task = p.taskList.find((t) => t.id === id);
    const title = tr.querySelector('[data-f="title"]');
    const titleSaver = createAutosave({
      statusEl, delay: 800,
      ready: () => title.value.trim().length > 0,
      save: async () => {
        const value = title.value.trim();
        if (value === task.title) return;
        await put(id, { title: value });
        task.title = value;
      },
    });
    title.addEventListener("input", () => titleSaver.schedule());
    title.addEventListener("change", () => titleSaver.flush());
    const saveField = async (f, body, after) => {
      setAutosaveStatus(statusEl, "", "Speichert …");
      try {
        await put(id, body);
        setAutosaveStatus(statusEl, "saved", `Gespeichert ✓ ${autosaveTime()}`);
        if (after) after();
      } catch (err) {
        setAutosaveStatus(statusEl, "error", "Speichern fehlgeschlagen ✕");
        stackDialog.error(`Nicht gespeichert: ${err.message}`);
      }
    };
    tr.querySelector('[data-f="done"]').addEventListener("change", (e) => saveField("done", { done: e.target.checked }, () => render()));
    tr.querySelector('[data-f="assignee"]').addEventListener("change", (e) => saveField("assignee", { assignee: e.target.value || null }));
    tr.querySelector('[data-f="dueDate"]').addEventListener("change", (e) => saveField("dueDate", { dueDate: e.target.value || null }, () => render()));
  });
  view.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
    const t = p.taskList.find((x) => x.id === Number(b.dataset.del));
    const ok = await stackDialog.confirm(`Aufgabe „${t ? t.title : ""}“ löschen?`, { title: "Aufgabe löschen", confirmLabel: "Löschen", danger: true });
    if (!ok) return;
    try { await api(`/api/project-tasks/${b.dataset.del}`, { method: "DELETE" }); render(); } catch (err) { stackDialog.error(err.message); }
  }));
  document.getElementById("pj-task-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const titleEl = document.getElementById("pj-new-title");
    const title = titleEl.value.trim();
    if (!title) { stackDialog.error("Bitte einen Titel für die Aufgabe eingeben."); titleEl.focus(); return; }
    try {
      await api(`/api/projects/${p.id}/tasks`, { method: "POST", body: { title, assignee: document.getElementById("pj-new-assignee").value || null, dueDate: document.getElementById("pj-new-due").value || null } });
      render();
    } catch (err) { stackDialog.error(err.message); }
  });
}

function projectTicketsHtml(p, editable) {
  if (!p.tickets.length) return `<div class="empty-state"><h3>Noch keine Tickets</h3><p>Tickets ordnest du hier über „Ticket zuordnen“ zu, oder in der Ticketakte im Feld „Projekt“. Ihre erfassten Zeiten laufen dann gegen das Budget.</p></div>`;
  return `<div class="table-wrap"><table class="data-table is-cards"><caption class="sr-only">Tickets im Projekt</caption>
    <thead><tr><th scope="col">Ticket</th><th scope="col">Titel</th><th scope="col">Status</th><th scope="col">Zuständig</th><th scope="col" class="num">Erfasste Zeit</th>${editable ? '<th scope="col"><span class="sr-only">Aktionen</span></th>' : ""}</tr></thead>
    <tbody>${p.tickets.map((t) => `<tr>
      <td data-label="Ticket"><a href="#/tickets/${t.id}">${escapeHtml(t.label)}</a></td>
      <td data-label="Titel">${escapeHtml(t.title)}</td>
      <td data-label="Status">${STATUS_SIGN[t.status] || "–"} ${escapeHtml(STATUS_LABELS[t.status] || t.status)}</td>
      <td data-label="Zuständig">${escapeHtml(t.assigneeName || "—")}</td>
      <td data-label="Erfasste Zeit" class="num">${escapeHtml(fmtHours(t.minutes))}</td>
      ${editable ? `<td class="num"><button type="button" class="btn btn-ghost btn-sm" data-unassign="${t.id}" data-label="${escapeHtml(t.label)}" aria-label="${escapeHtml(t.label)} aus dem Projekt herauslösen">Herauslösen</button></td>` : ""}
    </tr>`).join("")}</tbody></table></div>`;
}

function projectAppointmentsHtml(p) {
  if (!p.appointments.length) return `<p class="muted">Keine Termine geplant. Termine legst du an den Projekt-Tickets an (Ticketakte → „Termin planen“) oder in der <a href="#/planung">Planung</a>.</p>`;
  return `<ul class="stack stack-sm">${p.appointments.map((a) => `<li><strong>${escapeHtml(fmtDate(a.startsAt))}</strong> · <a href="#/tickets/${a.ticketId}">${escapeHtml(a.ticketLabel)}</a> ${escapeHtml(a.ticketTitle)}${a.userName ? ` <span class="muted">· ${escapeHtml(a.userName)}</span>` : ""}</li>`).join("")}</ul>`;
}

// „Ticket zuordnen": Tickets des Kunden ohne Projekt, mehrere auf einmal. Die Zuordnung selbst ist
// dasselbe PATCH wie das Feld „Projekt" in der Ticketakte.
async function openProjectAssignDialog(p) {
  const overlay = openDialog(`
    <h2>Tickets zuordnen</h2>
    <form id="pj-assign-form" class="stack" novalidate>
      <p class="muted">Tickets von ${escapeHtml(p.customerName || "diesem Kunden")}, die noch zu keinem Projekt gehören.</p>
      ${field(`<label for="pj-assign-q">Suchen</label>`, `<input id="pj-assign-q" type="search" placeholder="Nummer oder Titel">`)}
      <div id="pj-assign-list" class="stack stack-sm" role="group" aria-label="Tickets ohne Projekt"></div>
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="submit" class="btn btn-primary" id="pj-assign-go">Zuordnen</button></div>
    </form>`);
  const list = overlay.querySelector("#pj-assign-list");
  const chosen = new Set();
  const load = async () => {
    const q = overlay.querySelector("#pj-assign-q").value.trim();
    let data;
    try { data = await api(`/api/projects/${p.id}/ticket-candidates${q ? `?q=${encodeURIComponent(q)}` : ""}`); } catch (err) { showFormError(overlay, err.message); return; }
    list.innerHTML = data.tickets.length
      ? data.tickets.map((t) => `<label class="check"><input type="checkbox" value="${t.id}" ${chosen.has(t.id) ? "checked" : ""}> <span>${escapeHtml(t.label)} · ${escapeHtml(t.title)} <span class="muted">(${escapeHtml(STATUS_LABELS[t.status] || t.status)})</span></span></label>`).join("")
      : `<p class="muted">Keine passenden Tickets ohne Projekt.</p>`;
    list.querySelectorAll("input[type=checkbox]").forEach((cb) => cb.addEventListener("change", () => { const id = Number(cb.value); if (cb.checked) chosen.add(id); else chosen.delete(id); }));
  };
  let timer = null;
  overlay.querySelector("#pj-assign-q").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 300); });
  await load();
  wireDialogForm(overlay, "#pj-assign-form", async () => {
    if (!chosen.size) { showFormError(overlay, "Bitte mindestens ein Ticket ankreuzen."); return; }
    const go = overlay.querySelector("#pj-assign-go");
    go.disabled = true;
    const failed = [];
    for (const id of chosen) {
      try { await api(`/api/tickets/${id}`, { method: "PATCH", body: { projectId: p.id } }); } catch (err) { failed.push(err.message); }
    }
    go.disabled = false;
    if (failed.length) { showFormError(overlay, `${failed.length} von ${chosen.size} Tickets konnten nicht zugeordnet werden: ${failed[0]}`); return; }
    overlay.remove();
    flash(`${chosen.size} Ticket${chosen.size === 1 ? "" : "s"} zugeordnet.`);
    render();
  });
}
