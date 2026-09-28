// Listenfilter aus der Hash-Abfrage (Design-Runde 3): #/tickets?sla=… und #/tickets?view=… —
// hashListFilter() aus public/saved-views.js, im vm-Kontext geladen (Browser-Datei ohne Exporte).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "saved-views.js"), "utf8");
const ctx = vm.createContext({ URLSearchParams });
vm.runInContext(`${src}\nthis.hashListFilter = hashListFilter;`, ctx);
const { hashListFilter } = ctx;
const plain = (v) => (v === null ? null : JSON.parse(JSON.stringify(v)));

const VIEWS = [
  { key: "mine", filter: { status: "open", assignee: "a.schmidt" } },
  { key: "sla", filter: { sla: "gefahr" } },
];

test("sla= in den Wörtern des Dashboards", () => {
  assert.deepEqual(plain(hashListFilter("sla=gefaehrdet", VIEWS)), { sla: "gefahr" });
  assert.deepEqual(plain(hashListFilter("sla=gerissen", VIEWS)), { sla: "verletzt" });
  assert.deepEqual(plain(hashListFilter("sla=bald", VIEWS)), { sla: "bald_faellig" });
  assert.deepEqual(plain(hashListFilter("sla=verletzt", VIEWS)), { sla: "verletzt" });
});

test("view= setzt den Filter einer eingebauten Ansicht", () => {
  assert.deepEqual(plain(hashListFilter("view=mine", VIEWS)), { status: "open", assignee: "a.schmidt" });
  assert.deepEqual(plain(hashListFilter("view=mine&sla=gerissen", VIEWS)), { status: "open", assignee: "a.schmidt", sla: "verletzt" });
});

test("unbekannte oder fehlende Werte ändern nichts", () => {
  assert.equal(hashListFilter("", VIEWS), null);
  assert.equal(hashListFilter("assignee=x", VIEWS), null);
  assert.equal(hashListFilter("sla=irgendwas&view=gibtsnicht", VIEWS), null);
});
