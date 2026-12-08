// stack-scope — Kundenkreis je Benutzer durchsetzen („Rechte je Kunde", Spec 2026-12-07, 4.1–4.5).
//
// Liegt einmal in packages/stack-core; die Apps laden es mit require("@emha/stack-core/stack-scope").
// Quelle ist settings: der Kundenkreis reist in der Rechte-Antwort (stack-perms.permissionsFor,
// Feld `scope`, Form siehe dort) und teilt deren Cache und Rückfall.
//
// Bausteine:
//   const scopes = createScope({ app, isAdmin, username, localCustomers });
//   app.use(scopes.guard(require("./lib/scope-map")(db)));     // zentraler Riegel (4.2)
//   ... im Handler: `WHERE ${req.scope.sql("t.customer_id")}` / req.scope.require(id) / filterRows
//   app.use(scopes.errorHandler());                             // vor dem eigenen Fehler-Handler
//   scopeLock({ app, isAdmin, username })                       // Apps ohne eigene Filter (4.5)
//
// Grundsätze:
//   - Unbeschränkte Konten und Superuser: nichts ändert sich (req.scope.all === true).
//   - Beschränkt und nicht ausdrücklich eingeordnet = gesperrt; fremde Kunden antworten 404,
//     byte-gleich zur unbekannten ID (die App gibt ihre eigene 404-Antwort als `notFound` mit).
//   - Ein nur über Standorte sichtbarer Kunde (`partial`) zählt hier als NICHT sichtbar; erst doku
//     wertet Standorte aus (Welle 3).
//   - Lokale IDs werden je Anfrage über `localCustomers` aufgelöst und nie zwischengespeichert.
//   - Schalter SCOPE_ENFORCE=off|log|on (Vorgabe off): off = kein Abruf, alle sehen alles;
//     log = rechnen und melden, was verweigert würde, ohne zu verweigern; on = durchsetzen.
//   - Kein versteckter Kontext (kein AsyncLocalStorage): wer filtert, ruft req.scope ausdrücklich.
//
// Nur Node-Bordmittel.
"use strict";

const perms = require("./stack-perms");
const { headerUtf8 } = require("./http");

// Klassen der scope-map (4.2). PASS = vom Riegel nicht berührt, eigener Prüfweg.
const CLASSES = ["kunde", "liste", "global", "nur-unbeschraenkt", "persoenlich", "intern", "agent", "oeffentlich"];
const NO_USER_CLASSES = new Set(["intern", "agent", "oeffentlich"]); // kein Benutzerkontext → nichts laden
// Rückgabe eines `customer`-Auflösers für Zeilen ohne Kunden (globale Checks, Richtlinien …):
// beschränkte Konten dürfen sie lesen (GET/HEAD), aber nicht ändern (4.2, sqlOrGlobal-Gegenstück).
const GLOBAL = Symbol.for("stack-scope.global");
const LOCK_MESSAGE = "Diese App ist für Konten mit Kundenkreis noch nicht freigegeben. Bitte bei der Verwaltung melden.";
const LOCK_UNKNOWN_MESSAGE = "Deine Rechte konnten gerade nicht geprüft werden. Bitte in ein paar Minuten erneut versuchen.";
const COLUMN_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;
const TEXT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const READ_METHODS = new Set(["GET", "HEAD"]);
// Sperrriegel (scopeLock): Antwortkopf für gesperrte Konten und der eine Pfad, dessen 403 das Konto nennt.
const LOCK_HEADER = "X-Scope-Locked";
const ME_PATH = /^\/api\/me$/i;
const RULE = Symbol.for("stack-scope.rule"); // vom Riegel gefundene Regel an der Anfrage (für notFound je Regel)

// `notFound` (optional): die 404 genau dieser Stelle (req, res) — errorHandler nimmt sie vor der
// 404 der Regel und der App, damit „fremd" und „unbekannt" auch auf Handler-Ebene byte-gleich sind.
class ScopeDeniedError extends Error {
  constructor(message = "Nicht gefunden", { notFound } = {}) {
    super(message);
    this.name = "ScopeDeniedError";
    this.status = 404;
    this.statusCode = 404;
    this.code = "scope-denied";
    if (typeof notFound === "function") Object.defineProperty(this, "notFound", { value: notFound });
  }
}

const defaultNotFound = (req, res) => res.status(404).json({ error: "Nicht gefunden" });

// --- gedrosseltes Melden ------------------------------------------------------------------------
function createReporter(app, onDeny) {
  if (typeof onDeny === "function") return onDeny;
  const seen = new Map();
  return (req, info) => {
    const key = `${info.user}|${info.reason}|${info.method} ${info.path}|${info.enforced}`;
    const now = Date.now();
    if (seen.has(key) && now - seen.get(key) < 60 * 1000) return;
    if (seen.size > 500) seen.clear();
    seen.set(key, now);
    const what = info.enforced ? "verweigert" : "würde verweigern";
    const cust = info.customer == null ? "" : ` kunde=${[].concat(info.customer).join(",")}`;
    console.warn(`stack-scope[${app}]: ${what} (${info.reason}) ${info.method || ""} ${info.path || ""} user=${info.user || "-"}${cust}`.replace(/\s+/g, " "));
  };
}

// --- IDs und SQL --------------------------------------------------------------------------------
function idNormalizer(idType) {
  if (idType === "text") {
    return (v) => {
      if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) v = String(v);
      return typeof v === "string" && TEXT_ID_RE.test(v) ? v : null;
    };
  }
  return (v) => {
    if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
    if (typeof v === "bigint") return v > 0n && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : null;
    if (typeof v === "string" && /^[1-9][0-9]{0,15}$/.test(v)) {
      const n = Number(v);
      return Number.isSafeInteger(n) ? n : null;
    }
    return null;
  };
}

function checkColumn(column) {
  if (typeof column !== "string" || !COLUMN_RE.test(column)) {
    throw new TypeError(`stack-scope: ungültige Spalte ${JSON.stringify(column)} (erlaubt: name oder alias.name)`);
  }
  return column;
}

// --- der Kundenkreis einer Anfrage (req.scope) --------------------------------------------------
// Felder: all, localIds (Set), partial (Map lokale ID → [Standorte]), centrals (Set zentraler IDs),
// mode ("off"|"log"|"on"|"system"), restricted (der gerechnete Kreis ist beschränkt), strict (der
// gerechnete Kreis; im log-Modus ≠ this), user.
class Scope {
  constructor({ all, localIds, partial, centrals, mode, user, idType, strict, report }) {
    this.all = !!all;
    this.localIds = localIds || new Set();
    this.partial = partial || new Map();
    this.centrals = centrals || new Set();
    this.mode = mode;
    this.user = user || "";
    this.idType = idType || "int";
    this.strict = strict || this;
    this.restricted = !this.strict.all;
    Object.defineProperty(this, "_report", { value: report || null });
    Object.defineProperty(this, "_norm", { value: idNormalizer(this.idType) });
  }

  // Lokale Kunden-ID sichtbar? (Teilweise sichtbare Kunden: nein.)
  has(localId) {
    if (this.strict !== this) {
      if (!this.strict.has(localId)) this._shadow("has", localId);
      return true;
    }
    if (this.all) return true;
    const id = this._norm(localId);
    return id != null && this.localIds.has(id);
  }

  hasCentral(centralId) {
    if (this.strict !== this) {
      if (!this.strict.hasCentral(centralId)) this._shadow("hasCentral", centralId);
      return true;
    }
    if (this.all) return true;
    const ref = typeof centralId === "number" ? String(centralId) : centralId;
    return typeof ref === "string" && this.centrals.has(ref.trim());
  }

  // Kunde(n) aus dem Rumpf (anlegen, verschieben, Sammelaktion, Jobziele). Wirft ScopeDeniedError
  // (404), sobald EIN Ziel außerhalb liegt — nie still auslassen. Leeres/fehlendes Ziel (null) ist
  // für beschränkte Konten ebenfalls außerhalb (Ticket ohne Kunde, Entscheidung 6). Eine LEERE
  // Liste ebenso: „keine Ziele = alle" darf ein beschränktes Konto nie auslösen (Review M3);
  // unbeschränkt bleibt require([]) true.
  // opts.notFound: (req, res) → die 404 dieser Stelle (siehe ScopeDeniedError, Review M5).
  require(ids, { notFound } = {}) {
    const list = Array.isArray(ids) ? ids : [ids];
    if (!list.length) {
      if (this.strict !== this) {
        if (!this.strict.all) this._shadow("require", []);
        return true;
      }
      if (this.all) return true;
      if (this._report) this._report({ reason: "leere-zielliste", customer: [], enforced: true });
      throw new ScopeDeniedError(undefined, { notFound });
    }
    const bad = list.filter((id) => !this.has(id));
    if (bad.length) {
      if (this._report) this._report({ reason: "fremder-kunde", customer: bad, enforced: true });
      throw new ScopeDeniedError(undefined, { notFound });
    }
    return true;
  }

  // Parameterloser SQL-Baustein (Zwilling von alive()): TRUE | FALSE | column IN (…).
  // Probebetrieb (log) mit beschränktem Kreis: der Baustein bleibt TRUE, aber die Route wird gemeldet
  // („log-sql" = diese Liste würde bei „on" gefiltert; die Drossel im Melder hält es bei einer Zeile
  // je Konto und Route pro Minute). Ohne das sähe man im Probelauf gerade die Listen, Suchen und
  // Zähler nicht, die später schrumpfen (Review Welle 4).
  sql(column) {
    checkColumn(column);
    if (this.strict !== this && !this.strict.all) this._shadow("sql", null);
    if (this.all) return "TRUE";
    const list = this._literalList();
    return list ? `${column} IN (${list})` : "FALSE";
  }

  // Wie sql(), lässt aber Zeilen ohne Kunden (NULL = global) durch — nur zum LESEN.
  sqlOrGlobal(column) {
    checkColumn(column);
    if (this.strict !== this && !this.strict.all) this._shadow("sql", null);
    if (this.all) return "TRUE";
    const list = this._literalList();
    return list ? `(${column} IS NULL OR ${column} IN (${list}))` : `${column} IS NULL`;
  }

  // Zeilen filtern, die schon im Speicher sind. `column` = Feldname oder (row) => lokale ID.
  filterRows(rows, column) {
    const pick = typeof column === "function" ? column : (r) => (r == null ? null : r[column]);
    if (typeof column !== "function") checkColumnName(column);
    const list = Array.isArray(rows) ? rows : [];
    if (this.strict !== this) {
      const hidden = list.filter((r) => !this.strict.has(pick(r))).length;
      if (hidden) this._shadow("filterRows", null, hidden);
      return list;
    }
    if (this.all) return list;
    return list.filter((r) => this.has(pick(r)));
  }

  _literalList() {
    const ids = [...this.localIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (!ids.length) return "";
    return this.idType === "text" ? ids.map((id) => `'${id}'`).join(",") : ids.join(",");
  }

  _shadow(op, customer, hidden) {
    if (this._report) this._report({ reason: `log-${op}`, customer, hidden, enforced: false });
  }
}

function checkColumnName(name) {
  if (typeof name !== "string" || !name) throw new TypeError("stack-scope: filterRows braucht einen Feldnamen oder eine Funktion");
}

const SYSTEM = Object.freeze(new Scope({ all: true, mode: "system", user: "" }));

function allScope(mode, user, idType) {
  return new Scope({ all: true, mode, user, idType });
}

// --- scope-map: Einordnung jeder Route (4.2) ----------------------------------------------------
// Eine Regel: { method?, path, class, customer?, note? }
//   method   "GET" | "GET,POST" | ["GET","POST"] | RegExp | "*" (Vorgabe: alle). HEAD zählt als GET.
//   path     Express-Muster als Text ("/api/customers/:id", "/api/rmm/*", "/api/x/:id/*") oder
//            RegExp über den Pfad ohne Schrägstrich am Ende. Immer ohne Groß/klein.
//   class    eine aus CLASSES.
//   customer nur bei "kunde": Name des Parameters, der die LOKALE Kunden-ID trägt ("id"; bei RegExp
//            auch "1" für die erste Gruppe), oder (params, req) => lokale ID | [IDs] | GLOBAL | null
//            (auch als Promise). null/undefined = Datensatz unbekannt → 404 für Beschränkte.
//   notFound optional (req, res): die 404 der Routen dieser Regel, wenn sie von der App-404 abweicht;
//            gilt für den Riegel und für ScopeDeniedError aus Handlern dieser Regel.
// Die erste passende Regel gilt. RegExp-Pfade müssen mit ^ verankert sein.
function escapeRe(s) {
  return s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

// Einschränkung eines Parameters: Express 4 liest bis zur ersten `)`, Gruppen darin gehen also nie
// so, wie sie aussehen. Leer, mit `(` oder kein gültiger Ausdruck → Regel beim Start abgelehnt.
function checkConstraint(pattern, name, body) {
  const bad = (why) => new TypeError(`stack-scope: Pfad ${JSON.stringify(pattern)}: Einschränkung von :${name} ${why}`);
  if (!body) throw bad("ist leer");
  if (body.includes("(")) throw bad("darf keine Klammern enthalten (Express liest nur bis zur ersten „)“)");
  try { new RegExp(body); } catch (err) { throw bad(`ist kein gültiger Ausdruck (${err.message})`); }
}

function compilePattern(pattern) {
  if (pattern instanceof RegExp) {
    // Unverankert träfe die Regel jeden Pfad, der den Ausdruck irgendwo enthält (Review N7).
    if (!pattern.source.startsWith("^")) throw new TypeError(`stack-scope: RegExp-Pfad ${pattern} muss mit ^ beginnen (verankert)`);
    return new RegExp(pattern.source, pattern.flags.includes("i") ? pattern.flags.replace("g", "") : pattern.flags.replace("g", "") + "i");
  }
  if (typeof pattern !== "string" || !pattern.startsWith("/")) throw new TypeError(`stack-scope: Pfad ${JSON.stringify(pattern)} muss mit / beginnen`);
  let p = pattern.replace(/\/+$/, "") || "/";
  let tail = "";
  if (p.endsWith("/*")) { p = p.slice(0, -2); tail = "(?:/.*)?"; }
  let src = "";
  let i = 0;
  while (i < p.length) {
    const rest = p.slice(i);
    // Wie Express 4 (path-to-regexp 0.1): Einschränkung `:id(\\d+)` bis zur ersten `)` wird
    // übernommen (Review Welle 1 Nr. 8 — vorher fiel sie weg, die Regel traf mehr als die Route);
    // `/:id?` macht auch den Schrägstrich davor optional.
    const param = /^:([A-Za-z_][A-Za-z0-9_]*)(\(([^)]*)\))?(\?)?/.exec(rest);
    if (param) {
      const [whole, name, constraint, body, optional] = param;
      if (constraint !== undefined) checkConstraint(pattern, name, body);
      else if (rest[whole.length] === "(") throw new TypeError(`stack-scope: Pfad ${JSON.stringify(pattern)}: Einschränkung von :${name} ist nicht geschlossen`);
      const group = `(?<${name}>${constraint !== undefined ? `(?:${body})` : "[^/]+"})`;
      if (optional && src.endsWith("/")) src = `${src.slice(0, -1)}(?:/${group})?`;
      else src += optional ? `${group}?` : group;
      i += whole.length;
      continue;
    }
    if (rest[0] === "*") { src += ".*"; i += 1; continue; }
    src += escapeRe(rest[0]);
    i += 1;
  }
  return new RegExp(`^${src}${tail}$`, "i");
}

function compileMethod(method) {
  if (method == null || method === "*") return () => true;
  if (method instanceof RegExp) return (m) => method.test(m);
  const list = (Array.isArray(method) ? method : String(method).split(",")).map((m) => String(m).trim().toUpperCase()).filter(Boolean);
  const set = new Set(list.map((m) => (m === "HEAD" ? "GET" : m)));
  return (m) => set.has(m);
}

function compileScopeMap(map) {
  if (!Array.isArray(map)) throw new TypeError("stack-scope: scope-map muss eine Liste von Regeln sein");
  return map.map((rule, i) => {
    if (!rule || typeof rule !== "object") throw new TypeError(`stack-scope: Regel ${i} ist kein Objekt`);
    if (!CLASSES.includes(rule.class)) throw new TypeError(`stack-scope: Regel ${i} (${rule.path}): unbekannte Klasse ${JSON.stringify(rule.class)}`);
    if (rule.class === "kunde" && !(typeof rule.customer === "string" || typeof rule.customer === "function")) {
      throw new TypeError(`stack-scope: Regel ${i} (${rule.path}): Klasse "kunde" braucht customer (Parametername oder Funktion)`);
    }
    if (rule.notFound != null && typeof rule.notFound !== "function") {
      throw new TypeError(`stack-scope: Regel ${i} (${rule.path}): notFound muss eine Funktion (req, res) sein`);
    }
    return Object.freeze({
      index: i,
      rule,
      cls: rule.class,
      re: compilePattern(rule.path),
      methodOk: compileMethod(rule.method),
      label: `${rule.method || "*"} ${rule.path}`,
    });
  });
}

const normMethod = (m) => {
  const u = String(m || "").toUpperCase();
  return u === "HEAD" ? "GET" : u;
};
const rawPath = (p) => String(p || "").replace(/\/+$/, "") || "/";

// Erste passende Regel für Methode + Pfad, mit Parametern; sonst null.
function classifyRoute(compiled, method, path) {
  const m = normMethod(method);
  const p = rawPath(path);
  for (const c of compiled) {
    if (!c.methodOk(m)) continue;
    const hit = c.re.exec(p);
    if (!hit) continue;
    const params = { ...(hit.groups || {}) };
    for (let k = 1; k < hit.length; k += 1) if (hit[k] !== undefined) params[k] = hit[k];
    for (const [k, v] of Object.entries(params)) {
      try { params[k] = decodeURIComponent(v); } catch { /* bleibt roh */ }
    }
    return { rule: c.rule, cls: c.cls, label: c.label, index: c.index, params };
  }
  return null;
}

// --- createScope ---------------------------------------------------------------------------------
function createScope(opts = {}) {
  const {
    app,
    isAdmin,
    username,
    uid = perms.uidOf,
    localCustomers,
    idType = "int",
    permissions,
    permissionsFor = perms.permissionsFor,
    adminGroups = ["admins"],
    notFound = defaultNotFound,
    onDeny,
    enforce,
  } = opts;
  if (!app || typeof app !== "string") throw new TypeError("stack-scope: createScope braucht app");
  if (typeof isAdmin !== "function" || typeof username !== "function") throw new TypeError("stack-scope: createScope braucht isAdmin(req) und username(req)");
  if (idType !== "int" && idType !== "text") throw new TypeError('stack-scope: idType ist "int" oder "text"');
  if (localCustomers != null && typeof localCustomers !== "function") throw new TypeError("stack-scope: localCustomers muss eine Funktion sein");
  if (localCustomers == null && idType !== "text") throw new TypeError("stack-scope: localCustomers(centralIds) fehlt (nur bei idType \"text\" entbehrlich: lokale ID = zentrale ID)");

  const norm = idNormalizer(idType);
  const report = createReporter(app, onDeny);
  const mode = () => (typeof enforce === "function" ? enforce() : enforce || perms.scopeEnforce());
  const PENDING = Symbol("stack-scope.pending");

  // Rechte-Antwort → gerechneter (strenger) Kundenkreis.
  async function resolve(answer, user, reportFor) {
    const sc = perms.effectiveScope(answer);
    if (sc.mode === "alle") return allScope("on", user, idType);
    const centrals = new Set(sc.customers);
    const partialCentrals = Object.keys(sc.locations).filter((c) => !centrals.has(c));
    const wanted = [...centrals, ...partialCentrals];
    const localIds = new Set();
    const partial = new Map();
    if (wanted.length) {
      const rows = localCustomers ? await localCustomers(wanted) : wanted.map((c) => ({ id: c, central_id: c }));
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row) continue;
        const id = norm(row.id);
        const central = row.central_id == null ? null : String(row.central_id);
        if (id == null || central == null) continue; // ohne central_id: unsichtbar (4.4)
        if (centrals.has(central)) localIds.add(id);
        else if (sc.locations[central]) partial.set(id, [...sc.locations[central]]);
      }
    }
    for (const id of localIds) partial.delete(id);
    return new Scope({ all: false, localIds, partial, centrals, mode: "on", user, idType, report: reportFor });
  }

  function reporterFor(req, user) {
    return (info) => report(req, {
      app, user, method: req ? req.method : undefined, path: req ? rawPath((req.baseUrl || "") + (req.path || "")) : undefined, ...info,
    });
  }

  // Strenger Kreis → Kreis für die Anfrage gemäß Schalter.
  function finish(strict, m, user, reportFor) {
    if (m === "on") return strict;
    if (strict.all) return allScope("log", user, idType);
    return new Scope({ all: true, mode: "log", user, idType, strict, report: reportFor });
  }

  async function compute(req) {
    const m = mode();
    if (m === "off") return allScope("off", "", idType);
    const user = String(username(req) || "");
    if (isAdmin(req)) return allScope(m, user, idType);
    const reportFor = reporterFor(req, user);
    try {
      const answer = permissions ? await permissions(req) : req.permAnswer || await permissionsFor(user, uid(req));
      if (answer && answer.source === "admin") return allScope(m, user, idType);
      return finish(await resolve(answer, user, reportFor), m, user, reportFor);
    } catch (err) {
      if (m === "on") throw err;
      // Probebetrieb darf nie etwas kaputt machen: melden und offen lassen.
      reportFor({ reason: `log-fehler: ${(err && err.message) || err}`, enforced: false });
      return allScope("log", user, idType);
    }
  }

  // Einmal je Anfrage: setzt req.scope (auch bei gleichzeitigen Aufrufen nur ein Abruf).
  function load(req) {
    if (req.scope) return Promise.resolve(req.scope);
    if (!req[PENDING]) {
      req[PENDING] = compute(req).then((s) => {
        req.scope = s;
        return s;
      }, (err) => {
        req[PENDING] = null;
        throw err;
      });
    }
    return req[PENDING];
  }

  // Kundenkreis für einen in einer Kopfzeile genannten Benutzer (Console, Gerätekarte, Besitzer
  // eines API-Schlüssels). Admin nur mit GEPRÜFTEN Gruppen (vom berechtigten Absender); ohne
  // Gruppen kein Admin-Bypass.
  // uidValue ist PFLICHT (Authentik-Uid des genannten Kontos, Review N2): ohne Uid wertet settings
  // eine Benutzerzeile mit gespeicherter Uid als „beschränkt, leer" — ein neues Konto mit altem
  // Namen erbt so nichts. Die Signatur bleibt (drittes Argument) wegen der Abwärtskompatibilität.
  async function forUser(user, groups, uidValue) {
    const m = mode();
    const name = String(user || "");
    if (m === "off") return allScope("off", name, idType);
    const list = Array.isArray(groups) ? groups.map(String) : [];
    if (list.some((g) => adminGroups.includes(g))) return allScope(m, name, idType);
    const reportFor = reporterFor(null, name);
    try {
      return finish(await resolve(await permissionsFor(name, uidValue), name, reportFor), m, name, reportFor);
    } catch (err) {
      if (m === "on") throw err;
      reportFor({ reason: `log-fehler: ${(err && err.message) || err}`, enforced: false });
      return allScope("log", name, idType);
    }
  }

  // 404 wie bei einer unbekannten ID, mit Meldung.
  // info.notFound (optional): 404 dieser Stelle statt der der Regel/App.
  function deny(req, res, info = {}) {
    const { notFound: own, ...rest } = info;
    report(req, {
      app, user: req.scope ? req.scope.user : String(username(req) || ""), method: req.method,
      path: rawPath((req.baseUrl || "") + (req.path || "")), reason: "fremder-kunde", enforced: true, ...rest,
    });
    return notFoundFor(req, own)(req, res);
  }

  // Welche 404: die der Stelle, sonst die der Regel, die der Riegel für diese Anfrage gefunden hat,
  // sonst die der App (Review M5).
  function notFoundFor(req, own) {
    if (typeof own === "function") return own;
    const rule = req && req[RULE];
    return rule && typeof rule.notFound === "function" ? rule.notFound : notFound;
  }

  // Der zentrale Riegel (4.2). `covers`: Pfade, auf denen eine NICHT eingeordnete Route für
  // Beschränkte 404 ist (Vorgabe /api/…); außerhalb (Seiten, statische Dateien) gilt nur, was die
  // Karte ausdrücklich nennt.
  function guard(map, { covers = /^\/api\//i } = {}) {
    const compiled = compileScopeMap(map);
    async function check(req, res) {
      const path = rawPath((req.baseUrl || "") + (req.path || ""));
      const hit = classifyRoute(compiled, req.method, path);
      if (hit) Object.defineProperty(req, RULE, { value: hit.rule, configurable: true });
      if (!hit && !covers.test(path)) return true;
      if (hit && NO_USER_CLASSES.has(hit.cls)) return true;
      const scope = await load(req);
      const strict = scope.strict;
      if (strict.all) return true;
      const enforced = scope.mode === "on";
      let verdict;
      try {
        verdict = await decide(hit, strict, req);
      } catch (err) {
        // Probebetrieb darf nichts sperren: ein Fehler im Auflöser wird gemeldet, nicht zur 500.
        if (enforced) throw err;
        report(req, { app, user: scope.user, method: req.method, path, reason: "aufloeser-fehler", rule: hit ? hit.label : null, enforced });
        return true;
      }
      if (verdict.ok) return true;
      const info = { reason: verdict.reason, customer: verdict.customer, rule: hit ? hit.label : null, enforced };
      if (!enforced) {
        report(req, { app, user: scope.user, method: req.method, path, ...info });
        return true;
      }
      deny(req, res, info);
      return false;
    }
    async function decide(hit, strict, req) {
      if (!hit) return { ok: false, reason: "nicht-eingeordnet" };
      switch (hit.cls) {
        case "nur-unbeschraenkt": return { ok: false, reason: "nur-unbeschraenkt" };
        case "kunde": {
          const r = hit.rule.customer;
          const got = typeof r === "function" ? await r(hit.params, req) : hit.params[r];
          if (got === GLOBAL) return READ_METHODS.has(normMethod(req.method)) ? { ok: true } : { ok: false, reason: "global-aendern" };
          const ids = Array.isArray(got) ? got : [got];
          if (!ids.length) return { ok: false, reason: "unbekannt" };
          const bad = ids.filter((id) => !strict.has(id));
          return bad.length ? { ok: false, reason: got == null ? "unbekannt" : "fremder-kunde", customer: bad.filter((b) => b != null) } : { ok: true };
        }
        default: return { ok: true }; // liste, global, persoenlich: Handler filtert mit req.scope
      }
    }
    const mw = (req, res, next) => {
      check(req, res).then((ok) => ok && next(), next);
    };
    mw.classify = (method, path) => classifyRoute(compiled, method, path);
    mw.rules = compiled;
    mw.covers = covers;
    return mw;
  }

  // Wandelt ScopeDeniedError aus req.scope.require() in die 404 der App um.
  function errorHandler() {
    return (err, req, res, next) => {
      if (err && (err instanceof ScopeDeniedError || err.code === "scope-denied")) {
        if (res.headersSent) return next(err);
        return notFoundFor(req, err.notFound)(req, res);
      }
      return next(err);
    };
  }

  // Middleware, die nur req.scope lädt (für Router ohne guard, z. B. Dienstpfade mit Benutzer).
  function middleware() {
    return (req, res, next) => { load(req).then(() => next(), next); };
  }

  return { app, idType, load, forUser, guard, deny, errorHandler, middleware, SYSTEM, GLOBAL, mode };
}

// --- Sperrriegel für Apps ohne eigene Filter (4.5) ----------------------------------------------
// Beschränkte Konten bekommen auf /api/* 403 mit Hinweis; /api/internal/* und `skip` bleiben frei.
// Braucht keine Datenbank: entscheidend ist nur, OB ein Kundenkreis besteht. Jede Antwort an ein
// gesperrtes Konto trägt bei `on` den Kopf X-Scope-Locked; die gemeinsame Oberfläche macht daraus die
// Sperrseite (shared/app-shell.js). Seiten ohne Sperrseite setzen <html data-scope-lock="off">.
function scopeLock(opts = {}) {
  const {
    app,
    isAdmin,
    username,
    uid = perms.uidOf,
    permissions,
    permissionsFor = perms.permissionsFor,
    skip = /^\/api\/(internal|health)(\/|$)/i,
    // Pfade, die für beschränkte Konten zum LESEN (GET/HEAD) offen bleiben: nur Inhalte ohne
    // Kundenbezug, vollständig verankert (z. B. das Handbuch in know). Schreiben bleibt gesperrt.
    readable = null,
    message = LOCK_MESSAGE,
    onDeny,
    enforce,
  } = opts;
  if (!app || typeof isAdmin !== "function" || typeof username !== "function") throw new TypeError("stack-scope: scopeLock braucht app, isAdmin(req), username(req)");
  // Kein g/y: test() wäre sonst zustandsbehaftet und träfe nur jede zweite Anfrage.
  if (readable !== null && (!(readable instanceof RegExp) || readable.global || readable.sticky)) throw new TypeError("stack-scope: scopeLock readable muss ein RegExp ohne g/y sein");
  const report = createReporter(app, onDeny);
  const mode = () => (typeof enforce === "function" ? enforce() : enforce || perms.scopeEnforce());
  async function check(req, res) {
    const m = mode();
    if (m === "off") return true;
    const path = rawPath((req.baseUrl || "") + (req.path || ""));
    if (!/^\/api\//i.test(path) || skip.test(path)) return true;
    const reading = READ_METHODS.has(String(req.method || "GET").toUpperCase());
    const open = Boolean(readable && reading && readable.test(path));
    // Lesbares bleibt im Probebetrieb ohne Abruf der Rechte frei. Bei `on` wird der Kreis trotzdem
    // bestimmt, damit auch diese Antwort das Kennzeichen für die Oberfläche trägt (siehe unten).
    if (open && m !== "on") return true;
    if (isAdmin(req)) return true;
    const user = String(username(req) || "");
    let restricted;
    // unknown: „beschränkt, leer" gilt nur als Ersatz (Auskunft gescheitert, veraltet oder ohne gültigen
    // Kreis). Das Konto ist dann nicht wirklich auf Kunden beschränkt; die App bleibt trotzdem zu.
    let unknown = false;
    try {
      const answer = permissions ? await permissions(req) : req.permAnswer || await permissionsFor(user, uid(req));
      restricted = !(answer && answer.source === "admin") && perms.effectiveScope(answer).mode !== "alle";
      unknown = restricted && Boolean(!answer || answer.scopeFallback || answer.scope === undefined || !perms.normalizeScope(answer.scope));
    } catch (err) {
      if (m !== "on") return true;
      restricted = true;
      unknown = true;
    }
    if (!restricted) return true;
    // Kennzeichen für die Oberfläche: shared/account-menu.js liest es an seiner Abfrage von /api/me,
    // shared/app-shell.js zeigt dann statt der App die Sperrseite. Ohne es sähe die App aus wie kaputt
    // (Maske da, jede Abfrage 403). Nur bei `on` — der Probebetrieb ändert nichts Sichtbares.
    // „1" = Konto beschränkt, „unknown" = Rechte gerade nicht prüfbar (eigener Text auf der Sperrseite).
    if (m === "on") res.setHeader(LOCK_HEADER, unknown ? "unknown" : "1");
    if (open) return true;
    report(req, { app, user, method: req.method, path, reason: "app-gesperrt", enforced: m === "on" });
    if (m !== "on") return true;
    const body = unknown ? { error: LOCK_UNKNOWN_MESSAGE, scopeLocked: true, scopeUnknown: true } : { error: message, scopeLocked: true };
    // Das Kontomenü fragt /api/me ab: Name und Adresse des Kontos selbst stehen deshalb im 403, damit
    // es auf der Sperrseite nicht „Unbekannt“ zeigt. Der Handler der App läuft dafür nicht.
    if (reading && ME_PATH.test(path)) Object.assign(body, { name: headerUtf8(req, "X-Authentik-Name"), email: headerUtf8(req, "X-Authentik-Email") });
    res.status(403).json(body);
    return false;
  }
  return (req, res, next) => { check(req, res).then((ok) => ok && next(), next); };
}

module.exports = {
  createScope,
  scopeLock,
  compileScopeMap,
  classifyRoute,
  compilePattern,
  Scope,
  ScopeDeniedError,
  SYSTEM,
  GLOBAL,
  CLASSES,
  LOCK_MESSAGE,
  LOCK_UNKNOWN_MESSAGE,
  scopeEnforce: perms.scopeEnforce,
};
