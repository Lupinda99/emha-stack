"use strict";
// Signierte RMM-Befehle (Paket H2): reiner Teil von public/rmm-signing-ui.js — Wörter und Zeichen für den
// Signaturzustand (nie nur Farbe), Signaturobjekt aus der WebAuthn-Antwort, Optionen für
// navigator.credentials, Dateien aus der PowerShell-Umleitung (UTF-16), Tabellen der Seite Signierschlüssel.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const U = require("./public/rmm-signing-ui.js");
const V = require("./lib/webauthn-verify");

test("Zustand des Geräts als Zeichen UND Wort, je Klasse aus Format §4", () => {
  assert.equal(U.deviceStateHtml("ok"), '<span class="status-ok"><span aria-hidden="true">✓</span> Gerät: Signatur gültig</span>');
  assert.match(U.deviceStateHtml("missing"), /status-warn.*!.*Signatur fehlt/);
  assert.match(U.deviceStateHtml("invalid"), /status-fail.*✕.*ungültig/);
  assert.match(U.deviceStateHtml("unknown_key"), /status-fail.*unbekannt oder widerrufen/);
  assert.match(U.deviceStateHtml("no_trustlist"), /Vertrauensliste/);
  assert.equal(U.deviceStateHtml("quatsch"), "");
  for (const cls of V.CLASSES) assert.ok(U.STATE[cls], cls);
});

test("Befehlsliste: „signiert von <Name>, Schlüssel <Name>, geprüft ✓“, sonst „– unsigniert“ ab warnen", () => {
  const signed = U.commandSignatureHtml({ signed: true, signedBy: "alice@example.test", keyName: "Arbeitsplatz <Hello>", keyActive: true, state: "ok", mode: "warn", required: true });
  assert.match(signed, /status-ok.*✓.*signiert von alice@example\.test, Schlüssel Arbeitsplatz &lt;Hello&gt;, geprüft/);
  assert.match(signed, /Gerät: Signatur gültig/);
  assert.match(U.commandSignatureHtml({ signed: true, signedBy: "a", keyName: "k", keyActive: false }), /status-warn.*inzwischen widerrufen/);
  assert.match(U.commandSignatureHtml({ signed: false, required: true, mode: "warn", state: "missing" }), /– <\/span>?.*unsigniert|unsigniert.*Signatur fehlt/s);
  assert.equal(U.commandSignatureHtml({ signed: false, required: true, mode: "off" }), "");
  assert.equal(U.commandSignatureHtml({ signed: false, required: false, mode: "warn" }), "");
  assert.equal(U.commandSignatureHtml(null), "");
});

test("Skriptversion: signiert/ungültig/unsigniert mit Zeichen", () => {
  assert.match(U.versionSignatureHtml({ signed: true, valid: true, signedBy: "alice", keyName: "Hello" }), /✓.*signiert von alice, Schlüssel Hello/);
  assert.match(U.versionSignatureHtml({ signed: true, valid: false, keyName: "Alt" }), /status-warn.*!.*Signatur ungültig.*Alt/);
  assert.match(U.versionSignatureHtml({ signed: false }), /status-unknown.*–.*unsigniert/);
  assert.match(U.versionSignatureHtml(null), /unsigniert/);
});

test("Schlüsselzustand: widerrufen, aktiv in der Liste, noch nicht in der Liste", () => {
  assert.match(U.keyStateHtml({ revoked_at: "2026-10-02T10:00:00Z", trustlist: "active" }), /status-fail.*✕.*widerrufen/);
  assert.match(U.keyStateHtml({ revoked_at: null, trustlist: "active" }), /status-ok.*✓.*in der Vertrauensliste/);
  assert.match(U.keyStateHtml({ revoked_at: null, trustlist: "missing" }), /status-warn.*noch nicht in der Vertrauensliste/);
  assert.match(U.keyStateHtml({ revoked_at: null, trustlist: "revoked" }), /in der Liste widerrufen/);
});

test("base64url hin und zurück; Signaturobjekt (Format §3) aus der WebAuthn-Antwort", () => {
  const bytes = crypto.randomBytes(37);
  assert.equal(U.toB64url(bytes), bytes.toString("base64url"));
  assert.deepEqual(Buffer.from(U.fromB64url(bytes.toString("base64url"))), bytes);
  const res = { clientDataJSON: new Uint8Array([1, 2]).buffer, authenticatorData: new Uint8Array([3]).buffer, signature: new Uint8Array([4, 5, 6]).buffer };
  const sig = U.signatureObject(new Uint8Array([9, 9]).buffer, '{"v":1}', res);
  assert.deepEqual(sig, { v: 1, kid: "CQk", payload: '{"v":1}', client_data: "AQI", authenticator_data: "Aw", signature: "BAUG" });
});

test("Optionen für navigator.credentials: Challenge, rpId, nur eigene Schlüssel, UV Pflicht; Erzeugen mit Binärfeldern", () => {
  const kid = crypto.randomBytes(32).toString("base64url");
  const o = U.requestOptions({ rpId: "example.test", allowCredentials: [kid] }, new Uint8Array(32));
  assert.equal(o.rpId, "example.test");
  assert.equal(o.userVerification, "required");
  assert.equal(o.timeout, 60000);
  assert.equal(o.allowCredentials[0].type, "public-key");
  assert.equal(Buffer.from(o.allowCredentials[0].id).toString("base64url"), kid);
  const c = U.creationOptions({ challenge: "AQID", user: { id: "BAU", name: "a", displayName: "A" }, excludeCredentials: [{ type: "public-key", id: "Bg" }], rp: { id: "example.test", name: "M" } });
  assert.deepEqual([...c.challenge], [1, 2, 3]);
  assert.deepEqual([...c.user.id], [4, 5]);
  assert.deepEqual([...c.excludeCredentials[0].id], [6]);
  assert.equal(c.rp.id, "example.test");
});

test("Signierte Liste lesen: UTF-8 mit/ohne BOM und UTF-16 aus der Windows-PowerShell-Umleitung", () => {
  const text = '{"sig":"x","n":"Ersatzschlüssel"}';
  assert.equal(U.decodeTrustlistFile(Buffer.from(text, "utf8")), text);
  assert.equal(U.decodeTrustlistFile(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")])), text);
  assert.equal(U.decodeTrustlistFile(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")])), text);
});

test("Ergebnis zusammenführen: Form der anlegenden Route bleibt, Zustand kommt von der Signaturroute", () => {
  assert.deepEqual(U.mergeResult({ sessionId: "s1", status: "awaiting_signature" }, { ok: true, id: "c1", status: "queued" }),
    { sessionId: "s1", ok: true, id: "c1", status: "queued" });
  assert.equal(U.mergeResult({ id: "c1" }, { held: true, holdUntil: "x" }).held, true);
});

test("Seite: Tabelle mit Widerrufen nur für eigene Schlüssel (Admin: alle), leerer Zustand erklärt den Zweitschlüssel", () => {
  const keys = [
    { id: 1, name: "Hello", username: "alice", kidShort: "abcdefgh", created_at: "2026-10-01", last_used_at: null, revoked_at: null, trustlist: "active" },
    { id: 2, name: "Alt <x>", username: "bob", kidShort: "ijklmnop", created_at: "2026-09-01", last_used_at: null, revoked_at: "2026-10-01", revoked_reason: "verloren", trustlist: "active" },
  ];
  const own = U.keysTableHtml(keys, { user: "alice" });
  assert.equal((own.match(/data-revoke=/g) || []).length, 1);
  assert.match(own, /Alt &lt;x&gt;/);
  assert.match(own, /verloren/);
  const admin = U.keysTableHtml(keys, { admin: true, user: "carol" });
  assert.match(admin, /<th scope="col">Benutzer<\/th>/);
  assert.equal((admin.match(/data-revoke=/g) || []).length, 1, "widerrufene nie noch einmal");
  assert.match(U.keysTableHtml([]), /empty-state[\s\S]*Ersatz/);
});

test("Vertrauensliste: Stand, Hochgeladen, aktive Schlüssel; Hinweise bei fehlenden und veralteten Einträgen", () => {
  const html = U.trustlistHtml({ present: true, generatedAt: "2026-10-02T08:00:00Z", uploadedAt: "2026-10-02T08:05:00Z", uploadedBy: "admin", activeKeys: 2, totalKeys: 3, etag: '"0123456789abcdef0123456789abcdef"', missing: 1, staleRevoked: 2 });
  assert.match(html, /2 von 3/);
  assert.match(html, /0123456789ab…/);
  assert.match(html, /1 registrierter Schlüssel fehlt/);
  assert.match(html, /2 Schlüssel sind hier widerrufen/);
  assert.match(U.trustlistHtml({ present: false }), /status-warn.*Noch keine Vertrauensliste/);
  assert.match(U.modesHtml({ warn: 0, enforce: 0 }), /– <\/span>?.*aus|aus/);
  assert.match(U.modesHtml({ warn: 1, enforce: 2 }), /1 Ebene „warnen“[\s\S]*2 Ebenen „erzwingen“/);
});

// Review M3: signierter Mindestmodus der Vertrauensliste — immer mit Zeichen und Wort.
test("Mindestmodus der Vertrauensliste: in der Liste und unter Modus, mit Zeichen und Wort", () => {
  const html = U.trustlistHtml({ present: true, generatedAt: "2026-10-02T08:00:00Z", activeKeys: 2, totalKeys: 2, etag: '"0123456789abcdef0123456789abcdef"', minMode: "enforce" });
  assert.match(html, /Mindestmodus \(signiert\)/);
  assert.match(html, /status-ok"><span aria-hidden="true">✓<\/span> erzwingen/);
  assert.match(U.trustlistHtml({ present: true, activeKeys: 1, totalKeys: 1 }), /aus — die Richtlinie entscheidet/, "ohne Feld: aus");
  assert.match(U.minModeHtml("warn"), /status-warn"><span aria-hidden="true">!<\/span> warnen/);
  const modes = U.modesHtml({ warn: 0, enforce: 0 }, "enforce");
  assert.match(modes, /keine Richtlinie verlangt Signaturen[\s\S]*erzwingen[\s\S]*schwächere Richtlinien wirken nicht/);
  assert.doesNotMatch(U.modesHtml({ warn: 1, enforce: 0 }, "off"), /Mindestmodus/);
});

test("Vor „erzwingen“: Liste der Skripte ohne gültig signierte neueste Version, sonst Entwarnung", () => {
  assert.match(U.unsignedScriptsHtml({ count: 0, items: [] }), /status-ok.*✓.*Alle Skripte/);
  const html = U.unsignedScriptsHtml({ count: 14, items: [{ id: 3, name: "Gerät isolieren <x>", version: 2, library: true }] });
  assert.match(html, /callout-warn/);
  assert.match(html, /14 Skripte haben keine gültig signierte neueste Version/);
  assert.match(html, /href="#\/rmm\/skripte\/3">Gerät isolieren &lt;x&gt;/);
  assert.match(html, /aus der Bibliothek/);
  assert.match(html, /… und 13 weitere/);
});
