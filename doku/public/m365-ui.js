// Microsoft 365 (synchronisiert) in der IT-Dokumentation (Tiefe-Runde, Paket M365).
//
// Zwei Abschnitte, beide nur sichtbar, wenn für den Kunden ein Tenant verbunden ist (verbunden wird
// in den Einstellungen → Microsoft 365):
//   mountUsers(el, id)     Reiter „Benutzer": Konten mit MFA-, Lizenz- und Anmelde-Spalten, Filter
//                          (ohne MFA, deaktiviert aber lizenziert, Gäste, Admins), Vorschläge
//   mountLicenses(el, id)  Reiter „Lizenzen & Verträge": Abonnements mit Menge und Verlängerung
// Dazu je Abschnitt Abgleich-Zustand, „Jetzt abgleichen" (Recht doku.m365) und das Protokoll.
//
// Eigene Datei statt weiterer Zeilen in app.js (Hausregel). Klassisches Skript nach app.js:
// `api`, `escapeHtml`, `renderItDoku`, `relativeTimeDe` kommen von dort.
"use strict";

(function () {
  const esc = (v) => escapeHtml(v == null ? "" : String(v));

  const MFA = {
    registered: '<span class="st-text st-ok is-quiet">✓ MFA</span>',
    not_registered: '<span class="badge st-crit">! ohne MFA</span>',
    unknown: '<span class="badge">? unbekannt</span>',
  };
  const RUN_STATUS = {
    ok: '<span class="st-text st-ok is-quiet">✓ Abgeglichen</span>',
    warnung: '<span class="badge st-warn">! Mit Warnungen</span>',
    fehler: '<span class="badge st-crit">✕ Fehler</span>',
    laeuft: '<span class="badge">… läuft</span>',
    nie: '<span class="badge">– Noch nie abgeglichen</span>',
  };
  const FILTERS = [
    { key: "alle", label: "Alle", test: () => true },
    { key: "ohne-mfa", label: "Ohne MFA", test: (u) => !u.removed_in_tenant_at && u.account_enabled && u.user_type !== "Guest" && u.mfa_state === "not_registered" },
    { key: "deaktiviert-lizenziert", label: "Deaktiviert, aber lizenziert", test: (u) => !u.removed_in_tenant_at && !u.account_enabled && u.licenses.length > 0 },
    { key: "gaeste", label: "Gäste", test: (u) => !u.removed_in_tenant_at && u.user_type === "Guest" },
    { key: "admins", label: "Administratoren", test: (u) => !u.removed_in_tenant_at && u.is_admin },
    { key: "entfernt", label: "Im Tenant gelöscht", test: (u) => !!u.removed_in_tenant_at },
  ];
  const USER_KINDS = ["benutzer_neu", "benutzer_verknuepfen", "benutzer_offboarding"];
  const LICENSE_KINDS = ["lizenz_neu", "lizenz_aenderung"];
  const filterState = new Map(); // customerId → Filterschlüssel (nur für diese Sitzung)

  function dateDe(v) {
    return v ? new Date(v).toLocaleDateString("de-DE") : "—";
  }
  function signInText(v) {
    if (!v) return "—";
    return `<span title="${esc(window.stackFormat.dateTime(v))}">${esc(relativeTimeDe(Date.now() - new Date(v).getTime()))}</span>`;
  }

  function statusText(u) {
    if (u.removed_in_tenant_at) return '<span class="badge">– im Tenant gelöscht</span>';
    const parts = [];
    parts.push(u.account_enabled ? '<span class="st-text st-ok is-quiet">✓ Aktiv</span>' : '<span class="badge st-warn">– Deaktiviert</span>');
    if (u.user_type === "Guest") parts.push('<span class="badge badge-info">Gast</span>');
    if (u.on_prem_synced) parts.push('<span class="badge">AD-synchronisiert</span>');
    return parts.join("");
  }

  // Kopf eines Abschnitts: Tenant, letzter Abgleich, Knopf. `data.tenants` hat mindestens einen Eintrag.
  function headHtml(data) {
    const t = data.tenants[0];
    const lastRun = data.runs.find((r) => r.tenant_id) || null;
    const warnings = lastRun && Array.isArray(lastRun.warnings) ? lastRun.warnings : [];
    return `
      <div class="m365-head">
        <div class="stack-sm">
          <div class="cluster">
            <strong>${esc(t.display_name || t.primary_domain || t.tenant_id)}</strong>
            ${t.primary_domain ? `<span class="muted small">${esc(t.primary_domain)}</span>` : ""}
            ${t.demo ? '<span class="badge badge-info">Demo-Daten</span>' : ""}
            ${t.connected ? "" : '<span class="badge st-warn">! In den Einstellungen getrennt</span>'}
            ${RUN_STATUS[t.last_status] || RUN_STATUS.nie}
          </div>
          <div class="muted small">
            ${t.last_sync_at ? `Zuletzt abgeglichen ${esc(relativeTimeDe(Date.now() - new Date(t.last_sync_at).getTime()))}` : "Noch kein Abgleich"} · täglich automatisch
            ${t.mfa_source === "ok" ? "" : " · MFA-Status und letzte Anmeldung nur mit Entra ID P1 (fehlt in diesem Tenant oder die Berechtigung AuditLog.Read.All)"}
          </div>
          ${t.last_error ? `<div class="callout callout-danger small">✕ ${esc(t.last_error)}</div>` : ""}
          ${warnings.length ? `<details class="fold"><summary>${warnings.length} Warnung${warnings.length === 1 ? "" : "en"} beim letzten Abgleich</summary><div class="fold-body"><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div></details>` : ""}
        </div>
        ${data.canManage && data.configured ? '<button type="button" class="btn btn-secondary btn-sm" data-m365-sync>Jetzt abgleichen</button>' : ""}
      </div>`;
  }

  function suggestionsHtml(data, kinds) {
    const list = data.suggestions.filter((s) => kinds.includes(s.kind));
    if (!list.length) return "";
    // Sammelaktion nur für „neu anlegen" — Verknüpfen, Ändern und Offboarding bleiben Einzelentscheidungen.
    const bulkKind = kinds.includes("benutzer_neu") ? "benutzer_neu" : "lizenz_neu";
    const bulk = list.filter((s) => s.kind === bulkKind);
    return `
      <div class="m365-suggestions stack-sm">
        <div class="m365-head">
          <h3 class="m365-sub">${list.length} ${list.length === 1 ? "Vorschlag" : "Vorschläge"} aus Microsoft 365</h3>
          ${data.canManage && bulk.length > 1 ? `<button type="button" class="btn btn-secondary btn-sm" data-m365-accept-all="${bulkKind}">Alle ${bulk.length} ${bulkKind === "benutzer_neu" ? "neuen Benutzer" : "neuen Lizenzen"} übernehmen</button>` : ""}
        </div>
        <p class="muted small">Nichts wird automatisch übernommen. „Übernehmen“ legt an bzw. ändert genau das Beschriebene, „Ignorieren“ blendet diesen Befund dauerhaft aus.</p>
        <ul class="m365-suggestion-list">
          ${list
            .map(
              (s) => `<li class="m365-suggestion">
                <div><strong>${esc(s.title)}</strong><div class="muted small">${esc(s.detail)}</div></div>
                ${data.canManage ? `<div class="cluster">
                  <button type="button" class="btn btn-secondary btn-sm" data-m365-accept="${s.id}" data-kind="${esc(s.kind)}">${s.kind === "benutzer_offboarding" ? "Checkliste öffnen" : "Übernehmen"}</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-m365-ignore="${s.id}">Ignorieren</button>
                </div>` : ""}
              </li>`
            )
            .join("")}
        </ul>
      </div>`;
  }

  function runsHtml(data) {
    const runs = data.runs.filter((r) => r.tenant_id);
    if (!runs.length) return "";
    return `
      <details class="fold">
        <summary>Abgleich-Protokoll (letzte ${runs.length})</summary>
        <div class="fold-body table-wrap">
          <table class="data-table no-cards">
            <thead><tr><th scope="col">Wann</th><th scope="col">Auslöser</th><th scope="col">Ergebnis</th><th scope="col" class="num">Benutzer</th><th scope="col" class="num">Abos</th><th scope="col" class="num">Neue Vorschläge</th></tr></thead>
            <tbody>${runs
              .map(
                (r) => `<tr><td class="nowrap">${esc(new Date(r.started_at).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }))}</td>
                  <td>${r.trigger === "taeglich" ? "täglich" : esc(r.started_by || "manuell")}</td>
                  <td>${RUN_STATUS[r.status] || esc(r.status)}${r.error ? `<div class="small muted">${esc(r.error)}</div>` : ""}</td>
                  <td class="num">${r.users_count}</td><td class="num">${r.subscriptions_count}</td><td class="num">${r.suggestions_created}</td></tr>`
              )
              .join("")}</tbody>
          </table>
        </div>
      </details>`;
  }

  function summaryHtml(sum, t) {
    const mfa = t.mfa_source === "ok"
      ? `<span class="st-text st-ok is-quiet">✓ ${sum.mfaRegistered} mit MFA</span>${sum.mfaMissing ? `<span class="badge st-crit">! ${sum.mfaMissing} ohne MFA</span>` : ""}${sum.mfaUnknown ? `<span class="badge">? ${sum.mfaUnknown} unbekannt</span>` : ""}`
      : `<span class="badge">? MFA unbekannt</span>`;
    return `<div class="cluster m365-summary">
      <span class="badge">${sum.members} aktive Konten</span>
      ${mfa}
      ${sum.adminsWithoutMfa ? `<span class="badge st-crit">! ${sum.adminsWithoutMfa} Admin${sum.adminsWithoutMfa === 1 ? "" : "s"} ohne MFA</span>` : ""}
      ${sum.disabledLicensed ? `<span class="badge st-warn">! ${sum.disabledLicensed} deaktiviert, aber lizenziert</span>` : ""}
      ${sum.guests ? `<span class="badge badge-info">${sum.guests} Gäste</span>` : ""}
    </div>`;
  }

  function usersTableHtml(data, customerId, filterKey) {
    const f = FILTERS.find((x) => x.key === filterKey) || FILTERS[0];
    const rows = data.users.filter(f.test);
    const chips = FILTERS.map((x) => {
      const n = data.users.filter(x.test).length;
      if (x.key !== "alle" && x.key !== filterKey && n === 0) return "";
      return `<button type="button" class="chip" data-m365-filter="${x.key}" aria-pressed="${x.key === f.key}">${esc(x.label)}<span class="chip-count">${n}</span></button>`;
    }).join("");
    return `
      <div class="chips scroll-row" role="group" aria-label="Microsoft-365-Konten filtern">${chips}</div>
      ${rows.length
        ? `<div class="table-wrap"><table class="data-table" data-caption="Microsoft-365-Konten">
            <thead><tr><th scope="col">Konto</th><th scope="col">Status</th><th scope="col">MFA</th><th scope="col">Lizenzen</th><th scope="col">Admin-Rollen</th><th scope="col">Letzte Anmeldung</th><th scope="col">Dokumentiert als</th></tr></thead>
            <tbody>${rows
              .map(
                (u) => `<tr>
                  <td><strong>${esc(u.display_name || u.upn)}</strong><div class="muted small">${esc(u.upn)}</div>${u.department || u.job_title ? `<div class="muted small">${esc([u.job_title, u.department].filter(Boolean).join(", "))}</div>` : ""}</td>
                  <td><div class="cluster">${statusText(u)}</div></td>
                  <td>${MFA[u.mfa_state] || MFA.unknown}${u.mfa_methods && u.mfa_methods.length ? `<div class="muted small">${esc(u.mfa_methods.length)} Methode${u.mfa_methods.length === 1 ? "" : "n"}</div>` : ""}</td>
                  <td>${u.licenses.length ? esc(u.licenses.join(", ")) : '<span class="muted">keine</span>'}</td>
                  <td>${u.admin_roles && u.admin_roles.length ? esc(u.admin_roles.join(", ")) : '<span class="muted">—</span>'}</td>
                  <td class="nowrap">${signInText(u.last_sign_in_at)}</td>
                  <td>${u.it_user_id ? `<a href="#/kunden/${customerId}/it-doku?tab=users&amp;open=${u.it_user_id}">${esc(u.it_user_name || "Benutzer")}</a>` : '<span class="muted">—</span>'}</td>
                </tr>`
              )
              .join("")}</tbody></table></div>`
        : `<div class="empty-state"><p>Keine Konten für „${esc(f.label)}“.</p></div>`}`;
  }

  function subsTableHtml(data, customerId) {
    const subs = data.subscriptions;
    if (!subs.length) return '<div class="empty-state"><p>Keine Abonnements im Tenant.</p></div>';
    return `<div class="table-wrap"><table class="data-table" data-caption="Microsoft-365-Abonnements">
      <thead><tr><th scope="col">Produkt</th><th scope="col" class="num">Gekauft</th><th scope="col" class="num">Zugewiesen</th><th scope="col" class="num">Frei</th><th scope="col">Status</th><th scope="col">Verlängerung</th><th scope="col">Lizenzeintrag</th></tr></thead>
      <tbody>${subs
        .map((s) => {
          const free = s.enabled_units - s.consumed_units;
          const status = s.removed_in_tenant_at
            ? '<span class="badge">– nicht mehr im Tenant</span>'
            : String(s.capability_status).toLowerCase() === "enabled"
              ? '<span class="st-text st-ok is-quiet">✓ Aktiv</span>'
              : `<span class="badge st-warn">! ${esc(s.capability_status || "unbekannt")}</span>`;
          return `<tr>
            <td><strong>${esc(s.friendly_name || s.sku_part_number)}</strong><div class="muted small mono">${esc(s.sku_part_number)}</div>${s.free ? '<div class="muted small">kostenlos / Test</div>' : ""}</td>
            <td class="num">${s.enabled_units}</td>
            <td class="num">${s.consumed_units}</td>
            <td class="num">${free < 0 ? `<span class="st-text st-crit">! ${free}</span>` : free}</td>
            <td>${status}</td>
            <td class="nowrap">${s.next_lifecycle_at ? esc(dateDe(s.next_lifecycle_at)) : "—"}</td>
            <td>${s.license_id ? `<a href="#/kunden/${customerId}/it-doku?tab=licenses&amp;open=${s.license_id}">${esc(s.license_name || "Lizenz")}</a>` : '<span class="muted">—</span>'}</td>
          </tr>`;
        })
        .join("")}</tbody></table></div>`;
  }

  async function syncNow(btn, customerId) {
    btn.disabled = true;
    btn.textContent = "Gleicht ab …";
    try {
      const r = await api(`/api/customers/${customerId}/m365/sync`, { method: "POST" });
      const res = r.results || [];
      const failed = res.filter((x) => x.status === "fehler");
      if (failed.length) stackDialog.error(`Abgleich fehlgeschlagen: ${failed.map((x) => x.error).join(" · ")}`);
      else {
        const created = res.reduce((n, x) => n + (x.suggestions || 0), 0);
        stackDialog.notice(`Abgeglichen: ${res.reduce((n, x) => n + (x.users || 0), 0)} Konten, ${res.reduce((n, x) => n + (x.subscriptions || 0), 0)} Abonnements${created ? `, ${created} neue Vorschläge` : ""}.`);
      }
    } catch (err) {
      stackDialog.error(err.message);
    }
    renderItDoku(customerId);
  }

  async function accept(btn, customerId) {
    btn.disabled = true;
    try {
      const r = await api(`/api/m365/suggestions/${btn.dataset.m365Accept}/accept`, { method: "POST" });
      if (r.kind === "benutzer_offboarding" && r.itUserId) {
        location.hash = `#/kunden/${customerId}/it-doku?tab=users&open=${r.itUserId}`;
        return;
      }
      stackDialog.notice("Übernommen.");
    } catch (err) {
      stackDialog.error(err.message);
    }
    renderItDoku(customerId);
  }

  async function acceptAll(btn, customerId, data) {
    const kind = btn.dataset.m365AcceptAll;
    const list = data.suggestions.filter((s) => s.kind === kind);
    const what = kind === "benutzer_neu" ? "Benutzer" : "Lizenzen";
    const ok = await stackDialog.confirm(`${list.length} ${what} aus Microsoft 365 in die Dokumentation übernehmen?`, { title: "Alle übernehmen", confirmLabel: "Übernehmen" });
    if (!ok) return;
    btn.disabled = true;
    let done = 0;
    const failed = [];
    for (const s of list) {
      try {
        await api(`/api/m365/suggestions/${s.id}/accept`, { method: "POST" });
        done += 1;
      } catch (err) {
        failed.push(`${s.title}: ${err.message}`);
      }
    }
    if (failed.length) stackDialog.warn(`${done} übernommen, ${failed.length} nicht: ${failed.join(" · ")}`);
    else stackDialog.notice(`${done} ${what} übernommen.`);
    renderItDoku(customerId);
  }

  async function ignore(btn, customerId) {
    const ok = await stackDialog.confirm("Diesen Vorschlag ignorieren? Derselbe Befund wird danach nicht mehr vorgeschlagen, bis sich die Werte ändern.", { title: "Vorschlag ignorieren", confirmLabel: "Ignorieren" });
    if (!ok) return;
    try {
      await api(`/api/m365/suggestions/${btn.dataset.m365Ignore}/ignore`, { method: "POST" });
    } catch (err) {
      stackDialog.error(err.message);
    }
    renderItDoku(customerId);
  }

  // ?filter=<Schlüssel> der Adresse (Karte Dokumentation: „6 ohne MFA" öffnet genau diese Konten). Unbekanntes wird ignoriert.
  function presetFilter(customerId, key) {
    if (key && FILTERS.some((f) => f.key === key)) filterState.set(String(customerId), key);
  }
  // Die Adresse folgt dem Filter (Neuladen und Zurück zeigen dasselbe) — ohne Neuaufbau (replaceState).
  function syncFilterHash(key) {
    const [path, qs = ""] = window.location.hash.split("?");
    if (!path.endsWith("/it-doku")) return;
    const p = new URLSearchParams(qs);
    if (key && key !== "alle") p.set("filter", key); else p.delete("filter");
    const q = p.toString();
    history.replaceState(history.state, "", `${path}${q ? `?${q}` : ""}`);
  }

  function wire(el, customerId, redraw, data) {
    const syncBtn = el.querySelector("[data-m365-sync]");
    if (syncBtn) syncBtn.addEventListener("click", () => syncNow(syncBtn, customerId));
    const allBtn = el.querySelector("[data-m365-accept-all]");
    if (allBtn) allBtn.addEventListener("click", () => acceptAll(allBtn, customerId, data));
    el.querySelectorAll("[data-m365-accept]").forEach((b) => b.addEventListener("click", () => accept(b, customerId)));
    el.querySelectorAll("[data-m365-ignore]").forEach((b) => b.addEventListener("click", () => ignore(b, customerId)));
    el.querySelectorAll("[data-m365-filter]").forEach((b) =>
      b.addEventListener("click", () => {
        filterState.set(String(customerId), b.dataset.m365Filter);
        syncFilterHash(b.dataset.m365Filter);
        redraw();
      })
    );
  }

  // Gibt die rohen Daten zurück (auch ohne Tenant, `tenants: []`) — nur bei einem echten
  // Ladefehler null. Ob "kein Tenant" beim Aufrufer schweigt (Lizenzen) oder einen Hinweis zeigt
  // (Benutzer, s. u.), entscheidet mountUsers/mountLicenses selbst.
  async function loadFor(el, customerId) {
    if (!el) return null;
    el.innerHTML = "";
    try {
      return await api(`/api/customers/${customerId}/m365`);
    } catch (err) {
      // Beiwerk: ein Fehler hier darf die Liste darüber nicht mitnehmen.
      console.warn("M365-Abschnitt:", err.message);
      el.innerHTML = `<p class="muted small">Microsoft 365 konnte nicht geladen werden: ${esc(err.message)}</p>`;
      return null;
    }
  }

  async function mountUsers(el, customerId) {
    const data = await loadFor(el, customerId);
    if (!data) return;
    if (!data.tenants.length) {
      // Kein Tenant verbunden: dezenter Hinweis statt stummer Leere -- nur für Nutzer, die den
      // Abgleich überhaupt anstoßen dürften (Recht doku.m365), sonst wäre der Link ein Ziel ohne
      // Zweck (UX-Tiefe-Runde 2026-09-26).
      if (can("doku.m365")) {
        el.innerHTML = `<p class="muted small m365-hint">Microsoft 365 verbinden — <a href="#" data-link="app:settings">in den Einstellungen</a>.</p>`;
        if (window.stack) window.stack.apply(el);
      }
      return;
    }
    const draw = () => {
      el.innerHTML = `
        <section class="doku-subsection m365-section" aria-labelledby="m365-users-h">
          <h2 class="doku-subsection-title" id="m365-users-h">Microsoft 365 (synchronisiert)</h2>
          ${headHtml(data)}
          ${summaryHtml(data.summary, data.tenants[0])}
          ${suggestionsHtml(data, USER_KINDS)}
          ${usersTableHtml(data, customerId, filterState.get(String(customerId)) || "alle")}
          ${runsHtml(data)}
        </section>`;
      wire(el, customerId, draw, data);
    };
    draw();
  }

  async function mountLicenses(el, customerId) {
    const data = await loadFor(el, customerId);
    if (!data || !data.tenants.length) return;
    el.innerHTML = `
      <section class="doku-subsection m365-section" aria-labelledby="m365-lic-h">
        <h2 class="doku-subsection-title" id="m365-lic-h">Microsoft 365 (synchronisiert)</h2>
        ${headHtml(data)}
        ${suggestionsHtml(data, LICENSE_KINDS)}
        ${subsTableHtml(data, customerId)}
      </section>`;
    wire(el, customerId, () => mountLicenses(el, customerId), data);
  }

  window.dokuM365 = { mountUsers, mountLicenses, presetFilter };
})();
