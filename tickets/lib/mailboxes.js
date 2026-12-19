// Eingangs-Postfächer und Routing-Regeln (Paket „Mehrere Postfächer, Routing, Zitate kürzen").
//
// Ein Postfach ist entweder `imap` (tickets ruft es selbst per IMAP ab, optional mit eigenem SMTP-
// Zugang für Antworten) oder `central` (der zentrale Konnektor in settings liefert die Mails; das
// Postfach dient dann nur als Ziel für Vorgaben, Absenderadresse und Signatur). Die alte Einrichtung
// über TICKETS_IMAP_* und über den zentralen Konnektor bleibt unverändert: ohne Postfach-Zeile
// verhält sich der Eingang wie vorher.
//
// Reine Daten- und Regelschicht, ohne Express: die Routen in server.js rufen diese Funktionen, der
// Abruf (lib/mailbox-poll.js) und handleMail() (lib/mail-inbound.js) benutzen decideRoute() und
// findByRecipients(). Zugangsdaten gehen nie in eine Antwort an den Browser (public()).
const secrets = require("./mailbox-secrets");
const ssrf = require("@emha/stack-core/ssrf-guard");

const PRIORITIES = ["niedrig", "normal", "hoch", "kritisch"];
const RULE_KINDS = { sender_domain: "Absender-Domain", subject_contains: "Betreff enthält" };
const LIMITS = { name: 80, address: 254, host: 253, folder: 120, user: 254, signature: 1000, ruleValue: 120, rules: 200, mailboxes: 25 };
const CHECK_TIMEOUT_MS = 20000;

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/i;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

function isEmail(v) {
  return typeof v === "string" && v.length <= LIMITS.address && EMAIL_RE.test(v);
}

// Server, gegen die tickets sich verbinden soll: ein Rechnername mit Punkt oder eine IPv4-Adresse,
// aber nie der eigene Rechner, ein Link-Local-Bereich oder ein Docker-Dienstname ohne Punkt
// (postgresql, customers …) — die Verwaltung soll den Dienst nicht als Sprungbrett ins Netz
// benutzen können.
function hostError(host) {
  const h = String(host || "").trim().toLowerCase();
  if (!h) return "Server: erforderlich.";
  if (h.length > LIMITS.host) return "Server: zu lang.";
  if (/^[\d.]+$/.test(h)) {
    // Nur eine ordentliche IPv4-Adresse; 0177.0.0.01, 2130706433 und Ähnliches werden nicht akzeptiert.
    const p = h.split(".");
    if (p.length !== 4 || !p.every((x) => /^(0|[1-9]\d{0,2})$/.test(x) && Number(x) <= 255)) return "Server: keine gültige Adresse.";
    return ssrf.isBlockedIp(h) ? "Server: diese Adresse ist nicht erlaubt." : "";
  }
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".internal") || h.endsWith(".local")) return "Server: diese Adresse ist nicht erlaubt.";
  if (!HOST_RE.test(h)) return "Server: ein Rechnername wie imap.beispiel.de erwartet.";
  return "";
}

function line(v, max) {
  return String(v == null ? "" : v).replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

function portOf(v, fallback) {
  if (v == null || v === "") return fallback;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

function bool(v, fallback) {
  if (v === undefined || v === null) return fallback;
  if (typeof v === "boolean") return v;
  return /^(1|true|yes|on)$/i.test(String(v));
}

// --- Postfächer ----------------------------------------------------------------------------------

function rowToPublic(db, row) {
  const count = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND mailbox_id = ?").get(row.id).n;
  const team = row.team_id ? db.prepare("SELECT name FROM teams WHERE id = ?").get(row.team_id) : null;
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    kind: row.kind,
    active: !!row.active,
    demo: !!row.demo,
    imap: row.kind === "imap"
      ? { host: row.imap_host || "", port: row.imap_port || 993, secure: !!row.imap_secure, user: row.imap_user || "", folder: row.imap_folder || "INBOX", passwordSet: !!secrets.open(row.imap_pass_enc, "imap") }
      : null,
    smtp: row.smtp_host
      ? { host: row.smtp_host, port: row.smtp_port || 587, user: row.smtp_user || "", passwordSet: !!secrets.open(row.smtp_pass_enc, "smtp") }
      : null,
    teamId: row.team_id || null,
    teamName: team ? team.name : null,
    defaultCategory: row.default_category || null,
    defaultPriority: row.default_priority || null,
    signature: row.signature || "",
    lastCheck: row.last_check_at ? { at: row.last_check_at, ok: !!row.last_check_ok, text: row.last_check_text || "" } : null,
    lastPoll: row.last_poll_at ? { at: row.last_poll_at, ok: !!row.last_poll_ok, text: row.last_poll_text || "" } : null,
    ticketCount: count,
  };
}

function list(db) {
  return db.prepare("SELECT * FROM mailboxes ORDER BY sort_order ASC, id ASC").all();
}

function get(db, id) {
  return db.prepare("SELECT * FROM mailboxes WHERE id = ?").get(id) || null;
}

function categoryExists(db, name) {
  return !!db.prepare("SELECT 1 FROM categories WHERE name = ? AND active = 1").get(name);
}

function teamExists(db, id) {
  return !!db.prepare("SELECT 1 FROM teams WHERE id = ? AND active = 1").get(id);
}

// Prüft die Eingabe des Formulars. `existing` (Zeile) erlaubt, das Passwort leer zu lassen
// (= unverändert). Liefert { value } mit fertigen Spaltenwerten oder { error }.
function validateMailbox(db, body, existing = null) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!b) return { error: "Eingabe erwartet." };
  const name = line(b.name, LIMITS.name);
  if (!name) return { error: "Name: erforderlich." };
  const address = line(b.address, LIMITS.address).toLowerCase();
  if (!isEmail(address)) return { error: "Postfach-Adresse: eine gültige E-Mail-Adresse erwartet." };
  const dup = db.prepare("SELECT id FROM mailboxes WHERE lower(address) = ?").get(address);
  if (dup && (!existing || dup.id !== existing.id)) return { error: "Diese Adresse hat schon ein Postfach." };
  const kind = b.kind === "central" ? "central" : "imap";
  if (existing && existing.kind !== kind) return { error: "Die Art eines Postfachs lässt sich nicht ändern — bitte ein neues anlegen." };
  if (kind === "central") {
    const other = db.prepare("SELECT id FROM mailboxes WHERE kind = 'central'").get();
    if (other && (!existing || other.id !== existing.id)) return { error: "Es gibt schon ein Postfach für den zentralen Konnektor." };
  }
  const value = {
    name, address, kind, imap_host: null, imap_port: null, imap_secure: 1, imap_user: null, imap_folder: null, imap_pass_enc: null,
    smtp_host: null, smtp_port: null, smtp_secure: 0, smtp_user: null, smtp_pass_enc: null,
    team_id: null, default_category: null, default_priority: null, signature: "", active: bool(b.active, true) ? 1 : 0,
  };
  // Zugangsdaten ohne Schlüssel gar nicht erst annehmen: ein Passwort im Klartext wird nie abgelegt.
  const wantsSecret = (b.imap && b.imap.password) || (b.smtp && b.smtp.password);
  if (wantsSecret && !secrets.ready()) return { error: "Schlüssel fehlt: Passwörter lassen sich nicht sicher speichern. Bitte den Administrator, TICKETS_MAILBOX_KEY im Dienst zu setzen." };

  if (kind === "imap") {
    const i = b.imap && typeof b.imap === "object" ? b.imap : {};
    const host = line(i.host, LIMITS.host).toLowerCase();
    const he = hostError(host);
    if (he) return { error: he };
    const port = portOf(i.port, 993);
    if (port == null) return { error: "Port: eine Zahl von 1 bis 65535 erwartet." };
    const user = line(i.user, LIMITS.user);
    if (!user) return { error: "Benutzername: erforderlich." };
    const folder = line(i.folder, LIMITS.folder) || "INBOX";
    value.imap_host = host;
    value.imap_port = port;
    value.imap_secure = bool(i.secure, port === 993) ? 1 : 0;
    value.imap_user = user;
    value.imap_folder = folder;
    const pw = typeof i.password === "string" ? i.password : "";
    if (pw) value.imap_pass_enc = secrets.seal(pw, "imap");
    else if (existing && existing.imap_pass_enc) {
      // Das gespeicherte Passwort darf nur zum unveränderten Ziel: sonst könnte man es an einen
      // fremden Server schicken lassen.
      if (existing.imap_host !== host || (existing.imap_port || 993) !== port || (existing.imap_user || "") !== user) {
        return { error: "Passwort: bitte neu eingeben — Server, Port oder Benutzername wurden geändert." };
      }
      value.imap_pass_enc = existing.imap_pass_enc;
    } else return { error: "Passwort: erforderlich." };
  }

  const s = b.smtp && typeof b.smtp === "object" ? b.smtp : null;
  if (s && line(s.host, LIMITS.host)) {
    const host = line(s.host, LIMITS.host).toLowerCase();
    const he = hostError(host);
    if (he) return { error: he.replace("Server:", "Versandserver:") };
    const port = portOf(s.port, 587);
    if (port == null) return { error: "Versand-Port: eine Zahl von 1 bis 65535 erwartet." };
    value.smtp_host = host;
    value.smtp_port = port;
    value.smtp_secure = port === 465 ? 1 : 0;
    value.smtp_user = line(s.user, LIMITS.user) || null;
    const pw = typeof s.password === "string" ? s.password : "";
    if (pw) value.smtp_pass_enc = secrets.seal(pw, "smtp");
    else if (existing && existing.smtp_pass_enc) {
      if (existing.smtp_host !== host || (existing.smtp_port || 587) !== port || (existing.smtp_user || null) !== value.smtp_user) {
        return { error: "Versand-Passwort: bitte neu eingeben — Versandserver, Port oder Benutzername wurden geändert." };
      }
      value.smtp_pass_enc = existing.smtp_pass_enc;
    }
    if (value.smtp_user && !value.smtp_pass_enc) return { error: "Versand-Passwort: erforderlich, wenn ein Versand-Benutzer angegeben ist." };
  }

  if (b.teamId != null && b.teamId !== "") {
    const teamId = Number(b.teamId);
    if (!Number.isInteger(teamId) || !teamExists(db, teamId)) return { error: "Gruppe: nicht gefunden oder nicht aktiv." };
    value.team_id = teamId;
  }
  if (b.defaultCategory) {
    const cat = line(b.defaultCategory, 80);
    if (!categoryExists(db, cat)) return { error: "Kategorie: nicht gefunden oder nicht aktiv." };
    value.default_category = cat;
  }
  if (b.defaultPriority) {
    if (!PRIORITIES.includes(b.defaultPriority)) return { error: "Priorität: ungültig." };
    value.default_priority = b.defaultPriority;
  }
  value.signature = String(b.signature == null ? "" : b.signature).replace(/\r\n?/g, "\n").trim().slice(0, LIMITS.signature);
  return { value };
}

function create(db, value, now = Date.now()) {
  if (db.prepare("SELECT COUNT(*) AS n FROM mailboxes").get().n >= LIMITS.mailboxes) return { error: `Höchstens ${LIMITS.mailboxes} Postfächer.` };
  const max = db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM mailboxes").get().m;
  const info = db.prepare(
    `INSERT INTO mailboxes (name, address, kind, imap_host, imap_port, imap_secure, imap_user, imap_pass_enc, imap_folder,
       smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass_enc, team_id, default_category, default_priority, signature, active, sort_order, created_at, updated_at)
     VALUES (@name, @address, @kind, @imap_host, @imap_port, @imap_secure, @imap_user, @imap_pass_enc, @imap_folder,
       @smtp_host, @smtp_port, @smtp_secure, @smtp_user, @smtp_pass_enc, @team_id, @default_category, @default_priority, @signature, @active, @sort, @now, @now)`
  ).run({ ...value, sort: max + 10, now });
  return { id: info.lastInsertRowid };
}

function update(db, id, value, now = Date.now()) {
  db.prepare(
    `UPDATE mailboxes SET name=@name, address=@address, imap_host=@imap_host, imap_port=@imap_port, imap_secure=@imap_secure, imap_user=@imap_user,
       imap_pass_enc=@imap_pass_enc, imap_folder=@imap_folder, smtp_host=@smtp_host, smtp_port=@smtp_port, smtp_secure=@smtp_secure, smtp_user=@smtp_user,
       smtp_pass_enc=@smtp_pass_enc, team_id=@team_id, default_category=@default_category, default_priority=@default_priority, signature=@signature,
       active=@active, updated_at=@now WHERE id=@id`
  ).run({ ...value, id, now });
}

function remove(db, id) {
  const used = db.prepare("SELECT COUNT(*) AS n FROM tickets WHERE deleted_at IS NULL AND mailbox_id = ?").get(id).n;
  if (used > 0) return { error: `${used} Ticket(s) sind über dieses Postfach eingegangen — bitte deaktivieren statt löschen.`, used };
  db.prepare("DELETE FROM mailboxes WHERE id = ?").run(id);
  return { ok: true };
}

// --- Zuordnung eingehender Mails -----------------------------------------------------------------

// Alle Adressen, die das Haus selbst benutzt: nie beantworten, nie als Ticket annehmen.
function ownAddresses(db) {
  const out = new Set();
  for (const r of db.prepare("SELECT address, imap_user, smtp_user FROM mailboxes").all()) {
    for (const v of [r.address, r.imap_user, r.smtp_user]) if (isEmail(String(v || "").toLowerCase())) out.add(String(v).toLowerCase());
  }
  return out;
}

// Postfach anhand der Empfängeradressen (An/Cc/Delivered-To) der Mail. Nur aktive Postfächer; bei
// mehreren Treffern gewinnt das mit der niedrigsten Reihenfolge.
function findByRecipients(db, addresses) {
  const wanted = new Set((addresses || []).map((a) => String(a || "").toLowerCase()).filter(Boolean));
  if (!wanted.size) return null;
  for (const row of list(db)) {
    if (row.active && wanted.has(String(row.address).toLowerCase())) return row;
  }
  return null;
}

// --- Regeln --------------------------------------------------------------------------------------

function normalizeDomain(raw) {
  return String(raw || "").trim().toLowerCase().replace(/^@/, "").replace(/^\*\./, "");
}

function ruleToPublic(db, row) {
  const customer = row.customer_id ? db.prepare("SELECT name FROM customers WHERE id = ?").get(row.customer_id) : null;
  const team = row.team_id ? db.prepare("SELECT name FROM teams WHERE id = ?").get(row.team_id) : null;
  const mailbox = row.mailbox_id ? get(db, row.mailbox_id) : null;
  return {
    id: row.id, name: row.name, kind: row.kind, kindLabel: RULE_KINDS[row.kind] || row.kind, value: row.match_value,
    mailboxId: row.mailbox_id || null, mailboxName: mailbox ? mailbox.name : null,
    customerId: row.customer_id || null, customerName: customer ? customer.name : null,
    teamId: row.team_id || null, teamName: team ? team.name : null,
    category: row.category || null, priority: row.priority || null, active: !!row.active, sortOrder: row.sort_order,
  };
}

function listRules(db) {
  return db.prepare("SELECT * FROM mail_rules ORDER BY sort_order ASC, id ASC").all();
}

function validateRule(db, body) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!b) return { error: "Eingabe erwartet." };
  const name = line(b.name, LIMITS.name);
  if (!name) return { error: "Name: erforderlich." };
  if (!RULE_KINDS[b.kind]) return { error: "Bedingung: „Absender-Domain“ oder „Betreff enthält“ erwartet." };
  let match = line(b.value, LIMITS.ruleValue);
  if (b.kind === "sender_domain") {
    match = normalizeDomain(match);
    if (!HOST_RE.test(match)) return { error: "Domain: etwas wie firma.de erwartet (ohne @)." };
  } else {
    match = match.toLowerCase();
    if (match.length < 2) return { error: "Betreff enthält: mindestens 2 Zeichen." };
  }
  const value = { name, kind: b.kind, match_value: match, mailbox_id: null, customer_id: null, team_id: null, category: null, priority: null, active: bool(b.active, true) ? 1 : 0 };
  if (b.mailboxId != null && b.mailboxId !== "") {
    const id = Number(b.mailboxId);
    if (!Number.isInteger(id) || !get(db, id)) return { error: "Postfach: nicht gefunden." };
    value.mailbox_id = id;
  }
  if (b.customerId != null && b.customerId !== "") {
    const id = Number(b.customerId);
    const row = Number.isInteger(id) ? db.prepare("SELECT id, active FROM customers WHERE id = ?").get(id) : null;
    if (!row || row.active === 0) return { error: "Kunde: nicht gefunden oder im Papierkorb." };
    if (b.kind !== "sender_domain") return { error: "Einen Kunden zuordnen kann nur eine Regel mit „Absender-Domain“." };
    value.customer_id = id;
  }
  if (b.teamId != null && b.teamId !== "") {
    const id = Number(b.teamId);
    if (!Number.isInteger(id) || !teamExists(db, id)) return { error: "Gruppe: nicht gefunden oder nicht aktiv." };
    value.team_id = id;
  }
  if (b.category) {
    const cat = line(b.category, 80);
    if (!categoryExists(db, cat)) return { error: "Kategorie: nicht gefunden oder nicht aktiv." };
    value.category = cat;
  }
  if (b.priority) {
    if (!PRIORITIES.includes(b.priority)) return { error: "Priorität: ungültig." };
    value.priority = b.priority;
  }
  if (!value.customer_id && !value.team_id && !value.category && !value.priority) {
    return { error: "Die Regel bewirkt nichts: bitte Kunde, Gruppe, Kategorie oder Priorität wählen." };
  }
  return { value };
}

function createRule(db, value, now = Date.now()) {
  if (db.prepare("SELECT COUNT(*) AS n FROM mail_rules").get().n >= LIMITS.rules) return { error: `Höchstens ${LIMITS.rules} Regeln.` };
  const max = db.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM mail_rules").get().m;
  const info = db.prepare(
    `INSERT INTO mail_rules (sort_order, name, kind, match_value, mailbox_id, customer_id, team_id, category, priority, active, created_at, updated_at)
     VALUES (@sort, @name, @kind, @match_value, @mailbox_id, @customer_id, @team_id, @category, @priority, @active, @now, @now)`
  ).run({ ...value, sort: max + 10, now });
  return { id: info.lastInsertRowid };
}

function updateRule(db, id, value, now = Date.now()) {
  db.prepare(
    `UPDATE mail_rules SET name=@name, kind=@kind, match_value=@match_value, mailbox_id=@mailbox_id, customer_id=@customer_id, team_id=@team_id,
       category=@category, priority=@priority, active=@active, updated_at=@now WHERE id=@id`
  ).run({ ...value, id, now });
}

// Neue Reihenfolge aus einer Liste von Regel-IDs. Muss genau die vorhandenen Regeln enthalten,
// sonst wird nichts geändert (ein halbes Umsortieren würde die Rangfolge verfälschen).
function reorderRules(db, ids) {
  const current = listRules(db).map((r) => r.id);
  if (!Array.isArray(ids) || ids.length !== current.length || new Set(ids.map(Number)).size !== current.length || !ids.every((i) => current.includes(Number(i)))) {
    return { error: "Die Liste passt nicht zu den vorhandenen Regeln — bitte die Seite neu laden." };
  }
  const set = db.prepare("UPDATE mail_rules SET sort_order = ? WHERE id = ?");
  db.transaction(() => ids.forEach((id, i) => set.run((i + 1) * 10, Number(id))))();
  return { ok: true };
}

function moveRule(db, id, direction) {
  const ids = listRules(db).map((r) => r.id);
  const at = ids.indexOf(id);
  if (at < 0) return { error: "Regel nicht gefunden." };
  const to = direction === "up" ? at - 1 : at + 1;
  if (to < 0 || to >= ids.length) return { ok: true };
  [ids[at], ids[to]] = [ids[to], ids[at]];
  return reorderRules(db, ids);
}

// Die erste passende Regel entscheidet (Reihenfolge = sort_order). Fehlt ein Feld in der Regel,
// gilt die Vorgabe des Postfachs, danach die bisherige (Störung, normal, ohne Gruppe).
// Reine Funktion: `rules` sind Zeilen aus listRules(), `mailbox` eine Postfach-Zeile oder null.
function decideRoute(rules, mailbox, { from, subject }) {
  const addr = String(from || "").toLowerCase();
  const domain = addr.split("@")[1] || "";
  const subj = String(subject || "").toLowerCase();
  let hit = null;
  for (const r of rules || []) {
    if (!r.active) continue;
    if (r.mailbox_id && (!mailbox || r.mailbox_id !== mailbox.id)) continue;
    if (r.kind === "sender_domain") {
      const d = normalizeDomain(r.match_value);
      if (domain && (domain === d || domain.endsWith(`.${d}`))) { hit = r; break; }
    } else if (r.kind === "subject_contains") {
      if (subj && subj.includes(String(r.match_value).toLowerCase())) { hit = r; break; }
    }
  }
  const pick = (ruleVal, boxVal) => (ruleVal != null && ruleVal !== "" ? ruleVal : boxVal != null && boxVal !== "" ? boxVal : null);
  return {
    ruleId: hit ? hit.id : null,
    ruleName: hit ? hit.name : null,
    mailboxId: mailbox ? mailbox.id : null,
    customerId: hit && hit.customer_id ? hit.customer_id : null,
    teamId: pick(hit && hit.team_id, mailbox && mailbox.team_id),
    category: pick(hit && hit.category, mailbox && mailbox.default_category),
    priority: pick(hit && hit.priority, mailbox && mailbox.default_priority),
    // Woher jede Vorgabe stammt — für den Hinweis im Verlauf und den Regeltest.
    fromRule: !!hit,
  };
}

// --- Verbindungen --------------------------------------------------------------------------------

function imapConfigFor(row) {
  if (!row || row.kind !== "imap") return null;
  return {
    host: row.imap_host,
    port: row.imap_port || 993,
    secure: !!row.imap_secure,
    auth: { user: row.imap_user || "", pass: secrets.open(row.imap_pass_enc, "imap") || "" },
    folder: row.imap_folder || "INBOX",
  };
}

// Versandweg dieses Postfachs oder null (dann gilt der allgemeine Weg). `from` trägt den Namen des
// Postfachs, damit der Empfänger „Support Beispiel IT" statt nur die Adresse sieht.
function outboundFor(row) {
  if (!row || !row.active) return null;
  const out = { id: row.id, address: row.address, name: row.name, signature: row.signature || "", smtp: null };
  if (row.smtp_host) {
    const pass = secrets.open(row.smtp_pass_enc, "smtp");
    if (row.smtp_user && !pass) return out; // Passwort nicht lesbar: nicht über dieses Postfach senden
    out.smtp = {
      host: row.smtp_host,
      port: row.smtp_port || 587,
      secure: !!row.smtp_secure,
      auth: row.smtp_user ? { user: row.smtp_user, pass } : undefined,
      connectionTimeout: 20000,
      greetingTimeout: 20000,
      socketTimeout: 30000,
    };
  }
  return out;
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`${label}: keine Antwort nach ${Math.round(ms / 1000)} s`), { code: "ETIMEDOUT" })), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// Fehler des IMAP-/SMTP-Clients als kurzer deutscher Satz — bewusst grob: nur „Anmeldung", „Ordner"
// (beides setzt eine erfolgreiche Verbindung voraus) und ein einziger Satz für alles andere. Wer die
// Prüfung benutzt, soll aus den Antworten keine Port- oder Netz-Landkarte ablesen können (Adresse
// gesperrt, nicht auflösbar, verweigert, Zeitüberschreitung sehen von außen gleich aus). Passwörter
// kommen nie darin vor.
const GENERIC_FAILURE = "Verbindung fehlgeschlagen: Server nicht erreichbar oder abgelehnt (Adresse, Port und Verschlüsselung prüfen).";
function explainError(err, { folder, secretsToHide = [] } = {}) {
  const msg = String((err && (err.responseText || err.message)) || err || "");
  let text;
  if (err && (err.authenticationFailed || (err.responseStatus === "NO" && /auth|login|credential/i.test(msg))) || /auth(entication)? fail|invalid credentials|login fail|AUTHENTICATIONFAILED|535/i.test(msg)) {
    text = "Anmeldung abgelehnt: Benutzername oder Passwort stimmt nicht.";
  } else if (err && (err.serverResponseCode === "NONEXISTENT" || /nonexist|unknown folder|no such (mailbox|folder)/i.test(msg))) {
    text = `Ordner „${folder || "INBOX"}“ nicht gefunden.`;
  } else {
    text = GENERIC_FAILURE;
  }
  for (const x of secretsToHide) if (x && x.length >= 3) text = text.split(x).join("***");
  return text;
}

// Verbindungsziel festnageln (Schutz vor Umleitung auf interne Adressen und DNS-Rebinding): der Name
// wird aufgelöst, jede private/lokale/reservierte Adresse (IPv4 und IPv6, auch eingebettet) sperrt,
// und der Client verbindet sich mit genau der geprüften IP; der Name bleibt nur als TLS-Servername.
// Wirft bei gesperrtem oder nicht auflösbarem Ziel.
async function pinImapConfig(cfg) {
  const ip = await ssrf.resolveTarget(cfg.host);
  return { ...cfg, host: ip, tls: { servername: cfg.host } };
}
async function pinSmtpConfig(smtp) {
  const ip = await ssrf.resolveTarget(smtp.host);
  return { ...smtp, host: ip, tls: { servername: smtp.host } };
}

// „Verbindung prüfen": Abruf (IMAP) und, falls eingerichtet, Versand (SMTP). Liefert immer ein
// Ergebnis in Worten, wirft nie. `row` ist eine (auch nur zum Test zusammengesetzte) Postfach-Zeile.
// deps: { imapflow, transportFactory, centralStatus() }
async function checkConnection(row, deps = {}) {
  const parts = [];
  if (row.kind === "central") {
    let st;
    try {
      st = deps.centralStatus ? await deps.centralStatus() : { configured: false, inbound: false };
    } catch {
      st = { configured: false, inbound: false };
    }
    parts.push({
      part: "Zentraler Konnektor",
      ok: !!(st.configured && st.inbound),
      text: !st.configured
        ? "Der zentrale Konnektor in den Einstellungen ist nicht eingerichtet."
        : st.inbound
          ? `Eingerichtet, Eingang aktiv${st.from ? ` (Absender ${st.from})` : ""}.`
          : "Eingerichtet, aber der Eingang ist dort nicht eingeschaltet (Schalter „Eingehende Mails als Tickets übernehmen“).",
    });
  } else {
    const cfg = imapConfigFor(row);
    if (!cfg || !cfg.host) parts.push({ part: "Abruf (IMAP)", ok: false, text: "Kein Server eingetragen." });
    else if (!cfg.auth.user) parts.push({ part: "Abruf (IMAP)", ok: false, text: "Kein Benutzername eingetragen." });
    else if (!cfg.auth.pass) parts.push({ part: "Abruf (IMAP)", ok: false, text: "Passwort fehlt oder ist nicht lesbar — bitte neu eingeben." });
    else parts.push(await checkImap(cfg, deps));
  }
  if (row.smtp_host) {
    const out = outboundFor({ ...row, active: 1 });
    if (row.smtp_user && !(out && out.smtp)) parts.push({ part: "Versand (SMTP)", ok: false, text: "Versand-Passwort fehlt oder ist nicht lesbar — bitte neu eingeben." });
    else parts.push(await checkSmtp(out.smtp, deps));
  }
  const ok = parts.length > 0 && parts.every((p) => p.ok);
  return { ok, summary: ok ? "Verbindung in Ordnung" : "Verbindung fehlgeschlagen", parts };
}

async function checkImap(cfg, deps) {
  const part = { part: "Abruf (IMAP)", ok: false, text: "" };
  let client;
  try {
    const { ImapFlow } = deps.imapflow || require("imapflow");
    const pinned = await pinImapConfig(cfg);
    client = new ImapFlow({ host: pinned.host, port: pinned.port, secure: pinned.secure, tls: pinned.tls, auth: pinned.auth, logger: false, socketTimeout: 15000 });
    client.on && client.on("error", () => {});
    await withTimeout(client.connect(), CHECK_TIMEOUT_MS, "Anmeldung");
    const lock = await withTimeout(client.getMailboxLock(cfg.folder), CHECK_TIMEOUT_MS, "Ordner öffnen");
    let unseen = 0;
    try {
      const found = await withTimeout(client.search({ seen: false }), CHECK_TIMEOUT_MS, "Suche");
      unseen = Array.isArray(found) ? found.length : 0;
    } finally {
      lock.release();
    }
    part.ok = true;
    part.text = `Anmeldung und Ordner „${cfg.folder}“ in Ordnung, ${unseen} ungelesene Nachricht${unseen === 1 ? "" : "en"}.`;
  } catch (err) {
    part.text = explainError(err, { folder: cfg.folder, secretsToHide: [cfg.auth && cfg.auth.pass] });
  } finally {
    if (client && typeof client.logout === "function") await Promise.resolve(client.logout()).catch(() => {});
  }
  return part;
}

async function checkSmtp(smtp, deps) {
  const part = { part: "Versand (SMTP)", ok: false, text: "" };
  try {
    const factory = deps.transportFactory || ((cfg) => require("nodemailer").createTransport(cfg));
    const transport = factory(await pinSmtpConfig(smtp));
    await withTimeout(Promise.resolve(transport.verify()), CHECK_TIMEOUT_MS, "Versand");
    part.ok = true;
    part.text = "Anmeldung am Versandserver in Ordnung.";
  } catch (err) {
    part.text = explainError(err, { secretsToHide: [smtp.auth && smtp.auth.pass] });
  }
  return part;
}

function recordCheck(db, id, result, now = Date.now()) {
  const text = result.parts.map((p) => `${p.part}: ${p.text}`).join(" ").slice(0, 500);
  db.prepare("UPDATE mailboxes SET last_check_at = ?, last_check_ok = ?, last_check_text = ? WHERE id = ?").run(now, result.ok ? 1 : 0, text, id);
}

function recordPoll(db, id, ok, text, now = Date.now()) {
  db.prepare("UPDATE mailboxes SET last_poll_at = ?, last_poll_ok = ?, last_poll_text = ? WHERE id = ?").run(now, ok ? 1 : 0, String(text || "").slice(0, 300), id);
}

module.exports = {
  PRIORITIES, RULE_KINDS, LIMITS, isEmail, hostError, list, get, rowToPublic, validateMailbox, create, update, remove,
  ownAddresses, findByRecipients, listRules, ruleToPublic, validateRule, createRule, updateRule, reorderRules, moveRule, decideRoute,
  imapConfigFor, outboundFor, explainError, pinImapConfig, pinSmtpConfig, checkConnection, recordCheck, recordPoll, normalizeDomain,
};
