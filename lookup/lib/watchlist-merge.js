"use strict";

// Merge-Regeln für die Watchlist-Hintergrundläufe.
//
// Vorher: der stündliche Refresh (und der wöchentliche Digest) las die Liste, prüfte jeden
// Eintrag sequentiell (Minuten) und schrieb die GESAMTE Liste zurück. Ein POST/DELETE dazwischen
// ging verloren bzw. ein gelöschter Eintrag kehrte zurück. Jetzt schreibt ein Lauf nur noch die
// Prüffelder je ID in die jeweils aktuelle Liste zurück — unmittelbar nach jeder einzelnen
// Prüfung, damit das Fenster zwischen Lesen und Schreiben nur noch synchrone Dateizugriffe umfasst.

// Felder, die der stündliche SSL-/Domain-Refresh setzt. `blacklist`: eigene DNSBL-Prüfung im
// Stundenlauf (Re-Audit R3 L-R1), nur für Einträge mit „Ticket bei Befund“.
const CHECK_FIELDS = ["lastChecked", "ssl", "domainExpiry", "error", "blacklist"];
// Felder, die der wöchentliche Gesamt-Check-Digest setzt.
const DIGEST_FIELDS = ["digest"];

// Kopiert `fields` aus `checked` auf den Eintrag gleicher ID in `list`. Gibt die neue Liste und den
// zusammengeführten Eintrag zurück; `entry` ist null, wenn der Eintrag inzwischen gelöscht wurde —
// dann bleibt die Liste unverändert und der Eintrag wird NICHT wiederbelebt.
function mergeCheckedFields(list, checked, fields) {
  const idx = list.findIndex((e) => e.id === checked.id);
  if (idx === -1) return { list, entry: null };
  const entry = { ...list[idx] };
  for (const f of fields) entry[f] = checked[f];
  const next = list.slice();
  next[idx] = entry;
  return { list: next, entry };
}

// Re-Audit R3 L-R1: EIN Schloss für alles, was den gemerkten Ticket-Zustand (`ticketAlerts`) liest
// und schreibt — Stundenlauf, Wochen-Digest, Einzelprüfung, Schalter, Löschen. Vorher mergten
// Stunden- und Wochenlauf `ticketAlerts` je aus ihrer eigenen Kopie; liefen sie gleichzeitig,
// überschrieb der spätere den Zustand des anderen (doppelte firing, verlorene resolved).
function createLock() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}

// Prüfergebnis zurückschreiben. Mit `process` (Befundwechsel melden, lib/watch-tickets.js) läuft
// das unter `lock`: Wechsel aus dem DANN aktuellen `ticketAlerts` berechnen, melden, und Prüffelder
// samt `ticketAlerts` in die danach frisch gelesene Liste mergen. Null = Eintrag gelöscht.
async function commitChecked({ readList, saveList, fields, checked, process = null, lock = null }) {
  const work = async () => {
    const first = mergeCheckedFields(readList(), checked, fields);
    if (!first.entry) return null;
    if (!process) {
      saveList(first.list);
      return first.entry;
    }
    const processed = await process({ ...first.entry });
    const result = mergeCheckedFields(readList(), processed, [...fields, "ticketAlerts"]);
    if (!result.entry) return null;
    saveList(result.list);
    return result.entry;
  };
  return lock ? lock(work) : work();
}

// Ein Lauf über die Momentaufnahme: prüft eine Kopie jedes Eintrags und mergt danach nur die
// Prüffelder in die dann aktuelle Liste. Nutzeränderungen (neue Einträge, Löschungen, andere
// Felder) zwischen zwei Prüfungen bleiben erhalten.
// `skip(entry)` (optional): Einträge, die dieser Lauf nicht prüft -- z. B. die eines Kunden im
// zentralen Papierkorb (lib/customer-trash.js). Sie bleiben unverändert in der Liste stehen.
async function runRefreshPass({ readList, saveList, refreshEntry, fields, skip = null, process = null, lock = null }) {
  const snapshot = readList();
  let merged = 0;
  for (const entry of snapshot) {
    if (skip && skip(entry)) continue;
    const checked = await refreshEntry({ ...entry });
    const entryAfter = await commitChecked({ readList, saveList, fields, checked, process, lock });
    if (!entryAfter) continue;
    merged += 1;
  }
  return { checked: snapshot.length, merged };
}

// Einzelprüfung aus einer Route: Eintrag aus der aktuellen Liste, prüfen, Prüffelder zurückmergen.
// Gibt null zurück, wenn der Eintrag nicht (mehr) existiert.
async function refreshOne({ readList, saveList, refreshEntry, fields, id, process = null, lock = null }) {
  const current = readList().find((e) => e.id === id);
  if (!current) return null;
  const checked = await refreshEntry({ ...current });
  return commitChecked({ readList, saveList, fields, checked, process, lock });
}

module.exports = { CHECK_FIELDS, DIGEST_FIELDS, mergeCheckedFields, runRefreshPass, refreshOne, commitChecked, createLock };
