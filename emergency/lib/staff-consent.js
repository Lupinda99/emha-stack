// Einwilligungs-Abgleich der Mitarbeiterkontakte (Feinschliff A, Tiefe-Audit T1 E13).
// „Aus Mitarbeiterprofil übernehmen“ kopiert Nummern von Kolleg:innen, die in profile
// (notfall_freigabe) zugestimmt haben, in einen Kontakt des Notfallhandbuchs; der Kontakt merkt
// sich `source_username`. Der Abgleich ist NICHT destruktiv (Review): zieht die Person die
// Einwilligung zurück, wird der Kontakt nur markiert (`consent_revoked_at`). Solange die Markierung
// steht, sind seine Nummern überall geschwärzt, wo Kunden sie sehen (Portal-Anrufliste und
// Alarmierungskette, Handbuch-PDF, auch aus freigegebenen Fassungen) — gelöscht wird nichts.
// „Heute“ meldet „Einwilligung widerrufen — Kontakt prüfen“; entfernt wird die Nummer nur von Hand
// („Nummer entfernen“, mit altem Wert im Änderungsprotokoll) oder der Punkt als „erledigt“ markiert.
// Erneute Einwilligung hebt Markierung und Schwärzung auf. Geschwärzt wird je KONTAKT (id), nicht
// je Nummer — sonst träfe es jede Zeile mit derselben Nummer (z. B. die Firmenzentrale).
//
// Reine Logik ohne I/O — der Abgleich selbst steht in server.js (runStaffConsentSync).
"use strict";

// Was ändert der Abgleich? `contacts`: alle verknüpften Kontakte (source_username gesetzt),
// `consenting`: Set der Benutzernamen mit Zustimmung (und hinterlegter Nummer).
function planConsentChanges(contacts, consenting) {
  const mark = [];
  const unmark = [];
  for (const c of contacts || []) {
    if (!c || !c.source_username) continue;
    const ok = consenting.has(String(c.source_username));
    if (!ok && !c.consent_revoked_at) mark.push(c);
    else if (ok && c.consent_revoked_at) unmark.push(c);
  }
  return { mark, unmark };
}

// Kontakte (aktueller Stand ODER festgeschriebene Fassung) für Kunden schwärzen: `ids` = Set der
// Kontakt-ids mit widerrufener Einwilligung. Betrifft contacts[].phone/phone_alt und die
// Alarmierungskette (alarm[].chain[].phone/phoneAlt über contactId). Gibt eine Kopie zurück; ohne
// Treffer das Original.
function redactContacts(data, ids) {
  if (!data || !ids || ids.size === 0) return data;
  const hit = (id) => id != null && ids.has(Number(id));
  const out = { ...data };
  if (Array.isArray(data.contacts)) {
    out.contacts = data.contacts.map((c) => (c && hit(c.id) ? { ...c, phone: "", phone_alt: "", consent_revoked: true } : c));
  }
  if (Array.isArray(data.alarm)) {
    out.alarm = data.alarm.map((l) =>
      l && Array.isArray(l.chain)
        ? { ...l, chain: l.chain.map((c) => (c && hit(c.contactId) ? { ...c, phone: "", phoneAlt: "", consentRevoked: true } : c)) }
        : l
    );
  }
  return out;
}

// Benutzername aus profile (Authentik), wie ihn die Oberfläche beim Übernehmen mitschickt.
// undefined = nicht mitgeschickt (bestehende Verknüpfung bleibt), "" = Verknüpfung lösen.
function sourceUsernameOf(body) {
  if (!body || !("source_username" in body)) return { value: undefined };
  const v = body.source_username == null ? "" : String(body.source_username).trim();
  if (v && !/^[\w.@+-]{1,150}$/.test(v)) return { error: "Mitarbeiterprofil: ungültiger Benutzername" };
  return { value: v };
}

module.exports = { planConsentChanges, redactContacts, sourceUsernameOf };
