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

// Köderdateien (Paket H4): Prüfregeln und Agent-Block. Selbst rein (lädt lib/incidents.js erst beim Aufruf).
const canary = require("../lib/canary");

const SCOPES = ["global", "role", "customer", "location", "device"];
// Oberflächen-Namen (Auftrag doku-rmm 2026-09-29, „weniger Begriffe"): die globale Ebene heißt
// überall „Globale Einstellungen", der eingebaute Wert ohne jede Ebene „Werkseinstellung".
const SCOPE_LABELS = { global: "Globale Einstellungen", role: "Geräterolle", customer: "Kunde", location: "Standort", device: "Gerät" };
const DEFAULT_LABEL = "Werkseinstellung";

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
// WinGet-Paket-ID (lib/winget.js, SoftwareTools.cs): Listen in der Richtlinie nur in dieser Form.
const PACKAGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.+_-]{1,120}$/;

// Der Katalog. `default` ist der Wert, wenn keine Ebene etwas sagt. `agent: true` heißt: diese
// Einstellung reist in der Heartbeat-Antwort zum Agenten (alles andere wertet nur der Server aus).
//
// Fernwartung in Stufen (Nutzerentscheidung 2026-09-28): statt sieben Einzelschaltern wählt eine
// Ebene eine Stufe; „Individuell" heißt, die Ebene setzt die Einzelschalter selbst. Eine Stufe
// setzt auf ihrer Ebene alle sieben Schalter — Einzelwerte in DERSELBEN Ebene gehen vor, tiefere
// Ebenen überschreiben wie gewohnt. Der Standard ist die Stufe „Standard" (vorher war alles
// Heikle aus: Nutzerentscheidung 2026-09-23, abgelöst). Das Terminal bleibt nur in „Voll".
const REMOTE_LEVELS = {
  restricted: { toolsEnabled: true, scriptsEnabled: false, terminalEnabled: false, filesAccess: "none", registryAccess: "none", softwareEnabled: false, remoteConsent: "user-consent" },
  standard:   { toolsEnabled: true, scriptsEnabled: true, terminalEnabled: false, filesAccess: "read", registryAccess: "read", softwareEnabled: true, remoteConsent: "user-consent-if-logged-in" },
  full:       { toolsEnabled: true, scriptsEnabled: true, terminalEnabled: true, filesAccess: "full", registryAccess: "full", softwareEnabled: true, remoteConsent: "unattended" },
};
const REMOTE_KEYS = Object.keys(REMOTE_LEVELS.standard);

// Für den Editor: `advanced` steht eingeklappt unter „Erweitert"; `showIf` blendet eine
// Einstellung aus, solange sie nichts bewirkt (z. B. LAPS-Konto bei ausgeschaltetem LAPS). Beides
// ist nur Darstellung — gespeichert und ausgewertet wird alles wie bisher.
const SETTINGS = {
  heartbeatSeconds: { advanced: true, group: "Kommunikation", label: "Heartbeat-Intervall (Sekunden)", type: "int", min: 15, max: 600, default: 60, agent: true },
  // Mindestens 300 s (Tiefe-Audit A8, Szenario 19): im Minutentakt wüchsen die Rohwerte bei 3.000
  // Geräten auf etwa 96 GB in 30 Tagen. Ältere Richtlinien mit kleinerem Wert hebt
  // effectivePolicy() auf 300 an; der Server nimmt zudem höchstens 30 Messpakete je Sammelstunde an.
  metricsSeconds:   { advanced: true, group: "Kommunikation", label: "Messwert-Intervall (Sekunden)", type: "int", min: 300, max: 3600, default: 300, agent: true },
  inventoryHour:    { advanced: true, group: "Kommunikation", label: "Inventar täglich um (Stunde)", type: "int", min: 0, max: 23, default: 3, agent: true },

  remoteLevel:      { group: "Fernwartung", label: "Fernwartung", type: "enum", values: ["restricted", "standard", "full"], default: "standard",
                      valueLabels: { restricted: "Eingeschränkt", standard: "Standard", full: "Voll", custom: "Individuell" },
                      valueHelp: {
                        restricted: "Dienste, Prozesse und Ereignisanzeige ansehen; Fernsteuerung nur mit Zustimmung.",
                        standard: "Dazu Skripte, Software, Dateien und Registry lesen; Fernsteuerung ohne Rückfrage, wenn niemand angemeldet ist.",
                        full: "Alles, auch Live-Terminal und Dateien/Registry ändern; Fernsteuerung immer ohne Rückfrage.",
                      } },
  toolsEnabled:     { group: "Fernwartung", label: "Dienste, Prozesse, Ereignisanzeige", type: "bool", default: true, agent: true, level: true,
                      help: "Hintergrund-Werkzeuge in der Geräteansicht (Kap. 79)." },
  scriptsEnabled:   { group: "Fernwartung", label: "Skripte und Befehle (PowerShell/CMD)", type: "bool", default: true, agent: true, level: true,
                      help: "Führt Code als SYSTEM aus." },
  terminalEnabled:  { group: "Fernwartung", label: "Live-Terminal", type: "bool", default: false, agent: true, level: true },
  filesAccess:      { group: "Fernwartung", label: "Dateizugriff", type: "enum", values: ["none", "read", "full"], default: "read", agent: true, level: true,
                      valueLabels: { none: "keiner", read: "nur lesen/herunterladen", full: "lesen und ändern" } },
  registryAccess:   { group: "Fernwartung", label: "Registry-Zugriff", type: "enum", values: ["none", "read", "full"], default: "read", agent: true, level: true,
                      valueLabels: { none: "keiner", read: "nur lesen", full: "lesen und ändern" } },
  softwareEnabled:  { group: "Fernwartung", label: "Software installieren/entfernen", type: "bool", default: true, agent: true, level: true },
  remoteConsent:    { group: "Fernwartung", label: "Fernsteuerung (Remote Desktop)", type: "enum",
                      values: ["unattended", "user-consent", "user-consent-if-logged-in", "disabled"], default: "user-consent-if-logged-in", agent: true, level: true,
                      valueLabels: { unattended: "ohne Rückfrage", "user-consent": "immer mit Zustimmung", "user-consent-if-logged-in": "Zustimmung, wenn jemand angemeldet ist", disabled: "gesperrt" } },

  patchMode:        { group: "Updates", label: "Windows Update", type: "enum", values: ["off", "scan", "approve", "auto"], default: "scan", agent: true,
                      valueLabels: { off: "nicht verwalten", scan: "nur erkennen", approve: "nach Freigabe installieren", auto: "automatisch nach Regel" } },
  patchAutoApprove: { showIf: { patchMode: ["auto"] }, group: "Updates", label: "Automatisch freigeben", type: "enum", values: ["none", "critical", "security", "all"], default: "security",
                      valueLabels: { none: "nichts", critical: "nur kritische", security: "Sicherheits- und kritische Updates", all: "alles außer Treibern" } },
  patchDay:         { showIf: { patchMode: ["approve", "auto"] }, group: "Updates", label: "Wartungsfenster: Tag", type: "enum", values: WEEKDAYS, default: "sat", agent: true,
                      valueLabels: { daily: "täglich", mon: "Montag", tue: "Dienstag", wed: "Mittwoch", thu: "Donnerstag", fri: "Freitag", sat: "Samstag", sun: "Sonntag" } },
  patchHour:        { showIf: { patchMode: ["approve", "auto"] }, group: "Updates", label: "Wartungsfenster: Beginn (Stunde)", type: "int", min: 0, max: 23, default: 22, agent: true },
  patchHours:       { showIf: { patchMode: ["approve", "auto"] }, group: "Updates", label: "Wartungsfenster: Dauer (Stunden)", type: "int", min: 1, max: 12, default: 4, agent: true },
  rebootPolicy:     { showIf: { patchMode: ["approve", "auto"] }, group: "Updates", label: "Neustart nach Updates", type: "enum", values: ["never", "window", "notify", "force_after_deadline"], default: "window", agent: true,
                      valueLabels: { never: "nie automatisch", window: "im Wartungsfenster", notify: "Benutzer benachrichtigen", force_after_deadline: "nach Frist erzwingen" } },
  rebootDeadlineHours: { showIf: { rebootPolicy: ["force_after_deadline"] }, group: "Updates", label: "Frist bis zum erzwungenen Neustart (Stunden)", type: "int", min: 1, max: 720, default: 72, agent: true },
  patchRing:        { advanced: true, group: "Updates", label: "Rollout-Ring", type: "int", min: 0, max: 3, default: 3, agent: true,
                      help: "0 intern, 1 Pilot, 2 Teilmenge, 3 Rest (Kap. 92)." },
  // Gesundheits-Tor (Tiefen-Audit A8, P1-3): nur Server, geht nicht an den Agenten.
  patchGateHours:   { advanced: true, group: "Updates", label: "Gesundheits-Tor: niedrigeren Ring … Stunden beobachten", type: "int", min: 0, max: 336, default: 24,
                      help: "Ein Gerät ab Ring 1 installiert ein Update erst, wenn der Ring darunter es seit so vielen Stunden hat. 0 = nur die Zeit nach der Freigabe zählt." },
  // Seit Agent 2.6 (Kap. 90/91): Treiber/Firmware und Funktionsupdates über Windows Update steuern.
  driverUpdates:    { showIf: { patchMode: ["scan", "approve", "auto"] }, group: "Updates", label: "Treiber und Firmware über Windows Update", type: "enum", values: ["block", "approve", "auto"], default: "approve", agent: true,
                      valueLabels: { block: "nicht anbieten", approve: "anzeigen, nach Freigabe installieren", auto: "wie andere Updates automatisch freigeben" } },
  featureUpdates:   { showIf: { patchMode: ["scan", "approve", "auto"] }, group: "Updates", label: "Funktionsupdates (neue Windows-Version)", type: "enum", values: ["pin", "target", "allow"], default: "allow", agent: true,
                      valueLabels: { pin: "auf der installierten Version bleiben", target: "auf Zielversion (unten)", allow: "keine Vorgabe" },
                      help: "Funktionsupdates werden nie automatisch freigegeben — sie erscheinen unter Windows Update und brauchen eine Freigabe." },
  featureTarget:    { showIf: { featureUpdates: ["target"] }, group: "Updates", label: "Zielversion für Funktionsupdates", type: "enum", values: ["24H2", "25H2", "26H2"], default: "25H2", agent: true },

  // Software-Updates von Drittanbietern über WinGet (Welle 1, 2026-09-30; swupdates.js). Nur Server:
  // der Agent bekommt je Paket einen WINGET_UPGRADE-Befehl, er kennt die Richtlinie nicht. Deshalb
  // geht das auch mit den heutigen, unsignierten Agenten ohne Update.
  swUpdateMode:     { group: "Software-Updates", label: "Software-Updates (Drittanbieter, WinGet)", type: "enum", values: ["off", "report", "auto"], default: "report",
                      valueLabels: { off: "aus", report: "nur melden", auto: "automatisch installieren" },
                      help: "Nur Pakete aus der WinGet-Quelle. „Nur melden“ zeigt fällige Updates; installiert wird dann erst nach „Jetzt freigeben“." },
  swUpdateDay:      { showIf: { swUpdateMode: ["report", "auto"] }, group: "Software-Updates", label: "Software-Updates: Tag", type: "enum", values: WEEKDAYS, default: "daily",
                      valueLabels: { daily: "täglich", mon: "Montag", tue: "Dienstag", wed: "Mittwoch", thu: "Donnerstag", fri: "Freitag", sat: "Samstag", sun: "Sonntag" } },
  swUpdateHour:     { showIf: { swUpdateMode: ["report", "auto"] }, group: "Software-Updates", label: "Software-Updates: Beginn (Stunde)", type: "int", min: 0, max: 23, default: 12 },
  swUpdateHours:    { showIf: { swUpdateMode: ["report", "auto"] }, group: "Software-Updates", label: "Software-Updates: Dauer (Stunden)", type: "int", min: 1, max: 12, default: 2 },
  swUpdateRing:     { showIf: { swUpdateMode: ["report", "auto"] }, group: "Software-Updates", label: "Software-Updates: Ring", type: "int", min: 0, max: 3, default: 3,
                      help: "0 = Testgeräte (zuerst), 1 Pilot, 2 Teilmenge, 3 Rest." },
  swUpdateDelayDays: { showIf: { swUpdateMode: ["report", "auto"] }, group: "Software-Updates", label: "Software-Updates: Verzögerung je Ring (Tage)", type: "int", min: 0, max: 30, default: 2,
                      help: "Ring n installiert n × so viele Tage nach dem Erscheinen. Dazu gilt das Gesundheits-Tor wie bei Windows Update." },
  swUpdateAllow:    { showIf: { swUpdateMode: ["auto"] }, group: "Software-Updates", label: "Freigabeliste (Paket-IDs)", type: "idlist", max: 200, default: [],
                      help: "Leer = alle Pakete. Sonst nur diese automatisch, z. B. Google.Chrome, 7zip.7zip." },
  swUpdateBlock:    { showIf: { swUpdateMode: ["report", "auto"] }, group: "Software-Updates", label: "Ausschlussliste (Paket-IDs)", type: "idlist", max: 200, default: [],
                      help: "Diese Pakete nie aktualisieren (z. B. Fachsoftware mit fester Version)." },
  swUpdateReboot:   { showIf: { swUpdateMode: ["report", "auto"] }, group: "Software-Updates", label: "Neustart nach Software-Updates", type: "enum", values: ["never", "notify"], default: "notify",
                      valueLabels: { never: "nie, nur anzeigen", notify: "Benutzer fragen" }, help: "Ein Neustart wird nie erzwungen." },
  swUpdateAlertAfter: { advanced: true, group: "Software-Updates", label: "Software-Updates: Alarm nach … Fehlschlägen in Folge", type: "int", min: 1, max: 3, default: 3,
                      help: "Höchstens 3: mehr als drei Versuche je Version macht die Richtlinie nicht." },

  // Backup-Überwachung (Welle 2, 2026-09-30; backups.js, backup-engine.js). Nur Server: der Agent
  // bekommt das lesende Bibliotheksskript backup-monitor als RUN_SCRIPT — geht mit den heutigen
  // Agenten ohne Update, braucht aber „Skripte und Befehle" in der Fernwartung.
  backupMonitor:    { group: "Datensicherung", label: "Backup-Überwachung (Veeam, Windows-Server-Sicherung)", type: "enum", values: ["off", "auto", "on"], default: "auto",
                      valueLabels: { off: "aus", auto: "automatisch (Server; andere Geräte, sobald ein Sicherungsprogramm gefunden wurde)", on: "alle Geräte" },
                      help: "Liest Sicherungsjobs und Läufe aus Veeam Backup & Replication, Veeam Agent und der Windows-Server-Sicherung. Braucht „Skripte und Befehle“ in der Fernwartung. Andere Geräte als Server werden bei „automatisch“ einmal am Tag nach einem Sicherungsprogramm abgesucht." },
  backupIntervalMinutes: { showIf: { backupMonitor: ["auto", "on"] }, group: "Datensicherung", label: "Datensicherung: Abfrage alle … Minuten", type: "int", min: 30, max: 1440, default: 120 },
  backupMaxAgeHours: { showIf: { backupMonitor: ["auto", "on"] }, group: "Datensicherung", label: "Datensicherung: Alarm, wenn die letzte erfolgreiche Sicherung älter ist als … Stunden", type: "int", min: 1, max: 720, default: 26,
                      help: "Vorgabe 26 h: eine tägliche Sicherung darf sich um zwei Stunden verspäten (auch über die Zeitumstellung). Je Job lässt sich ein eigener Wert setzen." },
  backupWarnAfter:  { showIf: { backupMonitor: ["auto", "on"] }, group: "Datensicherung", label: "Datensicherung: Alarm nach … Warnungen in Folge", type: "int", min: 1, max: 10, default: 3,
                      help: "Ein fehlgeschlagener Lauf alarmiert sofort, eine Warnung erst, wenn sie sich so oft wiederholt." },
  backupTicket:     { showIf: { backupMonitor: ["auto", "on"] }, group: "Datensicherung", label: "Datensicherung: bei Alarm ein Ticket anlegen", type: "bool", default: true,
                      help: "An: es gilt der Kundenschalter „Automatische Vorgänge“ der Kundenakte (Vorgabe an); aus: nie ein Ticket. Ein neuer Alarm desselben Jobs landet im offenen Ticket." },

  // Virenschutz-Überwachung (Welle 4, 2026-09-30; av.js, av-engine.js). Alle Windows-Geräte: der
  // Agent bekommt das lesende Bibliotheksskript av-monitor als RUN_SCRIPT — ohne Agent-Update,
  // braucht aber „Skripte und Befehle" in der Fernwartung.
  avMonitor:        { group: "Virenschutz", label: "Virenschutz-Überwachung (herstellerunabhängig)", type: "enum", values: ["off", "on"], default: "on",
                      valueLabels: { off: "aus", on: "an" },
                      help: "Liest Windows-Sicherheitscenter, Microsoft Defender und bekannte Drittprodukte (Sophos, ESET, Bitdefender, Kaspersky, Trend Micro, SentinelOne, CrowdStrike, Webroot, G DATA, Avast/AVG). Alarm bei fehlendem Virenschutz, abgeschaltetem Echtzeitschutz, veralteten Signaturen und Bedrohungen. Braucht „Skripte und Befehle“ in der Fernwartung." },
  avIntervalMinutes: { showIf: { avMonitor: ["on"] }, group: "Virenschutz", label: "Virenschutz: Abfrage alle … Minuten", type: "int", min: 60, max: 1440, default: 240 },
  avMaxSignatureAgeDays: { showIf: { avMonitor: ["on"] }, group: "Virenschutz", label: "Virenschutz: Warnung, wenn die Signaturen älter sind als … Tage", type: "int", min: 1, max: 30, default: 3,
                      help: "Gilt für Microsoft Defender (Signaturalter). Bei Drittprodukten zählt, was das Produkt dem Sicherheitscenter meldet (aktuell/veraltet)." },
  avTicket:         { showIf: { avMonitor: ["on"] }, group: "Virenschutz", label: "Virenschutz: bei Alarm ein Ticket anlegen", type: "bool", default: true,
                      help: "An: es gilt der Kundenschalter „Automatische Vorgänge“ der Kundenakte (Vorgabe an); aus: nie ein Ticket. Ein neuer Alarm desselben Geräts landet im offenen Ticket." },

  // Signierte Befehle (Paket H2, Signaturformat v1 §5): ab Agent 2.8 prüft das Gerät selbst die
  // WebAuthn-Signatur eines Technikers gegen die offline signierte Vertrauensliste. off = wie bisher,
  // warn = ausführen und melden, enforce = signaturpflichtige Typen nur signiert (Server UND Agent).
  // „enforce" setzt policy-routes.js nur mit mindestens zwei aktiven Schlüsseln in der Liste.
  signedCommands:   { group: "Sicherheit", label: "Signierte Befehle", type: "enum", values: ["off", "warn", "enforce"], default: "off", agent: true,
                      valueLabels: { off: "aus", warn: "warnen (unsignierte melden)", enforce: "erzwingen (nur signierte)" },
                      help: "Skripte, PowerShell/CMD, Terminal, Dateien, Registry, Fernsteuerung einrichten und Neustarts von Servern nur mit der Signatur eines Technikers (Windows Hello oder Sicherheitsschlüssel). Prüft der Agent ab Version 2.8; „erzwingen“ braucht mindestens zwei aktive Schlüssel in der hochgeladenen Vertrauensliste (RMM › RMM-Einstellungen › Erweitert › Signierschlüssel)." },
  // Seit Agent 2.6 (Kap. 100): Wiederherstellung.
  bitlockerBackup:  { group: "Sicherheit", label: "BitLocker-Wiederherstellungsschlüssel sichern", type: "bool", default: true, agent: true,
                      help: "Verschlüsselt in der Doku, sichtbar nur mit Recht auf Kennwörter; jeder Abruf steht im Verlauf." },
  lapsEnabled:      { group: "Sicherheit", label: "Lokales Admin-Kennwort verwalten (LAPS)", type: "bool", default: false, agent: true,
                      help: "Setzt regelmäßig ein Zufallskennwort und legt es verschlüsselt ab. Nicht auf Domänencontrollern." },
  lapsAccount:      { showIf: { lapsEnabled: [true] }, group: "Sicherheit", label: "LAPS-Konto", type: "enum", values: ["emha-admin", "builtin"], default: "emha-admin", agent: true,
                      valueLabels: { "emha-admin": "eigenes Konto emha-admin (wird angelegt)", builtin: "eingebautes Administratorkonto" } },
  lapsRotateDays:   { showIf: { lapsEnabled: [true] }, group: "Sicherheit", label: "LAPS: neues Kennwort alle … Tage", type: "int", min: 1, max: 365, default: 30, agent: true },

  // Seit Agent 2.8 (Paket H4): Köderdateien. Gehen NICHT einzeln an den Agenten (kein `agent: true`),
  // sondern als ein Block `canary` (agentView unten, lib/canary.js). Grenzen wie im Agenten.
  canaryEnabled:    { group: "Köderdateien", label: "Köderdateien (Ransomware-Frühwarnung)", type: "bool", default: false,
                      help: "Ab Agent 2.8: legt einige unauffällige Dateien in die Dokumente und meldet sofort, wenn etwas sie ändert, umbenennt oder löscht — Vorfall-Alarm, auch im Wartungsfenster. OneDrive- und Netzwerkordner bleiben aus." },
  canaryAction:     { showIf: { canaryEnabled: [true] }, group: "Köderdateien", label: "Bei Auslösung", type: "enum", values: ["alert", "isolate"], default: "alert",
                      valueLabels: { alert: "nur melden", isolate: "melden und Gerät isolieren" },
                      help: "Isoliert wird erst, wenn zwei verschiedene Köder binnen 10 Minuten geändert oder umbenannt wurden, und nur nach angekommener Meldung. Löschen meldet nur. Aufheben im Vorfall („Isolierung aufheben“) — dafür braucht die Fernwartung „Skripte und Befehle“." },
  canaryCount:      { showIf: { canaryEnabled: [true] }, group: "Köderdateien", label: "Köder je Ordner", type: "int", min: 1, max: 6, default: 3 },
  canaryPaths:      { showIf: { canaryEnabled: [true] }, group: "Köderdateien", label: "Zusätzliche Ordner", type: "pathlist", max: 10, default: [],
                      help: "Immer dabei: Öffentliche Dokumente und die Dokumente jedes angemeldeten Benutzers. Hier lokale Ordner wie D:\\Daten oder %PUBLIC%\\Daten — keine Freigaben, keine Platzhalter." },
  canaryIsolateDelaySeconds: { showIf: { canaryEnabled: [true], canaryAction: ["isolate"] }, group: "Köderdateien", label: "Bedenkzeit vor dem Isolieren (Sekunden)", type: "int", min: 0, max: 900, default: 0,
                      help: "Wird die Richtlinie in dieser Zeit auf „nur melden“ gestellt, bricht der Agent die Isolierung ab." },
  canaryAllowHosts: { showIf: { canaryEnabled: [true], canaryAction: ["isolate"] }, group: "Köderdateien", label: "Beim Isolieren zusätzlich erreichbar", type: "hostlist", max: 10, default: [],
                      help: "Der eigene Server und die Fernsteuerung bleiben immer erreichbar (wie im Vorfall-Modus). Hier z. B. ein Proxy." },
  canaryDeadmanHours: { showIf: { canaryEnabled: [true], canaryAction: ["isolate"] }, group: "Köderdateien", label: "Totmannschalter (Stunden)", type: "int", min: 0, max: 168, default: 24,
                      help: "So viele Stunden ohne Kontakt zum Server hebt das Gerät die Isolierung selbst auf. 0 = aus." },

  // Seit Agent 2.6 (Kap. 99): Benutzer.
  trayEnabled:      { group: "Benutzer", label: "Symbol in der Taskleiste", type: "bool", default: true, agent: true },
  userHelpEnabled:  { showIf: { trayEnabled: [true] }, group: "Benutzer", label: "„Hilfe anfordern“ im Taskleistensymbol", type: "bool", default: true, agent: true },

  updateChannel:    { advanced: true, group: "Agent", label: "Update-Kanal", type: "enum", values: ["stable", "beta", "dev"], default: "stable", agent: true },
  updateRing:       { advanced: true, group: "Agent", label: "Update-Ring", type: "int", min: 0, max: 3, default: 3, agent: true },
};

// Die Oberfläche braucht die Werte der Stufen (Wechsel zu „Individuell" beginnt mit ihnen).
SETTINGS.remoteLevel.presets = REMOTE_LEVELS;

// Vorlagen für „Richtlinie anlegen" (Auftrag doku-rmm 2026-09-29): fertige Ausgangspunkte mit
// sinnvollen Werten, damit niemand zwanzig Schalter von Hand setzen muss. Eine Vorlage ist nur ein
// Startwert im Dialog — gespeichert wird, was danach im Formular steht (validateLayer wie immer).
// `for` schlägt vor, wofür die Vorlage gedacht ist (Reihenfolge im Dialog, kein Zwang).
const POLICY_TEMPLATES = {
  empty: {
    label: "Leer — nur einzelne Werte ändern",
    description: "Übernimmt alles von oben. Du stellst danach nur die Werte ein, die abweichen sollen.",
    for: ["global", "role", "customer", "location", "device"],
    settings: {},
  },
  workstation: {
    label: "Arbeitsplätze pflegeleicht",
    description: "Fernwartung Standard, Sicherheits-Updates automatisch im Wartungsfenster, Programme (WinGet) automatisch aktualisieren, vor dem Neustart wird der Benutzer benachrichtigt. Für die Geräterollen Windows-Arbeitsplatz und Windows-Notebook.",
    for: ["role"],
    settings: { remoteLevel: "standard", patchMode: "auto", patchAutoApprove: "security", rebootPolicy: "notify", swUpdateMode: "auto", swUpdateReboot: "notify", trayEnabled: true, userHelpEnabled: true },
  },
  server: {
    label: "Server vorsichtig",
    description: "Updates nur nach Freigabe, Programm-Updates nur melden, nie ein automatischer Neustart, kein Taskleistensymbol. Fernwartung Standard.",
    for: ["role", "location", "device"],
    settings: { remoteLevel: "standard", patchMode: "approve", rebootPolicy: "never", swUpdateMode: "report", swUpdateReboot: "never", trayEnabled: false },
  },
  monitorOnly: {
    label: "Nur überwachen",
    description: "Ansehen ja, eingreifen kaum: Fernwartung eingeschränkt (keine Skripte, keine Software, Fernsteuerung nur mit Zustimmung), Windows Update nur erkennen.",
    for: ["role", "customer", "location", "device"],
    settings: { remoteLevel: "restricted", patchMode: "scan" },
  },
  fullAccess: {
    label: "Voller Fernzugriff",
    description: "Alles erlaubt, auch Live-Terminal und Dateien ändern; Fernsteuerung ohne Rückfrage. Für eigene Geräte oder Kunden mit Vollbetreuung.",
    for: ["customer", "location", "device"],
    settings: { remoteLevel: "full" },
  },
  secure: {
    label: "Sicherheit verschärft",
    description: "BitLocker-Schlüssel sichern und das lokale Admin-Kennwort verwalten (LAPS, alle 30 Tage neu). Nicht für Domain Controller.",
    for: ["customer", "location", "device"],
    settings: { bitlockerBackup: true, lapsEnabled: true, lapsAccount: "emha-admin", lapsRotateDays: 30 },
  },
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
    } else if (def.type === "idlist") {
      // Paket-IDs: Whitelist-Form wie SoftwareTools.cs — nie freier Text (Befehlszeile des Agenten).
      if (!Array.isArray(value)) return { error: `${def.label}: Liste von Paket-IDs erwartet.` };
      if (value.length > def.max) return { error: `${def.label}: höchstens ${def.max} Einträge.` };
      const bad = value.find((x) => typeof x !== "string" || !PACKAGE_ID_RE.test(x));
      if (bad !== undefined) return { error: `${def.label}: „${String(bad).slice(0, 60)}“ ist keine gültige Paket-ID.` };
      out[key] = [...new Map(value.map((x) => [x.toLowerCase(), x])).values()];
      continue;
    } else if (def.type === "pathlist" || def.type === "hostlist") {
      // Köderdateien (Paket H4): lokale Ordner bzw. Hostnamen/IPv4 — dieselben Regeln wie im Agenten.
      const r = def.type === "pathlist" ? canary.checkPaths(value, def.label) : canary.checkHosts(value, def.label);
      if (r.error) return { error: r.error };
      out[key] = r.value;
      continue;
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
    sources[key] = { scope: "default", label: DEFAULT_LABEL, overrides: false };
  }
  for (const layer of sorted) {
    const s = expandLevel(layer.settings);
    for (const key of Object.keys(SETTINGS)) {
      if (key === "remoteLevel") continue;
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
  // Die Stufe ist abgeleitet: passt das Ergebnis zu einer Stufe, heißt es so, sonst „Individuell".
  // Herkunft = die spezifischste Ebene, die einen der sieben Schalter gesetzt hat.
  values.remoteLevel = levelOf(values);
  sources.remoteLevel = REMOTE_KEYS.map((k) => sources[k])
    .reduce((a, b) => (SCOPES.indexOf(b.scope) > SCOPES.indexOf(a.scope) ? b : a));
  return { values, sources };
}

// Eine Ebene mit Stufe: die Stufe setzt alle sieben Schalter, Einzelwerte derselben Ebene gehen vor.
function expandLevel(settings) {
  const s = settings || {};
  const preset = REMOTE_LEVELS[s.remoteLevel];
  return preset ? { ...preset, ...s } : s;
}

function levelOf(values) {
  return Object.keys(REMOTE_LEVELS).find((lvl) => REMOTE_KEYS.every((k) => values[k] === REMOTE_LEVELS[lvl][k])) || "custom";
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
  // Köderdateien (Agent 2.8, Paket H4): ein Block statt Einzelwerten, Feldnamen wie im Agenten.
  out.canary = canary.agentBlock(values);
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
  SCOPES, SCOPE_LABELS, DEFAULT_LABEL, ROLES, SETTINGS, WEEKDAYS, PACKAGE_ID_RE, REMOTE_LEVELS, REMOTE_KEYS, POLICY_TEMPLATES,
  validateLayer, effectivePolicy, agentView, deriveRole, inMaintenanceWindow, allows,
};
