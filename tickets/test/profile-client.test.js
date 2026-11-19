"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
// lib/profile-client.js („Mein Konto", Re-Audit S4): Signatur-Platzhalter und Abwesenheiten.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createProfileClient, renderSignature } = require("../lib/profile-client");

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test("renderSignature: ersetzt Platzhalter, entfernt Zeilen mit nur leeren Platzhaltern, lässt Text ohne Platzhalter unverändert", () => {
  const tpl = "Viele Grüße\n{{techniker.name}}\nTel. {{ techniker.telefon }}\nMobil: {{techniker.mobil}}\nBeispiel IT";
  assert.equal(renderSignature(tpl, { name: "Anna Keller", telefon: "0731 1", mobil: "" }), "Viele Grüße\nAnna Keller\nTel. 0731 1\nBeispiel IT");
  assert.equal(renderSignature("Beispiel IT · 0731 000", { name: "x" }), "Beispiel IT · 0731 000");
  assert.equal(renderSignature("{{techniker.name}} · {{techniker.email}}", { name: "", email: "a@b.test" }), " · a@b.test");
  assert.equal(renderSignature("{{techniker.unbekannt}}", {}), "{{techniker.unbekannt}}", "unbekannte Platzhalter bleiben stehen");
});

test("phones: fragt mit CUSTOMERS-Geheimnis, cacht 60 s, ohne Secret oder bei Fehler leer", async () => {
  const calls = [];
  let t = 0;
  const client = createProfileClient({
    secret: "s",
    now: () => t,
    fetchImpl: async (url, opts) => {
      calls.push({ url, auth: opts.headers["X-Service-Token"] });
      return json(200, { username: "anna", telefon: "0731 1", mobil: "0171 2", freigegeben: true });
    },
  });
  assert.deepEqual(await client.phones("anna"), { telefon: "0731 1", mobil: "0171 2" });
  await client.phones("anna");
  assert.equal(calls.length, 1, "zweiter Aufruf aus dem Cache");
  assert.match(calls[0].url, /\/api\/internal\/profiles\/anna$/);
  assert.match(String(calls[0].auth), /^v1\./);
  t += 61000;
  await client.phones("anna");
  assert.equal(calls.length, 2);

  await require("@emha/stack-core/service-auth-testkit").without("tickets", async () => { assert.deepEqual(await createProfileClient({ secret: "" }).phones("anna"), { telefon: "", mobil: "" }); });
  const broken = createProfileClient({ secret: "s", fetchImpl: async () => { throw new Error("ECONNREFUSED"); } });
  assert.deepEqual(await broken.phones("anna"), { telefon: "", mobil: "" });
  assert.deepEqual(await client.phones(""), { telefon: "", mobil: "" });
});

test("absences: Map je Benutzer, ungültige Einträge fallen weg, Fehler = leere Map", async () => {
  const client = createProfileClient({
    secret: "s",
    fetchImpl: async () => json(200, { absences: [
      { username: "anna", von: "2026-10-01", bis: "2026-10-05", vertreter: "ben", vertreterName: "Ben" },
      { username: "kaputt", von: "morgen", bis: "2026-10-05" },
    ] }),
  });
  const map = await client.absences();
  assert.deepEqual([...map.keys()], ["anna"]);
  assert.deepEqual(map.get("anna"), { von: "2026-10-01", bis: "2026-10-05", vertreter: "ben", vertreterName: "Ben" });
  const down = createProfileClient({ secret: "s", fetchImpl: async () => json(500, {}) });
  assert.equal((await down.absences()).size, 0);
});
