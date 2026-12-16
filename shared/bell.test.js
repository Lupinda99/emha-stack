// shared/bell.js: was das Abzeichen der Glocke zeigt (Design-Audit RA-04, 2026-12-16).
// Vorher addierte es Ungelesenes, Überfälliges und heute Fälliges zu einer Zahl und färbte sie
// rot, sobald eins überfällig war („!13“ bei 1 überfälligen und 12 ungelesenen Meldungen).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { badgeState } = require("./bell.js");

test("nichts da: kein Abzeichen", () => {
  assert.deepEqual(badgeState({ unread: 0, due: null }), { text: "", due: false, overdue: false, dot: false });
  assert.deepEqual(badgeState({ unread: 0, due: { overdue: 0, today: 0 } }), { text: "", due: false, overdue: false, dot: false });
  assert.equal(badgeState(null).text, "");
});

test("nur Ungelesenes: neutrale Zahl, nicht rot, kein „!“", () => {
  assert.deepEqual(badgeState({ unread: 12, due: { overdue: 0, today: 0 } }), { text: "12", due: false, overdue: false, dot: false });
  assert.deepEqual(badgeState({ unread: 3, due: null }), { text: "3", due: false, overdue: false, dot: false });
});

test("der Befund: 1 überfällig + 12 ungelesen → rote 1 mit „!“ und neutralem Punkt, keine 13", () => {
  assert.deepEqual(badgeState({ unread: 12, due: { overdue: 1, today: 0 } }), { text: "1", due: true, overdue: true, dot: true });
});

test("heute fällig ohne Überfälliges: rot, aber ohne „!“", () => {
  assert.deepEqual(badgeState({ unread: 0, due: { overdue: 0, today: 2 } }), { text: "2", due: true, overdue: false, dot: false });
});

test("Fälliges zählt überfällig + heute fällig; über 99 → „99+“; Unsinn zählt als 0", () => {
  assert.equal(badgeState({ unread: 0, due: { overdue: 2, today: 3 } }).text, "5");
  assert.equal(badgeState({ unread: 0, due: { overdue: 100, today: 0 } }).text, "99+");
  assert.equal(badgeState({ unread: 250, due: null }).text, "99+");
  assert.equal(badgeState({ unread: "x", due: { overdue: -1, today: undefined } }).text, "");
});

test("CSS: Rot nur an .is-due, „!“ nur bei Überfälligem an der roten Zahl, neutraler Punkt vorhanden", () => {
  const css = fs.readFileSync(path.join(__dirname, "app-shell.css"), "utf8");
  const base = css.slice(css.indexOf("\n.shell-bell-count {"), css.indexOf("}", css.indexOf("\n.shell-bell-count {")));
  assert.doesNotMatch(base, /--danger|--accent/, "Grundzustand der Zahl ist neutral");
  assert.match(css, /\.shell-bell-count\.is-due\s*\{\s*background:\s*var\(--danger\)/);
  assert.match(css, /\.shell-bell\.has-overdue \.shell-bell-count\.is-due::before\s*\{\s*content:\s*"! "/);
  assert.match(css, /\n\.shell-bell-dot\s*\{/);
  assert.doesNotMatch(css, /\[data-theme="dark"\] \.shell-bell-count/, "keine Dunkel-Sonderregel mehr (sie ergab 3,4:1)");
});
