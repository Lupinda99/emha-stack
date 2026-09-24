// Mengenbremsen, DB-gestützt (Spec §2.3): ein Neustart darf die Zähler nicht zurücksetzen, anders
// als eine reine Prozessspeicher-Lösung (settings/lib/ratelimit.js). Ein "bucket" ist eine
// Zeichenkette je Dimension (IP, Adress-Hash, global); `limits` ist eine Liste von
// {windowMs, limit} -- ALLE müssen bestehen, sonst zählt das Ereignis nicht und die Funktion
// liefert false. So prüft ein einziger Aufruf "3 je 15 Minuten UND 10 je Tag" gegen denselben
// Ereignisstrom, ohne zwei Tabellen zu brauchen.
"use strict";

// `weight` zählt Schritt 3 dazu: normalerweise 1 Ereignis (Login-Versuch, neues Ticket, Antwort),
// bei "Uploads je Kunde: 50 MB / Tag" (Spec §2.3) dagegen die tatsächliche Bytezahl der Anfrage --
// dieselbe Tabelle/Spalte (rate_events.value, Migration 2) trägt beides, nur die Summe statt der
// Zeilenzahl entscheidet.
function allow(db, bucket, limits, now = Date.now(), weight = 1) {
  for (const { windowMs, limit } of limits) {
    const cutoff = now - windowMs;
    const row = db.prepare("SELECT COALESCE(SUM(value), 0) AS n FROM rate_events WHERE bucket = ? AND ts >= ?").get(bucket, cutoff);
    if (row.n + weight > limit) return false;
  }
  db.prepare("INSERT INTO rate_events (bucket, ts, value) VALUES (?, ?, ?)").run(bucket, now, weight);
  return true;
}

// Nur lesen, nichts verbrauchen -- für Anzeigen ("noch X Versuche") oder Vorprüfungen, bei denen
// das eigentliche Verbrauchen an anderer Stelle passiert.
function peek(db, bucket, { windowMs, limit }, now = Date.now(), weight = 1) {
  const cutoff = now - windowMs;
  const row = db.prepare("SELECT COALESCE(SUM(value), 0) AS n FROM rate_events WHERE bucket = ? AND ts >= ?").get(bucket, cutoff);
  return row.n + weight <= limit;
}

// Wie peek(), aber gegen eine Liste von Fenstern (dasselbe Muster wie allow() mit mehreren
// {windowMs, limit}) -- ALLE müssen bestehen. Review 2026-09-24, Befund 11: "Kontingente erst nach
// erfolgreicher Validierung verbuchen" -- der Aufrufer prüft hiermit VOR der eigentlichen Arbeit
// (z. B. der Weiterleitung an tickets), ohne schon zu verbrauchen, und bucht erst mit allow(),
// NACHDEM die Arbeit tatsächlich erfolgreich war. Sonst würde jeder abgelehnte Versuch (z. B. eine
// von tickets als ungültig zurückgewiesene Eingabe) das Kontingent für echte, gültige Anfragen
// mindern.
function peekAll(db, bucket, limits, now = Date.now(), weight = 1) {
  return limits.every((l) => peek(db, bucket, l, now, weight));
}

// Aufräumen (stündlicher Job, Spec §6.4): Ereignisse älter als 2 Tage sind für jedes Fenster in
// diesem Modul irrelevant (das längste Fenster ist ein Tag).
function purgeOld(db, olderThanMs = 2 * 24 * 60 * 60 * 1000, now = Date.now()) {
  db.prepare("DELETE FROM rate_events WHERE ts < ?").run(now - olderThanMs);
}

module.exports = { allow, peek, peekAll, purgeOld };
