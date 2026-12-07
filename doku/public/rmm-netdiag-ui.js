// Netzwerk-Diagnose vom Gerät aus (Agent 2.9, Abgleich Nr. 17): DNS abfragen (NET_NSLOOKUP) und Traceroute
// (NET_TRACEROUTE). Der Agent ruft dafür kein nslookup/tracert auf — DNS als eigenes Paket, Traceroute als Ping
// mit steigender TTL (Tools/NetTools.cs). Recht rmm.network.scan wie die Netzwerk-Proben.
// Geladen NACH rmm-tools-ui.js (rmmRun, rmmStatusBadge, rmmAgentAtLeast).
"use strict";

const NETDIAG_TYPES = ["A", "AAAA", "CNAME", "MX", "NS", "PTR", "SRV", "TXT"];

function renderNetDiagTool(panel, agent) {
  if (!rmmAgentAtLeast(agent, "2.9.0")) {
    panel.innerHTML = `<div class="empty-state"><h2>Ab Agent 2.9</h2>
      <p>DNS-Abfrage und Traceroute vom Gerät aus gibt es ab Agent 2.9. Dieses Gerät meldet ${escapeHtml(agent.agent_version || "keine Version")}.</p></div>`;
    return;
  }
  panel.innerHTML = `
    <p class="text-sm muted">Fragt aus dem Netz dieses Geräts — mit seinen DNS-Servern und seinem Weg ins Netz.</p>
    <form class="stack" data-nd="dns" novalidate>
      <h3 class="m-0">DNS abfragen</h3>
      <div class="field-row">
        <div class="field"><label for="nd-name">Name oder IP (PTR)</label><input id="nd-name" required maxlength="253" spellcheck="false" autocomplete="off" placeholder="srv-dc01.firma.local"></div>
        <div class="field"><label for="nd-type">Eintragstyp</label><select id="nd-type">${NETDIAG_TYPES.map((t) => `<option value="${t}">${t}</option>`).join("")}</select></div>
        <div class="field"><label for="nd-server">DNS-Server <span class="muted">(optional)</span></label><input id="nd-server" maxlength="15" inputmode="decimal" placeholder="Server des Geräts">
          <p class="hint">Nur IPv4-Adresse; leer = die DNS-Server des Geräts.</p></div>
      </div>
      <div class="cluster"><button type="submit" class="btn btn-sm">Abfragen</button></div>
      <div data-nd-out="dns" aria-live="polite"></div>
    </form>
    <form class="stack" data-nd="trace" novalidate>
      <h3 class="m-0">Traceroute</h3>
      <div class="field-row">
        <div class="field"><label for="nd-host">Ziel</label><input id="nd-host" required maxlength="253" spellcheck="false" autocomplete="off" placeholder="8.8.8.8 oder srv-dc01"></div>
        <div class="field"><label for="nd-hops">Höchstens … Sprünge</label><input id="nd-hops" type="number" min="1" max="30" step="1" value="30"></div>
      </div>
      <div class="cluster"><button type="submit" class="btn btn-sm">Starten</button></div>
      <div data-nd-out="trace" aria-live="polite"></div>
    </form>`;

  async function run(kind, type, params, draw) {
    const out = panel.querySelector(`[data-nd-out="${kind}"]`);
    out.innerHTML = loadingHtml(kind === "dns" ? "Fragt …" : "Verfolgt den Weg … (bis zu einer Minute)");
    try {
      const c = await rmmRun(agent.id, type, params, {
        onWaiting: () => { out.innerHTML = `<p class="muted" role="status">Warte auf den Agenten …</p>`; },
      });
      if (c.held) { out.innerHTML = ""; return; }
      out.innerHTML = c.status === "success" && c.result ? draw(c.result, c) : rmmErrorHtml(rmmFailureText(c), false);
    } catch (err) {
      out.innerHTML = rmmErrorHtml(err.message, false);
    }
  }

  function drawDns(r) {
    const head = r.error
      ? `<p>${rmmStatusBadge("danger", r.error)} <span class="text-sm muted">Server ${escapeHtml(r.server)}</span></p>`
      : `<p>${rmmStatusBadge("ok", `${r.answers.length} Antwort${r.answers.length === 1 ? "" : "en"}`)} <span class="text-sm muted">Server ${escapeHtml(r.server)} · ${escapeHtml(String(r.ms))} ms${r.truncated ? " · gekürzt" : ""}</span></p>`;
    if (!r.answers.length) return head;
    return `${head}<div class="table-scroll"><table class="data-table is-compact">
      <caption class="sr-only">DNS-Antworten</caption>
      <thead><tr><th scope="col">Typ</th><th scope="col">Name</th><th scope="col">Wert</th><th scope="col">TTL</th></tr></thead>
      <tbody>${r.answers.map((a) => `<tr><td>${escapeHtml(a.type)}</td><td class="mono text-sm">${escapeHtml(a.name)}</td>
        <td class="mono text-sm break-all">${escapeHtml(a.value)}</td><td class="text-sm">${escapeHtml(String(a.ttl))} s</td></tr>`).join("")}</tbody>
    </table></div>`;
  }

  function drawTrace(r) {
    const head = `<p>${r.reached ? rmmStatusBadge("ok", "Ziel erreicht") : rmmStatusBadge("warn", "Ziel nicht erreicht")}
      <span class="text-sm muted">${escapeHtml(r.host)} (${escapeHtml(r.address)})</span></p>`;
    return `${head}<div class="table-scroll"><table class="data-table is-compact">
      <caption class="sr-only">Sprünge bis zum Ziel</caption>
      <thead><tr><th scope="col">Sprung</th><th scope="col">Adresse</th><th scope="col">Zeit</th><th scope="col">Status</th></tr></thead>
      <tbody>${r.hops.map((h) => `<tr><td>${escapeHtml(String(h.hop))}</td><td class="mono text-sm">${escapeHtml(h.address || "*")}</td>
        <td class="text-sm">${h.ms === null || h.ms === undefined ? "–" : `${escapeHtml(String(h.ms))} ms`}</td><td class="text-sm">${escapeHtml(h.status)}</td></tr>`).join("")}</tbody>
    </table></div>`;
  }

  panel.querySelector('[data-nd="dns"]').addEventListener("submit", (e) => {
    e.preventDefault();
    const name = panel.querySelector("#nd-name").value.trim();
    const server = panel.querySelector("#nd-server").value.trim();
    if (!name) { stackDialog.warn("Bitte einen Namen eingeben."); return; }
    run("dns", "NET_NSLOOKUP", { name, type: panel.querySelector("#nd-type").value, ...(server ? { server } : {}) }, drawDns);
  });
  panel.querySelector('[data-nd="trace"]').addEventListener("submit", (e) => {
    e.preventDefault();
    const host = panel.querySelector("#nd-host").value.trim();
    const hops = Number(panel.querySelector("#nd-hops").value) || 30;
    if (!host) { stackDialog.warn("Bitte ein Ziel eingeben."); return; }
    run("trace", "NET_TRACEROUTE", { host, maxHops: Math.min(30, Math.max(1, Math.round(hops))) }, drawTrace);
  });
}

RMM_TOOLS.push({ key: "netzdiagnose", label: "DNS & Traceroute", group: "System", perm: "rmm.network.scan", render: renderNetDiagTool });
