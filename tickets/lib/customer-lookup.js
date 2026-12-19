// Zuordnung „Absender-E-Mail → Kunde" für den E-Mail-Eingang. Bewusst eine eigene Datei mit
// genau einer öffentlichen Funktion (jetzt async): `lookupCustomerByEmail(db, email, opts)`.
//
// Reihenfolge (erste Fundstelle gewinnt):
//   0. zentraler Kundenstamm (`GET /api/internal/lookup?email=`) — nur wenn `opts.secret` gesetzt
//      ist; der Dienst kennt auch Ansprechpartner-Adressen, die tickets selbst nie gesehen hat.
//      Der Treffer ist eine central_id; die passende lokale Zeile wird über `central_id` gesucht
//      und, falls tickets sie noch nie gepullt hat, per `opts.pull()` einmal nachgezogen.
//   1. exakte Kontakt-E-Mail eines Kunden (lokal)
//   2. Melder-E-Mail aus der Ticket-Historie (jüngstes Ticket, lokal)
//   3. gleiche E-Mail-Domain wie die Kontakt-E-Mail genau eines Kunden (lokal)
// Mehrdeutige Domain-Treffer (zwei Kunden, gleiche Domain) gelten als kein Treffer — lieber
// „Unzugeordnet" und eine Sichtprüfung als das falsche Kundenkonto.
//
// Ist der Kundenstamm nicht erreichbar, kein Secret konfiguriert oder liefert er keinen Treffer,
// läuft die lokale Suche unverändert wie bisher — E-Mail-Zuordnung bleibt also auch ohne
// Kundenstamm voll funktionsfähig.
const { serviceFetch, canCall } = require("@emha/stack-core/service-auth");

const GENERIC_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "web.de", "gmx.de", "gmx.net", "gmx.at", "gmx.ch",
  "t-online.de", "outlook.com", "outlook.de", "hotmail.com", "hotmail.de", "live.de",
  "yahoo.com", "yahoo.de", "icloud.com", "me.com", "aol.com", "freenet.de", "posteo.de", "mailbox.org",
]);

function normalizeEmail(email) {
  if (typeof email !== "string") return "";
  const trimmed = email.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254 || !trimmed.includes("@")) return "";
  return trimmed;
}

function domainOf(email) {
  const at = email.lastIndexOf("@");
  return at === -1 ? "" : email.slice(at + 1);
}

// Ein Aufruf des zentralen Kundenstamms. Netzfehler, Zeitüberschreitung, 404 (kein Treffer) oder
// eine Antwort ohne verwertbaren Kunden liefern still `null` — der Aufrufer fällt dann auf die
// lokale Suche zurück, nie auf einen Fehler.
async function lookupCentral(addr, { baseUrl, fetchImpl, timeoutMs = 3000 } = {}) {
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || "http://customers:3000").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("customers", `${root}/api/internal/lookup?email=${encodeURIComponent(addr)}`, {
      fetch: doFetch,
      iss: "tickets",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    const centralId = data && data.customer && data.customer.id;
    return centralId ? { centralId } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Liefert { customerId, source } oder null. `source` sagt, welcher Schritt getroffen hat — das
// steht später im Verlauf des Tickets und macht eine falsche Zuordnung erklärbar.
//
// opts: { baseUrl, fetchImpl, pull, timeoutMs } — alle optional; ohne eigenen Dienst-Schlüssel
// (isReady) wird die zentrale Suche komplett übersprungen (kein Netzaufruf), die lokale Suche läuft wie bisher.
async function lookupCustomerByEmail(db, email, opts = {}) {
  const addr = normalizeEmail(email);
  if (!addr) return null;

  if (canCall("customers")) {
    const central = await lookupCentral(addr, opts);
    if (central) {
      let local = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(central.centralId);
      if (!local && typeof opts.pull === "function") {
        // Kundenstamm kennt ihn, tickets hat ihn lokal noch nie gesehen: einmal nachziehen statt
        // bis zum nächsten planmäßigen Abgleich (60 s) zu warten.
        try { await opts.pull(); } catch { /* Fehler beim Nachziehen: lokale Suche greift unten weiter */ }
        local = db.prepare("SELECT id FROM customers WHERE central_id = ?").get(central.centralId);
      }
      if (local) return { customerId: local.id, source: "zentral" };
    }
  }

  const byContact = db
    .prepare("SELECT id, name, contact_name FROM customers WHERE contact_email IS NOT NULL AND LOWER(contact_email) = ? ORDER BY id ASC LIMIT 1")
    .get(addr);
  if (byContact) return { customerId: byContact.id, customerName: byContact.name, contactName: byContact.contact_name, source: "kontakt" };

  const byHistory = db
    .prepare(
      `SELECT t.customer_id AS id, c.name AS name, t.reporter_name AS contact_name
         FROM tickets t JOIN customers c ON c.id = t.customer_id
        WHERE t.deleted_at IS NULL AND t.reporter_email IS NOT NULL AND LOWER(t.reporter_email) = ?
        ORDER BY t.created_at DESC, t.id DESC LIMIT 1`
    )
    .get(addr);
  if (byHistory) return { customerId: byHistory.id, customerName: byHistory.name, contactName: byHistory.contact_name, source: "historie" };

  const domain = domainOf(addr);
  if (domain && !GENERIC_DOMAINS.has(domain)) {
    const byDomain = db
      .prepare("SELECT id, name, contact_name FROM customers WHERE contact_email IS NOT NULL AND LOWER(contact_email) LIKE ? ORDER BY id ASC LIMIT 2")
      .all(`%@${domain}`);
    if (byDomain.length === 1) {
      return { customerId: byDomain[0].id, customerName: byDomain[0].name, contactName: byDomain[0].contact_name, source: "domain" };
    }
  }
  return null;
}

module.exports = { lookupCustomerByEmail, normalizeEmail, domainOf, GENERIC_DOMAINS };
