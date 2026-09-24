'use strict';
const dnsPromises = require('dns').promises;

// DNS-Pruefung fuer eine eigene Kundendomain (Ziel 1). Kein neues Umgebungs-Geheimnis: die
// Referenz-IP wird NICHT hart codiert, sondern zur Laufzeit aus dem A-Eintrag der eigenen
// Basisdomain (DOMAIN, bereits vorhandene Umgebungsvariable) aufgeloest -- das ist immer dieselbe
// IP, unter der auch *.sites.<domain> selbst erreichbar ist.
const DEFAULT_TIMEOUT_MS = 5000;

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error('Zeitüberschreitung'), { code: 'ETIMEOUT' })), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); }
    );
  });
}

function normalize(host) {
  return String(host || '').toLowerCase().replace(/\.$/, '');
}

function createDnsVerifier({ resolver = dnsPromises, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  // Die IP, auf die die eigene Basisdomain zeigt -- dieselbe, auf der dieser Stack laeuft.
  async function referenceIp(domain) {
    const ips = await withTimeout(resolver.resolve4(domain), timeoutMs);
    if (!Array.isArray(ips) || ips.length === 0) throw new Error('Keine A-Eintraege fuer die Basisdomain.');
    return ips[0];
  }

  // { ok:true, via:'cname'|'a', ip? } | { ok:false, reason:'not-found'|'mismatch'|'timeout', ... }
  async function verifyHost(host, expectedCname, domain) {
    const expected = normalize(expectedCname);
    try {
      const cnames = await withTimeout(resolver.resolveCname(host), timeoutMs);
      if (Array.isArray(cnames) && cnames.some((c) => normalize(c) === expected)) {
        return { ok: true, via: 'cname' };
      }
    } catch (err) {
      if (err && err.code === 'ETIMEOUT') return { ok: false, reason: 'timeout' };
      // Kein CNAME (ENODATA/ENOTFOUND) -- weiter mit dem A-Eintrag, das ist der Normalfall fuer
      // eine Apex-Domain (die meisten Anbieter erlauben dort gar kein CNAME).
    }
    let ip;
    try {
      ip = await referenceIp(domain);
    } catch (err) {
      if (err && err.code === 'ETIMEOUT') return { ok: false, reason: 'timeout' };
      return { ok: false, reason: 'server-error', detail: 'Eigene Server-IP konnte nicht ermittelt werden.' };
    }
    try {
      const as = await withTimeout(resolver.resolve4(host), timeoutMs);
      if (Array.isArray(as) && as.includes(ip)) return { ok: true, via: 'a', ip };
      return { ok: false, reason: 'mismatch', expectedIp: ip, foundIps: as || [] };
    } catch (err) {
      if (err && err.code === 'ETIMEOUT') return { ok: false, reason: 'timeout', expectedIp: ip };
      return { ok: false, reason: 'not-found', expectedIp: ip };
    }
  }

  return { verifyHost, referenceIp };
}

module.exports = { createDnsVerifier, DEFAULT_TIMEOUT_MS };
