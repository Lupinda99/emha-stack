"use strict";

// --- SPF -------------------------------------------------------------------
// RFC 7208 §4.6.4: at most 10 DNS-lookup mechanisms/modifiers (include, a, mx,
// ptr, exists, redirect) may be evaluated; "all"/"ip4"/"ip6" never count.
const SPF_LOOKUP_TYPES = new Set(["include", "a", "mx", "ptr", "exists", "redirect"]);
const QUALIFIER_LABEL = { "-": "fail", "~": "softfail", "?": "neutral", "+": "pass" };

function parseSpfRecord(raw) {
  const text = String(raw || "").trim();
  const valid = /^v=spf1(\s|$)/i.test(text);
  const terms = text.split(/\s+/).filter(Boolean).slice(1); // drop "v=spf1"
  const mechanisms = [];
  let allQualifier = null;
  for (const term of terms) {
    const modMatch = term.match(/^(redirect|exp)=(.+)$/i);
    if (modMatch) {
      mechanisms.push({ type: modMatch[1].toLowerCase(), qualifier: null, value: modMatch[2] });
      continue;
    }
    const m = term.match(/^([+\-~?]?)(all|include|a|mx|ptr|ip4|ip6|exists)(:(.*))?$/i);
    if (!m) {
      mechanisms.push({ type: "unknown", qualifier: null, value: term });
      continue;
    }
    const qualifier = m[1] || "+";
    const type = m[2].toLowerCase();
    const value = m[4] || null;
    if (type === "all") allQualifier = qualifier;
    mechanisms.push({ type, qualifier, value });
  }
  return { valid, raw: text, mechanisms, allQualifier };
}

// domain -> resolved chain. `resolver` is injectable (default: real DNS) so this stays unit-testable.
async function resolveSpfChain(domain, resolver, state) {
  state = state || { lookups: 0, visited: new Set(), issues: [], permerror: false };
  const key = domain.toLowerCase();
  if (state.visited.has(key)) {
    state.issues.push(`Schleife erkannt: ${domain} verweist auf sich selbst (direkt oder indirekt)`);
    return state;
  }
  state.visited.add(key);

  let txts;
  try {
    txts = await resolver.resolveTxt(domain);
  } catch {
    state.issues.push(`Kein TXT-Eintrag für ${domain} auflösbar`);
    return state;
  }
  const joined = txts.map((chunks) => chunks.join(""));
  const spfRecords = joined.filter((t) => /^v=spf1(\s|$)/i.test(t));
  if (spfRecords.length === 0) {
    state.issues.push(`Kein SPF-Eintrag bei ${domain} gefunden`);
    return state;
  }
  if (spfRecords.length > 1) {
    state.issues.push(`Mehrere SPF-Einträge bei ${domain} (RFC 7208 erlaubt nur einen) — DMARC/Mailserver werten das als Fehler`);
  }
  const parsed = parseSpfRecord(spfRecords[0]);
  if (!state.top) state.top = parsed;

  for (const mech of parsed.mechanisms) {
    if (!SPF_LOOKUP_TYPES.has(mech.type)) continue;
    state.lookups += 1;
    if (state.lookups > 10 && !state.permerror) {
      state.permerror = true;
      state.issues.push("10-Lookup-Grenze überschritten (RFC 7208) — Mailserver werten den Eintrag als PermError, SPF liefert dann meist ein Fail für alle Absender");
    }
    if (state.permerror) continue;
    if (mech.type === "include" && mech.value) {
      await resolveSpfChain(mech.value, resolver, state);
    } else if (mech.type === "redirect" && mech.value) {
      await resolveSpfChain(mech.value, resolver, state);
    }
  }
  return state;
}

function evaluateSpf(state) {
  const top = state.top;
  if (!top) {
    return {
      found: false,
      status: "fail",
      recommendation: "Kein SPF-Eintrag vorhanden — jeder kann sich als Absender dieser Domain ausgeben. Empfehlung: SPF-TXT-Record mit allen legitimen Versandquellen anlegen, abgeschlossen mit „-all“.",
      issues: state.issues,
      lookupCount: state.lookups,
    };
  }
  const issues = [...state.issues];
  let status = "ok";
  let recommendation = "SPF ist sauber konfiguriert.";
  if (top.allQualifier === "+") {
    status = "fail";
    recommendation = "SPF endet auf „+all“ — das erlaubt ausdrücklich JEDEM Server, im Namen dieser Domain zu versenden. Sofort auf „-all“ ändern.";
  } else if (top.allQualifier === null) {
    status = "warn";
    recommendation = "SPF hat kein „all“-Mechanismus am Ende — nicht aufgeführte Absender werden weder erlaubt noch abgelehnt. Empfehlung: mit „-all“ oder „~all“ abschließen.";
  } else if (top.allQualifier === "?") {
    status = "warn";
    recommendation = "SPF endet auf „?all“ (neutral) — bietet praktisch keinen Schutz. Empfehlung: auf „-all“ (hart) oder mindestens „~all“ (weich) umstellen.";
  } else if (top.allQualifier === "~") {
    status = "warn";
    recommendation = "SPF endet auf „~all“ (Softfail) — nicht gelistete Absender werden meist trotzdem zugestellt, nur markiert. Für vollen Schutz „-all“ verwenden.";
  } else if (top.allQualifier === "-") {
    status = "ok";
    recommendation = "SPF endet korrekt auf „-all“ (Hard Fail).";
  }
  if (state.permerror) status = "fail";
  if (issues.some((i) => i.includes("Mehrere SPF-Einträge") && i.startsWith(`Mehrere SPF-Einträge`))) {
    // multiple records at the top domain is fatal regardless of qualifier
  }
  return {
    found: true,
    record: top.raw,
    allQualifier: top.allQualifier,
    status,
    recommendation,
    issues,
    lookupCount: state.lookups,
  };
}

// --- DKIM --------------------------------------------------------------------
const COMMON_DKIM_SELECTORS = ["default", "selector1", "selector2", "google", "k1", "dkim", "mail", "smtp", "mx", "s1", "s2", "email", "k2", "key1"];

function parseDkimRecord(raw) {
  const text = String(raw || "").trim();
  const valid = /(^|;)\s*v=DKIM1/i.test(text) || /p=/.test(text);
  const kMatch = text.match(/(?:^|;)\s*k=([^;]+)/i);
  const pMatch = text.match(/(?:^|;)\s*p=([^;]*)/i);
  return {
    valid,
    raw: text,
    keyType: kMatch ? kMatch[1].trim() : "rsa",
    hasPublicKey: !!(pMatch && pMatch[1] && pMatch[1].trim().length > 0),
  };
}

async function checkDkimSelectors(domain, resolver, selectors) {
  const found = [];
  await Promise.all(
    selectors.map(async (selector) => {
      try {
        const txts = await resolver.resolveTxt(`${selector}._domainkey.${domain}`);
        const joined = txts.map((c) => c.join(""));
        const rec = joined.find((t) => /v=DKIM1|p=/i.test(t));
        if (rec) {
          const parsed = parseDkimRecord(rec);
          found.push({ selector, record: parsed.raw, keyType: parsed.keyType, hasPublicKey: parsed.hasPublicKey });
        }
      } catch {
        // no record at this selector — expected for most guesses, not an error
      }
    })
  );
  return found;
}

function evaluateDkim(found, selectorsChecked) {
  if (found.length === 0) {
    return {
      found: false,
      selectorsChecked,
      status: "info",
      recommendation:
        "Kein DKIM-Eintrag bei den gängigen Selectoren gefunden. Das heißt nicht zwingend, dass DKIM fehlt — viele Anbieter nutzen eigene Selector-Namen. Eigenen Selector eintragen, falls bekannt (z. B. aus dem Mailserver-Log oder Anbieter-Doku).",
    };
  }
  const withoutKey = found.filter((f) => !f.hasPublicKey);
  const status = withoutKey.length > 0 ? "warn" : "ok";
  return {
    found: true,
    selectorsChecked,
    records: found,
    status,
    recommendation:
      withoutKey.length > 0
        ? `Selector „${withoutKey[0].selector}“ hat einen widerrufenen/leeren Schlüssel (p= ist leer) — das ist der offizielle Weg, einen DKIM-Key stillzulegen; falls unbeabsichtigt, neuen Key hinterlegen.`
        : `DKIM aktiv über Selector „${found[0].selector}“.`,
  };
}

// --- DMARC -------------------------------------------------------------------
function parseDmarcRecord(raw) {
  const text = String(raw || "").trim();
  const valid = /^v=DMARC1(\s*;|\s|$)/i.test(text);
  const get = (key) => {
    const m = text.match(new RegExp(`(?:^|;)\\s*${key}=([^;]*)`, "i"));
    return m ? m[1].trim() : null;
  };
  return {
    valid,
    raw: text,
    p: get("p"),
    sp: get("sp"),
    pct: get("pct") !== null ? Number(get("pct")) : 100,
    rua: get("rua"),
    ruf: get("ruf"),
    adkim: get("adkim") || "r",
    aspf: get("aspf") || "r",
    fo: get("fo"),
  };
}

function evaluateDmarc(record) {
  if (!record) {
    return {
      found: false,
      status: "fail",
      recommendation:
        "Kein DMARC-Eintrag vorhanden — SPF/DKIM entfalten ohne DMARC keine Wirkung gegen Spoofing, und es gibt keine Berichte über Missbrauch der Domain. Empfehlung: mindestens „v=DMARC1; p=none; rua=mailto:...“ anlegen, dann schrittweise auf „quarantine“/„reject“ verschärfen.",
      issues: [],
    };
  }
  const parsed = parseDmarcRecord(record);
  const issues = [];
  let status = "ok";
  if (!parsed.valid || !parsed.p) {
    status = "fail";
    issues.push("DMARC-Eintrag ist nicht gültig aufgebaut (v=DMARC1 und p= erforderlich)");
    return { found: true, parsed, status, issues, recommendation: "DMARC-Eintrag korrigieren — Pflichtfelder v= und p= fehlen oder sind fehlerhaft." };
  }
  let recommendation;
  if (parsed.p === "none") {
    status = "warn";
    recommendation = 'DMARC steht auf „p=none“ — nur Beobachtung, keine Durchsetzung. Gefälschte Mails werden weiterhin zugestellt. Empfehlung: nach Auswertung der Berichte auf „quarantine“ oder „reject“ umstellen.';
  } else if (parsed.p === "quarantine") {
    status = "ok";
    recommendation = 'DMARC steht auf „p=quarantine“ (Spam-Ordner) — solide Zwischenstufe. Für vollen Schutz später auf „reject“ gehen.';
  } else if (parsed.p === "reject") {
    status = "ok";
    recommendation = "DMARC steht auf „p=reject“ — stärkste Durchsetzung, gefälschte Mails werden abgelehnt.";
  } else {
    status = "warn";
    recommendation = `Unbekannter Policy-Wert „p=${parsed.p}“.`;
  }
  if (Number.isFinite(parsed.pct) && parsed.pct < 100) {
    issues.push(`pct=${parsed.pct} — die Policy wird nur auf ${parsed.pct}% der Mails angewendet, der Rest bleibt ungeschützt`);
    if (status === "ok") status = "warn";
  }
  if (!parsed.rua) {
    issues.push("Kein rua= (Aggregat-Berichte) gesetzt — keine Sichtbarkeit, wer die Domain wie versendet/missbraucht");
    if (status === "ok") status = "warn";
  }
  return { found: true, parsed, status, issues, recommendation };
}

// --- MTA-STS -------------------------------------------------------------------
function parseMtaStsDnsRecord(raw) {
  const text = String(raw || "").trim();
  const valid = /^v=STSv1(\s*;|\s|$)/i.test(text);
  const idMatch = text.match(/(?:^|;)\s*id=([^;]+)/i);
  return { valid, raw: text, id: idMatch ? idMatch[1].trim() : null };
}

function parseMtaStsPolicyFile(text) {
  const lines = String(text || "").split(/\r?\n/);
  const policy = { version: null, mode: null, mx: [], maxAge: null };
  for (const line of lines) {
    const m = line.match(/^\s*([a-z_]+)\s*:\s*(.+?)\s*$/i);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2];
    if (key === "version") policy.version = value;
    else if (key === "mode") policy.mode = value.toLowerCase();
    else if (key === "mx") policy.mx.push(value);
    else if (key === "max_age") policy.maxAge = Number(value);
  }
  return policy;
}

function evaluateMtaSts(dnsRecord, policyFile, policyFetchError) {
  if (!dnsRecord) {
    return {
      found: false,
      status: "info",
      recommendation:
        "Kein MTA-STS-Eintrag — ohne MTA-STS kann eine Mail-Verbindung per Downgrade-Angriff auf Klartext-SMTP gezwungen werden. Für hohe Anforderungen empfehlenswert, aber nicht jeder Anbieter unterstützt es.",
    };
  }
  const parsed = parseMtaStsDnsRecord(dnsRecord);
  if (policyFetchError) {
    return {
      found: true,
      dnsRecord: parsed,
      status: "warn",
      recommendation: `DNS-Eintrag vorhanden, aber die Policy-Datei unter https://mta-sts.<domain>/.well-known/mta-sts.txt konnte nicht geladen werden (${policyFetchError}) — das macht den MTA-STS-Eintrag wirkungslos.`,
    };
  }
  const status = policyFile && policyFile.mode === "enforce" ? "ok" : policyFile && policyFile.mode === "testing" ? "warn" : "warn";
  const recommendation =
    policyFile && policyFile.mode === "enforce"
      ? "MTA-STS ist aktiv im Modus „enforce“ — bestmöglicher Schutz gegen SMTP-Downgrade-Angriffe."
      : policyFile && policyFile.mode === "testing"
      ? 'MTA-STS läuft im Modus „testing“ — wird noch nicht erzwungen. Nach erfolgreicher Testphase auf „enforce“ umstellen.'
      : "MTA-STS-Policy konnte nicht sauber gelesen werden.";
  return { found: true, dnsRecord: parsed, policy: policyFile, status, recommendation };
}

// --- TLS-RPT -------------------------------------------------------------------
function parseTlsRptRecord(raw) {
  const text = String(raw || "").trim();
  const valid = /^v=TLSRPTv1(\s*;|\s|$)/i.test(text);
  const ruaMatch = text.match(/(?:^|;)\s*rua=([^;]+)/i);
  return { valid, raw: text, rua: ruaMatch ? ruaMatch[1].trim() : null };
}

function evaluateTlsRpt(record) {
  if (!record) {
    return { found: false, status: "info", recommendation: "Kein TLS-RPT-Eintrag — optional, liefert bei vorhandenem MTA-STS/DANE Berichte über fehlgeschlagene TLS-Verbindungsversuche." };
  }
  const parsed = parseTlsRptRecord(record);
  return { found: true, parsed, status: "ok", recommendation: "TLS-RPT ist eingerichtet." };
}

// --- BIMI -------------------------------------------------------------------
function parseBimiRecord(raw) {
  const text = String(raw || "").trim();
  const valid = /^v=BIMI1(\s*;|\s|$)/i.test(text);
  const lMatch = text.match(/(?:^|;)\s*l=([^;]*)/i);
  const aMatch = text.match(/(?:^|;)\s*a=([^;]*)/i);
  return { valid, raw: text, logoUrl: lMatch ? lMatch[1].trim() : null, authorityUrl: aMatch ? aMatch[1].trim() : null };
}

function evaluateBimi(record, dmarcPolicy) {
  if (!record) {
    return { found: false, status: "info", recommendation: "Kein BIMI-Eintrag — optional, zeigt bei Unterstützung das Firmenlogo im Postfach. Setzt eine strenge DMARC-Policy (p=quarantine/reject) voraus." };
  }
  const parsed = parseBimiRecord(record);
  const issues = [];
  if (!dmarcPolicy || dmarcPolicy === "none") {
    issues.push('BIMI verlangt üblicherweise eine DMARC-Policy von mindestens „quarantine“ — aktuell "p=' + (dmarcPolicy || "none") + '"');
  }
  return { found: true, parsed, status: issues.length > 0 ? "warn" : "ok", issues, recommendation: issues.length > 0 ? issues[0] : "BIMI ist konfiguriert." };
}

module.exports = {
  parseSpfRecord,
  resolveSpfChain,
  evaluateSpf,
  COMMON_DKIM_SELECTORS,
  parseDkimRecord,
  checkDkimSelectors,
  evaluateDkim,
  parseDmarcRecord,
  evaluateDmarc,
  parseMtaStsDnsRecord,
  parseMtaStsPolicyFile,
  evaluateMtaSts,
  parseTlsRptRecord,
  evaluateTlsRpt,
  parseBimiRecord,
  evaluateBimi,
};
