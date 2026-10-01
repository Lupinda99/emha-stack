// Kacheln auf der Startseite (Meine Vorgänge) für die Bereiche Status und Dateien (P9 portal-eins).
// Erscheinen nur, wenn der Bereich für den Kunden freigeschaltet ist (me.sections), und zeigen den
// Stand mit Zeichen UND Wort. Wartet auf die Sitzung aus common.js (Ereignis „portal:me“), statt
// /api/me ein zweites Mal aufzurufen.
"use strict";
(function () {
  const C = window.portalCommon;
  const list = document.getElementById("portal-tiles");
  if (!C || !list) return;

  function tile({ href, tone, value, label, meta }) {
    const li = C.el("li");
    const a = C.el("a", { className: `kpi${tone ? ` ${tone}` : ""}`, href });
    a.appendChild(C.el("span", { className: "kpi-value" }, value));
    a.appendChild(C.el("span", { className: "kpi-label" }, label));
    if (meta) a.appendChild(C.el("span", { className: "kpi-meta" }, meta));
    li.appendChild(a);
    return li;
  }

  async function statusTile() {
    const r = await C.api("GET", "/api/status");
    if (!r.ok) return tile({ href: "/status.html", tone: "is-muted", value: "–", label: "Status", meta: "gerade nicht erreichbar" });
    const s = r.data.summary || {};
    if (!s.total) return tile({ href: "/status.html", tone: "is-muted", value: "–", label: "Status", meta: "noch keine Dienste freigegeben" });
    if (s.problems > 0) return tile({ href: "/status.html", tone: "is-danger", value: `${s.problems} gestört`, label: "Status", meta: `von ${s.total} Diensten` });
    if (s.maintenance > 0) return tile({ href: "/status.html", tone: "is-warn", value: "◷ Wartung", label: "Status", meta: `${s.maintenance} von ${s.total} Diensten` });
    if (s.ok === s.total) return tile({ href: "/status.html", tone: "is-ok", value: "✓ In Betrieb", label: "Status", meta: s.total === 1 ? "1 Dienst" : `alle ${s.total} Dienste` });
    return tile({ href: "/status.html", tone: "", value: "– Teilweise", label: "Status", meta: "für einige Dienste noch keine Messwerte" });
  }

  async function filesTile() {
    const r = await C.api("GET", "/api/dateien");
    if (!r.ok) return tile({ href: "/dateien.html", tone: "is-muted", value: "–", label: "Dateien", meta: "gerade nicht erreichbar" });
    const available = (r.data.shares || []).filter((s) => s.status === "available").length;
    return tile({ href: "/dateien.html", tone: available ? "is-info" : "", value: String(available), label: "Dateien", meta: available === 1 ? "Datei verfügbar · Datei an uns senden" : "Dateien verfügbar · Datei an uns senden" });
  }

  document.addEventListener("portal:me", async (ev) => {
    const sections = (ev.detail && ev.detail.sections) || [];
    const jobs = [];
    if (sections.includes("status")) jobs.push(statusTile());
    if (sections.includes("files")) jobs.push(filesTile());
    if (!jobs.length) return;
    const tiles = await Promise.all(jobs);
    list.textContent = "";
    for (const t of tiles) list.appendChild(t);
    list.hidden = false;
  }, { once: true });
})();
