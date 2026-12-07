const { test } = require("node:test");
const assert = require("node:assert/strict");
const V = require("../lib/validate");

test("Kunde: Name ist Pflicht und wird einzeilig gemacht", () => {
  assert.equal(V.validateCustomer({}).error, "Name erforderlich");
  assert.equal(V.validateCustomer({ name: "   " }).error, "Name erforderlich");
  assert.equal(V.validateCustomer({ name: "Muster\nbau  GmbH" }).value.name, "Muster bau GmbH");
});

test("Kunde: Längenlimits werden abgelehnt, nicht stillschweigend gekürzt", () => {
  assert.match(V.validateCustomer({ name: "x".repeat(V.LIMITS.name + 1) }).error, /höchstens/);
  assert.match(V.validateCustomer({ name: "A", city: "x".repeat(V.LIMITS.city + 1) }).error, /Ort/);
  assert.match(V.validateCustomer({ name: "A", notes: "x".repeat(V.LIMITS.notes + 1) }).error, /Notizen/);
});

test("Kunde: Status ist ein Enum, Vorgabe aktiv", () => {
  assert.equal(V.validateCustomer({ name: "A" }).value.status, "aktiv");
  assert.equal(V.validateCustomer({ name: "A", status: "interessent" }).value.status, "interessent");
  assert.match(V.validateCustomer({ name: "A", status: "vielleicht" }).error, /aktiv, inaktiv oder interessent/);
});

test("Kunde: Land ist standardmäßig DE", () => {
  assert.equal(V.validateCustomer({ name: "A" }).value.country, "DE");
  assert.equal(V.validateCustomer({ name: "A", country: "AT" }).value.country, "AT");
});

test("E-Mail wird tolerant, aber nicht beliebig geprüft", () => {
  assert.equal(V.validateCustomer({ name: "A", email: " it@musterbau.example " }).value.email, "it@musterbau.example");
  assert.equal(V.validateCustomer({ name: "A", email: "" }).value.email, null);
  assert.match(V.validateCustomer({ name: "A", email: "kein-at-zeichen" }).error, /gültige Adresse/);
  assert.match(V.validateCustomer({ name: "A", email: "a@b" }).error, /gültige Adresse/);
});

test("Website: ohne Schema wird https:// ergänzt", () => {
  assert.equal(V.checkWebsite("musterbau.example").value, "https://musterbau.example");
  assert.equal(V.checkWebsite("www.musterbau.example/de").value, "https://www.musterbau.example/de");
  assert.equal(V.checkWebsite("http://musterbau.example").value, "http://musterbau.example");
  assert.equal(V.checkWebsite("").value, null);
});

test("Website: fremdes Schema und Unsinn werden abgelehnt", () => {
  assert.ok(V.checkWebsite("javascript:alert(1)").error);
  assert.match(V.checkWebsite("javascript://musterbau.example/%0aalert(1)").error, /http/);
  assert.match(V.checkWebsite("keine punkte").error, /Leerzeichen/);
  assert.match(V.checkWebsite("localhost").error, /gültige Adresse/);
});

test("Tags: kommagetrennt, entdoppelt, ohne Komma im Namen", () => {
  assert.deepEqual(V.checkTags("Bau, Wartungsvertrag ,bau").value, ["Bau", "Wartungsvertrag"]);
  assert.deepEqual(V.checkTags(["Bau", "", "Kanzlei"]).value, ["Bau", "Kanzlei"]);
  assert.deepEqual(V.checkTags(null).value, []);
  assert.match(V.checkTagName("a;b").error, /Komma/);
  assert.match(V.checkTags(Array.from({ length: V.MAX_TAGS + 1 }, (_, i) => `t${i}`)).error, /Höchstens/);
});

test("Kontakt: Name Pflicht, isPrimary wird zu 0/1", () => {
  assert.match(V.validateContact({}).error, /Ansprechpartners erforderlich/);
  assert.equal(V.validateContact({ name: "Petra" }).value.isPrimary, 0);
  assert.equal(V.validateContact({ name: "Petra", isPrimary: true }).value.isPrimary, 1);
  assert.match(V.validateContact({ name: "Petra", email: "krumm" }).error, /gültige Adresse/);
});

test("partial: nur mitgeschickte Felder werden geprüft und zurückgegeben", () => {
  const v = V.validateCustomer({ city: "Ulm" }, { partial: true });
  assert.equal(v.error, undefined);
  assert.deepEqual(Object.keys(v.value), ["city"]);
  assert.equal(V.validateCustomer({ name: "" }, { partial: true }).error, "Name erforderlich");
});

test("Tag: Farbe muss aus der Liste kommen", () => {
  assert.deepEqual(V.validateTag({ name: "Bau" }).value, { name: "Bau", color: "grau" });
  assert.deepEqual(V.validateTag({ name: "Bau", color: "gruen" }).value, { name: "Bau", color: "gruen" });
  assert.match(V.validateTag({ name: "Bau", color: "#ff0000" }).error, /Farbe/);
});

test("USt-ID: unbekanntes Länderkürzel wird abgelehnt, bekannte Länder ohne eigenes Muster bleiben möglich", () => {
  assert.match(V.checkVatId("XX123").error, /Format/);
  assert.equal(V.checkVatId("NO 123 456 789 MVA").value, "NO123456789MVA");
  assert.equal(V.checkVatId("ATU12345678").value, "ATU12345678");
  assert.equal(V.checkVatId("").value, null);
});
