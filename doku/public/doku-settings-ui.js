// doku-settings-ui.js — Dokumentations-Einstellungen (Vereinfachung Welle 2, Paket P; ersetzt „Datenpflege").
//
// Eine Reiterzeile unter dem Kopf mit allem, was die Struktur der Dokumentation einstellt: Asset-Typen · Geräte-Vorlagen ·
// Fristen-Erinnerungen. Die Seiten selbst sind die bisherigen Ansichten (renderAssetTypesView, renderTemplates,
// mountFristenEinstellungenCard); sie bekommen Kopf und Reiter von außen wie die RMM-Einstellungen (withRmmAdmin) und
// brauchen dafür keine eigene Änderung. Adressen: #/einstellungen/asset-typen · /vorlagen · /fristen
// (alt: #/datenpflege/…, #/verwaltung/… — nav-map.js leitet um).
//
// Der Kopf kommt aus dokuSettingsHead (DK-06): Pfad „Dokumentations-Einstellungen › Bereich“, H1 = Name des Bereichs,
// Einleitung; vorher bog ensureDokuSettings ihn nach dem Rendern per DOM zurecht.

const DOKU_SETTINGS_ITEMS = [
  { key: "asset-typen", label: "Asset-Typen", intro: "Arten von Dokumentationseinträgen, ihre Felder und Ablaufdaten — ein Typ gilt für alle Kunden.", render: () => renderAssetTypesView() },
  { key: "vorlagen", label: "Geräte-Vorlagen", intro: "Wiederverwendbare Hardware-Vorlagen für neue Geräte und Schrankeinbauten.", render: () => renderTemplates() },
  { key: "fristen", label: "Fristen-Erinnerungen", intro: "Wie früh vor einer Frist erinnert wird, je Fristart.", render: () => renderFristenEinstellungen() },
];

let dokuSettingsActive = null;
let dokuSettingsObserver = null;
let dokuSettingsNavEl = null;
let dokuSettingsNavKey = "";

function dokuSettingsNavHtml(key) {
  const tab = (i) => `<a class="tab-btn${i.key === key ? " active" : ""}" href="#/einstellungen/${i.key}"${i.key === key ? ' aria-current="page"' : ""}>${escapeHtml(i.label)}</a>`;
  return `<nav class="tabs mb-4" aria-label="Dokumentations-Einstellungen">${DOKU_SETTINGS_ITEMS.map(tab).join("")}</nav>`;
}

// Kopf einer Einstellungsseite: Pfad, H1 (= Name des Bereichs, so heißt auch der Reiter), Einleitung des Bereichs,
// wenn die Seite keine eigene mitbringt. Der Tab-Titel nennt den Bereich: „Asset-Typen · Dokumentations-Einstellungen“.
function dokuSettingsHead(key, { intro, introHtml, actions = "" } = {}) {
  const item = DOKU_SETTINGS_ITEMS.find((i) => i.key === key);
  const label = item ? item.label : key;
  return pageHeadHtml({
    crumbs: [["Dokumentations-Einstellungen", "#/einstellungen"], label], title: label, viewTitle: `${label} · Dokumentations-Einstellungen`,
    intro: introHtml == null && intro == null ? item && item.intro : intro, introHtml, actions,
  });
}

// Die Reiterzeile direkt unter den Kopf setzen; läuft nach jedem Neuzeichnen der Seite.
function ensureDokuSettings() {
  if (!dokuSettingsActive || !window.location.hash.startsWith("#/einstellungen")) return;
  const item = DOKU_SETTINGS_ITEMS.find((i) => i.key === dokuSettingsActive);
  const head = view.querySelector(":scope > .view-header");
  if (!item) return;
  if (view.querySelector(":scope > nav[aria-label='Dokumentations-Einstellungen']")) return;
  if (!dokuSettingsNavEl || dokuSettingsNavKey !== dokuSettingsActive) {
    const holder = document.createElement("div");
    holder.innerHTML = dokuSettingsNavHtml(dokuSettingsActive);
    dokuSettingsNavEl = holder.firstElementChild;
    dokuSettingsNavKey = dokuSettingsActive;
  }
  if (head) head.after(dokuSettingsNavEl); else view.prepend(dokuSettingsNavEl);
}

function withDokuSettings(key, rendering) {
  dokuSettingsActive = key;
  const item = DOKU_SETTINGS_ITEMS.find((i) => i.key === key);
  setHeaderPath(["Dokumentations-Einstellungen", "#/einstellungen"], item ? item.label : key);
  if (!dokuSettingsObserver) {
    dokuSettingsObserver = new MutationObserver(ensureDokuSettings);
    dokuSettingsObserver.observe(view, { childList: true });
  }
  return Promise.resolve(rendering).then((result) => {
    if (dokuSettingsActive === key) ensureDokuSettings();
    return result;
  });
}

// Fristen-Erinnerungen: die Karte aus deadline-reminders-ui.js (vorher unter den Abläufen, nur für Admins).
async function renderFristenEinstellungen() {
  view.innerHTML = `${dokuSettingsHead("fristen", { actions: `<a class="btn btn-ghost" href="#/fristen">Zur Fristenliste</a>` })}
    ${meState.isAdmin ? `<div id="fristen-einstellungen"></div>` : `<div class="callout" role="status">Ansehen und ändern dürfen nur Administratoren.</div>`}`;
  if (meState.isAdmin) await mountFristenEinstellungenCard(document.getElementById("fristen-einstellungen"));
}
