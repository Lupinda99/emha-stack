// Geräte im Kundenportal (RMM-Abgleich Nr. 50): Liste und einfache Ansicht je Gerät. Den Kunden bestimmt
// allein die Sitzung (der Server reicht den signierten Kontext an doku weiter), diese Seite zeigt nur an.
// Jeder Zustand mit Zeichen UND Wort (nie nur Farbe), jede Ausgabe über textContent, Sie-Form. Die reine
// Aufbereitung liegt in window.portalDevicesView (ohne DOM, damit portal/test/geraete.test.js sie prüft).
"use strict";
(function () {
  const STATES = {
    online: { glyph: "✓", className: "badge st-ok" },
    delayed: { glyph: "!", className: "badge st-warn" },
    offline: { glyph: "✕", className: "badge st-crit" },
    setup: { glyph: "◷", className: "badge badge-info" },
    never: { glyph: "–", className: "badge" },
    none: { glyph: "–", className: "badge" },
  };
  const PATCHES = {
    current: { glyph: "✓", className: "badge st-ok" },
    pending: { glyph: "!", className: "badge st-warn" },
    unknown: { glyph: "–", className: "badge" },
  };
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  function stateBadge(d) {
    const s = has(STATES, d.state) ? STATES[d.state] : STATES.none;
    return { glyph: s.glyph, label: d.stateLabel || "Unbekannt", className: s.className };
  }

  function patchBadge(d) {
    const s = has(PATCHES, d.patchState) ? PATCHES[d.patchState] : PATCHES.unknown;
    return { glyph: s.glyph, label: d.patchLabel || "Nicht ermittelt", className: s.className };
  }

  const day = (iso) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : "");

  function dateTime(iso) {
    if (!iso) return "";
    try {
      return new Date(iso).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" });
    } catch {
      return "";
    }
  }

  // Garantie: Zeichen + Wort + Datum; ohne Datum ein Strich mit Wort.
  function warrantyBadge(d) {
    if (d.warrantyState === "valid") return { glyph: "✓", label: `Gültig bis ${day(d.warrantyUntil)}`, className: "badge st-ok" };
    if (d.warrantyState === "expired") return { glyph: "✕", label: `Abgelaufen am ${day(d.warrantyUntil)}`, className: "badge st-crit" };
    return { glyph: "–", label: "Nicht hinterlegt", className: "badge" };
  }

  function alertsText(d) {
    const n = Number(d.openAlerts) || 0;
    return n === 0 ? "keine" : `! ${n}`;
  }

  function plural(n, one, many) {
    return n === 1 ? one : many;
  }

  // Zusammenfassung über der Liste: Ton, Zeichen und ein ganzer Satz.
  function summaryText(devices) {
    const list = Array.isArray(devices) ? devices : [];
    const total = list.length;
    if (!total) return { tone: "", glyph: "–", text: "Für Ihr Unternehmen sind zurzeit keine Geräte hinterlegt." };
    const offline = list.filter((d) => d.state === "offline").length;
    const alerts = list.filter((d) => Number(d.openAlerts) > 0).length;
    const updates = list.filter((d) => d.patchState === "pending").length;
    if (offline || alerts) {
      const parts = [];
      if (offline) parts.push(`${offline} ${plural(offline, "Gerät ist", "Geräte sind")} offline`);
      if (alerts) parts.push(`bei ${alerts} ${plural(alerts, "Gerät", "Geräten")} gibt es offene Alarme`);
      return { tone: "callout-warn", glyph: "!", text: `${parts.join(" und ")}. Wir kümmern uns darum.` };
    }
    if (updates) return { tone: "callout-warn", glyph: "!", text: `Bei ${updates} von ${total} ${plural(total, "Gerät", "Geräten")} stehen Updates aus.` };
    return { tone: "callout-ok", glyph: "✓", text: total === 1 ? "Ihr Gerät ist in Ordnung." : `Alle ${total} Geräte sind in Ordnung.` };
  }

  // Zeilen der Detailansicht: nur, was vorhanden ist; Text oder Zeichen+Wort-Abzeichen.
  function detailRows(d) {
    const rows = [];
    const text = (label, value) => { if (value) rows.push({ label, text: value }); };
    const badge = (label, b) => rows.push({ label, badge: b });
    text("Typ", d.type);
    text("Hersteller", d.manufacturer);
    text("Modell", d.model);
    text("Betriebssystem", d.os);
    text("Standort", d.location);
    badge("Zustand", stateBadge(d));
    text("Zuletzt gemeldet", dateTime(d.lastContact));
    rows.push({ label: "Offene Alarme", text: alertsText(d) });
    badge("Updates", patchBadge(d));
    text("Angeschafft am", day(d.purchaseDate));
    text("Alter", d.ageText);
    badge("Garantie", warrantyBadge(d));
    return rows;
  }

  window.portalDevicesView = { stateBadge, patchBadge, warrantyBadge, alertsText, summaryText, detailRows, STATES, PATCHES };

  // --- Seite ----------------------------------------------------------------------------------------
  if (typeof document === "undefined" || !window.portalCommon) return;
  const C = window.portalCommon;
  const $ = (id) => document.getElementById(id);
  const td = (text, attrs) => C.el("td", attrs || {}, text);

  function badgeEl(b) {
    const span = C.el("span", { className: b.className });
    span.appendChild(C.el("span", { "aria-hidden": "true" }, `${b.glyph} `));
    span.appendChild(document.createTextNode(b.label));
    return span;
  }

  function showEmpty(title, text) {
    $("loading").hidden = true;
    $("list-view").hidden = true;
    $("empty-title").textContent = title;
    $("empty-text").textContent = text;
    $("empty").hidden = false;
  }

  async function showList() {
    const r = await C.api("GET", "/api/geraete");
    $("loading").hidden = true;
    if (r.status === 404) return showEmpty("Geräte nicht freigeschaltet", "Dieser Bereich ist für Ihr Unternehmen gerade nicht freigeschaltet. Bei Fragen erreichen Sie uns über ein Ticket.");
    if (!r.ok) return showEmpty("Geräte gerade nicht erreichbar", "Die Geräteübersicht ist gerade nicht erreichbar. Bitte versuchen Sie es später erneut.");
    if (r.data.available === false) return showEmpty("Geräte gerade nicht verfügbar", "Die Geräteübersicht ist zurzeit nicht verfügbar. Bitte versuchen Sie es später erneut oder melden Sie sich über ein Ticket bei uns.");
    const list = r.data.devices || [];
    if (!list.length) return showEmpty("Noch keine Geräte", "Für Ihr Unternehmen sind zurzeit keine Geräte hinterlegt.");
    const summary = summaryText(list);
    const summaryEl = $("list-summary");
    summaryEl.className = `callout ${summary.tone}`.trim();
    summaryEl.textContent = "";
    summaryEl.appendChild(C.el("span", { "aria-hidden": "true" }, `${summary.glyph} `));
    summaryEl.appendChild(document.createTextNode(summary.text));
    summaryEl.hidden = false;
    const body = $("devices");
    body.textContent = "";
    for (const d of list) {
      const href = `/geraete.html?ref=${encodeURIComponent(d.ref)}`;
      const tr = C.el("tr");
      const first = td("", { "data-label": "Gerät" });
      first.appendChild(C.el("a", { className: "row-link", href }, d.name));
      if (d.manufacturer || d.model) first.appendChild(C.el("div", { className: "muted" }, [d.manufacturer, d.model].filter(Boolean).join(" ")));
      tr.appendChild(first);
      tr.appendChild(td(d.type || "–", { "data-label": "Typ" }));
      tr.appendChild(td(d.location || "–", { "data-label": "Standort" }));
      const state = td("", { "data-label": "Zustand" });
      state.appendChild(badgeEl(stateBadge(d)));
      tr.appendChild(state);
      const patch = td("", { "data-label": "Updates" });
      patch.appendChild(badgeEl(patchBadge(d)));
      tr.appendChild(patch);
      tr.appendChild(td(alertsText(d), { className: "num", "data-label": "Offene Alarme" }));
      const warranty = td("", { "data-label": "Garantie" });
      warranty.appendChild(badgeEl(warrantyBadge(d)));
      tr.appendChild(warranty);
      const open = td("", { "data-label": "Öffnen" });
      open.appendChild(C.el("a", { className: "btn btn-ghost btn-sm", href }, "Ansehen"));
      tr.appendChild(open);
      body.appendChild(tr);
    }
    $("list-view").hidden = false;
  }

  async function showDetail(ref) {
    const r = await C.api("GET", `/api/geraete/${encodeURIComponent(ref)}`);
    $("loading").hidden = true;
    if (!r.ok || !r.data.device) {
      $("page-title").textContent = "Gerät nicht gefunden";
      $("page-intro").textContent = r.status === 404 || r.ok ? "Dieses Gerät gibt es nicht (mehr) oder es ist nicht für Sie freigegeben." : "Das Gerät ist gerade nicht erreichbar. Bitte versuchen Sie es später erneut.";
      $("empty").hidden = true;
      $("detail-view").hidden = false;
      $("detail-view").querySelector("section").hidden = true;
      return;
    }
    const d = r.data.device;
    document.title = `${d.name} · Kundenportal`;
    $("page-title").textContent = d.name;
    $("page-intro").textContent = [d.type, d.location].filter(Boolean).join(" · ") || "Gerät";
    $("detail-title").textContent = "Angaben zum Gerät";
    const st = stateBadge(d);
    const stateEl = $("detail-state");
    stateEl.className = `callout ${d.state === "online" ? "callout-ok" : d.state === "offline" ? "callout-danger" : ""}`.trim();
    stateEl.textContent = "";
    stateEl.appendChild(C.el("span", { "aria-hidden": "true" }, `${st.glyph} `));
    stateEl.appendChild(document.createTextNode(st.label));
    const facts = $("detail-facts");
    facts.textContent = "";
    for (const row of detailRows(d)) {
      const wrap = C.el("div");
      wrap.appendChild(C.el("dt", {}, row.label));
      const dd = C.el("dd");
      if (row.badge) dd.appendChild(badgeEl(row.badge));
      else dd.textContent = row.text;
      wrap.appendChild(dd);
      facts.appendChild(wrap);
    }
    $("detail-view").hidden = false;
  }

  C.requireMe().then((me) => {
    if (!me) return;
    // Nicht freigeschaltet: nicht beim Server nachfragen (404 = rote Konsolenzeile), gleich die Hinweisseite zeigen.
    if (!(me.sections || []).includes("devices")) {
      return showEmpty("Geräte nicht freigeschaltet", "Dieser Bereich ist für Ihr Unternehmen gerade nicht freigeschaltet. Bei Fragen erreichen Sie uns über ein Ticket.");
    }
    const ref = new URLSearchParams(location.search).get("ref");
    if (ref) showDetail(ref);
    else showList();
  });
})();
