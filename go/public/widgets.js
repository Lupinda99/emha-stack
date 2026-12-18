// Reusable UI blocks shared by the overview and every carrier-detail view: the range/bots picker,
// the full stats widget grid, and the paginated hits table with expandable rows.
(function () {
  const esc = (s) => window.go.escapeHtml(s);
  const C = window.goCharts;

  function rangePicker() {
    const g = window.go;
    const opts = [["7d", "7 Tage"], ["30d", "30 Tage"], ["90d", "90 Tage"], ["all", "Alles"]];
    return `<div class="range-picker">
      ${opts.map(([v, l]) => `<button type="button" class="range-btn ${g._range === v ? "active" : ""}" data-range="${v}">${l}</button>`).join("")}
      <label class="bots-toggle"><input type="checkbox" id="bots-toggle" ${g._bots ? "checked" : ""}> Bots/Scanner einblenden</label>
    </div>`;
  }

  // Wire a range picker inside `container`; calls onChange() after updating window.go state.
  function wireRangePicker(container, onChange) {
    container.querySelectorAll(".range-btn").forEach((b) =>
      b.addEventListener("click", () => {
        window.go._range = b.dataset.range;
        onChange();
      })
    );
    const bt = container.querySelector("#bots-toggle");
    if (bt) bt.addEventListener("change", () => {
      window.go._bots = bt.checked;
      onChange();
    });
  }

  function statsWidgets(stats) {
    const t = stats.totals;
    const tiles = `
      <div class="stat-grid">
        <div class="stat-tile${Number(t.hits) ? "" : " is-quiet"}"><div class="stat-num">${window.go.fmtNum(t.hits)}</div><div class="muted">Treffer</div></div>
        <div class="stat-tile${Number(t.unique_visitors) ? "" : " is-quiet"}"><div class="stat-num">${window.go.fmtNum(t.unique_visitors)}</div><div class="muted">Eindeutige Besucher</div></div>
        <div class="stat-tile${Number(t.conversions) ? "" : " is-quiet"}"><div class="stat-num">${window.go.fmtNum(t.conversions)}</div><div class="muted">Conversions</div></div>
        <div class="stat-tile${Number(t.bot_count) ? "" : " is-quiet"}"><div class="stat-num">${window.go.fmtNum(t.bot_count)}</div><div class="muted">Bots/Scanner (gefiltert)</div></div>
      </div>`;
    const cols = [
      ["Länder", stats.by_country], ["Städte", stats.by_city], ["Referrer", stats.by_referrer_host],
      ["Browser", stats.by_browser], ["Betriebssystem", stats.by_os], ["Gerät", stats.by_device_type],
      ["Mail-Client", stats.by_email_client], ["Netz-Typ", stats.by_ip_type],
    ];
    const colHtml = cols.map(([title, rows]) => `<div><h3>${title}</h3>${C.barList(rows)}</div>`).join("");
    // Übersicht straffen (Design-Runde 2, Paket d2-klein): Verlauf/Heatmap und die acht
    // Aufschlüsselungs-Spalten waren immer ausgeklappt -- auf der Kampagnen-Übersicht kamen so vier
    // Bildschirmlängen zusammen, bevor "Top-Träger"/"Zuletzt" überhaupt sichtbar waren. Jetzt zwei
    // Unterabschnitte in der Karte (Playbook Abschnitt 2), zu -- die Zahlen oben und Top-Träger/
    // Zuletzt darunter bleiben sofort sichtbar, Details einen Klick entfernt.
    return `
      ${tiles}
      <details class="fold">
        <summary>Verlauf <span class="fold-count">${stats.range.bucket === "hour" ? "stündlich" : "täglich"} · Aktivität nach Wochentag &amp; Stunde</span></summary>
        <div class="fold-body">
          <div class="chart-wrap">${C.svgLine(stats.series.map((s) => ({ count: s.count })))}</div>
          ${C.heatmap(stats.heatmap)}
        </div>
      </details>
      <details class="fold">
        <summary>Aufschlüsselung <span class="fold-count">Land, Stadt, Referrer, Browser, Betriebssystem, Gerät, Mail-Client, Netz-Typ</span></summary>
        <div class="fold-body"><div class="stat-columns">${colHtml}</div></div>
      </details>`;
  }

  const LABELS = { carrier_type: "Typ", event: "Ereignis", occurred_at: "Zeit", ip: "IP", ip_org: "Provider", ip_type: "Netz-Typ", ip_asn: "ASN", country: "Land", region: "Region", city: "Stadt", timezone: "Zeitzone", referrer_host: "Referrer", browser: "Browser", browser_version: "Browser-Version", os: "OS", os_version: "OS-Version", device_type: "Gerät", device_vendor: "Hersteller", device_model: "Modell", email_client: "Mail-Client", language: "Sprache", bot_reason: "Bot-Grund", page_url: "Seite", page_title: "Titel" };

  function hitRow(h) {
    const flags = [];
    if (h.is_bot) flags.push(window.go.badge(h.bot_reason || "Bot", "bot"));
    if (h.proxied) flags.push(window.go.badge("proxy", "proxied"));
    // Die Zeit ist der Zeilen-Link (Playbook 7a): ein Knopf, der die Details aufklappt — die ganze
    // Zeile bleibt über .row-link::after klickbar, ohne Zuhörer auf <tr>.
    const cells = [
      `<button type="button" class="row-link hit-toggle" aria-expanded="false">${window.go.formatDate(h.occurred_at)}</button>`, esc(h.event), esc(h.country || "—") + (h.city ? " · " + esc(h.city) : ""),
      esc(h.ip || "—"), esc(h.ip_org || "—"), esc([h.os, h.browser].filter(Boolean).join(" · ") || "—"), esc(h.email_client || "—"),
      esc(h.recipient_id ? "#" + h.recipient_id : "—"), flags.join(" ") || "—",
    ];
    return `<tr class="hit-row" data-id="${h.id}"><td>${cells.join("</td><td>")}</td></tr>`;
  }

  function hitsTable(data, onPage) {
    const g = window.go;
    const rows = data.items.map(hitRow).join("");
    const pages = Math.ceil(data.total / data.per_page);
    const html = `
      <div class="hits-toolbar">
        <span class="muted">${window.go.fmtNum(data.total)} Treffer</span>
        <a class="btn btn-ghost" id="csv-btn" data-perm="go.statistiken" href="#">CSV exportieren</a>
      </div>
      <div class="table-scroll"><table class="data-table hits-table">
        <caption class="sr-only">Treffer</caption>
        <thead><tr><th scope="col">Zeit</th><th scope="col">Ereignis</th><th scope="col">Ort</th><th scope="col">IP</th><th scope="col">Provider</th><th scope="col">Gerät</th><th scope="col">Mail</th><th scope="col">Empf.</th><th scope="col">Flags</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="9" class="muted">Keine Treffer.</td></tr>`}</tbody>
      </table></div>
      ${pages > 1 ? `<div class="pager">${Array.from({ length: pages }, (_, i) => `<button type="button" class="page-btn ${i + 1 === data.page ? "active" : ""}" data-page="${i + 1}">${i + 1}</button>`).join("")}</div>` : ""}`;
    return html;
  }

  // Attach expand-on-click to hit rows within `root`, fetching full detail lazily.
  function wireHitRows(root) {
    root.querySelectorAll(".hit-row .hit-toggle").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const tr = btn.closest("tr");
        const next = tr.nextElementSibling;
        if (next && next.classList.contains("hit-expand")) {
          next.remove();
          btn.setAttribute("aria-expanded", "false");
          return;
        }
        btn.setAttribute("aria-expanded", "true");
        const { item } = await window.go.api("GET", `/api/hits/${tr.dataset.id}`);
        const kv = Object.keys(LABELS)
          .filter((k) => item[k] != null && item[k] !== "")
          .map((k) => `<div><span class="muted">${LABELS[k]}:</span> ${esc(item[k])}</div>`)
          .join("");
        const client = item.client ? `<div class="kv-block"><strong>Client</strong>${Object.entries(item.client).map(([k, v]) => `<div><span class="muted">${esc(k)}:</span> ${esc(Array.isArray(v) ? v.join(", ") : v)}</div>`).join("")}</div>` : "";
        const eng = item.engagement ? `<div class="kv-block"><strong>Engagement</strong>${Object.entries(item.engagement).map(([k, v]) => `<div><span class="muted">${esc(k)}:</span> ${esc(v)}</div>`).join("")}</div>` : "";
        const gps = item.gps_lat ? `<div class="kv-block"><strong>Standort</strong><div><a href="https://www.openstreetmap.org/?mlat=${item.gps_lat}&mlon=${item.gps_lng}#map=16/${item.gps_lat}/${item.gps_lng}" target="_blank" rel="noopener">${item.gps_lat.toFixed(5)}, ${item.gps_lng.toFixed(5)}</a> (±${Math.round(item.gps_accuracy_m || 0)} m)</div></div>` : "";
        const exp = document.createElement("tr");
        exp.className = "hit-expand";
        exp.innerHTML = `<td colspan="9"><div class="hit-detail">${kv}${client}${eng}${gps}${item.visitor_id ? `<div><a href="#/visitor/${item.visitor_id}">Alle Treffer dieses Besuchers →</a></div>` : ""}</div></td>`;
        tr.after(exp);
      })
    );
  }

  window.goWidgets = { rangePicker, wireRangePicker, statsWidgets, hitsTable, wireHitRows };
})();
