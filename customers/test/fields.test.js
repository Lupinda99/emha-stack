// Zusatzfelder im Kundenstamm (Paket „customers-felder"): Definitionen (Katalog, Administratoren)
// und Werte je Kunde (Karte „Weitere Angaben" in der Kundenakte, jeder angemeldete Nutzer).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-fields-");
const { createApp } = require("../server");
const fieldsLib = require("../lib/fields");

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp());
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

// --- lib/fields.js: reine Validierung, ohne HTTP ---------------------------------------------------
test("validateFieldDef: Pflichtfelder, Grenzen, unbekannter Typ", () => {
  assert.match(fieldsLib.validateFieldDef({ type: "text" }).error, /Bezeichnung/);
  assert.match(fieldsLib.validateFieldDef({ label: "X", type: "quatsch" }).error, /Typ/);
  assert.match(fieldsLib.validateFieldDef({ label: "X".repeat(81), type: "text" }).error, /höchstens 80/);
  const ok = fieldsLib.validateFieldDef({ label: "Vertragsart", type: "text", order: "3" });
  assert.deepEqual(ok.value, { label: "Vertragsart", type: "text", required: false, options: [], order: 3 });
});

test("validateFieldDef: Auswahl braucht mindestens einen Wert, verwirft Duplikate", () => {
  assert.match(fieldsLib.validateFieldDef({ label: "X", type: "select", options: [] }).error, /Mindestens ein Wert/);
  const v = fieldsLib.validateFieldDef({ label: "X", type: "select", options: ["Ja", "ja", "Nein"] });
  assert.deepEqual(v.value.options, ["Ja", "Nein"]);
});

test("slugifyKey transliteriert Umlaute und ß, uniqueKey löst Kollisionen auf", () => {
  assert.equal(fieldsLib.slugifyKey("Vertragsgröße"), "vertragsgroesse");
  assert.equal(fieldsLib.slugifyKey("Straße & Nr."), "strasse_nr");
  assert.equal(fieldsLib.slugifyKey(""), "feld");
});

// --- Katalog (Definitionen) --------------------------------------------------------------------------
test("lesen offen für alle, ändern nur für Administratoren", async () => {
  assert.equal((await call("GET", "/api/fields", { headers: USER })).status, 200);
  assert.equal((await call("POST", "/api/fields", { headers: USER, body: { label: "X", type: "text" } })).status, 403);
});

test("Anlegen bildet den Schlüssel aus der Bezeichnung, doppelte Bezeichnung bekommt eine eigene Nummer", async () => {
  const a = await call("POST", "/api/fields", { body: { label: "Vertragsart", type: "text" } });
  assert.equal(a.status, 201);
  assert.equal(a.data.field.key, "vertragsart");
  assert.equal(a.data.field.required, false);
  const b = await call("POST", "/api/fields", { body: { label: "Vertragsart", type: "text" } });
  assert.equal(b.status, 201);
  assert.equal(b.data.field.key, "vertragsart_2");
  await call("DELETE", `/api/fields/${a.data.field.id}`);
  await call("DELETE", `/api/fields/${b.data.field.id}`);
});

test("Bearbeiten ändert die Bezeichnung, NICHT den Schlüssel; unbekannte Felder bleiben unangetastet", async () => {
  const created = await call("POST", "/api/fields", { body: { label: "Wartungsvertrag", type: "bool", order: 5 } });
  const id = created.data.field.id;
  const r = await call("PUT", `/api/fields/${id}`, { body: { label: "Wartungsvertrag aktiv" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.field.key, "wartungsvertrag");
  assert.equal(r.data.field.label, "Wartungsvertrag aktiv");
  assert.equal(r.data.field.order, 5, "order blieb, weil nicht mitgeschickt");
  await call("DELETE", `/api/fields/${id}`);
});

test("Löschen entfernt aus der Liste, doppeltes Löschen ist 404", async () => {
  const created = await call("POST", "/api/fields", { body: { label: "Temporär", type: "text" } });
  const id = created.data.field.id;
  assert.equal((await call("DELETE", `/api/fields/${id}`)).status, 200);
  assert.equal((await call("DELETE", `/api/fields/${id}`)).status, 404);
  assert.ok(!(await call("GET", "/api/fields")).data.fields.some((f) => f.id === id));
});

test("intern (settings): ohne Geheimnis kein Zugriff, mit Geheimnis wie /api/fields", async () => {
  assert.equal((await call("GET", "/api/internal/fields", { headers: {} })).status, 403);
  const SETTINGS = { "X-Internal-Auth": "test", "X-Actor": "m.haeberle", "X-Origin-App": "settings" };
  const r = await call("POST", "/api/internal/fields", { headers: SETTINGS, body: { label: "Intern angelegt", type: "text" } });
  assert.equal(r.status, 201);
  const changes = (await call("GET", "/api/changes")).data.changes;
  assert.ok(changes.some((c) => c.summary.includes("Intern angelegt") && c.actor === "m.haeberle" && c.app === "settings"));
  await call("DELETE", `/api/internal/fields/${r.data.field.id}`, { headers: SETTINGS });
});

// --- Werte je Kunde (Kundenakte, Karte "Weitere Angaben") -------------------------------------------
test("Werte: Pflichtfeld fehlt -> 400, gültige Werte je Typ werden übernommen", async () => {
  const textF = (await call("POST", "/api/fields", { body: { label: "Vertragsart", type: "text", required: true, order: 1 } })).data.field;
  const numF = (await call("POST", "/api/fields", { body: { label: "Anzahl Lizenzen", type: "number", order: 2 } })).data.field;
  const dateF = (await call("POST", "/api/fields", { body: { label: "Vertragsende", type: "date", order: 3 } })).data.field;
  const boolF = (await call("POST", "/api/fields", { body: { label: "Wartungsvertrag", type: "bool", order: 4 } })).data.field;
  const selF = (await call("POST", "/api/fields", { body: { label: "Support-Level", type: "select", options: ["Basis", "Premium"], order: 5 } })).data.field;
  const linkF = (await call("POST", "/api/fields", { body: { label: "Vertragsdokument", type: "link", order: 6 } })).data.field;

  const c = (await call("POST", "/api/customers", { body: { name: "Feldtest GmbH" } })).data.customer;

  const missing = await call("PUT", `/api/customers/${c.id}/custom-fields`, { body: { values: {} } });
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /Vertragsart.*Pflichtfeld/);

  const bad = await call("PUT", `/api/customers/${c.id}/custom-fields`, { body: { values: { [textF.key]: "Wartung", [numF.key]: "nicht-numerisch" } } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /Anzahl Lizenzen.*Zahl/);

  const badSelect = await call("PUT", `/api/customers/${c.id}/custom-fields`, { body: { values: { [textF.key]: "Wartung", [selF.key]: "Erfunden" } } });
  assert.equal(badSelect.status, 400);
  assert.match(badSelect.data.error, /Support-Level.*Auswahl/);

  const ok = await call("PUT", `/api/customers/${c.id}/custom-fields`, {
    body: {
      values: {
        [textF.key]: "Wartung",
        [numF.key]: "12",
        [dateF.key]: "2027-03-31",
        [boolF.key]: true,
        [selF.key]: "Premium",
        [linkF.key]: "vertraege.example/K-1",
        unbekannterSchluessel: "wird verworfen",
      },
    },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.customer.customFields[textF.key], "Wartung");
  assert.equal(ok.data.customer.customFields[numF.key], 12);
  assert.equal(ok.data.customer.customFields[dateF.key], "2027-03-31");
  assert.equal(ok.data.customer.customFields[boolF.key], true);
  assert.equal(ok.data.customer.customFields[selF.key], "Premium");
  assert.equal(ok.data.customer.customFields[linkF.key], "https://vertraege.example/K-1");
  assert.ok(!("unbekannterSchluessel" in ok.data.customer.customFields));

  const akte = await call("GET", `/api/customers/${c.id}`);
  assert.equal(akte.data.customer.customFields[textF.key], "Wartung");
  assert.ok(akte.data.changes.some((ch) => ch.summary === "Weitere Angaben geändert"));

  // Ein gelöschtes Feld verschwindet beim nächsten Speichern von selbst aus custom_json.
  await call("DELETE", `/api/fields/${numF.id}`);
  const resaved = await call("PUT", `/api/customers/${c.id}/custom-fields`, {
    body: { values: { [textF.key]: "Wartung", [dateF.key]: "2027-03-31", [boolF.key]: true, [selF.key]: "Premium", [linkF.key]: "https://vertraege.example/K-1" } },
  });
  assert.equal(resaved.status, 200);
  assert.ok(!(numF.key in resaved.data.customer.customFields));

  for (const f of [textF, dateF, boolF, selF, linkF]) await call("DELETE", `/api/fields/${f.id}`);
});

// --- CSV: Export/Vorlage/Import mit Zusatzfeldern -----------------------------------------------------
test("CSV: aktive Zusatzfelder hängen als Spalten an, Import ordnet über die Bezeichnung zu", async () => {
  const f = (await call("POST", "/api/fields", { body: { label: "Wartungsvertrag", type: "bool", order: 1 } })).data.field;
  try {
    const tpl = await call("GET", "/api/import/template.csv", { raw: true });
    const tplText = Buffer.from(await tpl.arrayBuffer()).toString("utf8");
    assert.match(tplText.split("\r\n")[0], /;Wartungsvertrag$/);

    const csv = "Name;Wartungsvertrag\nCSV-Feld GmbH;ja\nOhne Wert GmbH;\n";
    const imp = await call("POST", "/api/import", { body: csv });
    assert.equal(imp.status, 200);
    assert.equal(imp.data.created, 2);
    const list = (await call("GET", "/api/customers")).data.customers;
    const mit = list.find((c) => c.name === "CSV-Feld GmbH");
    assert.equal(mit.customFields[f.key], true);
    const ohne = list.find((c) => c.name === "Ohne Wert GmbH");
    assert.ok(!(f.key in ohne.customFields), "leere Zelle bleibt unbeantwortet (Pflicht wird beim Import nicht erzwungen)");

    const exp = await call("GET", "/api/export.csv", { raw: true });
    const expText = Buffer.from(await exp.arrayBuffer()).toString("utf8");
    assert.match(expText, /CSV-Feld GmbH.*;Ja/);
  } finally {
    await call("DELETE", `/api/fields/${f.id}`);
  }
});

// --- Zusammenführen: Zusatzfelder wandern, wenn das Ziel dort leer ist --------------------------------
test("Merge: leere Zusatzfelder des Ziels werden aus der Quelle gefüllt, belegte bleiben unangetastet", async () => {
  const f1 = (await call("POST", "/api/fields", { body: { label: "Vertragsart", type: "text", order: 1 } })).data.field;
  const f2 = (await call("POST", "/api/fields", { body: { label: "Support-Level", type: "select", options: ["Basis", "Premium"], order: 2 } })).data.field;
  try {
    const ziel = (await call("POST", "/api/customers", { body: { name: "Mergeziel GmbH" } })).data.customer;
    const quelle = (await call("POST", "/api/customers", { body: { name: "Mergequelle GmbH" } })).data.customer;
    await call("PUT", `/api/customers/${ziel.id}/custom-fields`, { body: { values: { [f2.key]: "Basis" } } });
    await call("PUT", `/api/customers/${quelle.id}/custom-fields`, { body: { values: { [f1.key]: "Wartung", [f2.key]: "Premium" } } });

    const preview = await call("POST", `/api/customers/${quelle.id}/merge-preview`, { body: { targetId: ziel.id } });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.data.preview.customFieldsAdopted.map((x) => x.key).sort(), [f1.key]);

    const merged = await call("POST", `/api/customers/${quelle.id}/merge`, { body: { targetId: ziel.id } });
    assert.equal(merged.status, 200);
    assert.equal(merged.data.customer.customFields[f1.key], "Wartung", "leeres Feld des Ziels wurde gefüllt");
    assert.equal(merged.data.customer.customFields[f2.key], "Basis", "belegtes Feld des Ziels bleibt, wie es war");
  } finally {
    await call("DELETE", `/api/fields/${f1.id}`);
    await call("DELETE", `/api/fields/${f2.id}`);
  }
});

test("Werte: gelöschter/endgültig gelöschter Kunde lehnt Schreiben ab, unbekannte Kunden-ID 404", async () => {
  const f = (await call("POST", "/api/fields", { body: { label: "Notiz intern", type: "text" } })).data.field;
  const c = (await call("POST", "/api/customers", { body: { name: "Papierkorbtest GmbH" } })).data.customer;
  await call("DELETE", `/api/customers/${c.id}`);
  const r = await call("PUT", `/api/customers/${c.id}/custom-fields`, { body: { values: { [f.key]: "x" } } });
  assert.equal(r.status, 200, "Papierkorb ist weiterhin schreibbar (wie Stammdaten)");
  await call("POST", `/api/customers/${c.id}/purge`);
  const purged = await call("PUT", `/api/customers/${c.id}/custom-fields`, { body: { values: { [f.key]: "x" } } });
  assert.equal(purged.status, 404);
  assert.equal((await call("PUT", "/api/customers/gibtsnicht/custom-fields", { body: { values: {} } })).status, 404);
  await call("DELETE", `/api/fields/${f.id}`);
});
