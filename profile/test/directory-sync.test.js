"use strict";
// T-P1 (Tiefe-Audit T2, Befund 5) + Befund 7: Hintergrund-Abgleich mit Authentik (über settings).
const test = require("node:test");
const assert = require("node:assert/strict");
const { syncWithDirectory } = require("../lib/directory-sync");

function fakePool(initialRows) {
  const rows = new Map(initialRows.map((r) => [r.authentik_username, { ...r }]));
  const queries = [];
  return {
    rows,
    queries,
    async query(sql, params = []) {
      queries.push({ sql, params });
      const s = sql.trim();
      if (/^SELECT authentik_username, anzeige_name, email FROM user_profiles$/.test(s)) {
        return { rows: [...rows.values()] };
      }
      if (/^UPDATE user_profiles SET anzeige_name/.test(s)) {
        const row = rows.get(params[0]);
        if (row) Object.assign(row, { anzeige_name: params[1], email: params[2] });
        return { rowCount: row ? 1 : 0 };
      }
      if (/^UPDATE user_profiles SET strasse/.test(s)) {
        const row = rows.get(params[0]);
        if (row) {
          Object.assign(row, {
            strasse: "", plz: "", ort: "", telefon: "", mobil: "",
            signatur_freigabe: false, notfall_freigabe: false,
            abwesend_von: null, abwesend_bis: null, vertreter: "",
            anzeige_name: "", email: "",
          });
        }
        return { rowCount: row ? 1 : 0 };
      }
      throw new Error(`fakePool: unbekannte Abfrage: ${sql}`);
    },
  };
}

function fakeSettings(users) {
  return { async users() { return { ok: true, status: 200, data: { users } }; } };
}

test("syncWithDirectory: aktualisiert Name/E-Mail nur bei aktiven, tatsächlich geänderten Zeilen", async () => {
  const pool = fakePool([
    { authentik_username: "jmueller", anzeige_name: "Alt", email: "alt@x.test" },
    { authentik_username: "akeller", anzeige_name: "Anna Keller", email: "a@x.test" },
  ]);
  const settings = fakeSettings([
    { username: "jmueller", name: "Jörg Müller", email: "j@x.test", active: true },
    { username: "akeller", name: "Anna Keller", email: "a@x.test", active: true },
  ]);
  const r = await syncWithDirectory(pool, settings);
  assert.deepEqual(r, { ok: true, synced: 1, cleared: 0 });
  assert.equal(pool.rows.get("jmueller").anzeige_name, "Jörg Müller");
  assert.equal(pool.rows.get("akeller").anzeige_name, "Anna Keller");
});

test("syncWithDirectory: leert das Profil eines deaktivierten Kontos (Offboarding)", async () => {
  const pool = fakePool([
    { authentik_username: "ausgeschieden", anzeige_name: "Weg", email: "weg@x.test", telefon: "0731 1", mobil: "0171 1", notfall_freigabe: true, vertreter: "jmueller" },
  ]);
  const settings = fakeSettings([{ username: "ausgeschieden", name: "Weg", email: "weg@x.test", active: false }]);
  const r = await syncWithDirectory(pool, settings);
  assert.deepEqual(r, { ok: true, synced: 0, cleared: 1 });
  const row = pool.rows.get("ausgeschieden");
  assert.equal(row.anzeige_name, "");
  assert.equal(row.telefon, "");
  assert.equal(row.mobil, "");
  assert.equal(row.notfall_freigabe, false);
  assert.equal(row.vertreter, "");
});

test("syncWithDirectory: ein in Authentik unbekannter Benutzername wird nicht angefasst", async () => {
  const pool = fakePool([{ authentik_username: "geist", anzeige_name: "Geist", email: "g@x.test" }]);
  const settings = fakeSettings([]);
  const r = await syncWithDirectory(pool, settings);
  assert.deepEqual(r, { ok: true, synced: 0, cleared: 0 });
  assert.equal(pool.rows.get("geist").anzeige_name, "Geist", "kein Tippfehler/gelöschtes Konto darf blind geleert werden");
});

test("syncWithDirectory: settings nicht erreichbar -> keine Abfrage, nichts wird geändert (null = unbekannt)", async () => {
  const pool = fakePool([{ authentik_username: "jmueller", anzeige_name: "Alt", email: "alt@x.test" }]);
  const settings = { async users() { return { ok: false, reason: "nicht-erreichbar" }; } };
  const r = await syncWithDirectory(pool, settings);
  assert.deepEqual(r, { ok: false, synced: 0, cleared: 0 });
  assert.equal(pool.queries.length, 0, "keine Schreib- oder Leseabfrage, solange die Benutzerliste unbekannt ist");
});
