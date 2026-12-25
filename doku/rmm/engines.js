// RMM: Grundschutz, Agent-API, Hintergrundjobs und Engines
// Aus server.js ausgelagert (Vereinfachung Welle 3, M7). Registriert an genau der Stelle, an der der
// Block in server.js stand (Routen- und Middleware-Reihenfolge unverändert). Abhängigkeiten kommen
// über `deps` (Getter in server.js); `deps.X` = erst beim Aufruf aufgelöst (dort später angelegt).
const express = require("express");
const multer = require("multer");
const deviceMatch = require("../device-match");
const syncSuggestions = require("../sync-suggestions");
const secretHistory = require("../lib/secret-history");
const commandState = require("./command-state");
const commandBus = require("../lib/command-bus");
const rmmHold = require("../lib/rmm-hold");
const commandQueue = require("./command-queue");
const signing = require("../lib/signing");
const auditRedact = require("../lib/audit-redact");
const policyStore = require("./policy-store");
const policies = require("./policies");
const rateLimit = require("../rate-limit");
const metrics = require("../metrics");
const rmmMonitor = require("./rmm-monitor");
const rmmRoutes = require("./rmm-routes");
const agentApi = require("./agent-api");
const assetsRoutes = require("../assets-routes");
const trash = require("../trash");
const commandSource = require("../lib/rmm-api").commandSource;

module.exports = function register(app, deps) {
  const { BRAND_NAME, DOMAIN, UPLOAD_DIR, agentFileInfo, commandForClient, currentUser,
    expiringCredentialRows, expiringLicenseRows, hasPermission, headerUtf8, isAdminReq, logAudit, pool,
    purgeDeletedCustomers, requirePermission, revokeRemoteForAgents, revokeRemoteForLock } = deps;
  // Kundenkreis von Konten, die im Hintergrund handeln (Job-Besitzer, Regel-Anleger, Mesh-Konten).
  // deps.scopes entsteht in server.js erst später → beim ersten Aufruf anlegen.
  // Eine Instanz für alle (geteiltes Verzeichnis, owner-scope.shared).
  const ownerScopes = () => require("../lib/owner-scope").shared(deps.scopes);
  // Sitzung für Routen und Takte; null, solange der Kundenkreis nicht verdrahtet ist.
  const ownerSessionOrNull = () => (deps.scopes ? ownerScopes().session() : null);

  // --- Grundschutz (Paket G2, lib/compliance-store.js) -------------------------------------------
  // Abgleich der Soll-Vorgaben: täglich ab 05:45 Berlin (nach dem Gesundheitsscore, der die Abweichungen
  // als Abzug liest) und einmal beim Start; nach jedem Inventar und jeder Programmliste gebündelt für das
  // Gerät; nach jeder Änderung der Vorgaben im Hintergrund (je Kunde, bei Global/Geräterolle für alle).
  const complianceStore = require("../lib/compliance-store");
  const grundschutzJob = complianceStore.createDailyJob({ pool });
  const grundschutzQueue = complianceStore.createAgentQueue({ pool });
  const grundschutzRecheck = complianceStore.createRecheck({ pool });
  function runGrundschutz() {
    return grundschutzJob.tick()
      .then((r) => { if (r && r.ran && r.raised) console.log(`Grundschutz: ${r.raised} neue Abweichung(en) mit Schwere hoch gemeldet`); })
      .catch((err) => console.error("Grundschutz-Abgleich fehlgeschlagen:", err.message));
  }
  setInterval(runGrundschutz, 10 * 60 * 1000).unref();

  // Geschäftszeiten und Feiertage aus settings › Unternehmen (Welle 2 Vereinfachung 2026-11-18): der
  // Hinweis „Es ist Geschäftszeit“ bei Massen-Neustarts rechnet damit. Alle 5 Minuten nachladen; ohne
  // Antwort gilt der zuletzt bekannte Stand, ganz ohne Stand die frühere Faustregel.
  {
    const companySource = require("@emha/stack-core/stack-company").createCompanySource({ app: "doku" });
    const BCAL = require("@emha/stack-core/business-calendar");
    let compiled = { at: null, cal: null };
    require("../lib/command-guard").setBusinessCalendarSource(() => {
      const snap = companySource.current();
      if (!snap || !snap.calendar) return null;
      if (compiled.at !== snap.at) compiled = { at: snap.at, cal: BCAL.compileCalendar({ ...snap.calendar, defaultMode: "business" }) };
      return compiled.cal;
    });
    companySource.start();
  }

  // --- Die Agent-API selbst --------------------------------------------------------------------
  // Eigene Datei, weil die Sicherheitsgrenze auch im Quelltext eine sein soll.
  const agentChannels = agentApi.register(app, {
    pool, express, deviceMatch, logAudit, syncSuggestions, commandState, metrics, agentFileInfo,
    onAgentLocked: (ids, reason) => revokeRemoteForAgents(ids, reason),
    onInventory: (agent) => grundschutzQueue.push(agent.id),
  });
  rmmRoutes.register(app, { pool, requirePermission, logAudit, currentUser, isAdminReq, hasPermission });
  require("./policy-routes").register(app, {
    pool, requirePermission, logAudit, currentUser,
    onRulesChanged: ({ scope, customerId }) => grundschutzRecheck.request(scope === "global" || scope === "role" ? {} : { customerId }),
    onPolicyChanged: (actor) => {
      if (!meshClient.configured() || !process.env.REMOTE_HOST) return;
      const remote = require("./remote-routes");
      remote.revokeByPolicy(pool, meshClient, meshUsers, { actor })
        .then((r) => r.requested && console.log(`Fernsteuerung: ${r.requested} Rechte nach Richtlinienänderung entzogen`))
        .catch((err) => console.error("Fernsteuerung (Richtlinie):", err.message));
      // „ohne Rückfrage“ ↔ „mit Zustimmung“: Geräte in MeshCentral gleich in die passende Gruppe.
      if (remote.configured()) {
        remote.syncGroups(pool, meshClient, meshUsers, { logAudit, actor })
          .then((r) => {
            if (r.moved) console.log(`Fernsteuerung: ${r.moved} Geräte nach Richtlinienänderung in eine andere Gruppe verschoben`);
            if (r.errors.length) console.error(`Fernsteuerung (Gruppen): ${r.errors.length} Fehler, nächster Versuch im Aufräumlauf — ${r.errors[0]}`);
          })
          .catch((err) => console.error("Fernsteuerung (Gruppen):", err.message));
      }
    },
  });
  require("./scripts-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, express, commandSource });
  require("./script-library-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser });
  require("./jobs-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser });
  // Automatik „Ereignis → Bedingung → Aktionen“ (Paket P5, Migration 075): Routen, Engine an den
  // Ereignissen von doku (lib/doku-events.js, in-process), Minutentakt unten.
  require("./automation-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, ownerSession: ownerSessionOrNull });
  const automationEngine = require("../lib/automation-engine");
  automationEngine.configure({
    pool, logAudit, groupMembers: rmmMonitor.groupMembers,
    // Anleger-Prüfung je Ereignis (lib/owner-scope.js, Review W4 doku Nr. 1).
    ownerSession: ownerSessionOrNull,
    baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
  });
  automationEngine.attach();
  // Bedenkzeit für riskante RMM-Aktionen (Härtung Welle 3, lib/rmm-hold.js): Routen, Abhängigkeiten
  // und unten der Takt, der fällige Anträge freigibt.
  require("../hold-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser });
  // Die Aktionen nach Ablauf registrieren die Module selbst (agent-revoke-routes.js, rmm-routes.js,
  // reboot-requests.js — rmmHold.registerAction).
  rmmHold.configure({
    logAudit, pool,
    baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
  });
  require("./patch-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, commandSource });
  // Reiter Patching · Software · Aktivitäten und Karte „Ausgeführte Aktionen“ (lesend, Paket D).
  require("./rmm-overview-routes").register(app, { pool, requirePermission });
  // RMM › Abgleich (Paket P6): unverknüpfte Agenten, verwaiste Geräte, Konflikte (rmm-reconcile-routes.js).
  require("./rmm-reconcile-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser });
  // Betriebszustand und Gerätegesundheit für RMM-Dashboard und Kunden-Überblick (Paket C).
  require("../lib/rmm-health-routes").register(app, { pool, requirePermission });
  // Gesundheitsscore je Gerät und Kunde (Paket D1): Geräteseite, Kundenakte, Lagebild.
  require("../lib/health-score-routes").register(app, { pool, requirePermission });
  require("../flag-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, revokeRemoteForLock });
  const incidentRoutes = require("../incident-routes").register(app, {
    pool, requirePermission, hasPermission, logAudit, currentUser,
    revokeRemote: (deviceId, actor) => revokeRemoteForLock({ scope: "device", id: deviceId, level: "all", reason: "vorfall", actor }, { deviceId, entityName: `Gerät ${deviceId}` }),
  });
  require("./terminal-routes").register(app, { pool, express, requirePermission, logAudit, currentUser, requireAgent: agentChannels.requireAgent });
  // Signierte RMM-Befehle (Paket H2): Signierschlüssel, Vertrauensliste, Signaturen (signing-routes.js).
  signing.configure({ domain: DOMAIN, brandName: BRAND_NAME, baseUrl: process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}` });
  require("./signing-routes").register(app, {
    pool, requirePermission, logAudit, currentUser, isAdminReq, headerUtf8,
    commandForClient: (id) => commandForClient(id), waitForCommand: (id, ms) => commandBus.waitForCommand(id, ms),
  });
  // Unsignierte Befehle nach 5 Minuten verwerfen, Sperrprotokoll der Automatik nach 30 Tagen leeren.
  setInterval(async () => {
    try {
      const n = await signing.expireAwaiting(pool, { logAudit });
      if (n) console.log(`Signierte Befehle: ${n} nicht signierte Befehle verworfen`);
    } catch (err) {
      console.error("Signierte Befehle (Aufräumen):", err.message);
    }
  }, 60 * 1000).unref();
  const fileTransfers = require("../files-routes").register(app, {
    pool, express, requirePermission, hasPermission, logAudit, currentUser, requireAgent: agentChannels.requireAgent, uploadDir: UPLOAD_DIR,
  });
  // Lokale Benutzer am Gerät (Agent 2.9, Abgleich Nr. 32): Kennwort als Geheimnis, nur hier.
  require("./localusers-routes").register(app, { pool, requirePermission, logAudit, currentUser });
  // Fernsteuerung mit eigenem MeshCentral-Benutzer je Techniker (Paket rmm-p1-offboarding): EIN
  // Steuerkanal-Client für Sitzungsstart, Offboarding und den Aufräumlauf unten.
  const meshClient = require("../lib/mesh-control").createClient();
  const meshUsers = require("../lib/mesh-users");
  // Offene Sitzungen trennen, wenn Rechte mit endSessions entzogen werden (Notaus, Quarantäne,
  // Rechte entziehen, Offboarding, verschärfte Richtlinie): REMOTE_RESET an den EMHA-Agenten.
  meshUsers.onSessionReset((db, agentIds, ctx) =>
    require("./remote-routes").resetSessions(db, agentIds, { ...ctx, logAudit }).then((r) => r.commandIds.length));
  require("./remote-routes").register(app, { pool, requirePermission, hasPermission, logAudit, currentUser, headerUtf8, isAdminReq, mesh: meshClient, meshUsers });
  // Schnellaktionen am Gerät (lib/quick-actions.js): was von den häufigen Befehlen gerade wirklich geht.
  require("../lib/quick-actions").register(app, {
    pool, requirePermission, hasPermission, commandQueue, policyStore, policies, remoteRoutes: require("./remote-routes"),
  });
  // Scan-Seite (Paket P11): Token vom Geräte-Etikett (QR → go /d/<token> → #/scan/<token>) → Gerät.
  require("../lib/scan-routes").register(app, { pool, hasPermission, rateLimit, currentUser });
  // Beim Start (nach den Migrationen, siehe app.listen unten) und dann alle 5 Minuten: abgelaufene
  // Fernsteuerungs-Rechte zurücknehmen, Unbestätigtes in MeshCentral nachziehen, MeshCentral-Konten
  // deaktivierter Authentik-Nutzer und lange unbenutzte löschen (lib/mesh-users.js; Advisory-Lock
  // gegen doppelte Läufe). Ohne eingerichtete Fernsteuerung läuft nichts.
  async function runMeshCleanup() {
    if (!meshClient.configured() || !process.env.REMOTE_HOST) return;
    try {
      const directory = await require("../lib/settings-users").fetchUsers();
      // Kundenkreis (P7): Rechte auf Geräte außerhalb des heutigen Kreises zurücknehmen (nur bei SCOPE_ENFORCE=on wirksam).
      // Superuser laut Verzeichnis bleiben unbeschränkt (lib/owner-scope.js, Review W4 doku Nr. 2).
      const ownerSession = deps.scopes ? ownerScopes().session({ directory }) : null;
      const scopeFor = ownerSession ? (username, uid) => ownerSession.scopeOf(username, { uid }) : null;
      const r = await meshUsers.cleanup(pool, meshClient, { directory, logAudit, scopeFor });
      if (r.outOfScope) console.log(`Fernsteuerung: ${r.outOfScope} Rechte außerhalb des Kundenkreises entzogen`);
      // Review (S5): Rechte, die die heutige Richtlinie bzw. der Agent-Status nicht mehr erlauben.
      const p = await require("./remote-routes").revokeByPolicy(pool, meshClient, meshUsers, { actor: "Aufräumlauf" });
      if (p.requested) console.log(`Fernsteuerung: ${p.requested} Rechte entzogen (Richtlinie/Agent-Status)`);
      if (r.expired || r.retried || r.deleted.length) console.log(`Fernsteuerung: ${r.expired} Rechte abgelaufen, ${r.retried} nachgezogen, ${r.deleted.length} MeshCentral-Konten gelöscht`);
      // Paket H1: je Gerät mit Grund (ohne Geheimnisse); Paare ohne Knoten in MeshCentral nicht mehr alle
      // 5 Minuten, sondern einmal am Tag (lib/mesh-users.js) — sie stehen in der Aufmerksamkeit
      // „n Geräte nicht abgleichbar“.
      if (r.errors.length) console.error(`Fernsteuerung: ${r.errors.length} Abgleich-Fehler, nächster Versuch in 5 Minuten — ${r.errors.slice(0, 3).join("; ")}${r.errors.length > 3 ? " …" : ""}`);
      if (r.missing.length) console.warn(`Fernsteuerung: ${r.missing.length} Gerät(e) ohne Knoten in MeshCentral — ${r.missing.slice(0, 3).join("; ")}${r.missing.length > 3 ? " …" : ""}; nächster Versuch in ${meshUsers.MISSING_RETRY_HOURS} h`);
      if (r.closed.length) console.log(`Fernsteuerung: ${r.closed.length} Recht(e) ohne Knoten seit ${meshUsers.MISSING_CLOSE_DAYS} Tagen als entzogen abgeschlossen — ${r.closed.slice(0, 3).join("; ")}`);
    } catch (err) {
      console.error("Fernsteuerung aufräumen:", err.message);
    }
    // Gerätegruppe (mit/ohne Rückfrage) gegen die heutige Richtlinie, auch was beim Speichern scheiterte.
    try {
      const remote = require("./remote-routes");
      if (!remote.configured()) return;
      const g = await remote.syncGroups(pool, meshClient, meshUsers, { logAudit, actor: "Aufräumlauf" });
      if (g.moved) console.log(`Fernsteuerung: ${g.moved} Geräte in die von der Richtlinie verlangte Gruppe verschoben`);
      if (g.errors.length) console.error(`Fernsteuerung (Gruppen): ${g.errors.length} Fehler, nächster Versuch in 5 Minuten — ${g.errors[0]}`);
    } catch (err) {
      console.error("Fernsteuerung (Gruppen):", err.message);
    }
  }
  setInterval(runMeshCleanup, 5 * 60 * 1000).unref();
  // Gerätefreigaben für Konten mit Kundenbeschränkung (Auftrag kke-fern2, Review-Befunde 4 und 8): jede
  // Minute — SCOPE_REMOTE nicht „on“: alle entziehen und trennen; sonst Freigaben auf Geräten außerhalb des
  // heutigen Kreises. Ohne gültige Freigabe nur eine Zählabfrage. Sofort auch nach einer Kundenzusammen-
  // führung (lib/remote-scope.js kick). Läufe nacheinander, nie zwei gleichzeitig.
  // Dritte Runde (Review kke-fern2): bei SCOPE_ENFORCE=on rechnet der Lauf den Kreis auch mit SCOPE_REMOTE=off
  // (Technikerbenutzer beschränkter Konten löschen, Befund 4); ist settings nicht erreichbar, merkt er sich
  // den letzten geprüften Kreis (scopeOkAt) — nach 5 Minuten ohne entzieht watchShares alle Freigaben (Befund 6).
  let shareWatchRunning = null;
  let scopeOkAt = Date.now();
  function runShareWatch() {
    if (shareWatchRunning) return shareWatchRunning;
    shareWatchRunning = (async () => {
      if (!meshClient.configured() || !process.env.REMOTE_HOST) return;
      try {
        let scopeFor = null;
        let scopeError = null;
        const enforceOn = require("@emha/stack-core/stack-scope").scopeEnforce() === "on";
        if ((require("../lib/remote-scope").enabled() || enforceOn) && deps.scopes) {
          try {
            const directory = await require("../lib/settings-users").fetchUsers();
            const ownerSession = ownerScopes().session({ directory });
            scopeFor = (username, uid) => ownerSession.scopeOf(username, { uid });
            scopeOkAt = Date.now();
          } catch (err) {
            scopeError = err;
          }
        } else {
          scopeOkAt = Date.now();
        }
        const r = await meshUsers.watchShares(pool, meshClient, scopeFor, { scopeError, scopeOkAt, logAudit });
        if (r.requested || r.reset) console.log(`Fernsteuerung (Freigaben): ${r.requested} entzogen, ${r.reset || 0} Sitzungen getrennt`);
        if (r.removed) console.log(`Fernsteuerung (Freigaben): ${r.removed} früher gescheiterte Löschung(en) nachgeholt`);
        if (r.dropped && r.dropped.length) console.log(`Fernsteuerung: ${r.dropped.length} Technikerbenutzer von Konten mit Kundenbeschränkung gelöscht`);
        if (r.errors.length) console.error(`Fernsteuerung (Freigaben): ${r.errors.length} Fehler — ${r.errors.slice(0, 3).join("; ")}`);
      } catch (err) {
        console.error("Fernsteuerung (Freigaben):", err.message);
      }
    })().finally(() => { shareWatchRunning = null; });
    return shareWatchRunning;
  }
  setInterval(runShareWatch, 60 * 1000).unref();
  require("../lib/remote-scope").onKick(runShareWatch);
  // Offboarding-Automatik (S1-Audit S6/N14): stündlich Jobs mit Zeitplan ausschalten, deren Besitzer
  // in Authentik deaktiviert ist (lib/job-owner-guard.js). Ohne Verzeichnis (settings nicht
  // erreichbar) passiert nichts.
  async function runJobOwnerGuard() {
    try {
      const directory = await require("../lib/settings-users").fetchUsers();
      const r = await require("../lib/job-owner-guard").pauseJobsOfInactiveOwners(pool, directory, { logAudit });
      if (r.paused.length) console.log(`Offboarding-Abgleich: ${r.paused.length} Job(s) ausgeschaltet (Besitzer deaktiviert)`);
      if (r.pausedRules.length) console.log(`Offboarding-Abgleich: ${r.pausedRules.length} Automatik-Regel(n) ausgeschaltet (Verantwortlicher deaktiviert)`);
      if (r.pausedChecks.length) {
        require("./agent-api").invalidateWatchCache();
        console.log(`Offboarding-Abgleich: ${r.pausedChecks.length} Check(s) mit Behebung ausgeschaltet (Verantwortlicher deaktiviert)`);
      }
    } catch (err) {
      console.error("Offboarding-Abgleich:", err.message);
    }
  }
  setInterval(runJobOwnerGuard, 60 * 60 * 1000).unref();
  // Agent 2.7: Befehl abbrechen (auch laufend) und Agent deinstallieren.
  require("./agent-lifecycle").register(app, { pool, requirePermission, logAudit, currentUser });
  require("./software-routes").register(app, { pool, requirePermission, logAudit, currentUser });
  // Software-Updates (Drittanbieter, WinGet) als Richtlinie (Welle 1, 2026-09-30): Übersicht je
  // Kunde, Freigaben, „Jetzt suchen". Takt unten neben Windows Update.
  require("./swupdate-routes").register(app, { pool, requirePermission, logAudit, currentUser });
  // Backup-Überwachung als Integration (Welle 2, 2026-09-30): Kunde › RMM › Datensicherung,
  // Geräteansicht, Lagebild-Kachel. Takt unten neben den Software-Updates.
  require("./backup-routes").register(app, { pool, requirePermission, logAudit, currentUser });
  // Virenschutz-Überwachung (Welle 4, 2026-09-30): Kunde › RMM › Virenschutz, Geräteansicht,
  // Lagebild-Kachel, Defender-Schnellscan. Takt unten neben der Datensicherung.
  require("./av-routes").register(app, { pool, requirePermission, logAudit, currentUser });
  require("../network-routes").register(app, { pool, requirePermission, logAudit, currentUser, commandSource });
  // RMM-Verwaltung (Portal 2026-09-28): Stand aller Einstellungsbereiche für die Kacheln.
  require("./rmm-admin-routes").register(app, { pool, requirePermission });
  require("./rmm-report").register(app, { pool, requirePermission, logAudit, currentUser });
  require("./notification-routes").register(app, { pool, requirePermission, logAudit, currentUser, ownerSession: ownerSessionOrNull });
  // Bereitschaftspläne für die Eskalationsstufen der Alarmregeln (RMM-Abgleich Nr. 24).
  // Kundenkreis (A3): beschränkte Konten gehören nicht in einen Plan — Sitzung je Anfrage aus owner-scope.
  require("./oncall-routes").register(app, {
    pool, requirePermission, hasPermission, logAudit, currentUser,
    ownerSession: ownerSessionOrNull,
  });
  // Tagesprüfung: ein Eintrag, der erst nach dem Speichern beschränkt wurde, wird gemeldet, bevor ein Alarm ihn
  // trifft (je Plan und Konto höchstens einmal am Tag, lib/oncall-scope.js). Erste Prüfung nach dem Start verzögert.
  {
    const scanOncall = () => require("../lib/oncall-scope").scanPlans(pool, {
      owners: ownerSessionOrNull(),
      stackMail: require("@emha/stack-core/stack-mail"),
      baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
    }).then((r) => { if (r.sent) console.log(`Bereitschaft: ${r.sent} Meldung(en) zu beschränkten Konten in Plänen`); })
      .catch((err) => console.error("Bereitschaft (Prüfung beschränkter Konten):", err.message));
    setTimeout(scanOncall, 2 * 60 * 1000).unref();
    setInterval(scanOncall, 60 * 60 * 1000).unref();
  }
  // Ziele alter Alarmregeln (Teams/ntfy/Webhook) einmalig nach Einstellungen › Kanäle übernehmen (idempotent);
  // verzögert, damit Migrationen und settings schon laufen.
  setTimeout(() => require("../lib/central-channels").startLegacyImport(pool, require("./notification-routes").openSecret), 20 * 1000).unref();
  require("../customer-groups-routes").register(app, { pool });
  // Agent 2.6: Proben/SNMP/Hilfe/Geheimnisse vom Agenten, Neustart-Rückfragen, Softwarebestand, Schlüssel, SNMP
  require("./agent-extras").register(app, { pool, express, requireAgent: agentChannels.requireAgent, logAudit });
  // Alarm → Ticket (Paket alarm-ticket): Knopf am Alarm, Auto-Regel je Check (lib/alert-tickets.js).
  require("../lib/alert-tickets").register(app, { pool, requirePermission, logAudit, currentUser });
  require("./reboot-requests").register(app, { pool, requirePermission, logAudit, currentUser });
  require("./software-inventory").register(app, { pool, requirePermission, logAudit, currentUser });
  require("../device-secrets-routes").register(app, { pool, requirePermission, logAudit, currentUser });
  require("./snmp-routes").register(app, { pool, requirePermission, logAudit, currentUser });
  require("./agent-releases").register(app, {
    pool, express, requirePermission, logAudit, currentUser, requireAgent: agentChannels.requireAgent, uploadDir: UPLOAD_DIR, multer,
  });
  setInterval(() => {
    fileTransfers.purgeExpired().catch((err) => console.error("Übertragungen aufräumen:", err.message));
  }, 10 * 60 * 1000).unref();

  // --- Hintergrundjobs (Kap. 66–69, 131) --------------------------------------------------------
  // Beides im doku-Prozess per Intervall, mit Advisory-Lock in rmm-monitor.js. Ein eigener Worker
  // (Kap. 139) kommt, wenn es mehr als diese zwei Schleifen sind.
  //
  // Checks jede Minute: ein Schnappschuss aller Geräte mit Agent, alle aktiven Checks, Alerts
  // öffnen/auflösen. Aufräumen stündlich: Stundenwerte verdichten, Rohwerte/Befehle/Eingänge nach
  // retention.js löschen — Audit nie.
  const CHECK_INTERVAL_MS = 60 * 1000;
  const RETENTION_INTERVAL_MS = 60 * 60 * 1000;

  // Wöchentlicher Fristen-Digest (Vertrag Einstellungen 4, `doku.deadlines_weekly`): montags früh an
  // tool-doku über settings. Liest nur die Ablauf-Abfragen (dieselben wie GET /api/ablauf), schreibt
  // nichts; ohne Dienst-Schlüssel für settings (serviceAuth.canCall) startet der Takt gar nicht. Details: lib/deadline-digest.js.
  const deadlineDigest = require("../lib/deadline-digest").createDigestJob({
    collectDeps: {
      expiringAssets: (opts) => assetsRoutes.expiringAssets(pool, opts),
      expiringLicenses: (days) => expiringLicenseRows(days, null),
      expiringCredentials: (days) => expiringCredentialRows(days, null),
      // Garantieende der Geräte (Paket P17 fristen).
      expiringWarranties: (days) => require("../lib/warranty").expiringWarranties(pool, { days }),
      // Prüfung der Schränke vor Ort (Migration 202612251800).
      expiringRackChecks: (days) => require("../lib/rack-check-due").expiringRackChecks(pool, { days }),
    },
    notify: require("@emha/stack-core/stack-mail").notify,
    baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
    brandName: BRAND_NAME,
    excludeCustomers: (ids) => require("../lib/demo-customers").among(pool, ids),
    centralOf: require("../lib/notify-audience").centralLookup(pool),
  });
  deadlineDigest.start();

  // Fristen-Erinnerungen je Vorlaufstufe (Welle 3, Paket I): ergänzt den Wochen-Digest oben, der
  // unverändert weiterläuft. Täglich ab 06:00 Berlin (statt eines engen Fensters wie beim Digest,
  // siehe lib/deadline-reminder.js), Empfänger und Versandweg identisch (tool-doku über settings).
  // `collectAblaufItems` ist dieselbe Zusammenstellung wie GET /api/ablauf — id/fieldKey/typeId
  // machen jede Frist eindeutig identifizierbar. `activeOnly: true` lässt zusätzlich zum Papierkorb
  // (schon in expiringAssets/-LicenseRows/-CredentialRows eingebaut) auch inaktive Kunden weg —
  // anders als der Digest, der bewusst unverändert bleibt.
  const deadlineReminder = require("../lib/deadline-reminder").createReminderJob({
    pool,
    collectDeps: {
      collect: (opts) => assetsRoutes.collectAblaufItems(pool, {
        ...opts,
        expiringLicenses: expiringLicenseRows,
        expiringCredentials: expiringCredentialRows,
        activeOnly: true,
      }),
    },
    notify: require("@emha/stack-core/stack-mail").notify,
    baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
    brandName: BRAND_NAME,
  });
  deadlineReminder.start();

  // Fehlalarm-Schutz (Tiefen-Audit A8, P0-2): gleich beim Start das letzte Lebenszeichen VOR dem
  // Start lesen — lag es länger zurück als eine Eingangslücke, waren wir weg (Ausfall, Restore), und
  // die Offline-Zeiten zählen ab jetzt. Scheitert das, rechnet der erste Check-Lauf es aus den
  // Agenten nach, die sich bis dahin noch nicht gemeldet haben.
  rmmMonitor.noteStartup(pool).catch((err) => console.error("Wiederanlauf-Erkennung:", err.message));
  // Eingangslücke (Zertifikat, Route, Netz): EINE Meldung an die kundenübergreifenden Alarmregeln
  // statt eines Offline-Alarms je Gerät — und eine Entwarnung, wenn der Eingang wieder da ist.
  function notifyIntake(events) {
    const baseUrl = (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, "");
    for (const ev of events || []) {
      if (ev.type !== "gap-start" && ev.type !== "gap-end") continue;
      const a = rmmMonitor.intakeAuditText(ev);
      const event = ev.type === "gap-start"
        ? { kind: "intake-gap", severity: "critical", title: "Agent-Eingang gestört — Offline-Alarme angehalten", text: a.detail }
        : { kind: "intake-restored", severity: "info", title: "Agent-Eingang wieder da", text: a.detail };
      require("../lib/alert-notifier").notifyInternal(pool, event, {
        openSecret: require("./notification-routes").openSecret, stackMail: require("@emha/stack-core/stack-mail"), baseUrl,
      }).catch((err) => console.error("Meldung Agent-Eingang fehlgeschlagen:", err.message));
    }
  }
  setInterval(async () => {
    try {
      const r = await rmmMonitor.runChecks(pool, { logAudit });
      if (r && (r.opened || r.resolved)) console.log(`Checks: ${r.evaluated} ausgewertet, ${r.opened} Alerts geöffnet, ${r.resolved} aufgelöst (${r.ms} ms)`);
      if (r && r.intakeEvents && r.intakeEvents.length) {
        for (const ev of r.intakeEvents) console.warn(`Agent-Eingang: ${rmmMonitor.intakeAuditText(ev).detail}`);
        notifyIntake(r.intakeEvents);
      }
    } catch (err) {
      console.error("Check-Lauf fehlgeschlagen:", err.message);
    }
  }, CHECK_INTERVAL_MS).unref();
  // Alarm-Benachrichtigungen (lib/alert-notifier.js): eigener Takt, versetzt zum Check-Lauf — was
  // der gerade geöffnet hat, geht spätestens eine halbe Minute später raus.
  const alertNotifier = require("../lib/alert-notifier");
  setTimeout(() => setInterval(async () => {
    try {
      const r = await alertNotifier.run(pool, {
        // Anleger-Prüfung je Takt (lib/owner-scope.js, Review W4 doku Nr. 1).
        ownerSession: ownerSessionOrNull,
        openSecret: require("./notification-routes").openSecret,
        stackMail: require("@emha/stack-core/stack-mail"),
        baseUrl: (process.env.PUBLIC_BASE_URL || `https://doku.${DOMAIN}`).replace(/\/+$/, ""),
        logAudit,
        // Eskalationsstufen pausieren bei gestörtem Agent-Eingang und für Einzelalarme eines stillen
        // Standorts (Fehlalarm-Schutz, lib/intake-guard.js) — wie die Offline-Alarme selbst.
        holdFor: (alert) => require("../lib/escalation").intakeHoldReason(
          require("../lib/intake-guard").guardFor(rmmMonitor.intakeState(), { customer_id: alert.customer_id, location_id: alert.location_id || alert.device_location_id || null }),
          alert),
      });
      if (r && (r.sent || r.failed)) console.log(`Alarm-Benachrichtigungen: ${r.sent} gesendet, ${r.failed} fehlgeschlagen`);
    } catch (err) {
      console.error("Alarm-Benachrichtigung fehlgeschlagen:", err.message);
    }
  }, 60 * 1000).unref(), 30 * 1000).unref();
  // Neustart-Rückfragen (reboot-requests.js): jede Minute.
  setInterval(async () => {
    try {
      const r = await require("./reboot-requests").tick(pool, { logAudit });
      if (r && (r.prompted || r.done)) console.log(`Neustart-Steuerung: ${r.prompted} Rückfragen, ${r.done} erledigt`);
    } catch (err) {
      console.error("Neustart-Steuerung fehlgeschlagen:", err.message);
    }
  }, 60 * 1000).unref();
  // Wartungsserien (lib/maintenance-series.js, Paket G1): jede Minute die Termine der nächsten sieben Tage
  // anlegen (idempotent, UNIQUE (series_id, starts_at)) und Beginn/Ende der Wartungsfenster als Ereignis
  // melden. Erst nach den Migrationen (die Spalten kommen mit 066); der erste Lauf kurz nach dem Start.
  const maintenanceSeries = require("../lib/maintenance-series");
  async function runMaintenanceSeries() {
    if (!deps.migrationsReady) return;
    try {
      const r = await maintenanceSeries.tick(pool);
      if (r && (r.created || r.started || r.ended)) console.log(`Wartungsserien: ${r.created} Termine angelegt, ${r.started} Fenster begonnen, ${r.ended} beendet`);
    } catch (err) {
      console.error("Wartungsserien fehlgeschlagen:", err.message);
    }
  }
  setTimeout(runMaintenanceSeries, 20 * 1000).unref();
  setInterval(runMaintenanceSeries, 60 * 1000).unref();
  // Softwarebestand (software-inventory.js): alle 10 min bis zu 20 Geräte, deren Liste älter als 24 h
  // ist; Schwachstellenabgleich mit der NVD alle 2 Stunden (begrenzt, Ratenlimit der NVD).
  setInterval(async () => {
    try {
      const r = await require("./software-inventory").tick(pool, { logAudit });
      if (r && r.enqueued) console.log(`Softwarebestand: ${r.enqueued} Abfragen angestoßen`);
    } catch (err) {
      console.error("Softwarebestand fehlgeschlagen:", err.message);
    }
  }, 10 * 60 * 1000).unref();
  setTimeout(() => {
    const runCve = async () => {
      try {
        const r = await require("./software-inventory").runCve(pool);
        if (r && !r.skipped) console.log(`Schwachstellen: ${r.mapped} Zuordnungen, ${r.checked} Versionen geprüft, ${r.cves} Treffer, ${r.errors} Fehler`);
      } catch (err) {
        console.error("Schwachstellenabgleich fehlgeschlagen:", err.message);
      }
    };
    runCve();
    setInterval(runCve, 2 * 60 * 60 * 1000).unref();
  }, 5 * 60 * 1000).unref();
  // Gesundheitsscore (Paket D1, lib/health-score-store.js): Tageswert je Gerät und Kunde um 05:30 Berlin;
  // fehlt beim Start schon der von gestern, sofort (Nachholen). Der Takt fragt alle 10 Minuten, ob
  // heute noch nichts gespeichert ist — ein Lauf je Tag, Advisory-Lock im Lauf.
  const healthScoreJob = require("../lib/health-score-store").createDailyJob({ pool });
  function runHealthScore() {
    return healthScoreJob.tick()
      .then((r) => { if (r && r.ran && r.dropped) console.log(`Gesundheitsscore: ${r.dropped} Gerät(e) unter 60 gefallen`); })
      .catch((err) => console.error("Gesundheitsscore fehlgeschlagen:", err.message));
  }
  setInterval(runHealthScore, 10 * 60 * 1000).unref();
  // Jobs (job-engine.js): fällige starten, Verpasstes nachziehen, abgelaufene Läufe schließen.
  const jobEngine = require("./job-engine");
  // Kundenkreis des Job-Besitzers (P7): Name, Uid und Superuser-Merkmal aus dem Verzeichnis von
  // settings (lib/owner-scope.js). Bei SCOPE_ENFORCE=off kein Abruf.
  jobEngine.onOwnerScope((owner) => (deps.scopes ? ownerScopes().session().scopeOf(owner) : null));
  setInterval(async () => {
    try {
      const r = await jobEngine.tick(pool, { logAudit, groupMembers: rmmMonitor.groupMembers });
      if (r && r.started) console.log(`Jobs: ${r.started} per Zeitplan gestartet`);
    } catch (err) {
      console.error("Job-Lauf fehlgeschlagen:", err.message);
    }
  }, 60 * 1000).unref();
  // Automatik-Regeln (lib/automation-engine.js): hängende Läufe weiterschalten (Befehlsende verpasst,
  // Neustart), nach 24 h aufgeben.
  setInterval(async () => {
    try {
      const r = await automationEngine.tick();
      if (r && (r.advanced || r.timedOut)) console.log(`Automatik: ${r.advanced} Läufe weitergeschaltet, ${r.timedOut} nach 24 h aufgegeben`);
    } catch (err) {
      console.error("Automatik-Takt fehlgeschlagen:", err.message);
    }
  }, 60 * 1000).unref();
  // Bedenkzeit: alle 30 s fällige Anträge freigeben (jeder wird atomar beansprucht).
  setInterval(async () => {
    try {
      const r = await rmmHold.releaseDue(pool);
      if (r.length) console.log(`Bedenkzeit: ${r.length} Anträge abgelaufen (${r.filter((x) => x.error).length} nicht ausgeführt)`);
    } catch (err) {
      console.error("Bedenkzeit-Takt fehlgeschlagen:", err.message);
    }
  }, 30 * 1000).unref();
  // Windows Update (patch-engine.js): alle fünf Minuten fällige Suchen anstoßen und im Wartungsfenster
  // installieren.
  const patchEngine = require("./patch-engine");
  setInterval(async () => {
    try {
      // intakeState: das Gesundheits-Tor kennt den Fehlalarm-Schutz des Check-Laufs (Re-Audit R1, N5).
      const r = await patchEngine.tick(pool, { logAudit, intakeState: rmmMonitor.intakeState() });
      if (r && (r.scans || r.installs || r.released)) {
        console.log(`Patches: ${r.scans} Suchen, ${r.installs} Installationen angestoßen, ${r.released} hängende Installationen freigegeben${r.waiting ? `, ${r.waiting} warten auf ein bevorzugtes Wartungsfenster` : ""}`);
      }
    } catch (err) {
      console.error("Patch-Lauf fehlgeschlagen:", err.message);
    }
  }, 5 * 60 * 1000).unref();
  // Software-Updates (swupdate-engine.js): alle fünf Minuten im Wartungsfenster der Richtlinie
  // freigegebene WinGet-Pakete einreihen, hängende Aktualisierungen zurücksetzen.
  setInterval(async () => {
    try {
      const r = await require("./swupdate-engine").tick(pool, { logAudit });
      if (r && (r.installs || r.released)) console.log(`Software-Updates: ${r.installs} Aktualisierungen angestoßen, ${r.released} hängende zurückgesetzt`);
    } catch (err) {
      console.error("Software-Update-Lauf fehlgeschlagen:", err.message);
    }
  }, 5 * 60 * 1000).unref();
  // Backup-Überwachung (backup-engine.js): fällige Geräte abfragen (Bibliotheksskript backup-monitor)
  // und Überfällig-/Fehler-Alarme nachziehen — Überfällig entsteht durch Zeitablauf.
  setInterval(async () => {
    try {
      const r = await require("./backup-engine").tick(pool, { logAudit });
      if (r && (r.polls || r.opened || r.resolved)) console.log(`Datensicherung: ${r.polls} Abfragen, ${r.opened} Alarme geöffnet, ${r.resolved} geschlossen`);
    } catch (err) {
      console.error("Backup-Überwachung fehlgeschlagen:", err.message);
    }
  }, 5 * 60 * 1000).unref();
  // Virenschutz-Überwachung (av-engine.js): fällige Geräte abfragen (Bibliotheksskript av-monitor)
  // und Zustandsalarme nachziehen — Signaturen veralten durch Zeitablauf.
  setInterval(async () => {
    try {
      const r = await require("./av-engine").tick(pool, { logAudit });
      if (r && (r.polls || r.opened || r.resolved)) console.log(`Virenschutz: ${r.polls} Abfragen, ${r.opened} Alarme geöffnet, ${r.resolved} geschlossen`);
    } catch (err) {
      console.error("Virenschutz-Überwachung fehlgeschlagen:", err.message);
    }
  }, 5 * 60 * 1000).unref();
  setInterval(async () => {
    // Der Papierkorb-Lauf bekommt ein EIGENES try/catch (Review Runde 1, Befund wichtig 2): scheitert
    // er (z. B. ein einzelner kaputter Dateiname beim Unlink), dürfen rmmMonitor.runRetention() und
    // purgeDeletedCustomers() trotzdem laufen — sonst risse ein Papierkorb-Fehler das ganze restliche
    // stündliche Aufräumen mit. Die Meldung bleibt kurz und ohne Daten (kein Dateiname, kein Payload).
    let trashPurged = 0;
    try {
      // Zuerst (innerhalb des eigenen try/catch), weil er der dateibewusste Lauf ist (räumt seine
      // record_trash-Zeilen samt Anhang-Dateien selbst weg) — retention.js führt für record_trash
      // zusätzlich eine reine SQL-Absicherung mit (siehe dort), die danach nichts mehr vorfindet und
      // nur als Netz dient, falls dieser Aufruf einmal fehlschlägt.
      trashPurged = await trash.purgeTrash(pool, 30, UPLOAD_DIR);
    } catch (err) {
      console.error("Papierkorb aufräumen fehlgeschlagen:", err.message);
    }
    // Passwort-Historie: frühere Fassungen eines endgültig gelöschten Datensatzes gehen mit
    // (lib/secret-history.js purgeOrphans) — nach purgeTrash, damit ein eben abgelaufener
    // Papierkorb-Eintrag seine Fassungen im selben Lauf mitnimmt.
    try {
      const removed = await secretHistory.purgeOrphans(pool);
      if (removed) console.log(`Passwort-Historie aufgeräumt: ${removed} Fassung(en)`);
    } catch (err) {
      console.error("Passwort-Historie aufräumen fehlgeschlagen:", err.message);
    }
    try {
      const out = await rmmMonitor.runRetention(pool);
      const purged = await purgeDeletedCustomers();
      if (out) console.log(`Aufräumen: ${out.join(", ")}${purged ? `, Kunden endgültig ${purged}` : ""}${trashPurged ? `, Papierkorb ${trashPurged}` : ""}`);
    } catch (err) {
      console.error("Aufräumen fehlgeschlagen:", err.message);
    }
    // Paket H1: noch nicht bestätigte Schwärzungen im zentralen Protokoll erneut melden (wirft nie).
    await auditRedact.flush(pool);
  }, RETENTION_INTERVAL_MS).unref();

  // Distinct domain names documented across a customer's Standorte — used purely as a display hint
  // on the Geräte tab (prefixing a plain "jdoe" username as "CONTOSO\jdoe" so the full logon name is
  // visible without retyping the domain into every single username field). Usually one value; a
  // customer with several differently-domained sites gets all of them and the frontend just doesn't
  // guess which applies to which device.

  return { incidentRoutes, jobEngine, meshClient, meshUsers, runGrundschutz, runHealthScore,
    runJobOwnerGuard, runMeshCleanup };
};
