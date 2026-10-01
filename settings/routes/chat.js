// Chat-Kanäle (Teams, Slack, Mattermost, generisch) — Verwaltung für Admins. Modell: lib/chat.js.
//
// Einbindung durch server.js:
//   app.use("/api/chat", require("./routes/chat")({ db, requireAdmin, audit, chat, customers }));
//
// Alle Routen nur für Administratoren (Proxy-Geheimnis + frische Authentik-Auskunft, siehe server.js).
// Die Adresse eines Kanals wird nie ausgeliefert: `url` ist { set, hint (nur Host), readable }.
//
//   GET    /                          → { channels, kinds, events, defaults, keyAvailable, limits }
//   GET    /customers                 → { customers: [{ id, name, number }], error }  (für den Kundenfilter)
//   PUT    /defaults                  { ereignis: true|false }                  → { defaults }
//   POST   /channels                  { name, kind, url, events[], customers[] } → 201 { channel }
//   PUT    /channels/:id              { name, kind?, url?, events[], customers[] } → { channel }
//   DELETE /channels/:id                                                         → 204
//   POST   /channels/:id/test         Testnachricht (ein Versuch)               → { ok, error?, channel }
//   POST   /channels/:id/activate     „Erneut aktivieren“ (setzt die Fehlerserie zurück) → { channel }
//   POST   /channels/:id/deactivate                                              → { channel }
"use strict";
const express = require("express");
const secrets = require("../lib/secrets");
const C = require("../lib/chat");

module.exports = function chatRouter({ db, requireAdmin, audit, chat, customers }) {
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
  // Wie beim Mail-Konnektor und bei den Exportvorlagen: ohne Schlüssel oder mit unlesbaren Altwerten
  // keine neue Adresse (sie läge sonst unter einem vermutlich falschen Schlüssel).
  function keyBlocked(res) {
    if (!secrets.keyAvailable()) {
      res.status(503).json({ error: "SETTINGS_ENCRYPTION_KEY fehlt auf dem Server — die Adresse kann nicht gespeichert werden." });
      return true;
    }
    if (secrets.selfTest(db).inventory.unreadable > 0) {
      res.status(409).json({ code: "key-mismatch", error: "Gespeicherte Geheimnisse lassen sich mit dem aktuellen Schlüssel nicht entschlüsseln. Bitte zuerst unter E-Mail → „Verschlüsselung der Geheimnisse“ klären." });
      return true;
    }
    return false;
  }
  // Fürs Protokoll: nie die Adresse, nur der Host.
  const loggable = (c) => (c ? { name: c.name, art: c.kind, host: c.url.hint, ereignisse: c.events, kunden: c.customers.map((x) => x.name || x.id), aktiv: c.active, zustand: c.state } : null);
  const target = (c) => `Chat-Kanal „${c.name}“`;
  const notFound = (res) => res.status(404).json({ error: "Kanal nicht gefunden." });

  router.get("/", (req, res) => {
    res.json({
      channels: chat.list(),
      kinds: Object.entries(C.KINDS).map(([kind, v]) => ({ kind, label: v.label })),
      events: chat.selectableEvents(),
      defaults: chat.defaults(),
      keyAvailable: secrets.keyAvailable(),
      limits: { name: C.NAME_MAX, customers: C.CUSTOMERS_MAX },
    });
  });

  // Kundenliste für den Filter: ohne gelöschte und zusammengeführte Kunden. Ein Ausfall des Kundenstamms
  // ist kein Fehlerstatus, sondern ein Hinweis im Formular (die Kanäle selbst brauchen ihn nicht).
  router.get("/customers", async (req, res) => {
    const r = await customers.list();
    if (r.status !== 200) return res.json({ customers: [], error: (r.data && r.data.error) || "Kundenstamm nicht erreichbar." });
    const list = (r.data.customers || [])
      .filter((c) => c && c.id && !c.deletedAt && !c.mergedInto)
      .map((c) => ({ id: String(c.id), name: c.name || "", number: c.number || "" }))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
    res.json({ customers: list, error: null });
  });

  router.put("/defaults", (req, res) => {
    const v = C.validateDefaults(req.body);
    if (v.errors) return bad(res, v.errors);
    const before = chat.defaults();
    chat.setDefaults(v.value, actor(req));
    log(req, { action: "chat.defaults", target: "Vorgaben für Chat-Kanäle", before: Object.fromEntries(Object.keys(v.value).map((k) => [k, before[k]])), after: v.value });
    res.json({ defaults: chat.defaults() });
  });

  router.post("/channels", (req, res) => {
    const v = C.validateChannel(req.body);
    if (v.errors) return bad(res, v.errors);
    if (keyBlocked(res)) return undefined;
    const channel = chat.create(v.value, actor(req));
    log(req, { action: "chat.channel.create", target: target(channel), after: loggable(channel) });
    res.status(201).json({ channel });
  });

  router.put("/channels/:id", (req, res) => {
    const before = chat.get(req.params.id);
    if (!before) return notFound(res);
    const v = C.validateChannel(req.body, { existing: before });
    if (v.errors) return bad(res, v.errors);
    if (v.value.url && keyBlocked(res)) return undefined;
    const channel = chat.update(before.id, v.value);
    log(req, { action: "chat.channel.update", target: target(channel), before: loggable(before), after: { ...loggable(channel), ...(v.value.url ? { adresseGeaendert: true } : {}) } });
    res.json({ channel });
  });

  router.delete("/channels/:id", (req, res) => {
    const before = chat.get(req.params.id);
    if (!before) return notFound(res);
    chat.remove(before.id);
    log(req, { action: "chat.channel.delete", target: target(before), before: loggable(before) });
    res.status(204).end();
  });

  router.post("/channels/:id/test", async (req, res) => {
    const r = await chat.sendTest(req.params.id);
    if (!r) return notFound(res);
    log(req, { action: "chat.channel.test", target: target(r.channel), after: { ok: r.ok, fehler: r.ok ? null : r.error, host: r.channel.url.hint } });
    res.json(r);
  });

  router.post("/channels/:id/activate", (req, res) => {
    const before = chat.get(req.params.id);
    if (!before) return notFound(res);
    const channel = chat.setActive(before.id, true);
    log(req, { action: "chat.channel.activate", target: target(channel), before: { zustand: before.state, fehler: before.lastError }, after: { zustand: channel.state } });
    res.json({ channel });
  });

  router.post("/channels/:id/deactivate", (req, res) => {
    const before = chat.get(req.params.id);
    if (!before) return notFound(res);
    const channel = chat.setActive(before.id, false);
    log(req, { action: "chat.channel.deactivate", target: target(channel), before: { zustand: before.state }, after: { zustand: channel.state } });
    res.json({ channel });
  });

  return router;
};
