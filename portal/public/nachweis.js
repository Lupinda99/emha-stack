// Ein Wartungsnachweis (runbooks, Tiefe-Runde portal-inhalte): Titel, Gerät, Datum und je Schritt
// Titel/Status/Datum. Status immer als Wort (nie nur Farbe). Ausgabe über textContent.
"use strict";
(function () {
  const C = window.portalCommon;
  const ref = new URLSearchParams(location.search).get("ref") || "";

  async function load() {
    const errorEl = document.getElementById("doc-error");
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(ref)) {
      errorEl.hidden = false;
      return;
    }
    const r = await C.api("GET", `/api/wartung/${encodeURIComponent(ref)}`);
    if (!r.ok) {
      if (r.status !== 404) document.getElementById("doc-error-text").textContent = r.error;
      errorEl.hidden = false;
      return;
    }
    const n = r.data;
    document.getElementById("doc-title").textContent = `Wartungsnachweis: ${n.title}`;
    document.title = `Wartungsnachweis · Kundenportal`;
    document.getElementById("doc-meta").textContent = [n.deviceName ? `Gerät ${n.deviceName}` : "", n.templateName, n.completedAt ? `abgeschlossen am ${C.formatDate(n.completedAt)}` : ""].filter(Boolean).join(" · ");
    document.getElementById("doc-pdf").href = `/api/wartung/${encodeURIComponent(ref)}/pdf`;
    const tbody = document.getElementById("steps");
    for (const s of n.steps || []) {
      const tr = C.el("tr");
      tr.appendChild(C.el("td", { className: "num" }, String(s.position)));
      tr.appendChild(C.el("td", {}, s.title));
      const status = C.el("td");
      const mark = s.status === "erledigt" ? "✓ " : s.status === "uebersprungen" ? "– " : "○ ";
      status.appendChild(C.el("span", { className: s.status === "erledigt" ? "st-text st-ok" : "muted" }, `${mark}${s.statusWord}`));
      tr.appendChild(status);
      tr.appendChild(C.el("td", {}, s.doneAt ? C.formatDate(s.doneAt) : "—"));
      tbody.appendChild(tr);
    }
    C.cardTable(tbody.closest("table"), { title: "Schritt", status: "Status" });
    document.getElementById("doc").hidden = false;
  }

  C.requireMe().then((me) => {
    if (me) load();
  });
})();
