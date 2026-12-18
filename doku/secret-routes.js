// Passwort-Einzelabruf und Passwort-Historie (Paket doku-passwort, Tiefen-Audit A1 P1).
//
// Vorher lieferte jede Listen-, Detail- und Schreibantwort alle Passwörter eines Typs im Klartext an
// den Browser, das Aufdecken passierte rein clientseitig, und der Verlauf kannte nur „Tabelle X
// entschlüsselt". Ab hier gilt:
//
//   - Listen-, Detail- und Schreibantworten tragen statt des Werts nur `has_secret` (maskSecret).
//   - Der Klartext kommt ausschließlich über POST <datensatz>/reveal — je Datensatz und Feld, mit
//     Recht `doku.secrets`, Grenze je Nutzer, `Cache-Control: no-store` und je Abruf einem
//     Verlaufseintrag (wer, wann, welcher Datensatz, welches Feld, aufgedeckt oder kopiert).
//   - Frühere Fassungen (lib/secret-history.js) ebenso, über POST /api/secret-history/:id/reveal.
//
// Ein eigenes Modul (Muster rack-routes.js/tools-routes.js): server.js lässt sich in keinem Test
// laden, diese Routen schon.
"use strict";

const { decryptField, fieldAad, isDecryptFailure } = require("./crypto-fields");
const secretHistory = require("./lib/secret-history");
const { appName } = require("@emha/stack-core/app-names");

// Zweck eines Abrufs — nur für den Verlaufseintrag. „edit" ist das Laden in ein Formularfeld.
// „share" (TX-04): der Wert geht im Browser per postMessage an das Einmal-Link-Formular von pass
// (shared/handover.js) — er verlässt die Oberfläche wie beim Kopieren, daher dieselbe Aktion.
const PURPOSES = {
  reveal: { action: "secret-revealed", verb: "angezeigt" },
  copy: { action: "secret-copied", verb: "kopiert" },
  edit: { action: "secret-revealed", verb: "zum Bearbeiten geladen" },
  share: { action: "secret-copied", verb: `für einen Einmal-Link an ${appName("pass")} übergeben` },
};

// 60 Abrufe je Nutzer und Minute: reichlich für echte Arbeit (auch Kopieren im Takt), aber eine
// Schleife über alle Datensätze eines Kunden fällt auf und wird gebremst.
const REVEAL_PER_MINUTE = 60;

// Pfade der Einzelabrufe — für die Schreibsperre in server.js: ein Abruf ist ein POST (kein
// Zwischenspeicher, kein Vorladen durch den Browser), schreibt aber nichts. Wer nur lesen darf und
// Passwörter sehen darf, soll sie auch aufdecken können.
const REVEAL_PATH_RE = /^\/api\/(?:access-credentials|general-devices|users|licenses|wlans|secret-history|device-secrets)\/\d{1,9}\/reveal$|^\/api\/locations\/\d{1,9}\/network-overview\/reveal$/;

function isRevealPath(p) {
  return REVEAL_PATH_RE.test(String(p || ""));
}

// Die eine Stelle, an der ein Geheimnis in einer Antwort durch „gesetzt ja/nein" ersetzt wird.
// Der Wert selbst geht nie mit — auch nicht an jemanden mit Passwortrecht.
function maskSecret(row, field) {
  if (!row || !field) return row;
  return { ...row, [field]: "", has_secret: !!row[field] };
}

function parsePurpose(body) {
  const raw = body && body.purpose !== undefined ? String(body.purpose) : "reveal";
  return Object.prototype.hasOwnProperty.call(PURPOSES, raw) ? raw : null;
}

function register(app, { pool, requirePermission, logAudit, currentUser, registry, rateLimit }) {
  const limiter = rateLimit.perUser(REVEAL_PER_MINUTE, "secret-reveal", currentUser);

  // Je Tabelle: wie die Zeile samt Kunde, Anzeigename und Chiffrat geladen wird. Alles hier ist
  // fester Code; aus der Anfrage kommt nur die Kennung als Platzhalter.
  const kinds = new Map();
  for (const rt of registry.filter((r) => r.secret && r.encryptedField)) {
    kinds.set(rt.table, {
      table: rt.table,
      field: rt.encryptedField,
      base: `/api/${rt.urlSegment}/:id`,
      entityType: rt.entityType,
      entityLabel: rt.entityLabel,
      async load(id) {
        const { rows } = await pool.query(
          `SELECT t.id, t.customer_id, t.${rt.nameField} AS name, t.${rt.encryptedField} AS enc, c.name AS customer_name
             FROM ${rt.table} t JOIN customers c ON c.id = t.customer_id
            WHERE t.id = $1 AND c.deleted_at IS NULL`,
          [id]
        );
        const r = rows[0];
        if (!r) return null;
        return {
          recordId: r.id, customerId: r.customer_id, customerName: r.customer_name, name: r.name, enc: r.enc,
          deviceId: rt.table === "general_devices" ? r.id : undefined,
        };
      },
    });
  }
  kinds.set("wlans", {
    table: "wlans",
    field: "passwort",
    base: "/api/wlans/:id",
    entityType: "wlan",
    entityLabel: "WLAN",
    async load(id) {
      const { rows } = await pool.query(
        `SELECT w.id, w.ssid, w.passwort AS enc, w.location_id, l.name AS location_name, l.customer_id, c.name AS customer_name
           FROM wlans w JOIN locations l ON l.id = w.location_id JOIN customers c ON c.id = l.customer_id
          WHERE w.id = $1 AND c.deleted_at IS NULL`,
        [id]
      );
      const r = rows[0];
      if (!r) return null;
      return {
        recordId: r.id, customerId: r.customer_id, customerName: r.customer_name,
        name: `${r.ssid} (${r.location_name})`, enc: r.enc, locationId: r.location_id,
      };
    },
  });
  kinds.set("network_overview", {
    table: "network_overview",
    field: "domaenen_admin_passwort",
    base: "/api/locations/:id/network-overview",
    entityType: "network_overview",
    entityLabel: "Netzwerkübersicht",
    async load(id) {
      const { rows } = await pool.query(
        `SELECT l.id, l.name, l.customer_id, c.name AS customer_name, n.domaenen_admin_passwort AS enc
           FROM locations l JOIN customers c ON c.id = l.customer_id
           LEFT JOIN network_overview n ON n.location_id = l.id
          WHERE l.id = $1 AND c.deleted_at IS NULL`,
        [id]
      );
      const r = rows[0];
      if (!r) return null;
      return {
        recordId: r.id, customerId: r.customer_id, customerName: r.customer_name,
        name: r.name, enc: r.enc || "", locationId: r.id,
      };
    },
  });

  const FIELD_LABELS = {
    passwort: "Passwort",
    bemerkung_user_passwort: "Bemerkung (Benutzer/Passwort)",
    domaenen_admin_passwort: "Domänen-Admin-Passwort",
  };

  function audit(req, kind, rec, purpose, extra) {
    const p = PURPOSES[purpose];
    return logAudit(pool, {
      customerId: rec.customerId,
      customerName: rec.customerName,
      entityType: kind.entityType,
      entityName: rec.name || kind.entityLabel,
      action: p.action,
      detail: `${FIELD_LABELS[kind.field] || kind.field} (${kind.table}.${kind.field}) von ${kind.entityLabel} „${rec.name || rec.recordId}" ${p.verb}${extra ? ` · ${extra}` : ""}`,
      actor: currentUser(req),
      deviceId: rec.deviceId,
      locationId: rec.locationId,
      // Offboarding (Migration 045): genau dieser Datensatz wurde gesehen → „rotieren empfohlen".
      recordTable: kind.table,
      recordId: rec.recordId,
    });
  }

  // Gemeinsamer Vorlauf: Recht, Zweck, Kopfzeile. Rückgabe null = Antwort ist schon gesendet.
  function prepare(req, res) {
    // Für JEDE Antwort dieser Routen, auch 400/403/404 — nichts davon gehört in einen Zwischenspeicher.
    res.set("Cache-Control", "no-store");
    if (!requirePermission(req, res, "doku.secrets")) return null;
    const purpose = parsePurpose(req.body);
    if (!purpose) {
      res.status(400).json({ error: "Ungültiger Zweck (erlaubt: reveal, copy, edit, share)." });
      return null;
    }
    return purpose;
  }

  for (const kind of kinds.values()) {
    app.post(`${kind.base}/reveal`, limiter, async (req, res) => {
      const purpose = prepare(req, res);
      if (!purpose) return;
      const rec = await kind.load(Number(req.params.id));
      if (!rec) return res.status(404).json({ error: "Nicht gefunden." });
      if (!rec.enc) return res.json({ value: "" });
      const value = decryptField(rec.enc, fieldAad(kind.table, kind.field, rec.customerId));
      if (isDecryptFailure(value)) {
        return res.status(409).json({ error: "Nicht entschlüsselbar — der hinterlegte Schlüssel passt nicht zu diesem Wert." });
      }
      // Erst protokollieren, dann ausliefern: ein Abruf ohne Verlaufseintrag darf es nicht geben.
      await audit(req, kind, rec, purpose);
      res.json({ value });
    });

    // Nur Zeitpunkt und Person je früherer Fassung, nie ein Wert.
    app.get(`${kind.base}/secret-history`, async (req, res) => {
      res.set("Cache-Control", "no-store");
      if (!requirePermission(req, res, "doku.secrets")) return;
      const rec = await kind.load(Number(req.params.id));
      if (!rec) return res.status(404).json({ error: "Nicht gefunden." });
      const items = await secretHistory.list(pool, kind.table, rec.recordId, kind.field);
      res.json({ items, keep: secretHistory.KEEP });
    });
  }

  app.post("/api/secret-history/:id/reveal", limiter, async (req, res) => {
    const purpose = prepare(req, res);
    if (!purpose) return;
    const h = await secretHistory.get(pool, Number(req.params.id));
    const kind = h ? kinds.get(h.table_name) : null;
    if (!h || !kind || h.field !== kind.field) return res.status(404).json({ error: "Nicht gefunden." });
    // Datensatz endgültig weg (weder live noch im Papierkorb): die Fassung ist sofort tot, nicht
    // erst nach dem nächsten purgeOrphans-Lauf.
    if (!(await secretHistory.parentExists(pool, h.id))) return res.status(404).json({ error: "Nicht gefunden." });
    // Über den Datensatz laden, nicht nur über die Historienzeile: so gilt derselbe Kundenschutz
    // (Kunde im Papierkorb = nicht erreichbar). Liegt nur der Datensatz selbst im Papierkorb, bleibt
    // die Fassung lesbar — sie beschreibt dann den Namen aus der Historie.
    const live = await kind.load(h.record_id);
    const { rows: cust } = await pool.query(`SELECT name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [h.customer_id]);
    if (!cust[0]) return res.status(404).json({ error: "Nicht gefunden." });
    const rec = live || { recordId: h.record_id, customerId: h.customer_id, customerName: cust[0].name, name: `#${h.record_id}` };
    const value = decryptField(h.value_enc, fieldAad(h.table_name, h.field, h.customer_id));
    if (isDecryptFailure(value)) {
      return res.status(409).json({ error: "Nicht entschlüsselbar — der hinterlegte Schlüssel passt nicht zu diesem Wert." });
    }
    const when = new Date(h.replaced_at).toLocaleString("de-DE", { timeZone: "Europe/Berlin" });
    await audit(req, kind, rec, purpose, `frühere Fassung (ersetzt am ${when})`);
    res.json({ value, replaced_at: h.replaced_at, replaced_by: h.replaced_by });
  });

  // „Rotieren empfohlen" (Offboarding, Migration 045). Die Oberfläche fragt für die sichtbaren
  // Kennwortfelder nach — über deren Einzelabruf-Pfade, die sie ohnehin kennt (data-reveal-url).
  // Die Markierung verschwindet, sobald ein neuer Wert gespeichert wird (lib/secret-history.js)
  // oder jemand sie hier abhakt.
  const pathToRecord = (p) => {
    for (const kind of kinds.values()) {
      const re = new RegExp(`^${kind.base.replace(":id", "(\\d{1,9})")}/reveal$`);
      const m = re.exec(String(p || ""));
      if (m) return { kind, recordId: Number(m[1]) };
    }
    return null;
  };
  app.get("/api/secret-rotation-flags", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!requirePermission(req, res, "doku.secrets")) return;
    const paths = String(req.query.paths || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200);
    const wanted = paths.map((p) => ({ path: p, hit: pathToRecord(p) })).filter((w) => w.hit);
    if (!wanted.length) return res.json({ flags: [] });
    const { rows } = await pool.query(
      `SELECT id, table_name, record_id, field, reason, flagged_by, flagged_at FROM secret_rotation_flags
        WHERE cleared_at IS NULL AND ${req.scope.sql("customer_id")} AND (table_name, record_id) IN (SELECT * FROM unnest($1::text[], $2::int[]))`,
      [wanted.map((w) => w.hit.kind.table), wanted.map((w) => w.hit.recordId)]
    );
    const flags = [];
    for (const w of wanted) {
      const f = rows.find((r) => r.table_name === w.hit.kind.table && r.record_id === w.hit.recordId && r.field === w.hit.kind.field);
      if (f) flags.push({ id: f.id, path: w.path, reason: f.reason, flaggedBy: f.flagged_by, flaggedAt: f.flagged_at });
    }
    res.json({ flags });
  });
  app.post("/api/secret-rotation-flags/:id/clear", async (req, res) => {
    if (!requirePermission(req, res, "doku.secrets")) return;
    const { rows } = await pool.query(
      `UPDATE secret_rotation_flags SET cleared_at = now(), cleared_by = $2 WHERE id = $1 AND cleared_at IS NULL RETURNING table_name, record_id, customer_id`,
      [Number(req.params.id), currentUser(req)]
    );
    if (!rows[0]) return res.status(404).json({ error: "Nicht gefunden." });
    await logAudit(pool, {
      customerId: rows[0].customer_id || undefined, entityType: "secret_rotation_flags", entityName: `${rows[0].table_name} #${rows[0].record_id}`,
      action: "rotation-cleared", detail: "„Rotieren empfohlen“ von Hand abgehakt", actor: currentUser(req),
    });
    res.json({ ok: true });
  });

  return { kinds, pathToRecord };
}

module.exports = { register, maskSecret, isRevealPath, parsePurpose, PURPOSES, REVEAL_PER_MINUTE };
