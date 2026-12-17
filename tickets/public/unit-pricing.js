// Pauschalen je Gerät/Benutzer (Welle 3): Abschnitt im Vertragsdialog, Zählung am Vertrag,
// Zuordnung Gerätetyp → Klasse (Abrechnung). Server: lib/unit-pricing.js. Globale Hilfen (api,
// openDialog, field, escapeHtml, fmtDay, fmtDate, fmtEuroCents, parseEuroToCents,
// centsToEuroInput, can, flash, stackDialog, wireDialogForm) kommen aus app.js/materials.js.
/* eslint-disable no-unused-vars */

const UNIT_CLASSES = [
  ["server", "Server"],
  ["arbeitsplatz", "Arbeitsplatz"],
  ["netzwerk", "Netzwerkgerät"],
  ["sonstige", "Sonstiges Gerät"],
  ["benutzer", "Benutzer"],
];
const UNIT_CLASS_LABELS = Object.fromEntries(UNIT_CLASSES);
const UNIT_COUNT_DAYS = [["monatsletzter", "Monatsletzter"], ["monatserster", "Monatserster"], ["tag-15", "15. des Monats"]];
const UNIT_BASES = [["agenten_doku", "RMM-Agenten und dokumentierte Geräte ohne Agent"], ["agenten", "nur aktive, freigegebene RMM-Agenten"]];
const UNIT_USER_SOURCES = [["doku", "Benutzer in der IT-Doku"], ["m365", "M365 lizenzierte Benutzer"], ["manuell", "feste Zahl (manuell)"]];

function unitOptionsHtml(list, selected) {
  return list.map(([v, l]) => `<option value="${v}" ${v === selected ? "selected" : ""}>${escapeHtml(l)}</option>`).join("");
}

// Staffel als Text: „ab 10: 45,00; ab 25: 40,00".
function unitTiersText(tiers) {
  return (tiers || []).map((t) => `ab ${t.from}: ${centsToEuroInput(t.priceCents)}`).join("; ");
}
function parseUnitTiers(text) {
  const s = String(text || "").trim();
  if (!s) return { value: [] };
  const out = [];
  for (const part of s.split(";").map((p) => p.trim()).filter(Boolean)) {
    const m = /^ab\s*(\d+)\s*[:=]\s*(.+)$/i.exec(part);
    if (!m) return { error: `„${part}“ — Form: ab 10: 45,00` };
    const price = parseEuroToCents(m[2]);
    if (price.error || price.value == null) return { error: `„${part}“: ${price.error || "Preis fehlt"}` };
    out.push({ from: Number(m[1]), priceCents: price.value });
  }
  return { value: out };
}

function unitPricingFieldsetHtml(c) {
  const up = c.unitPricing || {};
  const lines = up.lines || {};
  const rows = UNIT_CLASSES.map(([cls, label]) => {
    const l = lines[cls] || {};
    const unit = cls === "benutzer" ? "Benutzer" : label;
    return `<div class="field-row">
      ${field(`<label for="co-up-${cls}-price">${escapeHtml(unit)}: Preis je Monat (€)</label>`, `<input id="co-up-${cls}-price" inputmode="decimal" value="${centsToEuroInput(l.priceCents)}" aria-describedby="co-up-${cls}-price-hint">`, `<span class="hint" id="co-up-${cls}-price-hint">Leer lassen: keine Pauschale.</span>`)}
      ${field(`<label for="co-up-${cls}-min">Mindestmenge</label>`, `<input id="co-up-${cls}-min" type="number" min="0" step="1" value="${l.minQty || ""}" placeholder="0">`)}
      ${field(`<label for="co-up-${cls}-tiers">Staffel</label>`, `<input id="co-up-${cls}-tiers" value="${escapeHtml(unitTiersText(l.tiers))}" placeholder="z. B. ab 10: 45,00">`)}
      ${field(`<label for="co-up-${cls}-art">Artikel</label>`, `<input id="co-up-${cls}-art" maxlength="60" value="${escapeHtml(l.article || "")}" placeholder="wie Vertrag">`)}
    </div>`;
  }).join("");
  return `<fieldset class="field-group"><legend>Pauschalen je Gerät/Benutzer (je Monat, netto)</legend>
    <p class="hint">Gezählt wird zum Stichtag aus ${appLabel("doku")}. Vor dem Stichtag ist die Zählung vorläufig, festgeschrieben wird erst danach. Staffel: der Preis der höchsten erreichten Stufe gilt für alle Einheiten. Welche Gerätetypen als Server, Arbeitsplatz oder Netzwerkgerät zählen, stellst du unter Abrechnung → Geräteklassen ein.</p>
    <div class="field-row">
      ${field(`<label for="co-up-day">Stichtag der Zählung</label>`, `<select id="co-up-day">${unitOptionsHtml(UNIT_COUNT_DAYS, up.countDay || "monatsletzter")}</select>`)}
      ${field(`<label for="co-up-basis">Zählbasis Geräte</label>`, `<select id="co-up-basis">${unitOptionsHtml(UNIT_BASES, up.basis || "agenten_doku")}</select>`)}
    </div>
    <div class="field-row">
      ${field(`<label for="co-up-usrc">Benutzerzahl aus</label>`, `<select id="co-up-usrc">${unitOptionsHtml(UNIT_USER_SOURCES, up.userSource || "doku")}</select>`)}
      ${field(`<label for="co-up-manual">Benutzerzahl (manuell)</label>`, `<input id="co-up-manual" type="number" min="0" step="1" value="${up.manualUsers ?? ""}" placeholder="nur bei „feste Zahl“">`)}
    </div>
    ${rows}
  </fieldset>`;
}

// Liest den Abschnitt: { value } (null = keine Pauschalen je Gerät/Benutzer) oder { error, focus }.
function readUnitPricing(overlay, final = true) {
  const q = (id) => overlay.querySelector(`#${id}`);
  const lines = {};
  for (const [cls, label] of UNIT_CLASSES) {
    const price = parseEuroToCents(q(`co-up-${cls}-price`).value);
    if (price.error) return { error: `${label}: ${price.error}`, focus: `#co-up-${cls}-price` };
    const tiers = parseUnitTiers(q(`co-up-${cls}-tiers`).value);
    if (tiers.error) return { error: `${label}, Staffel: ${tiers.error}`, focus: `#co-up-${cls}-tiers` };
    if (price.value == null) {
      if (tiers.value.length && final) return { error: `${label}: Staffel ohne Grundpreis`, focus: `#co-up-${cls}-price` };
      continue;
    }
    const min = q(`co-up-${cls}-min`).value;
    lines[cls] = { priceCents: price.value, minQty: min === "" ? 0 : Number(min), tiers: tiers.value, article: q(`co-up-${cls}-art`).value };
  }
  if (!Object.keys(lines).length) return { value: null };
  const manual = q("co-up-manual").value;
  return {
    value: {
      countDay: q("co-up-day").value, basis: q("co-up-basis").value, userSource: q("co-up-usrc").value,
      manualUsers: manual === "" ? null : Number(manual), lines,
    },
  };
}

// Kurzinfo in der Vertragsliste: aktuelle Zählung und voraussichtlicher Monatsbetrag.
function unitOverviewHintHtml(c) {
  const ov = c.unitOverview;
  if (!ov) return "";
  const parts = ov.lines.filter((l) => l.counted != null).map((l) => `${l.counted} ${l.cls === "benutzer" ? "Benutzer" : l.label}`);
  const state = !ov.count && ov.lines.some((l) => l.cls !== "benutzer" || ov.userSource !== "manuell")
    ? "noch keine Zählung"
    : ov.count && ov.count.provisional ? `vorläufig, Stichtag ${fmtDay(ov.count.countDay)}`
      : ov.count && ov.count.lateOn ? `Stichtag ${fmtDay(ov.count.countDay)}, nachträglich gezählt am ${fmtDay(ov.count.lateOn)}`
        : ov.count ? `Stichtag ${fmtDay(ov.count.countDay)}` : "";
  const amount = ov.netCents != null && can("preise.sehen") ? ` · ≈ ${fmtEuroCents(ov.netCents)}/Monat` : "";
  return `<br><span class="muted text-xs">Pauschalen je Gerät/Benutzer: ${escapeHtml(parts.join(" · ") || "—")}${escapeHtml(amount)}${state ? ` (${escapeHtml(state)})` : ""}</span>
    <br><button type="button" class="btn btn-ghost btn-sm" data-unit-count="${c.id}">Zählung ansehen</button>`;
}

function unitCountHtml(d) {
  const withPrices = can("preise.sehen");
  const c = d.count;
  const head = c
    ? `<p>${c.provisional ? '<span class="badge st-warn">! vorläufig</span>' : '<span class="badge st-ok">✓ Stichtag erreicht</span>'}${c.demo ? ' <span class="badge">– Demo-Daten</span>' : ""}${c.billingRunId ? ' <span class="badge st-ok">✓ festgeschrieben</span>' : ""}${c.lateOn ? ` <span class="badge st-warn">! nachträglich am ${fmtDay(c.lateOn)}</span>` : ""}
        Monat ${escapeHtml(c.periodStart.slice(5, 7))}/${escapeHtml(c.periodStart.slice(0, 4))}, Stichtag ${fmtDay(c.countDay)}, gezählt ${escapeHtml(fmtDate(c.takenAt))}${c.takenBy ? ` von ${escapeHtml(c.takenBy)}` : ""}${c.source === "uebernommen" ? " (aus stornierter Abrechnung übernommen)" : ""}.</p>`
    : `<p class="callout callout-warn" role="status">! Noch keine Zählung. „Jetzt zählen“ holt den Stand aus ${appLabel("doku")}.</p>`;
  const lines = `<div class="table-wrap"><table class="data-table"><caption class="sr-only">Zählung je Klasse</caption>
    <thead><tr><th scope="col">Klasse</th><th scope="col" class="num">Gezählt</th><th scope="col" class="num">Berechnet</th>${withPrices ? '<th scope="col" class="num">Einzelpreis</th><th scope="col" class="num">Betrag</th>' : ""}</tr></thead>
    <tbody>${d.lines.map((l) => `<tr><td>${escapeHtml(l.label)}</td><td class="num">${l.counted == null ? "—" : l.counted}</td><td class="num">${l.qty == null ? "—" : l.qty}${l.minApplied ? ' <span class="muted text-xs">(Mindestmenge)</span>' : ""}</td>${withPrices ? `<td class="num">${l.unitPriceCents == null ? "—" : escapeHtml(fmtEuroCents(l.unitPriceCents))}</td><td class="num">${l.amountCents == null ? "—" : escapeHtml(fmtEuroCents(l.amountCents))}</td>` : ""}</tr>`).join("")}</tbody>
    </table></div>
    ${withPrices ? `<p><strong>Voraussichtlich je Monat: ${d.netCents == null ? "offen" : escapeHtml(fmtEuroCents(d.netCents))}</strong> netto</p>` : ""}`;
  const list = d.list && d.list.length
    ? `<h3>Zählliste (${d.list.length})</h3><div class="table-wrap"><table class="data-table"><caption class="sr-only">Gezählte Geräte</caption>
        <thead><tr><th scope="col">Gerät</th><th scope="col">Klasse</th><th scope="col">Quelle</th><th scope="col">Typ</th></tr></thead>
        <tbody>${d.list.map((x) => `<tr><td>${escapeHtml(x.name)}</td><td>${escapeHtml(UNIT_CLASS_LABELS[x.cls] || x.cls)}</td><td>${x.source === "agent" ? "RMM-Agent" : "Dokumentation"}</td><td class="muted">${escapeHtml(x.kind || "")}</td></tr>`).join("")}</tbody></table></div>`
    : "";
  return `${head}${lines}${list}`;
}

async function openUnitCountDialog(contractId, after) {
  let d;
  try {
    d = await api(`/api/contracts/${contractId}/unit-count`);
  } catch (err) { stackDialog.error(err.message); return; }
  const overlay = openDialog(`
    <h2>Zählung: ${escapeHtml(d.contractName)}</h2>
    <div id="uc-body">${unitCountHtml(d)}</div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Schließen</button>${can("vertraege.verwalten") ? '<button type="button" class="btn btn-secondary" id="uc-recount">Jetzt zählen</button>' : ""}</div>`);
  // Tabellen-Dialog: breit wie die übrigen Formular-/Tabellen-Dialoge (tokens.css .dialog-card.is-form), damit die Zählliste nicht umbricht.
  overlay.querySelector(".dialog-card").classList.add("is-form");
  overlay.querySelector("#dlg-cancel").addEventListener("click", () => overlay.remove());
  overlay.querySelector("#uc-recount")?.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      const fresh = await api(`/api/contracts/${contractId}/unit-count`, { method: "POST", body: {} });
      overlay.querySelector("#uc-body").innerHTML = unitCountHtml(fresh);
      flash("Neu gezählt.");
      if (after) after();
    } catch (err) {
      stackDialog.error(err.message);
    } finally {
      btn.disabled = false;
    }
  });
}

// Zuordnung Gerätetyp → Klasse (Abrechnung → Geräteklassen). Begriffe kommagetrennt; geprüft wird
// Server, dann Netzwerk, dann Arbeitsplatz; ohne Treffer „Sonstiges Gerät" (Agenten: Arbeitsplatz).
async function openUnitClassesDialog() {
  let d;
  try {
    d = await api("/api/billing/unit-classes");
  } catch (err) { stackDialog.error(err.message); return; }
  const rows = [["server", "Server"], ["netzwerk", "Netzwerkgerät"], ["arbeitsplatz", "Arbeitsplatz"]];
  const overlay = openDialog(`
    <h2>Geräteklassen</h2>
    <form id="uc-classes-form" class="stack" novalidate>
      <p class="muted">Welche Gerätetypen zählen für die Pauschalen je Gerät als Server, Netzwerkgerät oder Arbeitsplatz? Verglichen wird ein Teilwort mit Rolle, Gerätetyp und Betriebssystem aus ${appLabel("doku")}, ohne Groß-/Kleinschreibung. Reihenfolge: Server, Netzwerkgerät, Arbeitsplatz. Ohne Treffer zählt ein dokumentiertes Gerät als „Sonstiges Gerät“, ein RMM-Agent als Arbeitsplatz. Gilt ab der nächsten Zählung; schon genommene Zählungen bleiben.</p>
      ${rows.map(([cls, label]) => field(`<label for="uc-${cls}">${escapeHtml(label)}</label>`, `<textarea id="uc-${cls}" rows="2">${escapeHtml((d.terms[cls] || []).join(", "))}</textarea>`, `<span class="hint">Kommagetrennt.</span>`)).join("")}
      <p class="field-error form-error" hidden></p>
      <div class="actions"><button type="button" class="btn btn-ghost" id="dlg-cancel">Abbrechen</button><button type="button" class="btn btn-secondary" id="uc-defaults">Vorgaben einsetzen</button><button type="submit" class="btn btn-primary">Speichern</button></div>
    </form>`);
  overlay.querySelector("#uc-defaults").addEventListener("click", () => {
    for (const [cls] of rows) overlay.querySelector(`#uc-${cls}`).value = (d.defaults[cls] || []).join(", ");
  });
  wireDialogForm(overlay, "#uc-classes-form", async () => {
    const body = Object.fromEntries(rows.map(([cls]) => [cls, overlay.querySelector(`#uc-${cls}`).value.split(",")]));
    await api("/api/billing/unit-classes", { method: "PUT", body });
    overlay.remove();
    flash("Geräteklassen gespeichert.");
  });
}
