// shared/settings-index.js: die eine Datenquelle für Navigation, „Alle Apps“ und die Befehlspalette.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const idx = require("./settings-index.js");

const ctx = {
  url: (slug) => `https://${slug}.example.test`,
  appName: (slug) => ({ settings: "Einstellungen", tickets: "Service Desk", doku: "Dokumentation", status: "Monitoring" })[slug] || slug,
};

test("Bereiche: eindeutige Ids, bekannte Gruppen, Titel und Einleitung vorhanden, Unterpunkt nach seinem Elternpunkt", () => {
  const ids = idx.SECTIONS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of idx.SECTIONS) {
    assert.ok(idx.GROUPS.includes(s.group), `${s.id}: Gruppe ${s.group}`);
    assert.ok(s.title && s.intro && s.intro.length > 20, `${s.id}: Titel und Einleitung`);
    assert.equal(typeof s.admin, "boolean", `${s.id}: admin`);
    if (s.sub) assert.ok(ids.includes(s.id.split("/")[0]), `${s.id}: Elternpunkt`);
  }
  // Außer „Meine Rechte“ nur für Administratoren.
  assert.deepEqual(idx.SECTIONS.filter((s) => !s.admin).map((s) => s.id), ["konto"]);
  // Jede Gruppe wird benutzt.
  for (const g of idx.GROUPS) assert.ok(idx.SECTIONS.some((s) => s.group === g), g);
});

test("Alte Adressen führen weiter zum richtigen Bereich (nichts geht verloren)", () => {
  const to = (hash) => (idx.resolve(hash).section || {}).id;
  assert.equal(to("#/konto"), "konto");
  assert.equal(to("#/unternehmen"), "unternehmen");
  assert.equal(to("#/email"), "email");
  assert.equal(to("#/chat"), "chat");
  assert.equal(to("#/benutzer"), "benutzer");
  assert.equal(to("#/rollen"), "benutzer/rollen");
  assert.equal(to("#/benutzer/rollen"), "benutzer/rollen");
  assert.equal(to("#/werkzeuge"), "apps");
  assert.equal(to("#/abrechnung"), "abrechnung");
  assert.equal(to("#/m365"), "m365");
  assert.equal(to("#/system"), "system");
  assert.equal(to("#/protokoll"), "protokoll");
  assert.equal(to("#/unbekannt"), undefined);
  assert.equal(to(""), undefined);
});

test("Rest der Adresse bleibt erhalten (Microsoft-Rücksprung, Protokoll › Alle Apps)", () => {
  assert.deepEqual(idx.resolve("#/m365/verbunden/abc").rest, ["verbunden", "abc"]);
  assert.equal(idx.resolve("#/protokoll/alle").section.id, "protokoll");
  assert.deepEqual(idx.resolve("#/protokoll/alle").rest, ["alle"]);
  assert.deepEqual(idx.resolve("#/rollen").rest, []);
});

test("Verzeichnis: jede Einstellung hat Titel, Beschreibung und eine echte Hash-Route; Apps ohne Einstellungen stehen extra", () => {
  for (const a of idx.APPS) {
    assert.ok(a.intro && a.items.length, a.slug);
    for (const i of a.items) {
      assert.ok(i.title && i.desc, `${a.slug}: ${i.title}`);
      assert.ok(i.hash === "" || /^#\/[\w/-]+(\?[\w=&-]+)?$/.test(i.hash), `${a.slug}: ${i.hash}`);
    }
  }
  assert.deepEqual(idx.appDirectory().map((a) => a.slug), idx.APPS.map((a) => a.slug));
  for (const slug of idx.NO_SETTINGS) assert.ok(!idx.APPS.some((a) => a.slug === slug), `${slug} hat Einstellungen und steht trotzdem in NO_SETTINGS`);
  // Die vier Apps aus dem Befundbericht (Monitoring, Runbooks, Notfallhandbuch, Dateiversand, Websites) sind erfasst.
  for (const slug of ["status", "runbooks", "emergency", "share", "sites"]) {
    assert.ok(idx.APPS.some((a) => a.slug === slug) || idx.NO_SETTINGS.includes(slug), slug);
  }
});

test("Suche: Synonyme finden den Bereich (smtp, benutzer, rolle, signatur …)", () => {
  const top = (q) => (idx.search(q, ctx)[0] || {}).label;
  assert.equal(top("smtp"), "Einstellungen › E-Mail");
  assert.equal(top("benutzer"), "Einstellungen › Benutzer");
  assert.equal(top("rolle"), "Einstellungen › Rollen");
  assert.match(idx.search("signatur", ctx).map((e) => e.label).join("|"), /Unternehmen/);
  assert.match(idx.search("logo", ctx).map((e) => e.label).join("|"), /Unternehmen/);
  assert.match(idx.search("sla", ctx).map((e) => e.label).join("|"), /Service Desk › Service-Level › Zeiten/);
  assert.match(idx.search("winget", ctx).map((e) => e.label).join("|"), /Dokumentation › Software › Softwarekatalog/);
  assert.match(idx.search("alarmregeln", ctx).map((e) => e.label).join("|"), /Monitoring/);
  assert.equal(top("nummernkreis"), "Einstellungen › Kundenstamm");
});

test("Suche: Umlaute und Großschreibung egal, mehrere Wörter müssen alle passen, Unsinn findet nichts", () => {
  assert.ok(idx.search("GESCHÄFTSZEITEN", ctx).length);
  assert.ok(idx.search("geschaeftszeiten", ctx).length);
  assert.ok(idx.search("e-mail eingang", ctx).length);
  assert.deepEqual(idx.search("xyzzy123", ctx), []);
  assert.deepEqual(idx.search("   ", ctx), []);
});

test("Suche: Treffer tragen die richtige Adresse (Einstellungen: #/<bereich>, Apps: <app>/#/<route>)", () => {
  const e = idx.search("smtp", ctx)[0];
  assert.equal(e.url, "https://settings.example.test/#/email");
  const t = idx.search("automationen", ctx).find((x) => x.slug === "tickets");
  assert.equal(t.url, "https://tickets.example.test/#/ablaeufe/automationen");
  const noBase = idx.search("smtp", { appName: ctx.appName });
  assert.deepEqual(noBase, [], "ohne Adresse keine toten Treffer");
});

test("Suche: Titel-Treffer stehen vor reinen Synonym-Treffern; Ergebnisse sind begrenzt", () => {
  const r = idx.search("rollen", ctx);
  assert.equal(r[0].label, "Einstellungen › Rollen");
  assert.ok(idx.search("e", ctx, 3).length <= 3);
});
