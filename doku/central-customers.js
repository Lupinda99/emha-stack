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
// `(req, res, next) => …`-Funktion tut es für zwei Routen genauso gut; server.js hat express
// längst geladen, wenn es diese Funktion per `app.use(pfad, fn)` einhängt.
"use strict";

const nodeCrypto = require("crypto");
const { CustomersUnavailableError } = require("./lib/customers-sync");

// Timing-sicherer Vergleich, wie an jeder anderen Stelle im Stack mit einem gemeinsamen Geheimnis
// (server.js' eigene Internal-Auth-Sperre, tickets/server.js' Cockpit-Endpunkt).
function secretMatches(req, secret) {
  if (!secret) return false;
  const got = Buffer.from(req.header("X-Internal-Auth") || "");
  const want = Buffer.from(secret);
  return got.length === want.length && nodeCrypto.timingSafeEqual(got, want);
}

// central_id -> lokale customers.id, nur unter lebenden (nicht in dokus eigenem Papierkorb
// liegenden) Kunden. Eine unbekannte central_id liefert null — beide Aufrufer (Router unten,
// Tests) machen daraus eine 404, nie einen 500.
async function findLocalId(pool, centralId) {
  if (!centralId) return null;
  const { rows } = await pool.query(`SELECT id FROM customers WHERE central_id = $1 AND deleted_at IS NULL`, [centralId]);
  return rows.length ? rows[0].id : null;
}

// Fünf Kacheln fürs Cockpit des Kundenstamms (Design 2026-09-21, Abschnitt "Kunden-Cockpit"):
// Geräte, Standorte, offene Alarme, Dokumente, Abläufe in den nächsten 90 Tagen.
// `expiringAssets`/`expiringLicenses` kommen von außen herein (server.js reicht
// assetsRoutes.expiringAssets bzw. expiringLicenseRows durch) statt hier ein drittes Mal
// geschrieben zu werden — dieselbe Begründung wie beim Ablauf-Dashboard selbst
// (assets-routes.js, GET /api/ablauf).
async function buildSummary(pool, centralId, { domain = "localhost", expiringAssets, expiringLicenses, expiringCredentials } = {}) {
  const customerId = await findLocalId(pool, centralId);
  if (!customerId) return null;
  const base = `https://doku.${domain}/#/kunden/${customerId}`;
  const [devicesRes, locationsRes, alertsRes, documentsRes, assetItems, licenseRows, credentialRows] = await Promise.all([
    pool.query(`SELECT count(*)::int AS n FROM general_devices WHERE customer_id = $1`, [customerId]),
    pool.query(`SELECT count(*)::int AS n FROM locations WHERE customer_id = $1`, [customerId]),
    pool.query(`SELECT count(*)::int AS n FROM rmm_alerts WHERE customer_id = $1 AND status IN ('open', 'acknowledged')`, [customerId]),
    pool.query(`SELECT count(*)::int AS n FROM documents WHERE customer_id = $1 AND deleted_at IS NULL`, [customerId]),
    typeof expiringAssets === "function" ? expiringAssets(pool, { days: 90, customerId }) : Promise.resolve([]),
    typeof expiringLicenses === "function" ? expiringLicenses(90, customerId) : Promise.resolve([]),
    typeof expiringCredentials === "function" ? expiringCredentials(90, customerId) : Promise.resolve([]),
  ]);
  return {
    items: [
      { label: "Geräte", value: devicesRes.rows[0].n, url: `${base}/geraete` },
      { label: "Standorte", value: locationsRes.rows[0].n, url: base },
      { label: "Offene Alarme", value: alertsRes.rows[0].n, url: `${base}/agenten` },
      { label: "Dokumente", value: documentsRes.rows[0].n, url: `${base}/dokumente` },
      {
        label: "Abläufe (90 Tage)",
        value: assetItems.length + licenseRows.length + credentialRows.length,
        url: `https://doku.${domain}/#/ablauf?kunde=${customerId}`,
      },
    ],
  };
}

// Geräte ohne Zugangsdaten (Auftrag Punkt 1: general_devices UND das feste Rack-Geräteinventar
// (devices), aber keine Passwörter/Benutzernamen — die Kundenfabrik braucht nur den Bestand).
async function buildDevices(pool, centralId) {
  const customerId = await findLocalId(pool, centralId);
  if (!customerId) return null;
  const [rackRes, generalRes] = await Promise.all([
    pool.query(
      `SELECT d.id, d.name, 'Rack-Gerät' AS kind, r.name AS location
       FROM devices d JOIN racks r ON r.id = d.rack_id
       WHERE r.customer_id = $1 ORDER BY d.name`,
      [customerId]
    ),
    pool.query(
      `SELECT gd.id, gd.name, NULLIF(btrim(gd.geraetetyp), '') AS kind, COALESCE(l.name, NULLIF(btrim(gd.standort), '')) AS location
       FROM general_devices gd LEFT JOIN locations l ON l.id = gd.location_id
       WHERE gd.customer_id = $1 ORDER BY gd.name`,
      [customerId]
    ),
  ]);
  return { devices: [...rackRes.rows, ...generalRes.rows] };
}

// Eigene, frühe Middleware+Routen NUR für /api/internal/customers/*: geprüft wird ausschließlich
// CUSTOMERS_INTERNAL_SECRET (nicht das App-eigene INTERNAL_SECRET), und sie müssen in server.js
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
// die zwei bekannten Pfade werden von dieser Funktion überhaupt beantwortet.
function internalCustomersRouter({ getPool, secret, domain, expiringAssets, expiringLicenses, expiringCredentials }) {
  return function internalCustomersMiddleware(req, res, next) {
    const m = req.method === "GET" && /^\/([^/]+)\/(summary|devices)$/.exec(req.path);
    if (!m) return next();
    if (!secretMatches(req, secret)) return res.status(404).end();
    const centralId = decodeURIComponent(m[1]);
    const pool = getPool();
    const work =
      m[2] === "summary"
        ? buildSummary(pool, centralId, { domain, expiringAssets, expiringLicenses, expiringCredentials })
        : buildDevices(pool, centralId);
    // .then/.catch statt async/await: Express 4 fängt eine abgelehnte Promise aus einer async-
    // Handlerfunktion nicht ab (dieselbe Falle, gegen die server.js seine app.get/post-Hülle
    // schreibt) — hier gibt es diese Hülle nicht, also wird die Ablehnung ausdrücklich an next()
    // weitergereicht, statt die Anfrage für immer hängen zu lassen.
    work
      .then((result) => {
        if (!result) return res.status(404).end();
        res.json(result);
      })
      .catch(next);
  };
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
async function reactivateCentral({ baseUrl, secret, centralId, actor, app = "doku", fetchImpl, timeoutMs = 5000 }) {
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers = { "X-Internal-Auth": secret || "", "X-Origin-App": app, "content-type": "application/json", accept: "application/json" };
  if (actor) headers["X-Actor"] = String(actor).slice(0, 150);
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

module.exports = { secretMatches, findLocalId, buildSummary, buildDevices, internalCustomersRouter, reactivateCentral };
