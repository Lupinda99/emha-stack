// Zertifikats-Werkzeuge über openssl. Passwörter gehen nie als Kommandozeilen-Argument (auf einem
// Mehrbenutzer-Host für andere Prozesse desselben Nutzers über ps sichtbar), sondern als
// Umgebungsvariable des Kindprozesses (`-passin env:CONVERT_PASS`).
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");
const { execFile } = require("child_process");
const { tmpSubdir, rmrf } = require("./lib");

function userErr(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

// Like lib.runProcess, but lets us pass an extra env var (the password) without it ever
// appearing in argv.
function run(cmd, args, { timeoutMs = 30000, extraEnv } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...extraEnv } },
      (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr }))
    );
  });
}

function isPem(buf) {
  return buf.slice(0, 4096).toString("latin1").includes("-----BEGIN");
}

async function certInfo(buf) {
  const dir = tmpSubdir();
  const inform = isPem(buf) ? "PEM" : "DER";
  const inPath = path.join(dir, "in.cert");
  await fsp.writeFile(inPath, buf);
  try {
    const { stdout } = await run("openssl", ["x509", "-in", inPath, "-inform", inform, "-noout", "-text", "-fingerprint", "-sha256"]);
    const get = (re) => {
      const m = stdout.match(re);
      return m ? m[1].trim() : "";
    };
    const sanBlock = stdout.match(/X509v3 Subject Alternative Name:\s*\n\s*(.+)/);
    return {
      subject: get(/Subject:\s*(.+)/),
      issuer: get(/Issuer:\s*(.+)/),
      notBefore: get(/Not Before\s*:\s*(.+)/),
      notAfter: get(/Not After\s*:\s*(.+)/),
      fingerprintSha256: get(/SHA256 Fingerprint=(.+)/i),
      subjectAltNames: sanBlock ? sanBlock[1].split(",").map((s) => s.trim()) : [],
      serial: get(/Serial Number:\s*\n?\s*([0-9a-fx:]+)/i),
    };
  } catch {
    throw userErr("Konnte Zertifikat nicht lesen — ist die Datei wirklich ein Zertifikat (PEM/DER)?");
  } finally {
    rmrf(dir);
  }
}

async function convertCert(buf, fromFmt, toFmt) {
  const dir = tmpSubdir();
  const inPath = path.join(dir, "in.cert");
  const outPath = path.join(dir, "out.cert");
  await fsp.writeFile(inPath, buf);
  try {
    await run("openssl", ["x509", "-in", inPath, "-inform", fromFmt.toUpperCase(), "-out", outPath, "-outform", toFmt.toUpperCase()]);
    return await fsp.readFile(outPath);
  } catch {
    throw userErr("Umwandlung fehlgeschlagen — passt das Quellformat?");
  } finally {
    rmrf(dir);
  }
}

// cert + key (+ optional chain of intermediates, PEM concatenated) -> one PFX/P12.
async function buildPfx(certBuf, keyBuf, chainBuf, password, friendlyName) {
  const dir = tmpSubdir();
  const certPath = path.join(dir, "cert.pem");
  const keyPath = path.join(dir, "key.pem");
  const outPath = path.join(dir, "out.pfx");
  await fsp.writeFile(certPath, certBuf);
  await fsp.writeFile(keyPath, keyBuf);
  const args = ["pkcs12", "-export", "-in", certPath, "-inkey", keyPath, "-passout", "env:CONVERT_PASS", "-out", outPath, "-name", friendlyName || "cert"];
  if (chainBuf && chainBuf.length) {
    const chainPath = path.join(dir, "chain.pem");
    await fsp.writeFile(chainPath, chainBuf);
    args.push("-certfile", chainPath);
  }
  try {
    await run("openssl", args, { extraEnv: { CONVERT_PASS: password || "" } });
    return await fsp.readFile(outPath);
  } catch (err) {
    throw userErr("PFX konnte nicht erstellt werden — passen Zertifikat und Schlüssel zusammen?");
  } finally {
    rmrf(dir);
  }
}

// PFX -> { cert, key, chain } as separate PEM buffers (chain may be empty).
async function splitPfx(buf, password) {
  const dir = tmpSubdir();
  const pfxPath = path.join(dir, "in.pfx");
  await fsp.writeFile(pfxPath, buf);
  const extraEnv = { CONVERT_PASS: password || "" };
  try {
    const certPath = path.join(dir, "cert.pem");
    const keyPath = path.join(dir, "key.pem");
    const chainPath = path.join(dir, "chain.pem");
    try {
      await run("openssl", ["pkcs12", "-legacy", "-in", pfxPath, "-passin", "env:CONVERT_PASS", "-clcerts", "-nokeys", "-out", certPath], { extraEnv });
      await run("openssl", ["pkcs12", "-legacy", "-in", pfxPath, "-passin", "env:CONVERT_PASS", "-nocerts", "-nodes", "-passout", "pass:", "-out", keyPath], { extraEnv });
      await run("openssl", ["pkcs12", "-legacy", "-in", pfxPath, "-passin", "env:CONVERT_PASS", "-cacerts", "-nokeys", "-out", chainPath], { extraEnv }).catch(() => {});
    } catch {
      // Some OpenSSL 3 builds reject -legacy when the file actually needs it, or vice versa —
      // retry once without it before giving up.
      await run("openssl", ["pkcs12", "-in", pfxPath, "-passin", "env:CONVERT_PASS", "-clcerts", "-nokeys", "-out", certPath], { extraEnv });
      await run("openssl", ["pkcs12", "-in", pfxPath, "-passin", "env:CONVERT_PASS", "-nocerts", "-nodes", "-passout", "pass:", "-out", keyPath], { extraEnv });
      await run("openssl", ["pkcs12", "-in", pfxPath, "-passin", "env:CONVERT_PASS", "-cacerts", "-nokeys", "-out", chainPath], { extraEnv }).catch(() => {});
    }
    const cert = await fsp.readFile(certPath);
    const key = await fsp.readFile(keyPath);
    const chain = fs.existsSync(chainPath) ? await fsp.readFile(chainPath) : Buffer.alloc(0);
    return { cert, key, chain };
  } catch (err) {
    throw userErr("PFX konnte nicht geöffnet werden — falsches Passwort?");
  } finally {
    rmrf(dir);
  }
}

module.exports = { certInfo, convertCert, buildPfx, splitPfx };
