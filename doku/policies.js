// Richtlinien (Masterplan Kap. 58–62): Konfiguration je Gerät aus fünf Ebenen.
//
//   Global → Geräterolle → Kunde → Standort → Gerät
//
// Jede Ebene enthält nur die Einstellungen, die sie ÜBERSCHREIBT. Der Server rechnet daraus die
// effektive Richtlinie (Kap. 61) — der Agent bekommt nur das Ergebnis und kennt keine Vererbung.
// Pro Einstellung gibt es genau einen effektiven Wert (Kap. 62, "Konfiguration"); Automationen,
// die parallel wirken dürfen, sind etwas anderes und stehen nicht hier.
//
// Rein und datenbankfrei, damit die Vererbung ohne Datenbank testbar ist.

const SCOPES = ["global", "role", "customer", "location", "device"];
const SCOPE_LABELS = { global: "Global", role: "Geräterolle", customer: "Kunde", location: "Standort", device: "Gerät" };

// Kap. 59. Später kommen linux-server, network-device usw. dazu.
const ROLES = {
  "windows-workstation": "Windows-Arbeitsplatz",
  "windows-notebook": "Windows-Notebook",
  "windows-server": "Windows-Server",
  "domain-controller": "Domain Controller",
  "terminal-server": "Terminalserver",
  "hyper-v-host": "Hyper-V-Host",
};

const WEEKDAYS = ["daily", "mon", "tue", "wed", "thu", "fri", "sat", "sun"];

// Der Katalog. `default` ist der Wert, wenn keine Ebene etwas sagt. `agent: true` heißt: diese
// Einstellung reist in der Heartbeat-Antwort zum Agenten (alles andere wertet nur der Server aus).
//
// Sicherheitsrelevante Fähigkeiten stehen standardmäßig AUS (Nutzerentscheidung 2026-09-23:
// Skripte/Terminal "da, aber je Richtlinie aus"). Datei- und Registry-Zugriff sind genauso heikel —
// sie lesen im Zweifel private Daten eines Benutzers — und folgen deshalb derselben Regel.
const SETTINGS = {
  heartbeatSeconds: { group: "Kommunikation", label: "Heartbeat-Intervall (Sekunden)", type: "int", min: 15, max: 600, default: 60, agent: true },
  // Mindestens 300 s (Tiefe-Audit A8, Szenario 19): im Minutentakt wüchsen die Rohwerte bei 3.000
  // Geräten auf etwa 96 GB in 30 Tagen. Ältere Richtlinien mit kleinerem Wert hebt
  // effectivePolicy() auf 300 an; der Server nimmt zudem höchstens 30 Messpakete je Sammelstunde an.
  metricsSeconds:   { group: "Kommunikation", label: "Messwert-Intervall (Sekunden)", type: "int", min: 300, max: 3600, default: 300, agent: true },
  inventoryHour:    { group: "Kommunikation", label: "Inventar täglich um (Stunde)", type: "int", min: 0, max: 23, default: 3, agent: true },

  toolsEnabled:     { group: "Fernwartung", label: "Dienste, Prozesse, Ereignisanzeige", type: "bool", default: true, agent: true,
                      help: "Hintergrund-Werkzeuge in der Geräteansicht (Kap. 79)." },
  scriptsEnabled:   { group: "Fernwartung", label: "Skripte und Befehle (PowerShell/CMD)", type: "bool", default: false, agent: true,
                      help: "Führt Code als SYSTEM aus. Nur einschalten, wo es gebraucht wird." },
  terminalEnabled:  { group: "Fernwartung", label: "Live-Terminal", type: "bool", default: false, agent: true },
  filesAccess:      { group: "Fernwartung", label: "Dateizugriff", type: "enum", values: ["none", "read", "full"], default: "none", agent: true,
                      valueLabels: { none: "keiner", read: "nur lesen/herunterladen", full: "lesen und ändern" } },
  registryAccess:   { group: "Fernwartung", label: "Registry-Zugriff", type: "enum", values: ["none", "read", "full"], default: "none", agent: true,
                      valueLabels: { none: "keiner", read: "nur lesen", full: "lesen und ändern" } },
  softwareEnabled:  { group: "Fernwartung", label: "Software installieren/entfernen", type: "bool", default: false, agent: true },
  remoteConsent:    { group: "Fernwartung", label: "Fernsteuerung (Remote Desktop)", type: "enum",
                      values: ["unattended", "user-consent", "user-consent-if-logged-in", "disabled"], default: "user-consent-if-logged-in", agent: true,
                      valueLabels: { unattended: "ohne Rückfrage", "user-consent": "immer mit Zustimmung", "user-consent-if-logged-in": "Zustimmung, wenn jemand angemeldet ist", disabled: "gesperrt" } },

  patchMode:        { group: "Updates", label: "Windows Update", type: "enum", values: ["off", "scan", "approve", "auto"], default: "scan", agent: true,
                      valueLabels: { off: "nicht verwalten", scan: "nur erkennen", approve: "nach Freigabe installieren", auto: "automatisch nach Regel" } },
  patchAutoApprove: { group: "Updates", label: "Automatisch freigeben", type: "enum", values: ["none", "critical", "security", "all"], default: "security",
                      valueLabels: { none: "nichts", critical: "nur kritische", security: "Sicherheits- und kritische Updates", all: "alles außer Treibern" } },
  patchDay:         { group: "Updates", label: "Wartungsfenster: Tag", type: "enum", values: WEEKDAYS, default: "sat", agent: true,
                      valueLabels: { daily: "täglich", mon: "Montag", tue: "Dienstag", wed: "Mittwoch", thu: "Donnerstag", fri: "Freitag", sat: "Samstag", sun: "Sonntag" } },
  patchHour:        { group: "Updates", label: "Wartungsfenster: Beginn (Stunde)", type: "int", min: 0, max: 23, default: 22, agent: true },
  patchHours:       { group: "Updates", label: "Wartungsfenster: Dauer (Stunden)", type: "int", min: 1, max: 12, default: 4, agent: true },
  rebootPolicy:     { group: "Updates", label: "Neustart nach Updates", type: "enum", values: ["never", "window", "notify", "force_after_deadline"], default: "window", agent: true,
                      valueLabels: { never: "nie automatisch", window: "im Wartungsfenster", notify: "Benutzer benachrichtigen", force_after_deadline: "nach Frist erzwingen" } },
  rebootDeadlineHours: { group: "Updates", label: "Frist bis zum erzwungenen Neustart (Stunden)", type: "int", min: 1, max: 720, default: 72, agent: true },
  patchRing:        { group: "Updates", label: "Rollout-Ring", type: "int", min: 0, max: 3, default: 3, agent: true,
                      help: "0 intern, 1 Pilot, 2 Teilmenge, 3 Rest (Kap. 92)." },
  // Gesundheits-Tor (Tiefen-Audit A8, P1-3): nur Server, geht nicht an den Agenten.
  patchGateHours:   { group: "Updates", label: "Gesundheits-Tor: niedrigeren Ring … Stunden beobachten", type: "int", min: 0, max: 336, default: 24,
                      help: "Ein Gerät ab Ring 1 installiert ein Update erst, wenn der Ring darunter es seit so vielen Stunden hat. 0 = nur die Zeit nach der Freigabe zählt." },
  // Seit Agent 2.6 (Kap. 90/91): Treiber/Firmware und Funktionsupdates über Windows Update steuern.
  driverUpdates:    { group: "Updates", label: "Treiber und Firmware über Windows Update", type: "enum", values: ["block", "approve", "auto"], default: "approve", agent: true,
                      valueLabels: { block: "nicht anbieten", approve: "anzeigen, nach Freigabe installieren", auto: "wie andere Updates automatisch freigeben" } },
  featureUpdates:   { group: "Updates", label: "Funktionsupdates (neue Windows-Version)", type: "enum", values: ["pin", "target", "allow"], default: "allow", agent: true,
                      valueLabels: { pin: "auf der installierten Version bleiben", target: "auf Zielversion (unten)", allow: "keine Vorgabe" },
                      help: "Funktionsupdates werden nie automatisch freigegeben — sie erscheinen unter Windows Update und brauchen eine Freigabe." },
  featureTarget:    { group: "Updates", label: "Zielversion für Funktionsupdates", type: "enum", values: ["24H2", "25H2", "26H2"], default: "25H2", agent: true },

  // Seit Agent 2.6 (Kap. 100): Wiederherstellung.
  bitlockerBackup:  { group: "Sicherheit", label: "BitLocker-Wiederherstellungsschlüssel sichern", type: "bool", default: true, agent: true,
                      help: "Verschlüsselt in der Doku, sichtbar nur mit Recht auf Kennwörter; jeder Abruf steht im Verlauf." },
  lapsEnabled:      { group: "Sicherheit", label: "Lokales Admin-Kennwort verwalten (LAPS)", type: "bool", default: false, agent: true,
                      help: "Setzt regelmäßig ein Zufallskennwort und legt es verschlüsselt ab. Nicht auf Domänencontrollern." },
  lapsAccount:      { group: "Sicherheit", label: "LAPS-Konto", type: "enum", values: ["emha-admin", "builtin"], default: "emha-admin", agent: true,
                      valueLabels: { "emha-admin": "eigenes Konto emha-admin (wird angelegt)", builtin: "eingebautes Administratorkonto" } },
  lapsRotateDays:   { group: "Sicherheit", label: "LAPS: neues Kennwort alle … Tage", type: "int", min: 1, max: 365, default: 30, agent: true },

  // Seit Agent 2.6 (Kap. 99): Benutzer.
  trayEnabled:      { group: "Benutzer", label: "Symbol in der Taskleiste", type: "bool", default: true, agent: true },
  userHelpEnabled:  { group: "Benutzer", label: "„Hilfe anfordern“ im Taskleistensymbol", type: "bool", default: true, agent: true },

  updateChannel:    { group: "Agent", label: "Update-Kanal", type: "enum", values: ["stable", "beta", "dev"], default: "stable", agent: true },
  updateRing:       { group: "Agent", label: "Update-Ring", type: "int", min: 0, max: 3, default: 3, agent: true },
};

// Prüft EINE Ebene (ein Teilobjekt) und liefert {settings, error}. Unbekannte Schlüssel sind ein
// Fehler, kein stilles Weglassen — sonst tippt jemand "scriptEnabled" und wundert sich.
// null/"" als Wert heißt: diese Ebene überschreibt die Einstellung nicht (mehr).
function validateLayer(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { error: "Einstellungen fehlen." };
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (!Object.prototype.hasOwnProperty.call(SETTINGS, key)) return { error: `Unbekannte Einstellung: ${String(key).slice(0, 60)}` };
    if (value === null || value === "") continue;
    const def = SETTINGS[key];
    if (def.type === "bool") {
      if (typeof value !== "boolean") return { error: `${def.label}: ja oder nein erwartet.` };
    } else if (def.type === "int") {
      if (typeof value !== "number" || !Number.isInteger(value)) return { error: `${def.label}: ganze Zahl erwartet.` };
      if (value < def.min || value > def.max) return { error: `${def.label}: erlaubt sind ${def.min} bis ${def.max}.` };
    } else if (def.type === "enum") {
      if (!def.values.includes(value)) return { error: `${def.label}: unzulässiger Wert.` };
    }
    out[key] = value;
  }
  return { settings: out };
}

// layers: [{scope, label, settings}] in beliebiger Reihenfolge; sortiert wird hier.
// Ergebnis: { values: {key: value}, sources: {key: {scope, label, inherited, overrides}} }
//   inherited  — der Wert kommt von einer höheren Ebene als der spezifischsten vorhandenen
//   overrides  — diese Ebene hat einen Wert einer höheren Ebene überschrieben (Kap. 60)
function effectivePolicy(layers) {
  const sorted = [...(layers || [])]
    .filter((l) => l && SCOPES.includes(l.scope))
    .sort((a, b) => SCOPES.indexOf(a.scope) - SCOPES.indexOf(b.scope));
  const values = {};
  const sources = {};
  for (const [key, def] of Object.entries(SETTINGS)) {
    values[key] = def.default;
    sources[key] = { scope: "default", label: "Standard", overrides: false };
  }
  for (const layer of sorted) {
    const s = layer.settings || {};
    for (const key of Object.keys(SETTINGS)) {
      if (!Object.prototype.hasOwnProperty.call(s, key) || s[key] === null || s[key] === undefined) continue;
      const previous = sources[key];
      const def = SETTINGS[key];
      // Gespeicherte Werte aus der Zeit vor einer engeren Grenze (metricsSeconds < 300) auf die
      // heutige Grenze ziehen, statt sie ungeprüft an den Agenten zu geben.
      values[key] = def.type === "int" && typeof s[key] === "number"
        ? Math.min(def.max, Math.max(def.min, s[key]))
        : s[key];
      sources[key] = { scope: layer.scope, label: layer.label || SCOPE_LABELS[layer.scope], overrides: previous.scope !== "default" };
    }
  }
  return { values, sources };
}

// Erlaubt die effektive Richtlinie eine Fähigkeit? Eine Stelle für Server (Befehlsroute,
// command-queue.js) — der Agent hat dieselbe Regel in Policy.cs.
//   bool-Einstellung      muss true sein
//   Zugriffs-Einstellung  (filesAccess, registryAccess) nicht "none"; level "full" verlangt "full"
//   patchMode             nicht "off"; level "install" verlangt "approve" oder "auto"
function allows(values, capability, level = "") {
  if (!capability) return true;
  const v = values ? values[capability] : undefined;
  if (capability === "patchMode") return level === "install" ? v === "approve" || v === "auto" : typeof v === "string" && v !== "off";
  if (typeof v === "boolean") return v;
  if (typeof v !== "string" || v === "none") return false;
  return level !== "full" || v === "full";
}

// Nur der Teil, den der Agent braucht (Kap. 61) — und damit auch nur der Teil, den ein
// abgeflossenes Agent-Credential über diesen Rechner erfährt.
function agentView(values) {
  const out = {};
  for (const [key, def] of Object.entries(SETTINGS)) if (def.agent) out[key] = values[key];
  return out;
}

// Rolle eines Geräts (Kap. 59): ausdrücklich gesetzt gewinnt; sonst aus dem, was der Agent
// gemeldet hat. Die Ableitung ist bewusst grob — wer es genauer braucht, setzt die Rolle.
function deriveRole({ explicitRole, os, deviceType, serverRoles } = {}) {
  if (explicitRole && Object.prototype.hasOwnProperty.call(ROLES, explicitRole)) return explicitRole;
  const o = String(os || "").toLowerCase();
  const t = String(deviceType || "").toLowerCase();
  const roles = (Array.isArray(serverRoles) ? serverRoles : []).map((r) => String(r).toLowerCase().trim());
  // Der Agent meldet die Rollen als Anzeigenamen aus Win32_ServerFeature — in der Sprache des
  // Systems. Deshalb Englisch UND Deutsch, und die Gerätart, die der Agent selbst schon daraus
  // abgeleitet hat (SystemCollector.DeriveDeviceType).
  const isDc = t.includes("domain controller") ||
    roles.some((r) => r === "ad-domain-services" || r.includes("active directory domain services") || r.includes("active directory-domänendienste"));
  const isRdsh = t.includes("terminalserver") ||
    roles.some((r) => r === "rds-rd-server" || r.includes("remote desktop session host") || r.includes("remotedesktop-sitzungshost"));
  // Genau "Hyper-V": die Verwaltungstools und das PowerShell-Modul heißen ähnlich und stehen auf
  // fast jedem Server.
  const isHyperV = t.includes("hyper-v") || roles.some((r) => r === "hyper-v");
  if (o.includes("server") || isDc || isRdsh || isHyperV) {
    if (isDc) return "domain-controller";
    if (isRdsh) return "terminal-server";
    if (isHyperV) return "hyper-v-host";
    return "windows-server";
  }
  if (/(notebook|laptop|portable|tablet)/.test(t)) return "windows-notebook";
  return "windows-workstation";
}

// Kap. 90/94: liegt `now` im Wartungsfenster? Tag und Stunde in der Ortszeit des GERÄTS — der
// Agent rechnet das selbst aus; diese Fassung hier ist für den Server (Planung, Anzeige) und
// arbeitet auf einem übergebenen Date, dessen getDay()/getHours() die gewünschte Zeitzone haben.
const DAY_INDEX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
function inMaintenanceWindow(values, now) {
  const start = values.patchHour;
  const hours = values.patchHours;
  for (let back = 0; back <= 1; back++) {
    // Ein Fenster Samstag 22 Uhr + 4 Stunden reicht bis Sonntag 2 Uhr — also auch den Vortag prüfen.
    const d = new Date(now.getTime() - back * 86400000);
    const dayOk = values.patchDay === "daily" || DAY_INDEX[values.patchDay] === d.getDay();
    if (!dayOk) continue;
    const begin = new Date(d.getFullYear(), d.getMonth(), d.getDate(), start, 0, 0);
    const end = new Date(begin.getTime() + hours * 3600000);
    if (now >= begin && now < end) return true;
  }
  return false;
}

module.exports = {
  SCOPES, SCOPE_LABELS, ROLES, SETTINGS, WEEKDAYS,
  validateLayer, effectivePolicy, agentView, deriveRole, inMaintenanceWindow, allows,
};
