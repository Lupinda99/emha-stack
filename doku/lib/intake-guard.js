// Fehlalarm-Schutz „Wir sind es, nicht der Kunde" (Tiefen-Audit A8, Paket P0-2; Szenarien 10, 11, 13).
//
// Ein Offline-Alarm sagt „dieses Gerät meldet sich nicht". Das stimmt nur, wenn WIR zugehört haben.
// Drei Fälle, in denen das nicht so ist, und was dieses Modul daraus macht:
//
//   1. Wiederanlauf: der doku-Prozess (oder der ganze VPS) war weg, oder die Datenbank kommt aus
//      einem Backup. Dann steht in last_heartbeat_at überall ein alter Wert, und der erste
//      Check-Lauf hielte jeden Server für „seit 2 h offline". Deshalb zählt die Offline-Zeit ab
//      dem Moment, ab dem wir wieder hören (listeningSince), und in den ersten STARTUP_GRACE
//      Minuten öffnet sich gar kein Offline-Alarm.
//   2. Eingangslücke im laufenden Betrieb (Zertifikat abgelaufen, Caddy-Route kaputt, Netz des
//      VPS gestört): der Prozess läuft, aber keiner oder ein großer Teil der Agenten kommt durch.
//      Dann kein einziger Offline-Alarm, sondern EIN Ereignis „Agent-Eingang gestört" an die
//      kundenübergreifenden Alarmregeln (rmm-monitor.js → alert-notifier.notifyInternal).
//   3. Standort offline (Stromausfall, Leitung weg): viele Geräte EINES Kunden-Standorts
//      verstummen gleichzeitig. Statt eines Alarms je Server EIN Sammelalarm „Standort offline";
//      die Einzelalarme bleiben angehalten, auch für Alarm → Ticket (kein Ticketsturm).
//
// Alles hier ist rein und arbeitet nur auf den Lebenszeichen (last_heartbeat_at/last_seen_at),
// die ohnehin im Schnappschuss stehen. Der Zustand (seit wann hören wir wieder, welche Standorte
// sind still, seit wann wieder da) liegt im Prozess — nach einem Neustart rechnet er sich aus den
// Lebenszeichen neu, und genau der Neustart ist Fall 1.

const MIN = 60000;

const DEFAULTS = Object.freeze({
  // Kein einziges Lebenszeichen seit so langer Zeit = wir hören nichts. Heartbeat alle 60 s ± 25 %.
  intakeGapMs: 3 * MIN,
  // Ab hier gilt ein einzelner Agent als „still" (für Anteile, nicht für den Alarm selbst).
  silentMs: 5 * MIN,
  // Grundgesamtheit eines Standorts/der Flotte: wer bis so lange vor dem letzten Lebenszeichen
  // noch da war. Abends ausgeschaltete Arbeitsplätze fallen damit heraus — sie verstummen über
  // Stunden verteilt, nicht gleichzeitig.
  lookbackMs: 30 * MIN,
  // Nach einem Wiederanlauf mindestens so lange keine Offline-Alarme, auch bei kurzer Schwelle.
  startupGraceMs: 3 * MIN,
  // Standort offline: mindestens so viele Agenten, davon mindestens dieser Anteil GLEICHZEITIG
  // still (letzte Lebenszeichen höchstens simultaneousMs auseinander: Heartbeat 75 s, Messwerte
  // ohne Dienst 5 min). Arbeitsplätze, die über den Abend verteilt ausgehen, sind nicht
  // gleichzeitig. Hat der Standort Server, muss mindestens einer davon mit verstummt sein — sonst
  // ist es kein Stromausfall, sondern Feierabend (oder ein einzelner Server, der dann einzeln alarmiert).
  siteMin: 3,
  siteShare: 0.6,
  simultaneousMs: 6 * MIN,
  // Grundgesamtheit eines Standorts: seine aktiven Agenten, die sich in den letzten 7 Tagen
  // gemeldet haben (Karteileichen zählen nicht). Einmal als offline erkannt, bleibt ein Standort
  // es, solange mindestens die Hälfte der damals Betroffenen still ist — ein einzelner Agent an
  // USV oder LTE-Router, der weiter meldet, schließt den Sammelalarm nicht vorzeitig.
  sitePopMs: 7 * 24 * 60 * MIN,
  siteStayShare: 0.5,
  // Totale Stille zählt als Eingangslücke erst ab so vielen Agenten bei mindestens so vielen
  // Kunden — ein Ein-Kunden-Bestand ist sonst nicht von „Standort offline" zu unterscheiden.
  fleetMin: 3,
  fleetMinCustomers: 2,
  // Teilweise Eingangslücke: Server schalten nicht abends ab. Ist ein großer Teil der Server bei
  // mehreren Kunden gleichzeitig still, liegt es an uns (oder am Weg zu uns).
  serverMin: 10,
  serverShare: 0.3,
  serverMinCustomers: 3,
  serverLookbackMs: 120 * MIN,
});

const SERVER_ROLES = new Set(["windows-server", "domain-controller", "terminal-server", "hyper-v-host"]);

const ms = (d) => (d ? new Date(d).getTime() : null);

// Lebenszeichen eines Agenten — dieselbe Regel wie checks.js (agent_offline_minutes): im
// Dienstmodus der Heartbeat, sonst der letzte Kontakt überhaupt.
function stampOf(agent) {
  if (!agent) return null;
  return ms(agent.service_mode ? agent.last_heartbeat_at || agent.last_seen_at : agent.last_seen_at);
}

function siteKey(dev) {
  return `${dev.customer_id}:${dev.location_id || 0}`;
}

function createState(processStartedAt = new Date()) {
  return {
    processStartedAt: new Date(processStartedAt),
    // Letztes Lebenszeichen VOR dem Prozessstart (noteStartup, aus der Datenbank beim Booten).
    preStartLast: undefined,
    startupChecked: false,
    listeningSince: null,     // ab hier hören wir (wieder) zu; null = ohne Unterbrechung
    gap: null,                // laufende Eingangslücke { kind, since, silent, total, customers }
    lastOutage: null,         // letzte erkannte Lücke { kind, from, to }
    siteOffline: new Map(),   // siteKey → { since, silent, total, customerId, locationId }
    siteRecoveredAt: new Map(), // siteKey → Date (Standort ist wieder da; Offline-Zeit zählt ab hier)
  };
}

// Beim Start des Prozesses: das letzte Lebenszeichen, das VOR dem Start in der Datenbank stand.
function noteStartup(state, lastStampBeforeStart) {
  state.preStartLast = lastStampBeforeStart ? ms(lastStampBeforeStart) : null;
}

// Ein Check-Lauf: Lage bewerten, Zustand fortschreiben. devices = Schnappschuss aus
// rmm-monitor.loadSnapshots (agent, role, customer_id, location_id). Rückgabe: events für Audit
// und Benachrichtigung ({ type: "startup-gap" | "gap-start" | "gap-end" | "site-offline" |
// "site-back", … }).
function assess(state, devices, { now = new Date(), opts = {} } = {}) {
  const o = { ...DEFAULTS, ...opts };
  const t = now.getTime();
  const events = [];
  const live = [];
  for (const d of devices) {
    if (!d.agent || (d.agent.status !== "active" && d.agent.status !== "quarantined")) continue;
    const s = stampOf(d.agent);
    if (s !== null) live.push({ d, t: s });
  }
  const fleetLast = live.length ? Math.max(...live.map((x) => x.t)) : null;

  // 1. Wiederanlauf: hat vor dem Start länger niemand gesprochen, als eine Eingangslücke dauert,
  //    waren wir weg (Ausfall, Neustart nach langer Pause, Restore) — ab dem Start neu zählen.
  if (!state.startupChecked) {
    state.startupChecked = true;
    const start = state.processStartedAt.getTime();
    let before = state.preStartLast;
    if (before === undefined) {
      const older = live.filter((x) => x.t < start).map((x) => x.t);
      before = older.length ? Math.max(...older) : null;
    }
    if (before !== null && start - before > o.intakeGapMs) {
      state.listeningSince = new Date(start);
      state.lastOutage = { kind: "start", from: new Date(before), to: new Date(start) };
      events.push({ type: "startup-gap", from: new Date(before), to: new Date(start) });
    }
  }

  // 2. Eingangslücke im laufenden Betrieb. Nicht in den ersten Minuten nach dem Prozessstart: dann
  //    hat sich schlicht noch niemand wieder gemeldet (das ist Fall 1, nicht „Eingang gestört").
  //    Stille zählt frühestens ab dem Start.
  const start = state.processStartedAt.getTime();
  const quietSince = (x) => t - Math.max(x.t, start);
  let gap = null;
  if (fleetLast !== null && t - start >= o.startupGraceMs) {
    const pop = live.filter((x) => x.t >= fleetLast - o.lookbackMs);
    const customers = new Set(pop.map((x) => x.d.customer_id));
    if (t - Math.max(fleetLast, start) > o.intakeGapMs && pop.length >= o.fleetMin && customers.size >= o.fleetMinCustomers) {
      gap = { kind: "total", since: new Date(Math.max(fleetLast, start)), silent: pop.length, total: pop.length, customers: customers.size };
    } else {
      const servers = live.filter((x) => SERVER_ROLES.has(x.d.role) && x.t >= fleetLast - o.serverLookbackMs);
      const silent = servers.filter((x) => quietSince(x) > o.silentMs);
      const silentCustomers = new Set(silent.map((x) => x.d.customer_id));
      if (servers.length >= o.serverMin && silent.length / servers.length > o.serverShare && silentCustomers.size >= o.serverMinCustomers) {
        gap = { kind: "partial", since: new Date(Math.max(...silent.map((x) => x.t))), silent: silent.length, total: servers.length, customers: silentCustomers.size };
      }
    }
  }
  if (gap && !state.gap) {
    state.gap = gap;
    events.push({ type: "gap-start", gap });
  } else if (gap) {
    state.gap = { ...gap, since: state.gap.since };
  } else if (state.gap) {
    const ended = state.gap;
    state.gap = null;
    state.listeningSince = new Date(t);
    state.lastOutage = { kind: ended.kind, from: ended.since, to: new Date(t) };
    events.push({ type: "gap-end", gap: ended, at: new Date(t) });
  }

  // 3. Standorte. Während einer Eingangslücke weiß niemand etwas über einzelne Standorte — der
  //    bisherige Stand bleibt dann eingefroren. Ebenso in der Schonfrist nach einem Wiederanlauf:
  //    dann hat sich schlicht noch nicht jeder gemeldet, und ein Standort, dessen Agenten erst in
  //    der zweiten Minute durchkommen, wäre sonst kurz „offline".
  if (sitesAssessed(state, { now, opts })) {
    const bySite = new Map();
    for (const x of live) {
      const k = siteKey(x.d);
      if (!bySite.has(k)) bySite.set(k, []);
      bySite.get(k).push(x);
    }
    const seen = new Set();
    const isServer = (x) => SERVER_ROLES.has(x.d.role);
    const isSilent = (x) => quietSince(x) > o.silentMs;
    // Gleichzeitig verstummt: letzte Lebenszeichen höchstens simultaneousMs vor dem jüngsten.
    const together = (xs) => {
      if (!xs.length) return [];
      const last = Math.max(...xs.map((x) => x.t));
      return xs.filter((x) => x.t >= last - o.simultaneousMs);
    };
    for (const [k, xs] of bySite) {
      seen.add(k);
      const pop = xs.filter((x) => t - x.t <= o.sitePopMs);
      const silent = pop.filter(isSilent);
      const was = state.siteOffline.get(k);
      let offline;
      let since = was ? was.since : null;
      if (was) {
        // Bleiben: die Betroffenen von damals sind noch überwiegend still.
        const members = pop.filter((x) => was.members.has(x.d.agent.id));
        offline = members.length > 0 && members.filter(isSilent).length / members.length >= o.siteStayShare;
      } else {
        // Eintreten: genug still, und zwar gleichzeitig — mit Servern entscheiden die Server
        // (Arbeitsplätze gehen abends ohnehin aus), ohne Server alle.
        const servers = pop.filter(isServer);
        const base = servers.length ? servers : pop;
        const tog = together(base.filter(isSilent));
        offline = pop.length >= o.siteMin && silent.length / pop.length >= o.siteShare && tog.length / base.length >= o.siteShare;
        if (offline) since = new Date(Math.max(...tog.map((x) => x.t)));
      }
      if (offline) {
        const info = { since, silent: silent.length, total: pop.length, servers: silent.filter(isServer).length,
          members: was ? was.members : new Set(silent.map((x) => x.d.agent.id)),
          customerId: xs[0].d.customer_id, locationId: xs[0].d.location_id || null };
        state.siteOffline.set(k, info);
        if (!was) events.push({ type: "site-offline", key: k, ...info });
      } else if (was) {
        state.siteOffline.delete(k);
        state.siteRecoveredAt.set(k, new Date(t));
        events.push({ type: "site-back", key: k, ...was, at: new Date(t) });
      }
    }
    // Standort ohne einen einzigen Agenten mehr (alle außer Betrieb genommen): vergessen — und wie
    // eine Rückkehr melden, damit ein offener Sammelalarm nicht für immer stehen bleibt.
    for (const [k, was] of [...state.siteOffline]) {
      if (seen.has(k)) continue;
      state.siteOffline.delete(k);
      events.push({ type: "site-back", key: k, ...was, at: new Date(t) });
    }
    for (const [k, at] of state.siteRecoveredAt) if (t - at.getTime() > 24 * 60 * MIN) state.siteRecoveredAt.delete(k);
  }
  return events;
}

// Sind die Standorte in diesem Lauf bewertet worden? Nicht während einer Eingangslücke und nicht
// in der Schonfrist — dann ist „kein Standort still" keine Aussage, und ein offener Sammelalarm
// darf nicht geschlossen werden.
function sitesAssessed(state, { now = new Date(), opts = {} } = {}) {
  const o = { ...DEFAULTS, ...opts };
  return !state.gap && !(state.listeningSince && now.getTime() - state.listeningSince.getTime() < o.startupGraceMs);
}

// Schutz für EIN Gerät, wie ihn checks.verdict() für agent_offline_minutes (und rmm-monitor für
// veraltete SNMP-Ergebnisse) braucht:
//   { hold: "gap" | "grace" | "site", siteKey?, siteSince? }  → nicht urteilen (kein Öffnen, kein Schließen)
//   { since: Date }                               → Offline-Zeit frühestens ab since zählen
//   null                                          → nichts zu beachten
function guardFor(state, dev, { now = new Date(), opts = {} } = {}) {
  const o = { ...DEFAULTS, ...opts };
  if (state.gap) return { hold: "gap" };
  const k = siteKey(dev);
  const cands = [ms(state.listeningSince), ms(state.siteRecoveredAt.get(k))].filter((x) => x !== null);
  const since = cands.length ? Math.max(...cands) : null;
  if (since !== null && now.getTime() - since < o.startupGraceMs) return { hold: "grace" };
  if (state.siteOffline.has(k)) return { hold: "site", siteKey: k, siteSince: state.siteOffline.get(k).since || null };
  return since !== null ? { since: new Date(since) } : null;
}

// Darf ein kundenübergreifendes Urteil über „wer ist still" fallen (Gesundheits-Tor der
// Patch-Engine, Re-Audit R1 N5)? Rückgabe: Grund, warum nicht, oder null.
//   "startup" — der Check-Lauf hat die Lage seit dem Prozessstart noch nicht bewertet (ein
//               Wiederanlauf wäre noch gar nicht erkannt)
//   "gap"     — Agent-Eingang gestört
//   "grace"   — Schonfrist nach Wiederanlauf oder Ende einer Eingangslücke
function judgeHold(state, { now = new Date(), opts = {} } = {}) {
  const o = { ...DEFAULTS, ...opts };
  if (!state.startupChecked) return "startup";
  if (state.gap) return "gap";
  if (state.listeningSince && now.getTime() - state.listeningSince.getTime() < o.startupGraceMs) return "grace";
  return null;
}

// Für Oberfläche und /api/rmm/overview.
function status(state, { now = new Date(), opts = {} } = {}) {
  const o = { ...DEFAULTS, ...opts };
  const ls = ms(state.listeningSince);
  return {
    processStartedAt: state.processStartedAt.toISOString(),
    listeningSince: ls ? new Date(ls).toISOString() : null,
    graceUntil: ls && now.getTime() - ls < o.startupGraceMs ? new Date(ls + o.startupGraceMs).toISOString() : null,
    gap: state.gap ? { ...state.gap, since: state.gap.since.toISOString() } : null,
    lastOutage: state.lastOutage
      ? { kind: state.lastOutage.kind, from: state.lastOutage.from.toISOString(), to: state.lastOutage.to.toISOString() }
      : null,
    sitesOffline: [...state.siteOffline.entries()].map(([key, s]) => ({ key, customerId: s.customerId, locationId: s.locationId,
      since: s.since.toISOString(), silent: s.silent, total: s.total, servers: s.servers })),
  };
}

module.exports = { DEFAULTS, SERVER_ROLES, stampOf, siteKey, createState, noteStartup, assess, sitesAssessed, guardFor, judgeHold, status };
