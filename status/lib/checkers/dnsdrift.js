// DNS-Änderungs-Monitor: vergleicht die aktuellen Records gegen eine beim Anlegen erfasste Basis.
// Wie alle Checker gibt checkDnsDrift { up, latencyMs, detail, meta } zurück und wirft nie.
//
// Reine DNS-Abfragen über den Container-Resolver brauchen keinen SSRF-Guard (siehe lib/ssrf.js):
// wir öffnen keine Verbindung zu einem Ziel, das ein Admin gewählt hat.
//
// snapshotDns/diffSnapshots sind bewusst frei von Checker-Semantik, weil der Server sie beim
// Anlegen eines Monitors und für „Neue Basis übernehmen“ direkt aufruft. Snapshots sind reines
// JSON ({ A: [...], MX: [...] }) und werden so in monitor.config abgelegt.
const dns = require("dns").promises;

const DRIFT_TYPES = ["A", "AAAA", "MX", "NS", "CNAME", "TXT", "SPF", "DMARC", "CAA"];
const DEFAULT_DRIFT_TYPES = ["A", "MX", "NS", "SPF", "DMARC"];

const TYPE_TIMEOUT_MS = 5000;

function normalizeHost(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
}

// Ein Resolver-Aussetzer darf nie als Änderung durchgehen — deshalb unterscheiden wir hart
// zwischen „Name/Typ existiert nicht" (leeres Ergebnis) und „Abfrage fehlgeschlagen" (Fehler).
function isEmptyAnswer(err) {
  return err && (err.code === "ENOTFOUND" || err.code === "ENODATA");
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { isTimeout: true })), timeoutMs);
  });
  // Promise.race hängt an beiden Promises einen Handler, ein später abgelehnter DNS-Aufruf wird
  // also nicht zur unhandled rejection. Der Timer muss trotzdem weg, sonst hält er den Prozess.
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function joinTxt(record) {
  // Node liefert TXT als Array von Chunks (je ≤ 255 Zeichen); ein Record ist die Verkettung.
  return Array.isArray(record) ? record.join("") : String(record);
}

function formatMx(record) {
  return `${Number(record.priority)} ${normalizeHost(record.exchange)}`;
}

function formatCaa(record) {
  const critical = Number(record.critical || 0);
  const tag = Object.keys(record).find((key) => key !== "critical");
  if (!tag) return `${critical}`;
  return `${critical} ${tag} ${normalizeHost(record[tag])}`;
}

/**
 * Erfasst einen Snapshot der gewünschten Record-Typen.
 * @param {string} target Domain oder Hostname
 * @param {string[]} [types] Teilmenge von DRIFT_TYPES (sonst DEFAULT_DRIFT_TYPES)
 * @param {object} [deps] { resolver, timeoutMs } — Tests injizieren einen Fake-Resolver
 * @returns {Promise<Object<string,string[]>>} pro Typ ein sortiertes, normalisiertes String-Array
 * @throws {Error} „DNS-Abfrage fehlgeschlagen: <Typ>" bei SERVFAIL/Timeout/sonstigem Fehler
 */
async function snapshotDns(target, types, deps = {}) {
  const resolver = deps.resolver || dns;
  const timeoutMs = Math.min(Math.max(Number(deps.timeoutMs) || TYPE_TIMEOUT_MS, 1000), 15000);
  const host = normalizeHost(target);
  if (!host) throw new Error("Kein Ziel angegeben");
  const wanted = sanitizeTypes(types);

  // TXT, SPF und DMARC teilen sich Abfragen — einmal pro Name fragen statt einmal pro Typ.
  const txtCache = new Map();
  const txtRecords = (name) => {
    if (!txtCache.has(name)) txtCache.set(name, resolver.resolveTxt(name));
    return txtCache.get(name);
  };

  const query = async (type) => {
    switch (type) {
      case "A":
        return (await resolver.resolve4(host)).map((ip) => String(ip).trim());
      case "AAAA":
        return (await resolver.resolve6(host)).map((ip) => String(ip).trim().toLowerCase());
      case "MX":
        return (await resolver.resolveMx(host)).map(formatMx);
      case "NS":
        return (await resolver.resolveNs(host)).map(normalizeHost);
      case "CNAME":
        return (await resolver.resolveCname(host)).map(normalizeHost);
      case "TXT":
        return (await txtRecords(host)).map(joinTxt);
      case "SPF":
        return (await txtRecords(host)).map(joinTxt).filter((value) => /^v=spf1\b/i.test(value.trim()));
      case "DMARC":
        return (await txtRecords(`_dmarc.${host}`)).map(joinTxt);
      case "CAA":
        return (await resolver.resolveCaa(host)).map(formatCaa);
      default:
        return [];
    }
  };

  const results = await Promise.all(
    wanted.map(async (type) => {
      try {
        const records = await withTimeout(query(type), timeoutMs);
        // Sortiert, damit die Reihenfolge des Resolvers (Round-Robin!) keine Änderung vortäuscht.
        return [type, records.map((value) => String(value)).sort()];
      } catch (err) {
        if (isEmptyAnswer(err)) return [type, []];
        throw new Error(`DNS-Abfrage fehlgeschlagen: ${type}`);
      }
    })
  );

  const snapshot = {};
  for (const [type, records] of results) snapshot[type] = records;
  return snapshot;
}

function sanitizeTypes(types) {
  const list = Array.isArray(types)
    ? types.map((t) => String(t).trim().toUpperCase()).filter((t) => DRIFT_TYPES.includes(t))
    : [];
  const unique = [...new Set(list)];
  const chosen = unique.length ? unique : DEFAULT_DRIFT_TYPES;
  // Immer in DRIFT_TYPES-Reihenfolge, damit detail und meta.diff stabil lesbar bleiben.
  return DRIFT_TYPES.filter((t) => chosen.includes(t));
}

function countValues(list) {
  const counts = new Map();
  for (const value of Array.isArray(list) ? list : []) counts.set(value, (counts.get(value) || 0) + 1);
  return counts;
}

function difference(aCounts, bCounts) {
  const out = [];
  for (const [value, count] of aCounts) {
    const missing = count - (bCounts.get(value) || 0);
    for (let i = 0; i < missing; i += 1) out.push(value);
  }
  return out.sort();
}

/**
 * Vergleicht zwei Snapshots.
 * @returns {Array<{type:string, added:string[], removed:string[]}>} nur Typen mit Unterschied
 */
function diffSnapshots(baseline, current) {
  const base = baseline && typeof baseline === "object" ? baseline : {};
  const now = current && typeof current === "object" ? current : {};
  const extras = Object.keys({ ...base, ...now }).filter((t) => !DRIFT_TYPES.includes(t));
  const types = [...DRIFT_TYPES, ...extras].filter((t) => t in base || t in now);

  const diff = [];
  for (const type of types) {
    // Ein Typ, den es nur auf einer Seite gibt, wird gegen [] verglichen — so taucht ein neu
    // überwachter oder weggefallener Typ als vollständiges Hinzufügen/Entfernen auf.
    const baseCounts = countValues(base[type]);
    const nowCounts = countValues(now[type]);
    const added = difference(nowCounts, baseCounts);
    const removed = difference(baseCounts, nowCounts);
    if (added.length || removed.length) diff.push({ type, added, removed });
  }
  return diff;
}

function formatDate(ms) {
  // Bewusst von Hand formatiert: toLocaleDateString("de-DE") liefert je nach ICU-Ausbau des
  // Images „18.9.2026" statt „18.09.2026".
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
}

function formatDiff(diff) {
  return diff
    .map(({ type, added, removed }) => {
      const parts = [];
      if (added.length) parts.push(`+${added.length}`);
      if (removed.length) parts.push(`−${removed.length}`);
      return `${type} geändert (${parts.join(" ")})`;
    })
    .join(" · ");
}

/**
 * Checker: vergleicht den aktuellen Zustand gegen config.baseline.
 * Die Basis wird ausschließlich vom Server geschrieben (Anlegen / „Neue Basis übernehmen"),
 * nie vom Checker — sonst würde sich eine Änderung nach dem ersten Lauf selbst bestätigen.
 */
async function checkDnsDrift(target, config = {}, deps = {}) {
  const startedAt = Date.now();
  const types = sanitizeTypes(config.types);
  const baseline = config.baseline;
  if (!baseline || typeof baseline !== "object" || Array.isArray(baseline)) {
    return {
      up: false,
      latencyMs: null,
      detail: "Keine DNS-Basis erfasst — Monitor neu anlegen oder Basis übernehmen",
      meta: null,
    };
  }

  let current;
  try {
    current = await snapshotDns(target, types, { ...deps, timeoutMs: config.timeoutMs });
  } catch (err) {
    return { up: false, latencyMs: Date.now() - startedAt, detail: err.message, meta: null };
  }

  const latencyMs = Date.now() - startedAt;
  const diff = diffSnapshots(baseline, current);
  const baselineAt = Number(config.baselineAt) || null;
  // current immer mitliefern: „Neue Basis übernehmen" in der Oberfläche kommt damit ohne
  // zweite Abfrage aus.
  const meta = { diff, current, baselineAt };

  if (!diff.length) {
    const since = baselineAt ? `Unverändert seit ${formatDate(baselineAt)}` : "Unverändert";
    return { up: true, latencyMs, detail: `${since} · ${types.join(", ")}`, meta };
  }
  return { up: false, latencyMs, detail: formatDiff(diff), meta };
}

module.exports = { snapshotDns, diffSnapshots, checkDnsDrift, DRIFT_TYPES, DEFAULT_DRIFT_TYPES };
