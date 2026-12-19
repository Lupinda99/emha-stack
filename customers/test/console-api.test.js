// Console-API: Auth (drittes Geheimnis), Rechtefilter vor dem Fan-out, Prefs, Quick-Aktionen
// und die Invariante „der aktive Kunde ist keine Autorisierung".
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-console-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");

const CONSOLE = { ...AUTH, "X-Console-Auth": "console-geheim" };
// Ein Nutzer ohne tool-tickets und ohne tool-doku: er sieht nur die offenen Module.
const AZUBI = {
  "X-Internal-Auth": "test",
  "X-Console-Auth": "console-geheim",
  "X-Authentik-Username": "l.lehrling",
  "X-Authentik-Name": "Lena Lehrling",
  "X-Authentik-Email": "l.lehrling@example",
  "X-Authentik-Groups": "tool-lookup",
};

let server;
let base = "";
const call = caller(() => base);
const asked = [];
let customerId = "";

// Gemocktes Fan-out: tickets antwortet, runbooks kennt den Endpunkt nicht (404), status hängt.
const fakeFetch = async (url, opts) => {
  asked.push(String(url));
  const u = String(url);
  if (u.includes("//tickets:") && u.includes("/attention")) {
    // Wie ein echtes Modul: die Liste entsteht in Abfragereihenfolge, nicht nach Dringlichkeit.
    // Die 27 harmlosen Einträge stehen VOR dem kritischen — wer vor dem Sortieren kappt, verliert
    // ihn (doku hängt bis zu 200 offline gemeldete Agenten vor die Alarme).
    const filler = Array.from({ length: 27 }, (_, i) => ({
      id: `f${i}`, severity: "info", problem: `Wartet auf Rückmeldung ${i}`,
      object: { type: "ticket", label: `T-${100 + i}`, url: `https://tickets.beispiel.test/#/tickets/${100 + i}` },
      action: { url: `https://tickets.beispiel.test/#/tickets/${100 + i}` },
    }));
    return new Response(JSON.stringify({
      items: [
        ...filler,
        { id: "42", severity: "critical", problem: "SLA läuft ab", object: { type: "ticket", label: "T-42", url: "https://tickets.beispiel.test/#/tickets/42" }, since: "2026-09-22T08:00:00.000Z", owner: "a.schmidt", ownerName: "Anna Schmidt", action: { label: "Öffnen", url: "https://tickets.beispiel.test/#/tickets/42" } },
        { id: "43", severity: "kaputt", problem: "Wartet auf Kunden", object: { type: "ticket", label: "T-43", url: "javascript:alert(1)" }, ownerName: "Ben Keller", action: { url: "https://tickets.beispiel.test/#/tickets/43" } },
      ],
    }), { headers: { "content-type": "application/json" } });
  }
  if (u.includes("//tickets:") && u.includes("/my-tickets")) {
    const actor = opts.headers["X-Console-Actor"];
    if (actor === "k.kaputt") return new Response(JSON.stringify({ assigned: "viele" }), { headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ assigned: 4, groups: u.includes("customer=") ? 1 : 7, hasGroups: true, canCreate: true, extra: "weg" }), { headers: { "content-type": "application/json" } });
  }
  if (u.includes("//tickets:") && u.includes("/search")) {
    return new Response(JSON.stringify({ results: [{ type: "ticket", label: "T-42 Drucker", sub: "offen", url: "https://tickets.beispiel.test/#/tickets/42", score: 9 }, { type: "ticket", label: "ohne Link" }] }), { headers: { "content-type": "application/json" } });
  }
  if (u.includes("//runbooks:")) return new Response("{}", { status: 404 });
  if (u.includes("//status:")) return new Promise((resolve, reject) => { opts.signal.addEventListener("abort", () => reject(new Error("aborted"))); });
  return new Response(JSON.stringify({ items: [], results: [] }), { headers: { "content-type": "application/json" } });
};

before(async () => {
  const app = createApp({ fetch: fakeFetch, consoleTimeoutMs: 40 });
  server = await listen(app);
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await call("POST", "/api/customers", { body: { name: "Musterbau GmbH", city: "Ulm" } });
  customerId = r.data.customer.id;
  await call("POST", `/api/customers/${customerId}/contacts`, { body: { name: "Max Muster", email: "max@musterbau.example", phone: "0731 1", isPrimary: true } });
});
after(() => server && server.close());

// --- Auth --------------------------------------------------------------------------------------
test("Ohne X-Console-Auth antwortet die Console mit 401, auch mit gültigem Kundenstamm-Secret", async () => {
  const r = await call("GET", "/api/console/nav", { headers: AUTH });
  assert.equal(r.status, 401);
});

test("Ein falsches Console-Geheimnis genügt nicht", async () => {
  const r = await call("GET", "/api/console/nav", { headers: { ...AUTH, "X-Console-Auth": "falsch" } });
  assert.equal(r.status, 401);
});

test("Ohne konfiguriertes Geheimnis ist die Console geschlossen (503), nicht offen", async () => {
  const closed = createApp({ fetch: fakeFetch, consoleSecret: "" });
  const srv = await listen(closed);
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/console/nav`, { headers: CONSOLE });
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /nicht konfiguriert/);
  } finally {
    srv.close();
  }
});

test("/api/internal/* ignoriert X-Authentik-Groups: admins (zwei Vertrauensmodelle, ein Port)", async () => {
  // Ein Container im Netz kennt das Kundenstamm-Secret. Er darf sich damit NICHT zum Admin der
  // Console machen — die internen Routen werten Identitätsheader gar nicht aus, und die
  // Console-Routen verlangen das dritte Geheimnis.
  const r = await call("GET", "/api/console/nav", { headers: { ...AUTH, "X-Authentik-Groups": "admins" } });
  assert.equal(r.status, 401);
  // Und umgekehrt: die interne Route arbeitet ohne jeden Identitätsheader.
  const pull = await call("GET", "/api/internal/customers?since=0", { headers: require("@emha/stack-core/service-auth-testkit").headers("tickets", "customers") });
  assert.equal(pull.status, 200);
  assert.ok(pull.data.customers.length >= 1);
});

// --- nav ---------------------------------------------------------------------------------------
test("nav nennt Nutzer, Module mit Rechten und die Einstellungen", async () => {
  const r = await call("GET", "/api/console/nav", { headers: CONSOLE });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.isAdmin, true);
  const tickets = r.data.modules.find((m) => m.slug === "tickets");
  assert.equal(tickets.url, "https://tickets.beispiel.test");
  assert.equal(tickets.group, "service");
  assert.equal(tickets.allowed, true);
  assert.deepEqual(r.data.prefs.favorites, []);
  assert.equal(r.data.prefs.activeCustomer, null);

  const azubi = await call("GET", "/api/console/nav", { headers: AZUBI });
  assert.equal(azubi.data.user.isAdmin, false);
  assert.equal(azubi.data.modules.find((m) => m.slug === "doku").allowed, false);
  assert.equal(azubi.data.modules.find((m) => m.slug === "lookup").allowed, true);
});

// --- attention ---------------------------------------------------------------------------------
test("attention liest fremde Antworten misstrauisch und trennt degradiert von unbekannt", async () => {
  asked.length = 0;
  const r = await call("GET", "/api/console/attention", { headers: CONSOLE });
  assert.equal(r.status, 200);
  const item = r.data.items.find((i) => i.id === "tickets:42");
  assert.ok(item, "Eintrag bekommt den Modulpräfix");
  assert.equal(item.module, "tickets");
  assert.equal(item.severity, "critical");
  const zweiter = r.data.items.find((i) => i.id === "tickets:43");
  assert.equal(zweiter.severity, "info", "unbekannte severity fällt auf info zurück");
  assert.equal(zweiter.object.url, null, "javascript:-Link wird verworfen");
  // runbooks hat den Endpunkt nicht (404), status läuft in den Timeout.
  assert.deepEqual(r.data.degraded.find((d) => d.module === "runbooks"), { module: "runbooks", reason: "unavailable" });
  assert.deepEqual(r.data.degraded.find((d) => d.module === "status"), { module: "status", reason: "timeout" });
  assert.match(r.data.healthy.summary, /ohne Befund/);
});

test("Ein Nutzer ohne tool-doku bekommt keine doku-Einträge — doku wird gar nicht gefragt", async () => {
  asked.length = 0;
  const r = await call("GET", "/api/console/attention", { headers: AZUBI });
  assert.equal(r.status, 200);
  assert.ok(!asked.some((u) => u.includes("//doku:")), `doku wurde angefragt: ${asked.join(", ")}`);
  assert.ok(!r.data.items.some((i) => i.module === "doku"));
  assert.ok(!r.data.degraded.some((d) => d.module === "doku"), "kein Zugriff ist nicht dasselbe wie nicht erreichbar");
});

test("Ein kritischer Eintrag hinter 27 harmlosen überlebt die Kappung", async () => {
  // Sortiert wird vor dem Kappen — sonst verschwindet genau der Alarm, auf den es ankommt.
  const r = await call("GET", "/api/console/attention", { headers: CONSOLE });
  const ids = r.data.items.map((i) => i.id);
  assert.ok(ids.includes("tickets:42"), "kritischer Eintrag fehlt");
  assert.equal(r.data.items[0].severity, "critical", "Kritisches steht oben");
  // Und die Sortierung gilt über alle Module hinweg: erst critical, dann warning, dann info.
  const rang = { critical: 0, warning: 1, info: 2 };
  const folge = r.data.items.map((i) => rang[i.severity]);
  assert.deepEqual(folge, [...folge].sort((a, b) => a - b));
});

test("mine=1 filtert über den ANMELDENAMEN, nicht über den Anzeigenamen", async () => {
  // Der Vertrag trennt beides: `owner` ist der Anmeldename (oder null), `ownerName` die Anzeige.
  // Vorher verglich die Console den Anmeldenamen mit dem Anzeigenamen — „Meine Arbeit" war im
  // Betrieb immer leer.
  const alle = await call("GET", "/api/console/attention", { headers: CONSOLE });
  const mit = alle.data.items.find((i) => i.id === "tickets:42");
  assert.equal(mit.owner, "a.schmidt");
  assert.equal(mit.ownerName, "Anna Schmidt");
  const nurAnzeige = alle.data.items.find((i) => i.id === "tickets:43");
  assert.equal(nurAnzeige.owner, null, "ohne Anmeldenamen bleibt owner leer");
  assert.equal(nurAnzeige.ownerName, "Ben Keller");

  const r = await call("GET", "/api/console/attention?mine=1", { headers: CONSOLE });
  assert.ok(r.data.items.every((i) => i.owner === "a.schmidt"));
  assert.ok(r.data.items.some((i) => i.id === "tickets:42"));
  assert.ok(!r.data.items.some((i) => i.id === "tickets:43"), "ein Eintrag mit nur Anzeigenamen wird nicht geraten");
});

// A7-Audit (dashboard/app.js:297-300): das Dashboard fragte bisher "alles" und "meine Arbeit" mit
// zwei kompletten Anfragen pro Tab und Minute ab. includeMine liefert beides aus einem einzigen
// Aufruf zurück — der Fan-out an die Module läuft dadurch nur noch einmal statt zweimal.
test("includeMine=1 liefert 'alles' und 'meine Arbeit' aus einem einzigen Aufruf zurück", async () => {
  const r = await call("GET", "/api/console/attention?includeMine=1", { headers: CONSOLE });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.data.items), "items bleibt die volle Liste");
  assert.ok(r.data.items.some((i) => i.id === "tickets:43"), "includeMine filtert 'items' NICHT — anders als mine=1");
  assert.ok(Array.isArray(r.data.mine));
  assert.ok(r.data.mine.every((i) => i.owner === "a.schmidt"));
  assert.ok(r.data.mine.some((i) => i.id === "tickets:42"));
  assert.ok(!r.data.mine.some((i) => i.id === "tickets:43"));

  // Ganz ohne Identität (kein Anmeldename, keine E-Mail — theoretisch, falls Caddy beides einmal
  // nicht setzt) gibt es kein "mine" im Vertrag, statt eine leere, aber "verfügbare" Liste zu
  // zeigen. authUser() faellt sonst auf die E-Mail zurueck (siehe server.js:70).
  const ohneIdentitaet = { ...CONSOLE, "X-Authentik-Username": "", "X-Authentik-Email": "" };
  const leer = await call("GET", "/api/console/attention?includeMine=1", { headers: ohneIdentitaet });
  assert.equal(leer.data.mine, undefined);
});

test("includeMine=1 fächert nur einmal auf, nicht zweimal wie vorher mine=1 als zweite Anfrage", async () => {
  const mitGruppen = { ...CONSOLE, "X-Authentik-Groups": "admins|tool-zzz-includemine", "X-Authentik-Username": "z.includemine" };
  const ticketRufe = () => asked.filter((u) => u.includes("//tickets:") && u.includes("/attention")).length;
  asked.length = 0;
  await call("GET", "/api/console/attention?includeMine=1", { headers: mitGruppen });
  assert.equal(ticketRufe(), 1, "ein Aufruf mit includeMine loest genau einen Fan-out aus, nicht zwei");
});

test("Der Fan-out-Cache trennt nach Gruppen, weil der Aufrufer-Kontext mitgeschickt wird", async () => {
  const mitGruppen = (g) => ({ ...CONSOLE, "X-Authentik-Groups": g, "X-Authentik-Username": "c.cache" });
  const ticketRufe = () => asked.filter((u) => u.includes("//tickets:") && u.includes("/attention")).length;

  asked.length = 0;
  await call("GET", "/api/console/attention", { headers: mitGruppen("admins|tool-zzz-a") });
  assert.equal(ticketRufe(), 1);
  await call("GET", "/api/console/attention", { headers: mitGruppen("admins|tool-zzz-a") });
  assert.equal(ticketRufe(), 1, "gleiche Gruppen teilen sich den Eintrag");
  await call("GET", "/api/console/attention", { headers: mitGruppen("admins|tool-zzz-b") });
  assert.equal(ticketRufe(), 2, "andere Gruppen bekommen eine eigene Antwort");
});

test("Suche und Attention haben eine Mengenbegrenzung je Nutzer", async () => {
  const solo = { ...CONSOLE, "X-Authentik-Username": "v.vielklicker" };
  let letzte = null;
  for (let i = 0; i < 35; i++) {
    letzte = await call("GET", "/api/console/attention", { headers: solo });
    if (letzte.status === 429) break;
  }
  assert.equal(letzte.status, 429, "nach 30 Anfragen je Minute bremst die Console");
  assert.ok(Number(letzte.headers.get("retry-after")) > 0, "Retry-After fehlt");
  // Ein anderer Nutzer ist davon nicht betroffen.
  const andere = await call("GET", "/api/console/attention", { headers: { ...CONSOLE, "X-Authentik-Username": "u.unbeteiligt" } });
  assert.equal(andere.status, 200);
});

// Durchklick 2026-12-08 Nr. 26: jeder Dashboard-Start fragt /attention UND /deadlines. Teilten sich beide ein
// Kontingent von 30 je Minute, blieben nur 15 Starts je Minute — jetzt hat jede Route ihr eigenes.
test("attention und deadlines zählen getrennt (je 30 je Minute und Nutzer)", async () => {
  const solo = { ...CONSOLE, "X-Authentik-Username": "w.dashboardstart" };
  for (let i = 0; i < 30; i++) {
    const r = await call("GET", "/api/console/attention", { headers: solo });
    assert.equal(r.status, 200, `attention ${i + 1}`);
  }
  assert.equal((await call("GET", "/api/console/attention", { headers: solo })).status, 429, "attention: 31. Anfrage gebremst");
  for (let i = 0; i < 30; i++) {
    const r = await call("GET", "/api/console/deadlines", { headers: solo });
    assert.equal(r.status, 200, `deadlines ${i + 1} (eigenes Kontingent)`);
  }
  assert.equal((await call("GET", "/api/console/deadlines", { headers: solo })).status, 429, "deadlines: 31. Anfrage gebremst");
});

// --- search ------------------------------------------------------------------------------------
test("search liefert Gruppen in fester Reihenfolge, eigene Kunden zuerst", async () => {
  const r = await call("GET", "/api/console/search?q=Muster", { headers: CONSOLE });
  assert.equal(r.status, 200);
  const keys = r.data.groups.map((g) => g.key);
  assert.equal(keys[0], "customers");
  const kunde = r.data.groups[0].results[0];
  assert.equal(kunde.label, "Musterbau GmbH");
  assert.equal(kunde.url, `https://customers.beispiel.test/#/kunden/${kunde.customer.id}`);
  // Reihenfolge der Gruppen bleibt die des UX-Konzepts.
  const order = ["customers", "tickets", "devices", "docs", "runbooks", "knowledge", "monitors", "actions", "modules"];
  assert.deepEqual(keys, order.filter((k) => keys.includes(k)));
});

test("Treffer ohne brauchbaren Link fallen weg, Treffer eines fremden Moduls bekommen ihr Modul", async () => {
  const r = await call("GET", "/api/console/search?q=Drucker", { headers: CONSOLE });
  const tickets = r.data.groups.find((g) => g.key === "tickets");
  assert.equal(tickets.results.length, 1);
  assert.equal(tickets.results[0].module, "tickets");
});

test("Suche unter zwei Zeichen fragt keine App, zeigt aber Aktionen und Module", async () => {
  asked.length = 0;
  const r = await call("GET", "/api/console/search?q=a", { headers: CONSOLE });
  assert.equal(asked.length, 0);
  assert.ok(r.data.groups.some((g) => g.key === "modules"));
});

test("Ein Nutzer ohne tool-tickets sieht keine Ticket-Treffer und tickets wird nicht gefragt", async () => {
  // tickets steht auf `return True`, ist also für alle offen. Für den harten Fall wird doku
  // geprüft: es verlangt tool-doku.
  asked.length = 0;
  const r = await call("GET", "/api/console/search?q=Muster", { headers: AZUBI });
  assert.ok(!asked.some((u) => u.includes("//doku:")));
  assert.ok(!asked.some((u) => u.includes("//know:")));
  assert.ok(r.data.groups.every((g) => g.results.every((x) => x.module !== "doku")));
});

// --- quick -------------------------------------------------------------------------------------
test("quick liefert Kunde, Hauptkontakt und nur erlaubte Aktionen", async () => {
  const r = await call("GET", `/api/console/customers/${customerId}/quick`, { headers: CONSOLE });
  assert.equal(r.status, 200);
  assert.equal(r.data.customer.name, "Musterbau GmbH");
  assert.equal(r.data.primaryContact.email, "max@musterbau.example");
  const keys = r.data.actions.map((a) => a.key);
  assert.ok(keys.includes("ticket"));
  assert.ok(keys.includes("credentials"), "Admin darf Zugangsdaten sehen");
  assert.equal(r.data.actions.find((a) => a.key === "ticket").url, `https://tickets.beispiel.test/#/new?customer=${customerId}`);

  const azubi = await call("GET", `/api/console/customers/${customerId}/quick`, { headers: AZUBI });
  const azubiKeys = azubi.data.actions.map((a) => a.key);
  assert.ok(!azubiKeys.includes("credentials"));
  assert.ok(!azubiKeys.includes("devices"), "ohne tool-doku keine Geräte-Aktion");
  assert.ok(azubiKeys.includes("ticket"));
});

test("doku-no-secrets nimmt die Zugangsdaten-Aktion weg, auch mit tool-doku", async () => {
  const r = await call("GET", `/api/console/customers/${customerId}/quick`, {
    headers: { ...CONSOLE, "X-Authentik-Groups": "tool-doku|doku-no-secrets" },
  });
  const keys = r.data.actions.map((a) => a.key);
  assert.ok(keys.includes("devices"));
  assert.ok(!keys.includes("credentials"));
});

test("quick kennt keinen zusammengeführten oder unbekannten Kunden", async () => {
  const r = await call("GET", "/api/console/customers/gibt-es-nicht/quick", { headers: CONSOLE });
  assert.equal(r.status, 404);
});

// --- prefs -------------------------------------------------------------------------------------
test("prefs werden flach gemerged und je Nutzer gehalten", async () => {
  await call("PUT", "/api/console/prefs", { headers: CONSOLE, body: { favorites: ["tickets", "doku", "gibtsnicht"], startView: "attention" } });
  await call("PUT", "/api/console/prefs", { headers: CONSOLE, body: { startView: "kunden" } });
  const r = await call("GET", "/api/console/prefs", { headers: CONSOLE });
  assert.deepEqual(r.data.prefs.favorites, ["tickets", "doku"], "unbekannte Slugs fallen weg, Favoriten bleiben");
  assert.equal(r.data.prefs.startView, "kunden");

  const azubi = await call("GET", "/api/console/prefs", { headers: AZUBI });
  assert.deepEqual(azubi.data.prefs.favorites, [], "Einstellungen sind je Nutzer");
});

test("recent merkt Kunden und Module, aber kein Modul ohne Recht", async () => {
  await call("POST", "/api/console/recent", { headers: CONSOLE, body: { customer: { id: customerId, name: "Musterbau GmbH", number: "K-1001" } } });
  await call("POST", "/api/console/recent", { headers: CONSOLE, body: { module: "tickets" } });
  const r = await call("GET", "/api/console/prefs", { headers: CONSOLE });
  assert.equal(r.data.prefs.recentCustomers[0].id, customerId);
  assert.deepEqual(r.data.prefs.recentModules, ["tickets"]);

  const verboten = await call("POST", "/api/console/recent", { headers: AZUBI, body: { module: "doku" } });
  assert.equal(verboten.status, 400);
  assert.match(verboten.data.error, /Kein Zugriff/);
});

test("Der aktive Kunde liegt serverseitig in den Prefs, nicht in einem Cookie", async () => {
  const r = await call("PUT", "/api/console/prefs", { headers: CONSOLE, body: { activeCustomer: { id: customerId, name: "Musterbau GmbH", number: "K-1001" } } });
  assert.equal(r.data.prefs.activeCustomer.id, customerId);
  const nav = await call("GET", "/api/console/nav", { headers: CONSOLE });
  assert.equal(nav.data.prefs.activeCustomer.id, customerId);
  assert.ok(!(nav.headers.get("set-cookie") || "").includes("stack_customer"));
});

test("INVARIANTE: der aktive Kunde ist niemals Autorisierungsquelle", async () => {
  // Der Azubi setzt denselben aktiven Kunden. Das ändert NICHTS an seinen Rechten: doku bleibt
  // unsichtbar, die Zugangsdaten-Aktion bleibt weg, und die Anfrage für einen anderen Kunden
  // liefert genau diesen anderen Kunden — der Pfadparameter entscheidet, nicht der Zustand.
  await call("PUT", "/api/console/prefs", { headers: AZUBI, body: { activeCustomer: { id: customerId, name: "Musterbau GmbH" } } });
  const nav = await call("GET", "/api/console/nav", { headers: AZUBI });
  assert.equal(nav.data.modules.find((m) => m.slug === "doku").allowed, false);

  const zweiter = await call("POST", "/api/customers", { body: { name: "Zweitkunde AG" } });
  const quick = await call("GET", `/api/console/customers/${zweiter.data.customer.id}/quick`, { headers: AZUBI });
  assert.equal(quick.data.customer.id, zweiter.data.customer.id);
  assert.ok(!quick.data.actions.some((a) => a.key === "credentials"));
});

test("Die Kundensuche behandelt %, _ und \\ als Zeichen, nicht als Platzhalter", async () => {
  // Sonst liefert die Eingabe „%" in der Befehlspalette die gesamte Kundenliste.
  const r = await call("GET", "/api/console/search?q=%25", { headers: CONSOLE });
  const kunden = r.data.groups.find((g) => g.key === "customers");
  assert.equal(kunden, undefined, "ein Prozentzeichen ist kein Treffer");
  const unterstrich = await call("GET", "/api/console/search?q=M_sterbau", { headers: CONSOLE });
  assert.equal(unterstrich.data.groups.find((g) => g.key === "customers"), undefined, "_ trifft nicht jedes Zeichen");
  // Die normale Suche funktioniert weiterhin.
  const normal = await call("GET", "/api/console/search?q=Musterbau", { headers: CONSOLE });
  assert.ok(normal.data.groups.find((g) => g.key === "customers").results.length >= 1);
});

test("Die Kundenakte fragt nur Module, die der Nutzer sehen darf", async () => {
  // Derselbe Rechtefilter wie in der Console: sonst bekäme ein Nutzer ohne tool-doku über die
  // Kundenakte genau die Zusammenfassungen, die ihm die Console verweigert.
  asked.length = 0;
  const admin = await call("GET", `/api/customers/${customerId}/cockpit`);
  assert.equal(admin.status, 200);
  assert.ok(asked.some((u) => u.includes("//doku:")), "der Admin bekommt doku gefragt");

  asked.length = 0;
  const azubi = await call("GET", `/api/customers/${customerId}/cockpit`, { headers: AZUBI });
  assert.equal(azubi.status, 200);
  assert.ok(!asked.some((u) => u.includes("//doku:")), `doku wurde trotzdem angefragt: ${asked.join(", ")}`);
  assert.ok(!asked.some((u) => u.includes("//know:")));
  assert.ok(!azubi.data.apps.some((a) => a.slug === "doku"), "und taucht auch nicht als Kachel auf");
  assert.ok(azubi.data.apps.some((a) => a.slug === "tickets"), "offene Module bleiben");
});

test("Die Kundenakte cacht je Modul und Kunde und hat eine Bremse", async () => {
  const leise = { ...AUTH, "X-Authentik-Username": "k.klicker" };
  // Eigener Kunde: der Cache-Schlüssel enthält den Kunden, ein bereits geladener wäre warm.
  const frisch = (await call("POST", "/api/customers", { body: { name: "Cache Test GmbH" } })).data.customer.id;
  asked.length = 0;
  await call("GET", `/api/customers/${frisch}/cockpit`, { headers: leise });
  const ersterLauf = asked.filter((u) => u.includes("/summary")).length;
  assert.ok(ersterLauf > 0, "erster Aufruf fragt die Module");
  await call("GET", `/api/customers/${frisch}/cockpit`, { headers: leise });
  assert.equal(asked.filter((u) => u.includes("/summary")).length, ersterLauf, "zweiter Aufruf kommt aus dem Cache");

  let letzte = null;
  for (let i = 0; i < 40; i++) {
    letzte = await call("GET", `/api/customers/${frisch}/cockpit`, { headers: leise });
    if (letzte.status === 429) break;
  }
  assert.equal(letzte.status, 429, "eine Schleife auf die Kundenakte wird gebremst");
  assert.ok(Number(letzte.headers.get("retry-after")) > 0);
});

test("Unbekannte Console-Pfade antworten mit JSON-404, nicht mit der Oberfläche", async () => {
  const r = await call("GET", "/api/console/gibtsnicht", { headers: CONSOLE });
  assert.equal(r.status, 404);
  assert.equal(r.data.error, "Nicht gefunden");
});

test("Fan-out: Aufrufer mit Zeichen außerhalb Latin-1 kommt beim Modul an (UTF-8 als Latin-1 verpackt)", async () => {
  const { callModule } = require("../lib/console/fanout");
  let sent = null;
  // Wie undici: Header-Werte über U+00FF sind ein Fehler.
  const strictFetch = async (url, opts) => {
    for (const v of Object.values(opts.headers)) if (/[^\u0000-ÿ]/.test(v)) throw new TypeError("invalid header value");
    sent = opts.headers;
    return { ok: true, status: 200, json: async () => ({ items: [] }) };
  };
  const r = await callModule("tickets", "/api/internal/attention", { secret: "s", actor: "łukasz.wójcik", groups: ["tool-tickets", "Büro"], fetchImpl: strictFetch });
  assert.equal(r.ok, true);
  const decode = (v) => Buffer.from(v, "latin1").toString("utf8");
  assert.equal(decode(sent["X-Console-Actor"]), "łukasz.wójcik");
  assert.equal(decode(sent["X-Console-Groups"]), "tool-tickets|Büro");
});

// --- my-tickets (Startseite „Meine Tickets") ---------------------------------------------------
test("my-tickets reicht Aufrufer und Kunde an tickets durch und liefert nur die zwei Zahlen", async () => {
  const me = { ...CONSOLE, "X-Authentik-Username": "m.meier" };
  asked.length = 0;
  const r = await call("GET", "/api/console/my-tickets", { headers: me });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { assigned: 4, groups: 7, hasGroups: true, canCreate: true });
  const scoped = await call("GET", `/api/console/my-tickets?customer=${customerId}`, { headers: me });
  assert.deepEqual(scoped.data, { assigned: 4, groups: 1, hasGroups: true, canCreate: true });
  assert.ok(asked.some((u) => u.includes("//tickets:") && u.includes(`/api/internal/my-tickets?customer=${customerId}`)));
});

test("my-tickets: eine Antwort ohne gültige Zahlen ist 502, keine falsche Null", async () => {
  const kaputt = await call("GET", "/api/console/my-tickets", { headers: { ...CONSOLE, "X-Authentik-Username": "k.kaputt" } });
  assert.equal(kaputt.status, 502);
});

// Durchklick-Rest 2026-09-30 (w0d, F1): „Dokumentation“ und „Zugangsdaten“ im Kundenkontext-Menü landen
// beim Kunden (doku-Kontextrouten /kunde und /zugangsdaten), nicht in der Kundenliste.
test("quick: Dokumentation und Zugangsdaten führen direkt zum Kunden in doku", async () => {
  const r = await call("GET", `/api/console/customers/${customerId}/quick`, { headers: CONSOLE });
  const url = (key) => r.data.actions.find((a) => a.key === key).url;
  assert.equal(url("doku"), `https://doku.beispiel.test/?customer=${customerId}#/kunde`);
  assert.equal(url("credentials"), `https://doku.beispiel.test/?customer=${customerId}#/zugangsdaten`);
});
