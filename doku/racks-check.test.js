"use strict";
// Schrank vor Ort prüfen (2026-12-24): Zählung und Texte (public/racks-check.js), Liste und Statuszeile (racks-check-ui.js) in der
// Browser-Attrappe. Routen: rack-check-db.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("./public/racks-check.js");
const { net } = require("./test/rack-net.js");
const { sample, open } = require("./test/rack-sample.js");

const small = () => net({
  racks: [{ id: 1, name: "Haupt" }, { id: 2, name: "Etage" }],
  devices: { SW: ["switch", 4, 0, 1], PF: ["patchpanel", 4], FAR: ["switch", 4] },
  cables: ["SW:1-PF:1", "SW:2-FAR:1"], outlets: { "PF:1": ["1.01", "Büro"], "PF:2": ["1.02", ""] }, labels: { "SW:3": "Drucker" }, more: { FAR: { rack_id: 2 } },
});

test("Zählen: nur Anschlüsse, die es gibt; der Satz nennt, was stimmt, abweicht und fehlt", () => {
  const n = C.countResults({ 1: { r: "ok" }, 2: { r: "abw" }, 99: { r: "ok" } }, [1, 2, 3]);
  assert.deepEqual(n, { total: 3, ok: 1, issues: 1, done: 2 });
  assert.equal(C.countText(n), "1 Anschluss stimmt, 1 Abweichung, 1 nicht geprüft");
  assert.equal(C.countText({ total: 2, ok: 2, issues: 0, done: 2 }), "2 Anschlüsse stimmen, keine Abweichung");
  assert.deepEqual(C.countResults(null, [1]), { total: 1, ok: 0, issues: 0, done: 0 });
});

test("Was laut Doku da ist: Gegenstelle zuerst, dann was man am Kabel sieht, dann der Rest", () => {
  const n = small();
  Object.assign(n.g.connByPort.get(n.port("SW:1")), { cable_color: "blau", length_cm: 50, vlan: 20 });
  assert.equal(C.expected(n.g, n.port("SW:1")), "→ PF/1 · Blau · 50 cm · VLAN 20");
  assert.equal(C.expected(n.g, n.port("PF:1")), "→ SW/1 · Blau · 50 cm · VLAN 20 · hinten Dose 1.01, Büro");
  assert.equal(C.expected(n.g, n.port("SW:2")), "→ FAR/1 (Etage)", "anderer Schrank mit Namen");
  assert.equal(C.expected(n.g, n.port("SW:3")), "frei · „Drucker“");
  assert.equal(C.expected(n.g, n.port("PF:2")), "frei · hinten Dose 1.02");
  Object.assign(n.dev("SW").ports[3], { mark: "reserviert", mark_note: "Kamera" });
  assert.equal(C.expected(n.g, n.port("SW:4")), "frei, reserviert: Kamera");
  assert.equal(C.expected(n.g, 9999), "");
});

test("Abweichungen: nach Gerät und Anschluss; verschwundene Anschlüsse bleiben mit ihrer Notiz am Ende", () => {
  const n = small();
  const list = C.issues(n.g, { [n.port("SW:2")]: { r: "abw", note: "geht woanders hin", by: "anna" }, [n.port("PF:1")]: { r: "abw" }, [n.port("SW:1")]: { r: "ok" }, 9999: { r: "abw", note: "weg", name: "SW alt Port 5" }, 9998: { r: "abw" } });
  assert.deepEqual(list.map((x) => [x.device, x.port, x.note, x.gone]), [["PF", "Port 1", "", false], ["SW", "Port 2", "geht woanders hin", false], ["", "Anschluss", "", true], ["SW alt Port 5", "", "weg", true]], "ein getauschtes Gerät steht mit dem Namen von damals da");
  assert.notDeepEqual(C.suggestions(true), C.suggestions(false));
});

// Prüf-Modus am Beispielschrank; `answers(s)` liefert die schon gegebenen Antworten.
function checking(answers = () => ({}), opts) {
  const s = sample();
  const ui = open(s, opts);
  ui.run("rackCheck.on = true; rackCheck.check = { id: 1, results: __r }", { __r: answers(s) });
  return { s, ui, list: (deviceId = null) => ui.run("rackCheck.deviceId = __d; rackCheckListHtml(__ws)", { __d: deviceId, __ws: s.one }) };
}

test("Liste: erst die Geräte mit Stand, dann die Anschlüsse mit zwei Antworten; „Rest stimmt“ zählt, was fehlt", () => {
  const { s, list } = checking((x) => ({ [x.pf.ports[0].id]: { r: "ok" }, [x.pf.ports[1].id]: { r: "abw", note: "Kabel fehlt" }, 999999: { r: "ok" } }));
  const devices = list();
  assert.match(devices, /<strong>2 von \d+<\/strong> Anschlüssen geprüft · <span class="check-issues">! 1 Abweichung</, "ein Anschluss, den es hier nicht gibt, zählt nicht");
  assert.match(devices, new RegExp(`data-check-device="${s.pf.id}"[\\s\\S]*?Patchfeld A[\\s\\S]*?! 1[\\s\\S]*?2/${s.pf.ports.length}`));
  const ports = list(s.pf.id);
  assert.match(ports, /data-check-rest>Rest stimmt \(22\)</);
  assert.match(ports, /aria-pressed="true" aria-label="Port 1: Stimmt"/);
  assert.match(ports, /aria-pressed="true" aria-label="Port 2: Weicht ab …"/);
  assert.match(ports, /✕ weicht ab: Kabel fehlt/);
  assert.match(ports, /→ Switch links\/5/);
  assert.match(checking().list(s.pf.id + 1000), /patch-m-h[^>]*>Geräte</, "unbekanntes Gerät: zurück zur Geräteliste");
});

test("Kopf und Leiste am Schrank: zuletzt geprüft mit offenen Abweichungen, laufende Prüfung zum Fortsetzen", () => {
  const ui = open(sample());
  ui.run("meState.user = 'anna@firma.test'");
  const at = "2026-12-20T09:00:00Z";
  const status = (last) => ui.run("rackCheck.on = false; rackCheck.summary = { open: null, last: __l }; rackCheckStatusHtml()", { __l: last });
  assert.match(status({ finished_at: at, finished_by: "anna@firma.test", issues: 0 }), /vor Ort geprüft 20\.12\.2026 von dir<\/span>$/);
  assert.match(status({ finished_at: at, finished_by: "ben@firma.test", issues: 2 }), /von ben · <button[^>]*id="rack-check-issues">! 2 Abweichungen offen/);
  assert.equal(ui.run("rackCheck.summary = null; rackCheckStatusHtml()"), "", "nie geprüft: der Kopf sagt nichts");
  const running = { open: { id: 1, done: 3, total: 8, issues: 1, started_by: "ben@firma.test", started_at: at }, last: null };
  const bar = ui.run("rackCheck.summary = __s; rackCheckBarHtml([1])", { __s: running });
  assert.match(bar, /3 von 8 Anschlüssen geprüft, 1 Abweichung/);
  assert.match(bar, /href="#\/schrank\/1\?modus=pruefen">Weiter prüfen/);
  assert.equal(ui.run("rackCheckBarHtml([1, 2])"), "", "nebeneinander wird nicht geprüft");
  const read = open(sample(), { canWrite: false });
  assert.equal(read.run("rackCheck.summary = __s; rackCheckBarHtml([1])", { __s: running }), "");
});

test("Trunk: Prüfliste und Umsteckliste nennen ihn wie die Kabelübersicht, nicht als „VLAN 1“", () => {
  const s = sample();
  Object.assign(s.connections[1], { trunk: true, vlan: 1, tagged_vlans: "10,20" });
  const g = require("./public/racks-patch.js").buildGraph(s.graph);
  assert.match(C.expected(g, s.sw.ports[23].id), /Trunk · nativ 1 · getaggt 10,20/);
  assert.match(require("./public/racks-swap.js").itemsOf(g, g.devices.get(s.sw.id)).find((it) => it.conn.id === 2).facts, /^Uplink · Trunk · nativ 1 · getaggt 10,20$/);
});

test("Bei der Prüfung gibt es keinen 3D-Reiter, und ein Kabel anklicken wählt nichts aus", () => {
  const { s, ui } = checking();
  assert.match(ui.run("rackSideSwitchHtml(__d, 'front', false)", { __d: s.one.devices }), /data-rack-side="3d"/);
  assert.doesNotMatch(ui.run("rackSideSwitchHtml(__d, 'front', false, { no3d: true })", { __d: s.one.devices }), /data-rack-side="3d"/);
  ui.run("rackSelectedCableId = null; rackSelectCable(1)");
  assert.equal(ui.run("rackSelectedCableId"), null);
});

test("Im Prüf-Modus steht die Liste an der Stelle der Kabelübersicht, die Adresse behält den Modus beim Seitenwechsel", () => {
  const { s, ui } = checking();
  const html = ui.run("rackWorkHtml(__ws)", { __ws: s.one });
  assert.match(html, /is-checking/);
  assert.match(html, /aria-label="Prüfung vor Ort"/);
  assert.doesNotMatch(html, /Kabelübersicht/);
  assert.equal(ui.run("patchViewHash('rack', 3, 'rear', false)"), "#/schrank/3?seite=hinten&modus=pruefen");
  assert.equal(ui.run("rackCheck.on = false; patchViewHash('rack', 3, 'rear', false)"), "#/schrank/3?seite=hinten");
});
