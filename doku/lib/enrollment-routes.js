// Enrollment-Token verwalten (Technikerseite): Liste und Ausstellen je Kunde. Aus server.js hierher
// gezogen (Paket H1 „Härtung klein“ 2026-10-02), damit Prüfung und Antwort ohne den ganzen Server
// testbar sind (lib/enrollment-routes.test.js). Widerrufen, Freigabe-Modus, „Token geleakt“ und die
// Pakete bleiben in server.js.
//
// Der Token bestimmt, welchem Kunden und Standort sich ein Gerät zuordnet. Ihn auszustellen ist damit
// eine Rechtevergabe und keine Kleinigkeit — deshalb rmm.enrollment.manage, und deshalb wird jede
// Ausstellung auditiert. Seit H1 ist die Gültigkeit Pflicht (1–90 Tage, Vorgabe 30), geprüft als
// eigener, ablehnender Schritt VOR jedem Schreibvorgang (lib/enrollment-expiry.js); die Datenbank
// erzwingt dasselbe noch einmal (Trigger aus Migration 068).
"use strict";

const expiry = require("./enrollment-expiry");
const { isValidId } = require("../id-param");

const NAME_MAX = 120;

// Ablehnende Prüfung des Formulars (ohne Datenbank). Liefert { value } oder { error }.
function validateCreate(body) {
  const b = body && typeof body === "object" ? body : {};
  const days = expiry.validateExpiryDays(b.expiresInDays);
  if (days.error) return { error: days.error };
  if (b.name !== undefined && b.name !== null && typeof b.name !== "string") return { error: "Name als Text erwartet." };
  const name = String(b.name || "").trim().slice(0, NAME_MAX) || "Standard";
  let locationId = null;
  if (b.locationId !== undefined && b.locationId !== null && b.locationId !== "") {
    const n = Number(b.locationId);
    if (!Number.isInteger(n) || n <= 0) return { error: "Standort ist ungültig." };
    locationId = n;
  }
  let maxUses = null;
  if (b.maxUses !== undefined && b.maxUses !== null && b.maxUses !== "") {
    const n = Number(b.maxUses);
    if (!Number.isInteger(n) || n <= 0 || n > 100000) return { error: "Höchstzahl der Nutzungen muss eine ganze Zahl über 0 sein." };
    maxUses = n;
  }
  if (b.autoApprove !== undefined && typeof b.autoApprove !== "boolean") return { error: "autoApprove (true/false) erwartet." };
  // P0-5: neue Agenten warten standardmäßig auf Freigabe. Nur ausdrücklich true schaltet das ab.
  return { value: { days: days.value, name, locationId, maxUses, autoApprove: b.autoApprove === true } };
}

// Restzeit als Wort an jede Zeile hängen (Liste, Agent-Lebenszyklus). Rechnet nach Berliner
// Kalendertag, damit Liste, Attention und Fristen dieselbe Zahl zeigen.
function withExpiry(row, now = Date.now()) {
  const info = expiry.expiryInfo(row.expires_at, now);
  return Object.assign(row, { days_left: info.daysLeft, expiry_word: info.word, expired: info.expired });
}

function register(app, deps) {
  const {
    pool, requirePermission, rateLimit, currentUser, logAudit, encryptField, fieldAad, agentApi, enrollGuard, packageAvailability,
    now = () => Date.now(),
  } = deps;

  app.get("/api/customers/:id/enrollment-profiles", async (req, res) => {
    // Befund 1: die Liste selbst enthält keinen Token, aber sehr wohl, welche Zugänge es gibt,
    // wie oft sie benutzt wurden und wie sie heißen. Mindestens rmm.view — die Dateien darunter
    // (msi/package/script) verlangen das deutlich schwerere rmm.enrollment.manage.
    if (!requirePermission(req, res, "rmm.view")) return;
    // Die Form der ID prüft die Route selbst (Nachbesserung Welle G): app.param in server.js fängt sie zwar schon ab, doch ein Text
    // wie „abc“ darf auch ohne diese zentrale Prüfung nie bis in die Abfrage (und als 500) durchkommen.
    if (!isValidId(req.params.id)) return res.status(400).json({ error: "Ungültige ID" });
    const { rows } = await pool.query(
      `SELECT p.id, p.name, p.location_id, p.enabled, p.expires_at, p.max_uses, p.use_count,
              p.last_used_at, p.revoked_at, p.created_by, p.created_at, p.auto_approve, p.purpose, p.token_hash, p.token_enc, p.customer_id,
              COALESCE(l.name, '') AS location_name,
              (SELECT count(*) FROM rmm_agents a WHERE a.profile_id = p.id) AS agent_count
         FROM rmm_enrollment_profiles p
         LEFT JOIN locations l ON l.id = p.location_id
        WHERE p.customer_id = $1
        ORDER BY p.created_at DESC`,
      [req.params.id]
    );
    // Rollout-Fortschritt (Tiefen-Audit A8, P0-5): letzte 24 h, wartend, abgewiesen (429).
    const stats = await enrollGuard.profileStats(pool, rows.map((r) => r.id));
    const t = now();
    for (const r of rows) {
      const st = stats.get(r.id) || { last24h: 0, pending: 0 };
      const rej = enrollGuard.rejectedFor(r.token_hash);
      Object.assign(r, { enrolled_24h: st.last24h, pending: st.pending, rejected_429: rej ? rej.n : 0 }, packageAvailability(r));
      withExpiry(r, t);
      delete r.token_hash;
      delete r.token_enc;
    }
    res.json({ items: rows, limits: { minDays: expiry.MIN_DAYS, maxDays: expiry.MAX_DAYS, defaultDays: expiry.DEFAULT_DAYS } });
  });

  app.post("/api/customers/:id/enrollment-profiles", rateLimit.perUser(10, "enrollment", currentUser), async (req, res) => {
    if (!requirePermission(req, res, "rmm.enrollment.manage")) return;

    // AP-8 / H1: Gültigkeit Pflicht, 1–90 Tage. Abgelehnt wird VOR jedem Schreibvorgang.
    const v = validateCreate(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const { days, name, locationId, maxUses, autoApprove } = v.value;

    const customerId = Number(req.params.id);
    if (!Number.isInteger(customerId) || customerId <= 0) return res.status(404).json({ error: "Kunde nicht gefunden" });
    const { rows: cust } = await pool.query(`SELECT name FROM customers WHERE id = $1 AND deleted_at IS NULL`, [customerId]);
    if (cust.length === 0) return res.status(404).json({ error: "Kunde nicht gefunden" });

    // Ein Standort muss zu diesem Kunden gehören — sonst könnte ein Token Geräte in die
    // Dokumentation eines fremden Kunden einliefern.
    if (locationId) {
      const { rows } = await pool.query(`SELECT id FROM locations WHERE id = $1 AND customer_id = $2`, [locationId, customerId]);
      if (rows.length === 0) return res.status(400).json({ error: "Standort gehört nicht zu diesem Kunden." });
    }

    const created = await createProfile(pool, { agentApi, encryptField, fieldAad, logAudit, now }, {
      customerId, customerName: cust[0].name, locationId, name, days, maxUses, autoApprove, actor: currentUser(req),
    });

    // Der Klartext existiert nur in dieser einen Antwort. Gespeichert ist ausschließlich der Hash;
    // ein verlorener Token lässt sich nicht nachschlagen, nur ersetzen.
    res.set("Cache-Control", "no-store");
    res.json(created);
  });
}

// Einen Zugang ausstellen und auditieren — geprüft ist alles schon (validateCreate, Recht, Kunde,
// Standort). Auch vom Kunden-Starter benutzt (lib/starter-run.js), damit es nur EINEN Schreibweg gibt.
async function createProfile(pool, { agentApi, encryptField, fieldAad, logAudit, now = () => Date.now() },
  { customerId, customerName, locationId = null, name, days, maxUses = null, autoApprove = false, actor }) {
  const expiresAt = expiry.expiresAtFor(days, now());
  const token = agentApi.newToken();
  const { rows } = await pool.query(
    `INSERT INTO rmm_enrollment_profiles
       (customer_id, location_id, name, token_hash, token_enc, expires_at, max_uses, created_by, auto_approve)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, expires_at`,
    [
      customerId, locationId, name,
      agentApi.sha256(token),
      // Der Hash bleibt der Ausweis; die verschluesselte Kopie existiert allein dafuer, dass sich
      // das Installationsskript spaeter noch einmal erzeugen laesst (siehe Migration 004).
      encryptField(token, fieldAad("rmm_enrollment_profiles", "token_enc", customerId)),
      expiresAt, maxUses, actor, autoApprove,
    ]
  );

  await logAudit(pool, {
    customerId,
    customerName,
    entityType: "rmm_enrollment_profiles",
    entityName: name,
    action: "created",
    detail: `Enrollment-Token ausgestellt, ${days} Tage gültig bis ${expiresAt.toISOString().slice(0, 10)}; neue Agenten ${autoApprove ? "sofort aktiv" : "warten auf Freigabe"}`,
    actor,
  });
  return { id: rows[0].id, token, expiresAt: new Date(rows[0].expires_at).toISOString() };
}

module.exports = { register, createProfile, validateCreate, withExpiry, NAME_MAX };
