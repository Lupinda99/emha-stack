// shared/settings-index.js — EINE Datenquelle für alle Einstellungen des Stacks (2026-11-13, W1-S).
//
// Sie speist drei Stellen, damit sie nie auseinanderlaufen:
//   1. settings: Seitennavigation (Gruppen), Überschrift + Einleitung jeder Ansicht, Hash-Weiterleitung
//   2. settings → „Apps": das Verzeichnis aller App-Einstellungen
//   3. Befehlspalette (Strg+K) in jeder App: Einstellungs-Ansichten mit Synonymen
//
// Neue Einstellungsseite? Hier eintragen — sonst taucht sie weder im Verzeichnis noch in der Suche auf.
// Anzeigenamen der Apps kommen aus shared/links.js (stack.appName), nie von Hand.
// Ohne Browser nutzbar (UMD, node --test): shared/settings-index.test.js.
(function (root) {
  "use strict";

  // --- 1. Bereiche der Einstellungen-App selbst ------------------------------------------------------
  // id = erster Hash-Teil (#/<id>), group = Gruppe der Seitennavigation, sub = eingerückter Unterpunkt,
  // admin = nur Administratoren, intro = der eine Einleitungssatz unter der H1.
  const GROUPS = ["Firma", "Kommunikation", "Zugänge", "Integrationen", "Apps", "System"];

  const SECTIONS = [
    {
      id: "unternehmen", group: "Firma", title: "Unternehmen", admin: true,
      intro: "Firmendaten, Logo, Geschäftszeiten mit Feiertagen, Absender und Signatur — die eine Quelle für alle Apps.",
      words: "firma stammdaten adresse büroadresse logo geschäftszeiten öffnungszeiten feiertage bundesland freie tage betriebsurlaub sla-kalender absender absendername signatur unterschrift ust steuer impressum datenschutz",
    },
    {
      id: "abrechnung", group: "Firma", title: "Abrechnung", admin: true,
      intro: "Exportvorlagen für die Abrechnung (CSV, DATEV, Buchhaltungssoftware) aus dem Service Desk.",
      words: "exportvorlagen datev csv rechnung buchhaltung export",
    },
    {
      id: "email", group: "Kommunikation", title: "E-Mail", admin: true,
      intro: "Der zentrale Mail-Konnektor des Stacks: Versand, optional Eingang für den Service Desk.",
      words: "smtp imap postfach mailserver konnektor mail versand eingang testmail oauth verschlüsselung dmarc",
    },
    {
      id: "chat", group: "Kommunikation", title: "Kanäle", admin: true,
      intro: "Die Benachrichtigungskanäle des Stacks (Teams, Slack, Mattermost, Discord, ntfy, E-Mail, Webhook) — auch für Monitoring-Alarme und RMM.",
      words: "teams slack mattermost discord ntfy push sms webhook kanal kanäle chat-kanäle alarme alarmkanal benachrichtigung e-mail-verteiler",
    },
    {
      id: "benachrichtigungen", group: "Kommunikation", title: "Benachrichtigungen", admin: true,
      intro: "Vorgaben, welche Ereignisse per E-Mail und in der App gemeldet werden, solange jemand nichts anderes gewählt hat.",
      words: "benachrichtigung vorgaben ereignisse glocke mail meldung standard notify",
    },
    {
      id: "benutzer", group: "Zugänge", title: "Benutzer", admin: true,
      intro: "Wer Zugang hat: Konten anlegen, App-Zugang vergeben, Rollen zuweisen, Passwörter zurücksetzen.",
      words: "benutzer nutzer user konto account anlegen einladen passwort zurücksetzen deaktivieren app-zugang rechte mitarbeiter",
    },
    {
      id: "benutzer/rollen", group: "Zugänge", title: "Rollen", admin: true, sub: true,
      intro: "Eine Rolle bündelt, was jemand in den Apps darf. Wer eine App öffnen darf, steuert der App-Zugang beim Benutzer.",
      words: "rolle rollen rechte berechtigung permission recht zugriff standard-rolle",
    },
    {
      id: "konto", group: "Zugänge", title: "Meine Rechte", admin: false,
      intro: "Was du in den Apps darfst. Persönliche Angaben und Benachrichtigungen pflegst du im Profil.",
      words: "mein konto meine rechte profil eigene",
    },
    {
      id: "m365", group: "Integrationen", title: "Microsoft 365", admin: true,
      intro: "App-Registrierung und Kunden-Tenants für den Abgleich mit der Dokumentation (nicht der Mail-Konnektor).",
      words: "microsoft m365 office365 tenant entra azure admin-consent kunden-tenant abgleich",
    },
    {
      id: "kundenstamm", group: "Apps", title: "Kundenstamm", admin: true,
      intro: "Nummernkreis, Papierkorb-Frist, Tags und Zusatzfelder der Kundenakte.",
      words: "kunden kundenstamm nummernkreis präfix papierkorb frist tags zusatzfelder felder kundennummer",
    },
    {
      id: "apps", group: "Apps", title: "Alle Apps", admin: true,
      intro: "Jede App pflegt ihre fachlichen Einstellungen selbst. Hier ist der Einstieg zu allen.",
      words: "apps verzeichnis werkzeuge einstellungen übersicht",
    },
    {
      id: "system", group: "System", title: "Schlüsselrotation", admin: true,
      intro: "Verschlüsselung der gespeicherten Geheimnisse und wann jedes zuletzt rotiert wurde.",
      words: "system schlüssel geheimnisse secrets rotation passwort betrieb",
    },
    {
      id: "protokoll", group: "System", title: "Protokoll", admin: true,
      intro: "Wer wann etwas geändert hat: in den Einstellungen und, mit Hash-Kette, in allen Apps.",
      words: "protokoll audit änderungen log verlauf kette",
    },
    {
      id: "ereignisse", group: "System", title: "Ereigniszustellung", admin: true,
      intro: "Ob die Ereignisse der Apps (Zeitleiste, Webhooks) zugestellt wurden, und was erneut zugestellt werden kann.",
      words: "ereignisse zustellung outbox webhook events tot",
    },
  ];

  // Alte Adressen → neue Adresse. Nur Abweichungen; alles andere gilt unverändert.
  const LEGACY_ROUTES = {
    rollen: "benutzer/rollen",
    werkzeuge: "apps",
  };

  // --- 2. Einstellungen der übrigen Apps -------------------------------------------------------------
  // Hashes sind die tatsächlichen Routen der Apps (tickets/public/work-shell-map.js, doku/public/rmm-admin-ui.js,
  // status, go). Kanonische Adressen, keine Weiterleitungen: scripts/test/settings-index-routes.test.js prüft jede
  // gegen die Routen-Tabellen von tickets, doku und settings. `intro` = was man dort einstellt.
  const APPS = [
    {
      slug: "tickets",
      intro: "Service-Level, Eingang (E-Mail, Telefonie, Meldeformulare), Abläufe, Stammdaten, Ortung und Anbindungen des Service Desks.",
      items: [
        { title: "Service-Level › Zeiten", hash: "#/service-level/zeiten", desc: "Standardwerte für Reaktions- und Lösungszeit.", words: "sla eskalation reaktionszeit lösungszeit" },
        { title: "Service-Level › Geschäftszeiten", hash: "#/service-level/geschaeftszeiten", desc: "Kalender für Tickets ohne Vertrag; Zeiten und Feiertage kommen aus Einstellungen › Unternehmen.", words: "sla-kalender 24/7 ohne vertrag" },
        { title: "Eingang › E-Mail", hash: "#/eingang/email", desc: "Postfächer und Regeln für eingehende Mails.", words: "postfach routing mailbox eingang regel" },
        { title: "Eingang › Telefonie", hash: "#/eingang/telefonie", desc: "Telefonanlagen verbinden, Anrufe als Tätigkeit oder Ticket.", words: "3cx telefon anruf anrufer tapi" },
        { title: "Eingang › Meldeformulare", hash: "#/eingang/formulare", desc: "Formulare, über die Kunden Störungen melden.", words: "formular meldeformular kundenformular störung melden" },
        { title: "Abläufe › Automationen", hash: "#/ablaeufe/automationen", desc: "Regeln, die Tickets automatisch zuweisen, einordnen oder beantworten.", words: "automatik regeln workflow" },
        { title: "Abläufe › Wiederkehrende Tickets", hash: "#/ablaeufe/wiederkehrend", desc: "Tickets, die in festem Takt automatisch entstehen.", words: "wiederkehrend serie wartung wartungsplan" },
        { title: "Abläufe › Alarme als Tickets", hash: "#/ablaeufe/alarme", desc: "Wie Alarme aus Monitoring und RMM zu Tickets werden.", words: "alarm monitoring rmm sturmschutz" },
        { title: "Abläufe › Kundenantwort", hash: "#/ablaeufe/kundenantwort", desc: "Was passiert, wenn ein Kunde auf ein erledigtes Ticket antwortet.", words: "kundenantwort wiedereröffnen erledigt antwort" },
        { title: "Abläufe › Berichtsversand", hash: "#/ablaeufe/berichte", desc: "Automatischer Versand der Monatsberichte an die Kunden.", words: "monatsbericht bericht versand" },
        { title: "Stammdaten › Kategorien und Tags", hash: "#/stammdaten/kategorien", desc: "Kategorien und Tags zum Einordnen von Tickets.", words: "kategorie tag einordnung" },
        { title: "Stammdaten › Teams", hash: "#/stammdaten/teams", desc: "Teams als Warteschlangen neben der Person.", words: "team gruppe warteschlange zuständigkeit" },
        { title: "Stammdaten › Ticket-Vorlagen", hash: "#/stammdaten/vorlagen", desc: "Vorlagen, die ein neues Ticket vorfüllen.", words: "vorlage ticketvorlage" },
        { title: "Stammdaten › Textbausteine", hash: "#/stammdaten/textbausteine", desc: "Bausteine für Antworten und Notizen.", words: "textvorlage baustein antwort" },
        { title: "Stammdaten › Artikel", hash: "#/stammdaten/artikel", desc: "Artikelstamm für Angebote und Material: Nummer, Preis, Einheit, Steuersatz.", words: "artikel artikelstamm material preis angebot hardware lizenz pauschale" },
        { title: "Stammdaten › Zeitarten", hash: "#/stammdaten/zeitarten", desc: "Arten der Zeiterfassung und ihre Abrechnung.", words: "zeit zeiterfassung stundensatz leistung" },
        { title: "Ortung und Besuche", hash: "#/ortung", desc: "Büro, Regeln und Kundenorte für die automatische Erfassung von Besuchen.", words: "ortung besuche owntracks standort reisezeit arbeitszeit büroadresse" },
        { title: "Erweitert › KI-Einordnung", hash: "#/erweitert/ki", desc: "Vorschläge, Übernahme und Kostenbremse der KI-Einordnung.", words: "ki einordnung triage kosten" },
        { title: "Erweitert › API und Webhooks", hash: "#/erweitert/api", desc: "Schlüssel und Webhooks für Anbindungen an andere Systeme.", words: "api token schnittstelle webhook" },
      ],
    },
    {
      slug: "doku",
      intro: "RMM-Einstellungen (Regeln, Software, Automatisierung, Geräte, Erweitert), Dokumentations-Einstellungen (Asset-Typen, Geräte-Vorlagen, Fristen-Erinnerungen) und das Ausscheiden von Mitarbeitern.",
      items: [
        { title: "RMM-Einstellungen › Überblick", hash: "#/rmm/konfiguration", desc: "Einrichtung und Zustand des RMM auf einen Blick.", words: "rmm konfiguration überblick einrichtung" },
        { title: "Regeln › Richtlinien", hash: "#/rmm/richtlinien", desc: "Was der Agent darf, je Rolle, Kunde, Standort oder Gerät.", words: "policy richtlinie fernwartung" },
        { title: "Regeln › Checks", hash: "#/rmm/checks", desc: "Prüfungen, die Geräte überwachen.", words: "checks prüfung schwellwert vorlage" },
        { title: "Regeln › Benachrichtigungen", hash: "#/rmm/benachrichtigungen", desc: "Wer bei welchem RMM-Alarm eine Nachricht bekommt.", words: "alarm sms teams ntfy webhook benachrichtigung" },
        { title: "Regeln › Wartungsfenster", hash: "#/rmm/wartung", desc: "Zeiträume, in denen Alarme ruhen.", words: "wartung fenster" },
        { title: "Software › Softwarekatalog", hash: "#/rmm/software", desc: "Programme, die das RMM installieren oder aktualisieren darf.", words: "software winget programme katalog" },
        { title: "Software › Windows Update", hash: "#/rmm/updates", desc: "Freigaben für Windows-Updates und Notbremse.", words: "patch update windows freigabe" },
        { title: "Automatisierung › Skriptbibliothek", hash: "#/rmm/skripte", desc: "Skripte und Vorlagen, die auf Geräten laufen dürfen.", words: "skript script powershell bibliothek" },
        { title: "Automatisierung › Jobs", hash: "#/rmm/jobs", desc: "Zeitgesteuerte und einmalige Massenaktionen.", words: "job zeitplan massenaktion" },
        { title: "Automatisierung › Automatik", hash: "#/rmm/automatik", desc: "Regeln, die auf ein Ereignis reagieren und selbst handeln.", words: "automatik regel ereignis" },
        { title: "Geräte › Dynamische Gruppen", hash: "#/rmm/gruppen", desc: "Regeln, die Geräte automatisch zu Gruppen zusammenfassen.", words: "gruppe gerätegruppe dynamisch" },
        { title: "Geräte › Agent-Freigaben", hash: "#/rmm/agenten", desc: "Neue Agenten freigeben, bevor sie Befehle bekommen.", words: "agent freigabe enrollment" },
        { title: "Erweitert › Funktionsschalter und Notaus", hash: "#/rmm/flags", desc: "Riskante Funktionen freischalten, Befehle sofort anhalten.", words: "flags feature notaus funktionsschalter" },
        { title: "Erweitert › Agent-Versionen", hash: "#/rmm/agent-versionen", desc: "Welche Agent-Version gilt und welche Releases ausgerollt werden.", words: "agent version release" },
        { title: "Erweitert › Signierschlüssel", hash: "#/rmm/signierschluessel", desc: "Signierte Befehle und Vertrauensliste.", words: "signatur webauthn schlüssel signieren" },
        { title: "Erweitert › Agent-Lebenszyklus", hash: "#/rmm/agenten?ansicht=lebenszyklus", desc: "Stilllegung, Dubletten, Zugänge mit Ablauf, Wiederanlauf.", words: "agent lebenszyklus stilllegung dubletten wiederanlauf" },
        { title: "Dokumentations-Einstellungen › Asset-Typen", hash: "#/einstellungen/asset-typen", desc: "Arten von Dokumentationseinträgen und ihre Felder.", words: "asset typ felder dokumentation" },
        { title: "Dokumentations-Einstellungen › Geräte-Vorlagen", hash: "#/einstellungen/vorlagen", desc: "Vorlagen für neue Geräte und Schrankeinbauten.", words: "vorlage gerät schrank hardware preset" },
        { title: "Dokumentations-Einstellungen › Fristen-Erinnerungen", hash: "#/einstellungen/fristen", desc: "Wie früh vor einer Frist erinnert wird, je Fristart.", words: "frist erinnerung ablauf vorlauf stufen lizenz garantie" },
        { title: "Ausscheiden (Mitarbeiter)", hash: "#/ausscheiden", desc: "Fernsteuerung entziehen, Jobs und Zuständigkeiten übergeben, gesehene Kennwörter wechseln. Einstieg auch bei den Benutzern.", words: "offboarding ausscheiden mitarbeiter austritt techniker kündigung" },
      ],
    },
    {
      slug: "status",
      intro: "Alarmkanäle, Alarmregeln und Wartungsfenster der Überwachung.",
      items: [
        { title: "Alarme: Kanäle und Regeln", hash: "#/alerts", desc: "Wohin Monitoring-Alarme gehen und wann sie eskalieren.", words: "alarm alarme alarmregeln alarmkanal kanal regel eskalation" },
        { title: "Wartungsfenster", hash: "#/maintenance", desc: "Zeiten, in denen nicht alarmiert wird.", words: "wartung fenster" },
      ],
    },
    {
      slug: "go",
      intro: "Aufbewahrung von IP-Adressen und Koordinaten sowie der Datenschutztext der Tracking-Links.",
      items: [{ title: "Kampagnen-Einstellungen", hash: "#/settings", desc: "Aufbewahrung und Datenschutztext.", words: "aufbewahrung ip datenschutz tracking" }],
    },
    {
      slug: "know",
      intro: "Prüfintervalle je Kategorie. In der App über „Mehr“ → „Prüfintervalle“.",
      items: [{ title: "Prüfintervalle", hash: "", desc: "Wie oft Artikel einer Kategorie geprüft werden müssen.", words: "prüfintervall intervall review prüfung" }],
    },
  ];

  // Apps ohne eigene Einstellungsseite (vollständiges Verzeichnis heißt: auch das sagen).
  const NO_SETTINGS = ["runbooks", "emergency", "pass", "share", "speak", "convert", "labels", "lookup", "sites"];

  // Persönliches: nur für die Suche, nicht im Verzeichnis der App-Einstellungen (Profil steht im Kontomenü).
  const PERSONAL = [
    { slug: "profile", title: "Mein Profil", hash: "", desc: "Kontakt, Benachrichtigungen, Sicherheit, Abwesenheit und Visitenkarte.", words: "profil konto persönlich benachrichtigung passwort sicherheit mfa abwesenheit visitenkarte" },
  ];

  // --- Hilfen ------------------------------------------------------------------------------------------
  function fold(str) {
    return String(str == null ? "" : str).toLowerCase()
      .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss");
  }

  // Alte oder neue Adresse → Abschnitt (oder null). hash: "#/rollen", "rollen/x", "/m365/verbunden/1".
  function resolve(hash) {
    const parts = String(hash || "").replace(/^#?\/?/, "").split("/").filter(Boolean);
    const first = (parts[0] || "").toLowerCase();
    if (!first) return { section: null, rest: [] };
    const second = (parts[1] || "").toLowerCase();
    // Zweiteilige Adresse zuerst (benutzer/rollen)
    const two = SECTIONS.find((s) => s.id === first + "/" + second);
    if (two) return { section: two, rest: parts.slice(2) };
    const legacy = LEGACY_ROUTES[first];
    const key = legacy || first;
    const sec = SECTIONS.find((s) => s.id === key);
    // Beginnt mit „benutzer/“ und der Rest ist unbekannt → Benutzer selbst
    return { section: sec || null, rest: parts.slice(1) };
  }
  const hashOf = (section) => "#/" + section.id;

  // Alle durchsuchbaren Einträge. ctx: { url(slug) → Basisadresse, appName(slug) → Anzeigename }.
  function entries(ctx) {
    const c = ctx || {};
    const name = (slug) => (typeof c.appName === "function" ? c.appName(slug) : slug) || slug;
    const base = (slug) => (typeof c.url === "function" ? c.url(slug) : "");
    const out = [];
    SECTIONS.forEach((s) => {
      out.push({
        slug: "settings", label: name("settings") + " › " + s.title, title: s.title, group: s.group,
        sub: s.group, desc: s.intro, words: s.words + " " + s.group,
        url: base("settings") ? base("settings") + "/" + hashOf(s) : "",
      });
    });
    APPS.forEach((a) => {
      a.items.forEach((it) => {
        out.push({
          slug: a.slug, label: name(a.slug) + " › " + it.title, title: it.title, group: name(a.slug),
          sub: "Einstellung", desc: it.desc, words: (it.words || "") + " " + name(a.slug) + " einstellungen",
          url: base(a.slug) ? base(a.slug).replace(/\/+$/, "") + "/" + it.hash : "",
        });
      });
    });
    PERSONAL.forEach((it) => {
      out.push({
        slug: it.slug, label: name(it.slug), title: it.title, group: "Konto", sub: "Konto", desc: it.desc, words: it.words,
        url: base(it.slug) ? base(it.slug).replace(/\/+$/, "") + "/" + it.hash : "",
      });
    });
    return out;
  }

  // Suche: alle Wörter müssen vorkommen (Umlaute und Groß-/Kleinschreibung egal). Titel-Treffer vor
  // Synonym-Treffern. Gibt höchstens `limit` Einträge zurück.
  function search(query, ctx, limit) {
    const tokens = fold(query).split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];
    const scored = [];
    entries(ctx).forEach((e, i) => {
      if (!e.url) return;
      const title = fold(e.label);
      const hay = title + " " + fold(e.words) + " " + fold(e.desc);
      if (!tokens.every((t) => hay.includes(t))) return;
      let score = 0;
      tokens.forEach((t) => {
        if (title.includes(" › " + t) || title.startsWith(t)) score += 3;
        else if (title.includes(t)) score += 2;
        else score += 1;
      });
      scored.push({ e, score, i });
    });
    scored.sort((a, b) => b.score - a.score || a.i - b.i);
    return scored.slice(0, limit || 8).map((x) => x.e);
  }

  // Verzeichnis für „Apps": [{ slug, intro, items:[{title,hash,desc}] }] (ohne die Apps ohne Einstellungen).
  const appDirectory = () => APPS.map((a) => ({ slug: a.slug, intro: a.intro, items: a.items.map((i) => ({ title: i.title, hash: i.hash, desc: i.desc })) }));

  const api = { GROUPS, SECTIONS, LEGACY_ROUTES, APPS, NO_SETTINGS, resolve, hashOf, entries, search, appDirectory, fold };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.stackSettingsIndex = api;
})(typeof window !== "undefined" ? window : globalThis);
