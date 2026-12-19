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

function tablePrefsCtx(storage = {}, username = "anna") {
  const ctx = vm.createContext({
    localStorage: { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); }, removeItem: (k) => { delete storage[k]; } },
    calls: [],
    me: { username: "" }, // wie beim Laden von app.js: Anmeldename erst nach /api/me
  });
  ctx.api = async (url, opts) => { ctx.calls.push([opts && opts.method ? opts.method : "GET", url, opts && opts.body ? JSON.stringify(opts.body) : ""]); return ctx.apiReply(url, opts); };
  vm.runInContext(
    [block("const TICKET_COLUMNS = [", "];"), "const TABLE_PREFS_KEY = \"tickets.table\";", "const TABLE_PREFS_SERVER_KEY = \"ticket-table-columns\";",
      fn("defaultTablePrefs"), fn("parseTablePrefs"), fn("tablePrefsValue"), fn("tablePrefsStoreKey"), fn("loadTablePrefs"), fn("storeTablePrefsLocally"),
      "let tablePrefsServer = null;", fn("saveTablePrefs"), fn("syncTablePrefsFromServer"), "let tablePrefs = loadTablePrefs();",
      `me.username = ${JSON.stringify(username)};`,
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
  let { ctx, storage } = tablePrefsCtx({ "tickets.table:anna": JSON.stringify({ columns: ["customer", "sla"], known: KNOWN }) });
  ctx.apiReply = () => { throw Object.assign(new Error("Nicht gefunden"), { status: 404 }); };
  await ctx.syncTablePrefsFromServer();
  assert.equal(ctx.get().tablePrefsServer, "off");
  assert.deepEqual(plain(ctx.get().tablePrefs.columns), ["customer", "sla"]);
  ctx.saveTablePrefs({ columns: ["sla"], customized: true });
  assert.deepEqual(ctx.calls.map((c) => c[0]), ["GET"], "kein PUT ohne Server");
  assert.deepEqual(JSON.parse(storage["tickets.table:anna"]).columns, ["sla"]);

  // Server hat eine Wahl: sie gilt und landet auch im Browser.
  ({ ctx, storage } = tablePrefsCtx());
  ctx.apiReply = () => ({ key: "ticket-table-columns", value: { columns: ["status", "sla"], known: KNOWN } });
  await ctx.syncTablePrefsFromServer();
  assert.equal(ctx.get().tablePrefsServer, "ok");
  assert.deepEqual(plain(ctx.get().tablePrefs.columns), ["status", "sla"]);
  assert.deepEqual(JSON.parse(storage["tickets.table:anna"]).columns, ["status", "sla"]);
  ctx.saveTablePrefs({ columns: ["sla"], customized: true });
  assert.deepEqual(ctx.calls.at(-1).slice(0, 2), ["PUT", "/api/me/prefs/ticket-table-columns"]);
  assert.deepEqual(JSON.parse(ctx.calls.at(-1)[2]).value.columns, ["sla"]);

  // Server leer, Browser hat eine eigene Wahl DIESES Kontos: einmal hochladen.
  ({ ctx, storage } = tablePrefsCtx({ "tickets.table:anna": JSON.stringify({ columns: ["customer"], known: KNOWN }) }));
  ctx.apiReply = (url, opts) => (opts && opts.method === "PUT" ? { ok: true } : { key: "ticket-table-columns", value: null });
  await ctx.syncTablePrefsFromServer();
  assert.deepEqual(ctx.calls.map((c) => c[0]), ["GET", "PUT"]);
  await ctx.syncTablePrefsFromServer();
  assert.equal(ctx.calls.length, 2, "nur einmal je Sitzung");
});

test("Spaltenwahl je Konto: die Wahl eines anderen Kontos im selben Browser wandert nicht (Review Befund 9)", async () => {
  // Früherer gemeinsamer Schlüssel: nur Anzeige für das Konto, das ihn zuerst findet, kein Upload.
  let { ctx, storage } = tablePrefsCtx({ "tickets.table": JSON.stringify({ columns: ["customer"], known: KNOWN }) }, "ben");
  ctx.apiReply = (url, opts) => (opts && opts.method === "PUT" ? { ok: true } : { key: "ticket-table-columns", value: null });
  await ctx.syncTablePrefsFromServer();
  assert.deepEqual(ctx.calls.map((c) => c[0]), ["GET"], "kein PUT einer fremden/alten Wahl");
  assert.deepEqual(plain(ctx.get().tablePrefs.columns), ["customer"]);
  assert.ok(storage["tickets.table:ben"] && !("tickets.table" in storage), "in den eigenen Schlüssel übernommen, alter entfernt");
  // Anderes Konto im selben Browser: sieht Bens Wahl nicht und lädt nichts hoch.
  const shared = { ...storage };
  ({ ctx, storage } = tablePrefsCtx(shared, "carla"));
  ctx.apiReply = (url, opts) => (opts && opts.method === "PUT" ? { ok: true } : { key: "ticket-table-columns", value: null });
  await ctx.syncTablePrefsFromServer();
  assert.deepEqual(ctx.calls.map((c) => c[0]), ["GET"]);
  assert.equal(ctx.get().tablePrefs.customized, false, "Voreinstellung");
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

test("Akte: Kopf nach Vertrag (Pfad, Streifen, Stern, Statuszeile, Aktionen)", () => {
  const body = fn("renderTicketDetail");
  const head = body.slice(body.indexOf("setHeader({\n    crumbs,"), body.indexOf("document.title"));
  assert.ok(body.includes("const crumbs = [SERVICE_DESK_CRUMB, listScopeCrumb(), { label: t.label, labelHtml: stackFormat.ident(t.label) }];"), "Pfad Service Desk › Umfang der letzten Liste › T-… (Kennung als .ident, ID-R2)");
  for (const k of ["crumbs,", "stripe:", "fav: `ticket:${t.id}`", "status: ticketStatusLineHtml(t)", 'id: "hdr-close"', 'menuLabel: "Aktionen"', "menuHtml: ticketMenuItemsHtml"]) {
    assert.ok(head.includes(k), `${k} fehlt im Kopf`);
  }
  // Ein Hauptknopf je Ansicht: der Kopf hat weder Hauptknopf noch Schnellsymbole, die drei Wege stehen im Menü.
  // TK-12: nur bei einem gelösten Ticket ist „Schließen“ der Hauptknopf im Kopf (dann ist „Erfassen“ im Formular zweitrangig).
  // Einzige Ausnahme (Design-Welle 5): der Stift „Titel bearbeiten“ gehört zum Titel wie der Stern, er ist kein Arbeitsweg.
  const TITLE_PEN = 'quick: can("tickets.bearbeiten") ? [{ id: "title-edit", label: "Titel bearbeiten", icon: EDIT_ICON }] : null,';
  assert.ok(!head.replace(TITLE_PEN, "").includes("quick:") && !/primary: (?!btn)/.test(head.replace("{ primary: btn }", "")), "Kopf ohne Schnellsymbole und ohne festen Hauptknopf");
  assert.ok(head.includes("next.status === \"geschlossen\" ? { primary: btn } : { secondary: btn }"), "Schließen (gelöst) primär, sonst Lösen/Wieder öffnen zweitrangig");
  assert.ok(fs.readFileSync(path.join(__dirname, "..", "public", "activities.js"), "utf8").includes('t.status === "geloest" ? "btn-secondary" : "btn-primary"'), "höchstens ein Hauptknopf je Akte");
  for (const id of ["hdr-activity", "hdr-timer", "hdr-comment"]) {
    assert.ok(body.includes(`getElementById("${id}")`), `${id} ohne Zuhörer`);
    assert.ok(fn("ticketMenuItemsHtml").includes(`id="${id}"`), `${id} fehlt im Menü`);
  }
  assert.match(body, /work-cols cols-121/);
  assert.equal((body.match(/work-col is-scroll/g) || []).length, 3);
  // Kein Knopf löst einen anderen per .click() aus, der gerade nicht da sein könnte (Kopf nur ab 1181 px sichtbar, Leiste nur darunter).
  assert.ok(!body.includes('getElementById("hdr-timer").click()'));
  // Alle Wege des früheren Mehr-Menüs sind verdrahtet.
  for (const id of ["m-watch", "m-plan", "m-travel", "m-material", "m-protocol", "m-link", "m-merge", "m-quote", "m-complaint", "m-status-link", "m-know-entry"]) {
    assert.ok(body.includes(`getElementById("${id}")`), `${id} ohne Zuhörer`);
    assert.ok(fn("ticketMenuItemsHtml").includes(`id="${id}"`), `${id} fehlt im Menü`);
  }
  // Klappkarten behalten ihre Schlüssel (gespeicherter Zustand).
  for (const k of ["desc", "activities", "comm", "side-details", "side-help", "fold-check", "fold-files", "fold-links", "fold-log"]) assert.ok(body.includes(`"${k}"`) || body.includes(`data-fold="${k}"`), `Klappkarte ${k} fehlt`);
});

test("Rechte: neue Kopfknöpfe hängen an denselben Rechten wie ihre Gegenstücke", () => {
  const gates = block("const TICKET_WRITE_GATES = [", "];");
  assert.match(gates, /"tickets\.kommentieren", '#hdr-comment/);
  assert.match(gates, /"tickets\.planen", '\[data-bar="plan"\], #m-plan, #appt-new/);
  assert.match(gates, /"tickets\.bearbeiten", '#hdr-close/);
  assert.match(gates, /"zeiten\.erfassen", '#hdr-activity, #hdr-timer/);
});

test("Zurücksetzen und „Weitere Filter (n)“ messen am Umfang der Seitenleiste und am Kunden der Shell", () => {
  const sv = fs.readFileSync(path.join(__dirname, "..", "public", "saved-views.js"), "utf8");
  const ctx = vm.createContext({ URLSearchParams, teamsCache: [], stackIcon: Object.assign((n) => `<svg data-icon="${n}"></svg>`, { svg: () => "<svg></svg>" }) });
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

test("Board: dieselbe Auswahl wie die Liste — Filter der Adresse/Ansicht, ausdrücklicher Status begrenzt die Spalten (Befund 1)", () => {
  const ctx = vm.createContext({ STATUS_LABELS: { neu: "Neu", offen: "Offen", wartet_kunde: "Wartet auf Kunde" }, PRIORITY_LABELS: { hoch: "Hoch" }, SOURCE_LABELS: {}, tagsCache: [], contractsCache: [], ticketFilter: {}, fmtDay: (v) => v });
  vm.runInContext([block("const EXTRA_FILTERS = [", "\n];"), block("const BOARD_SELECTION_KEYS = [", "];"), fn("boardSelection")].join("\n"), ctx);
  const sel = (f, own = {}) => plain(ctx.boardSelection(f, own));
  // Umfang: nur „aktiv" → keine Spaltenbegrenzung, keine Zusatzfilter (wie bisher).
  assert.deepEqual(sel({ status: "open", assignee: "anna" }), { params: [], statuses: null, note: "" });
  // Eingebaute Ansicht „SLA in Gefahr" bzw. Leiste „SLA gerissen".
  assert.deepEqual(sel({ status: "open", sla: "gefahr" }).params, [["sla", "gefahr"]]);
  assert.match(sel({ sla: "gefahr" }).note, /SLA: in Gefahr/);
  // „Wartet auf Kunde > 3 Tage": Status begrenzt die Spalten, staleDays gilt.
  const w = sel({ status: "wartet_kunde", staleDays: "3" });
  assert.deepEqual(w.statuses, ["wartet_kunde"]);
  assert.deepEqual(w.params, [["staleDays", "3"]]);
  assert.match(w.note, /Status Wartet auf Kunde/);
  // Eigene Leiste des Boards hat Vorrang (Priorität dort gewählt → nicht doppelt).
  assert.deepEqual(sel({ priority: "hoch", q: "x" }, { priority: "kritisch" }).params, [["q", "x"]]);
});

test("Ansicht in der Adresse gilt für Liste, Board und Planung — zentral in render() (Befunde 1 und 3)", () => {
  const render = fn("render");
  const load = render.indexOf("await loadViewsForQuery(query)");
  assert.ok(load > 0 && load < render.indexOf("hashListFilter(query"), "Ansichten vor dem Auswerten der Adresse laden");
  assert.ok(render.indexOf("resolvePendingOwnView(listHashFilter)") > render.indexOf("...listHashFilter };"), "eigene Ansicht direkt nach dem Setzen auflösen");
  assert.ok(load < render.lastIndexOf("setModuleHeader();"), "Kopf erst nach geladenen Ansichten");
  // Umbenennen/Löschen → Kopf neu.
  assert.ok(src.includes('addEventListener("tickets:views-changed", () => {\n    if (DAILY_TABS.includes(activeTab) && !activeTicketId) setModuleHeader();'));
  // Planung/Tafel: Zeilen aus der Ansicht, Umfang nur beim Wechsel (die Chips bleiben wirksam).
  const planning = fs.readFileSync(path.join(__dirname, "..", "public", "planning.js"), "utf8");
  assert.ok(planning.includes("function planRowsOfView()"));
  assert.ok(planning.includes("if (key !== planScopeKey)"));
  assert.ok(fs.readFileSync(path.join(__dirname, "..", "public", "dispatch.js"), "utf8").includes("planSelection({ usersOnly: true })"));
});

test("Eigene Ansicht: Filter der Ansicht, danach weitere Angaben der Adresse; ohne Kunde der Shell gespeichert (Befunde 1, 11)", () => {
  const sv = fs.readFileSync(path.join(__dirname, "..", "public", "saved-views.js"), "utf8");
  const ctx = vm.createContext({ URLSearchParams, stackIcon: Object.assign((n) => `<svg data-icon="${n}"></svg>`, { svg: () => "<svg></svg>" }) });
  vm.runInContext([sv, block("const EMPTY_FILTER = {", "\n};"), "let ticketFilter = {}; let contextCustomerId = '7';",
    "this.EF = EMPTY_FILTER; this.set = (f, views) => { ticketFilter = f; savedViews = views; }; this.get = () => ticketFilter;"].join("\n"), ctx);
  ctx.set({ ...ctx.EF, customerId: "7", sort: "title", ownView: "5", sla: "verletzt" }, [{ id: 5, name: "Meine kritischen", query: { status: "open", assignee: "anna", priority: "kritisch" } }]);
  ctx.resolvePendingOwnView({ ownView: "5", sla: "verletzt" });
  const f = plain(ctx.get());
  assert.equal(f.assignee, "anna");
  assert.equal(f.priority, "kritisch");
  assert.equal(f.sla, "verletzt", "weitere Angabe der Adresse bleibt");
  assert.equal(f.customerId, "7", "Kunde der Shell bleibt");
  assert.equal(f.sort, "title", "gemerkte Sortierung bleibt");
  assert.equal(f.ownView, "");
  // Unbekannte Ansicht: nur die Markierung fällt weg.
  ctx.set({ ...ctx.EF, ownView: "99", status: "open" }, []);
  ctx.resolvePendingOwnView({});
  assert.deepEqual([ctx.get().ownView, ctx.get().status], ["", "open"]);
  // Speichern: Kunde nur, wenn er vom Kundenchip abweicht.
  assert.ok(sv.includes("if (!customerFilterSet()) delete query.customerId;"));
});

test("Offboarding-Link ?assignee=: aktive Tickets der Person, Zurücksetzen führt dorthin zurück (Befund 4)", () => {
  const sv = fs.readFileSync(path.join(__dirname, "..", "public", "saved-views.js"), "utf8");
  const ctx = vm.createContext({ URLSearchParams, teamsCache: [], stackIcon: Object.assign((n) => `<svg data-icon="${n}"></svg>`, { svg: () => "<svg></svg>" }) });
  vm.runInContext([sv, block("const EMPTY_FILTER = {", "\n};"), fn("scopeBaseFilter"), fn("filterDiffersFromScope"), fn("customerFilterSet"),
    "let me = { username: 'anna', teamIds: [] }; let currentQuery = 'assignee=max'; let contextCustomerId = ''; let ticketFilter = {};",
    "this.setF = (f) => { ticketFilter = f; };"].join("\n"), ctx);
  const base = plain(ctx.scopeBaseFilter());
  assert.equal(base.assignee, "max");
  assert.equal(base.status, "open");
  ctx.setF({ ...base });
  assert.equal(ctx.filterDiffersFromScope(), false, "beim Öffnen nichts zurückzusetzen");
  assert.ok(fn("render").includes('status: "open", assignee: assigneeParam.slice(0, 150)'), "render() setzt beim Öffnen dieselbe Menge");
});

test("Akte: überholter Aufruf zeichnet nichts (schneller Wechsel zwischen Akten, Befund 8)", () => {
  const body = fn("renderTicketDetail");
  const checks = body.split("if (stale()) return false;").length - 1;
  assert.ok(checks >= 3, "nach jedem await geprüft");
  assert.ok(body.indexOf("if (stale()) return false;") < body.indexOf("setHeader("), "vor dem ersten Zeichnen");
  assert.ok(fn("render").includes("if (openActivityAfterLoad && shown !== false)"));
});

// --- Fixrunde 2 (Live-Check 2026-10-01) ------------------------------------------------------------------
const planningSrc = fs.readFileSync(path.join(__dirname, "..", "public", "planning.js"), "utf8");
function planFn(name) {
  const at = planningSrc.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} fehlt`);
  return planningSrc.slice(at, planningSrc.indexOf("\n}\n", at) + 3);
}

test("B10: Monat zur gezeigten Woche — am Monatsersten der heutige Monat, sonst der Monat des Donnerstags", () => {
  const ctx = vm.createContext({});
  vm.runInContext([fn("localIsoDay"), planFn("planDayDate"), planFn("planAddDays"), planFn("planMonthAnchorFor")].join("\n"), ctx);
  assert.equal(ctx.planMonthAnchorFor("2026-09-28", "2026-10-01"), "2026-10-01", "Woche ab 28.09., heute 01.10. → Oktober");
  assert.equal(ctx.planMonthAnchorFor("2026-09-28", "2026-09-29"), "2026-09-01", "heute 29.09. → September");
  assert.equal(ctx.planMonthAnchorFor("2026-10-26", "2026-10-01"), "2026-10-01", "fremde Woche 26.10.–01.11.: Donnerstag 29.10.");
  assert.equal(ctx.planMonthAnchorFor("2026-12-28", "2026-10-01"), "2026-12-01", "Donnerstag 31.12.");
  assert.equal(ctx.planMonthAnchorFor("2026-06-29", "2026-10-01"), "2026-07-01", "Donnerstag 02.07.");
  assert.ok(planningSrc.includes("planMonthAnchor = planMonthAnchorFor(planWeekStart, todayIso());"));
});

test("B1: Planung nennt „Nicht zugewiesen“ als nicht angewandt (auch auf der Tafel)", () => {
  const note = planFn("planSelectionNote");
  assert.ok(note.includes('ticketFilter.unassigned === "1" ? "Nicht zugewiesen"'));
  assert.ok(fs.readFileSync(path.join(__dirname, "..", "public", "dispatch.js"), "utf8").includes("${planSelectionNote()}"));
});

test("B2: Board zählt die Chips aus derselben Auswahl wie die Karten (Status einer Ansicht)", () => {
  const body = fn("renderBoard");
  const at = body.indexOf('if (sel.statuses) facetQs.set("status", sel.statuses.join(","));');
  assert.ok(at > 0 && at < body.indexOf('facetQs.set("facets", "1")'));
});

test("B3: Spaltenwahl bleibt offen, Fokus bleibt auf dem Haken", () => {
  assert.ok(src.includes("let colsPanelOpen = false;"));
  assert.ok(fn("tableMenuHtml").includes('table-menu-panel${colsPanelOpen ? "" : " hidden"}'));
  assert.ok(fn("wireTableMenu").includes("colsPanelOpen = open;"));
  assert.ok(fn("wireTableMenu").includes(".col-box[data-key="));
});

test("B6: Aktionsleiste auf dem Handy in einer Zeile — Kommentar und Statusschritt im Menü", () => {
  const bar = fn("detailBarHtml");
  assert.ok(bar.includes('class="menu-item is-phone" role="menuitem" data-bar="comment"'));
  assert.ok(bar.includes('class="menu-item is-phone" role="menuitem" data-bar="status" data-status='));
  assert.equal((bar.match(/bar-desk" data-bar="(comment|status)"/g) || []).length, 2);
  const css = fs.readFileSync(path.join(__dirname, "..", "public", "styles.css"), "utf8");
  assert.ok(css.includes(".detail-bar .menu-item.is-phone { display: none; }"));
  assert.ok(css.includes(".detail-bar-label, .detail-bar .bar-desk { display: none; }"));
});

// --- Fixrunde 3 (Abnahme/Nachtest 2026-10-01) -------------------------------------------------------------
test("F4: ohne Recht keine Mehrfachauswahl/Sammelleiste und kein Ziehen auf dem Board", () => {
  const list = fn("renderTickets");
  assert.ok(list.includes('const bulk = can("tickets.massenaktionen");'));
  assert.ok(list.includes("(bulk ? bulkBarHtml() : \"\")"));
  assert.ok(list.includes("selectable: bulk, showTime: true"));
  assert.ok(list.includes("if (bulk) wireBulkBar(body);"));
  assert.ok(fn("ticketTableHtml").includes("visibleColumns({ showCustomer, showTime })"), "Zeitspalte hängt nicht mehr an der Auswahl");
  assert.ok(fn("boardCardHtml").includes('draggable="${can("tickets.bearbeiten")}"'));
  const wire = fn("wireBoard");
  assert.ok(wire.includes('const canMove = can("tickets.bearbeiten");'));
  assert.ok(wire.indexOf("if (!canMove) return;") < wire.indexOf('col.addEventListener("drop"'), "keine Ablage ohne Recht");
  assert.ok(fn("renderBoard").includes('can("tickets.bearbeiten") ? `<p class="hint board-help" id="board-help">'));
});

test("F5: Aktionen aus Liste/Board laden dieselbe Ansicht neu, statt die Adresse neu anzuwenden", () => {
  const refresh = fn("refreshWorkView");
  assert.ok(refresh.includes("renderTickets()") && refresh.includes("renderBoard()") && refresh.includes("return render();"));
  assert.ok(refresh.includes("scrollTop") && refresh.includes("window.scrollTo(0, winY)"), "Scrollstand bleibt");
  const move = fn("moveCard");
  assert.equal((move.match(/refreshWorkView\(\);/g) || []).length, 2);
  assert.ok(!/\brender\(\)/.test(move));
  assert.ok(fn("wireBulkBar").includes("refreshWorkView();"));
  assert.ok(fn("addActivityFromList").includes("refreshWorkView();"));
});

test("N2: Woche/Monat nennen abgesagte Termine, die Tafel die ausgelassenen", () => {
  assert.ok(planningSrc.includes('const cancelledShown = shown.filter((a) => a.status === "abgesagt").length;'));
  assert.ok(planningSrc.includes("davon ${cancelledShown} abgesagt"));
  const disp = fs.readFileSync(path.join(__dirname, "..", "public", "dispatch.js"), "utf8");
  assert.ok(disp.includes("(ohne ${cancelledCount} abgesagte)"));
});

test("F2/F3/B7/B8: Stoppuhr-Leiste und Aktionsleiste ohne Platz für einen schwebenden Assistenten, Handy gestapelt", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "public", "styles.css"), "utf8");
  // Design-Welle 5: der Assistent sitzt in der Kopfleiste — keine Reservierung mehr rechts oder unten.
  assert.ok(!css.includes(".timer-bar { margin-right: 60px; }"));
  assert.ok(!/right: calc\(48px \+ 0\.75rem/.test(css), "Leisten am Handy volle Breite");
  assert.ok(!/padding-bottom: 4\.5rem/.test(css), "keine Luft unten für den schwebenden Knopf");
  assert.ok(/@media \(max-width: 640px\) \{\n  \/\*[\s\S]*?\*\/\n  \.timer-bar \{\n    position: fixed;/.test(css), "Handy: Stoppuhr fest unten");
  assert.ok(css.includes(".work-shell:has(#timer-bar:not(.hidden)) .detail-bar { bottom: calc(0.75rem + env(safe-area-inset-bottom) + var(--timer-bar-h, 3.5rem) + var(--space-2)); }"));
  assert.ok(fn("paintTimerBar").includes('setProperty("--timer-bar-h", h)'));
  // shared/ sieht die CI der App nicht immer (vgl. w4d-fixes) — dann nur die App-Regeln.
  const tokensPath = path.join(__dirname, "..", "..", "shared", "tokens.css");
  if (fs.existsSync(tokensPath)) assert.ok(!fs.readFileSync(tokensPath, "utf8").includes(".work-body.is-fit .work-cols > .work-col.is-scroll:last-child { margin-bottom: 3.75rem; }"), "zentral ebenfalls entfernt");
});
