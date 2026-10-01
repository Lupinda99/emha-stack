"use strict";
// Geheimnis-Scrubber (P8 "wissen-aus-ticket"): entfernt aus Ticket-Texten, was nie in die
// Wissensdatenbank gehört, BEVOR der Text tickets verlässt (lib/know-entry.js). Ein im Ticket
// stehen gebliebenes Passwort darf weder das Modell in know sehen noch in einem später geöffneten
// Eintrag auftauchen. Reine Funktionen, kein Netz, keine Datenbank.
//
// Bewusst enger als know/public/sensitiveData.js (dort eine Warnung vor dem KI-Aufruf, die auch
// IP-Adressen meldet): hier wird wirklich ersetzt, deshalb dürfen normale Sätze, Hostnamen, IPs,
// Ticketnummern, E-Mail-Adressen, UUIDs und Dateinamen nie getroffen werden. Im Zweifel gilt: ein
// echtes Geheimnis weniger zu übersehen ist wichtiger als ein Wort zu viel, aber jede Erkennung
// verlangt ein Merkmal, das ein normales Wort nicht hat (Ziffer, Sonderzeichen, Länge, Zufälligkeit).
//
// Rückgabe: { text, redactions: [{ kind, preview }] }. `preview` zeigt die Stelle OHNE den Wert
// (z. B. "Passwort: [entfernt]") und taugt für die Bestätigung im Browser.
const REDACTED = "[entfernt]";

const KEYWORD = "(?:passwort|password|passwd|pwd|pw|kennwort|passphrase|pin|secret|token|api[-_ ]?key|apikey)";
// Schlüsselwort nie mitten in einem Wort ("Passwortrichtlinie", "Spinner"), wohl aber nach "_" oder
// "-" (SMTP_PASSWORD, WLAN-Passwort).
const KW_START = "(?<![A-Za-z0-9])";
const KW_END = "(?![A-Za-z0-9])";

const PEM_RE = /-----BEGIN ([A-Z0-9 ]+)-----[\s\S]*?(?:-----END \1-----|$)/g;
const URL_CREDENTIALS_RE = /\b([a-z][a-z0-9+.-]*):\/\/([^\s:@/?#]+):([^\s@/?#]+)@([^\s/?#]+)/gi;
// Schlüsselwort + Trenner (":" oder "=") + Wert. Nur Leerzeichen/Tabs zwischen Trenner und Wert,
// sonst fräße "Passwort:" am Zeilenende die nächste Zeile. Ein Füllwort davor ist erlaubt
// ("Kennwort neu: …", "Das Passwort lautet: …" — Review Welle C).
const SEPARATED_RE = new RegExp(`${KW_START}(${KEYWORD})${KW_END}((?:[ \\t]+(?:lautet|ist|war|jetzt|neu|alt|aktuell))?["']?[ \\t]*[:=][ \\t]*)("[^"\\r\\n]*"|'[^'\\r\\n]*'|\\S+)`, "gi");
// "PIN 4711", "Passwort ist Abc123!": Trenner nur Leerzeichen; der Wert muss dann wie ein Geheimnis
// aussehen, sonst wäre "Das Passwort wurde zurückgesetzt" ein Treffer.
const SPACED_RE = new RegExp(`${KW_START}(${KEYWORD})${KW_END}((?:[ \\t]+(?:lautet|ist|war|jetzt|neu))?[ \\t]+)(\\S+)`, "gi");
const LICENSE_RE = /(?<![A-Za-z0-9-])[A-Za-z0-9]{5}(?:-[A-Za-z0-9]{5}){4}(?![A-Za-z0-9-])/g;
// Formate mit eindeutigem Kennzeichen, auch unter 24 Zeichen.
const KNOWN_FORMATS = [
  { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, label: "Token (JWT)" },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, label: "Zugriffsschlüssel (AWS)" },
  { re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, label: "Zugriffstoken (GitHub)" },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, label: "Zugriffstoken (Slack)" },
];
const TOKEN_SPLIT_RE = /[^\s"'<>()[\]{},;|]+/g;

// Nach dem Doppelpunkt kein Wert, sondern Fortsetzung des Satzes ("Passwort: wurde geändert").
const STOPWORDS = new Set([
  "wurde", "wird", "ist", "war", "sind", "neu", "geändert", "geaendert", "zurückgesetzt", "zurueckgesetzt", "gesetzt",
  "abgelaufen", "falsch", "richtig", "korrekt", "vergessen", "bekannt", "unbekannt", "nicht", "kein", "keine", "leer",
  "der", "die", "das", "den", "dem", "ein", "eine", "und", "oder", "für", "fuer", "siehe", "im", "in", "an", "auf", "von",
  "vom", "zu", "zum", "zur", "mit", "ohne", "bitte", "wie", "bei", "laut", "per", "via", "the", "is", "was", "not",
  "reset", "changed", "expired", "wrong", "correct", "none", "null", "n/a",
]);
const PLACEHOLDER_RE = /^(?:\*+|•+|x{3,}|\.{2,}|-+|—+|\?+|\[[^\]]*\]|<[^>]*>|\{[^}]*\})$/i;
const DATE_RE = /^(?:\d{1,2}\.\d{1,2}\.(?:\d{2}|\d{4})|\d{4}-\d{2}-\d{2})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Satzzeichen am Ende gehören zum Satz, nicht zum Wert ("Passwort: Abc123, danach …"). "!" und "?"
// bleiben im Wert: sie kommen in Passwörtern vor, und ein übrig gebliebenes Zeichen verriete mehr,
// als es der Lesbarkeit nützt.
function splitTrailing(token) {
  const m = /^([\s\S]*?)([.,;:)]*)$/.exec(token);
  return { core: m[1], tail: m[2] };
}

function isPlaceholder(value) {
  const v = String(value).trim();
  return v === "" || PLACEHOLDER_RE.test(v);
}

// Wert ohne Anführungszeichen, der nach "Passwort ist …" wie ein Geheimnis aussieht.
function looksLikeSecretValue(core) {
  const t = core.replace(/^["'(]+|["')!?]+$/g, "");
  if (t.length < 4 || isPlaceholder(t) || DATE_RE.test(t)) return false;
  return /\d/.test(t) || /[!@#$%^&*+=§€~|]/.test(t);
}

function countOf(s, re) {
  const m = s.match(re);
  return m ? m.length : 0;
}

// Ein zusammenhängender Block ohne Trennzeichen: sieht er zufällig aus statt nach einem Wort,
// einem Bezeichner oder einer Jahreszahl im Dateinamen?
function blobLooksRandom(blob) {
  const digits = countOf(blob, /\d/g);
  const upper = countOf(blob, /[A-Z]/g);
  const lower = countOf(blob, /[a-z]/g);
  const letters = upper + lower;
  if (letters < 4) return false;
  if (digits === 0) return lower >= 3 && upper >= 4 && upper / letters >= 0.3; // zufällige Groß-/Kleinbuchstaben
  if (upper && lower) return digits >= 2 && upper / letters >= 0.25; // camelCase mit Jahreszahl hat zu wenig Großbuchstaben
  return digits >= 3 && countOf(blob, /\d+/g) >= 2; // nur Klein- oder nur Großbuchstaben: Ziffern über den Block verstreut
}

// ≥ 24 Zeichen Base64/Hex ohne Leerzeichen. Alles mit "." ":" "@" (Dateinamen, Hostnamen, Adressen,
// URLs, MAC/IPv6) fällt schon am Zeichensatz heraus; UUIDs, reine Ziffernfolgen, Pfade und
// Bezeichner aus kurzen Wörtern ausdrücklich hier.
function isRandomToken(token) {
  if (token.length < 24 || !/^[A-Za-z0-9+/=_-]+$/.test(token)) return false;
  if (UUID_RE.test(token) || /^\d+$/.test(token) || token.startsWith("/")) return false;
  if (/^[0-9a-fA-F]+$/.test(token)) return /\d/.test(token) && /[a-fA-F]/.test(token);
  if (token.includes("+") || /={1,2}$/.test(token)) return /\d/.test(token) || (/[a-z]/.test(token) && /[A-Z]/.test(token));
  const longest = token.split(/[_/-]+/).reduce((a, b) => (b.length > a.length ? b : a), "");
  return longest.length >= 16 && blobLooksRandom(longest);
}

function scrub(input) {
  let text = typeof input === "string" ? input : "";
  const redactions = [];
  const add = (kind, preview) => redactions.push({ kind, preview });

  // 1. PEM-Blöcke (auch abgeschnitten, ohne Ende: dann bis zum Textende).
  text = text.replace(PEM_RE, (_m, label) => {
    add("pem", `PEM-Block (${label.trim()})`);
    return REDACTED;
  });

  // 2. Zugangsdaten in URLs: scheme://benutzer:passwort@host
  text = text.replace(URL_CREDENTIALS_RE, (_m, scheme, _user, _pass, host) => {
    add("url-zugang", `${scheme}://${REDACTED}@${host}`);
    return `${scheme}://${REDACTED}@${host}`;
  });

  // 3. Formate mit eindeutigem Kennzeichen.
  for (const { re, label } of KNOWN_FORMATS) {
    text = text.replace(re, (m) => {
      add("zeichenkette", `${label}, ${m.length} Zeichen`);
      return REDACTED;
    });
  }

  // 4. Stichwort + ":" / "=" + Wert.
  text = text.replace(SEPARATED_RE, (whole, keyword, sep, value) => {
    const quote = value[0] === '"' || value[0] === "'" ? value[0] : "";
    if (quote) {
      const inner = value.slice(1, -1);
      if (isPlaceholder(inner)) return whole;
      add("zugangsdaten", `${keyword}${sep.trim()} ${quote}${REDACTED}${quote}`);
      return `${keyword}${sep}${quote}${REDACTED}${quote}`;
    }
    if (isPlaceholder(value)) return whole;
    const { core, tail } = splitTrailing(value);
    if (isPlaceholder(core) || STOPWORDS.has(core.toLowerCase())) return whole;
    add("zugangsdaten", `${keyword}${sep.trim()} ${REDACTED}`);
    return `${keyword}${sep}${REDACTED}${tail}`;
  });

  // 5. Stichwort + Leerzeichen + Wert, der wie ein Geheimnis aussieht.
  text = text.replace(SPACED_RE, (whole, keyword, gap, value) => {
    const { core, tail } = splitTrailing(value);
    if (!looksLikeSecretValue(core)) return whole;
    add("zugangsdaten", `${keyword}${gap.replace(/[ \t]+/g, " ")}${REDACTED}`);
    return `${keyword}${gap}${REDACTED}${tail}`;
  });

  // 6. Lizenzschlüssel: fünf Blöcke zu je fünf Zeichen, mit mindestens einer Ziffer.
  text = text.replace(LICENSE_RE, (m) => {
    if (!/\d/.test(m)) return m;
    add("lizenzschluessel", "Lizenzschlüssel (5×5 Blöcke)");
    return REDACTED;
  });

  // 7. Lange zufällige Zeichenketten.
  text = text.replace(TOKEN_SPLIT_RE, (tok) => {
    const [, core, tail] = /^([\s\S]*?)([.:!?]*)$/.exec(tok);
    if (!isRandomToken(core)) return tok;
    add("zeichenkette", `Zeichenkette (${core.length} Zeichen)`);
    return `${REDACTED}${tail}`;
  });

  return { text, redactions };
}

// Titel, Beschreibung und die Kommentartexte eines Ticket-Auszugs (Nutzlast von
// lib/know-entry.createFromTicket). Alles andere (Autor, Kunde, Ticketnummer, Verweise) bleibt
// unverändert; die Eingabe wird nicht verändert.
function scrubTicketPayload(payload) {
  const src = payload || {};
  const redactions = [];
  const take = (value) => {
    const r = scrub(value);
    redactions.push(...r.redactions);
    return r.text;
  };
  const out = { ...src };
  if (typeof src.title === "string") out.title = take(src.title);
  if (typeof src.description === "string") out.description = take(src.description);
  if (Array.isArray(src.comments)) {
    out.comments = src.comments.map((c) => (c && typeof c.body === "string" ? { ...c, body: take(c.body) } : c));
  }
  return { payload: out, redactions };
}

module.exports = { scrub, scrubTicketPayload, REDACTED };
