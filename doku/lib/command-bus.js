// Prozessinterner Wecker für die Befehlswarteschlange.
//
// Zwei Richtungen:
//   agent:<id>    ein neuer Befehl liegt für diesen Agenten bereit → der wartende Long-Poll
//                 (GET /api/agent/v1/commands?wait=…) antwortet sofort statt nach Ablauf.
//   command:<id>  ein Befehl hat ein Ergebnis → der Techniker, der in der Geräteansicht auf eine
//                 Dienstliste wartet, bekommt sie in dem Moment, in dem der Agent sie liefert.
//
// Bewusst ohne Postgres LISTEN/NOTIFY: doku läuft als EIN Prozess. Die Datenbank bleibt die
// Wahrheit (Kap. 133) — der Wecker spart nur das Warten. Geht ein Signal verloren (zweiter
// Prozess, Neustart), antwortet der Long-Poll eben nach Ablauf mit dem, was in der Tabelle steht,
// und der Agent fragt sofort wieder. Falsch wird dadurch nichts, höchstens ein paar Sekunden
// langsamer. Sollte doku je mehrfach laufen, ist das die eine Stelle, an der NOTIFY hineinkommt.
const { EventEmitter } = require("events");

const bus = new EventEmitter();
// 3000 Agenten halten je einen Long-Poll offen; die Standardgrenze von 10 Zuhörern gilt je
// Ereignisname, nicht insgesamt, aber mehrere Techniker auf demselben Befehl sollen keine
// Warnung erzeugen.
bus.setMaxListeners(0);

function wait(eventName, ms) {
  return new Promise((resolve) => {
    let timer = null;
    const done = (value) => {
      clearTimeout(timer);
      bus.removeListener(eventName, done);
      resolve(value === undefined ? true : value);
    };
    timer = setTimeout(() => {
      bus.removeListener(eventName, done);
      resolve(false);
    }, Math.max(0, ms));
    bus.once(eventName, done);
  });
}

module.exports = {
  notifyAgent: (agentId) => bus.emit(`agent:${agentId}`, true),
  waitForAgent: (agentId, ms) => wait(`agent:${agentId}`, ms),
  notifyCommand: (commandId) => bus.emit(`command:${commandId}`, true),
  waitForCommand: (commandId, ms) => wait(`command:${commandId}`, ms),
  // Für Tests: wie viele warten gerade?
  listeners: (name) => bus.listenerCount(name),
};
