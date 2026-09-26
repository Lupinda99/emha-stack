// Geräteakte (Paket T, Ausbau-Playbook 2026-09-24) — docs/plans/2026-09-24-geraeteakte.md.
//
// Eigene Datei statt eines Blocks in app.js: ein anderer Agent baut zeitgleich an
// Fristen-Erinnerungen in app.js/server.js, diese Datei berührt keins von beidem außer über die
// zwei Routenzeilen in app.js' routeAfterCustomer() und den einen <script>-Tag in index.html.
//
// Lädt als klassisches (nicht-Modul-)Skript nach app.js: `view`, `api`, `escapeHtml`,
// `loadingHtml`, `dispatchRoute`, `setHeaderPath`, `setShellCustomer`, `relativeTimeDe` sind
// globale Bindungen aus app.js und hier direkt nutzbar (die Ladereihenfolge der beiden Dateien
// untereinander ist egal — `routeAfterCustomer` ruft `renderDeviceFile`/`renderDeviceFileList`
// erst beim ersten hashchange auf, wenn beide Skripte längst ausgeführt sind).
"use strict";

// --- Schlüssel ----------------------------------------------------------------------------------
// `g<id>` (general_devices) / `r<id>` (Schrankgerät aus devices) — die nackte id ist über beide
// Tabellen NICHT eindeutig (Spec), deshalb ist der Schlüssel der einzige verlässliche Bezug.
function parseDeviceKey(key) {
  const m = /^([gr])([1-9][0-9]*)$/i.exec(String(key || "").trim());
  if (!m) return null;
  return { source: m[1].toLowerCase() === "g" ? "general" : "rack", id: Number(m[2]), key: `${m[1].toLowerCase()}${m[2]}` };
}

// Status nie nur über Farbe (Bauregel 20/21): Zeichen + Wort, die Punktfarbe ist nur Zusatz.
function stateBadge(kind, label) {
  const dot = kind === "ok" ? "is-ok" : kind === "bad" ? "is-fail" : "is-stale";
  const sign = kind === "ok" ? "✓" : kind === "bad" ? "✕" : "—";
  return `<span class="dot ${dot}" aria-hidden="true"></span>${sign} ${escapeHtml(label)}`;
}

// Live-Befund 2 (Paket T2): der Typ eines Schrankgeräts ist ein fester enum-Wert (switch/
// patchpanel/firewall/router/server/ups/other, s. server.js DEVICE_TYPES) und wurde bisher roh
// angezeigt ("firewall" klein statt "Firewall"). TYPE_LABELS (app.js, lädt vor dieser Datei) ist
// schon die Bezeichnungstabelle, die der Rack-Editor selbst benutzt — hier wiederverwendet statt
// einer zweiten Kopie. Ein general_devices-Gerätetyp ist Freitext (kein enum); trifft er zufällig
// exakt einen der sieben Schlüssel (z. B. weil jemand "firewall" eingetragen hat), wird er
// derselben Bezeichnung angeglichen — sonst bleibt er unverändert stehen.
function typeLabel(kind) {
  const k = String(kind || "").trim();
  if (!k) return "";
  const known = typeof TYPE_LABELS === "object" && TYPE_LABELS ? TYPE_LABELS[k.toLowerCase()] : null;
  return known || k;
}

// --- Namensähnlichkeit fürs Verknüpfen (Live-Befund 1/4) ----------------------------------------
// Vorschläge nach gleichem/ähnlichem Namen: normalisiert (klein, nur Buchstaben/Ziffern getrennt
// durch je ein Leerzeichen) und dann exakt / Teilstring / gemeinsame Wörter — bewusst keine
// Bibliothek für echte Fuzzy-Distanz, das Beispiel aus der Spec ("Firewall FW-01" ↔ "FW-01") ist
// mit einem Teilstring-Treffer schon abgedeckt, mehr bräuchte mehr Erklärungsaufwand als Nutzen.
function normalizeDeviceName(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9äöüß]+/g, " ").trim();
}
function deviceNameSimilarity(a, b) {
  const na = normalizeDeviceName(a);
  const nb = normalizeDeviceName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 100;
  if (na.includes(nb) || nb.includes(na)) return 80;
  const ta = new Set(na.split(" ").filter((w) => w.length > 1));
  const tb = new Set(nb.split(" ").filter((w) => w.length > 1));
  let common = 0;
  for (const w of ta) if (tb.has(w)) common++;
  return common > 0 ? Math.min(70, 30 + common * 20) : 0;
}
// Vorschläge zu EINEM Schrankgerät, gegen eine Liste von {id, name}: Top-Treffer zuerst, nur
// echte (score > 0), höchstens `limit`.
function suggestLinkCandidates(rackName, generalItems, limit = 5) {
  return (generalItems || [])
    .map((g) => ({ ...g, score: deviceNameSimilarity(rackName, g.name) }))
    .filter((g) => g.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "de"))
    .slice(0, limit);
}

function fmtDateTime(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "—";
  }
}

// Online-Einstufung eines RMM-Agenten — dieselben Schwellen wie renderDeviceRail/deviceStatus in
// app.js (DEVICE_ONLINE_MINUTES/DEVICE_STALE_HOURS), hier eigenständig gehalten: ein Import aus
// app.js wäre eine stille Kopplung an dessen interne Variablen, die diese Datei laut Auftrag
// gerade vermeiden soll.
function agentOnlineState(lastSeenAt) {
  if (!lastSeenAt) return { kind: "unknown", label: "Noch nie gemeldet" };
  const minutes = (Date.now() - new Date(lastSeenAt).getTime()) / 60000;
  const ago = typeof relativeTimeDe === "function" ? relativeTimeDe(Date.now() - new Date(lastSeenAt).getTime()) : fmtDateTime(lastSeenAt);
  if (minutes <= 10) return { kind: "ok", label: `Online (${ago})` };
  if (minutes <= 24 * 60) return { kind: "stale", label: `Zuletzt ${ago}` };
  return { kind: "bad", label: `Zuletzt ${ago}` };
}

function wireFolds() {
  if (window.stackFold) window.stackFold.wire(view, { storageKey: "doku.folds" });
}

// --- Kopf: Mehr-Menü-Aktionen --------------------------------------------------------------------
// "Fernzugriff": es gibt keinen eigenständigen Knopf, der ohne die Werkzeuge-Reiter-Seite
// aufrufbar wäre (renderRemoteTool in rmm-access-ui.js rendert IN einen dort vorhandenen Bereich)
// — der Menüpunkt verlinkt deshalb auf genau diesen vorhandenen Reiter, statt die Funktion hier
// zu duplizieren (Bauregel: keine App-eigenen Kopien gemeinsamer Bausteine).
function moreMenuHtml(items) {
  const id = "device-file-more-list";
  return `
    <div class="more-menu">
      <button type="button" class="btn btn-secondary" data-more-menu aria-haspopup="true" aria-expanded="false" aria-controls="${id}">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5" r="1.4"></circle><circle cx="12" cy="12" r="1.4"></circle><circle cx="12" cy="19" r="1.4"></circle></svg>
        Mehr
      </button>
      <div class="menu more-menu-list" id="${id}" role="menu" hidden>
        ${items
          // Ein Eintrag ohne auflösbares Ziel (z. B. "Etikett drucken" ohne central_id, oder ein
          // Modul, das links.js gerade nicht kennt) fällt raus, statt als toter Link zu erscheinen.
          .filter((it) => it && (it.href || it.action))
          .map((it) =>
            it.href
              ? `<a class="menu-item" role="menuitem" href="${it.href}"${it.external ? ' target="_blank" rel="noopener"' : ""}>${escapeHtml(it.label)}</a>`
              : `<button type="button" class="menu-item" role="menuitem" data-action="${it.action}">${escapeHtml(it.label)}</button>`
          )
          .join("")}
      </div>
    </div>`;
}

// --- Übersicht: Route ------------------------------------------------------------------------

async function renderDeviceFile(customerId, key) {
  view.innerHTML = loadingHtml("Lädt Geräteakte...");
  const parsed = parseDeviceKey(key);
  const customer = await api(`/api/customers/${customerId}`).then((r) => r.customer).catch(() => null);
  if (!parsed) return renderDeviceFileNotFound(customerId, customer);
  setShellCustomer(customer);

  let detail;
  try {
    detail =
      parsed.source === "general"
        ? await api(`/api/general-devices/${parsed.id}/detail`)
        : await api(`/api/devices/${parsed.id}/detail`);
  } catch {
    // Alter Link auf ein zusammengeführtes Gerät (g<alt>, z. B. aus einem Ticket): zur Akte des
    // behaltenen Geräts weiterleiten (device_key_aliases, Tiefen-Audit A1).
    if (parsed.source === "general") {
      const resolved = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(parsed.key)}/resolve`).catch(() => null);
      if (resolved && resolved.key && resolved.key !== parsed.key) {
        window.location.hash = `/kunden/${customerId}/geraet/${resolved.key}`;
        return;
      }
    }
    return renderDeviceFileNotFound(customerId, customer);
  }

  // Ein verknüpftes Schrankgerät leitet auf die Akte seines general_devices-Datensatzes um (Spec:
  // "r<id> leitet auf g<id> um") — EIN Gerät, eine Akte.
  if (parsed.source === "rack" && detail.linkedGeneralDevice && detail.linkedGeneralDevice.id) {
    window.location.hash = `/kunden/${customerId}/geraet/g${detail.linkedGeneralDevice.id}`;
    return;
  }

  return parsed.source === "general"
    ? renderGeneralDeviceFile(customerId, customer, parsed.key, detail)
    : renderRackDeviceFile(customerId, customer, parsed.key, detail);
}

function renderDeviceFileNotFound(customerId, customer) {
  setHeaderPath(...(customer ? [[customer.name, `#/kunden/${customerId}`]] : []), "Gerät");
  view.innerHTML = `
    <div class="empty-state">
      <h2>Gerät nicht gefunden</h2>
      <p>Dieses Gerät gibt es nicht (mehr), oder der Schlüssel in der Adresse ist ungültig.</p>
      <a class="btn btn-primary" href="#/kunden/${customerId}/geraete-alle">Zur Geräteliste</a>
    </div>`;
}

// --- Karte: general_devices ------------------------------------------------------------------

async function renderGeneralDeviceFile(customerId, customer, key, detail) {
  const d = detail.device;
  const centralId = customer && customer.central_id;
  const ip = (d.ip_adresse || "").trim();
  const agentState = detail.agent ? agentOnlineState(detail.agent.last_seen_at || detail.agent.last_heartbeat_at) : null;

  setHeaderPath([customer ? customer.name : "Kunde", `#/kunden/${customerId}`], ["Geräte", `#/kunden/${customerId}/geraete-alle`], d.name);
  setShellCustomer(customer);

  const ticketHref = centralId
    ? `${moduleUrlDF("tickets", "/#/new", { customer: centralId, title: `Gerät: ${d.name}`, source: "doku-geraeteakte", device: key })}`
    : null;

  view.innerHTML = `
    <div class="view-header">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${customerId}">${escapeHtml(customer ? customer.name : "Kunde")}</a> / <a href="#/kunden/${customerId}/geraete-alle">Geräte</a></div>
        <h1>${escapeHtml(d.name)}</h1>
        <p>${[typeLabel(d.geraetetyp), d.location_name, ip].filter(Boolean).map(escapeHtml).join(" · ")}${agentState ? ` · ${stateBadge(agentState.kind, agentState.label)}` : " · " + stateBadge("unknown", "Kein Agent")}</p>
      </div>
      <div class="cluster">
        ${ticketHref ? `<a class="btn btn-primary" href="${ticketHref}">Ticket anlegen</a>` : ""}
        ${moreMenuHtml([
          { label: "Etikett drucken", href: centralId ? `${moduleUrlDF("labels", "", { doku: centralId, devices: key })}` : null },
          // lookup hat (Stand Paket T) keine eigene Deep-Link-Konvention zum Vorbelegen eines
          // Ziels — der Menüpunkt öffnet die App, die IP muss dort von Hand eingetragen werden.
          ip ? { label: `In ${window.stack.appName("lookup")} prüfen`, href: moduleUrlDF("lookup", "", {}) } : null,
          ip ? { label: `In ${window.stack.appName("status")} überwachen`, action: "monitor" } : null,
          detail.agent ? { label: "Im RMM öffnen", href: `#/kunden/${customerId}/geraete/${d.id}?tab=werkzeuge` } : null,
          { label: "Bearbeiten", href: `#/kunden/${customerId}/geraete/${d.id}` },
          // Netzwerkplan (Paket R, 2026-09-24): hebt diesen Knoten in der Grafik hervor.
          { label: "Im Netzwerkplan zeigen", href: `#/kunden/${customerId}/netzwerkplan?geraet=${key}` },
        ])}
      </div>
    </div>

    <div id="device-file-incident" class="stack" style="margin-bottom:var(--space-3);"></div>
    <div id="device-file-maint" class="stack" style="margin-bottom:var(--space-3);"></div>

    <div class="device-file-grid">
      <section class="card" data-fold="stammdaten">
        <h2>Stammdaten</h2>
        <dl class="def-list">
          ${defRow("Typ", typeLabel(d.geraetetyp))}
          ${defRow("Standort", d.location_name)}
          ${defRow("IP-Adresse", d.ip_adresse)}
          ${defRow("MAC-Adresse", d.mac_adresse)}
          ${defRow("Betriebssystem", d.os)}
          ${defRow("Seriennummer", d.serial)}
          ${defRow("Garantie bis", formatDateDe(d.warranty_until))}
          ${defRow("Notizen", d.bemerkungen)}
          ${defRow("Zuletzt gemeldet", d.last_seen_at ? `${fmtDateTime(d.last_seen_at)} (${escapeHtml(d.last_source || "")})` : null)}
        </dl>
      </section>

      <section class="card" data-fold="verknuepfung"><h2>Verknüpfung</h2><div id="device-file-link">${loadingTextHtml("Lädt Verknüpfung...")}</div></section>

      <section class="card" data-fold="zugaenge"><h2>Zugänge</h2>${renderAccessCard(d)}</section>

      ${detail.agent ? renderRmmCard(customerId, d, detail) : ""}

      ${detail.agent ? `<section class="card" data-fold="leistung"><h2>Leistungsverlauf</h2><div id="device-file-perf"></div></section>` : ""}

      <section class="card" data-fold="tickets"><h2>Tickets</h2><div id="device-file-tickets">${loadingTextHtml("Lädt Tickets...")}</div></section>

      <section class="card" data-fold="runbooks"><h2>Runbooks</h2><div id="device-file-runbooks">${loadingTextHtml("Lädt Durchläufe...")}</div></section>

      <section class="card" data-fold="notfallplan" id="device-file-emergency-card" hidden><h2>Notfallplan</h2><div id="device-file-emergency"></div></section>

      <section class="card" data-fold="ueberwachung"><h2>Überwachung</h2><div id="device-file-monitors">${loadingTextHtml("Lädt Überwachung...")}</div></section>

      <section class="card" data-fold="wissen"><h2>Wissen</h2><div id="device-file-knowledge">${loadingTextHtml("Sucht Wissenseinträge...")}</div></section>

      ${renderDocumentsCard(detail.documents)}
      ${renderAuditCard(detail.audit)}
    </div>
  `;
  wireFolds();
  wireMoreMenuActions(customerId, key, { host: ip, deviceName: d.name, centralId });
  wireAccessCard(d);
  loadTicketsCard(customerId, key);
  loadRunbooksCard(customerId, key);
  loadEmergencyCard(customerId, key);
  loadMonitorsCard(customerId, [ip, d.name].filter(Boolean));
  loadRackLinkCard(customerId, key, d);
  loadKnowledgeCard(customerId, key, [d.name, typeLabel(d.geraetetyp), d.os].filter(Boolean).join(" "));
  // Tiefe-Runde (rmm-worklist-ui.js): Wartungsmodus (R6) und Leistungsverlauf (R8).
  if (typeof mountDeviceMaintenance === "function") mountDeviceMaintenance(document.getElementById("device-file-maint"), customerId, d.id, d.name);
  // Vorfall-Modus (rmm-incident-ui.js, P1-1): Banner bzw. Knopf „Vorfall melden …".
  if (typeof mountDeviceIncident === "function") mountDeviceIncident(document.getElementById("device-file-incident"), customerId, d.id, d.name);
  if (detail.agent && typeof mountDevicePerformance === "function") mountDevicePerformance(document.getElementById("device-file-perf"), d.id);
}

// --- Karte: Zugänge (general_devices' eigene Benutzername/Passwort-Felder) --------------------
// access_credentials (die "Zugänge" der übrigen doku-Ansichten) hat KEIN Gerätefeld (geprüft:
// migrations/001/021) — ein Zugang lässt sich dort nicht an ein Gerät hängen. Was es gibt, ist das
// Gerät selbst: general_devices führt Benutzername/Passwort schon lange als eigene Felder (Kap.
// "Zugang" in RECORD_TYPES, server.js registerRecordType "general_devices"), maskiert bisher aber
// nur im generischen Datensatz-Dialog, nicht in der Geräteakte. Diese Karte zeigt genau diese
// Felder — dieselbe Komponente (sensitiveWrapHtml/wireSensitiveDisplays, app.js), keine neue
// Entschlüsselung: /api/general-devices/:id/detail liefert nur `has_secret` (Paket doku-passwort),
// Auge/Kopieren holen den Wert per POST /api/general-devices/:id/reveal (Recht + Verlaufseintrag).
function renderAccessCard(d) {
  return `
    <dl class="def-list">
      ${defRow("Benutzername", d.username)}
      <div class="def-row"><dt>Passwort</dt><dd class="mono">${sensitiveWrapHtml("passwort", !!d.has_secret, `/api/general-devices/${d.id}/reveal`)}</dd></div>
    </dl>
    ${!d.username && !d.has_secret ? `<p class="muted">Keine Zugangsdaten am Gerät hinterlegt.</p>` : ""}
  `;
}
// Der Wert kommt über data-reveal-url am Element (wireSensitiveDisplays), nicht aus `d`.
function wireAccessCard() {
  wireSensitiveDisplays(view);
}

// Uhrzeit des Geräts (Tiefen-Audit A8, P1-5): erst ab 2 Minuten Abweichung erwähnenswert — eine
// falsche Uhr lässt Befehle beim Agenten still verfallen. Zeichen + Wort, nicht nur Farbe.
function clockSkewRow(m) {
  const s = m ? m.clock_skew_seconds : null;
  if (s === null || s === undefined || Math.abs(s) < 120) return "";
  const abs = Math.abs(s);
  const amount = abs < 7200 ? `${Math.round(abs / 60)} min` : `ca. ${String(Math.round(abs / 360) / 10).replace(".", ",")} h`;
  return defRow("Uhrzeit", stateBadge(abs > 300 ? "bad" : "unknown", `geht ${amount} ${s > 0 ? "nach" : "vor"}`), true);
}

function renderRmmCard(customerId, d, detail) {
  const a = detail.agent;
  const m = detail.metrics;
  const softwareHref = `#/kunden/${customerId}/geraete/${d.id}?tab=werkzeuge`;
  const patches = Array.isArray(detail.suggestions) ? detail.suggestions.length : 0;
  const openAlerts = (detail.alerts || []).filter((al) => al.status === "open" || al.status === "acknowledged");
  return `
    <section class="card" data-fold="rmm">
      <h2>RMM</h2>
      <dl class="def-list">
        ${defRow("Betriebssystem", d.os)}
        ${defRow("Letzter Kontakt", a.last_seen_at ? fmtDateTime(a.last_seen_at) : null)}
        ${clockSkewRow(m)}
        ${m ? defRow("CPU", m.cpu_percent != null ? `${m.cpu_percent}%` : null) : ""}
        ${m ? defRow("RAM", m.ram_percent != null ? `${m.ram_percent}%` : null) : ""}
        ${defRow("Offene Änderungsvorschläge", String(patches))}
        ${defRow("Software", `<a href="${softwareHref}">Softwareansicht öffnen</a>`, true)}
      </dl>
      ${
        openAlerts.length
          ? `<p><strong>Aktive Alarme:</strong></p><ul class="plain-list">${openAlerts
              .map((al) => `<li>${stateBadge("bad", al.title || "Alarm")}</li>`)
              .join("")}</ul>`
          : `<p class="muted">Keine aktiven Alarme.</p>`
      }
    </section>`;
}

function renderDocumentsCard(documents) {
  const items = Array.isArray(documents) ? documents : [];
  return `
    <section class="card" data-fold="dokumente">
      <h2>Dokumente &amp; Anhänge</h2>
      ${
        items.length
          ? `<ul class="plain-list">${items
              .map((doc) => `<li><a href="#/kunden/${doc.customer_id}/dokumente/${doc.slug || doc.id}">${escapeHtml(doc.title)}</a></li>`)
              .join("")}</ul>`
          : `<p class="muted">Keine verknüpften Dokumente.</p>`
      }
    </section>`;
}

function renderAuditCard(audit) {
  const items = (Array.isArray(audit) ? audit : []).slice(0, 20);
  return `
    <section class="card" data-fold="verlauf" data-fold-default="closed">
      <h2>Verlauf</h2>
      ${
        items.length
          ? `<ul class="plain-list">${items
              .map((a) => `<li><span class="muted">${fmtDateTime(a.created_at)}</span> — ${escapeHtml(a.detail || a.action)}${a.actor ? ` <span class="muted">(${escapeHtml(a.actor)})</span>` : ""}</li>`)
              .join("")}</ul>`
          : `<p class="muted">Kein Verlauf.</p>`
      }
    </section>`;
}

function defRow(label, value, html) {
  if (value == null || value === "") return "";
  return `<div class="def-row"><dt>${escapeHtml(label)}</dt><dd>${html ? value : escapeHtml(String(value))}</dd></div>`;
}

// --- Karte: Schrankgerät (devices) -------------------------------------------------------------

async function renderRackDeviceFile(customerId, customer, key, detail) {
  const d = detail.device;
  setHeaderPath([customer ? customer.name : "Kunde", `#/kunden/${customerId}`], ["Geräte", `#/kunden/${customerId}/geraete-alle`], d.name);

  const centralId = customer && customer.central_id;
  const ticketHref = centralId
    ? moduleUrlDF("tickets", "/#/new", { customer: centralId, title: `Gerät: ${d.name}`, source: "doku-geraeteakte", device: key })
    : null;

  view.innerHTML = `
    <div class="view-header">
      <div>
        <div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${customerId}">${escapeHtml(customer ? customer.name : "Kunde")}</a> / <a href="#/kunden/${customerId}/geraete-alle">Geräte</a></div>
        <h1>${escapeHtml(d.name)}</h1>
        <p>${[typeLabel(d.type), d.rack_name].filter(Boolean).map(escapeHtml).join(" · ")} · ${stateBadge("unknown", "Kein RMM-Agent")}</p>
      </div>
      <div class="cluster">
        ${ticketHref ? `<a class="btn btn-primary" href="${ticketHref}">Ticket anlegen</a>` : ""}
        ${moreMenuHtml([
          { label: "Im Schrank ansehen", href: `#/schrank/${d.rack_id}` },
          { label: "Etikett drucken", href: centralId ? moduleUrlDF("labels", "", { doku: centralId, devices: key }) : null },
          { label: "Bearbeiten", href: `#/schrank/${d.rack_id}?geraet=${d.id}` },
          // Netzwerkplan (Paket R, 2026-09-24): hebt diesen Knoten in der Grafik hervor.
          { label: "Im Netzwerkplan zeigen", href: `#/kunden/${customerId}/netzwerkplan?geraet=${key}` },
        ])}
      </div>
    </div>

    <div class="device-file-grid">
      <section class="card" data-fold="stammdaten">
        <h2>Stammdaten</h2>
        <dl class="def-list">
          ${defRow("Typ", typeLabel(d.type))}
          ${defRow("Schrank", `<a href="#/schrank/${d.rack_id}">${escapeHtml(d.rack_name)}</a>`, true)}
          ${defRow("Position", `HE ${d.position_u}–${d.position_u + d.height_u - 1} von ${d.rack_height_u}`)}
          ${defRow("Ports", `${d.port_count} RJ45${d.sfp_port_count ? ` + ${d.sfp_port_count} SFP` : ""} — Belegung/Verkabelung im Schrank`)}
          ${defRow("Stromquelle", d.power_source)}
          ${defRow("Anleitung", d.know_url ? `<a href="${escapeHtml(d.know_url)}" target="_blank" rel="noopener">Öffnen</a>` : null, true)}
        </dl>
      </section>

      <section class="card" data-fold="verknuepfung">
        <h2>Verknüpfen</h2>
        <p>Dieses Schrankgerät ist noch nicht mit einem Gerät aus der Geräteliste verknüpft.
           Verknüpft laufen Zugänge, Wissen, Tickets und Überwachung in einer gemeinsamen Akte
           zusammen.</p>
        <div id="device-file-link-form">${loadingTextHtml("Lädt Geräteliste...")}</div>
      </section>

      <section class="card" data-fold="wissen"><h2>Wissen</h2><div id="device-file-knowledge">${loadingTextHtml("Sucht Wissenseinträge...")}</div></section>

      ${renderDocumentsCard(detail.documents)}
      ${renderAuditCard(detail.audit)}
    </div>
  `;
  wireFolds();
  loadLinkForm(customerId, d);
  loadKnowledgeCard(customerId, key, [d.name, typeLabel(d.type)].filter(Boolean).join(" "));
}

// --- Karte: Verknüpfen (Live-Befund 1) ----------------------------------------------------------
// Ersetzt den bisherigen Entwicklertext ("general_devices-Eintrag", "PATCH …/inventory") durch
// eine echte Oberfläche: Vorschläge nach Namensähnlichkeit oben (anklickbar, sofort verknüpft),
// darunter eine Auswahl (natives <select>, base-select-gestaltet wie überall — dieselbe
// Rn-Inventory-Auswahl, die schon im Schrank-Bearbeiten-Dialog existiert, hier zusätzlich mit den
// Vorschlägen vorne einsortiert) für den gezielten Griff aus der vollen Liste. Beides ruft
// PATCH /api/devices/:id/inventory (rack-routes.js, existiert bereits) und leitet danach auf die
// g-Akte um — EIN Gerät, eine Akte.
async function loadLinkForm(customerId, d) {
  const el = document.getElementById("device-file-link-form");
  if (!el) return;
  let items;
  try {
    items = (await api(`/api/customers/${customerId}/general-devices-list`)).items || [];
  } catch {
    el.innerHTML = `<p class="muted">Geräteliste nicht verfügbar.</p>`;
    return;
  }
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Für diesen Kunden gibt es noch keine Geräte in der Geräteliste.</p>`;
    return;
  }
  const suggestions = suggestLinkCandidates(d.name, items);
  const suggestedIds = new Set(suggestions.map((s) => String(s.id)));
  const rest = items.filter((i) => !suggestedIds.has(String(i.id))).sort((a, b) => a.name.localeCompare(b.name, "de"));
  el.innerHTML = `
    ${
      suggestions.length
        ? `<p><strong>Vorschläge</strong></p>
           <ul class="plain-list">
             ${suggestions
               .map(
                 (s) =>
                   `<li>${escapeHtml(s.name)} <button type="button" class="btn btn-secondary btn-sm" data-link-suggest="${s.id}">Verknüpfen</button></li>`
               )
               .join("")}
           </ul>`
        : ""
    }
    <label for="dfl-link-select">Anderes Gerät wählen</label>
    <select id="dfl-link-select">
      <option value="">— Gerät wählen —</option>
      ${suggestions.length ? `<optgroup label="Vorschläge">${suggestions.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("")}</optgroup>` : ""}
      <optgroup label="${suggestions.length ? "Übrige Geräte" : "Alle Geräte"}">
        ${rest.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("")}
      </optgroup>
    </select>
    <div class="cluster" style="margin-top:var(--space-2)">
      <button type="button" class="btn btn-primary" id="dfl-link-btn" disabled>Verknüpfen</button>
    </div>
  `;
  const select = document.getElementById("dfl-link-select");
  const btn = document.getElementById("dfl-link-btn");
  select.addEventListener("change", () => { btn.disabled = !select.value; });
  btn.addEventListener("click", () => linkRackDevice(customerId, d.id, select.value));
  el.querySelectorAll("[data-link-suggest]").forEach((b) =>
    b.addEventListener("click", () => linkRackDevice(customerId, d.id, b.dataset.linkSuggest))
  );
}

async function linkRackDevice(customerId, rackDeviceId, generalDeviceId) {
  if (!generalDeviceId) return;
  try {
    await api(`/api/devices/${rackDeviceId}/inventory`, { method: "PATCH", body: JSON.stringify({ general_device_id: Number(generalDeviceId) }) });
  } catch (err) {
    if (window.stackDialog) window.stackDialog.error(err.message || "Verknüpfung fehlgeschlagen.");
    return;
  }
  window.location.hash = `/kunden/${customerId}/geraet/g${generalDeviceId}`;
}

// --- Fan-out-Karten: Tickets / Überwachung --------------------------------------------------

async function loadTicketsCard(customerId, key) {
  const el = document.getElementById("device-file-tickets");
  if (!el) return;
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/tickets`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  if (!data || data.available === false) {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const open = data.open || [];
  const closed = data.closed || [];
  if (open.length === 0 && closed.length === 0) {
    el.innerHTML = `<p class="muted">Keine Tickets zu diesem Gerät.</p>`;
    return;
  }
  const row = (t) => `<li><a href="${t.url}">${escapeHtml(t.label)}</a> ${escapeHtml(t.title)} <span class="muted">— ${escapeHtml(t.statusWord)}</span></li>`;
  el.innerHTML = `
    ${open.length ? `<p><strong>Offen</strong></p><ul class="plain-list">${open.map(row).join("")}</ul>` : `<p class="muted">Keine offenen Tickets.</p>`}
    ${closed.length ? `<p><strong>Zuletzt erledigt</strong></p><ul class="plain-list">${closed.map(row).join("")}</ul>` : ""}
  `;
}

// Karte "Runbooks" (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2): dieselbe Form wie
// loadTicketsCard oben, status nie nur über Farbe -- statusWord/Fortschritt stehen als Text da.
async function loadRunbooksCard(customerId, key) {
  const el = document.getElementById("device-file-runbooks");
  if (!el) return;
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/runbooks`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  if (!data || data.available === false) {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const runs = data.runs || [];
  if (runs.length === 0) {
    el.innerHTML = `<p class="muted">Keine Durchläufe zu diesem Gerät.</p>`;
    return;
  }
  const row = (r) => `<li><a href="${r.url}">${escapeHtml(r.title)}</a> <span class="muted">— ${escapeHtml(r.status)}${r.overdue ? ", überfällig" : ""}${r.progress ? ` (${escapeHtml(r.progress.label || "")})` : ""}</span></li>`;
  el.innerHTML = `<ul class="plain-list">${runs.map(row).join("")}</ul>`;
}

// Karte "Notfallplan" (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 4): bleibt komplett
// versteckt, wenn das Gerät nicht als System im Notfallplan geführt wird oder emergency nicht
// erreichbar ist -- anders als "Runbooks"/"Tickets" oben ist das kein Listen-, sondern ein reiner
// Status-Hinweis, der bei "nichts da" keinen eigenen Kartenrahmen braucht.
async function loadEmergencyCard(customerId, key) {
  const card = document.getElementById("device-file-emergency-card");
  const el = document.getElementById("device-file-emergency");
  if (!card || !el) return;
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/emergency`);
  } catch {
    return;
  }
  if (!data || data.available === false || !data.system) return;
  const s = data.system;
  el.innerHTML = `<p>Im Notfallplan: Kritikalität ${escapeHtml(s.criticality)}${s.restartOrder ? ` (Wiederanlauf-Reihenfolge ${escapeHtml(String(s.restartOrder))})` : ""} — <a href="${escapeHtml(s.url)}">im Notfallhandbuch öffnen</a></p>`;
  card.hidden = false;
}

async function loadMonitorsCard(customerId, targets) {
  const el = document.getElementById("device-file-monitors");
  if (!el) return;
  if (targets.length === 0) {
    el.innerHTML = `<p class="muted">Kein Ziel (keine IP hinterlegt).</p>`;
    return;
  }
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file-monitors?targets=${encodeURIComponent(targets.join(","))}`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  if (!data || data.available === false) {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const items = data.items || [];
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Kein Monitor auf dieses Gerät.</p>`;
    return;
  }
  el.innerHTML = `<ul class="plain-list">${items
    .map((m) => `<li><a href="${m.url}">${escapeHtml(m.name)}</a> ${stateBadge(m.state === "up" ? "ok" : m.state === "down" ? "bad" : "unknown", m.state)}</li>`)
    .join("")}</ul>`;
}

// --- Karte: Verknüpfung (g-Akte eines verknüpften Geräts, Live-Befund 1) ------------------------
// "Im Schrank: <Schrank> HE x" mit Link, plus "Verknüpfung lösen" (stackDialog.confirm statt
// window.confirm). Löst PATCH /api/devices/:rackId/inventory mit general_device_id: null — derselbe
// Endpunkt, den auch das Verknüpfen-Formular der Rack-Akte benutzt (rack-routes.js, bereits
// vorhanden), hier nur in Gegenrichtung aufgerufen.
async function loadRackLinkCard(customerId, key, d) {
  const el = document.getElementById("device-file-link");
  if (!el) return;
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/rack-link`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const linked = data && data.linked;
  if (!linked) {
    el.innerHTML = `<p class="muted">Nicht mit einem Schrankgerät verknüpft.</p>`;
    return;
  }
  el.innerHTML = `
    <p>Im Schrank: <a href="#/schrank/${linked.rackId}">${escapeHtml(linked.rackName)}</a>
       HE ${linked.positionU}–${linked.positionU + linked.heightU - 1}</p>
    <button type="button" class="btn btn-ghost btn-sm" id="dfl-unlink-btn">Verknüpfung lösen</button>
  `;
  document.getElementById("dfl-unlink-btn").addEventListener("click", async () => {
    if (window.stackDialog && !(await window.stackDialog.confirm(`Verknüpfung zu „${linked.name}“ im Schrank „${linked.rackName}“ wirklich lösen?`, { title: "Verknüpfung lösen", confirmLabel: "Lösen" }))) return;
    try {
      await api(`/api/devices/${linked.deviceId}/inventory`, { method: "PATCH", body: JSON.stringify({ general_device_id: null }) });
      loadRackLinkCard(customerId, key, d);
      if (window.stackDialog) window.stackDialog.notice("Verknüpfung gelöst.");
    } catch (err) {
      if (window.stackDialog) window.stackDialog.error(err.message || "Verknüpfung konnte nicht gelöst werden.");
    }
  });
}

// --- Karte: Wissen (Live-Befund/offener Punkt 6) -------------------------------------------------
// know_url des Schrankgeräts (bei einem verknüpften general_devices-Gerät über rack-link, s. o.)
// plus bis zu 5 know-Treffer zur Modell-/Gerätebezeichnung über know's interne Suche (dasselbe
// Muster wie tickets/lib/know-search.js — hier device-file-routes.js' fetchKnowledge).
async function loadKnowledgeCard(customerId, key, query) {
  const el = document.getElementById("device-file-knowledge");
  if (!el) return;
  let data;
  try {
    data = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/knowledge?q=${encodeURIComponent(query || "")}`);
  } catch {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  if (!data || data.available === false) {
    el.innerHTML = `<p class="muted">Nicht verfügbar.</p>`;
    return;
  }
  const items = data.items || [];
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">Keine passenden Wissenseinträge gefunden.</p>`;
    return;
  }
  el.innerHTML = `<ul class="plain-list">${items.map((i) => `<li><a href="${escapeHtml(i.url || "#")}">${escapeHtml(i.title)}</a></li>`).join("")}</ul>`;
}

// --- Mehr-Menü: "In status überwachen" ----------------------------------------------------------

function wireMoreMenuActions(customerId, key, { host, deviceName, centralId }) {
  const btn = view.querySelector('[data-action="monitor"]');
  if (!btn) return;
  btn.addEventListener("click", async () => {
    if (!host) {
      if (window.stackDialog) window.stackDialog.warn("Dieses Gerät hat keine IP hinterlegt.");
      return;
    }
    btn.disabled = true;
    try {
      const r = await api(`/api/customers/${customerId}/device-file/${encodeURIComponent(key)}/monitor`, {
        method: "POST",
        body: JSON.stringify({ host, deviceName }),
      });
      if (window.stackDialog) window.stackDialog.notice(r.existing ? "Es gibt schon einen Monitor auf dieses Ziel." : "Monitor angelegt.");
      loadMonitorsCard(customerId, [host, deviceName].filter(Boolean));
    } catch (err) {
      if (window.stackDialog) window.stackDialog.error(err.message || "Monitor konnte nicht angelegt werden.");
    } finally {
      btn.disabled = false;
    }
  });
}

// Deep-Link in eine andere App, im selben Stil wie tickets' moduleUrl() — eigene, kleine Kopie
// statt eines Imports (diese Apps teilen kein gemeinsames Modul dafür), Bauregel 1 (kein
// Hostname im Code) bleibt gewahrt: der Host kommt immer aus window.stack.url().
function moduleUrlDF(slug, path, params) {
  if (!(window.stack && window.stack.url)) return null;
  const base = window.stack.url(slug);
  if (!base) return null;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v) q.set(k, String(v));
  const qs = q.toString();
  return `${base}${path || ""}${qs ? (String(path || "").includes("?") ? "&" : "?") + qs : ""}`;
}

// --- Kombinierte Geräteliste (je Kunde, Live-Befund 3, und kundenübergreifend, offener Punkt 7) --
//
// Dieselbe Tabelle für beide: `crossCustomer` schaltet die Kundenspalte und den
// Inaktive-Kunden-Schalter dazu (Regel wie überall: Papierkorb immer raus, inaktive nur mit
// Schalter). Patches/Garantie kommen schon in den Zeilen aus der Liste selbst; Überwachung und
// offene Tickets holt EIN Sammelaufruf je App NACH dem ersten Rendern (loadDeviceListExtras) —
// die Tabelle zeigt bis dahin "…" in diesen Spalten statt zu warten.
let deviceFileListState = {
  customerId: null, crossCustomer: false, activeOnly: false,
  items: [], type: "", location: "", onlyProblems: false, extrasLoaded: false,
};

async function renderDeviceFileList(customerId) {
  view.innerHTML = loadingHtml("Lädt Geräte...");
  const [{ customer }, { items }] = await Promise.all([
    api(`/api/customers/${customerId}`),
    api(`/api/customers/${customerId}/device-file-list`),
  ]);
  setShellCustomer(customer);
  renderDeviceListShell({
    customerId, crossCustomer: false, items,
    crumb: `<div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${customerId}">${escapeHtml(customer.name)}</a></div>`,
    intro: "Schrank- und sonstige Geräte in einer Liste.",
    headerSegments: [[customer.name, `#/kunden/${customerId}`], "Geräte"],
  });
}

// "Alle Geräte" (offener Punkt 7): dieselbe Liste kundenübergreifend, Mehr-Menü der Startseite.
// Seit der Tiefe-Runde (2026-09-26) seitenweise vom Server: Suche und Filter gehen über den ganzen
// Bestand und stehen in der Adresse (#/geraete-alle?agent=offline&seite=2), damit die Kacheln der
// RMM-Übersicht direkt auf eine gefilterte Liste zeigen können.
const ALL_DEVICES_AGENT_HASH = { any: "mit", none: "ohne", online: "online", offline: "offline" };

function allDevicesFiltersFromQuery(query) {
  const q = query || new URLSearchParams();
  const agentByHash = Object.fromEntries(Object.entries(ALL_DEVICES_AGENT_HASH).map(([k, v]) => [v, k]));
  return {
    q: q.get("q") || "", type: q.get("typ") || "", location: q.get("standort") || "", customer: q.get("kunde") || "",
    agent: agentByHash[q.get("agent")] || "",
    alerts: q.get("alarme") === "1", reboot: q.get("neustart") === "1", problems: q.get("probleme") === "1",
    page: Math.min(999999, Math.max(1, Number.parseInt(q.get("seite"), 10) || 1)),
  };
}

function allDevicesHash(f) {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.type) p.set("typ", f.type);
  if (f.location) p.set("standort", f.location);
  if (f.customer) p.set("kunde", f.customer);
  if (f.agent) p.set("agent", ALL_DEVICES_AGENT_HASH[f.agent]);
  if (f.alerts) p.set("alarme", "1");
  if (f.reboot) p.set("neustart", "1");
  if (f.problems) p.set("probleme", "1");
  if (f.page > 1) p.set("seite", String(f.page));
  const qs = p.toString();
  return `#/geraete-alle${qs ? `?${qs}` : ""}`;
}

function allDevicesApiUrl(f, activeOnly) {
  const p = new URLSearchParams({ activeOnly: activeOnly ? "1" : "0", page: String(f.page) });
  for (const k of ["q", "type", "location", "customer", "agent"]) if (f[k]) p.set(k, f[k]);
  for (const k of ["alerts", "reboot", "problems"]) if (f[k]) p.set(k, "1");
  return `/api/device-file-list-all?${p}`;
}

async function renderAllDevicesList(query) {
  view.innerHTML = loadingHtml("Lädt Geräte...");
  setShellCustomer(null);
  const filters = allDevicesFiltersFromQuery(query);
  const data = await api(allDevicesApiUrl(filters, deviceFileListState.activeOnly));
  renderDeviceListShell({
    customerId: null, crossCustomer: true, items: data.items, server: { filters, data },
    crumb: `<div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/rmm">RMM</a></div>`,
    intro: "Alle Geräte aller Kunden, seitenweise. Suche und Filter gelten für den ganzen Bestand; Kunden im Papierkorb sind ausgeblendet.",
    headerSegments: ["Alle Geräte"],
  });
}

// Neu laden nach einer Filteränderung, ohne die Werkzeugleiste neu zu bauen (die Suche behält den
// Fokus). Die Adresse zieht per replaceState mit — kein hashchange, also kein zweites Rendern.
let allDevicesSearchTimer = null;
let allDevicesRequest = 0;
async function reloadAllDevices() {
  const s = deviceFileListState;
  const f = s.server.filters;
  history.replaceState(null, "", allDevicesHash(f));
  const mine = ++allDevicesRequest;
  let data;
  try {
    data = await api(allDevicesApiUrl(f, s.activeOnly));
  } catch (err) {
    if (window.stackDialog) window.stackDialog.error(err.message || "Geräte konnten nicht geladen werden.");
    return;
  }
  if (mine !== allDevicesRequest || deviceFileListState !== s) return;   // überholt
  s.server.data = data;
  s.items = data.items;
  s.extrasLoaded = false;
  renderAllDevicesPager();
  renderDeviceFileListTable();
  loadDeviceListExtras();
}

function renderAllDevicesPager() {
  const el = document.getElementById("dfl-pager");
  const s = deviceFileListState;
  if (!el || !s.server) return;
  const { total, page, pageSize } = s.server.data;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  el.innerHTML = `
    <span class="muted" role="status">${total ? `${from}–${to} von ${total} ${total === 1 ? "Gerät" : "Geräten"} · Seite ${page} von ${pages}` : "Kein Gerät"}</span>
    <span class="spacer"></span>
    <button type="button" class="btn btn-secondary btn-sm" id="dfl-prev"${page <= 1 ? " disabled" : ""}>Zurück</button>
    <button type="button" class="btn btn-secondary btn-sm" id="dfl-next"${page >= pages ? " disabled" : ""}>Weiter</button>`;
  const go = (delta) => { s.server.filters.page = page + delta; reloadAllDevices(); };
  document.getElementById("dfl-prev").addEventListener("click", () => go(-1));
  document.getElementById("dfl-next").addEventListener("click", () => go(1));
}

function renderDeviceListShell({ customerId, crossCustomer, items, crumb, intro, headerSegments, server = null }) {
  setHeaderPath(...headerSegments);
  deviceFileListState = {
    customerId, crossCustomer, activeOnly: deviceFileListState.activeOnly,
    items, type: "", location: "", onlyProblems: false, extrasLoaded: false, server,
    // Mehrfachauswahl (Tiefe-Runde R3): nur kundenübergreifend, nur dokumentierte Geräte.
    selected: new Map(),
  };
  const bulk = !!server;

  const f = server ? server.filters : null;
  const types = server ? server.data.types : [...new Set(items.map((i) => i.kind).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  const locations = server ? server.data.locations : [...new Set(items.map((i) => i.location).filter(Boolean))].sort((a, b) => a.localeCompare(b, "de"));
  const sel = (a, b) => (a === b ? " selected" : "");
  // Ein Typ/Standort aus der Adresse, den es (nicht mehr) gibt: sichtbar als gewählter Eintrag,
  // statt still eine leere Liste unter "Alle Typen" zu zeigen.
  const missing = (list, value) => (value && !list.includes(value)
    ? `<option value="${escapeHtml(value)}" selected>${escapeHtml(value)} (nicht vorhanden)</option>` : "");
  const chk = (v) => (v ? " checked" : "");

  view.innerHTML = `
    <div class="view-header">
      <div>
        ${crumb}
        <h1>${crossCustomer ? "Alle Geräte" : "Geräte"}</h1>
        <p>${escapeHtml(intro)}</p>
      </div>
      ${
        // Netzwerkplan (Paket R, 2026-09-24): nur je Kunde sinnvoll (die Grafik gruppiert nach
        // Standort/Schrank EINES Kunden), deshalb nicht in der kundenübergreifenden Liste.
        !crossCustomer
          ? `<div class="cluster"><a class="btn btn-secondary" href="#/kunden/${customerId}/netzwerkplan">Netzwerkplan</a></div>`
          : ""
      }
    </div>
    <div id="dfl-suggest-banner"></div>
    <div class="toolbar">
      ${f ? `<input type="search" id="dfl-search" value="${escapeHtml(f.q)}" placeholder="Name, IP, Seriennummer, Kunde" aria-label="Geräte suchen">` : ""}
      <select id="dfl-type" aria-label="Typ">
        <option value="">Alle Typen</option>
        ${f ? missing(types, f.type) : ""}
        ${types.map((t) => `<option value="${escapeHtml(t)}"${sel(t, f?.type)}>${escapeHtml(typeLabel(t))}</option>`).join("")}
      </select>
      <select id="dfl-location" aria-label="Standort">
        <option value="">Alle Standorte</option>
        ${f ? missing(locations, f.location) : ""}
        ${locations.map((l) => `<option value="${escapeHtml(l)}"${sel(l, f?.location)}>${escapeHtml(l)}</option>`).join("")}
      </select>
      ${f ? `<select id="dfl-agent" aria-label="Agent">
        <option value="">Mit und ohne Agent</option>
        <option value="any"${sel("any", f.agent)}>Mit Agent</option>
        <option value="online"${sel("online", f.agent)}>Agent online</option>
        <option value="offline"${sel("offline", f.agent)}>Agent offline (über 30 min)</option>
        <option value="none"${sel("none", f.agent)}>Ohne Agent</option>
      </select>
      <label class="check"><input type="checkbox" id="dfl-alerts"${chk(f.alerts)}> Mit offenem Alarm</label>
      <label class="check"><input type="checkbox" id="dfl-reboot"${chk(f.reboot)}> Neustart ausstehend</label>` : ""}
      <label class="check"><input type="checkbox" id="dfl-problems"${chk(f?.problems)}> Nur mit Problemen</label>
      ${crossCustomer ? `<label class="check"><input type="checkbox" id="dfl-active-only"${deviceFileListState.activeOnly ? " checked" : ""}> Nur aktive Kunden</label>` : ""}
    </div>
    ${bulk ? `<div class="toolbar" id="dfl-bulk" role="region" aria-label="Sammelaktionen" hidden>
      <strong id="dfl-bulk-count" role="status"></strong>
      ${can("rmm.jobs.edit") ? `<button type="button" class="btn btn-secondary btn-sm" data-dfl-bulk="job">Skript oder Befehl starten …</button>` : ""}
      ${can("rmm.policies.edit") ? `<button type="button" class="btn btn-secondary btn-sm" data-dfl-bulk="role">Richtlinie (Geräterolle) zuweisen …</button>` : ""}
      <button type="button" class="btn btn-secondary btn-sm" data-dfl-bulk="tag">Tag setzen …</button>
      ${can("rmm.alerts.ack") ? `<button type="button" class="btn btn-secondary btn-sm" data-dfl-bulk="maint">Wartungsmodus …</button>` : ""}
      <span class="spacer"></span>
      <button type="button" class="btn btn-ghost btn-sm" data-dfl-bulk="clear">Auswahl aufheben</button>
    </div>` : ""}
    <div class="table-scroll">
      <table class="data-table is-cards" id="dfl-table">
        <thead><tr>
          ${bulk ? `<th class="select-cell"><input type="checkbox" id="dfl-all" aria-label="Alle Geräte dieser Seite auswählen"></th>` : ""}
          <th>Name</th>
          ${crossCustomer ? "<th>Kunde</th>" : ""}
          <th>Typ</th>
          <th class="col-desk">Standort</th>
          <th>IP</th>
          <th>Online</th>
          <th>Patches offen</th>
          <th>Überwachung</th>
          <th>Tickets offen</th>
          <th class="col-desk">Garantie bis</th>
          <th class="row-menu-cell"><span class="sr-only">Aktionen</span></th>
        </tr></thead>
        <tbody></tbody>
      </table>
    </div>
    ${f ? `<div class="toolbar" id="dfl-pager"></div>` : ""}
  `;
  const byId = (id) => document.getElementById(id);
  if (f) {
    // Serverseitig: jede Änderung setzt auf Seite 1 zurück und lädt neu.
    const set = (key, value) => { f[key] = value; f.page = 1; reloadAllDevices(); };
    byId("dfl-search").addEventListener("input", (e) => {
      clearTimeout(allDevicesSearchTimer);
      allDevicesSearchTimer = setTimeout(() => set("q", e.target.value.trim()), 300);
    });
    byId("dfl-type").addEventListener("change", (e) => set("type", e.target.value));
    byId("dfl-location").addEventListener("change", (e) => set("location", e.target.value));
    byId("dfl-agent").addEventListener("change", (e) => set("agent", e.target.value));
    byId("dfl-alerts").addEventListener("change", (e) => set("alerts", e.target.checked));
    byId("dfl-reboot").addEventListener("change", (e) => set("reboot", e.target.checked));
    byId("dfl-problems").addEventListener("change", (e) => set("problems", e.target.checked));
    byId("dfl-active-only").addEventListener("change", (e) => { deviceFileListState.activeOnly = e.target.checked; f.page = 1; reloadAllDevices(); });
    renderAllDevicesPager();
  } else {
    const rerender = () => renderDeviceFileListTable();
    byId("dfl-type").addEventListener("change", (e) => { deviceFileListState.type = e.target.value; rerender(); });
    byId("dfl-location").addEventListener("change", (e) => { deviceFileListState.location = e.target.value; rerender(); });
    byId("dfl-problems").addEventListener("change", (e) => { deviceFileListState.onlyProblems = e.target.checked; rerender(); });
  }
  if (bulk) wireDeviceBulk();
  renderSuggestBanner();
  renderDeviceFileListTable();
  loadDeviceListExtras();
}

// --- Mehrfachauswahl und Sammelaktionen in "Alle Geräte" (Tiefe-Runde R3) ---------------------

function wireDeviceBulk() {
  const table = document.getElementById("dfl-table");
  table.addEventListener("change", (e) => {
    const cb = e.target;
    if (cb.id === "dfl-all") {
      table.querySelectorAll(".dfl-select").forEach((x) => { x.checked = cb.checked; dflToggle(x.dataset.key, x.checked); });
    } else if (cb.classList.contains("dfl-select")) dflToggle(cb.dataset.key, cb.checked);
  });
  document.querySelectorAll("[data-dfl-bulk]").forEach((b) => b.addEventListener("click", () => dflBulk(b.dataset.dflBulk)));
}

function dflToggle(key, on) {
  const s = deviceFileListState;
  const item = s.items.find((i) => i.key === key);
  if (on && item) s.selected.set(key, item); else s.selected.delete(key);
  renderDeviceBulkBar();
}

function renderDeviceBulkBar() {
  const s = deviceFileListState;
  const bar = document.getElementById("dfl-bulk");
  if (!bar) return;
  const n = s.selected.size;
  const withAgent = [...s.selected.values()].filter((i) => i.agentId).length;
  bar.hidden = n === 0;
  document.getElementById("dfl-bulk-count").textContent = `${n} ${n === 1 ? "Gerät" : "Geräte"} ausgewählt${withAgent !== n ? ` (${withAgent} mit Agent)` : ""}`;
  const all = document.getElementById("dfl-all");
  const boxes = [...document.querySelectorAll(".dfl-select")];
  if (all) {
    all.checked = boxes.length > 0 && boxes.every((b) => b.checked);
    all.indeterminate = !all.checked && boxes.some((b) => b.checked);
  }
}

async function dflBulk(action) {
  const s = deviceFileListState;
  const items = [...s.selected.values()];
  if (action === "clear") {
    s.selected.clear();
    document.querySelectorAll(".dfl-select").forEach((x) => (x.checked = false));
    renderDeviceBulkBar();
    return;
  }
  if (!items.length) return;
  const agents = items.filter((i) => i.agentId);
  const customers = [...new Set(items.map((i) => i.customerId))];
  const label = `${items.length} ${items.length === 1 ? "Gerät" : "Geräte"}${customers.length === 1 ? ` von ${items[0].customerName}` : ` von ${customers.length} Kunden`}`;
  try {
    if (action === "job") {
      if (!agents.length) { stackDialog.warn("Keines der gewählten Geräte hat einen Agenten."); return; }
      const { catalog } = await api("/api/rmm/jobs");
      await openMassAction(catalog, {
        agentIds: agents.map((i) => i.agentId),
        label: `${agents.length} ${agents.length === 1 ? "Gerät" : "Geräte"} mit Agent${agents.length !== items.length ? ` (${items.length - agents.length} ohne Agent ausgelassen)` : ""}`,
        customerId: customers.length === 1 ? customers[0] : null,
      });
    } else if (action === "role") {
      if (!agents.length) { stackDialog.warn("Keines der gewählten Geräte hat einen Agenten."); return; }
      const { roles } = await api("/api/rmm/policies?customerId=0");
      const answer = await rmmDialog(`
        <h2>Richtlinie zuweisen: ${escapeHtml(label)}</h2>
        <form id="dfl-role-form" class="stack">
          <p style="margin:0;">Die Geräterolle entscheidet, welche Rollen-Richtlinie gilt (Windows Update, Skripte, Neustart …). „Automatisch" leitet sie wieder aus dem Inventar ab.</p>
          <div class="field"><label for="dfl-role">Geräterolle</label><select id="dfl-role"><option value="">automatisch ableiten</option>${Object.entries(roles).map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join("")}</select></div>
          <div class="cluster"><button type="submit" class="btn btn-primary">Zuweisen</button><button type="button" class="btn btn-ghost" data-cancel>Abbrechen</button></div>
        </form>`, "dfl-role-form", (form) => ({ role: form.querySelector("#dfl-role").value }));
      if (!answer) return;
      const out = await api("/api/rmm/agents/role", { method: "POST", body: JSON.stringify({ agentIds: agents.map((i) => i.agentId), role: answer.role }) });
      stackDialog.notice(`Geräterolle bei ${out.updated} ${out.updated === 1 ? "Gerät" : "Geräten"} gesetzt.`);
    } else if (action === "tag") {
      const tag = await stackDialog.prompt(`Tag für ${label}:`, { title: "Tag setzen", value: "", confirmLabel: "Setzen" });
      if (!tag || !tag.trim()) return;
      let n = 0;
      // Tags gehören je Kunde (tags.customer_id) — deshalb ein Aufruf je Kunde.
      for (const cid of customers) {
        const ids = items.filter((i) => i.customerId === cid && i.source === "general").map((i) => Number(i.key.slice(1)));
        if (!ids.length) continue;
        const out = await api(`/api/customers/${cid}/tags/bulk`, { method: "POST", body: JSON.stringify({ entity_type: "general_device", ids, add: [tag.trim()] }) });
        n += out.updated || 0;
      }
      stackDialog.notice(`Tag „${tag.trim()}" an ${n} ${n === 1 ? "Gerät" : "Geräte"} gesetzt.`);
    } else if (action === "maint") {
      const ok = await openMaintenanceDialog({ deviceIds: items.map((i) => Number(i.key.slice(1))), label });
      if (ok) reloadAllDevices();
    }
  } catch (err) { stackDialog.error(err.message); }
}

// Live-Befund 4: Hinweis, wenn unverknüpfte Schrankgeräte nach Namen zu Geräten der Liste passen
// könnten — dieselbe Ähnlichkeitsfunktion wie das Verknüpfen-Formular der Rack-Akte
// (suggestLinkCandidates). Nur in der Kunden-Liste (kundenübergreifend wäre ein Treffer über zwei
// verschiedene Kunden hinweg unsinnig).
function renderSuggestBanner() {
  const el = document.getElementById("dfl-suggest-banner");
  if (!el) return;
  const s = deviceFileListState;
  if (s.crossCustomer) { el.innerHTML = ""; return; }
  const rackItems = s.items.filter((i) => i.source === "rack");
  const generalItems = s.items.filter((i) => i.source === "general");
  const withSuggestion = rackItems.filter((r) => suggestLinkCandidates(r.name, generalItems, 1).length > 0);
  if (withSuggestion.length === 0) { el.innerHTML = ""; return; }
  el.innerHTML = `<p class="callout" role="status">${withSuggestion.length} Schrankgerät${withSuggestion.length === 1 ? "" : "e"}
    könnte${withSuggestion.length === 1 ? "" : "n"} zu ${withSuggestion.length === 1 ? "einem Gerät" : "Geräten"} der Liste gehören —
    <a href="#/kunden/${s.customerId}/geraet/${withSuggestion[0].key}">prüfen</a>.</p>`;
}

// EIN Sammelaufruf je App (Spec §3) statt eines Aufrufs je Zeile: Überwachungszustand über die
// IPs/Namen aller geladenen Zeilen, offene Tickets über deren Schlüssel — je einmal, nach dem
// ersten Rendern der Tabelle. Kundenübergreifend bleibt die Tickets-Spalte leer (tickets' interner
// Endpunkt nimmt bisher genau eine central_id je Aufruf, s. device-file-routes.js).
async function loadDeviceListExtras() {
  const s = deviceFileListState;
  const pageItems = s.items;
  const targets = [...new Set(s.items.flatMap((i) => [i.ip, i.name]).filter(Boolean).map((t) => t.toLowerCase()))].slice(0, 200);
  const keys = s.items.map((i) => i.key).slice(0, 200);
  const monitorsUrl = s.crossCustomer
    ? `/api/device-file-monitors-all?targets=${encodeURIComponent(targets.join(","))}`
    : `/api/customers/${s.customerId}/device-file-monitors?targets=${encodeURIComponent(targets.join(","))}`;
  const [monitorsData, ticketsData] = await Promise.all([
    targets.length ? api(monitorsUrl).catch(() => null) : Promise.resolve(null),
    !s.crossCustomer && keys.length
      ? api(`/api/customers/${s.customerId}/device-file-tickets-batch?keys=${encodeURIComponent(keys.join(","))}`).catch(() => null)
      : Promise.resolve(null),
  ]);
  const monitorByTarget = new Map();
  if (monitorsData && monitorsData.available !== false) {
    for (const m of monitorsData.items || []) monitorByTarget.set(String(m.target || "").toLowerCase(), m);
  }
  const ticketsByKey = new Map();
  if (ticketsData && ticketsData.available !== false) {
    for (const t of ticketsData.items || []) ticketsByKey.set(t.device, t.open);
  }
  if (deviceFileListState !== s || s.items !== pageItems) return;   // inzwischen neu geladen
  for (const i of s.items) {
    const m = (i.ip && monitorByTarget.get(i.ip.toLowerCase())) || (i.name && monitorByTarget.get(i.name.toLowerCase())) || null;
    i.monitor = m ? { state: m.state, url: m.url, name: m.name } : monitorsData && monitorsData.available !== false ? null : undefined;
    i.openTickets = ticketsByKey.has(i.key) ? ticketsByKey.get(i.key) : ticketsData && ticketsData.available !== false ? 0 : null;
  }
  s.extrasLoaded = true;
  renderDeviceFileListTable();
}

function deviceHasProblem(i) {
  if (i.openAlerts > 0) return true;
  if (i.hasAgent && agentOnlineState(i.lastSeenAt).kind !== "ok") return true;
  if (i.patchesOpen > 0) return true;
  if (i.monitor && i.monitor.state && i.monitor.state !== "up") return true;
  if (i.warrantyUntil && new Date(i.warrantyUntil).getTime() < Date.now()) return true;
  return false;
}

function renderDeviceFileListTable() {
  const tbody = document.querySelector("#dfl-table tbody");
  if (!tbody) return;
  const s = deviceFileListState;
  // Serverseitig (Alle Geräte) ist die Seite schon gefiltert.
  const rows = s.server ? s.items : s.items.filter((i) => {
    if (s.type && i.kind !== s.type) return false;
    if (s.location && i.location !== s.location) return false;
    if (s.onlyProblems && !deviceHasProblem(i)) return false;
    return true;
  });
  const colCount = 10 + (s.crossCustomer ? 1 : 0) + (s.server ? 1 : 0);
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${colCount}" class="muted">Kein Treffer.</td></tr>`;
    return;
  }
  const cell = (extras) => (s.extrasLoaded ? extras() : `<span class="muted">…</span>`);
  tbody.innerHTML = rows
    .map((i) => {
      const online = i.hasAgent ? agentOnlineState(i.lastSeenAt) : null;
      const monitorCell = cell(() =>
        i.monitor
          ? `<a href="${i.monitor.url}">${stateBadge(i.monitor.state === "up" ? "ok" : i.monitor.state === "down" ? "bad" : "unknown", i.monitor.state)}</a>`
          : `<span class="muted">—</span>`
      );
      const ticketsCell = cell(() => (i.openTickets == null ? `<span class="muted">—</span>` : String(i.openTickets)));
      const warrantyExpired = i.warrantyUntil && new Date(i.warrantyUntil).getTime() < Date.now();
      const selectCell = s.server
        ? `<td class="select-cell">${i.source === "general" ? `<input type="checkbox" class="dfl-select" data-key="${escapeHtml(i.key)}" aria-label="${escapeHtml(i.name)} auswählen"${s.selected && s.selected.has(i.key) ? " checked" : ""}>` : ""}</td>`
        : "";
      return `<tr data-row-menu="doku-device" data-customer-id="${i.customerId || s.customerId}" data-key="${escapeHtml(i.key)}">
        ${selectCell}
        <td data-label="Name"><a class="row-link" href="#/kunden/${i.customerId || s.customerId}/geraet/${i.key}">${escapeHtml(i.name)}</a>${i.openAlerts ? ` <span class="badge">${i.openAlerts} Alarm${i.openAlerts === 1 ? "" : "e"}</span>` : ""}${i.pendingReboot ? ` <span class="badge">Neustart ausstehend</span>` : ""}${i.inMaintenance ? ` <span class="badge badge-info">‖ Wartung</span>` : ""}</td>
        ${s.crossCustomer ? `<td data-label="Kunde">${i.customerId ? `<a href="#/kunden/${i.customerId}">${escapeHtml(i.customerName || "")}</a>` : escapeHtml(i.customerName || "—")}</td>` : ""}
        <td data-label="Typ">${escapeHtml(typeLabel(i.kind) || "—")}</td>
        <td data-label="Standort" class="col-desk">${escapeHtml(i.location || "—")}</td>
        <td data-label="IP">${escapeHtml(i.ip || "—")}</td>
        <td data-label="Online">${online ? stateBadge(online.kind, online.label) : stateBadge("unknown", "Kein Agent")}</td>
        <td data-label="Patches offen">${i.patchesOpen ? String(i.patchesOpen) : `<span class="muted">—</span>`}</td>
        <td data-label="Überwachung">${monitorCell}</td>
        <td data-label="Tickets offen">${ticketsCell}</td>
        <td data-label="Garantie bis" class="col-desk">${i.warrantyUntil ? `${escapeHtml(formatDateDe(i.warrantyUntil))}${warrantyExpired ? ` ${stateBadge("bad", "abgelaufen")}` : ""}` : `<span class="muted">—</span>`}</td>
        <td class="row-menu-cell">${window.stackRowMenu ? window.stackRowMenu.buttonHtml(`Aktionen für ${i.name}`) : ""}</td>
      </tr>`;
    })
    .join("");
  if (s.server) renderDeviceBulkBar();
}

// Zeilenmenü der Geräteliste (shared/row-menu.js): Öffnen / neuer Tab / Link kopieren kommen vom
// gemeinsamen Menü (Ziel ist die Geräteakte); hier die Wege, die ein Gerät zusätzlich hat.
if (window.stackRowMenu) {
  window.stackRowMenu.define("doku-device", (row) => {
    const { customerId, key } = row.dataset;
    return [
      { label: "Im Netzwerkplan zeigen", href: `#/kunden/${customerId}/netzwerkplan?geraet=${encodeURIComponent(key)}` },
      { label: "Alle Geräte dieses Kunden", href: `#/kunden/${customerId}/geraete-alle` },
      { label: "Kundenseite", href: `#/kunden/${customerId}/it-doku` },
    ];
  });
}
