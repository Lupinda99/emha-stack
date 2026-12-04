#!/usr/bin/env node
"use strict";

// Demo-Seed für portal: mintet einen echten, einmal gültigen Anmeldelink für einen vorhandenen
// Demo-Kontakt aus customers/seed-demo.js -- ohne eine E-Mail zu verschicken, damit sich das
// Kundenportal ohne echtes Postfach vorführen lässt.
//
// Baut NICHTS Neues, ändert NICHTS am Anmeldepfad: nutzt nur zwei bereits vorhandene, produktiv
// genutzte Wege genau so, wie die Anwendung selbst sie benutzt:
//   1. POST /api/internal/portal/login-candidates in customers (lib/customers-client.js,
//      derselbe Aufruf wie bei der Selbstanmeldung) -- liefert nur Kontakte mit Portalzugang.
//   2. lib/invite.js#mintInviteToken() (dieselbe Funktion, die "Einladung senden" in der
//      Kundenakte über POST /api/internal/contacts/:id/invite-link aufruft und die
//      portal/test/portal.test.js schon abdeckt) -- erzeugt einen normalen, UNGEBUNDENEN
//      Anmelde-Token (browser_hash/code_hash NULL). redeem.js unterstützt diese Form seit jeher
//      (browserMatches(): eine Zeile ohne browser_hash gilt in jedem Browser) -- kein neuer
//      Code-Pfad, kein Sonderfall fürs Demo.
//
// KEIN 6-stelliger Login-Code: der ist in diesem Stack an eine Browser-Nonce gebunden
// (__Host-portal_ln-Cookie, siehe lib/redeem.js#consumeByCode), die erst entsteht, wenn ein
// echter Browser POST /api/login aufruft. Ein Skript kann diese Bindung nicht vortäuschen, ohne
// entweder den Auth-Pfad zu ändern (verboten) oder eine Browser-Bindung zu behaupten, die kein
// echter Browser hält -- deshalb der Link, exakt das, was "Einladung senden" auch liefert.
//
// Voraussetzung (liegt in customers, nicht in diesem Paket): mindestens einer der drei
// Demo-Kontakte braucht dort schon Portalzugang ("eigene" oder "alle Tickets") -- ein einmaliger
// Klick in der Kundenakte, kein Code. Ohne das meldet dieses Skript das und tut sonst nichts.
//
// "Idempotent" heißt hier: höchstens EIN offener Anmeldelink je Kontakt -- ein erneuter Lauf
// entwertet den vorherigen (dieselbe Regel wie login-flow.js: "nur der jüngste gilt") und mintet
// genau einen neuen. Kein Datenbestand, der sich wie bei den anderen Seeds anhäufen könnte.
//
// Aufruf im Container: `node seed-demo.js` (der Server-Prozess muss NICHT laufen -- das Skript
// schreibt direkt in dieselbe SQLite-Datei wie server.js, über dieselbe lib/db.js).

const HELP = `Demo-Seed für portal

Mintet einen echten, einmal gültigen Anmeldelink (15 Minuten) für den ersten Demo-Kontakt aus
customers/seed-demo.js, der dort bereits Portalzugang hat (Petra Musterfrau/Musterbau GmbH,
Dr. Clara Beispiel/Zahnarztpraxis Dr. Beispiel oder Max Muster/Kanzlei Muster & Partner) und
gibt ihn auf der Konsole aus -- es wird keine E-Mail verschickt. Kein 6-stelliger Code (siehe
Kommentar im Skript: der ist an eine Browser-Sitzung gebunden, die ein Skript nicht vortäuschen
kann, ohne den Anmeldepfad zu ändern).

Voraussetzung: einer der Demo-Kontakte hat in customers schon Portalzugang gesetzt (einmaliger
Klick in der Kundenakte, außerhalb dieses Pakets) -- sonst meldet das Skript das.

Bereiche Status, Dateien und Geräte (P9): bei Musterbau GmbH schaltet customers/seed-demo.js alle drei
ein, status/seed-demo.js zeigt zwei Monitore, share/seed-demo.js eine Freigabe und die Geräte kommen aus
dem Demo-Bestand von doku (seed-demo.js, seed-demo-rmm.js) -- das Portal selbst speichert dafür nichts.

Aufruf:
  node seed-demo.js [--dry-run] [--help]

  --dry-run   zeigt nur, welcher Demo-Kontakt genommen würde, ohne einen Token zu erzeugen
  --help, -h  diese Hilfe anzeigen

Umgebung (wie bei server.js): PORTAL_DATA_DIR, CUSTOMERS_URL, SERVICE_KEY_PORTAL/SERVICE_PUBKEYS, DOMAIN,
PUBLIC_BASE_URL.
`;

// Reihenfolge = Reihenfolge in customers/seed-demo.js; der erste mit Portalzugang gewinnt.
const DEMO_CANDIDATES = [
  { email: "it@musterbau.example", label: "Petra Musterfrau (Musterbau GmbH)" },
  { email: "praxis@dr-beispiel.example", label: "Dr. Clara Beispiel (Zahnarztpraxis Dr. Beispiel)" },
  { email: "kanzlei@muster-partner.example", label: "Max Muster (Kanzlei Muster & Partner)" },
];

const NO_CANDIDATE_MESSAGE = `Kein Demo-Kontakt mit Portalzugang gefunden.

Portalzugang setzen ist Sache von customers (nicht Teil dieses Pakets): in der Kundenakte eines
der drei Demo-Kontakte
  - Petra Musterfrau (Musterbau GmbH)
  - Dr. Clara Beispiel (Zahnarztpraxis Dr. Beispiel)
  - Max Muster (Kanzlei Muster & Partner)
"Portalzugang" auf "eigene Tickets" oder "alle Tickets" setzen (und das Kundenportal für den
Kunden aktivieren, falls noch nicht geschehen), dann dieses Skript erneut laufen lassen.`;

async function findDemoContact(customersClient) {
  for (const c of DEMO_CANDIDATES) {
    const candidates = await customersClient.loginCandidates(c.email);
    if (candidates.length) return { ...candidates[0], label: c.label, email: c.email };
  }
  return null;
}

function publicBaseUrl() {
  const domain = process.env.DOMAIN || "localhost";
  return String(process.env.PUBLIC_BASE_URL || `https://portal.${domain}`).replace(/\/+$/, "");
}

async function run() {
  // Erst hier geladen (wie doku/seed-demo.js): --dry-run/--help brauchen weder node_modules
  // noch eine erreichbare customers-Instanz.
  const { getDb } = require("./lib/db");
  const { mintInviteToken } = require("./lib/invite");
  const customersClient = require("./lib/customers-client");

  const contact = await findDemoContact(customersClient);
  if (!contact) {
    console.log(NO_CANDIDATE_MESSAGE);
    return 1;
  }

  const live = await customersClient.liveContact(contact.contactId);
  if (!live.ok || !live.contact) {
    console.error(`Kontakt "${contact.label}" wurde gefunden, ließ sich aber nicht bestätigen (customers gerade nicht erreichbar?). Bitte gleich noch einmal versuchen.`);
    return 1;
  }

  const db = getDb();
  const { token, expiresAt } = mintInviteToken(db, {
    contactId: contact.contactId,
    customerId: contact.customerId,
    emailHash: live.contact.emailHash,
  });
  const link = `${publicBaseUrl()}/anmelden#t=${token}`;

  console.log(`Anmeldelink für ${contact.label}:`);
  console.log(`  ${link}`);
  console.log(`  einmalig einlösbar, gültig bis ${new Date(expiresAt).toISOString()}`);
  console.log("");
  console.log("Ein vorheriger, noch offener Link dieses Kontakts wurde dabei entwertet (nur der jüngste gilt).");
  return 0;
}

async function dryRun() {
  const customersClient = require("./lib/customers-client");
  const contact = await findDemoContact(customersClient);
  if (!contact) {
    console.log("(--dry-run) " + NO_CANDIDATE_MESSAGE);
    return 1;
  }
  console.log(`(--dry-run) würde einen Anmeldelink mint für: ${contact.label} <${contact.email}> — es wird nichts geschrieben.`);
  return 0;
}

async function main(argv) {
  const args = argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return 0;
  }
  if (args.includes("--dry-run")) {
    return dryRun();
  }
  const unknown = args.filter((a) => a.startsWith("-"));
  if (unknown.length > 0) {
    console.error(`Unbekannte Option: ${unknown.join(", ")}\n`);
    process.stdout.write(HELP);
    return 2;
  }
  return run();
}

if (require.main === module) {
  main(process.argv)
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error("Seed fehlgeschlagen:", err.message);
      process.exitCode = 1;
    });
}

module.exports = { DEMO_CANDIDATES, findDemoContact, publicBaseUrl, HELP, main };
