// Richtlinien-Presets: jedes Preset setzt Modus + Optionen des Generators und erklärt in einem
// Satz, warum die Regeln so sind (die Begründung ist zitierfähig, falls das mal ein Kunde fragt).
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PassPresets = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const BUILTIN_PRESETS = [
    {
      id: "ad-standard",
      category: "Verzeichnisdienste",
      name: "Active Directory Standard",
      why: "Windows-Standardrichtlinie verlangt mind. 3 von 4 Zeichenklassen bei mind. 8 Zeichen — 16 Zeichen mit allen vier Klassen liegen deutlich darüber und laufen nie gegen die Richtlinie.",
      mode: "random",
      options: { length: 16, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false },
    },
    {
      id: "nist-800-63b",
      category: "Verzeichnisdienste",
      name: "NIST SP 800-63B",
      why: "NIST rät ausdrücklich von erzwungener Zeichenklassen-Mischung und Ablaufdaten ab — stattdessen zählt allein die Länge; 20 Zeichen aus einem großen Alphabet sind komfortabel über der empfohlenen Mindestlänge von 8.",
      mode: "random",
      options: { length: 20, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false },
    },
    {
      id: "bsi-grundschutz",
      category: "Verzeichnisdienste",
      name: "BSI-Grundschutz",
      why: "Das BSI empfiehlt für Passwörter ohne Zusatzschutz (z. B. 2FA) mindestens 20 Zeichen aus einem möglichst großen Zeichenraum.",
      mode: "random",
      options: { length: 20, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false },
    },
    {
      id: "m365",
      category: "Cloud",
      name: "Microsoft 365",
      why: "Microsoft 365 verlangt 8–16 Zeichen mit mind. 3 von 4 Zeichenklassen — 16 Zeichen mit allen vier Klassen nutzt das erlaubte Maximum voll aus.",
      mode: "random",
      options: { length: 16, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false },
    },
    {
      id: "wlan-wpa",
      category: "Netzwerk",
      name: "WLAN WPA2/WPA3",
      why: "WPA2/WPA3-PSK erlaubt 8–63 druckbare ASCII-Zeichen — 63 Zeichen schöpfen das Maximum aus, ein WLAN-Schlüssel wird ohnehin nur einmal je Gerät eingegeben.",
      mode: "random",
      options: { length: 63, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false },
    },
    {
      id: "pin-4",
      category: "PIN",
      name: "PIN (4-stellig)",
      why: "Reine Ziffern-PIN, wie sie Telefone, Terminals und viele Geräte-Sperren mit fester Stellenzahl verlangen.",
      mode: "random",
      options: { length: 4, upper: false, lower: false, digits: true, symbols: false, excludeAmbiguous: false },
    },
    {
      id: "pin-6",
      category: "PIN",
      name: "PIN (6-stellig)",
      why: "6-stellige PIN, üblich bei SIM-Karten, Smartphone-Sperrcodes und manchen Alarmanlagen.",
      mode: "random",
      options: { length: 6, upper: false, lower: false, digits: true, symbols: false, excludeAmbiguous: false },
    },
    {
      id: "pin-8",
      category: "PIN",
      name: "PIN (8-stellig)",
      why: "8-stellige PIN für Geräte, die eine kürzere PIN ablehnen oder eine höhere Sicherheitsstufe verlangen.",
      mode: "random",
      options: { length: 8, upper: false, lower: false, digits: true, symbols: false, excludeAmbiguous: false },
    },
    {
      id: "network-cli",
      category: "Netzwerkgeräte",
      name: "Cisco IOS / FortiGate / Sophos",
      why: "Diese CLIs zerlegen Konfigurationszeilen an Leerzeichen und interpretieren '?' als Hilfe-Aufruf — das eingeschränkte Sonderzeichen-Set (!@#$%&*-_=+) vermeidet genau diese Fallen.",
      mode: "random",
      options: { length: 16, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false, symbolSet: "!@#$%&*-_=+" },
    },
    {
      id: "sql-sa",
      category: "Datenbanken",
      name: "SQL-Server-SA",
      why: "Vermeidet Zeichen, die in Connection-Strings oder T-SQL-Skripten Sonderbedeutung haben ('\"';\\ &c.) — das reduzierte Set übergibt sich sauber, ohne Escaping.",
      mode: "random",
      options: { length: 20, upper: true, lower: true, digits: true, symbols: true, excludeAmbiguous: false, symbolSet: "!@#$%&*-_=+" },
    },
    {
      id: "phone-readout",
      category: "Sonstiges",
      name: "Aussprechbar für Telefon-Durchsage",
      why: "Offene Silben (Konsonant+Vokal) lassen sich am Telefon eindeutig buchstabieren, ohne auf einzelne Zeichen zurückzubuchstabieren wie bei einem echten Zufallspasswort.",
      mode: "pronounceable",
      options: { syllables: 5, appendDigits: true },
    },
    {
      id: "passphrase-de",
      category: "Sonstiges",
      name: "Passphrase (Deutsch, Diceware)",
      why: "5 zufällige Wörter aus einer ~7500 Wörter umfassenden deutschen Diceware-Liste ergeben rund 64 Bit Entropie und lassen sich leichter merken und ansagen als eine Zeichenkette.",
      mode: "passphrase",
      options: { words: 5, separator: "-", capitalize: true, appendNumber: false, wordlist: "de" },
    },
  ];

  const CUSTOM_KEY = "pass_custom_presets";

  function loadCustomPresets() {
    try {
      const raw = JSON.parse(localStorage.getItem(CUSTOM_KEY) || "[]");
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function saveCustomPresets(list) {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(list));
  }

  function addCustomPreset(preset) {
    const list = loadCustomPresets();
    list.push(preset);
    saveCustomPresets(list);
    return list;
  }

  function removeCustomPreset(id) {
    const list = loadCustomPresets().filter((p) => p.id !== id);
    saveCustomPresets(list);
    return list;
  }

  return { BUILTIN_PRESETS, loadCustomPresets, saveCustomPresets, addCustomPreset, removeCustomPreset, CUSTOM_KEY };
});
