// Geräte-Etiketten mit Kurzadresse (Paket P11 „scan-seite“): der QR-Code trägt nur noch die opake
// Kurzadresse https://go.<domain>/d/<token> — nie Kundenname, Gerätename oder Zugangsdaten.
// Der Aufdruck darunter (Gerätename, Inventarnummer) bleibt lesbar, das ist gewollt.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("labels"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createDokuProxy } = require("../lib/doku-proxy");
const { buildEntries } = require("../lib/labelEntries");

const TOKEN = "AbCdEfGhIjKlMnOpQrSt-_";
const SCAN_URL = `https://go.example.test/d/${TOKEN}`;
const LONG_URL = "https://doku.example.test/?customer=0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f&device=g12#/geraet";

function proxyFor(devices) {
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ devices }) });
  return createDokuProxy({ baseUrl: "http://doku:3000", secret: "s", fetchImpl, log: { warn() {} } });
}

test("doku-proxy: scanUrl wird übernommen und ist der QR-Inhalt (qrUrl), die lange Adresse bleibt als url", async () => {
  const { devices } = await proxyFor([{ id: 12, source: "general", name: "PC-12", serial: "SN-12", url: LONG_URL, scanUrl: SCAN_URL }]).devices("c-1");
  assert.equal(devices[0].scanUrl, SCAN_URL);
  assert.equal(devices[0].qrUrl, SCAN_URL);
  assert.equal(devices[0].url, LONG_URL);
});

test("doku-proxy: ohne scanUrl (älteres doku) nimmt qrUrl die lange Adresse — alte Etiketten und alter Stand bleiben möglich", async () => {
  const { devices } = await proxyFor([{ id: 12, source: "general", name: "PC-12", url: LONG_URL }]).devices("c-1");
  assert.equal(devices[0].scanUrl, "");
  assert.equal(devices[0].qrUrl, LONG_URL);
});

test("doku-proxy: eine scanUrl, die nicht das Muster …/d/<22 Zeichen> hat, wird verworfen (kein beliebiger Inhalt im QR-Code)", async () => {
  for (const bad of [
    "javascript:alert(1)",
    "https://go.example.test/d/zu-kurz",
    `https://go.example.test/x/${TOKEN}`,
    `https://go.example.test/d/${TOKEN}/mehr`,
    `https://go.example.test/d/${TOKEN}?name=PC-12`,
    `https://go.example.test/d/${TOKEN}#kunde`,
    `https://go.example.test/d/${TOKEN} `,
    `ftp://go.example.test/d/${TOKEN}`,
    12345,
    null,
  ]) {
    const { devices } = await proxyFor([{ id: 1, source: "general", name: "PC", url: LONG_URL, scanUrl: bad }]).devices("c-1");
    assert.equal(devices[0].scanUrl, "", String(bad));
    assert.equal(devices[0].qrUrl, LONG_URL, String(bad));
  }
});

test("Asset-Etikett aus doku: QR-Inhalt = Kurzadresse, ohne Kundenname, Gerätename oder Seriennummer im Code", () => {
  const out = buildEntries("asset", [{ inventarnummer: "SN-12", bezeichnung: "PC-12", eigentuemer: "", qrContent: SCAN_URL }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].qrContent, SCAN_URL);
  assert.match(out[0].qrContent, /^https:\/\/go\.[^/]+\/d\/[A-Za-z0-9_-]{22}$/);
  for (const klartext of ["PC-12", "SN-12", "Musterbau", "customer", "device="]) {
    assert.ok(!out[0].qrContent.includes(klartext), `QR-Inhalt enthält ${klartext}`);
  }
  // Der Aufdruck daneben bleibt lesbar: Gerätename als Titel, Inventarnummer als Untertitel.
  assert.equal(out[0].title, "PC-12");
  assert.match(out[0].subtitle, /SN-12/);
});

test("S/N-Etikett aus doku: ebenso", () => {
  const out = buildEntries("serial", [{ seriennummer: "SN-12", geraet: "PC-12", qrContent: SCAN_URL }]);
  assert.equal(out[0].qrContent, SCAN_URL);
  assert.equal(out[0].title, "PC-12");
});

test("Oberfläche: „Aus doku übernehmen“ setzt qrUrl (Kurzadresse) als QR-Inhalt, nie die lange Adresse mit Kunden-ID", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const apply = src.slice(src.indexOf("function applyDokuDevicesToRows"), src.indexOf("function openDokuImportPanel"));
  assert.ok(apply.length > 200, "Funktion nicht gefunden");
  assert.equal((apply.match(/qrContent: d\.qrUrl \|\| d\.url \|\| ""/g) || []).length, 2, "asset und serial");
  assert.match(apply, /const link = d\.qrUrl \|\| d\.url;/);
  assert.doesNotMatch(apply, /qrContent: d\.url\b/);
});
