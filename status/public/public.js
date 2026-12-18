function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str ?? "";
  return d.innerHTML;
}

// Zustand je Dienst: Zeichen UND Wort (nie nur Farbe), Stufe aus der Zustandsleiter in tokens.css.
const STATE_LABELS = { up: "✓ Betriebsbereit", down: "✕ Gestört", flapping: "! Instabil", unknown: "– Unbekannt" };
const STATE_BADGE = { up: "st-ok", down: "st-crit", flapping: "st-warn", unknown: "st-none" };

// Schwellen der Tagessegmente (Verfügbarkeit des Tages in Prozent): ab 99,5 in Ordnung, ab 95 auffällig, darunter Ausfall.
const LOW_PERCENT = 99.5;
const BAD_PERCENT = 95;

function barLevel(percent) {
  if (percent == null) return "st-none";
  if (percent >= LOW_PERCENT) return "st-ok";
  if (percent >= BAD_PERCENT) return "st-warn";
  return "st-crit";
}

function fmtPercent(value, digits) {
  return value.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits }) + " %";
}
function fmtDay(ts) {
  return new Date(ts).toLocaleDateString("de-DE");
}

// Balken der letzten Tage. Jedes Segment trägt die Stufe als Klasse (kein Inline-Style) UND eine Form: Segmente unter
// 99,5 % sind höher und schraffiert (.is-low), Tage ohne Daten niedriger – die Farbe kommt nur dazu. Datum und Wert
// stehen im Tooltip UND im Text darunter (dailyNoteHtml), nicht nur im Tooltip.
function dailyBarHtml(bars) {
  return `<div class="uptime-bar" role="img" aria-label="Verfügbarkeit der letzten ${bars.length} Tage">
    ${bars.map((b) => {
      const level = barLevel(b.percent);
      const low = level === "st-warn" || level === "st-crit";
      return `<span class="uptime-bar-seg ${level}${low ? " is-low" : ""}" title="${fmtDay(b.dayStart)}: ${b.percent == null ? "keine Daten" : fmtPercent(b.percent, 1)}"></span>`;
    }).join("")}
  </div>`;
}

// Zeitachse unter dem Balken (erstes Datum links, „Heute“ rechts) und, wenn es Tage unter 99,5 % gab, ein Satz mit
// Anzahl, letztem Tag und Wert – so ist die Auffälligkeit auch ohne Mauszeiger und ohne Farbe zu lesen.
function dailyNoteHtml(bars) {
  if (bars.length === 0) return "";
  const low = bars.filter((b) => b.percent != null && b.percent < LOW_PERCENT);
  const last = low[low.length - 1];
  const note = low.length === 0
    ? ""
    : `<p class="uptime-note small"><span aria-hidden="true">!</span> ${low.length === 1 ? "1 Tag" : `${low.length} Tage`} unter ${fmtPercent(LOW_PERCENT, 1)}, zuletzt am ${fmtDay(last.dayStart)} (${fmtPercent(last.percent, 1)}).</p>`;
  return `<div class="uptime-axis muted small" aria-hidden="true"><span>${fmtDay(bars[0].dayStart)}</span><span>Heute</span></div>${note}`;
}

// Gesamtzeile oben: Zeichen + Wort in Sie-Form, Stufe wie beim Einzeldienst. Die Meldungen zu Störungen und Wartung
// stehen darunter als eigene Hinweise.
const OVERALL_STATE_CLASS = { danger: "st-crit", warn: "st-warn", none: "st-none", ok: "st-ok" };
function overallHtml(data, maintenanceActive) {
  if (data.monitors.length === 0) return "";
  const down = data.monitors.filter((m) => m.state === "down").length;
  const flapping = data.monitors.filter((m) => m.state === "flapping").length;
  const unknown = data.monitors.filter((m) => m.state === "unknown").length;
  let level, mark, text;
  if (down > 0 || data.incidents.length > 0) {
    level = "danger"; mark = "✕";
    if (down === 1) text = "Ein Dienst ist gestört.";
    else if (down > 1) text = `${down} Dienste sind gestört.`;
    else text = "Es liegt eine Störung vor.";
  } else if (flapping > 0) {
    level = "warn"; mark = "!";
    text = flapping === 1 ? "Ein Dienst ist instabil." : `${flapping} Dienste sind instabil.`;
  } else if (maintenanceActive.length > 0) {
    level = "warn"; mark = "!"; text = "Geplante Wartung läuft.";
  } else if (unknown === data.monitors.length) {
    level = "none"; mark = "–"; text = "Der Zustand der Dienste ist noch nicht bekannt.";
  } else if (unknown > 0) {
    level = "none"; mark = "–"; text = "Alle geprüften Dienste sind betriebsbereit. Bei einzelnen Diensten liegt noch kein Ergebnis vor.";
  } else {
    level = "ok"; mark = "✓"; text = data.monitors.length === 1 ? "Der Dienst ist betriebsbereit." : "Alle Dienste sind betriebsbereit.";
  }
  const st = OVERALL_STATE_CLASS[level];
  // „Noch unbekannt“ bekommt die neutrale Hinweiskarte, nicht die grüne – Grün hieße „in Ordnung“.
  const box = level === "none" ? "callout" : `callout callout-${level}`;
  return `<div class="${box} status-overall ${st}" role="status"><strong class="st-text ${st}"><span aria-hidden="true">${mark}</span> ${escapeHtml(text)}</strong></div>`;
}

function legendHtml() {
  return `<div class="uptime-legend muted small" aria-label="Legende zu den Balken">
    <span class="uptime-legend-item"><span class="uptime-key st-ok"></span>✓ ab ${fmtPercent(LOW_PERCENT, 1)}</span>
    <span class="uptime-legend-item"><span class="uptime-key st-warn is-low"></span>! ${fmtPercent(BAD_PERCENT, 0)} bis unter ${fmtPercent(LOW_PERCENT, 1)}</span>
    <span class="uptime-legend-item"><span class="uptime-key st-crit is-low"></span>✕ unter ${fmtPercent(BAD_PERCENT, 0)}</span>
    <span class="uptime-legend-item"><span class="uptime-key st-none"></span>– keine Daten</span>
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

function setTitle(text) {
  if (window.stack && window.stack.setPageTitle) window.stack.setPageTitle(text);
  else document.title = text;
}

async function init() {
  const token = location.pathname.split("/").filter(Boolean).pop();
  const main = document.getElementById("public-main");
  setTitle("Status");
  try {
    // Ohne Kennung in der Adresse (Datei direkt aufgerufen, /public.html) gibt es nichts zu laden — vorher
    // ging eine Abfrage nach /api/public/public.html raus und endete als 404 in der Konsole. Mit unbekannter
    // Kennung liefert schon der Server die „Seite nicht gefunden“-Seite; das hier fängt nur den Rest ab.
    if (!token || /\.html?$/i.test(token)) throw new Error("Diese Statusseite gibt es nicht (mehr).");
    let res;
    try {
      res = await fetch(`/api/public/${token}`);
    } catch (e) {
      throw new Error(friendlyPublicError(e));
    }
    if (!res.ok) throw new Error(res.status === 404 ? "Diese Statusseite gibt es nicht (mehr)." : friendlyPublicError(null, res.status));
    const data = await res.json();
    setTitle(data.title);
    wireLogo(document.getElementById("customer-logo"), data.logoUrl, `Logo — ${data.title}`);
    if (data.operatorLogoUrl) {
      wireLogo(document.getElementById("operator-logo"), data.operatorLogoUrl, "Logo des betreuenden IT-Betriebs", () => {
        document.getElementById("public-footer").hidden = false;
      });
    }

    const maintenanceActive = data.maintenance.filter((m) => m.active);
    main.innerHTML = `
      <header class="view-header">
        <div>
          <h1>${escapeHtml(data.title)}</h1>
          <p>Aktueller Zustand Ihrer Dienste und ihre Verfügbarkeit in den letzten 90 Tagen.</p>
        </div>
      </header>
      ${overallHtml(data, maintenanceActive)}
      ${data.incidents.length > 0 ? `<div class="callout callout-danger"><strong>Aktuelle Störung${data.incidents.length > 1 ? "en" : ""}</strong>${data.incidents.map((i) => `<div>${escapeHtml(i.title)}</div>`).join("")}</div>` : ""}
      ${maintenanceActive.length > 0 ? `<div class="callout callout-warn"><strong>Geplante Wartung läuft</strong>${maintenanceActive.map((m) => `<div>${escapeHtml(m.title)}</div>`).join("")}</div>` : ""}
      ${
        data.monitors.length === 0
          ? `<div class="empty-state"><h2>Keine Dienste sichtbar</h2></div>`
          : data.monitors
              .map(
                (m) => `<section class="card">
          <div class="toolbar">
            <strong>${escapeHtml(m.name)}</strong>
            <span class="badge ${STATE_BADGE[m.state] || "st-none"}">${STATE_LABELS[m.state] || escapeHtml(m.state)}</span>
            <span class="spacer"></span>
            <span class="muted">${m.availability.d90 != null ? fmtPercent(m.availability.d90, 2) + " (90 Tage)" : ""}</span>
          </div>
          ${dailyBarHtml(m.dailyBars)}
          ${dailyNoteHtml(m.dailyBars)}
        </section>`
              )
              .join("") + legendHtml()
      }
    `;
  } catch (err) {
    setTitle("Nicht verfügbar");
    main.innerHTML = `<div class="empty-state"><h2>Nicht verfügbar</h2><p>${escapeHtml(err.message)}</p></div>`;
  }
}

init();
