// racks-portstatus-ui.js — Abgleich mit dem Switch (2026-12-24): fragt ein Agent am Standort den Switch per SNMP ab, steht rechts
// neben dem Schrank, an welchen Anschlüssen etwas steckt, das nicht eingetragen ist. Der Stand kommt mit den Kabeln des Kunden
// (GET /api/customers/:id/patch → port_status, nur mit dem Recht, RMM zu sehen); Voraussetzung ist die Verknüpfung des Schrankgeräts
// mit seinem Inventargerät. Zuordnung und Vergleich: racks-portstatus.js.

let rackPortStatuses = []; // [{ device_id, collected_at, ok, interfaces }] aller Switches des Kunden (racks-patch-ui.js patchLoadGraph)

// „am Switch aktiv“ für Hinweis, Prüfliste und Anschlusslisten; leer ohne Meldung.
function rackPortStatusWord(portId) {
  const word = rackPortStatuses.length && patchUi.graph ? window.dokuRackPortStatus.portWord(patchUi.graph, portId, rackPortStatuses) : "";
  return word && `am Switch ${word}`;
}
// Laut Doku frei, laut Switch in Gebrauch.
const rackPortInUse = (portId) => rackPortStatusWord(portId) === "am Switch aktiv" && !patchUi.graph.connByPort.has(portId);

function rackPortStatusFoldHtml(ws) {
  const g = patchUi.graph;
  if (!g || !rackPortStatuses.length) return "";
  const S = window.dokuRackPortStatus;
  const list = rackPortStatuses.filter((s) => ws.devices.some((d) => d.id === s.device_id)).map((s) => S.compare(g, s.device_id, s)).filter(Boolean);
  if (!list.length) return "";
  const sum = (key) => list.reduce((n, r) => n + r[key].length, 0);
  const [open, off, planned] = [sum("open"), sum("off"), sum("planned")];
  const known = list.some((r) => r.known);
  const ports = (rows) => rows.map((x) => `<button type="button" class="chip" data-status-port="${x.portId}" title="Im Schrank zeigen">${escapeHtml(x.name)}${x.mark ? ` (${x.mark})` : ""}</button>`).join("");
  const group = (title, rows) => (rows.length ? `<p>${title}</p><div class="chips">${ports(rows)}</div>` : "");
  const old = (at) => Date.now() - new Date(at).getTime() > 24 * 3600 * 1000;
  const body = list.map((r) => `<section class="port-status">
      ${list.length > 1 ? `<h4>${escapeHtml(r.name)}</h4>` : ""}
      ${r.problem ? `<p>! ${escapeHtml(r.problem)}</p>` : `
        ${group("<strong>! Am Switch aktiv, hier frei</strong> – da steckt etwas, das nicht eingetragen ist:", r.open)}
        ${group("<strong>! Am Switch aktiv, hier nur geplant</strong> – steckt das Kabel schon? Dann bitte abhaken:", r.planned)}
        ${group("Eingetragen, aber am Switch abgeschaltet:", r.off)}
        ${group("Eingetragen, gerade ohne Verbindung (Gerät aus oder abgezogen):", r.idle)}
        <p class="muted">${r.open.length + r.planned.length + r.off.length + r.idle.length ? `${r.same} weitere stimmen überein.` : `✓ Alle ${r.same} gemeldeten Anschlüsse stimmen überein.`}</p>`}
      <p class="muted text-sm">${old(r.at) ? "! veraltet, " : ""}Stand ${escapeHtml(new Date(r.at).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }))}</p>
    </section>`).join("");
  return rackSideFoldHtml("abgleich", "Switch-Abgleich", open ? `! ${open} nicht eingetragen` : planned ? `! ${planned} geplant und schon aktiv` : off ? `! ${off} abgeschaltet` : known ? "✓" : "", body);
}

// Klick auf einen Anschluss in der Liste: im Schrank ins Bild holen und kurz hervorheben.
function wireRackPortStatus(side, ws) {
  side.querySelector('[data-side-fold="abgleich"]')?.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-status-port]");
    if (!b) return;
    const el = ws.ctx.anchorFor?.(Number(b.dataset.statusPort));
    if (!el) return stackDialog.notice(`${patchPortText(Number(b.dataset.statusPort))} liegt auf der anderen Seite des Schranks.`);
    el.scrollIntoView({ block: "center" });
    el.focus({ preventScroll: true });
    el.classList.add("is-hover");
    setTimeout(() => el.classList.remove("is-hover"), 2500);
  });
}
