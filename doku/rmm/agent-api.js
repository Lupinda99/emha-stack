// Agent-API — der einzige Pfad in emha.app, der nicht durch Authentik geht.
//
// Ein Collector kann sich nicht per SSO anmelden. Deshalb hängt hier alles an einem Bearer-Token,
// und deshalb ist dieses Modul bewusst vom übrigen doku-Code getrennt: die Sicherheitsgrenze soll
// auch im Quelltext eine Grenze sein und nicht zwischen 4000 Zeilen Doku-Logik verschwinden.
//
// Die Regeln, die hier NIE gebrochen werden dürfen (Masterplan Kap. 155):
//
//   1. Kunde und Standort kommen IMMER aus dem authentifizierten Token, nie aus dem Body.
//      Ein Agent kann seine eigene Zugehörigkeit nicht behaupten (155.3).
//   2. Inventar landet in rmm_inventory_uploads; aus ihm entstehen VORSCHLÄGE in
//      rmm_sync_suggestions (Kap. 55). In general_devices schreibt dieses Modul nur dann, wenn
//      ein Mensch vorher für genau dieses Feld "künftig automatisch übernehmen" gesagt hat
//      (rmm_sync_field_rules, Kap. 54) — und auch dann nur Felder aus IMPORT_FIELDS, nie
//      Passwörter. it_users und network_overview bleiben unberührt; die ändert ein Mensch.
//   3. Gespeichert werden ausschließlich Hashes. Ein Token im Klartext existiert genau einmal:
//      im Moment seiner Erzeugung, auf dem Bildschirm dessen, der ihn erzeugt hat.
//   4. Der Enrollment-Token ist nicht die Agent-Identität (Kap. 49). Er taugt nur dazu, ein
//      eigenes Credential zu bekommen.
//
// Befehle (seit C3, 2026-09-16): Es gibt eine Warteschlange, aber der Agent holt sich Befehle nur
// ab — der Server erreicht ihn nie aktiv. Was ein gestohlenes Credential damit kann: Befehle
// ABHOLEN, die ein berechtigter Techniker für genau diesen Agenten angelegt hat, und Ergebnisse
// dafür melden. Es kann keine Befehle anlegen (das ist SSO + Recht rmm.command.*), und der Katalog
// in command-state.js enthält nichts, womit sich ein Gerät fernsteuern ließe.

const nodeCrypto = require("crypto");
// Direkt geladen statt über register() hereingereicht: beide Module sind reine Nachbarn ohne
// eigenen Zustand, und der Notaus (AP-2) soll nicht davon abhängen, dass jemand in server.js eine
// Zeile ergänzt hat. Eine vergessene Abhängigkeit wäre hier ein stiller Ausfall der Sicherung.
// (Die Feature Flags des Notaus liest seit P1-2 lib/command-guard.js, weiter unten geladen.)
const policies = require("./policies");
const policyStore = require("./policy-store");
const commandBus = require("../lib/command-bus");
const commandQueue = require("./command-queue");
const jobEngine = require("./job-engine");
const patchEngine = require("./patch-engine");
const agentReleases = require("./agent-releases");
const remoteRoutes = require("./remote-routes");
const networkRoutes = require("../network-routes");
const agentExtras = require("./agent-extras");
const { appName } = require("@emha/stack-core/app-names");
// Tiefen-Audit A8: Wiederanlauf nach Restore (P1-7) und Uhrzeit-Abweichung (P1-5).
const agentRecovery = require("../lib/agent-recovery");
const clockSkew = require("../lib/clock-skew");
// Tiefen-Audit A8: Freigabe-Quarantäne und Grenzen der Registrierung (P0-5), Notaus in Stufen (P1-2).
const enrollGuard = require("../lib/enroll-guard");
const commandGuard = require("../lib/command-guard");
// Agent 2.7: Abbruch laufender Befehle und Deinstallation per Befehl.
const agentLifecycle = require("./agent-lifecycle");
// Paket P2 timeline (Migration 072): Geräte-Ereignisse aus Inventar, Messwerten, Herzschlag, Registrierung.
const deviceEvents = require("../lib/device-events");
// Inventar-Tiefe ab Agent 2.9 (Migration 080): Block hardware prüfen und je Agent speichern.
const hardwareInventory = require("../lib/hardware-inventory");
const hardwareStore = require("../lib/hardware-store");
// Signierte Befehle (Paket H2): Vertrauensliste, Versionsmatrix, Ergebnisfeld signature.
const signing = require("../lib/signing");
const signatureVerify = require("../lib/webauthn-verify");

const TOKEN_PREFIX = "emha_";
// Seit Agent 2.6 fahren Proben, Festplattenzustand, VMs und SNMP-Ergebnisse (Switch mit 128 Ports)
// mit — deshalb 256 KB statt 64 KB.
const MAX_METRICS_BYTES = 256 * 1024;
const MAX_INVENTORY_BYTES = 8 * 1024 * 1024;

// Pro Credential und Minute. Bei einem Takt von fünf Minuten ist das großzügig genug für
// Wiederholungsversuche nach einem Netzwerkfehler und eng genug, dass ein gestohlenes Credential
// die Datenbank nicht vollschreiben kann.
//
// 120 statt 30 seit den Hintergrund-Werkzeugen (2026-09-23): ein Techniker, der in der
// Geräteansicht Dienste, Prozesse und Ereignisse durchklickt, erzeugt je Klick einen Abruf und
// eine Ergebnismeldung. 30 hätte dort nach einer halben Minute Arbeit 429 geliefert. Der Schutz
// bleibt in derselben Größenordnung: zwei Anfragen pro Sekunde füllen keine Datenbank.
const RATE_LIMIT_PER_MINUTE = 120;

// Grenzen je Endpunkt (Tiefe-Audit A8, P0-1, Bug 5): der Minutenzähler oben erlaubte einem
// einzelnen Agenten 120 Inventare à 8 MB pro Minute — die Platte wäre in Stunden voll gewesen.
// Ein Agent schickt Inventar einmal am Tag und Messwerte alle fünf Minuten (Richtlinie,
// serverseitig mindestens 300 s); die Grenzen lassen Platz für Wiederholungen und Abrufe von Hand
// („Inventar jetzt"), mehr nicht.
//
// Messwerte getrennt nach aktuell und nachgereicht: Ein Agent, der offline war (oder doku war
// weg), reicht seine Warteschlange Schlag auf Schlag nach — bis ~50 h im 5-Minuten-Takt, also
// etwa 600 Pakete. Der heutige Agent (2.6) VERWIRFT ein Paket aus der Warteschlange bei jeder
// 4xx-Antwort, ein 429 hieße also Datenverlust. Deshalb:
//   - eigener Minutenzähler für Messwerte (METRICS_PER_MINUTE), nicht der gemeinsame 120/min, damit
//     das Nachreichen weder abgewürgt wird noch Heartbeat und Befehlsabruf verdrängt;
//   - aktuelle Pakete (korrigierte Sammelzeit jünger als BACKLOG_AFTER_MS): höchstens
//     METRICS_PER_COLLECTED_HOUR je Sammelstunde — der serverseitige Mindesttakt;
//   - nachgereichte Pakete: eigenes, großzügiges Budget je Stunde (METRICS_BACKLOG_PER_HOUR).
// Agent 2.7 (gebaut, Rollout nach Code-Signing) beachtet Retry-After im Postausgang und verwirft nur
// noch bei echten Validierungsfehlern — die Budgets bleiben für die ausgerollten 2.6-Agenten nötig.
const ENDPOINT_LIMITS = {
  inventory: [{ window: "h", ms: 3600000, max: 6 }, { window: "d", ms: 86400000, max: 24 }],
};
const METRICS_PER_MINUTE = 900;
const METRICS_PER_COLLECTED_HOUR = 30;
const METRICS_BACKLOG_PER_HOUR = 2000;
const BACKLOG_AFTER_MS = 15 * 60 * 1000;
// Abgewiesene Anfragen landen im Protokoll und im Audit — aber je Agent, Endpunkt und Grund
// höchstens einmal pro Stunde, sonst wäre die Abwehr einer Flut selbst eine Flut.
const REJECT_LOG_EVERY_MS = 3600000;

// Long-Poll (Kap. 101): so lange darf GET /commands auf einen neuen Befehl warten. Unter den
// 60 s, nach denen Proxys und der HttpClient des Agenten eine stille Verbindung aufgeben.
const LONG_POLL_MAX_SECONDS = 25;

// Befund 10: der Zähler für /enroll hängt am Tokenhash — jeder GERATENE Token bekommt damit
// seinen eigenen Eimer und wird nie begrenzt. Der Pfad ist ohne SSO aus dem Internet
// erreichbar und Caddy hat kein Rate-Limit davor. Ein zweiter, herkunftsbasierter Eimer
// schliesst das, ohne den Grund für den Tokeneimer aufzugeben: hinter einem Kunden-NAT
// kommen alle Geräte eines Standorts von derselben Adresse, deshalb ist diese Grenze
// grossügig — sie soll ein Durchprobieren stoppen, nicht einen Rollout.
// Tiefen-Audit A8, P0-5 (Szenario 5): je Token 600, je Quelle 300 pro Minute (lib/enroll-guard.js)
// — mit 120/120 bekam ein Rollout über GPO um 8 Uhr hinter einem NAT 429, und Agenten bis 2.6
// registrieren danach nie nach.
const ENROLL_LIMIT_PER_SOURCE_PER_MINUTE = enrollGuard.ENROLL_LIMIT_PER_SOURCE_PER_MINUTE;

// Befund 4: ab wann eine Identität als "lebt gerade" gilt und eine Wiederanmeldung darauf
// bestaetigt werden muss. 24 Stunden sind der Kompromiss: ein Rechner, der seit gestern nichts
// mehr gemeldet hat, ist neu aufgesetzt oder abgebaut worden — dann soll eine Neuinstallation
// ohne Rückfrage durchlaufen. Ein Rechner, der vor zehn Minuten noch Messwerte geschickt hat,
// läuft; dass sich "derselbe" Rechner parallel neu anmeldet, ist dann begründungsbedürftig.
const REENROLL_GRACE_MS = 24 * 60 * 60 * 1000;

// --- Credential-Rotation (Sicherheitsbericht 1.4, AP-6, Migration 018) ------------------------
//
// Nach wie vielen Tagen der Server von sich aus ein neues Credential anbietet. 30 Tage ist der
// Kompromiss zwischen „ein abgeflossenes Credential verfällt von selbst" und „ein Notebook, das
// alle paar Wochen einmal an ist, verpasst keine Rotation" (es bekäme sie beim nächsten
// Heartbeat, und bis dahin gilt sein altes weiter).
const CREDENTIAL_MAX_AGE_DAYS = 30;
// Wie lange das alte Credential nach der Rotation noch gilt. Die Heartbeat-Antwort mit dem neuen
// Credential kann verloren gehen; ein laufender Befehl kann sein Ergebnis noch mit dem alten
// melden. 48 Stunden decken beides mit Abstand ab.
const CREDENTIAL_OVERLAP_HOURS = 48;
// Kommt ein Rotationsangebot nicht an, wird es wiederholt (Befund A2, Review 1) — aber nicht im
// Minutentakt. Ein Agent, der sein Credential dauerhaft nicht speichern kann (Platte voll, Datei
// gesperrt), erzeugte sonst bei jedem Heartbeat eine Zeile und einen Audit-Eintrag: 1440 am Tag,
// für immer, in einer Tabelle, die nie aufgeräumt wird.
const CREDENTIAL_ROTATE_RETRY_MINUTES = 10;
// … und nicht unbegrenzt oft (Befund D5, Review 2). Die Wiederholung rettet den Regelfall „Antwort
// einmal verloren". Für den Dauerfehler — Platte voll, Datei gesperrt, DPAPI kaputt — hatte sie
// keinen Ausstieg: alle zehn Minuten eine neue Credential- und Audit-Zeile (144 am Tag, für immer),
// und weil die Frist des vorgelegten Credentials dabei jedes Mal neu begann, galt
// CREDENTIAL_MAX_AGE_DAYS faktisch nicht mehr. Fünf Versuche in 24 Stunden decken jede
// Netzstörung ab; danach hat der Rechner ein Problem, das kein Rotationsversuch löst.
const CREDENTIAL_RETRY_MAX_PER_DAY = 5;

function sha256(value) {
  return nodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function isEnrollmentToken(token) {
  return typeof token === "string" && token.startsWith(TOKEN_PREFIX);
}

function newToken() {
  // 32 Byte aus dem Systemzufall, base64url — 256 Bit Entropie. Der Präfix macht einen
  // versehentlich in ein Ticket kopierten Token als solchen erkennbar.
  return TOKEN_PREFIX + nodeCrypto.randomBytes(32).toString("base64url");
}

function bearerOf(req) {
  const header = req.get("authorization") || "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : "";
}

// Der Zähler selbst liegt seit D5 in rate-limit.js (geteilt mit den Nutzer-Endpunkten).
const rateLimit = require("../rate-limit");
function rateLimited(key) {
  return rateLimit.limited(`agent:${key}`, RATE_LIMIT_PER_MINUTE);
}

// Befund 8: die Elemente von disks landeten ungeprüft im JSONB, und der Aufräumjob castet
// daraus hart (d->>'freeGb')::real. Ein Agent, der disks: [{"drive":"C:","freeGb":"pwn"}]
// sendet, brachte damit AGGREGATE_HOURLY zum Werfen — und weil das die ERSTE Anweisung des
// Jobs ist, liefen danach auch die sechs Löschanweisungen und purgeDeletedCustomers() nie
// mehr. Ein einzelner Agent konnte die Aufbewahrung also dauerhaft lahmlegen.
//
// Deshalb hier normalisieren, an der Stelle, an der die Daten hereinkommen: drive wird
// Text, freeGb/totalGb werden Zahl oder NULL. Ein Zahlwert als Zeichenkette ("120.5") wird
// noch umgewandelt — das ist ein plausibler älterer Collector und kein Angriff; alles
// andere wird NULL statt in die Datenbank zu wandern.
function diskNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}
function normalizeDisks(value) {
  if (!Array.isArray(value)) return [];
  return value
    // Fest begrenzt: ein Server mit 60 Laufwerken soll die Zeile nicht sprengen.
    .slice(0, 16)
    .filter((d) => d && typeof d === "object" && !Array.isArray(d))
    .map((d) => ({
      drive: String(d.drive ?? "").slice(0, 20),
      freeGb: diskNumber(d.freeGb),
      totalGb: diskNumber(d.totalGb),
    }));
}

// Überwachte Dienste/Prozesse aus den Messwerten (Migration 023). Wie bei den Laufwerken: an der
// Eingangstür auf eine feste Form bringen — Namen gekürzt, Zustand Text bzw. Wahrheitswert,
// höchstens 50 je Art. Alles andere wird NULL.
function normalizeWatch(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const pick = (obj, fn) => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
    const out = {};
    for (const [k, v] of Object.entries(obj).slice(0, 50)) {
      const val = fn(v);
      if (val !== undefined) out[String(k).slice(0, 100)] = val;
    }
    return out;
  };
  return JSON.stringify({
    services: pick(value.services, (v) => (typeof v === "string" ? v.slice(0, 20) : undefined)),
    processes: pick(value.processes, (v) => (typeof v === "boolean" ? v : undefined)),
    probes: agentExtras.normalizeProbes(value.probes),
  });
}

// Audit 2026-09-23: collectedAt ging als beliebiger Text an ::timestamptz — "kaputt" wurde ein 500
// aus Postgres, ein Datum in der Zukunft stand vor jedem echten Messwert. Unbrauchbares wird NULL,
// und die Datenbank nimmt dann now().
function collectedAtOrNull(value) {
  if (typeof value !== "string" || value.length > 40) return null;
  const t = Date.parse(value);
  if (!Number.isFinite(t) || t > Date.now() + 5 * 60 * 1000) return null;
  return new Date(t).toISOString();
}

// Aufräumen vor jedem Befehlsabruf (Kap. 128, AP-4) — zwei Anweisungen statt einer mit OR.
// Tiefe-Audit A8, Bug 1: die eine Anweisung war ein Seq Scan über rmm_commands (Wegwerf-DB mit
// 864.000 Befehlen: 0,5–1 s je Abruf; bei 3.000 Agenten kommen 120 Abrufe pro Sekunde). Beide
// laufen jetzt über den partiellen Index idx_commands_open (Migration 040), der nur offene Befehle
// enthält; getrennt bleibt der Plan auch dann stabil, wenn der Planer das OR nicht auflöst.
// Abgelaufen heißt: läuft nie mehr — die geheimen Parameter braucht niemand mehr (Kap. 88).
const POLL_EXPIRE_SQL = [
  `UPDATE rmm_commands SET status = 'expired', finished_at = now(), secret_params = ''
    WHERE agent_id = $1 AND status IN ('queued', 'delivered') AND expires_at < now()`,
  // Der running-Zombie. Mit Karenz, siehe command-state.js.
  `UPDATE rmm_commands SET status = 'expired', finished_at = now(), secret_params = ''
    WHERE agent_id = $1 AND status = 'running'
      AND GREATEST(expires_at, CASE WHEN run_limit_seconds > 0
                                    THEN COALESCE(delivered_at, created_at) + (run_limit_seconds || ' seconds')::interval
                                    ELSE expires_at END)
          + ($2 || ' minutes')::interval < now()`,
];
// Kennwörter lokaler Konten (command-state.js secretsOnce) gleich nach der Zustellung verwerfen.
const DISCARD_SECRETS_SQL = `UPDATE rmm_commands SET secret_params = '' WHERE id = ANY($1::uuid[]) AND secret_params <> ''`;

// Prüfskripte des Check-Laufs (source 'check') laufen je Gerät alle 15 Minuten — 288.000 Ergebnisse
// am Tag bei 3.000 Geräten, jedes bisher mit eigener Audit-Zeile (Tiefe-Audit A8, Bug 22). Ins
// Audit kommt ein Ergebnis nur noch, wenn sich der Status gegenüber dem vorigen Lauf desselben
// Skripts auf demselben Agenten geändert hat (und beim ersten Lauf). Der Verlauf selbst steht
// weiter vollständig in rmm_commands.
// Lesende Befehle aus festen Takten (Patch-Suche, Softwarebestand): dasselbe Prinzip. Jobs und
// Befehle von Hand bleiben ausgenommen — die hat ein Mensch angestoßen.
const AUTO_READ_SOURCES = new Set(["patch", "inventory"]);
async function checkResultChanged(pool, cur, next) {
  const { rows } = await pool.query(
    `SELECT status FROM rmm_commands
      WHERE agent_id = $1 AND source = $5 AND id <> $2
        AND script_version_id IS NOT DISTINCT FROM $3 AND type = $4
        AND status IN ('success', 'failed', 'warning', 'expired')
      ORDER BY created_at DESC LIMIT 1`,
    [cur.agent_id, cur.id, cur.script_version_id, cur.type, cur.source]
  );
  return rows.length === 0 ? { changed: true, prev: null } : { changed: rows[0].status !== next, prev: rows[0].status };
}

// Modulweit, damit rmm-routes.js ihn nach einer Check-Änderung leeren kann (invalidateWatchCache).
const watchCache = new Map();
function invalidateWatchCache() { watchCache.clear(); }

function normIdentity(value) {
  return String(value ?? "")
    .trim()
    .replace(/^\{|\}$/g, "")
    .toUpperCase();
}

// onInventory(agent): nach jedem Inventar und jeder Programmliste (Grundschutz-Abgleich für dieses Gerät,
// lib/compliance-store.js) — läuft im Hintergrund, Fehler erreichen nie den Agenten.
function register(app, { pool, express, deviceMatch, logAudit, syncSuggestions, commandState, metrics, agentFileInfo, onAgentLocked = null, onInventory = null }) {
  const afterInventory = (agent) => {
    if (!onInventory) return;
    try {
      onInventory(agent);
    } catch (err) {
      console.error("Grundschutz (nach Inventar):", err.message);
    }
  };
  // SHA-256 der bereitliegenden MSI, nach mtime gecacht — der Heartbeat kommt 3000-mal pro Minute.
  const nodeFs = require("fs");
  let msiDigest = { mtime: 0, sha256: "", size: 0 };
  function currentMsi() {
    const info = agentFileInfo ? agentFileInfo("msi") : null;
    if (!info) return null;
    const mtime = Number(info.mtime);
    if (msiDigest.mtime !== mtime) {
      msiDigest = { mtime, size: info.size, sha256: nodeCrypto.createHash("sha256").update(nodeFs.readFileSync(info.full)).digest("hex") };
    }
    return { size: msiDigest.size, sha256: msiDigest.sha256 };
  }
  // Eigener Body-Parser mit eigenen Grenzen. Der globale Parser von doku ist für Formulare
  // ausgelegt; ein Inventar eines Domain Controllers mit tausend Benutzern ist um Größenordnungen
  // größer, ein Messwertpaket um Größenordnungen kleiner. Beides pauschal zu erlauben hieße,
  // ausgerechnet auf dem ungeschützten Pfad die schwächste Grenze zu setzen.
  const metricsBody = express.json({ limit: MAX_METRICS_BYTES });
  const inventoryBody = express.json({ limit: MAX_INVENTORY_BYTES });

  // --- Authentifizierung -------------------------------------------------------------------

  // Registrierung: ein gültiges Enrollment-Profil, mehr nicht. Danach ist der Token für dieses
  // Gerät erledigt.
  async function profileFromToken(token) {
    if (!token || !token.startsWith(TOKEN_PREFIX)) return null;
    const { rows } = await pool.query(
      `SELECT p.* FROM rmm_enrollment_profiles p JOIN customers c ON c.id = p.customer_id AND c.deleted_at IS NULL
        WHERE p.token_hash = $1`,
      [sha256(token)]
    );
    const profile = rows[0];
    if (!profile) return null;
    if (!profile.enabled || profile.revoked_at) return null;
    // Paket H1: ohne Ablaufdatum keine Registrierung (Migration 068 trägt es überall nach und
    // verbietet NULL; das hier ist die dritte Stelle derselben Regel, falls je eine Zeile ohne kommt).
    if (!profile.expires_at || new Date(profile.expires_at) < new Date()) return null;
    if (profile.max_uses !== null && profile.use_count >= profile.max_uses) return null;
    return profile;
  }

  // Alles nach der Registrierung: das geräteeigene Credential. customer_deleted_at reist mit
  // (statt eines eigenen JOIN customers ... deleted_at IS NULL in der WHERE), damit requireAgent
  // unten zwischen "Credential ungültig" (401) und "Kunde gelöscht" (410) unterscheiden kann —
  // ein Agent, dessen Kunde im Papierkorb liegt, soll eine andere Meldung bekommen als einer mit
  // falschem Token, sonst weiß der Collector im Log nie, was wirklich los ist.
  //
  // Seit Migration 018 steht die Wahrheit in rmm_agent_credentials: je Agent genau eine Zeile mit
  // valid_until IS NULL (das aktuelle Credential) und während der Überlappung zusätzlich die
  // vorige mit einem Datum in der Zukunft. Der RÜCKFALL auf rmm_agents.credential_hash bleibt,
  // weil server.js die Spalte weiterhin schreibt (Freigabe einer Wiederanmeldung,
  // POST /api/agent-reenrollments/:id/decide) — dieser Pfad liegt außerhalb dieser Runde, und ein
  // Agent, der nach einer Freigabe nicht mehr hereinkäme, wäre ein Ausfall beim Kunden.
  async function agentFromToken(token) {
    if (!token || !token.startsWith(TOKEN_PREFIX)) return null;
    const hash = sha256(token);
    const { rows } = await pool.query(
      `SELECT a.*, c.deleted_at AS customer_deleted_at,
              cr.id AS credential_id, cr.valid_from AS credential_valid_from,
              cr.valid_until AS credential_valid_until
         FROM rmm_agent_credentials cr
         JOIN rmm_agents a ON a.id = cr.agent_id
         JOIN customers c ON c.id = a.customer_id
        WHERE cr.credential_hash = $1 AND (cr.valid_until IS NULL OR cr.valid_until > now())
        LIMIT 1`,
      [hash]
    );
    let agent = rows[0];
    if (!agent) {
      const legacy = await pool.query(
        `SELECT a.*, c.deleted_at AS customer_deleted_at,
                NULL::integer AS credential_id, a.enrolled_at AS credential_valid_from,
                NULL::timestamptz AS credential_valid_until
           FROM rmm_agents a JOIN customers c ON c.id = a.customer_id
          WHERE a.credential_hash = $1`,
        [hash]
      );
      agent = legacy.rows[0];
      // Einmal nachtragen, was fehlt. Danach läuft dieser Agent über den regulären Weg, und die
      // Rotation rechnet ab jetzt auf einer Zeile statt auf einer Vermutung.
      //
      // Ohne Überlappung, und das ist wichtig: dieser Zweig bedeutet, dass jemand ANDERS die
      // Spalte gesetzt hat — in der Praxis die Freigabe einer Wiederanmeldung in server.js. Dabei
      // wird ein Zugang ersetzt, nicht abgelöst. Bliebe die alte Zeile unbefristet gültig, käme
      // der bisherige Inhaber weiterhin herein; genau das soll eine Freigabe beenden.
      if (agent) {
        await recordCredential(pool, agent.id, hash, "nachgetragen", { overlapHours: 0 }).catch(() => {});
      }
    }
    if (!agent) return null;
    // quarantined darf weiterhin melden (Kap. 116) — alles andere nicht. Bewusst eine
    // Positivliste: ein künftiger neuer Status soll standardmäßig NICHT gelten dürfen.
    if (agent.status !== "active" && agent.status !== "quarantined") return null;
    agent.presented_hash = hash;
    return agent;
  }

  // Ein frisch vergebenes Credential bekommt seine Zeile; das bisherige aktuelle wird sofort
  // ungültig (Wiederanmeldung = Übernahme, kein Überlappungsfall) oder läuft aus (Rotation).
  //
  // Reihenfolge ist Pflicht, nicht Geschmack: Migration 018 hat einen partiellen eindeutigen Index
  // auf (agent_id) WHERE valid_until IS NULL — höchstens EIN unbefristet gültiges Credential je
  // Agent. Erst einfügen und dann das alte befristen, hieße für einen Augenblick zwei davon, und
  // die Anweisung scheiterte. Also: altes befristen, neues einfügen, dann die Verkettung
  // nachtragen.
  async function recordCredential(db, agentId, hash, reason, { overlapHours = 0 } = {}) {
    const prev = await db.query(
      `UPDATE rmm_agent_credentials SET valid_until = now() + ($2 || ' hours')::interval
        WHERE agent_id = $1 AND valid_until IS NULL RETURNING id`,
      [agentId, String(overlapHours)]
    );
    const { rows } = await db.query(
      `INSERT INTO rmm_agent_credentials (agent_id, credential_hash, reason)
       VALUES ($1, $2, $3) RETURNING id`,
      [agentId, hash, reason]
    );
    const newId = rows[0].id;
    if (prev.rowCount > 0) {
      await db.query(`UPDATE rmm_agent_credentials SET replaced_by = $2 WHERE id = ANY($1::int[])`,
        [prev.rows.map((r) => r.id), newId]);
    }
    return newId;
  }

  // Rotation: neues Credential vergeben, das vorgelegte für die Überlappung stehen lassen, alles
  // andere sofort entwerten. Vollständig in EINER Transaktion (Befund A2, Review 1) — vorher
  // liefen Insert und `UPDATE rmm_agents SET credential_hash` getrennt, und ein Fehlschlag
  // dazwischen ließ eine serverseitig halb vollzogene Rotation zurück, während die Antwort
  // `rotate: null` trug.
  //
  // Das vorgelegte Credential bekommt IMMER neue 48 Stunden, auch wenn es schon in einem
  // Überlappungsfenster lief: solange sich ein Agent meldet, darf er nicht an einer Uhr sterben,
  // die er nicht beeinflussen kann.
  async function rotateCredential(agent, reason) {
    const fresh = newToken();
    const hash = sha256(fresh);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE rmm_agent_credentials
            SET valid_until = CASE WHEN id = $2 THEN now() + ($3 || ' hours')::interval ELSE now() END
          WHERE agent_id = $1 AND (valid_until IS NULL OR valid_until > now())`,
        [agent.id, agent.credential_id, String(CREDENTIAL_OVERLAP_HOURS)]
      );
      // Nach dem UPDATE trägt keine Zeile mehr valid_until IS NULL — erst dadurch verträgt sich
      // der Insert mit dem partiellen eindeutigen Index aus Migration 018.
      //
      // reason unterscheidet 'rotate' (planmäßig) von 'nachgereicht': nur Letztere werden für die
      // Obergrenze gezählt, und im Verlauf eines Agenten sieht man dadurch sofort, ob er seine
      // Credentials je übernommen hat.
      const { rows } = await client.query(
        `INSERT INTO rmm_agent_credentials (agent_id, credential_hash, reason)
         VALUES ($1, $2, $3) RETURNING id`,
        [agent.id, hash, reason]
      );
      await client.query(`UPDATE rmm_agent_credentials SET replaced_by = $2 WHERE id = $1`, [agent.credential_id, rows[0].id]);
      await client.query(`UPDATE rmm_agents SET credential_hash = $2 WHERE id = $1`, [agent.id, hash]);
      await client.query("COMMIT");
      return fresh;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // --- Notaus (Sicherheitsbericht 1.18, AP-2) ------------------------------------------------
  //
  // Ausgewertet im AUSLIEFERPFAD, nicht beim Anlegen: ein Befehl, der vor dem Umlegen des
  // Schalters angelegt wurde, darf danach nicht mehr zugestellt werden. Genau das war die Lücke —
  // server.js prüft das Flag beim Anlegen, und die Warteschlange lief davon unbeeindruckt weiter.
  // Seit P1-2 in Stufen und mit Ausnahmen für das Beenden von Prozessen: lib/command-guard.js
  // (haltState, deliverableSql), benutzt im Heartbeat und in GET /commands.

  // Überwachungsliste je Kunde, 60 s gecacht — der Heartbeat kommt 3000-mal pro Minute, die
  // Checks ändern sich selten. Geleert von rmm-routes.js, sobald sich ein Check ändert.
  async function watchListFor(customerId) {
    const hit = watchCache.get(customerId);
    if (hit && hit.at > Date.now() - 60000) return hit.value;
    const { rows } = await pool.query(
      `SELECT type, params FROM rmm_checks
        WHERE enabled AND hold_id IS NULL AND type IN ('service_running', 'process_running') AND (customer_id IS NULL OR customer_id = $1)`,
      [customerId]);
    const services = [...new Set(rows.filter((r) => r.type === "service_running").map((r) => String(r.params?.service || "")).filter(Boolean))].slice(0, 50);
    const processes = [...new Set(rows.filter((r) => r.type === "process_running").map((r) => String(r.params?.process || "")).filter(Boolean))].slice(0, 50);
    const value = { services, processes };
    watchCache.set(customerId, { at: Date.now(), value });
    return value;
  }

  // Zustellform eines Befehls: command-queue.deliveryForm (Skripttext, geheime Parameter, seit Agent 2.8
  // die Signaturen). Dieselbe Funktion rechnet lib/signing.js für Nutzlast und Prüfung nach.
  const withScript = (c) => commandQueue.deliveryForm(pool, c);

  // Abweisen mit Protokoll (P0-1): Zähler in /metrics bei jeder Abweisung, Log-Zeile und
  // Audit-Eintrag höchstens einmal je Agent, Endpunkt und Grund pro Stunde.
  const rejectLogged = new Map();
  function rejectAgent(res, agent, { code, endpoint, detail, retryAfter = 0 }) {
    metrics.inc("agent_rejected_total", `${endpoint}_${code}`);
    const key = `${agent ? agent.id : "-"}:${endpoint}:${code}`;
    const now = Date.now();
    if (now - (rejectLogged.get(key) || 0) >= REJECT_LOG_EVERY_MS) {
      if (rejectLogged.size > 10000) rejectLogged.clear();
      rejectLogged.set(key, now);
      console.warn(`Agent-API ${code} ${endpoint}: Agent ${agent ? `${agent.id} (${agent.hostname})` : "unbekannt"} — ${detail}`);
      if (agent) {
        logAudit(pool, {
          customerId: agent.customer_id, entityType: "rmm_agents", entityName: agent.hostname,
          action: `rejected-${code}`, agentId: agent.id, deviceId: agent.general_device_id || undefined,
          detail: `${endpoint}: ${detail} (weitere Abweisungen dieser Art in der nächsten Stunde ohne eigenen Eintrag)`,
          actor: "agent", result: "denied",
        }).catch((err) => console.error("Audit (Abweisung):", err.message));
      }
    }
    if (retryAfter > 0) res.set("Retry-After", String(Math.ceil(retryAfter)));
    if (code === 413) {
      // Der Rest des Körpers wird nicht mehr gelesen — die Verbindung danach nicht wiederverwenden.
      res.set("Connection", "close");
      return res.status(413).json({ error: `Zu groß: ${detail}.` });
    }
    return res.status(429).json({ error: `Zu viele Anfragen: ${detail}.`, retryAfterSeconds: Math.ceil(retryAfter) || undefined });
  }

  // Anmeldung, Ratenbegrenzung und Größenprüfung in einem Schritt. Liefert den Agenten oder null
  // (dann ist die Antwort schon geschickt).
  //   bucket/limit  eigener Minutenzähler für Kanäle mit vielen kleinen Anfragen (Terminal-Ausgabe,
  //                 Dateiblöcke) — sie sollen weder die Befehlsabfrage verdrängen noch von ihr
  //                 verdrängt werden.
  //   endpoint      Name für Protokoll und ENDPOINT_LIMITS (Stunden-/Tagesgrenzen).
  //   maxBytes      Content-Length darüber → 413, bevor ein Byte des Körpers gelesen wird.
  async function authorize(req, res, { bucket = "", limit = 0, endpoint = "", maxBytes = 0 } = {}) {
    const token = bearerOf(req);
    const agent = await agentFromToken(token);
    const sourceIp = (req.ctx && req.ctx.sourceIp) || req.ip || "";
    if (!agent) {
      // P1-7: abgewiesene Credentials sichtbar machen (nach einem Restore die ausgesperrten
      // Agenten). Nur Tokens in Agent-Form, nur ein Hash-Präfix, eine Logzeile je Stunde.
      if (token.startsWith(TOKEN_PREFIX)) {
        const hash = sha256(token);
        if (agentRecovery.recordAuthFailure({ tokenHash: hash, sourceIp, path: req.path })) {
          console.warn(`Agent-API: unbekanntes Credential ${hash.slice(0, 12)}… von ${sourceIp || "unbekannt"} (${req.path})`);
        }
        if (metrics && metrics.inc) metrics.inc("agent_auth_unknown_total");
        // Wiederanmeldung wartet auf Freigabe: das Credential wird erst mit der Freigabe gültig.
        // 429 statt 401, damit der Agent jede Minute weiter fragt — auf ein 401 wartet er (ab 2.7)
        // eine Stunde, und ein gerade freigegebener Rechner blieb so bis zu 60 Minuten stumm
        // (2026-09-28, Test-PC nach Neuinstallation).
        const pending = await pool.query(
          `SELECT 1 FROM rmm_agent_reenrollments WHERE credential_hash = $1 AND status = 'pending' LIMIT 1`, [hash]);
        if (pending.rowCount > 0) {
          res.set("Retry-After", "60");
          res.status(429).json({ error: `Die Wiederanmeldung dieses Rechners wartet auf Freigabe in der ${appName("doku")}.` });
          return null;
        }
      }
      res.status(401).json({ error: "Ungültiges oder gesperrtes Credential." });
      return null;
    }
    agentRecovery.noteSource(sourceIp, agent);
    // Kunde im Papierkorb (Auftrag 2026-09-21, Zusatz "Bopp taucht im RMM weiterhin auf"): der
    // Agent soll aufhören, Daten zu liefern, bis ein Mensch den Kunden wiederherstellt — 410
    // statt 401/403, damit ein Collector das von einem echten Zugangsproblem unterscheiden kann.
    if (agent.customer_deleted_at) { res.status(410).json({ error: "Kunde gelöscht" }); return null; }
    const name = endpoint || bucket || "agent";
    const perMinute = limit || RATE_LIMIT_PER_MINUTE;
    const minuteLimited = bucket
      ? rateLimit.limited(`agent:${bucket}:a${agent.id}`, perMinute)
      : rateLimited(`a${agent.id}`);
    if (minuteLimited) {
      rejectAgent(res, agent, { code: 429, endpoint: name, detail: `mehr als ${perMinute} Anfragen pro Minute`, retryAfter: 60 - (Date.now() % 60000) / 1000 });
      return null;
    }
    const length = Number(req.get("content-length"));
    if (maxBytes && Number.isFinite(length) && length > maxBytes) {
      rejectAgent(res, agent, { code: 413, endpoint: name, detail: `${Math.ceil(length / 1024)} KB, erlaubt sind ${Math.floor(maxBytes / 1024)} KB` });
      return null;
    }
    for (const w of ENDPOINT_LIMITS[endpoint] || []) {
      if (rateLimit.limitedWindow(`agent:${endpoint}-${w.window}:a${agent.id}`, w.max, w.ms)) {
        rejectAgent(res, agent, {
          code: 429, endpoint: name,
          detail: `mehr als ${w.max} je ${w.window === "h" ? "Stunde" : "Tag"}`,
          retryAfter: (w.ms - (Date.now() % w.ms)) / 1000,
        });
        return null;
      }
    }
    return agent;
  }

  function requireAgent(handler, opts = {}) {
    return async (req, res) => {
      const agent = await authorize(req, res, opts);
      if (agent) return handler(req, res, agent);
    };
  }

  // Für Routen mit großem Körper: erst anmelden und begrenzen, DANN den Körper lesen. Vorher lief
  // der JSON-Parser (bis 8 MB) vor jeder Prüfung — auch für ein gesperrtes Credential und auch für
  // die 121. Anfrage der Minute.
  function agentGate(opts) {
    return async (req, res, next) => {
      try {
        const agent = await authorize(req, res, opts);
        if (!agent) return;
        req.agent = agent;
        next();
      } catch (err) {
        next(err);
      }
    };
  }
  // Fehler des JSON-Parsers dieser Routen: zu groß (ohne Content-Length, z. B. chunked) → 413 mit
  // Protokoll, kaputtes JSON → 400. Alles andere geht an den allgemeinen Fehlerbehandler.
  function bodyErrors(endpoint, maxBytes) {
    return (err, req, res, next) => {
      if (err && err.type === "entity.too.large") {
        return rejectAgent(res, req.agent, { code: 413, endpoint, detail: `über ${Math.floor(maxBytes / 1024)} KB` });
      }
      if (err && err.type === "entity.parse.failed") return res.status(400).json({ error: "Kein gültiges JSON." });
      return next(err);
    };
  }
  const withAgent = (handler) => (req, res) => handler(req, res, req.agent);

  // --- Registrierung (Kap. 48-52) ------------------------------------------------------------

  app.post("/api/agent/v1/enroll", metricsBody, async (req, res) => {
    const token = bearerOf(req);
    // Herkunft aus dem Anfragekontext (X-Forwarded-For von Caddy), sonst die Peer-Adresse.
    // Ohne beides fällt alles in einen gemeinsamen Eimer — lieber zu streng als kein Deckel.
    const origin = (req.ctx && req.ctx.sourceIp) || req.ip || "unbekannt";
    const tokenHash = sha256(token || "-");
    if (rateLimit.limited(`enroll-src:${origin}`, ENROLL_LIMIT_PER_SOURCE_PER_MINUTE)) {
      metrics.inc("agent_enroll_rejected_total", "source");
      enrollGuard.noteRejected(tokenHash);
      res.set("Retry-After", "60");
      return res.status(429).json({ error: "Zu viele Registrierungsversuche von dieser Adresse." });
    }
    // Auch der Fehlversuch wird begrenzt, sonst wäre der Endpunkt eine Rateeinladung. Schlüssel
    // ist der Tokenhash und nicht die IP: hinter einem Kunden-NAT kommen alle Geräte eines
    // Standorts von derselben Adresse.
    if (rateLimit.limited(`agent:e${tokenHash.slice(0, 16)}`, enrollGuard.ENROLL_LIMIT_PER_TOKEN_PER_MINUTE)) {
      metrics.inc("agent_enroll_rejected_total", "token");
      enrollGuard.noteRejected(tokenHash);
      res.set("Retry-After", "60");
      return res.status(429).json({ error: "Zu viele Anfragen." });
    }

    const profile = await profileFromToken(token);
    if (!profile) return res.status(401).json({ error: "Enrollment-Token ungültig, abgelaufen oder widerrufen." });

    const body = req.body || {};
    const hostname = String(body.hostname || "").trim().slice(0, 200);
    const identity = {
      machine_guid: normIdentity(body.machineGuid),
      smbios_uuid: normIdentity(body.smbiosUuid),
      serial: normIdentity(body.serialNumber),
    };
    if (!hostname) return res.status(400).json({ error: "hostname fehlt." });
    if (!identity.machine_guid && !identity.smbios_uuid) {
      return res.status(400).json({ error: "Keine belastbare Geräteidentität übermittelt." });
    }

    // Was der Collector ohnehin schon ermittelt hat, bevor er sich meldet. Nicht fuer die
    // Identitaet, sondern damit aus einem gemeldeten Geraet ein brauchbarer Eintrag in der
    // Dokumentation werden kann, ohne auf den ersten Inventarlauf zu warten.
    const basics = {
      os: String(body.os || "").trim().slice(0, 200),
      device_type: String(body.deviceType || "").trim().slice(0, 60),
      ip_address: String(body.ipAddress || "").trim().slice(0, 45),
      mac_address: String(body.macAddress || "").trim().toUpperCase().slice(0, 17),
    };

    const credential = newToken();

    // Registriert sich dieselbe Maschine erneut (Neuinstallation, Neuverteilung), bekommt sie ein
    // neues Credential — und der Datensatz bleibt derselbe. Sonst entstünden über die Jahre
    // Karteileichen, und die Geräteverknüpfung ginge jedes Mal verloren.
    const existing = await pool.query(
      `SELECT * FROM rmm_agents
        WHERE customer_id = $1
          AND ( (machine_guid <> '' AND machine_guid = $2) OR (smbios_uuid <> '' AND smbios_uuid = $3) )
        -- Nicht gesperrte Identitäten zuerst (Review A2, M4): ein außer Betrieb genommener Klon mit
        -- derselben MachineGuid darf die Wiederanmeldung des lebenden Geräts nicht blockieren.
        ORDER BY status = 'revoked', id DESC
        LIMIT 1`,
      [profile.customer_id, identity.machine_guid, identity.smbios_uuid]
    );

    // --- Befund 4: Wiederanmeldung ist eine Übernahme, keine Formsache --------------------
    //
    // Hier wurde bisher ohne jeden Nachweis das credential_hash eines BESTEHENDEN Agenten
    // ersetzt, status auf 'active' gesetzt und revoked_at geleert. Wer einen Enrollment-Token
    // hatte und eine MachineGuid kannte, übernahm damit einen produktiven Agenten; der echte
    // Agent verlor still seinen Zugang, und eine ausgesprochene Sperre hob sich von selbst auf.
    //
    // Drei Stufen, in dieser Reihenfolge:
    //   (a) gesperrt (revoked) — eine Sperre wird durch Enrollment NIE aufgehoben. Eine bei der
    //       Deinstallation abgemeldete Identität ('disabled') darf neu registrieren, landet aber
    //       IMMER in der Freigabe, auch bei einem Profil ohne Freigabepflicht (reuseApproval).
    //   (b) lebt gerade (active und vor weniger als 24 h gesehen) oder in Quarantäne — das
    //       Credential wird nicht getauscht, die Anmeldung wartet auf Freigabe durch einen
    //       Menschen. Der anfragende Rechner bekommt sein Credential trotzdem schon jetzt: es
    //       ist wirkungslos, bis freigegeben ist (agentFromToken kennt die Warteschlange nicht),
    //       und danach läuft er von selbst weiter, ohne dass jemand noch einmal hin muss.
    //   (c) sonst — Tausch wie bisher, aber mit eigenem Verlaufseintrag.
    //
    // P1-7 (Review M1): ein Wiederanlauf-Profil (purpose 'recovery', Migration 041) gilt NUR für
    // die Agenten, für die es ausgestellt wurde — über MachineGuid/SMBIOS-UUID gefunden, nie für
    // eine neue Identität und nie für einen anderen Rechner desselben Kunden.
    const isRecovery = profile.purpose === "recovery";
    // P0-5: Freigabe-Quarantäne. Ein Wiederanlauf-Profil gilt nur für ausgewählte, bekannte Agenten
    // und braucht keine zweite Freigabe.
    const needsApproval = profile.auto_approve === false && !isRecovery;
    const sourceIp = String((req.ctx && req.ctx.sourceIp) || req.ip || "").slice(0, 64);
    if (isRecovery) {
      const prev = existing.rows[0];
      const bound = (profile.recovery_agent_ids || []).map(Number);
      if (!prev || !bound.includes(prev.id)) {
        await logAudit(pool, {
          customerId: profile.customer_id, entityType: "rmm_agents", entityName: hostname,
          action: "enroll-denied", agentId: prev ? prev.id : undefined, result: "denied",
          detail: `Wiederanlauf-Token „${profile.name}" für eine nicht ausgewählte Identität abgelehnt`,
          actor: "agent",
        });
        return res.status(403).json({ error: "Dieser Wiederanlauf-Token gilt nur für die ausgewählten Agenten." });
      }
    }
    if (existing.rows.length > 0) {
      const prev = existing.rows[0];

      // Nur 'revoked' sperrt (Entscheidung eines Menschen). 'disabled' setzt allein die Abmeldung
      // bei der Deinstallation; wer denselben Rechner danach mit gültigem Token neu installiert,
      // übernimmt die Identität wieder (bis 2026-09-28 gab es hier 403, und ein einmal
      // deinstalliertes Gerät kam ohne Handarbeit in der Datenbank nie mehr rein). Freigabepflicht
      // des Profils gilt dabei wie bei jeder Wiederanmeldung.
      if (prev.status === "revoked") {
        await logAudit(pool, {
          customerId: profile.customer_id, entityType: "rmm_agents", entityName: hostname,
          action: "enroll-denied", agentId: prev.id, result: "denied",
          detail: `Wiederanmeldung auf gesperrte Identität abgelehnt (Status ${prev.status})`,
          actor: "agent",
        });
        return res.status(403).json({
          error: `Für dieses Gerät ist der Zugang gesperrt. Er muss erst in der ${appName("doku")} wieder freigegeben werden.`,
        });
      }

      const lastSeenMs = prev.last_seen_at ? Date.now() - new Date(prev.last_seen_at).getTime() : Infinity;
      // P1-7: ein Wiederanlauf-Profil für genau diesen Agenten, der sich seit dem Ausstellen nicht
      // gemeldet hat, ist kein Übernahmeverdacht: nach einem Restore ist „zuletzt gesehen" der
      // Stand des Backups. Meldet er sich doch, gilt die Freigabe wie immer. Quarantäne bleibt.
      const recovery = isRecovery && prev.status === "active" &&
        (!prev.last_seen_at || new Date(prev.last_seen_at) < new Date(profile.created_at));
      const alive = prev.status === "active" && lastSeenMs < REENROLL_GRACE_MS && !recovery;
      if (alive || prev.status === "quarantined") {
        await pool.query(
          `INSERT INTO rmm_agent_reenrollments
             (agent_id, customer_id, location_id, profile_id, hostname, machine_guid, smbios_uuid,
              serial, agent_version, os, device_type, ip_address, mac_address, credential_hash, source_ip)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
           ON CONFLICT (agent_id) WHERE status = 'pending' DO UPDATE SET
             credential_hash = EXCLUDED.credential_hash, hostname = EXCLUDED.hostname,
             machine_guid = EXCLUDED.machine_guid, smbios_uuid = EXCLUDED.smbios_uuid,
             serial = EXCLUDED.serial, agent_version = EXCLUDED.agent_version,
             os = EXCLUDED.os, device_type = EXCLUDED.device_type,
             ip_address = EXCLUDED.ip_address, mac_address = EXCLUDED.mac_address,
             profile_id = EXCLUDED.profile_id, location_id = EXCLUDED.location_id,
             source_ip = EXCLUDED.source_ip, requested_at = now()`,
          [
            prev.id, profile.customer_id, profile.location_id, profile.id, hostname,
            identity.machine_guid, identity.smbios_uuid, identity.serial,
            String(body.collectorVersion || "").slice(0, 40),
            basics.os, basics.device_type, basics.ip_address, basics.mac_address,
            sha256(credential), (req.ctx && req.ctx.sourceIp) || "",
          ]
        );
        await logAudit(pool, {
          customerId: profile.customer_id, entityType: "rmm_agents", entityName: hostname,
          action: "reenroll-requested", agentId: prev.id,
          deviceId: prev.general_device_id || undefined,
          detail: prev.status === "quarantined"
            ? "Wiederanmeldung einer Identität in Quarantäne — wartet auf Freigabe"
            : `Wiederanmeldung einer aktiven Identität (zuletzt gesehen vor ${Math.round(lastSeenMs / 60000)} min) — wartet auf Freigabe`,
          actor: "agent",
        });
        // 202: angenommen, aber noch nicht wirksam. Der Zähler des Enrollment-Profils wird hier
        // bewusst NICHT hochgezählt — registriert wurde ja nichts, und ein Collector, der es
        // stündlich erneut versucht, würde sonst ein max_uses aufbrauchen, ohne dass je ein
        // Gerät dazukommt.
        return res.status(202).json({
          agentId: prev.id,
          credential,
          pendingApproval: true,
          deviceLinked: prev.general_device_id !== null,
          metricsIntervalSeconds: 300,
          message: `Dieser Rechner ist bereits registriert und meldet sich noch. Die Neuanmeldung wartet auf Freigabe in der ${appName("doku")}.`,
        });
      }
    }

    // Deckel der Freigabeliste (P0-5): ein geleakter Token soll sie nicht beliebig füllen.
    if (needsApproval && existing.rows.length === 0 &&
        (await enrollGuard.pendingCount(pool, profile.id)) >= enrollGuard.PENDING_MAX_PER_PROFILE) {
      metrics.inc("agent_enroll_rejected_total", "pending");
      enrollGuard.noteRejected(tokenHash);
      res.set("Retry-After", "3600");
      return res.status(429).json({ error: "Für diesen Zugang warten zu viele Agenten auf Freigabe." });
    }

    // Nutzung atomar beanspruchen, BEVOR ein Agent entsteht (Audit 2026-09-23): profileFromToken()
    // prüft use_count < max_uses nur lesend. Zwei gleichzeitige Registrierungen mit einem
    // Einmal-Token kamen so beide durch. Die Bedingung steht deshalb noch einmal im UPDATE selbst.
    const claim = await pool.query(
      `UPDATE rmm_enrollment_profiles SET use_count = use_count + 1, last_used_at = now()
        WHERE id = $1 AND (max_uses IS NULL OR use_count < max_uses) RETURNING id`,
      [profile.id]
    );
    if (claim.rowCount === 0) {
      return res.status(401).json({ error: "Enrollment-Token ungültig, abgelaufen oder widerrufen." });
    }

    let agent;
    if (existing.rows.length > 0) {
      const { rows } = await pool.query(
        `UPDATE rmm_agents
            SET credential_hash = $1, hostname = $2, machine_guid = $3, smbios_uuid = $4,
                serial = $5, agent_version = $6, revoked_at = NULL,
                -- P0-5: über ein Profil mit Freigabe übernimmt auch eine Neuinstallation eine
                -- bekannte Identität erst nach der Freigabe (sonst: MachineGuid kennen + Token =
                -- ein eingerichteter Agent samt Gerät, Checks und Befehlen).
                status = CASE WHEN $14 THEN 'quarantined' ELSE 'active' END,
                approval_pending_at = CASE WHEN $14 THEN now() ELSE NULL END,
                enroll_source_ip = $15,
                location_id = COALESCE(location_id, $7), profile_id = $8, enrolled_at = now(),
                os = $10, device_type = $11, ip_address = $12, mac_address = $13
          WHERE id = $9 RETURNING *`,
        [
          sha256(credential), hostname, identity.machine_guid, identity.smbios_uuid,
          identity.serial, String(body.collectorVersion || "").slice(0, 40),
          profile.location_id, profile.id, existing.rows[0].id,
          basics.os, basics.device_type, basics.ip_address, basics.mac_address,
          needsApproval || existing.rows[0].status === "disabled", sourceIp,
        ]
      );
      agent = rows[0];
      // Ohne Überlappung: das alte Credential dieser Identität wird hier ersetzt, nicht abgelöst.
      // Wer es noch hat, soll es nicht weitere 48 Stunden benutzen können — die Wiederanmeldung
      // ist der Fall, in dem der bisherige Inhaber gerade NICHT mehr der ist, der senden soll.
      await recordCredential(pool, agent.id, sha256(credential), "reenroll", { overlapHours: 0 });
      const viaRecovery = isRecovery;
      if (viaRecovery) {
        await pool.query(`UPDATE rmm_enrollment_profiles SET recovery_agent_ids = array_remove(recovery_agent_ids, $2) WHERE id = $1`,
          [profile.id, agent.id]);
      }
      // (c) Jeder Credential-Tausch bekommt seinen eigenen Eintrag. Der allgemeine
      // "enrolled"-Eintrag unten sagt nicht, dass hier ein bestehender Zugang ersetzt wurde —
      // genau das ist aber das sicherheitsrelevante Ereignis.
      await logAudit(pool, {
        customerId: profile.customer_id, entityType: "rmm_agents", entityName: hostname,
        action: "credential-rotated", agentId: agent.id,
        deviceId: agent.general_device_id || undefined,
        detail: `Bestehender Agent hat bei Wiederanmeldung ein neues Credential bekommen (zuletzt gesehen: ${
          existing.rows[0].last_seen_at ? new Date(existing.rows[0].last_seen_at).toISOString() : "nie"
        })${viaRecovery ? " — Wiederanlauf über MeshCentral" : ""}`,
        actor: "agent",
      });
    } else {
      // Gibt es in der Dokumentation bereits ein Gerät, auf das diese Identität passt? Dann wird
      // verknüpft. Wenn nicht, bleibt die Verknüpfung offen — angelegt wird hier nichts (Kap. 54).
      // Nur starke, nicht aufgedruckte Signale verknüpfen (P0-5: nicht über die Seriennummer
      // allein); ein Namenstreffer ist ohnehin zu schwach — "SERVER" gibt es bei jedem zweiten Kunden.
      // Ein aktiver Agent je Gerät (Tiefe-Audit A8, P0-4; UNIQUE-Index aus Migration 040): hängt
      // am erkannten Gerät schon ein anderer aktiver Agent (Hardware getauscht, Klon), wird NICHT
      // still verknüpft — der neue Agent steht mit dem Gerät als Konflikt in der Dublettenliste.
      const plan = await enrollGuard.linkPlan(pool, profile.customer_id,
        { name: hostname, ...identity, ad_object_guid: normIdentity(body.adObjectGuid) });
      // Wartet der Agent auf Freigabe, wird gar nicht verknüpft: das vermutete Gerät steht nur als
      // Hinweis in der Freigabeliste und wird bei der Freigabe verknüpft (lib/enroll-guard.js).
      let linkedId = needsApproval ? null : plan.linkedId;
      let conflictId = needsApproval ? null : plan.conflictId;
      const hintId = needsApproval ? (plan.linkedId || plan.conflictId || plan.suggestId) : plan.suggestId;
      const hintMatch = needsApproval ? (plan.reason || plan.suggestReason) : plan.suggestReason;

      const insertAgent = (deviceId, conflictDeviceId) => pool.query(
        `INSERT INTO rmm_agents
           (customer_id, location_id, profile_id, general_device_id, hostname,
            machine_guid, smbios_uuid, serial, credential_hash, agent_version,
            os, device_type, ip_address, mac_address, link_conflict_device_id, link_conflict_at,
            status, approval_pending_at, enroll_source_ip, pending_device_id, pending_match)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, CASE WHEN $15::int IS NULL THEN NULL ELSE now() END,
                 CASE WHEN $16 THEN 'quarantined' ELSE 'active' END, CASE WHEN $16 THEN now() END, $17, $18, $19) RETURNING *`,
        [
          profile.customer_id, profile.location_id, profile.id, deviceId, hostname,
          identity.machine_guid, identity.smbios_uuid, identity.serial,
          sha256(credential), String(body.collectorVersion || "").slice(0, 40),
          basics.os, basics.device_type, basics.ip_address, basics.mac_address, conflictDeviceId,
          needsApproval, sourceIp, hintId, hintId ? hintMatch : "",
        ]
      );
      let inserted;
      try {
        inserted = await insertAgent(linkedId, conflictId);
      } catch (err) {
        // Wettlauf: zwischen Prüfung und Einfügen hat sich ein anderer Agent dasselbe Gerät geholt.
        if (err.code !== "23505" || err.constraint !== "uq_agents_one_active_per_device") throw err;
        conflictId = linkedId;
        linkedId = null;
        inserted = await insertAgent(null, conflictId);
      }
      agent = inserted.rows[0];
      if (!needsApproval && plan.suggestId) {
        await logAudit(pool, {
          customerId: profile.customer_id, entityType: "rmm_agents", entityName: hostname,
          action: "link-suggested", agentId: agent.id, deviceId: plan.suggestId,
          detail: "Nur die Seriennummer passt zu einem dokumentierten Gerät — nicht automatisch verknüpft (Seriennummern stehen auf dem Aufkleber); bitte von Hand zuordnen",
          actor: "agent",
        });
      }
      if (conflictId) {
        await logAudit(pool, {
          customerId: profile.customer_id, entityType: "rmm_agents", entityName: hostname,
          action: "link-conflict", agentId: agent.id, deviceId: conflictId,
          detail: "Neu registrierter Agent passt zu einem Gerät, an dem schon ein aktiver Agent hängt — nicht verknüpft, steht unter Agent-Lebenszyklus › Dubletten",
          actor: "agent",
        });
      }
      await recordCredential(pool, agent.id, sha256(credential), "enroll", { overlapHours: 0 });
    }

    // Geräte-Ereignis „Agent installiert" (Paket P2 timeline) — nur ohne Freigabepflicht (record prüft den Status).
    await deviceEvents.record(pool, agent, [deviceEvents.agentInstalled(agent.agent_version, { reinstall: existing.rows.length > 0 })]);

    await logAudit(pool, {
      customerId: profile.customer_id,
      entityType: "rmm_agents",
      entityName: hostname,
      action: "enrolled",
      agentId: agent.id,
      detail: `Agent registriert über Profil „${profile.name}"${needsApproval ? ` — wartet auf Freigabe (Herkunft ${sourceIp || "unbekannt"})` : ""}`,
      actor: "agent",
    });

    // Das Credential steht genau hier ein einziges Mal im Klartext. pendingApproval: der Agent
    // meldet schon, bekommt aber bis zur Freigabe nichts (bis 2.6 zeigt er „Quarantäne").
    res.json({
      agentId: agent.id,
      credential,
      deviceLinked: agent.general_device_id !== null,
      metricsIntervalSeconds: 300,
      ...(agent.approval_pending_at ? { pendingApproval: true } : {}),
    });
  });

  // --- Messwerte ------------------------------------------------------------------------------

  app.post(
    "/api/agent/v1/metrics",
    agentGate({ endpoint: "metrics", bucket: "metrics", limit: METRICS_PER_MINUTE, maxBytes: MAX_METRICS_BYTES }),
    metricsBody,
    withAgent(async (req, res, agent) => {
      const m = req.body || {};
      // P1-5: agenttypische Uhr-Abweichung fortschreiben (lib/clock-skew.js: Minimum, wächst nur im
      // normalen Takt, nachgereichte Pakete aus der Warteschlange zählen nicht) und die Sammelzeit
      // damit auf unsere Uhr umrechnen.
      const skew = clockSkew.observe(agent.id, agent.clock_offset_seconds ?? null, m.collectedAt);
      if (skew.persist) {
        await pool.query(`UPDATE rmm_agents SET clock_offset_seconds = $2, clock_offset_at = now() WHERE id = $1`, [agent.id, skew.offset]);
      }
      // Grenzen nach der korrigierten Sammelzeit (siehe METRICS_* oben).
      const correctedAt = clockSkew.correctedCollectedAt(m.collectedAt, skew.offset);
      const collectedMs = correctedAt ? Date.parse(correctedAt) : Date.now();
      const backlog = Date.now() - collectedMs > BACKLOG_AFTER_MS;
      const over = backlog
        ? rateLimit.limitedWindow(`agent:metrics-backlog:a${agent.id}`, METRICS_BACKLOG_PER_HOUR, 3600000)
        : rateLimit.limitedWindow(`agent:metrics-ch${Math.floor(collectedMs / 3600000)}:a${agent.id}`, METRICS_PER_COLLECTED_HOUR, 3600000);
      if (over) {
        return rejectAgent(res, agent, {
          code: 429, endpoint: "metrics",
          detail: backlog
            ? `mehr als ${METRICS_BACKLOG_PER_HOUR} nachgereichte Messpakete je Stunde`
            : `mehr als ${METRICS_PER_COLLECTED_HOUR} Messpakete für dieselbe Stunde (Mindesttakt 300 s)`,
          retryAfter: (3600000 - (Date.now() % 3600000)) / 1000,
        });
      }

      // Geräte-Ereignisse (Paket P2 timeline): Neustart, Benutzerwechsel, RAM/Laufwerke gegen den am Agenten
      // gemerkten Stand — der Agent ist schon geladen, der Stand fährt im ohnehin fälligen UPDATE mit (keine
      // zusätzliche Abfrage je Herzschlag). Ein nachgereichtes älteres Paket ändert den Stand nicht (state null).
      const devEval = deviceEvents.evaluateMetrics(agent.event_metrics_state, m, correctedAt || new Date().toISOString());
      await pool.query(`UPDATE rmm_agents SET last_seen_at = now(), event_metrics_state = COALESCE($2::jsonb, event_metrics_state) WHERE id = $1`,
        [agent.id, devEval.state ? JSON.stringify(devEval.state) : null]);
      if (devEval.events.length) await deviceEvents.record(pool, agent, devEval.events);
      // SNMP-Ergebnisse gehören zu den abgefragten Geräten, nicht zum Poller — auch ein Poller ohne
      // verknüpftes Gerät darf sie liefern.
      await agentExtras.ingestSnmp(pool, agent, m.snmp, correctedAt).catch((err) => console.error("SNMP übernehmen:", err.message));

      // Ohne verknüpftes Gerät gibt es nichts, woran die Messwerte hängen könnten.
      //
      // Hier stand zuerst ein Eintrag in rmm_inventory_uploads als "offener Hinweis". Das war
      // falsch: bei einem Takt von fünf Minuten hätte ein nicht zugeordnetes Gerät 288 Zeilen pro
      // Tag erzeugt und den Eingangskorb unbrauchbar gemacht (im Test nach drei Läufen aufgefallen).
      //
      // Der Agent selbst IST der offene Punkt — general_device_id IS NULL ist die Frage, und die
      // Antwort gibt ein Mensch genau einmal. last_seen_at ist oben bereits gesetzt, das Gerät
      // taucht also in der Liste der zuzuordnenden Agenten auf. Die Messwerte dieses Laufs sind
      // verloren, und das ist richtig so: sie an ein Gerät zu hängen, das es nicht gibt, ginge nicht,
      // und sie auf Vorrat zu speichern hieße, Daten ohne Bezug zu sammeln.
      if (!agent.general_device_id) {
        return res.status(202).json({ accepted: false, reason: "device_not_linked" });
      }

      const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
      const bool = (v) => (typeof v === "boolean" ? v : null);

      await pool.query(
        `INSERT INTO rmm_device_metrics
           (general_device_id, agent_id, collected_at, cpu_percent, mem_percent, mem_total_gb,
            disks, uptime_seconds, logged_on_user, pending_reboot, defender_ok, firewall_ok, bitlocker, watch, disk_health, vms)
         VALUES ($1,$2, COALESCE($3::timestamptz, now()), $4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          agent.general_device_id, agent.id,
          clockSkew.correctedCollectedAt(m.collectedAt, skew.offset),
          num(m.cpuPercent), num(m.memPercent), num(m.memTotalGb),
          JSON.stringify(normalizeDisks(m.disks)),
          num(m.uptimeSeconds),
          String(m.loggedOnUser || "").slice(0, 200),
          bool(m.pendingReboot), bool(m.defenderOk), bool(m.firewallOk),
          String(m.bitlocker || "").slice(0, 60),
          normalizeWatch(m.watch),
          agentExtras.normalizeDiskHealth(m.diskHealth),
          agentExtras.normalizeVms(m.vms),
        ]
      );

      // Der Zeitstempel, an dem die Geräteansicht "meldet sich" festmacht.
      await pool.query(
        `UPDATE general_devices SET last_seen_at = now(), last_source = 'Collector' WHERE id = $1`,
        [agent.general_device_id]
      );

      res.json({ accepted: true });
    }),
    bodyErrors("metrics", MAX_METRICS_BYTES)
  );

  // --- Inventar --------------------------------------------------------------------------------

  app.post(
    "/api/agent/v1/inventory",
    agentGate({ endpoint: "inventory", maxBytes: MAX_INVENTORY_BYTES }),
    inventoryBody,
    withAgent(async (req, res, agent) => {
      const payload = req.body;
      if (!payload || typeof payload !== "object" || !payload.server) {
        metrics.inc("agent_inventory_failures_total");
        return res.status(400).json({ error: "Kein gültiges Inventar." });
      }
      metrics.inc("agent_inventory_total");

      // Inventar-Tiefe (Agent 2.9, Migration 080): Block `hardware` VOR jedem Speichern prüfen und begrenzen
      // (lib/hardware-inventory.js) — danach steht auch im Rohinventar nur die bereinigte Form. Ein abgelehnter
      // Block (kein Objekt, größer als 256 KB) fällt weg; das übrige Inventar bleibt, der gespeicherte Stand auch.
      let hardware = null;
      if (payload.hardware !== undefined) {
        hardware = hardwareInventory.normalizeHardware(payload.hardware);
        if (hardware) payload.hardware = hardware;
        else {
          delete payload.hardware;
          console.warn(`Inventar von Agent ${agent.id}: Block hardware abgelehnt (kein Objekt oder zu groß).`);
        }
      }

      // Kap. 59: Rolle aus dem Gemeldeten ableiten (Serverrollen stehen nur im Inventar) und am
      // Agenten ablegen, damit der Heartbeat die Richtlinie ohne Inventar-Lesen rechnen kann.
      const detectedRole = policies.deriveRole({
        os: payload.server?.os, deviceType: payload.server?.deviceType, serverRoles: payload.server?.roles,
      });
      // Geräte-Ereignisse (Paket P2 timeline): Name, IPv4, Betriebssystem, Domäne, Hersteller/Modell/Seriennummer
      // gegen den am Agenten gemerkten Stand; der neue Stand fährt im selben UPDATE mit.
      const invEval = deviceEvents.evaluateInventory(agent.event_inventory_state, payload);
      await pool.query(`UPDATE rmm_agents SET last_seen_at = now(), detected_role = $2, event_inventory_state = $3::jsonb WHERE id = $1`,
        [agent.id, detectedRole, JSON.stringify(invEval.state)]);

      // Punkt 2 der Regeln oben: ausschließlich hierhin. Kunde und Standort kommen aus dem Agenten,
      // nicht aus dem Paket — was im Body steht, ist Inhalt und niemals Zuständigkeit.
      const { rows } = await pool.query(
        `INSERT INTO rmm_inventory_uploads
           (customer_id, location_id, agent_id, schema_version, collector_version, source_host, payload)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [
          agent.customer_id, agent.location_id, agent.id,
          Number(payload.scriptVersion) || 0,
          String(payload.collector?.version || "").slice(0, 40),
          String(payload.server?.hostname || agent.hostname).slice(0, 200),
          JSON.stringify(payload),
        ]
      );
      // Ein neues Inventar ersetzt die älteren offenen desselben Agenten (Migration 040). Der
      // Eingangskorb zeigt je Gerät nur noch den neuesten Stand; die Aufbewahrung entfernt ersetzte
      // Eingänge nach 7 Tagen (retention.js).
      await pool.query(
        `UPDATE rmm_inventory_uploads SET status = 'superseded', reviewed_at = now(), reviewed_by = 'neueres Inventar'
          WHERE agent_id = $1 AND status = 'pending' AND id < $2`,
        [agent.id, rows[0].id]
      );
      // Grundschutz (Paket G2): Block `security` ab Agent 2.8 (Feldnamen: docs/rmm/grundschutz-felder.md) —
      // Feld für Feld bereinigt gespeichert; ein kaputter Block kostet nie das übrige Inventar.
      if (payload.security !== undefined) {
        await require("../lib/compliance-store").saveSecurity(pool, agent.id, payload.security)
          .catch((err) => console.error("Sicherheitsblock des Inventars:", err.message));
      }
      if (hardware) {
        await hardwareStore.save(pool, agent.id, hardware)
          .catch((err) => console.error("Hardwareblock des Inventars:", err.message));
      }
      // Ereignisse erst nach dem Eingang (record wirft nie; Quarantäne/Freigabe → keine Zeile, siehe eventsAllowed).
      if (invEval.events.length) await deviceEvents.record(pool, agent, invEval.events);

      // Kap. 55: Vorschläge sofort rechnen, damit sie am Gerät liegen, ohne dass jemand den
      // Eingangskorb öffnet. Regel bleibt: nichts wird geschrieben, nur vorgeschlagen — außer ein
      // Mensch hat für dieses Feld eine Regel gesetzt (Kap. 54, "künftig automatisch").
      let suggestionCount = 0;
      if (agent.general_device_id) {
        await pool.query(
          `UPDATE general_devices SET last_seen_at = now(), last_source = 'Collector' WHERE id = $1`,
          [agent.general_device_id]
        );
        const devRes = await pool.query(`SELECT * FROM general_devices WHERE id = $1`, [agent.general_device_id]);
        const row = devRes.rows[0];
        if (row) {
          const list = syncSuggestions.buildSuggestions(syncSuggestions.candidateFromInventory(payload), row);
          const rules = await pool.query(
            `SELECT field_name FROM rmm_sync_field_rules
              WHERE customer_id = $1 AND (general_device_id = $2 OR general_device_id IS NULL)`,
            [agent.customer_id, row.id]
          );
          // P0-5: solange der Agent auf Freigabe wartet (etwa eine Neuinstallation über ein Profil
          // mit Freigabe), schreibt er nichts automatisch in die Doku — nur Vorschläge.
          const auto = new Set(agent.approval_pending_at ? [] : rules.rows.map((r) => r.field_name));
          for (const sgt of list) {
            // Der Spaltenname kommt aus der festen Liste in device-match.js, nie aus dem Body —
            // deshalb darf er unten in den SQL-Text. Alles andere wird hier abgewiesen.
            if (!deviceMatch.IMPORT_FIELD_NAMES.includes(sgt.field_name)) continue;
            if (auto.has(sgt.field_name)) {
              await pool.query(`UPDATE general_devices SET ${sgt.field_name} = $1 WHERE id = $2`, [
                syncSuggestions.valueToWrite(sgt), row.id,
              ]);
              await pool.query(
                `INSERT INTO rmm_sync_suggestions (customer_id, location_id, general_device_id, agent_id, upload_id,
                   field_name, documented_value, detected_value, kind, status, reviewed_at, reviewed_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'accepted',now(),'Feldregel')`,
                [agent.customer_id, agent.location_id, row.id, agent.id, rows[0].id,
                 sgt.field_name, sgt.documented_value, sgt.detected_value, sgt.kind]
              );
              await logAudit(pool, {
                customerId: agent.customer_id, entityType: "general_device", entityName: row.name,
                action: "auto-sync", deviceId: row.id, agentId: agent.id,
                detail: `${sgt.field_name}: „${sgt.documented_value}" → „${sgt.detected_value}" (Feldregel)`,
                actor: "agent",
              });
              continue;
            }
            // Ein neuer Wert ersetzt den offenen Vorschlag desselben Feldes (Kap. 55).
            await pool.query(
              `UPDATE rmm_sync_suggestions SET status = 'superseded'
                WHERE general_device_id = $1 AND field_name = $2 AND status = 'pending' AND detected_value <> $3`,
              [row.id, sgt.field_name, sgt.detected_value]
            );
            await pool.query(
              `INSERT INTO rmm_sync_suggestions (customer_id, location_id, general_device_id, agent_id, upload_id,
                 field_name, documented_value, detected_value, kind)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
               ON CONFLICT (general_device_id, field_name) WHERE status = 'pending' DO NOTHING`,
              [agent.customer_id, agent.location_id, row.id, agent.id, rows[0].id,
               sgt.field_name, sgt.documented_value, sgt.detected_value, sgt.kind]
            );
            suggestionCount++;
          }
        }
      }

      // Audit nur, wenn das Inventar etwas ausgelöst hat (P0-1: 3.000 Agenten × 1 je Tag wären über
      // eine Million Zeilen im Jahr, die nur „ist angekommen" sagen). Der Eingang selbst steht im
      // Eingangskorb, übernommene Felder haben oben ihren eigenen Eintrag (auto-sync).
      if (suggestionCount > 0) {
        await logAudit(pool, {
          customerId: agent.customer_id,
          entityType: "rmm_inventory_uploads",
          entityName: agent.hostname,
          action: "received",
          agentId: agent.id,
          deviceId: agent.general_device_id || undefined,
          detail: `Inventar eines Agenten eingegangen, ${suggestionCount} ${suggestionCount === 1 ? "Vorschlag" : "Vorschläge"} am Gerät`,
          actor: "agent",
        });
      }

      afterInventory(agent);
      res.json({ accepted: true, uploadId: rows[0].id, suggestions: suggestionCount });
    }),
    bodyErrors("inventory", MAX_INVENTORY_BYTES)
  );

  // --- Heartbeat (Kap. 9, 101, 153) -----------------------------------------------------------
  //
  // Klein und getrennt vom Inventar: "ich lebe, so geht es mir, welche Version bin ich". Der
  // Server antwortet mit den Intervallen (Kap. 101: policyfähig — heute fest, später aus Policy)
  // und dem Versionsstatus nach der Kompatibilitätsmatrix.
  const heartbeatBody = express.json({ limit: 4 * 1024 });
  app.post(
    "/api/agent/v1/heartbeat",
    heartbeatBody,
    requireAgent(async (req, res, agent) => {
      const b = req.body || {};
      const version = String(b.agentVersion || "").slice(0, 40);
      const state = ["ok", "pending_reboot", "degraded"].includes(b.state) ? b.state : "";
      // Agent 2.7: eigene Messung der Uhrabweichung aus serverTime (positiv = Uhr geht nach).
      // Genauer als die Schätzung aus den Messwerten (lib/clock-skew.js) — sie ersetzt sie, sobald
      // sie sich um mindestens 30 s vom gespeicherten Wert unterscheidet.
      if (Number.isInteger(b.clockOffsetSeconds) && Math.abs(b.clockOffsetSeconds) <= 10 * 365 * 86400) {
        const r = clockSkew.report(agent.id, agent.clock_offset_seconds ?? null, b.clockOffsetSeconds);
        if (r.persist) {
          await pool.query(`UPDATE rmm_agents SET clock_offset_seconds = $2, clock_offset_at = now() WHERE id = $1`, [agent.id, r.offset]);
        }
      }
      await pool.query(
        `UPDATE rmm_agents
            SET last_heartbeat_at = now(), last_seen_at = now(),
                agent_version = COALESCE(NULLIF($1, ''), agent_version),
                heartbeat_state = $2, service_mode = $3
          WHERE id = $4`,
        [version, state, b.serviceMode === true, agent.id]
      );
      // Geräte-Ereignis „Agent aktualisiert" (Paket P2 timeline): nur beim Wechsel der gemeldeten Version.
      const updated = deviceEvents.agentUpdated(agent.agent_version, version);
      if (updated) await deviceEvents.record(pool, agent, [updated]);
      metrics.inc("agent_heartbeats_total");
      // Re-Audit R1: zurück nach Stille, Gerät laut Vorfall isoliert → Stand vor Ort prüfen lassen
      // (Totmannschalter). Im Hintergrund, der Heartbeat wartet nicht.
      require("../incident-routes").verifyAfterSilence(pool, agent, agent.last_heartbeat_at, { logAudit }).catch(() => {});
      // Fernsteuerung gleich mit einrichten (remote-routes.js autoInstall) — nur solange sie fehlt.
      if (!agent.mesh_node_id) {
        require("./remote-routes").autoInstall(pool, agent, { logAudit, serviceMode: b.serviceMode === true })
          .catch((err) => console.error("Fernsteuerung automatisch:", err.message));
      }
      // Kap. 73: der erste Heartbeat im Dienstmodus ist der Moment, in dem ein Agent Befehle
      // annehmen kann — genau dann laufen die Onboarding-Jobs seines Kunden, einmal. Nur für
      // AKTIVE Agenten (P0-5): ein Agent, der auf Freigabe wartet (oder in Quarantäne steht),
      // bekommt Skripte und geheime Parameter der Onboarding-Jobs erst nach der Freigabe — beim
      // ersten Heartbeat danach, weil onboarded_at bis dahin leer bleibt.
      if (b.serviceMode === true && !agent.onboarded_at && agent.status === "active") {
        const first = await pool.query(
          `UPDATE rmm_agents SET onboarded_at = now() WHERE id = $1 AND onboarded_at IS NULL RETURNING id`, [agent.id]);
        if (first.rowCount > 0) {
          jobEngine.onAgentEnrolled(pool, agent, { logAudit }).catch((err) => console.error("Onboarding:", err.message));
        }
      }
      const matrix = (await pool.query(`SELECT * FROM rmm_agent_versions WHERE id = 1`)).rows[0];
      const versionStatus = commandState.versionStatus(version || agent.agent_version, matrix);
      // Kap. 96–98, erste Stufe: nur MELDEN, dass es etwas Neueres gibt. Installieren darf der
      // Agent erst nach Signaturprüfung (Kap. 155.6) — dafür fehlt noch das Zertifikat.
      let update = null;
      if (versionStatus !== "current" && matrix.current_version) {
        const msi = currentMsi();
        // url bleibt die Installer-Route (Vertrag 1.2, unverändert). Die Auskunft unter
        // /api/agent/v1/update liefert dasselbe noch einmal — für einen Agenten, der sie gezielt
        // abfragt, ohne auf den nächsten Heartbeat zu warten.
        if (msi) update = { version: matrix.current_version, url: "/api/agent/v1/installer/msi", ...msi };
      }

      // AP-2: der Notaus meldet sich als Quarantäne. Für den Agenten ist das dasselbe Verhalten
      // (er pollt gar nicht erst, AgentService.cs:144) und dieselbe Anzeige im Symbol — und
      // genau das ist gewollt: ein Agent muss nicht unterscheiden können, WARUM er gerade nichts
      // ausführen soll.
      // P1-2 (Szenario 15): AUSSER es wartet ein PROCESS_KILL/PROCESS_LIST für ihn — dann meldet
      // der Heartbeat keine Quarantäne, der Agent fragt ab und bekommt genau diese Befehle
      // (lib/command-guard.js, ALWAYS_DELIVER). Sonst hielte der Notaus das Gegenmittel gegen ein
      // Amok-Skript an. Die Stufe „nur Skripte" hält den Agenten nicht an, sie filtert.
      const halt = await commandGuard.haltState(pool, agent);
      const halted = halt.all;
      const killWaiting = halted && agent.status === "active" && (await pool.query(
        `SELECT 1 FROM rmm_commands WHERE agent_id = $1 AND status IN ('queued', 'delivered') AND expires_at >= now()
            AND type = ANY($2::text[]) LIMIT 1`, [agent.id, commandGuard.ALWAYS_DELIVER])).rows.length > 0;
      const pendingApproval = Boolean(agent.approval_pending_at);
      // Re-Audit R1 (N13): wartet ein Vorfall-Befehl (Isolieren, Aufheben, Beweise) auf einen Agenten
      // in Sicherheits-Quarantäne oder im Notaus, meldet der Heartbeat weder Quarantäne noch Notaus —
      // der Agent fragt ab und bekommt GENAU diese Befehle (GET /commands filtert serverseitig).
      // Ein Agent, der auf Freigabe wartet, bleibt ausgenommen.
      // Dasselbe für die Notfall-Typen (Fernsteuerung trennen, Agent 2.7.4): auch in der Quarantäne
      // soll eine offene Sitzung enden — der Agent fragt ab und bekommt nur diese Befehle.
      const incidentWaiting = (halted || agent.status === "quarantined") && commandGuard.incidentReachable(agent) && (await pool.query(
        `SELECT 1 FROM rmm_commands WHERE agent_id = $1 AND status IN ('queued', 'delivered') AND expires_at >= now()
            AND (source = $2 OR ($4::boolean AND type = ANY($3::text[]))) LIMIT 1`,
        [agent.id, commandGuard.INCIDENT_SOURCE, commandGuard.EMERGENCY_TYPES, agent.status === "quarantined"])).rows.length > 0;

      // AP-6: Rotation. ZWEI Anlässe (Befund A2, Review 1):
      //
      //  (a) planmäßig — das vorgelegte Credential ist das aktuelle (valid_until IS NULL) und
      //      älter als CREDENTIAL_MAX_AGE_DAYS.
      //  (b) nachgereicht — der Agent meldet sich mit einem Credential aus dem
      //      Überlappungsfenster (valid_until IS NOT NULL). Das kann nur eines heißen: die
      //      Antwort mit dem neuen Credential ist nicht angekommen (Netz, Dienstende,
      //      Config.SaveCredential fehlgeschlagen). Die erste Fassung bot dann NIE WIEDER etwas
      //      an — nach 48 Stunden war der Agent tot und brauchte eine Neuregistrierung vor Ort.
      //      Genau der Fall, den die Überlappung verhindern soll.
      //
      // Das alte Credential lässt sich dabei nicht einfach noch einmal schicken: gespeichert ist
      // nur sein Hash. Also wird erneut rotiert — ein frisches Credential, und das vorgelegte
      // bekommt wieder volle 48 Stunden. Solange der Agent spricht, sperrt er sich nicht aus.
      let rotate = null;
      const ageDays = agent.credential_valid_from
        ? (Date.now() - new Date(agent.credential_valid_from).getTime()) / 86400000
        : 0;
      let rotateReason = "";
      let stalled = false;
      if (agent.credential_id) {
        if (agent.credential_valid_until === null) {
          if (ageDays >= CREDENTIAL_MAX_AGE_DAYS) rotateReason = "rotate";
          // Der Agent hat ein aktuelles Credential vorgelegt — er kann also speichern. Ein
          // früherer Hängezustand ist damit erledigt und verschwindet aus der Oberfläche.
          if (agent.credential_rotation_stalled_at) {
            await pool.query(
              `UPDATE rmm_agents SET credential_rotation_stalled_at = NULL WHERE id = $1`, [agent.id]);
          }
        } else {
          // Nicht bei jedem Heartbeat neu (Wiederholungssperre) und nicht beliebig oft
          // (Obergrenze, Befund D5). Beides in einer Abfrage: der jüngste Eintrag für die Sperre,
          // die Zahl der Nachreichungen der letzten 24 h für die Obergrenze.
          const state = await pool.query(
            `SELECT max(valid_from) AS last_at,
                    count(*) FILTER (WHERE reason = 'nachgereicht' AND valid_from > now() - interval '24 hours')::int AS retries
               FROM rmm_agent_credentials WHERE agent_id = $1`,
            [agent.id]
          );
          const sinceMin = state.rows[0].last_at
            ? (Date.now() - new Date(state.rows[0].last_at).getTime()) / 60000
            : Infinity;
          if (state.rows[0].retries >= CREDENTIAL_RETRY_MAX_PER_DAY) {
            // Schluss. Ab hier wird weder rotiert noch die Frist des vorgelegten Credentials
            // verlängert: es läuft in seinem bestehenden Fenster aus (bis zu 48 h Vorlauf), und
            // der Agent fällt sichtbar aus, statt unsichtbar auf einem beliebig alten Credential
            // weiterzulaufen. Melden darf er bis dahin weiter.
            stalled = true;
          } else if (sinceMin >= CREDENTIAL_ROTATE_RETRY_MINUTES) {
            rotateReason = "nachgereicht";
          }
        }
      }
      if (stalled) {
        // Einmalig setzen und einmalig auditieren — der Zustand ist ein Zustand, kein Ereignis
        // im Minutentakt. RETURNING id ist leer, wenn die Spalte schon stand.
        const first = await pool.query(
          `UPDATE rmm_agents SET credential_rotation_stalled_at = now()
            WHERE id = $1 AND credential_rotation_stalled_at IS NULL RETURNING id`,
          [agent.id]
        );
        if (first.rowCount > 0) {
          await logAudit(pool, {
            customerId: agent.customer_id, entityType: "rmm_agents", entityName: agent.hostname,
            action: "rotation-stalled", agentId: agent.id, deviceId: agent.general_device_id || undefined,
            detail: `Der Agent hat ${CREDENTIAL_RETRY_MAX_PER_DAY} angebotene Credentials in 24 h nicht übernommen — vermutlich kann er credential.bin nicht schreiben (Platte voll, Datei gesperrt, DPAPI defekt). Es wird nicht weiter rotiert und die Frist nicht mehr verlängert; das bisherige Credential läuft jetzt aus, danach meldet sich der Agent nicht mehr. Auf dem Gerät nachsehen oder neu registrieren.`,
            actor: "system", result: "error",
          });
        }
      } else if (rotateReason) {
        try {
          const fresh = await rotateCredential(agent, rotateReason);
          rotate = { credential: fresh, previousValidHours: CREDENTIAL_OVERLAP_HOURS };
          await logAudit(pool, {
            customerId: agent.customer_id, entityType: "rmm_agents", entityName: agent.hostname,
            action: "credential-rotated", agentId: agent.id, deviceId: agent.general_device_id || undefined,
            detail: rotateReason === "rotate"
              ? `Planmäßige Rotation nach ${Math.round(ageDays)} Tagen; das bisherige Credential gilt noch ${CREDENTIAL_OVERLAP_HOURS} h`
              : `Rotation erneut angeboten — der Agent meldet sich weiterhin mit dem bisherigen Credential; dessen Frist läuft wieder ${CREDENTIAL_OVERLAP_HOURS} h`,
            actor: "system",
          });
        } catch (err) {
          // Scheitert die Rotation, bleibt alles beim Alten — die Transaktion in
          // rotateCredential() sorgt dafür, dass es wirklich alles ist. Beim nächsten Heartbeat
          // wird es erneut versucht.
          rotate = null;
          console.error("Credential-Rotation fehlgeschlagen:", err.message);
        }
      }

      // Kap. 61: der Agent bekommt die EFFEKTIVE Richtlinie, nicht die Ebenen. Scheitert das
      // Laden, gilt die Stufe „Eingeschränkt" — ein Heartbeat soll nicht an einer Richtlinie
      // sterben, und seit 2026-09-28 sind die Standardwerte nicht mehr die vorsichtigen.
      let effective;
      try {
        effective = await policyStore.effectiveForAgent(pool, agent);
      } catch (err) {
        console.error("Richtlinie für Agent", agent.id, "nicht ladbar:", err.message);
        effective = { role: policyStore.roleOf(agent), ...policies.effectivePolicy([{ scope: "global", settings: { remoteLevel: "restricted" } }]) };
      }
      const pv = effective.values;
      // Stand der Vertrauensliste (30 s im Speicher, lib/signing.js) — scheitert das Laden, fehlt das Feld.
      const trustlistEtag = await signing.currentEtag(pool);

      res.json({
        ok: true,
        versionStatus,
        intervals: {
          heartbeatSeconds: pv.heartbeatSeconds,
          // Seit 2.1 wartet der Abruf serverseitig (Long-Poll); ältere Agenten fragen weiter alle
          // pollSeconds nach.
          pollSeconds: 20,
          pollWaitSeconds: LONG_POLL_MAX_SECONDS,
          metricsSeconds: pv.metricsSeconds,
        },
        role: effective.role,
        policy: policies.agentView(pv),
        // Dienste/Prozesse, deren Zustand Checks dieses Kunden sehen wollen (service_running,
        // process_running). Der Agent meldet sie mit den Messwerten.
        // Seit 2.6 dazu: Proben aus den Checks (Ereignisanzeige, Ping, Port, HTTP, Zertifikat) und
        // die SNMP-Ziele, die dieser Agent abfragen soll (agent-extras.js).
        // P0-5: ein Agent, der auf Freigabe wartet, bekommt nichts davon — die SNMP-Ziele tragen
        // entschlüsselte Communities, die Prüfziele verraten die Umgebung des Kunden.
        // Review: auch ein von Hand in Quarantäne gestellter Agent bekommt keine SNMP-Communities.
        watch: pendingApproval
          ? { services: [], processes: [], probes: [], snmp: [] }
          : agent.status === "quarantined"
            ? { ...(await watchListFor(agent.customer_id)), ...(await agentExtras.watchExtras(pool, agent)), snmp: [] }
            : { ...(await watchListFor(agent.customer_id)), ...(await agentExtras.watchExtras(pool, agent)) },
        // Kap. 96: Selbstupdate-Angebot (signiertes Manifest). Der Agent entscheidet selbst, ob er
        // ihm traut — Signatur, Prüfsumme, Authenticode.
        // Review M2: im Notaus („alles") kein Selbstupdate-Angebot.
        // Nahtstellen R3, B3: kein Selbstupdate an einen Agenten, der nicht aktiv ist (Quarantäne,
        // Freigabe ausstehend) — auch nicht, solange ein Vorfall-Befehl wartet und der Heartbeat ihn
        // deshalb abfragen lässt.
        agentUpdate: halted || agent.status !== "active" ? null : await agentReleases.offerFor(pool, { ...agent, agent_version: version || agent.agent_version }, pv)
          .catch((err) => { console.error("Update-Angebot:", err.message); return null; }),
        quarantined: !incidentWaiting && (agent.status === "quarantined" || (halted && !killWaiting)),
        commandsHalted: halted && !incidentWaiting,
        // Seit Agent 2.7: Quarantäne getrennt vom Notaus. Ein 2.7-Agent fragt bei Notaus weiter ab
        // und führt nur die Gegenmittel aus (lib/command-guard.js ALWAYS_DELIVER); ältere werten
        // weiter "quarantined" aus.
        agentQuarantined: agent.status === "quarantined" && !incidentWaiting,
        scriptsHalted: halt.scripts,
        ...(pendingApproval ? { pendingApproval: true } : {}),
        rotate,
        update: halted || agent.status !== "active" ? null : update,
        // P1-5 (vorbereitet für Agent 2.7, P1-8): Serverzeit, damit der Agent Ablaufzeiten von
        // Befehlen mit dem Versatz zu seiner eigenen Uhr vergleichen kann.
        serverTime: new Date().toISOString(),
        // Agent 2.8 (signierte Befehle, Festlegung §7.2): wer dieser Agent beim Server ist — Maßstab für
        // agent_id/customer_id in signierten Nutzlasten — und der Stand der Vertrauensliste. Ein neuer
        // trustlistEtag lässt den Agenten die Liste sofort holen (Widerruf wirkt nicht erst nach einer Stunde).
        agentId: agent.id,
        customerId: agent.customer_id,
        ...(trustlistEtag ? { trustlistEtag } : {}),
      });
    })
  );

  // --- Update-Auskunft (Sicherheitsbericht 1.3, AP-3) -----------------------------------------
  //
  // Bisher lief der Download der Installationsdatei ausschließlich über den ENROLLMENT-Token
  // (server.js: GET /api/agent/v1/installer/:kind) — ein Token, den ein registrierter Agent gar
  // nicht mehr hat (Config.ClearEnrollmentToken). Der Kanal für ein Selbstupdate existierte also
  // gar nicht. Diese Route schließt ihn mit dem Agent-Credential.
  //
  // Sie liefert bewusst NUR die Auskunft, nicht die Datei: solange EXE und MSI unsigniert sind,
  // darf kein Agent etwas herunterladen und ausführen, was er nicht prüfen kann. sha256 und size
  // sind die Vorbereitung darauf, nicht der Ersatz dafür (siehe docs/betrieb/agent-sicherheit.md).
  app.get(
    "/api/agent/v1/update",
    requireAgent(async (req, res) => {
      const matrix = (await pool.query(`SELECT * FROM rmm_agent_versions WHERE id = 1`)).rows[0] || {};
      const msi = currentMsi();
      if (!msi || !matrix.current_version) return res.json({ update: null });
      res.json({
        update: {
          version: matrix.current_version,
          url: "/api/agent/v1/installer/msi",
          sha256: msi.sha256,
          size: msi.size,
          // Ehrlich und maschinenlesbar: der Agent soll nicht selbst entscheiden müssen, ob er
          // darf, und ein künftiges Update-Modul soll an dieser Stelle hängen bleiben.
          signed: false,
          installable: false,
          reason: "Paket ist nicht signiert — Installation erst nach Code-Signing (Kap. 155.6).",
        },
      });
    })
  );

  // --- Vertrauensliste (Agent 2.8, Signaturformat v1 §1) --------------------------------------
  //
  // Die geltende, offline signierte Liste der Signierschlüssel. Der Server ist nur Bote: der Agent
  // prüft die Signatur selbst gegen seinen eingebauten Release-Schlüssel und nimmt keine ältere Liste
  // an. ETag/If-None-Match → 304 ohne Körper; ohne Liste 404 (der Agent fragt dann in 15 min wieder).
  app.get(
    "/api/agent/v1/trustlist",
    requireAgent(async (req, res) => {
      let t;
      try {
        t = await signing.loadTrust(pool);
      } catch (err) {
        console.error("Vertrauensliste für Agenten:", err.message);
        return res.status(503).json({ error: "Vertrauensliste gerade nicht lesbar." });
      }
      if (!t.list || !t.etag) return res.status(404).json({ error: "Keine Vertrauensliste hochgeladen." });
      res.set("ETag", t.etag);
      res.set("Cache-Control", "no-cache");
      const seen = String(req.get("If-None-Match") || "").split(",").map((s) => s.trim());
      if (seen.includes(t.etag)) return res.status(304).end();
      res.type("application/json").send(JSON.stringify({ trustlist: t.row.body, sig: t.row.sig, signed_at: t.row.signed_at }));
    })
  );

  // --- Abmeldung bei der Deinstallation (Sicherheitsbericht 1.19, AP-5) -----------------------
  //
  // Ohne das blieb ein abgebauter Rechner 'active' in rmm_agents, bis der Offline-Check nach 30
  // Minuten einen Alarm öffnete: aus „abgebaut" wurde dauerhaft „gestört", und irgendwann glaubt
  // niemand mehr den offenen Alarmen.
  //
  // 'disabled', nicht 'revoked': revoked heißt „wir trauen diesem Gerät nicht mehr" und ist eine
  // Entscheidung eines Menschen. Hier sagt das Gerät selbst „ich gehe" — mit einem Credential,
  // das es ohnehin gleich löscht. Beides sperrt gleich hart (agentFromToken lässt nur 'active'
  // und 'quarantined' durch), aber in der Liste steht der richtige Grund.
  app.post(
    "/api/agent/v1/deregister",
    heartbeatBody,
    requireAgent(async (req, res, agent) => {
      await pool.query(`UPDATE rmm_agents SET status = 'disabled' WHERE id = $1`, [agent.id]);
      // Fernsteuerungs-Rechte des abgemeldeten Agenten entziehen (server.js, im Hintergrund).
      if (onAgentLocked) onAgentLocked([agent.id], "abgemeldet");
      // Wartendes wird abgebrochen (wie beim Widerruf in server.js). Ein Befehl, der schon LÄUFT,
      // wird 'expired' und nicht 'cancelled': running → cancelled meldet seit 2.7 nur der Agent
      // selbst, nachdem er den Prozessbaum beendet hat (CANCEL_COMMAND) — was auf einem Rechner
      // losgetreten wurde, nimmt eine Deinstallation nicht zurück.
      const open = await pool.query(
        `UPDATE rmm_commands
            SET status = CASE WHEN status = 'running' THEN 'expired' ELSE 'cancelled' END,
                finished_at = now()
          WHERE agent_id = $1 AND status IN ('held', 'queued', 'delivered', 'running') RETURNING id`,
        [agent.id]
      );
      // Auch die Credentials sofort ungültig — die Überlappung aus der Rotation soll eine
      // Deinstallation nicht um 48 Stunden überleben.
      await pool.query(
        `UPDATE rmm_agent_credentials SET valid_until = now()
          WHERE agent_id = $1 AND (valid_until IS NULL OR valid_until > now())`,
        [agent.id]
      );
      // Agent 2.7: war das die Deinstallation per Befehl (UNINSTALL_AGENT), steht das im Audit —
      // die Abmeldung ist deren eigentliche Abschlussmeldung.
      const byCommand = (await pool.query(
        `SELECT created_by FROM rmm_commands
          WHERE agent_id = $1 AND type = 'UNINSTALL_AGENT' AND created_at > now() - interval '7 days'
            AND status IN ('success', 'running', 'expired')
          ORDER BY created_at DESC LIMIT 1`, [agent.id])).rows[0];
      await logAudit(pool, {
        customerId: agent.customer_id, entityType: "rmm_agents", entityName: agent.hostname,
        action: "deregistered", agentId: agent.id, deviceId: agent.general_device_id || undefined,
        detail: `${byCommand ? `Agent per Befehl deinstalliert (angefordert von ${byCommand.created_by || "?"}) und abgemeldet` : "Agent hat sich bei der Deinstallation abgemeldet"}${open.rowCount > 0 ? `; ${open.rowCount} offene Befehle abgebrochen` : ""}`,
        actor: "agent",
      });
      res.json({ ok: true, cancelledCommands: open.rowCount });
    })
  );

  // --- Befehle abrufen (Kap. 103, 116, 128) ---------------------------------------------------
  //
  // Liefert queued UND delivered: nach einem Netzfehler holt der Agent denselben Befehl noch
  // einmal — und entscheidet anhand seiner lokalen Historie, ob er ihn schon ausgeführt hat
  // (Kap. 129). Abgelaufenes wird hier serverseitig auf expired gesetzt, bevor es je zugestellt
  // werden könnte (Kap. 128).
  app.get(
    "/api/agent/v1/commands",
    requireAgent(async (req, res, agent) => {
      // Quarantäne (Kap. 116) und Notaus (AP-2): leere Liste — beim Long-Poll aber erst nach der
      // Wartezeit, sonst fragt ein Agent bis zu seinem nächsten Heartbeat im Kreis (Review
      // 2026-09-23, Befund 1). Vor dem Ablaufen, damit ein angehaltener Kunde seine Warteschlange
      // behält — wird der Schalter in zehn Minuten zurückgelegt, sollen die Befehle noch da sein.
      // P1-2: der Notaus („alles") lässt PROCESS_LIST/PROCESS_KILL durch, die Stufe „nur Skripte"
      // hält Skripte und Automatik zurück, der Vorlauf eines Massen-Neustarts (not_before) wartet —
      // alles als Bedingung im Zustell-UPDATE (lib/command-guard.js).
      // Re-Audit R1: ein offener Vorfall hält Automatik auch hier zurück (N3); ein Agent in
      // Sicherheits-Quarantäne bekommt nur die Befehle eines Vorfalls (N13).
      const quarantined = agent.status === "quarantined";
      if (quarantined && !commandGuard.incidentReachable(agent)) {
        const hold = Math.min(LONG_POLL_MAX_SECONDS, Math.max(0, parseInt(req.query.wait, 10) || 0));
        if (hold > 0) await new Promise((r) => setTimeout(r, hold * 1000));
        return res.json({ commands: [] });
      }
      const filter = quarantined
        ? commandGuard.quarantineDeliverableSql()
        : commandGuard.deliverableSql(await commandGuard.deliveryState(pool, agent), 3);
      if (!quarantined) {
        await pool.query(POLL_EXPIRE_SQL[0], [agent.id]);
        await pool.query(POLL_EXPIRE_SQL[1], [agent.id, String(commandState.RUNNING_GRACE_MINUTES)]);
      }
      // Long-Poll (wait > 0): nur NEUE Befehle zählen als "es gibt etwas". Bereits zugestellte
      // werden erst nach zwei Minuten noch einmal angeboten — für den Fall, dass die Antwort damals
      // verloren ging. Ohne diese Grenze (Review 2026-09-23, Befund 1) kam ein Werkzeug-Befehl,
      // der gerade läuft und nie "running" meldet, bei jedem Abruf sofort wieder zurück, und der
      // Agent fragte drei Mal pro Sekunde, bis sein Ratenlimit auch Heartbeat und Ergebnisse
      // blockierte. Ohne wait (Agent vor 2.1) bleibt es beim alten Verhalten: alles Offene.
      const wait = Math.min(LONG_POLL_MAX_SECONDS, Math.max(0, parseInt(req.query.wait, 10) || 0));
      const deliver = () => pool.query(
        `UPDATE rmm_commands SET status = 'delivered', delivered_at = now()
          WHERE agent_id = $1 AND expires_at >= now()
            AND (status = 'queued' OR (status = 'delivered' AND ($2::boolean OR delivered_at < now() - interval '2 minutes')))
            AND ${filter.sql}
          RETURNING id, type, params, expires_at, script_version_id, secret_params, customer_id, signature`,
        [agent.id, wait === 0, ...filter.params]
      );
      // Versionsmatrix (signierte Befehle, Format §5): ein Agent vor 2.8 prüft keine Signaturen — in
      // „erzwingen" bekommt er keine signaturpflichtigen Typen, auch keine, die vor dem Umschalten
      // eingereiht wurden. Sie enden hier als fehlgeschlagen, mit Grund. Die Richtlinie wird nur
      // geladen, wenn überhaupt so ein Befehl dabei ist.
      const signatureMatrix = async (list) => {
        if (!list.length || !signing.gateReason({ mode: "enforce", required: true, kind: "command", agentVersion: agent.agent_version })) return list;
        const cls = signing.serverClass(agent);
        const pflichtig = list.filter((c) => commandState.signatureRequired(c.type, cls));
        if (!pflichtig.length) return list;
        // Wirksamer Modus: Richtlinie oder signierter Mindestmodus der Vertrauensliste (Review M3).
        const mode = await signing.effectiveMode(pool, await policyStore.effectiveForAgent(pool, agent));
        if (mode !== "enforce") return list;
        const reason = signing.gateReason({ mode, required: true, kind: "command", agentVersion: agent.agent_version });
        for (const c of pflichtig) {
          await pool.query(
            `UPDATE rmm_commands SET status = 'failed', finished_at = now(), output = $2, secret_params = ''
              WHERE id = $1 AND status = 'delivered'`, [c.id, `Nicht zugestellt: ${reason}`]);
          commandBus.notifyCommand(c.id);
        }
        return list.filter((c) => !pflichtig.includes(c));
      };
      let { rows } = await deliver();
      rows = await signatureMatrix(rows);

      // Long-Poll: nichts da und der Agent darf warten → bis zu 25 s auf einen neuen Befehl
      // warten. Der Wecker (lib/command-bus.js) ist nur eine Abkürzung; nach Ablauf wird ohnehin
      // noch einmal in der Tabelle nachgesehen, ein verlorenes Signal kostet also nur Zeit.
      if (rows.length === 0 && wait > 0) {
        let gone = false;
        res.on("close", () => { if (!res.writableEnded) gone = true; });
        await commandBus.waitForAgent(agent.id, wait * 1000);
        // Hat der Agent inzwischen aufgelegt, NICHT zustellen: sonst stünde ein Befehl auf
        // 'delivered', den niemand bekommen hat (er käme beim nächsten Abruf zwar erneut, aber
        // die Anzeige "zugestellt" wäre bis dahin falsch).
        if (gone) return;
        ({ rows } = await deliver());
        rows = await signatureMatrix(rows);
      }
      const commands = await Promise.all(rows.map(withScript));
      // Kennwörter lokaler Konten (secretsOnce): nach dem Zusammenstellen der Antwort sofort verwerfen.
      const once = rows.filter((c) => commandState.secretsDiscardedOnDelivery(c.type)).map((c) => c.id);
      if (once.length) await pool.query(DISCARD_SECRETS_SQL, [once]);
      res.json({ commands });
    })
  );

  // --- Ergebnis melden (Kap. 127, 130) --------------------------------------------------------
  const MAX_OUTPUT_BYTES = 16 * 1024;
  // Eigene Grenze für Ergebnisse: eine Prozessliste eines Terminalservers mit 60 Sitzungen ist
  // schnell ein paar hundert KB. Mehr als 2 MB nimmt die Route nicht an; gespeichert wird nach
  // der Redaktion höchstens MAX_RESULT_BYTES.
  const MAX_RESULT_BODY_BYTES = 2 * 1024 * 1024;
  const resultBody = express.json({ limit: MAX_RESULT_BODY_BYTES });
  app.post(
    "/api/agent/v1/commands/:id/result",
    agentGate({ endpoint: "result", maxBytes: MAX_RESULT_BODY_BYTES }),
    resultBody,
    withAgent(async (req, res, agent) => {
      const b = req.body || {};
      const resultId = String(b.resultId || "").slice(0, 80);
      // "cancelled"/"expired" seit Agent 2.7 (command-state.js AGENT_RESULT_STATUSES).
      const rawStatus = commandState.AGENT_RESULT_STATUSES.includes(b.status) ? b.status : null;
      if (!resultId || !rawStatus) return res.status(400).json({ error: "resultId und status sind Pflicht." });
      if (!/^[0-9a-f-]{8,64}$/i.test(req.params.id)) return res.status(404).json({ error: "Unbekannter Befehl." });
      // Fremder Agent sieht 404, nicht 403 — kein Orakel, ob eine Befehls-ID existiert.
      const cur = (await pool.query(`SELECT * FROM rmm_commands WHERE id = $1 AND agent_id = $2`, [req.params.id, agent.id])).rows[0];
      if (!cur) return res.status(404).json({ error: "Unbekannter Befehl." });
      const exitCode = Number.isInteger(b.exitCode) ? b.exitCode : null;
      // Agent 2.8: Ergebnis der Signaturprüfung auf dem Gerät (Format §4, Festlegung §7.8). Gespeichert
      // wird es immer, gezeigt ab „warnen". Nur die festen Klassen — alles andere wird ignoriert.
      const sigClass = signatureVerify.CLASSES.includes(b.signature) ? b.signature : null;
      // Warnung statt Fehlschlag (vorbereitet für die nächste signierte Agent-Version, siehe
      // command-state.js normalizeResultStatus): ein alter Agent meldet ein Skript mit Exitcode 1
      // weiterhin als "failed" — die Skriptbibliothekskonvention (docs/module/doku.md) macht
      // daraus hier serverseitig "warning". Ein neuer Agent meldet "warning" schon selbst; das ist
      // dann ein reines Durchreichen.
      const next = commandState.normalizeResultStatus(cur.type, rawStatus, exitCode);
      // Gleiche resultId noch einmal (Wiederholung nach Timeout): nichts ändern, freundlich bestätigen.
      if (cur.result_id && cur.result_id === resultId && cur.status === next) return res.json({ ok: true, duplicate: true });
      if (!commandState.canTransition(cur.status, next)) {
        return res.status(409).json({ error: `Übergang ${cur.status} → ${next} nicht erlaubt.` });
      }
      // AP-10: erst redigieren, dann kürzen. Andersherum könnte das Abschneiden ein Muster
      // zerreißen ("password=ge" + Rest weg) und die Redaktion liefe ins Leere.
      const output = commandState.redactOutput(String(b.output || "")).slice(0, MAX_OUTPUT_BYTES);
      // Strukturierte Daten nur für Typen, die welche liefern sollen (Katalog: result: true), und
      // nur mit dem Endergebnis. Zu groß heißt: weglassen und das im Text sagen — ein halbes JSON
      // wäre schlimmer als keins.
      const def = commandState.commandDef(cur.type);
      let data = null;
      let note = "";
      if (def && def.result && next !== "running" && b.data !== undefined && b.data !== null) {
        const json = JSON.stringify(commandState.redactData(b.data));
        if (json.length <= commandState.MAX_RESULT_BYTES) data = json;
        else note = `\n[Ergebnis mit ${Math.round(json.length / 1024)} KB zu groß — nicht gespeichert]`;
      }
      await pool.query(
        `UPDATE rmm_commands
            SET status = $1, exit_code = $2, output = $3, result_id = $4, result = COALESCE($6::jsonb, result),
                finished_at = CASE WHEN $1 <> 'running' THEN now() ELSE finished_at END,
                -- Geheime Parameter werden nach dem Abschluss nicht mehr gebraucht (Kap. 88).
                secret_params = CASE WHEN $1 <> 'running' THEN '' ELSE secret_params END,
                signature_state = COALESCE($7, signature_state)
          WHERE id = $5`,
        [next, exitCode, (output + note).slice(0, MAX_OUTPUT_BYTES), resultId, cur.id, data, sigClass]
      );
      await pool.query(`UPDATE rmm_agents SET last_seen_at = now() WHERE id = $1`, [agent.id]);
      // In „erzwingen" abgelehnt (Agent 2.8: failed, Exitcode 7, „Signatur: <Klasse> — …"): Verlauf und
      // Ereignis rmm.signature_rejected — ein abgelehnter Befehl ist ein Sicherheitssignal.
      if (next === "failed" && sigClass && sigClass !== "ok" && exitCode === 7 && /^Signatur:/.test(output)) {
        await signing.noteAgentRejection(pool, { agent, command: cur, cls: sigClass, reason: output.slice(0, 300), logAudit });
      }
      if (next !== "running") {
        commandBus.notifyCommand(cur.id);
        metrics.inc("agent_command_results_total", next);
        // Ereignis command.finished (Paket api-rmm): nur Befehle von Menschen, ohne Ausgabe; nicht abgewartet.
        require("../lib/doku-events").commandFinished(pool, agent, { ...cur, status: next, exit_code: exitCode }, { def });
        // Gehört der Befehl zu einem Job, geht es für dieses Gerät mit dem nächsten Schritt weiter.
        // Scheitert das hier, holt es der Minutenlauf (job-engine.tick) nach.
        if (cur.job_run_id) {
          await jobEngine.onCommandFinished(pool, { ...cur, status: next }, { logAudit })
            .catch((err) => console.error("Job weiterschalten:", err.message));
        }
        // Automatik-Regel (Migration 075): der nächste Schritt des Laufs; Verpasstes holt tick() nach.
        if (cur.automation_run_id) {
          await require("../lib/automation-engine").onCommandFinished({ ...cur, status: next })
            .catch((err) => console.error("Automatik weiterschalten:", err.message));
        }
        // Windows Update (Kap. 90): Suchergebnis und Installationsergebnis in die Patchliste.
        try {
          if (cur.type === "PATCH_SCAN" && next === "success") await patchEngine.ingestScan(pool, agent, b.data);
          if (cur.type === "PATCH_INSTALL") await patchEngine.ingestInstall(pool, agent, { ...cur, status: next, output }, b.data);
          if (cur.type === "REMOTE_INSTALL" || cur.type === "REMOTE_UNINSTALL") await remoteRoutes.ingestResult(pool, agent, cur, next, b.data);
          if (cur.type === "NETWORK_SCAN" && next === "success") await networkRoutes.ingestScan(pool, agent, cur, b.data);
          // Agent 2.6: Neustart-Rückfrage, Softwarebestand
          if (cur.type === "REBOOT_PROMPT") await require("./reboot-requests").ingestResult(pool, agent, cur, next, b.data);
          if (cur.type === "SOFTWARE_LIST" && next === "success") {
            await require("./software-inventory").ingestList(pool, agent, b.data);
            afterInventory(agent);
          }
          if (cur.type === "SOFTWARE_UPGRADES" && next === "success") await require("./software-inventory").ingestUpgrades(pool, agent, b.data);
          // Software-Updates als Richtlinie (swupdate-engine.js): Stand je Paket und Ergebnis je
          // Aktualisierung — auch für von Hand angestoßene WINGET_UPGRADE am Gerät.
          if (cur.type === "SOFTWARE_UPGRADES" && next === "success") await require("./swupdate-engine").ingestScan(pool, agent, b.data);
          if (cur.type === "WINGET_UPGRADE" && next !== "running") {
            await require("./swupdate-engine").ingestResult(pool, agent, { ...cur, status: next, output, exit_code: exitCode }, { logAudit });
          }
          // Backup-Überwachung (backup-engine.js, Welle 2): nur die eigene Abfrage des Agenten
          // (rmm_backup_agents.last_command_id) wird ausgewertet — Jobs, Läufe, Ampel, Alarme.
          if (cur.type === "RUN_SCRIPT" && next !== "running") {
            await require("./backup-engine").ingestIfOwn(pool, agent, { ...cur, status: next, output, exit_code: exitCode }, { logAudit });
            // Virenschutz-Überwachung (av-engine.js, Welle 4): ebenso nur die eigene Abfrage.
            await require("./av-engine").ingestIfOwn(pool, agent, { ...cur, status: next, output, exit_code: exitCode }, { logAudit });
          }
          // Ohne WinGet (Server, LTSC) scheitert die Abfrage dauerhaft — trotzdem als geprüft vermerken,
          // sonst reiht der Tagestakt sie alle 6 Stunden neu ein.
          if (cur.type === "SOFTWARE_UPGRADES" && next === "failed") await pool.query(`UPDATE rmm_agents SET upgrades_scanned_at = now() WHERE id = $1`, [agent.id]);
          // Agent 2.7: Abschlussmeldungen für Abbruch und Deinstallation (agent-lifecycle.js).
          if (cur.type === "CANCEL_COMMAND" || cur.type === "UNINSTALL_AGENT") {
            await agentLifecycle.ingestResult(pool, agent, cur, next, { output, data: b.data, logAudit });
          }
          // Vorfall-Modus (P1-1): Beweise in die Zeitleiste kopieren, Stand der Isolierung nachführen.
          if (cur.source === "incident") await require("../lib/incidents").ingestResult(pool, { ...cur, exit_code: exitCode }, next, output, data, { logAudit });
        } catch (err) {
          console.error("Patchergebnis übernehmen:", err.message);
        }
      }
      // Lesende Werkzeuge (audit: "read") protokollieren nur Fehlschläge — das Anlegen steht
      // ohnehin im Audit, und "Prozessliste geliefert" fünfmal pro Minute sagt niemandem etwas.
      //
      // Automatisch angelegte Wiederholungen — Prüfskripte (source 'check') und lesende Befehle,
      // die kein Mensch angestoßen hat (Patch-Suche, Softwarebestand) — nur bei Statuswechsel
      // (Tiefe-Runde P0-1). Ein Server ohne WinGet meldet sonst viermal am Tag denselben Fehlschlag.
      let audit = next !== "running" && (next === "failed" || !def || def.audit !== "read");
      let change = "";
      const repeating = cur.source === "check" || (def && def.audit === "read" && AUTO_READ_SOURCES.has(cur.source));
      if (audit && repeating) {
        const c = await checkResultChanged(pool, cur, next);
        audit = c.changed;
        if (c.prev) change = `, vorher ${c.prev}`;
      }
      if (audit) {
        await logAudit(pool, {
          customerId: agent.customer_id, entityType: "rmm_commands", entityName: agent.hostname,
          action: `command-${next}`, agentId: agent.id, deviceId: agent.general_device_id || undefined,
          detail: `${cur.type} (${String(cur.id).slice(0, 8)}) exit=${exitCode ?? "–"}${cur.source === "check" ? ` [Prüfskript${change}]` : change}`,
          // "warning" gilt für das Audit als "ok" (docs/module/doku.md: Warnung ist kein
          // Fehlschlag) — nur "failed" ist hier "error".
          actor: "agent", result: next === "failed" ? "error" : "ok",
        });
      }
      res.json({ ok: true });
    }),
    bodyErrors("result", MAX_RESULT_BODY_BYTES)
  );

  // Für die weiteren Agent-Kanäle (Dateiübertragung, Live-Terminal): dieselbe Anmeldung,
  // dieselbe Ratenbegrenzung, derselbe Umgang mit gesperrten Agenten und gelöschten Kunden.
  return { requireAgent };
}

// --- Massenwiderruf je Enrollment-Profil (Sicherheitsbericht 1.9, AP-8) ----------------------
//
// Der Fall: ein Enrollment-Token ist abgeflossen (MSI lag zu lange auf einer Kundenfreigabe, ein
// Paket ist in falsche Hände geraten). Heute müsste jeder damit registrierte Agent einzeln gesperrt
// werden; rmm_agents.profile_id weiß längst, welche das sind.
//
// Bewusst als Funktion und nicht als Route: die Route gehört nach server.js (Recht
// rmm.agent.revoke, Pflicht-Begründung im Audit) und damit in eine andere Dateihoheit. Sie ruft
// diese Funktion zweimal auf — einmal mit dryRun für die Vorschau („37 Agenten betroffen", dasselbe
// Muster wie /api/rmm/groups/preview), einmal ohne für die Ausführung.
//
// dryRun führt KEINE Änderung aus und liefert dieselbe Liste, die danach gesperrt würde — sonst
// zeigte die Vorschau etwas anderes als die Ausführung tut.
async function revokeAgentsByProfile(pool, profileId, { dryRun = false } = {}) {
  const id = Number(profileId);
  if (!Number.isInteger(id) || id <= 0) return { total: 0, agents: [], dryRun: dryRun === true };

  const affected = await pool.query(
    `SELECT a.id, a.hostname, a.customer_id, a.general_device_id, a.status, a.last_seen_at
       FROM rmm_agents a
      WHERE a.profile_id = $1 AND a.status <> 'revoked'
      ORDER BY a.hostname`,
    [id]
  );
  const agents = affected.rows;
  if (dryRun || agents.length === 0) return { total: agents.length, agents, dryRun: dryRun === true };

  const ids = agents.map((a) => a.id);
  await pool.query(`UPDATE rmm_agents SET status = 'revoked', revoked_at = now() WHERE id = ANY($1::int[])`, [ids]);
  // Wie beim Einzelwiderruf (server.js): was noch wartet, wird abgebrochen, damit ein später neu
  // registrierter Agent nichts Altes vorfindet.
  const cancelled = await pool.query(
    `UPDATE rmm_commands
        SET status = CASE WHEN status = 'running' THEN 'expired' ELSE 'cancelled' END,
            finished_at = now()
      WHERE agent_id = ANY($1::int[]) AND status IN ('held', 'queued', 'delivered', 'running') RETURNING id`,
    [ids]
  );
  await pool.query(
    `UPDATE rmm_agent_credentials SET valid_until = now()
      WHERE agent_id = ANY($1::int[]) AND (valid_until IS NULL OR valid_until > now())`,
    [ids]
  );
  return { total: agents.length, agents, cancelledCommands: cancelled.rowCount, dryRun: false };
}

module.exports = {
  LONG_POLL_MAX_SECONDS, POLL_EXPIRE_SQL, DISCARD_SECRETS_SQL, ENDPOINT_LIMITS, normalizeWatch, invalidateWatchCache,
  register, newToken, isEnrollmentToken, sha256, normalizeDisks, collectedAtOrNull, revokeAgentsByProfile,
  CREDENTIAL_MAX_AGE_DAYS, CREDENTIAL_OVERLAP_HOURS,
};
