// Uhrzeit-Abweichung der Agenten (Tiefen-Audit A8, Paket P1-5, Szenario 12; Review H1/H2).
//
// collectedAt kommt von der Uhr des Agenten. Zwei Dinge verfälschen den Abstand zur Empfangszeit:
//   - eine falsch gehende Uhr (dauerhaft, für jedes Paket gleich) — das ist die Abweichung, die
//     wir wissen wollen;
//   - die Warteschlange des Agenten (ApiClient.cs Spool): nach einer Störung schickt er bis zu 600
//     liegengebliebene Pakete hintereinander, jedes mit seiner alten Sammelzeit.
// Die agenttypische Abweichung ist deshalb NICHT „Empfang − Sammelzeit des letzten Pakets",
// sondern ein Minimum, das nur unter Bedingungen wächst:
//   - kleiner wird sie sofort (ein Paket kann nicht früher gesammelt als empfangen sein);
//   - größer nur, wenn zwei Pakete im normalen Takt (mindestens SPACING_MS auseinander empfangen)
//     dieselbe größere Abweichung zeigen. Nachgereichte Pakete kommen Sekunden nacheinander an und
//     erfüllen das nie;
//   - ein Paket, das älter gesammelt ist als das zuletzt gesehene, zählt gar nicht (H2).
// agent-api.js speichert damit die KORRIGIERTE Sammelzeit (collectedAt + Abweichung) in
// rmm_device_metrics.collected_at: „neueste Messung" und Frische hängen an unserer Uhr, und ein
// nachgereichtes Paket steht mit seinem echten, alten Zeitpunkt da — veraltet, kein Urteil.
// Der Wert liegt in rmm_agents.clock_offset_seconds (Migration 041); der Speicher hier hält nur den
// Zustand zwischen zwei Paketen.
//
// Vorzeichen: positiv = die Uhr des Agenten geht NACH, negativ = sie geht VOR.

const SPACING_MS = 60 * 1000;
const JITTER_S = 60;          // so viel darf ein Paket über dem Minimum liegen, ohne etwas zu bedeuten
const CONFIRM_S = 120;        // zwei Kandidaten gelten als „dieselbe" Abweichung
const PERSIST_DELTA_S = 30;   // erst ab dieser Änderung in die Datenbank
const MAX_ENTRIES = 20000;
const store = new Map();      // agentId → { offset, lastRecv, lastCollected, candidate }

function parse(value) {
  if (typeof value !== "string" || value.length > 40) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

function entry(agentId, seed) {
  let st = store.get(agentId);
  if (!st) {
    if (store.size >= MAX_ENTRIES) store.delete(store.keys().next().value);
    st = { offset: Number.isFinite(seed) ? seed : null, stored: Number.isFinite(seed) ? seed : null, lastRecv: null, lastCollected: null, candidate: null };
    store.set(agentId, st);
  }
  return st;
}

// Agent 2.7 misst die Abweichung selbst: serverTime aus der Heartbeat-Antwort gegen die Mitte aus
// Sende- und Empfangszeit (Core/ClockSync.cs). Das ist eine echte Messung statt einer Schätzung
// aus Sammelzeiten — sie gilt sofort. Rückgabe wie observe().
function report(agentId, seed, offsetSeconds) {
  const st = entry(agentId, seed);
  if (!Number.isInteger(offsetSeconds)) return { offset: st.offset, persist: false };
  st.offset = offsetSeconds;
  st.candidate = null;
  const persist = st.stored === null || Math.abs(st.offset - st.stored) >= PERSIST_DELTA_S;
  if (persist) st.stored = st.offset;
  return { offset: st.offset, persist };
}

// Ein Messwertpaket kommt an. seed: gespeicherter Wert aus rmm_agents (nach einem Neustart).
// Rückgabe: { offset, persist } — offset = geltende Abweichung in Sekunden (null ohne gültige Zeit),
// persist = true, wenn der Wert in die Datenbank gehört.
function observe(agentId, seed, collectedAtRaw, now = Date.now()) {
  const t = parse(collectedAtRaw);
  const st = entry(agentId, seed);
  const spaced = st.lastRecv === null || now - st.lastRecv >= SPACING_MS;
  st.lastRecv = now;
  if (t === null) return { offset: st.offset, persist: false };
  const newer = st.lastCollected === null || t > st.lastCollected;
  if (!newer) return { offset: st.offset, persist: false };   // nachgereicht (H2)
  st.lastCollected = t;
  const raw = Math.round((now - t) / 1000);
  if (st.offset === null || raw <= st.offset) {
    st.offset = raw;
    st.candidate = null;
  } else if (raw - st.offset > JITTER_S) {
    if (!spaced) {
      st.candidate = null;   // Pakete Schlag auf Schlag: eine Warteschlange wird geleert
    } else if (st.candidate !== null && Math.abs(raw - st.candidate) <= CONFIRM_S) {
      st.offset = raw;       // zweimal im normalen Takt bestätigt: die Uhr geht jetzt anders
      st.candidate = null;
    } else {
      st.candidate = raw;
    }
  }
  const persist = st.stored === null || Math.abs(st.offset - st.stored) >= PERSIST_DELTA_S;
  if (persist) st.stored = st.offset;
  return { offset: st.offset, persist };
}

// Korrigierte Sammelzeit für die Datenbank: collectedAt + Abweichung. Unbrauchbares oder (auch
// korrigiert) mehr als 5 Minuten in der Zukunft → null, die Datenbank nimmt dann now().
function correctedCollectedAt(collectedAtRaw, offsetSeconds, now = Date.now()) {
  const t = parse(collectedAtRaw);
  if (t === null) return null;
  const c = t + (Number.isFinite(offsetSeconds) ? offsetSeconds : 0) * 1000;
  if (c > now + 5 * 60 * 1000) return null;
  return new Date(c).toISOString();
}

function clear() { store.clear(); }

// Lesbar für Checks und Oberfläche: "geht 7 min vor", "geht ca. 3 h nach". Unter einer Minute
// "synchron" — Messung und Versand eines Messwertpakets dauern selbst ein paar Sekunden.
function describe(skewSeconds) {
  if (skewSeconds === null || skewSeconds === undefined || !Number.isFinite(Number(skewSeconds))) return "";
  const s = Number(skewSeconds);
  const abs = Math.abs(s);
  if (abs < 60) return "synchron";
  const dir = s > 0 ? "nach" : "vor";
  if (abs < 120 * 60) return `geht ${Math.round(abs / 60)} min ${dir}`;
  const h = Math.round(abs / 360) / 10;
  return `geht ca. ${String(h).replace(".", ",")} h ${dir}`;
}

module.exports = { observe, report, correctedCollectedAt, clear, describe, SPACING_MS };
