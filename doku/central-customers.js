// central-customers.js — Anbindung an den zentralen Kundenstamm (customers.<domain>): der
// Cockpit-Endpunkt (Summary/Geräte, GET /api/internal/customers/:centralId/*) und die
// Reaktivierung im Kundenstamm, wenn ein Kunde aus dokus eigenem Papierkorb zurückgeholt wird.
//
// Reine Logik + eine kleine Middleware-Funktion, absichtlich getrennt von server.js (Muster wie
// documents.js/documents-routes.js und assets.js/assets-routes.js): central-customers.test.js
// prüft Summary-Zusammenbau, 404-Fälle und die Middleware mit einem gemockten Pool/Request, ohne
// dass server.js sich dafür laden lassen müsste (es verbindet beim Import zur echten Datenbank).
//
// KEIN `require("express")` hier (bewusst kein express.Router()): central-customers.test.js läuft
// ungated bei jedem `node --test`, auch im nackten node:20-alpine ohne node_modules (siehe
// scripts/ci.sh) — ein Modul, das node_modules braucht, wäre dort nicht ladbar. Eine gewöhnliche
// `(req, res, next) => …`-Funktion tut es für drei Routen genauso gut; server.js hat express
// längst geladen, wenn es diese Funktion per `app.use(pfad, fn)` einhängt.
"use strict";

const serviceAuth = require("@emha/stack-core/service-auth");
const { CustomersUnavailableError } = require("@emha/stack-core/customers-sync");
// Tiefen-Audit A1, Befund 18: die Garantie-Wache castete „2026-02-30" und lieferte einen 500er.
const { safeDateSql } = require("./lib/field-validate");
const { cablingOf } = require("./lib/cabling-labels");
const trash = require("./trash");
const demoCustomers = require("./lib/demo-customers");
const { scanShortUrl } = require("./lib/scan-token");
const deviceSearch = require("./lib/device-search");
// Nur Node-Bordmittel darunter (crypto), kein node_modules — diese Datei muss auch im nackten
// node:20-alpine ladbar bleiben (siehe Dateikopf).
const { encryptField, decryptField, isDecryptFailure, fieldAad } = require("./crypto-fields");
// RMM-Abdeckung und „Geräte ohne Agent" (Inventar-Abgleich, Paket P6) — ebenfalls ohne node_modules.
const rmmReconcile = require("./lib/rmm-reconcile");
const { columnLabel } = require("./lib/column-labels");
// Resttage der Fristen (daysUntil, Berliner Kalendertag) — ebenfalls ohne node_modules.
const assets = require("./assets");
const enrollmentExpiry = require("./lib/enrollment-expiry");
// Kundenkreis auf den Dienstpfaden (P6): „alle Kunden?" mit Meldung im Probebetrieb.
const { unrestricted } = require("./lib/rmm-scope");

// Dienst-Token (Paket service-auth, lib/service-auth.js) mit erlaubten Absendern `allow`; im
// Übergang das gemeinsame Geheimnis (zeitkonstant, im strikten Betrieb — Standard — nicht mehr).
function secretMatches(req, allow) {
  return serviceAuth.authenticateService(req, { app: "doku", allow }).ok;
}
// Wer welchen internen Kundenpfad aufruft (Kanten-Tabelle, Inventar 2026-10-01).
const CUSTOMER_PATH_CALLERS = {
  summary: ["customers"],
  devices: ["customers", "tickets", "labels", "runbooks"],
  users: ["tickets"],
  "emergency-facts": ["emergency"],
  "billing-counts": ["tickets"],
  cabling: ["labels"],
};

// central_id -> lokale customers.id, nur unter lebenden (nicht in dokus eigenem Papierkorb
// liegenden) Kunden. Eine unbekannte central_id liefert null — beide Aufrufer (Router unten,
// Tests) machen daraus eine 404, nie einen 500.
//
// `activeOnly` (2026-09-22, offene Punkte): Kunden, die im Kundenstamm im Papierkorb liegen
// (lokal `active = false`), gelten für die internen Endpunkte (summary/devices/users) als
// unbekannt — ein anderes Modul soll über einen gelöschten Kunden weder Geräte noch Benutzer
// erfahren. Die übrigen Aufrufer in server.js bleiben bewusst ohne diesen Filter: die
// Deep-Link-Auflösung muss auch inaktive Kunden finden (die Kundenliste zeigt sie auf Wunsch
// an), und der Assistent verlöre sonst seine Eingrenzung und sähe ALLE Kunden.
async function findLocalId(pool, centralId, { activeOnly = false } = {}) {
  if (!centralId) return null;
  const { rows } = await pool.query(
    `SELECT id FROM customers WHERE central_id = $1 AND deleted_at IS NULL${activeOnly ? " AND active IS NOT FALSE" : ""}`,
    [centralId]
  );
  return rows.length ? rows[0].id : null;
}

// Kacheln und Zeilen des Cockpits, die auch ohne das Recht „RMM ansehen“ (rmm.view) sichtbar bleiben
// (Nachbesserung Welle G). Alles andere — offene Alarme, RMM-Abdeckung, Gesundheitsscore, Grundschutz und die
// einzelnen stillen Rechner (kind "device") — trägt `perm`, der Kundenstamm erzwingt es je Nutzer
// (customers/server.js, GET /api/customers/:id/cockpit). Wie bei der Queue (markAttentionPerms): gesperrt ist
// der Vorgabewert, die Liste der offenen Kacheln ist ausdrücklich; eine neue Kachel bleibt zu, bis jemand
// sie hier einträgt. Die Beschriftungen gehören zu Kacheln mit festem Text, nie zu Rechnernamen (kind "device").
const SUMMARY_WITHOUT_RMM = new Set(["Geräte", "Standorte", "Dokumente", "Abläufe (90 Tage)", "Doku-Reifegrad"]);
const SUMMARY_RMM_PERM = "rmm.view";
function markSummaryPerms(items) {
  return items.map((item) => (item.kind !== "device" && SUMMARY_WITHOUT_RMM.has(item.label) ? item : { ...item, perm: SUMMARY_RMM_PERM }));
}

// Eine freie Kachel, deren Wert zum Teil aus dem RMM kommt (Nachbesserung Welle J: „Geräte … davon n mit Problemen“ zählte offene
// RMM-Alarme mit), trägt zwei Fassungen: `value`/`severity` sind der freie Wert für jeden, der das Modul sehen darf — nur, was die
// Dokumentation selbst weiß —, `withPerm: { perm, value, severity }` die volle Fassung. Der Kundenstamm ersetzt den freien Wert
// beim Ausliefern nur für Aufrufer mit dem Recht durch die volle Fassung (customers/lib/cockpit.js withoutGatedItems); das Feld
// verlässt den Kundenstamm nie. Der sichere Vorgabewert bleibt der freie Wert: ein Kundenstamm, der `withPerm` nicht kennt, zeigt
// nie mehr als die Dokumentation.
function rmmVariant(value, severity) {
  return { withPerm: { perm: SUMMARY_RMM_PERM, value, ...(severity ? { severity } : {}) } };
}

// Fünf Kacheln fürs Cockpit des Kundenstamms (Design 2026-09-21, Abschnitt "Kunden-Cockpit"):
// Geräte, Standorte, offene Alarme, Dokumente, Abläufe in den nächsten 90 Tagen.
// `expiringAssets`/`expiringLicenses` kommen von außen herein (server.js reicht
// assetsRoutes.expiringAssets bzw. expiringLicenseRows durch) statt hier ein drittes Mal
// geschrieben zu werden — dieselbe Begründung wie beim Ablauf-Dashboard selbst
// (assets-routes.js, GET /api/ablauf).
async function buildSummary(pool, centralId, { domain = "localhost", expiringAssets, expiringLicenses, expiringCredentials, completenessScore, rmmCoverage, healthScore, grundschutz } = {}) {
  const customerId = await findLocalId(pool, centralId, { activeOnly: true });
  if (!customerId) return null;
  // Deep-Link-Konvention der Ops-Console (Vertrag Punkt 4, Architektur Z5): jede URL, die diese
  // App nach außen gibt, trägt die ZENTRALE ID im Query, nie die lokale — die lokale Zeile ist
  // ein Cache und kann sich bei einer Neuanlage ändern. Die Hash-Route bleibt der vorhandene
  // Kontextpfad, public/app.js löst `?customer=` beim Laden über central_id auf.
  const deep = (hash) => `https://doku.${domain}/?customer=${encodeURIComponent(centralId)}#${hash}`;
  const [devicesRes, locationsRes, alertsRes, documentsRes, offlineRes, assetItems, licenseRows, credentialRows] = await Promise.all([
    // Geräteakte (Paket T2, 2026-09-24): general_devices UND das unverknüpfte Rack-Inventar
    // zusammen (dieselbe Zählweise wie device-file-routes.js' device-file-list — ein verknüpftes
    // Schrankgerät zählt nur einmal, als seine general_devices-Zeile). "Probleme" ist bewusst ein
    // günstiger Näherungswert ohne den Fan-out zu status/tickets, den die Geräteliste selbst
    // macht (die Kachel wird oft geladen, ein Sammelaufruf zu zwei weiteren Apps je Kundenakte
    // wäre hier unverhältnismäßig): offene Alarme oder abgelaufene Garantie. Bewusst OHNE
    // rmm_agents-Bezug (stiller Agent) — der volle Zustand steht schon in der "Offline"-Kachel
    // unten, eine zweite, gröbere Fassung davon hier wäre nur Verwirrung.
    // Zwei Zahlen (Nachbesserung Welle J): `problems` zählt die offenen RMM-Alarme mit und gehört nur dem, der rmm.view hat;
    // `warranty_problems` ist der Teil, den die Dokumentation selbst kennt (abgelaufene Garantie) und für jeden frei bleibt.
    pool.query(
      `SELECT
         (SELECT count(*)::int FROM general_devices WHERE customer_id = $1) +
         (SELECT count(*)::int FROM devices d JOIN racks r ON r.id = d.rack_id
            WHERE r.customer_id = $1 AND NOT d.planned
              AND NOT EXISTS (SELECT 1 FROM general_devices gd2 WHERE gd2.customer_id = $1 AND gd2.linked_device_id = d.id::text)
         ) AS n,
         (SELECT count(*)::int FROM general_devices gd WHERE gd.customer_id = $1 AND (
            (SELECT count(*) FROM rmm_alerts al WHERE al.general_device_id = gd.id AND al.status IN ('open','acknowledged')) > 0
            OR ${safeDateSql("gd.warranty_until")} < CURRENT_DATE
         )) AS problems,
         (SELECT count(*)::int FROM general_devices gd WHERE gd.customer_id = $1
            AND ${safeDateSql("gd.warranty_until")} < CURRENT_DATE) AS warranty_problems`,
      [customerId]
    ),
    pool.query(`SELECT count(*)::int AS n FROM locations WHERE customer_id = $1`, [customerId]),
    pool.query(`SELECT count(*)::int AS n FROM rmm_alerts WHERE customer_id = $1 AND status IN ('open', 'acknowledged')`, [customerId]),
    pool.query(`SELECT count(*)::int AS n FROM documents WHERE customer_id = $1 AND deleted_at IS NULL`, [customerId]),
    // Einzelne offline-Agenten statt nur einer Zahl (Vertrag 2.2, `kind: "device"`): bis zu fünf,
    // damit das Cockpit sagen kann WELCHER Rechner still ist, ohne zur Liste wechseln zu müssen.
    pool.query(
      `SELECT a.id, a.hostname, ${OFFLINE_CONTACT_SQL("a")} AS last_contact
         FROM rmm_agents a
        WHERE a.customer_id = $1 AND a.status <> 'revoked' AND ${OFFLINE_WHERE_SQL("a", "1 hour")}
        ORDER BY last_contact ASC NULLS FIRST LIMIT 5`,
      [customerId]
    ),
    typeof expiringAssets === "function" ? expiringAssets(pool, { days: 90, customerId }) : Promise.resolve([]),
    typeof expiringLicenses === "function" ? expiringLicenses(90, customerId) : Promise.resolve([]),
    typeof expiringCredentials === "function" ? expiringCredentials(90, customerId) : Promise.resolve([]),
  ]);
  const alerts = alertsRes.rows[0].n;
  const deviceCount = devicesRes.rows[0].n;
  // Alle Geräte mit Problem (offene Alarme oder abgelaufene Garantie) und der Teil davon, den die Dokumentation selbst kennt.
  const deviceProblems = Number(devicesRes.rows[0].problems) || 0;
  const warrantyProblems = Math.min(Number(devicesRes.rows[0].warranty_problems) || 0, deviceProblems);
  const reifegrad = await completenessItem(completenessScore, customerId, deep);
  const coverage = await coverageItem(rmmCoverage, customerId, deep);
  const health = await healthItem(healthScore, customerId, deep);
  const gs = await grundschutzItem(grundschutz, customerId, deep);
  return {
    // Die Zahlen der Kachel „RMM-Abdeckung" auch strukturiert (Inventar-Abgleich, Paket P6); null, wenn
    // nicht berechnet. Der Kundenstamm liest die Kachel aus `items`, dieses Feld ist für Aufrufer, die rechnen.
    rmmCoverage: coverage ? coverage.numbers : null,
    // Gesundheitsscore des Kunden (Paket D1): Wert, Stufe, Trend, kritische Geräte; null ohne Wert.
    health: health ? health.health : null,
    // Grundschutz des Kunden (Paket G2): Prozentwert, Abweichungen (davon hoch), unbekannt; null ohne Vorgabe.
    grundschutz: gs ? gs.grundschutz : null,
    items: markSummaryPerms([
      {
        kind: "count",
        label: "Geräte",
        // Geräteakte (Paket T2): "N, davon M mit Problemen" statt der nackten Zahl — offene
        // Alarme, abgelaufene Garantien (deviceProblems oben). `/geraet` ohne
        // device-Parameter löst über deep-link.js auf die kombinierte Geräteliste auf, nicht mehr
        // auf die alte general_devices-only-Ansicht.
        // Nachbesserung Welle J: die Zahl mit den offenen RMM-Alarmen ist eine RMM-Angabe und steht nur in der Fassung für
        // rmm.view (withPerm); die freie Kachel nennt nur die abgelaufene Garantie, die die Dokumentation selbst kennt.
        value: warrantyProblems > 0 ? `${deviceCount}, davon ${warrantyProblems} mit abgelaufener Garantie` : deviceCount,
        url: deep("/geraet"),
        ...(warrantyProblems > 0 ? { severity: "warning" } : {}),
        ...(deviceProblems > 0 ? rmmVariant(`${deviceCount}, davon ${deviceProblems} mit Problemen`, "warning") : {}),
      },
      { kind: "count", label: "Standorte", value: locationsRes.rows[0].n, url: deep("/kunde") },
      {
        kind: "alarm",
        label: "Offene Alarme",
        value: alerts,
        url: deep("/alarme"),
        ...(alerts > 0 ? { severity: "warning" } : {}),
      },
      { kind: "count", label: "Dokumente", value: documentsRes.rows[0].n, url: deep("/dokumente") },
      {
        kind: "license",
        label: "Abläufe (90 Tage)",
        value: assetItems.length + licenseRows.length + credentialRows.length,
        url: deep("/ablauf"),
      },
      ...(reifegrad ? [reifegrad] : []),
      // Vor den einzelnen offline-Agenten: der Kundenstamm nimmt höchstens neun Kacheln je Modul (customers/lib/cockpit.js).
      ...(coverage ? [coverage.item] : []),
      ...(health ? [health.item] : []),
      ...(gs ? [gs.item] : []),
      ...offlineRes.rows.map((a) => ({
        kind: "device",
        label: a.hostname || `Agent ${a.id}`,
        value: "nicht erreichbar",
        severity: agentSeverity(a.last_contact),
        url: deep("/agenten"),
        meta: { since: a.last_contact ? new Date(a.last_contact).toISOString() : null },
      })),
    ]),
  };
}

// Kachel „Doku-Reifegrad" fürs Cockpit des Kundenstamms (Übersicht-Runde 2026-09-22). Der Wert
// kommt aus lib/completeness.js über tools-routes.js (completenessScore, von server.js
// hereingereicht) — derselbe Prozentwert wie auf der Kundenliste und der Übersicht in doku.
// Scheitert die Berechnung, fehlt nur diese Kachel; die übrigen Kacheln sollen davon nichts merken.
async function completenessItem(completenessScore, customerId, deep) {
  if (typeof completenessScore !== "function") return null;
  let score;
  try {
    score = await completenessScore(customerId);
  } catch {
    return null;
  }
  const n = Math.round(Number(score));
  if (!Number.isFinite(n)) return null;
  return { kind: "count", label: "Doku-Reifegrad", value: `${n} %`, url: deep("/it-doku") };
}

// Kachel „RMM-Abdeckung" (Inventar-Abgleich, Paket P6): „12/15 Geräte · 3 ohne Agent", Klick in
// RMM › Abgleich dieses Kunden. Gezählt werden Arbeitsplätze, Notebooks und Server (lib/rmm-reconcile.js);
// ein Kunde ohne solche Geräte bekommt keine Kachel. Die Zahlen kommen von außen herein (server.js:
// rmmCoverage), wie der Reifegrad — scheitert die Berechnung, fehlt nur diese Kachel.
async function coverageItem(rmmCoverage, customerId, deep) {
  if (typeof rmmCoverage !== "function") return null;
  let c;
  try {
    c = await rmmCoverage(customerId);
  } catch (err) {
    console.error("RMM-Abdeckung:", err.message);
    return null;
  }
  if (!c || !(c.total > 0)) return null;
  const numbers = { withAgent: c.withAgent, total: c.total, exempt: c.exempt, orphaned: c.orphaned };
  return {
    numbers,
    item: {
      kind: "count",
      label: "RMM-Abdeckung",
      value: rmmReconcile.coverageText(numbers),
      url: deep("/rmm/abgleich"),
      // Lücken als Hinweis (Zeichen „•" und die Wörter „ohne Agent" in der Kachel), nie als Störung.
      ...(c.orphaned > 0 ? { severity: "info" } : {}),
      meta: numbers,
    },
  };
}

// Kachel „Gesundheitsscore" (Paket D1): „58 · kritisch", Stufe als Schwere, Trend und kritische Geräte in
// meta; Klick in die Kundenakte (Überblick mit der Karte Gesundheitsscore). Der Wert kommt von außen
// (server.js: healthScore → lib/health-score-store.js summaryTile) — ohne node_modules hier. Ein Kunde
// ohne agentenfähige Geräte bekommt keine Kachel; scheitert die Berechnung, fehlt nur diese Kachel.
async function healthItem(healthScore, customerId, deep) {
  if (typeof healthScore !== "function") return null;
  try {
    const t = await healthScore(customerId, deep("/kunde"));
    return t && t.item && t.health ? t : null;
  } catch (err) {
    console.error("Gesundheitsscore (Kachel):", err.message);
    return null;
  }
}

// Kachel „Grundschutz" (Paket G2): „87 % · 2 Abweichungen hoch", Schwere warning bei hohen Abweichungen;
// Klick in Kunde › RMM-Einstellungen › Grundschutz. Der Wert kommt von außen (server.js: grundschutz →
// lib/compliance-store.js summaryTile). Ohne Soll-Vorgabe für die Geräte des Kunden keine Kachel;
// scheitert die Berechnung, fehlt nur diese Kachel.
async function grundschutzItem(grundschutz, customerId, deep) {
  if (typeof grundschutz !== "function") return null;
  try {
    const t = await grundschutz(customerId, deep("/grundschutz"));
    return t && t.item && t.grundschutz ? t : null;
  } catch (err) {
    console.error("Grundschutz (Kachel):", err.message);
    return null;
  }
}

// Derselbe Ausdruck, den rmm-routes.js für „zuletzt gesehen" benutzt (Dienstmodus meldet sich per
// Heartbeat, sonst zählt der letzte Datenupload). Hier als Funktion, damit die Console-Endpunkte
// unten ihn nicht ein zweites Mal abtippen — rmm-routes.js gehört einem anderen Agenten und bleibt
// unberührt.
function OFFLINE_CONTACT_SQL(alias) {
  return `COALESCE(CASE WHEN ${alias}.service_mode THEN ${alias}.last_heartbeat_at ELSE ${alias}.last_seen_at END, ${alias}.last_seen_at)`;
}
function OFFLINE_WHERE_SQL(alias, interval) {
  return `(${OFFLINE_CONTACT_SQL(alias)} < now() - interval '${interval}' OR ${alias}.last_seen_at IS NULL)`;
}

// Schwellen aus dem Auftrag: „critical > 24 h, warning > 1 h". Ein Agent, der sich noch nie
// gemeldet hat (last_contact NULL), ist der schwerere Fall — er wurde installiert und ist nie
// angekommen.
function agentSeverity(lastContact) {
  if (!lastContact) return "critical";
  const ageMs = Date.now() - new Date(lastContact).getTime();
  return ageMs > 24 * 3600 * 1000 ? "critical" : "warning";
}

// Geräte ohne Zugangsdaten (Auftrag Punkt 1: general_devices UND das feste Rack-Geräteinventar
// (devices), aber keine Passwörter/Benutzernamen — die Kundenfabrik braucht nur den Bestand).
//
// Erweitert für labels' "Aus doku übernehmen" (Paket C, 2026-09-24): IP/Seriennummer, wo
// vorhanden (general_devices; das feste Rack-Inventar kennt beide Felder nicht), und je Gerät ein
// fertiger Deep-Link — derselbe `deep()`-Aufbau wie in buildSummary oben, damit labels dieselbe
// Konvention benutzt (`?customer=<uuid>[&device=<id>]#<route>`) und nicht selbst raten muss, wie
// doku seine Routen baut. Seit der Geräteakte (Paket T, 2026-09-24) bekommt jedes Gerät einen
// `key` (`g<id>` für general_devices, `r<id>` für Schrankgeräte aus `devices`) — die nackte `id`
// ist über beide Tabellen NICHT eindeutig (Schrankgerät 50 und Gerät 50 können beide existieren),
// `key` ist der bevorzugte, eindeutige Bezug. `url` zeigt bei BEIDEN Quellen auf die Geräteakte
// (deep-link.js "/geraet" löst `key` seither auf `#/kunden/<id>/geraet/<key>` auf, nicht mehr auf
// den alten Datensatz-Dialog bzw. die bloße Liste).
//
// Paket P11 (scan-seite): `scanUrl` ist die Kurzadresse für den QR-Code (go: /d/<token>) — nur der
// opake Scan-Token des Geräts (Migration 062), kein Kunden- und kein Gerätename. `url` bleibt für
// ältere labels-Stände; labels druckt `scanUrl`, wo es sie gibt.
async function buildDevices(pool, centralId, { domain = "localhost" } = {}) {
  const customerId = await findLocalId(pool, centralId, { activeOnly: true });
  if (!customerId) return null;
  const deep = (hash) => `https://doku.${domain}/?customer=${encodeURIComponent(centralId)}${hash}`;
  const [rackRes, generalRes] = await Promise.all([
    pool.query(
      `SELECT d.id, d.name, COALESCE(NULLIF(btrim(d.type), ''), 'Rack-Gerät') AS kind, r.name AS location,
              d.scan_token
       FROM devices d JOIN racks r ON r.id = d.rack_id
       WHERE r.customer_id = $1 AND NOT d.planned ORDER BY d.name`,
      [customerId]
    ),
    pool.query(
      `SELECT gd.id, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind,
              COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
              NULLIF(btrim(gd.ip_adresse), '') AS ip, NULLIF(btrim(gd.serial), '') AS serial,
              gd.scan_token
       FROM general_devices gd LEFT JOIN locations l ON l.id = gd.location_id
       WHERE gd.customer_id = $1 ORDER BY gd.name`,
      [customerId]
    ),
  ]);
  const rack = rackRes.rows.map((r) => ({
    id: r.id,
    source: "rack",
    key: `r${r.id}`,
    name: r.name,
    kind: r.kind,
    location: r.location,
    ip: "",
    serial: "",
    url: deep(`&device=${encodeURIComponent(`r${r.id}`)}#/geraet`),
    scanUrl: scanShortUrl(domain, r.scan_token),
  }));
  const general = generalRes.rows.map((r) => ({
    id: r.id,
    source: "general",
    key: `g${r.id}`,
    name: r.name,
    kind: r.kind,
    location: r.location,
    ip: r.ip || "",
    serial: r.serial || "",
    url: deep(`&device=${encodeURIComponent(`g${r.id}`)}#/geraet`),
    scanUrl: scanShortUrl(domain, r.scan_token),
  }));
  return { devices: [...rack, ...general] };
}

// --- Zählbasis für Pauschalen je Gerät/Benutzer (Welle 3, tickets lib/unit-pricing.js) -----------
//
// tickets rechnet Monatspauschalen je Geräteklasse und je Benutzer. Geliefert wird nur, was zum
// Zählen nötig ist — Namen, Rolle/Typ, Betriebssystem; keine IPs, Seriennummern, Hardware-IDs,
// Zugangsdaten und keine Benutzernamen (Benutzer nur als Zahl):
//   agents   aktive UND freigegebene RMM-Agenten (status 'active' — Quarantäne/Warten auf Freigabe
//            ist 'quarantined' —, ohne approval_pending_at, nicht ausgemustert)
//   devices  dokumentierte Geräte OHNE aktiven Agenten (general_devices ohne gezählten Agenten und
//            das Rack-Inventar), damit ein Gerät nie doppelt zählt
//   users    documented = it_users; m365Licensed = aktive Mitglieder mit mindestens einer
//            kostenpflichtigen Lizenz in einem verbundenen Tenant, null ohne verbundenen Tenant
//   demo     Demo-Kunde (lib/demo-customers.js) — tickets schreibt dessen Zählung nie fest.
async function buildBillingCounts(pool, centralId, { isDemo } = {}) {
  const customerId = await findLocalId(pool, centralId, { activeOnly: true });
  if (!customerId) return null;
  const [agentRes, generalRes, rackRes, usersRes, tenantRes, licensedRes] = await Promise.all([
    pool.query(
      `SELECT a.id, COALESCE(NULLIF(btrim(gd.name), ''), NULLIF(btrim(a.hostname), ''), 'Agent ' || a.id) AS name,
              COALESCE(NULLIF(btrim(a.role), ''), a.detected_role, '') AS role, a.device_type, a.os, a.general_device_id
         FROM rmm_agents a LEFT JOIN general_devices gd ON gd.id = a.general_device_id
        WHERE a.customer_id = $1 AND a.status = 'active' AND a.approval_pending_at IS NULL AND a.retired_at IS NULL
        ORDER BY name`,
      [customerId]
    ),
    pool.query(
      `SELECT gd.id, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind FROM general_devices gd
        WHERE gd.customer_id = $1 ORDER BY gd.name`,
      [customerId]
    ),
    pool.query(
      `SELECT d.id, d.name, COALESCE(NULLIF(btrim(d.type), ''), 'Rack-Gerät') AS kind
         FROM devices d JOIN racks r ON r.id = d.rack_id WHERE r.customer_id = $1 AND NOT d.planned ORDER BY d.name`,
      [customerId]
    ),
    pool.query(`SELECT COUNT(*)::int AS n FROM it_users WHERE customer_id = $1`, [customerId]),
    pool.query(`SELECT COUNT(*)::int AS n FROM m365_tenants WHERE customer_id = $1 AND connected`, [customerId]),
    pool.query(
      `SELECT COUNT(DISTINCT u.id)::int AS n
         FROM m365_users u
         JOIN m365_tenants t ON t.id = u.tenant_row_id AND t.connected
         JOIN m365_user_licenses ul ON ul.user_row_id = u.id
         JOIN m365_subscriptions s ON s.id = ul.subscription_row_id AND NOT s.free AND s.removed_in_tenant_at IS NULL
        WHERE u.customer_id = $1 AND u.account_enabled AND u.user_type = 'Member' AND u.removed_in_tenant_at IS NULL`,
      [customerId]
    ),
  ]);
  const withAgent = new Set(agentRes.rows.map((a) => a.general_device_id).filter((id) => id != null));
  const agents = agentRes.rows.map((a) => ({ name: a.name, role: a.role || "", deviceType: a.device_type || "", os: a.os || "" }));
  const devices = [
    ...generalRes.rows.filter((d) => !withAgent.has(d.id)).map((d) => ({ name: d.name || `Gerät ${d.id}`, kind: d.kind || "" })),
    ...rackRes.rows.map((d) => ({ name: d.name || `Rack-Gerät ${d.id}`, kind: d.kind || "" })),
  ];
  const n = (res) => (res.rows[0] && Number.isInteger(res.rows[0].n) ? res.rows[0].n : 0);
  let demo = false;
  if (typeof isDemo === "function") {
    try {
      demo = !!(await isDemo(customerId));
    } catch {
      // Unklar ist wie Demo: tickets schreibt dann nicht fest (fail-closed).
      demo = true;
    }
  }
  return {
    demo,
    agents,
    devices,
    users: { documented: n(usersRes), m365Licensed: n(tenantRes) > 0 ? n(licensedRes) : null },
  };
}

// --- Notfallplan-Übernahme (Paket K, 2026-09-24, emergency „Aus doku übernehmen") --------------
//
// Reine Lesefakten für emergency.emha.app — NIE Passwörter oder ein verschlüsseltes Feld (die
// Auswahl der Spalten unten ist deshalb bewusst eng, nicht `SELECT *`): domaenen_admin_passwort,
// wlan_passwort, access_credentials.passwort/benutzer fehlen hier komplett. emergency zeigt diese
// Fakten nur als Vorschlag mit Vorschau — übernommen wird dort erst nach Bestätigung, hier wird
// nichts geschrieben.
//
// Gruppiert nach dem, was doku tatsächlich strukturiert hat (kein Erfinden von Kontaktfeldern, die
// es nicht gibt): `devices` fasst Rack- und General-Geräte zusammen (Kritische Systeme/Server,
// darunter auch Firewalls — am Gerätetyp erkennbar, kein eigener Datensatztyp in doku). `network`,
// `backup`, `m365` kommen je Standort aus network_overview. `providers` ist die Zugänge-Kategorie
// "provider" (Anbieter/Kundennummer/Portal, nie Benutzer/Passwort).
//
// `contacts` (Live-Test-Befund K2, 2026-09-24): NICHT mehr `domaenen_admin` je Standort — das ist
// ein Login (z. B. "MUSTERBAU\admin.it"), keine Person für den Notfall. Stattdessen die
// Ansprechpartner aus dem zentralen Kundenstamm (customers, GET /api/internal/customers/:id/
// contacts), die bereits Name/Rolle/Telefon/Mobil/E-Mail/Hauptkontakt kennen. `fetchCentralContacts`
// kommt als optionale Abhängigkeit herein (server.js reicht die echte HTTP-Anbindung durch,
// central-customers.test.js einen Mock) — fehlt sie oder schlägt der Aufruf fehl, bleibt `contacts`
// leer; der Rest der Fakten (Geräte/Netz/Backup/M365/Dienstleister) wird davon nie abgebrochen.
async function fetchCentralContactsSafe(fetchCentralContacts, centralId) {
  if (typeof fetchCentralContacts !== "function") return [];
  try {
    const rows = await fetchCentralContacts(centralId);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

// Kundenstamm-Kontakt (contactOut aus customers/server.js: id, name, role, email, phone, mobile,
// isPrimary, deletedAt, …) -> emergency-Fakt. Gelöschte Kontakte fehlen bereits in der Antwort des
// Kundenstamms (contactsOf dort filtert deleted_at IS NULL) — der Filter hier ist die zweite
// Bremse, falls sich das je ändert. Hauptansprechpartner zuerst: die Kundenstamm-Antwort ist zwar
// bereits so sortiert, hier zusätzlich, damit sich niemand auf die Aufrufreihenfolge verlassen muss.
function mapCentralContacts(rows, centralId, domain) {
  return rows
    .filter((c) => c && !c.deletedAt)
    .map((c) => ({
      key: `kst:${c.id}`,
      name: c.name || "",
      role: c.role || "Ansprechpartner",
      phone: c.phone || c.mobile || "",
      phoneAlt: c.phone ? c.mobile || "" : "",
      email: c.email || "",
      primary: !!c.isPrimary,
      url: `https://customers.${domain}/#/kunden/${encodeURIComponent(centralId)}`,
    }))
    .sort((a, b) => Number(b.primary) - Number(a.primary));
}

async function buildEmergencyFacts(pool, centralId, { domain = "localhost", fetchCentralContacts } = {}) {
  const customerId = await findLocalId(pool, centralId, { activeOnly: true });
  if (!customerId) return null;
  const deep = (hash) => `https://doku.${domain}/?customer=${encodeURIComponent(centralId)}${hash}`;

  const [locRes, rackRes, generalRes, providerRes, contactRows] = await Promise.all([
    pool.query(
      `SELECT l.id, l.name,
              coalesce(n.oeffentliche_ip, '')  AS oeffentliche_ip,
              coalesce(n.ip_adressbereich, '') AS ip_adressbereich,
              coalesce(n.dhcp_bereich, '')     AS dhcp_bereich,
              coalesce(n.gateway, '')          AS gateway,
              coalesce(n.dns, '')              AS dns,
              coalesce(n.domaene, '')          AS domaene,
              coalesce(n.backup, '')           AS backup,
              coalesce(n.mailsystem, '')       AS mailsystem,
              coalesce(n.azure_connect, '')    AS azure_connect,
              coalesce(n.cloud_bundle, '')     AS cloud_bundle,
              coalesce(n.managed_service, '')  AS managed_service
         FROM locations l LEFT JOIN network_overview n ON n.location_id = l.id
        WHERE l.customer_id = $1 ORDER BY l.name, l.id`,
      [customerId]
    ),
    pool.query(
      `SELECT d.id, d.name, d.type, coalesce(loc.name, r.name) AS location
         FROM devices d JOIN racks r ON r.id = d.rack_id LEFT JOIN locations loc ON loc.id = r.location_id
        WHERE r.customer_id = $1 AND NOT d.planned ORDER BY d.name`,
      [customerId]
    ),
    pool.query(
      `SELECT gd.id, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind,
              COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location,
              NULLIF(btrim(gd.ip_adresse), '') AS ip
         FROM general_devices gd LEFT JOIN locations l ON l.id = gd.location_id
        WHERE gd.customer_id = $1 ORDER BY gd.name`,
      [customerId]
    ),
    pool.query(
      `SELECT id, NULLIF(btrim(anwendung), '') AS anwendung, NULLIF(btrim(kundennummer), '') AS kundennummer, NULLIF(btrim(portal), '') AS portal
         FROM access_credentials WHERE customer_id = $1 AND kategorie = 'provider'
        ORDER BY anwendung, id`,
      [customerId]
    ),
    fetchCentralContactsSafe(fetchCentralContacts, centralId),
  ]);

  const contacts = mapCentralContacts(contactRows, centralId, domain);
  const network = [];
  const backup = [];
  const m365 = [];
  for (const l of locRes.rows) {
    const hasNetwork = l.oeffentliche_ip || l.ip_adressbereich || l.dhcp_bereich || l.gateway || l.dns || l.domaene;
    if (hasNetwork) {
      network.push({
        key: `loc:${l.id}:internet`,
        location: l.name,
        oeffentliche_ip: l.oeffentliche_ip,
        ip_adressbereich: l.ip_adressbereich,
        dhcp_bereich: l.dhcp_bereich,
        gateway: l.gateway,
        dns: l.dns,
        domaene: l.domaene,
        url: deep("#/kunde"),
      });
    }
    if (l.backup) backup.push({ key: `loc:${l.id}:backup`, location: l.name, note: l.backup, url: deep("#/kunde") });
    if (l.azure_connect || l.cloud_bundle || l.mailsystem || l.managed_service) {
      m365.push({
        key: `loc:${l.id}:m365`,
        location: l.name,
        azure_connect: l.azure_connect,
        cloud_bundle: l.cloud_bundle,
        mailsystem: l.mailsystem,
        managed_service: l.managed_service,
        url: deep("#/kunde"),
      });
    }
  }

  const devices = [
    ...rackRes.rows.map((d) => ({ key: `rack:${d.id}`, name: d.name, kind: d.type || "", location: d.location || "", ip: "", url: deep(`&device=r${encodeURIComponent(d.id)}#/geraet`) })),
    ...generalRes.rows.map((d) => ({
      key: `gd:${d.id}`,
      name: d.name,
      kind: d.kind || "",
      location: d.location || "",
      ip: d.ip || "",
      url: deep(`&device=g${encodeURIComponent(d.id)}#/geraet`),
    })),
  ];

  const providers = providerRes.rows
    .filter((p) => p.anwendung)
    .map((p) => ({ key: `prov:${p.id}`, name: p.anwendung, customerNumber: p.kundennummer || "", portal: p.portal || "", url: deep("#/zugangsdaten") }));

  return { contacts, devices, network, backup, m365, providers };
}

// Benutzer eines Kunden für das „Betrifft"-Feld einer Tätigkeit in tickets (Übersicht-Runde
// 2026-09-22, Vertrag 2.6). Geliefert werden AUSSCHLIESSLICH die fünf Felder aus USER_FIELDS —
// kein Passwort, keine Notiz („sonstiges" steht in der Praxis voller Zugangshinweise), kein
// verknüpftes Gerät. Doppelt abgesichert: die Abfrage liest die Geheimspalten gar nicht erst, und
// toInternalUser baut jede Zeile aus der Positivliste neu auf, statt Spalten wegzulassen — eine
// später in das SELECT gerutschte Spalte käme so trotzdem nicht heraus.
//
// doku hat keine eigenen Spalten für Anmeldenamen und Abteilung: `benutzer` ist ein Freitext,
// der je nach Import „Max Mustermann" oder „mmustermann" enthält. `username` wird deshalb nur
// gesetzt, wenn der Wert wie ein Anmeldename aussieht (keine Leerzeichen), `department` bleibt
// leer — lieber ein leeres Feld als eine geratene Abteilung.
// Gelöschte Benutzer stehen nicht mehr in it_users (sie liegen in record_trash, Migration 021),
// ein eigener deleted_at-Filter ist deshalb nicht nötig.
const USER_FIELDS = ["id", "name", "username", "email", "department"];
const USERS_LIMIT = 500;

function toInternalUser(row) {
  const name = String(row.benutzer || "").trim();
  const email = String(row.email || "").trim();
  return {
    id: row.id,
    name: name || email || `Benutzer ${row.id}`,
    username: name && !/\s/.test(name) ? name : "",
    email,
    department: "",
  };
}

async function buildUsers(pool, centralId) {
  const customerId = await findLocalId(pool, centralId, { activeOnly: true });
  if (!customerId) return null;
  const { rows } = await pool.query(
    `SELECT id, benutzer, email FROM it_users
      WHERE customer_id = $1
      ORDER BY lower(benutzer), id
      LIMIT ${USERS_LIMIT}`,
    [customerId]
  );
  return { users: rows.slice(0, USERS_LIMIT).map(toInternalUser) };
}

// --- Console-Fan-out: /api/internal/attention, /api/internal/search, /api/internal/reconcile -----
//
// Vertrag 2.2 (docs/superpowers/specs/2026-09-22-ops-console-design.md). Alles hier ist LESEND
// und liefert niemals ein Geheimnis: keine Passwörter, keine Chiffrate, keine Hardware-Kennungen
// (machine_guid/smbios_uuid/serial), und bei den Zugangsdaten nicht einmal der Name der Anwendung
// — „welche Systeme betreibt dieser Kunde" ist selbst schon eine Auskunft, die ein Nutzer mit
// `doku-no-secrets` nicht über eine Suchleiste aufzählen können soll (Sicherheitsbericht 3.3).

// Lokale id -> { centralId, name }. Ein einziger Durchlauf für alle Quellen unten, statt je
// Befund eine Kundenzeile nachzuschlagen.
async function customerIndex(pool) {
  const { rows } = await pool.query(`SELECT id, name, central_id FROM customers WHERE deleted_at IS NULL`);
  const byLocal = new Map();
  for (const r of rows) byLocal.set(r.id, { id: r.central_id || null, name: r.name });
  return byLocal;
}

function attentionCustomer(index, localId) {
  const c = index.get(localId);
  return c && c.id ? { id: c.id, name: c.name } : null;
}

// Alle Links nach außen tragen die zentrale ID (Vertrag Punkt 4). Ein Befund ohne central_id
// (Kunde noch nicht übernommen) bekommt den Pfad ohne Kundenkontext — lieber ein Link auf die
// Liste als einer, den die Console nicht auflösen kann.
function deepLink(domain, index, localId, hash) {
  const c = index.get(localId);
  return c && c.id
    ? `https://doku.${domain}/?customer=${encodeURIComponent(c.id)}#${hash}`
    : `https://doku.${domain}/#${hash}`;
}

// Ablauffristen aus dem Auftrag: <= 30 Tage Warnung, <= 7 Tage kritisch.
function expirySeverity(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return "warning";
  return daysLeft <= 7 ? "critical" : "warning";
}

// Resttage nach Berliner Kalendertag — dieselbe Rechnung wie Ablauf-Ansicht und Fristen-Route
// (assets.daysUntil), sonst stünde nachts in der Attention ein Tag mehr als in der Fristen-Zentrale.
function daysUntilIso(iso, now) {
  if (!iso) return null;
  return assets.daysUntil(String(iso).slice(0, 10), now);
}

// Vertrag 2.3 (Heute-Runde 2026-09-26): ein Ablaufdatum (YYYY-MM-DD) als Fälligkeit, dargestellt als
// Beginn des Tages in UTC (nur die Darstellung des Datums; die Resttage zählt daysUntilIso()).
function dueDate(iso) {
  if (!iso) return null;
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Deep-Link auf die Geräteseite eines Geräts (general_devices). Ohne zentrale Kennung nur der Pfad.
function deepLinkDevice(domain, index, localId, deviceId) {
  const c = index.get(localId);
  return c && c.id
    ? `https://doku.${domain}/?customer=${encodeURIComponent(c.id)}&device=g${deviceId}#/geraet`
    : `https://doku.${domain}/#/geraete`;
}

// Datum in Problemtexten als TT.MM.JJJJ (Schlussreview W3: stand als 2026-11-30 in der Problemübersicht des Dashboards).
// Ein Date-Wert zählt als Berliner Kalendertag; was kein ISO-Tag ist, bleibt, wie es ist.
function germanDay(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return v.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" });
  }
  const t = String(v == null ? "" : v).slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : t;
}

// --- Fristen-Route (Paket P17 fristen) -----------------------------------------------------------
//
// GET /api/internal/deadlines?customer=<zentrale Kennung>&days=90 — alle Fristen dieses Kunden in
// der Normalform {kind, title, due, daysLeft, url, severity} für die Fristen-Zentrale der Kundenakte
// (customers) und den Monatsbericht (tickets). Ohne `customer` über alle Kunden (Dashboard-Kachel).
// Keine zweite Abfrage: die Zeilen kommen aus derselben Zusammenstellung wie die Ablauf-Ansicht
// (assets-routes.js collectAblaufItems: Assets mit Ablauffeld, Lizenzen, Zugangsdaten-Erneuerung,
// Microsoft-365-Verlängerungen, Garantie), hier nur auf die Normalform abgebildet.
//
// Zugangsdaten: Titel ist die Anwendung (der Dienst, z. B. „Firewall-Admin“), NIE Benutzername,
// Passwort oder ein anderer Inhalt; wer in `doku-no-secrets` steht, sieht die Zeilen gar nicht.
// Schwere nach Resttagen: <= 7 (und überfällig) kritisch, <= 30 Warnung, sonst Hinweis.
function deadlineSeverity(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return "info";
  if (daysLeft <= 7) return "critical";
  if (daysLeft <= 30) return "warning";
  return "info";
}

function deadlineTitle(item) {
  if (item.kind === "asset") return `${item.title} (${item.field})`;
  if (item.kind === "m365") return `${item.title} (Verlängerung)`;
  return item.title;
}

// `forReport`: für den Monatsbericht an den Kunden (tickets). Unsere eigene Prüfung des Schranks ist keine Frist des Kunden.
async function buildDeadlines(pool, { customerCentralId = null, days = 90, domain = "localhost", collectAblauf, hideCredentials = false, forReport = false, now = Date.now() } = {}) {
  const index = await customerIndex(pool);
  let customerId = null;
  if (customerCentralId) {
    for (const [localId, c] of index) {
      if (c.id === customerCentralId) customerId = localId;
    }
    if (customerId === null) return { items: [], days, customer: customerCentralId };
  }
  const raw = (await collectAblauf({ days, customerId })) || [];
  const items = [];
  for (const item of raw) {
    if (hideCredentials && item.kind === "credential") continue;
    if (forReport && item.kind === "rackcheck") continue;
    const date = String(item.date || "").slice(0, 10);
    const daysLeft = daysUntilIso(date, now);
    if (daysLeft === null || daysLeft > days) continue;
    const customer = attentionCustomer(index, item.customerId);
    const url = item.kind === "warranty"
      ? deepLinkDevice(domain, index, item.customerId, item.id)
      : item.kind === "rackcheck"
      ? deepLink(domain, index, item.customerId, `/schrank/${item.id}`)
      : deepLink(domain, index, item.customerId, item.kind === "credential" ? "/zugangsdaten" : "/ablauf");
    items.push({ kind: item.kind, title: deadlineTitle(item), due: date, daysLeft, url, severity: deadlineSeverity(daysLeft), customer });
  }
  items.sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title, "de"));
  return { items, days, customer: customerCentralId };
}

const ALERT_SEVERITY_MAP = { critical: "critical", error: "critical", warning: "warning", info: "info" };

// `mine=1` in der Console vergleicht `owner` mit dem **Anmeldenamen** (`X-Authentik-Username`),
// angezeigt wird dagegen etwas Lesbares (Review 1, Befund 2: in tickets/status war beides
// dasselbe Feld, weshalb „Nur meine" im Betrieb immer leer blieb). doku trennt das ab jetzt:
// `owner` ist der Vergleichswert, `ownerName` der Anzeigewert.
//
// EINSCHRÄNKUNG, bewusst nicht geraten: doku speichert als Handelnden `currentUser(req)`, und das
// ist die **E-Mail-Adresse**, solange Authentik eine liefert (`server.js`, `currentUser`). Den
// Anmeldenamen kennt die Zeile nicht. Als Vergleichswert wird deshalb der lokale Teil vor dem @
// benutzt — in dieser Installation ist er gleich dem Anmeldenamen, garantiert ist es nicht.
// Der Anzeigewert bleibt unverändert die gespeicherte Angabe, es wird nichts erfunden. Sauber
// wird das erst, wenn die Quittierungsroute den Anmeldenamen mitschreibt (`rmm-routes.js` +
// Migration — Dateihoheit RMM-Agent, im Bericht vermerkt).
function ownerFields(actor) {
  const value = String(actor || "").trim();
  if (!value) return { owner: null, ownerName: null };
  const at = value.indexOf("@");
  return { owner: at > 0 ? value.slice(0, at) : value, ownerName: value };
}

// Welche Befunde der Queue ein Nutzer ohne das Recht „RMM ansehen“ (rmm.view) NICHT sehen darf
// (Nachbesserung Welle G: Offline-Agenten, RMM-Alarme, Virenschutz/Backup, verbotene Software, Fernsteuerung,
// Dauerwartung … standen vorher auch für Nutzer ohne das Recht im Dashboard). doku nennt das Recht am Eintrag
// (`perm`), der Kundenstamm erzwingt es beim Ausliefern je Nutzer (customers/lib/console/attention.js).
//
// SICHERER VORGABEWERT: jeder Befund ist gesperrt, außer er steht ausdrücklich in dieser Liste der Befunde ohne
// RMM-Bezug (Ablaufbefunde aus Lizenzen, Garantie, Assets, Zugangsdaten-Erneuerung). Ein neuer Befund, den
// jemand später ergänzt — auch aus einem der von außen hereingereichten Pakete —, bleibt damit zu, bis
// bewusst entschieden ist, dass ihn jeder sehen darf (Test in console-api.test.js zählt beide Seiten).
const ATTENTION_PERM = "rmm.view";
const ATTENTION_WITHOUT_RMM = /^doku:(license|warranty|rackcheck|asset|credentials-rotation):/;
function markAttentionPerms(items) {
  return items.map((item) => (ATTENTION_WITHOUT_RMM.test(String(item.id)) ? item : { ...item, perm: ATTENTION_PERM }));
}

// Gerätename im Befund „Fernsteuerung nicht abgleichbar“: das dokumentierte Gerät, sonst der Rechnername des Agenten
// (nur Name, nie IP oder Kennung). Dieselbe Formel in der Abfrage der Queue und der Geräteliste (lib/device-search-queries.js).
const MESH_DEVICE_NAME_SQL = "COALESCE(NULLIF(btrim(gd.name), ''), NULLIF(btrim(a.hostname), ''), 'Agent ' || a.id::text)";
// „PC-A, PC-B“ oder „PC-A, PC-B, PC-C und 4 weitere“; null ohne Namen. `entries`: je betroffenem Gerät { name, unlinked } (die Abfrage
// unten, eine Zeile je Gerät mit Eintrag bzw. je Agent ohne Eintrag).
// Ein Agent ohne Eintrag unter den dokumentierten Geräten (`unlinked`: noch nicht zugeordnet) steht nicht in der Geräteliste, auf
// die der Link führt – sein Name trägt den Zusatz „(Agent ohne Geräteeintrag)“ (Nachbesserung Welle J, Befund 4). Der Zusatz hängt
// am Eintrag selbst, nicht am Namen (Review Welle J: heißen ein Gerät und ein Agent ohne Eintrag gleich, traf er sonst beide), und
// hinter dem gekürzten Namen, damit ein langer Rechnername ihn nicht verschluckt.
const MESH_UNLINKED_NOTE = "Agent ohne Geräteeintrag";
function meshDeviceNames(entries, total) {
  const clean = (x) => String(x == null ? "" : x).replace(/\s+/g, " ").trim();
  const list = (Array.isArray(entries) ? entries : [])
    .map((e) => ({ name: clean(e && e.name), unlinked: Boolean(e && e.unlinked) }))
    .filter((e) => e.name);
  if (!list.length) return null;
  const shown = list.slice(0, 3);
  const rest = Math.max(0, Number(total || list.length) - shown.length);
  const label = (e) => `${e.name.slice(0, 40)}${e.unlinked ? ` (${MESH_UNLINKED_NOTE})` : ""}`;
  return `${shown.map(label).join(", ")}${rest > 0 ? ` und ${rest} weitere` : ""}`;
}

// Reihenfolge der Befunde (Review 1, Befund 3 — P1): die Console kappt die Liste, bevor sie
// sortiert. Lieferte doku sie in Abfragereihenfolge, verschwänden ab 25 offline gemeldeten
// Agenten sämtliche kritischen Alarme aus der Queue, ohne dass es jemandem auffiele. Also wird
// hier sortiert, bevor irgendetwas gekappt werden kann: erst nach Schwere, dann das Ältere zuerst
// (ein Befund, der seit drei Tagen liegt, ist dringender als der von vorhin), zuletzt nach `id`,
// damit die Reihenfolge zwischen zwei Abrufen stabil bleibt.
const ATTENTION_SEVERITY_RANK = { critical: 0, warning: 1, info: 2 };
function sortAttentionItems(items) {
  return items.sort((a, b) => {
    const rank = (ATTENTION_SEVERITY_RANK[a.severity] ?? 3) - (ATTENTION_SEVERITY_RANK[b.severity] ?? 3);
    if (rank !== 0) return rank;
    // `since: null` (Ablaufbefunde) hat keinen Zeitbezug und sortiert hinter die datierten.
    const at = a.since ? Date.parse(a.since) : Number.POSITIVE_INFINITY;
    const bt = b.since ? Date.parse(b.since) : Number.POSITIVE_INFINITY;
    if (at !== bt) return at - bt;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

async function buildAttention(pool, { domain = "localhost", expiringAssets, expiringLicenses, expiringCredentials, expiringWarranties, expiringRackChecks, rmmOrphanCounts, healthAttention, grundschutzAttention, maintenanceAttention, signatureAttention } = {}) {
  const index = await customerIndex(pool);
  const items = [];

  const [offline, alerts, suggestions, profiles, credentials, assetItems, licenseRows, warrantyRows, rackCheckRows, meshUnsynced] = await Promise.all([
    pool.query(
      `SELECT a.id, a.hostname, a.customer_id, ${OFFLINE_CONTACT_SQL("a")} AS last_contact
         FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
        WHERE a.status <> 'revoked' AND ${OFFLINE_WHERE_SQL("a", "1 hour")}
        ORDER BY last_contact ASC NULLS FIRST LIMIT 200`
    ),
    pool.query(
      `SELECT al.id, al.customer_id, al.device_name, al.title, al.severity, al.opened_at, al.acknowledged_by,
              al.general_device_id, al.ticket_external_id
         FROM rmm_alerts al JOIN customers c ON c.id = al.customer_id AND c.deleted_at IS NULL
        WHERE al.status IN ('open', 'acknowledged')
          AND (al.suppressed_until IS NULL OR al.suppressed_until < now())
        ORDER BY CASE al.severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
                 al.opened_at ASC LIMIT 200`
    ),
    // `detected_at`, nicht `created_at`: die Tabelle heißt ihre Zeitspalte seit Migration 007 so
    // (Staging-Befund Review 1 — die Abfrage endete mit „column s.created_at does not exist" und
    // riss den ganzen Endpunkt in einen 500).
    pool.query(
      `SELECT s.customer_id, count(*)::int AS n, min(s.detected_at) AS oldest
         FROM rmm_sync_suggestions s JOIN customers c ON c.id = s.customer_id AND c.deleted_at IS NULL
        WHERE s.status = 'pending' GROUP BY s.customer_id`
    ),
    // Enrollment-Profile, die eine Handlung verlangen (Wunsch 7 des RMM-Agenten, AP-8; Paket H1):
    //  - läuft in den nächsten 7 Tagen ab: das Rollout-Paket auf der Freigabe wird danach
    //    unbrauchbar — warning, wenn noch Agenten daran hängen, sonst info,
    //  - älter als 30 Tage: das Paket auf der Freigabe trägt einen alten Token im Klartext,
    //    Betriebsregel „Installationspakete nach spätestens 30 Tagen ersetzen" (info),
    //  - ohne Ablaufdatum (info): seit Migration 068 ausgeschlossen, bleibt als Rückfall.
    // Schon abgelaufene Zugänge sind keine Aufgabe mehr (der Server lehnt sie ohnehin ab).
    pool.query(
      `SELECT p.id, p.name, p.customer_id, p.created_at, p.expires_at,
              (SELECT count(*)::int FROM rmm_agents a WHERE a.profile_id = p.id AND a.status <> 'revoked') AS agent_count,
              (p.expires_at IS NOT NULL AND p.expires_at < now() + interval '7 days')                       AS expires_soon,
              (p.created_at < now() - interval '30 days')                                                   AS stale_package
         FROM rmm_enrollment_profiles p JOIN customers c ON c.id = p.customer_id AND c.deleted_at IS NULL
        WHERE p.enabled AND p.revoked_at IS NULL
          AND (p.expires_at IS NULL OR p.expires_at > now())
          AND (p.expires_at IS NULL
               OR p.expires_at < now() + interval '7 days'
               OR p.created_at < now() - interval '30 days')
        ORDER BY p.created_at ASC LIMIT 50`
    ),
    typeof expiringCredentials === "function" ? expiringCredentials(30, null) : Promise.resolve([]),
    typeof expiringAssets === "function" ? expiringAssets(pool, { days: 30 }) : Promise.resolve([]),
    typeof expiringLicenses === "function" ? expiringLicenses(30, null) : Promise.resolve([]),
    // Garantieende der Geräte (Paket P17 fristen): optional, ein Ausfall der Quelle kippt die Queue nicht.
    typeof expiringWarranties === "function" ? Promise.resolve(expiringWarranties(30, null)).catch(() => []) : Promise.resolve([]),
    // Prüfung der Schränke vor Ort (Migration 202612251800): ebenfalls optional.
    typeof expiringRackChecks === "function" ? Promise.resolve(expiringRackChecks(30, null)).catch(() => []) : Promise.resolve([]),
    // Fernsteuerungs-Rechte, die MeshCentral nicht abgleichen kann, weil es den Knoten nicht kennt
    // (Paket H1, lib/mesh-users.js): je Kunde die Zahl der Geräte. Ein Ausfall der Abfrage (z. B.
    // Migration 068 noch nicht da) kippt die Queue nicht.
    // Nachbesserung Welle J (Befund 4): die Geräteliste, auf die der Link führt, kennt nur Geräte mit Eintrag. Ein ENTZOGENER oder
    // ABGEMELDETER Agent ohne Geräteeintrag (revoked/disabled/retired – dieselbe Grenze wie die Zeilen „Agent ohne Gerät“ der
    // Geräteliste und customer-tab-counts.js) steht in keiner Liste, an ihm ist nichts zu tun und sein Recht schließt der
    // Aufräumlauf nach sieben Tagen selbst ab – er zählt nicht mit. Ein aktiver Agent ohne Geräteeintrag zählt weiter (sein
    // Fernzugriff geht nicht), wird aber benannt: `n_unlinked` und der Merker `unlinked` je Eintrag tragen ihn in den Text.
    // Gezählt wird je Zeile der Geräteliste (Review Welle J): ein Gerät mit Eintrag einmal, auch wenn zwei Agenten daran hängen
    // (vorher „2 Geräte“ bei einer Listenzeile), ein Agent ohne Eintrag je Agent (je eine Zeile „Agent ohne Gerät“). `entries`:
    // je Zeile Name und Merker, alphabetisch.
    Promise.resolve().then(() => pool.query(
      `SELECT x.customer_id, count(*)::int AS n, min(x.since) AS since,
              (count(*) FILTER (WHERE x.unlinked))::int AS n_unlinked,
              jsonb_agg(jsonb_build_object('name', x.name, 'unlinked', x.unlinked) ORDER BY x.name, x.unlinked, x.ref) AS entries
         FROM (SELECT a.customer_id, COALESCE('g' || gd.id::text, 'a' || a.id::text) AS ref, bool_and(gd.id IS NULL) AS unlinked,
                      min(${MESH_DEVICE_NAME_SQL}) AS name, min(g.mesh_missing_since) AS since
                 FROM rmm_remote_grants g JOIN rmm_agents a ON a.id = g.agent_id
                 LEFT JOIN general_devices gd ON gd.id = a.general_device_id
                 JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
                WHERE (NOT g.mesh_synced AND g.mesh_missing_since IS NOT NULL
                       -- Gerätefreigabe, die sich 5-mal nicht löschen ließ (lib/mesh-users.js retryShareRemovals)
                       OR (g.share_public_id IS NOT NULL AND g.share_removed_at IS NULL AND g.share_remove_failures >= 5 AND g.expires_at > now()))
                  AND NOT (gd.id IS NULL AND (a.status IN ('revoked', 'disabled') OR a.retired_at IS NOT NULL))
                GROUP BY a.customer_id, COALESCE('g' || gd.id::text, 'a' || a.id::text)) x
        GROUP BY x.customer_id`
    )).catch(() => ({ rows: [] })),
  ]);

  for (const a of offline.rows) {
    const since = a.last_contact ? new Date(a.last_contact).toISOString() : null;
    items.push({
      id: `doku:agent-offline:${a.id}`,
      severity: agentSeverity(a.last_contact),
      module: "doku",
      customer: attentionCustomer(index, a.customer_id),
      object: { type: "Agent", label: a.hostname || `Agent ${a.id}`, url: deepLink(domain, index, a.customer_id, "/agenten") },
      problem: a.last_contact ? "Agent meldet sich nicht mehr" : "Agent hat sich nie gemeldet",
      since,
      impact: "Keine aktuellen Messwerte, keine Fernwartung auf diesem Gerät.",
      owner: null,
      ownerName: null,
      action: { label: "Agenten ansehen", url: deepLink(domain, index, a.customer_id, "/agenten") },
      kind: "alarm",
      dueAt: since,
    });
  }

  for (const al of alerts.rows) {
    // Köderdatei (Paket H4, lib/canary-store.js): sagen, was das heißt, und gleich zum Gerät (Vorfall-Banner).
    const canaryAlert = String(al.ticket_external_id || "").startsWith("canary:");
    items.push({
      id: `doku:alert:${al.id}`,
      severity: ALERT_SEVERITY_MAP[al.severity] || "warning",
      module: "doku",
      customer: attentionCustomer(index, al.customer_id),
      object: { type: "Alarm", label: al.title, url: deepLink(domain, index, al.customer_id, "/alarme") },
      problem: al.device_name ? `${al.title} — ${al.device_name}` : al.title,
      since: al.opened_at ? new Date(al.opened_at).toISOString() : null,
      impact: canaryAlert ? "Ransomware-Verdacht: eine Köderdatei wurde angefasst. Vorfall prüfen — isolieren und Beweise sichern oder als Fehlalarm abschließen." : null,
      ...ownerFields(al.acknowledged_by),
      action: canaryAlert && al.general_device_id
        ? { label: "Gerät öffnen", url: deepLinkDevice(domain, index, al.customer_id, al.general_device_id) }
        : { label: "Alarm öffnen", url: deepLink(domain, index, al.customer_id, "/alarme") },
      kind: "alarm",
      dueAt: al.opened_at ? new Date(al.opened_at).toISOString() : null,
    });
  }

  for (const l of licenseRows) {
    const daysLeft = daysUntilIso(l.ablaufdatum);
    items.push({
      id: `doku:license:${l.id}`,
      severity: expirySeverity(daysLeft),
      module: "doku",
      customer: attentionCustomer(index, l.customer_id),
      object: { type: "Lizenz", label: l.produkt || "Lizenz", url: deepLink(domain, index, l.customer_id, "/ablauf") },
      problem: `Lizenz läuft ab am ${germanDay(l.ablaufdatum)}`,
      since: null,
      impact: daysLeft !== null && daysLeft < 0 ? "Bereits abgelaufen." : null,
      owner: null,
      ownerName: null,
      action: { label: "Abläufe ansehen", url: deepLink(domain, index, l.customer_id, "/ablauf") },
      kind: "frist",
      dueAt: dueDate(l.ablaufdatum),
    });
  }

  // Garantie (Paket P17 fristen): ab 30 Tagen vor Ablauf bis zum Ablauftag. Eine seit Tagen abgelaufene
  // Garantie ist kein Termin mehr, den man noch einhalten könnte — sie bleibt in der Ablauf-Ansicht
  // (30 Tage zurück), steht aber nicht in der Queue (sonst ein Dauer-Eintrag je Altgerät).
  // Nur Gerätename und Datum, nie Seriennummer oder IP.
  for (const w of warrantyRows || []) {
    const daysLeft = daysUntilIso(w.warranty_until);
    if (daysLeft === null || daysLeft < 0 || daysLeft > 30) continue;
    items.push({
      id: `doku:warranty:${w.id}`,
      severity: expirySeverity(daysLeft),
      module: "doku",
      customer: attentionCustomer(index, w.customer_id),
      object: { type: "Garantie", label: w.name || "Gerät", url: deepLinkDevice(domain, index, w.customer_id, w.id) },
      problem: `Garantie läuft ab am ${germanDay(w.warranty_until)}`,
      since: null,
      impact: null,
      owner: null,
      ownerName: null,
      action: { label: "Gerät öffnen", url: deepLinkDevice(domain, index, w.customer_id, w.id) },
      kind: "frist",
      dueAt: dueDate(w.warranty_until),
    });
  }

  // Prüfung vor Ort (lib/rack-check-due.js): ab 30 Tagen vor Fälligkeit, und überfällig bleibt sie in der Queue, bis geprüft ist
  // (anders als die Garantie ist sie noch zu erledigen). Nur Schrankname und Datum.
  for (const r of rackCheckRows || []) {
    const daysLeft = daysUntilIso(r.due);
    if (daysLeft === null) continue;
    const url = deepLink(domain, index, r.customer_id, `/schrank/${r.id}`);
    items.push({
      id: `doku:rackcheck:${r.id}`,
      severity: expirySeverity(daysLeft),
      module: "doku",
      customer: attentionCustomer(index, r.customer_id),
      object: { type: "Schrankprüfung", label: r.name || "Schrank", url },
      problem: daysLeft < 0 ? `Prüfung vor Ort überfällig seit ${germanDay(r.due)}` : `Prüfung vor Ort fällig am ${germanDay(r.due)}`,
      since: null,
      impact: null,
      owner: null,
      ownerName: null,
      action: { label: "Schrank öffnen", url },
      kind: "frist",
      dueAt: dueDate(r.due),
    });
  }

  for (const a of assetItems) {
    items.push({
      id: `doku:asset:${a.id}:${a.field}`,
      severity: expirySeverity(a.daysLeft),
      module: "doku",
      customer: attentionCustomer(index, a.customerId),
      object: { type: a.typeName || "Asset", label: a.title, url: deepLink(domain, index, a.customerId, "/ablauf") },
      problem: `${a.field} läuft ab am ${germanDay(a.date)}`,
      since: null,
      impact: null,
      owner: null,
      ownerName: null,
      action: { label: "Abläufe ansehen", url: deepLink(domain, index, a.customerId, "/ablauf") },
      kind: "frist",
      dueAt: dueDate(a.date),
    });
  }

  // Zugangsdaten: NUR Anzahl und Kunde. Kein `anwendung`, kein Benutzername, kein Wert
  // (Sicherheitsbericht 3.3) — der Befund sagt „hier ist etwas überfällig", die Einzelheiten
  // stehen hinter der regulären, rechtegeprüften Ansicht in doku.
  const credentialsByCustomer = new Map();
  for (const c of credentials) {
    const entry = credentialsByCustomer.get(c.customer_id) || { n: 0, worst: null, worstDate: null };
    entry.n += 1;
    const daysLeft = daysUntilIso(c.rotate_date);
    if (entry.worst === null || (daysLeft !== null && daysLeft < entry.worst)) {
      entry.worst = daysLeft;
      entry.worstDate = c.rotate_date;
    }
    credentialsByCustomer.set(c.customer_id, entry);
  }
  for (const [localId, entry] of credentialsByCustomer) {
    items.push({
      id: `doku:credentials-rotation:${localId}`,
      severity: expirySeverity(entry.worst),
      module: "doku",
      customer: attentionCustomer(index, localId),
      object: {
        type: "Zugangsdaten",
        label: `${entry.n} ${entry.n === 1 ? "Eintrag" : "Einträge"}`,
        url: deepLink(domain, index, localId, "/zugangsdaten"),
      },
      problem: `${entry.n} ${entry.n === 1 ? "Zugangsdatensatz" : "Zugangsdatensätze"} zur Erneuerung fällig`,
      since: null,
      impact: null,
      owner: null,
      ownerName: null,
      action: { label: "Zugangsdaten öffnen", url: deepLink(domain, index, localId, "/zugangsdaten") },
      kind: "frist",
      dueAt: dueDate(entry.worstDate),
    });
  }

  for (const s of suggestions.rows) {
    items.push({
      id: `doku:sync-suggestions:${s.customer_id}`,
      severity: "info",
      module: "doku",
      customer: attentionCustomer(index, s.customer_id),
      object: {
        type: "Vorschlag",
        label: `${s.n} ${s.n === 1 ? "Abgleich-Vorschlag" : "Abgleich-Vorschläge"}`,
        url: deepLink(domain, index, s.customer_id, "/geraete"),
      },
      problem: `${s.n} ${s.n === 1 ? "Vorschlag wartet" : "Vorschläge warten"} auf Prüfung`,
      since: s.oldest ? new Date(s.oldest).toISOString() : null,
      impact: null,
      owner: null,
      ownerName: null,
      action: { label: "Geräte ansehen", url: deepLink(domain, index, s.customer_id, "/geraete") },
      kind: "abgleich",
      dueAt: null,
    });
  }

  for (const p of profiles.rows) {
    const url = deepLink(domain, index, p.customer_id, "/agenten");
    if (!p.expires_at) {
      items.push({
        id: `doku:enrollment-no-expiry:${p.id}`,
        severity: "info",
        module: "doku",
        customer: attentionCustomer(index, p.customer_id),
        object: { type: "Enrollment-Profil", label: p.name, url },
        problem: "Enrollment-Token ohne Ablaufdatum",
        since: p.created_at ? new Date(p.created_at).toISOString() : null,
        impact: "Ein unbefristeter Token bleibt gültig, bis ihn jemand widerruft.",
        owner: null,
        ownerName: null,
        action: { label: "Agenten ansehen", url },
      });
      continue;
    }
    // „Rollout-Paket erneuern": entweder der Token läuft in den nächsten 7 Tagen ab (Paket H1: auch
    // ohne angehängte Agenten — ein ausgerolltes Paket wartet vielleicht noch auf Geräte; dann info),
    // oder das Paket auf der Freigabe ist älter als die 30-Tage-Regel. Die Restzeit als Wort nach
    // Berliner Kalendertag (lib/enrollment-expiry.js), wie in der Liste beim Kunden.
    if (!p.expires_soon && !p.stale_package) continue;
    const used = p.agent_count > 0;
    const dringend = p.expires_soon && used;
    const left = p.expires_soon ? enrollmentExpiry.expiryInfo(p.expires_at, Date.now()) : null;
    const until = left ? new Date(p.expires_at).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }) : "";
    items.push({
      id: `doku:enrollment-renew:${p.id}`,
      severity: dringend ? "warning" : "info",
      module: "doku",
      customer: attentionCustomer(index, p.customer_id),
      object: { type: "Enrollment-Profil", label: p.name, url },
      problem: left
        ? `Rollout-Paket erneuern — Enrollment-Token ${left.word} (${until})${used ? `, ${p.agent_count} ${p.agent_count === 1 ? "Agent hängt" : "Agenten hängen"} daran` : ""}`
        : "Rollout-Paket erneuern — älter als 30 Tage",
      since: p.created_at ? new Date(p.created_at).toISOString() : null,
      impact: left
        ? "Nach Ablauf lehnt der Server neue Installationen aus diesem Paket ab."
        : "Das Paket auf der Freigabe trägt einen alten Token im Klartext.",
      owner: null,
      ownerName: null,
      action: { label: "Agenten ansehen", url },
      kind: "frist",
      dueAt: left ? new Date(p.expires_at).toISOString() : null,
    });
  }

  // Fernsteuerungs-Abgleich (Paket H1): Geräte, deren Recht MeshCentral nicht bestätigen kann, weil
  // es den Knoten nicht kennt (Demo-Gerät, Mesh-Agent neu installiert, Knoten gelöscht). Statt einer
  // Logzeile alle fünf Minuten ein Befund je Kunde; nach sieben Tagen schließt der Aufräumlauf ein
  // reines Entziehen selbst ab (lib/mesh-users.js).
  // Mit Namen der Geräte im Titel und einem Link auf die Geräteliste, die NUR die betroffenen zeigt (?filter=fernsteuerung,
  // Nachbesserung Welle G); ohne zentrale Kundenkennung bleibt der Link die ungefilterte Liste.
  // Agenten ohne Geräteeintrag (Welle J): sie stehen nicht in der gefilterten Liste. Sind ALLE Betroffenen so einer, führt der
  // Link auf die Geräteliste mit dem Filter „Agent ohne Gerät“ (?filter=ohne-geraet: genau die Agenten ohne Eintrag, nicht alle
  // Geräte mit Agent) statt auf eine leere gefilterte Geräteliste; sonst bleibt die gefilterte Liste, und der Text nennt, wie
  // viele darin fehlen und wo sie stehen.
  for (const m of meshUnsynced.rows || []) {
    const n = Number(m.n) || 0;
    const unlinked = Math.min(Number(m.n_unlinked) || 0, n);
    const linked = n - unlinked;
    const url = attentionCustomer(index, m.customer_id)
      ? deepLink(domain, index, m.customer_id, linked > 0 ? "/fernsteuerung" : "/ohne-geraet")
      : deepLink(domain, index, m.customer_id, "/geraete");
    const devices = `${n} ${n === 1 ? "Gerät" : "Geräte"}`;
    items.push({
      id: `doku:mesh-unsynced:${m.customer_id}`,
      severity: "warning",
      module: "doku",
      customer: attentionCustomer(index, m.customer_id),
      object: { type: "Fernsteuerung", label: meshDeviceNames(m.entries, n) || devices, url },
      problem: unlinked === 0 ? `${devices} nicht abgleichbar (Fernsteuerung)`
        : linked === 0 ? `${unlinked} ${unlinked === 1 ? "Agent" : "Agenten"} ohne Geräteeintrag nicht abgleichbar (Fernsteuerung)`
        : `${devices} nicht abgleichbar (Fernsteuerung), davon ${unlinked} ${unlinked === 1 ? "Agent" : "Agenten"} ohne Geräteeintrag`,
      since: m.since ? new Date(m.since).toISOString() : null,
      impact: `MeshCentral kennt den Knoten nicht; ein entzogenes Fernsteuerungs-Recht lässt sich dort nicht bestätigen. doku versucht es täglich und schließt es nach 7 Tagen ab.${
        unlinked > 0 ? " Ein Agent ohne Geräteeintrag steht nicht in der gefilterten Geräteliste, sondern in der Geräteliste unter „Agent ohne Gerät“." : ""}`,
      owner: null,
      ownerName: null,
      action: { label: linked > 0 ? "Betroffene Geräte ansehen" : "Agenten ohne Geräteeintrag ansehen", url },
      kind: "abgleich",
      dueAt: null,
    });
  }

  // Inventar-Abgleich (Paket P6): Kunde mit mehr als drei verwaisten Geräten → „n Geräte ohne Agent"
  // (info, Schlüssel mit Kalenderwoche). Die Zählung kommt von außen (server.js: rmmOrphanCounts);
  // scheitert sie, fehlt nur dieser Befund.
  if (typeof rmmOrphanCounts === "function") {
    try {
      items.push(...rmmReconcile.orphanAttention(await rmmOrphanCounts(), {
        link: (localId) => deepLink(domain, index, localId, "/rmm/abgleich"),
        customer: (localId) => attentionCustomer(index, localId),
      }));
    } catch (err) {
      console.error("Attention (Geräte ohne Agent):", err.message);
    }
  }

  // Gesundheitsscore (Paket D1): Kunde unter 60 → „Kunde unter 60: n Geräte kritisch" (warning,
  // Schlüssel mit Tag). Die Zeilen kommen von außen (server.js: healthAttention); scheitert das, fehlt nur
  // dieser Befund.
  if (typeof healthAttention === "function") {
    try {
      items.push(...(await healthAttention({
        link: (localId) => deepLink(domain, index, localId, "/kunde"),
        customer: (localId) => attentionCustomer(index, localId),
      })));
    } catch (err) {
      console.error("Attention (Gesundheitsscore):", err.message);
    }
  }

  // Grundschutz (Paket G2): „n Geräte mit verbotener Software" (warning, Schlüssel mit Tag). Die Zeilen
  // kommen von außen (server.js: grundschutzAttention); scheitert das, fehlt nur dieser Befund.
  if (typeof grundschutzAttention === "function") {
    try {
      items.push(...(await grundschutzAttention({
        link: (localId) => deepLink(domain, index, localId, "/grundschutz"),
        customer: (localId) => attentionCustomer(index, localId),
      })));
    } catch (err) {
      console.error("Attention (Grundschutz):", err.message);
    }
  }

  // Dauerwartung (Paket G1): ein Einzelfenster, das länger als 7 Tage in Wartung hält, wird geprüft — Serien sind
  // gewollt dauerhaft. Die Zeilen kommen von außen (server.js: maintenanceAttention); scheitert das, fehlt nur dieser Befund.
  if (typeof maintenanceAttention === "function") {
    try {
      items.push(...(await maintenanceAttention({
        link: (localId) => deepLink(domain, index, localId, "/rmm/wartung"),
        customer: (localId) => attentionCustomer(index, localId),
      })));
    } catch (err) {
      console.error("Attention (Dauerwartung):", err.message);
    }
  }

  // Signierte Befehle (Paket H2): „n Skripte unsigniert – Automatik ausgesetzt“ (erzwingen) und „n unsignierte
  // Befehle in 24 h“ (warnen). Die Zeilen kommen von außen (server.js: signatureAttention, lib/signing.js);
  // link(localId, hash) zeigt je Befund auf die passende Seite. Scheitert das, fehlt nur dieser Befund.
  if (typeof signatureAttention === "function") {
    try {
      items.push(...(await signatureAttention({
        link: (localId, hash) => deepLink(domain, index, localId, hash),
        customer: (localId) => attentionCustomer(index, localId),
      })));
    } catch (err) {
      console.error("Attention (signierte Befehle):", err.message);
    }
  }

  // Sortiert, bevor die Console kappt (Review 1, Befund 3).
  return { items: sortAttentionItems(markAttentionPerms(items)) };
}

// --- Console-Suche ------------------------------------------------------------------------------
//
// Baut NICHT auf einer zweiten Suchimplementierung auf: server.js reicht seine eigene
// globalSearch()-Funktion herein (dieselbe, die GET /api/search bedient). Hier passiert nur die
// Redaktion, und die antwortet nur aus einer festen Feldliste (consoleSearchResult unten) — was
// ein Treffer sonst noch mitbringt, kommt gar nicht erst in die Antwort.
//
// Gesperrt wird nach dem STABILEN Bezeichner `entityType` (`access_credential`), nicht nach der
// deutschen Beschriftung: die hieß schon „Zugangsdaten" und heißt seit Migration 021 „Zugang",
// und eine weitere Umbenennung des Reiters darf den Riegel aus Sicherheitsbericht 3.3 nicht still
// öffnen. Die Beschriftungen bleiben als Rückfalllinie stehen, weil nicht jeder Treffer einen
// entityType mitbringt: die Volltextsuchen in documents-routes.js und assets-routes.js bauen ihre
// Sätze selbst und kennen die Registry nicht.
const CONSOLE_SEARCH_DENY_ENTITY_TYPES = new Set(["access_credential"]);
const CONSOLE_SEARCH_DENY_TYPES = new Set(["Zugangsdaten", "Zugang", "Zugänge", "Provider"]);
// Felder, die in keiner Antwort auftauchen dürfen (Sicherheitsbericht 3.3). Sie stehen heute gar
// nicht in den Suchergebnissen — der Filter ist der Riegel dagegen, dass sie durch eine spätere
// Erweiterung von globalSearch() unbemerkt hineinrutschen.
const CONSOLE_SEARCH_DENY_FIELDS = ["machine_guid", "smbios_uuid", "serial", "passwort", "password", "token", "secret"];

function consoleSearchResult(domain, r, index) {
  const central = index && index.get(r.customerId);
  const centralId = central && central.id ? central.id : null;
  const url = centralId
    ? `https://doku.${domain}/?customer=${encodeURIComponent(centralId)}#${r.link}`
    : `https://doku.${domain}/#${r.link}`;
  return {
    type: r.type,
    label: r.label,
    // Kunde · Treffergrund (vertiefte Gerätesuche): „Treffer: MAC" nur bei bekannten Gründen.
    sub: [r.customerName, deviceSearch.reasonText(r.matchReason)].filter(Boolean).join(" · ") || null,
    url,
    customer: centralId ? { id: centralId, name: r.customerName } : null,
    score: 1,
  };
}

function redactConsoleSearch(results, domain, limit, index) {
  const out = [];
  for (const r of results || []) {
    if (CONSOLE_SEARCH_DENY_ENTITY_TYPES.has(r.entityType)) continue;
    if (CONSOLE_SEARCH_DENY_TYPES.has(r.type)) continue;
    // Letzte Bremse: ein Ergebnis, das eine verbotene Feldbezeichnung überhaupt mitbringt, fliegt
    // KOMPLETT raus statt „bereinigt" zu werden. Geprüft wird der Rohsatz, nicht das gemappte
    // Ergebnis — das Mapping wirft unbekannte Felder ohnehin weg, und genau deshalb wäre eine
    // Prüfung erst danach wirkungslos: eine spätere Erweiterung von globalSearch(), die
    // `serial` in `label` oder `sub` hineinschreibt, käme hier durch. Der Rohsatz ist die Stelle,
    // an der so etwas auffällt.
    const flat = JSON.stringify(r).toLowerCase();
    if (CONSOLE_SEARCH_DENY_FIELDS.some((f) => flat.includes(`"${f}"`))) continue;
    const mapped = consoleSearchResult(domain, r, index);
    out.push(mapped);
    if (out.length >= limit) break;
  }
  return { results: out };
}

// --- Abgleich für den Kundenstamm ---------------------------------------------------------------
//
// Antwort auf `refs: []` (Architektur Z2/Z4): welche lokalen Kunden hat doku noch nicht übernommen,
// und welche Zeilen sind Quelle eines Merges im Kundenstamm und tragen trotzdem noch Datensätze.
// Reine Auskunft — das Umhängen bleibt eine bewusste Handlung in dokus Oberfläche.
// [Schlüssel, Beschriftung, Tabelle?, Zusatzbedingung?]. Schlüssel und Tabelle sind fast immer
// dasselbe — Ausnahme sind die Zugänge: den eigenen Datensatztyp `providers` gibt es seit
// Migration 021 nicht mehr, der Schlüssel bleibt aber Vertrag mit der Ops-Console (Runde
// 2026-09-22). Er wird deshalb aus `access_credentials` mit kategorie='provider' gefüllt, und die
// Zeile darunter zählt genau den Rest — sonst stünde jeder Provider zweimal in `total`.
const MERGE_COUNT_TABLES = [
  ["general_devices", "Geräte"],
  ["locations", "Standorte"],
  ["racks", "Schränke"],
  ["documents", "Dokumente"],
  ["assets", "Assets"],
  ["access_credentials", "Zugänge", "access_credentials", "kategorie <> 'provider'"],
  ["licenses", "Lizenzen"],
  ["it_users", "Benutzer"],
  ["providers", "Provider", "access_credentials", "kategorie = 'provider'"],
  ["vlans", "VLANs"],
];
// Tabellen mit eigenem Papierkorb — dort zählt nur, was nicht schon gelöscht ist.
const MERGE_SOFT_DELETE_TABLES = new Set(["documents", "assets"]);

// Zählt je Eintrag die Datensätze eines lokalen Kunden. Tabellennamen, Schlüssel und die feste
// Zusatzbedingung kommen ausschließlich aus der Konstante oben (nie aus einer Anfrage) und werden
// deshalb als Text eingesetzt; der Kunde selbst bleibt ein Platzhalter.
async function countRowsFor(pool, localId) {
  const parts = MERGE_COUNT_TABLES.map(([key, , table, extra]) => {
    const from = table || key;
    const filters = [MERGE_SOFT_DELETE_TABLES.has(from) ? "deleted_at IS NULL" : "", extra || ""].filter(Boolean);
    return `(SELECT count(*)::int FROM ${from} WHERE customer_id = $1${
      filters.length > 0 ? ` AND ${filters.join(" AND ")}` : ""
    }) AS ${key}`;
  });
  const { rows } = await pool.query(`SELECT ${parts.join(", ")}`, [localId]);
  const counts = {};
  let total = 0;
  for (const [key, label] of MERGE_COUNT_TABLES) {
    const n = rows[0][key] || 0;
    counts[key] = { label, n };
    total += n;
  }
  return { counts, total };
}

// --- Umschlüsselung bei der Übernahme (Review 1, Befund A1 — P1) --------------------------------
//
// Die AES-GCM-AAD jedes verschlüsselten Feldes ist `table:field:customerId` (crypto-fields.js).
// Ein reines `UPDATE … SET customer_id = <ziel>` ändert damit den Schlüsselkontext, ohne das
// Chiffrat anzufassen: jedes Passwort des Quellkunden wäre danach **dauerhaft** nicht mehr
// entschlüsselbar (der Auth-Tag schlägt fehl). Bei echten Kundendaten ist das unumkehrbarer
// Verlust. Deshalb wird jedes betroffene Chiffrat in derselben Transaktion mit der ALTEN AAD
// entschlüsselt und mit der NEUEN wieder verschlüsselt.
//
// Die Spaltenliste (`specs`) kommt von außen: sie enthält die RECORD_TYPE_REGISTRY aus server.js,
// die es hier nicht gibt. Ein `spec` ist
//   { table, column, key, via: "customer" | "location" }
// `key` ist die Spalte, über die eine Zeile eindeutig adressierbar ist (`network_overview` hat
// kein `id`, sondern `location_id` als Primärschlüssel). `via: "location"` gilt für `wlans`: die
// Tabelle hat kein eigenes `customer_id`, ihre AAD hängt am Kunden des STANDORTS — sie zieht mit
// der Location um und ändert damit ihren Schlüsselkontext, ohne je in einer customer_id-Tabelle
// aufzutauchen. Genau diese Zeile wäre sonst unbemerkt zerstört worden.
//
// Tabellen- und Spaltennamen stammen ausschließlich aus dieser Liste, nie aus einer Anfrage;
// der Kunde bleibt Platzhalter.
// DIE Quelle für „welche Spalten sind AAD-gebunden verschlüsselt" (Review 2, Befund D4). Vorher
// gab es zwei handgepflegte Listen — die Stichprobe des Startselbsttests und die Umschlüsselung
// bei der Kundenübernahme — und sie wichen bereits auseinander (`wlans` fehlte in der
// Stichprobe). Eine neue verschlüsselte Spalte wäre still an der Übernahme vorbeigegangen und
// hätte ihre Werte beim ersten Merge verloren. Ab hier gibt es genau eine Liste, und beide
// Verwender in server.js holen sie hier ab.
//
// Die Registry-Typen kommen als Parameter herein (RECORD_TYPE_REGISTRY gibt es nur in
// server.js); die Sonderfälle stehen hier, weil sie nicht über die Registry laufen:
//  - network_overview: kein `id`, Primärschlüssel ist location_id (Migration 001).
//  - rmm_enrollment_profiles: die verschlüsselte Token-Kopie (Migration 004).
//  - wlans: KEIN eigenes customer_id — die AAD hängt am Kunden des STANDORTS. Genau dieser
//    Eintrag fehlte in der Stichprobe und wäre bei der Übernahme unbemerkt zerstört worden.
const ENCRYPTED_SPECIAL_COLUMNS = [
  { table: "network_overview", column: "domaenen_admin_passwort", key: "location_id", via: "customer" },
  { table: "rmm_enrollment_profiles", column: "token_enc", key: "id", via: "customer" },
  { table: "wlans", column: "passwort", key: "id", via: "location" },
  // Agent-Ausbau (Migration 023): geheime Skriptparameter wartender Befehle und gespeicherter Jobs.
  // Beide an den Kunden gebunden — bei einer Kundenübernahme müssen sie mit umgeschlüsselt werden,
  // sonst scheitert der nächste Lauf an einem nicht mehr entschlüsselbaren Wert.
  { table: "rmm_commands", column: "secret_params", key: "id", via: "customer" },
  { table: "rmm_jobs", column: "secret_args", key: "id", via: "customer" },
  { table: "rmm_job_runs", column: "secret_args", key: "id", via: "customer" },
  // Automatik-Regeln (Migration 075): Webhook-/Kanaladressen und geheime Skriptparameter je Aktion.
  { table: "rmm_automation_rules", column: "secret_args", key: "id", via: "customer" },
  // Alarmregeln (Migration 029): Teams-/ntfy-/Webhook-Adresse einer kundengebundenen Regel.
  { table: "rmm_notification_rules", column: "target_secret", key: "id", via: "customer" },
  // Agent 2.6 (Migration 030): BitLocker/LAPS und SNMP-Communities.
  { table: "rmm_device_secrets", column: "secret_enc", key: "id", via: "customer" },
  { table: "rmm_snmp_targets", column: "community_enc", key: "id", via: "customer" },
];

function encryptedColumnsFor(recordTypes) {
  return [
    ...(recordTypes || [])
      .filter((rt) => rt && rt.table && rt.encryptedField)
      .map((rt) => ({ table: rt.table, column: rt.encryptedField, key: "id", via: "customer" })),
    ...ENCRYPTED_SPECIAL_COLUMNS,
  ];
}

// Stichprobe für den Selbsttest beim Start: bis zu `limit` gefüllte Chiffrate je Spalte, jeweils
// mit dem Kunden, an den die AAD gebunden ist (bei `via: "location"` über den Standort — ohne das
// hätte die Abfrage auf wlans an der fehlenden Spalte `customer_id` scheitern müssen).
async function encryptedSampleRows(db, spec, limit = 3) {
  const n = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 3));
  const sql =
    spec.via === "location"
      ? `SELECT l.customer_id AS customer_id, t.${spec.column} AS v
           FROM ${spec.table} t JOIN locations l ON l.id = t.location_id
          WHERE t.${spec.column} <> '' LIMIT ${n}`
      : `SELECT customer_id, ${spec.column} AS v
           FROM ${spec.table} WHERE ${spec.column} <> '' LIMIT ${n}`;
  const { rows } = await db.query(sql);
  return rows;
}

async function encryptedRowsForCustomer(db, spec, sourceId) {
  const sql =
    spec.via === "location"
      ? `SELECT t.${spec.key} AS k, t.${spec.column} AS v
           FROM ${spec.table} t JOIN locations l ON l.id = t.location_id
          WHERE l.customer_id = $1 AND t.${spec.column} <> ''`
      : `SELECT ${spec.key} AS k, ${spec.column} AS v
           FROM ${spec.table} WHERE customer_id = $1 AND ${spec.column} <> ''`;
  const { rows } = await db.query(sql, [sourceId]);
  return rows;
}

// Für die Vorschau: wie viele Chiffrate werden angefasst. Eine eigene Zahl, weil sie etwas
// anderes bedeutet als „n Datensätze umgehängt" — hier wird der Inhalt neu verschlüsselt.
//
// `trashRows` ist die dritte Zahl und bedeutet das GEGENTEIL: so viele Papierkorb-Einträge des
// Quellkunden ziehen mit um, OHNE umgeschlüsselt zu werden. Ihr Chiffrat steckt in
// `record_trash.payload.row` und ist damit für encryptedColumnsFor() unsichtbar (dort stehen
// Tabelle+Spalte, kein JSON-Pfad). Begründung und Absicht stehen im Kopf von trash.js; hier steht
// die Zahl, damit die Vorschau sie nennen kann statt sie zu verschweigen.
async function countEncryptedForTakeover(db, specs, sourceId) {
  const perColumn = [];
  let total = 0;
  for (const spec of specs) {
    const rows = await encryptedRowsForCustomer(db, spec, sourceId);
    if (rows.length > 0) {
      perColumn.push({ column: `${spec.table}.${spec.column}`, n: rows.length });
      total += rows.length;
    }
  }
  const { rows: trash } = await db.query(`SELECT count(*)::int AS n FROM record_trash WHERE customer_id = $1`, [
    sourceId,
  ]);
  return { total, perColumn, trashRows: trash[0].n };
}

// Die eigentliche Umschlüsselung. Läuft als ERSTER Schritt der Transaktion, solange die Zeilen
// noch über den Quellkunden auffindbar sind. Ein einziges nicht entschlüsselbares Feld bricht
// alles ab (Fehler mit `rekeyFailed = true`) — ein Teilzustand (halb umgeschlüsselt, halb
// umgehängt) wäre schlimmer als gar keine Übernahme, weil danach niemand mehr weiß, welche Zeile
// welchen Schlüsselkontext hat.
async function rekeyEncryptedForTakeover(client, specs, sourceId, targetId) {
  let rekeyed = 0;
  for (const spec of specs) {
    const rows = await encryptedRowsForCustomer(client, spec, sourceId);
    if (rows.length === 0) continue;
    const oldAad = fieldAad(spec.table, spec.column, sourceId);
    const newAad = fieldAad(spec.table, spec.column, targetId);
    for (const row of rows) {
      const plain = decryptField(row.v, oldAad);
      if (isDecryptFailure(plain)) {
        const err = new Error(
          `Ein verschlüsseltes Feld (${columnLabel(spec.table, spec.column)}) ließ sich nicht entschlüsseln. ` +
            `Die Übernahme wurde abgebrochen — es wurde nichts verändert.`
        );
        err.rekeyFailed = true;
        throw err;
      }
      await client.query(`UPDATE ${spec.table} SET ${spec.column} = $1 WHERE ${spec.key} = $2`, [
        encryptField(plain, newAad),
        row.k,
      ]);
      rekeyed += 1;
    }
  }
  return rekeyed;
}

// Papierkorb-Einträge des Quellkunden mitschlüsseln (offener Audit-Punkt, entschieden 2026-09-25:
// ein nach der Übernahme wiederhergestellter Datensatz soll sein Passwort behalten). Das Chiffrat
// steckt in `record_trash.payload.row[spalte]` und — seit Standort und WLAN in den Papierkorb gehen
// (Tiefen-Audit A1) — auch in den Kind-Payloads (Netzwerkübersicht, WLANs eines Standorts). Welche
// Stellen das sind, sagt trash.encryptedSlots(): für die Hauptzeile dieselbe Spaltenliste wie für
// die Fachtabellen (jede `via`, auch wlans), für die Kinder trash.js selbst. Die AAD ist in allen
// Fällen an den Kunden gebunden (fieldAad(tabelle, spalte, kunde)). Anders als bei den
// Fachtabellen bricht ein nicht entschlüsselbares Feld hier NICHT ab: ein Papierkorb-Eintrag, der
// schon vorher unlesbar war (Übernahme vor diesem Stand), darf nicht jede weitere Übernahme
// blockieren. Er bleibt, wie er ist, und wird als `skipped` gezählt.
async function rekeyTrashForTakeover(client, specs, sourceId, targetId) {
  const byTable = new Map();
  for (const spec of specs) {
    if (!byTable.has(spec.table)) byTable.set(spec.table, []);
    byTable.get(spec.table).push(spec.column);
  }
  const { rows } = await client.query(`SELECT id, table_name, payload FROM record_trash WHERE customer_id = $1`, [sourceId]);
  let rekeyed = 0;
  let skipped = 0;
  for (const tr of rows) {
    const payload = typeof tr.payload === "string" ? JSON.parse(tr.payload) : tr.payload;
    if (!payload || !payload.row) continue;
    // Die Zeile selbst zieht mit um: beim Wiederherstellen wird payload.row 1:1 eingefügt — mit
    // der alten customer_id käme der Datensatz beim (inaktiven) Quellkunden heraus (Review 2026-09-25).
    // Dasselbe für Kind-Zeilen mit eigener customer_id (Netzwerkübersicht eines Standorts).
    let changed = false;
    for (const holder of trash.customerIdHolders(payload)) {
      if (Object.prototype.hasOwnProperty.call(holder, "customer_id") && holder.customer_id !== targetId) {
        holder.customer_id = targetId;
        changed = true;
      }
    }
    for (const { table, obj, column } of trash.encryptedSlots(tr.table_name, payload, byTable)) {
      const v = obj[column];
      if (typeof v !== "string" || v === "") continue;
      const plain = decryptField(v, fieldAad(table, column, sourceId));
      if (isDecryptFailure(plain)) {
        skipped += 1;
        continue;
      }
      obj[column] = encryptField(plain, fieldAad(table, column, targetId));
      changed = true;
      rekeyed += 1;
    }
    if (changed) await client.query(`UPDATE record_trash SET payload = $1 WHERE id = $2`, [JSON.stringify(payload), tr.id]);
  }
  return { rekeyed, skipped };
}

async function buildReconcile(pool) {
  const [unadoptedRes, mergedRes] = await Promise.all([
    pool.query(
      `SELECT id, name FROM customers WHERE central_id IS NULL AND deleted_at IS NULL ORDER BY name`
    ),
    pool.query(
      `SELECT src.id, src.name, src.central_id, src.merged_into_central_id, src.merge_seen_at,
              tgt.id AS target_local_id, tgt.name AS target_name
         FROM customers src
         LEFT JOIN customers tgt ON tgt.central_id = src.merged_into_central_id AND tgt.deleted_at IS NULL
        WHERE src.merged_into_central_id IS NOT NULL AND src.deleted_at IS NULL
        ORDER BY src.merge_seen_at DESC NULLS LAST`
    ),
  ]);
  const mergedSourcesWithData = [];
  for (const row of mergedRes.rows) {
    const { counts, total } = await countRowsFor(pool, row.id);
    if (total === 0) continue;
    mergedSourcesWithData.push({
      localId: row.id,
      centralId: row.central_id,
      name: row.name,
      mergedIntoCentralId: row.merged_into_central_id,
      targetLocalId: row.target_local_id,
      targetName: row.target_name,
      seenAt: row.merge_seen_at ? new Date(row.merge_seen_at).toISOString() : null,
      rows: total,
      counts,
    });
  }
  return {
    unadopted: unadoptedRes.rows.length,
    unadoptedNames: unadoptedRes.rows.map((r) => r.name).slice(0, 50),
    mergedSourcesWithData,
  };
}

// Die drei Console-Endpunkte, eingehängt unter /api/internal (VOR der App-eigenen
// Internal-Auth-Sperre, gleiche Begründung wie beim Cockpit-Router unten). Alles, was nicht auf
// einen der drei Pfade passt, geht per next() weiter — /api/internal/<sonstwas> bleibt damit
// unverändert an der App-eigenen Sperre hängen.
//
// `X-Authentik-*` wird hier NIE gelesen (Vertrag 1.1): diese Routen hängen vor der
// forward_auth-Strecke, ein gesetzter Header käme vom Aufrufer, nicht von Caddy. Der
// Aufruferkontext kommt ausschließlich aus `X-Console-Groups`, und auch der entscheidet nichts —
// er darf nur weiter einschränken. Für doku ist das Ergebnis identisch, weil die Suche ohnehin
// keine Zugangsdaten liefert (Sicherheitsbericht 3.3).
// `auditExport` (P12, zentrales Protokoll): Handler aus lib/audit-export.js für /audit-export —
// dieselbe Prüfung wie die Console-Pfade, Absender aber nur settings.
// Kundenkreis (P6): `scopeFor(req, trusted)` → Promise<Scope|null>. Nennt der Absender einen Benutzer
// (X-Console-Actor), sieht die Antwort nur dessen Kunden: Befunde, Fristen und Suchtreffer fremder
// Kunden fehlen ohne Hinweis, ein fremder ?customer= antwortet wie ein unbekannter, der
// kundenübergreifende Abgleich (/reconcile) ist für Beschränkte leer. null (kein Benutzer, z. B. der
// Monatsbericht von tickets) = ungefiltert wie bisher; verantwortlich ist die aufrufende Route.
// `/audit-export` (settings, zentrales Protokoll für Admins) nennt nie einen Benutzer.
function internalConsoleRouter({ getPool, domain, search, expiringAssets, expiringLicenses, expiringCredentials, expiringWarranties, expiringRackChecks, collectAblauf, rmmOrphanCounts, auditExport = null, healthAttention, grundschutzAttention, maintenanceAttention, signatureAttention, scopeFor = null }) {
  return function internalConsoleMiddleware(req, res, next) {
    if (req.method !== "GET") return next();
    const path = req.path;
    if (path !== "/attention" && path !== "/search" && path !== "/reconcile" && path !== "/deadlines" && path !== "/audit-export") return next();
    // Fristen (P17) liest außer der Console auch der Monatsbericht im Service Desk (P10); das
    // zentrale Protokoll (P12) holt nur settings ab.
    const allow = path === "/deadlines" ? ["customers", "tickets"] : path === "/audit-export" ? ["settings"] : ["customers"];
    if (!secretMatches(req, allow)) return res.status(404).end();
    if (path === "/audit-export") return auditExport ? auditExport(req, res, next) : res.status(404).end();
    if (!scopeFor) return consoleRoute(req, res, next, path, null);
    Promise.resolve(scopeFor(req, allow))
      .then((scope) => consoleRoute(req, res, next, path, scope))
      .catch(next);
  };

  function consoleRoute(req, res, next, path, scope) {
    const pool = getPool();

    if (path === "/deadlines") {
      if (typeof collectAblauf !== "function") return res.status(404).end();
      const rawCustomer = String(req.query.customer || "").trim();
      if (rawCustomer && !/^[0-9a-f-]{8,64}$/i.test(rawCustomer)) return res.status(400).json({ error: "Ungültiger Kunde" });
      const rawDays = req.query.days === undefined ? "90" : String(req.query.days);
      const days = /^\d{1,3}$/.test(rawDays) ? Number(rawDays) : NaN;
      if (!(days >= 1 && days <= 365)) return res.status(400).json({ error: "days muss zwischen 1 und 365 liegen" });
      // Wie die Quick-Action „Zugangsdaten“ der Console: wer in doku-no-secrets steht, sieht die
      // Erneuerungs-Fristen der Zugangsdaten nicht. Ohne Header (Systemaufruf) bleiben sie drin.
      const groups = String(req.header("X-Console-Groups") || "").split("|").filter(Boolean);
      // Fremder Kunde: dieselbe Antwort wie ein unbekannter (buildDeadlines ohne Treffer).
      if (rawCustomer && scope && !scope.hasCentral(rawCustomer)) return res.json({ items: [], days, customer: rawCustomer });
      return buildDeadlines(pool, { customerCentralId: rawCustomer || null, days, domain, collectAblauf, hideCredentials: groups.includes("doku-no-secrets"), forReport: req.serviceCaller === "tickets" })
        .then((data) => res.json({ ...data, items: keepInScope(scope, data.items, (it) => it.customer && it.customer.id) }))
        .catch(next);
    }

    if (path === "/reconcile") {
      // Kundenübergreifend (nicht übernommene Kunden, Zusammenführungen): nur Unbeschränkte.
      if (scope && !unrestricted(scope, "reconcile")) return res.json({ unadopted: 0, unadoptedNames: [], mergedSourcesWithData: [] });
      return buildReconcile(pool)
        .then((data) => res.json(data))
        .catch(next);
    }
    if (path === "/attention") {
      return buildAttention(pool, { domain, expiringAssets, expiringLicenses, expiringCredentials, expiringWarranties, expiringRackChecks, rmmOrphanCounts, healthAttention, grundschutzAttention, maintenanceAttention, signatureAttention })
        .then((data) => res.json({ ...data, items: keepInScope(scope, data.items, (it) => it.customer && it.customer.id) }))
        .catch(next);
    }
    const q = String(req.query.q || "").trim();
    const limit = Math.min(20, Math.max(1, parseInt(req.query.limit, 10) || 20));
    if (q.length < 2) return res.json({ results: [] });
    return Promise.all([Promise.resolve(search(q, req, scope)), customerIndex(pool)])
      .then(([results, index]) => res.json(redactConsoleSearch(results, domain, limit, index)))
      .catch(next);
  }
}

// Einträge (Befunde, Fristen) nach dem Kundenkreis eines genannten Benutzers (P6). `centralOf(item)` →
// zentrale Kundenkennung oder leer. Einträge ohne Kunden (kundenübergreifend oder Kunde ohne zentrale
// Kennung) sehen nur Unbeschränkte. Im Probebetrieb (log) bleibt alles drin, gemeldet wird, was fiele.
// scope null = kein Benutzer genannt → unverändert.
function keepInScope(scope, items, centralOf) {
  if (!scope || !Array.isArray(items)) return items;
  return items.filter((it) => {
    const central = centralOf(it);
    return central ? scope.hasCentral(central) : unrestricted(scope, "ohne-kunde");
  });
}

// Verkabelung für Etiketten: Kabel, Dosen, Patchfelder. Unbekannter oder inaktiver Kunde: null (→ 404).
async function buildCabling(pool, centralId, { patchData }) {
  const customerId = await findLocalId(pool, centralId, { activeOnly: true });
  return customerId ? cablingOf(await patchData(pool, customerId)) : null;
}

// Eigene, frühe Middleware+Routen NUR für /api/internal/customers/*: geprüft wird ausschließlich ein
// Dienst-Token mit erlaubtem Absender (CUSTOMER_PATH_CALLERS, nicht das App-eigene INTERNAL_SECRET), und sie müssen in server.js
// VOR der normalen Internal-Auth-Sperre eingehängt werden — sonst kennt der Kundenstamm nie das
// App-eigene Secret und käme nie durch (gleiches Muster wie tickets/server.js, siehe
// docs/module/customers.md). Antwortet bei jedem Fehlschlag (fehlendes Secret, falscher Header,
// unbekannte central_id) mit 404, nie 403 — ein falscher Aufrufer kann so nicht unterscheiden, was
// genau nicht passte.
//
// `getPool` ist ein nullstelliger Zugriff statt des Pool-Objekts selbst: server.js hängt diesen
// Router VOR der Zeile ein, die `pool` erst anlegt (die Sperre muss vor jeder anderen Middleware
// stehen) — ein sofort ausgewerteter `pool`-Parameter träfe an der Stelle die zeitliche
// Initialisierungszone (TDZ) einer noch nicht zugewiesenen `const`. Der Getter wird erst beim
// tatsächlichen Request aufgerufen, zu dem Zeitpunkt ist `pool` längst zugewiesen.
// Kein express.Router(): siehe die Begründung oben am Dateikopf. Erwartet, unter
// `/api/internal/customers` eingehängt zu sein (server.js) — `req.path` ist dann bereits relativ
// dazu, genau wie es ein echter Router liefern würde. Alles, was hier nicht passt (falsche Methode,
// falscher Pfad), geht per `next()` an die nächste Middleware weiter, statt es abzulehnen — nur
// die bekannten Pfade (summary, devices, users, emergency-facts, billing-counts, cabling) werden von dieser
// Funktion überhaupt beantwortet.
// scopeFor(req, trusted) → Promise<Scope|null> (Kundenkreis, P6): nennt der Absender einen Benutzer
// (X-Console-Actor), ist ein Kunde außerhalb seines Kreises „unbekannt" (dieselbe leere 404). null =
// kein Benutzer → ungefiltert; verantwortlich ist dann die aufrufende Route der anderen App.
// patchData(pool, kunde) kommt aus rack-patch-routes.js (Verkabelung für die App Etiketten, lib/cabling-labels.js).
function internalCustomersRouter({ getPool, domain, expiringAssets, expiringLicenses, expiringCredentials, completenessScore, fetchCentralContacts, rmmCoverage, healthScore, grundschutz, patchData, scopeFor = null }) {
  return function internalCustomersMiddleware(req, res, next) {
    const m = req.method === "GET" && /^\/([^/]+)\/(summary|devices|users|emergency-facts|billing-counts|cabling)$/.exec(req.path);
    if (!m) return next();
    if (!secretMatches(req, CUSTOMER_PATH_CALLERS[m[2]])) return res.status(404).end();
    // Kaputte %-Folge (URIError) ist eine unbekannte ID, kein 500 (Audit 2026-09-23).
    let centralId;
    try {
      centralId = decodeURIComponent(m[1]);
    } catch {
      return res.status(404).end();
    }
    const pool = getPool();
    Promise.resolve(scopeFor ? scopeFor(req, CUSTOMER_PATH_CALLERS[m[2]]) : null)
      .then((scope) => {
        if (scope && !scope.hasCentral(centralId)) return null;
        return buildCustomerPath(m[2], pool, centralId);
      })
      .then((result) => {
        if (!result) return res.status(404).end();
        res.json(result);
      })
      .catch(next);
  };

  function buildCustomerPath(kind, pool, centralId) {
    return kind === "summary"
      ? buildSummary(pool, centralId, { domain, expiringAssets, expiringLicenses, expiringCredentials, completenessScore, rmmCoverage, healthScore, grundschutz })
      : kind === "users"
        ? buildUsers(pool, centralId)
        : kind === "emergency-facts"
          ? buildEmergencyFacts(pool, centralId, { domain, fetchCentralContacts })
          : kind === "cabling"
            ? buildCabling(pool, centralId, { patchData })
          : kind === "billing-counts"
            ? buildBillingCounts(pool, centralId, { isDemo: async (id) => (await demoCustomers.among(pool, [id])).has(id) })
            : buildDevices(pool, centralId, { domain });
  }
  // .then/.catch statt async/await (oben): Express 4 fängt eine abgelehnte Promise aus einer async-
  // Handlerfunktion nicht ab (dieselbe Falle, gegen die server.js seine app.get/post-Hülle
  // schreibt) — hier gibt es diese Hülle nicht, also wird die Ablehnung ausdrücklich an next()
  // weitergereicht, statt die Anfrage für immer hängen zu lassen.
}

// Reaktivierung im Kundenstamm beim Wiederherstellen aus dokus eigenem Papierkorb (Auftrag
// Punkt 1). Die Client-Bibliothek (lib/customers-sync.js) kennt nur create/rename/remove, kein
// "reaktivieren" — deshalb hier ein eigener, direkter Aufruf statt einer Erweiterung der
// kanonischen (byte-identisch zu haltenden) Bibliothek.
//
// BEKANNTE GRENZE (siehe Abgabe-Hinweis): der Kundenstamm hat aktuell keinen internen
// Undelete-Endpunkt — `PUT /api/internal/customers/:id` findet einen zentral bereits gelöschten
// Kunden zwar (liveCustomer() dort filtert nur `merged_into`, nicht `deleted_at`) und setzt sein
// Statusfeld auf "aktiv", hebt `deleted_at` selbst aber nicht auf. War der Kunde zuvor über
// sync.remove() zentral gelöscht worden, bleibt er dort im Papierkorb, auch wenn diese Route hier
// erfolgreich antwortet — der nächste Pull setzt die lokale Zeile dann wieder auf inaktiv. Das zu
// schließen bräuchte einen neuen internen Endpunkt im Kundenstamm selbst (außerhalb von doku/,
// nicht Teil dieses Auftrags).
async function reactivateCentral({ baseUrl, centralId, actor, app = "doku", fetchImpl, timeoutMs = 5000 }) {
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const extra = { "content-type": "application/json", accept: "application/json" };
  if (actor) extra["X-Actor"] = String(actor).slice(0, 150);
  const headers = serviceAuth.serviceHeaders("customers", { iss: app, headers: extra });
  let res;
  try {
    // Echter Undelete im Kundenstamm (seit 2026-09-21 abends: POST …/restore); ein PUT status=aktiv
    // liesse deleted_at stehen und der Kunde bliebe in allen anderen Apps ausgeblendet.
    res = await doFetch(`${root}/api/internal/customers/${encodeURIComponent(centralId)}/restore`, {
      method: "POST",
      headers,
      body: "{}",
      signal: controller.signal,
    });
  } catch (err) {
    throw new CustomersUnavailableError(undefined, err);
  } finally {
    clearTimeout(timer);
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (res.status >= 500) throw new CustomersUnavailableError();
  if (!res.ok) {
    const err = new Error(data.error || `Kundenstamm meldet Fehler (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data.customer || null;
}

module.exports = {
  secretMatches,
  findLocalId,
  buildSummary,
  buildDevices,
  buildBillingCounts,
  buildEmergencyFacts,
  buildUsers,
  USER_FIELDS,
  internalCustomersRouter,
  reactivateCentral,
  // Console-Fan-out (Ops-Console 2026-09-22)
  internalConsoleRouter,
  keepInScope,
  buildAttention,
  buildDeadlines,
  deadlineSeverity,
  buildReconcile,
  redactConsoleSearch,
  countRowsFor,
  agentSeverity,
  expirySeverity,
  daysUntilIso,
  sortAttentionItems,
  ownerFields,
  encryptedRowsForCustomer,
  encryptedColumnsFor,
  encryptedSampleRows,
  ENCRYPTED_SPECIAL_COLUMNS,
  countEncryptedForTakeover,
  rekeyEncryptedForTakeover,
  rekeyTrashForTakeover,
  MERGE_COUNT_TABLES,
  CONSOLE_SEARCH_DENY_TYPES,
  CONSOLE_SEARCH_DENY_ENTITY_TYPES,
};
