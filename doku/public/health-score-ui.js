// health-score-ui.js — Gesundheitsscore in der Oberfläche (Paket D1, 2026-10-01).
//
// Drei Karten mit denselben Bausteinen (tokens.css: .badge, .kv-list, .health-bar[role=img],
// .health-legend, .stripe-list, .spark):
//   - Geräteseite › Überblick: Karte „Gesundheit" mit Zahl, Wort, Begründung (−20 …), Hinweisen und dem
//     Mini-Verlauf der letzten 30 Tage (Inline-SVG, je Tag ein Titel mit Datum und Zahl);
//   - Kunde › Überblick: Karte „Gesundheitsscore" mit Kundenwert, Wort, Trend (▲ besser / ▼ schlechter),
//     Zahl je Stufe, Verlauf und den schlechtesten Geräten;
//   - RMM › Dashboard: Karte „Gesundheitsscore" mit der Verteilung gut · beobachten · kritisch über alle
//     Kunden und den schlechtesten zehn Geräten mit Hauptgrund.
// Status steht immer als Zeichen UND Wort da, nie nur als Farbe. Die Daten liefern
// /api/rmm/health-score/… (lib/health-score-routes.js).
//
// Oben der reine Teil (ohne DOM, getestet in doku/health-score-ui.test.js), unten das Laden im Browser.
// Klassisches Skript nach app.js; aufgerufen wird erst aus route().
"use strict";

(function (root) {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const LEVEL = {
    gut: { st: "st-ok", badge: "badge-ok", status: "status-ok", sign: "✓", word: "gut" },
    beobachten: { st: "st-warn", badge: "badge-warn", status: "status-warn", sign: "!", word: "beobachten" },
    kritisch: { st: "st-crit", badge: "badge-danger", status: "status-fail", sign: "✕", word: "kritisch" },
  };
  const ORDER = ["gut", "beobachten", "kritisch"];
  // Inline-SVG im Strichstil der übrigen Symbole (keine Emojis).
  const DEVICE_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/></svg>';
  const sign = (s) => `<span aria-hidden="true">${esc(s)}</span>`;
  // "2026-10-01" → "01.10.2026" (Glossar: Datum TT.MM.JJJJ).
  const deDate = (day) => {
    const [y, m, d] = String(day || "").slice(0, 10).split("-");
    return y && m && d ? `${d}.${m}.${y}` : "";
  };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function levelBadgeHtml(x) {
    const l = x && LEVEL[x.level];
    if (!l) return "";
    return `<span class="badge ${l.badge}">${sign(x.sign || l.sign)} ${esc(x.word || l.word)}</span>`;
  }

  // Mini-Verlauf: Werte 0–100 in einem w×h-Feld, Lücken unterbrechen die Linie. Je Tag eine unsichtbare
  // Fläche mit Titel („28.09.2026: 72"), dazu die Schwellen 85 und 60 gestrichelt. "" ohne einen Wert.
  function historySvgHtml(history, { w = 200, h = 40 } = {}) {
    const list = Array.isArray(history) ? history : [];
    const n = list.length;
    const valued = list.filter((p) => p && p.score !== null && p.score !== undefined && Number.isFinite(Number(p.score)));
    if (!n || !valued.length) return "";
    const base = h - 2;
    const x = (i) => (n === 1 ? w : (i / (n - 1)) * w);
    const y = (v) => base - (Math.max(0, Math.min(100, Number(v))) / 100) * (h - 4);
    const segments = [];
    let cur = [];
    list.forEach((p, i) => {
      if (p && p.score !== null && p.score !== undefined && Number.isFinite(Number(p.score))) cur.push([x(i), y(p.score)]);
      else if (cur.length) { segments.push(cur); cur = []; }
    });
    if (cur.length) segments.push(cur);
    const pts = (seg) => (seg.length === 1 ? [[Math.max(0, seg[0][0] - 1.5), seg[0][1]], [Math.min(w, seg[0][0] + 1.5), seg[0][1]]] : seg)
      .map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    const lines = segments.map((seg) => `<polyline class="spark-line" points="${pts(seg)}"></polyline>`).join("");
    const slot = w / n;
    const hits = list.map((p, i) => {
      const v = p && p.score !== null && p.score !== undefined ? `${Number(p.score)}` : "kein Wert";
      return `<rect class="health-hit" x="${(i * slot).toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${h}" fill="transparent"><title>${esc(deDate(p && p.day))}: ${esc(v)}</title></rect>`;
    }).join("");
    const first = valued[0];
    const last = valued[valued.length - 1];
    const label = `Verlauf der letzten ${n} Tage: von ${first.score} am ${deDate(first.day)} auf ${last.score} am ${deDate(last.day)}`;
    const thr = (v) => `<line class="health-threshold" x1="0" y1="${y(v).toFixed(1)}" x2="${w}" y2="${y(v).toFixed(1)}"></line>`;
    return `<svg class="spark health-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(label)}">`
      + `<line class="spark-base" x1="0" y1="${base}" x2="${w}" y2="${base}"></line>${thr(85)}${thr(60)}${lines}${hits}</svg>`;
  }

  // Tage mit einem Wert. Unter MIN_HISTORY_DAYS wirkt der Verlauf leer (ein Punkt oder ein kurzer Strich in
  // einem 30-Tage-Feld): die Linie wird trotzdem gezeichnet, aber ein Satz sagt, warum sie noch dünn ist.
  const MIN_HISTORY_DAYS = 7;
  const valuedDays = (history) => (Array.isArray(history) ? history : [])
    .filter((p) => p && p.score !== null && p.score !== undefined && Number.isFinite(Number(p.score))).length;
  function historyHintHtml(history) {
    const n = valuedDays(history);
    if (n >= MIN_HISTORY_DAYS) return "";
    return `<p class="mt-2 mb-0 text-xs muted" data-history-hint>${sign("–")} Verlauf entsteht ab ${MIN_HISTORY_DAYS} Tagen — ${n ? `bisher ${plural(n, "Tageswert", "Tageswerte")}` : "noch kein Tageswert"}</p>`;
  }

  function reasonsHtml(reasons) {
    const list = (Array.isArray(reasons) ? reasons : []).filter((r) => r && r.points > 0);
    if (!list.length) return `<p class="m-0 text-sm">${sign("✓")} Keine Abzüge.</p>`;
    return `<dl class="kv-list is-spread">${list.map((r) => `<dt>${esc(r.text)}</dt><dd class="num">−${Number(r.points)}</dd>`).join("")}</dl>`;
  }

  const deviceHref = (row, customerId) => `#/kunden/${encodeURIComponent(row.customerId || customerId)}/geraete/${row.deviceId ? encodeURIComponent(row.deviceId) : `agent-${encodeURIComponent(row.agentId)}`}`;

  function worstListHtml(rows, { customerId = null, withCustomer = false } = {}) {
    return `<ul class="stripe-list">${rows.map((r) => {
      const l = LEVEL[r.level] || LEVEL.kritisch;
      const sub = [withCustomer ? r.customerName : "", r.reason].filter(Boolean).join(" · ");
      return `<li><div class="stripe-row ${l.st}">
        <span class="stripe-row-icon">${DEVICE_ICON}</span>
        <span class="stripe-row-main"><a class="row-link stripe-row-name" href="${deviceHref(r, customerId)}">${esc(r.name)}</a>${sub ? `<span class="stripe-row-sub">${esc(sub)}</span>` : ""}</span>
        <span class="stripe-row-counts"><span class="${l.status}">${sign(r.sign || l.sign)} ${Number(r.score)}<span class="sr-only"> ${esc(r.word || l.word)}</span></span></span>
      </div></li>`;
    }).join("")}</ul>`;
  }

  function legendHtml(counts, total = null) {
    const c = counts || {};
    const pct = (k) => (total ? ` (${Math.round(((c[k] || 0) / total) * 100)}&nbsp;%)` : "");
    return `<ul class="health-legend">${ORDER.map((k) => `<li class="${LEVEL[k].st}">${sign(LEVEL[k].sign)} ${LEVEL[k].word} <b>${Number(c[k] || 0)}</b>${pct(k)}</li>`).join("")}</ul>`;
  }

  // Geräteseite › Überblick. d = Antwort von /api/rmm/health-score/agents/:id.
  function deviceCardHtml(d) {
    const head = `<div class="card-head"><h2>Gesundheit</h2>${d && d.score !== null && d.score !== undefined ? `<span class="card-meta">jetzt gerechnet</span>` : ""}</div>`;
    if (!d || d.score === null || d.score === undefined) {
      return `<section class="card dp-hscore" id="dp-hscore">${head}<p class="m-0 text-sm muted">${esc((d && d.note) || "Für dieses Gerät gibt es noch keinen Wert.")}</p></section>`;
    }
    const hints = (d.hints || []).map((h) => `<p class="mt-2 mb-0 text-xs muted">Hinweis: ${esc(h.text)}</p>`).join("");
    const svg = historySvgHtml(d.history);
    const stored = d.stored !== null && d.stored !== undefined && d.stored !== d.score ? `Tageswert heute früh: ${Number(d.stored)} · ` : "";
    return `<section class="card dp-hscore" id="dp-hscore">${head}
      <p class="health-figure m-0"><b>${Number(d.score)}</b> <span class="muted text-xs fw-normal">von 100</span> ${levelBadgeHtml(d)}</p>
      ${reasonsHtml(d.reasons)}${hints}
      <h3 class="kv-heading">Verlauf 30 Tage</h3>${svg}${historyHintHtml(d.history)}${svg ? `<p class="m-0 text-xs muted">${stored}gestrichelt: Schwellen 85 (gut) und 60 (kritisch darunter)</p>` : ""}
    </section>`;
  }

  function trendHtml(t) {
    if (!t) return `<p class="m-0 text-sm muted">${sign("–")} noch kein Vergleichswert</p>`;
    const cls = t.dir === "up" ? "status-ok" : t.dir === "down" ? "status-warn" : "status-unknown";
    const delta = t.delta ? `${t.delta > 0 ? "+" : "−"}${Math.abs(t.delta)} ` : "";
    return `<p class="m-0 text-sm"><span class="${cls}">${sign(t.sign)} ${esc(t.word)}</span>${t.since ? ` <span class="muted">(${delta}seit ${esc(deDate(t.since))})</span>` : ""}</p>`;
  }

  // Kunde › Überblick. c = Antwort von /api/rmm/health-score/customers/:id.
  function customerCardHtml(c, { customerId } = {}) {
    const id = (c && c.customerId) || customerId;
    const head = (meta) => `<div class="card-head"><h2>Gesundheitsscore</h2>${meta ? `<span class="card-meta">${meta}</span>` : ""}</div>`;
    if (!c || !c.available) {
      return `<section class="card" id="co-health">${head("")}<div class="empty-state"><p>Noch kein Wert — der Kunde hat kein aktives Gerät mit Agent.</p></div></section>`;
    }
    const meta = c.live ? "jetzt gerechnet" : c.day ? `Stand ${esc(deDate(c.day))}` : "";
    const svg = historySvgHtml(c.history);
    // Nur Geräte, die Pflege brauchen (beobachten, kritisch), höchstens fünf.
    const worst = (c.worst || []).filter((w) => w.level !== "gut").slice(0, 5);
    return `<section class="card" id="co-health">${head(meta)}
      <p class="health-figure m-0"><b>${Number(c.score)}</b> <span class="muted text-xs fw-normal">von 100${c.devices ? ` · Mittel aus ${plural(Number(c.devices), "Gerät", "Geräten")}` : ""}</span> ${levelBadgeHtml(c)}</p>
      ${trendHtml(c.trend)}
      ${legendHtml(c.counts)}
      <h3 class="kv-heading">Verlauf 30 Tage</h3>${svg}${historyHintHtml(c.history)}
      ${worst.length ? `<h3 class="kv-heading">Schlechteste Geräte</h3>${worstListHtml(worst, { customerId: id })}` : `<p class="mt-2 mb-0 text-sm">${sign("✓")} Kein Gerät unter 85.</p>`}
      <p class="mb-0 mt-2 text-sm"><a href="#/kunden/${encodeURIComponent(id)}/geraete">Alle Geräte des Kunden</a></p>
    </section>`;
  }

  // RMM › Dashboard. o = Antwort von /api/rmm/health-score/overview.
  function overviewCardHtml(o) {
    const d = (o && o.devices) || { total: 0 };
    const meta = o && o.live ? "jetzt gerechnet · Tageswert ab 05:30" : o && o.day ? `Stand ${esc(deDate(o.day))}` : "";
    const head = `<div class="card-head"><h2>Gesundheitsscore</h2>${meta ? `<span class="card-meta">${meta}</span>` : ""}</div>`;
    if (!d.total) return `<section class="card" id="rmm-health-score">${head}<p class="m-0 muted">Noch kein Gerät mit Agent und Wert.</p></section>`;
    const label = `Gut ${d.gut || 0}, beobachten ${d.beobachten || 0}, kritisch ${d.kritisch || 0}`;
    const bar = ORDER.filter((k) => (d[k] || 0) > 0).map((k) => `<span class="${LEVEL[k].st}" data-w="${Number(d[k])}"></span>`).join("");
    const cu = (o && o.customers) || { total: 0 };
    const customers = cu.total
      ? `<p class="mt-2 mb-0 text-xs muted">Kunden: ${ORDER.map((k) => `${sign(LEVEL[k].sign)} ${Number(cu[k] || 0)} ${LEVEL[k].word}`).join(" · ")}</p>` : "";
    const worst = (o.worst || []).slice(0, 10);
    return `<section class="card" id="rmm-health-score">${head}
      <p class="health-figure m-0">${Math.round(((d.gut || 0) / d.total) * 100)}&nbsp;% gut <span class="muted text-xs fw-normal">· ${plural(Number(d.total), "Gerät", "Geräte")} mit Wert</span></p>
      <div class="health-bar" role="img" aria-label="${esc(label)}">${bar}</div>
      ${legendHtml(d, d.total)}
      ${customers}
      ${worst.length ? `<h3 class="kv-heading">Schlechteste ${worst.length >= 10 ? "10 " : ""}Geräte</h3>${worstListHtml(worst, { withCustomer: true })}` : ""}
    </section>`;
  }

  const api = { LEVEL, levelBadgeHtml, historySvgHtml, historyHintHtml, valuedDays, reasonsHtml, deviceCardHtml, customerCardHtml, overviewCardHtml, trendHtml, deDate };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuHealthScore = api;
})(typeof window !== "undefined" ? window : globalThis);

// ================================================================================================
// Im Browser: Geräteseite lädt ihre Karte nach dem Zeichnen nach (die übrigen Karten warten nicht).
// ================================================================================================

function hsDevicePlaceholderHtml() {
  return `<section class="card dp-hscore" id="dp-hscore"><div class="card-head"><h2>Gesundheit</h2></div>${loadingTextHtml("Rechnet …")}</section>`;
}

async function hsFillDeviceCard(ctx) {
  const el = document.getElementById("dp-hscore");
  if (!el || !ctx || !ctx.agent) return;
  let data;
  try {
    data = await api(`/api/rmm/health-score/agents/${encodeURIComponent(ctx.agent.id)}`);
  } catch {
    data = { score: null, note: "Der Gesundheitsscore ist gerade nicht verfügbar." };
  }
  // Späte Antwort: nur in genau diese Karte, nie in die Seite eines inzwischen geöffneten anderen Geräts.
  if ((typeof dpCurrent !== "undefined" && ctx !== dpCurrent) || !el.isConnected) return;
  el.outerHTML = window.dokuHealthScore.deviceCardHtml(data);
}
