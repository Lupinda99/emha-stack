// Datenschritte zu den Schema-Migrationen (Runde 3, Spezifikation §4.2).
//
// WARUM ES DIE DATEI GIBT. Eine SQL-Migration kann alles — außer entschlüsseln. Die Passwortfelder
// in doku sind AES-GCM-Chiffrate, die per Additional Authenticated Data an TABELLE, Feldname und
// Kunde gebunden sind (fieldAad in crypto-fields.js). Ein `INSERT … SELECT passwort FROM providers`
// in die Tabelle access_credentials würde deshalb ein Chiffrat erzeugen, das niemand mehr
// entschlüsseln kann — der Prüfsummen-Abgleich von AES-GCM schlägt fehl, weil die AAD nicht mehr
// zum Fundort passt. Die Zeilen müssen also entschlüsselt und unter der neuen AAD neu
// verschlüsselt werden, und das geht nur in JS.
//
// Die Notizen-Überführung steht aus einem zweiten Grund hier: als Funktion ist sie gegen eine
// Wegwerf-Datenbank prüfbar (data-migrations.test.js), und der Slug entsteht mit derselben
// slugify() wie bei jedem anderen Dokument — eine SQL-Nachbildung derselben Regel wäre eine
// zweite Wahrheit, die beim nächsten Umbau auseinanderläuft.
//
// SEMANTIK. Gleiche Einmal-Semantik wie runMigrations() in server.js: Buchführung in
// schema_migrations, ein Schritt je Transaktion, Eintrag und Wirkung stehen oder fallen zusammen.
// Ein Unterschied ist bewusst: die Prüfsumme wird geschrieben, aber NICHT verglichen. Alle
// Schritte stehen in EINER Datei — sobald ein künftiger Schritt dazukommt, ändert sich deren
// Prüfsumme zwangsläufig, und ein Vergleich würde jeden Start mit einem Fehler beenden. Die
// Unveränderlichkeitsregel gilt für die SQL-Dateien; hier ist der Schritt selbst (seine Version)
// das Unveränderliche.
"use strict";

const fs = require("fs");
const crypto = require("crypto");
const { slugify } = require("./documents");
// Nicht über deps: das ist ein reines Prädikat auf dem Sentinel, kein Krypto-Vorgang — und der
// Aufrufer soll es nicht austauschen können, sonst liefe ein fehlgeschlagener Entschlüsselungs-
// versuch unbemerkt als „Passwort" weiter.
const { isDecryptFailure } = require("./crypto-fields");

const DECRYPT_HINWEIS = "Passwort aus Provider-Migration nicht entschlüsselbar";

function fileChecksum() {
  return crypto.createHash("sha256").update(fs.readFileSync(__filename)).digest("hex");
}

async function tableExists(client, name) {
  const { rows } = await client.query(`SELECT to_regclass($1) IS NOT NULL AS da`, [name]);
  return rows[0].da;
}

function anzahl(n, einzahl, mehrzahl) {
  return `${n} ${n === 1 ? einzahl : mehrzahl}`;
}

// --- Schritt 1: Provider werden Zugänge ---------------------------------------------------------

async function migrateProvidersToCredentials(client, deps) {
  if (!(await tableExists(client, "providers_legacy"))) return;
  const { encryptField, decryptField, fieldAad } = deps;

  // Idempotent über provider_legacy_id: eine bereits überführte Zeile wird übersprungen. Das
  // trägt auch den Fall, dass jemand den schema_migrations-Eintrag von Hand entfernt.
  const { rows } = await client.query(
    `SELECT p.id, p.customer_id, p.anbieter, p.benutzername, p.passwort, p.kundennummer,
            p.sonstiges, p.link, p.created_at, p.created_by, c.name AS customer_name
       FROM providers_legacy p
       JOIN customers c ON c.id = p.customer_id
      WHERE NOT EXISTS (SELECT 1 FROM access_credentials a WHERE a.provider_legacy_id = p.id)
      ORDER BY p.customer_id, p.id`
  );

  const proKunde = new Map();
  for (const p of rows) {
    let passwort = "";
    let bemerkung = p.sonstiges || "";
    if (p.passwort) {
      const klartext = decryptField(p.passwort, fieldAad("providers", "passwort", p.customer_id));
      if (isDecryptFailure(klartext)) {
        // Kein Abbruch: die Legacy-Tabelle behält das Chiffrat, und der Zugang ist mit allen
        // übrigen Feldern da. Ein abgebrochener Start wäre hier das schlechtere Ergebnis.
        bemerkung = [bemerkung, DECRYPT_HINWEIS].filter(Boolean).join(" · ");
      } else {
        passwort = encryptField(klartext, fieldAad("access_credentials", "passwort", p.customer_id));
      }
    }

    await client.query(
      `INSERT INTO access_credentials
         (customer_id, anwendung, portal, benutzer, passwort, bemerkung, kategorie, kundennummer,
          provider_legacy_id, created_at, created_by, last_rotated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'provider', $7, $8, $9, $10, $9)`,
      [p.customer_id, p.anbieter || "", p.link || "", p.benutzername || "", passwort, bemerkung,
       p.kundennummer || "", p.id, p.created_at, p.created_by || ""]
    );

    const eintrag = proKunde.get(p.customer_id) || { name: p.customer_name, n: 0 };
    eintrag.n += 1;
    proKunde.set(p.customer_id, eintrag);
  }

  await auditProKunde(client, deps, proKunde, "021_providers_data",
    (n) => `Provider in Zugänge überführt (${anzahl(n, "Datensatz", "Datensätze")})`);
}

// --- Schritt 2: Notizen werden Dokumente --------------------------------------------------------

async function migrateNotesToDocuments(client, deps) {
  if (!(await tableExists(client, "notes_legacy"))) return;

  // Die Schritte einer Notiz werden in SQL zu Markdown-Aufgabenzeilen zusammengezogen (string_agg
  // in position-Reihenfolge) — das ist genau die Form, die public/markdown.js als Checkbox-Liste
  // rendert. `id` als zweites Sortierkriterium, damit zwei Schritte mit derselben position eine
  // feste Reihenfolge haben statt einer zufälligen.
  const { rows } = await client.query(
    `SELECT n.id, n.customer_id, n.titel, n.inhalt, n.created_at, n.created_by, n.updated_at,
            to_char(n.created_at, 'DD.MM.YYYY') AS created_datum,
            c.name AS customer_name,
            COALESCE(s.md, '') AS steps_md
       FROM notes_legacy n
       JOIN customers c ON c.id = n.customer_id
       LEFT JOIN LATERAL (
         SELECT string_agg(
                  CASE WHEN st.done THEN '- [x] ' ELSE '- [ ] ' END || st.text ||
                  CASE WHEN st.done AND st.done_by <> ''
                       THEN ' _(erledigt von ' || st.done_by ||
                            CASE WHEN st.done_at IS NOT NULL
                                 THEN ' am ' || to_char(st.done_at, 'DD.MM.YYYY') ELSE '' END || ')_'
                       ELSE '' END,
                  E'\n' ORDER BY st.position, st.id) AS md
           FROM note_steps_legacy st
          WHERE st.note_id = n.id
       ) s ON TRUE
      ORDER BY n.customer_id, n.id`
  );

  const proKunde = new Map();
  for (const n of rows) {
    const title = (n.titel || "").trim() || `Notiz vom ${n.created_datum}`;
    // trimEnd statt trim: führende Einrückung kann in Markdown bedeutungstragend sein.
    const inhalt = (n.inhalt || "").replace(/\s+$/, "");
    const body = [inhalt, n.steps_md].filter((t) => t && t.trim()).join("\n\n");
    const slug = await freierSlug(client, n.customer_id, slugify(title));

    await client.query(
      `INSERT INTO documents
         (customer_id, title, slug, body_md, folder, tags_json, version, created_by, updated_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'Notizen', '["Notiz"]'::jsonb, 1, $5, $5, $6, $7)`,
      [n.customer_id, title, slug, body, n.created_by || "", n.created_at, n.updated_at]
    );

    const eintrag = proKunde.get(n.customer_id) || { name: n.customer_name, n: 0 };
    eintrag.n += 1;
    proKunde.set(n.customer_id, eintrag);
  }

  await auditProKunde(client, deps, proKunde, "021_notes_data",
    (n) => `Notizen in Dokumente überführt (${anzahl(n, "Dokument", "Dokumente")})`);
}

// Der Unique-Index auf (customer_id, slug) gilt nur für nicht gelöschte Dokumente — die Suche
// muss genauso filtern, sonst würde ein längst gelöschtes Dokument einen Namen blockieren.
// Die Schleife sieht die eigenen Einfügungen desselben Laufs (gleiche Transaktion), zwei
// gleichnamige Notizen bekommen also -2, -3 …
async function freierSlug(client, customerId, basis) {
  let kandidat = basis;
  for (let i = 2; ; i++) {
    const { rows } = await client.query(
      `SELECT 1 FROM documents WHERE customer_id = $1 AND slug = $2 AND deleted_at IS NULL`,
      [customerId, kandidat]
    );
    if (rows.length === 0) return kandidat;
    kandidat = `${basis}-${i}`;
  }
}

// Ein Verlaufseintrag je Kunde, nicht je Zeile: 181 Einträge „überführt" wären kein Verlauf mehr,
// sondern Rauschen. Der Eintrag enthält nur Anzahl und Kundenname — nie einen Feldwert.
async function auditProKunde(client, deps, proKunde, entityName, detail) {
  if (typeof deps.logAudit !== "function") return;
  for (const [customerId, { name, n }] of proKunde) {
    await deps.logAudit(client, {
      customerId,
      customerName: name,
      entityType: "migration",
      entityName,
      action: "migrated",
      detail: detail(n),
      actor: "system",
    });
  }
}

// --- Ablauf --------------------------------------------------------------------------------------

const STEPS = [
  { version: "021_providers_data.js", run: migrateProvidersToCredentials },
  { version: "021_notes_data.js", run: migrateNotesToDocuments },
];

async function runDataMigrations(pool, deps) {
  // Normalerweise hat runMigrations() die Tabelle längst angelegt; für den Test (der die
  // Migrationen direkt einspielt) und für jeden künftigen Aufrufer steht es trotzdem hier.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      checksum   TEXT NOT NULL DEFAULT '',
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  const { rows } = await pool.query(`SELECT version FROM schema_migrations`);
  const angewendet = new Set(rows.map((r) => r.version));
  const checksum = fileChecksum();
  const applied = [];

  for (const step of STEPS) {
    if (angewendet.has(step.version)) continue;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await step.run(client, deps);
      await client.query(`INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)`, [step.version, checksum]);
      await client.query("COMMIT");
      applied.push(step.version);
      console.log(`Datenschritt angewendet: ${step.version}`);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error(`Datenschritt ${step.version} fehlgeschlagen: ${err.message}`);
    } finally {
      client.release();
    }
  }

  return { applied };
}

module.exports = {
  runDataMigrations,
  migrateProvidersToCredentials,
  migrateNotesToDocuments,
  STEPS,
};
