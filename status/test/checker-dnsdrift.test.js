const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  snapshotDns,
  diffSnapshots,
  checkDnsDrift,
  DRIFT_TYPES,
  DEFAULT_DRIFT_TYPES,
} = require("../lib/checkers/dnsdrift");

// Fake-Resolver: pro Methode eine Map name -> Antwort. Ein Error-Wert wird abgelehnt,
// ein fehlender Eintrag als ENOTFOUND, ein Promise (z. B. "hängt für immer") durchgereicht.
function fakeResolver(tables = {}) {
  const answer = (method, name) => {
    const table = tables[method] || {};
    const value = table[name];
    if (value === undefined) {
      return Promise.reject(Object.assign(new Error(`queryA ENOTFOUND ${name}`), { code: "ENOTFOUND" }));
    }
    if (value instanceof Error) return Promise.reject(value);
    if (value && typeof value.then === "function") return value;
    return Promise.resolve(value);
  };
  return {
    resolve4: (name) => answer("resolve4", name),
    resolve6: (name) => answer("resolve6", name),
    resolveMx: (name) => answer("resolveMx", name),
    resolveNs: (name) => answer("resolveNs", name),
    resolveCname: (name) => answer("resolveCname", name),
    resolveTxt: (name) => answer("resolveTxt", name),
    resolveCaa: (name) => answer("resolveCaa", name),
  };
}

function dnsError(code) {
  return Object.assign(new Error(code), { code });
}

test("DRIFT_TYPES und Standardauswahl sind wie geplant", () => {
  assert.deepEqual(DRIFT_TYPES, ["A", "AAAA", "MX", "NS", "CNAME", "TXT", "SPF", "DMARC", "CAA"]);
  assert.deepEqual(DEFAULT_DRIFT_TYPES, ["A", "MX", "NS", "SPF", "DMARC"]);
});

test("Snapshot normalisiert und sortiert alle Typen", async () => {
  const resolver = fakeResolver({
    resolve4: { "beispiel.de": ["203.0.113.9", "203.0.113.1"] },
    resolve6: { "beispiel.de": ["2001:DB8::1"] },
    resolveMx: {
      "beispiel.de": [
        { priority: 20, exchange: "mx2.Beispiel.de." },
        { priority: 10, exchange: "MX1.beispiel.de" },
      ],
    },
    resolveNs: { "beispiel.de": ["NS2.provider.net.", "ns1.provider.net."] },
    resolveCname: { "beispiel.de": ["Ziel.Provider.NET."] },
    resolveTxt: {
      "beispiel.de": [["v=spf1 include:_spf.provider.net ", "-all"], ["google-site-verification=abc"]],
      "_dmarc.beispiel.de": [["v=DMARC1; p=reject; rua=mailto:dmarc@beispiel.de"]],
    },
    resolveCaa: { "beispiel.de": [{ critical: 0, issue: "LetsEncrypt.org" }, { critical: 0, iodef: "mailto:ca@beispiel.de" }] },
  });

  const snap = await snapshotDns("Beispiel.DE.", DRIFT_TYPES, { resolver });

  assert.deepEqual(snap.A, ["203.0.113.1", "203.0.113.9"]);
  assert.deepEqual(snap.AAAA, ["2001:db8::1"]);
  assert.deepEqual(snap.MX, ["10 mx1.beispiel.de", "20 mx2.beispiel.de"]);
  assert.deepEqual(snap.NS, ["ns1.provider.net", "ns2.provider.net"]);
  assert.deepEqual(snap.CNAME, ["ziel.provider.net"]);
  // TXT-Chunks werden zusammengefügt, SPF ist die gefilterte Teilmenge davon.
  assert.deepEqual(snap.TXT, ["google-site-verification=abc", "v=spf1 include:_spf.provider.net -all"]);
  assert.deepEqual(snap.SPF, ["v=spf1 include:_spf.provider.net -all"]);
  assert.deepEqual(snap.DMARC, ["v=DMARC1; p=reject; rua=mailto:dmarc@beispiel.de"]);
  assert.deepEqual(snap.CAA, ["0 iodef mailto:ca@beispiel.de", "0 issue letsencrypt.org"]);
  // Snapshot muss JSON-serialisierbar sein (Server legt ihn in monitor.config ab).
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
});

test("Snapshot nutzt die Standardtypen, wenn nichts oder Unbekanntes angegeben ist", async () => {
  const resolver = fakeResolver({
    resolve4: { "beispiel.de": ["203.0.113.1"] },
    resolveMx: { "beispiel.de": [] },
    resolveNs: { "beispiel.de": ["ns1.provider.net"] },
    resolveTxt: { "beispiel.de": [], "_dmarc.beispiel.de": [] },
  });
  const snap = await snapshotDns("beispiel.de", ["SRV", "unsinn"], { resolver });
  assert.deepEqual(Object.keys(snap), DEFAULT_DRIFT_TYPES);
});

test("ENOTFOUND und ENODATA ergeben ein leeres Array, keinen Fehler", async () => {
  const resolver = fakeResolver({
    resolve4: { "leer.de": dnsError("ENODATA") },
    // MX fehlt in der Tabelle -> ENOTFOUND
    resolveNs: { "leer.de": ["ns1.provider.net"] },
    resolveTxt: { "leer.de": [], "_dmarc.leer.de": dnsError("ENODATA") },
  });
  const snap = await snapshotDns("leer.de", ["A", "MX", "NS", "SPF", "DMARC"], { resolver });
  assert.deepEqual(snap, { A: [], MX: [], NS: ["ns1.provider.net"], SPF: [], DMARC: [] });
});

test("SERVFAIL macht den Snapshot zum Fehler statt zur Änderung", async () => {
  const resolver = fakeResolver({
    resolve4: { "beispiel.de": ["203.0.113.1"] },
    resolveMx: { "beispiel.de": dnsError("SERVFAIL") },
  });
  await assert.rejects(
    () => snapshotDns("beispiel.de", ["A", "MX"], { resolver }),
    /DNS-Abfrage fehlgeschlagen: MX/
  );
});

test("Zeitüberschreitung je Typ macht den Snapshot zum Fehler", async () => {
  const resolver = fakeResolver({
    resolve4: { "langsam.de": new Promise(() => {}) },
  });
  await assert.rejects(
    () => snapshotDns("langsam.de", ["A"], { resolver, timeoutMs: 1000 }),
    /DNS-Abfrage fehlgeschlagen: A/
  );
});

test("diffSnapshots meldet nur geänderte Typen mit added/removed", () => {
  const baseline = { A: ["203.0.113.1"], MX: ["10 mx1.beispiel.de"], NS: ["ns1.provider.net"] };
  const current = { A: ["203.0.113.1"], MX: ["10 mx9.beispiel.de", "20 mx2.beispiel.de"], NS: ["ns1.provider.net"] };
  assert.deepEqual(diffSnapshots(baseline, current), [
    { type: "MX", added: ["10 mx9.beispiel.de", "20 mx2.beispiel.de"], removed: ["10 mx1.beispiel.de"] },
  ]);
});

test("diffSnapshots vergleicht einseitig vorhandene Typen gegen []", () => {
  const diff = diffSnapshots({ A: ["203.0.113.1"] }, { A: ["203.0.113.1"], CAA: ["0 issue letsencrypt.org"] });
  assert.deepEqual(diff, [{ type: "CAA", added: ["0 issue letsencrypt.org"], removed: [] }]);

  const gone = diffSnapshots({ DMARC: ["v=DMARC1; p=reject"] }, {});
  assert.deepEqual(gone, [{ type: "DMARC", added: [], removed: ["v=DMARC1; p=reject"] }]);
});

test("checkDnsDrift ohne Basis ist down mit Hinweis statt Fehlalarm", async () => {
  const resolver = fakeResolver({});
  const res = await checkDnsDrift("beispiel.de", {}, { resolver });
  assert.equal(res.up, false);
  assert.equal(res.detail, "Keine DNS-Basis erfasst — Monitor neu anlegen oder Basis übernehmen");
  assert.equal(res.meta, null);
});

test("checkDnsDrift meldet unverändert mit Datum und Typliste", async () => {
  const resolver = fakeResolver({
    resolve4: { "beispiel.de": ["203.0.113.1"] },
    resolveMx: { "beispiel.de": [{ priority: 10, exchange: "mx1.beispiel.de." }] },
  });
  const baselineAt = new Date(2026, 8, 18, 12, 0, 0).getTime();
  const res = await checkDnsDrift(
    "beispiel.de",
    { types: ["A", "MX"], baseline: { A: ["203.0.113.1"], MX: ["10 mx1.beispiel.de"] }, baselineAt },
    { resolver }
  );
  assert.equal(res.up, true);
  assert.equal(res.detail, "Unverändert seit 18.09.2026 · A, MX");
  assert.deepEqual(res.meta.diff, []);
  assert.deepEqual(res.meta.current, { A: ["203.0.113.1"], MX: ["10 mx1.beispiel.de"] });
  assert.equal(res.meta.baselineAt, baselineAt);
  assert.equal(typeof res.latencyMs, "number");
});

test("checkDnsDrift meldet Änderungen mit +/− je Typ und liefert den aktuellen Stand mit", async () => {
  const resolver = fakeResolver({
    resolve4: { "beispiel.de": ["203.0.113.1"] },
    resolveMx: { "beispiel.de": [{ priority: 10, exchange: "neu.provider.net" }] },
    resolveTxt: { "beispiel.de": [["v=spf1 include:neu.provider.net -all"]] },
  });
  const res = await checkDnsDrift(
    "beispiel.de",
    {
      types: ["A", "MX", "SPF"],
      baseline: { A: ["203.0.113.1"], MX: ["10 alt.provider.net"], SPF: [] },
      baselineAt: Date.now(),
    },
    { resolver }
  );
  assert.equal(res.up, false);
  assert.equal(res.detail, "MX geändert (+1 −1) · SPF geändert (+1)");
  assert.deepEqual(res.meta.diff, [
    { type: "MX", added: ["10 neu.provider.net"], removed: ["10 alt.provider.net"] },
    { type: "SPF", added: ["v=spf1 include:neu.provider.net -all"], removed: [] },
  ]);
  assert.deepEqual(res.meta.current.SPF, ["v=spf1 include:neu.provider.net -all"]);
});

test("checkDnsDrift wird bei Resolver-Aussetzer down, nicht geändert", async () => {
  const resolver = fakeResolver({
    resolve4: { "beispiel.de": dnsError("SERVFAIL") },
  });
  const res = await checkDnsDrift(
    "beispiel.de",
    { types: ["A"], baseline: { A: ["203.0.113.1"] }, baselineAt: Date.now() },
    { resolver }
  );
  assert.equal(res.up, false);
  assert.equal(res.detail, "DNS-Abfrage fehlgeschlagen: A");
  assert.equal(res.meta, null);
});

test("checkDnsDrift wirft nie, auch bei kaputtem Resolver", async () => {
  const resolver = {
    resolve4: () => {
      throw new Error("Resolver kaputt");
    },
  };
  const res = await checkDnsDrift("beispiel.de", { types: ["A"], baseline: { A: [] } }, { resolver });
  assert.equal(res.up, false);
  assert.equal(res.detail, "DNS-Abfrage fehlgeschlagen: A");
});
