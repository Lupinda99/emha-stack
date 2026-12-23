"use strict";
// Wie ein Kabel im Verlauf heißt (lib/cable-log.js): mit Anschluss und Schrank. Vorher stand dort nur „B ↔ Switch“ – bei 24 Anschlüssen
// je Patchfeld ließ sich hinterher nicht sagen, was gesteckt oder getrennt wurde.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const C = require("./cable-log");
const text = require("./rmm-overview-text");

function fakeDb(ports, siblings) {
  const calls = [];
  return { calls, async query(sql, params) { calls.push({ sql, params }); return { rows: /JOIN racks/.test(sql) ? ports : siblings }; } };
}

test("describePorts: Anschlussname wie am Gerät (Port, SFP, Strom je Art ab 1), Schrank dabei", async () => {
  const db = fakeDb(
    [
      { id: 7, kind: "rj45", port_number: 7, device_id: 1, device_name: "B", library_model: null, rack_name: "Verteiler 1" },
      { id: 49, kind: "sfp", port_number: 49, device_id: 2, device_name: "Switch", library_model: null, rack_name: "Verteiler 2" },
      { id: 60, kind: "power", port_number: 53, device_id: 2, device_name: "Switch", library_model: null, rack_name: "Verteiler 2" },
    ],
    [{ id: 7, device_id: 1, port_number: 7, kind: "rj45" }, { id: 48, device_id: 2, port_number: 48, kind: "sfp" }, { id: 49, device_id: 2, port_number: 49, kind: "sfp" }, { id: 60, device_id: 2, port_number: 53, kind: "power" }]
  );
  const m = await C.describePorts(db, [7, 49, 60, 7, "x", null]);
  assert.deepEqual(m.get(7), { device: "B", port: "Port 7", rack: "Verteiler 1" });
  assert.deepEqual(m.get(49), { device: "Switch", port: "SFP 2", rack: "Verteiler 2" });
  assert.equal(m.get(60).port, "Strom 1");
  assert.deepEqual(db.calls[0].params, [[7, 49, 60]], "doppelte und ungültige Kennungen fallen weg");
  assert.equal(C.cableName(m.get(7), m.get(49)), "B Port 7 ↔ Switch SFP 2");
  assert.equal(C.cableDetail(m.get(7), m.get(49)), "Schränke Verteiler 1 und Verteiler 2");
  assert.equal(C.cableDetail(m.get(49), m.get(60), "Geändert: VLAN"), "Geändert: VLAN · Schrank Verteiler 2");
  assert.equal((await C.describePorts(db, [])).size, 0);
});

test("fehlt ein Ende (Port inzwischen weg), entsteht trotzdem ein Eintrag", () => {
  assert.equal(C.cableName(undefined, { device: "B", port: "Port 1", rack: "R" }), " ↔ B Port 1");
  assert.equal(C.cablePlace(undefined, undefined), "");
  assert.equal(C.inRack("Verteiler 1", "Geändert: Name"), "Geändert: Name · Schrank Verteiler 1");
  assert.equal(C.inRack("", "x"), "x");
});

test("Verlaufssatz: gesteckt, getrennt, umgesteckt, geändert – mit Merkmal zum Bündeln", () => {
  const a = (action, detail = "Schrank Verteiler 1", more = {}) => text.auditActivity({ entity_type: "connection", entity_name: "B Port 7 ↔ Switch Port 21", action, detail, actor: "x", ...more });
  assert.deepEqual([a("created").title, a("created").sub, a("created").detail], ["Kabel gesteckt: B Port 7 ↔ Switch Port 21", "cable.created", "Schrank Verteiler 1"]);
  assert.deepEqual([a("deleted").title, a("deleted").sub], ["Kabel getrennt: B Port 7 ↔ Switch Port 21", "cable.deleted"]);
  const moved = a("updated", "Umgesteckt: C Port 19 → Switch Port 35 · Schrank Verteiler 1");
  assert.deepEqual([moved.title, moved.sub], ["Kabel umgesteckt: B Port 7 ↔ Switch Port 21", "cable.moved"]);
  assert.equal(a("updated", "Geändert: VLAN · Schrank Verteiler 1").sub, "cable.updated");
  assert.equal(a("restored").title, "Kabel wiederhergestellt: B Port 7 ↔ Switch Port 21");
  // Abgelehnt oder fehlgeschlagen: sichtbar als solches, nie im Bündel der gesteckten Kabel.
  const denied = a("created", "", { result: "denied" });
  assert.match(denied.title, /— abgelehnt$/);
  assert.equal(denied.sub, undefined);
  // Lange Gerätenamen werden nicht vor dem Anschluss abgeschnitten.
  const long = `${"Aruba Instant On 1930 24G Class4 PoE 4SFP/SFP+ 370W (JL684A)"} Port 19 ↔ ${"Aruba Instant On 1960 12XGT 4SFP+ (JL805A)"} Port 35`;
  assert.ok(text.auditActivity({ entity_type: "connection", entity_name: long, action: "created", detail: "" }).title.endsWith("Port 35"));
});

test("Import: gleichartige Einträge tragen ein Merkmal, Handarbeit nicht", () => {
  const a = (o) => text.auditActivity({ entity_type: "general_device", entity_name: "PC-1", action: "created", detail: "Import via Netzwerk-Scan", ...o });
  assert.equal(a().sub, "import.general_device.created");
  assert.equal(a({ action: "updated", detail: "Import-Abgleich (scan): Name: A → B" }).sub, "import.general_device.updated");
  assert.equal(a({ detail: "von Hand" }).sub, undefined);
  assert.equal(a({ action: "deleted" }).sub, undefined);
});
