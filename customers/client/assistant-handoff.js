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
const MAX_LABEL = 40;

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

// `label` (optional): wie das Feld in der Ziel-App heißt („Beschreibung“) — die Karte sagt damit, was
// vorbefüllt wird. Ohne Angabe gilt DEFAULT_LABELS/TYPE_LABELS unten.
function validateParamDef(def) {
  if (!isPlainObject(def)) return null;
  const type = typeof def.type === "string" && Object.prototype.hasOwnProperty.call(PARAM_TYPES, def.type) ? def.type : null;
  if (!type) return null;
  if (def.required !== undefined && typeof def.required !== "boolean") return null;
  if (def.hint !== undefined && typeof def.hint !== "string") return null;
  const out = { type, required: def.required === true, hint: oneLine(def.hint, MAX_HINT) };
  if (def.label !== undefined) {
    if (typeof def.label !== "string") return null;
    const label = oneLine(def.label);
    if (!label || label.length > MAX_LABEL) return null;
    out.label = label;
  }
  return out;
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
      const type = PARAM_TYPES[def.type];
      const max = type.strict ? "" : `, höchstens ${type.max} Zeichen`;
      return `${name} (${def.required ? "Pflicht" : "optional"}, ${TYPE_WORDS[def.type]}${max}${hint})`;
    });
    lines.push(`- ${key} — ${action.title}: ${action.description} params: ${params.length ? params.join("; ") : "keine"}`);
  }
  if (!lines.length) return "";
  return (
    "Aktionen ANDERER Apps (Übergabe): Du schlägst sie nur vor — der Mensch öffnet die andere App und " +
    "bestätigt dort selbst. Nenne als \"action\" den vollen Namen \"app.aktion\" und fülle nur die " +
    "genannten params mit genau diesen Namen — jeder Wert eine einfache Zeichenkette (Einzeiler, kein " +
    "Objekt, keine Liste, keine URL), Titel ohne angehängten Trenner:\n" +
    lines.join("\n") +
    "\n"
  );
}

function fail(error, field) {
  return field ? { ok: false, error, field } : { ok: false, error };
}

// --- Modellantwort → JSON (Live-Check 2026-10-02) ------------------------------------------------------
// Haiku umschließt die Antwort trotz „kein Markdown" oft mit ```json-Zäunen, schreibt Text davor oder
// danach, lässt rohe Zeilenumbrüche oder Anführungszeichen in Zeichenketten stehen, setzt ein Komma
// zu viel — oder wird bei max_tokens mitten im Text abgeschnitten. extractModelJson() nimmt das erste
// Objekt ab „{" und repariert genau diese Fälle zeichenweise (Zustand: Schlüssel/Wert/Liste), bevor
// JSON.parse prüft. Jeder Fehler ergibt null, nie eine Ausnahme (Bauregel 17).
//   parseModelJson(raw)     → vollständiges Objekt oder null (für eigene Aktionen: nie eine Teilantwort)
//   parseAssistantJson(raw) → wie oben, zusätzlich eine ABGESCHNITTENE Übergabe („app.aktion" mit
//                             Parametern): sie ist nur Vorbefüllung, der Mensch prüft sie in der Ziel-App.
const JSON_ESCAPES = { "\n": "\\n", "\r": "\\r", "\t": "\\t", "\b": "\\b", "\f": "\\f" };
// Am Schnitt bleibt nur ein vollständiges Wort-Literal; eine Zahl könnte länger gewesen sein.
const CUT_BARE_VALUE_RE = /^(?:true|false|null)$/;
const MAX_JSON_STARTS = 5;

// Beendet das Anführungszeichen an Stelle j-1 die Zeichenkette? Nach einem Schlüssel folgt „:",
// nach einem Wert „,", „}" oder „]" (nach dem Komma der nächste Schlüssel oder Wert). Alles andere
// ist ein Anführungszeichen IM Text („Fehler "Zugriff verweigert"").
// "comma": der Wert endet hier, aber das Komma fehlt (dahinter steht gleich der nächste Schlüssel).
const NEXT_KEY_RE = /^"[A-Za-z_][A-Za-z0-9_ -]{0,40}"\s*:/;
function closesString(text, j, isKey) {
  while (j < text.length && /\s/.test(text[j])) j++;
  if (j >= text.length) return true;
  const c = text[j];
  if (isKey) return c === ":";
  if (c === "}" || c === "]") return true;
  if (c === '"' && /\s/.test(text[j - 1]) && NEXT_KEY_RE.test(text.slice(j, j + 48))) return "comma";
  if (c !== ",") return false;
  j++;
  while (j < text.length && /\s/.test(text[j])) j++;
  return j >= text.length || /["{}[\]\-0-9tfn]/.test(text[j]);
}

// Ein Objekt ab text[start] („{"): liefert den reparierten Text und ob er abgeschnitten war.
function scanJson(text, start) {
  let out = "";
  const stack = [];
  let inStr = false;
  let isKey = false;
  let esc = false;
  let repaired = false;
  const top = () => stack[stack.length - 1];
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    const t = top();
    if (inStr) {
      if (esc) { esc = false; out += c; continue; }
      if (c === "\\") { esc = true; out += c; continue; }
      if (c === '"') {
        const closes = closesString(text, i + 1, isKey);
        if (closes === "comma" && t.close === "}") {
          inStr = false;
          out += '",';
          t.state = "key";
          repaired = true;
        } else if (closes) {
          inStr = false;
          out += c;
          t.state = isKey ? "colon" : "comma";
        } else {
          out += '\\"';
          repaired = true;
        }
        continue;
      }
      const code = c.charCodeAt(0);
      if (code < 0x20) {
        out += JSON_ESCAPES[c] || "\\u" + code.toString(16).padStart(4, "0");
        repaired = true;
        continue;
      }
      out += c;
      continue;
    }
    if (c === "{" || c === "[") {
      if (t) t.state = "child";
      stack.push({ close: c === "{" ? "}" : "]", state: c === "{" ? "key" : "value", keyStart: -1, bareStart: -1 });
      out += c;
      continue;
    }
    if (c === "}" || c === "]") {
      if (!t || t.close !== c) return null;
      const trimmed = out.replace(/\s+$/, "");
      if (trimmed.endsWith(",")) { out = trimmed.slice(0, -1); repaired = true; }
      out += c;
      stack.pop();
      if (!stack.length) return { out, truncated: false, repaired };
      top().state = "comma";
      continue;
    }
    if (/\s/.test(c)) {
      if (t.state === "bare") t.state = "comma";
      out += c;
      continue;
    }
    if (c === '"') {
      isKey = t.close === "}" && t.state === "key";
      if (isKey) t.keyStart = out.length;
      inStr = true;
      out += c;
      continue;
    }
    if (c === ":") { if (t.state === "colon") t.state = "value"; out += c; continue; }
    if (c === ",") { t.state = t.close === "}" ? "key" : "value"; out += c; continue; }
    if (t.state === "value") { t.state = "bare"; t.bareStart = out.length; }
    out += c;
  }
  if (!stack.length) return null;
  // Abgeschnitten: offene Zeichenkette schließen (ein halber Schlüssel fällt weg), halbe Werte und
  // Schlüssel ohne Wert entfernen, dann alle offenen Klammern schließen.
  // Eine Kennung darf dabei nie zu einer ANDEREN, gültigen werden (Review Welle E: „1035" → „103",
  // "g12" → "g1"): eine abgeschnittene Zeichenkette endet auf „…" (Freitext zeigt den Schnitt, eine
  // Kennung passt nicht mehr auf ihr Muster), eine abgeschnittene Zahl fällt ganz weg.
  if (inStr) {
    const t = top();
    if (isKey) {
      out = out.slice(0, t.keyStart);
      t.state = "key";
    } else {
      if (esc) out = out.slice(0, -1);
      const partial = /(\\+)u[0-9a-fA-F]{0,3}$/.exec(out);
      if (partial && partial[1].length % 2 === 1) out = out.slice(0, partial.index + partial[1].length - 1);
      out += '…"';
      t.state = "comma";
    }
  }
  while (stack.length) {
    const t = top();
    if (t.state === "bare") {
      const token = out.slice(t.bareStart).trim();
      if (!CUT_BARE_VALUE_RE.test(token)) out = t.close === "}" ? out.slice(0, t.keyStart) : out.slice(0, t.bareStart);
    } else if (t.close === "}" && (t.state === "colon" || t.state === "value")) {
      out = out.slice(0, t.keyStart);
    }
    out = out.replace(/[\s,]+$/, "") + t.close;
    stack.pop();
    if (stack.length) top().state = "comma";
  }
  return { out, truncated: true, repaired: true };
}

// { value, truncated, repaired } oder null. Zäune fallen überall weg; findet sich am ersten „{" kein
// Objekt (Klammern in der Vorrede), wird das nächste versucht.
function extractModelJson(raw) {
  if (typeof raw !== "string") return null;
  const text = raw.replace(/```[A-Za-z0-9_-]*/g, " ");
  let at = text.indexOf("{");
  for (let n = 0; at >= 0 && n < MAX_JSON_STARTS; n++) {
    const scanned = scanJson(text, at);
    if (scanned) {
      try {
        const value = JSON.parse(scanned.out);
        if (isPlainObject(value)) return { value, truncated: scanned.truncated, repaired: scanned.repaired };
      } catch {
        // nächster Anfang
      }
    }
    at = text.indexOf("{", at + 1);
  }
  return null;
}

function parseModelJson(raw) {
  const r = extractModelJson(raw);
  return r && !r.truncated ? r.value : null;
}

// `info` (optional) erfährt, ob abgeschnitten/repariert wurde — für das Protokoll.
function parseAssistantJson(raw, info) {
  const r = extractModelJson(raw);
  if (isPlainObject(info)) {
    info.truncated = !!(r && r.truncated);
    info.repaired = !!(r && r.repaired);
  }
  if (!r) return null;
  if (!r.truncated) return r.value;
  const v = r.value;
  return v.understood === true && isHandoffKey(v.action) && isPlainObject(v.params) && Object.keys(v.params).length ? v : null;
}

// Für das Protokoll: die FORM einer nicht verwertbaren Antwort, nie ihr Inhalt (Kundendaten).
function describeModelText(raw) {
  const s = typeof raw === "string" ? raw : "";
  const r = extractModelJson(s);
  return {
    length: s.length,
    fenced: s.includes("```"),
    prose: /^\s*[^\s{`]/.test(s),
    json: r ? (r.truncated ? "truncated" : "ok") : s.includes("{") ? "invalid" : "none",
  };
}

// --- Parameter einer Übergabe: Aliasnamen, Aufräumen, Kürzen ----------------------------------------------
// Das Modell nennt Felder gern anders als der Katalog (deviceKey, customer_id, description, subject,
// Betreff) oder verpackt Werte ({ id, name }, Listen). normalizeParams() bildet das auf die
// Katalognamen ab; alles andere fällt weg. Idempotent.
const PARAM_ALIASES = {
  title: ["titel", "subject", "betreff", "headline", "ueberschrift", "überschrift"],
  text: ["description", "beschreibung", "body", "content", "inhalt", "details", "problem", "notes", "notiz"],
};
const TYPE_ALIASES = {
  customer: ["kunde", "client"],
  device: ["geraet", "gerät", "asset"],
  ticket: ["vorgang"],
};
const ALIAS_SUFFIXES = ["", "id", "key", "name", "number", "nr", "nummer", "label", "ref"];
const normKey = (k) => String(k).toLowerCase().replace(/[\s_-]+/g, "");

function aliasesOf(name, def) {
  const n = normKey(name);
  const own = ALIAS_SUFFIXES.map((s) => n + s);
  return new Set([...own, ...(PARAM_ALIASES[name] || []), ...(TYPE_ALIASES[def.type] || [])].map(normKey));
}

// Ein Wert aus der Modellausgabe als Zeichenkette (oder undefined). Objekte: key/id/… (strenge
// Typen) bzw. text/value/… (Freitext); Listen: Freitext verbunden, strenge Typen nur mit genau einem Wert.
function plainValue(v, strict) {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) {
    const items = v.map((x) => plainValue(x, strict)).filter((x) => typeof x === "string" && x.trim());
    if (strict) return items.length === 1 ? items[0] : undefined;
    return items.length ? items.join("; ") : undefined;
  }
  if (isPlainObject(v)) {
    const keys = strict ? ["key", "id", "number", "nr", "name", "label"] : ["text", "value", "title", "name", "label"];
    for (const k of keys) {
      if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
      const inner = v[k];
      if (typeof inner === "string" || (typeof inner === "number" && Number.isFinite(inner))) return String(inner);
    }
  }
  return undefined;
}

function strictMatches(type, value) {
  if (typeof value !== "string") return false;
  const t = value.trim();
  return PARAM_TYPES[type].re.test(type === "device" ? t.toLowerCase() : t);
}

function normalizeParams(action, raw) {
  const input = isPlainObject(raw) ? raw : {};
  const keys = Object.keys(input);
  const out = {};
  for (const [name, def] of Object.entries(action.params)) {
    const strict = PARAM_TYPES[def.type].strict;
    const aliases = aliasesOf(name, def);
    const candidates = [];
    if (Object.prototype.hasOwnProperty.call(input, name)) candidates.push(input[name]);
    for (const k of keys) {
      if (k === name || Object.prototype.hasOwnProperty.call(action.params, k) || !aliases.has(normKey(k))) continue;
      candidates.push(input[k]);
    }
    const values = candidates.map((v) => plainValue(v, strict)).filter((v) => typeof v === "string" && v.trim());
    if (!values.length) continue;
    out[name] = strict ? values.find((v) => strictMatches(def.type, v)) || values[0] : values[0];
  }
  return out;
}

// Markdown hat in einem Einzeiler nichts zu suchen (**fett**, `code`, ## Überschrift, [Text](url)).
function stripMarkdown(value) {
  return String(value == null ? "" : value)
    .replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, "$1 ($2)")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/(^|[\s(])\*(?!\s)([^*\n]+?)\*(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/`([^`\n]*)`/g, "$1")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/\*\*|__/g, "");
}

// Trenner am Anfang oder Ende („Firewall FW-01 -") und Markdown fallen weg.
const EDGE_SEPARATORS_START = /^[\s\-–—:;,|/*•]+/;
const EDGE_SEPARATORS_END = /[\s\-–—:;,|/*•]+$/;
function tidyText(value) {
  return oneLine(stripMarkdown(value)).replace(EDGE_SEPARATORS_START, "").replace(EDGE_SEPARATORS_END, "");
}

// Auf höchstens `max` Zeichen, an einer Wortgrenze, mit „…".
function shorten(value, max) {
  const s = String(value);
  if (s.length <= max) return s;
  let cut = s.slice(0, Math.max(1, max - 1));
  const space = cut.lastIndexOf(" ");
  if (space > max * 0.6) cut = cut.slice(0, space);
  return cut.replace(EDGE_SEPARATORS_END, "") + "…";
}

// Parameter gegen das Schema der Aktion. Unbekannte Felder fallen weg, ein zu langer Wert wird
// abgelehnt (nie gekürzt: eine halbe Kundenkennung wäre eine falsche).
// `lenient` (Übergaben, Live-Check 2026-10-02): Freitext wird aufgeräumt und an der Grenze gekürzt,
// ein ungültiger OPTIONALER Wert fällt weg (`adjusted` sagt welche) — Pflichtfelder bleiben Pflicht,
// strenge Kennungen werden nie gekürzt.
function validateParams(action, raw, { lenient = false } = {}) {
  const input = isPlainObject(raw) ? raw : {};
  const values = {};
  const adjusted = { truncated: [], dropped: [] };
  const reject = (error, name, def) => {
    if (!lenient || def.required) return fail(error, name);
    adjusted.dropped.push(name);
    return null;
  };
  for (const [name, def] of Object.entries(action.params)) {
    const v = Object.prototype.hasOwnProperty.call(input, name) ? input[name] : undefined;
    if (v === undefined || v === null || v === "") {
      if (def.required) return fail("required", name);
      continue;
    }
    let s;
    if (typeof v === "string") s = v;
    else if (typeof v === "number" && Number.isFinite(v)) s = String(v);
    else {
      const r = reject("invalid", name, def);
      if (r) return r;
      continue;
    }
    const type = PARAM_TYPES[def.type];
    if (type.strict) {
      s = s.trim();
      if (def.type === "device") s = s.toLowerCase();
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]/.test(s) || !type.re.test(s) || s.length > type.max) {
        const r = reject("invalid", name, def);
        if (r) return r;
        continue;
      }
    } else {
      s = lenient ? tidyText(s) : oneLine(s);
      if (s.length > type.max) {
        if (!lenient) return fail("too_long", name);
        s = shorten(s, type.max);
        adjusted.truncated.push(name);
      }
    }
    if (!s) {
      if (def.required) return fail("required", name);
      continue;
    }
    values[name] = s;
  }
  return lenient ? { ok: true, values, adjusted } : { ok: true, values };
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

// Namens-Varianten für die Auflösung: das Modell schreibt „FW-01 (Firewall)", „Firewall FW-01",
// „FW-02, Rack B" oder „SW-CORE-01 – Core-Switch". Der volle Text und der Text ohne Klammern dürfen
// Kandidaten für eine Rückfrage liefern; Teile (Klammerinhalt, Abschnitte, Wörter mit Ziffer) zählen
// nur, wenn sie GENAU eine Kennung ergeben.
const QUOTE_EDGES = /^[\s"'„“”‚‘’«»,;:–—-]+|[\s"'„“”‚‘’«»,;:–—-]+$/g;
const MAX_VARIANTS = 8;
function nameVariants(text) {
  const full = oneLine(text, MAX_NAME_LOOKUP);
  const out = [];
  const add = (value, exactOnly) => {
    const s = oneLine(value).replace(QUOTE_EDGES, "");
    if (s && !out.some((o) => o.text === s)) out.push({ text: s, exactOnly });
  };
  add(full, false);
  add(full.replace(/\([^)]*\)|\[[^\]]*\]/g, " "), false);
  for (const m of full.matchAll(/\(([^)]*)\)/g)) add(m[1], true);
  for (const part of full.split(/\s*[,;/|]\s*|\s+[–—-]\s+|\s*\(|\)\s*/)) add(part, true);
  for (const word of full.split(/[\s,;/|()]+/)) if (/\d/.test(word) && word.length >= 2) add(word, true);
  return out.slice(0, MAX_VARIANTS);
}

// Ein Name → Kennung über den Haken der Host-App. { key } (eindeutig), sonst { candidates }.
async function lookupName(hook, text, field, type) {
  const re = PARAM_TYPES[type].re;
  let candidates = [];
  for (const variant of nameVariants(text)) {
    let found = null;
    try {
      found = await hook(variant.text, field);
    } catch {
      found = null;
    }
    if (found && typeof found.key === "string") {
      const key = type === "device" ? found.key.trim().toLowerCase() : found.key.trim();
      if (re.test(key)) return { key, candidates: [] };
    }
    if (!variant.exactOnly && !candidates.length && found && Array.isArray(found.candidates)) {
      candidates = found.candidates.filter((c) => typeof c === "string").map((c) => oneLine(c, 80)).filter(Boolean).slice(0, 5);
    }
  }
  return { key: null, candidates };
}

// Wie die Felder in der Ziel-App heißen (Karte „Vorbefüllt: …"), wenn der Katalog nichts sagt.
const DEFAULT_LABELS = { title: "Titel", text: "Text" };
const TYPE_LABELS = { string: "Text", text: "Text", customer: "Kunde", ticket: "Ticket", device: "Gerät" };
const labelOf = (name, def) => def.label || DEFAULT_LABELS[name] || TYPE_LABELS[def.type];

// Behauptet der Modelltext eine Vorbefüllung, gilt der Katalogtext — was vorbefüllt wird, sagt die
// Karte selbst (prefilled), nicht das Modell.
const PREFILL_CLAIM_RE = /vorbef[üu]ll|vorausgef[üu]ll|vorbeleg|ausgef[üu]llt/i;

// Von der Modellantwort zur Übergabe. `key` und `params` stammen aus der Modellausgabe, alles
// andere vom Server. `resolvers` (optional) bilden von der Host-App bekannte Kennungen auf die
// zentrale Kennung ab (z. B. customer: lokale Kundennummer → central_id); liefert ein Resolver
// null, fällt der Parameter weg (Pflichtparameter: Ablehnung). `from` kennzeichnet die Herkunft
// („tickets:T-1035"), die Ziel-App zeigt daraus „Vorbefüllt aus …"; als Funktion bekommt sie die
// geprüften Werte (from(values) → Text).
//
// `nameResolvers` (optional): nennt das Modell statt einer Kennung einen NAMEN („PC-LAGER" statt
// g12), löst die Host-App ihn auf — nameResolvers[typ](text) → { key } (eindeutig) oder
// { candidates: [Namen …] } bzw. null (mehrdeutig/unbekannt). Probiert werden Varianten des Namens
// (nameVariants). Eindeutig wird der Name zur Kennung; mehrdeutig kommt eine Rückfrage (error
// "clarify"); unbekannt fragt ein Pflichtfeld nach, ein optionales fällt mit Hinweis (body.notice) weg.
//
// Tolerant seit dem Live-Check 2026-10-02 (Übergaben sind Vorbefüllung): Aliasnamen und verpackte
// Werte (normalizeParams), Freitext gekürzt statt abgelehnt, ungültige optionale Werte fallen weg,
// eine zu lange Adresse wird durch Kürzen der Freitexte passend. `adjusted` im Ergebnis (nicht in
// body) nennt die Feldnamen für das Protokoll.
async function resolveHandoff({ entries, exclude = "", key, params, description, from, domain, scheme, resolvers = {}, nameResolvers = {} }) {
  if (!isHandoffKey(key)) return fail("unknown_action");
  const hit = indexCatalog(entries, { exclude }).get(key);
  if (!hit) return fail("unknown_action");
  const { app, action } = hit;

  const input = normalizeParams(action, params);
  const adjusted = { truncated: [], dropped: [], named: [] };
  const notices = [];
  const notFound = (name, def, raw) => notices.push(`${labelOf(name, def)} „${oneLine(raw, 60)}“ habe ich nicht zugeordnet – bitte im Formular wählen.`);

  for (const [name, def] of Object.entries(action.params)) {
    const raw = input[name];
    if (!PARAM_TYPES[def.type].strict || typeof raw !== "string" || !raw.trim() || strictMatches(def.type, raw)) continue;
    const hook = nameResolvers[def.type];
    if (typeof hook !== "function") continue; // validateParams entscheidet (optional: fällt weg)
    const found = await lookupName(hook, raw, name, def.type);
    if (found.key) {
      input[name] = found.key;
      adjusted.named.push(name);
      continue;
    }
    if (found.candidates.length || def.required) {
      return { ok: false, error: "clarify", field: name, message: clarifyMessage(def.type, oneLine(raw, 80), found.candidates) };
    }
    delete input[name];
    adjusted.dropped.push(name);
    notFound(name, def, raw);
  }

  const checked = validateParams(action, input, { lenient: true });
  if (!checked.ok) return { ...checked, error: "invalid_params" };
  const values = { ...checked.values };
  adjusted.truncated.push(...checked.adjusted.truncated);
  for (const name of checked.adjusted.dropped) {
    adjusted.dropped.push(name);
    notFound(name, action.params[name], input[name]);
  }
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
  let origin = from;
  if (typeof from === "function") {
    try {
      origin = from({ ...values });
    } catch {
      origin = null;
    }
  }
  const fromMatch = typeof origin === "string" ? FROM_RE.exec(origin) : null;
  if (fromMatch && (APP_SLUGS.includes(fromMatch[1]) || fromMatch[1] === "assistant")) extra.from = origin;
  let built = buildUrl({ app, action, values, extra, domain, scheme });
  // Zu lang für die Adresse: die Freitexte anteilig kürzen, bis es passt (nie eine Kennung).
  const encoded = (obj) => Object.entries(obj).reduce((sum, [k, v]) => sum + encodeURIComponent(k).length + encodeURIComponent(v).length + 2, 0);
  for (let round = 0; !built.ok && built.error === "query_too_long" && round < 8; round++) {
    const free = Object.keys(values).filter((n) => !PARAM_TYPES[action.params[n].type].strict && values[n].length > 24);
    if (!free.length) break;
    const freeLength = encoded(Object.fromEntries(free.map((n) => [n, values[n]])));
    const over = encoded(values) + encoded(extra) - MAX_QUERY;
    const ratio = Math.max(0.1, ((freeLength - over) / freeLength) * 0.95);
    for (const name of free) {
      values[name] = shorten(values[name], Math.max(24, Math.floor(values[name].length * ratio)));
      if (!adjusted.truncated.includes(name)) adjusted.truncated.push(name);
    }
    built = buildUrl({ app, action, values, extra, domain, scheme });
  }
  if (!built.ok) return fail(built.error === "query_too_long" ? "too_long" : "url_failed");

  let text = scrubIds(tidyText(oneLine(description, MAX_MODEL_DESCRIPTION)));
  if (!text || PREFILL_CLAIM_RE.test(text)) text = action.description;
  const body = {
    understood: true,
    kind: "handoff",
    app,
    action: key,
    title: action.title,
    description: text,
    params: values,
    prefilled: [...new Set(Object.keys(action.params).filter((n) => values[n] !== undefined).map((n) => labelOf(n, action.params[n])))],
    url: built.url,
  };
  if (notices.length) body.notice = notices.join(" ");
  return { ok: true, body, adjusted };
}

// Für das Protokoll eines abgelehnten Vorschlags: Aktion, Grund und FELDNAMEN — nie Werte (sie
// können Kundendaten tragen). Feldnamen, die nicht wie Bezeichner aussehen, werden zu „?".
const LOG_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,30}$/;
function rejectionInfo({ key, params, result } = {}) {
  const safe = (k) => (typeof k === "string" && LOG_FIELD_RE.test(k) ? k : "?");
  const action = isHandoffKey(key) || (typeof key === "string" && NAME_RE.test(key)) ? key : "?";
  const info = { action, reason: (result && typeof result.error === "string" && LOG_FIELD_RE.test(result.error) && result.error) || "?" };
  if (result && result.field) info.field = safe(result.field);
  info.fields = isPlainObject(params) ? Object.keys(params).slice(0, 12).map(safe) : [];
  return info;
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
  extractModelJson, parseModelJson, parseAssistantJson, describeModelText,
  normalizeParams, stripMarkdown, tidyText, shorten, nameVariants, rejectionInfo,
};
