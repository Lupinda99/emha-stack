// Korrekturen Stufe 1 (Review c056fbe5 + Bau-Reste, 2026-12-20): Prüfregeln ohne Datenbank und Quelltext-Prüfungen der
// Anbindung. Die Abläufe gegen das echte Schema (Papierkorb, Boden-Änderung, Modellwechsel, Ausbau, neuer Boden + Gerät)
// stehen in rack-boden-db.test.js (läuft nur in der CI).
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const SH = require("./public/racks-shelf.js");
const M = require("./public/racks-model.js");
const Q = require("./public/racks-quickadd.js");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
const U = 76; // px je HE in der Zeichnung
const shelf = (id, pos, h, side = "front") => ({ id, name: `Boden ${id}`, library_model: "generic-fachboden-1u-600", position_u: pos, height_u: h, mount_side: side });

test("W1 Papierkorb: Tischgerät kommt mit HE und Seite des Bodens von heute zurück, der Boden muss im selben Schrank stehen", () => {
  const src = read("trash.js");
  const pre = src.slice(src.indexOf("async function preflight"), src.indexOf("async function restoreFromTrash"));
  assert.match(pre, /WHERE id = \$1 AND rack_id = \$2 AND shelf_id IS NULL`, \[row\.shelf_id, row\.rack_id\]/);
  assert.match(pre, /row\.position_u = shelfRes\.rows\[0\]\.position_u;\s*row\.mount_side = shelfRes\.rows\[0\]\.mount_side;/);
  assert.match(pre, /TrashConflictError\("Der Fachboden dieses Geräts existiert nicht mehr oder steht in einem anderen Schrank\."\)/);
});

test("W2 Boden ändern: Höhe, Tiefe und Modell werden gegen jedes Gerät auf dem Boden geprüft, unter der Sperre", () => {
  const src = read("rack-routes.js");
  const patch = src.slice(src.indexOf('app.patch("/api/devices/:id"'), src.indexOf('app.delete("/api/devices/:id"'));
  assert.match(patch, /onShelf\.length \|\| rackLibrary\.isShelfModel\(oldModel\)/);
  assert.match(patch, /rackShelf\.placementProblem\(d, newShelf, still, rackCtx\.depth_mm\)/);
  assert.match(patch, /newShelf = \{ \.\.\.device, height_u: heightU, depth_mm: extras\.depth_mm, library_model: libraryModel\.value \}/);
  assert.match(patch, /Die Änderung am Fachboden passt nicht zu den Geräten darauf/);
  // dieselbe Regel, die bei einem späteren PATCH des Geräts wiederholt wird: zu tief wird abgelehnt, bevor es dort hakt
  const g = SH.shelfGeometry({ ...shelf(1, 3, 2), depth_mm: 100 });
  assert.match(SH.placementProblem({ name: "FRITZ!Box 7590", library_model: "fritzbox-7590", shelf_x_mm: 0 }, { ...shelf(1, 3, 2), depth_mm: 100 }, []), /zu tief für den Fachboden \(100 mm\)/);
  assert.equal(g.depthMm, 100);
});

test("K1 Anlegen: HE und Seite kommen vom frisch gelesenen Boden unter der Sperre", () => {
  const src = read("rack-routes.js");
  const post = src.slice(src.indexOf("async function insertDevice("), src.indexOf('app.post("/api/racks/:id/devices"'));
  assert.match(post, /deskCand\.shelf_x_mm = placed\.x;\s*[^\n]*\n\s*positionU = placed\.shelf\.position_u;\s*extras\.mount_side = placed\.shelf\.mount_side;/);
});

test("K2 Ausbau: die Geräte auf dem Boden werden in der Transaktion unter der Schranksperre gelesen", () => {
  const src = read("rack-routes.js");
  const del = src.slice(src.indexOf('app.delete("/api/devices/:id"'), src.indexOf("app.get(\"/api/devices/:id/detail\""));
  const begin = del.indexOf('"BEGIN"');
  const lock = del.indexOf("FROM racks WHERE id = $1 FOR UPDATE");
  const read1 = del.indexOf("WHERE shelf_id = $1 ORDER BY shelf_x_mm, id");
  assert.ok(begin > 0 && lock > begin && read1 > lock, "BEGIN, dann Sperre, dann Lesen");
  assert.ok(!/moveToTrashTx/.test(del), "ein einziger Pfad in einer Transaktion");
  assert.match(del, /samt_geraeten !== "1"[\s\S]*?ROLLBACK[\s\S]*?status\(409\)/);
});

test("K4 Modellwechsel: Sonderanschlüsse gelten bei gleichen Arten in gleicher Reihenfolge als gleich, nur Vorlagennamen werden ersetzt", () => {
  const src = read("rack-routes.js");
  assert.match(src, /const sameExtras = \(have, want\) =>\s*have\.length === want\.length && have\.every\(\(p, i\) => p\.kind === want\[i\]\.kind\);/);
  assert.match(src, /else if \(wantExtras\) await relabelExtraPorts\(client, extraPorts, rackLibrary\.extraPorts\(oldModel\), wantExtras\)/);
  const fn = src.slice(src.indexOf("async function relabelExtraPorts"), src.indexOf("// Platz eines Tischgeräts unter der Schranksperre"));
  assert.match(fn, /\(p\.label \|\| ""\) === oldName && oldName !== newWant\[i\]\.label/, "nur Vorlagenname des alten Modells wird ersetzt");
});

test("K3 Sonderanschlüsse: Patchliste nennt die Art (DSL, USB …) statt RJ45, „Freie Ports“ zählt sie nicht als RJ45", () => {
  assert.equal(M.kindName("rj45"), "RJ45");
  assert.equal(M.kindName("sfp"), "SFP");
  assert.equal(M.kindName("power"), "Strom");
  assert.equal(M.kindName("dsl"), "DSL");
  assert.equal(M.kindName("usb"), "USB");
  const tools = read("public/rack-tools.js");
  assert.match(tools, /window\.dokuRackModel\.kindName\(p\.kind\)/);
  assert.match(tools, /p\.nr >= window\.dokuRackLibrary\.EXTRA_BASE \? escapeHtml\(window\.dokuRackModel\.portKindText\(/);
  const racks = read("public/app-racks.js");
  assert.match(racks, /p\.port_number < extraBase\)\.map\(\(p\) => RMf\.portShort\(p, entry\.device\)\)/);
  assert.match(racks, /Sonderanschlüsse frei: /);
  assert.equal(M.portKindText("dsl", 1001, 1), "DSL 1");
});

test("Neuer Boden + Gerät: EINE Anfrage, der Server legt den Boden unter der Sperre unmittelbar vor dem Gerät an", () => {
  const body = Q.requestBody({ name: "FRITZ!Box", type: "router", width_mm: 254, height_mm: 63, library_model: "fritzbox-7690" }, {
    name: "FRITZ!Box", type: "router", positionU: 4, heightU: 1, side: "rear", shelfId: null, shelfX: 10, newShelf: Q.newShelfBody({ positionU: 4, heightU: 2, side: "rear" }),
  });
  assert.deepEqual(body.new_shelf, { name: "Fachboden", position_u: 4, height_u: 2, mount_side: "rear", library_model: Q.SHELF_MODEL });
  assert.equal(body.shelf_id, undefined);
  assert.equal(body.shelf_x_mm, 10);
  assert.equal(body.width_mm, 254);
  // mit vorhandenem Boden: wie bisher, kein new_shelf
  const old = Q.requestBody({ name: "x", type: "other" }, { name: "x", type: "other", positionU: 1, shelfId: 7, shelfX: 0 });
  assert.equal(old.shelf_id, 7);
  assert.equal(old.new_shelf, undefined);

  const ui = read("public/racks-quickadd-ui.js");
  assert.equal((ui.match(/\/api\/racks\/\$\{rack\.id\}\/devices/g) || []).length, 1, "nur noch ein POST im Schnell-Hinzufügen");
  assert.ok(!/shelfRequestBody/.test(ui) && !/Der neue Fachboden ist angelegt/.test(ui), "kein zweistufiger Ablauf mehr");

  const src = read("rack-routes.js");
  const tx = src.slice(src.indexOf("async function insertDevice("), src.indexOf('app.post("/api/racks/:id/devices"'));
  const post = src.slice(src.indexOf('app.post("/api/racks/:id/devices"'), src.indexOf('app.patch("/api/devices/:id"'));
  assert.ok(tx.indexOf("lockedSlotConflict(client, rackId, { ...newShelf") > 0 && tx.indexOf("lockedSlotConflict(client, rackId, { ...newShelf") < tx.indexOf("INSERT INTO devices (rack_id, name, type"), "erst unter der Schranksperre prüfen, dann den Boden anlegen");
  assert.ok(tx.indexOf("deskCand.shelf_id = shelf.id") < tx.indexOf("lockedDeskPlacement(client"), "Gerät danach auf dem neuen Boden geprüft");
  assert.match(post, /res\.status\(201\)\.json\(shelf \? \{ device, shelf \} : \{ device \}\)/);
  assert.match(post, /await client\.query\("BEGIN"\);\s*created = await insertDevice\(client, prep\);\s*await client\.query\("COMMIT"\);/);
  assert.match(post, /await client\.query\("ROLLBACK"\)\.catch\(\(\) => \{\}\);[\s\S]*console\.error\("device create error"/, "jeder Fehler rollt Boden und Gerät zusammen zurück");
});

test("Ziehen: ein Tischgerät trifft den Boden auf seiner ganzen Höhe (Platte + Freiraum) und eine halbe HE darüber/darunter", () => {
  const boards = [shelf(1, 3, 2), shelf(2, 8, 1)];
  const top = (pos) => (pos - 1) * U;
  // Boden 1: HE 3–4 → y von 2·U bis 4·U
  assert.equal(SH.shelfForDrop(boards, top(3) + 1, U, "front").id, 1, "obere Kante");
  assert.equal(SH.shelfForDrop(boards, top(3) + 2 * U - 1, U, "front").id, 1, "Plattenkante unten");
  assert.equal(SH.shelfForDrop(boards, top(3) - U * 0.4, U, "front").id, 1, "knapp darüber");
  assert.equal(SH.shelfForDrop(boards, top(5) + U * 0.4, U, "front").id, 1, "knapp darunter");
  assert.equal(SH.shelfForDrop(boards, top(3) - U * 0.7, U, "front"), null, "zu weit weg");
  assert.equal(SH.shelfForDrop(boards, top(8) + U / 2, U, "front").id, 2);
  // Zwischen zwei Böden gewinnt der nähere
  const near = [shelf(1, 3, 1), shelf(2, 5, 1)];
  assert.equal(SH.shelfForDrop(near, top(4) + 0.3 * U, U, "front").id, 1);
  assert.equal(SH.shelfForDrop(near, top(4) + 0.7 * U, U, "front").id, 2);
  // Gezeigte Seite zuerst: Boden hinten und vorn auf derselben HE
  const both = [shelf(1, 3, 1, "rear"), shelf(2, 3, 1, "front")];
  assert.equal(SH.shelfForDrop(both, top(3) + 5, U, "front").id, 2);
  assert.equal(SH.shelfForDrop(both, top(3) + 5, U, "rear").id, 1);
  // Keine Böden / kein Boden-Modell
  assert.equal(SH.shelfForDrop([], 10, U, "front"), null);
  assert.equal(SH.shelfForDrop([{ id: 9, library_model: "generic-switch-24", position_u: 3, height_u: 1 }], top(3) + 5, U, "front"), null);
  const ui = read("public/racks-shelf-ui.js");
  assert.match(ui, /SH\.shelfForDrop\(m\.devices, ev\.clientY - rect\.top, u, m\.side\)/, "gerechnet wird in der gezeichneten Größe einer HE");
  assert.ok(!/rackShelfAt/.test(ui), "alte, knappe Trefferprüfung ist weg");
});
