// IT-Doku-Druck, Netzwerk-Reiter, Schränke-Reiter, VLANs, Standort-Stammdaten
// Teil der früheren app.js (Vereinfachung Welle 3, M7): klassisches Skript im selben globalen
// Gültigkeitsbereich, in index.html direkt nach app-itdoku.js geladen — Reihenfolge nicht ändern.

// Whole-customer printable export — everything the IT-Dokumentation page holds (every Standort's
// network overview + WLANs + all 5 record types), not just whichever tab happens to be open, since
// the point is a complete snapshot to hand to a customer.
// Passwörter (Paket doku-passwort): die Listen liefern keinen Klartext mehr, der Druck zeigt nur
// „hinterlegt". Eine Fassung mit Passwörtern gibt es über „Alles exportieren" bzw. das Notfallblatt
// mit Passwörtern — beide mit Exportrecht und Verlaufseintrag „Export mit Passwörtern".
const PRINT_SECRET_MASK = "•••••• (hinterlegt, nicht im Ausdruck)";
async function printItDoku(customerId, customerName, locations) {
  // Independent of whether the "Geräte"-Tab was ever opened this session — printItDoku must not
  // rely on rackDevicesCache already being populated from a prior tab visit.
  const [overviewsByLocation, rackDevicesResult, generalDevicesResult, ...recordResults] = await Promise.all([
    Promise.all(
      locations.map((l) =>
        Promise.all([api(`/api/locations/${l.id}/network-overview`), api(`/api/locations/${l.id}/wlans`)]).then(
          ([{ overview }, { items: wlans }]) => ({ location: l, overview, wlans })
        )
      )
    ),
    api(`/api/customers/${customerId}/rack-devices`),
    api(`/api/customers/${customerId}/general-devices-list`),
    ...RECORD_TYPES.map((rt) => api(`/api/customers/${customerId}/${rt.key}`)),
  ]);
  rackDevicesCache = rackDevicesResult.items;
  generalDevicesCache = generalDevicesResult.items;
  // So a location-select field prints the Standort's name rather than its raw id — this export can
  // run without the Geräte tab ever having been opened, so the cache may still be empty here.
  locationsCache = locations;
  const today = new Date().toLocaleDateString("de-DE");

  const overviewHtml = overviewsByLocation
    .map(({ location, overview, wlans }) => {
      const groupsHtml = NETWORK_OVERVIEW_GROUPS.map(
        (g) => `
      <h3>${escapeHtml(g.label)}</h3>
      ${NETWORK_OVERVIEW_LAYOUT.filter((f) => f.group === g.key)
        .map((f) => `<div class="print-row"><span>${escapeHtml(f.label)}</span><span>${f.sensitive ? (overview.has_secret ? PRINT_SECRET_MASK : "—") : escapeHtml(overview[f.name] || "—")}</span></div>`)
        .join("")}
    `
      ).join("");
      const wlanHtml =
        wlans.length === 0
          ? ""
          : `<h3>WLAN</h3><table class="print-table"><thead><tr><th>SSID</th><th>Passwort</th><th>Verschlüsselung</th></tr></thead><tbody>
             ${wlans.map((w) => `<tr><td>${escapeHtml(w.ssid)}</td><td>${w.has_secret ? PRINT_SECRET_MASK : "—"}</td><td>${escapeHtml(w.verschluesselung || "—")}</td></tr>`).join("")}
             </tbody></table>`;
      return `${locations.length > 1 ? `<h2>Standort: ${escapeHtml(location.name)}</h2>` : ""}${groupsHtml}${wlanHtml}`;
    })
    .join("");

  function printCellHtml(f, item) {
    if (f.sensitive) return `<td>${item.has_secret ? PRINT_SECRET_MASK : "—"}</td>`;
    if (f.type === "date") return `<td>${escapeHtml(formatDateDe(item[f.name]))}</td>`;
    if (f.type === "select") {
      const o = (f.options || []).find((x) => x.value === item[f.name]);
      return `<td>${escapeHtml(o ? o.label : item[f.name] || "")}</td>`;
    }
    if (f.type === "device-select") {
      const d = rackDevicesCache.find((rd) => String(rd.id) === String(item[f.name]));
      return `<td>${d ? escapeHtml(d.rack_name + " · " + d.name) : "—"}</td>`;
    }
    if (f.type === "general-device-select") {
      const d = generalDevicesCache.find((gd) => String(gd.id) === String(item[f.name]));
      return `<td>${d ? escapeHtml(d.name) : "—"}</td>`;
    }
    if (f.type === "location-select") {
      const l = locationsCache.find((x) => String(x.id) === String(item[f.name]));
      return `<td>${l ? escapeHtml(l.name) : "—"}</td>`;
    }
    return `<td>${escapeHtml(item[f.name] || "")}</td>`;
  }
  function printTableHtml(fields, items) {
    return `
      <table class="print-table">
        <thead><tr>${fields.map((f) => `<th>${escapeHtml(f.label)}</th>`).join("")}</tr></thead>
        <tbody>
          ${items.map((item) => `<tr>${fields.map((f) => printCellHtml(f, item)).join("")}</tr>`).join("")}
        </tbody>
      </table>`;
  }

  const recordsHtml = RECORD_TYPES.map((rt, i) => {
    const items = recordResults[i].items;
    if (items.length === 0) return `<h3>${escapeHtml(rt.tabLabel)}</h3><p class="muted">Keine Einträge.</p>`;
    // Zugänge nach Kategorie gruppiert (Spec §4.3): der frühere Abschnitt „Provider" ist damit in
    // der Druckfassung als eigene Gruppe erhalten geblieben, ohne einen zweiten Reiter zu brauchen.
    if (rt.key === "access-credentials") {
      const fields = rt.fields.filter((f) => f.name !== "kategorie");
      const known = new Set(ACCESS_KATEGORIE_OPTIONS.map((o) => o.value));
      const groups = ACCESS_KATEGORIE_OPTIONS.map((o) => ({
        label: o.label,
        rows: items.filter((it) => (it.kategorie || "anwendung") === o.value),
      }));
      // Eine Kategorie, die diese Liste nicht kennt (aus einem Import, aus einer künftigen
      // Migration), darf aus der Druckfassung nicht verschwinden — die soll vollständig sein.
      // Sie landet in der Restgruppe, deren Beschriftung ohnehin „Sonstiges" heißt.
      const rest = items.filter((it) => !known.has(it.kategorie || "anwendung"));
      if (rest.length > 0) {
        const sonstiges = groups.find((g) => g.label === "Sonstiges");
        if (sonstiges) sonstiges.rows = [...sonstiges.rows, ...rest];
        else groups.push({ label: "Sonstiges", rows: rest });
      }
      const shown = groups.filter((g) => g.rows.length > 0);
      return `<h3>${escapeHtml(rt.tabLabel)}</h3>${shown
        .map((g) => `<h4>${escapeHtml(g.label)} (${g.rows.length})</h4>${printTableHtml(fields, g.rows)}`)
        .join("")}`;
    }
    return `<h3>${escapeHtml(rt.tabLabel)}</h3>${printTableHtml(rt.fields, items)}`;
  }).join("");

  document.getElementById("itdoku-print-area").innerHTML = `
    <div class="itdoku-print">
      <h1>${escapeHtml(customerName)} — IT-Dokumentation</h1>
      <p class="muted">Stand: ${today}</p>
      ${overviewHtml}
      ${recordsHtml}
    </div>
  `;
  window.print();
}

function drawItDoku(customerId, locations) {
  const tabsEl = document.getElementById("itdoku-tabs");
  const locationBarEl = document.getElementById("itdoku-location-bar");
  const contentEl = document.getElementById("itdoku-content");
  // Sieben Reiter (seit Design-Welle 5 ohne Zugänge, die sind ein Kundenreiter; Task 4, Navigations-Umbau Welle 1, 2026-09-28 — „Geräte" ist jetzt
  // Reiter „Geräte" der Kundenseite (Task 3), Microsoft 365 und Assets waren Unterabschnitte von
  // Benutzer/Lizenzen und sind jetzt eigene Reiter, dieselben Bausteine). Reihenfolge wie
  // dokuNav.IT_DOKU_SECTIONS (nav-map.js). Alte Reiterschlüssel leiten weiter
  // (IT_DOKU_TAB_ALIASES), #/kunden/:id/schraenke ebenso (route()). „Geräte" (general-devices)
  // ist kein IT-Doku-Reiter mehr: Liste, Anlegen, Import und Sammelaktionen liegen in Kunde › Geräte;
  // alte Links mit ?tab=general-devices leitet nav-map.js dorthin um.
  const tabs = [
    { key: "network-overview", label: "Netzwerk" },
    { key: "racks", label: "Standorte & Schränke" },
    { key: "users", label: "Benutzer" },
    { key: "m365", label: "Microsoft 365" },
    { key: "licenses", label: "Lizenzen & Verträge" },
    { key: "assets", label: "Assets" },
    { key: "documents", label: "Dokumente" },
  ];
  tabsEl.innerHTML = tabs
    .map((t) => {
      const on = t.key === itDokuActiveTab;
      return `<button type="button" class="tab-btn${on ? " active" : ""}" role="tab" id="itdoku-tab-${t.key}" data-tab="${t.key}"
        aria-selected="${on}" aria-controls="itdoku-content">${escapeHtml(t.label)}</button>`;
    })
    .join("");
  contentEl.setAttribute("aria-labelledby", `itdoku-tab-${itDokuActiveTab}`);
  // Tab-Titel nennt den Unterreiter („Zugänge · Musterbau GmbH · …“), nicht nur „IT-Doku“.
  if (typeof window.setCustomerTabSection === "function") window.setCustomerTabSection((tabs.find((t) => t.key === itDokuActiveTab) || {}).label);
  const activate = (key) => {
    itDokuActiveTab = key;
    // Ein Reiterwechsel von Hand ist kein Deep-Link: weder springen noch einen Dialog öffnen.
    itDokuOpenRecordId = null;
    // Der Reiter steht in der Adresse (Neuladen und Lesezeichen behalten ihn; Live-Check N4). replaceState löst keine Navigation aus.
    if (window.location.hash.startsWith(`#/kunden/${customerId}/it-doku`)) history.replaceState(history.state, "", `#/kunden/${customerId}/it-doku?tab=${encodeURIComponent(key)}`);
    drawItDoku(customerId, locations);
    document.getElementById(`itdoku-tab-${key}`)?.focus();
  };
  if (typeof window.wireTablist === "function") window.wireTablist(tabsEl, (tab) => activate(tab.dataset.tab));
  else tabsEl.querySelectorAll(".tab-btn").forEach((btn) => btn.addEventListener("click", () => activate(btn.dataset.tab)));
  // Die Kopf-Aktionen gehören dem Reiter, der sie setzt — beim Wechsel erst einmal leer.
  setItDokuTabActions(null);
  // Netzwerk-Übersicht is per Standort now — only that tab needs the picker, and only when there's
  // a real choice (one location, the common case, is shown as a plain label instead).
  if (itDokuActiveTab === "network-overview" && locations.length > 0) {
    locationBarEl.innerHTML =
      locations.length === 1
        ? `<p class="muted itdoku-location-label">Standort: ${escapeHtml(locations[0].name)}</p>`
        : `<label for="itdoku-location-select" class="muted itdoku-location-label">Standort:</label>
           <select id="itdoku-location-select">
             ${locations.map((l) => `<option value="${l.id}" ${l.id === itDokuActiveLocationId ? "selected" : ""}>${escapeHtml(l.name)}</option>`).join("")}
           </select>`;
    document.getElementById("itdoku-location-select")?.addEventListener("change", (ev) => {
      itDokuActiveLocationId = Number(ev.target.value);
      drawItDoku(customerId, locations);
    });
  } else {
    locationBarEl.innerHTML = "";
  }
  contentEl.innerHTML = loadingTextHtml();
  // Einmal abgeholt, egal welcher Reiter: sonst bliebe ein `?open=` an einem Reiter ohne
  // Datensatzliste liegen und ginge beim nächsten Reiterwechsel unerwartet auf.
  const openId = takeItDokuOpenId();
  if (itDokuActiveTab === "network-overview") {
    const focusIpPlan = itDokuFocusIpPlan;
    itDokuFocusIpPlan = false;
    if (!itDokuActiveLocationId) {
      // Re-Review I6: die einmaligen Merker auch hier verbrauchen, sonst öffnen sie später unerwartet.
      itDokuFocusNetzFold = null;
      itDokuFocusGeraet = null;
      // Ohne Standort gibt es keine Netzwerkübersicht — die VLANs hängen am Kunden und stehen
      // trotzdem da, sonst wäre der Reiter hier komplett leer.
      const vlanOpenNoStandort = window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-vlan", true) : true;
      contentEl.innerHTML = `
        <p class="muted">Noch kein Standort angelegt — unter „Standorte &amp; Schränke“ einen anlegen.</p>
        <div class="netz-folds">${netzFoldHtml("vlan", "VLANs", vlanOpenNoStandort)}</div>`;
      renderVlanSummarySection(document.getElementById("netz-fold-vlan-body"), customerId, { fold: "vlan" });
      wireNetzFoldPersistence(contentEl);
      return;
    }
    // Stammdaten (Netzwerk, Domäne, Systeme & Dienste) oben; WLAN, IP-Plan und VLANs darunter als
    // aufklappbare Abschnitte (Vertrag Abschnitt 3): alle drei standardmäßig zu (Nutzerwunsch
    // 2026-09-23: „WLAN muss nicht immer ausgeklappt sein"), IP-Plan geht bei ?open=ipplan/Deep-Link
    // trotzdem auf. Zustand je Abschnitt landet in localStorage (window.stackFold, shared/fold.js)
    // und bleibt so je Browser erhalten — jeweils mit Anzahl im Titel, damit man ohne Aufklappen
    // sieht, ob etwas drinsteht.
    // Fix-Runde 1 (I6): `open=plan|conn|vlan` aus einer alten Adresse (legacyRedirect) öffnet den
    // passenden Abschnitt zusätzlich zum gespeicherten Auf/Zu-Zustand — einmalig wie focusIpPlan.
    const focusNetzFold = itDokuFocusNetzFold;
    const focusGeraet = itDokuFocusGeraet;
    itDokuFocusNetzFold = null;
    itDokuFocusGeraet = null;
    const wlanOpen = window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-wlan", false) : false;
    const ipplanOpen =
      focusIpPlan || (window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-ipplan", false) : false);
    const vlanOpen =
      focusNetzFold === "vlan" || (window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-vlan", false) : false);
    // Netzwerkplan und Verbindungen (Task 4, Schritt 2): standardmäßig zu, wie WLAN/IP-Plan/VLANs
    // — beide waren eigene Seiten (#/netzwerkplan, #/verbindungen), die legacyRedirect (Task 1)
    // jetzt hierher umleitet; ohne diese beiden Abschnitte liefe ein altes Lesezeichen ins Leere.
    const planOpen =
      focusNetzFold === "plan" || (window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-plan", false) : false);
    const connOpen =
      focusNetzFold === "conn" || (window.stackFold ? window.stackFold.isOpen("doku.folds", "netz-conn", false) : false);
    contentEl.innerHTML = `
      <div id="netz-overview-mount"></div>
      <div class="netz-folds">
        ${netzFoldHtml("wlan", "WLAN", wlanOpen)}
        ${netzFoldHtml("ipplan", "IP-Plan", ipplanOpen)}
        ${netzFoldHtml("vlan", "VLANs", vlanOpen)}
        ${netzFoldHtml("plan", "Netzwerkplan", planOpen, true)}
        ${netzFoldHtml("conn", "Verbindungen", connOpen, true)}
      </div>`;
    wireNetzFoldPersistence(contentEl);
    renderNetworkOverviewSection(document.getElementById("netz-overview-mount"), itDokuActiveLocationId);
    renderWlanSection(document.getElementById("netz-fold-wlan-body"), itDokuActiveLocationId).catch((err) => {
      document.getElementById("netz-fold-wlan-body").innerHTML = `<p class="muted">WLANs konnten nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    });
    // Der IP-Plan lädt für sich und darf scheitern, ohne die Abschnitte drumherum mitzunehmen —
    // er sagt in seinem eigenen Kasten, was los ist.
    mountIpPlan(document.getElementById("netz-fold-ipplan-body"), itDokuActiveLocationId, { fold: "ipplan" });
    renderVlanSummarySection(document.getElementById("netz-fold-vlan-body"), customerId, { fold: "vlan" });
    // Netzwerkplan/Verbindungen laden erst beim Aufklappen (können pro Standort/Kunde groß sein,
    // anders als die kurzen Zusammenfassungen darüber) — Details-Element feuert "toggle" auch beim
    // ersten programmatischen Öffnen über das open-Attribut nicht, deshalb hier einmalig anhand des
    // schon berechneten offen/zu-Zustands direkt geladen.
    let planLoaded = false, connLoaded = false;
    const loadPlanIfOpen = () => {
      if (planLoaded || !document.getElementById("netz-fold-plan")?.open) return;
      planLoaded = true;
      // I6: `geraet` (Hervorhebung aus der Geräteakte, "Im Netzwerkplan zeigen") geht an
      // renderNetworkPlan durch, statt beim Umbetten in den eingebetteten Abschnitt zu verschwinden.
      const params = { location: String(itDokuActiveLocationId || "") };
      if (focusGeraet) params.geraet = focusGeraet;
      loadNetzFold("plan", "Netzwerkplan", (container) =>
        renderNetworkPlan(customerId, new URLSearchParams(params), { embedded: true, container }));
    };
    const loadConnIfOpen = () => {
      if (connLoaded || !document.getElementById("netz-fold-conn")?.open) return;
      connLoaded = true;
      loadNetzFold("conn", "Verbindungen", (container) => renderConnections(customerId, { container }));
    };
    document.getElementById("netz-fold-plan")?.addEventListener("toggle", loadPlanIfOpen);
    document.getElementById("netz-fold-conn")?.addEventListener("toggle", loadConnIfOpen);
    loadPlanIfOpen();
    loadConnIfOpen();
    if (focusIpPlan) document.getElementById("netz-fold-ipplan")?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (focusNetzFold) document.getElementById(`netz-fold-${focusNetzFold}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  } else if (itDokuActiveTab === "racks") {
    renderRacksSection(contentEl, customerId).catch((err) => {
      contentEl.innerHTML = `<div class="empty-state"><h2>Schränke konnten nicht geladen werden</h2><p>${escapeHtml(err.message)}</p></div>`;
    });
  } else if (itDokuActiveTab === "documents") {
    // „Dokument anlegen" und „Vorlagen" setzt renderDocumentsSection selbst in den Seitenkopf.
    renderDocumentsSection(contentEl, customerId).catch((err) => {
      contentEl.innerHTML = `<div class="empty-state"><h2>Dokumente konnten nicht geladen werden</h2><p>${escapeHtml(err.message)}</p></div>`;
    });
  } else if (itDokuActiveTab === "licenses") {
    // „Lizenzen & Verträge": nur noch die Lizenztabelle (Task 4: Microsoft 365 und Assets/Verträge
    // sind eigene Reiter, s. u. — vorher hingen beide hier als Unterabschnitt, Migration 021/Spec
    // §4.1). ?tab=assets zeigt seither direkt den Assets-Reiter statt hierher zu springen.
    const rt = RECORD_TYPES.find((r) => r.key === "licenses");
    renderRecordListSection(contentEl, customerId, rt, openId);
  } else if (itDokuActiveTab === "assets") {
    // Verträge & Dienste (Domains, Zertifikate, M365-Tenants, Backup-Jobs, Wartungsverträge) —
    // bis Task 4 der zweite Abschnitt des Lizenzen-Reiters, jetzt eigener Reiter (renderAssetsSection
    // unverändert, s. assets-ui.js — dieselbe Funktion wie im Reiter Assets für die
    // Einzeladresse #/kunden/:id/assets/:aid als Krümelziel nutzt).
    renderAssetsSection(contentEl, customerId).catch((err) => {
      contentEl.innerHTML = `<div class="empty-state"><h2>Assets konnten nicht geladen werden</h2><p>${escapeHtml(err.message)}</p></div>`;
    });
  } else if (itDokuActiveTab === "m365") {
    // Microsoft 365 (synchronisiert, inkl. MFA) — bis Task 4 Unterabschnitt von Benutzer UND
    // Lizenzen, jetzt ein eigener Reiter mit beiden Bausteinen unverändert (m365-ui.js). Ohne
    // verbundenen Tenant zeigt mountUsers ggf. einen Verbinden-Hinweis, mountLicenses bleibt leer.
    contentEl.innerHTML = `<div id="m365-users-mount"></div><div id="m365-licenses-mount"></div>`;
    if (window.dokuM365) {
      window.dokuM365.mountUsers(document.getElementById("m365-users-mount"), customerId);
      window.dokuM365.mountLicenses(document.getElementById("m365-licenses-mount"), customerId);
    }
  } else {
    const rt = RECORD_TYPES.find((r) => r.key === itDokuActiveTab);
    renderRecordListSection(contentEl, customerId, rt, openId);
  }
}

// Ein aufklappbarer Abschnitt im Netzwerk-Reiter (shared/tokens.css `.fold`). Die Anzahl setzt
// der jeweilige Abschnitt nach dem Laden selbst (setNetzFoldCount).
// `lazy` (Netzwerkplan, Verbindungen): lädt erst beim Aufklappen. Bis dahin KEIN Ladezustand —
// ein zugeklappter Abschnitt mit aria-busy="true" wäre ein Dauer-Spinner, der nie aufgelöst wird
// (Live-Check M1). Den Ladezustand setzt erst der Start des Ladens (loadNetzFold).
function netzFoldHtml(key, title, open, lazy = false) {
  return `<details class="fold" id="netz-fold-${key}"${open ? " open" : ""}>
    <summary>${escapeHtml(title)} <span class="fold-count" id="netz-fold-${key}-count"></span></summary>
    <div class="fold-body" id="netz-fold-${key}-body">${lazy ? `<p class="muted">Wird beim Aufklappen geladen.</p>` : loadingTextHtml(`Lädt ${title} …`)}</div>
  </details>`;
}
// Lädt einen `lazy`-Abschnitt: erst Ladezustand, dann Inhalt — scheitert das Laden, steht der
// Fehler im Abschnitt statt eines ewigen „Lädt …" (unbehandelte Ablehnung vorher).
function loadNetzFold(key, title, run) {
  const body = document.getElementById(`netz-fold-${key}-body`);
  if (!body) return;
  body.innerHTML = loadingTextHtml(`Lädt ${title} …`);
  Promise.resolve()
    .then(() => run(body))
    .catch((err) => {
      body.innerHTML = `<p class="muted">${escapeHtml(title)} konnte nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    });
}
function setNetzFoldCount(key, text) {
  const el = document.getElementById(`netz-fold-${key}-count`);
  if (el) el.textContent = text === "" || text === null || text === undefined ? "" : `(${text})`;
}
// Merkt sich Auf/Zu je Abschnitt (WLAN/IP-Plan/VLANs) je Browser (Nutzerwunsch 2026-09-23).
// window.stackFold (shared/fold.js) übernimmt nur das Speichern/Lesen, nicht das Verdrahten —
// diese Abschnitte sind <details>, kein section.card, darum hier eine eigene, kurze Bindung.
function wireNetzFoldPersistence(root) {
  if (!window.stackFold) return;
  root.querySelectorAll("details.fold[id^='netz-fold-']").forEach((details) => {
    const key = details.id.replace("netz-fold-", "");
    details.addEventListener("toggle", () => {
      window.stackFold.save("doku.folds", "netz-" + key, details.open);
    });
  });
}

// Schränke als Reiter der Kundenseite (Übersicht-Runde 2026-09-22) — vorher die eigene Seite
// #/kunden/:id/schraenke (renderCustomerDetail), die jetzt hierher umleitet. Standortgruppen mit
// Schrankkacheln wie bisher; „Schrank anlegen" ist die Hauptaktion im Kopf, die Standort-Werkzeuge
// stehen je Gruppe. Kunde bearbeiten/löschen, Export und „Standort anlegen" stehen im Mehr-Menü
// der Kundenseite und sind hier deshalb nicht noch einmal.
async function renderRacksSection(container, customerId) {
  container.innerHTML = loadingTextHtml("Lädt Schränke …");
  const tabToken = itDokuTabToken();
  const { racks, locations, rooms = [] } = await api(`/api/customers/${customerId}`);
  if (tabToken !== itDokuTabToken()) return;
  const redraw = () => renderRacksSection(container, customerId);
  // Räume (2026-12-20): Vorschlag „Schränke in einen Raum legen“, sobald an einem Standort zwei Schränke ohne Raum stehen.
  const suggestion = window.dokuRackRoom.suggestGroups(racks, locations)[0] || null;
  // D9 (Abschluss-Fixrunde): „Standort anlegen" hat genau diesen einen Ort (Reiter Standorte & Schränke).
  setItDokuTabActions({
    token: tabToken,
    primary: { label: "Schrank anlegen", run: () => openNewRackDialog(customerId, locations) },
    groupLabel: "Standorte & Schränke",
    items: [
      meState.canWrite && { label: "Standort anlegen", id: "itdoku-new-location-btn", run: () => openLocationDialog(customerId, null, redraw) },
      meState.canWrite && { label: "Raum anlegen", id: "itdoku-new-room-btn", run: () => openRoomDialog(customerId, { locations, racks: racks.filter((r) => r.room_id == null), onDone: redraw }) },
      meState.canWrite && racks.some((r) => r.room_id == null) && { label: "Schränke in einen Raum legen …", id: "itdoku-group-racks-btn", run: () => openGroupRacksDialog(customerId, racks, locations, redraw) },
    ],
  });
  const racksByLocation = new Map(locations.map((l) => [l.id, []]));
  const unassigned = [];
  racks.forEach((r) => {
    if (r.location_id && racksByLocation.has(r.location_id)) racksByLocation.get(r.location_id).push(r);
    else unassigned.push(r);
  });
  // Adresse, Arbeitsplätze und Zugang des Standorts in einer Zeile (nur was gefüllt ist).
  function locationFactsHtml(l) {
    const place = [l.zip, l.city].filter(Boolean).join(" ");
    const parts = [
      [l.street, place].filter(Boolean).join(", "),
      l.workplaces != null ? `ca. ${l.workplaces} Arbeitsplätze` : "",
      l.access_notes ? `Zugang: ${l.access_notes}` : "",
    ].filter(Boolean);
    return parts.length ? `<p class="muted location-notes">${parts.map(escapeHtml).join(" · ")}</p>` : "";
  }
  // Je Standort: erst die Räume (mit ihren Schränken in Reihenfolge), dann die Schränke ohne Raum.
  const roomsByLocation = new Map();
  for (const room of rooms) {
    const key = room.location_id && racksByLocation.has(room.location_id) ? room.location_id : "none";
    if (!roomsByLocation.has(key)) roomsByLocation.set(key, []);
    roomsByLocation.get(key).push(room);
  }
  const inRoom = (roomId) => racks.filter((r) => r.room_id === roomId).sort((a, b) => a.room_row - b.room_row || a.room_pos - b.room_pos);
  // Schränke ohne Raum zusammen sehen (2026-12-21): „Alle nebeneinander“ öffnet sie in der Ansicht #/schrank/<a>?neben=…
  // (racks-pair-ui.js), nach Name geordnet; dort gibt es auch „In einen Raum legen …“.
  function sideBySideLinkHtml(free) {
    if (free.length < 2) return "";
    const C = window.dokuRackCanvas;
    const list = C.byName(free).slice(0, C.MAX_SIDE_BY_SIDE);
    return `<a class="btn btn-ghost btn-sm room-side-by-side no-print" href="${C.sideBySideHash(list.map((r) => r.id))}">Alle ${list.length} Schränke nebeneinander</a>`;
  }
  function roomGroupsHtml(key, list) {
    const own = roomsByLocation.get(key) || [];
    const free = list.filter((r) => r.room_id == null);
    const roomIds = new Set(own.map((x) => x.id));
    const elsewhere = list.filter((r) => r.room_id != null && !roomIds.has(r.room_id));
    if (!own.length) return `${sideBySideLinkHtml(free)}${rackGrid(list)}`;
    return `${own
      .map(
        (room) => `<div class="room-group">
          <h3 class="room-group-title"><a href="#/raum/${room.id}">${escapeHtml(room.name)}</a> <span class="muted text-sm">Raum · ${room.rack_count} ${room.rack_count === 1 ? "Schrank" : "Schränke"}${room.row_names.length > 1 ? ` in ${room.row_names.length} Reihen` : ""}</span></h3>
          ${inRoom(room.id).length ? rackGrid(inRoom(room.id), room) : `<p class="muted">Noch kein Schrank in diesem Raum.</p>`}
        </div>`
      )
      .join("")}
      ${free.length || elsewhere.length ? `<div class="room-group"><h3 class="room-group-title">Ohne Raum ${sideBySideLinkHtml(free)}</h3>${rackGrid([...free, ...elsewhere])}</div>` : ""}`;
  }
  function rackGrid(list, room = null) {
    if (list.length === 0) return `<p class="muted">Noch keine Schränke an diesem Standort.</p>`;
    return `<div class="rack-grid">
      ${list
        .map(
          (r) => `
        <a class="rack-card" href="#/schrank/${r.id}">
          <div class="name">${escapeHtml(r.name)}</div>
          <div class="meta">${r.height_u} HE · ${r.device_count} Geräte${room ? ` · <span class="nowrap">${escapeHtml(room.row_names[r.room_row - 1] || "")}, Platz ${r.room_pos}</span>` : ""}</div>
          ${rackUsageHtml(r.used_u, r.height_u)}
        </a>`
        )
        .join("")}
    </div>`;
  }
  container.innerHTML = `
    ${
      suggestion && meState.canWrite && !rooms.length
        ? `<div class="callout room-suggest no-print"><p>${suggestion.racks.length} Schränke${suggestion.locationName ? ` am Standort ${escapeHtml(suggestion.locationName)}` : ""} stehen ohne Raum. In einem Raum siehst du sie nebeneinander, mit den Kabeln zwischen ihnen.</p>
            <button type="button" class="btn btn-secondary btn-sm" id="rack-group-suggest">Schränke in einen Raum legen …</button></div>`
        : ""
    }
    <div id="locations-list">
      ${
        locations.length === 0 && unassigned.length === 0 && !rooms.length
          ? `<div class="empty-state"><h2>Noch keine Schränke</h2><p>Ein Schrank hält fest, welche Geräte wo im Rack stehen.</p>${meState.canWrite ? `<button type="button" class="btn btn-primary" id="rack-new-empty">Schrank anlegen</button>` : ""}</div>`
          : locations
              .map(
                (l) => `
        <div class="location-group" data-location-id="${l.id}">
          <div class="location-group-header">
            <h2>${escapeHtml(l.name)}</h2>
            ${locationFactsHtml(l)}
            ${l.notes ? `<p class="muted location-notes">${escapeHtml(l.notes)}</p>` : ""}
            ${
              meState.canWrite
                ? `<div class="location-actions">
                    <button type="button" class="btn btn-ghost btn-sm edit-location-btn" data-id="${l.id}">Standort bearbeiten</button>
                    <button type="button" class="btn btn-danger btn-sm delete-location-btn" data-id="${l.id}">Löschen</button>
                  </div>`
                : ""
            }
          </div>
          ${roomGroupsHtml(l.id, racksByLocation.get(l.id) || [])}
        </div>`
              )
              .join("") +
            (unassigned.length > 0 || roomsByLocation.has("none")
              ? `<div class="location-group"><div class="location-group-header"><h2>Ohne Standort</h2></div>${roomGroupsHtml("none", unassigned)}</div>`
              : "")
      }
    </div>`;
  container.querySelector("#rack-new-empty")?.addEventListener("click", () => openNewRackDialog(customerId, locations));
  container.querySelector("#rack-group-suggest")?.addEventListener("click", () => openGroupRacksDialog(customerId, racks, locations, redraw));
  container.querySelectorAll(".edit-location-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const loc = locations.find((l) => l.id === Number(btn.dataset.id));
      openLocationDialog(customerId, loc, redraw);
    });
  });
  container.querySelectorAll(".delete-location-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const loc = locations.find((l) => l.id === Number(btn.dataset.id));
      // Die Rückfrage nennt, was mitgeht (Tiefen-Audit A1): Netzwerkdaten und WLANs wandern mit in
      // den Papierkorb, Schränke und Geräte bleiben stehen und bekommen den Standort beim
      // Wiederherstellen zurück.
      let p = null;
      try {
        p = await api(`/api/locations/${loc.id}/delete-preview`);
      } catch {
        p = null;
      }
      const along = [];
      if (p && p.network_overview) along.push(p.domain_admin_password ? "Netzwerkdaten mit Domänen-Admin-Passwort" : "Netzwerkdaten");
      if (p && p.wlans) along.push(`${p.wlans} ${p.wlans === 1 ? "WLAN" : "WLANs"} mit Passwort`);
      const stay = [];
      if (p && p.racks) stay.push(`${p.racks} ${p.racks === 1 ? "Schrank" : "Schränke"}`);
      if (p && p.devices) stay.push(`${p.devices} ${p.devices === 1 ? "Gerät" : "Geräte"}`);
      const text =
        `Standort „${loc.name}“ in den Papierkorb legen?` +
        (along.length ? ` Mit ihm gehen: ${along.join(", ")}.` : "") +
        (stay.length ? ` ${stay.join(" und ")} bleiben ohne Standort erhalten.` : "") +
        " Alles lässt sich 30 Tage lang wiederherstellen.";
      if (!(await stackDialog.confirm(text))) return;
      try {
        await api(`/api/locations/${loc.id}`, { method: "DELETE" });
      } catch (err) {
        stackDialog.error(err.message);
        return;
      }
      showTrashToast();
      redraw();
    });
  });
}

// `opts.room`: neuer Schrank direkt in diesem Raum (Raumansicht) — Standort kommt vom Raum, Reihe wählbar.
function openNewRackDialog(customerId, locations, opts = {}) {
  const room = opts.room || null;
  // Only asks for a Standort when there's a real choice to make — one location (the common
  // case, including every freshly-migrated customer's auto-created "Hauptstandort") is picked
  // silently server-side, zero locations get one auto-created too (see resolveLocationId).
  openDialog(`
    <h2>${room ? `Neuer Schrank in „${escapeHtml(room.name)}“` : "Neuer Schrank"}</h2>
    <form id="rack-form">
      <label for="r-name">Name / Standort im Gebäude</label>
      <input id="r-name" name="name" type="text" required autofocus placeholder="z.B. Serverraum EG">
      ${
        room
          ? `<label for="r-room-row">Reihe</label>
             <select id="r-room-row" name="room_row">${room.row_names.map((n, i) => `<option value="${i + 1}">${escapeHtml(n)}</option>`).join("")}</select>
             <span class="hint">Der Schrank kommt ans rechte Ende der Reihe und steht am Standort des Raums.</span>`
          : locations.length > 1
          ? `<label for="r-location">Standort</label>
             <select id="r-location" name="location_id">
               ${locations.map((l) => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join("")}
             </select>`
          : ""
      }
      <label for="r-height">Höhe (HE)</label>
      <input id="r-height" name="height_u" type="number" min="1" max="60" value="42" required>
      <label for="r-depth">Innentiefe in mm <span class="muted">(optional)</span></label>
      <input id="r-depth" name="depth_mm" type="number" min="100" max="2000" step="1" aria-describedby="r-depth-hint">
      <span class="hint" id="r-depth-hint">Damit prüft die Ansicht, ob ein Gerät vorn und eines hinten auf derselben HE hintereinander passen.</span>
      <div id="r-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="r-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary" id="r-submit">Anlegen</button>
      </div>
    </form>
  `);
  document.getElementById("r-cancel").addEventListener("click", closeDialog);
  document.getElementById("rack-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    // Ein zweiter Klick (oder Enter) während der Anfrage würde einen zweiten, gleichnamigen Schrank anlegen.
    const submit = document.getElementById("r-submit");
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      const { rack } = await api(`/api/customers/${customerId}/racks`, {
        method: "POST",
        body: JSON.stringify({
          name: fd.get("name"), height_u: fd.get("height_u"), depth_mm: fd.get("depth_mm"), location_id: fd.get("location_id"),
          ...(room ? { room_id: room.id, room_row: Number(fd.get("room_row")) } : {}),
        }),
      });
      closeDialog();
      // Frischer Schrank ist leer: Er öffnet mit dem Hinweis „Freie HE anklicken …“, der Fokus liegt auf der ersten
      // freien HE (Enter öffnet das Schnell-Hinzufügen) — statt gleich den alten Gerätedialog aufzureißen.
      focusFirstSlotForRack = rack.id;
      window.location.hash = `#/schrank/${rack.id}`;
    } catch (err) {
      submit.disabled = false;
      stackDialog.fieldError(errorScope(document.getElementById("r-error")), err.message);
    }
  });
}

// Der Deep-Link `?tab=<key>&open=<id>` gilt genau einmal — die nächste Neuzeichnung derselben
// Liste (nach dem Speichern, nach einem Filterklick) soll den Dialog nicht erneut aufreißen.
function takeItDokuOpenId() {
  const id = itDokuOpenRecordId;
  itDokuOpenRecordId = null;
  return id;
}

// Kurzliste der VLANs im Netzwerk-Reiter: welche es gibt, mehr nicht — gepflegt werden sie auf
// ihrer eigenen Seite, die von hier verlinkt ist (Spec §4.1).
// `opts.fold`: der Abschnitt steht in einem aufklappbaren Kasten (netzFoldHtml), dessen Titel schon
// „VLANs" sagt — dann keine zweite Überschrift, dafür die Anzahl in den Titel.
async function renderVlanSummarySection(container, customerId, opts = {}) {
  if (!container) return;
  container.innerHTML = `
    ${opts.fold ? "" : `<h2 class="doku-subsection-title">VLANs</h2>`}
    <div id="vlan-summary-body">${loadingTextHtml("Lädt VLANs …")}</div>`;
  const body = document.getElementById("vlan-summary-body");
  let items = [];
  try {
    ({ items } = await api(`/api/customers/${customerId}/vlans`));
  } catch (err) {
    body.innerHTML = `<p class="muted">VLANs konnten nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (opts.fold) setNetzFoldCount(opts.fold, items.length);
  const link = `<a class="btn btn-ghost btn-sm" href="#/kunden/${customerId}/vlans">${meState.canWrite ? "VLANs bearbeiten" : "VLANs ansehen"}</a>`;
  if (items.length === 0) {
    body.innerHTML = `<p class="muted">Noch keine VLANs hinterlegt. ${link}</p>`;
    return;
  }
  const sorted = [...items].sort((a, b) => Number(a.vlan_id || 0) - Number(b.vlan_id || 0));
  body.innerHTML = `
    <ul class="vlan-summary">
      ${sorted
        .map(
          (v) => `<li class="vlan-summary-item">
            <span class="vlan-summary-id">VLAN ${escapeHtml(String(v.vlan_id ?? "—"))}</span>
            <span class="vlan-summary-name">${escapeHtml(v.name || "ohne Namen")}</span>
            ${v.bemerkung ? `<span class="muted vlan-summary-note">${escapeHtml(v.bemerkung)}</span>` : ""}
          </li>`
        )
        .join("")}
    </ul>
    <p class="doku-subsection-foot">${link}</p>`;
}

async function renderWlanSection(container, locationId) {
  const { items } = await api(`/api/locations/${locationId}/wlans`);
  // Anzahl in den Titel des aufklappbaren WLAN-Abschnitts (drawItDoku); ohne Kasten folgenlos.
  setNetzFoldCount("wlan", items.length);
  container.innerHTML = `
    <div class="field-group-header">
      <span></span>
      ${meState.canWrite ? `<button type="button" class="btn btn-ghost btn-sm" id="wlan-add-btn">+ WLAN hinzufügen</button>` : ""}
    </div>
    ${
      items.length === 0
        ? `<p class="muted">Noch kein WLAN hinterlegt.</p>`
        : `<div class="list">
      ${items
        .map(
          (w) => `
        <div class="list-row" data-id="${w.id}">
          <div>
            <div class="name">${escapeHtml(w.ssid)}</div>
            <div class="meta">${escapeHtml(w.verschluesselung || "—")} · <span class="mono sensitive-cell wlan-pw" data-id="${w.id}">${sensitiveWrapHtml(
            `wlan_${w.id}`,
            !!w.has_secret,
            `/api/wlans/${w.id}/reveal`
          )}</span></div>
          </div>
          <div class="actions">
            ${meState.canViewSecrets ? `<button type="button" class="btn btn-ghost btn-sm wlan-qr-btn" data-id="${w.id}" data-ssid="${escapeHtml(w.ssid)}" title="QR-Code zum Verbinden">QR-Code</button>` : ""}
            ${
              meState.canWrite
                ? `<button type="button" class="btn-icon wlan-edit-btn" data-id="${w.id}" title="Bearbeiten" aria-label="WLAN ${escapeHtml(w.ssid)} bearbeiten">${stackIcon("edit", 16)}</button>
                   <button type="button" class="btn-icon is-danger wlan-delete-btn" data-id="${w.id}" title="Löschen" aria-label="WLAN ${escapeHtml(w.ssid)} löschen">${stackIcon("close", 16)}</button>`
                : ""
            }
          </div>
        </div>
      `
        )
        .join("")}
    </div>`
    }
  `;
  wireSensitiveDisplays(container);
  function openWlanDialog(wlan) {
    const isEdit = !!wlan;
    openDialog(`
      <h2>${isEdit ? "WLAN bearbeiten" : "WLAN hinzufügen"}</h2>
      <form id="wlan-form">
        <label for="wlan-ssid">SSID</label>
        <input id="wlan-ssid" name="ssid" type="text" required autofocus value="${escapeHtml(wlan?.ssid || "")}">
        <label for="wlan-passwort">Passwort</label>
        ${
          meState.canViewSecrets
            ? passwordInputHtml("wlan-passwort", "passwort", "", { revealUrl: isEdit ? `/api/wlans/${wlan.id}/reveal` : "", hasValue: !!wlan?.has_secret })
            : `${passwordInputHtml("wlan-passwort", "passwort", "")}<p class="mt-1 muted">Leer lassen, um das bestehende Passwort nicht zu ändern.</p>`
        }
        ${isEdit ? secretHistoryHtml(`/api/wlans/${wlan.id}/secret-history`) : ""}
        <label for="wlan-verschluesselung">Verschlüsselung</label>
        <select id="wlan-verschluesselung" name="verschluesselung">
          ${selectOptions(["WPA2", "WPA3", "WEP", "Offen"], wlan?.verschluesselung || "")}
        </select>
        <div id="wlan-error" class="form-error field-error"></div>
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="wlan-cancel">Abbrechen</button>
          <button type="submit" class="btn btn-primary">${isEdit ? "Speichern" : "Hinzufügen"}</button>
        </div>
      </form>
    `);
    wirePasswordInputs(dialogContent);
    wireSecretHistory(dialogContent);
    document.getElementById("wlan-cancel").addEventListener("click", closeDialog);
    document.getElementById("wlan-form").addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      // Passwort nur, wenn es angefasst wurde (secretBodyValue) — sonst bleibt es auf dem Server stehen.
      const body = JSON.stringify({ ssid: fd.get("ssid"), passwort: secretBodyValue(ev.target, "passwort"), verschluesselung: fd.get("verschluesselung") });
      try {
        if (isEdit) await api(`/api/wlans/${wlan.id}`, { method: "PATCH", body });
        else await api(`/api/locations/${locationId}/wlans`, { method: "POST", body });
        closeDialog();
        renderWlanSection(container, locationId);
      } catch (err) {
        stackDialog.fieldError(errorScope(document.getElementById("wlan-error")), err.message);
      }
    });
  }
  document.getElementById("wlan-add-btn")?.addEventListener("click", () => openWlanDialog(null));
  container.querySelectorAll(".wlan-edit-btn").forEach((btn) => {
    btn.addEventListener("click", () => openWlanDialog(items.find((w) => String(w.id) === btn.dataset.id)));
  });
  container.querySelectorAll(".wlan-delete-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const w = items.find((x) => String(x.id) === btn.dataset.id);
      if (!await stackDialog.confirm(`WLAN „${w.ssid}“ in den Papierkorb legen? Es lässt sich 30 Tage lang wiederherstellen.`)) return;
      try {
        await api(`/api/wlans/${btn.dataset.id}`, { method: "DELETE" });
      } catch (err) {
        stackDialog.error(err.message);
        return;
      }
      showTrashToast();
      renderWlanSection(container, locationId);
    });
  });
  container.querySelectorAll(".wlan-qr-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      openDialog(`
        <h2>QR-Code · ${escapeHtml(btn.dataset.ssid)}</h2>
        <p class="muted">Zum Scannen mit dem Handy — verbindet direkt mit diesem WLAN.</p>
        <div class="qr-dialog-body">
          <img src="/api/wlans/${btn.dataset.id}/qrcode.svg" alt="WLAN-QR-Code für ${escapeHtml(btn.dataset.ssid)}" width="220" height="220">
        </div>
        <div class="actions"><button type="button" class="btn btn-ghost" id="wlan-qr-close">Schließen</button></div>
      `);
      document.getElementById("wlan-qr-close").addEventListener("click", closeDialog);
    });
  });
}

// Stammdaten eines Standorts (Netzwerk, Domäne, Systeme & Dienste). Seit den offenen Punkten der
// Übersicht-Runde (2026-09-22) zuerst eine kompakte LESEansicht (Definitionsliste, 2–3 Spalten) —
// man liest die Netzwerkdaten viel öfter, als man sie ändert. „Bearbeiten" öffnet das Formular.
//
// PUT /api/locations/:id/network-overview ist seit dem Tiefen-Audit A1 ein Teil-Update: ein nicht
// mitgeschicktes Feld bleibt stehen. Das Formular schickt trotzdem alle Felder (auch den Link der
// Telefonanlage) — wer ein Feld leert, schickt es leer mit.
async function renderNetworkOverviewSection(container, locationId, opts = {}) {
  // Scheitert das Laden (auch nach dem Speichern oder beim Öffnen von „Bearbeiten"), bleibt ein
  // benannter Fehlerzustand mit „Erneut laden" stehen statt einer unbehandelten Ablehnung.
  let overview;
  try {
    ({ overview } = await api(`/api/locations/${locationId}/network-overview`));
  } catch (err) {
    container.innerHTML = `<div class="callout callout-warn" role="alert"><p><span aria-hidden="true">!</span> Stammdaten konnten nicht geladen werden: ${escapeHtml(err.message)}</p>
      <button type="button" class="btn btn-secondary btn-sm" id="netz-retry-btn">Erneut laden</button></div>`;
    container.querySelector("#netz-retry-btn").addEventListener("click", () => renderNetworkOverviewSection(container, locationId, opts));
    return;
  }
  if (opts.edit && meState.canWrite) {
    drawNetworkOverviewForm(container, locationId, overview);
    return;
  }
  const valueHtml = (f) => {
    if (f.sensitive)
      return `<span class="mono sensitive-cell">${sensitiveWrapHtml(f.name, !!overview.has_secret, `/api/locations/${locationId}/network-overview/reveal`)}</span>`;
    const v = String(overview[f.name] || "").trim();
    const link = f.linkField ? String(overview[f.linkField] || "").trim() : "";
    const text = v ? escapeHtml(v) : `<span class="muted">—</span>`;
    return link
      ? `${text} <a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer" class="netz-link">Öffnen<span class="sr-only"> (${escapeHtml(f.label)}, neues Fenster)</span></a>`
      : text;
  };
  const filled = NETWORK_OVERVIEW_LAYOUT.filter((f) => (f.sensitive ? overview.has_secret : String(overview[f.name] || "").trim())).length;
  container.innerHTML = `
    <section class="card netz-stamm" data-fold="netz-stamm" aria-labelledby="netz-stamm-title">
      <div class="netz-stamm-head card-head">
        <h2 class="doku-subsection-title" id="netz-stamm-title">Stammdaten <span class="muted netz-stamm-count">${filled} von ${NETWORK_OVERVIEW_LAYOUT.length} Feldern ausgefüllt</span></h2>
        ${meState.canWrite ? `<button type="button" class="btn btn-secondary btn-sm" id="netz-edit-btn">Bearbeiten</button>` : ""}
        <span id="no-saved" class="st-text st-ok" role="status" hidden><span aria-hidden="true">✓</span> Gespeichert</span>
      </div>
      <div class="netz-stamm-groups">
        ${NETWORK_OVERVIEW_GROUPS.map(
          (g) => `
          <div class="netz-stamm-group">
            <h3>${escapeHtml(g.label)}</h3>
            <dl class="netz-dl">
              ${NETWORK_OVERVIEW_LAYOUT.filter((f) => f.group === g.key)
                .map((f) => `<div class="netz-dl-row"><dt>${escapeHtml(f.label)}</dt><dd>${valueHtml(f)}</dd></div>`)
                .join("")}
            </dl>
          </div>`
        ).join("")}
      </div>
    </section>`;
  wireSensitiveDisplays(container);
  // Einklappbar wie WLAN/IP-Plan/VLANs (Nutzerwunsch 2026-09-23), Zustand je Browser.
  if (window.stackFold) window.stackFold.wire(container, { storageKey: "doku.folds" });
  if (opts.saved) {
    const saved = container.querySelector("#no-saved");
    saved.hidden = false;
    setTimeout(() => (saved.hidden = true), 2500);
  }
  // „Bearbeiten" lädt die Stammdaten FRISCH: PUT ersetzt die ganze Zeile, und eine lange offene
  // Leseansicht würde sonst Änderungen eines Kollegen oder eines Imports überschreiben.
  container.querySelector("#netz-edit-btn")?.addEventListener("click", () => {
    renderNetworkOverviewSection(container, locationId, { edit: true });
  });
}

// Auswahlfeld, das einen gespeicherten Wert AUSSERHALB der Liste nicht verliert: ein Import oder
// eine ältere Fassung kann dort „3CX (Cloud)" o. ä. hinterlassen haben. Ohne diese Zeile stünde das
// Feld auf „—", und weil PUT die ganze Zeile ersetzt, wäre der Wert beim nächsten Speichern weg.
function networkSelectOptions(options, current) {
  const list = options.filter(Boolean);
  const cur = String(current || "");
  return selectOptions(cur && !list.includes(cur) ? [...list, cur] : list, cur);
}

function drawNetworkOverviewForm(container, locationId, overview) {
  container.innerHTML = `
    <form id="network-overview-form" class="card netz-stamm">
      <div class="netz-stamm-head">
        <h2 class="doku-subsection-title">Stammdaten bearbeiten</h2>
      </div>
      ${NETWORK_OVERVIEW_GROUPS.map(
        (g) => `
        <fieldset class="field-group">
          <legend>${escapeHtml(g.label)}</legend>
          <div class="form-grid">
            ${NETWORK_OVERVIEW_LAYOUT.filter((f) => f.group === g.key)
              .map(
                (f) => `
              <div class="field">
                <label for="no-${f.name}">${escapeHtml(f.label)}</label>
                ${
                  f.sensitive
                    ? meState.canViewSecrets
                      ? `${passwordInputHtml(`no-${f.name}`, f.name, "", {
                          revealUrl: `/api/locations/${locationId}/network-overview/reveal`,
                          hasValue: !!overview.has_secret,
                        })}${secretHistoryHtml(`/api/locations/${locationId}/network-overview/secret-history`)}`
                      : `${passwordInputHtml(`no-${f.name}`, f.name, "")}
                         <p class="mt-1 muted">Leer lassen, um das bestehende Passwort nicht zu ändern — du kannst es nicht einsehen.</p>`
                    : f.options
                    ? `<select id="no-${f.name}" name="${f.name}">${networkSelectOptions(f.options, overview[f.name])}</select>`
                    : `<input id="no-${f.name}" name="${f.name}" type="text" value="${escapeHtml(overview[f.name] || "")}">`
                }
                ${
                  f.linkField
                    ? `<label for="no-${f.linkField}" class="mt-2">Link ${escapeHtml(f.label)}</label>
                       <input id="no-${f.linkField}" name="${f.linkField}" type="url" placeholder="https://..." value="${escapeHtml(overview[f.linkField] || "")}">`
                    : ""
                }
              </div>`
              )
              .join("")}
          </div>
        </fieldset>`
      ).join("")}
      <div id="no-error" class="form-error field-error"></div>
      <div class="actions">
        <button type="button" class="btn btn-ghost" id="no-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>`;
  wirePasswordInputs(container);
  wireSecretHistory(container);
  container.querySelector("#no-" + NETWORK_OVERVIEW_LAYOUT[0].name)?.focus();
  container.querySelector("#no-cancel").addEventListener("click", () => renderNetworkOverviewSection(container, locationId));
  container.querySelector("#network-overview-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    // Voll-Ersatz: jedes Feld der Übersicht, immer.
    const body = {};
    NETWORK_OVERVIEW_LAYOUT.forEach((f) => {
      // Das Passwort nur, wenn es angefasst wurde — sonst bleibt es auf dem Server stehen.
      body[f.name] = f.sensitive ? secretBodyValue(ev.target, f.name) : fd.get(f.name) ?? "";
      if (f.linkField) body[f.linkField] = fd.get(f.linkField) ?? "";
    });
    try {
      await api(`/api/locations/${locationId}/network-overview`, { method: "PUT", body: JSON.stringify(body) });
    } catch (err) {
      stackDialog.fieldError(errorScope(container.querySelector("#no-error")), err.message);
      return;
    }
    renderNetworkOverviewSection(container, locationId, { saved: true });
  });
}

