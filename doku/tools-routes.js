// Werkzeuge der IT-Dokumentation — HTTP-Schicht (Spec §6, docs/superpowers/specs/
// 2026-09-22-doku-runde3-design.md): IP-Plan je Standort, Doku-Reifegrad je Kunde, Notfallblatt
// als eigenständige HTML-Seite und die Off-/Onboarding-Checkliste als Dokument.
//
// Eigenes Modul nach dem Muster von documents-routes.js/assets-routes.js: Rechteprüfung, Audit,
// Benutzerermittlung und Entschlüsselung kommen von server.js herein, damit es weiterhin genau
// EINE Rechteprüfung und genau EIN Audit gibt.
//
// Rechte:
//   Lesen        IP-Plan und Reifegrad enthalten kein Geheimnis und sind wie jedes andere
//                Kundenlesen offen.
//   Passwörter   Nur das Notfallblatt mit ?passwoerter=1 zeigt Klartext, und das ausschließlich
//                mit `doku.secrets` (getPermissions().canViewSecrets). Ohne das Recht ist die
//                Anfrage ein 403 — nicht etwa ein stilles Ausblenden, sonst hielte der Aufrufer
//                die maskierte Fassung für die angeforderte.
//   Schreiben    Die Checkliste ist ein POST und fällt damit unter die globale Schreibsperre in
//                server.js. Hier steht deshalb KEINE zweite Schreibprüfung.
//
// Die eigentliche Rechenarbeit steht in reinen Modulen ohne Datenbank (lib/ip-plan.js,
// lib/completeness.js, documents.js) — hier wird nur gesammelt, geprüft und ausgegeben.
"use strict";

const { buildIpPlan } = require("./lib/ip-plan");
const completeness = require("./lib/completeness");
const docs = require("./documents");
const { appName } = require("@emha/stack-core/app-names");
const assets = require("./assets");
const assetsRoutes = require("./assets-routes");
// Dasselbe Modul, das server.js benutzt — ein `require` liefert dieselbe Instanz und damit
// DIESELBEN Zähler. Deshalb teilt sich das Notfallblatt den Topf "export" mit
// GET /api/customers/:id/export-all, statt einen zweiten daneben aufzumachen.
const rateLimit = require("./rate-limit");

// Maske für das Notfallblatt ohne Passwörter. Bewusst ein fester Platzhalter gleicher Länge für
// jedes Passwort: die Länge des echten Werts ist selbst eine Information.
const MASK = "••••••";

// Fenster für "Verträge/Domains/SSL mit Ablauf" auf dem Notfallblatt (Spec §6.3). Ein Jahr, damit
// auch das, was erst in acht Monaten fällig wird, auf dem ausgedruckten Blatt steht — das Blatt
// liegt im Ordner und wird nicht wöchentlich neu gedruckt.
const NOTFALLBLATT_EXPIRY_DAYS = 365;

// Serverseitiges Escaping für das Notfallblatt. Wie escapeHtml in public/app.js, inklusive des
// einfachen Anführungszeichens: `&apos;` ist zwar nur in Attributen nötig, aber eine Vorlage, die
// an einer Stelle Attribute baut und an anderer nicht, ist genau die Art Unterschied, die später
// jemand übersieht.
function escapeHtml(value) {
  return String(value === null || value === undefined ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

// --- Off-/Onboarding-Checkliste: Texte (Spec §6.4) ---------------------------------------------
//
// Als Tabelle statt als if/else im Textbau: die beiden Arten unterscheiden sich ausschließlich in
// Wörtern, und die stehen damit alle an einer Stelle statt über die Funktion verteilt.
const CHECKLIST_KINDS = {
  offboarding: {
    tag: "Offboarding",
    titlePrefix: "Offboarding",
    actions: {
      device: "einziehen",
      credential: "sperren und Passwort ändern",
      license: "freigeben",
      other: "prüfen und freigeben",
    },
    standard: [
      "AD-Konto deaktivieren",
      "Mail-Weiterleitung einrichten",
      "MFA-Geräte entfernen",
      "Gruppen und Freigaben prüfen",
      "Hardware zurücknehmen",
      "Lizenzen freigeben",
      "Bekannte gemeinsame Passwörter rotieren",
    ],
  },
  onboarding: {
    tag: "Onboarding",
    titlePrefix: "Onboarding",
    actions: {
      device: "bereitstellen",
      credential: "anlegen",
      license: "zuweisen",
      other: "bereitstellen",
    },
    standard: [
      "Konto anlegen",
      "Mail-Postfach einrichten",
      "MFA einrichten",
      "Gerät bereitstellen",
      "Gruppen und Freigaben zuweisen",
      "Einweisung durchführen",
    ],
  },
};

// EIN Ordner, kein Pfad: normalizeFolder() in documents.js zerlegt an "/" — aus
// "Onboarding/Offboarding" würde ein Ordner „Onboarding" mit Unterordner „Offboarding", und die
// beiden Checklistenarten lägen getrennt in zwei Ebenen statt nebeneinander.
const CHECKLIST_FOLDER = "Onboarding und Offboarding";

// Baut den Markdown-Text der Checkliste. Reine Funktion (kein I/O), damit sie ohne Datenbank
// prüfbar bleibt und der Textaufbau nicht zwischen Abfragen versteckt ist.
//
// WICHTIG: hier kommt nie ein Passwort herein und darf nie eines hinein (Spec §6.4). Die Aufrufer
// reichen ausschließlich Namen; `it_users.passwort` und `access_credentials.passwort` werden für
// diese Route gar nicht erst gelesen.
function checklistMarkdown({ kind, user, date, actor, devices, credentials, licenses, other }) {
  const spec = CHECKLIST_KINDS[kind];
  const lines = [];

  lines.push(`**Benutzer:** ${user.name}`);
  lines.push(`**E-Mail:** ${user.email || "—"}`);
  lines.push(`**Datum:** ${date}`);
  lines.push(`**Angelegt von:** ${actor || "unbekannt"}`);
  lines.push("");

  const section = (heading, names, action) => {
    lines.push(`## ${heading}`);
    if (names.length === 0) lines.push("_nichts verknüpft_");
    else for (const name of names) lines.push(`- [ ] ${name} — ${action}`);
    lines.push("");
  };

  section("Geräte", devices, spec.actions.device);
  section("Zugänge", credentials, spec.actions.credential);
  section("Lizenzen", licenses, spec.actions.license);
  section("Sonstiges", other, spec.actions.other);

  lines.push("## Immer zu erledigen");
  for (const item of spec.standard) lines.push(`- [ ] ${item}`);
  lines.push("");
  lines.push("> Passwörter stehen bewusst nicht in dieser Liste — sie bleiben in der IT-Dokumentation.");

  return lines.join("\n");
}

function register(app, deps) {
  const {
    pool, logAudit, currentUser, getPermissions, decryptIfAllowed, decryptField, fieldAad,
    customerNameOf, viaAssistant, expiringLicenses, domain,
  } = deps;
  const via = typeof viaAssistant === "function" ? viaAssistant : (req, detail) => detail;

  // Gibt es diesen Kunden (und ist er nicht im Papierkorb)? Eine gemeinsame Prüfung für alle
  // kundenbezogenen Routen hier, damit "Kunde gelöscht" überall derselbe 404 ist. `central_id`
  // dabei nur für den Notfallblatt-Rückverweis auf emergency (Paket K, 2026-09-24) — kein neuer
  // Endpunkt, kein Aufruf von emergency, nur derselbe Deep-Link-Aufbau, den emergency selbst nutzt.
  async function liveCustomer(customerId) {
    const { rows } = await pool.query(
      `SELECT id, name, notes, central_id FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId]
    );
    return rows[0] || null;
  }
  function emergencyDeepLink(customer) {
    if (!customer || !customer.central_id || !domain) return null;
    return `https://emergency.${domain}/?customer=${encodeURIComponent(customer.central_id)}`;
  }

  // ===============================================================================================
  // §6.1 IP-Plan je Standort
  // ===============================================================================================
  app.get("/api/locations/:id/ip-plan", async (req, res) => {
    const locationId = Number(req.params.id);
    const locRes = await pool.query(
      `SELECT l.id, l.name, l.customer_id, c.name AS customer_name
         FROM locations l JOIN customers c ON c.id = l.customer_id
        WHERE l.id = $1 AND c.deleted_at IS NULL`,
      [locationId]
    );
    const loc = locRes.rows[0];
    if (!loc) return res.status(404).json({ error: "Standort nicht gefunden" });

    const [netRes, countRes] = await Promise.all([
      pool.query(
        `SELECT ip_adressbereich, dhcp_bereich, gateway, dns FROM network_overview WHERE location_id = $1 LIMIT 1`,
        [locationId]
      ),
      pool.query(`SELECT count(*)::int AS n FROM locations WHERE customer_id = $1`, [loc.customer_id]),
    ]);
    const net = netRes.rows[0] || {};

    // Spec §6.1: Geräte ohne Standort zählen beim EINZIGEN Standort des Kunden mit, sonst nicht —
    // bei zwei Standorten wäre die Zuordnung geraten, und ein geratener IP-Plan ist schlimmer als
    // ein unvollständiger. Der Zusatz steht als fester Textbaustein im SQL (kein Parameter aus der
    // Anfrage), die Kennungen selbst sind gebunden.
    const nurEinStandort = countRes.rows[0].n === 1;
    const devicesRes = await pool.query(
      `SELECT id, name, geraetetyp, ip_adresse
         FROM general_devices
        WHERE customer_id = $2 AND (location_id = $1${nurEinStandort ? " OR location_id IS NULL" : ""})
        ORDER BY name, id`,
      [locationId, loc.customer_id]
    );

    const plan = buildIpPlan({
      cidr: net.ip_adressbereich || "",
      dhcpRange: net.dhcp_bereich || "",
      gateway: net.gateway || "",
      dns: net.dns || "",
      devices: devicesRes.rows,
    });

    res.json({
      location: { id: loc.id, name: loc.name, customer_id: loc.customer_id },
      includesUnassignedDevices: nurEinStandort,
      plan,
    });
  });

  // ===============================================================================================
  // §6.2 Doku-Reifegrad je Kunde
  // ===============================================================================================
  //
  // Die Bewertung selbst steht in lib/completeness.js (reine Funktion). Hier werden nur die Fakten
  // gesammelt — und mitgeliefert, damit die Oberfläche neben "72 %" auch "3 von 4 Geräten" zeigen
  // kann, ohne eine zweite Runde Abfragen.

  // Die Spaltenliste der Standortzeilen — als Textbaustein, weil Einzel- und Sammelabfrage sie
  // wortgleich brauchen und sich nur in ihrer WHERE-Bedingung unterscheiden.
  const LOCATION_FACT_COLUMNS = `
    l.id, l.name, l.customer_id,
    coalesce(btrim(n.ip_adressbereich), '') <> '' AS has_ip_range,
    coalesce(btrim(n.gateway), '')         <> '' AS has_gateway,
    coalesce(btrim(n.dns), '')             <> '' AS has_dns,
    coalesce(btrim(n.domaene), '')         <> '' AS has_domain,
    coalesce(btrim(n.domaenen_admin), '')  <> '' AS has_domain_admin,
    coalesce(btrim(n.backup), '')          <> '' AS has_backup`;

  // Dieselben Zählungen, einmal als korrelierte Unterabfragen an `c` — so liefert EINE Abfrage die
  // Zahlen für einen Kunden (WHERE c.id = $1) wie für alle (WHERE c.deleted_at IS NULL). Muster
  // und Schreibweise wie GET /api/customer-risks in server.js.
  const COUNT_FACT_COLUMNS = `
    c.id AS customer_id,
    (SELECT count(*) FROM access_credentials x WHERE x.customer_id = c.id AND x.kategorie = 'provider')::int AS providers,
    (SELECT count(*) FROM general_devices    x WHERE x.customer_id = c.id)::int                              AS devices,
    (SELECT count(*) FROM general_devices    x WHERE x.customer_id = c.id AND x.location_id IS NOT NULL)::int AS devices_with_location,
    (SELECT count(*) FROM general_devices    x WHERE x.customer_id = c.id AND btrim(x.ip_adresse) <> '')::int AS devices_with_ip,
    -- Schrankgeräte ohne Doku-Datensatz: dieselbe Zählung wie „nur im Schrank“ in customer-tab-counts.js (Reifegrad zählt sie mit).
    (SELECT count(*) FROM devices d JOIN racks r ON r.id = d.rack_id
      WHERE r.customer_id = c.id AND NOT d.planned
        AND NOT EXISTS (SELECT 1 FROM general_devices gd2 WHERE gd2.customer_id = c.id AND gd2.linked_device_id = d.id::text))::int AS rack_only_devices,
    (SELECT count(*) FROM it_users           x WHERE x.customer_id = c.id)::int                              AS users,
    (SELECT count(*) FROM licenses           x WHERE x.customer_id = c.id)::int                              AS licenses,
    (SELECT count(*) FROM licenses           x WHERE x.customer_id = c.id AND btrim(x.ablaufdatum) <> '')::int AS licenses_with_expiry,
    (SELECT count(*) FROM documents          x WHERE x.customer_id = c.id AND x.deleted_at IS NULL)::int     AS documents,
    (SELECT count(*) FROM racks              x WHERE x.customer_id = c.id)::int                              AS racks,
    coalesce(btrim(c.notes), '') <> ''                                                                       AS has_notes,
    -- "Ansprechpartner" wird als Dokument „Kontakte“ erkannt (Titel oder Schlagwort), nicht
    -- über eine eigene Tabelle: die gibt es nicht, und genau so beschreibt es Spec §6.2.
    (SELECT count(*) FROM documents x
      WHERE x.customer_id = c.id AND x.deleted_at IS NULL
        AND (x.title ILIKE '%kontakt%' OR x.tags_json @> '["Kontakte"]'::jsonb))::int                        AS contact_documents`;

  // Aus den drei Quellen (Standortzeilen, Zählzeile, überfällige Fristen) wird das Faktenobjekt,
  // das lib/completeness.js erwartet. Einmal geschrieben, von beiden Wegen benutzt — sonst driften
  // Einzel- und Sammelabfrage auseinander und der Wert auf dem Dashboard weicht vom Wert in der
  // Kundenliste ab, ohne dass sich Daten geändert hätten.
  function factsFrom(countRow, locationRows, overdue) {
    const c = countRow || {};
    return {
      locations: (locationRows || []).map((l) => ({
        id: l.id, name: l.name,
        has_ip_range: l.has_ip_range, has_gateway: l.has_gateway, has_dns: l.has_dns,
        has_domain: l.has_domain, has_domain_admin: l.has_domain_admin, has_backup: l.has_backup,
      })),
      providers: c.providers || 0,
      devices: c.devices || 0,
      devices_with_location: c.devices_with_location || 0,
      devices_with_ip: c.devices_with_ip || 0,
      rack_only_devices: c.rack_only_devices || 0,
      users: c.users || 0,
      licenses: c.licenses || 0,
      licenses_with_expiry: c.licenses_with_expiry || 0,
      documents: c.documents || 0,
      racks: c.racks || 0,
      has_contacts: Boolean(c.has_notes) || (c.contact_documents || 0) > 0,
      contact_documents: c.contact_documents || 0,
      overdue,
    };
  }

  async function collectFacts(customerId) {
    const [locRes, countRes, overdue] = await Promise.all([
      pool.query(
        `SELECT ${LOCATION_FACT_COLUMNS}
           FROM locations l
           LEFT JOIN network_overview n ON n.location_id = l.id
          WHERE l.customer_id = $1
          ORDER BY l.name, l.id`,
        [customerId]
      ),
      pool.query(`SELECT ${COUNT_FACT_COLUMNS} FROM customers c WHERE c.id = $1`, [customerId]),
      overdueCount(customerId),
    ]);
    return factsFrom(countRes.rows[0], locRes.rows, overdue);
  }

  // Dieselben Fakten für ALLE lebenden Kunden auf einmal: vier Abfragen insgesamt, unabhängig von
  // der Zahl der Kunden (Standorte, Zählungen, überfällige Assets, überfällige Lizenzen). Der Weg
  // "je Kundenkarte eine Anfrage mit je einem Dutzend Zählungen" skaliert nicht, und die
  // Kundenliste ist genau der Ort, an dem alle auf einmal gebraucht werden.
  async function collectFactsForAll() {
    const [locRes, countRes, overdueByCustomer] = await Promise.all([
      pool.query(
        `SELECT ${LOCATION_FACT_COLUMNS}
           FROM locations l
           JOIN customers c ON c.id = l.customer_id AND c.deleted_at IS NULL
           LEFT JOIN network_overview n ON n.location_id = l.id
          ORDER BY l.name, l.id`
      ),
      pool.query(`SELECT ${COUNT_FACT_COLUMNS} FROM customers c WHERE c.deleted_at IS NULL ORDER BY c.id`),
      overdueCountForAll(),
    ]);

    const locationsByCustomer = new Map();
    for (const row of locRes.rows) {
      const list = locationsByCustomer.get(row.customer_id) || [];
      list.push(row);
      locationsByCustomer.set(row.customer_id, list);
    }

    return countRes.rows.map((row) => ({
      customerId: row.customer_id,
      facts: factsFrom(row, locationsByCustomer.get(row.customer_id) || [], overdueByCustomer.get(row.customer_id) || 0),
    }));
  }

  // Überfällige Fristen: dieselbe Rechnung wie GET /api/ablauf (assets-routes.js), nicht eine
  // zweite daneben — expiringAssets deckt Verträge/Domains/SSL ab, expiringLicenses die Lizenzen.
  // Fenster 0 Tage heißt "alles, was heute oder früher fällig war"; überfällig ist davon, was ein
  // negatives daysLeft hat. Zugangsdaten-Rotationen zählen bewusst NICHT mit: sie sind eine
  // Erinnerung, keine Frist mit Ablaufdatum (Beschriftung der Prüfung: „Keine überfälligen Fristen",
  // Hinweis: „Überfällige Lizenzen, Domains oder Zertifikate erneuern").
  function isOverdueAsset(item) {
    return Number.isInteger(item.daysLeft) && item.daysLeft < 0;
  }
  function isOverdueLicense(row) {
    const d = assets.daysUntil(row.ablaufdatum);
    return Number.isInteger(d) && d < 0;
  }

  async function overdueCount(customerId) {
    const [assetItems, licenseRows] = await Promise.all([
      assetsRoutes.expiringAssets(pool, { days: 0, customerId }),
      typeof expiringLicenses === "function" ? expiringLicenses(0, customerId) : [],
    ]);
    return assetItems.filter(isOverdueAsset).length + licenseRows.filter(isOverdueLicense).length;
  }

  // Dieselbe Rechnung für alle Kunden auf einmal: beide Quellen kennen ohne Kundenfilter den
  // ganzen Bestand und tragen die Kundennummer an jeder Zeile mit — es braucht also keine Abfrage
  // je Kunde, nur eine Gruppierung hinterher. Gelöschte Kunden sind in beiden Abfragen bereits
  // ausgeschlossen (`c.deleted_at IS NULL`).
  async function overdueCountForAll() {
    const [assetItems, licenseRows] = await Promise.all([
      assetsRoutes.expiringAssets(pool, { days: 0 }),
      typeof expiringLicenses === "function" ? expiringLicenses(0, null) : [],
    ]);
    const byCustomer = new Map();
    const add = (id) => byCustomer.set(id, (byCustomer.get(id) || 0) + 1);
    for (const item of assetItems) if (isOverdueAsset(item)) add(item.customerId);
    for (const row of licenseRows) if (isOverdueLicense(row)) add(row.customer_id);
    return byCustomer;
  }

  app.get("/api/customers/:id/completeness", async (req, res) => {
    const customerId = Number(req.params.id);
    const customer = await liveCustomer(customerId);
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden" });

    const facts = await collectFacts(customerId);
    const { score, checks } = completeness.assess(facts);
    res.json({ score, checks, facts });
  });

  // Der Reifegrad ALLER lebenden Kunden in einer Anfrage — für die Kundenliste, die sonst je Karte
  // eine eigene Anfrage mit je einem Dutzend Zählungen stellen müsste. Eigene Route statt einer
  // Erweiterung von GET /api/customers, aus demselben Grund wie bei /api/customer-risks: die Liste
  // soll sofort stehen, die Zahl darf nachwachsen. Geliefert wird nur der Prozentwert; die
  // Prüfliste holt sich die Kachel des Kunden-Dashboards weiterhin einzeln.
  app.get("/api/customer-completeness", async (req, res) => {
    // Kundenkreis (P1): nur Kunden im Kreis.
    const all = req.scope.filterRows(await collectFactsForAll(), (r) => r.customerId);
    res.json({
      items: all.map(({ customerId, facts }) => ({
        customer_id: customerId,
        score: completeness.assess(facts).score,
      })),
    });
  });

  // ===============================================================================================
  // §6.3 Notfallblatt
  // ===============================================================================================

  function row(label, value) {
    const text = value === null || value === undefined ? "" : String(value);
    if (!text.trim()) return "";
    return `<tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(text)}</td></tr>`;
  }

  function table(rows) {
    const body = rows.filter(Boolean).join("");
    if (!body) return `<p class="leer">Nichts erfasst.</p>`;
    return `<table class="daten">${body}</table>`;
  }

  function notfallblattHtml({ customer, locations, providers, racks, expiring, pinned, withPasswords, generatedAt, actor, emergencyUrl }) {
    const standorte = locations.length === 0
      ? `<p class="leer">Keine Standorte erfasst.</p>`
      : locations.map((l) => `
        <section class="block">
          <h3>${escapeHtml(l.name)}</h3>
          ${l.notes.trim() ? `<p class="notiz">${escapeHtml(l.notes)}</p>` : ""}
          ${table([
            row("Öffentliche IP", l.oeffentliche_ip),
            row("IP-Bereich", l.ip_adressbereich),
            row("DHCP-Bereich", l.dhcp_bereich),
            row("Gateway", l.gateway),
            row("DNS", l.dns),
            row("Domäne", l.domaene),
            row("Domänen-Admin", l.domaenen_admin),
            row("Domänen-Admin-Passwort", l.domaenen_admin_passwort),
            row("Backup", l.backup),
            row("Telefonanlage", l.telefonanlage),
            row("Mailsystem", l.mailsystem),
          ])}
        </section>`).join("");

    const zugaenge = providers.length === 0
      ? `<p class="leer">Keine Zugänge der Kategorie Provider erfasst.</p>`
      : `<div class="breit"><table class="liste">
          <thead><tr><th scope="col">Anbieter</th><th scope="col">Kundennummer</th><th scope="col">Portal</th><th scope="col">Benutzer</th><th scope="col">Passwort</th></tr></thead>
          <tbody>${providers.map((p) => `<tr>
            <td>${escapeHtml(p.anwendung || "—")}</td>
            <td>${escapeHtml(p.kundennummer || "—")}</td>
            <td>${escapeHtml(p.portal || "—")}</td>
            <td>${escapeHtml(p.benutzer || "—")}</td>
            <td class="mono">${escapeHtml(p.passwort || "—")}</td>
          </tr>`).join("")}</tbody>
        </table></div>`;

    const schraenke = racks.length === 0
      ? `<p class="leer">Keine Schränke erfasst.</p>`
      : `<div class="breit"><table class="liste">
          <thead><tr><th scope="col">Schrank</th><th scope="col">Standort</th><th scope="col">Höhe</th></tr></thead>
          <tbody>${racks.map((r) => `<tr>
            <td>${escapeHtml(r.name)}</td>
            <td>${escapeHtml(r.location_name || "—")}</td>
            <td>${escapeHtml(`${r.height_u} HE`)}</td>
          </tr>`).join("")}</tbody>
        </table></div>`;

    const fristen = expiring.length === 0
      ? `<p class="leer">Nichts läuft in den nächsten ${NOTFALLBLATT_EXPIRY_DAYS} Tagen ab.</p>`
      : `<div class="breit"><table class="liste">
          <thead><tr><th scope="col">Art</th><th scope="col">Bezeichnung</th><th scope="col">Feld</th><th scope="col">Datum</th><th scope="col">Stand</th></tr></thead>
          <tbody>${expiring.map((e) => `<tr>
            <td>${escapeHtml(e.typeName)}</td>
            <td>${escapeHtml(e.title)}</td>
            <td>${escapeHtml(e.field)}</td>
            <td>${escapeHtml(e.date)}</td>
            <td>${escapeHtml(e.word)}</td>
          </tr>`).join("")}</tbody>
        </table></div>`;

    const dokumente = pinned.length === 0
      ? `<p class="leer">Keine angepinnten Dokumente.</p>`
      : `<ul class="doks">${pinned.map((d) => `<li>${escapeHtml(d.title)}</li>`).join("")}</ul>`;

    // Kein <script> — die Seite steht unter derselben CSP wie die App (script-src 'self') und
    // braucht ohnehin keins. Das Stylesheet steht inline, weil das Blatt auch dann vollständig
    // sein soll, wenn es jemand als Datei speichert und weiterreicht.
    return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Notfallblatt ${escapeHtml(customer.name)}</title>
<style>
:root { color-scheme: light dark; --bg: #ffffff; --fg: #17181c; --muted: #5d6270; --line: #d5d8e0; --head: #f2f4f8; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #16171b; --fg: #e9eaee; --muted: #a3a8b6; --line: #383b45; --head: #22242a; }
}
* { box-sizing: border-box; }
body { margin: 0; padding: 24px; background: var(--bg); color: var(--fg);
       font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 900px; margin: 0 auto; }
h1 { font-size: 26px; margin: 0 0 4px; }
h2 { font-size: 19px; margin: 28px 0 8px; padding-bottom: 4px; border-bottom: 2px solid var(--line); }
h3 { font-size: 16px; margin: 16px 0 6px; }
p { margin: 6px 0; }
.kopf { color: var(--muted); font-size: 13px; margin-bottom: 4px; }
.hinweis { border: 1px solid var(--line); border-left: 4px solid var(--muted); padding: 8px 12px; margin: 14px 0; font-size: 13px; }
.leer { color: var(--muted); font-style: italic; }
.notiz { white-space: pre-wrap; }
.block { margin: 0 0 14px; }
table { border-collapse: collapse; width: 100%; margin: 6px 0 2px; font-size: 14px; }
th, td { border: 1px solid var(--line); padding: 5px 8px; text-align: left; vertical-align: top; }
table.daten th { width: 220px; background: var(--head); font-weight: 600; }
table.liste thead th { background: var(--head); }
.mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
.doks { margin: 6px 0; padding-left: 20px; }
.fuss { margin-top: 28px; padding-top: 8px; border-top: 1px solid var(--line); color: var(--muted); font-size: 12px; }
/* Mehrspaltige Listen scrollen auf schmalen Geräten IN IHREM Kasten. Ohne das scrollt die ganze
   Seite waagerecht und die Überschriften wandern aus dem Bild. */
.breit { overflow-x: auto; }
.breit table.liste { min-width: 520px; }
@media (max-width: 640px) {
  body { padding: 16px; }
  table.daten th { width: 40%; }
}
@page { size: A4; margin: 14mm; }
@media print {
  :root { --bg: #ffffff; --fg: #000000; --muted: #444444; --line: #999999; --head: #eeeeee; }
  body { padding: 0; font-size: 11pt; }
  h2 { break-after: avoid; }
  .block, table, section { break-inside: avoid; }
  .hinweis { border-left-width: 3px; }
  /* Im Druck gibt es kein Scrollen — der Kasten darf nichts abschneiden. */
  .breit { overflow: visible; }
  .breit table.liste { min-width: 0; }
}
</style>
</head>
<body>
<main>
  <p class="kopf">Notfallblatt · erstellt am ${escapeHtml(generatedAt)} von ${escapeHtml(actor)}</p>
  <h1>${escapeHtml(customer.name)}</h1>
  ${customer.notes.trim() ? `<p class="notiz">${escapeHtml(customer.notes)}</p>` : ""}
  <p class="hinweis">${withPasswords
    ? "Diese Fassung enthält Passwörter im Klartext. Ausdruck verschlossen aufbewahren und nach Gebrauch vernichten."
    : `Passwörter sind ausgeblendet (${escapeHtml(MASK)}). Eine Fassung mit Passwörtern gibt es nur für Berechtigte über „Notfallblatt mit Passwörtern“.`}</p>
  ${emergencyUrl ? `<p class="hinweis">Ausführlicher Notfallplan (Anrufliste, Wiederanlaufplan, Szenarien, druckfertiges PDF) im ${escapeHtml(appName("emergency"))}: <a href="${escapeHtml(emergencyUrl)}">Notfallplan im ${escapeHtml(appName("emergency"))} öffnen</a></p>` : ""}

  <h2>Standorte und Netzwerk</h2>
  ${standorte}

  <h2>Zugänge (Provider)</h2>
  ${zugaenge}

  <h2>Schränke</h2>
  ${schraenke}

  <h2>Verträge, Domains und Zertifikate mit Ablauf</h2>
  ${fristen}

  <h2>Angepinnte Dokumente</h2>
  ${dokumente}

  <p class="fuss">${withPasswords
    ? "Diese Fassung enthält Passwörter im Klartext."
    : `Mit ${escapeHtml(MASK)} markierte Felder sind hinterlegte Passwörter — sie stehen nur in der Fassung mit Passwörtern.`}
    Erzeugt aus der IT-Dokumentation. Der Stand entspricht dem Zeitpunkt des Ausdrucks.</p>
</main>
</body>
</html>`;
  }

  // Grenze und Topf wie beim Gesamt-Export (server.js, GET /api/customers/:id/export-all): beides
  // sind teure Vollabzüge eines Kundenbestands, und wer sie abwechselnd abruft, soll nicht das
  // doppelte Budget bekommen — deshalb derselbe Name "export".
  app.get("/api/customers/:id/notfallblatt", rateLimit.perUser(3, "export", currentUser), async (req, res) => {
    const customerId = Number(req.params.id);
    // Ein Notfallblatt ist ein Abzug echter Kundendaten — und mit ?passwoerter=1 einer mit
    // Passwörtern darin. Es gehört in keinen Browser-, Proxy- oder Zurück-Knopf-Zwischenspeicher.
    // Bewusst für JEDE Antwort dieser Route gesetzt (auch 400/403/404), nicht nur für die HTML-Seite.
    res.set("Cache-Control", "no-store");

    // Validierung als eigener, ablehnender Schritt VOR jeder Abfrage: ein unbekannter Wert in
    // `passwoerter` ist ein Fehler des Aufrufers und darf nicht stillschweigend als 0 durchgehen.
    const raw = req.query.passwoerter === undefined ? "0" : String(req.query.passwoerter);
    if (raw !== "0" && raw !== "1") {
      return res.status(400).type("text/plain; charset=utf-8").send("Ungültiger Wert für passwoerter (erlaubt: 0 oder 1).");
    }
    const wantsPasswords = raw === "1";
    const maySeeSecrets = getPermissions(req).canViewSecrets;
    const actor = currentUser(req);

    if (wantsPasswords && !maySeeSecrets) {
      const name = await customerNameOf(customerId);
      await logAudit(pool, {
        // Kein customerId für einen Kunden, den es nicht gibt: die Spalte ist ein Fremdschlüssel,
        // und die Ablehnung soll auch für eine geratene Kennung im Verlauf landen.
        customerId: name ? customerId : null, customerName: name,
        entityType: "customer", entityName: name, action: "denied",
        detail: "Notfallblatt mit Passwörtern — Recht fehlt", actor, result: "denied",
      }).catch((e) => console.error("audit:", e.message));
      return res.status(403).type("text/plain; charset=utf-8").send("Dafür fehlt das Recht, Passwörter zu sehen.");
    }

    const customer = await liveCustomer(customerId);
    if (!customer) return res.status(404).type("text/plain; charset=utf-8").send("Kunde nicht gefunden");

    const [locRes, provRes, rackRes, pinnedRes, assetItems, licenseRows] = await Promise.all([
      pool.query(
        `SELECT l.id, l.name, l.notes,
                coalesce(n.oeffentliche_ip, '')          AS oeffentliche_ip,
                coalesce(n.ip_adressbereich, '')         AS ip_adressbereich,
                coalesce(n.dhcp_bereich, '')             AS dhcp_bereich,
                coalesce(n.gateway, '')                  AS gateway,
                coalesce(n.dns, '')                      AS dns,
                coalesce(n.domaene, '')                  AS domaene,
                coalesce(n.domaenen_admin, '')           AS domaenen_admin,
                coalesce(n.domaenen_admin_passwort, '')  AS domaenen_admin_passwort,
                coalesce(n.backup, '')                   AS backup,
                coalesce(n.telefonanlage, '')            AS telefonanlage,
                coalesce(n.mailsystem, '')               AS mailsystem
           FROM locations l
           LEFT JOIN network_overview n ON n.location_id = l.id
          WHERE l.customer_id = $1
          ORDER BY l.name, l.id`,
        [customerId]
      ),
      pool.query(
        `SELECT id, anwendung, kundennummer, portal, benutzer, passwort
           FROM access_credentials
          WHERE customer_id = $1 AND kategorie = 'provider'
          ORDER BY anwendung, id`,
        [customerId]
      ),
      pool.query(
        `SELECT r.id, r.name, r.height_u, coalesce(l.name, '') AS location_name
           FROM racks r LEFT JOIN locations l ON l.id = r.location_id
          WHERE r.customer_id = $1
          ORDER BY l.name NULLS FIRST, r.name, r.id`,
        [customerId]
      ),
      pool.query(
        `SELECT id, title FROM documents
          WHERE customer_id = $1 AND deleted_at IS NULL AND pinned
          ORDER BY title, id`,
        [customerId]
      ),
      assetsRoutes.expiringAssets(pool, { days: NOTFALLBLATT_EXPIRY_DAYS, customerId }),
      typeof expiringLicenses === "function" ? expiringLicenses(NOTFALLBLATT_EXPIRY_DAYS, customerId) : [],
    ]);

    // Passwörter: ohne ?passwoerter=1 wird gar nicht erst entschlüsselt — das ist nicht nur
    // schneller, es kann so auch kein Klartext versehentlich in die Vorlage geraten.
    const locations = locRes.rows.map((l) => ({
      ...l,
      domaenen_admin_passwort: l.domaenen_admin_passwort
        ? (wantsPasswords
            ? decryptIfAllowed(req, l.domaenen_admin_passwort, fieldAad("network_overview", "domaenen_admin_passwort", customerId))
            : MASK)
        : "",
    }));
    const providers = provRes.rows.map((p) => ({
      ...p,
      passwort: p.passwort
        ? (wantsPasswords
            ? decryptIfAllowed(req, p.passwort, fieldAad("access_credentials", "passwort", customerId))
            : MASK)
        : "",
    }));

    const expiring = [
      ...assetItems,
      ...licenseRows.map((l) => {
        const daysLeft = assets.daysUntil(l.ablaufdatum);
        return {
          typeName: "Lizenz",
          title: l.produkt || "(ohne Produkt)",
          field: "Ablaufdatum",
          date: l.ablaufdatum,
          word: assets.expiryWord(daysLeft),
        };
      }),
    ].sort((a, b) => String(a.date).localeCompare(String(b.date)));

    const html = notfallblattHtml({
      customer, locations, providers, racks: rackRes.rows, expiring, pinned: pinnedRes.rows,
      withPasswords: wantsPasswords, generatedAt: new Date().toLocaleString("de-DE"), actor,
      emergencyUrl: emergencyDeepLink(customer),
    });

    // Audit NACH dem erfolgreichen Zusammenbau, aber VOR dem Senden: ein Export, den niemand
    // gesehen hat, steht sonst trotzdem im Verlauf. Der Detailtext nennt nur, OB Passwörter dabei
    // waren — nie einen Wert.
    await logAudit(pool, {
      customerId, customerName: customer.name,
      entityType: "customer", entityName: customer.name, action: "exported",
      detail: via(req, wantsPasswords ? "Notfallblatt mit Passwörtern" : "Notfallblatt ohne Passwörter"),
      actor,
    });

    res.type("text/html; charset=utf-8").send(html);
  });

  // ===============================================================================================
  // §6.4 Off-/Onboarding-Checkliste
  // ===============================================================================================
  app.post("/api/it-users/:id/checklist", async (req, res) => {
    const userId = Number(req.params.id);

    // Validierung als eigener, ablehnender Schritt vor jedem Schreibvorgang.
    const kind = String((req.body && req.body.kind) || "");
    if (!Object.prototype.hasOwnProperty.call(CHECKLIST_KINDS, kind)) {
      return res.status(400).json({ error: "Unbekannte Art. Erlaubt: offboarding, onboarding." });
    }
    const spec = CHECKLIST_KINDS[kind];

    const userRes = await pool.query(
      `SELECT u.id, u.customer_id, u.benutzer, u.email, u.linked_general_device_id, c.name AS customer_name
         FROM it_users u JOIN customers c ON c.id = u.customer_id
        WHERE u.id = $1 AND c.deleted_at IS NULL`,
      [userId]
    );
    const user = userRes.rows[0];
    if (!user) return res.status(404).json({ error: "Benutzer nicht gefunden" });
    // u.passwort wird absichtlich nicht gelesen: in die Checkliste gehört nie ein Passwort.

    const userName = (user.benutzer || "").trim() || (user.email || "").trim() || `Benutzer ${user.id}`;
    // Einmal ermitteln: `today()` zweimal aufzurufen könnte über Mitternacht zwei verschiedene Daten
    // in Kopf und Titel desselben Dokuments schreiben.
    const date = today();
    const actor = currentUser(req);

    // Das direkt am Benutzer hinterlegte Gerät (linked_general_device_id, Textspalte seit 001) und
    // die Kanten aus `relations` sind zwei getrennte Quellen — beide gehören auf die Liste.
    const linkedId = /^\d+$/.test(String(user.linked_general_device_id || "")) ? Number(user.linked_general_device_id) : null;
    const linkedRes = linkedId
      ? await pool.query(`SELECT name FROM general_devices WHERE id = $1 AND customer_id = $2`, [linkedId, user.customer_id])
      : { rows: [] };

    const related = await assetsRoutes.relatedFor(pool, "it_user", user.id, user.customer_id);

    const namesOf = (types) => related.filter((r) => types.includes(r.type)).map((r) => r.name);
    const devices = [
      ...linkedRes.rows.map((d) => d.name || "(ohne Namen)"),
      ...namesOf(["general_device", "device"]),
    ].filter((name, i, all) => all.indexOf(name) === i);

    const body = checklistMarkdown({
      kind,
      user: { name: userName, email: user.email },
      date,
      actor,
      devices,
      credentials: namesOf(["credential"]),
      licenses: namesOf(["license"]),
      other: namesOf(["asset", "document"]),
    });

    const title = `${spec.titlePrefix} ${userName} ${date}`;

    const client = await pool.connect();
    let created;
    try {
      await client.query("BEGIN");
      created = await docs.createDocument(client, {
        customerId: user.customer_id,
        title,
        folder: CHECKLIST_FOLDER,
        tags: [spec.tag],
        bodyMd: body,
        actor,
        versionSummary: `Angelegt als ${spec.tag}-Checkliste`,
      });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    await logAudit(pool, {
      customerId: user.customer_id, customerName: user.customer_name,
      entityType: "document", entityName: created.title, action: "created",
      detail: via(req, `${spec.tag}-Checkliste für ${userName}`), actor,
    });

    res.status(201).json({ document_id: created.id, document: created });
  });

  // Für die interne Kunden-Summary (central-customers.js, Kachel „Doku-Reifegrad" im Cockpit des
  // Kundenstamms): derselbe Wert wie GET /api/customers/:id/completeness, ohne zweite
  // Faktensammlung daneben.
  return {
    completenessScore: async (customerId) => completeness.assess(await collectFacts(customerId)).score,
  };
}

module.exports = { register, escapeHtml, checklistMarkdown, CHECKLIST_KINDS, CHECKLIST_FOLDER };
