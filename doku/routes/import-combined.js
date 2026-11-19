// Kombinierter Geräte-Import
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const path = require("path");
const { parseScanFile, guessDeviceType } = require("../import-scan");
const { parseWindowsExport, mergeDeviceSources } = require("../windows-import");
const { importDate } = require("../lib/import-date");
const { parseRmmExport } = require("../rmm-import");
const deviceMatch = require("../device-match");
const deviceMerge = require("../device-merge");
const rateLimit = require("../rate-limit");

module.exports = function register(app, deps) {
  const { MAC_RE, RECORD_TYPE_REGISTRY, currentUser, customerNameOf, insertRecordRow, ipInDhcpRange,
    logAudit, lookupMacVendor, maskSecret, mergeDeviceRows, normName, parseDhcpRange, pickImportLocation,
    pool, requirePermission, resolveLocationId, uploadScan, upsertNetworkOverviewPartial } = deps;

  // --- Kombinierter Geräte-Import: Windows-Export + Netzwerk-Scan + RMM-Export in einem Rutsch ---
  // Accepts up to three optional files in one request and merges their device candidates into one
  // deduplicated review list (see windows-import.js's mergeDeviceSources) instead of running three
  // separate imports the admin would have to reconcile by hand. The RMM export's "Letzte Anmeldung"
  // (last logged-on user) is the one genuinely new capability this unlocks: on commit, a device
  // whose last-logon username matches a known/just-created user auto-links them — a much more
  // reliable signal than guessing from name similarity, since it's literally "who used this PC last".
  const uploadCombinedFields = uploadScan.fields([
    { name: "windowsFile", maxCount: 1 },
    { name: "scanFile", maxCount: 1 },
    { name: "rmmFile", maxCount: 1 },
  ]);

  app.post("/api/customers/:id/combined-import/preview", rateLimit.perUser(10, "import-preview", currentUser), uploadCombinedFields, async (req, res) => {
    const customerRes = await pool.query(`SELECT id FROM customers WHERE id = $1`, [req.params.id]);
    if (customerRes.rows.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });

    const files = req.files || {};
    let windowsData = null;
    let scanRows = [];
    let rmmDevices = [];
    try {
      if (files.windowsFile?.[0]) windowsData = parseWindowsExport(files.windowsFile[0].buffer);
      if (files.scanFile?.[0]) {
        const f = files.scanFile[0];
        const ext = path.extname(f.originalname).slice(1).toLowerCase();
        scanRows = parseScanFile(f.buffer, ext).rows;
      }
      if (files.rmmFile?.[0]) rmmDevices = parseRmmExport(files.rmmFile[0].buffer).devices;
    } catch (err) {
      // Unlike the single-file windows-import route above, this one also runs parseScanFile — which
      // (unlike the other two parsers here) has no validation throws of its own, so an error reaching
      // this catch could be a raw fast-xml-parser/csv-parse/iconv-lite exception. Log it, show a
      // generic message, same as the standalone scan-import route's equivalent catch.
      console.error("combined-import parse error", err);
      return res.status(400).json({ error: "Eine der hochgeladenen Dateien konnte nicht gelesen werden." });
    }
    if (!windowsData && scanRows.length === 0 && rmmDevices.length === 0) {
      return res.status(400).json({ error: "Keine der hochgeladenen Dateien enthielt verwertbare Daten." });
    }

    const locationId = await pickImportLocation(req, res, req.params.id);
    if (!locationId) return; // 409 with the location list already sent

    // Priority order (most to least trusted): das Skript (AD, our own export — most accurate),
    // dann RMM (rich, richtiger als ein bloßer Netzwerk-Scan), dann der Netzwerk-Scan zuletzt — dessen
    // DNS-Namen stimmen erfahrungsgemäß oft nicht, also nur als Stütze für Felder, die sonst leer
    // blieben (see windows-import.js's mergeDeviceSources: earlier sources win, later ones only fill
    // blanks).
    const sourceLists = [];
    if (windowsData && windowsData.computers.length > 0) {
      sourceLists.push({ label: "AD", items: windowsData.computers });
    }
    // v2-Quellen des Skripts (siehe windows-import.js). Reihenfolge nach Namensqualität: AD und
    // Hyper-V kennen den echten Hostnamen, das RMM ebenso; eine DHCP-Reservierung trägt den Namen,
    // den mal jemand ins DHCP getippt hat; der DNS-Eintrag beweist am wenigsten.
    if (windowsData && windowsData.vms.length > 0) sourceLists.push({ label: "Hyper-V", items: windowsData.vms });
    if (rmmDevices.length > 0) sourceLists.push({ label: "RMM", items: rmmDevices });
    if (windowsData && windowsData.printers.length > 0) sourceLists.push({ label: "Drucker", items: windowsData.printers });
    if (windowsData && windowsData.dhcpReservations.length > 0) {
      sourceLists.push({ label: "DHCP", items: windowsData.dhcpReservations });
    }
    if (scanRows.length > 0) {
      sourceLists.push({
        label: "Netzwerk-Scan",
        items: scanRows
          .filter((r) => r.name)
          .map((r) => ({
            name: r.name,
            ip_adresse: r.ip,
            mac_adresse: r.mac,
            os: "",
            geraetetyp: r.suggestedType,
            standort: "",
            bemerkungen: [r.manufacturer ? `Hersteller: ${r.manufacturer}` : "", r.comment].filter(Boolean).join(" · "),
            lastLogonUser: "",
          })),
      });
    }
    if (windowsData && windowsData.dnsRecords.length > 0) sourceLists.push({ label: "DNS", items: windowsData.dnsRecords });

    const merged = mergeDeviceSources(sourceLists);

    // Gerätetyp aus dem MAC-Hersteller ableiten, wo keine Quelle einen liefert. Das lief bisher NUR
    // im alten Netzwerk-Scan-Import — im kombinierten Import fehlte es, weshalb beim ersten echten
    // Durchlauf 64 von 124 Geräten ohne Typ ankamen (der Scan-Export bringt oft keine
    // Hersteller-Spalte mit, die MAC aber immer). Die Datenbank dafür liegt lokal im Image
    // (data/mac-vendors.tsv, IEEE-OUI) — es geht dabei nichts ins Netz.
    await Promise.all(
      merged
        .filter((d) => !d.geraetetyp && MAC_RE.test(d.mac_adresse || ""))
        .map(async (d) => {
          const vendor = await lookupMacVendor(d.mac_adresse);
          if (!vendor) return;
          d.geraetetyp = guessDeviceType(vendor, d.mac_adresse) || d.geraetetyp;
          if (!String(d.bemerkungen || "").includes(vendor)) {
            d.bemerkungen = [d.bemerkungen, `Hersteller: ${vendor}`].filter(Boolean).join(" · ");
          }
        })
    );
    const [existingDevicesRes, existingUsersRes, networkRes, locationsRes] = await Promise.all([
      pool.query(
        `SELECT id, name, ip_adresse, mac_adresse, geraetetyp, os, standort, bemerkungen, location_id
       FROM general_devices WHERE customer_id = $1 ORDER BY id`,
        [req.params.id]
      ),
      pool.query(`SELECT benutzer FROM it_users WHERE customer_id = $1`, [req.params.id]),
      pool.query(`SELECT dhcp_bereich, gateway FROM network_overview WHERE location_id = $1`, [locationId]),
      pool.query(`SELECT id, name FROM locations WHERE customer_id = $1 ORDER BY name`, [req.params.id]),
    ]);
    const existingDevices = existingDevicesRes.rows;
    const existingUserNames = new Set(existingUsersRes.rows.map((r) => r.benutzer.toLowerCase()));
    const knownUsernamesNorm = existingUsersRes.rows
      .map((r) => normName(r.benutzer))
      .concat(windowsData ? windowsData.users.map((u) => normName(u.benutzer)) : [])
      .filter(Boolean);
    const dhcpRange = parseDhcpRange(networkRes.rows[0]?.dhcp_bereich);
    const gateway = (networkRes.rows[0]?.gateway || "").trim();

    // Two definite-signal overrides, applied after the merge so they win regardless of which source
    // originally guessed the type: an OS string that says "server" (VM or physical, either way it's
    // a server — this is what "VM oder Standalone-Server direkt als Server markieren" means in
    // practice, since none of the three import sources has an explicit "is this a VM" flag) marks
    // Server; an IP that matches the documented Gateway marks Firewall (the common case — a plain
    // Router without firewall duties is rare enough on these networks that this is a fine default,
    // same "meist die Firewall" the admin can still correct in the review step).
    for (const d of merged) {
      if (/server/i.test(d.os)) d.geraetetyp = "Server";
      if (gateway && d.ip_adresse === gateway) d.geraetetyp = "Firewall";
    }

    // Same DHCP-range noise filter as the plain network-scan import: drop devices with a
    // dynamic-looking IP unless they're clearly someone's workstation, and show "DHCP" instead of
    // the (about-to-change) lease IP for the ones that are kept.
    // --- DHCP-Regel (ausdrückliche Vorgabe des Nutzers) ---
    // Ein Gerät mit einer DHCP-Adresse wird NICHT importiert, außer es steht auch in der Rechnerliste
    // des Skripts (AD-Computer, der Server selbst, Hyper-V-VMs). Vorher entschied das eine Heuristik
    // über Benutzernamen ("sieht aus wie jemandes Arbeitsplatz") — das war nicht, was verlangt war.
    // Betrifft auch DHCP-Reservierungen: sie sind zwar feste Adressen, aber eben DHCP.
    // Nichts davon verschwindet still: solche Geräte stehen mit Begründung in der Vorschau, nur eben
    // auf "Ignorieren" vorausgewählt, und ein Klick holt sie doch herein.
    const scriptNames = new Set();
    const scriptMacs = new Set();
    if (windowsData) {
      for (const item of [windowsData.server, ...windowsData.computers, ...windowsData.vms]) {
        const n = deviceMatch.normName(item.name);
        if (n) scriptNames.add(n);
        for (const m of deviceMatch.macsOf(item)) scriptMacs.add(m);
      }
    }
    function inScriptList(d) {
      if (deviceMatch.macsOf(d).some((m) => scriptMacs.has(m))) return true;
      const n = deviceMatch.normName(d.name);
      return !!n && scriptNames.has(n);
    }

    const devices = merged
      .map((d) => {
        const dynamicIp = ipInDhcpRange(d.ip_adresse, dhcpRange);
        const isDhcp = dynamicIp || d.staticLease;
        const skipReason =
          isDhcp && !inScriptList(d)
            ? d.staticLease
              ? "DHCP-Reservierung, nicht in der Rechnerliste des Skripts"
              : "DHCP-Adresse, nicht in der Rechnerliste des Skripts"
            : "";
        // Die tatsächliche Lease-Adresse ändert sich beim nächsten Neustart — dokumentiert wird
        // deshalb "DHCP" statt einer Zahl, die morgen falsch ist. Feste Reservierungen behalten ihre.
        const ip = dynamicIp && !d.staticLease ? "DHCP" : d.ip_adresse;
        const candidate = { ...d, ip_adresse: ip, skipReason };
        // Gegen den Bestand abgleichen: MAC → Name → (nur als Verdacht) IP. Siehe device-match.js.
        const match = deviceMatch.matchExisting(candidate, existingDevices);
        const diff = match ? deviceMatch.diffFields(candidate, match.row) : { fills: [], appends: [], conflicts: [] };
        // Der RMM-Export bringt seinen eigenen Standort-Text mit — passt er auf einen angelegten
        // Standort, wird das Gerät gleich dort einsortiert statt "ohne Standort" zu landen.
        const locName = deviceMatch.normName(candidate.standort);
        const suggestedLocation = locName ? locationsRes.rows.find((l) => deviceMatch.normName(l.name) === locName) : null;
        return {
          ...candidate,
          suggestedLocationId: suggestedLocation ? suggestedLocation.id : null,
          match: match ? { id: match.row.id, name: match.row.name, reason: match.reason } : null,
          fills: diff.fills,
          appends: diff.appends,
          conflicts: diff.conflicts,
          // Ein Treffer nur über die IP ist ein Verdacht, kein Beweis (DHCP vergibt Adressen neu) —
          // deshalb ist die Voreinstellung dort "neu anlegen" und der Abgleich nur ein Hinweis.
          defaultMode: match ? (match.reason === "ip" ? "create" : "update") : "create",
          // Abgewählt kommen: Karteileichen (AD-Objekt seit über einem Jahr nicht angemeldet oder
          // deaktiviert) und alles, was die DHCP-Regel oben aussortiert hat.
          includeDefault: !(skipReason || d.disabled || (typeof d.inactiveDays === "number" && d.inactiveDays > 365)),
        };
      });

    let serverExisting = null;
    let users = [];
    if (windowsData) {
      const serverMatch = deviceMatch.matchExisting(windowsData.server, existingDevices);
      serverExisting = serverMatch ? { id: serverMatch.row.id, name: serverMatch.row.name, reason: serverMatch.reason } : null;
      users = windowsData.users.map((u) => ({
        ...u,
        alreadyExists: existingUserNames.has(u.benutzer.toLowerCase()),
        includeDefault: !(u.disabled || (typeof u.inactiveDays === "number" && u.inactiveDays > 365)),
      }));
    }

    // Doppel-Einträge, die schon vor diesem Import im Bestand lagen — im Review-Schritt mit angeboten,
    // weil genau dann jemand hinschaut (und weil ein Import auf einen doppelten Bestand draufzuspielen
    // die Verwirrung nur verdoppelt).
    const duplicateGroups = deviceMatch.findDuplicateGroups(existingDevices).map((g) => {
      const keeper = deviceMatch.pickKeeper(g.rows);
      return {
        reason: g.reason,
        keepId: keeper.id,
        rows: g.rows.map((r) => ({ id: r.id, name: r.name, ip_adresse: r.ip_adresse, mac_adresse: r.mac_adresse, geraetetyp: r.geraetetyp, os: r.os })),
      };
    });

    res.json({
      scriptVersion: windowsData ? windowsData.scriptVersion : null,
      server: windowsData ? windowsData.server : null,
      serverExisting,
      network: windowsData ? windowsData.network : null,
      users,
      devices,
      duplicateGroups,
      locations: locationsRes.rows,
      locationId,
    });
  });

  // Ein vorhandenes Gerät aus dem Import ergänzen/korrigieren, statt es zu überspringen (das war der
  // bisherige Zustand: eine falsch dokumentierte IP blieb für immer falsch).
  //
  // Der Abgleich wird hier NEU gerechnet, nicht aus der Vorschau übernommen: zwischen Vorschau und
  // Speichern kann sich die Zeile geändert haben — im selben Commit sogar garantiert, wenn vorher
  // Doppel-Einträge zusammengeführt wurden (der erste Test hat genau das produziert: die
  // zusammengeführte Bemerkung "Altlast aus 2019" wurde von einem "Ergänzen" überschrieben, das sich
  // auf den leeren Vorher-Zustand bezog). Der Client schickt deshalb nur noch das Kandidaten-Gerät und
  // die Entscheidungen zu den Konflikten; was daraus ein Füllen, ein Anhängen oder ein Überschreiben
  // wird, entscheidet der Server am aktuellen Datenstand.
  //
  // Dadurch ist die Feld-Erlaubnisliste auch strukturell dicht: geschrieben wird ausschließlich, was
  // diffFields liefert (siehe device-match.js) — Passwort, Benutzername, Standort-Zuordnung und Tags
  // kann ein Import so gar nicht erreichen, egal was im Request steht.
  async function applyImportUpdate(req, customerId, customerName, actor, id, candidate, rawChoices, sourcesLabel) {
    const { rows } = await pool.query(`SELECT * FROM general_devices WHERE id = $1 AND customer_id = $2`, [id, customerId]);
    if (rows.length === 0) return null;
    const existing = rows[0];
    const choices = rawChoices && typeof rawChoices === "object" ? rawChoices : {};
    const diff = deviceMatch.diffFields(candidate && typeof candidate === "object" ? candidate : {}, existing);
    const updates = {};
    const changes = [];
    for (const f of diff.fills) {
      updates[f.field] = f.value;
      changes.push(`${f.field}: — → ${f.value}`);
    }
    for (const a of diff.appends) {
      updates[a.field] = a.result;
      changes.push(`${a.field}: ergänzt um ${a.value}`);
    }
    for (const c of diff.conflicts) {
      // Voreinstellung ist die des Review-Fensters (Maschinenfelder: neuer Wert) — eine abweichende
      // Entscheidung des Nutzers kommt als explizites "old"/"new" mit.
      const choice = choices[c.field] || (c.defaultNew ? "new" : "old");
      if (choice !== "new") continue;
      updates[c.field] = c.newValue;
      changes.push(`${c.field}: ${c.oldValue} → ${c.newValue}`);
    }
    const names = Object.keys(updates);
    if (names.length === 0) return { ...existing, unchanged: true };
    const updated = await pool.query(
      `UPDATE general_devices SET ${names.map((f, i) => `${f} = $${i + 1}`).join(", ")} WHERE id = $${names.length + 1} RETURNING *`,
      [...names.map((f) => updates[f]), id]
    );
    await logAudit(pool, {
      customerId,
      customerName,
      entityType: "general_device",
      entityName: updated.rows[0].name || "Gerät",
      action: "updated",
      detail: `Import-Abgleich (${sourcesLabel}): ${changes.join(", ")}`,
      actor,
    });
    return updated.rows[0];
  }

  app.post("/api/customers/:id/combined-import/commit", async (req, res) => {
    const customerName = await customerNameOf(req.params.id);
    if (!customerName) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const actor = currentUser(req);
    const body = req.body || {};
    // Zusammenführen legt Geräte in den Papierkorb — dasselbe Recht wie der eigene Merge-Endpunkt
    // (lib/permission-gates.js). Vor jedem Schreibschritt, damit kein halber Import entsteht.
    if (Array.isArray(body.merges) && body.merges.length > 0 && !requirePermission(req, res, "doku.delete")) return;
    let locationId = null;
    if (body.networkOverview && body.networkOverview.include) {
      locationId = await pickImportLocation(req, res, req.params.id);
      if (!locationId) return; // 409 with the location list already sent
    }
    const rtDevices = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === "general-devices");
    const rtUsers = RECORD_TYPE_REGISTRY.find((r) => r.urlSegment === "users");
    // See the Netzwerk-Scan commit route for the rule: picked Standort, else the only one, else null.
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
          "Import via kombinierten Geräte-Import",
          { lenient: true }
        );
        serverDeviceId = String(serverItem.id);
      }
    }

    // Deliberately NOT linked to the server here (unlike the standalone Windows-Server-Import,
    // where every AD user links straight to the domain controller since there's no better target
    // available). Here a network-scan/RMM device list is typically also present, and a user's own
    // workstation (matched below via the RMM's "Letzte Anmeldung") is a far more useful link than
    // "everyone points at the DC" — so users start unlinked and only fall back to the server
    // afterwards if no per-device match was found for them.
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
          // Deliberately not defaulted to the server name (unlike Windows-Server-Import's own
          // commit route above) -- a non-blank geraet here would make insertRecordRow's own
          // autoLinkGeneralDevice auto-link straight to the server before the device loop below
          // ever gets a chance to link the user to their actual workstation instead.
          benutzer: u.benutzer,
          passwort: u.passwort || "",
          email: u.email,
          geraet: u.geraet || "",
          sonstiges: u.sonstiges,
          linked_general_device_id: "",
        },
        actor,
        "Import via kombinierten Geräte-Import",
        { lenient: true }
      );
      createdUsers.push(item);
    }

    if (locationId) {
      await upsertNetworkOverviewPartial(locationId, req.params.id, customerName, actor, body.networkOverview, "Import via kombinierten Geräte-Import");
    }

    // Username -> {id, hasLink} lookup for the RMM last-logon auto-link below, re-read fresh so it
    // includes both pre-existing users and the ones just created above in this same commit.
    const allUsersRes = await pool.query(`SELECT id, benutzer, linked_general_device_id FROM it_users WHERE customer_id = $1`, [
      req.params.id,
    ]);
    const usernameMap = new Map();
    for (const u of allUsersRes.rows) {
      usernameMap.set(normName(u.benutzer), { id: u.id, hasLink: !!String(u.linked_general_device_id || "").trim() });
    }
    // So the response (and the on-screen/print import summary built from it) reflects the links set
    // below rather than each user's stale just-inserted state.
    const createdUserById = new Map(createdUsers.map((u) => [u.id, u]));

    // Doppel-Einträge zuerst zusammenführen, dann importieren: sonst gleicht der Import gegen einen
    // Bestand ab, in dem dasselbe Gerät zweimal steht, und verteilt seine Korrekturen auf beide.
    const mergeResults = [];
    const mergeErrors = [];
    for (const m of Array.isArray(body.merges) ? body.merges : []) {
      const keepId = parseInt(m.keepId, 10);
      const dropIds = (Array.isArray(m.dropIds) ? m.dropIds : [])
        .map((v) => parseInt(v, 10))
        .filter((n) => Number.isInteger(n) && n > 0 && n !== keepId);
      if (!Number.isInteger(keepId) || dropIds.length === 0) continue;
      // Ein Konflikt (zwei Geräte mit je eigenem Agenten …) hält den Import nicht auf: diese Gruppe
      // bleibt unzusammengeführt und wird in der Antwort genannt.
      try {
        const result = await mergeDeviceRows(req, req.params.id, keepId, dropIds);
        if (result) mergeResults.push(result);
      } catch (err) {
        if (!(err instanceof deviceMerge.MergeConflictError)) throw err;
        mergeErrors.push({ keepId, error: err.message });
      }
    }

    const devicesIn = Array.isArray(body.devices) ? body.devices : [];
    const createdDevices = [];
    const updatedDevices = [];
    // name (lowercased) -> id of every device this commit touched, so the Hyper-V VMs can be linked
    // to their host afterwards regardless of whether they were created now or already existed.
    const touchedByName = new Map();
    let autoLinkedCount = 0;
    for (const d of devicesIn) {
      if (!d.include) continue;
      const sourcesLabel = Array.isArray(d.sources) ? d.sources.join("+") : "?";
      if (d.mode === "update" && d.matchId) {
        const updated = await applyImportUpdate(
          req,
          req.params.id,
          customerName,
          actor,
          parseInt(d.matchId, 10),
          d.candidate,
          d.choices,
          sourcesLabel
        );
        // Target gone (merged away or deleted between preview and commit) — skipped on purpose rather
        // than created, which would reintroduce exactly the duplicate this whole flow exists to avoid.
        if (!updated) continue;
        if (!updated.unchanged) updatedDevices.push(updated);
        touchedByName.set(String(updated.name || "").toLowerCase(), updated.id);
        continue;
      }
      const item = await insertRecordRow(
        req,
        rtDevices,
        req.params.id,
        customerName,
        {
          ip_adresse: d.ip_adresse,
          name: d.name,
          geraetetyp: d.geraetetyp,
          standort: d.standort,
          username: "",
          passwort: "",
          os: d.os,
          mac_adresse: d.mac_adresse,
          bemerkungen: d.bemerkungen,
          anschaffungsdatum: importDate(d.anschaffungsdatum),
          linked_device_id: "",
          // Der vom RMM-Standort abgeleitete Vorschlag gewinnt vor dem pauschalen Import-Standort —
          // insertRecordRow prüft ohnehin, dass die Location zu diesem Kunden gehört.
          location_id: d.location_id || deviceLocationId,
        },
        actor,
        `Import via kombinierten Geräte-Import (${sourcesLabel})`,
        { lenient: true }
      );
      createdDevices.push(item);
      touchedByName.set(String(item.name || "").toLowerCase(), item.id);
      if (d.lastLogonUser) {
        const match = usernameMap.get(normName(d.lastLogonUser));
        if (match && !match.hasLink) {
          await pool.query(`UPDATE it_users SET linked_general_device_id = $1, geraet = $3 WHERE id = $2`, [
            String(item.id),
            match.id,
            item.name,
          ]);
          match.hasLink = true;
          autoLinkedCount++;
          const cu = createdUserById.get(match.id);
          if (cu) {
            cu.linked_general_device_id = String(item.id);
            cu.geraet = item.name;
          }
        }
      }
    }

    // Fallback: any created user still unlinked after the per-device pass above (no RMM last-logon
    // match — e.g. a shared/group account, or no RMM export was even uploaded) gets connected to
    // the server instead, same as the standalone Windows-Server-Import always does — better than
    // being left orphaned, just no longer the first choice now that a specific PC link is possible.
    if (serverDeviceId) {
      for (const cu of createdUsers) {
        const entry = usernameMap.get(normName(cu.benutzer));
        if (entry && !entry.hasLink) {
          await pool.query(
            `UPDATE it_users SET linked_general_device_id = $1, geraet = CASE WHEN geraet = '' THEN $3 ELSE geraet END WHERE id = $2`,
            [serverDeviceId, entry.id, serverItem ? serverItem.name : ""]
          );
          entry.hasLink = true;
          cu.linked_general_device_id = serverDeviceId;
          if (!cu.geraet && serverItem) cu.geraet = serverItem.name;
        }
      }
    }

    // Hyper-V-VMs mit ihrem Host verknüpfen (device_relations, Label "hostet") — der Grund, warum VMs
    // überhaupt als eigene Geräte importiert werden statt als Zeile in den Bemerkungen des Hosts.
    // Braucht beide Seiten als echte Zeilen, läuft deshalb erst hier, nachdem alles angelegt wurde.
    let vmLinks = 0;
    if (serverDeviceId) {
      for (const d of devicesIn) {
        if (!d.include || !d.isVm) continue;
        const vmId = touchedByName.get(String(d.name || "").toLowerCase());
        if (!vmId || String(vmId) === String(serverDeviceId)) continue;
        const ins = await pool.query(
          `INSERT INTO device_relations (general_device_id, related_device_id, label, created_by) VALUES ($1, $2, 'hostet', $3)
         ON CONFLICT (general_device_id, related_device_id, label) DO NOTHING RETURNING id`,
          [parseInt(serverDeviceId, 10), vmId, actor]
        );
        if (ins.rows.length > 0) vmLinks++;
      }
    }

    res.status(201).json({
      server: serverItem,
      users: createdUsers,
      devices: createdDevices,
      updatedDevices,
      merges: mergeResults,
      mergeErrors,
      vmLinks,
      autoLinkedCount,
    });
  });

};
