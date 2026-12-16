"use strict";
// WB-02 (Design-Audit 2026-12-16): Telefonnummern im Notfallhandbuch sind anrufbar (tel:-Link).
// telHref() bereinigt die Nummer fürs Ziel (nur Ziffern und ein führendes „+“), die Anzeige bleibt
// unverändert; telLinkHtml() setzt daraus den Link mit der Klasse tel-link (Optik: shared/tokens.css).
// Die Funktionen stehen oben in public/app.js, das selbst nicht ohne DOM ladbar ist — sie werden aus
// dem Quelltext herausgelöst (Muster doku/test/policy-cards-phone.test.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");

function load() {
  const grab = (name) => {
    const m = SOURCE.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
    assert.ok(m, `${name} fehlt in emergency/public/app.js`);
    return m[0];
  };
  // escapeHtml wie im Browser (textContent/innerHTML + Anführungszeichen), ohne DOM nachgebaut.
  const escapeHtml = (v) =>
    String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  return new Function("escapeHtml", `${grab("telHref")}\n${grab("telLinkHtml")}\nreturn { telHref, telLinkHtml };`)(escapeHtml);
}

test("telHref: nur Ziffern und ein führendes Plus", () => {
  const { telHref } = load();
  assert.equal(telHref("0731 123-456"), "tel:0731123456");
  assert.equal(telHref("+49 731 123 456"), "tel:+49731123456");
  assert.equal(telHref("  +49 (731) 12 34/56 "), "tel:+49731123456");
  assert.equal(telHref("0049 731 123"), "tel:0049731123");
  assert.equal(telHref("112"), "tel:112");
});

test("telHref: „(0)“ nach der Landesvorwahl entfällt, sonst wählt die Nummer falsch", () => {
  const { telHref } = load();
  assert.equal(telHref("+49 (0) 731 123456"), "tel:+49731123456");
  assert.equal(telHref("+49(0)731123456"), "tel:+49731123456");
});

test("telHref: zwei Nummern in einem Feld ergeben kein Ziel (sonst wählt es eine falsche Nummer)", () => {
  const { telHref } = load();
  for (const v of ["0731 12345, 0171 2345678", "0731 12345 / 0171 2345678", "0731 12345; 0171 2345678", "0731 12345\n0171 2345678"]) {
    assert.equal(telHref(v), "", `„${v.replace("\n", "⏎")}“ darf kein Ziel ergeben`);
  }
  // Mehr als 15 Ziffern sind keine einzelne Nummer (E.164).
  assert.equal(telHref("0731 12345 0171 2345678"), "");
  // Ein Schrägstrich innerhalb einer Nummer bleibt erlaubt.
  assert.equal(telHref("0731/123456"), "tel:0731123456");
});

test("telHref: „(0)“ ohne Landesvorwahl bleibt als Ziffer stehen", () => {
  const { telHref } = load();
  assert.equal(telHref("(0) 731 12345"), "tel:073112345");
  assert.equal(telHref("0731 (0) 12345"), "tel:0731012345");
});

test("telHref: ein Plus mitten in der Nummer bleibt nicht stehen", () => {
  const { telHref } = load();
  assert.equal(telHref("0731 12+34"), "tel:07311234");
});

test("telHref: ohne sicheres Ziel kein Link (leer, zu kurz, Buchstaben, Platzhalter)", () => {
  const { telHref } = load();
  for (const v of ["", null, undefined, "—", "-", "12", "0800 CYBER", "über Zentrale", "ext. 12"]) {
    assert.equal(telHref(v), "", `„${v}“ darf kein Ziel ergeben`);
  }
});

test("telLinkHtml: Link mit Klasse tel-link, Anzeige unverändert und maskiert", () => {
  const { telLinkHtml } = load();
  assert.equal(telLinkHtml("+49 (0) 731 12 34"), '<a class="tel-link" href="tel:+497311234">+49 (0) 731 12 34</a>');
});

test("telLinkHtml: Text ohne Ziel bleibt reiner, maskierter Text", () => {
  const { telLinkHtml } = load();
  assert.equal(telLinkHtml("—"), "—");
  assert.equal(telLinkHtml("0800 <CYBER>"), "0800 &lt;CYBER&gt;");
  assert.equal(telLinkHtml(null), "");
});

test("alle Stellen mit Nummern im Handbuch nutzen telLinkHtml (Kontakte, Kette, Karte, Handbuch, Versicherung)", () => {
  const uses = SOURCE.match(/telLinkHtml\(/g) || [];
  // Kontakte-Tabelle (2), Alarmierungskette (1), Karte (2), Handbuch-Kette (2), Handbuch-Kontakte (2), Hotline (1) + Definition
  assert.ok(uses.length >= 10, `erwartet mindestens 10 Aufrufe samt Definition, gefunden ${uses.length}`);
  assert.ok(!/escapeHtml\((c|k)\.(phone|phone_alt|phoneAlt)\b/.test(SOURCE), "Nummern dürfen nicht mehr als reiner Text ausgegeben werden");
  assert.ok(!/\$\{p\.insuranceHotline && `Hotline \$\{p\.insuranceHotline\}`/.test(SOURCE), "Hotline der Versicherung muss ein Link sein");
});
