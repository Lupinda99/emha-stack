"use strict";
// Demo-Seed: Anschaffungsdaten (0,5 bis 7 Jahre), zwei Tags für die Suche (Paket rl-suche-bericht).
// Wie seed-demo.test.js ohne Datenbank: die CI startet `node --test` gegen ein nacktes node-Image.
const test = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

const seed = require("./seed-demo");
const age = require("./public/device-age.js");

test("demoAnschaffung: gleicher Name, gleiches Datum; Streuung zwischen 0,5 und 7 Jahren", () => {
  const now = Date.UTC(2026, 9, 2, 12);
  assert.equal(seed.demoAnschaffung("PC-WEBER", now), seed.demoAnschaffung("PC-WEBER", now));
  const today = age.berlinToday(now);
  const ages = [];
  for (const c of seed.DEMO_CUSTOMERS) for (const d of c.devices) ages.push(age.ageYears(seed.demoAnschaffung(d.name, now), today));
  assert.ok(ages.every((a) => a !== null && a >= 0.5 && a <= 7.1), `Alter ausserhalb 0,5–7: ${ages.filter((a) => a < 0.5 || a > 7.1)}`);
  // Alle drei Gruppen des Berichts kommen bei den Demo-Geräten vor.
  const buckets = new Set(seed.DEMO_CUSTOMERS.flatMap((c) => c.devices.map((d) => age.bucketOf(seed.demoAnschaffung(d.name, now), today))));
  assert.deepEqual([...buckets].sort(), ["gt5", "lt3", "mid"]);
});

test("Demo-Geräte tragen ihr Anschaffungsdatum in den Daten", () => {
  for (const c of seed.DEMO_CUSTOMERS) {
    for (const d of c.devices) assert.match(d.anschaffung, /^\d{4}-\d{2}-\d{2}$/, `${c.name}/${d.name}`);
  }
});

test("zwei Tags für die Suche: Mobil und Empfang, auf vorhandene Demo-Geräte", () => {
  assert.deepEqual(seed.SEARCH_TAGS.map((t) => t.name), ["Mobil", "Empfang"]);
  for (const t of seed.SEARCH_TAGS) {
    const c = seed.DEMO_CUSTOMERS.find((x) => x.name === t.customer);
    assert.ok(c, `Kunde ${t.customer}`);
    const names = new Set(c.devices.map((d) => d.name));
    assert.ok(t.general_devices.length > 0);
    for (const n of t.general_devices) assert.ok(names.has(n), `${t.name}: ${n} gibt es nicht`);
    // Auch beim Erst-Seed: derselbe Tag steht in den Kundendaten.
    assert.ok(c.tags.some((x) => x.name === t.name && t.general_devices.every((n) => x.general_devices.includes(n))), `${t.name} fehlt in c.tags`);
  }
});

test("--dry-run nennt Hardwarealter und die beiden Tags; --help erwähnt es", () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, "seed-demo.js"), "--dry-run"], { encoding: "utf8" });
  assert.match(out, /Hardwarealter/);
  assert.match(out, /Mobil/);
  assert.match(out, /Empfang/);
  const help = execFileSync(process.execPath, [path.join(__dirname, "seed-demo.js"), "--help"], { encoding: "utf8" });
  assert.match(help, /Anschaffungsdat/);
});
