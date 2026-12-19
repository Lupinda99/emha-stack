// Webhooks (Welle 4, Paket „API und Webhooks", Migration 44).
//
// Ablauf: ein Takt (alle 5 s, server.js start()) liest neue Zeilen aus ticket_events,
// ticket_comments und ticket_alerts ab dem gemerkten Stand (webhook_cursor) — so erfasst er jeden
// Weg, auf dem sich ein Ticket ändert (Oberfläche, API, Mail, Portal, Regeln, 3CX, Alarm), ohne in
// jede Route einen Aufruf einzubauen. Je aktivem Webhook, passendem Ereignis und Ticket, das der
// BESITZER des Webhooks sehen darf (Rollenrechte, fail-closed), entsteht eine Zustellung mit
// festem Inhalt (Momentaufnahme). Zugestellt wird asynchron mit Wiederholung (Backoff, höchstens
// 7 Versuche über ~21 h); nach 3 endgültig gescheiterten Zustellungen in Folge schaltet sich der
// Webhook ab und der Besitzer bekommt eine Glockenmeldung.
//
// Sicherheit:
//   - Ziel nur https, keine Zugangsdaten in der URL, keine internen Namen/Adressen. Vor JEDEM
//     Versuch wird der Name aufgelöst und gegen lib/ssrf-guard.js geprüft; verbunden wird genau
//     mit der geprüften Adresse (DNS-Pinning über `lookup`), TLS prüft weiter den Hostnamen.
//     Weiterleitungen werden nicht verfolgt.
//   - Signatur: X-Webhook-Signature: sha256=<HMAC-SHA256(Geheimnis, "<Zeitstempel>.<Rumpf>")>,
//     Zeitstempel in X-Webhook-Timestamp (Unix-Sekunden). Das Geheimnis liegt verschlüsselt
//     (AES-256-GCM) in der Datenbank; Schlüssel NUR aus TICKETS_WEBHOOK_KEY (.env, wie der
//     Postfach-Schlüssel). Bewusst kein Ersatz aus einer Datei im Datenverzeichnis: die läge im
//     selben Backup wie die verschlüsselten Geheimnisse. Ohne Schlüssel lassen sich keine Webhooks
//     anlegen und kein Geheimnis erneuern (klare Meldung); vorhandene werden nicht zugestellt.
//   - Interne Kommentare nur, wenn der Webhook sie ausdrücklich mitschicken soll.
//
// Ereignis-Rückgrat (2026-10-01): Webhooks können zusätzlich jeden Typ des gemeinsamen Katalogs
// abonnieren (lib/stack-events.js EVENT_CATALOG — Geräte offline, Alarme, Backups, Wissen …).
// Diese Ereignisse kommen NICHT aus den eigenen Tabellen, sondern vom Kundenstamm
// (POST /api/internal/events/ingest → ingestStackEvents()). Die fünf bisherigen Namen
// (LOCAL_EVENTS) bleiben gültig und entstehen weiter aus ticket_events/ticket_comments/
// ticket_alerts; ticket.status_changed, ticket.updated und alert.created sind dabei Aliase ohne
// eigenen Katalogtyp. Ein Typ, der hier lokal entsteht (ticket.created, ticket.commented), wird aus
// dem Rückgrat NICHT zusätzlich geliefert — sonst käme er doppelt. Idempotenz je (Webhook,
// event_id) über webhook_deliveries.stack_event_id (Migration 47). Rechte: der Besitzer braucht
// das Recht `perm` des Katalogeintrags; Ticket-Typen prüft tickets je Ticket wie die Liste.
//   - Ändern und Geheimnis erneuern NUR durch den Besitzer: ein Webhook liefert mit dessen Rechten,
//     wer sonst Ziel-URL oder „interne Notizen" umstellen könnte, bekäme fremde Tickets. Andere
//     Verwalter dürfen ihn nur deaktivieren oder löschen (Verlauf in webhook_admin_log, Glocke an
//     den Besitzer). Die Ziel-URL sehen sie nur als Host mit maskiertem Pfad.
"use strict";

const crypto = require("crypto");
const https = require("https");
const net = require("net");
const SSRF = require("@emha/stack-core/ssrf-guard");
const PERMS = require("@emha/stack-core/stack-perms");
const { createDto } = require("./api-dto");
const STACK = require("@emha/stack-core/stack-events");

// Aus den eigenen Tabellen (Takt collect()). `alias`: bisheriger Name ohne eigenen Katalogtyp.
const LOCAL_EVENTS = [
  { key: "ticket.created", label: "Ticket angelegt" },
  { key: "ticket.updated", label: "Ticket geändert (Zuständigkeit, Priorität, Gruppe, Tags …)", alias: true },
  { key: "ticket.status_changed", label: "Status geändert", alias: true },
  { key: "ticket.commented", label: "Kommentar oder Antwort" },
  { key: "alert.created", label: "Alarm eingegangen (Monitoring, RMM)", alias: true },
];
const LOCAL_KEYS = LOCAL_EVENTS.map((e) => e.key);
// Alle wählbaren Ereignisse: die lokalen plus jeder Katalogtyp, der nicht schon lokal entsteht.
const STACK_EVENTS = STACK.EVENT_CATALOG.filter((e) => !LOCAL_KEYS.includes(e.type))
  .map((e) => ({ key: e.type, label: e.title, app: e.producer }));
const EVENTS = [...LOCAL_EVENTS.map((e) => ({ ...e, app: "tickets" })), ...STACK_EVENTS];
const EVENT_KEYS = EVENTS.map((e) => e.key);

// Für die Auswahl im Webhook-Dialog: nach Erzeuger gruppiert, Service Desk zuerst.
function eventGroups() {
  const order = ["tickets", ...STACK.PRODUCERS.filter((p) => p !== "tickets")];
  return order
    .map((app) => ({
      app,
      label: STACK.PRODUCER_LABELS[app] || app,
      events: EVENTS.filter((e) => e.app === app).map(({ key, label, alias }) => ({ key, label, alias: !!alias })),
    }))
    .filter((g) => g.events.length);
}
// Wartezeit nach Versuch n (1-basiert); nach dem 7. Versuch ist Schluss.
const BACKOFF_MS = [60e3, 5 * 60e3, 30 * 60e3, 2 * 3600e3, 6 * 3600e3, 12 * 3600e3];
const MAX_ATTEMPTS = BACKOFF_MS.length + 1;
const DISABLE_AFTER = 3;
const TIMEOUT_MS = 10000;
const EXPIRE_MS = 48 * 3600e3;
const KEEP_MS = 30 * 24 * 3600e3;
const LIMITS = { name: 80, url: 500 };

// --- Verschlüsselung des Signatur-Geheimnisses ------------------------------------------------------
const NO_KEY_MESSAGE = "Webhooks sind nicht eingerichtet: der Schlüssel TICKETS_WEBHOOK_KEY fehlt in der Server-Konfiguration (.env). Bitte die Administration bitten, ihn zu setzen.";
function keyMaterial() {
  return String(process.env.TICKETS_WEBHOOK_KEY || "").trim();
}
function keyReady() {
  return keyMaterial().length > 0;
}
function createSealer() {
  // Nicht zwischengespeichert: ein Wechsel der Variable wirkt nach dem Neustart ohnehin, und die
  // Ableitung ist billig.
  const k = () => {
    const material = keyMaterial();
    if (!material) throw new Error("kein-schluessel");
    return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(material), Buffer.from("tickets-webhook-v1"), Buffer.from("aes-256-gcm"), 32));
  };
  return {
    seal(plain, field) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv("aes-256-gcm", k(), iv);
      c.setAAD(Buffer.from(String(field)));
      const ct = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
      return "v1:" + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
    },
    open(enc, field) {
      if (typeof enc !== "string" || !enc.startsWith("v1:")) return null;
      try {
        const raw = Buffer.from(enc.slice(3), "base64");
        const d = crypto.createDecipheriv("aes-256-gcm", k(), raw.subarray(0, 12));
        d.setAAD(Buffer.from(String(field)));
        d.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
      } catch {
        return null;
      }
    },
  };
}

function newSecret() {
  return `whsec_${crypto.randomBytes(32).toString("base64url")}`;
}
function secretHint(s) {
  return `whsec_…${String(s).slice(-4)}`;
}
function sign(secret, timestamp, body) {
  return `sha256=${crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

// --- Prüfung der Ziel-URL (statisch; die DNS-Prüfung folgt beim Speichern und vor jedem Versuch) ---
function hostOf(u) {
  return u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}
function checkUrl(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return { error: "Ziel-URL: erforderlich." };
  if (s.length > LIMITS.url) return { error: `Ziel-URL: höchstens ${LIMITS.url} Zeichen.` };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { error: "Ziel-URL: keine gültige Adresse." };
  }
  if (u.protocol !== "https:") return { error: "Ziel-URL: nur https:// ist erlaubt." };
  if (u.username || u.password) return { error: "Ziel-URL: keine Zugangsdaten in der Adresse — nutze die Signatur zur Prüfung." };
  if (u.hash) return { error: "Ziel-URL: ohne #-Anker." };
  const host = hostOf(u);
  if (!host) return { error: "Ziel-URL: Hostname fehlt." };
  if (net.isIP(host)) {
    if (SSRF.isBlockedIp(host)) return { error: "Ziel-URL: private, lokale und interne Adressen sind nicht erlaubt." };
  } else {
    if (!host.includes(".")) return { error: "Ziel-URL: vollständigen Hostnamen angeben (z. B. hooks.example.com)." };
    if (/(^|\.)(localhost|local|internal|intranet|lan|home\.arpa|localdomain)$/.test(host)) return { error: "Ziel-URL: interne Namen sind nicht erlaubt." };
  }
  return { value: u.toString(), host };
}

function validateInput(body) {
  const b = body && typeof body === "object" ? body : {};
  const name = String(b.name == null ? "" : b.name).trim().replace(/\s+/g, " ");
  if (!name) return { error: "Name: erforderlich." };
  if (name.length > LIMITS.name) return { error: `Name: höchstens ${LIMITS.name} Zeichen.` };
  const url = checkUrl(b.url);
  if (url.error) return url;
  if (!Array.isArray(b.events) || b.events.length === 0) return { error: "Ereignisse: mindestens eines wählen." };
  const events = [];
  for (const e of b.events) {
    if (!EVENT_KEYS.includes(e)) return { error: `Ereignisse: unbekanntes Ereignis „${String(e).slice(0, 40)}“.` };
    if (!events.includes(e)) events.push(e);
  }
  return { value: { name, url: url.value, host: url.host, events, includeInternal: b.includeInternal === true, active: b.active !== false } };
}

// Standard-Zustellung: POST mit fest aufgelöster Adresse (DNS-Pinning), ohne Weiterleitungen.
function httpsTransport({ url, ip, headers, body, timeoutMs }) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch { return resolve({ error: "Ziel-URL ungültig" }); }
    const family = net.isIPv6(ip) ? 6 : 4;
    const payload = Buffer.from(body, "utf8");
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    const req = https.request({
      protocol: "https:",
      hostname: hostOf(u),
      port: u.port || 443,
      path: `${u.pathname}${u.search}`,
      method: "POST",
      agent: false,
      headers: { ...headers, "Content-Length": String(payload.length) },
      lookup: (_h, opts, cb) => (opts && opts.all ? cb(null, [{ address: ip, family }]) : cb(null, ip, family)),
      timeout: timeoutMs,
    }, (res) => {
      res.on("data", () => {});
      res.on("end", () => finish({ status: res.statusCode }));
      res.on("error", () => finish({ status: res.statusCode }));
      // Nicht auf ewig lesen: nach dem Status ist alles klar.
      setTimeout(() => { res.destroy(); finish({ status: res.statusCode }); }, 2000).unref();
    });
    req.on("timeout", () => { req.destroy(); finish({ error: "Zeitüberschreitung (10 s)" }); });
    req.on("error", (err) => finish({ error: String((err && err.code) || (err && err.message) || "Verbindungsfehler").slice(0, 120) }));
    req.end(payload);
  });
}

// Ziel-URL für Nicht-Besitzer: nur Schema und Host (mit Port), Pfad und Query maskiert.
function maskUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return "";
  }
  const rest = `${u.pathname}${u.search}`;
  return `${u.protocol}//${u.host}${rest && rest !== "/" ? "/…" : "/"}`;
}

function parseList(json) {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function createWebhooks(opts) {
  const {
    db, baseUrl, PERMISSIONS, VIS,
    scopes = VIS.fallbackScopes(db),
    permissionsFor = PERMS.permissionsFor,
    ownerActive,
    notifyOwner = () => {},
    transport = httpsTransport,
    resolveTarget = SSRF.resolveTarget,
    now = () => Date.now(),
    log = console,
  } = opts;
  const sealer = createSealer();

  // Kundenkreis des Besitzers (Spec 2026-12-07, 4.5). Jeder Webhook hat einen Besitzer (webhooks.owner
  // NOT NULL; leer = deaktiviert, ownerActive("") ist false). Uid: die heutige des Kontos aus settings
  // (dieselbe gecachte Abfrage wie „aktiv?"), damit eine Benutzerzeile mit gespeicherter Uid greift.
  // Wirft, wenn der Kreis nicht feststellbar ist (Modus on, settings weg) — die Aufrufer behandeln das
  // wie gesperrte Rechte (nichts zustellen, Stand nicht weiterschieben).
  async function ownerScope(owner) {
    let uid;
    if (scopes.mode() !== "off" && ownerActive && typeof ownerActive.check === "function") {
      const acc = await ownerActive.check(owner);
      uid = (acc && acc.uid) || undefined;
    }
    return scopes.forUser(owner, [], uid);
  }
  // Liegt der Kunde (lokale ID) im Kreis? Ereignisse ohne Kunde nur für unbeschränkte Besitzer.
  const inScope = (scope, localId) => (localId == null ? scope.all : scope.has(localId));
  // Lokaler Kunde eines Stack-Ereignisses: der des Tickets, sonst der zur zentralen Kennung;
  // 0 = zentrale Kennung hier unbekannt (fremd), null = Ereignis ohne Kunde.
  function eventCustomerId(ticketRow, local, centralId) {
    if (ticketRow) return ticketRow.customer_id;
    if (local) return local.id;
    return centralId ? 0 : null;
  }
  const dto = createDto(db, { baseUrl });
  let running = null;

  // viewer: Benutzername des Aufrufers. Nur der Besitzer bekommt die volle Ziel-URL.
  function describe(row, viewer) {
    const last = db.prepare("SELECT state, last_status, last_error, created_at, finished_at FROM webhook_deliveries WHERE webhook_id = ? AND test = 0 ORDER BY id DESC LIMIT 1").get(row.id);
    const counts = db.prepare("SELECT SUM(state = 'pending') AS pending, SUM(state = 'failed' AND created_at > ?) AS failed FROM webhook_deliveries WHERE webhook_id = ?").get(now() - 7 * 24 * 3600e3, row.id);
    const isOwner = !!viewer && viewer === row.owner;
    return {
      id: row.id,
      name: row.name,
      url: isOwner ? row.url : null,
      urlMasked: maskUrl(row.url),
      isOwner,
      host: (() => { try { return hostOf(new URL(row.url)); } catch { return ""; } })(),
      events: parseList(row.events_json),
      includeInternal: !!row.include_internal,
      active: !!row.active,
      secretHint: row.secret_hint || "",
      owner: row.owner,
      ownerName: row.owner_name || row.owner,
      demo: !!row.demo,
      failStreak: row.fail_streak,
      disabledReason: row.disabled_reason || null,
      disabledAt: row.disabled_at || null,
      lastSuccessAt: row.last_success_at || null,
      lastFailureAt: row.last_failure_at || null,
      lastDelivery: last ? { state: last.state, status: last.last_status, error: last.last_error, at: last.finished_at || last.created_at } : null,
      pending: (counts && counts.pending) || 0,
      failedLastWeek: (counts && counts.failed) || 0,
      createdAt: row.created_at,
    };
  }

  const getRow = (id) => db.prepare("SELECT * FROM webhooks WHERE id = ?").get(id);

  function list(viewer) {
    return db.prepare("SELECT * FROM webhooks ORDER BY name COLLATE NOCASE, id").all().map((r) => describe(r, viewer));
  }

  // --- Verlauf der Verwaltung (Deaktivieren/Löschen, auch durch andere als den Besitzer) ---
  const ACTION_WORDS = { deaktiviert: "deaktiviert", geloescht: "gelöscht" };
  function logAdmin(row, action, user) {
    db.prepare("INSERT INTO webhook_admin_log (webhook_id, webhook_name, action, actor, actor_name, owner, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(row.id, row.name, action, user.username, user.name || null, row.owner, now());
  }
  function adminLog(limit = 20) {
    return db.prepare("SELECT * FROM webhook_admin_log ORDER BY id DESC LIMIT ?").all(Math.min(Math.max(Number(limit) || 20, 1), 100)).map((e) => ({
      id: e.id, webhookId: e.webhook_id, webhookName: e.webhook_name, action: e.action, actionWord: ACTION_WORDS[e.action] || e.action,
      actor: e.actor, actorName: e.actor_name || e.actor, owner: e.owner, foreign: e.actor !== e.owner, at: e.created_at,
    }));
  }
  // Glocke an den Besitzer, wenn jemand anderes seinen Webhook abschaltet oder löscht.
  function tellOwner(row, user, what) {
    if (!row.owner || row.owner === user.username) return;
    try {
      notifyOwner({
        username: row.owner, webhook: { id: row.id, name: row.name },
        text: `Webhook „${row.name}“ wurde von ${user.name || user.username} ${what}.`,
        detail: what === "gelöscht" ? "Der Webhook stellt nichts mehr zu. Bei Bedarf unter Einstellungen → API & Webhooks neu anlegen." : "Zum Wiedereinschalten den Webhook unter Einstellungen → API & Webhooks bearbeiten.",
      });
    } catch (err) {
      log.error(`tickets: Glockenmeldung zum Webhook fehlgeschlagen: ${err.message}`);
    }
  }
  const NOT_OWNER = (row) => ({
    status: 403,
    error: `Nur der Besitzer (${row.owner_name || row.owner}) kann diesen Webhook ändern oder sein Geheimnis erneuern. Du kannst ihn deaktivieren oder löschen.`,
  });

  // Vor dem Speichern: löst der Name auf eine öffentliche Adresse auf?
  async function checkReachable(host) {
    try {
      await resolveTarget(host);
      return null;
    } catch (err) {
      if (err && err.code === "EBLOCKEDTARGET") return "Ziel-URL: der Name zeigt auf eine private oder interne Adresse — gesperrt.";
      return "Ziel-URL: der Hostname lässt sich nicht auflösen.";
    }
  }

  async function create(body, user) {
    if (!keyReady()) return { status: 503, error: NO_KEY_MESSAGE };
    const v = validateInput(body);
    if (v.error) return { status: 400, error: v.error };
    const bad = await checkReachable(v.value.host);
    if (bad) return { status: 400, error: bad };
    const secret = newSecret();
    const t = now();
    const id = db.transaction(() => {
      const info = db.prepare(
        `INSERT INTO webhooks (name, url, events_json, secret_enc, secret_hint, include_internal, active, owner, owner_name, created_by, created_at, updated_at)
         VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(v.value.name, v.value.url, JSON.stringify(v.value.events), secretHint(secret), v.value.includeInternal ? 1 : 0, v.value.active ? 1 : 0,
        user.username, user.name || null, user.username, t, t);
      const newId = Number(info.lastInsertRowid);
      db.prepare("UPDATE webhooks SET secret_enc = ? WHERE id = ?").run(sealer.seal(secret, `webhook:${newId}`), newId);
      return newId;
    })();
    return { id, secret };
  }

  async function update(id, body, user) {
    const row = getRow(id);
    if (!row) return { status: 404, error: "Webhook nicht gefunden" };
    if (!user || user.username !== row.owner) return NOT_OWNER(row);
    const v = validateInput(body);
    if (v.error) return { status: 400, error: v.error };
    if (v.value.url !== row.url) {
      const bad = await checkReachable(v.value.host);
      if (bad) return { status: 400, error: bad };
    }
    const reactivate = v.value.active && !row.active;
    db.prepare(
      `UPDATE webhooks SET name = ?, url = ?, events_json = ?, include_internal = ?, active = ?, updated_at = ?,
         fail_streak = CASE WHEN ? THEN 0 ELSE fail_streak END,
         disabled_reason = CASE WHEN ? THEN NULL ELSE disabled_reason END,
         disabled_at = CASE WHEN ? THEN NULL ELSE disabled_at END
       WHERE id = ?`
    ).run(v.value.name, v.value.url, JSON.stringify(v.value.events), v.value.includeInternal ? 1 : 0, v.value.active ? 1 : 0, now(),
      reactivate ? 1 : 0, reactivate ? 1 : 0, reactivate ? 1 : 0, id);
    return { ok: true };
  }

  function rotate(id, user) {
    const row = getRow(id);
    if (!row) return { status: 404, error: "Webhook nicht gefunden" };
    if (!user || user.username !== row.owner) return NOT_OWNER(row);
    if (!keyReady()) return { status: 503, error: NO_KEY_MESSAGE };
    const secret = newSecret();
    db.prepare("UPDATE webhooks SET secret_enc = ?, secret_hint = ?, updated_at = ? WHERE id = ?").run(sealer.seal(secret, `webhook:${id}`), secretHint(secret), now(), id);
    return { secret };
  }

  // Deaktivieren darf jeder Verwalter (auch fremde Webhooks); Einschalten nur der Besitzer (update).
  function deactivate(id, user) {
    const row = getRow(id);
    if (!row) return { status: 404, error: "Webhook nicht gefunden" };
    if (!row.active) return { ok: true, already: true };
    const reason = row.owner === user.username ? "Von dir deaktiviert." : `Deaktiviert von ${user.name || user.username}.`;
    db.transaction(() => {
      disable(row, reason, { notify: false });
      logAdmin(row, "deaktiviert", user);
    })();
    tellOwner(row, user, "deaktiviert");
    return { ok: true };
  }

  function remove(id, user) {
    const row = getRow(id);
    if (!row) return { status: 404, error: "Webhook nicht gefunden" };
    db.transaction(() => {
      db.prepare("DELETE FROM webhooks WHERE id = ?").run(id);
      logAdmin(row, "geloescht", user);
    })();
    tellOwner(row, user, "gelöscht");
    return { ok: true };
  }

  function deliveries(id, limit = 50) {
    if (!getRow(id)) return null;
    return db.prepare("SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ?").all(id, Math.min(Math.max(Number(limit) || 50, 1), 200)).map((d) => ({
      id: d.id, uuid: d.uuid, event: d.event, ticketId: d.ticket_id, state: d.state, attempts: d.attempts, test: !!d.test,
      lastStatus: d.last_status, lastError: d.last_error, nextAttemptAt: d.state === "pending" ? d.next_attempt_at : null,
      createdAt: d.created_at, finishedAt: d.finished_at,
    }));
  }

  function retry(deliveryId) {
    const d = db.prepare("SELECT * FROM webhook_deliveries WHERE id = ?").get(deliveryId);
    if (!d) return { status: 404, error: "Zustellung nicht gefunden" };
    if (d.test) return { status: 409, error: "Eine Testzustellung wird nicht wiederholt — nutze „Test senden“." };
    if (d.state !== "failed") return { status: 409, error: "Nur gescheiterte Zustellungen lassen sich erneut senden." };
    db.prepare("UPDATE webhook_deliveries SET state = 'pending', attempts = 0, next_attempt_at = ?, finished_at = NULL, created_at = ? WHERE id = ?").run(now(), now(), d.id);
    return { ok: true };
  }

  function disable(hook, reason, { notify = true } = {}) {
    db.prepare("UPDATE webhooks SET active = 0, disabled_reason = ?, disabled_at = ?, updated_at = ? WHERE id = ?").run(reason, now(), now(), hook.id);
    db.prepare("UPDATE webhook_deliveries SET state = 'failed', last_error = ?, finished_at = ? WHERE webhook_id = ? AND state = 'pending'").run("Webhook abgeschaltet", now(), hook.id);
    if (notify) {
      try {
        notifyOwner({ username: hook.owner, webhook: { id: hook.id, name: hook.name }, text: `Webhook „${hook.name}“ wurde abgeschaltet: ${reason}` });
      } catch (err) {
        log.error(`tickets: Glockenmeldung zum Webhook fehlgeschlagen: ${err.message}`);
      }
    }
  }

  // --- Ein Zustellversuch ---
  async function attempt(d, hook) {
    const t = now();
    const secret = keyReady() ? sealer.open(hook.secret_enc, `webhook:${hook.id}`) : null;
    let result;
    if (!keyReady()) {
      result = { error: "TICKETS_WEBHOOK_KEY fehlt in der Server-Konfiguration" };
    } else if (!secret) {
      result = { error: "Signatur-Geheimnis nicht lesbar — bitte „Geheimnis erneuern“" };
    } else {
      let target = null;
      try {
        target = new URL(hook.url);
      } catch {
        result = { error: "Ziel-URL ungültig" };
      }
      if (target) {
        const check = checkUrl(hook.url);
        if (check.error) result = { error: check.error };
        else {
          let ip = null;
          try {
            ip = await resolveTarget(check.host);
          } catch (err) {
            result = { error: err && err.code === "EBLOCKEDTARGET" ? "Ziel zeigt auf eine interne Adresse — gesperrt" : "Hostname nicht auflösbar" };
          }
          if (ip) {
            const ts = Math.floor(t / 1000);
            const headers = {
              "Content-Type": "application/json",
              "User-Agent": "ServiceDesk-Webhooks/1",
              "X-Webhook-Id": d.uuid,
              "X-Webhook-Event": d.event,
              "X-Webhook-Timestamp": String(ts),
              "X-Webhook-Signature": sign(secret, ts, d.payload_json),
            };
            try {
              result = await transport({ url: hook.url, ip, headers, body: d.payload_json, timeoutMs: TIMEOUT_MS });
            } catch (err) {
              result = { error: (err && err.message) || "Verbindungsfehler" };
            }
          }
        }
      }
    }
    const status = result && Number.isInteger(result.status) ? result.status : null;
    const ok = status != null && status >= 200 && status < 300;
    const error = ok ? null : result && result.error ? String(result.error).slice(0, 200)
      : status >= 300 && status < 400 ? `Weiterleitung (HTTP ${status}) wird nicht verfolgt` : `HTTP ${status}`;
    const attempts = d.attempts + 1;
    const final = ok || d.test || attempts >= MAX_ATTEMPTS;
    const state = ok ? "ok" : final ? "failed" : "pending";
    db.prepare("UPDATE webhook_deliveries SET attempts = ?, state = ?, last_status = ?, last_error = ?, next_attempt_at = ?, finished_at = ? WHERE id = ?")
      .run(attempts, state, status, error, final ? null : t + BACKOFF_MS[attempts - 1], final ? t : null, d.id);
    if (ok) {
      db.prepare("UPDATE webhooks SET last_success_at = ?, fail_streak = CASE WHEN ? THEN fail_streak ELSE 0 END WHERE id = ?").run(t, d.test ? 1 : 0, hook.id);
    } else {
      db.prepare("UPDATE webhooks SET last_failure_at = ? WHERE id = ?").run(t, hook.id);
      if (final && !d.test) {
        db.prepare("UPDATE webhooks SET fail_streak = fail_streak + 1 WHERE id = ?").run(hook.id);
        const fresh = getRow(hook.id);
        if (fresh && fresh.active && fresh.fail_streak >= DISABLE_AFTER) {
          disable(fresh, `${DISABLE_AFTER} Zustellungen in Folge endgültig gescheitert (zuletzt: ${error})`);
        }
      }
    }
    return { state, status, error, attempts };
  }

  function insertDelivery({ hook, event, ticketId, data, test = false, stackEventId = null }) {
    const uuid = crypto.randomUUID();
    const t = now();
    const payload = JSON.stringify({ id: uuid, event, createdAt: new Date(t).toISOString(), data });
    // OR IGNORE: dasselbe Rückgrat-Ereignis für denselben Webhook nur einmal (ux_webhook_deliveries_stack).
    const info = db.prepare(
      "INSERT OR IGNORE INTO webhook_deliveries (webhook_id, uuid, event, ticket_id, payload_json, state, attempts, next_attempt_at, test, created_at, stack_event_id) VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?)"
    ).run(hook.id, uuid, event, ticketId || null, payload, t, test ? 1 : 0, t, stackEventId);
    if (!info.changes) return null;
    return db.prepare("SELECT * FROM webhook_deliveries WHERE id = ?").get(info.lastInsertRowid);
  }

  // --- Ereignisse aus dem Rückgrat (customers → POST /api/internal/events/ingest) ---
  // Liefert { status, body }. 503, solange Besitzerrechte nicht feststellbar sind (settings weg) —
  // der Kundenstamm wiederholt dann mit Backoff, verloren geht nichts (fail-closed wie collect()).
  const customerByCentral = (centralId) => (centralId ? db.prepare("SELECT id FROM customers WHERE central_id = ?").get(String(centralId)) : null);
  async function ingestStackEvents(list) {
    if (!Array.isArray(list)) return { status: 400, body: { error: "Feld events (Liste) erforderlich" } };
    if (list.length > 100) return { status: 400, body: { error: "Höchstens 100 Ereignisse je Anfrage" } };
    const valid = [];
    const rejectedIds = [];
    for (const raw of list) {
      const v = STACK.validateEvent(raw);
      if (v.error) {
        const id = raw && typeof raw.event_id === "string" ? raw.event_id.trim() : "";
        if (id && id.length <= 64 && /^[A-Za-z0-9_.:-]+$/.test(id)) rejectedIds.push(id);
        continue;
      }
      valid.push(v.value);
    }
    // Lokal entstehende Namen nie zusätzlich aus dem Rückgrat (keine Doppel-Zustellung).
    const wanted = valid.filter((e) => !LOCAL_KEYS.includes(e.type));
    const skipped = valid.length - wanted.length;
    const hooks = db.prepare("SELECT * FROM webhooks WHERE active = 1").all()
      .map((h) => ({ hook: h, events: new Set(parseList(h.events_json)) }))
      .filter((h) => wanted.some((e) => h.events.has(e.type)));
    if (!hooks.length || !keyReady()) return { status: 200, body: { accepted: 0, skipped: skipped + wanted.length, rejectedIds } };

    const ctx = [];
    for (const h of hooks) {
      const active = ownerActive ? await ownerActive(h.hook.owner) : true;
      if (active === null) return { status: 503, body: { error: "Besitzerstatus nicht prüfbar" } };
      if (!active) continue;
      const answer = await permissionsFor(h.hook.owner);
      if (PERMS.isLocked(answer)) return { status: 503, body: { error: "Rechte nicht prüfbar" } };
      let scope;
      try {
        scope = await ownerScope(h.hook.owner);
      } catch {
        return { status: 503, body: { error: "Kundenkreis nicht prüfbar" } };
      }
      ctx.push({ ...h, perms: answer.permissions, scope });
    }
    let accepted = 0;
    db.transaction(() => {
      for (const e of wanted) {
        const entry = STACK.catalogEntry(e.type);
        // Ein Kunde im Papierkorb bekommt keine Zustellungen mehr (wie bei den Ticket-Ereignissen).
        const local = customerByCentral(e.customer_id);
        if (local && !VIS.isActiveCustomerId(db, local.id)) continue;
        const ticketRow = entry.producer === "tickets" && e.subject.type === "ticket" && /^\d+$/.test(String(e.subject.id || ""))
          ? db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?").get(Number(e.subject.id)) : null;
        // Kunde des Ereignisses (lokal); eine zentrale Kennung, die hier unbekannt ist, zählt als fremd.
        const localId = eventCustomerId(ticketRow, local, e.customer_id);
        for (const c of ctx) {
          if (!c.events.has(e.type)) continue;
          if (!inScope(c.scope, localId)) continue;
          if (entry.perm && !c.perms.has(entry.perm)) continue;
          if (entry.producer === "tickets" && (!ticketRow || !PERMISSIONS.ticketVisible({ perms: c.perms }, ticketRow, c.hook.owner))) continue;
          const data = { event: { id: e.event_id, type: e.type, title: entry.title, ts: e.ts, customerId: e.customer_id, actor: e.actor, subject: e.subject, data: e.data } };
          if (insertDelivery({ hook: c.hook, event: e.type, ticketId: ticketRow ? ticketRow.id : null, data, stackEventId: e.event_id })) accepted++;
        }
      }
    })();
    return { status: 200, body: { accepted, skipped, rejectedIds } };
  }

  // „Test senden": sofort, einmal, auch bei abgeschaltetem Webhook; zählt nicht zur Fehlerserie.
  async function testSend(id, user) {
    const hook = getRow(id);
    if (!hook) return { status: 404, error: "Webhook nicht gefunden" };
    // Eine Testzustellung geht an das Ziel des Besitzers (und trägt sein Geheimnis): nur er löst sie aus.
    if (!user || user.username !== hook.owner) return { status: 403, error: `Nur der Besitzer (${hook.owner_name || hook.owner}) kann eine Testzustellung auslösen: sie geht an sein Ziel.` };
    const d = insertDelivery({ hook, event: "ping", data: { webhook: { id: hook.id, name: hook.name }, message: "Testzustellung aus dem Service Desk" }, test: true });
    const r = await attempt(d, hook);
    return { delivery: { id: d.id, uuid: d.uuid, state: r.state, status: r.status, error: r.error } };
  }

  // --- Ereignisse einsammeln ---
  function cursor() {
    let c = db.prepare("SELECT * FROM webhook_cursor WHERE id = 1").get();
    if (!c) {
      db.prepare("INSERT OR IGNORE INTO webhook_cursor (id, event_id, comment_id, alert_id) VALUES (1, 0, 0, 0)").run();
      c = db.prepare("SELECT * FROM webhook_cursor WHERE id = 1").get();
    }
    return c;
  }

  async function collect() {
    const hooks = db.prepare("SELECT * FROM webhooks WHERE active = 1").all();
    const cur = cursor();
    if (hooks.length === 0) {
      // Nichts zu verteilen: Stand nachziehen, damit ein neuer Webhook keine Altlast bekommt.
      db.prepare(`UPDATE webhook_cursor SET event_id = (SELECT COALESCE(MAX(id), 0) FROM ticket_events),
        comment_id = (SELECT COALESCE(MAX(id), 0) FROM ticket_comments), alert_id = (SELECT COALESCE(MAX(id), 0) FROM ticket_alerts) WHERE id = 1`).run();
      return 0;
    }
    const events = db.prepare("SELECT id, ticket_id, kind, payload FROM ticket_events WHERE id > ? ORDER BY id LIMIT 500").all(cur.event_id);
    const comments = db.prepare("SELECT * FROM ticket_comments WHERE id > ? ORDER BY id LIMIT 500").all(cur.comment_id);
    const alerts = db.prepare("SELECT * FROM ticket_alerts WHERE id > ? ORDER BY id LIMIT 200").all(cur.alert_id);
    if (!events.length && !comments.length && !alerts.length) return 0;

    // Besitzer je Webhook: aktiv? Rechte? Unbekannt (settings weg) = diesen Takt auslassen, Stand
    // NICHT weiterschieben (fail-closed, ohne Ereignisse zu verlieren).
    const ctx = [];
    for (const hook of hooks) {
      const active = ownerActive ? await ownerActive(hook.owner) : true;
      if (active === null) return 0;
      if (!active) {
        disable(hook, "Der Besitzer ist deaktiviert.", { notify: false });
        continue;
      }
      const answer = await permissionsFor(hook.owner);
      if (PERMS.isLocked(answer)) return 0;
      let scope;
      try {
        scope = await ownerScope(hook.owner);
      } catch {
        return 0;
      }
      ctx.push({ hook, perms: answer.permissions, scope, events: new Set(parseList(hook.events_json)) });
    }

    const items = [];
    const created = new Set(events.filter((e) => e.kind === "created").map((e) => e.ticket_id));
    const updated = new Map();
    for (const e of events) {
      if (e.kind === "created") {
        items.push({ event: "ticket.created", ticketId: e.ticket_id });
        continue;
      }
      if (e.kind === "status") {
        let p = {};
        try { p = JSON.parse(e.payload) || {}; } catch { p = {}; }
        items.push({ event: "ticket.status_changed", ticketId: e.ticket_id, extra: { change: { from: p.from || null, to: p.to || null } } });
      }
      if (created.has(e.ticket_id)) continue;
      if (!updated.has(e.ticket_id)) updated.set(e.ticket_id, new Set());
      updated.get(e.ticket_id).add(e.kind);
    }
    for (const [ticketId, kinds] of updated) items.push({ event: "ticket.updated", ticketId, extra: { changes: [...kinds] } });
    for (const c of comments) items.push({ event: "ticket.commented", ticketId: c.ticket_id, internal: !!c.internal, extra: { comment: dto.comment(c) } });
    for (const a of alerts) {
      items.push({
        event: "alert.created", ticketId: a.ticket_id,
        extra: { alert: { id: a.id, source: a.source, severity: a.severity || null, title: a.title, reference: a.ref_label || null, state: a.state, firstAt: dto.iso(a.first_at) } },
      });
    }

    const ticketCache = new Map();
    const ticketRow = (id) => {
      if (!ticketCache.has(id)) {
        const row = db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?").get(id);
        ticketCache.set(id, row && VIS.isActiveCustomerId(db, row.customer_id) ? row : null);
      }
      return ticketCache.get(id);
    };
    let n = 0;
    db.transaction(() => {
      for (const item of items) {
        const row = ticketRow(item.ticketId);
        if (!row) continue;
        let snapshot = null;
        for (const c of ctx) {
          if (!c.events.has(item.event)) continue;
          if (item.internal && !c.hook.include_internal) continue;
          if (!c.scope.has(row.customer_id)) continue;
          if (!PERMISSIONS.ticketVisible({ perms: c.perms }, row, c.hook.owner)) continue;
          if (!snapshot) snapshot = dto.ticket(row);
          insertDelivery({ hook: c.hook, event: item.event, ticketId: row.id, data: { ticket: snapshot, ...(item.extra || {}) } });
          n++;
        }
      }
      const last = (list, fallback) => (list.length ? list[list.length - 1].id : fallback);
      db.prepare("UPDATE webhook_cursor SET event_id = ?, comment_id = ?, alert_id = ? WHERE id = 1")
        .run(last(events, cur.event_id), last(comments, cur.comment_id), last(alerts, cur.alert_id));
    })();
    return n;
  }

  // --- Fällige Zustellungen abarbeiten ---
  async function deliver({ max = 20, parallel = 5 } = {}) {
    const t = now();
    db.prepare("UPDATE webhook_deliveries SET state = 'failed', last_error = 'verfallen (älter als 48 Stunden)', finished_at = ? WHERE state = 'pending' AND test = 0 AND created_at < ?").run(t, t - EXPIRE_MS);
    const due = db.prepare(
      `SELECT d.* FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id
        WHERE d.state = 'pending' AND d.test = 0 AND w.active = 1 AND d.next_attempt_at <= ? ORDER BY d.next_attempt_at, d.id LIMIT ?`
    ).all(t, max);
    let i = 0;
    const worker = async () => {
      while (i < due.length) {
        const d = due[i++];
        const hook = getRow(d.webhook_id);
        if (!hook || !hook.active) continue;
        try {
          await attempt(d, hook);
        } catch (err) {
          log.error(`tickets: Webhook-Zustellung ${d.id} fehlgeschlagen: ${err.message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(parallel, due.length) }, worker));
    return due.length;
  }

  function prune() {
    db.prepare("DELETE FROM webhook_deliveries WHERE state <> 'pending' AND created_at < ?").run(now() - KEEP_MS);
  }

  // Ein Takt: einsammeln, zustellen. Überlappt nie mit sich selbst.
  function tick() {
    if (running) return running;
    running = (async () => {
      try {
        const collected = await collect();
        const delivered = await deliver();
        return { collected, delivered };
      } finally {
        running = null;
      }
    })();
    return running;
  }

  return { keyReady, list, get: (id, viewer) => { const r = getRow(id); return r ? describe(r, viewer) : null; }, create, update, rotate, deactivate, remove, adminLog, deliveries, retry, testSend, collect, deliver, tick, prune, sealer, ingestStackEvents };
}

module.exports = { createWebhooks, createSealer, secretHint, keyReady, NO_KEY_MESSAGE, EVENTS, EVENT_KEYS, LOCAL_EVENTS, LOCAL_KEYS, eventGroups, BACKOFF_MS, MAX_ATTEMPTS, DISABLE_AFTER, checkUrl, validateInput, sign, newSecret, httpsTransport, maskUrl };
