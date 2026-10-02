#!/usr/bin/env node
// Vertrauensliste der Signierschlüssel offline signieren (signierte RMM-Befehle, Signaturformat v1 §1,
// docs/rmm/signatur-format.md; Paket H2).
//
// Derselbe private Schlüssel wie die Agent-Releases (sign-release.mjs, %USERPROFILE%\.emha\
// agent-update-signing.pem) — er liegt nur auf dem Arbeitsplatz des Betreibers, nie auf dem Server.
// Der Agent prüft die Liste mit seinem eingebauten öffentlichen Schlüssel (UpdateKeys.PublicKeyPem),
// doku beim Hochladen mit doku/agent-update-public.pem. Ein übernommener Server kann die Liste
// ausliefern, aber keinen eigenen Schlüssel hineinbringen und keinen widerrufenen wieder heraus.
//
//   node agent/release/sign-trustlist.mjs trustlist.json
//        prüft die Liste (Export aus doku: RMM › Konfiguration › Signierschlüssel → „Vertrauensliste
//        exportieren"), zeigt jeden Schlüssel und fragt nach; schreibt trustlist.signed.json neben die
//        Eingabe. Diese Datei lädt man in doku hoch („Signierte Liste hochladen").
//   node agent/release/sign-trustlist.mjs trustlist.json > trustlist.signed.json
//        wie im Format beschrieben: mit Umleitung geht das Ergebnis auf die Standardausgabe. Die Ausgabe
//        ist reines ASCII (Umlaute als \u-Folge), damit keine Konsole und keine PowerShell-Umleitung die
//        Zeichen verändert — die Signatur gilt dem Inhalt, nicht der Schreibweise.
//   Schalter: --out <datei>  Ziel festlegen · --yes  ohne Rückfrage (nur wer die Liste schon geprüft hat)
//             --key <pem>    anderer privater Schlüssel · --pub <pem>  öffentlicher Schlüssel zum Gegenprüfen
//                                                                     (Vorgabe doku/agent-update-public.pem)
//
// Verfahren: ECDSA P-256 mit SHA-256 über das kanonische JSON von `trustlist` (Schlüssel rekursiv nach
// UTF-16-Codeeinheiten sortiert wie JS sort(), keine Leerzeichen, UTF-8), Signatur DER, Base64.
// Mitsigniert wird ein optionaler Mindestmodus `min_mode` (off|warn|enforce, Review M3): Agenten ab 2.8
// prüfen mindestens so streng, egal was die (unsignierte) Richtlinie des Servers sagt. Ein Stand
// `generated_at` mehr als 10 min nach der Uhr dieses Arbeitsplatzes wird nicht signiert (Review N4).
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const flag = (name) => args.includes(name);
const input = args.find((a, i) => !a.startsWith("--") && !["--out", "--key", "--pub"].includes(args[i - 1]));
const err = (text) => process.stderr.write(`${text}\n`);
const fail = (text, code = 2) => { err(`Abgebrochen: ${text}`); process.exit(code); };

// --- Kanonisches JSON (wie doku/lib/webauthn-verify.js und Agent Core/CanonicalJson.cs) ---------------
function canon(v) {
  if (v === null) return "null";
  if (typeof v === "number") { if (!Number.isFinite(v)) throw new Error("Zahl nicht darstellbar"); return JSON.stringify(v); }
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "string") { if (!v.isWellFormed()) throw new Error("Zeichenkette mit einzelnem Surrogat"); return JSON.stringify(v); }
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  throw new Error(`unerwarteter Typ ${typeof v}`);
}
// JSON nur mit ASCII: alles ab U+007F als \u-Folge (Surrogatpaare bleiben Paare) — gleicher Inhalt.
const asciiJson = (value) => JSON.stringify(value, null, 2).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
// Signierter Mindestmodus (Review M3, optional; fehlt = off) und die Zukunftsgrenze (Review N4) — wie
// Agent (TrustList.cs, TrustListStore.FutureTolerance) und doku (webauthn-verify.js, signing.js).
const MIN_MODES = ["off", "warn", "enforce"];
const MIN_MODE_WORDS = {
  off: "aus — die Richtlinie entscheidet",
  warn: "WARNEN — alle Agenten ab 2.8 melden mindestens, egal was die Richtlinie sagt",
  enforce: "ERZWINGEN — alle Agenten ab 2.8 führen nur Signiertes aus, egal was die Richtlinie sagt",
};
const FUTURE_MS = 10 * 60 * 1000;

// Liste streng lesen — dieselben Regeln wie Agent (TrustList.cs) und doku (Upload). Liefert Fehlertext oder "".
function check(list, now = Date.now()) {
  if (!list || typeof list !== "object" || Array.isArray(list)) return "die Datei enthält kein JSON-Objekt";
  if (list.trustlist || list.sig) return "das ist schon eine signierte Liste (trustlist.signed.json) — bitte den unsignierten Export nehmen";
  if (list.v !== 1) return "Version (v) ist nicht 1";
  if (typeof list.rp_id !== "string" || !HOST.test(list.rp_id)) return "rp_id fehlt oder ist kein Hostname";
  if (typeof list.generated_at !== "string" || !ISO.test(list.generated_at) || !Number.isFinite(Date.parse(list.generated_at))) return "generated_at fehlt oder ist kein Zeitpunkt";
  // Die Uhr dieses Arbeitsplatzes ist die vertrauenswürdige: ein Stand in der Zukunft ließe die Agenten
  // jede spätere, echte Liste als „älter“ ablehnen — ein Widerruf käme nicht mehr an.
  if (Date.parse(list.generated_at) > now + FUTURE_MS) return `generated_at (${list.generated_at}) liegt in der Zukunft — Export prüfen, nicht signieren`;
  if (Object.prototype.hasOwnProperty.call(list, "min_mode") && !MIN_MODES.includes(list.min_mode)) return "min_mode ist weder off, warn noch enforce";
  if (!Array.isArray(list.keys)) return "keys fehlt";
  const seen = new Set();
  for (const [i, k] of list.keys.entries()) {
    const n = i + 1;
    if (!k || typeof k !== "object") return `Schlüssel ${n} ist kein Objekt`;
    if (typeof k.kid !== "string" || !B64URL.test(k.kid)) return `Schlüssel ${n}: kid fehlt oder ist kein base64url`;
    if (seen.has(k.kid)) return `Schlüssel ${n}: kid doppelt`;
    seen.add(k.kid);
    if (k.alg !== "ES256") return `Schlüssel ${n}: Verfahren ist nicht ES256`;
    try {
      const key = createPublicKey({ key: Buffer.from(String(k.spki || ""), "base64"), format: "der", type: "spki" });
      if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return `Schlüssel ${n}: kein P-256-Schlüssel`;
    } catch {
      return `Schlüssel ${n}: spki ist kein öffentlicher Schlüssel`;
    }
    if (k.revoked_at !== null && (typeof k.revoked_at !== "string" || !ISO.test(k.revoked_at))) return `Schlüssel ${n}: revoked_at ist weder null noch ein Zeitpunkt`;
  }
  if (list.min_mode === "enforce" && list.keys.filter((k) => k.revoked_at === null).length < 2) {
    return "Mindestmodus „erzwingen“ braucht mindestens zwei aktive Schlüssel — sonst sperrt ein verlorener Schlüssel jedes Gerät";
  }
  return "";
}

const de = (iso) => new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" });

async function confirm(question) {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const answer = await new Promise((r) => rl.question(question, r));
  rl.close();
  return /^(j|ja|y|yes)$/i.test(String(answer).trim());
}

if (!input) fail("Aufruf: node agent/release/sign-trustlist.mjs trustlist.json [--out trustlist.signed.json] [--yes]");
const inputPath = resolve(input);
if (!existsSync(inputPath)) fail(`Datei nicht gefunden: ${inputPath}`);
let list;
try {
  list = JSON.parse(readFileSync(inputPath, "utf8").replace(/^﻿/, ""));
} catch (e) {
  fail(`kein gültiges JSON (${e.message})`);
}
const problem = check(list);
if (problem) fail(`Vertrauensliste ungültig: ${problem}`);

const keyFile = opt("--key") || join(homedir(), ".emha", "agent-update-signing.pem");
if (!existsSync(keyFile)) fail(`privater Schlüssel fehlt: ${keyFile} (derselbe wie für die Agent-Releases, sign-release.mjs --init)`);
const privateKey = createPrivateKey(readFileSync(keyFile));
const ownPublic = createPublicKey(privateKey).export({ type: "spki", format: "der" });
const pubFile = opt("--pub") || join(here, "..", "..", "doku", "agent-update-public.pem");
if (existsSync(pubFile)) {
  const expected = createPublicKey(readFileSync(pubFile)).export({ type: "spki", format: "der" });
  if (!expected.equals(ownPublic)) fail(`der private Schlüssel passt nicht zu ${pubFile} — Agenten und doku würden die Liste ablehnen`);
} else {
  err(`Hinweis: ${pubFile} nicht gefunden — Gegenprüfung mit dem öffentlichen Schlüssel übersprungen.`);
}

// Zusammenfassung zum Prüfen — der eigentliche Schutz: nur signieren, was man selbst kennt.
const active = list.keys.filter((k) => k.revoked_at === null);
const ageHours = (Date.now() - Date.parse(list.generated_at)) / 3600000;
err(`Vertrauensliste für ${list.rp_id}, Stand ${de(list.generated_at)}${ageHours > 24 ? ` — ACHTUNG: Export ist ${Math.round(ageHours)} Stunden alt` : ""}`);
err(`Mindestmodus: ${MIN_MODE_WORDS[list.min_mode || "off"]}`);
err(`${active.length} aktive, ${list.keys.length - active.length} widerrufene Schlüssel:`);
for (const k of list.keys) {
  const fp = createHash("sha256").update(Buffer.from(k.spki, "base64")).digest("hex").slice(0, 16);
  err(`  ${k.revoked_at === null ? "aktiv     " : "widerrufen"}  ${String(k.user || "?").padEnd(28)} ${String(k.name || "").padEnd(32)} kid ${k.kid.slice(0, 8)}…  Fingerabdruck ${fp}  seit ${de(k.created_at)}`);
}
if (active.length < 2) err("Hinweis: weniger als zwei aktive Schlüssel — „Signierte Befehle: erzwingen“ lässt sich damit nicht einschalten (Zweitschlüssel-Prinzip).");
if (!flag("--yes") && !(await confirm("Stimmen Benutzer, Namen, Anzahl und Mindestmodus? Liste jetzt signieren? [j/N] "))) {
  fail(process.stdin.isTTY ? "nicht bestätigt" : "keine Rückfrage möglich (keine Konsole) — nach eigener Prüfung mit --yes aufrufen", process.stdin.isTTY ? 1 : 2);
}

const data = Buffer.from(canon(list), "utf8");
const sig = sign("sha256", data, { key: privateKey, dsaEncoding: "der" });
if (!verify("sha256", data, { key: createPublicKey(privateKey), dsaEncoding: "der" }, sig)) fail("Selbstprüfung der Signatur fehlgeschlagen");
const out = `${asciiJson({ trustlist: list, sig: sig.toString("base64"), signed_at: new Date().toISOString() })}\n`;

const outPath = opt("--out");
if (!outPath && !process.stdout.isTTY) {
  process.stdout.write(out);
  err("Signiert. Die Ausgabe in doku unter RMM › Konfiguration › Signierschlüssel hochladen.");
} else {
  const target = resolve(outPath || join(dirname(inputPath), "trustlist.signed.json"));
  writeFileSync(target, out);
  err(`Signiert: ${target}\nDiese Datei in doku unter RMM › Konfiguration › Signierschlüssel hochladen („Signierte Liste hochladen").`);
}
