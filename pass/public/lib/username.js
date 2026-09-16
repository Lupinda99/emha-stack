// Benutzername-Vorschläge aus echtem Vor-/Nachnamen (nicht: zufällige Fantasienamen aus einer
// Liste — beim Onboarding kennt man den echten Namen bereits und braucht nur die üblichen
// Schreibweisen als Vorschlag).
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.PassUsername = factory();
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const TRANSLIT = { ä: "ae", ö: "oe", ü: "ue", ß: "ss", é: "e", è: "e", à: "a", ç: "c", ñ: "n" };

  function normalize(part) {
    return String(part || "")
      .trim()
      .toLowerCase()
      .split("")
      .map((c) => TRANSLIT[c] || c)
      .join("")
      .replace(/[^a-z-]/g, "")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");
  }

  function suggestUsernames(vornameRaw, nachnameRaw) {
    const vorname = normalize(vornameRaw);
    const nachname = normalize(nachnameRaw);
    if (!vorname || !nachname) return [];

    // Bei Doppelnamen ("Müller-Schmidt") zählt für Initialen/Kurzformen meist nur der erste Teil.
    const nachnameErster = nachname.split("-")[0];
    const nachnameVoll = nachname.replace(/-/g, "");
    const vi = vorname[0];
    const ni = nachnameErster[0];

    const out = [
      { pattern: "vorname.nachname", value: `${vorname}.${nachnameVoll}` },
      { pattern: "v.nachname", value: `${vi}.${nachnameVoll}` },
      { pattern: "vornamenachname", value: `${vorname}${nachnameVoll}` },
      { pattern: "vorname_nachname", value: `${vorname}_${nachnameVoll}` },
      { pattern: "nachname.vorname", value: `${nachnameVoll}.${vorname}` },
      { pattern: "vorname.n", value: `${vorname}.${ni}` },
      { pattern: "Initialen", value: `${vi}${ni}` },
      { pattern: "vorname.nachname (mit Zähler bei Kollision)", value: `${vorname}.${nachnameVoll}1` },
    ];
    // Duplikate entfernen (kurze Namen können z. B. "v.nachname" == "vorname.n" ergeben).
    const seen = new Set();
    return out.filter((s) => {
      if (seen.has(s.value)) return false;
      seen.add(s.value);
      return true;
    });
  }

  return { suggestUsernames, normalize };
});
