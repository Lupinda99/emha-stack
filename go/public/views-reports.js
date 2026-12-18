// Berichte je Kampagne und je Kunde (Tiefe-Paket lookup-go-tiefe, G-5).
//   #/report?campaign=<id>    #/report?customer=<zentrale Kennung>
// Zeitraum wie überall (Bereichswähler), CSV vom Server, PDF über den Druckdialog: die Druckansicht
// trägt oben links das Logo des IT-Betriebs und rechts das des Kunden (shared/print-brand.js).
(function () {
  const g = window.go;
  const esc = g.escapeHtml;
  const W = window.goWidgets;
  const C = window.goCharts;

  function table(head, rows) {
    return `<div class="table-wrap"><table class="data-table"><thead><tr>${head.map((h, i) => `<th scope="col"${i ? ' class="num"' : ""}>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows
      .map((r) => `<tr>${r.map((c, i) => (i ? `<td class="num">${c}</td>` : `<td>${c}</td>`)).join("")}</tr>`)
      .join("")}</tbody></table></div>`;
  }

  function reportHtml(data) {
    const r = data.report;
    const t = r.totals;
    const tiles = `
      <div class="stat-grid">
        <div class="stat-tile${Number(t.hits) ? "" : " is-quiet"}"><div class="stat-num">${g.fmtNum(t.hits)}</div><div class="muted">Treffer</div></div>
        <div class="stat-tile${Number(t.unique_visitors) ? "" : " is-quiet"}"><div class="stat-num">${g.fmtNum(t.unique_visitors)}</div><div class="muted">Eindeutige Besucher</div></div>
        <div class="stat-tile${Number(t.conversions) ? "" : " is-quiet"}"><div class="stat-num">${g.fmtNum(t.conversions)}</div><div class="muted">Conversions${t.conversion_value ? ` · Wert ${g.fmtNum(t.conversion_value)}` : ""}</div></div>
        <div class="stat-tile${Number(t.carriers) ? "" : " is-quiet"}"><div class="stat-num">${g.fmtNum(t.carriers)}</div><div class="muted">Träger</div></div>
      </div>`;
    const events = table(["Ereignis", "Anzahl"], r.events.map((e) => [esc(e.label), g.fmtNum(e.count)]));
    const carriers = r.carriers.length
      ? table(
          ["Träger", "Treffer", "Eindeutig", "Conversions"],
          r.carriers.map((c) => [`${esc(c.type_label)} · <a href="#/${esc(c.carrier_type)}/${esc(c.carrier_id)}">${esc(c.name || "—")}</a>`, g.fmtNum(c.hits), g.fmtNum(c.unique_visitors), g.fmtNum(c.conversions)])
        )
      : `<div class="empty-state"><h2>Keine Träger</h2><p>Diesem Bereich sind noch keine Links, Pixel, Bilder, Dateien oder Websites zugeordnet.</p></div>`;
    const cols = [["Gerät", r.by_device_type], ["Land", r.by_country], ["Betriebssystem", r.by_os], ["Browser", r.by_browser]]
      .map(([title, rows]) => `<div><h3>${title}</h3>${rows.length ? C.barList(rows) : `<p class="muted">Keine Daten</p>`}</div>`)
      .join("");
    return `
      <p class="muted report-meta">${esc(data.scope.type === "campaign" ? "Kampagne" : "Kunde")}: <strong>${esc(data.scope.name)}</strong>${
      data.scope.type === "campaign" && data.scope.customer ? ` · Kunde ${esc(data.scope.customer.name || "")}` : ""
    } · Zeitraum ${esc(data.range.text)} · erstellt ${esc(new Date().toLocaleString("de-DE"))}</p>
      ${tiles}
      <h3>Ereignisse</h3>${events}
      <h3>Verlauf (täglich)</h3>
      <div class="chart-wrap">${r.series.length ? C.svgLine(r.series.map((s) => ({ count: s.count }))) : `<p class="muted">Keine Treffer im Zeitraum.</p>`}</div>
      <h3>Je Träger</h3>${carriers}
      <div class="stat-columns">${cols}</div>`;
  }

  window.renderReport = async function (params) {
    const campaign = params.get("campaign");
    const customer = params.get("customer");
    const scopeQuery = campaign ? `campaign_id=${encodeURIComponent(campaign)}` : `customer_central_id=${encodeURIComponent(customer || "")}`;
    const back = campaign ? `<a href="#/campaign/${esc(campaign)}" class="btn btn-ghost back-link no-print">← Kampagne</a>` : `<a href="#/campaigns?customer=${esc(customer || "")}" class="btn btn-ghost back-link no-print">← Kampagnen des Kunden</a>`;
    g.view.innerHTML = `${g.pageHead("Bericht", {
      crumb: "Kampagnen",
      actions: `<a class="btn btn-secondary no-print" id="csv-link" href="#" data-perm="go.statistiken">CSV herunterladen</a><button type="button" class="btn btn-primary no-print" id="print-btn">Drucken / PDF</button>`,
    })}<div class="card report-card">${back}<div id="range-slot" class="no-print"></div><div id="report-body">${stackText.loadingHtml()}</div></div>`;
    const rangeSlot = document.getElementById("range-slot");
    rangeSlot.innerHTML = W.rangePicker();
    const csvLink = document.getElementById("csv-link");
    const load = async () => {
      const q = `${scopeQuery}&${g.rangeQuery()}`;
      csvLink.href = `/api/reports.csv?${q}`;
      const body = document.getElementById("report-body");
      try {
        const data = await g.api("GET", `/api/reports?${q}`);
        body.innerHTML = reportHtml(data);
        document.title = `Bericht ${data.scope.name}`;
        if (window.stackPrintBrand) window.stackPrintBrand.setCustomer(data.scope.customer ? data.scope.customer.id : null);
      } catch (e) {
        body.innerHTML = `<p class="field-error">${esc(e.message)}</p>`;
      }
    };
    // Nach jedem Wechsel den Wähler neu zeichnen, damit der aktive Zeitraum markiert ist.
    const wire = () =>
      W.wireRangePicker(rangeSlot, () => {
        rangeSlot.innerHTML = W.rangePicker();
        wire();
        load();
      });
    wire();
    document.getElementById("print-btn").addEventListener("click", () => window.print());
    await load();
  };
})();
