const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  MONITOR_KINDS,
  KIND_INTERVALS,
  intervalBoundsFor,
  formatSeconds,
  intervalErrorFor,
  validateKindConfig,
  pickKnownConfigKeys,
  CONFIG_KEYS,
} = require("../lib/kinds");

test("every selectable kind has interval bounds", () => {
  for (const kind of MONITOR_KINDS) {
    const bounds = KIND_INTERVALS[kind];
    assert.ok(bounds, `${kind} hat keine Grenzen`);
    assert.ok(bounds.min > 0, `${kind}: min muss positiv sein`);
    assert.ok(bounds.max >= bounds.min, `${kind}: max muss >= min sein`);
    assert.ok(bounds.default >= bounds.min && bounds.default <= bounds.max, `${kind}: Standard liegt außerhalb der Grenzen`);
  }
});

test("kind list covers the twelve API-creatable kinds and excludes internal", () => {
  assert.equal(MONITOR_KINDS.length, 12);
  for (const kind of ["http", "tcp", "ping", "dns", "tls", "blacklist", "domain", "emailsec", "dnsdrift", "smtp", "dmarc", "heartbeat"]) {
    assert.ok(MONITOR_KINDS.includes(kind), `${kind} fehlt`);
  }
  assert.ok(!MONITOR_KINDS.includes("internal"), "internal wird nie über die API angelegt");
});

test("bounds match the agreed values per kind", () => {
  assert.deepEqual(intervalBoundsFor("blacklist"), { min: 900, max: 86400, default: 21600 });
  assert.deepEqual(intervalBoundsFor("domain"), { min: 3600, max: 86400, default: 86400 });
  assert.deepEqual(intervalBoundsFor("emailsec"), { min: 900, max: 86400, default: 21600 });
  assert.deepEqual(intervalBoundsFor("dnsdrift"), { min: 300, max: 86400, default: 3600 });
  assert.deepEqual(intervalBoundsFor("smtp"), { min: 60, max: 3600, default: 300 });
  // Die fünf Bestandsarten behalten ihre alten Grenzen (60/3600/300).
  for (const kind of ["http", "tcp", "ping", "dns", "tls"]) {
    assert.deepEqual(intervalBoundsFor(kind), { min: 60, max: 3600, default: 300 }, kind);
  }
});

test("unknown kind falls back to the http bounds instead of throwing", () => {
  assert.deepEqual(intervalBoundsFor("gibtsnicht"), KIND_INTERVALS.http);
});

test("durations are formatted in the unit a human thinks in", () => {
  assert.equal(formatSeconds(60), "1 Minute");
  assert.equal(formatSeconds(900), "15 Minuten");
  assert.equal(formatSeconds(3600), "1 Stunde");
  assert.equal(formatSeconds(21600), "6 Stunden");
  assert.equal(formatSeconds(86400), "24 Stunden");
});

test("interval error text names the bounds of the kind", () => {
  assert.equal(intervalErrorFor("domain"), "Intervall muss zwischen 1 Stunde und 24 Stunden liegen");
  assert.equal(intervalErrorFor("dnsdrift"), "Intervall muss zwischen 5 Minuten und 24 Stunden liegen");
  assert.equal(intervalErrorFor("http"), "Intervall muss zwischen 1 Minute und 1 Stunde liegen");
});

// --- validateKindConfig (I8) ------------------------------------------------------------------
// Ohne diese Prüfung landete jedes Feld aus req.body.config ungeprüft in der Datenbank.

test("blacklist zones must be a non-empty subset of the known zones", () => {
  assert.equal(validateKindConfig("blacklist", {}), null, "ohne zones gilt die Standardliste");
  assert.equal(validateKindConfig("blacklist", { zones: ["zen.spamhaus.org", "bl.spamcop.net"] }), null);
  assert.equal(validateKindConfig("blacklist", { zones: ["ZEN.SPAMHAUS.ORG"] }), null, "Groß-/Kleinschreibung egal");
  // Der eigentliche Grund für diese Prüfung: eine fremde Zone wäre ein wiederkehrender
  // DNS-Kanal, über den die geprüften IPs abfließen.
  assert.match(validateKindConfig("blacklist", { zones: ["exfil.angreifer.tld"] }), /Unbekannte Blacklist-Zone/);
  assert.match(validateKindConfig("blacklist", { zones: [] }), /nicht-leere Liste/);
  assert.match(validateKindConfig("blacklist", { zones: "zen.spamhaus.org" }), /nicht-leere Liste/);
});

test("smtp port is limited to the known mail ports and heloName to hostname characters", () => {
  for (const port of [25, 465, 587, 2525]) assert.equal(validateKindConfig("smtp", { port }), null, String(port));
  assert.match(validateKindConfig("smtp", { port: 9200 }), /SMTP-Port/);
  assert.match(validateKindConfig("smtp", { port: "nope" }), /SMTP-Port/);
  assert.equal(validateKindConfig("smtp", { heloName: "status-check.invalid" }), null);
  assert.match(validateKindConfig("smtp", { heloName: "böse\r\nMAIL FROM:<x>" }), /HELO-Name/);
  assert.match(validateKindConfig("smtp", { starttls: "ja" }), /starttls/);
  assert.equal(validateKindConfig("smtp", { starttls: false }), null);
  assert.match(validateKindConfig("smtp", { requirePtr: "nein" }), /requirePtr/);
  assert.equal(validateKindConfig("smtp", { requirePtr: false }), null);
});

test("emailsec selectors and flags are checked", () => {
  assert.equal(validateKindConfig("emailsec", { dkimSelectors: ["s1", "mail._x-1"] }), null);
  assert.equal(validateKindConfig("emailsec", { dkimSelectors: [] }), null);
  assert.match(validateKindConfig("emailsec", { dkimSelectors: 's1" onfocus="x' }), /Liste/);
  assert.match(validateKindConfig("emailsec", { dkimSelectors: ['s1" onfocus="x'] }), /Ungültiger DKIM-Selektor/);
  assert.match(validateKindConfig("emailsec", { dkimSelectors: new Array(21).fill("s1") }), /Höchstens 20/);
  assert.match(validateKindConfig("emailsec", { requireDkim: "ja" }), /requireDkim/);
  assert.equal(validateKindConfig("emailsec", { requireDkim: true, requireDmarcEnforce: false }), null);
});

test("day and timeout limits apply across kinds", () => {
  assert.equal(validateKindConfig("domain", { domainWarnDays: 180 }), null);
  assert.match(validateKindConfig("domain", { domainWarnDays: 0 }), /Domain-Ablauf/);
  assert.match(validateKindConfig("domain", { domainWarnDays: 181 }), /Domain-Ablauf/);
  assert.match(validateKindConfig("tls", { tlsWarnDays: 999 }), /Zertifikatsablauf/);
  assert.match(validateKindConfig("smtp", { timeoutMs: 999999 }), /Zeitlimit/);
  assert.equal(validateKindConfig("smtp", { timeoutMs: 8000 }), null);
});

test("dnsdrift types must be known record types", () => {
  assert.equal(validateKindConfig("dnsdrift", { types: ["a", "MX"] }), null);
  assert.match(validateKindConfig("dnsdrift", { types: ["A", "HTTPS"] }), /Unbekannter Eintragstyp/);
  assert.match(validateKindConfig("dnsdrift", { types: "A" }), /Liste/);
});

test("unknown config keys are dropped per kind", () => {
  const picked = pickKnownConfigKeys("smtp", { starttls: true, tlsWarnDays: 21, schadhaft: "x", port: 587 });
  assert.deepEqual(picked, { port: 587, starttls: true, tlsWarnDays: 21 });
  assert.deepEqual(pickKnownConfigKeys("domain", { domainWarnDays: 30, zones: ["exfil.tld"] }), { domainWarnDays: 30 });
  // dnsdrift behält die servereigene Basis, damit ein PUT sie nicht verliert.
  assert.deepEqual(Object.keys(pickKnownConfigKeys("dnsdrift", { types: ["A"], baseline: { A: [] }, baselineAt: 1, x: 2 })).sort(), [
    "baseline",
    "baselineAt",
    "types",
  ]);
});

test("every kind has a config whitelist", () => {
  for (const kind of MONITOR_KINDS) assert.ok(Array.isArray(CONFIG_KEYS[kind]), `${kind} fehlt in CONFIG_KEYS`);
});

test("a config that is not an object is treated as empty, never as an error", () => {
  for (const value of [null, undefined, "x", 5, []]) assert.equal(validateKindConfig("smtp", value), null, String(value));
});

// Audit C20 (2026-12-02): gespeichertes Basic-Auth-Passwort nicht an ein neues Ziel schicken.
test("dropCredentialsOnNewOrigin: anderer Ursprung ohne neues Passwort → Passwort weg", () => {
  const { dropCredentialsOnNewOrigin } = require("../lib/kinds");
  const config = { basicAuthUser: "mon", basicAuthPass: "geheim", keyword: "ok" };
  const moved = dropCredentialsOnNewOrigin(config, { oldTarget: "https://intern.example.test/health", newTarget: "https://angreifer.example/x", bodyConfig: { keyword: "ok" } });
  assert.equal(moved.basicAuthPass, undefined);
  assert.equal(moved.basicAuthUser, "mon");
  assert.equal(config.basicAuthPass, "geheim", "Eingabe unverändert");
  // Gleicher Ursprung, nur anderer Pfad: bleibt.
  assert.equal(dropCredentialsOnNewOrigin(config, { oldTarget: "https://intern.example.test/health", newTarget: "https://intern.example.test/other" }).basicAuthPass, "geheim");
  // Port oder Schema anders = anderer Ursprung.
  assert.equal(dropCredentialsOnNewOrigin(config, { oldTarget: "https://intern.example.test/", newTarget: "http://intern.example.test/" }).basicAuthPass, undefined);
  // Neues Passwort mitgeschickt: gilt.
  assert.equal(dropCredentialsOnNewOrigin({ ...config, basicAuthPass: "neu" }, { oldTarget: "https://a.example/", newTarget: "https://b.example/", bodyConfig: { basicAuthPass: "neu" } }).basicAuthPass, "neu");
  // Nicht lesbares Ziel: lieber weg.
  assert.equal(dropCredentialsOnNewOrigin(config, { oldTarget: "kaputt", newTarget: "kaputt" }).basicAuthPass, undefined);
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "server.js"), "utf8");
  const put = src.slice(src.indexOf('app.put("/api/monitors/:id"'), src.indexOf("UPDATE monitors SET name = ?"));
  assert.match(put, /dropCredentialsOnNewOrigin\(config, \{ oldTarget: row\.target, newTarget: req\.body\.target, bodyConfig: req\.body\.config \}\)/);
});
