// Chat-Kanäle (P14): Teams, Slack, Mattermost oder ein generischer JSON-Empfänger als dritter Kanal der
// Benachrichtigungen (neben Mail und Glocke). Dieses Modul hält die Ablage (Tabelle chat_channels,
// Adresse AES-256-GCM-verschlüsselt über lib/secrets.js), prüft Eingaben und stellt Meldungen zu.
//
// Zustellung (dispatch): /api/internal/notify ruft sie nach dem Mailweg und dem Posteingang auf, im
// Hintergrund. Je Meldung gehen die AKTIVEN Kanäle zum Zug, die das Ereignis gewählt haben und deren
// Kundenfilter passt (serverseitig, fail-closed: mit Filter kommen nur Ereignisse, die einen dieser
// Kunden nennen — ohne Kundenbezug bleibt ein gefilterter Kanal stumm). Den bestehenden
// 1-Stunden-Dedupe (notify_dedupe) gilt je Kanal: der Schlüssel enthält die Kanal-ID.
//
// Robustheit: ein vorübergehender Fehler (5xx, 408/425/429, Netz, Zeit) wird nach 30 s, 2 min und
// 10 min wiederholt (im Speicher: ein Neustart des Dienstes verwirft offene Wiederholungen); ein
// dauerhafter (4xx, gesperrtes Ziel, Weiterleitung) nicht. Gilt eine Zustellung als endgültig
// gescheitert, zählt fail_count; ab 3 in Folge wird der Kanal abgeschaltet (active = 0), last_error
// gesetzt und onDisabled gerufen (Meldung an die Administratoren). Ein Erfolg setzt die Serie zurück.
// Die Adresse steht nie in einer Fehlermeldung — nur der Host.
"use strict";
const crypto = require("crypto");
const secrets = require("./secrets");
const { EVENTS, APP_LABELS, getEvent } = require("./events");
const F = require("./chat-format");
const S = require("./chat-send");
const { brandInfo } = require("./company");
const { settingsUrl } = require("./notify");

// Kanäle des ganzen Stacks (Welle 2 der Vereinfachung 2026-11-18): status-Alarme und RMM-Regeln wählen
// nur noch hier angelegte Kanäle. `target` sagt, was im Adressfeld steht (verschlüsselt wie bisher).
const KINDS = {
  teams: { label: "Microsoft Teams", target: "url" },
  slack: { label: "Slack", target: "url" },
  mattermost: { label: "Mattermost", target: "url" },
  discord: { label: "Discord", target: "url" },
  ntfy: { label: "ntfy (Push aufs Handy)", target: "url" },
  generic: { label: "Generisch (JSON)", target: "url" },
  email: { label: "E-Mail", target: "email" },
};
const EMAIL_MAX = 10;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
// „a@x.de, b@y.de“ → Liste oder { error }.
function parseRecipients(raw) {
  const list = String(raw == null ? "" : raw).split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (!list.length) return { error: "Bitte mindestens eine E-Mail-Adresse angeben." };
  if (list.length > EMAIL_MAX) return { error: `Höchstens ${EMAIL_MAX} Empfänger.` };
  const bad = list.find((a) => a.length > 254 || !EMAIL_RE.test(a));
  if (bad) return { error: `Keine gültige E-Mail-Adresse: ${bad.slice(0, 60)}` };
  return { value: [...new Set(list)] };
}
function targetHint(kind, target) {
  if (kind === "email") {
    const list = String(target || "").split(",").filter(Boolean);
    const domain = list[0] ? list[0].split("@")[1] || "" : "";
    return `${list.length} Empfänger${domain ? ` @${domain}` : ""}`;
  }
  return S.hostHint(target);
}
const BACKOFF_MS = Object.freeze([30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000]);
const DISABLE_AFTER = 3;
const DEDUPE_MS = 60 * 60 * 1000;
const NAME_MAX = 80;
const CUSTOMERS_MAX = 50;
// Vorgabe für neue Kanäle: nur diese drei sind vorausgewählt.
const CHAT_DEFAULT_ON = Object.freeze(["status.outage", "tickets.sla_breached", "doku.rmm_alert"]);

const AAD_PREFIX = "chat_channels.url:";
const aadOf = (id) => `${AAD_PREFIX}${id}`;
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

// Ablage für Inventur, Selbsttest und Umschlüsselung (lib/secrets.js).
secrets.registerStore("chat", {
  label: "Chat-Kanäle (Webhook-Adressen)",
  entries(db) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'chat_channels'").get()) return [];
    return db.prepare("SELECT id, url_enc FROM chat_channels WHERE url_enc <> ''").all().map((r) => ({ aad: aadOf(r.id), value: r.url_enc }));
  },
  replace(db, changes) {
    const set = db.prepare("UPDATE chat_channels SET url_enc = ? WHERE id = ?");
    // Verwerfen (Schlüssel verloren): ohne Adresse ist der Kanal unbrauchbar — abschalten und sagen warum.
    const drop = db.prepare("UPDATE chat_channels SET url_enc = '', active = 0, last_error = 'Adresse verworfen — bitte neu eintragen' WHERE id = ?");
    for (const [aad, value] of Object.entries(changes)) {
      const id = String(aad).slice(AAD_PREFIX.length);
      if (value === null) drop.run(id);
      else set.run(value, id);
    }
  },
});

// --- Prüfung (ablehnender Schritt vor dem Speichern) ------------------------------------------------------
function selectable(event) {
  const e = getEvent(event);
  return !!e && !e.chatOnly;
}

function selectableEvents() {
  return EVENTS.filter((e) => !e.chatOnly).map((e) => ({ event: e.event, app: e.app, appLabel: APP_LABELS[e.app] || e.app, label: e.label, audience: e.audience }));
}

// Liefert { value } oder { errors: { feld: "Text" } }. `url` fehlt im Ergebnis, wenn beim Ändern keine
// neue Adresse angegeben wurde (die gespeicherte bleibt).
function validateChannel(body, { existing = null } = {}) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const errors = {};
  const value = {};
  const name = String(b.name == null ? "" : b.name).replace(/\s+/g, " ").trim();
  if (!name) errors.name = "Bitte einen Namen angeben.";
  else if (name.length > NAME_MAX) errors.name = `Höchstens ${NAME_MAX} Zeichen.`;
  value.name = name;

  const kind = b.kind === undefined && existing ? existing.kind : b.kind;
  if (!KINDS[kind]) errors.kind = "Bitte eine Art wählen.";
  value.kind = kind;

  const rawUrl = b.url == null ? "" : String(b.url).trim();
  if (rawUrl === "" && existing && kind === existing.kind) {
    // Beim Ändern: leer = unverändert (nur ohne Wechsel der Art — sonst passte die Adresse nicht).
  } else if (KINDS[kind] && KINDS[kind].target === "email") {
    const r = parseRecipients(rawUrl);
    if (r.error) errors.url = r.error;
    else value.url = r.value.join(",");
  } else {
    const check = S.checkUrl(rawUrl);
    if (check.error) errors.url = check.error;
    else value.url = check.value;
  }

  // Ohne Ereignis ist ein Kanal reines Ziel für Regeln in den Apps (Monitoring-Alarme, RMM).
  if (b.events === undefined) value.events = existing ? parseList(existing.events_json) : [];
  else if (!Array.isArray(b.events)) errors.events = "Ereignisse: Liste erwartet.";
  else {
    const events = [];
    for (const e of b.events) {
      if (typeof e !== "string" || !selectable(e)) {
        errors.events = `Ereignisse: Unbekanntes Ereignis „${String(e).slice(0, 40)}“.`;
        break;
      }
      if (!events.includes(e)) events.push(e);
    }
    value.events = events;
  }

  const rawCustomers = b.customers === undefined ? [] : b.customers;
  if (!Array.isArray(rawCustomers)) errors.customers = "Kunden: Liste erwartet.";
  else if (rawCustomers.length > CUSTOMERS_MAX) errors.customers = `Kunden: höchstens ${CUSTOMERS_MAX}.`;
  else {
    const customers = [];
    for (const c of rawCustomers) {
      const id = c && typeof c === "object" ? String(c.id == null ? "" : c.id) : "";
      if (!ID_RE.test(id)) {
        errors.customers = "Kunden: ungültige Kundenkennung.";
        break;
      }
      if (!customers.some((x) => x.id === id)) customers.push({ id, name: F.clip(c.name, 150) });
    }
    value.customers = customers;
  }
  return Object.keys(errors).length ? { errors } : { value };
}

function validateDefaults(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { errors: { body: "Objekt { ereignis: true|false } erwartet." } };
  const value = {};
  for (const [event, v] of Object.entries(input)) {
    if (!selectable(event)) return { errors: { [event]: "Unbekanntes Ereignis." } };
    if (v !== true && v !== false) return { errors: { [event]: "true oder false." } };
    value[event] = v;
  }
  return { value };
}

// --- Hilfen -------------------------------------------------------------------------------------------------
function parseList(json) {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function stateOf(row) {
  if (!row.active) return "abgeschaltet";
  if (row.fail_count > 0 || row.last_error) return "fehlerhaft";
  return "aktiv";
}

function customerMatches(filter, customerId) {
  if (!filter.length) return true;
  return !!customerId && filter.some((c) => c.id === customerId);
}

function defaultSchedule(fn, ms) {
  const timer = setTimeout(() => {
    Promise.resolve()
      .then(fn)
      .catch((err) => console.error("settings: Chat-Wiederholung fehlgeschlagen:", err && err.message));
  }, ms);
  if (timer.unref) timer.unref();
}

// mailer({ to:[…], subject, text }) → { ok, error? }: Versand für Kanäle der Art „E-Mail“ über den
// zentralen Konnektor (server.js reicht ihn herein).
function createChat({ db, sender = S.createSender(), schedule = defaultSchedule, now = Date.now, brand = () => brandInfo().brandName, onDisabled = null, mailer = null, log = console } = {}) {
  const rowOf = (id) => db.prepare("SELECT * FROM chat_channels WHERE id = ?").get(String(id || "")) || null;

  function readable(row) {
    try {
      secrets.open(row.url_enc, aadOf(row.id));
      return true;
    } catch {
      return false;
    }
  }

  // Ausgabeform für Browser und Protokoll — NIE mit Adresse (`url` = { set, hint, readable }).
  function publicChannel(row) {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      kindLabel: (KINDS[row.kind] || { label: row.kind }).label,
      url: { set: !!row.url_enc, hint: row.url_hint || "", readable: !!row.url_enc && readable(row) },
      target: (KINDS[row.kind] || { target: "url" }).target,
      source: row.source_key ? String(row.source_key).split(":")[0] : null,
      events: parseList(row.events_json),
      customers: parseList(row.customer_filter_json),
      active: !!row.active,
      state: stateOf(row),
      failCount: row.fail_count,
      lastError: row.last_error || null,
      lastOkAt: row.last_ok_at || null,
      createdBy: row.created_by || null,
      createdAt: row.created_at,
    };
  }

  const get = (id) => {
    const row = rowOf(id);
    return row ? publicChannel(row) : null;
  };
  const list = () => db.prepare("SELECT * FROM chat_channels ORDER BY name COLLATE NOCASE, created_at").all().map(publicChannel);

  function create(value, actor) {
    const id = crypto.randomUUID();
    // Erst versiegeln (wirft NO_KEY ohne Schlüssel), dann schreiben: nie eine Zeile ohne Chiffrat.
    const sealed = secrets.seal(value.url, aadOf(id));
    db.prepare(
      "INSERT INTO chat_channels (id, name, kind, url_enc, url_hint, events_json, customer_filter_json, active, fail_count, last_error, last_ok_at, created_by, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, NULL, NULL, ?, ?)"
    ).run(id, value.name, value.kind, sealed, targetHint(value.kind, value.url), JSON.stringify(value.events), JSON.stringify(value.customers), actor || null, now());
    return get(id);
  }

  // Übernahme aus einer App (status, doku): gleiche Herkunft = derselbe Kanal, nie doppelt. Ein schon
  // übernommener Kanal bleibt, wie er hier inzwischen gepflegt wurde.
  function importChannel(sourceKey, value, actor) {
    const hit = db.prepare("SELECT id FROM chat_channels WHERE source_key = ?").get(sourceKey);
    if (hit) return { channel: get(hit.id), created: false };
    const created = create({ ...value, events: [], customers: [] }, actor);
    db.prepare("UPDATE chat_channels SET source_key = ? WHERE id = ?").run(sourceKey, created.id);
    return { channel: get(created.id), created: true };
  }

  function update(id, value) {
    const row = rowOf(id);
    if (!row) return null;
    db.transaction(() => {
      db.prepare("UPDATE chat_channels SET name = ?, kind = ?, events_json = ?, customer_filter_json = ? WHERE id = ?")
        .run(value.name, value.kind, JSON.stringify(value.events), JSON.stringify(value.customers), row.id);
      if (value.url) {
        // Neue Adresse = Neustart der Fehlerserie (der Kanal bleibt so, wie er war: ein abgeschalteter
        // wird erst durch „Erneut aktivieren“ wieder eingeschaltet).
        db.prepare("UPDATE chat_channels SET url_enc = ?, url_hint = ?, fail_count = 0, last_error = NULL WHERE id = ?")
          .run(secrets.seal(value.url, aadOf(row.id)), targetHint(value.kind, value.url), row.id);
      }
    })();
    return get(row.id);
  }

  function remove(id) {
    return db.prepare("DELETE FROM chat_channels WHERE id = ?").run(String(id || "")).changes > 0;
  }

  function setActive(id, active) {
    const row = rowOf(id);
    if (!row) return null;
    if (active) db.prepare("UPDATE chat_channels SET active = 1, fail_count = 0, last_error = NULL WHERE id = ?").run(row.id);
    else db.prepare("UPDATE chat_channels SET active = 0 WHERE id = ?").run(row.id);
    return get(row.id);
  }

  // --- Vorgaben für neue Kanäle ---------------------------------------------------------------------------
  function defaults() {
    const out = {};
    for (const e of selectableEvents()) out[e.event] = CHAT_DEFAULT_ON.includes(e.event);
    for (const r of db.prepare("SELECT event, enabled FROM notification_chat_defaults").all()) {
      if (r.event in out) out[r.event] = !!r.enabled;
    }
    return out;
  }

  function setDefaults(changes, actor) {
    const up = db.prepare(
      "INSERT INTO notification_chat_defaults (event, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(event) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by"
    );
    db.transaction(() => {
      for (const [event, v] of Object.entries(changes || {})) up.run(event, v ? 1 : 0, now(), actor || null);
    })();
  }

  // --- Zustellung -----------------------------------------------------------------------------------------
  const dedupeHash = (id, n) => crypto.createHash("sha256").update(`chat|${id}|${n.app}|${n.event}|${n.dedupeKey}`).digest("hex");
  const release = (key) => {
    if (key) db.prepare("DELETE FROM notify_dedupe WHERE key = ?").run(key);
  };

  function markOk(id) {
    db.prepare("UPDATE chat_channels SET fail_count = 0, last_error = NULL, last_ok_at = ? WHERE id = ?").run(now(), id);
  }

  // Eine endgültig gescheiterte Zustellung: Serie zählen, ab DISABLE_AFTER abschalten und melden.
  async function recordFailure(id, error) {
    let disabled = null;
    db.transaction(() => {
      db.prepare("UPDATE chat_channels SET fail_count = fail_count + 1, last_error = ? WHERE id = ?").run(error, id);
      const row = rowOf(id);
      if (row && row.active && row.fail_count >= DISABLE_AFTER) {
        db.prepare("UPDATE chat_channels SET active = 0 WHERE id = ?").run(id);
        disabled = rowOf(id);
      }
    })();
    if (disabled && onDisabled) {
      try {
        await onDisabled({ channel: publicChannel(disabled), error, failCount: disabled.fail_count });
      } catch (err) {
        log.error("settings: Meldung zum abgeschalteten Chat-Kanal fehlgeschlagen:", err && err.message);
      }
    }
  }

  const describe = (res, row) => `${res.error || "Zustellung fehlgeschlagen"} (${res.host || row.url_hint || "?"})`;

  // Zustellung je Art: Webhooks per JSON-POST (SSRF-geprüft im sender); ntfy über die JSON-Schnittstelle
  // am Server (Thema = Pfad der Adresse); E-Mail über den zentralen Konnektor.
  async function sendTo(kind, target, body) {
    if (kind === "email") {
      if (!mailer) return { ok: false, permanent: true, error: "E-Mail-Versand nicht verfügbar" };
      const m = JSON.parse(body);
      try {
        const r = await mailer({ to: String(target).split(",").filter(Boolean), subject: m.subject, text: m.text });
        return r && r.ok ? { ok: true } : { ok: false, permanent: !!(r && r.status && r.status < 500), error: (r && (r.error || r.reason)) || "Versand fehlgeschlagen", host: "E-Mail" };
      } catch {
        return { ok: false, permanent: false, error: "Versand fehlgeschlagen", host: "E-Mail" };
      }
    }
    if (kind === "ntfy") {
      let u;
      try {
        u = new URL(target);
      } catch {
        return { ok: false, permanent: true, error: "ntfy-Adresse ungültig" };
      }
      const topic = u.pathname.replace(/^\/+|\/+$/g, "");
      if (!topic) return { ok: false, permanent: true, error: "ntfy-Adresse ohne Thema", host: u.host };
      return sender(`${u.origin}/`, JSON.stringify({ ...JSON.parse(body), topic }));
    }
    return sender(target, body);
  }

  // ctx: { attempt (1-basiert), dedupe (Schlüssel oder null), test }
  async function deliver(id, body, ctx) {
    const row = rowOf(id);
    // Gelöscht oder inzwischen abgeschaltet: nichts mehr senden (der Test geht auch bei „abgeschaltet“).
    if (!row || (!ctx.test && !row.active)) {
      release(ctx.dedupe);
      return { state: "dropped" };
    }
    let url = null;
    try {
      url = secrets.open(row.url_enc, aadOf(row.id));
    } catch {
      url = null;
    }
    const res = url ? await sendTo(row.kind, url, body) : { ok: false, permanent: true, error: "Adresse nicht lesbar (Schlüssel prüfen)", host: row.url_hint };
    if (res.ok) {
      markOk(row.id);
      return { state: "ok" };
    }
    const error = describe(res, row);
    if (ctx.test) {
      db.prepare("UPDATE chat_channels SET last_error = ? WHERE id = ?").run(error, row.id);
      return { state: "failed", error };
    }
    if (!res.permanent && ctx.attempt <= BACKOFF_MS.length) {
      const wait = BACKOFF_MS[ctx.attempt - 1];
      schedule(() => deliver(row.id, body, { ...ctx, attempt: ctx.attempt + 1 }), wait);
      return { state: "retry", error, retryInMs: wait };
    }
    await recordFailure(row.id, error);
    release(ctx.dedupe);
    return { state: "failed", error };
  }

  // n: validateNotify().value (+ customerId/customerName/severity). exclude: Kanal-IDs, die übersprungen
  // werden (die Abschalt-Meldung geht nicht an den eben abgeschalteten Kanal).
  async function dispatch(n, { exclude = [] } = {}) {
    const out = { matched: 0, sent: 0, retrying: 0, failed: 0, skipped: [] };
    const rows = db.prepare("SELECT * FROM chat_channels WHERE active = 1 ORDER BY created_at, id").all();
    if (!rows.length) return out;
    db.prepare("DELETE FROM notify_dedupe WHERE ts < ?").run(now() - DEDUPE_MS);
    const message = F.build(n, { brandName: brand(), now: now() });
    const reserve = db.prepare("INSERT INTO notify_dedupe (key, ts) VALUES (?, ?) ON CONFLICT(key) DO NOTHING");
    const jobs = [];
    for (const row of rows) {
      if (exclude.includes(row.id)) continue;
      if (!parseList(row.events_json).includes(n.event)) continue;
      if (!customerMatches(parseList(row.customer_filter_json), n.customerId)) {
        out.skipped.push({ channel: row.id, reason: "kundenfilter" });
        continue;
      }
      let dedupe = null;
      if (n.dedupeKey) {
        dedupe = dedupeHash(row.id, n);
        if (reserve.run(dedupe, now()).changes === 0) {
          out.skipped.push({ channel: row.id, reason: "dedupe" });
          continue;
        }
      }
      let body;
      try {
        body = JSON.stringify(F.format(row.kind, message));
      } catch {
        release(dedupe);
        out.skipped.push({ channel: row.id, reason: "art-unbekannt" });
        continue;
      }
      out.matched += 1;
      jobs.push(
        deliver(row.id, body, { attempt: 1, dedupe, test: false }).then((r) => {
          if (r.state === "ok") out.sent += 1;
          else if (r.state === "retry") out.retrying += 1;
          else if (r.state === "failed") out.failed += 1;
        })
      );
    }
    await Promise.all(jobs);
    return out;
  }

  // Knopf „Testnachricht“: genau ein Versuch, auch bei abgeschaltetem Kanal; zählt nicht zur
  // Fehlerserie (ein Erfolg löscht sie). null = Kanal unbekannt.
  async function sendTest(id) {
    const row = rowOf(id);
    if (!row) return null;
    const message = F.build(
      {
        app: "settings",
        event: "settings.chat_channel_test",
        subject: `Testnachricht: ${row.name}`,
        text: `Wenn du diese Nachricht siehst, ist der Chat-Kanal „${row.name}“ richtig eingerichtet.`,
        url: `${settingsUrl()}/#/chat`,
        severity: "info",
      },
      { brandName: brand(), now: now() }
    );
    const r = await deliver(row.id, JSON.stringify(F.format(row.kind, message)), { attempt: 1, dedupe: null, test: true });
    return r.state === "ok" ? { ok: true, channel: get(row.id) } : { ok: false, error: r.error, channel: get(row.id) };
  }

  // Direkte Zustellung an EINEN Kanal für Regeln in den Apps (status-Alarme, RMM): n wie bei notify
  // (app, event, subject, text, url, severity, customerName). Ein Versuch plus die üblichen
  // Wiederholungen im Hintergrund; „retry“ gilt dem Aufrufer als angenommen.
  async function sendDirect(id, n) {
    const row = rowOf(id);
    if (!row) return { ok: false, status: 404, error: "Kanal unbekannt" };
    if (!row.active) return { ok: false, status: 409, error: "Kanal ist abgeschaltet" };
    const message = F.build(n, { brandName: brand(), now: now() });
    const r = await deliver(row.id, JSON.stringify(F.format(row.kind, message)), { attempt: 1, dedupe: null, test: false });
    return r.state === "ok" || r.state === "retry" ? { ok: true, state: r.state } : { ok: false, status: 502, error: r.error || "Zustellung fehlgeschlagen" };
  }

  return { get, list, create, update, remove, setActive, defaults, setDefaults, selectableEvents, dispatch, sendTest, sendDirect, importChannel };
}

module.exports = {
  KINDS, BACKOFF_MS, DISABLE_AFTER, CHAT_DEFAULT_ON, NAME_MAX, CUSTOMERS_MAX,
  aadOf, selectableEvents, validateChannel, validateDefaults, customerMatches, stateOf, createChat, parseRecipients,
};
