// Tests für windows-import.js — den Parser des Collector-Exports.
//
// Der Collector selbst läuft nur auf Windows und kann hier nicht ausgeführt werden. Was sich aber
// sehr wohl prüfen lässt, ist der Vertrag zwischen beiden Seiten: erzeugt der Collector genau das,
// was der Parser erwartet, und kommt die Identität heil bis zum Abgleich durch?
//
// Die Beispieldaten unten sind exakt nach dem Modell in agent/Emha.Collector/Model/ExportModel.cs
// gebaut. Weicht eine Seite ab, schlägt hier ein Test fehl statt erst beim Kunden.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseWindowsExport, mergeDeviceSources } = require("./windows-import");
const dm = require("./device-match");

// Ein Export, wie ihn der Collector auf einem Domain Controller mit Hyper-V schreibt.
function collectorExport(over = {}) {
  return Buffer.from(
    JSON.stringify({
      scriptVersion: 3,
      collector: { version: "1.0.0", collectedAt: "2026-09-16T05:00:00.000Z", ranAsAdmin: true, modules: [] },
      server: {
        hostname: "DC01",
        domain: "kunde.local",
        os: "Microsoft Windows Server 2022 Standard 21H2",
        ipAddresses: ["10.0.1.10"],
        macAddresses: ["AA:BB:CC:00:00:01"],
        manufacturer: "Dell Inc.",
        model: "PowerEdge R450",
        serialNumber: "SRV12345",
        roles: ["Active Directory-Domänendienste", "Hyper-V", "DNS-Server"],
        deviceType: "Domain Controller",
        machineGuid: "aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa",
        smbiosUuid: "4C4C4544-0052-3410-8054-B7C04F503332",
        adObjectGuid: "dddddddd-1111-1111-1111-dddddddddddd",
      },
      network: { dns: "10.0.1.10", gateway: "10.0.1.1", ipRangeHint: "10.0.1.0/24 (10.0.1.1 - 10.0.1.254)", dhcpRange: "10.0.1.100 - 10.0.1.200", publicIp: "", domainAdmin: "" },
      users: [
        { username: "m.mustermann", displayName: "Max Mustermann", email: "m@kunde.de", title: "Buchhaltung", department: "", enabled: true, lastLogon: "2026-09-10T08:00:00.000Z", isAdmin: false },
        { username: "admin.kunde", displayName: "Admin", email: "", title: "", department: "", enabled: true, lastLogon: "2026-09-15T08:00:00.000Z", isAdmin: true },
        { username: "alt.konto", displayName: "Altes Konto", email: "", title: "", department: "", enabled: false, lastLogon: "2024-01-01T00:00:00.000Z", isAdmin: false },
      ],
      computers: [
        { name: "PC-BUERO1", ipAddress: "", os: "Windows 10 Pro 10.0 (19045)", description: "Buchhaltung", enabled: true, lastLogon: "2026-09-15T07:00:00.000Z", adObjectGuid: "cccccccc-1111-1111-1111-cccccccccccc" },
        { name: "SRV-FILE", ipAddress: "", os: "Windows Server 2019 Standard", description: "", enabled: true, lastLogon: "2026-09-15T07:00:00.000Z", adObjectGuid: "cccccccc-2222-2222-2222-cccccccccccc" },
      ],
      vms: [
        { name: "SRV-FILE", state: "Running", cpuCount: 4, memoryGB: 16, notes: "", ipAddresses: ["10.0.1.20"], macAddresses: ["00:15:5D:01:02:03"], smbiosUuid: "bbbbbbbb-2222-2222-2222-bbbbbbbbbbbb" },
      ],
      printers: [{ name: "Kyocera Büro", ipAddress: "10.0.1.50", location: "Flur 1. OG", driverName: "Kyocera TASKalfa", shared: true }],
      dhcpReservations: [{ name: "Kyocera-Buero", ipAddress: "10.0.1.50", macAddress: "00-1A-2B-3C-4D-5E", description: "Drucker OG" }],
      dnsRecords: [{ name: "nas01", ipAddress: "10.0.1.60" }],
      ...over,
    })
  );
}

// --- Das eigene System ---------------------------------------------------------------------

test("Identität des Servers kommt vollständig beim Abgleich an", () => {
  const { server } = parseWindowsExport(collectorExport());
  assert.equal(server.machine_guid, "aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa");
  assert.equal(server.smbios_uuid, "4C4C4544-0052-3410-8054-B7C04F503332");
  assert.equal(server.serial, "SRV12345");
  assert.equal(server.ad_object_guid, "dddddddd-1111-1111-1111-dddddddddddd");
});

test("deviceType des Collectors gewinnt gegen das feste 'Server'", () => {
  assert.equal(parseWindowsExport(collectorExport()).server.geraetetyp, "Domain Controller");
});

test("ein Arbeitsplatz wird nicht als Server importiert", () => {
  const pc = collectorExport({
    server: { hostname: "NB-CHEF", domain: "kunde.local", os: "Microsoft Windows 11 Pro 24H2", ipAddresses: ["10.0.1.77"], macAddresses: [], roles: [], deviceType: "Notebook", machineGuid: "eeee", smbiosUuid: "", serialNumber: "NB-777", adObjectGuid: "" },
  });
  assert.equal(parseWindowsExport(pc).server.geraetetyp, "Notebook");
});

test("alter Export ohne deviceType bleibt 'Server' — Rückwärtskompatibilität", () => {
  const alt = collectorExport({
    scriptVersion: 2,
    server: { hostname: "DC01", domain: "kunde.local", os: "Windows Server 2016", ipAddresses: ["10.0.1.10"], macAddresses: [], roles: [] },
  });
  const { server } = parseWindowsExport(alt);
  assert.equal(server.geraetetyp, "Server");
  assert.equal(server.machine_guid, "", "fehlende Identität ist leer, nicht undefined");
});

// --- Benutzer und Computer ------------------------------------------------------------------

test("Benutzer werden übernommen, deaktivierte erkennbar markiert", () => {
  const { users, network } = parseWindowsExport(collectorExport());
  assert.equal(users.length, 3);
  assert.equal(users.find((u) => u.benutzer === "alt.konto").disabled, true);
  assert.ok(users.find((u) => u.benutzer === "m.mustermann").sonstiges.includes("Max Mustermann"));
  assert.equal(network.domaene, "kunde.local");
});

test("AD-Computer bringen ihre ObjectGUID mit", () => {
  const { computers } = parseWindowsExport(collectorExport());
  assert.equal(computers.find((c) => c.name === "PC-BUERO1").ad_object_guid, "cccccccc-1111-1111-1111-cccccccccccc");
});

// --- Der Fall, um den es eigentlich geht ----------------------------------------------------

test("dieselbe VM aus Hyper-V und aus dem AD wird EIN Gerät, nicht zwei", () => {
  const p = parseWindowsExport(collectorExport());
  const merged = mergeDeviceSources([
    { label: "AD", items: p.computers },
    { label: "Hyper-V", items: p.vms },
  ]);
  const treffer = merged.filter((m) => m.name.toUpperCase() === "SRV-FILE");
  assert.equal(treffer.length, 1, "SRV-FILE darf nur einmal vorkommen");
  // Beide Quellen haben beigetragen: das AD kennt das Betriebssystem, Hyper-V die IP und die MAC.
  assert.equal(treffer[0].os.includes("Server 2019"), true);
  assert.equal(treffer[0].ip_adresse, "10.0.1.20");
  assert.deepEqual(treffer[0].sources.sort(), ["AD", "Hyper-V"]);
});

test("Drucker aus Printserver und DHCP-Reservierung werden EIN Gerät", () => {
  const p = parseWindowsExport(collectorExport());
  const merged = mergeDeviceSources([
    { label: "Drucker", items: p.printers },
    { label: "DHCP", items: p.dhcpReservations },
  ]);
  const drucker = merged.filter((m) => m.ip_adresse === "10.0.1.50");
  assert.equal(drucker.length, 1, "'Kyocera Büro' und 'Kyocera-Buero' sind derselbe Drucker");
  assert.equal(drucker[0].staticLease, true, "die DHCP-Reservierung muss den Filter überleben");
});

test("Identität überlebt das Zusammenführen mehrerer Quellen", () => {
  const p = parseWindowsExport(collectorExport());
  const merged = mergeDeviceSources([
    { label: "Hyper-V", items: p.vms },
    { label: "AD", items: p.computers },
  ]);
  const vm = merged.find((m) => m.name.toUpperCase() === "SRV-FILE");
  assert.equal(vm.smbios_uuid, "bbbbbbbb-2222-2222-2222-bbbbbbbbbbbb");
  assert.equal(vm.ad_object_guid, "cccccccc-2222-2222-2222-cccccccccccc");
});

// --- Und der Abnahmetest über die ganze Kette -----------------------------------------------

test("Zweitlauf findet das umbenannte Gerät wieder, statt es neu anzulegen", () => {
  const ersterLauf = parseWindowsExport(collectorExport()).server;

  // So steht es nach dem ersten Import in der Datenbank.
  const bestand = [{ id: 1, ...ersterLauf, name: "DC01", ip_adresse: "10.0.1.10", bemerkungen: "" }];

  // Zweiter Lauf, nachdem der Server umbenannt und die Netzwerkkarte getauscht wurde.
  const zweiterLauf = parseWindowsExport(
    collectorExport({
      server: {
        hostname: "DC-KUNDE-01",
        domain: "kunde.local",
        os: "Microsoft Windows Server 2022 Standard 21H2",
        ipAddresses: ["10.0.1.11"],
        macAddresses: ["FF:FF:FF:FF:FF:FF"],
        manufacturer: "Dell Inc.",
        model: "PowerEdge R450",
        serialNumber: "SRV12345",
        roles: [],
        deviceType: "Domain Controller",
        machineGuid: "aaaaaaaa-1111-1111-1111-aaaaaaaaaaaa",
        smbiosUuid: "4C4C4544-0052-3410-8054-B7C04F503332",
        adObjectGuid: "dddddddd-1111-1111-1111-dddddddddddd",
      },
    })
  ).server;

  const treffer = dm.matchExisting(zweiterLauf, bestand);
  assert.ok(treffer, "ohne Identität wäre hier ein zweites Gerät entstanden");
  assert.equal(treffer.row.id, 1);
  assert.equal(treffer.reason, "machine_guid");
});

test("die Identitätsfelder in windows-import.js und device-match.js sind dieselben", () => {
  // Beide Module führen die Liste getrennt (der Parser soll nicht vom Abgleichmodul abhängen).
  // Dieser Test hält sie zusammen, damit ein neues Feld nicht auf halbem Weg verloren geht.
  const p = parseWindowsExport(collectorExport());
  for (const feld of dm.IDENTITY_FIELDS) {
    assert.ok(feld in p.server, `${feld} fehlt im geparsten Export`);
  }
});
