"use strict";
// WinGet: Paket-IDs prüfen, die Tabelle von „winget upgrade" lesen und das Ergebnis einer
// Aktualisierung in ein Wort übersetzen (Software-Updates als Richtlinie, Welle 1 2026-09-30).
//
// Rein und datenbankfrei. Drei Eingänge:
//   normalizeUpgrades(data)  Ergebnis von SOFTWARE_UPGRADES (Agent ab 2.5: data.upgrades, schon
//                            zerlegt; künftige Agenten dürfen data.raw mit der Rohtabelle schicken)
//   parseUpgradeTable(text)  die Rohtabelle selbst — Englisch und Deutsch, abgeschnittene Spalten
//                            („…"), breite Zeichen, zweite Tabelle für angeheftete Pakete
//   classifyResult(cmd)      WINGET_UPGRADE-Ergebnis → { outcome, reason } mit Grund als Wort
//
// Sicherheit: eine Paket-ID geht nur durch, wenn sie der Whitelist-Form entspricht (dieselbe wie
// SoftwareTools.cs und command-state.js WINGET_ID_SPEC). Der Agent übergibt sie ohnehin als eigenes
// Argument (ProcessStartInfo.ArgumentList, keine Shell) — die Form ist die zweite Sperre.

const PACKAGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.+_-]{1,120}$/;
// Microsoft-Store-Pakete haben keine sprechende ID, sondern eine Produktnummer: 12 Zeichen mit 9
// vorne (9NBLGGH4NNS1) oder 14 mit XP vorne (XP89DCGQ3K6VLD). Solche Pakete verwaltet diese
// Richtlinie nicht (nur Quelle „winget").
const MSSTORE_ID_RE = /^(?:9[A-Z0-9]{11}|XP[A-Z0-9]{12})$/;
const TRUNC = "…"; // „…" — WinGet kürzt zu breite Spalten damit

function validPackageId(id) {
  return typeof id === "string" && PACKAGE_ID_RE.test(id);
}

// Quelle einer Zeile: ausdrücklich gemeldet (Rohtabelle, künftige Agenten) oder aus der ID
// abgeleitet (Agent 2.5–2.7 schickt die Spalte „Quelle" nicht mit).
function sourceOf(id, reported = "") {
  const s = String(reported || "").trim().toLowerCase();
  if (s === "winget" || s === "msstore") return s;
  if (s) return "other";
  return MSSTORE_ID_RE.test(String(id || "")) ? "msstore" : "winget";
}

const clean = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);

// --- Rohtabelle ------------------------------------------------------------------------------------

// Anzeigebreite eines Zeichens: WinGet richtet die Spalten nach Terminal-Spalten aus, ein
// chinesischer oder japanischer Programmname belegt zwei je Zeichen.
function charWidth(cp) {
  if (cp >= 0x300 && cp <= 0x36f) return 0; // kombinierende Zeichen
  if ((cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd)) return 2;
  return 1;
}

// Text einer Zeile zwischen den Anzeigespalten [from, to).
function sliceColumns(line, from, to) {
  let col = 0;
  let out = "";
  for (const ch of line) {
    const w = charWidth(ch.codePointAt(0));
    if (col >= from && (to === null || col < to)) out += ch;
    col += w;
    if (to !== null && col >= to) break;
  }
  return out;
}

// Fortschrittsbalken, Drehzeichen und \r-Überschreibungen weg (wie Clean() im Agenten).
function cleanLines(text) {
  return String(text || "").replace(/\r\n/g, "\n").split("\n")
    .map((l) => (l.includes("\r") ? l.slice(l.lastIndexOf("\r") + 1) : l))
    .map((l) => l.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").replace(/\s+$/, ""))
    .filter((l) => l.length > 0 && !/^\s*[-\\|/]\s*$/.test(l) && !/[█▒]/.test(l));
}

const HEADER_WORDS = {
  name: ["name"],
  id: ["id"],
  version: ["version"],
  available: ["available", "verfügbar", "verfugbar"],
  source: ["source", "quelle"],
};
function headerColumns(line) {
  const cols = [];
  let col = 0;
  let cur = null;
  for (const ch of line) {
    const w = charWidth(ch.codePointAt(0));
    if (/\s/.test(ch)) { if (cur) { cols.push(cur); cur = null; } }
    else if (!cur) cur = { start: col, word: ch };
    else cur.word += ch;
    col += w;
  }
  if (cur) cols.push(cur);
  const keyOf = (word) => Object.keys(HEADER_WORDS).find((k) => HEADER_WORDS[k].includes(word.toLowerCase()));
  const keyed = cols.map((c) => ({ ...c, key: keyOf(c.word) }));
  // Eine Kopfzeile hat mindestens Name, ID, Version und Verfügbar.
  if (!["name", "id", "version", "available"].every((k) => keyed.some((c) => c.key === k))) return null;
  return keyed.filter((c) => c.key);
}

// Hinterer Teil einer Zeile von rechts: Quelle, Verfügbar, Version sind Wörter ohne Leerzeichen
// (Version darf „< 1.2" sein). Rückfall, wenn die Spalten nicht passen (breite Zeichen, die WinGet
// anders zählt als wir).
function parseFromRight(line, hasSource) {
  const tokens = line.trim().split(/\s+/);
  if (tokens.length < (hasSource ? 5 : 4)) return null;
  const source = hasSource ? tokens.pop() : "";
  const available = tokens.pop();
  let version = tokens.pop();
  if (tokens.length && /^[<>]$/.test(tokens[tokens.length - 1])) version = `${tokens.pop()} ${version}`;
  const id = tokens.pop();
  const name = tokens.join(" ");
  if (!id || !name) return null;
  // Nur wenn es nach Versionen aussieht — sonst ist es ein Satz, keine Paketzeile.
  const versionLike = (x) => /\d/.test(x) || /^(unknown|unbekannt)$/i.test(x);
  if (!versionLike(available) || !versionLike(version.replace(/^[<>] /, ""))) return null;
  if (hasSource && !/^[a-z][a-z0-9-]*$/i.test(source)) return null;
  return { name, id, version, available, source };
}

const FOOTER_RE = /^\d+\s+(upgrades?|aktualisierung|paket|package)/i;

// Liefert { rows: [{name, id, version, available, source, truncated, pinned}], tables }.
// truncated: WinGet hat die ID gekürzt („Microsoft.WindowsAppRuntime.1…") — die echte ID ist
// unbekannt, das Paket lässt sich nicht gezielt aktualisieren.
function parseUpgradeTable(text) {
  const lines = cleanLines(text);
  const rows = [];
  let tables = 0;
  for (let i = 1; i < lines.length; i++) {
    if (!/^-{10,}$/.test(lines[i].trim())) continue;
    const cols = headerColumns(lines[i - 1]);
    if (!cols) continue;
    tables++;
    // Zweite Tabelle: „… require explicit targeting" / „… explizit …" (angeheftete Pakete).
    const pinned = tables > 1;
    const startOf = (k) => { const c = cols.find((x) => x.key === k); return c ? c.start : null; };
    const order = cols.map((c) => c.start);
    const endOf = (k) => { const s = startOf(k); const next = order.find((x) => x > s); return next === undefined ? null : next; };
    const hasSource = startOf("source") !== null;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j];
      if (/^-{10,}$/.test(line.trim())) break;
      if (j + 1 < lines.length && /^-{10,}$/.test(lines[j + 1].trim())) break; // nächste Kopfzeile
      if (FOOTER_RE.test(line.trim()) || /:\s*$/.test(line)) continue; // Fußzeile, Einleitung der zweiten Tabelle
      const cut = (k) => (startOf(k) === null ? "" : sliceColumns(line, startOf(k), endOf(k)).trim());
      let row = { name: cut("name"), id: cut("id"), version: cut("version"), available: cut("available"), source: cut("source") };
      const idOk = validPackageId(row.id) || row.id.endsWith(TRUNC);
      const looksShifted = !idOk || /\s/.test(row.id) || !row.available || (hasSource && !row.source);
      if (looksShifted) {
        const alt = parseFromRight(line, hasSource);
        if (!alt) continue;
        row = alt;
      }
      const truncated = row.id.endsWith(TRUNC);
      if (!truncated && !validPackageId(row.id)) continue;
      if (!row.available) continue;
      rows.push({ ...row, truncated, pinned });
    }
  }
  return { rows, tables };
}

// --- Eingangstür SOFTWARE_UPGRADES --------------------------------------------------------------

// Einheitliche Form für rmm_swupdate_state. Unbrauchbares fällt weg; gekürzte IDs bleiben als
// „nicht verwaltbar" sichtbar (package_id mit „…"), damit niemand eine Lücke übersieht.
function normalizeUpgrades(data) {
  let list;
  if (data && typeof data.raw === "string" && data.raw.length) list = parseUpgradeTable(data.raw.slice(0, 200000)).rows;
  else list = Array.isArray(data && data.upgrades) ? data.upgrades : [];
  const out = [];
  const seen = new Set();
  for (const u of list.slice(0, 500)) {
    if (!u || typeof u !== "object") continue;
    const id = clean(u.id, 122);
    const truncated = u.truncated === true || id.endsWith(TRUNC);
    if (!truncated && !validPackageId(id)) continue;
    if (truncated && !/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,120}…$/.test(id)) continue;
    if (seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    out.push({
      package_id: id,
      name: clean(u.name, 255) || id,
      installed_version: clean(u.version, 80),
      available: clean(u.available, 80),
      source: truncated ? "unknown" : sourceOf(id, u.source),
      truncated,
      pinned: u.pinned === true,
    });
  }
  return out;
}

// Warum lässt sich eine gemeldete Zeile nicht über die Richtlinie aktualisieren? "" = sie lässt sich.
function unmanagedReason(row) {
  if (row.truncated || String(row.package_id || "").endsWith(TRUNC)) return "Paket-ID von WinGet gekürzt";
  if (row.pinned) return "in WinGet angeheftet";
  if (row.source === "msstore") return "Quelle Microsoft Store";
  if (row.source && row.source !== "winget") return `Quelle ${row.source}`;
  if (!row.available || /^unknown$|^unbekannt$/i.test(row.available)) return "verfügbare Version unbekannt";
  return "";
}

// --- Ergebnis einer Aktualisierung ----------------------------------------------------------------
//
// WinGet-Rückgabewerte (HRESULT, winget-cli doc/windows/package-manager/winget/returnCodes) und die
// häufigsten Installer-Codes. Unbekanntes bleibt als Code stehen — nie leer.
const WINGET_CODES = {
  0x8a150001: "Interner Fehler von WinGet",
  0x8a150006: "Installationsprogramm fehlgeschlagen",
  0x8a150008: "Download fehlgeschlagen",
  0x8a150011: "Prüfsumme des Installers stimmt nicht",
  0x8a150014: "Paket nicht gefunden",
  0x8a15002b: "keine anwendbare Aktualisierung",
  0x8a150061: "bereits installiert",
  0x8a150101: "Programm läuft gerade (in Benutzung)",
  0x8a150102: "eine andere Installation läuft gerade",
  0x8a150103: "Datei in Benutzung",
  0x8a150104: "Abhängigkeit fehlt",
  0x8a150105: "Datenträger voll",
  0x8a150106: "zu wenig Arbeitsspeicher",
  0x8a150107: "keine Netzwerkverbindung",
  0x8a150108: "Installationsfehler, Hersteller-Support nötig",
  0x8a150109: "Neustart nötig, um abzuschließen",
  0x8a15010a: "Neustart vor der Installation nötig",
  0x8a15010b: "Installer hat einen Neustart ausgelöst",
  0x8a15010c: "vom Benutzer abgebrochen",
  0x8a15010d: "bereits installiert",
  0x8a15010e: "neuere Version bereits installiert",
  0x8a15010f: "durch Richtlinie blockiert",
  0x8a150110: "Abhängigkeiten fehlen",
  0x8a150111: "Programm läuft gerade (in Benutzung)",
  0x8a150112: "ungültiger Parameter",
  0x8a150113: "System wird nicht unterstützt",
};
const INSTALLER_CODES = {
  1602: "vom Benutzer abgebrochen",
  1603: "Installationsfehler (MSI 1603)",
  1618: "eine andere Installation läuft gerade",
  1638: "andere Version bereits installiert",
  1641: "Installer hat einen Neustart ausgelöst",
  3010: "Neustart nötig, um abzuschließen",
};
const REBOOT_CODES = new Set([0x8a150109, 0x8a15010b, 3010, 1641]);
const NOT_APPLICABLE_CODES = new Set([0x8a15002b, 0x8a150061, 0x8a15010d]);

function hex(code) {
  return `0x${(Number(code) >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;
}
function codeText(code) {
  const u = Number(code) >>> 0;
  return WINGET_CODES[u] || INSTALLER_CODES[Number(code)] || "";
}

// cmd: { status, exit_code, output } eines WINGET_UPGRADE. Rückgabe:
//   outcome  success | reboot | not_applicable | failed | cancelled
//   reason   Wort/Satz auf Deutsch, nie leer
function classifyResult(cmd) {
  const status = String(cmd && cmd.status || "");
  const out = String(cmd && cmd.output || "");
  const raw = cmd && cmd.exit_code;
  const code = raw === null || raw === undefined || raw === "" ? null : Number(raw);
  // Zugestellt und dann abgelaufen: das Gerät hat es versucht und kam nicht zu Ende — ein
  // Fehlschlag (zählt für die 3-Versuche-Grenze und den Alarm). Nie zugestellt: kein Versuch.
  if (status === "expired" && cmd.delivered) return { outcome: "failed", reason: "Zeitüberschreitung" };
  if (status === "expired") return { outcome: "cancelled", reason: "Gerät im Fenster nicht erreichbar" };
  if (status === "cancelled") return { outcome: "cancelled", reason: /notbremse/i.test(out) ? "abgebrochen (Patch-Notbremse)" : "abgebrochen" };
  // Code aus der Ausgabe, falls der Exitcode fehlt: „WinGet Exitcode 0x8A150101" (SoftwareTools.cs)
  // bzw. der Installer-Code aus dem WinGet-Text (englisch/deutsch).
  const hexInText = out.match(/Exitcode\s+(0x[0-9a-f]{8})/i);
  const installer = out.match(/(?:exit code|Exitcode)[^\d\n]{0,40}?(\d{3,5})\b/i);
  const effective = code !== null && Number.isFinite(code) && code !== 0 ? code
    : hexInText ? parseInt(hexInText[1], 16) | 0 : code;
  if (status === "success") {
    if (/Neustart ist nötig|restart .*required|reboot/i.test(out) || (effective !== null && REBOOT_CODES.has(Number(effective) >>> 0)) || REBOOT_CODES.has(Number(effective))) {
      return { outcome: "reboot", reason: "erfolgreich, Neustart nötig" };
    }
    if ((effective !== null && NOT_APPLICABLE_CODES.has(Number(effective) >>> 0)) || /No applicable upgrade|Kein anwendbares Upgrade|keine anwendbare Aktualisierung|No available upgrade/i.test(out)) {
      return { outcome: "not_applicable", reason: "keine anwendbare Aktualisierung (schon aktuell)" };
    }
    return { outcome: "success", reason: "erfolgreich" };
  }
  if (/Zeitgrenze erreicht|timed? ?out/i.test(out)) return { outcome: "failed", reason: "Zeitüberschreitung" };
  if (/No installed package found|Kein installiertes Paket gefunden|Es wurde kein installiertes Paket gefunden/i.test(out)) {
    return { outcome: "failed", reason: "Paket nicht (mehr) installiert" };
  }
  if (/WinGet ist auf diesem Gerät nicht verfügbar/.test(out)) return { outcome: "failed", reason: "WinGet fehlt auf dem Gerät" };
  if (/Ungültige Paket-ID/.test(out)) return { outcome: "failed", reason: "ungültige Paket-ID" };
  if (/Richtlinie erlaubt das nicht|softwareEnabled/i.test(out)) return { outcome: "failed", reason: "Richtlinie erlaubt keine Software-Installation" };
  let text = effective !== null && effective !== 0 ? codeText(effective) : "";
  if (installer && (!text || Number(effective) >>> 0 === 0x8a150006)) {
    const n = Number(installer[1]);
    text = INSTALLER_CODES[n] ? INSTALLER_CODES[n] : `Installationsprogramm fehlgeschlagen (Code ${n})`;
  }
  if (!text) text = effective !== null && effective !== 0 ? `Fehler ${hex(effective)}` : "fehlgeschlagen (ohne Angabe)";
  return { outcome: "failed", reason: text };
}

module.exports = {
  PACKAGE_ID_RE, MSSTORE_ID_RE, TRUNC, validPackageId, sourceOf, parseUpgradeTable, normalizeUpgrades,
  unmanagedReason, classifyResult, charWidth, hex,
};
