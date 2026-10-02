// device-age.js — Hardwarealter aus general_devices.anschaffungsdatum (Migration 073).
//
// Reiner Teil ohne DOM und Datenbank, im Browser (Gerätetabelle, Geräteformular) und auf dem Server
// (Monatsbericht, Kundenübersicht) derselbe Code. Alle Rechnungen laufen über den Berliner
// Kalendertag (berlinToday), nie über den UTC-Tag des Containers: zwischen 22 und 24 Uhr UTC wäre
// sonst „heute" ein Tag zu früh.
//
// Das Alter wird NICHT geschätzt: ohne Anschaffungsdatum gibt es kein Alter („–"), auch nicht aus
// dem BIOS-Datum (das kommt erst mit Agent 2.9). Ein Datum in der Zukunft ist ein Tippfehler und
// zählt wie ein fehlendes.
"use strict";

(function (root) {
  const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})/;
  const DAY_MS = 86400000;

  // „JJJJ-MM-TT" des Berliner Kalendertags.
  function berlinToday(now = Date.now()) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
  }

  // Echter ISO-Tag (die Spalte ist TEXT, Altwerte können Freitext sein) → „JJJJ-MM-TT", sonst "".
  function cleanDate(value) {
    const m = ISO_RE.exec(String(value == null ? "" : value).trim());
    if (!m) return "";
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return "";
    return `${m[1]}-${m[2]}-${m[3]}`;
  }

  const dayNumber = (iso) => {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y, m - 1, d) / DAY_MS;
  };

  // Alter in Jahren auf eine Nachkommastelle; null bei fehlendem, ungültigem oder zukünftigem Datum.
  function ageYears(date, today = berlinToday()) {
    const d = cleanDate(date);
    const t = cleanDate(today);
    if (!d || !t || d > t) return null;
    return Math.round(((dayNumber(t) - dayNumber(d)) / 365.25) * 10) / 10;
  }

  function formatAge(years) {
    return years == null || !Number.isFinite(years) ? "–" : years.toFixed(1).replace(".", ",");
  }

  // n Kalenderjahre vor einem Tag; der 29.2. wird zum 28.2. — wie `date - interval 'n years'` in Postgres.
  function yearsBack(iso, years) {
    const [y, m, d] = iso.split("-").map(Number);
    const ty = y - years;
    const leap = (ty % 4 === 0 && ty % 100 !== 0) || ty % 400 === 0;
    const day = m === 2 && d === 29 && !leap ? 28 : d;
    return `${String(ty).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  // Strikt älter als n Jahre (genau n Jahre zählt noch nicht) — dieselbe Regel wie die SQL-Zähler.
  function isOlderThan(date, years, today = berlinToday()) {
    const d = cleanDate(date);
    const t = cleanDate(today);
    if (!d || !t || d > t) return false;
    return d < yearsBack(t, years);
  }

  // „lt3" unter 3 Jahre · „mid" 3 bis 5 Jahre (beide Grenzen eingeschlossen) · „gt5" über 5 Jahre.
  function bucketOf(date, today = berlinToday()) {
    const d = cleanDate(date);
    const t = cleanDate(today);
    if (!d || !t || d > t) return null;
    if (d > yearsBack(t, 3)) return "lt3";
    return d < yearsBack(t, 5) ? "gt5" : "mid";
  }

  const germanDate = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

  // Garantie-Stand als Satzteil, immer mit Wort (nie nur Farbe).
  function warrantyLabel(warrantyUntil, today = berlinToday()) {
    const w = cleanDate(warrantyUntil);
    if (!w) return "Garantie unbekannt";
    return w < cleanDate(today) ? `Garantie abgelaufen am ${germanDate(w)}` : `Garantie bis ${germanDate(w)}`;
  }

  // Verteilung und die ältesten Geräte für den Monatsbericht. rows: { name, anschaffungsdatum,
  // warranty_until }. `dated` zählt nur gültige Daten, die nicht in der Zukunft liegen.
  function distribution(rows, today = berlinToday(), { limit = 10 } = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const buckets = { lt3: 0, mid: 0, gt5: 0 };
    const dated = [];
    for (const r of list) {
      const b = bucketOf(r && r.anschaffungsdatum, today);
      if (!b) continue;
      buckets[b] += 1;
      dated.push(r);
    }
    dated.sort((a, b) => {
      const da = cleanDate(a.anschaffungsdatum);
      const db = cleanDate(b.anschaffungsdatum);
      return da < db ? -1 : da > db ? 1 : String(a.name || "").localeCompare(String(b.name || ""), "de");
    });
    return {
      total: list.length,
      dated: dated.length,
      buckets,
      oldest: dated.slice(0, limit).map((r) => ({
        name: String(r.name || "(ohne Name)"),
        anschaffungsdatum: cleanDate(r.anschaffungsdatum),
        ageYears: ageYears(r.anschaffungsdatum, today),
        warranty: warrantyLabel(r.warranty_until, today),
      })),
    };
  }

  const geraete = (n) => (n === 1 ? "Gerät" : "Geräten");

  // Ein Satz zur Verteilung (Monatsbericht); ohne gepflegtes Datum der feste Hinweis.
  function summaryLine(d) {
    if (!d || !d.dated) return "Keine Anschaffungsdaten gepflegt.";
    return `Hardwarealter: ${d.dated} von ${d.total} ${geraete(d.total)} mit Anschaffungsdatum — unter 3 Jahre: ${d.buckets.lt3}, 3 bis 5 Jahre: ${d.buckets.mid}, über 5 Jahre: ${d.buckets.gt5}`;
  }

  // Übersichtszeile des Berichts; leer ohne Daten.
  function kpiLine(d) {
    if (!d || !d.dated) return "";
    return `Hardware älter als 5 Jahre: ${d.buckets.gt5} von ${d.dated} ${geraete(d.dated)} mit Anschaffungsdatum`;
  }

  const api = { summaryLine, kpiLine, berlinToday, cleanDate, ageYears, formatAge, yearsBack, isOlderThan, bucketOf, warrantyLabel, germanDate, distribution };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuDeviceAge = api;
})(typeof window !== "undefined" ? window : globalThis);
