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
const fs = require("fs");
const path = require("path");
const cryptoFields = require("./crypto-fields");
const {
  rekeyEncryptedForTakeover,
  rekeyTrashForTakeover,
  countEncryptedForTakeover,
  encryptedRowsForCustomer,
  encryptedColumnsFor,
  encryptedSampleRows,
  ENCRYPTED_SPECIAL_COLUMNS,
} = require("./central-customers");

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
      // Die Papierkorb-Zählung aus countEncryptedForTakeover (Review Runde 3, Befund I2) — sie
      // zählt Zeilen, die NICHT umgeschlüsselt werden, und braucht deshalb kein Chiffrat.
      const cnt = /SELECT count\(\*\)::int AS n FROM (\w+) WHERE customer_id = \$1/.exec(flat);
      if (cnt) {
        const rows = (tables[cnt[1]] || []).filter((r) => r.customer_id === params[0]);
        return { rows: [{ n: rows.length }] };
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
      (err) => err.rekeyFailed === true && /Passwort bei Zugängen/.test(err.message) && !/access_credentials/.test(err.message)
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
    const { total, perColumn, trashRows } = await countEncryptedForTakeover(pool, SPECS, 7);
    assert.equal(total, 2);
    assert.deepEqual(perColumn, [{ column: "access_credentials.passwort", n: 2 }]);
    assert.equal(trashRows, 0, "ohne Papierkorb-Zeilen eine 0, keine fehlende Eigenschaft");
  });
});

// Befund I2: die Chiffrate in record_trash.payload.row hängen an der AAD des QUELLkunden und
// werden bei der Übernahme NICHT umgeschlüsselt (siehe Kopf von trash.js). Sie dürfen deshalb
// nicht in `total` landen — aber sie müssen als eigene Zahl sichtbar sein, sonst erfährt niemand
// davon.
test("countEncryptedForTakeover: Papierkorb-Zeilen als eigene Zahl, nicht in total", async () => {
  await withKey(async () => {
    const pool = rekeyPool({
      access_credentials: [{ id: 1, customer_id: 7, passwort: enc("a", "access_credentials", "passwort", 7) }],
      wlans: [],
      record_trash: [{ id: 1, customer_id: 7 }, { id: 2, customer_id: 7 }, { id: 3, customer_id: 9 }],
    });
    const { total, trashRows } = await countEncryptedForTakeover(pool, SPECS, 7);
    assert.equal(total, 1, "der Papierkorb zählt nicht als umgeschlüsseltes Feld mit");
    assert.equal(trashRows, 2, "nur die Einträge des Quellkunden");
  });
});

// Papierkorb (entschieden 2026-09-25): die Chiffrate in payload.row ziehen mit um; ein schon
// vorher unlesbarer Eintrag bleibt stehen und blockiert nichts.
test("rekeyTrashForTakeover: Papierkorb-Chiffrate sind danach mit dem Zielkunden lesbar", async () => {
  await withKey(async () => {
    const trash = [
      { id: 1, customer_id: 7, table_name: "access_credentials", payload: { row: { id: 11, customer_id: 7, passwort: enc("geheim", "access_credentials", "passwort", 7), name: "Router" } } },
      { id: 2, customer_id: 7, table_name: "access_credentials", payload: { row: { id: 12, passwort: enc("alt", "access_credentials", "passwort", 99) } } },
      { id: 3, customer_id: 7, table_name: "vlans", payload: { row: { id: 13, customer_id: 7, name: "VLAN 10" } } },
    ];
    const writes = [];
    const client = {
      async query(sql, params) {
        if (/^SELECT id, table_name, payload FROM record_trash/.test(sql)) return { rows: trash.filter((t) => t.customer_id === params[0]) };
        if (/^UPDATE record_trash SET payload/.test(sql)) {
          writes.push(params[1]);
          trash.find((t) => t.id === params[1]).payload = JSON.parse(params[0]);
          return { rows: [] };
        }
        throw new Error(`Kein Fixture für Abfrage: ${sql}`);
      },
    };
    const r = await rekeyTrashForTakeover(client, SPECS, 7, 8);
    assert.deepEqual(r, { rekeyed: 1, skipped: 1 });
    assert.deepEqual(writes, [1, 3], "lesbare Chiffrate und die customer_id werden geschrieben");
    assert.equal(dec(trash[0].payload.row.passwort, "access_credentials", "passwort", 8), "geheim");
    assert.equal(trash[0].payload.row.customer_id, 8, "wiederhergestellt landet die Zeile beim Zielkunden");
    assert.equal(trash[2].payload.row.customer_id, 8, "auch ohne verschlüsselte Spalte");
    assert.equal(trash[0].payload.row.name, "Router");
  });
});

// Tiefen-Audit A1: Standort und WLAN liegen jetzt auch im Papierkorb — mit Chiffraten in den
// Kind-Payloads (Netzwerkübersicht, WLANs) und in der WLAN-Zeile selbst (spec via "location").
test("rekeyTrashForTakeover: Standort- und WLAN-Einträge samt Kind-Payloads ziehen mit um", async () => {
  await withKey(async () => {
    const trash = [
      {
        id: 21, customer_id: 7, table_name: "locations",
        payload: {
          row: { id: 5, customer_id: 7, name: "Zentrale" },
          children: {
            networkOverview: {
              location_id: 5, customer_id: 7,
              domaenen_admin_passwort: enc("dom-geheim", "network_overview", "domaenen_admin_passwort", 7),
              wlan_passwort: "",
            },
            wlans: [{ id: 9, location_id: 5, ssid: "Büro", passwort: enc("wlan-geheim", "wlans", "passwort", 7) }],
          },
        },
      },
      { id: 22, customer_id: 7, table_name: "wlans", payload: { row: { id: 10, location_id: 6, ssid: "Gast", passwort: enc("gast", "wlans", "passwort", 7) } } },
    ];
    const client = {
      async query(sql, params) {
        if (/^SELECT id, table_name, payload FROM record_trash/.test(sql)) return { rows: trash.filter((t) => t.customer_id === params[0]) };
        if (/^UPDATE record_trash SET payload/.test(sql)) {
          trash.find((t) => t.id === params[1]).payload = JSON.parse(params[0]);
          return { rows: [] };
        }
        throw new Error(`Kein Fixture für Abfrage: ${sql}`);
      },
    };
    const r = await rekeyTrashForTakeover(client, SPECS, 7, 8);
    assert.deepEqual(r, { rekeyed: 3, skipped: 0 });
    const loc = trash[0].payload;
    assert.equal(loc.row.customer_id, 8);
    assert.equal(loc.children.networkOverview.customer_id, 8, "die Netzwerkübersicht landet beim Zielkunden");
    assert.equal(dec(loc.children.networkOverview.domaenen_admin_passwort, "network_overview", "domaenen_admin_passwort", 8), "dom-geheim");
    assert.equal(dec(loc.children.wlans[0].passwort, "wlans", "passwort", 8), "wlan-geheim");
    assert.equal(dec(trash[1].payload.row.passwort, "wlans", "passwort", 8), "gast");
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

// --- Eine Quelle für die verschlüsselten Spalten (Review 2, Befund D4) -------------------------
//
// Vorher gab es zwei handgepflegte Listen — die Stichprobe des Startselbsttests und die
// Umschlüsselung bei der Übernahme — und sie wichen bereits auseinander: `wlans` stand nur in
// einer. Eine künftige neue verschlüsselte Spalte wäre still an der Übernahme vorbeigegangen und
// hätte ihre Werte beim ersten Merge verloren. Die Tests hier halten fest, dass es genau eine
// Liste gibt und beide Verwender sie benutzen.

test("encryptedColumnsFor: leitet aus der Registry ab und hängt die Sonderfälle an", () => {
  const registry = [
    { table: "access_credentials", encryptedField: "passwort" },
    { table: "licenses", encryptedField: "bemerkung_user_passwort" },
    { table: "ohne_geheimnis", encryptedField: "" },
    null,
  ];
  const specs = encryptedColumnsFor(registry);
  assert.deepEqual(specs.slice(0, 2), [
    { table: "access_credentials", column: "passwort", key: "id", via: "customer" },
    { table: "licenses", column: "bemerkung_user_passwort", key: "id", via: "customer" },
  ]);
  // Ein Registry-Eintrag ohne verschlüsseltes Feld und eine kaputte Zeile fallen weg, statt eine
  // Abfrage auf eine Spalte "" zu bauen.
  assert.ok(!specs.some((s) => s.table === "ohne_geheimnis"));
  assert.deepEqual(specs.slice(2), ENCRYPTED_SPECIAL_COLUMNS);
  assert.deepEqual(encryptedColumnsFor(undefined), ENCRYPTED_SPECIAL_COLUMNS);
});

test("die Sonderfälle sind vollständig und tragen ihren Schlüsselweg", () => {
  const byTable = new Map(ENCRYPTED_SPECIAL_COLUMNS.map((s) => [s.table, s]));
  // network_overview hat kein `id` — der Primärschlüssel ist location_id (Migration 001).
  assert.deepEqual(byTable.get("network_overview"), {
    table: "network_overview", column: "domaenen_admin_passwort", key: "location_id", via: "customer",
  });
  assert.deepEqual(byTable.get("rmm_enrollment_profiles"), {
    table: "rmm_enrollment_profiles", column: "token_enc", key: "id", via: "customer",
  });
  // wlans hat KEIN customer_id — genau der Eintrag, der in der alten Stichprobe fehlte.
  assert.deepEqual(byTable.get("wlans"), { table: "wlans", column: "passwort", key: "id", via: "location" });
  for (const spec of ENCRYPTED_SPECIAL_COLUMNS) {
    assert.ok(spec.table && spec.column && spec.key, `unvollständiger Eintrag: ${JSON.stringify(spec)}`);
    assert.ok(["customer", "location"].includes(spec.via), `unbekannter Schlüsselweg in ${spec.table}`);
  }
});

test("encryptedSampleRows: wlans wird über den Standort gelesen, nie über customer_id", async () => {
  const seen = [];
  const pool = {
    async query(sql) {
      seen.push(sql.replace(/\s+/g, " ").trim());
      return { rows: [] };
    },
  };
  await encryptedSampleRows(pool, ENCRYPTED_SPECIAL_COLUMNS.find((s) => s.table === "wlans"), 3);
  assert.match(seen[0], /JOIN locations l ON l\.id = t\.location_id/);
  assert.match(seen[0], /SELECT l\.customer_id AS customer_id/);
  // Ohne den eigenen Zweig hätte die Stichprobe auf wlans an der fehlenden Spalte scheitern müssen.
  assert.ok(!/FROM wlans WHERE/.test(seen[0]));

  await encryptedSampleRows(pool, { table: "licenses", column: "bemerkung_user_passwort", key: "id", via: "customer" }, 3);
  assert.match(seen[1], /SELECT customer_id, bemerkung_user_passwort AS v FROM licenses/);

  // Das Limit ist immer eine Zahl, nie durchgereichter Text.
  await encryptedSampleRows(pool, ENCRYPTED_SPECIAL_COLUMNS[1], "3; DROP TABLE customers");
  assert.match(seen[2], /LIMIT 3$/);
});

test("beide Verwender in server.js holen die Liste an genau einer Stelle", () => {
  // Seit Welle 3 (M7): gesamter Server-Quelltext (server.js + routes/ + rmm/, test/server-source.js).
  const src = require("./test/server-source").serverSource();

  // Genau eine Definition, und sie delegiert an die gemeinsame Quelle.
  const defs = src.match(/function takeoverEncryptedColumns\(\)/g) || [];
  assert.equal(defs.length, 1, "takeoverEncryptedColumns darf es nur einmal geben");
  assert.match(src, /function takeoverEncryptedColumns\(\)\s*\{\s*return centralCustomers\.encryptedColumnsFor\((deps\.)?RECORD_TYPE_REGISTRY\);\s*\}/);

  // Verwender 1: der Selbsttest beim Start (frueher eine eigene `probes`-Liste).
  const selfTest = src.slice(src.indexOf("async function encryptionSelfTest()"), src.indexOf("async function initDb()"));
  assert.ok(selfTest.length > 0, "encryptionSelfTest nicht gefunden");
  assert.match(selfTest, /for \(const spec of takeoverEncryptedColumns\(\)\)/);
  assert.ok(!/const probes = \[/.test(selfTest), "die alte handgepflegte probes-Liste ist wieder da");

  // Verwender 2 und 3: Vorschau und Umschlüsselung der Übernahme.
  assert.match(src, /countEncryptedForTakeover\(db, takeoverEncryptedColumns\(\), sourceId\)/);
  assert.match(src, /rekeyEncryptedForTakeover\(client, takeoverEncryptedColumns\(\), sourceId, targetId\)/);

  // Keine zweite handgepflegte Liste: ein Paar {table, field} war die Form der alten probes,
  // {table, column} die der Spaltenliste. Beide gehoeren ausschliesslich nach central-customers.js.
  assert.ok(!/\{\s*table:\s*"[a-z_]+",\s*field:\s*"/.test(src), "handgepflegtes {table, field}-Paar in server.js");
  assert.ok(!/\{\s*table:\s*"[a-z_]+",\s*column:\s*"/.test(src), "handgepflegtes {table, column}-Paar in server.js");
});

// Migration 021: `providers` heisst jetzt `providers_legacy` und ist Archiv. Stuende der
// Datensatztyp weiter in der Registry, liefe der Startselbsttest gegen eine Tabelle, die es nicht
// mehr gibt (genau die Warnung "relation providers does not exist" aus dem ersten Rollout), und
// die Uebernahme wuerde ein Archiv umschluesseln, das niemand mehr entschluesselt.
test("weder die Registry noch die Umschluesselung fassen die Legacy-Tabellen an", () => {
  // Seit Welle 3 (M7): gesamter Server-Quelltext (server.js + routes/ + rmm/, test/server-source.js).
  const src = require("./test/server-source").serverSource();
  assert.ok(!/table:\s*"providers"/.test(src), "registerRecordType(providers) ist wieder da");
  // Nur echte Abfragen, nicht die Kommentare, die erklaeren WARUM die Tabellen noch da sind.
  assert.ok(
    !/(FROM|INTO|UPDATE|JOIN|TABLE)\s+(providers|providers_legacy|notes|notes_legacy|note_steps|note_steps_legacy)\b/.test(src),
    "server.js fragt eine entfallene oder archivierte Tabelle ab"
  );
  // Die eine verbliebene Zugangs-Registrierung traegt die beiden neuen Felder.
  assert.match(src, /table:\s*"access_credentials",[\s\S]{0,400}?"kategorie",\s*"kundennummer"/);
});
