// Tests für device-match.js — die erste Testdatei im Projekt.
//
// Bewusst hier angefangen: das Modul ist datenbankfrei, nimmt einfache Objekte und gibt einfache
// Objekte zurück. Es braucht keinen laufenden Container, keine Testdatenbank und keine neue
// Abhängigkeit — `node --test` ist in Node 20 eingebaut.
//
// Ausführen (im Verzeichnis doku/):
//     node --test
//
// Der wichtigste Test hier ist "Re-Import identischer Daten ändert nichts": genau dieser Fall hat
// am 2026-09-15 doppelte Geräte erzeugt.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const dm = require("./device-match");

// Ein vollständiges Gerät, wie es nach einem Collector-Lauf in der Datenbank steht.
function row(over = {}) {
  return {
    id: 1,
    name: "PC-Buero1",
    ip_adresse: "192.168.1.20",
    mac_adresse: "AA:BB:CC:DD:EE:01",
    os: "Windows 11 Pro 24H2",
    geraetetyp: "Workstation",
    standort: "",
    bemerkungen: "",
    machine_guid: "11111111-1111-1111-1111-111111111111",
    smbios_uuid: "22222222-2222-2222-2222-222222222222",
    serial: "ABC123",
    ad_object_guid: "",
    ...over,
  };
}

// --- Starke Identität schlägt alles darunter (Masterplan Kap. 52) ---

test("umbenanntes Gerät wird über die MachineGuid wiedererkannt", () => {
  const existing = [row()];
  const candidate = row({ name: "PC-Buchhaltung-NEU", mac_adresse: "AA:BB:CC:DD:EE:01" });
  const hit = dm.matchExisting(candidate, existing);
  assert.equal(hit.reason, "machine_guid");
  assert.equal(hit.row.id, 1);
});

test("getauschte Netzwerkkarte wird über die MachineGuid wiedererkannt", () => {
  const existing = [row()];
  const candidate = row({ mac_adresse: "FF:FF:FF:FF:FF:FF" });
  const hit = dm.matchExisting(candidate, existing);
  assert.equal(hit.reason, "machine_guid");
});

test("umbenannt UND neue Netzwerkkarte — vorher unauffindbar, jetzt erkannt", () => {
  const existing = [row()];
  const candidate = row({ name: "ganz-anderer-name", mac_adresse: "FF:FF:FF:FF:FF:FF", ip_adresse: "10.0.0.9" });
  const hit = dm.matchExisting(candidate, existing);
  assert.ok(hit, "ohne Identitätsfelder wäre das hier null gewesen");
  assert.equal(hit.row.id, 1);
});

test("Neuinstallation: MachineGuid neu, SMBIOS-UUID gleich — trotzdem dasselbe Gerät", () => {
  const existing = [row()];
  const candidate = row({ machine_guid: "99999999-9999-9999-9999-999999999999" });
  const hit = dm.matchExisting(candidate, existing);
  assert.equal(hit.reason, "smbios_uuid");
});

test("Identität wird unabhängig von Klammern und Groß-/Kleinschreibung verglichen", () => {
  const existing = [row({ machine_guid: "11111111-1111-1111-1111-111111111111" })];
  const candidate = row({ name: "x", mac_adresse: "", machine_guid: "{11111111-1111-1111-1111-111111111111}".toLowerCase() });
  assert.equal(dm.matchExisting(candidate, existing).reason, "machine_guid");
});

// --- Der gefährlichste Fehlerfall: OEM-Platzhalter ---

test("OEM-Platzhalter als Seriennummer verbindet NICHT zwei verschiedene Geräte", () => {
  // Alles außer der Seriennummer ist verschieden — wenn hier trotzdem ein Treffer entsteht, kann er
  // nur vom OEM-Platzhalter kommen. (Die IP muss mit abweichen: gleiche IP ergäbe sonst den
  // IP-Verdacht aus der untersten Stufe, und der Test würde aus dem falschen Grund etwas melden.)
  const a = row({ id: 1, name: "PC-01", ip_adresse: "192.168.1.11", mac_adresse: "AA:AA:AA:AA:AA:01", machine_guid: "", smbios_uuid: "", serial: "Default string" });
  const b = row({ id: 2, name: "PC-02", ip_adresse: "192.168.1.12", mac_adresse: "AA:AA:AA:AA:AA:02", machine_guid: "", smbios_uuid: "", serial: "Default string" });
  assert.equal(dm.matchExisting(b, [a]), null);
  assert.equal(dm.findDuplicateGroups([a, b]).length, 0);
});

test("weitere bekannte Platzhalter zählen ebenfalls nicht als Identität", () => {
  for (const junk of ["To Be Filled By O.E.M.", "System Serial Number", "00000000-0000-0000-0000-000000000000", "None", "n/a", ""]) {
    assert.equal(dm.normIdentity(junk), "", `"${junk}" darf keine Identität sein`);
  }
  assert.equal(dm.normIdentity(" abc123 "), "ABC123");
});

// --- Die alte Leiter bleibt erhalten ---

test("ohne Identitätsfelder greift weiterhin die MAC-Adresse", () => {
  const existing = [row({ machine_guid: "", smbios_uuid: "", serial: "", ad_object_guid: "" })];
  const candidate = row({ name: "anders", machine_guid: "", smbios_uuid: "", serial: "", ad_object_guid: "" });
  assert.equal(dm.matchExisting(candidate, existing).reason, "mac");
});

test("Umlaut-Normalisierung: 'Kyocera Büro' und 'kyocera-buero' sind dasselbe Gerät", () => {
  const existing = [row({ name: "Kyocera Büro", mac_adresse: "", machine_guid: "", smbios_uuid: "", serial: "" })];
  const candidate = row({ name: "kyocera-buero", mac_adresse: "", machine_guid: "", smbios_uuid: "", serial: "" });
  assert.equal(dm.matchExisting(candidate, existing).reason, "name");
});

test("gleiche IP allein führt nie zu einer automatischen Verknüpfung", () => {
  // matchExisting meldet den IP-Treffer zwar als Verdacht, aber mit reason "ip" — und der Aufrufer
  // behandelt "ip" nie als sichere Übereinstimmung. Die Duplikatsuche ignoriert IP vollständig.
  const a = row({ id: 1, name: "Drucker", mac_adresse: "", machine_guid: "", smbios_uuid: "", serial: "" });
  const b = row({ id: 2, name: "Laptop", mac_adresse: "", machine_guid: "", smbios_uuid: "", serial: "" });
  assert.equal(dm.matchExisting(b, [a]).reason, "ip");
  assert.equal(dm.findDuplicateGroups([a, b]).length, 0);
});

// --- Der eigentliche Abnahmetest ---

test("Re-Import identischer Daten erzeugt null Änderungen", () => {
  const existing = row();
  const diff = dm.diffFields(row(), existing);
  assert.deepEqual(diff.fills, []);
  assert.deepEqual(diff.appends, []);
  assert.deepEqual(diff.conflicts, []);
});

test("Erstlauf füllt leere Identitätsfelder, ohne nachzufragen", () => {
  const existing = row({ machine_guid: "", smbios_uuid: "", serial: "", ad_object_guid: "" });
  const diff = dm.diffFields(row(), existing);
  const gefuellt = diff.fills.map((f) => f.field).sort();
  assert.deepEqual(gefuellt, ["machine_guid", "serial", "smbios_uuid"]);
  assert.deepEqual(diff.conflicts, []);
});

test("geänderte MachineGuid wird als Konflikt gezeigt, nicht still überschrieben", () => {
  const diff = dm.diffFields(row({ machine_guid: "99999999-9999-9999-9999-999999999999" }), row());
  const c = diff.conflicts.find((x) => x.field === "machine_guid");
  assert.ok(c, "Änderung muss sichtbar werden");
  assert.equal(c.defaultNew, true, "technisches Feld: neuer Wert vorausgewählt");
});

// --- Schutzregeln, die kein Import verletzen darf ---

test("kein Import schreibt jemals Passwort, Benutzername oder Standortzuordnung", () => {
  for (const verboten of ["passwort", "username", "location_id", "tags", "linked_device_id"]) {
    assert.equal(dm.IMPORT_FIELD_NAMES.includes(verboten), false, `${verboten} darf nicht importierbar sein`);
  }
});

test("umbenanntes Gerät fällt beim Import nicht auf den DNS-Namen zurück", () => {
  const diff = dm.diffFields(row({ name: "dns-name-01" }), row({ name: "Chef-Notebook" }));
  const c = diff.conflicts.find((x) => x.field === "name");
  assert.equal(c.defaultNew, false, "Name ist 'hand': der gepflegte Wert bleibt vorausgewählt");
});

test("DHCP-Platzhalter überschreibt keine dokumentierte IP-Adresse", () => {
  const diff = dm.diffFields(row({ ip_adresse: "DHCP" }), row({ ip_adresse: "192.168.1.20" }));
  assert.equal(diff.conflicts.find((x) => x.field === "ip_adresse"), undefined);
});

test("Bemerkungen werden ergänzt, aber beim zweiten Lauf nicht verdoppelt", () => {
  const erst = dm.diffFields(row({ bemerkungen: "SN: ABC123" }), row({ bemerkungen: "Buchhaltung" }));
  assert.equal(erst.appends.length, 1);
  assert.equal(erst.appends[0].result, "Buchhaltung · SN: ABC123");

  const zweit = dm.diffFields(row({ bemerkungen: "SN: ABC123" }), row({ bemerkungen: "Buchhaltung · SN: ABC123" }));
  assert.deepEqual(zweit.appends, []);
});

// --- Zusammenführen ---

test("Zusammenführen nimmt die Identitätsfelder mit", () => {
  for (const f of dm.IDENTITY_FIELDS) {
    assert.ok(dm.MERGE_FIELDS.includes(f), `${f} muss beim Merge mitwandern`);
  }
});

test("beim Zusammenführen überlebt die älteste Zeile", () => {
  assert.equal(dm.pickKeeper([row({ id: 7 }), row({ id: 3 }), row({ id: 9 })]).id, 3);
});

test("beim Zusammenführen gewinnt die Zeile mit RMM-Agent, sonst die älteste (Tiefen-Audit A1)", () => {
  assert.equal(dm.pickKeeper([row({ id: 3 }), row({ id: 9, has_agent: true }), row({ id: 7 })]).id, 9);
  assert.equal(dm.pickKeeper([row({ id: 8, has_agent: true }), row({ id: 5, has_agent: true })]).id, 5);
});

test("Duplikate im Bestand werden über die Identität gefunden", () => {
  const a = row({ id: 1, name: "PC-01", mac_adresse: "AA:AA:AA:AA:AA:01" });
  const b = row({ id: 2, name: "PC-01-alt", mac_adresse: "BB:BB:BB:BB:BB:02" });
  const groups = dm.findDuplicateGroups([a, b]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].reason, "machine_guid");
  assert.deepEqual(groups[0].rows.map((r) => r.id), [1, 2]);
});

// Tiefen-Audit A8, P0-5 (Szenario 6): die Seriennummer steht auf dem Aufkleber — eine
// Agent-Registrierung verknüpft über sie allein nie automatisch.
test("matchForAutoLink: nur MachineGuid, SMBIOS-UUID und AD-Konto, nie die Seriennummer allein", () => {
  const rows = [
    { id: 1, name: "PC-1", serial: "SN-4711" },
    { id: 2, name: "PC-2", machine_guid: "AAAA-1" },
    { id: 3, name: "PC-3", ad_object_guid: "{bbbb-2}" },
  ];
  assert.equal(dm.matchForAutoLink({ serial: "SN-4711" }, rows), null);
  assert.equal(dm.matchExisting({ serial: "SN-4711" }, rows).reason, "serial");
  assert.equal(dm.matchForAutoLink({ machine_guid: "aaaa-1", serial: "SN-4711" }, rows).row.id, 2);
  assert.equal(dm.matchForAutoLink({ ad_object_guid: "BBBB-2" }, rows).reason, "ad_object_guid");
  assert.ok(!dm.AUTO_LINK_FIELDS.includes("serial"));
});
