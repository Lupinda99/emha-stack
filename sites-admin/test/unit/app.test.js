"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createApp, validatePassword, PASSWORD_MIN } = require("../../lib/app");
const { loadRegistry } = require("../../lib/registry");
const { buildZip } = require("./zip-builder");

const SECRET = "test-internal-secret";
const DOMAIN = "emha.test";
let server, port, dataDir, fakeDns;

async function api(method, urlPath, body) {
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method,
    headers: { "X-Internal-Auth": SECRET, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 204 etc. */ }
  return { status: res.status, json, text };
}

async function upload(urlPath, buffer, filename = "site.zip") {
  const form = new FormData();
  form.append("zip", new Blob([buffer]), filename);
  const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
    method: "POST",
    headers: { "X-Internal-Auth": SECRET },
    body: form,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: res.status, json, text };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sites-admin-app-test-"));
  // Kein echter DNS-Aufruf in Tests: fester Fake-Resolver ueber lib/dns-verify's Injektionspunkt.
  fakeDns = {
    async verifyHost(host) {
      return host.startsWith("gut.") ? { ok: true, via: "cname" } : { ok: false, reason: "not-found" };
    },
    async referenceIp() {
      return "203.0.113.9";
    },
  };
  const app = createApp({ dataDir, siteSuffix: ".sites.test", internalSecret: SECRET, domain: DOMAIN, dnsVerifier: fakeDns });
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
});

after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test("validatePassword enforces 12-200 characters", () => {
  assert.equal(PASSWORD_MIN, 12);
  assert.equal(validatePassword("a".repeat(11)), false);
  assert.equal(validatePassword("a".repeat(12)), true);
  assert.equal(validatePassword("a".repeat(200)), true);
  assert.equal(validatePassword("a".repeat(201)), false);
  assert.equal(validatePassword(1234567890123), false);
});

test("requests without the internal secret are rejected", async () => {
  const res = await fetch(`http://127.0.0.1:${port}/api/clients`);
  assert.equal(res.status, 403);
});

test("POST rejects short passwords and bad slugs, accepts >= 12 chars", async () => {
  let r = await api("POST", "/api/clients", { slug: "kunde", label: "Kunde", password: "kurz1234567" });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /12-200 Zeichen/);
  r = await api("POST", "/api/clients", { slug: "__proto__", label: "Kunde" });
  assert.equal(r.status, 400);
  r = await api("POST", "/api/clients", { slug: "a", label: "Kunde" });
  assert.equal(r.status, 400, "one-character slug is too short");
  r = await api("POST", "/api/clients", { slug: "kunde", label: "Kunde", password: "genau-zwoelf" });
  assert.equal(r.status, 201);
  assert.equal(r.json.hasPassword, true);
  r = await api("POST", "/api/clients", { slug: "offen", label: "Offen" });
  assert.equal(r.status, 201);
  assert.equal(r.json.hasPassword, false);
  r = await api("POST", "/api/clients", { slug: "kunde", label: "Nochmal" });
  assert.equal(r.status, 409);
  // "constructor" ist syntaktisch gueltig, darf aber nicht als "bereits vergeben" gelten
  r = await api("POST", "/api/clients", { slug: "constructor", label: "C" });
  assert.equal(r.status, 201);
  r = await api("DELETE", "/api/clients/constructor", { confirm: "constructor" });
  assert.equal(r.status, 204);
});

test("PATCH: prototype keys never reach the registry; short passwords rejected; 12+ accepted", async () => {
  let r = await api("PATCH", "/api/clients/__proto__", { password: "x" });
  assert.equal(r.status, 400);
  assert.equal(({}).passwordHash, undefined, "Object.prototype must stay clean");
  r = await api("PATCH", "/api/clients/constructor", { password: "zwoelf-zeichen!" });
  assert.equal(r.status, 404);
  assert.equal(typeof Object.prototype.constructor, "function");
  assert.equal(Object.prototype.constructor.passwordHash, undefined);
  r = await api("PATCH", "/api/clients/offen", { password: "elf-zeichen" });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /12-200 Zeichen/);
  r = await api("PATCH", "/api/clients/offen", { password: "zwoelf-zeichen!" });
  assert.equal(r.status, 200);
  assert.equal(r.json.hasPassword, true);
  r = await api("PATCH", "/api/clients/offen", { password: null });
  assert.equal(r.status, 200);
  assert.equal(r.json.hasPassword, false);
  r = await api("PATCH", "/api/clients/fehlt", { password: null });
  assert.equal(r.status, 404);
});

test("GET /api/clients lists only own object entries; DELETE validates the slug", async () => {
  const registry = loadRegistry(dataDir);
  assert.deepEqual(Object.keys(registry).sort(), ["kunde", "offen"]);
  let r = await api("GET", "/api/clients");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.map((c) => c.slug).sort(), ["kunde", "offen"]);
  assert.equal(r.json.find((c) => c.slug === "kunde").hasPassword, true);
  r = await api("DELETE", "/api/clients/__proto__");
  assert.equal(r.status, 400);
  r = await api("DELETE", "/api/clients/constructor", { confirm: "constructor" });
  assert.equal(r.status, 404);
  r = await api("DELETE", "/api/clients/kunde", { confirm: "kunde" });
  assert.equal(r.status, 204);
  assert.equal(fs.existsSync(path.join(dataDir, "kunde")), false);
});

test("without the internal secret a malformed body is never parsed: 403, not 400", async () => {
  const res = await fetch(`http://127.0.0.1:${port}/api/clients`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{ kaputt",
  });
  assert.equal(res.status, 403);
  const ok = await fetch(`http://127.0.0.1:${port}/api/clients`, {
    method: "POST",
    headers: { "X-Internal-Auth": SECRET, "Content-Type": "application/json" },
    body: "{ kaputt",
  });
  assert.equal(ok.status, 400, "with the secret the JSON parser answers 400");
});

// --- Ziel 1: eigene Kundendomain ----------------------------------------------------------------

test("domain: format is validated, own domain/subdomain rejected, unverified after saving", async () => {
  await api("POST", "/api/clients", { slug: "domkunde", label: "Domkunde" });
  let r = await api("POST", "/api/clients/domkunde/domain", { host: "nicht gueltig" });
  assert.equal(r.status, 400);
  r = await api("POST", "/api/clients/domkunde/domain", { host: DOMAIN });
  assert.equal(r.status, 400, "own base domain rejected");
  r = await api("POST", "/api/clients/domkunde/domain", { host: `sites.${DOMAIN}` });
  assert.equal(r.status, 400, "own subdomain rejected");
  r = await api("POST", "/api/clients/domkunde/domain", { host: "gut.beispiel.de" });
  assert.equal(r.status, 201);
  assert.equal(r.json.customDomain.host, "gut.beispiel.de");
  assert.equal(r.json.customDomain.hostVerified, false, "must start unverified");
});

test("domain: a host already used by another client is rejected (409), including via the redirect field", async () => {
  await api("POST", "/api/clients", { slug: "erst", label: "Erst" });
  await api("POST", "/api/clients", { slug: "zweit", label: "Zweit" });
  let r = await api("POST", "/api/clients/erst/domain", { host: "gut.geteilt.de" });
  assert.equal(r.status, 201);
  r = await api("POST", "/api/clients/zweit/domain", { host: "gut.geteilt.de" });
  assert.equal(r.status, 409);
  r = await api("POST", "/api/clients/zweit/domain", { host: "www.andere.de", withRedirect: true });
  assert.equal(r.status, 201);
  assert.equal(r.json.customDomain.redirectHost, "andere.de");
});

test("domain: verify flips hostVerified based on the injected DNS resolver, unknown domain stays unverified", async () => {
  await api("POST", "/api/clients", { slug: "pruefkunde", label: "Pruefkunde" });
  await api("POST", "/api/clients/pruefkunde/domain", { host: "gut.pruefen.de", withRedirect: true });
  const r = await api("POST", "/api/clients/pruefkunde/domain/verify", {});
  assert.equal(r.status, 200);
  assert.equal(r.json.host.ok, true);
  assert.equal(r.json.redirect.ok, false, 'the redirect counterpart "www.gut.pruefen.de" does not start with "gut."');
  const client = (await api("GET", "/api/clients")).json.find((c) => c.slug === "pruefkunde");
  assert.equal(client.customDomain.hostVerified, true);
  assert.equal(client.customDomain.redirectVerified, false);
});

test("domain: verify without any domain on file is a 400, not a crash", async () => {
  await api("POST", "/api/clients", { slug: "keinedomain", label: "Keine" });
  const r = await api("POST", "/api/clients/keinedomain/domain/verify", {});
  assert.equal(r.status, 400);
});

test("domain: DELETE clears the entry", async () => {
  await api("POST", "/api/clients", { slug: "loeschdomain", label: "L" });
  await api("POST", "/api/clients/loeschdomain/domain", { host: "gut.weg.de" });
  const r = await api("DELETE", "/api/clients/loeschdomain/domain");
  assert.equal(r.status, 200);
  assert.equal(r.json.customDomain, null);
});

// --- Ziel 2: Kontaktformular ---------------------------------------------------------------------

test("contact-form: enabling requires a valid recipient address", async () => {
  await api("POST", "/api/clients", { slug: "formkunde", label: "Formkunde" });
  let r = await api("POST", "/api/clients/formkunde/contact-form", { enabled: true, to: "keine-adresse" });
  assert.equal(r.status, 400);
  r = await api("POST", "/api/clients/formkunde/contact-form", { enabled: true, to: "kontakt@kunde.de" });
  assert.equal(r.status, 201);
  assert.equal(r.json.contactForm.enabled, true);
  assert.equal(r.json.contactForm.to, "kontakt@kunde.de");
});

test("contact-form: redirectTo must be a same-site path, protocol-relative // is rejected", async () => {
  await api("POST", "/api/clients", { slug: "redirectkunde", label: "R" });
  let r = await api("POST", "/api/clients/redirectkunde/contact-form", { enabled: true, to: "a@b.de", redirectTo: "https://evil.example" });
  assert.equal(r.status, 400);
  r = await api("POST", "/api/clients/redirectkunde/contact-form", { enabled: true, to: "a@b.de", redirectTo: "//evil.example" });
  assert.equal(r.status, 400);
  r = await api("POST", "/api/clients/redirectkunde/contact-form", { enabled: true, to: "a@b.de", redirectTo: "/danke.html" });
  assert.equal(r.status, 201);
  assert.equal(r.json.contactForm.redirectTo, "/danke.html");
});

test("contact-form: DELETE disables it", async () => {
  await api("POST", "/api/clients", { slug: "abkunde", label: "Ab" });
  await api("POST", "/api/clients/abkunde/contact-form", { enabled: true, to: "a@b.de" });
  const r = await api("DELETE", "/api/clients/abkunde/contact-form");
  assert.equal(r.status, 200);
  assert.equal(r.json.contactForm, null);
});

// --- Ziel 3: ZIP-Upload und Veroeffentlichung -----------------------------------------------------

test("publish: uploads a ZIP, writes 'current', and it appears in the client list", async () => {
  await api("POST", "/api/clients", { slug: "zipkunde", label: "Zipkunde" });
  const zip = buildZip([{ name: "index.html", content: Buffer.from("<h1>hi</h1>") }]);
  const r = await upload("/api/clients/zipkunde/publish", zip);
  assert.equal(r.status, 201);
  assert.equal(r.json.publish.current, 1);
  assert.equal(
    fs.readFileSync(path.join(dataDir, "zipkunde", "current", "index.html"), "utf8"),
    "<h1>hi</h1>"
  );
});

test("publish: a ZIP with a zip-slip entry is rejected before anything is written", async () => {
  await api("POST", "/api/clients", { slug: "slipkunde", label: "Slip" });
  const zip = buildZip([{ name: "../../etc/passwd", content: Buffer.from("x") }]);
  const r = await upload("/api/clients/slipkunde/publish", zip);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Pfad/);
  assert.equal(fs.existsSync(path.join(dataDir, "slipkunde", "versions")), false);
});

test("publish: a ZIP containing a symlink is rejected", async () => {
  await api("POST", "/api/clients", { slug: "linkkunde", label: "Link" });
  const zip = buildZip([{ name: "evil", content: Buffer.from("/etc/passwd"), symlink: true }]);
  const r = await upload("/api/clients/linkkunde/publish", zip);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Symlink/);
});

test("publish: no file field is a 400, not a crash", async () => {
  await api("POST", "/api/clients", { slug: "leerkunde", label: "Leer" });
  const form = new FormData();
  const res = await fetch(`http://127.0.0.1:${port}/api/clients/leerkunde/publish`, {
    method: "POST",
    headers: { "X-Internal-Auth": SECRET },
    body: form,
  });
  assert.equal(res.status, 400);
});

test("publish: rollback switches back to an earlier version", async () => {
  await api("POST", "/api/clients", { slug: "rollkunde", label: "Roll" });
  await upload("/api/clients/rollkunde/publish", buildZip([{ name: "index.html", content: Buffer.from("v1") }]));
  await upload("/api/clients/rollkunde/publish", buildZip([{ name: "index.html", content: Buffer.from("v2") }]));
  assert.equal(fs.readFileSync(path.join(dataDir, "rollkunde", "current", "index.html"), "utf8"), "v2");
  const r = await api("POST", "/api/clients/rollkunde/publish/rollback", { version: 1 });
  assert.equal(r.status, 200);
  assert.equal(r.json.publish.current, 1);
  assert.equal(fs.readFileSync(path.join(dataDir, "rollkunde", "current", "index.html"), "utf8"), "v1");
});

test("publish: rollback to an unknown version is rejected", async () => {
  await api("POST", "/api/clients", { slug: "rollfehler", label: "Rollfehler" });
  await upload("/api/clients/rollfehler/publish", buildZip([{ name: "index.html", content: Buffer.from("v1") }]));
  const r = await api("POST", "/api/clients/rollfehler/publish/rollback", { version: 42 });
  assert.equal(r.status, 404);
});

// Durchklick-Rest 2026-09-30 (w0d): unbekannte Adresse im Browser -> freundliche 404-Seite im App-Layout;
// API, Fetch und curl (Accept */*) bekommen weiter JSON.
test('unbekannte Adresse im Browser: 404-Seite im App-Layout, API bleibt JSON', async () => {
  const url = (p) => `http://127.0.0.1:${port}${p}`;
  const html = await fetch(url('/gibt-es-nicht'), { headers: { 'X-Internal-Auth': SECRET, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
  assert.equal(html.status, 404);
  assert.match(html.headers.get('content-type'), /text\/html/);
  const body = await html.text();
  assert.match(body, /Seite nicht gefunden/);
  assert.doesNotMatch(body, /Cannot GET/);
  const api = await fetch(url('/api/gibt-es-nicht'), { headers: { 'X-Internal-Auth': SECRET, Accept: 'application/json' } });
  assert.equal(api.status, 404);
  assert.equal((await api.json()).error, 'Nicht gefunden');
  const curl = await fetch(url('/gibt-es-nicht'), { headers: { 'X-Internal-Auth': SECRET, Accept: '*/*' } });
  assert.equal(curl.status, 404);
  assert.equal((await curl.json()).error, 'Nicht gefunden');
});
