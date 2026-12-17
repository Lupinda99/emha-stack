function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

const STATE_LABELS = { up: "Betriebsbereit", down: "Gestört", flapping: "Instabil", unknown: "Unbekannt" };
const STATE_BADGE = { up: "st-ok", down: "st-crit", flapping: "st-warn", unknown: "" };

function barColor(percent) {
  if (percent == null) return "var(--border)";
  if (percent >= 99.5) return "var(--ok)";
  if (percent >= 95) return "var(--warn)";
  return "var(--danger)";
}

function dailyBarHtml(bars) {
  return `<div class="uptime-bar" role="img" aria-label="Verfügbarkeit der letzten ${bars.length} Tage">
    ${bars.map((b) => `<span class="uptime-bar-seg" style="background:${barColor(b.percent)}" title="${new Date(b.dayStart).toLocaleDateString("de-DE")}: ${b.percent == null ? "keine Daten" : b.percent.toFixed(1) + "%"}"></span>`).join("")}
  </div>`;
}

// Ein Logo, das es nicht gibt (404) oder das kaputt ist, bleibt einfach versteckt — kein
// natives Bild-Platzhaltersymbol, kein Inline-Handler (CSP `script-src 'self'`).
// `shown` wird erst aufgerufen, wenn das Bild wirklich geladen ist — ohne hinterlegtes Logo
// (404) bleibt alles verborgen, auch eine Beschriftung wie „betreut von“.
function wireLogo(img, url, alt, shown) {
  if (!url) {
    img.hidden = true;
    return;
  }
  img.alt = alt;
  img.addEventListener("error", () => { img.hidden = true; });
  img.addEventListener("load", () => {
    img.hidden = false;
    if (shown) shown();
  });
  img.src = url;
}

// Die öffentliche Seite lädt dialog.js nicht (kein Konto, kein Dialog): eigene kurze Fassung der Texte aus
// friendlyFetchError, in „Sie“-Form für Endkunden.
function friendlyPublicError(err, status) {
  if (status >= 502 && status <= 504) return "Der Dienst ist gerade kurz nicht erreichbar. Bitte versuchen Sie es in einigen Sekunden noch einmal.";
  if (status === 429) return "Zu viele Aufrufe in kurzer Zeit. Bitte warten Sie einen Moment und laden Sie die Seite dann neu.";
  if (status >= 500) return "Die Statusseite ist gerade nicht verfügbar. Bitte versuchen Sie es später noch einmal.";
  if (status) return "Die Statusseite konnte nicht geladen werden. Bitte laden Sie die Seite neu und versuchen Sie es später noch einmal.";
  return "Die Statusseite konnte nicht geladen werden. Bitte prüfen Sie Ihre Verbindung und laden Sie die Seite neu.";
}

async function init() {
  const token = location.pathname.split("/").filter(Boolean).pop();
  const main = document.getElementById("public-main");
  try {
    // Ohne Kennung in der Adresse (Datei direkt aufgerufen, /public.html) gibt es nichts zu laden — vorher
    // ging eine Abfrage nach /api/public/public.html raus und endete als 404 in der Konsole.
    if (!token || /\.html?$/i.test(token)) throw new Error("Diese Statusseite gibt es nicht (mehr).");
    let res;
    try {
      res = await fetch(`/api/public/${token}`);
    } catch (e) {
      throw new Error(friendlyPublicError(e));
    }
    if (!res.ok) throw new Error(res.status === 404 ? "Diese Statusseite gibt es nicht (mehr)." : friendlyPublicError(null, res.status));
    const data = await res.json();
    document.title = data.title;
    document.getElementById("page-title").textContent = data.title;
    wireLogo(document.getElementById("customer-logo"), data.logoUrl, `Logo — ${data.title}`);
    if (data.operatorLogoUrl) {
      wireLogo(document.getElementById("operator-logo"), data.operatorLogoUrl, "Logo des betreuenden IT-Betriebs", () => {
        document.getElementById("public-footer").hidden = false;
      });
    }

    const maintenanceActive = data.maintenance.filter((m) => m.active);
    main.innerHTML = `
      ${data.incidents.length > 0 ? `<div class="callout callout-danger mb-4"><strong>Aktuelle Störung${data.incidents.length > 1 ? "en" : ""}</strong>${data.incidents.map((i) => `<div>${escapeHtml(i.title)}</div>`).join("")}</div>` : ""}
      ${maintenanceActive.length > 0 ? `<div class="callout callout-warn mb-4"><strong>Geplante Wartung läuft</strong>${maintenanceActive.map((m) => `<div>${escapeHtml(m.title)}</div>`).join("")}</div>` : ""}
      ${
        data.monitors.length === 0
          ? `<div class="empty-state"><h2>Keine Dienste sichtbar</h2></div>`
          : data.monitors
              .map(
                (m) => `<section class="card mb-3">
          <div class="toolbar">
            <strong>${escapeHtml(m.name)}</strong>
            <span class="badge ${STATE_BADGE[m.state] || ""}">${STATE_LABELS[m.state] || m.state}</span>
            <span class="spacer"></span>
            <span class="muted">${m.availability.d90 != null ? m.availability.d90.toFixed(2) + "% (90 Tage)" : ""}</span>
          </div>
          ${dailyBarHtml(m.dailyBars)}
        </section>`
              )
              .join("")
      }
    `;
  } catch (err) {
    main.innerHTML = `<div class="empty-state"><h2>Nicht verfügbar</h2><p>${escapeHtml(err.message)}</p></div>`;
  }
}

init();
