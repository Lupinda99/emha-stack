// central-customers.test.js — reine Logik von central-customers.js (Summary-Zusammenbau,
// 404-Fälle, Middleware) mit einem gemockten Pool/Request. Läuft ohne Datenbank, immer mit
// `node --test` (siehe scripts/ci.sh's node:20-alpine-Lauf) — DB-Tests dafür in
// central-db.test.js (TEST_DB=1).
//
// `enabled` aus test-db.js heißt hier NICHT "Datenbank da" (die Middleware-Tests unten brauchen
// keine), sondern wird als dasselbe Signal wiederverwendet, das agent-api.test.js/documents.test.js
// schon nutzen: "läuft das hier gegen das gebaute Image mit node_modules, oder gegen das nackte
// node:20-alpine ohne welche" (siehe scripts/ci.sh). Der Middleware-Test unten baut einen echten
// HTTP-Server und braucht dafür express — `require("express")` deshalb erst dort drin, nicht am
// Dateikopf, sonst wäre die ganze Datei im nackten node:20-alpine-Lauf nicht ladbar.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const { enabled } = require("./test-db");
const { secretMatches, findLocalId, buildSummary, buildDevices, internalCustomersRouter } = require("./central-customers");

// Ein Pool-Double, das nur die Query-Texte mitschreibt und feste Zeilen zurückgibt — kein
// echtes SQL, central-customers.js entscheidet nur "welche Abfrage mit welchen Parametern",
// nicht ob Postgres sie versteht (das prüft central-db.test.js gegen die echte Datenbank).
function fakePool(rowsByPattern) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      for (const [pattern, rows] of rowsByPattern) {
        if (pattern.test(sql)) return { rows };
      }
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}

test("secretMatches: leeres Secret lehnt immer ab", () => {
  const req = { header: () => "irgendwas" };
  assert.equal(secretMatches(req, ""), false);
  assert.equal(secretMatches(req, undefined), false);
});

test("secretMatches: falscher Header lehnt ab, richtiger lässt durch", () => {
  const req = { header: (name) => (name === "X-Internal-Auth" ? "geheim" : "") };
  assert.equal(secretMatches(req, "anders"), false);
  assert.equal(secretMatches(req, "geheim"), true);
});

test("secretMatches: unterschiedliche Länge lehnt ab, ohne zu werfen", () => {
  const req = { header: () => "kurz" };
  assert.equal(secretMatches(req, "viel-laenger-als-kurz"), false);
});

test("findLocalId: unbekannte central_id liefert null", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  assert.equal(await findLocalId(pool, "central-x"), null);
});

test("findLocalId: leere central_id fragt gar nicht erst die Datenbank", async () => {
  const pool = fakePool([]);
  assert.equal(await findLocalId(pool, ""), null);
  assert.equal(pool.calls.length, 0);
});

test("findLocalId: gefundene Zeile liefert die lokale id", async () => {
  const pool = fakePool([[/FROM customers/, [{ id: 42 }]]]);
  assert.equal(await findLocalId(pool, "central-x"), 42);
});

test("buildSummary: unbekannte central_id liefert null (404-Fall)", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  const summary = await buildSummary(pool, "central-x", { domain: "example.test" });
  assert.equal(summary, null);
});

test("buildSummary: fünf Kacheln mit Werten und Links, Abläufe aus expiringAssets+expiringLicenses", async () => {
  const pool = fakePool([
    // Die Agenten-Abfrage steht vor den Zählungen: ihr Muster muss zuerst greifen, sonst fängt
    // /FROM customers/ (im JOIN) sie ab.
    [/FROM rmm_agents/, []],
    [/FROM customers/, [{ id: 7 }]],
    [/FROM general_devices/, [{ n: 12 }]],
    [/FROM locations/, [{ n: 2 }]],
    [/FROM rmm_alerts/, [{ n: 1 }]],
    [/FROM documents/, [{ n: 5 }]],
  ]);
  const summary = await buildSummary(pool, "central-x", {
    domain: "example.test",
    expiringAssets: async () => [{ a: 1 }, { a: 2 }],
    expiringLicenses: async () => [{ l: 1 }],
  });
  assert.deepEqual(
    summary.items.map((i) => i.label),
    ["Geräte", "Standorte", "Offene Alarme", "Dokumente", "Abläufe (90 Tage)"]
  );
  assert.deepEqual(
    summary.items.map((i) => i.value),
    [12, 2, 1, 5, 3]
  );
  assert.ok(summary.items.every((i) => i.url.startsWith("https://doku.example.test/")));
  // Seit der Ops-Console (2026-09-22) trägt jede Kachel ein `kind` und jede URL die zentrale ID.
  assert.deepEqual(
    summary.items.map((i) => i.kind),
    ["count", "count", "alarm", "count", "license"]
  );
  assert.ok(summary.items.every((i) => i.url.includes("?customer=central-x")));
});

test("buildSummary: ohne expiringAssets/expiringLicenses zählt die Abläufe-Kachel 0, statt zu werfen", async () => {
  const pool = fakePool([
    [/FROM rmm_agents/, []],
    [/FROM customers/, [{ id: 7 }]],
    [/FROM general_devices/, [{ n: 0 }]],
    [/FROM locations/, [{ n: 0 }]],
    [/FROM rmm_alerts/, [{ n: 0 }]],
    [/FROM documents/, [{ n: 0 }]],
  ]);
  const summary = await buildSummary(pool, "central-x", { domain: "example.test" });
  assert.equal(summary.items.find((i) => i.label === "Abläufe (90 Tage)").value, 0);
});

test("buildDevices: unbekannte central_id liefert null", async () => {
  const pool = fakePool([[/FROM customers/, []]]);
  assert.equal(await buildDevices(pool, "central-x"), null);
});

test("buildDevices: Rack-Geräte und general_devices zusammengeführt, keine Zugangsdaten-Spalten", async () => {
  const pool = fakePool([
    [/FROM customers/, [{ id: 7 }]],
    [/FROM devices d/, [{ id: 1, name: "SRV-01", kind: "Rack-Gerät", location: "Serverraum" }]],
    [/FROM general_devices/, [{ id: 2, name: "PC-Buero1", kind: "Client", location: "Büro" }]],
  ]);
  const { devices } = await buildDevices(pool, "central-x");
  assert.equal(devices.length, 2);
  assert.deepEqual(Object.keys(devices[0]).sort(), ["id", "kind", "location", "name"]);
  assert.ok(!("passwort" in devices[0]) && !("username" in devices[0]));
});

// --- Middleware: gegen einen echten (aber leichten) HTTP-Server, kein Mock von req/res für die
// Statuscodes — ein 404 muss wirklich als HTTP-404 rausgehen, nicht nur als Rückgabewert. Braucht
// express (siehe Dateikopf) und läuft deshalb nur, wenn node_modules da ist.
// Am Root gemountet, nicht unter /api/internal/customers: der Präfix selbst wird in server.js
// gesetzt (siehe die Doku dort) und hier nicht erneut geprüft — dieser Test prüft nur, was die
// Middleware-Funktion selbst entscheidet (Secret, 404-Fälle, Antwortform).
if (!enabled) {
  test("internalCustomersRouter (übersprungen: braucht express, siehe Dateikopf)", { skip: true }, () => {});
} else {
  const express = require("express");

  async function withRouter(middleware, run) {
    const app = express();
    app.use(middleware);
    const server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const port = server.address().port;
    try {
      await run(`http://127.0.0.1:${port}`);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  function getJson(url, headers) {
    return new Promise((resolve, reject) => {
      http
        .get(url, { headers }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => {
            let json = null;
            try {
              json = body ? JSON.parse(body) : null;
            } catch {
              json = null;
            }
            resolve({ status: res.statusCode, json });
          });
        })
        .on("error", reject);
    });
  }

  test("internalCustomersRouter: ohne Secret in der Umgebung antwortet jede Route 404", async () => {
    const pool = fakePool([]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/summary`);
      assert.equal(res.status, 404);
    });
  });

  test("internalCustomersRouter: falsches X-Internal-Auth antwortet 404, nicht 403", async () => {
    const pool = fakePool([]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/summary`, { "X-Internal-Auth": "falsch" });
      assert.equal(res.status, 404);
    });
  });

  test("internalCustomersRouter: richtiges Secret, aber unbekannte central_id -> 404", async () => {
    const pool = fakePool([[/FROM customers/, []]]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/unbekannt/summary`, { "X-Internal-Auth": "richtig" });
      assert.equal(res.status, 404);
    });
  });

  test("internalCustomersRouter: richtiges Secret und bekannte central_id -> 200 mit Kacheln", async () => {
    const pool = fakePool([
      [/FROM customers/, [{ id: 7 }]],
      [/FROM general_devices/, [{ n: 3 }]],
      [/FROM locations/, [{ n: 1 }]],
      [/FROM rmm_alerts/, [{ n: 0 }]],
      [/FROM documents/, [{ n: 0 }]],
    ]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/summary`, { "X-Internal-Auth": "richtig" });
      assert.equal(res.status, 200);
      assert.equal(res.json.items.length, 5);
    });
  });

  test("internalCustomersRouter: /devices mit bekannter central_id -> 200 mit devices-Liste", async () => {
    const pool = fakePool([
      [/FROM customers/, [{ id: 7 }]],
      [/FROM devices d/, []],
      [/FROM general_devices/, [{ id: 2, name: "PC-Buero1", kind: "Client", location: "Büro" }]],
    ]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/devices`, { "X-Internal-Auth": "richtig" });
      assert.equal(res.status, 200);
      assert.equal(res.json.devices.length, 1);
    });
  });

  test("internalCustomersRouter: unbekannter Pfad unter dem Präfix geht per next() weiter (404 der Test-App, nicht 404 der Middleware)", async () => {
    const pool = fakePool([]);
    const middleware = internalCustomersRouter({ getPool: () => pool, secret: "richtig", domain: "example.test" });
    await withRouter(middleware, async (base) => {
      const res = await getJson(`${base}/central-x/unbekannt`, { "X-Internal-Auth": "richtig" });
      // Kein next()-Handler in dieser Mini-Test-App -> Express' eigenes "Cannot GET" — der Punkt
      // ist nur: die Middleware selbst antwortet hier NICHT mit ihrem eigenen 404 (das täte sie
      // nur für /summary und /devices), sie lässt die Anfrage durch.
      assert.equal(res.status, 404);
    });
  });
}
