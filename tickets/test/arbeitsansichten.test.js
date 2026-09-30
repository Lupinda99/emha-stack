"use strict";
// Umbau Arbeitsansichten (2026-09-30, Paket W): Zustandsstreifen der Ticketzeile, Spaltenwahl je
// Benutzer mit Rückfall und die Verträge mit dem Rahmen (Kopf der Akte, Liste ohne Kacheln) —
// Quelltext- und vm-Prüfungen der Browser-Datei public/app.js (wie w4d-fixes.test.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
function fn(name) {
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} fehlt`);
  const end = src.indexOf("\n}\n", at);
  const start = src.slice(at - 6, at) === "async " ? at - 6 : at;
  return src.slice(start, end + 3);
}
function block(start, endMark) {
  const at = src.indexOf(start);
  assert.ok(at >= 0, `${start} fehlt`);
  return src.slice(at, src.indexOf(endMark, at) + endMark.length);
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const KNOWN = ["number", "title", "customer", "status", "priority", "assignee", "sla", "time", "category", "source", "updated"];

test("Zustandsstreifen: SLA gerissen, gefährdet, im Rahmen, erledigt, ohne SLA — immer mit Wort", () => {
  const ctx = vm.createContext({ STATUS_LABELS: { geloest: "Gelöst", geschlossen: "Geschlossen" } });
  vm.runInContext(fn("ticketRowState"), ctx);
  const st = (t) => plain(ctx.ticketRowState(t));
  assert.deepEqual(st({ status: "offen", sla: { worst: "verletzt" } }), { cls: "st-crit", word: "SLA gerissen" });
  assert.deepEqual(st({ status: "neu", sla: { worst: "bald_faellig" } }), { cls: "st-warn", word: "SLA gefährdet" });
  assert.deepEqual(st({ status: "offen", sla: { worst: "ok" } }), { cls: "st-ok", word: "SLA im Rahmen" });
  assert.deepEqual(st({ status: "geloest", sla: { worst: "verletzt" } }), { cls: "st-off", word: "Gelöst" }, "erledigt schlägt SLA");
  assert.deepEqual(st({ status: "geschlossen" }), { cls: "st-off", word: "Geschlossen" });
  assert.deepEqual(st({ status: "offen", sla: null }), { cls: "st-none", word: "ohne SLA" });
  assert.deepEqual(st({ status: "wartet_kunde", sla: { worst: "ok", paused: true } }), { cls: "st-none", word: "SLA pausiert" });
  assert.deepEqual(st({ status: "wartet_kunde", sla: { worst: "verletzt", paused: true } }), { cls: "st-crit", word: "SLA gerissen" }, "gerissen bleibt gerissen");
});

function tablePrefsCtx(storage = {}) {
  const ctx = vm.createContext({
    localStorage: { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); } },
    calls: [],
  });
  ctx.api = async (url, opts) => { ctx.calls.push([opts && opts.method ? opts.method : "GET", url, opts && opts.body ? JSON.stringify(opts.body) : ""]); return ctx.apiReply(url, opts); };
  vm.runInContext(
    [block("const TICKET_COLUMNS = [", "];"), "const TABLE_PREFS_KEY = \"tickets.table\";", "const TABLE_PREFS_SERVER_KEY = \"ticket-table-columns\";",
      fn("defaultTablePrefs"), fn("parseTablePrefs"), fn("tablePrefsValue"), fn("loadTablePrefs"), "let tablePrefsServer = null;",
      fn("saveTablePrefs"), fn("syncTablePrefsFromServer"), "let tablePrefs = loadTablePrefs();",
      "this.get = () => ({ tablePrefs, tablePrefsServer }); this.set = (p) => { tablePrefs = p; };"].join("\n"),
    ctx
  );
  return { ctx, storage };
}

test("Spaltenwahl: gespeicherter Wert wird geprüft, neue Spalten erscheinen mit Voreinstellung", () => {
  const { ctx } = tablePrefsCtx();
  assert.equal(ctx.parseTablePrefs(null), null);
  assert.equal(ctx.parseTablePrefs({ columns: "x" }), null);
  const known = ["number", "title", "customer", "status", "priority", "assignee", "sla", "time", "category", "source", "updated"];
  assert.deepEqual(plain(ctx.parseTablePrefs({ columns: ["sla", "gibtsnicht", "sla"], known })), { columns: ["sla"], customized: true });
  // „known" ohne „updated": die Spalte kam nach dem Speichern dazu und erscheint.
  assert.deepEqual(plain(ctx.parseTablePrefs({ columns: ["customer"], known: known.filter((k) => k !== "updated") })).columns, ["customer", "updated"]);
  assert.deepEqual(plain(ctx.defaultTablePrefs()).customized, false);
});

test("Spaltenwahl: vom Server, sonst still aus diesem Browser (404 → localStorage)", async () => {
  // Server kennt die Adresse nicht: Rückfall, kein PUT.
  let { ctx, storage } = tablePrefsCtx({ "tickets.table": JSON.stringify({ columns: ["customer", "sla"], known: KNOWN }) });
  ctx.apiReply = () => { throw Object.assign(new Error("Nicht gefunden"), { status: 404 }); };
  await ctx.syncTablePrefsFromServer();
  assert.equal(ctx.get().tablePrefsServer, "off");
  assert.deepEqual(plain(ctx.get().tablePrefs.columns), ["customer", "sla"]);
  ctx.saveTablePrefs({ columns: ["sla"], customized: true });
  assert.deepEqual(ctx.calls.map((c) => c[0]), ["GET"], "kein PUT ohne Server");
  assert.deepEqual(JSON.parse(storage["tickets.table"]).columns, ["sla"]);

  // Server hat eine Wahl: sie gilt und landet auch im Browser.
  ({ ctx, storage } = tablePrefsCtx());
  ctx.apiReply = () => ({ key: "ticket-table-columns", value: { columns: ["status", "sla"], known: KNOWN } });
  await ctx.syncTablePrefsFromServer();
  assert.equal(ctx.get().tablePrefsServer, "ok");
  assert.deepEqual(plain(ctx.get().tablePrefs.columns), ["status", "sla"]);
  assert.deepEqual(JSON.parse(storage["tickets.table"]).columns, ["status", "sla"]);
  ctx.saveTablePrefs({ columns: ["sla"], customized: true });
  assert.deepEqual(ctx.calls.at(-1).slice(0, 2), ["PUT", "/api/me/prefs/ticket-table-columns"]);
  assert.deepEqual(JSON.parse(ctx.calls.at(-1)[2]).value.columns, ["sla"]);

  // Server leer, Browser hat eine eigene Wahl: einmal hochladen.
  ({ ctx, storage } = tablePrefsCtx({ "tickets.table": JSON.stringify({ columns: ["customer"], known: KNOWN }) }));
  ctx.apiReply = (url, opts) => (opts && opts.method === "PUT" ? { ok: true } : { key: "ticket-table-columns", value: null });
  await ctx.syncTablePrefsFromServer();
  assert.deepEqual(ctx.calls.map((c) => c[0]), ["GET", "PUT"]);
  await ctx.syncTablePrefsFromServer();
  assert.equal(ctx.calls.length, 2, "nur einmal je Sitzung");
});

test("Liste: keine Kacheln, kein Umfang-Umschalter, kein Segment im Körper; dichte Tabelle mit Zustandszelle", () => {
  const body = fn("renderTickets");
  for (const gone of ["ticketKpiStripHtml", "scopeSwitchHtml", "viewSegmentHtml", "viewSelectHtml", "/api/dashboard"]) assert.ok(!body.includes(gone), `${gone} steht noch in der Liste`);
  assert.match(body, /list-toolbar is-dense/);
  assert.match(body, /work-body is-fit/);
  assert.match(body, /viewMenuHtml\(\)/);
  assert.match(body, /tableMenuHtml\(\)/);
  assert.match(body, /resolvePendingOwnView\(\)/);
  const table = fn("ticketTableHtml");
  assert.match(table, /table-wrap is-framed is-fill/);
  assert.match(table, /data-table is-dense is-cards/);
  assert.match(table, /class="st-cell"/);
  assert.match(table, /class="row-link"|ticketCellHtml/);
  assert.ok(!/function (ticketKpiStripHtml|scopeSwitchHtml|viewSegmentHtml)\(/.test(src), "tote Bausteine entfernt");
});

test("Akte: Kopf nach Vertrag (Pfad, Streifen, Stern, Schnellsymbole, Statuszeile, Aktionen)", () => {
  const body = fn("renderTicketDetail");
  const head = body.slice(body.indexOf("setHeader({\n    crumbs,"), body.indexOf("document.title"));
  assert.ok(body.includes("const crumbs = [SERVICE_DESK_CRUMB, listScopeCrumb(), { label: t.label }];"), "Pfad Service Desk › Umfang der letzten Liste › T-…");
  for (const k of ["crumbs,", "stripe:", "fav: `ticket:${t.id}`", "quick:", "status: ticketStatusLineHtml(t)", 'id: "hdr-activity"', 'id: "hdr-close"', 'menuLabel: "Aktionen"', "menuHtml: ticketMenuItemsHtml"]) {
    assert.ok(head.includes(k), `${k} fehlt im Kopf`);
  }
  for (const id of ["hdr-timer", "hdr-comment", "hdr-plan"]) assert.ok(head.includes(`id: "${id}"`), `${id} fehlt`);
  assert.match(body, /work-cols cols-121/);
  assert.equal((body.match(/work-col is-scroll/g) || []).length, 3);
  // Kein Knopf löst einen anderen per .click() aus, der gerade nicht da sein könnte (Kopf nur ab 1181 px sichtbar, Leiste nur darunter).
  assert.ok(!body.includes('getElementById("hdr-timer").click()'));
  // Alle Wege des früheren Mehr-Menüs sind verdrahtet.
  for (const id of ["m-watch", "m-edit", "m-plan", "m-travel", "m-material", "m-protocol", "m-link", "m-merge", "m-quote", "m-complaint", "m-status-link", "m-know-entry"]) {
    assert.ok(body.includes(`getElementById("${id}")`), `${id} ohne Zuhörer`);
    assert.ok(fn("ticketMenuItemsHtml").includes(`id="${id}"`), `${id} fehlt im Menü`);
  }
  // Klappkarten behalten ihre Schlüssel (gespeicherter Zustand).
  for (const k of ["desc", "activities", "comm", "side-details", "side-help", "fold-check", "fold-files", "fold-links", "fold-log"]) assert.ok(body.includes(`"${k}"`) || body.includes(`data-fold="${k}"`), `Klappkarte ${k} fehlt`);
});

test("Rechte: neue Kopfknöpfe hängen an denselben Rechten wie ihre Gegenstücke", () => {
  const gates = block("const TICKET_WRITE_GATES = [", "];");
  assert.match(gates, /"tickets\.kommentieren", '#hdr-comment/);
  assert.match(gates, /"tickets\.planen", '#hdr-plan/);
  assert.match(gates, /"tickets\.bearbeiten", '#hdr-close/);
  assert.match(gates, /"zeiten\.erfassen", '#hdr-activity, #hdr-timer/);
});

test("Zurücksetzen und „Weitere Filter (n)“ messen am Umfang der Seitenleiste und am Kunden der Shell", () => {
  const sv = fs.readFileSync(path.join(__dirname, "..", "public", "saved-views.js"), "utf8");
  const ctx = vm.createContext({ URLSearchParams, teamsCache: [] });
  vm.runInContext(
    [sv, block("const EMPTY_FILTER = {", "\n};"), fn("scopeBaseFilter"), fn("filterDiffersFromScope"), fn("customerFilterSet"),
      "let me = { username: 'a.schmidt', teamIds: [2] }; let currentQuery = ''; let contextCustomerId = ''; let ticketFilter = {};",
      "this.set = (o) => { if ('q' in o) currentQuery = o.q; if ('ctx' in o) contextCustomerId = o.ctx; if ('f' in o) ticketFilter = o.f; if ('own' in o) savedViews = o.own; };"].join("\n"),
    ctx
  );
  const base = (q, cust = "") => { ctx.set({ q, ctx: cust }); return plain(ctx.scopeBaseFilter()); };
  assert.equal(base("umfang=mir").assignee, "a.schmidt");
  assert.equal(base("umfang=mir").status, "open");
  assert.equal(base("umfang=alle&sla=gerissen").sla, "verletzt");
  assert.equal(base("umfang=gruppen").teamId, "2");
  assert.equal(base("umfang=alle", "7").customerId, "7", "Kunde der Shell bleibt");
  ctx.set({ own: [{ id: 5, name: "Eigene", query: { priority: "hoch", status: "open" } }] });
  assert.equal(base("view=u5").priority, "hoch", "eigene Ansicht als Umfang");
  // Auf dem Umfang: nichts zurückzusetzen.
  ctx.set({ q: "umfang=mir", ctx: "7" });
  ctx.set({ f: { ...ctx.scopeBaseFilter() } });
  assert.equal(ctx.filterDiffersFromScope(), false);
  ctx.set({ f: { ...ctx.scopeBaseFilter(), sort: "title", dir: "asc", page: 3 } });
  assert.equal(ctx.filterDiffersFromScope(), false, "Sortierung und Seite zählen nicht");
  ctx.set({ f: { ...ctx.scopeBaseFilter(), status: "neu" } });
  assert.equal(ctx.filterDiffersFromScope(), true);
  ctx.set({ f: { ...ctx.scopeBaseFilter(), customerId: "" } });
  assert.equal(ctx.customerFilterSet(), true, "Kunde abgewählt, obwohl die Shell einen hat");
  ctx.set({ f: { ...ctx.scopeBaseFilter(), customerId: "7" } });
  assert.equal(ctx.customerFilterSet(), false);
});
