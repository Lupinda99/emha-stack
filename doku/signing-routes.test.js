"use strict";
// Signierte RMM-Befehle – Routen (signing-routes.js) ohne Datenbank: die Ablehnung beim Hochladen der Vertrauensliste.
// Nachbesserung Welle H (Browser-Check Staging, Befund 3): die unsignierte Exportdatei ist der häufigste Bedienfehler
// und hieß „Feld trustlist fehlt“ – jetzt sagt die Ablehnung, was zu tun ist. Alle übrigen Fehler bleiben, wie sie waren.
// Die Wege gegen echte Zeilen (Schlüssel, Liste, Agent) prüft signing-db.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const routes = require("./rmm/signing-routes");

// So sieht die Exportdatei aus (GET /api/rmm/signing-keys/trustlist.json, lib/signing.js buildTrustlist).
const EXPORT = {
  v: 1, rp_id: "example.test", generated_at: "2026-10-02T10:00:00.000Z", min_mode: "off",
  keys: [{ kid: "aaaa", user: "t1@example.test", alg: "ES256", spki: "MFkw", name: "Eins", created_at: "2026-09-30T09:00:00.000Z", revoked_at: null }],
};

const withScope = (h) => (req, ...rest) => h(Object.assign(req, { scope: req.scope || require("@emha/stack-core/stack-scope").SYSTEM }), ...rest); // Kundenkreis: unbeschränkt (ohne Riegel)
function setup({ admin = true, allowed = true } = {}) {
  const posts = new Map();
  const app = { get() {}, post(p, ...handlers) { posts.set(p, withScope(handlers[handlers.length - 1])); } };
  // Die Datenbank darf auf diesem Weg nie gefragt werden: wer abgelehnt wird, kostet keine Abfrage.
  const pool = { async query() { throw new Error("Datenbank gefragt"); } };
  routes.register(app, {
    pool, requirePermission: (req, res) => { if (allowed) return true; res.status(403).json({ error: "Dafür fehlt das Recht." }); return false; },
    logAudit: async () => {}, currentUser: () => "admin@example.test", isAdminReq: () => admin,
  });
  return posts;
}
async function upload(body, opts) {
  const handler = setup(opts).get("/api/rmm/signing-keys/trustlist");
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  await handler({ body, method: "POST", path: "/api/rmm/signing-keys/trustlist" }, res);
  return res;
}

test("Upload der unsignierten Exportdatei: „Die Datei ist nicht signiert – erst mit sign-trustlist.mjs signieren“, ohne Abfrage", async () => {
  const res = await upload({ signed: EXPORT });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /^Vertrauensliste abgelehnt: Die Datei ist nicht signiert – erst mit sign-trustlist\.mjs signieren/);
  assert.match(res.body.error, /trustlist\.signed\.json/, "und welche Datei danach hochgeladen wird");
  assert.doesNotMatch(res.body.error, /Feld trustlist fehlt/);
  // Auch mit anderem Mindestmodus und ohne min_mode (ältere Exporte): dieselbe Hilfe.
  assert.match((await upload({ signed: { ...EXPORT, min_mode: "enforce" } })).body.error, /nicht signiert/);
  const { min_mode: _drop, ...older } = EXPORT;
  assert.match((await upload({ signed: older })).body.error, /nicht signiert/);
});

test("Andere Fehler bleiben, wie sie waren: leer, Liste, halb signiert, Unsinn", async () => {
  // Kein Objekt: Antwort der Route wie bisher.
  for (const signed of [undefined, null, "text", 5, []]) {
    const res = await upload({ signed });
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /Signierte Liste fehlt \(Datei trustlist\.signed\.json\)/, JSON.stringify(signed));
  }
  // {} und ein Objekt ohne Liste/Schlüssel: weiter die Prüfung in uploadTrustlist („Feld trustlist fehlt“).
  assert.match((await upload({ signed: {} })).body.error, /^Vertrauensliste abgelehnt: Feld trustlist fehlt\.$/);
  assert.match((await upload({ signed: { keys: [] } })).body.error, /Feld trustlist fehlt/, "ohne rp_id ist es keine Exportdatei");
  assert.match((await upload({ signed: { rp_id: "example.test" } })).body.error, /Feld trustlist fehlt/);
  // Halb signiert: Hülle ohne sig, mit sig ohne Base64 – die Prüfung der Signatur selbst bleibt unangetastet.
  assert.match((await upload({ signed: { trustlist: EXPORT } })).body.error, /Feld sig fehlt/);
  assert.match((await upload({ signed: { trustlist: EXPORT, sig: "***" } })).body.error, /sig ist kein Base64/);
  // Ein Export mit eigener Signatur-Hülle ist nicht „unsigniert“: dann entscheidet die Prüfung.
  assert.match((await upload({ signed: { ...EXPORT, sig: "AAAA" } })).body.error, /Feld trustlist fehlt/);
  assert.match((await upload({ signed: { ...EXPORT, trustlist: {} } })).body.error, /Feld sig fehlt/);
});

test("Rechte unverändert: Hochladen nur für Admins mit dem Recht Skripte ausführen", async () => {
  const noAdmin = await upload({ signed: EXPORT }, { admin: false });
  assert.equal(noAdmin.statusCode, 403);
  assert.match(noAdmin.body.error, /Nur für Admins/);
  const noRight = await upload({ signed: EXPORT }, { allowed: false });
  assert.equal(noRight.statusCode, 403);
  assert.match(noRight.body.error, /Dafür fehlt das Recht/);
});

test("isUnsignedExport: nur die Form der Exportdatei (Liste mit rp_id und keys, ohne Hülle)", () => {
  assert.equal(routes.isUnsignedExport(EXPORT), true);
  for (const other of [null, undefined, [], "x", 3, {}, { keys: [] }, { rp_id: "x" }, { trustlist: EXPORT, sig: "a" }, { ...EXPORT, sig: "a" }, { ...EXPORT, trustlist: {} }, { rp_id: 5, keys: [] }]) {
    assert.equal(routes.isUnsignedExport(other), false, JSON.stringify(other));
  }
});
