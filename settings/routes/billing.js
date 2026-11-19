// Exportvorlagen der Abrechnung — Verwaltung für Admins (Reiter „Abrechnung"). Modell: lib/billing.js.
//
// Einbindung durch server.js:
//   app.use("/api/billing", require("./routes/billing")({ db, requireAdmin, audit, push }));
//
//   GET    /                    → { templates, kinds, csvColumns, placeholders, defaults }
//   POST   /                    { name, kind, config, secret? }            → 201 { template }
//   PUT    /:id                 { name, kind, config, active, secret?, clearSecret? } → { template }
//   DELETE /:id                                                               → 204
//   POST   /:id/default                                                       → { template }
//   GET    /:id/sample          Beispieldatei (DATEV/CSV) mit fiktiven Daten
//   POST   /:id/test            Verbindung testen (nur API-Arten, siehe lib/billing-push.js)
"use strict";
const express = require("express");
const secrets = require("../lib/secrets");
const BT = require("../lib/billing");
const F = require("@emha/stack-core/billing-formats");

module.exports = function billingRouter({ db, requireAdmin, audit, push = null }) {
  BT.ensureBillingSchema(db);
  const router = express.Router();
  router.use(requireAdmin);
  const actor = (req) => (req.user && req.user.username) || "(unbekannt)";
  const log = (req, entry) => {
    try {
      audit(req, entry);
    } catch {
      /* Protokoll darf nie eine Änderung verhindern */
    }
  };
  const bad = (res, errors) => res.status(400).json({ error: "Bitte die markierten Felder prüfen.", fields: errors });
  // Wie beim Mail-Konnektor: ohne Schlüssel oder mit unlesbaren Altwerten keine neuen Geheimnisse
  // (sie lägen sonst unter einem vermutlich falschen Schlüssel).
  function secretBlocked(res) {
    if (!secrets.keyAvailable()) {
      res.status(503).json({ error: "SETTINGS_ENCRYPTION_KEY fehlt auf dem Server — der API-Schlüssel kann nicht gespeichert werden." });
      return true;
    }
    if (secrets.selfTest(db).inventory.unreadable > 0) {
      res.status(409).json({ code: "key-mismatch", error: "Gespeicherte Geheimnisse lassen sich mit dem aktuellen Schlüssel nicht entschlüsseln. Bitte zuerst unter E-Mail → „Verschlüsselung der Geheimnisse“ klären." });
      return true;
    }
    return false;
  }
  const loggable = (t) => (t ? { name: t.name, art: t.kind, aktiv: t.active, standard: t.isDefault, konfiguration: t.config, schluessel: t.hasSecret ? "(gesetzt)" : null } : null);

  router.get("/", (req, res) => {
    res.json({ templates: BT.list(db), kinds: F.KINDS, csvColumns: F.CSV_COLUMNS, placeholders: F.PLACEHOLDERS, defaults: F.DEFAULTS });
  });

  router.post("/", (req, res) => {
    const v = BT.validate(req.body);
    if (v.errors) return bad(res, v.errors);
    if (v.value.secret && secretBlocked(res)) return undefined;
    const t = BT.create(db, v.value, actor(req));
    log(req, { action: "billing.template.create", target: `Exportvorlage „${t.name}"`, after: loggable(t) });
    res.status(201).json({ template: t });
  });

  router.put("/:id", (req, res) => {
    const before = BT.get(db, req.params.id);
    if (!before) return res.status(404).json({ error: "Vorlage nicht gefunden." });
    const v = BT.validate(req.body, before);
    if (v.errors) return bad(res, v.errors);
    if (v.value.secret && secretBlocked(res)) return undefined;
    const { template, secretDropped } = BT.update(db, before.id, v.value, actor(req));
    log(req, { action: "billing.template.update", target: `Exportvorlage „${template.name}"`, before: loggable(before), after: { ...loggable(template), ...(secretDropped ? { schluesselVerworfen: true } : {}) } });
    res.json({ template, secretDropped });
  });

  router.delete("/:id", (req, res) => {
    const before = BT.get(db, req.params.id);
    if (!before) return res.status(404).json({ error: "Vorlage nicht gefunden." });
    BT.remove(db, before.id);
    log(req, { action: "billing.template.delete", target: `Exportvorlage „${before.name}"`, before: loggable(before) });
    res.status(204).end();
  });

  router.post("/:id/default", (req, res) => {
    const before = BT.get(db, req.params.id);
    if (!before) return res.status(404).json({ error: "Vorlage nicht gefunden." });
    const t = BT.setDefault(db, before.id);
    log(req, { action: "billing.template.default", target: `Exportvorlage „${t.name}"`, after: { standard: true } });
    res.json({ template: t });
  });

  router.get("/:id/sample", (req, res) => {
    const t = BT.get(db, req.params.id);
    if (!t) return res.status(404).json({ error: "Vorlage nicht gefunden." });
    if (!["datev_csv", "csv"].includes(t.kind)) return res.status(400).json({ error: "Eine Beispieldatei gibt es für DATEV und CSV." });
    const cfg = F.normalizeConfig(t.kind, t.config);
    if (cfg.errors) return res.status(400).json({ error: "Die Vorlage ist unvollständig.", fields: cfg.errors });
    const file = F.renderFile(t.kind, F.document(F.sampleSnapshot(), cfg.value), cfg.value);
    if (file.error) return res.status(400).json({ error: file.error });
    const name = `Beispiel_${file.name}`;
    res.setHeader("Content-Type", file.type);
    res.setHeader("Content-Disposition", `attachment; filename="${name.replace(/[^\w.-]/g, "_")}"`);
    res.send(file.body);
  });

  router.post("/:id/test", async (req, res) => {
    const t = BT.get(db, req.params.id);
    if (!t) return res.status(404).json({ error: "Vorlage nicht gefunden." });
    if (!push || !(F.KINDS[t.kind] || {}).push) return res.status(400).json({ error: "Verbindung testen gibt es nur für lexoffice und sevDesk." });
    const r = await push.test(t);
    BT.recordCheck(db, t.id, r.ok, r.error);
    log(req, { action: "billing.template.test", target: `Exportvorlage „${t.name}"`, after: { ok: r.ok, demo: !!r.demo, fehler: r.error || null } });
    res.json({ ...r, template: BT.get(db, t.id) });
  });

  return router;
};
