// Paket secret-hygiene (2026-10-01): Log-Wächter client/log-scrub.js. Geheimnisse aus der Umgebung,
// Authorization-/Dienst-Kopfzeilen und Dienst-Tokens dürfen nie im Log landen — weder über
// console.error(err) noch über ein formatiertes Objekt. Unverdächtige Aufrufe bleiben unverändert.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const scrubLib = require("@emha/stack-core/log-scrub");

const ENV = {
  CUSTOMERS_INTERNAL_SECRET: "c0ffee-internal-secret-4711",
  SERVICE_KEY_DOKU: "MC4CAQAwBQYDK2VwBCIEIDienstSchluesselDoku",
  CUSTOMERS_SECRET_TICKETS: "kundenstamm-geheimnis-tickets",
  TICKETS_SMTP_PASS: "smtp-passwort-123456",
  PGPASSWORD: "PostgresPasswortAlnum32",
  ANTHROPIC_API_KEY: "sk-ant-beispielschluessel-9999",
  DOKU_ENCRYPTION_KEYS_RETIRED: "2026-09:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,v1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  DATABASE_URL: "postgres://doku:UrlPasswortImString99@postgresql:5432/doku",
  SHORT_SECRET: "kurz",
  DOMAIN: "beispiel-domain.test",
  SERVICE_PUBKEYS: "doku:MCowBQYDK2VwAyEAoeffentlicherSchluessel",
};

test("secretValues: Namen mit Geheimnis-Endung, ab 12 Zeichen, Listen und URL-Kennwörter", () => {
  const values = scrubLib.secretValues(ENV);
  for (const v of [
    ENV.CUSTOMERS_INTERNAL_SECRET, ENV.SERVICE_KEY_DOKU, ENV.CUSTOMERS_SECRET_TICKETS, ENV.TICKETS_SMTP_PASS,
    ENV.PGPASSWORD, ENV.ANTHROPIC_API_KEY, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "UrlPasswortImString99",
  ]) assert.ok(values.includes(v), `fehlt: ${v.slice(0, 6)}…`);
  assert.ok(!values.includes("kurz"), "kürzer als 12 Zeichen bleibt");
  assert.ok(!values.includes(ENV.DOMAIN), "kein Geheimnis-Name");
  assert.ok(!values.includes(ENV.SERVICE_PUBKEYS), "öffentliche Schlüssel sind kein Geheimnis");
});

test("scrub: ersetzt Umgebungs-Geheimnisse, auch mehrfach und in längeren Texten", () => {
  const s = scrubLib.createScrubber(ENV);
  const out = s.scrub(`Verbindung mit ${ENV.CUSTOMERS_INTERNAL_SECRET} fehlgeschlagen (${ENV.CUSTOMERS_INTERNAL_SECRET}) via ${ENV.DATABASE_URL}`);
  assert.doesNotMatch(out, /c0ffee-internal-secret-4711|UrlPasswortImString99/);
  assert.equal(out.split("[entfernt]").length - 1, 3);
  assert.match(out, /postgres:\/\/doku:\[entfernt\]@postgresql/);
  assert.equal(s.scrub("nichts Geheimes hier"), "nichts Geheimes hier");
});

test("scrub: Authorization-, X-Service-Token- und X-Internal-Auth-Werte in Text, inspect und JSON", () => {
  const s = scrubLib.createScrubber({});
  const cases = [
    ["Authorization: Bearer abcdefghijklmnopqrstuvwxyz", /Authorization: \[entfernt\]$/],
    ["{ authorization: 'Basic dXNlcjpwYXNzd29yZA==', accept: 'json' }", /authorization: '\[entfernt\]', accept: 'json'/],
    ['{"Authorization":"Bearer xyz-123-456-789","x":1}', /"Authorization":"\[entfernt\]","x":1/],
    ["{ 'x-service-token': 'v1.eyJpc3MiOiJkb2t1In0.c2lnbmF0dXI', host: 'a' }", /'x-service-token': '\[entfernt\]', host: 'a'/],
    ["X-Internal-Auth: geheim-wert-123", /X-Internal-Auth: \[entfernt\]/],
    ["cookie: authentik_session=abc123; other=1", /cookie: \[entfernt\]/],
  ];
  for (const [input, expected] of cases) assert.match(s.scrub(input), expected, input);
});

test("scrub: Bearer-Werte und Dienst-Tokens auch ohne Kopfzeilen-Namen", () => {
  const s = scrubLib.createScrubber({});
  const token = `v1.${"A".repeat(60)}.${"b".repeat(86)}`;
  assert.equal(s.scrub(`Token ${token} abgelehnt`), "Token [entfernt] abgelehnt");
  assert.equal(s.scrub("sende Bearer abcdefghijklmnop0123 an x"), "sende Bearer [entfernt] an x");
  assert.equal(s.scrub("Version v1.2.3 bleibt"), "Version v1.2.3 bleibt");
});

test("register: zur Laufzeit bekannte Geheimnisse (z. B. entschlüsselt aus der DB) werden mit entfernt", () => {
  const s = scrubLib.createScrubber({});
  s.register("laufzeit-geheimnis-0815");
  s.register("kurz");
  assert.equal(s.scrub("x laufzeit-geheimnis-0815 y"), "x [entfernt] y");
  assert.equal(s.scrub("kurz"), "kurz");
});

function fakeConsole() {
  const calls = [];
  const c = {};
  for (const m of ["log", "info", "warn", "error", "debug", "trace"]) c[m] = (...args) => calls.push({ m, args });
  return { c, calls };
}

test("install: Geheimnis im Fehlertext erscheint nicht im Log; unverdächtige Aufrufe bleiben unverändert", () => {
  const { c, calls } = fakeConsole();
  assert.equal(scrubLib.install({ env: ENV, target: c }), true);
  const err = new Error(`Login mit ${ENV.TICKETS_SMTP_PASS} abgelehnt`);
  c.error("SMTP:", err);
  c.warn({ headers: { authorization: "Bearer abcdefghijklmnop0123" } });
  const obj = { a: 1 };
  c.log("Zähler", obj, 3);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].args.length, 1);
  assert.doesNotMatch(calls[0].args[0], /smtp-passwort-123456/);
  assert.match(calls[0].args[0], /SMTP: Error: Login mit \[entfernt\] abgelehnt/);
  assert.match(calls[0].args[0], /log-scrub\.test\.js/, "Stack bleibt erhalten");
  assert.doesNotMatch(calls[1].args[0], /abcdefghijklmnop0123/);
  assert.deepEqual(calls[2].args, ["Zähler", obj, 3], "ohne Fund dieselben Argumente");
  assert.equal(calls[2].args[1], obj);
});

test("install: zweiter Aufruf wickelt nicht doppelt", () => {
  const { c, calls } = fakeConsole();
  assert.equal(scrubLib.install({ env: ENV, target: c }), true);
  const wrapped = c.error;
  assert.equal(scrubLib.install({ env: ENV, target: c }), false);
  assert.equal(c.error, wrapped);
  c.error(ENV.ANTHROPIC_API_KEY);
  assert.deepEqual(calls.map((x) => x.args[0]), ["[entfernt]"]);
});

test("echter Prozess: console.error(err) mit Geheimnis landet bereinigt auf stderr", () => {
  const lib = path.join(__dirname, "..", "client", "log-scrub.js");
  const code = `require(${JSON.stringify(lib)}).install();
    console.error(new Error("kaputt: " + process.env.DEMO_INTERNAL_SECRET));
    console.log("Authorization: Bearer " + process.env.DEMO_INTERNAL_SECRET);
    console.warn("ok", 42);`;
  const out = execFileSync(process.execPath, ["-e", code], {
    env: { ...process.env, DEMO_INTERNAL_SECRET: "prozess-geheimnis-424242" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.doesNotMatch(out, /prozess-geheimnis-424242/);
  assert.match(out, /Authorization: \[entfernt\]/);
  let stderr = "";
  try {
    execFileSync(process.execPath, ["-e", `${code}; process.exit(3)`], {
      env: { ...process.env, DEMO_INTERNAL_SECRET: "prozess-geheimnis-424242" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    stderr = String(err.stderr);
  }
  assert.match(stderr, /kaputt: \[entfernt\]/);
  assert.match(stderr, /ok 42/);
  assert.doesNotMatch(stderr, /prozess-geheimnis-424242/);
});
