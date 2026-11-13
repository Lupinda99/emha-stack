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
      intro: "Firmendaten, Logo, Geschäftszeiten und der Absender, der in Mails und PDFs der Apps erscheint.",
      words: "firma stammdaten adresse logo geschäftszeiten öffnungszeiten absender absendername signatur unterschrift ust steuer impressum datenschutz",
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
      id: "chat", group: "Kommunikation", title: "Chat-Kanäle", admin: true,
      intro: "Teams, Slack, Mattermost oder ein eigener Webhook als dritter Benachrichtigungskanal.",
      words: "teams slack mattermost webhook kanal chat alarme benachrichtigung",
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
      id: "system", group: "System", title: "Schlüsselrotation", admin: true, needs: "secretRotation",
      intro: "Wann jedes Geheimnis des Stacks zuletzt rotiert wurde und was jetzt Aufmerksamkeit braucht.",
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
  // status, go). `intro` = was man dort einstellt.
  const APPS = [
    {
      slug: "tickets",
      intro: "SLA-Standardwerte, Postfächer und Routing, Telefonie, Abläufe und Stammdaten des Service Desks.",
      items: [
        { title: "Allgemein und SLA", hash: "#/admin", desc: "SLA-Standardwerte, Geschäftszeiten-Bezug, Ticketnummern.", words: "sla eskalation reaktionszeit" },
        { title: "E-Mail-Eingang", hash: "#/email", desc: "Postfächer, Routing und Signatur für eingehende Mails.", words: "postfach routing mailbox eingang signatur" },
        { title: "Telefonie", hash: "#/telefonie", desc: "Anbindung der Telefonanlage und Anrufer-Zuordnung.", words: "3cx telefon anruf anrufer tapi" },
        { title: "API und Webhooks", hash: "#/api", desc: "Zugänge und Webhooks für Fremdsysteme.", words: "api token schnittstelle webhook" },
        { title: "Automationen", hash: "#/automationen", desc: "Regeln, die Tickets automatisch ändern.", words: "automatik regeln workflow" },
        { title: "Wartungspläne", hash: "#/wartungsplaene", desc: "Wiederkehrende Aufgaben als Tickets.", words: "wiederkehrend serie wartung" },
        { title: "Kategorien, Gruppen, Tags und Vorlagen", hash: "#/kategorien", desc: "Einordnung und Zuständigkeit von Tickets.", words: "kategorie gruppe tag vorlage" },
        { title: "Zeitarten", hash: "#/zeitarten", desc: "Arten der Zeiterfassung und ihre Abrechnung.", words: "zeit zeiterfassung stundensatz leistung" },
        { title: "Textvorlagen", hash: "#/textvorlagen", desc: "Bausteine für Antworten und Notizen.", words: "vorlage antwort baustein" },
        { title: "Kunden im Service Desk", hash: "#/customers", desc: "Kundenbezogene Vorgaben im Service Desk.", words: "kunden vertrag" },
      ],
    },
    {
      slug: "doku",
      intro: "RMM-Konfiguration (Richtlinien, Checks, Skripte, Agent) und die Asset-Typen der IT-Dokumentation.",
      items: [
        { title: "RMM-Überblick", hash: "#/rmm/konfiguration", desc: "Stand aller globalen RMM-Einstellungen.", words: "rmm konfiguration überblick" },
        { title: "Richtlinien", hash: "#/rmm/richtlinien", desc: "Standardrichtlinien je Kunde, Standort, Gerät und Rolle.", words: "policy richtlinie" },
        { title: "Checks und Vorlagen", hash: "#/rmm/checks", desc: "Prüfungen auf den Geräten.", words: "checks prüfung schwellwert" },
        { title: "RMM-Benachrichtigungen", hash: "#/rmm/benachrichtigungen", desc: "Wer bei RMM-Alarmen wie benachrichtigt wird.", words: "alarm sms teams ntfy webhook" },
        { title: "Wartungsfenster", hash: "#/rmm/wartung", desc: "Zeiten, in denen Alarme schweigen.", words: "wartung fenster" },
        { title: "Softwarekatalog", hash: "#/rmm/software", desc: "Installierbare Programme (winget).", words: "software winget programme" },
        { title: "Windows Update", hash: "#/rmm/updates", desc: "Freigabe von Updates.", words: "patch update windows" },
        { title: "Skripte und Bibliothek", hash: "#/rmm/skripte", desc: "Skripte zum Ausführen auf Geräten.", words: "skript script powershell" },
        { title: "Jobs", hash: "#/rmm/jobs", desc: "Zeitgesteuerte Aufträge.", words: "job zeitplan" },
        { title: "Automatik", hash: "#/rmm/automatik", desc: "Regeln, die auf Befunde reagieren.", words: "automatik regel" },
        { title: "Signierschlüssel", hash: "#/rmm/signierschluessel", desc: "Signierte Befehle und Vertrauensliste.", words: "signatur webauthn schlüssel" },
        { title: "Agent-Freigaben und Lebenszyklus", hash: "#/rmm/agenten", desc: "Neue Agenten freigeben, entfernen.", words: "agent freigabe enrollment" },
        { title: "Agent-Versionen", hash: "#/rmm/agent-versionen", desc: "Welche Agent-Version ausgerollt wird.", words: "agent version release" },
        { title: "Gerätegruppen", hash: "#/rmm/gruppen", desc: "Gruppen für Richtlinien und Auswertungen.", words: "gruppe gerätegruppe" },
        { title: "Funktionsschalter und Notaus", hash: "#/rmm/flags", desc: "Funktionen ein-/ausschalten.", words: "flags feature notaus" },
        { title: "Monatsberichte", hash: "#/rmm/monatsberichte", desc: "Berichte an Kunden.", words: "bericht report" },
        { title: "Asset-Typen", hash: "#/verwaltung/asset-typen", desc: "Arten von Dokumentationseinträgen und ihre Felder.", words: "asset typ felder dokumentation" },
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
