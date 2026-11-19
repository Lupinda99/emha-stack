"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// Exportvorlagen der Abrechnung (Tiefe-Audit A3 Paket 2): Formate, Verwaltung, Geheimnis, interne Liste.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const H = require("./helper");

H.setup("settings-billing-");
const { createApp } = require("../server");
const F = require("@emha/stack-core/billing-formats");
const { getDb } = require("../lib/db");
const secrets = require("../lib/secrets");

const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", name: "Ben Keller", email: "b.keller@example.test", isActive: true },
  },
});
let server;
let base;
const call = H.caller(() => base);

before(async () => {
  server = await H.listen(createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

const DATEV = { consultantNo: "1234567", clientNo: "12345", fiscalYearStart: "01-01", accountLength: 4, chart: "SKR03", revenueAccounts: { 1900: "8400", 700: "8300" } };

test("normalizeConfig: DATEV-Pflichtfelder, Kontenlänge, Platzhalter", () => {
  assert.ok(F.normalizeConfig("datev_csv", {}).errors.consultantNo);
  assert.ok(F.normalizeConfig("datev_csv", { ...DATEV, revenueAccounts: { 1900: "84000" } }).errors.revenueAccounts);
  assert.ok(F.normalizeConfig("csv", { positionText: "{unbekannt}" }).errors.positionText);
  const ok = F.normalizeConfig("datev_csv", DATEV);
  assert.deepEqual(ok.value.revenueAccounts, { 1900: "8400", 700: "8300" });
  const csv = F.normalizeConfig("csv", { columns: ["betrag", "text", "gibtsnicht", "betrag"] });
  assert.deepEqual(csv.value.columns, ["betrag", "text"]);
  assert.ok(F.normalizeConfig("csv", { delimiter: ",", decimal: "," }).errors.decimal);
});

test("DATEV-Buchungsstapel: EXTF-Kopf, eine Buchung je Steuersatz, CP1252, Storno mit Haben", () => {
  const cfg = F.normalizeConfig("datev_csv", DATEV).value;
  const snap = F.sampleSnapshot();
  snap.customer = { name: "Müller & Söhne", number: "10001" };
  const file = F.renderDatev(F.document(snap, cfg), cfg, { now: Date.UTC(2026, 1, 1) });
  assert.ok(Buffer.isBuffer(file.body));
  assert.ok(file.body.includes(0xfc), "ü als CP1252-Byte");
  const lines = file.body.toString("latin1").split("\r\n");
  assert.match(lines[0], /^"EXTF";700;21;"Buchungsstapel";13;20260201000000000;/);
  assert.ok(lines[0].includes(";1234567;12345;20260101;4;20260101;20260131;"));
  assert.ok(lines[1].startsWith("Umsatz (ohne Soll/Haben-Kz);Soll/Haben-Kennzeichen"));
  // 1.169,80 netto + 222,26 USt = 1.392,06 brutto an 8400, Debitor = Kundennummer.
  assert.equal(lines[2], '1392,06;"S";"EUR";;;"";10001;8400;"";3101;"AB-2026-01-0001";"";;"Müller & Söhne 01.01.2026-31.01.2026"');
  const storno = F.renderDatev(F.document(snap, cfg), cfg, { storno: true, now: 0 });
  assert.ok(storno.body.toString("latin1").split("\r\n")[2].startsWith('1392,06;"H";'));
  assert.match(storno.name, /Storno/);
  // Kundennummer keine Debitorennummer, kein Sammeldebitor → klarer Fehler statt falscher Datei.
  snap.customer.number = "K-7";
  assert.match(F.renderDatev(F.document(snap, cfg), cfg).error, /Debitorennummer/);
  const withDefault = F.normalizeConfig("datev_csv", { ...DATEV, defaultDebtor: "19999" }).value;
  assert.ok(F.renderDatev(F.document(snap, withDefault), withDefault).body.toString("latin1").includes(";19999;8400;"));
});

test("CSV: Spaltenwahl und Reihenfolge, Dezimalzeichen, BOM, Schutz gegen Formeln, datensparsamer Text", () => {
  const cfg = F.normalizeConfig("csv", { columns: ["betrag", "text", "datum"], decimal: ".", dateFormat: "YYYY-MM-DD" }).value;
  const snap = F.sampleSnapshot();
  snap.items[1].text = "=HYPERLINK(1)";
  const out = F.renderCsv(F.document(snap, cfg), cfg).body.toString("utf8");
  assert.ok(out.startsWith("﻿Betrag netto;Text;Datum\r\n"));
  assert.ok(out.includes("850.00;"));
  assert.ok(out.includes("'=HYPERLINK(1)"));
  const privacy = F.normalizeConfig("csv", { privacy: true, columns: ["text"] }).value;
  const priv = F.renderCsv(F.document(F.sampleSnapshot(), privacy), privacy).body.toString("utf8");
  assert.ok(priv.includes("AZ0 – Normale Arbeit 12.01.2026 (T-1001)"));
  assert.ok(!priv.includes("Treiber"));
});

test("Verwaltung: nur Admins, Anlegen, erste Vorlage ist Standard, Beispieldatei", async () => {
  assert.equal((await call("GET", "/api/billing", { headers: H.USER })).status, 403);
  const bad = await call("POST", "/api/billing", { body: { name: "DATEV", kind: "datev_csv", config: {} } });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.fields["config.consultantNo"]);
  const r = await call("POST", "/api/billing", { body: { name: "DATEV Steuerbüro", kind: "datev_csv", config: DATEV } });
  assert.equal(r.status, 201);
  assert.equal(r.data.template.isDefault, true);
  const sample = await call("GET", `/api/billing/${r.data.template.id}/sample`);
  assert.equal(sample.status, 200);
  assert.ok(sample.text.includes("EXTF"));
  const list = await call("GET", "/api/billing");
  assert.ok(list.data.kinds.lexoffice.push);
  assert.equal(list.data.templates.length, 1);
});

test("API-Schlüssel: verschlüsselt gespeichert, nie ausgeliefert, beim Artwechsel verworfen, im Protokoll maskiert", async () => {
  const r = await call("POST", "/api/billing", { body: { name: "lexoffice", kind: "lexoffice", config: {}, secret: "lex-key-1234567890" } });
  assert.equal(r.status, 201);
  const t = r.data.template;
  assert.equal(t.hasSecret, true);
  assert.ok(!JSON.stringify(r.data).includes("lex-key"));
  const row = getDb().prepare("SELECT secret_enc FROM billing_templates WHERE id = ?").get(t.id);
  assert.match(row.secret_enc, /^v2:/);
  assert.equal(secrets.open(row.secret_enc, `billing_templates.secret:${t.id}`), "lex-key-1234567890");
  assert.ok(secrets.inventory(getDb()).stores.billing.total >= 1, "Ablage ist für Umschlüsselung angemeldet");
  const internal = await call("GET", "/api/internal/billing/templates", { headers: H.INTERNAL });
  assert.equal(internal.status, 200);
  assert.ok(!JSON.stringify(internal.data).includes("lex-key"));
  assert.ok(!JSON.stringify(internal.data).includes("secret_enc"));
  const changed = await call("PUT", `/api/billing/${t.id}`, { body: { name: "jetzt CSV", kind: "csv", config: {} } });
  assert.equal(changed.data.secretDropped, true);
  assert.equal(changed.data.template.hasSecret, false);
  const audit = getDb().prepare("SELECT before_json, after_json FROM audit WHERE action LIKE 'billing.template.%'").all();
  assert.ok(audit.length >= 3);
  assert.ok(!JSON.stringify(audit).includes("lex-key"));
  assert.equal((await call("POST", "/api/billing", { body: { name: "x", kind: "csv", config: {}, secret: "abcdefghij" } })).status, 400);
});

test("Interne Liste: nur aktive Vorlagen, Standard wandert beim Löschen weiter", async () => {
  const all = (await call("GET", "/api/billing")).data.templates;
  const def = all.find((t) => t.isDefault);
  const other = all.find((t) => !t.isDefault);
  assert.equal((await call("PUT", `/api/billing/${other.id}`, { body: { name: other.name, kind: other.kind, config: other.config, active: false } })).status, 200);
  let internal = (await call("GET", "/api/internal/billing/templates", { headers: H.INTERNAL })).data.templates;
  assert.ok(!internal.some((t) => t.id === other.id));
  assert.equal((await call("GET", "/api/internal/billing/templates", { headers: H.PROXY || { "X-Internal-Auth": "falsch" } })).status, 403);
  await call("PUT", `/api/billing/${other.id}`, { body: { name: other.name, kind: other.kind, config: other.config, active: true } });
  assert.equal((await call("DELETE", `/api/billing/${def.id}`)).status, 204);
  internal = (await call("GET", "/api/internal/billing/templates", { headers: H.INTERNAL })).data.templates;
  assert.equal(internal.find((t) => t.id === other.id).isDefault, true);
});

test("DATEV: Lauf über die Grenze des Wirtschaftsjahres wird abgelehnt", () => {
  const cfg = F.normalizeConfig("datev_csv", { ...DATEV, fiscalYearStart: "07-15" }).value;
  const snap = F.sampleSnapshot();
  snap.periodFrom = "2026-07-01";
  snap.periodTo = "2026-07-31";
  assert.match(F.renderDatev(F.document(snap, cfg), cfg).error, /Wirtschaftsjahres \(Beginn 15\.07\.\)/);
  snap.periodFrom = "2026-07-15";
  const ok = F.renderDatev(F.document(snap, cfg), cfg, { now: 0 });
  assert.ok(ok.body.toString("latin1").split("\r\n")[0].includes(";20260715;4;20260715;20260731;"));
});
