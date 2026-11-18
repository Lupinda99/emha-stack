// Die Apps halten BYTE-IDENTISCHE Kopien von settings/client/stack-mail.js unter <app>/lib/.
// Driftet eine Kopie, bricht dieser Test — und damit die CI (Stufe „Modulübergreifende Tests").
//
// Im App-Image liegt nur settings/, nicht der ganze Klon: fehlt das Repo daneben, wird der
// Vergleich übersprungen statt zu scheitern.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

// Alle sind angebunden: eine fehlende Kopie ist ein Fehler. runbooks seit Paket J (Ausbau-Runde
// 2026-09-24, Benachrichtigung bei automatisch gestarteten Durchläufen). sites seit Paket P
// (Ausbau-Runde 2026-09-24, Kontaktformular je Kunden-Website über den zentralen Konnektor).
// portal NICHT (mehr) dabei: seit dem Sicherheitsreview 2026-09-24 (Befund 3) bekommt das Portal
// SETTINGS_INTERNAL_SECRET nicht mehr -- es darf nur noch den einen engen Pfad
// POST /api/internal/portal/login-mail mit seinem eigenen PORTAL_API_SECRET ansprechen
// (lib/login-mail-client.js, kein stack-mail.js mehr).
// emergency seit der Tiefe-Runde 2026-09-26 (monatliche Sammelmail emergency.review_due).
const APPS = ["tickets", "status", "share", "doku", "go", "runbooks", "sites", "emergency"];
const CANONICAL = path.join(__dirname, "..", "client", "stack-mail.js");
const REPO = path.join(__dirname, "..", "..");

function repoAvailable() {
  return fs.existsSync(path.join(REPO, "shared")) && fs.existsSync(path.join(REPO, "docs"));
}

test("client/stack-mail.js exportiert die vereinbarten Namen", () => {
  const mod = require(CANONICAL);
  for (const name of ["mailStatus", "sendMail", "notify"]) assert.equal(typeof mod[name], "function", name);
});

test("Kopien in tickets/status/share/doku/go/runbooks/sites/portal sind byteweise identisch", (t) => {
  if (!repoAvailable()) {
    t.skip("Repo liegt nicht daneben (Image-Kontext)");
    return;
  }
  const bytes = fs.readFileSync(CANONICAL);
  for (const app of APPS) {
    const copy = path.join(REPO, app, "lib", "stack-mail.js");
    assert.ok(fs.existsSync(copy), `${app}/lib/stack-mail.js fehlt — aus settings/client/ kopieren`);
    assert.ok(bytes.equals(fs.readFileSync(copy)), `${app}/lib/stack-mail.js weicht ab — aus settings/client/stack-mail.js erneut kopieren`);
  }
});

// stack-branding.js (Logos in PDFs, Ausbau-Playbook 2026-09-24 Paket A): gleiche Regel. portal seit
// dem Kundenportal (2026-09-24): nur das Firmenlogo (createBranding().companyLogo()) — das
// Kundenlogo holt portal über den eigenen, sitzungsgebundenen internen Pfad in customers, nicht
// über diese Datei (die kennt kein PORTAL_API_SECRET).
const BRANDING_APPS = ["customers", "doku", "tickets", "know", "lookup", "status", "runbooks", "emergency", "portal", "go"];
const BRANDING = path.join(__dirname, "..", "client", "stack-branding.js");

test("client/stack-branding.js exportiert die vereinbarten Namen und prüft Logos", () => {
  const mod = require(BRANDING);
  for (const name of ["createBranding", "drawLogos", "checkLogo"]) assert.equal(typeof mod[name], "function", name);
  assert.ok(mod.checkLogo(Buffer.from("GIF89a")).error);
});

test("Kopien von stack-branding.js sind byteweise identisch", (t) => {
  if (!repoAvailable()) {
    t.skip("Repo liegt nicht daneben (Image-Kontext)");
    return;
  }
  const bytes = fs.readFileSync(BRANDING);
  for (const app of BRANDING_APPS) {
    const copy = path.join(REPO, app, "lib", "stack-branding.js");
    assert.ok(fs.existsSync(copy), `${app}/lib/stack-branding.js fehlt — aus settings/client/ kopieren`);
    assert.ok(bytes.equals(fs.readFileSync(copy)), `${app}/lib/stack-branding.js weicht ab — aus settings/client/stack-branding.js erneut kopieren`);
  }
});

// Rechte-Katalog und Client der Rollen (Nutzerwunsch 2026-09-25): gleiche Regel wie stack-mail.
// runbooks, emergency, status, lookup, go, share, pass seit dem Rechte-Katalog 2026-09-26.
// labels seit Re-Audit R4 Paket labels-1 (Nutzerbefund: nur App-Zugang/Admin, keine eigenen Rechte).
const PERMS_APPS = ["tickets", "doku", "customers", "know", "runbooks", "emergency", "status", "lookup", "go", "share", "pass", "labels"];
const PERMS_CANONICAL = path.join(__dirname, "..", "client", "stack-perms.js");

test("client/stack-perms.js: Katalog ohne doppelte Schlüssel, Standardrechte Teil des Katalogs", () => {
  const mod = require(PERMS_CANONICAL);
  assert.equal(new Set(mod.ALL_KEYS).size, mod.ALL_KEYS.length, "doppelter Rechte-Schlüssel");
  for (const k of mod.STANDARD_KEYS) assert.ok(mod.ALL_KEYS.includes(k), k);
  assert.equal(typeof mod.permissionsFor, "function");
});

test("Kopien von stack-perms.js in allen Apps mit Rechten sind byteweise identisch", (t) => {
  if (!repoAvailable()) {
    t.skip("Repo liegt nicht daneben (Image-Kontext)");
    return;
  }
  const bytes = fs.readFileSync(PERMS_CANONICAL);
  for (const app of PERMS_APPS) {
    const copy = path.join(REPO, app, "lib", "stack-perms.js");
    assert.ok(fs.existsSync(copy), `${app}/lib/stack-perms.js fehlt — aus settings/client/ kopieren`);
    assert.ok(bytes.equals(fs.readFileSync(copy)), `${app}/lib/stack-perms.js weicht vom Original ab`);
  }
});

// Zentrales Protokoll (P12 „protokoll", 2026-10-01): Export-Route GET /api/internal/audit-export
// in jeder App mit Prüfprotokoll — gleiche Regel wie stack-mail. pass hat kein Prüfprotokoll.
const AUDIT_APPS = ["doku", "customers", "tickets", "runbooks", "know", "portal", "lookup", "status", "emergency"];
const AUDIT_CANONICAL = path.join(__dirname, "..", "client", "audit-export.js");

test("client/audit-export.js exportiert die vereinbarten Namen", () => {
  const mod = require(AUDIT_CANONICAL);
  for (const name of ["createExportHandler", "normalizeEntry", "validateEntry", "cleanDetail", "scrubText", "maskIp", "encodeCursor", "decodeCursor", "pageSources"]) {
    assert.equal(typeof mod[name], "function", name);
  }
});

test("Kopien von audit-export.js sind byteweise identisch", (t) => {
  if (!repoAvailable()) {
    t.skip("Repo liegt nicht daneben (Image-Kontext)");
    return;
  }
  const bytes = fs.readFileSync(AUDIT_CANONICAL);
  for (const app of AUDIT_APPS) {
    const copy = path.join(REPO, app, "lib", "audit-export.js");
    assert.ok(fs.existsSync(copy), `${app}/lib/audit-export.js fehlt — aus settings/client/ kopieren`);
    assert.ok(bytes.equals(fs.readFileSync(copy)), `${app}/lib/audit-export.js weicht vom Original ab`);
  }
});

// Exportformate der Abrechnung (Tiefe-Audit A3 Paket 2): settings prüft Vorlagen damit, tickets
// rendert daraus die Dateien eines Laufs — gleiche Regel wie stack-mail.
const FORMATS_APPS = ["tickets"];
const FORMATS_CANONICAL = path.join(__dirname, "..", "client", "billing-formats.js");

test("client/billing-formats.js exportiert die vereinbarten Namen", () => {
  const mod = require(FORMATS_CANONICAL);
  for (const name of ["normalizeConfig", "document", "renderFile", "sampleSnapshot"]) assert.equal(typeof mod[name], "function", name);
  assert.ok(mod.KINDS.datev_csv && mod.KINDS.lexoffice.push);
});

test("Kopien von billing-formats.js sind byteweise identisch", (t) => {
  if (!repoAvailable()) {
    t.skip("Repo liegt nicht daneben (Image-Kontext)");
    return;
  }
  const bytes = fs.readFileSync(FORMATS_CANONICAL);
  for (const app of FORMATS_APPS) {
    const copy = path.join(REPO, app, "lib", "billing-formats.js");
    assert.ok(fs.existsSync(copy), `${app}/lib/billing-formats.js fehlt — aus settings/client/ kopieren`);
    assert.ok(bytes.equals(fs.readFileSync(copy)), `${app}/lib/billing-formats.js weicht vom Original ab`);
  }
});

// Firmenangaben aus settings › Unternehmen (Welle 2 Vereinfachung 2026-11-18): Geschäftszeiten-
// Rechnung und der Lese-Client mit Rückfall auf den zuletzt bekannten Stand.
const COMPANY_FILES = [
  { file: "business-calendar.js", apps: ["tickets", "doku"], names: ["fromCompany", "compileCalendar", "holidayList", "addBusinessMs"] },
  { file: "stack-company.js", apps: ["tickets", "doku"], names: ["createCompanySource", "renderSignature", "addressLine"] },
];
for (const { file, apps, names } of COMPANY_FILES) {
  const canonical = path.join(__dirname, "..", "client", file);
  test(`client/${file} exportiert die vereinbarten Namen`, () => {
    const mod = require(canonical);
    for (const name of names) assert.equal(typeof mod[name], "function", name);
  });
  test(`Kopien von ${file} sind byteweise identisch`, (t) => {
    if (!repoAvailable()) {
      t.skip("Repo liegt nicht daneben (Image-Kontext)");
      return;
    }
    const bytes = fs.readFileSync(canonical);
    for (const app of apps) {
      const copy = path.join(REPO, app, "lib", file);
      assert.ok(fs.existsSync(copy), `${app}/lib/${file} fehlt — aus settings/client/ kopieren`);
      assert.ok(bytes.equals(fs.readFileSync(copy)), `${app}/lib/${file} weicht ab — aus settings/client/${file} erneut kopieren`);
    }
  });
}
