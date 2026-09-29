// Zitate und Signaturen aus dem Text einer eingehenden Mail abtrennen (Paket Mehrere Postfächer).
//
// Grundsatz: es geht nichts verloren. splitMail() liefert den sichtbaren neuen Text (`visible`)
// und den abgetrennten Rest (`folded`: Signatur und zitierter Vorgänger in der Reihenfolge der
// Mail); der Aufrufer speichert zusätzlich den vollständigen Originaltext. Im Zweifel wird NICHT
// gekürzt:
//   - bliebe nach dem Abtrennen nichts Sichtbares übrig, bleibt die Mail unverändert;
//   - Antworten zwischen den Zitatzeilen (Inline-Antwort) bleiben unverändert, weil der Bezug sonst
//     verloren ginge.
// Erkannt werden die Muster von Outlook (deutsch/englisch, mit Kopfblock Von/Gesendet/An),
// Gmail („Am … schrieb …:" / „On … wrote:" mit >-Zeilen, auch zweizeilig umbrochen), Apple Mail,
// Thunderbird und die üblichen Handy-Fußzeilen. Reiner Text; für Mails ohne Textteil siehe
// splitHtml().

const QUOTE_LINE = /^\s*>/;
const SEPARATOR_LINE = /^\s*[-_=*]{2,}\s*(original message|original-nachricht|urspr(?:ü|ue)ngliche nachricht|original appointment|reply message|antwortnachricht|nachricht von .{1,80}|message d'origine)\s*[-_=*]{2,}\s*$/i;
const UNDERSCORE_LINE = /^\s*_{10,}\s*$/;
const HEADER_FROM = /^\s*[*_]*\s*(von|from)\s*[*_]*\s*:[*_]*\s*\S/i;
const HEADER_SENT = /^\s*[*_]*\s*(gesendet|sent|datum|date)\s*[*_]*\s*:/i;
const HEADER_TO = /^\s*[*_]*\s*(an|to|betreff|subject)\s*[*_]*\s*:/i;
const ATTR_START = /^\s*(am|on|le)\s.{2,}/i;
const ATTR_END = /(schrieb|hat geschrieben|wrote|a écrit|a ecrit)\b.{0,160}:\s*$/i;

const GREETING = new RegExp(
  "^\\s*(" +
    "mit (?:freundlichen|besten|kollegialen|herzlichen|sonnigen|vielen) gr(?:ü|ue|u)(?:ß|ss|s)en?|" +
    "(?:freundliche|beste|viele|herzliche|liebe|sch(?:ö|oe)ne|kollegiale) gr(?:ü|ue|u)(?:ß|ss|s)e|" +
    "mit freundlichem gru(?:ß|ss)|freundlicher gru(?:ß|ss)|(?:beste|viele|herzliche|liebe)n? gru(?:ß|ss)|" +
    "mfg|lg|vg|" +
    "best regards|kind regards|warm regards|with kind regards|regards|sincerely|yours sincerely|yours faithfully|best wishes" +
  ")\\s*[,.!:;–-]*\\s*$",
  "i"
);
const MOBILE_FOOTER = /^\s*(sent from my (iphone|ipad|android|mobile|blackberry|samsung|galaxy|phone)|sent from (outlook|mail|yahoo mail|proton ?mail|gmail|my)\b.*|get outlook for (ios|android)\b.*|von meinem (iphone|ipad|android|samsung|galaxy|mobilger(?:ä|ae)t|smartphone|handy)\b.*|gesendet von (meinem|meiner) .*|gesendet mit (outlook|proton ?mail|yahoo mail|der gmx|web\.de)\b.*|holen sie sich outlook f(?:ü|ue)r .*)\s*$/i;
const SIG_DELIMITER = /^--\s?$/;

const SIGNATURE_WINDOW_LINES = 30;
const GREETING_WINDOW_NONEMPTY = 12;
const MOBILE_WINDOW_NONEMPTY = 6;

function normalize(text) {
  return String(text == null ? "" : text).replace(/\r\n?/g, "\n");
}

function isBlank(line) {
  return !line || !line.trim();
}

// „Am 12.03.2024 um 10:15 schrieb Max Muster <max@example.org>:" — steht auf einer oder (bei
// umbrochenen Zeilen) auf zwei Zeilen. Liefert die Zahl der Zeilen der Ankündigung oder 0.
function attributionLength(lines, i) {
  const a = lines[i] || "";
  if (!ATTR_START.test(a)) return 0;
  // Datum, Adresse oder <…> muss vorkommen, sonst ist es ein gewöhnlicher Satz auf „schrieb:".
  const looks = (t) => ATTR_END.test(t) && /\d|@|</.test(t);
  if (looks(a) && a.length < 400) return 1;
  const b = lines[i + 1];
  if (b != null && !isBlank(b) && !QUOTE_LINE.test(b) && looks(`${a.trim()} ${b.trim()}`) && `${a} ${b}`.length < 400) return 2;
  const c = lines[i + 2];
  if (b != null && c != null && !isBlank(b) && !isBlank(c) && !QUOTE_LINE.test(b) && !QUOTE_LINE.test(c) && looks(`${a.trim()} ${b.trim()} ${c.trim()}`)) return 3;
  return 0;
}

// Outlook-Kopfblock: „Von: …" und innerhalb der nächsten Zeilen „Gesendet:/Sent:/Datum:" sowie
// „An:/To:/Betreff:". Startet der Block mit einer Trennlinie davor, beginnt das Zitat dort.
function headerBlockAt(lines, i) {
  if (!HEADER_FROM.test(lines[i] || "")) return false;
  let sent = false;
  let to = false;
  for (let j = i + 1; j <= i + 7 && j < lines.length; j += 1) {
    if (HEADER_SENT.test(lines[j])) sent = true;
    else if (HEADER_TO.test(lines[j])) to = true;
  }
  return sent && to;
}

function separatorBefore(lines, i) {
  let k = i - 1;
  while (k >= 0 && isBlank(lines[k])) k -= 1;
  if (k >= 0 && (UNDERSCORE_LINE.test(lines[k]) || SEPARATOR_LINE.test(lines[k]))) return k;
  return i;
}

// Erste Stelle, ab der bis zum Ende der Mail nur noch Zitat steht (Outlook-Trennlinie/-Kopfblock,
// Ankündigung ohne >-Zeilen). -1, wenn es so etwas nicht gibt.
function findTailStart(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (QUOTE_LINE.test(line)) continue;
    if (SEPARATOR_LINE.test(line)) return i;
    if (headerBlockAt(lines, i)) return separatorBefore(lines, i);
    const alen = attributionLength(lines, i);
    if (alen) {
      // Folgt der Ankündigung ein >-Block, ist es das Gmail-/Thunderbird-Muster (unten behandelt).
      let k = i + alen;
      while (k < lines.length && isBlank(lines[k])) k += 1;
      if (k < lines.length && QUOTE_LINE.test(lines[k])) continue;
      if (k >= lines.length) return i; // Ankündigung ohne jeden Folgetext: nichts Sichtbares dahinter
      return i;
    }
  }
  return -1;
}

// >-Blöcke (mit ihrer Ankündigung davor). Mehrere Blöcke mit eigenem Text dazwischen = Inline-Antwort.
function findQuoteRegion(lines) {
  const runs = [];
  let i = 0;
  while (i < lines.length) {
    if (!QUOTE_LINE.test(lines[i])) { i += 1; continue; }
    let end = i;
    let k = i + 1;
    while (k < lines.length) {
      if (QUOTE_LINE.test(lines[k])) { end = k; k += 1; continue; }
      if (isBlank(lines[k])) { k += 1; continue; }
      break;
    }
    runs.push({ start: i, end });
    i = end + 1;
  }
  if (!runs.length) return null;
  const first = runs[0];
  const last = runs[runs.length - 1];
  for (let n = first.end + 1; n < last.start; n += 1) {
    const between = lines[n];
    if (!isBlank(between) && !QUOTE_LINE.test(between)) {
      // Text zwischen zwei Zitatblöcken; eine Ankündigung des zweiten Blocks zählt nicht als Antwort.
      const isAttr = attributionLength(lines, n) > 0 || (n > 0 && attributionLength(lines, n - 1) === 2);
      if (!isAttr) return { inline: true };
    }
  }
  let start = first.start;
  // Ankündigung direkt vor dem ersten Block (ein bis drei Zeilen, Leerzeilen dazwischen erlaubt).
  let p = start - 1;
  while (p >= 0 && isBlank(lines[p])) p -= 1;
  for (let back = 1; back <= 3 && p - back + 1 >= 0; back += 1) {
    const s = p - back + 1;
    if (attributionLength(lines, s) === back) { start = s; break; }
  }
  return { start, end: last.end };
}

function findSignatureStart(lines) {
  const n = lines.length;
  let best = -1;
  const consider = (idx) => { if (idx > 0 && (best === -1 || idx < best)) best = idx; };
  // „-- " (RFC 3676): letzte Fundstelle im Fensterbereich am Ende.
  for (let i = n - 1; i >= Math.max(0, n - SIGNATURE_WINDOW_LINES); i -= 1) {
    if (SIG_DELIMITER.test(lines[i])) { consider(i); break; }
  }
  // Grußformel und Handy-Fußzeile: nur, wenn nach ihr höchstens noch wenige Zeilen kommen.
  let nonEmptyAfter = 0;
  for (let i = n - 1; i >= 0; i -= 1) {
    if (isBlank(lines[i])) continue;
    nonEmptyAfter += 1;
    if (nonEmptyAfter > GREETING_WINDOW_NONEMPTY + 1) break;
    if (GREETING.test(lines[i]) && nonEmptyAfter - 1 <= GREETING_WINDOW_NONEMPTY) consider(i);
    if (MOBILE_FOOTER.test(lines[i]) && nonEmptyAfter - 1 <= MOBILE_WINDOW_NONEMPTY) consider(i);
  }
  return best;
}

function trimBlank(lines) {
  let a = 0;
  let b = lines.length;
  while (a < b && isBlank(lines[a])) a += 1;
  while (b > a && isBlank(lines[b - 1])) b -= 1;
  return lines.slice(a, b);
}

// { visible, folded } — folded ist "" wenn nichts abgetrennt wurde (visible dann der ganze Text).
function splitMail(text, { quotes = true, signature = true } = {}) {
  const original = normalize(text);
  const unchanged = { visible: original.trim(), folded: "" };
  if (!original.trim()) return unchanged;
  const lines = original.split("\n");

  // Zitat
  let region = null;
  if (quotes) {
    const tail = findTailStart(lines);
    if (tail >= 0) region = { start: tail, end: lines.length - 1 };
    else {
      const q = findQuoteRegion(lines);
      if (q && q.inline) return unchanged; // Inline-Antwort: nichts anfassen
      if (q) region = q;
    }
  }
  let keep = lines;
  let quoteLines = [];
  if (region) {
    keep = [...lines.slice(0, region.start), ...lines.slice(region.end + 1)];
    quoteLines = lines.slice(region.start, region.end + 1);
  }
  keep = trimBlank(keep);
  if (!keep.length) return unchanged; // nur Zitat: nicht kürzen

  // Signatur (am Ende des verbleibenden Textes)
  let sigLines = [];
  if (signature) {
    const s = findSignatureStart(keep);
    if (s > 0) {
      const head = trimBlank(keep.slice(0, s));
      if (head.length) {
        sigLines = trimBlank(keep.slice(s));
        keep = head;
      }
    }
  }
  const quoteText = trimBlank(quoteLines).join("\n");
  const sigText = sigLines.join("\n");
  if (!quoteText && !sigText) return unchanged;
  // Reihenfolge wie in der Mail: liegt das Zitat vor dem sichtbaren Rest (Bottom-Posting), zuerst
  // das Zitat; sonst zuerst die Signatur.
  const quoteFirst = !!region && lines.slice(region.end + 1).some((l) => !isBlank(l));
  const parts = quoteFirst ? [quoteText, sigText] : [sigText, quoteText];
  return { visible: keep.join("\n").trim(), folded: parts.filter(Boolean).join("\n\n") };
}

// Mails ohne Textteil: der Zitatbehälter des HTML (Gmail, Outlook, Yahoo, Thunderbird) markiert die
// Grenze eindeutig, dann bleibt nur die Signatur im Text zu suchen.
const HTML_QUOTE_START = /<(?:div|blockquote|hr|table|p)\b[^>]*(?:gmail_quote|gmail_extra|divRplyFwdMsg|appendonsend|yahoo_quoted|moz-cite-prefix|OutlookMessageHeader|x_gmail_quote|WordSection2)[^>]*>|<blockquote\b/i;

function splitHtml(html, htmlToText) {
  const src = String(html || "");
  const full = htmlToText(src);
  const m = HTML_QUOTE_START.exec(src);
  if (!m || m.index === 0) return { full, ...splitMail(full) };
  const head = htmlToText(src.slice(0, m.index));
  if (!head.trim()) return { full, visible: full.trim(), folded: "" };
  const tail = htmlToText(src.slice(m.index));
  const sig = splitMail(head, { quotes: false });
  const folded = [sig.folded, tail].filter((s) => s && s.trim()).join("\n\n");
  return { full, visible: sig.visible, folded };
}

module.exports = { splitMail, splitHtml, findSignatureStart, attributionLength };
