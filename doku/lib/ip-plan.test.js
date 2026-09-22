// ip-plan.test.js — reine Funktions-Tests ohne DB (node --test), siehe Task-7-Brief.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { buildIpPlan } = require("./ip-plan.js");

test("kein CIDR → ok:false mit Hinweis", () => {
  const r1 = buildIpPlan({ cidr: "", devices: [] });
  assert.equal(r1.ok, false);
  assert.equal(typeof r1.reason, "string");
  assert.ok(r1.reason.length > 0);

  const r2 = buildIpPlan({ cidr: "irgendein Text ohne Netzangabe", devices: [] });
  assert.equal(r2.ok, false);

  // Prefix außerhalb 8–30 zählt ebenfalls als "kein berechenbares Netz".
  const r3 = buildIpPlan({ cidr: "10.30.0.0/31", devices: [] });
  assert.equal(r3.ok, false);
  const r4 = buildIpPlan({ cidr: "10.30.0.0/7", devices: [] });
  assert.equal(r4.ok, false);
});

test("/24 mit 3 Geräten: doppelt (am Gateway) + außerhalb", () => {
  const r = buildIpPlan({
    cidr: "Netz: 10.30.0.0/24 (Hauptstandort)",
    dhcpRange: "",
    gateway: "10.30.0.1",
    dns: "",
    devices: [
      { id: 1, name: "PC1", geraetetyp: "PC", ip_adresse: "10.30.0.1" },
      { id: 2, name: "PC1-Ersatz", geraetetyp: "PC", ip_adresse: "10.30.0.1" },
      { id: 3, name: "Aussenstelle-PC", geraetetyp: "PC", ip_adresse: "10.31.0.5" },
    ],
  });

  assert.equal(r.ok, true);
  assert.equal(r.network, "10.30.0.0");
  assert.equal(r.prefix, 24);
  assert.equal(r.hosts_total, 254);
  assert.equal(r.invalid.length, 0);

  assert.equal(r.entries.length, 3);
  // Numerisch sortiert: 10.30.0.1 (x2), dann 10.31.0.5.
  assert.equal(r.entries[0].ip, "10.30.0.1");
  assert.equal(r.entries[1].ip, "10.30.0.1");
  assert.equal(r.entries[2].ip, "10.31.0.5");

  const dupIds = r.entries.slice(0, 2).map((e) => e.device.id).sort();
  assert.deepEqual(dupIds, [1, 2]);
  assert.ok(r.entries[0].flags.includes("doppelt"));
  assert.ok(r.entries[1].flags.includes("doppelt"));
  assert.ok(r.entries[0].flags.includes("gateway"));
  assert.ok(r.entries[1].flags.includes("gateway"));

  assert.deepEqual(r.entries[2].device, { id: 3, name: "Aussenstelle-PC", geraetetyp: "PC" });
  assert.ok(r.entries[2].flags.includes("ausserhalb"));
  assert.ok(!r.entries[2].flags.includes("doppelt"));

  // Nur 10.30.0.1 zählt als belegte Host-Adresse im Netz — die außerhalb liegende Adresse nicht.
  assert.equal(r.used, 1);
  assert.equal(r.free, 253);
  const freeRangeCount = r.ranges.filter((x) => x.kind === "frei").length; // Anzahl Bereiche, nicht Adressen
  assert.ok(freeRangeCount >= 1);
});

test("DHCP-Bereich wird als eigener Range-Typ ausgewiesen", () => {
  const r = buildIpPlan({
    cidr: "10.30.0.0/24",
    dhcpRange: "10.30.0.100 - 10.30.0.150",
    gateway: "",
    dns: "",
    devices: [],
  });

  assert.equal(r.ok, true);
  assert.equal(r.used, 0);
  assert.equal(r.hosts_total, 254);

  const dhcpRanges = r.ranges.filter((x) => x.kind === "dhcp");
  assert.equal(dhcpRanges.length, 1);
  assert.equal(dhcpRanges[0].from, "10.30.0.100");
  assert.equal(dhcpRanges[0].to, "10.30.0.150");

  const freeRanges = r.ranges.filter((x) => x.kind === "frei");
  assert.equal(freeRanges.length, 2);
  assert.equal(freeRanges[0].from, "10.30.0.1");
  assert.equal(freeRanges[0].to, "10.30.0.99");
  assert.equal(freeRanges[1].from, "10.30.0.151");
  assert.equal(freeRanges[1].to, "10.30.0.254");

  // 254 Host-Adressen insgesamt = 99 frei + 51 dhcp + 104 frei.
  assert.equal(r.free, 203);
});

test("Gerät mit zwei IP-Adressen (Komma-getrennt) erzeugt zwei Einträge", () => {
  const r = buildIpPlan({
    cidr: "10.30.0.0/24",
    devices: [{ id: 5, name: "Multihomed-Server", geraetetyp: "Server", ip_adresse: "10.30.0.6, 10.30.0.5" }],
  });

  assert.equal(r.ok, true);
  assert.equal(r.entries.length, 2);
  // numerisch sortiert trotz umgekehrter Eingabereihenfolge
  assert.equal(r.entries[0].ip, "10.30.0.5");
  assert.equal(r.entries[1].ip, "10.30.0.6");
  assert.equal(r.entries[0].device.id, 5);
  assert.equal(r.entries[1].device.id, 5);
  assert.deepEqual(r.entries[0].flags, []);
  assert.equal(r.used, 2);
});

test("ungültige IP landet in invalid, nicht in entries", () => {
  const r = buildIpPlan({
    cidr: "10.30.0.0/24",
    devices: [
      { id: 9, name: "Kaputte-Adresse", geraetetyp: "PC", ip_adresse: "10.30.0.999" },
      { id: 10, name: "Freitext-Adresse", geraetetyp: "PC", ip_adresse: "unbekannt" },
    ],
  });

  assert.equal(r.ok, true);
  assert.equal(r.entries.length, 0);
  assert.equal(r.invalid.length, 2);
  assert.deepEqual(r.invalid[0], {
    device: { id: 9, name: "Kaputte-Adresse", geraetetyp: "PC" },
    ip_adresse: "10.30.0.999",
  });
  assert.deepEqual(r.invalid[1], {
    device: { id: 10, name: "Freitext-Adresse", geraetetyp: "PC" },
    ip_adresse: "unbekannt",
  });
});

test("Gerät an der DNS-Adresse bekommt das dns-Flag statt einer zweiten Zeile", () => {
  const r = buildIpPlan({
    cidr: "10.30.0.0/24",
    dns: "10.30.0.53",
    devices: [{ id: 20, name: "DNS-Server", geraetetyp: "Server", ip_adresse: "10.30.0.53" }],
  });

  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].device.id, 20);
  assert.ok(r.entries[0].flags.includes("dns"));
});

test("Gateway und DNS ohne Gerät: je eine device:null-Zeile mit dem richtigen Flag", () => {
  const r = buildIpPlan({
    cidr: "10.30.0.0/24",
    gateway: "10.30.0.1",
    dns: "10.30.0.2",
    devices: [],
  });

  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].ip, "10.30.0.1");
  assert.equal(r.entries[0].device, null);
  assert.deepEqual(r.entries[0].flags, ["gateway"]);
  assert.equal(r.entries[1].ip, "10.30.0.2");
  assert.equal(r.entries[1].device, null);
  assert.deepEqual(r.entries[1].flags, ["dns"]);
  assert.equal(r.used, 2);
});

test("Gateway === DNS ohne Gerät: genau EINE Zeile mit beiden Flags, keine zweite", () => {
  const r = buildIpPlan({
    cidr: "10.30.0.0/24",
    gateway: "10.30.0.9",
    dns: "10.30.0.9",
    devices: [],
  });

  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].ip, "10.30.0.9");
  assert.equal(r.entries[0].device, null);
  assert.ok(r.entries[0].flags.includes("gateway"));
  assert.ok(r.entries[0].flags.includes("dns"));
  assert.equal(r.used, 1);
});

test("Gateway auf einer Geräte-Adresse erzeugt keine zusätzliche device:null-Zeile", () => {
  const r = buildIpPlan({
    cidr: "10.30.0.0/24",
    gateway: "10.30.0.1",
    dns: "10.30.0.1",
    devices: [{ id: 30, name: "Router-dokumentiert", geraetetyp: "Router", ip_adresse: "10.30.0.1" }],
  });

  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].device.id, 30);
  assert.ok(r.entries[0].flags.includes("gateway"));
  assert.ok(r.entries[0].flags.includes("dns"));
  assert.equal(r.used, 1);
});

test("/8 bleibt schnell und arithmetisch korrekt (Intervall- statt Adress-für-Adress-Berechnung)", () => {
  const r = buildIpPlan({
    cidr: "10.0.0.0/8",
    devices: [
      { id: 1, name: "Erstes-Geraet", geraetetyp: "PC", ip_adresse: "10.0.0.5" },
      { id: 2, name: "Letztes-Geraet", geraetetyp: "PC", ip_adresse: "10.255.255.250" },
    ],
  });

  assert.equal(r.ok, true);
  assert.equal(r.hosts_total, 16777214); // 2^24 - 2
  assert.equal(r.used, 2);
  assert.equal(r.free, 16777212); // hosts_total - used, da kein DHCP-Bereich konfiguriert ist
  assert.equal(
    r.ranges.reduce((sum, x) => (x.kind === "frei" ? sum + 1 : sum), 0) >= 1,
    true,
  );
  assert.ok(r.ranges.every((x) => x.kind === "frei"));
});
