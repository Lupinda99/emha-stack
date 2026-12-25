// rmm-overview-ui.js — Reiter Patching · Software · Aktivitäten (Ninja-Umbau Welle 2, Paket D Teil 2).
//
// Drei Listen auf drei Ebenen, alle aus den lesenden APIs von rmm-overview-routes.js:
//   Patching     #/rmm/patching · #/kunden/:id/patching        Windows-Updates je Gerät × Update
//   Software     #/rmm/programme · #/kunden/:id/software       Programme zusammengefasst, Gerätezahl → Geräte
//   Aktivitäten  #/rmm/aktivitaeten · #/kunden/:id/aktivitaeten · Geräteseite › Aktivitäten
// Der Rahmen (Kopf, Reiter) kommt von withRmmTabs/withCustomerTabs (app.js ruft sie mit den
// render*-Funktionen hier auf); auf der Geräteseite ersetzt der Feed den früheren Verlauf.
//
// Aktionen gibt es hier nur, wo es sie heute schon gibt: die Zeile öffnet Gerät bzw. Geräteseite
// (Werkzeuge Windows Update und Software dort), Freigaben und Regeln bleiben unter Konfiguration ›
// Windows Update bzw. den RMM-Einstellungen des Kunden (Link in der Werkzeugleiste und im Zeilenmenü).
//
// Klassisches Skript nach app.js und device-table-ui.js. Der reine Teil (Zustand aus der Adresse,
// API-Adressen, Zeilen/Zellen als HTML, CSV, Zeitangaben) ist ohne DOM getestet
// (doku/rmm-overview-ui.test.js).
"use strict";

(function (root) {
  const esc = (v) => String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  // --- Bausteine der Bedienung --------------------------------------------------------------------

  const PATCH_SEGMENTS = [["pending", "Ausstehend"], ["installed", "Installiert"], ["failed", "Fehlgeschlagen"], ["rejected", "Abgelehnt"]];
  // „open“ (ausstehend + fehlgeschlagen + abgelehnt) ist die Zahl „Updates ausstehend“ aus dem Lagebild: Links von dort
  // (#/rmm/patching?status=open) zeigen ein fünftes Segment „Alle offenen“, solange es gewählt ist.
  const PATCH_STATUS = ["pending", "installed", "failed", "rejected", "open", "all"];
  const SOFTWARE_FILTERS = [["all", "Alle"], ["updates", "Update verfügbar"], ["vulns", "Mit Schwachstellen"]];
  const ACTIVITY_KINDS = [
    ["all", "Alle"], ["commands", "Befehle und Skripte"], ["alerts", "Alarme"], ["updates", "Updates"], ["device", "Gerät"], ["changes", "Änderungen"], ["remote", "Fernsteuerung"],
  ];
  // „Gerät“ (Paket P2 timeline): was der Agent von selbst meldet — Software, Hardware, Neustarts, Benennung, Agent, Benutzer.
  // Zeichen und Wort je Ereignisart; alles andere ist „≠ geändert“.
  const DEVICE_EVENT_VIEW = {
    "software.installed": ["+", "installiert"], "agent.installed": ["+", "installiert"],
    "software.removed": ["−", "entfernt"],
    "software.updated": ["↻", "aktualisiert"], "agent.updated": ["↻", "aktualisiert"],
    "device.rebooted": ["⟲", "Neustart"],
  };
  // Mehr als so viele Programm-Änderungen desselben Geräts in derselben Minute werden ein aufklappbarer Eintrag.
  const GROUP_OVER = 10;
  // Arten, auf die nur die Zahlen der Karte „Ausgeführte Aktionen“ führen (nur Erfolgreiches, je genau die gezählte Menge):
  // ein zusätzliches Segment erscheint, solange eine davon gewählt ist.
  const ACTIVITY_EXTRA_KINDS = [["scripts", "Skripte und Jobs"], ["reboots", "Neustarts"], ["swupdates", "Software-Updates"]];
  const ACTIVITY_DAYS = [[1, "Letzte 24 Stunden"], [7, "Letzte 7 Tage"], [30, "Letzte 30 Tage"], [90, "Letzte 90 Tage"]];
  const ACTIVITY_DAYS_ALL = [null, "Alle (ohne Zeitgrenze)"];
  const PAGE = { patching: 100, software: 100, activity: 50 };
  const EXPORT_MAX = 20000;
  const TZ = "Europe/Berlin";

  const toParams = (query) => (query instanceof URLSearchParams ? query : new URLSearchParams(query || ""));
  const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
  // eslint-disable-next-line no-control-regex
  const short = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);

  // Zustand aus der Adresse: Unbekanntes fällt auf die Vorgabe zurück (nie ein 400 vom Server durch einen
  // handgetippten Link).
  function parsePatchState(query) {
    const p = toParams(query);
    const days = /^\d{1,2}$/.test(p.get("days") || "") ? Number(p.get("days")) : 0;
    // days: Zeitraum der installierten Updates (Karte „Ausgeführte Aktionen“); null = Vorgabe (90 Tage).
    return { status: oneOf(p.get("status"), PATCH_STATUS, "pending"), q: short(p.get("q"), 100), category: short(p.get("kategorie"), 60), days: days >= 1 && days <= 90 ? days : null };
  }
  function parseSoftwareState(query) {
    const p = toParams(query);
    return { filter: oneOf(p.get("filter"), SOFTWARE_FILTERS.map((f) => f[0]), "all"), q: short(p.get("q"), 100), program: short(p.get("programm"), 160) };
  }
  // Vorgabe des Zeitraums: 7 Tage; auf einem Gerät null = alles (der frühere Verlauf hatte keine Zeitgrenze). days=all in der
  // Adresse heißt ebenfalls „ohne Zeitgrenze“.
  function parseActivityState(query, defaultDays = 7) {
    const p = toParams(query);
    const raw = p.get("days") || "";
    const days = raw === "all" ? null : /^\d{1,2}$/.test(raw) ? Number(raw) : defaultDays;
    return {
      kind: oneOf(p.get("kind"), [...ACTIVITY_KINDS, ...ACTIVITY_EXTRA_KINDS].map((k) => k[0]), "all"),
      days: days === null ? null : days >= 1 && days <= 90 ? days : defaultDays,
    };
  }

  // Nur was von der Vorgabe abweicht, kommt in die Adresse (Zurück, Lesezeichen).
  function patchQuery(s) {
    const p = new URLSearchParams();
    if (s.status !== "pending") p.set("status", s.status);
    if (s.q) p.set("q", s.q);
    if (s.category) p.set("kategorie", s.category);
    if (s.days) p.set("days", String(s.days));
    return p.toString();
  }
  function softwareQuery(s) {
    const p = new URLSearchParams();
    if (s.program) p.set("programm", s.program);
    if (s.filter !== "all") p.set("filter", s.filter);
    if (s.q) p.set("q", s.q);
    return p.toString();
  }
  function activityQuery(s, defaultDays = 7) {
    const p = new URLSearchParams();
    if (s.kind !== "all") p.set("kind", s.kind);
    if (s.days !== defaultDays) p.set("days", s.days === null ? "all" : String(s.days));
    return p.toString();
  }

  // scope: { level: "global" | "customer" | "device", customerId, device }
  function scopeOf(customerId, device) {
    return { level: device ? "device" : customerId ? "customer" : "global", customerId: customerId ? String(customerId) : null, device: device ? String(device) : null };
  }
  function scopeParams(scope, p) {
    if (scope.customerId) p.set("customerId", scope.customerId);
    if (scope.device) p.set("device", scope.device);
    return p;
  }
  function patchUrl(scope, s, offset, limit) {
    const p = scopeParams(scope, new URLSearchParams({ status: s.status, limit: String(limit), offset: String(offset) }));
    if (s.q) p.set("q", s.q);
    if (s.category) p.set("category", s.category);
    if (s.days) p.set("days", String(s.days));
    return `/api/rmm/patching?${p}`;
  }
  function softwareUrl(scope, s, offset, limit) {
    const p = scopeParams(scope, new URLSearchParams({ limit: String(limit), offset: String(offset) }));
    if (s.program) p.set("program", s.program);
    else p.set("filter", s.filter);
    if (s.q && !s.program) p.set("q", s.q);
    return `/api/rmm/software?${p}`;
  }
  function activityUrl(scope, s, before, limit) {
    const p = scopeParams(scope, new URLSearchParams({ kind: s.kind, days: s.days === null ? "all" : String(s.days), limit: String(limit) }));
    if (before) p.set("before", before);
    return `/api/rmm/activity?${p}`;
  }

  // Adressen der Ebenen.
  function baseHash(kind, scope) {
    // Auf dem Gerät gibt es nur den Feed: Reiter Aktivitäten der Geräteseite (Art und Zeitraum stehen dahinter im Query).
    if (kind === "activity" && scope.level === "device") return `#/kunden/${scope.customerId}/geraete/${scope.device}/aktivitaeten`;
    const name = { patching: ["patching", "patching"], software: ["programme", "software"], activity: ["aktivitaeten", "aktivitaeten"] }[kind];
    return scope.customerId ? `#/kunden/${scope.customerId}/${name[1]}` : `#/rmm/${name[0]}`;
  }
  function deviceHref(customerId, device, tab) {
    return `#/kunden/${customerId}/geraete/${device}${tab ? `/${tab}` : ""}`;
  }
  // Freigaben und Regeln liegen dort, wo es sie heute gibt.
  function rulesLink(kind, scope) {
    if (kind === "patching") {
      return scope.customerId ? { href: `#/kunden/${scope.customerId}/rmm?abschnitt=updates`, label: "Freigaben und Regeln", title: "Freigaberegeln, Wartungsfenster und Notbremse des Kunden" }
        : { href: "#/rmm/updates", label: "Freigaben und Regeln", title: "RMM-Einstellungen › Windows Update: Freigaben, Halt und Notbremse" };
    }
    return scope.customerId ? { href: `#/kunden/${scope.customerId}/rmm?abschnitt=software-updates`, label: "Regeln für Software-Updates", title: "Richtlinie und Freigaben für Software-Updates des Kunden" }
      : { href: "#/rmm/software", label: "Softwarekatalog", title: "RMM-Einstellungen › Software: Katalog und Schwachstellen-Zuordnung" };
  }

  // --- Zeit und Zahlen ----------------------------------------------------------------------------

  function berlin(d) {
    const parts = {};
    for (const p of new Intl.DateTimeFormat("de-DE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d)) parts[p.type] = p.value;
    return parts;
  }
  // „heute 14:12“, „gestern 17:05“, sonst „28.09.2026 20:14“.
  function whenText(iso, now = new Date()) {
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) return "–";
    const a = berlin(d);
    const key = (x) => `${x.year}-${x.month}-${x.day}`;
    const time = `${a.hour}:${a.minute}`;
    if (key(a) === key(berlin(now))) return `heute ${time}`;
    if (key(a) === key(berlin(new Date(now.getTime() - 86400000)))) return `gestern ${time}`;
    return `${a.day}.${a.month}.${a.year} ${time}`;
  }
  function dateTimeText(iso) {
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) return "";
    const a = berlin(d);
    return `${a.day}.${a.month}.${a.year} ${a.hour}:${a.minute}`;
  }
  function dateText(iso) {
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) return "–";
    const a = berlin(d);
    return `${a.day}.${a.month}.${a.year}`;
  }
  // „2026-09-30“ (Installationsdatum ohne Uhrzeit) → „30.09.2026“.
  function isoDateText(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
    return m ? `${m[3]}.${m[2]}.${m[1]}` : "–";
  }
  const num1 = (n) => Number(n).toLocaleString("de-DE", { maximumFractionDigits: 1 });

  // --- Zustände mit Zeichen und Wort ----------------------------------------------------------------

  const PATCH_STATUS_VIEW = {
    pending: { st: "st-warn", cls: "st-text st-warn", glyph: "!", word: "Ausstehend" },
    installed: { st: "st-ok", cls: "st-text st-ok", glyph: "✓", word: "Installiert" },
    failed: { st: "st-crit", cls: "st-text st-crit", glyph: "✕", word: "Fehlgeschlagen" },
    rejected: { st: "st-off", cls: "muted", glyph: "○", word: "Abgelehnt" },
  };
  const APPROVAL_VIEW = {
    Genehmigt: ["st-text st-ok", "✓"], Automatisch: ["st-text st-ok", "↻"], "Wartet auf Genehmigung": ["st-text st-warn", "!"],
    Abgelehnt: ["muted", "○"], Zurückgestellt: ["st-text st-warn", "‖"],
  };
  function severityHtml(row) {
    const cvss = row.cvss != null ? ` <span class="muted">(CVSS ${esc(num1(row.cvss))})</span>` : "";
    if (row.severity === "Critical") return `<span class="st-text st-crit"><span aria-hidden="true">✕</span> kritisch</span>${cvss}`;
    if (row.severity === "Important") return `<span class="st-text st-warn"><span aria-hidden="true">!</span> wichtig</span>${cvss}`;
    if (row.severityLabel) return `${esc(row.severityLabel)}${cvss}`;
    return cvss ? cvss.trim() : `<span class="muted">–</span>`;
  }
  function approvalHtml(label) {
    const v = APPROVAL_VIEW[label];
    return v ? `<span class="${v[0]}"><span aria-hidden="true">${v[1]}</span> ${esc(label)}</span>` : esc(label || "–");
  }

  const LEVEL_VIEW = {
    ok: { st: "st-ok", cls: "st-text st-ok is-quiet", glyph: "✓", word: "Erfolgreich" },
    warn: { st: "st-warn", cls: "st-text st-warn", glyph: "!", word: "Warnung" },
    crit: { st: "st-crit", cls: "st-text st-crit", glyph: "✕", word: "Fehler" },
    info: { st: "st-none", cls: "muted", glyph: "·", word: "" },
  };

  // Schwachstellen: Zahl der CVEs, höchster CVSS, „wird ausgenutzt“ (CISA KEV). Nie nur Farbe.
  function vulnHtml(row) {
    if (!row.vulns) return `<span class="muted">–</span>`;
    const worst = row.kev || (row.cvssMax != null && row.cvssMax >= 9);
    const more = [row.cvssMax != null ? `CVSS bis ${num1(row.cvssMax)}` : "", row.kev ? "wird ausgenutzt" : ""].filter(Boolean).join(" · ");
    return `<span class="${worst ? "st-text st-crit" : "st-text st-warn"}"><span aria-hidden="true">${worst ? "✕" : "!"}</span> ${row.vulns} ${row.vulns === 1 ? "Schwachstelle" : "Schwachstellen"}</span>${more ? `<span class="ov-sub">${esc(more)}</span>` : ""}`;
  }
  const riskStripe = (row) => (row.kev || (row.cvssMax != null && row.cvssMax >= 9) ? "st-crit" : row.vulns || row.available ? "st-warn" : "");

  // --- Zeilenmenü (⋯) ---------------------------------------------------------------------------------

  // Einträge als Text im Attribut; root.stackRowMenu liest sie über define("doku-overview-row", …).
  function menuAttrs(items) {
    return ` data-row-menu="doku-overview-row" data-menu="${esc(JSON.stringify(items.filter(Boolean)))}"`;
  }

  // --- Patching --------------------------------------------------------------------------------------

  const clip = (v, cls) => `<span class="ov-clip ${cls}" title="${esc(v)}">${esc(v)}</span>`;
  const dash = `<span class="muted">–</span>`;

  function patchHeadHtml(scope) {
    return `<thead><tr>
      <th class="st-cell" scope="col"><span class="sr-only">Zustandsfarbe</span></th>
      <th scope="col">Update</th><th scope="col">Schwere</th><th scope="col">Freigabe</th>
      <th scope="col">Veröffentlicht</th>${scope.level !== "device" ? `<th scope="col">Gerät</th>` : ""}${scope.level === "global" ? `<th scope="col">Kunde</th>` : ""}
      <th scope="col">Status</th><th class="row-menu-cell" scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>`;
  }
  function patchColumnCount(scope) { return 7 + (scope.level !== "device" ? 1 : 0) + (scope.level === "global" ? 1 : 0); }

  function patchRowHtml(r, scope, menuButton = "") {
    const v = PATCH_STATUS_VIEW[r.status] || PATCH_STATUS_VIEW.pending;
    const patching = r.device ? deviceHref(r.customerId, r.device, "patching") : `#/kunden/${r.customerId}`;
    const rules = rulesLink("patching", scopeOf(scope.level === "global" ? null : r.customerId));
    // Windows-Titel tragen die KB-Nummer meist schon („… (KB5034123)“): dann nicht noch einmal in der Zeile darunter.
    const kbShown = r.kb && !String(r.title || "").toUpperCase().includes(String(r.kb).toUpperCase());
    const ident = [kbShown ? r.kb : "", r.category].filter(Boolean).join(" · ");
    const sub = [r.status === "installed" && r.installedAt ? `am ${dateText(r.installedAt)}` : "", r.detail === "wartet auf Freigabe" ? "" : r.detail].filter(Boolean).join(" · ");
    return `<tr class="${v.st}"${menuAttrs([
      r.device && { label: "Patching des Geräts", href: patching },
      r.device && { label: "Gerät öffnen", href: deviceHref(r.customerId, r.device) },
      scope.level === "global" && { label: "Kunde öffnen", href: `#/kunden/${r.customerId}` },
      { label: rules.label, href: rules.href },
    ])}>
      <td class="st-cell" data-card="hide"></td>
      <th scope="row" class="cell-wrap" data-card="title"><a class="row-link" href="${esc(patching)}">${esc(r.title)}</a>${ident ? `<span class="ov-sub">${esc(ident)}</span>` : ""}</th>
      <td data-label="Schwere">${severityHtml(r)}</td>
      <td data-label="Freigabe" class="ov-wrap-cell">${approvalHtml(r.approval)}</td>
      <td data-label="Veröffentlicht" class="num" data-card="meta">${r.releasedAt ? esc(dateText(r.releasedAt)) : dash}</td>
      ${scope.level !== "device" ? `<td data-label="Gerät" data-card="meta"><a class="row-sublink" href="${esc(deviceHref(r.customerId, r.device))}">${clip(r.deviceName, "ov-clip-device")}</a></td>` : ""}
      ${scope.level === "global" ? `<td data-label="Kunde" data-card="meta"><a class="row-sublink" href="#/kunden/${esc(r.customerId)}">${clip(r.customerName, "ov-clip-customer")}</a></td>` : ""}
      <td data-label="Status" data-card="status" class="ov-wrap-cell"><span class="${v.cls}"><span aria-hidden="true">${v.glyph}</span> ${v.word}</span>${sub ? `<span class="ov-sub">${esc(sub)}</span>` : ""}</td>
      <td class="row-menu-cell">${menuButton}</td>
    </tr>`;
  }

  // counts: Zahlen aller Umschalter. Sind sie alle 0, hat noch nichts gemessen – dann steht da kein „✓“.
  const nothingYet = (counts) => Boolean(counts) && !Object.values(counts).some((n) => n > 0);
  function patchEmptyText(s, counts) {
    if (s.q || s.category) return "Kein Update passt zu Suche oder Filter.";
    if (nothingYet(counts)) return "Keine Updates gemeldet. Die Angaben kommen von Geräten mit Agent.";
    return {
      pending: "✓ Keine ausstehenden Updates.", installed: `Keine Installationen in den letzten ${s.days || 90} Tagen.`, failed: "✓ Keine fehlgeschlagenen Updates.",
      rejected: "Keine abgelehnten Updates.", open: "✓ Keine offenen Updates.", all: "Keine Updates gemeldet.",
    }[s.status] || "Keine Updates.";
  }

  function patchCsv(rows, scope) {
    const cols = [["Update", (r) => r.title], ["KB", (r) => r.kb], ["Kategorie", (r) => r.category], ["Schwere", (r) => r.severityLabel || ""],
      ["CVSS", (r) => (r.cvss == null ? "" : String(r.cvss))], ["Freigabe", (r) => r.approval], ["Veröffentlicht", (r) => (r.releasedAt ? dateText(r.releasedAt) : "")],
      ["Installiert", (r) => (r.installedAt ? dateText(r.installedAt) : "")], ["Gerät", (r) => r.deviceName], ["Kunde", (r) => r.customerName],
      ["Status", (r) => (PATCH_STATUS_VIEW[r.status] || {}).word || ""], ["Hinweis", (r) => r.detail]]
      .filter(([label]) => !(label === "Kunde" && scope.level !== "global") && !(label === "Gerät" && scope.level === "device"));
    return toCsv(cols, rows);
  }

  // --- Software ---------------------------------------------------------------------------------------

  function softwareHeadHtml() {
    return `<thead><tr>
      <th class="st-cell" scope="col"><span class="sr-only">Zustandsfarbe</span></th>
      <th scope="col">Programm</th><th scope="col">Versionen</th><th scope="col">Verfügbar</th>
      <th scope="col">Schwachstellen</th><th scope="col">WinGet-ID</th><th scope="col" class="num">Geräte</th>
      <th class="row-menu-cell" scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>`;
  }
  function versionsText(r) {
    const list = r.versions || [];
    if (!list.length) return "";
    const shown = list.slice(0, 3).join(", ");
    return list.length > 3 || r.versionCount > list.length ? `${shown} und ${Math.max(r.versionCount, list.length) - 3} weitere` : shown;
  }
  function availableHtml(r, aggregate) {
    if (!r.available) return `<span class="muted">aktuell</span>`;
    const n = aggregate && r.updateCount ? `<span class="ov-sub">${r.updateCount} ${r.updateCount === 1 ? "Gerät" : "Geräte"}</span>` : "";
    return `<span class="st-text st-warn"><span aria-hidden="true">↑</span> ${esc(r.available)}</span>${n}`;
  }
  // base: Adresse der Ebene (baseHash), die Zeile öffnet die Geräteliste zum Programm (?programm=).
  function softwareRowHtml(r, scope, base, menuButton = "") {
    const href = `${base}?${new URLSearchParams({ programm: r.name })}`;
    const rules = rulesLink("software", scope);
    return `<tr class="${riskStripe(r)}"${menuAttrs([{ label: "Geräte mit diesem Programm", href }, { label: rules.label, href: rules.href }])}>
      <td class="st-cell" data-card="hide"></td>
      <th scope="row" class="cell-wrap" data-card="title"><a class="row-link" href="${esc(href)}">${esc(r.name)}</a>${r.publisher ? `<span class="ov-sub">${esc(r.publisher)}</span>` : ""}</th>
      <td data-label="Versionen" class="mono" data-card="meta">${r.versions && r.versions.length ? clip(versionsText(r), "ov-clip-versions") : dash}</td>
      <td data-label="Verfügbar" data-card="status">${availableHtml(r, true)}</td>
      <td data-label="Schwachstellen"${r.vulns ? "" : ' data-card="hide"'}>${vulnHtml(r)}</td>
      <td data-label="WinGet-ID" class="mono"${r.wingetId ? ' data-card="meta"' : ' data-card="hide"'}>${r.wingetId ? clip(r.wingetId, "ov-clip-winget") : dash}</td>
      <td data-label="Geräte" class="num"><a class="row-sublink" href="${esc(href)}" title="Geräte mit diesem Programm anzeigen">${r.deviceCount}</a></td>
      <td class="row-menu-cell">${menuButton}</td>
    </tr>`;
  }
  function softwareEmptyText(s, counts) {
    if (s.q) return "Kein Programm passt zur Suche.";
    if (nothingYet(counts)) return "Noch kein Softwarebestand eingelesen. Er kommt von Geräten mit Agent.";
    return { all: "Noch kein Softwarebestand eingelesen.", updates: "✓ Für kein Programm ist ein Update verfügbar.", vulns: "✓ Keine bekannten Schwachstellen." }[s.filter] || "Keine Programme.";
  }
  function softwareCsv(rows) {
    return toCsv([["Programm", (r) => r.name], ["Herausgeber", (r) => r.publisher], ["Versionen", (r) => (r.versions || []).join(", ")],
      ["Verfügbar", (r) => r.available || ""], ["Geräte mit Update", (r) => String(r.updateCount || 0)], ["Schwachstellen", (r) => String(r.vulns || 0)],
      ["CVSS höchster", (r) => (r.cvssMax == null ? "" : String(r.cvssMax))], ["wird ausgenutzt", (r) => (r.kev ? "ja" : "")],
      ["WinGet-ID", (r) => r.wingetId || ""], ["Geräte", (r) => String(r.deviceCount)]], rows);
  }

  // Geräte mit einem Programm.
  function programHeadHtml(scope) {
    return `<thead><tr>
      <th class="st-cell" scope="col"><span class="sr-only">Zustandsfarbe</span></th>
      <th scope="col">Gerät</th>${scope.level === "global" ? `<th scope="col">Kunde</th>` : ""}<th scope="col">Version</th><th scope="col">Verfügbar</th>
      <th scope="col">Schwachstellen</th><th scope="col">Installiert am</th><th scope="col">WinGet-ID</th>
      <th class="row-menu-cell" scope="col"><span class="sr-only">Aktionen</span></th></tr></thead>`;
  }
  function programRowHtml(r, scope, menuButton = "") {
    const dev = r.device ? deviceHref(r.customerId, r.device, "software") : `#/kunden/${r.customerId}`;
    return `<tr class="${riskStripe(r)}"${menuAttrs([
      r.device && { label: "Software des Geräts", href: dev },
      r.device && { label: "Gerät öffnen", href: deviceHref(r.customerId, r.device) },
      scope.level === "global" && { label: "Kunde öffnen", href: `#/kunden/${r.customerId}` },
    ])}>
      <td class="st-cell" data-card="hide"></td>
      <th scope="row" data-card="title"><a class="row-link" href="${esc(dev)}">${esc(r.deviceName)}</a></th>
      ${scope.level === "global" ? `<td data-label="Kunde" data-card="meta"><a class="row-sublink" href="#/kunden/${esc(r.customerId)}">${clip(r.customerName, "ov-clip-customer")}</a></td>` : ""}
      <td data-label="Version" class="mono" data-card="meta">${r.version ? esc(r.version) : dash}</td>
      <td data-label="Verfügbar" data-card="status">${availableHtml(r, false)}</td>
      <td data-label="Schwachstellen"${r.vulns ? "" : ' data-card="hide"'}>${vulnHtml(r)}</td>
      <td data-label="Installiert am"${r.installedAt ? ' data-card="meta"' : ' data-card="hide"'}>${r.installedAt ? esc(isoDateText(r.installedAt)) : dash}</td>
      <td data-label="WinGet-ID" class="mono"${r.wingetId ? ' data-card="meta"' : ' data-card="hide"'}>${r.wingetId ? clip(r.wingetId, "ov-clip-winget") : dash}</td>
      <td class="row-menu-cell">${menuButton}</td>
    </tr>`;
  }
  function programCsv(rows, scope) {
    return toCsv([["Gerät", (r) => r.deviceName], ["Kunde", (r) => r.customerName], ["Version", (r) => r.version], ["Verfügbar", (r) => r.available || ""],
      ["Schwachstellen", (r) => String(r.vulns || 0)], ["Installiert am", (r) => (r.installedAt ? isoDateText(r.installedAt) : "")], ["WinGet-ID", (r) => r.wingetId || ""]]
      .filter(([label]) => !(label === "Kunde" && scope.level !== "global")), rows);
  }

  // --- Aktivitäten -------------------------------------------------------------------------------------

  // Ein Eintrag des Feeds: Zeichen + Wort (Erfolgreich · Warnung · Fehler), Titel als Link, darunter Einzelheiten,
  // Person und – je nach Ebene – Gerät und Kunde.
  function deviceEventView(sub) {
    const [glyph, word] = DEVICE_EVENT_VIEW[sub] || ["≠", "geändert"];
    return { st: "st-none", cls: "muted", glyph, word };
  }
  // Gerät und Kunde je Ebene (auf dem Gerät keins, beim Kunden das Gerät, gesamt beides).
  function placeParts(r, scope) {
    return [
      scope.level !== "device" && r.device && r.deviceName && r.customerId
        ? `<a class="row-sublink" href="${esc(deviceHref(r.customerId, r.device))}">${esc(r.deviceName)}</a>` : scope.level !== "device" && r.deviceName ? esc(r.deviceName) : "",
      scope.level === "global" && r.customerName && r.customerId ? `<a class="row-sublink" href="#/kunden/${esc(r.customerId)}">${esc(r.customerName)}</a>` : "",
    ];
  }
  function activityItemHtml(r, scope, now = new Date()) {
    const base = r.kind === "device" ? deviceEventView(r.sub) : LEVEL_VIEW[r.level] || LEVEL_VIEW.info;
    const v = r.kind === "alerts" && r.level === "ok" ? { ...base, word: "Behoben" } : base;
    const head = r.href ? `<a class="ov-feed-link" href="${esc(r.href)}">${esc(r.title)}</a>` : esc(r.title);
    const isAlarm = r.href && r.href.startsWith("#/rmm/alarme");
    const meta = [
      v.word ? `<span class="${v.cls}">${v.word}</span>` : "",
      r.detail ? esc(r.detail) : "",
      // Steht die Person schon im Detail (Quelle „Patchverwaltung“ und Ersteller „Patchverwaltung“), nicht doppelt. „du“ steckt in vielen Wörtern.
      r.actor && (r.actor === "du" || !String(r.detail || "").includes(r.actor)) ? esc(r.actor) : "",
      ...placeParts(r, scope),
    ].filter(Boolean);
    return `<li class="${v.st}" data-kind="${esc(r.kind)}"${isAlarm ? ' data-alarm="1"' : ""}>
      <div class="feed-head"><span class="feed-glyph" aria-hidden="true">${v.glyph}</span>${v.word ? "" : `<span class="sr-only">Hinweis</span>`}<b>${head}</b>
        <time datetime="${esc(r.at)}" title="${esc(dateTimeText(r.at))}">${esc(whenText(r.at, now))}</time></div>
      ${meta.length ? `<p>${meta.join(" · ")}</p>` : ""}
    </li>`;
  }
  // Bündelung (Paket P2 timeline): ein Softwarelauf kann Dutzende Programme auf einmal ändern. Mehr als GROUP_OVER
  // Programm-Ereignisse desselben Geräts in derselben Minute werden EIN Eintrag „23 Programme geändert“ an der Stelle des
  // neuesten, aufklappbar mit allen Einzelzeilen. Rein über die geladenen Zeilen — nach „Mehr laden“ wird neu gebündelt.
  // Kabel (2026-12-23): wer einen Schrank patcht, erzeugt in einer Stunde fünfzig Einträge. Ab zwei Kabeln derselben Person am
  // selben Tag beim selben Kunden steht dort „12 Kabel: 9 gesteckt, 3 getrennt“, aufgeklappt jedes Kabel mit seinen Anschlüssen.
  // Import: ab zwei Datensätzen derselben Art „30 Geräte angelegt“ (Import des Tages, je Person).
  const hasSub = (r, prefix) => Boolean(r && r.at) && String(r.sub || "").startsWith(prefix);
  const isCable = (r) => hasSub(r, "cable.");
  const isImport = (r) => hasSub(r, "import.");
  // Schlüssel des Bündels, in das ein Eintrag gehört („day|…“ = eins je Tag und Person); null: er steht für sich. Im Verlauf EINES Geräts
  // bleibt jeder Import-Abgleich ein Eintrag: „2 Geräte geändert“ wäre dort falsch.
  function groupKeyOf(r, level) {
    const day = () => `${r.customerId || ""}|${r.actor || ""}|${dateText(r.at)}`;
    if (isCable(r)) return `day|cable|${day()}`;
    if (isImport(r)) return level === "device" ? null : `day|${r.sub}|${day()}`;
    if (hasSub(r, "software.") && r.kind === "device") return `${r.customerId || ""}|${r.device || r.deviceName || ""}|${String(r.at).slice(0, 16)}`;
    return null;
  }
  function groupActivityRows(rows, level) {
    const counts = new Map();
    for (const r of rows) {
      const k = groupKeyOf(r, level);
      if (k) counts.set(k, (counts.get(k) || 0) + 1);
    }
    const enough = (k) => counts.get(k) > (k.startsWith("day|") ? 1 : GROUP_OVER);
    const out = [];
    const groups = new Map();
    for (const r of rows) {
      const k = groupKeyOf(r, level);
      if (!k || !enough(k)) { out.push({ row: r }); continue; }
      let g = groups.get(k);
      if (!g) {
        g = { group: true, first: r, rows: [] };
        groups.set(k, g);
        out.push(g);
      }
      g.rows.push(r);
    }
    return out;
  }
  // Die Schränke aus den Einzelheiten der Kabel („Schrank Verteiler 1“, „Schränke Verteiler 1 und Verteiler 2“, lib/cable-log.js).
  function cableRacks(rows) {
    const names = new Set();
    for (const r of rows) {
      // „›“ und „↔“ stehen nie in der Ortsangabe: Einträge vom 23.12. tragen davor noch „Schrank EG › B, Port 7 ↔ …“.
      const m = /(?:^| · )(Schrank|Schränke) ([^·›↔]+?)(?= · |$)/.exec(String(r.detail || ""));
      if (m) (m[1] === "Schränke" ? m[2].split(" und ") : [m[2]]).forEach((x) => names.add(x));
    }
    return [...names];
  }
  const CABLE_WORDS = [["cable.created", "gesteckt"], ["cable.planned", "geplant"], ["cable.deleted", "getrennt"], ["cable.moved", "umgesteckt"], ["cable.updated", "geändert"],
    ["cable.restored", "wiederhergestellt"], ["cable.purged", "endgültig gelöscht"]];
  const SOFTWARE_WORDS = [["software.installed", "installiert"], ["software.removed", "entfernt"], ["software.updated", "aktualisiert"]];
  // Wie oft jede Handlung im Bündel vorkommt: ["9 gesteckt", "3 getrennt"]; was nicht vorkommt, fehlt.
  function countWords(rows, words) {
    return words.map(([sub, word]) => [rows.filter((x) => x.sub === sub).length, word]).filter(([c]) => c > 0).map(([c, word]) => `${c} ${word}`);
  }
  // Gegenstände eines Imports in der Mehrzahl; was fehlt, heißt „Einträge“.
  const IMPORT_NOUNS = { general_device: "Geräte", general_devices: "Geräte", user: "Benutzer", it_user: "Benutzer", it_users: "Benutzer", access_credential: "Zugänge", access_credentials: "Zugänge",
    license: "Lizenzen", vlan: "VLANs", wlan: "WLANs", provider: "Provider" };
  function groupFrameHtml({ kind, n, glyph, title, at, meta, items }, now) {
    return `<li class="st-none" data-kind="${esc(kind)}" data-group="${n}">
      <details class="feed-group"><summary>
        <span class="feed-head"><span class="feed-glyph" aria-hidden="true">${glyph}</span><b>${esc(title)}</b>
          <time datetime="${esc(at)}" title="${esc(dateTimeText(at))}">${esc(whenText(at, now))}</time></span>
        <span class="feed-group-meta">${meta.filter(Boolean).join(" · ")}</span>
      </summary>
      <ul class="feed-list">${items}</ul></details>
    </li>`;
  }
  function activityGroupHtml(g, scope, now = new Date()) {
    const { first: r, rows } = g;
    const n = rows.length;
    // Kabel und Import: Person und Ort stehen im Kopf des Bündels, die Einzelzeilen wiederholen sie nicht.
    // Das Gerät nicht: es wäre das der ersten Zeile, das Bündel hat viele.
    const dayGroupHtml = (title, about) => groupFrameHtml({
      kind: r.kind, n, glyph: LEVEL_VIEW.info.glyph, title, at: r.at, meta: [esc(about), esc(r.actor || ""), ...placeParts({ ...r, deviceName: "" }, scope)],
      items: rows.map((x) => activityItemHtml({ ...x, actor: "" }, { ...scope, level: "device" }, now)).join(""),
    }, now);
    if (isCable(r)) return dayGroupHtml(`${n} Kabel: ${countWords(rows, CABLE_WORDS).join(", ")}`, cableRacks(rows).join(", "));
    if (isImport(r)) {
      const [, entity, action] = r.sub.split(".");
      // Die Quelle steht in jedem Vermerk vorn („Import via Netzwerk-Scan“, „Import-Abgleich (AD): …“) – bei verschiedenen nur „Import“.
      const sources = new Set(rows.map((x) => String(x.detail || "").split(":")[0].trim()));
      return dayGroupHtml(`${n} ${IMPORT_NOUNS[entity] || "Einträge"} ${action === "created" ? "angelegt" : "geändert"}`, sources.size === 1 ? [...sources][0] : "Import");
    }
    return groupFrameHtml({
      kind: "device", n, glyph: "≠", title: `${n} Programme geändert`, at: r.at, meta: [esc(countWords(rows, SOFTWARE_WORDS).join(" · ")), ...placeParts(r, scope)],
      items: rows.map((x) => activityItemHtml(x, scope, now)).join(""),
    }, now);
  }
  // limit: höchstens so viele Einträge NACH dem Bündeln (Karten im Überblick); ohne Angabe alle.
  function activityListHtml(rows, scope, now = new Date(), { limit = Infinity } = {}) {
    return groupActivityRows(rows || [], scope && scope.level).slice(0, limit).map((x) => (x.group ? activityGroupHtml(x, scope, now) : activityItemHtml(x.row, scope, now))).join("");
  }
  // Stufe als Wort (wie im Feed): Erfolgreich · Warnung · Fehler, bei Alarmen „Behoben“, bei Geräte-Ereignissen das Wort der Art;
  // Information ohne Wort.
  function activityLevelWord(r) {
    if (r.kind === "alerts" && r.level === "ok") return "Behoben";
    if (r.kind === "device") return deviceEventView(r.sub).word;
    return (LEVEL_VIEW[r.level] || LEVEL_VIEW.info).word;
  }
  function activityCsv(rows, scope) {
    const kinds = Object.fromEntries([...ACTIVITY_KINDS, ...ACTIVITY_EXTRA_KINDS]);
    return toCsv([["Zeit", (r) => (r.at ? dateTimeText(r.at) : "")], ["Art", (r) => kinds[r.kind] || r.kind || ""], ["Stufe", activityLevelWord],
      ["Titel", (r) => r.title], ["Details", (r) => r.detail || ""], ["Person", (r) => r.actor || ""],
      ["Gerät", (r) => r.deviceName || ""], ["Kunde", (r) => r.customerName || ""]]
      .filter(([label]) => !(label === "Kunde" && scope.level !== "global") && !(label === "Gerät" && scope.level === "device")), rows);
  }
  // Alarme (Arbeitsliste in rmm-worklist-ui.js): dieselbe CSV-Art wie die übrigen Listen, Spalten wie die Tabelle.
  const ALERT_SEVERITY_WORD = { critical: "Kritisch", error: "Fehler", warning: "Warnung", info: "Hinweis" };
  const ALERT_STATUS_WORD = { open: "offen", acknowledged: "bestätigt", suppressed: "unterdrückt", resolved: "aufgelöst" };
  function alertCsv(rows) {
    return toCsv([["Alarm", (r) => r.title], ["Details", (r) => r.detail || ""], ["Schwere", (r) => ALERT_SEVERITY_WORD[r.severity] || r.severity || ""],
      ["Status", (r) => ALERT_STATUS_WORD[r.status] || r.status || ""], ["Gerät", (r) => r.device_name || ""], ["Kunde", (r) => r.customer_name || ""],
      ["Seit", (r) => (r.opened_at ? dateTimeText(r.opened_at) : "")], ["Zuständig", (r) => r.assignee || ""], ["Notiz", (r) => r.note || ""], ["Ticket", (r) => r.ticket_label || ""]], rows);
  }
  function activityEmptyText(s) {
    if (s.days === null) return s.kind === "all" ? "Hier ist noch nichts geschehen." : "Dazu gibt es keine Einträge.";
    return s.kind === "all" ? "Im gewählten Zeitraum ist nichts geschehen." : "Im gewählten Zeitraum gibt es dazu nichts.";
  }

  // --- CSV ---------------------------------------------------------------------------------------------

  // Semikolon (Excel mit deutscher Einstellung); Formeln am Zellanfang werden entschärft. BOM setzt der Download.
  function csvCell(v) {
    let s = String(v == null ? "" : v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }
  function toCsv(cols, rows) {
    return [cols.map(([label]) => csvCell(label)).join(";"), ...rows.map((r) => cols.map(([, get]) => csvCell(get(r))).join(";"))].join("\r\n");
  }
  function csvName(prefix, scopeName, date = new Date()) {
    const slug = String(scopeName || "").toLowerCase().replace(/[^a-z0-9äöüß]+/g, "-").replace(/^-|-$/g, "");
    return `${prefix}${slug ? `-${slug}` : ""}-${date.toISOString().slice(0, 10)}.csv`;
  }

  const api = {
    esc, PATCH_SEGMENTS, PATCH_STATUS, SOFTWARE_FILTERS, ACTIVITY_KINDS, ACTIVITY_EXTRA_KINDS, ACTIVITY_DAYS, ACTIVITY_DAYS_ALL, PAGE, EXPORT_MAX,
    parsePatchState, parseSoftwareState, parseActivityState, patchQuery, softwareQuery, activityQuery,
    scopeOf, patchUrl, softwareUrl, activityUrl, baseHash, deviceHref, rulesLink,
    whenText, dateText, dateTimeText, isoDateText, PATCH_STATUS_VIEW, LEVEL_VIEW, severityHtml, approvalHtml, vulnHtml, availableHtml, versionsText,
    patchHeadHtml, patchColumnCount, patchRowHtml, patchEmptyText, patchCsv,
    softwareHeadHtml, softwareRowHtml, softwareEmptyText, softwareCsv, programHeadHtml, programRowHtml, programCsv,
    activityItemHtml, activityListHtml, groupActivityRows, activityEmptyText, activityCsv, activityLevelWord, alertCsv, csvCell, toCsv, csvName,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.dokuOverview = api;
})(typeof window !== "undefined" ? window : globalThis);

// ================================================================================================
// Oberfläche (nur im Browser)
// ================================================================================================

const OV_ICON_CSV = stackIcon("download", 16);

// Zeilenmenü der drei Listen: die Einträge stehen im Attribut data-menu (rmm-overview-ui.js baut sie je Zeile).
if (typeof window !== "undefined" && window.stackRowMenu) {
  window.stackRowMenu.define("doku-overview-row", (row) => {
    let items = [];
    try { items = JSON.parse(row.dataset.menu || "[]"); } catch { items = []; }
    return items.filter((i) => i && i.label && i.href).map((i) => ({ label: i.label, href: i.href }));
  });
}

function ovNoAccessHtml(title, right, key) {
  return rmmNoAccessHtml(title, { right, key, head: false });
}

function ovErrorHtml(err) {
  const denied = err && err.status === 403;
  return `<div class="empty-state" role="alert"><h2>${denied ? "Kein Zugriff" : "Konnte nicht geladen werden"}</h2>
    <p>${escapeHtml(denied ? "Dafür fehlt dir das Recht." : (err && err.message) || "Unbekannter Fehler.")}</p>
    ${denied ? "" : `<button type="button" class="btn btn-primary" data-ov-retry>Erneut versuchen</button>`}</div>`;
}

function ovDownload(name, csv) {
  const url = URL.createObjectURL(new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Alle Seiten holen (200 je Aufruf) bis EXPORT_MAX. fetchPage(offset) → { rows, total }.
async function ovFetchAll(fetchPage) {
  const O = window.dokuOverview;
  const all = [];
  let total = 0;
  while (all.length < O.EXPORT_MAX) {
    const page = await fetchPage(all.length);
    total = page.total;
    all.push(...page.rows);
    if (!page.rows.length || all.length >= page.total) break;
  }
  return { rows: all.slice(0, O.EXPORT_MAX), cut: Math.max(0, total - Math.min(all.length, O.EXPORT_MAX)) };
}

async function ovExport(btn, name, run) {
  btn.disabled = true;
  try {
    const { csv, count, cut } = await run();
    ovDownload(name, csv);
    // cut: Zahl der fehlenden Zeilen, oder true, wenn sie nicht bekannt ist (Blättern über die Marke).
    if (cut) stackDialog.warn(`${count} Zeilen exportiert — ${cut === true ? "weitere" : `${cut} weitere`} liegen über der Obergrenze von ${window.dokuOverview.EXPORT_MAX}. Filter enger stellen und erneut exportieren.`);
    else stackDialog.notice(`${count} ${count === 1 ? "Zeile" : "Zeilen"} exportiert.`);
  } catch (err) {
    stackDialog.error(err.message || "Export fehlgeschlagen.");
  } finally {
    btn.disabled = false;
  }
}

// Die Adresse zieht mit (Zurück, Neuladen, Lesezeichen). Der Verlaufseintrag behält seinen Zustand (gemerkte Scrollposition).
// Auf dem Gerät nur für die Aktivitäten (der einzige Feed dort), dann mit dem Pfad der Geräteseite.
function ovSyncHash(kind, scope, query) {
  if (scope.level === "device" && kind !== "activity") return;
  const base = window.dokuOverview.baseHash(kind, scope);
  history.replaceState(history.state, "", `${base}${query ? `?${query}` : ""}`);
}

// Alle Einträge eines Feeds über die Blätter-Marke holen (200 je Aufruf) bis EXPORT_MAX. fetchPage(before) → { rows, next }.
async function ovFetchAllActivity(fetchPage) {
  const max = window.dokuOverview.EXPORT_MAX;
  const all = [];
  let next = null;
  do {
    const page = await fetchPage(next);
    all.push(...page.rows);
    next = page.next;
  } while (next && all.length < max);
  return { rows: all.slice(0, max), cut: Boolean(next) || all.length > max };
}

function ovDebounce(fn, ms = 300) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// extra: ein zusätzliches Segment [Schlüssel, Text] vor den festen (nur wenn es über die Adresse gewählt wurde).
function ovSegments(list, current, label, counts, extra) {
  const seg = ([k, text]) => {
    const n = counts ? counts[k] : null;
    return `<button type="button" class="seg-btn${current === k ? " is-active" : ""}" data-seg="${k}" aria-pressed="${current === k}">${escapeHtml(text)}${n == null ? "" : ` <span class="chip-count">${n}</span>`}</button>`;
  };
  return `<div class="segmented" role="group" aria-label="${escapeHtml(label)}">${(extra ? [extra, ...list] : list).map(seg).join("")}</div>`;
}

// Ein Klick-Zuhörer je Behälter: ein zweiter Aufbau im selben Behälter („Erneut versuchen“) ersetzt den ersten,
// statt dass jeder Klick doppelt geladen wird.
const ovClickHandlers = new WeakMap();
function ovOnClick(host, fn) {
  const old = ovClickHandlers.get(host);
  if (old) host.removeEventListener("click", old);
  ovClickHandlers.set(host, fn);
  host.addEventListener("click", fn);
}

// Segmente neu zeichnen, ohne dass die Tastatur ihren Platz verliert (der gedrückte Knopf ist danach ein neuer).
function ovSetSegments(el, html) {
  const a = document.activeElement;
  const seg = a && el.contains(a) ? a.dataset.seg : null;
  el.innerHTML = html;
  if (seg) el.querySelector(`[data-seg="${seg}"]`)?.focus();
}

// Der gewählte Knopf zeigt sich sofort als gedrückt, auch wenn die Antwort noch unterwegs ist.
function ovMarkSegment(host, key) {
  host.querySelectorAll("[data-seg]").forEach((b) => {
    const on = b.dataset.seg === key;
    b.classList.toggle("is-active", on);
    b.setAttribute("aria-pressed", String(on));
  });
}

function ovFootHtml(shown, total, more, noun, pageSize) {
  return `<span class="text-sm muted" role="status">${shown} von ${total} ${noun}</span>
    ${more > 0 ? `<button type="button" class="btn btn-ghost btn-sm" data-ov-more>Weitere ${Math.min(more, pageSize)} laden (${more} übrig)</button>` : ""}`;
}

// --- Patching -------------------------------------------------------------------------------------

async function ovMountPatching(host, scope, query) {
  const O = window.dokuOverview;
  if (!can("rmm.view")) { host.innerHTML = ovNoAccessHtml("Patching", "RMM ansehen", "rmm.view"); return; }
  const st = O.parsePatchState(query);
  const S = { rows: [], total: 0, counts: {}, categories: [], seq: 0 };
  host.innerHTML = loadingHtml("Lädt Updates …");

  const fetchPage = (offset) => api(O.patchUrl(scope, st, offset, O.PAGE.patching));
  const apply = (data, append) => {
    S.rows = append ? S.rows.concat(data.rows) : data.rows;
    S.total = data.total;
    S.counts = data.counts;
    S.categories = data.categories || [];
    S.windowDays = data.installedWindowDays;
  };
  try { apply(await fetchPage(0), false); } catch (err) {
    if (!host.isConnected) return;
    host.innerHTML = ovErrorHtml(err);
    host.querySelector("[data-ov-retry]")?.addEventListener("click", () => ovMountPatching(host, scope, query));
    return;
  }
  if (!host.isConnected) return;

  const rules = O.rulesLink("patching", scope);
  host.innerHTML = `
    <div class="hint-bars" id="ov-hints"></div>
    <div class="list-toolbar is-dense" role="search">
      <div class="list-toolbar-filters">
        <span id="ov-segs"></span>
        <select id="ov-cat" aria-label="Kategorie"></select>
      </div>
      <div class="list-toolbar-search"><input type="search" id="ov-q" placeholder="KB-Nummer oder Name" aria-label="Updates suchen" value="${escapeHtml(st.q)}"></div>
      <div class="list-toolbar-actions">
        <a class="btn btn-ghost" href="${escapeHtml(rules.href)}" title="${escapeHtml(rules.title)}">${escapeHtml(rules.label)}</a>
        <button type="button" class="btn-icon" id="ov-csv" title="Als CSV exportieren (gefilterte Zeilen)" aria-label="Als CSV exportieren">${OV_ICON_CSV}</button>
      </div>
    </div>
    <div class="table-wrap is-framed ov-wrap"><table class="data-table is-dense is-cards" id="ov-table" aria-busy="false"></table></div>
    <div class="ov-foot" id="ov-foot"></div>`;
  const $ = (id) => host.querySelector(`#${id}`);

  function draw() {
    const counts = S.counts || {};
    const withAll = { ...counts, all: (counts.pending || 0) + (counts.installed || 0) + (counts.failed || 0) + (counts.rejected || 0) };
    const extra = st.status === "open" ? ["open", "Alle offenen"] : st.status === "all" ? ["all", "Alle"] : null;
    ovSetSegments($("ov-segs"), ovSegments(O.PATCH_SEGMENTS, st.status, "Update-Status", withAll, extra));
    const cats = S.categories.slice();
    if (st.category && !cats.some((c) => c.name === st.category)) cats.unshift({ name: st.category, count: 0 });
    $("ov-cat").innerHTML = `<option value="">Alle Kategorien</option>${cats.map((c) => `<option value="${escapeHtml(c.name)}"${c.name === st.category ? " selected" : ""}>${escapeHtml(c.name)}${c.count ? ` (${c.count})` : ""}</option>`).join("")}`;
    $("ov-cat").hidden = !cats.length;
    // Der Zeitraum der installierten Updates (Vorgabe 90 Tage, aus der Karte „Ausgeführte Aktionen“ z. B. 7); ein Klick stellt zurück.
    $("ov-hints").innerHTML = st.status === "installed" || st.status === "all"
      ? `<div class="hint-bar"><span class="hint-bar-text">Installierte Updates der letzten ${S.windowDays || 90} Tage.</span>${st.days ? `<button type="button" class="btn btn-ghost btn-sm" data-ov-days-reset>Letzte 90 Tage zeigen</button>` : ""}</div>` : "";
    $("ov-table").setAttribute("aria-busy", "false");
    const menu = window.stackRowMenu ? window.stackRowMenu.buttonHtml.bind(window.stackRowMenu) : () => "";
    $("ov-table").innerHTML = `<caption class="sr-only">Windows-Updates ${scope.level === "global" ? "aller Kunden" : "des Kunden"}</caption>${O.patchHeadHtml(scope)}
      <tbody>${S.rows.length ? S.rows.map((r) => O.patchRowHtml(r, scope, menu(`Aktionen für ${r.title}`))).join("")
        : `<tr><td colspan="${O.patchColumnCount(scope)}"><div class="empty-state"><p>${escapeHtml(O.patchEmptyText(st, S.counts))}</p></div></td></tr>`}</tbody>`;
    const more = S.total - S.rows.length;
    $("ov-foot").innerHTML = ovFootHtml(S.rows.length, S.total, more, S.total === 1 ? "Eintrag" : "Einträgen", O.PAGE.patching);
    $("ov-foot").querySelector("[data-ov-more]")?.addEventListener("click", loadMore);
  }

  async function reload() {
    const seq = ++S.seq;
    if (host.isConnected) ovSyncHash("patching", scope, O.patchQuery(st));
    $("ov-table").setAttribute("aria-busy", "true");
    try {
      const data = await fetchPage(0);
      if (seq !== S.seq || !host.isConnected) return;
      apply(data, false);
    } catch (err) {
      if (seq !== S.seq || !host.isConnected) return;
      $("ov-table").setAttribute("aria-busy", "false");
      $("ov-table").innerHTML = `<tbody><tr><td>${ovErrorHtml(err)}</td></tr></tbody>`;
      $("ov-table").querySelector("[data-ov-retry]")?.addEventListener("click", reload);
      return;
    }
    draw();
  }
  async function loadMore(e) {
    const btn = e.currentTarget;
    btn.disabled = true;
    const seq = S.seq;
    try {
      const data = await fetchPage(S.rows.length);
      if (seq !== S.seq || !host.isConnected) return;
      apply(data, true);
      draw();
    } catch (err) {
      btn.disabled = false;
      stackDialog.error(err.message);
    }
  }

  ovOnClick(host, (e) => {
    const seg = e.target.closest("[data-seg]");
    if (seg && host.contains(seg)) { st.status = seg.dataset.seg; ovMarkSegment(host, st.status); reload(); return; }
    if (e.target.closest("[data-ov-days-reset]")) { st.days = null; reload(); }
  });
  $("ov-cat").addEventListener("change", (e) => { st.category = e.target.value; reload(); });
  $("ov-q").addEventListener("input", ovDebounce((e) => { st.q = e.target.value.trim(); reload(); }));
  $("ov-csv").addEventListener("click", (e) => ovExport(e.currentTarget, O.csvName("windows-updates", scope.customerId ? ovCustomerSlug : "alle"), async () => {
    const { rows, cut } = await ovFetchAll((offset) => api(O.patchUrl(scope, st, offset, 200)));
    return { csv: O.patchCsv(rows, scope), count: rows.length, cut };
  }));
  draw();
}
let ovCustomerSlug = "";

// --- Software -------------------------------------------------------------------------------------

async function ovMountSoftware(host, scope, query) {
  const O = window.dokuOverview;
  if (!can("rmm.software.read")) { host.innerHTML = ovNoAccessHtml("Software", "Software ansehen", "rmm.software.read"); return; }
  const st = O.parseSoftwareState(query);
  const S = { rows: [], total: 0, counts: null, coverage: null, program: null, seq: 0 };
  const base = O.baseHash("software", scope);
  host.innerHTML = loadingHtml("Lädt Software …");

  const fetchPage = (offset) => api(O.softwareUrl(scope, st, offset, O.PAGE.software));
  const apply = (data, append) => {
    S.rows = append ? S.rows.concat(data.rows) : data.rows;
    S.total = data.total;
    S.counts = data.counts || S.counts;
    S.coverage = data.coverage || S.coverage;
    S.program = data.program || null;
    S.level = data.level;
  };
  try { apply(await fetchPage(0), false); } catch (err) {
    if (!host.isConnected) return;
    host.innerHTML = ovErrorHtml(err);
    host.querySelector("[data-ov-retry]")?.addEventListener("click", () => ovMountSoftware(host, scope, query));
    return;
  }
  if (!host.isConnected) return;

  const rules = O.rulesLink("software", scope);
  const inProgram = Boolean(st.program);
  host.innerHTML = `
    <div class="hint-bars" id="ov-hints"></div>
    ${inProgram ? `<div class="ov-back"><a class="btn btn-ghost btn-sm" href="${escapeHtml(base)}">← Alle Programme</a></div>` : ""}
    <div class="list-toolbar is-dense" role="search">
      <div class="list-toolbar-filters">${inProgram ? `<h2 class="ov-h2" id="ov-title"></h2>` : `<span id="ov-segs"></span>`}</div>
      ${inProgram ? "" : `<div class="list-toolbar-search"><input type="search" id="ov-q" placeholder="Programme durchsuchen" aria-label="Programme durchsuchen" value="${escapeHtml(st.q)}"></div>`}
      <div class="list-toolbar-actions">
        <a class="btn btn-ghost" href="${escapeHtml(rules.href)}" title="${escapeHtml(rules.title)}">${escapeHtml(rules.label)}</a>
        <button type="button" class="btn-icon" id="ov-csv" title="Als CSV exportieren" aria-label="Als CSV exportieren">${OV_ICON_CSV}</button>
      </div>
    </div>
    <div class="table-wrap is-framed ov-wrap"><table class="data-table is-dense is-cards" id="ov-table" aria-busy="false"></table></div>
    <div class="ov-foot" id="ov-foot"></div>`;
  const $ = (id) => host.querySelector(`#${id}`);

  function draw() {
    $("ov-table").setAttribute("aria-busy", "false");
    const menu = window.stackRowMenu ? window.stackRowMenu.buttonHtml.bind(window.stackRowMenu) : () => "";
    if (inProgram) {
      const name = (S.program && S.program.name) || st.program;
      $("ov-title").textContent = `Geräte mit ${name}${S.program && S.program.publisher ? ` (${S.program.publisher})` : ""}`;
      $("ov-table").innerHTML = `<caption class="sr-only">Geräte mit dem Programm ${escapeHtml(name)}</caption>${O.programHeadHtml(scope)}
        <tbody>${S.rows.length ? S.rows.map((r) => O.programRowHtml(r, scope, menu(`Aktionen für ${r.deviceName}`))).join("")
          : `<tr><td colspan="${scope.level === "global" ? 9 : 8}"><div class="empty-state"><p>Dieses Programm ist auf keinem Gerät gemeldet.</p></div></td></tr>`}</tbody>`;
    } else {
      ovSetSegments($("ov-segs"), ovSegments(O.SOFTWARE_FILTERS, st.filter, "Programme filtern", S.counts));
      const c = S.coverage;
      $("ov-hints").innerHTML = c && c.total && c.scanned < c.total
        ? `<div class="hint-bar st-warn"><span class="hint-bar-text"><span aria-hidden="true">!</span> Softwarebestand von ${c.scanned} von ${c.total} Geräten eingelesen — der Rest folgt mit dem nächsten Tageslauf.</span></div>` : "";
      $("ov-table").innerHTML = `<caption class="sr-only">Programme ${scope.level === "global" ? "aller Kunden" : "des Kunden"}</caption>${O.softwareHeadHtml()}
        <tbody>${S.rows.length ? S.rows.map((r) => O.softwareRowHtml(r, scope, base, menu(`Aktionen für ${r.name}`))).join("")
          : `<tr><td colspan="8"><div class="empty-state"><p>${escapeHtml(O.softwareEmptyText(st, S.counts))}</p></div></td></tr>`}</tbody>`;
    }
    const more = S.total - S.rows.length;
    $("ov-foot").innerHTML = ovFootHtml(S.rows.length, S.total, more, inProgram ? (S.total === 1 ? "Gerät" : "Geräten") : (S.total === 1 ? "Programm" : "Programmen"), O.PAGE.software);
    $("ov-foot").querySelector("[data-ov-more]")?.addEventListener("click", loadMore);
  }

  async function reload() {
    const seq = ++S.seq;
    if (host.isConnected) ovSyncHash("software", scope, O.softwareQuery(st));
    $("ov-table").setAttribute("aria-busy", "true");
    try {
      const data = await fetchPage(0);
      if (seq !== S.seq || !host.isConnected) return;
      apply(data, false);
    } catch (err) {
      if (seq !== S.seq || !host.isConnected) return;
      $("ov-table").setAttribute("aria-busy", "false");
      $("ov-table").innerHTML = `<tbody><tr><td>${ovErrorHtml(err)}</td></tr></tbody>`;
      $("ov-table").querySelector("[data-ov-retry]")?.addEventListener("click", reload);
      return;
    }
    draw();
  }
  async function loadMore(e) {
    const btn = e.currentTarget;
    btn.disabled = true;
    const seq = S.seq;
    try {
      const data = await fetchPage(S.rows.length);
      if (seq !== S.seq || !host.isConnected) return;
      apply(data, true);
      draw();
    } catch (err) {
      btn.disabled = false;
      stackDialog.error(err.message);
    }
  }

  ovOnClick(host, (e) => {
    const seg = e.target.closest("[data-seg]");
    if (seg && host.contains(seg)) { st.filter = seg.dataset.seg; ovMarkSegment(host, st.filter); reload(); }
  });
  $("ov-q")?.addEventListener("input", ovDebounce((e) => { st.q = e.target.value.trim(); reload(); }));
  $("ov-csv").addEventListener("click", (e) => ovExport(e.currentTarget, O.csvName(inProgram ? "geraete-mit-programm" : "software", inProgram ? st.program : scope.customerId ? ovCustomerSlug : "alle"), async () => {
    const { rows, cut } = await ovFetchAll((offset) => api(O.softwareUrl(scope, st, offset, 200)));
    return { csv: inProgram ? O.programCsv(rows, scope) : O.softwareCsv(rows), count: rows.length, cut };
  }));
  draw();
}

// --- Aktivitäten -----------------------------------------------------------------------------------

// host: Behälter; scope: global | Kunde | Gerät; query: Adresse (Kunde/gesamt) oder null (Gerät); opts.cardLink: Verweis in
// der Kartenzeile (Gerät: „Alle Änderungen des Kunden“).
async function ovMountActivity(host, scope, query, opts = {}) {
  const O = window.dokuOverview;
  if (!can("rmm.view")) { host.innerHTML = ovNoAccessHtml("Aktivitäten", "RMM ansehen", "rmm.view"); return; }
  // Auf einem Gerät gibt es keine Zeitgrenze als Vorgabe (der frühere Verlauf hatte keine): die letzten Einträge, „Mehr laden“ darüber hinaus.
  const defaultDays = scope.level === "device" ? null : 7;
  const st = O.parseActivityState(query, defaultDays);
  const S = { rows: [], next: null, seq: 0 };
  host.innerHTML = loadingHtml("Lädt Aktivitäten …");

  const fetchPage = (before) => api(O.activityUrl(scope, st, before, O.PAGE.activity));
  try {
    const data = await fetchPage(null);
    S.rows = data.rows;
    S.next = data.next;
  } catch (err) {
    if (!host.isConnected) return;
    host.innerHTML = ovErrorHtml(err);
    host.querySelector("[data-ov-retry]")?.addEventListener("click", () => ovMountActivity(host, scope, query, opts));
    return;
  }
  if (!host.isConnected) return;

  let dayOptions = O.ACTIVITY_DAYS.some(([d]) => d === st.days) || st.days === null ? O.ACTIVITY_DAYS : [...O.ACTIVITY_DAYS, [st.days, `Letzte ${st.days} Tage`]].sort((a, b) => a[0] - b[0]);
  if (scope.level === "device" || st.days === null) dayOptions = [O.ACTIVITY_DAYS_ALL, ...dayOptions];
  const dayValue = (d) => (d === null ? "all" : String(d));
  host.innerHTML = `
    <div class="hint-bars" id="ov-hints"></div>
    <div class="list-toolbar is-dense">
      <div class="list-toolbar-filters">
        <span id="ov-segs"></span>
        <select id="ov-days" aria-label="Zeitraum">${dayOptions.map(([d, label]) => `<option value="${dayValue(d)}"${d === st.days ? " selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select>
      </div>
      <div class="list-toolbar-actions">
        <span class="text-sm muted">Zeiten in MEZ/MESZ</span>
        <button type="button" class="btn-icon" id="ov-csv" title="Als CSV exportieren (gewählte Art und Zeitraum)" aria-label="Als CSV exportieren">${OV_ICON_CSV}</button>
      </div>
    </div>
    <section class="card ov-feed-card">
      <div class="card-head"><h2>Aktivitäten</h2><span class="card-meta">neueste zuerst${opts.cardLink ? ` · <a href="${escapeHtml(opts.cardLink.href)}">${escapeHtml(opts.cardLink.label)}</a>` : ""}</span></div>
      <div id="ov-feed" aria-live="polite"></div>
      <div class="ov-foot" id="ov-foot"></div>
    </section>`;
  const $ = (id) => host.querySelector(`#${id}`);
  const now = () => new Date();

  function draw() {
    const extra = O.ACTIVITY_EXTRA_KINDS.find(([k]) => k === st.kind) || null;
    ovSetSegments($("ov-segs"), ovSegments(O.ACTIVITY_KINDS, st.kind, "Art der Aktivität", null, extra));
    $("ov-hints").innerHTML = extra
      ? `<div class="hint-bar"><span class="hint-bar-text">${escapeHtml(extra[1])}: nur erfolgreich Ausgeführtes im gewählten Zeitraum, wie die Zahl in der Karte „Ausgeführte Aktionen“.</span></div>` : "";
    $("ov-feed").innerHTML = S.rows.length
      ? `<ul class="feed-list ov-feed">${O.activityListHtml(S.rows, scope, now())}</ul>`
      : `<div class="empty-state"><p>${escapeHtml(O.activityEmptyText(st))}</p></div>`;
    $("ov-foot").innerHTML = `<span class="text-sm muted" role="status">${S.rows.length} ${S.rows.length === 1 ? "Eintrag" : "Einträge"}${S.next ? " geladen" : ""}</span>
      ${S.next ? `<button type="button" class="btn btn-ghost btn-sm" data-ov-more>Mehr laden</button>` : ""}`;
    $("ov-foot").querySelector("[data-ov-more]")?.addEventListener("click", loadMore);
  }

  async function reload() {
    const seq = ++S.seq;
    if (host.isConnected) ovSyncHash("activity", scope, O.activityQuery(st, defaultDays));
    $("ov-feed").setAttribute("aria-busy", "true");
    try {
      const data = await fetchPage(null);
      if (seq !== S.seq || !host.isConnected) return;
      S.rows = data.rows;
      S.next = data.next;
    } catch (err) {
      if (seq !== S.seq || !host.isConnected) return;
      $("ov-feed").removeAttribute("aria-busy");
      $("ov-feed").innerHTML = ovErrorHtml(err);
      $("ov-feed").querySelector("[data-ov-retry]")?.addEventListener("click", reload);
      return;
    }
    $("ov-feed").removeAttribute("aria-busy");
    draw();
  }
  async function loadMore(e) {
    const btn = e.currentTarget;
    btn.disabled = true;
    const seq = S.seq;
    try {
      const data = await fetchPage(S.next);
      if (seq !== S.seq || !host.isConnected) return;
      S.rows = S.rows.concat(data.rows);
      S.next = data.next;
      draw();
    } catch (err) {
      btn.disabled = false;
      stackDialog.error(err.message);
    }
  }

  ovOnClick(host, (e) => {
    const seg = e.target.closest("[data-seg]");
    if (seg && host.contains(seg)) { st.kind = seg.dataset.seg; ovMarkSegment(host, st.kind); reload(); }
  });
  $("ov-days").addEventListener("change", (e) => { st.days = e.target.value === "all" ? null : Number(e.target.value); reload(); });
  $("ov-csv").addEventListener("click", (e) => ovExport(e.currentTarget, O.csvName("aktivitaeten", opts.exportName || (scope.customerId ? ovCustomerSlug : "alle")), async () => {
    const { rows, cut } = await ovFetchAllActivity((before) => api(O.activityUrl(scope, st, before, 200)));
    return { csv: O.activityCsv(rows, scope), count: rows.length, cut };
  }));
  draw();
}

// --- Routen (app.js) -------------------------------------------------------------------------------

// Kopf der drei Dashboard-Reiter Patching · Software · Aktivitäten (introKey = Schlüssel des Reiters, rmm-fleet-ui.js).
function ovHeadHtml(introKey, intro) {
  return rmmDashHead(introKey, { intro });
}

const OV_INTRO = {
  patching: "Windows-Updates aller Geräte aller Kunden: was aussteht, was installiert wurde, was fehlgeschlagen ist. Freigaben und Regeln stehen unter RMM-Einstellungen › Windows Update.",
  programme: "Installierte Programme aller Kunden, zusammengefasst — mit verfügbaren Updates und bekannten Schwachstellen. Ein Klick auf die Gerätezahl zeigt die Geräte dazu.",
  aktivitaeten: "Was zuletzt geschah: Skripte und Befehle, Alarme, Updates, was die Geräte selbst melden (Programme, Hardware, Neustarts, Benennung), Änderungen an der Dokumentation und Fernsteuerungen.",
};

async function ovCustomerName(customerId) {
  try { return (await api(`/api/customers/${customerId}`)).customer.name; } catch { return ""; }
}

async function ovRenderGlobal(kind, title, introKey, query, mount) {
  setHeaderPath(["RMM", "#/rmm"], title);
  setShellCustomer(null);
  ovCustomerSlug = "";
  view.innerHTML = `${ovHeadHtml(introKey, OV_INTRO[introKey])}<div class="work-body ov-body" id="ov-host"></div>`;
  await mount(document.getElementById("ov-host"), window.dokuOverview.scopeOf(null, null), new URLSearchParams(query || ""));
}

async function ovRenderCustomer(kind, title, customerId, query, mount) {
  dpEnterPlace(`${customerId}:${kind}`);
  const token = dpRouteToken();
  view.innerHTML = `<div class="work-body ov-body" id="ov-host">${loadingHtml()}</div>`;
  const host = document.getElementById("ov-host");
  const name = await ovCustomerName(customerId);
  // Inzwischen auf einer anderen Seite (auch einem anderen Kunden derselben Art): nichts mehr zeichnen.
  if (dpRouteMoved(token) || !host.isConnected) return;
  if (name) setHeaderPath([name, `#/kunden/${customerId}`], title);
  ovCustomerSlug = name;
  await mount(host, window.dokuOverview.scopeOf(customerId, null), new URLSearchParams(query || ""));
}

function renderRmmPatching(query) { return ovRenderGlobal("patching", "Patching", "patching", query, ovMountPatching); }
function renderRmmProgramme(query) { return ovRenderGlobal("software", "Software", "programme", query, ovMountSoftware); }
function renderRmmActivity(query) { return ovRenderGlobal("activity", "Aktivitäten", "aktivitaeten", query, ovMountActivity); }
function renderCustomerPatching(customerId, query) { return ovRenderCustomer("patching", "Patching", customerId, query, ovMountPatching); }
function renderCustomerSoftware(customerId, query) { return ovRenderCustomer("software", "Software", customerId, query, ovMountSoftware); }
function renderCustomerActivity(customerId, query) { return ovRenderCustomer("activity", "Aktivitäten", customerId, query, ovMountActivity); }

// Geräteseite › Aktivitäten (device-page-ui.js): der Feed ersetzt den früheren Verlauf.
// query: Art und Zeitraum aus der Adresse der Geräteseite (#/kunden/:id/geraete/:dev/aktivitaeten?kind=…&days=…); name: für den CSV-Dateinamen.
function renderDeviceActivity(host, customerId, deviceKey, query, name) {
  return ovMountActivity(host, window.dokuOverview.scopeOf(customerId, deviceKey), query || null, {
    cardLink: { href: `#/verlauf/${customerId}`, label: "Alle Änderungen des Kunden" },
    exportName: name || "",
  });
}

// Karte „Aktivitäten“ im Geräte-Überblick: die neuesten Einträge aus demselben Feed (gleiche deutschen Texte wie der Reiter).
async function renderDeviceActivityCard(host, customerId, deviceKey, limit = 15) {
  const O = window.dokuOverview;
  const scope = O.scopeOf(customerId, deviceKey);
  host.innerHTML = `<p class="m-0 text-sm muted" role="status">Lädt Aktivitäten …</p>`;
  try {
    const data = await api(O.activityUrl(scope, { kind: "all", days: null }, null, limit));
    if (!host.isConnected) return;
    const now = new Date();
    host.innerHTML = data.rows.length
      ? `<ul class="feed-list ov-feed">${O.activityListHtml(data.rows, scope, now)}</ul>`
      : `<p class="m-0 text-sm muted">Für dieses Gerät wurde noch nichts aufgezeichnet.</p>`;
  } catch (err) {
    if (!host.isConnected) return;
    host.innerHTML = `<p class="m-0 text-sm muted">Die Aktivitäten konnten nicht geladen werden. <button type="button" class="btn btn-ghost btn-sm" data-ov-retry>Erneut versuchen</button></p>`;
    host.querySelector("[data-ov-retry]")?.addEventListener("click", () => renderDeviceActivityCard(host, customerId, deviceKey, limit));
  }
}

// Karte „Zuletzt am Gerät“ im Geräte-Überblick (Paket P2 timeline): die letzten Geräte-Ereignisse (Software, Hardware,
// Neustarts, Benennung) — was der Agent von selbst gemeldet hat, ohne Technikeraktion. Link auf Aktivitäten › Gerät.
async function renderDeviceRecentCard(host, customerId, deviceKey, limit = 5) {
  const O = window.dokuOverview;
  const scope = O.scopeOf(customerId, deviceKey);
  host.innerHTML = `<p class="m-0 text-sm muted" role="status">${stackText.LOADING}</p>`;
  try {
    const data = await api(O.activityUrl(scope, { kind: "device", days: null }, null, limit));
    if (!host.isConnected) return;
    const now = new Date();
    host.innerHTML = data.rows.length
      ? `<ul class="feed-list ov-feed">${data.rows.map((r) => O.activityItemHtml(r, scope, now)).join("")}</ul>`
      : `<p class="m-0 text-sm muted">Noch keine Änderung erkannt. Neustarts, Programme und Hardware erscheinen hier, sobald der Agent sie meldet.</p>`;
  } catch (err) {
    if (!host.isConnected) return;
    host.innerHTML = `<p class="m-0 text-sm muted">Konnte nicht geladen werden. <button type="button" class="btn btn-ghost btn-sm" data-ov-retry>Erneut versuchen</button></p>`;
    host.querySelector("[data-ov-retry]")?.addEventListener("click", () => renderDeviceRecentCard(host, customerId, deviceKey, limit));
  }
}
