// Overview dashboard + live feed.
(function () {
  const g = window.go;
  const esc = g.escapeHtml;
  const W = window.goWidgets;

  window.renderOverview = async function () {
    g.view.innerHTML = `${g.pageHead("Übersicht")}<div class="card"><div id="range-slot"></div><div id="ov-body">${stackText.loadingHtml()}</div></div>`;
    const rangeSlot = document.getElementById("range-slot");
    rangeSlot.innerHTML = W.rangePicker();
    W.wireRangePicker(rangeSlot, window.renderOverview);
    let stats;
    try {
      stats = await g.api("GET", `/api/stats/overview?${g.rangeQuery()}`);
    } catch (e) {
      document.getElementById("ov-body").innerHTML = `<p class="field-error">${esc(e.message)}</p>`;
      return;
    }
    const top = (stats.top_carriers || [])
      .map((c) => `<a class="link-row" href="#/${c.type}/${c.id}"><div class="link-row-main"><div class="link-row-code is-text">${esc(c.name || "—")}</div><div class="muted link-row-target">${esc(c.label)}</div></div><div class="link-row-stats"><span>${g.fmtNum(c.count)} Treffer</span></div></a>`)
      .join("") || `<p class="muted">Noch keine Treffer.</p>`;
    document.getElementById("ov-body").innerHTML = `
      ${W.statsWidgets(stats)}
      <h3>Meistgeklickt</h3>
      ${top}
      <h3>Zuletzt <span class="muted">· im gewählten Zeitraum</span></h3>
      <div id="live-slot">${stackText.loadingHtml()}</div>`;
    loadLivePreview(document.getElementById("live-slot"), stats.range);
  };

  // „Zuletzt“ folgt demselben Zeitraum wie die Kacheln darüber (WZ-13): /api/live liefert immer die
  // neuesten Treffer ohne Zeitraum, die Auswahl auf die gewählte Spanne passiert hier.
  function inRange(h, range) {
    const t = new Date(h.occurred_at).getTime();
    if (range && range.from && t < new Date(range.from).getTime()) return false;
    if (range && range.to && t > new Date(range.to).getTime()) return false;
    return true;
  }

  async function loadLivePreview(el, range) {
    try {
      const { items } = await g.api("GET", `/api/live${g._bots ? "?bots=1" : ""}`);
      const inside = items.filter((h) => inRange(h, range)).slice(0, 15);
      el.innerHTML = inside.length ? liveList(inside) : `<p class="muted">Keine Treffer im gewählten Zeitraum.</p>`;
    } catch (err) {
      el.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
    }
  }

  function liveList(items) {
    if (!items.length) return `<p class="muted">Noch keine Treffer.</p>`;
    return `<div class="live-feed">${items
      .map((h) => `<a class="live-item" href="#/hit/${h.id}"><span class="live-time">${g.formatDate(h.occurred_at)}</span><span class="live-ev">${esc(h.event)}</span><span class="muted">${esc(g.hitPlace(h))}</span>${h.is_bot ? g.badge(h.bot_reason || "Bot", "bot") : ""}</a>`)
      .join("")}</div>`;
  }

  window.renderLive = async function () {
    g.view.innerHTML = `${g.pageHead("Live", { active: "live", actions: `<label class="check"><input type="checkbox" id="live-bots" ${g._bots ? "checked" : ""}> Bots einblenden</label>` })}<div class="card"><p class="muted" id="live-note">Aktualisiert alle 5 Sekunden.</p><div id="live-body">${stackText.loadingHtml()}</div></div>`;
    document.getElementById("live-bots").addEventListener("change", (e) => {
      g._bots = e.target.checked;
      tick();
    });
    // Durchklick 2026-12-08: ohne das Recht hing die Ansicht auf „Lade …" und fragte alle 5 s neu. Ein Fehler
    // wird jetzt gezeigt, und nach dem ersten Fehlschlag wird nicht weiter abgefragt.
    let timer = null;
    let failed = false;
    async function tick() {
      try {
        const { items } = await g.api("GET", `/api/live${g._bots ? "?bots=1" : ""}`);
        const body = document.getElementById("live-body");
        if (body) body.innerHTML = liveList(items);
      } catch (err) {
        failed = true;
        if (timer) clearInterval(timer);
        document.getElementById("live-note")?.remove();
        const body = document.getElementById("live-body");
        if (body) body.innerHTML = `<div class="callout callout-warn" role="note">! ${esc(err.message)}</div>`;
      }
    }
    await tick();
    if (!failed) {
      timer = setInterval(tick, 5000);
      g._timers.push(timer);
    }
  };
})();
