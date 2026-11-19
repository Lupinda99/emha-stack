// Zuordnung „Absender-E-Mail → Kunde". Reine Logik gegen eine Datenbank im Speicher.
// lookupCustomerByEmail ist async: seit der Anbindung an den zentralen Kundenstamm fragt sie
// zuerst dort nach (nur wenn `opts.secret` gesetzt ist), erst danach lokal. Die Tests unten ohne
// `opts` decken die rein lokale Suche ab (wie vor dem Kundenstamm); die Tests am Ende decken die
// zentrale Suche und ihren Rückfall auf lokal ab.
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { openDb, migrate } = require("../lib/db");
const { lookupCustomerByEmail, normalizeEmail } = require("../lib/customer-lookup");

function fixture() {
  const db = openDb(":memory:");
  migrate(db);
  const insert = db.prepare("INSERT INTO customers (id, name, contact_email, created_at) VALUES (?, ?, ?, 0)");
  insert.run(90, "Musterbau GmbH", "it@musterbau.example");
  insert.run(91, "Zahnarztpraxis Dr. Beispiel", "praxis@dr-beispiel.example");
  insert.run(92, "Kanzlei Muster & Partner", "kanzlei@muster-partner.example");
  insert.run(93, "Erste Privatkundin", "kundin@gmail.com");
  insert.run(94, "Zweite Privatkundin", "andere@gmail.com");
  db.prepare("INSERT INTO tickets (id, number, customer_id, title, reporter_email, created_at, updated_at) VALUES (1, 1001, 91, 'Alt', 'empfang@dr-beispiel.example', 100, 100)").run();
  db.prepare("INSERT INTO tickets (id, number, customer_id, title, reporter_email, created_at, updated_at) VALUES (2, 1002, 92, 'Neuer', 'empfang@dr-beispiel.example', 200, 200)").run();
  return db;
}

test("Adressen werden normalisiert, Unsinn liefert nichts", () => {
  assert.equal(normalizeEmail("  Petra@Musterbau.Example "), "petra@musterbau.example");
  assert.equal(normalizeEmail("ohne-at"), "");
  assert.equal(normalizeEmail(null), "");
  assert.equal(normalizeEmail("x".repeat(300) + "@a.b"), "");
});

test("Exakte Kontakt-E-Mail des Kunden gewinnt", async () => {
  const db = fixture();
  const hit = await lookupCustomerByEmail(db, "IT@Musterbau.example");
  assert.equal(hit.customerId, 90);
  assert.equal(hit.source, "kontakt");
});

test("Melder-E-Mail aus der Historie: das jüngste Ticket entscheidet", async () => {
  const db = fixture();
  const hit = await lookupCustomerByEmail(db, "empfang@dr-beispiel.example");
  assert.equal(hit.customerId, 92);
  assert.equal(hit.source, "historie");
});

test("Gleiche Firmendomain zählt, wenn sie eindeutig ist", async () => {
  const db = fixture();
  const hit = await lookupCustomerByEmail(db, "buchhaltung@musterbau.example");
  assert.equal(hit.customerId, 90);
  assert.equal(hit.source, "domain");
});

test("Freemail-Domains und mehrdeutige Domains ergeben keinen Treffer", async () => {
  const db = fixture();
  assert.equal(await lookupCustomerByEmail(db, "jemand@gmail.com"), null);
  db.prepare("INSERT INTO customers (id, name, contact_email, created_at) VALUES (95, 'Zweigstelle', 'zweig@musterbau.example', 0)").run();
  assert.equal(await lookupCustomerByEmail(db, "neu@musterbau.example"), null);
});

test("Unbekannte Adresse: null, damit der Sammelkunde greift", async () => {
  const db = fixture();
  assert.equal(await lookupCustomerByEmail(db, "niemand@voellig-fremd.example"), null);
  assert.equal(await lookupCustomerByEmail(db, ""), null);
});

// --- Zentraler Kundenstamm zuerst ----------------------------------------------------------------
// `opts.fetchImpl` ersetzt fetch komplett — kein echter Kundenstamm nötig, nur eine Fake-Antwort
// im Shape von GET /api/internal/lookup?email= (siehe docs/superpowers/specs/…-design.md).
function fakeFetch(handler) {
  return async (url) => handler(String(url));
}
function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("Zentraler Treffer gewinnt vor der lokalen Suche, wenn die Zeile schon per central_id bekannt ist", async () => {
  const db = fixture();
  db.prepare("INSERT INTO customers (id, name, central_id, contact_email, created_at) VALUES (96, 'Zentral GmbH', 'c-zentral-1', NULL, 0)").run();
  const fetchImpl = fakeFetch((url) => {
    assert.match(url, /\/api\/internal\/lookup\?email=/);
    return jsonResponse(200, { customer: { id: "c-zentral-1" } });
  });
  const hit = await lookupCustomerByEmail(db, "wer-auch-immer@zentral.example", { baseUrl: "http://customers:3000", secret: "geheim", fetchImpl });
  assert.equal(hit.customerId, 96);
  assert.equal(hit.source, "zentral");
});

test("Zentraler Treffer ohne lokale Zeile: pull() zieht sie nach, danach greift sie", async () => {
  const db = fixture();
  const fetchImpl = fakeFetch(() => jsonResponse(200, { customer: { id: "c-neu-1" } }));
  let pulled = false;
  const pull = async () => {
    pulled = true;
    db.prepare("INSERT INTO customers (id, name, central_id, created_at) VALUES (97, 'Frisch gepullt GmbH', 'c-neu-1', 0)").run();
  };
  const hit = await lookupCustomerByEmail(db, "kontakt@frisch.example", { baseUrl: "http://customers:3000", secret: "geheim", fetchImpl, pull });
  assert.equal(pulled, true);
  assert.equal(hit.customerId, 97);
  assert.equal(hit.source, "zentral");
});

test("Kundenstamm nicht erreichbar oder ohne Treffer: Rückfall auf die lokale Suche", async () => {
  const db = fixture();
  const unreachable = fakeFetch(() => { throw new Error("ECONNREFUSED"); });
  const hitFallback = await lookupCustomerByEmail(db, "it@musterbau.example", { baseUrl: "http://customers:3000", secret: "geheim", fetchImpl: unreachable });
  assert.equal(hitFallback.customerId, 90);
  assert.equal(hitFallback.source, "kontakt");

  const noHit = fakeFetch(() => jsonResponse(404, { error: "Nicht gefunden" }));
  const hitNone = await lookupCustomerByEmail(db, "niemand@voellig-fremd.example", { baseUrl: "http://customers:3000", secret: "geheim", fetchImpl: noHit });
  assert.equal(hitNone, null);
});

test("Ohne opts.secret wird kein Netzaufruf gemacht (rein lokal wie vor dem Kundenstamm)", async () => {
  const db = fixture();
  const fetchImpl = () => { throw new Error("darf nicht aufgerufen werden"); };
  const hit = await lookupCustomerByEmail(db, "it@musterbau.example", { fetchImpl });
  assert.equal(hit.customerId, 90);
  assert.equal(hit.source, "kontakt");
});
