// DSGVO-Löschung eines Kontakts in tickets (Re-Audit R2, Paket R-T3). Der Kundenstamm anonymisiert
// einen Ansprechpartner nach der Papierkorb-Frist (oder sofort, von Hand) und ruft dann
// POST /api/internal/contacts/:id/anonymize auf (Dienst-Token von customers, server.js).
//
// Was hier verschwindet — nur Personenbezug, nie Vorgänge:
//   tickets            reporter_name → „Ehemaliger Kontakt", reporter_email → NULL, wenn das Ticket
//                      an diesem Kontakt hängt (contact_central_id) oder die Melderadresse die des
//                      Kontakts war (Vergleich über SHA-256 der kleingeschriebenen Adresse — der
//                      Kundenstamm hat sie da schon gelöscht und schickt nur den Hash).
//   ticket_comments    author der Portal-Antworten dieses Kontakts (origin_contact_id) und
//                      Mail-Antworten mit seiner Adresse als Verfasser → „Ehemaliger Kontakt";
//                      bei der internen Notiz „Zufriedenheit aus dem Kundenportal" auch die Zeile
//                      mit dem Freitext-Kommentar.
//   mail_messages      from_email der Person → NULL (Review R2, M2); Name/Adresse im Betreff
//                      (betroffene Tickets und Mails der Person) → „Ehemaliger Kontakt" (Nahtstellen R3)
//   customers          lokaler Kundenspiegel: war sie Ansprechpartner, contact_name → „Ehemaliger
//                      Kontakt", contact_email → NULL (Nahtstellen R3)
//   ticket_protocols   signer_name → „Ehemaliger Kontakt"; Unterschrift und Zeitpunkt bleiben (M2)
//   ticket_ratings     comment → leer, contact_central_id → NULL (die Note bleibt für die Statistik)
//   csat_requests      contact_central_id → NULL (die Abfrage-Mail an diese Person; Zeitpunkt bleibt)
//   phone_calls        (3CX-Anrufprotokoll) Name und Rufnummer → „Ehemaliger Kontakt“ / „(gelöscht)“; Richtung,
//                      Zeit und Dauer bleiben. Ebenso Name und Nummer in den von 3CX geschriebenen Kommentaren
//                      und in Titel/Beschreibung der per Anruf angelegten Tickets sowie im Verlauf (call).
//   ticket_events      contactName/author/name/reporterName/reporterEmail in den Payloads der
//                      betroffenen Tickets, wenn sie den Kontakt nennen → „Ehemaliger Kontakt"
// Was bleibt: Nachrichtentexte (berechtigtes Interesse, Nachvollziehbarkeit des Vorgangs) und die
// Abrechnungs-Snapshots (billing_runs, GoBD) — siehe docs/module/tickets.md.
// Idempotent: ein zweiter Aufruf findet nichts mehr und meldet Nullen.
"use strict";
const crypto = require("crypto");

const ANONYMIZED = "Ehemaliger Kontakt";
const NAME_KEYS = ["contactName", "author", "name", "reporterName", "von", "melder"];

function emailHash(email) {
  const v = String(email || "").trim().toLowerCase();
  return v ? crypto.createHash("sha256").update(v).digest("hex") : null;
}

function scrubContact(db, { contactId, emailHash: wantHash = null, now = Date.now() }) {
  const id = String(contactId || "").trim();
  if (!id) throw Object.assign(new Error("Kontakt fehlt"), { status: 400 });
  const hash = wantHash && /^[0-9a-f]{64}$/.test(String(wantHash)) ? String(wantHash) : null;
  return db.transaction(() => {
    // Betroffene Tickets und die Namen/Adressen, unter denen der Kontakt dort steht.
    const byContact = db.prepare("SELECT id, reporter_name, reporter_email FROM tickets /* mit Papierkorb: Anonymisieren erfasst jede gespeicherte Zeile */ WHERE contact_central_id = ?").all(id);
    const byMail = hash
      ? db.prepare("SELECT id, reporter_name, reporter_email FROM tickets /* mit Papierkorb: Anonymisieren erfasst jede gespeicherte Zeile */ WHERE reporter_email IS NOT NULL AND reporter_email != ''").all().filter((t) => emailHash(t.reporter_email) === hash)
      : [];
    const reported = new Map([...byContact, ...byMail].map((t) => [t.id, t]));
    const commentRows = db.prepare("SELECT id, ticket_id, author, body, internal FROM ticket_comments WHERE origin_contact_id = ?").all(id);
    const names = new Set();
    const mails = new Set();
    for (const t of reported.values()) {
      if (t.reporter_name && t.reporter_name !== ANONYMIZED) names.add(t.reporter_name);
      if (t.reporter_email && (!hash || emailHash(t.reporter_email) === hash || byContact.some((b) => b.id === t.id))) mails.add(String(t.reporter_email).toLowerCase());
    }
    for (const c of commentRows) if (c.author && c.author !== ANONYMIZED) names.add(c.author);
    const ticketIds = new Set([...reported.keys(), ...commentRows.map((c) => c.ticket_id)]);

    // 1) Melder.
    const upTicket = db.prepare("UPDATE tickets SET reporter_name = ?, reporter_email = NULL WHERE id = ?");
    let tickets = 0;
    for (const t of reported.values()) {
      if (t.reporter_name === ANONYMIZED && !t.reporter_email) continue;
      upTicket.run(ANONYMIZED, t.id);
      tickets += 1;
    }

    // 2) Kommentare: Verfasser (Portal über die Kennung, Mail über die Adresse); die interne
    //    Zufriedenheitsnotiz verliert zusätzlich den Freitext.
    let comments = 0;
    const upAuthor = db.prepare("UPDATE ticket_comments SET author = ? WHERE id = ?");
    const upBody = db.prepare("UPDATE ticket_comments SET author = ?, body = ? WHERE id = ?");
    for (const c of commentRows) {
      if (c.internal && String(c.body || "").startsWith("Zufriedenheit aus dem Kundenportal:")) {
        const firstLine = String(c.body).split("\n")[0];
        if (c.author !== ANONYMIZED || c.body !== firstLine) { upBody.run(ANONYMIZED, firstLine, c.id); comments += 1; }
      } else if (c.author !== ANONYMIZED) {
        upAuthor.run(ANONYMIZED, c.id);
        comments += 1;
      }
    }
    if (mails.size && ticketIds.size) {
      const place = [...ticketIds].map(() => "?").join(",");
      for (const c of db.prepare(`SELECT id, author FROM ticket_comments WHERE ticket_id IN (${place})`).all(...ticketIds)) {
        if (c.author && mails.has(String(c.author).trim().toLowerCase())) { upAuthor.run(ANONYMIZED, c.id); comments += 1; }
      }
    }

    // 2b) Mail-Protokoll (Review R2, M2): Absenderadresse der Person, auf jedem Ticket.
    let mailsScrubbed = 0;
    const fromPerson = [];
    const upMail = db.prepare("UPDATE mail_messages SET from_email = NULL WHERE id = ?");
    for (const m of db.prepare("SELECT id, from_email FROM mail_messages WHERE from_email IS NOT NULL AND from_email != ''").all()) {
      const addr = String(m.from_email).trim().toLowerCase();
      const bare = (addr.match(/<([^>]+)>/) || [null, addr])[1].trim();
      if (mails.has(bare) || (hash && emailHash(bare) === hash)) { upMail.run(m.id); mailsScrubbed += 1; fromPerson.push(m.id); }
    }
    // 2b') Betreffzeilen im Mail-Protokoll (Nahtstellen R3, S2-Audit Bug 5): „Re: Drucker — Petra
    //      Muster" nennt die Person. Name und Adresse werden im Betreff ersetzt, auf den betroffenen
    //      Tickets und bei Mails von ihrer Adresse. Nur Namen ab 3 Zeichen (sonst träfe „Al" jedes Wort).
    let subjects = 0;
    const subjectNames = [...names].map((n) => String(n).trim()).filter((n) => n.length >= 3 && n !== ANONYMIZED);
    if (subjectNames.length || mails.size) {
      const escapeRe = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const patterns = [...subjectNames, ...mails].sort((a, b) => b.length - a.length).map(escapeRe);
      const re = new RegExp(patterns.join("|"), "gi");
      const upSubject = db.prepare("UPDATE mail_messages SET subject = ? WHERE id = ?");
      const ids = new Set(fromPerson);
      if (ticketIds.size) {
        const place = [...ticketIds].map(() => "?").join(",");
        for (const r of db.prepare(`SELECT id FROM mail_messages WHERE ticket_id IN (${place})`).all(...ticketIds)) ids.add(r.id);
      }
      const getSubject = db.prepare("SELECT id, subject FROM mail_messages WHERE id = ? AND subject IS NOT NULL AND subject != ''");
      for (const id of ids) {
        const m = getSubject.get(id);
        if (!m) continue;
        const next = String(m.subject).replace(re, ANONYMIZED);
        if (next !== m.subject) { upSubject.run(next, m.id); subjects += 1; }
      }
    }

    // 2b'') Lokaler Kundenspiegel (tickets.customers.contact_name/contact_email): war die Person
    //      dort als Ansprechpartner eingetragen, verschwindet sie auch hier. Der Kundenabgleich
    //      schreibt später den neuen Ansprechpartner, falls es einen gibt.
    let mirror = 0;
    const lowerNamesMirror = new Set([...names].map((n) => String(n).trim().toLowerCase()));
    const upMirror = db.prepare("UPDATE customers SET contact_name = ?, contact_email = ? WHERE id = ?");
    for (const cu of db.prepare("SELECT id, contact_name, contact_email FROM customers WHERE contact_email IS NOT NULL OR contact_name IS NOT NULL").all()) {
      const mail = String(cu.contact_email || "").trim().toLowerCase();
      const byMailMatch = mail && (mails.has(mail) || (hash && emailHash(mail) === hash));
      const byName = cu.contact_name && lowerNamesMirror.has(String(cu.contact_name).trim().toLowerCase()) && (!mail || byMailMatch);
      if (!byMailMatch && !byName) continue;
      upMirror.run(cu.contact_name ? ANONYMIZED : null, null, cu.id);
      mirror += 1;
    }

    // 2c) Einsatzprotokolle: der Name des Unterzeichners wird ersetzt; Unterschrift und Zeitpunkt
    //     bleiben als Nachweis, dass abgezeichnet wurde.
    let protocols = 0;
    if (ticketIds.size && names.size) {
      const place = [...ticketIds].map(() => "?").join(",");
      const lower = new Set([...names].map((n) => String(n).trim().toLowerCase()));
      const upProt = db.prepare("UPDATE ticket_protocols SET signer_name = ? WHERE id = ?");
      for (const pr of db.prepare(`SELECT id, signer_name FROM ticket_protocols WHERE ticket_id IN (${place}) AND signer_name IS NOT NULL`).all(...ticketIds)) {
        if (lower.has(String(pr.signer_name).trim().toLowerCase())) { upProt.run(ANONYMIZED, pr.id); protocols += 1; }
      }
    }

    // 3) Bewertungen: Note bleibt, Freitext und Personenbezug gehen.
    const ratings = db.prepare("UPDATE ticket_ratings SET comment = '', contact_central_id = NULL WHERE contact_central_id = ?").run(id).changes;
    // P16 csat: die Abfrage-Mail an diese Person -- Zeitpunkt bleibt (Antwortquote), die Person geht.
    db.prepare("UPDATE csat_requests SET contact_central_id = NULL WHERE contact_central_id = ?").run(id);

    // 3b) 3CX-Anrufprotokoll: Name und Rufnummer der Person gehen, Richtung/Zeit/Dauer bleiben.
    let calls = 0;
    const callIds = new Set();
    {
      const rows = db.prepare("SELECT id, ticket_id, contact_name, number_raw, number_e164 FROM phone_calls WHERE contact_central_id = ?").all(id);
      const terms = new Set();
      for (const r of rows) {
        callIds.add(r.id);
        if (r.ticket_id) ticketIds.add(r.ticket_id);
        for (const v of [r.contact_name, r.number_raw, r.number_e164]) if (v && v !== ANONYMIZED && v !== "(gelöscht)") terms.add(String(v));
      }
      calls = db.prepare("UPDATE phone_calls SET contact_name = ?, number_raw = '(gelöscht)', number_e164 = NULL WHERE contact_central_id = ?").run(ANONYMIZED, id).changes;
      if (terms.size) {
        const escapeTerm = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp([...terms].sort((a, b) => b.length - a.length).map(escapeTerm).join("|"), "g");
        const ids = [...new Set(rows.map((r) => r.ticket_id).filter(Boolean))];
        for (const tid of ids) {
          for (const c of db.prepare("SELECT id, body FROM ticket_comments WHERE ticket_id = ? AND author = '3cx'").all(tid)) {
            const next = String(c.body).replace(re, ANONYMIZED);
            if (next !== c.body) db.prepare("UPDATE ticket_comments SET body = ? WHERE id = ?").run(next, c.id);
          }
        }
        for (const t of db.prepare("SELECT id, title, description FROM tickets /* mit Papierkorb: Anonymisieren erfasst jede gespeicherte Zeile */ WHERE source = 'telefon' AND contact_central_id = ?").all(id)) {
          const title = String(t.title).replace(re, ANONYMIZED);
          const description = t.description == null ? null : String(t.description).replace(re, ANONYMIZED);
          if (title !== t.title || description !== t.description) db.prepare("UPDATE tickets SET title = ?, description = ? WHERE id = ?").run(title, description, t.id);
        }
      }
    }

    // 4) Ereignisse der betroffenen Tickets.
    let events = 0;
    if (ticketIds.size) {
      const place = [...ticketIds].map(() => "?").join(",");
      const upEvent = db.prepare("UPDATE ticket_events SET payload = ? WHERE id = ?");
      const lowerNames = new Set([...names].map((n) => String(n).trim().toLowerCase()));
      for (const e of db.prepare(`SELECT id, ticket_id, kind, payload FROM ticket_events WHERE ticket_id IN (${place})`).all(...ticketIds)) {
        let p;
        try { p = JSON.parse(e.payload || "{}"); } catch { continue; }
        if (!p || typeof p !== "object") continue;
        // Nennt das Ereignis ausdrücklich diesen Kontakt (Portal-Bestätigung, Ansprechpartner-Wechsel)?
        const mine = (p.contactCentralId != null && String(p.contactCentralId) === id) || (e.kind === "contact" && String(p.to) === id);
        // War er Melder dieses Tickets, gehört auch der Melder-Verlauf (frühere Schreibweisen) weg.
        const wasReporter = reported.has(e.ticket_id);
        let changed = false;
        if (e.kind === "call" && callIds.has(Number(p.callId)) && p.nummer && p.nummer !== "(gelöscht)") { p.nummer = "(gelöscht)"; changed = true; }
        // Rekursiv, damit auch ticket_changed { felder: { melder: { from, to } } } erfasst wird.
        // Ein Name wird nur unter Namens-Schlüsseln ersetzt (nie im Titel), eine Adresse überall.
        const walk = (obj, ctx) => {
          for (const k of Object.keys(obj)) {
            const v = obj[k];
            const here = ctx || (k === "melder" || k === "melderMail" ? "melder" : NAME_KEYS.includes(k) ? "name" : null);
            if (v && typeof v === "object") { walk(v, Array.isArray(v) ? null : here === "melder" ? "melder" : null); continue; }
            if (typeof v !== "string" || v === ANONYMIZED) continue;
            const low = v.trim().toLowerCase();
            if (mails.has(low) || (here === "melder" && wasReporter) || (here && (lowerNames.has(low) || (mine && NAME_KEYS.includes(k))))) {
              obj[k] = ANONYMIZED;
              changed = true;
            }
          }
        };
        walk(p, null);
        if (changed) { upEvent.run(JSON.stringify(p), e.id); events += 1; }
      }
      // Ein Verlaufseintrag je betroffenem Ticket — ohne Personenbezug.
      const ins = db.prepare("INSERT INTO ticket_events (ticket_id, actor, kind, payload, created_at) VALUES (?, NULL, 'kontakt_anonymisiert', ?, ?)");
      const had = db.prepare("SELECT 1 FROM ticket_events WHERE ticket_id = ? AND kind = 'kontakt_anonymisiert' AND payload = ?");
      const payload = JSON.stringify({ grund: "DSGVO-Löschung im Kundenstamm" });
      for (const tid of ticketIds) if (!had.get(tid, payload)) ins.run(tid, payload, now);
    }
    return { tickets, comments, ratings, events, calls, mails: mailsScrubbed, subjects, customers: mirror, protocols, affectedTickets: ticketIds.size };
  })();
}

module.exports = { scrubContact, emailHash, ANONYMIZED };
