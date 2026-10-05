// grundschutz-ui.js — Grundschutz in der Oberfläche (Paket G2, 2026-10-02).
//
// Vier Stellen mit denselben Bausteinen (tokens.css: .stripe-list/.stripe-row, .health-legend, .kpi,
// .data-table, .badge, .status-*, .field-groups/.field-group):
//   - Geräteseite › Überblick: Karte „Grundschutz“ — je wirksame Regel ✓ erfüllt / ! Abweichung /
//     – unbekannt mit Befund, seit, Herkunft (Link zur Richtlinie) und bei einer Abweichung der Übergabe
//     „Skript ausführen“ in die Skripte des Geräts (Bedenkzeit und Rechte bleiben dort);
//   - Kunde › RMM-Einstellungen › Grundschutz: Prozentwert, Abweichungen hoch, Tabelle der Abweichungen
//     (Gerät, Regel, seit, Schwere), Zahl je Vorgabe, Nachweis als PDF, „Soll-Vorgaben bearbeiten …“;
//   - RMM › Dashboard (Lagebild): Karte mit den Abweichungen hoch über alle Kunden;
//   - Richtlinien-Editor: Reiter „Soll-Vorgaben“ (Raster-Formular je Regelart, Vorgabe aus, Vorlage
//     Grundschutz) — eingehängt in rmm-tools-ui.js rmmEditPolicyLayer.
// Nur Vergleich und Anzeige: nichts hier behebt oder deinstalliert etwas. Daten: /api/rmm/…/grundschutz
// (lib/compliance-routes.js), gespeichert wird über PUT /api/rmm/policies (policy-routes.js).
//
// Oben der reine Teil (ohne DOM, getestet in doku/grundschutz-ui.test.js), unten das Laden im Browser.
// Klassisches Skript nach app.js; aufgerufen wird erst aus route().
"use strict";

(function (root) {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const sign = (s) => `<span aria-hidden="true">${esc(s)}</span>`;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const DATE = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" });
  const DATE_TIME = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const valid = (v) => v && Number.isFinite(Date.parse(v));
  const deDate = (v) => (valid(v) ? DATE.format(new Date(v)) : "");
  const deDateTime = (v) => (valid(v) ? DATE_TIME.format(new Date(v)) : "");
  // Inline-SVG im Strichstil der übrigen Symbole (Schild) — keine Emojis.
  const SHIELD_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/></svg>';
  const AGENT28 = "Liefert der Agent ab Version 2.8.";
  const AGENT29 = "Liefert der Agent ab Version 2.9.";
  const STATE = {
    ok: { sign: "✓", word: "erfüllt", cls: "status-ok", st: "st-ok" },
    deviation: { sign: "!", word: "Abweichung", cls: "status-warn", st: "st-warn" },
    unknown: { sign: "–", word: "unbekannt", cls: "status-unknown", st: "st-off" },
    pending: { sign: "–", word: "noch nicht geprüft", cls: "status-unknown", st: "st-off" },
  };
  const SEVERITY = { high: { word: "hoch", badge: "badge-danger" }, medium: { word: "mittel", badge: "badge-warn" }, low: { word: "niedrig", badge: "badge-info" } };

  function stateView(item) {
    const s = STATE[item && item.state] || STATE.unknown;
    if (item && item.state === "deviation" && item.severity === "high") return { ...s, cls: "status-fail", st: "st-crit" };
    return s;
  }
  function stateHtml(item) {
    const s = stateView(item);
    return `<span class="${s.cls}">${sign(s.sign)} ${esc(s.word)}</span>`;
  }
  function severityHtml(sev) {
    const s = SEVERITY[sev];
    return s ? `<span class="badge ${s.badge}">Schwere ${esc(s.word)}</span>` : "";
  }

  // Adressen: Geräteseite (Gerät oder Agent ohne Gerät), Skripte des Geräts, Ort einer Richtlinie.
  const deviceKey = (row) => (row.deviceId ? String(row.deviceId) : `agent-${row.agentId}`);
  const deviceHref = (customerId, row) => `#/kunden/${encodeURIComponent(customerId)}/geraete/${encodeURIComponent(deviceKey(row))}`;
  const scriptHref = (customerId, row) => `${deviceHref(customerId, row)}/werkzeuge/skripte`;
  function layerHref(layer, customerId) {
    if (!layer) return "";
    const cid = layer.customerId || customerId;
    if (layer.scope === "global" || layer.scope === "role") return "#/rmm/richtlinien";
    if (layer.scope === "device" && cid && layer.deviceId) return `#/kunden/${encodeURIComponent(cid)}/geraete/${encodeURIComponent(layer.deviceId)}/einstellungen/richtlinie`;
    if ((layer.scope === "customer" || layer.scope === "location") && cid) return `#/kunden/${encodeURIComponent(cid)}/rmm?abschnitt=richtlinie`;
    return "";
  }
  function layerLinkHtml(layer, customerId) {
    const href = layerHref(layer, customerId);
    const name = esc(layer && layer.label);
    return href ? `<a href="${href}">${name}</a>` : name;
  }

  function legendHtml(s) {
    const c = s || {};
    return `<ul class="health-legend"><li class="st-ok">${sign("✓")} erfüllt <b>${Number(c.ok || 0)}</b></li>`
      + `<li class="st-warn">${sign("!")} Abweichung <b>${Number(c.deviation || 0)}</b></li>`
      + `<li class="st-off">${sign("–")} unbekannt <b>${Number(c.unknown || 0)}</b></li></ul>`;
  }
  function figureHtml(s, note = "unbekannt zählt nicht") {
    const p = s && s.percent !== null && s.percent !== undefined ? `${Number(s.percent)}&nbsp;% erfüllt` : "noch kein Befund";
    return `<p class="health-figure m-0">${p} <span class="muted text-xs fw-normal">· ${esc(note)}</span></p>`;
  }

  // --- Geräteseite › Überblick --------------------------------------------------------------------
  // d = Antwort von /api/rmm/customers/:id/grundschutz/agents/:agentId.
  function deviceCardHtml(d, { canScript = false } = {}) {
    const meta = d && d.checkedAt ? `<span class="card-meta">Stand ${esc(deDateTime(d.checkedAt))}</span>` : "";
    const head = `<div class="card-head"><h2>Grundschutz</h2>${meta}</div>`;
    const open = '<section class="card" id="dp-grundschutz">';
    if (!d) return `${open}${head}<p class="m-0 text-sm muted">Der Grundschutz ist gerade nicht verfügbar.</p></section>`;
    if (!d.evaluated) return `${open}${head}<p class="m-0 text-sm muted">${esc(d.note || "Für dieses Gerät gibt es noch keinen Abgleich.")}</p></section>`;
    const items = Array.isArray(d.items) ? d.items : [];
    if (!items.length) {
      return `${open}${head}<p class="m-0 text-sm muted">Für dieses Gerät gilt keine Soll-Vorgabe. Soll-Vorgaben stehen in der Richtlinie (Reiter „Soll-Vorgaben“).</p>
        <p class="mb-0 mt-2 text-sm"><a href="#/rmm/richtlinien">Richtlinien</a></p></section>`;
    }
    const cid = d.customerId;
    // Verlaufsliste (.feed-list): bricht in der schmalen ersten Spalte der Geräteseite sauber um. Das
    // Zeichen steht zusätzlich als Wort in der Zeile darunter (Vorlesehilfen hören das Wort).
    const rowHtml = (it) => {
      const v = stateView(it);
      const detail = String((it.detail && it.detail.text) || "");
      const sev = it.state === "deviation" ? ` · Schwere ${esc((SEVERITY[it.severity] || {}).word || it.severity)}` : "";
      const since = it.since && it.state !== "pending" ? `<time datetime="${esc(it.since)}">seit ${esc(deDate(it.since))}</time>` : "";
      const action = it.state === "deviation" && canScript
        ? ` · <a href="${scriptHref(cid, d)}" title="Öffnet die Skripte dieses Geräts — ausgeführt wird erst nach deiner Auswahl, mit Bedenkzeit">Skript ausführen</a>` : "";
      return `<li class="${v.st}">
        <div class="feed-head"><span class="feed-glyph" aria-hidden="true">${esc(v.sign)}</span><b>${esc(it.label)}</b>${since}</div>
        <p><span class="${v.cls}">${esc(v.word)}</span>${sev}${detail ? ` — ${esc(detail)}` : ""}</p>
        <p>aus ${layerLinkHtml(it.layer, cid)}${action}</p>
      </li>`;
    };
    // Erfüllte Regeln einklappen (Nachbesserung Welle G): zwölf Regeln machten die Karte in der schmalen Spalte
    // länger als die beiden anderen Spalten zusammen. Abweichungen, unbekannt und „noch nicht geprüft“ bleiben
    // sichtbar; die erfüllten stehen in der gemeinsamen Gruppe (.feed-group, tokens.css) — Zeichen UND Wort.
    const fulfilled = items.filter((it) => it.state === "ok");
    const rows = items.filter((it) => it.state !== "ok").map(rowHtml).join("")
      + (fulfilled.length
        ? `<li class="st-ok"><details class="feed-group"><summary><span class="feed-head"><span class="feed-glyph" aria-hidden="true">✓</span><b>${fulfilled.length} erfüllt</b></span></summary>
          <ul class="feed-list">${fulfilled.map(rowHtml).join("")}</ul></details></li>`
        : "");
    const agent28 = items.some((it) => it.state === "unknown" && it.detail && it.detail.hint === "agent28");
    const agent29 = items.some((it) => it.state === "unknown" && it.detail && it.detail.hint === "agent29");
    return `${open}${head}
      ${figureHtml(d.summary)}
      ${legendHtml(d.summary)}
      <ul class="feed-list mt-2">${rows}</ul>
      ${agent28 ? `<p class="mt-2 mb-0 text-xs muted">${sign("–")} unbekannt: ${esc(AGENT28)} Bis dahin zählt die Regel nicht in den Prozentwert.</p>` : ""}
      ${agent29 ? `<p class="mt-2 mb-0 text-xs muted">${sign("–")} unbekannt: ${esc(AGENT29)} Bis dahin zählt die Regel nicht in den Prozentwert.</p>` : ""}
      <p class="mt-2 mb-0 text-xs muted">Nur Vergleich: behoben wird nichts automatisch. „Skript ausführen“ öffnet die Skripte des Geräts.</p>
    </section>`;
  }

  // --- Kunde › RMM-Einstellungen › Grundschutz -------------------------------------------------------
  // c = Antwort von /api/rmm/customers/:id/grundschutz. Inhalt der .dash-card (Kopf + Körper).
  function kpiHtml({ value, label, meta = "", tone = "" }) {
    return `<div class="kpi${tone ? ` is-${tone}` : ""}"><span class="kpi-value">${esc(value)}</span><span class="kpi-label">${esc(label)}</span>${meta ? `<span class="kpi-meta">${esc(meta)}</span>` : ""}</div>`;
  }
  // menuButton(label): der „⋯“-Knopf des gemeinsamen Zeilenmenüs (shared/row-menu.js), im Browser
  // window.stackRowMenu.buttonHtml — ohne ihn öffnet das Menü weiter per Rechtsklick.
  function customerSectionHtml(c, { customerId, canScript = false, canEdit = false, menuButton = null } = {}) {
    const cid = customerId || (c && c.customerId);
    const pdf = `/api/rmm/customers/${encodeURIComponent(cid)}/grundschutz.pdf`;
    const editBtn = canEdit ? '<button type="button" class="btn btn-ghost btn-sm" data-gs-edit>Soll-Vorgaben bearbeiten …</button>' : "";
    if (!c || !c.available) {
      return `<header class="dash-card-head"><h2>Grundschutz</h2></header>
        <div class="empty-state"><p>Für die Geräte dieses Kunden gilt noch keine Soll-Vorgabe. Mit der Vorlage Grundschutz (private Fernwartung verboten, Virenschutz, Datensicherung, Updates, BitLocker …) ist der Anfang in einer Minute gemacht.</p>
          ${canEdit ? '<button type="button" class="btn btn-primary" data-gs-edit>Soll-Vorgaben festlegen …</button>' : ""}</div>`;
    }
    const kpis = `<div class="kpi-grid">
      ${kpiHtml({ value: c.percent === null || c.percent === undefined ? "–" : `${c.percent} %`, label: "Grundschutz", meta: `${c.ok} erfüllt, ${c.deviation} abweichend`, tone: c.percent === null ? "muted" : c.deviation ? "warn" : "ok" })}
      ${kpiHtml({ value: String(c.high || 0), label: "Abweichungen hoch", meta: c.devicesWithDeviation ? `${plural(c.devicesWithDeviation, "Gerät", "Geräte")} mit Abweichungen` : "kein Gerät mit Abweichungen", tone: c.high ? "danger" : "ok" })}
      ${kpiHtml({ value: String(c.unknown || 0), label: "Unbekannt", meta: c.unknownAgent28 || c.unknownAgent29 ? [c.unknownAgent28 ? `${c.unknownAgent28} ab Agent 2.8` : "", c.unknownAgent29 ? `${c.unknownAgent29} ab Agent 2.9` : ""].filter(Boolean).join(", ") : "zählt nicht", tone: c.unknown ? "muted" : "" })}
    </div>`;
    const deviations = (c.deviations || []).length
      ? `<div class="table-scroll mt-3"><table class="data-table is-cards">
          <caption class="sr-only">Abweichungen</caption>
          <thead><tr><th scope="col">Gerät</th><th scope="col">Vorgabe</th><th scope="col">Seit</th><th scope="col">Schwere</th><th scope="col">Befund</th><th class="row-menu-cell"><span class="sr-only">Aktionen</span></th></tr></thead>
          <tbody>${c.deviations.map((r) => `<tr data-row-menu="">
            <th scope="row" data-label="Gerät"><a class="row-link" href="${deviceHref(cid, r)}">${esc(r.name)}</a></th>
            <td data-label="Vorgabe">${esc(r.label)}</td>
            <td data-label="Seit">${esc(deDate(r.since))}</td>
            <td data-label="Schwere">${severityHtml(r.severity)}</td>
            <td data-label="Befund" class="text-sm">${esc(r.detail)}</td>
            <td class="row-menu-cell">${menuButton ? menuButton(`Aktionen für ${r.name}`) : ""}<div data-row-actions hidden>${canScript ? `<a class="btn btn-ghost btn-sm" href="${scriptHref(cid, r)}">Skript ausführen</a>` : ""}</div></td>
          </tr>`).join("")}</tbody></table></div>`
      : `<p class="mt-3 mb-0"><span class="status-ok">${sign("✓")} Keine Abweichungen</span> — alle geprüften Vorgaben sind erfüllt.</p>`;
    const rules = `<h3 class="mt-4">Vorgaben</h3>
      <div class="table-scroll"><table class="data-table is-compact is-cards">
        <caption class="sr-only">Vorgaben mit Zahl der Geräte</caption>
        <thead><tr><th scope="col">Vorgabe</th><th scope="col">Erfüllt</th><th scope="col">Abweichend</th><th scope="col">Unbekannt</th><th scope="col">Gilt aus</th></tr></thead>
        <tbody>${(c.rules || []).map((r) => `<tr>
          <th scope="row" data-label="Vorgabe">${esc(r.texts && r.texts.length === 1 ? r.texts[0] : r.label)}${r.unknownAgent28 ? `<div class="text-xs fw-normal muted">${esc(`${r.unknownAgent28} unbekannt: ${AGENT28}`)}</div>` : ""}${r.unknownAgent29 ? `<div class="text-xs fw-normal muted">${esc(`${r.unknownAgent29} unbekannt: ${AGENT29}`)}</div>` : ""}</th>
          <td data-label="Erfüllt" class="num">${Number(r.ok)}</td>
          <td data-label="Abweichend" class="num">${Number(r.deviation)}</td>
          <td data-label="Unbekannt" class="num">${Number(r.unknown)}</td>
          <td data-label="Gilt aus" class="text-sm">${esc((r.origins || []).join(", "))}</td></tr>`).join("")}</tbody>
      </table></div>`;
    return `<header class="dash-card-head"><h2>Grundschutz</h2><div class="cluster">
        <a class="btn btn-secondary btn-sm" href="${pdf}" download>Nachweis als PDF</a>${editBtn}</div></header>
      <p class="mt-0 mb-3 text-sm muted measure">Soll-Vorgaben aus ${esc((c.origins || []).join(", ") || "der Richtlinie")} gegen das, was die Geräte melden. Stand ${esc(deDateTime(c.checkedAt))}; unbekannt zählt nicht in den Prozentwert. Nur Vergleich — behoben wird nichts automatisch.</p>
      ${kpis}
      ${deviations}
      ${rules}`;
  }

  // --- RMM › Dashboard (Lagebild) -----------------------------------------------------------------
  // o = Antwort von /api/rmm/grundschutz/overview.
  function overviewCardHtml(o) {
    const head = '<div class="card-head"><h2>Grundschutz</h2></div>';
    const open = '<section class="card" id="rmm-grundschutz">';
    if (!o || !o.total) return `${open}${head}<p class="m-0 muted">Noch keine Soll-Vorgabe — festlegen unter <a href="#/rmm/richtlinien">Richtlinien</a> (Reiter „Soll-Vorgaben“).</p></section>`;
    const high = Number(o.high || 0);
    const line = high
      ? `<p class="health-figure m-0"><span class="status-fail">${sign("!")} ${plural(high, "Abweichung", "Abweichungen")} hoch</span> <span class="muted text-xs fw-normal">· bei ${plural(Number(o.highDevices || 0), "Gerät", "Geräten")} von ${Number(o.highCustomers || 0)} Kunden</span></p>`
      : `<p class="health-figure m-0"><span class="status-ok">${sign("✓")} Keine Abweichung mit Schwere hoch</span></p>`;
    const pct = o.percent === null || o.percent === undefined ? "noch kein Befund" : `${Number(o.percent)}&nbsp;% der geprüften Vorgaben erfüllt`;
    const top = (o.top || []).map((r) => {
      // Kunde · Vorgabe · seit: umbrechen statt abschneiden (is-wrap, tokens.css); title trägt den vollen Text auch dort,
      // wo die Zeile einzeilig bleibt (Handy).
      const sub = [r.customerName, r.label, r.since ? `seit ${deDate(r.since)}` : ""].filter(Boolean).join(" · ");
      return `<li><div class="stripe-row st-crit">
        <span class="stripe-row-icon">${SHIELD_ICON}</span>
        <span class="stripe-row-main"><a class="row-link stripe-row-name" href="${deviceHref(r.customerId, r)}">${esc(r.name)}</a>
          <span class="stripe-row-sub is-wrap" title="${esc(sub)}">${esc(sub)}</span></span>
        <span class="stripe-row-counts">${stateHtml({ state: "deviation", severity: "high" })}</span></div></li>`;
    }).join("");
    return `${open}${head}${line}
      <p class="mt-1 mb-0 text-sm">${pct} <span class="muted">(${Number(o.devices || 0)} Geräte bei ${Number(o.customers || 0)} Kunden, ${Number(o.unknown || 0)} Prüfungen unbekannt)</span></p>
      ${top ? `<h3 class="kv-heading">Älteste Abweichungen hoch</h3><ul class="stripe-list">${top}</ul>` : ""}
    </section>`;
  }

  // --- Formular „Soll-Vorgaben“ (Reiter im Richtlinien-Editor) ------------------------------------------
  // catalog: { ruleKinds, ruleGroups, ruleTemplates, severityLabels, appliesTo } aus /api/rmm/policies.
  // own: Vorgaben dieser Ebene ([{ kind, active, severity, config }]); above: Ebenen darüber
  // ([{ scope, label, rules }], allgemein → genau). Ein leerer Zustand heißt: diese Ebene setzt nichts.

  // Je Regelart die Vorgabe der genauesten Ebene darüber (so gilt sie ohne eigene Vorgabe).
  function inheritedRules(above) {
    const order = ["global", "role", "customer", "location", "device"];
    const out = {};
    for (const layer of [...(above || [])].sort((a, b) => order.indexOf(a.scope) - order.indexOf(b.scope))) {
      for (const r of layer.rules || []) out[r.kind] = { rule: r, from: layer.label || "" };
    }
    return out;
  }
  function inheritedText(inh, catalog) {
    if (!inh) return "geerbt: aus (keine Vorgabe darüber)";
    const r = inh.rule;
    if (!r.active) return `geerbt: aus (von ${inh.from})`;
    const sev = (catalog.severityLabels || {})[r.severity] || r.severity;
    return `geerbt: an, Schwere ${sev} (von ${inh.from})`;
  }

  function parseList(text) {
    return String(text || "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  }
  // „Google Chrome = 120“ je Zeile; geteilt am letzten „=“ (Programmnamen dürfen keins enthalten müssen).
  function parseVersions(text) {
    return parseList(text).map((line) => {
      const at = line.lastIndexOf("=");
      return at < 0 ? { pattern: line, version: "" } : { pattern: line.slice(0, at).trim(), version: line.slice(at + 1).trim() };
    });
  }
  const formatVersions = (items) => (items || []).map((i) => `${i.pattern} = ${i.version}`).join("\n");

  function fieldOf(kind, catalog) {
    const def = catalog.ruleKinds[kind];
    const [key, f] = Object.entries(def.fields)[0] || [];
    return key ? { key, ...f } : null;
  }

  // Werte eines Feldblocks → Regel für PUT /api/rmm/policies (null = geerbt). values: { state, severity,
  // applies, list, number } als Text aus dem Formular.
  function ruleFromValues(kind, values, catalog) {
    if (values.state !== "on" && values.state !== "off") return null;
    const f = fieldOf(kind, catalog);
    const config = {};
    if (f) {
      if (f.type === "int") config[f.key] = values.number === "" || values.number === undefined ? f.default : Number(values.number);
      else if (f.type === "versions") config[f.key] = parseVersions(values.list);
      else config[f.key] = parseList(values.list);
    }
    config.applies_to = values.applies || "all";
    return { active: values.state === "on", severity: values.severity || catalog.ruleKinds[kind].severity, config };
  }

  // Prüfung vor dem Speichern (der Server prüft dasselbe noch einmal: lib/compliance.js validateRules).
  function checkRuleValues(kind, values, catalog) {
    const def = catalog.ruleKinds[kind];
    const f = fieldOf(kind, catalog);
    if (values.state !== "on" || !f) return [];
    const errors = [];
    if (f.type === "int") {
      const n = values.number === "" || values.number === undefined ? f.default : Number(values.number);
      if (!Number.isInteger(n) || n < f.min || n > f.max) errors.push(`${def.label}: erlaubt sind ${f.min} bis ${f.max}.`);
      return errors;
    }
    if (f.type === "versions") {
      const items = parseVersions(values.list);
      if (!items.length) errors.push(`${def.label}: mindestens ein Eintrag.`);
      else if (items.some((i) => !i.pattern || !/^\d{1,9}(\.\d{1,9}){0,5}$/.test(i.version))) errors.push(`${def.label}: je Zeile „Programm = Version“, z. B. Google Chrome = 120.`);
      else if (items.length > 100) errors.push(`${def.label}: höchstens 100 Einträge.`);
      return errors;
    }
    const list = parseList(values.list);
    if (!list.length) errors.push(`${def.label}: mindestens ein Eintrag.`);
    else if (list.length > 100) errors.push(`${def.label}: höchstens 100 Einträge.`);
    else if (list.some((x) => x.length > 200)) errors.push(`${def.label}: ein Eintrag ist länger als 200 Zeichen.`);
    return errors;
  }

  function ruleBlockHtml(kind, { catalog, own, inherited }) {
    const def = catalog.ruleKinds[kind];
    const id = `gs-${kind}`;
    const mine = (own || []).find((r) => r.kind === kind) || null;
    const state = mine ? (mine.active ? "on" : "off") : "";
    const sev = mine ? mine.severity : def.severity;
    const cfg = mine ? mine.config || {} : {};
    const applies = cfg.applies_to || "all";
    const f = fieldOf(kind, catalog);
    const opt = (v, label, cur) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(label)}</option>`;
    let configHtml = "";
    if (f && f.type === "int") {
      configHtml = `<div class="field"><label for="${id}-number">${esc(f.label)}</label>
        <input id="${id}-number" type="number" min="${f.min}" max="${f.max}" step="1" data-rule-field="number" value="${esc(cfg[f.key] !== undefined ? cfg[f.key] : f.default)}">
        <p class="hint">Erlaubt ${f.min}–${f.max}.</p></div>`;
    } else if (f) {
      const text = f.type === "versions" ? formatVersions(cfg[f.key]) : (cfg[f.key] || []).join("\n");
      configHtml = `<div class="field is-full"><label for="${id}-list">${esc(f.label)}</label>
        <textarea id="${id}-list" rows="4" spellcheck="false" data-rule-field="list">${esc(text)}</textarea>
        ${f.help ? `<p class="hint">${esc(f.help)}</p>` : ""}</div>`;
    }
    return `<fieldset class="field-group" data-rule-kind="${esc(kind)}">
      <legend>${esc(def.label)}</legend>
      <p class="m-0 text-sm muted">${esc(def.help)}</p>
      ${def.agent28 || def.agentNote ? `<p class="m-0 text-xs muted">${sign("–")} ${esc(def.agentNote || def.agent28Note || `${AGENT28} Bis dahin steht der Zustand auf „unbekannt“.`)}</p>` : ""}
      <div class="field"><label for="${id}-state">Soll-Vorgabe</label>
        <select id="${id}-state" data-rule-field="state">
          ${opt("", inheritedText(inherited[kind], catalog), state)}${opt("on", "an", state)}${opt("off", "aus", state)}
        </select></div>
      <div class="stack" data-rule-detail${state === "on" ? "" : " hidden"}>
        <div class="field-row is-1-2">
          <div class="field"><label for="${id}-severity">Schwere</label>
            <select id="${id}-severity" data-rule-field="severity">${["high", "medium", "low"].map((s) => opt(s, (catalog.severityLabels || {})[s] || s, sev)).join("")}</select></div>
          <div class="field"><label for="${id}-applies">Gilt für</label>
            <select id="${id}-applies" data-rule-field="applies">${Object.entries(catalog.appliesTo || {}).map(([k, label]) => opt(k, label, applies)).join("")}</select></div>
        </div>
        ${configHtml}
      </div>
    </fieldset>`;
  }

  // Grobe Höhe eines Feldblocks in px (Beschreibung + Auswahl; aufgeklappt zusätzlich Schwere/Gilt für und die
  // Einstellung der Regel; gemessen bei 1440 px) — nur dafür, die beiden Spalten des Formulars gleich hoch zu verteilen.
  function ruleBlockWeight(kind, { catalog, own }) {
    const def = catalog.ruleKinds[kind];
    const mine = (own || []).find((r) => r.kind === kind);
    const f = fieldOf(kind, catalog);
    let h = 165 + (def.agent28 || def.agentNote ? 45 : 0);
    if (mine && mine.active) h += 65 + (f ? (f.type === "int" ? 130 : 230) : 0);
    return h;
  }
  // Index, ab dem die zweite Spalte beginnt: die Reihenfolge bleibt, die Höhen beider Spalten liegen so nah wie
  // möglich beieinander; bei Gleichstand bekommt die linke Spalte mehr (15 gleich hohe Blöcke → 8 | 7).
  function columnSplit(weights) {
    const total = weights.reduce((a, b) => a + b, 0);
    let best = Math.ceil(weights.length / 2), bestDiff = Infinity, left = 0;
    for (let k = 1; k < weights.length; k++) {
      left += weights[k - 1];
      const diff = Math.abs(left - (total - left));
      if (diff <= bestDiff) { best = k; bestDiff = diff; }
    }
    return best;
  }

  function rulesFormHtml({ catalog, own = [], above = [] }) {
    const inherited = inheritedRules(above);
    const groups = catalog.ruleGroups || [];
    const kinds = Object.keys(catalog.ruleKinds).sort((a, b) => groups.indexOf(catalog.ruleKinds[a].group) - groups.indexOf(catalog.ruleKinds[b].group));
    const templates = Object.entries(catalog.ruleTemplates || {});
    // Zwei Spalten in Katalogreihenfolge, nach Höhe verteilt (.field-groups.is-columns, tokens.css): keine Lücke neben
    // einer aufgeklappten Regel; auf dem Handy stehen beide untereinander, in derselben Reihenfolge.
    const blocks = kinds.map((k) => ruleBlockHtml(k, { catalog, own, inherited }));
    const half = columnSplit(kinds.map((k) => ruleBlockWeight(k, { catalog, own })));
    return `<p class="m-0 muted measure">Soll-Vorgaben beschreiben, wie ein sicheres Gerät aussieht. Der Abgleich vergleicht sie täglich und nach jedem Inventar mit dem, was die Geräte melden — behoben wird nichts automatisch. Ohne eigene Vorgabe gilt, was darüber eingestellt ist (Vorgabe: aus). Die Schwere „hoch“ meldet eine neue Abweichung zusätzlich als Ereignis (Zeitleiste, Webhook).</p>
      ${templates.map(([key, t]) => `<div class="cluster"><button type="button" class="btn btn-secondary btn-sm" data-gs-template="${esc(key)}">${esc(t.label)} übernehmen …</button>
        <span class="text-sm muted">${esc(t.description)}</span></div>`).join("")}
      <p class="m-0 text-sm" data-gs-template-note role="status" aria-live="polite"></p>
      <div class="field-groups is-columns"><div class="field-col">${blocks.slice(0, half).join("")}</div><div class="field-col">${blocks.slice(half).join("")}</div></div>`;
  }

  // „Soll-Vorgaben: 12 an, 1 aus“ für die Übersicht der Richtlinien.
  function rulesSummaryText(rules) {
    const list = Array.isArray(rules) ? rules : [];
    if (!list.length) return "";
    const on = list.filter((r) => r.active).length;
    const off = list.length - on;
    return `Soll-Vorgaben: ${on} an${off ? `, ${off} aus` : ""}`;
  }

  const api = {
    STATE, stateHtml, severityHtml, deviceHref, scriptHref, layerHref, legendHtml, deviceCardHtml, customerSectionHtml, overviewCardHtml,
    inheritedRules, inheritedText, parseList, parseVersions, formatVersions, ruleFromValues, checkRuleValues, rulesFormHtml, rulesSummaryText, deDate, columnSplit, ruleBlockWeight,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuGrundschutz = api;
})(typeof window !== "undefined" ? window : globalThis);

// ================================================================================================
// Im Browser: Karten laden nach dem Zeichnen nach; der Reiter im Editor liest und füllt sein Formular.
// ================================================================================================

function gsDevicePlaceholderHtml() {
  return `<section class="card" id="dp-grundschutz"><div class="card-head"><h2>Grundschutz</h2></div>${loadingTextHtml("Lädt …")}</section>`;
}

async function gsFillDeviceCard(ctx) {
  const el = document.getElementById("dp-grundschutz");
  if (!el || !ctx || !ctx.agent) return;
  let data;
  try {
    data = await api(`/api/rmm/customers/${encodeURIComponent(ctx.customerId)}/grundschutz/agents/${encodeURIComponent(ctx.agent.id)}`);
  } catch {
    data = null;
  }
  // Späte Antwort: nur in genau diese Karte, nie in die Seite eines inzwischen geöffneten anderen Geräts.
  if ((typeof dpCurrent !== "undefined" && ctx !== dpCurrent) || !el.isConnected) return;
  el.outerHTML = window.dokuGrundschutz.deviceCardHtml(data, { canScript: can("rmm.script.run") });
}

// Kunde › RMM-Einstellungen › Grundschutz. onEdit: öffnet den Editor der Kundenrichtlinie auf dem Reiter
// „Soll-Vorgaben“ (rmm-admin-ui.js).
async function mountGrundschutz(el, customerId, { onEdit = null } = {}) {
  if (!el) return;
  el.innerHTML = `<header class="dash-card-head"><h2>Grundschutz</h2></header>${loadingTextHtml("Lädt …")}`;
  let data;
  try {
    data = await api(`/api/rmm/customers/${encodeURIComponent(customerId)}/grundschutz`);
  } catch (err) {
    el.innerHTML = `<header class="dash-card-head"><h2>Grundschutz</h2></header><p class="m-0 text-sm muted">${escapeHtml(err.message || "Der Grundschutz ist gerade nicht verfügbar.")}</p>`;
    return;
  }
  if (!el.isConnected) return;
  el.innerHTML = window.dokuGrundschutz.customerSectionHtml(data, {
    customerId, canScript: can("rmm.script.run"), canEdit: can("rmm.policies.edit") && typeof onEdit === "function",
    menuButton: window.stackRowMenu ? (label) => window.stackRowMenu.buttonHtml(label) : null,
  });
  el.querySelectorAll("[data-gs-edit]").forEach((btn) => btn.addEventListener("click", () => onEdit()));
}

// --- Reiter „Soll-Vorgaben“ im Richtlinien-Editor (rmm-tools-ui.js rmmEditPolicyLayer) ----------------
//   gs = { catalog, own, above }
function gsRulesPanelHtml(gs) {
  return window.dokuGrundschutz.rulesFormHtml(gs);
}

function gsBlockValues(fs) {
  const val = (name) => {
    const input = fs.querySelector(`[data-rule-field="${name}"]`);
    return input ? input.value : undefined;
  };
  return { state: val("state"), severity: val("severity"), applies: val("applies"), list: val("list"), number: val("number") };
}

function gsRulesWire(root, gs) {
  const sync = (fs) => {
    const detail = fs.querySelector("[data-rule-detail]");
    if (detail) detail.hidden = fs.querySelector('[data-rule-field="state"]').value !== "on";
  };
  root.querySelectorAll("fieldset[data-rule-kind]").forEach((fs) => {
    fs.querySelector('[data-rule-field="state"]').addEventListener("change", () => sync(fs));
    sync(fs);
  });
  root.querySelectorAll("[data-gs-template]").forEach((btn) => btn.addEventListener("click", async () => {
    const t = (gs.catalog.ruleTemplates || {})[btn.dataset.gsTemplate];
    if (!t) return;
    const kinds = Object.keys(t.rules);
    const own = kinds.filter((k) => {
      const fs = root.querySelector(`fieldset[data-rule-kind="${k}"]`);
      return fs && fs.querySelector('[data-rule-field="state"]').value !== "";
    });
    if (own.length && !await stackDialog.confirm(`Die Vorlage ersetzt im Formular ${own.length === 1 ? "eine eigene Vorgabe" : `${own.length} eigene Vorgaben`} dieser Ebene.\n\nGespeichert wird erst mit „Speichern“.`, { title: t.label, confirmLabel: "Übernehmen" })) return;
    for (const [kind, rule] of Object.entries(t.rules)) {
      const fs = root.querySelector(`fieldset[data-rule-kind="${kind}"]`);
      if (!fs) continue;
      const set = (name, value) => { const input = fs.querySelector(`[data-rule-field="${name}"]`); if (input) input.value = value; };
      set("state", rule.active ? "on" : "off");
      set("severity", rule.severity);
      set("applies", (rule.config && rule.config.applies_to) || "all");
      const f = Object.entries(gs.catalog.ruleKinds[kind].fields)[0];
      if (f) {
        const [key, def] = f;
        if (def.type === "int") set("number", String(rule.config[key]));
        else if (def.type === "versions") set("list", window.dokuGrundschutz.formatVersions(rule.config[key]));
        else set("list", (rule.config[key] || []).join("\n"));
      }
      sync(fs);
    }
    const note = root.querySelector("[data-gs-template-note]");
    if (note) note.textContent = `${t.label} eingesetzt (${kinds.length} Vorgaben) — prüfen und speichern.`;
  }));
}

function gsRulesCheck(root, gs) {
  const errors = [];
  root.querySelectorAll("fieldset[data-rule-kind]").forEach((fs) => {
    errors.push(...window.dokuGrundschutz.checkRuleValues(fs.dataset.ruleKind, gsBlockValues(fs), gs.catalog));
  });
  return errors;
}

// Alle Regelarten dieser Ebene für PUT /api/rmm/policies: gesetzte als Regel, die übrigen als null (geerbt).
function gsRulesCollect(root, gs) {
  const out = {};
  root.querySelectorAll("fieldset[data-rule-kind]").forEach((fs) => {
    out[fs.dataset.ruleKind] = window.dokuGrundschutz.ruleFromValues(fs.dataset.ruleKind, gsBlockValues(fs), gs.catalog);
  });
  return out;
}
