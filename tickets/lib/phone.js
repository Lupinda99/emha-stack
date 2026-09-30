// Rufnummern für die 3CX-Anbindung: Normalisierung auf E.164 (deutsche Schreibweisen) und der
// Abgleich einer Anrufernummer gegen gespeicherte Kontaktnummern.
//
// Eingaben, die vorkommen: „0731 1234561“, „+49 731 1234561“, „0049 731 1234561“, „+49 (0) 731 …“,
// „0731/1234-561“, „(0731) 1234561“, „0731 12345 Durchwahl 61“, „tel:+49731…“. 3CX liefert je nach
// Einstellung „Prefix“/„MaxLength“ auch nackte Ziffern ohne Plus (49731…) oder nur die letzten
// Ziffern; die Vorlage stellt Prefix=Off ein, der Abgleich hier verträgt beides.
"use strict";

const DEFAULT_COUNTRY = "49";
const MIN_E164_DIGITS = 8; // kürzer ist keine Rufnummer, sondern eine Nebenstelle
const MAX_E164_DIGITS = 15;
const MIN_SUFFIX_DIGITS = 6; // Mindestlänge für den Abgleich über die letzten Ziffern

const EXT_MARKER = /\s*(?:durchwahl|dw|ext\.?|extension|app\.?|nebenstelle)\s*[:.]?\s*(\d{1,6})\s*$/i;

// Liefert { valid, e164, digits, bare, ext }:
//   e164   "+49731…" (nur wenn die Herkunft eindeutig ist), sonst null
//   digits Ziffern ohne Plus, MIT Landesvorwahl (bei bare: wie geliefert)
//   bare   true bei nackten Ziffern ohne Plus/00/0 am Anfang (Herkunft unklar, z. B. von 3CX gekürzt)
//   ext    Durchwahl aus einem ausdrücklichen Zusatz („Durchwahl 61“), an digits angehängt
function normalizePhone(raw, { country = DEFAULT_COUNTRY } = {}) {
  const none = { valid: false, e164: null, digits: "", bare: false, ext: null };
  if (raw == null) return none;
  let s = String(raw).trim();
  if (!s || s.length > 60) return none;
  s = s.replace(/^tel:/i, "");
  let ext = null;
  const m = EXT_MARKER.exec(s);
  if (m) {
    ext = m[1];
    s = s.slice(0, m.index);
  }
  if (/[a-z]/i.test(s.replace(/^\+/, ""))) return none; // Buchstaben: keine Rufnummer
  s = s.replace(/\(\s*0\s*\)/g, ""); // „+49 (0) 731“ → „+49 731“
  const plus = s.trim().startsWith("+");
  let d = s.replace(/\D/g, "");
  if (!d) return none;
  let international = false;
  if (plus) {
    international = true;
  } else if (d.startsWith("00")) {
    d = d.slice(2);
    international = true;
  } else if (d.startsWith("0")) {
    d = country + d.slice(1);
    international = true;
  }
  if (!international) {
    // nackte Ziffern: entweder E.164 ohne Plus oder ein von 3CX gekürztes Stück
    return { valid: d.length >= MIN_SUFFIX_DIGITS && d.length <= MAX_E164_DIGITS, e164: null, digits: d, bare: true, ext };
  }
  if (d.startsWith(country + "0")) d = country + d.slice(country.length + 1); // „+490731“ (Tippfehler)
  if (ext) d += ext;
  if (d.length < MIN_E164_DIGITS || d.length > MAX_E164_DIGITS) return none;
  return { valid: true, e164: "+" + d, digits: d, bare: false, ext };
}

// Für tel:-Links: E.164, sonst die bereinigte Eingabe (nur Ziffern und ein führendes Plus).
function telHref(raw) {
  const n = normalizePhone(raw);
  if (n.e164) return "tel:" + n.e164;
  const cleaned = String(raw || "").replace(/[^\d+]/g, "");
  return cleaned ? "tel:" + cleaned : "";
}

// candidates: [{ ref, number }] — number ist die gespeicherte Rufnummer (Rohtext).
// Ergebnis: [{ ref, quality }] mit quality "exakt" | "endziffern" | "durchwahl"; leer, wenn nichts passt.
// Regeln (die erste, die etwas findet, gewinnt — schwächere Treffer verdrängen nie einen exakten):
//  1. gleiche Ziffernfolge (E.164, bei nackten Ziffern auch ohne Landesvorwahl verglichen)
//  2. Nebenstelle: der Anrufer hat 1–4 Ziffern MEHR als die gespeicherte Zentrale (oder umgekehrt);
//     Zentrale ab 8 Ziffern, damit „0731 1“ nicht jede Nummer im Ortsnetz trifft
//  3. nackte, gekürzte Ziffern: die gespeicherte Nummer endet darauf (mind. 6 Ziffern)
function matchNumber(query, candidates) {
  const q = normalizePhone(query);
  if (!q.valid) return [];
  const prepared = [];
  for (const c of candidates || []) {
    const n = normalizePhone(c.number);
    if (n.valid && !n.bare) prepared.push({ ref: c.ref, digits: n.digits });
  }
  const uniq = (list, quality) => {
    const seen = new Set();
    const out = [];
    for (const c of list) {
      const key = typeof c.ref === "object" ? JSON.stringify(c.ref) : String(c.ref);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ref: c.ref, quality });
    }
    return out;
  };
  const equal = prepared.filter((c) => c.digits === q.digits);
  if (equal.length) return uniq(equal, "exakt");
  if (!q.bare) {
    const ext = prepared.filter((c) => {
      const a = q.digits;
      const b = c.digits;
      if (a.length !== b.length) {
        const [shortD, longD] = a.length < b.length ? [a, b] : [b, a];
        return shortD.length >= 8 && longD.startsWith(shortD) && longD.length - shortD.length <= 4;
      }
      return false;
    });
    if (ext.length) return uniq(ext, "durchwahl");
    return [];
  }
  if (q.digits.length >= MIN_SUFFIX_DIGITS) {
    const suffix = prepared.filter((c) => c.digits.endsWith(q.digits));
    if (suffix.length) return uniq(suffix, "endziffern");
  }
  return [];
}

module.exports = { normalizePhone, matchNumber, telHref, DEFAULT_COUNTRY };
