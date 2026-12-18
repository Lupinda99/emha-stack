// Kundenlogo auf der öffentlichen Statusseite (Ausbau-Playbook 2026-09-24, Paket L, Teil 3):
// Logos NUR über den Token-Pfad (`/p/<Token>/logo`, `/p/<Token>/operator-logo`) — nie über eine
// central_id, damit ein öffentlicher Aufruf nie eine Kunden-ID preisgibt. Ein zurückgezogener
// Token, ein unbekannter Token und ein Kunde ohne Logo müssen sich von außen nicht unterscheiden
// lassen (alle 404, ohne Rumpf).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("status", { off: ["portal"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-public-logo-"));
process.env.INTERNAL_SECRET = "app-secret";
require("@emha/stack-core/service-auth-testkit").install("status");
process.env.CUSTOMERS_URL = "http://customers.invalid:3000";
process.env.SETTINGS_URL = "http://settings.invalid:3000";
process.env.PUBLIC_BASE_URL = "https://status.example.test";

// Winziges gültiges 1×1-PNG (transparent) — echte Magic-Bytes und IHDR, damit
// lib/stack-branding.js' checkLogo() es annimmt, kein Platzhaltertext.
const ONE_PX_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

const realFetch = globalThis.fetch;
let customerLogoRequests = 0;
let companyLogoRequests = 0;
before(() => {
  // lib/stack-branding.js' `doFetch` liest `globalThis.fetch` bei jedem Aufruf neu (kein
  // gebundener Verweis von der Erstellung der App) — nur DIESE beiden Adressen (settings/
  // customers) werden abgefangen; alles andere (insbesondere die Anfragen dieses Tests an den
  // eigenen lokalen Testserver) geht unverändert an die echte fetch-Implementierung weiter.
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("/api/internal/customers/") && u.endsWith("/logo")) {
      customerLogoRequests += 1;
      if (u.includes("central-with-logo")) {
        return new Response(ONE_PX_PNG, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("", { status: 404 });
    }
    if (u.includes("/api/internal/company/logo")) {
      companyLogoRequests += 1;
      return new Response(ONE_PX_PNG, { status: 200, headers: { "content-type": "image/png" } });
    }
    return realFetch(url, opts);
  };
});
after(() => {
  globalThis.fetch = realFetch;
});

const { getDb } = require("../lib/db");
const { createApp } = require("../server");

const db = getDb();

function insertCustomer(name, centralId) {
  return db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, NULL, 1, ?)").run(name, centralId, Date.now()).lastInsertRowid;
}
function insertPage({ title, customerId = null, showOperatorLogo = 1, revoked = false }) {
  const token = require("crypto").randomBytes(20).toString("hex");
  const info = db
    .prepare("INSERT INTO public_pages (customer_id, token, title, show_operator_logo, revoked_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(customerId, token, title, showOperatorLogo, revoked ? Date.now() : null, Date.now());
  return { id: info.lastInsertRowid, token };
}

async function listenApp() {
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
// Caddy setzt X-Internal-Auth selbst — auch auf den öffentlichen Pfaden (`@public`-Block im
// Caddyfile) — als Nachweis "kam wirklich über den Reverse-Proxy", nicht als Anmeldung. Im Test
// steht Caddy nicht dazwischen, das Secret muss also von Hand mit.
function pub(base, p) {
  return fetch(base + p, { headers: { "X-Internal-Auth": "app-secret" } });
}

test("public status page: customer logo, operator logo, and no ID ever leaks", async (t) => {
  const { server, base } = await listenApp();
  t.after(() => server.close());

  const withLogo = insertCustomer("Kunde mit Logo", "central-with-logo");
  const withoutLogo = insertCustomer("Kunde ohne Logo", "central-without-logo");

  const pageWithLogo = insertPage({ title: "Status — Kunde mit Logo", customerId: withLogo });
  const pageWithoutLogo = insertPage({ title: "Status — Kunde ohne Logo", customerId: withoutLogo });
  const pageNoCustomer = insertPage({ title: "Status — stackintern", customerId: null });
  const pageOperatorOff = insertPage({ title: "Status — ohne IT-Logo", customerId: withLogo, showOperatorLogo: 0 });
  const revokedPage = insertPage({ title: "Status — widerrufen", customerId: withLogo, revoked: true });

  // --- /api/public/:token: welche URLs stehen im JSON, und verrät irgendeine central_id sich? ---
  const rWith = await pub(base, `/api/public/${pageWithLogo.token}`).then((r) => r.json());
  assert.equal(rWith.logoUrl, `https://status.example.test/p/${pageWithLogo.token}/logo`);
  assert.ok(!JSON.stringify(rWith).includes("central-with-logo"), "central_id darf nie im öffentlichen JSON stehen");
  assert.equal(rWith.operatorLogoUrl, `https://status.example.test/p/${pageWithLogo.token}/operator-logo`);

  // Kunde ohne hinterlegtes Logo: keine Adresse, sonst fragt der Browser ein Bild an, das mit 404 antwortet (Nachzug W5).
  const rWithout = await pub(base, `/api/public/${pageWithoutLogo.token}`).then((r) => r.json());
  assert.equal(rWithout.logoUrl, null, "ohne Logo keine Adresse");
  assert.equal(rWithout.operatorLogoUrl, `https://status.example.test/p/${pageWithoutLogo.token}/operator-logo`);

  const rNoCustomer = await pub(base, `/api/public/${pageNoCustomer.token}`).then((r) => r.json());
  assert.equal(rNoCustomer.logoUrl, null, "ohne Kunden gibt es keine Kundenlogo-Adresse");
  assert.equal(rNoCustomer.operatorLogoUrl, `https://status.example.test/p/${pageNoCustomer.token}/operator-logo`, "IT-Logo ist unabhängig vom Kunden");

  const rOperatorOff = await pub(base, `/api/public/${pageOperatorOff.token}`).then((r) => r.json());
  assert.equal(rOperatorOff.operatorLogoUrl, null, "je Seite abschaltbar");

  // --- /p/:token/logo: echtes Bild, richtiger Content-Type, kurzer Cache ---
  const resLogo = await pub(base, `/p/${pageWithLogo.token}/logo`);
  assert.equal(resLogo.status, 200);
  assert.equal(resLogo.headers.get("content-type"), "image/png");
  assert.match(resLogo.headers.get("cache-control") || "", /max-age=300/);
  const bodyLogo = Buffer.from(await resLogo.arrayBuffer());
  assert.ok(bodyLogo.equals(ONE_PX_PNG));

  // --- Kunde ohne hinterlegtes Logo: schlichte 404, kein Fehlertext, keine Andeutung ---
  const resNoLogo = await pub(base, `/p/${pageWithoutLogo.token}/logo`);
  assert.equal(resNoLogo.status, 404);
  assert.equal((await resNoLogo.text()).length, 0);

  // --- unbekannter Token: nicht unterscheidbar von "Kunde hat kein Logo" ---
  const resUnknown = await pub(base, `/p/does-not-exist-at-all/logo`);
  assert.equal(resUnknown.status, 404);
  assert.equal((await resUnknown.text()).length, 0);

  // --- widerrufener Token: auch 404, keine central_id irgendwo in der Antwort/den Headern ---
  const resRevoked = await pub(base, `/p/${revokedPage.token}/logo`);
  assert.equal(resRevoked.status, 404);

  // --- IT-Betrieb-Logo: an vs. aus ---
  const resOperatorOn = await pub(base, `/p/${pageWithLogo.token}/operator-logo`);
  assert.equal(resOperatorOn.status, 200);
  const resOperatorOff = await pub(base, `/p/${pageOperatorOff.token}/operator-logo`);
  assert.equal(resOperatorOff.status, 404, "abgeschaltet heißt 404, nicht 'leer aber 200'");

  assert.ok(customerLogoRequests > 0, "die Kundenlogo-Route wurde tatsächlich über lib/stack-branding.js abgerufen");
  assert.ok(companyLogoRequests > 0, "die Firmenlogo-Route wurde tatsächlich abgerufen");
});
