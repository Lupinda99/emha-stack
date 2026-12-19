"use strict";
// Design-Welle 5, TX-09 (doku-Teil): ein Wort je Ding in den sichtbaren Texten. „Zugang“ ist das Objekt, „Passwort“ das Feld,
// „Agent-Schlüssel“ der Anmeldeschlüssel eines Agenten; Kennwort, Credential und Geheimnis stehen nicht mehr auf dem Bildschirm
// (Geheimnis nur für Einmal-Links). Geprüft am Quelltext der Oberfläche, Kommentarzeilen ausgenommen.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const PUBLIC = path.join(__dirname, "public");
const code = (f) => fs.readFileSync(path.join(PUBLIC, f), "utf8").split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => !/^\s*(\/\/|\*|\/\*)/.test(l));
const files = fs.readdirSync(PUBLIC).filter((f) => f.endsWith(".js"));

test("kein „Kennwort“ in der Oberfläche (es heißt Passwort)", () => {
  const hits = [];
  for (const f of files) for (const [n, l] of code(f)) if (/Kennwort|Kennwörter/.test(l)) hits.push(`${f}:${n}`);
  assert.deepEqual(hits, []);
});

test("kein „Credential“ als Wort auf dem Bildschirm (Agent-Schlüssel); Programmbezeichner der WebAuthn-Schnittstelle bleiben", () => {
  const hits = [];
  for (const f of files) for (const [n, l] of code(f)) {
    const text = l.replace(/\b(?:allow|exclude)Credentials\b|navigator\.credentials|PublicKeyCredential|credentials: "same-origin"|data\.credentials|_credentials|access-credentials|access_credential|\bcredentials?\b(?=[.,:;)\]}=\s]*[a-z(])/g, "");
    if (/Credentials?\b/.test(text)) hits.push(`${f}:${n}: ${l.trim().slice(0, 80)}`);
  }
  assert.deepEqual(hits, []);
});

test("„Zugangsdaten“ nennt kein Objekt mehr, das „Zugang“ heißt (nur der allgemeine Satz zur Hersteller-Cloud bleibt)", () => {
  const hits = [];
  for (const f of files.filter((x) => x !== "rmm-av-ui.js")) for (const [n, l] of code(f)) if (/Zugangsdaten/.test(l)) hits.push(`${f}:${n}`);
  assert.deepEqual(hits, []);
});

test("„Geheimnis“ steht nur noch bei Einmal-Links, nie an Passwörtern der Geräte", () => {
  const dev = fs.readFileSync(path.join(PUBLIC, "rmm-device-ui.js"), "utf8");
  assert.match(dev, /aria-label="Passwort anzeigen"/);
  assert.match(dev, /aria-label="Passwort kopieren"/);
  assert.doesNotMatch(dev, /Geheimnis/);
  assert.doesNotMatch(fs.readFileSync(path.join(PUBLIC, "offboarding-ui.js"), "utf8"), /Geheimnis/);
});

test("TX-06: eine Checkliste im Kundenstamm, ein Wort „Agent installieren“, Reifegrad nur als Qualitätsmaß", () => {
  const starter = fs.readFileSync(path.join(PUBLIC, "app-starter.js"), "utf8");
  assert.match(starter, /Einrichtung im Kundenstamm öffnen/);
  assert.match(starter, /Karte „Einrichtung“ im Kundenstamm/);
  assert.doesNotMatch(starter + fs.readFileSync(path.join(PUBLIC, "starter-fields.js"), "utf8"), /RMM-Installationspaket/);
  assert.match(fs.readFileSync(path.join(PUBLIC, "customer-overview-ui.js"), "utf8"), /Der Reifegrad misst nur, wie gut die Dokumentation gepflegt ist/);
});

test("Anführungszeichen: ein deutsches Paar „…“ endet nie mit einem geraden Zeichen (sichtbare Texte)", () => {
  const dirs = ["public", "routes", "lib", "rmm", "."].map((d) => path.join(__dirname, d));
  const hits = [];
  const seen = new Set();
  for (const d of dirs) for (const f of fs.readdirSync(d)) {
    if (!f.endsWith(".js") || f.endsWith(".test.js")) continue;
    const p = path.join(d, f);
    if (seen.has(p)) continue;
    seen.add(p);
    fs.readFileSync(p, "utf8").split("\n").forEach((l, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(l)) return;
      // ${…}-Ausdrücke gelten als ein Zeichen; ein Textstück „…" mit geradem Schluss ist der Fehler.
      if (/„(?:[^“”"\n$\\]|\$\{[^}\n]*\})*"/.test(l) && !/FIELD_CHANGE_RE|join\("“, „"\)/.test(l)) hits.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});

test("ID-R2: Kundennummer, Gerätename in der Tabelle und Seriennummer stehen als Kennung (.ident), nicht als .mono", () => {
  const read = (f) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
  assert.match(read("device-table-ui.js"), /dt-clip dt-clip-name ident/);
  assert.match(read("customer-tabs-ui.js"), /class="page-tag ident"/);
  assert.match(read("app-customers.js"), /<span class="ident">\$\{escapeHtml\(r\.number\)\}<\/span>/);
  const dp = read("device-page-ui.js");
  assert.match(dp, /dpKv\("Seriennummer", [^\n]*<span class="ident">/);
  assert.doesNotMatch(dp, /dpKv\("Seriennummer"[^\n]*mono: true/);
});
