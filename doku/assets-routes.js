// Flexible Assets, Verknüpfungen und das Ablauf-Dashboard — HTTP-Schicht.
//
// Eigenes Modul nach dem Muster von documents-routes.js: Rechteprüfung, Audit und
// Benutzerermittlung kommen wie dort von server.js herein, damit es weiterhin genau eine
// Rechteprüfung und genau ein Audit gibt.
//
// Rechte:
//   Lesen       wie jedes andere Kundenlesen. Auch "doku-no-secrets" sieht Assets vollständig — in
//               einem Asset steht kein Geheimnis (siehe Migration 015), genau wie bei Dokumenten.
//   Schreiben   über die globale Schreibsperre in server.js: jedes POST/PATCH/DELETE unter /api/
//               ist für "doku-readonly" schon dort zu Ende. Hier steht deshalb KEINE zweite
//               Schreibprüfung — eine doppelte wäre eine zweite Stelle, die falsch sein kann.
//   Asset-Typen bearbeiten nur "admins" — dieselbe Begründung und dieselbe Prüfung wie bei den
//               Dokumentvorlagen in documents-routes.js: ein Typ wirkt bei allen Kunden.
"use strict";

const assets = require("./assets");
const docs = require("./documents");
const { attachmentHeader } = require("./lib/content-disposition");
const deadlineReminder = require("./lib/deadline-reminder");
const warranty = require("./lib/warranty");
const rackCheckDue = require("./lib/rack-check-due");

// Muss WÖRTLICH dem Indexausdruck aus 015_assets_relations.sql entsprechen, sonst liest Postgres
// die Tabelle vollständig statt den GIN-Index zu benutzen (dieselbe Falle wie DOC_TSVECTOR).
const ASSET_TSVECTOR =
  `(to_tsvector('german', coalesce(a.name, '')) || jsonb_to_tsvector('german', a.values_json, '["string", "numeric"]'::jsonb))`;

// "Wem gehört dieses Ziel?" — ohne diese Prüfung könnte eine Verknüpfung quer über Kundengrenzen
// zeigen und die Geräteansicht eines Kunden ein fremdes Asset anzeigen. Bezeichner stammen
// ausschließlich aus dieser Konstante, nie aus der Anfrage.
const OWNER_SQL = {
  device: `SELECT r.customer_id FROM devices dv JOIN racks r ON r.id = dv.rack_id WHERE dv.id = $1`,
  general_device: `SELECT customer_id FROM general_devices WHERE id = $1`,
  credential: `SELECT customer_id FROM access_credentials WHERE id = $1`,
  license: `SELECT customer_id FROM licenses WHERE id = $1`,
  location: `SELECT customer_id FROM locations WHERE id = $1`,
  document: `SELECT customer_id FROM documents WHERE id = $1 AND deleted_at IS NULL`,
  asset: `SELECT customer_id FROM assets WHERE id = $1 AND deleted_at IS NULL`,
  it_user: `SELECT customer_id FROM it_users WHERE id = $1`,
  // Fristen-Überschreibung für die Verlängerung eines M365-Abonnements (Migration 037).
  m365: `SELECT customer_id FROM m365_subscriptions WHERE id = $1`,
  // Fristen-Überschreibung für ein Garantieende (Migration 064, Paket P17 fristen): das Gerät.
  warranty: `SELECT customer_id FROM general_devices WHERE id = $1`,
  // Fristen-Überschreibung für die Prüfung eines Schranks vor Ort (Migration 202612251800): der Schrank.
  rackcheck: `SELECT customer_id FROM racks WHERE id = $1`,
};

// Namen für die Anzeige. rack_id kommt nur bei Rack-Geräten mit: die Schrank-Ansicht adressiert den
// Schrank, nicht das Gerät darin.
const NAME_SQL = {
  device: `SELECT dv.id, dv.name, r.id AS rack_id FROM devices dv JOIN racks r ON r.id = dv.rack_id WHERE dv.id = ANY($1::int[])`,
  general_device: `SELECT id, name FROM general_devices WHERE id = ANY($1::int[])`,
  credential: `SELECT id, anwendung AS name FROM access_credentials WHERE id = ANY($1::int[])`,
  license: `SELECT id, produkt AS name FROM licenses WHERE id = ANY($1::int[])`,
  location: `SELECT id, name FROM locations WHERE id = ANY($1::int[])`,
  document: `SELECT id, title AS name FROM documents WHERE id = ANY($1::int[]) AND deleted_at IS NULL`,
  asset: `SELECT id, name FROM assets WHERE id = ANY($1::int[]) AND deleted_at IS NULL`,
  // it_users hat keine eigene Namensspalte — der Anmeldename IST der Name; die E-Mail-Adresse
  // springt nur ein, wenn er leer ist (beides kommt aus dem Import und beides kann fehlen).
  it_user: `SELECT id, coalesce(nullif(btrim(benutzer), ''), nullif(btrim(email), ''), '') AS name FROM it_users WHERE id = ANY($1::int[])`,
};

const ASSET_LIST_COLUMNS = `a.id, a.customer_id, a.type_id, a.name, a.values_json, a.tags_json, a.notes,
                            a.created_by, a.updated_by, a.created_at, a.updated_at, a.deleted_at, a.deleted_by`;

// --- Verweisfelder eines Assets ------------------------------------------------------------------
//
// Welche Werte zeigen auf ein anderes Ding? Genau eine Stelle dafür, benutzt von der Liste, der
// Detailansicht und dem CSV-Export — alle drei brauchen dieselbe Zuordnung Feld → Ziel.
// `mapKey` ist der Schlüssel, unter dem resolveNames das Ziel ablegt.
function refTargetsOf(fields, values) {
  const out = [];
  for (const field of Array.isArray(fields) ? fields : []) {
    const value = (values || {})[field.key];
    if (value === undefined || value === null || value === "") continue;
    if (field.type === "device_ref") {
      const m = /^(general_device|device):([1-9]\d*)$/.exec(String(value));
      // Ein Wert, der nicht passt, kann nur aus einer Zeit vor der Prüfung stammen — dann lieber
      // gar kein Verweis als ein Link ins Leere.
      if (m) out.push({ key: field.key, type: m[1], id: Number(m[2]), mapKey: `${m[1]}:${m[2]}` });
    } else if (field.type === "document_ref") {
      const id = Number(value);
      if (Number.isInteger(id) && id > 0) out.push({ key: field.key, type: "document", id, mapKey: `document:${id}` });
    }
  }
  return out;
}

// --- Namensauflösung, von mehreren Routen benutzt -----------------------------------------------
//
// `wanted` ist eine Liste von {type, id}. Zurück kommt eine Map "typ:id" -> {name, rack_id}.
// Ein Ziel, das es nicht mehr gibt, fehlt in der Map — der Aufrufer zeigt die Zeile dann nicht bzw.
// schreibt "(entfernt)".
async function resolveNames(pool, wanted) {
  const byType = new Map();
  for (const w of wanted) {
    if (!NAME_SQL[w.type]) continue;
    if (!byType.has(w.type)) byType.set(w.type, new Set());
    byType.get(w.type).add(Number(w.id));
  }
  const out = new Map();
  for (const [type, ids] of byType) {
    const { rows } = await pool.query(NAME_SQL[type], [[...ids]]);
    for (const row of rows) out.set(`${type}:${row.id}`, { name: row.name || "", rackId: row.rack_id || null });
  }
  return out;
}

// Ein aufgelöster Verweis, wie ihn die Oberfläche braucht. Ein Ziel, das es nicht mehr gibt, kommt
// mit leerem Namen zurück statt gar nicht — die Oberfläche schreibt dann "(entfernt)" und
// verschweigt das Feld nicht.
function refDisplay(target, names, customerId) {
  const found = names.get(target.mapKey);
  return {
    type: target.type,
    id: target.id,
    name: found ? found.name : "",
    href: found ? assets.relationHref(target.type, target.id, customerId, found.rackId) : "",
  };
}

// --- Ablaufende Assets, auch von server.js benutzt (Kunden-Dashboard) ----------------------------
//
// Gelesen werden nur Assets, deren TYP überhaupt ein Ablauffeld hat — ohne diese Einschränkung
// liefe die Abfrage über jedes Asset jedes Kunden, nur um in JavaScript festzustellen, dass dort
// nichts abläuft.
// `activeOnly` (Fristen-Erinnerungen, Welle 3 Paket I): zusätzlich zum Papierkorb (deleted_at,
// immer aktiv) auch inaktive Kunden (active=false, z. B. im Kundenstamm zusammengeführt/gelöscht)
// ausschließen. Nur für den Erinnerungs-Takt gesetzt — das Ablauf-Dashboard selbst zeigt weiterhin
// auch inaktive Kunden, wie jede andere Ansicht in doku (Kundenliste blendet sie standardmäßig
// aus, zeigt sie aber auf Wunsch).
async function expiringAssets(pool, { days, customerId, today, activeOnly } = {}) {
  const window = Number.isInteger(days) ? days : 90;
  const params = [];
  let filter = "";
  if (customerId) {
    params.push(customerId);
    filter = ` AND a.customer_id = $${params.length}`;
  }
  const { rows } = await pool.query(
    `SELECT ${ASSET_LIST_COLUMNS}, t.name AS type_name, t.icon, t.fields_json, c.name AS customer_name
       FROM assets a
       JOIN asset_types t ON t.id = a.type_id
       JOIN customers c ON c.id = a.customer_id
      WHERE a.deleted_at IS NULL AND c.deleted_at IS NULL
        AND t.fields_json @> '[{"expires": true}]'::jsonb${activeOnly ? " AND c.active" : ""}${filter}`,
    params
  );

  const items = [];
  for (const row of rows) {
    for (const entry of assets.expiryEntries(row.fields_json, row, today)) {
      if (entry.daysLeft === null || entry.daysLeft > window) continue;
      items.push({
        kind: "asset",
        id: row.id,
        // fieldKey/typeId (Fristen-Erinnerungen): identifizieren die Frist eindeutig — ein
        // Asset kann mehrere Ablauffelder haben (assets.expiryEntries liefert dann mehrere
        // Einträge für dieselbe row.id), und die Vorlaufstufen gelten je Asset-TYP.
        fieldKey: entry.key,
        typeId: row.type_id,
        customerId: row.customer_id,
        customer: row.customer_name,
        typeName: row.type_name,
        icon: row.icon,
        title: row.name,
        field: entry.label,
        date: entry.date,
        daysLeft: entry.daysLeft,
        word: entry.word,
        level: entry.level,
        url: `/kunden/${row.customer_id}/assets/${row.id}`,
      });
    }
  }
  return items;
}

// --- Zusammengeführte Ablaufliste, auch vom Fristen-Erinnerungs-Takt benutzt --------------------
//
// Eine Stelle für drei Aufrufer: GET /api/ablauf (Anzeige), der Fristen-Erinnerungs-Takt
// (lib/deadline-reminder.js) und die Fristen-Leiste (fristen-ui.js, über GET /api/ablauf). Der
// Wochen-Digest (lib/deadline-digest.js) bleibt bewusst außen vor — er hat seine eigene, schlankere
// Abbildung ohne fieldKey/typeId, weil er nur zusammenfasst und nichts protokolliert.
//
// id/fieldKey identifizieren eine Frist eindeutig (ein Asset kann mehrere Ablauffelder haben);
// typeId trägt nur ein Asset (License/Zugangsdaten haben genau eine "Fristart", siehe
// deadlineReminder.fristartKey). `activeOnly` s. expiringAssets oben — greift hier für alle drei
// Quellen gleich durch.
async function collectAblaufItems(pool, { days, customerId, kind, expiringLicenses, expiringCredentials, activeOnly } = {}) {
  const wantAssets = !kind || kind === "asset";
  const wantLicenses = !kind || kind === "license";
  const wantCredentials = !kind || kind === "credential";
  // Verlängerung der Microsoft-365-Abonnements (M365-Import, Migration 037) — kommt direkt aus
  // lib/m365-sync.js, dort liegt die einzige Abfrage dafür.
  const wantM365 = !kind || kind === "m365";
  // Garantieende der Geräte (Paket P17 fristen, lib/warranty.js): eigene Fristart 'warranty'.
  const wantWarranty = !kind || kind === "warranty";
  // Nächste Prüfung eines Schranks vor Ort (lib/rack-check-due.js): Fristart 'rackcheck', überfällig bleibt sie stehen.
  const wantRackChecks = !kind || kind === "rackcheck";

  const [assetItems, licenseRows, credentialRows, m365Rows, warrantyRows, rackCheckRows] = await Promise.all([
    wantAssets ? expiringAssets(pool, { days, customerId, activeOnly }) : [],
    wantLicenses && typeof expiringLicenses === "function" ? expiringLicenses(days, customerId, activeOnly) : [],
    wantCredentials && typeof expiringCredentials === "function" ? expiringCredentials(days, customerId, activeOnly) : [],
    wantM365 ? require("./lib/m365-sync").expiringSubscriptions(pool, { days, customerId, activeOnly }) : [],
    wantWarranty ? warranty.expiringWarranties(pool, { days, customerId, activeOnly }) : [],
    wantRackChecks ? rackCheckDue.expiringRackChecks(pool, { days, customerId, activeOnly }) : [],
  ]);
  const warrantyItems = (warrantyRows || []).map((w) => warranty.toAblaufItem(w));
  const rackCheckItems = (rackCheckRows || []).map((r) => rackCheckDue.toAblaufItem(r));

  const m365Items = (m365Rows || []).map((s) => {
    const daysLeft = assets.daysUntil(s.date);
    return {
      kind: "m365",
      id: s.id,
      fieldKey: "verlaengerung",
      typeId: null,
      customerId: s.customer_id,
      customer: s.customer_name,
      typeName: "Microsoft 365",
      icon: "file-text",
      title: s.friendly_name || s.sku_part_number || "(Abonnement)",
      field: `Verlängerung (${s.enabled_units} ${Number(s.enabled_units) === 1 ? "Lizenz" : "Lizenzen"})`,
      date: s.date,
      daysLeft,
      word: assets.expiryWord(daysLeft),
      level: assets.expiryLevel(daysLeft),
      url: `/kunden/${s.customer_id}/it-doku?tab=m365`,
    };
  });

  const licenseItems = (licenseRows || []).map((l) => {
    const daysLeft = assets.daysUntil(l.ablaufdatum);
    return {
      kind: "license",
      id: l.id,
      fieldKey: "ablaufdatum",
      typeId: null,
      customerId: l.customer_id,
      customer: l.customer_name,
      typeName: "Lizenz",
      icon: "file-text",
      title: l.produkt || "(ohne Produkt)",
      field: "Ablaufdatum",
      date: l.ablaufdatum,
      daysLeft,
      word: assets.expiryWord(daysLeft),
      level: assets.expiryLevel(daysLeft),
      url: `/kunden/${l.customer_id}/it-doku?tab=licenses`,
    };
  });

  const credentialItems = (credentialRows || []).map((c) => {
    const daysLeft = assets.daysUntil(c.rotate_date);
    return {
      kind: "credential",
      id: c.id,
      fieldKey: "rotation",
      typeId: null,
      customerId: c.customer_id,
      customer: c.customer_name,
      typeName: "Zugang",
      icon: "lock",
      title: c.anwendung || "(ohne Anwendung)",
      field: "Erneuerung fällig",
      date: c.rotate_date,
      daysLeft,
      word: assets.expiryWord(daysLeft),
      level: assets.expiryLevel(daysLeft),
      url: `/kunden/${c.customer_id}/zugaenge`,
    };
  });

  return [...assetItems, ...licenseItems, ...credentialItems, ...m365Items, ...warrantyItems, ...rackCheckItems].sort(
    (a, b) => String(a.date).localeCompare(String(b.date)) || a.customer.localeCompare(b.customer, "de")
  );
}

// --- Volltextsuche für die globale Suche in server.js --------------------------------------------
// Gleiche Rückgabeform wie die übrigen Treffer dort ({ type, label, customerId, customerName, link }).
// scope (Kundenkreis, P1): req.scope der Anfrage; ohne (Tests, Console bis P6) ungefiltert.
async function searchAssets(pool, q, limit, scope = null) {
  const { rows } = await pool.query(
    `SELECT a.id, a.name, a.customer_id, t.name AS type_name, c.name AS customer_name
       FROM assets a
       JOIN asset_types t ON t.id = a.type_id
       JOIN customers c ON c.id = a.customer_id
      WHERE a.deleted_at IS NULL AND c.deleted_at IS NULL AND ${scope ? scope.sql("a.customer_id") : "TRUE"}
        AND (${ASSET_TSVECTOR} @@ websearch_to_tsquery('german', $1) OR a.name ILIKE $2)
      ORDER BY ts_rank(${ASSET_TSVECTOR}, websearch_to_tsquery('german', $1)) DESC, lower(a.name)
      LIMIT $3`,
    [q, `%${q}%`, Number.isInteger(limit) ? limit : 10]
  );
  return rows.map((r) => ({
    type: "Asset",
    label: `${r.name} (${r.type_name})`,
    customerId: r.customer_id,
    customerName: r.customer_name,
    link: `/kunden/${r.customer_id}/assets/${r.id}`,
  }));
}

// --- Verknüpfungen einer Sache, auch von server.js benutzt ----------------------------------------
//
// Beide Richtungen der relations-Tabelle UND die bestehenden document_links (Migration 014). Kein
// Datenumzug: eine alte Dokumentverknüpfung bleibt eine Dokumentverknüpfung und wird hier nur
// mitgezeigt — `source` sagt der Oberfläche, an welchen Endpunkt ein "entfernen" gehen muss.
async function relatedFor(pool, type, id, customerId) {
  const anchorId = Number(id);
  const rows = [];

  const rel = await pool.query(
    `SELECT id, a_type, a_id, b_type, b_id, label, created_by, created_at, customer_id
       FROM relations
      WHERE (a_type = $1 AND a_id = $2) OR (b_type = $1 AND b_id = $2)
      ORDER BY id`,
    [type, anchorId]
  );
  for (const r of rel.rows) {
    const mine = r.a_type === type && r.a_id === anchorId;
    rows.push({
      source: "relation",
      id: r.id,
      type: mine ? r.b_type : r.a_type,
      entityId: mine ? r.b_id : r.a_id,
      label: r.label || "",
      customerId: r.customer_id,
    });
  }

  // document_links: ist der Anker selbst ein Dokument, hängen seine Ziele daran; ist er eines der
  // sechs verknüpfbaren Dinge, hängen Dokumente an ihm.
  if (type === "document") {
    const { rows: links } = await pool.query(
      `SELECT id, entity_type, entity_id FROM document_links WHERE document_id = $1 ORDER BY id`,
      [anchorId]
    );
    for (const l of links) {
      rows.push({ source: "document_link", id: l.id, type: l.entity_type, entityId: l.entity_id, label: "", customerId });
    }
  }
  if (docs.LINK_TYPES.includes(type)) {
    const { rows: links } = await pool.query(
      `SELECT l.id, l.document_id FROM document_links l JOIN documents d ON d.id = l.document_id
        WHERE l.entity_type = $1 AND l.entity_id = $2 AND d.deleted_at IS NULL ORDER BY l.id`,
      [type, anchorId]
    );
    for (const l of links) {
      rows.push({ source: "document_link", id: l.id, type: "document", entityId: l.document_id, label: "", customerId });
    }
  }

  // resolveNames will {type, id} DES ZIELS — `row.id` ist hier aber die Kennung der KANTE
  // (relations.id bzw. document_links.id). Ohne diese Umformung schlägt die Auflösung unter
  // "typ:kanten-id" nach und der Treffer fehlt unter "typ:ziel-id": die Gegenseite einer
  // Verknüpfung blieb dann unsichtbar (fiel nur nicht auf, solange beide Kennungen zufällig
  // gleich waren).
  const names = await resolveNames(pool, rows.map((r) => ({ type: r.type, id: r.entityId })));
  const seen = new Set();
  const items = [];
  for (const row of rows) {
    const key = `${row.type}:${row.entityId}`;
    const target = names.get(key);
    if (!target) continue; // Ziel gelöscht: die verwaiste Zeile wird einfach nicht gezeigt
    // Dieselbe Kante zweimal (eine alte document_links-Zeile und eine neue relations-Zeile) wird
    // einmal gezeigt. POST /api/relations lehnt so etwas zwar schon ab; diese Zeile ist das Netz
    // darunter, damit eine Altlast die Liste nicht verdoppelt.
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      source: row.source,
      id: row.id,
      type: row.type,
      typeLabel: assets.RELATION_TARGETS[row.type] ? assets.RELATION_TARGETS[row.type].label : row.type,
      entityId: row.entityId,
      name: target.name || "(ohne Namen)",
      label: row.label,
      href: assets.relationHref(row.type, row.entityId, row.customerId || customerId, target.rackId),
    });
  }
  return items.sort((a, b) => a.typeLabel.localeCompare(b.typeLabel, "de") || a.name.localeCompare(b.name, "de"));
}

function register(app, { pool, logAudit, currentUser, isAdminReq, customerNameOf, viaAssistant, expiringLicenses, expiringCredentials, registerAttachmentRoutes }) {
  const via = typeof viaAssistant === "function" ? viaAssistant : (req, detail) => detail;

  // Anhänge (Spezifikation Runde 3 §4.2): dieselbe Registrierung wie bei den fünf Datensatztypen in
  // server.js, hier für Assets — entity_type 'asset'. Eigene Abfrage statt OWNER_SQL.asset (das
  // andere Aufrufer unten für die reine Existenzprüfung brauchen): name zusätzlich, für den
  // Verlaufseintrag der Anhang-Routen (attachments-routes.js). deleted_at IS NULL wie dort — ein
  // Asset im Papierkorb nimmt keine neuen Anhänge mehr an.
  if (typeof registerAttachmentRoutes === "function") {
    registerAttachmentRoutes(
      "assets", "asset",
      (id) => pool.query(
        `SELECT customer_id, name FROM assets WHERE id = $1 AND deleted_at IS NULL`, [id]
      ).then((r) => r.rows[0] || null),
      "Asset"
    );
  }

  // Wie requireAdmin in documents-routes.js — dieselbe Begründung, andere Meldung.
  function requireAdmin(req, res) {
    if (isAdminReq(req)) return true;
    logAudit(pool, {
      entityType: "request", entityName: `${req.method} ${req.path}`, action: "denied",
      detail: "Asset-Typen bearbeiten ist Administratoren vorbehalten", actor: currentUser(req), result: "denied",
    }).catch((e) => console.error("audit:", e.message));
    res.status(403).json({ error: "Asset-Typen dürfen nur Administratoren bearbeiten." });
    return false;
  }

  async function auditAsset(customerId, name, action, detail, actor) {
    await logAudit(pool, {
      customerId, customerName: await customerNameOf(customerId),
      entityType: "asset", entityName: name, action, detail: detail || "", actor,
    });
  }

  async function loadType(id) {
    const { rows } = await pool.query(`SELECT * FROM asset_types WHERE id = $1`, [id]);
    return rows[0] || null;
  }

  async function loadAsset(id, { includeDeleted } = {}) {
    const { rows } = await pool.query(
      `SELECT ${ASSET_LIST_COLUMNS}, t.name AS type_name, t.icon, t.fields_json, t.archived AS type_archived,
              c.name AS customer_name
         FROM assets a
         JOIN asset_types t ON t.id = a.type_id
         JOIN customers c ON c.id = a.customer_id
        WHERE a.id = $1 ${includeDeleted ? "" : "AND a.deleted_at IS NULL"}`,
      [id]
    );
    return rows[0] || null;
  }

  // Prüft die in validateValues erkannten Verweise: zeigt jeder auf etwas, das es gibt UND das
  // demselben Kunden gehört? Ein Verweis auf ein fremdes Gerät wäre ein kundenübergreifendes Leck.
  async function checkRefs(refs, customerId) {
    for (const ref of refs) {
      const sql = OWNER_SQL[ref.kind];
      if (!sql) return `„${ref.label}“ zeigt auf eine unbekannte Art von Ziel.`;
      const { rows } = await pool.query(sql, [ref.id]);
      if (rows.length === 0) return `Das Ziel von „${ref.label}“ gibt es nicht (mehr).`;
      if (Number(rows[0].customer_id) !== Number(customerId)) {
        return `Das Ziel von „${ref.label}“ gehört zu einem anderen Kunden.`;
      }
    }
    return null;
  }

  // Löst die Verweisfelder eines Assets für die Anzeige auf (Name plus Sprungziel).
  async function resolveAssetRefs(asset) {
    const targets = refTargetsOf(asset.fields_json, asset.values_json);
    if (targets.length === 0) return {};
    const names = await resolveNames(pool, targets);
    const out = {};
    for (const t of targets) out[t.key] = refDisplay(t, names, asset.customer_id);
    return out;
  }

  // ===============================================================================================
  // Asset-Typen
  // ===============================================================================================

  app.get("/api/asset-types", async (req, res) => {
    const withArchived = String(req.query.archived || "") === "1";
    const { rows } = await pool.query(
      `SELECT t.*, (SELECT count(*)::int FROM assets a WHERE a.type_id = t.id AND a.deleted_at IS NULL) AS asset_count
         FROM asset_types t
        ${withArchived ? "" : "WHERE t.archived = false"}
        ORDER BY t.archived, t.sort_order, lower(t.name)`
    );
    res.json({ items: rows, canEdit: isAdminReq(req), icons: assets.ASSET_ICONS, fieldTypes: assets.FIELD_TYPES });
  });

  app.post("/api/asset-types", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const name = assets.normalizeTypeName(req.body.name);
    if (!name) return res.status(400).json({ error: "Name fehlt." });
    const parsed = assets.parseFields(req.body.fields === undefined ? [] : req.body.fields);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    const clash = await pool.query(`SELECT 1 FROM asset_types WHERE lower(name) = lower($1)`, [name]);
    if (clash.rows.length > 0) return res.status(409).json({ error: "Einen Typ dieses Namens gibt es bereits." });

    const actor = currentUser(req);
    const { rows } = await pool.query(
      `INSERT INTO asset_types (name, icon, description, fields_json, sort_order, created_by)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6) RETURNING *`,
      [
        name,
        assets.normalizeIcon(req.body.icon),
        assets.normalizeTypeDescription(req.body.description),
        JSON.stringify(parsed.fields),
        assets.normalizeSortOrder(req.body.sort_order, 100),
        actor,
      ]
    );
    await logAudit(pool, { entityType: "asset_type", entityName: name, action: "created", actor });
    res.status(201).json({ type: rows[0] });
  });

  app.patch("/api/asset-types/:id", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const type = await loadType(req.params.id);
    if (!type) return res.status(404).json({ error: "Typ nicht gefunden" });

    const name = req.body.name !== undefined ? assets.normalizeTypeName(req.body.name) : type.name;
    if (!name) return res.status(400).json({ error: "Name fehlt." });
    const clash = await pool.query(`SELECT 1 FROM asset_types WHERE lower(name) = lower($1) AND id <> $2`, [name, type.id]);
    if (clash.rows.length > 0) return res.status(409).json({ error: "Einen Typ dieses Namens gibt es bereits." });

    // Die Felder werden vollständig ersetzt, nicht zusammengeführt: der Feld-Editor schickt immer
    // die ganze Liste, und ein "füge hinzu"-Verhalten machte das Entfernen eines Feldes unmöglich.
    let fields = type.fields_json;
    if (req.body.fields !== undefined) {
      const parsed = assets.parseFields(req.body.fields);
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });
      fields = parsed.fields;
    }

    const { rows } = await pool.query(
      `UPDATE asset_types SET name = $1, icon = $2, description = $3, fields_json = $4::jsonb,
                              sort_order = $5, archived = $6, updated_at = now()
        WHERE id = $7 RETURNING *`,
      [
        name,
        req.body.icon !== undefined ? assets.normalizeIcon(req.body.icon) : type.icon,
        req.body.description !== undefined ? assets.normalizeTypeDescription(req.body.description) : type.description,
        JSON.stringify(fields),
        req.body.sort_order !== undefined ? assets.normalizeSortOrder(req.body.sort_order, type.sort_order) : type.sort_order,
        req.body.archived !== undefined ? !!req.body.archived : type.archived,
        type.id,
      ]
    );
    await logAudit(pool, { entityType: "asset_type", entityName: name, action: "updated", actor: currentUser(req) });
    res.json({ type: rows[0] });
  });

  // Ein Typ mit Assets ist NICHT löschbar — auch nicht, wenn die Assets im Papierkorb liegen: ein
  // wiederhergestelltes Asset ohne seinen Typ wäre eine Zeile ohne Bedeutung. Stattdessen
  // archivieren (PATCH archived=true), dann verschwindet er aus der Auswahl und bleibt lesbar.
  app.delete("/api/asset-types/:id", async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const type = await loadType(req.params.id);
    if (!type) return res.status(204).end();
    const used = await pool.query(`SELECT count(*)::int AS n FROM assets WHERE type_id = $1`, [type.id]);
    if (used.rows[0].n > 0) {
      return res.status(409).json({
        error: `An diesem Typ hängen ${used.rows[0].n} Assets. Löschen geht erst, wenn keins mehr da ist — bis dahin lässt er sich archivieren.`,
      });
    }
    await pool.query(`DELETE FROM asset_types WHERE id = $1`, [type.id]);
    await logAudit(pool, { entityType: "asset_type", entityName: type.name, action: "deleted", actor: currentUser(req) });
    res.status(204).end();
  });

  // ===============================================================================================
  // Assets je Kunde
  // ===============================================================================================

  // Eine Anfrage liefert Liste, Typen (mit ihren Feldern, damit die Oberfläche die Tabelle bauen
  // kann) und Schlagwortwolke — genau wie bei den Dokumenten: alle drei entstehen aus demselben
  // Bestand, und drei Endpunkte hätten denselben Durchlauf dreimal gemacht.
  app.get("/api/customers/:id/assets", async (req, res) => {
    const customerId = Number(req.params.id);
    const showDeleted = String(req.query.deleted || "") === "1";
    const q = String(req.query.q || "").trim().slice(0, 200);
    const tag = String(req.query.tag || "").trim().slice(0, 40);
    const typeId = /^\d+$/.test(String(req.query.type || "")) ? Number(req.query.type) : null;

    const params = [customerId];
    const where = [`a.customer_id = $1`, showDeleted ? `a.deleted_at IS NOT NULL` : `a.deleted_at IS NULL`];
    if (typeId) {
      params.push(typeId);
      where.push(`a.type_id = $${params.length}`);
    }
    if (tag) {
      params.push(JSON.stringify([tag]));
      where.push(`a.tags_json @> $${params.length}::jsonb`);
    }
    if (q.length >= 2) {
      params.push(q);
      params.push(`%${q}%`);
      where.push(`(${ASSET_TSVECTOR} @@ websearch_to_tsquery('german', $${params.length - 1}) OR a.name ILIKE $${params.length})`);
    }

    const [list, allRows, typeRows, deletedCount] = await Promise.all([
      pool.query(
        `SELECT ${ASSET_LIST_COLUMNS}, t.name AS type_name, t.icon, t.fields_json
           FROM assets a JOIN asset_types t ON t.id = a.type_id
          WHERE ${where.join(" AND ")}
          ORDER BY t.sort_order, lower(t.name), lower(a.name)`,
        params
      ),
      // Typ-Zähler und Schlagworte immer über den GESAMTEN Bestand des Kunden — sonst verschwände
      // der Typ, in dem man gerade filtert, sobald ein Suchbegriff nichts darin findet.
      pool.query(`SELECT type_id, tags_json FROM assets WHERE customer_id = $1 AND deleted_at IS NULL`, [customerId]),
      pool.query(`SELECT * FROM asset_types ORDER BY sort_order, lower(name)`),
      pool.query(`SELECT count(*)::int AS n FROM assets WHERE customer_id = $1 AND deleted_at IS NOT NULL`, [customerId]),
    ]);

    const counts = new Map();
    for (const row of allRows.rows) counts.set(row.type_id, (counts.get(row.type_id) || 0) + 1);

    // Verweisfelder gleich mit auflösen: in der Tabelle stünde sonst "general_device:12" statt
    // "SRV-A01". Eine Sammelabfrage je Zielart über ALLE Zeilen (resolveNames bündelt das), nicht
    // eine je Zelle.
    const items = list.rows.map((row) => ({
      ...row,
      expiries: assets.expiryEntries(row.fields_json, row),
      targets: refTargetsOf(row.fields_json, row.values_json),
      refs: {},
    }));
    const names = await resolveNames(pool, items.flatMap((row) => row.targets));
    for (const row of items) {
      for (const t of row.targets) row.refs[t.key] = refDisplay(t, names, customerId);
      delete row.targets; // nur ein Zwischenschritt, gehört nicht in die Antwort
    }

    res.json({
      items,
      // Ein archivierter Typ verschwindet aus der Auswahl, bleibt aber sichtbar, solange der Kunde
      // noch Assets davon hat — sonst wären die Zeilen ohne Filter nicht mehr erreichbar.
      types: typeRows.rows
        .filter((t) => !t.archived || counts.get(t.id) > 0)
        .map((t) => ({ ...t, count: counts.get(t.id) || 0, listFields: assets.listFields(t.fields_json) })),
      tags: docs.tagList(allRows.rows),
      total: items.length,
      deletedCount: deletedCount.rows[0].n,
    });
  });

  app.post("/api/customers/:id/assets", async (req, res) => {
    const customerId = Number(req.params.id);
    const customerName = await customerNameOf(customerId);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });

    const typeId = Number(req.body.type_id);
    if (!Number.isInteger(typeId) || typeId < 1) return res.status(400).json({ error: "Art des Assets fehlt." });
    const type = await loadType(typeId);
    if (!type) return res.status(404).json({ error: "Asset-Typ nicht gefunden" });
    if (type.archived) return res.status(400).json({ error: "Dieser Asset-Typ ist archiviert und nimmt keine neuen Einträge mehr." });

    const name = assets.normalizeName(req.body.name);
    if (!name) return res.status(400).json({ error: "Name fehlt." });

    // Ablehnender Schritt VOR dem Persistieren (stehende Regel 16), in dieser Reihenfolge: erst die
    // Form der Werte, dann die Besitzverhältnisse der Verweise. Bis hierher wurde nichts geschrieben.
    const checked = assets.validateValues(type.fields_json, req.body.values === undefined ? {} : req.body.values);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    const refError = await checkRefs(checked.refs, customerId);
    if (refError) return res.status(400).json({ error: refError });

    const actor = currentUser(req);
    const { rows } = await pool.query(
      `INSERT INTO assets (customer_id, type_id, name, values_json, tags_json, notes, created_by, updated_by)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $7) RETURNING *`,
      [
        customerId, type.id, name,
        JSON.stringify(checked.values),
        JSON.stringify(assets.normalizeTags(req.body.tags)),
        assets.normalizeNotes(req.body.notes),
        actor,
      ]
    );
    await auditAsset(customerId, name, "created", via(req, type.name), actor);
    res.status(201).json({ asset: rows[0] });
  });

  // CSV je Typ und Kunde. Muss VOR /api/assets/:id stehen? Nein — anderer Pfadbaum; aber vor der
  // allgemeinen Liste steht sie trotzdem nicht, weil Express nach vollständigem Pfad sucht und
  // "/api/customers/:id/assets/export.csv" nie auf "/api/customers/:id/assets" passt.
  app.get("/api/customers/:id/assets/export.csv", async (req, res) => {
    const customerId = Number(req.params.id);
    const customerName = await customerNameOf(customerId);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const typeId = Number(req.query.type);
    if (!Number.isInteger(typeId) || typeId < 1) return res.status(400).json({ error: "Zu welchem Asset-Typ? (?type=…)" });
    const type = await loadType(typeId);
    if (!type) return res.status(404).json({ error: "Asset-Typ nicht gefunden" });

    const { rows } = await pool.query(
      `SELECT ${ASSET_LIST_COLUMNS} FROM assets a
        WHERE a.customer_id = $1 AND a.type_id = $2 AND a.deleted_at IS NULL
        ORDER BY lower(a.name)`,
      [customerId, type.id]
    );

    // Verweisfelder mit Namen statt mit "general_device:12" — eine Tabelle voller Kennungen wäre
    // für den Empfänger der Datei wertlos. toCsv erwartet die Zuordnung "typ:id" -> Name.
    const resolved = await resolveNames(pool, rows.flatMap((row) => refTargetsOf(type.fields_json, row.values_json)));
    const refNames = new Map();
    for (const [key, target] of resolved) refNames.set(key, target.name);

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", attachmentHeader(assets.csvFilename(customerName, type.name)));
    await auditAsset(customerId, type.name, "exported", via(req, `${rows.length} Assets als CSV`), currentUser(req));
    res.send(assets.toCsv(type.fields_json, rows, refNames));
  });

  app.get("/api/assets/:id", async (req, res) => {
    const asset = await loadAsset(req.params.id, { includeDeleted: true });
    if (!asset) return res.status(404).json({ error: "Asset nicht gefunden" });
    const [refs, related] = await Promise.all([
      resolveAssetRefs(asset),
      relatedFor(pool, "asset", asset.id, asset.customer_id),
    ]);
    res.json({
      asset,
      type: {
        id: asset.type_id, name: asset.type_name, icon: asset.icon,
        fields: asset.fields_json, archived: asset.type_archived,
      },
      expiries: assets.expiryEntries(asset.fields_json, asset),
      refs,
      related,
    });
  });

  app.patch("/api/assets/:id", async (req, res) => {
    const asset = await loadAsset(req.params.id);
    if (!asset) return res.status(404).json({ error: "Asset nicht gefunden" });

    const name = req.body.name !== undefined ? assets.normalizeName(req.body.name) : asset.name;
    if (!name) return res.status(400).json({ error: "Name fehlt." });

    let values = asset.values_json || {};
    let refs = [];
    if (req.body.values !== undefined) {
      const checked = assets.validateValues(asset.fields_json, req.body.values, { partial: true, existing: asset.values_json || {} });
      if (!checked.ok) return res.status(400).json({ error: checked.error });
      values = checked.values;
      refs = checked.refs;
    }
    const refError = await checkRefs(refs, asset.customer_id);
    if (refError) return res.status(400).json({ error: refError });

    const actor = currentUser(req);
    const { rows } = await pool.query(
      `UPDATE assets SET name = $1, values_json = $2::jsonb, tags_json = $3::jsonb, notes = $4,
                         updated_by = $5, updated_at = now()
        WHERE id = $6 RETURNING *`,
      [
        name,
        JSON.stringify(values),
        JSON.stringify(req.body.tags !== undefined ? assets.normalizeTags(req.body.tags) : asset.tags_json || []),
        req.body.notes !== undefined ? assets.normalizeNotes(req.body.notes) : asset.notes,
        actor,
        asset.id,
      ]
    );
    await auditAsset(asset.customer_id, name, "updated", via(req, asset.type_name), actor);
    res.json({ asset: rows[0] });
  });

  // Markieren, nicht entfernen — dasselbe Muster wie beim Kunden seit 012 und beim Dokument seit 014.
  app.delete("/api/assets/:id", async (req, res) => {
    const asset = await loadAsset(req.params.id);
    if (!asset) return res.status(204).end();
    const actor = currentUser(req);
    await pool.query(`UPDATE assets SET deleted_at = now(), deleted_by = $1 WHERE id = $2`, [actor, asset.id]);
    await auditAsset(asset.customer_id, asset.name, "deleted", via(req, "in den Papierkorb"), actor);
    res.status(204).end();
  });

  app.post("/api/assets/:id/restore", async (req, res) => {
    const asset = await loadAsset(req.params.id, { includeDeleted: true });
    if (!asset) return res.status(404).json({ error: "Asset nicht gefunden" });
    if (!asset.deleted_at) return res.json({ asset });
    const { rows } = await pool.query(
      `UPDATE assets SET deleted_at = NULL, deleted_by = '' WHERE id = $1 RETURNING *`,
      [asset.id]
    );
    await auditAsset(asset.customer_id, asset.name, "restored", via(req, ""), currentUser(req));
    res.json({ asset: rows[0] });
  });

  // ===============================================================================================
  // Ablauf-Dashboard
  // ===============================================================================================
  //
  // Eine Liste für drei Quellen (collectAblaufItems oben): die Ablauffelder der Assets, die
  // vorhandene Lizenz-Ablauflogik (server.js, expiringLicenseRows — dieselbe Abfrage bedient
  // weiterhin /api/licenses/expiring) und die Zugangsdaten-Erneuerung (expiringCredentialRows).
  //
  // `reminder` je Zeile (Fristen-Erinnerungen, Welle 3 Paket I): welche Vorlaufstufe als Nächstes
  // kommt bzw. dass für diese Frist keine Erinnerung (mehr) aussteht — rein aus der aktuellen
  // Konfiguration errechnet, ohne das Protokoll zu befragen (das entscheidet nur, OB eine bereits
  // erreichte Stufe schon verschickt wurde, nicht, welche als Nächstes ansteht).
  app.get("/api/ablauf", async (req, res) => {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 90, 1), 365);
    const customerId = /^\d+$/.test(String(req.query.customerId || "")) ? Number(req.query.customerId) : null;
    const kind = ["asset", "license", "credential", "m365", "warranty", "rackcheck"].includes(String(req.query.art || "")) ? String(req.query.art) : "";

    const [all, reminderConfig] = await Promise.all([
      collectAblaufItems(pool, { days, customerId, kind, expiringLicenses, expiringCredentials }),
      deadlineReminder.loadReminderConfig(pool),
    ]);
    // Kundenkreis (P1): nur Fristen von Kunden im Kreis; ein ?customerId außerhalb ergibt die leere Liste
    // wie ein unbekannter Kunde.
    const items = req.scope.filterRows(all, (r) => r.customerId);
    for (const item of items) item.reminder = deadlineReminder.reminderInfoFor(item, reminderConfig);
    res.json({ items, days, total: items.length });
  });

  // ===============================================================================================
  // Verknüpfungen
  // ===============================================================================================

  app.get("/api/related", async (req, res) => {
    const type = String(req.query.type || "");
    if (!assets.RELATION_TYPES.includes(type)) return res.status(400).json({ error: "Unbekannte Art." });
    const id = Number(req.query.id);
    if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Ungültige ID" });

    const owner = await pool.query(OWNER_SQL[type], [id]);
    if (owner.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
    const customerId = owner.rows[0].customer_id;
    res.json({ items: await relatedFor(pool, type, id, customerId), customerId });
  });

  app.post("/api/relations", async (req, res) => {
    const aType = String(req.body.a_type || "");
    const bType = String(req.body.b_type || "");
    if (!assets.RELATION_TYPES.includes(aType) || !assets.RELATION_TYPES.includes(bType)) {
      return res.status(400).json({ error: "Unbekannte Art der Verknüpfung." });
    }
    const aId = Number(req.body.a_id);
    const bId = Number(req.body.b_id);
    if (!Number.isInteger(aId) || aId < 1 || !Number.isInteger(bId) || bId < 1) {
      return res.status(400).json({ error: "Ungültiges Ziel." });
    }
    if (aType === bType && aId === bId) return res.status(400).json({ error: "Etwas kann nicht mit sich selbst verknüpft werden." });

    const [ownerA, ownerB] = await Promise.all([pool.query(OWNER_SQL[aType], [aId]), pool.query(OWNER_SQL[bType], [bId])]);
    if (ownerA.rows.length === 0 || ownerB.rows.length === 0) return res.status(404).json({ error: "Ziel nicht gefunden" });
    if (Number(ownerA.rows[0].customer_id) !== Number(ownerB.rows[0].customer_id)) {
      return res.status(400).json({ error: "Die beiden gehören zu verschiedenen Kunden." });
    }
    const customerId = Number(ownerA.rows[0].customer_id);
    const pair = assets.normalizePair(aType, aId, bType, bId);

    // Gibt es dieselbe Kante schon als alte document_links-Zeile? Dann wäre die neue eine zweite
    // Darstellung derselben Aussage — abgelehnt statt stillschweigend doppelt geführt.
    const docLink = await existingDocumentLink(pool, pair);
    if (docLink) return res.status(409).json({ error: "Diese Verknüpfung gibt es bereits (als Dokumentverknüpfung)." });

    const actor = currentUser(req);
    const { rows } = await pool.query(
      `INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id, label, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (a_type, a_id, b_type, b_id) DO NOTHING
       RETURNING *`,
      [customerId, pair.a_type, pair.a_id, pair.b_type, pair.b_id, assets.normalizeRelationLabel(req.body.label), actor]
    );
    if (rows.length === 0) return res.status(409).json({ error: "Diese Verknüpfung gibt es bereits." });

    const names = await resolveNames(pool, [
      { type: pair.a_type, id: pair.a_id },
      { type: pair.b_type, id: pair.b_id },
    ]);
    const aName = (names.get(`${pair.a_type}:${pair.a_id}`) || {}).name || `#${pair.a_id}`;
    const bName = (names.get(`${pair.b_type}:${pair.b_id}`) || {}).name || `#${pair.b_id}`;
    await logAudit(pool, {
      customerId, customerName: await customerNameOf(customerId),
      entityType: "relation", entityName: `${aName} ↔ ${bName}`, action: "created",
      detail: via(req, `${assets.RELATION_TARGETS[pair.a_type].label} ↔ ${assets.RELATION_TARGETS[pair.b_type].label}`),
      actor,
    });
    res.status(201).json({ relation: rows[0] });
  });

  app.delete("/api/relations/:id", async (req, res) => {
    const { rows } = await pool.query(
      `DELETE FROM relations WHERE id = $1 RETURNING customer_id, a_type, a_id, b_type, b_id`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(204).end();
    const r = rows[0];
    const names = await resolveNames(pool, [
      { type: r.a_type, id: r.a_id },
      { type: r.b_type, id: r.b_id },
    ]);
    const aName = (names.get(`${r.a_type}:${r.a_id}`) || {}).name || `#${r.a_id}`;
    const bName = (names.get(`${r.b_type}:${r.b_id}`) || {}).name || `#${r.b_id}`;
    await logAudit(pool, {
      customerId: r.customer_id, customerName: await customerNameOf(r.customer_id),
      entityType: "relation", entityName: `${aName} ↔ ${bName}`, action: "deleted",
      detail: via(req, ""), actor: currentUser(req),
    });
    res.status(204).end();
  });
}

// Eine Kante, die als document_links-Zeile schon existiert? Nur dann interessant, wenn genau eine
// der beiden Seiten ein Dokument ist — document_links kennt keine Kante zwischen zwei Nicht-
// Dokumenten.
async function existingDocumentLink(pool, pair) {
  const docSide = pair.a_type === "document" ? pair : pair.b_type === "document" ? { a_type: pair.b_type, a_id: pair.b_id, b_type: pair.a_type, b_id: pair.a_id } : null;
  if (!docSide) return null;
  if (!docs.LINK_TYPES.includes(docSide.b_type)) return null;
  const { rows } = await pool.query(
    `SELECT id FROM document_links WHERE document_id = $1 AND entity_type = $2 AND entity_id = $3`,
    [docSide.a_id, docSide.b_type, docSide.b_id]
  );
  return rows[0] || null;
}

module.exports = {
  register, expiringAssets, collectAblaufItems, searchAssets, relatedFor, resolveNames,
  ASSET_TSVECTOR, OWNER_SQL, NAME_SQL,
};
