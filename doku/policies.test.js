// Tests für policies.js — Vererbung der Richtlinien (Masterplan Kap. 58–62).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const p = require("./policies");

test("ohne Ebenen gilt die Stufe Standard — Terminal aus, Dateien und Registry nur lesen", () => {
  const { values, sources } = p.effectivePolicy([]);
  assert.equal(values.remoteLevel, "standard");
  assert.equal(values.scriptsEnabled, true);
  assert.equal(values.softwareEnabled, true);
  assert.equal(values.terminalEnabled, false);
  assert.equal(values.filesAccess, "read");
  assert.equal(values.registryAccess, "read");
  assert.equal(values.remoteConsent, "user-consent-if-logged-in");
  assert.equal(sources.scriptsEnabled.scope, "default");
  assert.equal(sources.remoteLevel.scope, "default");
  // Die Vorgabewerte im Katalog SIND die Stufe Standard.
  for (const k of p.REMOTE_KEYS) assert.equal(p.SETTINGS[k].default, p.REMOTE_LEVELS.standard[k], k);
});

test("Stufe setzt alle Schalter ihrer Ebene, Einzelwerte derselben und tieferer Ebenen gehen vor", () => {
  const eff = p.effectivePolicy([
    { scope: "customer", label: "Kunde A", settings: { remoteLevel: "full" } },
    { scope: "location", label: "Standort B", settings: { remoteLevel: "restricted", softwareEnabled: true } },
    { scope: "device", label: "Gerät C", settings: { filesAccess: "read" } },
  ]);
  assert.equal(eff.values.remoteConsent, "user-consent");
  assert.equal(eff.sources.remoteConsent.label, "Standort B");
  assert.equal(eff.values.softwareEnabled, true);
  assert.equal(eff.values.filesAccess, "read");
  assert.equal(eff.values.remoteLevel, "custom");
  assert.equal(eff.sources.remoteLevel.label, "Gerät C");
  const full = p.effectivePolicy([{ scope: "customer", label: "Kunde A", settings: { remoteLevel: "full" } }]);
  assert.equal(full.values.remoteLevel, "full");
  assert.equal(full.values.terminalEnabled, true);
  assert.equal(full.values.remoteConsent, "unattended");
  assert.equal(full.sources.remoteLevel.label, "Kunde A");
  assert.equal("remoteLevel" in p.agentView(full.values), false);
  assert.match(p.validateLayer({ remoteLevel: "custom" }).error, /unzulässig/);
});

test("die spezifischste Ebene gewinnt, unabhängig von der Reihenfolge der Eingabe", () => {
  const layers = [
    { scope: "device", label: "Gerät X", settings: { patchHour: 3 } },
    { scope: "global", label: "Global", settings: { patchHour: 22, scriptsEnabled: true } },
    { scope: "customer", label: "Kunde A", settings: { patchHour: 20 } },
    { scope: "role", label: "Rolle Server", settings: { rebootPolicy: "never" } },
  ];
  const { values, sources } = p.effectivePolicy(layers);
  assert.equal(values.patchHour, 3);
  assert.equal(sources.patchHour.label, "Gerät X");
  assert.equal(sources.patchHour.overrides, true);          // Kap. 60: "Overridden"
  assert.equal(values.scriptsEnabled, true);
  assert.equal(sources.scriptsEnabled.label, "Global");
  assert.equal(sources.scriptsEnabled.overrides, false);    // erste Ebene mit Wert: "Inherited"
  assert.equal(values.rebootPolicy, "never");
});

test("null in einer Ebene überschreibt nicht", () => {
  const { values } = p.effectivePolicy([
    { scope: "global", settings: { patchHour: 21 } },
    { scope: "location", settings: { patchHour: null } },
  ]);
  assert.equal(values.patchHour, 21);
});

test("validateLayer lehnt Unbekanntes und Falsches ab", () => {
  assert.match(p.validateLayer({ scriptEnabled: true }).error, /Unbekannte Einstellung/);
  assert.match(p.validateLayer({ scriptsEnabled: "ja" }).error, /ja oder nein/);
  assert.match(p.validateLayer({ patchHour: 24 }).error, /0 bis 23/);
  assert.match(p.validateLayer({ patchHour: 2.5 }).error, /ganze Zahl/);
  assert.match(p.validateLayer({ filesAccess: "alles" }).error, /unzulässig/);
  assert.match(p.validateLayer(null).error, /fehlen/);
  assert.match(p.validateLayer({ __proto__: { x: 1 }, constructor: 1 }).error, /Unbekannte/);
  assert.deepEqual(p.validateLayer({ patchHour: 4, scriptsEnabled: true, filesAccess: "read", patchDay: null }).settings,
    { patchHour: 4, scriptsEnabled: true, filesAccess: "read" });
});

test("agentView liefert nur, was der Agent braucht", () => {
  const { values } = p.effectivePolicy([]);
  const v = p.agentView(values);
  assert.equal(v.terminalEnabled, false);
  assert.equal("patchAutoApprove" in v, false); // wertet nur der Server aus
});

test("Rolle: ausdrücklich gewinnt, sonst aus OS, Gerätetyp und Serverrollen", () => {
  assert.equal(p.deriveRole({ explicitRole: "terminal-server", os: "Windows 11" }), "terminal-server");
  assert.equal(p.deriveRole({ explicitRole: "quatsch", os: "Windows 11 Pro" }), "windows-workstation");
  assert.equal(p.deriveRole({ os: "Windows 11 Pro", deviceType: "Notebook" }), "windows-notebook");
  assert.equal(p.deriveRole({ os: "Microsoft Windows Server 2022 Standard" }), "windows-server");
  assert.equal(p.deriveRole({ os: "Windows Server 2019", serverRoles: ["AD-Domain-Services", "DNS"] }), "domain-controller");
  assert.equal(p.deriveRole({ os: "Windows Server 2019", serverRoles: ["Hyper-V"] }), "hyper-v-host");
  assert.equal(p.deriveRole({}), "windows-workstation");
  // Review 2026-09-23: so meldet der Agent die Rollen wirklich (Anzeigenamen, lokalisiert).
  assert.equal(p.deriveRole({ os: "Windows Server 2022", serverRoles: ["Active Directory Domain Services", "DNS Server"] }), "domain-controller");
  assert.equal(p.deriveRole({ os: "Windows Server 2022", serverRoles: ["Active Directory-Domänendienste"] }), "domain-controller");
  assert.equal(p.deriveRole({ os: "Windows Server 2022", serverRoles: ["Remotedesktop-Sitzungshost"] }), "terminal-server");
  assert.equal(p.deriveRole({ os: "Windows Server 2022", serverRoles: ["Hyper-V-Verwaltungstools", "Hyper-V-Modul für Windows PowerShell"] }), "windows-server");
  assert.equal(p.deriveRole({ os: "Windows Server 2022", deviceType: "Domain Controller" }), "domain-controller");
});

test("Wartungsfenster: Samstag 22 Uhr + 4 h reicht bis Sonntag 2 Uhr", () => {
  const v = { patchDay: "sat", patchHour: 22, patchHours: 4 };
  // 2026-09-26 ist ein Samstag.
  assert.equal(p.inMaintenanceWindow(v, new Date(2026, 8, 26, 21, 59)), false);
  assert.equal(p.inMaintenanceWindow(v, new Date(2026, 8, 26, 22, 0)), true);
  assert.equal(p.inMaintenanceWindow(v, new Date(2026, 8, 27, 1, 59)), true);
  assert.equal(p.inMaintenanceWindow(v, new Date(2026, 8, 27, 2, 0)), false);
  assert.equal(p.inMaintenanceWindow({ patchDay: "daily", patchHour: 3, patchHours: 1 }, new Date(2026, 8, 23, 3, 30)), true);
});

// Tiefe-Audit A8, Szenario 19: Messwerte im Minutentakt ließen die Rohdaten auf ~96 GB wachsen.
test("Messwert-Intervall: mindestens 300 s; ältere, kleinere Werte werden angehoben", () => {
  assert.match(p.validateLayer({ metricsSeconds: 60 }).error, /300 bis 3600/);
  assert.deepEqual(p.validateLayer({ metricsSeconds: 300 }), { settings: { metricsSeconds: 300 } });
  const { values, sources } = p.effectivePolicy([{ scope: "customer", settings: { metricsSeconds: 60 } }]);
  assert.equal(values.metricsSeconds, 300);
  assert.equal(sources.metricsSeconds.scope, "customer");
});

// Signierte Befehle (Paket H2): Modus je Ebene wie jede andere Einstellung, Vorgabe aus; reist zum
// Agenten als signedCommands (Format §5, Policy.cs).
test("signedCommands: off|warn|enforce, Vorgabe off, geht an den Agenten, vererbt wie andere Felder", () => {
  const def = p.SETTINGS.signedCommands;
  assert.deepEqual(def.values, ["off", "warn", "enforce"]);
  assert.equal(def.default, "off");
  assert.equal(def.agent, true);
  assert.equal(def.type, "enum");
  assert.equal(def.group, "Sicherheit");
  for (const v of def.values) assert.ok(def.valueLabels[v], v);
  assert.equal(p.agentView(p.effectivePolicy([]).values).signedCommands, "off");
  const eff = p.effectivePolicy([
    { scope: "global", settings: { signedCommands: "warn" } },
    { scope: "customer", settings: { signedCommands: "enforce" } },
  ]);
  assert.equal(eff.values.signedCommands, "enforce");
  assert.equal(eff.sources.signedCommands.scope, "customer");
  assert.match(p.validateLayer({ signedCommands: "immer" }).error, /unzulässiger Wert/);
  assert.deepEqual(p.validateLayer({ signedCommands: "warn" }).settings, { signedCommands: "warn" });
});
