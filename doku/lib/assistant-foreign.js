// Aktionen ANDERER Apps im doku-Assistenten (Paket P5). Die feste Aktionstabelle ASSISTANT_ACTIONS
// in server.js bleibt für die eigenen Aktionen zuständig; hier steht nur die Übergabe: der
// Assistent schlägt „Wissenseintrag anlegen", „Etikett drucken" o. Ä. vor, und der Mensch öffnet
// die Ziel-App mit vorbefüllten Feldern. Name und Parameter werden gegen den Sammel-Katalog
// geprüft (lib/assistant-handoff.js), die URL baut die Bibliothek aus App-Slug + DOMAIN — aus der
// Modellausgabe wird nie eine URL übernommen. Reine Funktionen, die Datenbank kommt als Funktion.
"use strict";

const H = require("./assistant-handoff");

const SELF = "doku";

const PROMPT_NOTE =
  "Bei Übergaben nennst du für params vom Typ Kunde die customer_id (Zahl) aus den Daten unten — " +
  "nie einen Namen, nie eine erfundene Zahl. Geräteschlüssel (g12, r7) nur, wenn sie in der Anfrage oder " +
  "unten als geöffnetes Gerät stehen; „dieses Gerät“ meint das geöffnete. Kennst du nur den Gerätenamen, " +
  "setze ihn als Wert ein — der Server löst ihn innerhalb des Kunden auf.\n\n";

// Abschnitt für den Systemprompt; leer, wenn der Browser keinen Katalog mitgeschickt hat.
function promptSection(entries) {
  const text = H.promptSection(entries, { exclude: SELF });
  return text ? text + PROMPT_NOTE : "";
}

// null = keine Übergabe (die Antwort geht den bisherigen Weg weiter). Sonst der fertige Antworttext
// für das Widget: eine Übergabe oder eine freundliche Ablehnung.
// centralIdOf(lokale Kundennummer) → zentrale Kennung | null; ein Fehler dort lässt den Kunden
// einfach weg. deviceByName(name) → { key } | { candidates } | null löst einen Gerätenamen innerhalb
// des Kunden im Blick auf (server.js); mehrdeutig oder unbekannt wird zur Rückfrage.
async function handoffResponse({ parsed, entries, domain, centralIdOf, deviceByName }) {
  if (!parsed || !parsed.understood || !H.isHandoffKey(parsed.action)) return null;
  const params = parsed.params && typeof parsed.params === "object" && !Array.isArray(parsed.params) ? parsed.params : {};
  const result = await H.resolveHandoff({
    entries, exclude: SELF, key: parsed.action, params, description: parsed.description, from: SELF, domain,
    resolvers: {
      customer: async (value) => {
        const id = Number(value);
        return Number.isInteger(id) && id > 0 && typeof centralIdOf === "function" ? centralIdOf(id) : null;
      },
    },
    nameResolvers: typeof deviceByName === "function" ? { device: deviceByName } : {},
  });
  if (result.ok) return result.body;
  return { understood: false, message: result.message || H.FAIL_MESSAGES[result.error] || H.FAIL_MESSAGES.unknown_action };
}

// Geöffnetes Gerät aus dem Seitenkontext (doku/public/device-page-ui.js): nur ein wohlgeformter
// Schlüssel und ein einzeiliger Name; ob es zum Kunden gehört, prüft der Aufrufer in der Datenbank.
const DEVICE_KEY_RE = /^[gr][1-9]\d{0,9}$/;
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

module.exports = { promptSection, handoffResponse, pageDevice, deviceContextText, SELF };
