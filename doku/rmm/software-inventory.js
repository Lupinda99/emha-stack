// Softwarebestand über alle Geräte und mögliche Schwachstellen (Masterplan Kap. 21, 95; Agent 2.6).
//
// Bestand: jede Programmliste (SOFTWARE_LIST) und jede WinGet-Aktualisierungsliste (SOFTWARE_UPGRADES)
//   ersetzt den Stand des Geräts in rmm_device_software(_upgrades) — egal, ob ein Techniker sie
//   angefordert hat oder der Tagestakt hier. Der Takt fragt jedes Gerät einmal am Tag.
//
// Schwachstellen: Abgleich mit der National Vulnerability Database (NVD, NIST) in zwei Schritten.
//   1. Programmname → CPE (Hersteller:Produkt). Nur wenn der CPE-Titel eindeutig zum Programmnamen
//      passt (Wortüberdeckung) UND der Hersteller im Herausgeber vorkommt — lieber keine Zuordnung
//      als eine falsche. Falsche Zuordnungen lassen sich von Hand ausschließen.
//   2. Je (Produkt, Version) die CVEs, deren Konfiguration diese Version einschließt
//      (virtualMatchString). Dazu die CISA-Liste der bekannt ausgenutzten Lücken (KEV).
//   Ohne API-Schlüssel erlaubt die NVD 5 Anfragen je 30 Sekunden — der Nachtlauf hält sich daran
//   und arbeitet eine begrenzte Zahl je Lauf ab; mit NVD_API_KEY (Umgebung) geht es zehnmal schneller.
//   Das Ergebnis heißt bewusst "mögliche Schwachstellen": es ist ein Namensabgleich, kein Scanner.
const https = require("https");
const commandQueue = require("./command-queue");
const commandState = require("./command-state");
const deviceEvents = require("../lib/device-events");

const LOCK_SCAN = 7754;
const LOCK_CVE = 7755;

// Normalisierter Name: Kleinbuchstaben, ohne Versionsnummern, Architektur- und Sprachzusätze —
// "Mozilla Firefox (x64 de)" und "Mozilla Firefox 130.0 (x64 en-US)" werden derselbe Schlüssel.
function nameKey(name) {
  return String(name || "").toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(x64|x86|64-bit|32-bit|64 bit|32 bit)\b/g, " ")
    .replace(/\bv?\d+(\.\d+){1,3}\b/g, " ")
    .replace(/[^a-z0-9+#.& -]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, 120);
}

// Geräte-Ereignisse (Paket P2 timeline, lib/device-events.js): vor dem DELETE den alten Stand lesen, danach
// Diff und Ereigniszeilen in DERSELBEN Transaktion wie das Ersetzen — beides oder nichts. Ein zweites
// gleiches Inventar erzeugt keine Zeile, die erste Liste eines Geräts merkt nur. Agenten in Quarantäne oder
// mit offener Freigabe erzeugen keine Ereignisse. Nach außen (Katalog) erst nach dem COMMIT.
async function ingestList(db, agent, data) {
  const list = Array.isArray(data?.software) ? data.software.slice(0, 2000) : [];
  const client = await db.connect();
  let events = [];
  try {
    await client.query("BEGIN");
    const before = deviceEvents.eventsAllowed(agent)
      ? (await client.query(`SELECT name, version, publisher, name_key AS key FROM rmm_device_software WHERE agent_id = $1`, [agent.id])).rows
      : [];
    await client.query(`DELETE FROM rmm_device_software WHERE agent_id = $1`, [agent.id]);
    const seen = new Set();
    const after = [];
    for (const s of list) {
      const name = String(s?.name || "").replace(/\u0000/g, "").trim().slice(0, 255);
      const version = String(s?.version || "").replace(/\u0000/g, "").trim().slice(0, 80);
      if (!name || seen.has(`${name}|${version}`)) continue;
      seen.add(`${name}|${version}`);
      const publisher = String(s.publisher || "").replace(/\u0000/g, "").slice(0, 200);
      const key = nameKey(name);
      await client.query(
        `INSERT INTO rmm_device_software (agent_id, name, version, publisher, install_date, arch, name_key) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [agent.id, name, version, publisher, String(s.installDate || "").slice(0, 8),
         String(s.arch || "").slice(0, 8), key]);
      after.push({ name, version, publisher, key });
    }
    if (before.length) {
      events = deviceEvents.diffSoftware(before, after);
      await deviceEvents.insertEvents(client, agent, events);
    }
    await client.query(`UPDATE rmm_agents SET software_scanned_at = now() WHERE id = $1`, [agent.id]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  if (events.length) await deviceEvents.publish(db, agent, events);
  return { events: events.length };
}

async function ingestUpgrades(db, agent, data) {
  const list = Array.isArray(data?.upgrades) ? data.upgrades.slice(0, 500) : [];
  await db.query(`DELETE FROM rmm_device_software_upgrades WHERE agent_id = $1`, [agent.id]);
  for (const u of list) {
    const id = String(u?.id || "");
    if (!/^[A-Za-z0-9][A-Za-z0-9.+_-]{1,120}$/.test(id)) continue;
    await db.query(
      `INSERT INTO rmm_device_software_upgrades (agent_id, package_id, name, version, available) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (agent_id, package_id) DO NOTHING`,
      [agent.id, id, String(u.name || "").slice(0, 255), String(u.version || "").slice(0, 80), String(u.available || "").slice(0, 80)]);
  }
  await db.query(`UPDATE rmm_agents SET upgrades_scanned_at = now() WHERE id = $1`, [agent.id]);
}

// Tagestakt (alle 10 min aufgerufen): online, Dienstmodus, ab 2.5.0, älter als 24 h → anfragen.
// Höchstens 20 Geräte je Lauf, damit 3000 Geräte nicht in derselben Minute WinGet starten.
async function tick(pool, { logAudit } = {}) {
  const client = await pool.connect();
  let enqueued = 0;
  try {
    if (!(await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_SCAN])).rows[0].ok) return { skipped: true };
    try {
      const rows = (await client.query(
        `SELECT a.* FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
          WHERE a.status = 'active' AND a.service_mode AND a.last_heartbeat_at > now() - interval '5 minutes'
            AND (a.software_scanned_at IS NULL OR a.software_scanned_at < now() - interval '24 hours'
                 OR a.upgrades_scanned_at IS NULL OR a.upgrades_scanned_at < now() - interval '24 hours')
            AND NOT EXISTS (SELECT 1 FROM rmm_commands x WHERE x.agent_id = a.id AND x.type IN ('SOFTWARE_LIST', 'SOFTWARE_UPGRADES')
                              AND x.created_at > now() - interval '6 hours' AND x.source = 'inventory')
          ORDER BY COALESCE(a.software_scanned_at, 'epoch') LIMIT 20`)).rows;
      for (const agent of rows) {
        if (commandState.compareVersions(agent.agent_version || "0.0.0", "2.5.0") < 0) continue;
        for (const type of ["SOFTWARE_LIST", "SOFTWARE_UPGRADES"]) {
          const out = await commandQueue.enqueue(client, { agent, type, params: {}, createdBy: "Softwarebestand", source: "inventory" });
          if (!out.error) enqueued++;
        }
      }
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK_SCAN]).catch(() => {});
    }
  } finally {
    client.release();
  }
  return { enqueued };
}

// --- NVD ----------------------------------------------------------------------------------------

function getJson(url, headers = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": "emha-doku-cve", Accept: "application/json", ...headers }, timeout: timeoutMs }, (res) => {
      const chunks = [];
      let n = 0;
      res.on("data", (c) => { n += c.length; if (n > 20 * 1024 * 1024) res.destroy(new Error("Antwort zu groß")); else chunks.push(c); });
      res.on("end", () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(new Error("Kein JSON")); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("Zeitüberschreitung")));
    req.on("error", reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tokens(s) {
  return new Set(String(s || "").toLowerCase().replace(/[^a-z0-9+]+/g, " ").split(" ").filter((t) => t.length > 1 && !["the", "for", "and", "inc", "ltd", "gmbh", "corporation", "corp", "software", "llc", "release", "version", "setup"].includes(t)));
}

// Welcher CPE passt zu diesem Programm? keywordSearch liefert Kandidaten; genommen wird der, dessen
// Titel die Wörter des Programmnamens am besten abdeckt — und nur, wenn die Deckung hoch ist und
// der CPE-Hersteller im Herausgeber vorkommt.
function pickCpe(nameKeyValue, publisher, products) {
  const want = tokens(nameKeyValue);
  if (!want.size) return null;
  const pub = String(publisher || "").toLowerCase();
  const pubFlat = pub.replace(/[^a-z0-9]/g, "");   // "Node.js Foundation" → "nodejsfoundation" (Hersteller "nodejs")
  let best = null;
  for (const p of products || []) {
    const cpe = p?.cpe;
    if (!cpe || cpe.deprecated) continue;
    const parts = String(cpe.cpeName || "").split(":");
    if (parts.length < 6 || parts[2] !== "a") continue;
    const vendor = parts[3], product = parts[4];
    const title = (cpe.titles || []).find((t) => t.lang === "en")?.title || "";
    const have = tokens(`${title} ${product.replace(/_/g, " ")}`);
    const covered = [...want].filter((t) => have.has(t)).length / want.size;
    const vendorOk = vendor.split("_").some((v) => v.length > 2 && (pub.includes(v) || pubFlat.includes(v.replace(/[^a-z0-9]/g, "")))) || want.has(vendor);
    const score = covered + (vendorOk ? 0.5 : 0);
    if (covered >= 0.75 && vendorOk && (!best || score > best.score)) best = { vendor, product, title, score };
  }
  return best;
}

function cvssOf(cve) {
  const m = cve.metrics || {};
  for (const k of ["cvssMetricV31", "cvssMetricV30", "cvssMetricV40", "cvssMetricV2"]) {
    const x = Array.isArray(m[k]) ? m[k][0] : null;
    if (x?.cvssData?.baseScore != null) return { score: x.cvssData.baseScore, severity: x.cvssData.baseSeverity || x.baseSeverity || "" };
  }
  return { score: null, severity: "" };
}

// CPE-Versionsteil: nur Ziffern, Punkte, Buchstaben — sonst passt virtualMatchString nicht.
function cpeVersion(v) {
  const m = String(v || "").match(/^\d+(\.\d+){0,3}/);
  return m ? m[0] : "";
}

async function runCve(pool, { apiKey = process.env.NVD_API_KEY || "", maxRequests = 60, fetchJson = getJson, wait = sleep } = {}) {
  const client = await pool.connect();
  const stats = { mapped: 0, checked: 0, cves: 0, errors: 0 };
  try {
    if (!(await client.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_CVE])).rows[0].ok) return { skipped: true };
    try {
      const headers = apiKey ? { apiKey } : {};
      const pause = apiKey ? 700 : 6500;
      let budget = maxRequests;

      // KEV einmal je Lauf (ein Abruf, klein genug).
      let kev = new Set();
      try {
        const k = await fetchJson("https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json");
        kev = new Set((k.vulnerabilities || []).map((v) => v.cveID));
      } catch { stats.errors++; }

      // 1. Zuordnung für Namen ohne Eintrag (oder "none" älter als 30 Tage).
      const names = (await client.query(
        `SELECT s.name_key, max(s.publisher) AS publisher FROM rmm_device_software s
          LEFT JOIN rmm_software_cpe c ON c.name_key = s.name_key
          WHERE s.name_key <> '' AND (c.name_key IS NULL OR (c.status = 'none' AND NOT c.manual AND c.checked_at < now() - interval '30 days'))
          GROUP BY s.name_key ORDER BY count(*) DESC LIMIT 200`)).rows;
      for (const n of names) {
        if (budget <= 0) break;
        budget--;
        try {
          const r = await fetchJson(`https://services.nvd.nist.gov/rest/json/cpes/2.0?keywordSearch=${encodeURIComponent(n.name_key)}&resultsPerPage=50`, headers);
          const best = pickCpe(n.name_key, n.publisher, r.products);
          await client.query(
            `INSERT INTO rmm_software_cpe (name_key, vendor, product, title, status, checked_at) VALUES ($1,$2,$3,$4,$5, now())
             ON CONFLICT (name_key) DO UPDATE SET vendor = EXCLUDED.vendor, product = EXCLUDED.product, title = EXCLUDED.title, status = EXCLUDED.status, checked_at = now()
             WHERE NOT rmm_software_cpe.manual`,
            [n.name_key, best?.vendor || "", best?.product || "", best?.title || "", best ? "mapped" : "none"]);
          if (best) stats.mapped++;
        } catch { stats.errors++; }
        await wait(pause);
      }

      // 2. CVEs je (Produkt, Version), die noch nicht oder vor über 7 Tagen geprüft wurden.
      const pairs = (await client.query(
        `SELECT DISTINCT s.name_key, s.version, c.vendor, c.product FROM rmm_device_software s
           JOIN rmm_software_cpe c ON c.name_key = s.name_key AND c.status = 'mapped'
           LEFT JOIN rmm_software_cve_checks k ON k.name_key = s.name_key AND k.version = s.version
          WHERE s.version <> '' AND (k.name_key IS NULL OR k.checked_at < now() - interval '7 days')
          LIMIT 500`)).rows;
      for (const p of pairs) {
        if (budget <= 0) break;
        const ver = cpeVersion(p.version);
        if (!ver) {
          await client.query(`INSERT INTO rmm_software_cve_checks (name_key, version, checked_at, error) VALUES ($1,$2,now(),'Version nicht auswertbar')
                              ON CONFLICT (name_key, version) DO UPDATE SET checked_at = now(), error = EXCLUDED.error`, [p.name_key, p.version]);
          continue;
        }
        budget--;
        try {
          const match = `cpe:2.3:a:${p.vendor}:${p.product}:${ver}`;
          // Seitenweise (höchstens 5 × 2000): alte Versionen verbreiteter Programme haben mehr als
          // eine Seite Treffer (Review 2026-09-24).
          const vulns = [];
          for (let start = 0, total = 1, page = 0; start < total && page < 5; page++) {
            if (page > 0) { budget--; await wait(pause); }
            const r = await fetchJson(`https://services.nvd.nist.gov/rest/json/cves/2.0?virtualMatchString=${encodeURIComponent(match)}&resultsPerPage=2000&startIndex=${start}`, headers);
            vulns.push(...(r.vulnerabilities || []));
            total = Number(r.totalResults) || 0;
            start += Number(r.resultsPerPage) || 2000;
          }
          await client.query(`DELETE FROM rmm_software_cves WHERE name_key = $1 AND version = $2`, [p.name_key, p.version]);
          for (const v of vulns) {
            const cve = v.cve || {};
            if (!/^CVE-\d{4}-\d{4,}$/.test(cve.id || "") || cve.vulnStatus === "Rejected") continue;
            const { score, severity } = cvssOf(cve);
            const summary = ((cve.descriptions || []).find((d) => d.lang === "en")?.value || "").slice(0, 500);
            await client.query(
              `INSERT INTO rmm_software_cves (name_key, version, cve_id, cvss, severity, summary, published, kev) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
               ON CONFLICT DO NOTHING`,
              [p.name_key, p.version, cve.id, score, String(severity).slice(0, 20), summary, cve.published || null, kev.has(cve.id)]);
            stats.cves++;
          }
          await client.query(`INSERT INTO rmm_software_cve_checks (name_key, version, checked_at, error) VALUES ($1,$2,now(),'')
                              ON CONFLICT (name_key, version) DO UPDATE SET checked_at = now(), error = ''`, [p.name_key, p.version]);
          stats.checked++;
        } catch (err) {
          stats.errors++;
          await client.query(`INSERT INTO rmm_software_cve_checks (name_key, version, checked_at, error) VALUES ($1,$2,now(),$3)
                              ON CONFLICT (name_key, version) DO UPDATE SET checked_at = now(), error = EXCLUDED.error`, [p.name_key, p.version, String(err.message).slice(0, 200)]);
        }
        await wait(pause);
      }
      // KEV-Kennzeichen auch für schon gespeicherte Treffer nachziehen.
      if (kev.size) await client.query(`UPDATE rmm_software_cves SET kev = (cve_id = ANY($1::text[])) WHERE kev IS DISTINCT FROM (cve_id = ANY($1::text[]))`, [[...kev]]);
    } finally {
      await client.query(`SELECT pg_advisory_unlock($1)`, [LOCK_CVE]).catch(() => {});
    }
  } finally {
    client.release();
  }
  return stats;
}

// --- Oberfläche ---------------------------------------------------------------------------------

const { scopeOf, requireUnrestricted, unrestricted } = require("../lib/rmm-scope");

function register(app, { pool, requirePermission, logAudit, currentUser }) {
  // Bestand: gruppiert nach Programm (normalisiert), mit Versionen und Anzahl Geräte.
  app.get("/api/rmm/software-inventory", async (req, res) => {
    if (!requirePermission(req, res, "rmm.software.read")) return;
    const q = String(req.query.q || "").trim().toLowerCase().slice(0, 100);
    const customerId = Number(req.query.customer) || null;
    // Kundenkreis: nur Geräte sichtbarer Kunden (auch die Versionen hinter der CVE-Zahl).
    const sc = scopeOf(req);
    const xScope = unrestricted(sc, "cve-versionen") ? "" : ` AND x.agent_id IN (SELECT id FROM rmm_agents WHERE ${sc.sql("customer_id")})`;
    const { rows } = await pool.query(
      `SELECT s.name_key, min(s.name) AS name, max(s.publisher) AS publisher,
              count(DISTINCT s.agent_id)::int AS devices,
              array_agg(DISTINCT s.version) AS versions,
              max(c.status) AS cpe_status, max(c.vendor) AS vendor, max(c.product) AS product,
              (SELECT count(DISTINCT v.cve_id)::int FROM rmm_software_cves v WHERE v.name_key = s.name_key AND v.version IN (SELECT version FROM rmm_device_software x WHERE x.name_key = s.name_key${xScope})) AS cves
         FROM rmm_device_software s JOIN rmm_agents a ON a.id = s.agent_id AND a.status <> 'revoked'
         LEFT JOIN rmm_software_cpe c ON c.name_key = s.name_key
        WHERE ($1 = '' OR lower(s.name) LIKE '%' || $1 || '%' OR lower(s.publisher) LIKE '%' || $1 || '%')
          AND ($2::int IS NULL OR a.customer_id = $2) AND ${sc.sql("a.customer_id")}
        GROUP BY s.name_key ORDER BY count(DISTINCT s.agent_id) DESC, min(s.name) LIMIT 500`, [q, customerId]);
    const scanned = (await pool.query(
      `SELECT count(*) FILTER (WHERE software_scanned_at IS NOT NULL)::int AS scanned, count(*)::int AS total
         FROM rmm_agents WHERE status <> 'revoked' AND ($1::int IS NULL OR customer_id = $1) AND ${sc.sql("customer_id")}`, [customerId])).rows[0];
    res.json({ items: rows, ...scanned });
  });

  // Ein Programm: auf welchen Geräten in welcher Version, mit Schwachstellen je Version.
  app.get("/api/rmm/software-inventory/detail", async (req, res) => {
    if (!requirePermission(req, res, "rmm.software.read")) return;
    const key = String(req.query.key || "").slice(0, 120);
    const devices = (await pool.query(
      `SELECT s.name, s.version, s.publisher, s.install_date, a.id AS agent_id, a.hostname, a.general_device_id, a.customer_id, c.name AS customer_name
         FROM rmm_device_software s JOIN rmm_agents a ON a.id = s.agent_id AND a.status <> 'revoked' JOIN customers c ON c.id = a.customer_id
        WHERE s.name_key = $1 AND ${scopeOf(req).sql("a.customer_id")} ORDER BY c.name, a.hostname`, [key])).rows;
    const cves = (await pool.query(
      `SELECT version, cve_id, cvss, severity, summary, published, kev FROM rmm_software_cves WHERE name_key = $1 ORDER BY kev DESC, cvss DESC NULLS LAST`, [key])).rows;
    const cpe = (await pool.query(`SELECT * FROM rmm_software_cpe WHERE name_key = $1`, [key])).rows[0] || null;
    res.json({ key, devices, cves, cpe });
  });

  // Schwachstellen-Übersicht: je CVE die betroffenen Geräte (nur aktuelle Bestände).
  app.get("/api/rmm/vulnerabilities", async (req, res) => {
    if (!requirePermission(req, res, "rmm.software.read")) return;
    const customerId = Number(req.query.customer) || null;
    // Geräteseite › Details › Schwachstellen (2026-09-30): nur die Programme eines Doku-Geräts. Die
    // Antwort nennt das Gerät zurück (`device`), damit die Oberfläche eine ungefilterte Liste eines
    // älteren Servers nicht als Liste dieses Geräts ausgibt.
    const deviceId = Number.isInteger(Number(req.query.device)) && Number(req.query.device) > 0 ? Number(req.query.device) : null;
    const { rows } = await pool.query(
      `SELECT v.name_key, min(s.name) AS name, v.version, v.cve_id, max(v.cvss) AS cvss, max(v.severity) AS severity, bool_or(v.kev) AS kev,
              max(v.summary) AS summary, count(DISTINCT s.agent_id)::int AS devices
         FROM rmm_software_cves v
         JOIN rmm_device_software s ON s.name_key = v.name_key AND s.version = v.version
         JOIN rmm_agents a ON a.id = s.agent_id AND a.status <> 'revoked'
        WHERE ($1::int IS NULL OR a.customer_id = $1) AND ($2::int IS NULL OR a.general_device_id = $2) AND ${scopeOf(req).sql("a.customer_id")}
        GROUP BY v.name_key, v.version, v.cve_id
        ORDER BY bool_or(v.kev) DESC, max(v.cvss) DESC NULLS LAST LIMIT 500`, [customerId, deviceId]);
    const status = (await pool.query(
      `SELECT (SELECT count(*)::int FROM rmm_software_cpe WHERE status = 'mapped') AS mapped,
              (SELECT count(*)::int FROM rmm_software_cve_checks) AS checked,
              (SELECT max(checked_at) FROM rmm_software_cve_checks) AS last_check`)).rows[0];
    res.json({ items: rows, ...status, device: deviceId });
  });

  // Zuordnung von Hand: ausschließen oder auf vendor:product festlegen.
  app.put("/api/rmm/software-cpe", async (req, res) => {
    if (!requirePermission(req, res, "rmm.software.catalog")) return;
    requireUnrestricted(scopeOf(req)); // globaler Katalog: ändern nur Unbeschränkte
    const key = String(req.body?.key || "").slice(0, 120);
    const ignore = req.body?.ignore === true;
    const vendor = String(req.body?.vendor || "").trim();
    const product = String(req.body?.product || "").trim();
    if (!key) return res.status(400).json({ error: "Programm fehlt." });
    if (!ignore && !(/^[a-z0-9_.\-]{1,100}$/.test(vendor) && /^[a-z0-9_.\-+]{1,100}$/.test(product))) return res.status(400).json({ error: "Hersteller und Produkt in CPE-Schreibweise (klein, z. B. mozilla / firefox)." });
    await pool.query(
      `INSERT INTO rmm_software_cpe (name_key, vendor, product, title, status, manual, checked_at) VALUES ($1,$2,$3,'',$4,true,now())
       ON CONFLICT (name_key) DO UPDATE SET vendor = EXCLUDED.vendor, product = EXCLUDED.product, status = EXCLUDED.status, manual = true, checked_at = now()`,
      [key, ignore ? "" : vendor, ignore ? "" : product, ignore ? "ignored" : "mapped"]);
    // Neue Zuordnung → alte Treffer weg, Versionen neu prüfen lassen.
    await pool.query(`DELETE FROM rmm_software_cves WHERE name_key = $1`, [key]);
    await pool.query(`DELETE FROM rmm_software_cve_checks WHERE name_key = $1`, [key]);
    await logAudit(pool, { entityType: "rmm_software_cpe", entityName: key, action: ignore ? "cpe-ignored" : "cpe-mapped", detail: ignore ? "ausgeschlossen" : `${vendor}:${product}`, actor: currentUser(req) });
    res.json({ ok: true });
  });
}

module.exports = { nameKey, ingestList, ingestUpgrades, tick, runCve, register, pickCpe, cpeVersion };
