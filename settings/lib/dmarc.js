// DMARC-Sammelberichte (rua) aus dem Postfach des Konnektors holen und für status bereitstellen.
//
// Große Mailanbieter (Google, Microsoft, Yahoo, GMX …) schicken täglich einen XML-Bericht an die
// Adresse im `rua=`-Eintrag des DMARC-Records: welche Server im Namen der Domain gesendet haben
// und ob SPF/DKIM gepasst haben. Liegen diese Mails in einem eigenen IMAP-Ordner (Einstellung
// „Ordner für DMARC-Berichte"), holt settings sie alle 10 Minuten ab, packt die Anhänge aus
// (XML, .gz, .zip), wandelt jeden Bericht in eine kleine JSON-Form und legt ihn in
// `dmarc_reports`. status fragt die Liste über GET /api/internal/dmarc/reports ab.
//
// Warum settings: nur settings kennt das Postfach-Passwort (verschlüsselt). status bekommt nur
// die ausgewerteten Zahlen — nie den Zugang, nie die Mail.
//
// Grenzen gegen präparierte Anhänge: höchstens 5 Anhänge je Mail, entpackt höchstens 20 MB je
// Bericht, höchstens 5000 Zeilen je Bericht; XML ohne Entitäten-Auflösung.
"use strict";
const zlib = require("zlib");
const connector = require("./connector");

const POLL_INTERVAL_MS = 10 * 60 * 1000;
const MAX_MAIL_BYTES = 25 * 1024 * 1024;
const MAX_ATTACHMENTS = 5;
const MAX_XML_BYTES = 20 * 1024 * 1024;
const MAX_RECORDS = 5000;
const KEEP_MS = 90 * 24 * 60 * 60 * 1000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS dmarc_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  report_key TEXT NOT NULL UNIQUE,
  json TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
`;

function ensureSchema(db) {
  db.exec(SCHEMA);
}

const str = (v, max = 200) => (v === undefined || v === null ? "" : String(typeof v === "object" ? v["#text"] ?? "" : v).trim().slice(0, max));
const int = (v) => {
  const n = Number(str(v, 20));
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
};
const RESULT = new Set(["pass", "fail", "none", "neutral", "softfail", "temperror", "permerror", "policy"]);
const result = (v) => {
  const r = str(v, 20).toLowerCase();
  return RESULT.has(r) ? r : r ? "other" : "none";
};
const DISPOSITION = new Set(["none", "quarantine", "reject"]);
const IP_RE = /^[0-9a-f:.]{2,45}$/i;
const DOMAIN_RE = /^[a-z0-9.-]{1,253}$/i;

// XML → { org, reportId, begin, end, domain, policy, records } oder null, wenn es kein
// DMARC-Sammelbericht ist.
function parseReport(xml) {
  const { XMLParser } = require("fast-xml-parser");
  const parser = new XMLParser({
    ignoreAttributes: true,
    processEntities: false,
    parseTagValue: false,
    isArray: (name, jpath) => ["feedback.record", "feedback.record.auth_results.dkim", "feedback.record.auth_results.spf"].includes(jpath),
  });
  let doc;
  try {
    doc = parser.parse(xml);
  } catch {
    return null;
  }
  const fb = doc && doc.feedback;
  if (!fb || !fb.report_metadata || !fb.policy_published) return null;
  const meta = fb.report_metadata;
  const pol = fb.policy_published;
  const domain = str(pol.domain, 253).toLowerCase();
  if (!DOMAIN_RE.test(domain)) return null;
  const records = [];
  for (const rec of (fb.record || []).slice(0, MAX_RECORDS)) {
    const row = (rec && rec.row) || {};
    const pe = row.policy_evaluated || {};
    const ip = str(row.source_ip, 45);
    const auth = (rec && rec.auth_results) || {};
    records.push({
      ip: IP_RE.test(ip) ? ip : "",
      count: int(row.count),
      disposition: DISPOSITION.has(str(pe.disposition, 20).toLowerCase()) ? str(pe.disposition, 20).toLowerCase() : "none",
      dkim: result(pe.dkim),
      spf: result(pe.spf),
      headerFrom: str(rec && rec.identifiers && rec.identifiers.header_from, 253).toLowerCase(),
      dkimAuth: (auth.dkim || []).slice(0, 5).map((d) => ({ domain: str(d && d.domain, 253).toLowerCase(), result: result(d && d.result) })),
      spfAuth: (auth.spf || []).slice(0, 5).map((s) => ({ domain: str(s && s.domain, 253).toLowerCase(), result: result(s && s.result) })),
    });
  }
  const range = meta.date_range || {};
  return {
    org: str(meta.org_name, 200),
    email: str(meta.email, 254),
    reportId: str(meta.report_id, 200),
    begin: int(range.begin) * 1000,
    end: int(range.end) * 1000,
    domain,
    policy: {
      p: str(pol.p, 20).toLowerCase(),
      sp: str(pol.sp, 20).toLowerCase(),
      pct: pol.pct === undefined ? null : int(pol.pct),
      adkim: str(pol.adkim, 5).toLowerCase(),
      aspf: str(pol.aspf, 5).toLowerCase(),
    },
    records,
  };
}

// Anhang → Liste von XML-Texten (.xml, .gz, .zip; alles andere wird ignoriert).
function xmlFromAttachment(att) {
  const name = String(att.filename || "").toLowerCase();
  const type = String(att.contentType || "").toLowerCase();
  const buf = Buffer.isBuffer(att.content) ? att.content : Buffer.from(att.content || "");
  if (!buf.length) return [];
  const isZip = name.endsWith(".zip") || (type.includes("zip") && !type.includes("gzip"));
  const isGz = name.endsWith(".gz") || type.includes("gzip");
  if (isZip) {
    const { unzipSync } = require("fflate");
    let files;
    try {
      // Zip-Bombe: höchstens MAX_ATTACHMENTS .xml-Einträge und zusammen höchstens MAX_XML_BYTES
      // entpacken. Die Grenze muss im Filter greifen, also VOR dem Entpacken; fflate hält die
      // deklarierte originalSize ein, ein zu klein angegebener Eintrag wird abgeschnitten.
      let count = 0;
      let total = 0;
      files = unzipSync(new Uint8Array(buf), {
        filter: (f) => {
          if (!f.name.toLowerCase().endsWith(".xml") || count >= MAX_ATTACHMENTS) return false;
          if (f.originalSize > MAX_XML_BYTES - total) return false;
          count++;
          total += f.originalSize;
          return true;
        },
      });
    } catch {
      return [];
    }
    return Object.values(files).slice(0, MAX_ATTACHMENTS).filter((u) => u.length <= MAX_XML_BYTES).map((u) => Buffer.from(u).toString("utf8"));
  }
  if (isGz) {
    try {
      return [zlib.gunzipSync(buf, { maxOutputLength: MAX_XML_BYTES }).toString("utf8")];
    } catch {
      return [];
    }
  }
  if (name.endsWith(".xml") || type.includes("xml")) return buf.length <= MAX_XML_BYTES ? [buf.toString("utf8")] : [];
  return [];
}

function reportsFromMail(parsed) {
  const out = [];
  for (const att of (parsed.attachments || []).slice(0, MAX_ATTACHMENTS)) {
    for (const xml of xmlFromAttachment(att)) {
      const r = parseReport(xml);
      if (r) out.push(r);
    }
  }
  return out;
}

function reportKey(r) {
  return `${r.org}|${r.reportId}|${r.domain}|${r.begin}`.slice(0, 700);
}

function storeReports(db, reports, now = Date.now()) {
  ensureSchema(db);
  const ins = db.prepare("INSERT OR IGNORE INTO dmarc_reports (report_key, json, received_at) VALUES (?, ?, ?)");
  let added = 0;
  for (const r of reports) added += ins.run(reportKey(r), JSON.stringify(r), now).changes;
  return added;
}

// Für status: alles nach der Kennung `after`, älteste zuerst.
function listReports(db, { after = 0, limit = 100 } = {}) {
  ensureSchema(db);
  const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const rows = db.prepare("SELECT id, json, received_at FROM dmarc_reports WHERE id > ? ORDER BY id ASC LIMIT ?").all(Math.max(Number(after) || 0, 0), n);
  return rows.map((row) => ({ id: row.id, receivedAt: row.received_at, ...JSON.parse(row.json) }));
}

function prune(db, now = Date.now()) {
  ensureSchema(db);
  db.prepare("DELETE FROM dmarc_reports WHERE received_at < ?").run(now - KEEP_MS);
}

// Ein Durchlauf: ungelesene Mails im DMARC-Ordner holen. Jede Mail gilt danach als erledigt
// (auch ohne verwertbaren Bericht — sonst läge sie bei jedem Durchlauf wieder an).
async function pollOnce(db, options = {}) {
  const src = connector.dmarcSource(db, options.deps || {});
  if (!src) return { skipped: "nicht eingerichtet" };
  const parse = options.parse || require("mailparser").simpleParser;
  const result = { mails: 0, reports: 0, added: 0 };
  try {
    prune(db);
    await src.source.fetchUnread(async (raw) => {
      result.mails += 1;
      if (!raw) return "done";
      let parsed;
      try {
        parsed = await parse(raw);
      } catch {
        return "done";
      }
      const reports = reportsFromMail(parsed);
      result.reports += reports.length;
      result.added += storeReports(db, reports);
      return "done";
    }, { maxBytes: MAX_MAIL_BYTES, limit: 100 });
    connector.recordRuntime(db, { lastDmarcAt: Date.now(), lastDmarcError: null });
  } catch (err) {
    const msg = src.scrub(err && err.message);
    connector.recordRuntime(db, { lastDmarcError: msg, lastDmarcErrorAt: Date.now() });
    result.error = msg;
  }
  return result;
}

function startPolling(db, options = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await pollOnce(db, options);
      if (r.error) console.error("settings: DMARC-Berichte:", r.error);
    } catch (err) {
      console.error("settings: DMARC-Berichte fehlgeschlagen:", err.message);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, options.intervalMs || POLL_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  setTimeout(tick, 20000).unref();
  return timer;
}

module.exports = { parseReport, xmlFromAttachment, reportsFromMail, storeReports, listReports, pollOnce, startPolling, ensureSchema, reportKey };
