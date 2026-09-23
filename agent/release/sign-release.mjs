#!/usr/bin/env node
// Agent-Release signieren (Masterplan Kap. 24, 96–98; Nutzerentscheidung 2026-09-23).
//
// Der private Schlüssel liegt NUR auf dem Arbeitsplatz des Betreibers, nie auf dem Server. Wer den
// Server übernimmt, kann damit keinem Agenten ein fremdes Paket unterschieben: der Agent prüft die
// Signatur des Manifests gegen den öffentlichen Schlüssel, der in ihn eingebaut ist
// (agent/Emha.Collector/UpdateKeys.cs), und zusätzlich die Authenticode-Signatur der MSI.
//
//   node sign-release.mjs --init
//        erzeugt das Schlüsselpaar unter %USERPROFILE%\.emha\ (einmalig) und gibt den öffentlichen
//        Schlüssel aus — der gehört nach UpdateKeys.cs und doku/agent-update-public.pem.
//   node sign-release.mjs --msi dist\EmhaCollector.msi --version 2.3.0 --channel stable
//        schreibt EmhaCollector-2.3.0.manifest.json und .sig neben die MSI. Beides lädt man in doku
//        unter RMM → Agent-Versionen zusammen mit der MSI hoch.
//
// Verfahren: ECDSA P-256 mit SHA-256 (in .NET ohne Zusatzpaket prüfbar), Signatur im IEEE-P1363-
// Format (r||s, 64 Byte), Base64.
import { createHash, generateKeyPairSync, createPrivateKey, sign } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { homedir } from "node:os";

const dir = join(homedir(), ".emha");
const keyFile = join(dir, "agent-update-signing.pem");
const pubFile = join(dir, "agent-update-public.pem");
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

if (args.includes("--init")) {
  if (existsSync(keyFile)) {
    console.error(`Schlüssel existiert schon: ${keyFile} — nicht überschrieben.`);
    console.log(readFileSync(pubFile, "utf8"));
    process.exit(0);
  }
  mkdirSync(dir, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  writeFileSync(pubFile, publicKey.export({ type: "spki", format: "pem" }));
  console.log(`Privater Schlüssel: ${keyFile}  (sichern, nie weitergeben, nie auf den Server)`);
  console.log(readFileSync(pubFile, "utf8"));
  process.exit(0);
}

const msi = opt("--msi");
const version = opt("--version");
const channel = opt("--channel") || "stable";
if (!msi || !/^\d+\.\d+\.\d+$/.test(version || "") || !["stable", "beta", "dev"].includes(channel)) {
  console.error("Aufruf: node sign-release.mjs --msi <pfad> --version 1.2.3 [--channel stable|beta|dev]");
  process.exit(2);
}
const data = readFileSync(msi);
const manifest = {
  product: "EmhaCollector",
  version,
  channel,
  file: basename(msi),
  size: statSync(msi).size,
  sha256: createHash("sha256").update(data).digest("hex"),
  signedAt: new Date().toISOString(),
  // Ein Manifest gilt 180 Tage — ein abgefangenes altes Manifest lässt sich nicht beliebig lange
  // wieder einspielen (Kap. 129, Replay).
  notAfter: new Date(Date.now() + 180 * 86400000).toISOString(),
};
const text = JSON.stringify(manifest);
const signature = sign("sha256", Buffer.from(text, "utf8"), { key: createPrivateKey(readFileSync(keyFile)), dsaEncoding: "ieee-p1363" });
const base = join(dirname(msi), `EmhaCollector-${version}`);
writeFileSync(`${base}.manifest.json`, text);
writeFileSync(`${base}.sig`, signature.toString("base64"));
console.log(`Manifest: ${base}.manifest.json\nSignatur: ${base}.sig\nSHA-256:  ${manifest.sha256}`);
