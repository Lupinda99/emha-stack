"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  checkDomain,
  parseWhoisExpiry,
  extractWhoisFields,
  referredWhoisServer,
  normalizeDomain,
} = require("../lib/checkers/domain");
const { BlockedTargetError } = require("../lib/ssrf");

const NOW = Date.parse("2026-09-19T00:00:00Z");
const now = () => NOW;

const IANA_WITH_REFERRAL = [
  "% IANA WHOIS server",
  "domain:        COM",
  "organisation:  VeriSign Global Registry Services",
  "whois:         whois.verisign-grs.com",
  "status:        ACTIVE",
  "",
].join("\r\n");

// .app has no classic port-43 service, so IANA leaves the field blank — the anchored regex must
// not fall through to the next line's label.
const IANA_WITHOUT_REFERRAL = [
  "% IANA WHOIS server",
  "domain:        APP",
  "whois:         ",
  "status:        ACTIVE",
  "remarks:       Registration information: https://www.registry.google",
  "",
].join("\r\n");

const REGISTRY_ISO = [
  "Domain Name: kunde-beispiel.com",
  "Registrar: Example Registrar GmbH",
  "Registry Expiry Date: 2027-03-12T10:00:00Z",
  "",
].join("\r\n");

// Collects the servers a check talked to, so the two-step lookup can be asserted.
function fakeQuery(responses) {
  const calls = [];
  const fn = async (server, query) => {
    calls.push({ server, query });
    const answer = responses[server];
    if (answer === undefined) throw new Error(`unexpected whois server ${server}`);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  fn.calls = calls;
  return fn;
}

test("checkDomain: follows the IANA referral and reports the registry expiry date", async () => {
  const queryWhois = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": REGISTRY_ISO,
  });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });

  assert.deepEqual(queryWhois.calls.map((c) => c.server), ["whois.iana.org", "whois.verisign-grs.com"]);
  assert.equal(queryWhois.calls[1].query, "kunde-beispiel.com");
  assert.equal(res.up, true);
  assert.equal(res.detail, "läuft ab am 12.03.2027 (noch 175 Tage) · Registrar Example Registrar GmbH");
  assert.equal(res.meta.expiresAt, "2027-03-12T10:00:00.000Z");
  assert.equal(res.meta.daysRemaining, 175);
  assert.equal(res.meta.registrar, "Example Registrar GmbH");
  assert.equal(res.meta.warn, false);
  assert.ok(typeof res.latencyMs === "number");
});

test("checkDomain: parses the legacy DD-Mon-YYYY expiry format", async () => {
  const queryWhois = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": "Registrar: Alt-Registry\r\nExpiry Date: 12-Mar-2027\r\n",
  });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });
  assert.equal(res.up, true);
  assert.equal(res.meta.expiresAt, "2027-03-12T00:00:00.000Z");
  assert.equal(res.meta.daysRemaining, 174);
});

test("checkDomain: warns inside the warning window without going down", async () => {
  const queryWhois = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": "Registry Expiry Date: 2026-10-08T00:00:00Z\r\n",
  });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });
  assert.equal(res.up, true);
  assert.equal(res.meta.daysRemaining, 19);
  assert.equal(res.meta.warn, true);
  assert.equal(res.meta.registrar, null);
  assert.equal(res.detail, "läuft ab am 08.10.2026 (noch 19 Tage)");
});

test("checkDomain: domainWarnDays widens the warning window and is clamped to 1–180", async () => {
  const responses = {
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": "Registry Expiry Date: 2027-03-12T10:00:00Z\r\n",
  };
  const wide = await checkDomain("kunde-beispiel.com", { domainWarnDays: 180 }, { queryWhois: fakeQuery(responses), now });
  assert.equal(wide.meta.warn, true);

  const clamped = await checkDomain("kunde-beispiel.com", { domainWarnDays: 9999 }, { queryWhois: fakeQuery(responses), now });
  assert.equal(clamped.meta.warn, true, "over-large values clamp to 180, not to infinity");

  const narrow = await checkDomain("kunde-beispiel.com", { domainWarnDays: 0 }, { queryWhois: fakeQuery(responses), now });
  assert.equal(narrow.meta.warn, false, "0 falls back to the default, not to 'always warn'");
});

test("checkDomain: expired domain is down", async () => {
  const queryWhois = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": "Registry Expiry Date: 2026-09-16T00:00:00Z\r\n",
  });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });
  assert.equal(res.up, false);
  assert.equal(res.detail, "abgelaufen seit 3 Tagen");
  assert.equal(res.meta.daysRemaining, -3);
  assert.equal(res.meta.warn, false);
});

test("checkDomain: registry without an expiry date stays up and is flagged unknown", async () => {
  const queryWhois = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": "Domain: kunde-beispiel.de\r\nStatus: connect\r\nHolder: Beispiel GmbH\r\n",
  });
  const res = await checkDomain("kunde-beispiel.de", {}, { queryWhois, now });
  assert.equal(res.up, true);
  assert.equal(res.detail, "Registry veröffentlicht kein Ablaufdatum (Whois erreichbar)");
  assert.deepEqual(res.meta, { expiresAt: null, unknownExpiry: true, registrar: null, warn: false });
});

test("checkDomain: blank whois: field means the IANA answer is the only answer", async () => {
  const queryWhois = fakeQuery({ "whois.iana.org": IANA_WITHOUT_REFERRAL });
  const res = await checkDomain("kunde-beispiel.app", {}, { queryWhois, now });
  assert.equal(queryWhois.calls.length, 1, "no second query — and no bogus server name from the next line");
  assert.equal(res.up, true);
  assert.equal(res.meta.unknownExpiry, true);
  assert.equal(res.meta.warn, false, "eine TLD ohne Port-43-Dienst ist kein Grund zur Warnung");
  assert.equal(res.detail, "Registry veröffentlicht kein Ablaufdatum (Whois erreichbar)");
});

// N3: der Text sagt offen, dass nichts erkannt wurde — aber ohne Dauerwarnung. nic.at (.at),
// SWITCH (.ch), .eu und .nl veröffentlichen grundsätzlich kein Ablaufdatum und führen auch keine
// `Status:`-Zeile; ein warn hier wäre je Monitor ein Alarm und danach ein Badge für immer.
test("checkDomain: unparseable expiry text stays up and does not raise a permanent warning", async () => {
  const queryWhois = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": "Domain Name: kunde-beispiel.com\r\nRegistry Expiry Date: see registrar website\r\n",
  });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });
  assert.equal(res.up, true);
  assert.equal(res.detail, "Ablaufdatum nicht erkannt (Whois erreichbar)");
  assert.equal(res.meta.unknownExpiry, true);
  assert.equal(res.meta.warn, false);
});

test("checkDomain: a .at/.ch-style answer without expiry and without Status: line stays quiet", async () => {
  const nicAt = [
    "% Copyright (c)2026 by NIC.AT (1)",
    "domain:          kunde-beispiel.at",
    "registrant:      ABCD-NICAT",
    "tech-c:          EFGH-NICAT",
    "nserver:         ns1.kunde-beispiel.at",
    "changed:         20240115 10:00:00",
    "source:          AT-DOM",
    "",
  ].join("\r\n");
  const queryWhois = fakeQuery({ "whois.iana.org": IANA_WITH_REFERRAL, "whois.verisign-grs.com": nicAt });
  const res = await checkDomain("kunde-beispiel.at", {}, { queryWhois, now });
  assert.equal(res.up, true);
  assert.equal(res.meta.warn, false);
  assert.equal(res.meta.unknownExpiry, true);
});

// N3, zweiter Teil: eine gelöschte oder nie registrierte Domain ist der teuerste Fall für einen
// Ablaufmonitor — vorher landete sie im „unbekannt"-Weg und blieb up.
test("checkDomain: an unregistered domain is down, not 'expiry unknown'", async () => {
  const answers = [
    "No match for \"KUNDE-BEISPIEL.COM\".\r\n>>> Last update of whois database: 2026-09-19T00:00:00Z <<<\r\nTerms of Use: ...",
    "NOT FOUND\r\nThis query returned no objects, see https://example.invalid/ for terms of use.",
    "No entries found for the selected source(s).\r\nCopyright notice and a long enough disclaimer text.",
    "Domain not found.\r\nThis domain name is available for registration, see the terms of use below.",
    "Domain: kunde-beispiel.de\r\nStatus: free\r\nChanged: 2026-01-01T00:00:00+01:00\r\nDisclaimer text.",
  ];
  for (const answer of answers) {
    const queryWhois = fakeQuery({ "whois.iana.org": IANA_WITH_REFERRAL, "whois.verisign-grs.com": answer });
    const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });
    assert.equal(res.up, false, answer.slice(0, 30));
    assert.equal(res.detail, "Domain nicht registriert (Whois: No match)");
    assert.equal(res.meta, null);
  }
});

// C1: eine Antwort ohne Datum ist nur dann „in Ordnung", wenn sie plausibel eine Registry-Auskunft
// ist. Rate-Limit und leere Antwort dürfen den Monitor nicht grün lassen.
test("checkDomain: a rate-limit answer is down, not 'no date published'", async () => {
  for (const refusal of [
    "WHOIS LIMIT EXCEEDED - SEE HTTPS://WWW.PIR.ORG/ FOR DETAILS AND TERMS OF USE",
    "Query rate exceeded. Please try again later, this is a long enough answer to be plausible.",
    "Access to this whois service is denied because of excessive querying from your address.",
    "Your host has been blocked for exceeding the query quota of this whois service, sorry.",
  ]) {
    const queryWhois = fakeQuery({ "whois.iana.org": IANA_WITH_REFERRAL, "whois.verisign-grs.com": refusal });
    const res = await checkDomain("kunde-beispiel.org", {}, { queryWhois, now });
    assert.equal(res.up, false, refusal);
    assert.equal(res.detail, "Whois-Antwort nicht auswertbar (Rate-Limit?)");
    assert.equal(res.meta, null);
  }
});

test("checkDomain: an empty registry answer is down, not 'no date published'", async () => {
  const queryWhois = fakeQuery({ "whois.iana.org": IANA_WITH_REFERRAL, "whois.verisign-grs.com": "" });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });
  assert.equal(res.up, false);
  assert.equal(res.detail, "Whois-Antwort nicht auswertbar (Rate-Limit?)");
  assert.equal(res.meta, null);
});

test("checkDomain: a registrar named '… Limited' is not mistaken for a rate limit", async () => {
  const queryWhois = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": "Domain Name: kunde-beispiel.com\r\nRegistrar: 123-Reg Limited\r\nRegistry Expiry Date: 2027-03-12T10:00:00Z\r\n",
  });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });
  assert.equal(res.up, true);
  assert.equal(res.meta.daysRemaining, 175);
});

test("checkDomain: ceil means a domain with hours left is still up", async () => {
  // 10 Stunden Restlaufzeit: mit Math.round wäre das 0 Tage gewesen und der Monitor hätte einen
  // halben Tag zu früh „GESTÖRT" gemeldet.
  const soon = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": "Registry Expiry Date: 2026-09-19T10:00:00Z\r\n",
  });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois: soon, now });
  assert.equal(res.up, true);
  assert.equal(res.meta.daysRemaining, 1);
  assert.equal(res.meta.warn, true);

  // Zwölf Stunden nach dem Ablauf: 0 heißt jetzt „abgelaufen", nicht „läuft heute noch ab".
  const past = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": "Registry Expiry Date: 2026-09-18T12:00:00Z\r\n",
  });
  const gone = await checkDomain("kunde-beispiel.com", {}, { queryWhois: past, now });
  assert.equal(gone.up, false);
  assert.equal(gone.detail, "abgelaufen (heute, 18.09.2026)");
  assert.equal(gone.meta.daysRemaining, 0);
});

test("checkDomain: whois timeout is down, not a throw", async () => {
  const queryWhois = fakeQuery({ "whois.iana.org": new Error("Zeitüberschreitung") });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });
  assert.equal(res.up, false);
  assert.equal(res.detail, "Whois nicht erreichbar");
  assert.equal(res.meta, null);
});

test("checkDomain: registry connection failure is down", async () => {
  const queryWhois = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
  });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });
  assert.equal(res.up, false);
  assert.equal(res.detail, "Whois nicht erreichbar");
});

test("checkDomain: a blocked referral server surfaces the guard's message", async () => {
  const queryWhois = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": new BlockedTargetError(),
  });
  const res = await checkDomain("kunde-beispiel.com", {}, { queryWhois, now });
  assert.equal(res.up, false);
  assert.equal(res.detail, "Private, lokale und interne Adressen sind nicht erlaubt");
});

test("checkDomain: invalid target is rejected before any query", async () => {
  const queryWhois = fakeQuery({});
  for (const bad of ["", "   ", "localhost", "kunde beispiel.de", "-bad-.com"]) {
    const res = await checkDomain(bad, {}, { queryWhois, now });
    assert.equal(res.up, false, `expected ${JSON.stringify(bad)} to be rejected`);
    assert.equal(res.detail, "Ungültige Domain");
  }
  assert.equal(queryWhois.calls.length, 0);
});

test("checkDomain: URL-ish input is normalized to the bare domain", async () => {
  const queryWhois = fakeQuery({
    "whois.iana.org": IANA_WITH_REFERRAL,
    "whois.verisign-grs.com": REGISTRY_ISO,
  });
  await checkDomain("https://Kunde-Beispiel.com:443/pfad", {}, { queryWhois, now });
  assert.equal(queryWhois.calls[0].query, "kunde-beispiel.com");
});

test("normalizeDomain: strips scheme, path, port, trailing dot and case", () => {
  assert.equal(normalizeDomain("HTTPS://WWW.Beispiel.DE./a/b?x=1"), "www.beispiel.de");
  assert.equal(normalizeDomain(null), "");
});

test("referredWhoisServer: only matches the whois: line itself", () => {
  assert.equal(referredWhoisServer(IANA_WITH_REFERRAL), "whois.verisign-grs.com");
  assert.equal(referredWhoisServer(IANA_WITHOUT_REFERRAL), null);
  assert.equal(referredWhoisServer("whois:\r\nstatus: ACTIVE\r\n"), null);
  assert.equal(referredWhoisServer(""), null);
});

test("extractWhoisFields: reads the known label spellings, null when absent", () => {
  assert.deepEqual(extractWhoisFields("Registry Expiry Date: 2027-03-12T10:00:00Z\r\nRegistrar: X GmbH\r\n"), {
    expiryDate: "2027-03-12T10:00:00Z",
    registrar: "X GmbH",
  });
  assert.equal(extractWhoisFields("paid-till: 2027-01-01\r\n").expiryDate, "2027-01-01");
  assert.equal(extractWhoisFields("Registrar Registration Expiration Date: 2027-01-01\r\n").expiryDate, "2027-01-01");
  assert.deepEqual(extractWhoisFields("Domain: x.de\r\n"), { expiryDate: null, registrar: null });
  assert.deepEqual(extractWhoisFields(null), { expiryDate: null, registrar: null });
});

test("parseWhoisExpiry: ISO, plain date, DD-Mon-YYYY, junk", () => {
  assert.equal(parseWhoisExpiry("2027-09-16T04:00:00Z").date, "2027-09-16T04:00:00.000Z");
  assert.equal(parseWhoisExpiry("2027-09-16").valid, true);
  assert.equal(parseWhoisExpiry("16-sep-2027").date, "2027-09-16T00:00:00.000Z");
  assert.deepEqual(parseWhoisExpiry("see registrar website"), { valid: false, date: null });
  assert.equal(parseWhoisExpiry(null).valid, false);
});
