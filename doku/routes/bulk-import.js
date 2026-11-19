// Bulk-Import aus Excel-Vorlagen
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const { parseBulkImport, parseWorkbook } = require("../bulk-import");
const rateLimit = require("../rate-limit");

module.exports = function register(app, deps) {
  const { RECORD_TYPE_REGISTRY, TYPED_FIELD_LABELS, assertUniqueInCustomer, currentUser, customerNameOf,
    enumFieldValue, insertRecordRow, sendFieldError, typedFieldValue, uploadScan, validateRecordFields } = deps;

  // --- Bulk-Import aus alten Excel-Vorlagen ---
  // Scope decision: only the flat record-list types (general_devices/users/access-credentials/
  // licenses), NOT network_overview — that's a single per-customer form, already
  // fast to fill by hand, so a bulk importer adds no real value there. The admin explicitly picks
  // which record type + which uploaded file map together (no auto-detection of "which sheet is
  // which") — see bulk-import.js's header comment for why, and expect FIELD_ALIASES there to need
  // real-world tweaking the first time this runs against an actual filled template, the same way
  // import-scan.js needed adjustment after its first real Advanced IP Scanner export.
  // Alias-Segmente: ein Datentyp, den es als Reiter nicht mehr gibt, dessen Excel-Vorlage aber noch
  // in Umlauf ist. `providers` ist der einzige (Migration 021) — die Vorlage „Provider" wird zu
  // Zugängen der Kategorie `provider`, die Spaltennamen der alten Vorlage (Anbieter, Benutzername,
  // Link, Sonstiges) fängt FIELD_ALIASES in bulk-import.js ab. `defaults` gewinnt gegen den
  // Dateiinhalt: eine Provider-Vorlage bringt ausschließlich Provider mit.
  const BULK_IMPORT_ALIASES = {
    providers: { urlSegment: "access-credentials", defaults: { kategorie: "provider" } },
  };

  function bulkImportTarget(urlSegment) {
    const alias = BULK_IMPORT_ALIASES[urlSegment];
    const rt = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === (alias ? alias.urlSegment : urlSegment));
    if (!rt) return null;
    const defaults = alias ? alias.defaults : {};
    // Ein vorbelegtes Feld taucht in der Vorschau nicht als Spalte auf — es ist keine Entscheidung,
    // die der Administrator in der Tabelle noch treffen könnte.
    return { rt, defaults, fields: rt.fields.filter((f) => !(f in defaults)) };
  }

  // Meldungen für die Vorschau: je Zeile und Aufzählungsspalte ein Eintrag, wenn der Wert aus der
  // Datei nicht in der festen Werteliste steht. `value` ist der Zellwert, den die Vorschau ohnehin
  // schon in derselben Antwort mitschickt — hier kommt nichts dazu, was nicht ohnehin zurückginge.
  // `row` ist der Index in `rows` (0-basiert), also genau die Zeile, die die Oberfläche anzeigt.
  function enumPreviewErrors(target, rows) {
    const felder = target.fields.filter((f) => target.rt.enumFields.includes(f));
    if (felder.length === 0) return [];
    const out = [];
    rows.forEach((row, index) => {
      for (const f of felder) {
        try {
          enumFieldValue(f, row[f]);
        } catch (err) {
          if (err.status !== 400) throw err;
          out.push({ row: index, field: f, value: String(row[f] ?? ""), error: err.message });
        }
      }
    });
    return out;
  }

  // Fehler beim Lesen der Datei → Antwort. bulk-import.js markiert eigene, inhaltsfreie Meldungen
  // (Grenzen, Zip-Prüfung) mit err.userFacing; alles andere ist ein interner ExcelJS-Fehler, der
  // allgemein bleibt, weil seine Meldung Bibliotheksdetails enthalten könnte. Nie den Dateiinhalt loggen.
  function sendExcelReadError(res, err, label) {
    console.error(label, err.userFacing ? err.message : err);
    const msg = err.userFacing ? err.message : "Excel-Datei konnte nicht gelesen werden. Ist es eine gültige .xlsx-Datei?";
    res.status(400).json({ error: msg });
  }

  app.post(`/api/customers/:id/bulk-import/:urlSegment/preview`, rateLimit.perUser(10, "import-preview", currentUser), uploadScan.single("file"), async (req, res) => {
    const target = bulkImportTarget(req.params.urlSegment);
    if (!target) return res.status(404).json({ error: "Unbekannter Datentyp" });
    if (!req.file) return res.status(400).json({ error: "Keine Datei hochgeladen" });
    try {
      // Unlike the global-search endpoint, the encrypted field IS included here — we're populating
      // it (e.g. a password column), not searching ciphertext. It gets encrypted at commit time by
      // insertRecordRow, same as a manually-typed entry; the preview just shows it in the clear
      // while the admin still has a chance to review/correct it before that happens.
      // Das URL-Segment wählt das passende Blatt der Mappe (Blattname, sonst Überschriften).
      const result = await parseBulkImport(req.file.buffer, target.fields, req.params.urlSegment);
      // Aufzählungsspalten schon in der Vorschau prüfen. Der Commit lehnt einen falschen Wert
      // ohnehin ab (enumFieldValue, 400) — aber erst, nachdem die Zeilen davor schon geschrieben
      // sind. Hier steht noch nichts in der Datenbank, und der Administrator sieht, WELCHE Zeile
      // er korrigieren muss, statt nur „irgendwo war eine ungültige Kategorie".
      result.fieldErrors = enumPreviewErrors(target, result.rows);
      res.json(result);
    } catch (err) {
      sendExcelReadError(res, err, "bulk-import preview error");
    }
  });

  // Prüft alle Zeilen eines Datentyps VOR dem ersten INSERT (Tiefen-Audit A1, Befund 1): ein
  // unmögliches Datum in Zeile 40 soll nicht 39 geschriebene Zeilen hinterlassen. Eindeutige Felder
  // (VLAN-ID) ebenso: gegen den Bestand UND innerhalb der Datei — sonst bräche der Import an der
  // zweiten „VLAN 10" mitten im Lauf ab (Sicherheits-Review doku-passwort). Wirft 400 mit Zeilennummer.
  async function validateBulkRows(target, customerId, rows, prefix = "") {
    const seenUnique = new Map();
    for (let i = 0; i < rows.length; i++) {
      try {
        validateRecordFields(target.rt, rows[i]);
        const merged = { ...rows[i], ...target.defaults };
        const uniqueValues = {};
        for (const f of target.rt.uniqueFields || []) {
          const kind = target.rt.fieldKinds[f];
          const v = kind ? typedFieldValue(f, kind, merged[f]) : String(merged[f] ?? "").trim();
          if (v === "") continue;
          const key = `${f}:${v}`;
          if (seenUnique.has(key)) {
            const err = new Error(`${TYPED_FIELD_LABELS[f] || f} ${v} steht schon in Zeile ${seenUnique.get(key)} dieser Datei.`);
            err.status = 400;
            throw err;
          }
          seenUnique.set(key, i + 1);
          uniqueValues[f] = v;
        }
        await assertUniqueInCustomer(target.rt, customerId, uniqueValues, null);
      } catch (err) {
        if (err && err.status === 400) {
          const wrapped = new Error(`${prefix}Zeile ${i + 1}: ${err.message}`);
          wrapped.status = 400;
          throw wrapped;
        }
        throw err;
      }
    }
  }

  app.post(`/api/customers/:id/bulk-import/:urlSegment/commit`, async (req, res) => {
    const target = bulkImportTarget(req.params.urlSegment);
    if (!target) return res.status(404).json({ error: "Unbekannter Datentyp" });
    const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
    if (rows.length === 0) return res.status(400).json({ error: "Keine Zeilen zum Importieren" });
    const customerName = await customerNameOf(req.params.id);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const actor = currentUser(req);
    try {
      await validateBulkRows(target, req.params.id, rows);
    } catch (err) {
      if (err && err.status === 400) return res.status(400).json({ error: err.message });
      throw err;
    }
    const items = [];
    try {
      for (const row of rows) {
        items.push(
          await insertRecordRow(req, target.rt, req.params.id, customerName, { ...row, ...target.defaults }, actor, "Import via Excel-Vorlage")
        );
      }
    } catch (err) {
      // Ein abgelehntes Feld (z. B. eine unbekannte Kategorie) ist eine 400 mit eigener Meldung,
      // kein 500er — die schon geschriebenen Zeilen bleiben stehen, genau wie bisher bei jedem
      // anderen Fehler mitten im Import (der Import ist bewusst keine Transaktion: der
      // Administrator sieht in der Antwort, wie weit er gekommen ist).
      if (sendFieldError(res, err)) return;
      throw err;
    }
    res.status(201).json({ items });
  });

  // --- Gesamt-Import einer Excel-Mappe (2026-09-29) ---
  // Eine Datei, alle Blätter: Geräte, Benutzer, Provider, Zugangsdaten, Lizenzen und die
  // Netzwerkangaben aus dem Kopf des Geräteblatts in EINER Vorschau. Gelesen wird lokal
  // (bulk-import.js) — kein Zellwert geht an einen externen Dienst. Die Netzwerkangaben speichert die
  // Oberfläche danach über PUT /api/locations/:id/network-overview (dort Prüfung + Passwort-Verlauf).
  const BULK_ALL_KEYS = ["general-devices", "users", "providers", "access-credentials", "licenses"];
  const BULK_ALL_LABELS = { "general-devices": "Geräte", users: "Benutzer", providers: "Provider", "access-credentials": "Zugänge", licenses: "Lizenzen" };

  app.post(`/api/customers/:id/bulk-import-all/preview`, rateLimit.perUser(10, "import-preview", currentUser), uploadScan.single("file"), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "Keine Datei hochgeladen" });
    const targets = Object.fromEntries(BULK_ALL_KEYS.map((k) => [k, bulkImportTarget(k)]).filter(([, t]) => t));
    try {
      const parsed = await parseWorkbook(req.file.buffer, Object.fromEntries(Object.entries(targets).map(([k, t]) => [k, t.fields])));
      for (const section of parsed.sections) section.fieldErrors = enumPreviewErrors(targets[section.key], section.rows);
      res.json(parsed);
    } catch (err) {
      sendExcelReadError(res, err, "bulk-import-all preview error");
    }
  });

  // { sections: [{ key, rows }] } — erst ALLE Abschnitte prüfen, dann schreiben. Die Reihenfolge ist
  // die der Datentypen oben: Geräte vor Benutzern, damit „Gerät" eines Benutzers das eben
  // angelegte Gerät finden kann (autoLinkGeneralDevice in insertRecordRow).
  app.post(`/api/customers/:id/bulk-import-all/commit`, async (req, res) => {
    const input = Array.isArray(req.body.sections) ? req.body.sections : [];
    const sections = [];
    for (const s of input) {
      const target = s && BULK_ALL_KEYS.includes(s.key) ? bulkImportTarget(s.key) : null;
      if (!target) return res.status(400).json({ error: "Unbekannter Datentyp" });
      const rows = Array.isArray(s.rows) ? s.rows.filter((r) => r && typeof r === "object") : [];
      if (rows.length) sections.push({ key: s.key, target, rows });
    }
    if (sections.length === 0) return res.status(400).json({ error: "Keine Zeilen zum Importieren" });
    sections.sort((a, b) => BULK_ALL_KEYS.indexOf(a.key) - BULK_ALL_KEYS.indexOf(b.key));
    const customerName = await customerNameOf(req.params.id);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const actor = currentUser(req);
    try {
      for (const s of sections) await validateBulkRows(s.target, req.params.id, s.rows, `${BULK_ALL_LABELS[s.key]}, `);
    } catch (err) {
      if (err && err.status === 400) return res.status(400).json({ error: err.message });
      throw err;
    }
    const result = {};
    try {
      for (const s of sections) {
        result[s.key] = [];
        for (const row of s.rows) {
          result[s.key].push(
            await insertRecordRow(req, s.target.rt, req.params.id, customerName, { ...row, ...s.target.defaults }, actor, "Import via Excel-Mappe")
          );
        }
      }
    } catch (err) {
      if (sendFieldError(res, err)) return;
      throw err;
    }
    res.status(201).json({ items: result });
  });

  // Global, cross-customer view — everything expiring within `days` (default 60, generous enough to
  // give a technician real lead time) OR already expired, oldest/most-urgent first. Deliberately
  // view-only: no email/Slack alerting infra exists yet (see the security audit's D4 note), this is
  // a dashboard you check, same posture as lookup's SSL-Watchlist.
  //
  // Als eigene Funktion, weil das Ablauf-Dashboard (GET /api/ablauf in assets-routes.js) dieselben
  // Zeilen braucht und diese Abfrage nicht ein zweites Mal abgeschrieben werden soll — mitsamt ihrem
  // Schutz gegen krumme Freitext-Datumsangaben, der genau einmal richtig sein muss.
  // `customerId` ist optional: ohne ihn über alle Kunden, mit ihm über einen. `activeOnly`
  // (Fristen-Erinnerungen, Welle 3 Paket I): zusätzlich inaktive Kunden ausschließen — s. die gleiche
  // Begründung bei assetsRoutes.expiringAssets. Nicht gesetzt lässt das bestehende Verhalten (Digest,
  // /api/ablauf, /api/licenses/expiring) unverändert.
};
