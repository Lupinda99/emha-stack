// Wöchentlicher Link-Bericht (Ausbau 2026-09-24, Paket H). Links mit weekly_report = true (Feld
// im Editor, siehe public/views-carriers.js) bekommen montags früh eine Mail mit den Klicks der
// letzten 7 Tage plus den häufigsten Ländern und Geräten, an die Gruppe tool-go. Versand über
// settings (notify aus lib/stack-mail.js, Sekret SETTINGS_INTERNAL_SECRET).
//
// Muster: doku/lib/deadline-digest.js (Berlin-Kalender, ISO-Kalenderwoche, Sendefenster, Merker je
// Woche im Speicher, dedupeKey). Kein eigener Zustand in der Datenbank, kein Schema-Zuwachs.
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");
const WINDOW_DAYS = 7;
const TOP_N = 3;
const EVENT = "go.links_weekly";
const TICK_MS = 10 * 60 * 1000;

// Kalenderdaten in Europe/Berlin, unabhängig von der Zeitzone des Containers.
function berlinParts(now) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
  }).formatToParts(new Date(now));
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  return {
    year: Number(get("year")), month: Number(get("month")), day: Number(get("day")),
    hour: Number(get("hour")), minute: Number(get("minute")), weekday: get("weekday"),
  };
}

// ISO-Kalenderwoche als "2026-W39" (für Merker und dedupeKey).
function isoWeek(now) {
  const p = berlinParts(now);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function inSendWindow(now) {
  const p = berlinParts(now);
  return p.weekday === "Mon" && p.hour >= 6 && p.hour < 8;
}

// Klicks + Top-Länder/-Geräte je Link der letzten WINDOW_DAYS Tage. Nur Links mit weekly_report =
// true, nicht archiviert; Kunden im zentralen Papierkorb sind schon draußen (die Auswahl im Editor
// ist an denselben Link gebunden, der beim Aufrufen ohnehin 404 würde). Bots zählen nicht mit —
// dieselbe Regel wie beim Klick-Limit.
async function collect(pool, { now = Date.now() } = {}) {
  const { rows: links } = await pool.query(
    `SELECT id, short_code, title, target_url, customer_name FROM links WHERE weekly_report = true AND archived_at IS NULL ORDER BY short_code`
  );
  const items = [];
  for (const link of links) {
    const totals = (
      await pool.query(
        `SELECT COUNT(*)::int AS n, COUNT(DISTINCT visitor_id)::int AS unique_n FROM hits
          WHERE carrier_type = 'link' AND carrier_id = $1 AND event = 'click' AND is_bot = false
            AND occurred_at > now() - interval '${WINDOW_DAYS} days'`,
        [link.id]
      )
    ).rows[0];
    let countries = [];
    let devices = [];
    if (totals.n > 0) {
      countries = (
        await pool.query(
          `SELECT COALESCE(country, 'Unbekannt') AS label, COUNT(*)::int AS n FROM hits
            WHERE carrier_type = 'link' AND carrier_id = $1 AND event = 'click' AND is_bot = false
              AND occurred_at > now() - interval '${WINDOW_DAYS} days'
            GROUP BY 1 ORDER BY n DESC LIMIT ${TOP_N}`,
          [link.id]
        )
      ).rows;
      devices = (
        await pool.query(
          `SELECT COALESCE(device_type, 'Unbekannt') AS label, COUNT(*)::int AS n FROM hits
            WHERE carrier_type = 'link' AND carrier_id = $1 AND event = 'click' AND is_bot = false
              AND occurred_at > now() - interval '${WINDOW_DAYS} days'
            GROUP BY 1 ORDER BY n DESC LIMIT ${TOP_N}`,
          [link.id]
        )
      ).rows;
    }
    items.push({ link, clicks: totals.n, unique: totals.unique_n, countries, devices });
  }
  return items;
}

// Text der Mail. null, wenn kein einziger Link den Wochenbericht angeschaltet hat — dann geht auch
// keine Mail raus (anders als "Link hat 0 Klicks": der bleibt drin, das ist ja gerade die Aussage).
function buildDigest(items, { baseUrl, brandName, now = Date.now() }) {
  if (!items || items.length === 0) return null;
  const totalClicks = items.reduce((sum, i) => sum + i.clicks, 0);
  const lines = [`Wochenbericht Kurzlinks (letzte ${WINDOW_DAYS} Tage): ${items.length} ${items.length === 1 ? "Link" : "Links"}, ${totalClicks} ${totalClicks === 1 ? "Klick" : "Klicks"} insgesamt.`];
  for (const i of items) {
    const l = i.link;
    const label = `${l.short_code}${l.title ? ` „${l.title}“` : ""}${l.customer_name ? ` (${l.customer_name})` : ""}`;
    lines.push("", `${label}: ${i.clicks} ${i.clicks === 1 ? "Klick" : "Klicks"}${i.unique ? `, ${i.unique} eindeutig` : ""}`);
    if (i.countries.length) lines.push(`  Länder: ${i.countries.map((c) => `${c.label} (${c.n})`).join(", ")}`);
    if (i.devices.length) lines.push(`  Geräte: ${i.devices.map((d) => `${d.label} (${d.n})`).join(", ")}`);
    if (baseUrl) lines.push(`  Ansehen: ${baseUrl}/app/#/link/${l.id}`);
  }
  if (brandName) lines.push("", brandName);
  const p = berlinParts(now);
  return {
    subject: `Link-Wochenbericht: ${items.length} ${items.length === 1 ? "Link" : "Links"}, ${totalClicks} ${totalClicks === 1 ? "Klick" : "Klicks"}`,
    text: lines.join("\n"),
    total: items.length,
    clicks: totalClicks,
    date: `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`,
  };
}

// Ein Durchlauf. `force` umgeht Fenster und Wochenmerker (für Tests und einen späteren
// „jetzt senden"-Knopf). Liefert, was passiert ist; wirft nie.
function createDigestJob({ pool, notify, baseUrl, brandName, log = console }) {
  let lastWeek = null;
  let running = false;
  async function runOnce({ now = Date.now(), force = false } = {}) {
    if (!serviceAuth.canCall("settings")) return { skipped: "kein-secret" };
    if (!force && !inSendWindow(now)) return { skipped: "ausserhalb-fenster" };
    const week = isoWeek(now);
    if (!force && lastWeek === week) return { skipped: "schon-gesendet" };
    if (running) return { skipped: "laeuft" };
    running = true;
    try {
      const items = await collect(pool, { now });
      const digest = buildDigest(items, { baseUrl, brandName, now });
      if (!digest) {
        lastWeek = week;
        return { skipped: "keine-links", week };
      }
      const payload = {
        app: "go",
        event: EVENT,
        recipients: { groups: ["tool-go"] },
        subject: digest.subject,
        text: digest.text,
        dedupeKey: `${EVENT}:${week}`,
      };
      if (baseUrl) payload.url = `${baseUrl}/app/#/links`;
      const r = await notify(payload);
      // Nur ein angenommener Auftrag gilt als erledigt; sonst versucht es der nächste Takt im
      // Fenster erneut (settings erkennt eine Doppelung am dedupeKey).
      if (r && r.ok) lastWeek = week;
      else log.error(`go: Link-Wochenbericht nicht zugestellt: ${(r && r.reason) || "unbekannt"}`);
      return { sent: !!(r && r.ok), week, total: digest.total, clicks: digest.clicks };
    } catch (err) {
      log.error("go: Link-Wochenbericht fehlgeschlagen:", err.message);
      return { error: true };
    } finally {
      running = false;
    }
  }
  function start(intervalMs = TICK_MS) {
    if (!serviceAuth.canCall("settings")) return null;
    const timer = setInterval(() => {
      runOnce().catch(() => {});
    }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }
  return { runOnce, start };
}

module.exports = { EVENT, WINDOW_DAYS, berlinParts, isoWeek, inSendWindow, collect, buildDigest, createDigestJob };
