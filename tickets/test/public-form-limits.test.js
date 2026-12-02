// Öffentliches Meldeformular, Mengenbremsen (Audit F11): neben der Bremse je IP gilt eine je
// Formular-Token (20 Meldungen je Stunde) und eine je Empfängeradresse der Eingangsbestätigung
// (3 Mails je Stunde; die Meldung selbst wird trotzdem angenommen).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-form-limits-"));
process.env.INTERNAL_SECRET = "test";
process.env.TICKETS_SMTP_HOST = "smtp.example";
process.env.TICKETS_SMTP_PORT = "587";
process.env.TICKETS_SMTP_FROM = "service@example";
delete process.env.TICKETS_IMAP_HOST;

const { createApp } = require("../server");
const mail = require("../lib/mail");

const sent = [];
mail.setTransportFactory(() => ({
  sendMail: async (message) => {
    sent.push(message);
    return { messageId: `<f-${sent.length}@example>` };
  },
}));

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Groups": "admins" };
let server;
let base;
let token;
let ipSeq = 0;

async function call(method, url, { body, headers = AUTH } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}
// Jede Meldung von einer anderen Adresse (trust proxy): die Bremse je IP ist hier nicht das Thema.
const submit = (email, subject = "Drucker") => call("POST", `/api/public/form/${token}`, {
  headers: { "X-Internal-Auth": "test", "X-Forwarded-For": `198.51.100.${++ipSeq}` },
  body: { name: "Melder", email, subject, description: "Bitte melden." },
});
const sentTo = (addr) => sent.filter((m) => String(m.to).includes(addr)).length;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  const customerId = (await call("POST", "/api/customers", { body: { name: "Formular GmbH" } })).data.id;
  token = (await call("POST", `/api/customers/${customerId}/form-token`, { body: { action: "enable" } })).data.formToken;
  assert.ok(token);
});
after(() => server.close());

test("Bestätigungsmail an dieselbe Adresse höchstens dreimal je Stunde; die Meldungen kommen trotzdem an", async () => {
  sent.length = 0;
  for (let i = 0; i < 5; i++) assert.equal((await submit("dritter@opfer.example", `Meldung ${i}`)).status, 201);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(sentTo("dritter@opfer.example"), 3);
});

test("Je Formular-Token höchstens 20 Meldungen je Stunde, auch von wechselnden IPs", async () => {
  // Fünf zählen schon aus dem Test davor.
  const statuses = [];
  for (let i = 0; i < 20; i++) statuses.push((await submit(`melder${i}@kunde.example`)).status);
  assert.equal(statuses.filter((s) => s === 201).length, 15);
  assert.equal(statuses.at(-1), 429);
});
