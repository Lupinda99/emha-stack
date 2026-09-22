// Papierkorb (Migration 021, Spezifikation 2026-09-22-doku-runde3 §4.2 "Papierkorb").
//
// Die fünf flachen Datensatztypen (general_devices, it_users, access_credentials, licenses, vlans)
// haben KEINE deleted_at-Spalte — die vielen Abfragen in server.js müssten sie sonst alle filtern,
// und eine vergessene Stelle zeigte gelöschte Daten wieder an. Stattdessen zieht `DELETE
// /api/<segment>/:id` die Zeile samt Tag-Zuweisungen, relations-Kanten (bei Geräten zusätzlich
// device_relations-Kanten) und Anhang-Metadaten in eine eigene Ablage (record_trash), löscht sie
// aus der Haupttabelle und stellt sie auf Zuruf wieder her — mit derselben id.
//
// Tabellenwissen (Namensfeld, relations-Typname, Tag-Kategorie, hängende Verweisspalten) lebt
// bewusst HIER und nicht beim Aufrufer: der Payload (siehe payload-Form unten) trägt nur, was pro
// Zeile unterschiedlich ist (die Spaltenwerte, die Tag-ids, die Kanten, die Anhang-Zeilen) — alles,
// was aus dem Tabellennamen folgt, wird beim Wiederherstellen aus derselben festen Zuordnung neu
// abgeleitet, nie aus dem Payload selbst gelesen. Das hält den Payload klein und macht eine
// kaputte/alte Payload-Form harmlos nachvollziehbar (Tabellenname bleibt die einzige Quelle der
// Wahrheit für die Struktur).
//
// KEINE UNIQUE-Beschränkung auf (table_name, record_id) (Migration 021, Review Runde 1, Befund
// kritisch 1): eine id kann nach dem Löschen neu vergeben und dann selbst wieder gelöscht werden —
// zwei Papierkorbeinträge für dieselbe (table_name, record_id) sind dann beide echt. Ein
// ON-CONFLICT-Überschreiben hätte den älteren, ursprünglichen Datensatz unwiederbringlich verloren.
// `moveToTrash` ist deshalb ein einfaches INSERT, nie ein Upsert.
//
// Was NICHT wiederhergestellt wird (general_devices): rmm_checks, rmm_check_state, rmm_alerts,
// sync_suggestions und die Agent-Zuordnung (rmm_agents/rmm_agent_credentials) hängen per
// Fremdschlüssel am Gerät (teils ON DELETE CASCADE, teils SET NULL) und verschwinden beim Löschen
// automatisch mit — beim Wiederherstellen kommen sie bewusst NICHT zurück (ein Agent muss sich neu
// zuordnen, Checks/Alerts fangen frisch an). Das steht kurz auch im Restore-Audit des Geräts.
//
// KUNDENÜBERNAHME (Review Runde 3, Befund I2): `payload.row` trägt das Chiffrat der gelöschten
// Zeile — und dessen AAD ist an den QUELLkunden gebunden (fieldAad(tabelle, feld, kunde) in
// crypto-fields.js). Die Umschlüsselung bei `POST /api/customers/:id/uebernehmen`
// (rekeyEncryptedForTakeover in central-customers.js) läuft über die Fachtabellen, nicht über
// record_trash; ein Papierkorb-Eintrag zieht per ON DELETE CASCADE/customer_id zwar mit um, sein
// Chiffrat bleibt aber auf den alten Kunden geschlüsselt. Wiederhergestellt wird er danach zwar
// ordentlich als Zeile, das Passwortfeld ist aber nicht mehr lesbar. Das ist bewusst so: ein
// Papierkorb-Eintrag ist ein Ablaufdatum, kein Bestand, und ihn mitzuschlüsseln hieße, Chiffrate
// anzufassen, die niemand mehr ansieht. Damit niemand davon überrascht wird, zählt
// countEncryptedForTakeover() die Papierkorb-Zeilen des Quellkunden als eigene Zahl (`trashRows`)
// mit, und die Übernahme-Vorschau nennt sie ausdrücklich.
"use strict";

const fs = require("fs");
const path = require("path");
const { alive } = require("./lib/alive-customer");

// Tabellenname → Tabellenwissen. Ausschließlich diese fünf — nie aus der Anfrage übernommen (weder
// table_name aus record_trash noch ein Pfadparameter fließt ungeprüft in SQL-Text ein; jede Stelle
// unten geht über TABLE_META/assertAllowedTable).
//
// relationType ist der a_type/b_type-Wert aus relations (Migration 015) für diese Tabelle:
// general_devices→general_device, access_credentials→credential (!), licenses→license,
// it_users→it_user, vlans→ kein Eintrag (VLANs sind nicht Teil des relations-Systems).
// taggable ist der entity_type-Wert aus tag_assignments (server.js TAGGABLE_TYPES) — vlans sind
// auch dort nicht dabei.
//
// fkRefs: echte Fremdschlüsselspalten (INTEGER REFERENCES ... ), deren Ziel beim Wiederherstellen
// fehlen könnte — ein blindes INSERT verletzte sonst den Fremdschlüssel und risse die ganze
// Wiederherstellung mit einem 500 ab (Review Runde 1, Befund wichtig 4). Wird das Ziel nicht
// gefunden, wird die Spalte auf NULL gesetzt statt die Wiederherstellung abzulehnen.
// textRefs: dieselbe Vorsicht für die TEXT-Spalten, die eine andere Zeile als Zeichenkette
// referenzieren (general_devices.linked_device_id → devices.id, it_users.linked_general_device_id →
// general_devices.id) — kein Fremdschlüssel im Schema, also kein Datenbankfehler, aber ein toter
// Verweis ist genauso falsch und wird auf "" geleert.
const TABLE_META = {
  general_devices: {
    nameField: "name",
    relationType: "general_device",
    taggable: "general_device",
    fkRefs: [{ column: "location_id", table: "locations" }],
    textRefs: [{ column: "linked_device_id", table: "devices" }],
    deviceRelations: true,
  },
  it_users: {
    nameField: "benutzer",
    relationType: "it_user",
    taggable: "it_user",
    fkRefs: [],
    textRefs: [{ column: "linked_general_device_id", table: "general_devices" }],
  },
  access_credentials: {
    nameField: "anwendung", relationType: "credential", taggable: "access_credential", fkRefs: [], textRefs: [],
  },
  licenses: { nameField: "produkt", relationType: "license", taggable: "license", fkRefs: [], textRefs: [] },
  vlans: { nameField: "vlan_id", relationType: null, taggable: null, fkRefs: [], textRefs: [] },
};
const ALLOWED_TABLES = Object.keys(TABLE_META);
const RELATION_TYPE_BY_TABLE = Object.fromEntries(
  Object.entries(TABLE_META).map(([table, meta]) => [table, meta.relationType])
);

// a_type/b_type-Wert aus relations → Tabellenname, für die Prüfung "existiert das andere Ende noch"
// beim Wiederherstellen (Review Runde 1, Befund wichtig 4). Deckt den vollen CHECK-Wertebereich aus
// Migration 015 ab, nicht nur die fünf Papierkorb-Tabellen — die Gegenstelle einer Kante kann auch
// ein Dokument, ein Asset, ein Standort oder ein Rack-Gerät sein.
const TABLE_BY_RELATION_TYPE = {
  device: "devices",
  general_device: "general_devices",
  credential: "access_credentials",
  license: "licenses",
  location: "locations",
  document: "documents",
  asset: "assets",
  it_user: "it_users",
};

function assertAllowedTable(table) {
  if (!Object.prototype.hasOwnProperty.call(TABLE_META, table)) {
    throw new Error(`Tabelle nicht im Papierkorb-Allowlist: ${table}`);
  }
  return TABLE_META[table];
}

// Typisierte Fehler, damit die Route sie an der einzigen Stelle (registerTrashRoutes) auf 404/409
// abbildet, statt dass jeder Aufrufer den Fehlertext selbst interpretieren müsste.
class TrashNotFoundError extends Error {}
class TrashConflictError extends Error {}

// Löscht Zeile `id` aus `table` und legt sie vorher vollständig (samt Tags/Kanten/Anhang-Zeilen,
// bei Geräten zusätzlich device_relations) in record_trash ab — alles in der Transaktion des
// übergebenen `client` (der Aufrufer entscheidet über BEGIN/COMMIT, siehe server.js' DELETE-Route).
// `taggable`/`entityType` kommen vom Aufrufer, weil sie dort ohnehin schon aus der
// RECORD_TYPE_REGISTRY bekannt sind (taggable für tag_assignments, entityType für attachments) —
// table-eigenes Wissen (nameField, relationType, device_relations) zieht dieses Modul selbst aus
// TABLE_META.
//
// Gibt `null` zurück, wenn die Zeile gar nicht (mehr) existiert (derselbe "204, nichts zu tun"-Fall
// wie im bisherigen DELETE-Handler), sonst den geschriebenen Payload.
async function moveToTrash(client, { table, id, customerId, taggable, entityType, actor }) {
  const meta = assertAllowedTable(table);

  const { rows } = await client.query(`SELECT * FROM ${table} WHERE id = $1`, [id]);
  if (rows.length === 0) return null;
  const row = rows[0];

  let tags = [];
  if (taggable) {
    const tagRes = await client.query(
      `SELECT tag_id FROM tag_assignments WHERE entity_type = $1 AND entity_id = $2`,
      [taggable, id]
    );
    tags = tagRes.rows.map((r) => r.tag_id);
  }

  let relations = [];
  if (meta.relationType) {
    const relRes = await client.query(
      `SELECT a_type, a_id, b_type, b_id, label, created_by, created_at FROM relations
        WHERE (a_type = $1 AND a_id = $2) OR (b_type = $1 AND b_id = $2)`,
      [meta.relationType, id]
    );
    relations = relRes.rows;
  }

  // device_relations (Migration 001, general_devices-eigenes Beziehungssystem, unabhängig von
  // `relations`): beide Fremdschlüssel stehen auf ON DELETE CASCADE, das anschließende
  // `DELETE FROM general_devices` räumt diese Kanten also ohnehin automatisch weg — hier werden sie
  // nur VOR diesem Löschen für den Payload eingesammelt, kein zusätzliches DELETE nötig.
  let deviceRelations = [];
  if (meta.deviceRelations) {
    const drRes = await client.query(
      `SELECT general_device_id, related_device_id, label, created_by, created_at FROM device_relations
        WHERE general_device_id = $1 OR related_device_id = $1`,
      [id]
    );
    deviceRelations = drRes.rows;
  }

  let attachments = [];
  if (entityType) {
    const attRes = await client.query(
      `SELECT entity_type, entity_id, filename, original_name, mime_type, size_bytes, created_at, created_by
         FROM attachments WHERE entity_type = $1 AND entity_id = $2`,
      [entityType, id]
    );
    attachments = attRes.rows;
  }

  const payload = { row, tags, relations, deviceRelations, attachments, nameField: meta.nameField };

  // Einfaches INSERT, kein Upsert (siehe Kopfkommentar: kein UNIQUE mehr auf (table_name,
  // record_id) seit Review Runde 1, Befund kritisch 1).
  await client.query(
    `INSERT INTO record_trash (customer_id, table_name, record_id, payload, deleted_by)
     VALUES ($1, $2, $3, $4, $5)`,
    [customerId, table, id, JSON.stringify(payload), actor || ""]
  );

  if (taggable) {
    await client.query(`DELETE FROM tag_assignments WHERE entity_type = $1 AND entity_id = $2`, [taggable, id]);
  }
  if (meta.relationType) {
    await client.query(
      `DELETE FROM relations WHERE (a_type = $1 AND a_id = $2) OR (b_type = $1 AND b_id = $2)`,
      [meta.relationType, id]
    );
  }
  if (entityType) {
    await client.query(`DELETE FROM attachments WHERE entity_type = $1 AND entity_id = $2`, [entityType, id]);
  }
  await client.query(`DELETE FROM ${table} WHERE id = $1`, [id]);

  return payload;
}

// Setzt die SERIAL-Sequenz einer Tabelle nie NIEDRIGER, als sie gerade steht (Review Runde 1,
// Befund wichtig 3): ein naives `setval(..., max(id))` nach dem Wiederherstellen einer NIEDRIGEN id
// würde die Sequenz zurückdrehen, wenn eine HÖHERE id noch (in einem anderen Papierkorbeintrag)
// aussteht — die nächste neu angelegte Zeile bekäme dann genau diese id zugewiesen und kollidierte
// beim späteren Wiederherstellen des anderen Eintrags. GREATEST(max(id), aktueller last_value, 1)
// hält die Sequenz auf dem höheren der beiden Werte.
async function restoreSequence(client, table) {
  const seqRes = await client.query(`SELECT pg_get_serial_sequence($1, 'id') AS seq`, [table]);
  const seqName = seqRes.rows[0].seq;
  if (!seqName) return; // jede der fünf Tabellen hat eine id-SERIAL-Sequenz; nur zur Vorsicht.
  const maxRes = await client.query(`SELECT COALESCE(max(id), 0) AS max_id FROM ${table}`);
  const lastValRes = await client.query(`SELECT last_value FROM ${seqName}`);
  const target = Math.max(Number(maxRes.rows[0].max_id), Number(lastValRes.rows[0].last_value), 1);
  await client.query(`SELECT setval($1::regclass, $2)`, [seqName, target]);
}

// Stellt einen Papierkorb-Eintrag wieder her — INSERT mit derselben id (SERIAL erlaubt das ohne
// OVERRIDING SYSTEM VALUE, das wäre nur für GENERATED ALWAYS AS IDENTITY nötig), restoreSequence()
// auf die Sequenz, Tags/Kanten/device_relations/Anhang-Zeilen zurück, Trash-Zeile weg. Läuft in der
// Transaktion des übergebenen `client` — die Route (registerTrashRoutes) öffnet/schließt sie.
//
// Wirft TrashNotFoundError (→ 404) wenn der Eintrag fehlt oder sein Kunde inzwischen (soft-)gelöscht
// ist, TrashConflictError (→ 409) wenn die id inzwischen neu vergeben wurde.
async function restoreFromTrash(client, trashId) {
  const { rows } = await client.query(`SELECT * FROM record_trash WHERE id = $1 FOR UPDATE`, [trashId]);
  if (rows.length === 0) throw new TrashNotFoundError("Papierkorb-Eintrag nicht gefunden");
  const trashRow = rows[0];
  const meta = assertAllowedTable(trashRow.table_name);

  const custRes = await client.query(`SELECT name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [
    trashRow.customer_id,
  ]);
  if (custRes.rows.length === 0) throw new TrashNotFoundError("Papierkorb-Eintrag nicht gefunden");
  const customerName = custRes.rows[0].name;

  const table = trashRow.table_name;
  const recordId = trashRow.record_id;
  const payload = trashRow.payload;
  const row = { ...payload.row };
  const tags = payload.tags || [];
  const relations = payload.relations || [];
  const deviceRelations = payload.deviceRelations || [];
  const attachments = payload.attachments || [];
  const nameField = payload.nameField || meta.nameField;

  const collision = await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [recordId]);
  if (collision.rows.length > 0) {
    throw new TrashConflictError("Die Kennung ist inzwischen neu vergeben");
  }

  // Hängende Verweise dürfen die Wiederherstellung nicht mit einer Fremdschlüssel-Verletzung (oder
  // einem sinnlosen toten Verweis) abbrechen — ein Ziel, das in der Zwischenzeit selbst gelöscht
  // wurde, wird stillschweigend geleert (Review Runde 1, Befund wichtig 4).
  for (const ref of meta.fkRefs) {
    if (row[ref.column] === null || row[ref.column] === undefined) continue;
    const exists = await client.query(`SELECT 1 FROM ${ref.table} WHERE id = $1`, [row[ref.column]]);
    if (exists.rows.length === 0) row[ref.column] = null;
  }
  for (const ref of meta.textRefs) {
    const raw = String(row[ref.column] || "").trim();
    if (!raw) continue;
    const targetId = Number(raw);
    if (!Number.isInteger(targetId)) {
      row[ref.column] = "";
      continue;
    }
    const exists = await client.query(`SELECT 1 FROM ${ref.table} WHERE id = $1`, [targetId]);
    if (exists.rows.length === 0) row[ref.column] = "";
  }

  const columns = Object.keys(row);
  const placeholders = columns.map((_, i) => `$${i + 1}`);
  await client.query(
    `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${placeholders.join(", ")})`,
    columns.map((c) => row[c])
  );
  await restoreSequence(client, table);

  // Tags: nur noch existierende ids übernehmen — ein Tag kann gelöscht worden sein, während die
  // Zeile im Papierkorb lag (Review Runde 1, Befund wichtig 4).
  let liveTagIds = [];
  if (tags.length && meta.taggable) {
    const { rows: tagRows } = await client.query(`SELECT id FROM tags WHERE id = ANY($1::int[])`, [tags]);
    liveTagIds = tagRows.map((r) => r.id);
  }
  for (const tagId of liveTagIds) {
    await client.query(
      `INSERT INTO tag_assignments (tag_id, entity_type, entity_id) VALUES ($1, $2, $3)
       ON CONFLICT (tag_id, entity_type, entity_id) DO NOTHING`,
      [tagId, meta.taggable, recordId]
    );
  }

  // relations-Kanten: nur wieder anlegen, wenn das ANDERE Ende noch existiert (Review Runde 1,
  // Befund wichtig 4) — die wiederhergestellte Zeile selbst existiert per Definition (sie steht
  // gerade erst wieder in der Tabelle).
  for (const rel of relations) {
    const isA = rel.a_type === meta.relationType && Number(rel.a_id) === Number(recordId);
    const otherType = isA ? rel.b_type : rel.a_type;
    const otherId = isA ? rel.b_id : rel.a_id;
    const otherTable = TABLE_BY_RELATION_TYPE[otherType];
    if (otherTable) {
      const exists = await client.query(`SELECT 1 FROM ${otherTable} WHERE id = $1`, [otherId]);
      if (exists.rows.length === 0) continue;
    }
    await client.query(
      `INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id, label, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [trashRow.customer_id, rel.a_type, rel.a_id, rel.b_type, rel.b_id, rel.label || "", rel.created_by || "", rel.created_at]
    );
  }

  // device_relations (nur general_devices): dieselbe Regel — die Gegenstelle muss noch existieren.
  // ON CONFLICT DO NOTHING gegen die UNIQUE (general_device_id, related_device_id, label): falls die
  // Gegenstelle in der Zwischenzeit selbst wiederhergestellt wurde und dabei zufällig dieselbe Kante
  // schon mitgebracht hat.
  for (const dr of deviceRelations) {
    const otherId = Number(dr.general_device_id) === Number(recordId) ? dr.related_device_id : dr.general_device_id;
    const exists = await client.query(`SELECT 1 FROM general_devices WHERE id = $1`, [otherId]);
    if (exists.rows.length === 0) continue;
    await client.query(
      `INSERT INTO device_relations (general_device_id, related_device_id, label, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (general_device_id, related_device_id, label) DO NOTHING`,
      [dr.general_device_id, dr.related_device_id, dr.label || "", dr.created_by || "", dr.created_at]
    );
  }

  for (const att of attachments) {
    await client.query(
      `INSERT INTO attachments (entity_type, entity_id, filename, original_name, mime_type, size_bytes, created_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [att.entity_type, att.entity_id, att.filename, att.original_name, att.mime_type, att.size_bytes, att.created_at, att.created_by]
    );
  }

  await client.query(`DELETE FROM record_trash WHERE id = $1`, [trashId]);

  return {
    table_name: table,
    record_id: recordId,
    customerId: trashRow.customer_id,
    customerName,
    name: row[nameField] || "",
  };
}

// Papierkorb-Liste eines Kunden, neueste zuerst — nur wenn der Kunde existiert und nicht
// (soft-)gelöscht ist (derselbe Textbaustein wie überall sonst, lib/alive-customer.js). Holt NUR die
// für die Liste nötigen Spalten plus den einen berechneten Namenswert — nie den vollen Payload
// (der trägt Chiffrat und Tag/Kanten/Anhang-Arrays, die die Liste nicht braucht).
async function listTrash(pool, customerId) {
  const { rows } = await pool.query(
    `SELECT id, table_name, record_id, deleted_at, deleted_by,
            payload -> 'row' ->> (payload ->> 'nameField') AS name
       FROM record_trash
      WHERE customer_id = $1 AND ${alive("customer_id")}
      ORDER BY deleted_at DESC`,
    [customerId]
  );
  return rows;
}

// Räumt Papierkorb-Einträge älter als `days` weg und entfernt dabei die im Payload mitgeführten
// Anhang-Dateien aus `uploadsDir`. Jede Datei für sich: ENOENT wird stillschweigend übergangen (die
// Zeile ist trotzdem weg, eine bereits fehlende Datei ist kein Fehler dieses Laufs), jeder andere
// Fehler wird protokolliert und der Lauf geht weiter — eine einzige klemmende Datei darf nicht
// verhindern, dass die übrigen abgelaufenen Einträge verschwinden. `path.basename()` auf dem gespeicherten Dateinamen,
// bevor er mit `uploadsDir` verbunden wird — der Name kommt aus einer eigenen Datenbankzeile, nie
// direkt aus einer Anfrage, aber ein "../"-Anteil darf trotzdem nie aus dem Anhangsverzeichnis
// hinausführen. Gibt die Zahl der entfernten Papierkorb-Zeilen zurück.
async function purgeTrash(pool, days = 30, uploadsDir) {
  const { rows } = await pool.query(
    `SELECT id, payload FROM record_trash WHERE deleted_at < now() - ($1 || ' days')::interval`,
    [String(days)]
  );
  let purged = 0;
  for (const r of rows) {
    const attachments = (r.payload && r.payload.attachments) || [];
    for (const att of attachments) {
      if (!att.filename) continue;
      try {
        fs.unlinkSync(path.join(uploadsDir, path.basename(att.filename)));
      } catch (err) {
        // Kein Wurf mehr (Review Runde 3): ein EACCES/EBUSY an EINER Datei ließ den ganzen Lauf
        // abbrechen — alle noch nicht besuchten Papierkorb-Einträge blieben dann über ihre 30 Tage
        // hinaus liegen, und beim nächsten Lauf stolperte er über dieselbe Datei wieder. Der
        // Eintrag wird trotzdem gelöscht: die Datei ohne Zeile ist ein Restmüll-Problem, die Zeile
        // ohne Ablauf ein Datenschutz-Problem. Geloggt wird der Fehlercode und der Eintrag, nie
        // der Dateiname und nie ein Feldwert.
        if (err.code !== "ENOENT") {
          console.warn(`Papierkorb aufräumen: Anhang von Eintrag ${r.id} nicht löschbar (${err.code || "Fehler"}).`);
        }
      }
    }
    await pool.query(`DELETE FROM record_trash WHERE id = $1`, [r.id]);
    purged++;
  }
  return purged;
}

// Routen. `deps.registry` ist eine vom Aufrufer (server.js) aus RECORD_TYPE_REGISTRY abgeleitete
// Liste von { table, entityType, entityLabel, nameField, taggable, relationType } — dieses Modul
// selbst kennt nur, was zum Wiederherstellen/Aufräumen nötig ist (TABLE_META oben); entityLabel für
// die Anzeige lebt bewusst dort, wo auch die anderen Anzeige-Texte der Datensatztypen stehen.
function registerTrashRoutes(app, { pool, logAudit, currentUser, registry }) {
  const byTable = new Map((registry || []).map((r) => [r.table, r]));

  app.get("/api/customers/:id/trash", async (req, res) => {
    // Unbekannter oder (soft-)gelöschter Kunde → 404, nicht stillschweigend eine leere Liste
    // (Review Runde 1, Befund Minor 8) — dasselbe Muster wie customerNameOf()'s Aufrufer überall
    // sonst in server.js.
    const custRes = await pool.query(`SELECT name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [
      req.params.id,
    ]);
    if (custRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });

    const rows = await listTrash(pool, req.params.id);
    res.json(
      rows.map((t) => {
        const meta = byTable.get(t.table_name);
        return {
          id: t.id,
          table_name: t.table_name,
          entity_label: meta ? meta.entityLabel : t.table_name,
          record_id: t.record_id,
          name: t.name || "",
          deleted_at: t.deleted_at,
          deleted_by: t.deleted_by,
        };
      })
    );
  });

  app.post("/api/trash/:id/restore", async (req, res) => {
    const client = await pool.connect();
    let result;
    try {
      await client.query("BEGIN");
      result = await restoreFromTrash(client, req.params.id);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      if (err instanceof TrashNotFoundError) return res.status(404).json({ error: err.message });
      if (err instanceof TrashConflictError) return res.status(409).json({ error: err.message });
      throw err;
    } finally {
      client.release();
    }
    const meta = byTable.get(result.table_name);
    // Auditdetail trägt NUR den Namenswert und ggf. den kurzen RMM-Hinweis — nie das Chiffrat, nie
    // die ganze Zeile (dieselbe Zurückhaltung wie bei "updated" im bisherigen registerRecordType).
    await logAudit(pool, {
      customerId: result.customerId,
      customerName: result.customerName,
      entityType: meta ? meta.entityType : result.table_name,
      entityName: result.name || (meta ? meta.entityLabel : ""),
      action: "restored",
      detail:
        result.table_name === "general_devices"
          ? "RMM-Bezüge (Checks, Vorschläge, Agent-Zuordnung) werden dabei nicht wiederhergestellt."
          : "",
      actor: currentUser(req),
    });
    res.status(200).json({ table_name: result.table_name, record_id: result.record_id });
  });
}

module.exports = {
  ALLOWED_TABLES,
  RELATION_TYPE_BY_TABLE,
  TrashNotFoundError,
  TrashConflictError,
  moveToTrash,
  restoreFromTrash,
  listTrash,
  purgeTrash,
  registerTrashRoutes,
};
