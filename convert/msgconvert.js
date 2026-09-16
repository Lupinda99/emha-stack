// Outlook .msg -> .eml + PDF + Anhänge, alles in einem ZIP. @kenjiuno/msgreader liest das
// CFBF-Containerformat und liefert Betreff/Absender/Empfänger/Text/HTML/Anhänge bereits decodiert
// — daraus wird eine frische, gültige RFC822-Mail gebaut (statt zu versuchen, Outlooks eigene
// Transport-Header wiederzuverwenden, die für ein vollständiges MIME-Dokument nicht reichen).
const path = require("path");
const fsp = require("fs").promises;
const MsgReader = require("@kenjiuno/msgreader").default;
const { runProcess, tmpSubdir, rmrf } = require("./lib");

function userErr(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

function encodeWord(str) {
  if (!str) return "";
  if (/^[\x00-\x7f]*$/.test(str)) return str;
  return `=?UTF-8?B?${Buffer.from(str, "utf8").toString("base64")}?=`;
}

function addrOf(f) {
  const email = f.email || f.smtpAddress || "";
  const name = f.name || "";
  if (!email) return encodeWord(name);
  return name && name !== email ? `${encodeWord(name)} <${email}>` : email;
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function parseMsg(buf) {
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  let reader;
  try {
    reader = new MsgReader(ab);
  } catch {
    throw userErr("Datei ist keine gültige .msg-Datei.");
  }
  const fields = reader.getFileData();
  if (fields.error) throw userErr("Konnte .msg-Datei nicht lesen: " + fields.error);
  return { reader, fields };
}

function b64Lines(buf) {
  return Buffer.from(buf).toString("base64").replace(/(.{76})/g, "$1\r\n");
}

function attachmentMimePart(boundary, name, content, mimeTag) {
  return (
    `--${boundary}\r\n` +
    `Content-Type: ${mimeTag || "application/octet-stream"}; name="${encodeWord(name)}"\r\n` +
    `Content-Disposition: attachment; filename="${encodeWord(name)}"\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    b64Lines(content)
  );
}

// Builds one complete RFC822 message. `attachments` already carry their raw bytes in `__content`.
function buildEml(fields, attachments) {
  const boundaryMixed = "mixed_" + Date.now().toString(36) + Math.random().toString(36).slice(2);
  const boundaryAlt = "alt_" + Date.now().toString(36) + Math.random().toString(36).slice(2);
  const to = (fields.recipients || []).filter((r) => r.recipType === "to").map(addrOf).join(", ");
  const cc = (fields.recipients || []).filter((r) => r.recipType === "cc").map(addrOf).join(", ");
  const from = fields.senderEmail || fields.senderSmtpAddress
    ? addrOf({ name: fields.senderName, email: fields.senderEmail || fields.senderSmtpAddress })
    : encodeWord(fields.senderName || "");
  const date = fields.messageDeliveryTime ? new Date(fields.messageDeliveryTime) : new Date();

  const hasText = !!fields.body;
  const hasHtml = !!fields.bodyHtml;
  let bodyContentType, bodyBlock;
  if (hasText && hasHtml) {
    bodyContentType = `multipart/alternative; boundary="${boundaryAlt}"`;
    bodyBlock =
      `--${boundaryAlt}\r\nContent-Type: text/plain; charset="utf-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64Lines(Buffer.from(fields.body, "utf8"))}\r\n\r\n` +
      `--${boundaryAlt}\r\nContent-Type: text/html; charset="utf-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64Lines(Buffer.from(fields.bodyHtml, "utf8"))}\r\n\r\n` +
      `--${boundaryAlt}--`;
  } else {
    bodyContentType = hasHtml ? 'text/html; charset="utf-8"' : 'text/plain; charset="utf-8"';
    bodyBlock = `Content-Transfer-Encoding: base64\r\n\r\n${b64Lines(Buffer.from(hasHtml ? fields.bodyHtml : fields.body || "", "utf8"))}`;
  }

  const headers = [
    `From: ${from}`,
    to ? `To: ${to}` : null,
    cc ? `Cc: ${cc}` : null,
    `Subject: ${encodeWord(fields.subject || "(kein Betreff)")}`,
    `Date: ${date.toUTCString()}`,
    "MIME-Version: 1.0",
  ].filter(Boolean);

  if (attachments.length === 0) {
    if (hasText && hasHtml) {
      return `${headers.join("\r\n")}\r\nContent-Type: ${bodyContentType}\r\n\r\n${bodyBlock}\r\n`;
    }
    return `${headers.join("\r\n")}\r\nContent-Type: ${bodyContentType}\r\n${bodyBlock}\r\n`;
  }

  const bodyPart = hasText && hasHtml
    ? `--${boundaryMixed}\r\nContent-Type: ${bodyContentType}\r\n\r\n${bodyBlock}`
    : `--${boundaryMixed}\r\nContent-Type: ${bodyContentType}\r\n${bodyBlock}`;
  const attParts = attachments.map((a) => attachmentMimePart(boundaryMixed, a.fileName || "anhang.bin", a.__content, a.attachMimeTag));
  return (
    `${headers.join("\r\n")}\r\nContent-Type: multipart/mixed; boundary="${boundaryMixed}"\r\n\r\n` +
    [bodyPart, ...attParts].join("\r\n\r\n") +
    `\r\n\r\n--${boundaryMixed}--\r\n`
  );
}

async function bodyToPdf(fields) {
  const dir = tmpSubdir();
  const htmlPath = path.join(dir, "in.html");
  const profileDir = path.join(dir, "profile");
  const to = (fields.recipients || []).filter((r) => r.recipType === "to").map((r) => r.name || r.email).join(", ");
  const cc = (fields.recipients || []).filter((r) => r.recipType === "cc").map((r) => r.name || r.email).join(", ");
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="font-family:sans-serif;">
    <table style="margin-bottom:1em;">
      <tr><td><b>Von:</b></td><td>${escapeHtml(fields.senderName || fields.senderEmail || "")}</td></tr>
      <tr><td><b>An:</b></td><td>${escapeHtml(to)}</td></tr>
      ${cc ? `<tr><td><b>Cc:</b></td><td>${escapeHtml(cc)}</td></tr>` : ""}
      <tr><td><b>Betreff:</b></td><td>${escapeHtml(fields.subject || "")}</td></tr>
      <tr><td><b>Datum:</b></td><td>${escapeHtml(fields.messageDeliveryTime ? new Date(fields.messageDeliveryTime).toLocaleString("de-DE") : "")}</td></tr>
    </table>
    <hr>
    <div>${fields.bodyHtml || `<pre style="white-space:pre-wrap;font-family:inherit;">${escapeHtml(fields.body || "")}</pre>`}</div>
  </body></html>`;
  await fsp.writeFile(htmlPath, html, "utf8");
  try {
    await runProcess(
      "soffice",
      ["--headless", "--norestore", "--invisible", "--nodefault", "--nolockcheck", "--nologo", `-env:UserInstallation=file://${profileDir}`, "--convert-to", "pdf", "--outdir", dir, htmlPath],
      { timeoutMs: 60000 }
    );
    return await fsp.readFile(path.join(dir, "in.pdf"));
  } finally {
    rmrf(dir);
  }
}

async function convertMsg(buf) {
  const { reader, fields } = parseMsg(buf);
  const attachments = (fields.attachments || []).filter((a) => !a.innerMsgContent);
  for (const a of attachments) {
    try {
      a.__content = reader.getAttachment(a).content;
    } catch {
      a.__content = Buffer.alloc(0);
    }
  }
  const eml = buildEml(fields, attachments);
  const pdf = await bodyToPdf(fields);
  return {
    subject: fields.subject || "nachricht",
    eml,
    pdf,
    attachments: attachments.map((a) => ({ name: a.fileName || "anhang.bin", content: Buffer.from(a.__content) })),
  };
}

module.exports = { convertMsg, parseMsg, buildEml, encodeWord, addrOf };
