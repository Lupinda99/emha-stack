// Generisches Record-CRUD (registerRecordType) und Gerätelisten
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const { encryptField, decryptField, fieldAad } = require("../crypto-fields");
const fieldValidate = require("../lib/field-validate");
const secretHistory = require("../lib/secret-history");
const trash = require("../trash");

module.exports = function register(app, deps) {
  const { RECORD_TYPE_REGISTRY, autoLinkGeneralDevice, currentUser, customerNameOf, denySecretChange,
    getPermissions, logAudit, maskSecret, pool, registerAttachmentRoutes, safeUrl, setEntityTags,
    tagsForEntities, tagsForEntity } = deps;

  // --- Echte (nullable) Fremdschlüssel-Felder im generischen Record-CRUD ---
  // Every field in registerRecordType's machinery is otherwise a plain trimmed string (see its header
  // comment). general_devices.location_id (2026-09-15) is the first real INTEGER FK to ride along:
  // writing "" into it would be a type error, and an id belonging to a *different* customer would be
  // a cross-customer data leak, so both are resolved here — before anything is persisted, never
  // inside a best-effort path (see the standing "validate-before-persist" rule).
  const FK_FIELD_SPECS = {
    location_id: {
      error: "Ungültiger Standort.",
      check: async (id, customerId, db = pool) => {
        const { rows } = await db.query(`SELECT id FROM locations WHERE id = $1 AND customer_id = $2`, [id, customerId]);
        return rows.length > 0;
      },
    },
  };

  // Returns the integer to store, or null for "not set". Throws a plain Error carrying `.status` so
  // the route's own catch/next path turns it into a 400 instead of a 500. `db`: ein Client in einer
  // offenen Transaktion sieht auch dort eben angelegte Standorte (Kunden-Starter).
  async function fkFieldValue(field, raw, customerId, db = pool) {
    const spec = FK_FIELD_SPECS[field];
    const value = raw === undefined || raw === null ? "" : String(raw).trim();
    if (!value) return null;
    if (!/^\d+$/.test(value)) {
      const err = new Error(spec.error);
      err.status = 400;
      throw err;
    }
    if (!(await spec.check(Number(value), customerId, db))) {
      const err = new Error(spec.error);
      err.status = 400;
      throw err;
    }
    return Number(value);
  }

  // Reine, optionale Ganzzahlfelder außerhalb des FK-Mechanismus (fkFieldValue/FK_FIELD_SPECS ist
  // für echte Fremdschlüssel mit Besitzprüfung gedacht) — bisher nur access_credentials'
  // rotation_interval_days ("Erneuerung alle n Tage"). Leer/ungültig wird zu NULL, nie zu einem
  // SQL-Fehler auf der INTEGER-Spalte (ein leerer String ließe sich dort gar nicht erst einfügen).
  function parseNullableInt(raw) {
    const s = String(raw ?? "").trim();
    if (!s) return null;
    const n = parseInt(s, 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  // Aufzählungsfelder: der Wert muss aus einer festen Liste kommen. Bisher genau eines —
  // access_credentials.kategorie, das den CHECK aus Migration 021 spiegelt. Bewusst ein eigener,
  // ABLEHNENDER Schritt vor dem Schreiben (400 mit eigener deutscher Meldung, wie bei fkFieldValue)
  // und keine stille Korrektur auf die Vorgabe: ein Tippfehler in einem Import oder einem
  // selbstgebauten Aufruf soll auffallen, statt lautlos in der falschen Kategorie zu landen. Leer
  // bleibt erlaubt und wird zur Vorgabe — die Spalte ist NOT NULL, ein leerer String verstieße
  // gegen den CHECK und gäbe sonst einen 500er aus der Datenbank statt einer Antwort.
  const ENUM_FIELD_SPECS = {
    kategorie: {
      values: ["provider", "anwendung", "portal", "sonstiges"],
      fallback: "anwendung",
      error: "Ungültige Kategorie. Erlaubt sind: Provider, Anwendung, Portal, Sonstiges.",
    },
  };

  function enumFieldValue(field, raw) {
    const spec = ENUM_FIELD_SPECS[field];
    const value = String(raw ?? "").trim().toLowerCase();
    // Ein `enumFields`-Eintrag ohne Spezifikation ist ein Tippfehler in der Registrierung, kein
    // Fehler des Aufrufers. registerRecordType wirft deswegen schon beim Start (siehe unten) — hier
    // steht nur noch die Rückfalllinie, damit ein übersehener Pfad den Wert wie ein gewöhnliches
    // Textfeld behandelt, statt jede Anfrage mit einem 500er zu beantworten.
    if (!spec) return String(raw ?? "").trim();
    if (!value) return spec.fallback;
    if (!spec.values.includes(value)) {
      const err = new Error(spec.error);
      err.status = 400;
      throw err;
    }
    return value;
  }

  // Shared by the normal single-row POST route below and the Excel bulk-importer's commit step —
  // same INSERT + audit-log shape either way, only the audit `detail` text differs.
  // opts.lenient (nur die Maschinen-Importe: Windows-Server-Export, kombinierter Geräte-Import):
  // eine IP/MAC, die die Feldprüfung nicht besteht, bleibt als Rohtext stehen, statt den ganzen
  // Import mitten im Lauf mit 400 abzubrechen — sie stammt aus einem Scan, nicht aus einer Eingabe.
  // Datumsfelder bleiben auch dort streng (sie legen sonst die Fristen lahm).
  // opts.db (Kunden-Starter): ein pg-Client in einer offenen Transaktion statt des Pools — alle
  // Prüfabfragen und das INSERT laufen dann darin. opts.audit (Array): der Verlaufseintrag wird in
  // derselben Transaktion ohne Ereignis geschrieben (logAudit emit:false) und hier gesammelt; der
  // Aufrufer reicht die Ereignisse nach dem COMMIT mit flushAudits(opts.audit) nach.
  // opts.secretsChecked (Kunden-Starter): der Aufrufer hat „Passwörter ändern“ selbst geprüft.
  async function insertRecordRow(req, rt, customerId, customerName, body, actor, detail, opts = {}) {
    const db = opts.db || pool;
    // Ohne „Passwörter ändern“ (doku.secrets-edit) kommt kein Passwort in die Datenbank — auch nicht
    // über die Importe (Excel-Vorlage/-Mappe, Windows-/Geräte-Import): leeren wie general-devices/
    // import-commit, der Rest des Datensatzes wird angelegt (Audit C10). Der Einzel-POST lehnt vorher
    // schon mit 403 ab (denySecretChange).
    if (rt.encryptedField && !opts.secretsChecked && String(body[rt.encryptedField] ?? "") !== ""
        && !getPermissions(req).set.has("doku.secrets-edit")) {
      body = { ...body, [rt.encryptedField]: "" };
    }
    if (rt.table === "it_users") body = await autoLinkGeneralDevice(customerId, body);
    const fkValues = {};
    for (const f of rt.intFields || []) fkValues[f] = await fkFieldValue(f, body[f], customerId, db);
    // Vor dem INSERT, nicht mittendrin: wirft enumFieldValue, ist noch nichts geschrieben.
    const enumValues = {};
    for (const f of rt.enumFields || []) enumValues[f] = enumFieldValue(f, body[f]);
    const dateValues = {};
    for (const [f, kind] of Object.entries(rt.fieldKinds || {})) {
      try {
        dateValues[f] = typedFieldValue(f, kind, body[f]);
      } catch (err) {
        if (!(opts.lenient && kind !== "date" && err.status === 400)) throw err;
        dateValues[f] = String(body[f] ?? "").trim();
      }
    }
    await assertUniqueInCustomer(rt, customerId, dateValues, null, db);
    const values = rt.fields.map((f) => {
      if (f === rt.encryptedField) return encryptField(body[f], fieldAad(rt.table, rt.encryptedField, customerId));
      if (f === rt.urlField) return safeUrl(body[f]);
      if (f in fkValues) return fkValues[f];
      if (f in enumValues) return enumValues[f];
      if (f in dateValues) return dateValues[f];
      if (rt.numberFields.includes(f)) return parseNullableInt(body[f]);
      return String(body[f] || "").trim();
    });
    const { rows } = await db.query(
      `INSERT INTO ${rt.table} (customer_id, ${rt.fields.join(", ")}, created_by)
     VALUES ($1, ${rt.fields.map((_, i) => `$${i + 2}`).join(", ")}, $${rt.fields.length + 2}) RETURNING *`,
      [customerId, ...values, actor]
    );
    const item = publicRecord(rt, rows[0], customerId);
    const entry = {
      customerId,
      customerName,
      entityType: rt.entityType,
      entityName: item[rt.nameField] || rt.entityLabel,
      action: "created",
      detail,
      actor,
      recordTable: rt.table,
      recordId: rows[0].id,
      ...(rt.table === "general_devices" ? { deviceId: rows[0].id } : {}),
    };
    if (Array.isArray(opts.audit)) {
      await logAudit(db, entry, { emit: false });
      opts.audit.push(entry);
    } else {
      await logAudit(pool, entry);
    }
    return item;
  }

  // A validation error raised by fkFieldValue above carries its own German message — the generic
  // error middleware at the bottom of this file deliberately flattens every 400 to "Ungültige
  // Anfrage.", so the routes that can hit one answer it themselves instead of letting it fall through.
  function sendFieldError(res, err) {
    if (err && err.status === 400) {
      res.status(400).json({ error: err.message });
      return true;
    }
    return false;
  }

  // Datumsfelder (Tiefen-Audit A1, Befund 1/18): ISO oder TT.MM.JJJJ, gespeichert wird immer ISO;
  // ein unmögliches Datum ist ein 400, bevor irgendetwas geschrieben wird (Bauregel 16). Wirft wie
  // enumFieldValue einen Fehler mit status 400 — sendFieldError beantwortet ihn.
  function dateFieldValue(field, raw, label) {
    const r = fieldValidate.normalizeDate(raw);
    if (r.ok) return r.value;
    const err = new Error(`${label || field}: ${r.error}`);
    err.status = 400;
    throw err;
  }

  const DATE_FIELD_LABELS = { ablaufdatum: "Ablaufdatum", warranty_until: "Garantie bis", anschaffungsdatum: "Anschaffungsdatum" };

  // Weitere geprüfte Felder (Paket doku-passwort): IP, MAC, VLAN-ID — dieselbe Regel wie beim Datum,
  // nur mit der Feldart aus lib/field-validate.js. Ergebnis ist der normalisierte Wert.
  const TYPED_FIELD_LABELS = { ...DATE_FIELD_LABELS, ip_adresse: "IP-Adresse", mac_adresse: "MAC-Adresse", vlan_id: "VLAN-ID" };

  function typedFieldValue(field, kind, raw) {
    if (kind === "date") return dateFieldValue(field, raw, DATE_FIELD_LABELS[field]);
    const r = fieldValidate.validateField(kind, raw);
    if (r.ok) return r.value;
    const err = new Error(`${TYPED_FIELD_LABELS[field] || field}: ${r.error}`);
    err.status = 400;
    throw err;
  }

  // Alle geprüften Felder eines Datensatzes auf einmal — für den Excel-Import, der vor dem ersten
  // INSERT jede Zeile prüft, damit kein halber Import stehen bleibt.
  function validateRecordFields(rt, body) {
    for (const [f, kind] of Object.entries(rt.fieldKinds || {})) typedFieldValue(f, kind, (body || {})[f]);
  }

  // Eindeutig je Kunde (bisher nur vlans.vlan_id): ein zweites VLAN 10 beim selben Kunden ist ein
  // Tippfehler, kein zweites Netz. Nur für einen neuen oder geänderten Wert geprüft (`values` enthält
  // nur solche), ein leerer Wert zählt nicht. Wirft wie typedFieldValue einen 400er.
  async function assertUniqueInCustomer(rt, customerId, values, ownId, db = pool) {
    for (const f of rt.uniqueFields || []) {
      const v = values[f];
      if (v === undefined || v === "" || v === null) continue;
      const { rows } = await db.query(
        `SELECT 1 FROM ${rt.table} WHERE customer_id = $1 AND ${f} = $2 AND ($3::int IS NULL OR id <> $3) LIMIT 1`,
        [customerId, v, ownId]
      );
      if (rows.length > 0) {
        const err = new Error(`${TYPED_FIELD_LABELS[f] || f} ${v} gibt es bei diesem Kunden schon.`);
        err.status = 400;
        throw err;
      }
    }
  }

  // Antwortform eines Datensatzes: ein Geheimnis (rt.secret) nur als has_secret, der Klartext kommt
  // über POST /api/<segment>/:id/reveal (secret-routes.js). Ein verschlüsseltes Feld, das KEIN
  // Geheimnis ist (VLAN-Bemerkung), wird wie bisher entschlüsselt mitgeliefert.
  function publicRecord(rt, row, customerId) {
    if (!rt.encryptedField) return { ...row };
    if (rt.secret) return maskSecret(row, rt.encryptedField);
    return { ...row, [rt.encryptedField]: decryptField(row[rt.encryptedField], fieldAad(rt.table, rt.encryptedField, customerId)) };
  }

  // Anzeigename des Pflichtfelds je Datensatztyp (das Feld, das den Eintrag in Listen benennt).
  const NAME_FIELD_LABELS = { name: "Name", benutzer: "Benutzer", anwendung: "Anwendung", produkt: "Produkt", vlan_id: "VLAN-ID" };

  function registerRecordType(app, { table, urlSegment, fields, encryptedField, entityType, entityLabel, nameField, secret, urlField, intFields, taggable, numberFields, enumFields, dateFields, fieldTypes, uniqueFields, rotationTracking }) {
    const rt = {
      table, urlSegment, fields, encryptedField, entityType, entityLabel, nameField, secret: !!secret, urlField,
      intFields: intFields || [], taggable: taggable || null,
      // numberFields: reine optionale Ganzzahlfelder (siehe parseNullableInt). enumFields: Felder mit
      // fester Werteliste (siehe ENUM_FIELD_SPECS). rotationTracking: access_credentials only —
      // stempelt last_rotated_at, wenn ein neues Passwort ankommt (Auftrag Punkt 2), ohne dass jeder
      // andere Record-Typ diese Spalte hätte.
      numberFields: numberFields || [], enumFields: enumFields || [], rotationTracking: !!rotationTracking,
      // dateFields: TEXT-Spalten mit Datum (dateFieldValue) — ISO gespeichert, Unmögliches abgelehnt.
      dateFields: dateFields || [],
      // fieldKinds: jedes geprüfte Feld mit seiner Feldart (lib/field-validate.js VALIDATORS) —
      // Datumsfelder als "date", dazu fieldTypes als Paare [feld, art] (keine geschweiften Klammern im
      // Registrierungsblock — attachments-routes.test.js liest ihn mit [^}]*).
      fieldKinds: Object.fromEntries([...(dateFields || []).map((f) => [f, "date"]), ...(fieldTypes || [])]),
      uniqueFields: uniqueFields || [],
    };
    // Fail fast beim Start statt 500er im Betrieb: ein enumFields-Eintrag ohne Spezifikation wäre
    // ein Tippfehler, der sonst erst beim ersten Anlegen eines Datensatzes auffiele.
    for (const f of rt.enumFields) {
      if (!ENUM_FIELD_SPECS[f]) throw new Error(`registerRecordType(${table}): enumFields "${f}" hat keinen Eintrag in ENUM_FIELD_SPECS`);
      if (!rt.fields.includes(f)) throw new Error(`registerRecordType(${table}): enumFields "${f}" ist kein Feld dieses Datensatztyps`);
    }
    for (const [f, kind] of Object.entries(rt.fieldKinds)) {
      if (!rt.fields.includes(f)) throw new Error(`registerRecordType(${table}): geprüftes Feld "${f}" ist kein Feld dieses Datensatztyps`);
      if (!fieldValidate.VALIDATORS[kind]) throw new Error(`registerRecordType(${table}): unbekannte Feldart "${kind}" für "${f}"`);
    }
    for (const f of rt.uniqueFields) {
      if (!rt.fields.includes(f)) throw new Error(`registerRecordType(${table}): uniqueFields "${f}" ist kein Feld dieses Datensatztyps`);
    }
    RECORD_TYPE_REGISTRY.push(rt);

    // Anhänge (Spezifikation Runde 3 §4.2): dieselbe Registrierung wie bisher nur für Racks/
    // Rack-Geräte, jetzt für jeden Datensatztyp — entity_type ist rt.entityType, exakt der Wert, den
    // auch Tags (taggable) und der Papierkorb (trash.moveToTrash) für dieselbe Zeile benutzen.
    registerAttachmentRoutes(
      urlSegment, entityType,
      (id) => pool.query(`SELECT customer_id, ${nameField} AS name FROM ${table} WHERE id = $1`, [id]).then((r) => r.rows[0] || null),
      entityLabel,
      { secretsOnly: table === "access_credentials" }
    );

    app.get(`/api/customers/:id/${urlSegment}`, async (req, res) => {
      const { rows } = await pool.query(`SELECT * FROM ${table} WHERE customer_id = $1 ORDER BY id`, [req.params.id]);
      // Tags ride along with the rows themselves (one extra query for the whole list, not one per
      // row) so the list table can render badges and build its filter chips without a second
      // round trip per record type.
      const tagsByEntity = rt.taggable ? await tagsForEntities(rt.taggable, rows.map((r) => r.id)) : null;
      res.json({
        // Geheimnisse nur als has_secret (publicRecord) — nie mehr alle Passwörter eines Typs auf einmal.
        items: rows.map((r) => ({
          ...publicRecord(rt, r, req.params.id),
          ...(tagsByEntity ? { tags: tagsByEntity.get(r.id) || [] } : {}),
        })),
      });
    });

    const nameMissing = (value) => !String(value ?? "").trim();
    const nameMissingMessage = `${NAME_FIELD_LABELS[nameField] || "Bezeichnung"} fehlt.`;

    app.post(`/api/customers/:id/${urlSegment}`, async (req, res) => {
      if (encryptedField && denySecretChange(req, res, (req.body || {})[encryptedField], null, null)) return;
      const customerName = await customerNameOf(req.params.id);
      if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
      // Durchklick 2026-12-07, Befund 1: ein leeres Formular legte einen namenlosen Eintrag an.
      if (nameMissing((req.body || {})[nameField])) return res.status(400).json({ error: nameMissingMessage, field: nameField });
      let item;
      try {
        item = await insertRecordRow(req, rt, req.params.id, customerName, req.body, currentUser(req));
      } catch (err) {
        if (sendFieldError(res, err)) return;
        throw err;
      }
      if (rt.taggable && Array.isArray(req.body.tags)) {
        await setEntityTags(req.params.id, rt.taggable, item.id, req.body.tags, currentUser(req));
        item.tags = await tagsForEntity(rt.taggable, item.id);
      }
      res.status(201).json({ item });
    });

    app.patch(`/api/${urlSegment}/:id`, async (req, res) => {
      const existingRes = await pool.query(`SELECT * FROM ${table} WHERE id = $1`, [req.params.id]);
      if (existingRes.rows.length === 0) return res.status(404).json({ error: "Nicht gefunden" });
      const existing = existingRes.rows[0];
      const customerName = await customerNameOf(existing.customer_id);
      const body = table === "it_users" ? await autoLinkGeneralDevice(existing.customer_id, req.body) : req.body;
      // Die Bezeichnung lässt sich nicht leeren; ein alter Eintrag ohne Bezeichnung bleibt bearbeitbar.
      if (body && body[nameField] !== undefined && nameMissing(body[nameField]) && !nameMissing(existing[nameField])) {
        return res.status(400).json({ error: nameMissingMessage, field: nameField });
      }
      const aad = fieldAad(table, encryptedField, existing.customer_id);
      // A "doku-no-secrets" user can never be shown the real current value, so the form field they're
      // editing starts blank instead of pre-filled (see app.js) — submitting it blank here must mean
      // "leave the password alone", not "set it to empty". Only applies to the one encrypted field;
      // every other field on the same submit still updates normally.
      const secretHidden = rt.secret && !getPermissions(req).canViewSecrets;
      const fkValues = {};
      const enumValues = {};
      const dateValues = {};
      try {
        for (const f of rt.intFields) fkValues[f] = await fkFieldValue(f, body[f], existing.customer_id);
        // Ein PATCH, der das Feld gar nicht mitschickt (der Assistent, ein älteres Frontend), lässt
        // die Kategorie stehen, statt sie stillschweigend auf die Vorgabe zurückzusetzen — dasselbe
        // Zugeständnis wie bei `tags` weiter unten. Ein ausdrücklich mitgeschickter falscher Wert
        // ist dagegen ein 400, bevor irgendetwas geschrieben wird.
        for (const f of rt.enumFields) {
          enumValues[f] = body[f] === undefined ? existing[f] : enumFieldValue(f, body[f]);
        }
        // Nicht mitgeschickt oder unverändert zurückgeschickt = stehen lassen: ein alter, ungültiger
        // Wert blockiert das Speichern der übrigen Felder nicht (das Formular schickt ihn mit).
        // Nur ein geänderter Wert wird geprüft (Review 2026-09-26). Gilt für Datum, IP, MAC, VLAN-ID.
        const changedTyped = {};
        for (const [f, kind] of Object.entries(rt.fieldKinds)) {
          if (body[f] === undefined) continue;
          if (String(body[f] ?? "").trim() === String(existing[f] ?? "").trim()) {
            dateValues[f] = existing[f];
            continue;
          }
          dateValues[f] = typedFieldValue(f, kind, body[f]);
          changedTyped[f] = dateValues[f];
        }
        await assertUniqueInCustomer(rt, existing.customer_id, changedTyped, existing.id);
      } catch (err) {
        if (sendFieldError(res, err)) return;
        throw err;
      }
      // Erneuerungs-Erinnerung (Auftrag Punkt 2): ein neues Passwort stempelt last_rotated_at, nie
      // ein bloß mitgeschicktes leeres Feld — das wäre bei einem "doku-no-secrets"-Nutzer (siehe
      // secretHidden oben) sonst jedes Mal ein falscher Rotationszeitpunkt, ohne dass sich am
      // Passwort tatsächlich etwas geändert hätte.
      const newPasswordValue = String(body[encryptedField] || "").trim();
      if (encryptedField && denySecretChange(req, res, body[encryptedField], existing[encryptedField], aad)) return;
      // Wird das Geheimnis in diesem PATCH überhaupt geschrieben? Nicht mitgeschickt oder (ohne
      // Passwortrecht) leer gelassen heißt: bleibt, wie es ist.
      const writesSecret =
        rt.secret && !!encryptedField && body[encryptedField] !== undefined && !(secretHidden && !newPasswordValue);
      const values = fields.map((f) => {
        // Audit 2026-09-23: ein Feld, das gar nicht mitgeschickt wird, bleibt stehen. Vorher wurde es
        // zu "" — ein Teil-PATCH (Assistent, älteres Frontend, Formular ohne dieses Feld) löschte so
        // still Inhalte, beim verschlüsselten Feld sogar das Passwort. Wer leeren will, schickt "".
        // Verknüpfungs- und Auswahlfelder haben oben schon ihre eigene Regel.
        if (body[f] === undefined && !(f in fkValues) && !(f in enumValues)) return existing[f];
        if (f === rt.urlField) return safeUrl(body[f]);
        if (f in fkValues) return fkValues[f];
        if (f in enumValues) return enumValues[f];
        if (f in dateValues) return dateValues[f];
        if (rt.numberFields.includes(f)) return parseNullableInt(body[f]);
        if (f !== encryptedField) return String(body[f] || "").trim();
        if (secretHidden && !newPasswordValue) return existing[encryptedField];
        return encryptField(body[f], aad);
      });
      const setClauses = fields.map((f, i) => `${f} = $${i + 1}`);
      // Frühere Fassung ablegen und Datensatz schreiben in EINER Transaktion (Passwort-Historie,
      // lib/secret-history.js): kein neues Passwort ohne abgelegtes altes und umgekehrt.
      const client = await pool.connect();
      let rows;
      try {
        await client.query("BEGIN");
        const secretChanged = writesSecret
          ? await secretHistory.recordChange(client, {
              customerId: existing.customer_id, table, recordId: existing.id, field: encryptedField,
              oldEnc: existing[encryptedField], newPlain: body[encryptedField], actor: currentUser(req),
            })
          : false;
        // Erneuerungs-Erinnerung: nur ein wirklich geändertes, nicht leeres Passwort stempelt
        // last_rotated_at — ein unverändert zurückgeschicktes nicht mehr (vorher: jedes nicht leere).
        const firstPassword = writesSecret && !existing[encryptedField] && !!newPasswordValue;
        if (rt.rotationTracking && newPasswordValue && (secretChanged || firstPassword)) setClauses.push("last_rotated_at = now()");
        ({ rows } = await client.query(
          `UPDATE ${table} SET ${setClauses.join(", ")} WHERE id = $${fields.length + 1} RETURNING *`,
          [...values, req.params.id]
        ));
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      const item = publicRecord(rt, rows[0], existing.customer_id);
      if (rt.taggable) {
        // Only when the client actually sent a tags array — a PATCH from somewhere that doesn't know
        // about tags (the assistant, an older cached frontend) must not silently strip them.
        if (Array.isArray(body.tags)) await setEntityTags(existing.customer_id, rt.taggable, item.id, body.tags, currentUser(req));
        item.tags = await tagsForEntity(rt.taggable, item.id);
      }
      await logAudit(pool, {
        customerId: existing.customer_id,
        customerName,
        entityType,
        entityName: item[nameField] || entityLabel,
        action: "updated",
        actor: currentUser(req),
      });
      res.json({ item });
    });

    app.delete(`/api/${urlSegment}/:id`, async (req, res) => {
      const existingRes = await pool.query(`SELECT * FROM ${table} WHERE id = $1`, [req.params.id]);
      if (existingRes.rows.length === 0) return res.status(204).end();
      const existing = existingRes.rows[0];
      const customerName = await customerNameOf(existing.customer_id);
      // Papierkorb (Migration 021, Spezifikation Runde 3 §4.2): die Zeile samt Tag-Zuweisungen,
      // relations-Kanten und Anhang-Metadaten landet in record_trash, statt einfach zu verschwinden —
      // moveToTrash() übernimmt das (inklusive des DELETE der Hauptzeile), alles in derselben
      // Transaktion, damit nie eine Zeile ohne ihren Papierkorb-Eintrag verschwindet.
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await trash.moveToTrash(client, {
          table, id: req.params.id, customerId: existing.customer_id,
          taggable: rt.taggable, entityType, actor: currentUser(req),
        });
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
      await logAudit(pool, {
        customerId: existing.customer_id,
        customerName,
        entityType,
        entityName: existing[nameField] || entityLabel,
        action: "deleted",
        actor: currentUser(req),
      });
      res.status(204).end();
    });
  }

  registerRecordType(app, {
    table: "vlans",
    urlSegment: "vlans",
    fields: ["vlan_id", "name", "bemerkung"],
    // VLAN-ID 1–4094, eindeutig je Kunde (Paket doku-passwort, Tiefen-Audit A1 „Feldtypen").
    fieldTypes: [["vlan_id", "vlanId"]],
    uniqueFields: ["vlan_id"],
    encryptedField: "bemerkung",
    entityType: "vlan",
    entityLabel: "VLAN",
    nameField: "vlan_id",
  });

  registerRecordType(app, {
    table: "general_devices",
    urlSegment: "general-devices",
    fields: [
      "ip_adresse",
      "name",
      "geraetetyp",
      "standort",
      "username",
      "passwort",
      "os",
      "mac_adresse",
      "bemerkungen",
      "linked_device_id",
      "location_id",
      // Geräteakte (Paket T2, 2026-09-24): Migration 032. TEXT wie ablaufdatum; seit dem
      // Tiefen-Audit (Befund 18) über dateFields geprüft und als ISO gespeichert.
      "warranty_until",
      // Hardwarealter (Paket rl-suche-bericht): Migration 073, wie warranty_until ein ISO-Datum als TEXT.
      "anschaffungsdatum",
    ],
    dateFields: ["warranty_until", "anschaffungsdatum"],
    // IP-Adresse(n) v4/v6 oder „DHCP", MAC-Adresse(n) normalisiert auf AA:BB:CC:DD:EE:FF.
    fieldTypes: [["ip_adresse", "ipList"], ["mac_adresse", "macList"]],
    encryptedField: "passwort",
    entityType: "general_device",
    entityLabel: "Gerät",
    nameField: "name",
    secret: true,
    intFields: ["location_id"],
    taggable: "general_device",
  });

  // All rack-elevation devices for one customer, across every one of their racks — used to populate
  // the "Verknüpftes Rack-Gerät" dropdown on a general_devices entry, so a physical device
  // documented in both places (the free-text inventory and the patch-panel elevation) can actually
  // be linked instead of existing as two unrelated records.
  app.get("/api/customers/:id/rack-devices", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT d.id, d.name || CASE WHEN d.planned THEN ' (geplant)' ELSE '' END AS name, r.id AS rack_id, r.name AS rack_name
     FROM devices d JOIN racks r ON r.id = d.rack_id
     WHERE r.customer_id = $1 ORDER BY r.name, d.position_u`,
      [req.params.id]
    );
    res.json({ items: rows });
  });

  // Lightweight id/name list of a customer's general_devices (the free-text inventory, not the
  // rack elevation) — used to populate the "Server/Gerät"-Dropdown on a user entry
  // (it_users.linked_general_device_id) without fetching/decrypting every device's full row (which
  // the plain GET /api/customers/:id/general-devices route above already does, for the record-list
  // table itself). Typ, IP und Ort dazu: „Gerät außerhalb anschließen“ (public/racks-outside-ui.js) unterscheidet damit Geräte
  // gleichen Namens; in_rack = steckt selbst in einem Schrank.
  app.get("/api/customers/:id/general-devices-list", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT g.id, g.name, g.geraetetyp, g.ip_adresse, g.standort, COALESCE(l.name, '') AS location_name,
              EXISTS (SELECT 1 FROM devices d JOIN racks r ON r.id = d.rack_id WHERE d.id::text = g.linked_device_id AND r.customer_id = g.customer_id) AS in_rack
         FROM general_devices g LEFT JOIN locations l ON l.id = g.location_id WHERE g.customer_id = $1 ORDER BY g.name`,
      [req.params.id]
    );
    res.json({ items: rows });
  });


  return { DATE_FIELD_LABELS, TYPED_FIELD_LABELS, assertUniqueInCustomer, dateFieldValue, enumFieldValue,
    fkFieldValue, insertRecordRow, registerRecordType, sendFieldError, typedFieldValue, validateRecordFields };
};
