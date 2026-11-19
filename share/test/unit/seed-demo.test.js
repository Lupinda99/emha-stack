const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createStore } = require("../../lib/store");
const { buildDemoShares, buildDemoRequests, runSeed, DEMO_PASSWORD } = require("../../seed-demo");

// Same temp-dir pattern as store.test.js -- never touches the real /data/shares volume.
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "share-seed-"));
}

test("buildDemoShares covers the three Spec-§6 customers, one of them password-protected", () => {
  const shares = buildDemoShares();
  assert.equal(shares.length, 3);
  const titles = shares.map((s) => s.title);
  assert.ok(titles.includes("Angebot Netzwerkerneuerung Musterbau.pdf"));
  assert.ok(titles.includes("Datenschutz-Info Praxis.pdf"));
  assert.ok(titles.includes("Jahresabschluss-Unterlagen Kanzlei.zip"));
  const withPassword = shares.filter((s) => s.password);
  assert.equal(withPassword.length, 1);
  assert.equal(withPassword[0].password, DEMO_PASSWORD);
  for (const s of shares) assert.ok(s.content.length > 0 && s.content.length < 5000, `${s.title}: Platzhalter sollte klein sein`);
});

test("buildDemoRequests contains the one file request", () => {
  const requests = buildDemoRequests();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].title, "Bitte Unterlagen hochladen");
});

test("runSeed with dryRun touches no store and lists every title", () => {
  const result = runSeed(null, { dryRun: true });
  assert.equal(result.dryRun, true);
  assert.deepEqual(
    result.titles,
    [...buildDemoShares(), ...buildDemoRequests()].map((d) => d.title)
  );
});

test("runSeed creates 3 send-shares + 1 request, each expiring in 14 days, with a stored file", () => {
  const store = createStore(tmpDir());
  const before = Date.now();
  const result = runSeed(store, { dryRun: false });
  assert.equal(result.created, 4);
  assert.equal(result.skipped, 0);

  const items = store.loadIndex();
  assert.equal(items.length, 4);
  const sendShares = items.filter((s) => s.kind === "send");
  const requestShares = items.filter((s) => s.kind === "request");
  assert.equal(sendShares.length, 3);
  assert.equal(requestShares.length, 1);

  for (const s of sendShares) {
    assert.equal(s.files.length, 1);
    assert.ok(fs.existsSync(path.join(store.FILES_DIR, s.files[0].storedName)));
    const days = Math.round((s.expiresAt - before) / (24 * 3600e3));
    assert.equal(days, 14);
    assert.equal(s.createdBy, "demo@localhost");
  }

  const praxis = sendShares.find((s) => s.title.startsWith("Datenschutz-Info"));
  assert.ok(praxis.passwordHash, "Praxis-Freigabe sollte passwortgeschützt sein");
  const others = sendShares.filter((s) => s !== praxis);
  for (const s of others) assert.ok(!s.passwordHash);
});

test("runSeed is idempotent: a second run creates nothing new and leaves the index unchanged", () => {
  const store = createStore(tmpDir());
  const first = runSeed(store, { dryRun: false });
  assert.equal(first.created, 4);
  const afterFirst = store.loadIndex();

  const second = runSeed(store, { dryRun: false });
  assert.equal(second.created, 0);
  assert.equal(second.skipped, 4);
  const afterSecond = store.loadIndex();
  assert.equal(afterSecond.length, 4);
  assert.deepEqual(
    afterSecond.map((s) => s.id).sort(),
    afterFirst.map((s) => s.id).sort()
  );
});

// P9 portal-eins: genau eine Demo-Freigabe erscheint im Kundenportal von Musterbau -- und nur, wenn
// der Kundenstamm den Kunden als Demo-Kunden (customers-Seed, originApp „seed-demo“) kennt.
test("P9: Portal-Markierung der Musterbau-Freigabe, idempotent, ohne Demo-Kunden übersprungen", async () => {
  const { findPortalDemoCustomer, PORTAL_DEMO_TITLE } = require("../../seed-demo");
  const store = createStore(tmpDir());
  const none = runSeed(store, { dryRun: false });
  assert.equal(none.portalMarked, 0);
  assert.ok(store.loadIndex().every((s) => !s.portalVisible), "ohne Kunden-ID nichts im Portal");

  const first = runSeed(store, { dryRun: false, portalCustomerId: "cent-musterbau" });
  assert.equal(first.portalMarked, 1);
  const visible = store.loadIndex().filter((s) => s.portalVisible);
  assert.equal(visible.length, 1);
  assert.equal(visible[0].title, PORTAL_DEMO_TITLE);
  assert.equal(visible[0].portalCustomerId, "cent-musterbau");
  assert.equal(visible[0].customerCentralId, "cent-musterbau");
  assert.equal(runSeed(store, { dryRun: false, portalCustomerId: "cent-musterbau" }).portalMarked, 0, "zweiter Lauf ändert nichts");

  const answer = (customers) => async () => ({ ok: true, json: async () => ({ customers }) });
  const env = require("@emha/stack-core/service-auth-testkit").envFor("share", { CUSTOMERS_URL: "http://customers.test" });
  assert.equal(await findPortalDemoCustomer({ env, fetchImpl: answer([{ id: "c1", name: "Musterbau GmbH", originApp: "seed-demo" }]) }), "c1");
  assert.equal(await findPortalDemoCustomer({ env, fetchImpl: answer([{ id: "c2", name: "Musterbau GmbH", originApp: "customers" }]) }), null, "echter Kunde gleichen Namens");
  assert.equal(await findPortalDemoCustomer({ env: {}, fetchImpl: answer([]) }), null, "ohne Dienst-Schlüssel");
  assert.equal(await findPortalDemoCustomer({ env, fetchImpl: async () => { throw new Error("weg"); } }), null);
});
