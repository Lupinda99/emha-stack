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

// LibreOffice lädt beim HTML-Import entfernte Ressourcen (Bilder, Frames, Stylesheets) nach. Ein
// Mail-Body stammt von einem fremden Absender: alles, was einen Abruf auslösen kann, fliegt vor der
// PDF-Umwandlung raus. Erlaubt bleiben nur eingebettete Quellen (cid:, data:image) und Sprungmarken (#);
// Links in <a>/<area> lädt LibreOffice nicht und bleiben im PDF klickbar.
const SAFE_URL = /^(cid:|#|data:image\/(png|jpe?g|gif|bmp|webp)[;,])/i;
const DROP_TAGS = /<\/?(script|style|iframe|frame|frameset|object|embed|applet|base|link|meta|portal|svg|math|form)\b[^>]*>/gi;
const URL_ATTRS = /^(src|srcset|background|poster|lowsrc|dynsrc|data|codebase|longdesc|usemap|action|formaction|xlink:href|href|archive|classid|profile|manifest|ping|cite)$/i;
const ATTR_RE = /([^\s"'<>\/=]+)(\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;

function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16) % 0x110000))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Number(d) % 0x110000))
    .replace(/&(quot|apos|lt|gt|amp|lpar|rpar|colon|sol|bsol);?/gi, (_, n) =>
      ({ quot: '"', apos: "'", lt: "<", gt: ">", amp: "&", lpar: "(", rpar: ")", colon: ":", sol: "/", bsol: "\\" })[n.toLowerCase()]);
}

// CSS-Escapes (\75rl) lassen sich nicht zuverlässig prüfen: solches CSS fällt komplett weg.
function stripCssUrls(css) {
  const s = String(css);
  if (s.includes("\\")) return "";
  return s
    .replace(/@import[^;]*;?/gi, "")
    .replace(/url\s*\(\s*(['"]?)([^)]*?)\1\s*\)/gi, (m, _q, u) => (SAFE_URL.test(u.trim()) ? m : "none"))
    .replace(/(-webkit-)?image-set\s*\(/gi, "none(");
}

function unquote(v) {
  if (v == null) return "";
  return /^["']/.test(v) ? v.slice(1, -1) : v;
}

function sanitizeMailHtml(html) {
  const styles = [];
  let out = String(html || "")
    .replace(/\u0000/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (m, tag, body) => {
      if (tag.toLowerCase() !== "style") return "";
      styles.push(`<style>${stripCssUrls(body).replace(/</g, "")}</style>`);
      return `\u0000${styles.length - 1}\u0000`;
    })
    .replace(DROP_TAGS, "");
  out = out.replace(/<([a-zA-Z][a-zA-Z0-9:-]*)([\s/][^>]*?)?(\/?)>/g, (m, tag, attrs, selfClose) => {
    if (!attrs) return m;
    const isLink = /^(a|area)$/i.test(tag);
    const kept = [];
    attrs.replace(ATTR_RE, (a, name, eqPart, val) => {
      const v = decodeEntities(unquote(val)).trim();
      if (/^on/i.test(name)) return a;
      if (/^style$/i.test(name)) {
        kept.push(`style="${stripCssUrls(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`);
        return a;
      }
      if (URL_ATTRS.test(name) && !(isLink && /^href$/i.test(name)) && !SAFE_URL.test(v)) return a;
      kept.push(eqPart ? `${name}=${/^["']/.test(val) ? val : `"${val}"`}` : name);
      return a;
    });
    return `<${tag}${kept.length ? " " + kept.join(" ") : ""}${selfClose}>`;
  });
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => styles[Number(i)] || "");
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
    <div>${fields.bodyHtml ? sanitizeMailHtml(fields.bodyHtml) : `<pre style="white-space:pre-wrap;font-family:inherit;">${escapeHtml(fields.body || "")}</pre>`}</div>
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

module.exports = { convertMsg, parseMsg, buildEml, encodeWord, addrOf, sanitizeMailHtml };
