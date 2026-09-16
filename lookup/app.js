const view = document.getElementById("view");

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

async function api(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
  return data;
}

const DNS_TYPE_LABELS = { A: "A", AAAA: "AAAA", MX: "MX", TXT: "TXT", NS: "NS", CNAME: "CNAME", SOA: "SOA" };
const TAB_LABELS = {
  full: "Gesamt-Check",
  dns: "DNS",
  ptr: "Reverse DNS",
  port: "Port-Check",
  ssl: "SSL-Zertifikat",
  httpcheck: "HTTP-Sicherheit",
  whois: "Whois",
  blacklist: "Blacklist",
  mac: "MAC-Hersteller",
  geoip: "GeoIP",
  subnet: "Subnetz-Rechner",
};

let mode = "full";
let lastHost = "";

// Per-viewer convenience only (like the theme toggle) — never anything sensitive, just recently
// queried hostnames so you don't have to retype them.
const RECENT_KEY = "lookup_recent_hosts";
function getRecentHosts() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
  } catch {
    return [];
  }
}
function addRecentHost(host) {
  try {
    const list = getRecentHosts().filter((h) => h !== host);
    list.unshift(host);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 8)));
  } catch {
    // localStorage unavailable (private mode etc.) — recent-hosts is a convenience, fine to skip.
  }
}

function render() {
  const recent = getRecentHosts();
  view.innerHTML = `
    <div class="lookup-card">
      <h1>Netzwerk-Diagnose</h1>
      <div class="tabs">
        ${Object.keys(TAB_LABELS)
          .map((m) => `<button type="button" class="tab-btn ${mode === m ? "active" : ""}" data-mode="${m}">${TAB_LABELS[m]}</button>`)
          .join("")}
      </div>
      <form id="lookup-form">
        <label for="lf-host">${mode === "mac" ? "MAC-Adresse" : mode === "subnet" ? "IP-Adresse / Prefix (CIDR)" : "Host / Domain / IP"}</label>
        <input id="lf-host" name="host" type="text" required placeholder="${
          mode === "mac" ? "z.B. AA:BB:CC:DD:EE:FF" : mode === "subnet" ? "z.B. 192.168.1.10/24" : "z.B. example.com"
        }" value="${mode === "mac" || mode === "subnet" ? "" : escapeHtml(lastHost)}" autofocus>
        ${
          recent.length > 0 && mode !== "mac" && mode !== "subnet"
            ? `<div class="recent-chips">${recent
                .map((h) => `<button type="button" class="chip" data-host="${escapeHtml(h)}">${escapeHtml(h)}</button>`)
                .join("")}</div>`
            : ""
        }
        ${
          mode === "dns"
            ? `<label for="lf-type">Record-Typ</label>
               <select id="lf-type" name="type">
                 ${Object.keys(DNS_TYPE_LABELS)
                   .map((t) => `<option value="${t}">${DNS_TYPE_LABELS[t]}</option>`)
                   .join("")}
               </select>`
            : ""
        }
        ${
          mode === "port"
            ? `<label for="lf-port">Port</label>
               <input id="lf-port" name="port" type="number" min="1" max="65535" value="443" required>`
            : ""
        }
        ${
          mode === "ssl"
            ? `<label for="lf-port">Port <span class="muted">(optional, Standard 443)</span></label>
               <input id="lf-port" name="port" type="number" min="1" max="65535" placeholder="443">`
            : ""
        }
        <button type="submit" class="btn btn-primary" id="lf-submit">Prüfen</button>
      </form>
      <div id="lookup-result"></div>
    </div>
  `;

  view.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      mode = btn.dataset.mode;
      render();
    });
  });
  view.querySelectorAll(".chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("lf-host").value = btn.dataset.host;
    });
  });

  document.getElementById("lookup-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const host = String(fd.get("host") || "").trim();
    lastHost = host;
    const resultEl = document.getElementById("lookup-result");
    const submitBtn = document.getElementById("lf-submit");
    submitBtn.disabled = true;
    resultEl.innerHTML = `<p class="muted">Prüfe...${mode === "full" ? " (DNS, Ports, TLS, HTTP, Whois, Blacklists — kann einige Sekunden dauern)" : ""}</p>`;
    try {
      if (mode === "full") {
        const data = await api("/api/fullcheck", { host });
        renderFullCheckResult(resultEl, data);
      } else if (mode === "dns") {
        const data = await api("/api/dns", { host, type: fd.get("type") });
        renderDnsResult(resultEl, data);
      } else if (mode === "ptr") {
        const data = await api("/api/reverse-dns", { host });
        renderReverseDnsResult(resultEl, data);
      } else if (mode === "port") {
        const data = await api("/api/port", { host, port: fd.get("port") });
        renderPortResult(resultEl, data);
      } else if (mode === "ssl") {
        const data = await api("/api/ssl", { host, port: fd.get("port") || 443 });
        renderSslResult(resultEl, data);
      } else if (mode === "httpcheck") {
        const data = await api("/api/http-check", { host });
        renderHttpCheckResult(resultEl, data);
      } else if (mode === "whois") {
        const data = await api("/api/whois", { host });
        renderWhoisResult(resultEl, data);
      } else if (mode === "blacklist") {
        const data = await api("/api/blacklist", { host });
        renderBlacklistResult(resultEl, data);
      } else if (mode === "mac") {
        const data = await api("/api/mac-vendor", { mac: host });
        renderMacVendorResult(resultEl, data);
      } else if (mode === "geoip") {
        const data = await api("/api/geoip", { host });
        renderGeoipResult(resultEl, data);
      } else if (mode === "subnet") {
        const data = await api("/api/subnet", { cidr: host });
        renderSubnetResult(resultEl, data);
      }
      if (mode !== "mac" && mode !== "subnet") addRecentHost(host);
    } catch (err) {
      resultEl.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
    } finally {
      submitBtn.disabled = false;
    }
  });
}

function severityClass(sev) {
  return sev === "critical" ? "status-fail" : sev === "warn" ? "status-warn" : "status-info";
}

// Matches the server's RISKY_OPEN_PORTS — only used here to decide chip color, not to gate
// anything: the server already flagged these as issues if open, this just highlights which
// chips those were at a glance without repeating the reasoning.
const RISKY_PORTS = new Set([21, 23, 3306, 3389, 5432]);
function portChipClass(p) {
  if (!p.open) return "port-closed";
  return RISKY_PORTS.has(p.port) ? "port-open-risky" : "port-open-normal";
}

function renderFullCheckResult(el, data) {
  if (data.error) {
    el.innerHTML = `<p class="field-error">${escapeHtml(data.error)}</p>`;
    return;
  }
  const issues = data.issues || [];
  const critical = issues.filter((i) => i.severity === "critical").length;
  const warn = issues.filter((i) => i.severity === "warn").length;
  const summaryClass = critical > 0 ? "status-fail" : warn > 0 ? "status-warn" : "status-ok";
  const summaryText =
    critical > 0
      ? `${critical} kritische(s) Problem(e), ${warn} Warnung(en)`
      : warn > 0
      ? `${warn} Warnung(en)`
      : "Keine Probleme gefunden";
  const anyListed = (data.blacklist.results || []).some((r) => r.listed);

  el.innerHTML = `
    <h2>Gesamt-Check: ${escapeHtml(data.host)}</h2>
    <p class="summary-line ${summaryClass}">${summaryText}</p>
    ${
      issues.length > 0
        ? `<ul class="issue-list">${issues.map((i) => `<li class="${severityClass(i.severity)}">${escapeHtml(i.text)}</li>`).join("")}</ul>`
        : ""
    }

    <h3>DNS</h3>
    <div class="result-row"><span>A-Records</span><span class="mono">${escapeHtml(data.dns.a.join(", ") || "—")}</span></div>
    <div class="result-row"><span>MX-Records</span><span class="mono">${escapeHtml(data.dns.mx.join(", ") || "—")}</span></div>
    <div class="result-row"><span>NS-Records</span><span class="mono">${escapeHtml(data.dns.ns.join(", ") || "—")}</span></div>
    <div class="result-row"><span>SPF</span><span class="${data.dns.spf ? "status-ok" : "status-warn"}">${
    data.dns.spf ? "vorhanden" : "fehlt"
  }</span></div>
    <div class="result-row"><span>DMARC</span><span class="${data.dns.dmarc ? "status-ok" : "status-warn"}">${
    data.dns.dmarc ? "vorhanden" : "fehlt"
  }</span></div>

    <h3>TLS-Zertifikat</h3>
    ${
      data.ssl && !data.ssl.error
        ? `<div class="result-row"><span>Aussteller</span><span>${escapeHtml(data.ssl.issuer)}</span></div>
           <div class="result-row"><span>Gültig bis</span><span class="${
             data.ssl.daysRemaining <= 14 ? "status-fail" : data.ssl.daysRemaining <= 30 ? "status-warn" : ""
           }">${new Date(data.ssl.validTo).toLocaleDateString("de-DE")} (${data.ssl.daysRemaining} Tage)</span></div>
           <div class="result-row"><span>Vertrauenswürdig</span><span class="${
             data.ssl.authorized ? "status-ok" : "status-fail"
           }">${data.ssl.authorized ? "Ja" : "Nein"}</span></div>`
        : `<p class="muted">${escapeHtml((data.ssl && data.ssl.error) || "Nicht verfügbar")}</p>`
    }

    <h3>HTTP-Header</h3>
    ${
      data.http.reachable
        ? `<div class="result-row"><span>HSTS</span><span class="${data.http.hsts ? "status-ok" : "status-warn"}">${
            data.http.hsts ? "Ja" : "Nein"
          }</span></div>
           <div class="result-row"><span>Content-Security-Policy</span><span class="${
             data.http.csp ? "status-ok" : "status-warn"
           }">${data.http.csp ? "Ja" : "Nein"}</span></div>`
        : `<p class="muted">HTTPS nicht erreichbar.</p>`
    }

    <h3>Offene Ports</h3>
    <div class="port-grid">
      ${data.ports
        .map(
          (p) =>
            `<div class="port-chip ${portChipClass(p)}" title="${p.open ? "offen" : "geschlossen"}">${p.port}<span class="muted"> ${escapeHtml(
              p.label
            )}</span></div>`
        )
        .join("")}
    </div>

    <h3>Whois</h3>
    <div class="result-row"><span>Registrar</span><span>${escapeHtml(data.whois.registrar || "unbekannt")}</span></div>
    <div class="result-row"><span>Läuft ab</span><span>${escapeHtml(data.whois.expiryDate || "unbekannt")}</span></div>

    <h3>Blacklists</h3>
    <div class="result-row"><span>Status</span><span class="${anyListed ? "status-fail" : "status-ok"}">${
    anyListed ? "Auf mindestens einer Liste gelistet" : `Sauber (${(data.blacklist.results || []).length} Listen geprüft)`
  }</span></div>
  `;
}

function renderMacVendorResult(el, data) {
  if (data.error) {
    el.innerHTML = `<p class="field-error">${escapeHtml(data.error)}</p>`;
    return;
  }
  el.innerHTML = `
    <h2>${escapeHtml(data.mac)}</h2>
    ${
      data.vendor
        ? `<div class="result-row"><span>Hersteller</span><span class="status-ok">${escapeHtml(data.vendor)}</span></div>`
        : `<p class="muted">Kein Hersteller gefunden (unbekannter oder privater/randomisierter OUI-Präfix).</p>`
    }
  `;
}

function renderGeoipResult(el, data) {
  if (data.error) {
    el.innerHTML = `<p class="field-error">${escapeHtml(data.error)}</p>`;
    return;
  }
  el.innerHTML = `
    <h2>${escapeHtml(data.host)}${data.ip && data.ip !== data.host ? ` (${escapeHtml(data.ip)})` : ""}</h2>
    ${
      !data.found
        ? `<p class="muted">Keine GeoIP-Daten gefunden (private/lokale Adresse oder unbekannt).</p>`
        : `<div class="result-row"><span>Land</span><span class="mono">${escapeHtml(data.country || "—")}</span></div>
           <div class="result-row"><span>Region</span><span class="mono">${escapeHtml(data.region || "—")}</span></div>
           <div class="result-row"><span>Stadt</span><span class="mono">${escapeHtml(data.city || "—")}</span></div>
           <div class="result-row"><span>Zeitzone</span><span class="mono">${escapeHtml(data.timezone || "—")}</span></div>`
    }
  `;
}

function renderSubnetResult(el, data) {
  if (data.error) {
    el.innerHTML = `<p class="field-error">${escapeHtml(data.error)}</p>`;
    return;
  }
  el.innerHTML = `
    <h2>${escapeHtml(data.input)}</h2>
    <div class="result-row"><span>Netzwerk-Adresse</span><span class="mono">${escapeHtml(data.networkAddress)}</span></div>
    <div class="result-row"><span>Broadcast-Adresse</span><span class="mono">${escapeHtml(data.broadcastAddress || "—")}</span></div>
    <div class="result-row"><span>Subnetzmaske</span><span class="mono">${escapeHtml(data.subnetMask)}</span></div>
    <div class="result-row"><span>Wildcard-Maske</span><span class="mono">${escapeHtml(data.wildcardMask)}</span></div>
    <div class="result-row"><span>Nutzbare Hosts</span><span class="mono">${data.usableHosts}</span></div>
    <div class="result-row"><span>Erster nutzbarer Host</span><span class="mono">${escapeHtml(data.usableFirst)}</span></div>
    <div class="result-row"><span>Letzter nutzbarer Host</span><span class="mono">${escapeHtml(data.usableLast)}</span></div>
  `;
}

function renderDnsResult(el, data) {
  if (data.error) {
    el.innerHTML = `<p class="field-error">${escapeHtml(data.error)}</p>`;
    return;
  }
  el.innerHTML = `
    <h2>${escapeHtml(data.type)}-Records für ${escapeHtml(data.host)}</h2>
    ${
      data.records.length === 0
        ? `<p class="muted">Keine Einträge gefunden.</p>`
        : `<ul class="result-list">${data.records.map((r) => `<li class="mono">${escapeHtml(r)}</li>`).join("")}</ul>`
    }
  `;
}

function renderReverseDnsResult(el, data) {
  if (data.error) {
    el.innerHTML = `<p class="field-error">${escapeHtml(data.error)}</p>`;
    return;
  }
  el.innerHTML = `
    <h2>${escapeHtml(data.host)}${data.ip && data.ip !== data.host ? ` (${escapeHtml(data.ip)})` : ""}</h2>
    ${
      data.hostnames.length === 0
        ? `<p class="muted">Kein PTR-Eintrag gefunden.</p>`
        : `<ul class="result-list">${data.hostnames.map((h) => `<li class="mono">${escapeHtml(h)}</li>`).join("")}</ul>`
    }
  `;
}

function renderPortResult(el, data) {
  el.innerHTML = `
    <h2>${escapeHtml(data.host)}:${data.port}</h2>
    <p class="${data.open ? "status-ok" : "status-fail"}">${
    data.open ? `Offen (${data.latencyMs} ms)` : `Geschlossen / nicht erreichbar${data.error ? " — " + escapeHtml(data.error) : ""}`
  }</p>
  `;
}

function renderSslResult(el, data) {
  if (data.error) {
    el.innerHTML = `<p class="field-error">${escapeHtml(data.error)}</p>`;
    return;
  }
  const expiring = data.daysRemaining <= 14;
  el.innerHTML = `
    <h2>${escapeHtml(data.host)}:${data.port}</h2>
    <div class="result-row"><span>Aussteller</span><span>${escapeHtml(data.issuer)}</span></div>
    <div class="result-row"><span>Subjekt</span><span>${escapeHtml(data.subject)}</span></div>
    <div class="result-row"><span>Gültig ab</span><span>${new Date(data.validFrom).toLocaleDateString("de-DE")}</span></div>
    <div class="result-row"><span>Gültig bis</span><span class="${expiring ? "status-fail" : ""}">${new Date(
    data.validTo
  ).toLocaleDateString("de-DE")} (${data.daysRemaining} Tage)</span></div>
    <div class="result-row"><span>Vertrauenswürdig</span><span class="${data.authorized ? "status-ok" : "status-fail"}">${
    data.authorized ? "Ja" : "Nein" + (data.authorizationError ? " — " + escapeHtml(data.authorizationError) : "")
  }</span></div>
  `;
}

function renderHttpCheckResult(el, data) {
  const h = data.https;
  const r = data.httpRedirect;
  if (!h.reachable) {
    el.innerHTML = `<p class="field-error">HTTPS nicht erreichbar${h.error ? " — " + escapeHtml(h.error) : ""}</p>`;
    return;
  }
  const row = (label, ok, extra) =>
    `<div class="result-row"><span>${label}</span><span class="${ok ? "status-ok" : "status-fail"}">${
      ok ? "Ja" : "Nein"
    }${extra ? " " + extra : ""}</span></div>`;
  el.innerHTML = `
    <h2>${escapeHtml(data.host)}</h2>
    <div class="result-row"><span>HTTP-Status</span><span class="mono">${h.statusCode}</span></div>
    ${row("HTTP → HTTPS Weiterleitung", r.redirectsToHttps)}
    ${row("Strict-Transport-Security (HSTS)", h.hsts)}
    ${row("X-Content-Type-Options", h.xContentTypeOptions)}
    ${row("X-Frame-Options", h.xFrameOptions)}
    ${row("Content-Security-Policy", h.csp)}
    ${row("Referrer-Policy", h.referrerPolicy)}
    ${h.server ? `<div class="result-row"><span>Server-Header</span><span class="mono">${escapeHtml(h.server)}</span></div>` : ""}
  `;
}

function renderWhoisResult(el, data) {
  if (data.error) {
    el.innerHTML = `<p class="field-error">${escapeHtml(data.error)}</p>`;
    return;
  }
  el.innerHTML = `
    <h2>Whois für ${escapeHtml(data.host)}</h2>
    <pre class="whois-output">${escapeHtml(data.raw || "Keine Daten erhalten.")}</pre>
  `;
}

function renderBlacklistResult(el, data) {
  if (data.error) {
    el.innerHTML = `<p class="field-error">${escapeHtml(data.error)}</p>`;
    return;
  }
  const anyListed = data.results.some((r) => r.listed);
  el.innerHTML = `
    <h2>${escapeHtml(data.host)} (${escapeHtml(data.ip)})</h2>
    ${
      anyListed
        ? `<p class="status-fail">Auf mindestens einer Blacklist gelistet</p>`
        : `<p class="status-ok">Auf keiner geprüften Blacklist gelistet</p>`
    }
    ${data.results
      .map(
        (r) =>
          `<div class="result-row"><span>${escapeHtml(r.label || r.list)}</span><span class="${
            r.listed ? "status-fail" : "status-ok"
          }">${r.listed ? "Gelistet" : "Sauber"}</span></div>`
      )
      .join("")}
  `;
}

render();
