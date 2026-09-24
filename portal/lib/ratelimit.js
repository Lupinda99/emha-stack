// Mengenbremsen, DB-gestützt (Spec §2.3): ein Neustart darf die Zähler nicht zurücksetzen, anders
// als eine reine Prozessspeicher-Lösung (settings/lib/ratelimit.js). Ein "bucket" ist eine
// Zeichenkette je Dimension (IP, Adress-Hash, global); `limits` ist eine Liste von
// {windowMs, limit} -- ALLE müssen bestehen, sonst zählt das Ereignis nicht und die Funktion
// liefert false. So prüft ein einziger Aufruf "3 je 15 Minuten UND 10 je Tag" gegen denselben
// Ereignisstrom, ohne zwei Tabellen zu brauchen.
"use strict";

function allow(db, bucket, limits, now = Date.now()) {
  for (const { windowMs, limit } of limits) {
    const cutoff = now - windowMs;
    const row = db.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE bucket = ? AND ts >= ?").get(bucket, cutoff);
    if (row.n >= limit) return false;
  }
  db.prepare("INSERT INTO rate_events (bucket, ts) VALUES (?, ?)").run(bucket, now);
  return true;
}

// Nur lesen, nichts verbrauchen -- für Anzeigen ("noch X Versuche") oder Vorprüfungen, bei denen
// das eigentliche Verbrauchen an anderer Stelle passiert.
function peek(db, bucket, { windowMs, limit }, now = Date.now()) {
  const cutoff = now - windowMs;
  const row = db.prepare("SELECT COUNT(*) AS n FROM rate_events WHERE bucket = ? AND ts >= ?").get(bucket, cutoff);
  return row.n < limit;
}

// Aufräumen (stündlicher Job, Spec §6.4): Ereignisse älter als 2 Tage sind für jedes Fenster in
// diesem Modul irrelevant (das längste Fenster ist ein Tag).
function purgeOld(db, olderThanMs = 2 * 24 * 60 * 60 * 1000, now = Date.now()) {
  db.prepare("DELETE FROM rate_events WHERE ts < ?").run(now - olderThanMs);
}

module.exports = { allow, peek, purgeOld };
