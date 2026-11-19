// Objektreferenzen `emha:<app>:<typ>:<id>` (Paket objektref, 2026-10-01): eine Identität je Objekt
// über alle Apps. Geprüft wird die kanonische Fassung in client/; die Kopien in den Apps und unter
// shared/ vergleicht scripts/test/object-ref-copies.test.js byteweise.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const R = require("@emha/stack-core/object-ref");

const C = "11111111-2222-3333-4444-555555555555";

test("parseRef: gültige Referenzen je App, normalisiert", () => {
  assert.deepEqual(R.parseRef(`emha:customers:customer:${C}`), { app: "customers", type: "customer", id: C, ref: `emha:customers:customer:${C}` });
  assert.deepEqual(R.parseRef("emha:tickets:ticket:42"), { app: "tickets", type: "ticket", id: "42", ref: "emha:tickets:ticket:42" });
  assert.equal(R.parseRef("emha:know:entry:7").type, "entry");
  assert.equal(R.parseRef("emha:runbooks:run:3").app, "runbooks");
  assert.equal(R.parseRef("emha:share:share:Ab_c-9x").id, "Ab_c-9x");
  assert.equal(R.parseRef("emha:status:monitor:12").id, "12");
  assert.equal(R.parseRef(`emha:portal:contact:${C}`).type, "contact");
  // Großgeschriebene uuid wird klein — dieselbe Identität darf nicht zwei Schreibweisen haben.
  assert.equal(R.parseRef(`emha:customers:customer:${C.toUpperCase()}`).id, C);
});

test("parseRef: Geräte tragen g<id>/r<id>, eine nackte Zahl gilt als g<id> (alte Etiketten)", () => {
  assert.equal(R.parseRef("emha:doku:device:g12").id, "g12");
  assert.equal(R.parseRef("emha:doku:device:r7").id, "r7");
  assert.equal(R.parseRef("emha:doku:device:G12").id, "g12");
  const alias = R.parseRef("emha:doku:device:12");
  assert.equal(alias.id, "g12");
  assert.equal(alias.ref, "emha:doku:device:g12", "die normalisierte Referenz trägt den Präfix");
  assert.equal(R.parseRef("emha:doku:device:x12"), null);
  assert.equal(R.parseRef("emha:doku:device:g0"), null);
  assert.equal(R.parseRef("emha:doku:device:g"), null);
});

test("parseRef: streng — falsches Muster, unbekannte App/Typ, falsche Kennung, kein String", () => {
  for (const bad of [
    "", "emha", "emha:tickets:ticket", "emha:tickets:ticket:", "emha:tickets:ticket:1:2",
    "EMHA:tickets:ticket:1", "x:tickets:ticket:1", " emha:tickets:ticket:1", "emha:tickets:ticket:1 ",
    "emha:Tickets:ticket:1", "emha:t:ticket:1", "emha:tickets:Ticket:1", "emha:tickets:ticket:1/../2",
    "emha:tickets:ticket:%2e", "emha:unbekannt:ticket:1", "emha:tickets:entry:1", "emha:labels:label:1",
    "emha:tickets:ticket:abc", "emha:tickets:ticket:0", "emha:tickets:ticket:-1",
    "emha:customers:customer:123", `emha:customers:customer:${C}x`,
    `emha:tickets:ticket:${"1".repeat(65)}`, "emha:share:share:a.b",
  ]) {
    assert.equal(R.parseRef(bad), null, `muss abgelehnt werden: ${JSON.stringify(bad)}`);
  }
  for (const bad of [null, undefined, 42, {}, ["emha:tickets:ticket:1"]]) assert.equal(R.parseRef(bad), null);
});

test("Das Grundmuster ist das der Spec", () => {
  assert.equal(String(R.REF_RE), String(/^emha:[a-z-]{2,20}:[a-z_]{2,30}:[A-Za-z0-9_-]{1,64}$/));
});

test("formatRef: baut die Zeichenkette, lehnt Ungültiges mit null ab", () => {
  assert.equal(R.formatRef({ app: "tickets", type: "ticket", id: 42 }), "emha:tickets:ticket:42");
  assert.equal(R.formatRef({ app: "doku", type: "device", id: "12" }), "emha:doku:device:g12");
  assert.equal(R.formatRef({ app: "doku", type: "device", id: "r3" }), "emha:doku:device:r3");
  assert.equal(R.formatRef({ app: "customers", type: "customer", id: C }), `emha:customers:customer:${C}`);
  assert.equal(R.formatRef({ app: "tickets", type: "ticket", id: "x" }), null);
  assert.equal(R.formatRef({ app: "pass", type: "vault", id: "1" }), null, "pass hat keinen Tresor — keine Referenz");
  assert.equal(R.formatRef(null), null);
  // Rundlauf
  for (const s of ["emha:know:entry:9", "emha:doku:location:4", "emha:tickets:quote:5", "emha:runbooks:runbook:2"]) {
    assert.equal(R.formatRef(R.parseRef(s)), s);
  }
});

test("Typtabelle: labels hat nichts Eigenes, jede App nur ihre Typen", () => {
  assert.deepEqual(R.typesOf("labels"), []);
  assert.deepEqual(R.typesOf("doku"), ["device", "location", "credential"]);
  assert.deepEqual(R.typesOf("tickets"), ["ticket", "contract", "quote", "project"]);
  assert.deepEqual(R.typesOf("customers"), ["customer"]);
  assert.deepEqual(R.typesOf("gibtsnicht"), []);
});

test("deepLinkFor: Schema laut Inventar 11, immer mit customer=, kein Hostname im Code", () => {
  const o = { domain: "beispiel.test", customer: C };
  assert.equal(R.deepLinkFor("emha:doku:device:g12", o), `https://doku.beispiel.test/?customer=${C}&device=g12#/geraet`);
  assert.equal(R.deepLinkFor("emha:doku:device:12", o), `https://doku.beispiel.test/?customer=${C}&device=g12#/geraet`);
  assert.equal(R.deepLinkFor("emha:doku:device:r7", o), `https://doku.beispiel.test/?customer=${C}&device=r7#/geraet`);
  assert.equal(R.deepLinkFor("emha:doku:location:4", o), `https://doku.beispiel.test/?customer=${C}#/kunde`);
  assert.equal(R.deepLinkFor("emha:doku:credential:4", o), `https://doku.beispiel.test/?customer=${C}#/zugangsdaten`);
  assert.equal(R.deepLinkFor(`emha:customers:customer:${C}`, { domain: "beispiel.test" }), `https://customers.beispiel.test/?customer=${C}#/kunden/${C}`);
  assert.equal(R.deepLinkFor("emha:tickets:ticket:42", o), `https://tickets.beispiel.test/#/tickets/42?customer=${C}`);
  assert.equal(R.deepLinkFor("emha:tickets:ticket:42", { domain: "beispiel.test" }), "https://tickets.beispiel.test/#/tickets/42");
  assert.equal(R.deepLinkFor("emha:tickets:quote:5", o), `https://tickets.beispiel.test/#/angebote/5?customer=${C}`);
  assert.equal(R.deepLinkFor("emha:tickets:project:3", o), `https://tickets.beispiel.test/#/projekte/3?customer=${C}`);
  assert.equal(R.deepLinkFor("emha:tickets:contract:2", o), `https://tickets.beispiel.test/#/contracts?customer=${C}`);
  assert.equal(R.deepLinkFor("emha:know:entry:9", o), `https://know.beispiel.test/?entry=9&customer=${C}`);
  assert.equal(R.deepLinkFor("emha:runbooks:run:8", o), `https://runbooks.beispiel.test/#/runs/8?customer=${C}`);
  assert.equal(R.deepLinkFor("emha:runbooks:runbook:2", o), `https://runbooks.beispiel.test/#/templates/2?customer=${C}`);
  assert.equal(R.deepLinkFor("emha:share:share:abc", o), "https://share.beispiel.test/?share=abc", "share ist ohne Kundenkontext (data-shell-customer=off)");
  assert.equal(R.deepLinkFor("emha:status:monitor:12", o), `https://status.beispiel.test/#/monitors?monitor=12&customer=${C}`);
  assert.equal(R.deepLinkFor(`emha:portal:contact:${C}`, o), `https://customers.beispiel.test/?customer=${C}#/kunden/${C}`);
  assert.equal(R.deepLinkFor(`emha:portal:contact:${C}`, { domain: "beispiel.test" }), null, "Kontakt ohne Kunde: kein Ziel");
});

test("deepLinkFor: ohne gültige Domain oder Referenz null; ein kaputter Kunde wird weggelassen", () => {
  assert.equal(R.deepLinkFor("emha:tickets:ticket:42", {}), null);
  assert.equal(R.deepLinkFor("emha:tickets:ticket:42", { domain: "evil.test/#" }), null);
  assert.equal(R.deepLinkFor("emha:tickets:ticket:42", { domain: "a b" }), null);
  assert.equal(R.deepLinkFor("kaputt", { domain: "beispiel.test" }), null);
  assert.equal(R.deepLinkFor("emha:tickets:ticket:42", { domain: "beispiel.test", customer: "x&y=1" }), "https://tickets.beispiel.test/#/tickets/42");
  // Auch ein bereits geparstes Objekt ist erlaubt.
  assert.equal(R.deepLinkFor(R.parseRef("emha:know:entry:1"), { domain: "beispiel.test" }), "https://know.beispiel.test/?entry=1");
});

test("parseRelatedQuery: ref Pflicht, customer nur uuid, label gekürzt und bereinigt", () => {
  const ok = R.parseRelatedQuery({ ref: "emha:doku:device:12", customer: C.toUpperCase(), label: "  PC-01\n\tBüro  " });
  assert.equal(ok.ok, true);
  assert.equal(ok.ref.ref, "emha:doku:device:g12");
  assert.equal(ok.customer, C);
  assert.equal(ok.label, "PC-01 Büro");
  assert.equal(R.parseRelatedQuery({}).ok, false);
  assert.equal(R.parseRelatedQuery({ ref: "emha:tickets:ticket:x" }).ok, false);
  assert.equal(R.parseRelatedQuery({ ref: "emha:tickets:ticket:1", customer: "123" }).ok, false);
  assert.equal(R.parseRelatedQuery({ ref: ["emha:tickets:ticket:1"] }).ok, false, "doppelte Parameter (Array) sind ungültig");
  assert.equal(R.parseRelatedQuery({ ref: "emha:tickets:ticket:1", label: "x".repeat(300) }).label.length, 80);
  assert.equal(R.parseRelatedQuery({ ref: "emha:tickets:ticket:1", label: "a\u0000b" }).label, "a b");
  assert.equal(R.parseRelatedQuery({ ref: "emha:tickets:ticket:1" }).customer, null);
  assert.equal(R.parseRelatedQuery({ ref: "emha:tickets:ticket:1" }).label, null);
});

test("plural: deutsches Mengenwort für Zusammenfassungen", () => {
  assert.equal(R.plural(1, "Ticket", "Tickets"), "1 Ticket");
  assert.equal(R.plural(0, "Ticket", "Tickets"), "0 Tickets");
  assert.equal(R.plural(3, "offenes Ticket", "offene Tickets"), "3 offene Tickets");
});
