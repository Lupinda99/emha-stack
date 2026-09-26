"use strict";
// Abgleichsregeln Microsoft 365 ↔ Dokumentation (rein, ohne Datenbank).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { computeSuggestions, pickProposed, licenseText } = require("./m365-match");

const user = (o) => ({
  id: 1, object_id: "obj-1", upn: "anna@kunde.example", mail: "anna@kunde.example", display_name: "Anna Albrecht",
  account_enabled: true, user_type: "Member", it_user_id: null, removed_in_tenant_at: null, sku_count: 1,
  job_title: "", department: "", ...o,
});
const sub = (o) => ({
  id: 10, sku_id: "sku-spb", sku_part_number: "SPB", friendly_name: "Microsoft 365 Business Premium", free: false,
  enabled_units: 12, consumed_units: 9, capability_status: "Enabled", next_lifecycle_at: new Date("2026-11-01T00:00:00Z"),
  license_id: null, removed_in_tenant_at: null, ...o,
});

test("benutzer_neu nur für aktive, lizenzierte Mitglieder — nie für Gäste, Postfächer, Gelöschte", () => {
  const out = computeSuggestions({
    users: [
      user({}),
      user({ id: 2, object_id: "g", upn: "gast#EXT#@kunde.example", user_type: "Guest" }),
      user({ id: 3, object_id: "info", upn: "info@kunde.example", account_enabled: false, sku_count: 0 }),
      user({ id: 4, object_id: "ohne", upn: "ohne@kunde.example", sku_count: 0 }),
      user({ id: 5, object_id: "weg", upn: "weg@kunde.example", removed_in_tenant_at: new Date() }),
    ],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "benutzer_neu");
  assert.deepEqual(Object.keys(out[0].proposed).sort(), ["benutzer", "email", "sonstiges"]);
  assert.equal(out[0].proposed.email, "anna@kunde.example");
  assert.equal(out[0].fingerprint, "obj-1");
});

test("benutzer_verknuepfen über gleiche Adresse (E-Mail oder Benutzer = UPN), ohne Doppelbelegung", () => {
  const out = computeSuggestions({
    users: [user({}), user({ id: 2, object_id: "obj-2", upn: "ben@kunde.example", mail: "" }), user({ id: 3, object_id: "obj-3", upn: "cara@kunde.example", it_user_id: 99 })],
    itUsers: [{ id: 7, benutzer: "Anna", email: "ANNA@kunde.example" }, { id: 8, benutzer: "ben@kunde.example", email: "" }, { id: 99, benutzer: "Cara", email: "cara@kunde.example" }],
  });
  const kinds = out.map((x) => `${x.kind}:${x.itUserId}`).sort();
  assert.deepEqual(kinds, ["benutzer_verknuepfen:7", "benutzer_verknuepfen:8"]);
  assert.deepEqual(out.find((x) => x.itUserId === 7).proposed, { it_user_id: 7 });
});

test("benutzer_offboarding für verknüpfte, deaktivierte oder gelöschte Konten; schreibt nichts", () => {
  const out = computeSuggestions({
    users: [user({ it_user_id: 7, account_enabled: false, sku_count: 2 }), user({ id: 2, object_id: "obj-2", it_user_id: 8, removed_in_tenant_at: new Date() }), user({ id: 3, object_id: "obj-3", it_user_id: 9 })],
    itUsers: [{ id: 7, benutzer: "Anna", email: "" }, { id: 8, benutzer: "Ben", email: "" }, { id: 9, benutzer: "Cara", email: "" }],
  });
  assert.equal(out.length, 2);
  assert.ok(out.every((x) => x.kind === "benutzer_offboarding" && Object.keys(x.proposed).length === 0));
  assert.match(out.find((x) => x.itUserId === 7).detail, /deaktiviert und hat noch 2 Lizenzen/);
  assert.equal(out.find((x) => x.itUserId === 8).fingerprint, "obj-2:entfernt");
});

test("Lizenzen: neu, gleichnamig verknüpfen, verknüpft mit Abweichung, frei/gelöscht nie", () => {
  let out = computeSuggestions({ subs: [sub({}), sub({ id: 11, sku_id: "free", sku_part_number: "FLOW_FREE", free: true }), sub({ id: 12, sku_id: "del", capability_status: "Deleted" })] });
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "lizenz_neu");
  assert.deepEqual(out[0].proposed, { produkt: "Microsoft 365 Business Premium", lizenz: licenseText(sub({})), ablaufdatum: "2026-11-01", sonstiges: "Aus Microsoft 365 übernommen (SKU SPB)" });

  out = computeSuggestions({ subs: [sub({})], licenses: [{ id: 5, produkt: "microsoft 365 business premium", lizenz: "", ablaufdatum: "" }] });
  assert.equal(out[0].kind, "lizenz_aenderung");
  assert.equal(out[0].proposed.link, true);
  assert.equal(out[0].licenseId, 5);

  const same = { id: 5, produkt: "M365", lizenz: licenseText(sub({})), ablaufdatum: "2026-11-01" };
  assert.equal(computeSuggestions({ subs: [sub({ license_id: 5 })], licenses: [same] }).length, 0, "nichts zu tun");
  out = computeSuggestions({ subs: [sub({ license_id: 5, enabled_units: 15 })], licenses: [same] });
  assert.deepEqual(out[0].proposed, { lizenz: "Microsoft 365 · 15 Lizenzen", before: { lizenz: licenseText(sub({})) } });
  // Kein Datum von Microsoft → ein von Hand gepflegtes Datum bleibt.
  out = computeSuggestions({ subs: [sub({ license_id: 5, next_lifecycle_at: null })], licenses: [same] });
  assert.equal(out.length, 0);
  // Zugewiesene Menge allein erzeugt keinen Vorschlag (schwankt täglich).
  assert.equal(computeSuggestions({ subs: [sub({ license_id: 5, consumed_units: 3 })], licenses: [same] }).length, 0);
});

test("pickProposed lässt nur erlaubte Felder durch (nie Passwort, nie Kunde)", () => {
  assert.deepEqual(pickProposed("it_users", { benutzer: "A", passwort: "x", customer_id: 3, email: "a@b" }), { benutzer: "A", email: "a@b" });
  assert.deepEqual(pickProposed("licenses", { produkt: "P", bemerkung_user_passwort: "geheim" }), { produkt: "P" });
  assert.deepEqual(pickProposed("unbekannt", { a: 1 }), {});
});
