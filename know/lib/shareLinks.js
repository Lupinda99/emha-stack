const crypto = require("crypto");

// 24 zufällige Bytes als Hex (48 Zeichen) -- URL-sicher ohne Kodierung, genug Entropie für einen
// Token, der nach Ablauf/Widerruf ohnehin ungültig wird statt für immer geheim bleiben zu müssen.
function generateToken() {
  return crypto.randomBytes(24).toString("hex");
}

// Bewusst kein Freitext-Datum, sondern eine begrenzte Anzahl Tage ab jetzt (oder null = kein
// Ablauf) -- ein Kunden-Freigabelink soll nicht versehentlich jahrelang gültig bleiben, ohne dass
// das explizit gewählt wurde.
const MAX_EXPIRES_DAYS = 365;
function validateExpiresInDays(value) {
  if (value === null || value === undefined || value === "") return { ok: true, days: null };
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRES_DAYS) {
    return { error: `Ablauf muss zwischen 1 und ${MAX_EXPIRES_DAYS} Tagen liegen (oder leer für kein Ablaufdatum).` };
  }
  return { ok: true, days };
}

// Widerruf geht vor Ablauf: ein widerrufener, noch nicht abgelaufener Link ist trotzdem tot.
function shareLinkStatus(link, now) {
  const nowDate = now ? new Date(now) : new Date();
  if (link.revoked_at) return "widerrufen";
  if (link.expires_at && new Date(link.expires_at) <= nowDate) return "abgelaufen";
  return "aktiv";
}

// Öffentliche Links zeigen den Eintrag live (Audit E7, 2026-12-02). Ändert sich, WEM er gehört —
// Sichtbarkeit, Kunde oder Kundenkennung —, gelten bestehende Links nicht mehr: sonst wurde ein
// Link, der Kunde A gegeben wurde, nach dem Umstellen auf „intern“ oder Kunde B zum Fenster auf
// fremde Inhalte. Vergleich auf dem gespeicherten Stand vor und nach der Änderung.
function shareScopeChanged(before, after) {
  if (!before || !after) return false;
  const norm = (v) => (v === undefined || v === null ? "" : String(v));
  return (
    norm(before.visibility) !== norm(after.visibility) ||
    norm(before.customer) !== norm(after.customer) ||
    norm(before.customer_central_id) !== norm(after.customer_central_id)
  );
}

// Widerruft alle offenen Links eines Eintrags; `db` ist Pool oder Transaktions-Client.
async function revokeOpenLinks(db, entryId) {
  const { rows } = await db.query(`UPDATE share_links SET revoked_at = now() WHERE entry_id = $1 AND revoked_at IS NULL RETURNING id`, [entryId]);
  return rows.map((r) => r.id);
}

// Hat der Eintrag einen offenen (nicht widerrufenen, nicht abgelaufenen) Freigabelink? Solange
// einer gilt, zeigt er den Eintrag live nach außen — Inhalt ändern dürfen dann nur der Ersteller
// und Admins (Audit E7, Nutzerentscheidung 2026-12-03): sonst könnte jeder Kollege mit
// Schreibzugriff bestimmen, was der Empfänger eines fremden Links zu sehen bekommt.
async function hasOpenLink(db, entryId) {
  const { rows } = await db.query(
    `SELECT 1 FROM share_links WHERE entry_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()) LIMIT 1`,
    [entryId]
  );
  return rows.length > 0;
}
const OPEN_LINK_LOCKED = "Für diesen Eintrag gilt ein offener Freigabelink. Solange er gilt, können nur der Ersteller oder Admins den Inhalt ändern.";

module.exports = { generateToken, validateExpiresInDays, shareLinkStatus, shareScopeChanged, revokeOpenLinks, hasOpenLink, OPEN_LINK_LOCKED, MAX_EXPIRES_DAYS };
