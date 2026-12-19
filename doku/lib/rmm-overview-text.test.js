"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const t = require("./rmm-overview-text");
const commandState = require("../rmm/command-state");

test("Kategorien: deutsch angezeigt, Klasse vor Produkt, Filter über alle Schreibweisen", () => {
  assert.equal(t.categoryLabel("Security Updates"), "Sicherheitsupdates");
  assert.equal(t.categoryLabel("SICHERHEITSUPDATES"), "Sicherheitsupdates");
  assert.equal(t.categoryLabel("Windows 11"), "");
  assert.equal(t.primaryCategory(["Windows 11", "Security Updates"]), "Sicherheitsupdates");
  assert.equal(t.primaryCategory(["Windows 11"]), "Windows 11");
  assert.equal(t.primaryCategory([]), "");
  assert.equal(t.primaryCategory(null), "");
  const aliases = t.categoryAliases("Sicherheitsupdates");
  assert.ok(aliases.includes("security updates") && aliases.includes("sicherheitsupdates"));
  assert.deepEqual(t.categoryAliases("Windows 11"), ["windows 11"]);
  assert.deepEqual(t.categoryAliases(""), []);
});

test("KB-Nummer und Schwere", () => {
  assert.equal(t.kbLabel("5043050"), "KB5043050");
  assert.equal(t.kbLabel("KB890830"), "KB890830");
  assert.equal(t.kbLabel(""), "");
  assert.equal(t.severityLabel("Critical"), "kritisch");
  assert.equal(t.severityLabel(""), "");
});

test("Freigabe-Spalte", () => {
  assert.equal(t.approvalLabel("approved", "customer"), "Genehmigt");
  assert.equal(t.approvalLabel("approved", "global"), "Genehmigt");
  assert.equal(t.approvalLabel("approved", "rule"), "Automatisch");
  assert.equal(t.approvalLabel("declined", "global"), "Abgelehnt");
  assert.equal(t.approvalLabel("deferred", "customer"), "Zurückgestellt");
  assert.equal(t.approvalLabel("pending", "none"), "Wartet auf Genehmigung");
  assert.equal(t.approvalLabel("unbekannt", "none"), "Wartet auf Genehmigung");
});

test("Update-Zustand: installiert vor abgelehnt vor fehlgeschlagen vor ausstehend", () => {
  assert.equal(t.patchStatus("installed", null), "installed");
  assert.equal(t.patchStatus("reboot_required", "declined"), "installed");
  assert.equal(t.patchStatus("detected", "declined"), "rejected");
  assert.equal(t.patchStatus("failed", "declined"), "rejected");
  assert.equal(t.patchStatus("failed", "approved"), "failed");
  assert.equal(t.patchStatus("detected", "approved"), "pending");
  assert.equal(t.patchStatus("installing", null), "pending");
  assert.equal(t.patchStatus("detected", "deferred"), "pending");
});

test("Update-Hinweis: Klartext statt Codes", () => {
  const d = (decision) => ({ decision });
  assert.equal(t.patchDetail({ status: "installed", raw_status: "reboot_required" }, d("approved"), {}), "Neustart ausstehend");
  assert.equal(t.patchDetail({ status: "installed", raw_status: "installed" }, d("approved"), {}), "");
  assert.equal(t.patchDetail({ status: "rejected", ap_scope: "customer", ap_decided_by: "M. Häberle" }, d("declined"), {}), "abgelehnt für diesen Kunden von M. Häberle");
  assert.equal(t.patchDetail({ status: "rejected", ap_scope: "global" }, d("declined"), {}), "abgelehnt für alle Kunden");
  assert.equal(
    t.patchDetail({ status: "failed", attempts: 2, last_result: "Fehler 0x80070005 beim Installieren" }, d("approved"), {}),
    "Zugriff verweigert — Versuch 2");
  assert.equal(t.patchDetail({ status: "failed", attempts: 0, last_result: "" }, d("approved"), {}), "Installation fehlgeschlagen");
  assert.equal(t.patchDetail({ status: "failed", attempts: 1, last_result: "unbekannter Fehler" }, d("approved"), {}), "unbekannter Fehler — Versuch 1");
  assert.equal(t.patchDetail({ status: "pending", raw_status: "installing" }, d("approved"), {}), "wird gerade installiert");
  assert.match(t.patchDetail({ status: "pending", raw_status: "detected" }, d("approved"), { patchMode: "auto" }), /Wartungsfenster/);
  assert.match(t.patchDetail({ status: "pending", raw_status: "detected" }, d("approved"), { patchMode: "scan" }), /nicht automatisch/);
  assert.match(t.patchDetail({ status: "pending", raw_status: "detected", ap_defer_until: "2026-10-12T10:00:00Z" }, d("deferred"), {}), /zurückgestellt bis 12\.10\.2026/);
  assert.equal(t.patchDetail({ status: "pending", raw_status: "detected" }, d("pending"), { patchMode: "approve" }), "wartet auf Freigabe");
  assert.match(t.patchDetail({ status: "pending", raw_status: "detected" }, d("pending"), { patchMode: "off" }), /nicht verwaltet/);
});

test("Installationsdatum und Versionen", () => {
  assert.equal(t.installDateIso("20241115"), "2024-11-15");
  for (const bad of ["", "2024", "20241315", "20240001", "18990101", "abcdefgh", null]) assert.equal(t.installDateIso(bad), null, String(bad));
  assert.ok(t.compareVersions("129.0.6668.59", "128.0.6613.120") > 0);
  assert.ok(t.compareVersions("24.08", "23.01") > 0);
  assert.ok(t.compareVersions("23.01", "24.08") < 0);
  assert.equal(t.compareVersions("1.2.3", "1.2.3"), 0);
  assert.ok(t.compareVersions("1.2.3.4", "1.2.3") > 0);
  assert.ok(t.compareVersions("10.0", "9.9") > 0, "numerisch, nicht als Text");
  assert.equal(t.maxVersion(["1.9", "1.10", "1.2"]), "1.10");
  assert.equal(t.maxVersion([]), null);
});

test("Befehle: deutsche Titel je Ergebnis", () => {
  const base = { created_by: "M. Häberle", source: "manual", exit_code: 0 };
  let a = t.commandActivity({ ...base, type: "RUN_SCRIPT", status: "success", script_name: "Temp-Ordner bereinigen" });
  assert.deepEqual([a.kind, a.level, a.title, a.detail, a.actor], ["commands", "ok", "Skript ausgeführt: Temp-Ordner bereinigen", "Erfolg", "M. Häberle"]);
  a = t.commandActivity({ ...base, type: "RUN_SCRIPT", status: "failed", exit_code: 3, script_name: "X", source: "job", job_name: "Nachtlauf" });
  assert.deepEqual([a.level, a.title], ["crit", "Skript fehlgeschlagen: X"]);
  assert.equal(a.detail, "fehlgeschlagen · Exit-Code 3 · Job „Nachtlauf“");
  // Automatik-Regel (Paket P5): Herkunft mit dem Namen der Regel; ohne Namen nur „Automatik".
  a = t.commandActivity({ ...base, type: "SERVICE_START", status: "success", source: "automation", created_by: "Automatik: Druckdienst starten", params: { service: "Spooler" } });
  assert.equal(a.detail, "Erfolg · Automatik: Druckdienst starten");
  a = t.commandActivity({ ...base, type: "SERVICE_START", status: "success", source: "automation", created_by: "system", params: { service: "Spooler" } });
  assert.equal(a.detail, "Erfolg · Automatik");
  a = t.commandActivity({ ...base, type: "RUN_POWERSHELL", status: "warning", exit_code: 1 });
  assert.deepEqual([a.level, a.title], ["warn", "PowerShell-Befehl ausgeführt (mit Warnung)"]);
  a = t.commandActivity({ ...base, type: "REBOOT", status: "expired" });
  assert.deepEqual([a.level, a.title, a.detail], ["warn", "Neustart nicht ausgeführt (abgelaufen)", "nicht rechtzeitig ausgeführt"]);
  a = t.commandActivity({ ...base, type: "SERVICE_STOP", status: "cancelled", params: { service: "Spooler" } });
  assert.deepEqual([a.level, a.title], ["info", "Dienst-Stopp abgebrochen: Spooler"]);
  a = t.commandActivity({ ...base, type: "PATCH_INSTALL", status: "success", source: "patch", created_by: "Patchverwaltung (Wartungsfenster)",
    params: { updateIds: ["a", "b", "c", "d", "e"], reboot: "window" }, kbs: ["KB1", "KB2", "KB3", "KB4", "KB5"] });
  assert.equal(a.kind, "updates");
  assert.equal(a.title, "Windows-Updates installiert");
  assert.equal(a.detail, "5 Updates: KB1, KB2, KB3 und 2 weitere · mit Neustart · Erfolg · Patchverwaltung");
  a = t.commandActivity({ ...base, type: "WINGET_UPGRADE", status: "success", params: { packageId: "--all" } });
  assert.deepEqual([a.kind, a.title], ["updates", "Software aktualisiert: alle Programme"]);
  a = t.commandActivity({ ...base, type: "WINGET_INSTALL", status: "success", params: { packageId: "7zip.7zip" } });
  assert.deepEqual([a.kind, a.title], ["commands", "Software installiert: 7zip.7zip"]);
});

test("Befehle: kein Befehlstyp und kein Statuscode in irgendeinem Titel oder Detail", () => {
  const code = /\b[A-Z]{2,}(_[A-Z0-9]+)+\b|\b(success|failed|warning|expired|cancelled|queued|delivered|running)\b/;
  for (const type of Object.keys(commandState.COMMAND_TYPES)) {
    for (const status of ["success", "warning", "failed", "expired", "cancelled", "running"]) {
      const a = t.commandActivity({ type, status, exit_code: 1, created_by: "x", source: "manual", params: {} });
      assert.doesNotMatch(a.title, code, `${type}/${status}: ${a.title}`);
      assert.doesNotMatch(a.detail, code, `${type}/${status}: ${a.detail}`);
      assert.ok(a.title.length > 3);
    }
  }
  // Ein unbekannter Typ fällt auf „Befehl" zurück, nie auf den Rohcode.
  assert.doesNotMatch(t.commandActivity({ type: "NEU_UNBEKANNT", status: "success" }).title, /NEU_UNBEKANNT/);
});

test("Verlauf zeigt keine reinen Abfragen; Inventur und Suche nur je Gerät", () => {
  const all = t.activityCommandTypes({});
  const dev = t.activityCommandTypes({ device: true });
  for (const type of ["PROCESS_LIST", "SERVICE_LIST", "FILE_LIST", "REG_LIST", "EVENTLOG_QUERY", "SOFTWARE_LIST", "SOFTWARE_UPGRADES", "COLLECT_LOGS", "CANCEL_COMMAND", "TERMINAL_OPEN"]) {
    assert.ok(!all.includes(type) && !dev.includes(type), `${type} fehlt im Verlauf`);
  }
  for (const type of ["RUN_SCRIPT", "REBOOT", "PATCH_INSTALL", "WINGET_UPGRADE", "RUN_POWERSHELL"]) assert.ok(all.includes(type), type);
  assert.ok(!all.includes("PATCH_SCAN") && !all.includes("RUN_INVENTORY"));
  assert.ok(dev.includes("PATCH_SCAN") && dev.includes("RUN_INVENTORY"));
  // Alle Typen der Reiter-Art „Updates" sind in der Liste der Update-Befehle.
  assert.deepEqual(t.UPDATE_COMMAND_TYPES.filter((x) => !dev.includes(x)), []);
});

test("Software-Updates, Alarme, Fernsteuerung", () => {
  let a = t.swupdateActivity({ outcome: "success", name: "Google Chrome", from_version: "128.0", to_version: "129.0", created_by: "Software-Updates (Wartungsfenster)" });
  assert.deepEqual([a.kind, a.level, a.title, a.detail], ["updates", "ok", "Software aktualisiert: Google Chrome", "128.0 → 129.0"]);
  a = t.swupdateActivity({ outcome: "failed", name: "7-Zip", reason: "Installer meldete 1603" });
  assert.deepEqual([a.level, a.title, a.detail], ["crit", "Software-Update fehlgeschlagen: 7-Zip", "Installer meldete 1603"]);
  a = t.swupdateActivity({ outcome: "reboot", package_id: "Foo.Bar" });
  assert.equal(a.title, "Software aktualisiert (Neustart nötig): Foo.Bar");

  a = t.alertActivity({ title: "Laufwerk D: über 90 %", severity: "warning", detail: "Check Speicherplatz" }, "open");
  assert.deepEqual([a.kind, a.level, a.title, a.detail], ["alerts", "warn", "Alarm geöffnet: Laufwerk D: über 90 %", "Warnung · Check Speicherplatz"]);
  assert.equal(t.alertActivity({ title: "X", severity: "critical" }, "open").level, "crit");
  a = t.alertActivity({ title: "X", severity: "error", acknowledged_by: "J. Weber" }, "ack");
  assert.deepEqual([a.level, a.title, a.actor], ["info", "Alarm bestätigt: X", "J. Weber"]);
  a = t.alertActivity({ title: "X", severity: "error", resolved_by: "auto" }, "resolved");
  assert.deepEqual([a.level, a.title, a.detail, a.actor], ["ok", "Alarm behoben: X", "hat sich von selbst erledigt", ""]);
  assert.equal(t.alertActivity({ title: "X", resolved_by: "M. Häberle" }, "resolved").actor, "M. Häberle");

  const opened = "2026-09-30T10:00:00Z";
  a = t.remoteActivity({ opened_at: opened, closed_at: "2026-09-30T10:12:00Z", mode: "desktop", consent: "user-consent", opened_by: "J. Weber" });
  assert.deepEqual([a.kind, a.title, a.detail, a.actor], ["remote", "Fernsteuerung beendet (12 Min.)", "Bildschirm · mit Zustimmung des Benutzers", "J. Weber"]);
  assert.equal(t.remoteActivity({ opened_at: opened, closed_at: "2026-09-30T10:00:20Z", mode: "files" }).title, "Fernsteuerung beendet (unter 1 Min.)");
  assert.equal(t.remoteActivity({ opened_at: opened, closed_at: "2026-09-30T13:00:00Z", mode: "terminal" }).title, "Fernsteuerung beendet (3 Std.)");
  assert.equal(t.remoteActivity({ opened_at: opened, closed_at: null }, new Date("2026-09-30T10:30:00Z")).title, "Fernsteuerung gestartet");
  assert.match(t.remoteActivity({ opened_at: opened, closed_at: null }, new Date("2026-10-02T10:30:00Z")).title, /Ende nicht gemeldet/);
});

test("Doku-Verlauf: deutsch, unbekannte Codes fallen auf „geändert“ zurück, Detail bleibt", () => {
  let a = t.auditActivity({ entity_type: "general_device", entity_name: "NB-POLIER", action: "updated", detail: "Standort gesetzt: Bauhof", actor: "A. Weber" });
  assert.deepEqual([a.kind, a.level, a.title, a.detail, a.actor], ["changes", "info", "Gerät „NB-POLIER“ geändert", "Standort gesetzt: Bauhof", "A. Weber"]);
  a = t.auditActivity({ entity_type: "rmm_patch_approvals", entity_name: "KB5043050", action: "approved", detail: "freigegeben (alle Kunden)", actor: "x" });
  assert.equal(a.title, "Update-Freigabe „KB5043050“ freigegeben");
  a = t.auditActivity({ entity_type: "gibt_es_nicht", entity_name: "", action: "neu-erfunden", detail: "Text", result: "error" });
  assert.deepEqual([a.level, a.title], ["warn", "Eintrag geändert — fehlgeschlagen"]);
  // Was der Reiter nicht zeigen soll.
  for (const e of ["request", "rmm_alerts", "rmm_commands", "rmm_remote_sessions"]) assert.ok(t.AUDIT_EXCLUDED_ENTITIES.includes(e), e);
  for (const x of ["denied", "secret-revealed", "secret-copied"]) assert.ok(t.AUDIT_EXCLUDED_ACTIONS.includes(x), x);
  // Auf einem Gerät bleiben Kennwortzugriffe und Ablehnungen (früherer Verlauf der Geräteakte), Downloads nicht.
  for (const y of ["denied", "secret-revealed", "secret-copied"]) assert.ok(!t.AUDIT_DEVICE_EXCLUDED_ACTIONS.includes(y), y);
  assert.ok(t.AUDIT_DEVICE_EXCLUDED_ACTIONS.includes("downloaded"));
  a = t.auditActivity({ entity_type: "general_device", entity_name: "PC-1", action: "secret-revealed", detail: "aufgedeckt", actor: "J. Weber" });
  assert.equal(a.title, "Gerät „PC-1“ Passwort angesehen");
  a = t.auditActivity({ entity_type: "general_device", entity_name: "PC-1", action: "updated", detail: "Keine Schreibrechte", result: "denied" });
  assert.deepEqual([a.level, a.title], ["warn", "Gerät „PC-1“ geändert — abgelehnt"]);
});

test("Doku-Verlauf: gespeichertes ISO-Datum „gültig bis“ erscheint als TT.MM.JJJJ", () => {
  assert.equal(t.auditDetailText({ action: "created", detail: "Enrollment-Token ausgestellt, 30 Tage gültig bis 2027-01-16; neue Agenten warten auf Freigabe" }),
    "Enrollment-Token ausgestellt, 30 Tage gültig bis 16.01.2027; neue Agenten warten auf Freigabe");
});

test("Doku-Verlauf: abgelehnte Anfragen als Aussage statt Methode und Pfad (W3-Nachlauf)", () => {
  const req = (entity_name, result) => t.auditActivity({ entity_type: "request", entity_name, action: "denied", result }).title;
  assert.equal(req("POST /api/customers/40/general-devices", "ok"), "Gerät anlegen", "ohne Ergebniswort: die Pille der Zeile sagt abgelehnt");
  assert.equal(req("POST /api/customers/40/general-devices", "denied"), "Gerät anlegen — abgelehnt");
  assert.equal(req("DELETE /api/documents/9", "error"), "Dokument löschen — fehlgeschlagen");
  assert.equal(req("GET /api/me", "error"), "Profil ansehen — fehlgeschlagen");
  assert.equal(req("PUT /api/unbekannt/1", "denied"), "Zugriff — abgelehnt");
  assert.equal(req("", "ok"), "Anfrage");
  assert.equal(req("Fernsteuerung (remote)", "ok"), "Fernsteuerung (remote)", "Klartext bleibt");
  assert.ok(!/POST|\/api\//.test(req("POST /api/customers/40/general-devices", "denied")), "kein Pfad im Text");
});

test("Doku-Verlauf: Handlung „abgelehnt“ steht nicht doppelt neben dem Ergebnis (W3-Nachlauf-Review)", () => {
  const row = { entity_type: "customer", entity_name: "Muster GmbH", action: "denied", detail: "Notfallblatt mit Passwörtern — Recht fehlt" };
  assert.equal(t.auditActivity({ ...row, result: "denied" }).title, "Kunde „Muster GmbH“ — abgelehnt");
  // Datenpflege › Verlauf: Ergebnis als Pille (routes/search.js gibt result "ok" und resultPill mit).
  assert.equal(t.auditActivity({ ...row, result: "ok", resultPill: true }).title, "Kunde „Muster GmbH“");
  // Alte Zeile ohne Ergebnis: das Wort bleibt, sonst stünde nirgends, dass abgelehnt wurde.
  assert.equal(t.auditActivity({ ...row, result: "ok" }).title, "Kunde „Muster GmbH“ abgelehnt");
  assert.equal(t.auditDetailDates("gültig bis 2027-01-16"), "gültig bis 16.01.2027");
});

test("Kunde › Überblick „Letzte Änderungen“ (Abnahme N1): Befehle als Satz, nie „command-created“ oder „rmm_commands“", () => {
  // So liest der Kunden-Überblick die Zeilen des Verlaufs (server.js, /api/customers/:id/dashboard → title).
  const rows = [
    { entity_type: "rmm_commands", entity_name: "PC-VOGEL", action: "command-created", detail: "SERVICE_LIST [inventory]", actor: "e2e-admin" },
    { entity_type: "rmm_commands", entity_name: "PC-VOGEL", action: "command-cancelled", detail: "PROCESS_LIST", actor: "e2e-admin" },
    { entity_type: "rmm_commands", entity_name: "PC-VOGEL", action: "command-expired", detail: "", actor: "" },
    { entity_type: "rmm_remote_sessions", entity_name: "PC-VOGEL", action: "remote-session", detail: "", actor: "" },
    { entity_type: "rmm_alerts", entity_name: "Defender", action: "alert-suppressed", detail: "", actor: "" },
  ];
  for (const r of rows) {
    const title = t.auditActivity(r).title;
    assert.ok(title && !/command-|rmm_|alert-|remote-session/.test(title), title);
  }
  assert.match(t.auditActivity(rows[0]).title, /^Befehl angelegt: /);
  assert.match(t.auditActivity(rows[1]).title, /^Befehl abgebrochen: /);
});

test("Geräteverweis: Doku-Gerät vor Agent", () => {
  assert.equal(t.deviceKey({ generalDeviceId: 513, agentId: 9 }), "513");
  assert.equal(t.deviceKey({ generalDeviceId: null, agentId: 9 }), "agent-9");
  assert.equal(t.deviceKey({}), null);
  assert.equal(t.deviceHref(33, "513"), "#/kunden/33/geraete/513");
  assert.equal(t.deviceHref(33, null), "#/kunden/33");
  assert.equal(t.deviceHref(null, "5"), null);
});

test("Geräte-Feed: Befehl angelegt in Worten, Alarm-Notiz, abgelehnte Fernsteuerung, Neustart nach Rückfrage", () => {
  let a = t.auditActivity({ entity_type: "rmm_commands", entity_name: "PC-1", action: "command-created", detail: 'RESTART_SERVICE {"service":"Spooler"}', actor: "M. Häberle" });
  assert.deepEqual([a.kind, a.title, a.detail, a.actor], ["changes", "Befehl angelegt: Dienst-Neustart", "Dienst: Spooler", "M. Häberle"]);
  a = t.auditActivity({ entity_type: "rmm_commands", entity_name: "PC-1", action: "command-created", detail: 'PATCH_INSTALL {"updateIds":["a","b"],"reboot":"notify"} [patch]', actor: "x" });
  assert.match(a.detail, /2 Updates/);
  assert.ok(!/PATCH_INSTALL|updateIds|\{/.test(a.title + a.detail), "kein Rohcode");
  a = t.auditActivity({ entity_type: "rmm_commands", entity_name: "PC-1", action: "command-created", detail: 'RUN_POWERSHELL {"command":"Get-Date"} + geheim: token [job]', actor: "x" });
  assert.match(a.detail, /mit geheimen Parametern/);
  assert.ok(!/token/.test(a.detail));
  a = t.auditActivity({ entity_type: "rmm_alerts", entity_name: "PC-1", action: "alert-noted", detail: "Kunde informiert", actor: "J. Weber" });
  assert.equal(a.title, "Alarm „PC-1“ Notiz ergänzt");
  a = t.auditActivity({ entity_type: "rmm_remote_sessions", entity_name: "PC-1", action: "remote-session", detail: "abgelehnt: gesperrt", result: "denied", actor: "a" });
  assert.deepEqual([a.level, a.title], ["warn", "Fernsteuerung „PC-1“ Sitzung — abgelehnt"]);
  assert.equal(t.auditActionLabel("rejected-quarantine"), "abgelehnt");
  assert.equal(t.auditActionLabel("nie-gehoert"), "geändert");
  // Wartung-Delta (Paket G1): Wartungsserien haben eigene Wörter im Verlauf statt des allgemeinen „geändert“.
  for (const [action, word] of [["maintenance-series-created", "angelegt"], ["maintenance-series-ended", "beendet"], ["maintenance-series-updated", "geändert"], ["maintenance-series-deleted", "gelöscht"]]) {
    assert.equal(t.auditActionLabel(action), `Wartungsserie ${word}`, action);
  }
  assert.equal(t.auditActivity({ entity_type: "rmm_maintenance", entity_name: "SRV-FILE01", action: "maintenance-series-created", detail: "Wartungsserie (Gerät): wöchentlich So 02:00–05:00 (3 h)", actor: "a" }).title, "Wartungsfenster „SRV-FILE01“ Wartungsserie angelegt");
  const r = t.rebootRequestActivity({ reason: "Windows-Updates", requested_by: "Patchverwaltung" });
  assert.deepEqual([r.kind, r.level, r.title, r.actor], ["commands", "ok", "Neustart nach Rückfrage durchgeführt", "Patchverwaltung"]);
  assert.match(r.detail, /Windows-Updates/);
  // Am Gerät nur Zugriffsspuren der Anwendung ausgenommen; die Bedingung für „steht schon als eigene Zeile“ nennt feste Wörter.
  assert.deepEqual(t.AUDIT_DEVICE_EXCLUDED_ENTITIES, ["request"]);
  assert.ok(/alert-opened.*alert-acknowledged.*alert-resolved/.test(t.AUDIT_DEVICE_COVERED_SQL));
});
