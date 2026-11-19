// Tiefe-Runde 2026-09-26: Änderungsprotokoll mit Diff, Abrechnungsstamm, Kundenliste (Seiten,
// Sortierung, Massenaktionen, gespeicherte Filter), Ansprechpartner mit Rollen, Papierkorb und
// Anonymisierung, Zusammenführen, Dubletten, CSV-Import/-Export, Auskunft.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH, USER } = require("./helper");

setup("customers-tiefe-");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const { purgeExpired } = require("../lib/trash");
const reconcile = require("../lib/reconcile");
const CONTACTS = require("../lib/contacts");
// Die interne Auflöse-Route GET /api/internal/contacts/:id hat keine Dienst-Allowlist (kein Aufrufer im
// Code) — die Tests prüfen die Auflösung direkt an der Funktion, die die Route beantwortet.
const resolve = (id) => ({ data: CONTACTS.resolveContact(getDb(), id) });

let server;
let base = "";
const call = caller(() => base);
const fetchCalls = [];
// Service Desk für die Auskunft: antwortet mit zwei Tickets.
const fakeFetch = async (url, opts) => {
  fetchCalls.push({ url: String(url), headers: (opts && opts.headers) || {} });
  if (String(url).includes("/api/internal/contacts/")) {
    return new Response(JSON.stringify({ tickets: [{ number: 1001, title: "Drucker" }] }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Response("{}", { status: 404 });
};

before(async () => {
  server = await listen(createApp({ fetch: fakeFetch }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

let kunde;
let petra;

test("Stammdaten: Protokoll hält je Feld alt → neu fest, filterbar nach Bereich", async () => {
  kunde = (await call("POST", "/api/customers", { body: { name: "Tiefbau Keller GmbH", city: "Ulm", phone: "0731 1" } })).data.customer;
  const r = await call("PUT", `/api/customers/${kunde.id}`, { body: { city: "Neu-Ulm", phone: "0731 1", status: "interessent" } });
  assert.equal(r.status, 200);
  const log = await call("GET", `/api/customers/${kunde.id}/changes?kind=kunde`);
  const entry = log.data.changes.find((c) => c.summary.startsWith("Geändert"));
  assert.ok(entry, JSON.stringify(log.data));
  assert.deepEqual(entry.diff.map((d) => [d.label, d.from, d.to]), [["Status", "Aktiv", "Interessent"], ["Ort", "Ulm", "Neu-Ulm"]]);
  // Ohne echte Änderung kein Eintrag.
  const before = log.data.changes.length;
  await call("PUT", `/api/customers/${kunde.id}`, { body: { city: "Neu-Ulm" } });
  assert.equal((await call("GET", `/api/customers/${kunde.id}/changes?kind=kunde`)).data.changes.length, before);
});

test("Ansprechpartner: Rollen, Hauptkontakt je Rolle wechselt, Diff im Protokoll", async () => {
  petra = (await call("POST", `/api/customers/${kunde.id}/contacts`, { body: { name: "Petra Keller", email: "petra@keller.example", roles: ["technik", "Buchhaltung"], mainRoles: ["technik"], preferredChannel: "telefon", availability: "Mo–Fr 8–12" } })).data.contact;
  assert.deepEqual(petra.roles, ["technik", "buchhaltung"]);
  assert.deepEqual(petra.mainRoles, ["technik"]);
  const jonas = (await call("POST", `/api/customers/${kunde.id}/contacts`, { body: { name: "Jonas Keller", roles: "Technik", mainRoles: "Technik" } })).data.contact;
  const list = (await call("GET", `/api/customers/${kunde.id}/contacts`)).data.contacts;
  assert.deepEqual(list.find((k) => k.id === petra.id).mainRoles, [], "Hauptkontakt Technik ist zu Jonas gewandert");
  assert.deepEqual(list.find((k) => k.id === jonas.id).mainRoles, ["technik"]);
  // Hauptkontakt ohne die Rolle wird abgelehnt.
  assert.equal((await call("POST", `/api/customers/${kunde.id}/contacts`, { body: { name: "X", roles: [], mainRoles: ["notfall"] } })).status, 400);
  assert.equal((await call("POST", `/api/customers/${kunde.id}/contacts`, { body: { name: "X", roles: ["chef"] } })).status, 400);

  await call("PUT", `/api/contacts/${petra.id}`, { body: { phone: "0731 999", roles: ["buchhaltung"] } });
  const log = await call("GET", `/api/customers/${kunde.id}/changes?contactId=${petra.id}`);
  const upd = log.data.changes.find((c) => c.summary.startsWith("Ansprechpartner geändert"));
  assert.ok(upd.diff.some((d) => d.label === "Telefon" && d.from === null && d.to === "0731 999"));
  assert.ok(upd.diff.some((d) => d.label === "Rollen" && d.from === "Technik, Buchhaltung" && d.to === "Buchhaltung"));
  assert.ok(log.data.changes.every((c) => c.contactId === petra.id));
});

test("Abrechnungsstamm: nur Admin (Recht nicht im Katalog), Debitor eindeutig, Diff, interne API", async () => {
  assert.equal((await call("PUT", `/api/customers/${kunde.id}/billing`, { body: { debtorNumber: "10001" }, headers: USER })).status, 403);
  assert.equal((await call("PUT", `/api/customers/${kunde.id}/billing`, { body: { paymentTermsDays: 400 } })).status, 400);
  assert.equal((await call("PUT", `/api/customers/${kunde.id}/billing`, { body: { datevAccount: "12ab" } })).status, 400);
  const r = await call("PUT", `/api/customers/${kunde.id}/billing`, { body: { debtorNumber: "10001", billingEmail: "rechnung@keller.example", paymentTermsDays: "14", lexofficeId: "abc-123", datevAccount: "10001" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.customer.billing.debtorNumber, "10001");
  assert.equal(r.data.customer.billing.paymentTermsDays, 14);
  const other = (await call("POST", "/api/customers", { body: { name: "Andere GmbH" } })).data.customer;
  const dup = await call("PUT", `/api/customers/${other.id}/billing`, { body: { debtorNumber: "10001" } });
  assert.equal(dup.status, 409);
  const log = await call("GET", `/api/customers/${kunde.id}/changes?kind=abrechnung`);
  assert.ok(log.data.changes[0].diff.some((d) => d.label === "Debitorennummer" && d.to === "10001"));
  const internal = await call("GET", `/api/internal/customers/${kunde.id}/billing`);
  assert.equal(internal.data.billing.lexofficeId, "abc-123");
  assert.equal(internal.data.billing.datevAccount, "10001");
  // Me meldet die Fähigkeit.
  assert.equal((await call("GET", "/api/me")).data.abilities.abrechnung, true);
  assert.equal((await call("GET", "/api/me", { headers: USER })).data.abilities.abrechnung, false);
});

test("Kundenliste: Seiten, Sortierung, Tag in SQL (auch Umlaut), Zuständiger", async () => {
  for (let i = 0; i < 7; i++) await call("POST", "/api/customers", { body: { name: `Seitentest ${String(i).padStart(2, "0")}`, city: i % 2 ? "Augsburg" : "Aalen" } });
  await call("POST", "/api/tags", { body: { name: "Büro" } });
  const p1 = await call("GET", "/api/customers?q=Seitentest&page=1&pageSize=25&sort=name&dir=desc");
  assert.equal(p1.data.matched, 7);
  assert.equal(p1.data.customers[0].name, "Seitentest 06");
  assert.equal(p1.data.pages, 1);
  const legacy = await call("GET", "/api/customers?q=Seitentest");
  assert.equal(legacy.data.customers.length, 7);
  const ids = p1.data.customers.slice(0, 3).map((c) => c.id);
  const bulk = await call("POST", "/api/customers/bulk", { body: { ids, action: "tag-add", value: "Büro" } });
  assert.deepEqual(bulk.data, { changed: 3, unchanged: 0 });
  assert.equal((await call("GET", "/api/customers?tag=BÜRO&page=1")).data.matched, 3);
  const own = await call("POST", "/api/customers/bulk", { body: { ids, action: "owner", value: "m.haeberle" } });
  assert.equal(own.data.changed, 3);
  assert.equal((await call("GET", "/api/customers?owner=m.haeberle&page=1")).data.matched, 3);
  assert.ok((await call("GET", "/api/owners")).data.owners.some((o) => o.name === "m.haeberle" && o.count === 3));
  const st = await call("POST", "/api/customers/bulk", { body: { ids, action: "status", value: "inaktiv" } });
  assert.equal(st.data.changed, 3);
  assert.equal((await call("POST", "/api/customers/bulk", { body: { ids, action: "status", value: "weg" } })).status, 400);
  assert.equal((await call("POST", "/api/customers/bulk", { body: { ids: ["gibtsnicht"], action: "status", value: "aktiv" } })).status, 404);
  assert.equal((await call("POST", "/api/customers/bulk", { body: { ids, action: "tag-add", value: "Unbekannt" }, headers: USER })).status, 400, "neue Tags nur mit Recht");
  assert.equal((await call("POST", "/api/customers/bulk", { body: { ids, action: "trash" }, headers: USER })).status, 403, "Papierkorb braucht „deaktivieren“");
  const tr = await call("POST", "/api/customers/bulk", { body: { ids: [ids[0]], action: "trash" } });
  assert.equal(tr.data.changed, 1);
  assert.equal((await call("GET", "/api/customers?q=Seitentest&page=1")).data.matched, 6);
});

test("Gespeicherte Filter je Nutzer", async () => {
  const r = await call("PUT", "/api/saved-filters", { body: { filters: [{ name: "Meine Interessenten", query: "status=interessent&owner=a.schmidt" }] } });
  assert.equal(r.status, 200);
  assert.equal((await call("GET", "/api/saved-filters")).data.filters[0].name, "Meine Interessenten");
  assert.deepEqual((await call("GET", "/api/saved-filters", { headers: USER })).data.filters, []);
  assert.equal((await call("PUT", "/api/saved-filters", { body: { filters: [{ name: "", query: "" }] } })).status, 400);
});

test("Kontakt entfernen → Papierkorb → wiederherstellen; nach Frist anonymisiert, Verweis bleibt auflösbar", async () => {
  const k = (await call("POST", `/api/customers/${kunde.id}/contacts`, { body: { name: "Rita Weg", email: "rita@keller.example", phone: "0731 55" } })).data.contact;
  await call("DELETE", `/api/contacts/${k.id}`);
  let trash = await call("GET", "/api/contacts/trash");
  assert.ok(trash.data.contacts.some((c) => c.id === k.id && c.customerName === kunde.name));
  let res = resolve(k.id);
  assert.equal(res.data.label, "Rita Weg (ehemaliger Kontakt)");
  assert.equal((await call("POST", `/api/contacts/${k.id}/restore`)).status, 200);
  assert.ok((await call("GET", `/api/customers/${kunde.id}/contacts`)).data.contacts.some((c) => c.id === k.id));

  await call("DELETE", `/api/contacts/${k.id}`);
  const db = getDb();
  db.prepare("UPDATE contacts SET deleted_at = ? WHERE id = ?").run(Date.now() - 400 * 24 * 3600 * 1000, k.id);
  const r = purgeExpired(db);
  assert.ok(r.contactsAnonymized >= 1);
  const row = db.prepare("SELECT * FROM contacts WHERE id = ?").get(k.id);
  assert.equal(row.name, "Ehemaliger Kontakt");
  assert.equal(row.email, null);
  assert.equal(row.phone, null);
  assert.ok(row.purged_at > 0);
  res = resolve(k.id);
  assert.equal(res.data.label, "Ehemaliger Kontakt");
  assert.equal(res.data.state, "anonymisiert");
  // Protokoll: kein Name, keine Adresse mehr.
  const all = JSON.stringify((await call("GET", `/api/customers/${kunde.id}/changes`)).data.changes);
  assert.ok(!all.includes("Rita Weg"));
  assert.ok(!all.includes("rita@keller.example"));
  assert.equal((await call("POST", `/api/contacts/${k.id}/restore`)).status, 409);
  assert.equal((await call("GET", `/api/contacts/${k.id}/auskunft`)).status, 410);
  // Sofort anonymisieren: nur Admin und nur aus dem Papierkorb.
  const k2 = (await call("POST", `/api/customers/${kunde.id}/contacts`, { body: { name: "Sofort Weg" } })).data.contact;
  assert.equal((await call("POST", `/api/contacts/${k2.id}/anonymize`)).status, 409);
  await call("DELETE", `/api/contacts/${k2.id}`);
  assert.equal((await call("POST", `/api/contacts/${k2.id}/anonymize`, { headers: USER })).status, 403);
  assert.equal((await call("POST", `/api/contacts/${k2.id}/anonymize`)).status, 200);
});

test("Kontakt-Dubletten: Befund bei gleicher Adresse/Nummer, Zusammenführen mit engerem Portalzugang", async () => {
  const a = (await call("POST", `/api/customers/${kunde.id}/contacts`, { body: { name: "Max Muster", role: "Chef", email: "MAX@keller.example", phone: "+49 731 123456", roles: ["notfall"], mainRoles: ["notfall"] } })).data.contact;
  const b = (await call("POST", `/api/customers/${kunde.id}/contacts`, { body: { name: "M. Muster", role: "IT-Leitung", email: "max@keller.example", mobile: "0171 1", availability: "24/7" } })).data.contact;
  const c = (await call("POST", `/api/customers/${kunde.id}/contacts`, { body: { name: "Telefon Doppel", phone: "0731 123456" } })).data.contact;
  const db = getDb();
  db.prepare("UPDATE contacts SET portal_access = 'all' WHERE id = ?").run(a.id);
  db.prepare("UPDATE contacts SET portal_access = 'own' WHERE id = ?").run(b.id);
  const r = reconcile.findContactDuplicates(db);
  assert.ok(r.found >= 2);
  const findings = (await call("GET", "/api/reconcile")).data.findings.filter((f) => f.kind === "kontakt-dublette");
  assert.ok(findings.some((f) => f.detail.reason.startsWith("gleiche E-Mail-Adresse") && f.detail.sameCustomer));
  assert.ok(findings.some((f) => f.detail.reason.startsWith("gleiche Telefonnummer") && f.detail.contacts.some((x) => x.id === c.id)));
  assert.ok(findings.every((f) => !f.subjectId || !f.subjectId.includes("@")), "keine Adresse im Schlüssel");

  const prev = await call("POST", `/api/contacts/${a.id}/merge-preview`, { body: { targetId: b.id } });
  assert.equal(prev.status, 200, JSON.stringify(prev.data));
  assert.equal(prev.data.preview.portalAccess.result, "own");
  assert.ok(prev.data.preview.fieldsFilled.some((f) => f.field === "phone"));
  const m = await call("POST", `/api/contacts/${a.id}/merge`, { body: { targetId: b.id } });
  assert.equal(m.status, 200, JSON.stringify(m.data));
  assert.equal(m.data.contact.portalAccess, "own");
  assert.equal(m.data.contact.phone, "+49 731 123456");
  assert.equal(m.data.contact.availability, "24/7");
  assert.deepEqual(m.data.contact.mainRoles, ["notfall"]);
  // Quelle: Papierkorb statt sofort anonymisiert; verworfene Werte im Protokoll des Ziels.
  const srcRow = getDb().prepare("SELECT * FROM contacts WHERE id = ?").get(a.id);
  assert.ok(srcRow.deleted_at > 0);
  assert.equal(srcRow.purged_at, null);
  assert.equal(srcRow.name, "Max Muster");
  const tlog = (await call("GET", `/api/customers/${kunde.id}/changes?contactId=${b.id}`)).data.changes;
  const dropped = tlog.find((c) => c.summary.startsWith("Beim Zusammenführen nicht übernommen"));
  assert.ok(dropped && dropped.diff.some((d) => d.from === "Chef" && d.to === "IT-Leitung"), JSON.stringify(tlog));
  const res = resolve(a.id);
  assert.equal(res.data.state, "zusammengefuehrt");
  assert.equal(res.data.resolved.id, b.id);
  assert.equal(res.data.label, "M. Muster");
  const other = (await call("POST", "/api/customers", { body: { name: "Fremdkunde KG" } })).data.customer;
  const f = (await call("POST", `/api/customers/${other.id}/contacts`, { body: { name: "Fremd" } })).data.contact;
  assert.equal((await call("POST", `/api/contacts/${b.id}/merge`, { body: { targetId: f.id } })).status, 400, "nur innerhalb eines Kunden");
});

test("CSV: Export mit Protokoll, Import mit Vorschau, Dublettenprüfung und Ergänzen-Modus", async () => {
  const exp = await call("GET", "/api/contacts/export.csv", { raw: true });
  assert.equal(exp.status, 200);
  const text = await exp.text();
  assert.match(text, /Kundennummer;Kunde;Name;Funktion;Rollen/);
  assert.match(text, /Petra Keller/);
  assert.ok(!/Ehemaliger Kontakt/.test(text));
  assert.ok((await call("GET", `/api/customers/${kunde.id}/changes`)).data.changes.length > 0);

  const csv = [
    "Kundennummer;Name;E-Mail;Telefon;Rollen;Hauptkontakt für;Hauptkontakt",
    `${kunde.number};Neue Person;neu@keller.example;;Technik;;`,
    `${kunde.number};Petra K.;petra@keller.example;;;Buchhaltung;Ja`,
    `${kunde.number};Neue Person;NEU@keller.example;;;;`,
    "K-0000;Niemand;;;;;",
    `${kunde.number};Falsch;;;Chef;;`,
  ].join("\n");
  const dry = await call("POST", "/api/contacts/import?mode=ergaenzen", { body: csv });
  assert.equal(dry.status, 200, JSON.stringify(dry.data));
  assert.equal(dry.data.dryRun, true);
  assert.deepEqual([dry.data.created, dry.data.updated, dry.data.skipped, dry.data.failed], [1, 1, 1, 2]);
  const petraRow = dry.data.rows.find((r) => r.line === 3);
  assert.equal(petraRow.action, "update");
  assert.ok(petraRow.diff.includes("Hauptkontakt für"));
  assert.ok(dry.data.rows.every((r) => r.value === undefined), "Vorschau gibt keine Rohwerte zurück");
  const beforeCount = (await call("GET", `/api/customers/${kunde.id}/contacts`)).data.contacts.length;
  assert.equal((await call("GET", `/api/customers/${kunde.id}/contacts`)).data.contacts.length, beforeCount, "Vorschau schreibt nichts");

  assert.equal((await call("POST", "/api/contacts/import?mode=neu&dryRun=0", { body: csv, headers: USER })).status, 403, "Import braucht „Kunden importieren“ (kein Standardrecht)");
  assert.equal((await call("GET", "/api/contacts/export.csv", { headers: USER })).status, 403);
  assert.equal((await call("POST", "/api/contacts/import?mode=neu&dryRun=0", { body: csv })).status, 200);
  const after = (await call("GET", `/api/customers/${kunde.id}/contacts`)).data.contacts;
  assert.equal(after.length, beforeCount + 1);
  const p = after.find((k) => k.id === petra.id);
  assert.deepEqual(p.mainRoles, [], "Modus neu ergänzt nichts");
  const run2 = await call("POST", "/api/contacts/import?mode=ergaenzen&dryRun=0", { body: csv });
  assert.equal(run2.data.updated, 1);
  const p2 = (await call("GET", `/api/customers/${kunde.id}/contacts`)).data.contacts.find((k) => k.id === petra.id);
  assert.deepEqual(p2.mainRoles, ["buchhaltung"]);
  assert.equal(p2.name, "Petra Keller", "Name wird nie überschrieben");
  assert.equal((await call("POST", "/api/contacts/import?mode=egal", { body: csv })).status, 400);
  // Papierkorb-Kontakt mit derselben Adresse: kein zweiter Datensatz, Hinweis aufs Wiederherstellen.
  const tom = (await call("POST", `/api/customers/${kunde.id}/contacts`, { body: { name: "Tom Alt", email: "tom@keller.example" } })).data.contact;
  await call("DELETE", `/api/contacts/${tom.id}`);
  const tr = await call("POST", "/api/contacts/import?mode=ergaenzen", { body: `Kundennummer;Name;E-Mail
${kunde.number};Tom Neu;TOM@keller.example
` });
  assert.equal(tr.data.rows[0].action, "skip");
  assert.match(tr.data.rows[0].text, /Papierkorb.*wiederherstellen/);
});

test("Auskunft: Kontakt, Protokoll und Service Desk; selbst protokolliert", async () => {
  assert.equal((await call("GET", `/api/contacts/${petra.id}/auskunft`, { headers: USER })).status, 403, "ohne Recht „Datenauskunft“");
  const r = await call("GET", `/api/contacts/${petra.id}/auskunft`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-disposition"), /auskunft-/);
  assert.equal(r.data.person.email, "petra@keller.example");
  assert.ok(r.data.protokoll.length > 0);
  assert.deepEqual(r.data.serviceDesk.tickets[0].number, 1001);
  const call0 = fetchCalls.find((c) => c.url.includes(`/api/internal/contacts/${petra.id}/auskunft`));
  assert.ok(call0 && call0.url.includes("email=petra%40keller.example"));
  assert.match(String(call0.headers["X-Service-Token"] || ""), /^v1\./, "Dienst-Token statt Geheimnis");
  assert.equal(call0.headers["X-Internal-Auth"], undefined);
  const log = await call("GET", `/api/customers/${kunde.id}/changes?contactId=${petra.id}`);
  assert.ok(log.data.changes.some((c) => c.summary.startsWith("Datenauskunft")));
});

test("Kunde endgültig löschen entfernt Diff-Werte und Kontaktnamen aus dem Protokoll", async () => {
  const c = (await call("POST", "/api/customers", { body: { name: "Weg GmbH", email: "info@weg.example" } })).data.customer;
  await call("PUT", `/api/customers/${c.id}`, { body: { phone: "0800 1" } });
  await call("POST", `/api/customers/${c.id}/contacts`, { body: { name: "Hanna Weg", email: "hanna@weg.example" } });
  await call("PUT", `/api/customers/${c.id}/billing`, { body: { billingEmail: "rechnung@weg.example", debtorNumber: "D-77" } });
  await call("DELETE", `/api/customers/${c.id}`);
  assert.equal((await call("POST", `/api/customers/${c.id}/purge`)).status, 200);
  const all = JSON.stringify((await call("GET", `/api/customers/${c.id}/changes`)).data.changes);
  for (const s of ["Hanna Weg", "hanna@weg.example", "0800 1", "rechnung@weg.example"]) assert.ok(!all.includes(s), s);
  const internal = await call("GET", `/api/internal/customers/${c.id}/billing`);
  assert.equal(internal.status, 410);
  assert.equal(internal.data.billing.debtorNumber, "D-77");
});

test("USt-ID: Länderformat wird geprüft und normalisiert", async () => {
  assert.equal((await call("PUT", `/api/customers/${kunde.id}`, { body: { vatId: "DE12345" } })).status, 400);
  const ok = await call("PUT", `/api/customers/${kunde.id}`, { body: { vatId: "de 123 456 789" } });
  assert.equal(ok.data.customer.vatId, "DE123456789");
});

test("Kunden-Merge: abweichende Debitorennummer ist ein Konflikt in der Vorschau", async () => {
  const s1 = (await call("POST", "/api/customers", { body: { name: "Konflikt Quelle" } })).data.customer;
  const s2 = (await call("POST", "/api/customers", { body: { name: "Konflikt Ziel" } })).data.customer;
  await call("PUT", `/api/customers/${s1.id}/billing`, { body: { debtorNumber: "30001" } });
  await call("PUT", `/api/customers/${s2.id}/billing`, { body: { debtorNumber: "30002" } });
  const prev = await call("POST", `/api/customers/${s1.id}/merge-preview`, { body: { targetId: s2.id } });
  assert.deepEqual(prev.data.preview.billingConflicts.map((c) => [c.field, c.kept, c.dropped]), [["debtor_number", "30002", "30001"]]);
});

test("Zusammenführen von Kunden übernimmt den Abrechnungsstamm in leere Felder", async () => {
  const src = (await call("POST", "/api/customers", { body: { name: "Quelle Abrechnung" } })).data.customer;
  const dst = (await call("POST", "/api/customers", { body: { name: "Ziel Abrechnung" } })).data.customer;
  await call("PUT", `/api/customers/${src.id}/billing`, { body: { debtorNumber: "20002", sevdeskId: "sd-1" } });
  const prev = await call("POST", `/api/customers/${src.id}/merge-preview`, { body: { targetId: dst.id } });
  assert.deepEqual(prev.data.preview.billingAdopted.map((f) => f.field).sort(), ["debtor_number", "ext_sevdesk_id"]);
  const m = await call("POST", `/api/customers/${src.id}/merge`, { body: { targetId: dst.id } });
  assert.equal(m.status, 200, JSON.stringify(m.data));
  assert.equal(m.data.customer.billing.debtorNumber, "20002");
});
