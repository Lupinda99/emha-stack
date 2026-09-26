"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { CHECK_FIELDS, DIGEST_FIELDS, mergeCheckedFields, runRefreshPass, refreshOne } = require("../lib/watchlist-merge");

// Simulierter Dateispeicher: read gibt immer eine frische Kopie zurück (wie JSON.parse einer
// Datei), save ersetzt den Inhalt.
function fakeStore(initial) {
  let data = JSON.parse(JSON.stringify(initial));
  return {
    readList: () => JSON.parse(JSON.stringify(data)),
    saveList: (list) => { data = JSON.parse(JSON.stringify(list)); },
    get: () => data,
  };
}

const entry = (id, extra = {}) => ({
  id,
  host: `${id}.example`,
  type: "ssl",
  customer: null,
  lastChecked: null,
  ssl: null,
  domainExpiry: null,
  error: null,
  ...extra,
});

test("mergeCheckedFields kopiert nur die Prüffelder und lässt andere Felder unangetastet", () => {
  const list = [entry("a", { customer: "Kunde neu" }), entry("b")];
  const checked = { ...entry("a"), customer: "Kunde alt", lastChecked: "t1", ssl: { daysRemaining: 3 }, error: null };
  const { list: next, entry: merged } = mergeCheckedFields(list, checked, CHECK_FIELDS);
  assert.equal(merged.customer, "Kunde neu", "Nutzeränderung am Kundenfeld bleibt erhalten");
  assert.equal(merged.lastChecked, "t1");
  assert.deepEqual(merged.ssl, { daysRemaining: 3 });
  assert.equal(next[1].id, "b");
  assert.notEqual(next, list, "gibt eine neue Liste zurück, mutiert die Eingabe nicht");
  assert.equal(list[0].lastChecked, null);
});

test("mergeCheckedFields belebt einen inzwischen gelöschten Eintrag nicht wieder", () => {
  const list = [entry("b")];
  const { list: next, entry: merged } = mergeCheckedFields(list, { ...entry("a"), lastChecked: "t1" }, CHECK_FIELDS);
  assert.equal(merged, null);
  assert.deepEqual(next, list);
});

test("runRefreshPass: Löschen und Hinzufügen während des Laufs überleben, Prüfergebnisse kommen an", async () => {
  const store = fakeStore([entry("a"), entry("b"), entry("c")]);
  const order = [];
  const refreshEntry = async (e) => {
    order.push(e.id);
    // Nebenläufigkeit simulieren: WÄHREND a geprüft wird, löscht ein Nutzer b und fügt d hinzu;
    // während c geprüft wird, ändert jemand den Kundennamen von a.
    if (e.id === "a") {
      const cur = store.readList().filter((x) => x.id !== "b");
      cur.push(entry("d"));
      store.saveList(cur);
    }
    if (e.id === "c") {
      const cur = store.readList();
      cur.find((x) => x.id === "a").customer = "Kunde geändert";
      store.saveList(cur);
    }
    e.lastChecked = `checked-${e.id}`;
    e.ssl = { daysRemaining: 42 };
    e.error = null;
    return e;
  };

  const result = await runRefreshPass({ ...store, refreshEntry, fields: CHECK_FIELDS });
  assert.deepEqual(order, ["a", "b", "c"], "die Momentaufnahme wird vollständig geprüft");
  assert.deepEqual(result, { checked: 3, merged: 2 }, "b war gelöscht und wurde nicht zurückgeschrieben");

  const final = store.get();
  assert.deepEqual(final.map((e) => e.id), ["a", "c", "d"], "b bleibt gelöscht, d bleibt erhalten");
  const a = final.find((e) => e.id === "a");
  assert.equal(a.lastChecked, "checked-a");
  assert.equal(a.customer, "Kunde geändert", "spätere Nutzeränderung an a wurde nicht überschrieben");
  assert.equal(final.find((e) => e.id === "c").lastChecked, "checked-c");
  assert.equal(final.find((e) => e.id === "d").lastChecked, null, "d wurde in diesem Lauf nicht geprüft und nicht angefasst");
});

test("runRefreshPass mit Digest-Feldern rührt SSL-Felder nicht an", async () => {
  const store = fakeStore([entry("a", { ssl: { daysRemaining: 9 } })]);
  const refreshEntry = async (e) => {
    e.ssl = null; // ein Digest-Lauf setzt das nie — und dürfte es auch nicht zurückschreiben
    e.digest = { generatedAt: "t", issues: [] };
    return e;
  };
  await runRefreshPass({ ...store, refreshEntry, fields: DIGEST_FIELDS });
  const a = store.get()[0];
  assert.deepEqual(a.ssl, { daysRemaining: 9 });
  assert.deepEqual(a.digest, { generatedAt: "t", issues: [] });
});

test("refreshOne: 404-Fall bei unbekannter ID und bei Löschung während der Prüfung", async () => {
  const store = fakeStore([entry("a")]);
  assert.equal(await refreshOne({ ...store, refreshEntry: async (e) => e, fields: CHECK_FIELDS, id: "zzz" }), null);

  const deletedMeanwhile = await refreshOne({
    ...store,
    refreshEntry: async (e) => {
      store.saveList([]);
      e.lastChecked = "t";
      return e;
    },
    fields: CHECK_FIELDS,
    id: "a",
  });
  assert.equal(deletedMeanwhile, null);
  assert.deepEqual(store.get(), [], "der gelöschte Eintrag kehrt nicht zurück");

  store.saveList([entry("a")]);
  const ok = await refreshOne({ ...store, refreshEntry: async (e) => ({ ...e, lastChecked: "t2" }), fields: CHECK_FIELDS, id: "a" });
  assert.equal(ok.lastChecked, "t2");
  assert.equal(store.get()[0].lastChecked, "t2");
});

test("L-R1: Stunden- und Wochenlauf gleichzeitig — ticketAlerts geht unter dem Schloss nicht verloren", async () => {
  const { createLock } = require("../lib/watchlist-merge");
  let list = [{ id: "x", host: "h", ticketAlerts: {} }];
  const store = { readList: () => JSON.parse(JSON.stringify(list)), saveList: (l) => { list = l; } };
  const lock = createLock();
  // Zwei Läufe melden je einen anderen Befund; jeder braucht „Netz“ (await) zwischen Lesen und Schreiben.
  const mkProcess = (kind, delay) => async (entry) => {
    await new Promise((r) => setTimeout(r, delay));
    return { ...entry, ticketAlerts: { ...(entry.ticketAlerts || {}), [kind]: { state: "firing" } } };
  };
  await Promise.all([
    runRefreshPass({ ...store, refreshEntry: async (e) => ({ ...e, ssl: { daysRemaining: 3 } }), fields: CHECK_FIELDS, process: mkProcess("expiry", 30), lock }),
    runRefreshPass({ ...store, refreshEntry: async (e) => ({ ...e, digest: { issues: [] } }), fields: DIGEST_FIELDS, process: mkProcess("blacklist", 5), lock }),
  ]);
  assert.deepEqual(Object.keys(list[0].ticketAlerts).sort(), ["blacklist", "expiry"]);
  assert.equal(list[0].ssl.daysRemaining, 3);
  assert.ok(list[0].digest);
});
