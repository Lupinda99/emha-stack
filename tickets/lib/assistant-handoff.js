// Aktionskatalog je App und Übergabe über App-Grenzen (Paket P5 „assistent-katalog").
// KANONISCH liegt diese Datei in customers/client/assistant-handoff.js; doku und tickets halten
// BYTE-IDENTISCHE Kopien unter <app>/lib/ (geprüft von customers/test/assistant-handoff-copies.test.js).
// customers selbst benutzt sie für den Sammel-Katalog (lib/console/assistant-catalog.js).
//
// Worum es geht: der Assistent schlägt auch Aktionen anderer Apps vor („Wissenseintrag aus der
// Lösung anlegen", „Etikett drucken"). AUSGEFÜHRT wird dabei nichts: der Vorschlag ist eine
// Übergabe — ein Deep-Link in die Ziel-App mit vorbefüllten Feldern. Dort bestätigt der Mensch mit
// seiner eigenen Sitzung und seinen eigenen Rechten. Kein Dienst-Secret, kein CORS.
//
// Vertrauensregeln (dieselben wie bei den festen Aktionstabellen in doku und tickets):
//   - Was ein Modell ausgibt, ist eine Eingabe wie jede andere. Es liefert einen Namen und
//     Parameter, NIE eine URL. Der Name wird in einer Tabelle nachgeschlagen (Map, keine
//     Objektschlüssel), die Parameter laufen durch das Schema der Aktion, die URL baut
//     buildUrl() aus App-Slug + Domain (aus der Umgebung) + Katalog-Ziel + kodierten Werten.
//   - Auch ein Katalog, der von außen kommt (Antwort einer App, Anfrage des Browsers), wird
//     misstrauisch gelesen: validateAction()/sanitizeCatalog() lassen nur bekannte Felder,
//     bekannte Apps und wohlgeformte Ziele durch. Ein Host steht nie im Katalog.
//   - Keine Felder, die Geheimnisse tragen: die Parametertypen kennen nur Text, Kunde, Ticket und
//     Gerät. Passwörter und Schlüssel haben dort keinen Platz.
//
// Katalog-Aktion:
//   { name, title, description, params: { feld: { type, required, hint } },
//     target: "/pfad" oder "/#/route" oder "/#/route/unter",
//     place?: "search" | "hash",       (wohin die Parameter kommen; Vorgabe: Hash-Ziel → hash, sonst search)
//     permission: "<rechte-schlüssel>" | null, contexts: ["ticket", "customer", …] }
//
// Sammel-Katalog für den Assistenten einer App (Welle A, 2026-10-01): doku und tickets holen ihn
// SERVERSEITIG beim Kundenstamm (createCatalogClient unten, GET /api/internal/assistant-catalog per
// serviceFetch, Allowlist doku/tickets in customers/lib/caller-auth.js) — nicht mehr aus dem
// Browser-Request. Braucht dafür die Kopie von service-auth.js daneben.
"use strict";

const { serviceFetch } = require("./service-auth");

const SCHEMA = "stack.assistant-catalog/1";

// Apps, die Ziel einer Übergabe sein dürfen. Der Host entsteht ausschließlich aus Slug + DOMAIN.
const APP_SLUGS = ["customers", "doku", "know", "labels", "pass", "runbooks", "share", "status", "tickets"];

// Parametertypen. `strict` = keine Umbrüche, festes Muster; sonst einzeiliger Freitext.
const PARAM_TYPES = {
  string: { max: 200 },
  text: { max: 600 },
  customer: { max: 64, strict: true, re: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/ },
  ticket: { max: 9, strict: true, re: /^[1-9]\d{0,8}$/ },
  device: { max: 11, strict: true, re: /^[gr][1-9]\d{0,9}$/ },
};

const MAX_ACTIONS_PER_APP = 12;
const MAX_APPS = 12;
const MAX_PARAMS = 8;
const MAX_CONTEXTS = 8;
const MAX_QUERY = 2048;
const MAX_TITLE = 80;
const MAX_DESCRIPTION = 240;
const MAX_HINT = 120;
const MAX_MODEL_DESCRIPTION = 300;
const MAX_NAME_LOOKUP = 120;

const NAME_RE = /^[a-z][a-z0-9_]{1,40}$/;
const PARAM_NAME_RE = /^[a-z][A-Za-z0-9]{0,23}$/;
// Von der Bibliothek selbst gesetzte Felder der Adresse — ein Katalog darf sie nicht belegen.
const RESERVED_PARAMS = ["from"];
const PERMISSION_RE = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9.-]*$/;
const CONTEXT_RE = /^[a-z]{2,20}$/;
const KEY_RE = /^[a-z0-9-]{2,30}\.[a-z][a-z0-9_]{1,40}$/;
const FROM_RE = /^([a-z0-9-]{2,20})(?::[A-Za-z0-9._-]{1,40})?$/;
const DOMAIN_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
// Pfad, optional mit Hash-Route. Keine Abfrage, kein Schema, kein "//", kein "..".
const SEGMENTS = "[A-Za-z0-9._~-]+(?:\\/[A-Za-z0-9._~-]+)*";
const TARGET_RE = new RegExp(`^\\/(?:${SEGMENTS}\\/?)?(?:#\\/(?:${SEGMENTS})?)?$`);
const MAX_TARGET = 120;

// Unsichtbare Formatzeichen (Nullbreite, Bidi-Steuerung, BOM) fliegen ersatzlos raus: ein Titel wie
// "Rechnung<RLO>fdp.exe" würde sonst verdreht in der Ziel-App stehen. Die Bereiche stehen als Text
// (kein Literal im Quelltext), damit die Datei lesbar bleibt.
const INVISIBLE = new RegExp(
  "[" + ["200b-200f", "202a-202e", "2060-2064", "2066-2069", "feff"].map((r) => r.split("-").map((h) => "\\u" + h).join("-")).join("") + "]",
  "g"
);

// Alle Steuer- und Zeilentrenner-Zeichen werden zu einem Leerzeichen, Mehrfachleerraum schrumpft.
function oneLine(value, max) {
  const s = String(value == null ? "" : value)
    .replace(INVISIBLE, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return max ? s.slice(0, max) : s;
}

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

// Interne Kennungen haben im Text für Menschen nichts zu suchen („customer_id=33", „ticketId=12"):
// sie stehen im Prompt nur, damit das Modell sie in params setzen kann. Nachfilter für description
// und message der Modellantwort (die Prompt-Anweisung allein reicht nicht immer).
const ID_IN_TEXT_RE = /\b[A-Za-z]\w*(?:_id|Id)\s*=\s*\d+\b/g;
function scrubIds(value) {
  if (typeof value !== "string") return value;
  return value
    .replace(ID_IN_TEXT_RE, "")
    .replace(/\(\s*[,;]?\s*\)/g, "")
    .replace(/\s*[,;]\s*\)/g, ")")
    .replace(/\(\s*[,;]\s*/g, "(")
    .replace(/[ \t]+([,.;:!?)])/g, "$1")
    .replace(/([,;])(?:[ \t]*[,;])+/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

function validateParamDef(def) {
  if (!isPlainObject(def)) return null;
  const type = typeof def.type === "string" && Object.prototype.hasOwnProperty.call(PARAM_TYPES, def.type) ? def.type : null;
  if (!type) return null;
  if (def.required !== undefined && typeof def.required !== "boolean") return null;
  if (def.hint !== undefined && typeof def.hint !== "string") return null;
  return { type, required: def.required === true, hint: oneLine(def.hint, MAX_HINT) };
}

// Prüft EINE Katalog-Aktion. Liefert eine frische Kopie mit nur den bekannten Feldern.
function validateAction(raw) {
  if (!isPlainObject(raw)) return { ok: false, error: "kein Objekt" };
  const fail = (error) => ({ ok: false, error });
  if (typeof raw.name !== "string" || !NAME_RE.test(raw.name)) return fail("name");
  if (typeof raw.title !== "string") return fail("title");
  const title = oneLine(raw.title);
  if (!title || title.length > MAX_TITLE) return fail("title");
  if (typeof raw.description !== "string") return fail("description");
  const description = oneLine(raw.description);
  if (!description || description.length > MAX_DESCRIPTION) return fail("description");

  if (!isPlainObject(raw.params)) return fail("params");
  const paramNames = Object.keys(raw.params);
  if (paramNames.length > MAX_PARAMS) return fail("params");
  const params = {};
  for (const key of paramNames) {
    if (!PARAM_NAME_RE.test(key) || RESERVED_PARAMS.includes(key)) return fail("params");
    const def = validateParamDef(raw.params[key]);
    if (!def) return fail("params");
    params[key] = def;
  }

  const target = raw.target;
  if (typeof target !== "string" || target.length > MAX_TARGET || !TARGET_RE.test(target) || target.includes("..")) return fail("target");
  // Ein Übergabe-Ziel ist eine Seite, nie ein Endpunkt: /api/… (z. B. Abmelden) und der Authentik-Outpost
  // sind keine Ziele. Hash-Routen (/#/api) sind Seiten der App und bleiben erlaubt.
  if (/^\/(?:api(?:\/|$|#)|outpost\.)/i.test(target)) return fail("target");
  const out = { name: raw.name, title, description, params, target };
  if (raw.place !== undefined) {
    if (raw.place !== "search" && raw.place !== "hash") return fail("place");
    if (raw.place === "hash" && !target.includes("#")) return fail("place");
    out.place = raw.place;
  }

  if (raw.permission !== null && (typeof raw.permission !== "string" || !PERMISSION_RE.test(raw.permission))) return fail("permission");
  out.permission = raw.permission;

  if (!Array.isArray(raw.contexts) || raw.contexts.length > MAX_CONTEXTS) return fail("contexts");
  if (!raw.contexts.every((c) => typeof c === "string" && CONTEXT_RE.test(c))) return fail("contexts");
  out.contexts = [...new Set(raw.contexts)];
  return { ok: true, value: out };
}

// Katalog aus fremder Hand (Antwort einer App oder Anfrage des Browsers): unbekannte Apps, kaputte
// Aktionen und doppelte Namen fallen weg. Das Ergebnis ist [{ app, actions }] — ein Host kommt nie
// mit (er entsteht aus Slug + DOMAIN).
function sanitizeCatalog(raw, { apps = APP_SLUGS } = {}) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw.slice(0, MAX_APPS * 2)) {
    if (!isPlainObject(entry)) continue;
    const app = typeof entry.app === "string" ? entry.app : "";
    if (!apps.includes(app) || seen.has(app) || !Array.isArray(entry.actions)) continue;
    const names = new Set();
    const actions = [];
    for (const candidate of entry.actions.slice(0, MAX_ACTIONS_PER_APP * 2)) {
      const v = validateAction(candidate);
      if (!v.ok || names.has(v.value.name)) continue;
      names.add(v.value.name);
      actions.push(v.value);
      if (actions.length >= MAX_ACTIONS_PER_APP) break;
    }
    if (!actions.length) continue;
    seen.add(app);
    out.push({ app, actions });
    if (out.length >= MAX_APPS) break;
  }
  return out;
}

function actionKey(app, name) {
  return `${app}.${name}`;
}

// Sieht der Name wie „app.aktion" aus? Eigene Aktionen der Apps haben nie einen Punkt.
function isHandoffKey(value) {
  return typeof value === "string" && KEY_RE.test(value);
}

// Nachschlagetabelle key → { app, action }. Eine Map, damit weder „__proto__" noch „constructor"
// einen Treffer ergeben können.
function indexCatalog(entries, { exclude = "" } = {}) {
  const map = new Map();
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || e.app === exclude) continue;
    for (const a of e.actions || []) map.set(actionKey(e.app, a.name), { app: e.app, action: a });
  }
  return map;
}

const TYPE_WORDS = { string: "Text", text: "Text", customer: "Kunde", ticket: "Ticketnummer", device: "Geräteschlüssel" };

// Abschnitt für den Systemprompt. Je Aktion GENAU EINE Zeile (die Felder sind einzeilig), damit
// ein Titel oder Hinweis keine zweite Aktion einschmuggeln kann.
function promptSection(entries, { exclude = "" } = {}) {
  const lines = [];
  for (const [key, { action }] of indexCatalog(entries, { exclude })) {
    const params = Object.entries(action.params).map(([name, def]) => {
      const hint = def.hint ? ` — ${def.hint}` : "";
      return `${name} (${def.required ? "Pflicht" : "optional"}, ${TYPE_WORDS[def.type]}${hint})`;
    });
    lines.push(`- ${key} — ${action.title}: ${action.description} params: ${params.length ? params.join("; ") : "keine"}`);
  }
  if (!lines.length) return "";
  return (
    "Aktionen ANDERER Apps (Übergabe): Du schlägst sie nur vor — der Mensch öffnet die andere App und " +
    "bestätigt dort selbst. Nenne als \"action\" den vollen Namen \"app.aktion\" und fülle nur die " +
    "genannten params (Einzeiler, keine URLs):\n" +
    lines.join("\n") +
    "\n"
  );
}

function fail(error, field) {
  return field ? { ok: false, error, field } : { ok: false, error };
}

// Parameter gegen das Schema der Aktion. Unbekannte Felder fallen weg, ein zu langer Wert wird
// abgelehnt (nie gekürzt: eine halbe Kundenkennung wäre eine falsche).
function validateParams(action, raw) {
  const input = isPlainObject(raw) ? raw : {};
  const values = {};
  for (const [name, def] of Object.entries(action.params)) {
    const v = Object.prototype.hasOwnProperty.call(input, name) ? input[name] : undefined;
    if (v === undefined || v === null || v === "") {
      if (def.required) return fail("required", name);
      continue;
    }
    let s;
    if (typeof v === "string") s = v;
    else if (typeof v === "number" && Number.isFinite(v)) s = String(v);
    else return fail("invalid", name);
    const type = PARAM_TYPES[def.type];
    if (type.strict) {
      if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]/.test(s.trim()) || !type.re.test(s.trim())) return fail("invalid", name);
      s = s.trim();
      if (def.type === "device") s = s.toLowerCase();
    } else {
      s = oneLine(s);
    }
    if (s.length > type.max) return fail("too_long", name);
    if (!s) {
      if (def.required) return fail("required", name);
      continue;
    }
    values[name] = s;
  }
  return { ok: true, values };
}

// Ziel-URL aus App-Slug, Domain, Katalog-Ziel und kodierten Werten. `extra` sind Zusatzfelder des
// Aufrufers (z. B. `from`), `scheme` nur für Entwicklungsumgebungen anders als https.
function buildUrl({ app, action, values, extra = {}, domain, scheme = "https" }) {
  if (!APP_SLUGS.includes(app)) return fail("unknown_app");
  if (typeof domain !== "string" || !DOMAIN_RE.test(domain)) return fail("bad_domain");
  if (scheme !== "https" && scheme !== "http") return fail("bad_scheme");
  const target = action.target;
  if (typeof target !== "string" || !TARGET_RE.test(target) || target.includes("..")) return fail("bad_target");
  const pairs = [];
  for (const name of Object.keys(action.params)) {
    if (values && values[name] !== undefined) pairs.push([name, values[name]]);
  }
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null && v !== "") pairs.push([k, v]);
  const qs = pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  if (qs.length > MAX_QUERY) return fail("query_too_long");
  const place = action.place || (target.includes("#") ? "hash" : "search");
  let path;
  if (!qs) path = target;
  else if (place === "hash" && target.includes("#")) path = `${target}?${qs}`;
  else {
    const at = target.indexOf("#");
    path = at < 0 ? `${target}?${qs}` : `${target.slice(0, at)}?${qs}${target.slice(at)}`;
  }
  return { ok: true, url: `${scheme}://${app}.${domain}${path}` };
}

// Von der Modellantwort zur Übergabe. `key` und `params` stammen aus der Modellausgabe, alles
// andere vom Server. `resolvers` (optional) bilden von der Host-App bekannte Kennungen auf die
// zentrale Kennung ab (z. B. customer: lokale Kundennummer → central_id); liefert ein Resolver
// null, fällt der Parameter weg (Pflichtparameter: Ablehnung). `from` kennzeichnet die Herkunft
// („tickets:T-1035"), die Ziel-App zeigt daraus „Vorbefüllt aus …".
//
// `nameResolvers` (optional): nennt das Modell statt einer Kennung einen NAMEN („PC-LAGER" statt
// g12), löst die Host-App ihn auf — nameResolvers[typ](text) → { key } (eindeutig) oder
// { candidates: [Namen …] } bzw. null (mehrdeutig/unbekannt). Eindeutig wird der Name zur Kennung
// und läuft durch dieselbe Prüfung; sonst kommt eine Rückfrage (error "clarify" mit message) statt
// einer Ablehnung der ganzen Übergabe.
async function resolveHandoff({ entries, exclude = "", key, params, description, from, domain, scheme, resolvers = {}, nameResolvers = {} }) {
  if (!isHandoffKey(key)) return fail("unknown_action");
  const hit = indexCatalog(entries, { exclude }).get(key);
  if (!hit) return fail("unknown_action");
  const { app, action } = hit;

  const input = isPlainObject(params) ? { ...params } : {};
  for (const [name, def] of Object.entries(action.params)) {
    const hook = nameResolvers[def.type];
    const type = PARAM_TYPES[def.type];
    const raw = input[name];
    if (typeof hook !== "function" || !type.strict || typeof raw !== "string" || !raw.trim() || type.re.test(raw.trim())) continue;
    const text = oneLine(raw, MAX_NAME_LOOKUP);
    let found = null;
    try {
      found = await hook(text, name);
    } catch {
      found = null;
    }
    if (found && typeof found.key === "string" && type.re.test(found.key)) {
      input[name] = found.key;
      continue;
    }
    const candidates = found && Array.isArray(found.candidates)
      ? found.candidates.filter((c) => typeof c === "string").map((c) => oneLine(c, 80)).filter(Boolean).slice(0, 5)
      : [];
    return { ok: false, error: "clarify", field: name, message: clarifyMessage(def.type, oneLine(raw, 80), candidates) };
  }

  let checked = validateParams(action, input);
  if (!checked.ok) return { ...checked, error: "invalid_params" };
  const values = { ...checked.values };
  for (const [name, def] of Object.entries(action.params)) {
    const hook = resolvers[def.type];
    if (typeof hook !== "function" || values[name] === undefined) continue;
    let mapped = null;
    try {
      mapped = await hook(values[name], name);
    } catch {
      mapped = null;
    }
    // Das Ergebnis läuft durch dieselbe Normalisierung wie ein Wert aus der Modellausgabe.
    const type = PARAM_TYPES[def.type];
    mapped = typeof mapped === "string" ? (type.strict ? mapped.trim() : oneLine(mapped)) : "";
    if (mapped && mapped.length <= type.max && (!type.re || type.re.test(mapped))) values[name] = mapped;
    else delete values[name];
  }
  for (const [name, def] of Object.entries(action.params)) {
    if (def.required && values[name] === undefined) return fail("invalid_params", name);
  }

  const extra = {};
  const fromMatch = typeof from === "string" ? FROM_RE.exec(from) : null;
  if (fromMatch && (APP_SLUGS.includes(fromMatch[1]) || fromMatch[1] === "assistant")) extra.from = from;
  const built = buildUrl({ app, action, values, extra, domain, scheme });
  if (!built.ok) return fail(built.error === "query_too_long" ? "too_long" : "url_failed");
  return {
    ok: true,
    body: {
      understood: true,
      kind: "handoff",
      app,
      action: key,
      title: action.title,
      description: scrubIds(oneLine(description, MAX_MODEL_DESCRIPTION)) || action.description,
      params: values,
      url: built.url,
    },
  };
}

// Antworttexte für den Chat, wenn eine Übergabe nicht zustande kommt.
const FAIL_MESSAGES = {
  unknown_action: "Diese Aktion kenne ich nicht. Bitte die Anfrage anders formulieren.",
  invalid_params: "Der Assistent hat ungültige oder zu lange Angaben vorgeschlagen. Bitte die Anfrage präziser formulieren.",
  too_long: "Die Angaben sind zu lang für eine Übergabe. Bitte kürzer fassen.",
  url_failed: "Die Übergabe konnte nicht vorbereitet werden.",
  clarify: "Welches meinst du genau? Bitte den Namen so angeben, wie er in der Dokumentation steht.",
};

// Rückfrage, wenn ein Name nicht eindeutig zu einer Kennung wird (resolveHandoff, nameResolvers).
const CLARIFY_WORDS = {
  device: ["Welches Gerät", "Ein Gerät"],
  customer: ["Welchen Kunden", "Einen Kunden"],
  ticket: ["Welches Ticket", "Ein Ticket"],
};
function clarifyMessage(type, text, candidates) {
  const [which, none] = CLARIFY_WORDS[type] || ["Welchen Eintrag", "Einen Eintrag"];
  if (candidates.length) return `${which} meinst du mit „${text}“? In Frage kommen: ${candidates.join(", ")}.`;
  return `${none} „${text}“ finde ich hier nicht. Bitte den Namen genau so angeben, wie er in der Dokumentation steht.`;
}

// Sammel-Katalog des angemeldeten Nutzers vom Kundenstamm (nach seinen Gruppen und Rechten
// gefiltert, lib/console/assistant-catalog.js dort). Nutzer und Gruppen reisen wie beim Fan-out als
// X-Console-Actor/-Groups (UTF-8-Bytes als Latin-1). Kurz gecacht je Nutzer + Gruppen; gleichzeitige
// Anfragen teilen sich einen Aufruf. Jeder Fehler (nicht eingerichtet, nicht erreichbar, kaputte
// Antwort) heißt „keine Fremd-Aktionen": forUser() liefert dann [] und wirft nie.
const CATALOG_TTL_MS = 60 * 1000;
const CATALOG_TIMEOUT_MS = 3000;
const CATALOG_MAX_ENTRIES = 500;
function createCatalogClient({ app = "", env = process.env, fetchImpl, ttlMs = CATALOG_TTL_MS, timeoutMs = CATALOG_TIMEOUT_MS, now = () => Date.now(), log = console } = {}) {
  const cache = new Map();
  const pending = new Map();
  const latin1 = (v) => Buffer.from(String(v || ""), "utf8").toString("latin1");
  const baseUrl = () => String(env.CUSTOMERS_URL || "http://customers:3000").replace(/\/+$/, "");
  let warned = false;

  async function load(username, groups) {
    const res = await serviceFetch("customers", `${baseUrl()}/api/internal/assistant-catalog`, {
      fetch: fetchImpl,
      env,
      iss: app || undefined,
      legacySecret: env.CUSTOMERS_INTERNAL_SECRET || "",
      timeoutMs,
      headers: { accept: "application/json", "X-Console-Actor": latin1(username), "X-Console-Groups": latin1(groups.join("|")) },
    });
    if (!res.ok) throw new Error(`customers antwortet mit HTTP ${res.status}`);
    const body = await res.json();
    return sanitizeCatalog(body && body.catalog);
  }

  async function forUser(username, groups = []) {
    const user = String(username || "").trim();
    const list = (Array.isArray(groups) ? groups : []).map((g) => String(g || "").trim()).filter(Boolean).sort();
    if (!user) return [];
    const key = JSON.stringify([user, list]);
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.entries;
    if (!pending.has(key)) {
      pending.set(key, load(user, list)
        .then((entries) => {
          if (cache.size >= CATALOG_MAX_ENTRIES && !cache.has(key)) cache.clear();
          cache.set(key, { entries, at: now() });
          warned = false;
          return entries;
        })
        .catch((err) => {
          if (!warned && log && typeof log.warn === "function") log.warn(`assistant-handoff (${app || "?"}): Sammel-Katalog nicht geladen — ${err && err.message}`);
          warned = true;
          return hit ? hit.entries : [];
        })
        .finally(() => pending.delete(key)));
    }
    return pending.get(key);
  }

  return { forUser, clear: () => cache.clear() };
}

module.exports = {
  SCHEMA, APP_SLUGS, PARAM_TYPES, MAX_ACTIONS_PER_APP, MAX_QUERY, MAX_TARGET, FAIL_MESSAGES,
  oneLine, scrubIds, validateAction, sanitizeCatalog, actionKey, isHandoffKey, indexCatalog, promptSection,
  validateParams, buildUrl, resolveHandoff, createCatalogClient, CATALOG_TTL_MS,
};
