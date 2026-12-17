"use strict";
// Nachlauf Design-Welle 2 (Live-Prüfung): „Gerät anlegen“, „Benutzer anlegen“ und „Zugang anlegen“ dürfen
// ohne Name bzw. Bezeichnung nichts anlegen. Server: der ablehnende Schritt im POST vor dem Speichern
// (Bauregel 16) besteht seit 648741bb; der erste Test sichert ihn nur ab. Neu im Nachlauf ist allein das
// Formular: das Namensfeld ist required (Meldung am Feld über dialog.js).
// Importe, Agent und Kunden-Starter schreiben über insertRecordRow bzw. eigene INSERTs und sind davon
// bewusst nicht betroffen (dort entstehen Einträge ohne Namen absichtlich, z. B. Gerät nur mit IP).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function harness() {
  const routes = {};
  const app = new Proxy({}, { get: (_, method) => (route, ...handlers) => { routes[`${String(method).toUpperCase()} ${route}`] = handlers.at(-1); } });
  const writes = [];
  const pool = {
    query: async (sql) => { if (/^\s*(INSERT|UPDATE)/i.test(sql)) writes.push(sql); return { rows: [] }; },
    connect: async () => ({ query: async (sql) => { if (/^\s*(INSERT|UPDATE)/i.test(sql)) writes.push(sql); return { rows: [] }; }, release() {} }),
  };
  const deps = {
    RECORD_TYPE_REGISTRY: [], autoLinkGeneralDevice: async (_c, b) => b, currentUser: () => "e2e", customerNameOf: async () => "Kunde",
    denySecretChange: () => false, getPermissions: () => ({ canViewSecrets: true }), logAudit: async () => {}, maskSecret: (x) => x,
    pool, registerAttachmentRoutes: () => {}, safeUrl: (x) => x, setEntityTags: async () => {}, tagsForEntities: async () => new Map(), tagsForEntity: async () => [],
  };
  const api = require("./routes/records")(app, deps);
  return { routes, writes, api };
}
function call(handler, params, body) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(d) { resolve({ status: this.statusCode, body: d }); return this; } };
    Promise.resolve(handler({ params, body, headers: {} }, res)).catch(reject);
  });
}

test("POST ohne Name: Gerät, Benutzer und Zugang werden abgelehnt, bevor geschrieben wird", async () => {
  const { routes, writes, api } = harness();
  // Benutzer und Zugang mit derselben Namensangabe wie in routes/record-types.js.
  const rtSrc = fs.readFileSync(path.join(__dirname, "routes", "record-types.js"), "utf8");
  assert.match(rtSrc, /urlSegment: "users",[\s\S]{0,900}?nameField: "benutzer"/);
  assert.match(rtSrc, /urlSegment: "access-credentials",[\s\S]{0,600}?nameField: "anwendung"/);
  api.registerRecordType({ get() {}, post: (r, h) => { routes[`POST ${r}`] = h; }, patch() {}, delete() {} }, { table: "it_users", urlSegment: "users", fields: ["benutzer", "email"], entityType: "user", entityLabel: "Benutzer", nameField: "benutzer" });
  api.registerRecordType({ get() {}, post: (r, h) => { routes[`POST ${r}`] = h; }, patch() {}, delete() {} }, { table: "access_credentials", urlSegment: "access-credentials", fields: ["anwendung", "benutzer"], entityType: "access_credential", entityLabel: "Zugang", nameField: "anwendung" });
  const cases = [["general-devices", "name", "Name fehlt."], ["users", "benutzer", "Benutzer fehlt."], ["access-credentials", "anwendung", "Anwendung fehlt."]];
  for (const [seg, field, msg] of cases) {
    const h = routes[`POST /api/customers/:id/${seg}`];
    assert.ok(h, `Route für ${seg}`);
    for (const body of [{}, { [field]: "   " }, { [field]: "", ip_adresse: "10.0.0.5" }]) {
      const r = await call(h, { id: "7" }, body);
      assert.equal(r.status, 400, `${seg}: ${JSON.stringify(body)}`);
      assert.deepEqual(r.body, { error: msg, field });
    }
  }
  assert.equal(writes.length, 0, "nichts geschrieben");
});

// Dialog im vm-Sandkasten öffnen: openDialog fängt das erzeugte Markup ab und beendet den Aufruf,
// so hängt der Test am Verhalten (required im Markup), nicht am Wortlaut des Quelltexts.
function dialogHtml(rt, item) {
  const STOP = new Error("stop");
  let html = null;
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const ctx = {
    console, escapeHtml, meState: { canViewSecrets: true, canWrite: true },
    passwordInputHtml: (id, name) => `<input id="${id}" name="${name}" type="password">`,
    loadingTextHtml: () => "", tagInputHtml: () => "",
    openDialog: (h) => { html = h; throw STOP; },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "public", "app-records.js"), "utf8"), ctx);
  try { ctx.openRecordEditDialog(rt, 7, item, () => {}); } catch (e) { if (e !== STOP) throw e; }
  return html;
}
const inputTag = (html, name) => (html.match(new RegExp(`<input id="rt-${name}"[^>]*>`)) || [""])[0];

test("Formular: das Namensfeld ist beim Anlegen Pflicht, ein alter Eintrag ohne Namen bleibt bearbeitbar", () => {
  const rt = { key: "access-credentials", entityLabel: "Zugang", nameField: "anwendung", fields: [{ name: "anwendung", label: "Anwendung" }, { name: "benutzer", label: "Benutzer" }] };
  const neu = dialogHtml(rt, null);
  assert.match(inputTag(neu, "anwendung"), /\srequired\b/, "Anlegen: Namensfeld required");
  assert.match(neu, /<label for="rt-anwendung">Anwendung <span aria-hidden="true">\*<\/span><\/label>/, "Stern am Namensfeld");
  assert.doesNotMatch(inputTag(neu, "benutzer"), /\srequired\b/, "andere Felder bleiben frei");
  assert.match(inputTag(dialogHtml(rt, { id: 1, anwendung: "VPN" }), "anwendung"), /\srequired\b/, "Bearbeiten mit Namen: weiter Pflicht");
  assert.doesNotMatch(inputTag(dialogHtml(rt, { id: 2, anwendung: "  " }), "anwendung"), /\srequired\b/, "alter Eintrag ohne Namen: bearbeitbar");
  // Bezeichnungsfeld steht in jeder der drei Arten im Formular (nicht versteckt).
  const types = fs.readFileSync(path.join(__dirname, "public", "app-itdoku.js"), "utf8");
  for (const name of ["name", "benutzer", "anwendung"]) assert.match(types, new RegExp(`nameField: "${name}"`));
});
