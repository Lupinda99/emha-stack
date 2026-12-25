// racks-number-ui.js — Kabelnummern (2026-12-25): alle Kabel eines Kunden nummerieren und festlegen, ob neue Kabel von selbst die nächste
// Nummer bekommen. Regeln in racks-patch.js (cableNoFrom, nextCableNo) und lib/cable-numbers.js. Die Nummer eines einzelnen Kabels steht
// im Verbindungsdialog; auf Etiketten druckt sie die App Etiketten.

// Nummer, die das nächste Kabel voraussichtlich bekommt; "" wenn der Kunde nicht nummeriert. Was im Papierkorb liegt, überspringt erst der Server.
function patchNextNo() {
  const P = window.dokuRackPatch;
  let no = (patchUi.data && patchUi.data.cable_no_next) || "";
  if (!no) return "";
  const used = new Set([...patchUi.graph.conns.values()].map((c) => P.cableNoKey(c.cable_no)));
  while (no && used.has(P.cableNoKey(no))) no = P.nextCableNo(no);
  return no;
}

// Verweis in die App Etiketten mit den Kabeln, Dosen oder Patchfeldern dieser Schränke; leer, wenn der Kunde nicht im Kundenstamm steht
// (die App kennt nur dessen Kennung). what = "kabel" | "dosen" | "patchfeld", planned = nur die geplanten Kabel.
function rackLabelsHref(what, rackIds, { planned = false } = {}) {
  const central = patchUi.data && patchUi.data.central_id;
  if (!central || !window.stack || !window.stack.url) return "";
  return `${window.stack.url("labels")}/?${new URLSearchParams({ doku: central, art: what, schrank: rackIds.join(","), ...(planned ? { geplant: "1" } : {}) })}`;
}

function openCableNumbersDialog(ctx) {
  const g = patchUi.graph;
  if (!g || !meState.canWrite) return;
  const P = window.dokuRackPatch;
  const conns = [...g.conns.values()];
  const open = conns.filter((c) => !c.cable_no).length;
  const has = conns.length - open;
  const next = patchNextNo();
  // Vorschlag: der Zähler; ohne ihn die Nummer nach der höchsten, sonst 101.
  const highest = P.inNumberOrder(conns.filter((c) => c.cable_no)).at(-1);
  const start = next || (highest && P.nextCableNo(highest.cable_no)) || "101";
  const labelsHref = has ? rackLabelsHref("kabel", ctx.rackIds) : "";
  openDialog(`
    <h2>Kabel nummerieren</h2>
    <p class="muted">Die Nummer steht auf dem Etikett am Kabel. Jede gibt es bei diesem Kunden nur einmal; mit Strg+K findest du das Kabel dazu.</p>
    <form id="cn-form" class="rack-number-form" novalidate>
      <p>${conns.length ? `${has} von ${conns.length} Kabeln ${has === 1 ? "hat" : "haben"} schon eine Nummer.` : "Dieser Kunde hat noch keine Kabel."} ${next ? `Ein neues Kabel bekommt von selbst die ${escapeHtml(next)}.` : has ? "Neue Kabel bekommen zurzeit keine." : ""}</p>
      <div class="field">
        <label for="cn-start">Weiter ab Nummer</label>
        <input id="cn-start" name="start" type="text" maxlength="${P.LIMITS.cableNo}" autocomplete="off" value="${escapeHtml(start)}" aria-describedby="cn-start-hint">
        <span class="hint" id="cn-start-hint">Gezählt wird die letzte Zahl: 101, 102 … oder K-001, K-002 … Schon vergebene werden übersprungen.</span>
      </div>
      ${open ? `<label class="check"><input type="checkbox" name="fill"${next ? "" : " checked"}> ${open === 1 ? "Das eine Kabel ohne Nummer" : `Die ${open} Kabel ohne Nummer`} jetzt nummerieren</label>
      <p class="hint">Alle Schränke des Kunden, Schrank für Schrank von oben nach unten.</p>` : ""}
      <label class="switch-line"><input type="checkbox" role="switch" name="auto"${next || !has ? " checked" : ""}> Neue Kabel bekommen von selbst die nächste Nummer</label>
      <div id="cn-error" class="form-error field-error"></div>
      <div class="actions">
        ${labelsHref ? `<a class="btn btn-ghost" href="${escapeHtml(labelsHref)}">Etiketten drucken</a>` : ""}
        <button type="button" class="btn btn-ghost" id="cn-cancel">Abbrechen</button>
        <button type="submit" class="btn btn-primary">Speichern</button>
      </div>
    </form>`);
  document.getElementById("cn-cancel").addEventListener("click", closeDialog);
  const form = document.getElementById("cn-form");
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const go = form.querySelector('[type="submit"]');
    if (go.disabled) return;
    const fd = new FormData(form);
    const body = { start: fd.get("start"), fill: fd.get("fill") === "on", auto: fd.get("auto") === "on" };
    go.disabled = true;
    let res;
    try {
      res = await api(`/api/customers/${patchUi.customerId}/cable-numbers`, { method: "PUT", body: JSON.stringify(body) });
    } catch (err) {
      go.disabled = false;
      return stackDialog.fieldError(errorScope(document.getElementById("cn-error")), err.message);
    }
    closeDialog();
    // Die gerade gesteckten Kabel haben jetzt eine Nummer: ihr Rückgängig-Nachweis gilt für den Stand davor.
    if (res.numbered) patchUi.undo = [];
    const text = [
      res.numbered ? `${res.numbered} Kabel nummeriert (${res.numbered === 1 ? res.first : `${res.first} bis ${res.last}`}).` : "",
      res.next ? `Das nächste Kabel bekommt ${res.next}.` : "Neue Kabel bekommen keine Nummer.",
    ].filter(Boolean).join(" ");
    if (patchUi.on) patchUi.status = text;
    else stackDialog.notice(text);
    await ctx.reload();
  });
  document.getElementById("cn-start").select();
}
