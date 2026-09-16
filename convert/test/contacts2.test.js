const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseVCard, buildVCard, parseLDIF, buildLDIF, rowsToRecords, recordsToRows, dedupeRecords, toE164,
} = require("../contacts2");

test("parseVCard reads name/org/tel/email", () => {
  const vcf = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "N:Müller;Jörg;;;",
    "FN:Jörg Müller",
    "ORG:Acme GmbH",
    "TITLE:Admin",
    "TEL;TYPE=CELL:+49 151 12345678",
    "TEL;TYPE=WORK:089 1234567",
    "EMAIL;TYPE=INTERNET:joerg@acme.example",
    "NOTE:Wichtiger Kunde",
    "END:VCARD",
  ].join("\r\n");
  const [r] = parseVCard(vcf);
  assert.equal(r.firstName, "Jörg");
  assert.equal(r.lastName, "Müller");
  assert.equal(r.company, "Acme GmbH");
  assert.equal(r.emails[0], "joerg@acme.example");
  assert.equal(r.phones.find((p) => p.type === "mobile").number, "015112345678");
  assert.ok(r.phones.some((p) => p.type === "work"));
  assert.equal(r.notes, "Wichtiger Kunde");
});

test("parseVCard falls back to FN when N is missing", () => {
  const vcf = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Anna Schmidt\r\nEND:VCARD\r\n";
  const [r] = parseVCard(vcf);
  assert.equal(r.firstName, "Anna");
  assert.equal(r.lastName, "Schmidt");
});

test("parseVCard handles multiple cards and folded lines", () => {
  const vcf = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:A\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nNOTE:eine lange\r\n Notiz über zwei Zeilen\r\nEND:VCARD\r\n";
  const records = parseVCard(vcf);
  assert.equal(records.length, 2);
  assert.equal(records[1].notes, "eine langeNotiz über zwei Zeilen");
});

test("parseVCard rejects a file with no BEGIN:VCARD", () => {
  assert.throws(() => parseVCard("just some text"), /vCard/);
});

test("buildVCard round-trips through parseVCard", () => {
  const records = [
    { firstName: "Max", lastName: "Mustermann", company: "Beispiel AG", title: "CTO", department: "", emails: ["max@example.com"], phones: [{ type: "mobile", number: "01511234567" }], notes: "Test, mit; Sonderzeichen\nund Zeilenumbruch" },
  ];
  const vcf = buildVCard(records, "3.0");
  const parsed = parseVCard(vcf);
  assert.equal(parsed[0].firstName, "Max");
  assert.equal(parsed[0].lastName, "Mustermann");
  assert.equal(parsed[0].emails[0], "max@example.com");
  assert.equal(parsed[0].notes, "Test, mit; Sonderzeichen\nund Zeilenumbruch");
});

test("LDIF round-trip", () => {
  const records = [
    { firstName: "Erika", lastName: "Musterfrau", company: "Beispiel GmbH", title: "", department: "IT", emails: ["erika@example.com"], phones: [{ type: "mobile", number: "01511234567" }], notes: "" },
  ];
  const ldif = buildLDIF(records);
  assert.match(ldif, /^dn: cn=Erika Musterfrau/);
  const parsed = parseLDIF(ldif);
  assert.equal(parsed[0].firstName, "Erika");
  assert.equal(parsed[0].lastName, "Musterfrau");
  assert.equal(parsed[0].emails[0], "erika@example.com");
  assert.equal(parsed[0].department, "IT");
});

test("LDIF base64-encoded (::) attribute values decode correctly", () => {
  const name = Buffer.from("Jörg Müller", "utf8").toString("base64");
  const ldif = `dn: cn=Test\ncn:: ${name}\nsn: Müller\nmail: joerg@example.com\n\n`;
  const [r] = parseLDIF(ldif);
  assert.equal(r.firstName, "Jörg");
  assert.equal(r.lastName, "Müller");
});

test("rowsToRecords maps Google Contacts export columns", () => {
  const header = ["Given Name", "Family Name", "Organization Name", "E-mail 1 - Value", "Phone 1 - Type", "Phone 1 - Value"];
  const rows = [{ "Given Name": "Lisa", "Family Name": "Weber", "Organization Name": "Weber KG", "E-mail 1 - Value": "lisa@weber.example", "Phone 1 - Type": "Mobile", "Phone 1 - Value": "0151 9876543" }];
  const [r] = rowsToRecords(header, rows);
  assert.equal(r.firstName, "Lisa");
  assert.equal(r.lastName, "Weber");
  assert.equal(r.company, "Weber KG");
  assert.equal(r.emails[0], "lisa@weber.example");
  assert.equal(r.phones[0].type, "mobile");
});

test("rowsToRecords maps a plain Outlook-style CSV", () => {
  const header = ["First Name", "Last Name", "Company", "E-mail Address", "Mobile Phone", "Business Fax"];
  const rows = [{ "First Name": "Tom", "Last Name": "Klein", Company: "Klein OHG", "E-mail Address": "tom@klein.example", "Mobile Phone": "0151 1112222", "Business Fax": "089 1112223" }];
  const [r] = rowsToRecords(header, rows);
  assert.equal(r.firstName, "Tom");
  assert.equal(r.emails[0], "tom@klein.example");
  assert.ok(r.phones.some((p) => p.type === "mobile"));
  assert.ok(r.phones.some((p) => p.type === "fax"));
});

test("rowsToRecords throws when nothing usable is found", () => {
  assert.throws(() => rowsToRecords(["Farbe", "Größe"], [{ Farbe: "rot", Größe: "M" }]), /Kontakte/);
});

test("recordsToRows flattens emails/phones into fixed columns", () => {
  const rows = recordsToRows([{ firstName: "A", lastName: "B", emails: ["a@x.de", "b@x.de"], phones: [{ type: "mobile", number: "0151" }, { type: "fax", number: "089" }] }]);
  assert.equal(rows[0]["Email 1"], "a@x.de");
  assert.equal(rows[0]["Email 2"], "b@x.de");
  assert.equal(rows[0].Mobile, "0151");
  assert.equal(rows[0].Fax, "089");
});

test("dedupeRecords merges same-name duplicates and unions contact info", () => {
  const records = [
    { firstName: "Max", lastName: "Mustermann", company: "Acme", emails: ["max@acme.example"], phones: [{ type: "mobile", number: "0151111" }] },
    { firstName: "Max", lastName: "Mustermann", company: "Acme", emails: ["m.mustermann@acme.example"], phones: [{ type: "work", number: "089222" }] },
  ];
  const { records: merged, mergedCount } = dedupeRecords(records);
  assert.equal(merged.length, 1);
  assert.equal(mergedCount, 1);
  assert.equal(merged[0].emails.length, 2);
  assert.equal(merged[0].phones.length, 2);
});

test("dedupeRecords never merges unrelated nameless records", () => {
  const records = [
    { firstName: "", lastName: "", company: "", emails: ["a@x.de"], phones: [] },
    { firstName: "", lastName: "", company: "", emails: ["b@x.de"], phones: [] },
  ];
  const { records: merged, mergedCount } = dedupeRecords(records);
  assert.equal(merged.length, 2);
  assert.equal(mergedCount, 0);
});

test("toE164 converts German-normalized numbers", () => {
  assert.equal(toE164("0891234567"), "+49891234567");
  assert.equal(toE164("00447911123456"), "+447911123456");
  assert.equal(toE164(""), "");
});
