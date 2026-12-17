// Listenfilter aus der Hash-Abfrage (Design-Runde 3, erweitert Navigation Welle 3): #/tickets?
// umfang=…, ?sla=…, ?view=… — scopeFilter()/hashListFilter() aus public/saved-views.js, im
// vm-Kontext geladen (Browser-Datei ohne Exporte).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "saved-views.js"), "utf8");
const ctx = vm.createContext({ URLSearchParams, stackIcon: Object.assign((n) => `<svg data-icon="${n}"></svg>`, { svg: () => "<svg></svg>" }) }); // Zeichen: shared/icons.js liegt in der App-CI nicht im Container, daher eine Attrappe
vm.runInContext(`${src}\nthis.hashListFilter = hashListFilter;\nthis.scopeFilter = scopeFilter;`, ctx);
const { hashListFilter, scopeFilter } = ctx;
const plain = (v) => (v === null ? null : JSON.parse(JSON.stringify(v)));

const VIEWS = [
  { key: "mine", filter: { status: "open", assignee: "a.schmidt" } },
  { key: "sla", filter: { sla: "gefahr" } },
];
const ME = { username: "a.schmidt", teamIds: [2, 5] };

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

test("umfang= in der Adresse", () => {
  assert.deepEqual(plain(scopeFilter("mir", ME)), { status: "open", assignee: "a.schmidt" });
  assert.deepEqual(plain(scopeFilter("gruppen", ME)), { status: "open", teamId: "2,5" });
  assert.deepEqual(plain(scopeFilter("alle", ME)), { status: "open" });
  assert.deepEqual(plain(scopeFilter("unsinn", ME)), { status: "open", assignee: "a.schmidt" });
  assert.deepEqual(plain(scopeFilter("gruppen", { username: "x", teamIds: [] })), { status: "open", noTeams: true });
});

test("umfang= kombiniert mit sla=", () => {
  assert.deepEqual(plain(hashListFilter("umfang=gruppen&sla=gerissen", VIEWS, ME)), { status: "open", teamId: "2,5", sla: "verletzt" });
});

test("umfang= kombiniert mit unassigned=", () => {
  assert.deepEqual(plain(hashListFilter("umfang=alle&unassigned=1", VIEWS, ME)), { status: "open", unassigned: "1" });
});

test("F4: timeDay=/timeAuthor= setzen die Kennzahl „Heute erfasst“", () => {
  assert.deepEqual(plain(hashListFilter("umfang=alle&timeDay=2026-09-28&timeAuthor=me", VIEWS, ME)), { status: "", timeDay: "2026-09-28", timeAuthor: "me" });
  // Ungültiges Datum bzw. anderer Autor als "me" werden ignoriert statt ungeprüft übernommen.
  assert.deepEqual(plain(hashListFilter("umfang=alle&timeDay=morgen&timeAuthor=x", VIEWS, ME)), { status: "open" });
  assert.deepEqual(plain(hashListFilter("timeDay=2026-09-28", VIEWS, ME)), { status: "", timeDay: "2026-09-28" });
});
