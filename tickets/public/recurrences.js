// Wiederkehrende Störungen und Problem-Tickets (Paket D2 wiederkehrend, 2026-10-01).
//
// Zwei Teile: reine HTML-Bausteine (ohne DOM, geprüft in test/recurrence-ui.test.js) und die
// Verdrahtung im Browser (Marker in der Ticketakte, Übersicht #/wiederkehrend). Die Verdrahtung
// nutzt die globalen Hilfen aus app.js (api, view, can, navigate, flash, openDialog,
// wireDialogForm, showFormError, loadCustomers, customersCache, customerOptionsHtml,
// resolveCustomerParam, fmtDate) — erst beim Aufruf, deshalb lädt die Datei vor app.js.
// Status steht immer als Wort da, nie nur als Farbe.
(function (root) {
  "use strict";

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const defaultFmt = (ms) => (ms ? new Date(ms).toLocaleDateString("de-DE") : "–");
  const fmtOf = (opts) => (opts && typeof opts.fmt === "function" ? opts.fmt : defaultFmt);
  const ticketHref = (id) => `#/tickets/${Number(id)}`;
  // „⋯“ des gemeinsamen Zeilenmenüs (shared/row-menu.js); ohne das Skript (Tests) leer.
  const menuButton = (label) => (root.stackRowMenu && typeof root.stackRowMenu.buttonHtml === "function" ? root.stackRowMenu.buttonHtml(label) : "");

  function countText(rec) {
    return rec.countText || `${rec.count}× in ${rec.windowDays} Tagen`;
  }
  // Problem-Ticket als Wort: offen / gelöst / –.
  function problemWord(rec) {
    if (!rec || !rec.problem) return "–";
    return rec.problem.word || rec.problemWord || "offen";
  }
  // Ein offenes Problem-Ticket, an dem noch nicht alle Vorfälle hängen (neue Vorfälle nach dem Anlegen).
  function hasLooseIncidents(rec) {
    return !!(rec && rec.problem && problemWord(rec) === "offen" && (rec.incidents || []).some((i) => i.parentId !== rec.problem.id));
  }
  function newestIncident(rec) {
    return (rec.incidents || []).reduce((best, i) => (!best || (i.createdAt || 0) > (best.createdAt || 0) ? i : best), null);
  }

  // --- Ticketakte: Marker -------------------------------------------------------------------------
  function markerHtml(rec, opts = {}) {
    if (!rec) return "";
    const fmt = fmtOf(opts);
    const incidents = (rec.incidents || []).map((i) => `<li class="link-item">
        <a href="${ticketHref(i.id)}" class="mono">${esc(i.label)}</a>
        <span class="link-title">${esc(i.title)}</span>
        <span class="muted">${esc(fmt(i.createdAt))} — ${esc(i.statusWord || i.status)}</span>
      </li>`).join("");
    const problem = rec.problem
      ? `<p class="m-0">Problem-Ticket <a href="${ticketHref(rec.problem.id)}">${esc(rec.problem.label)}</a> · <span class="badge${problemWord(rec) === "gelöst" ? " badge-ok" : " badge-info"}">${problemWord(rec) === "gelöst" ? "✓" : "●"} ${esc(problemWord(rec))}</span></p>`
      : "";
    const actions = opts.canEdit
      ? `<div class="toolbar no-print">
          ${rec.problem ? "" : `<button type="button" class="btn btn-secondary btn-sm" id="rec-problem-new">Problem-Ticket anlegen</button>
          <button type="button" class="btn btn-ghost btn-sm" id="rec-problem-add">Zu Problem hinzufügen</button>`}
          ${hasLooseIncidents(rec) ? `<button type="button" class="btn btn-secondary btn-sm" id="rec-problem-join">Neue Vorfälle an ${esc(rec.problem.label)} hängen</button>` : ""}
          <button type="button" class="btn btn-ghost btn-sm" id="rec-dismiss">Ignorieren</button>
        </div>`
      : "";
    return `<section class="card recurrence-card" data-fold="recurrence" aria-labelledby="h-rec" data-rec-id="${Number(rec.id)}">
      <div class="card-head"><h2 class="card-title" id="h-rec">Wiederkehrend (${esc(countText(rec))})</h2><span class="badge badge-warn">↻ ${esc(rec.kindWord || "")}</span></div>
      <p class="muted">Muster „${esc(rec.title)}“${rec.customerName ? ` bei ${esc(rec.customerName)}` : ""} · zuletzt ${esc(fmt(rec.lastAt))}</p>
      <ul class="link-list" aria-label="Vorfälle">${incidents}</ul>
      ${problem}
      ${actions}
      <div class="side-sub no-print">
        <h3 class="side-subtitle">Wissen</h3>
        <button type="button" class="btn btn-ghost btn-sm" id="rec-kb">Passenden Wissenseintrag prüfen</button>
        <ul class="kb-list" id="rec-kb-list" aria-live="polite"></ul>
      </div>
    </section>`;
  }

  // --- Ticketakte: Eltern-Chip am Einzelfall ------------------------------------------------------
  function parentHtml(t, opts = {}) {
    const p = t && t.parent;
    if (!p) return "";
    return `<p class="callout recurrence-parent">Einzelfall von Problem-Ticket
      <a class="chip" href="${ticketHref(p.id)}">${esc(p.label)} · ${esc(p.title)}</a>
      <span class="muted">— ${esc(p.statusWord || p.status)}</span>
      ${opts.canEdit ? `<button type="button" class="btn btn-ghost btn-sm no-print" id="rec-unlink">Vom Problem lösen</button>` : ""}
    </p>`;
  }

  // --- Ticketakte: Kinder-Tabelle am Problem-Ticket -----------------------------------------------
  function childrenHtml(t, opts = {}) {
    const list = (t && t.children) || [];
    if (!list.length) return "";
    const fmt = fmtOf(opts);
    const rows = list.map((c) => `<tr>
        <th scope="row"><a class="row-link mono ticket-number" href="${ticketHref(c.id)}">${esc(c.label)}</a></th>
        <td>${esc(c.title)}</td>
        <td>${esc(c.statusWord || c.status)}</td>
        <td class="cell-date">${esc(fmt(c.createdAt))}</td>
        <td class="row-menu-cell no-print">${menuButton(`Aktionen für ${c.label}`)}</td>
      </tr>`).join("");
    return `<section class="card recurrence-children" data-fold="children" aria-labelledby="h-children">
      <div class="card-head"><h2 class="card-title" id="h-children">Einzelfälle <span class="muted">(${list.length})</span></h2></div>
      <div class="table-wrap"><table class="data-table">
        <thead><tr><th scope="col">Ticket</th><th scope="col">Titel</th><th scope="col">Status</th><th scope="col">Angelegt</th><th scope="col" class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      <p class="hint">Beim Lösen dieses Problem-Tickets fragt der Service Desk, ob die offenen Einzelfälle mitgelöst werden.</p>
    </section>`;
  }

  // Rückfrage beim Lösen/Schließen des Problem-Tickets (stackDialog.confirm in app.js).
  function childrenQuestion(n, status) {
    const verb = status === "geschlossen" ? "mitschließen" : "mitlösen";
    const what = n === 1 ? "1 offenen Einzelfall" : `${n} offene Einzelfälle`;
    return `${what} ${verb}? Jeder bekommt die Lösung (den jüngsten Kommentar dieses Problem-Tickets) als interne Notiz; die Melder werden wie bei jedem Lösen benachrichtigt.`;
  }

  // --- Übersicht #/wiederkehrend ------------------------------------------------------------------
  function overviewRowHtml(rec, opts = {}) {
    const fmt = fmtOf(opts);
    const newest = newestIncident(rec);
    const word = problemWord(rec);
    const problem = rec.problem
      ? `<a href="${ticketHref(rec.problem.id)}">${esc(rec.problem.label)}</a> · ${esc(word)}`
      : "–";
    const name = newest ? `<a class="row-link" href="${ticketHref(newest.id)}">${esc(rec.title)}</a>` : esc(rec.title);
    const acts = [];
    if (opts.canEdit) {
      if (rec.dismissed) acts.push(`<button type="button" class="btn btn-ghost btn-sm" data-rec-restore="${Number(rec.id)}">Wieder anzeigen</button>`);
      else {
        if (!rec.problem) {
          acts.push(`<button type="button" class="btn btn-secondary btn-sm" data-rec-problem="${Number(rec.id)}">Problem-Ticket anlegen</button>`);
          acts.push(`<button type="button" class="btn btn-ghost btn-sm" data-rec-attach="${Number(rec.id)}" data-customer="${Number(rec.customerId)}">Zu Problem</button>`);
        } else if (hasLooseIncidents(rec)) {
          acts.push(`<button type="button" class="btn btn-secondary btn-sm" data-rec-join="${Number(rec.id)}">Neue Vorfälle anhängen</button>`);
        }
        acts.push(`<button type="button" class="btn btn-ghost btn-sm" data-rec-dismiss="${Number(rec.id)}">Ignorieren</button>`);
      }
    }
    // Aktionen als Einträge des Zeilenmenüs (Playbook 7a): die Knöpfe liegen verborgen in
    // data-row-actions, Rechtsklick und „⋯“ machen daraus Menüeinträge.
    return `<tr data-row-menu="" data-rec-row="${Number(rec.id)}">
      <th scope="row">${name}<div class="muted small">${esc(rec.kindWord || "")}${rec.dismissed ? ` · ignoriert${rec.dismissReason ? `: ${esc(rec.dismissReason)}` : ""}` : ""}</div></th>
      <td>${esc(rec.customerName || "")}</td>
      <td>${esc(countText(rec))}</td>
      <td>${esc(fmt(rec.lastAt))}</td>
      <td>${problem}</td>
      <td class="row-menu-cell no-print">${menuButton(`Aktionen für ${rec.title}`)}<div data-row-actions hidden>${acts.join("")}</div></td>
    </tr>`;
  }
  function overviewTableHtml(items, opts = {}) {
    if (!items || !items.length) {
      return `<div class="empty-state"><h2>Keine wiederkehrenden Störungen</h2><p>Erkannt wird derselbe Alarm 3× in 30 Tagen und eine ähnliche Anfrage eines Kunden (gleiche Kategorie) 3× in 60 Tagen.</p></div>`;
    }
    return `<div class="table-wrap"><table class="data-table">
      <thead><tr><th scope="col">Muster</th><th scope="col">Kunde</th><th scope="col">Anzahl</th><th scope="col">Zuletzt</th><th scope="col">Problem-Ticket</th><th scope="col" class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
      <tbody>${items.map((r) => overviewRowHtml(r, opts)).join("")}</tbody>
    </table></div>`;
  }

  // --- Browser: Aktionen ---------------------------------------------------------------------------
  /* global api, view, can, navigate, flash, openDialog, wireDialogForm, loadCustomers, customersCache, customerOptionsHtml, resolveCustomerParam, fmtDate */

  async function createProblem(rec, after) {
    const title = await root.stackDialog.prompt("Titel des Problem-Tickets. Die Vorfälle des Musters werden seine Einzelfälle.", { title: "Problem-Ticket anlegen", value: `Problem: ${rec.title}`.slice(0, 200), confirmLabel: "Anlegen" });
    if (title == null) return;
    try {
      const r = await api(`/api/recurrences/${rec.id}/problem`, { method: "POST", body: { title } });
      flash(`${r.label} angelegt, ${r.attached} ${r.attached === 1 ? "Einzelfall" : "Einzelfälle"} verknüpft${r.skipped ? ` (${r.skipped} hingen schon an einem anderen Problem-Ticket)` : ""}.`);
      navigate(`#/tickets/${r.id}`);
    } catch (err) {
      root.stackDialog.error(err.message);
      if (after) after();
    }
  }

  async function attachToProblem(rec, after) {
    let choices;
    try {
      choices = (await api(`/api/problems?customerId=${encodeURIComponent(rec.customerId)}`)).items;
    } catch (err) {
      root.stackDialog.error(err.message);
      return;
    }
    if (!choices.length) {
      root.stackDialog.notice(`Für ${rec.customerName || "diesen Kunden"} gibt es kein offenes Problem-Ticket. Lege eines über „Problem-Ticket anlegen“ an.`);
      return;
    }
    const overlay = openDialog(`
      <h2>Zu Problem-Ticket hinzufügen</h2>
      <form id="rec-attach-form" class="stack" novalidate data-search-selects>
        <div class="field">
          <label for="rec-attach-select">Offenes Problem-Ticket von ${esc(rec.customerName || "diesem Kunden")}</label>
          <select id="rec-attach-select" required>${choices.map((c) => `<option value="${Number(c.id)}">${esc(c.label)} · ${esc(c.title)} (${esc(c.statusWord)})</option>`).join("")}</select>
          <span class="hint">Die ${(rec.incidents || []).length} Vorfälle des Musters werden Einzelfälle dieses Problem-Tickets.</span>
        </div>
        <p class="field-error form-error" hidden></p>
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button>
          <button type="submit" class="btn btn-primary">Hinzufügen</button>
        </div>
      </form>`);
    wireDialogForm(overlay, "#rec-attach-form", async () => {
      const problemId = Number(overlay.querySelector("#rec-attach-select").value);
      const r = await api(`/api/recurrences/${rec.id}/attach`, { method: "POST", body: { problemId } });
      overlay.remove();
      flash(`${r.attached} ${r.attached === 1 ? "Einzelfall" : "Einzelfälle"} an ${r.label} gehängt.`);
      if (after) after();
    });
  }

  // Neue Vorfälle an das schon vorhandene, offene Problem-Ticket des Musters hängen.
  async function joinProblem(rec, after) {
    try {
      const r = await api(`/api/recurrences/${rec.id}/attach`, { method: "POST", body: { problemId: rec.problem.id } });
      flash(`${r.attached} ${r.attached === 1 ? "Vorfall" : "Vorfälle"} an ${r.label} gehängt.`);
      if (after) after();
    } catch (err) {
      root.stackDialog.error(err.message);
    }
  }

  async function dismissPattern(rec, after) {
    const reason = await root.stackDialog.prompt("Warum ist dieses Muster kein Problem? Der Grund steht in der Übersicht unter „Ignorierte zeigen“.", { title: "Muster ignorieren", value: "", confirmLabel: "Ignorieren" });
    if (reason == null) return;
    try {
      await api(`/api/recurrences/${rec.id}/dismiss`, { method: "POST", body: { reason } });
      flash("Muster wird ignoriert.");
      if (after) after();
    } catch (err) {
      root.stackDialog.error(err.message);
    }
  }

  async function loadKnowledge(rec, list) {
    list.innerHTML = `<li class="muted">Wird gesucht …</li>`;
    try {
      const r = await api(`/api/recurrences/${rec.id}/knowledge`);
      if (!r.available) { list.innerHTML = `<li class="muted">Die Wissensdatenbank ist gerade nicht erreichbar.</li>`; return; }
      list.innerHTML = r.items.length
        ? r.items.map((k) => `<li>${k.url ? `<a href="${esc(k.url)}">${esc(k.title)}</a>` : esc(k.title)}</li>`).join("")
        : `<li class="muted">Kein passender Eintrag zu „${esc(r.query)}“. Nach der Lösung lohnt sich ein Eintrag (Hilfen → „Aus Ticket dokumentieren“).</li>`;
    } catch (err) {
      list.innerHTML = `<li class="muted">Suche fehlgeschlagen: ${esc(err.message)}</li>`;
    }
  }

  // Marker, Eltern-Chip und Kinder-Tabelle der Akte verdrahten. rerender: Akte neu laden.
  function wireTicket(t, { rerender } = {}) {
    const rec = t.recurrence;
    if (rec) {
      document.getElementById("rec-problem-new")?.addEventListener("click", () => createProblem(rec, rerender));
      document.getElementById("rec-problem-add")?.addEventListener("click", () => attachToProblem(rec, rerender));
      document.getElementById("rec-problem-join")?.addEventListener("click", () => joinProblem(rec, rerender));
      document.getElementById("rec-dismiss")?.addEventListener("click", () => dismissPattern(rec, rerender));
      const kb = document.getElementById("rec-kb");
      const list = document.getElementById("rec-kb-list");
      if (kb && list) kb.addEventListener("click", () => loadKnowledge(rec, list));
    }
    document.getElementById("rec-unlink")?.addEventListener("click", async () => {
      const ok = await root.stackDialog.confirm(`${t.label} vom Problem-Ticket ${t.parent.label} lösen? Es bleibt ein normales Ticket.`, { title: "Vom Problem lösen", confirmLabel: "Lösen", danger: false });
      if (!ok) return;
      try {
        await api(`/api/tickets/${t.id}/parent`, { method: "PUT", body: { parentId: null } });
        flash(`${t.label} ist kein Einzelfall mehr.`);
        if (rerender) rerender();
      } catch (err) {
        root.stackDialog.error(err.message);
      }
    });
  }

  // --- Browser: Übersicht ---------------------------------------------------------------------------
  let filter = { customerId: "", kind: "", dismissed: false };
  async function renderPage(query) {
    const params = new URLSearchParams(query || "");
    await loadCustomers();
    const fromLink = await resolveCustomerParam(params.get("customer"));
    if (fromLink) filter.customerId = String(fromLink);
    const focusId = Number(params.get("id")) || null;
    const canEdit = can("tickets.bearbeiten");
    view.innerHTML = `
      <form class="list-toolbar" role="search" aria-label="Wiederkehrende Störungen filtern" id="rec-filter">
        <div class="list-toolbar-filters">
          <label class="sr-only" for="rec-f-customer">Kunde</label>
          <select id="rec-f-customer" data-search>${customerOptionsHtml(filter.customerId, { empty: "Alle Kunden" })}</select>
          <label class="sr-only" for="rec-f-kind">Art</label>
          <select id="rec-f-kind">
            <option value="">Alle Arten</option>
            <option value="alarm"${filter.kind === "alarm" ? " selected" : ""}>Alarm wiederholt</option>
            <option value="anfrage"${filter.kind === "anfrage" ? " selected" : ""}>Anfrage wiederholt</option>
          </select>
          <label class="check"><input type="checkbox" id="rec-f-dismissed"${filter.dismissed ? " checked" : ""}> Ignorierte zeigen</label>
        </div>
      </form>
      <section class="card" aria-labelledby="h-rec-list">
        <h2 class="card-title" id="h-rec-list">Wiederkehrende Störungen</h2>
        <p class="muted">Derselbe Alarm 3× in 30 Tagen oder eine ähnliche Anfrage desselben Kunden (gleiche Kategorie) 3× in 60 Tagen. Ein Problem-Ticket bündelt die Vorfälle als Einzelfälle; wer es löst, kann sie mitlösen.</p>
        <div id="rec-list"><p class="muted">Wird geladen …</p></div>
      </section>`;
    const box = document.getElementById("rec-list");
    async function load() {
      const qs = new URLSearchParams();
      if (filter.customerId) qs.set("customerId", filter.customerId);
      if (filter.kind) qs.set("kind", filter.kind);
      if (filter.dismissed) qs.set("dismissed", "1");
      let items;
      try {
        items = (await api(`/api/recurrences?${qs}`)).items;
      } catch (err) {
        box.innerHTML = `<p class="field-error">Liste konnte nicht geladen werden: ${esc(err.message)}</p>`;
        return;
      }
      box.innerHTML = overviewTableHtml(items, { canEdit, fmt: fmtDate });
      const byId = new Map(items.map((r) => [String(r.id), r]));
      box.querySelectorAll("[data-rec-problem]").forEach((b) => b.addEventListener("click", () => createProblem(byId.get(b.dataset.recProblem), load)));
      box.querySelectorAll("[data-rec-attach]").forEach((b) => b.addEventListener("click", () => attachToProblem(byId.get(b.dataset.recAttach), load)));
      box.querySelectorAll("[data-rec-join]").forEach((b) => b.addEventListener("click", () => joinProblem(byId.get(b.dataset.recJoin), load)));
      box.querySelectorAll("[data-rec-dismiss]").forEach((b) => b.addEventListener("click", () => dismissPattern(byId.get(b.dataset.recDismiss), load)));
      box.querySelectorAll("[data-rec-restore]").forEach((b) => b.addEventListener("click", async () => {
        try {
          await api(`/api/recurrences/${b.dataset.recRestore}/dismiss`, { method: "DELETE" });
          flash("Muster wird wieder angezeigt.");
          load();
        } catch (err) {
          root.stackDialog.error(err.message);
        }
      }));
      // Aus der Attention („Muster ansehen“): die Zeile in Sicht bringen und den Fokus auf ihren Link.
      if (focusId) {
        const row = box.querySelector(`[data-rec-row="${focusId}"]`);
        if (row) {
          row.setAttribute("aria-current", "true");
          row.scrollIntoView({ block: "center" });
          row.querySelector(".row-link")?.focus();
        }
      }
    }
    document.getElementById("rec-f-customer").addEventListener("change", (e) => { filter.customerId = e.target.value; load(); });
    document.getElementById("rec-f-kind").addEventListener("change", (e) => { filter.kind = e.target.value; load(); });
    document.getElementById("rec-f-dismissed").addEventListener("change", (e) => { filter.dismissed = e.target.checked; load(); });
    document.getElementById("rec-filter").addEventListener("submit", (e) => e.preventDefault());
    await load();
  }

  const api_ = { countText, problemWord, hasLooseIncidents, markerHtml, parentHtml, childrenHtml, childrenQuestion, overviewRowHtml, overviewTableHtml, wireTicket, renderPage };
  if (typeof module !== "undefined" && module.exports) module.exports = api_;
  else root.ticketsRecurrence = api_;
})(typeof window !== "undefined" ? window : globalThis);
