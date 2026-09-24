'use strict';
const { getEntry } = require('./registry');

// Hostname-Format: mind. ein Punkt (kein bare "localhost"), Labels 1-63 Zeichen ohne fuehrenden/
// abschliessenden Bindestrich, Gesamtlaenge <= 253. Keine IP-Adressen -- eine Kundendomain ist
// immer ein Name, den der Kunde bei seinem Registrar/DNS-Anbieter selbst verwaltet.
const HOST_RE = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/i;

function normalizeHost(host) {
  return typeof host === 'string' ? host.trim().toLowerCase().replace(/\.$/, '') : '';
}

function isValidDomainHost(host) {
  return typeof host === 'string' && HOST_RE.test(host);
}

// Verhindert, dass jemand die eigene Basisdomain oder eine ihrer Subdomains (auth.<domain>,
// sites.<domain>, *.sites.<domain> ...) als "Kundendomain" eintraegt -- damit koennte sonst
// versehentlich ein Zertifikat fuer einen internen Host ueber den Kundendomain-Pfad angefragt
// werden. Die benannten Caddy-Host-Bloecke haetten zwar weiterhin Vorrang (Caddy sortiert
// Host-Matcher vor dem Catch-all), aber die Verwechslungsgefahr ist real -- besser gar nicht
// erst zulassen.
function isOwnDomain(host, domain) {
  const d = normalizeHost(domain);
  if (!d) return false;
  const h = normalizeHost(host);
  return h === d || h.endsWith(`.${d}`);
}

// apex <-> www umschalten fuer die optionale Weiterleitung (Ziel 1).
function counterpartHost(host) {
  const h = normalizeHost(host);
  if (h.startsWith('www.')) return h.slice(4);
  return `www.${h}`;
}

// Ist `host` bereits als primaere ODER Weiterleitungs-Domain eines ANDEREN Kunden eingetragen?
// Liefert den belegenden Slug oder null. `exceptSlug` schliesst den gerade bearbeiteten Kunden
// aus (er darf seine eigene Domain unveraendert erneut speichern).
function domainOwner(registry, host, exceptSlug) {
  const h = normalizeHost(host);
  if (!h || !registry || typeof registry !== 'object') return null;
  for (const slug of Object.keys(registry)) {
    if (slug === exceptSlug) continue;
    const entry = getEntry(registry, slug);
    const cd = entry && entry.customDomain;
    if (!cd || typeof cd !== 'object') continue;
    if (normalizeHost(cd.host) === h || normalizeHost(cd.redirectHost) === h) return slug;
  }
  return null;
}

module.exports = { normalizeHost, isValidDomainHost, isOwnDomain, counterpartHost, domainOwner };
