// Offline-Passwort-Prüfer: reine Heuristik (kein zxcvbn, keine Abhängigkeit), läuft komplett
// im Browser — das zu prüfende Passwort verlässt nie das Gerät. Kein Anspruch auf
// Kompromittierungs-Erkennung (das leistet nur ein Online-Abgleich wie HIBP, siehe Schalter
// in der UI, standardmäßig aus).
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PassStrength = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const KEYBOARD_ROWS = [
    "1234567890",
    "qwertzuiop",
    "asdfghjkl",
    "yxcvbnm",
    "qwertyuiop", // englisches Layout kommt bei uns auch vor (US-Tastaturen, englische Wörter)
    "zxcvbnm",
  ];
  function keyboardPatterns() {
    const pats = new Set();
    for (const row of KEYBOARD_ROWS) {
      for (let len = 4; len <= row.length; len++) {
        for (let i = 0; i + len <= row.length; i++) {
          const s = row.slice(i, i + len);
          pats.add(s);
          pats.add(s.split("").reverse().join(""));
        }
      }
    }
    return pats;
  }
  const KEYBOARD_SET = keyboardPatterns();

  const LEET_MAP = { "4": "a", "@": "a", "3": "e", "1": "i", "!": "i", "0": "o", "5": "s", "$": "s", "7": "t" };
  function leetNormalize(str) {
    return str
      .toLowerCase()
      .split("")
      .map((c) => LEET_MAP[c] || c)
      .join("");
  }

  function classesOf(password) {
    return {
      upper: /[A-ZÄÖÜ]/.test(password),
      lower: /[a-zäöü]/.test(password),
      digits: /[0-9]/.test(password),
      symbols: /[^A-Za-z0-9äöüÄÖÜ]/.test(password),
    };
  }

  // Größte zusammenhängende Wiederholung eines einzelnen Zeichens oder eines kurzen sich
  // wiederholenden Blocks (z. B. "abab", "123123").
  function findRepetition(password) {
    const single = password.match(/(.)\1{2,}/);
    const block = password.match(/(.{2,4})\1+/);
    let best = "";
    if (single && single[0].length > best.length) best = single[0];
    if (block && block[0].length > best.length) best = block[0];
    return best;
  }

  function findYear(password) {
    const m = password.match(/(19[0-9]{2}|20[0-9]{2})/);
    return m ? m[0] : "";
  }

  function findKeyboardRun(password) {
    const lower = password.toLowerCase();
    let best = "";
    for (let len = Math.min(8, lower.length); len >= 4; len--) {
      for (let i = 0; i + len <= lower.length; i++) {
        const s = lower.slice(i, i + len);
        if (KEYBOARD_SET.has(s)) return s;
      }
    }
    return best;
  }

  // Sucht das längste Dictionary-Wort (Diceware-Listen + Top-10k-Passwörter) als zusammen-
  // hängenden Teilstring — sowohl im Original (klein geschrieben) als auch nach Leetspeak-
  // Normalisierung, damit "P4ssw0rt" genauso auffällt wie "Passwort".
  function findDictionaryHit(password, dictionarySet) {
    if (!dictionarySet || dictionarySet.size === 0) return null;
    const candidates = [password.toLowerCase(), leetNormalize(password)];
    let best = null;
    for (const candidate of candidates) {
      const runs = candidate.match(/[a-z]{3,}/g) || [];
      for (const run of runs) {
        for (let len = run.length; len >= 4; len--) {
          for (let i = 0; i + len <= run.length; i++) {
            const s = run.slice(i, i + len);
            if (dictionarySet.has(s) && (!best || s.length > best.length)) best = s;
          }
        }
      }
    }
    return best;
  }

  function formatDuration(seconds) {
    if (!isFinite(seconds) || seconds > 1e12) return "praktisch unbegrenzt";
    if (seconds < 1) return "< 1 Sekunde";
    const units = [
      ["Jahrhunderte", 100 * 365.25 * 24 * 3600],
      ["Jahre", 365.25 * 24 * 3600],
      ["Tage", 24 * 3600],
      ["Stunden", 3600],
      ["Minuten", 60],
      ["Sekunden", 1],
    ];
    for (const [label, unitSeconds] of units) {
      if (seconds >= unitSeconds) {
        const val = seconds / unitSeconds;
        return `${val >= 100 ? Math.round(val).toLocaleString("de-DE") : val.toFixed(val >= 10 ? 0 : 1)} ${label}`;
      }
    }
    return "< 1 Sekunde";
  }

  const CRACK_SCENARIOS = [
    { key: "online_throttled", label: "Online, gedrosselt (z. B. 100 Versuche/Std.)", rate: 100 / 3600 },
    { key: "online_unthrottled", label: "Online, ungedrosselt (10 Versuche/Sek.)", rate: 10 },
    { key: "offline_slow", label: "Offline, langsamer Hash (z. B. bcrypt, 10.000/Sek.)", rate: 1e4 },
    { key: "offline_fast", label: "Offline, schneller Hash (z. B. GPU, 10 Mrd./Sek.)", rate: 1e10 },
  ];

  // Ganzheitliche Passwortstärke: rohe Kombinatorik (Länge × tatsächlich genutztes Alphabet)
  // wird über gefundene Muster nach unten korrigiert. Das ist eine nachvollziehbare Heuristik,
  // kein zxcvbn-Ersatz — die Erklärungen in `findings` sind bewusst so gehalten, dass man dem
  // Ergebnis auch ohne Kryptografie-Hintergrund vertrauen kann.
  function analyze(password, dictionarySet) {
    if (!password) {
      return {
        length: 0,
        classes: { upper: false, lower: false, digits: false, symbols: false },
        bruteForceBits: 0,
        effectiveBits: 0,
        label: "leer",
        findings: [],
        suggestions: ["Ein Passwort eingeben, um es zu prüfen."],
        crackTimes: [],
        commonPasswordHit: false,
      };
    }

    const classes = classesOf(password);
    let poolSize = 0;
    if (classes.upper) poolSize += 29; // A-Z + ÄÖÜ, grob
    if (classes.lower) poolSize += 29;
    if (classes.digits) poolSize += 10;
    if (classes.symbols) poolSize += 33;
    poolSize = Math.max(poolSize, 10);
    const bruteForceBits = password.length * Math.log2(poolSize);

    const findings = [];
    const suggestions = [];

    const commonPasswordHit = dictionarySet && dictionarySet.has(password.toLowerCase());
    if (commonPasswordHit) {
      findings.push({ type: "common", detail: "Steht wortwörtlich auf einer öffentlichen Liste der 10.000 häufigsten Passwörter." });
      suggestions.push("Dieses Passwort ist öffentlich bekannt — sofort ändern, nicht nur anpassen.");
    }

    const dictHit = findDictionaryHit(password, dictionarySet);
    if (dictHit) {
      findings.push({ type: "dictionary", detail: `Enthält das Wörterbuch-Wort „${dictHit}“ (auch Leetspeak-Ersetzungen wie 4→a werden erkannt).` });
      suggestions.push("Wörterbuch-Wörter (auch mit Zahlen/Sonderzeichen ersetzt) senken die tatsächliche Stärke erheblich.");
    }

    const keyboardRun = findKeyboardRun(password);
    if (keyboardRun) {
      findings.push({ type: "keyboard", detail: `Enthält ein Tastaturmuster: „${keyboardRun}“.` });
      suggestions.push("Tastaturmuster (qwertz, 12345 …) gehören zu den ersten Rateversuchen.");
    }

    const repetition = findRepetition(password);
    if (repetition) {
      findings.push({ type: "repetition", detail: `Enthält eine Wiederholung: „${repetition}“.` });
      suggestions.push("Wiederholte Zeichen oder Blöcke vermeiden.");
    }

    const year = findYear(password);
    if (year) {
      findings.push({ type: "year", detail: `Enthält eine Jahreszahl: „${year}“.` });
      suggestions.push("Jahreszahlen (Geburtsjahr, aktuelles Jahr …) sind ein beliebtes erstes Rateziel.");
    }

    if (password.length < 12) {
      suggestions.push("Mindestens 12, besser 16+ Zeichen verwenden.");
    }
    const classCount = Object.values(classes).filter(Boolean).length;
    if (classCount < 3) {
      suggestions.push("Mehr Zeichenklassen mischen (Groß-/Kleinbuchstaben, Zahlen, Sonderzeichen).");
    }

    // Effektive Entropie: Roh-Kombinatorik, aber gedeckelt durch das schwächste gefundene Muster —
    // ein einziges Wörterbuch-Wort oder ein Tastaturmuster macht den Rest der Zeichenkette nicht
    // sicherer, weil ein Angreifer genau solche Muster zuerst probiert.
    let effectiveBits = bruteForceBits;
    if (commonPasswordHit) effectiveBits = Math.min(effectiveBits, 13); // ~in den ersten 8192 Rateversuchen
    if (dictHit) effectiveBits = Math.min(effectiveBits, Math.log2(dictionarySet.size || 30000) + (password.length - dictHit.length) * Math.log2(poolSize) * 0.5);
    if (keyboardRun) effectiveBits = Math.min(effectiveBits, 10 + (password.length - keyboardRun.length) * Math.log2(poolSize) * 0.5);
    if (repetition && repetition.length >= password.length * 0.6) effectiveBits = Math.min(effectiveBits, 12);
    effectiveBits = Math.max(0, Math.round(effectiveBits * 10) / 10);

    const guesses = Math.pow(2, Math.max(0, effectiveBits - 1));
    const crackTimes = CRACK_SCENARIOS.map((s) => ({ key: s.key, label: s.label, duration: formatDuration(guesses / s.rate) }));

    let label;
    if (commonPasswordHit || effectiveBits < 20) label = "sehr schwach";
    else if (effectiveBits < 35) label = "schwach";
    else if (effectiveBits < 50) label = "mäßig";
    else if (effectiveBits < 70) label = "gut";
    else label = "stark";

    if (suggestions.length === 0) suggestions.push("Keine offensichtlichen Schwächen gefunden.");

    return { length: password.length, classes, classCount, bruteForceBits: Math.round(bruteForceBits * 10) / 10, effectiveBits, label, findings, suggestions, crackTimes, commonPasswordHit: !!commonPasswordHit };
  }

  function buildDictionarySet(...lists) {
    const set = new Set();
    for (const list of lists) {
      if (!list) continue;
      for (const w of list) set.add(String(w).toLowerCase());
    }
    return set;
  }

  return { analyze, buildDictionarySet, leetNormalize, formatDuration, findKeyboardRun, findRepetition, findYear, findDictionaryHit };
});
