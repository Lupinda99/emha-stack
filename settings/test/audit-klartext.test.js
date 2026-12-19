// Protokoll in Klartext (Design-Welle 3): jede Aktion, die settings ins Protokoll schreibt, hat eine deutsche
// Beschriftung; unbekannte Codes erscheinen nie als roher „a.b“-Code; Wer-Spalte nennt „system“ und Dienste als Wort.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const P = require("../public/protokoll.js");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const walk = (d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".js")).map((f) => path.join(d, f));

function emittedActions() {
  const set = new Set(["rolle.katalog-ergaenzt"]); // steht in lib/roles.js als SQL-Text
  for (const f of [...walk("routes"), ...walk("lib"), "server.js"]) {
    for (const m of read(f).matchAll(/action: *"([a-z0-9_.-]+\.[a-z0-9_.-]+)"/g)) set.add(m[1]);
  }
  return [...set].sort();
}
const labelsOf = () => {
  const src = read("public/app.js");
  const block = /const ACTION_LABELS = \{([\s\S]*?)\n  \};/.exec(src)[1];
  return new Set([...block.matchAll(/^\s+"([a-z0-9_.-]+)":\s*"/gm)].map((m) => m[1]));
};

test("jede Aktion im Änderungsprotokoll hat eine eigene deutsche Beschriftung", () => {
  const labels = labelsOf();
  const actions = emittedActions();
  assert.ok(actions.length > 40, "die Suche findet die Aktionen der Server");
  assert.deepEqual(actions.filter((a) => !labels.has(a)), []);
});

test("app.js zeigt nie den rohen Code: Beschriftung, dann Wörterliste, dann erst der Code", () => {
  const src = read("public/app.js");
  assert.match(src, /const actionText = \(code\) => ACTION_LABELS\[code\] \|\| \(window\.settingsProtokoll/);
  assert.match(src, /escapeHtml\(actorText\(e\.actor\)\)/);
  assert.match(src, /escapeHtml\(actionText\(e\.action\)\)/);
});

test("zentrales Protokoll: Codes der Apps in Klartext, kein roher Schlüssel", () => {
  const cases = {
    denied: "Zugriff verweigert", "scope.user": "Kundenkreis eines Benutzers geändert", "pruefung.ssl": "SSL-Prüfung",
    "automation-rule-enabled": "Automatikregel eingeschaltet", responsible_transferred: "Zuständigkeit übergeben",
    "alarm.deleted": "Alarm gelöscht", run_created: "Durchlauf angelegt",
  };
  for (const [code, text] of Object.entries(cases)) assert.equal(P.actionLabel(code), text, code);
  assert.equal(P.actionLabel("unbekannt.ereignis.gesendet"), "Unbekannt ereignis gesendet");
  assert.equal(P.entityLabel("rmm_snmp_profiles"), "SNMP-Profil");
  assert.equal(P.entityLabel("access_credential"), "Zugang");
});

test("Wer: system und Dienste als Wort, Personen bleiben unverändert", () => {
  assert.equal(P.actorLabel("system"), "System (automatisch)");
  assert.equal(P.actorLabel("e2e-admin"), "e2e-admin");
  assert.equal(P.actorLabel("dienst:customers"), "Dienst customers"); // ohne Browser-Namensliste bleibt das Kürzel
  assert.equal(P.actorLabel(null), "");
});

test("Schlussreview W3: customers-Bereiche heißen Bereich, nicht Tat oder Urheber; tickets-Arten in Klartext", () => {
  const kinds = { kunde: "Kundenakte", kontakt: "Ansprechpartner", portal: "Kundenakte: Portalzugang",
    system: "Kundenakte: ältere Änderung", automatik: "Kundenakte: Automatik-Einstellungen", change: "Kundenakte" };
  for (const [k, t] of Object.entries(kinds)) assert.equal(P.actionLabel(k, "customers"), t, k);
  // Der Abgleich mit den Quelltexten von customers und tickets steht in scripts/test/design-w3-protokoll.test.js:
  // im settings-Image (CI) gibt es die Nachbar-Apps nicht.
  assert.equal(P.actionLabel("merge", "tickets"), "Tickets zusammengeführt");
  assert.equal(P.actionLabel("kunde"), "Kunde");
});

test("zentrales Protokoll: doku-Ereignisse und Objekte in Klartext, nie roh (Live-Prüfung Welle 3)", () => {
  assert.equal(P.actionLabel("intake-restart", "doku"), "Eingang neu gestartet");
  assert.equal(P.actionLabel("created", "doku"), "Angelegt");
  assert.equal(P.entityLabel("rmm_intake"), "Datenübernahme vom Agenten");
  assert.equal(P.entityLabel("rmm_enrollment_profiles"), "Installationsprofile");
  assert.equal(P.entityLabel("rmm_demo_hardware"), "Demo-Daten: Hardware");
  assert.equal(P.entityLabel("rmm_demo_unbekannt"), "Demo-Daten");
  assert.equal(P.entityLabel("rmm_demo"), "Demo-Daten");
});

test("Spalte Objekt: Name statt UUID, Nummer verständlich, gelöschter Kunde als Wort", () => {
  const uuid = "b54e5b98-c3aa-408d-bb69-e39ee710288a";
  const names = new Map([[uuid, "Musterbau GmbH"]]);
  assert.equal(P.objectHtml({ entityType: "customer", entityId: uuid, customerCentralId: uuid, detail: {} }, names), "Kunde · Musterbau GmbH");
  assert.equal(P.objectHtml({ entityType: "customer", entityId: "49", customerCentralId: null, detail: {} }, names), "Kunde Nr. 49");
  assert.equal(P.objectHtml({ entityType: "ticket", entityId: "1072", customerCentralId: null, detail: {} }, names), "Ticket · T-1072", "Ticketnummer wie in tickets");
  const gone = P.objectHtml({ entityType: "customer", entityId: "11111111-2222-3333-4444-555555555555", customerCentralId: null, detail: {} }, names);
  assert.match(gone, /gelöschter Kunde/);
  assert.ok(!gone.includes("11111111"), "die UUID steht nie in der Spalte");
  const contact = P.objectHtml({ entityType: "contact", entityId: uuid, detail: { zusammenfassung: "x" } }, names);
  assert.match(contact, /^<span title="b54e5b98[^"]*">Ansprechpartner<\/span>$/);
  assert.equal(P.objectHtml({ entityType: "rmm_intake", entityId: null, detail: { name: "Agent-Eingang" } }, names), "Datenübernahme vom Agenten · Agent-Eingang");
  assert.match(P.objectHtml({ entityType: null, entityId: null, detail: null }, names), /—/);
});

test("Spalte Objekt: ältere Kennwort-Abrufe (Tabellenname als Typ, Feldname als Name) in Worten", () => {
  const names = new Map();
  assert.equal(P.objectHtml({ entityType: "licenses", entityId: null, detail: { name: "bemerkung_user_passwort" } }, names), "Lizenz · Bemerkung (Benutzer/Passwort)");
  assert.equal(P.objectHtml({ entityType: "wlans", entityId: null, detail: { name: "passwort" } }, names), "WLAN · Passwort");
  assert.equal(P.objectHtml({ entityType: "network_overview", entityId: null, detail: { name: "domaenen_admin_passwort" } }, names), "Netzwerk-Übersicht · Domänen-Admin-Passwort");
});
