// E-Mail-Sicherheit (SPF/DKIM/DMARC) als Monitor-Art. Folgt dem Checker-Vertrag aus
// ../checkers.js: { up, latencyMs, detail, meta } zurückgeben und nie werfen.
//
// Die Bewertungslogik selbst liegt in ../email-security.js — einer byteidentischen Kopie der
// gleichnamigen Datei aus lookup (Sync-Test: test/email-security-sync.test.js). Hier wird sie nur
// zusammengesetzt und in ein Monitor-Ergebnis übersetzt, damit eine Korrektur an der Bewertung in
// beiden Apps identisch wirkt. MTA-STS/TLS-RPT/BIMI bleiben bewusst bei lookup: die brauchen eine
// HTTPS-Abfrage bzw. sind rein optional und taugen nicht als Alarmgrund.
//
// Reine DNS-Abfragen über den Container-Resolver — kein SSRF-Guard nötig (siehe ../ssrf.js).
const dnsPromises = require("dns").promises;
const {
  COMMON_DKIM_SELECTORS,
  resolveSpfChain,
  evaluateSpf,
  checkDkimSelectors,
  evaluateDkim,
  evaluateDmarc,
} = require("@emha/stack-core/email-security");

const DKIM_SELECTOR_RE = /^[a-z0-9._-]{1,63}$/i;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

// „Kein Eintrag“ ist bei SPF/DKIM/DMARC ein Befund, kein Ausfall. Alles andere (SERVFAIL, REFUSED,
// Timeout) heißt: wir wissen es nicht — dann darf der Monitor nicht „fehlt“ melden und einen
// Fehlalarm auslösen, sondern meldet die fehlgeschlagene Abfrage.
const SOFT_DNS_CODES = new Set(["ENOTFOUND", "ENODATA", "NOTFOUND", "NXDOMAIN"]);

function normalizeDomain(target) {
  return String(target || "")
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, "")
    .replace(/^.*@/, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.$/, "");
}

function selectorsFor(config) {
  const extra = Array.isArray(config.dkimSelectors) ? config.dkimSelectors : [];
  const custom = extra.map((s) => String(s).trim().toLowerCase()).filter((s) => DKIM_SELECTOR_RE.test(s));
  return [...new Set([...custom, ...COMMON_DKIM_SELECTORS])];
}

// Die Lib fängt DNS-Fehler selbst ab (ein fehlender include-TXT ist dort ein Issue, keine
// Exception). Damit ein echter Resolver-Aussetzer trotzdem sichtbar wird, hängt sich dieser
// Wrapper dazwischen und merkt sich harte Fehler — aber nur für die beiden Namen, die das Urteil
// tragen (Domain selbst und _dmarc): ein SERVFAIL beim Raten eines DKIM-Selectors oder bei einem
// fremden include darf den Monitor nicht rot färben.
function wrapResolver(resolver, criticalNames, failures) {
  return {
    resolveTxt: async (name) => {
      try {
        return await resolver.resolveTxt(name);
      } catch (err) {
        const code = (err && err.code) || "";
        if (!SOFT_DNS_CODES.has(code) && criticalNames.has(String(name).toLowerCase())) {
          failures.push({ name: String(name), code: code || "unbekannt" });
        }
        throw err;
      }
    },
  };
}

function severityOf(status) {
  return status === "fail" ? "fail" : status === "warn" ? "warn" : "info";
}

// Ein Abschnitt (spf/dkim/dmarc) steuert seine Empfehlung (wenn nicht ok) und seine Einzel-Issues
// bei. Einzel-Issues werden nie als „info“ geführt: sie stehen nur da, wenn etwas nicht stimmt.
function addSection(issues, section) {
  const severity = severityOf(section.status);
  if (section.status !== "ok" && section.recommendation) issues.push({ severity, text: section.recommendation });
  for (const text of section.issues || []) {
    issues.push({ severity: severity === "info" ? "warn" : severity, text: String(text) });
  }
}

function dkimCountLabel(count) {
  return count === 1 ? "DKIM 1 Selektor" : `DKIM ${count} Selektoren`;
}

async function checkEmailsec(target, config = {}, deps = { dnsResolver: dnsPromises }) {
  const startedAt = Date.now();
  const resolver = (deps && deps.dnsResolver) || dnsPromises;
  const host = normalizeDomain(target);
  if (!host || host.length > 253 || !HOST_RE.test(host)) {
    return { up: false, latencyMs: null, detail: "Ungültige Domain", meta: null };
  }

  const timeoutMs = Math.min(Math.max(config.timeoutMs || 8000, 1000), 20000);
  let timer = null;
  try {
    const selectors = selectorsFor(config);
    const failures = [];
    const guarded = wrapResolver(resolver, new Set([host, `_dmarc.${host}`]), failures);

    const work = (async () => {
      const [spfState, dkimFound, dmarcTxts] = await Promise.all([
        resolveSpfChain(host, guarded).catch((err) => ({
          lookups: 0,
          issues: [err && err.message ? err.message : "SPF-Prüfung fehlgeschlagen"],
          top: null,
        })),
        checkDkimSelectors(host, guarded, selectors),
        guarded
          .resolveTxt(`_dmarc.${host}`)
          .then((r) => r.map((chunks) => chunks.join("")))
          .catch(() => []),
      ]);
      return { spfState, dkimFound, dmarcTxts };
    })();

    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { isTimeout: true })), timeoutMs);
    });
    const { spfState, dkimFound, dmarcTxts } = await Promise.race([work, timeout]);

    if (failures.length > 0) {
      return {
        up: false,
        latencyMs: Date.now() - startedAt,
        detail: `DNS-Abfrage fehlgeschlagen (${failures[0].code})`,
        meta: null,
      };
    }

    const spf = evaluateSpf(spfState);
    const dkim = evaluateDkim(dkimFound, selectors);
    const dmarcRecord = dmarcTxts.find((t) => /^v=DMARC1(\s|;|$)/i.test(t)) || null;
    const dmarc = evaluateDmarc(dmarcRecord);

    const lookups = spf.lookupCount || 0;
    // Mehrere SPF-Einträge an der Domain sind laut RFC 7208 ein PermError — die Lib führt das als
    // Issue, nicht als Status, also hier eigens abfragen.
    // ... aber nur an der überwachten Domain. Die Lib erzeugt denselben Issue für jede Domain der
    // include-Kette; ein fremder Anbieter mit zwei SPF-Records würde den Kunden-Monitor sonst auf
    // „gestört" setzen, obwohl der Kunde nichts falsch gemacht hat und nichts reparieren kann.
    const spfMultiple = (spf.issues || []).some((i) => i.startsWith(`Mehrere SPF-Einträge bei ${host} `));
    const spfOk = spf.found && spf.status !== "fail" && !spfMultiple && lookups <= 10;
    const dmarcPolicy = dmarc.parsed ? dmarc.parsed.p : null;
    const dmarcOk = dmarc.found && dmarc.status !== "fail";
    const dkimRequired = config.requireDkim === true;
    const enforceRequired = config.requireDmarcEnforce === true;
    const dkimOk = !dkimRequired || dkim.found;
    const enforceOk = !enforceRequired || dmarcPolicy === "quarantine" || dmarcPolicy === "reject";

    const issues = [];
    addSection(issues, spf);
    addSection(issues, dkim);
    addSection(issues, dmarc);
    if (dkimRequired && !dkim.found) {
      issues.push({ severity: "fail", text: "DKIM ist für diesen Monitor verlangt, aber bei keinem geprüften Selektor gefunden" });
    }
    if (enforceRequired && !enforceOk) {
      issues.push({
        severity: "fail",
        text: `DMARC-Durchsetzung ist für diesen Monitor verlangt, aktuell aber „p=${dmarcPolicy || "fehlt"}“`,
      });
    }

    const up = spfOk && dmarcOk && dkimOk && enforceOk;
    const warn = up && issues.some((i) => i.severity === "warn");

    const parts = [];
    parts.push(spf.found ? `${spfOk ? "SPF ok" : "SPF fehlerhaft"} (${lookups} Lookups)` : "SPF fehlt");
    if (dkim.found) parts.push(dkimCountLabel(dkimFound.length));
    else if (dkimRequired) parts.push("DKIM fehlt");
    parts.push(dmarc.found ? (dmarcPolicy ? `DMARC p=${dmarcPolicy}` : "DMARC fehlerhaft") : "DMARC fehlt");

    return {
      up,
      latencyMs: Date.now() - startedAt,
      detail: parts.join(" · "),
      meta: {
        spf: { present: spf.found, lookups, issues: spf.issues || [] },
        dkim: { found: dkimFound.map((f) => f.selector) },
        dmarc: { present: dmarc.found, policy: dmarcPolicy, issues: dmarc.issues || [] },
        issues,
        warn,
      },
    };
  } catch (err) {
    if (err && err.isTimeout) {
      return { up: false, latencyMs: Date.now() - startedAt, detail: "DNS-Abfrage fehlgeschlagen (Zeitüberschreitung)", meta: null };
    }
    return { up: false, latencyMs: Date.now() - startedAt, detail: "E-Mail-Sicherheit nicht prüfbar", meta: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = { checkEmailsec, normalizeDomain, selectorsFor, COMMON_DKIM_SELECTORS };
