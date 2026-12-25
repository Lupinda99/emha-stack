// Kunden: Liste, Anlage, Risiken, Anbindung, Übernahme, Papierkorb
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const fieldValidate = require("../lib/field-validate");
const secretHistory = require("../lib/secret-history");
const auditRedact = require("../lib/audit-redact");
const rmmMonitor = require("../rmm/rmm-monitor");
const attachmentsRoutes = require("../attachments-routes");
const centralCustomers = require("../central-customers");
const trash = require("../trash");
const { createCentralPermission } = require("../lib/central-permission");
const { scopeOf, unrestricted } = require("../lib/rmm-scope");
const rateLimit = require("../rate-limit");

// 409 bei Namenskonflikt (Kundenstamm): `existing` nennt den vorhandenen Kunden und der Text sagt „existiert
// bereits“ — für Konten mit Kundenbeschränkung beides nicht (Review doku Nr. 4): der Kunde kann außerhalb
// ihres Kreises liegen, und „existiert bereits“ wäre die Auskunft über einen geratenen Namen. Sie bekommen
// eine neutrale Absage; dazu zählt namenLimit() ihre Namensänderungen und Anlagen je Stunde.
const NAME_UNAVAILABLE = "Der Name ist nicht verfügbar.";
const NAME_CHANGES_PER_HOUR = 10;
function conflictBody(req, err) {
  return unrestricted(scopeOf(req), "namenskonflikt") ? { error: err.message, existing: err.existing } : { error: NAME_UNAVAILABLE };
}
// true = über der Grenze (nur Beschränkte; Unbeschränkte zählen nicht). Erst NACH der Rechteprüfung aufrufen.
function namenLimit(req, currentUser) {
  // Fehlt req.scope (Riegel nicht eingehängt), gilt das Konto als beschränkt: im Zweifel bremsen.
  return !(req.scope && unrestricted(req.scope, "namenskonflikt"))
    && rateLimit.limitedWindow(`kundenname:${currentUser(req)}`, NAME_CHANGES_PER_HOUR, 3600000);
}
const NAME_LIMIT_BODY = { error: "Zu viele Namensänderungen in kurzer Zeit. Versuch es später erneut oder melde dich bei der Verwaltung." };

module.exports = function register(app, deps) {
  const { SERVICE_READY, CUSTOMERS_URL, CustomersUnavailableError, UPLOAD_DIR, currentUser,
    deleteAttachmentsFor, hasPermission, isAdminReq, logAudit, pool, requirePermission, sync } = deps;
  // Kunden anlegen/umbenennen wirkt zentral im ganzen Stack — dafür gelten die Rechte des Kundenstamms,
  // nicht nur doku.write (Audit C9; wie der Kunden-Starter, lib/starter-run.js).
  const centralPermission = createCentralPermission(deps);
  const denyCentral = (res, permission) => res.status(403).json({
    error: "Dafür fehlt das Recht.", permission,
    permissionLabel: deps.stackPerms && typeof deps.stackPerms.labelOf === "function" ? deps.stackPerms.labelOf(permission) : permission,
  });

  // --- Customers ---

  // Spalten des Kundenstamm-Caches (Auftrag Punkt 1): central_id/number/active reisen ab hier mit
  // jeder Kundenzeile mit, damit die Oberfläche die Nummer zeigen, "Im Kundenstamm öffnen" verlinken
  // und zentral inaktive Kunden mit dem Wort "inaktiv" kennzeichnen kann (nie nur per Farbe).
  const CUSTOMER_COLUMNS = "id, name, notes, created_at, central_id, number, active";

  app.get("/api/customers", async (req, res) => {
    // Vor jeder Kundenliste (Design 2026-09-21): holt nach, wenn der letzte Abgleich älter als 30 s
    // ist. Ein Fehler dabei wird von der Bibliothek selbst geschluckt — der Cache bleibt stehen.
    if (SERVICE_READY) await sync.ensureFresh();
    const { rows } = await pool.query(
      `SELECT c.id, c.name, c.notes, c.created_at, c.central_id, c.number, c.active, count(r.id)::int AS rack_count
     FROM customers c LEFT JOIN racks r ON r.customer_id = c.id
     WHERE c.deleted_at IS NULL AND ${req.scope.sql("c.id")}
     GROUP BY c.id ORDER BY c.name`
    );
    res.json({ customers: rows });
  });

  app.post("/api/customers", async (req, res) => {
    const name = (req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "Name fehlt" });
    const notes = String(req.body.notes || "").trim();
    // Ops-Console 2026-09-22, Auftrag Punkt 1: der frühere rein lokale Rückfall ist weg. Er legte
    // ohne Kundenstamm-Anbindung stillschweigend Kunden an, die es im Kundenstamm nie gab —
    // genau die Dubletten, die der Abgleich hinterher nicht auflösen kann. Ohne Kundenstamm gibt es
    // in doku keinen neuen Kunden mehr, sondern eine klare Ansage.
    if (!SERVICE_READY) {
      return res.status(503).json({
        error: "Kundenstamm nicht konfiguriert — neue Kunden werden im Kundenstamm angelegt und hier angebunden.",
      });
    }
    if (!(await centralPermission(req, "customers.anlegen"))) return denyCentral(res, "customers.anlegen");
    if (namenLimit(req, currentUser)) return res.status(429).json(NAME_LIMIT_BODY);
    let local;
    try {
      // Anlegen geht IMMER zuerst zentral; erst wenn das gelingt, entsteht die lokale Zeile.
      local = await sync.create({ name, actor: currentUser(req) });
    } catch (err) {
      if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
      if (err.status === 409) return res.status(409).json(conflictBody(req, err));
      throw err;
    }
    // notes ist ein rein lokales Feld (der Kundenstamm kennt es nicht) — nach dem zentralen Anlegen
    // separat gesetzt, nie zusammen mit dem zentral gelieferten Namen überschrieben.
    if (notes) await pool.query(`UPDATE customers SET notes = $1 WHERE id = $2`, [notes, local.id]);
    const { rows } = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [local.id]);
    const customer = rows[0];
    await logAudit(pool, { customerId: customer.id, customerName: customer.name, entityType: "customer", entityName: customer.name, action: "created", actor: currentUser(req) });
    res.status(201).json({ customer });
  });

  // Risiken und letzte Aktivität je Kunde (Auftrag Punkt 1: „Risiken und letzte Aktivität zuerst,
  // dann Bestand"). Eigene Route statt einer Erweiterung von GET /api/customers: die Kundenliste
  // soll sofort da sein, die Risikozeile darf nachwachsen. Sie liefert nur Zahlen und Zeitpunkte —
  // kein Gerätename, kein Feldwert, kein Geheimnis.
  app.get("/api/customer-risks", async (req, res) => {
    // Agenten ohne Gerät zählen nur mit rmm.view mit – wie der Reiter Geräte (computeTabCounts, includeAlarme), sonst
    // nennte die Liste wieder eine andere Zahl als der Reiter (Schlussreview W3). Ohne das Recht fehlen auch die Zahlen zu Agenten
    // und Alarmen (null, nicht 0): am Kunden selbst liefert sie der Server dann ebenso wenig.
    const withAgents = typeof hasPermission === "function" ? hasPermission(req, "rmm.view") : true;
    const { rows } = await pool.query(
      `SELECT c.id,
            (SELECT count(*)::int FROM rmm_agents a
              WHERE a.customer_id = c.id AND a.status <> 'revoked')                                  AS agents_total,
            (SELECT count(*)::int FROM rmm_agents a
              WHERE a.customer_id = c.id AND a.status <> 'revoked'
                AND (COALESCE(CASE WHEN a.service_mode THEN a.last_heartbeat_at ELSE a.last_seen_at END, a.last_seen_at)
                       < now() - interval '1 hour' OR a.last_seen_at IS NULL))                       AS agents_offline,
            -- Dieselbe Zahl wie am Reiter Geräte (customer-tab-counts.js, dieselben Bedingungen): Doku-Geräte, Schrankgeräte
            -- ohne Doku-Datensatz und Agenten ohne Gerät (nicht gesperrt/abgemeldet). Sonst steht bei einem Kunden mit nur
            -- Schrankgeräten „keine Geräte“, und die Liste nennt 32, der Reiter 34. Die Agenten daneben (agents_total) zählen
            -- ALLE Agenten, auch die an einem Doku-Gerät – daher die Aufteilung „N Geräte · M Agenten“ im Zellentext.
            (SELECT count(*)::int FROM general_devices g WHERE g.customer_id = c.id)
              + (SELECT count(*)::int FROM devices d JOIN racks r ON r.id = d.rack_id
                  WHERE r.customer_id = c.id AND NOT d.planned
                    AND NOT EXISTS (SELECT 1 FROM general_devices gd2 WHERE gd2.customer_id = c.id AND gd2.linked_device_id = d.id::text))
              ${withAgents ? `+ (SELECT count(*)::int FROM rmm_agents a2
                  WHERE a2.customer_id = c.id AND a2.general_device_id IS NULL AND a2.status NOT IN ('revoked', 'disabled'))` : ""}
                                                                                                     AS devices_total,
            (SELECT count(*)::int FROM rmm_alerts al
              WHERE al.customer_id = c.id AND al.status IN ('open','acknowledged'))                  AS open_alerts,
            (SELECT count(*)::int FROM rmm_sync_suggestions s
              WHERE s.customer_id = c.id AND s.status = 'pending')                                   AS pending_suggestions,
            (SELECT count(*)::int FROM licenses l
              WHERE l.customer_id = c.id
                AND ${fieldValidate.safeDateSql("l.ablaufdatum")} <= (now() + interval '30 days')::date) AS expiring_licenses,
            (SELECT count(*)::int FROM access_credentials ac
              WHERE ac.customer_id = c.id AND ac.rotation_interval_days IS NOT NULL
                AND (COALESCE(ac.last_rotated_at, ac.created_at)::date
                       + (ac.rotation_interval_days || ' days')::interval)::date
                      <= (now() + interval '30 days')::date)                                         AS credentials_due,
            (SELECT max(al2.created_at) FROM audit_log al2 WHERE al2.customer_id = c.id)             AS last_activity_at,
            c.merged_into_central_id IS NOT NULL                                                     AS merge_pending
       FROM customers c WHERE c.deleted_at IS NULL AND ${req.scope.sql("c.id")}`
    );
    res.json({
      risks: rows.map((r) => ({
        id: r.id,
        agentsTotal: withAgents ? r.agents_total : null,
        devicesTotal: r.devices_total,
        agentsOffline: withAgents ? r.agents_offline : null,
        openAlerts: withAgents ? r.open_alerts : null,
        pendingSuggestions: r.pending_suggestions,
        expiring: r.expiring_licenses + r.credentials_due,
        mergePending: r.merge_pending,
        lastActivityAt: r.last_activity_at ? new Date(r.last_activity_at).toISOString() : null,
      })),
    });
  });

  // „Kunde anbinden" (Auftrag Punkt 1): die Auswahl kommt aus dem Kundenstamm, nicht aus einem
  // Namensfeld. Der Kundenstamm-Cache dieser App enthält nach jedem Pull ohnehin jeden aktiven
  // zentralen Kunden — diese Route frischt ihn auf und liefert die Auswahlliste mitsamt der
  // Information, ob in doku zu diesem Kunden schon etwas dokumentiert ist.
  app.get("/api/customers/anbindbar", async (req, res) => {
    if (!SERVICE_READY) {
      return res.status(503).json({ error: "Kundenstamm nicht konfiguriert." });
    }
    try {
      await sync.ensureFresh();
    } catch {
      // Ein fehlgeschlagener Abgleich ist kein Grund, die Auswahl zu verweigern — der Cache steht.
    }
    const { rows } = await pool.query(
      `SELECT c.id, c.name, c.number, c.central_id, c.active,
            (SELECT count(*)::int FROM general_devices g WHERE g.customer_id = c.id) AS device_count,
            (SELECT count(*)::int FROM racks r WHERE r.customer_id = c.id) AS rack_count
       FROM customers c
      WHERE c.deleted_at IS NULL AND c.central_id IS NOT NULL
      ORDER BY c.name`
    );
    res.json({ customers: rows });
  });

  // Eine zentrale Kunden-ID auf die lokale Zeile abbilden — die Auflösung hinter der
  // Deep-Link-Konvention `?customer=<uuid>` (Vertrag Punkt 4). Bewusst eine eigene, kleine Route:
  // die Oberfläche braucht sie beim allerersten Rendern, bevor sie irgendeine Liste geladen hat.
  app.get("/api/customers/by-central/:centralId", async (req, res) => {
    const localId = await centralCustomers.findLocalId(pool, req.params.centralId);
    if (!localId) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const { rows } = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [localId]);
    res.json({ customer: rows[0] });
  });

  // Den ausgewählten Kunden wirklich anbinden: frischt den Abgleich auf und liefert die lokale
  // Zeile. Legt selbst nichts Zentrales an — „Neuen Kunden im Kundenstamm anlegen" führt in den
  // Kundenstamm, nicht in ein zweites Anlageformular hier.
  app.post("/api/customers/anbinden", async (req, res) => {
    if (!requirePermission(req, res, "doku.write")) return;
    if (!SERVICE_READY) {
      return res.status(503).json({ error: "Kundenstamm nicht konfiguriert." });
    }
    const centralId = String(req.body?.centralId || "").trim();
    if (!centralId) return res.status(400).json({ error: "Kunde fehlt" });
    try {
      await sync.pull();
    } catch (err) {
      return res.status(503).json({ error: `Kundenstamm nicht erreichbar: ${err.message}` });
    }
    const localId = await centralCustomers.findLocalId(pool, centralId);
    if (!localId) return res.status(404).json({ error: "Dieser Kunde steht im Kundenstamm nicht (mehr) bereit." });
    const { rows } = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [localId]);
    await logAudit(pool, {
      customerId: localId,
      customerName: rows[0].name,
      entityType: "customer",
      entityName: rows[0].name,
      action: "updated",
      detail: "Aus dem Kundenstamm angebunden",
      actor: currentUser(req),
    });
    res.status(201).json({ customer: rows[0] });
  });

  // --- Abgleich: Merge-Befunde aus dem Kundenstamm (Migration 019, Architektur Z4) ----------------
  //
  // Führt der Kundenstamm zwei Kunden zusammen, bleiben dokus Datensätze beim Quellkunden stehen
  // (`refs: []`, siehe createCustomerSync oben). Die drei Routen hier machen daraus eine bewusste
  // Handlung mit Vorschau statt eines Automatismus: ansehen, zählen, bestätigen, übernehmen.

  // Tabellen, die beim Übernehmen NICHT stumpf umgehängt werden.
  // - audit_log: für die App-Rolle append-only (Migration 008) — ein UPDATE endete mit
  //   "permission denied" und risse die ganze Transaktion mit. Der Verlauf gehört ohnehin zum
  //   Zeitpunkt, an dem er entstand, und trägt den Kundennamen als Text mit.
  // - tags: UNIQUE (customer_id, lower(name)) — gleichnamige Tags auf beiden Seiten kollidierten.
  //   Sie werden weiter unten eigens behandelt.
  const TAKEOVER_SKIP_TABLES = new Set(["customers", "audit_log", "tags"]);

  // Welche Tabellen überhaupt ein customer_id tragen, wird zur Laufzeit aus dem Katalog gelesen
  // statt hier als Liste gepflegt: eine vergessene Tabelle wäre ein Kunde, dessen Datensätze nach
  // der Übernahme unsichtbar beim inaktiven Quellkunden liegen bleiben.
  async function takeoverTables(db) {
    const { rows } = await db.query(
      `SELECT c.table_name FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public' AND c.column_name = 'customer_id'
      ORDER BY c.table_name`
    );
    return rows.map((r) => r.table_name).filter((t) => !TAKEOVER_SKIP_TABLES.has(t));
  }

  // --- Umschlüsselung bei der Übernahme (Review 1, Befund A1 — P1) --------------------------------
  //
  // Die AES-GCM-AAD jedes verschlüsselten Feldes ist `table:field:customerId` (crypto-fields.js).
  // Ein reines `UPDATE … SET customer_id = <ziel>` ändert damit den Schlüsselkontext, ohne das
  // Chiffrat anzufassen: jedes Passwort des Quellkunden wäre danach **dauerhaft** nicht mehr
  // entschlüsselbar. Die Umschlüsselung selbst steht in central-customers.js (dort ohne Datenbank
  // mit echten Chiffraten prüfbar); hier steht nur, WELCHE Spalten betroffen sind — dafür braucht
  // es die RECORD_TYPE_REGISTRY, die es nur in dieser Datei gibt.
  //
  // DIE eine Stelle, an der diese Datei sagt, welche Spalten AAD-gebunden verschlüsselt sind
  // (Review 2, Befund D4). Beide Verwender in server.js — die Stichprobe des Startselbsttests
  // (`encryptionSelfTest`) und die Umschlüsselung bei der Übernahme — rufen genau diese Funktion.
  // Vorher waren es zwei handgepflegte Listen, und sie wichen bereits ab: `wlans` fehlte in der
  // Stichprobe. Eine künftige neue verschlüsselte Spalte gehört ausschließlich in
  // `ENCRYPTED_SPECIAL_COLUMNS` (central-customers.js) bzw. in die RECORD_TYPE_REGISTRY.
  //
  // Lazy als Funktion und nicht als Modulkonstante: RECORD_TYPE_REGISTRY wird erst weiter unten von
  // den registerRecordType()-Aufrufen gefüllt; zur Ladezeit wäre die Liste leer.
  function takeoverEncryptedColumns() {
    return centralCustomers.encryptedColumnsFor(deps.RECORD_TYPE_REGISTRY);
  }

  async function takeoverPreview(db, sourceId, targetId) {
    const tables = await takeoverTables(db);
    const counts = [];
    let total = 0;
    for (const table of tables) {
      // Der Tabellenname stammt aus dem Systemkatalog, nie aus der Anfrage; der Kunde bleibt
      // Platzhalter.
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM "${table}" WHERE customer_id = $1`, [sourceId]);
      if (rows[0].n > 0) {
        counts.push({ table, n: rows[0].n });
        total += rows[0].n;
      }
    }
    const { rows: tagRows } = await db.query(`SELECT count(*)::int AS n FROM tags WHERE customer_id = $1`, [sourceId]);
    if (tagRows[0].n > 0) {
      counts.push({ table: "tags", n: tagRows[0].n });
      total += tagRows[0].n;
    }
    // wlans hängt am Standort, nicht am Kunden — sie zieht mit um, taucht aber in keiner
    // customer_id-Tabelle auf und fehlte deshalb in der Zählung.
    const { rows: wlanRows } = await db.query(
      `SELECT count(*)::int AS n FROM wlans w JOIN locations l ON l.id = w.location_id WHERE l.customer_id = $1`,
      [sourceId]
    );
    if (wlanRows[0].n > 0) {
      counts.push({ table: "wlans", n: wlanRows[0].n });
      total += wlanRows[0].n;
    }
    const encrypted = await centralCustomers.countEncryptedForTakeover(db, takeoverEncryptedColumns(), sourceId);
    // Frühere Passwort-Fassungen werden mit umgeschlüsselt (lib/secret-history.js) — in der
    // Vorschau als eigene Zeile, damit die Zahl der angefassten Chiffrate stimmt.
    const { rows: histRows } = await db.query(`SELECT count(*)::int AS n FROM secret_history WHERE customer_id = $1`, [sourceId]);
    if (histRows[0].n > 0) {
      encrypted.perColumn.push({ column: "secret_history.value_enc", n: histRows[0].n });
      encrypted.total += histRows[0].n;
    }
    return { tables, counts, total, encrypted };
  }

  app.get("/api/customers/merge-befunde", async (req, res) => {
    const data = await centralCustomers.buildReconcile(pool);
    res.json(data);
  });

  app.get("/api/customers/:id/uebernahme-vorschau", async (req, res) => {
    if (!isAdminReq(req)) return res.status(403).json({ error: "Dafür fehlt das Recht." });
    const sourceId = Number(req.params.id);
    const targetId = Number(req.query.target);
    if (!Number.isInteger(sourceId) || !Number.isInteger(targetId) || sourceId === targetId) {
      return res.status(400).json({ error: "Quelle und Ziel müssen zwei verschiedene Kunden sein." });
    }
    const { rows } = await pool.query(
      `SELECT id, name FROM customers WHERE id = ANY($1::int[]) AND deleted_at IS NULL`,
      [[sourceId, targetId]]
    );
    if (rows.length !== 2) return res.status(404).json({ error: "Kunde nicht gefunden" });
    // Demo-Kunden (Marke von seed-demo.js, lib/demo-customers.js) nie übernehmen oder als Ziel nehmen:
    // erfundene Agenten, Alarme und Fristen dürften sonst an einem echten Kunden landen — oder echte
    // Daten an einem Kunden, den Check-Lauf und Benachrichtigungen überspringen.
    if ((await require("../lib/demo-customers").among(pool, [sourceId, targetId])).size) {
      return res.status(409).json({ error: "Demo-Kunden lassen sich weder übernehmen noch als Ziel einer Übernahme wählen." });
    }
    const source = rows.find((r) => r.id === sourceId);
    const target = rows.find((r) => r.id === targetId);
    const { counts, total, encrypted } = await takeoverPreview(pool, sourceId, targetId);
    res.json({ source, target, counts, total, encrypted });
  });

  app.post("/api/customers/:id/uebernehmen", async (req, res) => {
    if (!isAdminReq(req)) return res.status(403).json({ error: "Dafür fehlt das Recht." });
    const sourceId = Number(req.params.id);
    const targetId = Number(req.body?.targetId);
    if (!Number.isInteger(sourceId) || !Number.isInteger(targetId) || sourceId === targetId) {
      return res.status(400).json({ error: "Quelle und Ziel müssen zwei verschiedene Kunden sein." });
    }
    const { rows } = await pool.query(
      `SELECT id, name FROM customers WHERE id = ANY($1::int[]) AND deleted_at IS NULL`,
      [[sourceId, targetId]]
    );
    if (rows.length !== 2) return res.status(404).json({ error: "Kunde nicht gefunden" });
    // Demo-Kunden (Marke von seed-demo.js, lib/demo-customers.js) nie übernehmen oder als Ziel nehmen:
    // erfundene Agenten, Alarme und Fristen dürften sonst an einem echten Kunden landen — oder echte
    // Daten an einem Kunden, den Check-Lauf und Benachrichtigungen überspringen.
    if ((await require("../lib/demo-customers").among(pool, [sourceId, targetId])).size) {
      return res.status(409).json({ error: "Demo-Kunden lassen sich weder übernehmen noch als Ziel einer Übernahme wählen." });
    }
    const source = rows.find((r) => r.id === sourceId);
    const target = rows.find((r) => r.id === targetId);
    // Bestätigung mit dem Objekt selbst (Sicherheitsbericht 4, Punkt 4): der Name des QUELLkunden
    // muss abgetippt werden. Ein Klick allein reicht für eine Handlung nicht, die Kundendaten
    // dauerhaft einem anderen Kunden zuordnet.
    if (String(req.body?.confirm || "").trim() !== source.name) {
      return res.status(400).json({ error: `Zum Bestätigen den Namen "${source.name}" genau so eintippen.` });
    }

    const client = await pool.connect();
    let moved = 0;
    let rekeyed = 0;
    let rekeyFailed = false;
    try {
      await client.query("BEGIN");
      // ZUERST umschlüsseln (Review 1, Befund A1): die AAD jedes Chiffrats enthält die Kunden-ID.
      // Solange die Zeilen noch am Quellkunden hängen, sind sie auffindbar; danach nicht mehr.
      rekeyed = await centralCustomers.rekeyEncryptedForTakeover(client, takeoverEncryptedColumns(), sourceId, targetId);
      // Papierkorb-Einträge ebenso, sonst hätte ein später wiederhergestellter Datensatz ein
      // unlesbares Passwort (trash.js, Kopfkommentar „KUNDENÜBERNAHME").
      const trashRekey = await centralCustomers.rekeyTrashForTakeover(client, takeoverEncryptedColumns(), sourceId, targetId);
      rekeyed += trashRekey.rekeyed;
      // Passwort-Historie (Migration 036) ebenso: ihre AAD hängt am Kunden. Die customer_id selbst
      // hängt takeoverTables() weiter unten generisch um.
      const historyRekey = await secretHistory.rekeyForTakeover(client, sourceId, targetId);
      rekeyed += historyRekey.rekeyed;
      // Zwei Kollisionen sind vorher aufzulösen, sonst bricht die ganze Übernahme an einem
      // partiellen UNIQUE-Index ab (Migration 014 bzw. 007):
      // 1. documents (customer_id, slug): gleicher Dokumentname bei beiden Kunden. Der Quellname
      //    bekommt ein Suffix, damit kein Dokument verloren geht oder überschrieben wird.
      await client.query(
        `UPDATE documents d SET slug = d.slug || '-' || $1::text
        WHERE d.customer_id = $1 AND d.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM documents t
                       WHERE t.customer_id = $2 AND t.deleted_at IS NULL AND t.slug = d.slug)`,
        [sourceId, targetId]
      );
      // 2. rmm_sync_field_rules kundenweit: die Regel des ZIELkunden gilt weiter, die der Quelle
      //    entfällt — eine Übernahme darf die Einstellungen des Ziels nicht überschreiben.
      await client.query(
        `DELETE FROM rmm_sync_field_rules s
        WHERE s.customer_id = $1 AND s.general_device_id IS NULL
          AND EXISTS (SELECT 1 FROM rmm_sync_field_rules t
                       WHERE t.customer_id = $2 AND t.general_device_id IS NULL AND t.field_name = s.field_name)`,
        [sourceId, targetId]
      );
      // 3. rmm_health_customer_daily (customer_id, day): abgeleitete Tageswerte des Gesundheitsscores
      //    (Migration 065). Der Verlauf der Quelle entfällt — beide Kunden hätten für denselben Tag
      //    eine Zeile; der nächste Tageslauf rechnet den zusammengeführten Kunden neu.
      await client.query(`DELETE FROM rmm_health_customer_daily WHERE customer_id = $1`, [sourceId]);
      const tables = await takeoverTables(client);
      for (const table of tables) {
        const r = await client.query(`UPDATE "${table}" SET customer_id = $1 WHERE customer_id = $2`, [targetId, sourceId]);
        moved += r.rowCount || 0;
      }
      // Tags: gleichnamige Tags beim Ziel weiterverwenden (die Zuordnungen hängen am Tag, nicht am
      // Kunden), nur die übrigen umhängen. Ohne das schlüge UNIQUE (customer_id, lower(name)) zu.
      await client.query(
        `UPDATE tag_assignments ta SET tag_id = tgt.id
         FROM tags src JOIN tags tgt ON tgt.customer_id = $1 AND lower(tgt.name) = lower(src.name)
        WHERE src.customer_id = $2 AND ta.tag_id = src.id
          AND NOT EXISTS (SELECT 1 FROM tag_assignments x
                           WHERE x.tag_id = tgt.id AND x.entity_type = ta.entity_type AND x.entity_id = ta.entity_id)`,
        [targetId, sourceId]
      );
      // Was jetzt noch auf einen Quell-Tag zeigt, wäre eine Dublette beim Ziel — die Zuordnung gibt
      // es dort schon.
      await client.query(
        `DELETE FROM tag_assignments ta USING tags src
        WHERE src.customer_id = $1 AND ta.tag_id = src.id
          AND EXISTS (SELECT 1 FROM tags tgt WHERE tgt.customer_id = $2 AND lower(tgt.name) = lower(src.name))`,
        [sourceId, targetId]
      );
      await client.query(
        `DELETE FROM tags src WHERE src.customer_id = $1
         AND EXISTS (SELECT 1 FROM tags tgt WHERE tgt.customer_id = $2 AND lower(tgt.name) = lower(src.name))`,
        [sourceId, targetId]
      );
      const tagRes = await client.query(`UPDATE tags SET customer_id = $1 WHERE customer_id = $2`, [targetId, sourceId]);
      moved += tagRes.rowCount || 0;
      // Kabelnummern: nummeriert nur die Quelle, zählt ihr Zähler beim Ziel weiter. Doppelte Nummern bleiben stehen – sie kleben so an den Kabeln.
      await client.query(`UPDATE customers t SET cable_no_next = s.cable_no_next FROM customers s WHERE t.id = $1 AND s.id = $2 AND t.cable_no_next IS NULL`, [targetId, sourceId]);
      // Die Quellzeile bleibt stehen (kein DELETE bei echten Kundendaten) — nur inaktiv und mit
      // frischem Zeitstempel. GET /api/internal/reconcile meldet sie ab jetzt nicht mehr, weil sie
      // keine Datensätze mehr trägt.
      await client.query(`UPDATE customers SET active = false, merge_seen_at = now() WHERE id = $1`, [sourceId]);
      await client.query("COMMIT");
      // Geräte haben jetzt einen anderen Kunden: Gerätefreigaben für Konten mit Kundenbeschränkung sofort
      // neu bewerten, nicht erst im minütlichen Lauf (Fernsteuerung, Review kke-fern Befund 4).
      require("../lib/remote-scope").kick();
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
      rekeyFailed = err.rekeyFailed === true;
      console.error("Übernahme fehlgeschlagen:", err.message);
      // Eine fehlgeschlagene Umschlüsselung ist kein Serverfehler, sondern ein Befund über die
      // Daten — sie gehört dem Menschen im Klartext gesagt, samt betroffener Spalte.
      await logAudit(pool, {
        customerId: sourceId,
        customerName: source.name,
        entityType: "customer",
        entityName: source.name,
        action: "denied",
        detail: `Übernahme nach "${target.name}" (#${targetId}) abgebrochen: ${err.message}`,
        actor: currentUser(req),
        result: "error",
      }).catch(() => {});
      return res.status(rekeyFailed ? 409 : 500).json({
        error: rekeyFailed ? err.message : "Übernahme fehlgeschlagen — es wurde nichts verändert.",
      });
    }
    client.release();

    await logAudit(pool, {
      customerId: targetId,
      customerName: target.name,
      entityType: "customer",
      entityName: target.name,
      action: "updated",
      detail:
        `Datensätze von "${source.name}" (#${sourceId}) übernommen: ${moved} Zeilen, ` +
        `${rekeyed} verschlüsselte Felder umgeschlüsselt`,
      actor: currentUser(req),
    });
    res.json({ moved, rekeyed, source, target });
  });

  app.get("/api/customers/:id", async (req, res) => {
    const customerRes = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1 AND deleted_at IS NULL`, [
      req.params.id,
    ]);
    if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
    // Schrankliste inkl. used_u (Spec Runde 3 §5.4) — eine Abfrage, die auch rack-db.test.js prüft.
    const racks = await deps.racksForCustomer(req.params.id);
    const locationsRes = await pool.query(
      `SELECT l.id, l.name, l.notes, l.street, l.zip, l.city, l.access_notes, l.workplaces, l.created_at, count(r.id)::int AS rack_count
     FROM locations l LEFT JOIN racks r ON r.location_id = l.id
     WHERE l.customer_id = $1 GROUP BY l.id ORDER BY l.name`,
      [req.params.id]
    );
    // Räume (2026-12-20): die Schrankliste gruppiert danach.
    const rooms = await deps.roomsForCustomer(req.params.id);
    res.json({ customer: customerRes.rows[0], racks, rooms, locations: locationsRes.rows });
  });

  app.patch("/api/customers/:id", async (req, res) => {
    const name = (req.body.name || "").trim();
    if (!name) return res.status(400).json({ error: "Name fehlt" });
    const notes = String(req.body.notes || "").trim();
    const before = await pool.query(`SELECT name FROM customers WHERE id = $1`, [req.params.id]);
    if (before.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const renamed = before.rows[0].name !== name;
    if (SERVICE_READY && renamed && !(await centralPermission(req, "customers.bearbeiten"))) return denyCentral(res, "customers.bearbeiten");
    if (SERVICE_READY && renamed && namenLimit(req, currentUser)) return res.status(429).json(NAME_LIMIT_BODY);
    if (SERVICE_READY) {
      try {
        // Nur bei einer echten Namensänderung geht ein Aufruf zum Kundenstamm raus (gleiches Muster
        // wie tickets/server.js) — reines Notizen-Bearbeiten bleibt so unabhängig vom Dienst.
        if (renamed) await sync.rename(req.params.id, name, currentUser(req));
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        if (err.status === 409) return res.status(409).json(conflictBody(req, err));
        throw err;
      }
      await pool.query(`UPDATE customers SET notes = $1 WHERE id = $2`, [notes, req.params.id]);
    } else {
      await pool.query(`UPDATE customers SET name = $1, notes = $2 WHERE id = $3`, [name, notes, req.params.id]);
    }
    const { rows } = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [req.params.id]);
    const customer = rows[0];
    await logAudit(pool, {
      customerId: customer.id,
      customerName: customer.name,
      entityType: "customer",
      entityName: customer.name,
      action: "updated",
      detail: renamed ? `Umbenannt von "${before.rows[0].name}"` : "",
      actor: currentUser(req),
    });
    res.json({ customer });
  });

  // The one truly irreversible, catastrophic action in doku (wipes a customer's entire IT
  // documentation — racks, devices, credentials, access credentials, licenses — in one shot with no
  // recovery path), so it's the one delete restricted to admins; every other delete here stays open
  // to any staff member since it's individually recoverable and already fully audit-logged.
  // Seit A5 (Kap. 34) wird hier nur markiert. Alles bleibt in der Datenbank, verschwindet aber aus
  // jeder Liste und jedem Detail; ein Admin holt den Kunden 30 Tage lang zurück. Danach räumt
  // purgeDeletedCustomers() endgültig auf — inklusive der Anhänge auf der Platte.
  const CUSTOMER_PURGE_DAYS = 30;
  app.delete("/api/customers/:id", async (req, res) => {
    if (!isAdminReq(req)) return res.status(403).json({ error: "Nur Admins können einen Kunden löschen." });
    if (SERVICE_READY) {
      try {
        // Deaktiviert zentral (Soft-Delete im Kundenstamm) und setzt die lokale Zeile auf inaktiv —
        // dokus EIGENER Papierkorb (deleted_at, unten) bleibt zusätzlich bestehen, siehe Auftrag.
        await sync.remove(req.params.id, currentUser(req));
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        throw err;
      }
    }
    const { rows } = await pool.query(
      `UPDATE customers SET deleted_at = now(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL RETURNING id, name`,
      [req.params.id, currentUser(req)]
    );
    if (rows.length === 0) return res.status(204).end();
    // Offene Alarme dieses Kunden schließen (Zusatzauftrag 2026-09-21, "Bopp taucht im RMM weiterhin
    // auf"): loadSnapshots() (rmm-monitor.js) meldet Geräte gelöschter Kunden nicht mehr, also
    // entstehen ab jetzt keine neuen Alarme — bestehende offene/bestätigte/unterdrückte bleiben ohne
    // diesen Schritt aber stehen, weil runChecks() sie nur schließt, wenn es das Gerät noch
    // auswertet. Ein einziger Verlaufseintrag für alle geschlossenen Alarme, nicht je Alarm einer.
    const closedAlerts = await pool.query(
      `UPDATE rmm_alerts SET status = 'resolved', resolved_at = now(), resolved_by = 'system-customer-deleted'
      WHERE customer_id = $1 AND status IN ('open', 'acknowledged', 'suppressed') RETURNING id`,
      [rows[0].id]
    );
    // Gruppen-Mitglieder liegen 60 s im Speicher (rmm-monitor.js). Eine kundenübergreifende Gruppe
    // ist nach dem Löschen weiter abrufbar (sie gehört keinem Kunden) und hätte die Geräte dieses
    // Kunden sonst noch eine Minute lang mitgeführt — genau das, was hier nicht mehr passieren soll.
    rmmMonitor.invalidateGroupCache();
    await logAudit(pool, {
      customerId: rows[0].id,
      customerName: rows[0].name,
      entityType: "customer",
      entityName: rows[0].name,
      action: "deleted",
      detail:
        `In den Papierkorb — ${CUSTOMER_PURGE_DAYS} Tage wiederherstellbar` +
        (closedAlerts.rows.length > 0 ? `; ${closedAlerts.rows.length} offene(r) RMM-Alarm(e) geschlossen` : ""),
      actor: currentUser(req),
    });
    res.status(204).end();
  });

  app.get("/api/customers-deleted", async (req, res) => {
    if (!isAdminReq(req)) return res.status(403).json({ error: "Nur für Admins." });
    const { rows } = await pool.query(
      `SELECT id, name, deleted_at, deleted_by,
            (deleted_at + ($1 || ' days')::interval) AS purge_at,
            (SELECT count(*)::int FROM general_devices g WHERE g.customer_id = c.id) AS device_count
       FROM customers c WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC`,
      [String(CUSTOMER_PURGE_DAYS)]
    );
    res.json({ items: rows });
  });

  app.post("/api/customers/:id/restore", async (req, res) => {
    if (!isAdminReq(req)) return res.status(403).json({ error: "Nur Admins können einen Kunden wiederherstellen." });
    const { rows } = await pool.query(
      `UPDATE customers SET deleted_at = NULL, deleted_by = '' WHERE id = $1 AND deleted_at IS NOT NULL RETURNING id, name, central_id`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Nicht im Papierkorb." });
    const restored = rows[0];
    // Gegenstück zum Löschen: ohne das blieben die Geräte des Kunden bis zu 60 s aus den
    // Gruppen-Mitgliedern verschwunden, obwohl er wieder da ist.
    rmmMonitor.invalidateGroupCache();
    // Ein Kunde, der schon vor der Kundenstamm-Anbindung im Papierkorb lag, hat noch keine
    // central_id (die Adoption laesst geloeschte Zeilen aus) — jetzt nachholen, dann reaktivieren.
    if (SERVICE_READY && !restored.central_id) {
      try {
        await sync.adopt();
        const { rows: again } = await pool.query(`SELECT central_id FROM customers WHERE id = $1`, [restored.id]);
        restored.central_id = again[0] && again[0].central_id;
      } catch (err) {
        console.warn(`doku: Uebernahme in den Kundenstamm beim Wiederherstellen fehlgeschlagen (Kunde ${restored.id}):`, err.message);
      }
    }
    if (SERVICE_READY && restored.central_id) {
      try {
        // Die Client-Bibliothek kennt kein "reaktivieren" (nur create/rename/remove) — direkter
        // Aufruf über central-customers.js. Best-effort: dokus eigener Papierkorb bleibt die
        // verlässliche Quelle für diese Aktion, ein nicht erreichbarer Kundenstamm darf das lokale
        // Wiederherstellen nicht verhindern (siehe central-customers.js für die bekannte Grenze:
        // ein zentral bereits gelöschter Kunde bleibt dort trotzdem gelöscht).
        await centralCustomers.reactivateCentral({ baseUrl: CUSTOMERS_URL, centralId: restored.central_id, actor: currentUser(req) });
        await pool.query(`UPDATE customers SET active = true WHERE id = $1`, [restored.id]);
      } catch (err) {
        console.warn(`doku: Reaktivierung im Kundenstamm fehlgeschlagen (Kunde ${restored.id}):`, err.message);
      }
    }
    await logAudit(pool, { customerId: restored.id, customerName: restored.name, entityType: "customer", entityName: restored.name,
      action: "restored", detail: "Aus dem Papierkorb zurückgeholt", actor: currentUser(req) });
    const { rows: full } = await pool.query(`SELECT ${CUSTOMER_COLUMNS} FROM customers WHERE id = $1`, [restored.id]);
    res.json({ customer: full[0] });
  });

  // Endgültig: erst die Anhänge (kein FK, sonst Leichen auf der Platte — der alte Löschpfad hatte
  // genau das gelernt), dann der Kunde per CASCADE. Läuft aus dem Aufräumjob.
  async function purgeDeletedCustomers() {
    const due = await pool.query(
      `SELECT id, name, central_id FROM customers WHERE deleted_at IS NOT NULL AND deleted_at < now() - ($1 || ' days')::interval`,
      [String(CUSTOMER_PURGE_DAYS)]
    );
    for (const c of due.rows) {
      await purgeCustomerFiles(c.id);

      // Paket H1: zentrales Protokoll schwärzen — vormerken, solange die zentrale Kennung noch da ist.
      const redactQueued = await auditRedact.queue(pool, c.central_id).catch((err) => {
        console.error("Schwärzung vormerken:", err.message);
        return false;
      });
      await pool.query(`DELETE FROM customers WHERE id = $1`, [c.id]);
      await logAudit(pool, { customerId: null, customerName: c.name, entityType: "customer", entityName: c.name,
        action: "purged", detail: `Endgültig entfernt, ${CUSTOMER_PURGE_DAYS} Tage nach dem Löschen${redactQueued ? "; Details im zentralen Protokoll werden geschwärzt" : ""}`, actor: "system" });
    }
    if (due.rows.length) await auditRedact.flush(pool).catch((err) => console.error("Schwärzung melden:", err.message));
    return due.rows.length;
  }

  // Anhänge und Papierkorb-Dateien eines Kunden — auch beim zentralen Purge (server.js, Audit E1).
  async function purgeCustomerFiles(customerId) {
    // Anhänge haben keinen Fremdschlüssel: CASCADE ließe Zeile und Datei liegen (Review Runde 1).
    const racks = await pool.query(`SELECT id FROM racks WHERE customer_id = $1`, [customerId]);
    for (const r of racks.rows) {
      const devices = await pool.query(`SELECT id FROM devices WHERE rack_id = $1`, [r.id]);
      for (const d of devices.rows) await deleteAttachmentsFor("device", d.id);
      await deleteAttachmentsFor("rack", r.id);
    }
    for (const rt of deps.RECORD_TYPE_REGISTRY) {
      const rows = await pool.query(`SELECT id FROM ${rt.table} WHERE customer_id = $1`, [customerId]);
      for (const row of rows.rows) await deleteAttachmentsFor(rt.entityType, row.id);
    }
    const docs = await pool.query(`SELECT id FROM documents WHERE customer_id = $1`, [customerId]);
    for (const d of docs.rows) await deleteAttachmentsFor("document", d.id);
    const purgeAssets = await pool.query(`SELECT id FROM assets WHERE customer_id = $1`, [customerId]);
    for (const a of purgeAssets.rows) await deleteAttachmentsFor("asset", a.id);

    // Anhang-DATEIEN, die nur noch im Papierkorb hängen (record_trash.payload, trash.moveToTrash):
    // record_trash verschwindet per CASCADE, die Dateien auf der Platte nicht (Task 3).
    const trashRows = await pool.query(`SELECT payload FROM record_trash WHERE customer_id = $1`, [customerId]);
    for (const tr of trashRows.rows) {
      // Auch die Anhänge der Rack-Geräte eines gelöschten Schranks (payload.children).
      for (const filename of trash.payloadAttachmentFiles(tr.payload)) {
        attachmentsRoutes.unlinkAttachmentFile(UPLOAD_DIR, filename);
      }
    }
  }

  // "Jetzt endgültig aufräumen" — für Admins, die nicht bis zum nächsten Stundenlauf warten wollen,
  // und für Tests. Entfernt nur, was die 30 Tage bereits hinter sich hat.
  app.post("/api/customers-deleted/purge", async (req, res) => {
    if (!isAdminReq(req)) return res.status(403).json({ error: "Nur für Admins." });
    res.json({ purged: await purgeDeletedCustomers() });
  });



  return { CUSTOMER_COLUMNS, purgeDeletedCustomers, purgeCustomerFiles, takeoverEncryptedColumns };
};
