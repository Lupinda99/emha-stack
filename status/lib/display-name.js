"use strict";
// Anzeigename eines festen Stack-Monitors (kind = 'internal'). In der Datenbank steht das Kürzel des
// Dienstes („dashboard", „know", „customers (Kundenstamm)"); angezeigt wird der Name der App, wie ihn
// die Oberfläche überall nennt („Übersicht", „Wissen", „Kunden (Kundenstamm)"). Die Zeile in der
// Datenbank bleibt unverändert (der Schlüssel der Prüfung ist `target`), nur die Ausgabe wird übersetzt.
// Der erste Wortteil ersetzt sich nur, wenn er ein bekanntes App-Kürzel ist; „auth (Login-UI)",
// „shared (Design-Tokens)" bleiben, wie sie sind.
const { APP_NAMES, appName } = require("@emha/stack-core/app-names");

function monitorDisplayName(kind, name) {
  if (kind !== "internal" || typeof name !== "string") return name;
  const m = /^([a-z]+)(?=$|\s)/.exec(name);
  if (!m || !Object.prototype.hasOwnProperty.call(APP_NAMES, m[1])) return name;
  return appName(m[1]) + name.slice(m[1].length);
}

module.exports = { monitorDisplayName };
