// emergency — IT-Notfallhandbuch und Notfallkarte je Kunde (angelehnt an das BSI-Muster
// „IT-Notfallkarte“). Routen + Verdrahtung; die Logik liegt in lib/.
//
// PUBLIC PATHS: keine. Jeder Pfad außer /healthz liegt hinter der Internal-Auth-Sperre.
const express = require("express");
const crypto = require("crypto");
const path = require("path");

const { getDb } = require("./lib/db");
const { computeCompleteness } = require("./lib/completeness");
const { STANDARD_SCENARIOS, SCENARIO_KINDS, SCENARIO_KIND_LABELS } = require("./lib/templates");
const { createCustomerSync, sqliteAdapter, CustomersUnavailableError } = require("./lib/customers-sync");
const { DokuUnavailableError, fetchDokuFacts, checksumOf, buildPreview } = require("./lib/doku-import");
const { buildHandbookPdf } = require("./lib/pdf");
const { sameOriginGuard } = require("./lib/sameOrigin");
const {
  validateCustomer,
  validateContact,
  validateSystem,
  validateScenario,
  validateMeta,
  validateOrder,
  SYSTEM_KINDS,
  CRITICALITIES,
} = require("./lib/validate");

const DOMAIN = process.env.DOMAIN || "localhost";
// Logos für Druckansichten (lib/stack-branding.js, Kopie von settings/client/; shared/print-brand.js).
const { createBranding } = require("./lib/stack-branding");
const branding = createBranding({ app: "emergency" });
const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;

function headerUtf8(req, name) {
  const val = req.header(name);
  return val ? Buffer.from(val, "latin1").toString("utf8") : "";
}
function authUser(req) {
  const groups = headerUtf8(req, "X-Authentik-Groups").split("|").filter(Boolean);
  return {
    username: headerUtf8(req, "X-Authentik-Username"),
    name: headerUtf8(req, "X-Authentik-Name"),
    email: headerUtf8(req, "X-Authentik-Email"),
    groups,
    isAdmin: groups.includes("admins"),
  };
}
function actorOf(req) {
  const u = authUser(req);
  return u.name || u.username || u.email || "unbekannt";
}

function createApp() {
  const app = express();

  // Express 4's router does not catch a promise rejected inside an async handler — left alone, such a
  // request just hangs forever with no response ever sent, and the process-wide unhandledRejection net
  // below only keeps the *process* alive, it does nothing for the *request*. Wrapping the route
  // methods here, once and before any route is registered, forwards every async rejection to the
  // central error middleware at the bottom of this file instead (same pattern as doku).
  ["get", "post", "put", "patch", "delete"].forEach((method) => {
    const original = app[method].bind(app);
    app[method] = (routePath, ...handlers) => {
      const wrapped = handlers.map((h) =>
        typeof h === "function" && h.length < 4
          ? (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)
          : h
      );
      return original(routePath, ...wrapped);
    };
  });
  const db = getDb();

  // --- Zentraler Kundenstamm (customers-sync.js, siehe docs/module/customers.md) --------------
  // Ohne CUSTOMERS_INTERNAL_SECRET bleibt der Sync aus: die App läuft lokal weiter wie bisher,
  // Tests brauchen keinen Kundenstamm. refs sind alle Tabellen mit Fremdschlüssel auf customers.id.
  const CUSTOMERS_URL = process.env.CUSTOMERS_URL || "http://customers:3000";
  const CUSTOMERS_INTERNAL_SECRET = process.env.CUSTOMERS_INTERNAL_SECRET || "";
  // „Aus doku übernehmen" (Paket K): dasselbe Geheimnis wie beim Kundenstamm-Abgleich, kein neues
  // — doku prüft seine /api/internal/customers/*-Routen ebenfalls gegen CUSTOMERS_INTERNAL_SECRET
  // (siehe doku/central-customers.js). DOKU_URL folgt derselben Konvention wie CUSTOMERS_URL: fester
  // Vorgabewert auf den Docker-Dienstnamen, nur bei Bedarf überschrieben.
  const DOKU_URL = process.env.DOKU_URL || "http://doku:3000";
  // Verfügbar nur, wenn der Kundenstamm-Abgleich läuft (dasselbe Geheimnis) UND der Kunde dort
  // bekannt ist — ohne central_id gibt es nichts, worüber doku informiert sein könnte. Früh
  // definiert, weil sowohl customerRow() (Knopf ein-/ausblenden) als auch die doku-Import-Routen
  // weiter unten sie brauchen.
  function dokuAvailableFor(customer) {
    return !!(customerSync && CUSTOMERS_INTERNAL_SECRET && customer.central_id);
  }
  let customerSync = null;
  if (CUSTOMERS_INTERNAL_SECRET) {
    customerSync = createCustomerSync({
      app: "emergency",
      baseUrl: CUSTOMERS_URL,
      secret: CUSTOMERS_INTERNAL_SECRET,
      adapter: sqliteAdapter(db, {
        table: "customers",
        refs: [
          ["contacts", "customer_id"],
          ["systems", "customer_id"],
          ["scenarios", "customer_id"],
          ["handbook_meta", "customer_id"],
          ["revisions", "customer_id"],
        ],
      }),
      log: console,
    });
  } else {
    console.warn("customers-sync (emergency): CUSTOMERS_INTERNAL_SECRET nicht gesetzt — Kundenstamm-Abgleich aus, Kunden bleiben lokal.");
  }
  app.locals.customerSync = customerSync;
  // start() wirft laut Bibliothek nie (adopt()/pull() fangen ihre Fehler selbst ab) — trotzdem mit
  // .catch() abgesichert, damit ein unerwarteter Fehler nicht als unhandledRejection landet.
  app.locals.customerSyncReady = customerSync ? customerSync.start().catch((err) => { console.warn("customers-sync (emergency): start() fehlgeschlagen:", err.message); return null; }) : Promise.resolve(null);

  app.get("/healthz", (req, res) => res.status(200).send("ok"));

  // Kunden-Cockpit-Kachel für den Kundenstamm: eigene, davorliegende Middleware NUR für
  // /api/internal/*, die ausschließlich gegen CUSTOMERS_INTERNAL_SECRET prüft — nicht gegen das
  // app-eigene INTERNAL_SECRET weiter unten. Fehlersemantik einheitlich mit den anderen Apps
  // (Vertrag 2.2): ohne konfiguriertes Secret, bei falschem Secret UND bei unbekannter central_id
  // jeweils 404 — nie 403, das würde einem Angreifer verraten, dass es die Route überhaupt gibt.
  function customersAuthOk(req) {
    if (!CUSTOMERS_INTERNAL_SECRET) return false;
    const got = Buffer.from(req.header("X-Internal-Auth") || "");
    const want = Buffer.from(CUSTOMERS_INTERNAL_SECRET);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }
  app.get("/api/internal/customers/:centralId/summary", (req, res) => {
    if (!customersAuthOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    const row = db.prepare("SELECT * FROM customers WHERE central_id = ?").get(req.params.centralId);
    if (!row) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!isActiveCustomer(row)) return res.status(404).json({ error: "Kunde im Papierkorb" });
    const data = loadAll(row.id);
    const comp = computeCompleteness(data);
    // Deep-Link-Konvention (Z5): ?customer=<centralId>, nicht mehr die lokale ID.
    const url = `https://emergency.${DOMAIN}/#/kunden?customer=${req.params.centralId}`;
    res.json({
      items: [
        { kind: "count", label: "Notfallhandbuch", value: `${comp.percent} %`, url },
        { kind: "count", label: "Kontakte", value: data.contacts.length, url },
        { kind: "count", label: "Kritische Systeme", value: data.systems.filter((s) => s.criticality === "hoch").length, url },
      ],
    });
  });

  // --- Console-Fan-out: attention/search (Auth: CUSTOMERS_INTERNAL_SECRET, wie summary) -----------
  const STALE_REVIEW_MS = 365 * 24 * 60 * 60 * 1000;
  app.get("/api/internal/attention", (req, res) => {
    if (!customersAuthOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    const now = Date.now();
    const items = [];
    const rows = db.prepare("SELECT * FROM customers WHERE active = 1 AND central_id IS NOT NULL").all();
    for (const c of rows) {
      const data = loadAll(c.id);
      const comp = computeCompleteness(data, now);
      const url = `https://emergency.${DOMAIN}/#/kunden?customer=${c.central_id}`;
      const customer = { id: c.central_id, name: c.name };
      if (!comp.complete) {
        items.push({
          id: `emergency:incomplete-${c.id}`,
          severity: "info",
          module: "emergency",
          customer,
          object: { type: "handbook", label: `Notfallhandbuch ${c.name}`, url },
          problem: `Notfallhandbuch unvollständig (${comp.percent} %)`,
          since: null,
          impact: null,
          owner: null,
          ownerName: null,
          action: { label: "Öffnen", url },
        });
      }
      const reviewedAt = data.meta.last_reviewed_at;
      if (!reviewedAt || now - reviewedAt > STALE_REVIEW_MS) {
        items.push({
          id: `emergency:stale-${c.id}`,
          severity: "info",
          module: "emergency",
          customer,
          object: { type: "handbook", label: `Notfallkarte ${c.name}`, url },
          problem: reviewedAt ? "Notfallkarte seit über 12 Monaten nicht geprüft" : "Notfallkarte noch nie geprüft",
          since: reviewedAt ? new Date(reviewedAt).toISOString() : null,
          impact: null,
          owner: null,
          ownerName: null,
          action: { label: "Öffnen", url },
          // Vertrag 2.3 (Heute-Runde 2026-09-26): die jährliche Prüfung war ein Jahr nach der
          // letzten fällig. Nie geprüft hat keine Frist — der Eintrag bleibt in der Queue.
          kind: "pruefung",
          dueAt: reviewedAt ? new Date(reviewedAt + STALE_REVIEW_MS).toISOString() : null,
        });
      }
    }
    res.json({ items });
  });

  // doku-Geräteakte (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 4): "Im Notfallplan"
  // für ein Gerät, das hier als System geführt wird -- source_key trägt genau den Geräteakte-
  // Schlüssel (g<id>/r<id>), mit dem ein aus doku übernommenes System hier ankam ("Aus doku
  // übernehmen", Paket K, oben). Dieselbe Auth/Antwortregel wie /summary oben.
  app.get("/api/internal/customers/:centralId/systems/by-source", (req, res) => {
    if (!customersAuthOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    const row = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(req.params.centralId);
    if (!row) return res.status(404).json({ error: "Kunde nicht gefunden" });
    // doku fragt mit dem Geräteakte-Schlüssel (g12 / r44), die Übernahme speichert aber den
    // Quellschlüssel der Fakten (gd:12 / rack:44). Beide Schreibweisen akzeptieren; mehrere
    // Schlüssel kommagetrennt (verknüpftes Paar Schrankgerät ↔ Gerät).
    const keys = [];
    for (const raw of String(req.query.key || "").split(",").map((k) => k.trim()).filter(Boolean).slice(0, 4)) {
      keys.push(raw);
      const m = /^([gr])(\d+)$/.exec(raw);
      if (m) keys.push(`${m[1] === "g" ? "gd" : "rack"}:${m[2]}`);
    }
    if (keys.length === 0) return res.json({ system: null });
    const sys = db
      .prepare(
        `SELECT id, name, criticality, restart_order FROM systems WHERE customer_id = ? AND source_key IN (${keys.map(() => "?").join(",")})
         ORDER BY restart_order LIMIT 1`
      )
      .get(row.id, ...keys);
    if (!sys) return res.json({ system: null });
    const url = `https://emergency.${DOMAIN}/#/kunden?customer=${req.params.centralId}`;
    res.json({ system: { id: sys.id, name: sys.name, criticality: sys.criticality, restartOrder: sys.restart_order, url } });
  });

  app.get("/api/internal/search", (req, res) => {
    if (!customersAuthOk(req)) return res.status(404).json({ error: "Nicht gefunden" });
    const qText = String(req.query.q || "").trim();
    const limit = Math.max(1, Math.min(20, Number(req.query.limit) || 20));
    if (qText.length < 2) return res.json({ results: [] });
    const needle = qText.toLowerCase();
    const rows = db.prepare("SELECT * FROM customers WHERE active = 1").all();
    const results = [];
    for (const c of rows) {
      if (!c.name.toLowerCase().includes(needle)) continue;
      const url = c.central_id ? `https://emergency.${DOMAIN}/#/kunden?customer=${c.central_id}` : `https://emergency.${DOMAIN}/#/kunden/${c.id}`;
      results.push({
        type: "emergency-handbook",
        label: `Notfallhandbuch ${c.name}`,
        sub: c.address || null,
        url,
        customer: c.central_id ? { id: c.central_id, name: c.name } : null,
        score: c.name.toLowerCase().startsWith(needle) ? 2 : 1,
      });
    }
    results.sort((a, b) => b.score - a.score);
    res.json({ results: results.slice(0, limit) });
  });

  const INTERNAL_SECRET = process.env.INTERNAL_SECRET || "";
  app.use((req, res, next) => {
    const got = Buffer.from(req.header("X-Internal-Auth") || "");
    const want = Buffer.from(INTERNAL_SECRET);
    if (want.length === 0 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
      return res.status(403).type("text/plain").send("Forbidden");
    }
    next();
  });
  app.set("trust proxy", true);
  app.use(sameOriginGuard());
  app.use(express.json({ limit: "256kb" }));
  // HTML nie aus dem Cache: sonst laufen nach einem Deploy bis zu 5 min alte Seite + neue Skripte.
  app.use(express.static(path.join(__dirname, "public"), { maxAge: "5m", setHeaders: (res, filePath) => { if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-cache"); } }));

  function requireAdmin(req, res, next) {
    if (!authUser(req).isAdmin) return res.status(403).json({ error: "Nur für Administratoren" });
    next();
  }

  branding.mountRoutes(app);
  app.get("/api/me", (req, res) => {
    const u = authUser(req);
    res.json({ name: u.name, email: u.email, isAdmin: u.isAdmin });
  });

  // Konstanten für die Oberfläche, damit Auswahlfelder und Validierung nie auseinanderlaufen.
  app.get("/api/kinds", (req, res) => {
    res.json({
      systemKinds: SYSTEM_KINDS,
      criticalities: CRITICALITIES,
      scenarioKinds: SCENARIO_KINDS,
      scenarioKindLabels: SCENARIO_KIND_LABELS,
      standardScenarioKinds: STANDARD_SCENARIOS.map((s) => s.kind),
      brandName: BRAND_NAME,
      customersSyncEnabled: !!customerSync,
    });
  });

  // --- Hilfsfunktionen ------------------------------------------------------------------------
  const q = {
    customer: db.prepare("SELECT * FROM customers WHERE id = ?"),
    contacts: db.prepare("SELECT * FROM contacts WHERE customer_id = ? ORDER BY order_index ASC, id ASC"),
    contact: db.prepare("SELECT * FROM contacts WHERE id = ? AND customer_id = ?"),
    systems: db.prepare("SELECT * FROM systems WHERE customer_id = ? ORDER BY restart_order ASC, id ASC"),
    system: db.prepare("SELECT * FROM systems WHERE id = ? AND customer_id = ?"),
    scenarios: db.prepare("SELECT * FROM scenarios WHERE customer_id = ? ORDER BY order_index ASC, id ASC"),
    scenario: db.prepare("SELECT * FROM scenarios WHERE id = ? AND customer_id = ?"),
    meta: db.prepare("SELECT * FROM handbook_meta WHERE customer_id = ?"),
    revisions: db.prepare("SELECT id, actor, summary, created_at FROM revisions WHERE customer_id = ? ORDER BY created_at DESC, id DESC LIMIT 200"),
    insertRevision: db.prepare("INSERT INTO revisions (customer_id, actor, summary, created_at) VALUES (?, ?, ?, ?)"),
  };

  function contactRow(r) {
    return { ...r, is_primary: !!r.is_primary };
  }
  function metaRow(customerId) {
    const row = q.meta.get(customerId);
    return row || { customer_id: customerId, version: "1.0", valid_until: null, approved_by: "", last_reviewed_at: null, storage_note: "", custom_intro: "" };
  }
  function loadAll(customerId) {
    return {
      contacts: q.contacts.all(customerId).map(contactRow),
      systems: q.systems.all(customerId),
      scenarios: q.scenarios.all(customerId),
      meta: metaRow(customerId),
    };
  }
  function logRevision(customerId, req, summary) {
    q.insertRevision.run(customerId, actorOf(req), summary, Date.now());
  }
  // Jede Änderung besteht aus dem Schreibvorgang plus der Protokollzeile; beides in EINER Transaktion,
  // damit nie eine Änderung ohne Protokoll (oder ein Protokoll ohne Änderung) stehen bleibt.
  function write(fn) {
    return db.transaction(fn)();
  }
  // Zentraler Helfer statt verstreuter `active`-Bedingungen (Papierkorb-Auftrag 2026-09-21): ein
  // Kunde mit active = 0 (im Kundenstamm gelöscht) gilt für Direktzugriffe als nicht vorhanden —
  // seine Notfalldaten "verschwinden" aus Listen, Kennzahlen und Direktaufrufen. Wiederhergestellt
  // wird er ausschließlich im Kundenstamm; der nächste Pull setzt active hier automatisch zurück.
  function isActiveCustomer(row) {
    return !!(row && row.active);
  }
  // Jede Route mit :id läuft hierdurch — 404 bei unbekanntem Kunden, 404 "im Papierkorb" bei
  // deaktiviertem Kunden (unterschiedliche Meldung, damit die Oberfläche den Fall erkennen kann).
  function loadCustomer(req, res, next) {
    const id = Number(req.params.id);
    const row = Number.isInteger(id) ? q.customer.get(id) : null;
    if (!row) return res.status(404).json({ error: "Kunde nicht gefunden" });
    if (!isActiveCustomer(row)) return res.status(404).json({ error: "Kunde im Papierkorb" });
    req.customer = row;
    next();
  }
  // Untereintrag (Kontakt/System/Szenario) immer zusammen mit dem Kunden aus der URL laden —
  // ein Eintrag von Kunde A ist über die URL von Kunde B nicht erreichbar (404, nicht 403, damit
  // die Antwort nicht verrät, ob die ID existiert).
  function childOf(stmt, param, label) {
    return (req, res, next) => {
      const id = Number(req.params[param]);
      const row = Number.isInteger(id) ? stmt.get(id, req.customer.id) : null;
      if (!row) return res.status(404).json({ error: `${label} nicht gefunden` });
      req.child = row;
      next();
    };
  }
  function quoted(name) {
    return `„${name}“`;
  }

  // --- Kunden ---------------------------------------------------------------------------------
  // Zusätzliche Felder centralId/number/active kommen aus der lokalen Cache-Tabelle (siehe
  // customers-sync.js); sie sind auch ohne aktiven Sync vorhanden (Vorgaben: number/central_id
  // NULL, active 1).
  function customerRow(c) {
    return { id: c.id, name: c.name, address: c.address, created_at: c.created_at, centralId: c.central_id, number: c.number, active: !!c.active, dokuAvailable: dokuAvailableFor(c) };
  }

  app.get("/api/customers", async (req, res) => {
    if (customerSync) await customerSync.ensureFresh();
    const rows = db.prepare("SELECT * FROM customers ORDER BY name ASC").all();
    const now = Date.now();
    res.json({
      customers: rows.map((c) => {
        // Papierkorb: nur das Nötigste zum Wiedererkennen + Link zum Kundenstamm. Keine
        // Kennzahlen/Notfalldaten aus einem Datensatz, der "verschwunden" sein soll.
        if (!isActiveCustomer(c)) return { id: c.id, name: c.name, centralId: c.central_id, number: c.number, active: false };
        const data = loadAll(c.id);
        const completeness = computeCompleteness(data, now);
        return {
          ...customerRow(c),
          completeness: { percent: completeness.percent, complete: completeness.complete },
          valid_until: data.meta.valid_until,
          last_reviewed_at: data.meta.last_reviewed_at,
          counts: { contacts: data.contacts.length, systems: data.systems.length, scenarios: data.scenarios.length },
        };
      }),
    });
  });

  // Anlegen geht, wenn der Kundenstamm angebunden ist, immer zuerst zentral (sync.create); Adresse
  // und Notizen sind App-eigene Felder und werden danach lokal ergänzt. Ohne Secret in der Umgebung
  // läuft die App wie vor der Anbindung: lokal, ohne Abhängigkeit vom Kundenstamm.
  app.post("/api/customers", async (req, res) => {
    const v = validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });

    if (customerSync) {
      let row;
      try {
        row = await customerSync.create({ name: v.value.name, actor: actorOf(req) });
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
        throw err;
      }
      write(() => {
        // COALESCE: eine über pull()/adopt() bereits bekannte Zeile behält ihr echtes created_at.
        db.prepare("UPDATE customers SET address = ?, notes = ?, created_at = COALESCE(created_at, ?) WHERE id = ?").run(v.value.address, v.value.notes, Date.now(), row.id);
        db.prepare("INSERT OR IGNORE INTO handbook_meta (customer_id) VALUES (?)").run(row.id);
        logRevision(row.id, req, `Kunde ${quoted(row.name)} angelegt`);
      });
      return res.status(201).json({ id: row.id, centralId: row.central_id, number: row.number });
    }

    let id;
    try {
      id = write(() => {
        const info = db.prepare("INSERT INTO customers (name, address, notes, created_at) VALUES (?, ?, ?, ?)").run(v.value.name, v.value.address, v.value.notes, Date.now());
        const newId = Number(info.lastInsertRowid);
        db.prepare("INSERT INTO handbook_meta (customer_id) VALUES (?)").run(newId);
        logRevision(newId, req, `Kunde ${quoted(v.value.name)} angelegt`);
        return newId;
      });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Ein Kunde mit diesem Namen existiert bereits" });
      throw err;
    }
    res.status(201).json({ id });
  });

  app.get("/api/customers/:id", loadCustomer, (req, res) => {
    const data = loadAll(req.customer.id);
    res.json({ ...customerRow(req.customer), ...data, completeness: computeCompleteness(data) });
  });

  app.put("/api/customers/:id", loadCustomer, async (req, res) => {
    const v = validateCustomer(req.body);
    if (v.error) return res.status(400).json({ error: v.error });

    if (customerSync) {
      try {
        await customerSync.rename(req.customer.id, v.value.name, actorOf(req));
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
        throw err;
      }
      write(() => {
        db.prepare("UPDATE customers SET address = ?, notes = ? WHERE id = ?").run(v.value.address, v.value.notes, req.customer.id);
        logRevision(req.customer.id, req, `Kundendaten ${quoted(v.value.name)} geändert`);
      });
      return res.json({ ok: true });
    }

    try {
      write(() => {
        db.prepare("UPDATE customers SET name = ?, address = ?, notes = ? WHERE id = ?").run(v.value.name, v.value.address, v.value.notes, req.customer.id);
        logRevision(req.customer.id, req, `Kundendaten ${quoted(v.value.name)} geändert`);
      });
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) return res.status(409).json({ error: "Ein Kunde mit diesem Namen existiert bereits" });
      throw err;
    }
    res.json({ ok: true });
  });

  // Mit angebundenem Kundenstamm ist Löschen ein Soft-Delete (sync.remove setzt nur active = 0,
  // ohne die Bibliothek zu ändern bleiben Kontakte/Systeme/Szenarien/Protokoll erhalten — das
  // Notfallhandbuch eines abgemeldeten Kunden bleibt einsehbar und druckbar). Ohne Kundenstamm
  // bleibt es beim bisherigen harten Löschen samt ON DELETE CASCADE. Nur für Administratoren.
  app.delete("/api/customers/:id", requireAdmin, loadCustomer, async (req, res) => {
    if (customerSync) {
      try {
        await customerSync.remove(req.customer.id, actorOf(req));
      } catch (err) {
        if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
        throw err;
      }
      write(() => logRevision(req.customer.id, req, `Kunde ${quoted(req.customer.name)} deaktiviert`));
      return res.json({ ok: true });
    }
    db.prepare("DELETE FROM customers WHERE id = ?").run(req.customer.id);
    res.json({ ok: true });
  });

  // --- Kontakte -------------------------------------------------------------------------------
  app.get("/api/customers/:id/contacts", loadCustomer, (req, res) => {
    res.json({ contacts: q.contacts.all(req.customer.id).map(contactRow) });
  });

  app.post("/api/customers/:id/contacts", loadCustomer, (req, res) => {
    const v = validateContact(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const c = v.value;
    const id = write(() => {
      const next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM contacts WHERE customer_id = ?").get(req.customer.id).n;
      const info = db
        .prepare("INSERT INTO contacts (customer_id, role, name, phone, phone_alt, email, availability, order_index, is_primary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(req.customer.id, c.role, c.name, c.phone, c.phone_alt, c.email, c.availability, next, c.is_primary);
      logRevision(req.customer.id, req, `Kontakt ${quoted(c.name)} angelegt`);
      return Number(info.lastInsertRowid);
    });
    res.status(201).json({ id });
  });

  app.put("/api/customers/:id/contacts/:cid", loadCustomer, childOf(q.contact, "cid", "Kontakt"), (req, res) => {
    const v = validateContact(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const c = v.value;
    write(() => {
      db.prepare("UPDATE contacts SET role = ?, name = ?, phone = ?, phone_alt = ?, email = ?, availability = ?, is_primary = ? WHERE id = ?")
        .run(c.role, c.name, c.phone, c.phone_alt, c.email, c.availability, c.is_primary, req.child.id);
      logRevision(req.customer.id, req, `Kontakt ${quoted(c.name)} geändert`);
    });
    res.json({ ok: true });
  });

  app.delete("/api/customers/:id/contacts/:cid", loadCustomer, childOf(q.contact, "cid", "Kontakt"), (req, res) => {
    write(() => {
      db.prepare("DELETE FROM contacts WHERE id = ?").run(req.child.id);
      logRevision(req.customer.id, req, `Kontakt ${quoted(req.child.name)} gelöscht`);
    });
    res.json({ ok: true });
  });

  // Reihenfolge: die Liste muss genau die vorhandenen Einträge des Kunden enthalten — sonst
  // könnte ein veralteter Client einen inzwischen gelöschten oder fremden Eintrag einsortieren.
  function reorder({ table, column, label }) {
    return (req, res) => {
      const v = validateOrder(req.body);
      if (v.error) return res.status(400).json({ error: v.error });
      const existing = db.prepare(`SELECT id FROM ${table} WHERE customer_id = ?`).all(req.customer.id).map((r) => r.id);
      if (existing.length !== v.value.length || !v.value.every((id) => existing.includes(id))) {
        return res.status(400).json({ error: "ids: Liste passt nicht zu den vorhandenen Einträgen" });
      }
      const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ? AND customer_id = ?`);
      write(() => {
        v.value.forEach((id, i) => update.run(i, id, req.customer.id));
        logRevision(req.customer.id, req, `Reihenfolge der ${label} geändert`);
      });
      res.json({ ok: true });
    };
  }
  app.patch("/api/customers/:id/contacts/order", loadCustomer, reorder({ table: "contacts", column: "order_index", label: "Kontakte" }));

  // --- Systeme --------------------------------------------------------------------------------
  app.get("/api/customers/:id/systems", loadCustomer, (req, res) => {
    res.json({ systems: q.systems.all(req.customer.id) });
  });

  app.post("/api/customers/:id/systems", loadCustomer, (req, res) => {
    const v = validateSystem(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const s = v.value;
    const id = write(() => {
      if (req.body == null || req.body.restart_order == null || req.body.restart_order === "") {
        s.restart_order = db.prepare("SELECT COALESCE(MAX(restart_order), -1) + 1 AS n FROM systems WHERE customer_id = ?").get(req.customer.id).n;
      }
      const info = db
        .prepare(
          `INSERT INTO systems (customer_id, name, kind, criticality, location, depends_on, restart_order, recovery_steps, rto_hours, rpo_hours, backup_location, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(req.customer.id, s.name, s.kind, s.criticality, s.location, s.depends_on, s.restart_order, s.recovery_steps, s.rto_hours, s.rpo_hours, s.backup_location, s.notes);
      logRevision(req.customer.id, req, `System ${quoted(s.name)} angelegt`);
      return Number(info.lastInsertRowid);
    });
    res.status(201).json({ id });
  });

  app.put("/api/customers/:id/systems/:sid", loadCustomer, childOf(q.system, "sid", "System"), (req, res) => {
    const v = validateSystem(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const s = v.value;
    if (req.body == null || req.body.restart_order == null || req.body.restart_order === "") s.restart_order = req.child.restart_order;
    write(() => {
      db.prepare(
        `UPDATE systems SET name = ?, kind = ?, criticality = ?, location = ?, depends_on = ?, restart_order = ?, recovery_steps = ?, rto_hours = ?, rpo_hours = ?, backup_location = ?, notes = ? WHERE id = ?`
      ).run(s.name, s.kind, s.criticality, s.location, s.depends_on, s.restart_order, s.recovery_steps, s.rto_hours, s.rpo_hours, s.backup_location, s.notes, req.child.id);
      logRevision(req.customer.id, req, `System ${quoted(s.name)} geändert`);
    });
    res.json({ ok: true });
  });

  app.delete("/api/customers/:id/systems/:sid", loadCustomer, childOf(q.system, "sid", "System"), (req, res) => {
    write(() => {
      db.prepare("DELETE FROM systems WHERE id = ?").run(req.child.id);
      logRevision(req.customer.id, req, `System ${quoted(req.child.name)} gelöscht`);
    });
    res.json({ ok: true });
  });

  app.patch("/api/customers/:id/systems/order", loadCustomer, reorder({ table: "systems", column: "restart_order", label: "Systeme (Wiederanlauf)" }));

  // --- Szenarien ------------------------------------------------------------------------------
  app.get("/api/customers/:id/scenarios", loadCustomer, (req, res) => {
    res.json({ scenarios: q.scenarios.all(req.customer.id) });
  });

  app.post("/api/customers/:id/scenarios", loadCustomer, (req, res) => {
    const v = validateScenario(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const s = v.value;
    const id = write(() => {
      const next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM scenarios WHERE customer_id = ?").get(req.customer.id).n;
      const info = db
        .prepare("INSERT INTO scenarios (customer_id, kind, title, immediate_steps, dont_do, escalation, order_index) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(req.customer.id, s.kind, s.title, s.immediate_steps, s.dont_do, s.escalation, next);
      logRevision(req.customer.id, req, `Szenario ${quoted(s.title)} angelegt`);
      return Number(info.lastInsertRowid);
    });
    res.status(201).json({ id });
  });

  // Idempotent: legt nur die Standard-Szenarien an, deren Art beim Kunden noch fehlt. Ein zweiter
  // Aufruf erzeugt keine Dubletten, sondern meldet created: 0.
  app.post("/api/customers/:id/scenarios/from-template", loadCustomer, (req, res) => {
    const insert = db.prepare("INSERT INTO scenarios (customer_id, kind, title, immediate_steps, dont_do, escalation, order_index) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const created = write(() => {
      const existingKinds = new Set(q.scenarios.all(req.customer.id).map((s) => s.kind));
      let next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM scenarios WHERE customer_id = ?").get(req.customer.id).n;
      const kinds = [];
      for (const t of STANDARD_SCENARIOS) {
        if (existingKinds.has(t.kind)) continue;
        insert.run(req.customer.id, t.kind, t.title, t.immediate_steps, t.dont_do, t.escalation, next++);
        kinds.push(t.kind);
      }
      if (kinds.length > 0) logRevision(req.customer.id, req, `Standard-Szenarien eingefügt (${kinds.length})`);
      return kinds;
    });
    res.status(created.length > 0 ? 201 : 200).json({ created: created.length, kinds: created });
  });

  app.put("/api/customers/:id/scenarios/:scid", loadCustomer, childOf(q.scenario, "scid", "Szenario"), (req, res) => {
    const v = validateScenario(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const s = v.value;
    write(() => {
      db.prepare("UPDATE scenarios SET kind = ?, title = ?, immediate_steps = ?, dont_do = ?, escalation = ? WHERE id = ?").run(s.kind, s.title, s.immediate_steps, s.dont_do, s.escalation, req.child.id);
      logRevision(req.customer.id, req, `Szenario ${quoted(s.title)} geändert`);
    });
    res.json({ ok: true });
  });

  app.delete("/api/customers/:id/scenarios/:scid", loadCustomer, childOf(q.scenario, "scid", "Szenario"), (req, res) => {
    write(() => {
      db.prepare("DELETE FROM scenarios WHERE id = ?").run(req.child.id);
      logRevision(req.customer.id, req, `Szenario ${quoted(req.child.title)} gelöscht`);
    });
    res.json({ ok: true });
  });

  app.patch("/api/customers/:id/scenarios/order", loadCustomer, reorder({ table: "scenarios", column: "order_index", label: "Szenarien" }));

  // --- Handbuch-Metadaten -----------------------------------------------------------------------
  app.get("/api/customers/:id/handbook-meta", loadCustomer, (req, res) => {
    res.json(metaRow(req.customer.id));
  });

  app.put("/api/customers/:id/handbook-meta", loadCustomer, (req, res) => {
    const v = validateMeta(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const m = v.value;
    write(() => {
      db.prepare(
        `INSERT INTO handbook_meta (customer_id, version, valid_until, approved_by, last_reviewed_at, storage_note, custom_intro)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(customer_id) DO UPDATE SET version = excluded.version, valid_until = excluded.valid_until, approved_by = excluded.approved_by,
           last_reviewed_at = excluded.last_reviewed_at, storage_note = excluded.storage_note, custom_intro = excluded.custom_intro`
      ).run(req.customer.id, m.version, m.valid_until, m.approved_by, m.last_reviewed_at, m.storage_note, m.custom_intro);
      logRevision(req.customer.id, req, `Handbuch-Angaben geändert (Version ${m.version})`);
    });
    res.json({ ok: true });
  });

  // --- „Aus doku übernehmen" (Paket K, docs/module/emergency.md „doku-Übernahme") --------------
  // Fakten kommen über denselben internen Kundenstamm-Abgleich (CUSTOMERS_INTERNAL_SECRET, kein
  // neues Geheimnis) direkt von doku. lib/doku-import.js entscheidet, was neu/geändert/unverändert
  // ist — hier steht nur Auth, Laden der lokalen Zeilen und das Schreiben nach Bestätigung. Nichts
  // wird ohne einen vom Nutzer ausgewählten Schlüssel geschrieben (Vorschau zuerst, Auftrag Punkt 1).
  const dokuImportQ = {
    // Telefon/Telefon (alt)/E-Mail/Hauptkontakt kommen seit K2 (2026-09-24) aus dem Kandidaten
    // (lib/doku-import.js' buildCandidates, Quelle: Kundenstamm-Kontakte via doku) statt fest '' /
    // 0 zu sein. `availability` bleibt lokal gepflegt (kein doku-Feld) und wird nie überschrieben.
    insertContact: db.prepare(
      "INSERT INTO contacts (customer_id, role, name, phone, phone_alt, email, availability, order_index, is_primary, source_key, source_url) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)"
    ),
    // `is_primary` bleibt beim Aktualisieren unangetastet (siehe CONTACT_COMPARE_FIELDS in
    // lib/doku-import.js) — wer hier als Hauptkontakt markiert ist, entscheidet weiter der Nutzer.
    updateContact: db.prepare("UPDATE contacts SET role = ?, name = ?, phone = ?, phone_alt = ?, email = ?, source_url = ? WHERE id = ?"),
    insertSystem: db.prepare(
      `INSERT INTO systems (customer_id, name, kind, criticality, location, depends_on, restart_order, recovery_steps, rto_hours, rpo_hours, backup_location, notes, source_key, source_url)
       VALUES (?, ?, ?, 'mittel', ?, '', ?, '', NULL, NULL, ?, ?, ?, ?)`
    ),
    updateSystem: db.prepare("UPDATE systems SET name = ?, kind = ?, location = ?, notes = ?, backup_location = ?, source_url = ? WHERE id = ?"),
    importState: db.prepare("SELECT * FROM doku_import_state WHERE customer_id = ?"),
    upsertImportState: db.prepare(
      `INSERT INTO doku_import_state (customer_id, checksum, imported_at, imported_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(customer_id) DO UPDATE SET checksum = excluded.checksum, imported_at = excluded.imported_at, imported_by = excluded.imported_by`
    ),
  };

  // Vorschau: eine ausdrückliche Nutzerhandlung ("Aus doku übernehmen" geklickt) — Fehler dürfen
  // hier laut sein (503/409), die Oberfläche zeigt sie mit stackDialog.error.
  app.get("/api/customers/:id/doku-import/preview", loadCustomer, async (req, res) => {
    if (!dokuAvailableFor(req.customer)) return res.status(409).json({ error: "Kein doku mit diesem Kunden verknüpft" });
    let facts;
    try {
      facts = await fetchDokuFacts({ baseUrl: DOKU_URL, secret: CUSTOMERS_INTERNAL_SECRET, centralId: req.customer.central_id });
    } catch (err) {
      if (err instanceof DokuUnavailableError) return res.status(503).json({ error: err.message });
      throw err;
    }
    if (!facts) return res.status(404).json({ error: "Kunde in doku nicht gefunden" });
    const existingContacts = q.contacts.all(req.customer.id);
    const existingSystems = q.systems.all(req.customer.id);
    res.json(buildPreview(facts, existingContacts, existingSystems));
  });

  // Aktualitäts-Hinweis: beim Öffnen des Plans abgefragt, deshalb mit kurzem Zeitlimit und ohne
  // Fehler nach außen — ein nicht erreichbares doku darf den Plan nie blockieren (Auftrag Punkt 2).
  app.get("/api/customers/:id/doku-import/status", loadCustomer, async (req, res) => {
    if (!dokuAvailableFor(req.customer)) return res.json({ checked: false });
    try {
      const facts = await fetchDokuFacts({
        baseUrl: DOKU_URL,
        secret: CUSTOMERS_INTERNAL_SECRET,
        centralId: req.customer.central_id,
        timeoutMs: 3000,
      });
      if (!facts) return res.json({ checked: false });
      const checksum = checksumOf(facts);
      const state = dokuImportQ.importState.get(req.customer.id);
      res.json({
        checked: true,
        everImported: !!state,
        changed: !state || state.checksum !== checksum,
        importedAt: state ? state.imported_at : null,
      });
    } catch {
      res.json({ checked: false });
    }
  });

  // Übernahme: `keys` sind die vom Nutzer ausgewählten Einträge der Vorschau, als
  // "contacts:<source_key>" / "systems:<source_key>". Fakten werden HIER erneut geholt (nicht der
  // Client-Stand der Vorschau übernommen) — sonst könnte eine veraltete oder manipulierte Vorschau
  // etwas anderes schreiben, als gerade in doku steht.
  app.post("/api/customers/:id/doku-import/apply", loadCustomer, async (req, res) => {
    if (!dokuAvailableFor(req.customer)) return res.status(409).json({ error: "Kein doku mit diesem Kunden verknüpft" });
    const keys = req.body && Array.isArray(req.body.keys) ? req.body.keys.map(String).filter(Boolean) : null;
    if (!keys || keys.length === 0) return res.status(400).json({ error: "keys: mindestens ein Eintrag erforderlich" });

    let facts;
    try {
      facts = await fetchDokuFacts({ baseUrl: DOKU_URL, secret: CUSTOMERS_INTERNAL_SECRET, centralId: req.customer.central_id });
    } catch (err) {
      if (err instanceof DokuUnavailableError) return res.status(503).json({ error: err.message });
      throw err;
    }
    if (!facts) return res.status(404).json({ error: "Kunde in doku nicht gefunden" });

    const existingContacts = q.contacts.all(req.customer.id);
    const existingSystems = q.systems.all(req.customer.id);
    const preview = buildPreview(facts, existingContacts, existingSystems);
    const wanted = new Set(keys);
    let added = 0;
    let updated = 0;
    write(() => {
      for (const c of preview.contacts) {
        if (!wanted.has(`contacts:${c.source_key}`) || c.status === "unveraendert") continue;
        if (c.existing) {
          dokuImportQ.updateContact.run(c.fields.role, c.fields.name, c.fields.phone || "", c.fields.phone_alt || "", c.fields.email || "", c.source_url, c.existing.id);
          updated++;
        } else {
          const next = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 AS n FROM contacts WHERE customer_id = ?").get(req.customer.id).n;
          dokuImportQ.insertContact.run(req.customer.id, c.fields.role, c.fields.name, c.fields.phone || "", c.fields.phone_alt || "", c.fields.email || "", next, c.fields.is_primary ? 1 : 0, c.source_key, c.source_url);
          added++;
        }
      }
      for (const s of preview.systems) {
        if (!wanted.has(`systems:${s.source_key}`) || s.status === "unveraendert") continue;
        if (s.existing) {
          dokuImportQ.updateSystem.run(s.fields.name, s.fields.kind, s.fields.location, s.fields.notes || "", s.fields.backup_location || "", s.source_url, s.existing.id);
          updated++;
        } else {
          const next = db.prepare("SELECT COALESCE(MAX(restart_order), -1) + 1 AS n FROM systems WHERE customer_id = ?").get(req.customer.id).n;
          dokuImportQ.insertSystem.run(req.customer.id, s.fields.name, s.fields.kind, s.fields.location, next, s.fields.backup_location || "", s.fields.notes || "", s.source_key, s.source_url);
          added++;
        }
      }
      if (added + updated > 0) logRevision(req.customer.id, req, `Fakten aus doku übernommen (${added} neu, ${updated} aktualisiert)`);
      dokuImportQ.upsertImportState.run(req.customer.id, preview.checksum, Date.now(), actorOf(req));
    });
    res.json({ added, updated });
  });

  // --- Gesamtansicht für den Druck ---------------------------------------------------------------
  app.get("/api/customers/:id/handbook", loadCustomer, (req, res) => {
    const data = loadAll(req.customer.id);
    res.json({
      customer: req.customer,
      ...data,
      revisions: q.revisions.all(req.customer.id),
      completeness: computeCompleteness(data),
      brandName: BRAND_NAME,
      generatedAt: Date.now(),
    });
  });

  // Offline-PDF (Paket K, docs/module/emergency.md „Offline-PDF"): druckfertig für den Ordner im
  // Serverraum, mit Logo IT-Betrieb + Kundenlogo (lib/stack-branding.js, wie in doku). Der
  // Firmenname kommt aus BRAND_NAME (emergency hat keine eigene Kopie von lib/stack-mail.js'
  // companyName()) statt aus dem Hostnamen.
  app.get("/api/customers/:id/handbook.pdf", loadCustomer, async (req, res) => {
    const data = loadAll(req.customer.id);
    const stackBranding = await branding.load(req.customer.central_id).catch(() => null);
    const pdf = await buildHandbookPdf({
      customer: req.customer,
      contacts: data.contacts,
      systems: q.systems.all(req.customer.id),
      scenarios: q.scenarios.all(req.customer.id),
      meta: data.meta,
      revisions: q.revisions.all(req.customer.id),
      scenarioKindLabel: (kind) => SCENARIO_KIND_LABELS[kind] || kind,
      branding: { ...(stackBranding || {}), companyName: (stackBranding && stackBranding.companyName) || BRAND_NAME },
    });
    write(() => logRevision(req.customer.id, req, "Notfallhandbuch als PDF exportiert"));
    res.set("Content-Type", "application/pdf");
    res.set("Content-Disposition", `attachment; filename="Notfallhandbuch-${req.customer.name.replace(/[^\w.-]+/g, "_")}.pdf"`);
    res.send(pdf);
  });

  app.get("/api/customers/:id/revisions", loadCustomer, (req, res) => {
    res.json({ revisions: q.revisions.all(req.customer.id) });
  });

  app.get("/api/customers/:id/completeness", loadCustomer, (req, res) => {
    res.json(computeCompleteness(loadAll(req.customer.id)));
  });

  // Unbekannte API-Pfade antworten als JSON-404 — sonst bekäme ein Client die index.html mit 200.
  app.all("/api/*", (req, res) => res.status(404).json({ error: "Nicht gefunden" }));
  app.get("*", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  // Central error handler (4-arg signature, registered last as Express requires). It never returns
  // err.message: anything arriving here is by definition an error no route turned into its own clear
  // message, so it carries internal detail that must not reach a client.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    // Client-Fehler (kaputtes JSON, zu großer Body) sind kein Vorfall — eine Zeile reicht; nur echte
    // Serverfehler bekommen den Stacktrace.
    if (status === 500) console.error("Unhandled route error:", err);
    else console.warn(`Client error ${status} on ${req.method} ${req.path}: ${err.type || err.message}`);
    const message = status === 500 ? "Interner Fehler" : "Ungültige Anfrage";
    if (req.path.startsWith("/api") || (req.get("accept") || "").includes("application/json")) {
      return res.status(status).json({ error: message });
    }
    res.status(status).type("text/plain").send(message);
  });

  return app;
}

function start() {
  process.on("unhandledRejection", (err) => {
    console.error("Unhandled rejection (request failed, service kept running):", err);
  });
  // 3000 im Stack; PORT nur für die lokale Prüfung, wenn 3000 bereits belegt ist.
  const PORT = Number(process.env.PORT) || 3000;
  createApp().listen(PORT, () => console.log(`emergency listening on ${PORT}`));
}

if (require.main === module) start();

module.exports = { createApp, start };
