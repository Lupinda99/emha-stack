"use strict";
// Anzeigenamen der Apps für Texte vom Server (Meldungen, Mails, Einrichtungsschritte, Protokoll):
// „Vertrag in Service Desk anlegen“ statt „Vertrag in tickets anlegen“ (Design-Audit TX-07).
//   const { appName } = require("@emha/stack-core/app-names");
//   `Noch kein Monitor in ${appName("status")}`   → „Noch kein Monitor in Monitoring“
//
// Die Namen gehören zu APP_NAMES in shared/links.js (Browser: stack.appName(slug)). Der Server kann
// shared/ nicht lesen (die Images bekommen nur packages/stack-core), deshalb steht die Liste hier als
// Abbild; scripts/test/app-names.test.js prüft in jeder CI, dass beide Listen gleich sind. Neue App
// oder neuer Name: in shared/links.js UND hier eintragen.
const APP_NAMES = Object.freeze({
  dashboard: "Übersicht",
  customers: "Kunden",
  tickets: "Service Desk",
  doku: "Dokumentation",
  runbooks: "Runbooks",
  know: "Wissen",
  emergency: "Notfallhandbuch",
  status: "Monitoring",
  lookup: "Netzwerkanalyse",
  pass: "Passwörter",
  share: "Dateiversand",
  speak: "Ansagen",
  convert: "Umwandeln",
  labels: "Etiketten",
  go: "Kampagnen",
  sites: "Websites",
  portal: "Kundenportal",
  profile: "Mein Profil",
  settings: "Einstellungen",
});

/** Anzeigename einer App; unbekannte Kürzel kommen unverändert zurück (wie stack.appName im Browser). */
function appName(slug) {
  return Object.prototype.hasOwnProperty.call(APP_NAMES, slug) ? APP_NAMES[slug] : String(slug == null ? "" : slug);
}

module.exports = { APP_NAMES, appName };
