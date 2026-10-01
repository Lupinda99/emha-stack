// Paket rmm-im-ticket (D4): der Demo-Seed hängt zwei Demo-Tickets der Musterbau GmbH ein Gerät aus
// der IT-Dokumentation an (FW-01 am VPN-Ticket, PC-LAGER an den Office-Lizenzen), damit die Karte
// „Gerät“ der Ticketakte etwas zeigt — FW-01 mit Agent, PC-LAGER ohne. Die Geräteliste holt der
// Aufruf vorab aus doku und reicht sie an run() weiter; ohne Liste, ohne zentrale Kundenkennung
// oder bei fremdem Kunden geschieht nichts. Idempotent, `--dry-run` schreibt nichts.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-seed-devices-"));
process.env.INTERNAL_SECRET = "test";

const { run } = require("../seed-demo");
const { getDb } = require("../lib/db");

const CENTRAL = "11111111-2222-3333-4444-555555555555";
const DEVICES = [
  { app: "doku", customerCentralId: CENTRAL, deviceId: "12", key: "g12", source: "general", name: "FW-01", type: "Firewall", location: "Zentrale Ulm", url: null },
  { app: "doku", customerCentralId: CENTRAL, deviceId: "31", key: "g31", source: "general", name: "PC-LAGER", type: "PC", location: "Bauhof Neu-Ulm", url: null },
  { app: "doku", customerCentralId: CENTRAL, deviceId: "40", key: "g40", source: "general", name: "SRV-DC01", type: "Server", location: null, url: null },
];
const ref = (title) => {
  const db = getDb();
  const row = db.prepare("SELECT t.id, t.device_ref_json FROM tickets t JOIN customers c ON c.id = t.customer_id WHERE c.name = 'Musterbau GmbH' AND t.title = ?").get(title);
  return { id: row.id, ref: JSON.parse(row.device_ref_json || "null") };
};
const events = (id) => getDb().prepare("SELECT kind, payload FROM ticket_events WHERE ticket_id = ? AND kind = 'device'").all(id);
const VPN = "VPN-Zugang für neuen Polier einrichten";
const LIZENZ = "Office-Lizenzen verlängern";

test("Ohne Geräteliste oder ohne zentrale Kundenkennung bleiben die Demo-Tickets ohne Gerät", () => {
  const first = run({ devices: DEVICES });
  assert.equal(first.deviceRefsSet, 0, "die Demo-Kunden haben noch keine zentrale Kennung");
  assert.equal(ref(VPN).ref, null);
  assert.equal(run({}).deviceRefsSet, 0);
  assert.equal(run({ devices: null }).deviceRefsSet, 0);
  assert.equal(run({ devices: [] }).deviceRefsSet, 0);
});

test("Trockenlauf zählt, schreibt aber nichts", () => {
  getDb().prepare("UPDATE customers SET central_id = ? WHERE name = 'Musterbau GmbH'").run(CENTRAL);
  const dry = run({ dryRun: true, devices: DEVICES });
  assert.equal(dry.deviceRefsSet, 2);
  assert.equal(ref(VPN).ref, null);
  assert.equal(ref(LIZENZ).ref, null);
});

test("Mit Liste und Kennung: FW-01 am VPN-Ticket, PC-LAGER an den Office-Lizenzen — Verweis und Verlaufseintrag", () => {
  const s = run({ devices: DEVICES });
  assert.equal(s.deviceRefsSet, 2);
  const vpn = ref(VPN);
  assert.deepEqual(vpn.ref, { app: "doku", customerCentralId: CENTRAL, deviceId: "12", name: "FW-01", key: "g12", source: "general" });
  assert.deepEqual(ref(LIZENZ).ref, { app: "doku", customerCentralId: CENTRAL, deviceId: "31", name: "PC-LAGER", key: "g31", source: "general" });
  assert.deepEqual(events(vpn.id).map((e) => JSON.parse(e.payload)), [{ name: "FW-01", key: "g12", from: null }]);
  // andere Demo-Tickets bleiben ohne Gerät
  assert.equal(ref("Server: Backup-Job seit 3 Tagen fehlgeschlagen").ref, null);
});

test("Idempotent: ein zweiter Lauf ändert nichts und schreibt keine weiteren Verlaufseinträge", () => {
  const before = JSON.stringify([ref(VPN), ref(LIZENZ)]);
  const nVpn = events(ref(VPN).id).length;
  const again = run({ devices: DEVICES });
  assert.equal(again.deviceRefsSet, 0);
  assert.equal(JSON.stringify([ref(VPN), ref(LIZENZ)]), before);
  assert.equal(events(ref(VPN).id).length, nVpn);
});

test("Ein von Hand zugeordnetes Gerät bleibt; fehlt ein Gerät der Liste oder gehört es einem anderen Kunden, wird es übersprungen", () => {
  const db = getDb();
  db.prepare("UPDATE tickets SET device_ref_json = NULL WHERE id IN (?, ?)").run(ref(VPN).id, ref(LIZENZ).id);
  db.prepare("UPDATE tickets SET device_ref_json = ? WHERE id = ?").run(JSON.stringify({ app: "doku", customerCentralId: CENTRAL, deviceId: "40", name: "SRV-DC01", key: "g40", source: "general" }), ref(VPN).id);
  const s = run({ devices: DEVICES.filter((d) => d.name !== "PC-LAGER").concat([{ ...DEVICES[1], customerCentralId: "99999999-2222-3333-4444-555555555555" }]) });
  assert.equal(s.deviceRefsSet, 0);
  assert.equal(ref(VPN).ref.name, "SRV-DC01", "von Hand zugeordnet, bleibt");
  assert.equal(ref(LIZENZ).ref, null, "PC-LAGER gehört in der Liste einem anderen Kunden");
});
