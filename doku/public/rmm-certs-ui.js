// Zertifikate am Gerät (Agent 2.9, Abgleich Nr. 15): Speicher wählen, Liste mit Ablauf, Zweck und ob ein
// privater Schlüssel da ist. Nur lesend — Befehl CERT_LIST (doku/rmm/command-state.js), ausgeführt von
// Tools/CertTools.cs. Den Ablauf überwacht die Probe „Zertifikat im Gerätespeicher“ (Checks).
// Geladen NACH rmm-tools-ui.js (rmmRun, rmmStatusBadge, rmmAgentAtLeast).
"use strict";

const CERT_STORE_LABELS = [
  ["LocalMachine\\My", "Computer › Eigene Zertifikate"],
  ["LocalMachine\\WebHosting", "Computer › Webhosting"],
  ["LocalMachine\\CA", "Computer › Zwischenzertifizierungsstellen"],
  ["LocalMachine\\Root", "Computer › Vertrauenswürdige Stammzertifizierungsstellen"],
];

function certExpiryBadge(c) {
  const d = Math.floor(Number(c.daysLeft));
  if (d < 0) return rmmStatusBadge("danger", `abgelaufen seit ${-d} Tagen`);
  if (d < 30) return rmmStatusBadge("warn", `noch ${d} Tage`);
  return rmmStatusBadge("ok", `noch ${d} Tage`);
}

function renderCertsTool(panel, agent) {
  if (!rmmAgentAtLeast(agent, "2.9.0")) {
    panel.innerHTML = `<div class="empty-state"><h2>Ab Agent 2.9</h2>
      <p>Zertifikate zeigt der Agent ab Version 2.9. Dieses Gerät meldet ${escapeHtml(agent.agent_version || "keine Version")}.</p></div>`;
    return;
  }
  const state = { store: CERT_STORE_LABELS[0][0], items: null, filter: "", at: null, truncated: false };

  async function load() {
    panel.innerHTML = loadingHtml("Lädt Zertifikate …");
    try {
      const c = await rmmRun(agent.id, "CERT_LIST", { store: state.store }, {
        onWaiting: () => { panel.innerHTML = `<p class="muted" role="status">Warte auf den Agenten …</p>`; },
      });
      if (c.status !== "success" || !c.result) {
        panel.innerHTML = rmmErrorHtml(rmmFailureText(c));
        panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
        return;
      }
      state.items = c.result.certs || [];
      state.truncated = Boolean(c.result.truncated);
      state.at = new Date(c.finished_at || Date.now());
      draw();
    } catch (err) {
      panel.innerHTML = rmmErrorHtml(err.message);
      panel.querySelector("[data-tool-retry]")?.addEventListener("click", load);
    }
  }

  function draw() {
    const q = state.filter.trim().toLowerCase();
    const list = state.items.filter((c) => !q || `${c.subject} ${c.issuer} ${c.friendlyName || ""} ${(c.dnsNames || []).join(" ")} ${c.thumbprint}`.toLowerCase().includes(q));
    const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString("de-DE") : "–");
    panel.innerHTML = `
      <div class="toolbar">
        <label class="sr-only" for="cert-store">Speicher</label>
        <select id="cert-store">${CERT_STORE_LABELS.map(([v, l]) => `<option value="${escapeHtml(v)}"${v === state.store ? " selected" : ""}>${escapeHtml(l)}</option>`).join("")}</select>
        <input type="search" class="tool-search" aria-label="Zertifikate durchsuchen" placeholder="Name, Aussteller, Daumenabdruck" value="${escapeHtml(state.filter)}">
        <span class="spacer"></span>
        <span class="text-sm muted">${list.length} von ${state.items.length}${state.truncated ? " (gekürzt)" : ""} · Stand ${escapeHtml(state.at.toLocaleTimeString("de-DE"))}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-reload>${RMM_ICON_REFRESH} Aktualisieren</button>
      </div>
      <p class="text-sm muted">Nur lesend. Private Schlüssel verlassen das Gerät nie — angezeigt wird nur, ob es einen gibt.</p>
      <div class="table-scroll">
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Zertifikate im gewählten Speicher</caption>
        <thead><tr><th scope="col">Zertifikat</th><th scope="col">Ablauf</th><th scope="col">Aussteller</th><th scope="col">Zweck</th>
          <th scope="col">Schlüssel</th><th scope="col">Daumenabdruck</th></tr></thead>
        <tbody>
          ${list.map((c) => `<tr>
              <th scope="row" data-label="Zertifikat"><span>${escapeHtml(c.name || c.subject)}</span>
                ${(c.dnsNames || []).length ? `<div class="text-xs muted">${escapeHtml(c.dnsNames.slice(0, 5).join(", "))}</div>` : ""}</th>
              <td data-label="Ablauf">${cardCellHtml(certExpiryBadge(c))}<div class="text-xs muted">${escapeHtml(fmt(c.notAfter))}</div></td>
              <td data-label="Aussteller" class="text-sm">${escapeHtml(c.selfSigned ? "selbst ausgestellt" : c.issuer)}</td>
              <td data-label="Zweck" class="text-sm">${escapeHtml((c.purposes || []).join(", ") || "–")}</td>
              <td data-label="Schlüssel" class="text-sm">${c.hasPrivateKey ? "privater Schlüssel vorhanden" : "–"}</td>
              <td data-label="Daumenabdruck" class="text-xs mono">${escapeHtml(c.thumbprint)}</td>
            </tr>`).join("")}
        </tbody>
      </table>
      </div>
      ${list.length === 0 ? `<p class="muted">${state.items.length ? "Kein Zertifikat passt zum Filter." : "Keine Zertifikate in diesem Speicher."}</p>` : ""}`;

    const search = panel.querySelector(".tool-search");
    search.addEventListener("input", () => {
      state.filter = search.value;
      const pos = search.selectionStart;
      draw();
      const again = panel.querySelector(".tool-search");
      again.focus();
      again.setSelectionRange(pos, pos);
    });
    panel.querySelector("#cert-store").addEventListener("change", (e) => { state.store = e.target.value; load(); });
    panel.querySelector("[data-reload]").addEventListener("click", load);
  }

  load();
}

RMM_TOOLS.push({ key: "zertifikate", label: "Zertifikate", group: "System", perm: "rmm.service.read", render: renderCertsTool });
