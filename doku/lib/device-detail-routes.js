"use strict";

// GET /api/general-devices/:id/detail – ein Gerät mit allem, was die Geräteseite (public/device-page-ui.js)
// zeigt. Die Zugangsdaten hängen an der canViewSecrets-Berechtigung wie überall sonst auch.
//
// Rechte (Nachbesserung Welle H, Hinweis 8; Review Welle I): Die Felder der Dokumentation – Stammdaten, Tags,
// Beziehungen, Dokumente, die Vorschläge des Agenten zur Datenpflege (rmm_sync_suggestions) und der Verlauf der
// Änderungen am Gerät – sieht jeder angemeldete doku-Nutzer. Was aus dem RMM stammt, liefert die Route nur mit
// rmm.view:
//   metrics        letzte Messwerte: Prozessor, Speicher, Laufwerke, Defender, Firewall, BitLocker, Neustart,
//                  angemeldeter Benutzer, Laufzeit, Uhrzeit-Abweichung
//   alerts         offene Alarme des Geräts
//   audit          die Einträge, die Befehle, Agenten, Alarme und Wartung an das Gerät gehängt haben (lib/device-audit.js)
//   agent          der verknüpfte Agent im Gerätekopf: Rechnername, Version, Kontakt, Freigabe, Quarantäne
//   liveInventory  das Vollinventar des Agenten (Hardware und BIOS, Netzwerk, Rollen)
//   device.last_seen_at / device.last_source   letzter Lauf und Herkunft – beides schreibt nur der Agent (Collector)
// Ohne das Recht kommen `metrics: null`, `alerts: []`, `agent: null`, `liveInventory: null`, am Gerät `last_seen_at: null`
// und `last_source: ""` (Review Welle I) und der Verlauf der Dokumentation allein – und es läuft keine Abfrage gegen
// rmm_device_metrics, rmm_alerts, rmm_inventory_uploads oder rmm_agents (wie die Scan-Seite, lib/scan-routes.js; die
// Vorschläge bleiben ausdrücklich sichtbar, ohne den Rechnernamen ihres Agenten). Die Oberfläche blendet die Abschnitte dann
// aus (device-page-ui.js); sie zeigt nie ein „✓ Keine offenen Alarme“ oder „ohne Agent“, das nur das fehlende Recht verdeckt.

const deviceAudit = require("./device-audit");
const { auditActionHeading, auditDetailText } = require("./rmm-overview-text");

const AUDIT_LIMIT = 50;
const NOT_FOUND = { error: "Gerät nicht gefunden" };

// Gerät samt Dokumentations-Teilen; null = gibt es nicht. rmm: darf der Aufrufer RMM-Angaben sehen.
async function loadDetail(pool, id, { rmm, canViewSecrets, maskSecret, documentsFor }) {
  const { rows } = await pool.query(
    `SELECT gd.*, COALESCE(l.name, '') AS location_name, c.name AS customer_name
       FROM general_devices gd
       LEFT JOIN locations l ON l.id = gd.location_id
       JOIN customers c ON c.id = gd.customer_id
      WHERE gd.id = $1`,
    [id]
  );
  if (rows.length === 0) return null;
  // Das Passwort nur als has_secret – der Wert kommt über POST /api/general-devices/:id/reveal
  // (secret-routes.js, Recht + Verlaufseintrag je Abruf). Den Benutzernamen sieht weiterhin nur,
  // wer Passwörter sehen darf.
  const device = maskSecret(rows[0], "passwort");
  if (!canViewSecrets) device.username = "";
  if (!rmm) {
    device.last_seen_at = null;
    device.last_source = "";
  }

  const [relations, tags, audit, metrics, suggestions, liveInventory] = await Promise.all([
    // Beide Richtungen (Auftrag Punkt 6): „versorgt" sind die selbst erfassten Beziehungen,
    // „hängt ab von" die, die auf dieses Gerät zeigen. Ohne die zweite Hälfte fehlte in der
    // Geräteansicht genau die Frage, die man stellt („was bricht weg, wenn das hier ausfällt").
    pool.query(
      `SELECT dr.id, dr.label, 'out' AS direction, dr.related_device_id, gd.name AS related_name, gd.geraetetyp AS related_type
         FROM device_relations dr JOIN general_devices gd ON gd.id = dr.related_device_id
        WHERE dr.general_device_id = $1
       UNION ALL
       SELECT dr.id, dr.label, 'in' AS direction, dr.general_device_id AS related_device_id, gd.name AS related_name, gd.geraetetyp AS related_type
         FROM device_relations dr JOIN general_devices gd ON gd.id = dr.general_device_id
        WHERE dr.related_device_id = $1
        ORDER BY direction, related_name`,
      [device.id]
    ),
    pool.query(
      // entity_type wie beim Speichern (RECORD_TYPES „general_device", setEntityTags) – bis
      // 2026-09-30 stand hier „general_devices", die Tags des Geräts kamen nie an.
      `SELECT t.id, t.name FROM tag_assignments ta JOIN tags t ON t.id = ta.tag_id
        WHERE ta.entity_type = 'general_device' AND ta.entity_id = $1 ORDER BY lower(t.name)`,
      [device.id]
    ),
    // Der Verlauf dieses einen Geräts. entity_name statt einer Fremdschlüsselbeziehung, weil das
    // Audit bewusst denormalisiert ist und einen Löschvorgang überleben soll (Kap. 113).
    // Geräteseite › Aktivitäten: die Änderungen an den Feldern (beide Schreibweisen des Datensatztyps);
    // mit rmm.view dazu alles, was Befehle, Agenten und Wartung mit device_id an dieses Gerät gehängt
    // haben (lib/device-audit.js); 50 Einträge.
    deviceAudit.rows(pool, {
      customerId: device.customer_id, name: device.name, deviceId: device.id, rmm, limit: AUDIT_LIMIT,
      columns: "action, detail, actor, created_at, entity_type",
    }),
    // Der jeweils neueste Messwert – mehr braucht die Geräteansicht nicht. Ein Verlauf über die
    // letzten Stunden kommt, wenn es etwas zu zeichnen gibt; jetzt wäre es eine leere Kurve.
    // Nur mit rmm.view: Messwerte sind RMM-Angaben.
    rmm
      ? pool.query(`SELECT * FROM rmm_device_metrics WHERE general_device_id = $1 ORDER BY collected_at DESC LIMIT 1`, [device.id])
      : { rows: [] },
    // Offene Vorschläge des Agenten (Kap. 122) – das Panel "n erkannte Änderungen". Ohne den Rechnernamen des Agenten
    // (`agent_hostname`, eine RMM-Angabe): das Panel zeigt ihn nicht (Review Welle I).
    pool.query(
      `SELECT s.* FROM rmm_sync_suggestions s
        WHERE s.general_device_id = $1 AND s.status = 'pending' ORDER BY s.detected_at DESC`,
      [device.id]
    ),
    // Live-Inventar (Kap. 56): das neueste Vollinventar des verknüpften Agenten als eigene,
    // schreibgeschützte Ebene. Bewusst nur server/collector – keine Benutzerlisten (Kap. 163),
    // die bleiben im Prüfpfad des Eingangskorbs. Nur mit rmm.view: es kommt vom Agenten.
    rmm
      ? pool.query(
        `SELECT u.received_at, u.collector_version, u.payload->'server' AS server, u.payload->'collector' AS collector,
                jsonb_array_length(COALESCE(u.payload->'vms', '[]'::jsonb)) AS n_vms,
                jsonb_array_length(COALESCE(u.payload->'printers', '[]'::jsonb)) AS n_printers,
                jsonb_array_length(COALESCE(u.payload->'computers', '[]'::jsonb)) AS n_computers
           FROM rmm_inventory_uploads u JOIN rmm_agents a ON a.id = u.agent_id
          WHERE a.general_device_id = $1 ORDER BY u.received_at DESC LIMIT 1`,
        [device.id]
      )
      : { rows: [] },
  ]);

  // Der verknüpfte Agent für den Gerätekopf (Kap. 120): Version, letzter Kontakt, Dienst-Modus. Nur mit rmm.view
  // (Review Welle I, wie die Scan-Seite): Name, Version und „online“ des Agenten sind RMM-Angaben.
  const agentRes = rmm
    ? await pool.query(
      `SELECT id, hostname, customer_id, location_id, agent_version, status, service_mode, last_heartbeat_at, last_seen_at, heartbeat_state, clock_offset_seconds
         FROM rmm_agents WHERE general_device_id = $1 AND status <> 'revoked' ORDER BY last_seen_at DESC NULLS LAST LIMIT 1`,
      [device.id]
    )
    : { rows: [] };
  // Offene Alarme: nur mit rmm.view (Alarme sind RMM-Angaben).
  const alertsRes = rmm
    ? await pool.query(
      `SELECT id, title, detail, severity, status, opened_at, acknowledged_by FROM rmm_alerts
        WHERE general_device_id = $1 AND status IN ('open','acknowledged','suppressed') ORDER BY opened_at DESC`,
      [device.id]
    )
    : { rows: [] };
  // Verknüpfte Kundendokumente (2026-09-21) gleich mit: es sind ein bis drei Zeilen, und eine
  // zweite Anfrage aus dem Browser wäre eine zusätzliche Wartezeit für genau diese drei Zeilen.
  const documents = await documentsFor(pool, "general_device", device.id);
  // P1-5: agenttypische Uhrzeit-Abweichung des Agenten für die Geräteakte (lib/clock-skew.js).
  const lastMetrics = metrics.rows[0] || null;
  if (lastMetrics) lastMetrics.clock_skew_seconds = agentRes.rows[0] ? agentRes.rows[0].clock_offset_seconds ?? null : null;
  return {
    device,
    relations: relations.rows,
    tags: tags.rows,
    // `label`: deutsche Überschrift aus derselben Quelle wie der Feed der Aktivitäten (lib/rmm-overview-text.js); `detail` ohne Feld-,
    // Spalten- und Tabellennamen, Zugangsdaten nie mit Wert (auditDetailText, Nachbesserung Welle J).
    audit: audit.map((r) => ({ ...r, label: auditActionHeading(r.action, r.entity_type), detail: auditDetailText(r) })),
    metrics: lastMetrics,
    suggestions: suggestions.rows,
    liveInventory: liveInventory.rows[0] || null,
    agent: agentRes.rows[0] || null,
    alerts: alertsRes.rows,
    documents,
    canViewSecrets: Boolean(canViewSecrets),
  };
}

// getPermissions(req) → { canViewSecrets, … }, hasPermission(req, name): beide aus server.js.
function register(app, { pool, getPermissions, hasPermission, maskSecret, documentsFor }) {
  app.get("/api/general-devices/:id/detail", async (req, res) => {
    const perms = getPermissions(req);
    const out = await loadDetail(pool, req.params.id, {
      rmm: hasPermission(req, "rmm.view") === true, canViewSecrets: perms.canViewSecrets, maskSecret, documentsFor,
    });
    if (!out) return res.status(404).json(NOT_FOUND);
    res.json(out);
  });
}

module.exports = { register, loadDetail };
