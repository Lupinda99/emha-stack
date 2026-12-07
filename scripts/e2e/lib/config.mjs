// Konfiguration des Browser-Netzes: nur aus der Umgebung oder einer nicht eingecheckten Datei.
// Kein Hostname, kein Markenname, kein Passwort im Code.
//
//   E2E_BASE_DOMAIN        Basisdomain der Installation (Pflicht)
//   E2E_USER / E2E_PASSWORD / E2E_TOTP_SECRET
//                          Konto mit Zugriff auf alle Apps (Administrator), Pflicht
//   E2E_READONLY_USER / E2E_READONLY_PASSWORD / E2E_READONLY_TOTP_SECRET
//                          lesendes Konto für Ablauf 15 (fehlt es, wird der Ablauf übersprungen)
//   E2E_CUSTOMER           Name des Testkunden für die schreibenden Abläufe (fehlt er oder gibt es
//                          ihn nicht, werden diese Abläufe übersprungen)
//   E2E_ENV_FILE           Pfad der Zugangsdatei (Vorgabe ~/.config/stack-e2e.env)
//   E2E_ONLY               optional: Komma-Liste von Ablauf-Nummern (z. B. 1,3,14)
//   E2E_INSECURE_TLS       optional: 1 = Zertifikatsfehler ignorieren (nur für einen Klon)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function defaultEnvFile(env = process.env) {
  return env.E2E_ENV_FILE || path.join(os.homedir(), ".config", "stack-e2e.env");
}

// KEY=VALUE je Zeile, "#" beginnt einen Kommentar, einfache und doppelte Anführungszeichen werden
// abgestreift. Werte aus der Umgebung haben Vorrang vor der Datei.
export function readEnvFile(file) {
  const out = {};
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return out;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

// Liefert { config } oder { skip: "Grund" }.
export function loadConfig(env = process.env) {
  const merged = { ...readEnvFile(defaultEnvFile(env)), ...Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("E2E_"))) };
  const domain = (merged.E2E_BASE_DOMAIN || "").trim().toLowerCase();
  const missing = ["E2E_BASE_DOMAIN", "E2E_USER", "E2E_PASSWORD"].filter((k) => !(merged[k] || "").trim());
  if (missing.length) {
    return { skip: `${missing.join(", ")} nicht gesetzt (Umgebung oder ${defaultEnvFile(env)})` };
  }
  if (!/^[a-z0-9.-]+$/.test(domain)) return { skip: "E2E_BASE_DOMAIN ist keine Domain" };
  const readonly = merged.E2E_READONLY_USER && merged.E2E_READONLY_PASSWORD
    ? { user: merged.E2E_READONLY_USER, password: merged.E2E_READONLY_PASSWORD, totp: merged.E2E_READONLY_TOTP_SECRET || "" }
    : null;
  return {
    config: {
      domain,
      admin: { user: merged.E2E_USER, password: merged.E2E_PASSWORD, totp: merged.E2E_TOTP_SECRET || "" },
      readonly,
      customer: (merged.E2E_CUSTOMER || "").trim(),
      only: merged.E2E_ONLY ? new Set(merged.E2E_ONLY.split(",").map((s) => Number(s.trim())).filter(Boolean)) : null,
      insecureTls: merged.E2E_INSECURE_TLS === "1",
    },
  };
}
