// customer-facts-ui.js — die Karten im Kunden-Überblick, die man am Telefon und vor Ort braucht (2026-12-23).
//
// Bis dahin zeigte der Überblick (#/kunden/:id) zuerst, was ein Agent meldet; Gateway, DNS, öffentliche IP und die Schränke lagen
// zwei Klicks dahinter, und bei einem Kunden ohne Agent bestand die Seite fast nur aus leeren Karten. Hier stehen:
//   Netzwerk               die ausgefüllten Stammdaten eines Standorts mit Kopierknopf, darunter in einer Zeile, was noch fehlt
//   Standorte & Schränke   je Standort die Räume und Schränke, jeder Schrank genau ein Klick
//   Läuft ab               Lizenzen und Assets der nächsten 90 Tage in einer Liste (die Karte fehlt, wenn nichts abläuft)
//
// Klassisches Skript, geladen VOR customer-overview-ui.js (das die Karten einsetzt) und nach app.js, app-itdoku.js (Felder:
// NETWORK_OVERVIEW_LAYOUT) und app-itdoku-tabs.js (networkValueHtml, networkFieldFilled). Aufgerufen wird erst aus renderCustomerDashboard.

const coDeviceCountText = (n) => `${n} ${n === 1 ? "Gerät" : "Geräte"}`;

// --- Netzwerk ----------------------------------------------------------------------------------------

// Der Hauptstandort: der mit den meisten Geräten (Zahlen aus dem Dashboard) bzw. Schränken; bei Gleichstand der erste der Liste.
function coMainLocation(locations) {
  const size = (l) => (l.device_count || 0) + (l.rack_count || 0);
  return (locations || []).reduce((best, l) => (!best || size(l) > size(best) ? l : best), null);
}

// Der Inhalt der Karte zu EINEM Standort. overview = Antwort von GET /api/locations/:id/network-overview.
function coNetworkBodyHtml({ customerId, locationId, overview }) {
  const rows = NETWORK_OVERVIEW_LAYOUT.filter((f) => networkFieldFilled(f, overview));
  const missing = NETWORK_OVERVIEW_LAYOUT.filter((f) => !networkFieldFilled(f, overview));
  const edit = escapeHtml(window.dokuNav.customerTabHref(customerId, "netzwerk", `location=${locationId}&open=bearbeiten`));
  if (rows.length === 0) {
    return `<p class="muted m-0">Für diesen Standort ist noch nichts eingetragen.</p>
      ${meState.canWrite ? `<p class="mt-3 mb-0"><a class="btn btn-secondary btn-sm" href="${edit}">Netzwerkdaten eintragen</a></p>` : ""}`;
  }
  return `<dl class="kv-list co-facts">${rows.map((f) => `<dt>${escapeHtml(f.short || f.label)}</dt><dd>${networkValueHtml(f, overview, locationId)}</dd>`).join("")}</dl>
    ${missing.length ? `<p class="muted text-xs mt-2 mb-0">Fehlt noch: ${missing.map((f) => escapeHtml(f.label)).join(", ")}.${
      meState.canWrite ? ` <a href="${edit}">Ergänzen</a>` : ""}</p>` : ""}`;
}

// locationId: der gezeigte Standort, immer einer aus locations (null nur, wenn der Kunde keinen hat); so auch coMountNetwork.
function coNetworkCardHtml({ customerId, locations, locationId }) {
  const several = locations.length > 1;
  const pick = several
    ? `<label class="sr-only" for="co-net-location">Standort</label><select id="co-net-location" class="co-net-location">${locations
      .map((l) => `<option value="${l.id}"${l.id === locationId ? " selected" : ""}>${escapeHtml(l.name)}</option>`).join("")}</select>`
    : "";
  const all = window.dokuNav.customerTabHref(customerId, "netzwerk", several ? `location=${locationId}` : "");
  return `<section class="card" id="co-network">
    <div class="card-head"><h2>Netzwerk</h2><span class="card-meta">${pick}<a href="${escapeHtml(all)}" id="co-net-all">Alle Angaben</a></span></div>
    <div id="co-network-body">${locations.length ? `<p class="muted text-sm m-0">Lädt Netzwerkdaten …</p>`
      : `<p class="muted m-0">Noch kein Standort angelegt. Netzwerkdaten gehören zu einem Standort.</p>`}</div>
  </section>`;
}

// Lädt die Stammdaten des gewählten Standorts nach und verdrahtet Auswahl, Kopieren und Aufdecken. Fällt der Abruf aus, sagt es
// nur diese Karte. Der gewählte Standort gilt danach auch im Reiter Netzwerk (itDokuActiveLocationId).
async function coMountNetwork({ customerId, locations, locationId, token }) {
  const body = document.getElementById("co-network-body");
  if (!body || !locations.length) return;
  const select = document.getElementById("co-net-location");
  let turn = 0;
  const load = async (id) => {
    const mine = ++turn;
    itDokuActiveLocationId = id;
    const all = document.getElementById("co-net-all");
    if (all && locations.length > 1) all.href = window.dokuNav.customerTabHref(customerId, "netzwerk", `location=${id}`);
    let html;
    try {
      const { overview } = await api(`/api/locations/${id}/network-overview`);
      html = coNetworkBodyHtml({ customerId, locationId: id, overview });
    } catch (err) {
      html = `<p class="muted m-0">Netzwerkdaten konnten nicht geladen werden: ${escapeHtml(err.message)}</p>`;
    }
    if (mine !== turn || dpRouteMoved(token) || !body.isConnected) return;
    body.innerHTML = html;
    wireSensitiveDisplays(body);
  };
  stackCopy.wire(body);
  select?.addEventListener("change", () => load(Number(select.value)));
  await load(locationId);
}

// --- Standorte & Schränke ----------------------------------------------------------------------------

const CO_RACKS_SHOWN = 12;

// Eine Zeile je Schrank: Name, Balken der belegten Höhe, „7 von 42 HE“ – die ganze Zeile öffnet den Schrank.
function coRackRowHtml(r) {
  const used = Number(r.used_u) || 0;
  const height = Number(r.height_u) || 0;
  return `<li><a class="co-rack" href="#/schrank/${r.id}"><span class="co-rack-name">${escapeHtml(r.name)}</span>
    <span class="bar-track" aria-hidden="true"><span class="bar-fill" data-bar="${height ? Math.round((used / height) * 100) : 0}"></span></span>
    <span class="co-rack-use">${used} von ${height} HE</span></a></li>`;
}

// Räume und Schränke eines Standorts: erst die Räume mit ihren Schränken in Reihenfolge, dann die Schränke ohne Raum.
function coRackListHtml(racks, rooms) {
  if (!racks.length && !rooms.length) return "";
  const besideHtml = (list) => (list.length > 1 ? `<a class="text-xs" href="${window.dokuRackCanvas.sideBySideHash(list.map((r) => r.id))}">nebeneinander</a>` : "");
  const byPlace = (a, b) => (a.room_row || 0) - (b.room_row || 0) || (a.room_pos || 0) - (b.room_pos || 0);
  // Die Grenze zählt über alle Räume des Standorts.
  let left = CO_RACKS_SHOWN;
  const rowsHtml = (list) => {
    const part = list.slice(0, left);
    left -= part.length;
    return part.map(coRackRowHtml).join("");
  };
  const groups = rooms.map((room) => {
    const own = racks.filter((r) => r.room_id === room.id).sort(byPlace);
    return `<li class="co-room"><a href="#/raum/${room.id}">${escapeHtml(room.name)}</a>${besideHtml(own)}</li>${rowsHtml(own)}`;
  });
  const roomIds = new Set(rooms.map((x) => x.id));
  const free = racks.filter((r) => !roomIds.has(r.room_id));
  if (free.length) {
    // Ein einzelner Schrank an einem Standort ohne Räume braucht keine Überschrift.
    if (rooms.length || free.length > 1) groups.push(`<li class="co-room"><span class="muted">${rooms.length ? "Ohne Raum" : "Schränke"}</span>${besideHtml(free)}</li>`);
    groups.push(rowsHtml(free));
  }
  const rest = racks.length - CO_RACKS_SHOWN;
  return `<ul class="co-racks">${groups.join("")}</ul>${rest > 0 ? `<p class="muted text-xs mt-1 mb-0">und ${rest} weitere ${rest === 1 ? "Schrank" : "Schränke"}</p>` : ""}`;
}

// locations: Standorte aus dem Dashboard (mit Zahlen); details: dieselben aus /api/customers/:id (Adresse, Zugang).
function coPlacesCardHtml({ customerId, locations, details = [], racks = [], rooms = [], counts }) {
  const href = escapeHtml(window.dokuNav.customerTabHref(customerId, "standorte"));
  const known = new Set(locations.map((l) => l.id));
  const list = locations.map((l) => {
    const d = details.find((x) => x.id === l.id) || {};
    const address = [d.street, [d.zip, d.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    const facts = [address, d.access_notes ? `Zugang: ${d.access_notes}` : "", l.notes].filter(Boolean);
    return `<li class="loc-item"><div class="loc-main">
        <div class="loc-head">
          <a class="loc-name" href="${href}">${escapeHtml(l.name)}</a>
          ${meState.canWrite ? `<button type="button" class="btn btn-ghost btn-sm loc-import-btn" data-id="${l.id}" data-name="${escapeHtml(l.name)}">Importieren</button>` : ""}
        </div>
        ${facts.map((x) => `<div class="loc-notes">${escapeHtml(x)}</div>`).join("")}
        <div class="loc-stats">
          <span>${coDeviceCountText(l.device_count)}</span>
          <span>${l.rack_device_count} im Schrank</span>
          <span>${l.wlan_count} ${l.wlan_count === 1 ? "WLAN" : "WLANs"}</span>
        </div>
        ${coRackListHtml(racks.filter((r) => r.location_id === l.id), rooms.filter((x) => x.location_id === l.id))}
      </div></li>`;
  });
  const lost = racks.filter((r) => !known.has(r.location_id));
  const lostRooms = rooms.filter((x) => !known.has(x.location_id));
  if (counts.devices_without_location > 0 || lost.length || lostRooms.length) {
    list.push(`<li class="loc-item loc-item-unassigned"><div class="loc-main">
        <span class="loc-name">Ohne Standort</span>
        ${counts.devices_without_location > 0 ? `<div class="loc-stats"><a href="#/kunden/${customerId}/geraete">${coDeviceCountText(counts.devices_without_location)} noch keinem Standort zugeordnet</a></div>` : ""}
        ${coRackListHtml(lost, lostRooms)}</div></li>`);
  }
  return `<section class="card" id="co-places"><div class="card-head"><h2>Standorte &amp; Schränke</h2><span class="card-meta"><a href="${href}">Alle</a></span></div>
    ${list.length ? `<ul class="loc-list">${list.join("")}</ul>` : `<p class="muted m-0">Noch kein Standort angelegt.</p>`}</section>`;
}

// --- Läuft ab ----------------------------------------------------------------------------------------

const CO_EXPIRING_SHOWN = 6;

// Wohin eine Frist führt: Lizenz und Zugang öffnen ihren Datensatz, alles andere geht auf die Adresse aus der Fristenliste (Asset, Gerät,
// Microsoft 365).
function coExpiringHref(customerId, x) {
  if (x.kind === "license") return window.dokuNav.customerTabHref(customerId, "lizenzen", `open=${x.id}`);
  if (x.kind === "credential") return `#/kunden/${customerId}/zugaenge?open=${x.id}`;
  return `#${x.url}`;
}
// „Lizenz“ allein sagt genug; bei den übrigen Arten nennt das Feld, was fällig ist („Garantie bis“, „Erneuerung fällig“).
const coExpiringKind = (x) => (x.kind === "license" || x.kind === "warranty" || x.kind === "rackcheck" ? x.typeName : [x.typeName, x.field].filter(Boolean).join(" · "));
// Restzeit in Worten, bis 30 Tage mit Zeichen und Farbe (Stufen wie assets.js expiryLevel: bis 14 Tage kritisch).
// Ein Termin (Schrankprüfung) läuft nicht ab, er ist fällig: „überfällig seit …“, „heute fällig“.
function coTimeLeftHtml(days, kind) {
  const dayWord = (n) => (n === 1 ? "Tag" : "Tagen");
  const termin = kind === "rackcheck";
  if (days < 0) return `<span class="st-text st-crit"><span aria-hidden="true">✕</span> ${termin ? `überfällig seit ${-days} ${dayWord(-days)}` : `seit ${-days} ${dayWord(-days)} abgelaufen`}</span>`;
  if (days === 0) return `<span class="st-text st-crit"><span aria-hidden="true">!</span> ${termin ? "heute fällig" : "läuft heute ab"}</span>`;
  if (days <= 30) return `<span class="st-text ${days <= 14 ? "st-crit" : "st-warn"}"><span aria-hidden="true">!</span> in ${days} ${dayWord(days)}</span>`;
  return `in ${days} Tagen`;
}
// expiring: { days, total, items } aus dem Dashboard – Zeitraum, Zahl aller Fristen, die nächsten davon (das Nächste zuerst).
function coExpiringCardHtml({ customerId, expiring }) {
  const { days = 90, total = 0, items = [] } = expiring || {};
  if (!items.length) return "";
  return `<section class="card" id="co-expiring"><div class="card-head"><h2>Läuft ab</h2><span class="card-meta"><a href="#/fristen?tage=${days}&amp;kunde=${customerId}">Alle ${total}</a></span></div>
    <ul class="dash-list">${items.slice(0, CO_EXPIRING_SHOWN).map((x) => `<li>
      <span class="dash-list-main"><a href="${escapeHtml(coExpiringHref(customerId, x))}">${escapeHtml(x.title)}</a></span>
      <span class="dash-list-meta muted">${coTimeLeftHtml(x.daysLeft, x.kind)} · ${escapeHtml(coExpiringKind(x))}</span></li>`).join("")}</ul></section>`;
}

// --- Kein Agent --------------------------------------------------------------------------------------

// Leiser Hinweis am Ende: ohne Agent fehlt nichts an der Dokumentation, nur die Überwachung.
function coNoAgentsCardHtml(customerId) {
  return `<section class="card" id="co-no-agent"><div class="card-head"><h2>Überwachung</h2></div>
    <p class="m-0 muted text-sm">Kein Gerät mit Agent. Mit einem Agenten kommen Zustand, Alarme, Patching und Software dazu.</p>
    ${can("rmm.enrollment.manage") ? `<p class="mt-2 mb-0"><a class="btn btn-secondary btn-sm" href="#/kunden/${customerId}/rmm?abschnitt=installation">Agent installieren</a></p>` : ""}</section>`;
}
