// racks-catalog-ui.js — Suche im Modellkatalog (2026-12-25): einige Tausend Geräte, die nur der Server kennt
// (rack-catalog-routes.js). Eingebaute Modelle stehen weiter sofort in den Listen, Katalogtreffer kommen beim Tippen dazu.
//
// Klassisches Skript im globalen Bereich der App. Benutzt von „Gerät einbauen“ und „Gerät tauschen“ (racks-quickadd-ui.js), von „Vorlage
// aus der Bibliothek“ und vom Modellfeld im Gerätedialog (racks-library-ui.js). Gefundene Modelle meldet api() (app.js) bei
// window.dokuRackLibrary an, danach sind sie Modelle wie alle anderen.

const RACK_CATALOG_MIN = 2; // ab so vielen Zeichen fragt die Suche

// Umfang, Hersteller und Arten: einmal je Seite. Klappt es nicht, versucht es der nächste Dialog wieder.
let rackCatalogInfo = null;
async function loadRackCatalogInfo() {
  if (!rackCatalogInfo) rackCatalogInfo = await api("/api/rack-models");
  return rackCatalogInfo;
}

// Eine Suche je Dialog. ask() bei jedem Tastendruck gibt den Stand zurück: { state: idle|loading|done|error, models, total, elsewhere }.
// Gefragt wird erst nach einer kurzen Pause, eine überholte Antwort zählt nicht mehr. Bis die neue da ist, bleiben die alten Treffer stehen;
// was nicht mehr passt, siebt der Aufrufer aus (dokuRackLibrary.catalogMatches). `onChange` läuft bei Antwort oder Fehler.
function createRackCatalogSearch(onChange, { delay = 200 } = {}) {
  const found = { state: "idle", models: [], total: 0, elsewhere: 0 };
  const answers = new Map();
  let asked = "";
  let timer = 0;
  const show = (state, a = {}) => Object.assign(found, { state, models: a.rack_models || [], total: a.total || 0, elsewhere: a.elsewhere || 0 });

  async function run(url) {
    let next = "error";
    try {
      answers.set(url, await api(url));
      next = "done";
    } catch {
      // Die Zeile unter den Treffern sagt es (rackCatalogNoteHtml) und bietet einen neuen Versuch an.
    }
    if (url !== asked) return;
    show(next, answers.get(url));
    onChange();
  }

  function ask({ q = "", category = "", vendor = "" } = {}) {
    const words = q.trim();
    // Ohne Suchwort nur zu einem Hersteller, den der Katalog führt – sonst stünden Tausende hinter den eingebauten Modellen.
    const wanted = words.length >= RACK_CATALOG_MIN || (!!rackCatalogInfo && rackCatalogInfo.vendors.some((v) => v.name === vendor));
    const url = wanted ? `/api/rack-models?${new URLSearchParams({ q: words, art: category, hersteller: vendor })}` : "";
    if (url === asked) return found;
    asked = url;
    clearTimeout(timer);
    if (!url) show("idle");
    else if (answers.has(url)) show("done", answers.get(url));
    else {
      found.state = "loading";
      timer = setTimeout(() => run(url), delay);
    }
    return found;
  }

  function retry() {
    if (!asked) return;
    found.state = "loading";
    run(asked);
    onChange();
  }
  return { ask, retry };
}

// Zeile unter den Treffern: sucht noch, antwortet nicht, hat mehr – oder ohne Suchwort, dass es weit mehr gibt als die Liste zeigt.
function rackCatalogNoteHtml(found, { category = "", vendor = "" } = {}) {
  const n = (x) => window.stackFormat.number(x);
  if (found.state === "loading") return "Suche im Modellkatalog …";
  if (found.state === "error") return `✕ Der Modellkatalog antwortet gerade nicht. <button type="button" class="btn btn-ghost btn-sm" data-catalog-retry>Noch einmal suchen</button>`;
  if (found.state === "done") return found.total > found.models.length ? `Die ersten ${n(found.models.length)} von ${n(found.total)} Modellen aus dem Katalog. Ein genaueres Suchwort grenzt ein.` : "";
  if (!rackCatalogInfo || vendor) return "";
  const count = category ? (rackCatalogInfo.categories.find((c) => c.id === category) || { count: 0 }).count : rackCatalogInfo.count;
  return count ? `Die Suche kennt ${n(count)} weitere Modelle${category ? " dieser Art" : ""}: Modell oder Artikelnummer eintippen.` : "";
}

// Hersteller, die nur der Katalog führt, in den Filter einsortieren (rackLibraryFilterHtml). „Generisch“ und „Eigene“ behalten ihren Platz.
function rackCatalogFillFilter(p, info) {
  const select = document.getElementById(`${p}-vendor`);
  if (!select) return;
  const own = window.dokuRackQuickAdd.OWN_VENDOR;
  const fixed = new Set(["", own, window.dokuRackLibrary.VENDOR]);
  const have = new Set([...select.options].map((o) => o.value));
  for (const { name } of info.vendors) {
    if (have.has(name)) continue;
    const next = [...select.options].find((o) => !fixed.has(o.value) && o.value.localeCompare(name, "de") > 0) || [...select.options].find((o) => o.value === own);
    select.insertBefore(new Option(name, name), next || null);
  }
}

// Suchfeld unter einer Modellauswahl (<select>); verdrahtet von wireRackCatalogPick. `p` = Präfix der Kennungen.
function rackCatalogPickHtml(p) {
  return `<details class="fold is-plain" id="${p}-catalog">
      <summary>Nicht dabei? Im Modellkatalog suchen</summary>
      <input id="${p}-catalog-q" type="search" autocomplete="off" aria-label="Im Modellkatalog suchen" placeholder="z.B. C9200L-24P" aria-controls="${p}-catalog-hits">
      <div id="${p}-catalog-hits" class="list rack-qa-results" aria-label="Treffer im Modellkatalog"></div>
      <p class="hint" id="${p}-catalog-note" role="status" aria-live="polite"></p>
    </details>`;
}

// Modell in die Auswahl eintragen (falls es dort fehlt) – auch das Modell, das ein Gerät schon trägt.
const RACK_CATALOG_GROUP = "Aus dem Modellkatalog";
function rackCatalogOptionHtml(m) {
  return `<optgroup label="${RACK_CATALOG_GROUP}"><option value="${escapeHtml(m.id)}" selected>${escapeHtml(m.name)}</option></optgroup>`;
}

// Ein Treffer wird in der Auswahl eingetragen und gewählt. `prefix` = was dort vor der Modellkennung steht („lib:“, wenn auch eigene Vorlagen
// in der Auswahl stehen).
function wireRackCatalogPick(p, select, prefix = "") {
  const box = document.getElementById(`${p}-catalog`);
  if (!box || !select) return;
  const L = window.dokuRackLibrary;
  const input = document.getElementById(`${p}-catalog-q`);
  const list = document.getElementById(`${p}-catalog-hits`);
  const note = document.getElementById(`${p}-catalog-note`);
  const catalog = createRackCatalogSearch(render);
  let hits = [];
  let enterWaits = false;

  function render() {
    const found = catalog.ask({ q: input.value });
    hits = window.dokuRackQuickAdd.candidates({ catalog: found.models }, input.value, 40);
    list.innerHTML = hits.map((h, i) => `<button type="button" class="list-row rack-qa-hit" data-hit="${i}"><span class="name">${escapeHtml(h.name)}</span><span class="meta">${escapeHtml(h.sub)}</span></button>`).join("");
    note.innerHTML = found.state === "done" && !found.total ? "Kein Modell gefunden." : rackCatalogNoteHtml(found);
    if (!enterWaits || found.state === "loading") return;
    enterWaits = false;
    if (hits[0]) pick(hits[0].id);
  }

  function pick(id) {
    const value = prefix + id;
    if (![...select.options].some((o) => o.value === value)) {
      let group = [...select.querySelectorAll("optgroup")].find((g) => g.label === RACK_CATALOG_GROUP);
      if (!group) {
        group = document.createElement("optgroup");
        group.label = RACK_CATALOG_GROUP;
        select.append(group);
      }
      group.append(new Option(L.findModel(id).name, value));
    }
    select.value = value;
    for (const type of ["input", "change"]) select.dispatchEvent(new Event(type, { bubbles: true }));
    box.open = false;
    select.focus();
  }

  box.addEventListener("toggle", () => {
    if (!box.open) return;
    loadRackCatalogInfo().then(render, render);
    input.focus();
  });
  input.addEventListener("input", () => {
    enterWaits = false;
    render();
  });
  // Enter nimmt den ersten Treffer und schickt nie das Formular dahinter ab.
  input.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    enterWaits = true;
    render();
  });
  list.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-hit]");
    if (btn) pick(hits[Number(btn.dataset.hit)].id);
  });
  note.addEventListener("click", (ev) => ev.target.closest("[data-catalog-retry]") && catalog.retry());
}
