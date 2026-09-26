// SMTP-Ausgang (nodemailer) und IMAP-Eingang (imapflow) des Konnektors der Art „smtp".
//
// Alles, was eine Verbindung aufbaut, bekommt seine Bibliothek über `deps` — die Tests reichen
// Attrappen herein, im Betrieb sind es nodemailer und imapflow.
"use strict";
const dns = require("dns");
const net = require("net");
const os = require("os");
const { imapSecurity, forbiddenHost, STACK_SERVICES } = require("./validate");

// Die Namensprüfung in validate.js (forbiddenHost) sieht nur, was eingetippt wurde. Ein Name, der
// per DNS auf 127.0.0.1, Link-Local oder die Adresse eines Containers dieses Stacks zeigt, käme
// an ihr vorbei (Audit 2026-09-23, entschieden 2026-09-25). Deshalb vor JEDER Verbindung auflösen
// und die Adressen prüfen. Die Adressen der Stack-Dienste kennt der Docker-DNS; sie werden fünf
// Minuten gemerkt. Lässt sich der Name gar nicht auflösen, scheitert die Verbindung ohnehin mit
// einer verständlichen Meldung der Bibliothek — hier wird dann nichts vorweggenommen.
const STACK_IPS_TTL_MS = 5 * 60 * 1000;
let stackIps = null;
let stackIpsAt = 0;
// Dazu der VPS selbst (Folgeauftrag 2026-09-26): die öffentliche Adresse der Basisdomain (DOMAIN,
// Hairpin auf den eigenen Host) und das Gateway der Docker-Standardbrücke (docker0).
const DOCKER0_GATEWAY = "172.17.0.1";
async function stackAddresses(lookup, env = process.env) {
  if (stackIps && Date.now() - stackIpsAt < STACK_IPS_TTL_MS) return stackIps;
  const names = [...STACK_SERVICES];
  if (env.DOMAIN) names.push(env.DOMAIN);
  const found = await Promise.all(
    names.map((name) => lookup(name, { all: true }).catch(() => []))
  );
  stackIps = new Set([...found.flat().map((a) => a.address), DOCKER0_GATEWAY]);
  stackIpsAt = Date.now();
  return stackIps;
}
// Härtung 2026-09-26 (haert-secrets): zusätzlich zu Loopback/Link-Local/Stack-Namen
//   - IPv4-gemappte und -kompatible IPv6-Adressen in JEDER Schreibweise (::ffff:7f00:1,
//     ::ffff:127.0.0.1, ::127.0.0.1) werden als IPv4 geprüft,
//   - jede Adresse in den eigenen Docker-Netzen (Subnetze der Schnittstellen dieses Containers,
//     also auch Gateway = VPS-Host und Container außerhalb von STACK_SERVICES) ist gesperrt,
//   - die geprüfte Adresse wird für die eigentliche Verbindung festgenagelt (Pinning, gegen
//     DNS-Rebinding: sonst löst die Bibliothek den Namen ein zweites Mal auf und bekommt dann
//     eine interne Adresse). Das Zertifikat wird weiter gegen den Namen geprüft (SNI/servername).
// Relays im übrigen LAN (z. B. 192.168.x) bleiben erlaubt (Entscheidung 2026-09-25).
function ipv6Bytes(addr) {
  let s = String(addr).toLowerCase().replace(/%.*$/, "");
  const tail = s.match(/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (tail) {
    const q = tail.slice(1).map(Number);
    if (q.some((n) => n > 255)) return null;
    s = s.slice(0, -tail[0].length) + ((q[0] << 8) | q[1]).toString(16) + ":" + ((q[2] << 8) | q[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 ? (halves[1] ? halves[1].split(":") : []) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const groups = [...head, ...Array(Math.max(fill, 0)).fill("0"), ...rest];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.flatMap((g) => { const n = parseInt(g, 16); return [n >> 8, n & 255]; });
}
// ::ffff:a.b.c.d (gemappt) und ::a.b.c.d (kompatibel, veraltet) → "a.b.c.d", sonst null.
function embeddedIpv4(addr) {
  if (!net.isIPv6(String(addr).replace(/%.*$/, ""))) return null;
  const b = ipv6Bytes(addr);
  if (!b || b.slice(0, 10).some((x) => x !== 0)) return null;
  const mapped = b[10] === 0xff && b[11] === 0xff;
  const compat = b[10] === 0 && b[11] === 0 && (b[12] || b[13] || b[14] > 0 || b[15] > 1);
  return mapped || compat ? b.slice(12).join(".") : null;
}
function addrBytes(addr) {
  if (net.isIPv4(addr)) return addr.split(".").map(Number);
  return net.isIPv6(String(addr).replace(/%.*$/, "")) ? ipv6Bytes(addr) : null;
}
function inSubnet(addr, cidr) {
  const [base, bitsRaw] = String(cidr).split("/");
  const a = addrBytes(addr);
  const n = addrBytes(base);
  const bits = Number(bitsRaw);
  if (!a || !n || a.length !== n.length || !Number.isInteger(bits)) return false;
  for (let i = 0; i < a.length && i * 8 < bits; i++) {
    const take = Math.min(8, bits - i * 8);
    const mask = (0xff << (8 - take)) & 0xff;
    if ((a[i] & mask) !== (n[i] & mask)) return false;
  }
  return true;
}
// Subnetze der eigenen (nicht-Loopback-)Schnittstellen = die Docker-Netze dieses Containers.
function ownSubnets(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const list of Object.values(interfaces || {})) {
    for (const i of list || []) if (!i.internal && i.cidr && !/^fe80:/i.test(i.address)) out.push(i.cidr);
  }
  return out;
}
function addressForbidden(address, own, subnets) {
  const v4 = embeddedIpv4(address);
  const candidates = v4 ? [address, v4] : [address];
  return candidates.some((a) => forbiddenHost(a) || own.has(a) || subnets.some((c) => inSubnet(a, c)));
}

// Prüft ALLE Adressen des Namens und liefert die erste (zum Festnageln). Nicht auflösbar →
// Fehler (Folgeauftrag 2026-09-26): sonst verbände die Bibliothek ungepinnt mit dem Namen und
// löste ihn selbst ein zweites Mal auf — ein Angreifer-DNS könnte die erste Antwort scheitern
// lassen und die zweite auf eine interne Adresse zeigen (Rebinding). IP-Literale brauchen kein DNS.
async function assertHostAllowed(host, lookup = dns.promises.lookup, { interfaces } = {}) {
  let addrs;
  const bare = String(host || "").replace(/^\[|\]$/g, "");
  const literal = net.isIP(bare);
  try {
    addrs = literal ? [{ address: bare, family: literal }] : await lookup(host, { all: true });
  } catch {
    throw new Error(`Der Server ${host} lässt sich nicht auflösen.`);
  }
  if (!addrs || !addrs.length) throw new Error(`Der Server ${host} lässt sich nicht auflösen.`);
  const own = await stackAddresses(lookup);
  const subnets = ownSubnets(interfaces);
  for (const { address } of addrs || []) {
    if (addressForbidden(address, own, subnets)) {
      throw new Error(`Der Server ${host} ist nicht erlaubt: er zeigt auf eine interne Adresse (${address}).`);
    }
  }
  return addrs[0].address;
}

// Festgenagelte Verbindungsziele: IP statt Name, Name bleibt für SNI/Zertifikat.
function pinnedTarget(host, address) {
  if (!address || net.isIP(host)) return { host: address || host, servername: undefined };
  return { host: address, servername: host };
}

// Ohne Grenzen wartet nodemailer bei einem hängenden Server bis zu 10 Minuten.
const TIMEOUTS = { connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 30000 };

function transportOptions(smtp, password) {
  return {
    host: smtp.host,
    port: smtp.port,
    // tls = implizites TLS (465), starttls = Upgrade erzwingen, none = nur mit Häkchen (internes Relay).
    secure: smtp.security === "tls",
    requireTLS: smtp.security === "starttls",
    ignoreTLS: smtp.security === "none",
    auth: smtp.user ? { user: smtp.user, pass: password || "" } : undefined,
    ...TIMEOUTS,
  };
}

// Optionen mit festgenageltem Ziel (siehe pinnedTarget): nodemailer verbindet dann zur geprüften
// IP und prüft das Zertifikat gegen den eingetragenen Namen (tls.servername).
function pinnedTransportOptions(smtp, password, address) {
  const opts = transportOptions(smtp, password);
  const target = pinnedTarget(smtp.host, address);
  opts.host = target.host;
  if (target.servername) opts.tls = { ...(opts.tls || {}), servername: target.servername };
  return opts;
}

function createSmtp(smtp, password, deps = {}) {
  const nodemailer = deps.nodemailer || require("nodemailer");
  // Je Vorgang neu auflösen, prüfen und mit der geprüften Adresse verbinden (Pinning).
  const transporter = async () => {
    const address = await assertHostAllowed(smtp.host, deps.lookup, { interfaces: deps.interfaces });
    return nodemailer.createTransport(pinnedTransportOptions(smtp, password, address));
  };
  return {
    async verify() {
      await (await transporter()).verify();
      return { ok: true, detail: `Anmeldung an ${smtp.host}:${smtp.port} erfolgreich.` };
    },
    // `message` im nodemailer-Format (from, to, cc, subject, text, html, attachments, …).
    async send(message) {
      const info = await (await transporter()).sendMail(message);
      return { messageId: (info && info.messageId) || null };
    },
  };
}

function imapOptions(imap, password) {
  // tls = implizites TLS (993), starttls = Upgrade erzwingen, none = nie upgraden (nur mit Häkchen).
  const security = imapSecurity(imap) || "tls";
  return {
    host: imap.host,
    port: imap.port,
    secure: security === "tls",
    doSTARTTLS: security === "starttls" ? true : security === "none" ? false : undefined,
    auth: { user: imap.user, pass: password || "" },
    logger: false,
    socketTimeout: 45000,
  };
}

// Eingang: für jede ungelesene Nachricht `handle(rawBuffer)` aufrufen. Liefert handle "done",
// wird die Nachricht als gelesen markiert, bei "retry" bleibt sie ungelesen (nächster Durchlauf).
// Gelöscht wird nie — das Postfach bleibt die Quelle der Wahrheit.
function pinnedImapOptions(imap, password, address) {
  const opts = imapOptions(imap, password);
  const target = pinnedTarget(imap.host, address);
  opts.host = target.host;
  if (target.servername) {
    opts.servername = target.servername;
    opts.tls = { ...(opts.tls || {}), servername: target.servername };
  }
  return opts;
}

function createImap(imap, password, deps = {}) {
  const { ImapFlow } = deps.imapflow || require("imapflow");
  const folder = imap.folder || "INBOX";
  // Je Vorgang neu auflösen, prüfen und mit der geprüften Adresse verbinden (Pinning).
  const newClient = async () => {
    const address = await assertHostAllowed(imap.host, deps.lookup, { interfaces: deps.interfaces });
    return new ImapFlow(pinnedImapOptions(imap, password, address));
  };
  return {
    async verify() {
      const client = await newClient();
      await client.connect();
      try {
        const status = await client.status(folder, { unseen: true, messages: true });
        return { ok: true, detail: `Postfach ${folder}: ${status.messages ?? "?"} Nachrichten, ${status.unseen ?? "?"} ungelesen.` };
      } finally {
        await client.logout().catch(() => {});
      }
    },
    // handle(raw|null, {size, tooLarge, key}) → "done" (\Seen setzen) | "retry" | "skip".
    // isSkipped(key): dauerhaft übersprungene („giftige") Nachrichten werden nicht erneut geladen
    // und zählen nicht gegen `limit`, damit sie neue Mails nicht verdrängen.
    async fetchUnread(handle, { maxBytes = 25 * 1024 * 1024, limit = 50, isSkipped = () => false } = {}) {
      const client = await newClient();
      const summary = { seen: 0, done: 0, retry: 0, skip: 0 };
      await client.connect();
      try {
        const lock = await client.getMailboxLock(folder);
        try {
          // UIDs zuerst per SEARCH einsammeln, dann einzeln holen: während eines fetch-Iterators
          // darf imapflow keine weiteren Befehle (Flags setzen) absetzen.
          const found = (await client.search({ seen: false }, { uid: true })) || [];
          const keyOf = (uid) => `imap:${folder}:${uid}`;
          for (const uid of found.filter((u) => !isSkipped(keyOf(u))).slice(0, limit)) {
            summary.seen += 1;
            const key = keyOf(uid);
            const head = await client.fetchOne(String(uid), { size: true }, { uid: true });
            const size = Number(head && head.size) || 0;
            let outcome;
            if (size > maxBytes) {
              outcome = await handle(null, { tooLarge: true, size, key });
            } else {
              const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
              outcome = msg && msg.source ? await handle(msg.source, { size, key }) : "done";
            }
            if (outcome === "done") {
              await client.messageFlagsAdd({ uid: String(uid) }, ["\\Seen"], { uid: true });
              summary.done += 1;
            } else if (outcome === "skip") {
              summary.skip += 1;
            } else {
              summary.retry += 1;
            }
          }
        } finally {
          lock.release();
        }
      } finally {
        await client.logout().catch(() => {});
      }
      return summary;
    },
  };
}

module.exports = {
  createSmtp, createImap, transportOptions, imapOptions, assertHostAllowed,
  pinnedTransportOptions, pinnedImapOptions, embeddedIpv4, inSubnet,
  resetStackAddresses: () => { stackIps = null; stackIpsAt = 0; },
};
