"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { checkEmailsec } = require("../lib/checkers/emailsec");

// Alle Tests laufen gegen einen gefakten Resolver — kein Netz, keine npm-Abhängigkeit.
// `records`: Name -> Liste von TXT-Strings. `errors`: Name -> DNS-Fehlercode.
// Nicht eingetragene Namen antworten mit ENOTFOUND, so wie ein echter Resolver bei einem
// geratenen DKIM-Selector.
function fakeResolver(records = {}, errors = {}) {
  const lower = {};
  for (const [name, value] of Object.entries(records)) lower[name.toLowerCase()] = value;
  const lowerErrors = {};
  for (const [name, code] of Object.entries(errors)) lowerErrors[name.toLowerCase()] = code;
  return {
    resolveTxt: async (name) => {
      const key = String(name).toLowerCase();
      if (lowerErrors[key]) throw Object.assign(new Error(lowerErrors[key]), { code: lowerErrors[key] });
      if (!lower[key]) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
      return lower[key].map((txt) => [txt]);
    },
  };
}

const OK_RECORDS = {
  "example.com": ["v=spf1 include:_spf.example.com -all"],
  "_spf.example.com": ["v=spf1 ip4:203.0.113.0/24 -all"],
  "_dmarc.example.com": ["v=DMARC1; p=reject; pct=100; rua=mailto:dmarc@example.com"],
  "default._domainkey.example.com": ["v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC"],
};

test("alles sauber konfiguriert: up ohne Warnung", async () => {
  const result = await checkEmailsec("example.com", {}, { dnsResolver: fakeResolver(OK_RECORDS) });
  assert.equal(result.up, true);
  assert.equal(result.meta.warn, false);
  assert.ok(result.detail.includes("SPF ok (1 Lookups)"), result.detail);
  assert.ok(result.detail.includes("DKIM 1 Selektor"), result.detail);
  assert.ok(result.detail.includes("DMARC p=reject"), result.detail);
  assert.deepEqual(result.meta.dkim.found, ["default"]);
  assert.equal(result.meta.spf.present, true);
  assert.equal(result.meta.dmarc.policy, "reject");
  assert.ok(typeof result.latencyMs === "number");
});

test("SPF fehlt: down", async () => {
  const records = { ...OK_RECORDS };
  delete records["example.com"];
  const result = await checkEmailsec("example.com", {}, { dnsResolver: fakeResolver(records) });
  assert.equal(result.up, false);
  assert.ok(result.detail.startsWith("SPF fehlt"), result.detail);
  assert.equal(result.meta.spf.present, false);
  assert.ok(result.meta.issues.some((i) => i.severity === "fail"));
});

test("SPF über 10 Lookups: down mit PermError-Hinweis", async () => {
  const records = {
    "example.com": ["v=spf1 include:c0.example.com -all"],
    "_dmarc.example.com": ["v=DMARC1; p=reject; rua=mailto:dmarc@example.com"],
  };
  for (let i = 0; i < 11; i++) {
    const next = i < 10 ? `include:c${i + 1}.example.com ` : "";
    records[`c${i}.example.com`] = [`v=spf1 ${next}-all`];
  }
  const result = await checkEmailsec("example.com", {}, { dnsResolver: fakeResolver(records) });
  assert.equal(result.up, false);
  assert.ok(result.meta.spf.lookups > 10);
  assert.ok(result.detail.includes("SPF fehlerhaft"), result.detail);
  assert.ok(result.meta.issues.some((i) => i.text.includes("10-Lookup-Grenze")));
});

test("mehrere SPF-Einträge an der Domain: down (PermError)", async () => {
  const records = {
    ...OK_RECORDS,
    "example.com": ["v=spf1 include:_spf.example.com -all", "v=spf1 ip4:198.51.100.1 -all"],
  };
  const result = await checkEmailsec("example.com", {}, { dnsResolver: fakeResolver(records) });
  assert.equal(result.up, false);
  assert.ok(result.meta.issues.some((i) => i.text.includes("Mehrere SPF-Einträge")));
});

// I3: die Lib meldet „Mehrere SPF-Einträge" für JEDE Domain der include-Kette. Nur die überwachte
// Domain darf den Monitor rot färben — an einer fremden Anbieter-Domain kann der Kunde nichts
// reparieren.
test("mehrere SPF-Einträge bei einer eingebundenen Fremddomain: bleibt up", async () => {
  const records = {
    "example.com": ["v=spf1 include:fremd.test -all"],
    "fremd.test": ["v=spf1 ip4:203.0.113.0/24 -all", "v=spf1 ip4:198.51.100.1 -all"],
    "_dmarc.example.com": ["v=DMARC1; p=reject; rua=mailto:dmarc@example.com"],
    "default._domainkey.example.com": ["v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC"],
  };
  const result = await checkEmailsec("example.com", {}, { dnsResolver: fakeResolver(records) });
  assert.equal(result.up, true, "fremde Kette darf den Kunden-Monitor nicht stören");
  assert.ok(result.detail.startsWith("SPF ok"), result.detail);
  // Sichtbar bleibt der Befund trotzdem — nur eben als Warnung, nicht als Ausfall.
  assert.ok(result.meta.issues.some((i) => i.text.includes("Mehrere SPF-Einträge bei fremd.test")));
});

test("DMARC p=none: bleibt up, setzt aber die Warnung", async () => {
  const records = { ...OK_RECORDS, "_dmarc.example.com": ["v=DMARC1; p=none; rua=mailto:dmarc@example.com"] };
  const result = await checkEmailsec("example.com", {}, { dnsResolver: fakeResolver(records) });
  assert.equal(result.up, true);
  assert.equal(result.meta.warn, true);
  assert.ok(result.detail.includes("DMARC p=none"), result.detail);
  assert.ok(result.meta.issues.some((i) => i.severity === "warn"));
});

test("requireDmarcEnforce: p=none wird zum Ausfall", async () => {
  const records = { ...OK_RECORDS, "_dmarc.example.com": ["v=DMARC1; p=none; rua=mailto:dmarc@example.com"] };
  const result = await checkEmailsec("example.com", { requireDmarcEnforce: true }, { dnsResolver: fakeResolver(records) });
  assert.equal(result.up, false);
  assert.equal(result.meta.warn, false);
  assert.ok(result.meta.issues.some((i) => i.severity === "fail" && i.text.includes("Durchsetzung")));
});

test("DMARC fehlt: down", async () => {
  const records = { ...OK_RECORDS };
  delete records["_dmarc.example.com"];
  const result = await checkEmailsec("example.com", {}, { dnsResolver: fakeResolver(records) });
  assert.equal(result.up, false);
  assert.equal(result.meta.dmarc.present, false);
  assert.ok(result.detail.endsWith("DMARC fehlt"), result.detail);
});

test("eigener DKIM-Selector aus der Konfiguration wird zusätzlich geprüft", async () => {
  const records = { ...OK_RECORDS, "fw1._domainkey.example.com": ["v=DKIM1; k=rsa; p=AAAB"] };
  delete records["default._domainkey.example.com"];
  const result = await checkEmailsec("example.com", { dkimSelectors: ["fw1", "un gültig!"] }, { dnsResolver: fakeResolver(records) });
  assert.equal(result.up, true);
  assert.deepEqual(result.meta.dkim.found, ["fw1"]);
});

test("requireDkim ohne gefundenen Selector: down", async () => {
  const records = { ...OK_RECORDS };
  delete records["default._domainkey.example.com"];
  const result = await checkEmailsec("example.com", { requireDkim: true }, { dnsResolver: fakeResolver(records) });
  assert.equal(result.up, false);
  assert.deepEqual(result.meta.dkim.found, []);
  assert.ok(result.detail.includes("DKIM fehlt"), result.detail);
  assert.ok(result.meta.issues.some((i) => i.severity === "fail" && i.text.includes("DKIM")));
});

test("Resolver-Fehler an der Domain: down, aber nicht als „SPF fehlt“", async () => {
  const result = await checkEmailsec("example.com", {}, { dnsResolver: fakeResolver(OK_RECORDS, { "example.com": "SERVFAIL" }) });
  assert.equal(result.up, false);
  assert.ok(result.detail.includes("DNS-Abfrage fehlgeschlagen"), result.detail);
  assert.equal(result.meta, null);
});

test("Resolver-Fehler beim _dmarc-Namen: down mit DNS-Fehler", async () => {
  const result = await checkEmailsec("example.com", {}, { dnsResolver: fakeResolver(OK_RECORDS, { "_dmarc.example.com": "ETIMEOUT" }) });
  assert.equal(result.up, false);
  assert.ok(result.detail.includes("DNS-Abfrage fehlgeschlagen"), result.detail);
});

test("Resolver-Fehler bei einem geratenen DKIM-Selector färbt den Monitor nicht rot", async () => {
  const result = await checkEmailsec(
    "example.com",
    {},
    { dnsResolver: fakeResolver(OK_RECORDS, { "selector1._domainkey.example.com": "SERVFAIL" }) }
  );
  assert.equal(result.up, true);
  assert.ok(!result.detail.includes("DNS-Abfrage"), result.detail);
});

test("Ziel wird normalisiert (URL, Punkt am Ende, Großschreibung)", async () => {
  const result = await checkEmailsec("https://Example.COM./pfad", {}, { dnsResolver: fakeResolver(OK_RECORDS) });
  assert.equal(result.up, true);
});

test("ungültiges Ziel wird abgelehnt, ohne zu werfen", async () => {
  const result = await checkEmailsec("kein host", {}, { dnsResolver: fakeResolver(OK_RECORDS) });
  assert.equal(result.up, false);
  assert.equal(result.detail, "Ungültige Domain");
  assert.equal(result.meta, null);
});

test("Gesamt-Timeout greift, wenn der Resolver hängt", async () => {
  const hanging = { resolveTxt: () => new Promise(() => {}) };
  const result = await checkEmailsec("example.com", { timeoutMs: 1000 }, { dnsResolver: hanging });
  assert.equal(result.up, false);
  assert.ok(result.detail.includes("Zeitüberschreitung"), result.detail);
});
