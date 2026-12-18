// Kopf und Fuss des Portals (Audit 2026-12-16 TK-02/ID-01): immer Logo ODER Firmenname plus
// „Kundenportal“, Anmeldeseiten in einer Spalte in Kartenbreite, Fuss nur mit echten Angaben.
// Rein statisch bzw. im vm-Kontext -- ohne Server und ohne Browser.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PUBLIC = path.join(__dirname, "..", "public");
const read = (f) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
const pages = fs.readdirSync(PUBLIC).filter((f) => f.endsWith(".html"));
const LOGIN_PAGES = ["index.html", "anmelden.html", "404.html"];

test("jede Portalseite: Kopf mit Logo, Name (data-brand=\"name\") und „Kundenportal“, header.js vor footer.js", () => {
  assert.ok(pages.length >= 16);
  for (const f of pages) {
    const html = read(f);
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    assert.match(header, /id="portal-it-logo"/, `${f}: Logo`);
    assert.match(header, /<span class="brand-name" id="portal-brand-name" data-brand="name" hidden><\/span>/, `${f}: Firmenname`);
    assert.match(header, /<span class="brand-product">Kundenportal<\/span>/, `${f}: Kundenportal`);
    const h = html.indexOf('<script src="/header.js"></script>');
    const foot = html.indexOf('<script src="/footer.js"></script>');
    assert.ok(h > 0 && foot > h, `${f}: header.js vor footer.js`);
    assert.doesNotMatch(html, /<script>(?!<\/script>)|onclick=|style="/, `${f}: keine Inline-Skripte`);
    // Kein fester Markenname im Code: der Name kommt zur Laufzeit aus brand.js.
    assert.doesNotMatch(html, /emha/i, `${f}: kein Markenname`);
  }
});

test("Anmeldeseiten stehen in der Kartenspalte (main.page-login), die übrigen nicht", () => {
  for (const f of pages) {
    const html = read(f);
    assert.equal(/<main id="main" class="page-login">/.test(html), LOGIN_PAGES.includes(f), f);
  }
  const css = read("portal.css");
  assert.match(css, /--w-login: 420px;/);
  assert.match(css, /\.page-login \{ --page-max: calc\(var\(--w-login\) \+ 2 \* var\(--space-4\)\); \}/);
  assert.doesNotMatch(css, /\.card-narrow \{ max-width/, "die Karte ist nicht mehr schmaler als die Spalte");
});

test("Fuss-Gerüst: Absender, Telefon, Impressum und Datenschutz alle ausgeblendet, bis es sie wirklich gibt", () => {
  for (const f of pages) {
    const html = read(f);
    assert.match(html, /<footer class="app-footer" id="app-footer" hidden>/, f);
    assert.match(html, /<span id="app-footer-sender" hidden>Kundenportal von <span id="app-footer-name"><\/span><\/span>/, f);
    assert.match(html, /<a id="app-footer-phone" href="#" hidden><\/a>/, f);
    assert.match(html, /<a id="app-footer-imprint" href="#"[^>]* hidden>Impressum<\/a>/, f);
    assert.match(html, /<a id="app-footer-privacy" href="#"[^>]* hidden>Datenschutz<\/a>/, f);
  }
});

test("Anmeldeseiten: beide haben die Überschrift „Anmelden“, „Kundenportal“ steht nur im Kopf und im Fuss", () => {
  for (const f of ["index.html", "anmelden.html"]) {
    assert.match(read(f), /<h1>Anmelden<\/h1>/, f);
  }
});

// --- header.js / footer.js im vm-Kontext ---------------------------------------------------------

function el(extra = {}) {
  const listeners = {};
  return { hidden: false, textContent: "", alt: "", listeners, addEventListener(t, fn) { listeners[t] = fn; }, ...extra };
}
function setup({ brand, hostname = "portal.muster.de", logo = "pending", withNameEl = true }) {
  const brandNodes = [];
  const nameEl = withNameEl ? el({ hidden: true }) : null;
  const logoEl = logo === "none" ? null : el({ hidden: true, complete: logo !== "pending", naturalWidth: logo === "ok" ? 120 : 0 });
  const footer = el({ hidden: true });
  const sender = el({ hidden: true });
  const link = el({ hidden: true, href: "#" });
  const senderName = el();
  const phone = el({ hidden: true, href: "#" });
  const imprint = el({ hidden: true, href: "#" });
  const sep = el({ hidden: false, classList: { contains: (c) => c === "sep" } });
  if (nameEl) nameEl.nextElementSibling = sep;
  const byId = {
    "portal-brand-name": nameEl, "portal-it-logo": logoEl, "app-footer": footer, "app-footer-sender": sender,
    "app-footer-name": senderName, "app-footer-phone": phone, "app-footer-imprint": imprint, "app-footer-privacy": link,
  };
  const document = {
    getElementById: (id) => byId[id] || null,
    querySelectorAll: () => [nameEl, ...brandNodes].filter(Boolean),
  };
  const window = { stackBrand: brand };
  return { ctx: { window, document, location: { hostname }, fetch: null, console }, nameEl, logoEl, footer, sender, link, senderName, phone, imprint, sep };
}
const run = (file, ctx) => vm.runInNewContext(read(file), ctx);

test("header.js: Logo lädt -> Logo statt Name; Logo fehlt (204/Fehler) -> Firmenname", () => {
  const ok = setup({ brand: { name: "Muster IT GmbH" } });
  run("header.js", ok.ctx);
  assert.equal(ok.nameEl.textContent, "Muster IT GmbH");
  assert.equal(ok.nameEl.hidden, true, "bis das Bild entschieden ist, steht kein Name");
  ok.logoEl.listeners.load();
  assert.equal(ok.logoEl.hidden, false);
  assert.equal(ok.nameEl.hidden, true);
  assert.equal(ok.logoEl.alt, "Muster IT GmbH");

  const fail = setup({ brand: { name: "Muster IT GmbH" } });
  run("header.js", fail.ctx);
  fail.logoEl.listeners.error();
  assert.equal(fail.nameEl.hidden, false);
  assert.equal(fail.logoEl.hidden, true);
});

test("header.js: Bild schon fertig, bevor das Skript läuft", () => {
  const done = setup({ brand: { name: "Muster IT" }, logo: "ok" });
  run("header.js", done.ctx);
  assert.equal(done.logoEl.hidden, false);
  assert.equal(done.nameEl.hidden, true);
  const broken = setup({ brand: { name: "Muster IT" }, logo: "broken" });
  run("header.js", broken.ctx);
  assert.equal(broken.nameEl.hidden, false);
  assert.equal(broken.logoEl.hidden, true);
});

test("header.js: Name aus BRAND_NAME, sonst DOMAIN, sonst Basisdomain des Hostnamens, sonst keiner", () => {
  const a = setup({ brand: { name: "Muster IT", domain: "muster.de" }, logo: "broken" });
  run("header.js", a.ctx);
  assert.equal(a.ctx.window.portalBrand.name, "Muster IT");
  const b = setup({ brand: { name: "", domain: "muster.de" }, logo: "broken" });
  run("header.js", b.ctx);
  assert.equal(b.ctx.window.portalBrand.name, "muster.de");
  const c = setup({ brand: undefined, hostname: "portal.kunde.de", logo: "broken" });
  run("header.js", c.ctx);
  assert.equal(c.ctx.window.portalBrand.name, "kunde.de");
  const d = setup({ brand: undefined, hostname: "localhost", logo: "broken" });
  run("header.js", d.ctx);
  assert.equal(d.ctx.window.portalBrand.name, "");
  assert.equal(d.nameEl.hidden, true, "ohne Namen bleibt der Kopf bei „Kundenportal“, kein leerer Name");
  assert.equal(d.sep.hidden, true, "und kein einzelner Schrägstrich davor");
  assert.equal(a.sep.hidden, false, "mit Namen bleibt der Trenner");
});

function footerCtx(name, config) {
  const s = setup({ brand: { name } });
  s.ctx.window.portalBrand = { name };
  s.ctx.fetch = () => Promise.resolve(config === null ? { ok: false } : { ok: true, json: async () => config });
  return s;
}
const settle = () => new Promise((r) => setImmediate(r));

test("footer.js: Absender nur mit Namen, Datenschutz-Link nur mit URL; ohne beides bleibt der Fuss weg", async () => {
  const both = footerCtx("Muster IT", { privacyUrl: "https://www.muster.de/datenschutz" });
  run("footer.js", both.ctx);
  await settle();
  assert.equal(both.footer.hidden, false);
  assert.equal(both.sender.hidden, false);
  assert.equal(both.senderName.textContent, "Muster IT");
  assert.equal(both.link.hidden, false);
  assert.equal(both.link.href, "https://www.muster.de/datenschutz");
  assert.equal(both.phone.hidden, true, "ohne Telefon kein Telefon-Link");
  assert.equal(both.imprint.hidden, true, "ohne Impressum-URL kein Link ins Leere");

  const nameOnly = footerCtx("Muster IT", { privacyUrl: null });
  run("footer.js", nameOnly.ctx);
  await settle();
  assert.equal(nameOnly.footer.hidden, false);
  assert.equal(nameOnly.link.hidden, true, "kein Link ins Leere");

  const urlOnly = footerCtx("", { privacyUrl: "https://www.muster.de/datenschutz" });
  run("footer.js", urlOnly.ctx);
  await settle();
  assert.equal(urlOnly.sender.hidden, true);
  assert.equal(urlOnly.link.hidden, false);

  const nothing = footerCtx("", null);
  run("footer.js", nothing.ctx);
  await settle();
  assert.equal(nothing.footer.hidden, true);

  const down = footerCtx("Muster IT", null);
  down.ctx.fetch = () => Promise.reject(new Error("offline"));
  run("footer.js", down.ctx);
  await settle();
  assert.equal(down.sender.hidden, false, "bei Stoerung bleibt der Absender aus der Umgebung");
  assert.equal(down.link.hidden, true);
});

test("footer.js: Firmendaten gehen vor BRAND_NAME; Telefon als tel:-Link, Impressum und Datenschutz als Links", async () => {
  const s = footerCtx("Umgebungsname", {
    name: "Muster IT GmbH", phone: "+49 (731) 12 34-56", imprintUrl: "https://www.muster.de/impressum", privacyUrl: "https://www.muster.de/datenschutz",
  });
  run("footer.js", s.ctx);
  await settle();
  assert.equal(s.senderName.textContent, "Muster IT GmbH");
  assert.equal(s.phone.hidden, false);
  assert.equal(s.phone.href, "tel:+49731123456");
  assert.equal(s.phone.textContent, "+49 (731) 12 34-56");
  assert.equal(s.imprint.hidden, false);
  assert.equal(s.imprint.href, "https://www.muster.de/impressum");
  assert.equal(s.link.hidden, false);
  assert.equal(s.footer.hidden, false);
});

test("footer.js: nur Telefon -- der Fuss erscheint, Impressum bleibt weg; fremde Schemata werden nicht verlinkt", async () => {
  const phoneOnly = footerCtx("", { phone: "0731 123456", imprintUrl: "javascript:alert(1)", privacyUrl: "ftp://x" });
  run("footer.js", phoneOnly.ctx);
  await settle();
  assert.equal(phoneOnly.footer.hidden, false);
  assert.equal(phoneOnly.phone.href, "tel:0731123456");
  assert.equal(phoneOnly.imprint.hidden, true);
  assert.equal(phoneOnly.link.hidden, true);
  assert.equal(phoneOnly.sender.hidden, true);
});

test("footer.js: Seite ohne Fuss-Gerüst wirft nicht", () => {
  const ctx = { window: {}, document: { getElementById: () => null }, fetch: () => assert.fail("kein Abruf ohne Fuss") };
  vm.runInNewContext(read("footer.js"), ctx);
});

test("common.js: die Kundenhülle im Kopf erscheint nur mit Kundennamen (kein einzelner Schrägstrich)", () => {
  assert.match(read("common.js"), /customerWrap\.hidden = !me\.customerName;/);
});

test("header.js (Welle 5, Portal-Kopf): Firmenname aus den Firmendaten ersetzt BRAND_NAME im Kopf, Rückfall bei fehlender Antwort", async () => {
  const withCompany = setup({ brand: { name: "Muster IT" }, logo: "broken" });
  withCompany.ctx.fetch = () => Promise.resolve({ ok: true, json: async () => ({ name: "Muster IT GmbH & Co. KG" }) });
  run("header.js", withCompany.ctx);
  assert.equal(withCompany.nameEl.textContent, "Muster IT", "bis die Antwort da ist: Name der Umgebung");
  await settle();
  assert.equal(withCompany.nameEl.textContent, "Muster IT GmbH & Co. KG");
  assert.equal(withCompany.nameEl.hidden, false);
  assert.equal(await withCompany.ctx.window.portalBrand.config().then((d) => d.name), "Muster IT GmbH & Co. KG", "eine Antwort für Kopf und Fuss");

  const logoFirst = setup({ brand: { name: "Muster IT" } });
  logoFirst.ctx.fetch = () => Promise.resolve({ ok: true, json: async () => ({ name: "Muster IT GmbH" }) });
  run("header.js", logoFirst.ctx);
  logoFirst.logoEl.listeners.load();
  await settle();
  assert.equal(logoFirst.logoEl.alt, "Muster IT GmbH", "der Firmenname ist auch der Name zum Logo");
  assert.equal(logoFirst.nameEl.hidden, true);

  const logoFails = setup({ brand: { name: "Muster IT" } });
  logoFails.ctx.fetch = () => Promise.resolve({ ok: true, json: async () => ({ name: "Muster IT GmbH" }) });
  run("header.js", logoFails.ctx);
  await settle();
  logoFails.logoEl.listeners.error();
  assert.equal(logoFails.nameEl.textContent, "Muster IT GmbH");
  assert.equal(logoFails.nameEl.hidden, false);

  const noCompany = setup({ brand: { name: "Muster IT" }, logo: "broken" });
  noCompany.ctx.fetch = () => Promise.reject(new Error("settings weg"));
  run("header.js", noCompany.ctx);
  await settle();
  assert.equal(noCompany.nameEl.textContent, "Muster IT", "Rückfall BRAND_NAME");
  assert.equal(noCompany.nameEl.hidden, false);

  const noBrand = setup({ brand: undefined, hostname: "localhost", logo: "broken" });
  noBrand.ctx.fetch = () => Promise.resolve({ ok: true, json: async () => ({ name: "Muster IT GmbH" }) });
  run("header.js", noBrand.ctx);
  assert.equal(noBrand.nameEl.hidden, true);
  await settle();
  assert.equal(noBrand.nameEl.hidden, false, "ohne BRAND_NAME trägt der Firmenname den Kopf");
  assert.equal(noBrand.sep.hidden, false);
});
