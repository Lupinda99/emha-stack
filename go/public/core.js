// Loaded FIRST: defines window.go (state + helpers) so every charts/widgets/view module can read it
// at its own load time. The router bootstrap lives in app.js, loaded LAST once the render* functions
// have all been assigned.
(function () {
  function escapeHtml(str) {
    const d = document.createElement("div");
    d.textContent = str ?? "";
    return d.innerHTML.replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  }
  function fmtNum(n) {
    return (n ?? 0).toLocaleString("de-DE");
  }
  function formatDate(iso) {
    if (!iso) return "—";
    return new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  async function copyToClipboard(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      const original = btn.textContent;
      btn.textContent = "Kopiert!";
      setTimeout(() => (btn.textContent = original), 1200);
    } catch {}
  }
  // Meldet einen Text über die eine Live-Region in index.html (#live-region, aria-live="polite").
  // Erst leeren, dann verzögert setzen: dieselbe Meldung zweimal hintereinander würde sonst kein
  // zweites Mal vorgelesen.
  function announce(text) {
    const region = document.getElementById("live-region");
    if (!region) return;
    region.textContent = "";
    setTimeout(() => (region.textContent = text), 50);
  }
  async function api(method, path, body) {
    const opts = { method, headers: {} };
    if (body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(path, opts);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    if (!res.ok) {
      // Jede Ansicht zeigt e.message in ihrer Karte; hier einmal zentral für Screenreader ansagen.
      const message = (json && json.error) || `Fehler (${res.status})`;
      announce(message);
      throw new Error(message);
    }
    return json;
  }
  function badge(text, kind) {
    return `<span class="badge badge-${kind}">${escapeHtml(text)}</span>`;
  }

  window.go = {
    view: document.getElementById("view"),
    api, announce, escapeHtml, formatDate, copyToClipboard, fmtNum, badge,
    _range: "30d", _from: null, _to: null, _bots: false,
    _timers: [],
    clearTimers() {
      this._timers.forEach((id) => clearInterval(id));
      this._timers = [];
    },
    rangeQuery() {
      let q = `range=${this._range}`;
      if (this._range === "custom") q += `&from=${encodeURIComponent(this._from || "")}&to=${encodeURIComponent(this._to || "")}`;
      if (this._bots) q += `&bots=1`;
      return q;
    },
  };
})();
