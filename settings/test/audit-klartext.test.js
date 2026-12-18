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
  assert.equal(P.entityLabel("access_credential"), "Zugangsdaten");
});

test("Wer: system und Dienste als Wort, Personen bleiben unverändert", () => {
  assert.equal(P.actorLabel("system"), "System (automatisch)");
  assert.equal(P.actorLabel("e2e-admin"), "e2e-admin");
  assert.equal(P.actorLabel("dienst:customers"), "Dienst customers"); // ohne Browser-Namensliste bleibt das Kürzel
  assert.equal(P.actorLabel(null), "");
});

test("Schlussreview W3: customers-Bereiche heißen Bereich, nicht Tat oder Urheber; tickets-Arten in Klartext", () => {
  const kinds = { kunde: "Kundenakte", kontakt: "Ansprechpartner", portal: "Kundenakte: Portalzugang",
    system: "Kundenakte (ohne Bereich)", automatik: "Kundenakte: Automatik-Einstellungen", change: "Kundenakte" };
  for (const [k, t] of Object.entries(kinds)) assert.equal(P.actionLabel(k, "customers"), t, k);
  // Die kinds, die customers wirklich schreibt (server.js, contacts.js, lib/changes.js).
  const csrc = fs.readFileSync(path.join(root, "..", "customers", "lib", "changes.js"), "utf8");
  const ckinds = JSON.parse(/const KINDS = (\[[^\]]*\]);/.exec(csrc)[1]);
  assert.ok(ckinds.length >= 7);
  for (const k of ckinds) assert.match(P.actionLabel(k, "customers"), /^(Kundenakte|Ansprechpartner)/, `customers-kind ohne Bereich: ${k}`);
  // Alle Arten, die tickets ins zentrale Protokoll gibt, haben ein eigenes Wort.
  const tsrc = fs.readFileSync(path.join(root, "..", "tickets", "lib", "audit-source.js"), "utf8");
  const block = /const KIND_ALLOW = \{([\s\S]*?)\n\};/.exec(tsrc)[1];
  const tkinds = [...block.matchAll(/^\s+([a-z_]+):/gm)].map((m) => m[1]);
  assert.ok(tkinds.length > 10);
  for (const k of tkinds) {
    const t = P.actionLabel(k, "tickets");
    assert.ok(!/[_]/.test(t) && !/visible|merge\b|mode\b|deleted/.test(t), `${k} → ${t}`);
  }
  assert.equal(P.actionLabel("merge", "tickets"), "Tickets zusammengeführt");
  assert.equal(P.actionLabel("kunde"), "Kunde");
});
