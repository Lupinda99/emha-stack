const serviceAuth = require("@emha/stack-core/service-auth");
const audience = require("./notify-audience");
// Wöchentlicher Fristen-Digest (Vertrag Einstellungen, Abschnitt 4: `doku.deadlines_weekly`).
// Montags früh geht an die Mitglieder der Gruppe tool-doku eine Mail mit allen Fristen der
// nächsten 30 Tage (und den bereits überfälligen), gruppiert nach Kunde, mit Link auf die
// Ablauf-Ansicht. Versand über settings (`notify`), das Gruppe → Nutzer → Adresse auflöst und die
// Vorliebe prüft (Vorgabe: aus). Keine Schemaänderung, kein eigener Zustand in der Datenbank.
//
// DATENSCHUTZ: doku enthält echte Kundendaten. In der Mail stehen nur Kundenname, Art, Bezeichnung
// (Asset-Name, Lizenzprodukt) und Datum — für Zugangsdaten NICHT einmal die Anwendung, nur die
// Anzahl und das früheste Datum. Nie Benutzernamen, Passwörter, Schlüssel, Notizen, IPs.
//
// Zeitplan: der Takt fragt alle 10 Minuten; gesendet wird im Fenster Montag 06:00–07:59
// Europe/Berlin, je Kalenderwoche einmal (Merker im Speicher). Ein Neustart im Fenster schützt der
// dedupeKey je Woche (settings dedupliziert eine Stunde); ist der Dienst im ganzen Fenster aus,
// entfällt der Digest dieser Woche — die Ablauf-Ansicht bleibt ja da.
const assets = require("../assets");

const WINDOW_DAYS = 30;
const MAX_LINES_PER_CUSTOMER = 15;
const EVENT = "doku.deadlines_weekly";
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

// Resttage nach Berliner Kalendertag. Eine Rechnung für alle Fristen in doku (Ablauf-Ansicht,
// Attention, Fristen-Route, Erinnerungen, Digest), sonst weichen sie an der Tagesgrenze ab.
function daysUntil(isoDate, now) {
  return assets.daysUntil(isoDate, now);
}

function whenWord(daysLeft) {
  if (daysLeft < 0) return daysLeft === -1 ? "seit 1 Tag überfällig" : `seit ${-daysLeft} Tagen überfällig`;
  if (daysLeft === 0) return "heute";
  if (daysLeft === 1) return "morgen";
  return `in ${daysLeft} Tagen`;
}

function germanDate(iso) {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

// Fristen einsammeln. Die Quellen sind dieselben wie in GET /api/ablauf (assets-routes.js):
// Assets mit Ablauffeld, Lizenzen, Zugangsdaten mit Erneuerungsintervall, Garantie. Alle lassen Kunden
// im Papierkorb bereits weg. Die Zeilen werden hier auf das Nötigste reduziert.
// Vierte Quelle (Paket P17 fristen): Garantieende der Geräte, optional — ohne die Abhängigkeit
// bleibt der Digest, wie er war. Nur Gerätename und Datum, nie Seriennummer oder IP.
async function collect({ expiringAssets, expiringLicenses, expiringCredentials, expiringWarranties, expiringRackChecks, now = Date.now() }) {
  const [assetItems, licenseRows, credentialRows, warrantyRows, rackCheckRows] = await Promise.all([
    expiringAssets({ days: WINDOW_DAYS }),
    expiringLicenses(WINDOW_DAYS),
    expiringCredentials(WINDOW_DAYS),
    typeof expiringWarranties === "function" ? expiringWarranties(WINDOW_DAYS) : [],
    // Fünfte Quelle (Schrankprüfung vor Ort, lib/rack-check-due.js), ebenfalls optional. Überfällige bleiben in der Liste, bis geprüft ist.
    typeof expiringRackChecks === "function" ? expiringRackChecks(WINDOW_DAYS) : [],
  ]);
  const items = [];
  for (const a of assetItems || []) {
    items.push({ customerId: a.customerId, customer: a.customer, kind: "asset", label: `${a.typeName || "Asset"} „${a.title}“: ${a.field}`, date: a.date });
  }
  for (const l of licenseRows || []) {
    items.push({ customerId: l.customer_id, customer: l.customer_name, kind: "license", label: `Lizenz „${l.produkt || "ohne Produkt"}“`, date: l.ablaufdatum });
  }
  for (const c of credentialRows || []) {
    items.push({ customerId: c.customer_id, customer: c.customer_name, kind: "credential", label: null, date: c.rotate_date });
  }
  for (const w of warrantyRows || []) {
    items.push({ customerId: w.customer_id, customer: w.customer_name, kind: "warranty", label: `Garantie „${w.name || "ohne Name"}“`, date: w.warranty_until });
  }
  for (const r of rackCheckRows || []) {
    items.push({ customerId: r.customer_id, customer: r.customer_name, kind: "rackcheck", label: `Schrankprüfung „${r.name || "ohne Name"}“`, date: r.due });
  }
  return items
    .map((i) => ({ ...i, daysLeft: daysUntil(i.date, now) }))
    .filter((i) => i.daysLeft !== null && i.daysLeft <= WINDOW_DAYS);
}

// Text der Mail. null, wenn es nichts zu melden gibt — dann geht auch keine Mail raus.
function buildDigest(items, { baseUrl, brandName, now = Date.now() }) {
  if (!items || items.length === 0) return null;
  const byCustomer = new Map();
  for (const i of items) {
    if (!byCustomer.has(i.customerId)) byCustomer.set(i.customerId, { name: i.customer || "(ohne Name)", items: [] });
    byCustomer.get(i.customerId).items.push(i);
  }
  const customers = [...byCustomer.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name, "de"));
  const overdue = items.filter((i) => i.daysLeft < 0).length;
  const lines = [
    `Fristen der nächsten ${WINDOW_DAYS} Tage: ${items.length} bei ${customers.length} ${customers.length === 1 ? "Kunde" : "Kunden"}${overdue ? `, davon ${overdue} überfällig` : ""}.`,
  ];
  for (const [id, c] of customers) {
    lines.push("", c.name);
    const sorted = c.items.slice().sort((a, b) => a.daysLeft - b.daysLeft);
    const credentials = sorted.filter((i) => i.kind === "credential");
    const named = sorted.filter((i) => i.kind !== "credential");
    for (const i of named.slice(0, MAX_LINES_PER_CUSTOMER)) {
      lines.push(`- ${i.label} — ${germanDate(i.date)} (${whenWord(i.daysLeft)})`);
    }
    if (named.length > MAX_LINES_PER_CUSTOMER) lines.push(`- … und ${named.length - MAX_LINES_PER_CUSTOMER} weitere`);
    if (credentials.length) {
      const first = credentials[0];
      lines.push(`- Zugänge: ${credentials.length} Erneuerung${credentials.length === 1 ? "" : "en"} fällig, früheste ${germanDate(first.date)} (${whenWord(first.daysLeft)})`);
    }
    if (baseUrl) lines.push(`  Ansehen: ${baseUrl}/#/ablauf?tage=${WINDOW_DAYS}&kunde=${id}`);
  }
  if (baseUrl) lines.push("", `Alle Fristen: ${baseUrl}/#/ablauf?tage=${WINDOW_DAYS}`);
  if (brandName) lines.push("", brandName);
  const p = berlinParts(now);
  return {
    subject: `Fristen-Übersicht KW ${isoWeek(now).slice(-2)}: ${items.length} ${items.length === 1 ? "Frist" : "Fristen"}${overdue ? ` (${overdue} überfällig)` : ""}`,
    text: lines.join("\n"),
    total: items.length,
    customers: customers.length,
    date: `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`,
  };
}

// Ein Durchlauf. `force` umgeht Fenster und Wochenmerker (für Tests und einen späteren
// „jetzt senden"-Knopf). Liefert, was passiert ist; wirft nie.
// `excludeCustomers(ids)` (optional) liefert aus den Kunden-IDs die, die im Digest fehlen sollen — server.js gibt die
// Demo-Kunden mit (lib/demo-customers.js), deren Fristen sind erfunden.
// `centralOf(ids)` (optional): Map lokale Kunden-ID → zentrale Kennung für den Kundenkreis (P7).
function createDigestJob({ collectDeps, notify, baseUrl, brandName, log = console, excludeCustomers = null, centralOf = null }) {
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
      const collected = await collect({ ...collectDeps, now });
      const skip = excludeCustomers ? await excludeCustomers(collected.map((i) => i.customerId)) : new Set();
      const items = collected.filter((i) => !skip.has(i.customerId));
      const digest = buildDigest(items, { baseUrl, brandName, now });
      if (!digest) {
        lastWeek = week;
        return { skipped: "keine-fristen", week };
      }
      const payload = {
        app: "doku",
        event: EVENT,
        recipients: { groups: ["tool-doku"] },
        subject: digest.subject,
        text: digest.text,
        dedupeKey: `${EVENT}:${week}`,
      };
      if (baseUrl) payload.url = `${baseUrl}/#/ablauf?tage=${WINDOW_DAYS}`;
      // Kundenkreis (P7): Sammelmail über mehrere Kunden nur an Unbeschränkte, über einen Kunden an dessen Kreis.
      const customerId = await audience.forCustomers(items.map((i) => i.customerId), centralOf);
      if (customerId) payload.customerId = customerId;
      const r = await notify(payload);
      // Nur ein angenommener Auftrag gilt als erledigt; sonst versucht es der nächste Takt im
      // Fenster erneut (settings erkennt eine Doppelung am dedupeKey).
      if (r && r.ok) lastWeek = week;
      else log.error(`doku: Fristen-Digest nicht zugestellt: ${(r && r.reason) || "unbekannt"}`);
      return { sent: !!(r && r.ok), week, total: digest.total, customers: digest.customers };
    } catch (err) {
      // Keine Daten ins Log, nur die Meldung.
      log.error("doku: Fristen-Digest fehlgeschlagen:", err.message);
      return { error: true };
    } finally {
      running = false;
    }
  }
  function start(intervalMs = TICK_MS) {
    if (!serviceAuth.canCall("settings")) return null;
    const timer = setInterval(() => { runOnce().catch(() => {}); }, intervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }
  return { runOnce, start };
}

module.exports = { EVENT, WINDOW_DAYS, berlinParts, isoWeek, inSendWindow, daysUntil, collect, buildDigest, createDigestJob };
