// Interne Endpunkte für das Kundenportal (App `portal`), Spec
// docs/superpowers/specs/2026-09-24-kundenportal-design.md §1.2, Schritt 1.
//
// Eigenes Geheimnis PORTAL_API_SECRET: server.js prüft es für /api/internal/portal/* VOR der
// allgemeinen X-Internal-Auth-Sperre (CUSTOMERS_INTERNAL_SECRET) und lässt CUSTOMERS_INTERNAL_SECRET
// hier nie durch (siehe server.js). Ein kompromittiertes Portal bekommt über diesen Router NIE
// mehr als: Login-Kandidaten zu einer eingegebenen Adresse, den eigenen Kontakt-/Kundendatensatz
// beim Live-Check, das Kundenlogo — nie den ganzen Kundenstamm, nie Schreibzugriff.
//
// Felder-Whitelist: jede Antwort listet hier ausdrücklich, was sie enthält — alles andere aus der
// Zeile wird nie gemappt, auch wenn ein Feld später an contacts/customers dazukäme.
"use strict";
const express = require("express");
const crypto = require("crypto");
const { normalizeEmail } = require("./normalize");
const logos = require("./customer-logos");
const portalContext = require("@emha/stack-core/portal-context");
const portalSections = require("./portal-sections");
const { nextVersion, logChange } = require("./db");

const EMAIL_MAX = 254;
const PORTAL_CONTEXT_SECRET = process.env.PORTAL_CONTEXT_SECRET || "";

function sha256Hex(s) {
  return crypto.createHash("sha256").update(String(s), "utf8").digest("hex");
}

function createPortalInternalRouter({ db, contextSecret = PORTAL_CONTEXT_SECRET }) {
  const router = express.Router();
  router.use(express.json({ limit: "8kb" }));

  // EIN Fragment für "ist dieser Kontakt gerade portal-berechtigt" — Kandidatenliste und
  // Live-Check (GET /contacts/:id) benutzen dieselbe Bedingung, damit sie nie auseinanderdriften.
  const ELIGIBLE_SQL = `
    c.deleted_at IS NULL AND c.portal_access IN ('own','all')
    AND cu.deleted_at IS NULL AND cu.merged_into IS NULL AND cu.status = 'aktiv' AND cu.portal_enabled = 1
  `;

  const candidatesStmt = db.prepare(
    `SELECT c.id AS contactId, c.customer_id AS customerId, cu.name AS customerName
       FROM contacts c JOIN customers cu ON cu.id = c.customer_id
      WHERE c.email IS NOT NULL AND lower_u(c.email) = ? AND ${ELIGIBLE_SQL}
      ORDER BY cu.name COLLATE NOCASE ASC`
  );

  const contactWithCustomerStmt = db.prepare(
    `SELECT c.id, c.customer_id, c.name, c.email, c.phone, c.mobile, c.portal_notify, c.deleted_at, c.portal_access,
            cu.name AS customer_name, cu.number AS customer_number, cu.status AS customer_status,
            cu.deleted_at AS customer_deleted_at, cu.merged_into AS customer_merged_into,
            cu.portal_enabled AS customer_portal_enabled, cu.portal_enabled_at AS customer_portal_enabled_at,
            cu.portal_sections_json AS customer_portal_sections_json
       FROM contacts c JOIN customers cu ON cu.id = c.customer_id
      WHERE c.id = ?`
  );

  // POST /login-candidates {email} → {candidates:[{contactId, customerId, customerName}]}. Immer
  // 200 mit ggf. leerer Liste (nie 404) — der Aufrufer (portal) baut daraus die immer gleiche
  // "202, gleicher Text"-Antwort und darf über diese Route selbst nicht erkennen können, ob die
  // Adresse überhaupt existiert.
  router.post("/login-candidates", (req, res) => {
    const email = normalizeEmail((req.body || {}).email);
    if (!email || email.length > EMAIL_MAX) return res.json({ candidates: [] });
    res.set("Cache-Control", "no-store");
    res.json({ candidates: candidatesStmt.all(email) });
  });

  // GET /contacts/:id → Live-Check bei jeder Portal-Anfrage (Spec §2.4). 404 bei jeder Form von
  // "nicht mehr gültig" (gelöscht, Zugang "kein", Kunde inaktiv/Papierkorb/zusammengeführt/Portal
  // aus) — der Aufrufer unterscheidet das nicht, jede dieser Zeilen bedeutet "Sitzung sperren".
  router.get("/contacts/:id", (req, res) => {
    const row = contactWithCustomerStmt.get(req.params.id);
    res.set("Cache-Control", "no-store");
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const eligible =
      !row.deleted_at &&
      (row.portal_access === "own" || row.portal_access === "all") &&
      !!row.customer_portal_enabled &&
      !row.customer_deleted_at &&
      !row.customer_merged_into &&
      row.customer_status === "aktiv";
    if (!eligible) return res.status(404).json({ error: "Nicht gefunden" });
    // Review 2026-09-24, Befund 2: EINE kurzlebige, HMAC-signierte Bestätigung statt der früheren
    // Klartext-Header — trägt central_id-Kennungen (nicht die lokalen customers/contacts-IDs, die
    // kennt nur diese Datenbank), den Zugriffsumfang und den Stichtag (Befund 1). Ohne
    // PORTAL_CONTEXT_SECRET (fehlkonfiguriert) gibt es keinen Kontext -- portal kann dann nichts
    // mehr bei tickets abrufen, statt mit einem Klartext-Ersatz weiterzumachen.
    const scope = row.portal_access === "all" ? "all" : "own";
    // P9 portal-eins: freigeschaltete Abschnitte (Vorgabe keine). Signiert für die Ziel-Apps, die
    // sie selbst prüfen; im Klartext unten NUR für die Navigation des Portals.
    const sections = portalSections.enabledKeys(portalSections.parse(row.customer_portal_sections_json));
    const context = portalContext.sign(
      {
        contactCentralId: row.id,
        customerCentralId: row.customer_id,
        scope,
        portalEnabledAt: row.customer_portal_enabled_at || null,
        // Kundenportal Schritt 3: tickets braucht den Kontaktnamen als Autor einer Portal-Antwort
        // ("Autor = Kontaktname") -- reist NUR in dieser kurzlebigen, signierten Nutzlast mit.
        name: row.name || null,
        // Bugfix 2026-09-24, Befund 4: dieselbe Regel fuer die E-Mail -- ein im Portal angelegtes
        // Ticket braucht Melder/Melder-E-Mail, nie aus dem Rumpf, nur von hier.
        email: row.email || null,
        sections,
      },
      contextSecret
    );
    res.json({
      contactId: row.id,
      customerId: row.customer_id,
      name: row.name,
      emailHash: row.email ? sha256Hex(normalizeEmail(row.email)) : null,
      access: row.portal_access,
      // Tiefe-Runde portal-inhalte („Mein Profil“): die eigenen Angaben des Kontakts -- nur für
      // genau diesen, gerade geprüften Kontakt, nie für andere.
      profile: { email: row.email || null, phone: row.phone || null, mobile: row.mobile || null, notify: row.portal_notify !== 0 },
      sections,
      context,
      customer: {
        id: row.customer_id,
        name: row.customer_name,
        number: row.customer_number,
        portalEnabled: !!row.customer_portal_enabled,
        portalEnabledAt: row.customer_portal_enabled_at || null,
        status: row.customer_status,
        deleted: !!row.customer_deleted_at,
        mergedInto: row.customer_merged_into || null,
      },
    });
  });

  // PATCH /contacts/:id/profile {name?, phone?, mobile?, notify?} — „Mein Profil“ im Kundenportal
  // (Tiefe-Runde portal-inhalte). Der EINZIGE schreibende Portal-Weg in customers, deshalb doppelt
  // gebunden: PORTAL_API_SECRET (server.js) UND ein von customers selbst ausgestellter, gerade
  // gültiger Kontext (X-Portal-Context), dessen Kontakt genau :id ist -- ein kompromittiertes Portal
  // kann so nur den Kontakt ändern, der gerade angemeldet ist, und nur diese vier Felder. E-Mail,
  // Zugang, Rolle und Kunde sind hier nie änderbar. Jede Änderung steht im Protokoll der Kundenakte.
  const PHONE_RE = /^[0-9+()/.\- ]*$/;
  function profileValue(body) {
    const b = body && typeof body === "object" ? body : {};
    const out = {};
    if (b.name !== undefined) {
      const name = typeof b.name === "string" ? b.name.replace(/\s+/g, " ").trim() : "";
      if (!name) return { error: "Bitte einen Namen angeben." };
      if (name.length > 160 || /[\u0000-\u001f\u007f]/.test(name)) return { error: "Der Name ist zu lang oder enthält ungültige Zeichen." };
      out.name = name;
    }
    for (const key of ["phone", "mobile"]) {
      if (b[key] === undefined) continue;
      if (b[key] !== null && typeof b[key] !== "string") return { error: "Ungültige Telefonnummer." };
      const v = String(b[key] || "").trim();
      if (v.length > 40 || !PHONE_RE.test(v)) return { error: "Telefonnummern dürfen nur Ziffern, Leerzeichen und + ( ) / - . enthalten (höchstens 40 Zeichen)." };
      out[key] = v || null;
    }
    if (b.notify !== undefined) {
      if (typeof b.notify !== "boolean") return { error: "Ungültige Angabe zu Benachrichtigungen." };
      out.notify = b.notify;
    }
    return { value: out };
  }
  router.patch("/contacts/:id/profile", (req, res) => {
    res.set("Cache-Control", "no-store");
    const ctx = portalContext.verify(req.header("X-Portal-Context"), contextSecret);
    if (!ctx || ctx.contactCentralId !== req.params.id) return res.status(404).json({ error: "Nicht gefunden" });
    const row = contactWithCustomerStmt.get(req.params.id);
    const eligible = row && !row.deleted_at && (row.portal_access === "own" || row.portal_access === "all") && !!row.customer_portal_enabled
      && !row.customer_deleted_at && !row.customer_merged_into && row.customer_status === "aktiv" && row.customer_id === ctx.customerCentralId;
    if (!eligible) return res.status(404).json({ error: "Nicht gefunden" });
    const v = profileValue(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const changes = [];
    const sets = [];
    const params = [];
    if (v.value.name !== undefined && v.value.name !== row.name) { sets.push("name = ?"); params.push(v.value.name); changes.push("Name"); }
    if (v.value.phone !== undefined && v.value.phone !== (row.phone || null)) { sets.push("phone = ?"); params.push(v.value.phone); changes.push("Telefon"); }
    if (v.value.mobile !== undefined && v.value.mobile !== (row.mobile || null)) { sets.push("mobile = ?"); params.push(v.value.mobile); changes.push("Mobil"); }
    if (v.value.notify !== undefined && v.value.notify !== (row.portal_notify !== 0)) {
      sets.push("portal_notify = ?"); params.push(v.value.notify ? 1 : 0);
      changes.push(v.value.notify ? "Mail-Benachrichtigungen an" : "Mail-Benachrichtigungen aus");
    }
    if (sets.length) {
      const now = Date.now();
      db.transaction(() => {
        db.prepare(`UPDATE contacts SET ${sets.join(", ")}, updated_at = ?, version = ? WHERE id = ?`).run(...params, now, nextVersion(db), row.id);
        logChange(db, row.customer_id, { actor: `Kundenportal: ${v.value.name || row.name}`.slice(0, 200), app: "portal", ts: now, summary: `Ansprechpartner hat im Kundenportal geändert: ${changes.join(", ")} (${row.name})` });
      })();
    }
    const fresh = contactWithCustomerStmt.get(row.id);
    res.json({ ok: true, changed: changes, name: fresh.name, profile: { email: fresh.email || null, phone: fresh.phone || null, mobile: fresh.mobile || null, notify: fresh.portal_notify !== 0 } });
  });

  // GET /customers/:id/logo — nur solange Portal für den Kunden aktiv ist (kein genereller
  // Logo-Zugriff wie der customers-interne Pfad für die übrigen Apps).
  router.get("/customers/:id/logo", (req, res) => {
    const row = db.prepare("SELECT portal_enabled, deleted_at, merged_into FROM customers WHERE id = ?").get(req.params.id);
    if (!row || !row.portal_enabled || row.deleted_at || row.merged_into) return res.status(404).end();
    const logo = logos.resolveForApps(db, req.params.id);
    if (!logo) return res.status(404).end();
    res.set("Content-Type", logo.type);
    res.set("Cache-Control", "private, max-age=300");
    res.set("X-Content-Type-Options", "nosniff");
    res.send(logo.data);
  });

  return router;
}

module.exports = { createPortalInternalRouter };
