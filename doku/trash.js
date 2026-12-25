// Papierkorb (Migration 021, Spezifikation 2026-09-22-doku-runde3 §4.2 "Papierkorb").
//
// Die fünf flachen Datensatztypen (general_devices, it_users, access_credentials, licenses, vlans)
// haben KEINE deleted_at-Spalte — die vielen Abfragen in server.js müssten sie sonst alle filtern,
// und eine vergessene Stelle zeigte gelöschte Daten wieder an. Stattdessen zieht `DELETE
// /api/<segment>/:id` die Zeile samt Tag-Zuweisungen, relations-Kanten (bei Geräten zusätzlich
// device_relations-Kanten) und Anhang-Metadaten in eine eigene Ablage (record_trash), löscht sie
// aus der Haupttabelle und stellt sie auf Zuruf wieder her — mit derselben id.
//
// Seit dem Tiefen-Audit A1 (2026-09-25, Befund 3–5, Paket „Papierkorb für Standort, WLAN, Schrank,
// Rack-Gerät und Verbindung") gehen auch diese fünf Löschwege hierher. Vorher waren sie endgültig:
// ein Standort nahm per CASCADE seine Netzwerkdaten samt Domänen-Admin-Passwort und alle WLANs samt
// Passwörtern mit, ein Schrank alle Geräte, Ports, Verbindungen und die Anhang-DATEIEN. Diese
// Typen tragen zusätzlich `children` im Payload (siehe CHILDREN unten):
//   locations   → networkOverview (eine Zeile, verschlüsselt), wlans (verschlüsselt),
//                 rmmPolicies (Richtlinien mit Standort-Geltung, CASCADE), backrefs (ids der Zeilen,
//                 deren location_id per SET NULL geleert wird — Schränke, Geräte, Agenten …)
//   racks       → devices (je Gerät Zeile, Ports, Anhänge, Kanten, Dokument-Links), connections
//   devices     → dasselbe für ein einzelnes Rack-Gerät
//   rack_rooms  → placements (Schrank, Reihe, Platz); die Schränke selbst bleiben und stehen „ohne Raum“
// Die verschlüsselten Werte bleiben Chiffrat mit ihrer AAD (Kunde), sie werden nie entschlüsselt;
// eine Kundenübernahme schlüsselt sie über encryptedSlots() mit um (central-customers.js).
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
// KUNDENÜBERNAHME (Review Runde 3, Befund I2; geändert 2026-09-25): `payload.row` trägt das
// Chiffrat der gelöschten Zeile — und dessen AAD ist an den Kunden gebunden (fieldAad(tabelle,
// feld, kunde) in crypto-fields.js). Bei `POST /api/customers/:id/uebernehmen` schlüsselt
// rekeyTrashForTakeover() (central-customers.js) diese Chiffrate mit um, damit ein später
// wiederhergestellter Datensatz sein Passwort behält. Ein Eintrag, der schon vorher nicht lesbar
// war, bleibt unverändert (blockiert die Übernahme nicht). countEncryptedForTakeover() nennt die
// Zahl der Papierkorb-Zeilen weiterhin (`trashRows`) für die Vorschau.
"use strict";

const fs = require("fs");
const path = require("path");
const { alive } = require("./lib/alive-customer");
const cableLog = require("./lib/cable-log");
const cableNumbers = require("./lib/cable-numbers");
const rackPlan = require("./lib/rack-plan");
const { retrying } = require("./lib/deadlock");
const rackModel = require("./public/racks-model");
const rackPatch = require("./public/racks-patch");
const rackShelf = require("./public/racks-shelf");
const R = require("./public/racks-room");

// Tabellenname → Tabellenwissen. Ausschließlich diese Tabellen — nie aus der Anfrage übernommen
// (weder table_name aus record_trash noch ein Pfadparameter fließt ungeprüft in SQL-Text ein; jede
// Stelle unten geht über TABLE_META/assertAllowedTable).
//
// relationType ist der a_type/b_type-Wert aus relations (Migration 015) für diese Tabelle:
// general_devices→general_device, access_credentials→credential (!), licenses→license,
// it_users→it_user, locations→location, devices→device; vlans/wlans/racks/connections sind nicht
// Teil des relations-Systems. documentLinkType ist derselbe Wert für document_links (Migration
// 014, CHECK ohne it_user). taggable ist der entity_type-Wert aus tag_assignments (server.js
// TAGGABLE_TYPES). attachmentType ist der entity_type der Anhänge — für die fünf Datensatztypen
// kommt er vom Aufrufer (RECORD_TYPE_REGISTRY), für Schrank und Rack-Gerät steht er hier.
//
// fkRefs: echte Fremdschlüsselspalten (INTEGER REFERENCES ... ), deren Ziel beim Wiederherstellen
// fehlen könnte — ein blindes INSERT verletzte sonst den Fremdschlüssel und risse die ganze
// Wiederherstellung mit einem 500 ab (Review Runde 1, Befund wichtig 4). Wird das Ziel nicht
// gefunden, wird die Spalte auf NULL gesetzt statt die Wiederherstellung abzulehnen.
// requiredRefs: dieselbe Prüfung für NOT-NULL-Fremdschlüssel (WLAN → Standort, Rack-Gerät →
// Schrank, Verbindung → Ports). Fehlt das Ziel, ist das ein 409 mit einer Meldung, was zuerst
// wiederherzustellen ist — leeren geht dort nicht.
// textRefs: dieselbe Vorsicht für die TEXT-Spalten, die eine andere Zeile als Zeichenkette
// referenzieren (general_devices.linked_device_id → devices.id, it_users.linked_general_device_id →
// general_devices.id) — kein Fremdschlüssel im Schema, also kein Datenbankfehler, aber ein toter
// Verweis ist genauso falsch und wird auf "" geleert.
const TABLE_META = {
  general_devices: {
    nameField: "name",
    relationType: "general_device",
    documentLinkType: "general_device",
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
    nameField: "anwendung", relationType: "credential", documentLinkType: "credential", taggable: "access_credential", fkRefs: [], textRefs: [],
  },
  licenses: { nameField: "produkt", relationType: "license", documentLinkType: "license", taggable: "license", fkRefs: [], textRefs: [] },
  vlans: { nameField: "vlan_id", relationType: null, taggable: null, fkRefs: [], textRefs: [] },
  // Tiefen-Audit A1 (2026-09-25):
  locations: {
    nameField: "name", relationType: "location", documentLinkType: "location", taggable: null, fkRefs: [], textRefs: [],
  },
  wlans: {
    nameField: "ssid", relationType: null, taggable: null, fkRefs: [], textRefs: [],
    requiredRefs: [{ column: "location_id", table: "locations", message: "Der Standort dieses WLANs liegt im Papierkorb oder fehlt. Bitte zuerst den Standort wiederherstellen." }],
  },
  racks: {
    nameField: "name", relationType: null, taggable: null, attachmentType: "rack",
    // Raum (2026-12-20): fehlt er beim Wiederherstellen, steht der Schrank „ohne Raum“ (preflight räumt Reihe/Platz mit).
    fkRefs: [{ column: "location_id", table: "locations" }, { column: "room_id", table: "rack_rooms" }], textRefs: [],
  },
  // Räume (2026-12-20): Kinder sind nur die Aufstellungen (Schrank, Reihe, Platz) — die Schränke bleiben stehen.
  rack_rooms: {
    nameField: "name", relationType: null, taggable: null, fkRefs: [{ column: "location_id", table: "locations" }], textRefs: [],
  },
  devices: {
    nameField: "name", relationType: "device", documentLinkType: "device", taggable: null, attachmentType: "device", fkRefs: [], textRefs: [],
    requiredRefs: [
      { column: "rack_id", table: "racks", message: "Der Schrank dieses Geräts liegt im Papierkorb oder fehlt. Bitte zuerst den Schrank wiederherstellen." },
      // Tischgerät (2026-12-20): sein Fachboden muss wieder stehen. `nullable`: normale Geräte haben keinen.
      { column: "shelf_id", table: "devices", nullable: true, message: "Der Fachboden dieses Geräts liegt im Papierkorb oder fehlt. Bitte zuerst den Fachboden wiederherstellen." },
    ],
  },
  // Kabel zu einem Gerät außerhalb des Schranks haben nur einen Anschluss (port_b_id leer); fehlt inzwischen das Inventargerät, bleibt der Name.
  connections: {
    nameField: null, relationType: null, taggable: null, fkRefs: [{ column: "end_device_id", table: "general_devices" }], textRefs: [],
    requiredRefs: [
      { column: "port_a_id", table: "ports", message: "Ein Port dieser Verbindung gibt es nicht mehr (Gerät gelöscht). Bitte zuerst das Gerät wiederherstellen." },
      { column: "port_b_id", table: "ports", nullable: true, message: "Ein Port dieser Verbindung gibt es nicht mehr (Gerät gelöscht). Bitte zuerst das Gerät wiederherstellen." },
    ],
  },
  // Gebäudeverkabelung (Review 3, W1, 2026-12-21): eine abgenommene Dose oder Strecke hinten am Patchfeld. Eine Strecke
  // steht in zwei Zeilen (je Ende eine); die Gegen-Zeile geht als Kind mit und kommt nur zusammen mit ihr zurück.
  patch_outlets: {
    nameField: "label", relationType: null, taggable: null, fkRefs: [{ column: "location_id", table: "locations" }], textRefs: [],
    requiredRefs: [
      { column: "port_id", table: "ports", message: "Den Port dieser Dose gibt es nicht mehr (Gerät gelöscht). Bitte zuerst das Patchfeld wiederherstellen." },
      { column: "peer_port_id", table: "ports", nullable: true, message: "Das andere Ende dieser Strecke gibt es nicht mehr (Gerät gelöscht). Bitte zuerst das Patchfeld wiederherstellen." },
    ],
  },
};
const ALLOWED_TABLES = Object.keys(TABLE_META);
const RELATION_TYPE_BY_TABLE = Object.fromEntries(
  Object.entries(TABLE_META).map(([table, meta]) => [table, meta.relationType])
);

// a_type/b_type-Wert aus relations → Tabellenname, für die Prüfung "existiert das andere Ende noch"
// beim Wiederherstellen (Review Runde 1, Befund wichtig 4). Deckt den vollen CHECK-Wertebereich aus
// Migration 015 ab, nicht nur die Papierkorb-Tabellen — die Gegenstelle einer Kante kann auch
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

// Tabellen, deren location_id beim Löschen eines Standorts per ON DELETE SET NULL geleert wird
// (Migrationen 001/003/007/013/028). Ihre ids wandern als `backrefs` in den Payload, beim
// Wiederherstellen bekommen sie den Standort zurück — aber nur, solange niemand in der
// Zwischenzeit einen anderen Standort gesetzt hat (location_id IS NULL).
const LOCATION_BACKREF_TABLES = [
  "racks",
  "rack_rooms",
  "general_devices",
  "rmm_agents",
  "rmm_agent_reenrollments",
  "rmm_enrollment_profiles",
  "rmm_inventory_uploads",
  "rmm_network_scans",
  "rmm_sync_suggestions",
];

// Verschlüsselte Spalten in den Kind-Payloads, für die Kundenübernahme (encryptedSlots).
// network_overview.wlan_passwort ist die Altspalte vor den WLAN-Zeilen (Migration 001), sie kann
// noch Chiffrat tragen.
const CHILD_ENCRYPTED = {
  networkOverview: { table: "network_overview", columns: ["domaenen_admin_passwort", "wlan_passwort"] },
  wlans: { table: "wlans", columns: ["passwort"] },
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

// --- Hilfen fürs Einsammeln -------------------------------------------------------------------

async function collectRelations(client, relationType, id) {
  if (!relationType) return [];
  const { rows } = await client.query(
    `SELECT id, a_type, a_id, b_type, b_id, label, created_by, created_at FROM relations
      WHERE (a_type = $1 AND a_id = $2) OR (b_type = $1 AND b_id = $2)`,
    [relationType, id]
  );
  return rows;
}

async function deleteRelations(client, relationType, id) {
  if (!relationType) return;
  await client.query(`DELETE FROM relations WHERE (a_type = $1 AND a_id = $2) OR (b_type = $1 AND b_id = $2)`, [relationType, id]);
}

async function collectDocumentLinks(client, linkType, id) {
  if (!linkType) return [];
  const { rows } = await client.query(
    `SELECT document_id, entity_type, entity_id, created_at FROM document_links WHERE entity_type = $1 AND entity_id = $2`,
    [linkType, id]
  );
  return rows;
}

async function deleteDocumentLinks(client, linkType, id) {
  if (!linkType) return;
  await client.query(`DELETE FROM document_links WHERE entity_type = $1 AND entity_id = $2`, [linkType, id]);
}

async function collectAttachments(client, entityType, id) {
  if (!entityType) return [];
  const { rows } = await client.query(
    `SELECT entity_type, entity_id, filename, original_name, mime_type, size_bytes, created_at, created_by
       FROM attachments WHERE entity_type = $1 AND entity_id = $2`,
    [entityType, id]
  );
  return rows;
}

// Anschlüsse sperren, bevor ihre Kabel eingesammelt werden: ein im selben Moment gestecktes Kabel ginge sonst per CASCADE verloren.
const lockPorts = (client, deviceIds) => client.query(`SELECT id FROM ports WHERE device_id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [deviceIds]);

// Ein Rack-Gerät mit allem, was an ihm hängt und nicht per Fremdschlüssel mitverschwindet
// (Kanten, Dokument-Links, Anhang-Zeilen) — plus seine Ports, die per CASCADE gehen.
async function collectRackDevice(client, row) {
  const [ports, attachments, relations, documentLinks] = await Promise.all([
    client.query(`SELECT * FROM ports WHERE device_id = $1 ORDER BY port_number`, [row.id]).then((r) => r.rows),
    collectAttachments(client, "device", row.id),
    collectRelations(client, "device", row.id),
    collectDocumentLinks(client, "device", row.id),
  ]);
  return { row, ports, attachments, relations, documentLinks };
}

async function removeRackDeviceSideData(client, deviceId) {
  await deleteRelations(client, "device", deviceId);
  await deleteDocumentLinks(client, "device", deviceId);
  await client.query(`DELETE FROM attachments WHERE entity_type = 'device' AND entity_id = $1`, [deviceId]);
}

async function connectionsForDevices(client, deviceIds) {
  if (deviceIds.length === 0) return [];
  const { rows } = await client.query(
    `SELECT DISTINCT c.* FROM connections c
       JOIN ports p ON p.id = c.port_a_id OR p.id = c.port_b_id
      WHERE p.device_id = ANY($1::int[])
      ORDER BY c.id`,
    [deviceIds]
  );
  return rows;
}

// Gebäudeverkabelung (2026-12-21): Dosen/Strecken hinten an den Ports dieser Geräte — auch die Gegen-Zeile einer Strecke
// (peer_port_id an einem dieser Ports), die per CASCADE mit verschwindet.
async function outletsForDevices(client, deviceIds) {
  if (deviceIds.length === 0) return [];
  const { rows } = await client.query(
    `SELECT o.* FROM patch_outlets o
      WHERE o.port_id IN (SELECT id FROM ports WHERE device_id = ANY($1::int[]))
         OR o.peer_port_id IN (SELECT id FROM ports WHERE device_id = ANY($1::int[]))
      ORDER BY o.id`,
    [deviceIds]
  );
  return rows;
}

// Kind-Payloads je Tabelle. `collect` läuft VOR dem Löschen der Hauptzeile und räumt auch ab, was
// nicht per Fremdschlüssel mitgeht (Kanten, Dokument-Links, Anhang-Zeilen der Kinder); was per
// CASCADE verschwindet, wird nur eingesammelt. `restore` läuft NACH dem Einfügen der Hauptzeile.
const CHILDREN = {
  // Kabel, die direkt zu diesem Inventargerät gehen (connections.end_device_id wird beim Löschen leer), finden es danach wieder.
  general_devices: {
    async collect(client, id) {
      const { rows } = await client.query(`SELECT id FROM connections WHERE end_device_id = $1 ORDER BY id`, [id]);
      return { cables: rows.map((r) => r.id) };
    },
    async restore(client, children, { recordId }) {
      const ids = (children.cables || []).map(Number);
      if (ids.length) await client.query(`UPDATE connections SET end_device_id = $1 WHERE id = ANY($2::int[]) AND port_b_id IS NULL AND end_device_id IS NULL`, [recordId, ids]);
      return [];
    },
    counts: (children) => ({ cables: (children.cables || []).length }),
  },

  locations: {
    async collect(client, id) {
      const [overview, wlans, rmmPolicies] = await Promise.all([
        client.query(`SELECT * FROM network_overview WHERE location_id = $1`, [id]).then((r) => r.rows[0] || null),
        client.query(`SELECT * FROM wlans WHERE location_id = $1 ORDER BY id`, [id]).then((r) => r.rows),
        client.query(`SELECT * FROM rmm_policies WHERE location_id = $1 ORDER BY id`, [id]).then((r) => r.rows),
      ]);
      const backrefs = {};
      for (const t of LOCATION_BACKREF_TABLES) {
        const { rows } = await client.query(`SELECT id FROM ${t} WHERE location_id = $1 ORDER BY id`, [id]);
        if (rows.length) backrefs[t] = rows.map((r) => r.id);
      }
      // Soll-Vorgaben der Standort-Richtlinie (Grundschutz, Paket G2) gehen per CASCADE mit der Richtlinie.
      const rmmPolicyRules = rmmPolicies.length
        ? (await client.query(`SELECT * FROM rmm_policy_rules WHERE policy_id = ANY($1::int[]) ORDER BY id`, [rmmPolicies.map((p) => p.id)])).rows
        : [];
      return { networkOverview: overview, wlans, rmmPolicies, rmmPolicyRules, backrefs };
    },
    async restore(client, children, { recordId }) {
      const skipped = [];
      if (children.networkOverview) {
        await insertRow(client, "network_overview", { ...children.networkOverview, location_id: recordId }, { keyless: true, onConflict: "(location_id) DO NOTHING" });
      }
      for (const w of children.wlans || []) {
        await insertKeepingId(client, "wlans", { ...w, location_id: recordId });
      }
      if ((children.wlans || []).length) await restoreSequence(client, "wlans");
      for (const p of children.rmmPolicies || []) {
        const inserted = await insertKeepingId(client, "rmm_policies", { ...p, location_id: recordId }, { onConflict: "DO NOTHING" });
        if (!inserted) { skipped.push("Standort-Richtlinie (inzwischen neu angelegt)"); continue; }
        for (const r of (children.rmmPolicyRules || []).filter((x) => x.policy_id === p.id)) {
          await insertKeepingId(client, "rmm_policy_rules", { ...r, policy_id: inserted, config: JSON.stringify(r.config || {}) }, { onConflict: "DO NOTHING" });
        }
      }
      if ((children.rmmPolicies || []).length) await restoreSequence(client, "rmm_policies");
      if ((children.rmmPolicyRules || []).length) await restoreSequence(client, "rmm_policy_rules");
      for (const [t, ids] of Object.entries(children.backrefs || {})) {
        if (!LOCATION_BACKREF_TABLES.includes(t) || !Array.isArray(ids) || ids.length === 0) continue;
        await client.query(`UPDATE ${t} SET location_id = $1 WHERE id = ANY($2::int[]) AND location_id IS NULL`, [recordId, ids.map(Number)]);
      }
      return skipped;
    },
    counts(children) {
      const b = children.backrefs || {};
      return {
        wlans: (children.wlans || []).length,
        networkOverview: !!children.networkOverview,
        racks: (b.racks || []).length,
        devices: (b.general_devices || []).length,
      };
    },
  },

  rack_rooms: {
    // Schränke heraus (Raum, Reihe, Platz zusammen auf NULL) und die Aufstellung merken.
    async collect(client, id) {
      const { rows } = await client.query(
        `SELECT id, room_row, room_pos FROM racks WHERE room_id = $1 ORDER BY room_row, room_pos, id FOR UPDATE`, [id]
      );
      await client.query(`UPDATE racks SET room_id = NULL, room_row = NULL, room_pos = NULL WHERE room_id = $1`, [id]);
      return { placements: rows.map((r) => ({ rack_id: r.id, row: r.room_row, pos: r.room_pos })) };
    },
    // Zurück stellt nur, was noch da ist und inzwischen in keinem anderen Raum steht; Reihen, die es nicht mehr gibt,
    // und Lücken (ein Schrank fehlt) werden zusammengeschoben — die Plätze bleiben lückenlos 1 … n.
    async restore(client, children, { recordId }) {
      const skipped = [];
      const room = (await client.query(`SELECT row_names, location_id FROM rack_rooms WHERE id = $1`, [recordId])).rows[0];
      const rowCount = room ? room.row_names.length : 1;
      const byRow = new Map();
      for (const p of [...(children.placements || [])].sort((a, b) => a.row - b.row || a.pos - b.pos)) {
        const cur = await client.query(`SELECT name, room_id, location_id FROM racks WHERE id = $1 FOR UPDATE`, [p.rack_id]);
        if (!cur.rows.length) {
          skipped.push(`Ein Schrank (#${p.rack_id}) existiert nicht mehr.`);
          continue;
        }
        if (cur.rows[0].room_id != null) {
          skipped.push(`„${cur.rows[0].name}“ steht inzwischen in einem anderen Raum und bleibt dort.`);
          continue;
        }
        // Ein Raum nimmt nur Schränke seines Standorts auf (wie rack-routes.js beim Standortwechsel): wurde der Standort
        // des Schranks inzwischen geändert, bleibt er ohne Raum, statt still an einem anderen Standort im Raum zu stehen.
        if (room && R.locationChange(cur.rows[0], room) != null) {
          skipped.push(`„${cur.rows[0].name}“ steht inzwischen an einem anderen Standort als der Raum und bleibt ohne Raum.`);
          continue;
        }
        const row = Math.min(Math.max(1, p.row || 1), rowCount);
        if (!byRow.has(row)) byRow.set(row, []);
        byRow.get(row).push(p.rack_id);
      }
      for (const [row, ids] of byRow) {
        await client.query(
          `UPDATE racks r SET room_id = $1, room_row = $2, room_pos = v.pos
             FROM unnest($3::int[]) WITH ORDINALITY AS v(id, pos) WHERE r.id = v.id`,
          [recordId, row, ids]
        );
      }
      return skipped;
    },
    counts(children) {
      return { racks: (children.placements || []).length };
    },
  },

  racks: {
    async collect(client, id, row) {
      // Raum (2026-12-20): die Nachbarn in der Reihe rücken auf (Plätze bleiben lückenlos; geprüft beim COMMIT).
      if (row && row.room_id != null) {
        await client.query(`SELECT id FROM rack_rooms WHERE id = $1 FOR UPDATE`, [row.room_id]);
        await client.query(
          `UPDATE racks SET room_pos = room_pos - 1 WHERE room_id = $1 AND room_row = $2 AND room_pos > $3`,
          [row.room_id, row.room_row, row.room_pos]
        );
      }
      // Fachböden vor ihren Tischgeräten (die beim Wiederherstellen auf den Boden verweisen).
      const { rows } = await client.query(`SELECT * FROM devices WHERE rack_id = $1 ORDER BY (shelf_id IS NOT NULL), position_u, id`, [id]);
      await lockPorts(client, rows.map((d) => d.id));
      const devices = [];
      for (const d of rows) devices.push(await collectRackDevice(client, d));
      const connections = await connectionsForDevices(client, rows.map((d) => d.id));
      const outlets = await outletsForDevices(client, rows.map((d) => d.id));
      // Prüfungen vor Ort und Tausche (2026-12-24) gehören zum Schrank und gehen per CASCADE mit ihm.
      const checks = (await client.query(`SELECT * FROM rack_checks WHERE rack_id = $1 ORDER BY id`, [id])).rows;
      const swaps = (await client.query(`SELECT * FROM device_swaps WHERE rack_id = $1 ORDER BY id`, [id])).rows;
      for (const d of rows) await removeRackDeviceSideData(client, d.id);
      return { devices, connections, outlets, checks, swaps };
    },
    async restore(client, children, ctx) {
      const { customerId, recordId } = ctx;
      const portMap = new Map();
      // Erst alle Geräte, dann ihre Kanten: eine Kante zwischen zwei Geräten desselben Schranks
      // fände ihre Gegenstelle sonst noch nicht vor.
      const newIds = [];
      const idMap = new Map();
      const bundles = [...(children.devices || [])].sort((a, b) => (a.row.shelf_id != null) - (b.row.shelf_id != null));
      for (const bundle of bundles) {
        const row = bundle.row.shelf_id != null ? { ...bundle.row, shelf_id: idMap.get(Number(bundle.row.shelf_id)) ?? bundle.row.shelf_id } : bundle.row;
        const newId = await restoreRackDeviceBundle(client, { ...bundle, row }, portMap);
        idMap.set(Number(bundle.row.id), newId);
        newIds.push(newId);
      }
      for (const [i, bundle] of bundles.entries()) {
        await restoreRelations(client, bundle.relations || [], "device", Number(bundle.row.id), newIds[i], customerId);
        await restoreDocumentLinks(client, bundle.documentLinks || [], "device", newIds[i]);
      }
      if ((children.devices || []).length) {
        await restoreSequence(client, "devices");
        await restoreSequence(client, "ports");
      }
      const skipped = await restoreConnections(client, children.connections || [], portMap, ctx, children.outlets);
      skipped.push(...(await restoreOutlets(client, children.outlets || [], portMap, ctx)));
      // Beide nennen Anschlüsse mit ihrer Kennung; die ist fast immer dieselbe geblieben, sonst zählt die neue.
      const portNow = (pid) => portMap.get(Number(pid)) ?? Number(pid);
      for (const c of children.checks || []) {
        const results = Object.fromEntries(Object.entries(c.results || {}).map(([pid, x]) => [portNow(pid), x]));
        await insertKeepingId(client, "rack_checks", { ...c, customer_id: customerId, rack_id: recordId, results: JSON.stringify(results) });
      }
      for (const s of children.swaps || []) {
        const deviceId = idMap.get(Number(s.device_id));
        if (deviceId) await insertSwap(client, s, { customerId, rackId: recordId, deviceId, portNow });
      }
      if ((children.checks || []).length) await restoreSequence(client, "rack_checks");
      if ((children.swaps || []).length) await restoreSequence(client, "device_swaps");
      return skipped;
    },
    counts(children) {
      return { devices: (children.devices || []).length, connections: (children.connections || []).length, outlets: (children.outlets || []).length };
    },
  },

  devices: {
    async collect(client, id) {
      // Kanten/Links/Anhänge der Hauptzeile räumt moveToTrash selbst ab (TABLE_META), hier nur
      // die Ports und Verbindungen (für den Payload; beide gehen per CASCADE).
      await lockPorts(client, [Number(id)]);
      const { rows: ports } = await client.query(`SELECT * FROM ports WHERE device_id = $1 ORDER BY port_number`, [id]);
      const connections = await connectionsForDevices(client, [Number(id)]);
      const outlets = await outletsForDevices(client, [Number(id)]);
      // Tausche an diesem Gerät (rack-swap-routes.js) gehen per CASCADE mit ihm; der Weg zurück zu seinem Vorgänger soll das überleben.
      const swaps = (await client.query(`SELECT * FROM device_swaps WHERE device_id = $1 ORDER BY id`, [id])).rows;
      return { ports, connections, outlets, swaps };
    },
    async restore(client, children, ctx) {
      const { recordId, customerId } = ctx;
      const portMap = (ctx.portMap = new Map());
      // Der Fachboden ist inzwischen nur noch geplant: das Gerät darauf gilt es dann auch, und unten seine Kabel.
      await rackPlan.followShelf(client, [recordId]);
      for (const p of children.ports || []) {
        const newId = await insertKeepingId(client, "ports", { ...p, device_id: recordId });
        portMap.set(Number(p.id), newId);
      }
      if ((children.ports || []).length) await restoreSequence(client, "ports");
      const skipped = await restoreConnections(client, children.connections || [], portMap, ctx, children.outlets);
      skipped.push(...(await restoreOutlets(client, children.outlets || [], portMap, ctx)));
      if ((children.swaps || []).length) {
        const rackId = (await client.query(`SELECT rack_id FROM devices WHERE id = $1`, [recordId])).rows[0].rack_id;
        for (const s of children.swaps) await insertSwap(client, s, { customerId, rackId, deviceId: recordId, portNow: (pid) => portMap.get(Number(pid)) ?? Number(pid) });
        await restoreSequence(client, "device_swaps");
      }
      return skipped;
    },
    counts(children) {
      return { ports: (children.ports || []).length, connections: (children.connections || []).length, outlets: (children.outlets || []).length };
    },
  },

  // Strecke: die Gegen-Zeile (anderes Ende) geht mit. Zurück kommt sie in preflight-geprüfter Form (beide Ports frei),
  // also nie eine halbe Strecke.
  patch_outlets: {
    async collect(client, id, row) {
      if (row.peer_port_id == null) return { peers: [] };
      const { rows } = await client.query(
        `SELECT * FROM patch_outlets WHERE port_id = $1 AND peer_port_id = $2 FOR UPDATE`, [row.peer_port_id, row.port_id]
      );
      if (rows.length) await client.query(`DELETE FROM patch_outlets WHERE id = ANY($1::int[])`, [rows.map((r) => r.id)]);
      return { peers: rows };
    },
    async restore(client, children, { recordId }) {
      const main = (await client.query(`SELECT * FROM patch_outlets WHERE id = $1`, [recordId])).rows[0];
      if (!main || main.peer_port_id == null) return [];
      const peers = children.peers && children.peers.length
        ? children.peers
        : [{ customer_id: main.customer_id, port_id: main.peer_port_id, peer_port_id: main.port_id, created_by: main.created_by }];
      for (const p of peers) await insertKeepingId(client, "patch_outlets", { ...p, label: "", location_id: null });
      await restoreSequence(client, "patch_outlets");
      return [];
    },
    counts(children) {
      return { outlets: 1 + (children.peers || []).length };
    },
  },
};

// --- Hilfen fürs Wiederherstellen -------------------------------------------------------------

// INSERT einer Zeile aus dem Payload mit genau ihren Spalten. `keyless`: Tabelle ohne id-Spalte
// (network_overview). Gibt die id zurück (oder null, wenn ON CONFLICT nichts eingefügt hat).
async function insertRow(client, table, row, { keyless = false, onConflict = "" } = {}) {
  const columns = Object.keys(row);
  const sql =
    `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")})` +
    (onConflict ? ` ON CONFLICT ${onConflict}` : "") +
    (keyless ? "" : " RETURNING id");
  const { rows } = await client.query(sql, columns.map((c) => row[c]));
  return keyless ? null : rows[0] ? rows[0].id : null;
}

// Kind-Zeile mit ihrer alten id zurück, wenn die frei ist, sonst mit einer neuen (die Kinder
// selbst sind nie Ziel eines Verweises von außen — außer Ports, deren neue id portMap trägt).
async function insertKeepingId(client, table, row, opts = {}) {
  const taken = row.id == null ? { rows: [] } : await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [row.id]);
  const data = { ...row };
  if (taken.rows.length > 0) delete data.id;
  return insertRow(client, table, data, opts);
}

// Ein Tausch (rack-swap-routes.js) nennt Anschlüsse mit ihrer Kennung; hat einer beim Wiederherstellen eine neue bekommen, zieht sie mit.
async function insertSwap(client, s, { customerId, rackId, deviceId, portNow }) {
  const ported = (list) => (list || []).map((m) => ({ ...m, port_id: portNow(m.port_id) }));
  const undo = s.undo && {
    ...s.undo,
    moves: (s.undo.moves || []).map((m) => ({ ...m, from: portNow(m.from), to: portNow(m.to) })),
    ports: (s.undo.ports || []).map((p) => ({ ...p, id: portNow(p.id) })),
  };
  await insertKeepingId(client, "device_swaps", {
    ...s, customer_id: customerId, rack_id: rackId, device_id: deviceId, target: JSON.stringify(s.target || {}),
    moves: JSON.stringify(ported(s.moves)), texts: JSON.stringify(ported(s.texts)), undo: undo ? JSON.stringify(undo) : null,
  });
}

async function restoreRackDeviceBundle(client, bundle, portMap) {
  const newId = await insertKeepingId(client, "devices", bundle.row);
  for (const p of bundle.ports || []) {
    const pid = await insertKeepingId(client, "ports", { ...p, device_id: newId });
    portMap.set(Number(p.id), pid);
  }
  for (const att of bundle.attachments || []) {
    await client.query(
      `INSERT INTO attachments (entity_type, entity_id, filename, original_name, mime_type, size_bytes, created_at, created_by)
       VALUES ('device', $1, $2, $3, $4, $5, $6, $7)`,
      [newId, att.filename, att.original_name, att.mime_type, att.size_bytes, att.created_at, att.created_by]
    );
  }
  return newId;
}

// Ein Kabel oder eine Dose, die mit einem Gerät im Papierkorb lag und gerade nicht zurückkann (Gegenstelle fehlt, Anschluss belegt oder
// reserviert), bekommt einen eigenen Eintrag – sonst verschwände sie mit dem des Geräts endgültig.
async function keepInTrash(client, table, row, { customerId, deletedBy }, displayName, children) {
  const payload = { row, tags: [], relations: [], deviceRelations: [], attachments: [], documentLinks: [], nameField: TABLE_META[table].nameField, displayName, ...(children ? { children } : {}) };
  await client.query(`INSERT INTO record_trash (customer_id, table_name, record_id, payload, deleted_by) VALUES ($1, $2, $3, $4, $5)`, [customerId, table, row.id, JSON.stringify(payload), deletedBy || ""]);
}

// Verbindungen zurück, soweit beide Ports existieren, frei und nicht für etwas anderes reserviert sind. Ports aus portMap sind die
// eben wiederhergestellten; alle anderen (Gegenstelle in einem anderen Schrank) müssen noch da sein. Was nicht geht, bleibt im
// Papierkorb und wird genannt — ein Port, der inzwischen neu gesteckt ist, wird nicht still umgesteckt.
async function restoreConnections(client, connections, portMap, ctx, outlets = []) {
  const skipped = [];
  const back = [];
  const portNow = (id) => (id == null ? null : portMap.get(Number(id)) ?? Number(id));
  // Erst alle Anschlüsse sperren, dann nachsehen und nummerieren (Anschlüsse vor Kunde, wie beim Stecken): sonst steckt gleichzeitig
  // jemand ein zweites Kabel in einen, der gerade wieder belegt wird. Die der Dosen und Strecken gleich mit, sie kommen als Nächstes.
  const ends = [...connections.flatMap((c) => [c.port_a_id, c.port_b_id]), ...outlets.flatMap((o) => [o.port_id, o.peer_port_id])].map(portNow).filter((id) => id !== null);
  if (ends.length) await client.query(`SELECT id FROM ports WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [ends]);
  const settle = cableNumbers.settling(client, ctx.customerId);
  for (const c of connections) {
    const a = portNow(c.port_a_id);
    const b = portNow(c.port_b_id);
    const row = { ...c, port_a_id: a, port_b_id: b };
    // Gerät außerhalb des Schranks: inzwischen gelöscht oder bei einem anderen Kunden → es bleibt beim Namen.
    if (row.end_device_id != null) {
      const { rows } = await client.query(`SELECT 1 FROM general_devices WHERE id = $1 AND customer_id = $2`, [row.end_device_id, ctx.customerId]);
      if (!rows.length) row.end_device_id = null;
    }
    const wanted = [a, b].filter((id) => id !== null);
    const keep = async (why) => {
      const name = (await cableLog.describeCable(client, row)).map((end) => cableLog.endText(end) || "Gegenstelle fehlt").join(" ↔ ");
      await keepInTrash(client, "connections", row, ctx, name);
      skipped.push(`Verbindung ${name} (${why}, bleibt im Papierkorb)`);
    };
    const ports = await client.query(`SELECT id, mark FROM ports WHERE id = ANY($1::int[])`, [wanted]);
    const busy = await client.query(`SELECT 1 FROM connections WHERE port_a_id = ANY($1::int[]) OR port_b_id = ANY($1::int[])`, [wanted]);
    // Eine Reservierung kam erst nach dem Löschen (sie geht nur an freien Anschlüssen). „Defekt“ kann schon vorher dagestanden haben.
    const held = ports.rows.some((p) => p.mark === "reserviert");
    if (ports.rows.length !== wanted.length) await keep("ein Anschluss fehlt");
    else if (busy.rows.length > 0) await keep("Port inzwischen belegt");
    else if (held) await keep("Port inzwischen reserviert");
    else {
      const lost = await settle(row);
      if (lost) skipped.push(lost);
      back.push(await insertKeepingId(client, "connections", row));
    }
  }
  if (back.length) await rackPlan.followDevices(client, back);
  if (connections.length) await restoreSequence(client, "connections");
  return skipped;
}

// Dosen/Strecken zurück, soweit ihre Ports da sind und hinten noch nichts Neues aufliegt (nie still überschreiben).
// Ein inzwischen gelöschter Standort fällt weg (die Dose bleibt, ohne Standort).
// Strecken nur als Ganzes (Review 3, W4): beide Zeilen oder keine – sonst zeigte ein Ende „Strecke zu …“, während am
// anderen inzwischen eine Dose aufliegt. Fehlt im Payload die Gegen-Zeile, wird sie aus der vorhandenen gespiegelt.
async function restoreOutlets(client, outlets, portMap, ctx) {
  const skipped = [];
  const mapPort = (id) => portMap.get(Number(id)) ?? Number(id);
  const groups = [];
  const pairs = new Map();
  for (const o of outlets) {
    if (o.peer_port_id == null) {
      groups.push([o]);
      continue;
    }
    const key = [Number(o.port_id), Number(o.peer_port_id)].sort((x, y) => x - y).join("-");
    if (!pairs.has(key)) {
      pairs.set(key, []);
      groups.push(pairs.get(key));
    }
    pairs.get(key).push(o);
  }
  for (const group of groups) {
    const first = group[0];
    if (first.peer_port_id == null) {
      const port = mapPort(first.port_id);
      if (!(await client.query(`SELECT 1 FROM ports WHERE id = $1`, [port])).rows.length) {
        skipped.push(`Dose ${first.label} (Port fehlt)`);
        continue;
      }
      let locationId = first.location_id;
      if (locationId != null && !(await client.query(`SELECT 1 FROM locations WHERE id = $1`, [locationId])).rows.length) locationId = null;
      const inserted = await insertKeepingId(client, "patch_outlets", { ...first, port_id: port, location_id: locationId }, { onConflict: "(port_id) DO NOTHING" });
      if (!inserted) {
        await keepInTrash(client, "patch_outlets", { ...first, port_id: port }, ctx, `Dose ${first.label}`, { peers: [] });
        skipped.push(`Dose ${first.label} (Port hinten inzwischen belegt, bleibt im Papierkorb)`);
      }
      continue;
    }
    const a = mapPort(first.port_id);
    const b = mapPort(first.peer_port_id);
    const rows = group.length >= 2 ? group.slice(0, 2) : [first, { ...first, id: undefined, port_id: first.peer_port_id, peer_port_id: first.port_id }];
    const keep = async (why) => {
      const [main, peer] = rows.map((r) => ({ ...r, port_id: mapPort(r.port_id), peer_port_id: mapPort(r.peer_port_id) }));
      const ends = await cableLog.describePorts(client, [a, b]);
      const name = `Strecke ${[a, b].map((id) => cableLog.endText(ends.get(id)) || "Gegenstelle fehlt").join(" ↔ ")}`;
      await keepInTrash(client, "patch_outlets", main, ctx, name, { peers: peer.id === undefined ? [] : [peer] });
      skipped.push(`${name} (${why}, bleibt im Papierkorb)`);
    };
    const found = await client.query(`SELECT count(*)::int AS n FROM ports WHERE id = ANY($1::int[])`, [[a, b]]);
    if (found.rows[0].n !== 2) {
      await keep("ein Anschluss fehlt");
      continue;
    }
    const busy = await client.query(`SELECT 1 FROM patch_outlets WHERE port_id = ANY($1::int[]) FOR UPDATE`, [[a, b]]);
    if (busy.rows.length) {
      await keep("ein Ende ist inzwischen anders belegt");
      continue;
    }
    for (const r of rows) {
      const data = { ...r, port_id: mapPort(r.port_id), peer_port_id: mapPort(r.peer_port_id), location_id: null };
      if (data.id === undefined) delete data.id;
      await insertKeepingId(client, "patch_outlets", data);
    }
  }
  if (outlets.length) await restoreSequence(client, "patch_outlets");
  return skipped;
}

async function restoreRelations(client, relations, ownType, oldId, newId, customerId) {
  for (const rel of relations) {
    const isA = rel.a_type === ownType && Number(rel.a_id) === oldId;
    const otherType = isA ? rel.b_type : rel.a_type;
    const otherId = isA ? rel.b_id : rel.a_id;
    const otherTable = TABLE_BY_RELATION_TYPE[otherType];
    if (otherTable) {
      const exists = await client.query(`SELECT 1 FROM ${otherTable} WHERE id = $1`, [otherId]);
      if (exists.rows.length === 0) continue;
    }
    const aId = isA ? newId : rel.a_id;
    const bId = isA ? rel.b_id : newId;
    // Mit der alten Kennung, wenn sie frei ist: ein Tausch (rack-swap-routes.js) findet sie beim Zurücknehmen daran wieder.
    await insertKeepingId(client, "relations", {
      ...(rel.id ? { id: rel.id } : {}), customer_id: customerId, a_type: rel.a_type, a_id: aId, b_type: rel.b_type, b_id: bId,
      label: rel.label || "", created_by: rel.created_by || "", created_at: rel.created_at,
    }, { onConflict: "(a_type, a_id, b_type, b_id) DO NOTHING" });
  }
  if (relations.length) await restoreSequence(client, "relations");
}

async function restoreDocumentLinks(client, links, linkType, newId) {
  for (const l of links) {
    const doc = await client.query(`SELECT 1 FROM documents WHERE id = $1`, [l.document_id]);
    if (doc.rows.length === 0) continue;
    await client.query(
      `INSERT INTO document_links (document_id, entity_type, entity_id, created_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (document_id, entity_type, entity_id) DO NOTHING`,
      [l.document_id, linkType, newId, l.created_at]
    );
  }
}

// --- Verschieben ------------------------------------------------------------------------------

// Löscht Zeile `id` aus `table` und legt sie vorher vollständig (samt Tags/Kanten/Dokument-Links/
// Anhang-Zeilen, bei Geräten zusätzlich device_relations, bei Standort/Schrank/Rack-Gerät die
// Kinder aus CHILDREN) in record_trash ab — alles in der Transaktion des übergebenen `client` (der
// Aufrufer entscheidet über BEGIN/COMMIT, siehe moveToTrashTx und server.js' DELETE-Route).
// `taggable`/`entityType` kommen für die fünf Datensatztypen vom Aufrufer, weil sie dort ohnehin
// schon aus der RECORD_TYPE_REGISTRY bekannt sind — table-eigenes Wissen zieht dieses Modul selbst
// aus TABLE_META. `displayName` (optional) ist der Name in der Papierkorb-Liste, wenn die Zeile
// selbst keinen sprechenden Namen hat (Verbindung) oder er ohne Zusammenhang nichts sagt (WLAN).
//
// Gibt `null` zurück, wenn die Zeile gar nicht (mehr) existiert (derselbe "204, nichts zu tun"-Fall
// wie im bisherigen DELETE-Handler), sonst den geschriebenen Payload.
async function moveToTrash(client, { table, id, customerId, taggable, entityType, actor, displayName }) {
  const meta = assertAllowedTable(table);
  const tagType = taggable === undefined ? meta.taggable : taggable;
  const attType = entityType || meta.attachmentType || null;

  // Sperrreihenfolge wie in rack-room-routes.js: erst der Raum, dann der Schrank (sonst Deadlock mit einer Verschiebung
  // in derselben Reihe). Steht der Schrank inzwischen woanders, sperrt collect() den neuen Raum danach.
  if (table === "racks") {
    const pre = await client.query(`SELECT room_id FROM racks WHERE id = $1`, [id]);
    if (pre.rows.length && pre.rows[0].room_id != null) {
      await client.query(`SELECT id FROM rack_rooms WHERE id = $1 FOR UPDATE`, [pre.rows[0].room_id]);
    }
  }
  const { rows } = await client.query(`SELECT * FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
  if (rows.length === 0) return null;
  const row = rows[0];

  let tags = [];
  if (tagType) {
    const tagRes = await client.query(
      `SELECT tag_id FROM tag_assignments WHERE entity_type = $1 AND entity_id = $2`,
      [tagType, id]
    );
    tags = tagRes.rows.map((r) => r.tag_id);
  }

  const relations = await collectRelations(client, meta.relationType, id);
  const documentLinks = await collectDocumentLinks(client, meta.documentLinkType, id);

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

  const attachments = await collectAttachments(client, attType, id);
  const children = CHILDREN[table] ? await CHILDREN[table].collect(client, id, row) : undefined;

  const payload = { row, tags, relations, deviceRelations, attachments, documentLinks, nameField: meta.nameField };
  if (children) payload.children = children;
  if (displayName) payload.displayName = String(displayName).slice(0, 300);

  // Einfaches INSERT, kein Upsert (siehe Kopfkommentar: kein UNIQUE mehr auf (table_name,
  // record_id) seit Review Runde 1, Befund kritisch 1).
  const { rows: bin } = await client.query(
    `INSERT INTO record_trash (customer_id, table_name, record_id, payload, deleted_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [customerId, table, id, JSON.stringify(payload), actor || ""]
  );

  if (tagType) {
    await client.query(`DELETE FROM tag_assignments WHERE entity_type = $1 AND entity_id = $2`, [tagType, id]);
  }
  await deleteRelations(client, meta.relationType, id);
  await deleteDocumentLinks(client, meta.documentLinkType, id);
  if (attType) {
    await client.query(`DELETE FROM attachments WHERE entity_type = $1 AND entity_id = $2`, [attType, id]);
  }
  await client.query(`DELETE FROM ${table} WHERE id = $1`, [id]);

  // trashId steht nur in der Rückgabe, nicht im gespeicherten Eintrag: daran holen Rückgängig und Tausch genau diesen zurück.
  return Object.assign(payload, { trashId: bin[0].id });
}

// Dasselbe in einer eigenen Transaktion — für die Routen, die sonst nichts in derselben
// Transaktion schreiben (Standort, WLAN, Schrank, Rack-Gerät, Verbindung).
async function moveToTrashTx(pool, opts) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const payload = await moveToTrash(client, opts);
    await client.query("COMMIT");
    return payload;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Setzt die SERIAL-Sequenz einer Tabelle nie NIEDRIGER, als sie gerade steht (Review Runde 1,
// Befund wichtig 3): ein naives `setval(..., max(id))` nach dem Wiederherstellen einer NIEDRIGEN id
// würde die Sequenz zurückdrehen, wenn eine HÖHERE id noch (in einem anderen Papierkorbeintrag)
// aussteht — die nächste neu angelegte Zeile bekäme dann genau diese id zugewiesen und kollidierte
// beim späteren Wiederherstellen des anderen Eintrags. GREATEST(max(id), aktueller last_value, 1)
// hält die Sequenz auf dem höheren der beiden Werte. Steht sie schon hoch genug, bleibt sie unberührt: zwischen Lesen und setval kann
// jemand anders die nächste Kennung geholt haben, die gäbe es sonst zweimal.
async function restoreSequence(client, table) {
  const seqRes = await client.query(`SELECT pg_get_serial_sequence($1, 'id') AS seq`, [table]);
  const seqName = seqRes.rows[0].seq;
  if (!seqName) return; // jede der Tabellen hat eine id-SERIAL-Sequenz; nur zur Vorsicht.
  const maxRes = await client.query(`SELECT COALESCE(max(id), 0) AS max_id FROM ${table}`);
  const { last_value: last, is_called: used } = (await client.query(`SELECT last_value, is_called FROM ${seqName}`)).rows[0];
  const target = Number(maxRes.rows[0].max_id);
  if (target > Number(last) || (!used && target === Number(last))) await client.query(`SELECT setval($1::regclass, $2)`, [seqName, target]);
}

// Tabellen-eigene Vorprüfungen vor dem Einfügen (409 statt eines Datenbankfehlers oder eines
// still falschen Zustands).
// Gibt Hinweise zurück (Liste), die als „nicht wiederhergestellt“ gemeldet werden.
// `swapBack`: der Aufrufer nimmt einen Tausch zurück (rack-swap-routes.js); `ignoreDevices` machen in derselben Transaktion gleich Platz.
async function preflight(client, table, row, { ignoreDevices = [], swapBack = false, trashId = 0, customerId } = {}) {
  const notes = [];
  if (table === "racks") {
    // Raum (2026-12-20): ohne Raum keine Reihe und kein Platz. Mit Raum ans Ende der Reihe (der alte Platz ist
    // inzwischen meist von den aufgerückten Nachbarn belegt); gibt es die Reihe nicht mehr, in die letzte.
    if (row.room_id == null) {
      row.room_row = null;
      row.room_pos = null;
    } else {
      const room = await client.query(`SELECT name, row_names, location_id FROM rack_rooms WHERE id = $1 FOR UPDATE`, [row.room_id]);
      // Standort des Schranks weicht vom Standort des Raums ab (Raum inzwischen verlegt): ohne Raum zurück, nicht still umziehen.
      if (room.rows.length && R.locationChange(row, room.rows[0]) != null) {
        notes.push(`Raum „${room.rows[0].name}“ (der Raum steht inzwischen an einem anderen Standort)`);
        row.room_id = null;
        row.room_row = null;
        row.room_pos = null;
      } else {
        const rows = room.rows.length ? room.rows[0].row_names.length : 1;
        row.room_row = Math.min(Math.max(1, Number(row.room_row) || 1), rows);
        const { rows: n } = await client.query(
          `SELECT count(*)::int AS n FROM racks WHERE room_id = $1 AND room_row = $2`, [row.room_id, row.room_row]
        );
        row.room_pos = n[0].n + 1;
      }
    }
  }
  if (table === "devices" && !swapBack) {
    // Im Tausch ersetzt (rack-swap-routes.js): seine Kabel stecken am neuen Gerät, zurück kommt es nur mit ihnen zusammen.
    const { rows } = await client.query(`SELECT new_name FROM device_swaps WHERE status = 'fertig' AND (undo ->> 'trash_id')::int = $1`, [trashId]);
    if (rows.length) {
      throw new TrashConflictError(`Dieses Gerät wurde gegen „${rows[0].new_name}“ getauscht. Zurück kommt es mit allen Kabeln über das neue Gerät im Schrank: „⋯“, dann „Tausch zurücknehmen“.`);
    }
    // Der Tausch kann mit dem neuen Gerät selbst im Papierkorb liegen.
    const { rows: gone } = await client.query(
      `SELECT t.payload #>> '{row,name}' AS name FROM record_trash t
        WHERE t.table_name = 'devices' AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(COALESCE(t.payload #> '{children,swaps}', '[]'::jsonb)) s WHERE s ->> 'status' = 'fertig' AND (s #>> '{undo,trash_id}')::int = $1)
        LIMIT 1`,
      [trashId]
    );
    if (gone.length) throw new TrashConflictError(`Dieses Gerät wurde gegen „${gone[0].name}“ getauscht, das selbst im Papierkorb liegt. Bitte erst „${gone[0].name}“ zurückholen und dort den Tausch zurücknehmen („⋯“ am Gerät).`);
  }
  if (table === "devices" && row.shelf_id != null) {
    // Tischgerät: Platz auf dem Boden prüfen (gleiche Regeln wie beim Abstellen).
    // Der Boden muss im selben Schrank stehen (Abwehr in der Tiefe) und selbst ein Boden sein, kein Tischgerät.
    const shelfRes = await client.query(
      `SELECT * FROM devices WHERE id = $1 AND rack_id = $2 AND shelf_id IS NULL`, [row.shelf_id, row.rack_id]
    );
    if (shelfRes.rows.length === 0) throw new TrashConflictError("Der Fachboden dieses Geräts existiert nicht mehr oder steht in einem anderen Schrank.");
    const others = await client.query(
      `SELECT id, name, shelf_x_mm, width_mm, height_mm, depth_mm, library_model FROM devices WHERE shelf_id = $1 AND NOT (id = ANY($2::int[]))`, [row.shelf_id, ignoreDevices]
    );
    const problem = rackShelf.placementProblem(row, shelfRes.rows[0], others.rows, null);
    if (problem) throw new TrashConflictError(`Der Platz auf dem Fachboden ist inzwischen belegt oder passt nicht mehr: ${problem}`);
    // HE und Seite folgen dem Boden von heute, nicht dem Stand beim Löschen (der Boden kann inzwischen verschoben sein).
    row.position_u = shelfRes.rows[0].position_u;
    row.mount_side = shelfRes.rows[0].mount_side;
  } else if (table === "devices") {
    // Dieselbe Regel wie beim Einbauen: vorn und hinten auf einer HE geht, solange die Tiefen passen.
    const { rows: others } = await client.query(
      `SELECT id, name, position_u, height_u, mount_side, depth_mm, shelf_id FROM devices WHERE rack_id = $1 AND NOT (id = ANY($2::int[]))`, [row.rack_id, ignoreDevices]
    );
    const { height_u: rackHeight, depth_mm: rackDepth } = (await client.query(`SELECT height_u, depth_mm FROM racks WHERE id = $1`, [row.rack_id])).rows[0];
    if (row.position_u + row.height_u - 1 > rackHeight) throw new TrashConflictError(`Der Schrank ist inzwischen nur noch ${rackHeight} HE hoch, dieses Gerät saß auf HE ${row.position_u}.`);
    const conflict = rackModel.slotConflict(row, others, rackDepth);
    if (conflict) throw new TrashConflictError(`Der Platz im Schrank ist inzwischen belegt. ${rackModel.conflictMessage(conflict, row, rackDepth)} Bitte erst dort Platz schaffen.`);
  }
  if (table === "connections") {
    // Erst sperren, dann nachsehen (wie beim Stecken): sonst steckt gleichzeitig jemand ein zweites Kabel in denselben Anschluss.
    await client.query(`SELECT id FROM ports WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [[row.port_a_id, row.port_b_id]]);
    const { rows } = await client.query(
      `SELECT 1 FROM connections WHERE port_a_id = ANY($1::int[]) OR port_b_id = ANY($1::int[])`,
      [[row.port_a_id, row.port_b_id]]
    );
    if (rows.length > 0) throw new TrashConflictError("Mindestens ein Port dieser Verbindung ist inzwischen belegt.");
    const { rows: marked } = await client.query(`SELECT mark, mark_note FROM ports WHERE id = ANY($1::int[]) AND mark <> '' ORDER BY id`, [[row.port_a_id, row.port_b_id]]);
    if (marked.length) throw new TrashConflictError(`Ein Anschluss dieser Verbindung ist inzwischen ${rackPatch.markText(marked[0])}. Bitte erst die Markierung aufheben.`);
    const lost = await cableNumbers.settling(client, customerId)(row);
    if (lost) notes.push(lost);
  }
  if (table === "patch_outlets") {
    // Nie still überschreiben, Strecken nur als Ganzes (Review 3, W4).
    const ids = row.peer_port_id == null ? [row.port_id] : [row.port_id, row.peer_port_id];
    const { rows } = await client.query(`SELECT 1 FROM patch_outlets WHERE port_id = ANY($1::int[]) FOR UPDATE`, [ids]);
    if (rows.length > 0) {
      throw new TrashConflictError(row.peer_port_id == null
        ? "Hinten an diesem Port liegt inzwischen etwas anderes auf."
        : "An einem Ende dieser Strecke liegt inzwischen etwas anderes auf. Die Strecke kommt nur als Ganzes zurück.");
    }
  }
  return notes;
}

// Stellt einen Papierkorb-Eintrag wieder her — INSERT mit derselben id (SERIAL erlaubt das ohne
// OVERRIDING SYSTEM VALUE, das wäre nur für GENERATED ALWAYS AS IDENTITY nötig), restoreSequence()
// auf die Sequenz, Tags/Kanten/device_relations/Dokument-Links/Anhang-Zeilen und Kinder zurück,
// Trash-Zeile weg. Läuft in der Transaktion des übergebenen `client` — die Route
// (registerTrashRoutes) öffnet/schließt sie.
//
// Wirft TrashNotFoundError (→ 404) wenn der Eintrag fehlt oder sein Kunde inzwischen (soft-)gelöscht
// ist, TrashConflictError (→ 409) wenn die id inzwischen neu vergeben wurde oder ein Pflichtziel
// (Standort, Schrank, Port) fehlt.
async function restoreFromTrash(client, trashId, { ignoreDevices = [], swapBack = false } = {}) {
  // Gerät im Schrank: wie beim Einbauen zuerst den Schrank sperren. Sonst nimmt gleichzeitig jemand seinen Platz oder seinen Fachboden weg.
  await client.query(
    `SELECT id FROM racks WHERE id = (SELECT (payload #>> '{row,rack_id}')::int FROM record_trash WHERE id = $1 AND table_name = 'devices') FOR UPDATE`, [trashId]
  );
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
  const documentLinks = payload.documentLinks || [];
  const nameField = payload.nameField || meta.nameField;

  const collision = await client.query(`SELECT 1 FROM ${table} WHERE id = $1`, [recordId]);
  if (collision.rows.length > 0) {
    throw new TrashConflictError("Die Kennung ist inzwischen neu vergeben");
  }

  for (const ref of meta.requiredRefs || []) {
    if (ref.nullable && (row[ref.column] === null || row[ref.column] === undefined)) continue;
    const exists = await client.query(`SELECT 1 FROM ${ref.table} WHERE id = $1`, [row[ref.column]]);
    if (exists.rows.length === 0) throw new TrashConflictError(ref.message);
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

  const preflightNotes = await preflight(client, table, row, { ignoreDevices, swapBack, trashId, customerId: trashRow.customer_id });

  await insertRow(client, table, row);
  if (table === "connections") await rackPlan.followDevices(client, [recordId]);
  await restoreSequence(client, table);
  // Ein zusammengeführtes Gerät, das zurückkommt, ist wieder es selbst: seine Weiterleitung auf
  // den Behalter (device-merge.js, Migration 034) fällt weg (Review 2026-09-26).
  if (table === "general_devices") {
    await client.query(`DELETE FROM device_key_aliases WHERE old_id = $1`, [recordId]);
  }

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
  if (meta.relationType) {
    await restoreRelations(client, relations, meta.relationType, Number(recordId), Number(recordId), trashRow.customer_id);
  }
  if (meta.documentLinkType) {
    await restoreDocumentLinks(client, documentLinks, meta.documentLinkType, Number(recordId));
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

  let skipped = [...preflightNotes];
  const ctx = { recordId: Number(recordId), customerId: trashRow.customer_id, deletedBy: trashRow.deleted_by };
  if (CHILDREN[table] && payload.children) skipped.push(...((await CHILDREN[table].restore(client, payload.children, ctx)) || []));

  await client.query(`DELETE FROM record_trash WHERE id = $1`, [trashId]);

  return {
    table_name: table,
    record_id: recordId,
    customerId: trashRow.customer_id,
    customerName,
    name: payload.displayName || (nameField ? row[nameField] : "") || "",
    skipped,
    portMap: ctx.portMap, // Gerät: alte → neue Kennung seiner Anschlüsse
  };
}

// Papierkorb-Liste eines Kunden, neueste zuerst — nur wenn der Kunde existiert und nicht
// (soft-)gelöscht ist (derselbe Textbaustein wie überall sonst, lib/alive-customer.js). Holt NUR die
// für die Liste nötigen Spalten plus den einen berechneten Namenswert — nie den vollen Payload
// (der trägt Chiffrat und Tag/Kanten/Anhang-Arrays, die die Liste nicht braucht).
// scope: Kundenkreis der Anfrage (req.scope), für alive(column, scope) aus Paket P2.
async function listTrash(pool, customerId, scope) {
  const { rows } = await pool.query(
    `SELECT id, table_name, record_id, deleted_at, deleted_by,
            COALESCE(NULLIF(payload ->> 'displayName', ''), payload -> 'row' ->> (payload ->> 'nameField')) AS name
       FROM record_trash
      WHERE customer_id = $1 AND ${alive("customer_id", scope)} AND ${scope.sql("customer_id")}
      ORDER BY deleted_at DESC`,
    [customerId]
  );
  return rows;
}

// Alle Anhang-Dateinamen eines Payloads, auch die der Kinder (Rack-Geräte eines Schranks).
function payloadAttachmentFiles(payload) {
  const files = [];
  const add = (list) => {
    for (const att of list || []) if (att && att.filename) files.push(att.filename);
  };
  if (!payload) return files;
  add(payload.attachments);
  const children = payload.children || {};
  for (const d of children.devices || []) add(d.attachments);
  return files;
}

// Alle Stellen eines Payloads, die ein kundengebundenes Chiffrat tragen — für die Kundenübernahme
// (central-customers.js rekeyTrashForTakeover). `rowColumnsByTable` sagt, welche Spalten der
// Hauptzeile verschlüsselt sind (aus derselben Spaltenliste wie für die Fachtabellen); die Kinder
// kennt dieses Modul selbst (CHILD_ENCRYPTED). Ergebnis: [{ table, obj, column }] — `obj[column]`
// ist der Wert, der umgeschlüsselt und zurückgeschrieben wird.
function encryptedSlots(tableName, payload, rowColumnsByTable) {
  const slots = [];
  if (!payload) return slots;
  if (payload.row) {
    for (const column of (rowColumnsByTable && rowColumnsByTable.get(tableName)) || []) {
      slots.push({ table: tableName, obj: payload.row, column });
    }
  }
  const children = payload.children || {};
  if (children.networkOverview) {
    for (const column of CHILD_ENCRYPTED.networkOverview.columns) {
      slots.push({ table: CHILD_ENCRYPTED.networkOverview.table, obj: children.networkOverview, column });
    }
  }
  for (const w of children.wlans || []) {
    for (const column of CHILD_ENCRYPTED.wlans.columns) slots.push({ table: CHILD_ENCRYPTED.wlans.table, obj: w, column });
  }
  return slots;
}

// Objekte im Payload mit eigener customer_id-Spalte (bei einer Übernahme mit umzuhängen).
function customerIdHolders(payload) {
  if (!payload) return [];
  const out = [];
  if (payload.row) out.push(payload.row);
  const children = payload.children || {};
  if (children.networkOverview) out.push(children.networkOverview);
  // Dosen/Strecken (Gebäudeverkabelung) tragen eine eigene customer_id – als Kind eines Geräts/Schranks oder als Gegen-Zeile.
  for (const o of children.outlets || []) out.push(o);
  for (const o of children.peers || []) out.push(o);
  // Prüfungen vor Ort und Tausche (Schrank bzw. Gerät) ebenso.
  for (const o of [...(children.checks || []), ...(children.swaps || [])]) out.push(o);
  return out;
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
    for (const filename of payloadAttachmentFiles(r.payload)) {
      try {
        fs.unlinkSync(path.join(uploadsDir, path.basename(filename)));
      } catch (err) {
        // Kein Wurf mehr (Review Runde 3): ein EACCES/EBUSY an EINER Datei ließ den ganzen Lauf
        // abbrechen — alle noch nicht besuchten Papierkorb-Einträge blieben dann über ihre 30 Tage
        // hinaus liegen, und beim nächsten Lauf stolperte er über dieselbe Datei wieder. Der
        // Eintrag wird trotzdem gelöscht: die Datei ohne Zeile ist ein Restmüll-Problem, die Zeile
        // ohne Ablauf ein Datenschutz-Problem. Geloggt wird der Fehlercode und der Eintrag, nie
        // der Dateiname und nie ein Feldwert.
        if (err.code !== "ENOENT") {
          console.warn(`Papierkorb aufräumen: Anhang von Eintrag ${r.id} nicht löschbar (${err.code || "unbekannt"}).`);
        }
      }
    }
    await pool.query(`DELETE FROM record_trash WHERE id = $1`, [r.id]);
    purged++;
  }
  return purged;
}

// Anzeige-Wissen für die Typen, die nicht aus RECORD_TYPE_REGISTRY kommen (server.js hängt diese
// Liste an seine Registry an).
const EXTRA_REGISTRY = [
  { table: "locations", entityType: "location", entityLabel: "Standort" },
  { table: "wlans", entityType: "wlan", entityLabel: "WLAN" },
  { table: "racks", entityType: "rack", entityLabel: "Schrank" },
  { table: "rack_rooms", entityType: "rack_room", entityLabel: "Raum" },
  { table: "devices", entityType: "device", entityLabel: "Schrankgerät" },
  { table: "connections", entityType: "connection", entityLabel: "Verbindung" },
  { table: "patch_outlets", entityType: "patch_outlet", entityLabel: "Dose/Strecke" },
];

// Routen. `deps.registry` ist eine vom Aufrufer (server.js) aus RECORD_TYPE_REGISTRY abgeleitete
// Liste von { table, entityType, entityLabel, nameField, taggable, relationType } — dieses Modul
// selbst kennt nur, was zum Wiederherstellen/Aufräumen nötig ist (TABLE_META oben); entityLabel für
// die Anzeige lebt bewusst dort, wo auch die anderen Anzeige-Texte der Datensatztypen stehen.
function registerTrashRoutes(app, { pool, logAudit, currentUser, registry }) {
  // Wo ein zurückgeholtes Schrankgerät, Kabel oder eine Dose sitzt: derselbe Wortlaut wie beim Stecken und Einbauen, damit „Änderungen in
  // diesem Schrank“ auch das Zurückholen findet. Fehlt die Angabe, fehlt sie nur im Verlauf.
  async function rackPlace({ table_name: table, record_id: id }) {
    if (table === "connections") {
      const { rows: [c] } = await pool.query(`SELECT id, port_a_id, port_b_id, end_device_id, end_name, end_room FROM connections WHERE id = $1`, [id]);
      return c ? cableLog.cablePlace(...(await cableLog.describeCable(pool, c))) : "";
    }
    const from = {
      devices: `devices d JOIN racks r ON r.id = d.rack_id WHERE d.id = $1`,
      patch_outlets: `patch_outlets o JOIN ports p ON p.id = o.port_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id WHERE o.id = $1`,
    }[table];
    if (!from) return "";
    const { rows: [r] } = await pool.query(`SELECT r.name FROM ${from}`, [id]);
    return cableLog.inRack(r && r.name);
  }
  const byTable = new Map([...EXTRA_REGISTRY, ...(registry || [])].map((r) => [r.table, r]));

  app.get("/api/customers/:id/trash", async (req, res) => {
    // Unbekannter oder (soft-)gelöschter Kunde → 404, nicht stillschweigend eine leere Liste
    // (Review Runde 1, Befund Minor 8) — dasselbe Muster wie customerNameOf()'s Aufrufer überall
    // sonst in server.js.
    const custRes = await pool.query(`SELECT name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [
      req.params.id,
    ]);
    if (custRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });

    const rows = await listTrash(pool, req.params.id, req.scope);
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

  app.post("/api/trash/:id/restore", retrying(async (req, res) => {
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
      // Eindeutigkeit beim COMMIT (z. B. Schrankplatz im Raum, während der Ausrollphase auch mit altem Stand): als Konflikt melden,
      // nichts ist halb wiederhergestellt (ROLLBACK oben).
      if (err && err.code === "23505") return res.status(409).json({ error: "Der Platz oder Name ist inzwischen belegt. Bitte die Ansicht neu laden und noch einmal versuchen." });
      if (err && err.code === "23503") return res.status(409).json({ error: "Wozu dieser Eintrag gehört, wurde gerade gelöscht. Bitte die Ansicht neu laden." });
      throw err;
    } finally {
      client.release();
    }
    const meta = byTable.get(result.table_name);
    const notes = [];
    if (result.table_name === "general_devices") {
      notes.push("RMM-Bezüge (Checks, Vorschläge, Agent-Zuordnung) werden dabei nicht wiederhergestellt.");
    }
    if (result.skipped.length > 0) notes.push(`Nicht wiederhergestellt: ${result.skipped.join(", ")}.`);
    // Auditdetail trägt NUR den Namenswert und ggf. kurze Hinweise — nie das Chiffrat, nie die
    // ganze Zeile (dieselbe Zurückhaltung wie bei "updated" im bisherigen registerRecordType).
    const place = await rackPlace(result).catch(() => "");
    await logAudit(pool, {
      customerId: result.customerId,
      customerName: result.customerName,
      entityType: meta ? meta.entityType : result.table_name,
      entityName: result.name || (meta ? meta.entityLabel : ""),
      action: "restored",
      detail: [notes.join(" "), place].filter(Boolean).join(" · "),
      actor: currentUser(req),
    });
    // `skipped` nur, wenn etwas fehlt — die bisherige Antwortform bleibt sonst unverändert.
    res.status(200).json({
      table_name: result.table_name,
      record_id: result.record_id,
      ...(result.skipped.length > 0 ? { skipped: result.skipped } : {}),
    });
  }));
}

module.exports = {
  ALLOWED_TABLES,
  RELATION_TYPE_BY_TABLE,
  LOCATION_BACKREF_TABLES,
  EXTRA_REGISTRY,
  TrashNotFoundError,
  TrashConflictError,
  moveToTrash,
  moveToTrashTx,
  restoreFromTrash,
  listTrash,
  purgeTrash,
  payloadAttachmentFiles,
  encryptedSlots,
  customerIdHolders,
  childCounts: (table, children) => (CHILDREN[table] && children ? CHILDREN[table].counts(children) : {}),
  registerTrashRoutes,
  // nur für Tests ohne Datenbank (Sperrreihenfolge, Standort beim Wiederherstellen)
  _test: { preflight, CHILDREN },
};
