"use strict";
// Zwei Leute ändern im selben Moment dasselbe: Entweder warten ihre Änderungen gegenseitig aufeinander, dann bricht Postgres eine davon ab
// (40P01), oder was die Route eben gelesen hat, stimmt unter der Sperre nicht mehr (busy). Beides ist kein Fehler der App. Mit `retrying`
// beginnt die Route von vorn; klappt es dreimal nicht oder läuft sie ohne `retrying`, kommt 409 mit diesem Satz statt 500 (onDeadlock).
const DEADLOCK_TEXT = "Gerade hat jemand anderes daran gearbeitet. Bitte noch einmal versuchen.";
const TRIES = 3;

const isDeadlock = (err) => !!err && err.code === "40P01";
const busy = () => Object.assign(new Error(DEADLOCK_TEXT), { code: "40P01" });

// Der Handler liest alles neu aus `req` und antwortet erst nach dem COMMIT; einen Zusammenstoß wirft er nach dem ROLLBACK weiter.
const retrying = (handler) => async (req, res, next) => {
  for (let i = 1; ; i++) {
    try {
      return await handler(req, res, next);
    } catch (err) {
      if (!isDeadlock(err) || res.headersSent || i === TRIES) throw err;
    }
  }
};

// Fehler-Middleware vor der allgemeinen (server.js).
const onDeadlock = (err, req, res, next) => (isDeadlock(err) && !res.headersSent ? res.status(409).json({ error: DEADLOCK_TEXT }) : next(err));

module.exports = { isDeadlock, busy, retrying, onDeadlock };
