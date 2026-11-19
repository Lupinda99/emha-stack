#!/usr/bin/env node
// Demo-Daten für settings: nur fiktive Unternehmensdaten und die Benachrichtigungs-Einstellungen
// der beiden Demo-Mitarbeiter a.schmidt/b.keller (dieselben Benutzernamen wie tickets/seed-demo.js
// und settings/lib/authentik/fake.js). Legt KEINE echten Geheimnisse an (kein Konnektor, keine
// Passwörter) und ändert nichts, was schon gepflegt ist. Einzige Ausnahme: ein ABGESCHALTETER
// Demo-Chat-Kanal mit einer Fantasie-Adresse (verschlüsselt wie jeder Kanal) — es geht nie etwas hinaus.
//
//   node seed-demo.js            Firmendaten + Benachrichtigungen anlegen, falls noch nicht da
//   node seed-demo.js --m365     zusätzlich Microsoft-365-Demo: Demo-Modus an und Demo-Tenants für
//                                bis zu drei Kunden ohne Tenant (braucht den Kundenstamm)
//   node seed-demo.js --protokoll  zusätzlich das zentrale Protokoll sofort einmal aus allen Apps
//                                abholen (deren Demo-Daten) und den Tagesanker setzen — statt bis zu
//                                einer Minute auf den Sammler zu warten. Erfindet keine Einträge.
//   node seed-demo.js --dry-run  nur anzeigen, was passieren würde
//   node seed-demo.js --help
//
// Idempotent: ein zweiter Lauf erkennt die vorhandenen Firmendaten, Tenants bzw. schon eigens
// gewählten Benachrichtigungen und tut nichts.
"use strict";

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(
    [
      "settings/seed-demo.js — fiktive Unternehmensdaten für Vorführungen",
      "",
      "Setzt außerdem abwechslungsreiche Benachrichtigungs-Einstellungen für a.schmidt (mehr Mail",
      "bei Alarmen) und b.keller (weniger Mail, verlässt sich auf den Posteingang) über die",
      "vorhandene Validierung (lib/notify.js#validatePrefChanges/#setPrefs) -- nur wenn für die",
      "betroffenen Ereignisse noch keine eigene Wahl gespeichert ist.",
      "",
      "  --m365      zusätzlich Microsoft-365-Demo (Demo-Modus, Demo-Tenants für bis zu drei Kunden)",
      "  --protokoll zusätzlich das zentrale Protokoll einmal aus allen Apps abholen (keine erfundenen Einträge)",
      "  --dry-run   nichts schreiben, nur berichten",
      "  --help      diese Hilfe",
      "",
      "Legt außerdem einen abgeschalteten Demo-Chat-Kanal an (Fantasie-Adresse, verschlüsselt; nur wenn",
      "es noch keinen Chat-Kanal gibt und SETTINGS_ENCRYPTION_KEY gesetzt ist) — damit der Reiter",
      "„Chat-Kanäle“ in der Vorführung etwas zeigt, ohne dass je etwas hinausgeht.",
      "",
      "Schreibt in SETTINGS_DATA_DIR (Vorgabe /data). Keine echten Geheimnisse, kein Mail-Konnektor.",
    ].join("\n")
  );
  process.exit(0);
}
const dryRun = args.includes("--dry-run");
const withM365 = args.includes("--m365");
const withProtokoll = args.includes("--protokoll");

const { getDb, kvGet } = require("./lib/db");
const { validateCompany, defaultHours } = require("./lib/validate");
const { saveCompany } = require("./lib/company");
const notify = require("./lib/notify");
const { createDirectory } = require("./lib/directory");

// Review-Befund M1: der Benutzername allein (a.schmidt/b.keller) beweist nicht, dass es wirklich
// das Demo-Konto ist -- ein echter, gleichnamiger Mitarbeiter (Vor-/Nachname-Schema) koennte
// denselben Benutzernamen in Authentik bekommen haben. Vor dem Schreiben wird deshalb über
// lib/directory.js (derselbe Adapter wie fuer /api/internal/notify) bestätigt, dass die E-Mail zu
// einer der bekannten Platzhalter-Domains gehört (RFC 2606: .invalid/.example/.test bzw.
// example.com/net/org -- genau das Muster aus der Authentik-Attrappe lib/authentik/fake.js,
// "a.schmidt@example.invalid"). Fehlt die Bestätigung (Verzeichnis nicht erreichbar, Konto
// unbekannt, echte Domain), wird NICHTS geschrieben, nur ein Hinweis ausgegeben.
function isDemoEmailDomain(email) {
  const domain = String(email || "").split("@")[1] || "";
  return /\.(invalid|example|test)$/i.test(domain) || /^example\.(com|net|org)$/i.test(domain);
}

// Zwei Demo-Mitarbeiter (dieselben wie in tickets/seed-demo.js), bewusst gegensaetzlich gewaehlt
// ("abwechslungsreich"): a.schmidt will bei Alarmen zusaetzlich Mail (beide Ereignisse stehen im
// Katalog serienmaessig auf mail:false/true je Ereignis -- hier eine eigene, ueber die Vorgabe
// hinausgehende Wahl), b.keller schaltet zwei sonst per Vorgabe aktive Mail-Ereignisse ab und
// verlaesst sich auf den Posteingang (in-app bleibt fuer beide Ereignisse an, siehe lib/events.js).
const DEMO_NOTIFICATIONS = [
  {
    username: "a.schmidt",
    label: "mehr Mail bei Alarmen",
    changes: { "status.recovered": true, "runbooks.run_due": true },
  },
  {
    username: "b.keller",
    label: "weniger Mail (Ruhe -- verlaesst sich auf den Posteingang)",
    changes: { "status.outage": false, "doku.rmm_alert": false },
  },
];

const DEMO = {
  name: "Musterhaus IT GmbH",
  street: "Beispielweg 12",
  zip: "89073",
  city: "Ulm",
  country: "Deutschland",
  phone: "+49 731 000000",
  email: "service@musterhaus-it.example",
  website: "https://www.musterhaus-it.example",
  vatId: "DE000000000",
  hours: { ...defaultHours(), fri: { closed: false, from: "08:00", to: "15:00" } },
  senderName: "Musterhaus IT Service",
  signature: "Musterhaus IT GmbH\nBeispielweg 12, 89073 Ulm\nTelefon +49 731 000000",
};

function seedCompany(db) {
  const existing = kvGet(db, "company", null);
  if (existing && existing.name) {
    console.log(`Firmendaten vorhanden („${existing.name}“) — nichts zu tun.`);
    return 0;
  }
  const v = validateCompany(DEMO);
  if (v.errors) {
    console.error("Demo-Daten ungültig:", v.errors);
    return 1;
  }
  if (dryRun) {
    console.log(`[dry-run] würde Firmendaten „${v.value.name}“ anlegen.`);
    return 0;
  }
  saveCompany(db, v.value, "seed-demo");
  console.log(`Firmendaten „${v.value.name}“ angelegt.`);
  return 0;
}

// Idempotent ueber "hat der Nutzer fuer EINES der Demo-Ereignisse schon eine eigene Wahl?" --
// dann nichts anfassen (koennte eine echte, von Hand getroffene Wahl sein), auch wenn nur eines
// der beiden Ereignisse betroffen ist. Nutzt dieselbe Validierung/denselben Schreibweg wie die
// echte Route (server.js: notify.validatePrefChanges(req.body, { allowNull: true }) gefolgt von
// notify.setPrefs()).
async function seedNotifications(db) {
  const directory = createDirectory();
  let done = 0;
  let skipped = 0;
  for (const def of DEMO_NOTIFICATIONS) {
    const existing = notify.prefsOf(db, def.username, "mail");
    if (Object.keys(def.changes).some((event) => event in existing)) {
      console.log(`Benachrichtigungen „${def.username}“: mindestens ein Demo-Ereignis hat schon eine eigene Wahl -- nichts geändert.`);
      skipped++;
      continue;
    }
    // Review-Befund M1: erst bestätigen, dass es wirklich das Demo-Konto ist, dann schreiben.
    const dirUser = await directory.user(def.username);
    if (!dirUser || !isDemoEmailDomain(dirUser.email)) {
      console.log(`Benachrichtigungen „${def.username}“: in Authentik kein erkennbares Demo-Konto (unbekannt, nicht erreichbar oder echte E-Mail-Domain) — echtes Konto bleibt unangetastet.`);
      skipped++;
      continue;
    }
    const v = notify.validatePrefChanges(def.changes, { allowNull: true });
    if (v.errors) {
      console.error(`Benachrichtigungen: Demo-Daten für ${def.username} ungültig:`, v.errors);
      return 1;
    }
    const summary = Object.entries(def.changes).map(([event, val]) => `${event}=${val ? "an" : "aus"}`).join(", ");
    if (dryRun) {
      console.log(`[dry-run] würde Benachrichtigungen für „${def.username}“ setzen (${def.label}): ${summary}.`);
      done++;
      continue;
    }
    notify.setPrefs(db, def.username, v.value);
    console.log(`Benachrichtigungen für „${def.username}“ gesetzt (${def.label}): ${summary}.`);
    done++;
  }
  console.log(`Benachrichtigungen: ${done} Nutzer gesetzt, ${skipped} übersprungen (schon eigene Wahl).`);
  return 0;
}

// Chat-Kanal-Demo (P14): ein Kanal, abgeschaltet, Fantasie-Adresse. Nur wenn noch kein Kanal existiert
// (nie neben echten Kanälen) und nur mit Schlüssel — die Adresse wird wie jede andere verschlüsselt.
const DEMO_CHAT = {
  name: "Demo: Alarme in Slack (nicht aktiv)",
  kind: "slack",
  url: "https://chat.beispiel.example/hooks/demo-nicht-aktiv",
  events: ["tickets.sla_breached", "status.outage", "doku.rmm_alert"],
  customers: [],
};

function seedChat(db) {
  const C = require("./lib/chat");
  const secrets = require("./lib/secrets");
  if (db.prepare("SELECT 1 FROM chat_channels LIMIT 1").get()) {
    console.log("Chat-Kanäle vorhanden — nichts zu tun.");
    return 0;
  }
  if (!secrets.keyAvailable()) {
    console.log("Demo-Chat-Kanal übersprungen: SETTINGS_ENCRYPTION_KEY fehlt (die Adresse wird verschlüsselt gespeichert).");
    return 0;
  }
  const v = C.validateChannel(DEMO_CHAT);
  if (v.errors) {
    console.error("Demo-Chat-Kanal ungültig:", v.errors);
    return 1;
  }
  if (dryRun) {
    console.log(`[dry-run] würde einen Demo-Chat-Kanal „${v.value.name}“ anlegen (abgeschaltet).`);
    return 0;
  }
  const chat = C.createChat({ db });
  const channel = chat.create(v.value, "seed-demo");
  chat.setActive(channel.id, false);
  console.log(`Demo-Chat-Kanal angelegt: „${channel.name}“ (abgeschaltet, Fantasie-Adresse).`);
  return 0;
}

// Microsoft-365-Demo: nur Kunden ohne Tenant, höchstens drei, nie ein echter Tenant überschrieben.
async function seedM365(db) {
  const store = require("./lib/m365/store");
  const { createCustomersClient } = require("./lib/customers");
  store.ensureSchema(db);
  const have = store.listTenants(db);
  if (have.length >= 3) {
    console.log(`Microsoft 365: ${have.length} Tenants vorhanden — nichts zu tun.`);
    return 0;
  }
  const r = await createCustomersClient().list();
  if (r.status !== 200) {
    console.error(`Microsoft 365: Kundenstamm nicht erreichbar (${(r.data && r.data.error) || r.status}) — übersprungen.`);
    return 1;
  }
  // Nie Demo neben echten Tenants (Sicherheitsreview 2026-09-26).
  if (have.some((t) => t.tenantId && !t.demo)) {
    console.log("Microsoft 365: echte Tenants verbunden — Demo-Modus bleibt aus.");
    return 0;
  }
  const taken = new Set(have.map((t) => t.customerCentralId));
  const free = (r.data.customers || []).filter((c) => c && c.id && !c.deletedAt && !c.mergedInto && !taken.has(c.id)).slice(0, 3 - have.length);
  if (dryRun) {
    console.log(`[dry-run] würde den Demo-Modus einschalten und Demo-Tenants anlegen für: ${free.map((c) => c.name).join(", ") || "(keinen Kunden)"}.`);
    return 0;
  }
  store.setDemoSwitch(db, true, "seed-demo");
  for (const c of free) store.linkDemoTenant(db, { centralId: c.id, customerName: c.name, actor: "seed-demo" });
  console.log(`Microsoft 365: Demo-Modus an, ${free.length} Demo-Tenant(s) angelegt${free.length ? `: ${free.map((c) => c.name).join(", ")}` : ""}.`);
  return 0;
}

// Zentrales Protokoll (P12): kein eigener Demo-Bestand — die Kette soll nur echte Kopien der
// App-Protokolle enthalten. Stattdessen einmal abholen (Dedupe macht es idempotent).
async function seedProtokoll(db) {
  const { createCollector, DEFAULT_SOURCES } = require("./lib/audit-collector");
  const ready = DEFAULT_SOURCES.filter((s) => require("@emha/stack-core/service-auth").canCall(s.app));
  if (dryRun) {
    console.log(`[dry-run] Zentrales Protokoll: würde aus ${ready.length} von ${DEFAULT_SOURCES.length} Apps abholen (${ready.map((s) => s.app).join(", ") || "keine — Dienst-Schlüssel fehlen"}) und den Tagesanker setzen.`);
    return 0;
  }
  const result = await createCollector({ db }).runOnce();
  const lines = Object.entries(result).map(([app, r]) => `${app}: ${r.imported} neu${r.skipped ? `, ${r.skipped} schon da` : ""}${r.error ? ` (${r.error})` : ""}`);
  console.log(`Zentrales Protokoll abgeholt — ${lines.join("; ")}.`);
  return 0;
}

(async () => {
  const db = getDb();
  let code = seedCompany(db);
  code = (await seedNotifications(db)) || code;
  code = seedChat(db) || code;
  if (withM365) code = (await seedM365(db)) || code;
  if (withProtokoll) code = (await seedProtokoll(db)) || code;
  process.exit(code);
})().catch((err) => {
  console.error("seed-demo:", err.message);
  process.exit(1);
});
