// Single-hit detail + a visitor's full cross-carrier history.
(function () {
  const g = window.go;
  const esc = g.escapeHtml;

  window.renderHitDetail = async function (id) {
    g.view.innerHTML = `${g.pageHead("Übersicht")}<div class="card"><a href="#/" class="btn btn-ghost back-link">← Übersicht</a><div id="d"><p class="muted">Lade …</p></div></div>`;
    let item;
    try {
      item = (await g.api("GET", `/api/hits/${id}`)).item;
    } catch {
      document.getElementById("d").innerHTML = `<p class="muted">Nicht gefunden.</p>`;
      return;
    }
    const skip = new Set(["id", "carrier_id", "client", "engagement", "user_agent"]);
    const kv = Object.keys(item)
      .filter((k) => !skip.has(k) && item[k] != null && item[k] !== "")
      .map((k) => `<div><span class="muted">${esc(k)}:</span> ${esc(typeof item[k] === "object" ? JSON.stringify(item[k]) : item[k])}</div>`)
      .join("");
    const client = item.client ? `<h3>Client</h3><div class="hit-detail">${Object.entries(item.client).map(([k, v]) => `<div><span class="muted">${esc(k)}:</span> ${esc(Array.isArray(v) ? v.join(", ") : v)}</div>`).join("")}</div>` : "";
    const eng = item.engagement ? `<h3>Engagement</h3><div class="hit-detail">${Object.entries(item.engagement).map(([k, v]) => `<div><span class="muted">${esc(k)}:</span> ${esc(v)}</div>`).join("")}</div>` : "";
    const ua = item.user_agent ? `<h3>User-Agent</h3><pre class="code-block">${esc(item.user_agent)}</pre>` : "";
    const gps = item.gps_lat ? `<h3>Standort</h3><p><a href="https://www.openstreetmap.org/?mlat=${item.gps_lat}&mlon=${item.gps_lng}#map=16/${item.gps_lat}/${item.gps_lng}" target="_blank" rel="noopener">${item.gps_lat.toFixed(5)}, ${item.gps_lng.toFixed(5)}</a> (±${Math.round(item.gps_accuracy_m || 0)} m)</p>` : "";
    document.getElementById("d").innerHTML = `<h2>Treffer #${item.id}</h2><div class="hit-detail">${kv}</div>${client}${eng}${gps}${ua}
      ${item.visitor_id ? `<p><a href="#/visitor/${item.visitor_id}">Alle Treffer dieses Besuchers →</a></p>` : ""}`;
  };

  window.renderVisitor = async function (id) {
    g.view.innerHTML = `${g.pageHead("Übersicht")}<div class="card"><a href="#/" class="btn btn-ghost back-link">← Übersicht</a><div id="d"><p class="muted">Lade …</p></div></div>`;
    let data;
    try {
      data = await g.api("GET", `/api/visitors/${id}`);
    } catch {
      document.getElementById("d").innerHTML = `<p class="muted">Nicht gefunden.</p>`;
      return;
    }
    const v = data.visitor;
    const timeline = data.hits.length
      ? data.hits.map((h) => `<a class="live-item" href="#/hit/${h.id}"><span class="live-time">${g.formatDate(h.occurred_at)}</span><span class="live-ev">${esc(h.carrier_type)}/${esc(h.event)}</span><span class="muted">${esc(h.country || "—")}${h.city ? " · " + esc(h.city) : ""} · ${esc(h.os || "")} ${esc(h.browser || "")}</span>${h.is_bot ? g.badge("Bot", "bot") : ""}</a>`).join("")
      : `<p class="muted">Keine Treffer.</p>`;
    document.getElementById("d").innerHTML = `<h2>Besucher</h2>
      <div class="stat-grid">
        <div class="stat-tile"><div class="stat-num">${g.fmtNum(v.hit_count)}</div><div class="muted">Treffer gesamt</div></div>
        <div class="stat-tile"><div class="stat-num">${g.formatDate(v.first_seen)}</div><div class="muted">Erster Kontakt</div></div>
        <div class="stat-tile"><div class="stat-num">${g.formatDate(v.last_seen)}</div><div class="muted">Letzter Kontakt</div></div>
      </div>
      <p class="muted">Letzte IP: ${esc(v.last_ip || "—")}</p>
      <h3>Verlauf</h3><div class="live-feed">${timeline}</div>`;
  };
})();
