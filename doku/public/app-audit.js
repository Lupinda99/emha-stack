// Doppel-Einträge, Änderungsverlauf und Start der App (route nach DOMContentLoaded)
// Teil der früheren app.js (Vereinfachung Welle 3, M7): klassisches Skript im selben globalen
// Gültigkeitsbereich, in index.html direkt nach app-import.js geladen — Reihenfolge nicht ändern.

// --- Doppel-Einträge finden (eigenes Werkzeug, unabhängig vom Import) ---
// Dieselbe Erkennung, die der Import-Abgleich benutzt (server-seitig in device-match.js), hier für
// den Bestand allein — man muss also nicht erst etwas importieren, um aufzuräumen.
// Was an einem Gerät hängt und beim Zusammenführen mitwandert (Vorschau, Tiefen-Audit A1).
function dupCarriesText(c) {
  if (!c) return "";
  const parts = [];
  const add = (n, one, many) => n > 0 && parts.push(`${n} ${n === 1 ? one : many}`);
  add(c.agents, "RMM-Agent", "RMM-Agenten");
  add(c.policies, "Richtlinie", "Richtlinien");
  add(c.snmpTargets, "SNMP-Ziel", "SNMP-Ziele");
  add(c.relations, "Verknüpfung", "Verknüpfungen");
  add(c.documentLinks, "Dokument", "Dokumente");
  add(c.attachments, "Anhang", "Anhänge");
  add(c.linkedUsers, "Benutzer", "Benutzer");
  add(c.tags, "Tag", "Tags");
  return parts.join(", ");
}

async function renderDuplicatesScreen(container, customerId, rt) {
  container.innerHTML = loadingHtml("Suche Doppel-Einträge...");
  const { groups } = await api(`/api/customers/${customerId}/general-devices/duplicates`);
  container.innerHTML = `
    <div class="mt-0 view-header">
      <div>
        <div class="crumb"><a href="#" id="dup-back">← Zurück zur Liste</a></div>
        <h1>Doppel-Einträge</h1>
      </div>
    </div>
    ${
      groups.length === 0
        ? `<div class="empty-state">
             <h2>Keine Doppel-Einträge gefunden</h2>
             <p>Kein Gerät steht mit gleicher MAC-Adresse oder gleichem Namen mehrfach in der Doku.</p>
           </div>`
        : `<p class="muted">${groups.length} mögliche Doppel-Eintr${groups.length === 1 ? "ag" : "äge"}.
           Zusammenführen behält den gewählten Eintrag und übernimmt aus den anderen jedes Feld, das dort ausgefüllt ist und beim
           behaltenen fehlt. Verknüpfungen, Dokumente, Anhänge, Benutzer, Tags und RMM-Agent wandern mit; die anderen Einträge
           liegen danach 30 Tage im Papierkorb, alte Links auf ihre Geräteakte führen zum behaltenen Eintrag.</p>
      ${groups
        .map(
          (g, gi) => `
        <div class="dup-group" data-idx="${gi}">
          <div class="dup-group-head">
            <span class="muted">${escapeHtml(MATCH_REASON_LABELS[g.reason] || g.reason)}</span>
            ${
              can("doku.delete") && !(g.conflicts || []).length
                ? `<button type="button" class="btn btn-ghost btn-sm dup-merge-btn" data-idx="${gi}">Zusammenführen</button>`
                : ""
            }
          </div>
          ${
            (g.conflicts || []).length
              ? `<div class="callout callout-warn" role="status"><p>! Nicht zusammenführbar: ${escapeHtml(g.conflicts.join(", "))}.
                 Bitte zuerst im RMM trennen.</p></div>`
              : ""
          }
          <table class="data-table">
            <thead><tr><th>Behalten</th><th>Name</th><th>IP-Adresse</th><th>MAC</th><th>Typ</th><th>Betriebssystem</th><th>Hängt daran</th><th>Angelegt</th></tr></thead>
            <tbody>
              ${g.rows
                .map(
                  (r) => `
                <tr>
                  <td><input type="radio" name="dup-keep-${gi}" value="${r.id}" ${r.id === g.keepId ? "checked" : ""}></td>
                  <td>${escapeHtml(r.name || "")}</td>
                  <td class="mono">${escapeHtml(r.ip_adresse || "")}</td>
                  <td class="mono">${escapeHtml(r.mac_adresse || "")}</td>
                  <td>${escapeHtml(r.geraetetyp || "")}</td>
                  <td>${escapeHtml(r.os || "")}</td>
                  <td class="muted">${escapeHtml(dupCarriesText(r.carries)) || "–"}</td>
                  <td class="muted">${escapeHtml(formatDateDe(r.created_at))}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
          ${
            Object.keys(g.fills).length === 0
              ? ""
              : `<p class="mt-1 mb-0 mx-0 muted">Wird übernommen: ${Object.entries(g.fills)
                  .map(([field, value]) => `${escapeHtml(field)} → ${escapeHtml(value)}`)
                  .join(" · ")}</p>`
          }
        </div>`
        )
        .join("")}`
    }
    <div class="form-error field-error" id="dup-error"></div>
  `;
  document.getElementById("dup-back").addEventListener("click", (ev) => {
    ev.preventDefault();
    renderRecordListSection(container, customerId, rt);
  });
  container.querySelectorAll(".dup-merge-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const gi = Number(btn.dataset.idx);
      const group = groups[gi];
      const keepId = Number(document.querySelector(`input[name="dup-keep-${gi}"]:checked`).value);
      const dropIds = group.rows.map((r) => r.id).filter((id) => id !== keepId);
      const keeper = group.rows.find((r) => r.id === keepId);
      if (!await stackDialog.confirm(`„${keeper.name}" behalten und ${dropIds.length} weitere(n) Eintrag/Einträge damit zusammenführen? Die anderen liegen danach 30 Tage im Papierkorb.`))
        return;
      btn.disabled = true;
      try {
        await api(`/api/customers/${customerId}/general-devices/merge`, {
          method: "POST",
          body: JSON.stringify({ keepId, dropIds }),
        });
        renderDuplicatesScreen(container, customerId, rt);
      } catch (err) {
        stackDialog.fieldError(errorScope(document.getElementById("dup-error")), err.message);
        btn.disabled = false;
      }
    });
  });
}

// Die eigene Seite „Ablaufende Lizenzen" gibt es seit dem 21.09.2026 nicht mehr: sie ist in der
// Ansicht #/fristen aufgegangen, die dasselbe für Lizenzen UND für die Ablauffelder der Assets
// zeigt (assets-ui.js, renderAblaufView). /api/licenses/expiring bleibt als Endpunkt bestehen —
// das Ablauf-Dashboard benutzt dieselbe Abfrage serverseitig weiter.

// --- Änderungsverlauf (audit log) ---
const AUDIT_ACTION_LABELS = { created: "angelegt", updated: "geändert", deleted: "gelöscht", exported: "exportiert",
  denied: "abgelehnt", error: "fehlgeschlagen", enrolled: "registriert", received: "eingegangen", reviewed: "geprüft",
  discarded: "verworfen", msi_downloaded: "Installationspaket geladen",
  // Neu 2026-09-22: der Agent meldet sich bei der Deinstallation selbst ab (AP-5), ein
  // aufgedecktes Passwort hinterlässt eine Spur (AP-7), und der Massenwiderruf eines
  // Enrollment-Profils ist eine eigene Handlung (AP-8).
  deregistered: "abgemeldet", "secret-revealed": "Passwort angesehen", "secret-copied": "Passwort kopiert", "revoke-agents": "Agenten gesperrt",
  revoked: "widerrufen" };
// Ergebnis eines Eintrags (seit Migration 006). "ok" wird nicht angezeigt — das ist der Normalfall.
const AUDIT_RESULT_LABELS = { denied: "abgelehnt", error: "Fehler" };
const AUDIT_ENTITY_LABELS = {
  customer: "Kunde",
  rack: "Schrank",
  device: "Gerät",
  connection: "Verbindung",
  network_overview: "Netzwerk-Übersicht",
  general_device: "Gerät (allgemein)",
  user: "Benutzer",
  provider: "Provider",
  access_credential: "Zugangsdaten",
  license: "Lizenz",
  vlan: "VLAN",
  location: "Standort",
  wlan: "WLAN",
  note: "Notiz",
  tag: "Tag",
};

function auditRowHtml(e, showCustomer) {
  const when = window.stackFormat.dateTimeSeconds(e.created_at);
  const entityLabel = AUDIT_ENTITY_LABELS[e.entity_type] || escapeHtml(e.entity_type);
  const actionLabel = AUDIT_ACTION_LABELS[e.action] || escapeHtml(e.action);
  // Ergebnis als Text UND Farbe (nicht nur Farbe — Regel aus dem Barrierefreiheits-Durchgang).
  const resultLabel = AUDIT_RESULT_LABELS[e.result];
  const resultHtml = resultLabel ? ` <span class="audit-result audit-result-${escapeHtml(e.result)}">${resultLabel}</span>` : "";
  // Anfragekennung als Link auf den gefilterten Verlauf; Herkunft nur, wenn der Server sie
  // mitgibt (nur Admins, Kap. 163).
  const traceParts = [];
  if (e.request_id) traceParts.push(`<a href="#/verlauf?request=${encodeURIComponent(e.request_id)}" title="Alle Einträge dieser Anfrage">Anfrage ${escapeHtml(e.request_id.slice(0, 8))}</a>`);
  if (e.source_ip) traceParts.push(escapeHtml(e.source_ip));
  return `<div class="list-row">
    <div>
      <div class="name">${entityLabel} "${escapeHtml(e.entity_name)}" ${actionLabel}${resultHtml}${
    showCustomer && e.customer_name ? ` · ${escapeHtml(e.customer_name)}` : ""
  }</div>
      <div class="meta">${when} · ${escapeHtml(e.actor)}${e.detail ? " · " + escapeHtml(e.detail) : ""}${
    traceParts.length ? ` · <span class="audit-trace">${traceParts.join(" · ")}</span>` : ""
  }</div>
    </div>
  </div>`;
}

// Änderungsverlauf seitenweise (Vereinfachung Welle 2, P4): Filter oben (Suchtext, Gegenstand, Handlung, Zeitraum),
// darunter eine Seite mit 50 Einträgen und Zurück/Weiter. Alles steht in der Adresse
// (#/verlauf[/<Kunde>]?q=&entity=&action=&days=&seite=&request=), damit Seite und Filter ein Lesezeichen sind.
const AUDIT_LOG_PAGE_SIZE = 50;
const AUDIT_DAY_RANGES = [[0, "Gesamter Zeitraum"], [1, "Letzte 24 Stunden"], [7, "Letzte 7 Tage"], [30, "Letzte 30 Tage"], [90, "Letzte 90 Tage"]];

function auditHash(customerId, f, page) {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.entity) p.set("entity", f.entity);
  if (f.action) p.set("action", f.action);
  if (f.days) p.set("days", String(f.days));
  if (f.requestId) p.set("request", f.requestId);
  if (page > 1) p.set("seite", String(page));
  const qs = p.toString();
  return `#/verlauf${customerId ? "/" + customerId : ""}${qs ? "?" + qs : ""}`;
}

async function renderAuditLog(customerId, query) {
  const q = query instanceof URLSearchParams ? query : new URLSearchParams(typeof query === "string" && query ? { request: query } : "");
  const f = {
    q: (q.get("q") || "").slice(0, 100),
    entity: (q.get("entity") || "").replace(/[^A-Za-z0-9_-]/g, ""),
    action: (q.get("action") || "").replace(/[^A-Za-z0-9_-]/g, ""),
    days: AUDIT_DAY_RANGES.some(([d]) => d === Number(q.get("days"))) ? Number(q.get("days")) : 0,
    requestId: (q.get("request") || "").replace(/[^A-Za-z0-9._-]/g, "").slice(0, 64),
  };
  const page = Math.max(1, parseInt(q.get("seite"), 10) || 1);
  view.innerHTML = loadingHtml("Lädt Verlauf...");
  const apiQuery = new URLSearchParams();
  if (customerId) apiQuery.set("customer_id", customerId);
  if (f.requestId) apiQuery.set("request_id", f.requestId);
  for (const k of ["q", "entity", "action", "days"]) if (f[k]) apiQuery.set(k, String(f[k]));
  apiQuery.set("offset", String((page - 1) * AUDIT_LOG_PAGE_SIZE));
  const [{ entries, hasMore, total }, customer] = await Promise.all([
    api(`/api/audit-log?${apiQuery}`),
    customerId ? api(`/api/customers/${customerId}`).then((r) => r.customer) : Promise.resolve(null),
  ]);
  setHeaderPath(...(customer ? [[customer.name, `#/kunden/${customerId}`], "Verlauf"] : ["Änderungsverlauf"]));
  const filtered = !!(f.q || f.entity || f.action || f.days || f.requestId);
  const pages = Math.max(1, Math.ceil((total || 0) / AUDIT_LOG_PAGE_SIZE));
  const opt = (value, label, current) => `<option value="${escapeHtml(String(value))}"${String(value) === String(current) ? " selected" : ""}>${escapeHtml(label)}</option>`;
  view.innerHTML = `
    <div class="view-header">
      <div>
        ${customer ? `<div class="crumb"><a href="#/kunden">Kunden</a> / <a href="#/kunden/${customerId}">${escapeHtml(customer.name)}</a></div><h1>Verlauf</h1>` : `<h1>Änderungsverlauf</h1>`}
        <p class="measure muted">Wer hat wann was geändert — einschließlich aufgedeckter Passwörter${customer ? " bei diesem Kunden" : ""}.</p>
      </div>
    </div>
    <form class="toolbar" id="audit-filter" role="search">
      <label for="audit-q" class="sr-only">Suchtext</label>
      <input id="audit-q" type="search" placeholder="Suche nach Name, Person, Notiz" value="${escapeHtml(f.q)}" maxlength="100">
      <label for="audit-entity" class="sr-only">Gegenstand</label>
      <select id="audit-entity">${opt("", "Alle Gegenstände", f.entity)}${Object.entries(AUDIT_ENTITY_LABELS).map(([k, l]) => opt(k, l, f.entity)).join("")}</select>
      <label for="audit-action" class="sr-only">Handlung</label>
      <select id="audit-action">${opt("", "Alle Handlungen", f.action)}${Object.entries(AUDIT_ACTION_LABELS).map(([k, l]) => opt(k, l, f.action)).join("")}</select>
      <label for="audit-days" class="sr-only">Zeitraum</label>
      <select id="audit-days">${AUDIT_DAY_RANGES.map(([d, l]) => opt(d, l, f.days)).join("")}</select>
      ${filtered ? `<a class="btn btn-ghost btn-sm" href="${auditHash(customerId, {}, 1)}">Filter zurücksetzen</a>` : ""}
    </form>
    ${f.requestId ? `<p class="muted audit-filter">Gefiltert nach Anfrage <code>${escapeHtml(f.requestId)}</code></p>` : ""}
    <p class="muted" role="status">${total} ${total === 1 ? "Eintrag" : "Einträge"}${filtered ? " (gefiltert)" : ""}${total > AUDIT_LOG_PAGE_SIZE ? ` · Seite ${page} von ${pages}` : ""}</p>
    ${
      entries.length === 0
        ? `<p class="muted">${filtered ? "Zu diesem Filter gibt es keine Einträge." : "Noch keine Änderungen protokolliert."}</p>`
        : `<div class="list" id="audit-list">${entries.map((e) => auditRowHtml(e, !customer)).join("")}</div>`
    }
    ${
      page > 1 || hasMore
        ? `<nav class="toolbar mt-3" aria-label="Seiten des Verlaufs">
             ${page > 1 ? `<a class="btn btn-ghost" href="${auditHash(customerId, f, page - 1)}">Zurück</a>` : `<span class="btn btn-ghost" aria-disabled="true">Zurück</span>`}
             <span class="muted">Seite ${page} von ${pages}</span>
             ${hasMore ? `<a class="btn btn-ghost" href="${auditHash(customerId, f, page + 1)}">Weiter</a>` : `<span class="btn btn-ghost" aria-disabled="true">Weiter</span>`}
           </nav>`
        : ""
    }
  `;
  // Filter übernehmen: Auswahl sofort, Suchtext mit Enter (Seite beginnt wieder bei 1).
  const form = document.getElementById("audit-filter");
  const apply = () => {
    window.location.hash = auditHash(customerId, {
      q: document.getElementById("audit-q").value.trim(),
      entity: document.getElementById("audit-entity").value,
      action: document.getElementById("audit-action").value,
      days: Number(document.getElementById("audit-days").value) || 0,
      requestId: f.requestId,
    }, 1);
  };
  form.addEventListener("submit", (ev) => { ev.preventDefault(); apply(); });
  ["audit-entity", "audit-action", "audit-days"].forEach((id) => document.getElementById(id).addEventListener("change", apply));
}

// Erst routen, wenn auch die nach app.js eingebundenen Dateien (documents-ui.js … completeness-ui.js)
// ausgeführt sind. Vorher lief route() gleich nach /api/me — kam die Antwort schneller als die
// restlichen Skripte (kalter Cache direkt nach einem Deploy), brach die Kundenliste mit
// „mountCompletenessBadges is not defined" ab (live gesehen 2026-09-23; heute loadCompletenessScores).
const domReady = document.readyState === "loading"
  ? new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }))
  : Promise.resolve();
// Live-Check N3: ein alter Link als echter Pfad (/kunden/7/vlans) — der Server liefert index.html,
// gelesen wird aber nur der Hash. Pfad → Hash (nav-map.js), dann routet legacyRedirect weiter.
const pathHash = window.dokuNav && window.dokuNav.pathToHash(window.location.pathname, window.location.hash);
if (pathHash) history.replaceState(null, "", "/" + window.location.search + pathHash);
// Nicht `.then(() => route())`: route() liefert das Versprechen, an dem dispatchRoute einen Fehler schon abfängt und als
// „Kein Zugriff"/„Nicht gefunden" zeigt; es hier zurückzugeben hinge es an eine Kette ohne Fänger und meldete beim
// Direktaufruf zusätzlich „Uncaught (in promise)" in der Konsole (Staging-Check Welle H, Befund 4).
Promise.all([loadMe(), domReady]).then(() => { route(); });

