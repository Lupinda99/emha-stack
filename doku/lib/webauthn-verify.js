"use strict";
// Prüfung signierter RMM-Befehle im Server (Paket H2, Signaturformat v1 — docs/rmm/signatur-format.md).
//
// Rein und ohne Datenbank. Dieselben Schritte wie der Agent 2.8 vor dem Ausführen
// (agent/Emha.Collector/Core/CommandSignature.cs, TrustList.cs, CanonicalJson.cs), damit Server und
// Gerät dieselbe Signatur gleich beurteilen — die Testvektoren in test/vectors/ sind Kopien der
// Agent-Vektoren und müssen hier genau dieselbe Klasse ergeben:
//
//   1. kid steht in der Vertrauensliste und ist nicht widerrufen               sonst unknown_key
//   2. clientDataJSON: type webauthn.get, challenge = base64url(SHA-256(payload)),
//      origin https://<rp_id oder Unterdomain> (mit originHost: genau dieser Host),
//      nicht crossOrigin                                                       sonst invalid
//   3. authenticatorData: rpIdHash = SHA-256(rp_id), Flags UP und UV            sonst invalid
//   4. ECDSA-P-256 über authenticatorData ‖ SHA-256(clientDataJSON)            sonst invalid
//   5. Nutzlast kanonisch, v1, genau die Felder; kind/command_id/agent_id/machine_guid/
//      customer_id/type und die drei Hashes passen zum Befehl                  sonst mismatch
//      not_before ≤ jetzt ≤ expires_at (± 5 min), Fenster höchstens 7 Tage     sonst expired/invalid
//   6. RUN_SCRIPT: die Skriptsignatur (kind script) genügt; mit Befehlssignatur zählen beide.
//
// Jede Abweichung, jedes fehlende oder unlesbare Feld ergibt eine Klasse ungleich ok. In Gründe
// (reason) kommen nie Parameterwerte, Geheimnisse, Skripttext oder Schlüsselmaterial — nur die
// Kurzform der kid (shortKid) darf in Protokolle.
const crypto = require("crypto");

const CLASSES = ["ok", "missing", "invalid", "unknown_key", "expired", "mismatch", "no_trustlist"];
const WORDS = {
  ok: "gültig",
  missing: "fehlt",
  invalid: "ungültig",
  unknown_key: "unbekannter oder widerrufener Schlüssel",
  expired: "außerhalb des Gültigkeitszeitraums",
  mismatch: "passt nicht zum Befehl",
  no_trustlist: "keine gültige Vertrauensliste",
};
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;
// Länger gültige Befehlssignaturen lehnt der Agent ab (sein Wiederholungsschutz hält nicht ewig);
// der Server prüft dieselbe Grenze, damit er nichts annimmt, was das Gerät verwirft.
const MAX_WINDOW_MS = 7 * 24 * 3600 * 1000;
const COMMAND_KEYS = ["agent_id", "command_id", "customer_id", "expires_at", "kind", "machine_guid", "nonce",
  "not_before", "params_sha256", "script_sha256", "secrets_sha256", "type", "v"];
const SCRIPT_KEYS = ["kind", "name", "script_id", "sha256", "v", "version"];
const MAX_TRUSTLIST_CHARS = 512 * 1024;
const MAX_PAYLOAD_CHARS = 8192;

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (o, name) => (isObject(o) && typeof o[name] === "string" ? o[name] : "");

function describe(cls) {
  return WORDS[cls] || String(cls || "");
}

// Für Protokoll und Anzeige: die ersten acht Zeichen der kid — genug zum Wiederfinden, kein
// Schlüsselmaterial (Spec H2, Audit/Ereignisse).
function shortKid(kid) {
  const k = String(kid || "");
  return k.length > 8 ? k.slice(0, 8) : k;
}

// --- Kanonisches JSON (Format §1/§2, Festlegung §7.4) -------------------------------------------
//
//   Objekt: "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canon(v[k])) + "}"
//   Liste:  "[" + v.map(canon) + "]"        sonst: JSON.stringify(v)
//
// Sortierung nach UTF-16-Codeeinheiten (JS sort()), Zeichenketten und Zahlen wie JSON.stringify.
// Strenger als JSON.stringify, mit Absicht wie der Agent: einzelne Surrogate, nicht endliche Zahlen
// und Werte ohne JSON-Entsprechung werfen — eine Nutzlast, die zwei Seiten verschieden lesen
// könnten, wird nicht signiert und nicht angenommen.
function wellFormed(s) {
  if (typeof s.isWellFormed === "function") return s.isWellFormed();
  return !/[\ud800-\udbff](?![\udc00-\udfff])|(?:^|[^\ud800-\udbff])[\udc00-\udfff]/.test(s);
}

function canonicalize(value) {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new Error("Zahl nicht darstellbar");
      return JSON.stringify(value);
    case "string":
      if (!wellFormed(value)) throw new Error("Zeichenkette mit einzelnem Surrogat");
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
      const keys = Object.keys(value).sort();
      return `{${keys.map((k) => {
        if (!wellFormed(k)) throw new Error("Schlüssel mit einzelnem Surrogat");
        return `${JSON.stringify(k)}:${canonicalize(value[k])}`;
      }).join(",")}}`;
    }
    default:
      throw new Error(`unerwarteter Typ ${typeof value}`);
  }
}

// Ist der Text genau die kanonische Form seines Inhalts? Doppelte Schlüssel fallen hier auf, weil
// JSON.parse sie zusammenlegt und die Neufassung dann kürzer ist.
function isCanonical(text) {
  if (typeof text !== "string" || text.length === 0) return false;
  try {
    return canonicalize(JSON.parse(text)) === text;
  } catch {
    return false;
  }
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest();
}

function sha256Hex(input) {
  return crypto.createHash("sha256").update(typeof input === "string" ? Buffer.from(input, "utf8") : input).digest("hex");
}

// --- Base64 wie im Agenten (B64.Decode/NormalizeId) ------------------------------------------------
// WebAuthn liefert base64url ohne Auffüllung, die Vertrauensliste Standard-Base64: gelesen wird beides,
// mit oder ohne Auffüllung. Ungültige Zeichen → null (Buffer.from würde sie still überspringen).
function b64Decode(text, maxBytes = 64 * 1024) {
  if (typeof text !== "string" || text.length === 0 || text.length > Math.floor((maxBytes * 4) / 3) + 4) return null;
  let s = text.trim().replace(/-/g, "+").replace(/_/g, "/");
  if (s.includes("=")) s = s.replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]*$/.test(s)) return null;
  if (s.length % 4 === 1) return null;
  s = s.padEnd(s.length + ((4 - (s.length % 4)) % 4), "=");
  return Buffer.from(s, "base64");
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

// Einheitliche Schreibweise einer Kennung (kid): base64url ohne Auffüllung, "" wenn ungültig.
function normalizeId(text, maxBytes = 1024) {
  const bytes = b64Decode(text, maxBytes);
  return bytes && bytes.length > 0 ? b64url(bytes) : "";
}

// --- Zeit und Hostnamen ---------------------------------------------------------------------------

const HOSTNAME_RE = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
function isHostName(host) {
  return typeof host === "string" && host.length > 0 && host.length <= 253 && HOSTNAME_RE.test(host);
}

// ISO 8601; ohne Zeitzone gilt UTC (wie der Agent mit AssumeUniversal). Liefert Millisekunden oder null.
const ISO_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i;
function tryTime(text) {
  if (typeof text !== "string" || !text.trim() || text.length > 40) return null;
  const m = ISO_RE.exec(text.trim());
  if (!m) return null;
  const t = Date.parse(m[1] ? text.trim() : `${text.trim()}Z`);
  return Number.isFinite(t) ? t : null;
}

// --- Vertrauensliste (Format §1) ------------------------------------------------------------------

function isP256(spki) {
  try {
    const key = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || !key.asymmetricKeyDetails || key.asymmetricKeyDetails.namedCurve !== "prime256v1") return false;
    // Keine Reste und keine Sonderform: die Neufassung muss byte-gleich sein (Agent: read == Länge).
    return key.export({ type: "spki", format: "der" }).equals(Buffer.from(spki));
  } catch {
    return false;
  }
}

function releaseKey(pem) {
  if (pem && typeof pem === "object" && typeof pem.asymmetricKeyType === "string") return pem;
  try {
    return crypto.createPublicKey(pem);
  } catch {
    return null;
  }
}

// ECDSA P-256 / SHA-256. Format §1 sagt DER; IEEE P1363 (r‖s, 64 Byte — so signiert sign-release.mjs
// die Manifeste) wird hilfsweise angenommen (Festlegung §7.4). Dieselbe Signatur, andere Verpackung.
function verifyRelease(data, sig, pem) {
  const key = releaseKey(pem);
  if (!key || key.asymmetricKeyType !== "ec") return false;
  try {
    if (crypto.verify("sha256", data, { key, dsaEncoding: "der" }, sig)) return true;
  } catch {
    // weiter mit P1363
  }
  if (sig.length !== 64) return false;
  try {
    return crypto.verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, sig);
  } catch {
    return false;
  }
}

function listFail(error) {
  return { ok: false, list: null, error };
}

// signed: { trustlist, sig, signed_at } als Objekt oder JSON-Text. Liefert { ok, list, error }.
// list = { v, rpId, generatedAt: Date, keys: [{ kid, user, name, spki: Buffer, revokedAt: Date|null, active }], signedAt,
//          minMode: "off" | "warn" | "enforce" }
function verifyTrustlist(signed, releasePublicKeyPem) {
  let root = signed;
  if (typeof signed === "string") {
    if (!signed.trim()) return listFail("leer");
    if (signed.length > MAX_TRUSTLIST_CHARS) return listFail("zu groß");
    try {
      root = JSON.parse(signed);
    } catch (err) {
      return listFail(`kein gültiges JSON (${String(err.message).slice(0, 80)})`);
    }
  } else {
    let text;
    try {
      text = JSON.stringify(signed);
    } catch {
      return listFail("kein JSON-Objekt");
    }
    if (typeof text === "string" && text.length > MAX_TRUSTLIST_CHARS) return listFail("zu groß");
  }
  if (!isObject(root)) return listFail("kein JSON-Objekt");
  const list = root.trustlist;
  if (!isObject(list)) return listFail("Feld trustlist fehlt");
  if (typeof root.sig !== "string") return listFail("Feld sig fehlt");
  const sig = b64Decode(root.sig, 256);
  if (!sig) return listFail("sig ist kein Base64");
  let canonical;
  try {
    canonical = canonicalize(list);
  } catch (err) {
    return listFail(`trustlist nicht kanonisierbar (${err.message})`);
  }
  if (!verifyRelease(Buffer.from(canonical, "utf8"), sig, releasePublicKeyPem)) return listFail("Signatur passt nicht zum Release-Schlüssel");
  return parseList(list, typeof root.signed_at === "string" ? root.signed_at : "");
}

// Signierter Mindestmodus (Review Welle H, M3): optionales Feld min_mode der Liste. Fehlt es, gilt „off“
// (Format v1 unverändert); steht es da, muss es genau einer der drei Werte sein — sonst ist die ganze
// Liste ungültig (wie im Agenten, TrustList.cs). Weil die Liste offline signiert ist, kann ein
// übernommener Server diesen Mindestmodus nicht senken; Agent und Server rechnen mit dem strengeren
// von Richtlinie und min_mode.
const MIN_MODES = ["off", "warn", "enforce"];

function parseList(list, signedAt) {
  if (!(typeof list.v === "number" && list.v === 1)) return listFail("Version (v) ist nicht 1");
  const rpId = str(list, "rp_id").trim();
  if (!isHostName(rpId)) return listFail("rp_id fehlt oder ist kein Hostname");
  const generated = tryTime(str(list, "generated_at"));
  if (generated === null) return listFail("generated_at fehlt oder ist kein Zeitpunkt");
  let minMode = "off";
  if (hasOwn(list, "min_mode")) {
    if (!MIN_MODES.includes(list.min_mode)) return listFail("min_mode ist weder off, warn noch enforce");
    minMode = list.min_mode;
  }
  if (!Array.isArray(list.keys)) return listFail("keys fehlt");
  const keys = [];
  const seen = new Set();
  let index = 0;
  for (const k of list.keys) {
    index += 1;
    if (!isObject(k)) return listFail(`Schlüssel ${index} ist kein Objekt`);
    const kid = normalizeId(str(k, "kid"));
    if (!kid) return listFail(`Schlüssel ${index}: kid fehlt oder ist kein base64url`);
    if (seen.has(kid)) return listFail(`Schlüssel ${index}: kid doppelt`);
    seen.add(kid);
    // Andere Verfahren kennt Format v1 nicht; so ein Eintrag gilt als nicht vorhanden (unknown_key).
    if (str(k, "alg") !== "ES256") continue;
    const spki = b64Decode(str(k, "spki"), 1024);
    if (!spki || !isP256(spki)) return listFail(`Schlüssel ${index}: spki ist kein P-256-Schlüssel`);
    let revokedAt = null;
    if (hasOwn(k, "revoked_at") && k.revoked_at !== null && k.revoked_at !== undefined) {
      // Alles außer null heißt widerrufen — auch ein unlesbarer Zeitpunkt. Im Zweifel nie „aktiv".
      const t = typeof k.revoked_at === "string" ? tryTime(k.revoked_at) : null;
      revokedAt = new Date(t === null ? 0 : t);
    }
    keys.push({ kid, user: str(k, "user"), name: str(k, "name"), spki, revokedAt, active: revokedAt === null });
  }
  return { ok: true, error: "", list: { v: 1, rpId: rpId.toLowerCase(), generatedAt: new Date(generated), keys, signedAt, minMode } };
}

// Schlüssel zur kid (Schreibweise egal: base64 oder base64url, mit oder ohne Auffüllung).
function trustFind(trust, kid) {
  if (!trust || !Array.isArray(trust.keys)) return null;
  const id = normalizeId(kid);
  return id ? trust.keys.find((k) => k.kid === id) || null : null;
}

// Sicht des Servers: die hochgeladene Liste, dazu sofort wirksam alles, was hier widerrufen ist
// (die Agenten erfahren es erst mit der nächsten signierten Liste).
function withRevoked(trust, revokedKids) {
  if (!trust) return trust;
  const set = new Set((revokedKids || []).map((k) => normalizeId(k)).filter(Boolean));
  if (!set.size) return trust;
  return { ...trust, keys: trust.keys.map((k) => (set.has(k.kid) && k.active ? { ...k, active: false, revokedAt: new Date() } : k)) };
}

// --- Befehle (Format §2–§4) -----------------------------------------------------------------------

function result(cls, reason, kid = "", expiresAt = null) {
  return { cls, reason, kid, expiresAt };
}

// Signaturobjekt am Befehl. Als Objekt erwartet; eine JSON-Zeichenkette wird ausgepackt (nur die
// Verpackung — geprüft wird gleich streng).
function signatureOf(owner, name) {
  if (!isObject(owner) || !hasOwn(owner, name)) return { has: false };
  const el = owner[name];
  if (el === null || el === undefined) return { has: false };
  if (typeof el === "string") {
    if (el.length === 0) return { has: false };
    try {
      return { has: true, sig: JSON.parse(el) };
    } catch {
      return { has: true, sig: el };
    }
  }
  return { has: true, sig: el };
}

// Skriptsignatur: script_signature am Befehl (so liefert doku sie) oder signature im script-Objekt.
function scriptSignatureOf(command) {
  const top = signatureOf(command, "script_signature");
  if (top.has) return top;
  return isObject(command.script) ? signatureOf(command.script, "signature") : { has: false };
}

// https://<host> ohne Port, Pfad oder Benutzerangabe; host == rp_id oder endet auf .rp_id.
function originMatches(origin, rpId) {
  const prefix = "https://";
  if (typeof origin !== "string" || !origin.startsWith(prefix)) return false;
  const host = origin.slice(prefix.length);
  if (!isHostName(host)) return false;
  const h = host.toLowerCase();
  const rp = String(rpId || "").toLowerCase();
  return h === rp || h.endsWith(`.${rp}`);
}

// "" = in Ordnung, sonst der Grund.
function checkClientData(clientDataJson, expectedChallenge, rpId, originHost = null, type = "webauthn.get") {
  let c;
  try {
    const text = clientDataJson.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(clientDataJson)) return "clientDataJSON ist kein UTF-8";
    c = JSON.parse(text);
  } catch {
    return "clientDataJSON ist kein JSON";
  }
  if (!isObject(c)) return "clientDataJSON ist kein Objekt";
  if (str(c, "type") !== type) return `clientDataJSON: type ist nicht ${type}`;
  const challenge = b64Decode(str(c, "challenge"), 64);
  if (!challenge || !challenge.equals(expectedChallenge)) return "Challenge passt nicht zur Nutzlast";
  const origin = str(c, "origin");
  if (!originMatches(origin, rpId)) return "Origin gehört nicht zur Domain der Vertrauensliste";
  if (originHost !== null && originHost !== undefined && origin.toLowerCase() !== `https://${String(originHost)}`.toLowerCase()) {
    return "Signatur stammt nicht von diesem doku-Server (Origin)";
  }
  if (c.crossOrigin === true) return "Signatur stammt aus einem fremden Rahmen (crossOrigin)";
  return "";
}

function verifyEs256(spki, authData, clientData, der) {
  try {
    const key = crypto.createPublicKey({ key: spki, format: "der", type: "spki" });
    return crypto.verify("sha256", Buffer.concat([authData, sha256(clientData)]), { key, dsaEncoding: "der" }, der);
  } catch {
    return false;
  }
}

const hexEquals = (a, b) => typeof a === "string" && typeof b === "string" && a.length === 64 && b.length === 64 && a.toLowerCase() === b.toLowerCase();

// Feld null ↔ nichts geliefert; Feld Hex ↔ Hash des Gelieferten. Fehlt das Feld ganz: Abweichung.
function nullableHexEquals(p, name, actual) {
  if (!hasOwn(p, name)) return false;
  const v = p[name];
  if (v === null) return actual === "";
  return typeof v === "string" && hexEquals(v, actual);
}

// command_id ist bei doku eine UUID (Festlegung §7.1); eine Zahl wird ebenfalls verglichen.
function sameId(p, name, id) {
  if (!hasOwn(p, name)) return false;
  const v = p[name];
  if (typeof v === "string") return v.toLowerCase() === String(id).toLowerCase();
  if (typeof v === "number") return String(v) === String(id);
  return false;
}

function sameNumber(p, name, expected) {
  if (!hasOwn(p, name)) return false;
  const v = p[name];
  return typeof v === "number" && Number.isInteger(v) && v === Number(expected);
}

function num(o, name) {
  return isObject(o) && typeof o[name] === "number" && Number.isInteger(o[name]) ? o[name] : null;
}

function normalizeGuid(g) {
  return String(g ?? "").trim().replace(/^[{}]+/, "").replace(/[{}]+$/, "").toLowerCase();
}

function scriptBody(command) {
  return isObject(command.script) && typeof command.script.body === "string" ? command.script.body : null;
}

const present = (o, name) => hasOwn(o, name) && o[name] !== null && o[name] !== undefined;

function matchCommand(p, command, identity) {
  const id = str(command, "id");
  if (!id || !sameId(p, "command_id", id)) return "command_id passt nicht";
  const type = str(command, "type");
  if (!type || str(p, "type") !== type) return "type passt nicht";
  const ident = identity || {};
  if (ident.agentId === null || ident.agentId === undefined || ident.agentId === "") return "agent_id dieses Agenten unbekannt";
  if (!sameNumber(p, "agent_id", ident.agentId)) return "agent_id passt nicht";
  if (ident.customerId === null || ident.customerId === undefined || ident.customerId === "") return "customer_id dieses Agenten unbekannt";
  if (!sameNumber(p, "customer_id", ident.customerId)) return "customer_id passt nicht";
  const guid = normalizeGuid(ident.machineGuid);
  if (!guid) return "MachineGuid dieses Geräts nicht lesbar";
  if (normalizeGuid(str(p, "machine_guid")) !== guid) return "machine_guid gehört zu einem anderen Gerät";
  if (!str(p, "nonce")) return "nonce fehlt";
  let paramsHash;
  let secretsHash;
  let scriptHash;
  try {
    paramsHash = present(command, "params") ? sha256Hex(canonicalize(command.params)) : sha256Hex("{}");
    secretsHash = present(command, "secrets") ? sha256Hex(canonicalize(command.secrets)) : "";
    const body = scriptBody(command);
    scriptHash = body !== null ? sha256Hex(body) : "";
  } catch {
    return "params oder Geheimnisse nicht kanonisierbar";
  }
  if (!hexEquals(str(p, "params_sha256"), paramsHash)) return "params_sha256 passt nicht zu den gelieferten Parametern";
  if (!nullableHexEquals(p, "script_sha256", scriptHash)) return "script_sha256 passt nicht zum gelieferten Skripttext";
  if (!nullableHexEquals(p, "secrets_sha256", secretsHash)) return "secrets_sha256 passt nicht zu den gelieferten Geheimnissen";
  return "";
}

function matchScript(p, command) {
  const body = scriptBody(command);
  if (body === null) return "Skripttext fehlt in der Zustellung";
  if (!hexEquals(str(p, "sha256"), sha256Hex(body))) return "sha256 passt nicht zum gelieferten Skripttext";
  const s = command.script;
  const scriptId = num(s, "scriptId") ?? num(s, "script_id");
  const version = num(s, "version");
  if (scriptId === null || version === null) return "Skript-ID oder Version fehlen in der Zustellung";
  if (!sameNumber(p, "script_id", scriptId)) return "script_id passt nicht";
  if (!sameNumber(p, "version", version)) return "Skriptversion passt nicht";
  if (!str(p, "name")) return "Skriptname fehlt";
  return "";
}

function verifyOne(sig, kind, command, identity, trust, now, originHost) {
  if (!isObject(sig)) return result("invalid", "Signaturobjekt ist kein JSON-Objekt");
  if (!(typeof sig.v === "number" && sig.v === 1)) return result("invalid", "Signaturobjekt: Version ist nicht 1");
  const payload = str(sig, "payload");
  const clientData = b64Decode(str(sig, "client_data"), 4096);
  const authData = b64Decode(str(sig, "authenticator_data"), 1024);
  const der = b64Decode(str(sig, "signature"), 256);
  const kid = normalizeId(str(sig, "kid"));
  if (!kid) return result("invalid", "kid fehlt oder ist kein base64url");
  if (payload.length === 0 || payload.length > MAX_PAYLOAD_CHARS) return result("invalid", "Nutzlast fehlt oder ist zu lang", kid);
  if (!clientData || !authData || !der) return result("invalid", "client_data, authenticator_data oder signature fehlt bzw. ist kein base64url", kid);

  // 1. Schlüssel
  if (!trust) return result("no_trustlist", "keine gültige Vertrauensliste", kid);
  const key = trustFind(trust, kid);
  if (!key) return result("unknown_key", "Schlüssel steht nicht in der Vertrauensliste", kid);
  if (!key.active) return result("unknown_key", "Schlüssel ist widerrufen", kid);

  // 2. clientDataJSON
  const cd = checkClientData(clientData, sha256(Buffer.from(payload, "utf8")), trust.rpId, originHost);
  if (cd) return result("invalid", cd, kid);

  // 3. authenticatorData
  if (authData.length < 37) return result("invalid", "authenticatorData zu kurz", kid);
  if (!authData.subarray(0, 32).equals(sha256(Buffer.from(trust.rpId, "utf8")))) return result("invalid", "rpId-Hash passt nicht zur Domain der Vertrauensliste", kid);
  const flags = authData[32];
  if ((flags & 0x01) === 0) return result("invalid", "Benutzeranwesenheit (UP) nicht bestätigt", kid);
  if ((flags & 0x04) === 0) return result("invalid", "Benutzerprüfung (UV) fehlt", kid);

  // 4. ES256
  if (!verifyEs256(key.spki, authData, clientData, der)) return result("invalid", "Signatur passt nicht zum Schlüssel", kid);

  // 5./6. Nutzlast gegen den Befehl
  if (!isCanonical(payload)) return result("invalid", "Nutzlast ist nicht kanonisch", kid);
  const p = JSON.parse(payload);
  if (!isObject(p)) return result("invalid", "Nutzlast ist kein Objekt", kid);
  if (!(typeof p.v === "number" && p.v === 1)) return result("invalid", "Nutzlast: Version ist nicht 1", kid);
  if (str(p, "kind") !== kind) {
    return result("mismatch", kind === "script" ? "Skriptsignatur trägt keine Skript-Nutzlast" : "Befehlssignatur trägt keine Befehls-Nutzlast", kid);
  }
  const expected = kind === "script" ? SCRIPT_KEYS : COMMAND_KEYS;
  const names = Object.keys(p);
  if (names.length !== expected.length || !expected.every((n) => names.includes(n))) {
    return result("invalid", "Nutzlast hat nicht genau die Felder aus Format v1", kid);
  }
  const why = kind === "script" ? matchScript(p, command) : matchCommand(p, command, identity);
  if (why) return result("mismatch", why, kid);
  if (kind === "command") {
    const notBefore = tryTime(str(p, "not_before"));
    const expiresAt = tryTime(str(p, "expires_at"));
    if (notBefore === null || expiresAt === null) return result("invalid", "not_before oder expires_at ist kein Zeitpunkt", kid);
    if (expiresAt < notBefore || expiresAt - notBefore > MAX_WINDOW_MS) return result("invalid", "Gültigkeitszeitraum ungültig oder länger als 7 Tage", kid);
    const t = now instanceof Date ? now.getTime() : Number(now);
    if (t < notBefore - CLOCK_TOLERANCE_MS) return result("expired", "Signatur ist noch nicht gültig (not_before)", kid);
    if (t > expiresAt + CLOCK_TOLERANCE_MS) return result("expired", "Signatur ist abgelaufen (expires_at)", kid);
    return result("ok", "", kid, new Date(expiresAt));
  }
  return result("ok", "", kid);
}

// command: der Befehl in Zustellform ({ id, type, params, secrets?, script?, signature?, script_signature? }).
// identity: { agentId, customerId, machineGuid }. trust: verifyTrustlist().list (oder withRevoked()),
// null = keine Liste. originHost: der doku-Host, auf dem signiert worden sein muss (strenger als §4.2).
function verifyCommand(command, identity, trust, now, { originHost = null } = {}) {
  if (!isObject(command)) return result("invalid", "Befehl ist kein Objekt");
  const type = str(command, "type");
  const commandSig = signatureOf(command, "signature");
  if (type === "RUN_SCRIPT") {
    const scriptSig = scriptSignatureOf(command);
    if (!scriptSig.has) return result("missing", "Skriptsignatur fehlt");
    const s = verifyOne(scriptSig.sig, "script", command, identity, trust, now, originHost);
    if (s.cls !== "ok" || !commandSig.has) return s;
    return verifyOne(commandSig.sig, "command", command, identity, trust, now, originHost);
  }
  if (!commandSig.has) return result("missing", "Befehlssignatur fehlt");
  return verifyOne(commandSig.sig, "command", command, identity, trust, now, originHost);
}

// --- Signaturzähler (WebAuthn §6.1.1 Schritt 17) ---------------------------------------------------
// Steigend: in Ordnung. Beide 0: Authenticator ohne Zähler (z. B. synchronisierte Passkeys). Sonst
// ist es ein Rückschritt — Hinweis auf einen geklonten Schlüssel: Alarm, Schlüssel sperren.
function signCountCheck(stored, received) {
  const s = Number(stored) || 0;
  if (!Number.isInteger(received) || received < 0 || received > 0xffffffff) return { ok: false, regression: false, reason: "Signaturzähler unlesbar" };
  if (received === 0 && s === 0) return { ok: true, next: 0 };
  if (received > s) return { ok: true, next: received };
  return { ok: false, regression: true, reason: `Signaturzähler ${received} nicht größer als der gespeicherte (${s})` };
}

function authCounter(authData) {
  const buf = Buffer.isBuffer(authData) ? authData : null;
  return buf && buf.length >= 37 ? buf.readUInt32BE(33) : null;
}

module.exports = {
  CLASSES, WORDS, COMMAND_KEYS, SCRIPT_KEYS, CLOCK_TOLERANCE_MS, MAX_WINDOW_MS, MIN_MODES,
  describe, shortKid, canonicalize, isCanonical, sha256Hex, b64Decode, b64url, normalizeId, isHostName, tryTime,
  isP256, verifyRelease, verifyTrustlist, trustFind, withRevoked, originMatches, checkClientData, verifyCommand,
  signCountCheck, authCounter, normalizeGuid,
};
