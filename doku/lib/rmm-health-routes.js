// rmm-health-routes.js — GET /api/rmm/fleet-summary und /api/rmm/tab-counts (Ninja-Umbau Welle 2, Paket C).
//
// fleet-summary: die Zahlen hinter dem RMM-Dashboard und dem Kunden-Überblick: Betriebszustand (gesund ·
// Aufmerksamkeit · kritisch · offline), die Zeilen der Karte „Gerätegesundheit" gesamt und — ohne ?customer= — je
// Kunde. Eine Anfrage je Seite; die Auswertung steht in lib/rmm-health.js (30-s-Zwischenspeicher, einmal für alle
// Kunden). „Neu laden" schickt ?frisch=1: neu aufbauen statt aus dem Speicher, aber höchstens alle 5 s.
// tab-counts: die drei Zahlen an den Reitern des Dashboards (Kunden, Geräte, Alarme) — je die Länge der Liste dahinter,
// mit drei kleinen Zählabfragen statt des ganzen Aufbaus (jede RMM-Seite fragt sie).
// Beides braucht rmm.view.
//
//   GET /api/rmm/fleet-summary             alle Kunden, dazu customers[] (nur Kunden mit Agent, dringendste zuerst)
//   GET /api/rmm/fleet-summary?customer=7  ein Kunde
//   GET /api/rmm/fleet-summary?frisch=1    Zwischenspeicher umgehen (gedrosselt)
//   GET /api/rmm/tab-counts                { customers, devices, alerts }
"use strict";

const health = require("./rmm-health");
const { alive } = require("./alive-customer");
const { scopeOf } = require("./rmm-scope");

function register(app, { pool, requirePermission }) {
  app.get("/api/rmm/fleet-summary", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    // Prüfung als eigener, ablehnender Schritt (Bauregel 16): erst die Eingabe, dann irgendeine Abfrage.
    let customerId = null;
    const raw = req.query.customer;
    if (raw !== undefined && raw !== "") {
      if (!/^\d{1,9}$/.test(String(raw)) || Number(raw) < 1) return res.status(400).json({ error: "Ungültiger Kunde." });
      customerId = Number(raw);
    }
    // Kundenkreis: ein fremder Kunde antwortet wie ein unbekannter (vor jeder Abfrage); ohne ?customer=
    // zählen nur sichtbare Kunden (der Zwischenspeicher gilt für alle, geschnitten wird hier).
    const sc = scopeOf(req);
    if (customerId !== null && !sc.has(customerId)) return res.status(404).json({ error: "Kunde nicht gefunden." });
    const data = health.scopeHealth(await health.loadHealth(pool, { fresh: req.query.frisch === "1" }), sc);
    if (customerId !== null && !data.names.has(customerId) && !data.docDevices.has(customerId)) {
      const found = await pool.query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId]);
      if (!found.rows.length) return res.status(404).json({ error: "Kunde nicht gefunden." });
    }
    res.set("Cache-Control", "no-store");
    res.json(health.summaryFor(data, customerId));
  });

  app.get("/api/rmm/tab-counts", async (req, res) => {
    if (!requirePermission(req, res, "rmm.view")) return;
    // Erst hier laden: device-file-routes hängt selbst an lib/rmm-health.
    const { allDevicesBaseSql } = require("../device-file-routes");
    const sc = scopeOf(req);
    const { rows } = await pool.query(
      `SELECT
         -- Kunden: dieselbe Menge wie die Tabelle „Kunden" (Kunden mit irgendeinem Agenten, /api/rmm/overview)
         (SELECT count(*)::int FROM customers c WHERE c.deleted_at IS NULL AND ${sc.sql("c.id")} AND EXISTS (SELECT 1 FROM rmm_agents a WHERE a.customer_id = c.id)) AS customers,
         -- Geräte: alles, was die Tabelle „Geräte" zeigt (Doku-Geräte und Schrankgeräte ohne Doku-Datensatz)
         (SELECT count(*)::int FROM (${allDevicesBaseSql(false)}) b WHERE ${sc.sql("b.customer_id")}) AS devices,
         -- Alarme: offen und bestätigt, wie die Zahl in der Seitenleiste
         (SELECT count(*)::int FROM rmm_alerts WHERE status IN ('open', 'acknowledged') AND ${alive("customer_id", sc)}) AS alerts`);
    res.set("Cache-Control", "no-store");
    res.json(rows[0] || { customers: 0, devices: 0, alerts: 0 });
  });
}

module.exports = { register };
