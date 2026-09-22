// Kacheln „auf einen Blick" der Kundenakte (Vertrag Übersicht-Runde 2026-09-22, Abschnitt 4):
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
    if (over) return { state: "warn", sign: "!", value: String(over.value), sub, url };
    return { state: "neutral", sign: "", value: first ? String(first.value) : plural(n, "Vertrag", "Verträge"), sub, url };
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

  const api = { KPI_TILES, buildKpis, activityItems };
  root.customersKpi = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
