// „Wissen sichern?" (P8 „wissen-aus-ticket"): Karte in der Ticketakte nach dem Lösen/Schließen und der
// gemeinsame Ablauf „Wissenseintrag vorschlagen" (Karte UND Menüpunkt „Als Wissensartikel
// übernehmen"). Der Server entscheidet über die Karte (t.knowPrompt, lib/know-prompt.js) und
// bereinigt die Texte (lib/secret-scrub.js); hier wird nur angezeigt, bestätigt und aufgerufen.
// Nichts blockiert: wer die Karte ignoriert, arbeitet normal weiter.
// Nutzt die Hilfen aus app.js (api, escapeHtml, flash) und window.stackDialog.

const KNOW_PREVIEW_MAX = 8;

// Karte als Leerzustand (shared/tokens.css .empty-state, gestrichelt und ruhig): Frage, zwei Sätze,
// zwei Knöpfe. Bewusst keine .card darum, sonst stünde ein Rahmen im Rahmen.
function knowPromptCardHtml(t) {
  if (!t || !t.knowPrompt) return "";
  return `<section class="empty-state no-print know-prompt-card" id="know-prompt" aria-labelledby="h-know-prompt">
    <h2 id="h-know-prompt">Wissen sichern?</h2>
    <p>Die Lösung steht in den Kommentaren. Daraus lässt sich ein Wissenseintrag als Entwurf anlegen: intern sichtbar und zur Prüfung vorgemerkt.</p>
    <p>Passwörter, Zugangsdaten und Schlüssel werden vorher entfernt, die Bestätigung nennt, was.</p>
    <div class="cluster">
      <button type="button" class="btn btn-primary btn-sm" id="know-prompt-suggest">Wissenseintrag vorschlagen</button>
      <button type="button" class="btn btn-ghost btn-sm" id="know-prompt-dismiss">Nicht für dieses Ticket</button>
    </div>
  </section>`;
}

// Anzeigename der App (window.stack.appName aus shared/links.js); ohne ihn das Kürzel.
function knowName() {
  return window.stack && typeof window.stack.appName === "function" ? window.stack.appName("know") : "know";
}
function knowStellen(n) {
  return `${n} ${n === 1 ? "Stelle" : "Stellen"}`;
}

// Text der Bestätigung: was passiert, wie viele Stellen vorher entfernt werden und welche (die
// Vorschau kommt vom Server und enthält nie einen Wert).
function knowEntryConfirmText(t, preview) {
  const count = preview && Number.isInteger(preview.redactionCount) ? preview.redactionCount : 0;
  const list = preview && Array.isArray(preview.redactions) ? preview.redactions : [];
  const lines = [
    `„${t.title}“ als Wissenseintrag vorschlagen? know legt daraus per KI einen Entwurf an: intern sichtbar und zur Prüfung vorgemerkt.`,
  ];
  if (!count) {
    lines.push("Im Text wurden keine Passwörter oder Schlüssel gefunden.");
  } else {
    lines.push(`${knowStellen(count)} entfernt, bevor der Text an ${knowName()} geht:`);
    for (const r of list.slice(0, KNOW_PREVIEW_MAX)) lines.push(`– ${r.preview}`);
    if (list.length > KNOW_PREVIEW_MAX) lines.push(`… und ${list.length - KNOW_PREVIEW_MAX} weitere`);
  }
  return lines.join("\n");
}

// Vorschau -> Bestätigung -> Übernahme. Liefert true, wenn der Eintrag angelegt wurde. Fehler gehen
// an stackDialog.error (der Nutzer soll es erneut versuchen können), nichts wird still verschluckt.
async function startKnowEntry(t, { reload } = {}) {
  let preview;
  try {
    preview = await api(`/api/tickets/${t.id}/know-entry/preview`, { method: "POST", body: {} });
  } catch (err) {
    window.stackDialog.error(err.message);
    return false;
  }
  // danger:false -- „entfernt" im Text würde den Knopf sonst zum Gefahr-Knopf machen (shared/dialog.js).
  const ok = await window.stackDialog.confirm(knowEntryConfirmText(t, preview), {
    title: "Wissenseintrag vorschlagen",
    confirmLabel: "Entwurf anlegen",
    danger: false,
  });
  if (!ok) return false;
  window.stackDialog.notice("Wissenseintrag wird erstellt — das kann einen Moment dauern …");
  try {
    const result = await api(`/api/tickets/${t.id}/know-entry`, { method: "POST" });
    const n = Number.isInteger(result.redactionCount) ? result.redactionCount : 0;
    flash(`Wissenseintrag angelegt, intern und zur Prüfung vorgemerkt.${n ? ` ${knowStellen(n)} entfernt.` : ""}`);
    if (reload) reload();
    if (result.entry && result.entry.url) window.open(result.entry.url, "_blank", "noopener");
    return true;
  } catch (err) {
    window.stackDialog.error(err.message);
    return false;
  }
}

// „Nicht für dieses Ticket": harmlos (der Menüweg bleibt), deshalb ohne Rückfrage.
async function dismissKnowPrompt(t, { reload } = {}) {
  try {
    await api(`/api/tickets/${t.id}/know-entry/dismiss`, { method: "POST" });
    flash("Kein Vorschlag mehr für dieses Ticket. Über „Aktionen“ geht es weiterhin.");
    if (reload) reload();
  } catch (err) {
    window.stackDialog.error(err.message);
  }
}

function wireKnowPromptCard(t, reload) {
  const suggest = document.getElementById("know-prompt-suggest");
  const dismiss = document.getElementById("know-prompt-dismiss");
  if (suggest) suggest.addEventListener("click", () => startKnowEntry(t, { reload }));
  if (dismiss) dismiss.addEventListener("click", () => dismissKnowPrompt(t, { reload }));
}
