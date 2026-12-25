// Globale Suche, Rechtemengen für Dienstaufrufe, Verlauf
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const deviceSearchQueries = require("../lib/device-search-queries");
const deviceAudit = require("../lib/device-audit");
const documentsRoutes = require("../documents-routes");
const assetsRoutes = require("../assets-routes");
const searchLinks = require("../lib/search-links");
const cableLog = require("../lib/cable-log");
const { auditTextSearch } = require("../lib/audit-search");
const { unrestricted } = require("../lib/rmm-scope");
const overviewText = require("../lib/rmm-overview-text");

module.exports = function register(app, deps) {
  const { RECORD_TYPE_REGISTRY, getPermissions, hasPermission, headerUtf8, isAdminReq, pool, serviceAuth,
    stackPerms } = deps;

  // --- Globale Suche (über alle Kunden) ---
  // Searches every record type's own non-encrypted columns (never the encrypted one — it's
  // ciphertext, searching it would be meaningless and would also mean decrypting every row just to
  // filter, which this deliberately avoids) plus rack devices and customers themselves. Column
  // names come only from RECORD_TYPE_REGISTRY (our own hardcoded config, populated at startup by
  // registerRecordType — never request input) before ever reaching SQL text; the search term itself
  // is always a parameterized placeholder.
  // Als eigene Funktion statt nur als Routenrumpf (Ops-Console 2026-09-22, Sicherheitsbericht 3.3):
  // GET /api/internal/search des Kundenstamms muss GENAU diese Suche benutzen und nicht eine zweite
  // danebenstellen — die Redaktion für die Console (keine Zugangsdaten, keine Hardware-Kennungen)
  // sitzt danach in central-customers.js' redactConsoleSearch, nicht in einer Parallelabfrage.
  // scope (Kundenkreis, P1): req.scope der Browser-Anfrage. Die Console ruft ohne (Dienstpfad, P6:
  // forUser) und bekommt bis dahin alles wie bisher.
  async function globalSearch(q, { includeAgents = false, scope = null } = {}) {
    if (String(q || "").trim().length < 2) return [];
    const inScope = (col) => (scope ? scope.sql(col) : "TRUE");
    // Audit 2026-09-23: % und _ aus der Eingabe sind Text, keine Platzhalter; Länge begrenzt.
    const like = `%${String(q).trim().slice(0, 200).replace(/[\\%_]/g, (c) => "\\" + c)}%`;
    const results = [];

    const customerRows = await pool.query(
      `SELECT id, name FROM customers WHERE deleted_at IS NULL AND ${inScope("id")} AND (name ILIKE $1 OR notes ILIKE $1) LIMIT 10`,
      [like]
    );
    customerRows.rows.forEach((c) =>
      results.push({ type: "Kunde", label: c.name, customerId: c.id, customerName: c.name, link: `/kunden/${c.id}` })
    );

    const deviceRows = await pool.query(
      `SELECT d.id, d.name, d.planned, r.id AS rack_id, r.customer_id, c.name AS customer_name
     FROM devices d JOIN racks r ON r.id = d.rack_id JOIN customers c ON c.id = r.customer_id AND c.deleted_at IS NULL
     WHERE ${inScope("r.customer_id")} AND d.name ILIKE $1 LIMIT 10`,
      [like]
    );
    deviceRows.rows.forEach((d) =>
      results.push({
        type: "Rack-Gerät",
        label: d.planned ? `${d.name} (geplant)` : d.name,
        customerId: d.customer_id,
        customerName: d.customer_name,
        link: searchLinks.rackDeviceHitLink(d.customer_id, d.id),
      })
    );

    // Schränke und Räume (2026-12-20): Name oder Notiz des Raums.
    const rackRows = await pool.query(
      `SELECT 'Schrank' AS kind, r.id, r.name, r.customer_id, c.name AS customer_name
         FROM racks r JOIN customers c ON c.id = r.customer_id AND c.deleted_at IS NULL
        WHERE ${inScope("r.customer_id")} AND r.name ILIKE $1
       UNION ALL
       SELECT 'Raum' AS kind, rr.id, rr.name, rr.customer_id, c.name AS customer_name
         FROM rack_rooms rr JOIN customers c ON c.id = rr.customer_id AND c.deleted_at IS NULL
        WHERE ${inScope("rr.customer_id")} AND (rr.name ILIKE $1 OR rr.notes ILIKE $1)
       LIMIT 10`,
      [like]
    );
    rackRows.rows.forEach((r) =>
      results.push({
        type: r.kind, label: r.name, customerId: r.customer_id, customerName: r.customer_name,
        link: r.kind === "Raum" ? `/raum/${r.id}` : `/schrank/${r.id}`,
      })
    );

    // Dosen der Gebäudeverkabelung (2026-12-21): Bezeichnung, Raum/Ort oder Notiz; Treffer führt zum Patchfeld-Port.
    const outletRows = await pool.query(
      `SELECT o.label, o.room, p.id AS port_id, p.port_number, d.id AS device_id, d.name AS device_name, r.id AS rack_id, r.name AS rack_name,
              r.customer_id, c.name AS customer_name
         FROM patch_outlets o JOIN ports p ON p.id = o.port_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
         JOIN customers c ON c.id = r.customer_id AND c.deleted_at IS NULL
        WHERE ${inScope("r.customer_id")} AND o.peer_port_id IS NULL AND (o.label ILIKE $1 OR o.room ILIKE $1 OR o.note ILIKE $1)
        ORDER BY o.label LIMIT 10`,
      [like]
    );
    outletRows.rows.forEach((o) =>
      results.push({
        type: "Dose",
        label: `Dose ${o.label}${o.room ? ` (${o.room})` : ""} → ${o.device_name}/${o.port_number}`,
        customerId: o.customer_id,
        customerName: o.customer_name,
        link: `/schrank/${o.rack_id}?weg=${o.port_id}`,
      })
    );

    // Kabelnummern (2026-12-25): „107“, „Nr. 107“ oder „Kabel 107“; Treffer führt zum Weg des Kabels. Nur vom Anfang an – „12“ meint
    // nicht jede 112 –, die genaue Nummer zuerst. Heißt eine Nummer selbst „Kabel 9“, findet auch das.
    const typed = like.slice(1, -1);
    const cableNo = typed.replace(/^(?:kabel(?:nummer)?|nr\.?)\s*(?:nr\.?\s*)?(?=\S)/i, "");
    const cableRows = (await pool.query(
      `SELECT x.*, r.id AS rack_id, r.customer_id, c.name AS customer_name
         FROM connections x JOIN ports p ON p.id = x.port_a_id JOIN devices d ON d.id = p.device_id JOIN racks r ON r.id = d.rack_id
         JOIN customers c ON c.id = r.customer_id AND c.deleted_at IS NULL
        WHERE ${inScope("r.customer_id")} AND x.cable_no <> '' AND (x.cable_no ILIKE $1 OR x.cable_no ILIKE $2) ORDER BY length(x.cable_no), lower(x.cable_no), x.id LIMIT 10`,
      [`${cableNo}%`, `${typed}%`]
    )).rows;
    for (const x of cableRows) {
      const [from, to] = await cableLog.describeCable(pool, x);
      results.push({
        type: "Kabel", label: `Kabel ${x.cable_no}: ${cableLog.cableName(from, to)}${x.planned ? " (geplant)" : ""}`,
        customerId: x.customer_id, customerName: x.customer_name, link: `/schrank/${x.rack_id}?weg=${x.port_a_id}`,
      });
    }

    for (const rt of RECORD_TYPE_REGISTRY) {
      // intFields are real INTEGER columns (general_devices.location_id), and "col ILIKE $1" against
      // one is a Postgres type error that would take the whole search down — they carry no
      // searchable text anyway (the Standort's *name* is found via the Kunde/Standort itself).
      // enumFields (access_credentials.kategorie) fliegen aus demselben Grund raus, aus dem sie eine
      // feste Werteliste haben: sie sind Einordnung, kein Text. „portal" als Suchwort brächte sonst
      // jeden Zugang dieser Kategorie als Treffer und verdeckte den einen, der wirklich gemeint war.
      const searchableFields = rt.fields.filter(
        (f) => f !== rt.encryptedField && !rt.intFields.includes(f) && !rt.numberFields.includes(f) && !rt.enumFields.includes(f)
      );
      if (searchableFields.length === 0) continue;
      // Every field must stay qualified with "t." here — several of these tables have their own
      // "name"-ish column that collides with customers.name once joined (crashed the whole process
      // the first time this shipped: an unqualified "name ILIKE $1" against general_devices was
      // ambiguous against customers.name, and Express 4 doesn't catch a rejected async handler, so
      // the uncaught error took the entire service down, not just this one request).
      const whereClause = searchableFields.map((f) => `t.${f} ILIKE $1`).join(" OR ");
      const { rows } = await pool.query(
        `SELECT t.id, t.customer_id, t.${rt.nameField} AS name, c.name AS customer_name
       FROM ${rt.table} t JOIN customers c ON c.id = t.customer_id AND c.deleted_at IS NULL
       WHERE ${inScope("t.customer_id")} AND (${whereClause}) LIMIT 10`,
        [like]
      );
      rows.forEach((r) =>
        results.push({
          type: rt.entityLabel,
          // Der stabile Bezeichner neben der (übersetzbaren, umbenennbaren) Beschriftung: die
          // Redaktion für die Ops-Console sperrt danach, nicht nach `type` — eine Umbenennung des
          // Reiters darf den Riegel aus Sicherheitsbericht 3.3 nicht öffnen. Er verlässt doku nie:
          // consoleSearchResult() in central-customers.js baut die Antwort aus einer festen
          // Feldliste, in der `entityType` nicht vorkommt.
          entityType: rt.entityType,
          label: r.name,
          customerId: r.customer_id,
          customerName: r.customer_name,
          // Opens straight into the matching tab instead of always defaulting to Netzwerk-Übersicht,
          // so a "Zugangsdaten"-Treffer doesn't leave the user hunting for it themselves.
          // IT-Dokumentation lives at /kunden/:id/it-doku again (2026-09-15) — the bare /kunden/:id
          // is the Kunden-Dashboard, which is not where a specific record hit belongs.
          // VLANs sind die eine Ausnahme: sie sind seit 2026-09-15 KEIN Reiter der
          // IT-Dokumentation mehr, sondern eine eigene Seite (app.js, renderVlansPage). Ein
          // `?tab=vlans` landete deshalb stillschweigend auf dem Vorgabereiter Netzwerk — der
          // Treffer war sichtbar, führte aber nirgendwohin.
          // Geräte führen direkt auf die Geräteseite (lib/search-links.js).
          link: searchLinks.recordHitLink(rt.urlSegment, r.customer_id, r.id),
        })
      );
    }

    // Vertiefte Gerätesuche (Paket rl-suche-bericht): Geräte, die nur über MAC (aa:bb wie AA-BB wie aabb),
    // Tag, und mit rmm.view auch Seriennummer, Agent-Hostname oder angemeldeten Benutzer passen. Die
    // Registry-Suche oben fand sie nicht; was sie schon fand (gleicher Link), steht nicht doppelt da.
    // Zeile: Kunde · Gerät · Treffergrund (matchReason, in der Console-Antwort als „Treffer: …").
    try {
      const known = new Set(results.filter((r) => r.entityType === "general_device").map((r) => r.link));
      for (const d of await deviceSearchQueries.extraDeviceHits(pool, q, { rmm: includeAgents, serial: includeAgents })) {
        const link = searchLinks.recordHitLink("general-devices", d.customer_id, d.id);
        if (known.has(link)) continue;
        results.push({ type: "Gerät", entityType: "general_device", label: d.name, customerId: d.customer_id, customerName: d.customer_name, link, matchReason: d.match_reason });
      }
    } catch (err) {
      console.error("Zusatzsuche Geräte fehlgeschlagen:", err.message);
    }

    // Reine Agent-Geräte (Nutzermeldung 2026-09-29): ein Rechner, der nur als RMM-Agent existiert, hat
    // keine general_devices-Zeile und blieb deshalb unauffindbar. Nur Agenten OHNE verknüpftes
    // Doku-Gerät (sonst doppelte Treffer neben dem Gerät) und nicht gesperrt/deinstalliert (die
    // Geräteliste zeigt sie ebenfalls nicht, device-list-merge.js). Nur mit dem Recht rmm.view; die
    // Console-Suche fragt ohne Nutzer und schließt sie aus. Nur der Hostname — keine Kennungen.
    if (includeAgents) {
      try {
        const { rows } = await pool.query(
          `SELECT a.id, a.customer_id, a.hostname, c.name AS customer_name
         FROM rmm_agents a JOIN customers c ON c.id = a.customer_id AND c.deleted_at IS NULL
         WHERE ${inScope("a.customer_id")} AND a.general_device_id IS NULL AND a.status NOT IN ('revoked', 'disabled') AND a.revoked_at IS NULL
           AND a.hostname ILIKE $1
         ORDER BY lower(a.hostname) LIMIT 10`,
          [like]
        );
        rows.forEach((a) =>
          results.push({
            type: "Gerät (Agent)",
            label: a.hostname,
            customerId: a.customer_id,
            customerName: a.customer_name,
            link: searchLinks.agentHitLink(a.customer_id, a.id),
          })
        );
      } catch (err) {
        console.error("Agent-Suche fehlgeschlagen:", err.message);
      }
    }

    // Kundendokumente (2026-09-21): echte Volltextsuche über Titel UND Text, nicht ILIKE wie oben —
    // ein Dokument ist Fließtext, und "Backup" soll auch "Backups" und "Backup-Konzept" finden. Der
    // GIN-Index aus Migration 014 trägt das; siehe documents-routes.js, searchDocuments.
    try {
      for (const hit of await documentsRoutes.searchDocuments(pool, q, 10, scope)) results.push(hit);
    } catch (err) {
      // Die Suche darf an einem Teilbereich nicht ganz scheitern: die übrigen Treffer stehen schon.
      console.error("Dokumentsuche fehlgeschlagen:", err.message);
    }

    // Flexible Assets (2026-09-21): ebenfalls echte Volltextsuche, über Name UND alle Feldwerte —
    // ein Asset hat keine festen Spalten, die man wie oben einzeln mit ILIKE abfragen könnte. Der
    // GIN-Index aus Migration 015 trägt das; siehe assets-routes.js, searchAssets.
    try {
      for (const hit of await assetsRoutes.searchAssets(pool, q, 10, scope)) results.push(hit);
    } catch (err) {
      console.error("Asset-Suche fehlgeschlagen:", err.message);
    }

    // Zweiter Riegel: auch Treffer aus Hilfsabfragen ohne eigenen Filter (extraDeviceHits) nur im Kreis.
    return (scope ? scope.filterRows(results, (r) => r.customerId) : results).slice(0, 60);
  }

  // Strg+K (Befehlspalette des Kundenstamms): der Aufrufer reist als X-Console-Actor/-Groups mit.
  // Dieselbe Rechteberechnung wie getPermissions() (Gruppen + Rolle aus den Einstellungen,
  // fail-closed) — nur für die reinen Agent-Treffer, die sonst an rmm.view hängen.
  async function consoleMayViewAgents(req) {
    // Nutzer/Gruppen nur vom Kundenstamm (Dienst-Token iss customers).
    if (!serviceAuth.trustCallerContext(req, ["customers"])) return false;
    const username = headerUtf8(req, "X-Console-Actor");
    if (!username) return false;
    const rawGroups = req.header("X-Console-Groups") || "";
    const view = { header: (name) => (/^x-authentik-groups$/i.test(name) ? rawGroups : "") };
    if (!headerUtf8(view, "X-Authentik-Groups").split("|").includes("admins")) {
      try {
        view.rolePerms = await stackPerms.permissionsFor(username);
      } catch {
        view.rolePerms = { source: "gesperrt", roles: [], permissions: new Set(), reason: "fehler" };
      }
    }
    return hasPermission(view, "rmm.view");
  }

  // Dieselbe Rechteberechnung für „Verknüpft" (Paket objektref): die ganze Rechtemenge des Aufrufers
  // oder null, wenn keiner genannt ist oder er doku gar nicht sehen darf (admins/tool-doku, zweiter
  // Filter neben dem des Kundenstamms). Fail-closed wie getPermissions().
  async function consolePermissionSet(req) {
    // Nutzer-Kopfzeilen gelten nur vom Kundenstamm (Paket service-auth, wie consoleMayViewAgents).
    if (!serviceAuth.trustCallerContext(req, ["customers"])) return null;
    return permissionSetFor(headerUtf8(req, "X-Console-Actor"), req.header("X-Console-Groups") || "");
  }

  // Gerätekarte der Ticketakte (Paket rmm-im-ticket): dieselbe Rechtemenge, nur kommt der Nutzer von
  // tickets als ?user= (seine Gruppen als X-Console-Groups) — und nur tickets darf ihn benennen.
  async function briefPermissionSet(req) {
    if (!serviceAuth.trustCallerContext(req, ["tickets"])) return null;
    return permissionSetFor(String((req.query && req.query.user) || "").trim().slice(0, 150), req.header("X-Console-Groups") || "");
  }

  // Öffentliche API (lib/rmm-api.js): Rechte des Schlüssel-Besitzers genau so, wie getPermissions()
  // sie für dieselbe Anfrage über die eigene App (Nutzer ohne Gruppen) rechnet — Rolle aus den
  // Einstellungen, sonst Standard-Rolle; fail-closed. Nie der Admin-Bypass (Gruppen sind ohne
  // Anmeldung nicht prüfbar, wie bei den Schlüsseln in tickets).
  async function apiOwnerPermissions(username) {
    const view = { header: () => "" };
    try {
      view.rolePerms = await stackPerms.permissionsFor(String(username || ""));
    } catch {
      view.rolePerms = { source: "gesperrt", roles: [], permissions: new Set(), reason: "fehler" };
    }
    return getPermissions(view).set;
  }

  // --- Kundenkreis auf Dienstpfaden (Spec 4.5, Paket P6) -------------------------------------------
  // Nennt der Absender einen Benutzer (X-Console-Actor bzw. ?user=), rechnet doku dessen Kundenkreis
  // genau wie für eine Browser-Anfrage (scopes.forUser) und filtert damit. null = kein Benutzer genannt
  // (Systemaufruf): dann bleibt die Antwort ungefiltert, verantwortlich ist die aufrufende Route der
  // anderen App (Bericht W4 kk2-doku, Tabelle der Dienstpfade).
  //   trusted  Absender, deren Benutzer-Kopfzeilen gelten (wie bei den Rechtemengen oben)
  //   user     Name, falls er nicht in X-Console-Actor steht (Gerätekarte: ?user=)
  // Gruppen aus X-Console-Groups (vom Absender geprüft: nur „admins" hebt die Beschränkung auf),
  // Authentik-Uid aus X-Console-Uid (Review N2: ohne Uid gilt eine Benutzerzeile mit gespeicherter
  // Uid als „beschränkt, leer" — strenger, nie offener). Bei SCOPE_ENFORCE=off: „alle" ohne Abruf.
  async function callerScope(req, { trusted = ["customers"], user, uid: uidOverride } = {}) {
    if (!serviceAuth.trustCallerContext(req, trusted)) return null;
    const name = String(user !== undefined ? user : headerUtf8(req, "X-Console-Actor")).trim().slice(0, 150);
    if (!name) return null;
    const groups = headerUtf8(req, "X-Console-Groups").split("|").filter(Boolean);
    // Uid des genannten Kontos (X-Console-Uid, bei der Gerätekarte auch ?uid=): ohne sie gilt eine
    // Benutzerzeile mit gespeicherter Uid in settings als „beschränkt, leer".
    const rawUid = String(uidOverride || headerUtf8(req, "X-Console-Uid") || "").trim();
    const uid = /^[A-Za-z0-9._:-]{1,128}$/.test(rawUid) ? rawUid : undefined;
    return deps.scopes.forUser(name, groups, uid);
  }

  // Besitzer eines API-Schlüssels (lib/rmm-api.js): sein Kundenkreis, nie der Admin-Bypass (keine
  // geprüften Gruppen, wie bei apiOwnerPermissions). Uid optional aus X-Api-Actor-Uid.
  async function apiOwnerScope(username, uid) {
    return deps.scopes.forUser(String(username || ""), [], uid || undefined);
  }

  async function permissionSetFor(username, rawGroups) {
    if (!username) return null;
    const view = { header: (name) => (/^x-authentik-groups$/i.test(name) ? rawGroups : "") };
    const groups = headerUtf8(view, "X-Authentik-Groups").split("|").filter(Boolean);
    if (!groups.includes("admins") && !groups.includes("tool-doku")) return null;
    if (!groups.includes("admins")) {
      try {
        view.rolePerms = await stackPerms.permissionsFor(username);
      } catch {
        view.rolePerms = { source: "gesperrt", roles: [], permissions: new Set(), reason: "fehler" };
      }
    }
    return getPermissions(view).set;
  }

  app.get("/api/search", async (req, res) => {
    res.json({ results: await globalSearch(req.query.q, { includeAgents: hasPermission(req, "rmm.view"), scope: req.scope }) });
  });

  // --- Audit log ---

  // Seitenweise (Vereinfachung Welle 2, P4): 50 je Seite, Filter Suchtext, Gegenstand, Handlung und Zeitraum.
  const AUDIT_LOG_PAGE_SIZE = 50;

  app.get("/api/audit-log", async (req, res) => {
    const customerId = req.query.customer_id ? parseInt(req.query.customer_id, 10) : null;
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const requestId = String(req.query.request_id || "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64);
    const where = [];
    const params = [];
    if (customerId) { params.push(customerId); where.push(`customer_id = $${params.length}`); }
    // Kundenkreis (P1): Beschränkte sehen nur Einträge zu Kunden im Kreis — keine ohne Kunden (deren
    // Text kann fremde Kunden nennen). Ein ?customer_id außerhalb ergibt die leere Liste.
    if (!unrestricted(req.scope, "verlauf-ohne-kunde")) where.push(req.scope.sql("customer_id"));
    if (requestId) { params.push(requestId); where.push(`request_id = $${params.length}`); }
    // Filter oben auf der Seite: Gegenstand (entity_type), Handlung (action), Suchtext, Zeitraum in Tagen.
    const entity = String(req.query.entity || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
    if (entity) { params.push(entity); where.push(`entity_type = $${params.length}`); }
    const actionFilter = String(req.query.action || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
    if (actionFilter) { params.push(actionFilter); where.push(`action = $${params.length}`); }
    const text = String(req.query.q || "").trim().slice(0, 100);
    if (text) {
      const search = auditTextSearch(text, params.length + 1);
      params.push(search.param);
      where.push(search.sql);
    }
    const days = parseInt(req.query.days, 10);
    if (days > 0 && days <= 3650) { params.push(days); where.push(`created_at >= now() - ($${params.length} || ' days')::interval`); }
    // Ohne rmm.view keine RMM-Einträge (Befund F1, Nachzug rp): dieselbe Regel wie der Verlauf der Geräteseite.
    const rmmFilter = deviceAudit.feedWhere({ rmm: hasPermission(req, "rmm.view") });
    if (rmmFilter) where.push(rmmFilter);
    const whereSql = where.length ? "WHERE " + where.join(" AND ") : "";
    const { rows: [{ n: total }] } = await pool.query(`SELECT count(*)::int AS n FROM audit_log ${whereSql}`, params);
    params.push(AUDIT_LOG_PAGE_SIZE, offset);
    const { rows } = await pool.query(
      `SELECT * FROM audit_log ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    // source_ip nur fuer Admins (Kap. 163: Herkunftsdaten sind personenbeziehbar).
    if (!isAdminReq(req)) for (const r of rows) r.source_ip = "";
    // Zeilentext und Filterwörter kommen vom Server (lib/rmm-overview-text.js, eine Quelle): „in den Papierkorb gelegt“ statt „gelöscht“ (TX-12).
    const entries = rows.map((r) => ({ ...r, title: overviewText.auditActivity({ ...r, result: "ok", resultPill: r.result === "denied" || r.result === "error" }).title, detail: r.detail == null ? r.detail : overviewText.auditDetailText(r) }));
    res.json({ entries, hasMore: offset + rows.length < total, total, pageSize: AUDIT_LOG_PAGE_SIZE, offset, filters: overviewText.auditFilterOptions() });
  });


  return { apiOwnerPermissions, apiOwnerScope, briefPermissionSet, callerScope, consoleMayViewAgents, consolePermissionSet, globalSearch };
};
