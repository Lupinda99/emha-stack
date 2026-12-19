// Modultabelle der Operations Console: welche Module es gibt, wer sie sehen darf, welche
// Fähigkeiten sie für den Fan-out anbieten und unter welcher Adresse sie laufen.
//
// WARUM IM CODE UND NICHT AUS AUTHENTIK: die Policies liegen nur als Blueprint-YAML vor
// (`authentik/blueprints/access-control.yaml`), der Dienst hat keine API-Anbindung. Die Tabelle
// hier ist deshalb die zweite Fassung derselben Wahrheit — und muss mit dem Blueprint synchron
// bleiben. Genau das prüft `customers/test/console-modules.test.js`: jede Application aus dem
// Blueprint muss hier stehen, mit derselben Gruppe und derselben Policy-Art.
//
// Rechteregel (Vertrag 1, Punkt 3):
//   sichtbar, wenn groups.includes("admins") || policy === "open" || groups.includes(group)
// Ein Modul, für das der Nutzer nicht berechtigt ist, wird NIE angefragt. Das ist nicht nur
// Anzeige-Hygiene: sonst wäre die Console eine Umgehung der Authentik-Policy.
//
// ABWEICHUNG ZUR AUTHENTIK-POLICY, bewusst und geprüft (Review 1, Sicherheit A7):
// die Policies lassen `request.user.is_superuser` durch, hier entscheidet die Gruppe `admins`.
// Authentik schickt KEINE is_superuser-Aussage im Header — `forward_auth` kopiert nur
// X-Authentik-Username/Groups/Email/Name/Uid/Jwt/Meta-* (caddy/Caddyfile, Snippet `sso_app`);
// im JWT stünde sie, aber ein ungeprüft gelesenes Token ist keine Rechtequelle. Die Brücke ist
// deshalb der Blueprint: `authentik/blueprints/access-control.yaml` legt `admins` mit
// `is_superuser: true` an — ein Superuser IST ein Mitglied von `admins`. console-modules.test.js
// nagelt das fest. Wer in Authentik von Hand einen Superuser außerhalb von `admins` anlegt,
// kommt in jede App hinein, sieht in der Console aber nur die offenen Module: die Richtung ist
// sicher (nie zu viel), die Auskunft wäre unvollständig. Das gehört dann in `admins` korrigiert.
"use strict";

// policy: "open"   = Authentik-Ausdruck `return True` (jeder angemeldete Nutzer)
//         "group"  = Superuser-Bypass + Gruppenmitgliedschaft
// capabilities: interne Endpunkte, die die Console anfragen darf. `assistant` (Paket P5) ist
//   GET /api/internal/assistant-catalog: der Aktionskatalog der App für den Assistenten (siehe
//   lib/console/assistant-catalog.js). pass hat die Datei und die Route, kennt aber kein
//   Fan-out-Geheimnis und steht deshalb bewusst NICHT in dieser Liste; customers führt seinen
//   Katalog lokal. `deadlines` (Paket P17 fristen): GET /api/internal/deadlines?customer=&days= —
//   Fristen in der Normalform für die Fristen-Zentrale der Kundenakte (lib/console/deadlines.js);
//   doku, tickets, status und emergency liefern sie. Fehlt ein Endpunkt noch,
//   antwortet das Modul mit 404 und landet im Negativ-Cache (5 min) — das ist der geplante Weg,
//   damit Phase B Modul für Modul nachziehen kann, ohne diese Tabelle erneut anzufassen.
//   `related` (Paket objektref, 2026-10-01): GET /api/internal/related?ref=emha:<app>:<typ>:<id> —
//   Verknüpfungen eines Objekts für den Chip „Verknüpft" (lib/console/related.js). pass hat keinen
//   Tresor und labels nichts Eigenes, beide fehlen deshalb bewusst.
const MODULES = [
  { slug: "customers", label: "Kunden", group: "kunden", authGroup: "tool-customers", policy: "open", customerAware: true, capabilities: [] },
  { slug: "doku", label: "Dokumentation", group: "kunden", authGroup: "tool-doku", policy: "group", customerAware: true, capabilities: ["summary", "attention", "search", "related", "assistant", "deadlines"] },

  { slug: "tickets", label: "Service Desk", group: "service", authGroup: "tool-tickets", policy: "open", customerAware: true, capabilities: ["summary", "attention", "search", "related", "assistant", "deadlines"] },
  { slug: "runbooks", label: "Runbooks", group: "service", authGroup: "tool-runbooks", policy: "open", customerAware: true, capabilities: ["summary", "attention", "search", "related", "assistant"] },
  // know: die bestehende /api/internal/search ist bewusst OHNE Sichtbarkeitsfilter (nur für
  // tickets als Backend) — die Console benutzt die gefilterte Schwesterroute (Sicherheitsbericht 3.2).
  { slug: "know", label: "Wissen", group: "service", authGroup: "tool-know", policy: "group", customerAware: true, capabilities: ["summary", "attention", "search", "related", "assistant"], searchPath: "/api/internal/console-search" },
  { slug: "emergency", label: "Notfallhandbuch", group: "service", authGroup: "tool-emergency", policy: "open", customerAware: true, capabilities: ["summary", "attention", "search", "related", "deadlines"] },

  { slug: "status", label: "Monitoring", group: "infra", authGroup: "tool-status", policy: "open", customerAware: true, capabilities: ["summary", "attention", "search", "related", "assistant", "deadlines"] },

  // lookup (Tiefe-Paket lookup-go-tiefe, L-3): der Shell-Kunde (?customer=) ist dort der Prüfkontext
  // (Prüfungen landen am Kunden im Verlauf), dazu die Kachel in der Kundenakte (summary).
  // sites trägt weiter `data-shell-customer="off"`.
  // L-9 (Tiefe-Audit T1): attention meldet übernommene Watchlist-Einträge, deren status-Monitor gelöscht oder pausiert ist.
  { slug: "lookup", label: "Netzwerkanalyse", group: "toolbox", authGroup: "tool-lookup", policy: "group", customerAware: true, capabilities: ["summary", "attention"] },
  { slug: "pass", label: "Passwörter", group: "toolbox", authGroup: "tool-pass", policy: "group", customerAware: false, capabilities: [] },
  // Ausbau-Runde 2026-09-24 "Rückverweise": share bekam eine summary-Route (Zahl aktiver
  // Freigaben je Kunde). customerAware bleibt false: seit Design-Welle 5 (WZ-07) zeigt share den
  // Kundenchip und das Feld „Kunde“ der neuen Freigabe folgt ihm (public/app.js), aber ein
  // ?customer= in der Adresse heißt in share „Liste filtern“ (Kundenstamm-Kachel) — die
  // Navigation soll die Liste nicht still auf den Chip-Kunden einschränken.
  // Re-Audit S4: dazu attention (Kunden-Uploads als kind "eingang", ablaufende leere Anfragen als
  // "frist") und search (Titel, Dateinamen, Kunde, Ticket) — beide mit der Sichtbarkeit der Liste.
  { slug: "share", label: "Dateiversand", group: "toolbox", authGroup: "tool-share", policy: "group", customerAware: false, capabilities: ["summary", "attention", "search", "related", "assistant"] },
  // speak hat `summary` und seit dem 22.09.2026 auch `/api/internal/search` (als Unter-Router
  // unter `/api/internal` eingehängt, speak/server.js). Die Fähigkeit stand hier zwischenzeitlich
  // nicht drin, weil die Route noch fehlte — beides ist jetzt vorhanden und vom Wächter in
  // console-modules.test.js aneinander gebunden. Eine Attention-Route gibt es dort nicht.
  { slug: "speak", label: "Ansagen", group: "toolbox", authGroup: "tool-speak", policy: "group", customerAware: true, capabilities: ["summary", "search"] },
  { slug: "convert", label: "Umwandeln", group: "toolbox", authGroup: "tool-convert", policy: "group", customerAware: false, capabilities: [] },
  { slug: "labels", label: "Etiketten", group: "toolbox", authGroup: "tool-labels", policy: "open", customerAware: true, capabilities: ["assistant"] },
  { slug: "go", label: "Kampagnen", group: "toolbox", authGroup: "tool-go", policy: "group", customerAware: true, capabilities: ["summary", "attention", "search"] },
  // attention (Tiefe-Audit T2, T-S2): eine Karte je Website mit gescheitertem Kontaktformular-
  // Versand -- vorher nur ein Badge in der zugeklappten "Verwalten"-Zeile in sites-admin, unbemerkt
  // bis jemand die Seite ohnehin öffnet (Befund 4). Route: GET /api/internal/attention.
  // `containerName`: es gibt KEINEN Docker-Dienst namens "sites" (docker-compose.yml kennt nur
  // `sites-gateway` und `sites-admin`) -- ohne diese Angabe würde internalUrl() versuchen,
  // `http://sites:3000` aufzulösen, was nie erreichbar ist. Der öffentliche Slug/die Nav-URL
  // bleiben "sites" (https://sites.<domain> -- das ist sites-admin hinter Caddy); NUR der interne
  // Fan-out-Aufruf (am Docker-Netz vorbei an Caddy) braucht den echten Dienstnamen. Die Route
  // selbst liegt deshalb im Gateway (sites/lib/app.js), der ohnehin lesend/schreibend auf
  // Registry und Postfach zugreift.
  { slug: "sites", label: "Websites", group: "toolbox", authGroup: "tool-sites", policy: "group", customerAware: false, capabilities: ["attention"], containerName: "sites-gateway" },
  // profile hat keinen Blueprint-Eintrag: die Selbstauskunft steht jedem offen.
  { slug: "profile", label: "Mein Profil", group: "toolbox", authGroup: null, policy: "open", customerAware: false, capabilities: [] },
  // settings (2026-09-23): offen für alle (eigene Benachrichtigungen); Admin-Bereiche prüft die App.
  // attention (Paket secret-hygiene, 2026-10-01): fällige Schlüsselrotationen, nur für Superuser
  // (settings/routes/system.js prüft das selbst über die frische Authentik-Auskunft).
  { slug: "settings", label: "Einstellungen", group: "toolbox", authGroup: null, policy: "open", customerAware: false, capabilities: ["attention"] },
];

// Authentik-Anwendungen, die bewusst KEIN Console-Modul sind (nicht in der Navigation, nie
// angefragt). Sie stehen trotzdem hier, damit console-modules.test.js auch für sie Gruppe und
// Policy-Art gegen den Blueprint prüft.
//   remote: die MeshCentral-Oberfläche der Fernsteuerung. Man kommt nur über doku hinein (Gerät →
//   Fernsteuerung), die Richtlinie ist die von doku; das Recht prüft doku selbst (/api/remote/gate).
const NON_CONSOLE_APPS = [
  { slug: "remote", authGroup: "tool-doku", policy: "group" },
];

const GROUPS = ["kunden", "service", "infra", "toolbox"];
const GROUP_LABELS = {
  kunden: "Kunden & Dokumentation",
  service: "Service & Prozesse",
  infra: "Infrastruktur & Sicherheit",
  toolbox: "Toolbox & Marketing",
};

// Die Suchgruppe, in der Treffer dieses Moduls landen, wenn das Modul selbst keinen bekannten
// `type` mitschickt (Vertrag 2.1, Reihenfolge aus dem UX-Konzept Abschnitt 2).
const SEARCH_GROUP_OF_MODULE = {
  customers: "customers",
  tickets: "tickets",
  doku: "docs",
  runbooks: "runbooks",
  know: "knowledge",
  status: "monitors",
  emergency: "docs",
  speak: "docs",
  go: "docs",
  share: "docs",
};

function domainOf(env = process.env) {
  if (env.DOMAIN) return String(env.DOMAIN);
  // Rückfallebene: aus PUBLIC_BASE_URL die eigene Subdomain abschneiden.
  try {
    const host = new URL(env.PUBLIC_BASE_URL || "").hostname;
    const parts = host.split(".");
    return parts.length > 2 ? parts.slice(1).join(".") : host;
  } catch {
    return "localhost";
  }
}

// Das Dashboard liegt auf der Basisdomain, jedes Modul auf seiner Subdomain. Kein Hostname steht
// im Code (Bauregel 1) — er entsteht hier aus der Umgebung.
function moduleUrl(slug, env = process.env) {
  const domain = domainOf(env);
  return slug === "dashboard" ? `https://${domain}` : `https://${slug}.${domain}`;
}

function bySlug(slug) {
  return MODULES.find((m) => m.slug === slug) || null;
}

function isAllowed(mod, groups = []) {
  if (!mod) return false;
  if (groups.includes("admins")) return true;
  if (mod.policy === "open") return true;
  return !!mod.authGroup && groups.includes(mod.authGroup);
}

// Die Modulliste, wie sie `GET /api/console/nav` liefert: jedes Modul mit Adresse und Recht.
function listModules(groups = [], env = process.env) {
  return MODULES.map((m) => ({
    slug: m.slug,
    label: m.label,
    group: m.group,
    url: moduleUrl(m.slug, env),
    allowed: isAllowed(m, groups),
    customerAware: m.customerAware,
    capabilities: m.capabilities.slice(),
  }));
}

// Module, die der Nutzer sehen darf UND die die gefragte Fähigkeit anbieten. `customers` selbst
// ist nie dabei: der Kundenstamm fragt sich nicht über das Netz selbst.
function allowedWithCapability(capability, groups = []) {
  return MODULES.filter((m) => m.slug !== "customers" && m.capabilities.includes(capability) && isAllowed(m, groups));
}

function allowedSlugs(groups = []) {
  return MODULES.filter((m) => isAllowed(m, groups)).map((m) => m.slug);
}

// Interne Adresse im Docker-Netz `edge` — nie über Caddy, nie mit TLS.
// `host` ist der Docker-Dienstname -- normalerweise der Modul-Slug, aber nicht immer (siehe
// `containerName` oben bei "sites"): der Aufrufer (fanout.js) reicht `mod.containerName || mod.slug`.
function internalUrl(host, pathname) {
  return `http://${host}:3000${pathname}`;
}

module.exports = {
  MODULES, NON_CONSOLE_APPS, GROUPS, GROUP_LABELS, SEARCH_GROUP_OF_MODULE,
  bySlug, isAllowed, listModules, allowedWithCapability, allowedSlugs,
  moduleUrl, internalUrl, domainOf,
};
