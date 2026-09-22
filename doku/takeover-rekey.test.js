// takeover-rekey.test.js — Umschlüsselung bei der Kundenübernahme (Review 1, Befund A1 — P1).
//
// Der Befund: `POST /api/customers/:id/uebernehmen` hängt Fachtabellen per
// `UPDATE … SET customer_id` um. Die AES-GCM-AAD jedes verschlüsselten Feldes ist aber
// `table:field:customerId` (crypto-fields.js) — nach dem Umhängen schlägt der Auth-Tag fehl und
// jedes Passwort des Quellkunden ist **dauerhaft** verloren.
//
// Geprüft wird mit ECHTEN Chiffraten, nicht mit Platzhaltern: das Chiffrat sieht nach dem
// Umhängen syntaktisch unverändert aus und ist trotzdem tot. Nur ein echter
// Ver-/Entschlüsselungsdurchlauf mit beiden AADs zeigt das.
//
// Läuft ungated bei jedem `node --test` (auch im nackten node:20-alpine): central-customers.js
// und crypto-fields.js kommen beide ohne node_modules aus.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const cryptoFields = require("./crypto-fields");
const { rekeyEncryptedForTakeover, countEncryptedForTakeover, encryptedRowsForCustomer } = require("./central-customers");

const TEST_KEY = "c".repeat(64);

// `async` und `await fn()`: die Funktionen hier sind asynchron, und ein synchrones
// try/finally stellte die Umgebung schon wieder her, während der Rumpf noch lief — der
// Schlüssel wäre mitten in der Umschlüsselung wieder weg.
async function withKey(fn) {
  const prev = process.env.DOKU_ENCRYPTION_KEY;
  const prevRetired = process.env.DOKU_ENCRYPTION_KEYS_RETIRED;
  process.env.DOKU_ENCRYPTION_KEY = TEST_KEY;
  delete process.env.DOKU_ENCRYPTION_KEYS_RETIRED;
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.DOKU_ENCRYPTION_KEY;
    else process.env.DOKU_ENCRYPTION_KEY = prev;
    if (prevRetired === undefined) delete process.env.DOKU_ENCRYPTION_KEYS_RETIRED;
    else process.env.DOKU_ENCRYPTION_KEYS_RETIRED = prevRetired;
  }
}

// Ein Pool-Double, das SELECTs aus einer Tabellenkarte bedient und UPDATEs wirklich anwendet —
// so steht hinterher in der „Datenbank", was die Funktion geschrieben hat, und der Test kann es
// mit der neuen AAD wieder entschlüsseln.
function rekeyPool(tables) {
  const updates = [];
  return {
    tables,
    updates,
    async query(sql, params) {
      const flat = sql.replace(/\s+/g, " ");
      const sel = /SELECT (?:t\.)?(\w+) AS k, (?:t\.)?(\w+) AS v FROM (\w+)/.exec(flat);
      if (sel) {
        const [, keyCol, valCol, table] = sel;
        const rows = (tables[table] || [])
          .filter((r) => r.customer_id === params[0] && r[valCol])
          .map((r) => ({ k: r[keyCol], v: r[valCol] }));
        return { rows };
      }
      const upd = /UPDATE (\w+) SET (\w+) = \$1 WHERE (\w+) = \$2/.exec(flat);
      if (upd) {
        const [, table, col, keyCol] = upd;
        const row = (tables[table] || []).find((r) => r[keyCol] === params[1]);
        if (row) row[col] = params[0];
        updates.push({ table, col, key: params[1] });
        return { rows: [], rowCount: row ? 1 : 0 };
      }
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}

// `via: "location"` filtert im echten SQL über einen JOIN auf locations; das Double legt den
// Kunden der Einfachheit halber direkt an die wlans-Zeile — beide Formen filtern auf denselben
// Parameter, und geprüft wird hier die Krypto-Seite, nicht der JOIN.
const SPECS = [
  { table: "access_credentials", column: "passwort", key: "id", via: "customer" },
  { table: "wlans", column: "passwort", key: "id", via: "location" },
];

const enc = (v, table, column, customerId) => cryptoFields.encryptField(v, cryptoFields.fieldAad(table, column, customerId));
const dec = (v, table, column, customerId) => cryptoFields.decryptField(v, cryptoFields.fieldAad(table, column, customerId));

test("Chiffrate bleiben nach der Übernahme lesbar — mit der AAD des Zielkunden", async () => {
  await withKey(async () => {
    const SOURCE = 7;
    const TARGET = 8;
    const geheim = "Sommer2026!";
    const wlanKey = "WLAN-Schluessel-42";
    const pool = rekeyPool({
      access_credentials: [{ id: 1, customer_id: SOURCE, passwort: enc(geheim, "access_credentials", "passwort", SOURCE) }],
      wlans: [{ id: 5, customer_id: SOURCE, passwort: enc(wlanKey, "wlans", "passwort", SOURCE) }],
    });

    // Vorher: mit der AAD des ZIELkunden ist nichts zu holen — genau der Zustand, den ein reines
    // UPDATE … SET customer_id dauerhaft hinterlassen hätte.
    assert.equal(
      cryptoFields.isDecryptFailure(dec(pool.tables.access_credentials[0].passwort, "access_credentials", "passwort", TARGET)),
      true
    );

    const n = await rekeyEncryptedForTakeover(pool, SPECS, SOURCE, TARGET);
    assert.equal(n, 2);

    assert.equal(dec(pool.tables.access_credentials[0].passwort, "access_credentials", "passwort", TARGET), geheim);
    assert.equal(dec(pool.tables.wlans[0].passwort, "wlans", "passwort", TARGET), wlanKey);
    // Und mit der alten AAD nicht mehr: das Chiffrat wurde wirklich ersetzt, nicht danebengelegt.
    assert.equal(cryptoFields.isDecryptFailure(dec(pool.tables.wlans[0].passwort, "wlans", "passwort", SOURCE)), true);
  });
});

test("wlans wird mitgenommen, obwohl die Tabelle kein customer_id hat", async () => {
  await withKey(async () => {
    const pool = rekeyPool({
      access_credentials: [],
      wlans: [{ id: 5, customer_id: 7, passwort: enc("nur-wlan", "wlans", "passwort", 7) }],
    });
    // Das ist der Fall, der ohne die eigene `via: "location"`-Regel unbemerkt zerstört worden
    // wäre: wlans taucht in keiner customer_id-Tabelle auf, zieht aber mit dem Standort um.
    assert.equal(await rekeyEncryptedForTakeover(pool, SPECS, 7, 8), 1);
    assert.equal(dec(pool.tables.wlans[0].passwort, "wlans", "passwort", 8), "nur-wlan");
  });
});

test("ein unlesbares Feld bricht alles ab (kein Teilzustand)", async () => {
  await withKey(async () => {
    const pool = rekeyPool({
      access_credentials: [
        { id: 1, customer_id: 7, passwort: enc("gut", "access_credentials", "passwort", 7) },
        // Mit der AAD eines FREMDEN Kunden verschlüsselt (Datenfehler aus einer alten
        // Wiederherstellung) — mit der Quell-AAD nicht zu entschlüsseln.
        { id: 2, customer_id: 7, passwort: enc("kaputt", "access_credentials", "passwort", 999) },
      ],
    });
    await assert.rejects(
      () => rekeyEncryptedForTakeover(pool, [SPECS[0]], 7, 8),
      (err) => err.rekeyFailed === true && /access_credentials\.passwort/.test(err.message)
    );
    // Die erste Zeile wurde geschrieben; zurückgenommen wird das vom ROLLBACK der Transaktion in
    // server.js. Hier zählt, dass die Funktion WIRFT statt weiterzulaufen — ohne den Abbruch
    // stünde hinterher die halbe Tabelle im neuen und die halbe im alten Schlüsselkontext.
    assert.equal(pool.updates.length, 1);
  });
});

test("leere Felder werden weder gezählt noch angefasst", async () => {
  await withKey(async () => {
    const pool = rekeyPool({
      access_credentials: [
        { id: 1, customer_id: 7, passwort: "" },
        { id: 2, customer_id: 9, passwort: enc("fremd", "access_credentials", "passwort", 9) },
      ],
      wlans: [],
    });
    assert.equal(await rekeyEncryptedForTakeover(pool, SPECS, 7, 8), 0);
    assert.equal(pool.updates.length, 0);
    // Der fremde Kunde bleibt unberührt.
    assert.equal(dec(pool.tables.access_credentials[1].passwort, "access_credentials", "passwort", 9), "fremd");
  });
});

test("countEncryptedForTakeover: zählt je Spalte und in Summe", async () => {
  await withKey(async () => {
    const pool = rekeyPool({
      access_credentials: [
        { id: 1, customer_id: 7, passwort: enc("a", "access_credentials", "passwort", 7) },
        { id: 2, customer_id: 7, passwort: enc("b", "access_credentials", "passwort", 7) },
        { id: 3, customer_id: 9, passwort: enc("fremd", "access_credentials", "passwort", 9) },
        { id: 4, customer_id: 7, passwort: "" },
      ],
      wlans: [],
    });
    const { total, perColumn } = await countEncryptedForTakeover(pool, SPECS, 7);
    assert.equal(total, 2);
    assert.deepEqual(perColumn, [{ column: "access_credentials.passwort", n: 2 }]);
  });
});

test("encryptedRowsForCustomer baut für wlans einen JOIN auf locations", async () => {
  // Kein Krypto — hier zählt allein, dass der Kunde bei `via: "location"` über den Standort
  // gesucht wird und nicht über eine Spalte, die es in wlans gar nicht gibt.
  const seen = [];
  const pool = {
    async query(sql, params) {
      seen.push({ sql: sql.replace(/\s+/g, " ").trim(), params });
      return { rows: [] };
    },
  };
  await encryptedRowsForCustomer(pool, SPECS[1], 7);
  assert.match(seen[0].sql, /JOIN locations l ON l\.id = t\.location_id/);
  assert.match(seen[0].sql, /WHERE l\.customer_id = \$1/);
  assert.deepEqual(seen[0].params, [7]);

  await encryptedRowsForCustomer(pool, SPECS[0], 7);
  assert.match(seen[1].sql, /FROM access_credentials WHERE customer_id = \$1/);
});
