// Mitglieder-Auswahl der Gruppenpflege (Live-Check M4, 2026-09-29): zwei Konten mit demselben
// Anzeigenamen erschienen als zwei gleich lautende Einträge. teamMemberChoices() aus
// public/saved-views.js im vm-Kontext (Browser-Datei ohne Exporte), dazu die Dublettenfreiheit
// beim Speichern (validateTeamMembers).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { validateTeamMembers } = require("../lib/validate");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "saved-views.js"), "utf8");
const ctx = vm.createContext({ URLSearchParams, stackIcon: Object.assign((n) => `<svg data-icon="${n}"></svg>`, { svg: () => "<svg></svg>" }) }); // Zeichen: shared/icons.js liegt in der App-CI nicht im Container, daher eine Attrappe
vm.runInContext(`${src}\nthis.teamMemberChoices = teamMemberChoices;`, ctx);
const choices = (users, members) => JSON.parse(JSON.stringify(ctx.teamMemberChoices(users, members)));

test("gleicher Anzeigename zweier Konten: unterscheidbar durch den Benutzernamen", () => {
  const users = [
    { username: "admin1", name: "Max Muster" },
    { username: "MM", name: "Max Muster" },
    { username: "a.schmidt", name: "Anna Schmidt" },
  ];
  assert.deepEqual(choices(users, ["MM"]), [
    { username: "a.schmidt", label: "Anna Schmidt", checked: false },
    { username: "admin1", label: "Max Muster (admin1)", checked: false },
    { username: "MM", label: "Max Muster (MM)", checked: true },
  ]);
});

test("doppelt gelieferter Benutzer erscheint nur einmal", () => {
  const users = [
    { username: "a.schmidt", name: "Anna Schmidt" },
    { username: "a.schmidt", name: "Anna Schmidt" },
  ];
  assert.deepEqual(choices(users, ["a.schmidt", "a.schmidt"]), [{ username: "a.schmidt", label: "Anna Schmidt", checked: true }]);
});

test("Mitglied außerhalb der Nutzerliste bleibt wählbar (Speichern entfernt es nicht still)", () => {
  assert.deepEqual(choices([{ username: "a.schmidt", name: "Anna Schmidt" }], ["b.keller"]), [
    { username: "a.schmidt", label: "Anna Schmidt", checked: false },
    { username: "b.keller", label: "b.keller", checked: true },
  ]);
  assert.deepEqual(choices([], []), []);
});

test("Speichern: doppelte Benutzernamen werden zu einem", () => {
  assert.deepEqual(validateTeamMembers({ members: ["MM", "MM", "admin1"] }).value, ["MM", "admin1"]);
});
