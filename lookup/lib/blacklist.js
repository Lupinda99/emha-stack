// Auswertung einer DNSBL-Abfrage (<umgedrehte IP>.<Zone>, A-Record) für den Blacklist-Reiter und
// den Gesamt-Check. Gleiche Regeln wie status/lib/checkers/blacklist.js:
//   - 127.255.255.252–255 ist eine ABGELEHNTE Abfrage (Spamhaus & Co. über öffentliche oder
//     überlastete Resolver), keine Listung — vorher erschien das hier als „Gelistet“.
//   - Antworten außerhalb 127/8 kommen von Wildcard-DNS bzw. umgebogenem NXDOMAIN: keine Listung.
//   - NXDOMAIN/NODATA = nicht gelistet; jeder andere Fehler (Zeitüberschreitung, SERVFAIL) ist
//     „nicht prüfbar“ statt stillschweigend „sauber“.
"use strict";
const net = require("net");

const NOT_LISTED_CODES = new Set(["ENOTFOUND", "ENODATA"]);

function isLoopbackAnswer(addr) {
  return net.isIPv4(addr) && addr.split(".")[0] === "127";
}

function isRefusalCode(addr) {
  return /^127\.255\.255\.25[2-5]$/.test(addr);
}

// answers: Ergebnis von resolve4, oder null bei Fehler (dann `err`).
function classify(answers, err) {
  if (err) {
    if (NOT_LISTED_CODES.has(err.code)) return { state: "ok", listed: false };
    return { state: "error", listed: false, reason: err.code === "ETIMEOUT" ? "Zeitüberschreitung" : "Abfrage fehlgeschlagen" };
  }
  const codes = (answers || []).filter(isLoopbackAnswer);
  if (codes.some(isRefusalCode)) return { state: "skipped", listed: false, reason: "Abfrage abgelehnt (öffentlicher Resolver)" };
  if (codes.length === 0) return { state: "ok", listed: false };
  return { state: "listed", listed: true, code: codes[0] };
}

async function checkZone(reversed, entry, resolve4) {
  let answers = null;
  let error = null;
  try {
    answers = await resolve4(`${reversed}.${entry.zone}`);
  } catch (err) {
    error = err || new Error("unbekannt");
  }
  return { list: entry.zone, label: entry.label, ...classify(answers, error) };
}

module.exports = { classify, checkZone, isRefusalCode };
