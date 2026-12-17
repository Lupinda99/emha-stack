// Nachbesserungen aus dem Live-Test 2026-09-30 (Welle 4b): Prüfungen an den Oberflächen-Dateien und
// zentralem CSS, soweit sie ohne Browser prüfbar sind. Die Server-Teile stehen bei ihren Themen
// (quotes.test.js, webhooks.test.js, projects.test.js).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
const sharedTokens = () => {
  const p = path.join(__dirname, "..", "..", "shared", "tokens.css");
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
};

test("F1: Versand-Dialog zeigt die aktuelle Fehlermeldung; bei „festgeschrieben, Mail fehlgeschlagen“ schließt er und lädt neu", () => {
  const src = read("public", "quotes.js");
  const block = src.slice(src.indexOf("async function openQuoteSendDialog"));
  assert.match(block, /stackDialog\.clearFieldError\(overlay\);/, "alte Meldung wird vor dem Senden geleert");
  assert.match(block, /err\.data && err\.data\.mailFailed/);
  assert.match(block, /await render\(\)/);
  assert.match(block, /stackDialog\.fieldError\(overlay, err\.message\)/, "sonst bleibt der Dialog offen und zeigt die Meldung des Servers");
  assert.match(src, /hdr-q-resend/, "Erneut senden ist Hauptaktion nach Mailfehler");
  assert.match(read("public", "app.js"), /friendlyFetchError\.httpError\(res, data\)/, "api() reicht Status und Antwortkörper am Fehler durch (httpError setzt .status und .data)");
});

test("F13: PDF ansehen im neuen Tab; die angezeigte Version sagt es statt eines wirkungslosen Links", () => {
  const src = read("public", "quotes.js");
  assert.match(src, /inline=1/);
  assert.match(src, /target="_blank" rel="noopener">PDF ansehen/);
  assert.match(src, /Wird angezeigt/);
});

test("F3: Ticketakte blendet Schreibaktionen nach Recht aus (Zeiten, Kommentare, Material, Termine, Bearbeiten)", () => {
  const src = read("public", "app.js");
  const m = src.match(/const TICKET_WRITE_GATES = \[([\s\S]*?)\n\];/);
  assert.ok(m, "Tabelle der Sperren vorhanden");
  for (const perm of ["zeiten.erfassen", "tickets.kommentieren", "material.erfassen", "tickets.planen", "tickets.bearbeiten"]) assert.ok(m[1].includes(`"${perm}"`), perm);
  for (const sel of ["#hdr-activity", "#hdr-timer", "#comment-form", "#mat-add", "#appt-new", "#m-edit", "#check-form", "#attach-form", "#link-form"]) assert.ok(m[1].includes(sel), sel);
  assert.match(src, /gateTicketWrites\(\);/);
  // Die Tabelle deckt sich mit der Rechtetabelle des Servers.
  const P = require("../lib/permissions");
  assert.deepEqual(P.ruleFor("POST", "/api/tickets/3/time"), ["zeiten.erfassen"]);
  assert.deepEqual(P.ruleFor("POST", "/api/tickets/3/comments"), ["tickets.kommentieren"]);
  assert.deepEqual(P.ruleFor("POST", "/api/tickets/3/materials"), ["material.erfassen"]);
  assert.deepEqual(P.ruleFor("POST", "/api/tickets/3/appointments"), ["tickets.planen"]);
  assert.deepEqual(P.ruleFor("PATCH", "/api/tickets/3"), ["tickets.bearbeiten"]);
  assert.match(read("public", "threecx.js"), /suggestedMinutes && can\("zeiten\.erfassen"\)\) \{/, "Anruf buchen braucht dasselbe Recht wie der Server");
});

test("F7/F10: API-Seite filtert widerrufene Schlüssel (Vorgabe an), löscht mit Rückfrage und nennt den HTTP-Status nur einmal", () => {
  const src = read("public", "api-webhooks.js");
  assert.match(src, /let apiHideRevoked = true;/);
  assert.match(src, /Widerrufene ausblenden/);
  assert.match(src, /apik-delete/);
  assert.match(src, /stackDialog\.confirm\(`Den widerrufenen Schlüssel/);
  assert.match(src, /405: "Das Ziel lehnt POST ab\."/);
  // Testzustellung nur beim Besitzer angeboten.
  assert.match(src, /w\.isOwner \? `<button[^`]*apiw-test/);
});

test("F16: zentrale Regel hält legend.sr-only bei 1px (sonst 100 % Breite aus .field-group > legend)", () => {
  const css = sharedTokens();
  if (!css) return; // im Image von tickets liegt shared nicht bei
  assert.match(css, /\.field-group > legend\.sr-only,\s*legend\.sr-only \{\s*width: 1px;/);
});

test("Seed: Demo-Webhook zeigt auf example.com", () => {
  const src = read("seed-demo.js");
  assert.match(src, /https:\/\/example\.com\/webhook\/service-desk/);
  assert.doesNotMatch(src, /VALUES \(\?, 'https:\/\/example\.invalid/);
});
