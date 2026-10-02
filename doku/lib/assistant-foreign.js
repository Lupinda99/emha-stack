// Aktionen ANDERER Apps im doku-Assistenten (Paket P5). Die feste Aktionstabelle ASSISTANT_ACTIONS
// in server.js bleibt für die eigenen Aktionen zuständig; hier steht nur die Übergabe: der
// Assistent schlägt „Wissenseintrag anlegen", „Etikett drucken" o. Ä. vor, und der Mensch öffnet
// die Ziel-App mit vorbefüllten Feldern. Name und Parameter werden gegen den Sammel-Katalog
// geprüft (lib/assistant-handoff.js), die URL baut die Bibliothek aus App-Slug + DOMAIN — aus der
// Modellausgabe wird nie eine URL übernommen. Reine Funktionen, die Datenbank kommt als Funktion.
//
// Live-Check 2026-10-02 (Geräteakte FW-01, „Lege ein Ticket zu diesem Gerät an": Karte nur 5 von 17
// Mal): das Modell nennt das Gerät als Zahl aus device_id, als Name mit Typ („FW-01 (Firewall)"),
// als „dieses Gerät" oder groß geschrieben, den Kunden auch als Namen. deviceResolver() und
// pickByName() lösen das innerhalb des Kunden im Blick auf; fehlt der Kunde bei einer Aktion mit
// Gerät, gilt der Kunde im Blick.
"use strict";

const H = require("./assistant-handoff");

const SELF = "doku";

const PROMPT_NOTE =
  "Bei Übergaben nennst du für params vom Typ Kunde die customer_id (Zahl) aus den Daten unten — " +
  "nie eine erfundene Zahl. Geräteschlüssel sind Text: ein Gerät aus der Schrankliste unten (device_id=5) " +
  "hat den Schlüssel \"r5\"; ein geöffnetes Gerät steht unten mit seinem Schlüssel (z. B. \"g12\"), " +
  "„dieses Gerät“ meint das geöffnete. Kennst du nur den Gerätenamen, setze den Namen ohne Zusätze ein — " +
  "der Server löst ihn innerhalb des Kunden auf. Ticket zu einem Gerät: title = Gerätename und Problem in " +
  "wenigen Worten, text = das Problem aus der Anfrage (weglassen, wenn keins genannt ist).\n\n";

// Abschnitt für den Systemprompt; leer, wenn der Browser keinen Katalog mitgeschickt hat.
function promptSection(entries) {
  const text = H.promptSection(entries, { exclude: SELF });
  return text ? text + PROMPT_NOTE : "";
}

const DEVICE_KEY_RE = /^[gr][1-9]\d{0,9}$/;
const THIS_DEVICE_RE = /^(?:(?:dies|diese[mnrs]?|das|dem|den|aktuelle[mnrs]?|geöffnete[mnrs]?|offene[mnrs]?)\s+)+(?:gerät|geraet|device)$|^(?:this|current|open)\s+device$/i;
// Ein Schlüssel IM Text nur in Klammern oder hinter „Schlüssel"/„key" — „Router r2" ist ein Name.
const KEY_IN_TEXT_RE = /\(\s*([gr][1-9]\d{0,9})\s*\)|(?:geräteschlüssel|schlüssel|key)\s*:?\s*([gr][1-9]\d{0,9})(?![\w-])/i;
const MIN_PARTIAL = 3;

const normName = (s) => H.oneLine(s).toLowerCase().replace(/["'„“”‚‘’«»]/g, "").trim();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Steht `name` als eigenes Wort in `text`? „FW-01 (Firewall)" ja, „PC-LAGER" für „PC" nein.
function containsName(text, name) {
  const n = normName(name);
  if (n.length < 2) return false;
  return new RegExp(`(?:^|[\\s(),;:/\\[\\]])${escapeRe(n)}(?:$|[\\s(),;:/\\[\\]]|[.!?](?:\\s|$))`).test(normName(text));
}

// Treffer einer Namenssuche (Zeilen { key, name, exact } aus der Datenbank) → { key } | { candidates } | null.
// Eindeutig ist genau ein exakter Treffer oder — ohne exakten — genau ein Teiltreffer ab drei Zeichen.
// Gleichnamige Kandidaten bekommen ihren Schlüssel dazu, damit die Rückfrage unterscheidbar bleibt.
function pickByName(rows, text) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && typeof r.key === "string") : [];
  const exact = list.filter((r) => r.exact);
  if (exact.length === 1) return { key: exact[0].key };
  if (!exact.length && list.length === 1 && H.oneLine(text).length >= MIN_PARTIAL) return { key: list[0].key };
  const pool = exact.length ? exact : list;
  if (!pool.length) return null;
  const names = pool.map((r) => String(r.name || ""));
  return { candidates: pool.map((r, i) => (names.filter((n) => n === names[i]).length > 1 ? `${names[i]} (${r.key})` : names[i])) };
}

// Gerät aus der Modellangabe (ein Text, assistant-handoff.js probiert Varianten): „dieses Gerät", der
// Schlüssel oder Name des geöffneten Geräts, eine Zahl (device_id aus der Schrankliste oder die Zahl des
// geöffneten Schlüssels), ein Schlüssel in Klammern, sonst die Namenssuche im Kunden. null, wenn es
// nichts aufzulösen gibt (kein Kunde im Blick).
function deviceResolver({ openDevice = null, byName = null, byNumber = null } = {}) {
  const open = openDevice && typeof openDevice.key === "string" && DEVICE_KEY_RE.test(openDevice.key) ? openDevice : null;
  if (!open && typeof byName !== "function" && typeof byNumber !== "function") return null;
  const openName = open ? normName(open.name) : "";
  return async (value) => {
    const text = H.oneLine(value, 120);
    if (!text) return null;
    const low = text.toLowerCase();
    if (open && (THIS_DEVICE_RE.test(text) || low === open.key || (openName && normName(text) === openName))) return { key: open.key };
    if (/^\d{1,10}$/.test(text)) {
      if (open && open.key.slice(1) === text) return { key: open.key };
      return typeof byNumber === "function" ? byNumber(Number(text)) : null;
    }
    if (DEVICE_KEY_RE.test(low)) return { key: low };
    const keyed = KEY_IN_TEXT_RE.exec(text);
    if (keyed) return { key: (keyed[1] || keyed[2]).toLowerCase() };
    if (open && openName && containsName(text, open.name)) return { key: open.key };
    return typeof byName === "function" ? byName(text) : null;
  };
}

// Eine Aktion mit Gerät UND Kunde, bei der das Modell keinen Kunden nennt: der Kunde im Blick (das
// Gerät wird ohnehin nur dort gesucht). Ein genannter Kunde bleibt, wie er ist.
function withScopeCustomer(action, params, scopeCustomerId) {
  if (!Number.isInteger(scopeCustomerId) || scopeCustomerId <= 0) return params;
  const defs = Object.entries(action.params);
  const customer = defs.find(([, d]) => d.type === "customer");
  if (!customer || !defs.some(([, d]) => d.type === "device") || params[customer[0]] !== undefined) return params;
  return { ...params, [customer[0]]: String(scopeCustomerId) };
}

// null = keine Übergabe (die Antwort geht den bisherigen Weg weiter). Sonst der fertige Antworttext
// für das Widget: eine Übergabe oder eine freundliche Ablehnung.
// Datenbank als Funktionen (server.js), jede optional:
//   centralIdOf(lokale Kundennummer) → zentrale Kennung | null (ein Fehler dort lässt den Kunden weg)
//   customerByName(text)  → { key: lokale Nummer } | { candidates } | null
//   deviceByName(text)    → { key } | { candidates } | null   (nur im Kunden im Blick)
//   deviceByNumber(n)     → { key } | null                    (device_id → r<n>, sonst g<n>)
//   deviceOfCustomer(key) → key | null                        (gehört der Schlüssel zum Kunden im Blick?)
// `log` (optional, z. B. console): abgelehnte und angepasste Vorschläge mit Feldnamen, nie Werten.
async function handoffResponse({
  parsed, entries, domain, centralIdOf, customerByName, deviceByName, deviceByNumber, deviceOfCustomer,
  openDevice = null, scopeCustomerId = null, log = null,
}) {
  if (!parsed || !parsed.understood || !H.isHandoffKey(parsed.action)) return null;
  const rawParams = parsed.params && typeof parsed.params === "object" && !Array.isArray(parsed.params) ? parsed.params : {};
  const hit = H.indexCatalog(entries, { exclude: SELF }).get(parsed.action);
  const params = hit ? withScopeCustomer(hit.action, H.normalizeParams(hit.action, rawParams), scopeCustomerId) : rawParams;
  const nameResolvers = {};
  const deviceHook = deviceResolver({ openDevice, byName: deviceByName, byNumber: deviceByNumber });
  if (deviceHook) nameResolvers.device = deviceHook;
  if (typeof customerByName === "function") nameResolvers.customer = customerByName;
  const result = await H.resolveHandoff({
    entries, exclude: SELF, key: parsed.action, params, description: parsed.description, from: SELF, domain,
    resolvers: {
      customer: async (value) => {
        if (typeof centralIdOf !== "function") return null;
        let id = /^\d{1,10}$/.test(value) ? Number(value) : null;
        if (id === null && typeof customerByName === "function") {
          const found = await customerByName(value);
          id = found && typeof found.key === "string" && /^\d{1,10}$/.test(found.key) ? Number(found.key) : null;
        }
        return Number.isInteger(id) && id > 0 ? centralIdOf(id) : null;
      },
      ...(typeof deviceOfCustomer === "function" ? { device: (key) => deviceOfCustomer(key) } : {}),
    },
    nameResolvers,
  });
  if (result.ok) {
    const a = result.adjusted;
    if (log && a && (a.truncated.length || a.dropped.length || a.named.length)) {
      log.info(`doku: Assistent-Übergabe angepasst ${JSON.stringify({ action: parsed.action, truncated: a.truncated, dropped: a.dropped, named: a.named })}`);
    }
    return result.body;
  }
  if (log) log.warn(`doku: Assistent-Übergabe abgelehnt ${JSON.stringify(H.rejectionInfo({ key: parsed.action, params: rawParams, result }))}`);
  return { understood: false, message: result.message || H.FAIL_MESSAGES[result.error] || H.FAIL_MESSAGES.unknown_action };
}

// Geöffnetes Gerät aus dem Seitenkontext (doku/public/device-page-ui.js): nur ein wohlgeformter
// Schlüssel und ein einzeiliger Name; ob es zum Kunden gehört, prüft der Aufrufer in der Datenbank.
function pageDevice(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const key = typeof raw.key === "string" ? raw.key.trim() : "";
  if (!DEVICE_KEY_RE.test(key)) return null;
  return { key, name: H.oneLine(raw.name, 120) };
}

// Prompt-Zeile zum geöffneten Gerät (nur nach der Prüfung im Aufrufer).
function deviceContextText(device) {
  return device ? `\nGeöffnetes Gerät: ${device.name || "(ohne Namen)"} — Geräteschlüssel ${device.key}\n` : "";
}

module.exports = { promptSection, handoffResponse, pageDevice, deviceContextText, deviceResolver, pickByName, containsName, SELF };
