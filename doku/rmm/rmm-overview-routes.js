"use strict";
// Lesende APIs für die Reiter Patching, Software und Aktivitäten (Gerät, Kunde, RMM gesamt) und die
// Karte „Ausgeführte Aktionen". Alle Routen brauchen rmm.view und nehmen dieselben Filter:
//   customerId  optional, nur dieser Kunde
//   device      optional, nur mit customerId; Schlüssel wie in der Route #/kunden/:id/geraete/:dev
//               (Zahl = Doku-Gerät, a<id> bzw. agent-<id> = Agent ohne Doku-Gerät, r<id> = Schrankgerät)
//   limit/offset  Seiten (limit höchstens 200)
//
//   GET /api/rmm/patching         Windows-Updates je Gerät × Update (Status, Freigabe, Hinweis)
//   GET /api/rmm/software         Programme je Gerät bzw. je Programm zusammengefasst; ?program= Geräte dazu
//   GET /api/rmm/activity         Aktivitäten (Befehle, Alarme, Updates, Änderungen, Fernsteuerung)
//   GET /api/rmm/actions-summary  Zähler der Karte „Ausgeführte Aktionen"
//
// Warum /api/rmm/patching und nicht /api/rmm/patches: unter dem Namen liefert patch-routes.js seit
// der Tiefe-Runde die Update-Übersicht der Seite Windows Update (je Update, nicht je Gerät); sie
// bleibt unverändert.
//
// Änderungen (audit_log) im Verlauf: der Doku-Verlauf verlangt heute kein eigenes Recht (jeder mit
// Zugang darf ihn lesen). Damit sich das später an EINER Stelle ändern lässt, fragt die Route
// canViewHistory(req): false → die Art „changes" fehlt in „all" und liefert 403, wenn sie
// ausdrücklich verlangt wird.
const params = require("../lib/rmm-overview-params");
const data = require("../lib/rmm-overview-data");
const { scopeOf } = require("../lib/rmm-scope");

// Welches Recht jede Route verlangt. Rechte wie heute 1:1: der Softwarebestand mit Schwachstellen
// (installierte Programme je Gerät, verwundbare Versionen) verlangt an den älteren Routen
// (/api/rmm/software-inventory, /api/rmm/vulnerabilities, software-routes.js) rmm.software.read — ein
// Lesender mit nur rmm.view sieht ihn auch hier nicht. Der Rest ist wie beauftragt rmm.view.
const RIGHTS = { patching: "rmm.view", software: "rmm.software.read", activity: "rmm.view", summary: "rmm.view" };

function register(app, { pool, requirePermission, canViewHistory = () => true, rights = {} }) {
  const need = { ...RIGHTS, ...rights };
  // Prüfen → Bereich auflösen → laden. `parse` liefert { value } oder { error }; `run` bekommt
  // (scope, value) und antwortet mit dem Ergebnis.
  function route(name, path, parse, run) {
    app.get(path, async (req, res) => {
      if (!requirePermission(req, res, need[name])) return;
      const q = parse(req.query);
      if (q.error) return res.status(400).json({ error: q.error });
      // Kundenkreis: der Bereich trägt req.scope; jede Abfrage darunter filtert damit (fremder Kunde = leer,
      // fremdes Gerät = 404 wie ein unbekanntes).
      const resolved = await data.resolveScope(pool, q.value, scopeOf(req));
      if (resolved.notFound) return res.status(404).json({ error: "Gerät nicht gefunden." });
      res.set("Cache-Control", "no-store");
      await run(req, res, resolved.scope, q.value);
    });
  }

  route("patching", "/api/rmm/patching", params.parsePatchQuery, async (req, res, scope, q) => {
    res.json(await data.loadPatches(pool, scope, q));
  });

  route("software", "/api/rmm/software", params.parseSoftwareQuery, async (req, res, scope, q) => {
    res.json(await data.loadSoftware(pool, scope, q));
  });

  route("activity", "/api/rmm/activity", params.parseActivityQuery, async (req, res, scope, q) => {
    const mayChanges = canViewHistory(req) === true;
    if (q.kind === "changes" && !mayChanges) return res.status(403).json({ error: "Dafür fehlt das Recht." });
    res.json(await data.loadActivity(pool, scope, q, { canChanges: mayChanges }));
  });

  route("summary", "/api/rmm/actions-summary", params.parseSummaryQuery, async (req, res, scope, q) => {
    res.json(await data.loadActionsSummary(pool, scope, q));
  });
}

module.exports = { register, RIGHTS };
