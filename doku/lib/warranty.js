// Garantie als Fristart (Paket P17 fristen). Quelle ist `general_devices.warranty_until` (Migration
// 032): ein TEXT-Datum je Gerät, bisher nur in der Geräteliste angezeigt und als „Garantie
// abgelaufen“ unter „Probleme“ gezählt — nie als Frist mit Vorlauf. Jetzt läuft sie wie Lizenzen und
// Asset-Ablauffelder durch dieselbe Zusammenstellung (assets-routes.js collectAblaufItems): Ablauf-
// Ansicht #/datenpflege/fristen, Fristen-Erinnerungen (lib/deadline-reminder.js, Fristart
// 'warranty', Vorgabe 90/30 Tage), Wochen-Digest, Attention und die Fristen-Route.
//
// UNTERGRENZE. Zeilen mit Garantieende bis 30 Tage in der Vergangenheit zählen noch (die Frist ist
// gerade erst verstrichen und eine Rückfrage beim Hersteller ist ggf. noch möglich); ältere nicht.
// Ohne diese Grenze stünde jedes Altgerät mit längst abgelaufener Garantie dauerhaft als
// „überfällig“ in der Liste, in der Attention Queue und im ersten Erinnerungslauf nach dem Ausrollen.
//
// Datenschutz: nur Gerätename und Kunde, nie Seriennummer, IP oder Zugangsdaten.
"use strict";

const { safeDateSql } = require("./field-validate");
const assets = require("../assets");

const KIND = "warranty";
const FIELD_KEY = "warranty_until";
const BACK_DAYS = 30;

// `days` Tage nach vorn, BACK_DAYS zurück. `customerId` optional (lokale Kunden-ID), `activeOnly`
// schließt zusätzlich inaktive Kunden aus (nur der Erinnerungstakt). Der Papierkorb ist immer
// ausgeschlossen. safeDateSql: ein Freitext-Altwert (`31.12.2026`, `unbekannt`) fällt still heraus,
// statt den Cast scheitern zu lassen und die Ablaufansicht aller Kunden mitzureißen.
async function expiringWarranties(pool, { days = 90, customerId, activeOnly } = {}) {
  const params = [days, BACK_DAYS];
  let filter = "";
  if (customerId) {
    params.push(customerId);
    filter = ` AND gd.customer_id = $${params.length}`;
  }
  const date = safeDateSql("gd.warranty_until");
  const { rows } = await pool.query(
    `SELECT gd.id, gd.name, gd.customer_id, c.name AS customer_name, to_char(${date}, 'YYYY-MM-DD') AS warranty_until
       FROM general_devices gd JOIN customers c ON c.id = gd.customer_id
      WHERE ${date} <= (now() + ($1 || ' days')::interval)::date
        AND ${date} >= (now() - ($2 || ' days')::interval)::date
        AND c.deleted_at IS NULL${activeOnly ? " AND c.active" : ""}${filter}
      ORDER BY warranty_until ASC, gd.name ASC`,
    params
  );
  return rows;
}

// Dieselbe Zeilenform wie die übrigen Quellen in collectAblaufItems.
function toAblaufItem(row, today) {
  const daysLeft = assets.daysUntil(row.warranty_until, today);
  return {
    kind: KIND,
    id: row.id,
    fieldKey: FIELD_KEY,
    typeId: null,
    customerId: row.customer_id,
    customer: row.customer_name,
    typeName: "Garantie",
    icon: "shield",
    title: row.name || "(ohne Name)",
    field: "Garantie bis",
    date: row.warranty_until,
    daysLeft,
    word: assets.expiryWord(daysLeft),
    level: assets.expiryLevel(daysLeft),
    url: `/kunden/${row.customer_id}/geraete/${row.id}`,
  };
}

module.exports = { KIND, FIELD_KEY, BACK_DAYS, expiringWarranties, toAblaufItem };
