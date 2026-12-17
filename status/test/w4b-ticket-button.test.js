// Live-Test 2026-09-30, F4: „Ticket anlegen“ (Deep-Link in den Service Desk) nur mit dem Recht
// „Tickets anlegen“ — ohne es gäbe es dort nur einen Fehler.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

test("ticketDraftUrl liefert ohne Recht tickets.anlegen keinen Link", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const fn = src.slice(src.indexOf("function ticketDraftUrl"), src.indexOf("function factRowHtml"));
  assert.match(fn, /if \(!can\("tickets\.anlegen"\)\) return null;/);
  assert.match(src, /if \(ticketUrl\) moreItems\.push\(`<a class="menu-item" role="menuitem" href/, "der Mehr-Eintrag hängt an ticketUrl");
});

test("Die Statusseite bekommt die Rechte aller Apps (tickets.anlegen kommt in /api/me an)", () => {
  const perms = require("@emha/stack-core/stack-perms");
  assert.ok(perms.ALL_KEYS.includes("tickets.anlegen"));
});
