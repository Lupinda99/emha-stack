// Domains, Netzwerk-Scan-Import, Windows-Server-Import, Duplikate
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const path = require("path");
const { encryptField, fieldAad } = require("../crypto-fields");
const { parseScanFile, guessDeviceType, diffAgainstExisting } = require("../import-scan");
const { parseWindowsExport } = require("../windows-import");
const { importDate } = require("../lib/import-date");
const deviceMatch = require("../device-match");
const deviceMerge = require("../device-merge");
const rateLimit = require("../rate-limit");

module.exports = function register(app, deps) {
  const { RECORD_TYPE_REGISTRY, currentUser, customerNameOf, hasPermission, insertRecordRow, ipInDhcpRange,
    isLikelyUserDevice, logAudit, maskSecret, normName, parseDhcpRange, pickImportLocation, pool,
    resolveLocationId, uploadScan } = deps;

  // Distinct domain names documented across a customer's Standorte — used purely as a display hint
  // on the Geräte tab (prefixing a plain "jdoe" username as "CONTOSO\jdoe" so the full logon name is
  // visible without retyping the domain into every single username field). Usually one value; a
  // customer with several differently-domained sites gets all of them and the frontend just doesn't
  // guess which applies to which device.
  app.get("/api/customers/:id/domains", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT DISTINCT no.domaene FROM network_overview no JOIN locations l ON l.id = no.location_id
     WHERE l.customer_id = $1 AND no.domaene <> '' ORDER BY no.domaene`,
      [req.params.id]
    );
    res.json({ domains: rows.map((r) => r.domaene) });
  });

  // --- Netzwerk-Scan-Import / Re-Scan (Advanced IP Scanner: File > Save as... > .csv/.xml) ---
  const SCAN_IMPORT_EXT = ["csv", "xml", "txt", "html", "htm"];
  const MAC_RE = /^[0-9A-Fa-f]{2}:([0-9A-Fa-f]{2}:){4}[0-9A-Fa-f]{2}$/;

  // Local IEEE OUI vendor lookup (data/mac-vendors.tsv) — lives in lib/mac-vendor.js since the agent
  // network scan (network-routes.js) uses it too.
  const { lookupMacVendor } = require("../lib/mac-vendor");

  // Step 1: parse the uploaded scan export and diff it against what's already documented — nothing
  // is written to the database here. Returns three buckets: brand-new devices, existing devices
  // whose IP/name now disagree with the scan (a re-scan), and a count of devices that matched with
  // no changes at all (not listed individually, just counted, so the review screen stays focused on
  // what actually needs a decision).
  app.post("/api/customers/:id/general-devices/import-preview", rateLimit.perUser(10, "import-preview", currentUser), uploadScan.single("file"), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "Keine Datei erhalten" });
    const ext = path.extname(req.file.originalname).slice(1).toLowerCase();
    if (!SCAN_IMPORT_EXT.includes(ext)) {
      return res
        .status(400)
        .json({ error: `Dateityp .${ext || "?"} wird nicht unterstützt (CSV, XML oder HTML aus Advanced IP Scanner).` });
    }
    const customerRes = await pool.query(`SELECT id FROM customers WHERE id = $1`, [req.params.id]);
    if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
    let parsed;
    try {
      parsed = parseScanFile(req.file.buffer, ext);
    } catch (err) {
      console.error("scan import parse error", err);
      return res.status(400).json({ error: "Datei konnte nicht gelesen werden — ist es ein gültiger CSV/XML-Export?" });
    }
    await Promise.all(
      parsed.rows
        .filter((r) => !r.manufacturer && MAC_RE.test(r.mac))
        .map(async (r) => {
          const vendor = await lookupMacVendor(r.mac);
          if (vendor) {
            r.manufacturer = vendor;
            r.suggestedType = guessDeviceType(vendor, r.mac);
          }
        })
    );
    const existingRes = await pool.query(`SELECT id, ip_adresse, name, mac_adresse FROM general_devices WHERE customer_id = $1`, [
      req.params.id,
    ]);
    const diffed = diffAgainstExisting(parsed.rows, existingRes.rows);
    const changedRows = diffed.filter((r) => r.matchStatus === "changed");
    const unchangedCount = diffed.filter((r) => r.matchStatus === "unchanged").length;

    // Newly-found devices sitting in the customer's DHCP range are dropped (dynamic-IP noise, not
    // worth documenting) unless the device's name matches a known user (e.g. "PC-TBOPP" for
    // "t.bopp") — those are kept, with the IP shown as "DHCP" instead of a lease that'll be stale by
    // the next re-scan. Already-documented devices (changedRows/unchangedCount) are untouched — a
    // re-scan must never silently drop something the admin already chose to document.
    const locationId = await pickImportLocation(req, res, req.params.id);
    if (!locationId) return; // 409 with the location list already sent
    const [usersRes, networkRes] = await Promise.all([
      pool.query(`SELECT benutzer FROM it_users WHERE customer_id = $1`, [req.params.id]),
      pool.query(`SELECT dhcp_bereich, gateway FROM network_overview WHERE location_id = $1`, [locationId]),
    ]);
    const knownUsernamesNorm = usersRes.rows.map((r) => normName(r.benutzer)).filter(Boolean);
    const dhcpRange = parseDhcpRange(networkRes.rows[0]?.dhcp_bereich);
    const gateway = (networkRes.rows[0]?.gateway || "").trim();
    const newRows = diffed
      .filter((r) => r.matchStatus === "new")
      .filter((r) => !ipInDhcpRange(r.ip, dhcpRange) || isLikelyUserDevice(r, knownUsernamesNorm))
      .map((r) => {
        let row = ipInDhcpRange(r.ip, dhcpRange) ? { ...r, ip: "DHCP" } : r;
        // A device whose IP is literally the documented Gateway is almost always the
        // router/Firewall-Appliance — a more certain signal than the vendor-based guess above, so it
        // wins even if that guess said something else.
        if (gateway && r.ip === gateway) row = { ...row, suggestedType: "Firewall" };
        return row;
      });

    res.json({ newRows, changedRows, unchangedCount, locationId });
  });

  // Step 2: "creates" are new devices — one general_devices insert + audit entry each, exactly like
  // a manual "+ Neuer Eintrag" would leave. "updates" are re-scan-detected IP/name changes on
  // already-documented devices — a targeted UPDATE touching only ip_adresse/name, deliberately never
  // the admin-maintained columns (Passwort, Standort, Benutzername, Betriebssystem, Bemerkungen,
  // Gerätetyp), which a scan has no data for and must never overwrite.
  app.post("/api/customers/:id/general-devices/import-commit", async (req, res) => {
    const customerName = await customerNameOf(req.params.id);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const creates = Array.isArray(req.body.creates) ? req.body.creates : [];
    const updates = Array.isArray(req.body.updates) ? req.body.updates : [];
    const actor = currentUser(req);
    // Which Standort the imported devices land at — the caller's explicit choice, or the customer's
    // only one. A customer with several Standorte and no choice made leaves them unassigned (null)
    // rather than guessing; the dashboard shows those under "ohne Standort" and they can be assigned
    // afterwards. Never a 409 here: a device import shouldn't be blocked by a question that only
    // affects a grouping.
    const deviceLocationId = await resolveLocationId(req.params.id, req.body.location_id);
    // Ohne „Passwörter ändern" kommen importierte Geräte ohne Passwort an (der Rest des Imports läuft).
    const mayImportSecrets = hasPermission(req, "doku.secrets-edit");
    let created = 0;
    for (const row of creates) {
      if (!mayImportSecrets) row.passwort = "";
      const values = [
        String(row.ip_adresse || "").trim(),
        String(row.name || "").trim(),
        String(row.geraetetyp || "").trim(),
        String(row.standort || "").trim(),
        String(row.username || "").trim(),
        encryptField(row.passwort, fieldAad("general_devices", "passwort", req.params.id)),
        String(row.os || "").trim(),
        String(row.mac_adresse || "").trim(),
        String(row.bemerkungen || "").trim(),
        deviceLocationId,
      ];
      const { rows: inserted } = await pool.query(
        `INSERT INTO general_devices
         (customer_id, ip_adresse, name, geraetetyp, standort, username, passwort, os, mac_adresse, bemerkungen, location_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
        [req.params.id, ...values, actor]
      );
      const item = inserted[0];
      await logAudit(pool, {
        customerId: req.params.id,
        customerName,
        entityType: "general_device",
        entityName: item.name || "Gerät",
        action: "created",
        detail: "Import via Netzwerk-Scan",
        actor,
        deviceId: item.id,
        recordTable: "general_devices",
        recordId: item.id,
      });
      created++;
    }
    let updated = 0;
    for (const u of updates) {
      const existingRes = await pool.query(`SELECT * FROM general_devices WHERE id = $1 AND customer_id = $2`, [
        u.id,
        req.params.id,
      ]);
      if (existingRes.rows.length === 0) continue;
      const existing = existingRes.rows[0];
      const newIp = String(u.ip_adresse || existing.ip_adresse).trim();
      const newName = String(u.name || existing.name).trim();
      await pool.query(`UPDATE general_devices SET ip_adresse = $1, name = $2 WHERE id = $3`, [newIp, newName, u.id]);
      const detailParts = [];
      if (newIp !== existing.ip_adresse) detailParts.push(`IP ${existing.ip_adresse || "-"} → ${newIp}`);
      if (newName !== existing.name) detailParts.push(`Name ${existing.name || "-"} → ${newName}`);
      await logAudit(pool, {
        customerId: req.params.id,
        customerName,
        entityType: "general_device",
        entityName: newName || existing.name || "Gerät",
        action: "updated",
        detail: `Re-Scan: ${detailParts.join(", ")}`,
        actor,
      });
      updated++;
    }
    res.status(201).json({ created, updated });
  });

  // Shared by the Windows-Server-Import and the combined-import commit routes below — only ever
  // fills in fields the export actually detected, and only when they're not already blank vs. what
  // the admin left in the review form: an explicit empty value here must never clobber an
  // already-documented field, so this is a targeted UPDATE of just these columns (COALESCE-by-hand
  // via CASE), never a full-row upsert like the plain PUT /network-overview route does.
  // opts.db/opts.audit wie bei insertRecordRow (Kunden-Starter): Client einer offenen Transaktion,
  // Verlauf darin ohne Ereignis, Eintrag gesammelt für flushAudits nach dem COMMIT.
  async function upsertNetworkOverviewPartial(locationId, customerId, customerName, actor, net, detail, opts = {}) {
    if (!net || !net.include) return;
    const db = opts.db || pool;
    const domaene = String(net.domaene || "").trim();
    const dns = String(net.dns || "").trim();
    const gateway = String(net.gateway || "").trim();
    const ipAdressbereich = String(net.ip_adressbereich || "").trim();
    const dhcpBereich = String(net.dhcp_bereich || "").trim();
    const oeffentlicheIp = String(net.oeffentliche_ip || "").trim();
    const domaenenAdmin = String(net.domaenen_admin || "").trim();
    await db.query(
      `INSERT INTO network_overview (location_id, customer_id, domaene, dns, gateway, ip_adressbereich, dhcp_bereich, oeffentliche_ip, domaenen_admin, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     ON CONFLICT (location_id) DO UPDATE SET
       domaene = CASE WHEN $3 <> '' THEN $3 ELSE network_overview.domaene END,
       dns = CASE WHEN $4 <> '' THEN $4 ELSE network_overview.dns END,
       gateway = CASE WHEN $5 <> '' THEN $5 ELSE network_overview.gateway END,
       ip_adressbereich = CASE WHEN $6 <> '' THEN $6 ELSE network_overview.ip_adressbereich END,
       dhcp_bereich = CASE WHEN $7 <> '' THEN $7 ELSE network_overview.dhcp_bereich END,
       oeffentliche_ip = CASE WHEN $8 <> '' THEN $8 ELSE network_overview.oeffentliche_ip END,
       domaenen_admin = CASE WHEN $9 <> '' THEN $9 ELSE network_overview.domaenen_admin END,
       updated_at = now()`,
      [locationId, customerId, domaene, dns, gateway, ipAdressbereich, dhcpBereich, oeffentlicheIp, domaenenAdmin]
    );
    const entry = {
      customerId,
      customerName,
      entityType: "network_overview",
      entityName: customerName,
      action: "updated",
      detail,
      actor,
    };
    if (Array.isArray(opts.audit)) {
      await logAudit(db, entry, { emit: false });
      opts.audit.push(entry);
    } else {
      await logAudit(pool, entry);
    }
  }

  // --- Windows-Server-Import (public/export-windows-server.ps1) ---
  // The technician runs the shipped PowerShell script on the target server, which reads server
  // info + every local/AD user (read-only, no passwords — Windows never exposes those) into one
  // JSON file. Same "parse -> admin reviews an editable preview -> explicit commit" shape as the
  // network-scan and Excel importers. The one thing unique to this importer: on commit, every
  // included user is automatically linked (it_users.linked_general_device_id) to the server device
  // they came from, so "import a server with all its users" produces one connected picture instead
  // of two disconnected lists the admin would have to cross-reference by hand.
  // Aus der Route herausgezogen, damit derselbe Ablauf auch fuer ein Inventar gilt, das ein Agent
  // geschickt hat (siehe /inventory-uploads/:id/preview weiter unten). Ein zweiter, fast gleicher
  // Pruefpfad fuer dieselben Daten waere genau die Sorte Verdopplung, die spaeter auseinanderlaeuft.
  async function buildWindowsImportPreview(customerId, buffer) {
    const parsed = parseWindowsExport(buffer);
    const existingDeviceRes = await pool.query(
      `SELECT id, name FROM general_devices WHERE customer_id = $1 AND lower(name) = lower($2) LIMIT 1`,
      [customerId, parsed.server.name]
    );
    const existingUsersRes = await pool.query(`SELECT benutzer FROM it_users WHERE customer_id = $1`, [customerId]);
    const existingUserNames = new Set(existingUsersRes.rows.map((r) => r.benutzer.toLowerCase()));
    const users = parsed.users.map((u) => ({ ...u, alreadyExists: existingUserNames.has(u.benutzer.toLowerCase()) }));

    const existingDevicesRes = await pool.query(`SELECT name FROM general_devices WHERE customer_id = $1`, [
      customerId,
    ]);
    const existingDeviceNames = new Set(existingDevicesRes.rows.map((r) => r.name.toLowerCase()));
    const computers = parsed.computers.map((c) => ({ ...c, alreadyExists: existingDeviceNames.has(c.name.toLowerCase()) }));

    return {
      server: parsed.server,
      serverExisting: existingDeviceRes.rows[0] || null,
      network: parsed.network,
      users,
      computers,
    };
  }

  app.post("/api/customers/:id/windows-import/preview", rateLimit.perUser(10, "import-preview", currentUser), uploadScan.single("file"), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "Keine Datei erhalten" });
    const customerRes = await pool.query(`SELECT id FROM customers WHERE id = $1`, [req.params.id]);
    if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
    try {
      res.json(await buildWindowsImportPreview(req.params.id, req.file.buffer));
    } catch (err) {
      // parseWindowsExport wirft ausschliesslich eigene, deutschsprachige Pruefmeldungen ohne
      // Bibliotheks-Interna — die duerfen direkt angezeigt werden, wie jeder andere 400er hier.
      res.status(400).json({ error: err.message });
    }
  });

  app.post("/api/customers/:id/windows-import/commit", async (req, res) => {
    const customerName = await customerNameOf(req.params.id);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const actor = currentUser(req);
    const body = req.body || {};
    // Only needed when there's actually a Netzwerkübersicht partial-update to write below — the
    // general_devices/it_users inserts in this route aren't location-scoped, so a customer with
    // several Standorte and no networkOverview data to import never has to disambiguate.
    let locationId = null;
    if (body.networkOverview && body.networkOverview.include) {
      locationId = await pickImportLocation(req, res, req.params.id);
      if (!locationId) return; // 409 with the location list already sent
    }
    const rtDevices = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === "general-devices");
    const rtUsers = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === "users");
    // Same rule as the Netzwerk-Scan commit: the Standort already picked for the Netzwerkübersicht,
    // else the customer's only one, else unassigned (never a blocking question — see there).
    const deviceLocationId = locationId || (await resolveLocationId(req.params.id, body.location_id));

    let serverDeviceId = "";
    let serverItem = null;
    const s = body.server || {};
    if (s.include) {
      if (s.existingId) {
        const { rows } = await pool.query(`SELECT * FROM general_devices WHERE id = $1 AND customer_id = $2`, [
          s.existingId,
          req.params.id,
        ]);
        if (rows.length > 0) {
          serverItem = maskSecret(rows[0], "passwort");
          serverDeviceId = String(rows[0].id);
        }
      } else {
        serverItem = await insertRecordRow(
          req,
          rtDevices,
          req.params.id,
          customerName,
          {
            ip_adresse: s.ip_adresse,
            name: s.name,
            geraetetyp: s.geraetetyp || "Server",
            standort: "",
            username: "",
            passwort: "",
            os: s.os,
            mac_adresse: "",
            bemerkungen: s.bemerkungen,
            anschaffungsdatum: importDate(s.anschaffungsdatum),
            linked_device_id: "",
            location_id: deviceLocationId,
          },
          actor,
          "Import via Windows-Server-Export",
          { lenient: true }
        );
        serverDeviceId = String(serverItem.id);
      }
    }

    const usersIn = Array.isArray(body.users) ? body.users : [];
    const createdUsers = [];
    for (const u of usersIn) {
      if (!u.include) continue;
      const item = await insertRecordRow(
        req,
        rtUsers,
        req.params.id,
        customerName,
        {
          benutzer: u.benutzer,
          passwort: u.passwort || "",
          email: u.email,
          geraet: u.geraet || (serverItem ? serverItem.name : ""),
          sonstiges: u.sonstiges,
          linked_general_device_id: serverDeviceId,
        },
        actor,
        "Import via Windows-Server-Export",
        { lenient: true }
      );
      createdUsers.push(item);
    }

    const computersIn = Array.isArray(body.computers) ? body.computers : [];
    const createdComputers = [];
    for (const c of computersIn) {
      if (!c.include) continue;
      const item = await insertRecordRow(
        req,
        rtDevices,
        req.params.id,
        customerName,
        {
          ip_adresse: c.ip_adresse,
          name: c.name,
          geraetetyp: c.geraetetyp || "PC",
          standort: "",
          username: "",
          passwort: "",
          os: c.os,
          mac_adresse: "",
          bemerkungen: c.bemerkungen,
          linked_device_id: "",
          location_id: deviceLocationId,
        },
        actor,
        "Import via Windows-Server-Export",
        { lenient: true }
      );
      createdComputers.push(item);
    }

    if (locationId) {
      await upsertNetworkOverviewPartial(locationId, req.params.id, customerName, actor, body.networkOverview, "Import via Windows-Server-Export");
    }

    res.status(201).json({ server: serverItem, users: createdUsers, computers: createdComputers });
  });

  // --- Doppelte Geräte zusammenführen ---
  // Two rows describing one physical device is the normal end state of years of documentation from
  // different sources — and every import makes it likelier. Seit dem Tiefen-Audit A1 (Befund 6) in
  // device-merge.js: eine Transaktion, alles wird umgehängt (Verknüpfungen, Dokument-Links, Anhänge,
  // RMM-Agent/-Richtlinie/-SNMP-Ziel), die entfernten Zeilen gehen in den Papierkorb und
  // device_key_aliases leitet ihre Geräteakte-Schlüssel g<id> auf den Behalter weiter. Zwei Geräte
  // mit je eigenem Agenten (Richtlinie, SNMP-Ziel) ergeben einen MergeConflictError → 409.
  async function mergeDeviceRows(req, customerId, keepId, dropIds) {
    const result = await deviceMerge.mergeDevicesTx(pool, { customerId: Number(customerId), keepId, dropIds, actor: currentUser(req) });
    if (!result) return null;
    const moved = deviceMerge.movedSummary(result.moved);
    await logAudit(pool, {
      customerId,
      customerName: await customerNameOf(customerId),
      entityType: "general_device",
      entityName: result.keeperName || "Gerät",
      action: "updated",
      detail: `Zusammengeführt mit ${result.losers.map((l) => `„${l.name}"`).join(", ")} (in den Papierkorb)${
      result.filled.length > 0 ? ` · übernommen: ${result.filled.join(", ")}` : ""
    }${moved ? ` · umgehängt: ${moved}` : ""}`,
      actor: currentUser(req),
    });
    return { keepId: result.keepId, merged: result.merged, filled: result.filled, moved: result.moved };
  }

  // Gerätetypen für schon vorhandene Geräte aus dem MAC-Hersteller nachtragen. Gegenstück zu der
  // Erkennung im Import (siehe dort) für alles, was vor dieser Verbesserung hereinkam — füllt
  // ausschließlich LEERE Typ-Felder, überschreibt also nie eine Einordnung, die jemand selbst
  // vorgenommen hat.
  app.post("/api/customers/:id/general-devices/fill-types-from-mac", async (req, res) => {
    const customerName = await customerNameOf(req.params.id);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const { rows } = await pool.query(
      `SELECT id, name, mac_adresse, bemerkungen FROM general_devices
     WHERE customer_id = $1 AND btrim(geraetetyp) = '' AND mac_adresse <> ''`,
      [req.params.id]
    );
    let filled = 0;
    for (const row of rows) {
      if (!MAC_RE.test(row.mac_adresse)) continue;
      const vendor = await lookupMacVendor(row.mac_adresse);
      if (!vendor) continue;
      const typ = guessDeviceType(vendor, row.mac_adresse);
      if (!typ) continue;
      const bemerkungen = String(row.bemerkungen || "").includes(vendor)
        ? row.bemerkungen
        : [row.bemerkungen, `Hersteller: ${vendor}`].filter(Boolean).join(" · ");
      await pool.query(`UPDATE general_devices SET geraetetyp = $1, bemerkungen = $2 WHERE id = $3`, [typ, bemerkungen, row.id]);
      filled++;
    }
    if (filled > 0) {
      await logAudit(pool, {
        customerId: req.params.id,
        customerName,
        entityType: "general_device",
        entityName: `${filled} Geräte`,
        action: "updated",
        detail: "Gerätetyp aus MAC-Hersteller nachgetragen",
        actor: currentUser(req),
      });
    }
    res.json({ filled, checked: rows.length });
  });

  // Doppel-Einträge im Bestand suchen — dieselbe Logik, die der Import-Abgleich benutzt, hier als
  // eigenes Werkzeug, damit die schon vorhandenen Geräte auch ohne neuen Import aufgeräumt werden können.
  app.get("/api/customers/:id/general-devices/duplicates", async (req, res) => {
    const { rows } = await pool.query(
      `SELECT gd.id, gd.name, gd.ip_adresse, gd.mac_adresse, gd.geraetetyp, gd.os, gd.standort, gd.bemerkungen, gd.location_id,
            gd.created_at, gd.created_by,
            EXISTS (SELECT 1 FROM rmm_agents a WHERE a.general_device_id = gd.id AND a.revoked_at IS NULL) AS has_agent
     FROM general_devices gd WHERE gd.customer_id = $1 ORDER BY gd.id`,
      [req.params.id]
    );
    const found = deviceMatch.findDuplicateGroups(rows);
    // Die Vorschau zeigt, was mitwandert (Tiefen-Audit A1): je Gerät Verknüpfungen, Dokument-Links,
    // Anhänge, RMM-Agent … — und ob sich die Gruppe überhaupt zusammenführen lässt.
    const counts = await deviceMerge.attachedCounts(pool, found.flatMap((g) => g.rows.map((r) => r.id)));
    const groups = found.map((g) => {
      const keeper = deviceMatch.pickKeeper(g.rows);
      const others = g.rows.filter((r) => r.id !== keeper.id);
      const groupCounts = new Map(g.rows.map((r) => [r.id, counts.get(r.id)]));
      return {
        reason: g.reason,
        keepId: keeper.id,
        // Only the import-visible fields are previewed here; the merge itself also carries username/
        // password/Standort across (see mergeDeviceRows), which are deliberately not shown in a list
        // that exists to compare devices, not to display credentials.
        fills: deviceMatch.fillsFromDuplicates(keeper, others, deviceMatch.IMPORT_FIELD_NAMES),
        rows: g.rows.map((r) => ({ ...r, carries: counts.get(r.id) })),
        conflicts: deviceMerge.conflictsOf(groupCounts),
      };
    });
    res.json({ groups });
  });

  app.post("/api/customers/:id/general-devices/merge", async (req, res) => {
    const keepId = parseInt(req.body.keepId, 10);
    const dropIds = (Array.isArray(req.body.dropIds) ? req.body.dropIds : [])
      .map((v) => parseInt(v, 10))
      .filter((n) => Number.isInteger(n) && n > 0 && n !== keepId);
    if (!Number.isInteger(keepId) || dropIds.length === 0) return res.status(400).json({ error: "Ungültige Auswahl." });
    let result;
    try {
      result = await mergeDeviceRows(req, req.params.id, keepId, dropIds);
    } catch (err) {
      if (err instanceof deviceMerge.MergeConflictError) return res.status(409).json({ error: err.message });
      throw err;
    }
    if (!result) return res.status(404).json({ error: "Geräte nicht gefunden." });
    res.json(result);
  });


  return { MAC_RE, buildWindowsImportPreview, lookupMacVendor, mergeDeviceRows, upsertNetworkOverviewPartial };
};
