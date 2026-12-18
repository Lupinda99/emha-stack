// settings — Reiter „Protokoll" → „Alle Apps" (P12 „protokoll"): zentrales Protokoll aller Apps
// mit Hash-Kette. Geladen von app.js wie m365.js; stellt window.settingsProtokoll.render(container,
// ctx, headHtml) bereit. Die HTML-Bausteine sind reine Funktionen und laufen auch in node
// (test/protokoll-ui.test.js). Status nie nur per Farbe: immer Zeichen + Wort.
(function (root) {
  "use strict";

  function esc(str) {
    return String(str == null ? "" : str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function appLabel(slug) {
    if (slug === "settings") return "Einstellungen";
    try {
      if (root && root.stack && typeof root.stack.appName === "function") return root.stack.appName(slug) || slug;
    } catch {
      /* Anzeigename ist Kür */
    }
    return slug;
  }
  const num = (n) => Number(n || 0).toLocaleString("de-DE");
  const germanDay = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d || "") ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : String(d || ""));
  const shortHash = (h) => (h ? `${String(h).slice(0, 12)}…${String(h).slice(-6)}` : "—");

  // --- Klartext statt Rohschlüssel (W1-S, Audit 2026-11-13) --------------------------------------------
  // Aktionen und Objekttypen der Apps kommen als technische Schlüssel (command-created, rmm_commands).
  // Ganze Schlüssel zuerst, sonst Wort für Wort; Unbekanntes bleibt lesbar (Bindestriche → Leerzeichen).
  const ACTION_FULL = {
    assignee: "Zuständigkeit geändert", status: "Status geändert", priority: "Priorität geändert", change: "Geändert",
    denied: "Zugriff verweigert",
    create: "Angelegt", created: "Angelegt", update: "Geändert", updated: "Geändert", delete: "Gelöscht", deleted: "Gelöscht",
    msi_downloaded: "Installationspaket geladen", "notifications.defaults": "Benachrichtigungs-Vorgaben geändert",
    "secret-revealed": "Geheimnis angezeigt", "secret-copied": "Geheimnis kopiert",
    "automation.ausgefuehrt": "Automatik ausgeführt", "command-created": "RMM-Befehl angelegt",
    "automation-rule-created": "Automatikregel angelegt", "automation-rule-deleted": "Automatikregel gelöscht",
    "automation-rule-enabled": "Automatikregel eingeschaltet", "automation-rule-disabled": "Automatikregel ausgeschaltet",
    "offboarding-responsible": "Ausscheiden: Zuständigkeiten geprüft", "responsible-transferred": "Zuständigkeit übergeben",
    run_created: "Durchlauf angelegt", run_deleted: "Durchlauf gelöscht", time_deleted: "Zeiteintrag gelöscht", appointment_deleted: "Termin gelöscht",
    "alarm.deleted": "Alarm gelöscht", "scope.user": "Kundenkreis eines Benutzers geändert", "scope.role": "Kundenkreis einer Rolle geändert",
    "chat.channel.import": "Kanal aus einer App übernommen", "handbuch.revision": "Handbuch geändert", abgerechnet: "Abgerechnet",
    "pruefung.ssl": "SSL-Prüfung", "pruefung.emailsec": "E-Mail-Sicherheitsprüfung", "pruefung.full": "Vollständige Prüfung",
  };
  // Je App, wo ein Schlüssel dort etwas anderes heißt als allgemein (Schlussreview W3). customers liefert den Bereich der
  // Kundenakte (changes.kind), keine Tat und keinen Urheber: „automatik“ = jemand hat die Automatik-Einstellungen geändert,
  // „portal“ = das Team hat Portal-Felder geändert, „system“ = alte Einträge ohne Bereich, „kunde“/„kontakt“ auch Anlegen,
  // Papierkorb, Anonymisieren und Datenauskunft. Deshalb nur der Bereich; was genau geschah, steht im Detail.
  // tickets liefert die Art des Ticket-Ereignisses (tickets/lib/audit-source.js KIND_ALLOW).
  const APP_ACTION = {
    customers: {
      kunde: "Kundenakte", kontakt: "Ansprechpartner", portal: "Kundenakte: Portalzugang", system: "Kundenakte (ohne Bereich)",
      automatik: "Kundenakte: Automatik-Einstellungen", abrechnung: "Kundenakte: Abrechnung", felder: "Kundenakte: Weitere Angaben",
      change: "Kundenakte",
    },
    tickets: {
      customer: "Kunde gewechselt", team: "Team geändert", merge: "Tickets zusammengeführt", ticket_changed: "Ticket geändert",
      material_deleted: "Material gelöscht", protocol_deleted: "Arbeitsnachweis gelöscht", abrechnung_storniert: "Abrechnung storniert",
      portal_visible: "Sichtbarkeit im Portal geändert", portal_mode: "Portal-Modus geändert",
      attachment_visibility: "Sichtbarkeit eines Anhangs geändert", kontakt_anonymisiert: "Ansprechpartner anonymisiert",
    },
  };
  const WORDS = {
    created: "angelegt", create: "angelegt", updated: "geändert", update: "geändert", deleted: "gelöscht", delete: "gelöscht",
    ausgefuehrt: "ausgeführt", executed: "ausgeführt", command: "Befehl", commands: "Befehle", automation: "Automatik", rule: "Regel", rules: "Regeln",
    login: "Anmeldung", logout: "Abmeldung", export: "Export", exported: "exportiert", import: "Import", imported: "importiert",
    revealed: "angezeigt", copied: "kopiert", secret: "Geheimnis", status: "Status", assigned: "zugewiesen", closed: "geschlossen",
    opened: "geöffnet", sent: "gesendet", failed: "fehlgeschlagen", approved: "freigegeben", rejected: "abgelehnt", enabled: "eingeschaltet",
    disabled: "ausgeschaltet", ticket: "Ticket", device: "Gerät", customer: "Kunde", user: "Benutzer", role: "Rolle", settings: "Einstellungen",
    denied: "verweigert", transferred: "übergeben", responsible: "Zuständigkeit", time: "Zeiteintrag", appointment: "Termin", run: "Durchlauf",
    alarm: "Alarm", pruefung: "Prüfung", ssl: "SSL", full: "vollständig", scope: "Kundenkreis", change: "Änderung", changed: "geändert",
    verify: "geprüft", test: "Test", redact: "geschwärzt", reset: "zurückgesetzt", activate: "aktiviert", deactivate: "deaktiviert",
    rmm: "RMM", requested: "angefordert", merged: "zusammengeführt", merge: "Zusammenführung", roles: "Rollen", visible: "sichtbar",
    team: "Team", portal: "Portal", material: "Material", wipe: "Löschung", notifications: "Benachrichtigungen", defaults: "Vorgaben",
  };
  const ENTITY_FULL = {
    rmm_commands: "RMM-Befehl", rmm_devices: "Gerät", tickets: "Ticket", customers: "Kunde", users: "Benutzer", agents: "Agent",
    ticket: "Ticket", customer: "Kunde", contact: "Ansprechpartner", asset: "Asset", document: "Dokument", general_device: "Gerät",
    access_credential: "Zugangsdaten", rmm_notification_rules: "Benachrichtigungsregel", rmm_automation_rules: "Automatikregel",
    rmm_snmp_profiles: "SNMP-Profil", rmm_oncall_plans: "Bereitschaftsplan", offboarding: "Ausscheiden", request: "Anfrage",
    run: "Durchlauf", monitor: "Monitor", domain: "Domain", scope: "Kundenkreis",
  };
  const capital = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
  function words(key) {
    return String(key || "").split(/[._\s-]+/).filter(Boolean).map((t) => WORDS[t.toLowerCase()] || t.toLowerCase());
  }
  function actionLabel(key, app) {
    const k = String(key || "");
    const own = APP_ACTION[String(app || "")];
    if (own && own[k]) return own[k];
    if (ACTION_FULL[k]) return ACTION_FULL[k];
    const w = words(k);
    return w.length ? capital(w.join(" ")) : "—";
  }
  // Wer: „system“ und „dienst:<app>“ als Wort, Personen bleiben ihr Benutzername.
  function actorLabel(actor) {
    const a = String(actor == null ? "" : actor);
    if (a === "system") return "System (automatisch)";
    const m = /^dienst:([a-z0-9-]+)$/i.exec(a);
    if (m) return "Dienst " + appLabel(m[1].toLowerCase());
    const t = /^([a-z0-9-]+):(.+)$/i.exec(a);
    if (t && root && root.stack && typeof root.stack.appName === "function" && root.stack.appName(t[1].toLowerCase()) !== t[1].toLowerCase()) return t[2] + " (" + appLabel(t[1].toLowerCase()) + ")";
    return a;
  }
  function entityLabel(type) {
    const k = String(type || "");
    if (ENTITY_FULL[k]) return ENTITY_FULL[k];
    const w = words(k);
    return w.length ? capital(w.join(" ")) : "";
  }

  // --- Bausteine ----------------------------------------------------------------------------------
  function verifyText(v) {
    if (!v) return "– Noch nicht geprüft";
    const anchors = v.anchors || {};
    if (v.ok) {
      return `✓ Kette unverändert · ${num(v.rows)} ${v.rows === 1 ? "Zeile" : "Zeilen"} geprüft` +
        (v.redacted ? ` · ${num(v.redacted)} davon geschwärzt` : "") +
        (anchors.checked ? ` · ${num(anchors.checked)} Tagesanker ${anchors.checked === 1 ? "stimmt" : "stimmen"}` : "");
    }
    if (v.firstBrokenId) return `! Kette verändert ab Zeile ${v.firstBrokenId} — Einträge ab dort sind nicht mehr belegt`;
    if (anchors.broken) return `! Tagesanker vom ${germanDay(anchors.firstBrokenDay)} stimmt nicht — die Kette wurde nachträglich neu berechnet`;
    return "! Kette verändert";
  }
  function verifyBadge(v) {
    // badge-wrap: das Ergebnis ist ein ganzer Satz und darf auf dem Handy umbrechen (tokens.css).
    const cls = !v ? "badge badge-wrap" : v.ok ? "badge st-ok badge-wrap" : "badge st-crit badge-wrap";
    return `<span class="${cls}" id="central-verify-result" role="status">${esc(verifyText(v))}</span>`;
  }
  function sourceBadge(s) {
    if (!s.configured) return '<span class="badge">– Nicht angebunden</span>';
    if (s.lastError) return '<span class="badge st-crit">! Fehler</span>';
    if (!s.lastOkAt) return '<span class="badge">– Noch nicht abgeholt</span>';
    return '<span class="st-text st-ok is-quiet">✓ Verbunden</span>';
  }
  const moreIcon = () => (root && typeof root.stackIcon === "function" ? root.stackIcon("more", 18) : "…");
  function queryString(f) {
    return Object.entries(f || {})
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
  }

  function field(id, label, control, hint) {
    return `<div class="field"><label for="${id}">${label}</label>${control}${hint ? `<span class="hint">${hint}</span>` : ""}</div>`;
  }
  function filterFormHtml(meta, f) {
    const v = f || {};
    const opt = (value, text, sel) => `<option value="${esc(value)}"${sel ? " selected" : ""}>${esc(text)}</option>`;
    const apps = ['<option value="">Alle Apps</option>', ...(meta.apps || []).map((a) => opt(a, appLabel(a), v.app === a))].join("");
    const customers = ['<option value="">Alle Kunden</option>', ...(meta.customers || []).map((c) => opt(c.id, c.name || c.id, v.customer === c.id))].join("");
    const text = (name, type, value, extra) => `<input id="cf-${name}" name="${name}" type="${type}" value="${esc(value || "")}"${extra || ""}>`;
    return (
      '<form class="form-grid" data-form-layout="off" id="central-filter" role="search" aria-label="Zentrales Protokoll filtern" novalidate>' +
      field("cf-app", "App", `<select id="cf-app" name="app">${apps}</select>`) +
      field("cf-customer", "Kunde", `<select id="cf-customer" name="customer">${customers}</select>`) +
      field("cf-actor", "Akteur", text("actor", "text", v.actor, ' autocomplete="off" spellcheck="false" placeholder="Username oder E-Mail"')) +
      field("cf-action", "Aktion", text("action", "text", v.action, ' autocomplete="off" spellcheck="false" placeholder="z. B. status, update"'), "Anfang genügt: „secret“ findet secret-revealed und secret-copied.") +
      field("cf-from", "Von", text("from", "date", v.from)) +
      field("cf-to", "Bis", text("to", "date", v.to)) +
      field("cf-q", "Suche", text("q", "search", v.q, ' placeholder="Volltext in Detail und Objekt"')) +
      '<div class="form-actions cluster">' +
      '<button type="submit" class="btn btn-secondary">Filtern</button>' +
      '<button type="button" class="btn btn-ghost" id="central-reset">Zurücksetzen</button>' +
      `<a class="btn btn-ghost" id="central-export" href="/api/audit/central/export.csv${queryString(v) ? `?${esc(queryString(v))}` : ""}" download>CSV exportieren</a>` +
      `<span class="hint">Export: die gefilterten Einträge, höchstens ${num(meta.exportMax || 50000)} Zeilen, mit Hash je Zeile, Kettenende und letztem Tagesanker.</span>` +
      "</div></form>"
    );
  }

  function detailHtml(e) {
    if (e.redacted) return '<span class="badge">– geschwärzt</span>';
    const d = e.detail && typeof e.detail === "object" ? e.detail : {};
    if (!Object.keys(d).length) return "—";
    return '<details class="fold is-plain"><summary>Details</summary><div class="fold-body"><div class="audit-diff"><pre>' + esc(JSON.stringify(d, null, 2)) + "</pre>" +
      `<div class="small muted">Quelle ${esc(e.sourceId || "")} · Hash <span class="mono">${esc(shortHash(e.hash))}</span></div></div></div></details>`;
  }
  function rowsHtml(entries, { fmt, customers }) {
    const names = customers || new Map();
    return (entries || [])
      .map((e) => {
        const who = e.actorUsername
          ? esc(e.actorUsername)
          : e.actorRaw
            ? `${esc(actorLabel(e.actorRaw))} <span class="small muted">(nicht zugeordnet)</span>`
            : '<span class="muted">—</span>';
        // Kunde nicht mehr im Stamm (gelöscht): Klartext statt UUID; die Kennung bleibt im Tooltip.
        const customer = e.customerCentralId
          ? names.get(e.customerCentralId)
            ? esc(names.get(e.customerCentralId))
            : `<span class="muted" title="${esc(e.customerCentralId)}">gelöschter Kunde</span>`
          : '<span class="muted">—</span>';
        const object = [entityLabel(e.entityType), e.entityId].filter(Boolean).map(esc).join(" · ") || '<span class="muted">—</span>';
        return `<tr><td class="nowrap">${esc(fmt(e.ts))}</td><td>${esc(appLabel(e.app))}</td><td>${who}</td><td>${customer}</td>` +
          `<td><span title="${esc(e.action)}">${esc(actionLabel(e.action, e.app))}</span></td><td>${object}</td><td>${detailHtml(e)}</td></tr>`;
      })
      .join("");
  }
  function sourcesHtml(meta, fmt) {
    const rows = (meta.sources || [])
      .map((s) => `<tr><td>${esc(appLabel(s.app))}</td><td>${sourceBadge(s)}</td><td class="nowrap">${s.lastOkAt ? esc(fmt(s.lastOkAt)) : "—"}</td>` +
        `<td>${num(s.imported)}</td><td>${s.rejected ? `! ${num(s.rejected)}` : "0"}</td><td>${s.lastError ? esc(s.lastError) : "—"}</td></tr>`)
      .join("");
    return '<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">App</th><th scope="col">Stand</th><th scope="col">Zuletzt abgeholt</th>' +
      `<th scope="col">Übernommen</th><th scope="col">Abgelehnt</th><th scope="col">Hinweis</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  function chainFactsHtml(meta) {
    const head = meta.head || {};
    const anchor = meta.anchor;
    const ret = meta.retention || {};
    return '<dl class="facts">' +
      `<div><dt>Kettenende</dt><dd>${head.lastId ? `Zeile ${num(head.lastId)} · <span class="mono">${esc(shortHash(head.hash))}</span>` : "– noch keine Einträge"}</dd></div>` +
      `<div><dt>Letzter Tagesanker</dt><dd>${anchor ? `${esc(germanDay(anchor.day))} · Zeile ${num(anchor.last_id)} · <span class="mono">${esc(shortHash(anchor.hash))}</span>` : "– noch keiner"}</dd></div>` +
      `<div><dt>Aufbewahrung</dt><dd>${num(ret.days || 730)} Tage · Löschen älterer Einträge: ${ret.deleteEnabled ? "an (nur mit Tagesanker)" : "aus"}</dd></div>` +
      `<div><dt>Suche</dt><dd>${meta.fts ? "Volltext" : "einfache Textsuche (Volltext nicht verfügbar)"}</dd></div>` +
      "</dl>";
  }

  // --- Ansicht (nur Browser) ------------------------------------------------------------------------
  async function render(container, ctx, headHtml) {
    const { api, toast, fmt } = ctx;
    let meta = await api("/api/audit/central/meta");
    let filters = {};
    let lastVerify = null;
    let next = null;
    const customers = () => new Map((meta.customers || []).map((c) => [c.id, c.name || c.id]));

    function paint() {
      container.innerHTML =
        (headHtml || "") +
        '<section class="card stack" aria-labelledby="central-chain-h">' +
        '<h2 id="central-chain-h">Nachweis der Unverändertheit</h2>' +
        '<p class="muted">Die Protokolle der Apps bleiben führend. Hier liegt eine Kopie aller Apps mit fortlaufender Hash-Kette: jede Zeile trägt den Fingerabdruck der vorigen, einmal täglich wird ein Tagesanker festgehalten. „Kette prüfen“ rechnet alles nach und ändert nichts.</p>' +
        `<p id="central-verify-box">${verifyBadge(lastVerify)}</p>` +
        '<div class="cluster"><button type="button" class="btn btn-primary" id="central-verify">Kette prüfen</button>' +
        // Selten gebraucht (abgeholt wird ohnehin jede Minute): ins Mehr-Menü, W3 Knopf-Inventar.
        '<div class="more-menu"><button type="button" class="btn btn-ghost" data-more-menu aria-haspopup="menu" aria-expanded="false" aria-controls="central-more-list" aria-label="Weitere Aktionen">' + moreIcon() + "</button>" +
        '<div class="more-menu-list menu is-left" id="central-more-list" role="menu" hidden><button type="button" class="menu-item" role="menuitem" id="central-collect">Jetzt abholen</button></div></div></div>' +
        chainFactsHtml(meta) +
        "</section>" +
        '<details class="fold" id="central-sources"><summary>Stand je App <span class="fold-count">' + (meta.sources || []).filter((x) => x.lastError || x.rejected).length + ' mit Hinweis</span></summary><div class="fold-body">' +
        '<p class="muted">Abgeholt wird jede Minute. „Abgelehnt“ zählt Zeilen, die die Prüfung beim Übernehmen nicht bestanden haben.</p>' +
        sourcesHtml(meta, fmt) +
        "</div></details>" +
        '<section class="card stack" aria-labelledby="central-list-h"><h2 id="central-list-h">Einträge</h2>' +
        filterFormHtml(meta, filters) +
        '<p class="muted small" id="central-count" role="status"></p><div id="central-list"></div>' +
        "</section>";
      wire();
    }

    async function load(append) {
      const q = queryString({ ...filters, before: append ? next : "" });
      const data = await api(`/api/audit/central${q ? `?${q}` : ""}`);
      next = data.next;
      const list = document.getElementById("central-list");
      const count = document.getElementById("central-count");
      count.textContent = `${num(data.total)} ${data.total === 1 ? "Eintrag" : "Einträge"}`;
      if (!append && !data.entries.length) {
        list.innerHTML = '<div class="empty-state"><p>Keine Einträge für diese Auswahl.</p></div>';
        return;
      }
      if (!append) {
        list.innerHTML =
          '<div class="table-wrap"><table class="data-table audit-table is-compact"><thead><tr><th scope="col">Wann</th><th scope="col">App</th><th scope="col">Wer</th>' +
          '<th scope="col">Kunde</th><th scope="col">Was</th><th scope="col">Objekt</th><th scope="col">Detail</th></tr></thead><tbody id="central-body"></tbody></table></div>' +
          '<p><button type="button" class="btn btn-secondary" id="central-more" hidden>Ältere laden</button></p>';
        document.getElementById("central-more").addEventListener("click", () => load(true).catch((err) => toast(err.message, "danger")));
      }
      document.getElementById("central-body").insertAdjacentHTML("beforeend", rowsHtml(data.entries, { fmt, customers: customers() }));
      document.getElementById("central-more").hidden = !next;
    }

    function wire() {
      const form = document.getElementById("central-filter");
      form.addEventListener("submit", (ev) => {
        ev.preventDefault();
        filters = Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v));
        document.getElementById("central-export").setAttribute("href", `/api/audit/central/export.csv${queryString(filters) ? `?${queryString(filters)}` : ""}`);
        load(false).catch((err) => toast(err.fields ? Object.values(err.fields).join(" ") : err.message, "danger"));
      });
      document.getElementById("central-reset").addEventListener("click", () => {
        filters = {};
        paint();
      });
      document.getElementById("central-verify").addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.textContent = "Prüfe …";
        try {
          lastVerify = await api("/api/audit/verify", { method: "POST", body: {} });
          document.getElementById("central-verify-box").innerHTML = verifyBadge(lastVerify);
          if (!lastVerify.ok) toast(verifyText(lastVerify), "danger");
        } catch (err) {
          toast(err.message, "danger");
        } finally {
          btn.disabled = false;
          btn.textContent = "Kette prüfen";
        }
      });
      document.getElementById("central-collect").addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          await api("/api/audit/central/collect", { method: "POST", body: {} });
          meta = await api("/api/audit/central/meta");
          paint();
          toast("Abgeholt.");
        } catch (err) {
          toast(err.message, "danger");
          btn.disabled = false;
        }
      });
      load(false).catch((err) => toast(err.message, "danger"));
    }

    paint();
  }

  const exported = { esc, appLabel, actionLabel, actorLabel, entityLabel, verifyText, verifyBadge, sourceBadge, queryString, filterFormHtml, rowsHtml, sourcesHtml, chainFactsHtml, render };
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  else root.settingsProtokoll = exported;
})(typeof window !== "undefined" ? window : globalThis);
