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
