// Weitere Record-Typen und Benutzer-Geräte-Verknüpfung
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const secretRoutes = require("../secret-routes");
const rateLimit = require("../rate-limit");
const trash = require("../trash");

module.exports = function register(app, deps) {
  const { RECORD_TYPE_REGISTRY, currentUser, customerNameOf, isAdminReq, logAudit, meshClient, meshUsers,
    normName, pool, registerRecordType, requirePermission } = deps;

  registerRecordType(app, {
    table: "it_users",
    urlSegment: "users",
    fields: ["benutzer", "passwort", "email", "geraet", "sonstiges", "linked_general_device_id"],
    encryptedField: "passwort",
    // entityType "user" (attachments.entity_type, audit entity_type, relations a_type/b_type) ist
    // historisch kürzer als der Tabellenname — taggable "it_user" (tag_assignments.entity_type, seit
    // Runde 3 Task 2) folgt dagegen der neueren Konvention "Tabellenname im Singular". Zwei
    // verschiedene Zeichenketten für dieselbe Zeile, beide fest und je an ihrer eigenen Stelle
    // benutzt — keine der beiden ist ein Tippfehler.
    entityType: "user",
    entityLabel: "Benutzer",
    nameField: "benutzer",
    secret: true,
    taggable: "it_user",
  });

  // Retroactive bulk version of autoLinkGeneralDevice — a "Geräte automatisch verknüpfen" button on
  // the Benutzer-Tab runs this once over every already-existing, still-unlinked user (e.g. the 34
  // users a Windows-Server-Import's Excel/Re-Scan sibling created before this feature existed, or
  // any manually-typed "Gerät" text that happens to now match a device documented afterwards).
  // Same exact/unambiguous-substring matching rule, never overrides an existing link.
  app.post("/api/customers/:id/users/auto-link-devices", async (req, res) => {
    const customerName = await customerNameOf(req.params.id);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const devicesRes = await pool.query(`SELECT id, name FROM general_devices WHERE customer_id = $1`, [req.params.id]);
    const devices = devicesRes.rows;
    const usersRes = await pool.query(
      `SELECT id, geraet FROM it_users WHERE customer_id = $1 AND (linked_general_device_id IS NULL OR linked_general_device_id = '') AND geraet <> ''`,
      [req.params.id]
    );
    let linked = 0;
    for (const u of usersRes.rows) {
      const target = normName(u.geraet);
      if (!target) continue;
      let match = devices.find((d) => normName(d.name) === target);
      if (!match) {
        const candidates = devices.filter((d) => {
          const dn = normName(d.name);
          return dn && (target.includes(dn) || dn.includes(target));
        });
        if (candidates.length === 1) match = candidates[0];
      }
      if (!match) continue;
      await pool.query(`UPDATE it_users SET linked_general_device_id = $1 WHERE id = $2`, [String(match.id), u.id]);
      linked++;
    }
    if (linked > 0) {
      await logAudit(pool, {
        customerId: req.params.id,
        customerName,
        entityType: "user",
        entityName: customerName,
        action: "updated",
        detail: `Automatische Geräte-Verknüpfung: ${linked} Benutzer verknüpft`,
        actor: currentUser(req),
      });
    }
    res.json({ linked, checked: usersRes.rows.length });
  });

  // Zugänge (Migration 021, Spezifikation 2026-09-22-doku-runde3 §4.2). Den früheren eigenen
  // Datensatztyp `providers` gibt es nicht mehr: ein Provider ist ein Zugang der Kategorie
  // "provider", mit `kundennummer` als eigenem Feld. Die Routen /api/customers/:id/providers und
  // /api/providers/:id sind damit weg (404) — der Alias im Excel-Import unten bleibt.
  registerRecordType(app, {
    table: "access_credentials",
    urlSegment: "access-credentials",
    fields: ["anwendung", "portal", "benutzer", "passwort", "bemerkung", "rotation_interval_days", "kategorie", "kundennummer"],
    encryptedField: "passwort",
    entityType: "access_credential",
    entityLabel: "Zugang",
    nameField: "anwendung",
    secret: true,
    numberFields: ["rotation_interval_days"],
    enumFields: ["kategorie"],
    rotationTracking: true,
    taggable: "access_credential",
  });

  registerRecordType(app, {
    table: "licenses",
    urlSegment: "licenses",
    fields: ["produkt", "lizenz", "ablaufdatum", "sonstiges", "installiert_auf", "bemerkung_user_passwort"],
    dateFields: ["ablaufdatum"],
    encryptedField: "bemerkung_user_passwort",
    entityType: "license",
    entityLabel: "Lizenz",
    nameField: "produkt",
    secret: true,
    taggable: "license",
  });

  // Passwort-Einzelabruf + Passwort-Historie (secret-routes.js) — erst hier, weil die Routen je
  // geheimem Datensatztyp aus der jetzt gefüllten RECORD_TYPE_REGISTRY entstehen.
  const secretRouteInfo = secretRoutes.register(app, { pool, requirePermission, logAudit, currentUser, registry: RECORD_TYPE_REGISTRY, rateLimit });

  // Offboarding: Techniker scheidet aus, Kunde kündigt (Paket rmm-p1-offboarding, offboarding-routes.js).
  // Braucht die Geheimnis-Arten aus secret-routes (welcher Datensatz wurde aufgedeckt) — deshalb hier.
  require("../offboarding-routes").register(app, {
    pool, isAdminReq, logAudit, currentUser, mesh: meshClient, meshUsers,
    secretKinds: secretRouteInfo.kinds,
    fetchUsers: () => require("../lib/settings-users").fetchUsers(),
    fetchExternal: require("../offboarding-routes").externalFetcher(),
    // Kreis des Übergabeziels (A4): Regeln gehen nur an ein beschränktes Konto, wenn sie ganz in dessen Kreis liegen.
    ownerSession: () => (deps.scopes ? require("../lib/owner-scope").shared(deps.scopes).session() : null),
  });

  // Papierkorb-Routen (Migration 021, Spezifikation Runde 3 §4.2): einmal registriert, nachdem alle
  // fünf registerRecordType()-Aufrufe RECORD_TYPE_REGISTRY gefüllt haben — die relationType-Zuordnung
  // (a_type/b_type-Wert aus relations, z. B. access_credentials→"credential") lebt in trash.js selbst
  // und wird hier nur je Tabelle angehängt.
  trash.registerTrashRoutes(app, {
    pool,
    logAudit,
    currentUser,
    registry: RECORD_TYPE_REGISTRY.map((rt) => ({
      table: rt.table,
      entityType: rt.entityType,
      entityLabel: rt.entityLabel,
      nameField: rt.nameField,
      taggable: rt.taggable,
      relationType: trash.RELATION_TYPE_BY_TABLE[rt.table] || null,
    })),
  });

};
