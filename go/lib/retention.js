// Aufbewahrung personenbezogener Rohdaten (Einstellung „ip_retention_days").
// Tiefe-Runde 2026-09-26 (Audit A6): vorher wurden nur hits.ip/lat/lng geleert — die IP stand
// aber weiter in visitors.first_ip/last_ip, GPS-Koordinaten in hits.gps_*, und die Geräte-
// Merkmale aus dem Browser (Bildschirm, Zeitzone, Sprachen … — ein Fingerabdruck) in hits.client,
// der rohe User-Agent in hits.user_agent.
// Re-Audit R3 G-R1 (2026-09-26): Privacy by Default und vollständig.
//   - Vorgabe 90 Tage für NEUE Installationen (schema.sql). Bestand behält seinen Wert — nichts
//     wird still umgeschaltet; steht er auf „aus“ und hat ihn niemand bewusst gespeichert
//     (ip_retention_confirmed), zeigen die Einstellungen einen Hinweis mit Empfehlung.
//   - Nach der Frist zusätzlich: Verlaufsdaten der Seite (hits.engagement) leeren, referrer und
//     page_url auf Herkunft + Pfad kürzen (Query/Fragment können E-Mail-Adressen oder Tokens
//     tragen), Mailing-Empfänger pseudonymisieren (E-Mail, Name und Serienbrief-Felder durch einen
//     Platzhalter ersetzt; die Zeile und damit Öffnungen/Klicks je Mailing bleiben zählbar, aber
//     nicht mehr je E-Mail-Adresse auswertbar), Besucher ohne Treffer löschen. Entwürfe bleiben:
//     pseudonymisiert wird nur ein Empfänger, der versendet ist, Treffer hat oder dessen Mailing
//     archiviert ist (go verschickt selbst nicht; Treffer bzw. Archiv zeigen „in Gebrauch/erledigt“).
//   - Optional („hit_delete_days“, Vorgabe aus): Treffer nach N Tagen ganz löschen — Treffer mit
//     Conversion werden stattdessen anonymisiert (G-9), damit Conversions erhalten bleiben.
// Abgeleitete, grobe Werte (Land, Stadt, Provider/ASN, Browser, Betriebssystem) bleiben.
"use strict";

const ALLOWED_DAYS = ["0", "30", "90", "365"];
const DEFAULT_DAYS = "90";
const ALLOWED_DELETE_DAYS = ["0", "365", "730", "1095"];

// Leert die personenbezogenen Rohdaten eines Treffers (SET-Liste) — und woran man einen Treffer
// erkennt, der noch welche trägt (damit das UPDATE nur echte Änderungen zählt).
const HIT_ANON_SET = `ip = NULL, lat = NULL, lng = NULL,
            gps_lat = NULL, gps_lng = NULL, gps_accuracy_m = NULL, gps_captured_at = NULL,
            client = NULL, user_agent = NULL, engagement = NULL,
            referrer = CASE WHEN referrer ~ '[?#]' THEN regexp_replace(referrer, '[?#].*$', '') ELSE referrer END,
            page_url = CASE WHEN page_url ~ '[?#]' THEN regexp_replace(page_url, '[?#].*$', '') ELSE page_url END`;
const HIT_HAS_RAW = `(ip IS NOT NULL OR lat IS NOT NULL OR lng IS NOT NULL OR gps_lat IS NOT NULL OR gps_lng IS NOT NULL
             OR gps_accuracy_m IS NOT NULL OR gps_captured_at IS NOT NULL OR client IS NOT NULL OR user_agent IS NOT NULL
             OR engagement IS NOT NULL OR referrer ~ '[?#]' OR page_url ~ '[?#]')`;
const HAS_CONVERSION = "EXISTS (SELECT 1 FROM conversions c WHERE c.hit_id = hits.id)";

async function runRetention({ pool, getSetting, log = console }) {
  const days = parseInt(await getSetting("ip_retention_days", DEFAULT_DAYS), 10) || 0;
  const deleteDays = parseInt(await getSetting("hit_delete_days", "0"), 10) || 0;
  const out = { days, hits: 0, visitorsFirst: 0, visitorsLast: 0, recipients: 0, deletedHits: 0, anonymizedHits: 0, deletedVisitors: 0 };
  if (deleteDays) {
    // G-9 (Tiefe-Audit T1): conversions.hit_id hängt per ON DELETE CASCADE am Treffer. Ein Treffer
    // mit Conversion wird deshalb nicht gelöscht, sondern anonymisiert (Rohdaten leer, ohne
    // Besucher-, Empfänger- und Token-Bezug, unabhängig von ip_retention_days) — Träger, Zeitpunkt und grobe Merkmale bleiben, die Conversion zählt weiter
    // in Statistik und Berichten. Alle übrigen alten Treffer werden wie bisher gelöscht.
    const dd = [String(deleteDays)];
    const anon = await pool.query(
      `UPDATE hits SET ${HIT_ANON_SET}, visitor_id = NULL, recipient_id = NULL, token = NULL
        WHERE occurred_at < now() - ($1 || ' days')::interval AND ${HAS_CONVERSION}
          AND (visitor_id IS NOT NULL OR recipient_id IS NOT NULL OR token IS NOT NULL OR ${HIT_HAS_RAW})`,
      dd
    );
    out.anonymizedHits = anon.rowCount || 0;
    const del = await pool.query(`DELETE FROM hits WHERE occurred_at < now() - ($1 || ' days')::interval AND NOT ${HAS_CONVERSION}`, dd);
    out.deletedHits = del.rowCount || 0;
  }
  if (!days) {
    if (out.deletedHits || out.anonymizedHits) {
      log.log(`retention: ${out.deletedHits} Treffer älter als ${deleteDays} Tage gelöscht, ${out.anonymizedHits} mit Conversion anonymisiert`);
    }
    return out;
  }
  const interval = String(days);
  const hits = await pool.query(
    `UPDATE hits SET ${HIT_ANON_SET}
      WHERE occurred_at < now() - ($1 || ' days')::interval
        AND ${HIT_HAS_RAW}`,
    [interval]
  );
  // Erste bzw. letzte IP eines Besuchers gehören zum Zeitpunkt des ersten bzw. letzten Besuchs.
  const visitorsFirst = await pool.query(
    "UPDATE visitors SET first_ip = NULL WHERE first_ip IS NOT NULL AND first_seen < now() - ($1 || ' days')::interval",
    [interval]
  );
  const visitorsLast = await pool.query(
    "UPDATE visitors SET last_ip = NULL WHERE last_ip IS NOT NULL AND last_seen < now() - ($1 || ' days')::interval",
    [interval]
  );
  // Mailing-Empfänger: nach der Frist nicht mehr je E-Mail-Adresse auswertbar. Die Zeile bleibt
  // (Zählungen je Mailing, Token für spät eintreffende Öffnungen), die Person nicht.
  const recipients = await pool.query(
    `UPDATE mailing_recipients
        SET email = 'entfernt-' || id || '@pseudonym.invalid', name = NULL, fields = '{}'::jsonb, pseudonymized_at = now()
      WHERE pseudonymized_at IS NULL AND created_at < now() - ($1 || ' days')::interval
        AND (sent_at IS NOT NULL OR status <> 'draft'
             OR EXISTS (SELECT 1 FROM hits h WHERE h.recipient_id = mailing_recipients.id)
             OR EXISTS (SELECT 1 FROM mailings m WHERE m.id = mailing_recipients.mailing_id AND m.archived_at IS NOT NULL))`,
    [interval]
  );
  const visitorsGone = await pool.query(
    `DELETE FROM visitors v WHERE v.last_seen < now() - ($1 || ' days')::interval
        AND NOT EXISTS (SELECT 1 FROM hits h WHERE h.visitor_id = v.id)`,
    [interval]
  );
  Object.assign(out, {
    hits: hits.rowCount || 0,
    visitorsFirst: visitorsFirst.rowCount || 0,
    visitorsLast: visitorsLast.rowCount || 0,
    recipients: recipients.rowCount || 0,
    deletedVisitors: visitorsGone.rowCount || 0,
  });
  if (out.hits || out.visitorsFirst || out.visitorsLast || out.recipients || out.deletedVisitors || out.deletedHits || out.anonymizedHits) {
    log.log(
      `retention: ${out.hits} Treffer und ${out.visitorsFirst + out.visitorsLast} Besucher-IPs älter als ${days} Tage geleert, ` +
        `${out.recipients} Mailing-Empfänger pseudonymisiert, ${out.deletedVisitors} Besucher ohne Treffer und ${out.deletedHits} Treffer gelöscht, ` +
        `${out.anonymizedHits} Treffer mit Conversion anonymisiert`
    );
  }
  return out;
}

module.exports = { runRetention, ALLOWED_DAYS, DEFAULT_DAYS, ALLOWED_DELETE_DAYS };
