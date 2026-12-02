"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("zlib");
const os = require("os");
const path = require("path");
const fs = require("fs");

process.env.SETTINGS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "settings-dmarc-"));
const { getDb } = require("../lib/db");
const D = require("../lib/dmarc");

const XML = `<?xml version="1.0" encoding="UTF-8" ?>
<feedback>
  <report_metadata>
    <org_name>google.com</org_name>
    <email>noreply-dmarc-support@google.com</email>
    <report_id>1234567890</report_id>
    <date_range><begin>1790121600</begin><end>1790207999</end></date_range>
  </report_metadata>
  <policy_published>
    <domain>Musterbau.example</domain><adkim>r</adkim><aspf>r</aspf><p>none</p><sp>none</sp><pct>100</pct>
  </policy_published>
  <record>
    <row><source_ip>203.0.113.5</source_ip><count>12</count>
      <policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>pass</spf></policy_evaluated></row>
    <identifiers><header_from>musterbau.example</header_from></identifiers>
    <auth_results><dkim><domain>musterbau.example</domain><result>pass</result></dkim><spf><domain>musterbau.example</domain><result>pass</result></spf></auth_results>
  </record>
  <record>
    <row><source_ip>198.51.100.7</source_ip><count>3</count>
      <policy_evaluated><disposition>none</disposition><dkim>fail</dkim><spf>fail</spf></policy_evaluated></row>
    <identifiers><header_from>musterbau.example</header_from></identifiers>
    <auth_results><spf><domain>spammer.example</domain><result>softfail</result></spf></auth_results>
  </record>
</feedback>`;

test("parseReport: Metadaten, Richtlinie und Zeilen", () => {
  const r = D.parseReport(XML);
  assert.equal(r.org, "google.com");
  assert.equal(r.domain, "musterbau.example");
  assert.equal(r.begin, 1790121600000);
  assert.deepEqual(r.policy, { p: "none", sp: "none", pct: 100, adkim: "r", aspf: "r" });
  assert.equal(r.records.length, 2);
  assert.deepEqual(r.records[1], {
    ip: "198.51.100.7", count: 3, disposition: "none", dkim: "fail", spf: "fail", headerFrom: "musterbau.example",
    dkimAuth: [], spfAuth: [{ domain: "spammer.example", result: "softfail" }],
  });
});

test("parseReport: kein DMARC-Bericht bzw. kaputtes XML → null; Entitäten werden nicht aufgelöst", () => {
  assert.equal(D.parseReport("<foo/>"), null);
  assert.equal(D.parseReport("kein xml <<<"), null);
  const evil = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e "BOOM">]>` + XML.replace(/^<\?xml[^>]*>/, "").replace("<org_name>google.com</org_name>", "<org_name>&e;</org_name>");
  const r = D.parseReport(evil);
  assert.ok(!r || !String(r.org).includes("BOOM"));
});

test("Anhänge: XML, gz und zip", () => {
  const { zipSync } = require("fflate");
  const gz = zlib.gzipSync(Buffer.from(XML));
  const zip = Buffer.from(zipSync({ "report.xml": new TextEncoder().encode(XML), "readme.txt": new TextEncoder().encode("x") }));
  const reports = D.reportsFromMail({
    attachments: [
      { filename: "google.com!musterbau.example!1.xml.gz", contentType: "application/gzip", content: gz },
      { filename: "report.zip", contentType: "application/zip", content: zip },
      { filename: "bild.png", contentType: "image/png", content: Buffer.from("x") },
    ],
  });
  assert.equal(reports.length, 2);
});

// F7: Die Grenze muss VOR dem Entpacken greifen — vorher wurden alle Einträge bis 20 MB je Stück
// entpackt und erst danach auf 5 gekürzt (Zip mit 200 Einträgen → 4 GB, settings stürzt ab).
test("Zip-Bombe: höchstens 5 Einträge und zusammen höchstens 20 MB werden entpackt", () => {
  const { zipSync } = require("fflate");
  const entry = new Uint8Array(8 * 1024 * 1024).fill(0x20); // 8 MB Leerzeichen, komprimiert winzig
  const many = {};
  for (let i = 0; i < 10; i++) many[`r${i}.xml`] = entry;
  const bomb = Buffer.from(zipSync(many, { level: 9 }));
  assert.ok(bomb.length < 1024 * 1024);
  const out = D.xmlFromAttachment({ filename: "bombe.zip", contentType: "application/zip", content: bomb });
  const total = out.reduce((n, s) => n + s.length, 0);
  assert.ok(total <= 20 * 1024 * 1024, `entpackt ${total} Byte`);
  assert.equal(out.length, 2);

  const small = {};
  for (let i = 0; i < 40; i++) small[`s${i}.xml`] = new TextEncoder().encode(XML);
  const outSmall = D.xmlFromAttachment({ filename: "viele.zip", content: Buffer.from(zipSync(small)) });
  assert.equal(outSmall.length, 5);
});

test("Speichern ist idempotent, Liste nach Kennung", () => {
  const db = getDb();
  const r = D.parseReport(XML);
  assert.equal(D.storeReports(db, [r, r]), 1);
  assert.equal(D.storeReports(db, [r]), 0);
  const list = D.listReports(db, { after: 0 });
  assert.equal(list.length, 1);
  assert.equal(list[0].domain, "musterbau.example");
  assert.equal(D.listReports(db, { after: list[0].id }).length, 0);
});
