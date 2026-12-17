// Reiter „System“ (Paket secret-hygiene, 2026-10-01): Rotationsstand der Geheimnisse des Stacks aus dem
// Rotationsprotokoll. Server: routes/system.js, Modell lib/secret-rotation.js. Geladen von app.js wie
// chat.js; stellt window.settingsSystem.render(container, ctx) bereit. Werte sind hier nie sichtbar —
// nur Namen, Daten und Zustand. Die Bausteine (rowsHtml, summaryHtml …) sind reine Funktionen und
// laufen in den Tests ohne Browser.
(function () {
  "use strict";

  // Vorgabe „Braucht Aufmerksamkeit“ (fällig oder nicht protokolliert): von rund 90 Zeilen bleiben die, um
  // die sich jemand kümmern muss; „Alle“ zeigt wie bisher alles (W1-S, Audit 2026-11-13).
  // Die Auswahl nennt, was sie zeigt, und die Zahl dahinter: „Fällig oder nicht protokolliert (8)“ steht neben der
  // Zusammenfassung „nichts fällig · 8 nicht protokolliert“ ohne Widerspruch (W3 RA-11).
  const FILTERS = [
    ["aufmerksamkeit", "Fällig oder nicht protokolliert"],
    ["", "Alle"],
    ["faellig", "Fällig"],
    ["offen", "Nicht protokolliert"],
  ];
  function filterLabel(rows, [value, label]) {
    return label + " (" + filterRows(rows, value).length + ")";
  }

  // Zustand als Wort mit Zeichen (nie nur Farbe). „ok ist leise“: aktuell und „nur bei Verdacht“ sind gedämpfter Text,
  // Pillen nur für das, was Aufmerksamkeit braucht.
  function stateBadge(row) {
    if (row.state === "faellig") return '<span class="badge st-warn">! fällig</span>';
    if (row.state === "ok") return '<span class="st-text st-ok is-quiet">✓ aktuell</span>';
    if (row.state === "ohne-intervall") return '<span class="st-text st-none">– nur bei Verdacht</span>';
    return '<span class="badge">– nicht protokolliert</span>';
  }

  function day(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    return m ? m[3] + "." + m[2] + "." + m[1] : "—";
  }
  const days = (n) => (n === 1 ? "1 Tag" : n + " Tage");

  function rowsHtml(rows, esc) {
    return rows
      .map((r) =>
        "<tr>" +
        '<th scope="row"><code>' + esc(r.name) + "</code></th>" +
        '<td class="sys-zweck">' + esc(r.zweck) + "</td>" +
        '<td class="nowrap">' + (r.last ? day(r.last) + (r.kind === "erfasst" ? ' <span class="muted small">(erfasst)</span>' : "") : "—") + "</td>" +
        '<td class="nowrap">' + (r.ageDays == null ? "—" : days(r.ageDays)) + "</td>" +
        '<td class="nowrap">' + (r.intervallTage ? days(r.intervallTage) : "bei Verdacht") + (r.state === "faellig" ? '<div class="muted small">fällig seit ' + day(r.dueAt) + "</div>" : "") + "</td>" +
        "<td>" + stateBadge(r) + "</td>" +
        "</tr>")
      .join("");
  }

  function summaryHtml(s) {
    const parts = [];
    parts.push(s.faellig ? '<strong>! ' + s.faellig + " fällig</strong>" : '<span class="st-text st-ok is-quiet">✓ nichts fällig</span>');
    if (s.offen) parts.push("– " + s.offen + " nicht protokolliert");
    parts.push("✓ " + s.ok + " aktuell");
    if (s.ohneIntervall) parts.push("– " + s.ohneIntervall + " nur bei Verdacht");
    return '<p class="small" id="sys-rot-summary">' + parts.join(" · ") + "</p>";
  }

  function noticeHtml(data, esc) {
    if (data.error) return '<p class="callout callout-warn">! ' + esc(data.error) + "</p>";
    if (data.missing) {
      return '<p class="callout">Noch kein Rotationsprotokoll. Auf dem Server einmal <code>scripts/secrets/rotation-log.sh --init</code> aufrufen — danach zählt das Alter jedes gesetzten Schlüssels ab heute.</p>';
    }
    return "";
  }

  function tableHtml(rows, esc, filter) {
    if (!rows.length) return '<div class="empty-state"><p>' + (filter === "aufmerksamkeit" ? "✓ Nichts ist fällig oder unprotokolliert. Mit „Alle“ siehst du jeden Schlüssel." : "Keine Schlüssel in dieser Auswahl.") + "</p></div>";
    return (
      '<div class="table-wrap"><table class="data-table"><thead><tr>' +
      '<th scope="col">Schlüssel</th><th scope="col">Zweck</th><th scope="col">Letzte Rotation</th><th scope="col">Alter</th><th scope="col">Intervall</th><th scope="col">Zustand</th>' +
      "</tr></thead><tbody>" + rowsHtml(rows, esc) + "</tbody></table></div>"
    );
  }

  function filterRows(rows, filter) {
    if (filter === "aufmerksamkeit") return rows.filter((r) => r.state === "faellig" || r.state === "offen");
    return filter ? rows.filter((r) => r.state === filter) : rows;
  }

  async function render(container, ctx) {
    const { api, escapeHtml: esc } = ctx;
    const data = await api("/api/system/secret-rotation");
    if (!data.enabled) {
      container.innerHTML = '<div class="empty-state"><p>Das Rotationsprotokoll ist in diesem Stack nicht eingebunden (SECRETS_ROTATION_LOG).</p></div>';
      return;
    }
    let filter = "aufmerksamkeit";
    container.innerHTML =
      '<div class="stack">' +
      '<p class="muted small">Aus dem Rotationsprotokoll auf dem Server, nie aus der Konfiguration selbst; Werte sind hier nie sichtbar. Rotiert wird auf dem Server mit den mitgelieferten Rotationsskripten (Anleitung im <a href="' + window.stack.url("know") + '/handbuch/betrieb">Handbuch</a>); sie tragen jede Rotation selbst ein.</p>' +
      noticeHtml(data, esc) +
      '<section class="card stack" aria-label="Rotationsstand der Schlüssel">' +
      summaryHtml(data.summary) +
      '<div class="toolbar"><label for="sys-rot-filter" class="sr-only">Auswahl</label><select id="sys-rot-filter">' +
      FILTERS.map((f) => '<option value="' + f[0] + '"' + (f[0] === filter ? " selected" : "") + ">" + filterLabel(data.rows, f) + "</option>").join("") +
      "</select></div>" +
      '<div id="sys-rot-table">' + tableHtml(filterRows(data.rows, filter), esc, filter) + "</div>" +
      "</section></div>";
    const tableEl = container.querySelector("#sys-rot-table");
    container.querySelector("#sys-rot-filter").addEventListener("change", (ev) => {
      filter = ev.target.value;
      tableEl.innerHTML = tableHtml(filterRows(data.rows, filter), esc, filter);
    });
  }

  window.settingsSystem = { render, rowsHtml, summaryHtml, noticeHtml, tableHtml, filterRows, stateBadge, filterLabel, FILTERS };
})();
