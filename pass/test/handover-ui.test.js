// „Per Einmal-Link teilen“ (TX-04): Empfang im Einmal-Link-Formular. Der Handschlag (Ursprung, Quelle, Nonce, Form,
// einmalige Annahme, Zeitgrenze) ist in shared/handover.test.js geprüft; hier nur die Einbindung in pass – am
// Quelltext, weil shared/ im Image fehlt.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const secretJs = read("public/secret.js");

test("index.html: shared/handover.js steht vor secret.js (der Empfang säubert die Adresse vor dem Router)", () => {
  const html = read("public/index.html");
  const h = html.indexOf('<script src="/shared/handover.js"></script>');
  assert.ok(h > 0);
  assert.ok(h < html.indexOf('<script src="/secret.js'));
  assert.ok(h < html.indexOf('<script src="/app.js'));
});

test("Empfang: Recht pass.anlegen wie der Server, ohne Auskunft keine Übernahme", () => {
  assert.match(secretJs, /me\.permissions\.includes\("pass\.anlegen"\) \? true : "no-permission"/);
  assert.match(secretJs, /if \(!res\.ok\) return "unavailable";/);
});

test("Übernommener Wert: verdeckt (Passwortfeld mit Auge), als Eigenschaft gesetzt, nie ins Markup; Name nur als Text", () => {
  assert.match(secretJs, /<input id="secret-text" type="password" class="mono" autocomplete="off"[^>]*data-1p-ignore data-lpignore="true" data-bwignore/,
    "kein Passwortmanager-Angebot für den Wert eines Kunden");
  assert.match(secretJs, /stackReveal\(textReveal, textEl\)/);
  assert.match(secretJs, /if \(handed\) textEl\.value = secretText;/);
  assert.match(secretJs, /strong\.textContent = h\.name/);
  assert.ok(!/innerHTML[^;]*h\.name/.test(secretJs));
});

test("Kein Link ohne Klick, Verwerfen löscht, nichts landet in Speicher oder Log", () => {
  const onSecret = secretJs.slice(secretJs.indexOf("onSecret:"), secretJs.indexOf("onEnd:"));
  assert.ok(!/createSecretLink|\/api\/secrets/.test(onSecret), "die Übernahme erzeugt keinen Link");
  const discard = secretJs.slice(secretJs.indexOf("function discardHandover"), secretJs.indexOf("function refreshHandoverView"));
  assert.match(discard, /secretText = "";/);
  assert.ok(!/localStorage|sessionStorage|console\.|clipboard/.test(secretJs.slice(secretJs.indexOf("// --- Übergabe aus"))));
});
