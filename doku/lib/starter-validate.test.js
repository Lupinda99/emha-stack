"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateDraft, parseHe } = require("./starter-validate");

const paths = (list) => list.map((e) => e.path);

function base(extra = {}) {
  return { kunde: { name: "Testkunde GmbH" }, ...extra };
}

test("requires company name", () => {
  const r = validateDraft({ kunde: { name: "  " } }, {});
  assert.ok(paths(r.errors).includes("kunde.name"));
  assert.deepEqual(validateDraft(base(), {}).errors, []);
  assert.ok(paths(validateDraft({}, {}).errors).includes("kunde.name"));
});

test("stundenpaket requires hours", () => {
  assert.ok(paths(validateDraft(base({ vertrag: { vertrag: "stundenpaket" } }), {}).errors).includes("vertrag.stunden"));
  assert.deepEqual(validateDraft(base({ vertrag: { vertrag: "stundenpaket", stunden: "10" } }), {}).errors, []);
  assert.deepEqual(validateDraft(base({ vertrag: { vertrag: "managed-basis" } }), {}).errors, []);
});

test("rejects vlan id 0 and 4095 and duplicates", () => {
  const r = validateDraft(base({
    standorte: [{ name: "A" }, { name: "B" }],
    netzwerk: [
      { standortIndex: 0, vlans: [{ vlan_id: "0" }, { vlan_id: "10" }] },
      { standortIndex: 1, vlans: [{ vlan_id: "4095" }, { vlan_id: "10" }] },
    ],
  }), {});
  const p = paths(r.errors);
  assert.ok(p.includes("netzwerk.0.vlans.0.vlan_id"));
  assert.ok(p.includes("netzwerk.1.vlans.0.vlan_id"));
  assert.ok(p.includes("netzwerk.1.vlans.1.vlan_id"), "zweites VLAN 10 beim selben Kunden");
  assert.ok(!p.includes("netzwerk.0.vlans.1.vlan_id"));
});

test("parseHe handles 10–14, 10-14, 7", () => {
  assert.deepEqual(parseHe("10–14"), { position_u: 10, height_u: 5 });
  assert.deepEqual(parseHe("10-14"), { position_u: 10, height_u: 5 });
  assert.deepEqual(parseHe(" 10 – 14 "), { position_u: 10, height_u: 5 });
  assert.deepEqual(parseHe("10−14"), { position_u: 10, height_u: 5 }, "Minuszeichen aus Excel");
  assert.deepEqual(parseHe("10‒14"), { position_u: 10, height_u: 5 }, "Ziffernstrich");
  assert.deepEqual(parseHe("7"), { position_u: 7, height_u: 1 });
  assert.deepEqual(parseHe(7), { position_u: 7, height_u: 1 });
  assert.equal(parseHe("14-10"), null);
  assert.equal(parseHe("0"), null);
  assert.equal(parseHe("abc"), null);
  assert.equal(parseHe(""), null);
});

test("rejects he outside rack height", () => {
  const r = validateDraft(base({
    standorte: [{ name: "Hauptsitz" }],
    schraenke: [{ name: "Schrank", standortIndex: 0, height_u: "12" }],
    geraete: [{ name: "SRV01", typ: "server", schrankIndex: 0, he: "10–14" }],
  }), {});
  assert.ok(paths(r.errors).includes("geraete.0.he"));
});

test("rejects overlapping he in same rack", () => {
  const r = validateDraft(base({
    standorte: [{ name: "Hauptsitz" }],
    schraenke: [{ name: "A", standortIndex: 0, height_u: 24 }, { name: "B", standortIndex: 0, height_u: 24 }],
    geraete: [
      { name: "SRV01", typ: "server", schrankIndex: 0, he: "10–14" },
      { name: "SW01", typ: "switch", schrankIndex: 0, he: "14" },
      { name: "SW02", typ: "switch", schrankIndex: 1, he: "14" },
    ],
  }), {});
  const p = paths(r.errors);
  assert.ok(p.includes("geraete.1.he"));
  assert.ok(!p.includes("geraete.2.he"), "anderer Schrank überschneidet sich nicht");
  assert.ok(!p.includes("geraete.0.he"));
});

test("warns on duplicate ip", () => {
  const r = validateDraft(base({
    geraete: [{ name: "A", typ: "server", ip: "192.168.10.5" }, { name: "B", typ: "nas", ip: "192.168.10.5" }],
  }), {});
  assert.deepEqual(r.errors, []);
  assert.ok(paths(r.warnings).includes("geraete.1.ip"));
});

test("warns when wlan vlan is not in the vlan list", () => {
  const r = validateDraft(base({
    standorte: [{ name: "Hauptsitz" }],
    netzwerk: [{ standortIndex: 0, vlans: [{ vlan_id: "10" }], wlans: [{ ssid: "Office", vlan: "10" }, { ssid: "Gast", vlan: "30" }] }],
  }), {});
  assert.deepEqual(r.errors, []);
  assert.deepEqual(paths(r.warnings), ["netzwerk.0.wlans.1.vlan"]);
});

test("rejects malformed network fields and contact email", () => {
  const r = validateDraft(base({
    kontakte: [{ name: "Anna", email: "keine-mail" }],
    standorte: [{ name: "Hauptsitz" }],
    netzwerk: [{ standortIndex: 0, lan: { netz: "192.168.10.5/24", gateway: "999.1.1.1", dns: "dc01.testk.local" }, internet: { oeffentliche_ip: "dynamisch" } }],
    geraete: [{ name: "X", typ: "server", ip: "nicht-ip" }],
  }), {});
  const p = paths(r.errors);
  for (const want of ["kontakte.0.email", "netzwerk.0.lan.netz", "netzwerk.0.lan.gateway", "geraete.0.ip"]) assert.ok(p.includes(want), want);
  assert.ok(!p.includes("netzwerk.0.lan.dns"));
  assert.ok(!p.includes("netzwerk.0.internet.oeffentliche_ip"), "„dynamisch“ heißt: keine feste IP");
});

test("warns when internet details lack a provider", () => {
  const r = validateDraft({
    kunde: { name: "Testkunde GmbH" },
    standorte: [{ name: "Zentrale" }],
    netzwerk: [{ standortIndex: 0, internet: { bandbreite: "250/40" } }],
  }, {});
  assert.ok(paths(r.warnings).includes("netzwerk.0.internet.provider"));
});

test("counts sections", () => {
  const payload = base({
    kunde: { name: "Testkunde GmbH", email: "info@testkunde.example", website: "testkunde.example" },
    kontakte: [{ name: "Anna", email: "a@testkunde.example" }, { name: "Tom" }, {}],
    standorte: [{ name: "Hauptsitz" }],
    netzwerk: [{ standortIndex: 0, vlans: [{ vlan_id: 10 }, { vlan_id: 20 }], wlans: [{ ssid: "Office" }, {}] }],
    // Vorschlagszeile nur mit „Wofür“ zählt nicht (leere Zeilen werden ignoriert).
    zugaenge: [{ wofuer: "Router / Firewall", benutzer: "admin" }, { wofuer: "Domänen-Admin" }, { wofuer: "Microsoft 365 Admin" }],
    schraenke: [{ name: "Serverschrank EG", standortIndex: 0, height_u: 24 }],
    geraete: [{ name: "FW01", typ: "firewall", schrankIndex: 0, he: "22" }, { name: "NAS01", typ: "nas", schrankIndex: "" }],
    vertrag: { monitore: true },
  });
  const secrets = { "zugaenge.2.passwort": "geheim" };
  const r = validateDraft(payload, secrets);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.counts, { kontakte: 2, standorte: 1, vlans: 2, wlans: 1, zugaenge: 2, schraenke: 1, geraete: 2, monitore: 2 });
});
