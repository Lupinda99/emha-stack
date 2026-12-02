// Live-Terminal-Kanal (Masterplan Kap. 86, Interactive Mode): prozessinterne Puffer je Sitzung.
//
// Bewusst kein WebSocket: beide Seiten (Browser und Agent) sprechen ohnehin HTTPS über Caddy, und
// ein Long-Poll je Richtung liefert Tastendruck-zu-Ausgabe in der Größenordnung einer Rundreise —
// für eine Shell reicht das, und es braucht keine neue Abhängigkeit, keine Caddy-Sonderregel und
// keinen zweiten Authentifizierungsweg für den Agenten.
//
// Die Datenbank kennt die Sitzung (wer, wann, welches Gerät) und jede EINGABE (Audit). Die Ausgabe
// lebt nur hier im Speicher, als Ringpuffer mit fortlaufender Nummer — ein Browser, der kurz weg
// war, holt nach, was er verpasst hat, solange es noch im Puffer liegt.
const { EventEmitter } = require("events");

const MAX_OUTPUT_CHUNKS = 2000;          // ~ ein paar MB Rückblick
const MAX_CHUNK_CHARS = 64 * 1024;
const MAX_PENDING_INPUT = 200;
const IDLE_CLOSE_MS = 15 * 60 * 1000;    // ohne Eingabe und Ausgabe endet eine Sitzung nach 15 min

const sessions = new Map();
const bus = new EventEmitter();
bus.setMaxListeners(0);

function create(id, { agentId, openedBy, openedByUid = "", shell }) {
  const s = { id, agentId, openedBy, openedByUid, shell, output: [], seq: 0, input: [], closed: false, closeReason: "", lastActivity: Date.now(), agentSeen: false };
  sessions.set(id, s);
  return s;
}

function get(id) {
  return sessions.get(id) || null;
}

function touch(s) { s.lastActivity = Date.now(); }

function wait(event, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { bus.removeListener(event, done); resolve(false); }, ms);
    function done() { clearTimeout(timer); resolve(true); }
    bus.once(event, done);
  });
}

// Browser → Agent
function pushInput(s, text) {
  if (s.closed) return false;
  if (s.input.length >= MAX_PENDING_INPUT) return false;
  s.input.push(String(text));
  touch(s);
  bus.emit(`in:${s.id}`);
  return true;
}

async function takeInput(s, waitMs) {
  s.agentSeen = true;
  if (s.input.length === 0 && !s.closed && waitMs > 0) await wait(`in:${s.id}`, waitMs);
  const lines = s.input.splice(0, s.input.length);
  return { lines, closed: s.closed };
}

// Agent → Browser
function pushOutput(s, text) {
  const t = String(text || "");
  if (!t) return;
  for (let i = 0; i < t.length; i += MAX_CHUNK_CHARS) {
    s.seq += 1;
    s.output.push({ seq: s.seq, text: t.slice(i, i + MAX_CHUNK_CHARS) });
  }
  if (s.output.length > MAX_OUTPUT_CHUNKS) s.output.splice(0, s.output.length - MAX_OUTPUT_CHUNKS);
  touch(s);
  bus.emit(`out:${s.id}`);
}

async function takeOutput(s, after, waitMs) {
  const pick = () => s.output.filter((c) => c.seq > after);
  let chunks = pick();
  if (chunks.length === 0 && !s.closed && waitMs > 0) {
    await wait(`out:${s.id}`, waitMs);
    chunks = pick();
  }
  return { chunks, closed: s.closed, closeReason: s.closeReason, agentSeen: s.agentSeen, last: s.seq };
}

function close(s, reason) {
  if (s.closed) return false;
  s.closed = true;
  s.closeReason = reason;
  bus.emit(`in:${s.id}`);
  bus.emit(`out:${s.id}`);
  // Den Puffer noch eine Weile halten, damit der Browser die letzten Zeilen sieht.
  setTimeout(() => sessions.delete(s.id), 5 * 60 * 1000).unref();
  return true;
}

// Aufgegebene Sitzungen schließen (niemand tippt, nichts kommt). Rückgabe: geschlossene IDs.
function sweep(now = Date.now()) {
  const closed = [];
  for (const s of sessions.values()) {
    if (!s.closed && now - s.lastActivity > IDLE_CLOSE_MS) {
      close(s, "15 Minuten ohne Aktivität");
      closed.push(s.id);
    }
  }
  return closed;
}

module.exports = { create, get, pushInput, takeInput, pushOutput, takeOutput, close, sweep, _sessions: sessions };
