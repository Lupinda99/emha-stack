// Berichte & Nachweise (Tiefe-Runde portal-inhalte): freigegebene Monatsberichte (tickets) und
// Wartungsnachweise (runbooks). Nur für Kontakte mit Zugang „alle Tickets“ -- das prüfen tickets
// und runbooks selbst; ein Kontakt mit „eigene Vorgänge“ bekommt leere Listen.
"use strict";
(function () {
  const C = window.portalCommon;
  const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

  function monthLabel(key) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(key || ""));
    return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(key || "");
  }

  function downloadCell(href, label) {
    const td = C.el("td", { className: "num" });
    td.appendChild(C.el("a", { className: "btn btn-ghost btn-sm", href }, label));
    return td;
  }

  async function load() {
    const r = await C.api("GET", "/api/berichte");
    document.getElementById("loading").hidden = true;
    if (!r.ok) {
      window.stackDialog.error(r.error);
      return;
    }
    const reports = r.data.reports || [];
    const nachweise = r.data.nachweise || [];
    const reportsEl = document.getElementById("reports");
    for (const rep of reports) {
      const tr = C.el("tr");
      tr.appendChild(C.el("td", {}, monthLabel(rep.month)));
      tr.appendChild(C.el("td", {}, C.formatDate(rep.releasedAt)));
      tr.appendChild(downloadCell(`/api/berichte/monat/${encodeURIComponent(rep.ref)}`, "PDF"));
      reportsEl.appendChild(tr);
    }
    const nachweiseEl = document.getElementById("nachweise");
    for (const n of nachweise) {
      const tr = C.el("tr");
      const name = C.el("td");
      name.appendChild(C.el("a", { className: "row-link", href: `/nachweis.html?ref=${encodeURIComponent(n.ref)}` }, n.title));
      const sub = [n.deviceName, n.templateName].filter(Boolean).join(" · ");
      if (sub) name.appendChild(C.el("div", { className: "muted" }, sub));
      tr.appendChild(name);
      tr.appendChild(C.el("td", {}, C.formatDate(n.completedAt)));
      tr.appendChild(downloadCell(`/api/wartung/${encodeURIComponent(n.ref)}/pdf`, "PDF"));
      nachweiseEl.appendChild(tr);
    }
    C.cardTable(reportsEl.closest("table"), { title: "Monat" });
    C.cardTable(nachweiseEl.closest("table"), { title: "Wartung" });
    document.getElementById("reports-empty").hidden = reports.length > 0;
    document.getElementById("nachweise-empty").hidden = nachweise.length > 0;
    document.getElementById("reports-section").hidden = false;
    document.getElementById("nachweise-section").hidden = false;
    document.getElementById("partial").hidden = !r.data.partial;
  }

  C.requireMe().then((me) => {
    if (me) load();
  });
})();
