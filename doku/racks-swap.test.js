"use strict";
// Gerät tauschen (2026-12-24, public/racks-swap.js): Anschlüsse des neuen Geräts, Vorschlag für die Zuordnung, Prüfung und
// Umsteckliste. Routen: rack-swap-db.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("./public/racks-swap.js");
const L = require("./public/racks-library.js");
const M = require("./public/racks-model.js");
const { net } = require("./test/rack-net.js");

const plan = (body) => S.plannedDevice({ name: "NEU", type: "switch", ...body });
// Vorschlag lesbar: { "Port am alten": "Port am neuen" | "offen" | "weg" }
const shown = (g, old, neu, map) => Object.fromEntries(S.check(g, old, neu, S.itemsOf(g, old), map).map((x) => [M.portDisplay(x.item.port, old), x.state === "ok" || x.state === "hinweis" ? M.portDisplay(x.to, neu) : x.state]));
const proposal = (n, name, neu) => {
  const old = n.dev(name);
  return shown(n.g, old, neu, S.suggest(n.g, old, neu));
};

const office = () => net({
  devices: { SW: ["switch", 24, 2, 1], PF: ["patchpanel", 24], CORE: ["switch", 8, 4], PDU: ["other", 0, 0, 8] },
  cables: ["SW:1-PF:1", "SW:7-PF:7", "SW:24-PF:24", "SW:25-CORE:9||uplink", "SW:S1-PDU:S1"],
  labels: { "SW:7": "Drucker", "SW:9": "frei für Gäste" },
});

test("Anschlüsse des neuen Geräts wie der Server sie anlegt: RJ45, SFP, Strom, Sonderanschlüsse ab 1001", () => {
  const d = plan({ port_count: 2, sfp_port_count: 1, power_port_count: 1 });
  assert.deepEqual(d.ports.map((p) => [p.port_number, p.kind]), [[1, "rj45"], [2, "rj45"], [3, "sfp"], [4, "power"]]);
  assert.ok(d.ports.every((p) => p.id < 0), "nie mit einer echten Kennung zu verwechseln");
  assert.equal(M.portDisplay(d.ports[2], d), "SFP 1");
  const m = L.findModel("fritzbox-7690");
  const fb = S.plannedDevice({ name: "FB", type: "router", library_model: m.id, ...L.modelCounts(m) });
  assert.deepEqual(fb.ports.filter((p) => p.port_number >= L.EXTRA_BASE).map((p) => p.label), L.extraPorts(m).map((e) => e.label));
  assert.ok(fb.ports.some((p) => /LAN/.test(M.portDisplay(p, fb))));
  assert.deepEqual(S.plannedDevice(undefined).ports, []);
});

test("Was am alten Gerät hängt: Kabel mit Gegenstelle, eigene Beschriftung, Reservierung – sonst nichts", () => {
  const n = office();
  Object.assign(n.dev("SW").ports[9], { mark: "reserviert", mark_note: "Kamera" });
  Object.assign(n.dev("SW").ports[10], { mark: "defekt", mark_note: "tot" });
  const items = S.itemsOf(n.g, n.dev("SW"));
  assert.deepEqual(items.map((it) => [it.port.port_number, it.peer, it.label, it.reserved, it.busy]), [
    [1, "PF/1", "", "", true], [7, "PF/7", "Drucker", "", true], [9, "", "frei für Gäste", "", false], [10, "", "", "Kamera", false],
    [24, "PF/24", "", "", true], [25, "CORE/SFP 1", "", "", true], [27, "PDU/Strom 1", "", "", true],
  ], "ein defekter Anschluss bleibt am alten Gerät");
  // Der Name aus dem Modell ist keine eigene Beschriftung.
  const m = L.findModel("fritzbox-7690");
  const d = S.plannedDevice({ type: "router", library_model: m.id, ...L.modelCounts(m) });
  assert.equal(S.ownLabel(d.ports[0], d), "");
  assert.equal(S.ownLabel({ ...d.ports[0], label: "Büro" }, d), "Büro");
});

test("Vorschlag: gleiche Nummer, SFP auf SFP, Strom auf Strom; auch wenn das neue mehr Anschlüsse hat", () => {
  const n = office();
  const same = { "Port 1": "Port 1", "Port 7": "Port 7", "Port 9": "Port 9", "Port 24": "Port 24", "SFP 1": "SFP 1", "Strom 1": "Strom 1" };
  assert.deepEqual(proposal(n, "SW", plan({ port_count: 24, sfp_port_count: 2, power_port_count: 1 })), same);
  assert.deepEqual(proposal(n, "SW", plan({ port_count: 48, sfp_port_count: 4, power_port_count: 2 })), same);
});

test("Kleineres Gerät: was keinen Platz hat, bleibt offen; „Rest auffüllen“ setzt es auf freie gleicher Art; bloße Beschriftung entfällt", () => {
  const n = office();
  const old = n.dev("SW");
  const neu = plan({ port_count: 8, sfp_port_count: 0, power_port_count: 1 });
  const map = S.suggest(n.g, old, neu);
  assert.deepEqual(shown(n.g, old, neu, map), { "Port 1": "Port 1", "Port 7": "Port 7", "Port 9": "weg", "Port 24": "offen", "SFP 1": "offen", "Strom 1": "Strom 1" });
  const items = S.itemsOf(n.g, old);
  const filled = S.fillRest(n.g, neu, items, map);
  assert.deepEqual(shown(n.g, old, neu, filled), { "Port 1": "Port 1", "Port 7": "Port 7", "Port 9": "weg", "Port 24": "Port 2", "SFP 1": "offen", "Strom 1": "Strom 1" }, "ein SFP-Kabel kommt nicht von selbst auf Kupfer");
  assert.equal(map.get(n.port("SW:24")), null, "die Vorlage bleibt unverändert");
  const sum = S.summary(S.check(n.g, old, neu, items, filled));
  assert.deepEqual(sum, { moved: 4, texts: 0, open: 1, bad: 0, warn: 0, dropped: 0 });
});

test("Gleicher Name am Gerät geht vor gleicher Nummer: LAN 1 bleibt LAN 1, WAN findet WAN 1", () => {
  const m = L.findModel("fritzbox-7690");
  const n = net({ devices: { FB: ["router", 5], SW: ["switch", 8] }, cables: [] });
  const old = S.plannedDevice({ name: "FB alt", type: "router", library_model: m.id, ...L.modelCounts(m) });
  old.ports.forEach((p, i) => (p.id = 1000 + i));
  const wan = old.ports.find((p) => /WAN/.test(M.portDisplay(p, old))) || old.ports[old.port_count - 1];
  const g = n.g;
  g.devices.set(old.id, old);
  for (const p of old.ports) g.ports.set(p.id, { port: p, device: old });
  g.connByPort.set(wan.id, { id: 1, port_a_id: wan.id, port_b_id: n.port("SW:1"), purpose: "" });
  // Neues Modell mit denselben Namen in anderer Reihenfolge
  const neu = S.plannedDevice({ name: "FB neu", type: "router", library_model: m.id, ...L.modelCounts(m) });
  const name = M.portDisplay(wan, old);
  assert.equal(proposalOf(g, old, neu)[name], name);
  function proposalOf(graph, a, b) { return shown(graph, a, b, S.suggest(graph, a, b)); }
});

test("Prüfen: doppelt, fehlend, Strom an Daten, Kupfer an SFP mit Hinweis, belegt am schon eingebauten Gerät", () => {
  const n = office();
  const old = n.dev("SW");
  const neu = plan({ port_count: 24, sfp_port_count: 2, power_port_count: 2 });
  const items = S.itemsOf(n.g, old);
  const base = S.suggest(n.g, old, neu, items);
  const state = (ref, to) => {
    const map = new Map(base).set(n.port(ref), to);
    return S.check(n.g, old, neu, items, map).find((x) => x.item.portId === n.port(ref));
  };
  assert.deepEqual([state("SW:1", 7).state, state("SW:1", 7).text], ["fehler", "Doppelt vergeben."]);
  assert.equal(state("SW:1", 99).state, "fehler");
  assert.match(state("SW:1", 28).text, /Strom lässt sich nur mit Strom/);
  assert.deepEqual([state("SW:1", 26).state, /RJ45-SFP-Modul/.test(state("SW:1", 26).text)], ["hinweis", true]);
  assert.equal(state("SW:1", null).state, "offen");
  assert.equal(state("SW:1", S.DROP).state, "weg");
});

test("Neues Gerät steckt schon im Schrank: belegte und defekte Anschlüsse sind tabu, das Kabel zwischen beiden entfällt", () => {
  const n = net({
    devices: { ALT: ["switch", 8], NEU: ["switch", 8], PF: ["patchpanel", 8] },
    cables: ["ALT:1-PF:1", "ALT:2-PF:2", "ALT:8-NEU:8", "NEU:1-PF:5"],
  });
  n.dev("NEU").ports[1].mark = "defekt";
  const [old, neu] = [n.dev("ALT"), n.dev("NEU")];
  assert.deepEqual([...S.takenPorts(n.g, neu)].sort(), [1, 2, 8]);
  const map = S.suggest(n.g, old, neu);
  assert.deepEqual(shown(n.g, old, neu, map), { "Port 1": "offen", "Port 2": "offen", "Port 8": "weg" });
  const items = S.itemsOf(n.g, old);
  assert.deepEqual(shown(n.g, old, neu, S.fillRest(n.g, neu, items, map)), { "Port 1": "Port 3", "Port 2": "Port 4", "Port 8": "weg" });
  assert.match(S.check(n.g, old, neu, items, map)[2].text, /altes und neues Gerät/);
  assert.equal(S.check(n.g, old, neu, items, new Map(map).set(n.port("ALT:8"), 5))[2].state, "fehler");
});

test("Schon eingebautes Gerät mit Strom: das Netzkabel des alten bleibt übrig; ohne Strom oder mit freiem Netzteil zieht es um", () => {
  const site = (cables, power = 1) => net({ devices: { SW: ["switch", 8, 0, 1], NEU: ["switch", 8, 0, power], PF: ["patchpanel", 8], PDU: ["other", 0, 0, 8] }, cables: ["SW:1-PF:1", "SW:S1-PDU:S1", ...cables] });
  const n = site(["NEU:S1-PDU:S2"]);
  assert.deepEqual(proposal(n, "SW", n.dev("NEU")), { "Port 1": "Port 1", "Strom 1": "weg" });
  const old = n.dev("SW");
  const items = S.itemsOf(n.g, old);
  assert.match(S.check(n.g, old, n.dev("NEU"), items, S.suggest(n.g, old, n.dev("NEU"))).find((x) => x.state === "weg").text, /hat schon Strom/);
  const bare = site([]);
  assert.equal(proposal(bare, "SW", bare.dev("NEU"))["Strom 1"], "Strom 1");
  // Gar kein Stromanschluss am neuen: das bleibt offen, statt still zu entfallen.
  const none = site([], 0);
  assert.equal(proposal(none, "SW", none.dev("NEU"))["Strom 1"], "offen");
});

test("Patchfeld: Kabel vorn und Dose hinten wandern zusammen; auf ein Gerät, das kein Patchfeld ist, kommt keine Dose", () => {
  const n = net({ devices: { PF: ["patchpanel", 12], SW: ["switch", 12] }, cables: ["PF:1-SW:1"], outlets: { "PF:1": ["2.01", "Büro"], "PF:2": ["2.02", "Büro"] } });
  const old = n.dev("PF");
  const neu = plan({ type: "patchpanel", port_count: 24 });
  const checked = S.check(n.g, old, neu, S.itemsOf(n.g, old), S.suggest(n.g, old, neu));
  assert.deepEqual(checked.map((x) => [x.item.rear.text, x.to.port_number, x.state]), [["Dose 2.01, Büro", 1, "ok"], ["Dose 2.02, Büro", 2, "ok"]]);
  const wrong = S.check(n.g, old, plan({ port_count: 24 }), S.itemsOf(n.g, old), S.suggest(n.g, old, plan({ port_count: 24 })));
  assert.match(wrong[0].text, /braucht wieder ein Patchfeld/);
});

test("Reservierte Anschlüsse am schon eingebauten Gerät: nie vorgeschlagen; wer einen wählt, erfährt es – Reservierung auf Reservierung geht nicht", () => {
  const n = net({ devices: { ALT: ["switch", 4], NEU: ["switch", 4], PF: ["patchpanel", 4] }, cables: ["ALT:1-PF:1"] });
  Object.assign(n.dev("NEU").ports[0], { mark: "reserviert", mark_note: "Kamera" });
  Object.assign(n.dev("ALT").ports[1], { mark: "reserviert", mark_note: "Drucker" });
  const [old, neu] = [n.dev("ALT"), n.dev("NEU")];
  const items = S.itemsOf(n.g, old);
  const map = S.suggest(n.g, old, neu);
  assert.deepEqual(shown(n.g, old, neu, map), { "Port 1": "offen", "Port 2": "Port 2" });
  assert.deepEqual(shown(n.g, old, neu, S.fillRest(n.g, neu, items, map)), { "Port 1": "Port 3", "Port 2": "Port 2" });
  const to = (port, nr) => S.check(n.g, old, neu, items, new Map(map).set(n.port(port), nr)).find((x) => x.item.portId === n.port(port));
  assert.deepEqual([to("ALT:1", 1).state, to("ALT:1", 1).text], ["hinweis", "Port 1 ist reserviert: Kamera – mit dem Tausch ist die Reservierung eingelöst."]);
  assert.deepEqual([to("ALT:2", 1).state, to("ALT:2", 1).text], ["fehler", "Port 1 ist am neuen Gerät schon für etwas anderes reserviert."]);
  // Ein Gerät, das es noch nicht gibt, hat nichts reserviert.
  assert.equal(S.heldPorts(plan({ port_count: 4 })).size, 0);
});

test("Strecke zwischen altem und neuem Patchfeld: entfällt; steckt vorn noch ein Kabel, entscheidet ein Mensch", () => {
  const n = net({ devices: { PF1: ["patchpanel", 4], PF2: ["patchpanel", 4], SW: ["switch", 4] }, cables: ["PF1:2-SW:2"], trunks: ["PF1:1-PF2:1", "PF1:2-PF2:2"] });
  const [old, neu] = [n.dev("PF1"), n.dev("PF2")];
  const map = S.suggest(n.g, old, neu);
  assert.deepEqual(shown(n.g, old, neu, map), { "Port 1": "weg", "Port 2": "offen" });
  const items = S.itemsOf(n.g, old);
  assert.match(S.check(n.g, old, neu, items, map)[1].text, /Strecke zum neuen Patchfeld: erst lösen/);
  assert.equal(S.fillRest(n.g, neu, items, map).get(n.port("PF1:2")), null, "„Rest auffüllen“ rät hier nicht");
  assert.match(S.check(n.g, old, neu, items, new Map(map).set(n.port("PF1:2"), 4))[1].text, /Die Strecke hinten verbindet altes und neues Gerät/);
});

test("Ohne gültige Zuordnung: neu gesteckt, beim Zuordnen noch frei, „nicht übernehmen“ für ein anderes Kabel", () => {
  const n = office();
  const items = S.itemsOf(n.g, n.dev("SW"));
  const sig = new Map(items.map((it) => [it.portId, it.sig]));
  const map = new Map(items.map((it) => [it.portId, it.busy ? S.DROP : 9]));
  const nrs = (m, s) => S.unplaced(items, m, s).map((it) => it.port.port_number);
  assert.deepEqual(nrs(map, sig), []);
  assert.deepEqual(nrs(map, new Map(sig).set(n.port("SW:1"), "k999")), [1], "ein anderes Kabel ginge sonst still in den Papierkorb");
  assert.deepEqual(nrs(new Map(map).set(n.port("SW:1"), 3), new Map(sig).set(n.port("SW:1"), "k999")), [], "mit Platz zieht auch das andere um");
  assert.deepEqual(nrs(new Map(map).set(n.port("SW:7"), 7), new Map(sig).set(n.port("SW:7"), "")), [7], "war beim Zuordnen noch frei");
  const without = new Map(map);
  without.delete(n.port("SW:24"));
  assert.deepEqual([nrs(without, sig), nrs(without, null), nrs(map, null)], [[24], [24], []]);
  without.delete(n.port("SW:9"));
  assert.deepEqual([nrs(without, sig), nrs(without, null)], [[9, 24], [24]], "auch eine neue Beschriftung, wenn der Aufrufer seinen Stand nennt");
});

test("Umsteckliste: ein Schritt je Kabel, mit Gegenstelle und Merkmalen; Haken bleiben, solange das Ziel gleich ist", () => {
  const n = office();
  Object.assign(n.g.connByPort.get(n.port("SW:7")), { cable_color: "blau", length_cm: 150, vlan: 20 });
  const old = n.dev("SW");
  const neu = plan({ port_count: 48, sfp_port_count: 4, power_port_count: 1 });
  const items = S.itemsOf(n.g, old);
  const map = S.suggest(n.g, old, neu, items).set(n.port("SW:1"), S.DROP);
  const steps = S.stepsOf(n.g, old, neu, S.check(n.g, old, neu, items, map));
  assert.equal(steps.length, 5, "die bloße Beschriftung an Port 9 ist kein Schritt");
  assert.deepEqual(steps[1], { port_id: n.port("SW:7"), to: 7, from: "Port 7", dest: "Port 7", peer: "PF, Port 7", peer_rack: "", rear: "", facts: "Blau · VLAN 20 · 1,5 m", power: false, sig: "k2" });
  assert.deepEqual([steps[0].to, steps[0].dest], [null, ""], "nicht übernommen: nur abziehen");
  const done = steps.map((s, i) => (i < 2 ? { ...s, done_by: "anna", done_at: "2026-12-24T10:00:00Z" } : s));
  const moved = new Map(map).set(n.port("SW:7"), 8);
  const again = S.stepsOf(n.g, old, neu, S.check(n.g, old, neu, items, moved), done);
  assert.deepEqual(again.map((s) => !!s.done_at), [true, false, false, false, false], "neues Ziel: der Haken gilt nicht mehr");
  const other = S.stepsOf(n.g, old, neu, S.check(n.g, old, neu, items, map), done.map((s, i) => (i === 1 ? { ...s, sig: "k99" } : s)));
  assert.deepEqual(other.map((s) => !!s.done_at), [true, false, false, false, false], "anderes Kabel: ebenso");
});

test("Gegenseite inzwischen umgesteckt oder anders beschriftet: die Liste nennt, was heute gilt – ein anderes Kabel bleibt, wie geplant", () => {
  const n = office();
  const old = n.dev("SW");
  const neu = plan({ port_count: 24, sfp_port_count: 2, power_port_count: 1 });
  const items = S.itemsOf(n.g, old);
  const steps = S.stepsOf(n.g, old, neu, S.check(n.g, old, neu, items, S.suggest(n.g, old, neu, items))).map((s, i) => (i ? s : { ...s, done_at: "2026-12-24T10:00:00Z" }));
  const c = n.g.connByPort.get(n.port("SW:1"));
  Object.assign(c, { port_b_id: n.port("PF:9"), note: "neu gelegt" });
  n.g.connByPort.set(n.port("SW:7"), { id: 90, port_a_id: n.port("SW:7"), port_b_id: n.port("PF:12"), purpose: "" });
  const fresh = S.freshSteps(n.g, old, steps);
  assert.deepEqual([fresh[0].peer, fresh[0].facts, fresh[0].dest, !!fresh[0].done_at], ["PF, Port 9", "neu gelegt", "Port 1", true]);
  assert.equal(fresh[1].peer, "PF, Port 7", "dafür gibt es den Hinweis „jetzt anders belegt“");
});

test("Seit der Vorbereitung geändert: neue und verschwundene Kabel werden genannt", () => {
  const n = office();
  const old = n.dev("SW");
  const neu = plan({ port_count: 24, sfp_port_count: 2, power_port_count: 1 });
  const items = S.itemsOf(n.g, old);
  const steps = S.stepsOf(n.g, old, neu, S.check(n.g, old, neu, items, S.suggest(n.g, old, neu, items)));
  const known = [{ port_id: n.port("SW:9"), to: 9 }];
  assert.deepEqual(S.planDrift(n.g, old, steps, known), { noted: [], added: [], changed: [], removed: [] });
  const c = { id: 77, port_a_id: n.port("SW:3"), port_b_id: n.port("PF:3"), purpose: "" };
  n.g.connByPort.set(c.port_a_id, c).set(c.port_b_id, c);
  n.g.connByPort.delete(n.port("SW:1"));
  n.g.connByPort.set(n.port("SW:7"), { id: 78, port_a_id: n.port("SW:7"), port_b_id: n.port("PF:9"), purpose: "" });
  assert.deepEqual(S.planDrift(n.g, old, steps), { noted: ["Port 9"], added: ["Port 3"], changed: ["Port 7"], removed: ["Port 1"] });
  assert.deepEqual(S.planDrift(n.g, old, steps, [{ port_id: n.port("SW:9"), to: 9 }]).noted, [], "beim Vorbereiten schon bekannt");
});
