// Re-Audit R2, Paket R-T3: die Anonymisierung eines Ansprechpartners erreicht den Service Desk —
// über die Warteschlange pending_ticket_scrubs (Wiederholung bis tickets bestätigt).
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { setup, caller, listen } = require("./helper");

setup("customers-ticket-scrub-");
require("@emha/stack-core/service-auth-testkit").on("customers", "tickets");
process.env.TICKETS_INTERNAL_URL = "http://tickets.test";
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const ticketScrub = require("../lib/ticket-scrub-queue");
const { purgeExpired } = require("../lib/trash");

const sent = [];
let ticketsUp = true;
const fakeFetch = async (url, opts = {}) => {
  if (String(url).includes("/anonymize")) {
    sent.push({ url: String(url), auth: opts.headers["X-Service-Token"], body: JSON.parse(opts.body || "{}") });
    if (!ticketsUp) throw Object.assign(new Error("ECONNREFUSED"), { name: "TypeError" });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Response("{}", { status: 404 });
};

let server;
let base = "";
const call = caller(() => base);
before(async () => {
  server = await listen(createApp({ fetch: fakeFetch }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const pending = () => getDb().prepare("SELECT * FROM pending_ticket_scrubs ORDER BY created_at").all();
const hash = (m) => crypto.createHash("sha256").update(m).digest("hex");

test("Sofort anonymisieren: tickets bekommt Kennung und Adress-Hash (nie die Adresse), Warteschlange leer", async () => {
  const c = (await call("POST", "/api/customers", { body: { name: "Scrub KG" } })).data.customer;
  const k = (await call("POST", `/api/customers/${c.id}/contacts`, { body: { name: "Petra Muster", email: "Petra@Scrub.example" } })).data.contact;
  await call("DELETE", `/api/contacts/${k.id}`);
  assert.equal((await call("POST", `/api/contacts/${k.id}/anonymize`)).status, 200);
  await new Promise((r) => setTimeout(r, 50));
  const hit = sent.find((s) => s.url.endsWith(`/api/internal/contacts/${encodeURIComponent(k.id)}/anonymize`));
  assert.ok(hit, JSON.stringify(sent));
  assert.match(String(hit.auth), /^v1\./);
  assert.equal(hit.body.emailHash, hash("petra@scrub.example"));
  assert.ok(!JSON.stringify(sent).includes("scrub.example"), "Adresse geht nicht im Klartext hinaus");
  assert.equal(pending().length, 0);
});

test("tickets nicht erreichbar: Auftrag bleibt liegen, der tägliche Lauf holt ihn nach", async () => {
  ticketsUp = false;
  const c = (await call("POST", "/api/customers", { body: { name: "Später KG" } })).data.customer;
  const k = (await call("POST", `/api/customers/${c.id}/contacts`, { body: { name: "Klaus Später", email: "klaus@spaeter.example" } })).data.contact;
  await call("DELETE", `/api/contacts/${k.id}`);
  await call("POST", `/api/contacts/${k.id}/anonymize`);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(pending().map((p) => p.contact_central_id), [k.id]);
  assert.equal(pending()[0].email_hash, hash("klaus@spaeter.example"));
  ticketsUp = true;
  const r = await ticketScrub.retry(getDb(), { fetchImpl: fakeFetch, log: null });
  assert.equal(r.done, 1);
  assert.equal(pending().length, 0);
});

test("Anonymisierung nach Frist (Papierkorb) legt den Auftrag an; zusammengeführte Quelle nicht", async () => {
  const c = (await call("POST", "/api/customers", { body: { name: "Frist KG" } })).data.customer;
  const a = (await call("POST", `/api/customers/${c.id}/contacts`, { body: { name: "Anna Frist", email: "anna@frist.example" } })).data.contact;
  const src = (await call("POST", `/api/customers/${c.id}/contacts`, { body: { name: "Bernd Doppelt", email: "bernd@frist.example" } })).data.contact;
  const dst = (await call("POST", `/api/customers/${c.id}/contacts`, { body: { name: "Bernd Doppelt", phone: "1" } })).data.contact;
  assert.equal((await call("POST", `/api/contacts/${src.id}/merge`, { body: { targetId: dst.id } })).status, 200);
  await call("DELETE", `/api/contacts/${a.id}`);
  getDb().prepare("UPDATE contacts SET deleted_at = ? WHERE id IN (?, ?)").run(Date.now() - 400 * 24 * 3600 * 1000, a.id, src.id);
  ticketsUp = false;
  purgeExpired(getDb());
  const ids = pending().map((p) => p.contact_central_id);
  assert.ok(ids.includes(a.id), "gelöschter Kontakt wartet auf tickets");
  assert.ok(!ids.includes(src.id), "zusammengeführte Quelle: die Person lebt im Ziel weiter");
  ticketsUp = true;
});

test("Endgültiges Löschen des Kunden legt für jeden Ansprechpartner den Auftrag an (Audit E3)", async () => {
  const c = (await call("POST", "/api/customers", { body: { name: "Purge KG" } })).data.customer;
  const k = (await call("POST", `/api/customers/${c.id}/contacts`, { body: { name: "Paula Purge", email: "Paula@Purge.example" } })).data.contact;
  assert.equal((await call("DELETE", `/api/customers/${c.id}`)).status, 200);
  ticketsUp = false;
  assert.equal((await call("POST", `/api/customers/${c.id}/purge`)).status, 200);
  await new Promise((r) => setTimeout(r, 50));
  const row = pending().find((p) => p.contact_central_id === k.id);
  assert.ok(row, "Kontakt des gelöschten Kunden wartet auf tickets");
  assert.equal(row.email_hash, hash("paula@purge.example"));
  ticketsUp = true;
  await ticketScrub.retry(getDb(), { fetchImpl: fakeFetch, log: null });
  assert.equal(pending().length, 0);
  assert.ok(sent.some((s) => s.url.endsWith(`/api/internal/contacts/${encodeURIComponent(k.id)}/anonymize`)));
});

test("ohne CONTACT_SCRUB_SECRET: kein Aufruf, Auftrag bleibt", async () => {
  const before = (require("@emha/stack-core/service-auth").isReady() ? "1" : undefined);
  require("@emha/stack-core/service-auth-testkit").off("customers", "tickets");
  sent.length = 0;
  ticketScrub.queue(getDb(), "ct-ohne", "x@y.example");
  const r = await ticketScrub.retry(getDb(), { fetchImpl: fakeFetch, log: null });
  assert.equal(r.done, 0);
  assert.equal(sent.length, 0);
  assert.ok(pending().some((p) => p.contact_central_id === "ct-ohne"));
  require("@emha/stack-core/service-auth-testkit").on("customers", "tickets");
});
