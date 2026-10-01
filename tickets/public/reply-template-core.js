// reply-template-core.js — reine Logik der Textbausteine (D3, 2026-10-01): der Variablenkatalog, das
// Zerlegen von Namen, Kürzel (Format, Suche, Erkennung im Textfeld) und die Suche in der Auswahl.
// Ohne DOM und ohne Netz. Eine Datei für beide Seiten: im Browser window.replyTemplateCore (geladen vor
// text-templates.js), auf dem Server require() aus lib/reply-templates.js — so kennen Oberfläche und
// Auflösung dieselben Variablen und dieselben Kürzel-Regeln. Geprüft in test/reply-templates.test.js.
(function (root) {
  "use strict";

  // Variablen, die der Server auflöst (lib/reply-templates.js). Bewusst ohne Zugangsdaten.
  const VARIABLES = [
    { key: "kunde", label: "Name des Kunden" },
    { key: "ansprechpartner.vorname", label: "Vorname des Ansprechpartners" },
    { key: "ansprechpartner.name", label: "Vollständiger Name des Ansprechpartners" },
    { key: "ansprechpartner.anrede", label: "Anrede, z. B. „Guten Tag Anna Schmidt“" },
    { key: "ticket.nummer", label: "Ticketnummer, z. B. T-1001" },
    { key: "ticket.betreff", label: "Betreff des Tickets" },
    { key: "techniker.name", label: "Name des Technikers (wer den Baustein einfügt)" },
    { key: "techniker.vorname", label: "Vorname des Technikers" },
    { key: "firma", label: "Name der eigenen Firma" },
    { key: "heute", label: "Heutiges Datum" },
    { key: "frist", label: "SLA-Frist des Tickets mit Uhrzeit" },
  ];

  // Frühere Schreibweise mit einfachen Klammern (vor D3 im Browser ersetzt) — gilt weiter.
  const LEGACY = { kunde: "kunde", ticket: "ticket.nummer", melder: "ansprechpartner.name", ich: "techniker.name" };

  // Titel vor dem Vornamen („Dr.", „Prof.") zählen nicht als Vorname.
  const TITLE = /^(dr|prof|dipl|mag|ing|med|rer|nat)\.?(-\S*)?$/i;

  // „Anna Schmidt", „Schmidt, Anna", „Dr. Anna Maria Schmidt", „Rezeption" → { first, last }.
  function splitName(name) {
    const raw = String(name == null ? "" : name).replace(/\s+/g, " ").trim();
    if (!raw) return { first: "", last: "" };
    const comma = raw.indexOf(",");
    if (comma > 0) {
      return { first: raw.slice(comma + 1).trim().split(" ").filter((p) => !TITLE.test(p))[0] || "", last: raw.slice(0, comma).trim() };
    }
    const parts = raw.split(" ").filter((p) => !TITLE.test(p));
    if (parts.length === 0) return { first: "", last: "" };
    return { first: parts[0], last: parts.slice(1).join(" ") };
  }

  // --- Kürzel -----------------------------------------------------------------------------------
  const SHORTCUT = /^[a-z0-9äöüß][a-z0-9äöüß_-]{0,19}$/;
  function normalizeShortcut(value) {
    return String(value == null ? "" : value).trim().replace(/^\/+/, "").trim().toLowerCase();
  }
  function validShortcut(value) {
    return SHORTCUT.test(String(value == null ? "" : value));
  }

  // Groß/klein und Umlaute egal: „ruck" findet „Rückruf".
  function fold(text) {
    return String(text == null ? "" : text).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  }
  const byTitle = (a, b) => String(a.title || "").localeCompare(String(b.title || ""), "de");
  const scopeRank = (t) => (t.scope === "personal" ? 0 : 1);
  const activeOnly = (list) => (Array.isArray(list) ? list : []).filter((t) => t && t.active !== 0 && t.active !== false);

  // Aktive Bausteine mit genau diesem Kürzel; persönliche vor Team.
  function findByShortcut(list, shortcut) {
    const s = normalizeShortcut(shortcut);
    if (!s) return [];
    return activeOnly(list).filter((t) => normalizeShortcut(t.shortcut) === s).sort((a, b) => scopeRank(a) - scopeRank(b) || byTitle(a, b));
  }

  // Auswahlsuche: Kürzel genau → Kürzel-Anfang → Titel/Kategorie enthält; ohne Suchtext alle aktiven.
  // Reihenfolge: bessere Übereinstimmung, dann persönliche vor Team, dann Titel.
  function searchTemplates(list, query) {
    const q = fold(normalizeShortcut(query) || query).trim();
    const rows = activeOnly(list);
    if (!q) return rows.slice().sort((a, b) => scopeRank(a) - scopeRank(b) || byTitle(a, b));
    const ranked = [];
    for (const t of rows) {
      const sc = fold(t.shortcut);
      const hay = fold(`${t.title || ""} ${t.category || ""}`);
      let rank = -1;
      if (sc && sc === q) rank = 0;
      else if (sc && sc.startsWith(q)) rank = 1;
      else if (hay.includes(q)) rank = 2;
      if (rank >= 0) ranked.push({ t, rank });
    }
    return ranked.sort((a, b) => a.rank - b.rank || scopeRank(a.t) - scopeRank(b.t) || byTitle(a.t, b.t)).map((x) => x.t);
  }

  // Steht vor dem Cursor ein /kürzel (am Anfang oder nach Leerraum)? → { shortcut, start, end } oder null.
  function shortcutAt(text, caret) {
    const value = String(text == null ? "" : text);
    const end = Number.isInteger(caret) ? Math.max(0, Math.min(caret, value.length)) : value.length;
    const m = /(^|\s)\/([a-zA-Z0-9äöüÄÖÜß][a-zA-Z0-9äöüÄÖÜß_-]{0,19})$/.exec(value.slice(0, end));
    if (!m) return null;
    return { shortcut: m[2].toLowerCase(), start: end - m[2].length - 1, end };
  }

  const api = { VARIABLES, LEGACY, splitName, normalizeShortcut, validShortcut, findByShortcut, searchTemplates, shortcutAt, fold };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.replyTemplateCore = api;
})(typeof window !== "undefined" ? window : this);
