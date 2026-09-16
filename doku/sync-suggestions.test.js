// Tests für sync-suggestions.js — die Vergleichslogik hinter "n erkannte Änderungen" am Gerät.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const ss = require("./sync-suggestions");

const row = {
  name: "PC-023", ip_adresse: "192.168.1.20", mac_adresse: "AA:BB:CC:DD:EE:01", os: "Windows 10",
  geraetetyp: "Workstation", standort: "", bemerkungen: "", machine_guid: "1111", smbios_uuid: "2222",
  serial: "ABC", ad_object_guid: "",
};

test("Konflikt IP alt/neu wird zum Vorschlag", () => {
  const out = ss.buildSuggestions({ ...row, ip_adresse: "192.168.1.35" }, row);
  assert.deepEqual(out, [{ field_name: "ip_adresse", documented_value: "192.168.1.20", detected_value: "192.168.1.35", kind: "conflict" }]);
});

test("identische Daten ergeben keinen Vorschlag", () => {
  assert.deepEqual(ss.buildSuggestions({ ...row }, row), []);
});

test("leeres Doku-Feld wird als fill vorgeschlagen, nie stillschweigend geschrieben", () => {
  const out = ss.buildSuggestions({ ...row, serial: "NEU1" }, { ...row, serial: "" });
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "fill");
  assert.equal(out[0].documented_value, "");
  assert.equal(out[0].detected_value, "NEU1");
});

test("Passwort und Benutzername tauchen nie als Vorschlag auf", () => {
  const out = ss.buildSuggestions({ ...row, passwort: "x", username: "y" }, row);
  assert.deepEqual(out, []);
});

test("Bemerkungen werden ergänzt statt ersetzt", () => {
  const out = ss.buildSuggestions({ ...row, bemerkungen: "Dell OptiPlex" }, { ...row, bemerkungen: "Buchhaltung" });
  assert.equal(out[0].kind, "append");
  assert.equal(ss.valueToWrite(out[0]), "Buchhaltung · Dell OptiPlex");
  // Zweiter Durchlauf mit derselben Ergänzung: nichts mehr vorzuschlagen.
  assert.deepEqual(ss.buildSuggestions({ ...row, bemerkungen: "Dell OptiPlex" }, { ...row, bemerkungen: "Buchhaltung · Dell OptiPlex" }), []);
});

test("DHCP-Platzhalter überschreibt keine dokumentierte Adresse", () => {
  assert.deepEqual(ss.buildSuggestions({ ...row, ip_adresse: "DHCP" }, row), []);
});

test("candidateFromInventory mappt Collector-JSON auf Doku-Felder", () => {
  const c = ss.candidateFromInventory({
    server: {
      hostname: "DC01", os: "Windows Server 2022", ipAddresses: ["10.0.1.10"], macAddresses: ["aa:bb:cc:00:00:01"],
      serialNumber: "SRV1", machineGuid: "m", smbiosUuid: "s", adObjectGuid: "a", deviceType: "Server",
      manufacturer: "Dell Inc.", model: "PowerEdge R450",
    },
  });
  assert.equal(c.name, "DC01");
  assert.equal(c.ip_adresse, "10.0.1.10");
  assert.equal(c.mac_adresse, "AA:BB:CC:00:00:01");
  assert.equal(c.serial, "SRV1");
  assert.equal(c.geraetetyp, "Server");
  assert.equal(c.bemerkungen, "Dell Inc. PowerEdge R450");
  assert.equal("passwort" in c, false);
});

test("leeres oder kaputtes Inventar ergibt einen leeren Kandidaten, keinen Absturz", () => {
  const c = ss.candidateFromInventory(null);
  assert.equal(c.name, "");
  assert.deepEqual(ss.buildSuggestions(c, row), []);
});
