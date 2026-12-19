// stack-perms — Rechte-Katalog und Client für die Rollen aus `settings` (Nutzerwunsch 2026-09-25:
// „so viel wie möglich einstellen, per Kippschalter oder Rechtegruppen").
//
// Liegt einmal in packages/stack-core (Paket @emha/stack-core); die Apps laden sie mit
// require("@emha/stack-core/stack-perms") — keine Kopien mehr (Architektur-Review M1, 2026-11-19).
//
// Modell:
//   - Der KATALOG unten nennt jedes Recht jeder App mit Klartext. settings baut daraus die
//     Kippschalter der Rollen; die Apps prüfen genau diese Schlüssel.
//   - Eine ROLLE (in settings gepflegt) ist eine Menge dieser Schlüssel. Ein Nutzer hat keine,
//     eine oder mehrere Rollen; seine Rechte sind die Vereinigung.
//   - Ohne Rolle gelten die STANDARDRECHTE (`standard: true` im Katalog) — genau das, was ein
//     Nutzer mit App-Zugang vor der Rollenverwaltung durfte. Die Einführung ändert also für
//     niemanden etwas, bis der Admin Rollen vergibt.
//   - FAIL-CLOSED (Tiefe-Audit A4, settings Befund 1): Ist settings nicht erreichbar, gilt die
//     zuletzt bekannte Antwort dieses Nutzers noch bis zu 8 Stunden (CACHE_MAX_AGE_MS). Gibt es
//     keine oder ist sie älter, gilt NICHT der Standard, sondern der gesperrte Zustand: keine
//     Rechte (source "gesperrt", leere Menge) — Lesen, was ohne Recht lesbar ist; Ändern, Exporte
//     und Passwörter sind gesperrt, bis settings wieder antwortet. Begründung: eine einschränkende
//     Rolle (z. B. Azubi ohne Passwörter) darf sich durch einen Ausfall nie öffnen; die zuletzt
//     bekannte Rolle ist genau das, was der Nutzer vor dem Ausfall durfte, und eine Rechte-
//     Rücknahme wirkt spätestens nach der begrenzten Lebensdauer. Ohne Benutzernamen ebenfalls
//     gesperrt. Ohne konfiguriertes Geheimnis gelten die Standardrechte NUR in Entwicklung und
//     Tests; in Produktion (NODE_ENV=production, STACK_ENV=production — docker-compose.yml setzt
//     es für jede App — oder STACK_PERMS_STRICT=1) ist auch das gesperrt, mit lautem Log beim
//     Laden (Re-Audit R2, Paket R-S2): ein vergessenes Geheimnis (neue App, Installer,
//     Compose-Fehler) darf eine einschränkende Rolle nicht öffnen.
//   - Admins (Gruppe `admins`) dürfen immer alles; das prüfen die Apps selbst vorher.
//   - Ob jemand eine App überhaupt öffnen darf, bleibt der App-Zugang (Authentik-Gruppe
//     tool-<app>) — die Rollen regeln, was er darin tun darf.
//
// Keine npm-Abhängigkeiten. Auth per Dienst-Token (eigener SERVICE_KEY_<APP>; settings lässt
// GET /api/internal/permissions für alle Apps zu); ohne Schlüssel: Standardrechte (Produktion: gesperrt).
// SETTINGS_URL (Vorgabe http://settings:3000). Grundsatz: nie werfen. Antwort-Form:
// { source: "rollen"|"standard"|"gesperrt", roles, permissions: Set, scope, scopeFallback?,
//   reason?, cachedAt? }.
//
// KUNDENKREIS (Spec 2026-12-07 „Rechte je Kunde", Abschnitt 2.1/4.4): settings liefert in derselben
// Antwort `scope: { mode: "alle"|"beschraenkt", customers: [<central_id>…], locations: {<central_id>:
// [<standort>…]} }`. Er teilt Cache und Rückfall der Rechte (60 s frisch), aber die letzte Antwort
// gilt für den KREIS bei einem Ausfall von settings nur 1 h (SCOPE_STALE_MAX_MS, Review N1), danach
// „beschränkt, leer" (scopeFallback "veraltet") — die Rechte bleiben bis 8 h.
// Fehlt das Feld oder ist es ungültig, gilt „beschränkt, leer" (scopeFallback "fehlt"|"ungueltig");
// der gesperrte Zustand ist ebenfalls „beschränkt, leer". All das NUR, wenn SCOPE_ENFORCE nicht
// "off" ist — bei "off" (Vorgabe) ist `scope` immer „alle" und nichts ändert sich. Durchgesetzt
// wird der Kreis in stack-scope.js.
"use strict";

const CATALOG = [
  {
    app: "tickets",
    label: "Service Desk",
    groups: [
      {
        label: "Tickets",
        perms: [
          { key: "tickets.alle-sehen", label: "Alle Tickets sehen", hint: "Aus: nur Tickets, die dem Nutzer zugewiesen sind oder die er angelegt hat", standard: true },
          { key: "tickets.offene-pool-sehen", label: "Nicht zugewiesene Tickets sehen", hint: "Nur wirksam, wenn „Alle Tickets sehen“ aus ist", standard: true },
          { key: "tickets.anlegen", label: "Tickets anlegen", standard: true },
          { key: "tickets.bearbeiten", label: "Tickets bearbeiten", hint: "Status, Zuständigkeit, Felder, Tags, Verknüpfungen, Checkliste, Anhänge", standard: true },
          { key: "tickets.kommentieren", label: "Kommentare und Antworten schreiben", standard: true },
          { key: "tickets.massenaktionen", label: "Mehrere Tickets auf einmal ändern", standard: true },
          { key: "tickets.zusammenfuehren", label: "Tickets zusammenführen", standard: true },
          { key: "tickets.planen", label: "Termine planen", standard: true },
          { key: "tickets.anhaenge-fremde", label: "Anhänge anderer freigeben oder löschen", standard: false },
          { key: "tickets.protokolle-loeschen", label: "Einsatzprotokolle löschen", standard: false },
          { key: "tickets.loeschen", label: "Tickets löschen (Papierkorb)", hint: "In den Papierkorb legen, wiederherstellen und endgültig löschen", standard: false },
        ],
      },
      {
        label: "Zeiten und Material",
        perms: [
          { key: "zeiten.erfassen", label: "Tätigkeiten und Zeiten erfassen", standard: true },
          { key: "zeiten.fremde-bearbeiten", label: "Zeiten und Material anderer Mitarbeiter ändern oder löschen", standard: false },
          { key: "material.erfassen", label: "Material erfassen", standard: true },
        ],
      },
      {
        label: "Projekte",
        perms: [
          { key: "projekte.sehen", label: "Projekte, Fortschritt und Aufgaben sehen", hint: "Betragsbudgets zusätzlich nur mit „Stundensätze und Materialpreise sehen“", standard: true, read: true },
          { key: "projekte.bearbeiten", label: "Projekte anlegen und ändern, Tickets zuordnen", standard: true },
        ],
      },
      {
        label: "Angebote",
        perms: [
          { key: "angebote.sehen", label: "Angebote ansehen", hint: "Beträge nur mit „Stundensätze und Materialpreise sehen“", standard: true, read: true },
          { key: "angebote.bearbeiten", label: "Angebote anlegen, ändern und Antworten des Kunden eintragen", hint: "Nur zusammen mit „Preise sehen“: ein Angebot besteht aus Beträgen", standard: true },
          { key: "angebote.versenden", label: "Angebote per E-Mail versenden", hint: "Schreibt die Version fest: danach nur als neue Version änderbar", standard: false },
        ],
      },
      {
        label: "Abrechnung",
        perms: [
          { key: "abrechnung.sehen", label: "Leistungsnachweis, Monatsberichte und Auswertungen sehen", standard: true },
          { key: "abrechnung.export", label: "Abrechnung exportieren (CSV, ZIP der Monatsberichte)", standard: true },
          { key: "abrechnung.laeufe", label: "Abrechnungsläufe erstellen, festschreiben, exportieren und übertragen", hint: "Monatsabschluss: festgeschriebene Zeiten und Materialien sind danach gesperrt", standard: false },
          { key: "abrechnung.storno", label: "Festgeschriebene Abrechnungsläufe stornieren", hint: "Nur mit Grund; gibt die Positionen wieder frei", standard: false },
          { key: "preise.sehen", label: "Stundensätze und Materialpreise sehen", hint: "Aus: Beträge werden überall ausgeblendet", standard: true },
          { key: "vertraege.verwalten", label: "Verträge anlegen und ändern", standard: true },
          { key: "vertraege.loeschen", label: "Verträge löschen", standard: false },
        ],
      },
      {
        label: "Verwaltung",
        perms: [
          { key: "kunden.verwalten", label: "Kunden und Meldeformulare pflegen", standard: true },
          { key: "kunden.deaktivieren", label: "Kunden deaktivieren", standard: false },
          { key: "stammdaten.verwalten", label: "Kategorien, Tags, Vorlagen, Gruppen und Zeitarten verwalten", standard: false },
          { key: "wartungsplaene.verwalten", label: "Wartungspläne verwalten", standard: false },
          { key: "automatisierungen.verwalten", label: "Automatisierungsregeln verwalten", standard: false },
          { key: "einstellungen.verwalten", label: "SLA, Signatur und automatische Monatsberichte einstellen", standard: false },
        ],
      },
    ],
  },
  {
    app: "doku",
    label: "Dokumentation",
    groups: [
      {
        label: "Dokumentation",
        // Passwörter sehen/ändern und Gesamtexport sind seit 2026-09-26 KEIN Standard mehr
        // (Gutachten, Befund 2): wer ohne Rolle in doku landet, sieht keine Zugangsdaten. Techniker
        // und Werkstatt bekommen sie über ihre Vorlage (settings/lib/roles.js).
        perms: [
          { key: "doku.write", label: "Dokumentation bearbeiten", hint: "Aus: nur lesen", standard: true },
          { key: "doku.secrets", label: "Passwörter und Zugangsdaten sehen", hint: "Auch Anhänge von Zugängen und das Notfallblatt mit Passwörtern", standard: false },
          { key: "doku.secrets-edit", label: "Passwörter ändern", standard: false },
          { key: "doku.delete", label: "Einträge in den Papierkorb legen", standard: true },
          { key: "doku.export", label: "Alles exportieren (ZIP)", standard: false },
          { key: "doku.m365", label: "Microsoft 365 abgleichen", hint: "Abgleich starten und Vorschläge übernehmen oder ignorieren; Ansehen geht ohne dieses Recht", standard: true },
        ],
      },
      {
        label: "RMM — Grundlagen",
        perms: [
          // Seit Paket H1 (2026-10-02, agent-sicherheit.md §9.3 Nr. 3) kein Standardrecht mehr: neue
          // Installationen und neue Rollen starten ohne. Bestehende Rollen (auch „Standard – alle ohne
          // Rolle“) speichern ihre Rechte ausdrücklich und behalten es (settings/lib/roles.js).
          { key: "rmm.view", label: "RMM ansehen", hint: "Geräte, Alarme, Inventar und Agenten aller Kunden lesen", standard: false },
          { key: "rmm.command.inventory", label: "Inventar und Messwerte abrufen", standard: false },
          { key: "rmm.command.service", label: "Dienst-Neustart anstoßen", standard: false },
          { key: "rmm.command.reboot", label: "Geräte neu starten", standard: false },
          { key: "rmm.mass.unlimited", label: "Massen-Neustarts ohne Obergrenze", hint: "Mehr als 100 Geräte auf einmal, Server und Domänencontroller, über die Neustart-Bremse hinaus", standard: false },
          { key: "rmm.notaus.loesen", label: "Notaus lösen", hint: "Einen ausgelösten Notaus (Befehle oder Skripte angehalten) wieder aufheben; auslösen darf jeder mit Feature Flags", standard: false },
          { key: "rmm.agent.link", label: "Agenten Geräten zuordnen", standard: false },
          { key: "rmm.agent.revoke", label: "Agenten sperren", standard: false },
          { key: "rmm.agent.quarantine", label: "Agenten unter Quarantäne stellen", standard: false },
          { key: "rmm.agent.uninstall", label: "Agenten per Befehl deinstallieren", hint: "Ab Agent 2.7; Bestätigung mit dem Rechnernamen", standard: false },
          { key: "rmm.agent.update", label: "Agenten aktualisieren", standard: false },
          { key: "rmm.enrollment.manage", label: "Installationsprofile verwalten", standard: false },
          { key: "rmm.alerts.ack", label: "Alarme bestätigen", standard: false },
        ],
      },
      {
        label: "RMM — Werkzeuge ansehen",
        perms: [
          { key: "rmm.service.read", label: "Dienste ansehen", standard: false },
          { key: "rmm.process.read", label: "Prozesse ansehen", standard: false },
          { key: "rmm.eventlog.read", label: "Ereignisanzeige lesen", standard: false },
          { key: "rmm.files.read", label: "Dateien ansehen", standard: false },
          { key: "rmm.registry.read", label: "Registry lesen", standard: false },
          { key: "rmm.software.read", label: "Software-Bestand ansehen", standard: false },
          { key: "rmm.patch.scan", label: "Nach Updates suchen", standard: false },
        ],
      },
      {
        label: "RMM — Werkzeuge ändern",
        perms: [
          { key: "rmm.service.control", label: "Dienste starten und stoppen", standard: false },
          { key: "rmm.process.kill", label: "Prozesse beenden", standard: false },
          { key: "rmm.files.write", label: "Dateien hochladen und ändern", standard: false },
          { key: "rmm.files.delete", label: "Dateien löschen", standard: false },
          { key: "rmm.registry.write", label: "Registry ändern", standard: false },
          { key: "rmm.power.wake", label: "Geräte per Wake-on-LAN wecken", standard: false },
          { key: "rmm.user.message", label: "Nachricht an angemeldete Nutzer", standard: false },
          { key: "rmm.remote.desktop", label: "Fernsteuerung (Remote Desktop)", standard: false },
          { key: "rmm.terminal.powershell", label: "PowerShell-Konsole", standard: false },
          { key: "rmm.terminal.cmd", label: "Eingabeaufforderung (cmd)", standard: false },
          { key: "rmm.script.run", label: "Skripte ausführen", standard: false },
          { key: "rmm.patch.install", label: "Updates installieren", standard: false },
          { key: "rmm.software.install", label: "Software installieren", standard: false },
          { key: "rmm.secrets.backup", label: "BitLocker- und LAPS-Schlüssel sichern und ansehen", standard: false },
          { key: "rmm.localusers.manage", label: "Lokale Benutzer verwalten", hint: "Ab Agent 2.9: lokale Konten auf Geräten anlegen, sperren, Kennwort setzen und Gruppen ändern; signaturpflichtig. Vorgabe: nur Admins", standard: false },
          { key: "rmm.network.scan", label: "Netzwerk scannen", standard: false },
          { key: "rmm.incident", label: "Vorfall-Modus: Gerät isolieren und Beweise sichern", hint: "Trennt ein Gerät bis auf RMM und Fernsteuerung vom Netz, hält die Automatik an und legt ein kritisches Ticket an", standard: false },
        ],
      },
      {
        label: "RMM — Verwaltung",
        perms: [
          { key: "rmm.scripts.edit", label: "Skriptbibliothek bearbeiten", standard: false },
          { key: "rmm.policies.edit", label: "Richtlinien bearbeiten", standard: false },
          { key: "rmm.patch.approve", label: "Updates freigeben", standard: false },
          { key: "rmm.jobs.edit", label: "Jobs und Massenaktionen", standard: false },
          { key: "rmm.automation.edit", label: "Automatisierung bearbeiten", standard: false },
          { key: "rmm.software.catalog", label: "Softwarekatalog pflegen", standard: false },
          { key: "rmm.checks.edit", label: "Checks und Gruppen bearbeiten", standard: false },
          { key: "rmm.notifications.edit", label: "Benachrichtigungen bearbeiten", standard: false },
          { key: "rmm.versions.edit", label: "Agent-Versionen verwalten", standard: false },
          { key: "rmm.flags.edit", label: "Feature Flags", standard: false },
        ],
      },
    ],
  },
  {
    app: "customers",
    label: "Kunden",
    groups: [
      {
        label: "Kundenstamm",
        perms: [
          { key: "customers.anlegen", label: "Kunden anlegen", standard: true },
          { key: "customers.bearbeiten", label: "Stammdaten und Zusatzfelder bearbeiten", standard: true },
          { key: "customers.kontakte", label: "Ansprechpartner pflegen", standard: true },
          { key: "customers.tags-neu", label: "Neue Tags anlegen und vergeben", hint: "Vorhandene Tags aus dem Katalog vergibt jeder, der Stammdaten bearbeiten darf", standard: false },
          { key: "customers.portal", label: "Kundenportal freischalten und Einladungen verschicken", standard: false },
          { key: "customers.import", label: "Kunden importieren (CSV)", standard: false },
          { key: "customers.deaktivieren", label: "Kunden deaktivieren und wiederherstellen (Papierkorb)", standard: false },
          { key: "customers.zusammenfuehren", label: "Kunden zusammenführen", standard: false },
          { key: "customers.abrechnung", label: "Abrechnungsstamm bearbeiten", hint: "Debitorennummer, DATEV-Konto, Zahlungsziel, Rechnungsanschrift, lexoffice-/sevDesk-Kontakt", standard: false },
          { key: "customers.export", label: "Ansprechpartner exportieren (CSV)", standard: false },
          { key: "customers.auskunft", label: "Datenauskunft (DSGVO) zu einer Person erstellen", hint: "Enthält alle gespeicherten Daten der Person, auch Tickets", standard: false },
        ],
      },
    ],
  },
  {
    app: "know",
    label: "Wissen",
    groups: [
      {
        label: "Einträge",
        perms: [
          { key: "know.lesen", label: "Einträge lesen", hint: "Auch Suche, Assistent, PDF und Wissensportal. Aus: Wissen zeigt nur das Handbuch", standard: true, read: true },
          { key: "know.schreiben", label: "Einträge anlegen und bearbeiten", hint: "Auch Anhänge hochladen, importieren, verknüpfen, prüfen, anheften, Versionen wiederherstellen", standard: true },
          { key: "know.loeschen", label: "Eigene Einträge löschen", hint: "Fremde Einträge löschen nur Admins", standard: true },
          { key: "know.anhaenge-loeschen", label: "Anhänge löschen", standard: true },
          { key: "know.exportieren", label: "Alle Einträge exportieren (CSV)", standard: true },
          { key: "know.freigeben", label: "Freigabelinks für eigene Einträge erstellen", hint: "Macht einen Eintrag ohne Anmeldung lesbar, z. B. für Kunden. Widerrufen darf jeder", standard: true },
        ],
      },
      {
        label: "Portal",
        perms: [
          { key: "know.portal", label: "Anleitungen im Kundenportal freigeben", hint: "Einträge, Anhänge und Handbuch-Kundenkapitel im Kundenportal zeigen, Änderungen neu freigeben, portal-sichtbare Einträge löschen. Der Kunde sieht immer die zuletzt freigegebene Fassung", standard: true },
          { key: "know.portal-global", label: "Geteilte Portal-Bereiche verwalten", hint: "Alle geteilten Bereiche ändern und ordnen. Eigene Bereiche (nur ich oder geteilt) pflegt jeder selbst", standard: false },
        ],
      },
    ],
  },
  {
    app: "runbooks",
    label: "Runbooks",
    groups: [
      {
        label: "Runbooks",
        perms: [
          { key: "runbooks.ausfuehren", label: "Durchläufe starten und abarbeiten", hint: "Schritte abhaken, überspringen, Notizen und Nachweise; Kopfdaten ändern", standard: true },
          { key: "runbooks.nachweis-zuruecksetzen", label: "Abgeschlossene Durchläufe wieder öffnen oder ändern", hint: "Der festgeschriebene Nachweis bleibt im Protokoll; spätere Änderungen erscheinen als „nach Abschluss geändert“", standard: true },
          { key: "runbooks.vorlagen", label: "Vorlagen anlegen, bearbeiten und archivieren", standard: true },
          { key: "runbooks.automatik", label: "Zeitpläne und Regeln verwalten", standard: true },
          { key: "runbooks.portal", label: "Wartungsnachweise im Kundenportal freigeben", hint: "Der Kunde sieht den beim Freigeben festgeschriebenen Stand; nach Zurücksetzen oder Wiederöffnen ist eine neue Freigabe nötig", standard: true },
          { key: "runbooks.protokoll", label: "Protokoll der Automatisierung sehen", standard: false, read: true },
        ],
      },
    ],
  },
  {
    app: "emergency",
    label: "Notfallhandbuch",
    groups: [
      {
        label: "Notfallhandbuch",
        perms: [
          { key: "emergency.bearbeiten", label: "Notfallhandbücher bearbeiten", hint: "Kontakte, Systeme, Szenarien, Kopfdaten und Übernahme aus der Dokumentation", standard: true },
          { key: "emergency.freigeben", label: "Notfallhandbücher freigeben", hint: "Eigenes Recht, damit Bearbeiten und Freigeben getrennt vergeben werden können", standard: true },
          { key: "emergency.exportieren", label: "Notfallhandbücher drucken und als PDF exportieren", standard: true },
        ],
      },
    ],
  },
  {
    app: "status",
    label: "Status",
    groups: [
      {
        label: "Überwachung",
        perms: [
          { key: "status.quittieren", label: "Alarme quittieren, übernehmen, eskalieren und mit Tickets verknüpfen", hint: "Quittieren höchstens 7 Tage; ohne Frist nur Admins", standard: false },
          { key: "status.monitore", label: "Monitore anlegen, ändern, testen und löschen", hint: "Auch Heartbeat-Adressen und Kunden im Monitoring. Die Übernahme aus der Netzwerkanalyse regelt dort „Domains dauerhaft im Monitoring überwachen“", standard: false },
          { key: "status.wartung", label: "Wartungsfenster und Störungsmeldungen pflegen", standard: false },
          { key: "status.statusseiten", label: "Öffentliche Statusseiten verwalten", standard: false },
          { key: "status.alarmregeln", label: "Alarmregeln und Benachrichtigungskanäle verwalten", hint: "Auch das Versandprotokoll", standard: false },
        ],
      },
    ],
  },
  {
    app: "lookup",
    label: "Lookup",
    groups: [
      {
        label: "Watchlist",
        perms: [
          { key: "lookup.watchlist", label: "Watchlist pflegen", hint: "Domains aufnehmen, entfernen, neu prüfen, Wochenbericht einstellen", standard: true },
          { key: "lookup.nach-status", label: "Domains dauerhaft im Monitoring überwachen", hint: "Legt dafür Monitore an", standard: false },
        ],
      },
    ],
  },
  {
    app: "go",
    label: "Links und Tracking",
    groups: [
      {
        label: "go",
        perms: [
          { key: "go.links", label: "Links, Kampagnen und Mailings verwalten", hint: "Auch Pixel, Seiten, Bilder und Dateien", standard: true },
          { key: "go.statistiken", label: "Statistiken sehen und exportieren", standard: true, read: true },
          { key: "go.einstellungen", label: "Einstellungen ändern", hint: "Aufbewahrung der IP-Adressen und öffentlicher Datenschutztext", standard: false },
        ],
      },
    ],
  },
  {
    app: "share",
    label: "Dateifreigaben",
    groups: [
      {
        label: "Freigaben",
        perms: [
          { key: "share.anlegen", label: "Freigaben und Upload-Links anlegen und eigene ändern", standard: true },
          { key: "share.alle-sehen", label: "Freigaben anderer sehen", hint: "Aus: nur eigene Freigaben", standard: true, read: true },
          { key: "share.loeschen", label: "Eigene Freigaben löschen", hint: "In den Papierkorb legen und endgültig löschen, auch einzelne Dateien", standard: true },
          { key: "share.fremde-verwalten", label: "Freigaben anderer ändern und löschen", standard: false },
        ],
      },
    ],
  },
  {
    app: "pass",
    label: "Passwörter und Einmal-Links",
    groups: [
      {
        label: "Einmal-Links",
        perms: [
          { key: "pass.anlegen", label: "Einmal-Links anlegen", standard: true },
          { key: "pass.alle-sehen", label: "Einmal-Links anderer sehen", standard: false, read: true },
          { key: "pass.loeschen", label: "Eigene Einmal-Links widerrufen", standard: true },
          { key: "pass.fremde-verwalten", label: "Einmal-Links anderer widerrufen", hint: "Nur zusammen mit „Einmal-Links anderer sehen“ sinnvoll", standard: false },
        ],
      },
    ],
  },
  {
    // Re-Audit R4, Paket labels-1 (Nutzerbefund: labels hatte nur App-Zugang/Admin, keine
    // eigenen Rechte). Standard = alles, was ein Nutzer mit App-Zugang vorher auch schon durfte.
    app: "labels",
    label: "Etiketten",
    groups: [
      {
        label: "Etiketten",
        perms: [
          { key: "labels.drucken", label: "Etiketten erzeugen und drucken", hint: "PDF/ZPL erstellen, CSV einlesen, Patch-Panel-Beschriftung", standard: true },
          { key: "labels.vorlagen", label: "Vorlagen anlegen, ändern und löschen", hint: "Auch Import/Export von Vorlagen", standard: true },
        ],
      },
    ],
  },
];

const ALL_KEYS = CATALOG.flatMap((a) => a.groups.flatMap((g) => g.perms.map((p) => p.key)));
const STANDARD_KEYS = CATALOG.flatMap((a) => a.groups.flatMap((g) => g.perms.filter((p) => p.standard).map((p) => p.key)));
// Nur lesende Rechte (`read: true`): settings trägt sie bei einer Katalog-Erweiterung auch in eigene
// Rollen ein; schreibende dort erst, wenn ein Admin sie einschaltet (roles.js syncCatalog).
const READ_KEYS = CATALOG.flatMap((a) => a.groups.flatMap((g) => g.perms.filter((p) => p.read).map((p) => p.key)));

function keysOfApp(app) {
  const entry = CATALOG.find((a) => a.app === app);
  return entry ? entry.groups.flatMap((g) => g.perms.map((p) => p.key)) : [];
}

// Dienst-Token für settings (Paket service-auth 2026-10-01); service-auth.js liegt daneben.
const serviceAuth = require("./service-auth");
const { serviceFetch } = serviceAuth;
const DEFAULT_URL = "http://settings:3000";
const TIMEOUT_MS = 3000;
const FRESH_MS = 60 * 1000;
// Wie lange die zuletzt bekannte Antwort bei einem Ausfall von settings noch gilt: ein Arbeitstag.
const CACHE_MAX_AGE_MS = 8 * 60 * 60 * 1000;
// Für den Kundenkreis kürzer: ein altes „alle" soll einen Entzug nicht einen Arbeitstag lang überdauern.
const SCOPE_STALE_MAX_MS = 60 * 60 * 1000;
const cache = new Map(); // "username\0uid" → { at, value, rawScope }
let lastWarn = 0;

// Produktion? Dann gibt es ohne Geheimnis keine Standardrechte (fail-closed, R-S2).
function strictMode() {
  const env = (name) => String(process.env[name] || "").trim().toLowerCase();
  return env("NODE_ENV") === "production" || env("STACK_ENV") === "production" || env("STACK_PERMS_STRICT") === "1";
}

function config() {
  return {
    baseUrl: String(process.env.SETTINGS_URL || DEFAULT_URL).replace(/\/+$/, ""),
  };
}

// --- Kundenkreis --------------------------------------------------------------------------------
// Schalter je App: off (Vorgabe) | log (rechnen und melden, nie verweigern) | on. Groß/klein egal;
// 1/true/yes = on, 0/false/no/leer = off. Ein unbekannter Wert gilt als "on" (fail-closed) mit
// lautem Hinweis — ein Tippfehler darf einen Kundenkreis nicht still abschalten.
const SCOPE_ENFORCE_VALUES = ["off", "log", "on"];
let lastScopeWarn = "";
function scopeEnforce(env = process.env) {
  const v = String(env.SCOPE_ENFORCE == null ? "" : env.SCOPE_ENFORCE).trim().toLowerCase();
  if (v === "" || v === "off" || v === "0" || v === "false" || v === "no") return "off";
  if (v === "log") return "log";
  if (v === "on" || v === "1" || v === "true" || v === "yes") return "on";
  if (lastScopeWarn !== v) {
    lastScopeWarn = v;
    console.error(`stack-perms: SCOPE_ENFORCE="${v}" ist unbekannt (erlaubt: off, log, on) — gilt als "on".`);
  }
  return "on";
}

const freezeScope = (mode, customers, locations) => Object.freeze({
  mode,
  customers: Object.freeze(customers),
  locations: Object.freeze(Object.fromEntries(Object.entries(locations).map(([k, v]) => [k, Object.freeze(v)]))),
});
const SCOPE_ALL = freezeScope("alle", [], {});
const SCOPE_EMPTY = freezeScope("beschraenkt", [], {});

// Eine Kennung (zentrale Kunden- oder Standortkennung): nicht leerer Text ohne Steuerzeichen,
// höchstens 128 Zeichen, oder eine nicht negative Ganzzahl (wird Text). Sonst null.
function scopeRef(v) {
  if (Number.isSafeInteger(v) && v >= 0) return String(v);
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s && s.length <= 128 && !/[\u0000-\u001f\u007f]/.test(s) ? s : null;
}
const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

// Prüft die Form aus settings. Liefert einen eingefrorenen, bereinigten Kundenkreis oder null
// (= ungültig). Streng: ein einziger kaputter Eintrag macht das Ganze ungültig — lieber „leer"
// als ein halb gelesener Kreis.
function normalizeScope(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.mode === "alle") return SCOPE_ALL;
  if (raw.mode !== "beschraenkt" || !Array.isArray(raw.customers)) return null;
  const customers = [];
  for (const c of raw.customers) {
    const ref = scopeRef(c);
    if (ref == null) return null;
    if (!customers.includes(ref)) customers.push(ref);
  }
  const locations = {};
  if (raw.locations != null) {
    if (!isPlainObject(raw.locations)) return null;
    for (const [key, list] of Object.entries(raw.locations)) {
      const cust = scopeRef(key);
      if (cust == null || !Array.isArray(list)) return null;
      const refs = [];
      for (const l of list) {
        const ref = scopeRef(l);
        if (ref == null) return null;
        if (!refs.includes(ref)) refs.push(ref);
      }
      locations[cust] = refs;
    }
  }
  return freezeScope("beschraenkt", customers, locations);
}

// Kundenkreis-Felder einer Antwort: gültiger Kreis wie geliefert; sonst bei "off" „alle" (keine
// Änderung zum heutigen Verhalten), bei "log"/"on" „beschränkt, leer" mit Grund.
function scopeFields(raw, fallback) {
  const scope = raw === undefined ? null : normalizeScope(raw);
  if (scope) return { scope };
  if (scopeEnforce() === "off") return { scope: SCOPE_ALL };
  return { scope: SCOPE_EMPTY, scopeFallback: fallback || (raw === undefined || raw === null ? "fehlt" : "ungueltig") };
}

// Wirksamer Kundenkreis einer (beliebigen) Rechte-Antwort, auch einer ohne `scope`-Feld.
function effectiveScope(answer) {
  return scopeFields(answer ? answer.scope : undefined).scope;
}

function standardAnswer(reason) {
  // Nur Entwicklung/Tests ohne Geheimnis: Rechte wie heute offen. Der Kundenkreis aber nur bei
  // SCOPE_ENFORCE=off: Wer log/on setzt, will ihn durchgesetzt sehen — fehlen Produktionskennung UND
  // Dienstschlüssel, darf „on" nicht still wirkungslos sein (Review Welle 1 Nr. 6). Also fail-closed
  // („beschränkt, leer") und laut (scopeHealth → "kein-secret").
  if (scopeEnforce() !== "off") {
    return { source: "standard", roles: [], permissions: new Set(STANDARD_KEYS), scope: SCOPE_EMPTY, scopeFallback: "kein-secret", reason };
  }
  return { source: "standard", roles: [], permissions: new Set(STANDARD_KEYS), scope: SCOPE_ALL, reason };
}

// Der sichere Zustand: keine Rechte, Kundenkreis leer. `reason` sagt den Apps, warum (für eine
// verständliche Meldung statt „Dafür fehlt das Recht").
function lockedAnswer(reason) {
  return { source: "gesperrt", roles: [], permissions: new Set(), ...scopeFields(undefined, "gesperrt"), reason };
}

function warnOnce(text) {
  if (Date.now() - lastWarn > 60 * 1000) {
    lastWarn = Date.now();
    console.warn(text);
  }
}

// --- Zustand der Rechte-Auskunft (Review Welle 1 Nr. 5/6) -----------------------------------------
// Ist settings länger als SCOPE_STALE_MAX_MS nicht erreichbar, gilt bei log/on für jedes Nicht-Admin-
// Konto „beschränkt, leer" (gewollt, fail-closed). Das darf nicht nur in einer gedrosselten Warnung
// stehen: Jeder Wechsel des Zustands wird einmal laut geloggt, und scopeHealth() liefert ihn für
// /healthz der Apps. Zustände:
//   ok          letzte Auskunft kam an (oder noch keine Anfrage)
//   gestoert    settings antwortet nicht; zuletzt bekannte Kreise gelten noch (< 1 h)
//   veraltet    settings seit >= 1 h nicht erreichbar: Kundenkreis aller Nicht-Admins leer
//   gesperrt    settings seit dem Start dieses Prozesses nie erreicht: Rechte gesperrt, Kreis leer
//   kein-secret kein Dienstschlüssel: Kreis leer (Produktion: auch Rechte gesperrt)
// Bei SCOPE_ENFORCE=off wirkt der Kreis nicht; der Zustand wird trotzdem gerechnet (Rechte hängen
// genauso an settings), laut geloggt wird dann nur gestoert → gesperrt (Rechte).
const health = { lastOkAt: 0, failingSince: 0, noSecret: false };
let loggedState = "ok";

function scopeHealth(now = Date.now()) {
  const enforce = scopeEnforce();
  let state = "ok";
  if (health.noSecret) state = "kein-secret";
  else if (health.failingSince) {
    if (!health.lastOkAt) state = "gesperrt";
    else if (now - health.lastOkAt >= SCOPE_STALE_MAX_MS) state = "veraltet";
    else state = "gestoert";
  }
  const out = {
    state,
    enforce,
    // Wirkt der Zustand auf den Kundenkreis? (bei off nie; „gestoert" nutzt noch die letzten Kreise)
    scopeAffected: enforce !== "off" && state !== "ok" && state !== "gestoert",
    lastOkAt: health.lastOkAt || null,
    failingSince: health.failingSince || null,
  };
  logTransition(out, now);
  return out;
}

function logTransition(h, now) {
  if (h.state === loggedState) return;
  const prev = loggedState;
  loggedState = h.state;
  const mins = (t) => (t ? `${Math.round((now - t) / 60000)} min` : "dem Start");
  // ok ↔ gestoert kann bei einzelnen Fehlantworten flattern: gedrosselt. Alles andere laut, je Wechsel einmal.
  if (h.state === "ok") {
    (prev === "gestoert" ? warnOnce : console.warn)(`stack-perms: Rechteverwaltung (settings) wieder erreichbar (vorher: ${prev}).`);
  } else if (h.state === "gestoert") {
    warnOnce(`stack-perms: Rechteverwaltung (settings) nicht erreichbar — zuletzt bekannte Rechte und Kundenkreise gelten weiter (Kreis höchstens ${SCOPE_STALE_MAX_MS / 60000} min).`);
  } else if (h.state === "veraltet") {
    console.error(`stack-perms: KUNDENKREIS VERALTET — settings seit ${mins(h.lastOkAt)} nicht erreichbar.${h.enforce === "off" ? "" : ` SCOPE_ENFORCE=${h.enforce}: alle Konten außer Superusern sehen keine Kunden, bis settings wieder antwortet.`}`);
  } else if (h.state === "gesperrt") {
    console.error(`stack-perms: RECHTE GESPERRT — settings seit ${mins(h.failingSince)} und seit dem Start nie erreicht. Alle Konten außer Superusern: nur lesen${h.enforce === "off" ? "" : ", keine Kunden"}.`);
  } else if (h.state === "kein-secret") {
    if (h.enforce !== "off") console.error(`stack-perms: KEIN Dienst-Schlüssel für settings (SERVICE_KEY_<APP>), aber SCOPE_ENFORCE=${h.enforce} — der Kundenkreis gilt als „beschränkt, leer" für alle Konten außer Superusern.`);
  }
}

function noteOk() {
  health.lastOkAt = Date.now();
  health.failingSince = 0;
  health.noSecret = false;
  scopeHealth();
}

function noteFail() {
  if (!health.failingSince) health.failingSince = Date.now();
  health.noSecret = false;
  scopeHealth();
}

function noteNoSecret() {
  health.noSecret = true;
  scopeHealth();
}

// Eine Zeile für /healthz der Apps: "ok", solange der Kundenkreis nicht betroffen ist; sonst
// "ok (kundenkreis: <zustand> …)". Bleibt bewusst HTTP 200 (Lebendigkeit, kein Neustart-Grund:
// ein Neustart verlöre die letzten Antworten), steht aber im Health-Log von Docker und im Body.
// Keine Fehlermeldungen (könnten interne Namen tragen), nur Zustand und Dauer.
function healthLine(now = Date.now()) {
  const h = scopeHealth(now);
  if (!h.scopeAffected) return "ok";
  const since = h.state === "veraltet" ? h.lastOkAt : h.failingSince;
  return `ok (kundenkreis: ${h.state}${since ? `, seit ${Math.round((now - since) / 60000)} min` : ""}; SCOPE_ENFORCE=${h.enforce}: Konten ohne Superuser sehen keine Kunden)`;
}

// Nur für Tests: Zustand zurücksetzen.
function resetHealth() {
  health.lastOkAt = 0;
  health.failingSince = 0;
  health.noSecret = false;
  loggedState = "ok";
}

// Rechte eines Nutzers (Form siehe Kopf). Frisch ist eine Antwort 60 s; ist settings nicht
// erreichbar, gilt die letzte Antwort bis zu CACHE_MAX_AGE_MS, danach (oder ohne jede Antwort) der
// gesperrte Zustand — nie die Standardrechte (fail-closed, siehe Kopf).
// `uid` (optional): Authentik-Uid des Kontos (Kopfzeile X-Authentik-Uid). Geht als &uid= an settings
// (Bindung des Kundenkreises an die Uid, Entscheidung 5) und gehört zum Cache-Schlüssel.
function cleanUid(uid) {
  const s = uid == null ? "" : String(uid).trim();
  return s && s.length <= 128 && !/[\u0000-\u001f\u007f]/.test(s) ? s : "";
}

// Uid aus der Anfrage (Authentik-Kopfzeile), sonst "".
function uidOf(req) {
  if (!req) return "";
  const h = req.headers || {};
  return cleanUid(typeof req.get === "function" ? req.get("x-authentik-uid") : h["x-authentik-uid"]);
}

async function permissionsFor(username, uid) {
  const user = String(username || "");
  const id = cleanUid(uid);
  const { baseUrl } = config();
  if (!serviceAuth.canCall("settings") || typeof fetch !== "function") {
    noteNoSecret();
    if (!strictMode()) return standardAnswer("kein-secret");
    warnOnce("stack-perms: Dienst-Schlüssel (SERVICE_KEY_<APP>) fehlt in Produktion — alle Nutzer ohne Admin-Gruppe sind gesperrt (nur lesen).");
    return lockedAnswer("kein-secret");
  }
  if (!user) return lockedAnswer("kein-nutzer");
  const key = `${user}\u0000${id}`;
  const hit = cache.get(key);
  // Der Kundenkreis wird erst beim Ausliefern eingesetzt (Rohwert im Cache), damit der Rückfall
  // „fehlt → leer" immer dem aktuellen SCOPE_ENFORCE folgt.
  const withScope = (h) => ({ ...h.value, ...scopeFields(h.rawScope) });
  if (hit && Date.now() - hit.at < FRESH_MS) return withScope(hit);
  try {
    const res = await serviceFetch("settings", `${baseUrl}/api/internal/permissions?user=${encodeURIComponent(user)}${id ? `&uid=${encodeURIComponent(id)}` : ""}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`http-${res.status}`);
    const data = await res.json();
    const value = {
      source: data.source === "rollen" ? "rollen" : "standard",
      roles: Array.isArray(data.roles) ? data.roles.map(String) : [],
      permissions: new Set((Array.isArray(data.permissions) ? data.permissions : []).filter((k) => ALL_KEYS.includes(k))),
    };
    const entry = { at: Date.now(), value, rawScope: data.scope };
    cache.set(key, entry);
    noteOk();
    const out = withScope(entry);
    if (out.scopeFallback) warnOnce(`stack-perms: Kundenkreis von settings ${out.scopeFallback} — ${user} gilt als „beschränkt, leer"`);
    return out;
  } catch (err) {
    noteFail();
    const age = hit ? Date.now() - hit.at : Infinity;
    if (age < CACHE_MAX_AGE_MS) {
      warnOnce(`stack-perms: Rollen nicht abrufbar (${(err && err.message) || err}) — zuletzt bekannte Rechte für ${user}`);
      const out = { ...withScope(hit), cachedAt: hit.at };
      if (age >= SCOPE_STALE_MAX_MS && scopeEnforce() !== "off") {
        out.scope = SCOPE_EMPTY;
        out.scopeFallback = "veraltet";
      }
      return out;
    }
    warnOnce(`stack-perms: Rollen nicht abrufbar (${(err && err.message) || err}) — ${user} ist bis zur nächsten Antwort gesperrt (nur lesen)`);
    return lockedAnswer("nicht-erreichbar");
  }
}

// Für eine verständliche Meldung in den Apps: true, wenn die Antwort der gesperrte Rückfall ist
// (settings nicht erreichbar oder kein Benutzer) und nicht eine echte Rolle ohne dieses Recht.
function isLocked(answer) {
  return !!answer && answer.source === "gesperrt";
}

// Für Tests und nach einer Rollenänderung im selben Prozess.
function clearCache() {
  cache.clear();
}

// --- Anbindung an Express (Rechte-Katalog 2026-09-26) -------------------------------------------
// Für Apps ohne eigene Rechte-Schicht (know, runbooks, emergency, status, lookup, go, share, pass).
// Die App beschreibt ihre Rechte als EINE Regeltabelle vor allen Routen, wie tickets/customers:
//   [Methoden-Regex, Pfad-Regex (klein, ohne Schrägstrich am Ende), Schlüssel | [Schlüssel, …]]
// Die erste passende Regel gilt; mehrere Schlüssel müssen alle vorhanden sein, eine leere Liste
// lässt ausdrücklich durch (Ausnahme vor einer allgemeineren Regel). /api/internal/*
// prüft die Tabelle nie (eigene Geheimnis-Sperre). Admins (isAdmin) haben immer alle Rechte.
// Antworten: 403 „Dafür fehlt das Recht …“ bzw. im gesperrten Zustand 503 mit Klartext — beide mit
// `permission`, damit die Oberfläche den Grund nennen kann.
const LOCKED_MESSAGE = "Die Rechteverwaltung (Einstellungen) ist gerade nicht erreichbar. Diese Aktion ist vorübergehend gesperrt, bitte gleich noch einmal versuchen.";
const LABELS = new Map(CATALOG.flatMap((a) => a.groups.flatMap((g) => g.perms.map((p) => [p.key, p.label]))));

function labelOf(key) {
  return LABELS.get(key) || key;
}

// Express routet ohne Groß-/Kleinschreibung und mit Schrägstrich am Ende — die Tabelle muss
// denselben Pfad sehen (Review 2026-09-25 in customers).
function normPath(p) {
  return String(p || "").toLowerCase().replace(/\/+$/, "") || "/";
}

function ruleFor(rules, method, path) {
  const m = String(method || "").toUpperCase() === "HEAD" ? "GET" : String(method || "").toUpperCase();
  const np = normPath(path);
  for (const [mr, pr, keys] of rules) if (mr.test(m) && pr.test(np)) return Array.isArray(keys) ? keys : [keys];
  return null;
}

function createGuard({ isAdmin, username, uid = uidOf }) {
  // Einmal je Anfrage: req.perms (Set) und req.permAnswer (volle Antwort).
  async function load(req) {
    if (req.permAnswer) return req.permAnswer;
    const answer = isAdmin(req)
      ? { source: "admin", roles: [], permissions: new Set(ALL_KEYS), scope: SCOPE_ALL }
      : await permissionsFor(username(req), uid(req));
    req.permAnswer = answer;
    req.perms = answer.permissions;
    return answer;
  }

  function deny(res, answer, key) {
    if (isLocked(answer)) return res.status(503).json({ error: LOCKED_MESSAGE, permission: key, locked: true });
    return res.status(403).json({ error: `Dafür fehlt das Recht „${labelOf(key)}“.`, permission: key });
  }

  // true = erlaubt; sonst ist die Antwort schon geschickt.
  async function check(req, res, keys) {
    const answer = await load(req);
    const missing = keys.find((k) => !answer.permissions.has(k));
    if (!missing) return true;
    deny(res, answer, missing);
    return false;
  }

  async function has(req, key) {
    return (await load(req)).permissions.has(key);
  }

  function requirePerm(...keys) {
    return (req, res, next) => check(req, res, keys).then((ok) => ok && next(), next);
  }

  function middleware(rules) {
    return (req, res, next) => {
      const p = normPath((req.baseUrl || "") + req.path);
      if (!p.startsWith("/api/") || p.startsWith("/api/internal/")) return next();
      const keys = ruleFor(rules, req.method, p);
      // Keine Regel oder eine leere (= ausdrücklich offen, vor einer allgemeineren Regel).
      if (!keys || keys.length === 0) return next();
      check(req, res, keys).then((ok) => {
        if (!ok) return;
        req.permGranted = keys;
        next();
      }, next);
    };
  }

  // Für /api/me: was die Oberfläche ein- oder ausblendet.
  async function summary(req) {
    const answer = await load(req);
    return { permissions: ALL_KEYS.filter((k) => answer.permissions.has(k)), permsLocked: isLocked(answer), permsSource: answer.source };
  }

  return { load, has, check, deny, requirePerm, middleware, summary };
}

// Lauter Hinweis schon beim Start, nicht erst bei der ersten Anfrage.
if (strictMode() && !serviceAuth.canCall("settings")) {
  console.error("stack-perms: KEIN Dienst-Schlüssel für die Rollenverwaltung (SERVICE_KEY_<APP>) — Produktion ist fail-closed, Rechte bleiben gesperrt, bis es gesetzt ist.");
} else if (!serviceAuth.canCall("settings") && scopeEnforce() !== "off") {
  console.error(`stack-perms: KEIN Dienst-Schlüssel für settings, aber SCOPE_ENFORCE=${scopeEnforce()} — der Kundenkreis gilt für alle Konten außer Superusern als „beschränkt, leer" (Review Welle 1 Nr. 6).`);
}

module.exports = {
  strictMode,
  CATALOG, ALL_KEYS, STANDARD_KEYS, READ_KEYS, CACHE_MAX_AGE_MS, SCOPE_STALE_MAX_MS, LOCKED_MESSAGE,
  keysOfApp, permissionsFor, isLocked, clearCache, labelOf, normPath, ruleFor, createGuard,
  // Kundenkreis (stack-scope.js setzt ihn durch)
  SCOPE_ALL, SCOPE_EMPTY, SCOPE_ENFORCE_VALUES, scopeEnforce, normalizeScope, effectiveScope, uidOf,
  // Zustand der Rechte-Auskunft für Log und /healthz (Review Welle 1 Nr. 5/6)
  scopeHealth, healthLine, resetHealth,
};
