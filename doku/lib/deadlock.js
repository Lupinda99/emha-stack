"use strict";
// Zwei Änderungen warten gegenseitig aufeinander: Postgres bricht eine davon ab (40P01). Kein Fehler der App, der zweite Versuch geht durch –
// die Schrank-Routen antworten deshalb mit 409 und diesem Satz statt mit 500.
const isDeadlock = (err) => !!err && err.code === "40P01";
const DEADLOCK_TEXT = "Gerade hat jemand anderes daran gearbeitet. Bitte noch einmal versuchen.";
module.exports = { isDeadlock, DEADLOCK_TEXT };
