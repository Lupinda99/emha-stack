// shared/format.js -- zentrale Zahlen-/Datums-/Prozentformatierung (de-DE, Europe/Berlin).
// Klassisches Skript (kein Modul), lädt im <head> nach shared/links.js (Bauregel 5) -- die
// App-Marke steht dann schon fest, format.js braucht sie zwar nicht, aber die Reihenfolge bleibt
// einheitlich. Ersetzt app-eigene fmtDate/fmtPct & Co: eine Quelle für "24.09.2026" / "24.09.2026,
// 20:37" statt je Datei eigener toLocaleString-Optionen (Fallen: Standard-toLocaleString liefert
// zweistellige, nicht führend genullte Werte wie "28.9.2026" bzw. "26.09.26" mit dateStyle:"short";
// .toFixed() kennt kein Komma als Dezimaltrenner -- Design-Runde 2026-09-28, Paket d1-apps).
//
// Robust gegen null/undefined/leere Strings/ungültige Daten: liefert dann "—" statt "Invalid Date"
// oder "NaN" -- ein Bindestrich allein wäre laut Glossar zu wenig, das Gedankenstrich-Zeichen ist
// hier bewusst dasselbe wie die bestehenden app-eigenen Formatierer schon nutzen.
(function () {
  "use strict";

  const LOCALE = "de-DE";
  const TIME_ZONE = "Europe/Berlin";
  const DASH = "—";

  function toDate(value) {
    if (value == null || value === "") return null;
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function toNumber(value) {
    if (value == null || value === "") return null;
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? n : null;
  }

  // Datum ohne Uhrzeit: "24.09.2026".
  function date(value) {
    const d = toDate(value);
    if (!d) return DASH;
    return d.toLocaleDateString(LOCALE, { timeZone: TIME_ZONE, day: "2-digit", month: "2-digit", year: "numeric" });
  }

  // Datum + Uhrzeit ohne Sekunden: "24.09.2026, 20:37" (Standardfall laut Glossar).
  function dateTime(value) {
    const d = toDate(value);
    if (!d) return DASH;
    return d.toLocaleString(LOCALE, {
      timeZone: TIME_ZONE,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  // Datum + Uhrzeit mit Sekunden: nur für Protokolle/Monitoring-Logs (Glossar).
  function dateTimeSeconds(value) {
    const d = toDate(value);
    if (!d) return DASH;
    return d.toLocaleString(LOCALE, {
      timeZone: TIME_ZONE,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  // Zahl mit deutschem Tausender-/Dezimaltrenner. `opts` reicht wie gehabt an Intl durch
  // (z. B. { maximumFractionDigits: 1 }), wenn eine Stelle abweichen muss.
  function number(value, opts) {
    const n = toNumber(value);
    if (n == null) return DASH;
    return n.toLocaleString(LOCALE, opts || undefined);
  }

  // Prozentwert (bereits 0-100, kein Bruch) mit Komma und "%": percent(99.9) -> "99,9 %".
  // `opts.digits` (Default 1) legt feste Nachkommastellen fest, z. B. { digits: 0 }.
  function percent(value, opts) {
    const n = toNumber(value);
    if (n == null) return DASH;
    const digits = opts && typeof opts.digits === "number" ? opts.digits : 1;
    const formatted = n.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
    return `${formatted} %`;
  }

  // Grobe, relative Angabe ("vor 5 Minuten", "in 2 Stunden") für Stellen, an denen die genaue
  // Uhrzeit zweitrangig ist. `now` ist optional (Test-Zeitpunkt); ohne Intl.RelativeTimeFormat
  // (ältere Browser) fällt sie auf dateTime() zurück statt zu brechen.
  const RTF = typeof Intl.RelativeTimeFormat === "function" ? new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" }) : null;
  const UNITS = [
    ["year", 365 * 24 * 3600],
    ["month", 30 * 24 * 3600],
    ["day", 24 * 3600],
    ["hour", 3600],
    ["minute", 60],
  ];

  function relative(value, now) {
    const d = toDate(value);
    if (!d) return DASH;
    const base = toDate(now) || new Date();
    const seconds = Math.round((d.getTime() - base.getTime()) / 1000);
    if (Math.abs(seconds) < 45) return "gerade eben";
    if (!RTF) return dateTime(value);
    for (const [unit, secs] of UNITS) {
      if (Math.abs(seconds) >= secs || unit === "minute") {
        return RTF.format(Math.round(seconds / secs), unit);
      }
    }
    return dateTime(value);
  }

  // Kennung als Markup (ID-R2, Welle 5): <span class="ident">T-1011</span>. Der Wert wird maskiert (HTML-sicher);
  // leer → „—“. Wer ein Element braucht: identEl().
  function escapeHtml(value) {
    return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function ident(value) {
    if (value == null || String(value).trim() === "") return DASH;
    return '<span class="ident">' + escapeHtml(String(value).trim()) + "</span>";
  }
  function identEl(value) {
    const el = document.createElement("span");
    if (value == null || String(value).trim() === "") {
      el.textContent = DASH;
      return el;
    }
    el.className = "ident";
    el.textContent = String(value).trim();
    return el;
  }

  window.stackFormat = { date, dateTime, dateTimeSeconds, number, percent, relative, ident, identEl };
})();
