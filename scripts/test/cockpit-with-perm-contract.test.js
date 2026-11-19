"use strict";
// Nachbesserung Welle J (Befund 2): die Kachel „Geräte“ des Cockpits trägt zwei Fassungen – doku (Anbieter) liefert sie, der
// Kundenstamm (Abnehmer) wählt je Aufrufer. Beide Seiten haben eigene Tests mit eigenen Attrappen (doku/central-customers.test.js,
// customers/test/cockpit-with-perm.test.js); wer nur eine Seite umbenennt, merkt es dort nicht. Hier die Naht: die ECHTE Antwort von
// doku (buildSummary, JSON wie auf dem Draht) läuft durch das ECHTE Lesen und Ausliefern des Kundenstamms, für jede Rolle.
// Im Repo-Test, weil die App-Tests in ihrem Container die andere App nicht sehen. Beide Module laden ohne Fremdpakete.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const { buildSummary } = require(path.join(root, "doku", "central-customers"));
const { sanitizeItems, withoutGatedItems } = require(path.join(root, "customers", "lib", "cockpit"));
const { ALL_KEYS } = require(path.join(root, "packages", "stack-core", "stack-perms"));

// Pool-Attrappe wie in doku/central-customers.test.js: nur die Zeilen, die buildSummary braucht.
function fakePool(devicesRow) {
  const rows = [
    [/FROM rmm_agents/, [{ id: 3, hostname: "srv-geheim-01", last_contact: null }]],
    [/FROM customers/, [{ id: 7 }]],
    [/FROM general_devices/, [devicesRow]],
    [/FROM locations/, [{ n: 2 }]],
    [/FROM rmm_alerts/, [{ n: 4 }]],
    [/FROM documents/, [{ n: 5 }]],
  ];
  return { async query(sql) { for (const [pattern, r] of rows) if (pattern.test(sql)) return { rows: r }; throw new Error(`Kein Fixture: ${sql}`); } };
}

// Was das Cockpit aus der Antwort macht: über den Draht (JSON), misstrauisch gelesen, je Aufrufer ausgeliefert.
async function cockpitFor(can, row = { n: 12, problems: 5, warranty_problems: 2 }) {
  const summary = await buildSummary(fakePool(row), "central-x", { domain: "example.test" });
  const wire = JSON.parse(JSON.stringify(summary));
  const apps = [{ slug: "doku", label: "Dokumentation", ok: true, known: true, items: sanitizeItems(wire) }];
  return withoutGatedItems(apps, can)[0].items;
}
const geraete = (items) => items.find((i) => i.kind === "count" && i.label === "Geräte");

test("doku → Kundenstamm: das Recht, das doku an der Kachel „Geräte“ nennt, gibt es im Rechte-Katalog", async () => {
  const summary = JSON.parse(JSON.stringify(await buildSummary(fakePool({ n: 12, problems: 5, warranty_problems: 2 }), "central-x", { domain: "example.test" })));
  const tile = summary.items.find((i) => i.label === "Geräte" && i.kind === "count");
  assert.ok(tile.withPerm, "doku liefert die zweite Fassung unter dem Namen withPerm");
  assert.ok(ALL_KEYS.includes(tile.withPerm.perm), `unbekanntes Recht ${tile.withPerm.perm}`);
  assert.equal(tile.perm, undefined, "die Kachel selbst ist frei");
});

test("ohne rmm.view: die freie Fassung – nur die abgelaufene Garantie, keine Zahl aus den RMM-Alarmen, keine RMM-Zeilen", async () => {
  const items = await cockpitFor(() => false);
  assert.equal(geraete(items).value, "12, davon 2 mit abgelaufener Garantie");
  assert.equal(geraete(items).severity, "warning");
  const json = JSON.stringify(items);
  assert.ok(!json.includes("mit Problemen"), "die Zählung mit den RMM-Alarmen steht in der Antwort");
  assert.ok(!json.includes("withPerm") && !json.includes('"perm"'), "Rohfelder verlassen den Kundenstamm nicht");
  assert.ok(!json.includes("srv-geheim-01") && !items.some((i) => i.label === "Offene Alarme"), "RMM-Zeilen fehlen");
});

test("ohne rmm.view und ohne Garantieproblem: die nackte Zahl, ohne Warnton, obwohl es Geräte mit Alarmen gibt", async () => {
  const items = await cockpitFor(() => false, { n: 12, problems: 5, warranty_problems: 0 });
  assert.equal(geraete(items).value, 12);
  assert.equal(geraete(items).severity, undefined);
  assert.ok(!JSON.stringify(items).includes("Problemen"));
});

test("mit rmm.view (auch ohne Admin): die volle Fassung „davon n mit Problemen“, dazu die RMM-Zeilen", async () => {
  const items = await cockpitFor((key) => key === "rmm.view");
  assert.equal(geraete(items).value, "12, davon 5 mit Problemen");
  assert.equal(geraete(items).severity, "warning");
  assert.ok(items.some((i) => i.label === "Offene Alarme") && items.some((i) => i.label === "srv-geheim-01"));
  assert.ok(!JSON.stringify(items).includes("withPerm"));
});

test("Admin: dasselbe wie mit dem Recht; ohne Probleme beider Art nur die nackte Zahl für alle", async () => {
  const admin = await cockpitFor(() => true);
  assert.equal(geraete(admin).value, "12, davon 5 mit Problemen");
  const none = { n: 4, problems: 0, warranty_problems: 0 };
  for (const can of [() => false, (k) => k === "rmm.view", () => true]) assert.equal(geraete(await cockpitFor(can, none)).value, 4);
});
