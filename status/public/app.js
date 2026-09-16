const grid = document.getElementById("status-grid");
const lastChecked = document.getElementById("last-checked");
const changeAnnounce = document.getElementById("status-change-announce");

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

// Text alternative to the color dot — never rely on the dot alone (WCAG 1.4.1). "Beeinträchtigt"
// isn't used here: the API only ever reports a plain up/down boolean, so this maps exactly what's
// actually known rather than inventing a third state the backend doesn't have.
function stateLabel(up) {
  return up ? "Betriebsbereit" : "Nicht erreichbar";
}

// Tracks each service's last-seen up/down state (by label) so a poll that changes nothing stays
// silent, and only an actual flip gets announced — the grid itself re-renders wholesale every 30s
// regardless, which would otherwise re-announce every service on every single poll.
let previousStates = {};

async function refresh() {
  try {
    const res = await fetch("/api/status");
    const data = await res.json();
    const changes = [];
    data.services.forEach((s) => {
      const prev = previousStates[s.label];
      if (prev !== undefined && prev !== s.up) changes.push(`${s.label}: ${stateLabel(s.up)}`);
      previousStates[s.label] = s.up;
    });
    grid.removeAttribute("aria-busy");
    grid.innerHTML = data.services
      .map(
        (s) => `
      <li class="status-tile ${s.up ? "status-up" : "status-down"}">
        <span class="dot ${s.up ? "is-ok" : "is-fail"}" aria-hidden="true"></span>
        <span class="status-name">${escapeHtml(s.label)}</span>
        <span class="status-state">${stateLabel(s.up)}</span>
        <span class="status-detail">${
          s.detail ? escapeHtml(s.detail) : s.up ? `${s.latencyMs} ms` : escapeHtml(s.error || `HTTP ${s.statusCode || "?"}`)
        }</span>
      </li>`
      )
      .join("");
    lastChecked.textContent = "Zuletzt geprüft: " + new Date(data.checkedAt).toLocaleTimeString("de-DE");
    if (changes.length > 0 && changeAnnounce) changeAnnounce.textContent = changes.join(". ");
  } catch (err) {
    grid.removeAttribute("aria-busy");
    grid.innerHTML = `<li class="field-error">Statusabfrage fehlgeschlagen.</li>`;
  }
}

async function refreshUptime() {
  const uptimeEl = document.getElementById("uptime-grid");
  try {
    const res = await fetch("/api/uptime");
    const data = await res.json();
    uptimeEl.innerHTML = data.services
      .map((s) => {
        const pct = s.uptimePercent == null ? "—" : s.uptimePercent.toFixed(1) + "%";
        const cls = s.uptimePercent == null || s.uptimePercent >= 99.5 ? "" : s.uptimePercent >= 95 ? "status-warn" : "status-fail";
        const incidentsHtml =
          s.incidents.length === 0
            ? ""
            : `<div class="incident-list">${s.incidents
                .map(
                  (i) =>
                    `<div class="incident-row muted">${new Date(i.start).toLocaleString("de-DE")} – ${new Date(i.end).toLocaleTimeString("de-DE")}</div>`
                )
                .join("")}</div>`;
        return `
          <div class="uptime-row">
            <span class="uptime-name">${escapeHtml(s.label)}</span>
            <span class="${cls}">${pct}</span>
          </div>
          ${incidentsHtml}`;
      })
      .join("");
  } catch (err) {
    uptimeEl.innerHTML = `<p class="muted">Verlauf nicht verfügbar.</p>`;
  }
}

refresh();
refreshUptime();
setInterval(refresh, 30000);
