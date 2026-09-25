// Aufbewahrung personenbezogener Rohdaten (Einstellung „ip_retention_days", Standard 0 = aus).
// Tiefe-Runde 2026-09-26 (Audit A6): vorher wurden nur hits.ip/lat/lng geleert — die IP stand
// aber weiter in visitors.first_ip/last_ip, GPS-Koordinaten in hits.gps_*, und die Geräte-
// Merkmale aus dem Browser (Bildschirm, Zeitzone, Sprachen … — ein Fingerabdruck) in hits.client,
// der rohe User-Agent in hits.user_agent.
// Jetzt wird alles davon geleert, sobald es älter als die Frist ist. Abgeleitete, grobe Werte
// (Land, Stadt, Provider/ASN, Browser, Betriebssystem) bleiben für die Auswertung erhalten.
"use strict";

const ALLOWED_DAYS = ["0", "30", "90", "365"];

async function runRetention({ pool, getSetting, log = console }) {
  const days = parseInt(await getSetting("ip_retention_days", "0"), 10);
  if (!days) return { days: 0, hits: 0, visitorsFirst: 0, visitorsLast: 0 };
  const interval = String(days);
  const hits = await pool.query(
    `UPDATE hits SET ip = NULL, lat = NULL, lng = NULL,
            gps_lat = NULL, gps_lng = NULL, gps_accuracy_m = NULL, gps_captured_at = NULL,
            client = NULL, user_agent = NULL
      WHERE occurred_at < now() - ($1 || ' days')::interval
        AND (ip IS NOT NULL OR lat IS NOT NULL OR lng IS NOT NULL OR gps_lat IS NOT NULL OR gps_lng IS NOT NULL
             OR gps_accuracy_m IS NOT NULL OR gps_captured_at IS NOT NULL OR client IS NOT NULL OR user_agent IS NOT NULL)`,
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
  const out = { days, hits: hits.rowCount || 0, visitorsFirst: visitorsFirst.rowCount || 0, visitorsLast: visitorsLast.rowCount || 0 };
  if (out.hits || out.visitorsFirst || out.visitorsLast) {
    log.log(`retention: ${out.hits} Treffer und ${out.visitorsFirst + out.visitorsLast} Besucher-IPs älter als ${days} Tage geleert`);
  }
  return out;
}

module.exports = { runRetention, ALLOWED_DAYS };
