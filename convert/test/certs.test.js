const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const certs = require("../certs");

// Generates a throwaway self-signed cert + key with the system openssl so these tests exercise
// the real binary, same as the code under test does.
function makeSelfSigned() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "convert-certs-test-"));
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-keyout", keyPath, "-out", certPath,
    "-days", "1", "-nodes", "-subj", "/CN=test.convert.local/O=Convert Test",
    "-addext", "subjectAltName=DNS:test.convert.local,DNS:www.test.convert.local",
  ], { stdio: ["ignore", "ignore", "ignore"] });
  return { dir, key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
}

test("certInfo reads subject/SAN/fingerprint from a PEM certificate", async () => {
  const { dir, cert } = makeSelfSigned();
  try {
    const info = await certs.certInfo(cert);
    assert.match(info.subject, /test\.convert\.local/);
    assert.match(info.issuer, /Convert Test/);
    assert.ok(info.fingerprintSha256.length > 0);
    assert.ok(info.subjectAltNames.some((s) => s.includes("test.convert.local")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("certInfo rejects garbage input", async () => {
  await assert.rejects(() => certs.certInfo(Buffer.from("not a certificate")), /Zertifikat/);
});

test("convertCert round-trips PEM -> DER -> PEM", async () => {
  const { dir, cert } = makeSelfSigned();
  try {
    const der = await certs.convertCert(cert, "PEM", "DER");
    assert.equal(der.slice(0, 1)[0], 0x30); // DER/ASN.1 SEQUENCE tag
    const pemAgain = await certs.convertCert(der, "DER", "PEM");
    assert.match(pemAgain.toString("latin1"), /-----BEGIN CERTIFICATE-----/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildPfx + splitPfx round-trip cert and key with a password", async () => {
  const { dir, cert, key } = makeSelfSigned();
  try {
    const pfx = await certs.buildPfx(cert, key, null, "Test1234!", "test");
    assert.ok(pfx.length > 0);
    const { cert: outCert, key: outKey } = await certs.splitPfx(pfx, "Test1234!");
    assert.match(outCert.toString("latin1"), /-----BEGIN CERTIFICATE-----/);
    assert.match(outKey.toString("latin1"), /-----BEGIN (RSA )?PRIVATE KEY-----/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("splitPfx rejects a wrong password", async () => {
  const { dir, cert, key } = makeSelfSigned();
  try {
    const pfx = await certs.buildPfx(cert, key, null, "RichtigesPasswort1", "test");
    await assert.rejects(() => certs.splitPfx(pfx, "FalschesPasswort"), /Passwort/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
