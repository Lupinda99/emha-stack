// Nachzug rp, Befund F1: Nutzer ohne rmm.view sahen in der Kunden-Übersicht („Letzte Änderungen“) und unter
// Datenpflege › Änderungsverlauf RMM-Befehle, die die Geräteseite schon ausblendet. Eine Regel (lib/device-audit.js
// rmmEntrySql/feedWhere), beide Routen hängen sie serverseitig an ihr SQL. Gegen echte Zeilen prüft
// lib/device-detail-routes-db.test.js; hier die Regel selbst und dass jeder Feed über audit_log sie benutzt.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const deviceAudit = require("./lib/device-audit");

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), "utf8");

test("feedWhere: mit rmm.view keine Bedingung, sonst die verneinte RMM-Regel; Unklares gilt als ohne Recht", () => {
  assert.equal(deviceAudit.feedWhere({ rmm: true }), "");
  const without = deviceAudit.feedWhere({ rmm: false });
  assert.equal(without, `NOT ${deviceAudit.rmmEntrySql()}`);
  for (const unclear of [undefined, null, "true", 1, {}]) assert.equal(deviceAudit.feedWhere({ rmm: unclear }), without);
  assert.equal(deviceAudit.feedWhere(), without);
});

test("rmmEntrySql: RMM-Datensatztypen, an Gerät/Agent gehängte Einträge – nie die Doku-Geräte-Einträge", () => {
  const s = deviceAudit.rmmEntrySql();
  assert.match(s, /left\(entity_type, 4\) = 'rmm_'/);
  assert.match(s, /device_id IS NOT NULL OR agent_id IS NOT NULL/);
  assert.match(s, /entity_type NOT IN \('general_device', 'general_devices'\)/);
  // Dieselben Doku-Typen wie der Doku-Zweig der Geräteseite.
  assert.match(deviceAudit.sql({ rmm: false }), /entity_type IN \('general_device', 'general_devices'\) AND entity_name = \$2/);
  // Alias nur als fester Bezeichner.
  assert.match(deviceAudit.rmmEntrySql("al"), /left\(al\.entity_type, 4\)/);
  assert.throws(() => deviceAudit.rmmEntrySql("al; DROP TABLE x"), /Alias/);
});

test("Kunden-Übersicht und Änderungsverlauf hängen die Regel nach rmm.view an ihr SQL", () => {
  // Seit Welle 3 (M7): Kunden-Übersicht in routes/relations-dashboard.js, Verlauf in routes/search.js
  // (eingerückt im register()-Rumpf, daher endet eine Route an der nächsten app.-Zeile beliebiger Einrückung).
  const src = require("./test/server-source").serverSource();
  const route = (head) => {
    const i = src.indexOf(head);
    assert.ok(i > 0, `${head} fehlt`);
    const end = i + head.length + src.slice(i + head.length).search(/\n\s*app\./);
    return src.slice(i, end);
  };
  const dash = route('app.get("/api/customers/:id/dashboard"');
  assert.match(dash, /const recentRmmFilter = deviceAudit\.feedWhere\(\{ rmm: hasPermission\(req, "rmm\.view"\) \}\)/);
  assert.match(dash, /FROM audit_log\s+WHERE customer_id = \$1\$\{recentRmmFilter \? ` AND \$\{recentRmmFilter\}` : ""\} ORDER BY created_at DESC LIMIT 250/, "250 Zeilen (ein Stapel Kabel hat bis zu 200): die Oberfläche bündelt Kabel und Importe eines Tages und zeigt acht Einträge");
  const log = route('app.get("/api/audit-log"');
  assert.match(log, /const rmmFilter = deviceAudit\.feedWhere\(\{ rmm: hasPermission\(req, "rmm\.view"\) \}\);\s+if \(rmmFilter\) where\.push\(rmmFilter\);/);
  assert.ok(log.indexOf("where.push(rmmFilter)") < log.indexOf("SELECT * FROM audit_log"), "Bedingung vor der Abfrage");
});

// Inventar aller Stellen, die audit_log-Zeilen an Nutzer ausliefern: jede ist hinter rmm.view, nach Gerät/Schrank
// eingeschränkt (device-audit bzw. entity_type 'device') oder benutzt die Regel. Eine neue Stelle muss hier bewusst
// eingetragen werden.
test("jede Abfrage auf audit_log ist eingeordnet (Befund F1: kein Feed vergessen)", () => {
  const known = {
    "routes/customers.js": 1, // Risiken-Liste (nur max(created_at))
    "routes/relations-dashboard.js": 1, // Kunden-Übersicht (mit feedWhere)
    "routes/search.js": 2, // Änderungsverlauf (Zählung + Seite, beide mit feedWhere)
    "lib/device-audit.js": 1, // Geräteseite und Scan-Seite: RMM-Zweig nur mit rmm.view
    "lib/rmm-overview-data.js": 1, // Aktivitäten: Route verlangt rmm.view
    "rmm/rmm-routes.js": 1, // Alarm-Verlauf: requirePermission rmm.view
    "rack-routes.js": 1, // Schrankgerät: nur entity_type 'device'
    "lib/scan-routes.js": 1, // Schrankgerät auf der Scan-Seite: nur entity_type 'device'
    "offboarding-routes.js": 2, // angesehene Kennwörter eines ausscheidenden Kontos + letzter Abschluss des Offboardings (beides nur Admins)
    "lib/audit-source.js": 1, // zentrales Protokoll an settings (interne Route)
    "lib/demo-customers.js": 1, // Marke der Demo-Kunden, liefert nichts aus
  };
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(__dirname, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!["node_modules", "public", "dev", "test", "migrations"].includes(e.name)) walk(rel); continue; }
      if (rel.endsWith(".js") && !rel.endsWith(".test.js") && !/^seed-demo/.test(rel)) files.push(rel);
    }
  };
  walk("");
  const found = {};
  for (const f of files) {
    const n = (read(f).match(/FROM audit_log\b/g) || []).length;
    if (n) found[f] = n;
  }
  assert.deepEqual(found, known);
  const rmmRoutes = read("rmm", "rmm-routes.js");
  const alertHistory = rmmRoutes.slice(rmmRoutes.indexOf('app.get("/api/alerts/:id/history"'), rmmRoutes.indexOf("FROM audit_log"));
  assert.match(alertHistory, /requirePermission\(req, res, "rmm\.view"\)/);
  assert.match(read("rmm", "rmm-overview-routes.js"), /activity: "rmm\.view"/);
});
