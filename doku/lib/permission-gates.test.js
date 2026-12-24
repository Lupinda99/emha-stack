// Tests für lib/permission-gates.js — und vor allem: dass die Listen dort vollständig bleiben.
// Jede `app.delete`-Route der App steht entweder in DELETE_GATED oder mit Begründung in
// EXEMPT_DELETE unten; jede Export-Route (Datei-Download aus Kundendaten) in EXPORT_GATED.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const gates = require("./permission-gates");

const APP_DIR = path.join(__dirname, "..");

// DELETE-Routen, die bewusst NICHT an `doku.delete` hängen — jeweils mit eigener, strengerer oder
// fachfremder Prüfung an der Route selbst.
const EXEMPT_DELETE = {
  "/api/customers/:id": "nur Admins (isAdminReq an der Route)",
  "/api/asset-types/:id": "nur Admins (requireAdmin)",
  "/api/document-templates/:id": "nur Admins (requireAdmin)",
  "/api/fristen/einstellungen/:fristart": "nur Admins (requireAdmin), Einstellung statt Datensatz",
  "/api/rmm/jobs/:id": "RMM-Recht an der Route",
  "/api/rmm/automation/rules/:id": "RMM-Recht an der Route (rmm.automation.edit; alle Kunden zusätzlich rmm.mass.unlimited)",
  "/api/rmm/notification-rules/:id": "RMM-Recht an der Route",
  "/api/rmm/oncall-plans/:id": "RMM-Recht an der Route (rmm.notifications.edit wie die Alarmregeln), Konfiguration statt Doku-Daten",
  "/api/rmm/checks/:id": "RMM-Recht an der Route",
  "/api/rmm/groups/:id": "RMM-Recht an der Route",
  "/api/rmm/maintenance/:id": "RMM-Recht an der Route (rmm.alerts.ack), löscht eine Wartungsserie (Konfiguration, keine Doku-Daten; Einzelfenster werden nur beendet)",
  "/api/rmm/checks/:id/overrides/:deviceId": "RMM-Recht an der Route (rmm.checks.edit), Einstellung statt Datensatz",
  "/api/rmm/flags/:id": "RMM-Recht an der Route",
  "/api/rmm/software-catalog/:id": "RMM-Recht an der Route",
  "/api/reboot-requests/:id": "RMM-Recht an der Route",
  "/api/devices/:id/snmp": "RMM-Recht an der Route",
  "/api/rmm/snmp-profiles/:id": "RMM-Recht an der Route (rmm.checks.edit), globaler Katalog statt Doku-Daten; benutzte Profile lehnt die Route ab",
  "/api/device-swaps/:id": "verwirft nur die Vorbereitung eines Gerätetauschs (rack-swap-routes.js), Gerät und Kabel bleiben, wie sie sind; vorbereiten darf, wer schreiben darf",
  "/api/rack-checks/:id": "verwirft nur die Häkchen einer laufenden Prüfung vor Ort (rack-check-routes.js), Schrank und Kabel bleiben, wie sie sind",
  "/api/starter/drafts/:id": "eigener Entwurf des Kunden-Starters (nur der Ersteller), noch keine Doku-Daten",
  "/api/me/favorites/:kind/:ref":"eigener Stern des Benutzers (user-nav-routes.js), keine Doku-Daten; auch Lesende dürfen ihn entfernen",
};

function sourceFiles() {
  const out = [];
  // routes/ und rmm/: seit Welle 3 (M7) aus server.js ausgelagerte Routen.
  for (const dir of [APP_DIR, path.join(APP_DIR, "lib"), path.join(APP_DIR, "routes"), path.join(APP_DIR, "rmm")]) {
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith(".js") && !f.endsWith(".test.js")) out.push(path.join(dir, f));
    }
  }
  return out;
}

function routesOf(method) {
  const re = new RegExp(`app\\.${method}\\(\\s*[\`"']([^\`"']+)[\`"']`, "g");
  const routes = [];
  for (const file of sourceFiles()) {
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(re)) routes.push({ file: path.basename(file), route: m[1] });
  }
  return routes;
}

// Aus dem Routenmuster einen Beispielpfad machen: `:id` → 123, `${urlSegment}` (server.js'
// registerRecordType) → jeder registrierte Segmentname.
const RECORD_SEGMENTS = ["vlans", "general-devices", "users", "access-credentials", "licenses"];
function examplePaths(route) {
  const concrete = route.replace(/:[a-z_]+/gi, "123");
  if (!concrete.includes("${urlSegment}")) return [concrete];
  return RECORD_SEGMENTS.map((s) => concrete.replace("${urlSegment}", s));
}

test("jede DELETE-Route braucht doku.delete oder steht begründet in der Ausnahmeliste", () => {
  const missing = [];
  for (const { file, route } of routesOf("delete")) {
    if (EXEMPT_DELETE[route]) continue;
    for (const p of examplePaths(route)) {
      if (!gates.needsDeletePermission("DELETE", p)) missing.push(`${file}: ${route}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("Ausnahmeliste enthält nur Routen, die es gibt (keine toten Einträge)", () => {
  const all = new Set(routesOf("delete").map((r) => r.route));
  for (const route of Object.keys(EXEMPT_DELETE)) assert.ok(all.has(route), route);
});

test("Befund 17: Verbindungen, Verknüpfungen, Tags, Sync-Regeln und Merge sind gesperrt", () => {
  for (const p of [
    "/api/connections/5", "/api/relations/5", "/api/document-links/5", "/api/device-relations/5",
    "/api/tags/5", "/api/sync-rules/5", "/api/locations/5/", "/API/WLANS/5",
  ]) {
    assert.equal(gates.needsDeletePermission("DELETE", p), true, p);
  }
  assert.equal(gates.needsDeletePermission("POST", "/api/customers/7/general-devices/merge"), true);
  assert.equal(gates.needsDeletePermission("GET", "/api/customers/7/general-devices/merge"), false);
  assert.equal(gates.needsDeletePermission("DELETE", "/api/devices/5/snmp"), false);
  assert.equal(gates.needsDeletePermission("DELETE", "/other/connections/5"), false);
});

test("jede Export-Route braucht doku.export", () => {
  // /api/internal/* sind Dienst-zu-Dienst-Routen VOR der App-Sperre (ohne Benutzer, eigenes
  // Geheimnis) — etwa das Export-Paket des Kundenstamms (P13, lib/customer-export-internal.js,
  // immer ohne Passwörter). Ein Benutzerrecht gibt es dort nicht.
  const exportLike = routesOf("get").filter(({ route }) =>
    /(export|notfallblatt)/i.test(route) && !route.startsWith("/api/rmm/") && !route.startsWith("/api/internal/")
  );
  assert.ok(exportLike.length >= 6, "Exportrouten gefunden");
  const missing = [];
  for (const { file, route } of exportLike) {
    for (const p of examplePaths(route)) {
      if (!gates.needsExportPermission("GET", p)) missing.push(`${file}: ${route}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("Befund 16: Notfallblatt, Netzwerkplan, Asset-CSV und Dokument-Export sind gesperrt", () => {
  for (const p of [
    "/api/customers/3/notfallblatt",
    "/api/customers/3/network-plan/export.svg",
    "/api/customers/3/network-plan/export.pdf",
    "/api/customers/3/assets/export.csv",
    "/api/documents/9/export.md",
    "/api/documents/9/export.pdf",
    "/api/customers/3/export-all",
  ]) {
    assert.equal(gates.needsExportPermission("GET", p), true, p);
  }
  assert.equal(gates.needsExportPermission("GET", "/api/customers/3/network-plan"), false);
  assert.equal(gates.needsExportPermission("POST", "/api/customers/3/notfallblatt"), false);
});

test("URL-Kodierung umgeht die Sperren nicht (Review 2026-09-26)", () => {
  // Express dekodiert `:id` — `/api/racks/%31` ist Schrank 1.
  assert.equal(gates.needsDeletePermission("DELETE", "/api/racks/%31"), true);
  assert.equal(gates.needsDeletePermission("DELETE", "/api/%72acks/1"), true);
  assert.equal(gates.needsDeletePermission("DELETE", "/api/racks/%2531"), true, "doppelt kodiert");
  assert.equal(gates.needsDeletePermission("DELETE", "/api/racks/1%2F"), true, "kodierter Schrägstrich");
  assert.equal(gates.needsDeletePermission("DELETE", "/api/racks/%E0%A4%A"), true, "kaputte Kodierung");
  assert.equal(gates.needsExportPermission("GET", "/api/customers/%31/notfallblatt"), true);
  assert.equal(gates.needsExportPermission("GET", "/api/customers/1/notfallblat%74"), true);
  assert.equal(gates.needsExportPermission("GET", "/api/documents/%2531/export.pdf"), true);
  assert.equal(gates.needsDeletePermission("POST", "/api/customers/%37/general-devices/merge"), true);

  const sent = [];
  const res = { status(c) { sent.push(c); return this; }, json() { return this; } };
  let nextCalled = false;
  gates.permissionGates(() => true)({ method: "GET", path: "/api/racks/%E0%A4%A" }, res, () => (nextCalled = true));
  assert.deepEqual(sent, [400]);
  assert.equal(nextCalled, false);
});

test("Middleware: fehlt das Recht, antwortet requirePermission und next() läuft nicht", () => {
  const asked = [];
  const deny = (req, res, name) => {
    asked.push(name);
    return false;
  };
  const mw = gates.permissionGates(deny);
  let nextCalled = false;
  mw({ method: "DELETE", path: "/api/connections/4" }, {}, () => (nextCalled = true));
  assert.equal(nextCalled, false);
  mw({ method: "GET", path: "/api/documents/4/export.pdf" }, {}, () => (nextCalled = true));
  assert.equal(nextCalled, false);
  assert.deepEqual(asked, ["doku.delete", "doku.export"]);
  mw({ method: "GET", path: "/api/documents/4" }, {}, () => (nextCalled = true));
  assert.equal(nextCalled, true);
});

test("Gerät tauschen: sofort und abschließen/zurücknehmen brauchen doku.delete, vorbereiten und abhaken nicht", () => {
  assert.equal(gates.needsDeletePermission("POST", "/api/devices/12/swap", { moves: [] }), true);
  assert.equal(gates.needsDeletePermission("POST", "/api/devices/12/swap", undefined), true);
  assert.equal(gates.needsDeletePermission("POST", "/api/devices/12/swap", { plan: "ja" }), true, "nur ein echtes true ist eine Vorbereitung");
  assert.equal(gates.needsDeletePermission("POST", "/api/devices/12/swap", { plan: true }), false);
  assert.equal(gates.needsDeletePermission("POST", "/api/device-swaps/3/finish", {}), true);
  assert.equal(gates.needsDeletePermission("POST", "/api/device-swaps/3/undo", {}), true);
  assert.equal(gates.needsDeletePermission("PATCH", "/api/device-swaps/3/steps", { port_ids: [1], done: true }), false);
});
