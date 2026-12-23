// --- Papierkorb der IT-Dokumentation ------------------------------------------------------------
// Runde 3, Spec §4.2: Gelöschte Geräte, Benutzer, Zugänge, Lizenzen und VLANs landen seit Aufgabe 3
// nicht mehr im Nichts, sondern 30 Tage lang in `record_trash`. Diese Datei ist die Oberfläche dazu:
// der Eintrag „Papierkorb“ im Mehr-Menü des Kunden (customer-tabs-ui.js, auf jedem Reiter) öffnet `openTrashDialog`.
//
// Bewusst ein Dialog und keine eigene Seite: der Papierkorb ist eine seltene Handlung, und man will
// nach dem Wiederherstellen dort weitermachen, wo man war — die Liste dahinter wird über
// `onRestored` neu gezeichnet, ohne dass der Dialog zugeht (mehrere Einträge hintereinander).
//
// Benutzt aus app.js: `api`, `escapeHtml`, `openDialog`, `closeDialog`, `loadingTextHtml`.

// Zahl für die Beschriftung des Menüeintrags. Eigene Funktion statt eines zweiten Endpunkts: die
// Liste ist kurz (ein Kunde, 30 Tage) und trägt nie den Payload mit sich, nur Kopfdaten.
async function loadTrashCount(customerId) {
  const rows = await api(`/api/customers/${customerId}/trash`);
  return Array.isArray(rows) ? rows.length : 0;
}

// Kurzer Hinweis nach einem Löschen — er sagt, wohin der Eintrag gegangen ist UND wo er wieder
// herauskommt. Der Toast der Shell (shared/app-shell.js, Vertrag 2.5) wird benutzt, wenn es sie
// gibt; fehlt sie, wird dieselbe Stelle mit denselben Klassen aus tokens.css selbst gebaut, damit
// der Hinweis nicht von der Anwesenheit einer fremden Datei abhängt.
function showTrashToast(message) {
  const text = message || "In den Papierkorb verschoben — Mehr › Papierkorb";
  if (window.stackShell && typeof window.stackShell.toast === "function") {
    window.stackShell.toast(text);
    return;
  }
  let region = document.getElementById("toast-region");
  if (!region) {
    region = document.createElement("div");
    region.id = "toast-region";
    region.className = "toast-region";
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    region.setAttribute("aria-atomic", "false");
    document.body.appendChild(region);
  }
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = text;
  region.appendChild(t);
  setTimeout(() => t.remove(), 5000);
}

function trashDateTime(value) {
  if (!value) return "";
  const d = new Date(value);
  // Ohne Sekunden, TT.MM.JJJJ, HH:MM (gemeinsamer Formatierer).
  return Number.isNaN(d.getTime()) ? "" : window.stackFormat.dateTime(d);
}

// customerId: Kunde, dessen Papierkorb gezeigt wird.
// options.onRestored: wird nach JEDEM erfolgreichen Wiederherstellen gerufen (Liste dahinter und
// die Zahl im Menü neu zeichnen). Der Dialog bleibt dabei offen.
async function openTrashDialog(customerId, options) {
  const onRestored = (options && options.onRestored) || null;
  openDialog(`
    <h2>Papierkorb</h2>
    <p class="muted">Hier liegen die in den Papierkorb gelegten Geräte, Benutzer, Zugänge, Lizenzen, VLANs, Standorte
       (mit Netzwerkdaten und WLANs), WLANs, Schränke, Schrankgeräte und Verbindungen dieses Kunden.
       Nach 30 Tagen werden sie endgültig gelöscht.</p>
    <div id="trash-body">${loadingTextHtml("Lädt Papierkorb …")}</div>
    <div class="actions"><button type="button" class="btn btn-ghost" id="trash-close">Schließen</button></div>`);
  document.getElementById("trash-close").addEventListener("click", closeDialog);
  await drawTrashList(customerId, onRestored);
}

async function drawTrashList(customerId, onRestored) {
  const body = document.getElementById("trash-body");
  if (!body) return;
  let rows;
  try {
    rows = await api(`/api/customers/${customerId}/trash`);
  } catch (err) {
    body.innerHTML = `<div class="callout callout-warn" role="status"><p>${escapeHtml(
      err.message || "Der Papierkorb konnte nicht geladen werden."
    )}</p></div>`;
    return;
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    body.innerHTML = `<div class="empty-state">
        <h2>Papierkorb ist leer</h2>
        <p>Was in den Papierkorb gelegt wird, erscheint hier und lässt sich 30 Tage lang wiederherstellen.</p>
      </div>`;
    return;
  }
  body.innerHTML = `<ul class="rel-list trash-list">${rows
    .map(
      (t) => `
      <li class="rel-item trash-item" data-id="${t.id}">
        <span class="badge">${escapeHtml(t.entity_label || t.table_name || "Eintrag")}</span>
        <strong class="trash-name">${escapeHtml(t.name || "(ohne Namen)")}</strong>
        <span class="muted trash-meta">in den Papierkorb gelegt am ${escapeHtml(trashDateTime(t.deleted_at))}${
        t.deleted_by ? ` von ${escapeHtml(t.deleted_by)}` : ""
      }</span>
        ${
          // Ohne Schreibrecht steht da kein Knopf, der ohnehin nur eine 403 einfangen würde,
          // sondern das Wort — sehen darf den Papierkorb jeder, zurückholen nicht.
          meState.canWrite
            ? `<button type="button" class="btn btn-ghost btn-sm trash-restore-btn" data-id="${t.id}">Wiederherstellen</button>`
            : `<span class="muted trash-readonly">nur lesbar</span>`
        }
        <p class="field-error trash-row-error" id="trash-error-${t.id}"></p>
      </li>`
    )
    .join("")}</ul>`;

  body.querySelectorAll(".trash-restore-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      const errorEl = document.getElementById(`trash-error-${id}`);
      // Fehler steht in der Zeile, nicht in einem Kasten über der Liste: 409 („Die Kennung ist
      // inzwischen neu vergeben") und 404 betreffen genau diesen einen Eintrag, und die anderen
      // lassen sich weiter zurückholen.
      if (errorEl) errorEl.textContent = "";
      btn.disabled = true;
      btn.textContent = "Stellt wieder her …";
      try {
        const result = await api(`/api/trash/${id}/restore`, { method: "POST" });
        // Schrank/Rack-Gerät/Standort: was sich nicht mehr zurückholen ließ (z. B. eine Verbindung,
        // deren Gegenport inzwischen neu gesteckt ist), wird genannt statt still weggelassen.
        if (result && Array.isArray(result.skipped) && result.skipped.length > 0) {
          stackDialog.warn(`Wiederhergestellt, aber nicht: ${result.skipped.join(", ")}`);
        }
      } catch (err) {
        if (errorEl) errorEl.textContent = err.message || "Wiederherstellen fehlgeschlagen.";
        btn.disabled = false;
        btn.textContent = "Wiederherstellen";
        return;
      }
      if (onRestored) onRestored();
      // Neu laden statt die Zeile nur auszublenden: ein zweiter Bildschirm kann in der Zwischenzeit
      // etwas anderes gelöscht oder zurückgeholt haben, und der Leerzustand soll stimmen.
      await drawTrashList(customerId, onRestored);
    });
  });
}
