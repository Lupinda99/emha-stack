#!/usr/bin/env node
// Demo-Seed für go: drei fiktive Kunden aus der Whitelabel-Spec
// (docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md §6) — Musterbau GmbH,
// Zahnarztpraxis Dr. Beispiel, Kanzlei Muster & Partner — je eine Kampagne mit 2-3 Kurzlinks und
// einem Tracking-Pixel, dazu 40-80 historische Treffer über die letzten 30 Tage (Desktop/Mobil,
// E-Mail-Client-Öffnungen, wenige Konversionen). Zielgruppe: Kaufinteressenten-Demo, keine
// Bezüge zu echten emha-Kunden.
//
// Idempotent über den Kampagnennamen: existiert eine Kampagne mit diesem Namen bereits, wird sie
// (und alles, was für sie angelegt würde) übersprungen und als "bereits vorhanden" gemeldet.
//
// Aufruf (im Container):
//   node seed-demo.js            Legt fehlende Demo-Kampagnen an.
//   node seed-demo.js --dry-run  Zeigt nur, was angelegt würde, schreibt nichts.
//   node seed-demo.js --help     Diese Hilfe.
//
// Dieses Modul erzwingt beim Laden keine Datenbankverbindung: `pool` wird erst innerhalb von
// applySeed() geladen, buildDemoData() ist eine reine Funktion (kein DB-, kein Netzwerkzugriff).
"use strict";

const crypto = require("crypto");
const { DOMAIN } = require("./lib/util");
const { parseUa, detectEmailClient, detectBot } = require("./lib/ua");

const CREATED_BY = `demo@${DOMAIN}`;

// ---- realistische User-Agents: Desktop/Mobil-Browser fürs Klicken, Mail-Clients fürs Öffnen ----
const DESKTOP_UAS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:129.0) Gecko/20100101 Firefox/129.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
];
const MOBILE_UAS = [
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Mobile Safari/537.36",
];
const OPEN_UAS = {
  outlook: "Mozilla/4.0 (compatible; MSOffice 16; ms-office)",
  gmailProxy: "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)",
  appleMail: "Mail/3826.400.131.1.1 CFNetwork/1494.0.7 Darwin/23.4.0",
};
// gelegentlicher Linkvorschau-„Klick“ (Messenger-Preview), damit die Bot-Erkennung in der Demo
// auch mal anschlägt.
const PREVIEW_BOT_UA = "Mozilla/5.0 (compatible; WhatsApp/2.24.8.75 A)";

const CITY_REGION = { Ulm: "Baden-Württemberg", "Neu-Ulm": "Bayern", Augsburg: "Bayern", Stuttgart: "Baden-Württemberg" };

const CUSTOMERS = [
  {
    key: "musterbau",
    name: "Musterbau GmbH",
    domain: "musterbau.example",
    campaign: "Musterbau Frühjahrsaktion 2026",
    cities: ["Ulm", "Neu-Ulm"],
    hitRange: [60, 80],
    conversionRate: 0.08,
    pixelName: "Frühjahrsaktion 2026 – Öffnungs-Pixel",
    links: [
      { shortCode: "demo-musterbau-aktion", title: "Landingpage Frühjahrsaktion", path: "/aktion/fruehjahr-2026", utm_source: "mailing", utm_medium: "email", utm_campaign: "fruehjahr-2026" },
      { shortCode: "demo-musterbau-angebot", title: "Angebot anfordern", path: "/angebot", utm_source: "mailing", utm_medium: "email", utm_campaign: "fruehjahr-2026", conversionLabel: "Angebotsanfrage abgeschickt" },
      { shortCode: "demo-musterbau-referenzen", title: "Referenzen Bauhof Neu-Ulm", path: "/referenzen/bauhof-neu-ulm", utm_source: "mailing", utm_medium: "email", utm_campaign: "fruehjahr-2026" },
    ],
  },
  {
    key: "praxis",
    name: "Zahnarztpraxis Dr. Beispiel",
    domain: "praxis-beispiel.example",
    campaign: "Praxis Recall-Mailing",
    cities: ["Augsburg"],
    hitRange: [40, 55],
    conversionRate: 0.1,
    pixelName: "Recall-Mailing – Öffnungs-Pixel",
    links: [
      { shortCode: "demo-praxis-recall", title: "Recall-Info Vorsorgeuntersuchung", path: "/recall/vorsorge-2026", utm_source: "mailing", utm_medium: "email", utm_campaign: "recall-2026" },
      { shortCode: "demo-praxis-termin", title: "Termin online buchen", path: "/termin-buchen", utm_source: "mailing", utm_medium: "email", utm_campaign: "recall-2026", conversionLabel: "Termin gebucht" },
    ],
  },
  {
    key: "kanzlei",
    name: "Kanzlei Muster & Partner",
    domain: "kanzlei-muster.example",
    campaign: "Kanzlei Mandanten-Newsletter",
    cities: ["Stuttgart"],
    hitRange: [45, 65],
    conversionRate: 0.07,
    pixelName: "Mandanten-Newsletter – Öffnungs-Pixel",
    links: [
      { shortCode: "demo-kanzlei-steuertipps", title: "Steuertipps 2026 lesen", path: "/newsletter/steuertipps-2026", utm_source: "newsletter", utm_medium: "email", utm_campaign: "mandanten-2026" },
      { shortCode: "demo-kanzlei-checkliste", title: "Checkliste Jahresabschluss", path: "/downloads/checkliste-jahresabschluss", utm_source: "newsletter", utm_medium: "email", utm_campaign: "mandanten-2026" },
      { shortCode: "demo-kanzlei-termin", title: "Beratungstermin vereinbaren", path: "/beratungstermin", utm_source: "newsletter", utm_medium: "email", utm_campaign: "mandanten-2026", conversionLabel: "Beratungstermin angefragt" },
    ],
  },
];

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
function randInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

// Grob am Tagesverlauf einer deutschen Mailing-Kampagne orientiert: Vormittags- und
// Feierabend-Peak, kaum Öffnungen/Klicks nachts (Index = Stunde 0..23).
const HOUR_WEIGHTS = [1, 1, 1, 1, 1, 1, 2, 4, 7, 9, 8, 7, 6, 6, 6, 7, 7, 8, 9, 8, 6, 4, 3, 2];
function weightedHour() {
  const total = HOUR_WEIGHTS.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let h = 0; h < HOUR_WEIGHTS.length; h++) {
    r -= HOUR_WEIGHTS[h];
    if (r <= 0) return h;
  }
  return 12;
}
function randomOccurredAt() {
  const d = new Date();
  d.setDate(d.getDate() - randInt(0, 29));
  d.setHours(weightedHour(), randInt(0, 59), randInt(0, 59), 0);
  return d;
}

function enrichHit(ua) {
  const parsed = parseUa(ua);
  const mail = detectEmailClient(ua);
  const bot = detectBot({ ua, method: "GET", parsed });
  return { ...parsed, email_client: mail.email_client, proxied: mail.proxied, is_bot: bot.is_bot, bot_reason: bot.bot_reason };
}

// Reine Datenaufbau-Funktion: kein DB-, kein Netzwerkzugriff. Liefert für jeden fiktiven Kunden
// einen vollständigen Plan (Kampagne, Links, Pixel, historische Treffer inkl. Anreicherung).
function buildCampaignPlan(customer) {
  const hitCount = randInt(customer.hitRange[0], customer.hitRange[1]);
  const hits = [];
  for (let i = 0; i < hitCount; i++) {
    const city = pick(customer.cities);
    const region = CITY_REGION[city] || null;
    const isOpen = Math.random() < 0.55;
    if (isOpen) {
      const ua = OPEN_UAS[pick(["outlook", "gmailProxy", "appleMail"])];
      hits.push({ carrier: "pixel", event: "open", ua, city, region, occurredAt: randomOccurredAt(), ...enrichHit(ua) });
      continue;
    }
    const linkIndex = randInt(0, customer.links.length - 1);
    const link = customer.links[linkIndex];
    const isPreviewBot = Math.random() < 0.04;
    const ua = isPreviewBot ? PREVIEW_BOT_UA : pick(Math.random() < 0.45 ? MOBILE_UAS : DESKTOP_UAS);
    const enriched = enrichHit(ua);
    const isConversion = !isPreviewBot && !enriched.is_bot && link.conversionLabel && Math.random() < customer.conversionRate;
    hits.push({
      carrier: "link", linkIndex, event: "click", ua, city, region, occurredAt: randomOccurredAt(), ...enriched,
      utm_source: link.utm_source, utm_medium: link.utm_medium, utm_campaign: link.utm_campaign,
      conversion: isConversion ? { value: null, label: link.conversionLabel } : null,
    });
  }
  hits.sort((a, b) => a.occurredAt - b.occurredAt);
  return {
    customerKey: customer.key,
    customerName: customer.name,
    campaignName: customer.campaign,
    pixelName: customer.pixelName,
    links: customer.links.map((l) => ({
      shortCode: l.shortCode,
      title: l.title,
      targetUrl: `https://${customer.domain}${l.path}`,
      utm_source: l.utm_source,
      utm_medium: l.utm_medium,
      utm_campaign: l.utm_campaign,
    })),
    hits,
  };
}

function buildDemoData() {
  return CUSTOMERS.map(buildCampaignPlan);
}

// Schreibt einen Plan in die Datenbank (eine Transaktion je Kunde, damit ein Fehler mittendrin
// keine halbe Kampagne hinterlässt).
async function writePlan(pool, plan) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const camp = await client.query(
      "INSERT INTO campaigns (name, created_by, customer_name) VALUES ($1,$2,$3) RETURNING id",
      [plan.campaignName, CREATED_BY, plan.customerName]
    );
    const campaignId = camp.rows[0].id;
    const linkIds = [];
    for (const link of plan.links) {
      const r = await client.query(
        `INSERT INTO links (short_code, target_url, title, utm_source, utm_medium, utm_campaign, created_by, campaign_id, customer_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [link.shortCode, link.targetUrl, link.title, link.utm_source, link.utm_medium, link.utm_campaign, CREATED_BY, campaignId, plan.customerName]
      );
      linkIds.push(r.rows[0].id);
    }
    const pixelToken = crypto.randomBytes(16).toString("hex");
    const pixelRes = await client.query(
      "INSERT INTO pixels (name, token, created_by, campaign_id, customer_name) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [plan.pixelName, pixelToken, CREATED_BY, campaignId, plan.customerName]
    );
    const pixelId = pixelRes.rows[0].id;
    let conversions = 0;
    for (const hit of plan.hits) {
      const carrierId = hit.carrier === "pixel" ? pixelId : linkIds[hit.linkIndex];
      const token = crypto.randomUUID();
      const hitRes = await client.query(
        `INSERT INTO hits (carrier_type, carrier_id, event, occurred_at, token, country, region, city, timezone, language,
           user_agent, browser, browser_version, os, os_version, device_type, device_vendor, device_model,
           email_client, is_bot, bot_reason, proxied, utm_source, utm_medium, utm_campaign)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) RETURNING id`,
        [
          hit.carrier, carrierId, hit.event, hit.occurredAt.toISOString(), token, "DE", hit.region, hit.city, "Europe/Berlin", "de-DE",
          hit.ua, hit.browser, hit.browser_version, hit.os, hit.os_version, hit.device_type, hit.device_vendor, hit.device_model,
          hit.email_client, hit.is_bot, hit.bot_reason, hit.proxied,
          hit.utm_source || null, hit.utm_medium || null, hit.utm_campaign || null,
        ]
      );
      if (hit.conversion) {
        await client.query("INSERT INTO conversions (hit_id, value, label) VALUES ($1,$2,$3)", [hitRes.rows[0].id, hit.conversion.value, hit.conversion.label]);
        conversions++;
      }
    }
    await client.query("COMMIT");
    return { links: plan.links.length, pixels: 1, hits: plan.hits.length, conversions };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Legt fehlende Demo-Kampagnen an (oder meldet nur, was --dry-run anlegen würde). `pool` wird erst
// hier geladen, damit das reine Laden dieses Moduls (z. B. im Unit-Test) keine DB-Verbindung braucht.
async function applySeed({ dryRun = false } = {}) {
  const { pool } = require("./lib/db");
  const plans = buildDemoData();
  const summary = [];
  for (const plan of plans) {
    const existing = await pool.query("SELECT id FROM campaigns WHERE name = $1", [plan.campaignName]);
    if (existing.rows.length) {
      summary.push({ customer: plan.customerName, campaign: plan.campaignName, status: "bereits vorhanden" });
      continue;
    }
    if (dryRun) {
      summary.push({
        customer: plan.customerName,
        campaign: plan.campaignName,
        status: "würde angelegt",
        links: plan.links.length,
        pixels: 1,
        hits: plan.hits.length,
        conversions: plan.hits.filter((h) => h.conversion).length,
      });
      continue;
    }
    const result = await writePlan(pool, plan);
    summary.push({ customer: plan.customerName, campaign: plan.campaignName, status: "angelegt", ...result });
  }
  return summary;
}

function printHelp() {
  console.log(`Demo-Seed für go

Legt drei fiktive Test-Kampagnen an (Musterbau GmbH, Zahnarztpraxis Dr. Beispiel,
Kanzlei Muster & Partner), je mit Kurzlinks, einem Tracking-Pixel und historischen
Treffern der letzten 30 Tage. Idempotent: bereits vorhandene Kampagnen (per Name)
werden übersprungen.

Aufruf:
  node seed-demo.js            Legt fehlende Demo-Kampagnen an.
  node seed-demo.js --dry-run  Zeigt nur, was angelegt würde, schreibt nichts.
  node seed-demo.js --help     Diese Hilfe.`);
}

function formatSummary(summary) {
  return summary
    .map((s) => {
      if (s.status === "bereits vorhanden") return `${s.customer} — "${s.campaign}": bereits vorhanden, übersprungen.`;
      return `${s.customer} — "${s.campaign}": ${s.status} (${s.links} Links, ${s.pixels} Pixel, ${s.hits} Treffer, ${s.conversions} Konversionen).`;
    })
    .join("\n");
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    printHelp();
    return;
  }
  const summary = await applySeed({ dryRun: args.includes("--dry-run") });
  console.log(formatSummary(summary));
  const { pool } = require("./lib/db");
  await pool.end().catch(() => {});
}

if (require.main === module) {
  main().catch((err) => {
    console.error("seed-demo fehlgeschlagen:", err);
    process.exit(1);
  });
}

module.exports = { buildDemoData, applySeed, formatSummary, CUSTOMERS, CREATED_BY };
