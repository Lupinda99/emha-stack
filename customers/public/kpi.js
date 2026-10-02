// Überblick der Kundenakte: Kacheln „auf einen Blick", Risikoliste und die Zeilen der
// Werkzeug-Kacheln (lesbare Metazeile statt roher Schlüssel, seit 2026-09-23).
// Kacheln „auf einen Blick" (Vertrag Übersicht-Runde 2026-09-22, Abschnitt 4):
// Offene Tickets · Doku-Reifegrad · Monitoring · Verträge/Kontingent. Sie werden aus derselben
// Cockpit-Antwort abgeleitet, die auch die Werkzeug-Kacheln füllt (/api/customers/:id/cockpit) —
// kein zusätzlicher Aufruf, keine neuen Endpunkte in den Modulen.
//
// Reine Funktion ohne DOM, damit sie im Browser (window.customersKpi) UND in node --test läuft.
// Jede Kachel trägt ihren Zustand als Zeichen UND Wort (sign + sub), nie nur als Farbe.
(function (root) {
  "use strict";

  const KPI_TILES = [
    { key: "tickets", slug: "tickets", label: "Offene Tickets" },
    { key: "doku", slug: "doku", label: "Doku-Reifegrad" },
    { key: "monitoring", slug: "status", label: "Monitoring" },
    { key: "contracts", slug: "tickets", label: "Verträge/Kontingent" },
  ];

  function findItem(app, re) {
    return app && app.ok && Array.isArray(app.items) ? app.items.find((i) => re.test(i.label)) || null : null;
  }
  function itemsOfKind(app, kinds) {
    return app && app.ok && Array.isArray(app.items) ? app.items.filter((i) => kinds.includes(i.kind)) : [];
  }
  function num(v) {
    return typeof v === "number" && Number.isFinite(v) ? v : Number.parseInt(String(v ?? ""), 10) || 0;
  }
  function plural(n, one, many) {
    return `${n} ${n === 1 ? one : many}`;
  }

  // Deep-Link-Konvention der Console: `?customer=<centralId>`. Links aus der Modulantwort tragen
  // den Kunden schon (tickets/status hängen ihn an); ohne Link führt die Kachel auf die Startseite
  // des Moduls mit dem Parameter.
  function deepLink(item, slug, centralId, appUrl) {
    if (item && item.url) return item.url;
    const base = typeof appUrl === "function" ? appUrl(slug) : null;
    return base ? `${String(base).replace(/\/+$/, "")}/?customer=${encodeURIComponent(centralId)}` : null;
  }

  // Zustand für ein Modul, das gar nicht antworten konnte oder das der Nutzer nicht sehen darf.
  function unavailable(app) {
    if (!app) return { state: "none", sign: "–", value: "—", sub: "kein Zugriff" };
    if (!app.ok) return { state: "down", sign: "✕", value: "—", sub: "nicht erreichbar" };
    return null;
  }

  function ticketsTile(app, ctx) {
    const off = unavailable(app);
    if (off) return off;
    const open = findItem(app, /^offene tickets$/i);
    const total = findItem(app, /^tickets gesamt$/i);
    const tickets = itemsOfKind(app, ["ticket"]);
    const crit = tickets.filter((t) => t.severity === "critical").length;
    const warn = tickets.filter((t) => t.severity === "warning").length;
    const n = open ? num(open.value) : tickets.length;
    let state = n ? "neutral" : "ok";
    let sign = n ? "" : "✓";
    let sub = total ? `${num(total.value)} gesamt` : n ? "" : "nichts offen";
    if (crit) {
      state = "crit";
      sign = "✕";
      sub = `${plural(crit, "Ticket", "Tickets")} SLA verletzt`;
    } else if (warn) {
      state = "warn";
      sign = "!";
      sub = `${plural(warn, "Ticket", "Tickets")} SLA bald fällig`;
    }
    if (!app.known && !n) sub = "noch nicht angelegt";
    return { state, sign, value: String(n), sub, url: deepLink(open, "tickets", ctx.centralId, ctx.appUrl) };
  }

  function dokuTile(app, ctx) {
    const off = unavailable(app);
    if (off) return off;
    if (!app.known) return { state: "none", sign: "–", value: "—", sub: "nicht angebunden", url: deepLink(null, "doku", ctx.centralId, ctx.appUrl) };
    const maturity = findItem(app, /reifegrad/i);
    const devices = findItem(app, /^geräte$/i);
    const alarms = findItem(app, /offene alarme/i);
    const parts = [];
    if (devices) parts.push(plural(num(devices.value), "Gerät", "Geräte"));
    let state = "neutral";
    let sign = "";
    if (alarms && num(alarms.value) > 0) {
      state = alarms.severity === "critical" ? "crit" : "warn";
      sign = state === "crit" ? "✕" : "!";
      parts.unshift(plural(num(alarms.value), "offener Alarm", "offene Alarme"));
    }
    if (!maturity) parts.push("Reifegrad nicht gemeldet");
    return {
      state,
      sign,
      value: maturity ? String(maturity.value) : "—",
      sub: parts.join(" · "),
      url: deepLink(maturity || devices, "doku", ctx.centralId, ctx.appUrl),
    };
  }

  function monitoringTile(app, ctx) {
    const off = unavailable(app);
    if (off) return off;
    if (!app.known) return { state: "none", sign: "–", value: "—", sub: "nicht angebunden", url: deepLink(null, "status", ctx.centralId, ctx.appUrl) };
    const monitors = findItem(app, /überwachte dienste/i);
    const alerts = itemsOfKind(app, ["alarm", "backup"]).filter((i) => i.severity === "critical" || i.severity === "warning");
    const count = monitors ? num(monitors.value) : 0;
    const sub = plural(count, "überwachter Dienst", "überwachte Dienste");
    if (alerts.length) {
      const crit = alerts.some((a) => a.severity === "critical");
      return {
        state: crit ? "crit" : "warn",
        sign: crit ? "✕" : "!",
        value: plural(alerts.length, "Störung", "Störungen"),
        sub,
        url: deepLink(alerts[0], "status", ctx.centralId, ctx.appUrl),
      };
    }
    if (!count) return { state: "none", sign: "–", value: "—", sub: "nichts überwacht", url: deepLink(monitors, "status", ctx.centralId, ctx.appUrl) };
    return { state: "ok", sign: "✓", value: "in Ordnung", sub, url: deepLink(monitors, "status", ctx.centralId, ctx.appUrl) };
  }

  function contractsTile(app, ctx) {
    const off = unavailable(app);
    if (off) return off;
    const active = findItem(app, /^aktive verträge$/i);
    const contracts = itemsOfKind(app, ["contract"]);
    const n = active ? num(active.value) : contracts.length;
    const url = deepLink(active, "tickets", ctx.centralId, ctx.appUrl);
    if (!n) return { state: "none", sign: "–", value: "kein Vertrag", sub: "", url };
    const over = contracts.find((c) => c.severity === "warning" || c.severity === "critical");
    const first = over || contracts[0];
    const sub = [plural(n, "aktiver Vertrag", "aktive Verträge"), first ? first.label : ""].filter(Boolean).join(" · ");
    if (over) return { state: "warn", sign: "!", value: valueText(over), sub, url };
    return { state: "neutral", sign: "", value: first ? valueText(first) : plural(n, "Vertrag", "Verträge"), sub, url };
  }

  const BUILDERS = { tickets: ticketsTile, doku: dokuTile, monitoring: monitoringTile, contracts: contractsTile };

  // apps: Cockpit-Antwort `apps` ({slug, label, ok, known, items}). Ein Modul, das dort fehlt, war
  // für diesen Nutzer nicht freigegeben — die Kachel sagt dann „kein Zugriff", nie „nicht erreichbar".
  function buildKpis(apps, { centralId = "", appUrl = null } = {}) {
    const list = Array.isArray(apps) ? apps : [];
    return KPI_TILES.map((tile) => {
      const app = list.find((a) => a && a.slug === tile.slug) || null;
      const out = BUILDERS[tile.key](app, { centralId, appUrl });
      return { key: tile.key, label: tile.label, url: null, ...out };
    });
  }

  // „Letzte Tätigkeiten" — Einträge `kind: "activity"` aus der tickets-Antwort, neueste zuerst
  // (so liefert tickets sie). Leer, solange tickets keine liefert; die Karte bleibt dann verborgen.
  function activityItems(apps) {
    const app = (Array.isArray(apps) ? apps : []).find((a) => a && a.slug === "tickets");
    return itemsOfKind(app, ["activity"]);
  }

  // --- Zeilen der Werkzeug-Kacheln und der Risikoliste --------------------------------------------
  // Die Module liefern je Eintrag {kind, label, value, url, severity, meta}. `meta` ist ein rohes
  // Objekt (tickets: priority/status bzw. minutesUsed/includedMinutes/percent; status und doku:
  // since). Früher stand es 1:1 als „priority: niedrig · status: neu" in der Kachel — hier wird es
  // zu lesbarem Deutsch. Unbekannte Schlüssel bleiben weg: ein roher Schlüssel hilft niemandem.
  const SEVERITY_SIGN = { critical: "✕", warning: "!", info: "•" };
  const PRIORITY_WORDS = { niedrig: "Niedrig", normal: "Normal", hoch: "Hoch", kritisch: "Kritisch" };
  // Kurze Werte stehen rechtsbündig neben der Bezeichnung, längere darunter — sonst drückt ein
  // „letztes Signal 23.09.2026, 14:03:22" die Bezeichnung auf eine Handbreite zusammen.
  const SHORT_VALUE = 16;

  function hoursMinutes(minutes) {
    const m = Math.round(Math.abs(Number(minutes) || 0));
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
  }
  function decimalDe(value) {
    return Number(value).toLocaleString("de-DE", { maximumFractionDigits: 1 });
  }
  function whenDe(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });
  }

  function metaText(item) {
    const m = item && item.meta && typeof item.meta === "object" ? item.meta : {};
    const parts = [];
    if (m.priority) parts.push(`Priorität ${PRIORITY_WORDS[m.priority] || m.priority}`);
    if (m.minutesUsed != null) {
      const used = `${hoursMinutes(m.minutesUsed)} h`;
      if (m.includedMinutes == null) parts.push(`${used} erfasst`);
      else parts.push(`${used} von ${hoursMinutes(m.includedMinutes)} h${m.percent != null ? ` (${decimalDe(m.percent)} %)` : ""}`);
    }
    if (m.since) {
      const when = whenDe(m.since);
      if (when) parts.push(`seit ${when}`);
    }
    // Gesundheitsscore aus doku (Paket D1): Trend schon als Zeichen mit Wort („▼ schlechter"), dazu die
    // Zahl der kritischen Geräte.
    if (typeof m.trend === "string" && m.trend) parts.push(m.trend);
    if (Number(m.critical) > 0) parts.push(`${Number(m.critical)} ${Number(m.critical) === 1 ? "Gerät" : "Geräte"} kritisch`);
    return parts.join(" · ");
  }

  // tickets liefert Kontingente als „7.3 h übrig" (englischer Dezimalpunkt) — hier deutsch.
  function valueText(item) {
    const v = String(item.value ?? "");
    return item.kind === "contract" ? v.replace(/(\d)\.(\d)/g, "$1,$2") : v;
  }

  // Aufbereitete Zeile: { label, url, tone, sign, value, badges, meta }. `value` ist nur gesetzt,
  // wenn er kurz genug für die rechte Spalte ist; sonst steht er als `detail` unter der Bezeichnung.
  // Tickets: Status als Etikett in eigener Zeile, dazu ein SLA-Etikett (Zeichen + Wort).
  function cockpitRow(item) {
    const tone = item.severity === "critical" ? "danger" : item.severity === "warning" ? "warn" : "";
    const sign = SEVERITY_SIGN[item.severity] || "";
    const value = valueText(item);
    const row = { label: String(item.label ?? ""), url: item.url || null, tone, sign, value: "", detail: "", badges: [], meta: metaText(item) };
    if (item.kind === "ticket") {
      if (value) row.badges.push({ tone: "", text: value });
      if (item.severity === "critical") row.badges.push({ tone: "danger", text: "✕ SLA verletzt" });
      else if (item.severity === "warning") row.badges.push({ tone: "warn", text: "! SLA bald fällig" });
    } else if (value.length <= SHORT_VALUE) {
      row.value = value;
    } else {
      row.detail = value;
    }
    return row;
  }

  // Risiken für den Überblick: alles, was ein Modul als kritisch oder Warnung meldet, kritisch zuerst.
  function riskItems(apps) {
    const out = [];
    for (const a of Array.isArray(apps) ? apps : []) {
      if (!a || !a.ok || !Array.isArray(a.items)) continue;
      for (const i of a.items) if (i.severity === "critical" || i.severity === "warning") out.push({ app: a.label, ...i });
    }
    return out.sort((x, y) => (x.severity === y.severity ? 0 : x.severity === "critical" ? -1 : 1));
  }

  // Nutzer ohne Recht „RMM ansehen“ (rmm.view): die Alarm-Zeile der Doku-Kachel („Offene Alarme“,
  // Link nach doku #/alarme) endet dort in „Kein Zugriff“ — sie fällt aus der Antwort heraus. Ebenso
  // „RMM-Abdeckung“ (Link nach doku #/rmm/abgleich, Inventar-Abgleich 2026-10-01), „Gesundheitsscore“
  // (Paket D1, rmm.view wie die RMM-Geräteliste), „Grundschutz“ (Paket G2: Prozentwert und hohe
  // Abweichungen, in doku nur mit rmm.view lesbar — Review Welle G) und die einzelnen stillen Rechner
  // (kind "device": Rechnername und „nicht erreichbar“ sind Agentendaten; Nachbesserung Welle G).
  // Das ist der Rückfall für ein Modul ohne Kennzeichnung `perm`: ein aktuelles doku kennzeichnet seine
  // RMM-Zeilen selbst, und der Kundenstamm lässt sie je Aufrufer weg (lib/cockpit.js withoutGatedItems).
  const RMM_ONLY = (i) => i.kind === "device" || (i.kind === "alarm" && /offene alarme/i.test(i.label || "")) || /^(rmm-abdeckung|gesundheitsscore|grundschutz)$/i.test(i.label || "");
  // Ein doku vor Welle J lieferte die Kachel „Geräte“ mit der RMM-Zählung im freien Wert („12, davon 3 mit Problemen“ – offene
  // Alarme zählten mit). Ohne das Recht bleibt davon die nackte Zahl, ohne den Warnton, der aus dieser Zählung kam. Ein aktuelles
  // doku trägt die Zählung nur in `withPerm` (lib/cockpit.js withoutGatedItems) und braucht den Rückfall nicht.
  const LEGACY_DEVICE_PROBLEMS = /^(\d+), davon \d+ mit Problemen$/;
  function withoutLegacyDeviceProblems(i) {
    const m = i.kind === "count" && /^geräte$/i.test(i.label || "") && typeof i.value === "string" ? LEGACY_DEVICE_PROBLEMS.exec(i.value) : null;
    if (!m) return i;
    const { severity, ...rest } = i;
    return { ...rest, value: Number(m[1]) };
  }
  function withoutRmmItems(apps) {
    return (Array.isArray(apps) ? apps : []).map((a) => (
      a && a.slug === "doku" && Array.isArray(a.items)
        ? { ...a, items: a.items.filter((i) => !RMM_ONLY(i)).map(withoutLegacyDeviceProblems) }
        : a
    ));
  }

  const api = { KPI_TILES, buildKpis, activityItems, cockpitRow, metaText, riskItems, withoutRmmItems };
  root.customersKpi = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
