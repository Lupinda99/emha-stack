// W1-S: Seitennavigation, Verzeichnis, Protokoll im Klartext, Fehlertexte — ohne DB und Browser.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const appJs = read("app.js");
const indexHtml = read("index.html");

test("Seite: Seitennavigation mit Gruppen, Auswahlliste fürs Handy, H1 mit Einleitung, keine Reiterzeile mehr", () => {
  assert.match(indexHtml, /id="side-nav"/);
  assert.match(indexHtml, /<select id="nav-select">/);
  assert.match(indexHtml, /<h1 id="view-title">[^<]*<\/h1><p id="view-intro">/);
  assert.doesNotMatch(indexHtml, /role="tablist"|id="tabs"/);
  assert.match(indexHtml, /\/shared\/settings-index\.js/);
  assert.match(indexHtml, /\/shared\/save-bar\.js/);
  // Die Datenquelle muss VOR app.js geladen sein.
  assert.ok(indexHtml.indexOf("settings-index.js") < indexHtml.indexOf("/app.js"));
});

test("Mein Konto: keine Benachrichtigungstabelle mehr, Verweis aufs Profil, Rechte bleiben", () => {
  const fn = /async function renderKonto\(\) \{[\s\S]*?\n  \}/.exec(appJs)[0];
  assert.match(fn, /data-link="profile"/);
  assert.doesNotMatch(fn, /notify-table|\/api\/me\/notifications/);
  assert.match(fn, /my-perms/);
  assert.doesNotMatch(appJs, /"\/api\/me\/notifications"/);
});

test("Benachrichtigungs-Vorgaben stehen in eigenem Bereich unter Kommunikation, nicht mehr im E-Mail-Bereich", () => {
  const mail = /async function renderMail\(\) \{[\s\S]*?\n  \}\n/.exec(appJs)[0];
  assert.doesNotMatch(mail, /defaults|Vorgaben/);
  assert.match(/async function renderNotifyDefaults\(\) \{[\s\S]*?\n  \}\n/.exec(appJs)[0], /\/api\/notifications\/defaults/);
});

test("Formulare speichern über die gemeinsame Leiste (Unternehmen, E-Mail, Kundenstamm); kein verstreuter Speichern-Knopf", () => {
  assert.equal((appJs.match(/window\.stackSaveBar\.attach\(/g) || []).length, 3);
  assert.doesNotMatch(appJs, /<button type="submit" class="btn btn-primary">Speichern<\/button>/);
});

test("Verzeichnis „Apps“ entsteht aus der Datenquelle, keine feste Linkliste mehr", () => {
  assert.match(appJs, /IDX\.appDirectory\(\)/);
  assert.doesNotMatch(appJs, /TOOL_LINKS|RMM-Gruppen|Feature Flags/);
  assert.match(appJs, /IDX\.NO_SETTINGS/);
});

test("System: Protokoll ohne Ereigniszustellung, Ereigniszustellung eigener Bereich, Prüfläufe standardmäßig ausgeblendet", () => {
  const audit = /async function renderAudit\(filter\) \{[\s\S]*?\n  \}\n/.exec(appJs)[0];
  assert.doesNotMatch(audit, /eventsCard|\/api\/events/);
  assert.match(appJs, /async function renderEvents\(\)/);
  assert.match(appJs, /let auditShowChecks = false;/);
});

// --- Klartext im zentralen Protokoll ------------------------------------------------------------------
const PROT = require("../public/protokoll.js");
test("Protokoll: Rohschlüssel und Objekttypen in Klartext, gelöschter Kunde statt UUID", () => {
  assert.equal(PROT.actionLabel("assignee"), "Zuständigkeit geändert");
  assert.equal(PROT.actionLabel("automation.ausgefuehrt"), "Automatik ausgeführt");
  assert.equal(PROT.actionLabel("command-created"), "RMM-Befehl angelegt");
  assert.equal(PROT.actionLabel("secret-revealed"), "Geheimnis angezeigt");
  assert.equal(PROT.actionLabel("irgendwas-neues"), "Irgendwas neues");
  assert.equal(PROT.entityLabel("rmm_commands"), "RMM-Befehl");
  const id = "3cf6443e-3e00-4a6b-9f8e-111111111111";
  const html = PROT.rowsHtml(
    [{ ts: 1, app: "doku", actorUsername: "mh", customerCentralId: id, action: "command-created", entityType: "rmm_commands", entityId: "524" }],
    { fmt: () => "13.11.2026", customers: new Map() }
  );
  assert.match(html, /gelöschter Kunde/);
  assert.match(html, /RMM-Befehl angelegt/);
  assert.match(html, /RMM-Befehl · 524/);
  assert.doesNotMatch(html, />3cf6443e/, "die UUID steht nicht als Text da (höchstens im Tooltip)");
  const known = PROT.rowsHtml([{ ts: 1, app: "doku", customerCentralId: id, action: "x" }], { fmt: () => "", customers: new Map([[id, "Muster GmbH"]]) });
  assert.match(known, /Muster GmbH/);
});

// --- Fehlertexte --------------------------------------------------------------------------------------
test("Mail-Fehler: bekannte rohe Meldungen werden deutsch, das Original bleibt", () => {
  const { friendlyMailError } = require("../public/mail-errors.js");
  const f = friendlyMailError("Recipient address rejected: Domain not found");
  assert.match(f.text, /Empfänger wurde abgelehnt/);
  assert.equal(f.raw, "Recipient address rejected: Domain not found");
  assert.match(friendlyMailError("535 5.7.8 Error: authentication failed").text, /Anmeldung am Mailserver/);
  assert.match(friendlyMailError("getaddrinfo ENOTFOUND smtp.beispiel.invalid").text, /Mailserver wurde nicht gefunden/);
  assert.match(friendlyMailError("connect ECONNREFUSED 127.0.0.1:25").text, /Port/);
  assert.match(friendlyMailError("Connection timeout").text, /nicht rechtzeitig/);
  assert.equal(friendlyMailError("völlig unbekannt").text, "");
  assert.deepEqual(friendlyMailError(""), { text: "", raw: "" });
  assert.deepEqual(friendlyMailError(null), { text: "", raw: "" });
});

test("Systemansicht: Vorgabe ist „Braucht Aufmerksamkeit“ (fällig oder nicht protokolliert)", () => {
  const win = {};
  vm.runInNewContext(read("system.js"), { window: win });
  const UI = win.settingsSystem;
  const rows = [{ state: "faellig" }, { state: "ok" }, { state: "ohne-intervall" }, { state: "offen" }];
  assert.deepEqual(UI.filterRows(rows, "aufmerksamkeit").map((r) => r.state), ["faellig", "offen"]);
  assert.match(UI.tableHtml([], (s) => s, "aufmerksamkeit"), /Nichts braucht Aufmerksamkeit/);
  assert.match(read("system.js"), /let filter = "aufmerksamkeit";/);
});

test("M365: Platzhalter-GUID und rohe Umgebungsvariable stehen nicht mehr in der Oberfläche", () => {
  const m = read("m365.js");
  assert.doesNotMatch(m, /11111111-2222|M365_SYNC_SECRET/);
});

test("Begriffe: Benutzerliste sagt „Apps“ und „App-Zugang“, nicht „Module“ und „Rechte“ für dasselbe", () => {
  const u = read("users.js");
  assert.match(u, /<th scope="col">Apps<\/th>/);
  assert.match(u, /<h3>App-Zugang<\/h3>/);
  assert.doesNotMatch(u, /<th scope="col">Module<\/th>|<legend>Module<\/legend>|<h3>Rechte<\/h3>/);
});

test("Rollen-Editor: App-Blöcke eingeklappt mit Zähler, Suche klappt auf", () => {
  const r = read("roles.js");
  assert.match(r, /<details class="fold roles-app"/);
  assert.match(r, /data-app-count/);
  assert.match(r, /f\.open = q \? true : state\.openApps\.has/);
  assert.doesNotMatch(r, /<fieldset class="roles-app"/);
});
