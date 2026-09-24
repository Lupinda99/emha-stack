// RMM-Monatsbericht (Ausbau-Playbook 2026-09-24, Paket E): Monat wählen, PDF herunterladen — am
// Compliance-Bericht eines Kunden (Mehr-Menü, siehe rmm-software-ui.js) und gesammelt für alle
// Kunden als ZIP (#/rmm/monatsberichte, verlinkt aus dem Mehr-Menü der Startansicht).
//
// Geladen nach rmm-tools-ui.js (rmmDialog) und app.js (api, escapeHtml, setHeaderPath, view,
// loadingHtml).
"use strict";

// Vormonat als Vorgabe (Auftrag) — in der Zeitzone des Browsers berechnet; die endgültige Prüfung
// (Format, nicht in der Zukunft) macht ohnehin der Server.
function rmmDefaultReportMonth() {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// Kleiner Dialog mit genau einem Monatsfeld. Liefert "JJJJ-MM" oder null (Abbrechen).
function rmmChooseReportMonth(title) {
  const def = rmmDefaultReportMonth();
  return rmmDialog(`
    <h2>${escapeHtml(title)}</h2>
    <form id="rmm-report-month-form" class="stack">
      <div class="field">
        <label for="rmm-report-month">Monat</label>
        <input id="rmm-report-month" type="month" required value="${def}" max="${def}">
      </div>
      <div class="cluster">
        <button type="submit" class="btn btn-primary">Herunterladen</button>
        <button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button>
      </div>
    </form>`, "rmm-report-month-form", (form) => {
    const v = form.querySelector("#rmm-report-month").value;
    return /^\d{4}-\d{2}$/.test(v) ? v : undefined;
  });
}

async function openMonthlyReportDialog(customerId, customerName) {
  const month = await rmmChooseReportMonth(`Monatsbericht — ${customerName}`);
  if (!month) return;
  // Echter Download (Content-Disposition: attachment vom Server), keine Navigation weg von der Seite.
  window.location.href = `/api/customers/${customerId}/rmm-monthly-report?month=${encodeURIComponent(month)}`;
}

// --- RMM-Monatsberichte über alle Kunden (#/rmm/monatsberichte) -------------------------------

async function renderRmmMonthlyReports() {
  view.innerHTML = loadingHtml("Lädt Kunden …");
  const o = await api("/api/rmm/overview");
  setHeaderPath("RMM-Monatsberichte");
  const def = rmmDefaultReportMonth();
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a></div><h1>Monatsberichte</h1>
        <p class="muted" style="margin:0;">Geräte, Patchstand, Alarme und Speicherplatz je Kunde — als PDF, oder für alle Kunden gesammelt als ZIP.</p></div>
    </div>
    <section class="card">
      <form id="rmm-monthly-zip-form" class="field-row" method="get" action="/api/rmm/monthly-reports.zip" style="align-items:flex-end;">
        <div class="field" style="max-width:220px;">
          <label for="rmm-monthly-zip-month">Monat</label>
          <input id="rmm-monthly-zip-month" name="month" type="month" required value="${def}" max="${def}">
        </div>
        <button type="submit" class="btn btn-primary">Alle als ZIP</button>
      </form>
    </section>
    <section class="card" style="margin-top:var(--space-4);">
      <div class="table-wrap"><table class="data-table">
        <caption class="sr-only">Kunden mit Agenten</caption>
        <thead><tr><th scope="col">Kunde</th><th scope="col">Agenten</th><th scope="col">Einzelbericht</th></tr></thead>
        <tbody>${o.customers.length ? o.customers.map((c) => `<tr>
          <th scope="row" data-label="Kunde"><a href="#/kunden/${c.id}/bericht">${escapeHtml(c.name)}</a></th>
          <td data-label="Agenten">${c.agents}</td>
          <td data-label="Einzelbericht"><button type="button" class="btn btn-ghost btn-sm" data-report="${c.id}" data-name="${escapeHtml(c.name)}">Monatsbericht</button></td>
        </tr>`).join("") : `<tr><td colspan="3" class="muted">Noch kein Kunde mit Agent.</td></tr>`}</tbody>
      </table></div>
    </section>`;
  view.querySelectorAll("[data-report]").forEach((btn) => {
    btn.addEventListener("click", () => openMonthlyReportDialog(btn.dataset.report, btn.dataset.name));
  });
}
