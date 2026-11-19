// Gemeinsamer Exportvertrag (Paket P13 on-offboarding): customers/client/customer-export-kit.js.
// Dieselbe Datei liegt byte-identisch in den exportierenden Apps (Wächter:
// scripts/test/customer-export-kit-copies.test.js) — hier wird die Logik einmal geprüft.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");

const KIT = require("@emha/stack-core/customer-export-kit");

test("parseCentralId: nur Kennungen aus Hex und Bindestrich", () => {
  assert.equal(KIT.parseCentralId("3f2a9c1e-0000-4000-8000-1234567890ab"), "3f2a9c1e-0000-4000-8000-1234567890ab");
  assert.equal(KIT.parseCentralId("  abcdef12  "), "abcdef12");
  assert.equal(KIT.parseCentralId(""), null);
  assert.equal(KIT.parseCentralId("abc"), null);
  assert.equal(KIT.parseCentralId("../etc/passwd"), null);
  assert.equal(KIT.parseCentralId("1 OR 1=1"), null);
  assert.equal(KIT.parseCentralId(["a", "b"]), null);
});

test("isCustomersCaller: nur der per Token bestätigte Kundenstamm", () => {
  // serviceCaller setzt die Token-Prüfung (serviceAuth); Absender-Header allein zählen nicht mehr.
  const req = (caller, h = {}) => ({ serviceCaller: caller, get: (n) => h[n.toLowerCase()] });
  assert.equal(KIT.isCustomersCaller(req("customers")), true);
  assert.equal(KIT.isCustomersCaller(req("doku")), false);
  assert.equal(KIT.isCustomersCaller(req(undefined, { "x-origin-app": "customers" })), false);
  assert.equal(KIT.isCustomersCaller(req(undefined, { "x-stack-caller": "customers" })), false);
  assert.equal(KIT.isCustomersCaller(req("doku", { "x-origin-app": "customers" })), false);
  assert.equal(KIT.isCustomersCaller(req(undefined)), false);
});

test("createExportLimiter: 3 je Kunde und Stunde, danach Retry-After", () => {
  let now = 1_000_000;
  const take = KIT.createExportLimiter({ now: () => now });
  assert.equal(take("a").ok, true);
  assert.equal(take("a").ok, true);
  assert.equal(take("a").ok, true);
  const blocked = take("a");
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfter > 0 && blocked.retryAfter <= 3600);
  assert.equal(take("b").ok, true, "anderer Kunde nicht betroffen");
  now += 3600 * 1000 + 1;
  assert.equal(take("a").ok, true, "nach einer Stunde wieder frei");
});

test("createExportLimiter: Obergrenze über alle Kunden", () => {
  const take = KIT.createExportLimiter({ perCustomer: 3, total: 4, now: () => 5 });
  for (const k of ["a", "b", "c", "d"]) assert.equal(take(k).ok, true);
  assert.equal(take("e").ok, false);
});

test("toCsv: BOM, Semikolon, Anführungszeichen, Formel-Schutz", () => {
  const csv = KIT.toCsv([{ a: "x;y", b: '"q"', c: "=SUMME(A1)" }, { a: null, b: 3, c: "-5" }], [["a", "Spalte A"], ["b", "B"], ["c", "C"]]);
  assert.ok(csv.startsWith("﻿"));
  const lines = csv.slice(1).split("\r\n");
  assert.equal(lines[0], "Spalte A;B;C");
  assert.equal(lines[1], '"x;y";"""q""";\'=SUMME(A1)');
  assert.equal(lines[2], ";3;'-5");
});

test("scrubText: entfernt Zugangsdaten, lässt normale Sätze stehen", () => {
  const positives = [
    ["Passwort: Sommer2024!", "Sommer2024!"],
    ["password=hunter22", "hunter22"],
    ["Kennwort Xy7#kLm9", "Xy7#kLm9"],
    ["PIN: 4711", "4711"],
    ["api_key=sk-test-abc", "sk-test-abc"],
    ["API Key: AbCdEf123456", "AbCdEf123456"],
    ["token: 9f8e7d6c5b", "9f8e7d6c5b"],
    ["secret=geheim1", "geheim1"],
    ["https://admin:Geheim123@router.example.test/", "Geheim123"],
    ["Lizenz ABCDE-12345-FGHIJ-67890-KLMNO", "ABCDE-12345-FGHIJ-67890-KLMNO"],
    ["Schlüssel dGhpcyBpcyBhIHZlcnkgbG9uZyBzZWNyZXQ0Mg==", "dGhpcyBpcyBhIHZlcnkgbG9uZyBzZWNyZXQ0Mg=="],
    ["-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBg\n-----END PRIVATE KEY-----", "MIIEvQIBADANBg"],
    ["WLAN pw: Gast2026", "Gast2026"],
    ["passwort=a1b2c3", "a1b2c3"],
    ["Password Tr0ub4dor&3", "Tr0ub4dor&3"],
    // Review Welle C: dieselben Muster wie P8 (tickets/lib/secret-scrub.js).
    ["SMTP_PASSWORD=Mail#2026", "Mail#2026"],
    ["Das Passwort ist Xy7#kLm9", "Xy7#kLm9"],
    ["Das neue Kennwort lautet: Herbst-2026", "Herbst-2026"],
    ["pwd: P@ss1", "P@ss1"],
    ["Zugriff ghp_aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6 eingerichtet", "ghp_aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF3hJ6"],
  ];
  for (const [input, secret] of positives) {
    const r = KIT.scrubText(input);
    assert.ok(!r.text.includes(secret), `nicht entfernt: ${input} → ${r.text}`);
    assert.ok(r.count >= 1, `nicht gezählt: ${input}`);
    assert.ok(r.text.includes("[entfernt]"));
  }
  const negatives = [
    "Das Passwort wurde zurückgesetzt, bitte neu anmelden.",
    "Drucker im 2. OG druckt nicht.",
    "Server srv-dc01.kunde.example.test antwortet nicht (10.0.0.12).",
    "Ticket T-2026-0042 an max.mustermann@example.test weitergeleitet.",
    "Kennung 3f2a9c1e-0000-4000-8000-1234567890ab im Kundenstamm.",
    "Datei Rechnungsvorlage_Endkunde_Version_2026_final.docx angehängt.",
    "Die PIN wurde vom Kunden geändert.",
    "Token wurde widerrufen.",
    "Bitte Passwort ändern lassen.",
    "Siehe https://wiki.example.test/anleitung/vpn-einrichten",
    "Passwort: siehe pass-App",
    "Das Passwort ist: abgelaufen.",
    "Angelegt 2026-10-01T12:00:00.000Z, Ticket T-1001, Tel. +49 731 1234567",
  ];
  for (const input of negatives) {
    const r = KIT.scrubText(input);
    assert.equal(r.text, input, `fälschlich geändert: ${input} → ${r.text}`);
    assert.equal(r.count, 0);
  }
});

test("scrubDeep: Zeichenketten in Objekten und Listen, zählt", () => {
  const counter = { count: 0 };
  const out = KIT.scrubDeep({ a: "Passwort: x1y2z3", b: ["ok", "pw=geheim9"], c: 5, d: null }, counter);
  assert.equal(out.a, "Passwort: [entfernt]");
  assert.equal(out.b[1], "pw=[entfernt]");
  assert.equal(out.c, 5);
  assert.equal(out.d, null);
  assert.equal(counter.count, 2);
});

test("safeSegment/safePath: keine Pfadausbrüche", () => {
  assert.equal(KIT.safeSegment("Schrank / Keller"), "Schrank _ Keller");
  assert.equal(KIT.safeSegment(".."), "datei");
  assert.equal(KIT.safeSegment(""), "datei");
  assert.equal(KIT.safePath("tickets/T-1.json"), true);
  assert.equal(KIT.safePath("anhänge/Bericht (1).pdf"), true);
  assert.equal(KIT.safePath("../x"), false);
  assert.equal(KIT.safePath("/abs"), false);
  assert.equal(KIT.safePath("a\\b"), false);
  assert.equal(KIT.safePath("a//b"), false);
  assert.equal(KIT.safePath(""), false);
});

test("Umschlag: Dateien, Kodierung, Grenzen, Rundreise über parseEnvelope", () => {
  const env = KIT.createEnvelope({ app: "tickets", version: "1.2.3", customer: "abcdef12" });
  env.addJson("tickets.json", { n: 1 });
  env.addText("readme.txt", "Hallo");
  env.addCsv("zeiten.csv", [{ m: 30 }], [["m", "Minuten"]]);
  env.addBinary("protokolle/P 1.pdf", Buffer.from("%PDF-1.4 x"), "application/pdf");
  env.skip("gross.bin", "zu groß");
  env.note("Hinweis");
  assert.equal(env.addJson("../böse.json", {}), false, "unsicherer Pfad abgelehnt");
  const body = JSON.parse(JSON.stringify(env.toJSON()));
  assert.equal(body.format, KIT.FORMAT);
  assert.equal(body.found, true);
  assert.equal(body.files.length, 4);
  assert.equal(body.skipped.length, 2);
  const parsed = KIT.parseEnvelope(body, { app: "tickets", customer: "abcdef12" });
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.value.files.find((f) => f.path === "protokolle/P 1.pdf").buffer.toString(), "%PDF-1.4 x");
  assert.deepEqual(JSON.parse(parsed.value.files.find((f) => f.path === "tickets.json").buffer.toString()), { n: 1 });
});

test("Umschlag: Datei über der Einzelgrenze wird übersprungen, nicht abgebrochen", () => {
  const env = KIT.createEnvelope({ app: "know", version: "1", customer: "abcdef12", maxFileBytes: 10, maxTotalBytes: 15 });
  assert.equal(env.addText("a.txt", "12345678901"), false);
  assert.equal(env.addText("b.txt", "1234567890"), true);
  assert.equal(env.addText("c.txt", "123456"), false, "Gesamtgrenze");
  const body = env.toJSON();
  assert.equal(body.files.length, 1);
  assert.deepEqual(body.skipped.map((s) => s.path), ["a.txt", "c.txt"]);
});

test("parseEnvelope: lehnt fremde App, fremden Kunden und kaputte Dateien ab", () => {
  const ok = KIT.createEnvelope({ app: "status", version: "1", customer: "abcdef12" });
  ok.addJson("monitore.json", []);
  const body = ok.toJSON();
  assert.match(KIT.parseEnvelope({ ...body, app: "doku" }, { app: "status", customer: "abcdef12" }).error, /App/);
  assert.match(KIT.parseEnvelope(body, { app: "status", customer: "ffffffff" }).error, /Kunde/);
  assert.match(KIT.parseEnvelope({ ...body, format: "x" }, { app: "status", customer: "abcdef12" }).error, /Format/);
  assert.match(KIT.parseEnvelope({ ...body, files: [{ path: "../x", encoding: "utf8", data: "" }] }, { app: "status", customer: "abcdef12" }).error, /Pfad/);
  assert.match(KIT.parseEnvelope({ ...body, files: [{ path: "x", encoding: "hex", data: "" }] }, { app: "status", customer: "abcdef12" }).error, /Kodierung/);
  assert.match(KIT.parseEnvelope({ ...body, files: [{ path: "x", encoding: "utf8", data: "1" }, { path: "x", encoding: "utf8", data: "2" }] }, { app: "status", customer: "abcdef12" }).error, /doppelt/);
  assert.match(KIT.parseEnvelope(null, { app: "status", customer: "abcdef12" }).error, /Antwort/);
});

test("exportHandler: Aufrufer, Kennung, Rate-Limit, Fehler", async () => {
  const calls = [];
  const handler = KIT.exportHandler({
    app: "runbooks",
    version: "1",
    limiter: KIT.createExportLimiter({ perCustomer: 1, now: () => 1 }),
    build: async (customer, env) => { calls.push(customer); if (customer === "deadbeef") throw new Error("kaputt"); env.addJson("x.json", { customer }); },
    log: { error() {} },
  });
  function run(headers, query) {
    return new Promise((resolve) => {
      const res = {
        statusCode: 200, headers: {},
        status(c) { this.statusCode = c; return this; },
        set(k, v) { this.headers[k] = v; return this; },
        json(b) { resolve({ status: this.statusCode, body: b, headers: this.headers }); },
      };
      handler({ serviceCaller: headers["x-origin-app"], get: (n) => headers[n.toLowerCase()], query }, res);
    });
  }
  assert.equal((await run({ "x-origin-app": "doku" }, { customer: "abcdef12" })).status, 403);
  assert.equal((await run({ "x-origin-app": "customers" }, { customer: "x" })).status, 400);
  const first = await run({ "x-origin-app": "customers" }, { customer: "abcdef12" });
  assert.equal(first.status, 200);
  assert.equal(first.body.files[0].path, "x.json");
  const second = await run({ "x-origin-app": "customers" }, { customer: "abcdef12" });
  assert.equal(second.status, 429);
  assert.ok(Number(second.headers["Retry-After"]) > 0);
  assert.equal((await run({ "x-origin-app": "customers" }, { customer: "deadbeef" })).status, 500);
  assert.deepEqual(calls, ["abcdef12", "deadbeef"]);
});
