// Nummernkreis des Kundenstamms: Präfix aus den Einstellungen (Vorgabe "K-"), laufende Nummer
// ab 1001, also "K-1001", "K-1002", …
//
// Der Zähler steht in `meta.number_seq` und nicht als MAX(number) in der Tabelle: eine gelöschte
// oder zusammengeführte Nummer wird nie wiederverwendet (sie steht auf Rechnungen und in den
// Caches der Apps). Beim allerersten Aufruf wird der Zähler aus dem vorhandenen Bestand
// abgeleitet, damit ein Import mit eigenen Nummern nicht kollidiert.
"use strict";
const { getMeta, setMeta } = require("./db");

const DEFAULT_PREFIX = "K-";
const START = 1001;
const PREFIX_RE = /^[A-Za-z0-9._/-]{0,8}$/;

function numberPrefix(db) {
  const v = getMeta(db, "number_prefix");
  return v == null ? DEFAULT_PREFIX : v;
}

function validatePrefix(prefix) {
  const p = prefix == null ? "" : String(prefix).trim();
  if (!PREFIX_RE.test(p)) return { error: "Präfix darf höchstens 8 Zeichen haben und nur Buchstaben, Ziffern, Punkt, Bindestrich, Unterstrich oder Schrägstrich enthalten" };
  return { value: p };
}

function setNumberPrefix(db, prefix) {
  const v = validatePrefix(prefix);
  if (v.error) return v;
  setMeta(db, "number_prefix", v.value);
  return v;
}

// Höchste im Bestand vorkommende Ziffernfolge am Ende einer Nummer, mindestens START - 1.
function seedSeq(db) {
  let max = START - 1;
  for (const r of db.prepare("SELECT number FROM customers WHERE number IS NOT NULL").all()) {
    const m = /(\d+)\s*$/.exec(String(r.number));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

// Nächste freie Kundennummer. Innerhalb der Transaktion des Aufrufers aufrufen — dann können zwei
// gleichzeitige Anlagen nicht dieselbe Nummer bekommen.
function nextNumber(db) {
  const prefix = numberPrefix(db);
  let seq = Number(getMeta(db, "number_seq"));
  if (!Number.isFinite(seq) || seq < START - 1) seq = seedSeq(db);
  // Auch Debitorennummern und DATEV-Konten anderer Kunden sind tabu (Nahtstellen R3, S2-Audit
  // Bug 3): mit leerem Präfix entstehen reine Ziffern wie bei Debitoren, und die Kundennummer ist
  // der DATEV-Debitor, solange kein eigener gesetzt ist.
  const taken = db.prepare(
    "SELECT 1 FROM customers WHERE number = ? OR lower(debtor_number) = lower(?) OR lower(ext_datev_account) = lower(?) LIMIT 1"
  );
  let candidate = "";
  // Die Schleife greift nur, wenn ein Import eine Nummer aus dem künftigen Bereich mitgebracht hat.
  for (let guard = 0; guard < 100000; guard++) {
    seq += 1;
    candidate = prefix + seq;
    if (!taken.get(candidate, candidate, candidate)) break;
  }
  setMeta(db, "number_seq", seq);
  return candidate;
}

module.exports = { DEFAULT_PREFIX, START, numberPrefix, setNumberPrefix, validatePrefix, nextNumber, seedSeq };
