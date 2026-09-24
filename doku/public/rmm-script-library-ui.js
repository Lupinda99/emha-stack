// Skript-Vorlagenbibliothek — "Bibliothek" innerhalb von RMM → Skripte (Ausbau-Playbook
// 2026-09-24, Paket M). Fertige, geprüfte PowerShell-Bausteine zum Übernehmen; aus der Bibliothek
// heraus lässt sich nichts ausführen — erst nach "Als eigenes Skript übernehmen" (die vorhandene
// Anlage-/Freigabelogik in scripts-routes.js/scripts.js) entsteht ein normales rmm_scripts-Objekt.
//
// Geladen NACH app.js, documents-ui.js (docDiffRowHtml/DokuDiff für den Versionsvergleich) und
// rmm-automation-ui.js (api, escapeHtml, can, loadingHtml, rmmStatusBadge, fmtTime kommen von dort
// bzw. aus app.js).
"use strict";

function libCategoryOptions(items) {
  const cats = [...new Set(items.map((e) => e.category))].sort();
  return `<option value="">alle Kategorien</option>${cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}`;
}

function libMetaLine(entry) {
  return `<p class="muted" style="margin:0; font-size:var(--fs-sm);">
    <strong>Benötigte Rechte:</strong> ${escapeHtml(entry.requiredRights)} ·
    <strong>Laufzeit:</strong> ${escapeHtml(entry.estimatedRuntime)} ·
    <strong>Mindestens:</strong> ${escapeHtml(entry.minWindowsVersion)}</p>`;
}

// dispatch aus app.js: renderScriptLibrary(id, sub) — id=null: Liste; sub="uebernehmen": Formular;
// sonst: Detailseite.
async function renderScriptLibrary(id, sub) {
  const view = document.getElementById("view");
  view.innerHTML = loadingHtml("Lädt Bibliothek …");
  if (id && sub === "uebernehmen") return renderScriptLibraryAdoptForm(view, id);
  if (id) return renderScriptLibraryDetail(view, id);
  return renderScriptLibraryList(view);
}

async function renderScriptLibraryList(view) {
  const data = await api("/api/rmm/script-library");
  const items = data.items;
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/skripte">Skripte</a></div><h1>Bibliothek</h1></div>
    </div>
    <section class="card stack">
      <p style="margin:0;">Fertige, geprüfte PowerShell-Bausteine aus dem Alltag eines Systemhauses. Direkt ausführen geht von hier
        nicht — erst „Als eigenes Skript übernehmen" legt ein eigenes, veröffentlichtes Skript an (dieselbe Prüfung und Versionierung
        wie bei jedem selbst geschriebenen Skript).</p>
      <div class="field-row">
        <div class="field"><label for="lib-q">Suche</label><input id="lib-q" type="search" placeholder="Name oder Beschreibung …"></div>
        <div class="field"><label for="lib-cat">Kategorie</label><select id="lib-cat">${libCategoryOptions(items)}</select></div>
      </div>
    </section>
    <div id="lib-list"></div>`;

  const listEl = view.querySelector("#lib-list");
  function draw() {
    const q = view.querySelector("#lib-q").value.trim().toLowerCase();
    const cat = view.querySelector("#lib-cat").value;
    const filtered = items.filter((e) =>
      (!cat || e.category === cat) &&
      (!q || e.name.toLowerCase().includes(q) || e.description.toLowerCase().includes(q))
    );
    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="empty-state" style="margin-top:var(--space-4);"><h2>Nichts gefunden</h2><p>Andere Suche oder Kategorie versuchen.</p></div>`;
      return;
    }
    const byCat = new Map();
    for (const e of filtered) {
      if (!byCat.has(e.category)) byCat.set(e.category, []);
      byCat.get(e.category).push(e);
    }
    listEl.innerHTML = [...byCat].map(([cat2, entries]) => `
      <section class="card" style="margin-top:var(--space-4);">
        <h2 style="margin-top:0;">${escapeHtml(cat2)}</h2>
        <table class="data-table is-compact is-cards">
          <caption class="sr-only">${escapeHtml(cat2)}</caption>
          <thead><tr><th scope="col">Baustein</th><th scope="col">Ändert System</th><th scope="col">Übernommen</th></tr></thead>
          <tbody>${entries.map((e) => {
            const outdatedCount = e.adopted.filter((a) => a.outdated && !a.archived).length;
            const status = e.adopted.length === 0
              ? '<span class="muted">noch nicht</span>'
              : outdatedCount > 0
                ? rmmStatusBadge("warn", `${e.adopted.length}x, ${outdatedCount}x veraltet`)
                : rmmStatusBadge("ok", `${e.adopted.length}x, aktuell`);
            return `<tr>
              <th scope="row" data-label="Baustein"><a class="row-link" href="#/rmm/skripte/bibliothek/${encodeURIComponent(e.id)}">${escapeHtml(e.name)}</a>
                <div class="muted" style="font-size:var(--fs-xs); font-weight:normal;">${escapeHtml(e.description.slice(0, 140))}</div></th>
              <td data-label="Ändert System">${e.changesSystem ? rmmStatusBadge("warn", "ja") : rmmStatusBadge("ok", "nein")}</td>
              <td data-label="Übernommen">${status}</td>
            </tr>`;
          }).join("")}</tbody>
        </table>
      </section>`).join("");
  }
  view.querySelector("#lib-q").addEventListener("input", draw);
  view.querySelector("#lib-cat").addEventListener("change", draw);
  draw();
}

async function renderScriptLibraryDetail(view, id) {
  let entry;
  try {
    entry = await api(`/api/rmm/script-library/${encodeURIComponent(id)}`);
  } catch (err) {
    view.innerHTML = rmmErrorHtml(err.message || "Bibliothekseintrag nicht gefunden.", false) + `<p><a class="btn btn-ghost" href="#/rmm/skripte/bibliothek">Zur Bibliothek</a></p>`;
    return;
  }
  const mayAdopt = can("rmm.scripts.edit");
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/skripte">Skripte</a> / <a href="#/rmm/skripte/bibliothek">Bibliothek</a></div>
        <h1>${escapeHtml(entry.name)}</h1></div>
      ${mayAdopt ? `<div class="cluster"><a class="btn btn-primary" href="#/rmm/skripte/bibliothek/${encodeURIComponent(id)}/uebernehmen">Als eigenes Skript übernehmen</a></div>` : ""}
    </div>
    <section class="card stack">
      <div class="cluster">${rmmStatusBadge("info", entry.category)} ${rmmStatusBadge("info", entry.language === "cmd" ? "CMD" : "PowerShell")}
        ${entry.changesSystem ? rmmStatusBadge("warn", "ändert das System") : rmmStatusBadge("ok", "verändert nichts")}
        ${rmmStatusBadge("info", `Bibliotheksversion ${entry.version}`)}</div>
      <p style="margin:0;">${escapeHtml(entry.description)}</p>
      ${libMetaLine(entry)}
      ${(entry.parameters || []).length
        ? `<p style="font-size:var(--fs-sm); margin:0;"><strong>Parameter:</strong> ${entry.parameters.map((p) =>
            `${escapeHtml(p.label || p.name)} (${escapeHtml(p.type)}${p.required ? ", Pflicht" : ""}${p.default !== undefined ? `, Vorgabe ${escapeHtml(String(p.default))}` : ""})`
          ).join(", ")}</p>`
        : `<p class="muted" style="margin:0;">Keine Parameter.</p>`}
    </section>
    <section class="card" style="margin-top:var(--space-4);">
      <h2 style="margin-top:0;">Code</h2>
      ${entry.bodyVisible
        ? `<pre class="run-output is-command">${escapeHtml(entry.body)}</pre>`
        : `<p class="muted">Den Code sieht nur, wer Skripte ausführen oder bearbeiten darf.</p>`}
    </section>
    ${entry.adopted.length ? `<section class="card" style="margin-top:var(--space-4);">
      <h2 style="margin-top:0;">Bereits übernommen</h2>
      <table class="data-table is-compact is-cards">
        <caption class="sr-only">Aus diesem Bibliothekseintrag übernommene Skripte</caption>
        <thead><tr><th scope="col">Skript</th><th scope="col">Gilt für</th><th scope="col">Fassung</th><th scope="col"></th></tr></thead>
        <tbody>${entry.adopted.map((a) => `<tr data-adopted="${a.scriptId}">
          <th scope="row" data-label="Skript"><a class="row-link" href="#/rmm/skripte/${a.scriptId}">${escapeHtml(a.name)}</a>${a.archived ? " " + rmmStatusBadge("warn", "archiviert") : ""}</th>
          <td data-label="Gilt für">${a.customerName ? escapeHtml(a.customerName) : '<span class="muted">alle Kunden</span>'}</td>
          <td data-label="Fassung">${a.outdated ? rmmStatusBadge("warn", `Bibliothek@${a.libraryVersion} — veraltet`) : rmmStatusBadge("ok", "aktuell")}</td>
          <td data-label="">${a.outdated && mayAdopt && entry.bodyVisible ? `<button type="button" class="btn btn-ghost btn-sm" data-diff="${a.scriptId}">Unterschied ansehen</button>` : ""}</td>
        </tr>
        <tr data-diff-row="${a.scriptId}" hidden><td colspan="4"><div class="stack" data-diff-out></div></td></tr>`).join("")}</tbody>
      </table>
    </section>` : ""}`;

  view.querySelectorAll("[data-diff]").forEach((btn) => {
    btn.addEventListener("click", () => toggleLibraryDiff(view, entry, Number(btn.dataset.diff)));
  });
}

// Zeigt/versteckt einen Zeilenvergleich zwischen der übernommenen Fassung eines Skripts und der
// aktuellen Bibliotheksfassung — derselbe Zeilen-Diff (DokuDiff, docDiffRowHtml), den die
// Dokumenten-Versionshistorie schon benutzt (documents-ui.js), kein zweites Diff-Bauteil.
async function toggleLibraryDiff(view, entry, scriptId) {
  const row = view.querySelector(`tr[data-diff-row="${scriptId}"]`);
  if (!row) return;
  if (!row.hidden) { row.hidden = true; return; }
  const out = row.querySelector("[data-diff-out]");
  out.innerHTML = loadingTextHtml("Vergleicht …");
  row.hidden = false;
  try {
    const script = await api(`/api/rmm/scripts/${scriptId}`);
    const oldBody = script.versions?.[0]?.body || "";
    const result = window.DokuDiff.diffLines(oldBody, entry.body);
    if (result.tooLarge) {
      out.innerHTML = `<p class="muted">Für einen zeilenweisen Vergleich zu groß.</p>`;
    } else {
      const rows = window.DokuDiff.collapse(result.rows, 2);
      out.innerHTML = `
        <p class="muted" style="font-size:var(--fs-sm); margin:0;">${escapeHtml(window.DokuDiff.summarize(result.stats))}</p>
        <div class="doc-diff" role="table" aria-label="Unterschiede zur Bibliotheksfassung">${rows.map(docDiffRowHtml).join("")}</div>
        <div class="cluster"><button type="button" class="btn btn-primary btn-sm" data-adopt-version="${scriptId}">Als neue Version übernehmen</button></div>`;
      out.querySelector("[data-adopt-version]").addEventListener("click", async (e) => {
        if (!await stackDialog.confirm(`Die neue Bibliotheksfassung (Version ${entry.version}) als neue Version von „${escapeHtml(script.name)}" veröffentlichen?`, { confirmLabel: "Übernehmen" })) return;
        const button = e.currentTarget;
        button.disabled = true;
        try {
          const res = await api(`/api/rmm/script-library/${encodeURIComponent(entry.id)}/adopt`, {
            method: "POST", body: JSON.stringify({ targetScriptId: scriptId }),
          });
          stackDialog.notice(`Version ${res.version.version} veröffentlicht.`);
          window.location.hash = `#/rmm/skripte/${scriptId}`;
        } catch (err) {
          stackDialog.error(err.message);
          button.disabled = false;
        }
      });
    }
  } catch (err) {
    out.innerHTML = `<p class="field-error">${escapeHtml(err.message)}</p>`;
  }
}

async function renderScriptLibraryAdoptForm(view, id) {
  let entry;
  try {
    entry = await api(`/api/rmm/script-library/${encodeURIComponent(id)}`);
  } catch (err) {
    view.innerHTML = rmmErrorHtml(err.message || "Bibliothekseintrag nicht gefunden.", false) + `<p><a class="btn btn-ghost" href="#/rmm/skripte/bibliothek">Zur Bibliothek</a></p>`;
    return;
  }
  const customers = await api("/api/customers").then((r) => r.customers).catch(() => []);
  view.innerHTML = `
    <div class="view-header">
      <div><div class="crumb"><a href="#/rmm">RMM</a> / <a href="#/rmm/skripte">Skripte</a> / <a href="#/rmm/skripte/bibliothek">Bibliothek</a> /
        <a href="#/rmm/skripte/bibliothek/${encodeURIComponent(id)}">${escapeHtml(entry.name)}</a></div>
        <h1>Als eigenes Skript übernehmen</h1></div>
    </div>
    <form id="lib-adopt-form" class="stack card">
      <div class="field-row">
        <div class="field"><label for="la-name">Name *</label><input id="la-name" required maxlength="120" value="${escapeHtml(entry.name)}"></div>
        <div class="field"><label for="la-cust">Gilt für</label><select id="la-cust"><option value="">alle Kunden</option>${customers.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></div>
      </div>
      <div class="field"><label for="la-cat">Kategorie</label><input id="la-cat" maxlength="60" value="${escapeHtml(entry.category)}"></div>
      <div class="field"><label for="la-desc">Beschreibung</label><textarea id="la-desc" rows="3" maxlength="2000">${escapeHtml(entry.description)}</textarea></div>
      <p class="muted" style="margin:0;">Code, Parameter und Zeitlimit kommen unverändert aus der Bibliothek (Version ${entry.version}).
        Nach dem Anlegen lässt sich wie bei jedem eigenen Skript eine neue Version veröffentlichen.</p>
      <p class="field-error" id="la-error" role="alert" hidden></p>
      <div class="cluster"><button type="submit" class="btn btn-primary">Übernehmen</button>
        <a class="btn btn-ghost" href="#/rmm/skripte/bibliothek/${encodeURIComponent(id)}">Abbrechen</a></div>
    </form>`;
  view.querySelector("#lib-adopt-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = view.querySelector("#la-error");
    err.hidden = true;
    const custVal = view.querySelector("#la-cust").value;
    const body = {
      name: view.querySelector("#la-name").value.trim(),
      customerId: custVal ? Number(custVal) : null,
      category: view.querySelector("#la-cat").value.trim(),
      description: view.querySelector("#la-desc").value,
    };
    try {
      const res = await api(`/api/rmm/script-library/${encodeURIComponent(id)}/adopt`, { method: "POST", body: JSON.stringify(body) });
      stackDialog.notice("Skript übernommen.");
      window.location.hash = `#/rmm/skripte/${res.id}`;
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
    }
  });
}
