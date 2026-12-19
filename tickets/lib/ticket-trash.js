// Papierkorb für Tickets (Design-Welle 5, Nutzerentscheidung 12-18): „Löschen“ legt ein Ticket in den
// Papierkorb (tickets.deleted_at), „Wiederherstellen“ holt es zurück, „Endgültig löschen“ entfernt es mit
// allem, was daran hängt (Kommentare, Verlauf, Anhänge samt Dateien, Verknüpfungen …, per ON DELETE
// CASCADE), und ist nur aus dem Papierkorb heraus möglich.
//
// Wer: nur mit dem Recht „tickets.loeschen“ (lib/permissions.js; nicht im Standard, Admins haben jedes
// Recht). Kundenkreis: die Routen liegen unter /api/tickets/:id (Riegel löst den Kunden auf) bzw. die
// Papierkorb-Liste filtert mit req.scope.
//
// Ablehnende Prüfung VOR jeder Änderung (validateDelete): Tickets mit erfassten Zeiten, Material,
// Einsatzprotokollen, laufender Zeitmessung oder Unter-Tickets werden nicht gelöscht — Zeiten und Material
// gehören in Abrechnung und Monatsbericht, Protokolle sind unterschriebene Nachweise; erst dort
// aufräumen oder das Ticket schließen statt löschen.
//
// Jeder Schritt schreibt ticket_trash_log (überlebt das endgültige Löschen, Quelle des zentralen
// Protokolls) und — solange es das Ticket gibt — einen Verlaufseintrag.
"use strict";

const VIS = require("./visibility");

const TRASH_MESSAGE = "Ticket im Papierkorb";

function count(db, sql, id) {
  return db.prepare(sql).get(id).n;
}

// Gründe, ein Ticket NICHT in den Papierkorb zu legen. Leere Liste = erlaubt.
function blockers(db, ticketId) {
  const out = [];
  const times = count(db, "SELECT COUNT(*) AS n FROM time_entries WHERE ticket_id = ?", ticketId);
  if (times) out.push(`${times} ${times === 1 ? "erfasste Tätigkeit" : "erfasste Tätigkeiten"}`);
  const materials = count(db, "SELECT COUNT(*) AS n FROM ticket_materials WHERE ticket_id = ?", ticketId);
  if (materials) out.push(`${materials} ${materials === 1 ? "Materialposition" : "Materialpositionen"}`);
  const protocols = count(db, "SELECT COUNT(*) AS n FROM ticket_protocols WHERE ticket_id = ?", ticketId);
  if (protocols) out.push(`${protocols} ${protocols === 1 ? "Einsatzprotokoll" : "Einsatzprotokolle"}`);
  const timers = count(db, "SELECT COUNT(*) AS n FROM time_timers WHERE ticket_id = ?", ticketId);
  if (timers) out.push("eine laufende Zeitmessung");
  const children = count(db, "SELECT COUNT(*) AS n FROM tickets WHERE parent_id = ? AND deleted_at IS NULL", ticketId);
  if (children) out.push(`${children} ${children === 1 ? "eingehängtes Ticket" : "eingehängte Tickets"}`);
  return out;
}

// Eigener, ablehnender Schritt vor dem Löschen: { status, error } oder null.
function validateDelete(db, row) {
  if (!row) return { status: 404, error: "Nicht gefunden" };
  if (row.deleted_at) return { status: 409, error: "Das Ticket liegt schon im Papierkorb." };
  const why = blockers(db, row.id);
  if (why.length) {
    return {
      status: 409,
      error: `Dieses Ticket lässt sich nicht löschen: Daran hängen ${why.join(", ")}. Entferne sie zuerst oder schließe das Ticket, statt es zu löschen.`,
      blockers: why,
    };
  }
  return null;
}

function centralIdOf(db, customerId) {
  const c = db.prepare("SELECT central_id FROM customers WHERE id = ?").get(customerId);
  return c && c.central_id ? String(c.central_id) : null;
}

function log(db, row, action, actor, now) {
  db.prepare(
    "INSERT INTO ticket_trash_log (ticket_id, ticket_number, customer_central_id, action, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(row.id, row.number, centralIdOf(db, row.customer_id), action, actor || "unbekannt", now);
}

// Ticket in den Papierkorb. `addEvent(ticketId, actor, kind, payload, now)` aus server.js.
function moveToTrash(db, row, { actor, now = Date.now(), addEvent }) {
  db.transaction(() => {
    const r = db.prepare("UPDATE tickets SET deleted_at = ?, deleted_by = ? WHERE id = ? AND deleted_at IS NULL").run(now, actor || null, row.id);
    if (!r.changes) throw Object.assign(new Error("schon im Papierkorb"), { status: 409 });
    // Offene Benachrichtigungen zu diesem Ticket sind erledigt (die Glocke zeigt sie ohnehin nicht mehr).
    db.prepare("UPDATE notifications SET read = 1 WHERE ticket_id = ?").run(row.id);
    addEvent(row.id, actor, "geloescht", {}, now);
    log(db, row, "geloescht", actor, now);
  })();
}

function restore(db, row, { actor, now = Date.now(), addEvent }) {
  if (!row || !row.deleted_at) return { status: 409, error: "Das Ticket liegt nicht im Papierkorb." };
  db.transaction(() => {
    db.prepare("UPDATE tickets SET deleted_at = NULL, deleted_by = NULL WHERE id = ?").run(row.id);
    addEvent(row.id, actor, "wiederhergestellt", {}, now);
    log(db, row, "wiederhergestellt", actor, now);
  })();
  return null;
}

// Endgültig löschen: nur aus dem Papierkorb. Dateien erst NACH dem Commit entfernen (bricht die
// Transaktion ab, bleiben die Dateien zur dann noch vorhandenen Zeile). `removeFile(relPath)` wirft nie
// weiter (server.js loggt).
function purge(db, row, { actor, now = Date.now(), removeFile }) {
  if (!row || !row.deleted_at) return { status: 409, error: "Endgültig löschen geht nur aus dem Papierkorb." };
  const paths = db.prepare("SELECT path FROM attachments WHERE ticket_id = ?").all(row.id).map((r) => r.path);
  db.transaction(() => {
    // Mail-Protokoll: ticket_id wird per ON DELETE SET NULL leer; Absender und Betreff gehen vorher mit,
    // nur die Message-ID bleibt zur Dublettenerkennung (wie beim Kunden-Purge, Audit E3).
    db.prepare("UPDATE mail_messages SET from_email = NULL, subject = NULL WHERE ticket_id = ?").run(row.id);
    db.prepare("DELETE FROM notify_throttle WHERE ticket_id = ?").run(row.id);
    db.prepare("DELETE FROM tickets /* mit Papierkorb: endgültiges Löschen */ WHERE id = ? AND deleted_at IS NOT NULL").run(row.id);
    log(db, row, "endgueltig_geloescht", actor, now);
  })();
  for (const p of paths) removeFile(p);
  return null;
}

// Liste des Papierkorbs (neueste zuerst), im Kundenkreis und ohne Kunden im Kundenstamm-Papierkorb.
// visible(row): Sichtregel ohne „Alle Tickets sehen“ (lib/permissions.js ticketVisible) — der Papierkorb
// zeigt keine Titel fremder Tickets.
function listTrash(db, scope, { limit = 500, visible = () => true } = {}) {
  VIS.requireScope(scope, "listTrash");
  return db.prepare(
    `SELECT t.id, t.number, t.title, t.status, t.deleted_at, t.deleted_by, t.customer_id, t.assignee, t.created_by, c.name AS customer_name,
            (SELECT COUNT(*) FROM attachments a WHERE a.ticket_id = t.id) AS attachment_count
       FROM tickets t JOIN customers c ON c.id = t.customer_id
      WHERE t.deleted_at IS NOT NULL AND ${VIS.activeCustomerSql("t.customer_id", scope)}
      ORDER BY t.deleted_at DESC, t.id DESC LIMIT ?`
  ).all(limit).filter((r) => visible(r));
}

module.exports = { TRASH_MESSAGE, blockers, validateDelete, moveToTrash, restore, purge, listTrash };
