const test = require("node:test");
const assert = require("node:assert/strict");
const { createNotifier } = require("../../lib/notify");

test("disabled and inert when SHARE_SMTP_HOST is unset", async () => {
  const n = createNotifier({});
  assert.equal(n.enabled, false);
  await n.notify({ to: "a@b.de", subject: "x", text: "y" }); // must not throw
});

test("enabled once SHARE_SMTP_HOST is set", () => {
  const n = createNotifier({ SHARE_SMTP_HOST: "smtp.example.com", SHARE_SMTP_PORT: "587" });
  assert.equal(n.enabled, true);
});

test("sender defaults to share@<DOMAIN>, not a hardcoded brand", () => {
  const n = createNotifier({ SHARE_SMTP_HOST: "smtp.example.com" });
  assert.equal(n.from, "share@localhost");
  const branded = createNotifier({ SHARE_SMTP_HOST: "smtp.example.com", DOMAIN: "kunde.example" });
  assert.equal(branded.from, "share@kunde.example");
});

test("SHARE_SMTP_FROM still overrides the derived default", () => {
  const n = createNotifier({ SHARE_SMTP_HOST: "smtp.example.com", DOMAIN: "kunde.example", SHARE_SMTP_FROM: "info@kunde.example" });
  assert.equal(n.from, "info@kunde.example");
});

// --- Zentraler Konnektor (Vertrag Einstellungen 5) ------------------------------------------------
function fakeStackMail({ configured = true } = {}) {
  const calls = [];
  return {
    calls,
    mailStatus: async () => ({ ok: true, configured, kind: configured ? "smtp" : null, from: null, inbound: false }),
    notify: async (payload) => { calls.push(payload); return { ok: true, sent: 1, skipped: [], queued: false }; },
  };
}

test("Reihenfolge: Umgebungs-SMTP hat Vorrang vor dem zentralen Konnektor", () => {
  const stackMail = fakeStackMail();
  const n = createNotifier({ SHARE_SMTP_HOST: "smtp.example.com", ...require("@emha/stack-core/service-auth-testkit").envFor("share") }, { stackMail });
  assert.equal(n.via, "umgebung");
  assert.equal(n.enabled, true);
});

test("ohne SMTP und ohne Secret: kein Versand, inert", async () => {
  const n = createNotifier({});
  assert.equal(n.via, null);
  assert.equal(n.enabled, false);
  await n.notify({ username: "a", subject: "x", text: "y" });
});

test("zentral: erst nach Statusabfrage mit eingerichtetem Konnektor aktiv", async () => {
  const off = createNotifier({ ...require("@emha/stack-core/service-auth-testkit").envFor("share") }, { stackMail: fakeStackMail({ configured: false }) });
  assert.equal(off.via, "zentral");
  assert.equal(off.enabled, false);
  await off.refresh();
  assert.equal(off.enabled, false);
  const on = createNotifier({ ...require("@emha/stack-core/service-auth-testkit").envFor("share") }, { stackMail: fakeStackMail() });
  assert.equal(on.enabled, false);
  await on.refresh();
  assert.equal(on.enabled, true);
});

test("zentral: share.activity an den Ersteller (Benutzername), mit Link und dedupeKey", async () => {
  const stackMail = fakeStackMail();
  const n = createNotifier({ ...require("@emha/stack-core/service-auth-testkit").envFor("share") }, { stackMail });
  await n.notify({ to: "anna@example", username: "a.schmidt", subject: "Neue Datei", text: "Text", url: "https://share.example", dedupeKey: "share.activity:1:upload:2" });
  assert.deepEqual(stackMail.calls, [{
    app: "share", event: "share.activity", recipients: { users: ["a.schmidt"] }, subject: "Neue Datei", text: "Text",
    url: "https://share.example", dedupeKey: "share.activity:1:upload:2",
  }]);
  // Alte Freigaben ohne Benutzernamen: kein Aufruf.
  const r = await n.notify({ to: "anna@example", subject: "x", text: "y" });
  assert.equal(r.reason, "kein-benutzer");
  assert.equal(stackMail.calls.length, 1);
});

test("P9: zentral an Gruppen (Kundenportal-Eingang ohne Ersteller)", async () => {
  const stackMail = fakeStackMail();
  const n = createNotifier({ ...require("@emha/stack-core/service-auth-testkit").envFor("share") }, { stackMail });
  await n.notify({ groups: ["admins", "tool-share", ""], subject: "Neue Datei aus dem Kundenportal", text: "Text", event: "share.upload.received", dedupeKey: "k" });
  assert.deepEqual(stackMail.calls, [{
    app: "share", event: "share.upload.received", recipients: { users: [], groups: ["admins", "tool-share"] }, subject: "Neue Datei aus dem Kundenportal", text: "Text", dedupeKey: "k",
  }]);
  assert.equal((await n.notify({ groups: [], subject: "x", text: "y" })).reason, "kein-benutzer");
});
