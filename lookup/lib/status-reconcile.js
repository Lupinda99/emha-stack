"use strict";

const { appName } = require("@emha/stack-core/app-names");

// Abgleich der nach status übernommenen Watchlist-Einträge (L-9, Tiefe-Audit T1).
// Nach der Übernahme prüft lookup einen Eintrag nicht mehr selbst (skipForRuns). Wird der Monitor
// in status gelöscht oder pausiert, entstünde sonst eine Überwachungslücke, und die Liste zeigte
// weiter „in status überwacht“. Regeln:
//   - Monitor gelöscht: Übernahme zurücknehmen (statusMonitorId weg), lookup prüft wieder selbst.
//     `statusLost` hält den Hinweis fest, bis jemand ihn ausblendet oder erneut übernimmt.
//   - Monitor pausiert (active = 0): Übernahme bleibt, `statusInactiveSince` gesetzt — lookup prüft
//     solange selbst mit. Wird der Monitor wieder aktiv, fällt der Merker weg.
// Ist status nicht erreichbar, ändert der Abgleich nichts (states kommt dann gar nicht hier an).

// Mutiert die Einträge in `list` und liefert die Zahl der Änderungen je Art.
// `states`: Map<monitorId, { active }> für GENAU die abgefragten Kennungen.
function applyStatusStates(list, states, nowIso) {
  const out = { lost: 0, paused: 0, resumed: 0 };
  for (const e of list) {
    if (!e || !e.statusMonitorId) continue;
    const st = states.get(Number(e.statusMonitorId));
    if (!st) {
      e.statusLost = { at: nowIso, reason: "deleted", monitorId: Number(e.statusMonitorId), transferredAt: e.statusTransferredAt || null };
      delete e.statusMonitorId;
      delete e.statusTransferredAt;
      delete e.statusInactiveSince;
      out.lost += 1;
    } else if (!st.active && !e.statusInactiveSince) {
      e.statusInactiveSince = nowIso;
      out.paused += 1;
    } else if (st.active && e.statusInactiveSince) {
      delete e.statusInactiveSince;
      out.resumed += 1;
    }
  }
  return out;
}

// Wird ein Eintrag von lookup selbst geprüft? Nicht übernommen, oder übernommen, aber der Monitor
// ist in status pausiert.
function checkedByStatus(entry) {
  return Boolean(entry && entry.statusMonitorId && !entry.statusInactiveSince);
}

// Einträge für „Heute“ (Console-Fan-out, Vertrag wie go/routes/internal.js): Monitor in status
// gelöscht (Hinweis noch nicht ausgeblendet) oder pausiert.
function attentionItems(entries, { baseUrl, trashed = new Set() } = {}) {
  const items = [];
  for (const e of entries) {
    if (!e || (e.customerCentralId && trashed.has(String(e.customerCentralId)))) continue;
    const lost = e.statusLost && !e.statusLost.dismissedAt;
    if (!lost && !e.statusInactiveSince) continue;
    const kind = (e.type || "ssl") === "domain" ? "Domain-Ablauf" : "Zertifikat";
    const root = String(baseUrl || "").replace(/\/+$/, "");
    const url = `${root}/${e.customerCentralId ? `?customer=${encodeURIComponent(e.customerCentralId)}` : ""}#watchlist`;
    items.push({
      id: `lookup:status-${lost ? "lost" : "paused"}-${e.id}`,
      severity: lost ? "warning" : "info",
      module: "lookup",
      customer: e.customerCentralId ? { id: String(e.customerCentralId), name: e.customer || null } : null,
      object: { type: "watchlist", label: `${e.host} (${kind})`, url },
      problem: lost
        ? `Monitor in ${appName("status")} gelöscht — ${appName("lookup")} prüft wieder selbst, erneut übernehmen?`
        : `Monitor in ${appName("status")} pausiert — ${appName("lookup")} prüft solange selbst`,
      since: lost ? e.statusLost.at : e.statusInactiveSince,
      impact: null,
      owner: null,
      ownerName: null,
      action: { label: "Öffnen", url },
    });
  }
  return items;
}

module.exports = { applyStatusStates, checkedByStatus, attentionItems };
