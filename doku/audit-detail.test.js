// Nachbesserung Welle J (Befund 5): Gerät › Aktivitäten zeigte in den Details interne Feldnamen („machine_guid: …“,
// „bemerkungen: …“, „Passwort (general_devices.passwort) von Gerät … angezeigt“). Jetzt trägt jeder Eintrag die Beschriftung aus
// der Feldkarte der Geräte (device-match.js IMPORT_FIELDS – dieselbe wie im Panel „erkannte Änderungen“); Felder mit
// Zugangsdaten zeigen nie einen Wert. Eine Quelle: auditDetailText in lib/rmm-overview-text.js, benutzt von der Geräteseite
// (lib/device-detail-routes.js), der Scan-Seite (lib/scan-routes.js) und dem Feed der Aktivitäten (auditActivity).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const text = require("./lib/rmm-overview-text");
const deviceMatch = require("./device-match");

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), "utf8");
const detail = (action, d) => text.auditDetailText({ action, detail: d });

// --- Abgleich mit dem Agenten (server.js /api/suggestions/:id/decide, agent-api.js Feldregel) -------------------------------------

test("Vorschlag übernommen: Feldbeschriftung statt Spaltenname, Werte und Zusatz bleiben", () => {
  assert.equal(
    detail("suggestion-accepted", "machine_guid: „B47BEA63-D17E-44D7-BBD6-5CDB069869D2\" → „b47bea63-d17e-44d7-bbd6-5cdb069869d2\""),
    "Machine GUID: „B47BEA63-D17E-44D7-BBD6-5CDB069869D2\" → „b47bea63-d17e-44d7-bbd6-5cdb069869d2\""
  );
  assert.equal(
    detail("suggestion-accepted", "bemerkungen: „Vom Agenten angelegt\" → „EXTRA Computer GmbH exone Business 1203\""),
    "Bemerkungen: „Vom Agenten angelegt\" → „EXTRA Computer GmbH exone Business 1203\""
  );
  assert.equal(detail("suggestion-accepted", "serial: „3203115S007\" → „3203115s007\""), "Seriennummer: „3203115S007\" → „3203115s007\"");
  assert.equal(detail("suggestion-accepted", "ip_adresse: „10.0.0.5\" → „10.0.0.6\" (künftig automatisch)"), "IP-Adresse: „10.0.0.5\" → „10.0.0.6\" (künftig automatisch)");
  assert.equal(detail("suggestion-ignored", "os: „Windows 10\" → „Windows 11\""), "Betriebssystem: „Windows 10\" → „Windows 11\"");
  assert.equal(detail("auto-sync", "mac_adresse: „\" → „AA:BB:CC:DD:EE:FF\" (Feldregel)"), "MAC-Adresse: „\" → „AA:BB:CC:DD:EE:FF\" (Feldregel)");
});

test("jedes Feld der Feldkarte hat eine Beschriftung und nie den Spaltennamen im Ergebnis", () => {
  for (const f of deviceMatch.IMPORT_FIELDS) {
    const out = detail("suggestion-accepted", `${f.name}: „a\" → „b\"`);
    assert.equal(out, `${f.label}: „a\" → „b\"`, f.name);
    assert.ok(!out.includes(f.name) || f.name === f.label.toLowerCase(), `${f.name} steht noch im Text: ${out}`);
  }
});

test("Zugangsdaten und unbekannte Felder zeigen nie einen Wert", () => {
  for (const field of ["passwort", "password", "kennwort", "username", "benutzer", "benutzername", "domaenen_admin_passwort", "bemerkung_user_passwort", "api_token", "client_secret"]) {
    const out = detail("suggestion-accepted", `${field}: „altes-geheimnis\" → „neues-geheimnis\"`);
    assert.equal(out, "Zugangsdaten geändert", field);
    assert.ok(!/geheimnis/.test(out));
  }
  const unknown = detail("suggestion-accepted", "interne_spalte: „x\" → „y\"");
  assert.equal(unknown, "Angabe geändert");
  assert.ok(!/interne_spalte|„x/.test(unknown));
});

// --- Import-Abgleich (server.js applyImportUpdate) ---------------------------------------------------------------------------

test("Import-Abgleich: jeder Abschnitt mit Beschriftung, Werte mit Komma bleiben ganz, Zugangsdaten ohne Wert", () => {
  assert.equal(
    detail("updated", "Import-Abgleich (windows+scan): ip_adresse: — → 10.0.0.5, bemerkungen: ergänzt um Hallo, Welt, os: Windows 10 → Windows 11"),
    "Import-Abgleich (windows+scan): IP-Adresse: — → 10.0.0.5, Bemerkungen: ergänzt um Hallo, Welt, Betriebssystem: Windows 10 → Windows 11"
  );
  assert.equal(detail("updated", "Import-Abgleich (scan): name: PC-1 → PC-2"), "Import-Abgleich (scan): Name: PC-1 → PC-2");
  // Ein Passwort darf der Import gar nicht erreichen – steht es doch da, erscheint nur der Hinweis, nie ein Wert.
  const secret = detail("updated", "Import-Abgleich (scan): passwort: — → hunter2, name: PC-1 → PC-2, username: a → b");
  assert.equal(secret, "Import-Abgleich (scan): Zugangsdaten geändert, Name: PC-1 → PC-2, Zugangsdaten geändert");
  assert.ok(!/hunter2|passwort|username/.test(secret));
  const adjacent = detail("updated", "Import-Abgleich (scan): passwort: — → x, username: — → y");
  assert.equal(adjacent, "Import-Abgleich (scan): Zugangsdaten geändert", "zwei Zugangsdaten-Felder hintereinander: ein Hinweis");
  // Review Welle J: jeder Name der Zugangsdaten-Liste, auch „benutzer“ (vorher „undefined: — → admin“) und in jeder Schreibweise.
  for (const field of ["passwort", "password", "kennwort", "username", "benutzer", "benutzername", "token", "secret"]) {
    const out = detail("updated", `Import-Abgleich (scan): name: PC-1 → PC-2, ${field}: — → geheim-wert`);
    assert.equal(out, "Import-Abgleich (scan): Name: PC-1 → PC-2, Zugangsdaten geändert", field);
    assert.ok(!/geheim-wert|undefined/.test(out), `${field}: ${out}`);
  }
  // Quelle mit Klammer im Namen.
  assert.equal(detail("updated", "Import-Abgleich (windows (Server)): os: a → b"), "Import-Abgleich (windows (Server)): Betriebssystem: a → b");
});

// Review Welle J (niedrig): ein Feldname mitten im Freitext („…, standort: EG“ in den Bemerkungen) begann einen eigenen Abschnitt, und
// ein Name außerhalb der Feldkarte kam roh mit Wert durch. Jetzt beginnt ein Abschnitt nur mit der Form, die der Abgleich schreibt
// („ergänzt um …“ oder ein Pfeil), und ein unbekannter Name heißt „Angabe geändert“ ohne Wert.
test("Import-Abgleich: ein Feldname im Freitext zerlegt die Bemerkungen nicht", () => {
  assert.equal(
    detail("updated", "Import-Abgleich (scan): bemerkungen: ergänzt um Drucker im Flur, standort: EG, hinweis: Akku tauschen, os: a → b"),
    "Import-Abgleich (scan): Bemerkungen: ergänzt um Drucker im Flur, standort: EG, hinweis: Akku tauschen, Betriebssystem: a → b"
  );
  // Am Ende des Textes ebenso – und ein bekannter Feldname mit „— → “ bleibt ein eigener Abschnitt.
  assert.equal(
    detail("updated", "Import-Abgleich (scan): serial: — → SN-1, bemerkungen: ergänzt um Raum 2, name: Empfang"),
    "Import-Abgleich (scan): Seriennummer: — → SN-1, Bemerkungen: ergänzt um Raum 2, name: Empfang"
  );
  // Ein Zugangsdaten-Name im Freitext bleibt verdeckt (lieber zu wenig zeigen).
  const secret = detail("updated", "Import-Abgleich (scan): bemerkungen: ergänzt um Login, passwort: hunter2");
  assert.equal(secret, "Import-Abgleich (scan): Bemerkungen: ergänzt um Login, Zugangsdaten geändert");
  assert.ok(!/hunter2/.test(secret));
});

test("Import-Abgleich: ein Feld außerhalb der Feldkarte zeigt weder Namen noch Wert – am Anfang, mittendrin und ganz ohne Abschnitt", () => {
  const first = detail("updated", "Import-Abgleich (scan): interne_spalte: — → geheim, name: PC-1 → PC-2");
  assert.equal(first, "Import-Abgleich (scan): Angabe geändert, Name: PC-1 → PC-2");
  const middle = detail("updated", "Import-Abgleich (scan): name: PC-1 → PC-2, interne_spalte: alt → geheim, andere_spalte: — → x");
  assert.equal(middle, "Import-Abgleich (scan): Name: PC-1 → PC-2, Angabe geändert", "zwei unbekannte hintereinander: ein Hinweis");
  const none = detail("updated", "Import-Abgleich (scan): irgendein Text ohne Abschnitt");
  assert.equal(none, "Import-Abgleich (scan): Angabe geändert");
  for (const out of [first, middle, none]) assert.ok(!/interne_spalte|andere_spalte|geheim|irgendein/.test(out), out);
  // Ein bekannter Abschnitt mit unbekanntem Text davor: der Text davor zählt als unbekannte Angabe.
  assert.equal(detail("updated", "Import-Abgleich (scan): Vorspann, os: a → b"), "Import-Abgleich (scan): Angabe geändert, Betriebssystem: a → b");
});

// --- Kennwort aufgedeckt (secret-routes.js) ----------------------------------------------------------------------------------

test("Kennwort angezeigt/kopiert: ohne Tabelle und Spalte in Klammern", () => {
  assert.equal(
    detail("secret-revealed", "Passwort (general_devices.passwort) von Gerät „DESKTOP-4DNMTAB\" angezeigt"),
    "Passwort von Gerät „DESKTOP-4DNMTAB\" angezeigt"
  );
  assert.equal(
    detail("secret-copied", "Passwort (general_devices.passwort) von Gerät „PC-1\" kopiert · Zusatz"),
    "Passwort von Gerät „PC-1\" kopiert · Zusatz"
  );
  assert.equal(
    detail("secret-revealed", "Domänen-Admin-Passwort (network_overview.domaenen_admin_passwort) von Netzwerkübersicht „Zentrale\" zum Bearbeiten geladen"),
    "Domänen-Admin-Passwort von Netzwerkübersicht „Zentrale\" zum Bearbeiten geladen"
  );
  assert.ok(!/general_devices|passwort\)/.test(detail("secret-revealed", "Passwort (general_devices.passwort) von Gerät „X\" angezeigt")));
});

// --- Alles andere bleibt ------------------------------------------------------------------------------------------------------

test("andere Details bleiben unverändert – auch Befehle, Standort, Re-Scan, Verknüpfung, leer", () => {
  for (const [action, d] of [
    ["updated", "Standort gesetzt: Zentrale"],
    ["updated", "Re-Scan: IP 10.0.0.1 → 10.0.0.2, Name a → b"],
    ["updated", "Verknüpfung: versorgt „SRV-1\""],
    ["created", "Aus einem gemeldeten Agenten angelegt"],
    ["command-created", "RUN_POWERSHELL Get-Service [check]"],
    ["updated", "ip_adresse: ohne Marker im falschen Zusammenhang"],
    ["suggestion-accepted", "keine Feldänderung im bekannten Format"],
    ["updated", ""],
  ]) assert.equal(detail(action, d), d, `${action}: ${d}`);
  assert.equal(text.auditDetailText({ action: "updated", detail: null }), "");
  assert.equal(text.auditDetailText({ action: "updated" }), "");
  assert.equal(text.auditDetailText(null), "");
  assert.equal(text.auditDetailText(undefined), "");
});

test("auditActivity (Feed der Aktivitäten) benutzt dieselbe Quelle", () => {
  const row = { entity_type: "general_device", entity_name: "PC-1", action: "suggestion-accepted", detail: "machine_guid: „A\" → „b\"", actor: "anna" };
  assert.equal(text.auditActivity(row).detail, "Machine GUID: „A\" → „b\"");
  const reveal = { entity_type: "general_device", entity_name: "PC-1", action: "secret-revealed", detail: "Passwort (general_devices.passwort) von Gerät „PC-1\" angezeigt", actor: "anna" };
  assert.equal(text.auditActivity(reveal).detail, "Passwort von Gerät „PC-1\" angezeigt");
});

test("Verdrahtung: Geräte-Detail, Scan-Seite und Feed schicken das Detail durch auditDetailText", () => {
  assert.match(read("lib", "device-detail-routes.js"), /detail: auditDetailText\(r\)/);
  assert.match(read("lib", "scan-routes.js"), /detail: auditDetailText\(r\)/);
  assert.match(read("lib", "rmm-overview-text.js"), /detail: clean\(auditDetailText\(r\), 240\)/);
});

// --- Verlauf: Fehlschläge in Klartext (Design-Welle 4) ---------------------------------------------------------------------

test("interner Fehler im Verlauf: keine Klasse „TypeError“, alte Einträge lesen sich gleich", () => {
  for (const cls of ["TypeError", "Error", "RangeError"]) {
    assert.equal(text.auditDetailText({ action: "error", entity_type: "request", detail: cls }), "Interner Fehler, Einzelheiten im Server-Protokoll", cls);
  }
  // Eine andere Handlung mit einem Text, der zufällig so endet, bleibt unberührt.
  assert.equal(text.auditDetailText({ action: "updated", entity_type: "device", detail: "TypeError" }), "TypeError");
});

test("abgebrochene Übernahme: Spaltenname wird zum Klartext (alter und neuer Wortlaut)", () => {
  const old = "Übernahme nach \"Muster GmbH\" (#8) abgebrochen: Ein verschlüsseltes Feld (access_credentials.passwort) ließ sich nicht entschlüsseln. Die Übernahme wurde abgebrochen — es wurde nichts verändert.";
  const out = text.auditDetailText({ action: "denied", entity_type: "customer", detail: old });
  assert.ok(out.includes("(Passwort bei Zugängen)"), out);
  assert.ok(!/access_credentials/.test(out), out);
  assert.equal(text.auditDetailText({ action: "denied", entity_type: "customer", detail: out }), out);
  const unknown = text.auditDetailText({ action: "denied", entity_type: "customer", detail: "abgebrochen (foo_tabelle.spalte)" });
  assert.equal(unknown, "abgebrochen (foo_tabelle.spalte)");
});

test("Aufdecken eines Geheimnisses (Auto-Verlauf): Feldname und Detail in Worten, auch bei alten Einträgen", () => {
  assert.equal(
    text.auditDetailText({ action: "secret-revealed", detail: "Geheimes Feld network_overview.domaenen_admin_passwort entschlüsselt angezeigt" }),
    "Geheimes Feld „Domänen-Admin-Passwort der Netzwerkübersicht“ entschlüsselt angezeigt"
  );
  const alt = { action: "secret-revealed", entity_type: "network_overview", entity_name: "domaenen_admin_passwort", result: "ok", actor: "a" };
  const title = text.auditActivity(alt).title;
  assert.ok(!/domaenen_admin_passwort/.test(title), title);
  assert.match(title, /Domänen-Admin-Passwort/);
  // Ein echter Datensatzname bleibt stehen.
  assert.match(text.auditActivity({ ...alt, entity_name: "Firewall Admin" }).title, /Firewall Admin/);
  assert.match(text.auditActivity({ ...alt, entity_name: "srv_backup" }).title, /srv_backup/);
});
