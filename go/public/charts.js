// Pure inline-SVG charts, theme-colored via CSS vars. No external library (CSP + the app's
// one-color house style). Each returns an HTML string.
(function () {
  const esc = (s) => window.go.escapeHtml(s);

  function svgLine(points, { width = 640, height = 120 } = {}) {
    if (!points || points.length === 0) return `<p class="muted">Keine Daten.</p>`;
    const max = Math.max(1, ...points.map((p) => p.count));
    const n = points.length;
    const stepX = n > 1 ? width / (n - 1) : 0;
    const y = (v) => height - 6 - (v / max) * (height - 16);
    const coords = points.map((p, i) => `${(i * stepX).toFixed(1)},${y(p.count).toFixed(1)}`);
    const line = coords.join(" ");
    const area = `0,${height} ${line} ${((n - 1) * stepX).toFixed(1)},${height}`;
    return `<svg class="line-chart" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="Verlauf">
      <polygon points="${area}" fill="var(--accent-wash)" stroke="none"></polygon>
      <polyline points="${line}" fill="none" stroke="var(--accent-solid)" stroke-width="2" vector-effect="non-scaling-stroke"></polyline>
    </svg>`;
  }

  function barList(rows, { labelKey = "label", valueKey = "count" } = {}) {
    if (!rows || rows.length === 0) return `<p class="muted">Keine Daten.</p>`;
    const max = Math.max(1, ...rows.map((r) => r[valueKey]));
    return rows
      .map(
        (r) => `<div class="stat-row"><span class="bar-cell"><span class="bar-fill" style="width:${Math.round((r[valueKey] / max) * 100)}%"></span><span class="bar-label">${esc(r[labelKey])}</span></span><span>${window.go.fmtNum(r[valueKey])}</span></div>`
      )
      .join("");
  }

  // 7×24 weekday×hour heatmap. matrix = [{dow, hour, count}] (dow 0=Sunday from Postgres).
  function heatmap(matrix) {
    if (!matrix || matrix.length === 0) return `<p class="muted">Keine Daten.</p>`;
    const days = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
    const grid = {};
    let max = 1;
    matrix.forEach((m) => {
      grid[`${m.dow}-${m.hour}`] = m.count;
      max = Math.max(max, m.count);
    });
    let html = `<div class="heatmap"><div class="heatmap-corner"></div>`;
    for (let h = 0; h < 24; h += 2) html += `<div class="heatmap-hour">${h}</div>`;
    // reorder rows Mo..So for readability
    const order = [1, 2, 3, 4, 5, 6, 0];
    for (const d of order) {
      html += `<div class="heatmap-day">${days[d]}</div>`;
      for (let h = 0; h < 24; h++) {
        const v = grid[`${d}-${h}`] || 0;
        const op = v ? 0.15 + 0.85 * (v / max) : 0;
        html += `<div class="heatmap-cell" style="opacity:${op || 1};background:${v ? "var(--accent-solid)" : "var(--border)"}" title="${days[d]} ${h}:00 — ${v}"></div>`;
      }
    }
    html += `</div>`;
    return html;
  }

  window.goCharts = { svgLine, barList, heatmap };
})();
