"use strict";

// Berichte je Kampagne und je Kunde (Tiefe-Paket lookup-go-tiefe, G-5). Ein Bericht fasst alle
// Träger (Links, Pixel, Bilder, Dateien, Websites) eines Bereichs für einen Zeitraum zusammen:
// Treffer nach Ereignis (Klicks, Öffnungen, Aufrufe, Downloads, Seitenaufrufe), eindeutige Besucher,
// Conversions, je Träger, nach Gerät/Land/Betriebssystem/Browser und je Tag. Bots zählen nicht
// (wie in allen Kennzahlen, außer ausdrücklich eingeblendet).
//
// Bereich:
//   { campaignId }        alle Träger der Kampagne
//   { customerCentralId } alle Träger des Kunden UND alle Träger seiner Kampagnen
// Träger von Kunden im zentralen Papierkorb fehlen immer.

const { csvEscape } = require("./stats");

const TZ = "Europe/Berlin";
const EVENT_LABELS = { click: "Klicks", open: "Öffnungen", view: "Bildaufrufe", download: "Downloads", pageview: "Seitenaufrufe" };
const CARRIER_LABELS = { link: "Link", pixel: "Pixel", image: "Bild", file: "Datei", site: "Website" };

const SCOPE_CARRIERS = `
  SELECT 'link'::text AS carrier_type, id AS carrier_id, COALESCE(NULLIF(title, ''), short_code) AS name, campaign_id, customer_central_id FROM links
  UNION ALL SELECT 'pixel', id, name, campaign_id, customer_central_id FROM pixels
  UNION ALL SELECT 'image', id, name, campaign_id, customer_central_id FROM images
  UNION ALL SELECT 'file', id, name, campaign_id, customer_central_id FROM files
  UNION ALL SELECT 'site', id, name, campaign_id, customer_central_id FROM sites`;

// Baut CTE + WHERE für Bereich, Zeitraum, Bots und Papierkorb. Reine Funktion (Tests prüfen SQL
// und Parameter ohne Datenbank).
function buildScope({ campaignId = null, customerCentralId = null, range = {}, bots = false, trashed = null }) {
  const params = [];
  const p = (v) => {
    params.push(v);
    return `$${params.length}`;
  };
  const scopeWhere = [];
  if (campaignId != null) scopeWhere.push(`campaign_id = ${p(Number(campaignId))}`);
  else if (customerCentralId) {
    const c = p(String(customerCentralId));
    scopeWhere.push(`(customer_central_id = ${c} OR campaign_id IN (SELECT id FROM campaigns WHERE customer_central_id = ${c}))`);
  } else throw new Error("Bereich fehlt");
  const hidden = trashed ? [...trashed].map(String) : [];
  if (hidden.length) scopeWhere.push(`(customer_central_id IS NULL OR NOT (customer_central_id = ANY(${p(hidden)}::text[])))`);
  // Abfragen nur über die Träger (ohne Treffer) brauchen nur diese ersten Parameter.
  const scopeParams = params.slice();
  const hitWhere = [];
  if (range.from) hitWhere.push(`h.occurred_at >= ${p(new Date(range.from).toISOString())}`);
  if (range.to) hitWhere.push(`h.occurred_at <= ${p(new Date(range.to).toISOString())}`);
  if (!bots) hitWhere.push("h.is_bot = false");
  const cte = `WITH s AS (SELECT * FROM (${SCOPE_CARRIERS}) sc WHERE ${scopeWhere.join(" AND ")})`;
  const join = "FROM hits h JOIN s ON s.carrier_type = h.carrier_type AND s.carrier_id = h.carrier_id";
  const where = hitWhere.length ? `WHERE ${hitWhere.join(" AND ")}` : "";
  return { cte, join, where, params, scopeParams };
}

async function breakdown(db, scope, col, limit = 10) {
  const { rows } = await db.query(
    `${scope.cte} SELECT COALESCE(h.${col}::text, 'Unbekannt') AS label, COUNT(*)::int AS count ${scope.join} ${scope.where} GROUP BY 1 ORDER BY count DESC, label LIMIT ${limit}`,
    scope.params
  );
  return rows;
}

async function buildReport(db, opts) {
  const scope = buildScope(opts);
  const q = (sql) => db.query(sql, scope.params);
  const [totals, events, conv, carriers, carrierCount, series] = await Promise.all([
    q(`${scope.cte} SELECT COUNT(h.id)::int AS hits, COUNT(DISTINCT h.visitor_id)::int AS unique_visitors ${scope.join} ${scope.where}`),
    q(`${scope.cte} SELECT h.event, COUNT(*)::int AS count ${scope.join} ${scope.where} GROUP BY h.event`),
    q(`${scope.cte} SELECT COUNT(co.id)::int AS count, COALESCE(SUM(co.value), 0)::float AS value ${scope.join} JOIN conversions co ON co.hit_id = h.id ${scope.where}`),
    q(
      // DISTINCT: der LEFT JOIN auf conversions vervielfacht einen Treffer mit mehreren Conversions.
      `${scope.cte} SELECT s.carrier_type, s.carrier_id, s.name, COUNT(DISTINCT h.id)::int AS hits, COUNT(DISTINCT h.visitor_id)::int AS unique_visitors,
         COUNT(DISTINCT co.id)::int AS conversions
       FROM s LEFT JOIN hits h ON s.carrier_type = h.carrier_type AND s.carrier_id = h.carrier_id ${scope.where ? scope.where.replace(/^WHERE /, "AND ") : ""}
       LEFT JOIN conversions co ON co.hit_id = h.id
       GROUP BY s.carrier_type, s.carrier_id, s.name ORDER BY hits DESC, s.name LIMIT 200`
    ),
    db.query(`${scope.cte} SELECT COUNT(*)::int AS n FROM s`, scope.scopeParams),
    q(`${scope.cte} SELECT to_char(date_trunc('day', h.occurred_at AT TIME ZONE '${TZ}'), 'YYYY-MM-DD') AS day, COUNT(*)::int AS count ${scope.join} ${scope.where} GROUP BY 1 ORDER BY 1`),
  ]);
  const byEvent = {};
  for (const r of events.rows) byEvent[r.event] = r.count;
  const [byDevice, byCountry, byOs, byBrowser] = [
    await breakdown(db, scope, "device_type"),
    await breakdown(db, scope, "country"),
    await breakdown(db, scope, "os"),
    await breakdown(db, scope, "browser"),
  ];
  return {
    totals: {
      hits: totals.rows[0].hits,
      unique_visitors: totals.rows[0].unique_visitors,
      conversions: conv.rows[0].count,
      conversion_value: conv.rows[0].value,
      carriers: carrierCount.rows[0].n,
    },
    events: Object.entries(EVENT_LABELS).map(([event, label]) => ({ event, label, count: byEvent[event] || 0 })),
    carriers: carriers.rows.map((r) => ({ ...r, type_label: CARRIER_LABELS[r.carrier_type] || r.carrier_type })),
    by_device_type: byDevice,
    by_country: byCountry,
    by_os: byOs,
    by_browser: byBrowser,
    series: series.rows,
  };
}

// CSV: Kopf mit Bereich und Zeitraum, Summen, danach je Träger und die Aufschlüsselungen. Semikolon
// wäre für deutsches Excel bequemer, die übrigen Exporte von go nutzen aber Komma — einheitlich.
function reportCsv(report, meta) {
  const line = (...cells) => cells.map(csvEscape).join(",");
  const out = [
    line("Bericht", meta.title),
    line("Zeitraum", meta.rangeLabel),
    line("Erstellt", meta.generatedAt),
    "",
    line("Kennzahl", "Wert"),
    line("Treffer gesamt", report.totals.hits),
    line("Eindeutige Besucher", report.totals.unique_visitors),
    ...report.events.map((e) => line(e.label, e.count)),
    line("Conversions", report.totals.conversions),
    line("Conversion-Wert", report.totals.conversion_value),
    "",
    line("Typ", "Träger", "Treffer", "Eindeutige Besucher", "Conversions"),
    ...report.carriers.map((c) => line(c.type_label, c.name, c.hits, c.unique_visitors, c.conversions)),
  ];
  for (const [title, rows] of [["Gerät", report.by_device_type], ["Land", report.by_country], ["Betriebssystem", report.by_os], ["Browser", report.by_browser]]) {
    out.push("", line(title, "Treffer"), ...rows.map((r) => line(r.label, r.count)));
  }
  return "﻿" + out.join("\r\n") + "\r\n";
}

function rangeLabel(range) {
  const fmt = (d) => new Date(d).toLocaleDateString("de-DE", { timeZone: TZ });
  if (!range.from && !range.to) return "gesamter Zeitraum";
  return `${range.from ? fmt(range.from) : "Beginn"} – ${range.to ? fmt(range.to) : "heute"}`;
}

module.exports = { buildScope, buildReport, reportCsv, rangeLabel, EVENT_LABELS };
