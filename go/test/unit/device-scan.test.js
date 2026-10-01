// lib/device-scan.js — Kurzadresse für Geräte-Etiketten: GET /d/<token> leitet auf die Scan-Seite
// in doku. Reine Weiterleitung mit strenger Musterprüfung; kein Treffer, kein Besucher, kein
// Kampagnenbezug (go-Links sind Tracking, dieser Weg ausdrücklich nicht).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const express = require("express");
const { SCAN_TOKEN_RE, isScanToken, scanTarget, mountDeviceScan } = require("../../lib/device-scan");

const TOKEN = "AbCdEfGhIjKlMnOpQrSt-_"; // 22 Zeichen base64url

function listen(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app).listen(0, "127.0.0.1", () => resolve(server));
  });
}
async function get(server, p) {
  const { port } = server.address();
  return fetch(`http://127.0.0.1:${port}${p}`, { redirect: "manual" });
}

test("Muster: genau 22 Zeichen base64url, nichts anderes", () => {
  assert.equal(TOKEN.length, 22);
  assert.equal(isScanToken(TOKEN), true);
  assert.equal(isScanToken("A".repeat(22)), true);
  assert.equal(isScanToken("_-_-_-_-_-_-_-_-_-_-_-"), true);
  for (const bad of ["", "A".repeat(21), "A".repeat(23), "A".repeat(21) + "+", "A".repeat(21) + "/", "A".repeat(21) + "=",
    "A".repeat(21) + " ", "A".repeat(21) + "\n", "A".repeat(21) + "ä", `..${"A".repeat(20)}`, null, undefined, 42, {}, ["A".repeat(22)]]) {
    assert.equal(isScanToken(bad), false, JSON.stringify(bad));
  }
  assert.equal(SCAN_TOKEN_RE.source, "^[A-Za-z0-9_-]{22}$");
});

test("Ziel: doku-Scan-Seite auf der Domain aus der Umgebung, Token unverändert — als Hash-Route und als Query (überlebt die Anmeldung)", () => {
  assert.equal(scanTarget("example.test", TOKEN), `https://doku.example.test/?scan=${TOKEN}#/scan/${TOKEN}`);
});

test("GET /d/<token> leitet mit 302 auf doku, ohne Cache; Referrer-Policy nur von Caddy", async () => {
  const app = express();
  mountDeviceScan(app, { domain: "example.test" });
  const server = await listen(app);
  try {
    const res = await get(server, `/d/${TOKEN}`);
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), `https://doku.example.test/?scan=${TOKEN}#/scan/${TOKEN}`);
    assert.match(res.headers.get("cache-control"), /no-store/);
    assert.equal(res.headers.get("referrer-policy"), null, "Caddy setzt Referrer-Policy am go-Host, die App nicht (sonst doppelt)");
    assert.match(res.headers.get("x-robots-tag"), /noindex/);
    // Auch mit Schrägstrich am Ende und als HEAD (Link-Vorschau): dieselbe Weiterleitung.
    assert.equal((await get(server, `/d/${TOKEN}/`)).status, 302);
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/d/${TOKEN}`, { method: "HEAD", redirect: "manual" })).status, 302);
  } finally {
    server.close();
  }
});

test("ungültiges Muster: 404 ohne Weiterleitung (zu kurz, zu lang, fremde Zeichen, Pfadtricks)", async () => {
  const app = express();
  mountDeviceScan(app, { domain: "example.test" });
  const server = await listen(app);
  try {
    for (const bad of ["abc", "A".repeat(21), "A".repeat(23), `${"A".repeat(21)}%2B`, `${"A".repeat(21)}%0A`, `${"A".repeat(20)}%2F..`, "%2e%2e", `${"A".repeat(21)}.`]) {
      const res = await get(server, `/d/${bad}`);
      assert.equal(res.status, 404, bad);
      assert.equal(res.headers.get("location"), null, bad);
    }
    // Ohne Token und mit zweitem Segment gibt es die Route nicht.
    assert.equal((await get(server, "/d/")).status, 404);
    assert.equal((await get(server, `/d/${TOKEN}/extra`)).status, 404);
  } finally {
    server.close();
  }
});

test("nur GET: kein POST auf die Kurzadresse", async () => {
  const app = express();
  mountDeviceScan(app, { domain: "example.test" });
  const server = await listen(app);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/d/${TOKEN}`, { method: "POST", redirect: "manual" });
    assert.equal(res.status, 404);
  } finally {
    server.close();
  }
});

test("kein Tracking: die Datei kennt weder Datenbank noch Treffer, Besucher oder Kampagne", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "lib", "device-scan.js"), "utf8");
  for (const forbidden of [/require\(["']\.\/db["']\)/, /recordHit/, /touchVisitor/, /\bpool\b/, /visitors?\b/i, /campaign/i, /utm_/, /hits\b/]) {
    assert.doesNotMatch(src.replace(/^\s*\/\/.*$/gm, ""), forbidden, String(forbidden));
  }
});

test("Einbindung: public.js hängt die Route ein, ohne eigenen Treffer-Code dafür", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "public.js"), "utf8");
  assert.match(src, /require\("\.\.\/lib\/device-scan"\)/);
  assert.match(src, /mountDeviceScan\(app\)/);
  // Vor dem Sammelweg /:code, damit die Route nie davon verschluckt wird (Reihenfolge in server.js).
  const server = fs.readFileSync(path.join(__dirname, "..", "..", "server.js"), "utf8");
  assert.ok(server.indexOf("publicRoutes.mount(app)") < server.indexOf("publicRoutes.mountCatchAll(app)"));
});

test("reservierter Kurzcode: „d“ ist als Pfadpräfix belegt", () => {
  const { RESERVED_CODES } = require("../../lib/util");
  assert.ok(RESERVED_CODES.has("d"));
});
