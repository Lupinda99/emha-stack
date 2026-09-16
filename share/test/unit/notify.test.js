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
