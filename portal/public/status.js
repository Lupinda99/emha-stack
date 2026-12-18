// Status im Kundenportal (P9 portal-eins): Zustand der Dienste, die status für diesen Kunden als
// „Im Kundenportal zeigen“ markiert hat. Jeder Zustand mit Zeichen UND Wort (nie nur Farbe), jede
// Ausgabe über textContent. Die reine Aufbereitung liegt in window.portalStatusView (ohne DOM,
// damit portal/test/portal-eins.test.js sie prüfen kann).
"use strict";
(function () {
  const STATES = {
    up: { glyph: "✓", label: "In Betrieb", className: "badge st-ok" },
    down: { glyph: "✕", label: "Gestört", className: "badge st-crit" },
    flapping: { glyph: "!", label: "Eingeschränkt", className: "badge st-warn" },
    maintenance: { glyph: "◷", label: "Wartung", className: "badge badge-info" },
    unknown: { glyph: "–", label: "Noch keine Daten", className: "badge" },
  };
  const WEEKDAYS = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];

  function stateBadge(state, label) {
    const s = Object.prototype.hasOwnProperty.call(STATES, state) ? STATES[state] : STATES.unknown;
    return { glyph: s.glyph, label: label || s.label, className: s.className };
  }

  function percent(value) {
    if (value == null || !Number.isFinite(Number(value))) return "noch keine Daten";
    return `${new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value))} %`;
  }

  function plural(n, one, many) {
    return n === 1 ? one : many;
  }

  // Zusammenfassung über der Tabelle: Ton (für die Kante), Zeichen und ein ganzer Satz.
  function summaryText(summary) {
    const s = summary || {};
    const total = Number(s.total) || 0;
    if (!total) return { tone: "", glyph: "–", text: "Für Ihr Unternehmen sind noch keine Dienste im Kundenportal freigegeben." };
    if (s.problems > 0) {
      return { tone: "callout-danger", glyph: "✕", text: `${s.problems} von ${total} ${plural(total, "Dienst", "Diensten")} ${plural(s.problems, "ist", "sind")} gestört oder eingeschränkt. Wir kümmern uns darum.` };
    }
    if (s.maintenance > 0) {
      return { tone: "callout-warn", glyph: "◷", text: `${s.maintenance} von ${total} ${plural(total, "Dienst", "Diensten")} ${plural(s.maintenance, "ist", "sind")} gerade in einer geplanten Wartung.` };
    }
    if (s.ok === total) return { tone: "callout-ok", glyph: "✓", text: total === 1 ? "Ihr Dienst ist in Betrieb." : `Alle ${total} Dienste sind in Betrieb.` };
    return { tone: "", glyph: "–", text: "Für einen Teil der Dienste liegen noch keine Messwerte vor." };
  }

  function hhmm(minute) {
    const m = ((Number(minute) % 1440) + 1440) % 1440;
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  }

  function dateTime(ms) {
    if (!ms) return "";
    try {
      return new Date(ms).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" });
    } catch {
      return "";
    }
  }

  function windowText(w) {
    if (w.kind === "weekly") {
      // Wöchentliche Fenster gelten in ihrer Zeitzone (status: Vorgabe Europe/Berlin). Ältere Fenster
      // laufen noch in Weltzeit -- dann steht die Zone dabei, sonst läse der Kunde eine um 1–2 Stunden
      // falsche Uhrzeit (Review Welle B).
      const zone = w.tz && w.tz !== "Europe/Berlin" ? (w.tz === "UTC" ? " (Weltzeit, UTC)" : ` (${w.tz})`) : "";
      return `Jeden ${WEEKDAYS[w.weekday] || "Tag"}, ${hhmm(w.startMinute)}–${hhmm(Number(w.startMinute) + Number(w.durationMinutes))} Uhr${zone}`;
    }
    return `${dateTime(w.startTs)} bis ${dateTime(w.endTs)}`;
  }

  window.portalStatusView = { stateBadge, percent, summaryText, windowText, STATES };

  // --- Seite ----------------------------------------------------------------------------------------
  if (typeof document === "undefined" || !window.portalCommon) return;
  const C = window.portalCommon;
  const REFRESH_MS = 60 * 1000;

  function badgeEl(state, label) {
    const b = stateBadge(state, label);
    return signedBadge(b.className, b.glyph, b.label);
  }

  function renderMonitors(list) {
    const body = document.getElementById("monitors");
    body.textContent = "";
    for (const m of list) {
      const tr = C.el("tr");
      tr.appendChild(C.el("td", {}, m.name));
      const stateTd = C.el("td");
      stateTd.appendChild(badgeEl(m.state, m.stateLabel));
      if (m.incidentSince && m.state !== "maintenance") stateTd.appendChild(C.el("div", { className: "muted" }, `Störung seit ${dateTime(m.incidentSince)}`));
      tr.appendChild(stateTd);
      tr.appendChild(C.el("td", {}, m.since ? dateTime(m.since) : "–"));
      tr.appendChild(C.el("td", { className: "num cell-nowrap" }, percent(m.availability30d)));
      body.appendChild(tr);
    }
    C.cardTable(body.closest("table"), { title: "Dienst", status: "Zustand" });
    document.getElementById("monitors-section").hidden = list.length === 0;
  }

  function signedBadge(className, glyph, label) {
    const span = C.el("span", { className });
    span.appendChild(C.el("span", { "aria-hidden": "true" }, `${glyph} `));
    span.appendChild(document.createTextNode(label));
    return span;
  }

  function renderIncidents(list) {
    const body = document.getElementById("incidents");
    body.textContent = "";
    for (const i of list) {
      const tr = C.el("tr");
      const main = C.el("td");
      main.appendChild(C.el("strong", {}, i.title));
      if (i.message) main.appendChild(C.el("div", { className: "pre-wrap" }, i.message));
      if (i.updatedAt && i.updatedAt !== i.since) main.appendChild(C.el("div", { className: "muted" }, `zuletzt aktualisiert ${dateTime(i.updatedAt)}`));
      tr.appendChild(main);
      tr.appendChild(C.el("td", {}, dateTime(i.since)));
      const state = C.el("td");
      state.appendChild(signedBadge("badge st-warn", "!", i.statusLabel));
      tr.appendChild(state);
      body.appendChild(tr);
    }
    C.cardTable(body.closest("table"), { title: "Meldung", status: "Stand" });
    document.getElementById("incidents-section").hidden = list.length === 0;
  }

  function renderMaintenance(list) {
    const body = document.getElementById("maintenance");
    body.textContent = "";
    for (const w of list) {
      const tr = C.el("tr");
      tr.appendChild(C.el("td", {}, w.title));
      tr.appendChild(C.el("td", {}, windowText(w)));
      tr.appendChild(C.el("td", {}, w.appliesTo && w.appliesTo.length ? w.appliesTo.join(", ") : "alle Dienste"));
      const state = C.el("td");
      state.appendChild(signedBadge(w.active ? "badge badge-info" : "badge", w.active ? "◷" : "–", w.activeLabel || (w.active ? "läuft gerade" : "geplant")));
      tr.appendChild(state);
      body.appendChild(tr);
    }
    C.cardTable(body.closest("table"), { title: "Wartung", status: "Stand" });
    document.getElementById("maintenance-section").hidden = list.length === 0;
  }

  let timer = null;
  async function load() {
    const r = await C.api("GET", "/api/status");
    document.getElementById("loading").hidden = true;
    if (r.status === 404) {
      document.getElementById("off").hidden = false;
      return;
    }
    if (!r.ok) {
      window.stackDialog.error(r.error);
      return;
    }
    const d = r.data;
    const summary = summaryText(d.summary);
    const summaryEl = document.getElementById("summary");
    summaryEl.className = `callout ${summary.tone}`.trim();
    summaryEl.textContent = "";
    summaryEl.appendChild(C.el("span", { "aria-hidden": "true" }, `${summary.glyph} `));
    summaryEl.appendChild(document.createTextNode(summary.text));
    summaryEl.hidden = false;
    renderMonitors(d.monitors || []);
    renderIncidents(d.incidents || []);
    renderMaintenance(d.maintenance || []);
    document.getElementById("status-time").textContent = dateTime(Date.now());
    document.getElementById("status-hint").hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (document.visibilityState === "visible") load();
      else document.addEventListener("visibilitychange", function again() {
        if (document.visibilityState !== "visible") return;
        document.removeEventListener("visibilitychange", again);
        load();
      });
    }, REFRESH_MS);
  }

  C.requireMe().then((me) => {
    if (!me) return;
    // Bereich für den Kunden nicht freigeschaltet (Adresse von Hand aufgerufen): gar nicht erst fragen – der Server
    // antwortet dort mit 404, und das stünde als rote Zeile in der Browser-Konsole.
    if (!(me.sections || []).includes("status")) {
      document.getElementById("loading").hidden = true;
      document.getElementById("off").hidden = false;
      return;
    }
    load();
  });
})();
