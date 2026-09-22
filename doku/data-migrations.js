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
// Zwei Unterschiede sind bewusst:
//   * Die Prüfsumme ist die des SCHRITTS (sha256 über den Quelltext seiner run-Funktion), nicht die
//     der Datei. Alle Schritte stehen in EINER Datei; deren Prüfsumme änderte sich mit jedem
//     künftigen Schritt, und der gespeicherte Wert sagte dann nichts mehr über den Schritt aus,
//     zu dem er in der Zeile steht. Je Schritt ist er dagegen vergleichbar — man SIEHT, ob ein
//     angewendeter Schritt nachträglich umgeschrieben wurde.
//   * Verglichen wird trotzdem nicht. Ein Abbruch beim Start würde eine Datenbank mit echten
//     Kundendaten unerreichbar machen, weil jemand einen Kommentar in einer längst gelaufenen
//     Funktion umformuliert hat — der Preis steht in keinem Verhältnis. Die
//     Unveränderlichkeitsregel gilt für die SQL-Dateien; hier ist die Version das Unveränderliche.
"use strict";

const crypto = require("crypto");
// freeSlug kommt aus documents.js (in Aufgabe 9 genau dafür dorthin gezogen): dieselbe
// Kollisionsregel wie beim Anlegen über die Oberfläche, eine Quelle statt zweier. Die Signatur
// passt unverändert — `db` ist alles mit query(), also auch der Transaktions-Client hier, und
// slugify() macht die Funktion selbst.
const { normalizeTitle, normalizeBody, freeSlug } = require("./documents");
// Nicht über deps: das ist ein reines Prädikat auf dem Sentinel, kein Krypto-Vorgang — und der
// Aufrufer soll es nicht austauschen können, sonst liefe ein fehlgeschlagener Entschlüsselungs-
// versuch unbemerkt als „Passwort" weiter.
const { isDecryptFailure } = require("./crypto-fields");

const DECRYPT_HINWEIS = "Passwort aus Provider-Migration nicht entschlüsselbar";

function stepChecksum(step) {
  return crypto.createHash("sha256").update(String(step.run)).digest("hex");
}

// Fehlt eine Legacy-Tabelle, ist der Schritt gegenstandslos (frische Installation, oder die
// spätere Migration hat sie schon abgeräumt). Das ist kein Fehler — aber auch nichts, was
// stillschweigend passieren sollte: wer im Log nach „warum ist nichts überführt worden" sucht,
// soll die Antwort dort finden. Der Name kommt aus dieser Datei, nie aus Daten.
async function tableExists(client, name, schritt) {
  const { rows } = await client.query(`SELECT to_regclass($1) IS NOT NULL AS da`, [name]);
  if (!rows[0].da) console.warn(`Datenschritt ${schritt}: Tabelle ${name} gibt es nicht — nichts zu überführen.`);
  return rows[0].da;
}

function anzahl(n, einzahl, mehrzahl) {
  return `${n} ${n === 1 ? einzahl : mehrzahl}`;
}

// --- Schritt 1: Provider werden Zugänge ---------------------------------------------------------

async function migrateProvidersToCredentials(client, deps) {
  if (!(await tableExists(client, "providers_legacy", "021_providers_data.js"))) return;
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
  if (!(await tableExists(client, "notes_legacy", "021_notes_data.js"))) return;

  // Die Schritte einer Notiz werden in SQL zu Markdown-Aufgabenzeilen zusammengezogen (string_agg
  // in position-Reihenfolge) — das ist genau die Form, die public/markdown.js als Checkbox-Liste
  // rendert. `id` als zweites Sortierkriterium, damit zwei Schritte mit derselben position eine
  // feste Reihenfolge haben statt einer zufälligen.
  //
  // AT TIME ZONE 'Europe/Berlin' vor jedem to_char: die Datumsangaben sind für Menschen in
  // Deutschland bestimmt. Ohne das entschiede die Zeitzone des Containers (UTC), und eine Notiz
  // von 23:30 Uhr trüge den Vortag im Titel — beim nächsten Start auf einer anders gestellten
  // Maschine ein anderes Datum als beim letzten.
  // Idempotent über documents.note_legacy_id (Migration 021), dasselbe Muster wie
  // provider_legacy_id beim Schritt davor: eine bereits überführte Notiz wird übersprungen. Ohne
  // diese Sperre hinge die Einmaligkeit allein am schema_migrations-Eintrag — ein von Hand
  // entfernter Eintrag legte jede Notiz ein zweites Mal an, und der automatisch durchnummerierte
  // Slug ließe das nicht einmal auffallen.
  const { rows } = await client.query(
    `SELECT n.id, n.customer_id, n.titel, n.inhalt, n.created_at, n.created_by, n.updated_at,
            to_char(n.created_at AT TIME ZONE 'Europe/Berlin', 'DD.MM.YYYY') AS created_datum,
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
                                 THEN ' am ' || to_char(st.done_at AT TIME ZONE 'Europe/Berlin', 'DD.MM.YYYY')
                                 ELSE '' END || ')_'
                       ELSE '' END,
                  E'\n' ORDER BY st.position, st.id) AS md
           FROM note_steps_legacy st
          WHERE st.note_id = n.id
       ) s ON TRUE
      WHERE NOT EXISTS (SELECT 1 FROM documents d WHERE d.note_legacy_id = n.id)
      ORDER BY n.customer_id, n.id`
  );

  const proKunde = new Map();
  for (const n of rows) {
    // Dieselben Normalisierungen wie beim Anlegen eines Dokuments über die Oberfläche
    // (documents.js): Titel auf eine Zeile und 200 Zeichen, Text auf LF-Zeilenenden und 200 kB.
    // Eine Notiz, die eine dieser Grenzen reißt, käme sonst als Dokument an, das sich beim ersten
    // Speichern stillschweigend ändert.
    const title = normalizeTitle(n.titel || "") || `Notiz vom ${n.created_datum}`;
    // trimEnd statt trim: führende Einrückung kann in Markdown bedeutungstragend sein.
    const inhalt = normalizeBody(n.inhalt || "").replace(/\s+$/, "");
    const body = normalizeBody([inhalt, n.steps_md].filter((t) => t && t.trim()).join("\n\n"));
    // Sieht die eigenen Einfügungen desselben Laufs (gleiche Transaktion): zwei gleichnamige
    // Notizen bekommen -2, -3 …
    const slug = await freeSlug(client, n.customer_id, title, null);

    await client.query(
      `INSERT INTO documents
         (customer_id, title, slug, body_md, folder, tags_json, version, created_by, updated_by, created_at, updated_at, note_legacy_id)
       VALUES ($1, $2, $3, $4, 'Notizen', '["Notiz"]'::jsonb, 1, $5, $5, $6, $7, $8)`,
      [n.customer_id, title, slug, body, n.created_by || "", n.created_at, n.updated_at, n.id]
    );

    const eintrag = proKunde.get(n.customer_id) || { name: n.customer_name, n: 0 };
    eintrag.n += 1;
    proKunde.set(n.customer_id, eintrag);
  }

  await auditProKunde(client, deps, proKunde, "021_notes_data",
    (n) => `Notizen in Dokumente überführt (${anzahl(n, "Dokument", "Dokumente")})`);
}

// Ein Verlaufseintrag je Kunde, nicht je Zeile: 181 Einträge „überführt" wären kein Verlauf mehr,
// sondern Rauschen. Der Eintrag enthält nur Anzahl und Kundenname — nie einen Feldwert.
async function auditProKunde(client, deps, proKunde, entityName, detail) {
  if (typeof deps.logAudit !== "function") {
    // Nicht stillschweigend: eine Datenänderung ohne Verlaufseintrag ist genau das, was der
    // Verlauf verhindern soll. Der Schritt läuft trotzdem durch — die Daten sind wichtiger als
    // ihre Buchung, und der fehlende Eintrag steht hier im Log.
    console.warn(`Datenschritt ${entityName}: kein logAudit übergeben — die Überführung steht nicht im Verlauf.`);
    return;
  }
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

// `steps` ist ausschließlich für Tests da (ein Schritt, der mitten in der Transaktion wirft, lässt
// sich sonst nicht nachstellen); die App ruft immer mit den echten STEPS auf.
async function runDataMigrations(pool, deps, steps = STEPS) {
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
  const applied = [];

  for (const step of steps) {
    if (angewendet.has(step.version)) continue;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await step.run(client, deps);
      await client.query(`INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)`, [step.version, stepChecksum(step)]);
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
