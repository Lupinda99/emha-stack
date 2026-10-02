// Kleiner YAML-Leser für docker-compose.yml und das Staging-Overlay (Paket netz, 2026-10-02).
//
// Warum kein npm-Paket: die modulübergreifenden Tests (scripts/ci.sh) laufen in node:24-alpine nur mit
// den Node-Bordmitteln, ohne node_modules. Gelesen wird die Teilmenge, die Compose-Dateien nutzen:
// Block-Mappings und -Sequenzen (auch „- schlüssel: wert"), Blockskalare (| und >, mit - und +),
// einzeilige Flow-Sammlungen ([…], {…}), Skalare (plain, "…", '…'), Kommentare, Anker/Aliase,
// Merge-Schlüssel (<<) und Tags (!override, !reset → Tagged). Alles andere — mehrzeilige plain- oder
// Anführungszeichen-Skalare, Flow über mehrere Zeilen, Einrückungsangaben (|2), doppelte Schlüssel,
// Tabulatoren in der Einrückung — bricht mit Zeilennummer ab, statt still etwas Falsches zu liefern.
// Die CI vergleicht das Ergebnis zusätzlich mit `docker compose config` (pruefen.js --compose-json).
"use strict";

class Tagged {
  constructor(tag, value) {
    this.tag = tag;
    this.value = value;
  }
}

class YamlError extends Error {
  constructor(message, line) {
    super(line ? `Zeile ${line}: ${message}` : message);
    this.name = "YamlError";
    this.line = line || 0;
  }
}

const isSeqItem = (t) => t === "-" || t.startsWith("- ");
const PROP_RE = /^([&!])([^\s,[\]{}]*)/;
const BLOCK_RE = /^([|>])([-+]?)(?:[ ]+#.*)?$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const BOM = String.fromCharCode(0xfeff);

// YAML-1.2-Kernschema für plain-Skalare: null, bool, int, float — sonst Zeichenkette.
function resolvePlain(s) {
  if (/^(?:null|Null|NULL|~)$/.test(s)) return null;
  if (/^(?:true|True|TRUE)$/.test(s)) return true;
  if (/^(?:false|False|FALSE)$/.test(s)) return false;
  if (/^[-+]?[0-9]+$/.test(s)) return Number.parseInt(s, 10);
  if (/^0o[0-7]+$/.test(s)) return Number.parseInt(s.slice(2), 8);
  if (/^0x[0-9a-fA-F]+$/.test(s)) return Number.parseInt(s.slice(2), 16);
  if (/^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/.test(s)) return Number(s);
  if (/^[-+]?\.(?:inf|Inf|INF)$/.test(s)) return s.startsWith("-") ? -Infinity : Infinity;
  if (/^\.(?:nan|NaN|NAN)$/.test(s)) return NaN;
  return s;
}

const ESCAPES = {
  "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b",
  " ": " ", '"': '"', "/": "/", "\\": "\\",
  N: String.fromCharCode(0x85), _: String.fromCharCode(0xa0), L: String.fromCharCode(0x2028), P: String.fromCharCode(0x2029),
};
const HEX_LEN = { x: 2, u: 4, U: 8 };

function parse(text) {
  const rawLines = String(text).replace(new RegExp(`^${BOM}`), "").split(/\r?\n/);
  const lines = [];
  rawLines.forEach((raw, i) => {
    const no = i + 1;
    if (/^[ ]*\t/.test(raw)) throw new YamlError("Tabulator in der Einrückung", no);
    if (/^\s*(?:#.*)?$/.test(raw)) return; // leer oder nur Kommentar
    if (raw === "---" && lines.length === 0) return;
    if (raw === "---" || raw === "...") throw new YamlError("mehrere Dokumente werden nicht unterstützt", no);
    if (/^%/.test(raw)) throw new YamlError("Direktiven werden nicht unterstützt", no);
    const indent = raw.length - raw.trimStart().length;
    lines.push({ indent, text: raw.slice(indent).replace(/\s+$/, ""), no });
  });

  const anchors = new Map();
  let pos = 0;

  // --- Zeichenweiser Leser für Werte auf einer Zeile (Skalare, Flow-Sammlungen) ------------------
  class Cursor {
    constructor(s, no) {
      this.s = s;
      this.i = 0;
      this.no = no;
    }
    peek(k = 0) { return this.s[this.i + k]; }
    eof() { return this.i >= this.s.length; }
    rest() { return this.s.slice(this.i); }
    skipSpaces() { while (this.s[this.i] === " ") this.i++; }
    atComment() { return this.s[this.i] === "#" && (this.i === 0 || this.s[this.i - 1] === " "); }
    fail(msg) { throw new YamlError(msg, this.no); }

    // &anker und !tag vor einem Wert, in beliebiger Reihenfolge.
    props() {
      let anchor = null;
      let tag = null;
      for (;;) {
        this.skipSpaces();
        const m = PROP_RE.exec(this.rest());
        if (!m) break;
        const after = this.s[this.i + m[0].length];
        if (after !== undefined && after !== " " && after !== "," && after !== "]" && after !== "}") break;
        if (m[1] === "&") {
          if (!m[2]) this.fail("Anker ohne Namen");
          if (anchor) this.fail("zwei Anker an einem Wert");
          anchor = m[2];
        } else {
          if (tag) this.fail("zwei Tags an einem Wert");
          tag = m[1] + m[2];
        }
        this.i += m[0].length;
      }
      return { anchor, tag };
    }

    // ctx: "block" (Rest einer Blockzeile), "flow" (in […]/{…}), "key" (Schlüssel in {…}).
    value(ctx) {
      const { anchor, tag } = this.props();
      this.skipSpaces();
      let v;
      const c = this.peek();
      if (c === undefined || this.atComment() || (ctx !== "block" && (c === "," || c === "]" || c === "}"))) {
        v = null;
      } else if (c === "*") {
        if (anchor || tag) this.fail("Alias mit Anker oder Tag");
        const m = /^\*([^\s,[\]{}]+)/.exec(this.rest());
        if (!m) this.fail("Alias ohne Namen");
        if (!anchors.has(m[1])) this.fail(`unbekannter Anker „${m[1]}"`);
        this.i += m[0].length;
        return anchors.get(m[1]);
      } else if (c === "[") {
        v = this.flowSeq();
      } else if (c === "{") {
        v = this.flowMap();
      } else if (c === '"') {
        v = this.doubleQuoted();
      } else if (c === "'") {
        v = this.singleQuoted();
      } else if (c === "|" || c === ">") {
        this.fail(ctx === "block" ? "Blockskalar mit Einrückungsangabe oder Text dahinter wird nicht unterstützt" : `„${c}" in einer Flow-Sammlung`);
      } else {
        v = this.plain(ctx);
      }
      if (tag) v = new Tagged(tag, v);
      if (anchor) anchors.set(anchor, v);
      return v;
    }

    plain(ctx) {
      const start = this.i;
      const c = this.peek();
      if ("@`%".includes(c)) this.fail(`„${c}" darf keinen Wert beginnen`);
      if ((c === "-" || c === "?" || c === ":") && (this.peek(1) === undefined || this.peek(1) === " ")) {
        this.fail(`„${c} " an dieser Stelle wird nicht unterstützt`);
      }
      if (ctx !== "block" && ",[]{}".includes(c)) this.fail(`unerwartetes „${c}"`);
      while (!this.eof()) {
        const ch = this.peek();
        if (ch === "#" && this.s[this.i - 1] === " ") break;
        if (ch === ":" && (this.peek(1) === undefined || this.peek(1) === " " || (ctx !== "block" && ",[]{}".includes(this.peek(1))))) {
          if (ctx === "key") break;
          this.fail("„: \" in einem Wert (fehlen Anführungszeichen?)");
        }
        if (ctx !== "block" && ",[]{}".includes(ch)) break;
        this.i++;
      }
      return resolvePlain(this.s.slice(start, this.i).trim());
    }

    doubleQuoted() {
      this.i++; // "
      let out = "";
      for (;;) {
        if (this.eof()) this.fail("Zeichenkette ohne schließendes \" (mehrzeilig wird nicht unterstützt)");
        const ch = this.s[this.i++];
        if (ch === '"') return out;
        if (ch !== "\\") {
          out += ch;
          continue;
        }
        const e = this.s[this.i++];
        if (e === undefined) this.fail("\\ am Zeilenende (mehrzeilig wird nicht unterstützt)");
        if (Object.prototype.hasOwnProperty.call(ESCAPES, e)) {
          out += ESCAPES[e];
        } else if (Object.prototype.hasOwnProperty.call(HEX_LEN, e)) {
          const hex = this.s.slice(this.i, this.i + HEX_LEN[e]);
          if (!new RegExp(`^[0-9a-fA-F]{${HEX_LEN[e]}}$`).test(hex)) this.fail(`ungültige Escape-Sequenz \\${e}${hex}`);
          out += String.fromCodePoint(Number.parseInt(hex, 16));
          this.i += HEX_LEN[e];
        } else {
          this.fail(`unbekannte Escape-Sequenz \\${e}`);
        }
      }
    }

    singleQuoted() {
      this.i++; // '
      let out = "";
      for (;;) {
        if (this.eof()) this.fail("Zeichenkette ohne schließendes ' (mehrzeilig wird nicht unterstützt)");
        const ch = this.s[this.i++];
        if (ch !== "'") {
          out += ch;
          continue;
        }
        if (this.s[this.i] === "'") {
          out += "'";
          this.i++;
          continue;
        }
        return out;
      }
    }

    flowSeq() {
      this.i++; // [
      const out = [];
      for (;;) {
        this.skipSpaces();
        if (this.eof()) this.fail("Flow-Sequenz ohne schließendes ] (mehrzeilig wird nicht unterstützt)");
        if (this.peek() === "]") {
          this.i++;
          return out;
        }
        out.push(this.value("flow"));
        this.skipSpaces();
        const c = this.peek();
        if (c === ",") {
          this.i++;
        } else if (c === "]") {
          this.i++;
          return out;
        } else {
          this.fail(c === ":" ? "Mappings in Flow-Sequenzen werden nicht unterstützt" : "in einer Flow-Sequenz fehlt „,\" oder „]\"");
        }
      }
    }

    flowMap() {
      this.i++; // {
      const out = {};
      for (;;) {
        this.skipSpaces();
        if (this.eof()) this.fail("Flow-Mapping ohne schließendes } (mehrzeilig wird nicht unterstützt)");
        if (this.peek() === "}") {
          this.i++;
          return out;
        }
        const key = this.value("key");
        if (typeof key === "object" && key !== null) this.fail("Sammlung als Schlüssel");
        const name = key === null ? "" : String(key);
        if (name === "<<") this.fail("Merge-Schlüssel in Flow-Mappings werden nicht unterstützt");
        this.skipSpaces();
        let v = null;
        if (this.peek() === ":") {
          this.i++;
          v = this.value("flow");
          this.skipSpaces();
        }
        setKey(out, name, v, this.no);
        const c = this.peek();
        if (c === ",") {
          this.i++;
        } else if (c === "}") {
          this.i++;
          return out;
        } else {
          this.fail("in einem Flow-Mapping fehlt „,\" oder „}\"");
        }
      }
    }
  }

  function setKey(obj, key, value, no) {
    if (FORBIDDEN_KEYS.has(key)) throw new YamlError(`Schlüssel „${key}" ist nicht erlaubt`, no);
    if (Object.prototype.hasOwnProperty.call(obj, key)) throw new YamlError(`doppelter Schlüssel „${key}"`, no);
    obj[key] = value;
  }

  // Wert auf einer Zeile (nach „schlüssel:" oder „- "). Darf nur noch von einem Kommentar gefolgt sein.
  function inlineValue(s, no) {
    const cur = new Cursor(s, no);
    const v = cur.value("block");
    cur.skipSpaces();
    if (!cur.eof() && !cur.atComment()) throw new YamlError(`unerwarteter Text nach dem Wert: „${cur.rest()}"`, no);
    return v;
  }

  // Blockskalar ab der Zeile nach dem Kopf (| oder >, Chomping - / +) aus den Rohzeilen — dort zählen
  // Leer- und #-Zeilen mit. Faltung und Chomping wie YAML 1.2 (und js-yaml).
  function blockScalar(style, chomp, parentIndent, headerNo) {
    let textIndent = null;
    let result = "";
    let emptyLines = 0;
    let didRead = false;
    let moreIndented = false;
    let i = headerNo; // Index der Rohzeile nach dem Kopf (headerNo ist 1-basiert)
    for (; i < rawLines.length; i++) {
      const raw = rawLines[i];
      if (/^ *$/.test(raw)) {
        if (textIndent !== null && raw.length > textIndent) throw new YamlError("Blockskalar: Zeile nur aus Leerzeichen, tiefer als der Inhalt", i + 1);
        emptyLines++;
        continue;
      }
      const ind = raw.length - raw.replace(/^ +/, "").length;
      if (textIndent === null) {
        if (ind <= parentIndent) break;
        textIndent = ind;
        if (rawLines.slice(headerNo, i).some((l) => l.length > textIndent)) {
          throw new YamlError("Blockskalar: Leerzeile mit mehr Leerzeichen als der Inhalt", i + 1);
        }
      } else if (ind < textIndent) {
        if (ind <= parentIndent || raw[ind] === "#") break; // Ende des Blocks (weniger eingerückter Kommentar ebenso)
        throw new YamlError("Blockskalar: Zeile weniger eingerückt als der Inhalt", i + 1);
      }
      const line = raw.slice(textIndent);
      if (style === ">") {
        if (/^[ \t]/.test(line)) {
          moreIndented = true;
          result += "\n".repeat(didRead ? 1 + emptyLines : emptyLines);
        } else if (moreIndented) {
          moreIndented = false;
          result += "\n".repeat(emptyLines + 1);
        } else if (emptyLines === 0) {
          if (didRead) result += " ";
        } else {
          result += "\n".repeat(emptyLines);
        }
      } else {
        result += "\n".repeat(didRead ? 1 + emptyLines : emptyLines);
      }
      result += line;
      didRead = true;
      emptyLines = 0;
    }
    if (chomp === "+") result += "\n".repeat(didRead ? 1 + emptyLines : emptyLines);
    else if (chomp === "" && didRead) result += "\n";
    while (pos < lines.length && lines[pos].no <= i) pos++; // Zeilen des Blocks sind verbraucht
    return result;
  }

  // Schlüssel einer Blockzeile: plain oder in Anführungszeichen, gefolgt von „:" und Leerzeichen/Zeilenende.
  function splitKey(line) {
    const t = line.text;
    if (t[0] === '"' || t[0] === "'") {
      const cur = new Cursor(t, line.no);
      const key = t[0] === '"' ? cur.doubleQuoted() : cur.singleQuoted();
      cur.skipSpaces();
      if (cur.peek() !== ":" || (cur.peek(1) !== undefined && cur.peek(1) !== " ")) {
        throw new YamlError("nach dem Schlüssel fehlt „:\"", line.no);
      }
      return { key, rest: t.slice(cur.i + 1).trim() };
    }
    if (/^[&*!|>[\]{},#@`%]/.test(t)) throw new YamlError(`Schlüssel erwartet, gefunden „${t}"`, line.no);
    const m = /^(.*?)\s*:(?: |$)/.exec(t);
    if (!m || /\s#/.test(m[1])) throw new YamlError(`Schlüssel erwartet, gefunden „${t}"`, line.no);
    return { key: m[1], rest: t.slice(m[0].length).trim() };
  }

  // Nach „schlüssel:" bzw. „- ": Blockskalar, Wert auf der Zeile oder (nur Anker/Tag/nichts) Block darunter.
  function valueAfter(rest, parentIndent, no, compactSeqAllowed) {
    const cur = new Cursor(rest, no);
    const { anchor, tag } = cur.props();
    cur.skipSpaces();
    const remainder = cur.rest();
    let v;
    const block = BLOCK_RE.exec(remainder);
    if (block) {
      v = blockScalar(block[1], block[2], parentIndent, no);
    } else if (remainder && !cur.atComment()) {
      if ((anchor || tag) && remainder[0] === "*") throw new YamlError("Alias mit Anker oder Tag", no);
      v = inlineValue(remainder, no);
    } else {
      v = null;
      const next = lines[pos];
      if (next && next.indent > parentIndent) v = node(next.indent);
      else if (compactSeqAllowed && next && next.indent === parentIndent && isSeqItem(next.text)) v = seq(parentIndent);
    }
    if (tag) v = new Tagged(tag, v);
    if (anchor) anchors.set(anchor, v);
    return v;
  }

  function noContinuation(indent) {
    const next = lines[pos];
    if (next && next.indent > indent) throw new YamlError("mehrzeilige Werte werden nicht unterstützt", next.no);
  }

  function node(indent) {
    return isSeqItem(lines[pos].text) ? seq(indent) : map(indent);
  }

  function map(indent) {
    const out = {};
    const merges = [];
    let sawMerge = false;
    while (pos < lines.length) {
      const line = lines[pos];
      if (line.indent < indent) break;
      if (line.indent > indent) throw new YamlError("unerwartete Einrückung", line.no);
      if (isSeqItem(line.text)) throw new YamlError("Sequenz-Eintrag in einem Mapping", line.no);
      const { key, rest } = splitKey(line);
      pos++;
      const value = valueAfter(rest, indent, line.no, true);
      if (value === null || typeof value !== "object") noContinuation(indent);
      if (key === "<<") {
        if (sawMerge) throw new YamlError("doppelter Schlüssel „<<\"", line.no);
        sawMerge = true;
        for (const m of Array.isArray(value) ? value : [value]) {
          if (!m || typeof m !== "object" || Array.isArray(m) || m instanceof Tagged) {
            throw new YamlError("<< erwartet ein Mapping (Alias)", line.no);
          }
          merges.push(m);
        }
        continue;
      }
      setKey(out, key, value, line.no);
    }
    // Merge: ausdrücklich gesetzte Schlüssel gewinnen, unter den Quellen die zuerst genannte.
    for (const m of merges) {
      for (const [k, v] of Object.entries(m)) if (!Object.prototype.hasOwnProperty.call(out, k)) out[k] = v;
    }
    return out;
  }

  function seq(indent) {
    const out = [];
    while (pos < lines.length) {
      const line = lines[pos];
      if (line.indent < indent) break;
      if (line.indent > indent) throw new YamlError("unerwartete Einrückung", line.no);
      if (!isSeqItem(line.text)) break; // nächster Schlüssel des Eltern-Mappings (kompakte Sequenz)
      const after = line.text === "-" ? "" : line.text.slice(2);
      const content = after.trimStart();
      const contentIndent = indent + 2 + (after.length - content.length);
      if (content && !/^[&!*"'[{|>#]/.test(content) && /^.*?:(?: |$)/.test(content) && !/^-( |$)/.test(content)) {
        // „- schlüssel: wert": ein Mapping, dessen erste Zeile hier beginnt.
        lines[pos] = { indent: contentIndent, text: content, no: line.no };
        out.push(map(contentIndent));
        continue;
      }
      if (isSeqItem(content)) {
        lines[pos] = { indent: contentIndent, text: content, no: line.no };
        out.push(seq(contentIndent));
        continue;
      }
      pos++;
      const v = valueAfter(content, indent, line.no, false);
      if (v === null || typeof v !== "object") noContinuation(indent);
      out.push(v);
    }
    return out;
  }

  if (lines.length === 0) return null;
  if (lines[0].indent !== 0) throw new YamlError("das Dokument muss ohne Einrückung beginnen", lines[0].no);
  const doc = node(0);
  if (pos < lines.length) throw new YamlError("unerwartete Einrückung", lines[pos].no);
  return doc;
}

const untag = (v) => (v instanceof Tagged ? v.value : v);

module.exports = { parse, Tagged, YamlError, untag };
