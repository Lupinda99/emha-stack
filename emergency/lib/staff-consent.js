// Einwilligungs-Abgleich der Mitarbeiterkontakte (Feinschliff A, Tiefe-Audit T1 E13).
// „Aus Mitarbeiterprofil übernehmen“ kopiert Nummern von Kolleg:innen, die in profile
// (notfall_freigabe) zugestimmt haben, in einen Kontakt des Notfallhandbuchs; der Kontakt merkt
// sich `source_username`. Zieht die Person die Einwilligung zurück (oder löscht ihre Nummern in
// „Mein Profil“), entfernt der Abgleich die kopierten Nummern aus dem Entwurf, merkt sich einen
// Fingerabdruck der entfernten Nummern (revoked_numbers, nur SHA-256, nie die Nummer selbst) und
// blendet sie damit aus bereits freigegebenen Fassungen im Kundenportal aus. Die Freigabe muss neu
// erfolgen (Hinweis in Oberfläche und „Heute“).
//
// Reine Logik ohne I/O — der Abgleich selbst steht in server.js (staffConsentSync).
"use strict";

const crypto = require("crypto");

// Vergleichbare Form einer Telefonnummer: nur Ziffern und ein führendes „+“ (00 → +).
function normalizePhone(value) {
  let s = String(value || "").trim().replace(/[^\d+]/g, "");
  s = s.replace(/(?!^)\+/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  return s;
}

function phoneHash(value) {
  const n = normalizePhone(value);
  return n.length >= 3 ? crypto.createHash("sha256").update(n).digest("hex") : null;
}

// Welche verknüpften Kontakte verlieren ihre Nummern? `consenting`: Set der Benutzernamen, die in
// profile zugestimmt haben (und eine Nummer hinterlegt haben). Schon bearbeitete Kontakte
// (consent_revoked_at gesetzt) zählen nicht erneut.
function planRevocations(contacts, consenting) {
  return (contacts || []).filter(
    (c) => c && c.source_username && !c.consent_revoked_at && !consenting.has(String(c.source_username))
  );
}

// Schutz gegen einen Ausfall von profile, der als „niemand stimmt zu“ ankommt: liefert profile gar
// keine Zustimmung, während mehr als eine Person betroffen wäre, wird nichts entfernt.
function looksLikeOutage(consenting, affected) {
  if (consenting.size > 0) return false;
  return new Set(affected.map((c) => String(c.source_username))).size > 1;
}

function hashesOfContact(contact) {
  return [contact.phone, contact.phone_alt].map(phoneHash).filter(Boolean);
}

// Freigegebene Fassung fürs Kundenportal: Nummern mit entzogener Einwilligung werden leer.
// `hashes`: Set der Fingerabdrücke des Kunden. Gibt eine Kopie zurück; ohne Treffer das Original.
function redactSnapshot(snap, hashes) {
  if (!snap || !hashes || hashes.size === 0) return snap;
  const hit = (v) => {
    const h = phoneHash(v);
    return Boolean(h && hashes.has(h));
  };
  const out = { ...snap };
  if (Array.isArray(snap.contacts)) {
    out.contacts = snap.contacts.map((c) => {
      if (!c || !(hit(c.phone) || hit(c.phone_alt))) return c;
      return { ...c, phone: hit(c.phone) ? null : c.phone, phone_alt: hit(c.phone_alt) ? null : c.phone_alt, consent_revoked: true };
    });
  }
  if (Array.isArray(snap.alarm)) {
    out.alarm = snap.alarm.map((l) =>
      l && Array.isArray(l.chain) ? { ...l, chain: l.chain.map((c) => (c && hit(c.phone) ? { ...c, phone: "", consentRevoked: true } : c)) } : l
    );
  }
  return out;
}

// Enthält die freigegebene Fassung eine Nummer mit entzogener Einwilligung?
function snapshotHasRevoked(snap, hashes) {
  if (!snap || !hashes || hashes.size === 0) return false;
  const phones = [];
  for (const c of snap.contacts || []) phones.push(c && c.phone, c && c.phone_alt);
  for (const l of snap.alarm || []) for (const c of (l && l.chain) || []) phones.push(c && c.phone);
  return phones.some((p) => {
    const h = phoneHash(p);
    return Boolean(h && hashes.has(h));
  });
}

// Benutzername aus profile (Authentik), wie ihn die Oberfläche beim Übernehmen mitschickt.
// undefined = nicht mitgeschickt (bestehende Verknüpfung bleibt), "" = Verknüpfung lösen.
function sourceUsernameOf(body) {
  if (!body || !("source_username" in body)) return { value: undefined };
  const v = body.source_username == null ? "" : String(body.source_username).trim();
  if (v && !/^[\w.@+-]{1,150}$/.test(v)) return { error: "Mitarbeiterprofil: ungültiger Benutzername" };
  return { value: v };
}

module.exports = { normalizePhone, phoneHash, planRevocations, sourceUsernameOf, looksLikeOutage, hashesOfContact, redactSnapshot, snapshotHasRevoked };
