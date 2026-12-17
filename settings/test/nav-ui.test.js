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

test("Systemansicht: Vorgabe ist „Fällig oder nicht protokolliert“", () => {
  const win = {};
  vm.runInNewContext(read("system.js"), { window: win });
  const UI = win.settingsSystem;
  const rows = [{ state: "faellig" }, { state: "ok" }, { state: "ohne-intervall" }, { state: "offen" }];
  assert.deepEqual(UI.filterRows(rows, "aufmerksamkeit").map((r) => r.state), ["faellig", "offen"]);
  assert.match(UI.tableHtml([], (s) => s, "aufmerksamkeit"), /Nichts ist fällig oder unprotokolliert/);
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

// Durchklick Phase O (12-08), Befund O7: Zurück bei offenem Benutzer-Panel → Rückfrage → „Abbrechen“.
// Vorher überschrieb die Seite den ANGESTEUERTEN Verlaufseintrag mit der alten Adresse (replaceState);
// der Verlauf stand danach einen Schritt zu weit hinten, und ein zweites Zurück verließ die
// Einstellungen ohne Rückfrage. Jetzt wird die abgelehnte Navigation zurückgenommen (history.go).
function routeHarness(opts = {}) {
  const cut = (name) => {
    const at = appJs.indexOf(`function ${name}(`);
    assert.ok(at >= 0, `${name} nicht gefunden`);
    const start = appJs.lastIndexOf("\n", at) + 1;
    let i = appJs.indexOf("{", at), depth = 0;
    for (; i < appJs.length; i++) {
      if (appJs[i] === "{") depth++;
      else if (appJs[i] === "}" && --depth === 0) break;
    }
    return appJs.slice(start, i + 1);
  };
  // Verlauf wie im Browser: Einträge mit Adresse und state; go() meldet danach hashchange.
  const entries = [{ hash: "#/vorher", state: null }];
  let at = 0;
  const rendered = [];
  let onHashChange = null;
  const location = {
    get hash() { return entries[at].hash; },
    get href() { return "https://x.test/" + entries[at].hash; },
    // Wie im Browser: neuer Eintrag an derselben Stelle (ohne state), danach hashchange.
    replace(url) { entries[at] = { hash: "#" + String(url).split("#")[1], state: null }; return onHashChange(); },
  };
  const history = {
    get state() { return entries[at].state; },
    replaceState(state, _t, url) { entries[at] = { hash: url === undefined || url === "" ? entries[at].hash : "#" + String(url).split("#")[1], state }; },
    go(n) { at += n; return onHashChange(); },
  };
  const unknownIds = opts.unknown || [];
  const notices = [];
  // stackShell.unknownRoute wie in shared/app-shell.js: Hinweis, und nur bei abweichender Adresse location.replace.
  const window = { stackShell: { unknownRoute(o) { notices.push(o.message); if (location.hash !== o.home) location.replace(o.home); return true; } } };
  const ctx = vm.createContext({
    location, history, console, window,
    currentRoute: () => {
      const [id, ...rest] = location.hash.replace(/^#\//, "").split("/");
      return { section: { id, title: id, intro: "" }, rest, unknown: unknownIds.includes(id) };
    },
    renderNav() {}, titleEl: { setAttribute() {}, removeAttribute() {} }, introEl: {}, actionsEl: {}, view: {}, escapeHtml: String, loadingBox: () => "", friendlyFetchError: String,
    RENDERERS: new Proxy({}, { get: (_t, id) => async () => { rendered.push(id); } }),
  });
  vm.runInContext(
    `let activeRoute = null; let leaveGuard = null; let leaveConfirmed = false; let histPos = 0; let restoring = false; let guardBusy = false;
${cut("entryPos")}\n${cut("stampEntry")}\n${cut("stepsToUndo")}\n${cut("route")}
this.api = { route, setGuard(fn) { leaveGuard = fn; }, get pos() { return histPos; } };`, ctx);
  onHashChange = () => ctx.api.route();
  const push = (hash) => { entries.splice(at + 1, entries.length, { hash, state: null }); at += 1; return ctx.api.route(); };
  return { api: ctx.api, entries, rendered, notices, push, back: () => history.go(-1), here: () => entries[at].hash, index: () => at };
}

test("Rückfrage abgelehnt nach Zurück: der Verlauf steht wieder auf dem Benutzer-Eintrag, ein zweites Zurück fragt erneut", async () => {
  const h = routeHarness();
  await h.push("#/konto");
  await h.push("#/benutzer");
  assert.equal(h.index(), 2);
  let asked = 0;
  h.api.setGuard(async () => { asked += 1; return false; }); // Panel offen, Nutzer wählt „Abbrechen“
  h.rendered.length = 0;

  await h.back();
  assert.equal(asked, 1);
  assert.equal(h.here(), "#/benutzer", "Adresse stimmt wieder");
  assert.equal(h.index(), 2, "und zwar auf dem Eintrag von vorher, nicht auf einem überschriebenen davor");
  assert.deepEqual(h.entries.map((e) => e.hash), ["#/vorher", "#/konto", "#/benutzer"], "kein Eintrag überschrieben");
  assert.deepEqual(h.rendered, [], "der Bereich wird nicht neu gezeichnet (das Panel bliebe sonst nicht offen)");

  await h.back();
  assert.equal(asked, 2, "zweites Zurück: neue Rückfrage");
  assert.equal(h.index(), 2);
});

test("Rückfrage abgelehnt nach Klick auf einen Link: zurück auf den alten Eintrag; bestätigt: der neue Bereich wird gezeichnet", async () => {
  const h = routeHarness();
  await h.push("#/benutzer");
  let answer = false;
  h.api.setGuard(async () => answer);
  h.rendered.length = 0;
  await h.push("#/rollen");
  assert.equal(h.here(), "#/benutzer");
  assert.equal(h.index(), 1);
  assert.deepEqual(h.rendered, []);

  answer = true;
  await h.push("#/rollen");
  assert.equal(h.here(), "#/rollen");
  assert.deepEqual(h.rendered, ["rollen"]);
  await h.back();
  assert.deepEqual(h.rendered, ["rollen", "benutzer"], "ohne offenes Panel läuft Zurück wie immer");
});

test("Verlauf: Einträge behalten ihre Nummer und fremden Zustand (Scroll-Merker), M365 überschreibt ihn nicht", async () => {
  const h = routeHarness();
  await h.push("#/konto");
  h.entries[h.index()].state = { ...h.entries[h.index()].state, stackScroll: 120 };
  await h.push("#/benutzer");
  assert.deepEqual(h.entries.slice(1).map((e) => e.state.settingsPos), [1, 2]);
  await h.back();
  assert.equal(h.api.pos, 1, "nach Zurück gilt die Nummer des Eintrags");
  assert.equal(h.entries[1].state.stackScroll, 120);
  assert.doesNotMatch(appJs, /history\.replaceState\(null,/);
  assert.doesNotMatch(read("m365.js"), /history\.replaceState\(null,/);
});

test("Unbekannte Adresse bei offenem Bereich: Eintrag bekommt Adresse UND Nummer, spätere abgelehnte Rückfrage landet richtig", async () => {
  const h = routeHarness({ unknown: ["xyz"] });
  await h.push("#/konto");
  h.rendered.length = 0;
  await h.push("#/xyz"); // von Hand getippt
  assert.equal(h.notices.length, 1, "Hinweis erscheint");
  assert.equal(h.here(), "#/konto", "Adresse zeigt wieder den offenen Bereich");
  assert.equal(h.entries[h.index()].state.settingsPos, 2, "der Eintrag ist nummeriert");
  assert.deepEqual(h.rendered, [], "der offene Bereich wird nicht neu gezeichnet");

  await h.push("#/benutzer");
  assert.equal(h.index(), 3);
  let asked = 0;
  h.api.setGuard(async () => { asked += 1; return false; }); // Panel mit Eingaben, „bleiben“
  h.rendered.length = 0;
  await h.back();
  assert.equal(asked, 1);
  assert.equal(h.index(), 3, "vorwärts zurück auf den Benutzer-Eintrag, nicht noch einen Schritt weiter zurück");
  assert.equal(h.here(), "#/benutzer");
  assert.deepEqual(h.rendered, []);

  await h.back();
  assert.equal(asked, 2, "zweites Zurück fragt erneut (restoring hängt nicht)");
});
