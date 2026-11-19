// Gemeinsame Bausteine der Export-Route GET /api/internal/audit-export (P12 „protokoll"):
// Geheimnis-Scrubber, IP-Präfix, Feld-Allowlist, 1-KB-Grenze, Cursor, Aufrufer-Allowlist.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const L = require("@emha/stack-core/audit-export");

test("scrubText: Schlüsselwort mit : oder = verliert den Wert", () => {
  assert.equal(L.scrubText("Passwort: Geheim123!"), "Passwort: [entfernt]");
  assert.equal(L.scrubText("password=hunter2 weiter"), "password=[entfernt] weiter");
  assert.equal(L.scrubText("api_key: abcd"), "api_key: [entfernt]");
  assert.equal(L.scrubText("Token = 'x y z'"), "Token = [entfernt]");
});

test("scrubText: Schlüsselwort + Leerzeichen nur, wenn der Wert nach Geheimnis aussieht", () => {
  assert.equal(L.scrubText("PIN 4711"), "PIN [entfernt]");
  assert.equal(L.scrubText("Passwort geändert"), "Passwort geändert");
  assert.equal(L.scrubText("Token für die API erstellt"), "Token für die API erstellt");
});

test("scrubText: Stichwort nach Unterstrich/Bindestrich und mit Füllwort (wie P8, Review Welle C)", () => {
  assert.equal(L.scrubText("SMTP_PASSWORD=Mail#2026"), "SMTP_PASSWORD=[entfernt]");
  assert.equal(L.scrubText("WLAN-Passwort: Gast2026"), "WLAN-Passwort: [entfernt]");
  assert.equal(L.scrubText("Kennwort neu: Hallo123"), "Kennwort neu: [entfernt]");
  assert.equal(L.scrubText("Das Passwort lautet: Herbst-2026"), "Das Passwort lautet: [entfernt]");
  assert.equal(L.scrubText("Das Passwort ist Xy7#kLm9"), "Das Passwort ist [entfernt]");
  assert.equal(L.scrubText("Passwortrichtlinie geändert"), "Passwortrichtlinie geändert");
  assert.equal(L.scrubText("Das Passwort ist zurückgesetzt"), "Das Passwort ist zurückgesetzt");
});

test("scrubText: URL-Zugangsdaten, PEM-Block, Lizenzschlüssel, lange Zufallsfolge", () => {
  assert.equal(L.scrubText("ftp://admin:geheim@host.example.test/x"), "ftp://admin:[entfernt]@host.example.test/x");
  assert.equal(L.scrubText("a -----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY----- b"), "a [entfernt] b");
  assert.equal(L.scrubText("Schlüssel ABCDE-12345-FGHIJ-67890-KLMNO"), "Schlüssel [entfernt]");
  assert.equal(L.scrubText("Wert Zx9qL2mN8vB4kR7tY1wE5uI3oP6a fertig"), "Wert [entfernt] fertig");
});

test("scrubText: keine Fehltreffer auf Sätze, Hostnamen, IPs, Ticketnummern, Mails, UUIDs, Pfade", () => {
  const keep = [
    "Gerät server01.kunde-gmbh.de neu gestartet",
    "Ticket T-2026-00123 zugewiesen",
    "Mail an max.mustermann@beispiel.example",
    "Kunde 3f2b8c1e-9a4d-4e7b-8c2a-1b2c3d4e5f60 geändert",
    "Route /api/v1/tickets/12345/comments/67890/attachments",
    "Kundenstammeinstellungen gespeichert",
    "Bericht-2026-09-monatlich-final.pdf erzeugt",
  ];
  for (const s of keep) assert.equal(L.scrubText(s), s, s);
});

test("maskIp/maskIpsInText: höchstens /24 bzw. /48", () => {
  assert.equal(L.maskIp("192.168.10.77"), "192.168.10.0/24");
  assert.equal(L.maskIp("::ffff:10.1.2.3"), "10.1.2.0/24");
  assert.equal(L.maskIp("2001:db8:abcd:12::1"), "2001:db8:abcd::/48");
  assert.equal(L.maskIp("10.1.2.0/24"), "10.1.2.0/24");
  assert.equal(L.maskIp("kein ip"), "");
  assert.equal(L.maskIpsInText("von 10.0.0.5 nach 10.0.1.9"), "von 10.0.0.0/24 nach 10.0.1.0/24");
  assert.equal(L.maskIpsInText("Netz 10.0.0.0/24 bleibt"), "Netz 10.0.0.0/24 bleibt");
  assert.equal(L.maskIpsInText("Version 2.7.3 bleibt"), "Version 2.7.3 bleibt");
});

test("isSecretField: Namen mit password/secret/token/key fallen weg", () => {
  for (const n of ["password", "smtp_pass", "clientSecret", "api_token", "apiKey", "key_id", "Kennwort", "geheimnis"]) assert.ok(L.isSecretField(n), n);
  for (const n of ["status", "assignee", "title", "summary", "kind"]) assert.ok(!L.isSecretField(n), n);
});

test("cleanDetail: Allowlist, Geheimnisfelder auch verschachtelt und in Diff-Listen, Scrub in Werten", () => {
  const d = L.cleanDetail(
    {
      summary: "Passwort: abc123",
      intern: "darf nicht mit",
      diff: [{ field: "password", from: "a", to: "b" }, { field: "ort", from: "Ulm", to: "Neu-Ulm" }],
      nested: { token: "x", ok: "ja", ip: "10.0.0.7" },
    },
    ["summary", "diff", "nested"]
  );
  assert.equal(d.summary, "Passwort: [entfernt]");
  assert.equal(d.intern, undefined);
  assert.deepEqual(d.diff, [{ field: "ort", from: "Ulm", to: "Neu-Ulm" }]);
  assert.deepEqual(d.nested, { ok: "ja", ip: "10.0.0.0/24" });
});

test("cleanDetail: höchstens 1 KB, mit Kürzungsmarke", () => {
  const big = {};
  for (let i = 0; i < 40; i++) big["f" + i] = "x".repeat(200);
  const d = L.cleanDetail(big);
  assert.ok(Buffer.byteLength(JSON.stringify(d)) <= L.DETAIL_MAX_BYTES);
  assert.equal(d._gekuerzt, true);
});

test("normalizeEntry: Normalform mit Längengrenzen und Millisekunden", () => {
  const e = L.normalizeEntry(
    { sourceId: "audit_log:5", ts: "2026-10-01T10:00:00Z", actorRaw: "a@b.example", customerCentralId: "c-1", entityType: "device", entityId: 7, action: "update", detail: { a: 1 } },
    { app: "doku" }
  );
  assert.deepEqual(e, {
    sourceId: "audit_log:5", ts: Date.parse("2026-10-01T10:00:00Z"), app: "doku", actorRaw: "a@b.example",
    customerCentralId: "c-1", entityType: "device", entityId: "7", action: "update", detail: { a: 1 },
  });
  assert.equal(L.normalizeEntry({ sourceId: "x:1", ts: 1700000000, action: "a" }, { app: "x" }).ts, 1700000000000);
  assert.equal(L.normalizeEntry({ sourceId: "x:1", ts: 1, action: "a" }, { app: "x" }).customerCentralId, null);
});

test("validateEntry: lehnt kaputte Zeilen ab", () => {
  const ok = L.normalizeEntry({ sourceId: "t:1", ts: Date.now(), action: "a" }, { app: "tickets" });
  assert.equal(L.validateEntry(ok, "tickets"), null);
  assert.ok(L.validateEntry({ ...ok, app: "doku" }, "tickets"));
  assert.ok(L.validateEntry({ ...ok, sourceId: "" }, "tickets"));
  assert.ok(L.validateEntry({ ...ok, ts: "gestern" }, "tickets"));
  assert.ok(L.validateEntry({ ...ok, detail: { x: "y".repeat(3000) } }, "tickets"));
  assert.ok(L.validateEntry(null, "tickets"));
});

test("Cursor: Hin- und Rückweg, ungültige Formen", () => {
  const c = L.encodeCursor({ ticket_events: 12, history: "2026-10-01T00:00:00Z|ab" });
  assert.deepEqual(L.decodeCursor(c), { ticket_events: 12, history: "2026-10-01T00:00:00Z|ab" });
  assert.deepEqual(L.decodeCursor(""), {});
  assert.equal(L.decodeCursor("%%%"), null);
  assert.equal(L.decodeCursor(L.encodeCursor({ "Böse Taste": 1 })), null);
  assert.equal(L.decodeCursor(L.encodeCursor({ a: -1 })), null);
  assert.equal(L.decodeCursor(Buffer.from("[1,2]").toString("base64url")), null);
});

test("parseQuery: Grenzen und unbekannte Tabellen", () => {
  assert.deepEqual(L.parseQuery({}, { tables: ["audit_log"] }), { cursor: {}, limit: 500 });
  assert.equal(L.parseQuery({ limit: "9999" }, { tables: ["audit_log"] }).limit, 500);
  assert.equal(L.parseQuery({ limit: "3" }, { tables: ["audit_log"] }).limit, 3);
  assert.ok(L.parseQuery({ limit: "abc" }, { tables: ["audit_log"] }).error);
  assert.ok(L.parseQuery({ since: ["a", "b"] }, { tables: ["audit_log"] }).error);
  assert.ok(L.parseQuery({ since: L.encodeCursor({ fremd: 1 }) }, { tables: ["audit_log"] }).error);
});

test("callerAllowed: nur Token-Aufrufer bzw. geprüfte Kundenstamm-Kennung, Kopfzeilen zählen nicht mehr", () => {
  const req = (o) => ({ ...o, get: (h) => (o.headers || {})[h.toLowerCase()] });
  assert.equal(L.callerAllowed(req({ serviceCaller: "settings" })), true);
  assert.equal(L.callerAllowed(req({ serviceCaller: "tickets", headers: { "x-stack-caller": "settings" } })), false);
  assert.equal(L.callerAllowed(req({ stackCaller: { app: "settings", verified: true } })), true);
  assert.equal(L.callerAllowed(req({ headers: { "x-stack-caller": "Settings" } })), false, "unbestätigter Name zählt seit vf-w3b-auth nicht");
  assert.equal(L.callerAllowed(req({ headers: { "x-origin-app": "doku" } })), false);
  assert.equal(L.callerAllowed(req({})), false);
});

test("pageSources: füllt die Seite Tabelle für Tabelle, Cursor je Tabelle, hasMore", async () => {
  const mk = (table, ids) => ({
    table,
    start: 0,
    fetch: (after, room) => ids.filter((i) => i > after).slice(0, room).map((id) => ({ id })),
    cursorOf: (r) => r.id,
    map: (r) => (r.id === 2 ? null : { sourceId: `${table}:${r.id}`, ts: 1000 + r.id, action: "x" }),
  });
  const p1 = await L.pageSources({}, 3, [mk("a", [1, 2, 3, 4]), mk("b", [1])]);
  assert.deepEqual(p1.entries.map((e) => e.sourceId), ["a:1", "a:3"]);
  assert.deepEqual(p1.cursor, { a: 3 });
  assert.equal(p1.hasMore, true);
  const p2 = await L.pageSources(p1.cursor, 3, [mk("a", [1, 2, 3, 4]), mk("b", [1])]);
  assert.deepEqual(p2.entries.map((e) => e.sourceId), ["a:4", "b:1"]);
  assert.deepEqual(p2.cursor, { a: 4, b: 1 });
  assert.equal(p2.hasMore, false);
});

test("createExportHandler: 404 ohne App-Prüfung, 403 fremder Aufrufer, 400 kaputter Cursor, 200 Normalform", async () => {
  const sources = [{ table: "t", start: 0, fetch: () => [{ id: 1 }], cursorOf: (r) => r.id, map: () => ({ sourceId: "t:1", ts: 5, action: "a", detail: { secret: "x", ok: 1 } }) }];
  const h = L.createExportHandler({ app: "demo", auth: (req) => req.ok, sources });
  const run = async (req) => {
    const out = { status: 200, headers: {} };
    const res = {
      status(s) { out.status = s; return this; },
      set(k, v) { out.headers[k] = v; return this; },
      json(b) { out.body = b; return this; },
      end() { return this; },
    };
    await h({ query: {}, get: () => "", ...req }, res, (err) => { throw err; });
    return out;
  };
  assert.equal((await run({ ok: false })).status, 404);
  assert.equal((await run({ ok: true })).status, 403);
  assert.equal((await run({ ok: true, serviceCaller: "settings", query: { since: "%%" } })).status, 400);
  const ok = await run({ ok: true, serviceCaller: "settings" });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["Cache-Control"], "no-store");
  assert.deepEqual(ok.body.entries[0].detail, { ok: 1 });
  assert.equal(ok.body.app, "demo");
  assert.deepEqual(L.decodeCursor(ok.body.cursor), { t: 1 });
});
