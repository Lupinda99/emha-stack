"use strict";
// Abgleich mit dem Switch (2026-12-24, public/racks-portstatus.js): Namen der Hersteller auf Portnummern, Vergleich mit den Kabeln.
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./public/racks-portstatus.js");
const { net } = require("./test/rack-net.js");

const dev = (rj45, sfp = 0) => ({ port_count: rj45, sfp_port_count: sfp });
const ifs = (names, up = () => false) => names.map((name, i) => ({ name, adminUp: true, operUp: up(name, i) }));
const range = (n, f, from = 1) => Array.from({ length: n }, (_, i) => f(i + from));
const mapped = (d, names) => {
  const { map, problem } = S.mapInterfaces(d, ifs(names));
  return problem || Object.fromEntries([...map].map(([nr, x]) => [nr, x.name]));
};

test("Schreibweisen der Hersteller: überall kommt die Nummer am Gerät heraus", () => {
  for (const [title, f] of Object.entries({
    "nur Zahlen (Aruba/HP)": (n) => `${n}`, "Cisco": (n) => `GigabitEthernet1/0/${n}`, "Cisco kurz": (n) => `Gi1/0/${n}`, "ArubaOS-CX": (n) => `1/1/${n}`,
    "Netgear/Ubiquiti": (n) => `Slot: 0 Port: ${n} Gigabit - Level`, "HPE OfficeConnect": (n) => `Unit: 1 Slot: 0 Port: ${n} Gigabit - Level`,
    "Zyxel": (n) => `Port ${n}`, "Linux": (n) => `swp${String(n).padStart(2, "0")}`, "MikroTik": (n) => `ether${n}`, "TP-Link": (n) => `gigabitEthernet 1/0/${n}`,
  })) {
    const r = mapped(dev(24), range(24, f));
    assert.equal(typeof r, "object", title);
    assert.equal(r[7], f(7), title);
    assert.equal(Object.keys(r).length, 24, title);
  }
});

test("Was kein Anschluss ist, fällt weg; durchgezählte SFP-Ports folgen auf die Kupferports", () => {
  const names = [...range(28, (n) => `GigabitEthernet1/0/${n}`), "Vlan1", "Vlan10", "Port-channel1", "Null0", "StackPort1", "Loopback0"];
  const r = mapped(dev(24, 4), names);
  assert.equal(Object.keys(r).length, 28);
  assert.equal(r[25], "GigabitEthernet1/0/25", "Port 25 ist in der Doku SFP 1");
  assert.equal(mapped(dev(24), ["Vlan1", "lo", "bridge1"]), "Der Switch meldet keine Anschlüsse.");
});

test("Schnelle Ports mit eigener Zählung landen auf SFP, ab 0 gezählte eine Nummer höher", () => {
  const cisco = mapped(dev(24, 4), [...range(24, (n) => `GigabitEthernet1/0/${n}`), ...range(4, (n) => `TenGigabitEthernet1/1/${n}`)]);
  assert.equal(cisco[25], "TenGigabitEthernet1/1/1");
  assert.equal(cisco[28], "TenGigabitEthernet1/1/4");
  const tik = mapped(dev(24, 2), [...range(24, (n) => `ether${n}`), "sfp-sfpplus1", "sfp-sfpplus2", "bridge"]);
  assert.deepEqual([tik[24], tik[25], tik[26]], ["ether24", "sfp-sfpplus1", "sfp-sfpplus2"]);
  const juniper = mapped(dev(24), range(24, (n) => `ge-0/0/${n}`, 0));
  assert.deepEqual([juniper[1], juniper[24]], ["ge-0/0/0", "ge-0/0/23"]);
});

test("Nicht zu erkennen heißt: sagen statt raten – Stapel, gleiche Namen, fremde Nummern", () => {
  const stack = [...range(24, (n) => `GigabitEthernet1/0/${n}`), ...range(24, (n) => `GigabitEthernet2/0/${n}`)];
  assert.match(mapped(dev(24), stack), /Stapel aus mehreren Geräten/);
  assert.match(mapped(dev(24), range(10, () => "Ethernet Interface")), /lassen sich nicht zuordnen/);
  // Genau so viele wie Anschlüsse: dann zählt die Reihenfolge.
  assert.equal(Object.keys(mapped(dev(8), range(8, () => "Ethernet Interface"))).length, 8);
  assert.match(mapped(dev(8), range(8, (n) => `Port ${n + 100}`)), /passen nicht zu den Anschlüssen/);
  assert.match(mapped(dev(8), []), /keine Anschlüsse/);
});

const site = () => net({ devices: { SW: ["switch", 8, 0, 1], PF: ["patchpanel", 8] }, cables: ["SW:1-PF:1", "SW:2-PF:2", "SW:3-PF:3"] });
const status = (n, over = {}) => ({ device_id: n.id("SW"), ok: true, collected_at: "2026-12-24T08:00:00Z", interfaces: range(8, (i) => ({ name: `${i}`, adminUp: i !== 3, operUp: [1, 5, 6].includes(i) })), ...over });

test("Vergleich: hier frei und dort aktiv zuerst, eingetragen ohne Verbindung getrennt davon, abgeschaltete eigens", () => {
  const n = site();
  n.dev("SW").ports[5].mark = "reserviert";
  const r = S.compare(n.g, n.id("SW"), status(n));
  assert.deepEqual(r.open.map((x) => [x.name, x.mark]), [["5", ""], ["6", "reserviert"]]);
  assert.deepEqual(r.idle.map((x) => x.name), ["2"]);
  assert.deepEqual(r.off.map((x) => x.name), ["3"]);
  assert.deepEqual([r.same, r.known, r.problem], [4, 8, ""], "der Stromanschluss zählt nicht");
  assert.match(S.compare(n.g, n.id("SW"), status(n, { ok: false })).problem, /nicht geantwortet/);
  assert.equal(S.compare(n.g, 999, status(n)), null);
});

test("Ein Anschluss für sich: aktiv, ohne Verbindung, abgeschaltet – oder nichts, wenn der Switch dazu schweigt", () => {
  const n = site();
  const word = (ref, list = [status(n)]) => S.portWord(n.g, n.port(ref), list);
  assert.deepEqual(["SW:1", "SW:2", "SW:3", "SW:S1", "PF:1"].map((x) => word(x)), ["aktiv", "ohne Verbindung", "abgeschaltet", "", ""]);
  assert.equal(word("SW:1", []), "");
});

// --- Oberfläche (racks-portstatus-ui.js) --------------------------------------------------------------------------------------

function screen(list, opts) {
  const { sample, open } = require("./test/rack-sample.js");
  const s = sample();
  const ui = open(s, opts);
  ui.run("rackPortStatuses = __l", { __l: list(s) });
  return { s, ui, fold: () => ui.run("rackPortStatusFoldHtml(__ws)", { __ws: s.one }) };
}
// Switch links: Kabel an 5 und 24. Gemeldet: 5 aktiv, 7 aktiv, 24 ohne Verbindung.
const live = (s) => [{ device_id: s.sw.id, ok: true, collected_at: new Date().toISOString(), interfaces: range(24, (i) => ({ name: `${i}`, adminUp: true, operUp: i === 5 || i === 7 })) }];

test("Falte neben dem Schrank: zählt, was nicht eingetragen ist, und zeigt die Anschlüsse zum Anklicken", () => {
  const { s, fold } = screen(live);
  const html = fold();
  assert.match(html, /Switch-Abgleich <span class="fold-count">! 1 nicht eingetragen</);
  assert.match(html, new RegExp(`! Am Switch aktiv, hier frei</strong>[\\s\\S]*?data-status-port="${s.sw.ports[6].id}"[^>]*>7<`));
  assert.match(html, /gerade ohne Verbindung[\s\S]*?>24</);
  assert.match(html, /22 weitere stimmen überein/);
  assert.doesNotMatch(html, /veraltet/);
  assert.equal(screen(() => []).fold(), "", "ohne Daten keine Falte");
  // Alles eingetragen, aber ein Anschluss ist am Switch abgeschaltet: kein Häkchen.
  const shut = (s) => [{ ...live(s)[0], interfaces: range(24, (i) => ({ name: `${i}`, adminUp: i !== 5, operUp: false })) }];
  assert.match(screen(shut).fold(), /fold-count">! 1 abgeschaltet</);
  assert.match(screen((x) => [{ ...live(x)[0], collected_at: "2020-01-01T00:00:00Z" }]).fold(), /! veraltet, Stand/);
  assert.match(screen((x) => [{ ...live(x)[0], ok: false }]).fold(), /! Der Switch hat zuletzt nicht geantwortet/);
});

test("Hinweis am Anschluss: aktiv ohne Kabel fällt auf, sonst steht der Zustand leise dabei; „Dose anschließen“ nimmt ihn nicht zuerst", () => {
  const { s, ui } = screen(live);
  const tip = (p) => ui.run("rackPortTipHtml(__id)", { __id: p.id });
  assert.match(tip(s.sw.ports[6]), /rack-tip-note">! am Switch aktiv, aber kein Kabel eingetragen/);
  assert.match(tip(s.sw.ports[4]), /class="muted">am Switch aktiv</);
  assert.match(tip(s.sw.ports[23]), /am Switch ohne Verbindung/);
  assert.doesNotMatch(tip(s.pf.ports[0]), /am Switch/);
  assert.equal(ui.run("rackPortInUse(__id)", { __id: s.sw.ports[6].id }), true);
  assert.equal(ui.run("rackPortInUse(__id)", { __id: s.sw.ports[4].id }), false, "dort steckt ja ein eingetragenes Kabel");
});
