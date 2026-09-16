// Kern-Erzeugungslogik: rein funktional, kein DOM-Zugriff, damit dieselbe Datei im Browser
// (klassisches <script>, global PassLib) und in node --test (require) läuft.
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PassLib = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const AMBIGUOUS = "O0oIl1|`'\"";
  const CHARSETS = {
    upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    lower: "abcdefghijklmnopqrstuvwxyz",
    digits: "0123456789",
    symbols: "!@#$%^&*()-_=+[]{};:,.<>/?",
  };
  // Ohne '?', Leerzeichen, Backslash, Anführungszeichen — was Cisco IOS/FortiGate/Sophos-CLIs
  // beim Einlesen der Konfiguration zerlegen oder in einem SQL-Connection-String Sonderbedeutung
  // haben ('"';\).
  const RESTRICTED_SYMBOLS = "!@#$%&*-_=+";

  // Unverzerrte Zufallszahl in [0, maxExclusive) per Rejection-Sampling auf crypto.getRandomValues.
  // Unbedenklich, weil jedes hier übergebene maxExclusive klein ist (<= 7776) — passt locker in
  // 32-Bit-Arithmetik.
  function secureRandomInt(maxExclusive) {
    if (maxExclusive <= 0) return 0;
    if (maxExclusive === 1) return 0;
    const bits = Math.max(1, Math.ceil(Math.log2(maxExclusive)));
    const bytesNeeded = Math.ceil(bits / 8);
    const mask = (1 << bits) - 1;
    let val;
    do {
      const buf = new Uint8Array(bytesNeeded);
      crypto.getRandomValues(buf);
      val = 0;
      for (let i = 0; i < bytesNeeded; i++) val = (val << 8) | buf[i];
      val = val & mask;
    } while (val >= maxExclusive);
    return val;
  }

  function pick(str) {
    return str[secureRandomInt(str.length)];
  }

  function buildCharset(opts) {
    let set = "";
    if (opts.upper) set += CHARSETS.upper;
    if (opts.lower) set += CHARSETS.lower;
    if (opts.digits) set += CHARSETS.digits;
    if (opts.symbols) set += opts.symbolSet || CHARSETS.symbols;
    if (opts.excludeAmbiguous) set = [...set].filter((c) => !AMBIGUOUS.includes(c)).join("");
    // Bei überschneidenden Zeichenklassen (z. B. eigenes symbolSet, das auch in upper/lower
    // vorkommt) auf eindeutige Zeichen reduzieren — sonst verzerrt ein doppelt gezähltes Zeichen
    // sowohl die Ziehung als auch die Entropie-Schätzung.
    return [...new Set(set)].join("");
  }

  function generateRandom(opts) {
    const charset = buildCharset(opts);
    if (!charset || opts.length <= 0) return { value: "", entropyBits: 0 };
    const chars = [...charset];
    let value = "";
    for (let i = 0; i < opts.length; i++) value += chars[secureRandomInt(chars.length)];
    const entropyBits = opts.length * Math.log2(chars.length);
    return { value, entropyBits };
  }

  function generatePassphrase(opts, wordlist) {
    if (!wordlist || wordlist.length === 0) return { value: "", entropyBits: 0 };
    const words = [];
    for (let i = 0; i < opts.words; i++) {
      let w = wordlist[secureRandomInt(wordlist.length)];
      if (opts.capitalize) w = w.slice(0, 1).toUpperCase() + w.slice(1);
      words.push(w);
    }
    let value = words.join(opts.separator);
    let entropyBits = opts.words * Math.log2(wordlist.length);
    if (opts.appendNumber) {
      const n = secureRandomInt(100);
      value += opts.separator + String(n).padStart(2, "0");
      entropyBits += Math.log2(100);
    }
    return { value, entropyBits };
  }

  // Schablonen-Generator: A=Großbuchstabe, a=Kleinbuchstabe, 9=Ziffer, #=Sonderzeichen,
  // x=alphanumerisch (groß/klein/Ziffer, kein Sonderzeichen). Jedes andere Zeichen (z. B. "-")
  // wird wörtlich übernommen.
  const TEMPLATE_CLASSES = {
    A: CHARSETS.upper,
    a: CHARSETS.lower,
    9: CHARSETS.digits,
    "#": CHARSETS.symbols,
    x: CHARSETS.upper + CHARSETS.lower + CHARSETS.digits,
  };
  function generateTemplate(pattern) {
    let value = "";
    let entropyBits = 0;
    for (const ch of pattern) {
      const set = TEMPLATE_CLASSES[ch];
      if (set) {
        value += pick(set);
        entropyBits += Math.log2(set.length);
      } else {
        value += ch;
      }
    }
    return { value, entropyBits };
  }

  // Aussprechbar für eine Telefon-Durchsage: abwechselnd Konsonant/Vokal (offene Silben lassen
  // sich klarer buchstabieren als zufällige Konsonantenhäufungen), plus 2 Ziffern am Ende. l/1,
  // O/0 & Co. treten hier ohnehin nicht auf, weil Buchstaben und Ziffern getrennte Positionen
  // sind — trotzdem keine Ambiguous-Zeichen in den Silben-Sets, damit beim Vorlesen nichts wie
  // "b wie... nein, d" passiert.
  const CONSONANTS = "bcdfghjkmnprstvwz";
  const VOWELS = "aeiou";
  function generatePronounceable(opts) {
    const syllables = Math.max(2, opts.syllables || 4);
    let value = "";
    let entropyBits = 0;
    for (let i = 0; i < syllables; i++) {
      const c = pick(CONSONANTS);
      const v = pick(VOWELS);
      value += i === 0 ? c.toUpperCase() : c;
      value += v;
      entropyBits += Math.log2(CONSONANTS.length) + Math.log2(VOWELS.length);
    }
    if (opts.appendDigits !== false) {
      const n = secureRandomInt(100);
      value += String(n).padStart(2, "0");
      entropyBits += Math.log2(100);
    }
    return { value, entropyBits };
  }

  function strengthLabel(bits) {
    if (bits < 28) return "schwach";
    if (bits < 36) return "mäßig";
    if (bits < 60) return "gut";
    if (bits < 100) return "stark";
    return "sehr stark";
  }

  return {
    AMBIGUOUS,
    CHARSETS,
    RESTRICTED_SYMBOLS,
    secureRandomInt,
    buildCharset,
    generateRandom,
    generatePassphrase,
    generateTemplate,
    generatePronounceable,
    strengthLabel,
  };
});
