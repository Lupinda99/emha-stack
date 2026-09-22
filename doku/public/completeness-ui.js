// Doku-Reifegrad (Spec §6.2) — Kachel auf dem Kunden-Dashboard, Kurzform in der Kundenliste.
//
// Eigene Datei: die Bewertung selbst steht serverseitig in `lib/completeness.js`, hier wird nur
// angezeigt, was `GET /api/customers/:id/completeness` zurückgibt. app.js hängt beides nur an
// seine Platzhalter.
//
// Benutzt aus app.js: api, escapeHtml, loadingTextHtml.

// Der Reifegrad ist eine Zahl mit einer Meinung dahinter — deshalb steht neben dem Prozentwert
// immer ein Wort (Hausregel: Status nie nur über die Farbe).
function completenessLevel(score) {
  if (score >= 85) return { word: "gut gepflegt", sign: "✓", cls: "status-ok" };
  if (score >= 60) return { word: "brauchbar", sign: "~", cls: "status-warn" };
  return { word: "lückenhaft", sign: "!", cls: "status-fail" };
}

// Bewusst ohne Zwischenspeicher: eine Anfrage je Kunde ist für eine Kundenliste dieser
// Größenordnung in Ordnung, und der Reifegrad ist genau die Zahl, die sich ändert, während man
// arbeitet — ein zwischengespeicherter Wert würde nach dem Nachtragen einer Lücke weiter „72 %"
// behaupten. Beide Einhängungen laden für sich nach und halten die Ansicht darüber nie auf.
function loadCompleteness(customerId) {
  return api(`/api/customers/${customerId}/completeness`);
}

// Kachel auf dem Kunden-Dashboard: Prozentwert, Einordnung in Worten und die aufklappbare Liste
// aller Prüfungen mit ✓/✗, Hinweis und Link auf den Reiter, an dem die Lücke geschlossen wird.
async function mountCompletenessCard(el, customerId) {
  if (!el) return;
  el.classList.add("dash-card", "reifegrad-card");
  el.innerHTML = `<header class="dash-card-head"><h2>Doku-Reifegrad</h2></header>${loadingTextHtml("Lädt Reifegrad...")}`;

  let data;
  try {
    data = await loadCompleteness(customerId);
  } catch (err) {
    el.innerHTML = `<header class="dash-card-head"><h2>Doku-Reifegrad</h2></header>
      <p class="muted">Konnte nicht ermittelt werden: ${escapeHtml(err.message)}</p>`;
    return;
  }

  const score = Number(data.score) || 0;
  const checks = Array.isArray(data.checks) ? data.checks : [];
  const done = checks.filter((c) => c.ok).length;
  const open = checks.filter((c) => !c.ok);
  const level = completenessLevel(score);

  el.innerHTML = `
    <header class="dash-card-head">
      <h2>Doku-Reifegrad ${score}&nbsp;%</h2>
      <span class="${level.cls}"><span aria-hidden="true">${escapeHtml(level.sign)}</span> ${escapeHtml(level.word)}</span>
    </header>
    <p class="muted reifegrad-sub">${done} von ${checks.length} Prüfungen erfüllt${
      open.length > 0 ? ` — ${open.length} ${open.length === 1 ? "Lücke" : "Lücken"}` : ""
    }.</p>
    <details class="reifegrad-details"${open.length > 0 ? " open" : ""}>
      <summary>Prüfungen anzeigen</summary>
      <ul class="reifegrad-list">
        ${checks
          .map((c) => {
            const href = c.tab ? `#/kunden/${encodeURIComponent(customerId)}/it-doku?tab=${encodeURIComponent(c.tab)}` : "";
            const label = escapeHtml(c.label || c.key || "");
            return `<li class="reifegrad-item ${c.ok ? "is-ok" : "is-open"}">
              <span class="reifegrad-mark ${c.ok ? "status-ok" : "status-fail"}" aria-hidden="true">${c.ok ? "✓" : "✗"}</span>
              <span class="sr-only">${c.ok ? "erfüllt" : "offen"}:</span>
              <span class="reifegrad-text">
                ${href ? `<a href="${href}">${label}</a>` : label}
                ${!c.ok && c.hint ? `<span class="reifegrad-hint muted">${escapeHtml(c.hint)}</span>` : ""}
              </span>
            </li>`;
          })
          .join("")}
      </ul>
    </details>`;
}

// Kurzform in der Kundenliste. Bewusst nicht Teil des Listenaufbaus: die Liste steht sofort, die
// Zahlen tropfen nach — genau wie die Risiken daneben.
async function mountCompletenessBadge(el, customerId) {
  if (!el) return;
  el.textContent = "";
  let data;
  try {
    data = await loadCompleteness(customerId);
  } catch {
    el.innerHTML = `<span class="muted">– Reifegrad nicht abrufbar</span>`;
    return;
  }
  const score = Number(data.score) || 0;
  const level = completenessLevel(score);
  el.innerHTML = `<span class="${level.cls}" title="Doku-Reifegrad: ${escapeHtml(level.word)}"><span aria-hidden="true">${escapeHtml(
    level.sign
  )}</span> Doku ${score}&nbsp;%</span>`;
}
