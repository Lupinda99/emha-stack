const { test } = require("node:test");
const assert = require("node:assert/strict");
const { checkBlacklist, DEFAULT_BLACKLISTS } = require("../lib/checkers/blacklist");

// Gefakter Resolver: Name -> Antwortliste, Error oder Funktion (für „antwortet nie“).
// Nicht eingetragene Namen liefern ENOTFOUND, also „nicht gelistet“.
function fakeResolver(map) {
  return async (name) => {
    const entry = map[name];
    if (entry === undefined) throw Object.assign(new Error(`queryA ENOTFOUND ${name}`), { code: "ENOTFOUND" });
    if (typeof entry === "function") return entry(name);
    if (entry instanceof Error) throw entry;
    return entry;
  };
}

const TWO_ZONES = ["zen.spamhaus.org", "dnsbl.sorbs.net"];

test("Standardliste enthält acht Zonen mit Label", () => {
  assert.equal(DEFAULT_BLACKLISTS.length, 8);
  assert.deepEqual(DEFAULT_BLACKLISTS[0], { zone: "zen.spamhaus.org", label: "Spamhaus ZEN" });
  assert.ok(DEFAULT_BLACKLISTS.every((b) => b.zone && b.label));
});

test("nicht gelistete IP ist up und nennt Listenzahl und IP", async () => {
  const resolve4 = fakeResolver({});
  const res = await checkBlacklist("1.2.3.4", {}, { resolve4 });
  assert.equal(res.up, true);
  assert.equal(res.detail, "Nicht gelistet · 8 Listen · IP 1.2.3.4");
  assert.equal(res.meta.ip, "1.2.3.4");
  assert.equal(res.meta.checked, 8);
  assert.deepEqual(res.meta.listed, []);
  assert.deepEqual(res.meta.errors, []);
  assert.deepEqual(res.meta.skipped, []);
  assert.equal(res.meta.warn, false);
  assert.ok(typeof res.latencyMs === "number");
});

test("gelistete IP ist down und nennt die Labels", async () => {
  const resolve4 = fakeResolver({
    "4.3.2.1.zen.spamhaus.org": ["127.0.0.2"],
    "4.3.2.1.dnsbl.sorbs.net": ["127.0.0.5"],
  });
  const res = await checkBlacklist("1.2.3.4", { zones: TWO_ZONES }, { resolve4 });
  assert.equal(res.up, false);
  assert.equal(res.detail, "Gelistet: Spamhaus ZEN, SORBS · IP 1.2.3.4");
  assert.deepEqual(res.meta.listed, [
    { zone: "zen.spamhaus.org", label: "Spamhaus ZEN", code: "127.0.0.2" },
    { zone: "dnsbl.sorbs.net", label: "SORBS", code: "127.0.0.5" },
  ]);
  assert.equal(res.meta.warn, false);
});

test("Spamhaus-Fehlercode 127.255.255.254 ist weder Listung noch Fehler, sondern skipped", async () => {
  const resolve4 = fakeResolver({ "4.3.2.1.zen.spamhaus.org": ["127.255.255.254"] });
  const res = await checkBlacklist("1.2.3.4", { zones: TWO_ZONES }, { resolve4 });
  assert.equal(res.up, true);
  assert.deepEqual(res.meta.listed, []);
  assert.deepEqual(res.meta.errors, []);
  assert.deepEqual(res.meta.skipped, [
    { zone: "zen.spamhaus.org", label: "Spamhaus ZEN", reason: "Abfrage abgelehnt (öffentlicher Resolver)" },
  ]);
  // Eine dauerhaft ablehnende Zone darf den Monitor nicht dauerhaft auf Warnung stellen.
  assert.equal(res.meta.warn, false);
  assert.equal(res.meta.checked, 1);
  assert.equal(res.detail, "Nicht gelistet · 1 Liste · IP 1.2.3.4 · 1 Liste nicht abfragbar");
});

// I5: „nicht gelistet" darf nur dastehen, wenn wenigstens eine Liste geantwortet hat. Hat keine
// geantwortet, weiß der Monitor nichts — das Ziel ist nicht gestört (up bleibt true), aber die
// Warnung muss stehen, sonst meldet er grün, ohne etwas geprüft zu haben.
test("alle Ablehnungscodes 127.255.255.252–255 zählen als skipped und warnen, wenn nichts übrig bleibt", async () => {
  for (const code of ["127.255.255.252", "127.255.255.253", "127.255.255.254", "127.255.255.255"]) {
    const resolve4 = fakeResolver({ "4.3.2.1.zen.spamhaus.org": [code] });
    const res = await checkBlacklist("1.2.3.4", { zones: ["zen.spamhaus.org"] }, { resolve4 });
    assert.equal(res.up, true, code);
    assert.equal(res.meta.skipped.length, 1, code);
    assert.equal(res.meta.checked, 0, code);
    assert.equal(res.meta.warn, true, code);
    assert.equal(res.detail, "Keine Liste abfragbar · IP 1.2.3.4 · 1 Liste nicht abfragbar", code);
  }
});

test("abgelehnte und gestörte Zonen werden getrennt ausgewiesen", async () => {
  const resolve4 = fakeResolver({
    "4.3.2.1.zen.spamhaus.org": ["127.255.255.254"],
    "4.3.2.1.dnsbl.sorbs.net": Object.assign(new Error("queryA ESERVFAIL"), { code: "ESERVFAIL" }),
  });
  const res = await checkBlacklist("1.2.3.4", { zones: TWO_ZONES }, { resolve4 });
  assert.equal(res.up, true);
  assert.equal(res.meta.checked, 0);
  assert.equal(res.meta.errors.length, 1);
  assert.equal(res.meta.skipped.length, 1);
  assert.equal(res.meta.warn, true);
  assert.equal(res.detail, "Keine Liste abfragbar · IP 1.2.3.4 · 1 Liste ohne Antwort · 1 Liste nicht abfragbar");
});

test("eine geantwortete Liste reicht für ein echtes „nicht gelistet“", async () => {
  const resolve4 = fakeResolver({ "4.3.2.1.zen.spamhaus.org": ["127.255.255.254"] });
  const res = await checkBlacklist("1.2.3.4", { zones: [...TWO_ZONES] }, { resolve4 });
  assert.equal(res.up, true);
  assert.equal(res.meta.checked, 1);
  assert.equal(res.meta.warn, false, "eine dauerhaft ablehnende Zone allein ist kein Grund zur Warnung");
  assert.match(res.detail, /^Nicht gelistet · 1 Liste/);
});

test("Antwort außerhalb 127/8 ist keine Listung", async () => {
  const resolve4 = fakeResolver({ "4.3.2.1.dnsbl.sorbs.net": ["10.0.0.1"] });
  const res = await checkBlacklist("1.2.3.4", { zones: TWO_ZONES }, { resolve4 });
  assert.equal(res.up, true);
  assert.deepEqual(res.meta.listed, []);
  assert.deepEqual(res.meta.errors, []);
  assert.deepEqual(res.meta.skipped, []);
  assert.equal(res.meta.warn, false);
  assert.equal(res.meta.checked, 2);
});

test("Zeitüberschreitung einer Zone wird Fehler und setzt warn", async () => {
  const resolve4 = fakeResolver({ "4.3.2.1.dnsbl.sorbs.net": () => new Promise(() => {}) });
  const res = await checkBlacklist("1.2.3.4", { zones: TWO_ZONES, timeoutMs: 1000 }, { resolve4 });
  assert.equal(res.up, true);
  assert.deepEqual(res.meta.errors, [
    { zone: "dnsbl.sorbs.net", label: "SORBS", error: "Zeitüberschreitung" },
  ]);
  assert.deepEqual(res.meta.skipped, []);
  assert.equal(res.meta.warn, true);
  assert.equal(res.meta.checked, 1);
  assert.match(res.detail, /1 Liste ohne Antwort$/);
});

test("SERVFAIL ist ein Fehler, ENOTFOUND dagegen nicht gelistet", async () => {
  const resolve4 = fakeResolver({
    "4.3.2.1.dnsbl.sorbs.net": Object.assign(new Error("queryA ESERVFAIL"), { code: "ESERVFAIL" }),
  });
  const res = await checkBlacklist("1.2.3.4", { zones: TWO_ZONES }, { resolve4 });
  assert.equal(res.up, true);
  assert.deepEqual(res.meta.errors, [
    { zone: "dnsbl.sorbs.net", label: "SORBS", error: "DNS-Abfrage fehlgeschlagen (ESERVFAIL)" },
  ]);
  assert.deepEqual(res.meta.skipped, []);
  assert.equal(res.meta.warn, true);
  assert.equal(res.meta.checked, 1);
});

test("Listung schlägt Fehler: warn bleibt false, wenn etwas gelistet ist", async () => {
  const resolve4 = fakeResolver({
    "4.3.2.1.zen.spamhaus.org": ["127.0.0.2"],
    "4.3.2.1.dnsbl.sorbs.net": Object.assign(new Error("queryA ESERVFAIL"), { code: "ESERVFAIL" }),
  });
  const res = await checkBlacklist("1.2.3.4", { zones: TWO_ZONES }, { resolve4 });
  assert.equal(res.up, false);
  assert.equal(res.meta.warn, false);
  assert.equal(res.detail, "Gelistet: Spamhaus ZEN · IP 1.2.3.4 · 1 Liste ohne Antwort");
});

test("Hostname wird über den ersten A-Record aufgelöst", async () => {
  const resolve4 = fakeResolver({
    "mail.beispiel.de": ["5.6.7.8", "9.9.9.9"],
    "8.7.6.5.zen.spamhaus.org": ["127.0.0.3"],
  });
  const res = await checkBlacklist("mail.beispiel.de", { zones: TWO_ZONES }, { resolve4 });
  assert.equal(res.up, false);
  assert.equal(res.meta.ip, "5.6.7.8");
  assert.equal(res.detail, "Gelistet: Spamhaus ZEN · IP 5.6.7.8");
});

test("nicht auflösbarer Hostname ist down", async () => {
  const resolve4 = fakeResolver({});
  const res = await checkBlacklist("gibtsnicht.beispiel.de", { zones: TWO_ZONES }, { resolve4 });
  assert.equal(res.up, false);
  assert.equal(res.detail, "Ziel nicht auflösbar");
  assert.equal(res.meta, null);
});

test("IPv6-Ziel wird abgelehnt, ohne eine Abfrage zu stellen", async () => {
  let calls = 0;
  const resolve4 = async () => {
    calls += 1;
    return [];
  };
  const res = await checkBlacklist("2001:db8::1", {}, { resolve4 });
  assert.equal(res.up, false);
  assert.equal(res.detail, "Nur IPv4-Adressen werden von DNSBLs geführt");
  assert.equal(res.meta, null);
  assert.equal(calls, 0);
});

test("unbekannte Zone aus config bekommt die Zone als Label", async () => {
  const resolve4 = fakeResolver({ "4.3.2.1.rbl.beispiel.test": ["127.0.0.2"] });
  const res = await checkBlacklist("1.2.3.4", { zones: ["rbl.beispiel.test"] }, { resolve4 });
  assert.equal(res.up, false);
  assert.deepEqual(res.meta.listed, [
    { zone: "rbl.beispiel.test", label: "rbl.beispiel.test", code: "127.0.0.2" },
  ]);
  assert.equal(res.meta.checked, 1);
});

test("leere Zonenliste fällt auf die Standardliste zurück", async () => {
  const seen = [];
  const resolve4 = async (name) => {
    seen.push(name);
    throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
  };
  const res = await checkBlacklist("1.2.3.4", { zones: [] }, { resolve4 });
  assert.equal(res.meta.checked, 8);
  assert.equal(seen.length, 8);
  assert.ok(seen.every((n) => n.startsWith("4.3.2.1.")));
});
